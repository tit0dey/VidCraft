/**
 * Studio-core tests.
 *
 * `studio-core.js` holds every piece of the Android/desktop app that is not DOM
 * code, so the app's behaviour can be verified without a WebView: channel input
 * normalisation, outlier filtering/ranking, idea generation, script building,
 * SEO snapshots, transcript formatting and the feed-preview markup (including
 * its escaping).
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
    'packages/ai-engine/src/index.js',
    'packages/ui/src/charts.js',
    'apps/app-tauri/src/studio-core.js'
  ]) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), sandbox, { filename: file });
  }
  return sandbox;
}

const sandbox = load();

// Objects produced inside the sandbox have a different realm's prototypes, so
// compare them as plain JSON instead of by identity of Object.prototype.
function plain(value) {
  return JSON.parse(JSON.stringify(value));
}
const S = sandbox.VidCraftStudio;
const engine = sandbox.VidCraftAiEngine.createEngine({ env: {} });

/* ------------------------------------------------------------------ *
 * Input normalisation
 * ------------------------------------------------------------------ */

test('normalizeChannelQuery handles handles, ids, urls and names', () => {
  assert.deepStrictEqual(plain(S.normalizeChannelQuery('@mkbhd')), {
    kind: 'handle',
    value: '@mkbhd',
    url: 'https://www.youtube.com/@mkbhd/videos'
  });
  assert.strictEqual(S.normalizeChannelQuery('https://www.youtube.com/@mkbhd').url, 'https://www.youtube.com/@mkbhd/videos');
  assert.strictEqual(
    S.normalizeChannelQuery('https://youtube.com/@mkbhd/videos').url,
    'https://www.youtube.com/@mkbhd/videos',
    'urls are canonicalised to www so the backend allowlist always matches'
  );
  assert.strictEqual(
    S.normalizeChannelQuery('https://www.youtube.com/channel/UCBJycsmduvYEL83R_U4JriQ').kind,
    'channelId'
  );
  assert.strictEqual(S.normalizeChannelQuery('UCBJycsmduvYEL83R_U4JriQ').url, 'https://www.youtube.com/channel/UCBJycsmduvYEL83R_U4JriQ/videos');
  assert.strictEqual(S.normalizeChannelQuery('mkbhd tech reviews').kind, 'search');
  assert.ok(S.normalizeChannelQuery('mrbeast').url.includes('search_query=mrbeast'));
  assert.strictEqual(S.normalizeChannelQuery(''), null);
  assert.strictEqual(S.normalizeChannelQuery('   '), null);
  assert.strictEqual(S.normalizeChannelQuery(null), null);
});

test('videoInput accepts every YouTube link shape and rejects noise', () => {
  const id = 'dQw4w9WgXcQ';
  for (const input of [
    'https://www.youtube.com/watch?v=' + id,
    'https://youtu.be/' + id,
    'https://www.youtube.com/shorts/' + id,
    'https://m.youtube.com/watch?v=' + id + '&t=42s',
    id
  ]) {
    assert.deepStrictEqual(plain(S.videoInput(input)), { videoId: id, url: 'https://www.youtube.com/watch?v=' + id }, input);
  }
  assert.strictEqual(S.videoInput('not a video'), null);
  assert.strictEqual(S.videoInput(''), null);
});

test('searchUrl applies the shorts and long-form filters', () => {
  assert.ok(S.searchUrl('minecraft', 'all').includes('search_query=minecraft'));
  assert.ok(!S.searchUrl('minecraft', 'all').includes('sp='));
  assert.ok(S.searchUrl('minecraft', 'shorts').includes('sp=EgIYAQ'));
  assert.ok(S.searchUrl('minecraft', 'long').includes('sp=EgIYAw'));
});

test('nicheFromChannel prefers the handle, then cleans the title', () => {
  assert.strictEqual(S.nicheFromChannel({ handle: '@craft-labs' }), 'craft labs');
  assert.strictEqual(S.nicheFromChannel({ title: 'Craft Labs — Builds Things Weekly' }), 'craft labs builds');
  assert.strictEqual(S.nicheFromChannel({ title: 'The Channel' }), '');
  assert.strictEqual(S.nicheFromChannel(null), '');
});

/* ------------------------------------------------------------------ *
 * Formatting
 * ------------------------------------------------------------------ */

test('compactCount and relativeAge match YouTube conventions', () => {
  assert.strictEqual(S.compactCount(999), '999');
  assert.strictEqual(S.compactCount(1200), '1.2K');
  assert.strictEqual(S.compactCount(18200), '18K');
  assert.strictEqual(S.compactCount(2400000), '2.4M');
  assert.strictEqual(S.compactCount(1500000000), '1.5B');
  assert.strictEqual(S.relativeAge(0.2), 'today');
  assert.strictEqual(S.relativeAge(3), '3d ago');
  assert.strictEqual(S.relativeAge(14), '2w ago');
  assert.strictEqual(S.relativeAge(90), '3mo ago');
  assert.strictEqual(S.relativeAge(730), '2y ago');
  assert.strictEqual(S.relativeAge(null), 'new');
  assert.strictEqual(S.relativeAge(undefined), 'new');
  assert.strictEqual(S.relativeAge(''), 'new');
});

/* ------------------------------------------------------------------ *
 * Outlier engine
 * ------------------------------------------------------------------ */

function row(overrides) {
  return Object.assign(
    {
      videoId: 'vid00000001',
      title: 'Sample',
      thumbnailUrl: 'https://i.ytimg.com/vi/vid00000001/mq.jpg',
      channel: { id: 'U1', name: 'Chan', subscribers: 20000 },
      views: 100000,
      daysSincePublish: 3,
      durationSeconds: 600,
      isShort: false
    },
    overrides || {}
  );
}

test('outlierRow computes multiplier, tier and VPH from real numbers', () => {
  const built = S.outlierRow(row({}), 20000, { keyword: 'minecraft' });
  assert.strictEqual(built.multiplier, 5);
  assert.strictEqual(built.tier, 'strong');
  assert.strictEqual(built.isOutlier, true);
  assert.strictEqual(built.type, 'long');
  assert.strictEqual(built.keyword, 'minecraft');
  assert.ok(built.vph > 1000, 'vph uses hours, not days');
  assert.strictEqual(built.channelSubs, 20000);
});

test('outlierRow leaves the multiplier unknown when there is no baseline', () => {
  const built = S.outlierRow(row({}), 0);
  assert.strictEqual(built.multiplier, null);
  assert.strictEqual(built.isOutlier, false);
  assert.strictEqual(built.tier, 'unknown');
});

test('buildOutlierRows uses the channel median map and ignores strangers', () => {
  const items = [
    row({ videoId: 'a0000000001', views: 40000 }),
    row({ videoId: 'b0000000001', views: 900000, channel: { id: 'U2', name: 'Other', subscribers: 900000 } })
  ];
  const rows = S.buildOutlierRows(items, { U1: 20000 }, { keyword: 'tech' });
  assert.strictEqual(rows.length, 2);
  assert.strictEqual(rows[0].multiplier, 2);
  assert.strictEqual(rows[1].multiplier, null, 'U2 has no measured median');
  assert.strictEqual(rows[1].channelName, 'Other');
});

test('classify separates Shorts from long-form', () => {
  assert.strictEqual(S.classify({ isShort: true }), 'shorts');
  assert.strictEqual(S.classify({ durationSeconds: 42 }), 'shorts');
  assert.strictEqual(S.classify({ durationSeconds: 600 }), 'long');
  assert.strictEqual(S.classify(null), 'long');
});

test('applyFilters honours type, threshold, small-channel and sorting', () => {
  const rows = S.buildOutlierRows(
    [
      row({ videoId: 'a0000000001', views: 300000 }), // 15x, 20K subs, long
      row({ videoId: 'b0000000001', views: 40000 }), // 2x, 20K subs, long
      row({ videoId: 'c0000000001', views: 200000, isShort: true, durationSeconds: 45 }), // 10x, shorts
      row({ videoId: 'd0000000001', views: 500000, channel: { id: 'U3', name: 'Big', subscribers: 900000 } })
    ],
    { U1: 20000, U3: 150000 }
  );

  assert.strictEqual(S.applyFilters(rows, {}).length, 4);
  assert.strictEqual(S.applyFilters(rows, { type: 'shorts' }).length, 1);
  assert.strictEqual(S.applyFilters(rows, { type: 'long' }).length, 3);
  assert.strictEqual(S.applyFilters(rows, { minMultiplier: 5 }).length, 2);
  assert.strictEqual(S.applyFilters(rows, { minMultiplier: 10 }).length, 2);
  assert.strictEqual(S.applyFilters(rows, { minMultiplier: 20 }).length, 0);
  assert.strictEqual(S.applyFilters(rows, { smallOnly: true }).length, 3);

  const byOutlier = S.applyFilters(rows, { sort: 'outlier' });
  assert.strictEqual(byOutlier[0].videoId, 'a0000000001', '15x ranks first');

  const byVph = S.applyFilters(rows, { sort: 'vph' });
  for (let i = 1; i < byVph.length; i += 1) {
    assert.ok(byVph[i - 1].vph >= byVph[i].vph, 'vph sorting is monotonic');
  }

  const smallAndBig = S.applyFilters(rows, { smallOnly: true, minMultiplier: 5 });
  assert.deepStrictEqual(plain(smallAndBig.map((entry) => entry.videoId)), ['a0000000001', 'c0000000001']);
});

test('applyFilters never mutates the input array', () => {
  const rows = S.buildOutlierRows([row({ views: 300000 }), row({ videoId: 'b0000000001', views: 10000 })], { U1: 20000 });
  const before = rows.map((entry) => entry.videoId);
  S.applyFilters(rows, { sort: 'vph' });
  assert.deepStrictEqual(plain(rows.map((entry) => entry.videoId)), plain(before));
});

test('summarize reports counts, medians and the top topic', () => {
  const rows = S.buildOutlierRows(
    [row({ views: 300000 }), row({ videoId: 'b0000000001', views: 40000 }), row({ videoId: 'c0000000001', views: 20000, channel: { id: 'U9', name: 'NoBase' } })],
    { U1: 20000 }
  );
  const summary = S.summarize(rows);
  assert.strictEqual(summary.count, 3);
  assert.strictEqual(summary.outliers, 2);
  assert.strictEqual(summary.smallChannels, 2);
  assert.strictEqual(summary.medianMultiplier, 8.5, 'median of the two measurable multipliers (2x, 15x)');
  assert.ok(summary.topTopic.length > 0);
});

/* ------------------------------------------------------------------ *
 * Ideas and scripts
 * ------------------------------------------------------------------ */

const outliers = S.buildOutlierRows(
  [
    row({ title: 'Minecraft but every block is lava', views: 300000 }),
    row({ videoId: 'b0000000001', title: 'Minecraft survival day 100', views: 120000 })
  ],
  { U1: 20000 },
  { keyword: 'minecraft' }
);

test('ideaCards returns between 5 and 10 deterministic cards', () => {
  const cards = S.ideaCards({ channel: { title: 'Craft Labs', handle: '@craftlabs' }, outliers });
  assert.ok(cards.length >= 5 && cards.length <= 10, `got ${cards.length}`);
  const again = S.ideaCards({ channel: { title: 'Craft Labs', handle: '@craftlabs' }, outliers });
  assert.deepStrictEqual(plain(cards.map((card) => card.id)), plain(again.map((card) => card.id)));
  const ids = new Set(cards.map((card) => card.id));
  assert.strictEqual(ids.size, cards.length, 'ids are unique');
  for (const card of cards) {
    assert.ok(card.title.length > 5);
    assert.ok(card.competition >= 5 && card.competition <= 95);
    assert.ok(card.potential >= 10 && card.potential <= 98);
    assert.ok(['good', 'worth', 'bad'].includes(card.competitionTone));
    assert.ok(['goldmine', 'worth', 'neutral'].includes(card.potentialTone));
    assert.ok(card.why.length > 10);
  }
});

test('ideaCards respects the limit and survives a niche with no outliers', () => {
  assert.strictEqual(S.ideaCards({ niche: 'ai tools', outliers: [], limit: 5 }).length, 5);
  assert.strictEqual(S.ideaCards({ niche: 'ai tools', outliers: [], limit: 30 }).length, 10);
  assert.deepStrictEqual(plain(S.ideaCards({ niche: '', outliers: [], channel: {} })), []);
});

test('hooksFor always returns five usable hooks', () => {
  const hooks = S.hooksFor({ keyword: 'minecraft smp', multiplier: 4, views: 300000 });
  assert.strictEqual(hooks.length, 5);
  for (const hook of hooks) {
    assert.ok(hook.length > 20);
    assert.ok(hook.includes('minecraft smp') || hook.includes('This angle'), 'hooks name the topic');
  }
  assert.ok(
    hooks.some((hook) => hook.includes('4x')),
    'the multiplier shows up in exactly one hook'
  );
});

test('scriptFor produces an audit-ready description, tags and script', () => {
  const out = S.scriptFor({ keyword: 'minecraft smp', engine, multiplier: 4, views: 300000 });
  assert.ok(out.title.length > 5);
  assert.strictEqual(out.hooks.length, 5);
  assert.ok(out.description.length >= 250, `description was ${out.description.length}`);
  assert.ok(out.description.toLowerCase().includes('minecraft smp'));
  assert.ok(out.description.includes('https://'));
  assert.ok(out.tags.length >= 8, `tags were ${out.tags.length}`);
  assert.ok(out.script.includes('HOOK'));
  assert.ok(out.script.includes('CTA'));

  const audit = S.seoSnapshot({
    keyword: 'minecraft smp',
    title: out.title,
    description: out.description,
    tags: out.tags.join(','),
    durationSeconds: 600
  });
  assert.ok(audit.total > 40, `generated metadata should score well, got ${audit.total}`);
});

/* ------------------------------------------------------------------ *
 * SEO workspace
 * ------------------------------------------------------------------ */

test('parseTagInput normalises, dedupes and drops junk', () => {
  assert.deepStrictEqual(plain(S.parseTagInput('Rust, rust, #GUI\nmechanical keyboards, , x')), [
    'rust',
    'gui',
    'mechanical keyboards'
  ]);
  assert.deepStrictEqual(plain(S.parseTagInput('')), []);
  assert.deepStrictEqual(plain(S.parseTagInput('a')), [], 'single characters are rejected');
  assert.deepStrictEqual(plain(S.parseTagInput('  #tagged , tag#, ok  tag ')), ['tagged', 'tag', 'ok tag']);
  assert.strictEqual(S.tagsToText(['rust', 'gui']), 'rust, gui');
});

test('seoSnapshot reacts to edits, which is what the score ring shows', () => {
  const weak = S.seoSnapshot({ keyword: 'rust gui', title: 'video', description: 'short', tags: '', durationSeconds: 600 });
  const strong = S.seoSnapshot({
    keyword: 'rust gui',
    title: 'Rust GUI in 2026: Build a Desktop App in 12 Minutes',
    description:
      'Rust gui tutorial — build a real desktop app with no Electron. ' +
      'Chapters: 00:00 intro, 01:20 setup, 03:40 layout, 06:10 packaging. ' +
      'Source code: https://github.com/tit0dey/VidCraft — subscribe for weekly Rust gui builds.',
    tags: 'rust, gui, egui, tauri, rust tutorial, desktop app, rust 2026, rust gui tutorial, egui tutorial',
    durationSeconds: 720
  });
  assert.ok(strong.total > weak.total, `${strong.total} should beat ${weak.total}`);
  assert.ok(['S', 'A', 'B', 'C', 'D'].includes(strong.grade));
  assert.ok(strong.color.startsWith('#'));
  assert.ok(Array.isArray(strong.parts) && strong.parts.length === 6);
  assert.ok(strong.tips.length > 0);
});

test('keywordSuggestions skips tags the user already has', () => {
  const chips = S.keywordSuggestions({
    keyword: 'minecraft',
    suggestions: ['minecraft survival', 'minecraft smp', 'minecraft'],
    existing: 'minecraft survival',
    limit: 10
  });
  assert.ok(chips.includes('minecraft smp'));
  assert.ok(!chips.includes('minecraft survival'));
  assert.ok(chips.length <= 10);
});

/* ------------------------------------------------------------------ *
 * Transcripts
 * ------------------------------------------------------------------ */

const segments = [
  { start: 0, text: 'welcome back to the channel' },
  { start: 2, text: 'today we build a rust gui' },
  { start: 61, text: 'first step is the setup' },
  { start: 130, text: 'then we draw the layout' }
];

test('transcriptText stamps every five seconds and merges the rest', () => {
  const text = S.transcriptText(segments);
  assert.ok(text.includes('[0:00] welcome back to the channel today we build a rust gui'));
  assert.ok(text.includes('[1:00] first step is the setup'));
  assert.ok(text.includes('[2:10] then we draw the layout'));
  assert.strictEqual(S.transcriptText(segments, { stamps: false }), 'welcome back to the channel today we build a rust gui first step is the setup then we draw the layout');
  assert.strictEqual(S.transcriptText([]), '');
});

test('transcriptPreview truncates on a word boundary', () => {
  const long = 'word '.repeat(400);
  const preview = S.transcriptPreview(long, 50);
  assert.ok(preview.length <= 51);
  assert.ok(preview.endsWith('…'));
  assert.strictEqual(S.transcriptPreview('short text', 50), 'short text');
});

test('chaptersFromTranscript returns evenly spaced chapters', () => {
  const chapters = S.chaptersFromTranscript(segments, 4);
  assert.strictEqual(chapters.length, 4);
  assert.strictEqual(chapters[0].startSeconds, 0);
  for (const chapter of chapters) {
    assert.ok(chapter.title.length > 0);
    assert.ok(chapter.startSeconds >= 0);
  }
  assert.deepStrictEqual(plain(S.chaptersFromTranscript([], 4)), []);
  assert.strictEqual(new Set(chapters.map((chapter) => chapter.startSeconds)).size, chapters.length, 'no duplicate chapters');
  for (let i = 1; i < chapters.length; i += 1) {
    assert.ok(chapters[i].startSeconds > chapters[i - 1].startSeconds, 'chapters ascend');
  }
});

/* ------------------------------------------------------------------ *
 * Feed preview + contrast
 * ------------------------------------------------------------------ */

test('feedCardHtml escapes user text and refuses unsafe urls', () => {
  const html = S.feedCardHtml({
    title: '<img src=x onerror=alert(1)>',
    channelName: '<b>Chan</b>',
    viewsText: '1.2M views',
    ageText: '3d ago',
    thumbnailUrl: 'javascript:alert(1)',
    avatarUrl: 'https://yt3.googleusercontent.com/a.jpg',
    mode: 'mobile',
    theme: 'light'
  });
  assert.ok(!html.includes('<img src=x'));
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(html.includes('&lt;b&gt;Chan&lt;/b&gt;'));
  assert.ok(!html.includes('javascript:'));
  assert.ok(html.includes('yt-card--mobile'));
  assert.ok(html.includes('yt-card--light'));
  assert.ok(html.includes('https://yt3.googleusercontent.com/a.jpg'));
});

test('feedCardHtml renders both preview modes', () => {
  const desktop = S.feedCardHtml({ title: 'T', mode: 'desktop', theme: 'dark', thumbnailUrl: 'https://i.ytimg.com/vi/a/mq.jpg' });
  assert.ok(desktop.includes('yt-card--desktop'));
  assert.ok(desktop.includes('yt-card--dark'));
  assert.ok(desktop.includes('https://i.ytimg.com/vi/a/mq.jpg'));
  const fallback = S.feedCardHtml({ title: 'T' });
  assert.ok(fallback.includes('yt-card__thumb-fallback'));
});

test('contrastRatio matches WCAG and flags the primary palette as AA', () => {
  assert.strictEqual(S.contrastRatio('#ffffff', '#000000'), 21);
  assert.strictEqual(S.contrastRatio('#ffffff', '#ffffff'), 1);
  assert.ok(S.contrastRatio('#ffffff', '#0e7490') >= 4.5, 'cyan-700 carries white text');
  assert.ok(S.contrastRatio('#ffffff', '#7c3aed') >= 4.5, 'violet-600 carries white text');
  assert.ok(S.contrastRatio('#dfe7f5', '#070b16') >= 4.5, 'body text on the app background');
  assert.ok(S.contrastRatio('#a8b6d1', '#111a2e') >= 4.5, 'muted text on cards');
  assert.ok(S.contrastRatio('#ffffff', '#22d3ee') < 4.5, 'the raw accent must not carry white text');
  assert.strictEqual(S.contrastRatio('nope', '#000'), 0);
});
