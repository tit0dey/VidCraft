'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const charts = require('../src/charts.js');

const count = (svg, pattern) => (svg.match(pattern) || []).length;

test('escapeHtml neutralises every markup character', () => {
  assert.equal(charts.escapeHtml('<script>alert("x")</script>'), '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
  assert.equal(charts.escapeHtml("it's"), 'it&#39;s');
  assert.equal(charts.escapeHtml('&amp;'), '&amp;amp;');
  assert.equal(charts.escapeHtml(null), '');
  assert.equal(charts.escapeHtml(0), '0');
});

test('formatCount matches YouTube abbreviations', () => {
  assert.equal(charts.formatCount(0), '0');
  assert.equal(charts.formatCount(999), '999');
  assert.equal(charts.formatCount(1000), '1K');
  assert.equal(charts.formatCount(1500), '1.5K');
  assert.equal(charts.formatCount(1234567), '1.2M');
  assert.equal(charts.formatCount(1100000000), '1.1B');
  assert.equal(charts.formatCount('nope'), '0');
});

test('formatDuration pads correctly', () => {
  assert.equal(charts.formatDuration(0), '0:00');
  assert.equal(charts.formatDuration(65), '1:05');
  assert.equal(charts.formatDuration(3725), '1:02:05');
  assert.equal(charts.formatDuration(-10), '0:00');
});

test('timeAgo is grammatically correct and stable', () => {
  const now = new Date('2026-12-21T12:00:00Z');
  assert.equal(charts.timeAgo('2026-12-21T11:59:30Z', now), 'just now');
  assert.equal(charts.timeAgo('2026-12-21T11:00:00Z', now), '1 hour ago');
  assert.equal(charts.timeAgo('2026-12-19T12:00:00Z', now), '2 days ago');
  assert.equal(charts.timeAgo('2026-11-21T12:00:00Z', now), '1 month ago');
  assert.equal(charts.timeAgo('2025-12-21T12:00:00Z', now), '1 year ago');
  assert.equal(charts.timeAgo(null), 'unknown');
  assert.equal(charts.timeAgo('not-a-date'), 'unknown');
});

test('sparkline renders a valid, self-contained svg', () => {
  const svg = charts.sparkline([0, 5, 2, 9], { label: 'Views' });
  assert.match(svg, /^<svg /);
  assert.match(svg, /<\/svg>$/);
  assert.match(svg, /viewBox="0 0 160 40"/);
  assert.match(svg, /<polyline points="/);
  assert.match(svg, /role="img"/);
  assert.match(svg, /aria-label="Views"/);
  const points = svg.match(/<polyline points="([^"]+)"/)[1].split(' ');
  assert.equal(points.length, 4);
  for (const point of points) {
    assert.match(point, /^-?\d+(\.\d+)?,-?\d+(\.\d+)?$/);
  }
});

test('sparkline survives degenerate input and escapes its label', () => {
  assert.equal(count(charts.sparkline([]), /<polyline/g), 1);
  assert.equal(count(charts.sparkline([3]), /<polyline/g), 1);
  assert.ok(charts.sparkline([1, 2], { label: '"><script>' }).includes('&quot;&gt;&lt;script&gt;'));
  assert.ok(charts.sparkline([1, 2], { width: 300, height: 80 }).includes('viewBox="0 0 300 80"'));
});

test('barChart draws one bar per row and escapes labels', () => {
  const svg = charts.barChart(
    [
      { label: 'Rust', value: 80 },
      { label: '<b>JS</b>', value: 40, color: '#fff' }
    ],
    { label: 'Languages' }
  );
  assert.equal(count(svg, /<rect/g), 2);
  assert.equal(count(svg, /<text/g), 4);
  assert.match(svg, /&lt;b&gt;JS&lt;\/b&gt;/);
  assert.match(svg, /80/);
  assert.ok(!svg.includes('<b>'));
});

test('barChart handles an empty list and a custom display value', () => {
  const empty = charts.barChart([]);
  assert.match(empty, /^<svg /);
  assert.equal(count(empty, /<rect/g), 0);
  const custom = charts.barChart([{ label: 'A', value: 5, display: '5 pts' }]);
  assert.match(custom, /5 pts/);
});

test('heatmap draws 168 cells with tooltips', () => {
  const cells = new Array(168).fill(0);
  cells[2 * 24 + 18] = 100;
  const svg = charts.heatmap(cells);
  assert.equal(count(svg, /<rect/g), 168);
  assert.equal(count(svg, /<title>/g), 168);
  assert.equal(count(svg, /<text/g), 7);
  assert.match(svg, /Tue 18:00 - 100/);
  assert.match(svg, /opacity="1"/);
  const padded = charts.heatmap([1, 2, 3]);
  assert.equal(count(padded, /<rect/g), 168);
  assert.equal(charts.DAY_LABELS.length, 7);
});

test('donutGauge reports the grade and uses a real arc length', () => {
  const svg = charts.donutGauge(91);
  assert.match(svg, />S</);
  assert.match(svg, />91</);
  assert.match(svg, /stroke-dasharray="/);
  const radius = (96 - 9) / 2;
  const expected = Math.round(0.91 * 2 * Math.PI * radius * 100) / 100;
  assert.ok(svg.includes(String(expected)), `expected dash ${expected}`);
  assert.match(charts.donutGauge(20, { label: 'bad' }), />D</);
  assert.match(charts.donutGauge(-5), />D</);
  assert.equal(charts.gradeOf(100), 'S');
  assert.equal(charts.gradeOf(79.9), 'B');
  assert.equal(charts.gradeColor('S'), '#22d3ee');
});

test('badge and scoreBreakdown compose existing primitives', () => {
  const pill = charts.badge('Goldmine', 'goldmine');
  assert.match(pill, /vc-badge--goldmine/);
  assert.match(pill, />Goldmine</);
  const breakdown = charts.scoreBreakdown([
    { label: 'Title', earned: 25, possible: 25 },
    { label: 'Tags', earned: 4, possible: 15 }
  ]);
  assert.equal(count(breakdown, /<rect/g), 2);
  assert.match(breakdown, /Title \(25\/25\)/);
  assert.match(breakdown, /#34d399/);
  assert.match(breakdown, /#f87171/);
});

test('svgToDataUri encodes safely', () => {
  const uri = charts.svgToDataUri('<svg></svg>');
  assert.match(uri, /^data:image\/svg\+xml;charset=utf-8,/);
  assert.ok(!uri.includes('<'));
});

test('theme.css ships every token the charts rely on', () => {
  const css = fs.readFileSync(path.join(__dirname, '../src/theme.css'), 'utf8');
  for (const token of ['--vc-accent', '--vc-bg', '--vc-text', '--vc-good', '--vc-bad', '--vc-radius']) {
    assert.ok(css.includes(token), `missing ${token}`);
  }
  assert.match(css, /@media \(max-width: 768px\)/);
  assert.match(css, /\.vc-xray/);
  assert.match(css, /\.vc-drawer/);
  assert.match(css, /prefers-reduced-motion/);
  assert.ok(!/(^|\})\s*(body|html|div|span)\s*\{/m.test(css), 'no unscoped element selectors');
});
