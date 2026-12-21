'use strict';
/**
 * Five simulated conversation workloads, exercised through the same public
 * engine functions the sidebar panel uses (composeSignals → evaluate →
 * buildHandoff/copyText → buildExportDoc/parseImport).
 *   A 清爽新会话       low usage, few turns, one topic, no anomalies
 *   B 多线并行         moderate usage, many turns, several topics
 *   C 需求反复变动     attention band with one perfunctory reply
 *   D 纠错后仍跑偏     high band with required 70% nonlinear boost and repeat alert
 *   E 上下文濒临极限   critical band: saturation, repeated anomalies, 90%+ context
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../src/engine.cjs');

const NOW = '2026-12-19T14:30:00.000Z';

const SCENARIOS = [
  {
    id: 'A', name: '清爽新会话',
    auto: { contextPercent: 12, usedTokens: 15360, windowTokens: 128000, turns: 2 },
    inputs: { contextPercent: '', turns: '', topics: '1' },
    review: true,
    anomalies: {},
    expect: { score: 5, level: 'good', emoji: '🟢', minConfidence: 90 },
    alerts: [],
    suggestions: ['level-good'],
  },
  {
    id: 'B', name: '多线并行轻度疲劳',
    auto: { contextPercent: 48, usedTokens: 61440, windowTokens: 128000, turns: 20 },
    inputs: { contextPercent: '', turns: '', topics: '3' },
    review: true,
    anomalies: {},
    expect: { score: 30, level: 'mild', emoji: '🟡', minConfidence: 90 },
    alerts: ['level-mild'],
    suggestions: ['level-mild'],
  },
  {
    id: 'C', name: '需求反复变动需要注意',
    auto: { contextPercent: 62, usedTokens: 79360, windowTokens: 128000, turns: 30 },
    inputs: { contextPercent: '', turns: '', topics: '4' },
    review: false,
    anomalies: { perfunctory: 1 },
    expect: { score: 48, level: 'attention', emoji: '🟠', minConfidence: 90 },
    alerts: ['level-attention'],
    suggestions: ['level-attention', 'context-55', 'anomaly-perfunctory'],
  },
  {
    id: 'D', name: '纠错后仍跑偏高风险',
    auto: { contextPercent: 81, usedTokens: 103680, windowTokens: 128000, turns: 55 },
    inputs: { contextPercent: '', turns: '', topics: '6' },
    review: false,
    anomalies: { forgot_requirement: 1, contradiction: 1 },
    expect: { score: 75, level: 'high', emoji: '🔴', minConfidence: 90 },
    alerts: ['level-high', 'context-boost'],
    suggestions: ['level-high', 'context-70', 'anomaly-forgot_requirement', 'anomaly-contradiction'],
  },
  {
    id: 'E', name: '上下文濒临极限',
    auto: { contextPercent: 96, usedTokens: 122880, windowTokens: 128000, turns: 120 },
    inputs: { contextPercent: '', turns: '', topics: '9' },
    review: false,
    anomalies: { forgot_requirement: 2, repeated_error: 2, contradiction: 2, off_task: 1, perfunctory: 1 },
    expect: { score: 96, level: 'critical', emoji: '⚫', minConfidence: 90 },
    alerts: ['level-critical', 'context-boost', 'anomaly-repeat'],
    suggestions: ['level-critical', 'context-90', 'turns-high', 'topics-many', 'anomaly-forgot_requirement'],
  },
];

function composeFor(s) {
  const composed = E.composeSignals({
    auto: { contextPercent: s.auto.contextPercent, usedTokens: s.auto.usedTokens, windowTokens: s.auto.windowTokens, turns: s.auto.turns },
    inputs: s.inputs,
    origins: {},
    anomalies: s.anomalies,
    anomalySource: 'manual',
    reviewed: s.review,
  });
  assert.deepEqual(composed.errors, {}, `${s.id}: simulated input should be valid`);
  return composed.signals;
}

function memoFor(s) {
  const long = '硬性要求：保留全部原始数据，不得删改用户明确提出的约束。\n第二行包含特殊字符 $& $1 `code` **加粗** 与 emoji 🚀。';
  return {
    goal: `完成场景 ${s.id}「${s.name}」的交付并验证所有验收项。`,
    done: `已完成场景 ${s.id} 的模拟对话与数据整理。`,
    todo: s.id === 'A' ? '' : `尚未完成：场景 ${s.id} 的交接复核。`,
    preferences: long,
    artifacts: 'docs/DETAIL.md · http://127.0.0.1:63521 · 关键数据：contextPressure=96%',
    pitfalls: `坑：读取不到的维度曾被误当成 0；解决：标为未知并降低置信度（场景 ${s.id}）。`,
    next: `先阅读交接文档，再执行场景 ${s.id} 的下一步。`,
  };
}

for (const s of SCENARIOS) {
  test(`场景 ${s.id}「${s.name}」：评分、预警、建议、交接、复制与导回全部正常`, async () => {
    const signals = composeFor(s);
    assert.equal(signals.context.source, 'live');
    assert.equal(signals.context.percent, s.auto.contextPercent);
    assert.equal(signals.turns.source, 'live');
    assert.equal(signals.turns.value, s.auto.turns);
    assert.equal(signals.topics.source, 'manual');
    assert.equal(signals.topics.value, Number(s.inputs.topics));
    assert.equal(signals.anomalies.source, 'manual');
    assert.equal(signals.anomalies.reviewed, true);

    const r = E.evaluate(signals, 'normal', { now: NOW });
    assert.equal(r.status, 'rated');
    assert.equal(r.schema, E.SCHEMA);
    assert.equal(r.score, s.expect.score, `${s.id} score`);
    assert.equal(r.level.key, s.expect.level);
    assert.equal(r.level.emoji, s.expect.emoji);
    assert.ok(r.confidence.value >= s.expect.minConfidence, `${s.id} confidence ${r.confidence.value}`);
    assert.equal(r.breakdown.context.max + r.breakdown.anomalies.max + r.breakdown.complexity.max, 100);

    // Three scoring modes stay ordered lenient ≤ normal ≤ strict and all stay in range.
    const perMode = Object.fromEntries(E.MODE_KEYS.map((m) => [m, E.evaluate(signals, m, { now: NOW })]));
    assert.ok(perMode.lenient.score <= perMode.normal.score && perMode.normal.score <= perMode.strict.score,
      `${s.id} modes ${perMode.lenient.score}/${perMode.normal.score}/${perMode.strict.score}`);
    for (const m of E.MODE_KEYS) {
      const x = perMode[m];
      assert.ok(Number.isInteger(x.score) && x.score >= 0 && x.score <= 100);
      if (x.level.key === 'good') assert.equal(x.alerts.length, 0);
      else assert.ok(x.alerts.length >= 1 && x.alerts[0].key === `level-${x.level.key}`);
    }
    assert.ok(perMode.strict.score >= s.expect.score);
    assert.ok(perMode.lenient.score <= s.expect.score);

    // Alerts: exact level alert plus every scenario-specific warning.
    const alertKeys = r.alerts.map((a) => a.key);
    for (const k of s.alerts) assert.ok(alertKeys.includes(k), `${s.id} expected alert ${k}, got ${alertKeys.join(',')}`);
    if (s.alerts.length === 0) assert.equal(alertKeys.length, 0, `${s.id} healthy state has no alerts`);
    else assert.equal(alertKeys[0], `level-${s.expect.level}`);
    for (const a of r.alerts) {
      assert.ok(a.zh.length > 4 && a.en.length > 4);
      assert.ok(['info', 'warn', 'high', 'critical'].includes(a.severity));
    }
    if (s.id === 'D' || s.id === 'E') {
      assert.ok(r.breakdown.context.over70 && r.breakdown.context.boost > 0, 'nonlinear boost active');
      assert.match(r.alerts.find((a) => a.key === 'context-boost').zh, /70%/);
    }
    if (s.id === 'E') {
      assert.ok(r.breakdown.anomalies.earned > 26 && r.breakdown.anomalies.earned <= 30, 'anomaly saturation within its 30-point cap');
      assert.match(r.alerts.find((a) => a.key === 'anomaly-repeat').zh, /反复出现/);
      assert.equal(r.alerts.find((a) => a.key === 'context-boost').severity, 'critical');
    }

    // Basis + suggestions are always present and include the level-specific guidance.
    assert.ok(r.basis.length >= 4);
    assert.ok(r.basis.every((b) => typeof b.zh === 'string' && b.zh.length > 0 && typeof b.en === 'string' && b.en.length > 0));
    const sugKeys = r.suggestions.map((x) => x.key);
    for (const k of s.suggestions) assert.ok(sugKeys.includes(k), `${s.id} expected suggestion ${k}, got ${sugKeys.join(',')}`);
    assert.equal(sugKeys[0], `level-${s.expect.level}`);
    assert.match(r.suggestions[0].zh, /状态良好|轻度疲劳|需要注意|高风险|极限状态/);
    for (const x of r.suggestions) assert.ok(x.zh.length > 10 && x.en.length > 10);

    // Handoff memo: all seven parts, lossless user content, automatic snapshot, actionable next step.
    const memoIn = memoFor(s);
    const memo = E.buildHandoff(r, { lang: 'zh', title: `模拟会话 ${s.id} · ${s.name}`, sessionId: `sess-sim-${s.id.toLowerCase()}`, memo: memoIn, now: NOW });
    assert.equal((memo.match(/^## \d\. /gm) || []).length, 7);
    assert.ok(memo.startsWith(`# 交接备忘录 · 模拟会话 ${s.id} · ${s.name}\n`));
    for (const h of ['当前任务及最终目标', '已完成的工作', '尚未完成的事项', '我的个人偏好和硬性要求', '重要数据、链接和文件', '已经踩过的坑及解决方案', '下一步应该执行的操作']) {
      assert.ok(memo.includes(h), `${s.id} memo missing section ${h}`);
    }
    assert.ok(memo.includes(memoIn.goal) && memo.includes(memoIn.done) && memo.includes(memoIn.preferences) && memo.includes(memoIn.artifacts) && memo.includes(memoIn.pitfalls) && memo.includes(memoIn.next), `${s.id} memo must preserve user content verbatim`);
    assert.ok(memo.includes(`sess-sim-${s.id.toLowerCase()}`));
    assert.ok(memo.includes(`${s.expect.score}/100`));
    assert.ok(memo.includes(`${E.fmtNum(s.auto.contextPercent)}%`));
    assert.ok(memo.includes(`对话轮数：${s.auto.turns} · 自动读取`));
    assert.ok(memo.includes(`话题数量：${s.inputs.topics} · 手动补充`));
    assert.ok(memo.includes(r.suggestions[0].zh), 'next section carries the live suggestion');
    assert.ok(memo.includes('自定义风险参考'));
    if (s.id === 'A') {
      assert.ok(memo.includes('## 3. 尚未完成的事项\n（待补充）'), 'empty section becomes an explicit placeholder, never invented');
      assert.ok(!memo.includes('undefined') && !memo.includes('[object Object]'));
    } else assert.ok(memo.includes(memoIn.todo));
    // English variant follows the same structure and includes English advice.
    const memoEn = E.buildHandoff(r, { lang: 'en', title: `Sim ${s.id}`, memo: memoIn, now: NOW });
    assert.equal((memoEn.match(/^## \d\. /gm) || []).length, 7);
    assert.ok(memoEn.includes(r.suggestions[0].en));
    assert.ok(memoEn.includes('Custom risk reference') || memoEn.includes('custom risk reference'));

    // Copy via async Clipboard API captures the complete memo unmixed with UI state.
    const writes = [];
    const clip = await E.copyText(memo, { navigator: { clipboard: { writeText: async (v) => { writes.push(v); } } }, document: null });
    assert.deepEqual(clip, { ok: true, method: 'clipboard' });
    assert.equal(writes.length, 1);
    assert.equal(writes[0], memo);
    const pastedAsNewConversation = writes[0];
    assert.ok(pastedAsNewConversation.startsWith('# 交接备忘录'));
    assert.equal((pastedAsNewConversation.match(/^## \d\. /gm) || []).length, 7);

    // Export document → copy JSON → paste/import → same score & level.
    const doc = E.buildExportDoc(r, { sessionId: `sess-sim-${s.id.toLowerCase()}`, title: `模拟会话 ${s.id}`, createdAt: NOW });
    const json = JSON.stringify(doc, null, 2);
    const parsed = JSON.parse(json);
    assert.equal(parsed.schema, E.SCHEMA);
    assert.equal(parsed.result.score, s.expect.score);
    assert.equal(parsed.result.level, s.expect.level);
    assert.equal(parsed.result.confidence, r.confidence.value);
    assert.equal(parsed.signals.context.source, 'live');
    assert.equal(parsed.signals.topics.source, 'manual');
    const jsonWrite = await E.copyText(json, { navigator: { clipboard: { writeText: async () => {} } }, document: null });
    assert.equal(jsonWrite.ok, true);
    const imp = E.parseImport('这是导出的检测结果：\n```json\n' + json + '\n```');
    assert.equal(imp.ok, true);
    assert.equal(imp.mode, 'normal');
    assert.deepEqual(imp.changed.sort(), ['anomalies', 'context', 'topics', 'turns']);
    const again = E.evaluate(imp.signals, imp.mode, { now: NOW });
    assert.equal(again.score, r.score);
    assert.equal(again.level.key, r.level.key);
    assert.ok(again.confidence.value > 0 && again.confidence.value <= 100);
    // The panel applies imported values as overrides with imported/estimate origins.
    const uiApplied = E.composeSignals({
      auto: { contextPercent: null, usedTokens: null, windowTokens: null, turns: null },
      inputs: { contextPercent: String(imp.signals.context.percent), turns: String(imp.signals.turns.value), topics: String(imp.signals.topics.value) },
      origins: { contextPercent: 'imported', turns: 'imported', topics: imp.signals.topics.source === 'estimate' ? 'estimate' : 'imported' },
      anomalies: Object.fromEntries(imp.signals.anomalies.items.map((a) => [a.type, a.count])),
      anomalySource: imp.signals.anomalies.source === 'estimate' ? 'estimate' : 'imported',
      reviewed: imp.signals.anomalies.reviewed,
      topicList: imp.signals.topics.list || [],
    });
    assert.deepEqual(uiApplied.errors, {});
    const uiResult = E.evaluate(uiApplied.signals, imp.mode, { now: NOW });
    assert.equal(uiResult.score, r.score, 'imported result equals the copied detection');
    assert.equal(uiResult.level.key, r.level.key);
  });
}

test('剪贴板降级路径：Clipboard API 缺失或拒绝时退回 execCommand，并清理临时节点', async () => {
  const content = '# 交接备忘录\n完整内容 $& `x` 🚀\n';
  // Preferred API rejects → fallback runs.
  const log = [];
  let ta = null;
  const fakeDoc = {
    createElement(tag) {
      assert.equal(tag, 'textarea');
      ta = { value: '', style: {}, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, focus() { log.push('focus'); }, select() { log.push('select'); }, setSelectionRange(a, b) { log.push(`range:${a}:${b}`); } };
      return ta;
    },
    body: { appendChild(n) { log.push('append'); assert.equal(n, ta); }, removeChild(n) { log.push('remove'); assert.equal(n, ta); } },
    execCommand(cmd) { log.push('exec:' + cmd); return true; },
  };
  const fallback = await E.copyText(content, { navigator: { clipboard: { writeText: async () => { throw new Error('denied'); } } }, document: fakeDoc });
  assert.deepEqual(fallback, { ok: true, method: 'execCommand' });
  assert.equal(ta.value, content);
  assert.equal(ta.attrs.readonly, '');
  assert.deepEqual(log, ['append', 'focus', 'select', `range:0:${content.length}`, 'exec:copy', 'remove']);
  // No navigator.clipboard at all → fallback directly.
  const noApi = await E.copyText(content, { navigator: {}, document: fakeDoc });
  assert.deepEqual(noApi, { ok: true, method: 'execCommand' });
  assert.equal(ta.value, content);
  // execCommand returns false → explicit failure (UI shows manual-copy hint), node still removed.
  log.length = 0;
  const fail = await E.copyText(content, { navigator: null, document: { ...fakeDoc, execCommand() { log.push('exec:false'); return false; } } });
  assert.equal(fail.ok, false);
  assert.match(fail.error, /execCommand/);
  assert.equal(log.filter((x) => x === 'remove').length, 1);
  // Nothing available at all → failure without throwing.
  const none = await E.copyText(content, { navigator: null, document: null });
  assert.equal(none.ok, false);
  assert.equal(typeof none.error, 'string');
});

test('极限场景下未知数据仍诚实标注，提示补齐数据与交接重点', () => {
  // Only live context is known: topics and anomalies remain unknown, confidence drops, score still rated.
  const result = E.evaluate({ context: { percent: 93.4, usedTokens: 119552, windowTokens: 128000, source: 'live' } }, 'strict');
  assert.equal(result.status, 'rated');
  assert.deepEqual(result.unknown, ['turns', 'topics']);
  assert.equal(result.signals.topics.source, 'unknown');
  assert.equal(result.signals.turns.value, null);
  assert.equal(result.anomaliesUnverified, true);
  assert.ok(result.confidence.value < 100);
  assert.ok(result.alerts.some((a) => a.key === 'context-boost'));
  const keys = result.suggestions.map((x) => x.key);
  for (const k of ['fill-unknowns', 'review-anomalies']) assert.ok(keys.includes(k), `missing ${k}`);
  const memo = E.buildHandoff(result, { lang: 'zh', title: '仅上下文可用', memo: {}, now: NOW });
  assert.match(memo, /对话轮数：未知/);
  assert.match(memo, /话题数量：未知/);
  assert.match(memo, /尚未核验（未知）/);
  assert.ok(memo.includes('（待补充）'));
});
