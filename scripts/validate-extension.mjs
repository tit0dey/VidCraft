#!/usr/bin/env node
/**
 * Static validation for `apps/extension`.
 *
 * The extension is shipped straight from this folder ("Load unpacked"), so a
 * broken reference or an inline handler would reach users. This script proves,
 * without a browser:
 *   - the manifest is MV3, version-synced and references only real files;
 *   - icons are real PNGs of the declared size;
 *   - no remote code, `eval`, inline <script> or inline event handlers exist;
 *   - every `$('id')` in the popup resolves to an element in popup.html, and
 *     every interactive element in popup.html is wired somewhere;
 *   - every `vc:*` message type used by the UI has a handler in the worker;
 *   - no TODO/FIXME/stub markers or placeholder hosts remain.
 */
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const extDir = join(root, 'apps/extension');

const problems = [];
const notes = [];

function fail(message) {
  problems.push(message);
}

function pass(message) {
  notes.push(message);
}

function read(path) {
  return readFileSync(path, 'utf8');
}

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      walk(full, out);
    } else {
      out.push(full);
    }
  }
  return out;
}

/* ---------------------------------------------------------------- manifest */

const manifestPath = join(extDir, 'manifest.json');
if (!existsSync(manifestPath)) {
  fail('manifest.json is missing');
}
const manifest = JSON.parse(read(manifestPath));
const rootPkg = JSON.parse(read(join(root, 'package.json')));
const files = walk(extDir);
const relativeFiles = new Set(files.map((file) => relative(extDir, file).split('\\').join('/')));

if (manifest.manifest_version !== 3) {
  fail(`manifest_version must be 3 (found ${manifest.manifest_version})`);
}
if (manifest.version !== rootPkg.version) {
  fail(`manifest version ${manifest.version} does not match package.json ${rootPkg.version}`);
}
if (!manifest.name || manifest.name.length > 75) {
  fail('manifest name must be present and at most 75 characters');
}
if (!manifest.description || manifest.description.length > 132) {
  fail('manifest description must be present and at most 132 characters');
}
if (manifest.background?.service_worker !== 'src/background.js') {
  fail('background.service_worker must be src/background.js');
}
if (manifest.background?.type) {
  fail('background.type is set: background.js uses importScripts and must stay a classic worker');
}
if (manifest.action?.default_popup !== 'src/popup.html') {
  fail('action.default_popup must be src/popup.html');
}

function requireFile(reference, label) {
  if (!reference) {
    fail(`${label}: empty reference`);
    return;
  }
  if (reference.includes('://')) {
    fail(`${label}: remote reference "${reference}" (MV3 forbids remote code)`);
    return;
  }
  if (!relativeFiles.has(reference)) {
    fail(`${label}: ${reference} does not exist`);
  }
}

Object.entries(manifest.icons || {}).forEach(([size, file]) => requireFile(file, `icons.${size}`));
Object.entries(manifest.action?.default_icon || {}).forEach(([size, file]) => requireFile(file, `action.default_icon.${size}`));
requireFile(manifest.background?.service_worker, 'background.service_worker');

for (const block of manifest.content_scripts || []) {
  (block.js || []).forEach((file) => requireFile(file, 'content_scripts.js'));
  (block.css || []).forEach((file) => requireFile(file, 'content_scripts.css'));
  for (const match of block.matches || []) {
    if (!/^https:\/\/(\*\.)?(www\.|m\.|studio\.)?youtube\.com\/\*$/.test(match)) {
      fail(`content_scripts match "${match}" is outside YouTube`);
    }
  }
}

const ALLOWED_PERMISSIONS = new Set(['storage', 'unlimitedStorage']);
for (const permission of manifest.permissions || []) {
  if (!ALLOWED_PERMISSIONS.has(permission)) {
    fail(`unexpected permission "${permission}" — VidCraft must stay minimal (storage only)`);
  }
}
if ((manifest.permissions || []).includes('tabs') || (manifest.permissions || []).includes('history')) {
  fail('privacy: VidCraft must not request tabs or history');
}

const ALLOWED_HOSTS = [
  'https://www.youtube.com/*',
  'https://m.youtube.com/*',
  'https://studio.youtube.com/*',
  'https://suggestqueries.google.com/*',
  'https://i.ytimg.com/*',
  'https://yt3.googleusercontent.com/*'
];
for (const host of manifest.host_permissions || []) {
  if (!ALLOWED_HOSTS.includes(host)) {
    fail(`host_permissions contains unexpected host "${host}"`);
  }
}
for (const host of ALLOWED_HOSTS) {
  if (!(manifest.host_permissions || []).includes(host)) {
    fail(`host_permissions is missing "${host}"`);
  }
}

/* ------------------------------------------------------------------- icons */

function pngSize(buffer) {
  if (buffer.length < 24 || buffer.readUInt32BE(0) !== 0x89504e47) {
    return null;
  }
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

for (const [size, file] of Object.entries(manifest.icons || {})) {
  const full = join(extDir, file);
  if (!existsSync(full)) {
    continue;
  }
  const dimensions = pngSize(readFileSync(full));
  if (!dimensions) {
    fail(`${file} is not a PNG`);
  } else if (dimensions.width !== Number(size) || dimensions.height !== Number(size)) {
    fail(`${file} is ${dimensions.width}x${dimensions.height}, expected ${size}x${size}`);
  }
}

/* ------------------------------------------------------------------ sources */

const jsFiles = files.filter((file) => file.endsWith('.js'));
for (const file of jsFiles) {
  const source = read(file);
  const label = relative(root, file);
  try {
    // Parses the file exactly like the browser would; catches stray `await`
    // inside a non-async callback, which no other gate would notice.
    new vm.Script(source, { filename: label });
  } catch (error) {
    fail(`${label}: syntax error — ${error.message}`);
  }
  if (/\beval\s*\(/.test(source) || /new\s+Function\s*\(/.test(source)) {
    fail(`${label}: eval/new Function violates the MV3 CSP`);
  }
  if (/\bTODO\b|\bFIXME\b|\bXXX\b|\bHACK\b/.test(source)) {
    fail(`${label}: contains a TODO/FIXME/XXX/HACK marker`);
  }
  if (/lorem ipsum/i.test(source)) {
    fail(`${label}: contains lorem ipsum placeholder text`);
  }
  if (/https?:\/\/(www\.)?example\.(com|org)/.test(source)) {
    fail(`${label}: contains an example.com placeholder host`);
  }
  if (/['"]<all_urls>['"]/.test(source)) {
    fail(`${label}: requests <all_urls>`);
  }
}

/* ------------------------------------------------------------- popup wiring */

const popupHtml = read(join(extDir, 'src/popup.html'));
const popupJs = read(join(extDir, 'src/popup.js'));

if (/<script(?![^>]*\bsrc=)[^>]*>/i.test(popupHtml)) {
  fail('popup.html contains an inline <script>, which the MV3 CSP blocks');
}
if (/\son[a-z]+\s*=\s*["']/i.test(popupHtml)) {
  fail('popup.html contains an inline event handler attribute');
}
if (/<style\b/i.test(popupHtml)) {
  fail('popup.html must not embed a <style> block; use styles.css');
}

for (const match of popupHtml.matchAll(/<(?:script|link)[^>]*?(?:src|href)="([^"]+)"/g)) {
  const target = match[1];
  if (/^https?:/i.test(target)) {
    fail(`popup.html loads remote asset ${target}`);
    continue;
  }
  const resolved = target.startsWith('/') ? target.slice(1) : `src/${target}`;
  if (!relativeFiles.has(resolved)) {
    fail(`popup.html references ${target}, which does not exist`);
  }
}

const htmlIds = new Set([...popupHtml.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]));
for (const [, id] of popupJs.matchAll(/\$\('([a-zA-Z0-9_-]+)'\)/g)) {
  if (!htmlIds.has(id)) {
    fail(`popup.js reads #${id}, which popup.html does not define`);
  }
}

/**
 * Controls are either wired by id (`$('btn-x')`), wired through their form's
 * submit handler, or wired collectively through a class selector (the tab
 * strip). Anything else would render as a dead button, so it fails the check.
 */
const wiredByClass = /querySelectorAll\('\.vc-tab'\)/.test(popupJs);
for (const match of popupHtml.matchAll(/<(button|input|select|form|textarea)\b([^>]*)>/g)) {
  const tag = match[1];
  const attrs = match[2];
  const idMatch = /\sid="([^"]+)"/.exec(attrs);
  if (!idMatch) {
    continue;
  }
  const id = idMatch[1];
  if (popupJs.includes(`'${id}'`)) {
    continue;
  }
  const isSubmit = tag === 'button' && /type="submit"/.test(attrs);
  const isTab = /role="tab"/.test(attrs) && wiredByClass;
  const isFileInput = tag === 'input' && /type="file"/.test(attrs) && popupJs.includes(`'import-json'`);
  if (isSubmit || isTab || isFileInput) {
    continue;
  }
  fail(`#${id} in popup.html is never wired in popup.js (dead control)`);
}

const panels = new Set([...popupHtml.matchAll(/id="panel-([a-z]+)"/g)].map((match) => match[1]));
for (const [, panel] of popupHtml.matchAll(/data-panel="([a-z]+)"/g)) {
  if (!panels.has(panel)) {
    fail(`tab points at data-panel="${panel}" but no #panel-${panel} exists`);
  }
}

/* -------------------------------------------------------- message contracts */

const background = read(join(extDir, 'src/background.js'));
const handled = new Set([...background.matchAll(/case\s+'(vc:[a-z-]+)'/g)].map((match) => match[1]));
const uiSources = {
  'src/content.js': read(join(extDir, 'src/content.js')),
  'src/popup.js': read(join(extDir, 'src/popup.js'))
};
for (const [label, source] of Object.entries(uiSources)) {
  for (const [, type] of source.matchAll(/type:\s*'(vc:[a-z-]+)'/g)) {
    if (!handled.has(type)) {
      fail(`${label} sends "${type}" but background.js has no handler`);
    }
  }
}
const unreferencedHandlers = [...handled].filter(
  (type) => !Object.values(uiSources).some((source) => source.includes(`'${type}'`))
);
if (unreferencedHandlers.length > 0) {
  // The worker router is also the API exercised by the unit tests; surface
  // which endpoints no UI calls so dead surface is visible in review.
  console.log(`  note  worker endpoints with no UI caller: ${unreferencedHandlers.join(', ')}`);
}

const importBlock = background.slice(0, background.indexOf('(function (root)'));
for (const [, path] of importBlock.matchAll(/'(\/src\/[^']+)'/g)) {
  const file = path.slice(1);
  if (!relativeFiles.has(file)) {
    fail(`background.js importScripts("${path}") does not exist`);
  }
}

/* ------------------------------------------------------------- file hygiene */

for (const file of files) {
  const label = relative(extDir, file).split('\\').join('/');
  if (label.endsWith('.map') || label.endsWith('.zip') || label.endsWith('.DS_Store')) {
    fail(`${label} should not ship inside the extension folder`);
  }
}
if (!relativeFiles.has('icons/icon-128.png')) {
  fail('icons/icon-128.png is missing — run `npm run icons`');
}

/* ---------------------------------------------------------------- reporting */

console.log(`manifest: ${manifest.name} v${manifest.version} (MV3)`);
console.log(`files: ${files.length} · scripts ${jsFiles.length} · ids ${htmlIds.size} · message types ${handled.size}`);
for (const note of notes) {
  console.log(`  ok  ${note}`);
}
if (problems.length > 0) {
  console.error(`\n${problems.length} problem(s) found:\n`);
  for (const problem of problems) {
    console.error(`  - ${problem}`);
  }
  process.exit(1);
}
console.log(`\nvalidate-extension: ${files.length} files, ${htmlIds.size} ids and ${handled.size} message types checked — all good.`);
