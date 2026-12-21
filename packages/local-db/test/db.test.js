'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../src/index.js');

const FIXED = new Date('2026-12-21T10:00:00Z');
const fixedNow = () => FIXED;
let counter = 0;
const fixedId = () => `id-${++counter}`;

function makeStore(seed) {
  counter = 0;
  return db.createStore({
    adapter: db.createMemoryAdapter(seed),
    now: fixedNow,
    idFactory: fixedId
  });
}

/* ------------------------------------------------------------------ *
 * CSV codec
 * ------------------------------------------------------------------ */

test('quoteCell follows RFC 4180', () => {
  assert.equal(db.quoteCell('plain'), 'plain');
  assert.equal(db.quoteCell('a,b'), '"a,b"');
  assert.equal(db.quoteCell('say "hi"'), '"say ""hi"""');
  assert.equal(db.quoteCell('line1\nline2'), '"line1\nline2"');
  assert.equal(db.quoteCell(null), '');
  assert.equal(db.quoteCell(12), '12');
});

test('sanitizeCell blocks formula injection but keeps numbers usable', () => {
  assert.equal(db.sanitizeCell('=HYPERLINK("http://evil")'), `'=HYPERLINK("http://evil")`);
  assert.equal(db.sanitizeCell('+1'), `'+1`);
  assert.equal(db.sanitizeCell('@import'), `'@import`);
  assert.equal(db.sanitizeCell('-12'), '-12');
  assert.equal(db.sanitizeCell('-12.5'), '-12.5');
  assert.equal(db.sanitizeCell(''), '');
  assert.equal(db.sanitizeCell('safe text'), 'safe text');
});

test('serializeCsv writes a CRLF header and rows', () => {
  const csv = db.serializeCsv(['a', 'b'], [{ a: 1, b: 'x,y' }, { a: '-3', b: '=BAD()' }]);
  assert.equal(csv, 'a,b\r\n1,"x,y"\r\n-3,\'=BAD()\r\n');
});

test('parseCsv round-trips quotes, commas, newlines and unicode', () => {
  const rows = [['name', 'note'], ['Ada', 'a "quoted", name'], ['Lin', 'line1\nline2'], ['Zoë', 'emoji 🎬']];
  const text = rows.map((r) => r.map(db.quoteCell).join(',')).join('\r\n') + '\r\n';
  assert.deepEqual(db.parseCsv(text), rows);
});

test('parseCsv handles BOM, LF endings and blank trailing lines', () => {
  const parsed = db.parseCsv('\ufeffa,b\n1,2\n\n');
  assert.deepEqual(parsed, [['a', 'b'], ['1', '2']]);
  assert.deepEqual(db.parseCsv(''), []);
});

test('parseCsvRecords coerces numbers and booleans', () => {
  const { header, records } = db.parseCsvRecords('views,flag,name\n1234,true,hello\n-5,false,7\n');
  assert.deepEqual(header, ['views', 'flag', 'name']);
  assert.equal(records[0].views, 1234);
  assert.equal(records[0].flag, true);
  assert.equal(records[0].name, 'hello');
  assert.equal(records[1].views, -5);
  assert.equal(records[1].name, 7);
  assert.deepEqual(db.parseCsvRecords('').records, []);
});

/* ------------------------------------------------------------------ *
 * Store
 * ------------------------------------------------------------------ */

test('store writes, reads, lists and deletes', async () => {
  const store = makeStore();
  const saved = await store.put('videos', { videoId: 'abc', title: 'T', views: 100 });
  assert.equal(saved.updatedAt, FIXED.toISOString());
  assert.equal((await store.get('videos', 'abc')).title, 'T');
  assert.equal(await store.get('videos', 'missing'), null);
  assert.equal((await store.all('videos')).length, 1);
  assert.equal(await store.count('videos'), 1);
  await store.remove('videos', 'abc');
  assert.equal(await store.count('videos'), 0);
  await store.put('videos', { videoId: 'abc' });
  await store.clear('videos');
  assert.equal(await store.count('videos'), 0);
});

test('store fills ids for keyless stores and refuses keyless rows otherwise', async () => {
  const store = makeStore();
  const idea = await store.put('ideas', { title: 'Idea' });
  assert.equal(idea.id, 'id-1');
  assert.equal(idea.createdAt, FIXED.toISOString());
  await assert.rejects(() => store.put('videos', { title: 'no key' }), /missing its key "videoId"/);
});

test('store rejects unknown stores loudly', async () => {
  const store = makeStore();
  await assert.rejects(() => store.put('nope', {}), /unknown store: nope/);
  await assert.rejects(() => store.all('nope'), /unknown store: nope/);
});

test('query filters and sorts newest first', async () => {
  const store = makeStore();
  let clock = 0;
  const ticking = db.createStore({
    adapter: db.createMemoryAdapter(),
    now: () => new Date(Date.UTC(2026, 11, 21, 10, clock++)),
    idFactory: fixedId
  });
  await ticking.put('videos', { videoId: 'a', views: 10 });
  await ticking.put('videos', { videoId: 'b', views: 500 });
  await ticking.put('videos', { videoId: 'c', views: 900 });
  const all = await ticking.query('videos');
  assert.deepEqual(all.map((v) => v.videoId), ['c', 'b', 'a']);
  const big = await ticking.query('videos', (v) => v.views > 100);
  assert.deepEqual(big.map((v) => v.videoId), ['c', 'b']);
  assert.equal((await store.query('videos')).length, 0);
});

test('stats reports per-store counts', async () => {
  const store = makeStore();
  await store.put('videos', { videoId: 'a' });
  await store.put('keywords', { keyword: 'rust' });
  const stats = await store.stats();
  assert.equal(stats.videos, 1);
  assert.equal(stats.keywords, 1);
  assert.equal(stats.ideas, 0);
  assert.deepEqual(Object.keys(stats).sort(), db.storeNames().sort());
});

/* ------------------------------------------------------------------ *
 * CSV export / import
 * ------------------------------------------------------------------ */

test('exportCsv names the file and escapes content', async () => {
  const store = makeStore();
  await store.put('videos', { videoId: 'a', title: 'Commas, "quotes"', views: 100 });
  const exported = await store.exportCsv('videos');
  assert.equal(exported.filename, 'vidcraft-videos-2026-12-21.csv');
  assert.equal(exported.rows, 1);
  assert.match(exported.content, /^videoId,title,/);
  assert.match(exported.content, /"Commas, ""quotes"""/);
});

test('importCsv reports imported, skipped and errors', async () => {
  const store = makeStore();
  const csv =
    'videoId,title,views\n' +
    'a,"Title, with comma",120\n' +
    ',missing key,5\n' +
    'b,Second,7\n';
  const report = await store.importCsv('videos', csv);
  assert.equal(report.imported, 2);
  assert.equal(report.skipped, 1);
  assert.equal(report.store, 'videos');
  assert.match(report.errors[0], /row 3: missing videoId/);
  assert.equal((await store.get('videos', 'a')).views, 120);
});

test('CSV export/import round-trips a full record', async () => {
  const store = makeStore();
  const record = {
    videoId: 'x1',
    title: 'Multi\nline "title"',
    views: 1234,
    tags: ['a', 'b'],
    seoScore: 82.5
  };
  await store.put('videos', record);
  const exported = await store.exportCsv('videos');
  const fresh = makeStore();
  await fresh.importCsv('videos', exported.content);
  const restored = await fresh.get('videos', 'x1');
  assert.equal(restored.title, 'Multi\nline "title"');
  assert.equal(restored.views, 1234);
  assert.equal(restored.seoScore, 82.5);
  assert.equal(restored.tags, 'a | b');
});

/* ------------------------------------------------------------------ *
 * JSON export / import and migrations
 * ------------------------------------------------------------------ */

test('exportJson is versioned and scoped', async () => {
  const store = makeStore();
  await store.put('videos', { videoId: 'a' });
  const doc = await store.exportJson(['videos']);
  assert.equal(doc.app, 'VidCraft');
  assert.equal(doc.schemaVersion, db.SCHEMA_VERSION);
  assert.equal(doc.exportedAt, FIXED.toISOString());
  assert.equal(doc.data.videos.length, 1);
  assert.equal(doc.data.keywords, undefined);
  const everything = await store.exportJson();
  assert.deepEqual(Object.keys(everything.data).sort(), db.storeNames().sort());
});

test('importJson migrates old records and refuses newer schemas', async () => {
  const store = makeStore();
  const report = await store.importJson({
    schemaVersion: 1,
    data: {
      videos: [{ videoId: 'old', views: 2400, daysSincePublish: 2 }],
      keywords: [{ keyword: 'rust' }],
      ideas: [{ id: 'i1', title: 'Idea' }]
    }
  });
  assert.equal(report.imported, 3);
  const video = await store.get('videos', 'old');
  assert.equal(video.vph, 50);
  assert.equal(video.source, 'import');
  assert.equal((await store.get('keywords', 'rust')).verdict, 'No Data');
  assert.equal((await store.get('ideas', 'i1')).status, 'backlog');
  await assert.rejects(
    () => store.importJson({ schemaVersion: db.SCHEMA_VERSION + 1, data: {} }),
    /newer VidCraft/
  );
  await assert.rejects(() => store.importJson({ nope: true }), /missing "data"/);
});

test('importJson accepts a JSON string and ignores unknown stores', async () => {
  const store = makeStore();
  const report = await store.importJson(JSON.stringify({ data: { videos: [], aliens: [{ id: 1 }] } }));
  assert.equal(report.imported, 0);
  assert.equal(report.stores.aliens, undefined);
});

/* ------------------------------------------------------------------ *
 * Adapters
 * ------------------------------------------------------------------ */

test('memory adapter isolates callers from mutation', async () => {
  const adapter = db.createMemoryAdapter();
  const record = { videoId: 'a', tags: ['x'] };
  await adapter.put('videos', record);
  record.tags.push('mutated');
  const stored = await adapter.get('videos', 'a');
  assert.deepEqual(stored.tags, ['x']);
  stored.tags.push('also-mutated');
  assert.deepEqual((await adapter.get('videos', 'a')).tags, ['x']);
  assert.equal(adapter.kind, 'memory');
});

test('memory adapter accepts seed data', async () => {
  const adapter = db.createMemoryAdapter({ videos: [{ videoId: 'seeded' }] });
  assert.equal((await adapter.all('videos')).length, 1);
  assert.equal(await adapter.count('videos'), 1);
});

test('indexeddb adapter fails loudly when IndexedDB is missing', async () => {
  const adapter = db.createIndexedDbAdapter({ indexedDB: null });
  assert.equal(adapter.kind, 'indexeddb');
  await assert.rejects(() => adapter.all('videos'), /IndexedDB is unavailable/);
});

test('sqlite adapter forwards to Tauri IPC', async () => {
  const calls = [];
  const invoke = async (command, args) => {
    calls.push({ command, args });
    if (command === 'db_all') {
      return [{ videoId: 'a' }];
    }
    return { ok: true };
  };
  const adapter = db.createSqliteAdapter({ invoke });
  assert.equal(adapter.kind, 'sqlite');
  await adapter.put('videos', { videoId: 'a' });
  await adapter.get('videos', 'a');
  await adapter.remove('videos', 'a');
  await adapter.clear('videos');
  await adapter.count('videos');
  assert.deepEqual(calls.map((c) => c.command), ['db_put', 'db_get', 'db_delete', 'db_clear', 'db_count']);
  assert.equal(calls[1].args.key, 'a');
  assert.deepEqual(await adapter.all('videos'), [{ videoId: 'a' }]);
  assert.throws(() => db.createSqliteAdapter({}), /requires an invoke function/);
});

test('createAutoStore falls back to memory without IndexedDB or IPC', async () => {
  const store = db.createAutoStore({ indexedDB: null });
  assert.equal(store.adapterKind, 'memory');
  const sqlite = db.createAutoStore({ invoke: async () => ({}) });
  assert.equal(sqlite.adapterKind, 'sqlite');
});

test('store exposes the schema for the dashboard', () => {
  const store = makeStore();
  assert.equal(store.schemaVersion, db.SCHEMA_VERSION);
  assert.ok(store.stores.includes('videos'));
  assert.deepEqual(store.STORES.videos.indexes, ['channelId']);
  assert.equal(db.STORES.videos.keyPath, 'videoId');
});
