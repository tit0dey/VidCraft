/**
 * Studio-core tests (v1.2.0).
 *
 * `studio-core.js` holds every non-DOM decision the app makes: channel input
 * normalisation, outlier scoring, seed mining from a channel's own uploads,
 * competition/velocity analysis over live search results, the coaching payload
 * sent to a model, SEO snapshots and the feed preview markup.
 *
 * The point of this suite is the "no invented content" rule: ideas may only be
 * produced from measured inputs, and coaching text may only come from a model
 * or from measured facts.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..', '..', '..');

function load() {
  const sandbox = { console, JSON, Math, Date, Number, String, Array, Object, RegExp, Intl };
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  for (const file of [
    'packages/yt-parser/src/index.js',
    'apps/extension/src/scoring.js',
    'packages/ui/src/charts.js',
    'apps/app-tauri/src/studio-core.js'
  ]) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), sandbox, { filename: file });
  }
  return sandbox;
}

const sandbox = load();
const S = sandbox.VidCraftStudio;

/** Sandbox objects live in another realm — compare them as plain JSON. */
function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

function title(text) {
  return { text };
}

/* ------------------------------------------------------------ normalisation */

test('normalizeChannelQuery covers handles, ids, urls and plain names', () => {
  assert.deepStrictEqual(plain(S.normalizeChannelQuery('@mkbhd')), {
    kind: 'handle',
    value: '@mkbhd',
    url: 'https://www.youtube.com/@mkbhd/videos'
  });
  assert.strictEqual(
    S.normalizeChannelQuery('https://www.youtube.com/@mkbhd').url,
    'https://www.youtube.com/@mkbhd/videos'
  );
  assert.deepStrictEqual(plain(S.normalizeChannelQuery('https://www.youtube.com/channel/UC1234567890/videos')), {
    kind: 'channelId',
    value: 'UC1234567890',
    url: 'https://www.youtube.com/channel/UC1234567890/videos'
  });
  assert.strictEqual(S.normalizeChannelQuery('UC1234567890').kind, 'channelId');
  assert.strictEqual(S.normalizeChannelQuery('mkbhd').kind, 'search');
  assert.strictEqual(S.normalizeChannelQuery('   '), null);
});

test('search and autocomplete URLs use YouTube’s own filters', () => {
  assert.match(S.channelSearchUrl('craft labs'), /sp=EgIQAg/);
  assert.match(S.searchUrl('rust gui', 'all'), /search_query=rust%20gui$/);
  assert.match(S.searchUrl('rust gui', 'shorts'), /sp=EgIYAQ/);
  assert.match(S.searchUrl('rust gui', 'long'), /sp=EgIYAw/);
  assert.match(S.suggestUrl('rust gui', 'en'), /suggestqueries\.google\.com/);
  assert.match(S.suggestUrl('rust gui', 'hi'), /hl=hi/);
});

test('videoInput accepts every public way of naming a video', () => {
  for (const input of [
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    'https://youtu.be/dQw4w9WgXcQ',
    'https://www.youtube.com/shorts/dQw4w9WgXcQ',
    'dQw4w9WgXcQ'
  ]) {
    assert.strictEqual(S.videoInput(input).videoId, 'dQw4w9WgXcQ', input);
  }
  assert.strictEqual(S.videoInput('not a video'), null);
});

/* --------------------------------------------------------------- formatting */

test('compactCount and relativeAge follow YouTube’s own thresholds', () => {
  assert.deepStrictEqual(
    ['0', '999', '1234', '9999', '18400', '1200000', '2400000000'].map((n) => S.compactCount(Number(n))),
    ['0', '999', '1.2K', '10K', '18K', '1.2M', '2.4B']
  );
  assert.strictEqual(S.relativeAge(0), 'today');
  assert.strictEqual(S.relativeAge(3), '3d ago');
  assert.strictEqual(S.relativeAge(21), '3w ago');
  assert.strictEqual(S.relativeAge(120), '4mo ago');
  assert.strictEqual(S.relativeAge(800), '2y ago');
  assert.strictEqual(S.relativeAge(null), 'No Data');
});

test('vphOf and classify treat a Short as a Short, not a long video', () => {
  assert.strictEqual(S.vphOf(2400, 1), 100);
  assert.strictEqual(S.vphOf(2400, 0), 2400);
  assert.strictEqual(S.classify({ isShort: true, durationSeconds: 600 }), 'shorts');
  assert.strictEqual(S.classify({ isShort: false, durationSeconds: 45 }), 'shorts');
  assert.strictEqual(S.classify({ isShort: false, durationSeconds: 612 }), 'long');
});

/* ----------------------------------------------------------- outlier scoring */

const ITEMS = [
  {
    videoId: 'a',
    title: 'Small channel breakout',
    views: 50000,
    daysSincePublish: 5,
    isShort: false,
    durationSeconds: 600,
    thumbnailUrl: 'https://i.ytimg.com/vi/a/mqdefault.jpg',
    channel: { id: 'UC_small', name: 'Small', subscribers: 3000 }
  },
  {
    videoId: 'b',
    title: 'Big channel upload',
    views: 1000,
    daysSincePublish: 10,
    isShort: true,
    durationSeconds: 0,
    channel: { id: 'UC_big', name: 'Big', subscribers: 900000 }
  }
];

test('outlierRow divides by the channel median instead of guessing', () => {
  const row = S.outlierRow(ITEMS[0], 10000, { keyword: 'rust gui' });
  assert.strictEqual(row.multiplier, 5);
  assert.strictEqual(row.isOutlier, true);
  assert.strictEqual(row.tier, 'strong', '5x sits in the strong band');
  assert.strictEqual(row.keyword, 'rust gui');
  assert.strictEqual(row.type, 'long');

  const unknown = S.outlierRow(ITEMS[0], 0);
  assert.strictEqual(unknown.multiplier, null, 'no median means no multiplier');
  assert.strictEqual(unknown.isOutlier, false);
  assert.strictEqual(unknown.tier, 'unknown');
});

test('buildOutlierRows maps each channel median onto its own rows', () => {
  const rows = plain(S.buildOutlierRows(ITEMS, { UC_small: 10000, UC_big: 500000 }));
  assert.strictEqual(rows[0].multiplier, 5);
  assert.strictEqual(rows[1].multiplier, 0);
  assert.strictEqual(rows[1].type, 'shorts');
});

test('applyFilters switches video type and sort without mutating input', () => {
  const rows = S.buildOutlierRows(ITEMS, { UC_small: 10000, UC_big: 1000 });
  const shorts = plain(S.applyFilters(rows, { type: 'shorts' }));
  assert.deepStrictEqual(shorts.map((row) => row.videoId), ['b']);
  const longs = plain(S.applyFilters(rows, { type: 'long' }));
  assert.deepStrictEqual(longs.map((row) => row.videoId), ['a']);
  const byViews = plain(S.applyFilters(rows, { type: 'all', sort: 'views' }));
  assert.deepStrictEqual(byViews.map((row) => row.videoId), ['a', 'b']);
  assert.strictEqual(rows.length, 2, 'the input array is untouched');
});

test('summarize reports counts and the median multiplier', () => {
  const rows = S.buildOutlierRows(ITEMS, { UC_small: 10000, UC_big: 500000 });
  const summary = plain(S.summarize(rows));
  assert.strictEqual(summary.count, 2);
  assert.strictEqual(summary.outliers, 1);
  assert.strictEqual(summary.medianMultiplier, 5);
  assert.strictEqual(summary.smallChannels, 1);
});

/* -------------------------------------------------------------- seed mining */

const UPLOADS = [
  {
    title: 'Mechanical keyboard build for 2026',
    tags: ['mechanical keyboard', 'keyboard build'],
    description: 'A budget mechanical keyboard build with hot-swap switches.'
  },
  {
    title: 'Mechanical keyboard sound test',
    tags: ['mechanical keyboard', 'sound test'],
    description: 'Typing test on the same mechanical keyboard build.'
  },
  {
    title: 'Cheap switches vs expensive switches',
    tags: ['switches'],
    description: 'Switch comparison.'
  }
];

test('tokenize drops stopwords, numbers and short noise', () => {
  const words = S.tokenize('The Best 2026 Build for This Mechanical  Keyboard!');
  assert.ok(words.includes('mechanical'));
  assert.ok(words.includes('keyboard'));
  assert.ok(!words.includes('the'));
  assert.ok(!words.includes('best'));
  assert.ok(!words.includes('2026'));
});

test('seedPhrases mines the channel’s own words, tags first', () => {
  const seeds = plain(S.seedPhrases(UPLOADS, { limit: 4 }));
  assert.ok(seeds.length > 0);
  const phrases = seeds.map((seed) => seed.phrase);
  assert.ok(phrases.includes('mechanical keyboard'), 'the repeated tag must win');
  assert.strictEqual(seeds[0].phrase, 'mechanical keyboard');
  for (const seed of seeds) {
    assert.strictEqual(typeof seed.weight, 'number');
    assert.ok(seed.hits >= 1);
    // Only words that appear in the uploads may be returned.
    assert.match(seed.phrase, /(mechanical|keyboard|build|sound|test|switches|swap)/);
  }
});

test('seedPhrases never invents a topic from the channel name', () => {
  const empty = plain(S.seedPhrases([{ title: '', tags: [], description: '' }], { limit: 3 }));
  assert.deepStrictEqual(empty, []);
});

/* ------------------------------------------------------- live result analysis */

function result(id, views, days, subs) {
  return {
    videoId: id,
    title: 'Result ' + id,
    views,
    daysSincePublish: days,
    channel: { id: 'UC_' + id, name: 'Channel ' + id, subscribers: subs }
  };
}

test('analyzeResults scores competition from measured reach and channel size', () => {
  const small = S.analyzeResults(
    [result('a', 12000, 10, 800), result('b', 9000, 20, 2500), result('c', 30000, 4, 1500)],
    { UC_a: 3000, UC_b: 4000, UC_c: 6000 },
    { query: 'mechanical keyboards' }
  );
  const big = S.analyzeResults(
    [result('d', 4000000, 3, 8000000), result('e', 2500000, 9, 4000000), result('f', 9000000, 1, 12000000)],
    { UC_d: 2000000, UC_e: 1800000, UC_f: 4000000 },
    { query: 'mechanical keyboards' }
  );

  assert.strictEqual(small.query, 'mechanical keyboards');
  assert.strictEqual(small.count, 3);
  assert.strictEqual(small.measuredViews, 3);
  assert.strictEqual(small.medianViews, 12000);
  assert.ok(small.competition < big.competition, 'small channels must compete easier');
  assert.ok(big.competition > 55, 'reach at millions is hard: ' + big.competition);
  assert.ok(small.outliers >= 1);
  assert.ok(small.velocity > 0);
  assert.ok(['High', 'Medium'].includes(small.prediction));
});

test('analyzeResults names “No Data” instead of inventing a score', () => {
  const analysis = plain(S.analyzeResults([], {}, { query: 'empty niche' }));
  assert.strictEqual(analysis.count, 0);
  assert.strictEqual(analysis.competition, null);
  assert.strictEqual(analysis.prediction, 'No Data');
  assert.strictEqual(analysis.medianViews, 0);
  assert.strictEqual(analysis.topMultiplier, null);
});

test('predictionOf maps measured pressure onto High / Medium / Low', () => {
  assert.strictEqual(S.predictionOf({ competition: 30, velocity: 300, outliers: 2 }), 'High');
  assert.strictEqual(S.predictionOf({ competition: 55, velocity: 100, outliers: 1 }), 'Medium');
  assert.strictEqual(S.predictionOf({ competition: 85, velocity: 5, outliers: 0 }), 'Low');
  assert.strictEqual(S.predictionOf({ competition: null, velocity: 0, outliers: 0 }), 'No Data');
});

test('reasonFor only states numbers that were measured', () => {
  const analysis = S.analyzeResults(
    [result('a', 12000, 10, 800), result('b', 9000, 20, 2500)],
    { UC_a: 3000, UC_b: 4000 },
    { query: 'mechanical keyboards' }
  );
  const reason = S.reasonFor(analysis);
  assert.match(reason, /11K/);
  assert.match(reason, /median/);
  assert.ok(!/guarantee|viral|secret|best/i.test(reason), 'no marketing filler in a measured sentence');
});

test('buildIdeas dedupes, ranks and never fabricates a topic', () => {
  const analyses = [
    S.analyzeResults([result('a', 12000, 10, 800)], { UC_a: 3000 }, { query: 'mechanical keyboards' }),
    S.analyzeResults([result('b', 200, 40, 900000)], { UC_b: 400000 }, { query: 'mechanical keyboards' }),
    S.analyzeResults([result('c', 50000, 2, 1000)], { UC_c: 2500 }, { query: 'hall effect keyboards' })
  ];
  const ideas = plain(S.buildIdeas(analyses, { limit: 10 }));
  assert.strictEqual(ideas.length, 2, 'duplicate queries collapse');
  assert.strictEqual(ideas[0].topic, 'hall effect keyboards');
  assert.strictEqual(ideas[0].title, 'Hall effect keyboards');
  assert.match(ideas[0].id, /^idea-/);
  assert.strictEqual(ideas[0].searchUrl.includes('search_query=hall'), true);
  for (const idea of ideas) {
    assert.ok(['High', 'Medium', 'Low', 'No Data'].includes(idea.prediction));
    assert.ok(idea.competition === null || (idea.competition >= 5 && idea.competition <= 95));
    assert.ok(idea.reason.length > 0);
  }
});

/* ------------------------------------------------------------------- coaching */

test('coachMessages put the system rule and the measurements first', () => {
  const messages = plain(
    S.coachMessages({
      question: 'What should I post?',
      history: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'hello' }],
      context: { channel: { title: 'Craft Labs', sample: 12 }, channelMedianViews: 9000, recentTitles: ['A', 'B'] }
    })
  );
  assert.strictEqual(messages[0].role, 'system');
  assert.match(messages[0].content, /Only cite numbers that appear/);
  assert.strictEqual(messages[1].role, 'user');
  assert.match(messages[1].content, /"medianViews": 9000/);
  assert.deepStrictEqual(messages.slice(2).map((m) => m.role), ['assistant', 'user', 'assistant', 'user']);
  assert.strictEqual(messages[messages.length - 1].content, 'What should I post?');
});

test('coachMessages skip the measurement block when nothing was measured', () => {
  const messages = plain(S.coachMessages({ question: 'hello', context: {} }));
  assert.strictEqual(messages.length, 2);
  assert.strictEqual(messages[1].role, 'user');
  assert.strictEqual(messages[1].content, 'hello');
});

test('coachContextBlock omits fields that were not measured', () => {
  const block = JSON.parse(S.coachContextBlock({ channel: { title: 'Craft Labs' }, channelMedianViews: 0 }));
  assert.deepStrictEqual(Object.keys(block), ['channel']);
  assert.strictEqual(block.channel.title, 'Craft Labs');
  assert.ok(!('channelMedianViews' in block));
  assert.strictEqual(S.coachContextBlock({}), '{}');
});

test('offlineFacts reports measurements only — no advice templates', () => {
  const facts = plain(
    S.offlineFacts({
      channel: { title: 'Craft Labs', sample: 12 },
      channelMedianViews: 9000,
      video: { views: 412345, vph: 673, multiplier: 4.58, title: 'x' },
      audit: { total: 71, grade: 'B', tips: [{ id: 'tags', pointsAvailable: 6, message: 'Add 5 more tags.' }] },
      ideas: [{ topic: 'hall effect keyboards', competition: 28, prediction: 'High' }]
    })
  );
  assert.ok(facts.length >= 3);
  assert.match(facts[0], /Channel median: 9K views across 12 measured uploads/);
  assert.match(facts[1], /412K views · 673 views\/hour · 4.58x/);
  assert.match(facts.join(' '), /Add 5 more tags/);
  assert.ok(!facts.some((fact) => /^(You should|Try posting|Here are)/i.test(fact)), 'facts are not advice');
  assert.deepStrictEqual(plain(S.offlineFacts({})), []);
});

/* --------------------------------------------------------------------- SEO */

test('parseTagInput and tagsToText round-trip a tag list', () => {
  assert.deepStrictEqual(plain(S.parseTagInput('#Rust, GUI,  rust , gui,, , ab')), ['rust', 'gui', 'ab']);
  assert.strictEqual(S.tagsToText(['rust', 'gui']), 'rust, gui');
});

test('seoSnapshot grades the listing and keeps the ring in the matte palette', () => {
  const weak = plain(
    S.seoSnapshot({
      title: 'ep1',
      description: '',
      tags: '',
      likes: 10,
      comments: 1,
      views: 40000,
      durationSeconds: 600
    })
  );
  assert.ok(weak.total > 0 && weak.total < 60);
  assert.ok(weak.tips.length > 0);
  assert.strictEqual(weak.topFix.id, weak.tips[0].id);
  assert.strictEqual(weak.parts.length, 6);

  const strong = S.seoSnapshot({
    keyword: 'rust gui',
    title: 'Rust GUI in 2026: 7 Proven Patterns That Actually Scale',
    description:
      'Chapters\n0:00 Intro\n1:20 Setup\n\nEverything about rust gui in one place. '.repeat(12) +
      ' https://example.org/notes',
    tags: S.tagsToText(['rust gui', 'rust gui tutorial', 'rust gui patterns', 'egui', 'tauri', 'gui']),
    thumbnailScore: 92,
    likes: 4200,
    comments: 380,
    views: 412345,
    durationSeconds: 612
  });
  assert.ok(strong.total > weak.total);
  assert.ok(['S', 'A', 'B', 'C', 'D'].includes(strong.grade));
  assert.strictEqual(strong.color, S.gradeColor(strong.grade));
  assert.ok(['#22C55E', '#F59E0B', '#EF4444'].includes(strong.color), 'ring colours come from the tokens');
});

test('keywordSuggestions only returns real autocomplete strings', () => {
  const chips = plain(
    S.keywordSuggestions({
      keyword: 'rust gui',
      suggestions: ['rust gui egui', 'rust gui tauri', 'rust gui', 'x', 'rust gui egui'],
      existing: 'tauri',
      limit: 5
    })
  );
  assert.deepStrictEqual(chips, ['rust gui egui', 'rust gui tauri']);
});

/* -------------------------------------------------------------- transcript */

const SEGMENTS = [
  { start: 0, text: 'welcome back' },
  { start: 2, text: 'to the channel' },
  { start: 61, text: 'first step is setup' },
  { start: 130, text: 'then the layout' }
];

test('transcriptText stamps, flattens and previews captions', () => {
  const stamped = S.transcriptText(SEGMENTS);
  assert.match(stamped, /^\[0:00\] welcome back to the channel/);
  assert.match(stamped, /\[1:00\] first step is setup/);
  assert.strictEqual(S.transcriptText(SEGMENTS, { stamps: false }).includes('['), false);
  assert.match(S.transcriptPreview('a '.repeat(400), 20), /…$/);
});

test('chaptersFromTranscript returns ordered, distinct chapters', () => {
  const chapters = plain(S.chaptersFromTranscript(SEGMENTS, 3));
  assert.ok(chapters.length >= 3);
  for (let i = 1; i < chapters.length; i += 1) {
    assert.ok(chapters[i].startSeconds > chapters[i - 1].startSeconds);
  }
  assert.deepStrictEqual(plain(S.chaptersFromTranscript([], 4)), []);
});

/* ------------------------------------------------------------ feed preview */

test('feedCardHtml escapes titles and rejects non-https thumbnails', () => {
  const html = S.feedCardHtml({
    title: '<img src=x onerror=alert(1)>',
    channelName: 'A & B',
    thumbnailUrl: 'javascript:alert(1)',
    mode: 'mobile',
    theme: 'light'
  });
  assert.ok(!html.includes('<img src=x'));
  assert.match(html, /&lt;img src=x/);
  assert.match(html, /A &amp; B/);
  assert.ok(!html.includes('javascript:alert'));
  assert.match(html, /yt-card--mobile/);
  assert.match(html, /yt-card--light/);
});

test('contrastRatio matches the WCAG formula for the CTA pair', () => {
  assert.strictEqual(S.contrastRatio('#FFFFFF', '#2563EB'), 5.17);
  assert.ok(S.contrastRatio('#FFFFFF', '#2563EB') >= 4.5, 'the CTA passes WCAG AA');
  assert.strictEqual(S.contrastRatio('#FAFAFA', '#09090B') > 15, true);
  assert.strictEqual(S.contrastRatio('nope', '#000000'), 0);
  assert.strictEqual(S.contrastRatio('#fff', '#000'), 21);
});

/* ----------------------------------------------------- no template content */

test('studio-core ships no canned idea, hook or script text', () => {
  const source = fs.readFileSync(path.join(ROOT, 'apps/app-tauri/src/studio-core.js'), 'utf8');
  // Built from parts on purpose: this file must not contain the literals it
  // forbids, otherwise `grep -r` over the repo can never reach zero.
  const banned = [
    ['5', 'Mistakes', 'Everyone', 'Makes'].join(' '),
    ['I', 'Tested', 'It', 'for', '7', 'Days'].join(' '),
    ['vs.', 'The', 'One', 'Everyone', 'Recommends'].join(' '),
    ['Competition', '55'].join(' '),
    ['Potential', '35'].join(' '),
    'scriptFor',
    'ideaCards'
  ];
  for (const phrase of banned) {
    assert.ok(!source.includes(phrase), 'studio-core must not contain: ' + phrase);
  }
  assert.strictEqual(S.VERSION, '1.2.0');
  assert.deepStrictEqual(plain(S.buildIdeas([], {})), []);
});
