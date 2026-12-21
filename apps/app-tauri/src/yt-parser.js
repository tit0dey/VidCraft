/* AUTO-GENERATED from apps/extension/src/yt-parser.js by scripts/vendor.mjs - do not edit. */
/**
 * Extension-side extraction layer.
 *
 * Wraps `vendor/yt-parser.js` with the three things that need a live browser:
 * authenticated fetches, canvas/OffscreenCanvas pixel sampling and DOM scraping
 * of YouTube Studio. The numeric helpers at the bottom are pure and covered by
 * `test/extract.test.js`.
 *
 * Loaded after `vendor/yt-parser.js` and `scoring.js`.
 */
(function (root) {
  'use strict';

  var yt = root.VidCraftYtParser;
  var scoring = root.VidCraftScoring;
  if (!yt) {
    throw new Error('VidCraftExtract requires vendor/yt-parser.js');
  }

  var ORIGIN = 'https://www.youtube.com';
  var SMALL_CHANNEL_SUBS = 50000;

  /* ------------------------------------------------------------------ *
   * Fetching
   * ------------------------------------------------------------------ */

  /**
   * Fetches a YouTube page with the user's session cookies (same tab, no API).
   *
   * A native shell (the Tauri app) has no session cookie jar inside its
   * webview, so it installs `root.VidCraftTransport.fetchText` to route the
   * request through its own HTTP client. Browsers and the extension use
   * `fetch` with the ambient session.
   */
  async function fetchHtml(url, options) {
    var opts = options || {};
    var transport = root.VidCraftTransport;
    if (transport && typeof transport.fetchText === 'function') {
      return transport.fetchText(url, opts);
    }
    var response = await fetch(url, {
      credentials: 'include',
      headers: { 'accept-language': opts.language || 'en-US,en;q=0.9' },
      cache: 'no-store'
    });
    if (!response || !response.ok) {
      throw new Error('could not load ' + url + ' (status ' + (response ? response.status : 'network') + ')');
    }
    return response.text();
  }

  async function readWatchPage(url, options) {
    var html = await fetchHtml(url || root.location.href, options);
    return yt.parseWatchPage(html, Object.assign({ url: url || root.location.href }, options));
  }

  async function readSearchPage(query, options) {
    var url = ORIGIN + '/results?search_query=' + encodeURIComponent(query);
    var html = await fetchHtml(url, options);
    return yt.parseSearchResults(html, options);
  }

  /** Searches YouTube's channel tab for a name and returns channel hits. */
  async function searchChannels(query, options) {
    var term = String(query || '').trim();
    if (!term) {
      return [];
    }
    // `sp=EgIQAg%3D%3D` is YouTube's own "type: channel" search filter.
    var url = ORIGIN + '/results?search_query=' + encodeURIComponent(term) + '&sp=EgIQAg%253D%253D';
    var html = await fetchHtml(url, options);
    var channels = yt.parseChannelSearch(html, options);
    if (channels.length > 0) {
      return channels;
    }
    // Older/leaner pages drop the channel filter; fall back to the channel of
    // the top video result, which is what the user meant anyway.
    var videos = yt.parseSearchResults(html, options);
    var seen = Object.create(null);
    var fallback = [];
    for (var i = 0; i < videos.length; i += 1) {
      var channel = videos[i].channel || {};
      if (!channel.id || seen[channel.id]) {
        continue;
      }
      seen[channel.id] = true;
      fallback.push({
        channelId: channel.id,
        title: channel.name || channel.id,
        handle: channel.handle || '',
        subscribers: Number(channel.subscribers) || 0,
        videoCount: 0,
        avatarUrl: videos[i].channelAvatarUrl || '',
        source: 'channel-search-fallback'
      });
    }
    return fallback;
  }

  async function readChannelPage(handleOrUrl, options) {
    var target = String(handleOrUrl || '');
    if (!/^https?:\/\//.test(target)) {
      target = ORIGIN + '/' + (target.charAt(0) === '@' ? target : '@' + target);
    }
    if (!/\/videos\/?$/.test(target)) {
      target = target.replace(/\/+$/, '') + '/videos';
    }
    var html = await fetchHtml(target, options);
    return yt.parseChannelPage(html, options);
  }

  /**
   * Reads the caption track of a video and returns timed segments.
   * Returns `{ language, segments, text, source }`; a video without captions
   * resolves to an empty segment list rather than an error, because most music
   * and live uploads simply have none.
   */
  async function readTranscript(urlOrId, options) {
    var opts = options || {};
    var id = yt.resolveVideoId(urlOrId) || String(urlOrId || '').trim();
    if (!id) {
      throw new Error('a video id or URL is required for a transcript');
    }
    var html = await fetchHtml(ORIGIN + '/watch?v=' + id, opts);
    var player = yt.extractPlayerResponse(html);
    var tracks = yt.parseCaptionTracks(player);
    if (tracks.length === 0) {
      return { videoId: id, language: '', segments: [], text: '', source: 'none' };
    }
    var preferred =
      tracks.filter(function (track) { return /^(en|en-US|en-GB)/i.test(track.languageCode || ''); })[0] || tracks[0];
    var captionUrl = yt.withJson3(preferred.baseUrl || '');
    var payload = await fetchHtml(captionUrl, opts);
    var segments = [];
    try {
      segments = yt.parseJson3Transcript(payload);
    } catch (error) {
      segments = [];
    }
    if (segments.length === 0) {
      try {
        segments = yt.parseXmlTranscript(payload);
      } catch (error) {
        segments = [];
      }
    }
    return {
      videoId: id,
      language: preferred.languageCode || '',
      segments: segments,
      text: segments
        .map(function (segment) { return segment.text; })
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim(),
      source: 'captions'
    };
  }

  /* ------------------------------------------------------------------ *
   * DOM scraping: YouTube Studio analytics
   * ------------------------------------------------------------------ */

  /**
   * Reads the analytics table out of the Studio DOM. Studio renders a plain
   * `<table>` for most reports and `<ytcp-video-row>` custom elements for the
   * content tab, so both shapes are supported.
   */
  function readStudioTable(doc) {
    var document = doc || root.document;
    if (!document || typeof document.querySelectorAll !== 'function') {
      return { headers: [], rows: [], source: 'none' };
    }

    var table = document.querySelector('table');
    if (table) {
      var headerCells = table.querySelectorAll('thead th');
      var headers = [];
      for (var h = 0; h < headerCells.length; h += 1) {
        headers.push(textOfElement(headerCells[h]));
      }
      var bodyRows = table.querySelectorAll('tbody tr');
      var rows = [];
      for (var r = 0; r < bodyRows.length; r += 1) {
        var cells = bodyRows[r].querySelectorAll('td');
        if (cells.length === 0) {
          continue;
        }
        var values = [];
        for (var c = 0; c < cells.length; c += 1) {
          values.push(textOfElement(cells[c]));
        }
        rows.push(values);
      }
      if (rows.length > 0 && headers.length > 0) {
        return { headers: headers, rows: rows, source: 'table' };
      }
    }

    var studioRows = document.querySelectorAll('ytcp-video-row, .video-row');
    if (studioRows.length > 0) {
      var inferredHeaders = ['Video', 'Views', 'Impressions', 'Impressions click-through rate', 'Average view duration'];
      var customRows = [];
      for (var s = 0; s < studioRows.length; s += 1) {
        var cellNodes = studioRows[s].querySelectorAll('.cell, ytcp-video-row-cell, td');
        if (cellNodes.length === 0) {
          continue;
        }
        var customValues = [];
        for (var n = 0; n < cellNodes.length && n < inferredHeaders.length; n += 1) {
          customValues.push(textOfElement(cellNodes[n]));
        }
        customRows.push(customValues);
      }
      return { headers: inferredHeaders, rows: customRows, source: 'custom-elements' };
    }

    return { headers: [], rows: [], source: 'none' };
  }

  function textOfElement(element) {
    if (!element) {
      return '';
    }
    var text = element.getAttribute && element.getAttribute('aria-label');
    if (text) {
      return text.trim();
    }
    return String(element.textContent || '').replace(/\s+/g, ' ').trim();
  }

  /* ------------------------------------------------------------------ *
   * Pixel sampling
   * ------------------------------------------------------------------ */

  var DEFAULT_GRID = { width: 64, height: 36 };

  /**
   * Reduces an RGBA frame to a small luminance grid plus two aggregate signals.
   *
   * * `colorCount` - distinct colours after 3-bit quantisation per channel
   * * `textAreaRatio` - share of the central band with high horizontal-gradient
   *   energy. Overlaid thumbnail text and logos are exactly that, so this is a
   *   measured estimate of text coverage (labelled as an estimate in the UI).
   *
   * Pure: takes a flat Uint8ClampedArray and returns plain objects/arrays.
   */
  function thumbnailStatsFromPixels(pixels, width, height, options) {
    var opts = options || {};
    var gridWidth = Math.max(4, Math.min(128, opts.gridWidth || DEFAULT_GRID.width));
    var gridHeight = Math.max(4, Math.min(128, opts.gridHeight || DEFAULT_GRID.height));
    if (!pixels || width <= 0 || height <= 0 || pixels.length < width * height * 4) {
      return {
        lumaGrid: [],
        gridWidth: 0,
        gridHeight: 0,
        colorCount: 0,
        textAreaRatio: 0,
        sampledPixels: 0
      };
    }

    var grid = new Array(gridWidth * gridHeight);
    var colors = Object.create(null);
    var colorCount = 0;

    for (var gy = 0; gy < gridHeight; gy += 1) {
      for (var gx = 0; gx < gridWidth; gx += 1) {
        var x0 = Math.floor((gx * width) / gridWidth);
        var x1 = Math.max(x0 + 1, Math.floor(((gx + 1) * width) / gridWidth));
        var y0 = Math.floor((gy * height) / gridHeight);
        var y1 = Math.max(y0 + 1, Math.floor(((gy + 1) * height) / gridHeight));
        var sum = 0;
        var samples = 0;
        for (var y = y0; y < y1 && y < height; y += 1) {
          for (var x = x0; x < x1 && x < width; x += 1) {
            var offset = (y * width + x) * 4;
            var r = pixels[offset];
            var g = pixels[offset + 1];
            var b = pixels[offset + 2];
            sum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
            samples += 1;
            var key = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5);
            if (colors[key] === undefined) {
              colors[key] = 1;
              colorCount += 1;
            }
          }
        }
        grid[gy * gridWidth + gx] = samples > 0 ? sum / samples : 0;
      }
    }

    var bandTop = Math.floor(gridHeight * 0.2);
    var bandBottom = Math.ceil(gridHeight * 0.8);
    var bandLeft = Math.floor(gridWidth * 0.1);
    var bandRight = Math.ceil(gridWidth * 0.9);
    var bandCells = 0;
    var hotCells = 0;
    for (var by = bandTop; by < bandBottom; by += 1) {
      for (var bx = bandLeft; bx < bandRight; bx += 1) {
        var here = grid[by * gridWidth + bx];
        var right = bx + 1 < gridWidth ? grid[by * gridWidth + bx + 1] : here;
        var below = by + 1 < gridHeight ? grid[(by + 1) * gridWidth + bx] : here;
        var gradient = Math.max(Math.abs(right - here), Math.abs(below - here));
        bandCells += 1;
        if (gradient > 28) {
          hotCells += 1;
        }
      }
    }

    return {
      lumaGrid: grid,
      gridWidth: gridWidth,
      gridHeight: gridHeight,
      colorCount: colorCount,
      textAreaRatio: bandCells > 0 ? Math.round((hotCells / bandCells) * 10000) / 10000 : 0,
      sampledPixels: width * height
    };
  }

  /** Decodes a Blob/ArrayBuffer into `{pixels, width, height}` using canvas. */
  async function decodeImageToPixels(source, options) {
    var opts = options || {};
    var maxSide = opts.maxSide || 320;
    var bitmap;
    if (typeof createImageBitmap === 'function') {
      bitmap = await createImageBitmap(source);
    } else {
      bitmap = await loadImageElement(source);
    }
    var scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    var width = Math.max(1, Math.round(bitmap.width * scale));
    var height = Math.max(1, Math.round(bitmap.height * scale));
    var canvas = createCanvas(width, height);
    var context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(bitmap, 0, 0, width, height);
    var data = context.getImageData(0, 0, width, height).data;
    return {
      pixels: data,
      width: width,
      height: height,
      originalWidth: bitmap.width,
      originalHeight: bitmap.height
    };
  }

  function createCanvas(width, height) {
    if (typeof OffscreenCanvas === 'function') {
      return new OffscreenCanvas(width, height);
    }
    var canvas = root.document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }

  function loadImageElement(source) {
    return new Promise(function (resolve, reject) {
      var url = typeof source === 'string' ? source : URL.createObjectURL(source);
      var image = new Image();
      image.onload = function () {
        resolve(image);
      };
      image.onerror = function () {
        reject(new Error('could not decode image'));
      };
      image.src = url;
    });
  }

  /** Full thumbnail measurement from a Blob/ArrayBuffer. */
  async function measureThumbnail(source, options) {
    var decoded = await decodeImageToPixels(source, options);
    var stats = thumbnailStatsFromPixels(decoded.pixels, decoded.width, decoded.height, options);
    var luma = scoring
      ? scoring.thumbnail.lumaStats(stats.lumaGrid, stats.gridWidth, stats.gridHeight)
      : { meanLuma: 0, lumaStddev: 0, edgeDensity: 0 };
    return {
      width: decoded.originalWidth || decoded.width,
      height: decoded.originalHeight || decoded.height,
      sampledWidth: decoded.width,
      sampledHeight: decoded.height,
      meanLuma: luma.meanLuma,
      lumaStddev: luma.lumaStddev,
      edgeDensity: luma.edgeDensity,
      colorCount: stats.colorCount,
      textAreaRatio: stats.textAreaRatio,
      lumaGrid: stats.lumaGrid,
      gridWidth: stats.gridWidth,
      gridHeight: stats.gridHeight
    };
  }

  /* ------------------------------------------------------------------ *
   * Pure analysis helpers
   * ------------------------------------------------------------------ */

  /** VPH, engagement and age for a parsed record. */
  function computeMetrics(record, now) {
    var reference = now instanceof Date ? now : new Date();
    var views = Number(record && record.views) || 0;
    var likes = Number(record && record.likes) || 0;
    var comments = Number(record && record.comments) || 0;
    var days = record && record.daysSincePublish;
    var hours = days === null || days === undefined ? null : Math.max(1, days * 24);
    var ageDays = days === null || days === undefined ? null : days;
    var vph = hours === null || !scoring ? 0 : scoring.metrics.vph(views, hours);
    var rate = scoring
      ? scoring.metrics.engagementRate(likes, comments, views)
      : 0;
    return {
      views: views,
      likes: likes,
      comments: comments,
      hoursSincePublish: hours,
      ageDays: ageDays,
      vph: vph,
      engagementRate: rate,
      publishedAt: record && record.publishDate ? record.publishDate : null,
      reference: reference.toISOString()
    };
  }

  /**
   * Builds the SERP statistics block that the opportunity engine consumes.
   *
   * `channelSubs` maps channelId -> subscriber count for the channels we could
   * verify (the popup enriches the top few). Only verified channels count
   * towards `totalResults`, so the small-channel ratio is measured on real data
   * instead of guessed.
   */
  function buildSerpStats(items, channelSubs) {
    var list = Array.isArray(items) ? items.slice(0, 20) : [];
    var subs = channelSubs || {};
    var topViews = [];
    var topVph = [];
    var knownSubs = [];
    var smallChannels = 0;
    var newest = null;

    for (var i = 0; i < list.length; i += 1) {
      var item = list[i] || {};
      var views = Number(item.views) || 0;
      topViews.push(views);
      if (item.daysSincePublish !== null && item.daysSincePublish !== undefined) {
        var hours = Math.max(1, Number(item.daysSincePublish) * 24);
        topVph.push(scoring ? scoring.metrics.vph(views, hours) : views / hours);
        if (newest === null || item.daysSincePublish < newest) {
          newest = item.daysSincePublish;
        }
      }
      var channelId = (item.channel && item.channel.id) || item.channelId || '';
      var known = channelId && subs[channelId] !== undefined ? Number(subs[channelId]) : null;
      if (known !== null && Number.isFinite(known)) {
        knownSubs.push(known);
        if (known < SMALL_CHANNEL_SUBS) {
          smallChannels += 1;
        }
      }
    }

    return {
      topViews: topViews,
      topVph: topVph,
      smallChannelCount: smallChannels,
      totalResults: knownSubs.length,
      medianChannelSubs: scoring ? scoring.metrics.median(knownSubs) : 0,
      daysSinceNewestUpload: newest === null ? 0 : newest
    };
  }

  /** Infers a working keyword from hashtags, tags or the title. */
  function inferKeyword(record) {
    if (!record) {
      return '';
    }
    if (Array.isArray(record.hashtags) && record.hashtags.length > 0) {
      return String(record.hashtags[0]).toLowerCase();
    }
    if (Array.isArray(record.tags) && record.tags.length > 0) {
      return String(record.tags[0]).toLowerCase();
    }
    var words = String(record.title || '')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter(function (word) {
        return word.length > 2;
      });
    return words.slice(0, 3).join(' ');
  }

  /** Builds the SEO audit input for a watch record plus a thumbnail score. */
  function auditInput(record, options) {
    var opts = options || {};
    var rec = record || {};
    return {
      keyword: opts.keyword || inferKeyword(rec),
      title: rec.title || '',
      description: rec.description || '',
      tags: rec.tags || [],
      thumbnailScore: Number(opts.thumbnailScore) || 0,
      likes: rec.likes || 0,
      comments: rec.comments || 0,
      views: rec.views || 0,
      durationSeconds: rec.durationSeconds || 0,
      isShort: Boolean(rec.isShort)
    };
  }

  /** Converts a SERP item into the shape `buildSerpStats` expects. */
  function itemFromSearchResult(result) {
    return {
      videoId: result.videoId,
      views: result.views,
      daysSincePublish: result.daysSincePublish,
      channel: result.channel || { id: '' }
    };
  }

  root.VidCraftExtract = {
    ORIGIN: ORIGIN,
    SMALL_CHANNEL_SUBS: SMALL_CHANNEL_SUBS,
    fetchHtml: fetchHtml,
    readWatchPage: readWatchPage,
    readSearchPage: readSearchPage,
    readChannelPage: readChannelPage,
    searchChannels: searchChannels,
    readTranscript: readTranscript,
    readStudioTable: readStudioTable,
    textOfElement: textOfElement,
    thumbnailStatsFromPixels: thumbnailStatsFromPixels,
    decodeImageToPixels: decodeImageToPixels,
    measureThumbnail: measureThumbnail,
    computeMetrics: computeMetrics,
    inferKeyword: inferKeyword,
    auditInput: auditInput,
    buildSerpStats: buildSerpStats,
    itemFromSearchResult: itemFromSearchResult
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
