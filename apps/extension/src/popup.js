/**
 * VidCraft dashboard controller.
 *
 * Six tabs, all reading from the same local IndexedDB the content script feeds.
 * Everything is plain DOM: no framework, no build step, no remote script.
 */
(function (root) {
  'use strict';

  var doc = root.document;
  var yt = root.VidCraftYtParser;
  var scoring = root.VidCraftScoring;
  var charts = root.VidCraftCharts;
  var extract = root.VidCraftExtract;
  var ai = root.VidCraftAi;
  var db = root.VidCraftDb;

  var store = null;
  var settings = {};
  var lastIdeas = null;
  var thumbState = { a: null, b: null };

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

  function send(message) {
    return new Promise(function (resolve, reject) {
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
    });
  }

  function status(node, message, kind) {
    if (!node) {
      return;
    }
    node.textContent = message;
    node.className = kind === 'bad' ? 'vc-badge vc-badge--bad' : kind === 'good' ? 'vc-badge vc-badge--good' : 'vc-faint';
  }

  function getStore() {
    if (!store) {
      store = db.createExtensionStore();
    }
    return store;
  }

  function emptyRow(table, columns, message) {
    var body = table.querySelector('tbody');
    clear(body);
    var row = doc.createElement('tr');
    var cell = doc.createElement('td');
    cell.colSpan = columns;
    cell.className = 'vc-empty';
    cell.textContent = message;
    row.appendChild(cell);
    body.appendChild(row);
  }

  /* ------------------------------------------------------------------ *
   * Tabs
   * ------------------------------------------------------------------ */

  function selectTab(name) {
    Array.prototype.forEach.call(doc.querySelectorAll('.vc-tab'), function (tab) {
      var selected = tab.getAttribute('data-panel') === name;
      tab.setAttribute('aria-selected', selected ? 'true' : 'false');
    });
    Array.prototype.forEach.call(doc.querySelectorAll('.vc-panel'), function (panel) {
      panel.hidden = panel.id !== 'panel-' + name;
    });
    if (name === 'overview') {
      renderOverview();
    } else if (name === 'keywords') {
      renderKeywords();
    } else if (name === 'competitors') {
      renderCompetitors();
    } else if (name === 'data') {
      renderDataTab();
    }
  }

  /* ------------------------------------------------------------------ *
   * Overview
   * ------------------------------------------------------------------ */

  async function renderOverview() {
    var response = await send({ type: 'vc:stats' });
    var stats = response.stats;
    var kpis = clear($('overview-kpis'));
    var total = Object.keys(stats).reduce(function (acc, key) {
      return acc + stats[key];
    }, 0);
    [
      ['Videos tracked', stats.videos],
      ['Keywords scored', stats.keywords],
      ['Channels tracked', stats.competitors],
      ['Ideas saved', stats.ideas],
      ['Rows total', total]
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
    $('store-summary').textContent = stats.videos + ' videos · ' + stats.keywords + ' keywords';

    var videos = (await send({ type: 'vc:list-videos' })).rows;
    var table = $('videos-table');
    if (videos.length === 0) {
      emptyRow(table, 5, 'No videos yet. Open a YouTube video to start tracking.');
      return;
    }
    var body = clear(table.querySelector('tbody'));
    videos.slice(0, 40).forEach(function (video) {
      var outlier = video.outlierMultiplier
        ? el('span', { class: 'vc-badge vc-badge--' + (video.outlierMultiplier >= 6 ? 'viral' : video.outlierMultiplier >= 2 ? 'strong' : 'neutral'), text: video.outlierMultiplier + 'x' })
        : el('span', { class: 'vc-faint', text: '—' });
      body.appendChild(
        el('tr', null, [
          el('td', { class: 'vc-table__title', title: video.title || '' }, [
            el('a', { href: 'https://www.youtube.com/watch?v=' + video.videoId, target: '_blank', rel: 'noopener', text: video.title || video.videoId })
          ]),
          el('td', { class: 'vc-table__num', text: charts.formatCount(video.views) }),
          el('td', { class: 'vc-table__num', text: video.vph ? charts.formatCount(video.vph) : '—' }),
          el('td', { class: 'vc-table__num', text: video.seoScore !== null && video.seoScore !== undefined ? video.seoScore : '—' }),
          el('td', null, [outlier])
        ])
      );
    });
  }

  /* ------------------------------------------------------------------ *
   * Keywords
   * ------------------------------------------------------------------ */

  async function renderKeywords() {
    var rows = (await send({ type: 'vc:list-keywords' })).rows;
    var table = $('keywords-table');
    if (rows.length === 0) {
      emptyRow(table, 5, 'No keywords yet. Analyze one above.');
      return;
    }
    var body = clear(table.querySelector('tbody'));
    rows.slice(0, 60).forEach(function (row) {
      body.appendChild(
        el('tr', null, [
          el('td', { class: 'vc-table__title', title: row.keyword, text: row.keyword }),
          el('td', { class: 'vc-table__num', text: row.demand }),
          el('td', { class: 'vc-table__num', text: row.competition }),
          el('td', { class: 'vc-table__num', text: row.opportunity }),
          el('td', null, [charts.badge(row.verdict || 'No Data', verdictKind(row.verdict))])
        ])
      );
    });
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

  async function verifyChannelSubs(items, limit) {
    var subs = {};
    var ids = [];
    for (var i = 0; i < items.length && ids.length < (limit || 3); i += 1) {
      var id = items[i].channel && items[i].channel.id;
      if (id && ids.indexOf(id) === -1) {
        ids.push(id);
      }
    }
    await Promise.all(
      ids.map(async function (channelId) {
        try {
          var page = await extract.readChannelPage('https://www.youtube.com/channel/' + channelId);
          if (page && typeof page.subscribers === 'number') {
            subs[channelId] = page.subscribers;
          }
        } catch (error) {
          // Unverified channels are excluded from the competition sample.
        }
      })
    );
    return subs;
  }

  function renderKeywordPreview(suggestions, seed) {
    var wrap = clear($('keyword-preview'));
    suggestions
      .filter(function (phrase) { return phrase.toLowerCase() !== seed.toLowerCase(); })
      .slice(0, 8)
      .forEach(function (phrase) {
        wrap.appendChild(el('button', {
          class: 'vc-btn vc-btn--sm vc-btn--ghost',
          type: 'button',
          text: phrase,
          onclick: function () {
            $('keyword-input').value = phrase;
            clear(wrap);
          }
        }));
      });
  }

  async function analyzeKeyword(seed) {
    var term = String(seed || '').trim();
    var statusNode = $('keyword-status');
    if (!term) {
      status(statusNode, 'Enter a keyword first.', 'bad');
      return;
    }
    var button = $('btn-analyze');
    button.disabled = true;
    status(statusNode, 'Reading the live SERP…');
    try {
      var items = await extract.readSearchPage(term);
      if (items.length === 0) {
        throw new Error('YouTube returned no results for this query');
      }
      status(statusNode, 'Verifying channel authority…');
      var subs = await verifyChannelSubs(items, 3);
      var stats = extract.buildSerpStats(items.map(extract.itemFromSearchResult), subs);

      status(statusNode, 'Expanding autocomplete A–Z…');
      var expansion = await send({ type: 'vc:expand', query: term });
      var result = expansion.result;
      var score = scoring.keyword.score(result.suggestions.length, result.lettersWithResults, stats);

      var record = {
        keyword: term.toLowerCase(),
        seed: term,
        demand: score.demand,
        competition: score.competition,
        opportunity: score.opportunity,
        ease: score.ease,
        verdict: score.verdict,
        suggestionCount: result.suggestions.length,
        lettersWithResults: result.lettersWithResults,
        medianTopViews: scoring.metrics.median(stats.topViews),
        medianVph: scoring.metrics.median(stats.topVph),
        smallChannelCount: stats.smallChannelCount,
        totalResults: stats.totalResults
      };
      await getStore().put('keywords', record);

      $('keyword-result-card').hidden = false;
      $('keyword-result-title').textContent = 'Opportunity · ' + term;
      $('keyword-result-score').textContent = score.opportunity + '/100';
      var body = clear($('keyword-result-body'));
      body.appendChild(
        el('div', { class: 'vc-stack' }, [
          el('div', { class: 'vc-row', style: 'flex-wrap:wrap' }, [
            charts.badge(score.verdict, verdictKind(score.verdict)),
            el('span', { class: 'vc-faint', text: 'demand ' + score.demand }),
            el('span', { class: 'vc-faint', text: 'competition ' + score.competition }),
            el('span', { class: 'vc-faint', text: 'ease ' + score.ease })
          ]),
          el('div', { class: 'vc-row', style: 'gap:14px;align-items:center' }, [
            el('div', { svg: charts.donutGauge(score.opportunity, { label: 'Opportunity score' }) }),
            el('div', { class: 'vc-stack', style: 'flex:1' }, [
              el('div', { svg: charts.barChart([
                { label: 'Demand', value: score.demand, color: '#22d3ee' },
                { label: 'Competition', value: score.competition, color: '#f87171' },
                { label: 'Ease', value: score.ease, color: '#34d399' }
              ], { width: 320, label: 'Demand vs competition' }) })
            ])
          ]),
          el('div', { class: 'vc-stack', style: 'gap:2px' }, [
            el('span', { class: 'vc-label', text: 'Signals' }),
            el('span', { class: 'vc-faint', style: 'font-size:11px', text: result.suggestions.length + ' unique phrases from ' + result.lettersWithResults + '/' + result.lettersRequested + ' alphabet expansions.' }),
            el('span', { class: 'vc-faint', style: 'font-size:11px', text: 'Median ranking views: ' + charts.formatCount(scoring.metrics.median(stats.topViews)) + '; median channel size: ' + (stats.totalResults > 0 ? charts.formatCount(stats.medianChannelSubs) + ' subs across ' + stats.totalResults + ' verified channels' : 'unverified') + '.' }),
            el('span', { class: 'vc-faint', style: 'font-size:11px', text: 'No fabricated search volumes: demand is computed only from these observable signals.' })
          ]),
          el('div', { class: 'vc-stack', style: 'gap:4px' }, [
            el('span', { class: 'vc-label', text: 'Long-tail phrases' }),
            el('div', { class: 'vc-chips' }, result.suggestions.slice(0, 18).map(function (phrase) {
              return el('button', {
                class: 'vc-btn vc-btn--sm vc-btn--ghost',
                type: 'button',
                text: phrase,
                onclick: async function () {
                  await db.copyText(phrase);
                  status(statusNode, 'Copied “' + phrase + '”', 'good');
                }
              });
            }))
          ])
        ])
      );
      status(statusNode, 'Done. Saved to your local keyword table.', 'good');
      renderKeywords();
    } catch (error) {
      status(statusNode, 'Analysis failed: ' + (error && error.message), 'bad');
    } finally {
      button.disabled = false;
    }
  }

  /* ------------------------------------------------------------------ *
   * Ideas
   * ------------------------------------------------------------------ */

  async function generateIdeas() {
    var keyword = String($('ideas-keyword').value || '').trim();
    if (!keyword) {
      $('ideas-source').textContent = 'Enter a topic first.';
      return;
    }
    var context = { keyword: keyword };
    var titles = ai.titleIdeas(context, settings);
    var tags = ai.tagIdeas(context, settings);
    var outline = ai.outline(context, settings);
    lastIdeas = { keyword: keyword, titles: titles, tags: tags, outline: outline };

    $('ideas-card').hidden = false;
    var titleWrap = clear($('title-ideas'));
    titles.forEach(function (idea) {
      titleWrap.appendChild(
        el('div', { class: 'vc-row vc-row--between' }, [
          el('span', { style: 'font-size:12px', text: idea.title }),
          el('div', { class: 'vc-row', style: 'gap:6px' }, [
            charts.badge('/25: ' + idea.score, idea.score >= 20 ? 'good' : idea.score >= 14 ? 'worth' : 'neutral'),
            el('button', {
              class: 'vc-btn vc-btn--sm vc-btn--ghost',
              type: 'button',
              text: 'Copy',
              onclick: async function () {
                await db.copyText(idea.title);
              }
            })
          ])
        ])
      );
    });

    var tagWrap = clear($('tag-ideas'));
    tags.forEach(function (tag) {
      tagWrap.appendChild(el('button', {
        class: 'vc-btn vc-btn--sm vc-btn--ghost',
        type: 'button',
        text: tag,
        onclick: async function () {
          await db.copyText(tag);
        }
      }));
    });

    $('outline-text').textContent =
      outline.text || 'No chapters measured yet — open a video with captions and VidCraft will use them.';
    $('ideas-source').textContent =
      'Instant Coach · ' + titles.length + ' real candidate' + (titles.length === 1 ? '' : 's') + ' scored with the same engine as your SEO audit.';
  }

  async function askLocalModel() {
    var keyword = String($('ideas-keyword').value || '').trim() || (lastIdeas ? lastIdeas.keyword : '');
    var output = $('model-output');
    output.hidden = false;
    clear(output).appendChild(el('div', { class: 'vc-skeleton', style: 'height:48px' }));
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
      $('ideas-source').textContent = 'No generative model detected, so the deterministic coach answered. Nothing was uploaded.';
      return;
    }
    try {
      var result = await ai.run('rewrite', { keyword: keyword }, { settings: settings });
      clear(output).appendChild(el('pre', { class: 'vc-model-output__text', text: result.text || JSON.stringify(result.coach, null, 2) }));
      $('ideas-source').textContent = 'Answered by ' + ai.TIER_LABELS[result.source] + ' · 100% on-device';
    } catch (error) {
      clear(output).appendChild(el('p', { class: 'vc-badge vc-badge--bad', text: 'Model error: ' + error.message }));
    }
  }

  async function saveBestIdea() {
    if (!lastIdeas || lastIdeas.titles.length === 0) {
      return;
    }
    var best = lastIdeas.titles[0];
    await getStore().put('ideas', {
      keyword: lastIdeas.keyword,
      title: best.title,
      angle: 'coach',
      score: best.score,
      status: 'backlog',
      notes: lastIdeas.tags.slice(0, 5).join(', ')
    });
    $('ideas-source').textContent = 'Saved “' + best.title + '” to your backlog.';
    renderOverview();
  }

  /* ------------------------------------------------------------------ *
   * Thumbnails
   * ------------------------------------------------------------------ */

  async function measureFile(file) {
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
    return { measured: measured, audit: audit };
  }

  async function onThumbFile(slot, input) {
    var file = input.files && input.files[0];
    if (!file) {
      return;
    }
    var preview = $(slot === 'a' ? 'thumb-a-preview' : 'thumb-b-preview');
    preview.src = URL.createObjectURL(file);
    preview.hidden = false;
    try {
      var result = await measureFile(file);
      thumbState[slot] = result;
      await renderThumbCompare();
    } catch (error) {
      $('thumb-verdict').textContent = 'Could not read that image: ' + error.message;
    }
  }

  async function renderThumbCompare() {
    var wrap = clear($('thumb-compare'));
    var slots = [
      ['A', thumbState.a],
      ['B', thumbState.b]
    ];
    for (var index = 0; index < slots.length; index += 1) {
      var label = slots[index][0];
      var value = slots[index][1];
      if (!value) {
        continue;
      }
      wrap.appendChild(
        el('div', { class: 'vc-card' }, [
          el('div', { class: 'vc-card__head' }, [
            el('h3', { class: 'vc-card__title', text: 'Option ' + label }),
            charts.badge(value.audit.grade, value.audit.total >= 80 ? 'good' : value.audit.total >= 65 ? 'worth' : 'bad')
          ]),
          el('div', { class: 'vc-row', style: 'gap:10px;align-items:center' }, [
            el('div', { svg: charts.donutGauge(value.audit.total, { grade: value.audit.grade, size: 72 }) }),
            el('div', { class: 'vc-stack', style: 'flex:1;gap:2px' }, [
              el('span', { class: 'vc-faint', style: 'font-size:11px', text: value.measured.width + '\u00d7' + value.measured.height }),
              el('span', { class: 'vc-faint', style: 'font-size:11px', text: 'contrast ' + value.measured.lumaStddev + ' \u00b7 colours ' + value.measured.colorCount }),
              el('span', { class: 'vc-faint', style: 'font-size:11px', text: 'text \u2248 ' + Math.round(value.measured.textAreaRatio * 100) + '% \u00b7 edges ' + value.measured.edgeDensity })
            ])
          ]),
          el('ul', { class: 'vc-list' }, value.audit.tips.slice(0, 2).map(function (tip) {
            return el('li', { text: tip.message });
          }))
        ])
      );
      await getStore().put('thumbnails', {
        videoId: '',
        label: label,
        width: value.measured.width,
        height: value.measured.height,
        meanLuma: value.measured.meanLuma,
        lumaStddev: value.measured.lumaStddev,
        colorCount: value.measured.colorCount,
        edgeDensity: value.measured.edgeDensity,
        textAreaRatio: value.measured.textAreaRatio,
        total: value.audit.total,
        grade: value.audit.grade,
        createdAt: new Date().toISOString()
      });
    }

    var verdict = $('thumb-verdict');
    if (thumbState.a && thumbState.b) {
      var diff = thumbState.a.audit.total - thumbState.b.audit.total;
      if (Math.abs(diff) < 1) {
        verdict.textContent = 'Both options score ' + thumbState.a.audit.total + '/100. Break the tie on subject clarity, not decoration.';
      } else {
        var winner = diff > 0 ? 'A' : 'B';
        verdict.textContent = 'Option ' + winner + ' wins by ' + Math.abs(Math.round(diff * 10) / 10) + ' points. ' +
          'Remember: this ranks legibility and composition, not click-through rate, which only YouTube can measure.';
      }
    } else if (thumbState.a || thumbState.b) {
      verdict.textContent = 'Add a second image to compare side by side.';
    }
  }

  /* ------------------------------------------------------------------ *
   * Competitors
   * ------------------------------------------------------------------ */

  async function renderCompetitors() {
    var rows = (await send({ type: 'vc:list-competitors' })).rows;
    var table = $('competitors-table');
    if (rows.length === 0) {
      emptyRow(table, 4, 'No channels tracked yet.');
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
          el('td', { class: 'vc-table__num', text: charts.formatCount(row.medianVph) })
        ])
      );
    });
  }

  async function addCompetitor(handle) {
    var statusNode = $('competitor-status');
    var value = String(handle || '').trim();
    if (!value) {
      status(statusNode, 'Enter a handle or channel URL.', 'bad');
      return;
    }
    status(statusNode, 'Reading the channel page…');
    try {
      var page = await extract.readChannelPage(value);
      if (!page || page.videos.length === 0) {
        throw new Error('no public videos found on that channel');
      }
      var views = page.videos.map(function (video) { return Number(video.views) || 0; }).filter(function (v) { return v > 0; });
      var vphs = page.videos
        .filter(function (video) { return video.daysSincePublish !== null && video.daysSincePublish !== undefined; })
        .map(function (video) { return scoring.metrics.vph(video.views, Math.max(1, video.daysSincePublish * 24)); });
      var record = {
        channelId: page.channelId || value,
        name: page.title || value,
        handle: page.handle || '',
        subscribers: page.subscribers || 0,
        videoCount: page.videoCount || page.videos.length,
        medianViews: scoring.metrics.median(views),
        medianVph: scoring.metrics.median(vphs),
        uploadsPer28d: page.videos.filter(function (v) { return v.daysSincePublish !== null && v.daysSincePublish <= 28; }).length,
        cadenceScore: scoring.metrics.uploadCadence(page.videos.map(function (v) { return v.daysSincePublish || 0; })).cadenceScore
      };
      await send({ type: 'vc:save-competitor', record: record });
      status(statusNode, 'Tracking ' + record.name + ' · median ' + charts.formatCount(record.medianViews) + ' views', 'good');
      renderCompetitors();
    } catch (error) {
      status(statusNode, 'Could not track that channel: ' + (error && error.message), 'bad');
    }
  }

  /* ------------------------------------------------------------------ *
   * Data & AI tab
   * ------------------------------------------------------------------ */

  async function renderDataTab() {
    var engine = ai.getEngine(settings);
    var detail = clear($('engine-detail'));
    var info = ai.describeTier(engine);
    detail.appendChild(el('div', { class: 'vc-row' }, [charts.badge(info.label, info.canGenerate ? 'good' : 'neutral')]));
    detail.appendChild(el('p', { class: 'vc-faint', style: 'margin:0;font-size:11px', text:
      'Built-in model: ' + (info.capabilities.builtinAi ? info.capabilities.builtinStatus : 'not available') +
      ' · WebGPU: ' + (info.capabilities.webgpu ? 'available' : 'not available') +
      ' · Local server: ' + (info.capabilities.localRuntime ? info.capabilities.localRuntimeEndpoint : 'not configured')
    }));

    $('ai-tier').value = settings.aiTier || 'auto';
    $('local-endpoint').value = settings.localEndpoint || '';
    $('local-model').value = settings.localModel || 'llama3.2';
    $('set-overlay').checked = settings.overlay !== false;
    $('set-badges').checked = settings.badges !== false;
    $('set-serp').checked = settings.serpCard !== false;
    $('set-mobile').checked = settings.mobileDrawer !== false;
    $('set-language').value = settings.suggestionLanguage || 'en';
  }

  async function saveSettings(patch) {
    try {
      var response = await send({ type: 'vc:settings-set', patch: patch });
      settings = response.settings;
      ai.resetEngine();
      await renderDataTab();
      await renderEngineBadge();
      status($('data-status'), 'Saved.', 'good');
    } catch (error) {
      status($('data-status'), 'Could not save settings: ' + error.message, 'bad');
    }
  }

  async function renderEngineBadge() {
    var engine = ai.getEngine(settings);
    var badge = $('engine-badge');
    badge.textContent = engine.tier === 'instant' ? 'Instant Coach' : ai.TIER_LABELS[engine.tier].split(' (')[0];
    badge.className = 'vc-badge vc-badge--' + (engine.canGenerate ? 'good' : 'neutral');
    badge.title = ai.TIER_LABELS[engine.tier] + ' — nothing leaves this device';
  }

  function downloadCsv(name, exported) {
    db.downloadText(exported.filename, exported.content, 'text/csv;charset=utf-8');
    status($('data-status'), 'Exported ' + name + ' (' + exported.rows + ' rows).', 'good');
  }

  /* ------------------------------------------------------------------ *
   * Wiring
   * ------------------------------------------------------------------ */

  async function init() {
    Array.prototype.forEach.call(doc.querySelectorAll('.vc-tab'), function (tab) {
      tab.addEventListener('click', function () {
        selectTab(tab.getAttribute('data-panel'));
      });
    });

    try {
      var ping = await send({ type: 'vc:ping' });
      $('store-summary').title = 'worker ready · storage adapter: ' + ping.adapter;
      var response = await send({ type: 'vc:settings-get' });
      settings = response.settings || {};
    } catch (error) {
      settings = {};
      status($('data-status'), 'Worker unavailable: ' + error.message, 'bad');
    }
    await renderEngineBadge();
    await renderOverview();

    $('btn-refresh').addEventListener('click', function () {
      selectTab('overview');
      renderKeywords();
      renderCompetitors();
    });

    var previewTimer = null;
    $('keyword-input').addEventListener('input', function (event) {
      var value = String(event.currentTarget.value || '').trim();
      if (previewTimer) {
        root.clearTimeout(previewTimer);
      }
      var preview = $('keyword-preview');
      if (value.length < 2) {
        clear(preview);
        return;
      }
      previewTimer = root.setTimeout(async function () {
        try {
          var response = await send({ type: 'vc:suggest', query: value });
          renderKeywordPreview(response.suggestions, value);
        } catch (error) {
          clear(preview);
        }
      }, 250);
    });

    $('keyword-form').addEventListener('submit', function (event) {
      event.preventDefault();
      analyzeKeyword($('keyword-input').value);
    });
    $('keyword-input').addEventListener('keydown', function (event) {
      if (event.key === 'Enter') {
        event.preventDefault();
        analyzeKeyword($('keyword-input').value);
      }
    });

    $('btn-generate-ideas').addEventListener('click', generateIdeas);
    $('btn-ask-model').addEventListener('click', askLocalModel);
    $('btn-save-idea').addEventListener('click', saveBestIdea);
    $('btn-copy-outline').addEventListener('click', async function () {
      if (lastIdeas) {
        await db.copyText(lastIdeas.outline.text);
        $('ideas-source').textContent = 'Outline copied.';
      }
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

    $('btn-export-videos').addEventListener('click', async function () {
      downloadCsv('videos', await getStore().exportCsv('videos'));
    });
    $('btn-export-keywords').addEventListener('click', async function () {
      downloadCsv('keywords', await getStore().exportCsv('keywords'));
    });
    $('btn-export-competitors').addEventListener('click', async function () {
      downloadCsv('competitors', await getStore().exportCsv('competitors'));
    });
    $('btn-export-json').addEventListener('click', async function () {
      var payload = await getStore().exportJson();
      db.downloadJson('vidcraft-export-' + new Date().toISOString().slice(0, 10) + '.json', payload);
      status($('data-status'), 'Exported every store as JSON.', 'good');
    });
    $('import-json').addEventListener('change', async function (event) {
      var file = event.currentTarget.files && event.currentTarget.files[0];
      if (!file) {
        return;
      }
      try {
        var text = await file.text();
        var report = await getStore().importJson(text);
        status($('data-status'), 'Imported ' + report.imported + ' records.', 'good');
        renderOverview();
      } catch (error) {
        status($('data-status'), 'Import failed: ' + error.message, 'bad');
      }
    });
    $('btn-clear-cache').addEventListener('click', async function () {
      try {
        var response = await send({ type: 'vc:cache-clear' });
        status($('data-status'), 'Cleared ' + response.cleared + ' cached autocomplete responses.', 'good');
      } catch (error) {
        status($('data-status'), 'Could not clear the cache: ' + error.message, 'bad');
      }
    });
    $('btn-wipe').addEventListener('click', async function () {
      if (!root.confirm('Delete every video, keyword, idea, thumbnail audit and competitor stored by VidCraft? This cannot be undone.')) {
        return;
      }
      var names = getStore().stores;
      for (var i = 0; i < names.length; i += 1) {
        await getStore().clear(names[i]);
      }
      await send({ type: 'vc:cache-clear' });
      status($('data-status'), 'All local data deleted.', 'good');
      renderOverview();
      renderKeywords();
      renderCompetitors();
    });

    $('ai-tier').addEventListener('change', function (event) {
      saveSettings({ aiTier: event.currentTarget.value });
    });
    $('local-endpoint').addEventListener('change', function (event) {
      saveSettings({ localEndpoint: event.currentTarget.value.trim() });
    });
    $('local-model').addEventListener('change', function (event) {
      saveSettings({ localModel: event.currentTarget.value.trim() });
    });
    $('set-overlay').addEventListener('change', function (event) {
      saveSettings({ overlay: event.currentTarget.checked });
    });
    $('set-badges').addEventListener('change', function (event) {
      saveSettings({ badges: event.currentTarget.checked });
    });
    $('set-serp').addEventListener('change', function (event) {
      saveSettings({ serpCard: event.currentTarget.checked });
    });
    $('set-mobile').addEventListener('change', function (event) {
      saveSettings({ mobileDrawer: event.currentTarget.checked });
    });
    $('set-language').addEventListener('change', function (event) {
      saveSettings({ suggestionLanguage: event.currentTarget.value });
    });
  }

  root.VidCraftPopup = {
    init: init,
    selectTab: selectTab,
    analyzeKeyword: analyzeKeyword,
    generateIdeas: generateIdeas,
    saveBestIdea: saveBestIdea,
    addCompetitor: addCompetitor,
    renderThumbCompare: renderThumbCompare,
    __state: function () {
      return { settings: settings, thumbState: thumbState, lastIdeas: lastIdeas };
    }
  };

  if (doc.readyState === 'loading') {
    doc.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
