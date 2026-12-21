/**
 * VidCraft content script: X-Ray sidebar, feed outlier badges and SERP cards.
 *
 * Runs on youtube.com, m.youtube.com and studio.youtube.com in an isolated
 * world with zero access to page JavaScript variables, so every number is
 * obtained from bytes the browser already downloaded (a same-origin fetch of the
 * current URL) or from the rendered DOM.
 *
 * All user-generated text is inserted with `textContent`, never `innerHTML`.
 * Only the SVG strings produced by `vendor/charts.js` (which escapes its own
 * inputs) are injected as markup.
 */
(function (root) {
  'use strict';

  var doc = root.document;
  var yt = root.VidCraftYtParser;
  var scoring = root.VidCraftScoring;
  var charts = root.VidCraftCharts;
  var extract = root.VidCraftExtract;
  var ai = root.VidCraftAi;

  if (!doc || !yt || !scoring || !charts || !extract) {
    return;
  }

  var XRAY_ID = 'vc-xray';
  var SERP_ID = 'vc-serp';
  var STUDIO_ID = 'vc-studio';
  var FAB_ID = 'vc-fab';
  var BADGE_CLASS = 'vc-outlier-badge';

  var settings = { overlay: true, badges: true, serpCard: true, mobileDrawer: true };

  var state = {
    route: '',
    record: null,
    metrics: null,
    audit: null,
    thumbnail: null,
    thumbnailAudit: null,
    outlier: null,
    keyword: '',
    keywordScore: null,
    coachPlan: null,
    busy: false,
    channelMedians: Object.create(null)
  };

  /* ------------------------------------------------------------------ *
   * Small DOM helpers
   * ------------------------------------------------------------------ */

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

  function remove(id) {
    var existing = doc.getElementById(id);
    if (existing) {
      existing.remove();
    }
  }

  function send(message) {
    return new Promise(function (resolve, reject) {
      try {
        chrome.runtime.sendMessage(message, function (response) {
          var runtimeError = chrome.runtime.lastError;
          if (runtimeError) {
            reject(new Error(runtimeError.message));
            return;
          }
          if (!response) {
            reject(new Error('VidCraft worker did not respond'));
            return;
          }
          if (response.ok === false) {
            reject(new Error(response.error || 'VidCraft worker error'));
            return;
          }
          resolve(response);
        });
      } catch (error) {
        reject(error);
      }
    });
  }

  function metric(label, value, hint) {
    return el('div', { class: 'vc-metric' }, [
      el('span', { class: 'vc-metric__value', text: value }),
      el('span', { class: 'vc-metric__label', text: label }),
      hint ? el('span', { class: 'vc-metric__delta vc-faint', text: hint }) : null
    ]);
  }

  function verdictKind(verdict) {
    switch (verdict) {
      case 'Goldmine':
        return 'goldmine';
      case 'Worth Targeting':
        return 'worth';
      case 'Crowded':
        return 'crowded';
      case 'Avoid':
        return 'avoid';
      default:
        return 'neutral';
    }
  }

  function tierKind(tier) {
    switch (tier) {
      case 'mega':
      case 'viral':
        return 'viral';
      case 'strong':
        return 'strong';
      case 'solid':
        return 'worth';
      default:
        return 'neutral';
    }
  }

  /* ------------------------------------------------------------------ *
   * Routing
   * ------------------------------------------------------------------ */

  function pageType(url) {
    var value = String(url || '');
    if (/studio\.youtube\.com/.test(value)) {
      return 'studio';
    }
    if (/\/watch\?/.test(value) || /[?&]v=/.test(value)) {
      return 'watch';
    }
    if (/\/shorts\//.test(value)) {
      return 'shorts';
    }
    if (/\/results\?/.test(value)) {
      return 'search';
    }
    if (/\/@|\/channel\/|\/c\/|\/user\//.test(value)) {
      return 'channel';
    }
    return 'feed';
  }

  /**
   * The SEO audit input builder lives in `VidCraftExtract` so the popup, the
   * desktop shell and this content script always score a page identically.
   */
  function inferKeyword(record) {
    return extract.inferKeyword(record);
  }

  function buildAuditInput(record, options) {
    return extract.auditInput(record, options);
  }

  /* ------------------------------------------------------------------ *
   * Watch page flow
   * ------------------------------------------------------------------ */

  async function fetchRecord(url) {
    var route = pageType(url);
    if (route === 'shorts') {
      var id = yt.resolveVideoId(url);
      if (!id) {
        return null;
      }
      // The Shorts page has no player response; the canonical watch page does.
      return extract.readWatchPage('https://www.youtube.com/watch?v=' + id, { url: url, videoId: id });
    }
    return extract.readWatchPage(url);
  }

  async function measureVideoThumbnail(record) {
    if (!record || !record.thumbnailUrl) {
      return null;
    }
    try {
      var image = await send({ type: 'vc:fetch-image', url: record.thumbnailUrl });
      var blob = new Blob([image.buffer], { type: image.mimeType });
      var measured = await extract.measureThumbnail(blob);
      var audit = scoring.thumbnail.audit({
        width: measured.width,
        height: measured.height,
        meanLuma: measured.meanLuma,
        lumaStddev: measured.lumaStddev,
        colorCount: measured.colorCount,
        edgeDensity: measured.edgeDensity,
        textAreaRatio: measured.textAreaRatio
      });
      return { measured: measured, audit: audit };
    } catch (error) {
      return { measured: null, audit: null, error: String(error && error.message) };
    }
  }

  async function computeOutlier(record, metrics) {
    if (!record || !record.channel) {
      return null;
    }
    try {
      var response = await send({
        type: 'vc:channel-median',
        channelId: record.channel.id || '',
        channelName: record.channel.name || ''
      });
      var median = response.result.medianViews;
      var count = response.result.count;
      if (!median || count < 3) {
        return { available: false, medianViews: median, sampleSize: count };
      }
      var verdict = scoring.outlier.verdict(record.views, median, metrics.ageDays === null ? 0 : metrics.ageDays);
      return {
        available: true,
        medianViews: median,
        sampleSize: count,
        multiplier: verdict.multiplier,
        tier: verdict.tier,
        score: verdict.score,
        isOutlier: verdict.isOutlier
      };
    } catch (error) {
      return { available: false, error: String(error && error.message) };
    }
  }

  async function saveRecord(record, metrics, audit, thumbnailAudit, outlier) {
    try {
      await send({
        type: 'vc:save-video',
        record: {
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
          source: 'watch',
          vph: metrics.vph,
          seoScore: audit ? audit.total : null,
          thumbnailScore: thumbnailAudit ? thumbnailAudit.total : null,
          outlierMultiplier: outlier && outlier.available ? outlier.multiplier : null
        }
      });
      return true;
    } catch (error) {
      return false;
    }
  }

  async function initWatch() {
    if (!settings.overlay) {
      remove(XRAY_ID);
      return;
    }
    remove(XRAY_ID);
    state.busy = true;
    var shell = renderXrayShell();
    doc.body.appendChild(shell);

    var record = null;
    try {
      record = await fetchRecord(root.location.href);
    } catch (error) {
      renderXrayError('Could not read this video: ' + (error && error.message));
      return;
    }
    if (!record) {
      renderXrayError('No video data on this page.');
      return;
    }

    state.record = record;
    state.metrics = extract.computeMetrics(record);
    state.keyword = inferKeyword(record);

    var thumbnail = await measureVideoThumbnail(record);
    state.thumbnail = thumbnail && thumbnail.measured;
    state.thumbnailAudit = thumbnail && thumbnail.audit;

    var auditInput = buildAuditInput(record, {
      keyword: state.keyword,
      thumbnailScore: state.thumbnailAudit ? state.thumbnailAudit.total : 0
    });
    state.audit = scoring.seo.audit(auditInput);

    state.outlier = await computeOutlier(record, state.metrics);
    state.busy = false;

    renderXrayBody();
    saveRecord(record, state.metrics, state.audit, state.thumbnailAudit, state.outlier);
  }

  /* ------------------------------------------------------------------ *
   * X-Ray rendering
   * ------------------------------------------------------------------ */

  function renderXrayShell() {
    var mobile = root.matchMedia && root.matchMedia('(max-width: 768px)').matches;
    var close = el('button', {
      class: 'vc-btn vc-btn--ghost vc-btn--sm',
      type: 'button',
      'aria-label': 'Close VidCraft X-Ray',
      text: '✕',
      onclick: function () {
        remove(XRAY_ID);
        remove(FAB_ID);
        showFab();
      }
    });
    var body = el('div', { id: 'vc-xray-body' }, [el('div', { class: 'vc-skeleton', style: 'height:64px' })]);
    var shell = el(mobile ? 'div' : 'aside', {
      id: XRAY_ID,
      class: mobile ? 'vc-root vc-drawer' : 'vc-root vc-xray',
      role: 'complementary',
      'aria-label': 'VidCraft X-Ray',
      'data-vc': 'xray'
    }, [
      el('div', { class: 'vc-xray__handle' }, [
        el('span', { class: 'vc-xray__brand', text: 'VidCraft X-Ray' }),
        close
      ]),
      body
    ]);
    return shell;
  }

  function renderXrayError(message) {
    state.busy = false;
    var body = doc.getElementById('vc-xray-body');
    if (body) {
      clear(body).appendChild(el('div', { class: 'vc-empty', text: message }));
    }
  }

  function renderXrayBody() {
    var body = doc.getElementById('vc-xray-body');
    if (!body) {
      return;
    }
    clear(body);
    var record = state.record;
    var metrics = state.metrics;
    var audit = state.audit;

    body.appendChild(
      el('div', { class: 'vc-stack' }, [
        el('div', { class: 'vc-row vc-row--between' }, [
          el('span', { class: 'vc-truncate', style: 'font-weight:650;max-width:200px', text: record.title }),
          el('span', { class: 'vc-badge', text: charts.formatDuration(record.durationSeconds) })
        ]),
        el('div', { class: 'vc-grid' }, [
          metric('VPH', charts.formatCount(metrics.vph)),
          metric('Views', charts.formatCount(record.views)),
          metric('Engagement', metrics.engagementRate + '%'),
          metric('Age', metrics.ageDays === null ? '—' : charts.timeAgo(new Date(Date.now() - metrics.ageDays * 86400000)))
        ]),
        outlierBlock(),
        auditBlock(audit),
        thumbnailBlock(),
        coachBlock(),
        el('div', { class: 'vc-row', style: 'gap:6px;margin-top:10px' }, [
          el('button', {
            class: 'vc-btn vc-btn--sm',
            type: 'button',
            text: 'Save to library',
            onclick: async function (event) {
              var button = event.currentTarget;
              button.disabled = true;
              var saved = await saveRecord(record, metrics, audit, state.thumbnailAudit, state.outlier);
              button.textContent = saved ? 'Saved ✓' : 'Save failed';
            }
          }),
          el('button', {
            class: 'vc-btn vc-btn--sm vc-btn--ghost',
            type: 'button',
            text: 'Copy tags',
            onclick: async function (event) {
              var button = event.currentTarget;
              var ok = await root.VidCraftDb.copyText(record.tags.join(', '));
              button.textContent = ok ? 'Copied ✓' : 'Copy failed';
            }
          })
        ])
      ])
    );
  }

  function outlierBlock() {
    var outlier = state.outlier;
    if (!outlier) {
      return null;
    }
    if (!outlier.available) {
      return el('div', { class: 'vc-card' }, [
        el('div', { class: 'vc-card__head' }, [
          el('h3', { class: 'vc-card__title', text: 'Outlier' }),
          charts.badge('needs history', 'neutral')
        ]),
        el('p', { class: 'vc-faint', style: 'margin:0;font-size:11px' }, [
          'VidCraft compares against the median of videos it has already seen from this channel (' +
            outlier.sampleSize +
            '/3 samples). Browse this channel\'s videos tab to build the baseline.'
        ])
      ]);
    }
    return el('div', { class: 'vc-card' }, [
      el('div', { class: 'vc-card__head' }, [
        el('h3', { class: 'vc-card__title', text: 'Outlier' }),
        charts.badge(outlier.tier, tierKind(outlier.tier))
      ]),
      el('div', { class: 'vc-grid' }, [
        metric('vs median', outlier.multiplier + 'x', 'median ' + charts.formatCount(outlier.medianViews)),
        metric('recency score', String(outlier.score), outlier.sampleSize + ' samples')
      ])
    ]);
  }

  function auditBlock(audit) {
    if (!audit) {
      return null;
    }
    var parts = audit.parts.map(function (part) {
      return el('div', { class: 'vc-row vc-row--between' }, [
        el('span', { class: 'vc-faint', text: part.label }),
        el('span', { class: 'vc-mono', text: part.earned + '/' + part.possible })
      ]);
    });
    var tips = audit.tips.slice(0, 3).map(function (tip) {
      return el('li', { class: 'vc-stack', style: 'gap:2px' }, [
        el('div', { class: 'vc-row' }, [
          charts.badge(tip.severity, tip.severity),
          el('span', { class: 'vc-faint', text: tip.pointsAvailable + ' pts' })
        ]),
        el('span', { style: 'font-size:11px', text: tip.message })
      ]);
    });
    return el('div', { class: 'vc-card' }, [
      el('div', { class: 'vc-card__head' }, [
        el('h3', { class: 'vc-card__title', text: 'SEO audit' }),
        el('span', { class: 'vc-mono', text: audit.total + '/100' })
      ]),
      el('div', { class: 'vc-row', style: 'align-items:center;gap:12px' }, [
        el('div', { svg: charts.donutGauge(audit.total, { grade: audit.grade }) }),
        el('div', { class: 'vc-stack', style: 'flex:1;gap:3px' }, parts)
      ]),
      tips.length > 0 ? el('ul', { class: 'vc-stack', style: 'padding-left:0;list-style:none;margin:10px 0 0' }, tips) : null
    ]);
  }

  function thumbnailBlock() {
    var measured = state.thumbnail;
    var audit = state.thumbnailAudit;
    if (!measured || !audit) {
      return null;
    }
    return el('div', { class: 'vc-card' }, [
      el('div', { class: 'vc-card__head' }, [
        el('h3', { class: 'vc-card__title', text: 'Thumbnail' }),
        charts.badge(audit.grade, audit.total >= 80 ? 'good' : audit.total >= 65 ? 'worth' : 'bad')
      ]),
      el('div', { class: 'vc-grid' }, [
        metric('score', audit.total + '/100'),
        metric('contrast', String(measured.lumaStddev)),
        metric('colours', String(measured.colorCount)),
        metric('text ≈', Math.round(measured.textAreaRatio * 100) + '%')
      ]),
      el('p', { class: 'vc-faint', style: 'margin:8px 0 0;font-size:11px' }, [
        'Measured on-device from the ' + measured.width + '×' + measured.height +
          ' thumbnail. Text coverage is an edge-density estimate, not OCR.'
      ])
    ]);
  }

  function coachBlock() {
    var wrap = el('div', { class: 'vc-card', id: 'vc-coach' }, [
      el('div', { class: 'vc-card__head' }, [
        el('h3', { class: 'vc-card__title', text: 'Coach' }),
        el('button', {
          class: 'vc-btn vc-btn--sm vc-btn--primary',
          type: 'button',
          text: 'Analyse',
          onclick: function (event) {
            event.currentTarget.disabled = true;
            renderCoach(state.coachPlan || ai.coach(buildCoachContext()));
            event.currentTarget.remove();
          }
        })
      ]),
      el('p', { class: 'vc-faint', style: 'margin:0;font-size:11px', text: 'Runs the deterministic Instant Coach on-device. No model needed.' })
    ]);
    return wrap;
  }

  function buildCoachContext() {
    return {
      record: state.record,
      metrics: state.metrics,
      audit: state.audit,
      thumbnailAudit: state.thumbnailAudit,
      outlier: state.outlier && state.outlier.available ? state.outlier : null,
      keywordScore: state.keywordScore,
      keyword: state.keyword,
      channelMedianViews: state.outlier ? state.outlier.medianViews : 0,
      durationSeconds: state.record ? state.record.durationSeconds : 0
    };
  }

  function renderCoach(plan) {
    state.coachPlan = plan;
    var wrap = doc.getElementById('vc-coach');
    if (!wrap) {
      return;
    }
    clear(wrap);
    wrap.appendChild(el('div', { class: 'vc-card__head' }, [el('h3', { class: 'vc-card__title', text: 'Coach' })]));
    wrap.appendChild(el('p', { style: 'margin:0 0 8px;font-weight:650', text: plan.headline }));
    var actions = plan.actions.slice(0, 4).map(function (action) {
      return el('li', { class: 'vc-stack', style: 'gap:2px;margin-bottom:8px' }, [
        el('div', { class: 'vc-row' }, [
          charts.badge(action.severity, action.severity),
          el('span', { style: 'font-weight:600;font-size:12px', text: action.title })
        ]),
        el('span', { class: 'vc-faint', style: 'font-size:11px', text: action.why }),
        el('span', { style: 'font-size:11px', text: action.how })
      ]);
    });
    wrap.appendChild(el('ul', { class: 'vc-stack', style: 'padding-left:0;list-style:none;margin:0' }, actions));
    if (plan.titleIdeas && plan.titleIdeas.length > 0) {
      wrap.appendChild(
        el('div', { class: 'vc-stack', style: 'margin-top:6px' }, [
          el('span', { class: 'vc-label', text: 'Title ideas' }),
          el('ul', { class: 'vc-stack', style: 'padding-left:0;list-style:none;margin:0;font-size:11px' },
            plan.titleIdeas.slice(0, 3).map(function (idea) {
              return el('li', { text: '• ' + idea.title + ' (' + idea.score + '/25)' });
            })
          )
        ])
      );
    }
  }

  /* ------------------------------------------------------------------ *
   * Feed / search badges
   * ------------------------------------------------------------------ */

  var FEED_SELECTORS = [
    'ytd-rich-item-renderer',
    'ytd-video-renderer',
    'ytd-grid-video-renderer',
    'ytd-compact-video-renderer',
    'ytd-reel-item-renderer',
    'yt-lockup-view-model'
  ].join(',');

  function readFeedItem(node) {
    var link = node.querySelector('a#thumbnail, a#video-title-link, a[href*="/watch?v="], a[href*="/shorts/"]');
    var href = link ? link.getAttribute('href') : '';
    var videoId = yt.resolveVideoId(href);
    if (!videoId) {
      return null;
    }
    var titleNode = node.querySelector('#video-title, .yt-lockup-metadata-view-model-wiz__title, h3');
    var metadata = node.querySelector('#metadata-line, .yt-content-metadata-view-model-wiz__metadata-row, .inline-metadata-wrapper');
    var metadataText = metadata ? metadata.textContent : '';
    var viewsMatch = metadataText.match(/([\d.,]+\s*[KMB]?)\s+views?/i);
    var channelNode = node.querySelector('#channel-name a, .yt-content-metadata-view-model-wiz__metadata-text, ytd-channel-name a');
    return {
      node: node,
      videoId: videoId,
      title: titleNode ? titleNode.textContent.trim() : '',
      views: viewsMatch ? yt.parseCount(viewsMatch[1]) : 0,
      channelName: channelNode ? channelNode.textContent.trim() : ''
    };
  }

  async function medianFor(channelName) {
    if (!channelName) {
      return null;
    }
    if (state.channelMedians[channelName] !== undefined) {
      return state.channelMedians[channelName];
    }
    try {
      var response = await send({ type: 'vc:channel-median', channelName: channelName });
      var value = { medianViews: response.result.medianViews, count: response.result.count };
      state.channelMedians[channelName] = value;
      return value;
    } catch (error) {
      state.channelMedians[channelName] = { medianViews: 0, count: 0 };
      return null;
    }
  }

  async function decorateFeed() {
    if (!settings.badges) {
      Array.prototype.forEach.call(doc.querySelectorAll('.' + BADGE_CLASS), function (badge) {
        badge.remove();
      });
      return;
    }
    var nodes = doc.querySelectorAll(FEED_SELECTORS);
    var items = [];
    for (var i = 0; i < nodes.length; i += 1) {
      var item = readFeedItem(nodes[i]);
      if (item && item.views > 0 && item.channelName) {
        items.push(item);
      }
    }
    // Cap the work per pass: the first 40 visible cards is plenty.
    items = items.slice(0, 40);
    for (var j = 0; j < items.length; j += 1) {
      var current = items[j];
      if (current.node.querySelector('.' + BADGE_CLASS)) {
        continue;
      }
      var stats = await medianFor(current.channelName);
      if (!stats || stats.count < 3 || !stats.medianViews) {
        continue;
      }
      var multiplier = scoring.outlier.multiplier(current.views, stats.medianViews);
      if (multiplier < 2) {
        continue;
      }
      var thumb = current.node.querySelector('#thumbnail, a#thumbnail, .yt-lockup-view-model__content-image');
      if (!thumb) {
        continue;
      }
      if (root.getComputedStyle(thumb).position === 'static') {
        thumb.style.position = 'relative';
      }
      var badge = el('span', {
        class: BADGE_CLASS,
        title: multiplier + 'x this channel\'s median of ' + charts.formatCount(stats.medianViews) + ' views',
        text: multiplier + 'x'
      });
      thumb.appendChild(badge);
    }
  }

  /* ------------------------------------------------------------------ *
   * SERP opportunity card
   * ------------------------------------------------------------------ */

  function serpAnchor() {
    return doc.querySelector('ytd-search #contents, ytd-search ytd-section-list-renderer #contents, #primary #contents');
  }

  async function initSerp() {
    remove(SERP_ID);
    if (!settings.serpCard) {
      return;
    }
    var query = yt.searchQueryFrom(root.location.href);
    if (!query) {
      return;
    }
    var anchor = serpAnchor();
    if (!anchor) {
      return;
    }

    var valueNode = el('span', { class: 'vc-mono', text: '…' });
    var body = el('div', { id: 'vc-serp-body' }, [
      el('div', { class: 'vc-row' }, [el('div', { class: 'vc-skeleton', style: 'height:40px;flex:1' })])
    ]);
    var card = el('div', { id: SERP_ID, class: 'vc-root vc-serp-card', 'data-vc': 'serp' }, [
      el('div', { class: 'vc-card__head' }, [
        el('h3', { class: 'vc-card__title', text: 'VidCraft opportunity · ' + query }),
        valueNode
      ]),
      body
    ]);
    anchor.insertBefore(card, anchor.firstChild);

    try {
      var items = await extract.readSearchPage(query);
      var subs = await channelSubsFor(items);
      var stats = extract.buildSerpStats(
        items.map(extract.itemFromSearchResult),
        subs
      );
      var expansion = await send({ type: 'vc:expand', query: query, options: { letters: 12 } });
      var result = expansion.result;
      var keywordScore = scoring.keyword.score(result.suggestions.length, result.lettersWithResults, stats);
      state.keywordScore = keywordScore;

      clear(body);
      valueNode.textContent = keywordScore.opportunity + '/100';
      body.appendChild(
        el('div', { class: 'vc-stack' }, [
          el('div', { class: 'vc-row', style: 'gap:8px;flex-wrap:wrap' }, [
            charts.badge(keywordScore.verdict, verdictKind(keywordScore.verdict)),
            el('span', { class: 'vc-faint', text: 'demand ' + keywordScore.demand }),
            el('span', { class: 'vc-faint', text: 'competition ' + keywordScore.competition }),
            el('span', { class: 'vc-faint', text: result.suggestions.length + ' phrases · ' + result.lettersWithResults + '/12 letters' })
          ]),
          el('div', { class: 'vc-row', style: 'gap:16px' }, [
            el('div', { svg: charts.sparkline([keywordScore.demand, keywordScore.competition, keywordScore.opportunity, keywordScore.ease], { label: 'demand vs competition', width: 120, height: 32 }) }),
            el('span', { class: 'vc-faint', style: 'font-size:11px', text: stats.totalResults > 0 ? 'median ' + charts.formatCount(stats.medianChannelSubs) + ' subs across ' + stats.totalResults + ' verified channels' : 'channel authority not verified for this query' })
          ]),
          el('div', { class: 'vc-stack', style: 'gap:4px' }, [
            el('span', { class: 'vc-label', text: 'Long-tail ideas' }),
            el('div', { class: 'vc-row', style: 'gap:6px;flex-wrap:wrap' },
              result.suggestions.slice(0, 6).map(function (phrase) {
                return el('button', {
                  class: 'vc-btn vc-btn--sm vc-btn--ghost',
                  type: 'button',
                  text: phrase,
                  onclick: function () {
                    root.location.href = 'https://www.youtube.com/results?search_query=' + encodeURIComponent(phrase);
                  }
                });
              })
            )
          ])
        ])
      );

      await send({
        type: 'vc:save-keyword',
        record: {
          keyword: query.toLowerCase(),
          seed: query,
          demand: keywordScore.demand,
          competition: keywordScore.competition,
          opportunity: keywordScore.opportunity,
          ease: keywordScore.ease,
          verdict: keywordScore.verdict,
          suggestionCount: result.suggestions.length,
          lettersWithResults: result.lettersWithResults,
          medianTopViews: scoring.metrics.median(stats.topViews),
          medianVph: scoring.metrics.median(stats.topVph),
          smallChannelCount: stats.smallChannelCount,
          totalResults: stats.totalResults
        }
      });
    } catch (error) {
      clear(body).appendChild(el('div', { class: 'vc-empty', text: 'Could not analyse this query: ' + (error && error.message) }));
      valueNode.textContent = '—';
    }
  }

  /** Verifies subscriber counts for the top few channels in a SERP. */
  async function channelSubsFor(items) {
    var subs = {};
    var unique = [];
    for (var i = 0; i < items.length && unique.length < 3; i += 1) {
      var channel = items[i].channel || {};
      if (channel.id && unique.indexOf(channel.id) === -1) {
        unique.push(channel.id);
      }
    }
    for (var j = 0; j < unique.length; j += 1) {
      try {
        var page = await extract.readChannelPage('https://www.youtube.com/channel/' + unique[j]);
        if (page && typeof page.subscribers === 'number') {
          subs[unique[j]] = page.subscribers;
        }
      } catch (error) {
        // Unverified channels simply do not count towards the competition sample.
      }
    }
    return subs;
  }

  /* ------------------------------------------------------------------ *
   * Studio
   * ------------------------------------------------------------------ */

  function initStudio() {
    remove(STUDIO_ID);
    var parsed = extract.readStudioTable(doc);
    if (parsed.rows.length === 0) {
      return;
    }
    var records = yt.parseStudioTable(parsed.headers, parsed.rows);
    var totalViews = records.reduce(function (acc, row) {
      return acc + row.views;
    }, 0);
    var withId = records.filter(function (row) {
      return row.videoId;
    });
    var card = el('div', {
      id: STUDIO_ID,
      class: 'vc-root vc-card',
      style: 'position:fixed;bottom:16px;right:16px;width:300px;z-index:2147483000;box-shadow:var(--vc-shadow)'
    }, [
      el('div', { class: 'vc-card__head' }, [
        el('h3', { class: 'vc-card__title', text: 'Studio capture' }),
        el('button', {
          class: 'vc-btn vc-btn--ghost vc-btn--sm',
          type: 'button',
          text: '✕',
          onclick: function () {
            remove(STUDIO_ID);
          }
        })
      ]),
      el('div', { class: 'vc-grid' }, [
        metric('rows', String(records.length)),
        metric('views', charts.formatCount(totalViews))
      ]),
      el('p', { class: 'vc-faint', style: 'margin:8px 0;font-size:11px', text: 'Source: ' + parsed.source + ' table in this Studio view.' }),
      el('button', {
        class: 'vc-btn vc-btn--sm vc-btn--primary',
        type: 'button',
        text: 'Save ' + withId.length + ' rows',
        onclick: async function (event) {
          var button = event.currentTarget;
          button.disabled = true;
          var saved = 0;
          for (var i = 0; i < withId.length; i += 1) {
            try {
              await send({
                type: 'vc:save-video',
                record: {
                  videoId: withId[i].videoId,
                  title: withId[i].title,
                  views: withId[i].views,
                  likes: withId[i].likes,
                  comments: withId[i].comments,
                  source: 'studio'
                }
              });
              saved += 1;
            } catch (error) {
              // keep going: one bad row must not stop the import
            }
          }
          button.textContent = 'Saved ' + saved;
        }
      })
    ]);
    doc.body.appendChild(card);
  }

  /* ------------------------------------------------------------------ *
   * Mobile FAB
   * ------------------------------------------------------------------ */

  function showFab() {
    if (!settings.mobileDrawer || doc.getElementById(FAB_ID)) {
      return;
    }
    if (!root.matchMedia || !root.matchMedia('(max-width: 768px)').matches) {
      return;
    }
    var fab = el('button', {
      id: FAB_ID,
      class: 'vc-root vc-btn vc-btn--primary',
      type: 'button',
      'aria-label': 'Open VidCraft',
      style: 'position:fixed;right:14px;bottom:74px;z-index:2147483000;border-radius:999px;width:52px;height:52px;font-size:18px',
      text: 'VC',
      onclick: function () {
        if (state.route === 'watch' || state.route === 'shorts') {
          initWatch();
        } else {
          initSerp();
        }
      }
    });
    doc.body.appendChild(fab);
  }

  /* ------------------------------------------------------------------ *
   * Boot / SPA navigation
   * ------------------------------------------------------------------ */

  async function loadSettings() {
    try {
      var response = await send({ type: 'vc:settings-get' });
      settings = Object.assign(settings, response.settings || {});
    } catch (error) {
      // Worker not awake yet: defaults are fine.
    }
  }

  var route = '';
  var lastUrl = '';

  async function onNavigate() {
    var url = root.location.href;
    if (url === lastUrl) {
      return;
    }
    lastUrl = url;
    route = pageType(url);
    state.route = route;
    state.record = null;
    state.audit = null;
    state.thumbnail = null;
    state.thumbnailAudit = null;
    state.outlier = null;
    state.keywordScore = null;
    state.coachPlan = null;
    state.channelMedians = Object.create(null);
    remove(SERP_ID);
    remove(STUDIO_ID);
    remove(FAB_ID);

    if (route === 'watch' || route === 'shorts') {
      await initWatch();
      showFab();
    } else if (route === 'search') {
      await initSerp();
      await decorateFeed();
    } else if (route === 'studio') {
      setTimeout(initStudio, 1500);
    } else {
      await decorateFeed();
    }
  }

  var badgeTimer = null;
  function scheduleBadges() {
    if (badgeTimer) {
      root.clearTimeout(badgeTimer);
    }
    badgeTimer = root.setTimeout(function () {
      badgeTimer = null;
      if (state.route === 'watch' || route === 'shorts') {
        return;
      }
      decorateFeed();
    }, 900);
  }

  async function boot() {
    if (!doc.body) {
      doc.addEventListener('DOMContentLoaded', boot, { once: true });
      return;
    }
    doc.documentElement.setAttribute('data-vidcraft', '1');
    await loadSettings();
    await onNavigate();
    doc.addEventListener('yt-navigate-finish', function () {
      onNavigate();
    });
    var observer = new MutationObserver(function () {
      if (root.location.href !== lastUrl) {
        onNavigate();
      } else {
        scheduleBadges();
      }
    });
    observer.observe(doc.body, { childList: true, subtree: true });
  }

  root.VidCraftContent = {
    __test: {
      pageType: pageType,
      inferKeyword: inferKeyword,
      buildAuditInput: buildAuditInput,
      verdictKind: verdictKind,
      tierKind: tierKind
    },
    state: state,
    boot: boot,
    initWatch: initWatch,
    initSerp: initSerp,
    decorateFeed: decorateFeed,
    onNavigate: onNavigate
  };

  boot();
})(typeof globalThis !== 'undefined' ? globalThis : this);
