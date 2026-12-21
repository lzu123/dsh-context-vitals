'use strict';
/*
 * Host-half tests: tool + prompt registration, evidence reading from local
 * sessions/projections, Markdown report + importable JSON doc, quick commands.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const engine = require(path.join(ROOT, 'src/engine.cjs'));
const hostModuleUrl = pathToFileURL(path.join(ROOT, 'index.js')).href;

const userEv = (text, kind = 'user') => ({ type: 'user/message', data: { content: [{ type: 'text', text }], source: { kind } } });
const assistantEv = (text) => ({ type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'text', text }] } } });

function fakeToolCtx(overrides = {}) {
  const state = { tools: [], sections: [], effects: [], events: null, sessionEvents: null, snapshot: null, livePressure: null, observed: [] };
  const ctx = {
    tools: { register(def) { state.tools.push(def); return () => { state.removed = true; }; } },
    systemPrompt: { section(sec) { state.sections.push(sec); return () => {}; } },
    effect(fn, label) { state.effects.push(label); return fn(); },
    sessionQuery: {
      async observeSession(id, options) {
        state.observed.push({ id, options });
        if (overrides.observeThrows) throw new Error('not persisted yet');
        const events = overrides.events !== undefined ? overrides.events : state.events;
        const obs = {
          source: overrides.source || 'live',
          header: { title: '缓存命中率优化讨论' },
          events,
          projections: { asOfSeq: 99, values: overrides.values !== undefined ? overrides.values : state.snapshot, meta: {} },
          [Symbol.dispose]() { state.disposed = true; },
        };
        return obs;
      },
    },
    sessions: { get(id) { state.getSessionId = id; return overrides.session || null; } },
    sessionProjections: { getProjections(session) { return { values: overrides.fallbackValues || {} }; } },
    tokenMeter: { contextPressure(session) { return overrides.livePressure || null; } },
    ...overrides.ctx,
  };
  return { ctx, state };
}

test('module import works and apply registers the tool + quick-command prompt section as effects', async () => {
  const mod = await import(hostModuleUrl);
  assert.equal(mod.name, 'context-vitals');
  assert.deepEqual([...mod.inject].sort(), ['systemPrompt', 'tools']);
  const { ctx, state } = fakeToolCtx();
  mod.apply(ctx);
  assert.equal(state.tools.length, 1);
  const tool = state.tools[0];
  assert.equal(tool.name, 'context_vitals');
  assert.equal(typeof tool.execute, 'function');
  assert.equal(typeof tool.output.render, 'function');
  assert.ok(tool.description.includes('状态检测') && tool.description.includes('你降智了吗'));
  // Raw schema subset: only annotation/list/object keywords allowed.
  const ALLOWED = new Set(['type', 'oneOf', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const', 'description', 'title', 'default', 'examples']);
  const walk = (node, where) => {
    assert.ok(node && typeof node === 'object' && !Array.isArray(node), where);
    for (const key of Object.keys(node)) assert.ok(ALLOWED.has(key), `${where}: unsupported schema keyword "${key}"`);
    if (node.properties) for (const [k, v] of Object.entries(node.properties)) walk(v, where + '.' + k);
    if (node.items) walk(node.items, where + '[]');
    if (node.oneOf) node.oneOf.forEach((v, i) => walk(v, where + '.oneOf[' + i + ']'));
  };
  walk(mod.__test.PARAMETERS, 'parameters');
  walk(mod.__test.OUTPUT_SCHEMA, 'output');
  assert.deepEqual([...mod.__test.PARAMETERS.properties.mode.enum], ['lenient', 'normal', 'strict']);
  assert.equal(mod.__test.PARAMETERS.additionalProperties, false);
  assert.equal(state.sections.length, 1);
  const sec = state.sections[0];
  assert.equal(sec.name, 'context-vitals:quick-commands');
  assert.equal(sec.order, 420);
  assert.equal(sec.interpolate, false);
  for (const trigger of ['状态检测', '测一下', '你降智了吗']) assert.ok(sec.text.includes(trigger));
  assert.ok(sec.text.includes('context_vitals'));
  assert.ok(sec.text.includes('未知'));
  assert.ok(sec.text.includes('自定义风险参考'));
  assert.ok(sec.text.includes('导入'));
  assert.equal(state.effects.length, 2);
});

test('executeVitals reads live session evidence and returns a report + importable doc', async () => {
  const mod = await import(hostModuleUrl);
  const events = [userEv('帮我优化缓存命中率'), assistantEv('好的，先看命中率指标'), { type: 'tool/call', data: {} }, userEv('后台任务', 'system'), assistantEv(''), userEv('再压测一下'), userEv('还有部署脚本')];
  const { ctx, state } = fakeToolCtx({ events, values: { contextPressure: { pressureTokens: 75000, projectedTokens: 82000, contextWindow: 100000 }, sessionStats: { turns: 4 }, contextBreakdown: { systemTokens: 1000, toolsTokens: 2000, messageTokens: 3000 } } });
  mod.apply(ctx);
  const tool = state.tools[0];
  const result = await mod.__test.executeVitals(ctx, {}, { agent: { session: { id: 'sess-live-1' } }, signal: undefined });
  assert.ok(result.report && result.doc);
  const { doc, report } = result;
  assert.equal(doc.schema, engine.SCHEMA);
  assert.equal(doc.sessionId, 'sess-live-1');
  assert.equal(doc.title, '缓存命中率优化讨论');
  assert.equal(doc.mode, 'normal');
  assert.equal(doc.signals.context.source, 'live');
  assert.equal(doc.signals.context.percent, 82);
  assert.equal(doc.signals.context.usedTokens, 82000);
  assert.equal(doc.signals.context.windowTokens, 100000);
  assert.deepEqual([doc.signals.turns.value, doc.signals.turns.source], [4, 'live']);
  assert.equal(doc.signals.topics.value, null);
  assert.equal(doc.signals.topics.source, 'unknown');
  assert.equal(doc.signals.anomalies.items.length, 0);
  assert.equal(doc.signals.anomalies.reviewed, false);
  assert.equal(doc.signals.anomalies.source, 'none');
  // Recompute independently with the engine.
  const expected = engine.evaluate(doc.signals, 'normal');
  assert.equal(doc.result.score, expected.score);
  assert.equal(doc.result.level, expected.level.key);
  assert.equal(doc.result.level, 'attention');
  assert.equal(doc.result.status, 'rated');
  assert.equal(doc.result.confidence, expected.confidence.value);
  assert.ok(doc.result.confidence > 0 && doc.result.confidence < 100, 'unverified signals must lower confidence');
  assert.equal(state.observed.length, 1);
  assert.equal(state.observed[0].id, 'sess-live-1');
  assert.equal(state.disposed, true, 'observation lease must be disposed');
  // Report content.
  assert.ok(report.includes('上下文生命体征 · 对话状态检测'));
  assert.ok(report.includes('需要注意'));
  assert.ok(report.includes('评分依据'));
  assert.ok(report.includes('改善建议'));
  assert.ok(report.includes('风险预警'));
  assert.ok(report.includes('82%'));
  assert.ok(report.includes('100,000') || report.includes('100000'));
  assert.ok(report.includes('自定义风险参考，并非官方模型智力指标'));
  assert.ok(report.includes('未知'));
  assert.ok(report.includes('4 轮'));
  assert.ok(report.includes('导入 / 导出检测结果'));
  // The JSON block in the report is complete and importable.
  const fence = /```json\s*\n([\s\S]*?)\n```/.exec(report);
  assert.ok(fence, 'report must contain a json code fence');
  const parsedFromReport = JSON.parse(fence[1]);
  assert.deepEqual(parsedFromReport, doc);
  const imported = engine.parseImport(report);
  assert.equal(imported.ok, true);
  assert.deepEqual(imported.signals.context, { ...doc.signals.context, source: 'imported' });
  assert.deepEqual(imported.signals.turns, { value: 4, source: 'imported' });
  assert.equal(imported.signals.topics.value, null);
  // Output renderer.
  const blocks = tool.output.render({}, result);
  assert.deepEqual(blocks, [{ type: 'text', text: report }]);
});

test('unreviewed unverified state never fabricates values and falls back to zh without events', async () => {
  const { ctx } = fakeToolCtx({ observeThrows: true });
  let threw = null;
  // ctx.sessions.get returns undefined, sessions.list exists only to prove it is NOT consulted.
  let listed = false;
  ctx.sessions.list = () => { listed = true; return [{ id: 'other-session' }]; };
  let result;
  try { result = await (await import(hostModuleUrl)).__test.executeVitals(ctx, {}, { agent: { session: { id: 'new-session' } } }); } catch (e) { threw = e; }
  assert.equal(threw, null);
  assert.equal(listed, false, 'must not guess another session');
  const { doc, report } = result;
  assert.equal(doc.sessionId, 'new-session');
  assert.equal(doc.signals.context.source, 'unknown');
  assert.equal(doc.signals.context.percent, null);
  assert.equal(doc.signals.turns.value, null);
  assert.equal(doc.signals.turns.source, 'unknown');
  assert.equal(doc.signals.topics.value, null);
  assert.equal(doc.signals.anomalies.reviewed, false);
  assert.equal(doc.result.status, 'insufficient');
  assert.equal(doc.result.score, null);
  assert.equal(doc.result.confidence, 0);
  assert.ok(report.includes('数据不足'));
  assert.ok(report.includes('上下文占用：未知'));
  assert.ok(report.includes('对话轮数：未知'));
  assert.ok(report.includes('话题数量：未知'));
  assert.ok(report.includes('上下文生命体征 · 对话状态检测'), 'defaults to Chinese when no user text is readable');
  assert.equal(engine.parseImport(report).ok, false);
  assert.equal(engine.parseImport(report).error, 'NO_DATA');
});

test('optional AI estimates (topics/anomalies) are marked as estimates and strict mode is honored', async () => {
  const mod = await import(hostModuleUrl);
  const { ctx } = fakeToolCtx({ events: [userEv('Please check this chat')], values: { contextPressure: { pressureTokens: 62000, contextWindow: 100000 }, turnOutline: [{ turn: 1 }, { turn: 2 }, { turn: 3 }] } });
  const args = {
    mode: 'strict', lang: 'en', topics: 4,
    anomalies: [{ type: 'contradiction', count: 2 }, { type: 'off_task' }, { type: 'bogus', count: 5 }, { type: 'contradiction', count: 1 }],
    anomalies_reviewed: false,
  };
  const { doc, report } = await mod.__test.executeVitals(ctx, args, { agent: { session: { id: 'sess-est' } } });
  assert.equal(doc.mode, 'strict');
  assert.equal(doc.signals.context.percent, 62);
  assert.equal(doc.signals.turns.value, 3, 'turnOutline fallback counts turns');
  assert.deepEqual(doc.signals.turns.source, 'live');
  assert.equal(doc.signals.topics.value, 4);
  assert.equal(doc.signals.topics.source, 'estimate');
  assert.deepEqual(doc.signals.anomalies.items, [{ type: 'contradiction', count: 3 }, { type: 'off_task', count: 1 }]);
  assert.equal(doc.signals.anomalies.source, 'estimate');
  assert.equal(doc.signals.anomalies.reviewed, true);
  const expected = engine.evaluate(doc.signals, 'strict');
  assert.equal(doc.result.score, expected.score);
  assert.ok(report.includes('Context Vitals · Conversation Status Check'));
  assert.ok(report.includes('Risk level'));
  assert.ok(report.includes('Why this score'));
  assert.ok(report.includes('Suggestions'));
  assert.ok(report.includes('AI') || report.includes('estimate'));
  assert.equal(engine.parseImport(report).ok, true);
});

test('anomalies_reviewed with no anomalies scores 0 anomaly points and no anomaly warning', async () => {
  const mod = await import(hostModuleUrl);
  const { ctx } = fakeToolCtx({ events: [userEv('状态检测')], values: { contextPressure: { pressureTokens: 20000, contextWindow: 100000 }, sessionStats: { turns: 2 } } });
  const { doc } = await mod.__test.executeVitals(ctx, { anomalies_reviewed: true }, { agent: { session: { id: 'sess-clean' } } });
  assert.equal(doc.signals.anomalies.reviewed, true);
  assert.equal(doc.signals.anomalies.source, 'estimate');
  assert.equal(doc.signals.anomalies.items.length, 0);
  assert.equal(doc.result.level, 'good');
  assert.equal((doc.result.alerts || []).length, 0);
  const basis = engine.evaluate(doc.signals, 'normal').basis;
  const anomaliesLine = basis.find((b) => b.key === 'anomalies');
  assert.equal(anomaliesLine.earned, 0);
  assert.ok(engine.evaluate(doc.signals, 'normal').confidence.value > engine.evaluate({ ...doc.signals, anomalies: { items: [], reviewed: false, source: 'none' } }, 'normal').confidence.value);
});

test('fallbacks: sessions.get readEvents + tokenMeter.contextPressure are used only when observation gives nothing', async () => {
  const mod = await import(hostModuleUrl);
  const session = { id: 'sess-fallback', readEvents: async (from) => { assert.equal(from, 0); return [userEv('第一问'), userEv('system note', 'system'), userEv('第二问'), userEv('第三问')]; } };
  const { ctx, state } = fakeToolCtx({ observeThrows: true, session, fallbackValues: {}, livePressure: { pressureTokens: 50000, contextWindow: 100000 } });
  const { doc, report } = await mod.__test.executeVitals(ctx, { lang: 'zh' }, { agent: { session: { id: 'sess-fallback' } } });
  assert.equal(state.getSessionId, 'sess-fallback');
  assert.equal(doc.signals.context.percent, 50);
  assert.equal(doc.signals.context.source, 'live');
  assert.equal(doc.signals.context.usedTokens, 50000);
  assert.deepEqual([doc.signals.turns.value, doc.signals.turns.source], [3, 'live']);
  assert.ok(report.includes('50%'));
});

test('sanitizeArgs clamps and filters bad input', async () => {
  const mod = await import(hostModuleUrl);
  const { sanitizeArgs } = mod.__test;
  assert.deepEqual(sanitizeArgs({ mode: 'weird', lang: 'fr', topics: 0 }), { mode: 'normal', lang: null, topics: null, anomalyItems: [], anomaliesReviewed: false });
  assert.deepEqual(sanitizeArgs(null), { mode: 'normal', lang: null, topics: null, anomalyItems: [], anomaliesReviewed: false });
  const r = sanitizeArgs({
    mode: 'lenient', lang: 'en', topics: 3.5, anomalies_reviewed: 'yes',
    anomalies: [{ type: 'contradiction', count: 2.7 }, { type: 'contradiction', count: -5 }, { type: 'contradiction', count: 'x' }, { type: 'off_task', count: 1000 }, { type: 'bogus', count: 3 }, null],
  });
  assert.equal(r.mode, 'lenient');
  assert.equal(r.lang, 'en');
  assert.equal(r.topics, null, 'non-integers are rejected');
  assert.equal(r.anomaliesReviewed, true);
  const map = Object.fromEntries(r.anomalyItems.map((x) => [x.type, x.count]));
  assert.deepEqual(map, { contradiction: 5, off_task: 99 });
  assert.equal(sanitizeArgs({ anomalies_reviewed: 'yes' }).anomaliesReviewed, false);
  assert.equal(sanitizeArgs({ anomalies_reviewed: true }).anomaliesReviewed, true);
});

test('Cordis-style ctx: optional services resolve through ctx.get and a failing projection pass retries with the log only', async () => {
  const mod = await import(hostModuleUrl);
  const calls = [];
  const events = [userEv('第一问'), userEv('system note', 'system'), userEv('第二问'), userEv('第三问')];
  const session = { id: 'sess-cordis', header: {}, snapshotEvents(from) { calls.push(['snapshotEvents', from]); return events; } };
  const services = {
    sessionQuery: {
      async observeSession(id, options) {
        calls.push(['observeSession', options.projectionMode || 'all']);
        if (options.projectionMode !== 'none') throw new Error('a foreign projection threw');
        return { source: 'live', header: {}, [Symbol.dispose]() { calls.push(['dispose']); } };
      },
      async readTitle() { return '真实会话标题'; },
    },
    sessions: { get(id) { calls.push(['sessions.get', id]); return session; } },
    sessionProjections: { getProjections(s) { assert.equal(s, session); return { values: { sessionStats: { turns: 9 } } }; } },
    tokenMeter: { contextPressure(s) { assert.equal(s, session); return { pressureTokens: 70000, contextWindow: 100000 }; } },
  };
  // Like a real Cordis plugin ctx: only injected services are plain properties;
  // every other service must be looked up dynamically through ctx.get(name).
  const ctx = {
    tools: { register() { return () => {}; } },
    systemPrompt: { section() { return () => {}; } },
    effect(fn) { return fn(); },
    get(name) { return services[name]; },
  };
  const { doc, report } = await mod.__test.executeVitals(ctx, { lang: 'zh' }, { agent: { session: { id: 'sess-cordis' } }, signal: new AbortController().signal });
  assert.deepEqual(calls.slice(0, 2), [['sessions.get', 'sess-cordis'], ['observeSession', 'all']]);
  assert.ok(calls.some((c) => c[0] === 'observeSession' && c[1] === 'none'), 'retries observeSession without projections');
  assert.ok(calls.some((c) => c[0] === 'snapshotEvents' && c[1] === 0), 'reads the live log through snapshotEvents');
  assert.deepEqual(doc.signals.context, { percent: 70, usedTokens: 70000, windowTokens: 100000, source: 'live' });
  assert.equal(doc.signals.turns.value, 9, 'sessionStats.turns wins over the event count');
  assert.equal(doc.signals.turns.source, 'live');
  assert.equal(doc.result.level, 'mild');
  assert.equal(doc.result.score, 35);
  assert.ok(report.includes('真实会话标题'));
});
