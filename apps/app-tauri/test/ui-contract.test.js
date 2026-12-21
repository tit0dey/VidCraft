/**
 * UI contract tests for the mobile-first app shell.
 *
 * There is no browser in the test environment, so instead of rendering the app
 * these tests read `index.html` + `styles.css` and assert the things that break
 * a phone layout or an accessibility audit:
 *
 *   - the viewport allows safe-area padding and there is no horizontal scroll;
 *   - the five-tab bottom bar exists, is fixed, and becomes a rail on desktop;
 *   - every colour pair the app actually uses passes WCAG AA (4.5:1);
 *   - the classes studio-core emits for the feed preview are all styled;
 *   - user text reaches the DOM through textContent, with exactly two audited
 *     innerHTML sinks (both of which escape).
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
  'packages/ai-engine/src/index.js',
  'packages/ui/src/charts.js',
  'apps/app-tauri/src/studio-core.js'
]) {
  vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), sandbox, { filename: file });
}
const S = sandbox.VidCraftStudio;

/* --------------------------------------------------------------- mobile shell */

test('the viewport opts into safe-area padding', () => {
  assert.match(html, /<meta name="viewport" content="[^"]*width=device-width/);
  assert.match(html, /viewport-fit=cover/);
});

test('html and body forbid horizontal scrolling', () => {
  const rule = /html,\s*\nbody\s*\{([^}]*)\}/.exec(css);
  assert.ok(rule, 'html/body must share a reset rule');
  assert.match(rule[1], /overflow-x:\s*hidden/);
  assert.match(css, /\*\s*\{\s*\n\s*min-width:\s*0;/, 'flex/grid children must be allowed to shrink');
});

test('the navigation is a five-tab bar plus a settings entry', () => {
  const nav = /<nav class="app-nav"[\s\S]*?<\/nav>/.exec(html);
  assert.ok(nav, 'the shell needs a nav element');
  const sections = [...nav[0].matchAll(/data-section="([a-z]+)"/g)].map((match) => match[1]);
  assert.deepStrictEqual(sections.slice(0, 5), ['home', 'outliers', 'ideas', 'coach', 'optimize']);
  assert.ok(sections.includes('settings'), 'settings must be reachable inside the nav');
  const items = [...nav[0].matchAll(/<button class="nav-item[^"]*"[\s\S]*?<\/button>/g)];
  assert.strictEqual(items.length, 5, 'exactly five tab items');
  for (const item of items) {
    assert.match(item[0], /<svg class="nav-item__icon"/, 'each tab needs an icon');
    assert.match(item[0], /<span class="nav-item__label">/, 'each tab needs a visible label');
  }
});

test('the tab bar is fixed on phones and becomes a rail on desktop', () => {
  const navRule = /\n\.app-nav \{([^}]*)\}/.exec(css);
  assert.ok(navRule, '.app-nav must be styled');
  assert.match(navRule[1], /position:\s*fixed/);
  assert.match(navRule[1], /bottom:\s*0/);
  assert.match(navRule[1], /grid-template-columns:\s*repeat\(5/);

  const bodyRule = /\n\.app-body \{([^}]*)\}/.exec(css);
  assert.match(bodyRule[1], /padding-bottom:\s*calc\(var\(--tabbar\) \+ env\(safe-area-inset-bottom/);

  const headerRule = /\n\.app-header \{([^}]*)\}/.exec(css);
  assert.match(headerRule[1], /env\(safe-area-inset-top/);

  const desktop = css.slice(css.indexOf('@media (min-width: 900px)'));
  assert.match(desktop, /\.app-nav \{[\s\S]*?position:\s*sticky/);
  assert.match(desktop, /\.nav-foot \{[\s\S]*?display:\s*grid/);
});

test('no shell element is wider than a small phone', () => {
  for (const match of css.matchAll(/(?<![-\w])width:\s*(\d+)px/g)) {
    const value = Number(match[1]);
    assert.ok(value <= 360, `fixed width ${value}px risks horizontal overflow at 360px`);
  }
  // Breakpoints (>= 600px) are media-query thresholds, not element widths.
  for (const match of css.matchAll(/min-width:\s*(\d+)px/g)) {
    const value = Number(match[1]);
    if (value === 0 || value >= 600) {
      continue;
    }
    assert.ok(value <= 360, `min-width ${value}px risks horizontal overflow at 360px`);
  }
});

test('long text is allowed to wrap or clamp everywhere it can overflow', () => {
  assert.match(css, /\.video__title \{[^}]*overflow-wrap:\s*anywhere/);
  assert.match(css, /\.idea__title \{[^}]*overflow-wrap:\s*anywhere/);
  assert.match(css, /\.status \{[^}]*overflow-wrap:\s*anywhere/);
  assert.match(css, /\.transcript__text \{[^}]*overflow-wrap:\s*anywhere/);
  assert.match(css, /\.yt-card \{[\s\S]*?max-width:\s*100%/);
});

test('touch targets are at least 44px tall for inputs and primary buttons', () => {
  const inputRule = /\n\.input \{([^}]*)\}/.exec(css);
  assert.match(inputRule[1], /min-height:\s*44px/);
  const btnRule = /\n\.btn \{([^}]*)\}/.exec(css);
  assert.match(btnRule[1], /min-height:\s*44px/);
  const navItem = /\n\.nav-item \{([^}]*)\}/.exec(css);
  assert.match(navItem[1], /min-height:\s*48px/);
});

/* ------------------------------------------------------------------ contrast */

function theme(name) {
  const block = new RegExp('\\[data-theme="' + name + '"\\] \\{([\\s\\S]*?)\\n\\}').exec(css);
  assert.ok(block, `missing the ${name} theme`);
  const tokens = {};
  for (const match of block[1].matchAll(/--([a-z0-9-]+):\s*(#[0-9a-fA-F]{3,6}|rgba?\([^)]*\))/g)) {
    tokens[match[1]] = { value: match[2], raw: block[1] };
  }
  return tokens;
}

/** Flattens `rgba()` tints onto an opaque base so they can be measured. */
function solid(entry, base) {
  const hex = (value) => {
    const clean = String(value).replace('#', '');
    const full =
      clean.length === 3
        ? clean
            .split('')
            .map((part) => part + part)
            .join('')
        : clean;
    return [parseInt(full.slice(0, 2), 16), parseInt(full.slice(2, 4), 16), parseInt(full.slice(4, 6), 16)];
  };
  const value = String(entry.value || entry);
  if (value.startsWith('#')) {
    return value;
  }
  const parts = value.match(/[\d.]+/g).map(Number);
  const alpha = parts.length > 3 ? parts[3] : 1;
  const fg = parts.slice(0, 3);
  const bg = hex(base);
  const blended = fg.map((channel, index) => Math.round(channel * alpha + bg[index] * (1 - alpha)));
  return '#' + blended.map((channel) => channel.toString(16).padStart(2, '0')).join('');
}

for (const name of ['dark', 'light']) {
  test(`the ${name} theme passes WCAG AA for every text pair`, () => {
    const tokens = theme(name);
    const base = tokens.surface.value;
    const pairs = [
      ['text', 'bg'],
      ['text', 'surface'],
      ['muted', 'bg'],
      ['muted', 'surface'],
      ['muted', 'surface-2'],
      ['faint', 'surface'],
      ['primary-ink', 'primary'],
      ['good-ink', 'good-bg'],
      ['warn-ink', 'warn-bg'],
      ['bad-ink', 'bad-bg'],
      ['info-ink', 'info-bg']
    ];
    for (const [fg, bg] of pairs) {
      assert.ok(tokens[fg], `${name} theme is missing --${fg}`);
      assert.ok(tokens[bg], `${name} theme is missing --${bg}`);
      const ratio = S.contrastRatio(solid(tokens[fg], base), solid(tokens[bg], base));
      assert.ok(ratio >= 4.5, `${name}: ${fg} on ${bg} is ${ratio}:1, below 4.5:1`);
    }
  });
}

test('vibrant primary buttons keep white text readable', () => {
  for (const name of ['dark', 'light']) {
    const tokens = theme(name);
    assert.strictEqual(tokens['primary-ink'].value.toLowerCase(), '#ffffff');
    assert.ok(S.contrastRatio('#ffffff', tokens.primary.value) >= 4.5);
  }
});

test('focus is always visible and motion can be reduced', () => {
  assert.match(css, /:focus-visible \{[\s\S]*?outline:\s*2px solid var\(--brand\)/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(css, /@media \(prefers-contrast: more\)/);
});

/* --------------------------------------------------------------- feed preview */

test('every class the feed preview emits is styled', () => {
  const markup = S.feedCardHtml({
    title: 'T',
    thumbnailUrl: 'https://i.ytimg.com/vi/x/mq.jpg',
    avatarUrl: 'https://yt3.googleusercontent.com/a.jpg',
    mode: 'mobile',
    theme: 'light'
  });
  const classes = new Set();
  for (const match of markup.matchAll(/class="([^"]+)"/g)) {
    match[1].split(/\s+/).forEach((name) => classes.add(name));
  }
  assert.ok(classes.size >= 6);
  for (const name of classes) {
    assert.ok(css.includes('.' + name), `.${name} is rendered but never styled`);
  }
});

test('the overlay text has a scrim and a clamp so it never escapes the card', () => {
  assert.match(css, /\.thumb-overlay \{[^}]*position:\s*absolute/);
  assert.match(css, /\.thumb-overlay \{[^}]*font-size:\s*clamp\(/);
  assert.match(css, /\.thumb-overlay__box \{[^}]*background:\s*rgba\(0, 0, 0/);
});

/* ------------------------------------------------------------------- safety */

test('user text only reaches the DOM through textContent', () => {
  const sinks = [...app.matchAll(/(\w+)\.innerHTML\s*=/g)].map((match) => match[1]);
  assert.deepStrictEqual(sinks.sort(), ['ring', 'stage'], 'only the audited SVG/HTML sinks may use innerHTML');
  assert.match(app, /ring\.innerHTML = charts\.donutGauge\(/);
  assert.match(app, /stage\.innerHTML = S\.feedCardHtml\(/);
  assert.ok(!/document\.write|outerHTML\s*=/.test(app));
});

test('the app never evaluates strings and never invents endpoints', () => {
  assert.ok(!/\beval\s*\(|new\s+Function\s*\(/.test(app));
  assert.ok(!/https?:\/\/(?!www\.youtube\.com|youtube\.com|i\.ytimg\.com|yt3\.googleusercontent\.com|suggestqueries\.google\.com|127\.0\.0\.1|localhost)/.test(app),
    'every absolute URL must be a YouTube/thumbnail/suggest host or loopback');
  assert.match(app, /No Data/, 'unmeasurable values must print No Data');
});

test('the shell loads the studio core before the controller', () => {
  const order = [...html.matchAll(/<script src="([^"]+)"><\/script>/g)].map((match) => match[1]);
  assert.deepStrictEqual(order.slice(-2), ['studio-core.js', 'app.js']);
  for (const file of order) {
    assert.ok(fs.existsSync(path.join(SRC, file)), `${file} is loaded but missing`);
  }
});

test('icon-only controls carry an accessible name', () => {
  for (const match of html.matchAll(/<button[^>]*class="icon-btn"[^>]*>/g)) {
    assert.match(match[0], /aria-label="[^"]+"/, 'icon buttons need an aria-label');
  }
  for (const match of html.matchAll(/<input[^>]*id="([^"]+)"[^>]*>/g)) {
    const id = match[1];
    const labelled = html.includes(`for="${id}"`) || /aria-label=/.test(match[0]);
    assert.ok(labelled, `#${id} has no label`);
  }
});
