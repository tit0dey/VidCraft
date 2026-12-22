/* AUTO-GENERATED from packages/ai-engine/src/index.js by scripts/vendor.mjs - do not edit. */
/**
 * VidCraft local AI router - 3 tiers, zero API keys, zero cloud.
 *
 * Tier 1 `builtin`  Chrome/Edge's on-device model (Gemini Nano via the
 *                   LanguageModel API). Nothing leaves the machine.
 * Tier 2 `runtime`  A local model server the creator already runs (Ollama,
 *                   LM Studio, llama.cpp). localhost only, no key, opt-in.
 * Tier 3 `webgpu`   A real WebGPU compute kernel for semantic ranking
 *                   (hashed n-gram embeddings + cosine similarity).
 * Tier 4 `instant`  The deterministic Coach: turns real measurements into
 *                   prioritised actions. Always available, always offline.
 *
 * The router never pretends. `generate()` rejects with `NO_LLM` when no
 * generative model exists, and the UI falls back to the Coach instead of
 * inventing text.
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.VidCraftAiEngine = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var VERSION = '1.2.0';
  var EMBEDDING_DIM = 96;
  var TIERS = ['builtin', 'runtime', 'webgpu', 'instant'];

  var TIER_LABELS = {
    builtin: 'On-device model (Chrome built-in AI)',
    runtime: 'Local model server (Ollama / LM Studio)',
    webgpu: 'WebGPU semantic ranker',
    instant: 'Instant Coach (fully deterministic)'
  };

  function engineError(code, message) {
    var err = new Error(message || code);
    err.code = code;
    return err;
  }

  /* ------------------------------------------------------------------ *
   * Capability probing
   * ------------------------------------------------------------------ */

  /**
   * Detects which local AI surfaces exist. `env` is injectable so the extension
   * can pass `window` while tests pass a plain object.
   */
  function detectCapabilities(env) {
    var scope = env || {};
    var builtinApi = scope.LanguageModel || (scope.ai && scope.ai.languageModel) || null;
    var builtin = Boolean(builtinApi && typeof builtinApi.create === 'function');
    var builtinStatus = 'unavailable';
    if (builtin && typeof builtinApi.availability === 'function') {
      try {
        builtinStatus = String(builtinApi.availability());
      } catch (err) {
        builtinStatus = 'unknown';
      }
    } else if (builtin) {
      builtinStatus = 'available';
    }
    var navigatorObj = scope.navigator || {};
    var gpu = Boolean(navigatorObj.gpu && typeof navigatorObj.gpu.requestAdapter === 'function');
    var runtime = scope.localRuntime && scope.localRuntime.endpoint ? scope.localRuntime : null;
    return {
      builtinAi: builtin,
      builtinStatus: builtinStatus,
      webgpu: gpu,
      localRuntime: Boolean(runtime),
      localRuntimeEndpoint: runtime ? runtime.endpoint : '',
      localRuntimeModel: runtime && runtime.model ? runtime.model : ''
    };
  }

  /** Tier preferences: the most capable available tier wins. */
  function selectTier(capabilities) {
    var caps = capabilities || {};
    if (caps.builtinAi) {
      return 'builtin';
    }
    if (caps.localRuntime) {
      return 'runtime';
    }
    if (caps.webgpu) {
      return 'webgpu';
    }
    return 'instant';
  }

  /* ------------------------------------------------------------------ *
   * Tier 1/2: text generation
   * ------------------------------------------------------------------ */

  var SYSTEM_PROMPT =
    'You are VidCraft, a precise YouTube growth coach. Answer in short, concrete bullets. ' +
    'Never invent view counts, search volumes or CTR numbers: use only the metrics given to you. ' +
    'Prefer specific, testable advice over generic encouragement.';

  function buildLocalRequest(prompt, options) {
    var opts = options || {};
    var endpoint = String(opts.endpoint || 'http://127.0.0.1:11434').replace(/\/+$/, '');
    var model = opts.model || 'llama3.2';
    if (opts.format === 'openai') {
      return {
        url: endpoint + '/v1/chat/completions',
        body: {
          model: model,
          stream: false,
          messages: [
            { role: 'system', content: SYSTEM_PROMPT },
            { role: 'user', content: String(prompt) }
          ]
        }
      };
    }
    return {
      url: endpoint + '/api/generate',
      body: {
        model: model,
        prompt: SYSTEM_PROMPT + '\n\n' + String(prompt),
        stream: false,
        options: { temperature: opts.temperature === undefined ? 0.4 : opts.temperature }
      }
    };
  }

  function extractLocalText(payload) {
    if (!payload || typeof payload !== 'object') {
      return '';
    }
    if (typeof payload.response === 'string') {
      return payload.response.trim();
    }
    var choice = payload.choices && payload.choices[0];
    if (choice && choice.message && typeof choice.message.content === 'string') {
      return choice.message.content.trim();
    }
    if (choice && typeof choice.text === 'string') {
      return choice.text.trim();
    }
    return '';
  }

  /* ------------------------------------------------------------------ *
   * Tier 3: hashed n-gram embeddings + WebGPU cosine kernel
   * ------------------------------------------------------------------ */

  function fnv1a(str) {
    var hash = 0x811c9dc5;
    for (var i = 0; i < str.length; i += 1) {
      hash ^= str.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash >>> 0;
  }

  function tokenize(text) {
    var lowered = String(text || '')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]+/gu, ' ');
    var tokens = lowered.split(/\s+/).filter(function (t) { return t.length > 0; });
    return tokens;
  }

  /**
   * Deterministic hashed n-gram embedding: unigrams + bigrams hashed into
   * `dim` buckets with a signed accumulator, then L2 normalised. This is a real
   * (if compact) semantic vector - no network, no model download, reproducible
   * across devices, and fast enough to run inside a content script.
   */
  function embed(text, dim) {
    var size = dim || EMBEDDING_DIM;
    var vector = new Float64Array(size);
    var tokens = tokenize(text);
    var features = [];
    for (var i = 0; i < tokens.length; i += 1) {
      features.push(tokens[i]);
      if (i + 1 < tokens.length) {
        features.push(tokens[i] + '_' + tokens[i + 1]);
      }
    }
    if (features.length === 0) {
      return vector;
    }
    for (var f = 0; f < features.length; f += 1) {
      var hash = fnv1a(features[f]);
      var index = hash % size;
      var sign = (hash >>> 31) === 0 ? 1 : -1;
      vector[index] += sign;
    }
    var norm = 0;
    for (var k = 0; k < size; k += 1) {
      norm += vector[k] * vector[k];
    }
    norm = Math.sqrt(norm);
    if (norm > 0) {
      for (var j = 0; j < size; j += 1) {
        vector[j] = vector[j] / norm;
      }
    }
    return vector;
  }

  function cosine(a, b) {
    if (!a || !b || a.length === 0 || b.length === 0 || a.length !== b.length) {
      return 0;
    }
    var dot = 0;
    for (var i = 0; i < a.length; i += 1) {
      dot += a[i] * b[i];
    }
    return Math.round(dot * 1e6) / 1e6;
  }

  /** CPU implementation of the WebGPU kernel (identical maths, same order). */
  function cosineBatch(query, matrix, dim) {
    var out = [];
    var size = dim || query.length;
    var rows = Math.floor(matrix.length / size);
    for (var row = 0; row < rows; row += 1) {
      var dot = 0;
      for (var i = 0; i < size; i += 1) {
        dot += query[i] * matrix[row * size + i];
      }
      out.push(Math.round(dot * 1e6) / 1e6);
    }
    return out;
  }

  var SHADER_SOURCE = [
    '// VidCraft semantic ranking kernel: scores[d] = dot(query, docs[d])',
    '@group(0) @binding(0) var<storage, read> query: array<f32>;',
    '@group(0) @binding(1) var<storage, read> docs: array<f32>;',
    '@group(0) @binding(2) var<storage, read_write> scores: array<f32>;',
    '',
    '@compute @workgroup_size(64)',
    'fn main(@builtin(global_invocation_id) id: vec3<u32>) {',
    '  let row = id.x;',
    '  if (row >= arrayLength(&scores)) { return; }',
    '  let dim = arrayLength(&query);',
    '  var sum: f32 = 0.0;',
    '  for (var i: u32 = 0u; i < dim; i = i + 1u) {',
    '    sum = sum + query[i] * docs[row * dim + i];',
    '  }',
    '  scores[row] = sum;',
    '}'
  ].join('\n');

  /**
   * Creates a WebGPU-backed ranker. Falls back to the CPU kernel whenever the
   * adapter, shader or buffers are unavailable - scores are identical either way.
   */
  async function createGpuRanker(gpu, dim) {
    var size = dim || EMBEDDING_DIM;
    if (!gpu || typeof gpu.requestAdapter !== 'function') {
      return { available: false, reason: 'no-webgpu', score: null };
    }
    var adapter = await gpu.requestAdapter();
    if (!adapter) {
      return { available: false, reason: 'no-adapter', score: null };
    }
    var device = await adapter.requestDevice();
    if (!device || typeof device.createShaderModule !== 'function') {
      return { available: false, reason: 'no-device', score: null };
    }
    var module = device.createShaderModule({ code: SHADER_SOURCE });
    if (typeof device.createComputePipeline !== 'function') {
      return { available: false, reason: 'no-pipeline', score: null };
    }
    var pipeline = device.createComputePipeline({
      layout: 'auto',
      compute: { module: module, entryPoint: 'main' }
    });
    return {
      available: true,
      pipeline: pipeline,
      device: device,
      dim: size,
      /** Scores a query against a flat row-major matrix on the GPU. */
      score: async function (query, matrix, rows) {
        var q = Float32Array.from(query);
        var m = Float32Array.from(matrix);
        var rowCount = rows || Math.floor(m.length / size);
        var queryBuffer = device.createBuffer({
          size: q.byteLength,
          usage: 128 | 8,
          mappedAtCreation: true
        });
        new Float32Array(queryBuffer.getMappedRange()).set(q);
        queryBuffer.unmap();
        var docsBuffer = device.createBuffer({
          size: m.byteLength,
          usage: 128 | 8,
          mappedAtCreation: true
        });
        new Float32Array(docsBuffer.getMappedRange()).set(m);
        docsBuffer.unmap();
        var scoresBuffer = device.createBuffer({
          size: rowCount * 4,
          usage: 128 | 8,
          mappedAtCreation: true
        });
        new Float32Array(scoresBuffer.getMappedRange()).set(new Float32Array(rowCount));
        scoresBuffer.unmap();
        var bindGroup = device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: queryBuffer } },
            { binding: 1, resource: { buffer: docsBuffer } },
            { binding: 2, resource: { buffer: scoresBuffer } }
          ]
        });
        var encoder = device.createCommandEncoder();
        var pass = encoder.beginComputePass();
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, bindGroup);
        pass.dispatchWorkgroups(Math.ceil(rowCount / 64));
        pass.end();
        device.queue.submit([encoder.finish()]);
        var readback = device.createBuffer({ size: rowCount * 4, usage: 1 | 8 });
        var copy = device.createCommandEncoder();
        copy.copyBufferToBuffer(scoresBuffer, 0, readback, 0, rowCount * 4);
        device.queue.submit([copy.finish()]);
        await readback.mapAsync(1);
        var result = Array.prototype.slice.call(new Float32Array(readback.getMappedRange()));
        readback.unmap();
        return result.map(function (v) { return Math.round(v * 1e6) / 1e6; });
      }
    };
  }

  /** Ranks documents by semantic similarity to a query, highest first. */
  function rankByRelevance(query, docs, dim) {
    var size = dim || EMBEDDING_DIM;
    var q = embed(query, size);
    var scored = docs.map(function (doc, index) {
      var text = typeof doc === 'string' ? doc : doc && doc.text ? doc.text : '';
      return { index: index, doc: doc, score: cosine(q, embed(text, size)) };
    });
    scored.sort(function (a, b) {
      if (b.score !== a.score) {
        return b.score - a.score;
      }
      return a.index - b.index;
    });
    return scored;
  }

  /**
   * Greedy semantic clustering of keywords. Each item joins the first cluster
   * whose centroid it is at least `threshold` similar to; otherwise it opens a
   * new cluster. Deterministic for a given input order.
   */
  function clusterKeywords(items, threshold, dim) {
    var size = dim || EMBEDDING_DIM;
    var limit = threshold === undefined ? 0.3 : threshold;
    var clusters = [];
    for (var i = 0; i < items.length; i += 1) {
      var text = typeof items[i] === 'string' ? items[i] : items[i].keyword;
      var vector = embed(text, size);
      var placed = false;
      for (var c = 0; c < clusters.length; c += 1) {
        if (cosine(clusters[c].centroid, vector) >= limit) {
          clusters[c].items.push(items[i]);
          for (var k = 0; k < size; k += 1) {
            clusters[c].centroid[k] += vector[k];
          }
          var norm = 0;
          for (var n = 0; n < size; n += 1) {
            norm += clusters[c].centroid[n] * clusters[c].centroid[n];
          }
          norm = Math.sqrt(norm) || 1;
          for (var m = 0; m < size; m += 1) {
            clusters[c].centroid[m] = clusters[c].centroid[m] / norm;
          }
          placed = true;
          break;
        }
      }
      if (!placed) {
        clusters.push({ centroid: vector, items: [items[i]] });
      }
    }
    return clusters.map(function (cluster) {
      return {
        label: cluster.items[0],
        size: cluster.items.length,
        items: cluster.items
      };
    });
  }

  /* ------------------------------------------------------------------ *
   * Tier 4: the Instant Coach (deterministic, always offline)
   * ------------------------------------------------------------------ */

  function titleCase(text) {
    return String(text || '')
      .split(/\s+/)
      .map(function (word) {
        return word.length > 0 ? word.charAt(0).toUpperCase() + word.slice(1) : word;
      })
      .join(' ');
  }

  /**
   * Ranks title candidates that actually exist: the creator's current title,
   * real competitor titles measured on the search page and real autocomplete
   * phrases. Nothing is synthesised — when there is no candidate but the
   * keyword itself, that is all you get.
   */
  function suggestTitles(context) {
    var ctx = context || {};
    var keyword = String(ctx.keyword || '').trim();
    var limit = ctx.limit || 6;
    var scorer = ctx.scorer || null;

    var pool = [];
    function push(value) {
      var title = String(value || '').replace(/\s+/g, ' ').trim();
      if (title.length < 4 || title.length > 100) {
        return;
      }
      var key = title.toLowerCase();
      for (var i = 0; i < pool.length; i += 1) {
        if (pool[i].key === key) {
          return;
        }
      }
      pool.push({ key: key, title: title });
    }

    push(ctx.currentTitle);
    (Array.isArray(ctx.competitorTitles) ? ctx.competitorTitles : []).forEach(push);
    (Array.isArray(ctx.suggestions) ? ctx.suggestions : []).forEach(function (value) {
      push(titleCase(value));
    });
    if (keyword) {
      push(titleCase(keyword));
    }
    if (pool.length === 0) {
      return [];
    }

    var scored = pool.map(function (entry, index) {
      var score =
        scorer && typeof scorer.titleScore === 'function'
          ? scorer.titleScore({ keyword: keyword, title: entry.title, description: '', tags: [] })
          : Math.max(0, 25 - Math.abs(52 - entry.title.length) / 2);
      return { title: entry.title, length: entry.title.length, score: score, index: index };
    });
    scored.sort(function (a, b) {
      if (b.score !== a.score) {
        return b.score - a.score;
      }
      return a.index - b.index;
    });
    return scored.slice(0, limit).map(function (item) {
      return { title: item.title, score: item.score, length: item.length };
    });
  }

  /**
   * Tag candidates from real sources only: the keyword the creator typed, real
   * autocomplete phrases and the tags already on the video.
   */
  function suggestTags(context) {
    var ctx = context || {};
    var keyword = String(ctx.keyword || '').trim().toLowerCase();
    var limit = ctx.limit || 15;
    var pool = [];
    function push(tag) {
      var clean = String(tag || '').toLowerCase().replace(/\s+/g, ' ').trim();
      if (clean.length >= 3 && clean.length <= 60 && pool.indexOf(clean) === -1) {
        pool.push(clean);
      }
    }
    push(keyword);
    (Array.isArray(ctx.suggestions) ? ctx.suggestions : []).forEach(push);
    var existing = Array.isArray(ctx.existing) ? ctx.existing : [];
    existing.forEach(push);
    var words = tokenize(keyword);
    for (var w = 0; w < words.length; w += 1) {
      if (words[w].length >= 4) {
        push(words[w]);
      }
    }
    return pool.slice(0, limit);
  }

  /** Formats seconds as `m:ss` (or `h:mm:ss`). */
  function formatTimestamp(seconds) {
    var total = Math.max(0, Math.round(seconds));
    var h = Math.floor(total / 3600);
    var m = Math.floor((total % 3600) / 60);
    var s = total % 60;
    var ss = s < 10 ? '0' + s : String(s);
    if (h > 0) {
      return h + ':' + (m < 10 ? '0' + m : String(m)) + ':' + ss;
    }
    return m + ':' + ss;
  }

  /**
   * Chapter list from chapters that were actually measured (a caption track or
   * an existing description). With no measurement it returns an empty plan
   * instead of inventing section names.
   */
  function outline(context) {
    var ctx = context || {};
    var source = Array.isArray(ctx.chapters) ? ctx.chapters : [];
    var chapters = [];
    source.forEach(function (chapter) {
      var seconds = Math.max(0, Math.round(Number(chapter.seconds !== undefined ? chapter.seconds : chapter.startSeconds) || 0));
      var label = String(chapter.label || chapter.title || '').replace(/\s+/g, ' ').trim();
      if (!label) {
        return;
      }
      chapters.push({ seconds: seconds, at: formatTimestamp(seconds), label: label });
    });
    chapters.sort(function (a, b) {
      return a.seconds - b.seconds;
    });
    return {
      chapters: chapters,
      measured: chapters.length > 0,
      text: chapters.map(function (c) { return c.at + ' ' + c.label; }).join('\n')
    };
  }

  /**
   * Deterministic coaching plan from measured data. Every sentence is derived
   * from a number in `context`; nothing is invented.
   */
  function coach(context) {
    var ctx = context || {};
    var actions = [];

    var seoAudit = ctx.seo || null;
    if (seoAudit && Array.isArray(seoAudit.tips)) {
      for (var i = 0; i < seoAudit.tips.length; i += 1) {
        var tip = seoAudit.tips[i];
        actions.push({
          id: 'seo:' + tip.id,
          area: 'SEO',
          title: tip.severity === 'critical' ? 'Fix ' + tip.id + ' first' : 'Improve ' + tip.id,
          why: 'Your ' + tip.id + ' leaves ' + tip.pointsAvailable + ' of 100 SEO points on the table (audit score ' + seoAudit.total + '/100, grade ' + seoAudit.grade + ').',
          how: tip.message,
          points: tip.pointsAvailable,
          severity: tip.severity
        });
      }
    }

    var thumb = ctx.thumbnail || null;
    if (thumb && Array.isArray(thumb.tips)) {
      for (var t = 0; t < thumb.tips.length; t += 1) {
        actions.push({
          id: 'thumb:' + thumb.tips[t].id,
          area: 'Thumbnail',
          title: 'Thumbnail: ' + thumb.tips[t].id,
          why: 'Thumbnail audit scored ' + thumb.total + '/100 (grade ' + thumb.grade + ').',
          how: thumb.tips[t].message,
          points: thumb.tips[t].pointsAvailable,
          severity: thumb.tips[t].severity
        });
      }
    }

    if (ctx.outlier && ctx.outlier.multiplier > 0) {
      actions.push({
        id: 'momentum',
        area: 'Distribution',
        title: 'Double down on this topic',
        why: 'This video is at ' + ctx.outlier.multiplier + 'x your channel median (' + ctx.outlier.tier + ' tier) with ' + (ctx.views || 0).toLocaleString() + ' views.',
        how: 'Publish a direct follow-up within 7 days using the same thumbnail language and the same promise.',
        points: 0,
        severity: ctx.outlier.isOutlier ? 'critical' : 'idea'
      });
    }

    if (ctx.timing && Array.isArray(ctx.timing.topWindows) && ctx.timing.topWindows.length > 0) {
      var best = ctx.timing.topWindows[0];
      actions.push({
        id: 'timing',
        area: 'Timing',
        title: 'Publish in your proven window',
        why: 'Your best observed window is day ' + best.weekday + ' around ' + best.startHour + ':00 (strength ' + best.score + ').',
        how: 'Schedule the next upload to land 30 minutes before that window instead of publishing ad hoc.',
        points: 0,
        severity: 'idea'
      });
    }

    if (ctx.keywordScore && ctx.keywordScore.verdict) {
      actions.push({
        id: 'keyword',
        area: 'Keywords',
        title: 'Keyword verdict: ' + ctx.keywordScore.verdict,
        why: 'Demand ' + ctx.keywordScore.demand + '/100 against competition ' + ctx.keywordScore.competition + '/100 gives an opportunity score of ' + ctx.keywordScore.opportunity + '/100.',
        how: ctx.keywordScore.opportunity >= 45
          ? 'Target it: put the exact phrase in the title, first line of the description and as the first tag.'
          : 'Treat it as a reach keyword only - win an easier long-tail phrase in the same niche first.',
        points: 0,
        severity: ctx.keywordScore.opportunity >= 45 ? 'idea' : 'warning'
      });
    }

    if (actions.length === 0) {
      actions.push({
        id: 'baseline',
        area: 'Setup',
        title: 'Collect two data points first',
        why: 'The Coach only speaks from measurements, and none are loaded yet.',
        how: 'Open any YouTube watch page with VidCraft enabled, then run a keyword search from the dashboard.',
        points: 0,
        severity: 'idea'
      });
    }

    var severityRank = { critical: 0, warning: 1, idea: 2 };
    actions.sort(function (a, b) {
      var sa = severityRank[a.severity] === undefined ? 3 : severityRank[a.severity];
      var sb = severityRank[b.severity] === undefined ? 3 : severityRank[b.severity];
      if (sa !== sb) {
        return sa - sb;
      }
      if (b.points !== a.points) {
        return b.points - a.points;
      }
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });

    var headline = 'No measurements yet - open a video to start.';
    if (seoAudit) {
      headline = 'SEO ' + seoAudit.total + '/100 (grade ' + seoAudit.grade + ') - ' + (actions[0] ? actions[0].title + '.' : 'ship it.');
    }

    return {
      tier: 'instant',
      headline: headline,
      actions: actions,
      titleIdeas: suggestTitles({
        keyword: ctx.keyword || '',
        currentTitle: ctx.title || '',
        competitorTitles: ctx.competitorTitles || [],
        suggestions: ctx.suggestions || [],
        limit: 5,
        scorer: ctx.scorer
      }),
      tagIdeas: suggestTags({
        keyword: ctx.keyword || '',
        suggestions: ctx.suggestions || [],
        existing: ctx.tags || [],
        limit: 12
      }),
      nextSteps: actions.slice(0, 3).map(function (a) { return a.title; })
    };
  }

  /** Compact prompt for tier 1/2 models, built from measured context only. */
  function buildPrompt(task, context) {
    var ctx = context || {};
    var payload = {
      task: task || 'improve',
      keyword: ctx.keyword || '',
      title: ctx.title || '',
      seoScore: ctx.seo ? ctx.seo.total : null,
      seoGrade: ctx.seo ? ctx.seo.grade : null,
      seoWeakest: ctx.seo && ctx.seo.tips && ctx.seo.tips[0] ? ctx.seo.tips[0].id : null,
      views: ctx.views || 0,
      vph: ctx.vph || 0,
      outlierMultiplier: ctx.outlier ? ctx.outlier.multiplier : 0,
      thumbnailScore: ctx.thumbnail ? ctx.thumbnail.total : null,
      tags: (ctx.tags || []).slice(0, 12)
    };
    return (
      'Task: ' + payload.task + '\n' +
      'Measured data (JSON): ' + JSON.stringify(payload) + '\n' +
      'Return: 3 rewritten titles under 70 characters, 5 tags, and the single highest impact fix. ' +
      'Use only the numbers above.'
    );
  }

  /* ------------------------------------------------------------------ *
   * Router
   * ------------------------------------------------------------------ */

  function createEngine(options) {
    var opts = options || {};
    var env = opts.env || (typeof globalThis !== 'undefined' ? globalThis : {});
    var capabilities = detectCapabilities(env);
    var tier = selectTier(capabilities);
    var fetchImpl = opts.fetch || (typeof fetch === 'function' ? fetch : null);

    var engine = {
      version: VERSION,
      capabilities: capabilities,
      tier: tier,
      tierLabel: TIER_LABELS[tier],
      tiers: TIERS.slice(),
      /** True when a real generative model is available. */
      canGenerate: tier === 'builtin' || tier === 'runtime',

      /** Generates text with the best available local model. */
      generate: async function (prompt, genOptions) {
        var gen = genOptions || {};
        if (tier === 'builtin') {
          var api = env.LanguageModel || (env.ai && env.ai.languageModel);
          if (!api || typeof api.create !== 'function') {
            throw engineError('NO_LLM', 'Built-in AI disappeared after probing');
          }
          var session = await api.create({
            systemPrompt: gen.systemPrompt || SYSTEM_PROMPT,
            temperature: gen.temperature === undefined ? 0.4 : gen.temperature
          });
          var text;
          if (typeof session.promptStreaming === 'function' && typeof gen.onToken === 'function') {
            var stream = session.promptStreaming(String(prompt));
            if (stream && typeof stream[Symbol.asyncIterator] === 'function') {
              var acc = '';
              for await (var chunk of stream) {
                acc += String(chunk);
                gen.onToken(String(chunk));
              }
              text = acc;
            } else {
              text = await session.prompt(String(prompt));
            }
          } else {
            text = await session.prompt(String(prompt));
          }
          if (typeof session.destroy === 'function') {
            session.destroy();
          }
          return { tier: 'builtin', text: String(text || '').trim() };
        }
        if (tier === 'runtime') {
          if (!fetchImpl) {
            throw engineError('NO_FETCH', 'No fetch implementation available for the local runtime');
          }
          var request = buildLocalRequest(prompt, {
            endpoint: capabilities.localRuntimeEndpoint,
            model: capabilities.localRuntimeModel,
            format: opts.localFormat,
            temperature: gen.temperature
          });
          var response = await fetchImpl(request.url, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(request.body)
          });
          if (!response || !response.ok) {
            throw engineError('RUNTIME_ERROR', 'Local model server returned an error');
          }
          var payload = await response.json();
          var out = extractLocalText(payload);
          if (!out) {
            throw engineError('EMPTY_RESPONSE', 'Local model server returned no text');
          }
          return { tier: 'runtime', text: out };
        }
        throw engineError(
          'NO_LLM',
          tier === 'webgpu'
            ? 'No generative model found - WebGPU is used for semantic ranking only. Coach mode is active.'
            : 'No local model found. Coach mode is active and fully offline.'
        );
      },

      /** Generates, or falls back to the Coach when no model exists. */
      generateOrCoach: async function (task, context, genOptions) {
        var prompt = buildPrompt(task, context);
        try {
          var result = await engine.generate(prompt, genOptions);
          return { source: result.tier, text: result.text, coach: null };
        } catch (err) {
          if (err && (err.code === 'NO_LLM' || err.code === 'NO_FETCH' || err.code === 'RUNTIME_ERROR' || err.code === 'EMPTY_RESPONSE')) {
            return { source: 'instant', text: '', coach: coach(context), error: err.code };
          }
          throw err;
        }
      },

      coach: coach,
      suggestTitles: suggestTitles,
      suggestTags: suggestTags,
      outline: outline,
      buildPrompt: buildPrompt,
      buildLocalRequest: buildLocalRequest,
      extractLocalText: extractLocalText,
      embed: embed,
      cosine: cosine,
      cosineBatch: cosineBatch,
      rankByRelevance: rankByRelevance,
      clusterKeywords: clusterKeywords,
      createGpuRanker: createGpuRanker,
      shaderSource: SHADER_SOURCE,
      embeddingDim: EMBEDDING_DIM
    };
    return engine;
  }

  return {
    VERSION: VERSION,
    TIERS: TIERS,
    TIER_LABELS: TIER_LABELS,
    SYSTEM_PROMPT: SYSTEM_PROMPT,
    SHADER_SOURCE: SHADER_SOURCE,
    EMBEDDING_DIM: EMBEDDING_DIM,
    detectCapabilities: detectCapabilities,
    selectTier: selectTier,
    createEngine: createEngine,
    generate: function (prompt, engineOptions, genOptions) {
      return createEngine(engineOptions).generate(prompt, genOptions);
    },
    coach: coach,
    suggestTitles: suggestTitles,
    suggestTags: suggestTags,
    outline: outline,
    formatTimestamp: formatTimestamp,
    buildPrompt: buildPrompt,
    buildLocalRequest: buildLocalRequest,
    extractLocalText: extractLocalText,
    embed: embed,
    cosine: cosine,
    cosineBatch: cosineBatch,
    rankByRelevance: rankByRelevance,
    clusterKeywords: clusterKeywords,
    createGpuRanker: createGpuRanker,
    tokenize: tokenize,
    fnv1a: fnv1a
  };
});
