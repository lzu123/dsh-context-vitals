'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../src/engine.cjs');

const NOW = '2026-12-19T12:00:00.000Z';
const fullSignals = () => ({
  context: { percent: 92, usedTokens: 117760, windowTokens: 128000, source: 'live' },
  turns: { value: 64, source: 'live' },
  topics: { value: 6, list: [], source: 'manual' },
  anomalies: {
    items: [
      { type: 'forgot_requirement', count: 2 },
      { type: 'repeated_error', count: 2 },
      { type: 'unresponsive_to_correction', count: 1 },
    ],
    reviewed: true,
    source: 'manual',
  },
});

test('score bands cover 0–100 without gaps or overlaps', () => {
  const expected = { 0: 'good', 24: 'good', 25: 'mild', 44: 'mild', 45: 'attention', 64: 'attention', 65: 'high', 84: 'high', 85: 'critical', 100: 'critical' };
  for (const [score, key] of Object.entries(expected)) assert.equal(E.levelForScore(Number(score)).key, key);
  for (let i = 0; i < 101; i++) {
    const l = E.levelForScore(i);
    assert.ok(i >= l.min && i <= l.max);
  }
  assert.deepEqual(E.LEVELS.map((l) => [l.min, l.max]), [[0, 24], [25, 44], [45, 64], [65, 84], [85, 100]]);
});

test('component maxima are 50 / 30 / 20 and total stays within 0–100 in every mode', () => {
  for (const mode of E.MODE_KEYS) {
    const r = E.evaluate(fullSignals(), mode, { now: NOW });
    assert.ok(r.breakdown.context.earned <= 50);
    assert.ok(r.breakdown.anomalies.earned <= 30);
    assert.ok(r.breakdown.complexity.earned <= 20);
    assert.ok(r.score >= 0 && r.score <= 100);
    assert.equal(r.breakdown.context.max, 50);
    assert.equal(r.breakdown.anomalies.max, 30);
    assert.equal(r.breakdown.complexity.max, 20);
    assert.equal(r.rawTotal, Math.round((r.breakdown.context.earned + r.breakdown.anomalies.earned + r.breakdown.complexity.earned) * 100) / 100);
  }
});

test('context scoring: non-linear risk weight activates strictly after 70%', () => {
  const at = (p) => { const r = E.evaluate({ context: { percent: p, source: 'live' } }, 'normal'); return r.breakdown.context; };
  assert.equal(at(70).boost, 0); assert.equal(at(70).over70, false);
  for (const p of [70.1, 71, 75, 80, 90, 100]) {
    const c = at(p);
    assert.equal(c.over70, true, `over70 at ${p}`);
    assert.ok(c.boost > 0, `boost at ${p}`);
    assert.ok(c.earned >= c.curvePoints - 0.01);
  }
  // Each additional point of occupancy adds more risk after 70% than just below it.
  const d = (a, b) => at(b).curvePoints - at(a).curvePoints;
  assert.ok(d(70, 71) > d(69, 70));
  assert.ok(d(70, 75) / 5 > d(65, 70) / 5);
  assert.ok(at(80).earned > at(70).earned && at(90).earned > at(80).earned && at(100).earned > at(90).earned);
  assert.equal(at(100).earned, 50);
  // Monotonic across the threshold.
  let prev = -1;
  for (let p = 0; p <= 100; p += 0.5) { const e = at(p).earned; assert.ok(e >= prev - 1e-9, `monotonic at ${p}`); prev = e; }
});

test('mode presets are ordered lenient < normal < strict on mixed signals', () => {
  const s = { context: { percent: 80, source: 'live' }, turns: { value: 30, source: 'live' }, topics: { value: 3, list: [], source: 'manual' }, anomalies: { items: [{ type: 'off_task', count: 1 }], reviewed: true, source: 'manual' } };
  const l = E.evaluate(s, 'lenient').score; const n = E.evaluate(s, 'normal').score; const st = E.evaluate(s, 'strict').score;
  assert.ok(l < n && n < st, `expected ${l} < ${n} < ${st}`);
  assert.equal(E.evaluate(s, 'bogus').mode, 'normal');
});

test('anomalies: six types, repeats cost more, score saturates below 30', () => {
  assert.equal(E.ANOMALY_TYPES.length, 6);
  assert.deepEqual(E.ANOMALY_TYPES.map((a) => a.type), ['forgot_requirement', 'repeated_error', 'contradiction', 'unresponsive_to_correction', 'off_task', 'perfunctory']);
  const one = E.evaluate({ anomalies: { items: [{ type: 'perfunctory', count: 1 }], source: 'manual' } });
  const two = E.evaluate({ anomalies: { items: [{ type: 'perfunctory', count: 2 }], source: 'manual' } });
  assert.ok(two.breakdown.anomalies.earned > one.breakdown.anomalies.earned);
  assert.match(two.suggestions.map((x) => x.zh).join(''), /重复 2 次/);
  const all = E.evaluate({ anomalies: { items: E.ANOMALY_TYPES.map((a) => ({ type: a.type, count: 9 })), source: 'manual' } }, 'strict');
  assert.ok(all.breakdown.anomalies.earned <= 30 && all.breakdown.anomalies.earned > 29);
  assert.ok(all.alerts.some((a) => a.key === 'anomaly-repeat'));
});

test('unknown data is marked unknown, not fabricated; insufficient data has no rating', () => {
  const r = E.evaluate({});
  assert.equal(r.status, 'insufficient');
  assert.equal(r.score, null);
  assert.equal(r.level.key, 'unknown');
  assert.equal(r.confidence.value, 0);
  assert.deepEqual(r.unknown, ['context', 'turns', 'topics']);
  assert.equal(r.suggestions[0].key, 'add-data');
  assert.equal(r.alerts.length, 0);
  assert.match(r.basis[0].zh, /未知/);
  assert.match(r.basis[0].en, /unknown/);
  // malformed / out-of-range values are not accepted as real data
  const bad = E.evaluate({ context: { percent: 'abc', source: 'live' }, turns: { value: null }, topics: { value: 0 } });
  assert.equal(bad.status, 'insufficient');
  assert.equal(bad.signals.context.source, 'unknown');
});

test('confidence reflects data sources and unverified anomalies', () => {
  const liveAllReviewed = E.evaluate({ context: { percent: 30, source: 'live' }, turns: { value: 5, source: 'live' }, topics: { value: 2, list: [], source: 'manual' }, anomalies: { items: [], reviewed: true, source: 'manual' } });
  assert.equal(liveAllReviewed.confidence.value, Math.round(50 + 30 + 10 + 8.5));
  assert.equal(liveAllReviewed.confidence.label.key, 'high');
  assert.equal(liveAllReviewed.confidence.cappedByUnverified, false);
  const unverified = E.evaluate({ context: { percent: 30, source: 'live' }, turns: { value: 5, source: 'live' }, topics: { value: 2, list: [], source: 'manual' }, anomalies: { items: [], reviewed: false, source: 'none' } });
  assert.ok(unverified.confidence.value < liveAllReviewed.confidence.value);
  assert.equal(unverified.confidence.value, 87);
  // Even a high numeric share must not be labelled "high" while the anomaly
  // dimension is an unchecked assumption.
  assert.equal(unverified.confidence.label.key, 'medium');
  assert.equal(unverified.confidence.cappedByUnverified, true);
  assert.match(unverified.basis[1].zh, /尚未核验/);
  const single = E.evaluate({ anomalies: { items: [{ type: 'perfunctory', count: 1 }], source: 'manual' } });
  assert.equal(single.confidence.value, 30);
  assert.equal(single.confidence.label.key, 'low');
});

test('composeSignals: live auto values, manual overrides, validation, restore', () => {
  const auto = { contextPercent: 42.34, usedTokens: 54200, windowTokens: 128000, turns: 9 };
  const base = E.composeSignals({ auto, inputs: { contextPercent: '', turns: '', topics: '' }, origins: {}, anomalies: {}, reviewed: false });
  assert.equal(base.signals.context.percent, 42.3);
  assert.equal(base.signals.context.source, 'live');
  assert.equal(base.signals.turns.value, 9); assert.equal(base.signals.turns.source, 'live');
  assert.equal(base.signals.topics.value, null); assert.equal(base.signals.topics.source, 'unknown');
  assert.equal(base.signals.anomalies.reviewed, false);
  assert.deepEqual(base.errors, {});

  const manual = E.composeSignals({ auto, inputs: { contextPercent: '81.26', turns: '31', topics: '4' }, origins: { contextPercent: 'manual' }, anomalies: { off_task: 2 }, reviewed: false });
  assert.equal(manual.signals.context.percent, 81.3); assert.equal(manual.signals.context.source, 'manual'); assert.equal(manual.signals.context.usedTokens, null);
  assert.equal(manual.signals.turns.value, 31); assert.equal(manual.signals.turns.source, 'manual');
  assert.equal(manual.signals.topics.value, 4); assert.equal(manual.signals.topics.source, 'manual');
  assert.equal(manual.signals.anomalies.reviewed, true); assert.equal(manual.signals.anomalies.items[0].count, 2);
  assert.match(E.evaluate(manual.signals).basis[0].zh, /手动补充/);

  const imported = E.composeSignals({ auto, inputs: { contextPercent: '77', turns: '12', topics: '3' }, origins: { contextPercent: 'imported', turns: 'estimate', topics: 'estimate' }, anomalies: { contradiction: 1 }, anomalySource: 'estimate', reviewed: false });
  assert.equal(imported.signals.context.source, 'imported');
  assert.equal(imported.signals.turns.source, 'estimate');
  assert.equal(imported.signals.topics.source, 'estimate');
  assert.equal(imported.signals.anomalies.source, 'estimate');

  const invalid = E.composeSignals({ auto, inputs: { contextPercent: '120', turns: '3.5', topics: '0' }, origins: {}, anomalies: {} });
  assert.deepEqual(invalid.errors, { contextPercent: 'range', turns: 'range', topics: 'range' });
  assert.equal(invalid.signals.context.source, 'live');
  assert.equal(invalid.signals.context.percent, 42.3);
  assert.equal(invalid.signals.turns.source, 'live');
  assert.equal(invalid.signals.topics.value, null);
});

test('export document round-trips through parseImport (raw JSON, fenced block, full report)', () => {
  const result = E.evaluate(fullSignals(), 'strict', { now: NOW });
  const doc = E.buildExportDoc(result, { sessionId: 'sess-1', title: '示例会话', createdAt: NOW });
  assert.equal(doc.schema, E.SCHEMA);
  assert.equal(doc.mode, 'strict');
  assert.equal(doc.signals.context.percent, 92);
  assert.equal(doc.result.score, result.score);
  const json = JSON.stringify(doc, null, 2);
  for (const text of [json, '前缀说明\n```json\n' + json + '\n```\n后缀', '检测报告：\n' + json + '\n请导入。']) {
    const imp = E.parseImport(text);
    assert.equal(imp.ok, true, JSON.stringify(imp));
    assert.equal(imp.mode, 'strict');
    assert.deepEqual(imp.changed.sort(), ['anomalies', 'context', 'topics', 'turns']);
    assert.equal(imp.signals.context.percent, 92);
    assert.equal(imp.signals.context.source, 'imported');
    assert.equal(imp.signals.turns.value, 64);
    assert.equal(imp.signals.topics.value, 6);
    assert.equal(imp.signals.anomalies.items.length, 3);
    assert.equal(imp.signals.anomalies.source, 'manual');
    const again = E.evaluate(imp.signals, imp.mode);
    assert.equal(again.score, result.score);
    assert.equal(again.level.key, result.level.key);
  }
  // AI-estimate sources survive the round trip as lower-trust sources.
  const aiDoc = E.buildExportDoc(E.evaluate({ ...fullSignals(), anomalies: { ...fullSignals().anomalies, source: 'estimate' }, topics: { value: 4, list: ['甲', '乙'], source: 'estimate' } }), { createdAt: NOW });
  const aiImp = E.parseImport(JSON.stringify(aiDoc));
  assert.equal(aiImp.signals.topics.source, 'estimate');
  assert.equal(aiImp.signals.anomalies.source, 'estimate');
});

test('parseImport rejects bad input with explicit errors and sanitizes items', () => {
  assert.deepEqual(E.parseImport(''), { ok: false, error: 'EMPTY' });
  assert.equal(E.parseImport('hello').error, 'NOT_JSON');
  assert.equal(E.parseImport('{"schema":"other/v1","signals":{}}').error, 'SCHEMA');
  assert.equal(E.parseImport(JSON.stringify({ schema: E.SCHEMA, signals: {} })).error, 'NO_DATA');
  const messy = E.parseImport(JSON.stringify({
    schema: E.SCHEMA, mode: 'weird',
    signals: {
      context: { percent: 140, source: 'live' },
      turns: { value: 12.5, source: 'live' },
      topics: { value: 3, source: 'manual' },
      anomalies: { items: [{ type: 'nonsense', count: 2 }, { type: 'off_task', count: 1 }, { type: 'off_task', count: 1 }], reviewed: false, source: 'weird' },
    },
  }));
  assert.equal(messy.ok, true);
  assert.equal(messy.mode, null);
  assert.equal(messy.signals.context.source, 'unknown');
  assert.equal(messy.signals.turns.value, null);
  assert.equal(messy.signals.topics.value, 3);
  assert.deepEqual(messy.signals.anomalies.items, [{ type: 'off_task', count: 2 }]);
  assert.ok(messy.warnings.includes('MODE_IGNORED'));
  assert.ok(messy.warnings.includes('CONTEXT_RANGE_IGNORED'));
  assert.ok(messy.warnings.includes('TURNS_RANGE_IGNORED'));
  assert.ok(messy.warnings.includes('ANOMALY_ITEMS_IGNORED'));
});

test('handoff memo contains all seven required sections and honest unknowns', () => {
  const r = E.evaluate(fullSignals(), 'normal', { now: NOW });
  const memo = E.buildHandoff(r, { lang: 'zh', now: NOW, title: '重构登录流程', sessionId: 'sess-abc', memo: { goal: '完成登录重构并上线', done: '已完成接口迁移', todo: '补齐回归测试', preferences: '不要引入新依赖', artifacts: 'src/auth.ts', pitfalls: '旧 cookie 未清理导致测试串扰', next: '先跑回归测试' } });
  for (const heading of ['## 1. 当前任务及最终目标', '## 2. 已完成的工作', '## 3. 尚未完成的事项', '## 4. 我的个人偏好和硬性要求', '## 5. 重要数据、链接和文件', '## 6. 已经踩过的坑及解决方案', '## 7. 下一步应该执行的操作']) {
    assert.ok(memo.includes(heading), 'missing ' + heading);
  }
  for (const piece of ['重构登录流程', 'sess-abc', '完成登录重构并上线', '已完成接口迁移', '补齐回归测试', '不要引入新依赖', 'src/auth.ts', '旧 cookie 未清理导致测试串扰', '先跑回归测试', '92%', '64', '自定义风险参考']) {
    assert.ok(memo.includes(piece), 'missing ' + piece);
  }
  assert.ok(memo.split('\n').filter((l) => /^\d+\. /.test(l)).length >= 1);
  const unknownMemo = E.buildHandoff(E.evaluate({}), { lang: 'zh', now: NOW });
  assert.ok(unknownMemo.includes('数据不足') || unknownMemo.includes('⚪'));
  assert.ok(unknownMemo.includes('未知'));
  assert.ok(unknownMemo.includes('（待补充）'));
  const enMemo = E.buildHandoff(r, { lang: 'en', now: NOW, title: 'Refactor login', memo: {} });
  for (const h of ['## 1. Current task and final goal', '## 2. Completed work', '## 3. Open items', '## 4. My preferences and hard requirements', '## 5. Important data, links and files', '## 6. Pitfalls already hit and their solutions', '## 7. What to do next']) {
    assert.ok(enMemo.includes(h), 'missing ' + h);
  }
});

test('copyText: clipboard API, execCommand fallback, and failure reporting', async () => {
  let written = null;
  const ok1 = await E.copyText('hello', { navigator: { clipboard: { writeText: async (v) => { written = v; } } }, document: null });
  assert.deepEqual(ok1, { ok: true, method: 'clipboard' }); assert.equal(written, 'hello');

  const calls = [];
  let appended = null; let removed = null;
  const fakeDoc = {
    body: { appendChild: (n) => { appended = n; }, removeChild: (n) => { removed = n; } },
    createElement: (tag) => ({ tag, value: '', style: {}, setAttribute() {}, focus() {}, select() {}, setSelectionRange(a, b) { calls.push(['range', a, b]); } }),
    execCommand: (cmd) => { calls.push(['exec', cmd]); return true; },
  };
  const ok2 = await E.copyText('fallback text', { navigator: { clipboard: { writeText: async () => { throw new Error('denied'); } } }, document: fakeDoc });
  assert.deepEqual(ok2, { ok: true, method: 'execCommand' });
  assert.equal(appended.value, 'fallback text'); assert.equal(appended.tag, 'textarea');
  assert.equal(removed, appended);
  assert.deepEqual(calls[0], ['range', 0, 'fallback text'.length]);
  assert.deepEqual(calls[1], ['exec', 'copy']);
  // When primary fails and no document fallback exists, use document fallback alone.
  const ok3 = await E.copyText('x', { navigator: {}, document: fakeDoc });
  assert.deepEqual(ok3, { ok: true, method: 'execCommand' });
  const fail = await E.copyText('x', { navigator: { clipboard: { writeText: async () => { throw new Error('nope'); } } }, document: { body: { appendChild() {}, removeChild() {} }, createElement: () => ({ style: {} }), execCommand: () => false } });
  assert.equal(fail.ok, false); assert.match(fail.error, /execCommand/);
  const none = await E.copyText('x', { navigator: null, document: null });
  assert.equal(none.ok, false);
});
