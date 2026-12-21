'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

// Load the UMD packages exactly like the extension does (globals, no bundler).
globalThis.VidCraftYtParser = require('../../../packages/yt-parser/src/index.js');
globalThis.VidCraftLocalDb = require('../../../packages/local-db/src/index.js');
globalThis.VidCraftScoring = require('../src/scoring.js');
globalThis.VidCraftCharts = require('../../../packages/ui/src/charts.js');
globalThis.VidCraftAiEngine = require('../../../packages/ai-engine/src/index.js');
require('../src/yt-parser.js');

const extract = globalThis.VidCraftExtract;

function solidFrame(width, height, rgba) {
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    pixels[i * 4] = rgba[0];
    pixels[i * 4 + 1] = rgba[1];
    pixels[i * 4 + 2] = rgba[2];
    pixels[i * 4 + 3] = 255;
  }
  return pixels;
}

test('thumbnailStatsFromPixels reduces a solid frame to one colour', () => {
  const stats = extract.thumbnailStatsFromPixels(solidFrame(64, 36, [10, 120, 200]), 64, 36);
  assert.equal(stats.gridWidth, 64);
  assert.equal(stats.gridHeight, 36);
  assert.equal(stats.lumaGrid.length, 64 * 36);
  assert.equal(stats.colorCount, 1);
  assert.equal(stats.textAreaRatio, 0);
  const luma = globalThis.VidCraftScoring.thumbnail.lumaStats(stats.lumaGrid, stats.gridWidth, stats.gridHeight);
  assert.ok(Math.abs(luma.meanLuma - (0.2126 * 10 + 0.7152 * 120 + 0.0722 * 200)) < 0.01);
  assert.equal(luma.lumaStddev, 0);
  assert.equal(luma.edgeDensity, 0);
});

test('thumbnailStatsFromPixels detects a high-contrast centre band', () => {
  const width = 64;
  const height = 36;
  const pixels = solidFrame(width, height, [0, 0, 0]);
  for (let y = 10; y < 26; y += 1) {
    for (let x = 16; x < 48; x += 1) {
      const offset = (y * width + x) * 4;
      pixels[offset] = 255;
      pixels[offset + 1] = 255;
      pixels[offset + 2] = 255;
    }
  }
  const stats = extract.thumbnailStatsFromPixels(pixels, width, height);
  assert.ok(stats.textAreaRatio > 0.05, `textAreaRatio ${stats.textAreaRatio}`);
  assert.equal(stats.colorCount, 2);
  const luma = globalThis.VidCraftScoring.thumbnail.lumaStats(stats.lumaGrid, stats.gridWidth, stats.gridHeight);
  assert.ok(luma.lumaStddev > 40);
  assert.ok(luma.edgeDensity > 0.02);
});

test('thumbnailStatsFromPixels refuses empty input safely', () => {
  const empty = extract.thumbnailStatsFromPixels(null, 0, 0);
  assert.deepEqual(empty.lumaGrid, []);
  assert.equal(empty.colorCount, 0);
  assert.equal(empty.textAreaRatio, 0);
  const short = extract.thumbnailStatsFromPixels(new Uint8ClampedArray(4), 10, 10);
  assert.equal(short.sampledPixels, 0);
});

test('computeMetrics derives VPH and engagement', () => {
  const metrics = extract.computeMetrics(
    { views: 48000, likes: 2400, comments: 240, daysSincePublish: 2, publishDate: '2026-12-19' },
    new Date('2026-12-21T12:00:00Z')
  );
  assert.equal(metrics.hoursSincePublish, 48);
  assert.equal(metrics.vph, 1000);
  assert.equal(metrics.engagementRate, 5.5);
  assert.equal(metrics.ageDays, 2);
  assert.equal(metrics.reference, '2026-12-21T12:00:00.000Z');
  const unknown = extract.computeMetrics({ views: 100, likes: 1, comments: 0 }, new Date('2026-12-21T12:00:00Z'));
  assert.equal(unknown.hoursSincePublish, null);
  assert.equal(unknown.vph, 0);
  assert.equal(unknown.ageDays, null);
});

test('buildSerpStats only counts channels it has verified', () => {
  const items = [
    { views: 1000, daysSincePublish: 2, channel: { id: 'UC1' } },
    { views: 20000, daysSincePublish: 10, channel: { id: 'UC2' } },
    { views: 3000, daysSincePublish: 1, channel: { id: 'UC3' } }
  ];
  const stats = extract.buildSerpStats(items, { UC1: 1200, UC2: 800000, UC3: 60000 });
  assert.deepEqual(stats.topViews, [1000, 20000, 3000]);
  assert.equal(stats.topVph.length, 3);
  assert.equal(stats.topVph[0], globalThis.VidCraftScoring.metrics.vph(1000, 48));
  assert.equal(stats.smallChannelCount, 1);
  assert.equal(stats.totalResults, 3);
  assert.equal(stats.medianChannelSubs, 60000);
  assert.equal(stats.daysSinceNewestUpload, 1);
});

test('buildSerpStats degrades gracefully with no verified channels', () => {
  const stats = extract.buildSerpStats([{ views: 500, channel: { id: 'X' } }], {});
  assert.equal(stats.totalResults, 0);
  assert.equal(stats.smallChannelCount, 0);
  assert.equal(stats.medianChannelSubs, 0);
  assert.equal(stats.daysSinceNewestUpload, 0);
  assert.deepEqual(extract.buildSerpStats(null, null).topViews, []);
});

test('buildSerpStats caps the sample at the top 20 results', () => {
  const items = [];
  for (let i = 0; i < 40; i += 1) {
    items.push({ views: i, channel: { id: 'UC' + (i % 2) } });
  }
  const stats = extract.buildSerpStats(items, { UC0: 10, UC1: 900000 });
  assert.equal(stats.topViews.length, 20);
});

test('itemFromSearchResult keeps the fields the engine needs', () => {
  const item = extract.itemFromSearchResult({ videoId: 'a', views: 5, daysSincePublish: 3, channel: { id: 'UC' } });
  assert.deepEqual(item, { videoId: 'a', views: 5, daysSincePublish: 3, channel: { id: 'UC' } });
});

test('readStudioTable parses a plain analytics table', () => {
  const cells = (values) => values.map((text) => ({ textContent: text, getAttribute: () => null }));
  const doc = {
    querySelector: () => ({
      querySelectorAll: (selector) => {
        if (selector === 'thead th') {
          return cells(['Video', 'Views', 'Impressions']);
        }
        if (selector === 'tbody tr') {
          return [
            { querySelectorAll: () => cells(['Rust GUI', '412,345', '1,204,000']) },
            { querySelectorAll: () => cells([]) }
          ];
        }
        return [];
      }
    }),
    querySelectorAll: () => []
  };
  const parsed = extract.readStudioTable(doc);
  assert.equal(parsed.source, 'table');
  assert.deepEqual(parsed.headers, ['Video', 'Views', 'Impressions']);
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0][1], '412,345');
});

test('readStudioTable reports when nothing is found', () => {
  const doc = { querySelector: () => null, querySelectorAll: () => [] };
  assert.deepEqual(extract.readStudioTable(doc), { headers: [], rows: [], source: 'none' });
  assert.deepEqual(extract.readStudioTable(null).source, 'none');
});

test('textOfElement prefers the aria label', () => {
  assert.equal(extract.textOfElement({ getAttribute: () => '42 views', textContent: 'ignored' }), '42 views');
  assert.equal(extract.textOfElement({ getAttribute: () => null, textContent: '  spaced   out ' }), 'spaced out');
  assert.equal(extract.textOfElement(null), '');
});

test('every extract helper is exported', () => {
  for (const key of ['fetchHtml', 'readWatchPage', 'readSearchPage', 'readChannelPage', 'measureThumbnail', 'computeMetrics', 'buildSerpStats']) {
    assert.equal(typeof extract[key], 'function', key);
  }
});
