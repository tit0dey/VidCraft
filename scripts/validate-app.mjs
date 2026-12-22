#!/usr/bin/env node
/**
 * Static validation for the Tauri desktop/Android shell.
 *
 * Rust cannot be compiled in this environment (and the GUI crates need system
 * toolkits), so the shell is checked structurally instead: the config must
 * point at real files, the CSP must forbid remote/eval, the webview must only
 * load local assets, every `invoke('vc_*')` must exist as a `#[tauri::command]`
 * and be registered in `generate_handler!`, and every control in index.html
 * must be wired in app.js.
 */
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const appDir = join(root, 'apps/app-tauri');
const srcDir = join(appDir, 'src');
const rustDir = join(appDir, 'src-tauri');

const problems = [];

// The v1.1.0 content templates this release deletes. Split so this validator
// does not itself contain the literals it forbids.
const BANNED_TEMPLATES = [
  ['5', 'Mistakes', 'Everyone', 'Makes'].join(' '),
  ['7', 'Mistakes', 'Everyone', 'Makes'].join(' '),
  ['I', 'Tested', 'It', 'for', '7', 'Days'].join(' '),
  ['I', 'Tried', 'It', 'for', '30', 'Days'].join(' '),
  ['vs.', 'The', 'One', 'Everyone', 'Recommends'].join(' '),
  ['Competition', '55'].join(' '),
  ['Potential', '35'].join(' ')
];
const fail = (message) => problems.push(message);
const read = (path) => readFileSync(path, 'utf8');

function walk(dir, out = []) {
  for (const entry of readdirSync(dir).sort()) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      walk(full, out);
    } else {
      out.push(full);
    }
  }
  return out;
}

/* ------------------------------------------------------------- configuration */

const pkg = JSON.parse(read(join(root, 'package.json')));
const appPkg = JSON.parse(read(join(appDir, 'package.json')));
const conf = JSON.parse(read(join(rustDir, 'tauri.conf.json')));
const cargo = read(join(rustDir, 'Cargo.toml'));
const lib = read(join(rustDir, 'src/lib.rs'));
const mainRs = read(join(rustDir, 'src/main.rs'));
const rustSources = walk(join(rustDir, 'src'))
  .filter((file) => file.endsWith('.rs'))
  .map((file) => read(file))
  .join('\n');

if (conf.productName !== 'VidCraft') {
  fail(`productName must be "VidCraft" (found "${conf.productName}")`);
}
if (conf.version !== pkg.version || appPkg.version !== pkg.version) {
  fail('tauri.conf.json / package.json versions must match the root version');
}
if (!/^[a-z0-9.]+\.[a-z0-9.]+\.[a-z0-9]+$/.test(conf.identifier || '')) {
  fail(`identifier "${conf.identifier}" must be reverse-DNS`);
}
if (!existsSync(join(rustDir, conf.build.frontendDist))) {
  fail(`frontendDist "${conf.build.frontendDist}" does not exist`);
}
if (conf.app.withGlobalTauri !== true) {
  fail('app.withGlobalTauri must be true so the shell can call its own commands');
}
const label = conf.app.windows?.[0]?.label;
if (!label) {
  fail('the main window needs an explicit label');
}
const capability = JSON.parse(read(join(rustDir, 'capabilities/default.json')));
if (!(capability.windows || []).includes(label)) {
  fail(`capabilities/default.json must target the "${label}" window`);
}
for (const permission of capability.permissions || []) {
  if (!permission.startsWith('core:')) {
    fail(`capability "${permission}" grants more than core window access`);
  }
}

const BUNDLE_FORMATS = ['msi', 'nsis', 'app', 'dmg', 'deb', 'rpm', 'appimage', 'updater'];
const csp = conf.app.security?.csp || '';
if (!csp) {
  fail('app.security.csp must be set');
}
if (/unsafe-eval|http:\/\/\*|https:\/\/\*/.test(csp)) {
  fail('CSP must not allow eval or wildcard remote origins');
}
if (!/script-src 'self'/.test(csp)) {
  fail("CSP must restrict scripts to 'self'");
}

// "all" is the portable choice: it builds every bundle format the host
// supports (msi/nsis on Windows, dmg on macOS, deb/appimage on Linux). Listing
// them explicitly makes every runner try the other platforms' formats and fail.
const targets = conf.bundle.targets;
if (targets !== 'all') {
  if (!Array.isArray(targets) || targets.length === 0) {
    fail('bundle.targets must be "all" or a non-empty array');
  } else if (targets.some((target) => !BUNDLE_FORMATS.includes(target))) {
    fail(`bundle.targets contains an unknown format: ${targets.join(', ')}`);
  }
}
for (const icon of conf.bundle.icon || []) {
  if (!existsSync(join(rustDir, icon))) {
    fail(`bundle icon ${icon} is missing (run npm run icons)`);
  }
}
if (!/license = "MIT"/.test(cargo)) {
  fail('Cargo.toml must declare license = "MIT"');
}
if (/native-tls/.test(cargo)) {
  fail('reqwest must use rustls (native-tls needs a system OpenSSL at build time)');
}
if (!/rustls-tls/.test(cargo)) {
  fail('reqwest must enable the rustls-tls feature');
}
if (!/tauri-build/.test(cargo)) {
  fail('tauri-build must be a build dependency');
}
if (!mainRs.includes('vidcraft_lib::run()')) {
  fail('main.rs must call vidcraft_lib::run()');
}

/* ------------------------------------------------------------------ commands */

const commands = [...rustSources.matchAll(/#\[tauri::command\][\s\S]*?pub (?:async )?fn ([a-z0-9_]+)/g)].map(
  (match) => match[1]
);
if (commands.length === 0) {
  fail('lib.rs defines no #[tauri::command] functions');
}
const handlerBlock = /generate_handler!\[([\s\S]*?)\]/.exec(lib);
if (!handlerBlock) {
  fail('lib.rs must register its commands with generate_handler!');
} else {
  // Entries may be bare (`greet`) or module-qualified (`commands::greet`).
  const registered = handlerBlock[1]
    .split(',')
    .map((entry) => entry.trim().split('::').pop())
    .filter(Boolean);
  for (const command of commands) {
    if (!registered.includes(command)) {
      fail(`${command} is defined but not registered in generate_handler!`);
    }
  }
  for (const entry of registered) {
    if (!commands.includes(entry)) {
      fail(`${entry} is registered but not defined as a command`);
    }
  }
}

/* --------------------------------------------------------------------- webview */

const appJs = read(join(srcDir, 'app.js'));
const indexHtml = read(join(srcDir, 'index.html'));
const files = new Set(walk(srcDir).map((file) => relative(srcDir, file).split('\\').join('/')));

if (/<script(?![^>]*\bsrc=)[^>]*>/i.test(indexHtml)) {
  fail('index.html contains an inline <script>');
}
if (/\son[a-z]+\s*=\s*["']/i.test(indexHtml)) {
  fail('index.html contains an inline event handler');
}
for (const match of indexHtml.matchAll(/<(?:script|link)[^>]*?(?:src|href)="([^"]+)"/g)) {
  const target = match[1];
  if (/^(https?:|data:)/i.test(target)) {
    fail(`index.html loads remote asset ${target}`);
    continue;
  }
  if (!files.has(target)) {
    fail(`index.html references ${target}, which does not exist`);
  }
}

for (const file of walk(srcDir)) {
  if (!file.endsWith('.js')) {
    continue;
  }
  const label = relative(srcDir, file).split('\\').join('/');
  try {
    new vm.Script(read(file), { filename: label });
  } catch (error) {
    fail(`${label}: syntax error \u2014 ${error.message}`);
  }
}

for (const requirement of ['vc_ai_chat', 'S.coachMessages', 'S.offlineFacts']) {
  if (!appJs.includes(requirement)) {
    fail(`app.js must keep the real model path (${requirement})`);
  }
}

const invoked = new Set(
  [...appJs.matchAll(/(?:invoke|requireNative\(\))!?\(\s*'(vc_[a-z0-9_]+)'/g)].map((match) => match[1])
);
for (const name of invoked) {
  if (!commands.includes(name)) {
    fail(`app.js invokes "${name}", which is not a Rust command`);
  }
}

const htmlIds = new Set([...indexHtml.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]));
for (const [, id] of appJs.matchAll(/\$\('([a-zA-Z0-9_-]+)'\)/g)) {
  if (!htmlIds.has(id)) {
    fail(`app.js reads #${id}, which index.html does not define`);
  }
}

// The five tabs are wired by delegation on `.tab` + `data-screen`.
const wiredByClass = /'\.tab'/.test(appJs);
for (const match of indexHtml.matchAll(/<(button|input|select|form|textarea)\b([^>]*)>/g)) {
  const tag = match[1];
  const attrs = match[2];
  const idMatch = /\sid="([^"]+)"/.exec(attrs);
  if (!idMatch) {
    continue;
  }
  const id = idMatch[1];
  if (appJs.includes(`'${id}'`)) {
    continue;
  }
  const isSubmit = tag === 'button' && /type="submit"/.test(attrs);
  const isNav = /data-screen="/.test(attrs) && wiredByClass;
  const isHiddenFile = tag === 'input' && /type="file"/.test(attrs) && /hidden/.test(attrs);
  if (isSubmit || isNav || isHiddenFile) {
    continue;
  }
  fail(`#${id} in index.html is never wired in app.js (dead control)`);
}

const navSections = new Set([...indexHtml.matchAll(/data-screen="([a-z]+)"/g)].map((match) => match[1]));
const sectionIds = new Set([...indexHtml.matchAll(/id="section-([a-z]+)"/g)].map((match) => match[1]));
// Settings is deliberately not a sixth tab: it opens from the header gear.
const OFF_TAB_SECTIONS = new Set(['settings']);
for (const section of navSections) {
  if (!sectionIds.has(section)) {
    fail(`tab "${section}" has no #section-${section}`);
  }
}
for (const section of sectionIds) {
  if (!navSections.has(section) && !OFF_TAB_SECTIONS.has(section)) {
    fail(`#section-${section} is unreachable from the tab bar`);
  }
  if (!new RegExp(`\\b${section}:\\s*\\[`).test(appJs)) {
    fail(`#section-${section} has no SECTIONS entry in app.js`);
  }
}
if (!/setSection\('settings'\)/.test(appJs)) {
  fail('#section-settings must be opened by the header gear button');
}
if (navSections.size !== 5) {
  fail(`the tab bar must offer exactly five screens (found ${navSections.size})`);
}
if (!/data-screen="home"/.test(indexHtml) || !/<nav class="tabbar"/.test(indexHtml)) {
  fail('the five-tab bottom bar is missing from index.html');
}

/* ------------------------------------------------------------------ hygiene */

for (const file of walk(appDir)) {
  const label = relative(appDir, file).split('\\').join('/');
  if (label.startsWith('src/vendor/') || label.startsWith('src-tauri/gen/')) {
    continue;
  }
  if (!/\.(js|html|css|rs|json|toml)$/.test(label)) {
    continue;
  }
  const source = read(file);
  if (/\bTODO\b|\bFIXME\b|\bXXX\b/.test(source)) {
    fail(`${label} contains a TODO/FIXME marker`);
  }
  if (/\beval\s*\(|new\s+Function\s*\(/.test(source)) {
    fail(`${label} uses eval/new Function`);
  }
  if (/example\.com/.test(source)) {
    fail(`${label} contains an example.com placeholder`);
  }
  for (const phrase of BANNED_TEMPLATES) {
    if (source.includes(phrase)) {
      fail(`${label} still ships the banned template "${phrase}"`);
    }
  }
  if (/\binnerHTML\s*=/.test(source) && !label.endsWith('app.js')) {
    fail(`${label} writes innerHTML; only app.js may, through the escaping helpers`);
  }
}

if (problems.length > 0) {
  console.error(`\n${problems.length} problem(s) found in apps/app-tauri:\n`);
  for (const problem of problems) {
    console.error(`  - ${problem}`);
  }
  process.exit(1);
}

console.log(
  `validate-app: ${commands.length} Rust commands, ${invoked.size} bridge calls, ` +
    `${htmlIds.size} element ids and ${navSections.size} sections checked — all good.`
);
