/**
 * VidCraft — mobile-first controller for the Tauri v2 shell.
 *
 * The webview has no service worker and no CORS-free `fetch`, so this file is
 * the app: it installs `VidCraftTransport` on top of the four Rust commands
 * (`vc_http`, `vc_fetch_bytes`, `vc_write_export`, `vc_app_info`), then renders
 * five tabs from data it actually fetched:
 *
 *   Home      connect a channel, channel dashboard with recent uploads
 *   Outliers  live search for breakout videos scored against channel medians
 *   Ideas     daily idea cards built from the channel and the outlier rows
 *   Coach     measurement-driven chat plus a pasted-URL viral breakdown
 *   Optimize  title/description/tags editor, SEO ring, feed preview, transcript
 *
 * Nothing is estimated: every number comes from a page fetched through the
 * bridge, and anything unmeasurable prints "No Data".
 *
 * All reusable logic lives in `studio-core.js` so it can be tested with
 * `node --test` without a browser.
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
  var ai = root.VidCraftAi;
  var S = root.VidCraftStudio;

  var SECTIONS = {
    home: ['Home', 'Your channel, measured — not estimated.'],
    outliers: ['Outliers', 'Breakout videos scored against each channel median.'],
    ideas: ['Ideas', 'Daily idea cards from your niche and its outliers.'],
    coach: ['Coach', 'On-device strategy chat and viral breakdowns.'],
    optimize: ['Optimize', 'SEO ring, feed preview and transcript for one video.'],
    settings: ['Settings', 'Engine, data folder and local-only controls.']
  };

  var MAX_OUTLIER_ITEMS = 24;
  var MAX_BASELINES = 6;
  var BASELINE_TTL = 12 * 60 * 60 * 1000;

  var state = {
    section: 'home',
    settings: loadJSON('vc:settings', {}),
    channel: loadJSON('vc:channel', null),
    channelStats: null,
    niche: loadString('vc:niche', ''),
    outliers: { rows: [], keyword: '', summary: null, at: 0 },
    filters: { type: 'all', minMultiplier: 0, smallOnly: false, sort: 'outlier' },
    ideas: { saved: loadJSON('vc:ideas:saved', {}), dismissed: loadJSON('vc:ideas:dismissed', {}) },
    plan: null,
    baselines: loadJSON('vc:baselines', {}),
    optimize: {
      video: null,
      draft: { title: '', description: '', tags: '' },
      thumbScore: 0,
      thumbAudit: null,
      transcript: null,
      feedMode: 'mobile',
      feedTheme: 'dark'
    },
    busy: Object.create(null)
  };

  /* ------------------------------------------------------------------ *
   * Small helpers
   * ------------------------------------------------------------------ */

  function $(id) {
    return doc.getElementById(id);
  }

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
      } else if (key.indexOf('on') === 0 && typeof value === 'function') {
        node.addEventListener(key.slice(2), value);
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

  function clear(node) {
    while (node && node.firstChild) {
      node.removeChild(node.firstChild);
    }
    return node;
  }

  /** Status line under a form. `kind` is 'ok' | 'bad' | 'busy' or empty. */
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

  function loadString(key, fallback) {
    try {
      var raw = root.localStorage.getItem(key);
      return raw === null ? fallback : raw;
    } catch (error) {
      return fallback;
    }
  }

  function saveJSON(key, value) {
    try {
      root.localStorage.setItem(key, JSON.stringify(value));
    } catch (error) {
      /* A locked-down webview can refuse storage; the session keeps working. */
    }
  }

  function saveString(key, value) {
    try {
      root.localStorage.setItem(key, String(value));
    } catch (error) {
      /* see saveJSON */
    }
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
    return text;
  }

  function badge(label, kind) {
    return el('span', { class: 'badge' + (kind ? ' badge--' + kind : ''), text: label });
  }

  function pill(label, kind) {
    return el('span', { class: 'pill' + (kind ? ' pill--' + kind : ''), text: label });
  }

  function emptyBox(message) {
    return el('div', { class: 'empty', text: message });
  }

  function kpi(label, value, note) {
    return el('div', { class: 'kpi' }, [
      el('span', { class: 'kpi__label', text: label }),
      el('strong', { class: 'kpi__value', text: value }),
      note ? el('span', { class: 'kpi__note', text: note }) : null
    ]);
  }

  function thumbImage(url, alt) {
    var holder = el('div', { class: 'video__thumb' });
    if (!/^https:\/\//.test(String(url || ''))) {
      holder.appendChild(el('div', { class: 'empty', text: 'No Data' }));
      return holder;
    }
    var image = el('img', { src: url, alt: alt || '', loading: 'lazy', referrerpolicy: 'no-referrer' });
    image.addEventListener('error', function () {
      image.remove();
      holder.appendChild(el('div', { class: 'empty', text: 'No Data' }));
    });
    holder.appendChild(image);
    return holder;
  }

  function avatarImage(url, name) {
    if (!/^https:\/\//.test(String(url || ''))) {
      return el('div', { class: 'hit__avatar', text: initials(name) });
    }
    var image = el('img', { class: 'hit__avatar', src: url, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' });
    image.addEventListener('error', function () {
      var fallback = el('div', { class: 'hit__avatar', text: initials(name) });
      if (image.parentNode) {
        image.parentNode.replaceChild(fallback, image);
      }
    });
    return image;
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

  function tierKind(tier) {
    if (tier === 'strong' || tier === 'viral' || tier === 'mega') {
      return 'gold';
    }
    if (tier === 'solid') {
      return 'good';
    }
    return 'info';
  }

  function tierLabel(row) {
    if (row.multiplier === null) {
      return 'No Data';
    }
    return row.multiplier.toFixed(row.multiplier >= 10 ? 0 : 1).replace(/\.0$/, '') + 'x';
  }

  /* ------------------------------------------------------------------ *
   * Rust bridge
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
    }
  };

  root.VidCraftTransport = {
    fetchText: async function (url, options) {
      var opts = options || {};
      var result = await bridge.http(url, { method: 'GET', language: opts.language });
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

  /* ------------------------------------------------------------------ *
   * Channel baselines (subscribers + median views)
   * ------------------------------------------------------------------ */

  function medianOfVideos(videos) {
    var views = (videos || [])
      .map(function (video) {
        return Number(video.views) || 0;
      })
      .filter(function (value) {
        return value > 0;
      });
    if (views.length < 3) {
      return null;
    }
    return scoring.metrics.median(views);
  }

  async function channelPage(url, language) {
    var html = await extract.fetchHtml(url, { language: language });
    return yt.parseChannelPage(html, {});
  }

  /** Measured baseline for a channel id, cached for half a day. */
  async function baselineFor(channelId) {
    var id = String(channelId || '');
    if (!id) {
      return null;
    }
    var cached = state.baselines[id];
    if (cached && Date.now() - Number(cached.at || 0) < BASELINE_TTL) {
      return cached;
    }
    var page = await channelPage('https://www.youtube.com/channel/' + id + '/videos', language());
    var median = medianOfVideos(page.videos);
    var record = {
      at: Date.now(),
      title: page.title || '',
      handle: page.handle || '',
      avatarUrl: page.avatarUrl || '',
      subscribers: Number(page.subscribers) || 0,
      median: median,
      sample: (page.videos || []).length
    };
    state.baselines[id] = record;
    saveJSON('vc:baselines', state.baselines);
    return record;
  }

  /** Fills in subscriber counts for the search hits we can verify. */
  async function attachBaselines(items, statusNode) {
    var ids = [];
    (items || []).forEach(function (item) {
      var id = item && item.channel && item.channel.id;
      if (id && ids.indexOf(id) === -1) {
        ids.push(id);
      }
    });
    var wanted = ids.slice(0, MAX_BASELINES);
    var medians = {};
    var done = 0;
    var concurrency = 3;

    for (var start = 0; start < wanted.length; start += concurrency) {
      var slice = wanted.slice(start, start + concurrency);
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
        done += 1;
        if (entry.record) {
          medians[entry.id] = entry.record.median;
        }
      });
      if (statusNode && wanted.length > concurrency) {
        say(statusNode, 'Measured ' + done + ' of ' + wanted.length + ' channel baselines…', 'busy');
      }
    }

    (items || []).forEach(function (item) {
      var id = item && item.channel && item.channel.id;
      var record = id && state.baselines[id];
      if (record && item.channel) {
        item.channel.subscribers = record.subscribers || item.channel.subscribers || 0;
      }
    });

    return medians;
  }

  /** UI/autocomplete language code. */
  function language() {
    return state.settings.language || 'en';
  }

  /**
   * YouTube's HTML is parsed with English labels ("1.2K views", "3 weeks ago",
   * "18K subscribers"), so pages always request English. The language selector
   * only changes the autocomplete endpoint.
   */
  function pageLanguage() {
    return 'en-US,en;q=0.9';
  }

  /* ------------------------------------------------------------------ *
   * Home
   * ------------------------------------------------------------------ */

  function setOnboardingVisible(visible) {
    var onboarding = $('home-onboarding');
    if (onboarding) {
      onboarding.hidden = !visible;
    }
  }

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
    if (state.busy.connect) {
      return;
    }
    state.busy.connect = true;
    var button = $('btn-connect');
    if (button) {
      button.disabled = true;
    }
    var hits = clear($('channel-hits'));
    var target = S.normalizeChannelQuery(value);
    try {
      if (!target) {
        say('home-status', 'That does not look like a channel.', 'bad');
        return;
      }

      if (target.kind === 'search') {
        say('home-status', 'Searching YouTube channels for “' + target.value + '”…', 'busy');
        var found = await extract.searchChannels(target.value, { language: pageLanguage() });
        if (!found || found.length === 0) {
          say('home-status', 'No channel matched. Try the @handle or the channel URL.', 'bad');
          return;
        }
        say('home-status', found.length + ' channel(s) found — tap the right one.', 'ok');
        renderChannelHits(found);
        return;
      }

      say('home-status', 'Reading the channel page…', 'busy');
      await adoptChannel(target);
    } catch (error) {
      say('home-status', reason(error), 'bad');
    } finally {
      state.busy.connect = false;
      if (button) {
        button.disabled = false;
      }
    }
  }

  function renderChannelHits(found) {
    var host = clear($('channel-hits'));
    found.slice(0, 6).forEach(function (item) {
      host.appendChild(
        el(
          'button',
          {
            class: 'hit',
            type: 'button',
            onclick: function () {
              pickChannel(item);
            }
          },
          [
            avatarImage(item.avatarUrl, item.title),
            el('div', {}, [
              el('div', { class: 'hit__name', text: item.title }),
              el('div', {
                class: 'hit__meta',
                text:
                  (item.handle ? item.handle + ' · ' : '') +
                  (item.subscribers > 0 ? S.compactCount(item.subscribers) + ' subscribers' : 'subscribers: No Data')
              })
            ]),
            el('span', { class: 'badge badge--info', text: 'Use' })
          ]
        )
      );
    });
  }

  async function pickChannel(item) {
    var target = {
      kind: 'channelId',
      value: item.channelId,
      url: 'https://www.youtube.com/channel/' + item.channelId + '/videos'
    };
    try {
      say('home-status', 'Connecting ' + item.title + '…', 'busy');
      var page = await adoptChannel(target, item);
      if (page) {
        clear($('channel-hits'));
      }
    } catch (error) {
      say('home-status', reason(error), 'bad');
    }
  }

  async function adoptChannel(target, hint) {
    var page = await channelPage(target.url, language());
    if (!page || (!page.title && (!page.videos || page.videos.length === 0))) {
      say('home-status', 'YouTube returned no channel data for that page.', 'bad');
      return null;
    }
    var stats = medianOfVideos(page.videos);
    state.channel = {
      channelId: page.channelId || (hint && hint.channelId) || '',
      title: page.title || (hint && hint.title) || '',
      handle: page.handle || (hint && hint.handle) || '',
      subscribers: Number(page.subscribers) || Number(hint && hint.subscribers) || 0,
      videoCount: Number(page.videoCount) || 0,
      avatarUrl: page.avatarUrl || (hint && hint.avatarUrl) || '',
      median: stats,
      sample: (page.videos || []).length,
      videos: (page.videos || []).slice(0, 15),
      connectedAt: Date.now()
    };
    state.channelStats = { median: stats, sample: (page.videos || []).length };
    saveJSON('vc:channel', state.channel);
    if (!state.niche) {
      state.niche = S.nicheFromChannel(state.channel);
      saveString('vc:niche', state.niche);
      var nicheInput = $('niche-input');
      if (nicheInput) {
        nicheInput.value = state.niche;
      }
    }
    say('home-status', 'Connected. Everything below was measured just now.', 'ok');
    setOnboardingVisible(false);
    renderHome();
    renderIdeas();
    return page;
  }

  function renderHome() {
    var host = clear($('home-dashboard'));
    var channel = state.channel;
    if (!host || !channel) {
      setOnboardingVisible(true);
      return;
    }
    host.hidden = false;

    var median = channel.median;
    var rows = (channel.videos || []).map(function (video) {
      return S.outlierRow(video, median || 0, {
        channelName: channel.title,
        channelSubs: channel.subscribers,
        keyword: state.niche
      });
    });

    var best = rows.slice().sort(function (a, b) {
      return (b.multiplier || 0) - (a.multiplier || 0);
    })[0];
    var vphLeader = rows.slice().sort(function (a, b) {
      return b.vph - a.vph;
    })[0];

    var header = el('div', { class: 'card' }, [
      el('div', { class: 'channel-head' }, [
        avatarImage(channel.avatarUrl, channel.title),
        el('div', {}, [
          el('div', { class: 'channel-head__name', text: channel.title || 'Channel' }),
          el('div', {
            class: 'channel-head__meta',
            text:
              (channel.handle ? channel.handle + ' · ' : '') +
              (channel.subscribers > 0 ? S.compactCount(channel.subscribers) + ' subscribers' : 'Subscribers: No Data')
          }),
          el('div', {
            class: 'channel-head__meta',
            text: channel.videoCount > 0 ? S.compactCount(channel.videoCount) + ' public videos' : 'Video count: No Data'
          })
        ])
      ]),
      el('div', { class: 'row' }, [
        el('button', {
          class: 'btn btn--sm',
          type: 'button',
          text: 'Refresh',
          onclick: function () {
            refreshChannel();
          }
        }),
        el('button', {
          class: 'btn btn--sm btn--ghost',
          type: 'button',
          text: 'Change channel',
          onclick: function () {
            setOnboardingVisible(true);
            var input = $('channel-input');
            if (input) {
              input.focus();
            }
          }
        }),
        el('button', {
          class: 'btn btn--sm',
          type: 'button',
          text: 'Scan outliers',
          onclick: function () {
            setSection('outliers');
            var niche = $('niche-input');
            if (niche && !niche.value) {
              niche.value = state.niche || S.nicheFromChannel(state.channel);
            }
            scan();
          }
        })
      ])
    ]);

    var kpis = el('div', { class: 'card' }, [
      el('div', { class: 'section-label' }, [
        el('span', { text: 'Channel baseline' }),
        el('span', { class: 'pill pill--soft', text: (channel.sample || 0) + ' uploads measured' })
      ]),
      el('div', { class: 'kpis' }, [
        kpi('Median views', median ? S.compactCount(median) : 'No Data', median ? 'half your uploads beat this' : 'needs 3 uploads'),
        kpi('Best outlier', best && best.multiplier !== null ? tierLabel(best) : 'No Data', best ? S.compactCount(best.views) + ' views' : ''),
        kpi('Top VPH', vphLeader ? S.compactCount(Math.round(vphLeader.vph)) : 'No Data', 'views per hour, lifetime'),
        kpi('Subscribers', channel.subscribers > 0 ? S.compactCount(channel.subscribers) : 'No Data', 'public count')
      ]),
      el('p', {
        class: 'muted',
        text: median
          ? 'Median is computed from the ' + (channel.sample || 0) + ' public uploads on the channel page. VPH uses views ÷ max(hours, 1).'
          : 'This channel exposes fewer than three public uploads with view counts, so VidCraft will not print a median.'
      })
    ]);

    var list = el('div', { class: 'card' }, [
      el('div', { class: 'section-label' }, [
        el('span', { text: 'Recent uploads' }),
        el('span', { class: 'pill pill--soft', text: 'tap to optimize' })
      ])
    ]);
    var feed = el('div', { class: 'feed' });
    if (rows.length === 0) {
      feed.appendChild(emptyBox('No public uploads found on the channel page.'));
    }
    rows.forEach(function (row) {
      feed.appendChild(videoRow(row, function () {
        openOptimize(row.videoId, row);
      }));
    });
    list.appendChild(feed);

    host.appendChild(header);
    host.appendChild(kpis);
    host.appendChild(list);
    setOnboardingVisible(false);
  }

  async function refreshChannel() {
    if (!state.channel) {
      return;
    }
    say('home-status', 'Refreshing the channel page…', 'busy');
    try {
      var url = state.channel.channelId
        ? 'https://www.youtube.com/channel/' + state.channel.channelId + '/videos'
        : 'https://www.youtube.com/' + (state.channel.handle || '');
      await adoptChannel({ url: url }, state.channel);
    } catch (error) {
      say('home-status', reason(error), 'bad');
    }
  }

  /** One row in any video list. `row` is a studio-core outlier row. */
  function videoRow(row, onPick) {
    var body = el('div', { class: 'video__body' }, [
      el('span', { class: 'video__title', text: row.title || row.videoId || 'Untitled' }),
      el('span', {
        class: 'video__meta',
        text:
          (row.channelName ? row.channelName + ' · ' : '') +
          (row.channelSubs > 0 ? S.compactCount(row.channelSubs) + ' subs · ' : '') +
          S.compactCount(row.views) +
          ' views · ' +
          S.compactCount(Math.round(row.vph)) +
          ' VPH'
      }),
      el('div', { class: 'video__tags' }, [
        badge(tierLabel(row) + (row.multiplier === null ? '' : ' outlier'), row.multiplier === null ? 'info' : tierKind(row.tier)),
        badge(row.type === 'shorts' ? 'Shorts' : 'Long-form', 'good'),
        badge(row.ageDays === null ? 'Age: No Data' : S.relativeAge(row.ageDays), 'info')
      ])
    ]);

    var thumb = thumbImage(row.thumbnailUrl, row.title);
    if (row.type === 'shorts') {
      thumb.appendChild(el('span', { class: 'video__duration', text: 'Short' }));
    }

    return el('button', { class: 'video', type: 'button', onclick: onPick }, [thumb, body]);
  }

  /* ------------------------------------------------------------------ *
   * Outliers
   * ------------------------------------------------------------------ */

  function renderFilters() {
    var host = clear($('outlier-filters'));
    if (!host) {
      return;
    }
    var typeRow = el('div', { class: 'chip-row' });
    S.FILTERS.types.forEach(function (option) {
      typeRow.appendChild(
        chip(option.label, state.filters.type === option.key, function () {
          state.filters.type = option.key;
          renderFilters();
          renderOutliers();
        })
      );
    });
    S.FILTERS.thresholds.forEach(function (option) {
      typeRow.appendChild(
        chip(option.label, Number(state.filters.minMultiplier) === Number(option.key), function () {
          state.filters.minMultiplier = option.key;
          renderFilters();
          renderOutliers();
        })
      );
    });

    var sortRow = el('div', { class: 'chip-row' });
    sortRow.appendChild(
      chip('Small channels <50K', state.filters.smallOnly, function () {
        state.filters.smallOnly = !state.filters.smallOnly;
        renderFilters();
        renderOutliers();
      })
    );
    S.FILTERS.sorts.forEach(function (option) {
      sortRow.appendChild(
        chip('Sort: ' + option.label, state.filters.sort === option.key, function () {
          state.filters.sort = option.key;
          renderFilters();
          renderOutliers();
        })
      );
    });

    host.appendChild(typeRow);
    host.appendChild(sortRow);
  }

  function chip(label, active, onPick) {
    return el('button', {
      class: 'chip' + (active ? ' is-active' : ''),
      type: 'button',
      text: label,
      'aria-pressed': active ? 'true' : 'false',
      onclick: onPick
    });
  }

  function renderOutliers() {
    var list = clear($('outlier-list'));
    var summary = clear($('outlier-summary'));
    var rows = state.outliers.rows || [];
    if (rows.length === 0) {
      list.appendChild(emptyBox(state.outliers.keyword ? 'No scorable videos for “' + state.outliers.keyword + '”.' : 'Scan a niche to see live breakouts.'));
      return;
    }
    var visible = S.applyFilters(rows, state.filters);
    var stats = S.summarize(visible);

    [
      ['Videos', String(stats.count)],
      ['Outliers ≥2x', String(stats.outliers)],
      ['Median multiplier', stats.medianMultiplier > 0 ? stats.medianMultiplier + 'x' : 'No Data'],
      ['Small channels', String(stats.smallChannels)]
    ].forEach(function (pair) {
      summary.appendChild(
        el('div', { class: 'summary__cell' }, [
          el('span', { class: 'summary__label', text: pair[0] }),
          el('span', { class: 'summary__value', text: pair[1] })
        ])
      );
    });

    if (visible.length === 0) {
      list.appendChild(emptyBox('Nothing matches these filters. Relax the multiplier or clear the small-channel switch.'));
      return;
    }
    visible.forEach(function (row) {
      list.appendChild(
        videoRow(row, function () {
          openOptimize(row.videoId, row);
        })
      );
    });
  }

  async function scan() {
    if (state.busy.scan) {
      return;
    }
    var input = $('niche-input');
    var keyword = String((input && input.value) || state.niche || '').trim();
    if (!keyword) {
      say('outlier-status', 'Type a niche first — for example “minecraft” or “ai tools”.', 'bad');
      return;
    }
    state.busy.scan = true;
    var button = $('btn-scan');
    if (button) {
      button.disabled = true;
    }
    try {
      state.niche = keyword;
      saveString('vc:niche', keyword);
      say('outlier-status', 'Reading live search results for “' + keyword + '”…', 'busy');
      var html = await extract.fetchHtml(S.searchUrl(keyword, state.filters.type), { language: pageLanguage() });
      var items = yt.parseSearchResults(html, {});
      if (state.filters.type !== 'long') {
        items = items.concat(yt.parseShortsPage(html, {}));
      }
      var seen = Object.create(null);
      items = items.filter(function (item) {
        if (!item || !item.videoId || seen[item.videoId]) {
          return false;
        }
        seen[item.videoId] = true;
        return true;
      });
      if (items.length === 0) {
        say('outlier-status', 'YouTube returned no videos for that query.', 'bad');
        return;
      }
      items = items.slice(0, MAX_OUTLIER_ITEMS);
      say('outlier-status', 'Measuring channel baselines…', 'busy');
      var medians = await attachBaselines(items, $('outlier-status'));
      var rows = S.buildOutlierRows(items, medians, { keyword: keyword });
      state.outliers = { rows: rows, keyword: keyword, summary: S.summarize(rows), at: Date.now() };
      renderOutliers();
      renderIdeas();
      var out = rows.filter(function (row) {
        return row.isOutlier;
      }).length;
      say(
        'outlier-status',
        'Scored ' + rows.length + ' videos · ' + out + ' at 2x or better · ' + Object.keys(medians).length + ' channel baselines measured.',
        'ok'
      );
    } catch (error) {
      say('outlier-status', reason(error), 'bad');
    } finally {
      state.busy.scan = false;
      if (button) {
        button.disabled = false;
      }
    }
  }

  /* ------------------------------------------------------------------ *
   * Ideas
   * ------------------------------------------------------------------ */

  function ideaCards() {
    var cards = S.ideaCards({
      channel: state.channel,
      niche: state.niche,
      outliers: state.outliers.rows,
      limit: 8
    });
    return cards.filter(function (card) {
      return !state.ideas.dismissed[card.id];
    });
  }

  function renderIdeas() {
    var list = clear($('ideas-list'));
    var status = $('ideas-status');
    if (!list) {
      return;
    }
    var cards = ideaCards();
    if (cards.length === 0) {
      list.appendChild(emptyBox('Connect a channel or scan a niche — ideas are generated from what VidCraft measured.'));
      if (status) {
        status.textContent = 'Nothing measured yet.';
      }
      return;
    }
    if (status) {
      status.textContent =
        cards.length +
        ' ideas from ' +
        (state.niche ? '“' + state.niche + '”' : 'your channel') +
        ' · ' +
        Object.keys(state.ideas.saved).length +
        ' saved';
    }

    cards.forEach(function (card) {
      var saved = Boolean(state.ideas.saved[card.id]);
      list.appendChild(
        el('article', { class: 'idea' }, [
          el('div', { class: 'idea__badges' }, [
            badge(card.angle, 'info'),
            badge('Competition ' + card.competition, card.competitionTone === 'bad' ? 'bad' : card.competitionTone === 'worth' ? 'gold' : 'good'),
            badge('Potential ' + card.potential, card.potentialTone === 'goldmine' ? 'gold' : card.potentialTone === 'worth' ? 'good' : 'info')
          ]),
          el('h3', { class: 'idea__title', text: card.title }),
          el('p', { class: 'idea__why', text: card.why }),
          el('div', { class: 'idea__actions' }, [
            el('button', {
              class: 'btn btn--primary btn--sm',
              type: 'button',
              text: 'Generate plan',
              onclick: function () {
                showPlan(card);
              }
            }),
            el('button', {
              class: 'btn btn--sm' + (saved ? ' btn--ghost' : ''),
              type: 'button',
              text: saved ? 'Saved' : 'Save',
              onclick: function () {
                toggleSaved(card);
              }
            }),
            el('button', {
              class: 'btn btn--sm btn--ghost',
              type: 'button',
              text: 'Dismiss',
              onclick: function () {
                state.ideas.dismissed[card.id] = Date.now();
                saveJSON('vc:ideas:dismissed', state.ideas.dismissed);
                renderIdeas();
              }
            })
          ])
        ])
      );
    });
  }

  function toggleSaved(card) {
    if (state.ideas.saved[card.id]) {
      delete state.ideas.saved[card.id];
    } else {
      state.ideas.saved[card.id] = card;
    }
    saveJSON('vc:ideas:saved', state.ideas.saved);
    renderIdeas();
  }

  function showPlan(card) {
    var engine = ai.getEngine(state.settings);
    var plan = S.scriptFor({
      keyword: card.keyword,
      engine: engine,
      multiplier: 0,
      views: 0,
      durationSeconds: 480
    });
    state.plan = plan;
    var host = clear($('idea-plan'));
    if (!host) {
      return;
    }
    host.hidden = false;
    host.appendChild(
      el('div', { class: 'card__head' }, [el('h3', { class: 'card__title', text: 'Title, hook and script' }), pill(card.angle, 'good')])
    );
    host.appendChild(
      el('div', { class: 'plan__block' }, [
        el('span', { class: 'kpi__label', text: 'Best title' }),
        el('strong', { text: plan.title }),
        el('span', {
          class: 'muted',
          text:
            'Title audit: ' +
            Math.round(scoring.seo.titleScore({ keyword: plan.keyword, title: plan.title, description: '', tags: [] })) +
            '/25. The full 100-point audit runs live in Optimize.'
        })
      ])
    );
    if (plan.titles.length > 1) {
      var titleList = el('div', { class: 'plan__block' }, [el('span', { class: 'kpi__label', text: 'Alternatives' })]);
      plan.titles.slice(1).forEach(function (entry) {
        titleList.appendChild(el('div', { class: 'action__line', text: entry.title + '  ·  title score ' + Math.round(entry.score) }));
      });
      host.appendChild(titleList);
    }
    host.appendChild(
      el('div', { class: 'plan__block' }, [
        el('span', { class: 'kpi__label', text: '5-second hooks' }),
        el('div', { class: 'plan__text', text: plan.hooks.join('\n\n') })
      ])
    );
    host.appendChild(
      el('div', { class: 'plan__block' }, [
        el('span', { class: 'kpi__label', text: 'Full script' }),
        el('div', { class: 'plan__text', text: plan.script })
      ])
    );
    host.appendChild(
      el('div', { class: 'plan__block' }, [
        el('span', { class: 'kpi__label', text: 'Description' }),
        el('div', { class: 'plan__text', text: plan.description })
      ])
    );
    host.appendChild(
      el('div', { class: 'row' }, [
        el('button', {
          class: 'btn btn--sm btn--primary',
          type: 'button',
          text: 'Copy script',
          onclick: async function () {
            await copyText(plan.script);
            say('ideas-status', 'Script copied.', 'ok');
          }
        }),
        el('button', {
          class: 'btn btn--sm',
          type: 'button',
          text: 'Copy title',
          onclick: async function () {
            await copyText(plan.title);
            say('ideas-status', 'Title copied.', 'ok');
          }
        }),
        el('button', {
          class: 'btn btn--sm',
          type: 'button',
          text: 'Copy tags',
          onclick: async function () {
            await copyText(S.tagsToText(plan.tags));
            say('ideas-status', 'Tags copied.', 'ok');
          }
        }),
        el('button', {
          class: 'btn btn--sm btn--ghost',
          type: 'button',
          text: 'Open in Optimize',
          onclick: function () {
            setSection('optimize');
            state.optimize.draft = {
              title: plan.title,
              description: plan.description,
              tags: S.tagsToText(plan.tags)
            };
            applyDraft();
            say('optimize-status', 'Draft loaded from the idea. Paste it into YouTube Studio when you are ready.', 'ok');
          }
        })
      ])
    );
    host.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  /* ------------------------------------------------------------------ *
   * Coach
   * ------------------------------------------------------------------ */

  function coachContext() {
    var video = state.optimize.video;
    var draft = state.optimize.draft;
    var top = (state.outliers.rows || []).slice().sort(function (a, b) {
      return (b.multiplier || 0) - (a.multiplier || 0);
    })[0];
    var snapshot = null;
    if (video) {
      snapshot = S.seoSnapshot({
        keyword: state.niche,
        title: draft.title,
        description: draft.description,
        tags: draft.tags,
        thumbnailScore: state.optimize.thumbScore,
        likes: video.likes,
        comments: video.comments,
        views: video.views,
        durationSeconds: video.durationSeconds,
        isShort: (video.durationSeconds || 0) > 0 && video.durationSeconds <= 60
      });
    }
    return {
      record: video
        ? {
            title: draft.title || video.title,
            views: video.views,
            tags: S.parseTagInput(draft.tags),
            hashtags: video.hashtags || [],
            channel: { id: (video.channel && video.channel.id) || '', name: (video.channel && video.channel.name) || '' }
          }
        : { title: '', channel: { id: state.channel && state.channel.channelId, name: state.channel && state.channel.title } },
      metrics: {
        views: video ? video.views : 0,
        vph: video && video.daysSincePublish ? S.vphOf(video.views, video.daysSincePublish) : 0
      },
      channelMedianViews: (state.channel && state.channel.median) || 0,
      audit: snapshot ? { total: snapshot.total, grade: snapshot.grade, tips: snapshot.tips, parts: snapshot.parts } : null,
      keyword: state.niche,
      outlier: top
        ? {
            multiplier: top.multiplier || 0,
            tier: top.tier,
            isOutlier: Boolean(top.isOutlier)
          }
        : null
    };
  }

  function appendMessage(role, children) {
    var log = $('coach-log');
    if (!log) {
      return null;
    }
    var message = el('div', { class: 'msg' + (role === 'user' ? ' msg--user' : '') }, [
      el('span', { class: 'msg__role', text: role === 'user' ? 'You' : 'VidCraft Coach' })
    ].concat(children || []));
    log.appendChild(message);
    log.lastChild.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    return message;
  }

  function actionList(actions) {
    var list = el('div', { class: 'parts' });
    (actions || []).slice(0, 5).forEach(function (action) {
      list.appendChild(
        el('div', { class: 'action action--' + (action.severity || 'idea') }, [
          el('span', { class: 'action__title', text: action.title }),
          el('span', { class: 'action__line', text: action.why }),
          el('span', { class: 'action__line', text: action.how })
        ])
      );
    });
    return list;
  }

  function measuredShortsSplit() {
    var rows = state.channel && state.channel.videos ? state.channel.videos : [];
    if (rows.length < 3) {
      return null;
    }
    var shorts = [];
    var longs = [];
    rows.forEach(function (video) {
      var type = S.classify(video);
      var vph = S.vphOf(video.views, video.daysSincePublish);
      if (type === 'shorts') {
        shorts.push(vph);
      } else {
        longs.push(vph);
      }
    });
    return {
      shorts: shorts.length > 0 ? scoring.metrics.median(shorts) : null,
      longs: longs.length > 0 ? scoring.metrics.median(longs) : null,
      shortsCount: shorts.length,
      longsCount: longs.length
    };
  }

  function answerQuestion(question) {
    var text = String(question || '').toLowerCase();
    var context = coachContext();
    var plan = ai.coach(context);
    var parts = [];

    if (/(how long|length|shorts or long|60 second)/.test(text)) {
      var split = measuredShortsSplit();
      if (split && (split.shorts || split.longs)) {
        parts.push(
          el('p', {
            class: 'msg__headline',
            text:
              'From your last ' +
              (split.shortsCount + split.longsCount) +
              ' uploads: Shorts median ' +
              (split.shorts !== null ? S.compactCount(Math.round(split.shorts)) : 'No Data') +
              ' VPH, long-form median ' +
              (split.longs !== null ? S.compactCount(Math.round(split.longs)) : 'No Data') +
              ' VPH.'
          })
        );
        parts.push(
          el('p', {
            class: 'muted',
            text:
              split.shorts !== null && split.longs !== null && split.shorts > split.longs
                ? 'Shorts are converting faster per hour on your channel, so lead with a Short that points at the long-form follow-up.'
                : 'Long-form is holding views per hour better on your channel, so treat Shorts as the trailer and keep the depth in long-form.'
          })
        );
      } else {
        parts.push(el('p', { class: 'msg__headline', text: 'Not enough uploads measured yet — connect a channel and VidCraft will compare Shorts and long-form VPH.' }));
      }
    } else if (/(ctr|click|thumbnail|impr)/.test(text)) {
      var video = state.optimize.video;
      if (video) {
        parts.push(
          el('p', {
            class: 'msg__headline',
            text:
              'CTR is not public data, so here is the click-side evidence VidCraft can measure for “' +
              (video.title || video.videoId) +
              '”.'
          })
        );
        var thumbAudit = state.optimize.thumbAudit;
        if (thumbAudit) {
          parts.push(
            el('p', {
              class: 'muted',
              text: 'Thumbnail audit: ' + thumbAudit.total + '/100 (grade ' + thumbAudit.grade + ').'
            })
          );
          parts.push(actionList(thumbAudit.parts.filter(function (part) {
            return part.earned / part.possible < 0.8;
          }).map(function (part) {
            return {
              title: part.label + ' ' + Math.round(part.earned) + '/' + part.possible,
              why: 'Thumbnail legibility points available: ' + Math.round(part.possible - part.earned) + '.',
              how: 'Run the thumbnail audit in Optimize after editing the image.',
              severity: part.earned / part.possible < 0.5 ? 'critical' : 'warning'
            };
          })));
        } else {
          parts.push(el('p', { class: 'muted', text: 'Run “Audit thumbnail (100 pts)” in Optimize and I can break the click-side score down part by part.' }));
        }
      } else {
        parts.push(el('p', { class: 'msg__headline', text: 'Load a video in Optimize first — then I can audit its thumbnail and title for click-side weaknesses.' }));
      }
    } else if (/(next|upload|idea|what should)/.test(text)) {
      var cards = ideaCards().slice(0, 3);
      if (cards.length > 0) {
        parts.push(el('p', { class: 'msg__headline', text: 'Three angles worth your next upload, ranked by measured potential:' }));
        cards.forEach(function (card) {
          parts.push(
            el('div', { class: 'action' }, [
              el('span', { class: 'action__title', text: card.title }),
              el('span', { class: 'action__line', text: card.why }),
              el('span', { class: 'action__line', text: 'Competition ' + card.competition + '/100 · Potential ' + card.potential + '/100' })
            ])
          );
        });
      } else {
        parts.push(el('p', { class: 'msg__headline', text: 'Scan a niche in Outliers first and the idea queue fills itself.' }));
      }
    } else if (/(title|headline)/.test(text)) {
      var keyword = state.niche || (state.optimize.video && state.optimize.video.title) || '';
      var titles = ai.titleIdeas({ keyword: keyword }, state.settings);
      parts.push(el('p', { class: 'msg__headline', text: 'Title rewrites scored by the same 25-point title audit:' }));
      titles.forEach(function (entry) {
        parts.push(
          el('div', { class: 'action' }, [
            el('span', { class: 'action__title', text: entry.title }),
            el('span', { class: 'action__line', text: Math.round(entry.score) + '/25 title score · ' + entry.length + ' characters' })
          ])
        );
      });
    }

    parts.unshift(el('p', { class: 'msg__headline', text: plan.headline }));
    parts.push(actionList(plan.actions));
    if (plan.tagIdeas && plan.tagIdeas.length > 0) {
      parts.push(
        el('p', {
          class: 'muted',
          text: 'Tag starters: ' + plan.tagIdeas.slice(0, 8).join(', ')
        })
      );
    }
    appendMessage('coach', parts);
  }

  async function askCoach(question, options) {
    var text = String(question || '').trim();
    if (!text) {
      return;
    }
    if (!options || !options.silent) {
      appendMessage('user', [el('p', { class: 'msg__headline', text: text })]);
    }
    var input = $('coach-input');
    if (input) {
      input.value = '';
    }
    var videoMatch = S.videoInput(text);
    if (videoMatch) {
      await breakdown(videoMatch);
      return;
    }
    say('coach-status', 'Answering from your measurements…', 'busy');
    try {
      answerQuestion(text);
      say('coach-status', '');
    } catch (error) {
      say('coach-status', reason(error), 'bad');
    }
  }

  async function breakdown(videoInput) {
    if (state.busy.breakdown) {
      return;
    }
    state.busy.breakdown = true;
    say('coach-status', 'Reading the public watch page…', 'busy');
    try {
      var record = await extract.readWatchPage(videoInput.url, { language: pageLanguage() });
      if (!record || !record.videoId) {
        say('coach-status', 'That page had no video data.', 'bad');
        return;
      }
      var metrics = extract.computeMetrics(record);
      var baseline = null;
      if (record.channel && record.channel.id) {
        baseline = await baselineFor(record.channel.id);
      }
      var multiplier =
        baseline && baseline.median && baseline.median > 0 ? S.roundTo(record.views / baseline.median, 2) : null;
      var thumb = null;
      say('coach-status', 'Measuring the thumbnail…', 'busy');
      try {
        thumb = await measureRemoteThumbnail(record.thumbnailUrl);
      } catch (error) {
        thumb = null;
      }
      var audit = scoring.seo.audit(extract.auditInput(record, { thumbnailScore: thumb ? thumb.audit.total : 0 }));
      var keyword = (record.hashtags && record.hashtags[0]) || (record.tags && record.tags[0]) || record.title;
      var plan = S.scriptFor({
        keyword: keyword,
        engine: ai.getEngine(state.settings),
        views: record.views,
        multiplier: multiplier || 0
      });

      var parts = [
        el('p', { class: 'msg__headline', text: record.title || record.videoId }),
        el('div', { class: 'kpis' }, [
          kpi('Views', S.compactCount(record.views), metrics.ageDays === null ? 'age: No Data' : S.relativeAge(metrics.ageDays)),
          kpi('VPH', S.compactCount(Math.round(metrics.vph)), 'views per hour'),
          kpi('Engagement', metrics.views > 0 ? metrics.engagementRate.toFixed(2) + '%' : 'No Data', '(likes + comments) ÷ views'),
          kpi('Multiplier', multiplier === null ? 'No Data' : multiplier + 'x', baseline && baseline.median ? 'vs ' + S.compactCount(baseline.median) + ' median' : 'no baseline')
        ]),
        el('div', { class: 'plan__block' }, [
          el('span', { class: 'kpi__label', text: 'Why it worked' }),
          el('p', {
            class: 'muted',
            text:
              (multiplier === null
                ? 'No baseline could be measured for this channel, so VidCraft will not claim an outlier verdict. '
                : 'It runs at ' + multiplier + 'x the channel median (' + scoring.outlier.viralTier(multiplier) + ' tier) and ' + S.compactCount(Math.round(metrics.vph)) + ' views per hour. ') +
              'SEO audit: ' + audit.total + '/100 (grade ' + audit.grade + '). ' +
              (thumb ? 'Thumbnail legibility: ' + thumb.audit.total + '/100.' : 'Thumbnail could not be decoded, so legibility is No Data.')
          })
        ]),
        el('div', { class: 'plan__block' }, [
          el('span', { class: 'kpi__label', text: '5 high-CTR title rewrites' }),
          el('div', { class: 'plan__text', text: plan.titles.map(function (entry) {
            return Math.round(entry.score) + '/25 · ' + entry.title;
          }).join('\n') })
        ]),
        el('div', { class: 'plan__block' }, [
          el('span', { class: 'kpi__label', text: '5-second hooks' }),
          el('div', { class: 'plan__text', text: plan.hooks.join('\n\n') })
        ]),
        el('div', { class: 'plan__block' }, [
          el('span', { class: 'kpi__label', text: 'Full script' }),
          el('div', { class: 'plan__text', text: plan.script })
        ]),
        el('div', { class: 'plan__block' }, [
          el('span', { class: 'kpi__label', text: 'Description' }),
          el('div', { class: 'plan__text', text: plan.description })
        ]),
        el('div', { class: 'plan__block' }, [
          el('span', { class: 'kpi__label', text: 'Tags' }),
          el('div', { class: 'plan__text', text: S.tagsToText(plan.tags) })
        ]),
        el('div', { class: 'row' }, [
          el('button', {
            class: 'btn btn--sm btn--primary',
            type: 'button',
            text: 'Copy script',
            onclick: async function () {
              await copyText(plan.script);
              say('coach-status', 'Script copied.', 'ok');
            }
          }),
          el('button', {
            class: 'btn btn--sm',
            type: 'button',
            text: 'Copy tags',
            onclick: async function () {
              await copyText(S.tagsToText(plan.tags));
              say('coach-status', 'Tags copied.', 'ok');
            }
          }),
          el('button', {
            class: 'btn btn--sm btn--ghost',
            type: 'button',
            text: 'Open in Optimize',
            onclick: function () {
              state.optimize.draft = {
                title: plan.title,
                description: plan.description,
                tags: S.tagsToText(plan.tags)
              };
              state.optimize.video = record;
              state.optimize.thumbScore = thumb ? thumb.audit.total : 0;
              state.optimize.thumbAudit = thumb ? thumb.audit : null;
              setSection('optimize');
              applyDraft();
              renderWorkspace();
            }
          })
        ])
      ];
      appendMessage('coach', parts);
      say('coach-status', 'Breakdown ready.', 'ok');
    } catch (error) {
      say('coach-status', reason(error), 'bad');
    } finally {
      state.busy.breakdown = false;
    }
  }

  /* ------------------------------------------------------------------ *
   * Optimize
   * ------------------------------------------------------------------ */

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

  async function openOptimize(videoId, hint) {
    var id = S.videoInput(videoId);
    if (!id) {
      say('optimize-status', 'That is not a YouTube video reference.', 'bad');
      return;
    }
    setSection('optimize');
    say('optimize-status', 'Reading the public watch page…', 'busy');
    try {
      var record = await extract.readWatchPage(id.url, { language: pageLanguage() });
      if (!record || !record.videoId) {
        say('optimize-status', 'Nothing to optimize on that page.', 'bad');
        return;
      }
      state.optimize.video = record;
      state.optimize.thumbScore = 0;
      state.optimize.thumbAudit = null;
      state.optimize.transcript = null;
      state.optimize.draft = {
        title: record.title || '',
        description: record.description || '',
        tags: S.tagsToText(record.tags || [])
      };
      if (hint && hint.channelSubs && record.channel) {
        record.channel.subscribers = hint.channelSubs;
      }
      applyDraft();
      renderWorkspace();
      loadKeywordChips();
      say('optimize-status', 'Loaded. Edit and watch the score ring move.', 'ok');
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

  function renderWorkspace() {
    var workspace = $('optimize-workspace');
    if (workspace) {
      workspace.hidden = !state.optimize.video;
    }
    renderScore();
    renderFeedPreview();
    renderTranscript();
  }

  function currentSnapshot() {
    var video = state.optimize.video || {};
    var duration = Number(video.durationSeconds) || 0;
    return S.seoSnapshot({
      keyword: state.niche,
      title: state.optimize.draft.title,
      description: state.optimize.draft.description,
      tags: state.optimize.draft.tags,
      thumbnailScore: state.optimize.thumbScore,
      likes: video.likes,
      comments: video.comments,
      views: video.views,
      durationSeconds: duration,
      isShort: duration > 0 && duration <= 60
    });
  }

  function renderScore() {
    if (!state.optimize.video) {
      return;
    }
    var snapshot = currentSnapshot();
    var ring = $('opt-ring');
    if (ring) {
      ring.innerHTML = charts.donutGauge(snapshot.total, {
        size: 92,
        stroke: 9,
        color: snapshot.color,
        grade: snapshot.grade,
        label: 'SEO score ' + Math.round(snapshot.total) + ' of 100, grade ' + snapshot.grade
      });
    }
    var label = $('opt-score-label');
    if (label) {
      label.textContent = snapshot.grade + ' · ' + Math.round(snapshot.total) + '/100 SEO';
    }
    var tipNode = $('opt-next-tip');
    if (tipNode) {
      tipNode.textContent = snapshot.tips.length > 0 ? snapshot.tips[0].message : 'This listing is complete — ship it.';
    }

    var titleCount = $('opt-title-count');
    if (titleCount) {
      titleCount.textContent = String(state.optimize.draft.title.length) + '/100';
    }
    var tagCount = $('opt-tag-count');
    if (tagCount) {
      var tags = S.parseTagInput(state.optimize.draft.tags);
      tagCount.textContent = tags.length + (tags.length === 1 ? ' tag' : ' tags');
    }

    var partsHost = clear($('opt-parts'));
    if (partsHost) {
      snapshot.parts.forEach(function (part) {
        var ratio = part.possible > 0 ? part.earned / part.possible : 0;
        var color = ratio >= 0.8 ? '#34d399' : ratio >= 0.5 ? '#fbbf24' : '#f87171';
        partsHost.appendChild(
          el('div', { class: 'part' }, [
            el('div', { class: 'part__top' }, [
              el('span', { text: part.label }),
              el('span', { text: Math.round(part.earned) + '/' + part.possible })
            ]),
            el('div', { class: 'part__track' }, [
              el('div', { class: 'part__fill', style: 'width:' + Math.round(ratio * 100) + '%;background:' + color })
            ])
          ])
        );
      });
    }

    var tipsHost = clear($('opt-tips'));
    if (tipsHost) {
      snapshot.tips.slice(0, 4).forEach(function (tip) {
        tipsHost.appendChild(
          el('li', { class: 'tips__item tips__item--' + tip.severity }, [
            el('strong', { text: tip.id + ' · ' + Math.round(tip.pointsAvailable) + ' pts available' }),
            el('span', { text: tip.message })
          ])
        );
      });
    }
  }

  function renderFeedPreview() {
    var stage = $('feed-preview');
    if (!stage) {
      return;
    }
    var video = state.optimize.video;
    var draft = state.optimize.draft;
    var thumb =
      (video && video.thumbnailUrl) ||
      (video && video.videoId ? 'https://i.ytimg.com/vi/' + video.videoId + '/hqdefault.jpg' : '');
    var age = video && video.daysSincePublish !== null && video.daysSincePublish !== undefined ? S.relativeAge(video.daysSincePublish) : 'No Data';
    var views = video ? S.compactCount(video.views) + ' views' : 'No Data';
    stage.innerHTML = S.feedCardHtml({
      title: draft.title || 'Your title appears here',
      channelName: (state.channel && state.channel.title) || (video && video.channel && video.channel.name) || 'Your channel',
      viewsText: views,
      ageText: age,
      durationText: video && video.durationSeconds ? charts.formatDuration(video.durationSeconds) : '—',
      thumbnailUrl: thumb,
      avatarUrl: (state.channel && state.channel.avatarUrl) || '',
      mode: state.optimize.feedMode,
      theme: state.optimize.feedTheme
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
    var colour = (colorNode && colorNode.value) || '#ffffff';
    if (text) {
      thumb.appendChild(
        el('div', { class: 'thumb-overlay', style: 'color:' + (/^#[0-9a-f]{6}$/i.test(colour) ? colour : '#ffffff') }, [
          el('span', { class: 'thumb-overlay__box', text: text })
        ])
      );
    }
    var ratio = S.contrastRatio(colour, '#000000');
    say(
      'contrast-status',
      text
        ? 'Contrast on the black scrim: ' + ratio.toFixed(2) + ':1 — ' + (ratio >= 4.5 ? 'passes WCAG AA.' : 'fails AA, pick a lighter colour.')
        : 'Type overlay text to measure its contrast against the scrim.',
      text ? (ratio >= 4.5 ? 'ok' : 'bad') : ''
    );
  }

  async function loadKeywordChips() {
    var host = clear($('keyword-chips'));
    if (!host) {
      return;
    }
    var keyword = state.niche || (state.optimize.video && state.optimize.video.title) || '';
    var suggestions = [];
    try {
      var payload = await extract.fetchHtml(S.suggestUrl(keyword, language()), { language: pageLanguage() });
      suggestions = yt.parseSuggestions(payload);
    } catch (error) {
      suggestions = [];
    }
    var engine = ai.getEngine(state.settings);
    var engineTags = keyword
      ? engine.suggestTags({ keyword: keyword, existing: S.parseTagInput(state.optimize.draft.tags), limit: 12 })
      : [];
    var chips = S.keywordSuggestions({
      keyword: keyword,
      suggestions: suggestions.concat(engineTags),
      existing: state.optimize.draft.tags,
      limit: 12
    });
    if (chips.length === 0) {
      host.appendChild(el('span', { class: 'muted', text: 'No keyword suggestions for this video yet.' }));
      return;
    }
    chips.forEach(function (keyword) {
      var button = el('button', {
        class: 'chip chip--add',
        type: 'button',
        text: '+ ' + keyword
      });
      button.addEventListener('click', function () {
        var tags = S.parseTagInput(state.optimize.draft.tags);
        if (tags.length >= 500 || tags.indexOf(keyword) !== -1) {
          button.remove();
          return;
        }
        tags.push(keyword);
        state.optimize.draft.tags = S.tagsToText(tags);
        var tagsInput = $('opt-tags');
        if (tagsInput) {
          tagsInput.value = state.optimize.draft.tags;
        }
        renderScore();
        button.remove();
      });
      host.appendChild(button);
    });
  }

  async function runThumbnailAudit() {
    var video = state.optimize.video;
    if (!video) {
      return;
    }
    var button = $('btn-thumb-audit');
    if (button) {
      button.disabled = true;
    }
    try {
      var result = await measureRemoteThumbnail(
        video.thumbnailUrl || (video.videoId ? 'https://i.ytimg.com/vi/' + video.videoId + '/maxresdefault.jpg' : '')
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
          var ratio = part.possible > 0 ? part.earned / part.possible : 0;
          var color = ratio >= 0.8 ? '#34d399' : ratio >= 0.5 ? '#fbbf24' : '#f87171';
          host.appendChild(
            el('div', { class: 'part' }, [
              el('div', { class: 'part__top' }, [
                el('span', { text: part.label }),
                el('span', { text: Math.round(part.earned) + '/' + part.possible })
              ]),
              el('div', { class: 'part__track' }, [
                el('div', { class: 'part__fill', style: 'width:' + Math.round(ratio * 100) + '%;background:' + color })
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
            text: 'Sampled ' + result.measured.sampledWidth + '×' + result.measured.sampledHeight + ' px from the ' + result.measured.width + '×' + result.measured.height + ' source.'
          })
        );
      }
      renderScore();
    } catch (error) {
      say('contrast-status', reason(error), 'bad');
    } finally {
      if (button) {
        button.disabled = false;
      }
    }
  }

  function renderTranscript() {
    var host = clear($('transcript-box'));
    if (!host) {
      return;
    }
    var transcript = state.optimize.transcript;
    if (!transcript) {
      host.appendChild(emptyBox('Transcript not loaded. VidCraft reads public captions only.'));
      return;
    }
    if (!transcript.segments || transcript.segments.length === 0) {
      host.appendChild(emptyBox('No captions published for this video — No Data.'));
      return;
    }
    host.appendChild(
      el('div', { class: 'transcript__text', text: S.transcriptText(transcript.segments) })
    );
    var chapters = S.chaptersFromTranscript(transcript.segments, 4);
    if (chapters.length > 0) {
      var chipRow = el('div', { class: 'chip-row' });
      chapters.forEach(function (chapter) {
        chipRow.appendChild(el('span', { class: 'chip', text: charts.formatDuration(chapter.startSeconds) + ' ' + chapter.title }));
      });
      host.appendChild(chipRow);
    }
    host.appendChild(
      el('div', { class: 'row' }, [
        el('button', {
          class: 'btn btn--sm',
          type: 'button',
          text: 'Copy transcript',
          onclick: async function () {
            await copyText(S.transcriptText(transcript.segments, { stamps: false }));
            say('optimize-status', 'Transcript copied.', 'ok');
          }
        }),
        el('button', {
          class: 'btn btn--sm btn--ghost',
          type: 'button',
          text: 'Append chapters to description',
          onclick: function () {
            if (chapters.length === 0) {
              return;
            }
            var block = chapters
              .map(function (chapter) {
                return charts.formatDuration(chapter.startSeconds) + ' ' + chapter.title;
              })
              .join('\n');
            state.optimize.draft.description = (state.optimize.draft.description || '').trim() + '\n\nChapters\n' + block;
            var description = $('opt-description');
            if (description) {
              description.value = state.optimize.draft.description;
            }
            renderScore();
            say('optimize-status', 'Chapters appended — the description score just moved.', 'ok');
          }
        })
      ])
    );
  }

  async function loadTranscript() {
    var video = state.optimize.video;
    if (!video) {
      say('optimize-status', 'Load a video first.', 'bad');
      return;
    }
    var button = $('btn-transcript');
    if (button) {
      button.disabled = true;
    }
    say('optimize-status', 'Fetching public captions…', 'busy');
    try {
      var transcript = await extract.readTranscript(video.videoId, { language: pageLanguage() });
      state.optimize.transcript = transcript;
      renderTranscript();
      say(
        'optimize-status',
        transcript.segments.length > 0
          ? 'Transcript ready (' + transcript.segments.length + ' caption segments, ' + (transcript.language || 'unknown') + ').'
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

  /* ------------------------------------------------------------------ *
   * Settings
   * ------------------------------------------------------------------ */

  function applyTheme(theme) {
    var value = theme === 'light' ? 'light' : 'dark';
    doc.documentElement.setAttribute('data-theme', value);
    doc.body.setAttribute('data-theme', value);
    var button = $('btn-toggle-theme');
    if (button) {
      button.textContent = value === 'light' ? 'Switch to dark' : 'Switch to light';
    }
  }

  function renderEngine() {
    var chip = $('engine-chip');
    var host = $('settings-engine');
    var coachTier = $('coach-tier');
    var info;
    try {
      info = ai.describeTier(ai.getEngine(state.settings));
    } catch (error) {
      info = { tier: 'instant', label: 'Deterministic engine' };
    }
    if (chip) {
      chip.textContent = info.tier === 'instant' ? 'on-device' : 'local model';
    }
    if (coachTier) {
      coachTier.textContent = info.tier === 'instant' ? 'deterministic' : 'local model';
    }
    if (host) {
      host.textContent =
        info.tier === 'instant'
          ? 'Deterministic engine active — titles, tags, outlines and coaching are generated from your measurements with no model and no network.'
          : 'Local model detected at ' + (state.settings.localEndpoint || 'a local endpoint') + ' — VidCraft still falls back to the deterministic engine when it is unreachable.';
    }
  }

  async function renderAppInfo() {
    if (!invoke) {
      say('settings-status', 'The local bridge is unavailable in this window.', 'bad');
      return;
    }
    try {
      var info = await bridge.info();
      var version = $('settings-version');
      var platform = $('settings-platform');
      var dataDir = $('settings-data-dir');
      if (version) {
        version.textContent = info.version || S.VERSION;
      }
      if (platform) {
        platform.textContent = (info.platform || 'unknown') + ' · ' + (info.arch || 'unknown');
      }
      if (dataDir) {
        dataDir.textContent = info.data_dir || 'No Data';
      }
    } catch (error) {
      say('settings-status', reason(error), 'bad');
    }
  }

  function renderSettings() {
    var select = $('setting-language');
    if (select) {
      select.value = state.settings.language || 'en';
    }
    var endpoint = $('setting-endpoint');
    if (endpoint) {
      endpoint.value = state.settings.localEndpoint || '';
    }
    applyTheme(state.settings.theme);
    renderEngine();
    renderAppInfo();
  }

  function saveSettings() {
    var select = $('setting-language');
    var endpoint = $('setting-endpoint');
    state.settings.language = (select && select.value) || 'en';
    state.settings.localEndpoint = String((endpoint && endpoint.value) || '').trim();
    if (state.settings.localEndpoint && !/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])/.test(state.settings.localEndpoint)) {
      say('settings-status', 'The model endpoint must be on this machine (127.0.0.1, localhost or ::1).', 'bad');
      return;
    }
    saveJSON('vc:settings', state.settings);
    ai.resetEngine();
    renderEngine();
    say('settings-status', 'Saved. The local engine was reloaded.', 'ok');
  }

  function toggleTheme() {
    state.settings.theme = (state.settings.theme === 'light' ? 'dark' : 'light');
    saveJSON('vc:settings', state.settings);
    applyTheme(state.settings.theme);
    renderFeedPreview();
  }

  async function exportData() {
    var dump = {};
    ['vc:settings', 'vc:channel', 'vc:niche', 'vc:ideas:saved', 'vc:ideas:dismissed', 'vc:baselines'].forEach(function (key) {
      dump[key] = loadJSON(key, null);
    });
    var stamp = new Date().toISOString().slice(0, 10);
    var name = 'vidcraft-export-' + stamp + '.json';
    try {
      var path = await bridge.write(name, JSON.stringify(dump, null, 2));
      say('data-status', 'Exported to ' + path, 'ok');
    } catch (error) {
      say('data-status', reason(error), 'bad');
    }
  }

  async function wipeData() {
    ['vc:settings', 'vc:channel', 'vc:niche', 'vc:ideas:saved', 'vc:ideas:dismissed', 'vc:baselines'].forEach(function (key) {
      try {
        root.localStorage.removeItem(key);
      } catch (error) {
        /* ignored: storage may be unavailable */
      }
    });
    state.channel = null;
    state.channelStats = null;
    state.outliers = { rows: [], keyword: '', summary: null, at: 0 };
    state.baselines = {};
    state.optimize.video = null;
    state.optimize.transcript = null;
    state.optimize.draft = { title: '', description: '', tags: '' };
    say('data-status', 'Local data deleted. Nothing left this device.', 'ok');
    setOnboardingVisible(true);
    renderHome();
    renderOutliers();
    renderIdeas();
    renderWorkspace();
    var picker = $('optimize-picker');
    if (picker) {
      clear(picker).appendChild(el('option', { value: '', text: 'Connect a channel to list your uploads' }));
    }
  }

  /* ------------------------------------------------------------------ *
   * Navigation
   * ------------------------------------------------------------------ */

  function setSection(name) {
    if (!SECTIONS[name]) {
      return;
    }
    state.section = name;
    Array.prototype.forEach.call(doc.querySelectorAll('.nav-item'), function (button) {
      var active = button.getAttribute('data-section') === name;
      button.classList.toggle('is-active', active);
      if (active) {
        button.setAttribute('aria-current', 'page');
      } else {
        button.removeAttribute('aria-current');
      }
    });
    var gear = $('btn-settings');
    if (gear) {
      gear.setAttribute('aria-current', name === 'settings' ? 'page' : 'false');
    }
    Object.keys(SECTIONS).forEach(function (key) {
      var section = $('section-' + key);
      if (section) {
        section.hidden = key !== name;
      }
    });
    var title = $('page-title');
    var subtitle = $('page-subtitle');
    if (title) {
      title.textContent = SECTIONS[name][0];
    }
    if (subtitle) {
      subtitle.textContent = SECTIONS[name][1];
    }
    if (root.scrollTo) {
      root.scrollTo({ top: 0, behavior: 'auto' });
    }

    if (name === 'home') {
      renderHome();
    } else if (name === 'outliers') {
      renderFilters();
      renderOutliers();
      var niche = $('niche-input');
      if (niche && !niche.value) {
        niche.value = state.niche;
      }
    } else if (name === 'ideas') {
      renderIdeas();
    } else if (name === 'coach') {
      renderEngine();
    } else if (name === 'optimize') {
      renderPicker();
      renderWorkspace();
    } else if (name === 'settings') {
      renderSettings();
    }
  }

  function renderPicker() {
    var picker = $('optimize-picker');
    if (!picker) {
      return;
    }
    clear(picker);
    var videos = (state.channel && state.channel.videos) || [];
    picker.appendChild(
      el('option', {
        value: '',
        text: videos.length > 0 ? 'Pick one of your ' + videos.length + ' recent uploads' : 'Connect a channel to list your uploads'
      })
    );
    videos.forEach(function (video) {
      picker.appendChild(el('option', { value: video.videoId, text: (video.title || video.videoId).slice(0, 70) }));
    });
  }

  /* ------------------------------------------------------------------ *
   * Wiring
   * ------------------------------------------------------------------ */

  function wire() {
    doc.addEventListener('click', function (event) {
      var target = event.target && event.target.closest ? event.target.closest('[data-section]') : null;
      if (target) {
        setSection(target.getAttribute('data-section'));
      }
    });

    var connectForm = $('connect-form');
    if (connectForm) {
      connectForm.addEventListener('submit', function (event) {
        event.preventDefault();
        var input = $('channel-input');
        connect(input && input.value);
      });
    }

    var scanForm = $('scan-form');
    if (scanForm) {
      scanForm.addEventListener('submit', function (event) {
        event.preventDefault();
        scan();
      });
    }

    var coachForm = $('coach-form');
    if (coachForm) {
      coachForm.addEventListener('submit', function (event) {
        event.preventDefault();
        var input = $('coach-input');
        askCoach(input && input.value);
      });
    }

    var breakdownForm = $('breakdown-form');
    if (breakdownForm) {
      breakdownForm.addEventListener('submit', function (event) {
        event.preventDefault();
        var input = $('coach-url');
        var value = String((input && input.value) || '').trim();
        var match = S.videoInput(value);
        if (!match) {
          say('coach-status', 'Paste a YouTube video URL (watch, youtu.be or shorts).', 'bad');
          return;
        }
        appendMessage('user', [el('p', { class: 'msg__headline', text: value })]);
        breakdown(match);
      });
    }

    var optimizeForm = $('optimize-form');
    if (optimizeForm) {
      optimizeForm.addEventListener('submit', function (event) {
        event.preventDefault();
        var input = $('optimize-url');
        openOptimize(input && input.value);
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
        renderFeedPreview();
      });
    });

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
      feedMode.addEventListener('click', function (event) {
        var button = event.target.closest('[data-mode]');
        if (!button) {
          return;
        }
        state.optimize.feedMode = button.getAttribute('data-mode');
        Array.prototype.forEach.call(feedMode.querySelectorAll('.seg__btn'), function (item) {
          item.classList.toggle('is-active', item === button);
        });
        renderFeedPreview();
      });
    }

    var feedTheme = $('feed-theme');
    if (feedTheme) {
      feedTheme.addEventListener('click', function (event) {
        var button = event.target.closest('[data-theme]');
        if (!button) {
          return;
        }
        state.optimize.feedTheme = button.getAttribute('data-theme');
        Array.prototype.forEach.call(feedTheme.querySelectorAll('.seg__btn'), function (item) {
          item.classList.toggle('is-active', item === button);
        });
        renderFeedPreview();
      });
    }

    var copyTags = $('btn-copy-tags');
    if (copyTags) {
      copyTags.addEventListener('click', async function () {
        var tags = S.parseTagInput(state.optimize.draft.tags);
        if (tags.length === 0) {
          say('optimize-status', 'There are no tags to copy yet.', 'bad');
          return;
        }
        await copyText(S.tagsToText(tags));
        say('optimize-status', tags.length + ' tags copied as a comma-separated list.', 'ok');
      });
    }

    var transcriptButton = $('btn-transcript');
    if (transcriptButton) {
      transcriptButton.addEventListener('click', loadTranscript);
    }

    var thumbButton = $('btn-thumb-audit');
    if (thumbButton) {
      thumbButton.addEventListener('click', runThumbnailAudit);
    }

    var refreshIdeas = $('btn-refresh-ideas');
    if (refreshIdeas) {
      refreshIdeas.addEventListener('click', function () {
        renderIdeas();
        say('ideas-status', 'Queue rebuilt from the latest measurements.', 'ok');
      });
    }

    var saveButton = $('btn-save-settings');
    if (saveButton) {
      saveButton.addEventListener('click', saveSettings);
    }
    var themeButton = $('btn-toggle-theme');
    if (themeButton) {
      themeButton.addEventListener('click', toggleTheme);
    }
    var exportButton = $('btn-export-json');
    if (exportButton) {
      exportButton.addEventListener('click', exportData);
    }
    var wipe = $('btn-wipe');
    if (wipe) {
      wipe.addEventListener('click', wipeData);
    }
    var copyDir = $('btn-copy-datadir');
    if (copyDir) {
      copyDir.addEventListener('click', async function () {
        var node = $('settings-data-dir');
        var value = node ? node.textContent : '';
        var ok = await copyText(value);
        say('data-status', ok ? 'Folder path copied.' : 'Clipboard unavailable in this window.', ok ? 'ok' : 'bad');
      });
    }

    var railSettings = $('btn-rail-settings');
    if (railSettings) {
      railSettings.addEventListener('click', function () {
        setSection('settings');
      });
    }

    var suggestions = clear($('coach-suggestions'));
    if (suggestions) {
      [
        'What should I upload next?',
        'Shorts or long-form for my channel?',
        'Why is my click-through rate low?',
        'Give me better titles'
      ].forEach(function (question) {
        suggestions.appendChild(
          el('button', {
            class: 'chip',
            type: 'button',
            text: question,
            onclick: function () {
              var input = $('coach-input');
              if (input) {
                input.value = question;
              }
              askCoach(question);
            }
          })
        );
      });
    }
  }

  function boot() {
    applyTheme((state.settings && state.settings.theme) || 'dark');
    wire();
    renderFilters();
    renderEngine();
    renderPicker();
    renderWorkspace();
    renderHome();
    renderIdeas();
    renderOutliers();
    setSection('home');

    if (state.channel) {
      setOnboardingVisible(false);
      renderHome();
      say('home-status', 'Connected to ' + (state.channel.title || 'your channel') + ' — tap Refresh to re-measure.', 'ok');
    } else {
      setOnboardingVisible(true);
    }

    if (!invoke) {
      say('home-status', 'The local bridge is unavailable — open this build inside the VidCraft app.', 'bad');
      var connectButton = $('btn-connect');
      if (connectButton) {
        connectButton.disabled = true;
      }
    }
  }

  if (doc.readyState === 'loading') {
    doc.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
