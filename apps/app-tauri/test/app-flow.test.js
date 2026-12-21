/**
 * End-to-end flow test for the app controller.
 *
 * `dom-harness.js` provides a minimal DOM and a stubbed Rust bridge that serves
 * canned YouTube pages, so these tests execute the real `app.js`: connect a
 * channel, scan a niche, generate an idea plan, ask the coach, break down a
 * pasted URL, optimize a video and read the settings screen.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { launch } = require('./dom-harness');

const app = launch();
const { byId, tick } = app;

test('boot renders the onboarding card, the filters and the home title', async () => {
  await tick();
  assert.strictEqual(byId('home-onboarding').hidden, false);
  assert.strictEqual(byId('page-title').textContent, 'Home');
  assert.ok(byId('outlier-filters').children.length >= 2, 'filter rows are built');
  assert.match(byId('coach-suggestions').textContent, /What should I upload next/);
});

test('connecting by handle builds the channel dashboard', async () => {
  byId('channel-input').value = '@craftlabs';
  byId('connect-form').dispatch('submit');
  await tick();

  const dashboard = byId('home-dashboard');
  const text = dashboard.textContent;
  assert.ok(dashboard.children.length >= 3, 'header, KPIs and the upload list');
  assert.match(text, /Craft Labs/);
  assert.match(text, /18K subscribers/);
  assert.match(text, /Median views/);
  assert.match(text, /Recent uploads/);
  assert.match(text, /VPH/);
  assert.strictEqual(byId('home-onboarding').hidden, true);
  assert.strictEqual(JSON.parse(app.storage.get('vc:channel')).title, 'Craft Labs');
  assert.ok(app.seen.some((call) => call.url === 'https://www.youtube.com/@craftlabs/videos'));
});

test('a channel name goes through channel search and renders tappable hits', async () => {
  byId('channel-input').value = 'craft labs';
  byId('connect-form').dispatch('submit');
  await tick();
  const hits = byId('channel-hits');
  assert.strictEqual(hits.children.length, 1);
  assert.match(hits.textContent, /Craft Labs/);
  assert.match(hits.textContent, /18K subscribers/, 'counts are compacted for the UI');
  assert.ok(app.seen.some((call) => call.url.includes('sp=EgIQAg')), 'uses YouTube channel search filter');
});

test('scanning a niche measures baselines and scores the rows', async () => {
  app.nav('outliers');
  byId('niche-input').value = 'rust gui';
  byId('scan-form').dispatch('submit');
  await tick(60);

  assert.strictEqual(byId('outlier-list').children.length, 3);
  assert.strictEqual(byId('outlier-summary').children.length, 4);
  assert.match(byId('outlier-summary').textContent, /Median multiplier/);
  assert.match(byId('outlier-list').textContent, /x outlier/);
  assert.match(byId('outlier-list').textContent, /VPH/);
  assert.match(byId('outlier-status').textContent, /Scored 3 videos/);
  assert.ok(
    app.seen.some((call) => call.url === 'https://www.youtube.com/channel/UC_craft_labs/videos'),
    'each channel is baselined from its own page'
  );
});

test('the outlier chips filter and re-sort without refetching', async () => {
  const before = app.invoked.filter((command) => command === 'vc_http').length;
  const chips = () => byId('outlier-filters').children.flatMap((row) => row.children);
  const ten = chips().find((chip) => chip.textContent === '10x+');
  ten.dispatch('click', { target: ten });
  assert.ok(byId('outlier-list').children.length <= 3);
  const small = chips().find((chip) => chip.textContent.startsWith('Small channels'));
  small.dispatch('click', { target: small });
  assert.strictEqual(
    chips().find((chip) => chip.textContent.startsWith('Small channels')).getAttribute('aria-pressed'),
    'true'
  );
  chips().find((chip) => chip.textContent === 'Any').dispatch('click', { target: {} });
  chips().find((chip) => chip.textContent.startsWith('Small channels')).dispatch('click', { target: {} });
  chips().find((chip) => chip.textContent === 'Sort: VPH').dispatch('click', { target: {} });
  const after = app.invoked.filter((command) => command === 'vc_http').length;
  assert.strictEqual(after, before, 'filtering is local');
});

test('the idea queue generates cards and a one-tap plan', async () => {
  app.nav('ideas');
  const ideas = byId('ideas-list');
  assert.ok(ideas.children.length >= 5, 'at least five cards');
  assert.match(ideas.textContent, /Competition/);
  assert.match(ideas.textContent, /Potential/);
  assert.match(ideas.textContent, /Generate plan/);

  const actions = ideas.children[0].children.find((child) => child.className === 'idea__actions');
  actions.children[0].dispatch('click', { target: actions.children[0] });
  const plan = byId('idea-plan');
  assert.strictEqual(plan.hidden, false);
  assert.match(plan.textContent, /Title, hook and script/);
  assert.match(plan.textContent, /5-second hooks/);
  assert.match(plan.textContent, /Full script/);
  assert.match(plan.textContent, /Copy tags/);
});

test('the coach answers a strategy question from measurements', async () => {
  app.nav('coach');
  byId('coach-input').value = 'Shorts or long-form for my channel?';
  byId('coach-form').dispatch('submit');
  await tick();
  const log = byId('coach-log');
  assert.strictEqual(log.children.length, 2, 'the question and the answer');
  assert.match(log.textContent, /VPH/);
  assert.match(log.textContent, /uploads/);
});

test('a pasted URL produces a full viral breakdown', async () => {
  byId('coach-url').value = 'https://youtu.be/dQw4w9WgXcQ';
  byId('breakdown-form').dispatch('submit');
  await tick(60);
  const text = byId('coach-log').textContent;
  assert.match(text, /Rust GUI in 2026/);
  assert.match(text, /Views/);
  assert.match(text, /VPH/);
  assert.match(text, /5 high-CTR title rewrites/);
  assert.match(text, /5-second hooks/);
  assert.match(text, /Full script/);
  assert.match(text, /Description/);
  assert.match(text, /Open in Optimize/);
});

test('the optimize workspace prefills, scores and previews the feed', async () => {
  app.nav('optimize');
  byId('optimize-url').value = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
  byId('optimize-form').dispatch('submit');
  await tick(80);

  assert.strictEqual(byId('optimize-workspace').hidden, false);
  assert.match(byId('opt-title').value, /Rust GUI/);
  assert.match(byId('opt-tags').value, /rust/);
  assert.match(byId('opt-ring').innerHTML, /<svg/);
  assert.match(byId('opt-score-label').textContent, /\/100 SEO/);
  assert.strictEqual(byId('opt-parts').children.length, 6);
  assert.match(byId('feed-preview').innerHTML, /yt-card--mobile/);
  assert.match(byId('feed-preview').innerHTML, /yt-card--dark/);
});

test('keyword chips add tags and the ring reacts to edits', async () => {
  await tick(40);
  assert.ok(byId('keyword-chips').children.length > 0, 'autocomplete chips are rendered');
  const before = byId('opt-tags').value;
  const chip = byId('keyword-chips').children[0];
  chip.dispatch('click', { target: chip });
  assert.ok(byId('opt-tags').value.length > before.length);
  assert.match(byId('opt-tag-count').textContent, /tag/);

  byId('opt-title').value = 'Rust GUI in 2026 — build a desktop app in 12 minutes';
  byId('opt-title').dispatch('input');
  assert.match(byId('opt-title-count').textContent, /\d+\/100/);
  assert.match(byId('opt-score-label').textContent, /\/100 SEO/);
});

test('the feed preview switches device and theme', () => {
  const clickSeg = (group, attribute, value) => {
    const button = {
      closest: () => button,
      getAttribute: (name) => (name === attribute ? value : null)
    };
    byId(group).dispatch('click', { target: button });
  };

  assert.match(byId('feed-preview').innerHTML, /yt-card--mobile/);
  clickSeg('feed-mode', 'data-mode', 'desktop');
  assert.match(byId('feed-preview').innerHTML, /yt-card--desktop/);
  clickSeg('feed-theme', 'data-theme', 'light');
  assert.match(byId('feed-preview').innerHTML, /yt-card--light/);
  clickSeg('feed-mode', 'data-mode', 'mobile');
  clickSeg('feed-theme', 'data-theme', 'dark');
  assert.match(byId('feed-preview').innerHTML, /yt-card--mobile/);
  assert.match(byId('feed-preview').innerHTML, /yt-card--dark/);
});

test('the transcript viewer loads captions with chapters', async () => {
  byId('btn-transcript').dispatch('click');
  await tick(60);
  const text = byId('transcript-box').textContent;
  assert.match(text, /\[0:00\] welcome back/);
  assert.match(text, /Copy transcript/);
  assert.match(text, /Append chapters to description/);
});

test('settings shows the build, the platform and writes an export', async () => {
  app.openSettings();
  await tick(40);
  assert.strictEqual(byId('settings-version').textContent, '1.1.0');
  assert.match(byId('settings-platform').textContent, /linux/);
  assert.match(byId('settings-data-dir').textContent, /vidcraft/);
  assert.match(byId('settings-engine').textContent, /Deterministic engine/);

  byId('btn-export-json').dispatch('click');
  await tick(40);
  assert.ok(app.invoked.includes('vc_write_export'));
  assert.match(byId('data-status').textContent, /Exported to/);
});

test('the theme toggle repaints and persists', async () => {
  byId('btn-toggle-theme').dispatch('click');
  assert.strictEqual(app.document.documentElement.getAttribute('data-theme'), 'light');
  assert.strictEqual(JSON.parse(app.storage.get('vc:settings')).theme, 'light');
  byId('btn-toggle-theme').dispatch('click');
  assert.strictEqual(app.document.documentElement.getAttribute('data-theme'), 'dark');
});

test('the optimize picker lists the connected uploads', () => {
  app.nav('optimize');
  assert.ok(byId('optimize-picker').children.length > 1);
  assert.match(byId('optimize-picker').children[1].textContent, /Craft build/);
});

test('page requests always ask YouTube for English, whatever the UI language', async () => {
  app.openSettings();
  await tick(40);
  byId('setting-language').value = 'hi';
  byId('btn-save-settings').dispatch('click');
  await tick(20);

  const before = app.seen.length;
  app.nav('outliers');
  byId('niche-input').value = 'rust gui';
  byId('scan-form').dispatch('submit');
  await tick(60);

  const pages = app.seen
    .slice(before)
    .filter((call) => call.url.includes('youtube.com') && !call.url.includes('timedtext'));
  assert.ok(pages.length > 0, 'the scan fetched at least one page');
  for (const call of pages) {
    assert.strictEqual(call.language, 'en-US,en;q=0.9', `unexpected accept-language for ${call.url}`);
  }
});

test('the bridge is only ever asked for allowlisted hosts', () => {
  const allowed = ['www.youtube.com', 'm.youtube.com', 'suggestqueries.google.com', 'i.ytimg.com', 'yt3.googleusercontent.com'];
  for (const call of app.seen) {
    if (!call.url) {
      continue;
    }
    assert.ok(allowed.includes(new URL(call.url).host), `unexpected host ${new URL(call.url).host}`);
  }
  for (const command of app.invoked) {
    assert.ok(['vc_http', 'vc_fetch_bytes', 'vc_write_export', 'vc_app_info'].includes(command), command);
  }
});
