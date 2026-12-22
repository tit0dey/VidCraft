/* AUTO-GENERATED from packages/yt-parser/src/index.js by scripts/vendor.mjs - do not edit. */
/**
 * VidCraft zero-API YouTube extractor.
 *
 * Everything here works from bytes the browser already downloaded:
 *
 *   - `ytInitialPlayerResponse` / `ytInitialData` embedded in watch, search,
 *     channel and Shorts HTML
 *   - the caption track list inside the player response (for transcripts)
 *   - the Studio analytics table, read from the DOM by the extension
 *
 * There is no YouTube Data API call, no key, no proxy and no server. Parsing is
 * deliberately defensive: YouTube ships a different JSON shape every few weeks,
 * so lookups are structural (`collectByKey`) instead of hardcoded paths.
 *
 * UMD: require() it in Node, `<script>` it in the extension, import it anywhere.
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.VidCraftYtParser = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var VERSION = '1.2.0';

  /* ------------------------------------------------------------------ *
   * Generic JSON walking
   * ------------------------------------------------------------------ */

  /**
   * Extracts the JSON literal that follows `marker` in `html`.
   *
   * Handles `var ytInitialData = {...};</script>`, `window["ytInitialData"] =`,
   * `{"ytInitialData":` and the `)]}'` XSSI prefix used by YouTube endpoints.
   * Strings and escapes are tracked so braces inside strings never end the
   * scan early.
   */
  function extractJsonAfter(html, marker) {
    if (typeof html !== 'string' || typeof marker !== 'string') {
      return null;
    }
    var at = html.indexOf(marker);
    if (at === -1) {
      return null;
    }
    var i = at + marker.length;
    // Skip `=`, whitespace and quotes until the opening bracket.
    while (i < html.length && html.charAt(i) !== '{' && html.charAt(i) !== '[') {
      i += 1;
    }
    if (i >= html.length) {
      return null;
    }
    var start = i;
    var depth = 0;
    var inString = false;
    var escaped = false;
    for (; i < html.length; i += 1) {
      var ch = html.charAt(i);
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === '\\') {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
      } else if (ch === '"') {
        inString = true;
      } else if (ch === '{' || ch === '[') {
        depth += 1;
      } else if (ch === '}' || ch === ']') {
        depth -= 1;
        if (depth === 0) {
          var raw = html.slice(start, i + 1);
          try {
            return JSON.parse(raw);
          } catch (err) {
            return null;
          }
        }
      }
    }
    return null;
  }

  function extractYtInitialData(html) {
    return (
      extractJsonAfter(html, 'ytInitialData') ||
      extractJsonAfter(html, 'window["ytInitialData"]') ||
      null
    );
  }

  function extractPlayerResponse(html) {
    return (
      extractJsonAfter(html, 'ytInitialPlayerResponse') ||
      extractJsonAfter(html, 'window["ytInitialPlayerResponse"]') ||
      null
    );
  }

  /** Depth-first collection of every value stored under `key`. */
  function collectByKey(node, key, limit, out, depth) {
    var results = out || [];
    var max = limit || 200;
    var level = depth || 0;
    if (results.length >= max || level > 40 || node === null || typeof node !== 'object') {
      return results;
    }
    if (Array.isArray(node)) {
      for (var i = 0; i < node.length && results.length < max; i += 1) {
        collectByKey(node[i], key, max, results, level + 1);
      }
      return results;
    }
    for (var prop in node) {
      if (!Object.prototype.hasOwnProperty.call(node, prop)) {
        continue;
      }
      if (prop === key) {
        results.push(node[prop]);
        if (results.length >= max) {
          return results;
        }
      }
      collectByKey(node[prop], key, max, results, level + 1);
      if (results.length >= max) {
        return results;
      }
    }
    return results;
  }

  function findByKey(node, key, limit) {
    var all = collectByKey(node, key, limit || 1);
    return all.length > 0 ? all[0] : null;
  }

  /**
   * Flattens every YouTube text node shape into a plain string:
   * `{simpleText}`, `{runs:[{text}]}`, `{content}`, or a bare string.
   */
  function textOf(node) {
    if (node === null || node === undefined) {
      return '';
    }
    if (typeof node === 'string') {
      return node;
    }
    if (typeof node === 'number') {
      return String(node);
    }
    if (Array.isArray(node)) {
      var parts = [];
      for (var i = 0; i < node.length; i += 1) {
        parts.push(textOf(node[i]));
      }
      return parts.join('').replace(/\s+/g, ' ').trim();
    }
    if (typeof node === 'object') {
      if (typeof node.simpleText === 'string') {
        return node.simpleText;
      }
      if (typeof node.content === 'string') {
        return node.content;
      }
      if (Array.isArray(node.runs)) {
        return textOf(node.runs);
      }
      if (typeof node.text === 'string') {
        return node.text;
      }
      if (node.accessibility && node.accessibility.accessibilityData) {
        return textOf(node.accessibility.accessibilityData.label);
      }
    }
    return '';
  }

  /**
   * Joins every human-readable string inside a renderer tree. YouTube moves
   * text between `simpleText`, `content` and `runs` at will, so header parsing
   * searches the flattened text instead of a hardcoded path.
   */
  function flattenText(node, max) {
    var out = [];
    var limit = max || 64;
    function walk(current, depth) {
      if (out.length >= limit || current === null || current === undefined || depth > 12) {
        return;
      }
      if (typeof current === 'string') {
        out.push(current);
        return;
      }
      if (typeof current === 'number' || typeof current === 'boolean') {
        return;
      }
      if (Array.isArray(current)) {
        for (var i = 0; i < current.length; i += 1) {
          walk(current[i], depth + 1);
        }
        return;
      }
      if (typeof current !== 'object') {
        return;
      }
      if (typeof current.simpleText === 'string') {
        out.push(current.simpleText);
      }
      if (typeof current.content === 'string') {
        out.push(current.content);
      }
      if (Array.isArray(current.runs)) {
        for (var r = 0; r < current.runs.length; r += 1) {
          if (current.runs[r] && typeof current.runs[r].text === 'string') {
            out.push(current.runs[r].text);
          }
        }
      }
      for (var key in current) {
        if (!Object.prototype.hasOwnProperty.call(current, key)) {
          continue;
        }
        if (key === 'simpleText' || key === 'content' || key === 'runs') {
          continue;
        }
        walk(current[key], depth + 1);
      }
    }
    walk(node, 0);
    return out.join(' ').replace(/\s+/g, ' ').trim();
  }

  /** Reads a `<meta property="og:title">` style tag out of raw HTML. */
  function metaContent(html, property) {
    if (typeof html !== 'string') {
      return '';
    }
    var re = new RegExp('<meta[^>]+(?:property|name)=["\']' + property + '["\'][^>]*>', 'i');
    var tag = html.match(re);
    if (!tag) {
      return '';
    }
    var contentMatch = tag[0].match(/content=["']([^"']*)["']/i);
    return contentMatch ? decodeEntities(contentMatch[1]) : '';
  }

  /* ------------------------------------------------------------------ *
   * Number / duration / date parsing
   * ------------------------------------------------------------------ */

  var MULTIPLIERS = { k: 1e3, m: 1e6, b: 1e9, thousand: 1e3, million: 1e6, billion: 1e9 };

  /**
   * Reads a view count out of a Shorts payload.
   *
   * Shorts never carried `viewCountText` consistently: current
   * `shortsLockupViewModel`s put the count in `overlayMetadata.secondaryText`,
   * older `reelItemRenderer`s use `viewCountText`, and mobile payloads only
   * expose `accessibilityText` ("1.1M views - play Short"). `primaryText` is
   * the **title**, so treating it as a count is what produced the "0 views"
   * bug. Every candidate is validated against a views/plays pattern before it
   * is parsed, so a title can never be read as a number.
   */
  function shortsViewText(lockup) {
    if (!lockup || typeof lockup !== 'object') {
      return '';
    }
    var overlay = lockup.overlayMetadata || {};
    var candidates = [
      textOf(lockup.viewCountText),
      textOf(lockup.shortViewCountText),
      textOf(overlay.secondaryText),
      textOf(overlay.primaryText && overlay.primaryText.accessibilityText),
      textOf(lockup.accessibilityText),
      textOf(lockup.contentMetadata && lockup.contentMetadata.viewCountText)
    ];
    for (var i = 0; i < candidates.length; i += 1) {
      var match = String(candidates[i] || '').match(/([\d][\d.,]*\s*[KMB]?)\s*(?:views?|plays?)\b/i);
      if (match) {
        return match[0];
      }
      // A bare count ("12K") is accepted only when the whole candidate is one.
      if (/^\s*[\d][\d.,]*\s*(?:[KMB])?\s*$/i.test(String(candidates[i] || ''))) {
        return candidates[i];
      }
    }
    return '';
  }

  /**
   * Parses YouTube's abbreviated counts: "1,234,567 views", "1.2K", "3.4M",
   * "12K subscribers", "No views", "1.5B", "1.234 views", "999".
   */
  function parseCount(input) {
    if (input === null || input === undefined) {
      return 0;
    }
    if (typeof input === 'number') {
      return Number.isFinite(input) && input > 0 ? Math.round(input) : 0;
    }
    var text = String(input).replace(/\u00a0/g, ' ').trim().toLowerCase();
    if (text === '' || /^no\b/.test(text) || /^none\b/.test(text)) {
      return 0;
    }
    var match = text.match(/([\d.,]+)\s*(k|m|b|thousand|million|billion)?(?![a-z])/);
    if (!match) {
      return 0;
    }
    var raw = match[1];
    var suffix = match[2] || '';
    var value;
    if (suffix) {
      // "1.2K" - dot is decimal, comma is a thousands separator.
      value = Number(raw.replace(/,/g, ''));
    } else if (/^\d{1,3}(\.\d{3})+$/.test(raw)) {
      // "1.234.567" (European thousands separators)
      value = Number(raw.replace(/\./g, ''));
    } else {
      // "1,234,567" or "1234"
      value = Number(raw.replace(/,/g, ''));
    }
    if (!Number.isFinite(value) || value < 0) {
      return 0;
    }
    return Math.round(value * (MULTIPLIERS[suffix] || 1));
  }

  /** Parses "12:34", "1:02:03" or "9:07" into seconds. */
  function parseDuration(input) {
    if (input === null || input === undefined) {
      return 0;
    }
    if (typeof input === 'number') {
      return Number.isFinite(input) && input > 0 ? Math.round(input) : 0;
    }
    var text = String(input).trim();
    if (text === '') {
      return 0;
    }
    var parts = text.split(':');
    if (parts.length > 3) {
      return 0;
    }
    var seconds = 0;
    for (var i = 0; i < parts.length; i += 1) {
      var piece = parts[i].replace(/\D/g, '');
      if (piece === '') {
        return 0;
      }
      seconds = seconds * 60 + Number(piece);
    }
    return seconds;
  }

  var MONTHS = {
    jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3,
    may: 4, jun: 5, june: 5, jul: 6, july: 6, aug: 7, august: 7, sep: 8, sept: 8,
    september: 8, oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11
  };

  /** Parses "Oct 5, 2024", "5 Oct 2024" or "2024-10-05" into a UTC date. */
  function parseAbsoluteDate(input) {
    if (!input) {
      return null;
    }
    var text = String(input).trim().replace(/\s+/g, ' ');
    var iso = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (iso) {
      return new Date(Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])));
    }
    var mdy = text.match(/([a-z]+)\.?\s+(\d{1,2}),?\s+(\d{4})/i);
    if (mdy && MONTHS[mdy[1].toLowerCase()] !== undefined) {
      return new Date(Date.UTC(Number(mdy[3]), MONTHS[mdy[1].toLowerCase()], Number(mdy[2])));
    }
    var dmy = text.match(/(\d{1,2})\s+([a-z]+)\.?\s+(\d{4})/i);
    if (dmy && MONTHS[dmy[2].toLowerCase()] !== undefined) {
      return new Date(Date.UTC(Number(dmy[3]), MONTHS[dmy[2].toLowerCase()], Number(dmy[1])));
    }
    return null;
  }

  var UNIT_DAYS = {
    second: 1 / 86400,
    minute: 1 / 1440,
    hour: 1 / 24,
    day: 1,
    week: 7,
    month: 30.44,
    year: 365.25
  };

  /**
   * Parses "2 days ago", "Streamed 3 hours ago", "Premiered Oct 5, 2024" and
   * returns `{ daysAgo, date }`. `now` is injectable so tests stay stable.
   */
  function parsePublishInfo(input, now) {
    var reference = now instanceof Date ? now : new Date();
    var text = textOf(input).replace(/\u00a0/g, ' ').trim();
    if (text === '') {
      return { daysAgo: null, date: null, text: '' };
    }
    var relative = text.match(/(\d+)\s*(second|minute|hour|day|week|month|year)s?\s+ago/i);
    if (relative) {
      var days = Number(relative[1]) * UNIT_DAYS[relative[2].toLowerCase()];
      var relDate = new Date(reference.getTime() - days * 86400000);
      return { daysAgo: Math.round(days * 100) / 100, date: relDate, text: text };
    }
    if (/\b(just now|moments ago|today)\b/i.test(text)) {
      return { daysAgo: 0, date: reference, text: text };
    }
    if (/\byesterday\b/i.test(text)) {
      return { daysAgo: 1, date: new Date(reference.getTime() - 86400000), text: text };
    }
    var absolute = parseAbsoluteDate(text);
    if (absolute) {
      var age = (reference.getTime() - absolute.getTime()) / 86400000;
      return {
        daysAgo: Math.round(Math.max(0, age) * 100) / 100,
        date: absolute,
        text: text
      };
    }
    return { daysAgo: null, date: null, text: text };
  }

  function isoDate(date) {
    if (!date || !(date instanceof Date) || Number.isNaN(date.getTime())) {
      return null;
    }
    return date.toISOString().slice(0, 10);
  }

  /* ------------------------------------------------------------------ *
   * Watch page
   * ------------------------------------------------------------------ */

  function parseHashtags(description) {
    var seen = [];
    var tokens = String(description || '').split(/\s+/);
    for (var i = 0; i < tokens.length; i += 1) {
      var token = tokens[i];
      if (token.charAt(0) === '#') {
        var tag = token.slice(1).replace(/[^\p{L}\p{N}_]/gu, '');
        if (tag && seen.indexOf(tag) === -1) {
          seen.push(tag);
        }
      }
    }
    return seen;
  }

  function splitTags(keywords) {
    if (!keywords) {
      return [];
    }
    if (Array.isArray(keywords)) {
      return keywords.map(function (t) { return String(t).trim(); }).filter(Boolean);
    }
    return String(keywords)
      .split(',')
      .map(function (t) { return t.trim(); })
      .filter(Boolean);
  }

  function likeCountFrom(initialData) {
    var buttons = collectByKey(initialData, 'likeButtonViewModel', 4);
    for (var i = 0; i < buttons.length; i += 1) {
      var labels = collectByKey(buttons[i], 'accessibilityText', 8);
      for (var j = 0; j < labels.length; j += 1) {
        var label = textOf(labels[j]);
        if (!label) {
          continue;
        }
        var people = label.match(/([\d][\d.,]*)\s*(k|m|b)?\s+(?:other\s+)?people/i);
        if (people) {
          return parseCount(people[1] + (people[2] || ''));
        }
        var trailing = label.match(/([\d][\d.,]*)\s*(k|m|b)?\s+likes?\b/i);
        if (trailing) {
          return parseCount(trailing[1] + (trailing[2] || ''));
        }
        var plain = label.match(/^([\d][\d.,]*\s*(?:k|m|b)?)$/i);
        if (plain) {
          return parseCount(plain[1]);
        }
      }
    }
    var likes = collectByKey(initialData, 'likeCountEntity', 4);
    for (var k = 0; k < likes.length; k += 1) {
      var text = textOf(likes[k]);
      if (text) {
        return parseCount(text);
      }
    }
    return 0;
  }

  function commentCountFrom(initialData) {
    var counts = collectByKey(initialData, 'commentCount', 6);
    for (var i = 0; i < counts.length; i += 1) {
      var node = counts[i];
      var text = textOf(node && node.commentCount ? node.commentCount : node);
      if (text && /\d/.test(text)) {
        return parseCount(text);
      }
    }
    var headers = collectByKey(initialData, 'commentsEntryPointHeaderRenderer', 2);
    for (var j = 0; j < headers.length; j += 1) {
      var header = headers[j];
      var headerText = textOf(header && header.commentCount);
      if (headerText) {
        return parseCount(headerText);
      }
    }
    return 0;
  }

  function parseWatchPage(html, options) {
    var opts = options || {};
    var player = extractPlayerResponse(html);
    var initial = extractYtInitialData(html);
    if (!player && !initial) {
      return null;
    }
    var details = (player && player.videoDetails) || {};
    var micro = (player && player.microformat && player.microformat.playerMicroformatRenderer) || {};

    var primary = findByKey(initial, 'videoPrimaryInfoRenderer');
    var secondary = findByKey(initial, 'videoSecondaryInfoRenderer');
    var owner = (secondary && secondary.owner && secondary.owner.videoOwnerRenderer) || micro.owner || {};

    var viewsText =
      textOf(primary && primary.viewCount && primary.viewCount.videoViewCountRenderer && primary.viewCount.videoViewCountRenderer.viewCount) ||
      textOf(micro.viewCount) ||
      textOf(collectByKey(initial, 'viewCount', 2)[0]);
    if (!viewsText && details.viewCount) {
      viewsText = String(details.viewCount);
    }

    var publishText =
      textOf(primary && primary.dateText) ||
      textOf(micro.publishDate) ||
      textOf(micro.uploadDate) ||
      '';
    var publish = parsePublishInfo(publishText, opts.now);

    var likesText = textOf(primary && primary.videoActions && findByKey(primary.videoActions, 'likeCount'));
    var likes = likesText ? parseCount(likesText) : likeCountFrom(initial);

    var views = parseCount(viewsText);
    var duration = parseDuration(details.lengthSeconds);
    var tags = splitTags(details.keywords);
    var description = details.shortDescription || textOf(secondary && secondary.attributedDescription) || '';
    var title = details.title || textOf(primary && primary.title) || '';
    var channelName = details.author || textOf(owner.title) || '';
    var channelId =
      details.channelId ||
      (owner.navigationEndpoint && owner.navigationEndpoint.browseEndpoint && owner.navigationEndpoint.browseEndpoint.browseId) ||
      '';
    var subscribersText = textOf(owner.subscriberCountText);
    var handle = textOf(owner.title && owner.title.runs && owner.title.runs[0] && owner.title.runs[0].navigationEndpoint && owner.title.runs[0].navigationEndpoint.browseEndpoint && owner.title.runs[0].navigationEndpoint.browseEndpoint.canonicalBaseUrl);

    var record = {
      videoId: details.videoId || opts.videoId || '',
      url: 'https://www.youtube.com/watch?v=' + (details.videoId || opts.videoId || ''),
      title: title.trim(),
      channel: {
        name: channelName.trim(),
        id: channelId,
        handle: handle || '',
        subscribers: parseCount(subscribersText),
        subscribersText: subscribersText
      },
      views: views,
      viewsText: viewsText,
      likes: likes,
      comments: commentCountFrom(initial),
      durationSeconds: duration,
      publishDate: isoDate(publish.date),
      publishText: publishText,
      daysSincePublish: publish.daysAgo,
      tags: tags,
      hashtags: parseHashtags(description),
      description: description,
      isShort: duration > 0 ? duration <= 60 : /\/shorts\//.test(String(opts.url || '')),
      isLive: Boolean(details.isLiveContent),
      category: micro.category || '',
      thumbnailUrl:
        (details.thumbnail && details.thumbnail.thumbnails && details.thumbnail.thumbnails.length
          ? details.thumbnail.thumbnails[details.thumbnail.thumbnails.length - 1].url
          : 'https://i.ytimg.com/vi/' + (details.videoId || opts.videoId || '') + '/hqdefault.jpg'),
      source: 'watch'
    };
    return record;
  }

  /* ------------------------------------------------------------------ *
   * Search / feed / channel / shorts
   * ------------------------------------------------------------------ */

  function pickThumbnail(renderer) {
    var thumb = renderer && renderer.thumbnail;
    if (thumb && Array.isArray(thumb.thumbnails) && thumb.thumbnails.length > 0) {
      return thumb.thumbnails[thumb.thumbnails.length - 1].url;
    }
    return '';
  }

  function videoRendererToItem(renderer, now) {
    if (!renderer || !renderer.videoId) {
      return null;
    }
    var viewsText = textOf(renderer.viewCountText) || textOf(renderer.shortViewCountText);
    if (!viewsText) {
      viewsText = shortsViewText(renderer);
    }
    var navigationUrl =
      (renderer.navigationEndpoint &&
        renderer.navigationEndpoint.commandMetadata &&
        renderer.navigationEndpoint.commandMetadata.webCommandMetadata &&
        renderer.navigationEndpoint.commandMetadata.webCommandMetadata.url) ||
      '';
    var publishedText = textOf(renderer.publishedTimeText);
    var publish = parsePublishInfo(publishedText, now);
    var durationText = textOf(renderer.lengthText);
    var channelName = textOf(renderer.ownerText) || textOf(renderer.longBylineText) || textOf(renderer.shortBylineText);
    var channelId = '';
    var byline = renderer.ownerText || renderer.longBylineText || renderer.shortBylineText;
    if (byline && Array.isArray(byline.runs) && byline.runs[0] && byline.runs[0].navigationEndpoint) {
      var browse = byline.runs[0].navigationEndpoint.browseEndpoint;
      channelId = (browse && browse.browseId) || '';
    }
    return {
      videoId: renderer.videoId,
      url: 'https://www.youtube.com/watch?v=' + renderer.videoId,
      title: textOf(renderer.title).trim(),
      channel: { name: channelName.trim(), id: channelId },
      views: parseCount(viewsText),
      viewsText: viewsText,
      publishText: publishedText,
      daysSincePublish: publish.daysAgo,
      publishDate: isoDate(publish.date),
      durationSeconds: parseDuration(durationText),
      isLive: Boolean(renderer.isLiveNow || /watching|premiere|live/i.test(publishedText)),
      isShort: /\/shorts\//i.test(navigationUrl),
      thumbnailUrl: pickThumbnail(renderer),
      source: 'search'
    };
  }

  function reelItemToItem(reel, now) {
    if (!reel || !reel.videoId) {
      return null;
    }
    var viewsText = shortsViewText(reel);
    var publish = parsePublishInfo(textOf(reel.publishedTimeText), now);
    return {
      videoId: reel.videoId,
      url: 'https://www.youtube.com/shorts/' + reel.videoId,
      title: textOf(reel.headline) || '',
      channel: { name: '', id: '' },
      views: parseCount(viewsText),
      viewsText: viewsText,
      publishText: textOf(reel.publishedTimeText),
      daysSincePublish: publish.daysAgo,
      publishDate: isoDate(publish.date),
      durationSeconds: 0,
      isLive: false,
      isShort: true,
      thumbnailUrl: pickThumbnail(reel),
      source: 'shorts'
    };
  }

  function shortsItemToItem(lockup, now) {
    if (!lockup) {
      return null;
    }
    var videoId =
      (lockup.onTap && lockup.onTap.innertubeCommand && lockup.onTap.innertubeCommand.reelWatchEndpoint && lockup.onTap.innertubeCommand.reelWatchEndpoint.videoId) ||
      lockup.videoId ||
      '';
    var overlay = lockup.overlayMetadata || {};
    var viewsText = shortsViewText(lockup);
    var publishText = textOf(lockup.publishedTimeText) || textOf(overlay.secondaryText && overlay.secondaryText.simpleText);
    var publish = parsePublishInfo(textOf(lockup.publishedTimeText), now);
    if (!videoId) {
      return null;
    }
    return {
      videoId: videoId,
      url: 'https://www.youtube.com/shorts/' + videoId,
      title: textOf(overlay.primaryText) || textOf(lockup.accessibilityText) || '',
      channel: { name: '', id: '' },
      views: parseCount(viewsText),
      viewsText: viewsText,
      publishText: publishText,
      daysSincePublish: publish.daysAgo,
      durationSeconds: 0,
      isLive: false,
      isShort: true,
      thumbnailUrl: pickThumbnail(lockup),
      source: 'shorts'
    };
  }

  /** Parses a search results page (`/results?search_query=`). */
  function parseSearchResults(html, options) {
    var opts = options || {};
    var initial = typeof html === 'string' ? extractYtInitialData(html) : html;
    if (!initial) {
      return [];
    }
    var items = [];
    var renderers = collectByKey(initial, 'videoRenderer', 60);
    for (var i = 0; i < renderers.length; i += 1) {
      var item = videoRendererToItem(renderers[i], opts.now);
      if (item) {
        items.push(item);
      }
    }
    var reels = collectByKey(initial, 'reelItemRenderer', 30);
    for (var r = 0; r < reels.length; r += 1) {
      var reel = reelItemToItem(reels[r], opts.now);
      if (reel) {
        items.push(reel);
      }
    }
    var lockups = collectByKey(initial, 'shortsLockupViewModel', 30);
    for (var j = 0; j < lockups.length; j += 1) {
      var short = shortsItemToItem(lockups[j], opts.now);
      if (short) {
        items.push(short);
      }
    }
    return items;
  }

  /**
   * Picks a channel avatar from a page: the Open Graph image is the current
   * avatar on channel pages, and `channelMetadataRenderer.avatar` survives on
   * older layouts.
   */
  function avatarFrom(html, initial) {
    var og = metaContent(html, 'og:image');
    if (og && /^https:\/\//.test(og)) {
      return og;
    }
    var meta = initial ? findByKey(initial, 'channelMetadataRenderer') : null;
    var thumbs = meta && meta.avatar && meta.avatar.thumbnails;
    if (Array.isArray(thumbs) && thumbs.length > 0) {
      return thumbs[thumbs.length - 1].url || '';
    }
    return '';
  }

  function channelRendererToItem(renderer) {
    if (!renderer) {
      return null;
    }
    var id = renderer.channelId || '';
    var flat = flattenText(renderer, 40);
    var subsMatch = flat.match(/([\d.,]+\s*[KMB]?)\s+subscribers?/i);
    var videosMatch = flat.match(/([\d.,]+)\s+videos?/i);
    var handleMatch = (textOf(renderer.subscriberCountText) + ' ' + flat).match(/@[\w.-]+/);
    var thumbs = renderer.thumbnail && renderer.thumbnail.thumbnails;
    var avatarUrl = Array.isArray(thumbs) && thumbs.length > 0 ? thumbs[thumbs.length - 1].url || '' : '';
    var title = textOf(renderer.title) || '';
    if (!id || !title) {
      return null;
    }
    return {
      channelId: id,
      title: title.trim(),
      handle: handleMatch ? handleMatch[0] : '',
      description: textOf(renderer.descriptionSnippet) || '',
      subscribers: subsMatch ? parseCount(subsMatch[1]) : 0,
      videoCount: videosMatch ? parseCount(videosMatch[1]) : 0,
      avatarUrl: avatarUrl,
      source: 'channel-search'
    };
  }

  /** Parses a channel-filtered search page into channel hits. */
  function parseChannelSearch(html, options) {
    var opts = options || {};
    var initial = typeof html === 'string' ? extractYtInitialData(html) : html;
    if (!initial) {
      return [];
    }
    var out = [];
    var renderers = collectByKey(initial, 'channelRenderer', opts.limit || 20);
    for (var i = 0; i < renderers.length; i += 1) {
      var item = channelRendererToItem(renderers[i]);
      if (item && !out.some(function (seen) { return seen.channelId === item.channelId; })) {
        out.push(item);
      }
    }
    return out;
  }

  /** Parses a channel `/videos` page: header stats plus up to 60 uploads. */
  function parseChannelPage(html, options) {
    var opts = options || {};
    var initial = typeof html === 'string' ? extractYtInitialData(html) : html;
    if (!initial) {
      return null;
    }
    var header =
      findByKey(initial, 'pageHeaderViewModel') ||
      findByKey(initial, 'c4TabbedHeaderRenderer') ||
      findByKey(initial, 'channelMetadataRenderer') ||
      {};
    var flat = flattenText(header, 120);
    var subsMatch = flat.match(/([\d.,]+\s*[KMB]?)\s+subscribers?/i);
    var videosMatch = flat.match(/([\d.,]+)\s+videos?/i);
    var titleNode = findByKey(header, 'title') || (header && header.title) || {};
    var ogTitle = metaContent(html, 'og:title');
    var handleMatch = flat.match(/@[\w.-]+/);

    var videos = [];
    var renderers = collectByKey(initial, 'videoRenderer', 60);
    for (var i = 0; i < renderers.length; i += 1) {
      var item = videoRendererToItem(renderers[i], opts.now);
      if (item) {
        videos.push(item);
      }
    }
    var lockups = collectByKey(initial, 'shortsLockupViewModel', 30);
    for (var j = 0; j < lockups.length; j += 1) {
      var short = shortsItemToItem(lockups[j], opts.now);
      if (short) {
        videos.push(short);
      }
    }

    var channelId = opts.channelId || '';
    if (!channelId) {
      var browse = findByKey(initial, 'browseEndpoint');
      channelId = (browse && browse.browseId) || '';
    }

    return {
      channelId: channelId,
      title: (ogTitle || textOf(titleNode) || flattenText(titleNode, 6)).trim(),
      handle: handleMatch ? handleMatch[0] : '',
      subscribers: subsMatch ? parseCount(subsMatch[1]) : 0,
      videoCount: videosMatch ? parseCount(videosMatch[1]) : 0,
      avatarUrl: avatarFrom(typeof html === 'string' ? html : '', initial),
      videos: videos,
      source: 'channel'
    };
  }

  /** Parses a Shorts feed page. */
  function parseShortsPage(html, options) {
    var opts = options || {};
    var initial = typeof html === 'string' ? extractYtInitialData(html) : html;
    if (!initial) {
      return [];
    }
    var items = [];
    var reels = collectByKey(initial, 'reelItemRenderer', 40);
    for (var i = 0; i < reels.length; i += 1) {
      var reel = reelItemToItem(reels[i], opts.now);
      if (reel) {
        items.push(reel);
      }
    }
    var lockups = collectByKey(initial, 'shortsLockupViewModel', 40);
    for (var j = 0; j < lockups.length; j += 1) {
      var short = shortsItemToItem(lockups[j], opts.now);
      if (short) {
        items.push(short);
      }
    }
    return items;
  }

  /* ------------------------------------------------------------------ *
   * Transcripts (caption tracks from the player response)
   * ------------------------------------------------------------------ */

  /** Returns `[{ languageCode, name, baseUrl, isAsr }]` for a watch page. */
  function parseCaptionTracks(playerResponse) {
    var player = playerResponse;
    if (typeof playerResponse === 'string') {
      player = extractPlayerResponse(playerResponse);
    }
    if (!player) {
      return [];
    }
    var tracks = collectByKey(player, 'captionTracks', 2);
    if (tracks.length === 0 || !Array.isArray(tracks[0])) {
      return [];
    }
    return tracks[0]
      .filter(function (t) { return t && t.baseUrl; })
      .map(function (t) {
        return {
          languageCode: t.languageCode || '',
          name: textOf(t.name) || t.languageCode || '',
          baseUrl: t.baseUrl,
          isAsr: Boolean(t.kind && /asr/.test(t.kind)),
          vssId: t.vssId || ''
        };
      });
  }

  /** Parses YouTube's `fmt=json3` caption payload into timed segments. */
  function parseJson3Transcript(payload) {
    var data = payload;
    if (typeof payload === 'string') {
      try {
        data = JSON.parse(payload.replace(/^\)\]\}'/, ''));
      } catch (err) {
        return [];
      }
    }
    if (!data || !Array.isArray(data.events)) {
      return [];
    }
    var segments = [];
    for (var i = 0; i < data.events.length; i += 1) {
      var event = data.events[i];
      if (!event || !Array.isArray(event.segs)) {
        continue;
      }
      var text = event.segs
        .map(function (seg) { return seg && seg.utf8 ? seg.utf8 : ''; })
        .join('')
        .replace(/\s+/g, ' ')
        .trim();
      if (!text) {
        continue;
      }
      var start = Number(event.tStartMs || 0) / 1000;
      var duration = Number(event.dDurationMs || 0) / 1000;
      segments.push({
        start: Math.round(start * 1000) / 1000,
        duration: Math.round(duration * 1000) / 1000,
        text: text
      });
    }
    return segments;
  }

  /** Parses the legacy XML caption payload into timed segments. */
  function parseXmlTranscript(xml) {
    if (typeof xml !== 'string') {
      return [];
    }
    var out = [];
    var re = /<text start="([\d.]+)"(?: dur="([\d.]+)")?[^>]*>([\s\S]*?)<\/text>/g;
    var match;
    while ((match = re.exec(xml)) !== null) {
      var text = decodeEntities(match[3].replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
      if (!text) {
        continue;
      }
      out.push({
        start: Math.round(Number(match[1]) * 1000) / 1000,
        duration: match[2] ? Math.round(Number(match[2]) * 1000) / 1000 : 0,
        text: text
      });
    }
    return out;
  }

  function decodeEntities(input) {
    return String(input)
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&apos;/g, "'")
      .replace(/&#(\d+);/g, function (_, code) {
        return String.fromCharCode(Number(code));
      });
  }

  /** Appends `&fmt=json3` to a caption track URL. */
  function withJson3(baseUrl) {
    if (!baseUrl) {
      return '';
    }
    var url = String(baseUrl);
    if (/[?&]fmt=/.test(url)) {
      return url.replace(/([?&])fmt=[^&]*/, '$1fmt=json3');
    }
    return url + (url.indexOf('?') === -1 ? '?' : '&') + 'fmt=json3';
  }

  /* ------------------------------------------------------------------ *
   * YouTube Studio analytics table
   * ------------------------------------------------------------------ */

  var STUDIO_COLUMNS = {
    title: ['video', 'title', 'video title'],
    videoId: ['video id'],
    views: ['views'],
    impressions: ['impressions'],
    ctr: ['impressions click-through rate', 'ctr', 'click-through rate'],
    avgViewDuration: ['average view duration'],
    watchTime: ['watch time (hours)', 'watch time'],
    likes: ['likes'],
    comments: ['comments'],
    subscribers: ['subscribers'],
    publishDate: ['publish time', 'date', 'published']
  };

  function normalizeHeader(text) {
    return String(text || '')
      .replace(/\s+/g, ' ')
      .replace(/[↑↓]/g, '')
      .trim()
      .toLowerCase();
  }

  function matchColumn(headers, aliases) {
    for (var i = 0; i < headers.length; i += 1) {
      for (var j = 0; j < aliases.length; j += 1) {
        if (headers[i] === aliases[j] || headers[i].indexOf(aliases[j]) === 0) {
          return i;
        }
      }
    }
    return -1;
  }

  /**
   * Maps a scraped Studio table (header labels + cell text per row) onto typed
   * records. Rows keep raw strings alongside parsed numbers so nothing is lost.
   */
  function parseStudioTable(headers, rows) {
    if (!Array.isArray(rows) || rows.length === 0) {
      return [];
    }
    var normalized = (headers || []).map(normalizeHeader);
    var columns = {};
    Object.keys(STUDIO_COLUMNS).forEach(function (key) {
      columns[key] = matchColumn(normalized, STUDIO_COLUMNS[key]);
    });
    var out = [];
    for (var i = 0; i < rows.length; i += 1) {
      var row = rows[i] || [];
      var get = function (key) {
        var idx = columns[key];
        return idx >= 0 && idx < row.length ? String(row[idx] == null ? '' : row[idx]).trim() : '';
      };
      var title = get('title');
      if (!title) {
        continue;
      }
      var ctrText = get('ctr');
      out.push({
        title: title,
        videoId: get('videoId'),
        views: parseCount(get('views')),
        impressions: parseCount(get('impressions')),
        ctr: ctrText ? Math.round(Number(ctrText.replace(/[^\d.]/g, '')) * 100) / 100 : 0,
        avgViewDuration: parseDuration(get('avgViewDuration')),
        watchTimeHours: Math.round(Number(get('watchTime').replace(/[^\d.]/g, '') || 0) * 100) / 100,
        likes: parseCount(get('likes')),
        comments: parseCount(get('comments')),
        subscribers: parseCount(get('subscribers')),
        publishText: get('publishDate'),
        raw: row.map(function (cell) { return String(cell == null ? '' : cell).trim(); })
      });
    }
    return out;
  }

  /* ------------------------------------------------------------------ *
   * URL helpers
   * ------------------------------------------------------------------ */

  function resolveVideoId(url) {
    var text = String(url || '');
    var patterns = [
      /[?&]v=([A-Za-z0-9_-]{11})/,
      /\/shorts\/([A-Za-z0-9_-]{11})/,
      /youtu\.be\/([A-Za-z0-9_-]{11})/,
      /\/embed\/([A-Za-z0-9_-]{11})/,
      /\/live\/([A-Za-z0-9_-]{11})/
    ];
    for (var i = 0; i < patterns.length; i += 1) {
      var match = text.match(patterns[i]);
      if (match) {
        return match[1];
      }
    }
    return '';
  }

  function searchQueryFrom(url) {
    var match = String(url || '').match(/[?&]search_query=([^&]+)/);
    if (!match) {
      return '';
    }
    try {
      return decodeURIComponent(match[1].replace(/\+/g, ' '));
    } catch (err) {
      return match[1];
    }
  }

  /**
   * Builds the autocomplete URL. `client=firefox` is the variant that answers
   * with plain JSON and permissive CORS, so no proxy and no key is needed.
   */
  function suggestUrl(query, language) {
    var hl = language || 'en';
    return (
      'https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&hl=' +
      encodeURIComponent(hl) +
      '&q=' +
      encodeURIComponent(String(query || ''))
    );
  }

  /** Parses the autocomplete payload (array or JSONP-wrapped array). */
  function parseSuggestions(payload) {
    var data = payload;
    if (typeof payload === 'string') {
      var cleaned = payload.replace(/^[^[]*/, '').replace(/[^\]]*$/, '');
      try {
        data = JSON.parse(cleaned);
      } catch (err) {
        return [];
      }
    }
    if (!Array.isArray(data) || !Array.isArray(data[1])) {
      return [];
    }
    var seen = [];
    for (var i = 0; i < data[1].length; i += 1) {
      var item = data[1][i];
      var text = typeof item === 'string' ? item : item && item[0];
      if (typeof text === 'string') {
        var trimmed = text.trim();
        if (trimmed && seen.indexOf(trimmed) === -1) {
          seen.push(trimmed);
        }
      }
    }
    return seen;
  }

  /** Normalises a watch/search item into a local-DB friendly record. */
  function toVideoRecord(item, extra) {
    var merged = {};
    var sources = [item || {}, extra || {}];
    for (var s = 0; s < sources.length; s += 1) {
      for (var key in sources[s]) {
        if (Object.prototype.hasOwnProperty.call(sources[s], key)) {
          merged[key] = sources[s][key];
        }
      }
    }
    var views = Number(merged.views) || 0;
    var hours = merged.daysSincePublish === null || merged.daysSincePublish === undefined
      ? null
      : Math.max(1, (merged.daysSincePublish || 0) * 24);
    return {
      videoId: merged.videoId || '',
      title: merged.title || '',
      channelId: (merged.channel && merged.channel.id) || merged.channelId || '',
      channelName: (merged.channel && merged.channel.name) || merged.channelName || '',
      views: views,
      likes: Number(merged.likes) || 0,
      comments: Number(merged.comments) || 0,
      durationSeconds: Number(merged.durationSeconds) || 0,
      publishDate: merged.publishDate || null,
      daysSincePublish: merged.daysSincePublish == null ? null : merged.daysSincePublish,
      hoursSincePublish: hours,
      tags: merged.tags || [],
      hashtags: merged.hashtags || [],
      thumbnailUrl: merged.thumbnailUrl || '',
      source: merged.source || 'unknown'
    };
  }

  return {
    VERSION: VERSION,
    extractJsonAfter: extractJsonAfter,
    extractYtInitialData: extractYtInitialData,
    extractPlayerResponse: extractPlayerResponse,
    collectByKey: collectByKey,
    findByKey: findByKey,
    textOf: textOf,
    flattenText: flattenText,
    metaContent: metaContent,
    parseCount: parseCount,
    shortsViewText: shortsViewText,
    parseDuration: parseDuration,
    parseAbsoluteDate: parseAbsoluteDate,
    parsePublishInfo: parsePublishInfo,
    isoDate: isoDate,
    parseHashtags: parseHashtags,
    splitTags: splitTags,
    parseWatchPage: parseWatchPage,
    parseSearchResults: parseSearchResults,
    parseChannelPage: parseChannelPage,
    parseChannelSearch: parseChannelSearch,
    avatarFrom: avatarFrom,
    parseShortsPage: parseShortsPage,
    parseCaptionTracks: parseCaptionTracks,
    parseJson3Transcript: parseJson3Transcript,
    parseXmlTranscript: parseXmlTranscript,
    decodeEntities: decodeEntities,
    withJson3: withJson3,
    parseStudioTable: parseStudioTable,
    resolveVideoId: resolveVideoId,
    searchQueryFrom: searchQueryFrom,
    suggestUrl: suggestUrl,
    parseSuggestions: parseSuggestions,
    toVideoRecord: toVideoRecord
  };
});
