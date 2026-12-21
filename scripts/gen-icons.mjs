#!/usr/bin/env node
/**
 * Generates every VidCraft PNG icon from code.
 *
 * No design tool, no binary blobs checked in blind: the mark is a rounded
 * square filled with the brand gradient and a play glyph, rendered with 16x
 * supersampling and encoded with a tiny dependency-free PNG writer. Run
 * `node scripts/gen-icons.mjs` after changing the palette.
 */
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

const TOP = [34, 211, 238]; // #22d3ee
const BOTTOM = [168, 85, 247]; // #a855f7
const SUPER = 4; // supersampling factor

const crcTable = (() => {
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
    crc = crcTable[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ -1) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

/** Encodes raw RGBA pixels as an 8-bit RGBA PNG. */
function encodePng(width, height, rgba) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: RGBA
  ihdr[10] = 0; // deflate
  ihdr[11] = 0; // adaptive filtering
  ihdr[12] = 0; // no interlace
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // filter: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride);
  }
  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

function insideRoundedRect(x, y, size, radius) {
  const r = radius;
  const cx = Math.min(Math.max(x, r), size - r);
  const cy = Math.min(Math.max(y, r), size - r);
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= r * r;
}

function insideTriangle(x, y, size) {
  const ax = 0.38 * size;
  const ay = 0.29 * size;
  const bx = 0.38 * size;
  const by = 0.71 * size;
  const cx = 0.73 * size;
  const cy = 0.5 * size;
  const d1 = (x - bx) * (ay - by) - (ax - bx) * (y - by);
  const d2 = (x - cx) * (by - cy) - (bx - cx) * (y - cy);
  const d3 = (x - ax) * (cy - ay) - (cx - ax) * (y - ay);
  const hasNeg = d1 < 0 || d2 < 0 || d3 < 0;
  const hasPos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(hasNeg && hasPos);
}

/** Renders the master artwork at `size` SSR times, then box-downsamples. */
function renderIcon(size) {
  const big = size * SUPER;
  const hi = Buffer.alloc(big * big * 4);
  const radius = big * 0.22;
  for (let y = 0; y < big; y += 1) {
    const t = y / (big - 1);
    const base = [
      Math.round(TOP[0] + (BOTTOM[0] - TOP[0]) * t),
      Math.round(TOP[1] + (BOTTOM[1] - TOP[1]) * t),
      Math.round(TOP[2] + (BOTTOM[2] - TOP[2]) * t)
    ];
    for (let x = 0; x < big; x += 1) {
      const offset = (y * big + x) * 4;
      if (!insideRoundedRect(x + 0.5, y + 0.5, big, radius)) {
        hi[offset + 3] = 0;
        continue;
      }
      let r = base[0];
      let g = base[1];
      let b = base[2];
      if (insideTriangle(x + 0.5, y + 0.5, big)) {
        r = 255;
        g = 255;
        b = 255;
      }
      hi[offset] = r;
      hi[offset + 1] = g;
      hi[offset + 2] = b;
      hi[offset + 3] = 255;
    }
  }

  const out = Buffer.alloc(size * size * 4);
  const samples = SUPER * SUPER;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < SUPER; sy += 1) {
        for (let sx = 0; sx < SUPER; sx += 1) {
          const src = ((y * SUPER + sy) * big + (x * SUPER + sx)) * 4;
          const alpha = hi[src + 3] / 255;
          r += hi[src] * alpha;
          g += hi[src + 1] * alpha;
          b += hi[src + 2] * alpha;
          a += alpha;
        }
      }
      const offset = (y * size + x) * 4;
      if (a === 0) {
        out[offset + 3] = 0;
        continue;
      }
      out[offset] = Math.round(r / a);
      out[offset + 1] = Math.round(g / a);
      out[offset + 2] = Math.round(b / a);
      out[offset + 3] = Math.round((a / samples) * 255);
    }
  }
  return out;
}

/* ------------------------------------------------------------ containers */

/** Windows `.ico` holding PNG-compressed frames (Vista+). */
function encodeIco(sizes) {
  const frames = sizes.map((size) => ({ size, png: encodePng(size, size, renderIcon(size)) }));
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(frames.length, 4);
  const directory = Buffer.alloc(16 * frames.length);
  let offset = header.length + directory.length;
  frames.forEach((frame, index) => {
    const at = index * 16;
    directory[at] = frame.size >= 256 ? 0 : frame.size;
    directory[at + 1] = frame.size >= 256 ? 0 : frame.size;
    directory[at + 2] = 0; // palette
    directory[at + 3] = 0; // reserved
    directory.writeUInt16LE(1, at + 4); // colour planes
    directory.writeUInt16LE(32, at + 6); // bits per pixel
    directory.writeUInt32LE(frame.png.length, at + 8);
    directory.writeUInt32LE(offset, at + 12);
    offset += frame.png.length;
  });
  return Buffer.concat([header, directory, ...frames.map((frame) => frame.png)]);
}

/** macOS `.icns` with PNG payloads (supported since 10.7). */
function encodeIcns(entries) {
  const chunks = entries.map(([type, size]) => {
    const png = encodePng(size, size, renderIcon(size));
    const header = Buffer.alloc(8);
    header.write(type, 0, 4, 'ascii');
    header.writeUInt32BE(png.length + 8, 4);
    return Buffer.concat([header, png]);
  });
  const body = Buffer.concat(chunks);
  const header = Buffer.alloc(8);
  header.write('icns', 0, 4, 'ascii');
  header.writeUInt32BE(body.length + 8, 4);
  return Buffer.concat([header, body]);
}

const targets = [
  ['apps/extension/icons/icon-16.png', 16],
  ['apps/extension/icons/icon-32.png', 32],
  ['apps/extension/icons/icon-48.png', 48],
  ['apps/extension/icons/icon-128.png', 128],
  ['assets/icon-512.png', 512],
  ['apps/app-tauri/src-tauri/icons/32x32.png', 32],
  ['apps/app-tauri/src-tauri/icons/128x128.png', 128],
  ['apps/app-tauri/src-tauri/icons/128x128@2x.png', 256],
  ['apps/app-tauri/src-tauri/icons/icon.png', 512]
];

for (const [relative, size] of targets) {
  const file = join(root, relative);
  mkdirSync(dirname(file), { recursive: true });
  const png = encodePng(size, size, renderIcon(size));
  writeFileSync(file, png);
  console.log(`icon: ${relative} (${size}x${size}, ${png.length} bytes)`);
}

const icoPath = join(root, 'apps/app-tauri/src-tauri/icons/icon.ico');
writeFileSync(icoPath, encodeIco([16, 32, 48, 64, 128, 256]));
console.log(`icon: apps/app-tauri/src-tauri/icons/icon.ico (6 frames)`);

const icnsPath = join(root, 'apps/app-tauri/src-tauri/icons/icon.icns');
writeFileSync(
  icnsPath,
  encodeIcns([
    ['ic07', 128],
    ['ic08', 256],
    ['ic09', 512],
    ['ic11', 32],
    ['ic12', 64],
    ['ic13', 256],
    ['ic14', 512]
  ])
);
console.log('icon: apps/app-tauri/src-tauri/icons/icon.icns (7 frames)');
