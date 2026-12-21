/* AUTO-GENERATED from apps/extension/src/local-db.js by scripts/vendor.mjs - do not edit. */
/**
 * Extension glue around `packages/local-db`.
 *
 * The service worker, the popup and the content script must all agree on one
 * database. Chrome gives each origin its own IndexedDB, so:
 *
 *   - the **service worker** and the **popup** share the extension origin and
 *     therefore one IndexedDB instance (the single source of truth)
 *   - the **content script** lives on youtube.com and never touches storage
 *     directly; it round-trips records through the worker
 *
 * Loaded after `vendor/local-db.js`.
 */
(function (root) {
  'use strict';

  var api = root.VidCraftLocalDb;
  if (!api) {
    throw new Error('VidCraftDb requires vendor/local-db.js to be loaded first');
  }

  var DB_NAME = 'vidcraft';
  var singleton = null;

  /** Returns the process-wide store (IndexedDB, or memory when unavailable). */
  function createExtensionStore() {
    if (singleton) {
      return singleton;
    }
    var hasIdb = typeof indexedDB !== 'undefined' && indexedDB !== null;
    singleton = api.createAutoStore({ indexedDB: hasIdb ? indexedDB : null, name: DB_NAME });
    return singleton;
  }

  /** Resets the singleton (used by tests and by "erase everything"). */
  function resetExtensionStore() {
    singleton = null;
  }

  /**
   * Triggers a file download from an extension page without any permission.
   * `text` is written as a Blob so CSV/JSON stay byte-exact (UTF-8, CRLF).
   */
  function downloadText(filename, text, mime) {
    var blob = new Blob([text], { type: mime || 'text/plain;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.rel = 'noopener';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(function () {
      URL.revokeObjectURL(url);
    }, 4000);
    return filename;
  }

  function downloadJson(filename, value) {
    return downloadText(filename, JSON.stringify(value, null, 2), 'application/json');
  }

  /** Copy to clipboard with a graceful fallback for older contexts. */
  async function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
    var area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    var ok = false;
    try {
      ok = document.execCommand('copy');
    } catch (err) {
      ok = false;
    }
    area.remove();
    return ok;
  }

  root.VidCraftDb = {
    createExtensionStore: createExtensionStore,
    resetExtensionStore: resetExtensionStore,
    downloadText: downloadText,
    downloadJson: downloadJson,
    copyText: copyText,
    DB_NAME: DB_NAME,
    STORES: api.STORES,
    SCHEMA_VERSION: api.SCHEMA_VERSION
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
