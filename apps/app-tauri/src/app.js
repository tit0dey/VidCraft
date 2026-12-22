/**
 * VidCraft 1.2 — controller for the Tauri v2 shell.
 *
 * The webview cannot fetch YouTube without a CORS wall and cannot run a native
 * model, so this file talks to five Rust commands through `VidCraftTransport`:
 * `vc_http`, `vc_fetch_bytes`, `vc_write_export`, `vc_app_info` and
 * `vc_ai_chat` (a model the user configured — loopback or their own free key).
 *
 * Screens (exact set, 5 tabs + Settings):
 *   Home      channel identity, 2x2 measured KPIs, recent uploads
 *   Outliers  search + type filter, feed cards with one multiplier badge
 *   Ideas     one measured idea at a time, "n of m", Dismiss/Save/Coach
 *   Coach     real chat: model when configured, measured facts otherwise
 *   Optimize  ring, one fix, title/description/tags, preview, transcript
 *
 * Content rule for this file: no canned idea titles, no script templates, no
 * fabricated scores. Ideas come from `VidCraftStudio`'s mining pipeline over
 * real uploads, autocomplete and search results; chat text comes from a model
 * or from `VidCraftStudio.offlineFacts` (measurements only).
 */
(function (root) {
  'use strict';

  var doc = root.document;
  var tauri = root.__TAURI__;
  var invoke = tauri && tauri.core ? tauri.core.invoke : null;

  var yt = root.VidCraftYtParser;
  var scoring = root.VidCraftScoring;
  var charts = root.VidCraftCharts;
  var extract = root.VidCraftExtract;
  var S = root.VidCraftStudio;

  if (!S) {
    throw new Error('VidCraftStudio is required');
  }

  var SECTIONS = {
    home: ['Home', ''],
    outliers: ['Outliers', 'Breakouts vs each channel median'],
    ideas: ['Ideas', 'Mined from your channel + live search'],
    coach: ['Coach', ''],
    optimize: ['Optimize', 'Campaign SEO for one upload'],
    settings: ['Settings', 'Local-first controls']
  };

  var ORIGIN = 'https://www.youtube.com';
  var MAX_BASELINES = 6;
  var BASELINE_TTL = 12 * 60 * 60 * 1000;
  var MAX_SEEDS = 4;
  var MAX_QUERIES_PER_SEED = 2;
  var MAX_ANALYSES = 12;
  var IDEA_LIMIT = 10;
  var RECENT_AUDIT_COUNT = 3;

  var STORAGE = {
    settings: 'vc2:settings',
    channel: 'vc2:channel',
    baselines: 'vc2:baselines',
    saved: 'vc2:ideas:saved',
    dismissed: 'vc2:ideas:dismissed',
    draft: 'vc2:optimize:draft',
    audits: 'vc2:audits'
  };

  var LANGUAGE_OPTIONS = [
    ['en', 'English'],
    ['es', 'Español'],
    ['pt', 'Português'],
    ['hi', 'हिन्दी'],
    ['de', 'Deutsch'],
    ['fr', 'Français'],
    ['id', 'Bahasa Indonesia'],
    ['ja', '日本語'],
    ['ko', '한국어'],
    ['ar', 'العربية']
  ];

  var state = {
    section: 'home',
    settings: loadJSON(STORAGE.settings, {
      language: 'en',
      ai: { provider: 'off', key: '', model: '', endpoint: 'http://127.0.0.1:11434/v1' }
    }),
    channel: loadJSON(STORAGE.channel, null),
    uploads: [],
    records: {},
    audits: loadJSON(STORAGE.audits, {}),
    baselines: loadJSON(STORAGE.baselines, {}),
    searchHits: [],
    outliers: { keyword: '', rows: [], summary: null },
    filters: { type: 'all', sort: 'outlier' },
    ideas: {
      deck: [],
      index: 0,
      saved: loadJSON(STORAGE.saved, {}),
      dismissed: loadJSON(STORAGE.dismissed, {})
    },
    coach: { messages: [], busy: false, pending: '' },
    optimize: {
      record: null,
      snapshot: null,
      thumbScore: 0,
      thumbAudit: null,
      transcript: null,
      draft: { title: '', description: '', tags: '' },
      preview: { mode: 'mobile', theme: 'dark' },
      drafts: loadJSON(STORAGE.draft, {})
    },
    busy: Object.create(null)
  };

  if (!state.settings.ai) {
    state.settings.ai = { provider: 'off', key: '', model: '', endpoint: 'http://127.0.0.1:11434/v1' };
  }

  // The channel record caches its measured uploads so a relaunch shows the whole
  // dashboard immediately; `measureRecentUploads` refreshes the SEO numbers.
  if (state.channel && Array.isArray(state.channel.videos)) {
    state.uploads = state.channel.videos.slice(0, 15);
  }

  /* ------------------------------------------------------------------ *
   * Tiny DOM helpers
   * ------------------------------------------------------------------ */

  function $(id) {
    return doc.getElementById(id);
  }

  /** Builds a node. Only text is accepted — no markup sink by design. */
  function el(tag, attrs, children) {
    var node = doc.createElement(tag);
    var map = attrs || {};
    Object.keys(map).forEach(function (key) {
      var value = map[key];
      if (value === null || value === undefined) {
        return;
      }
      if (key === 'class') {
        node.className = value;
      } else if (key === 'text') {
        node.textContent = String(value);
      } else if (key === 'style') {
        node.style.cssText = String(value);
      } else if (key.indexOf('on') === 0 && typeof value === 'function') {
        node.addEventListener(key.slice(2), value);
      } else if (value === false) {
        return;
      } else if (value === true) {
        node.setAttribute(key, '');
      } else {
        node.setAttribute(key, String(value));
      }
    });
    (children || []).forEach(function (child) {
      if (child === null || child === undefined || child === false) {
        return;
      }
      node.appendChild(typeof child === 'string' ? doc.createTextNode(child) : child);
    });
    return node;
  }

  function svgUse(id, className) {
    var svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', className || 'chevron');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    var use = doc.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', '#' + id);
    svg.appendChild(use);
    return svg;
  }

  function clear(node) {
    while (node && node.firstChild) {
      node.removeChild(node.firstChild);
    }
    return node;
  }

  function say(target, message, kind) {
    var node = typeof target === 'string' ? $(target) : target;
    if (!node) {
      return;
    }
    node.textContent = message || '';
    node.className = 'status' + (kind ? ' status--' + kind : '');
  }

  function loadJSON(key, fallback) {
    try {
      var raw = root.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (error) {
      return fallback;
    }
  }

  function saveJSON(key, value) {
    try {
      root.localStorage.setItem(key, JSON.stringify(value));
    } catch (error) {
      /* a locked-down webview can refuse storage; the session keeps working */
    }
  }

  function reason(error) {
    var text = String((error && error.message) || error || 'unknown error');
    if (/status 429|too many/i.test(text)) {
      return 'YouTube is rate limiting this device — wait a minute and retry.';
    }
    if (/status 404/i.test(text)) {
      return 'That page does not exist on YouTube.';
    }
    if (/bridge|desktop shell/i.test(text)) {
      return 'The local bridge is unavailable — this build must run inside the VidCraft app.';
    }
    if (/API key|needs an API key/i.test(text)) {
      return text + ' Add a free key in Settings.';
    }
    return text;
  }

  async function copyText(text) {
    var value = String(text || '');
    try {
      await root.navigator.clipboard.writeText(value);
      return true;
    } catch (error) {
      var helper = el('textarea', { style: 'position:fixed;left:-9999px;top:0' });
      helper.value = value;
      doc.body.appendChild(helper);
      helper.select();
      var ok = false;
      try {
        ok = doc.execCommand('copy');
      } catch (inner) {
        ok = false;
      }
      doc.body.removeChild(helper);
      return ok;
    }
  }

  function initials(name) {
    var words = String(name || '?')
      .replace(/[^\w\s]/g, ' ')
      .trim()
      .split(/\s+/);
    var first = words[0] ? words[0].charAt(0).toUpperCase() : '?';
    var second = words[1] ? words[1].charAt(0).toUpperCase() : '';
    return first + second;
  }

  function median(values) {
    var list = (values || []).filter(function (value) {
      return Number.isFinite(value) && value > 0;
    });
    return list.length > 0 ? scoring.metrics.median(list) : 0;
  }

  /* ------------------------------------------------------------------ *
   * Bridge
   * ------------------------------------------------------------------ */

  function requireNative() {
    if (!invoke) {
      throw new Error('the local bridge is missing — open this build inside the VidCraft app');
    }
    return invoke;
  }

  var bridge = {
    http: function (url, options) {
      var opts = options || {};
      return requireNative()('vc_http', {
        url: url,
        method: opts.method || 'GET',
        body: typeof opts.body === 'string' ? opts.body : null,
        language: opts.language || 'en-US'
      });
    },
    bytes: function (url) {
      return requireNative()('vc_fetch_bytes', { url: url });
    },
    write: function (name, contents) {
      return requireNative()('vc_write_export', { name: name, contents: contents });
    },
    info: function () {
      return requireNative()('vc_app_info');
    },
    ai: function (request) {
      return requireNative()('vc_ai_chat', { request: request });
    }
  };

  root.VidCraftTransport = {
    fetchText: async function (url, options) {
      var opts = options || {};
      var result = await bridge.http(url, { language: opts.language });
      if (result.status < 200 || result.status >= 300) {
        throw new Error('YouTube returned status ' + result.status + ' for ' + url);
      }
      return result.body;
    },
    fetch: async function (url, init) {
      var options = init || {};
      var result = await bridge.http(url, {
        method: options.method || 'GET',
        body: typeof options.body === 'string' ? options.body : null
      });
      return {
        ok: result.status >= 200 && result.status < 300,
        status: result.status,
        headers: {
          get: function (name) {
            return String(name).toLowerCase() === 'content-type' ? result.content_type : null;
          }
        },
        text: async function () {
          return result.body;
        },
        json: async function () {
          return JSON.parse(result.body);
        }
      };
    }
  };

  /** YouTube pages are parsed with English labels, so always ask for English. */
  function pageLanguage() {
    return 'en-US,en;q=0.9';
  }

  function language() {
    return state.settings.language || 'en';
  }

  /* ------------------------------------------------------------------ *
   * Data layer
   * ------------------------------------------------------------------ */

  async function channelPage(url) {
    var html = await extract.fetchHtml(url, { language: pageLanguage() });
    return yt.parseChannelPage(html, {});
  }

  async function baselineFor(channelId) {
    var id = String(channelId || '');
    if (!id) {
      return null;
    }
    var cached = state.baselines[id];
    if (cached && Date.now() - Number(cached.at || 0) < BASELINE_TTL) {
      return cached;
    }
    var page = await channelPage(ORIGIN + '/channel/' + id + '/videos');
    var record = {
      at: Date.now(),
      title: page.title || '',
      handle: page.handle || '',
      avatarUrl: page.avatarUrl || '',
      subscribers: Number(page.subscribers) || 0,
      median: median(
        (page.videos || []).map(function (video) {
          return Number(video.views) || 0;
        })
      ),
      sample: (page.videos || []).length
    };
    state.baselines[id] = record;
    saveJSON(STORAGE.baselines, state.baselines);
    return record;
  }

  /** Resolves per-channel medians for up to `MAX_BASELINES` channels. */
  async function attachBaselines(items, limit) {
    var ids = [];
    (items || []).forEach(function (item) {
      var id = item && item.channel && item.channel.id;
      if (id && ids.indexOf(id) === -1) {
        ids.push(id);
      }
    });
    var wanted = ids.slice(0, limit || MAX_BASELINES);
    var medians = {};
    for (var start = 0; start < wanted.length; start += 3) {
      var slice = wanted.slice(start, start + 3);
      var settled = await Promise.all(
        slice.map(async function (id) {
          try {
            return { id: id, record: await baselineFor(id) };
          } catch (error) {
            return { id: id, record: null };
          }
        })
      );
      settled.forEach(function (entry) {
        if (!entry.record) {
          return;
        }
        if (Number(entry.record.median) > 0) {
          medians[entry.id] = Number(entry.record.median);
        }
        // Search renderers rarely carry a subscriber count, so stamp the one
        // measured on the channel page onto every row for that channel.
        (items || []).forEach(function (item) {
          if (item && item.channel && item.channel.id === entry.id) {
            item.channel.subscribers = Number(entry.record.subscribers) || item.channel.subscribers || 0;
          }
        });
      });
    }
    return medians;
  }

  async function suggest(term) {
    var payload = await extract.fetchHtml(S.suggestUrl(term, language()), { language: pageLanguage() });
    return yt.parseSuggestions(payload);
  }

  async function searchItems(query) {
    var html = await extract.fetchHtml(S.searchUrl(query, 'all'), { language: pageLanguage() });
    var parsed = yt.parseSearchResults(html, {});
    return Array.isArray(parsed) ? parsed : parsed.items || [];
  }

  /* ------------------------------------------------------------------ *
   * Channel
   * ------------------------------------------------------------------ */

  async function connect(input) {
    var value = String(input || '').trim();
    if (!value) {
      say('home-status', 'Type a @handle, a channel name or a link first.', 'bad');
      return;
    }
    if (!invoke) {
      say('home-status', reason(new Error('the local bridge is missing')), 'bad');
      return;
    }
    var target = S.normalizeChannelQuery(value);
    if (!target) {
      say('home-status', 'That does not look like a channel reference.', 'bad');
      return;
    }
    if (target.kind === 'search') {
      say('home-status', 'Searching YouTube for “' + value + '”…', 'busy');
      try {
        var html = await extract.fetchHtml(S.channelSearchUrl(value), { language: pageLanguage() });
        var found = yt.parseChannelSearch(html, {});
        state.searchHits = Array.isArray(found) ? found : [];
        renderChannelHits();
        say(
          'home-status',
          state.searchHits.length === 0
            ? 'No channel matched that name. Try the @handle or a channel URL.'
            : 'Pick the channel to connect.',
          state.searchHits.length === 0 ? 'bad' : 'ok'
        );
      } catch (error) {
        say('home-status', reason(error), 'bad');
      }
      return;
    }
    await adoptChannel(target);
  }

  async function adoptChannel(target) {
    say('home-status', 'Reading the public channel page…', 'busy');
    try {
      var page = await channelPage(target.url);
      if (!page || (!page.title && (page.videos || []).length === 0)) {
        say('home-status', 'YouTube returned no channel data for that page.', 'bad');
        return null;
      }
      var videos = (page.videos || []).slice(0, 15);
      state.channel = {
        channelId: page.channelId || (target.kind === 'channelId' ? target.value : ''),
        title: page.title || '',
        handle: page.handle || '',
        subscribers: Number(page.subscribers) || 0,
        avatarUrl: page.avatarUrl || '',
        url: target.url,
        median: median(
          videos.map(function (video) {
            return Number(video.views) || 0;
          })
        ),
        sample: videos.length,
        videos: videos,
        connectedAt: Date.now()
      };
      state.uploads = videos;
      saveJSON(STORAGE.channel, state.channel);
      state.searchHits = [];
      renderChannelHits();
      renderHome();
      renderPicker();
      var niche = $('niche-input');
      if (niche && !niche.value) {
        var seeds = S.seedPhrases(videos, { limit: 1 });
        niche.value = seeds.length > 0 ? seeds[0].phrase : '';
      }
      say('home-status', 'Connected. These numbers were measured just now.', 'ok');
      measureRecentUploads();
      return page;
    } catch (error) {
      say('home-status', reason(error), 'bad');
      return null;
    }
  }

  function renderChannelHits() {
    var host = clear($('channel-hits'));
    if (!host) {
      return;
    }
    state.searchHits.forEach(function (hit) {
      var button = el('button', { class: 'hit', type: 'button' }, [
        hit.avatarUrl
          ? el('img', {
              class: 'hit__avatar',
              src: hit.avatarUrl,
              alt: '',
              loading: 'lazy',
              referrerpolicy: 'no-referrer'
            })
          : el('div', { class: 'hit__avatar', text: initials(hit.title) }),
        el('div', { class: 'hit__text' }, [
          el('span', { class: 'hit__name', text: hit.title || 'Unnamed channel' }),
          el('span', {
            class: 'hit__meta',
            text:
              (hit.handle || '') +
              (hit.subscribers ? ' · ' + S.compactCount(hit.subscribers) + ' subscribers' : '')
          })
        ]),
        svgUse('i-chevron')
      ]);
      button.addEventListener('click', function () {
        var target = hit.channelId
          ? { kind: 'channelId', value: hit.channelId, url: ORIGIN + '/channel/' + hit.channelId + '/videos' }
          : { kind: 'handle', value: hit.handle, url: ORIGIN + '/' + hit.handle + '/videos' };
        adoptChannel(target);
      });
      host.appendChild(button);
    });
  }

  /** Reads the newest uploads' watch pages: real tags, descriptions and SEO. */
  async function measureRecentUploads() {
    var uploads = (state.uploads || []).slice(0, RECENT_AUDIT_COUNT);
    if (uploads.length === 0) {
      return;
    }
    say('home-status', 'Measuring SEO on the ' + uploads.length + ' newest uploads…', 'busy');
    var done = 0;
    for (var start = 0; start < uploads.length; start += 2) {
      await Promise.all(
        uploads.slice(start, start + 2).map(async function (video) {
          try {
            var record = await extract.readWatchPage(ORIGIN + '/watch?v=' + video.videoId, {
              language: pageLanguage()
            });
            if (!record || !record.videoId) {
              return;
            }
            state.records[record.videoId] = record;
            var snapshot = snapshotFor(record, record.title || '');
            state.audits[record.videoId] = {
              total: snapshot.total,
              grade: snapshot.grade,
              at: Date.now()
            };
          } catch (error) {
            /* a single failing page must not stop the dashboard */
          }
          done += 1;
        })
      );
      saveJSON(STORAGE.audits, state.audits);
      renderHome();
      say('home-status', 'Measured ' + done + ' of ' + uploads.length + ' upload pages.', 'busy');
    }
    say(
      'home-status',
      'Channel measured: ' + uploads.length + ' uploads, ' + Object.keys(state.records).length + ' watch pages.',
      'ok'
    );
    renderHome();
  }

  /* ------------------------------------------------------------------ *
   * Home
   * ------------------------------------------------------------------ */

  function channelRows() {
    var channel = state.channel;
    if (!channel) {
      return [];
    }
    return (state.uploads || []).map(function (video) {
      return S.outlierRow(video, channel.median || 0, {
        channelName: channel.title,
        channelSubs: channel.subscribers
      });
    });
  }

  function homeStats() {
    var rows = channelRows();
    var recent = rows.filter(function (row) {
      return row.ageDays !== null && row.ageDays <= 30;
    });
    var scoped = recent.length > 0 ? recent : rows;
    var recentViews = scoped.reduce(function (sum, row) {
      return sum + row.views;
    }, 0);
    var avgVph = median(
      rows.map(function (row) {
        return row.vph;
      })
    );
    var top = rows
      .filter(function (row) {
        return row.multiplier !== null;
      })
      .sort(function (a, b) {
        return b.multiplier - a.multiplier;
      })[0];
    var audited = Object.keys(state.audits || {})
      .map(function (id) {
        return state.audits[id];
      })
      .filter(function (audit) {
        return audit && Number.isFinite(Number(audit.total));
      });
    var avgSeo =
      audited.length > 0
        ? audited.reduce(function (sum, audit) {
            return sum + Number(audit.total);
          }, 0) / audited.length
        : null;
    return {
      rows: rows,
      scoped: scoped,
      recentViews: recentViews,
      avgVph: avgVph,
      top: top || null,
      avgSeo: avgSeo,
      audited: audited.length
    };
  }

  function renderHome() {
    var channel = state.channel;
    var nameNode = $('home-name');
    var metaNode = $('home-meta');
    var avatar = $('home-avatar');
    var dashboard = $('home-dashboard');

    if (!channel) {
      if (nameNode) {
        nameNode.textContent = 'No channel connected';
      }
      if (metaNode) {
        metaNode.textContent = 'Paste a handle, a name or a channel URL';
      }
      if (dashboard) {
        dashboard.hidden = true;
      }
      return;
    }

    if (nameNode) {
      nameNode.textContent = channel.title || 'Connected channel';
    }
    if (metaNode) {
      var bits = [];
      if (channel.handle) {
        bits.push(channel.handle);
      }
      if (channel.subscribers) {
        bits.push(S.compactCount(channel.subscribers) + ' subscribers');
      }
      bits.push(channel.sample + ' uploads measured');
      metaNode.textContent = bits.join(' · ');
    }
    if (avatar) {
      if (channel.avatarUrl) {
        var image = el('img', {
          src: channel.avatarUrl,
          alt: '',
          referrerpolicy: 'no-referrer',
          style: 'width:100%;height:100%;border-radius:50%;object-fit:cover'
        });
        image.addEventListener('error', function () {
          clear(avatar).appendChild(el('span', { id: 'home-avatar-initial', text: initials(channel.title) }));
        });
        clear(avatar).appendChild(image);
      } else {
        clear(avatar).appendChild(el('span', { id: 'home-avatar-initial', text: initials(channel.title) }));
      }
    }

    if (!dashboard) {
      return;
    }
    dashboard.hidden = false;

    var stats = homeStats();
    var kpis = clear($('home-kpis'));
    if (kpis) {
      kpis.appendChild(
        kpiCard(
          'Recent views',
          S.compactCount(stats.recentViews),
          stats.scoped.length + ' uploads' + (stats.scoped === stats.rows ? ' · all time' : ' · last 30d')
        )
      );
      kpis.appendChild(
        kpiCard('Avg VPH', S.compactCount(stats.avgVph), 'median across ' + stats.rows.length + ' uploads')
      );
      kpis.appendChild(
        kpiCard(
          'Top outlier',
          stats.top && stats.top.multiplier !== null ? stats.top.multiplier + 'x' : 'No Data',
          stats.top ? String(stats.top.title).slice(0, 42) : 'needs a channel median'
        )
      );
      kpis.appendChild(
        kpiCard(
          'Avg SEO',
          stats.avgSeo === null ? '—' : Math.round(stats.avgSeo) + '/100',
          stats.audited > 0 ? stats.audited + ' audited' : 'measuring…'
        )
      );
    }

    var note = $('home-uploads-note');
    if (note) {
      note.textContent = state.uploads.length + ' measured';
    }

    var list = clear($('home-uploads'));
    if (!list) {
      return;
    }
    if (state.uploads.length === 0) {
      list.appendChild(el('div', { class: 'empty', text: 'No public uploads on this channel page.' }));
      return;
    }
    stats.rows.forEach(function (row) {
      var button = el('button', { class: 'row-card', type: 'button' }, [
        thumbFor(row),
        el('div', { class: 'row-card__body' }, [
          el('span', { class: 'row-card__title', text: row.title || 'Untitled' }),
          el('span', {
            class: 'row__meta',
            text:
              S.compactCount(row.views) +
              ' views · ' +
              S.compactCount(row.vph) +
              ' vph · ' +
              S.relativeAge(row.ageDays)
          })
        ]),
        svgUse('i-chevron')
      ]);
      button.addEventListener('click', function () {
        openOptimize(row.videoId);
      });
      list.appendChild(button);
    });
  }

  function kpiCard(label, value, note) {
    return el('div', { class: 'kpi' }, [
      el('span', { class: 'kpi__label', text: label }),
      el('strong', { class: 'kpi__value', text: value }),
      el('span', { class: 'kpi__note', text: note })
    ]);
  }

  function thumbFor(row) {
    var holder = el('div', { class: 'thumb' + (row.type === 'shorts' ? ' thumb--short' : '') });
    if (!/^https:\/\//.test(String(row.thumbnailUrl || ''))) {
      holder.appendChild(el('div', { class: 'thumb__fallback', text: '—' }));
      return holder;
    }
    var image = el('img', {
      src: row.thumbnailUrl,
      alt: '',
      loading: 'lazy',
      referrerpolicy: 'no-referrer'
    });
    image.addEventListener('error', function () {
      image.remove();
      holder.appendChild(el('div', { class: 'thumb__fallback', text: '—' }));
    });
    holder.appendChild(image);
    return holder;
  }

  /* ------------------------------------------------------------------ *
   * Outliers
   * ------------------------------------------------------------------ */

  function renderFilters() {
    var host = clear($('outlier-filters'));
    if (!host) {
      return;
    }
    S.FILTER_TYPES.forEach(function (entry) {
      var button = el('button', {
        class: 'seg__btn' + (state.filters.type === entry.key ? ' is-active' : ''),
        type: 'button',
        role: 'tab',
        'aria-selected': state.filters.type === entry.key ? 'true' : 'false',
        text: entry.label
      });
      button.addEventListener('click', function () {
        state.filters.type = entry.key;
        renderFilters();
        renderOutliers();
      });
      host.appendChild(button);
    });
  }

  function renderOutliers() {
    var host = clear($('outlier-list'));
    var summaryNode = $('outliers-summary');
    if (!host) {
      return;
    }
    var rows = S.applyFilters(state.outliers.rows, state.filters);
    var summary = state.outliers.summary;
    if (summaryNode) {
      summaryNode.textContent = summary
        ? summary.count +
          ' results · ' +
          summary.outliers +
          ' outliers · median ' +
          (summary.medianMultiplier || 0) +
          'x'
        : 'Search a niche to score live results against each channel median.';
    }
    if (rows.length === 0) {
      host.appendChild(
        el('div', {
          class: 'empty',
          text: state.outliers.rows.length === 0 ? 'No scan yet.' : 'No result matches this filter.'
        })
      );
      return;
    }
    rows.forEach(function (row) {
      var topLine = el('div', { class: 'row row--between' }, [
        el('span', {
          class: 'row__meta',
          text:
            (row.channelName || 'unknown channel') +
            (row.channelSubs ? ' · ' + S.compactCount(row.channelSubs) : '') +
            ' · ' +
            S.compactCount(row.views) +
            ' views'
        }),
        row.multiplier === null
          ? el('span', { class: 'badge badge--muted', text: 'No baseline' })
          : el('span', { class: 'badge', text: row.multiplier + 'x' })
      ]);
      var button = el('button', { class: 'row-card', type: 'button' }, [
        thumbFor(row),
        el('div', { class: 'row-card__body' }, [
          el('span', { class: 'row-card__title', text: row.title || 'Untitled' }),
          topLine,
          el('span', {
            class: 'row__meta',
            text:
              S.compactCount(row.vph) +
              ' vph · ' +
              S.relativeAge(row.ageDays) +
              (row.type === 'shorts' ? ' · Short' : '') +
              (row.keyword ? ' · ' + row.keyword : '')
          })
        ])
      ]);
      button.addEventListener('click', function () {
        openOptimize(row.videoId);
      });
      host.appendChild(button);
    });
  }

  async function scanNiche() {
    var input = $('niche-input');
    var query = String((input && input.value) || '').trim();
    if (!query) {
      say('outlier-status', 'Type a niche or keyword first.', 'bad');
      return;
    }
    if (!invoke) {
      say('outlier-status', reason(new Error('the local bridge is missing')), 'bad');
      return;
    }
    var button = $('btn-scan');
    if (button) {
      button.disabled = true;
    }
    say('outlier-status', 'Searching “' + query + '” on YouTube…', 'busy');
    try {
      var items = await searchItems(query);
      say('outlier-status', 'Measuring channel medians for ' + items.length + ' results…', 'busy');
      var medians = await attachBaselines(items, MAX_BASELINES);
      var rows = S.buildOutlierRows(items, medians, { keyword: query });
      state.outliers = { keyword: query, rows: rows, summary: S.summarize(rows) };
      renderOutliers();
      say(
        'outlier-status',
        'Scored ' + rows.length + ' results against ' + Object.keys(medians).length + ' channel baselines.',
        'ok'
      );
    } catch (error) {
      say('outlier-status', reason(error), 'bad');
    } finally {
      if (button) {
        button.disabled = false;
      }
    }
  }

  /* ------------------------------------------------------------------ *
   * Ideas
   * ------------------------------------------------------------------ */

  function ideaVisible(card) {
    return !state.ideas.dismissed[card.id];
  }

  function activeDeck() {
    return state.ideas.deck.filter(ideaVisible);
  }

  function renderIdeas() {
    var deck = activeDeck();
    var deckNode = $('ideas-deck');
    var emptyNode = $('ideas-empty');
    var card = $('idea-card');
    if (!deckNode || !card) {
      return;
    }

    if (deck.length === 0) {
      deckNode.hidden = true;
      if (emptyNode) {
        emptyNode.hidden = false;
      }
      return;
    }

    if (state.ideas.index >= deck.length) {
      state.ideas.index = 0;
    }
    var idea = deck[state.ideas.index];
    deckNode.hidden = false;
    if (emptyNode) {
      emptyNode.hidden = true;
    }

    var counter = $('idea-counter');
    if (counter) {
      counter.textContent = state.ideas.index + 1 + ' of ' + deck.length;
    }
    var source = $('ideas-source');
    if (source) {
      source.textContent =
        idea.resultCount + ' live results · ' + idea.measuredChannels + ' channels measured';
    }

    clear(card);
    card.appendChild(el('h2', { class: 'idea-card__topic', text: idea.title }));

    var predictionClass =
      idea.prediction === 'High'
        ? 'dot dot--positive'
        : idea.prediction === 'Medium'
          ? 'dot dot--warning'
          : 'dot';
    card.appendChild(
      el('div', { class: 'row' }, [
        el('span', { class: 'prediction' }, [
          el('span', { class: predictionClass }),
          el('span', { text: idea.prediction + ' chance' })
        ]),
        el('span', {
          class: 'badge' + (idea.competition === null ? ' badge--muted' : ''),
          text: idea.competition === null ? 'No Data' : 'Competition ' + idea.competition
        })
      ])
    );

    card.appendChild(el('p', { class: 'idea-card__reason', text: idea.reason }));

    card.appendChild(
      el('div', { class: 'idea-card__numbers' }, [
        el('span', {}, [el('strong', { text: S.compactCount(idea.medianViews) }), ' median views']),
        el('span', {}, [el('strong', { text: S.compactCount(idea.velocity) }), ' vph']),
        el('span', {}, [
          el('strong', { text: String(idea.outliers) }),
          idea.outliers === 1 ? ' outlier' : ' outliers'
        ])
      ])
    );

    var saveButton = $('btn-idea-save');
    if (saveButton) {
      saveButton.textContent = state.ideas.saved[idea.id] ? 'Saved' : 'Save';
    }
    var prev = $('btn-idea-prev');
    var next = $('btn-idea-next');
    if (prev) {
      prev.disabled = deck.length < 2;
    }
    if (next) {
      next.disabled = deck.length < 2;
    }
  }

  function stepIdea(delta) {
    var deck = activeDeck();
    if (deck.length === 0) {
      return;
    }
    state.ideas.index = (state.ideas.index + delta + deck.length) % deck.length;
    renderIdeas();
  }

  /**
   * The real pipeline: mine seeds from the channel's own uploads, expand each
   * seed with live autocomplete, then score the real search results.
   */
  async function buildIdeaDeck() {
    if (!invoke) {
      say('ideas-status', reason(new Error('the local bridge is missing')), 'bad');
      return;
    }
    var videos = Object.keys(state.records).length > 0
      ? Object.keys(state.records).map(function (id) {
          return state.records[id];
        })
      : state.uploads;
    if (!videos || videos.length === 0) {
      say('ideas-status', 'Connect a channel first — ideas are mined from its uploads.', 'bad');
      return;
    }

    var button = $('btn-ideas-build');
    if (button) {
      button.disabled = true;
    }
    state.ideas.deck = [];
    state.ideas.index = 0;

    try {
      var seeds = S.seedPhrases(videos, { limit: MAX_SEEDS });
      if (seeds.length === 0) {
        say('ideas-status', 'Those uploads have no usable title or tag words to mine.', 'bad');
        return;
      }
      var queries = [];
      for (var i = 0; i < seeds.length; i += 1) {
        var seed = seeds[i].phrase;
        say(
          'ideas-status',
          'Mining “' + seed + '” — ' + (i + 1) + ' of ' + seeds.length + ' seeds…',
          'busy'
        );
        var expanded = [];
        try {
          expanded = (await suggest(seed)).slice(0, MAX_QUERIES_PER_SEED);
        } catch (error) {
          expanded = [];
        }
        [seed].concat(expanded).forEach(function (query) {
          var clean = String(query || '').trim();
          if (clean.length >= 4 && queries.indexOf(clean) === -1) {
            queries.push(clean);
          }
        });
      }

      var analyses = [];
      for (var q = 0; q < queries.length && analyses.length < MAX_ANALYSES; q += 1) {
        var query = queries[q];
        say(
          'ideas-status',
          'Scoring “' + query + '” — ' + (q + 1) + ' of ' + queries.length + ' live searches…',
          'busy'
        );
        var items;
        try {
          items = await searchItems(query);
        } catch (error) {
          continue;
        }
        var medians = await attachBaselines(items, 3);
        analyses.push(S.analyzeResults(items, medians, { query: query }));
      }

      var cards = S.buildIdeas(analyses, { limit: IDEA_LIMIT });
      state.ideas.deck = cards;
      state.ideas.index = 0;
      renderIdeas();
      say(
        'ideas-status',
        cards.length > 0
          ? cards.length + ' measured ideas from ' + analyses.length + ' live searches.'
          : 'No usable idea came back from those searches — try another niche.',
        cards.length > 0 ? 'ok' : 'bad'
      );
    } catch (error) {
      say('ideas-status', reason(error), 'bad');
    } finally {
      if (button) {
        button.disabled = false;
      }
    }
  }

  function currentIdea() {
    var deck = activeDeck();
    return deck[state.ideas.index] || null;
  }

  function dismissIdea() {
    var idea = currentIdea();
    if (!idea) {
      return;
    }
    state.ideas.dismissed[idea.id] = { at: Date.now() };
    saveJSON(STORAGE.dismissed, state.ideas.dismissed);
    renderIdeas();
  }

  function saveIdea() {
    var idea = currentIdea();
    if (!idea) {
      return;
    }
    state.ideas.saved[idea.id] = idea;
    saveJSON(STORAGE.saved, state.ideas.saved);
    renderIdeas();
    say('ideas-status', 'Saved “' + idea.topic + '” on this device.', 'ok');
  }

  function openIdeaInCoach() {
    var idea = currentIdea();
    if (!idea) {
      return;
    }
    var prompt =
      'Write a title and a 30-second Shorts script for the topic “' +
      idea.topic +
      '”. It measured ' +
      (idea.competition === null ? 'no competition score' : 'competition ' + idea.competition + '/100') +
      ', ' +
      idea.outliers +
      ' outliers across ' +
      idea.resultCount +
      ' live results, median ' +
      S.compactCount(idea.medianViews) +
      ' views and median ' +
      S.compactCount(idea.velocity) +
      ' views/hour. Keep it consistent with my channel data.';
    setSection('coach');
    var input = $('coach-input');
    if (input) {
      input.value = prompt;
      input.focus();
    }
  }

  /* ------------------------------------------------------------------ *
   * Coach
   * ------------------------------------------------------------------ */

  var QUICK_PROMPTS = [
    {
      label: 'Audit my channel',
      prompt:
        'Audit my channel using the measurements you have. Name the three fixes with the biggest expected impact and cite the numbers for each.'
    },
    {
      label: 'Write 5 viral titles',
      prompt:
        'Write 5 titles for my next upload. Base them on my measured recent titles, tags and live outlier results; avoid generic phrasing.'
    },
    {
      label: '30s Shorts script',
      prompt:
        'Write a 30-second Shorts script — hook, three beats, payoff — for the candidate with the lowest measured competition.'
    },
    {
      label: 'Analyze a video URL',
      prompt:
        'Analyze the video I have open in Optimize: use its real views, views/hour, SEO parts, thumbnail parts and transcript when present.'
    }
  ];

  function renderCoachChips() {
    var host = clear($('coach-chips'));
    if (!host) {
      return;
    }
    QUICK_PROMPTS.forEach(function (entry) {
      var button = el('button', { class: 'chip', type: 'button', text: entry.label });
      button.addEventListener('click', function () {
        sendCoach(entry.prompt);
      });
      host.appendChild(button);
    });
  }

  function renderCoachNote() {
    var note = $('coach-provider-note');
    if (!note) {
      return;
    }
    var provider = (state.settings.ai && state.settings.ai.provider) || 'off';
    if (provider === 'off') {
      note.textContent = 'No model configured — answers use measured facts only. Add a free key in Settings.';
    } else if (provider === 'local') {
      note.textContent = 'On-device model at ' + (state.settings.ai.endpoint || '127.0.0.1') + ' — nothing leaves this machine.';
    } else {
      note.textContent = 'Streaming from ' + provider + ' with your own key — sent straight to the provider.';
    }
  }

  /** Minimal markdown → DOM. Text only: no innerHTML, no HTML passthrough. */
  function renderMarkdown(host, text) {
    var lines = String(text || '').split('\n');
    var list = null;
    var listTag = '';
    var paragraph = [];
    var code = null;
    var codeLines = [];

    function flushParagraph() {
      if (paragraph.length === 0) {
        return;
      }
      var p = el('p');
      appendInline(p, paragraph.join(' '));
      host.appendChild(p);
      paragraph = [];
    }

    function flushList() {
      if (list) {
        host.appendChild(list);
        list = null;
        listTag = '';
      }
    }

    function appendInline(node, raw) {
      var pattern = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*)/g;
      var last = 0;
      var match;
      while ((match = pattern.exec(raw)) !== null) {
        if (match.index > last) {
          node.appendChild(doc.createTextNode(raw.slice(last, match.index)));
        }
        var token = match[0];
        if (token.indexOf('**') === 0) {
          node.appendChild(el('strong', { text: token.slice(2, -2) }));
        } else if (token.charAt(0) === '`') {
          node.appendChild(el('code', { text: token.slice(1, -1) }));
        } else {
          node.appendChild(el('em', { text: token.slice(1, -1) }));
        }
        last = match.index + token.length;
      }
      if (last < raw.length) {
        node.appendChild(doc.createTextNode(raw.slice(last)));
      }
    }

    lines.forEach(function (line) {
      if (/^```/.test(line.trim())) {
        if (code === null) {
          flushParagraph();
          flushList();
          code = el('pre');
          codeLines = [];
        } else {
          var pre = code;
          pre.appendChild(el('code', { text: codeLines.join('\n') }));
          host.appendChild(pre);
          code = null;
          codeLines = [];
        }
        return;
      }
      if (code !== null) {
        codeLines.push(line);
        return;
      }
      var trimmed = line.trim();
      if (!trimmed) {
        flushParagraph();
        flushList();
        return;
      }
      var heading = trimmed.match(/^#{1,4}\s+(.*)$/);
      if (heading) {
        flushParagraph();
        flushList();
        host.appendChild(el('h3', { text: heading[1].replace(/[*`]/g, '') }));
        return;
      }
      var bullet = trimmed.match(/^[-*]\s+(.*)$/);
      if (bullet) {
        flushParagraph();
        if (!list || listTag !== 'ul') {
          flushList();
          list = el('ul');
          listTag = 'ul';
        }
        var li = el('li');
        appendInline(li, bullet[1]);
        list.appendChild(li);
        return;
      }
      var ordered = trimmed.match(/^(\d+)[.)]\s+(.*)$/);
      if (ordered) {
        flushParagraph();
        if (!list || listTag !== 'ol') {
          flushList();
          list = el('ol');
          listTag = 'ol';
        }
        var oli = el('li');
        appendInline(oli, ordered[2]);
        list.appendChild(oli);
        return;
      }
      flushList();
      paragraph.push(trimmed);
    });

    flushParagraph();
    flushList();
    if (code !== null) {
      code.appendChild(el('code', { text: codeLines.join('\n') }));
      host.appendChild(code);
    }
  }

  function activeVideoRecord() {
    return state.optimize.record;
  }

  function coachContext() {
    var channel = state.channel || {};
    var uploads = state.uploads || [];
    var records = Object.keys(state.records).map(function (id) {
      return state.records[id];
    });
    var tags = [];
    Object.keys(state.records).forEach(function (id) {
      (state.records[id].tags || []).forEach(function (tag) {
        if (tags.indexOf(tag) === -1 && tags.length < 20) {
          tags.push(tag);
        }
      });
    });
    var video = activeVideoRecord();
    var videoFacts = null;
    if (video) {
      var row = S.outlierRow(video, (state.channel && state.channel.median) || 0, {
        channelName: channel.title,
        channelSubs: channel.subscribers
      });
      videoFacts = {
        videoId: video.videoId,
        title: video.title,
        views: row.views,
        vph: Math.round(row.vph),
        multiplier: row.multiplier,
        likes: Number(video.likes) || 0,
        comments: Number(video.comments) || 0,
        ageDays: row.ageDays,
        tags: (video.tags || []).slice(0, 20)
      };
    }
    var audit = state.optimize.snapshot;
    var context = {
      channel: {
        title: channel.title,
        handle: channel.handle,
        subscribers: channel.subscribers,
        sample: channel.sample
      },
      channelMedianViews: channel.median,
      recentTitles: uploads
        .slice(0, 10)
        .map(function (item) {
          return item.title;
        }),
      recentTags: tags,
      video: videoFacts || undefined,
      audit: audit
        ? {
            total: Math.round(audit.total),
            grade: audit.grade,
            tips: audit.tips.map(function (tip) {
              return { id: tip.id, pointsAvailable: Math.round(tip.pointsAvailable), message: tip.message };
            })
          }
        : undefined,
      thumbnail: state.optimize.thumbAudit
        ? {
            total: Math.round(state.optimize.thumbAudit.total),
            grade: state.optimize.thumbAudit.grade,
            tips: state.optimize.thumbAudit.tips.map(function (tip) {
              return { id: tip.id, pointsAvailable: Math.round(tip.pointsAvailable), message: tip.message };
            })
          }
        : undefined,
      outliers: (state.outliers.rows || []).slice(0, 5).map(function (row) {
        return {
          title: row.title,
          channel: row.channelName,
          views: row.views,
          vph: Math.round(row.vph),
          multiplier: row.multiplier,
          keyword: row.keyword
        };
      }),
      ideas: (state.ideas.deck || []).slice(0, 5).map(function (idea) {
        return {
          topic: idea.topic,
          competition: idea.competition,
          velocity: idea.velocity,
          prediction: idea.prediction,
          outliers: idea.outliers,
          reason: idea.reason
        };
      }),
      transcriptExcerpt: state.optimize.transcript
        ? S.transcriptPreview(S.transcriptText(state.optimize.transcript.segments, { stamps: false }), 1500)
        : '',
      records: records.length
    };
    delete context.records;
    return context;
  }

  function coachBubble(role, content) {
    var bubble = el('div', { class: 'bubble bubble--' + role });
    if (role === 'assistant') {
      renderMarkdown(bubble, content);
    } else if (role === 'system') {
      bubble.textContent = content;
    } else {
      bubble.textContent = content;
    }
    return bubble;
  }

  function appendCoach(role, content) {
    var log = $('coach-log');
    if (!log) {
      return;
    }
    log.appendChild(coachBubble(role, content));
    log.scrollTop = log.scrollHeight;
  }

  function renderCoachLog() {
    var log = clear($('coach-log'));
    if (!log) {
      return;
    }
    if (state.coach.messages.length === 0) {
      log.appendChild(
        coachBubble(
          'system',
          'VidCraft Coach. Every answer is grounded in the numbers this app measured — the channel median, real view counts, views per hour, SEO parts and live search results.'
        )
      );
      return;
    }
    state.coach.messages.forEach(function (message) {
      log.appendChild(coachBubble(message.role, message.content));
    });
    if (state.coach.busy) {
      log.appendChild(el('div', { class: 'typing', text: 'thinking…' }));
    }
    log.scrollTop = log.scrollHeight;
  }

  function aiConfigured() {
    var config = state.settings.ai || {};
    if (!config.provider || config.provider === 'off') {
      return false;
    }
    if (config.provider === 'local') {
      return Boolean(config.endpoint);
    }
    return Boolean(config.key);
  }

  async function askModel(question, history) {
    var config = state.settings.ai || {};
    var messages = S.coachMessages({ question: question, context: coachContext(), history: history });
    var reply = await bridge.ai({
      provider: config.provider,
      model: config.model || null,
      apiKey: config.key || null,
      endpoint: config.endpoint || null,
      messages: messages,
      temperature: 0.6,
      maxTokens: 1200,
      stream: true
    });
    return reply && reply.text ? String(reply.text) : '';
  }

  /**
   * Subscribes to the `vc_ai_delta` event Rust emits while a streamed answer
   * arrives. Returns the unlisten function (a no-op when the shell has no event
   * API, e.g. in the test harness without the event stub).
   */
  async function subscribeAiDeltas(handler) {
    var eventApi = tauri && tauri.event;
    if (!eventApi || typeof eventApi.listen !== 'function') {
      return function () {};
    }
    try {
      var unlisten = await eventApi.listen('vc_ai_delta', function (event) {
        var payload = event && event.payload;
        if (payload && typeof payload.text === 'string' && payload.text) {
          handler(payload.text);
        }
      });
      return function () {
        if (typeof unlisten === 'function') {
          try {
            unlisten();
          } catch (error) {
            /* the window may already be gone */
          }
        }
      };
    } catch (error) {
      return function () {};
    }
  }

  /** Opens the bubble the streamed tokens are painted into. */
  function openStreamingBubble() {
    var log = $('coach-log');
    if (!log) {
      return null;
    }
    var node = el('div', { class: 'bubble bubble--assistant' });
    node.appendChild(el('span', { class: 'typing', text: 'thinking…' }));
    log.appendChild(node);
    log.scrollTop = log.scrollHeight;
    return node;
  }

  /** Cheap text while tokens arrive; markdown once the answer is complete. */
  function paintStreamingBubble(node, text) {
    if (!node) {
      return;
    }
    node.textContent = text;
    var log = $('coach-log');
    if (log) {
      log.scrollTop = log.scrollHeight;
    }
  }

  /** Facts-only answer used when no model is configured. Never prose. */
  function factsAnswer(question) {
    var facts = S.offlineFacts(coachContext());
    var head = 'Model off — here is what the app measured for: “' + question + '”.';
    if (facts.length === 0) {
      return (
        head +
        '\n\nNo measurements are loaded yet. Connect a channel on Home, scan a niche on Outliers, or open a video in Optimize, then ask again. Enable a model in Settings for written strategy.'
      );
    }
    return (
      head +
      '\n\n' +
      facts
        .map(function (fact) {
          return '- ' + fact;
        })
        .join('\n') +
      '\n\nSet a model in Settings (on-device server or a free key) to turn these measurements into titles, hooks and scripts.'
    );
  }

  async function sendCoach(prompt) {
    var input = $('coach-input');
    var question = String(prompt || (input && input.value) || '').trim();
    if (!question) {
      return;
    }
    if (input && !prompt) {
      input.value = '';
    }
    if (!invoke) {
      say('coach-status', reason(new Error('the local bridge is missing')), 'bad');
      return;
    }
    if (state.coach.busy) {
      return;
    }

    var history = state.coach.messages
      .filter(function (message) {
        return message.role !== 'system';
      })
      .slice(-8)
      .map(function (message) {
        return { role: message.role, content: message.content };
      });

    var configured = aiConfigured();
    state.coach.messages.push({ role: 'user', content: question });
    state.coach.busy = true;
    renderCoachLog();
    say('coach-status', configured ? 'Waiting for the model…' : 'Reading measurements…', 'busy');

    var bubble = null;
    var streamed = '';
    var stopListening = function () {};
    if (configured) {
      bubble = openStreamingBubble();
      stopListening = await subscribeAiDeltas(function (text) {
        streamed += text;
        paintStreamingBubble(bubble, streamed);
        say('coach-status', 'Streaming from ' + (state.settings.ai.provider || 'the model') + '…', 'busy');
      });
    }

    try {
      var answer;
      if (configured) {
        answer = await askModel(question, history);
        if (!answer && streamed) {
          answer = streamed;
        }
      } else {
        answer = factsAnswer(question);
      }
      state.coach.messages.push({ role: 'assistant', content: answer });
      say('coach-status', configured ? 'Answered by your model.' : 'Measurement-only answer.', 'ok');
    } catch (error) {
      var message = reason(error);
      state.coach.messages.push({
        role: 'system',
        content: 'Model call failed: ' + message + ' The measurements are still available below.'
      });
      state.coach.messages.push({ role: 'assistant', content: factsAnswer(question) });
      say('coach-status', message, 'bad');
    } finally {
      stopListening();
      state.coach.busy = false;
      renderCoachLog();
    }
  }

  /* ------------------------------------------------------------------ *
   * Optimize
   * ------------------------------------------------------------------ */

  /**
   * Scores either the published listing or the draft the user is editing.
   * `draft` is optional: measuring the channel's uploads scores what YouTube
   * currently shows, while the Optimize screen scores the live edits.
   */
  function snapshotFor(record, keyword, draft) {
    var listing = draft || {
      title: record.title || '',
      description: record.description || '',
      tags: S.tagsToText(record.tags || [])
    };
    return S.seoSnapshot({
      keyword: keyword || '',
      title: listing.title || '',
      description: listing.description || '',
      tags: listing.tags || '',
      thumbnailScore: Number(state.optimize.thumbScore) || 0,
      likes: Number(record.likes) || 0,
      comments: Number(record.comments) || 0,
      views: Number(record.views) || 0,
      durationSeconds: Number(record.durationSeconds) || 0,
      isShort: Boolean(record.isShort)
    });
  }

  function renderPicker() {
    var picker = clear($('optimize-picker'));
    if (!picker) {
      return;
    }
    var videos = state.uploads || [];
    picker.appendChild(
      el('option', {
        value: '',
        text:
          videos.length > 0
            ? 'Pick one of your ' + videos.length + ' recent uploads'
            : 'Connect a channel to list uploads'
      })
    );
    videos.forEach(function (video) {
      picker.appendChild(
        el('option', { value: video.videoId, text: String(video.title || video.videoId).slice(0, 70) })
      );
    });
    if (state.optimize.record && state.optimize.record.videoId) {
      picker.value = state.optimize.record.videoId;
    }
  }

  async function openOptimize(videoRef) {
    var ref = S.videoInput(videoRef);
    if (!ref) {
      say('optimize-status', 'That is not a YouTube video reference.', 'bad');
      return;
    }
    setSection('optimize');
    say('optimize-status', 'Reading the public watch page…', 'busy');
    try {
      var record = await extract.readWatchPage(ref.url, { language: pageLanguage() });
      if (!record || !record.videoId) {
        say('optimize-status', 'Nothing to optimize on that page.', 'bad');
        return;
      }
      state.optimize.record = record;
      state.records[record.videoId] = record;
      state.optimize.thumbScore = 0;
      state.optimize.thumbAudit = null;
      state.optimize.transcript = null;
      state.optimize.draft = {
        title: record.title || '',
        description: record.description || '',
        tags: S.tagsToText(record.tags || [])
      };
      var saved = state.optimize.drafts[record.videoId];
      if (saved) {
        state.optimize.draft = {
          title: saved.title || state.optimize.draft.title,
          description: saved.description || state.optimize.draft.description,
          tags: saved.tags || state.optimize.draft.tags
        };
      }
      applyDraft();
      renderOptimize();
      var pickerNode = $('optimize-picker');
      if (pickerNode) {
        pickerNode.value = record.videoId;
      }
      loadKeywordChips();
      say('optimize-status', 'Loaded. Edit anything — the ring moves with you.', 'ok');
    } catch (error) {
      say('optimize-status', reason(error), 'bad');
    }
  }

  function applyDraft() {
    var draft = state.optimize.draft;
    var title = $('opt-title');
    var description = $('opt-description');
    var tags = $('opt-tags');
    if (title) {
      title.value = draft.title || '';
    }
    if (description) {
      description.value = draft.description || '';
    }
    if (tags) {
      tags.value = draft.tags || '';
    }
  }

  function renderOptimize() {
    var panel = $('optimize-panel');
    var record = state.optimize.record;
    if (!panel) {
      return;
    }
    panel.hidden = !record;
    if (!record) {
      return;
    }
    renderScore();
    renderTagChips();
    renderFeedPreview();
    renderTranscript();
  }

  function renderScore() {
    var record = state.optimize.record;
    if (!record) {
      return;
    }
    var snapshot = snapshotFor(record, state.outliers.keyword || '', state.optimize.draft);
    state.optimize.snapshot = snapshot;

    var ring = $('opt-ring');
    if (ring) {
      ring.innerHTML = charts.donutGauge(snapshot.total, {
        size: 88,
        stroke: 8,
        color: snapshot.color,
        grade: snapshot.grade,
        label: 'SEO score ' + Math.round(snapshot.total) + ' of 100, grade ' + snapshot.grade
      });
    }
    var label = $('opt-score-label');
    if (label) {
      label.textContent = 'SEO ' + Math.round(snapshot.total) + '/100 · ' + snapshot.grade;
    }
    var fix = $('opt-top-fix');
    if (fix) {
      fix.textContent = snapshot.topFix
        ? snapshot.topFix.message + ' (+' + Math.round(snapshot.topFix.pointsAvailable) + ' pts)'
        : 'This listing is complete — nothing measurable is missing.';
    }

    var titleCount = $('opt-title-count');
    if (titleCount) {
      titleCount.textContent = state.optimize.draft.title.length + '/100';
    }
    var tagCount = $('opt-tag-count');
    if (tagCount) {
      var tags = S.parseTagInput(state.optimize.draft.tags);
      tagCount.textContent = tags.length + (tags.length === 1 ? ' tag' : ' tags');
    }

    var parts = clear($('opt-parts'));
    if (parts) {
      snapshot.parts.forEach(function (part) {
        var ratio = part.possible > 0 ? part.earned / part.possible : 0;
        var dotClass = ratio >= 0.8 ? 'dot dot--positive' : ratio >= 0.5 ? 'dot dot--warning' : 'dot dot--danger';
        parts.appendChild(
          el('div', { class: 'part' }, [
            el('div', { class: 'part__top' }, [
              el('span', { class: 'row', style: 'gap:6px' }, [
                el('span', { class: dotClass }),
                el('span', { text: part.label })
              ]),
              el('span', { text: Math.round(part.earned) + '/' + part.possible })
            ]),
            el('div', { class: 'part__track' }, [
              el('div', {
                class: 'part__fill',
                style: 'width:' + Math.round(ratio * 100) + '%'
              })
            ])
          ])
        );
      });
    }
  }

  function renderTagChips() {
    var host = clear($('keyword-chips'));
    if (!host) {
      return;
    }
    var tags = S.parseTagInput(state.optimize.draft.tags);
    if (tags.length === 0) {
      host.appendChild(el('span', { class: 'muted', text: 'No tags yet.' }));
      return;
    }
    tags.forEach(function (tag) {
      var button = el('button', { class: 'chip', type: 'button', text: tag + ' ×' });
      button.setAttribute('aria-label', 'Remove tag ' + tag);
      button.addEventListener('click', function () {
        var next = S.parseTagInput(state.optimize.draft.tags).filter(function (item) {
          return item !== tag;
        });
        state.optimize.draft.tags = S.tagsToText(next);
        var input = $('opt-tags');
        if (input) {
          input.value = state.optimize.draft.tags;
        }
        renderScore();
        renderTagChips();
      });
      host.appendChild(button);
    });
  }

  async function loadKeywordChips() {
    if (!invoke) {
      return;
    }
    var record = state.optimize.record;
    var keyword = (state.outliers.keyword || (record && record.title) || '').trim();
    if (!keyword) {
      return;
    }
    var host = $('keyword-chips');
    if (host) {
      host.appendChild(el('span', { class: 'muted', text: 'Loading live suggestions…' }));
    }
    try {
      var suggestions = await suggest(keyword);
      var chips = S.keywordSuggestions({
        keyword: keyword,
        suggestions: suggestions,
        existing: state.optimize.draft.tags,
        limit: 10
      });
      var target = clear($('keyword-chips'));
      if (!target) {
        return;
      }
      renderTagChips();
      if (chips.length === 0) {
        return;
      }
      target.appendChild(el('span', { class: 'muted', text: 'Live autocomplete:' }));
      chips.forEach(function (value) {
        var button = el('button', { class: 'chip chip--add', type: 'button', text: '+ ' + value });
        button.addEventListener('click', function () {
          var tags = S.parseTagInput(state.optimize.draft.tags);
          if (tags.indexOf(value) !== -1 || tags.length >= 500) {
            return;
          }
          tags.push(value);
          state.optimize.draft.tags = S.tagsToText(tags);
          var input = $('opt-tags');
          if (input) {
            input.value = state.optimize.draft.tags;
          }
          renderScore();
          loadKeywordChips();
        });
        target.appendChild(button);
      });
    } catch (error) {
      var fallback = clear($('keyword-chips'));
      if (fallback) {
        renderTagChips();
      }
    }
  }

  function renderFeedPreview() {
    var stage = $('feed-preview');
    if (!stage) {
      return;
    }
    var record = state.optimize.record;
    var draft = state.optimize.draft;
    if (!record) {
      clear(stage);
      return;
    }
    var thumb =
      record.thumbnailUrl ||
      (record.videoId ? 'https://i.ytimg.com/vi/' + record.videoId + '/hqdefault.jpg' : '');
    stage.innerHTML = S.feedCardHtml({
      title: draft.title || 'Your title appears here',
      channelName: (state.channel && state.channel.title) || (record.channel && record.channel.name) || 'Your channel',
      viewsText: S.compactCount(record.views) + ' views',
      ageText: S.relativeAge(record.daysSincePublish),
      durationText: record.durationSeconds ? charts.formatDuration(record.durationSeconds) : '—',
      thumbnailUrl: thumb,
      avatarUrl: (state.channel && state.channel.avatarUrl) || '',
      mode: state.optimize.preview.mode,
      theme: state.optimize.preview.theme
    });
    renderOverlay();
  }

  function renderOverlay() {
    var stage = $('feed-preview');
    if (!stage) {
      return;
    }
    var thumb = stage.querySelector('.yt-card__thumb');
    if (!thumb) {
      return;
    }
    var existing = thumb.querySelector('.thumb-overlay');
    if (existing) {
      existing.remove();
    }
    var textNode = $('thumb-text');
    var colorNode = $('thumb-color');
    var text = String((textNode && textNode.value) || '').trim();
    var colour = String((colorNode && colorNode.value) || '#ffffff');
    var safeColour = /^#[0-9a-f]{6}$/i.test(colour) ? colour : '#ffffff';
    if (text) {
      thumb.appendChild(
        el('div', { class: 'thumb-overlay', style: 'color:' + safeColour }, [
          el('span', { class: 'thumb-overlay__box', text: text })
        ])
      );
    }
    var ratio = S.contrastRatio(safeColour, '#000000');
    say(
      'thumb-contrast',
      text
        ? 'Overlay contrast on the black scrim: ' +
          ratio.toFixed(2) +
          ':1 — ' +
          (ratio >= 4.5 ? 'passes WCAG AA.' : 'fails AA — pick a lighter colour.')
        : 'Type overlay text to measure its contrast against the scrim.',
      text ? (ratio >= 4.5 ? 'ok' : 'bad') : ''
    );
  }

  async function measureRemoteThumbnail(url) {
    if (!/^https:\/\//.test(String(url || ''))) {
      throw new Error('this video exposes no thumbnail URL');
    }
    var result = await bridge.bytes(url);
    if (result.status < 200 || result.status >= 300) {
      throw new Error('thumbnail download failed (status ' + result.status + ')');
    }
    var binary = root.atob(result.base64);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    var blob = new Blob([bytes], { type: result.content_type || 'image/jpeg' });
    var measured = await extract.measureThumbnail(blob);
    return {
      measured: measured,
      audit: scoring.thumbnail.audit({
        width: measured.width,
        height: measured.height,
        meanLuma: measured.meanLuma,
        lumaStddev: measured.lumaStddev,
        colorCount: measured.colorCount,
        edgeDensity: measured.edgeDensity,
        textAreaRatio: measured.textAreaRatio
      })
    };
  }

  async function runThumbnailAudit() {
    var record = state.optimize.record;
    if (!record) {
      say('optimize-status', 'Load a video first.', 'bad');
      return;
    }
    var button = $('btn-thumb-audit');
    if (button) {
      button.disabled = true;
    }
    try {
      var result = await measureRemoteThumbnail(
        record.thumbnailUrl ||
          (record.videoId ? 'https://i.ytimg.com/vi/' + record.videoId + '/maxresdefault.jpg' : '')
      );
      state.optimize.thumbScore = result.audit.total;
      state.optimize.thumbAudit = result.audit;
      var host = clear($('thumb-audit'));
      if (host) {
        host.appendChild(
          el('div', { class: 'part__top' }, [
            el('span', { text: 'Legibility ' + Math.round(result.audit.total) + '/100' }),
            el('span', { text: 'grade ' + result.audit.grade })
          ])
        );
        result.audit.parts.forEach(function (part) {
          host.appendChild(
            el('div', { class: 'part' }, [
              el('div', { class: 'part__top' }, [
                el('span', { text: part.label }),
                el('span', { text: Math.round(part.earned) + '/' + part.possible })
              ]),
              el('div', { class: 'part__track' }, [
                el('div', {
                  class: 'part__fill',
                  style:
                    'width:' +
                    Math.round((part.possible > 0 ? part.earned / part.possible : 0) * 100) +
                    '%'
                })
              ])
            ])
          );
        });
        result.audit.tips.slice(0, 3).forEach(function (tip) {
          host.appendChild(el('p', { class: 'muted', text: tip.message }));
        });
        host.appendChild(
          el('p', {
            class: 'muted',
            text:
              'Sampled ' +
              result.measured.sampledWidth +
              '×' +
              result.measured.sampledHeight +
              ' px from the ' +
              result.measured.width +
              '×' +
              result.measured.height +
              ' source.'
          })
        );
      }
      renderScore();
      say('optimize-status', 'Thumbnail measured from the real image bytes.', 'ok');
    } catch (error) {
      say('optimize-status', reason(error), 'bad');
    } finally {
      if (button) {
        button.disabled = false;
      }
    }
  }

  function renderTranscript() {
    var host = clear($('transcript-box'));
    var chaptersHost = clear($('transcript-chapters'));
    if (!host) {
      return;
    }
    var transcript = state.optimize.transcript;
    if (!transcript) {
      host.hidden = true;
      return;
    }
    host.hidden = false;
    if (!transcript.segments || transcript.segments.length === 0) {
      host.textContent = 'No captions published for this video — No Data.';
      return;
    }
    host.textContent = S.transcriptText(transcript.segments);
    if (chaptersHost) {
      S.chaptersFromTranscript(transcript.segments, 4).forEach(function (chapter) {
        chaptersHost.appendChild(
          el('span', {
            class: 'chip',
            text: charts.formatDuration(chapter.startSeconds) + ' · ' + chapter.title
          })
        );
      });
    }
  }

  async function loadTranscript() {
    var record = state.optimize.record;
    if (!record) {
      say('optimize-status', 'Load a video first.', 'bad');
      return;
    }
    var button = $('btn-transcript');
    if (button) {
      button.disabled = true;
    }
    say('optimize-status', 'Fetching public captions…', 'busy');
    try {
      var transcript = await extract.readTranscript(record.videoId, { language: pageLanguage() });
      state.optimize.transcript = transcript;
      renderTranscript();
      say(
        'optimize-status',
        transcript.segments.length > 0
          ? 'Transcript ready (' +
            transcript.segments.length +
            ' segments, ' +
            (transcript.language || 'unknown') +
            ').'
          : 'No captions published for this video — No Data.',
        transcript.segments.length > 0 ? 'ok' : 'bad'
      );
    } catch (error) {
      say('optimize-status', reason(error), 'bad');
    } finally {
      if (button) {
        button.disabled = false;
      }
    }
  }

  function saveDraft() {
    var record = state.optimize.record;
    if (!record) {
      return;
    }
    state.optimize.drafts[record.videoId] = {
      title: state.optimize.draft.title,
      description: state.optimize.draft.description,
      tags: state.optimize.draft.tags,
      at: Date.now()
    };
    saveJSON(STORAGE.draft, state.optimize.drafts);
    say('optimize-status', 'Draft saved on this device.', 'ok');
  }

  /* ------------------------------------------------------------------ *
   * Settings
   * ------------------------------------------------------------------ */

  function renderSettings() {
    var ai = state.settings.ai || {};
    var provider = $('ai-provider');
    if (provider) {
      provider.value = ai.provider || 'off';
    }
    var key = $('ai-key');
    if (key) {
      key.value = ai.key || '';
    }
    var model = $('ai-model');
    if (model) {
      model.value = ai.model || '';
    }
    var endpoint = $('ai-endpoint');
    if (endpoint) {
      endpoint.value = ai.endpoint || 'http://127.0.0.1:11434/v1';
    }
    var languageSelect = $('setting-language');
    if (languageSelect && languageSelect.options.length === 0) {
      LANGUAGE_OPTIONS.forEach(function (entry) {
        languageSelect.appendChild(el('option', { value: entry[0], text: entry[1] }));
      });
    }
    if (languageSelect) {
      languageSelect.value = state.settings.language || 'en';
    }
    renderAiFields();
    renderAppInfo();
  }

  function renderAiFields() {
    var provider = ($('ai-provider') && $('ai-provider').value) || 'off';
    var keyField = $('ai-key');
    var keyWrap = keyField && keyField.closest('.field');
    if (keyWrap) {
      keyWrap.hidden = provider === 'off' || provider === 'local';
    }
    var endpointField = $('ai-endpoint-field');
    if (endpointField) {
      endpointField.hidden = provider !== 'local';
    }
    var modelField = $('ai-model');
    var modelWrap = modelField && modelField.closest('.field');
    if (modelWrap) {
      modelWrap.hidden = provider === 'off';
    }
  }

  function saveSettings() {
    var provider = ($('ai-provider') && $('ai-provider').value) || 'off';
    var key = String(($('ai-key') && $('ai-key').value) || '').trim();
    var model = String(($('ai-model') && $('ai-model').value) || '').trim();
    var endpoint = String(($('ai-endpoint') && $('ai-endpoint').value) || '').trim();
    var languageSelect = $('setting-language');

    if (provider === 'local' && !/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?/.test(endpoint)) {
      say('ai-status', 'The local endpoint must be loopback (127.0.0.1, localhost or ::1).', 'bad');
      return;
    }
    if ((provider === 'gemini' || provider === 'groq' || provider === 'openrouter') && !key) {
      say('ai-status', 'That provider needs your own key. It is stored on this device only.', 'bad');
      return;
    }

    state.settings.ai = {
      provider: provider,
      key: key,
      model: model,
      endpoint: endpoint || 'http://127.0.0.1:11434/v1'
    };
    state.settings.language = (languageSelect && languageSelect.value) || 'en';
    saveJSON(STORAGE.settings, state.settings);
    renderCoachNote();
    say('ai-status', provider === 'off' ? 'Model off — answers use measured facts.' : 'Saved. Coach uses ' + provider + '.', 'ok');
  }

  async function testModel() {
    if (!invoke) {
      say('ai-status', reason(new Error('the local bridge is missing')), 'bad');
      return;
    }
    saveSettings();
    if (!aiConfigured()) {
      say('ai-status', 'Configure a provider first.', 'bad');
      return;
    }
    var button = $('btn-test-ai');
    if (button) {
      button.disabled = true;
    }
    say('ai-status', 'Calling ' + state.settings.ai.provider + '…', 'busy');
    try {
      var reply = await askModel('Reply with the single word READY.', []);
      say('ai-status', 'Connected. The model answered: “' + reply.slice(0, 80) + '”', 'ok');
    } catch (error) {
      say('ai-status', reason(error), 'bad');
    } finally {
      if (button) {
        button.disabled = false;
      }
    }
  }

  async function renderAppInfo() {
    var host = $('app-info');
    if (!host) {
      return;
    }
    clear(host);
    var rows = [
      ['Version', S.VERSION],
      ['Provider', (state.settings.ai && state.settings.ai.provider) || 'off'],
      ['Storage', 'localStorage on this device'],
      ['Telemetry', 'none']
    ];
    if (invoke) {
      try {
        var info = await bridge.info();
        rows[1] = ['Version', info.version || S.VERSION];
        rows.push(['Platform', (info.platform || 'unknown') + ' · ' + (info.arch || 'unknown')]);
        rows.push(['Data folder', info.data_dir || 'No Data']);
      } catch (error) {
        rows.push(['Bridge', reason(error)]);
      }
    } else {
      rows.push(['Bridge', 'unavailable in this window']);
    }
    rows.forEach(function (row) {
      host.appendChild(el('dt', { text: row[0] }));
      host.appendChild(el('dd', { text: row[1] }));
    });
  }

  async function exportData() {
    var dump = {};
    [
      STORAGE.settings,
      STORAGE.channel,
      STORAGE.baselines,
      STORAGE.saved,
      STORAGE.dismissed,
      STORAGE.draft,
      STORAGE.audits
    ].forEach(function (key) {
      dump[key] = loadJSON(key, null);
    });
    var stamp = new Date().toISOString().slice(0, 10);
    try {
      var path = await bridge.write('vidcraft-export-' + stamp + '.json', JSON.stringify(dump, null, 2));
      say('export-status', 'Exported to ' + path, 'ok');
    } catch (error) {
      say('export-status', reason(error), 'bad');
    }
  }

  async function wipeData() {
    Object.keys(STORAGE).forEach(function (key) {
      try {
        root.localStorage.removeItem(STORAGE[key]);
      } catch (error) {
        /* storage may be unavailable */
      }
    });
    state.channel = null;
    state.uploads = [];
    state.records = {};
    state.audits = {};
    state.baselines = {};
    state.outliers = { keyword: '', rows: [], summary: null };
    state.ideas = { deck: [], index: 0, saved: {}, dismissed: {} };
    state.coach = { messages: [], busy: false, pending: '' };
    state.optimize.record = null;
    state.optimize.snapshot = null;
    state.optimize.transcript = null;
    state.optimize.thumbAudit = null;
    state.optimize.thumbScore = 0;
    state.optimize.draft = { title: '', description: '', tags: '' };
    state.settings = {
      language: 'en',
      ai: { provider: 'off', key: '', model: '', endpoint: 'http://127.0.0.1:11434/v1' }
    };
    renderHome();
    renderOutliers();
    renderIdeas();
    renderOptimize();
    renderPicker();
    renderCoachLog();
    renderCoachNote();
    renderSettings();
    say('export-status', 'Local data deleted. Nothing ever left this device.', 'ok');
  }

  /* ------------------------------------------------------------------ *
   * Navigation
   * ------------------------------------------------------------------ */

  function setSection(name) {
    if (!SECTIONS[name]) {
      return;
    }
    state.section = name;
    doc.body.setAttribute('data-screen', name);
    Object.keys(SECTIONS).forEach(function (key) {
      var section = $('section-' + key);
      if (section) {
        section.hidden = key !== name;
      }
    });
    var tabs = doc.querySelectorAll('.tab');
    Array.prototype.forEach.call(tabs, function (button) {
      var active = button.getAttribute('data-screen') === name;
      button.classList.toggle('is-active', active);
      if (active) {
        button.setAttribute('aria-current', 'page');
      } else {
        button.removeAttribute('aria-current');
      }
    });
    var title = $('app-title');
    if (title) {
      title.textContent = SECTIONS[name][0];
    }
    var subtitle = $('app-subtitle');
    if (subtitle) {
      if (name === 'coach') {
        var provider = (state.settings.ai && state.settings.ai.provider) || 'off';
        subtitle.textContent = provider === 'off' ? 'Measured answers · no model set' : 'Model: ' + provider;
      } else if (state.channel) {
        subtitle.textContent =
          (state.channel.title || 'channel') + (state.channel.handle ? ' · ' + state.channel.handle : '');
      } else {
        subtitle.textContent = SECTIONS[name][1] || 'Local-first · no account, no keys';
      }
    }
    var main = $('app-main');
    if (main) {
      main.scrollTop = 0;
    }
    if (name === 'coach') {
      var log = $('coach-log');
      if (log) {
        log.scrollTop = log.scrollHeight;
      }
    }
  }

  /* ------------------------------------------------------------------ *
   * Wiring
   * ------------------------------------------------------------------ */

  function wire() {
    doc.addEventListener('click', function (event) {
      var tab = event.target && event.target.closest ? event.target.closest('.tab') : null;
      if (tab) {
        setSection(tab.getAttribute('data-screen'));
      }
    });

    var settingsButton = $('btn-settings');
    if (settingsButton) {
      settingsButton.addEventListener('click', function () {
        setSection('settings');
        renderSettings();
      });
    }
    var closeSettings = $('btn-settings-close');
    if (closeSettings) {
      closeSettings.addEventListener('click', function () {
        setSection('home');
      });
    }

    var switchButton = $('btn-switch-channel');
    if (switchButton) {
      switchButton.addEventListener('click', function () {
        var input = $('channel-input');
        if (input) {
          input.focus();
          input.select();
        }
        setSection('home');
      });
    }

    var connectForm = $('connect-form');
    if (connectForm) {
      connectForm.addEventListener('submit', function (event) {
        event.preventDefault();
        connect($('channel-input') && $('channel-input').value);
      });
    }

    var scanForm = $('scan-form');
    if (scanForm) {
      scanForm.addEventListener('submit', function (event) {
        event.preventDefault();
        scanNiche();
      });
    }

    var optimizeForm = $('optimize-form');
    if (optimizeForm) {
      optimizeForm.addEventListener('submit', function (event) {
        event.preventDefault();
        openOptimize($('optimize-url') && $('optimize-url').value);
      });
    }

    var picker = $('optimize-picker');
    if (picker) {
      picker.addEventListener('change', function () {
        if (picker.value) {
          openOptimize(picker.value);
        }
      });
    }

    var buildButton = $('btn-ideas-build');
    if (buildButton) {
      buildButton.addEventListener('click', buildIdeaDeck);
    }
    var dismiss = $('btn-idea-dismiss');
    if (dismiss) {
      dismiss.addEventListener('click', dismissIdea);
    }
    var save = $('btn-idea-save');
    if (save) {
      save.addEventListener('click', saveIdea);
    }
    var coachOpen = $('btn-idea-coach');
    if (coachOpen) {
      coachOpen.addEventListener('click', openIdeaInCoach);
    }
    var prev = $('btn-idea-prev');
    if (prev) {
      prev.addEventListener('click', function () {
        stepIdea(-1);
      });
    }
    var next = $('btn-idea-next');
    if (next) {
      next.addEventListener('click', function () {
        stepIdea(1);
      });
    }

    var coachForm = $('coach-form');
    if (coachForm) {
      coachForm.addEventListener('submit', function (event) {
        event.preventDefault();
        sendCoach();
      });
    }

    ['opt-title', 'opt-description', 'opt-tags'].forEach(function (id) {
      var node = $(id);
      if (!node) {
        return;
      }
      node.addEventListener('input', function () {
        if (id === 'opt-title') {
          state.optimize.draft.title = node.value;
        } else if (id === 'opt-description') {
          state.optimize.draft.description = node.value;
        } else {
          state.optimize.draft.tags = node.value;
        }
        renderScore();
        if (id === 'opt-tags') {
          renderTagChips();
        }
        renderFeedPreview();
      });
    });

    var copyTags = $('btn-copy-tags');
    if (copyTags) {
      copyTags.addEventListener('click', async function () {
        var ok = await copyText(S.parseTagInput(state.optimize.draft.tags).join(', '));
        say('optimize-status', ok ? 'Tags copied.' : 'Clipboard blocked by the system.', ok ? 'ok' : 'bad');
      });
    }
    var refreshKeywords = $('btn-refresh-keywords');
    if (refreshKeywords) {
      refreshKeywords.addEventListener('click', loadKeywordChips);
    }
    var saveTags = $('btn-save-tags');
    if (saveTags) {
      saveTags.addEventListener('click', saveDraft);
    }
    var thumbAudit = $('btn-thumb-audit');
    if (thumbAudit) {
      thumbAudit.addEventListener('click', runThumbnailAudit);
    }
    var transcriptButton = $('btn-transcript');
    if (transcriptButton) {
      transcriptButton.addEventListener('click', loadTranscript);
    }
    var thumbText = $('thumb-text');
    if (thumbText) {
      thumbText.addEventListener('input', renderOverlay);
    }
    var thumbColor = $('thumb-color');
    if (thumbColor) {
      thumbColor.addEventListener('input', renderOverlay);
    }

    var feedMode = $('feed-mode');
    if (feedMode) {
      Array.prototype.forEach.call(feedMode.querySelectorAll('.seg__btn'), function (button) {
        button.addEventListener('click', function () {
          state.optimize.preview.mode = button.getAttribute('data-mode') === 'desktop' ? 'desktop' : 'mobile';
          Array.prototype.forEach.call(feedMode.querySelectorAll('.seg__btn'), function (other) {
            other.classList.toggle('is-active', other === button);
          });
          renderFeedPreview();
        });
      });
    }
    var feedTheme = $('feed-theme');
    if (feedTheme) {
      Array.prototype.forEach.call(feedTheme.querySelectorAll('.seg__btn'), function (button) {
        button.addEventListener('click', function () {
          state.optimize.preview.theme = button.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
          Array.prototype.forEach.call(feedTheme.querySelectorAll('.seg__btn'), function (other) {
            other.classList.toggle('is-active', other === button);
          });
          renderFeedPreview();
        });
      });
    }

    ['ai-provider'].forEach(function (id) {
      var node = $(id);
      if (node) {
        node.addEventListener('change', renderAiFields);
      }
    });
    var saveAi = $('btn-save-ai');
    if (saveAi) {
      saveAi.addEventListener('click', saveSettings);
    }
    var testAi = $('btn-test-ai');
    if (testAi) {
      testAi.addEventListener('click', testModel);
    }
    var exportButton = $('btn-export');
    if (exportButton) {
      exportButton.addEventListener('click', exportData);
    }
    var wipe = $('btn-wipe');
    if (wipe) {
      wipe.addEventListener('click', function () {
        if (root.confirm && !root.confirm('Delete everything VidCraft stored on this device?')) {
          return;
        }
        wipeData();
      });
    }
  }

  function boot() {
    wire();
    renderCoachChips();
    renderCoachNote();
    renderCoachLog();
    renderFilters();
    renderPicker();
    renderSettings();
    renderHome();
    renderIdeas();
    renderOutliers();
    renderOptimize();
    setSection('home');

    if (!invoke) {
      say('home-status', 'The local bridge is unavailable — open this build inside the VidCraft app.', 'bad');
      var connectButton = $('btn-connect');
      if (connectButton) {
        connectButton.disabled = true;
      }
    } else if (state.channel) {
      say('home-status', 'Reconnected to ' + (state.channel.title || 'your channel') + ' from local storage.', 'ok');
      measureRecentUploads();
    }
  }

  root.VidCraftApp = {
    state: state,
    setSection: setSection,
    connect: connect,
    scanNiche: scanNiche,
    buildIdeaDeck: buildIdeaDeck,
    sendCoach: sendCoach,
    openOptimize: openOptimize,
    coachContext: coachContext,
    saveSettings: saveSettings
  };

  if (doc.readyState === 'loading') {
    doc.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
