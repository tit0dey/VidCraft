/**
 * UI contract tests for the v1.2.0 matte design system.
 *
 * There is no browser here, so instead of rendering the app these tests read
 * `index.html`, `styles.css` and `app.js` and assert the invariants that make a
 * phone layout work and keep the visual language honest:
 *
 *   - exact design tokens (obsidian canvas, hairline borders, one royal-blue
 *     CTA) and no legacy navy / neon / glow leftovers;
 *   - every text-on-background pair the app uses passes WCAG AA;
 *   - safe-area padding, 44px targets, 16px screen padding, 16px card radius,
 *     tabular numerals, 768px breakpoint, no horizontal overflow at 390x844;
 *   - the 5-tab bar, the 6 sections, and every id `app.js` touches exist;
 *   - user text reaches the DOM through textContent, with only the two audited
 *     innerHTML sinks (both escape through `charts`/`feedCardHtml`).
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..', '..', '..');
const SRC = path.join(ROOT, 'apps', 'app-tauri', 'src');
const html = fs.readFileSync(path.join(SRC, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(SRC, 'styles.css'), 'utf8');
const app = fs.readFileSync(path.join(SRC, 'app.js'), 'utf8');

const sandbox = { console, JSON, Math, Date, Number, String, Array, Object, RegExp };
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
const S = sandbox.VidCraftStudio;

/**
 * Extracts the first rule body for a selector list. Commas separate the
 * selectors so `rule('html,body')` matches the multi-line reset.
 */
function rule(selectorList) {
  const parts = String(selectorList)
    .split(',')
    .map((part) => part.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const pattern = new RegExp('(?:^|\\n)' + parts.join('\\s*,\\s*\\n?\\s*') + '\\s*\\{([^}]*)\\}');
  const match = pattern.exec(css);
  return match ? match[1] : '';
}

const TOKENS = {
  '--bg-canvas': '#09090b',
  '--bg-surface': '#131316',
  '--bg-input': '#1c1c21',
  '--border-subtle': '#242429',
  '--text-primary': '#fafafa',
  '--text-secondary': '#8e8e93',
  '--text-muted': '#52525b',
  '--accent': '#2563eb',
  '--accent-ink': '#ffffff',
  '--positive': '#22c55e',
  '--warning': '#f59e0b',
  '--danger': '#ef4444'
};

/* ------------------------------------------------------------- design tokens */

test('the palette is the exact matte token set', () => {
  for (const [name, value] of Object.entries(TOKENS)) {
    const declared = new RegExp(name + ':\\s*([^;]+);', 'i').exec(css);
    assert.ok(declared, name + ' must be declared');
    assert.strictEqual(declared[1].trim().toLowerCase(), value, name + ' must be ' + value);
  }
});

test('no legacy navy, neon or glow survives in the stylesheet', () => {
  for (const legacy of ['#0f1629', '#0e7490', '#06b6d4', '#22d3ee', '#a855f7', 'rgb(15, 22, 41)']) {
    assert.ok(!css.toLowerCase().includes(legacy), 'legacy colour left behind: ' + legacy);
  }
  assert.ok(!/box-shadow\s*:/i.test(css), 'no glow, no shadows: the system is flat');
  assert.ok(!/radial-gradient/i.test(css), 'no gradients');
  assert.ok(!/drop-shadow/i.test(css), 'no filtered glow');
  assert.ok(!/text-shadow/i.test(css.replace(/\.thumb-overlay[\s\S]*?\}/, '')), 'text shadows only on the thumbnail preview');
  assert.ok((css.match(/linear-gradient/gi) || []).length <= 2, 'linear-gradient is only the select chevron');
});

test('every text pair passes WCAG AA', () => {
  const pairs = [
    ['--text-primary', '--bg-canvas'],
    ['--text-primary', '--bg-surface'],
    ['--text-primary', '--bg-input'],
    ['--text-secondary', '--bg-canvas'],
    ['--text-secondary', '--bg-surface'],
    ['--accent-ink', '--accent']
  ];
  for (const [foreground, background] of pairs) {
    const ratio = S.contrastRatio(TOKENS[foreground], TOKENS[background]);
    assert.ok(ratio >= 4.5, foreground + ' on ' + background + ' is only ' + ratio + ':1');
  }
  // --text-muted is the spec's decorative token (2.57:1). It may only paint
  // glyphs, never copy:
  assert.ok(S.contrastRatio(TOKENS['--text-muted'], TOKENS['--bg-canvas']) >= 2.5);
  for (const match of css.matchAll(/([^{}]+)\{[^}]*color:\s*var\(--text-muted\)[^}]*\}/g)) {
    assert.match(match[1].trim(), /^\.chevron\b/, 'informational text must use --text-secondary: ' + match[1].trim());
  }
});

test('body text uses the system stack and measured numbers are tabular', () => {
  const root = rule(':root');
  assert.match(root, /--font:\s*-apple-system,\s*BlinkMacSystemFont,\s*"Inter",\s*"Roboto"/);
  const body = /\nbody \{\n  font-family: var\(--font\);([^}]*)\}/.exec(css);
  assert.ok(body, 'the body rule must set the system stack');
  assert.match(body[1], /background:\s*var\(--bg-canvas\)/);
  assert.match(
    css,
    /\.metric,[\s\S]*?font-variant-numeric:\s*tabular-nums/,
    'the metric class group must use tabular numerals'
  );
  assert.match(rule('.home-head__meta'), /font-variant-numeric:\s*tabular-nums/);
});

test('spacing follows 16px screens, 14px cards and a 16px radius', () => {
  const root = rule(':root');
  assert.match(root, /--pad-screen:\s*16px/);
  assert.match(root, /--pad-card:\s*14px/);
  assert.match(root, /--radius-card:\s*16px/);
  assert.match(rule('.card'), /padding:\s*var\(--pad-card\)/);
  assert.match(rule('.card'), /border-radius:\s*var\(--radius-card\)/);
  assert.match(rule('.app-header'), /padding:\s*max\(14px,\s*env\(safe-area-inset-top\)\)\s*var\(--pad-screen\)/);
  assert.match(rule('.app-main'), /padding:\s*16px\s*var\(--pad-screen\)\s*calc\(74px \+ env\(safe-area-inset-bottom\)\)/);
});

/* --------------------------------------------------------------- mobile shell */

test('the viewport opts into safe areas and the html cannot scroll sideways', () => {
  assert.match(html, /<meta name="viewport" content="[^"]*width=device-width/);
  assert.match(html, /viewport-fit=cover/);
  const reset = rule('html,body');
  assert.match(reset, /overflow:\s*hidden/);
  assert.match(css, /\*,\s*\n\*::before/, 'border-box reset must exist');
  assert.match(css, /\*\s*\{\s*\n\s*min-width:\s*0;/, 'flex/grid children must be allowed to shrink');
  assert.match(rule('.app'), /max-width:\s*100%/);
});

test('nothing on a 390px screen can force a horizontal scrollbar', () => {
  // Every fixed width must fit inside 390px minus the two 16px paddings.
  const widths = [...css.matchAll(/(?<![-\w])width:\s*(\d+)px/g)].map((match) => Number(match[1]));
  for (const width of widths) {
    assert.ok(width <= 358, 'a fixed width of ' + width + 'px overflows a 390px phone');
  }
  const appWidths = [...rule('.app').matchAll(/width:\s*([^;]+);/g)].map((match) => match[1]);
  for (const value of appWidths) {
    assert.ok(!/\d{3,}px/.test(value), '.app must not hardcode a desktop width');
  }
  // Long words must wrap instead of pushing the layout.
  assert.match(css, /overflow-wrap:\s*anywhere/);
  assert.match(css, /overflow-x:\s*hidden/);
});

test('the tab bar is fixed, safe-area aware and exactly five tabs', () => {
  const nav = /<nav class="tabbar"[^>]*>([\s\S]*?)<\/nav>/.exec(html);
  assert.ok(nav, 'the shell needs the tab bar');
  const tabs = [...nav[1].matchAll(/<button class="tab[^"]*" id="([^"]+)"[^>]*data-screen="([a-z]+)"/g)];
  assert.deepStrictEqual(
    tabs.map((match) => match[2]),
    ['home', 'outliers', 'ideas', 'coach', 'optimize']
  );
  for (const match of tabs) {
    const block = nav[1].slice(nav[1].indexOf('id="' + match[1] + '"'));
    assert.match(block.slice(0, 400), /tab__icon/, match[2] + ' needs an icon');
    assert.match(block.slice(0, 400), /tab__label/, match[2] + ' needs a visible label');
  }
  const bar = rule('.tabbar');
  assert.match(bar, /position:\s*fixed/);
  assert.match(bar, /bottom:\s*0/);
  assert.match(bar, /grid-template-columns:\s*repeat\(5/);
  assert.match(bar, /env\(safe-area-inset-bottom\)/);
  assert.match(rule('.tab'), /min-height:\s*48px/);
});

test('every button and input is at least 44px tall', () => {
  const root = rule(':root');
  assert.match(root, /--touch:\s*44px/);
  for (const selector of ['.btn', '.btn--sm', '.input', '.icon-btn', '.chip', '.seg__btn']) {
    const body = rule(selector);
    assert.match(
      body,
      new RegExp('(min-height|height):\\s*(var\\(--touch\\)|44px)'),
      selector + ' must be 44px'
    );
  }
  // No interactive control may declare a smaller target anywhere in the file.
  for (const match of css.matchAll(/([^{}]+)\{[^}]*min-height:\s*(\d+)px[^}]*\}/g)) {
    const selector = match[1].trim();
    if (/\.(btn|chip|seg__btn|icon-btn|tab|input)/.test(selector)) {
      assert.ok(Number(match[2]) >= 44, 'small target on ' + selector + ': ' + match[2] + 'px');
    }
  }
  assert.match(rule('.composer .btn'), /width:\s*var\(--touch\)/);
});

test('the five screens plus settings each exist exactly once', () => {
  for (const id of ['home', 'outliers', 'ideas', 'coach', 'optimize', 'settings']) {
    const occurrences = html.split('id="section-' + id + '"').length - 1;
    assert.strictEqual(occurrences, 1, 'section-' + id + ' must exist once');
  }
  assert.match(html, /id="tab-home"/);
  assert.match(html, /id="btn-settings"/);
});

test('the layout switches at 768px and nowhere else', () => {
  assert.match(css, /@media \(min-width: 768px\)/);
  assert.ok(!/min-width:\s*900px/.test(css), 'the old 900px breakpoint is gone');
  assert.ok(!/max-width:\s*768px/.test(css), 'the breakpoint is min-width: 768px');
});

/* ------------------------------------------------------------------ screens */

test('Home carries identity, a 2x2 KPI grid and a recent-uploads list', () => {
  assert.match(html, /id="home-avatar"/);
  assert.match(html, /id="home-name"/);
  assert.match(html, /id="home-meta"/);
  assert.match(html, /id="btn-switch-channel"/);
  assert.match(html, /id="home-kpis"/);
  assert.match(html, /id="home-uploads"/);
  assert.match(rule('.kpi-grid'), /grid-template-columns:\s*repeat\(2/);
  assert.match(rule('.thumb'), /aspect-ratio:\s*16\s*\/\s*9/);
  assert.match(rule('.thumb--short'), /aspect-ratio:\s*9\s*\/\s*16/);
});

test('Outliers has a search bar, three filters and one badge per card', () => {
  assert.match(html, /id="niche-input"/);
  assert.match(html, /id="outlier-filters"/);
  assert.match(html, /id="outlier-list"/);
  assert.match(app, /S\.FILTER_TYPES/);
  assert.match(rule('.badge'), /font-variant-numeric|border-radius/);
  assert.match(app, /class: 'badge'.*multiplier \+ 'x'|text: row\.multiplier \+ 'x'/);
});

test('Ideas focuses one card with a counter and three actions', () => {
  assert.match(html, /id="idea-card"/);
  assert.match(html, /id="idea-counter"/);
  for (const id of ['btn-idea-dismiss', 'btn-idea-save', 'btn-idea-coach']) {
    assert.match(html, new RegExp('id="' + id + '"'));
  }
  assert.match(rule('.idea-card__topic'), /font-size:\s*22px/);
  assert.match(rule('.idea-actions'), /grid-template-columns:\s*1fr 1fr 1\.4fr/);
  assert.match(app, /state\.ideas\.index \+ 1 \+ ' of ' \+ deck\.length/);
});

test('Coach is a full-height chat with a sticky composer and prompt chips', () => {
  assert.match(html, /id="coach-log"/);
  assert.match(html, /id="coach-chips"/);
  assert.match(html, /id="coach-form"/);
  assert.match(html, /id="coach-input"/);
  assert.match(rule('.bubble--user'), /background:\s*var\(--accent\)/);
  assert.match(rule('.bubble--user'), /color:\s*var\(--accent-ink\)/);
  assert.match(rule('.bubble--assistant'), /background:\s*var\(--bg-surface\)/);
  assert.match(rule('.chips'), /overflow-x:\s*auto/);
  const chat = rule('.screen--chat');
  assert.match(chat, /display:\s*flex/);
  assert.match(chat, /flex-direction:\s*column/);
  assert.match(chat, /height:\s*100%/);
  assert.match(chat, /env\(safe-area-inset-bottom\)/);
  assert.match(rule('.chat'), /min-height:\s*0/, 'the log must be the only scroller');
  assert.match(rule('.composer'), /flex:\s*0 0 auto/);
  for (const prompt of ['Audit my channel', 'Write 5 viral titles', '30s Shorts script', 'Analyze a video URL']) {
    assert.ok(app.includes(prompt), 'quick prompt missing: ' + prompt);
  }
});

test('Optimize has a ring, one fix, a title counter, tags and a collapsible preview', () => {
  for (const id of ['opt-ring', 'opt-score-label', 'opt-top-fix', 'opt-title', 'opt-title-count', 'opt-description', 'opt-tags', 'btn-copy-tags', 'feed-preview']) {
    assert.match(html, new RegExp('id="' + id + '"'));
  }
  assert.match(html, /<details class="panel" id="feed-preview-panel">/);
  assert.match(rule('.score-row__ring'), /width:\s*88px/);
  assert.match(app, /charts\.donutGauge/);
  assert.match(app, /state\.optimize\.draft\.title\.length \+ '\/100'/);
});

test('the feed preview classes emitted by studio-core are all styled', () => {
  const markup = S.feedCardHtml({
    title: 'T',
    channelName: 'C',
    viewsText: '1 view',
    ageText: 'today',
    durationText: '1:00',
    thumbnailUrl: 'https://i.ytimg.com/vi/x/hqdefault.jpg',
    avatarUrl: 'https://yt3.googleusercontent.com/a.jpg',
    mode: 'mobile',
    theme: 'dark'
  });
  const classes = new Set();
  for (const match of markup.matchAll(/class="([^"]+)"/g)) {
    match[1].split(/\s+/).forEach((name) => classes.add(name));
  }
  for (const name of classes) {
    assert.ok(css.includes('.' + name), 'no style for .' + name);
  }
});

/* ------------------------------------------------------------------- wiring */

test('every id app.js looks up exists in index.html', () => {
  const ids = new Set();
  for (const match of app.matchAll(/\$\('([a-z0-9-]+)'\)/g)) {
    ids.add(match[1]);
  }
  // `$('section-' + name)` is dynamic; check the six sections explicitly.
  for (const name of ['home', 'outliers', 'ideas', 'coach', 'optimize', 'settings']) {
    ids.add('section-' + name);
  }
  assert.ok(ids.size > 40, 'the scan should find the whole app surface');
  for (const id of ids) {
    assert.ok(html.includes('id="' + id + '"'), 'index.html is missing id="' + id + '"');
  }
});

test('the app declares exactly the five native bridge commands', () => {
  const commands = [...app.matchAll(/requireNative\(\)\('([a-z_]+)'/g)].map((match) => match[1]);
  assert.deepStrictEqual([...new Set(commands)].sort(), [
    'vc_ai_chat',
    'vc_app_info',
    'vc_fetch_bytes',
    'vc_http',
    'vc_write_export'
  ]);
  const rust = fs.readFileSync(path.join(ROOT, 'apps/app-tauri/src-tauri/src/lib.rs'), 'utf8');
  for (const command of new Set(commands)) {
    assert.ok(rust.includes('commands::' + command), command + ' is not registered in lib.rs');
  }
});

test('user text reaches the DOM through textContent, with two audited sinks', () => {
  const sinks = [...app.matchAll(/innerHTML\s*=/g)];
  assert.strictEqual(sinks.length, 2, 'only the score ring and the feed preview may use innerHTML');
  const ring = /ring\.innerHTML\s*=\s*charts\.donutGauge\(/.test(app);
  const stage = /stage\.innerHTML\s*=\s*S\.feedCardHtml\(/.test(app);
  assert.ok(ring && stage, 'both sinks must go through the escaping helpers');
  assert.match(app, /node\.textContent = String\(value\)/, 'the element helper only writes text');
  assert.ok(!/html:\s*/.test(app), 'no raw-markup option on el()');
});

test('the coach never falls back to canned replies', () => {
  assert.ok(app.includes('S.offlineFacts('), 'the no-model path must be measured facts');
  assert.ok(app.includes('S.coachMessages('), 'the model path must send the studio payload');
  assert.ok(!/answerQuestion|suggestTitles\(|scriptFor\(/.test(app), 'no template-based answer path');
});

test('no banned template string appears in the shipped app source', () => {
  const files = ['index.html', 'styles.css', 'app.js', 'studio-core.js'].map((name) =>
    fs.readFileSync(path.join(SRC, name), 'utf8')
  );
  const banned = [
    ['5', 'Mistakes', 'Everyone', 'Makes'].join(' '),
    ['I', 'Tested', 'It', 'for', '7', 'Days'].join(' '),
    ['vs.', 'The', 'One', 'Everyone', 'Recommends'].join(' '),
    ['Competition', '55'].join(' '),
    ['Potential', '35'].join(' ')
  ];
  for (const phrase of banned) {
    for (const source of files) {
      assert.ok(!source.includes(phrase), 'banned template shipped: ' + phrase);
    }
  }
});

test('accessibility basics are present', () => {
  assert.match(html, /<html lang="en" dir="ltr">/);
  assert.match(html, /class="skip-link" href="#app-main"/);
  assert.match(html, /<main class="app-main" id="app-main" tabindex="-1">/);
  assert.match(html, /<nav class="tabbar" id="tabbar" aria-label="Screens">/);
  assert.match(html, /role="status" aria-live="polite"/);
  const buttons = [...html.matchAll(/<button\b[^>]*>/g)].map((match) => match[0]);
  for (const button of buttons) {
    assert.match(button, /type="(button|submit)"/, 'every button needs an explicit type');
  }
  assert.match(app, /setAttribute\('aria-current', 'page'\)/);
  assert.match(css, /:focus-visible/);
  assert.match(css, /prefers-reduced-motion/);
});

test('the theme colour matches the canvas for the system chrome', () => {
  assert.match(html, /<meta name="theme-color" content="#09090B" \/>/);
  assert.match(html, /<meta name="color-scheme" content="dark" \/>/);
  assert.match(css, /color-scheme:\s*dark/);
});
