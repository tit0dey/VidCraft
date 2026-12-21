/* AUTO-GENERATED from packages/local-db/src/index.js by scripts/vendor.mjs - do not edit. */
/**
 * VidCraft local database.
 *
 * Three real adapters behind one interface:
 *
 *   - `createIndexedDbAdapter()`  browsers (the extension)
 *   - `createSqliteAdapter()`     Tauri desktop/Android (calls Rust commands)
 *   - `createMemoryAdapter()`     tests, private windows, instant demo mode
 *
 * Plus RFC-4180 CSV import/export with spreadsheet formula-injection hardening,
 * and a versioned JSON export that survives schema migrations.
 *
 * Nothing here talks to a network. The data files are yours.
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.VidCraftLocalDb = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var VERSION = '1.0.0';
  var SCHEMA_VERSION = 2;

  /**
   * Store definitions. `keyPath` is the primary key, `columns` drives CSV
   * export/import order, `indexes` are advisory (IndexedDB only).
   */
  var STORES = {
    videos: {
      keyPath: 'videoId',
      indexes: ['channelId'],
      columns: [
        'videoId', 'title', 'channelId', 'channelName', 'views', 'likes', 'comments',
        'durationSeconds', 'tags', 'hashtags', 'publishDate', 'daysSincePublish', 'vph',
        'outlierMultiplier', 'seoScore', 'thumbnailScore', 'source', 'updatedAt'
      ]
    },
    keywords: {
      keyPath: 'keyword',
      indexes: ['verdict'],
      columns: [
        'keyword', 'seed', 'demand', 'competition', 'opportunity', 'ease', 'verdict',
        'suggestionCount', 'lettersWithResults', 'medianTopViews', 'medianVph',
        'smallChannelCount', 'totalResults', 'updatedAt'
      ]
    },
    competitors: {
      keyPath: 'channelId',
      indexes: [],
      columns: [
        'channelId', 'name', 'handle', 'subscribers', 'videoCount', 'medianViews',
        'medianVph', 'uploadsPer28d', 'cadenceScore', 'updatedAt'
      ]
    },
    ideas: {
      keyPath: 'id',
      generatedKey: true,
      indexes: ['status'],
      columns: ['id', 'keyword', 'title', 'angle', 'score', 'status', 'notes', 'createdAt', 'updatedAt']
    },
    thumbnails: {
      keyPath: 'id',
      generatedKey: true,
      indexes: ['videoId'],
      columns: [
        'id', 'videoId', 'label', 'width', 'height', 'meanLuma', 'lumaStddev',
        'colorCount', 'edgeDensity', 'textAreaRatio', 'total', 'grade', 'createdAt'
      ]
    },
    settings: {
      keyPath: 'key',
      indexes: [],
      columns: ['key', 'value', 'updatedAt']
    }
  };

  function storeNames() {
    return Object.keys(STORES);
  }

  function storeDef(name) {
    var def = STORES[name];
    if (!def) {
      throw new Error('unknown store: ' + name);
    }
    return def;
  }

  /* ------------------------------------------------------------------ *
   * CSV: RFC 4180 with formula-injection hardening
   * ------------------------------------------------------------------ */

  var FORMULA_PREFIXES = ['=', '+', '@', '\t', '\r'];

  /** True when the string is a plain number (so `-12` is not "sanitised"). */
  function isNumericString(value) {
    return /^-?\d+(\.\d+)?$/.test(value);
  }

  /**
   * Neutralises spreadsheet formula injection. A cell starting with `=`, `+`,
   * `@`, tab or CR is prefixed with an apostrophe so Excel/Sheets treat it as
   * text instead of executing it. Negative numbers are left alone.
   */
  function sanitizeCell(value) {
    var text = value === null || value === undefined ? '' : String(value);
    if (text.length === 0) {
      return text;
    }
    var first = text.charAt(0);
    if (FORMULA_PREFIXES.indexOf(first) !== -1 && !isNumericString(text)) {
      return "'" + text;
    }
    return text;
  }

  /** Quotes a cell per RFC 4180 when needed. */
  function quoteCell(value) {
    var text = sanitizeCell(value);
    if (/[",\r\n]/.test(text)) {
      return '"' + text.replace(/"/g, '""') + '"';
    }
    return text;
  }

  /** Serialises rows to RFC-4180 CSV using CRLF line endings. */
  function serializeCsv(columns, rows) {
    var lines = [];
    lines.push(columns.map(quoteCell).join(','));
    for (var i = 0; i < rows.length; i += 1) {
      var row = rows[i] || {};
      var cells = [];
      for (var c = 0; c < columns.length; c += 1) {
        var value = row[columns[c]];
        if (Array.isArray(value)) {
          cells.push(quoteCell(value.join(' | ')));
        } else if (value !== null && typeof value === 'object') {
          cells.push(quoteCell(JSON.stringify(value)));
        } else {
          cells.push(quoteCell(value));
        }
      }
      lines.push(cells.join(','));
    }
    return lines.join('\r\n') + '\r\n';
  }

  /** Parses RFC-4180 CSV (quotes, escaped quotes, CRLF/LF, BOM) into rows. */
  function parseCsv(text) {
    var input = String(text === null || text === undefined ? '' : text);
    if (input.charCodeAt(0) === 0xfeff) {
      input = input.slice(1);
    }
    var rows = [];
    var row = [];
    var field = '';
    var inQuotes = false;
    var i = 0;
    while (i < input.length) {
      var ch = input.charAt(i);
      if (inQuotes) {
        if (ch === '"') {
          if (input.charAt(i + 1) === '"') {
            field += '"';
            i += 2;
            continue;
          }
          inQuotes = false;
          i += 1;
          continue;
        }
        field += ch;
        i += 1;
        continue;
      }
      if (ch === '"') {
        inQuotes = true;
        i += 1;
        continue;
      }
      if (ch === ',') {
        row.push(field);
        field = '';
        i += 1;
        continue;
      }
      if (ch === '\r' || ch === '\n') {
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
        if (ch === '\r' && input.charAt(i + 1) === '\n') {
          i += 2;
        } else {
          i += 1;
        }
        continue;
      }
      field += ch;
      i += 1;
    }
    if (field.length > 0 || row.length > 0) {
      row.push(field);
      rows.push(row);
    }
    return rows.filter(function (r) {
      return !(r.length === 1 && r[0] === '');
    });
  }

  function coerce(value) {
    var text = String(value === null || value === undefined ? '' : value);
    if (text === '') {
      return '';
    }
    if (isNumericString(text)) {
      return Number(text);
    }
    if (text === 'true') {
      return true;
    }
    if (text === 'false') {
      return false;
    }
    return text;
  }

  /** Parses CSV into records using the first row as the header. */
  function parseCsvRecords(text) {
    var rows = parseCsv(text);
    if (rows.length === 0) {
      return { header: [], records: [] };
    }
    var header = rows[0].map(function (h) { return String(h).trim(); });
    var records = [];
    for (var r = 1; r < rows.length; r += 1) {
      var row = rows[r];
      if (row.length === 1 && row[0] === '') {
        continue;
      }
      var record = {};
      for (var c = 0; c < header.length; c += 1) {
        if (!header[c]) {
          continue;
        }
        // Empty cells are omitted rather than stored as "" so numeric columns
        // stay numbers and missing data stays distinguishable from zero.
        if (row[c] === undefined || row[c] === '') {
          continue;
        }
        record[header[c]] = coerce(row[c]);
      }
      records.push(record);
    }
    return { header: header, records: records };
  }

  /* ------------------------------------------------------------------ *
   * Adapters
   * ------------------------------------------------------------------ */

  function clone(value) {
    if (value === null || value === undefined || typeof value !== 'object') {
      return value;
    }
    if (typeof structuredClone === 'function') {
      try {
        return structuredClone(value);
      } catch (err) {
        // fall through to JSON copy
      }
    }
    return JSON.parse(JSON.stringify(value));
  }

  /** In-memory adapter (tests, private windows, demo mode). */
  function createMemoryAdapter(seed) {
    var data = {};
    storeNames().forEach(function (name) {
      data[name] = new Map();
    });
    if (seed) {
      Object.keys(seed).forEach(function (name) {
        if (!data[name]) {
          data[name] = new Map();
        }
        seed[name].forEach(function (record) {
          var key = storeDef(name).keyPath;
          data[name].set(String(record[key]), clone(record));
        });
      });
    }
    return {
      kind: 'memory',
      async put(name, record) {
        storeDef(name);
        data[name].set(String(record[storeDef(name).keyPath]), clone(record));
        return clone(record);
      },
      async get(name, key) {
        storeDef(name);
        var found = data[name].get(String(key));
        return found ? clone(found) : null;
      },
      async all(name) {
        storeDef(name);
        return Array.from(data[name].values()).map(clone);
      },
      async remove(name, key) {
        storeDef(name);
        return data[name].delete(String(key));
      },
      async clear(name) {
        storeDef(name);
        data[name].clear();
      },
      async count(name) {
        storeDef(name);
        return data[name].size;
      }
    };
  }

  /** IndexedDB adapter used by the extension and the Tauri WebView fallback. */
  function createIndexedDbAdapter(options) {
    var opts = options || {};
    var factoryApi = opts.indexedDB || (typeof indexedDB !== 'undefined' ? indexedDB : null);
    var dbName = opts.name || 'vidcraft';
    var version = opts.version || SCHEMA_VERSION;
    var dbPromise = null;

    function open() {
      if (!factoryApi) {
        return Promise.reject(new Error('IndexedDB is unavailable in this context'));
      }
      if (dbPromise) {
        return dbPromise;
      }
      dbPromise = new Promise(function (resolve, reject) {
        var request = factoryApi.open(dbName, version);
        request.onupgradeneeded = function (event) {
          var db = request.result;
          storeNames().forEach(function (name) {
            var def = STORES[name];
            if (!db.objectStoreNames.contains(name)) {
              var store = db.createObjectStore(name, { keyPath: def.keyPath });
              def.indexes.forEach(function (index) {
                store.createIndex(index, index, { unique: false });
              });
            }
          });
          if (event && event.oldVersion === 0) {
            db.createObjectStore;
          }
        };
        request.onsuccess = function () { resolve(request.result); };
        request.onerror = function () { reject(request.error || new Error('IndexedDB open failed')); };
        request.onblocked = function () { reject(new Error('IndexedDB upgrade blocked by another tab')); };
      });
      return dbPromise;
    }

    function tx(name, mode, run) {
      return open().then(function (db) {
        return new Promise(function (resolve, reject) {
          var transaction = db.transaction(name, mode);
          var store = transaction.objectStore(name);
          var result;
          try {
            result = run(store);
          } catch (err) {
            reject(err);
            return;
          }
          transaction.oncomplete = function () { resolve(result && result.value !== undefined ? result.value : result); };
          transaction.onerror = function () { reject(transaction.error || new Error('IndexedDB transaction failed')); };
          transaction.onabort = function () { reject(transaction.error || new Error('IndexedDB transaction aborted')); };
        });
      });
    }

    function requestValue(request) {
      return new Promise(function (resolve, reject) {
        request.onsuccess = function () { resolve(request.result); };
        request.onerror = function () { reject(request.error); };
      });
    }

    return {
      kind: 'indexeddb',
      put: function (name, record) {
        storeDef(name);
        return open()
          .then(function (db) {
            var transaction = db.transaction(name, 'readwrite');
            transaction.objectStore(name).put(clone(record));
            return new Promise(function (resolve, reject) {
              transaction.oncomplete = function () { resolve(clone(record)); };
              transaction.onerror = function () { reject(transaction.error); };
            });
          });
      },
      get: function (name, key) {
        storeDef(name);
        return open().then(function (db) {
          return requestValue(db.transaction(name, 'readonly').objectStore(name).get(key));
        });
      },
      all: function (name) {
        storeDef(name);
        return open().then(function (db) {
          return requestValue(db.transaction(name, 'readonly').objectStore(name).getAll());
        });
      },
      remove: function (name, key) {
        storeDef(name);
        return open().then(function (db) {
          var transaction = db.transaction(name, 'readwrite');
          transaction.objectStore(name).delete(key);
          return new Promise(function (resolve, reject) {
            transaction.oncomplete = function () { resolve(true); };
            transaction.onerror = function () { reject(transaction.error); };
          });
        });
      },
      clear: function (name) {
        storeDef(name);
        return open().then(function (db) {
          var transaction = db.transaction(name, 'readwrite');
          transaction.objectStore(name).clear();
          return new Promise(function (resolve, reject) {
            transaction.oncomplete = function () { resolve(true); };
            transaction.onerror = function () { reject(transaction.error); };
          });
        });
      },
      count: function (name) {
        storeDef(name);
        return open().then(function (db) {
          return requestValue(db.transaction(name, 'readonly').objectStore(name).count());
        });
      },
      close: function () {
        return dbPromise
          ? dbPromise.then(function (db) { db.close(); dbPromise = null; })
          : Promise.resolve();
      },
      _tx: tx
    };
  }

  /**
   * SQLite adapter for Tauri. Delegates to the Rust commands implemented in
   * `apps/app-tauri/src-tauri/src/db.rs` - one table per store, JSON values.
   */
  function createSqliteAdapter(options) {
    var opts = options || {};
    var invoke = opts.invoke;
    if (typeof invoke !== 'function') {
      throw new Error('createSqliteAdapter requires an invoke function (Tauri IPC)');
    }
    return {
      kind: 'sqlite',
      put: function (name, record) {
        storeDef(name);
        return invoke('db_put', { store: name, record: record });
      },
      get: function (name, key) {
        storeDef(name);
        return invoke('db_get', { store: name, key: String(key) });
      },
      all: function (name) {
        storeDef(name);
        return invoke('db_all', { store: name });
      },
      remove: function (name, key) {
        storeDef(name);
        return invoke('db_delete', { store: name, key: String(key) });
      },
      clear: function (name) {
        storeDef(name);
        return invoke('db_clear', { store: name });
      },
      count: function (name) {
        storeDef(name);
        return invoke('db_count', { store: name });
      }
    };
  }

  /* ------------------------------------------------------------------ *
   * Store
   * ------------------------------------------------------------------ */

  function defaultIdFactory() {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) {
      return crypto.randomUUID();
    }
    return 'vc-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  /**
   * Wraps an adapter with validation, timestamps, migrations and export/import.
   */
  function createStore(options) {
    var opts = options || {};
    var adapter = opts.adapter || createMemoryAdapter();
    var now = opts.now || function () { return new Date(); };
    var idFactory = opts.idFactory || defaultIdFactory;

    function timestamp() {
      var date = now();
      return date instanceof Date ? date.toISOString() : String(date);
    }

    function keyOf(name, record) {
      var key = record[storeDef(name).keyPath];
      if (key === undefined || key === null || key === '') {
        throw new Error('record for ' + name + ' is missing its key "' + storeDef(name).keyPath + '"');
      }
      return String(key);
    }

    var store = {
      schemaVersion: SCHEMA_VERSION,
      adapterKind: adapter.kind,
      stores: storeNames(),
      STORES: STORES,

      async put(name, record) {
        var def = storeDef(name);
        var prepared = Object.assign({}, record);
        var keyMissing =
          prepared[def.keyPath] === undefined || prepared[def.keyPath] === null || prepared[def.keyPath] === '';
        if (keyMissing) {
          if (!def.generatedKey) {
            throw new Error('record for ' + name + ' is missing its key "' + def.keyPath + '"');
          }
          prepared[def.keyPath] = idFactory();
        }
        prepared.updatedAt = timestamp();
        if (name === 'ideas' && !prepared.createdAt) {
          prepared.createdAt = prepared.updatedAt;
        }
        keyOf(name, prepared);
        return adapter.put(name, prepared);
      },

      async get(name, key) {
        storeDef(name);
        return adapter.get(name, key);
      },

      async all(name) {
        storeDef(name);
        var rows = await adapter.all(name);
        return Array.isArray(rows) ? rows : [];
      },

      async remove(name, key) {
        storeDef(name);
        return adapter.remove(name, key);
      },

      async clear(name) {
        storeDef(name);
        return adapter.clear(name);
      },

      async count(name) {
        storeDef(name);
        return adapter.count(name);
      },

      /** Filters a store with a predicate, newest first when `updatedAt` exists. */
      async query(name, predicate) {
        var rows = await store.all(name);
        var filtered = typeof predicate === 'function' ? rows.filter(predicate) : rows;
        return filtered.sort(function (a, b) {
          var at = a.updatedAt || '';
          var bt = b.updatedAt || '';
          return at < bt ? 1 : at > bt ? -1 : 0;
        });
      },

      /** Exports one store as RFC-4180 CSV. */
      async exportCsv(name) {
        storeDef(name);
        var rows = await store.all(name);
        var columns = STORES[name].columns;
        var content = serializeCsv(columns, rows);
        var stamp = timestamp().slice(0, 10);
        return { filename: 'vidcraft-' + name + '-' + stamp + '.csv', content: content, rows: rows.length };
      },

      /** Imports CSV into a store. Returns a report instead of throwing. */
      async importCsv(name, csvText) {
        storeDef(name);
        var parsed = parseCsvRecords(csvText);
        var keyPath = STORES[name].keyPath;
        var imported = 0;
        var skipped = 0;
        var errors = [];
        for (var i = 0; i < parsed.records.length; i += 1) {
          var record = parsed.records[i];
          if (record[keyPath] === undefined || record[keyPath] === '') {
            skipped += 1;
            errors.push('row ' + (i + 2) + ': missing ' + keyPath);
            continue;
          }
          try {
            await store.put(name, record);
            imported += 1;
          } catch (err) {
            skipped += 1;
            errors.push('row ' + (i + 2) + ': ' + err.message);
          }
        }
        return { store: name, imported: imported, skipped: skipped, errors: errors, header: parsed.header };
      },

      /** Versioned JSON export of every store (or a subset). */
      async exportJson(names) {
        var selected = names && names.length ? names : storeNames();
        var data = {};
        for (var i = 0; i < selected.length; i += 1) {
          data[selected[i]] = await store.all(selected[i]);
        }
        return {
          app: 'VidCraft',
          schemaVersion: SCHEMA_VERSION,
          exportedAt: timestamp(),
          data: data
        };
      },

      /** Imports a JSON export, rejecting incompatible schema versions. */
      async importJson(payload) {
        var doc = typeof payload === 'string' ? JSON.parse(payload) : payload;
        if (!doc || typeof doc !== 'object' || !doc.data) {
          throw new Error('not a VidCraft export: missing "data"');
        }
        if (typeof doc.schemaVersion === 'number' && doc.schemaVersion > SCHEMA_VERSION) {
          throw new Error('export was written by a newer VidCraft (schema ' + doc.schemaVersion + ' > ' + SCHEMA_VERSION + ')');
        }
        var report = { imported: 0, stores: {} };
        var names = Object.keys(doc.data);
        for (var i = 0; i < names.length; i += 1) {
          var name = names[i];
          if (!STORES[name]) {
            continue;
          }
          var records = doc.data[name] || [];
          var count = 0;
          for (var r = 0; r < records.length; r += 1) {
            await store.put(name, migrateRecord(name, records[r]));
            count += 1;
          }
          report.stores[name] = count;
          report.imported += count;
        }
        return report;
      },

      /** Per-store row counts, used by the dashboard. */
      async stats() {
        var out = {};
        for (var i = 0; i < storeNames().length; i += 1) {
          out[storeNames()[i]] = await store.count(storeNames()[i]);
        }
        return out;
      }
    };
    return store;
  }

  /**
   * Forward-migrates a record. Kept intentionally small and pure so importing
   * a v1 export into v2 cannot silently corrupt data.
   */
  function migrateRecord(name, record) {
    var out = Object.assign({}, record);
    if (name === 'videos') {
      if (out.vph === undefined && out.views && out.daysSincePublish) {
        out.vph = Math.round((out.views / Math.max(1, out.daysSincePublish * 24)) * 100) / 100;
      }
      if (out.source === undefined) {
        out.source = 'import';
      }
    }
    if (name === 'keywords' && out.verdict === undefined) {
      out.verdict = 'No Data';
    }
    if (name === 'ideas' && out.status === undefined) {
      out.status = 'backlog';
    }
    return out;
  }

  /** Picks the best adapter for the current runtime. */
  function createAutoStore(options) {
    var opts = options || {};
    if (opts.invoke) {
      return createStore({ adapter: createSqliteAdapter({ invoke: opts.invoke }), now: opts.now, idFactory: opts.idFactory });
    }
    var globalIdb = typeof indexedDB !== 'undefined' ? indexedDB : null;
    var chosen = opts.indexedDB === undefined ? globalIdb : opts.indexedDB;
    if (chosen) {
      return createStore({
        adapter: createIndexedDbAdapter({ indexedDB: chosen, name: opts.name }),
        now: opts.now,
        idFactory: opts.idFactory
      });
    }
    return createStore({ adapter: createMemoryAdapter(), now: opts.now, idFactory: opts.idFactory });
  }

  return {
    VERSION: VERSION,
    SCHEMA_VERSION: SCHEMA_VERSION,
    STORES: STORES,
    storeNames: storeNames,
    createMemoryAdapter: createMemoryAdapter,
    createIndexedDbAdapter: createIndexedDbAdapter,
    createSqliteAdapter: createSqliteAdapter,
    createStore: createStore,
    createAutoStore: createAutoStore,
    migrateRecord: migrateRecord,
    sanitizeCell: sanitizeCell,
    quoteCell: quoteCell,
    serializeCsv: serializeCsv,
    parseCsv: parseCsv,
    parseCsvRecords: parseCsvRecords,
    isNumericString: isNumericString
  };
});
