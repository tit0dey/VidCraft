'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const ai = require('../src/index.js');
const scoring = require('../../../apps/extension/src/scoring.js');

const scorer = { titleScore: (input) => scoring.seo.titleScore(input) };

/* ------------------------------------------------------------------ *
 * Capability probing + routing
 * ------------------------------------------------------------------ */

test('detectCapabilities reports nothing when nothing exists', () => {
  const caps = ai.detectCapabilities({});
  assert.equal(caps.builtinAi, false);
  assert.equal(caps.builtinStatus, 'unavailable');
  assert.equal(caps.webgpu, false);
  assert.equal(caps.localRuntime, false);
});

test('detectCapabilities finds the built-in model and asks for availability', () => {
  const caps = ai.detectCapabilities({
    LanguageModel: { create: () => {}, availability: () => 'downloadable' }
  });
  assert.equal(caps.builtinAi, true);
  assert.equal(caps.builtinStatus, 'downloadable');
});

test('detectCapabilities supports the legacy ai.languageModel namespace', () => {
  const caps = ai.detectCapabilities({ ai: { languageModel: { create: () => {} } } });
  assert.equal(caps.builtinAi, true);
  assert.equal(caps.builtinStatus, 'available');
});

test('detectCapabilities finds WebGPU and a local runtime', () => {
  const caps = ai.detectCapabilities({
    navigator: { gpu: { requestAdapter: () => {} } },
    localRuntime: { endpoint: 'http://127.0.0.1:11434', model: 'llama3.2' }
  });
  assert.equal(caps.webgpu, true);
  assert.equal(caps.localRuntime, true);
  assert.equal(caps.localRuntimeModel, 'llama3.2');
});

test('selectTier prefers the most capable surface', () => {
  assert.equal(ai.selectTier({ builtinAi: true, localRuntime: true, webgpu: true }), 'builtin');
  assert.equal(ai.selectTier({ builtinAi: false, localRuntime: true, webgpu: true }), 'runtime');
  assert.equal(ai.selectTier({ builtinAi: false, localRuntime: false, webgpu: true }), 'webgpu');
  assert.equal(ai.selectTier({}), 'instant');
});

/* ------------------------------------------------------------------ *
 * Tier 1: built-in model
 * ------------------------------------------------------------------ */

test('generate uses the on-device model and returns its text', async () => {
  const calls = [];
  const env = {
    LanguageModel: {
      create: async (options) => {
        calls.push(options);
        return {
          prompt: async (prompt) => 'three titles ' + prompt.length,
          destroy: () => {}
        };
      }
    }
  };
  const engine = ai.createEngine({ env });
  assert.equal(engine.tier, 'builtin');
  assert.equal(engine.canGenerate, true);
  const result = await engine.generate('improve my title');
  assert.equal(result.tier, 'builtin');
  assert.match(result.text, /^three titles \d+$/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].systemPrompt, ai.SYSTEM_PROMPT);
});

test('generate streams tokens when the model supports it', async () => {
  const tokens = [];
  const env = {
    LanguageModel: {
      create: async () => ({
        promptStreaming: () => (async function* () {
          yield 'hello ';
          yield 'world';
        })()
      })
    }
  };
  const engine = ai.createEngine({ env });
  const result = await engine.generate('x', { onToken: (t) => tokens.push(t) });
  assert.equal(result.text, 'hello world');
  assert.deepEqual(tokens, ['hello ', 'world']);
});

/* ------------------------------------------------------------------ *
 * Tier 2: local runtime
 * ------------------------------------------------------------------ */

test('generate posts to the local model server and extracts the text', async () => {
  const requests = [];
  const fakeFetch = async (url, init) => {
    requests.push({ url, init });
    return { ok: true, json: async () => ({ response: 'local answer' }) };
  };
  const engine = ai.createEngine({
    env: { localRuntime: { endpoint: 'http://127.0.0.1:11434/', model: 'qwen2.5' } },
    fetch: fakeFetch
  });
  assert.equal(engine.tier, 'runtime');
  const result = await engine.generate('hello');
  assert.equal(result.tier, 'runtime');
  assert.equal(result.text, 'local answer');
  assert.equal(requests[0].url, 'http://127.0.0.1:11434/api/generate');
  const body = JSON.parse(requests[0].init.body);
  assert.equal(body.model, 'qwen2.5');
  assert.equal(body.stream, false);
  assert.ok(body.prompt.includes('hello'));
});

test('buildLocalRequest switches between Ollama and OpenAI shapes', () => {
  const ollama = ai.buildLocalRequest('p', { endpoint: 'http://localhost:8080', model: 'm' });
  assert.ok(ollama.url.endsWith('/api/generate'));
  const openai = ai.buildLocalRequest('p', { endpoint: 'http://localhost:8080', model: 'm', format: 'openai' });
  assert.ok(openai.url.endsWith('/v1/chat/completions'));
  assert.equal(openai.body.messages[1].content, 'p');
});

test('extractLocalText understands every local server payload', () => {
  assert.equal(ai.extractLocalText({ response: ' a ' }), 'a');
  assert.equal(ai.extractLocalText({ choices: [{ message: { content: 'b' } }] }), 'b');
  assert.equal(ai.extractLocalText({ choices: [{ text: 'c' }] }), 'c');
  assert.equal(ai.extractLocalText({}), '');
  assert.equal(ai.extractLocalText(null), '');
});

test('runtime errors surface a typed error and fall back to the coach', async () => {
  const engine = ai.createEngine({
    env: { localRuntime: { endpoint: 'http://127.0.0.1:1' } },
    fetch: async () => ({ ok: false, json: async () => ({}) })
  });
  await assert.rejects(() => engine.generate('x'), (err) => err.code === 'RUNTIME_ERROR');
  const fallback = await engine.generateOrCoach('improve', { keyword: 'rust' });
  assert.equal(fallback.source, 'instant');
  assert.equal(fallback.error, 'RUNTIME_ERROR');
  assert.ok(fallback.coach.actions.length > 0);
});

/* ------------------------------------------------------------------ *
 * Honest failure when no LLM exists
 * ------------------------------------------------------------------ */

test('generate refuses to invent text without a model', async () => {
  const engine = ai.createEngine({ env: {} });
  assert.equal(engine.tier, 'instant');
  assert.equal(engine.canGenerate, false);
  await assert.rejects(() => engine.generate('x'), (err) => err.code === 'NO_LLM' && /Coach mode/.test(err.message));
});

test('generateOrCoach always produces a plan', async () => {
  const engine = ai.createEngine({ env: {} });
  const result = await engine.generateOrCoach('audit', { keyword: 'rust gui', views: 1000 });
  assert.equal(result.source, 'instant');
  assert.equal(result.text, '');
  assert.equal(result.coach.tier, 'instant');
  assert.ok(result.coach.titleIdeas.length > 0);
  assert.ok(result.coach.tagIdeas.length > 0);
});

test('buildPrompt contains only measured fields', () => {
  const prompt = ai.buildPrompt('rewrite', {
    keyword: 'rust',
    title: 'T',
    views: 100,
    vph: 5,
    seo: { total: 71, grade: 'B', tips: [{ id: 'title' }] },
    thumbnail: { total: 64 },
    outlier: { multiplier: 3.2 },
    tags: ['a', 'b']
  });
  assert.match(prompt, /Task: rewrite/);
  assert.match(prompt, /"seoScore":71/);
  assert.match(prompt, /Use only the numbers above/);
});

/* ------------------------------------------------------------------ *
 * Instant Coach
 * ------------------------------------------------------------------ */

test('coach ranks actions by severity then recoverable points', () => {
  const context = {
    keyword: 'rust gui',
    views: 48000,
    seo: {
      total: 61,
      grade: 'C',
      tips: [
        { id: 'description', severity: 'warning', pointsAvailable: 6, message: 'Expand the description' },
        { id: 'title', severity: 'critical', pointsAvailable: 12, message: 'Rewrite the title' },
        { id: 'tags', severity: 'idea', pointsAvailable: 1.2, message: 'More tags' }
      ]
    },
    thumbnail: { total: 40, grade: 'D', tips: [{ id: 'contrast', severity: 'critical', pointsAvailable: 11, message: 'Raise contrast' }] },
    outlier: { multiplier: 3.4, tier: 'strong', isOutlier: true },
    timing: { topWindows: [{ weekday: 2, startHour: 18, score: 92.5 }] },
    keywordScore: { demand: 87, competition: 32, opportunity: 76.9, verdict: 'Goldmine' },
    scorer
  };
  const plan = ai.coach(context);
  assert.equal(plan.tier, 'instant');
  assert.match(plan.headline, /SEO 61\/100 \(grade C\)/);
  assert.equal(plan.actions[0].severity, 'critical');
  assert.ok(plan.actions.length >= 6);
  const areas = plan.actions.map((a) => a.area);
  for (const area of ['SEO', 'Thumbnail', 'Distribution', 'Timing', 'Keywords']) {
    assert.ok(areas.includes(area), `missing ${area}`);
  }
  const momentum = plan.actions.find((a) => a.id === 'momentum');
  assert.match(momentum.why, /3\.4x your channel median/);
  assert.match(momentum.why, /48,000 views/);
  const keyword = plan.actions.find((a) => a.id === 'keyword');
  assert.match(keyword.why, /Demand 87\/100 against competition 32\/100/);
  assert.equal(plan.nextSteps.length, 3);
});

test('coach never invents data when nothing is measured', () => {
  const plan = ai.coach({});
  assert.equal(plan.actions.length, 1);
  assert.equal(plan.actions[0].id, 'baseline');
  assert.match(plan.headline, /No measurements yet/);
});

/* ------------------------------------------------------------------ *
 * Titles, tags, outline
 * ------------------------------------------------------------------ */

test('suggestTitles only ranks titles that really exist', () => {
  // With nothing measured, the creator's own keyword is the only candidate.
  const bare = ai.suggestTitles({ keyword: 'rust gui', limit: 20, scorer });
  assert.equal(bare.length, 1);
  assert.equal(bare[0].title, 'Rust Gui');

  const titles = ai.suggestTitles({
    keyword: 'rust gui',
    currentTitle: 'Rust GUI in 2026: 7 Proven Patterns',
    competitorTitles: ['Rust GUI tutorial for beginners', 'Why Rust GUIs feel slow'],
    suggestions: ['rust gui egui', 'rust gui tauri'],
    limit: 20,
    scorer,
  });
  assert.equal(titles.length, 6, 'current + 2 competitors + 2 suggestions + keyword');
  const pool = titles.map((item) => item.title);
  for (const expected of [
    'Rust GUI in 2026: 7 Proven Patterns',
    'Rust GUI tutorial for beginners',
    'Rust Gui Egui',
  ]) {
    assert.ok(pool.includes(expected), expected);
  }
  for (const item of titles) {
    assert.equal(item.score, scoring.seo.titleScore({ keyword: 'rust gui', title: item.title }));
    assert.ok(item.title.length <= 100, item.title);
  }
  for (let i = 1; i < titles.length; i += 1) {
    assert.ok(titles[i - 1].score >= titles[i].score, 'sorted by score');
  }
  assert.deepEqual(ai.suggestTitles({ keyword: '' }), []);
});

test('suggestTitles deduplicates and keeps the current title', () => {
  const titles = ai.suggestTitles({
    keyword: 'bread',
    currentTitle: 'My own title',
    competitorTitles: ['my own title', 'Bread baking basics'],
    limit: 20,
    scorer,
  });
  const seen = new Set(titles.map((t) => t.title));
  assert.equal(seen.size, titles.length);
  assert.ok(seen.has('My own title'));
});

test('suggestTitles never invents a template title', () => {
  const titles = ai.suggestTitles({ keyword: 'sourdough', limit: 20, scorer });
  for (const item of titles) {
    assert.equal(item.title.toLowerCase(), 'sourdough');
  }
});

test('suggestTags only echoes real phrases', () => {
  const tags = ai.suggestTags({
    keyword: 'sourdough bread',
    suggestions: ['sourdough bread recipe', 'sourdough starter tips', 'bread scoring'],
    existing: ['baking'],
    limit: 8,
  });
  assert.equal(tags[0], 'sourdough bread');
  assert.ok(tags.includes('sourdough bread recipe'));
  assert.ok(tags.includes('baking'));
  assert.equal(new Set(tags).size, tags.length);
  for (const tag of tags) {
    assert.ok(!/tutorial|for beginners|^2026$/.test(tag), 'no synthetic suffix tags: ' + tag);
  }
  const merged = ai.suggestTags({ keyword: 'rust', existing: ['rust', 'egui'], limit: 10 });
  assert.ok(merged.includes('egui'));
});

test('outline uses measured chapters and stays empty otherwise', () => {
  const empty = ai.outline({ keyword: 'rust gui' });
  assert.equal(empty.measured, false);
  assert.deepEqual(empty.chapters, []);
  assert.equal(empty.text, '');

  const plan = ai.outline({
    chapters: [
      { startSeconds: 130, title: 'then we draw the layout' },
      { startSeconds: 0, title: 'welcome back to the channel' },
    ],
  });
  assert.equal(plan.measured, true);
  assert.equal(plan.chapters.length, 2);
  assert.equal(plan.chapters[0].at, '0:00');
  assert.equal(plan.chapters[1].at, '2:10');
  assert.match(plan.text, /^0:00 welcome back to the channel/);
  assert.equal(ai.formatTimestamp(0), '0:00');
  assert.equal(ai.formatTimestamp(3725), '1:02:05');
  assert.equal(ai.formatTimestamp(-5), '0:00');
});

/* ------------------------------------------------------------------ *
 * Embeddings, ranking, clustering
 * ------------------------------------------------------------------ */

test('embed is deterministic and normalised', () => {
  const a = ai.embed('rust gui tutorial');
  const b = ai.embed('rust gui tutorial');
  assert.equal(a.length, ai.EMBEDDING_DIM);
  assert.deepEqual(Array.from(a), Array.from(b));
  const norm = Math.sqrt(Array.from(a).reduce((acc, v) => acc + v * v, 0));
  assert.ok(Math.abs(norm - 1) < 1e-9, `norm ${norm}`);
  assert.equal(ai.embed('').length, ai.EMBEDDING_DIM);
});

test('cosine similarity matches intuition', () => {
  const base = ai.embed('rust gui tutorial');
  assert.equal(ai.cosine(base, ai.embed('rust gui tutorial')), 1);
  const related = ai.cosine(base, ai.embed('rust gui course'));
  const unrelated = ai.cosine(base, ai.embed('sourdough starter'));
  assert.ok(related > unrelated, `${related} > ${unrelated}`);
  assert.equal(ai.cosine(base, base.slice(1)), 0);
  assert.equal(ai.cosine(null, base), 0);
});

test('cosineBatch reproduces the per-row cosine', () => {
  const q = ai.embed('rust gui');
  const rows = ['rust gui', 'sourdough'].map((t) => ai.embed(t));
  const flat = [];
  rows.forEach((row) => Array.from(row).forEach((v) => flat.push(v)));
  const batch = ai.cosineBatch(q, flat, ai.EMBEDDING_DIM);
  assert.equal(batch.length, 2);
  assert.equal(batch[0], ai.cosine(q, rows[0]));
  assert.equal(batch[1], ai.cosine(q, rows[1]));
});

test('rankByRelevance orders documents by similarity', () => {
  const ranked = ai.rankByRelevance('rust gui tutorial', ['sourdough baking', 'rust gui tutorial', 'rust gui course']);
  assert.equal(ranked.length, 3);
  assert.equal(ranked[0].index, 1);
  assert.ok(ranked[0].score > ranked[2].score);
  assert.deepEqual(ai.rankByRelevance('x', []), []);
});

test('clusterKeywords groups semantically close terms', () => {
  const clusters = ai.clusterKeywords(['rust gui tutorial', 'rust gui course', 'sourdough baking', 'sourdough starter']);
  assert.equal(clusters.length, 2);
  assert.equal(clusters[0].size, 2);
  assert.equal(clusters[1].size, 2);
  assert.equal(clusters.reduce((acc, c) => acc + c.items.length, 0), 4);
  assert.deepEqual(ai.clusterKeywords([]), []);
});

test('shader source is a real compute kernel', () => {
  assert.match(ai.SHADER_SOURCE, /@compute/);
  assert.match(ai.SHADER_SOURCE, /@workgroup_size\(64\)/);
  assert.match(ai.SHADER_SOURCE, /storage/);
});

test('createGpuRanker degrades gracefully without a GPU', async () => {
  const none = await ai.createGpuRanker(null);
  assert.equal(none.available, false);
  assert.equal(none.reason, 'no-webgpu');
  const noAdapter = await ai.createGpuRanker({ requestAdapter: async () => null });
  assert.equal(noAdapter.available, false);
  assert.equal(noAdapter.reason, 'no-adapter');
});

test('engine exposes the whole public surface', () => {
  const engine = ai.createEngine({ env: {} });
  for (const key of ['generate', 'generateOrCoach', 'coach', 'suggestTitles', 'suggestTags', 'outline', 'embed', 'cosine', 'rankByRelevance', 'clusterKeywords']) {
    assert.equal(typeof engine[key], 'function', key);
  }
  assert.deepEqual(engine.tiers, ['builtin', 'runtime', 'webgpu', 'instant']);
  assert.equal(engine.embeddingDim, ai.EMBEDDING_DIM);
  assert.equal(engine.version, '1.2.0');
});
