/**
 * End-to-end flow test for the v1.2.0 controller.
 *
 * `dom-harness.js` provides a minimal DOM plus a stubbed five-command bridge
 * (including a fake model), so these tests run the real `app.js`: connect a
 * channel, measure its uploads, scan a niche, mine ideas, chat with and without
 * a model, optimize a video, and read/write settings.
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { launch } = require('./dom-harness');

const app = launch();
const { byId, tick } = app;

function text(id) {
  return byId(id).textContent;
}

function click(node) {
  node.dispatch('click', { target: node });
}

/* ------------------------------------------------------------------- home */

test('boot shows Home, hides the other screens and fills the tab bar', async () => {
  await tick();
  assert.strictEqual(text('app-title'), 'Home');
  assert.strictEqual(byId('section-home').hidden, false);
  for (const id of ['outliers', 'ideas', 'coach', 'optimize', 'settings']) {
    assert.strictEqual(byId('section-' + id).hidden, true, id + ' must start hidden');
  }
  assert.strictEqual(byId('home-dashboard').hidden, true);
  assert.strictEqual(app.tabs.length, 5);
  assert.ok(byId('outlier-filters').children.length === 3, 'All / Shorts / Long-Form');
  assert.strictEqual(byId('coach-chips').children.length, 4, 'four quick prompts');
  assert.match(text('coach-provider-note'), /measured facts only/);
});

test('tabs switch screens and keep aria-current on the active one', async () => {
  app.nav('optimize');
  assert.strictEqual(byId('section-optimize').hidden, false);
  assert.strictEqual(byId('section-home').hidden, true);
  assert.strictEqual(app.sandbox.document.body.getAttribute('data-screen'), 'optimize');
  const active = app.tabs.filter((tab) => tab.classList.contains('is-active'));
  assert.strictEqual(active.length, 1);
  assert.strictEqual(active[0].getAttribute('data-screen'), 'optimize');
  assert.strictEqual(active[0].getAttribute('aria-current'), 'page');
  app.nav('home');
});

/* ---------------------------------------------------------------- channel */

test('connecting by handle renders identity, four KPIs and the upload list', async () => {
  byId('channel-input').value = '@craftlabs';
  byId('connect-form').dispatch('submit');
  await tick(40);

  assert.strictEqual(byId('home-dashboard').hidden, false);
  assert.match(text('home-name'), /Craft Labs/);
  assert.match(text('home-meta'), /@craftlabs/);
  assert.match(text('home-meta'), /subscribers/);
  assert.strictEqual(byId('home-kpis').children.length, 4, '2x2 KPI grid');
  assert.match(text('home-kpis'), /Recent views/);
  assert.match(text('home-kpis'), /Avg VPH/);
  assert.match(text('home-kpis'), /Top outlier/);
  assert.match(text('home-kpis'), /Avg SEO/);
  assert.strictEqual(byId('home-uploads').children.length, 12, 'every measured upload is listed');
  assert.match(text('home-uploads'), /views ·/);
  assert.strictEqual(byId('ideas-empty').hidden, false);
  assert.ok(app.seen.some((call) => call.url === 'https://www.youtube.com/@craftlabs/videos'));
  assert.strictEqual(JSON.parse(app.storage.get('vc2:channel')).title, 'Craft Labs');
});

test('measuring the newest uploads fills the storage audits and the Avg SEO KPI', async () => {
  await tick(120);
  const audits = JSON.parse(app.storage.get('vc2:audits') || '{}');
  assert.ok(Object.keys(audits).length > 0, 'watch pages were graded');
  const audit = Object.values(audits)[0];
  assert.ok(audit.total > 0 && audit.total <= 100);
  assert.match(text('home-kpis'), /\d+\/100/, 'Avg SEO shows a measured score');
  assert.ok(
    app.seen.filter((call) => call.url.includes('/watch?v=')).length >= 3,
    'the three newest uploads were read'
  );
});

test('a channel name goes through channel search and adopts the tapped hit', async () => {
  byId('channel-input').value = 'craft labs';
  byId('connect-form').dispatch('submit');
  await tick(40);
  assert.strictEqual(byId('channel-hits').children.length, 1);
  assert.match(text('channel-hits'), /Craft Labs/);
  assert.ok(app.seen.some((call) => call.url.includes('sp=EgIQAg')), 'channel-filtered search');

  click(byId('channel-hits').children[0]);
  await tick(40);
  assert.match(text('home-name'), /Craft Labs/);
  assert.strictEqual(byId('channel-hits').children.length, 0, 'hits clear after connecting');
});

/* --------------------------------------------------------------- outliers */

test('scanning a niche scores live rows against channel baselines', async () => {
  app.nav('outliers');
  byId('niche-input').value = 'rust gui';
  byId('scan-form').dispatch('submit');
  await tick(80);

  assert.strictEqual(byId('outlier-list').children.length, 3);
  assert.match(text('outliers-summary'), /\d+ results · \d+ outliers · median/);
  assert.match(text('outlier-list'), /\dx/);
  assert.match(text('outlier-status'), /channel baselines/);
  assert.ok(app.seen.some((call) => call.url.includes('/channel/UC_craft_labs/videos')));
});

test('the type filter switches between Shorts and Long-Form without refetching', async () => {
  const requests = app.invoked.filter((command) => command === 'vc_http').length;
  const filters = byId('outlier-filters').children;
  const shorts = filters.find((button) => button.textContent === 'Shorts');
  click(shorts);

  const rows = byId('outlier-list').children;
  assert.ok(rows.length >= 1 && rows.length <= 3);
  assert.match(text('outlier-list'), /Short/);
  assert.ok(!text('outlier-list').includes('12:0'), 'no long uploads left in the Shorts filter');

  const long = byId('outlier-filters').children.find((button) => button.textContent === 'Long-Form');
  click(long);
  assert.ok(byId('outlier-list').children.length >= 1);
  assert.strictEqual(
    app.invoked.filter((command) => command === 'vc_http').length,
    requests,
    'filtering is local'
  );

  click(byId('outlier-filters').children[0]);
});

test('an empty scan is refused before any request', async () => {
  byId('niche-input').value = '   ';
  byId('scan-form').dispatch('submit');
  await tick();
  assert.match(text('outlier-status'), /Type a niche/);
});

/* ------------------------------------------------------------------ ideas */

test('building the deck runs the real mining pipeline end to end', async () => {
  app.nav('ideas');
  click(byId('btn-ideas-build'));
  await tick(400);

  assert.strictEqual(byId('ideas-deck').hidden, false);
  assert.match(text('idea-counter'), /^1 of \d+$/);
  assert.ok(byId('idea-card').children.length >= 4, 'topic, prediction, reason, numbers');
  assert.match(text('idea-card'), /chance/);
  assert.match(text('idea-card'), /Competition \d+/);
  assert.match(text('idea-card'), /median views/);
  assert.match(text('idea-card'), /median/);
  assert.match(text('ideas-source'), /live results/);
  assert.ok(app.seen.some((call) => call.url.includes('suggestqueries')), 'autocomplete was queried');
  assert.ok(
    app.seen.filter((call) => call.url.includes('/results?search_query=')).length >= 2,
    'at least two live searches ran'
  );
  // The pipeline only reports what it measured.
  assert.match(text('ideas-status'), /\d+ measured ideas/);
});

test('the deck navigates, dismisses and saves without inventing content', async () => {
  const counter = text('idea-counter');
  const [, total] = counter.match(/^1 of (\d+)$/) || [];
  assert.ok(Number(total) >= 1);

  click(byId('btn-idea-next'));
  assert.match(text('idea-counter'), /^[12] of \d+$/);

  const before = byId('idea-card').textContent;
  click(byId('btn-idea-save'));
  assert.match(text('ideas-status'), /Saved/);
  const saved = JSON.parse(app.storage.get('vc2:ideas:saved') || '{}');
  assert.ok(Object.keys(saved).length >= 1);
  assert.strictEqual(Object.values(saved)[0].topic.length > 0, true);

  click(byId('btn-idea-dismiss'));
  const dismissed = JSON.parse(app.storage.get('vc2:ideas:dismissed') || '{}');
  assert.ok(Object.keys(dismissed).length >= 1, 'dismissals persist');
  assert.notStrictEqual(byId('idea-card').textContent, before, 'the next idea loaded');
});

test('“Open in Coach” carries the measured numbers into the prompt', async () => {
  click(byId('btn-idea-coach'));
  assert.strictEqual(byId('section-coach').hidden, false);
  const value = byId('coach-input').value;
  assert.match(value, /30-second Shorts script/);
  assert.match(value, /competition \d+\/100|no competition score/);
  assert.match(value, /live results/);
});

/* ------------------------------------------------------------------ coach */

test('without a model the coach answers with measured facts only', async () => {
  const before = app.aiCalls.length;
  byId('coach-input').value = 'What should I fix?';
  byId('coach-form').dispatch('submit');
  await tick(60);

  assert.strictEqual(app.aiCalls.length, before, 'no model call when none is configured');
  const log = text('coach-log');
  assert.match(log, /What should I fix\?/);
  assert.match(log, /Model off/);
  assert.match(log, /Channel median|SEO|views/);
  assert.match(log, /Set a model in Settings/);
  assert.match(text('coach-status'), /Measurement-only answer/);
});

test('quick prompts fill the composer and produce an answer', async () => {
  const chips = byId('coach-chips').children;
  const audit = chips.find((chip) => chip.textContent === 'Audit my channel');
  click(audit);
  await tick(60);
  assert.match(text('coach-log'), /Audit my channel using the measurements/);
  assert.match(text('coach-log'), /Model off/);
});

test('a BYOK provider receives the studio payload and its reply is rendered', async () => {
  byId('ai-provider').value = 'gemini';
  byId('ai-key').value = 'test-free-key';
  byId('ai-model').value = '';
  click(byId('btn-save-ai'));
  assert.match(text('ai-status'), /Saved/);

  byId('coach-input').value = 'Write 3 titles';
  byId('coach-form').dispatch('submit');
  await tick(80);

  assert.strictEqual(app.aiCalls.length, 1);
  const request = app.aiCalls[0];
  assert.strictEqual(request.provider, 'gemini');
  assert.strictEqual(request.stream, true, 'the app asks for token streaming');
  assert.strictEqual(request.apiKey, 'test-free-key');
  assert.strictEqual(request.messages[0].role, 'system');
  assert.match(request.messages[0].content, /Only cite numbers that appear/);
  const dataBlock = request.messages.find((message) => message.content.includes('Measurements available'));
  assert.ok(dataBlock, 'the measurement block is attached');
  assert.match(dataBlock.content, /Craft Labs/);
  assert.match(text('coach-log'), /Model answer for: Write 3 titles/);
  assert.match(text('coach-status'), /Answered by your model/);
  assert.match(text('coach-provider-note'), /gemini/);
  assert.strictEqual(app.eventHandlers.length, 0, 'the delta listener is released');
});

test('a streamed answer paints fragments before the command resolves', async () => {
  const seenFragments = [];
  const listen = app.sandbox.__TAURI__.event.listen;
  app.sandbox.__TAURI__.event.listen = async (name, handler) => {
    const off = await listen(name, (event) => {
      seenFragments.push(event.payload.text);
      handler(event);
    });
    return off;
  };

  byId('coach-input').value = 'Stream please';
  byId('coach-form').dispatch('submit');
  await tick(80);

  app.sandbox.__TAURI__.event.listen = listen;
  assert.ok(seenFragments.length >= 2, 'the shell emitted fragments');
  assert.strictEqual(seenFragments.join(''), 'Model answer for: Stream please');
  assert.match(text('coach-log'), /Model answer for: Stream please/);
  assert.strictEqual(app.eventHandlers.length, 0, 'no listener leaks after the answer');
});

test('an invalid BYOK save is refused before it can be used', async () => {
  byId('ai-provider').value = 'groq';
  byId('ai-key').value = '   ';
  click(byId('btn-save-ai'));
  assert.match(text('ai-status'), /needs your own key/);
  assert.strictEqual(app.sandbox.VidCraftApp.state.settings.ai.provider, 'gemini', 'nothing was saved');
});

test('the local endpoint must stay on loopback', async () => {
  byId('ai-provider').value = 'local';
  byId('ai-endpoint').value = 'https://models.some-cloud.example/v1';
  click(byId('btn-save-ai'));
  assert.match(text('ai-status'), /loopback/);

  byId('ai-endpoint').value = 'http://127.0.0.1:11434/v1';
  click(byId('btn-save-ai'));
  assert.match(text('ai-status'), /Saved/);
  assert.strictEqual(app.sandbox.VidCraftApp.state.settings.ai.provider, 'local');
});

test('the model test button reports the provider answer', async () => {
  click(byId('btn-test-ai'));
  await tick(60);
  assert.match(text('ai-status'), /Connected/);
  assert.strictEqual(app.sandbox.VidCraftApp.state.settings.ai.provider, 'local');
});

/* --------------------------------------------------------------- optimize */

test('opening a video fills the ring, the fix, the counters and the preview', async () => {
  app.nav('optimize');
  byId('optimize-url').value = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
  byId('optimize-form').dispatch('submit');
  await tick(80);

  assert.strictEqual(byId('optimize-panel').hidden, false);
  assert.match(byId('opt-ring').innerHTML, /<svg/);
  assert.match(text('opt-score-label'), /^SEO \d+\/100 · [SABCD]$/);
  assert.ok(text('opt-top-fix').length > 0);
  assert.strictEqual(byId('opt-parts').children.length, 6, 'six SEO parts');
  assert.match(text('opt-title-count'), new RegExp(byId('opt-title').value.length + '/100'));
  assert.match(text('opt-tag-count'), /tags?$/);
  assert.match(byId('feed-preview').innerHTML, /yt-card/);
  assert.match(byId('feed-preview').innerHTML, /Rust GUI/);
  assert.strictEqual(byId('optimize-picker').value, 'dQw4w9WgXcQ');
});

test('editing the title moves the ring, the counter and the preview together', async () => {
  const ringBefore = byId('opt-ring').innerHTML;
  const title = byId('opt-title');
  title.value = 'Rust GUI in 2026: 7 Proven Patterns That Actually Scale';
  title.dispatch('input', { target: title });

  assert.notStrictEqual(byId('opt-ring').innerHTML, ringBefore, 'the score re-rendered');
  assert.strictEqual(text('opt-title-count'), title.value.length + '/100');
  assert.match(byId('feed-preview').innerHTML, /Rust GUI in 2026: 7 Proven Patterns/);
});

test('tag chips add, remove and copy the real tag list', async () => {
  const tags = byId('opt-tags');
  tags.value = 'rust, gui, egui';
  tags.dispatch('input', { target: tags });
  assert.match(text('opt-tag-count'), /3 tags/);
  const chips = byId('keyword-chips').children;
  assert.ok(chips.length >= 3, 'one chip per tag');

  click(chips[0]);
  assert.match(text('opt-tag-count'), /2 tags/);

  click(byId('btn-copy-tags'));
  await tick();
  assert.match(text('optimize-status'), /copied/i);
});

test('the tag chips persist with Save tags and the draft is stored locally', async () => {
  click(byId('btn-save-tags'));
  const drafts = JSON.parse(app.storage.get('vc2:optimize:draft') || '{}');
  assert.ok(drafts.dQw4w9WgXcQ, 'the draft was written');
  assert.match(drafts.dQw4w9WgXcQ.tags, /gui/);
  assert.match(text('optimize-status'), /Draft saved/);
});

test('a failed thumbnail download reports the bridge error instead of a score', async () => {
  click(byId('btn-thumb-audit'));
  await tick(60);
  assert.match(text('optimize-status'), /thumbnail download failed/);
  assert.strictEqual(app.sandbox.VidCraftApp.state.optimize.thumbScore, 0);
});

test('loading the transcript renders captions and chapters', async () => {
  click(byId('btn-transcript'));
  await tick(60);
  assert.match(text('transcript-box'), /welcome back/);
  assert.match(text('transcript-chapters'), /⌐|\d+:\d+|Intro/);
  assert.match(text('optimize-status'), /Transcript ready/);
});

/* --------------------------------------------------------------- settings */

test('the language selector changes only the autocomplete language', async () => {
  app.nav('home');
  click(byId('btn-settings'));
  assert.strictEqual(byId('section-settings').hidden, false);
  const select = byId('setting-language');
  assert.ok(select.children.length >= 8, 'language options are built');
  select.value = 'hi';
  click(byId('btn-save-ai'));
  assert.strictEqual(JSON.parse(app.storage.get('vc2:settings')).language, 'hi');
});

test('app info is read from the bridge', async () => {
  await tick(30);
  assert.match(text('app-info'), /Version/);
  assert.match(text('app-info'), /1\.2\.0/);
  assert.match(text('app-info'), /Linux|linux/);
});

test('export writes a JSON snapshot through the native command', async () => {
  app.invoked.length = 0;
  click(byId('btn-export'));
  await tick(40);
  assert.ok(app.invoked.includes('vc_write_export'));
  assert.match(text('export-status'), /Exported to/);
});

test('clearing the library empties the stored state and the screens', async () => {
  click(byId('btn-wipe'));
  await tick(40);
  app.nav('home');
  assert.match(text('home-name'), /No channel connected/);
  assert.strictEqual(byId('home-dashboard').hidden, true);
  assert.strictEqual(app.storage.get('vc2:channel'), undefined);
  assert.strictEqual(app.sandbox.VidCraftApp.state.uploads.length, 0);
  assert.match(text('coach-log'), /VidCraft Coach/);
});
