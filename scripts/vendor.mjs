#!/usr/bin/env node
/**
 * Keeps the extension and the Tauri WebView in sync with `packages/*`.
 *
 * A Manifest V3 extension can only load files that live inside its own folder,
 * and VidCraft ships zero-build ("Load unpacked" must work on a fresh clone).
 * So the shared packages are mirrored into `src/vendor/` byte for byte and CI
 * fails if a copy drifts. Edit the package source, then run:
 *
 *   node scripts/vendor.mjs
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

/** [source, destination] pairs. Order matters only for documentation. */
const MAPPINGS = [
  ['packages/yt-parser/src/index.js', 'apps/extension/src/vendor/yt-parser.js'],
  ['packages/ai-engine/src/index.js', 'apps/extension/src/vendor/ai-engine.js'],
  ['packages/local-db/src/index.js', 'apps/extension/src/vendor/local-db.js'],
  ['packages/ui/src/charts.js', 'apps/extension/src/vendor/charts.js'],
  ['packages/ui/src/theme.css', 'apps/extension/src/vendor/theme.css'],
  ['packages/yt-parser/src/index.js', 'apps/app-tauri/src/vendor/yt-parser.js'],
  ['packages/ai-engine/src/index.js', 'apps/app-tauri/src/vendor/ai-engine.js'],
  ['packages/local-db/src/index.js', 'apps/app-tauri/src/vendor/local-db.js'],
  ['packages/ui/src/charts.js', 'apps/app-tauri/src/vendor/charts.js'],
  ['packages/ui/src/theme.css', 'apps/app-tauri/src/vendor/theme.css'],
  // The shared glue layer (scoring mirror + browser-agnostic adapters) lives in
  // the extension and is mirrored into the desktop shell so both apps run the
  // exact same code instead of a drifting copy.
  ['apps/extension/src/scoring.js', 'apps/app-tauri/src/scoring.js'],
  ['apps/extension/src/local-db.js', 'apps/app-tauri/src/local-db.js'],
  ['apps/extension/src/yt-parser.js', 'apps/app-tauri/src/yt-parser.js'],
  ['apps/extension/src/ai-local.js', 'apps/app-tauri/src/ai-local.js']
];

const banner = (source) =>
  `/* AUTO-GENERATED from ${source} by scripts/vendor.mjs - do not edit. */\n`;

function build(source) {
  const content = readFileSync(join(root, source), 'utf8');
  const header = source.endsWith('.css') ? banner(source).replace('/*', '/* ') : banner(source);
  return header + content;
}

const check = process.argv.includes('--check');
let stale = [];

for (const [source, destination] of MAPPINGS) {
  const target = join(root, destination);
  const expected = build(source);
  if (check) {
    const actual = existsSync(target) ? readFileSync(target, 'utf8') : '';
    if (actual !== expected) {
      stale.push(destination);
    }
  } else {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, expected);
  }
}

if (check) {
  if (stale.length > 0) {
    console.error('Vendored copies are stale:\n  ' + stale.join('\n  '));
    console.error('\nRun: node scripts/vendor.mjs');
    process.exit(1);
  }
  console.log(`vendor: ${MAPPINGS.length} files in sync`);
} else {
  console.log(`vendor: wrote ${MAPPINGS.length} files`);
}
