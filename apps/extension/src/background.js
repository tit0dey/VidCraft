/**
 * VidCraft service worker.
 *
 * Responsibilities:
 *   1. Relay YouTube autocomplete (`suggestqueries.google.com`) so the content
 *      script never has to fight page CSP or CORS. Results are cached for 24h.
 *   2. Run the A-Z autocomplete expansion used by the demand engine.
 *   3. Proxy thumbnail image bytes (a blob URL keeps the canvas untainted).
 *   4. Own the local database: every record the content script sees is written
 *      here, on the extension origin.
 *   5. Mirror user settings into `chrome.storage.sync`.
 *
 * No network call ever leaves for anything but youtube.com / google.com
 * autocomplete, and nothing is ever uploaded anywhere.
 */
'use strict';

/* global importScripts, chrome, fetch, indexedDB, self */
// Chrome family: this file is an MV3 service worker, so pull the dependencies in.
// Firefox family: the manifest preloads the same files as background scripts and
// `importScripts` does not exist there, so only call it when the API is present.
if (typeof importScripts === 'function') {
  importScripts('/src/vendor/yt-parser.js', '/src/vendor/local-db.js', '/src/local-db.js');
}

(function (root) {
  'use strict';

  var yt = root.VidCraftYtParser;
  var dbApi = root.VidCraftLocalDb;

  var SETTINGS_KEY = 'vc:settings';
  var CACHE_PREFIX = 'vc:cache:';
  var CACHE_TTL_MS = 24 * 60 * 60 * 1000;
  var MAX_IMAGE_BYTES = 6 * 1024 * 1024;
  var LETTERS = 'abcdefghijklmnopqrstuvwxyz'.split('');

  var DEFAULT_SETTINGS = {
    overlay: true,
    badges: true,
    serpCard: true,
    mobileDrawer: true,
    aiTier: 'auto',
    localEndpoint: '',
    localModel: 'llama3.2',
    suggestionLanguage: 'en',
    maxLetters: 26,
    concurrency: 6
  };

  var store = null;

  function getStore() {
    if (!store) {
      var hasIdb = typeof indexedDB !== 'undefined' && indexedDB !== null;
      store = dbApi.createAutoStore({ indexedDB: hasIdb ? indexedDB : null, name: 'vidcraft' });
    }
    return store;
  }

  /* ------------------------------------------------------------------ *
   * Storage helpers (promise wrappers around the callback API)
   * ------------------------------------------------------------------ */

  function storageGet(area, keys) {
    return new Promise(function (resolve) {
      if (!chrome || !chrome.storage || !chrome.storage[area]) {
        resolve({});
        return;
      }
      chrome.storage[area].get(keys, function (items) {
        resolve(items || {});
      });
    });
  }

  function storageSet(area, values) {
    return new Promise(function (resolve) {
      if (!chrome || !chrome.storage || !chrome.storage[area]) {
        resolve(false);
        return;
      }
      chrome.storage[area].set(values, function () {
        resolve(true);
      });
    });
  }

  function storageRemove(area, keys) {
    return new Promise(function (resolve) {
      if (!chrome || !chrome.storage || !chrome.storage[area]) {
        resolve(false);
        return;
      }
      chrome.storage[area].remove(keys, function () {
        resolve(true);
      });
    });
  }

  async function cacheGet(url) {
    var key = CACHE_PREFIX + url;
    var items = await storageGet('local', key);
    var entry = items[key];
    if (!entry || typeof entry.at !== 'number') {
      return null;
    }
    if (Date.now() - entry.at > CACHE_TTL_MS) {
      await storageRemove('local', key);
      return null;
    }
    return entry.value;
  }

  async function cacheSet(url, value) {
    var key = CACHE_PREFIX + url;
    var patch = {};
    patch[key] = { at: Date.now(), value: value };
    await storageSet('local', patch);
  }

  async function getSettings() {
    var local = await storageGet('local', SETTINGS_KEY);
    var synced = await storageGet('sync', SETTINGS_KEY);
    return Object.assign({}, DEFAULT_SETTINGS, local[SETTINGS_KEY] || {}, synced[SETTINGS_KEY] || {});
  }

  async function setSettings(patch) {
    var merged = Object.assign({}, await getSettings(), patch || {});
    var payload = {};
    payload[SETTINGS_KEY] = merged;
    await storageSet('local', payload);
    await storageSet('sync', payload);
    return merged;
  }

  /* ------------------------------------------------------------------ *
   * Autocomplete relay + A-Z expansion
   * ------------------------------------------------------------------ */

  async function fetchSuggestions(query, language) {
    var term = String(query || '').trim();
    if (!term) {
      return [];
    }
    var url = yt.suggestUrl(term, language || DEFAULT_SETTINGS.suggestionLanguage);
    var cached = await cacheGet(url);
    if (cached) {
      return cached;
    }
    var response = await fetch(url, { credentials: 'omit', mode: 'cors' });
    if (!response || !response.ok) {
      throw new Error('autocomplete request failed with status ' + (response ? response.status : 'network'));
    }
    var text = await response.text();
    var list = yt.parseSuggestions(text);
    await cacheSet(url, list);
    return list;
  }

  /**
   * Expands a seed through the alphabet and returns every unique phrase plus
   * the breadth signal (how many of the 26 letters produced suggestions).
   */
  async function expand(seed, options) {
    var opts = options || {};
    var settings = await getSettings();
    var letterCount = Math.max(0, Math.min(26, opts.letters === undefined ? settings.maxLetters : opts.letters));
    var concurrency = Math.max(1, Math.min(12, opts.concurrency || settings.concurrency));
    var language = opts.language || settings.suggestionLanguage;
    var term = String(seed || '').trim();
    if (!term) {
      throw new Error('a seed keyword is required');
    }

    var base = await fetchSuggestions(term, language);
    var seen = [];
    var byLetter = {};
    function push(list) {
      for (var i = 0; i < list.length; i += 1) {
        var phrase = list[i];
        if (phrase && seen.indexOf(phrase) === -1) {
          seen.push(phrase);
        }
      }
    }
    push(base);

    var letters = LETTERS.slice(0, letterCount);
    var lettersWithResults = 0;
    for (var start = 0; start < letters.length; start += concurrency) {
      var batch = letters.slice(start, start + concurrency);
      var results = await Promise.all(
        batch.map(function (letter) {
          return fetchSuggestions(term + ' ' + letter, language).catch(function () {
            return [];
          });
        })
      );
      for (var b = 0; b < batch.length; b += 1) {
        var list = results[b] || [];
        if (list.length > 0) {
          lettersWithResults += 1;
        }
        byLetter[batch[b]] = list;
        push(list);
      }
    }

    return {
      seed: term,
      suggestions: seen,
      lettersWithResults: lettersWithResults,
      lettersRequested: letters.length,
      byLetter: byLetter,
      base: base
    };
  }

  /* ------------------------------------------------------------------ *
   * Image proxy
   * ------------------------------------------------------------------ */

  async function fetchImage(url) {
    var target = String(url || '');
    if (!/^https:\/\/i\.ytimg\.com\//.test(target) && !/^https:\/\/yt3\.googleusercontent\.com\//.test(target)) {
      throw new Error('refusing to fetch a non-thumbnail URL');
    }
    var response = await fetch(target, { credentials: 'omit' });
    if (!response || !response.ok) {
      throw new Error('thumbnail request failed with status ' + (response ? response.status : 'network'));
    }
    var buffer = await response.arrayBuffer();
    if (buffer.byteLength > MAX_IMAGE_BYTES) {
      throw new Error('thumbnail is larger than ' + MAX_IMAGE_BYTES + ' bytes');
    }
    return {
      buffer: buffer,
      type: response.headers.get('content-type') || 'image/jpeg',
      size: buffer.byteLength
    };
  }

  /* ------------------------------------------------------------------ *
   * Database messages
   * ------------------------------------------------------------------ */

  async function saveVideo(record) {
    var prepared = yt.toVideoRecord(record || {});
    if (!prepared.videoId) {
      throw new Error('a videoId is required');
    }
    return getStore().put('videos', Object.assign({}, record, prepared));
  }

  async function channelMedian(message) {
    var rows = await getStore().all('videos');
    var filtered = rows.filter(function (row) {
      if (message.channelId && row.channelId === message.channelId) {
        return true;
      }
      return message.channelName && row.channelName === message.channelName;
    });
    var views = filtered
      .map(function (row) { return Number(row.views) || 0; })
      .filter(function (v) { return v > 0; });
    return {
      channelId: message.channelId || '',
      channelName: message.channelName || '',
      count: views.length,
      medianViews: dbApi.medianOf ? dbApi.medianOf(views) : median(views)
    };
  }

  /** Local median (kept here so the worker does not need the scoring bundle). */
  function median(values) {
    if (!values || values.length === 0) {
      return 0;
    }
    var sorted = values.slice().sort(function (a, b) { return a - b; });
    var n = sorted.length;
    if (n % 2 === 1) {
      return Math.round(sorted[(n - 1) / 2] * 10000) / 10000;
    }
    return Math.round(((sorted[n / 2 - 1] + sorted[n / 2]) / 2) * 10000) / 10000;
  }

  async function saveKeyword(record) {
    var keyword = String((record && (record.keyword || record.seed)) || '').trim().toLowerCase();
    if (!keyword) {
      throw new Error('a keyword is required');
    }
    return getStore().put('keywords', Object.assign({}, record, { keyword: keyword }));
  }

  async function saveCompetitor(record) {
    if (!record || !record.channelId) {
      throw new Error('a channelId is required');
    }
    return getStore().put('competitors', record);
  }

  /* ------------------------------------------------------------------ *
   * Router
   * ------------------------------------------------------------------ */

  async function handleMessage(message) {
    var msg = message || {};
    switch (msg.type) {
      case 'vc:suggest': {
        var suggestions = await fetchSuggestions(msg.query, msg.language);
        return { ok: true, suggestions: suggestions };
      }
      case 'vc:expand': {
        return { ok: true, result: await expand(msg.query, msg.options) };
      }
      case 'vc:fetch-image': {
        var image = await fetchImage(msg.url);
        return { ok: true, buffer: image.buffer, mimeType: image.type, size: image.size };
      }
      case 'vc:save-video': {
        return { ok: true, record: await saveVideo(msg.record) };
      }
      case 'vc:save-keyword': {
        return { ok: true, record: await saveKeyword(msg.record) };
      }
      case 'vc:save-competitor': {
        return { ok: true, record: await saveCompetitor(msg.record) };
      }
      case 'vc:channel-median': {
        return { ok: true, result: await channelMedian(msg) };
      }
      case 'vc:list-videos': {
        return { ok: true, rows: await getStore().query('videos') };
      }
      case 'vc:list-keywords': {
        return { ok: true, rows: await getStore().query('keywords') };
      }
      case 'vc:list-competitors': {
        return { ok: true, rows: await getStore().query('competitors') };
      }
      case 'vc:settings-get': {
        return { ok: true, settings: await getSettings() };
      }
      case 'vc:settings-set': {
        return { ok: true, settings: await setSettings(msg.patch) };
      }
      case 'vc:stats': {
        return { ok: true, stats: await getStore().stats(), settings: await getSettings() };
      }
      case 'vc:cache-clear': {
        var all = await storageGet('local', null);
        var keys = Object.keys(all).filter(function (key) {
          return key.indexOf(CACHE_PREFIX) === 0;
        });
        if (keys.length > 0) {
          await storageRemove('local', keys);
        }
        return { ok: true, cleared: keys.length };
      }
      case 'vc:ping': {
        return { ok: true, version: '1.0.0', adapter: getStore().adapterKind };
      }
      default:
        return { ok: false, error: 'unknown message type: ' + String(msg.type) };
    }
  }

  /* ------------------------------------------------------------------ *
   * Wiring
   * ------------------------------------------------------------------ */

  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
      if (!message || typeof message.type !== 'string' || message.type.indexOf('vc:') !== 0) {
        return false;
      }
      handleMessage(message).then(
        function (result) {
          sendResponse(result);
        },
        function (error) {
          sendResponse({ ok: false, error: (error && error.message) || 'unknown error' });
        }
      );
      return true;
    });
  }

  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onInstalled) {
    chrome.runtime.onInstalled.addListener(function (details) {
      getSettings().then(function (settings) {
        var payload = {};
        payload[SETTINGS_KEY] = settings;
        return storageSet('local', payload).then(function () {
          if (details && details.reason === 'install') {
            self.VidCraftInstalledAt = Date.now();
          }
        });
      });
    });
  }

  root.VidCraftBackground = {
    handleMessage: handleMessage,
    expand: expand,
    fetchSuggestions: fetchSuggestions,
    fetchImage: fetchImage,
    expandLetters: LETTERS,
    cacheGet: cacheGet,
    cacheSet: cacheSet,
    getSettings: getSettings,
    setSettings: setSettings,
    DEFAULT_SETTINGS: DEFAULT_SETTINGS,
    median: median,
    getStore: getStore
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);
