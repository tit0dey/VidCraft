/* AUTO-GENERATED from apps/extension/src/ai-local.js by scripts/vendor.mjs - do not edit. */
/**
 * Extension wiring for the 3-tier local AI router.
 *
 * Turns the measurements the content script and popup already collected into
 * the context object the engine understands, then keeps the chosen tier in
 * session memory so the dashboard can show exactly which one is active.
 *
 * Loaded after `vendor/ai-engine.js` and `scoring.js`.
 */
(function (root) {
  'use strict';

  var engineApi = root.VidCraftAiEngine;
  var scoring = root.VidCraftScoring;
  if (!engineApi) {
    throw new Error('VidCraftAi requires vendor/ai-engine.js');
  }

  var cached = null;

  /** Probes the runtime once and reuses the router (it is stateless). */
  function getEngine(settings) {
    if (cached) {
      return cached;
    }
    var scope = typeof window !== 'undefined' ? window : root;
    var cfg = settings || {};
    var env = {
      LanguageModel: scope.LanguageModel,
      ai: scope.ai,
      navigator: scope.navigator,
      localRuntime:
        cfg.localEndpoint && cfg.aiTier !== 'instant'
          ? { endpoint: cfg.localEndpoint, model: cfg.localModel || 'llama3.2' }
          : null
    };
    var transport = root.VidCraftTransport;
    cached = engineApi.createEngine({
      env: env,
      // Native shells pass a Rust-backed fetch; browsers use the ambient one.
      fetch: transport && typeof transport.fetch === 'function' ? transport.fetch.bind(transport) : undefined
    });
    return cached;
  }

  function resetEngine() {
    cached = null;
  }

  /**
   * Assembles the coach context from whatever is available. Every field is
   * optional: the coach degrades instead of inventing numbers.
   */
  function buildContext(input) {
    var data = input || {};
    var record = data.record || {};
    var metrics = data.metrics || {};
    var audit = data.audit || null;
    var thumb = data.thumbnailAudit || null;
    var outlier = data.outlier || null;
    var keyword = data.keywordScore || null;
    var timing = data.timing || null;
    var channel = record.channel || {};

    return {
      keyword: data.keyword || record.keyword || firstTag(record) || '',
      title: record.title || '',
      views: Number(metrics.views || record.views) || 0,
      vph: Number(metrics.vph) || 0,
      tags: Array.isArray(record.tags) ? record.tags : [],
      channelMedianViews: Number(data.channelMedianViews) || 0,
      seo: audit
        ? { total: audit.total, grade: audit.grade, tips: audit.tips, parts: audit.parts }
        : null,
      thumbnail: thumb ? { total: thumb.total, grade: thumb.grade, tips: thumb.tips, parts: thumb.parts } : null,
      outlier: outlier,
      keywordScore: keyword,
      timing: timing,
      scorer: scoring ? scoring.seo : null,
      channel: { id: channel.id || '', name: channel.name || '' }
    };
  }

  function firstTag(record) {
    if (record && Array.isArray(record.hashtags) && record.hashtags.length > 0) {
      return record.hashtags[0];
    }
    if (record && Array.isArray(record.tags) && record.tags.length > 0) {
      return record.tags[0];
    }
    return '';
  }

  /** Describes the active tier for the UI footer. */
  function describeTier(engine) {
    var tier = engine.tier;
    return {
      tier: tier,
      label: engineApi.TIER_LABELS[tier],
      canGenerate: engine.canGenerate,
      capabilities: engine.capabilities
    };
  }

  /**
   * Runs a task with the best available tier. When no generative model exists
   * the deterministic coach answers, and `source` says so.
   */
  async function run(task, context, options) {
    var engine = getEngine(options && options.settings);
    return engine.generateOrCoach(task, buildContext(context), options);
  }

  /** Coach-only plan (never needs a model). */
  function coach(context, settings) {
    return getEngine(settings).coach(buildContext(context));
  }

  /**
   * Title candidates from real sources only: the current title, competitor
   * titles measured on the search page, real autocomplete phrases.
   */
  function titleIdeas(context, settings) {
    var engine = getEngine(settings);
    var ctx = buildContext(context);
    return engine.suggestTitles({
      keyword: ctx.keyword,
      currentTitle: ctx.title,
      competitorTitles: (context && context.competitorTitles) || [],
      suggestions: (context && context.suggestions) || [],
      limit: 6,
      scorer: scoring ? scoring.seo : null
    });
  }

  /** Tag candidates from real autocomplete phrases plus the tags already set. */
  function tagIdeas(context, settings) {
    var engine = getEngine(settings);
    var ctx = buildContext(context);
    return engine.suggestTags({
      keyword: ctx.keyword,
      existing: ctx.tags,
      suggestions: (context && context.suggestions) || [],
      limit: 15
    });
  }

  /** Chapters from a real caption track; an empty plan when none exists. */
  function outline(context, settings) {
    var engine = getEngine(settings);
    var chapters = (context && context.chapters) || chaptersFromSegments(context && context.segments);
    return engine.outline({ chapters: chapters });
  }

  /** Samples up to four caption segments into chapter markers. */
  function chaptersFromSegments(segments) {
    var list = Array.isArray(segments) ? segments : [];
    if (list.length === 0) {
      return [];
    }
    var wanted = Math.min(4, list.length);
    var step = Math.max(1, Math.floor(list.length / wanted));
    var out = [];
    for (var i = 0; i < wanted; i += 1) {
      var segment = list[i * step];
      var label = String((segment && segment.text) || '').replace(/\s+/g, ' ').trim();
      if (!label) {
        continue;
      }
      out.push({ startSeconds: Math.max(0, Math.round(Number(segment.start) || 0)), title: label.slice(0, 60) });
    }
    return out;
  }

  /** Semantic clustering used by the Keywords tab. */
  function clusterKeywords(items) {
    return engineApi.clusterKeywords(items.map(function (item) {
      return typeof item === 'string' ? item : item.keyword;
    }));
  }

  /** Semantic ranking of competing titles against a target keyword. */
  function rankTitles(keyword, titles) {
    return engineApi.rankByRelevance(keyword, titles);
  }

  root.VidCraftAi = {
    getEngine: getEngine,
    resetEngine: resetEngine,
    buildContext: buildContext,
    describeTier: describeTier,
    run: run,
    coach: coach,
    titleIdeas: titleIdeas,
    tagIdeas: tagIdeas,
    outline: outline,
    clusterKeywords: clusterKeywords,
    rankTitles: rankTitles,
    TIERS: engineApi.TIERS,
    TIER_LABELS: engineApi.TIER_LABELS
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
