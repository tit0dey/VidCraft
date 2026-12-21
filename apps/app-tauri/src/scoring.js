/* AUTO-GENERATED from apps/extension/src/scoring.js by scripts/vendor.mjs - do not edit. */
/**
 * VidCraft scoring engine.
 *
 * This is the exact JavaScript mirror of `packages/core-rust/src/*.rs`. The two
 * implementations are kept in lockstep by `fixtures/golden.tsv`, which both test
 * suites parse:
 *
 *   - Rust: `packages/core-rust/tests/golden_parity.rs`
 *   - JS:   `apps/extension/test/scoring.test.js`
 *
 * Rules for editing this file:
 *   1. Every formula must have a byte-for-byte twin in the Rust crate.
 *   2. Keep the operation order identical - floating point is not associative.
 *   3. Round with `roundTo` (half away from zero), never `Math.round`.
 *   4. Load it as a classic script (manifest), require it (Node) or import it
 *      (WebView); it is deliberately UMD so all three work with zero build step.
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.VidCraftScoring = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var VERSION = '1.0.0';

  /* ------------------------------------------------------------------ *
   * Shared numeric helpers (mirror: metrics.rs)
   * ------------------------------------------------------------------ */

  /** Rounds half away from zero to `places` decimals. */
  function roundTo(x, places) {
    if (!Number.isFinite(x)) {
      return 0;
    }
    var m = Math.pow(10, places);
    var scaled = x * m;
    var r = scaled >= 0 ? Math.floor(scaled + 0.5) : -Math.floor(-scaled + 0.5);
    return r / m;
  }

  /** Clamps `v` into `[lo, hi]`. */
  function clamp(v, lo, hi) {
    if (!Number.isFinite(v)) {
      return lo;
    }
    if (v < lo) {
      return lo;
    }
    if (v > hi) {
      return hi;
    }
    return v;
  }

  function hasDigit(s) {
    return /[0-9]/.test(s);
  }

  function chars(s) {
    return Array.prototype.slice.call(String(s));
  }

  function charLen(s) {
    return chars(s).length;
  }

  function firstNChars(s, n) {
    return chars(s).slice(0, n).join('');
  }

  /* ------------------------------------------------------------------ *
   * metrics.rs
   * ------------------------------------------------------------------ */

  var metrics = {};

  metrics.vph = function (views, hoursSincePublish) {
    if (!views || views === 0 || !Number.isFinite(hoursSincePublish)) {
      return 0;
    }
    var hours = hoursSincePublish < 1 ? 1 : hoursSincePublish;
    return roundTo(views / hours, 2);
  };

  metrics.engagementRate = function (likes, comments, views) {
    if (!views) {
      return 0;
    }
    var rate = ((likes + comments) / views) * 100;
    return roundTo(clamp(rate, 0, 100), 3);
  };

  metrics.weightedEngagementRate = function (likes, comments, views) {
    if (!views) {
      return 0;
    }
    var rate = ((likes + comments * 2) / views) * 100;
    return roundTo(clamp(rate, 0, 100), 3);
  };

  metrics.median = function (values) {
    var v = [];
    for (var i = 0; i < values.length; i += 1) {
      if (Number.isFinite(values[i])) {
        v.push(values[i]);
      }
    }
    if (v.length === 0) {
      return 0;
    }
    v.sort(function (a, b) {
      return a - b;
    });
    var n = v.length;
    var m = n % 2 === 1 ? v[(n - 1) / 2] : (v[n / 2 - 1] + v[n / 2]) / 2;
    return roundTo(m, 4);
  };

  metrics.mean = function (values) {
    var sum = 0;
    var n = 0;
    for (var i = 0; i < values.length; i += 1) {
      if (Number.isFinite(values[i])) {
        sum += values[i];
        n += 1;
      }
    }
    if (n === 0) {
      return 0;
    }
    return roundTo(sum / n, 4);
  };

  metrics.stddev = function (values) {
    var finite = [];
    for (var i = 0; i < values.length; i += 1) {
      if (Number.isFinite(values[i])) {
        finite.push(values[i]);
      }
    }
    if (finite.length < 2) {
      return 0;
    }
    var sum = 0;
    for (var j = 0; j < finite.length; j += 1) {
      sum += finite[j];
    }
    var mu = sum / finite.length;
    var acc = 0;
    for (var k = 0; k < finite.length; k += 1) {
      var d = finite[k] - mu;
      acc += d * d;
    }
    return roundTo(Math.sqrt(acc / finite.length), 4);
  };

  metrics.coefficientOfVariation = function (values) {
    var mu = metrics.mean(values);
    if (mu <= 0) {
      return 0;
    }
    return roundTo(metrics.stddev(values) / mu, 4);
  };

  metrics.engagementScore = function (rate) {
    if (!Number.isFinite(rate) || rate <= 0) {
      return 0;
    }
    return roundTo(clamp(100 * (1 - Math.exp(-rate / 4)), 0, 100), 2);
  };

  metrics.uploadCadence = function (agesDays) {
    var ages = [];
    for (var i = 0; i < agesDays.length; i += 1) {
      if (Number.isFinite(agesDays[i]) && agesDays[i] >= 0) {
        ages.push(agesDays[i]);
      }
    }
    ages.sort(function (a, b) {
      return a - b;
    });

    var uploadsLast28d = 0;
    for (var a = 0; a < ages.length; a += 1) {
      if (ages[a] <= 28) {
        uploadsLast28d += 1;
      }
    }

    var gaps = [];
    for (var g = 1; g < ages.length; g += 1) {
      gaps.push(ages[g] - ages[g - 1]);
    }

    var medianGapDays = metrics.median(gaps);
    var consistency;
    if (gaps.length < 2) {
      consistency = 0.5;
    } else {
      var mu = metrics.mean(gaps);
      if (mu <= 0) {
        consistency = 1;
      } else {
        consistency = roundTo(clamp(1 - metrics.stddev(gaps) / mu, 0, 1), 4);
      }
    }
    var frequency = clamp(uploadsLast28d / 8, 0, 1);
    var cadenceScore = roundTo(clamp(consistency * 60 + frequency * 40, 0, 100), 2);

    return {
      uploadsLast28d: uploadsLast28d,
      medianGapDays: medianGapDays,
      consistency: consistency,
      cadenceScore: cadenceScore
    };
  };

  metrics.percentile = function (sample, value) {
    var v = [];
    for (var i = 0; i < sample.length; i += 1) {
      if (Number.isFinite(sample[i])) {
        v.push(sample[i]);
      }
    }
    if (v.length === 0) {
      return 0;
    }
    v.sort(function (a, b) {
      return a - b;
    });
    var below = 0;
    var equal = 0;
    for (var j = 0; j < v.length; j += 1) {
      if (v[j] < value) {
        below += 1;
      } else if (v[j] === value) {
        equal += 1;
      }
    }
    return roundTo(clamp(((below + equal / 2) / v.length) * 100, 0, 100), 2);
  };

  /* ------------------------------------------------------------------ *
   * outlier.rs
   * ------------------------------------------------------------------ */

  var outlier = {};

  outlier.multiplier = function (views, channelMedianViews) {
    if (!Number.isFinite(channelMedianViews) || channelMedianViews <= 0) {
      return 0;
    }
    return roundTo(views / channelMedianViews, 2);
  };

  outlier.viralTier = function (multiplier) {
    if (!Number.isFinite(multiplier) || multiplier < 1.5) {
      return 'baseline';
    }
    if (multiplier < 3) {
      return 'solid';
    }
    if (multiplier < 6) {
      return 'strong';
    }
    if (multiplier < 12) {
      return 'viral';
    }
    return 'mega';
  };

  outlier.recencyWeight = function (ageDays) {
    if (!Number.isFinite(ageDays)) {
      return 0;
    }
    var age = ageDays < 0 ? 0 : ageDays;
    return roundTo(clamp(Math.exp(-age / 30), 0, 1), 4);
  };

  outlier.score = function (multiplier, ageDays) {
    if (!Number.isFinite(multiplier) || multiplier <= 0) {
      return 0;
    }
    return roundTo(multiplier * (0.25 + 0.75 * outlier.recencyWeight(ageDays)), 2);
  };

  outlier.verdict = function (views, channelMedianViews, ageDays) {
    var multiplier = outlier.multiplier(views, channelMedianViews);
    return {
      multiplier: multiplier,
      tier: outlier.viralTier(multiplier),
      score: outlier.score(multiplier, ageDays),
      isOutlier: multiplier >= 2
    };
  };

  /* ------------------------------------------------------------------ *
   * grade (lib.rs)
   * ------------------------------------------------------------------ */

  function grade(score) {
    if (!Number.isFinite(score)) {
      return 'D';
    }
    if (score >= 90) {
      return 'S';
    }
    if (score >= 80) {
      return 'A';
    }
    if (score >= 65) {
      return 'B';
    }
    if (score >= 50) {
      return 'C';
    }
    return 'D';
  }

  /* ------------------------------------------------------------------ *
   * seo.rs
   * ------------------------------------------------------------------ */

  var POWER_WORDS = [
    'secret', 'proven', 'ultimate', 'free', 'fast', 'easy', 'best', 'new', 'how', 'why', 'stop',
    'never', 'instantly', 'actually', 'finally', 'nobody', 'mistake', 'truth', 'real', 'complete',
    'beginner', 'expert', 'cheap', 'simple', 'honest'
  ];

  var CTA_WORDS = [
    'subscribe', 'comment', 'like', 'follow', 'download', 'watch', 'join', 'share', 'visit',
    'grab', 'get', 'learn', 'try', 'start'
  ];

  var seo = {};

  function digitOf(ch) {
    return ch >= '0' && ch <= '9' ? ch.charCodeAt(0) - 48 : null;
  }

  seo.parseTimestampMarker = function (s) {
    var cs = chars(s);
    var i = 0;
    var minutes = 0;
    while (i < cs.length && i < 2 && digitOf(cs[i]) !== null) {
      minutes = minutes * 10 + digitOf(cs[i]);
      i += 1;
    }
    if (i === 0 || i >= cs.length || cs[i] !== ':') {
      return null;
    }
    if (i + 2 >= cs.length) {
      return null;
    }
    var s1 = digitOf(cs[i + 1]);
    var s2 = digitOf(cs[i + 2]);
    if (s1 === null || s2 === null || s1 > 5) {
      return null;
    }
    return minutes * 60 + s1 * 10 + s2;
  };

  seo.chaptersScore = function (description) {
    var count = 0;
    var firstIsZero = false;
    var seenFirst = false;
    var lines = String(description).split(/\r?\n/);
    for (var i = 0; i < lines.length; i += 1) {
      var line = lines[i].replace(/^\s+/, '');
      var seconds = seo.parseTimestampMarker(line);
      if (seconds !== null) {
        if (!seenFirst) {
          firstIsZero = seconds === 0;
          seenFirst = true;
        }
        count += 1;
      }
    }
    if (count >= 3 && firstIsZero) {
      return 3;
    }
    if (count >= 3) {
      return 2;
    }
    if (count >= 1) {
      return 1;
    }
    return 0;
  };

  seo.extractHashtags = function (description) {
    var out = [];
    var tokens = String(description).split(/\s+/);
    for (var i = 0; i < tokens.length; i += 1) {
      var token = tokens[i];
      if (token.charAt(0) === '#') {
        var match = token.slice(1).match(/^[\p{L}\p{N}_]*/u);
        var tag = (match ? match[0] : '').toLowerCase();
        if (tag.length > 0 && out.indexOf(tag) === -1) {
          out.push(tag);
        }
      }
    }
    return out;
  };

  function isShoutingWord(word) {
    var letters = 0;
    var hasLower = false;
    for (var i = 0; i < word.length; i += 1) {
      var ch = word[i];
      if (/[A-Za-z]/.test(ch)) {
        letters += 1;
        if (ch === ch.toLowerCase()) {
          hasLower = true;
        }
      }
    }
    return letters >= 4 && !hasLower;
  }

  function containsWord(lower, words) {
    for (var i = 0; i < words.length; i += 1) {
      if (lower.indexOf(words[i]) !== -1) {
        return true;
      }
    }
    return false;
  }

  seo.titleScore = function (input) {
    var title = String(input.title || '').replace(/^\s+|\s+$/g, '');
    if (title.length === 0) {
      return 0;
    }
    var len = charLen(title);
    var lenPts;
    if (len >= 40 && len <= 70) {
      lenPts = 10;
    } else if (len > 70 && len < 100) {
      lenPts = 10 - ((len - 70) / 30) * 6;
    } else if (len >= 100) {
      lenPts = 1;
    } else if (len >= 25) {
      lenPts = 7;
    } else if (len >= 15) {
      lenPts = 4;
    } else {
      lenPts = 1;
    }

    var kw = String(input.keyword || '').replace(/^\s+|\s+$/g, '').toLowerCase();
    var lower = title.toLowerCase();
    var kwPts;
    if (kw.length === 0) {
      kwPts = 3;
    } else if (firstNChars(lower, 30).indexOf(kw) !== -1) {
      kwPts = 5;
    } else if (lower.indexOf(kw) !== -1) {
      kwPts = 3;
    } else {
      kwPts = 0;
    }

    var numberPts = hasDigit(title) ? 3 : 0;
    var powerPts = containsWord(lower, POWER_WORDS) ? 4 : 0;

    var words = title.split(/[^A-Za-z0-9]+/);
    var shouting = 0;
    for (var w = 0; w < words.length; w += 1) {
      if (isShoutingWord(words[w])) {
        shouting += 1;
      }
    }
    var bangs = (title.match(/!/g) || []).length;
    var questions = (title.match(/\?/g) || []).length;
    var punctuationExcess = bangs > 1 || questions > 1;
    var hygienePts = shouting > 0 || punctuationExcess ? 0 : 3;

    return roundTo(lenPts + kwPts + numberPts + powerPts + hygienePts, 2);
  };

  seo.descriptionScore = function (input) {
    var desc = String(input.description || '').replace(/^\s+|\s+$/g, '');
    if (desc.length === 0) {
      return 0;
    }
    var len = charLen(desc);
    var lenPts;
    if (len >= 250) {
      lenPts = 8;
    } else if (len >= 100) {
      lenPts = 5;
    } else if (len >= 1) {
      lenPts = 2;
    } else {
      lenPts = 0;
    }

    var kw = String(input.keyword || '').replace(/^\s+|\s+$/g, '').toLowerCase();
    var lower = desc.toLowerCase();
    var kwPts = kw.length === 0 || firstNChars(lower, 150).indexOf(kw) !== -1 ? 4 : 0;
    var chapterPts = seo.chaptersScore(desc);
    var linkPts = lower.indexOf('http://') !== -1 || lower.indexOf('https://') !== -1 ? 2 : 0;
    var ctaPts = containsWord(lower, CTA_WORDS) ? 3 : 0;
    return roundTo(lenPts + kwPts + chapterPts + linkPts + ctaPts, 2);
  };

  seo.tagsScore = function (tags) {
    var cleaned = [];
    for (var i = 0; i < tags.length; i += 1) {
      var t = String(tags[i]).replace(/^\s+|\s+$/g, '').toLowerCase();
      if (t.length > 0) {
        cleaned.push(t);
      }
    }
    var n = cleaned.length;

    var countPts;
    if (n === 0) {
      countPts = 0;
    } else if (n >= 8 && n <= 15) {
      countPts = 7;
    } else if (n >= 5 && n <= 7) {
      countPts = 5;
    } else if (n >= 16 && n <= 25) {
      countPts = 5;
    } else if (n <= 4) {
      countPts = 3;
    } else {
      countPts = 2;
    }

    var totalChars = 0;
    for (var c = 0; c < cleaned.length; c += 1) {
      totalChars += charLen(cleaned[c]);
    }
    var lenPts = totalChars <= 480 ? 3 : 1;

    var hasSingle = false;
    var hasMulti = false;
    for (var s = 0; s < cleaned.length; s += 1) {
      var words = cleaned[s].split(/\s+/);
      if (words.length === 1 && charLen(cleaned[s]) >= 3) {
        hasSingle = true;
      }
      if (words.length >= 3) {
        hasMulti = true;
      }
    }
    var mixPts;
    if (n === 0) {
      mixPts = 0;
    } else if (hasSingle && hasMulti) {
      mixPts = 3;
    } else if (hasSingle || hasMulti) {
      mixPts = 2;
    } else {
      mixPts = 0;
    }

    var unique = [];
    for (var u = 0; u < cleaned.length; u += 1) {
      if (unique.indexOf(cleaned[u]) === -1) {
        unique.push(cleaned[u]);
      }
    }
    var uniquePts = n === 0 ? 0 : unique.length === n ? 2 : 0;

    return roundTo(countPts + lenPts + mixPts + uniquePts, 2);
  };

  seo.metadataScore = function (input) {
    var hashtags = seo.extractHashtags(input.description || '');
    var htCount = hashtags.length;
    var htPts;
    if (htCount >= 1 && htCount <= 3) {
      htPts = 3;
    } else if (htCount > 15) {
      htPts = 0;
    } else {
      htPts = 1;
    }

    var duration = Number(input.durationSeconds) || 0;
    var shortPts;
    if (input.isShort) {
      shortPts = duration <= 60 ? 3 : 1;
    } else {
      shortPts = duration >= 61 ? 3 : 2;
    }

    var kw = String(input.keyword || '').replace(/^\s+|\s+$/g, '').toLowerCase();
    var kwHtPts;
    if (kw.length === 0) {
      kwHtPts = 1;
    } else {
      var found = false;
      for (var i = 0; i < hashtags.length; i += 1) {
        if (hashtags[i].indexOf(kw) !== -1) {
          found = true;
        }
      }
      kwHtPts = found ? 2 : 0;
    }

    var titleLower = String(input.title || '').replace(/^\s+|\s+$/g, '').toLowerCase();
    var descLower = String(input.description || '').replace(/^\s+|\s+$/g, '').toLowerCase();
    var noDupPts;
    if (titleLower.length === 0) {
      noDupPts = 1;
    } else if (descLower.indexOf(titleLower) === 0) {
      noDupPts = 0;
    } else {
      noDupPts = 2;
    }

    return roundTo(htPts + shortPts + kwHtPts + noDupPts, 2);
  };

  function tipFor(part) {
    var lost = roundTo(part.possible - part.earned, 2);
    if (lost < 1) {
      return null;
    }
    var id = part.key;
    var message;
    switch (part.key) {
      case 'title':
        message = 'Rewrite the title: aim for 40-70 characters, front-load the keyword, add a number and one power word. ' + lost + ' pts available.';
        break;
      case 'description':
        message = 'Expand the description to 250+ characters with the keyword in the first 150, 3+ timestamped chapters, a link and one CTA. ' + lost + ' pts available.';
        break;
      case 'tags':
        message = 'Use 8-15 unique tags mixing one short head term with two or three long-tail phrases. ' + lost + ' pts available.';
        break;
      case 'thumbnail':
        message = 'Fix thumbnail legibility: 1280x720, high luminance contrast, at most ~4 dominant colours and 5-25% text coverage. ' + lost + ' pts available.';
        break;
      case 'engagement':
        message = 'Lift engagement: ask one specific question in the first 30 seconds and pin a reply-able comment. ' + lost + ' pts available.';
        break;
      default:
        message = 'Tidy metadata: keep 1-3 hashtags below the description, avoid repeating the title verbatim and match the duration to the format. ' + lost + ' pts available.';
        break;
    }
    return {
      id: id,
      severity: lost >= 5 ? 'critical' : lost >= 2.5 ? 'warning' : 'idea',
      message: message,
      pointsAvailable: lost
    };
  }

  seo.audit = function (input) {
    var rate = metrics.engagementRate(input.likes || 0, input.comments || 0, input.views || 0);
    var parts = [
      { key: 'title', label: 'Title', earned: seo.titleScore(input), possible: 25 },
      { key: 'description', label: 'Description', earned: seo.descriptionScore(input), possible: 20 },
      { key: 'tags', label: 'Tags', earned: seo.tagsScore(input.tags || []), possible: 15 },
      {
        key: 'thumbnail',
        label: 'Thumbnail',
        earned: roundTo(clamp(Number(input.thumbnailScore) || 0, 0, 100) / 100 * 15, 2),
        possible: 15
      },
      {
        key: 'engagement',
        label: 'Engagement',
        earned: roundTo(metrics.engagementScore(rate) / 100 * 15, 2),
        possible: 15
      },
      { key: 'metadata', label: 'Metadata', earned: seo.metadataScore(input), possible: 10 }
    ];

    var total = 0;
    var tips = [];
    for (var i = 0; i < parts.length; i += 1) {
      total += parts[i].earned;
      var tip = tipFor(parts[i]);
      if (tip) {
        tips.push(tip);
      }
    }
    total = roundTo(total, 2);
    tips.sort(function (a, b) {
      if (b.pointsAvailable !== a.pointsAvailable) {
        return b.pointsAvailable - a.pointsAvailable;
      }
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });

    return { total: total, grade: grade(total), parts: parts, tips: tips, engagementRate: rate };
  };

  /* ------------------------------------------------------------------ *
   * keyword.rs
   * ------------------------------------------------------------------ */

  var keyword = {};

  function logScale(value, ceiling) {
    var v = Number.isFinite(value) && value > 0 ? value : 0;
    if (ceiling <= 0) {
      return 0;
    }
    return clamp(Math.log10(1 + v) / Math.log10(1 + ceiling), 0, 1);
  }

  keyword.verdictFor = function (demand, competition, opportunity) {
    if (opportunity >= 65 && demand >= 45 && competition <= 60) {
      return 'Goldmine';
    }
    if (opportunity >= 45) {
      return 'Worth Targeting';
    }
    if (opportunity >= 25) {
      return 'Crowded';
    }
    return 'Avoid';
  };

  keyword.score = function (suggestionCount, lettersWithResults, serp) {
    var stats = serp || {};
    var topViews = stats.topViews || [];
    var topVph = stats.topVph || [];
    var totalResults = stats.totalResults || 0;

    if (suggestionCount === 0 && totalResults === 0 && topViews.length === 0) {
      return { demand: 0, competition: 0, opportunity: 0, ease: 0, verdict: 'No Data' };
    }

    var suggestions = suggestionCount;
    var letters = clamp(lettersWithResults, 0, 26);

    var depth = logScale(suggestions, 200);
    var breadth = letters / 26;
    var views = logScale(metrics.median(topViews), 1000000);
    var newest = Number.isFinite(stats.daysSinceNewestUpload) ? stats.daysSinceNewestUpload : 0;
    var freshness = clamp(Math.exp(-Math.max(newest, 0) / 45), 0, 1);

    var demandRaw = depth * 35 + breadth * 25 + views * 25 + freshness * 15;
    var demand = roundTo(clamp(demandRaw, 0, 100), 2);

    var denom = Math.max(totalResults, 1);
    var smallRatio = clamp((stats.smallChannelCount || 0) / denom, 0, 1);
    var viewPressure = logScale(metrics.median(topViews), 1000000);
    var vphPressure = logScale(metrics.median(topVph), 500);
    var authority = logScale(stats.medianChannelSubs || 0, 1000000);

    var competitionRaw = viewPressure * 40 + (1 - smallRatio) * 30 + vphPressure * 20 + authority * 10;
    var competition = roundTo(clamp(competitionRaw, 0, 100), 2);

    var ease = roundTo(clamp(100 - competition, 0, 100), 2);
    var opportunity = roundTo(clamp(Math.sqrt(demand * ease), 0, 100), 2);

    return {
      demand: demand,
      competition: competition,
      opportunity: opportunity,
      ease: ease,
      verdict: keyword.verdictFor(demand, competition, opportunity)
    };
  };

  keyword.signals = function (suggestionCount, lettersWithResults, serp) {
    var stats = serp || {};
    var newest = Number.isFinite(stats.daysSinceNewestUpload) ? stats.daysSinceNewestUpload : 0;
    return [
      { key: 'autocomplete_depth', value: roundTo(logScale(suggestionCount, 200) * 100, 2), weight: 35 },
      {
        key: 'autocomplete_breadth',
        value: roundTo((clamp(lettersWithResults, 0, 26) / 26) * 100, 2),
        weight: 25
      },
      { key: 'serp_views', value: roundTo(logScale(metrics.median(stats.topViews || []), 1000000) * 100, 2), weight: 25 },
      {
        key: 'serp_freshness',
        value: roundTo(clamp(Math.exp(-Math.max(newest, 0) / 45), 0, 1) * 100, 2),
        weight: 15
      }
    ];
  };

  /* ------------------------------------------------------------------ *
   * timing.rs
   * ------------------------------------------------------------------ */

  var timing = { DAYS: 7, HOURS: 24, CELLS: 168, PRIOR_STRENGTH: 1, PRIOR_FRACTION: 0.4 };

  timing.analyze = function (samples) {
    var CELLS = 168;
    var sums = new Float64Array(CELLS);
    var counts = new Uint32Array(CELLS);
    var total = 0;
    var n = 0;
    var peak = 0;

    for (var i = 0; i < samples.length; i += 1) {
      var s = samples[i];
      if (!s || s.weekday >= 7 || s.hour >= 24 || !Number.isFinite(s.vph) || s.vph < 0) {
        continue;
      }
      var idx = s.weekday * 24 + s.hour;
      sums[idx] += s.vph;
      counts[idx] += 1;
      total += s.vph;
      n += 1;
      if (s.vph > peak) {
        peak = s.vph;
      }
    }

    var globalMean = n > 0 ? total / n : 0;
    var priorMean = globalMean * timing.PRIOR_FRACTION;

    var smoothed = new Float64Array(CELLS);
    var maxValue = 0;
    for (var c = 0; c < CELLS; c += 1) {
      var v = (sums[c] + timing.PRIOR_STRENGTH * priorMean) / (counts[c] + timing.PRIOR_STRENGTH);
      smoothed[c] = v;
      if (v > maxValue) {
        maxValue = v;
      }
    }

    var cells = [];
    for (var k = 0; k < CELLS; k += 1) {
      cells.push(maxValue > 0 ? roundTo((smoothed[k] / maxValue) * 100, 1) : 0);
    }

    var candidates = [];
    for (var day = 0; day < 7; day += 1) {
      for (var hour = 0; hour < 23; hour += 1) {
        var observed = counts[day * 24 + hour] + counts[day * 24 + hour + 1];
        if (observed === 0) {
          continue;
        }
        var a = smoothed[day * 24 + hour];
        var b = smoothed[day * 24 + hour + 1];
        candidates.push({ score: roundTo((a + b) / 2, 4), weekday: day, startHour: hour });
      }
    }
    candidates.sort(function (x, y) {
      if (y.score !== x.score) {
        return y.score - x.score;
      }
      if (x.weekday !== y.weekday) {
        return x.weekday - y.weekday;
      }
      return y.startHour - x.startHour;
    });

    var topWindows = [];
    var usedDays = [];
    for (var w = 0; w < candidates.length; w += 1) {
      var cand = candidates[w];
      if (cand.score <= 0) {
        break;
      }
      if (usedDays.indexOf(cand.weekday) !== -1) {
        continue;
      }
      usedDays.push(cand.weekday);
      topWindows.push({
        weekday: cand.weekday,
        startHour: cand.startHour,
        endHour: cand.startHour + 2,
        score: roundTo(cand.score, 2)
      });
      if (topWindows.length === 3) {
        break;
      }
    }

    return {
      cells: cells,
      topWindows: topWindows,
      peakVph: roundTo(peak, 2),
      bestWeekday: topWindows.length > 0 ? topWindows[0].weekday : -1,
      sampleCount: n
    };
  };

  /* ------------------------------------------------------------------ *
   * thumbnail.rs
   * ------------------------------------------------------------------ */

  var thumbnail = {};

  thumbnail.lumaStats = function (grid, width, height) {
    if (!grid || grid.length === 0 || width === 0 || height === 0 || grid.length < width * height) {
      return { meanLuma: 0, lumaStddev: 0, edgeDensity: 0 };
    }
    var n = width * height;
    var sum = 0;
    for (var i = 0; i < n; i += 1) {
      sum += grid[i];
    }
    var mean = sum / n;
    var acc = 0;
    for (var j = 0; j < n; j += 1) {
      var d = grid[j] - mean;
      acc += d * d;
    }
    var stddev = Math.sqrt(acc / n);

    var edges = 0;
    var pairs = 0;
    for (var y = 0; y < height; y += 1) {
      for (var x = 0; x < width; x += 1) {
        var value = grid[y * width + x];
        if (x + 1 < width) {
          pairs += 1;
          if (Math.abs(grid[y * width + x + 1] - value) > 18) {
            edges += 1;
          }
        }
        if (y + 1 < height) {
          pairs += 1;
          if (Math.abs(grid[(y + 1) * width + x] - value) > 18) {
            edges += 1;
          }
        }
      }
    }
    var edgeDensity = pairs === 0 ? 0 : edges / pairs;
    return {
      meanLuma: roundTo(mean, 4),
      lumaStddev: roundTo(stddev, 4),
      edgeDensity: roundTo(edgeDensity, 4)
    };
  };

  thumbnail.resolutionScore = function (width, height) {
    if (width >= 1280 && height >= 720) {
      return 25;
    }
    var scale = Math.min(width / 1280, height / 720);
    return roundTo(clamp(scale, 0, 1) * 25, 2);
  };

  thumbnail.aspectScore = function (width, height) {
    if (height === 0) {
      return 0;
    }
    var ratio = width / height;
    var target = 16 / 9;
    var diff = Math.abs(ratio - target);
    if (diff <= 0.02) {
      return 15;
    }
    if (diff <= 0.08) {
      return 10;
    }
    if (diff <= 0.2) {
      return 5;
    }
    return 0;
  };

  thumbnail.contrastScore = function (lumaStddev) {
    if (!Number.isFinite(lumaStddev)) {
      return 2;
    }
    if (lumaStddev >= 60) {
      return 20;
    }
    if (lumaStddev <= 20) {
      return roundTo(clamp(lumaStddev / 20 * 2, 0, 2), 2);
    }
    return roundTo(2 + ((lumaStddev - 20) / 40) * 18, 2);
  };

  thumbnail.luminanceScore = function (meanLuma) {
    if (!Number.isFinite(meanLuma)) {
      return 0;
    }
    if (meanLuma >= 90 && meanLuma <= 170) {
      return 15;
    }
    var distance = meanLuma < 90 ? 90 - meanLuma : meanLuma - 170;
    return roundTo(clamp(15 - distance * 0.35, 2, 15), 2);
  };

  thumbnail.clutterScore = function (colorCount, edgeDensity) {
    var colors = colorCount;
    var colorFactor;
    if (colors <= 45) {
      colorFactor = 1;
    } else if (colors >= 120) {
      colorFactor = 0.3;
    } else {
      colorFactor = 1 - ((colors - 45) / 75) * 0.7;
    }
    var edges = Number.isFinite(edgeDensity) ? clamp(edgeDensity, 0, 1) : 0;
    var edgeFactor;
    if (edges <= 0.35) {
      edgeFactor = 1;
    } else if (edges >= 0.85) {
      edgeFactor = 0.2;
    } else {
      edgeFactor = 1 - ((edges - 0.35) / 0.5) * 0.8;
    }
    return roundTo(clamp(15 * colorFactor * edgeFactor, 0, 15), 2);
  };

  thumbnail.textScore = function (textAreaRatio) {
    if (!Number.isFinite(textAreaRatio) || textAreaRatio < 0) {
      return 0;
    }
    if (textAreaRatio >= 0.05 && textAreaRatio <= 0.25) {
      return 10;
    }
    if (textAreaRatio < 0.05) {
      return roundTo(clamp((textAreaRatio / 0.05) * 10, 0, 10), 2);
    }
    if (textAreaRatio <= 0.4) {
      return roundTo(10 - ((textAreaRatio - 0.25) / 0.15) * 7, 2);
    }
    return 0;
  };

  function thumbTipFor(part) {
    var lost = roundTo(part.possible - part.earned, 2);
    if (lost < 1) {
      return null;
    }
    var messages = {
      resolution: 'Export at 1280x720 or larger - small thumbnails get softened on mobile feeds.',
      aspect: 'Crop to 16:9 (1280x720); off-ratio thumbnails are letterboxed or cropped by YouTube.',
      contrast: 'Raise luminance contrast above 60 between subject and background so the thumbnail reads at 120px wide.',
      luminance: 'Rebalance exposure toward a 90-170 mean luminance - neither muddy nor blown out.',
      clutter: 'Simplify: keep roughly 4 dominant colours and a calm background so the subject pops.',
      text: "Cover 5-25% of the frame with text so it stays legible after YouTube's crop."
    };
    return {
      id: part.key,
      severity: lost >= 5 ? 'critical' : lost >= 2.5 ? 'warning' : 'idea',
      message: messages[part.key] + ' ' + lost + ' pts available.',
      pointsAvailable: lost
    };
  }

  thumbnail.audit = function (input) {
    var parts = [
      { key: 'resolution', label: 'Resolution', earned: thumbnail.resolutionScore(input.width || 0, input.height || 0), possible: 25 },
      { key: 'aspect', label: 'Aspect ratio', earned: thumbnail.aspectScore(input.width || 0, input.height || 0), possible: 15 },
      { key: 'contrast', label: 'Contrast', earned: thumbnail.contrastScore(input.lumaStddev), possible: 20 },
      { key: 'luminance', label: 'Exposure', earned: thumbnail.luminanceScore(input.meanLuma), possible: 15 },
      { key: 'clutter', label: 'Clarity', earned: thumbnail.clutterScore(input.colorCount || 0, input.edgeDensity), possible: 15 },
      { key: 'text', label: 'Text coverage', earned: thumbnail.textScore(input.textAreaRatio), possible: 10 }
    ];
    var total = 0;
    var tips = [];
    for (var i = 0; i < parts.length; i += 1) {
      total += parts[i].earned;
      var tip = thumbTipFor(parts[i]);
      if (tip) {
        tips.push(tip);
      }
    }
    total = roundTo(total, 2);
    tips.sort(function (a, b) {
      if (b.pointsAvailable !== a.pointsAvailable) {
        return b.pointsAvailable - a.pointsAvailable;
      }
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
    return { total: total, grade: grade(total), parts: parts, tips: tips };
  };

  return {
    VERSION: VERSION,
    roundTo: roundTo,
    clamp: clamp,
    grade: grade,
    metrics: metrics,
    outlier: outlier,
    seo: seo,
    keyword: keyword,
    timing: timing,
    thumbnail: thumbnail,
    POWER_WORDS: POWER_WORDS,
    CTA_WORDS: CTA_WORDS
  };
});
