/**
 * A tiny, dependency-free DOM + Tauri-bridge harness for `app.js`.
 *
 * There is no browser in the test environment, but the app only touches a
 * small surface of the DOM (getElementById, createElement, appendChild,
 * addEventListener, classList, textContent, innerHTML). This file implements
 * exactly that surface, stubs the five Rust commands (including a streamed model
 * call over `vc_ai_delta`) with canned YouTube pages, and lets `app-flow.test.js` drive the real
 * controller through every tab. It is not a general DOM implementation.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..', '..', '..');
const SRC = path.join(ROOT, 'apps', 'app-tauri', 'src');

/* ---------------------------------------------------------------- DOM */

class ClassList {
  constructor(node) {
    this.node = node;
  }
  get set() {
    return new Set(String(this.node.className || '').split(/\s+/).filter(Boolean));
  }
  write(set) {
    this.node.className = [...set].join(' ');
  }
  add(name) {
    const set = this.set;
    set.add(name);
    this.write(set);
  }
  remove(name) {
    const set = this.set;
    set.delete(name);
    this.write(set);
  }
  contains(name) {
    return this.set.has(name);
  }
  toggle(name, force) {
    const set = this.set;
    const on = force === undefined ? !set.has(name) : Boolean(force);
    if (on) {
      set.add(name);
    } else {
      set.delete(name);
    }
    this.write(set);
    return on;
  }
}

class Node {
  constructor(tag) {
    this.tagName = String(tag || 'div').toUpperCase();
    this.children = [];
    this.attrs = Object.create(null);
    this.parentNode = null;
    this.className = '';
    this.id = '';
    this.value = '';
    this.hidden = false;
    this.disabled = false;
    this.style = {};
    this.listeners = Object.create(null);
    this._text = '';
    this._html = '';
  }
  get classList() {
    return new ClassList(this);
  }
  /** `<select>` children, as the real DOM exposes them. */
  get options() {
    return this.children;
  }
  get textContent() {
    return this._text + this.children.map((child) => child.textContent || '').join('');
  }
  set textContent(value) {
    this._text = String(value);
    this.children = [];
  }
  get innerHTML() {
    return this._html;
  }
  set innerHTML(value) {
    this._html = String(value);
  }
  get lastChild() {
    return this.children[this.children.length - 1] || null;
  }
  get firstChild() {
    return this.children[0] || null;
  }
  appendChild(child) {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  removeChild(child) {
    const index = this.children.indexOf(child);
    if (index !== -1) {
      this.children.splice(index, 1);
    }
    child.parentNode = null;
    return child;
  }
  remove() {
    if (this.parentNode) {
      this.parentNode.removeChild(this);
    }
  }
  replaceChild(next, previous) {
    this.removeChild(previous);
    return this.appendChild(next);
  }
  setAttribute(name, value) {
    this.attrs[name] = String(value);
    if (name === 'class') {
      this.className = String(value);
    }
    if (name === 'id') {
      this.id = String(value);
    }
  }
  getAttribute(name) {
    return name in this.attrs ? this.attrs[name] : null;
  }
  removeAttribute(name) {
    delete this.attrs[name];
  }
  hasAttribute(name) {
    return name in this.attrs;
  }
  addEventListener(type, handler) {
    (this.listeners[type] = this.listeners[type] || []).push(handler);
  }
  dispatch(type, event) {
    (this.listeners[type] || []).forEach((handler) =>
      handler(event || { preventDefault() {}, target: this })
    );
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
  querySelectorAll(selector) {
    // Only the class selectors `app.js` (and the tests) actually use.
    const name = String(selector || '').replace(/^\./, '');
    const out = [];
    const walk = (node) => {
      for (const child of node.children) {
        if (String(child.className || '').split(/\s+/).includes(name)) {
          out.push(child);
        }
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  closest() {
    return null;
  }
  focus() {}
  select() {}
  scrollIntoView() {}
}

/* ------------------------------------------------------------ fixtures */

function videoRenderer(id, views, age, length, title) {
  return {
    videoId: id,
    title: { runs: [{ text: title || 'Upload ' + id.slice(-2) }] },
    viewCountText: { simpleText: views + ' views' },
    publishedTimeText: { simpleText: age + ' weeks ago' },
    lengthText: { simpleText: length },
    ownerText: {
      runs: [{ text: 'Craft Labs', navigationEndpoint: { browseEndpoint: { browseId: 'UC_craft_labs' } } }]
    },
    thumbnail: { thumbnails: [{ url: 'https://i.ytimg.com/vi/' + id + '/hqdefault.jpg' }] }
  };
}

const channelVideos = Array.from({ length: 12 }, (_, index) =>
  videoRenderer(
    'vid' + String(index).padStart(9, '0'),
    String((index + 1) * (index % 3 === 0 ? 40 : 6)) + 'K',
    index + 1,
    '12:0' + (index % 9),
    'Craft build ' + (index + 1)
  )
);

function page(data) {
  return (
    '<html><head><meta property="og:title" content="Craft Labs">' +
    '<meta property="og:image" content="https://yt3.googleusercontent.com/avatar.jpg"></head><body>' +
    '<script>var ytInitialData = ' + JSON.stringify(data) + ';</script></body></html>'
  );
}

const CHANNEL_HTML = page({
  header: {
    pageHeaderViewModel: {
      title: { dynamicTextViewModel: { text: { simpleText: 'Craft Labs' } } },
      metadata: {
        contentMetadataViewModel: {
          metadataRows: [
            {
              metadataParts: [
                { text: { simpleText: '@craftlabs · 18.2K subscribers' } },
                { text: { simpleText: '240 videos' } }
              ]
            }
          ]
        }
      }
    }
  },
  contents: { gridRenderer: { items: channelVideos.map((renderer) => ({ videoRenderer: renderer })) } }
});

const CHANNEL_SEARCH_HTML = page({
  contents: {
    sectionListRenderer: {
      contents: [
        {
          itemSectionRenderer: {
            contents: [
              {
                channelRenderer: {
                  channelId: 'UC_craft_labs',
                  title: { simpleText: 'Craft Labs' },
                  subscriberCountText: { simpleText: '@craftlabs · 18.2K subscribers' },
                  videoCountText: { simpleText: '240 videos' },
                  descriptionSnippet: { runs: [{ text: 'Rust and woodworking builds' }] },
                  thumbnail: { thumbnails: [{ url: 'https://yt3.googleusercontent.com/avatar.jpg' }] }
                }
              }
            ]
          }
        }
      ]
    }
  }
});

const SEARCH_HTML = page({
  contents: {
    sectionListRenderer: {
      contents: [
        {
          itemSectionRenderer: {
            contents: [
              { videoRenderer: videoRenderer('dQw4w9WgXcQ', '1.2M', 3, '14:05', 'Rust GUI in 2026') },
              { videoRenderer: videoRenderer('abcdefghijk', '890K', 2, '9:12', 'Rust GUI mistakes') },
              { videoRenderer: videoRenderer('lmnopqrstuv', '45K', 5, '0:45', 'Rust GUI short') }
            ]
          }
        }
      ]
    }
  }
});

const PLAYER = {
  videoDetails: {
    videoId: 'dQw4w9WgXcQ',
    title: 'Rust GUI in 2026: 7 Proven Patterns',
    author: 'Craft Labs',
    channelId: 'UC_craft_labs',
    viewCount: '412345',
    lengthSeconds: '612',
    keywords: ['rust', 'gui', 'egui'],
    shortDescription: 'A complete walkthrough.\n\nChapters\n0:00 Intro\n1:20 Setup'
  },
  microformat: {
    playerMicroformatRenderer: {
      publishDate: '2026-12-14',
      uploadDate: '2026-12-14',
      category: 'Science & Technology',
      ownerProfileUrl: 'http://www.youtube.com/@craftlabs'
    }
  },
  captions: {
    playerCaptionsTracklistRenderer: {
      captionTracks: [
        {
          baseUrl: 'https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ&lang=en',
          languageCode: 'en',
          name: { simpleText: 'English' }
        }
      ]
    }
  }
};

const WATCH_HTML =
  '<html><head><script>var ytInitialPlayerResponse = ' + JSON.stringify(PLAYER) + ';</script></head><body>' +
  '<script>var ytInitialData = ' +
  JSON.stringify({
    contents: { twoColumnWatchNextResults: { results: { results: { contents: [] } } } },
    likeButton: { likeButtonViewModel: { accessibilityText: 'like this video along with 4,201 other people' } },
    engagementPanels: [{ engagementPanelSectionListRenderer: { content: { commentEntryPointRenderer: {} } } }]
  }) +
  ';</script></body></html>';

const JSON3 = JSON.stringify({
  events: [
    { tStartMs: 0, dDurationMs: 2000, segs: [{ utf8: 'welcome back to the channel' }] },
    { tStartMs: 2000, dDurationMs: 2000, segs: [{ utf8: 'today we build a rust gui' }] },
    { tStartMs: 61000, dDurationMs: 2000, segs: [{ utf8: 'first step is the setup' }] },
    { tStartMs: 130000, dDurationMs: 2000, segs: [{ utf8: 'then we draw the layout' }] }
  ]
});

const SUGGEST_PAYLOAD = JSON.stringify([
  'rust gui',
  ['rust gui egui', 'rust gui tauri', 'rust gui 2026', 'rust gui egui tutorial']
]);

/* -------------------------------------------------------------- launch */

function launch() {
  const ids = new Map();
  const html = fs.readFileSync(path.join(SRC, 'index.html'), 'utf8');
  const tabs = [];
  for (const match of html.matchAll(/<button class="tab[^"]*"[^>]*data-screen="([a-z]+)"/g)) {
    const node = new Node('button');
    node.className = 'tab';
    node.setAttribute('data-screen', match[1]);
    tabs.push(node);
  }

  function byId(id) {
    if (!ids.has(id)) {
      const node = new Node('div');
      node.id = id;
      ids.set(id, node);
    }
    return ids.get(id);
  }

  for (const id of [
    'channel-input',
    'channel-hits',
    'home-status',
    'home-dashboard',
    'home-kpis',
    'home-uploads',
    'niche-input',
    'outlier-filters',
    'outliers-summary',
    'outlier-list',
    'outlier-status',
    'ideas-deck',
    'idea-card',
    'idea-counter',
    'ideas-source',
    'ideas-empty',
    'ideas-status',
    'coach-log',
    'coach-chips',
    'coach-input',
    'coach-status',
    'coach-provider-note',
    'optimize-picker',
    'optimize-url',
    'optimize-status',
    'optimize-panel',
    'opt-ring',
    'opt-score-label',
    'opt-top-fix',
    'opt-parts',
    'opt-title',
    'opt-title-count',
    'opt-description',
    'opt-tags',
    'opt-tag-count',
    'keyword-chips',
    'thumb-text',
    'thumb-color',
    'thumb-contrast',
    'thumb-audit',
    'transcript-box',
    'transcript-chapters',
    'feed-preview',
    'feed-mode',
    'feed-theme',
    'ai-provider',
    'ai-key',
    'ai-model',
    'ai-endpoint',
    'ai-status',
    'setting-language',
    'app-info',
    'export-status',
    'connect-form',
    'scan-form',
    'coach-form',
    'optimize-form',
    'section-home',
    'section-outliers',
    'section-ideas',
    'section-coach',
    'section-optimize',
    'section-settings'
  ]) {
    byId(id);
  }

  const document = {
    readyState: 'complete',
    documentElement: new Node('html'),
    body: new Node('body'),
    listeners: Object.create(null),
    getElementById: byId,
    createElement: (tag) => new Node(tag),
    createElementNS: (ns, tag) => new Node(tag),
    createTextNode: (text) => {
      const node = new Node('#text');
      node._text = String(text);
      return node;
    },
    querySelectorAll: (selector) => (selector === '.tab' ? tabs : []),
    querySelector: () => null,
    addEventListener(type, handler) {
      document.listeners[type] = handler;
    },
    execCommand: () => true
  };

  const seen = [];
  const invoked = [];
  const aiCalls = [];
  const eventHandlers = [];

  function emit(event, payload) {
    for (const entry of eventHandlers) {
      if (entry.name === event) {
        entry.handler({ event, payload });
      }
    }
  }

  async function invoke(command, args) {
    invoked.push(command);
    const url = String((args && args.url) || '');
    seen.push({ command, url, language: args && args.language });
    if (command === 'vc_app_info') {
      return {
        version: '1.2.0',
        platform: 'linux',
        arch: 'x86_64',
        data_dir: '/home/user/.local/share/vidcraft'
      };
    }
    if (command === 'vc_write_export') {
      return '/home/user/.local/share/vidcraft/' + args.name;
    }
    if (command === 'vc_fetch_bytes') {
      return { status: 500, base64: '', content_type: 'image/jpeg' };
    }
    if (command === 'vc_ai_chat') {
      const request = args && args.request;
      aiCalls.push(request);
      const prompt = String((request.messages.slice(-1)[0] || {}).content || '').slice(0, 40);
      const answer = 'Model answer for: ' + prompt;
      // Stream it the way Rust does: fragments over `vc_ai_delta`, then the
      // complete text as the return value.
      if (request.stream) {
        const half = Math.ceil(answer.length / 2);
        emit('vc_ai_delta', { provider: request.provider, text: answer.slice(0, half) });
        emit('vc_ai_delta', { provider: request.provider, text: answer.slice(half) });
      }
      return {
        text: answer,
        provider: request.provider,
        model: request.model || 'default-model'
      };
    }
    if (command !== 'vc_http') {
      throw new Error('unexpected bridge command ' + command);
    }
    if (url.includes('suggestqueries')) {
      return { status: 200, body: SUGGEST_PAYLOAD, content_type: 'application/json' };
    }
    if (url.includes('timedtext')) {
      return { status: 200, body: JSON3, content_type: 'application/json' };
    }
    if (url.includes('search_query=') && url.includes('sp=EgIQAg')) {
      return { status: 200, body: CHANNEL_SEARCH_HTML, content_type: 'text/html' };
    }
    if (url.includes('/results?search_query=')) {
      return { status: 200, body: SEARCH_HTML, content_type: 'text/html' };
    }
    if (url.includes('/watch')) {
      return { status: 200, body: WATCH_HTML, content_type: 'text/html' };
    }
    if (url.includes('/channel/') || url.includes('/@')) {
      return { status: 200, body: CHANNEL_HTML, content_type: 'text/html' };
    }
    return { status: 404, body: 'not found', content_type: 'text/plain' };
  }

  const storage = new Map();
  const sandbox = {
    console,
    JSON,
    Math,
    Date,
    Number,
    String,
    Array,
    Object,
    RegExp,
    Intl,
    Set,
    Map,
    Promise,
    Error,
    parseInt,
    parseFloat,
    isNaN,
    document,
    navigator: { clipboard: { writeText: async () => {} }, userAgent: 'vidcraft-test' },
    localStorage: {
      getItem: (key) => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => storage.set(key, String(value)),
      removeItem: (key) => storage.delete(key)
    },
    location: { href: 'tauri://localhost/' },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    atob: (value) => Buffer.from(String(value), 'base64').toString('binary'),
    Blob: class Blob {
      constructor(parts, options) {
        this.parts = parts;
        this.type = (options && options.type) || '';
      }
    },
    Uint8Array,
    Image: class Image {
      set src(value) {
        this._src = value;
        if (this.onerror) {
          this.onerror(new Error('no canvas in the test harness'));
        }
      }
    },
    scrollTo: () => {},
    confirm: () => true,
    __TAURI__: {
      core: { invoke },
      event: {
        listen: async (name, handler) => {
          const entry = { name, handler };
          eventHandlers.push(entry);
          return () => {
            const index = eventHandlers.indexOf(entry);
            if (index !== -1) {
              eventHandlers.splice(index, 1);
            }
          };
        }
      }
    }
  };
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;
  vm.createContext(sandbox);

  for (const file of [
    'vendor/yt-parser.js',
    'vendor/local-db.js',
    'vendor/charts.js',
    'vendor/ai-engine.js',
    'scoring.js',
    'local-db.js',
    'yt-parser.js',
    'ai-local.js',
    'studio-core.js'
  ]) {
    vm.runInContext(fs.readFileSync(path.join(SRC, file), 'utf8'), sandbox, { filename: file });
  }
  vm.runInContext(fs.readFileSync(path.join(SRC, 'app.js'), 'utf8'), sandbox, { filename: 'app.js' });

  const tick = (ms) => new Promise((resolve) => setTimeout(resolve, ms === undefined ? 20 : ms));

  function nav(screen) {
    const item = tabs.find((node) => node.getAttribute('data-screen') === screen);
    if (!item) {
      throw new Error('no tab for ' + screen);
    }
    document.listeners.click({ target: { closest: () => item } });
    return item;
  }

  function openSettings() {
    byId('btn-settings').setAttribute('data-section', 'settings');
    document.listeners.click({ target: { closest: () => byId('btn-settings') } });
  }

  return { byId, document, sandbox, seen, invoked, aiCalls, eventHandlers, storage, tick, nav, openSettings, tabs };
}

module.exports = { launch };
