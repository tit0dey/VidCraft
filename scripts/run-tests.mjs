#!/usr/bin/env node
/**
 * Runs every unit test in a single `node --test` invocation.
 *
 * Two Node behaviours make the naive command fragile: `node --test` ignores
 * glob patterns before Node 21, and a bare directory argument reports one
 * opaque failure on later releases. So the file list is resolved here and
 * passed explicitly — the same command works on Node 20 and 22+.
 */
import { readdirSync, statSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function collect(dir, out = []) {
  for (const entry of readdirSync(dir).sort()) {
    if (entry === 'node_modules' || entry.startsWith('.')) {
      continue;
    }
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      collect(full, out);
    } else if (entry.endsWith('.test.js')) {
      out.push(relative(root, full).split('\\').join('/'));
    }
  }
  return out;
}

const files = [
  ...collect(join(root, 'packages')),
  ...collect(join(root, 'apps', 'extension')),
  ...collect(join(root, 'apps', 'app-tauri'))
];

if (files.length === 0) {
  console.error('run-tests: no *.test.js files found');
  process.exit(1);
}

console.log(`run-tests: ${files.length} files`);
const child = spawn(process.execPath, ['--test', ...files], { stdio: 'inherit', cwd: root });
child.on('exit', (code) => process.exit(code === null ? 1 : code));
