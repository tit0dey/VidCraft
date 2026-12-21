'use strict';

/**
 * Integration test for the MV3 service worker.
 *
 * The worker is loaded into a fresh V8 context with fake `chrome`, `fetch` and
 * `importScripts` implementations, so the real vendored packages execute. That
 * means a regression in the autocomplete parser, the cache or the local DB glue
 * fails here instead of in the browser.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const EXTENSION_ROOT = path.join(__dirname, '..');

function createStorageArea() {
  const data = new Map();
  return {
    data,
    get(keys, callback) {
      const out = {};
      if (keys === null || keys === undefined) {
        for (const [key, value] of data) {
          out[key] = value;
        }
      } else if (typeof keys === 'string') {
        if (data.has(keys)) {
          out[keys] = data.get(keys);
        }
      } else if (Array.isArray(keys)) {
        for (const key of keys) {
          if (data.has(key)) {
            out[key] = data.get(key);
          }
        }
      } else {
        for (const key of Object.keys(keys)) {
          out[key] = data.has(key) ? data.get(key) : keys[key];
        }
      }
      callback(out);
    },
    set(values, callback) {
      for (const key of Object.keys(values)) {
        data.set(key, values[key]);
      }
      if (callback) callback();
    },
    remove(keys, callback) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const key of list) {
        data.delete(key);
      }
      if (callback) callback();
    }
  };
}

function loadWorker(options = {}) {
  const requests = [];
  const storage = { local: createStorageArea(), sync: createStorageArea() };
  const listeners = { message: [], installed: [] };

  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    Promise,
    URL,
    TextEncoder,
    JSON,
    Date,
    Math,
    Blob,
    ArrayBuffer,
    Uint8Array
  };
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.indexedDB = options.indexedDB === undefined ? null : options.indexedDB;
  sandbox.chrome = {
    runtime: {
      onMessage: { addListener: (fn) => listeners.message.push(fn) },
      onInstalled: { addListener: (fn) => listeners.installed.push(fn) }
    },
    storage
  };
  sandbox.fetch = async (url, init) => {
    requests.push({ url, init });
    if (options.fetch) {
      return options.fetch(url, init);
    }
    const query = decodeURIComponent(String(url).split('&q=')[1] || '');
    const suggestions = query ? [query, query + ' tutorial', query + ' for beginners'] : [];
    return {
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      text: async () => JSON.stringify([query, suggestions]),
      json: async () => ({ ok: true }),
      arrayBuffer: async () => new ArrayBuffer(16)
    };
  };
  sandbox.importScripts = (...paths) => {
    for (const entry of paths.flat()) {
      const file = path.join(EXTENSION_ROOT, String(entry).replace(/^\//, ''));
      vm.runInContext(fs.readFileSync(file, 'utf8'), sandbox, { filename: file });
    }
  };
  vm.createContext(sandbox);
  const workerPath = path.join(EXTENSION_ROOT, 'src/background.js');
  vm.runInContext(fs.readFileSync(workerPath, 'utf8'), sandbox, { filename: workerPath });
  return { api: sandbox.VidCraftBackground, requests, storage, listeners, sandbox };
}

test('service worker boots and answers a ping', async () => {
  const { api } = loadWorker();
  const pong = await api.handleMessage({ type: 'vc:ping' });
  assert.equal(pong.ok, true);
  assert.equal(pong.version, '1.0.0');
  assert.equal(pong.adapter, 'memory', 'falls back to memory when IndexedDB is absent');
});

test('autocomplete relay parses youtube suggestions and caches them', async () => {
  const { api, requests, storage } = loadWorker();
  const first = await api.handleMessage({ type: 'vc:suggest', query: 'rust gui' });
  assert.equal(first.ok, true);
  assert.deepEqual([...first.suggestions], ['rust gui', 'rust gui tutorial', 'rust gui for beginners']);
  assert.equal(requests.length, 1);
  assert.match(requests[0].url, /suggestqueries\.google\.com/);
  assert.match(requests[0].url, /client=firefox/);
  assert.match(requests[0].url, /q=rust%20gui/);
  assert.equal(requests[0].init.credentials, 'omit');

  const second = await api.handleMessage({ type: 'vc:suggest', query: 'rust gui' });
  assert.deepEqual([...second.suggestions], [...first.suggestions]);
  assert.equal(requests.length, 1, 'second call is served from cache');
  assert.ok([...storage.local.data.keys()].some((key) => key.startsWith('vc:cache:')));
});

test('cache entries expire after 24 hours', async () => {
  const { api, requests } = loadWorker();
  await api.handleMessage({ type: 'vc:suggest', query: 'bread' });
  const cached = [...(await api.handleMessage({ type: 'vc:suggest', query: 'bread' })).suggestions];
  assert.ok(cached.length > 0);
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 25 * 60 * 60 * 1000;
    await api.handleMessage({ type: 'vc:suggest', query: 'bread' });
  } finally {
    Date.now = realNow;
  }
  assert.equal(requests.length, 2, 'stale cache entry was refetched');
});

test('A-Z expansion reports breadth, dedupes and respects the letter limit', async () => {
  const { api, requests } = loadWorker();
  const response = await api.handleMessage({ type: 'vc:expand', query: 'rust', options: { letters: 3 } });
  assert.equal(response.ok, true);
  const result = response.result;
  assert.equal(result.lettersRequested, 3);
  assert.equal(result.lettersWithResults, 3);
  assert.equal(requests.length, 4, 'one base call plus three letters');
  assert.equal(new Set(result.suggestions).size, result.suggestions.length);
  assert.ok(result.suggestions.includes('rust'));
  assert.ok(result.suggestions.includes('rust a'));
  assert.deepEqual([...Object.keys(result.byLetter)], ['a', 'b', 'c']);
});

test('expansion rejects an empty seed and tolerates request failures', async () => {
  const { api } = loadWorker();
  await assert.rejects(() => api.handleMessage({ type: 'vc:expand', query: '   ' }), /seed keyword is required/);

  const failing = loadWorker({
    fetch: async (url) => {
      if (String(url).includes('&q=rust%20b')) {
        return { ok: false, status: 503, text: async () => '' };
      }
      return { ok: true, status: 200, text: async () => JSON.stringify(['rust', ['rust x']]) };
    }
  });
  const response = await failing.api.handleMessage({ type: 'vc:expand', query: 'rust', options: { letters: 2 } });
  assert.equal(response.ok, true);
  assert.equal(response.result.lettersWithResults, 1, 'the failing letter is skipped, not fatal');
});

test('image proxy refuses non-thumbnail hosts and returns bytes', async () => {
  const { api } = loadWorker();
  await assert.rejects(() => api.handleMessage({ type: 'vc:fetch-image', url: 'https://evil.example/x.jpg' }), /refusing/);
  const ok = await api.handleMessage({ type: 'vc:fetch-image', url: 'https://i.ytimg.com/vi/abc/hqdefault.jpg' });
  assert.equal(ok.ok, true);
  assert.equal(ok.size, 16);
  assert.equal(ok.mimeType, 'application/json');
});

test('records are saved, listed and queried for channel medians', async () => {
  const { api } = loadWorker();
  await api.handleMessage({
    type: 'vc:save-video',
    record: { videoId: 'a', title: 'Low', views: 1000, daysSincePublish: 10, channel: { id: 'UC1', name: 'Craft' } }
  });
  await api.handleMessage({
    type: 'vc:save-video',
    record: { videoId: 'b', title: 'High', views: 9000, daysSincePublish: 2, channel: { id: 'UC1', name: 'Craft' } }
  });
  const listed = await api.handleMessage({ type: 'vc:list-videos' });
  assert.equal(listed.rows.length, 2);
  const median = await api.handleMessage({ type: 'vc:channel-median', channelId: 'UC1' });
  assert.equal(median.result.count, 2);
  assert.equal(median.result.medianViews, 5000);
  const byName = await api.handleMessage({ type: 'vc:channel-median', channelName: 'Craft' });
  assert.equal(byName.result.count, 2);
  const none = await api.handleMessage({ type: 'vc:channel-median', channelId: 'nope' });
  assert.equal(none.result.medianViews, 0);
});

test('saving a video without an id fails loudly', async () => {
  const { api } = loadWorker();
  await assert.rejects(() => api.handleMessage({ type: 'vc:save-video', record: { title: 'x' } }), /videoId is required/);
});

test('keywords are normalised before storage', async () => {
  const { api } = loadWorker();
  const saved = await api.handleMessage({ type: 'vc:save-keyword', record: { keyword: '  Rust  GUI ', demand: 80 } });
  assert.equal(saved.record.keyword, 'rust  gui');
  const listed = await api.handleMessage({ type: 'vc:list-keywords' });
  assert.equal(listed.rows.length, 1);
  assert.equal(listed.rows[0].demand, 80);
  await assert.rejects(() => api.handleMessage({ type: 'vc:save-keyword', record: {} }), /keyword is required/);
});

test('competitors require a channel id', async () => {
  const { api } = loadWorker();
  await assert.rejects(() => api.handleMessage({ type: 'vc:save-competitor', record: {} }), /channelId is required/);
  const saved = await api.handleMessage({ type: 'vc:save-competitor', record: { channelId: 'UC9', name: 'Nine' } });
  assert.equal(saved.record.name, 'Nine');
  assert.equal((await api.handleMessage({ type: 'vc:list-competitors' })).rows.length, 1);
});

test('settings merge defaults, persist to local and sync', async () => {
  const { api, storage } = loadWorker();
  const initial = await api.handleMessage({ type: 'vc:settings-get' });
  assert.equal(initial.settings.overlay, true);
  assert.equal(initial.settings.maxLetters, 26);
  const patched = await api.handleMessage({ type: 'vc:settings-set', patch: { overlay: false, maxLetters: 4 } });
  assert.equal(patched.settings.overlay, false);
  assert.equal(patched.settings.maxLetters, 4);
  assert.equal(storage.local.data.get('vc:settings').overlay, false);
  assert.equal(storage.sync.data.get('vc:settings').maxLetters, 4);
  const again = await api.handleMessage({ type: 'vc:settings-get' });
  assert.equal(again.settings.overlay, false);
});

test('stats returns counts per store', async () => {
  const { api } = loadWorker();
  await api.handleMessage({ type: 'vc:save-video', record: { videoId: 'a', views: 10 } });
  const stats = await api.handleMessage({ type: 'vc:stats' });
  assert.equal(stats.stats.videos, 1);
  assert.equal(stats.stats.keywords, 0);
  assert.equal(typeof stats.settings.overlay, 'boolean');
});

test('cache clear removes only cache entries', async () => {
  const { api, storage } = loadWorker();
  await api.handleMessage({ type: 'vc:suggest', query: 'x' });
  await api.handleMessage({ type: 'vc:settings-set', patch: { overlay: false } });
  const cleared = await api.handleMessage({ type: 'vc:cache-clear' });
  assert.ok(cleared.cleared >= 1);
  assert.ok(![...storage.local.data.keys()].some((key) => key.startsWith('vc:cache:')));
  assert.equal(storage.local.data.get('vc:settings').overlay, false);
});

test('unknown message types are reported, not thrown', async () => {
  const { api } = loadWorker();
  const result = await api.handleMessage({ type: 'vc:does-not-exist' });
  assert.equal(result.ok, false);
  assert.match(result.error, /unknown message type/);
});

test('the runtime listener only claims vc: messages', () => {
  const { listeners } = loadWorker();
  assert.equal(listeners.message.length, 1);
  const listener = listeners.message[0];
  assert.equal(listener({ type: 'other' }, {}, () => {}), false);
  assert.equal(listener(null, {}, () => {}), false);
  let responded = null;
  const claimed = listener({ type: 'vc:ping' }, {}, (payload) => {
    responded = payload;
  });
  assert.equal(claimed, true);
  return new Promise((resolve) => {
    setTimeout(() => {
      assert.equal(responded.ok, true);
      resolve();
    }, 10);
  });
});

test('install hook writes defaults once', async () => {
  const { listeners, storage } = loadWorker();
  assert.equal(listeners.installed.length, 1);
  listeners.installed[0]({ reason: 'install' });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(storage.local.data.get('vc:settings').overlay, true);
});
