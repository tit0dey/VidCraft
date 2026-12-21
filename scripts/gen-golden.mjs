#!/usr/bin/env node
/**
 * Regenerates `packages/core-rust/fixtures/golden.tsv`.
 *
 * The fixture is the contract between the Rust core and its JavaScript mirror.
 * Format (tab separated, one case per line, `#` starts a comment):
 *
 *   <function> \t <arg>... \t <expected>
 *
 * * list arguments are comma separated (`1,2,3`)
 * * string arguments are pipe separated (`rust|gui`)
 * * expected fields are semicolon separated
 * * `\n` and `\t` inside a field are escaped as `\\n` / `\\t`
 *
 * Both `packages/core-rust/tests/golden_parity.rs` and
 * `apps/extension/test/scoring.test.js` parse this exact file.
 *
 * Usage: node scripts/gen-golden.mjs [--check]
 */
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const scoring = require(join(root, 'apps/extension/src/scoring.js'));
const target = join(root, 'packages/core-rust/fixtures/golden.tsv');

const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/\t/g, '\\t');
const list = (xs) => xs.join(',');
const strs = (xs) => xs.map(esc).join('|');

const rows = [];
const add = (fn, args, expected) => {
  rows.push([fn, ...args.map(String), expected.map(String).join(';')].join('\t'));
};

/* ------------------------------- metrics ------------------------------- */
for (const [views, hours] of [[1000, 24], [0, 10], [123456, 0.5], [98765, 3.25], [50, 1], [7, 168]]) {
  add('metrics.vph', [views, hours], [scoring.metrics.vph(views, hours)]);
}
for (const [l, c, v] of [[100, 20, 1000], [0, 0, 500], [5000, 900, 100000], [1, 1, 0], [900, 100, 900]]) {
  add('metrics.engagement_rate', [l, c, v], [scoring.metrics.engagementRate(l, c, v)]);
  add('metrics.weighted_engagement_rate', [l, c, v], [scoring.metrics.weightedEngagementRate(l, c, v)]);
}
for (const xs of [[3, 1, 2], [4, 1, 2, 3], [], [5], [10, 10, 10], [0.1, 0.2, 0.3, 0.4, 100]]) {
  add('metrics.median', [list(xs)], [scoring.metrics.median(xs)]);
  add('metrics.stddev', [list(xs)], [scoring.metrics.stddev(xs)]);
  add('metrics.mean', [list(xs)], [scoring.metrics.mean(xs)]);
}
for (const ages of [[1, 8, 15, 22], [90], [0, 2, 5, 9, 14, 20, 28, 40], [], [3, 30]]) {
  const c = scoring.metrics.uploadCadence(ages);
  add('metrics.upload_cadence', [list(ages)], [c.uploadsLast28d, c.medianGapDays, c.consistency, c.cadenceScore]);
}
for (const rate of [0, 1, 4, 8, 12, 25, -3]) {
  add('metrics.engagement_score', [rate], [scoring.metrics.engagementScore(rate)]);
}
for (const [xs, v] of [[[10, 20, 30, 40], 30], [[10, 20], 10], [[], 5], [[5, 5, 5, 5], 5]]) {
  add('metrics.percentile', [list(xs), v], [scoring.metrics.percentile(xs, v)]);
}

/* ------------------------------- outlier ------------------------------- */
for (const [views, med] of [[50000, 10000], [50000, 0], [999, 500], [0, 100]]) {
  add('outlier.multiplier', [views, med], [scoring.outlier.multiplier(views, med)]);
}
for (const m of [0.5, 1.4, 1.5, 2.9, 3, 5.99, 6, 11.99, 12, 40]) {
  add('outlier.tier', [m], [scoring.outlier.viralTier(m)]);
}
for (const age of [0, 7, 30, 90, -5]) {
  add('outlier.recency_weight', [age], [scoring.outlier.recencyWeight(age)]);
}
for (const [m, age] of [[4, 0], [4, 30], [10, 2], [0, 5], [2.5, 12]]) {
  add('outlier.score', [m, age], [scoring.outlier.score(m, age)]);
}
for (const [views, med, age] of [[30000, 10000, 3], [10000, 10000, 40], [5000, 20000, 2]]) {
  const v = scoring.outlier.verdict(views, med, age);
  add('outlier.verdict', [views, med, age], [v.multiplier, v.tier, v.score, v.isOutlier ? 'true' : 'false']);
}

/* --------------------------------- seo --------------------------------- */
const seoCases = [
  { keyword: '', title: '', description: '', tags: [], thumbnailScore: 0, likes: 0, comments: 0, views: 0, durationSeconds: 0, isShort: false },
  {
    keyword: 'rust gui',
    title: 'Rust GUI in 2026: 7 Proven Patterns Nobody Tells You',
    description:
      '0:00 Intro\n1:24 Layout\n4:10 State\n\nRust GUI deep dive with a complete walkthrough of every pattern. Grab the starter repo: https://example.com/repo and subscribe for more deep dives every single week. This description keeps going so it comfortably clears the two hundred and fifty character threshold that YouTube rewards with better semantic matching.',
    tags: ['rust', 'gui', 'rust gui', 'rust desktop app tutorial', 'egui vs iced', 'tauri desktop app', 'rust ui framework', 'native app rust', 'rust 2026'],
    thumbnailScore: 88,
    likes: 4200,
    comments: 380,
    views: 40000,
    durationSeconds: 612,
    isShort: false
  },
  {
    keyword: 'minecraft',
    title: 'INSANE MINECRAFT CLICKBAIT!!! YOU WON\'T BELIEVE THIS',
    description: '#minecraft #gaming #shorts #viral #fyp #foryou',
    tags: ['minecraft', 'minecraft', 'minecraft', 'game'],
    thumbnailScore: 30,
    likes: 10,
    comments: 1,
    views: 50000,
    durationSeconds: 42,
    isShort: true
  },
  {
    keyword: '',
    title: 'A short title',
    description: 'Tiny description with a #tag and no chapters at all.',
    tags: [],
    thumbnailScore: 55,
    likes: 5,
    comments: 0,
    views: 1000,
    durationSeconds: 30,
    isShort: false
  },
  {
    keyword: 'sourdough',
    title: 'Sourdough in 30 Minutes (the Honest Way)',
    description:
      '0:00 Start\n2:30 Dough\n8:00 Bake\n\nEverything you need to bake sourdough tonight. Free starter guide: https://example.com/starter. Comment your loaf and subscribe for weekly bakes. #sourdough #baking',
    tags: ['sourdough', 'sourdough bread', 'bread baking for beginners', 'easy sourdough recipe', 'no knead bread', 'baking'],
    thumbnailScore: 72,
    likes: 900,
    comments: 120,
    views: 22000,
    durationSeconds: 780,
    isShort: false
  }
];
for (const c of seoCases) {
  const audit = scoring.seo.audit(c);
  add(
    'seo.audit',
    [c.keyword, esc(c.title), esc(c.description), strs(c.tags), c.thumbnailScore, c.likes, c.comments, c.views, c.durationSeconds, c.isShort ? 'true' : 'false'],
    [audit.total, ...audit.parts.map((p) => p.earned), audit.grade]
  );
}
for (const d of ['0:00 a\n1:00 b\n2:00 c', '1:00 b\n2:00 c\n3:00 d', '0:00 only', 'no chapters', '12:99 nope']) {
  add('seo.chapters', [esc(d)], [scoring.seo.chaptersScore(d)]);
}

/* ------------------------------- keyword ------------------------------- */
const kwCases = [
  { suggestions: 180, letters: 24, views: [2000, 4000, 9000, 12000], vph: [5, 9, 20, 30], small: 4, total: 4, subs: 2000, days: 1 },
  { suggestions: 20, letters: 3, views: [2000000, 5000000, 9000000], vph: [4000, 9000, 20000], small: 0, total: 20, subs: 8000000, days: 400 },
  { suggestions: 0, letters: 0, views: [], vph: [], small: 0, total: 0, subs: 0, days: 0 },
  { suggestions: 64, letters: 12, views: [15000, 40000, 120000], vph: [30, 80, 250], small: 3, total: 10, subs: 150000, days: 12 }
];
for (const c of kwCases) {
  const serp = {
    topViews: c.views,
    topVph: c.vph,
    smallChannelCount: c.small,
    totalResults: c.total,
    medianChannelSubs: c.subs,
    daysSinceNewestUpload: c.days
  };
  const s = scoring.keyword.score(c.suggestions, c.letters, serp);
  add(
    'keyword.score',
    [c.suggestions, c.letters, list(c.views), list(c.vph), c.small, c.total, c.subs, c.days],
    [s.demand, s.competition, s.opportunity, s.ease, s.verdict]
  );
}

/* -------------------------------- timing ------------------------------- */
const timingCases = [
  [[[2, 18, 200], [2, 18, 200], [2, 18, 200], [3, 10, 100], [5, 20, 50]]],
  [[[1, 9, 100], [1, 9, 120], [4, 15, 90], [6, 21, 80]]],
  [[]],
  [[[0, 0, 10], [0, 0, 10], [0, 1, 10], [6, 23, 900]]]
];
for (const [raw] of timingCases) {
  const samples = raw.map(([weekday, hour, vph]) => ({ weekday, hour, vph }));
  const report = scoring.timing.analyze(samples);
  const flat = samples.map((s) => `${s.weekday}:${s.hour}:${s.vph}`).join(',');
  add(
    'timing.windows',
    [flat],
    report.topWindows.map((w) => `${w.weekday}:${w.startHour}:${w.endHour}:${w.score}`)
  );
  for (const idx of [0, 50, 83, 167]) {
    add('timing.cells', [flat, idx], [report.cells[idx]]);
  }
}

/* ------------------------------ thumbnail ------------------------------ */
const thumbCases = [
  { width: 1280, height: 720, meanLuma: 128, lumaStddev: 72, colorCount: 24, edgeDensity: 0.2, textAreaRatio: 0.12 },
  { width: 320, height: 240, meanLuma: 12, lumaStddev: 6, colorCount: 300, edgeDensity: 0.95, textAreaRatio: 0.8 },
  { width: 640, height: 360, meanLuma: 200, lumaStddev: 40, colorCount: 60, edgeDensity: 0.5, textAreaRatio: 0.3 },
  { width: 0, height: 0, meanLuma: 0, lumaStddev: 0, colorCount: 0, edgeDensity: 0, textAreaRatio: 0 }
];
for (const c of thumbCases) {
  const audit = scoring.thumbnail.audit(c);
  add(
    'thumbnail.audit',
    [c.width, c.height, c.meanLuma, c.lumaStddev, c.colorCount, c.edgeDensity, c.textAreaRatio],
    [audit.total, ...audit.parts.map((p) => p.earned), audit.grade]
  );
}
for (const [grid, w, h] of [
  [[0, 0, 100, 100], 2, 2],
  [[10, 20, 30, 40, 50, 60], 3, 2],
  [[255, 0], 2, 1],
  [[], 0, 0]
]) {
  const s = scoring.thumbnail.lumaStats(grid, w, h);
  add('thumbnail.luma_stats', [list(grid), w, h], [s.meanLuma, s.lumaStddev, s.edgeDensity]);
}

const header = [
  '# VidCraft cross-language golden fixture - DO NOT EDIT BY HAND.',
  '# Regenerate with: node scripts/gen-golden.mjs',
  '# Columns: function <TAB> args... <TAB> expected (semicolon separated)',
  `# Generated by VidCraft v${scoring.VERSION}.`
].join('\n');
const body = `${header}\n${rows.join('\n')}\n`;

if (process.argv.includes('--check')) {
  const current = existsSync(target) ? readFileSync(target, 'utf8') : '';
  if (current !== body) {
    console.error('golden.tsv is stale - run: node scripts/gen-golden.mjs');
    process.exit(1);
  }
  console.log(`golden.tsv is up to date (${rows.length} cases)`);
} else {
  writeFileSync(target, body);
  console.log(`wrote golden.tsv with ${rows.length} cases`);
}
