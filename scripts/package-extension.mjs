#!/usr/bin/env node
/**
 * Builds deterministic, store-ready extension archives.
 *
 * Outputs (in `dist/`):
 *   vidcraft-chrome-<version>.zip   Chrome / Brave / Edge / Arc / Opera (MV3 worker)
 *   vidcraft-firefox-<version>.zip  Firefox (MV3 event page + gecko id)
 *
 * Both archives are byte-identical for identical inputs: fixed timestamps,
 * sorted entries, no extra metadata. The zip writer is ~60 lines of Node so the
 * build needs no dependencies and works in CI without pnpm.
 */
import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync, existsSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const extDir = join(root, 'apps/extension');
const distDir = join(root, 'dist');
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;

/* ------------------------------------------------------------- zip writer */

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let crc = -1;
  for (let i = 0; i < buffer.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ -1) >>> 0;
}

/** Fixed MS-DOS timestamp: 1980-01-01 00:00 — makes archives reproducible. */
const DOS_TIME = 0;
const DOS_DATE = (0 << 9) | (1 << 5) | 1;

function zip(entries) {
  const locals = [];
  const central = [];
  let offset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const raw = entry.data;
    const compressed = deflateRawSync(raw, { level: 9 });
    const crc = crc32(raw);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(DOS_TIME, 10);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, compressed);

    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(20, 4); // version made by
    header.writeUInt16LE(20, 6); // version needed
    header.writeUInt16LE(0x0800, 8);
    header.writeUInt16LE(8, 10);
    header.writeUInt16LE(DOS_TIME, 12);
    header.writeUInt16LE(DOS_DATE, 14);
    header.writeUInt32LE(crc, 16);
    header.writeUInt32LE(compressed.length, 20);
    header.writeUInt32LE(raw.length, 24);
    header.writeUInt16LE(name.length, 28);
    header.writeUInt16LE(0, 30);
    header.writeUInt16LE(0, 32);
    header.writeUInt16LE(0, 34);
    header.writeUInt16LE(0, 36);
    header.writeUInt32LE((0o100644 << 16) >>> 0, 38);
    header.writeUInt32LE(offset, 42);
    central.push(header, name);

    offset += local.length + name.length + compressed.length;
  }

  const centralBuffer = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuffer.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  return Buffer.concat([...locals, centralBuffer, end]);
}

/* ------------------------------------------------------------- collection */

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

const EXCLUDED = [/(^|\/)test\//, /\.test\.js$/, /(^|\/)\.DS_Store$/, /\.map$/, /\.zip$/];

function collect(manifest) {
  const entries = [];
  for (const file of walk(extDir)) {
    const name = relative(extDir, file).split(sep).join('/');
    if (EXCLUDED.some((pattern) => pattern.test(name))) {
      continue;
    }
    if (name === 'manifest.json') {
      entries.push({ name, data: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8') });
    } else {
      entries.push({ name, data: readFileSync(file) });
    }
  }
  return entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/* -------------------------------------------------------------- manifests */

const chromeManifest = JSON.parse(readFileSync(join(extDir, 'manifest.json'), 'utf8'));
if (chromeManifest.version !== version) {
  console.error(`manifest version ${chromeManifest.version} != package.json ${version}`);
  process.exit(1);
}

const firefoxManifest = JSON.parse(JSON.stringify(chromeManifest));
delete firefoxManifest.minimum_chrome_version;
firefoxManifest.background = {
  scripts: ['src/vendor/yt-parser.js', 'src/vendor/local-db.js', 'src/local-db.js', 'src/background.js']
};
firefoxManifest.browser_specific_settings = {
  gecko: {
    id: 'vidcraft@tit0dey.github.io',
    strict_min_version: '115.0',
    data_collection_permissions: { required: ['none'] }
  }
};

mkdirSync(distDir, { recursive: true });

const targets = [
  ['chrome', chromeManifest],
  ['firefox', firefoxManifest]
];

for (const [target, manifest] of targets) {
  const entries = collect(manifest);
  const archive = zip(entries);
  const file = join(distDir, `vidcraft-${target}-${version}.zip`);
  writeFileSync(file, archive);
  const bytes = entries.reduce((total, entry) => total + entry.data.length, 0);
  console.log(
    `${target}: ${relative(root, file)} — ${entries.length} files, ${(bytes / 1024).toFixed(1)} KiB raw, ${(archive.length / 1024).toFixed(1)} KiB zipped`
  );
}

if (!existsSync(join(distDir, `vidcraft-chrome-${version}.zip`))) {
  console.error('chrome archive missing after build');
  process.exit(1);
}
