/**
 * Content-script tests.
 *
 * `content.js` is the only file that touches live YouTube pages, so it is
 * exercised in a `vm` sandbox with a stub document: enough surface for the
 * module to load, no DOM implementation to maintain. The pure helpers it
 * exports through `__test` cover routing, keyword inference and the SEO audit
 * input the sidebar feeds into `scoring.seo.audit`.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const EXT = path.join(__dirname, '..');

function fakeDocument() {
  const listeners = {};
  return {
    listeners,
    body: null,
    readyState: 'loading',
    documentElement: {
      attrs: {},
      setAttribute(name, value) {
        this.attrs[name] = value;
      }
    },
    addEventListener(type, handler) {
      (listeners[type] = listeners[type] || []).push(handler);
    },
    removeEventListener() {},
    createElement() {
      throw new Error('createElement must not be called before boot');
    },
    getElementById() {
      return null;
    },
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [];
    }
  };
}

function load() {
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Date,
    JSON,
    Math,
    Promise
  };
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;
  sandbox.location = { href: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' };
  sandbox.navigator = { language: 'en-US', userAgent: 'node' };
  sandbox.document = fakeDocument();
  sandbox.MutationObserver = class {
    observe() {}
    disconnect() {}
  };
  sandbox.fetch = () => Promise.reject(new Error('offline'));
  sandbox.chrome = {
    runtime: {
      sendMessage(message, callback) {
        if (callback) {
          callback({ ok: true, settings: {} });
        }
      },
      lastError: null,
      onMessage: { addListener() {} }
    },
    storage: {
      local: { get: (_keys, callback) => callback({}), set: (_value, callback) => callback && callback() },
      sync: { get: (_keys, callback) => callback({}), set: (_value, callback) => callback && callback() }
    }
  };

  vm.createContext(sandbox);
  const files = [
    'src/scoring.js',
    'src/vendor/yt-parser.js',
    'src/vendor/charts.js',
    'src/vendor/ai-engine.js',
    'src/yt-parser.js',
    'src/ai-local.js',
    'src/content.js'
  ];
  for (const file of files) {
    const source = fs.readFileSync(path.join(EXT, file), 'utf8');
    vm.runInContext(source, sandbox, { filename: file });
  }
  return sandbox;
}

const sandbox = load();
const content = sandbox.VidCraftContent;

test('content script registers its public surface', () => {
  assert.ok(content, 'VidCraftContent is exported');
  assert.strictEqual(typeof content.boot, 'function');
  assert.strictEqual(typeof content.onNavigate, 'function');
  assert.strictEqual(typeof content.initWatch, 'function');
  assert.strictEqual(typeof content.initSerp, 'function');
  assert.strictEqual(typeof content.decorateFeed, 'function');
});

test('boot defers to DOMContentLoaded when there is no body yet', () => {
  // The module self-boots on load, which already registered one readiness hook.
  assert.strictEqual(sandbox.document.listeners.DOMContentLoaded.length, 1);
  content.boot();
  assert.strictEqual(sandbox.document.listeners.DOMContentLoaded.length, 2);
});

test('pageType routes every YouTube surface', () => {
  const { pageType } = content.__test;
  assert.strictEqual(pageType('https://www.youtube.com/watch?v=abc'), 'watch');
  assert.strictEqual(pageType('https://m.youtube.com/watch?v=abc'), 'watch');
  assert.strictEqual(pageType('https://www.youtube.com/shorts/abc'), 'shorts');
  assert.strictEqual(pageType('https://www.youtube.com/results?search_query=rust'), 'search');
  assert.strictEqual(pageType('https://www.youtube.com/@mkbhd'), 'channel');
  assert.strictEqual(pageType('https://www.youtube.com/channel/UC123/videos'), 'channel');
  assert.strictEqual(pageType('https://studio.youtube.com/channel/UC123/videos'), 'studio');
  assert.strictEqual(pageType('https://www.youtube.com/'), 'feed');
  assert.strictEqual(pageType(''), 'feed');
  assert.strictEqual(pageType(undefined), 'feed');
});

test('watch routes win over the generic query-string test', () => {
  const { pageType } = content.__test;
  assert.strictEqual(pageType('https://www.youtube.com/feed/subscriptions?x=1'), 'feed');
  assert.strictEqual(pageType('https://m.youtube.com/watch?app=desktop&v=abc'), 'watch');
});

test('inferKeyword prefers hashtags, then tags, then the title', () => {
  const { inferKeyword } = content.__test;
  assert.strictEqual(inferKeyword({ hashtags: ['#RustLang'], tags: ['rust'], title: 'x' }), '#rustlang');
  assert.strictEqual(inferKeyword({ hashtags: [], tags: ['Mechanical Keyboards'], title: 'x' }), 'mechanical keyboards');
  assert.strictEqual(inferKeyword({ title: 'Building a Rust GUI From Scratch' }), 'building rust gui');
  assert.strictEqual(inferKeyword({ title: 'a b c' }), '');
  assert.strictEqual(inferKeyword(null), '');
});

test('buildAuditInput mirrors the fields scoring.seo.audit needs', () => {
  const { buildAuditInput } = content.__test;
  const input = buildAuditInput(
    {
      title: 'Rust GUI tutorial',
      description: 'desc',
      tags: ['rust'],
      hashtags: ['#rust'],
      likes: 10,
      comments: 2,
      views: 1000,
      durationSeconds: 600,
      isShort: false
    },
    { thumbnailScore: 13.2 }
  );
  assert.strictEqual(input.keyword, '#rust');
  assert.strictEqual(input.title, 'Rust GUI tutorial');
  assert.strictEqual(input.thumbnailScore, 13.2);
  assert.strictEqual(input.views, 1000);
  assert.strictEqual(input.isShort, false);
});

test('the audit input produces a real 100-point score', () => {
  const { buildAuditInput } = content.__test;
  const scoring = sandbox.VidCraftScoring;
  const audit = scoring.seo.audit(
    buildAuditInput({
      title: 'Rust GUI Tutorial: Build a Desktop App in 20 Minutes',
      description: 'A complete walkthrough with timestamps and links to the source code.',
      tags: ['rust', 'gui', 'tutorial'],
      hashtags: ['#rust'],
      likes: 950,
      comments: 120,
      views: 40000,
      durationSeconds: 1200
    })
  );
  assert.ok(audit.total > 0 && audit.total <= 100, `unexpected total ${audit.total}`);
  assert.ok(['S', 'A', 'B', 'C', 'D'].includes(audit.grade));
  assert.ok(Array.isArray(audit.tips));
});

test('verdictKind maps every opportunity verdict to a badge tone', () => {
  const { verdictKind } = content.__test;
  assert.strictEqual(verdictKind('Goldmine'), 'goldmine');
  assert.strictEqual(verdictKind('Worth Targeting'), 'worth');
  assert.strictEqual(verdictKind('Crowded'), 'crowded');
  assert.strictEqual(verdictKind('Avoid'), 'avoid');
  assert.strictEqual(verdictKind('No Data'), 'neutral');
  assert.strictEqual(verdictKind(undefined), 'neutral');
});

test('tierKind maps outlier tiers to badge tones', () => {
  const { tierKind } = content.__test;
  assert.strictEqual(tierKind('viral'), 'viral');
  assert.strictEqual(tierKind('strong'), 'strong');
  assert.strictEqual(tierKind('solid'), 'worth');
  assert.strictEqual(tierKind('normal'), 'neutral');
  assert.strictEqual(tierKind(''), 'neutral');
});

test('settings default to every surface enabled before the worker answers', () => {
  assert.deepStrictEqual(
    JSON.parse(JSON.stringify(sandbox.VidCraftContent.state)),
    {
      route: '',
      record: null,
      metrics: null,
      audit: null,
      thumbnail: null,
      thumbnailAudit: null,
      outlier: null,
      keyword: '',
      keywordScore: null,
      coachPlan: null,
      busy: false,
      channelMedians: {}
    }
  );
});
