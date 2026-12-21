'use strict';

/**
 * JavaScript half of the cross-language parity contract.
 *
 * Parses `packages/core-rust/fixtures/golden.tsv` - the same file
 * `packages/core-rust/tests/golden_parity.rs` parses - and asserts the browser
 * engine reproduces every expected value.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const scoring = require('../src/scoring.js');

const GOLDEN_PATH = path.join(__dirname, '../../../packages/core-rust/fixtures/golden.tsv');
const golden = fs.readFileSync(GOLDEN_PATH, 'utf8');

const fmtNum = (x) => {
  if (!Number.isFinite(x) || x === 0) {
    return '0';
  }
  return x.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
};
const num = (s) => {
  const v = Number(s);
  assert.ok(Number.isFinite(v), `expected a number, got ${JSON.stringify(s)}`);
  return v;
};
const uint = (s) => {
  const v = num(s);
  return v <= 0 ? 0 : Math.trunc(v);
};
const list = (s) => (s.trim() === '' ? [] : s.split(',').map(num));
const unescape = (s) =>
  s.replace(/\\(.)/g, (match, ch) => (ch === 'n' ? '\n' : ch === 't' ? '\t' : ch === '\\' ? '\\' : match));
const strings = (s) => (s.trim() === '' ? [] : s.split('|').map(unescape));
const samples = (s) =>
  s.trim() === ''
    ? []
    : s.split(',').map((triple) => {
        const parts = triple.split(':');
        assert.equal(parts.length, 3, `bad sample triple ${triple}`);
        return { weekday: uint(parts[0]), hour: uint(parts[1]), vph: num(parts[2]) };
      });

function seoInput(a) {
  assert.equal(a.length, 10, 'seo.audit takes 10 arguments');
  return {
    keyword: unescape(a[0]),
    title: unescape(a[1]),
    description: unescape(a[2]),
    tags: strings(a[3]),
    thumbnailScore: num(a[4]),
    likes: uint(a[5]),
    comments: uint(a[6]),
    views: uint(a[7]),
    durationSeconds: uint(a[8]),
    isShort: a[9].trim() === 'true'
  };
}

function dispatch(name, a) {
  switch (name) {
    case 'metrics.vph':
      return [fmtNum(scoring.metrics.vph(uint(a[0]), num(a[1])))];
    case 'metrics.engagement_rate':
      return [fmtNum(scoring.metrics.engagementRate(uint(a[0]), uint(a[1]), uint(a[2])))];
    case 'metrics.weighted_engagement_rate':
      return [fmtNum(scoring.metrics.weightedEngagementRate(uint(a[0]), uint(a[1]), uint(a[2])))];
    case 'metrics.median':
      return [fmtNum(scoring.metrics.median(list(a[0])))];
    case 'metrics.mean':
      return [fmtNum(scoring.metrics.mean(list(a[0])))];
    case 'metrics.stddev':
      return [fmtNum(scoring.metrics.stddev(list(a[0])))];
    case 'metrics.percentile':
      return [fmtNum(scoring.metrics.percentile(list(a[0]), num(a[1])))];
    case 'metrics.engagement_score':
      return [fmtNum(scoring.metrics.engagementScore(num(a[0])))];
    case 'metrics.upload_cadence': {
      const c = scoring.metrics.uploadCadence(list(a[0]));
      return [String(c.uploadsLast28d), fmtNum(c.medianGapDays), fmtNum(c.consistency), fmtNum(c.cadenceScore)];
    }
    case 'outlier.multiplier':
      return [fmtNum(scoring.outlier.multiplier(uint(a[0]), num(a[1])))];
    case 'outlier.tier':
      return [scoring.outlier.viralTier(num(a[0]))];
    case 'outlier.recency_weight':
      return [fmtNum(scoring.outlier.recencyWeight(num(a[0])))];
    case 'outlier.score':
      return [fmtNum(scoring.outlier.score(num(a[0]), num(a[1])))];
    case 'outlier.verdict': {
      const v = scoring.outlier.verdict(uint(a[0]), num(a[1]), num(a[2]));
      return [fmtNum(v.multiplier), v.tier, fmtNum(v.score), v.isOutlier ? 'true' : 'false'];
    }
    case 'seo.audit': {
      const audit = scoring.seo.audit(seoInput(a));
      return [fmtNum(audit.total), ...audit.parts.map((p) => fmtNum(p.earned)), audit.grade];
    }
    case 'seo.chapters':
      return [fmtNum(scoring.seo.chaptersScore(unescape(a[0])))];
    case 'keyword.score': {
      const s = scoring.keyword.score(uint(a[0]), uint(a[1]), {
        topViews: list(a[2]),
        topVph: list(a[3]),
        smallChannelCount: uint(a[4]),
        totalResults: uint(a[5]),
        medianChannelSubs: num(a[6]),
        daysSinceNewestUpload: num(a[7])
      });
      return [fmtNum(s.demand), fmtNum(s.competition), fmtNum(s.opportunity), fmtNum(s.ease), s.verdict];
    }
    case 'timing.windows': {
      const report = scoring.timing.analyze(samples(a[0]));
      return report.topWindows.map((w) => `${w.weekday}:${w.startHour}:${w.endHour}:${fmtNum(w.score)}`);
    }
    case 'timing.cells': {
      const report = scoring.timing.analyze(samples(a[0]));
      return [fmtNum(report.cells[uint(a[1])])];
    }
    case 'thumbnail.audit': {
      const audit = scoring.thumbnail.audit({
        width: uint(a[0]),
        height: uint(a[1]),
        meanLuma: num(a[2]),
        lumaStddev: num(a[3]),
        colorCount: uint(a[4]),
        edgeDensity: num(a[5]),
        textAreaRatio: num(a[6])
      });
      return [fmtNum(audit.total), ...audit.parts.map((p) => fmtNum(p.earned)), audit.grade];
    }
    case 'thumbnail.luma_stats': {
      const s = scoring.thumbnail.lumaStats(list(a[0]), uint(a[1]), uint(a[2]));
      return [fmtNum(s.meanLuma), fmtNum(s.lumaStddev), fmtNum(s.edgeDensity)];
    }
    default:
      throw new Error(`unknown fixture function ${name}`);
  }
}

function parseFixture() {
  const cases = [];
  const lines = golden.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim() === '' || line.startsWith('#')) {
      continue;
    }
    const columns = line.split('\t');
    assert.ok(columns.length >= 3, `line ${i + 1}: expected >=3 columns`);
    cases.push({
      lineno: i + 1,
      name: columns[0],
      args: columns.slice(1, columns.length - 1),
      expected: columns[columns.length - 1] === '' ? [] : columns[columns.length - 1].split(';')
    });
  }
  return cases;
}

const cases = parseFixture();

test('golden fixture is present and non-trivial', () => {
  assert.ok(cases.length >= 100, `expected >=100 cases, saw ${cases.length}`);
});

test('javascript core matches the golden fixture', () => {
  for (const c of cases) {
    const actual = dispatch(c.name, c.args);
    assert.equal(
      actual.length,
      c.expected.length,
      `line ${c.lineno} (${c.name}): expected ${c.expected.length} fields, got ${actual.length}`
    );
    for (let i = 0; i < actual.length; i += 1) {
      const a = actual[i];
      const e = c.expected[i];
      const af = Number(a);
      const ef = Number(e);
      if (Number.isFinite(af) && Number.isFinite(ef)) {
        const tolerance = Math.max(1e-6, Math.abs(ef) * 1e-6);
        assert.ok(
          Math.abs(af - ef) <= tolerance,
          `line ${c.lineno} (${c.name} field ${i}): js=${a} fixture=${e}`
        );
      } else {
        assert.equal(a, e, `line ${c.lineno} (${c.name} field ${i})`);
      }
    }
  }
});

test('every fixture function is implemented', () => {
  const required = [
    'metrics.vph',
    'metrics.upload_cadence',
    'outlier.verdict',
    'seo.audit',
    'keyword.score',
    'timing.windows',
    'thumbnail.audit'
  ];
  const names = new Set(cases.map((c) => c.name));
  for (const name of required) {
    assert.ok(names.has(name), `missing fixture coverage for ${name}`);
  }
});

test('grade boundaries are shared with the rust core', () => {
  assert.equal(scoring.grade(90), 'S');
  assert.equal(scoring.grade(89.99), 'A');
  assert.equal(scoring.grade(80), 'A');
  assert.equal(scoring.grade(65), 'B');
  assert.equal(scoring.grade(50), 'C');
  assert.equal(scoring.grade(49.99), 'D');
  assert.equal(scoring.grade(NaN), 'D');
});

test('rounding is half away from zero, like the rust core', () => {
  assert.equal(scoring.roundTo(2.5, 0), 3);
  assert.equal(scoring.roundTo(-2.5, 0), -3);
  assert.equal(scoring.roundTo(1.239, 2), 1.24);
  assert.equal(scoring.roundTo(NaN, 3), 0);
});
