/**
 * VidCraft studio core — every piece of app logic that does not touch the DOM.
 *
 * The Android/desktop shell is a thin renderer: URL normalisation, outlier
 * filtering and ranking, idea-card generation, script building, SEO snapshots,
 * transcript formatting and the feed-preview markup all live here so they can
 * be unit tested with `node --test` without a browser or a WebView.
 *
 * Depends on the vendored packages (yt-parser, ai-engine, charts) and on
 * `scoring.js`, which mirrors the Rust core.
 */
(function (root) {
  'use strict';

  var yt = root.VidCraftYtParser;
  var scoring = root.VidCraftScoring;
  var engineApi = root.VidCraftAiEngine;
  var charts = root.VidCraftCharts;

  if (!yt || !scoring || !engineApi || !charts) {
    return;
  }

  var ORIGIN = 'https://www.youtube.com';
  var VERSION = '1.1.0';
  var SMALL_CHANNEL_SUBS = 50000;

  /* ------------------------------------------------------------------ *
   * Numbers and text
   * ------------------------------------------------------------------ */

  function clamp(value, min, max) {
    var v = Number(value);
    if (!Number.isFinite(v)) {
      return min;
    }
    return v < min ? min : v > max ? max : v;
  }

  function roundTo(value, digits) {
    var factor = Math.pow(10, digits === undefined ? 2 : digits);
    return Math.round((Number(value) || 0) * factor) / factor;
  }

  /** 1234 -> "1.2K", 1200000 -> "1.2M" (same thresholds YouTube uses). */
  function compactCount(value) {
    var n = Number(value) || 0;
    if (n < 1000) {
      return String(Math.round(n));
    }
    if (n < 1000000) {
      return roundTo(n / 1000, n < 10000 ? 1 : 0) + 'K';
    }
    if (n < 1000000000) {
      return roundTo(n / 1000000, n < 10000000 ? 1 : 0) + 'M';
    }
    return roundTo(n / 1000000000, 1) + 'B';
  }

  /** Relative age for cards: "3d ago", "5w ago", "2y ago". */
  function relativeAge(days) {
    if (days === null || days === undefined || days === '') {
      return 'new';
    }
    var d = Number(days);
    if (!Number.isFinite(d) || d < 0) {
      return 'new';
    }
    if (d < 1) {
      return 'today';
    }
    if (d < 7) {
      return Math.round(d) + 'd ago';
    }
    if (d < 60) {
      return Math.round(d / 7) + 'w ago';
    }
    if (d < 730) {
      return Math.round(d / 30) + 'mo ago';
    }
    return roundTo(d / 365, 1) + 'y ago';
  }

  function titleCase(input) {
    return String(input || '')
      .toLowerCase()
      .replace(/(^|\s)([a-z])/g, function (match, space, letter) {
        return space + letter.toUpperCase();
      })
      .trim();
  }

  function slug(input) {
    return String(input || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48);
  }

  /* ------------------------------------------------------------------ *
   * Input normalisation
   * ------------------------------------------------------------------ */

  /**
   * Turns whatever the user typed into a channel request.
   * Accepts `@handle`, `https://youtube.com/@handle`, `/channel/UC…`,
   * a bare `UC…` id, or a plain name (which goes through channel search).
   */
  function normalizeChannelQuery(input) {
    var raw = String(input === undefined || input === null ? '' : input).trim();
    if (!raw) {
      return null;
    }

    var handleMatch = raw.match(/@([A-Za-z0-9._-]{2,})/);
    if (handleMatch) {
      return {
        kind: 'handle',
        value: '@' + handleMatch[1],
        url: ORIGIN + '/@' + handleMatch[1] + '/videos'
      };
    }

    var channelIdMatch = raw.match(/channel\/(UC[A-Za-z0-9_-]{10,})/);
    if (channelIdMatch) {
      return {
        kind: 'channelId',
        value: channelIdMatch[1],
        url: ORIGIN + '/channel/' + channelIdMatch[1] + '/videos'
      };
    }

    if (/^UC[A-Za-z0-9_-]{10,}$/.test(raw)) {
      return { kind: 'channelId', value: raw, url: ORIGIN + '/channel/' + raw + '/videos' };
    }

    if (/^https?:\/\//i.test(raw)) {
      var cleaned = raw.replace(/[?#].*$/, '').replace(/\/+$/, '');
      return { kind: 'url', value: cleaned, url: /\/videos$/.test(cleaned) ? cleaned : cleaned + '/videos' };
    }

    return {
      kind: 'search',
      value: raw,
      url: ORIGIN + '/results?search_query=' + encodeURIComponent(raw) + '&sp=EgIQAg%253D%253D'
    };
  }

  /** A free-text channel name can also be resolved from the top video result. */
  function channelSearchUrl(query) {
    return ORIGIN + '/results?search_query=' + encodeURIComponent(String(query || '').trim()) + '&sp=EgIQAg%253D%253D';
  }

  /**
   * Search URL for the outlier engine. `type` is 'all' | 'long' | 'shorts';
   * the `sp` filters are YouTube's own (short videos / long videos).
   */
  function searchUrl(query, type) {
    var base = ORIGIN + '/results?search_query=' + encodeURIComponent(String(query || '').trim());
    if (type === 'shorts') {
      return base + '&sp=EgIYAQ%253D%253D';
    }
    if (type === 'long') {
      return base + '&sp=EgIYAw%253D%253D';
    }
    return base;
  }

  function suggestUrl(query, language) {
    return yt.suggestUrl(query, language);
  }

  /** Accepts a watch URL, a Shorts URL, a youtu.be link or a bare id. */
  function videoInput(input) {
    var raw = String(input || '').trim();
    if (!raw) {
      return null;
    }
    var id = yt.resolveVideoId(raw);
    if (!id && /^[A-Za-z0-9_-]{11}$/.test(raw)) {
      id = raw;
    }
    if (!id) {
      return null;
    }
    return { videoId: id, url: ORIGIN + '/watch?v=' + id };
  }

  /** A working niche string for the Outliers/Ideas tabs. */
  function nicheFromChannel(channel) {
    if (!channel) {
      return '';
    }
    var handle = String(channel.handle || '').replace(/^@/, '').replace(/[-_]+/g, ' ');
    if (handle && handle.length >= 3) {
      return handle.trim();
    }
    var words = String(channel.title || '')
      .replace(/[|•·—–]/g, ' ')
      .split(/\s+/)
      .filter(function (word) {
        return word.length > 2 && !/^(the|and|for|with|official|channel|tv|hd)$/i.test(word);
      });
    return words.slice(0, 3).join(' ').toLowerCase();
  }

  /* ------------------------------------------------------------------ *
   * Outlier engine
   * ------------------------------------------------------------------ */

  var FILTERS = {
    types: [
      { key: 'all', label: 'All' },
      { key: 'long', label: 'Long-form' },
      { key: 'shorts', label: 'Shorts' }
    ],
    thresholds: [
      { key: 0, label: 'Any' },
      { key: 2, label: '2x+' },
      { key: 5, label: '5x+' },
      { key: 10, label: '10x+' }
    ],
    sorts: [
      { key: 'outlier', label: 'Outlier' },
      { key: 'vph', label: 'VPH' }
    ]
  };

  function classify(item) {
    if (!item) {
      return 'long';
    }
    if (item.isShort) {
      return 'shorts';
    }
    var seconds = Number(item.durationSeconds) || 0;
    return seconds > 0 && seconds <= 60 ? 'shorts' : 'long';
  }

  function vphOf(views, daysSincePublish) {
    var days = Number(daysSincePublish);
    if (!Number.isFinite(days) || days < 0) {
      return 0;
    }
    return scoring.metrics.vph(Number(views) || 0, Math.max(1, days * 24));
  }

  /**
   * Builds one outlier row. `medianViews` is the channel's own baseline; when
   * it is missing the row still renders but carries a null multiplier instead
   * of a guessed one.
   */
  function outlierRow(item, medianViews, options) {
    var opts = options || {};
    var views = Number(item && item.views) || 0;
    var median = Number(medianViews) || 0;
    var multiplier = median > 0 ? roundTo(views / median, 2) : null;
    var channel = (item && item.channel) || {};
    return {
      videoId: item && item.videoId ? item.videoId : '',
      title: (item && item.title) || '',
      thumbnailUrl:
        (item && item.thumbnailUrl) ||
        (item && item.videoId ? 'https://i.ytimg.com/vi/' + item.videoId + '/mqdefault.jpg' : ''),
      channelId: channel.id || '',
      channelName: channel.name || opts.channelName || '',
      channelHandle: channel.handle || '',
      channelSubs: Number(channel.subscribers) || Number(opts.channelSubs) || 0,
      views: views,
      vph: vphOf(views, item && item.daysSincePublish),
      ageDays: Number.isFinite(Number(item && item.daysSincePublish)) ? Number(item.daysSincePublish) : null,
      medianViews: median,
      multiplier: multiplier,
      isOutlier: multiplier !== null && multiplier >= 2,
      tier: multiplier === null ? 'unknown' : scoring.outlier.viralTier(multiplier),
      type: classify(item),
      keyword: opts.keyword || ''
    };
  }

  /** Maps raw search hits to rows, using a `{ channelId: medianViews }` map. */
  function buildOutlierRows(items, medians, options) {
    var map = medians || {};
    var rows = [];
    (items || []).forEach(function (item) {
      var channelId = item && item.channel && item.channel.id;
      rows.push(outlierRow(item, channelId ? map[channelId] : 0, options));
    });
    return rows;
  }

  /**
   * Applies the Outliers tab controls: type chip, multiplier threshold, the
   * small-channel switch and the sort selector. Always stable, never mutating.
   */
  function applyFilters(rows, options) {
    var opts = options || {};
    var type = opts.type || 'all';
    var minMultiplier = Number(opts.minMultiplier) || 0;
    var smallOnly = Boolean(opts.smallOnly);
    var sort = opts.sort === 'vph' ? 'vph' : 'outlier';

    var filtered = (rows || []).filter(function (row) {
      if (type !== 'all' && row.type !== type) {
        return false;
      }
      if (minMultiplier > 0) {
        if (row.multiplier === null || row.multiplier < minMultiplier) {
          return false;
        }
      }
      if (smallOnly) {
        var subs = Number(row.channelSubs) || 0;
        if (subs <= 0 || subs >= SMALL_CHANNEL_SUBS) {
          return false;
        }
      }
      return true;
    });

    filtered.sort(function (a, b) {
      if (sort === 'vph') {
        if (b.vph !== a.vph) {
          return b.vph - a.vph;
        }
        return (b.multiplier || 0) - (a.multiplier || 0);
      }
      if ((b.multiplier || 0) !== (a.multiplier || 0)) {
        return (b.multiplier || 0) - (a.multiplier || 0);
      }
      return b.vph - a.vph;
    });

    return filtered;
  }

  /** Headline numbers for the Outliers header. */
  function summarize(rows) {
    var list = rows || [];
    var multipliers = list
      .map(function (row) {
        return Number(row.multiplier);
      })
      .filter(function (value) {
        return Number.isFinite(value) && value > 0;
      });
    var small = list.filter(function (row) {
      var subs = Number(row.channelSubs) || 0;
      return subs > 0 && subs < SMALL_CHANNEL_SUBS;
    }).length;
    var top = list.slice().sort(function (a, b) {
      return (b.multiplier || 0) - (a.multiplier || 0);
    })[0];
    return {
      count: list.length,
      outliers: list.filter(function (row) {
        return row.isOutlier;
      }).length,
      medianMultiplier: multipliers.length > 0 ? roundTo(scoring.metrics.median(multipliers), 2) : 0,
      smallChannels: small,
      topTopic: top ? top.title : ''
    };
  }

  /* ------------------------------------------------------------------ *
   * Ideas
   * ------------------------------------------------------------------ */

  var IDEA_ANGLES = [
    { key: 'proof', label: 'Proof', suffix: 'I Tested It for 7 Days' },
    { key: 'mistake', label: 'Mistake', suffix: '5 Mistakes Everyone Makes' },
    { key: 'versus', label: 'Versus', suffix: 'vs. The One Everyone Recommends' },
    { key: 'beginner', label: 'Beginner', suffix: 'Start Here (Full Beginner Guide)' },
    { key: 'speed', label: 'Speed', suffix: 'In 10 Minutes or Less' },
    { key: 'cost', label: 'Cost', suffix: 'What It Really Costs in 2026' },
    { key: 'secret', label: 'Insider', suffix: 'What Nobody Tells You' },
    { key: 'update', label: 'Update', suffix: 'The 2026 Reality Check' }
  ];

  function competitionTone(value) {
    var v = Number(value) || 0;
    if (v >= 66) {
      return 'bad';
    }
    if (v >= 40) {
      return 'worth';
    }
    return 'good';
  }

  function potentialTone(value) {
    var v = Number(value) || 0;
    if (v >= 66) {
      return 'goldmine';
    }
    if (v >= 40) {
      return 'worth';
    }
    return 'neutral';
  }

  /**
   * Daily idea cards. Deterministic from the inputs the app already measured:
   * the channel niche plus the outlier rows the user just discovered. Nothing
   * here invents search volume — the badges are explicitly relative scores.
   */
  function ideaCards(input) {
    var data = input || {};
    var channel = data.channel || {};
    var niche = String(data.niche || nicheFromChannel(channel) || '').trim();
    var outliers = Array.isArray(data.outliers) ? data.outliers : [];
    var limit = clamp(Number(data.limit) || 8, 5, 10);

    var topics = [];
    function pushTopic(topic, source, multiplier) {
      var clean = String(topic || '').replace(/\s+/g, ' ').trim();
      if (clean.length < 3) {
        return;
      }
      if (
        topics.some(function (seen) {
          return seen.topic.toLowerCase() === clean.toLowerCase();
        })
      ) {
        return;
      }
      topics.push({ topic: clean, source: source, multiplier: Number(multiplier) || 0 });
    }

    outliers
      .slice()
      .sort(function (a, b) {
        return (b.multiplier || 0) - (a.multiplier || 0);
      })
      .forEach(function (row) {
        pushTopic(row.keyword || row.title, 'outlier', row.multiplier);
      });

    if (niche) {
      pushTopic(niche, 'channel', 0);
    }

    if (topics.length === 0) {
      return [];
    }

    var cards = [];
    var index = 0;
    while (cards.length < limit && index < limit * IDEA_ANGLES.length) {
      var angle = IDEA_ANGLES[index % IDEA_ANGLES.length];
      var topic = topics[Math.floor(index / IDEA_ANGLES.length) % topics.length];
      index += 1;
      var keyword = topic.topic.length > 60 ? topic.topic.slice(0, 60) : topic.topic;
      var hook = 'Open with the single biggest claim: ' + keyword + ' — then prove it in the first 15 seconds.';
      var multiplier = topic.multiplier;
      var competition = multiplier > 0 ? clamp(Math.round(100 - multiplier * 12), 5, 95) : 55;
      var potential = multiplier > 0 ? clamp(Math.round(multiplier * 14), 10, 98) : 35;
      cards.push({
        id: angle.key + '-' + slug(keyword),
        title: titleCase(keyword) + ': ' + angle.suffix,
        keyword: keyword,
        angle: angle.label,
        hook: hook,
        competition: competition,
        competitionTone: competitionTone(competition),
        potential: potential,
        potentialTone: potentialTone(potential),
        source: topic.source,
        why:
          topic.source === 'outlier'
            ? 'This topic produced a ' + multiplier + 'x outlier in your niche. Ride the same promise.'
            : 'Your channel already ranks for this niche; a direct answer video closes the loop.'
      });
    }
    return cards;
  }

  /** 5-second opening hooks, all derived from the video's own numbers. */
  function hooksFor(input) {
    var data = input || {};
    var keyword = String(data.keyword || titleCase(data.title || 'this') || 'this').trim();
    var multiplier = Number(data.multiplier) || 0;
    var views = compactCount(data.views || 0);
    var hooks = [
      'Stop scrolling: ' + keyword + ' is easier than the videos on this page make it look.',
      'I rebuilt ' + keyword + ' from scratch — here is the 60-second version.',
      multiplier >= 2
        ? 'This angle did ' + multiplier + 'x the channel average. Here is why it works.'
        : 'Here is the part about ' + keyword + ' that nobody puts in the first minute.',
      'Three things break ' + keyword + '. Fix them in the next two minutes.',
      'If you only watch one video about ' + keyword + ', make it this one: ' + views + ' people already proved it.'
    ];
    return hooks;
  }

  /** Title + hook + script + description + tags for one tap generation. */
  function scriptFor(input) {
    var data = input || {};
    var keyword = String(data.keyword || titleCase(data.title || 'your topic') || 'your topic').trim();
    var duration = Number(data.durationSeconds) || 480;
    var engine = data.engine;
    var titles =
      engine && typeof engine.suggestTitles === 'function'
        ? engine.suggestTitles({ keyword: keyword, currentTitle: data.title || '', limit: 5, scorer: scoring.seo })
        : [];
    var tags =
      engine && typeof engine.suggestTags === 'function'
        ? engine.suggestTags({ keyword: keyword, existing: data.tags || [], limit: 15 })
        : [keyword.toLowerCase()];
    var outline =
      engine && typeof engine.outline === 'function'
        ? engine.outline({ keyword: keyword, durationSeconds: duration })
        : { text: 'Intro\nBody\nNext steps', chapters: [] };

    var chapters = Array.isArray(outline.chapters) ? outline.chapters : [];

    var descriptionParts = [];
    descriptionParts.push(
      keyword + ' — the full walkthrough, no fluff. In this video I break down exactly what works, what wastes your time, and the version I would ship today.'
    );
    descriptionParts.push('');
    if (chapters.length > 0) {
      descriptionParts.push('Chapters');
      chapters.forEach(function (chapter) {
        var stamp = engineApi.formatTimestamp(chapter.startSeconds || 0);
        descriptionParts.push(stamp + ' ' + (chapter.title || ''));
      });
      descriptionParts.push('');
    }
    descriptionParts.push('Tools and links: https://github.com/tit0dey/VidCraft');
    descriptionParts.push('');
    descriptionParts.push('If this helped, subscribe — new ' + keyword + ' breakdowns every week. Comment with the part you want expanded next.');
    var description = descriptionParts.join('\n').replace(/\n{3,}/g, '\n\n');

    var hook = hooksFor({ keyword: keyword, multiplier: data.multiplier || 0, views: data.views || 0 })[0];
    var scriptLines = [];
    scriptLines.push('HOOK (0-5s): ' + hook);
    scriptLines.push('');
    scriptLines.push('SETUP (5-25s): Show the result first, then the promise: "by the end you will have ' + keyword + ' working."');
    scriptLines.push('');
    (chapters.length > 0 ? chapters : [{ title: 'Walkthrough', startSeconds: 25 }]).forEach(function (chapter, index) {
      scriptLines.push(
        'BEAT ' + (index + 1) + ' (' + engineApi.formatTimestamp(chapter.startSeconds || index * 60) + '): ' + (chapter.title || 'Walkthrough') + ' — screen record, narrate the why, cut every pause.'
      );
    });
    scriptLines.push('');
    scriptLines.push('CTA (last 10s): Ask one specific question in the comments and point at the next video.');

    return {
      keyword: keyword,
      title: titles.length > 0 ? titles[0].title : titleCase(keyword) + ': The Full Walkthrough',
      titles: titles,
      hooks: hooksFor({ keyword: keyword, multiplier: data.multiplier || 0, views: data.views || 0 }),
      hook: hook,
      script: scriptLines.join('\n'),
      outline: outline,
      description: description,
      tags: tags,
      chapters: chapters
    };
  }

  /* ------------------------------------------------------------------ *
   * SEO workspace helpers
   * ------------------------------------------------------------------ */

  function parseTagInput(input) {
    var seen = Object.create(null);
    var out = [];
    String(input || '')
      .split(/[,\n]/)
      .forEach(function (part) {
        var tag = part
          .replace(/\s+/g, ' ')
          .trim()
          .replace(/^#+/, '')
          .replace(/[#.]+$/, '')
          .trim()
          .toLowerCase();
        if (tag.length < 2 || tag.length > 60 || seen[tag]) {
          return;
        }
        seen[tag] = true;
        out.push(tag);
      });
    return out;
  }

  function tagsToText(tags) {
    return (tags || []).join(', ');
  }

  /** Live SEO snapshot for the Optimize workspace. */
  function seoSnapshot(input) {
    var data = input || {};
    var audit = scoring.seo.audit({
      keyword: data.keyword || '',
      title: data.title || '',
      description: data.description || '',
      tags: parseTagInput(data.tags),
      thumbnailScore: Number(data.thumbnailScore) || 0,
      likes: Number(data.likes) || 0,
      comments: Number(data.comments) || 0,
      views: Number(data.views) || 0,
      durationSeconds: Number(data.durationSeconds) || 0,
      isShort: Boolean(data.isShort)
    });
    return {
      total: audit.total,
      grade: audit.grade,
      color: charts.gradeColor(audit.grade),
      parts: audit.parts,
      tips: audit.tips
    };
  }

  /** Keyword chips for the Optimize tab: autocomplete hits plus tag variants. */
  function keywordSuggestions(options) {
    var data = options || {};
    var seeds = (data.suggestions || []).map(function (value) {
      return String(value || '').trim().toLowerCase();
    });
    var base = String(data.keyword || '').trim().toLowerCase();
    var existing = parseTagInput(data.existing || []);
    var seen = Object.create(null);
    var out = [];
    function push(value) {
      var clean = String(value || '').replace(/\s+/g, ' ').trim().toLowerCase();
      if (clean.length < 3 || clean.length > 60 || seen[clean] || existing.indexOf(clean) !== -1) {
        return;
      }
      seen[clean] = true;
      out.push(clean);
    }
    seeds.forEach(push);
    if (base) {
      push(base);
      push(base + ' tutorial');
      push(base + ' for beginners');
      push('best ' + base);
    }
    return out.slice(0, Number(data.limit) || 12);
  }

  /* ------------------------------------------------------------------ *
   * Transcripts
   * ------------------------------------------------------------------ */

  function transcriptText(segments, options) {
    var opts = options || {};
    var withStamps = opts.stamps !== false;
    var list = Array.isArray(segments) ? segments : [];
    if (list.length === 0) {
      return '';
    }
    if (!withStamps) {
      return list
        .map(function (segment) {
          return String(segment.text || '').trim();
        })
        .filter(Boolean)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
    }
    var lines = [];
    var lastStamp = -1;
    list.forEach(function (segment) {
      var start = Math.max(0, Math.round(Number(segment.start) || 0));
      var text = String(segment.text || '').trim();
      if (!text) {
        return;
      }
      var stamp = Math.floor(start / 5) * 5;
      if (stamp !== lastStamp) {
        lines.push('[' + engineApi.formatTimestamp(stamp) + '] ' + text);
        lastStamp = stamp;
      } else {
        lines[lines.length - 1] += ' ' + text;
      }
    });
    return lines.join('\n');
  }

  function transcriptPreview(text, maxChars) {
    var limit = Number(maxChars) || 600;
    var clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (clean.length <= limit) {
      return clean;
    }
    return clean.slice(0, limit).replace(/\s+\S*$/, '') + '…';
  }

  /** Chapter list derived from transcript gaps, used when no outline exists. */
  function chaptersFromTranscript(segments, count) {
    var list = (Array.isArray(segments) ? segments : []).filter(function (segment) {
      return segment && String(segment.text || '').trim() !== '';
    });
    if (list.length === 0) {
      return [];
    }
    var wanted = clamp(Number(count) || 4, 3, 6);
    var step = Math.max(1, Math.floor(list.length / wanted));
    var chapters = [];
    for (var i = 0; i < wanted; i += 1) {
      var segment = list[Math.min(list.length - 1, i * step)];
      var startSeconds = Math.max(0, Math.round(Number(segment.start) || 0));
      var duplicate = chapters.some(function (chapter) {
        return chapter.startSeconds === startSeconds;
      });
      if (duplicate) {
        continue;
      }
      chapters.push({
        startSeconds: startSeconds,
        title: String(segment.text || '').replace(/\s+/g, ' ').trim().slice(0, 60) || 'Chapter ' + (i + 1)
      });
    }
    chapters.sort(function (a, b) {
      return a.startSeconds - b.startSeconds;
    });
    return chapters;
  }

  /* ------------------------------------------------------------------ *
   * Feed preview
   * ------------------------------------------------------------------ */

  /**
   * Realistic YouTube card markup for the thumbnail studio. Every interpolated
   * value is escaped; `mode` switches the compact mobile list card for the
   * wide desktop grid card.
   */
  function feedCardHtml(options) {
    var data = options || {};
    var mode = data.mode === 'mobile' ? 'mobile' : 'desktop';
    var theme = data.theme === 'light' ? 'light' : 'dark';
    var title = charts.escapeHtml(data.title || 'Your title appears here');
    var channel = charts.escapeHtml(data.channelName || 'Your channel');
    var views = charts.escapeHtml(data.viewsText || '0 views');
    var age = charts.escapeHtml(data.ageText || 'just now');
    var thumb = String(data.thumbnailUrl || '');
    var safeThumb = /^(https:\/\/|data:|blob:)/.test(thumb) ? charts.escapeHtml(thumb) : '';
    var avatar = String(data.avatarUrl || '');
    var safeAvatar = /^(https:\/\/|data:|blob:)/.test(avatar) ? charts.escapeHtml(avatar) : '';

    return (
      '<div class="yt-card yt-card--' + mode + ' yt-card--' + theme + '" data-preview="' + mode + '">' +
      '<div class="yt-card__thumb">' +
      (safeThumb
        ? '<img src="' + safeThumb + '" alt="" loading="lazy" referrerpolicy="no-referrer">'
        : '<div class="yt-card__thumb-fallback">No image</div>') +
      '<span class="yt-card__duration">' + charts.escapeHtml(data.durationText || '10:24') + '</span>' +
      '</div>' +
      '<div class="yt-card__meta">' +
      (safeAvatar ? '<img class="yt-card__avatar" src="' + safeAvatar + '" alt="" referrerpolicy="no-referrer">' : '') +
      '<div class="yt-card__text">' +
      '<div class="yt-card__title">' + title + '</div>' +
      '<div class="yt-card__sub">' + channel + '</div>' +
      '<div class="yt-card__sub">' + views + ' · ' + age + '</div>' +
      '</div></div></div>'
    );
  }

  /** WCAG relative luminance contrast ratio for two #rrggbb colours. */
  function contrastRatio(foreground, background) {
    function channel(value) {
      var c = value / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    }
    function luminance(hex) {
      var clean = String(hex || '').replace('#', '');
      if (clean.length === 3) {
        clean = clean
          .split('')
          .map(function (part) {
            return part + part;
          })
          .join('');
      }
      if (!/^[0-9a-fA-F]{6}$/.test(clean)) {
        return null;
      }
      var r = parseInt(clean.slice(0, 2), 16);
      var g = parseInt(clean.slice(2, 4), 16);
      var b = parseInt(clean.slice(4, 6), 16);
      return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    }
    var a = luminance(foreground);
    var b = luminance(background);
    if (a === null || b === null) {
      return 0;
    }
    var lighter = Math.max(a, b);
    var darker = Math.min(a, b);
    return roundTo((lighter + 0.05) / (darker + 0.05), 2);
  }

  root.VidCraftStudio = {
    VERSION: VERSION,
    SMALL_CHANNEL_SUBS: SMALL_CHANNEL_SUBS,
    FILTERS: FILTERS,
    IDEA_ANGLES: IDEA_ANGLES,
    clamp: clamp,
    roundTo: roundTo,
    compactCount: compactCount,
    relativeAge: relativeAge,
    titleCase: titleCase,
    normalizeChannelQuery: normalizeChannelQuery,
    channelSearchUrl: channelSearchUrl,
    searchUrl: searchUrl,
    suggestUrl: suggestUrl,
    videoInput: videoInput,
    nicheFromChannel: nicheFromChannel,
    classify: classify,
    vphOf: vphOf,
    outlierRow: outlierRow,
    buildOutlierRows: buildOutlierRows,
    applyFilters: applyFilters,
    summarize: summarize,
    competitionTone: competitionTone,
    potentialTone: potentialTone,
    ideaCards: ideaCards,
    hooksFor: hooksFor,
    scriptFor: scriptFor,
    parseTagInput: parseTagInput,
    tagsToText: tagsToText,
    seoSnapshot: seoSnapshot,
    keywordSuggestions: keywordSuggestions,
    transcriptText: transcriptText,
    transcriptPreview: transcriptPreview,
    chaptersFromTranscript: chaptersFromTranscript,
    feedCardHtml: feedCardHtml,
    contrastRatio: contrastRatio
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
