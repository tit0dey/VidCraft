/**
 * VidCraft desktop controller (Tauri v2 shell).
 *
 * The webview has no service worker, so this file replaces the extension's
 * background worker with two things:
 *   - `VidCraftTransport`, a bridge to the Rust commands `vc_http`,
 *     `vc_fetch_bytes`, `vc_write_export` and `vc_app_info`;
 *   - an in-memory, 24h autocomplete cache plus the A-Z expansion loop.
 *
 * Everything else (scoring, parsing, storage, charts, coaching) is the exact
 * same code the browser extension runs: the vendored packages are mirrored by
 * `scripts/vendor.mjs`, so the two clients cannot drift apart.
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
  var db = root.VidCraftDb;

  var store = null;
  var settings = loadSettings();
  var suggestCache = new Map();
  var thumbState = { a: null, b: null };
  var lastPlan = { keyword: '', titles: [], tags: [], outline: null };

  var SECTIONS = {
    overview: ['Overview', 'Everything is computed on this machine.'],
    keywords: ['Keyword Lab', 'Live autocomplete breadth plus the real top-20 SERP.'],
    xray: ['Video X-Ray', 'Metrics, outlier verdict, SEO audit and thumbnail audit for one video.'],
    thumbnails: ['Thumbnails', 'Compare two candidate images on the same 100-point scale.'],
    competitors: ['Competitors', 'Track public channel baselines to judge your own outliers.'],
    coach: ['Coach', 'Deterministic plans first, a local LLM only if you run one.'],
    data: ['Data & AI', 'Your database, your exports, your engine.']
  };

  /* ------------------------------------------------------------------ *
   * Transport (Rust bridge)
   * ------------------------------------------------------------------ */

  function requireNative() {
    if (!invoke) {
      throw new Error('this build must run inside the VidCraft desktop shell');
    }
    return invoke;
  }

  root.VidCraftTransport = {
    /** GET that returns the response body as text (used for YouTube HTML). */
    fetchText: async function (url, options) {
      var result = await requireNative()('vc_http', {
        url: url,
        method: 'GET',
        body: null,
        language: (options && options.language) || 'en-US'
      });
      if (result.status < 200 || result.status >= 300) {
        throw new Error('could not load ' + url + ' (status ' + result.status + ')');
      }
      return result.body;
    },
    /** fetch()-compatible shim so the local LLM router can POST through Rust. */
    fetch: async function (url, init) {
      var options = init || {};
      var result = await requireNative()('vc_http', {
        url: url,
        method: options.method || 'GET',
        body: typeof options.body === 'string' ? options.body : null,
        language: 'en-US'
      });
      return {
        ok: result.status >= 200 && result.status < 300,
        status: result.status,
        headers: { get: function (name) { return String(name).toLowerCase() === 'content-type' ? result.content_type : null; } },
        text: async function () { return result.body; },
        json: async function () { return JSON.parse(result.body); }
      };
    }
  };

  /* ------------------------------------------------------------------ *
   * Helpers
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
      } else if (key === 'svg') {
        node.innerHTML = String(value);
      } else if (key.indexOf('on') === 0 && typeof value === 'function') {
        node.addEventListener(key.slice(2), value);
      } else {
        node.setAttribute(key, String(value));
      }
    });
    (children || []).forEach(function (child) {
      if (child === null || child === undefined) {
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

  function say(node, message, kind) {
    if (!node) {
      return;
    }
    node.textContent = message;
    node.className = kind === 'bad' ? 'vc-badge vc-badge--bad' : kind === 'good' ? 'vc-badge vc-badge--good' : 'vc-faint';
  }

  function getStore() {
    if (!store) {
      store = db.createAutoStore({ name: 'vidcraft' });
    }
    return store;
  }

  function loadSettings() {
    try {
      var raw = root.localStorage.getItem('vc:settings');
      return raw ? JSON.parse(raw) : {};
    } catch (error) {
      return {};
    }
  }

  function saveSettings(patch) {
    settings = Object.assign({}, settings, patch);
    try {
      root.localStorage.setItem('vc:settings', JSON.stringify(settings));
    } catch (error) {
      // A locked-down webview can refuse storage; the session keeps working.
    }
    ai.resetEngine();
    renderEngine();
  }

  function emptyRow(table, columns, message) {
    var body = clear(table.querySelector('tbody'));
    var row = doc.createElement('tr');
    var cell = doc.createElement('td');
    cell.colSpan = columns;
    cell.className = 'vc-empty';
    cell.textContent = message;
    row.appendChild(cell);
    body.appendChild(row);
  }

  async function copy(text) {
    try {
      await root.navigator.clipboard.writeText(text);
    } catch (error) {
      var helper = doc.createElement('textarea');
      helper.value = text;
      doc.body.appendChild(helper);
      helper.select();
      doc.execCommand('copy');
      doc.body.removeChild(helper);
    }
  }

  function verdictKind(verdict) {
    if (verdict === 'Goldmine') {
      return 'goldmine';
    }
    if (verdict === 'Worth Targeting') {
      return 'worth';
    }
    if (verdict === 'Crowded') {
      return 'crowded';
    }
    if (verdict === 'Avoid') {
      return 'avoid';
    }
    return 'neutral';
  }

  /* ------------------------------------------------------------------ *
   * Autocomplete (Rust fetch + session cache)
   * ------------------------------------------------------------------ */

  async function suggest(query, language) {
    var term = String(query || '').trim().toLowerCase();
    if (!term) {
      return [];
    }
    var lang = language || settings.suggestionLanguage || 'en';
    var key = lang + '|' + term;
    var cached = suggestCache.get(key);
    var ttl = 24 * 60 * 60 * 1000;
    if (cached && Date.now() - cached.at < ttl) {
      return cached.value;
    }
    var body = await root.VidCraftTransport.fetchText(yt.suggestUrl(term, lang), { language: lang });
    var value = yt.parseSuggestions(body);
    suggestCache.set(key, { at: Date.now(), value: value });
    return value;
  }

  async function expand(seed, letters) {
    var term = String(seed || '').trim();
    var list = (letters || 'abcdefghijklmnopqrstuvwxyz').split('');
    var concurrency = 6;
    var seen = Object.create(null);
    var suggestions = [];
    var lettersWithResults = 0;
    var byLetter = Object.create(null);

    for (var start = 0; start < list.length; start += concurrency) {
      var slice = list.slice(start, start + concurrency);
      var batches = await Promise.all(
        slice.map(async function (letter) {
          try {
            return { letter: letter, phrases: await suggest(term + ' ' + letter) };
          } catch (error) {
            return { letter: letter, phrases: [] };
          }
        })
      );
      batches.forEach(function (batch) {
        var kept = [];
        batch.phrases.forEach(function (phrase) {
          var clean = String(phrase || '').trim();
          var key = clean.toLowerCase();
          if (!clean || seen[key]) {
            return;
          }
          seen[key] = true;
          kept.push(clean);
          suggestions.push(clean);
        });
        byLetter[batch.letter] = kept;
        if (kept.length > 0) {
          lettersWithResults += 1;
        }
      });
    }

    var base = [];
    try {
      base = await suggest(term);
    } catch (error) {
      base = [];
    }
    base.forEach(function (phrase) {
      var clean = String(phrase || '').trim();
      var key = clean.toLowerCase();
      if (clean && !seen[key]) {
        seen[key] = true;
        suggestions.push(clean);
      }
    });

    return {
      seed: term,
      suggestions: suggestions,
      lettersWithResults: lettersWithResults,
      lettersRequested: list.length,
      byLetter: byLetter,
      base: base
    };
  }

  /* ------------------------------------------------------------------ *
   * Navigation
   * ------------------------------------------------------------------ */

  function selectSection(name) {
    Array.prototype.forEach.call(doc.querySelectorAll('.vc-nav-item'), function (button) {
      button.classList.toggle('is-active', button.getAttribute('data-section') === name);
    });
    Object.keys(SECTIONS).forEach(function (key) {
      var section = $('section-' + key);
      if (section) {
        section.hidden = key !== name;
      }
    });
    $('page-title').textContent = SECTIONS[name][0];
    $('page-subtitle').textContent = SECTIONS[name][1];
    if (name === 'overview') {
      renderOverview();
    } else if (name === 'keywords') {
      renderKeywords();
    } else if (name === 'competitors') {
      renderCompetitors();
    } else if (name === 'data') {
      renderData();
    }
  }

  /* ------------------------------------------------------------------ *
   * Overview
   * ------------------------------------------------------------------ */

  async function renderOverview() {
    var stats = await getStore().stats();
    var kpis = clear($('overview-kpis'));
    [
      ['Videos', stats.videos],
      ['Keywords', stats.keywords],
      ['Channels', stats.competitors],
      ['Ideas', stats.ideas]
    ].forEach(function (pair) {
      kpis.appendChild(
        el('div', { class: 'vc-card' }, [
          el('div', { class: 'vc-metric' }, [
            el('span', { class: 'vc-metric__value', text: String(pair[1]) }),
            el('span', { class: 'vc-metric__label', text: pair[0] })
          ])
        ])
      );
    });

    var videos = await getStore().query('videos');
    var table = $('videos-table');
    if (videos.length === 0) {
      emptyRow(table, 6, 'No videos yet. Run a Video X-Ray to start tracking.');
      return;
    }
    var body = clear(table.querySelector('tbody'));
    videos.slice(0, 60).forEach(function (video) {
      body.appendChild(
        el('tr', null, [
          el('td', { class: 'vc-table__title', title: video.title || '' }, [
            el('a', {
              href: 'https://www.youtube.com/watch?v=' + video.videoId,
              target: '_blank',
              rel: 'noopener',
              text: video.title || video.videoId
            })
          ]),
          el('td', { class: 'vc-table__num', text: charts.formatCount(video.views) }),
          el('td', { class: 'vc-table__num', text: video.vph ? charts.formatCount(video.vph) : '—' }),
          el('td', { class: 'vc-table__num', text: video.seoScore === null || video.seoScore === undefined ? '—' : video.seoScore }),
          el('td', null, [
            video.outlierMultiplier
              ? charts.badge(video.outlierMultiplier + 'x', video.outlierMultiplier >= 6 ? 'viral' : video.outlierMultiplier >= 2 ? 'strong' : 'neutral')
              : el('span', { class: 'vc-faint', text: '—' })
          ]),
          el('td', { class: 'vc-faint vc-mono', text: (video.createdAt || '').slice(0, 10) })
        ])
      );
    });
  }

  /* ------------------------------------------------------------------ *
   * Keyword Lab
   * ------------------------------------------------------------------ */

  async function renderKeywords() {
    var rows = await getStore().query('keywords');
    var table = $('keywords-table');
    if (rows.length === 0) {
      emptyRow(table, 5, 'No keywords yet.');
      return;
    }
    var body = clear(table.querySelector('tbody'));
    rows.slice(0, 80).forEach(function (row) {
      body.appendChild(
        el('tr', null, [
          el('td', { class: 'vc-table__title', text: row.keyword }),
          el('td', { class: 'vc-table__num', text: row.demand }),
          el('td', { class: 'vc-table__num', text: row.competition }),
          el('td', { class: 'vc-table__num', text: row.opportunity }),
          el('td', null, [charts.badge(row.verdict || 'No Data', verdictKind(row.verdict))])
        ])
      );
    });
  }

  async function verifyChannelSubs(items, limit) {
    var subs = {};
    var ids = [];
    items.forEach(function (item) {
      var id = item.channel && item.channel.id;
      if (id && ids.indexOf(id) === -1 && ids.length < (limit || 3)) {
        ids.push(id);
      }
    });
    await Promise.all(
      ids.map(async function (channelId) {
        try {
          var page = await extract.readChannelPage('https://www.youtube.com/channel/' + channelId);
          if (page && typeof page.subscribers === 'number') {
            subs[channelId] = page.subscribers;
          }
        } catch (error) {
          // Unverified channels stay out of the competition sample.
        }
      })
    );
    return subs;
  }

  async function analyzeKeyword(seed) {
    var term = String(seed || '').trim();
    var statusNode = $('keyword-status');
    if (!term) {
      say(statusNode, 'Enter a keyword first.', 'bad');
      return;
    }
    var button = $('btn-analyze');
    button.disabled = true;
    say(statusNode, 'Reading the live SERP…');
    try {
      var items = await extract.readSearchPage(term);
      if (items.length === 0) {
        throw new Error('YouTube returned no results for this query');
      }
      say(statusNode, 'Verifying channel authority…');
      var subs = await verifyChannelSubs(items, 3);
      var stats = extract.buildSerpStats(items.map(extract.itemFromSearchResult), subs);

      say(statusNode, 'Expanding autocomplete A–Z…');
      var expansion = await expand(term);
      var score = scoring.keyword.score(expansion.suggestions.length, expansion.lettersWithResults, stats);

      await getStore().put('keywords', {
        keyword: term.toLowerCase(),
        seed: term,
        demand: score.demand,
        competition: score.competition,
        opportunity: score.opportunity,
        ease: score.ease,
        verdict: score.verdict,
        suggestionCount: expansion.suggestions.length,
        lettersWithResults: expansion.lettersWithResults,
        medianTopViews: scoring.metrics.median(stats.topViews),
        medianVph: scoring.metrics.median(stats.topVph),
        smallChannelCount: stats.smallChannelCount,
        totalResults: stats.totalResults
      });

      $('keyword-card').hidden = false;
      $('keyword-card-title').textContent = 'Opportunity · ' + term;
      $('keyword-card-score').textContent = score.opportunity + '/100';
      var body = clear($('keyword-card-body'));
      body.appendChild(
        el('div', { class: 'vc-row', style: 'flex-wrap:wrap;gap:14px;align-items:center' }, [
          el('div', { svg: charts.donutGauge(score.opportunity, { label: 'Opportunity' }) }),
          el('div', { class: 'vc-stack', style: 'flex:1;min-width:260px' }, [
            el('div', { svg: charts.barChart([
              { label: 'Demand', value: score.demand, color: '#22d3ee' },
              { label: 'Competition', value: score.competition, color: '#f87171' },
              { label: 'Ease', value: score.ease, color: '#34d399' }
            ], { width: 420, label: 'Demand vs competition' }) })
          ]),
          el('div', { class: 'vc-stack', style: 'max-width:280px' }, [
            charts.badge(score.verdict, verdictKind(score.verdict)),
            el('span', { class: 'vc-faint', text: expansion.suggestions.length + ' phrases · ' + expansion.lettersWithResults + '/' + expansion.lettersRequested + ' letters' }),
            el('span', { class: 'vc-faint', text: 'Median top views ' + charts.formatCount(scoring.metrics.median(stats.topViews)) }),
            el('span', { class: 'vc-faint', text: 'Small channels in top 20: ' + stats.smallChannelCount + (stats.totalResults ? ' of ' + stats.totalResults + ' verified' : '') })
          ])
        ])
      );
      body.appendChild(
        el('div', { class: 'vc-chips' }, expansion.suggestions.slice(0, 24).map(function (phrase) {
          return el('button', {
            class: 'vc-btn vc-btn--sm vc-btn--ghost',
            type: 'button',
            text: phrase,
            onclick: function () {
              copy(phrase);
              say(statusNode, 'Copied “' + phrase + '”', 'good');
            }
          });
        }))
      );
      say(statusNode, 'Scored from observed signals only and saved locally.', 'good');
      renderKeywords();
    } catch (error) {
      say(statusNode, 'Analysis failed: ' + (error && error.message), 'bad');
    } finally {
      button.disabled = false;
    }
  }

  /* ------------------------------------------------------------------ *
   * Video X-Ray
   * ------------------------------------------------------------------ */

  async function measureRemoteThumbnail(url) {
    var result = await requireNative()('vc_fetch_bytes', { url: url });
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

  async function channelMedianFor(channel) {
    if (!channel || !channel.id) {
      return { available: false };
    }
    try {
      var page = await extract.readChannelPage('https://www.youtube.com/channel/' + channel.id + '/videos');
      var views = page.videos.map(function (video) { return Number(video.views) || 0; }).filter(function (value) { return value > 0; });
      if (views.length < 3) {
        return { available: false, sampleSize: views.length };
      }
      return { available: true, medianViews: scoring.metrics.median(views), sampleSize: views.length };
    } catch (error) {
      return { available: false, error: String(error && error.message) };
    }
  }

  async function runXray(input) {
    var statusNode = $('xray-status');
    var value = String(input || '').trim();
    if (!value) {
      say(statusNode, 'Paste a video URL or ID first.', 'bad');
      return;
    }
    var button = $('btn-xray');
    button.disabled = true;
    say(statusNode, 'Reading the public watch page…');
    try {
      var videoId = yt.resolveVideoId(value);
      var url = /^https?:\/\//.test(value) ? value : 'https://www.youtube.com/watch?v=' + (videoId || value);
      var record = await extract.readWatchPage(url);
      var metrics = extract.computeMetrics(record);

      say(statusNode, 'Measuring the thumbnail…');
      var thumb = null;
      if (record.thumbnailUrl) {
        try {
          thumb = await measureRemoteThumbnail(record.thumbnailUrl);
        } catch (error) {
          thumb = null;
        }
      }

      say(statusNode, 'Comparing against the channel baseline…');
      var baseline = await channelMedianFor(record.channel);
      var audit = scoring.seo.audit(
        extract.auditInput(record, { thumbnailScore: thumb ? thumb.audit.total : 0 })
      );
      var outlier = null;
      if (baseline.available) {
        outlier = scoring.outlier.verdict(record.views, baseline.medianViews, metrics.ageDays === null ? 0 : metrics.ageDays);
      }

      await getStore().put('videos', {
        videoId: record.videoId,
        title: record.title,
        channelId: record.channel.id,
        channelName: record.channel.name,
        views: record.views,
        likes: record.likes,
        comments: record.comments,
        durationSeconds: record.durationSeconds,
        publishDate: record.publishDate,
        daysSincePublish: record.daysSincePublish,
        tags: record.tags,
        hashtags: record.hashtags,
        thumbnailUrl: record.thumbnailUrl,
        source: 'desktop',
        vph: metrics.vph,
        seoScore: audit.total,
        thumbnailScore: thumb ? thumb.audit.total : null,
        outlierMultiplier: outlier ? outlier.multiplier : null
      });

      var wrap = clear($('xray-body'));
      wrap.appendChild(
        el('div', { class: 'vc-card vc-stack' }, [
          el('div', { class: 'vc-card__head' }, [
            el('h2', { class: 'vc-card__title', text: record.title || record.videoId }),
            charts.badge(audit.grade + ' · ' + audit.total + '/100', audit.total >= 80 ? 'good' : audit.total >= 65 ? 'worth' : 'bad')
          ]),
          el('div', { class: 'vc-row', style: 'flex-wrap:wrap;gap:18px' }, [
            kpi('Views', charts.formatCount(record.views)),
            kpi('VPH', charts.formatCount(Math.round(metrics.vph))),
            kpi('Engagement', (metrics.engagementRate || 0).toFixed(2) + '%'),
            kpi('Age', metrics.ageDays === null ? 'unknown' : metrics.ageDays + 'd'),
            kpi('Outlier', outlier ? outlier.multiplier + 'x' : 'n/a')
          ]),
          outlier
            ? el('p', { class: 'vc-faint', style: 'margin:0', text:
                'Channel median ' + charts.formatCount(baseline.medianViews) + ' views over ' + baseline.sampleSize +
                ' recent uploads. Multiplier ' + outlier.multiplier + 'x, tier ' + outlier.tier + '.'
              })
            : el('p', { class: 'vc-faint', style: 'margin:0', text: baseline.error || 'Not enough public uploads to build a channel baseline.' })
        ])
      );

      var seoCard = el('div', { class: 'vc-card vc-stack' }, [
        el('div', { class: 'vc-card__head' }, [
          el('h2', { class: 'vc-card__title', text: 'SEO audit' }),
          el('span', { class: 'vc-mono', text: audit.total + '/100' })
        ]),
        el('div', { svg: charts.scoreBreakdown(audit.parts) }),
        el('ul', { class: 'vc-list' }, audit.tips.slice(0, 4).map(function (tip) {
          return el('li', { text: tip.message });
        }))
      ]);
      wrap.appendChild(seoCard);

      if (thumb) {
        wrap.appendChild(
          el('div', { class: 'vc-card vc-stack' }, [
            el('div', { class: 'vc-card__head' }, [
              el('h2', { class: 'vc-card__title', text: 'Thumbnail audit' }),
              charts.badge(thumb.audit.grade, thumb.audit.total >= 80 ? 'good' : thumb.audit.total >= 65 ? 'worth' : 'bad')
            ]),
            el('div', { class: 'vc-row', style: 'gap:14px;align-items:center' }, [
              el('div', { svg: charts.donutGauge(thumb.audit.total, { grade: thumb.audit.grade, size: 78 }) }),
              el('div', { class: 'vc-stack', style: 'gap:2px;flex:1' }, [
                el('span', { class: 'vc-faint', text: thumb.measured.width + '×' + thumb.measured.height + ' · contrast ' + thumb.measured.lumaStddev }),
                el('span', { class: 'vc-faint', text: 'colours ' + thumb.measured.colorCount + ' · text ≈ ' + Math.round(thumb.measured.textAreaRatio * 100) + '%' })
              ])
            ]),
            el('ul', { class: 'vc-list' }, thumb.audit.tips.slice(0, 3).map(function (tip) {
              return el('li', { text: tip.message });
            }))
          ])
        );
      }

      var plan = ai.coach(
        { record: record, metrics: metrics, audit: audit, thumbnailAudit: thumb ? thumb.audit : null, outlier: outlier },
        settings
      );
      wrap.appendChild(
        el('div', { class: 'vc-card vc-stack' }, [
          el('div', { class: 'vc-card__head' }, [el('h2', { class: 'vc-card__title', text: 'Coach plan' })]),
          el('p', { style: 'margin:0;font-size:12px', text: plan.headline }),
          el('ul', { class: 'vc-list' }, plan.actions.slice(0, 5).map(function (action) {
            return el('li', { text: action.title + ' — ' + action.how });
          }))
        ])
      );

      say(statusNode, 'X-Ray complete and saved locally.', 'good');
      renderOverview();
    } catch (error) {
      say(statusNode, 'X-Ray failed: ' + (error && error.message), 'bad');
    } finally {
      button.disabled = false;
    }
  }

  function kpi(label, value) {
    return el('div', { class: 'vc-stack', style: 'gap:0' }, [
      el('span', { class: 'vc-metric__label', text: label }),
      el('span', { class: 'vc-metric__value', style: 'font-size:17px', text: value })
    ]);
  }

  /* ------------------------------------------------------------------ *
   * Thumbnails
   * ------------------------------------------------------------------ */

  async function onThumbFile(slot, input) {
    var file = input.files && input.files[0];
    if (!file) {
      return;
    }
    var preview = $(slot === 'a' ? 'thumb-a-preview' : 'thumb-b-preview');
    preview.src = URL.createObjectURL(file);
    preview.hidden = false;
    try {
      var measured = await extract.measureThumbnail(file);
      var audit = scoring.thumbnail.audit({
        width: measured.width,
        height: measured.height,
        meanLuma: measured.meanLuma,
        lumaStddev: measured.lumaStddev,
        colorCount: measured.colorCount,
        edgeDensity: measured.edgeDensity,
        textAreaRatio: measured.textAreaRatio
      });
      thumbState[slot] = { measured: measured, audit: audit };
      await getStore().put('thumbnails', {
        videoId: '',
        label: slot.toUpperCase(),
        width: measured.width,
        height: measured.height,
        meanLuma: measured.meanLuma,
        lumaStddev: measured.lumaStddev,
        colorCount: measured.colorCount,
        edgeDensity: measured.edgeDensity,
        textAreaRatio: measured.textAreaRatio,
        total: audit.total,
        grade: audit.grade,
        createdAt: new Date().toISOString()
      });
      renderThumbCompare();
    } catch (error) {
      $('thumb-verdict').textContent = 'Could not read that image: ' + error.message;
    }
  }

  function renderThumbCompare() {
    var wrap = clear($('thumb-compare'));
    ['a', 'b'].forEach(function (slot) {
      var value = thumbState[slot];
      if (!value) {
        return;
      }
      wrap.appendChild(
        el('div', { class: 'vc-card vc-stack' }, [
          el('div', { class: 'vc-card__head' }, [
            el('h2', { class: 'vc-card__title', text: 'Option ' + slot.toUpperCase() }),
            charts.badge(value.audit.grade, value.audit.total >= 80 ? 'good' : value.audit.total >= 65 ? 'worth' : 'bad')
          ]),
          el('div', { class: 'vc-row', style: 'gap:14px;align-items:center' }, [
            el('div', { svg: charts.donutGauge(value.audit.total, { grade: value.audit.grade, size: 78 }) }),
            el('div', { class: 'vc-stack', style: 'gap:2px;flex:1' }, [
              el('span', { class: 'vc-faint', text: value.measured.width + '×' + value.measured.height }),
              el('span', { class: 'vc-faint', text: 'contrast ' + value.measured.lumaStddev + ' · colours ' + value.measured.colorCount }),
              el('span', { class: 'vc-faint', text: 'text ≈ ' + Math.round(value.measured.textAreaRatio * 100) + '%' })
            ])
          ]),
          el('ul', { class: 'vc-list' }, value.audit.tips.slice(0, 2).map(function (tip) {
            return el('li', { text: tip.message });
          }))
        ])
      );
    });
    var verdict = $('thumb-verdict');
    if (thumbState.a && thumbState.b) {
      var diff = thumbState.a.audit.total - thumbState.b.audit.total;
      verdict.textContent = Math.abs(diff) < 1
        ? 'Both options score ' + thumbState.a.audit.total + '/100 — decide on subject clarity.'
        : 'Option ' + (diff > 0 ? 'A' : 'B') + ' wins by ' + Math.abs(Math.round(diff * 10) / 10) +
          ' points on legibility and composition (not click-through rate, which only YouTube can measure).';
    }
  }

  /* ------------------------------------------------------------------ *
   * Competitors
   * ------------------------------------------------------------------ */

  async function renderCompetitors() {
    var rows = await getStore().query('competitors');
    var table = $('competitors-table');
    if (rows.length === 0) {
      emptyRow(table, 5, 'No channels tracked yet.');
      return;
    }
    var body = clear(table.querySelector('tbody'));
    rows.forEach(function (row) {
      body.appendChild(
        el('tr', null, [
          el('td', { class: 'vc-table__title' }, [
            el('a', {
              href: 'https://www.youtube.com/channel/' + row.channelId,
              target: '_blank',
              rel: 'noopener',
              text: row.name || row.handle || row.channelId
            })
          ]),
          el('td', { class: 'vc-table__num', text: charts.formatCount(row.subscribers) }),
          el('td', { class: 'vc-table__num', text: charts.formatCount(row.medianViews) }),
          el('td', { class: 'vc-table__num', text: charts.formatCount(row.medianVph) }),
          el('td', { class: 'vc-table__num', text: String(row.uploadsPer28d || 0) })
        ])
      );
    });
  }

  async function addCompetitor(handle) {
    var statusNode = $('competitor-status');
    var value = String(handle || '').trim();
    if (!value) {
      say(statusNode, 'Enter a handle or URL.', 'bad');
      return;
    }
    say(statusNode, 'Reading the channel page…');
    try {
      var page = await extract.readChannelPage(value);
      if (!page || page.videos.length === 0) {
        throw new Error('no public videos found on that channel');
      }
      var views = page.videos.map(function (video) { return Number(video.views) || 0; }).filter(function (v) { return v > 0; });
      var vphs = page.videos
        .filter(function (video) { return video.daysSincePublish !== null && video.daysSincePublish !== undefined; })
        .map(function (video) { return scoring.metrics.vph(video.views, Math.max(1, video.daysSincePublish * 24)); });
      await getStore().put('competitors', {
        channelId: page.channelId || value,
        name: page.title || value,
        handle: page.handle || '',
        subscribers: page.subscribers || 0,
        videoCount: page.videoCount || page.videos.length,
        medianViews: scoring.metrics.median(views),
        medianVph: scoring.metrics.median(vphs),
        uploadsPer28d: page.videos.filter(function (v) { return v.daysSincePublish !== null && v.daysSincePublish <= 28; }).length,
        cadenceScore: scoring.metrics.uploadCadence(page.videos.map(function (v) { return v.daysSincePublish || 0; })).cadenceScore
      });
      say(statusNode, 'Tracking ' + (page.title || value) + '.', 'good');
      renderCompetitors();
    } catch (error) {
      say(statusNode, 'Could not track that channel: ' + (error && error.message), 'bad');
    }
  }

  /* ------------------------------------------------------------------ *
   * Coach
   * ------------------------------------------------------------------ */

  function buildPlan() {
    var keyword = String($('coach-input').value || '').trim();
    if (!keyword) {
      $('coach-source').textContent = 'Enter a topic first.';
      return;
    }
    var context = { keyword: keyword };
    lastPlan.keyword = keyword;
    lastPlan.titles = ai.titleIdeas(context, settings);
    lastPlan.tags = ai.tagIdeas(context, settings);
    lastPlan.outline = ai.outline(context, settings);

    $('coach-card').hidden = false;
    var titleWrap = clear($('coach-titles'));
    lastPlan.titles.forEach(function (idea) {
      titleWrap.appendChild(
        el('div', { class: 'vc-row', style: 'justify-content:space-between;gap:10px' }, [
          el('span', { style: 'font-size:12.5px', text: idea.title }),
          el('div', { class: 'vc-row', style: 'gap:6px' }, [
            charts.badge(idea.score + '/25', idea.score >= 20 ? 'good' : idea.score >= 14 ? 'worth' : 'neutral'),
            el('button', {
              class: 'vc-btn vc-btn--sm vc-btn--ghost',
              type: 'button',
              text: 'Copy',
              onclick: function () { copy(idea.title); }
            })
          ])
        ])
      );
    });

    var tagWrap = clear($('coach-tags'));
    lastPlan.tags.forEach(function (tag) {
      tagWrap.appendChild(el('button', {
        class: 'vc-btn vc-btn--sm vc-btn--ghost',
        type: 'button',
        text: tag,
        onclick: function () { copy(tag); }
      }));
    });

    $('coach-outline').textContent = lastPlan.outline.text;
    $('coach-source').textContent = 'Instant Coach produced this plan locally — ' + lastPlan.titles.length + ' scored titles.';
  }

  async function askModel() {
    var keyword = String($('coach-input').value || '').trim() || lastPlan.keyword;
    var output = $('model-output');
    output.hidden = false;
    clear(output).appendChild(el('div', { class: 'vc-skeleton', style: 'height:56px' }));
    var engine = ai.getEngine(settings);
    if (!engine.canGenerate) {
      var plan = ai.coach({ keyword: keyword }, settings);
      clear(output).appendChild(
        el('div', { class: 'vc-stack' }, [
          el('span', { class: 'vc-badge', text: 'Instant Coach' }),
          el('p', { style: 'margin:0;font-size:12px', text: plan.headline }),
          el('ul', { class: 'vc-list' }, plan.actions.slice(0, 4).map(function (action) {
            return el('li', { text: action.title + ' — ' + action.how });
          }))
        ])
      );
      $('coach-source').textContent = 'No generative model reachable, so the deterministic coach answered. Start Ollama to enable free local generation.';
      return;
    }
    try {
      var result = await ai.run('rewrite', { keyword: keyword }, { settings: settings });
      clear(output).appendChild(el('pre', { class: 'vc-model-output__text', text: result.text || JSON.stringify(result.coach, null, 2) }));
      $('coach-source').textContent = 'Answered by ' + ai.TIER_LABELS[result.source] + ' · on-device';
    } catch (error) {
      clear(output).appendChild(el('p', { class: 'vc-badge vc-badge--bad', text: 'Model error: ' + error.message }));
    }
  }

  async function saveIdea() {
    if (lastPlan.titles.length === 0) {
      return;
    }
    var best = lastPlan.titles[0];
    await getStore().put('ideas', {
      keyword: lastPlan.keyword,
      title: best.title,
      angle: 'coach',
      score: best.score,
      status: 'backlog',
      notes: lastPlan.tags.slice(0, 5).join(', ')
    });
    $('coach-source').textContent = 'Saved “' + best.title + '” to your backlog.';
    renderOverview();
  }

  /* ------------------------------------------------------------------ *
   * Data & AI
   * ------------------------------------------------------------------ */

  function renderEngine() {
    var engine = ai.getEngine(settings);
    var badge = $('engine-badge');
    badge.textContent = ai.describeTier(engine).label;
    badge.className = 'vc-badge vc-badge--' + (engine.canGenerate ? 'good' : 'neutral');
  }

  async function renderData() {
    renderEngine();
    var engine = ai.getEngine(settings);
    var info = ai.describeTier(engine);
    var detail = clear($('engine-detail'));
    detail.appendChild(el('div', { class: 'vc-row' }, [charts.badge(info.label, info.canGenerate ? 'good' : 'neutral')]));
    detail.appendChild(
      el('p', { class: 'vc-faint', style: 'margin:0;font-size:11.5px', text:
        'Built-in model: ' + (info.capabilities.builtinAi ? info.capabilities.builtinStatus : 'not available') +
        ' · WebGPU: ' + (info.capabilities.webgpu ? 'available' : 'not available') +
        ' · Local server: ' + (info.capabilities.localRuntime ? info.capabilities.localRuntimeEndpoint : 'not configured')
      })
    );
    $('ai-tier').value = settings.aiTier || 'auto';
    $('local-endpoint').value = settings.localEndpoint || '';
    $('local-model').value = settings.localModel || 'llama3.2';
    $('set-language').value = settings.suggestionLanguage || 'en';
  }

  async function exportFile(name, contents, mime) {
    if (invoke) {
      var path = await invoke('vc_write_export', { name: name, contents: contents });
      say($('data-status'), 'Saved ' + name + ' to ' + path, 'good');
      return;
    }
    var blob = new Blob([contents], { type: mime || 'text/plain' });
    var link = doc.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = name;
    link.click();
    URL.revokeObjectURL(link.href);
    say($('data-status'), 'Downloaded ' + name, 'good');
  }

  /* ------------------------------------------------------------------ *
   * Wiring
   * ------------------------------------------------------------------ */

  async function init() {
    Array.prototype.forEach.call(doc.querySelectorAll('.vc-nav-item'), function (button) {
      button.addEventListener('click', function () {
        selectSection(button.getAttribute('data-section'));
      });
    });

    if (invoke) {
      try {
        var info = await invoke('vc_app_info');
        $('app-version').textContent = 'v' + info.version;
        $('app-platform').textContent = info.platform;
        $('app-storage').textContent = info.data_dir;
      } catch (error) {
        $('app-platform').textContent = 'native bridge unavailable';
      }
    } else {
      $('app-platform').textContent = 'browser preview';
    }

    renderEngine();
    await renderOverview();

    $('btn-refresh').addEventListener('click', function () {
      renderOverview();
      renderKeywords();
      renderCompetitors();
    });

    $('keyword-form').addEventListener('submit', function (event) {
      event.preventDefault();
      analyzeKeyword($('keyword-input').value);
    });

    $('xray-form').addEventListener('submit', function (event) {
      event.preventDefault();
      runXray($('xray-input').value);
    });

    $('thumb-a').addEventListener('change', function (event) {
      onThumbFile('a', event.currentTarget);
    });
    $('thumb-b').addEventListener('change', function (event) {
      onThumbFile('b', event.currentTarget);
    });

    $('competitor-form').addEventListener('submit', function (event) {
      event.preventDefault();
      addCompetitor($('competitor-input').value);
    });

    $('btn-coach').addEventListener('click', buildPlan);
    $('btn-ask-model').addEventListener('click', askModel);
    $('btn-save-idea').addEventListener('click', saveIdea);
    $('btn-copy-outline').addEventListener('click', function () {
      if (lastPlan.outline) {
        copy(lastPlan.outline.text);
        $('coach-source').textContent = 'Outline copied.';
      }
    });

    $('btn-export-videos').addEventListener('click', async function () {
      await exportFile('vidcraft-videos.csv', (await getStore().exportCsv('videos')).content, 'text/csv');
    });
    $('btn-export-keywords').addEventListener('click', async function () {
      await exportFile('vidcraft-keywords.csv', (await getStore().exportCsv('keywords')).content, 'text/csv');
    });
    $('btn-export-competitors').addEventListener('click', async function () {
      await exportFile('vidcraft-competitors.csv', (await getStore().exportCsv('competitors')).content, 'text/csv');
    });
    $('btn-export-json').addEventListener('click', async function () {
      var payload = await getStore().exportJson();
      await exportFile('vidcraft-export-' + new Date().toISOString().slice(0, 10) + '.json', JSON.stringify(payload, null, 2), 'application/json');
    });
    $('import-json').addEventListener('change', async function (event) {
      var file = event.currentTarget.files && event.currentTarget.files[0];
      if (!file) {
        return;
      }
      try {
        var report = await getStore().importJson(await file.text());
        say($('data-status'), 'Imported ' + report.imported + ' records.', 'good');
        renderOverview();
      } catch (error) {
        say($('data-status'), 'Import failed: ' + error.message, 'bad');
      }
    });
    $('btn-wipe').addEventListener('click', async function () {
      if (!root.confirm('Delete every video, keyword, idea, thumbnail audit and competitor stored by VidCraft?')) {
        return;
      }
      var names = getStore().stores;
      for (var i = 0; i < names.length; i += 1) {
        await getStore().clear(names[i]);
      }
      say($('data-status'), 'All local data deleted.', 'good');
      renderOverview();
      renderKeywords();
      renderCompetitors();
    });

    $('ai-tier').addEventListener('change', function (event) {
      saveSettings({ aiTier: event.currentTarget.value });
      renderData();
    });
    $('local-endpoint').addEventListener('change', function (event) {
      saveSettings({ localEndpoint: event.currentTarget.value.trim() });
      renderData();
    });
    $('local-model').addEventListener('change', function (event) {
      saveSettings({ localModel: event.currentTarget.value.trim() });
      renderData();
    });
    $('set-language').addEventListener('change', function (event) {
      saveSettings({ suggestionLanguage: event.currentTarget.value });
      suggestCache.clear();
    });
  }

  root.VidCraftApp = {
    init: init,
    selectSection: selectSection,
    analyzeKeyword: analyzeKeyword,
    runXray: runXray,
    addCompetitor: addCompetitor,
    buildPlan: buildPlan,
    expand: expand,
    suggest: suggest,
    __state: function () {
      return { settings: settings, thumbState: thumbState, lastPlan: lastPlan };
    }
  };

  if (doc.readyState === 'loading') {
    doc.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
