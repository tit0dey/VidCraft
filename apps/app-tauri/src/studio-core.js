/**
 * VidCraft studio core — every piece of app logic that does not touch the DOM.
 *
 * v1.2.0 removes the template layer completely: there are no canned idea
 * titles, no fabricated competition numbers and no hardcoded hooks. Ideas are
 * mined from the channel's own titles and tags,
 * expanded through the real autocomplete endpoint, then scored from the real
 * search results and their channel medians:
 *
 *   seed phrases  → autocomplete queries → live results + channel baselines
 *                 → competition / velocity / outlier counts → idea cards
 *                 → reason sentences that only contain measured numbers
 *
 * Coaching text is produced by a model (local or BYOK) or, when none is
 * configured, from the measured facts this module exposes. Nothing here
 * invents a number.
 *
 * The module is dependency-free and DOM-free so `node --test` can verify it
 * without a browser or a WebView.
 */
(function (root) {
  'use strict';

  var yt = root.VidCraftYtParser;
  var scoring = root.VidCraftScoring;
  var charts = root.VidCraftCharts;

  if (!yt || !scoring || !charts) {
    return;
  }

  var ORIGIN = 'https://www.youtube.com';
  var VERSION = '1.2.0';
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

  /** 1234 -> "1.2K", 1200000 -> "1.2M" (the thresholds YouTube uses). */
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
      return 'No Data';
    }
    var d = Number(days);
    if (!Number.isFinite(d) || d < 0) {
      return 'No Data';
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
    return Math.round(d / 365) + 'y ago';
  }

  /** 0..1 pressure curve used by the competition score. */
  function logScale(value, ceiling) {
    var v = Math.max(0, Number(value) || 0);
    var top = Math.max(1, Number(ceiling) || 1);
    if (v <= 0) {
      return 0;
    }
    return clamp(Math.log10(1 + v) / Math.log10(1 + top), 0, 1);
  }

  function titleCase(text) {
    return String(text || '')
      .split(/\s+/)
      .map(function (word) {
        return word.length > 0 ? word.charAt(0).toUpperCase() + word.slice(1) : word;
      })
      .join(' ');
  }

  function slug(text) {
    return String(text || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '')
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

  /** Free-text channel search (YouTube's own "type: channel" filter). */
  function channelSearchUrl(query) {
    return ORIGIN + '/results?search_query=' + encodeURIComponent(String(query || '').trim()) + '&sp=EgIQAg%253D%253D';
  }

  /**
   * Search URL for the outlier/idea pipeline. `type` is
   * 'all' | 'long' | 'shorts'; the `sp` filters are YouTube's own.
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

  var FILTER_TYPES = [
    { key: 'all', label: 'All' },
    { key: 'shorts', label: 'Shorts' },
    { key: 'long', label: 'Long-Form' }
  ];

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

  /* ------------------------------------------------------------------ *
   * Outlier rows
   * ------------------------------------------------------------------ */

  /**
   * One scored video. `medianViews` is that channel's own baseline; when it is
   * missing the row still renders but carries a null multiplier instead of a
   * guessed one.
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
   * The Outliers screen controls: only the three-way type switch and the sort.
   * Filtering is pure and never mutates the input.
   */
  function applyFilters(rows, options) {
    var opts = options || {};
    var type = opts.type || 'all';
    var sort = opts.sort === 'views' ? 'views' : 'outlier';

    var filtered = (rows || []).filter(function (row) {
      return type === 'all' || row.type === type;
    });

    filtered.sort(function (a, b) {
      if (sort === 'views') {
        return b.views - a.views;
      }
      var am = a.multiplier === null ? -1 : a.multiplier;
      var bm = b.multiplier === null ? -1 : b.multiplier;
      if (bm !== am) {
        return bm - am;
      }
      return b.views - a.views;
    });

    return filtered;
  }

  /** Headline numbers for the Outliers screen. */
  function summarize(rows) {
    var list = rows || [];
    var multipliers = list
      .map(function (row) {
        return Number(row.multiplier);
      })
      .filter(function (value) {
        return Number.isFinite(value) && value > 0;
      });
    return {
      count: list.length,
      outliers: list.filter(function (row) {
        return row.isOutlier;
      }).length,
      medianMultiplier: multipliers.length > 0 ? roundTo(scoring.metrics.median(multipliers), 2) : 0,
      smallChannels: list.filter(function (row) {
        var subs = Number(row.channelSubs) || 0;
        return subs > 0 && subs < SMALL_CHANNEL_SUBS;
      }).length
    };
  }

  /* ------------------------------------------------------------------ *
   * Seed mining — the channel's own words, never the channel name
   * ------------------------------------------------------------------ */

  var STOPWORDS = [
    'about',
    'after',
    'all',
    'also',
    'and',
    'any',
    'are',
    'but',
    'again',
    'against',
    'almost',
    'also',
    'always',
    'another',
    'around',
    'because',
    'been',
    'before',
    'being',
    'best',
    'better',
    'between',
    'both',
    'build',
    'built',
    'could',
    'does',
    'doing',
    'done',
    'down',
    'during',
    'each',
    'every',
    'for',
    'from',
    'get',
    'has',
    'had',
    'how',
    'into',
    'its',
    'from',
    'gets',
    'going',
    'good',
    'have',
    'here',
    'into',
    'just',
    'like',
    'not',
    'now',
    'off',
    'one',
    'our',
    'out',
    'made',
    'make',
    'making',
    'many',
    'more',
    'most',
    'much',
    'must',
    'need',
    'never',
    'only',
    'other',
    'over',
    'part',
    'really',
    'right',
    'should',
    'show',
    'some',
    'such',
    'than',
    'that',
    'the',
    'their',
    'them',
    'then',
    'there',
    'these',
    'they',
    'thing',
    'things',
    'this',
    'those',
    'through',
    'time',
    'today',
    'under',
    'until',
    'very',
    'want',
    'watch',
    'well',
    'were',
    'what',
    'when',
    'where',
    'which',
    'while',
    'who',
    'why',
    'will',
    'with',
    'without',
    'would',
    'your',
    'yours',
    'youre',
    'video',
    'videos',
    'full',
    'new'
  ];

  var STOPWORD_SET = Object.create(null);
  STOPWORDS.forEach(function (word) {
    STOPWORD_SET[word] = true;
  });

  function tokenize(text) {
    return String(text || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s#-]/g, ' ')
      .split(/\s+/)
      .map(function (word) {
        return word.replace(/^#+/, '').replace(/^-+|-+$/g, '');
      })
      .filter(function (word) {
        return word.length >= 3 && word.length <= 24 && !STOPWORD_SET[word] && !/^\d+$/.test(word);
      });
  }

  /**
   * Mines seed phrases from real uploads: title words, 2-word phrases that
   * repeat across titles, and the channel's own tags/description terms.
   * Weighting: tag 3, repeated bigram 2.4, title word 1. Only phrases that
   * actually appear in the channel's data are returned.
   */
  function seedPhrases(videos, options) {
    var opts = options || {};
    var limit = clamp(Number(opts.limit) || 6, 1, 12);
    var list = Array.isArray(videos) ? videos : [];
    var weights = Object.create(null);
    var counts = Object.create(null);

    function add(phrase, weight) {
      var clean = String(phrase || '').replace(/\s+/g, ' ').trim().toLowerCase();
      if (clean.length < 4 || clean.length > 48) {
        return;
      }
      weights[clean] = (weights[clean] || 0) + weight;
      counts[clean] = (counts[clean] || 0) + 1;
    }

    list.forEach(function (video) {
      var words = tokenize(video && video.title);
      words.forEach(function (word) {
        if (word.length >= 4) {
          add(word, 1);
        }
      });
      for (var i = 0; i + 1 < words.length; i += 1) {
        add(words[i] + ' ' + words[i + 1], 1.2);
      }
      (Array.isArray(video && video.tags) ? video.tags : []).forEach(function (tag) {
        var tagWords = tokenize(tag);
        if (tagWords.length > 0) {
          add(tagWords.join(' '), 3);
        }
      });
    });

    var ranked = Object.keys(weights)
      .map(function (phrase) {
        var words = phrase.split(' ');
        // A phrase repeated across uploads is the channel's real territory.
        var repeatBonus = counts[phrase] > 1 ? 1.2 : 0;
        return {
          phrase: phrase,
          weight: roundTo(weights[phrase] * (1 + repeatBonus), 2),
          hits: counts[phrase],
          words: words.length
        };
      })
      .filter(function (entry) {
        return entry.hits >= 1 && (entry.words === 1 ? entry.hits >= 2 : true);
      })
      .sort(function (a, b) {
        if (b.weight !== a.weight) {
          return b.weight - a.weight;
        }
        return a.phrase < b.phrase ? -1 : 1;
      });

    // Keep phrases unique by containment so "minecraft build" does not sit next
    // to "minecraft" forever.
    var chosen = [];
    ranked.forEach(function (entry) {
      if (chosen.length >= limit) {
        return;
      }
      var covered = chosen.some(function (seen) {
        return seen.phrase.indexOf(entry.phrase) !== -1 || entry.phrase.indexOf(seen.phrase) !== -1;
      });
      if (!covered) {
        chosen.push(entry);
      }
    });

    return chosen;
  }

  /* ------------------------------------------------------------------ *
   * Real search analysis → competition, velocity, prediction
   * ------------------------------------------------------------------ */

  /**
   * Scores one live result set. Every input is measured: view counts, ages,
   * subscriber counts and per-channel medians. Outputs:
   *
   *   competition 0-100 (higher = harder): half from how few results come from
   *               small channels, half from how much reach the median result
   *               already has;
   *   velocity    median views per hour across the results;
   *   prediction  High / Medium / Low from velocity vs competition.
   */
  function analyzeResults(items, medians, options) {
    var opts = options || {};
    var query = String(opts.query || '').trim();
    var list = (Array.isArray(items) ? items : []).filter(function (item) {
      return item && item.videoId;
    });
    var map = medians || {};

    var views = [];
    var vphs = [];
    var subs = [];
    var multipliers = [];
    var ages = [];

    list.forEach(function (item) {
      var view = Number(item.views) || 0;
      if (view > 0) {
        views.push(view);
      }
      var vph = vphOf(view, item.daysSincePublish);
      if (vph > 0) {
        vphs.push(vph);
      }
      if (Number.isFinite(Number(item.daysSincePublish))) {
        ages.push(Number(item.daysSincePublish));
      }
      var channelId = item.channel && item.channel.id;
      var channelSubs = Number(item.channel && item.channel.subscribers) || 0;
      if (channelSubs > 0) {
        subs.push(channelSubs);
      }
      var median = channelId ? Number(map[channelId]) || 0 : 0;
      if (median > 0 && view > 0) {
        multipliers.push(view / median);
      }
    });

    var medianViews = views.length > 0 ? scoring.metrics.median(views) : 0;
    var medianVph = vphs.length > 0 ? scoring.metrics.median(vphs) : 0;
    var smallCount = subs.filter(function (value) {
      return value < SMALL_CHANNEL_SUBS;
    }).length;
    var smallShare = subs.length > 0 ? smallCount / subs.length : 0;
    var dominance = medianViews > 0 ? medianViews / (medianViews + SMALL_CHANNEL_SUBS) : 0;
    var competition =
      views.length === 0 && subs.length === 0
        ? null
        : clamp(Math.round(100 * (0.55 * (1 - smallShare) + 0.45 * dominance)), 5, 95);
    var outliers = multipliers.filter(function (value) {
      return value >= 2;
    }).length;

    return {
      query: query,
      count: list.length,
      measuredViews: views.length,
      medianViews: medianViews,
      medianVph: roundTo(medianVph, 1),
      medianAgeDays: ages.length > 0 ? roundTo(scoring.metrics.median(ages), 1) : null,
      medianSubs: subs.length > 0 ? scoring.metrics.median(subs) : 0,
      smallChannels: smallCount,
      measuredChannels: subs.length,
      smallShare: roundTo(smallShare, 2),
      outliers: outliers,
      measuredBaselines: multipliers.length,
      topMultiplier: multipliers.length > 0 ? roundTo(Math.max.apply(null, multipliers), 2) : null,
      competition: competition,
      velocity: Math.round(medianVph),
      prediction: predictionOf({ competition: competition, velocity: medianVph, outliers: outliers })
    };
  }

  /** High / Medium / Low from the measured pressure and speed. */
  function predictionOf(analysis) {
    var raw = analysis && analysis.competition;
    if (raw === null || raw === undefined || !Number.isFinite(Number(raw))) {
      return 'No Data';
    }
    var competition = Number(raw);
    var velocity = Number(analysis.velocity) || 0;
    var outliers = Number(analysis.outliers) || 0;
    if (competition <= 40 && (velocity >= 250 || outliers >= 2)) {
      return 'High';
    }
    if (competition <= 65 && (velocity >= 80 || outliers >= 1)) {
      return 'Medium';
    }
    return 'Low';
  }

  /** The measured one-liner behind an idea card. Numbers only. */
  function reasonFor(analysis) {
    var parts = [];
    if (analysis.medianViews > 0) {
      parts.push(
        'Median ' +
          compactCount(analysis.medianViews) +
          ' views across ' +
          analysis.measuredViews +
          ' of ' +
          analysis.count +
          ' results'
      );
    }
    if (analysis.measuredChannels > 0) {
      parts.push(
        analysis.smallChannels +
          ' of ' +
          analysis.measuredChannels +
          ' channels are under ' +
          compactCount(SMALL_CHANNEL_SUBS) +
          ' subs'
      );
    }
    if (analysis.outliers > 0 && analysis.topMultiplier !== null) {
      parts.push('the biggest hit runs ' + analysis.topMultiplier + 'x its channel median');
    }
    if (analysis.medianVph > 0) {
      parts.push('median ' + compactCount(analysis.velocity) + ' views/hour');
    }
    if (parts.length === 0) {
      return 'No measurements for this query yet.';
    }
    return parts.join('; ') + '.';
  }

  /**
   * Turns analyses into the idea deck. The topic is the real query string the
   * autocomplete endpoint returned, so nothing is synthesised.
   */
  function buildIdeas(analyses, options) {
    var opts = options || {};
    var limit = clamp(Number(opts.limit) || 10, 1, 10);
    var seen = Object.create(null);
    var cards = [];

    (Array.isArray(analyses) ? analyses : []).forEach(function (analysis) {
      var query = String(analysis && analysis.query ? analysis.query : '').replace(/\s+/g, ' ').trim();
      var key = query.toLowerCase();
      if (query.length < 4 || seen[key]) {
        return;
      }
      seen[key] = true;
      cards.push({
        id: 'idea-' + slug(query),
        topic: query,
        title: query.charAt(0).toUpperCase() + query.slice(1),
        competition: analysis.competition,
        velocity: analysis.velocity,
        prediction: analysis.prediction,
        outliers: analysis.outliers,
        medianViews: analysis.medianViews,
        resultCount: analysis.count,
        smallChannels: analysis.smallChannels,
        measuredChannels: analysis.measuredChannels,
        topMultiplier: analysis.topMultiplier,
        reason: reasonFor(analysis),
        searchUrl: searchUrl(query, 'all')
      });
    });

    var rank = { High: 0, Medium: 1, Low: 2, 'No Data': 3 };
    cards.sort(function (a, b) {
      var pa = rank[a.prediction] === undefined ? 3 : rank[a.prediction];
      var pb = rank[b.prediction] === undefined ? 3 : rank[b.prediction];
      if (pa !== pb) {
        return pa - pb;
      }
      var ca = a.competition === null ? 101 : a.competition;
      var cb = b.competition === null ? 101 : b.competition;
      if (ca !== cb) {
        return ca - cb;
      }
      return b.velocity - a.velocity;
    });

    return cards.slice(0, limit);
  }

  /* ------------------------------------------------------------------ *
   * Coaching context (data only — the model writes the prose)
   * ------------------------------------------------------------------ */

  /**
   * A compact, factual context block. It is passed to the model as data, so
   * the model can reason about the channel instead of guessing. Fields with no
   * measurement are omitted rather than filled with zeros.
   */
  function coachContextBlock(context) {
    var data = context || {};
    var channel = data.channel || {};
    var block = {};

    if (channel.title) {
      block.channel = {
        title: channel.title,
        handle: channel.handle || undefined,
        subscribers: Number(channel.subscribers) || undefined,
        medianViews: Number(data.channelMedianViews) || undefined,
        uploadsMeasured: Number(channel.sample) || undefined
      };
    }
    if (Array.isArray(data.recentTitles) && data.recentTitles.length > 0) {
      block.recentUploads = data.recentTitles.slice(0, 10);
    }
    if (Array.isArray(data.recentTags) && data.recentTags.length > 0) {
      block.recentTags = data.recentTags.slice(0, 20);
    }
    if (data.video) {
      block.video = data.video;
    }
    if (data.audit) {
      block.seoAudit = data.audit;
    }
    if (data.thumbnail) {
      block.thumbnailAudit = data.thumbnail;
    }
    if (data.outliers && data.outliers.length > 0) {
      block.outlierResults = data.outliers.slice(0, 5);
    }
    if (data.ideas && data.ideas.length > 0) {
      block.ideaCandidates = data.ideas.slice(0, 5);
    }
    if (data.transcriptExcerpt) {
      block.transcriptExcerpt = String(data.transcriptExcerpt).slice(0, 1800);
    }
    return JSON.stringify(block, null, 2);
  }

  /** Instruction for the model. Rules, not prose. */
  function coachSystemPrompt() {
    return [
      'You are VidCraft Coach, a YouTube growth strategist embedded in an offline-first studio app.',
      'You receive a JSON block of measurements taken from public YouTube pages: channel medians, real view counts, views per hour, SEO audit parts, thumbnail audit parts, live search results and candidate idea queries.',
      'Rules:',
      '1. Only cite numbers that appear in the JSON. If a field is missing, say it is not measured instead of estimating it.',
      '2. Never invent search volume, click-through rate, revenue or watch time; they are not public.',
      '3. Be concrete and short: lead with the recommendation, then the evidence from the JSON.',
      '4. Titles, hooks and scripts must be original prose based on the measured topic, never a list of generic phrases.',
      '5. Use markdown: short paragraphs, "-" bullets, and numbered lists for steps.',
      '6. If the user asks for a video breakdown, use the measured metrics, the SEO parts and the transcript excerpt when present.'
    ].join('\n');
  }

  /**
   * Builds the chat payload: system instruction, the measurement block, prior
   * turns and the new question. `history` is `[{role, content}]` from the UI.
   */
  function coachMessages(input) {
    var data = input || {};
    var messages = [{ role: 'system', content: coachSystemPrompt() }];
    var block = coachContextBlock(data.context);
    if (block !== '{}') {
      messages.push({
        role: 'user',
        content: 'Measurements available for this session (JSON):\n```json\n' + block + '\n```'
      });
      messages.push({ role: 'assistant', content: 'Measurements loaded. Ask away.' });
    }
    (Array.isArray(data.history) ? data.history : []).forEach(function (turn) {
      var role = turn && turn.role === 'assistant' ? 'assistant' : 'user';
      var content = String((turn && turn.content) || '').slice(0, 4000);
      if (content) {
        messages.push({ role: role, content: content });
      }
    });
    var question = String(data.question || '').trim();
    if (question) {
      messages.push({ role: 'user', content: question.slice(0, 4000) });
    }
    return messages;
  }

  /**
   * The offline answer: measured facts only, no generated prose. Used when no
   * model is configured so the app never fabricates advice.
   */
  function offlineFacts(context) {
    var data = context || {};
    var facts = [];
    var channel = data.channel || {};
    if (Number(data.channelMedianViews) > 0) {
      facts.push(
        'Channel median: ' +
          compactCount(data.channelMedianViews) +
          ' views across ' +
          (Number(channel.sample) || 0) +
          ' measured uploads.'
      );
    }
    if (data.video && Number(data.video.views) > 0) {
      var line =
        'This video: ' +
        compactCount(data.video.views) +
        ' views · ' +
        compactCount(Number(data.video.vph) || 0) +
        ' views/hour';
      if (Number(data.video.multiplier) > 0) {
        line += ' · ' + data.video.multiplier + 'x the channel median';
      }
      facts.push(line + '.');
    }
    if (data.audit && Array.isArray(data.audit.tips)) {
      data.audit.tips.slice(0, 3).forEach(function (tip) {
        facts.push('SEO ' + tip.id + ': ' + Math.round(tip.pointsAvailable) + ' points available — ' + tip.message);
      });
    }
    if (data.thumbnail && Array.isArray(data.thumbnail.tips)) {
      data.thumbnail.tips.slice(0, 2).forEach(function (tip) {
        facts.push('Thumbnail ' + tip.id + ': ' + Math.round(tip.pointsAvailable) + ' points available — ' + tip.message);
      });
    }
    if (Array.isArray(data.outliers) && data.outliers.length > 0) {
      var top = data.outliers[0];
      facts.push(
        'Top measured outlier: “' +
          String(top.title || '').slice(0, 80) +
          '” at ' +
          (top.multiplier === null ? 'no baseline' : top.multiplier + 'x') +
          ' with ' +
          compactCount(Number(top.vph) || 0) +
          ' views/hour.'
      );
    }
    if (Array.isArray(data.ideas) && data.ideas.length > 0) {
      facts.push(
        'Best measured idea: “' +
          data.ideas[0].topic +
          '” (competition ' +
          data.ideas[0].competition +
          '/100, prediction ' +
          data.ideas[0].prediction +
          ').'
      );
    }
    return facts;
  }

  /* ------------------------------------------------------------------ *
   * SEO workspace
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

  /**
   * Score-ring colours from the matte palette only. The shared chart helper
   * ships a brighter neon set for the browser extension; the app's ring uses
   * the tokens the design system defines.
   */
  var GRADE_COLORS = {
    S: '#22C55E',
    A: '#22C55E',
    B: '#F59E0B',
    C: '#F59E0B',
    D: '#EF4444'
  };

  function gradeColor(grade) {
    return GRADE_COLORS[grade] || GRADE_COLORS.D;
  }

  /** Live SEO snapshot for the Optimize screen. */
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
      color: gradeColor(audit.grade),
      parts: audit.parts,
      tips: audit.tips,
      topFix: audit.tips.length > 0 ? audit.tips[0] : null
    };
  }

  /**
   * Keyword chips for the Optimize screen. Only real strings: whatever the
   * autocomplete endpoint returned, minus the tags already on the video.
   */
  function keywordSuggestions(options) {
    var data = options || {};
    var existing = parseTagInput(data.existing || []);
    var base = String(data.keyword || '').trim().toLowerCase();
    var seen = Object.create(null);
    var out = [];
    (Array.isArray(data.suggestions) ? data.suggestions : []).forEach(function (value) {
      var clean = String(value || '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
      if (clean.length < 3 || clean.length > 60 || seen[clean] || existing.indexOf(clean) !== -1) {
        return;
      }
      if (clean === base) {
        return;
      }
      seen[clean] = true;
      out.push(clean);
    });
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
        lines.push('[' + formatTimestamp(stamp) + '] ' + text);
        lastStamp = stamp;
      } else {
        lines[lines.length - 1] += ' ' + text;
      }
    });
    return lines.join('\n');
  }

  function formatTimestamp(seconds) {
    var total = Math.max(0, Math.round(Number(seconds) || 0));
    var h = Math.floor(total / 3600);
    var m = Math.floor((total % 3600) / 60);
    var s = total % 60;
    var ss = s < 10 ? '0' + s : String(s);
    if (h > 0) {
      return h + ':' + (m < 10 ? '0' + m : String(m)) + ':' + ss;
    }
    return m + ':' + ss;
  }

  function transcriptPreview(text, maxChars) {
    var limit = Number(maxChars) || 600;
    var clean = String(text || '').replace(/\s+/g, ' ').trim();
    if (clean.length <= limit) {
      return clean;
    }
    return clean.slice(0, limit).replace(/\s+\S*$/, '') + '…';
  }

  /** Distinct, ascending chapters sampled from the caption track. */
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
        title: String(segment.text || '').replace(/\s+/g, ' ').trim().slice(0, 60)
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
    FILTER_TYPES: FILTER_TYPES,
    STOPWORDS: STOPWORDS,
    clamp: clamp,
    roundTo: roundTo,
    compactCount: compactCount,
    relativeAge: relativeAge,
    logScale: logScale,
    titleCase: titleCase,
    normalizeChannelQuery: normalizeChannelQuery,
    channelSearchUrl: channelSearchUrl,
    searchUrl: searchUrl,
    suggestUrl: suggestUrl,
    videoInput: videoInput,
    classify: classify,
    vphOf: vphOf,
    outlierRow: outlierRow,
    buildOutlierRows: buildOutlierRows,
    applyFilters: applyFilters,
    summarize: summarize,
    tokenize: tokenize,
    seedPhrases: seedPhrases,
    analyzeResults: analyzeResults,
    predictionOf: predictionOf,
    reasonFor: reasonFor,
    buildIdeas: buildIdeas,
    coachContextBlock: coachContextBlock,
    coachSystemPrompt: coachSystemPrompt,
    coachMessages: coachMessages,
    offlineFacts: offlineFacts,
    parseTagInput: parseTagInput,
    tagsToText: tagsToText,
    seoSnapshot: seoSnapshot,
    keywordSuggestions: keywordSuggestions,
    transcriptText: transcriptText,
    formatTimestamp: formatTimestamp,
    transcriptPreview: transcriptPreview,
    chaptersFromTranscript: chaptersFromTranscript,
    gradeColor: gradeColor,
    feedCardHtml: feedCardHtml,
    contrastRatio: contrastRatio
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
