/*
 * Context Vitals — pure, dependency-free scoring engine.
 *
 * This file is shared by the host plugin (Node) and the browser client bundle.
 * It performs no I/O, keeps no state and never touches the network.
 *
 *   evaluate(signals, mode, options)   → full risk assessment
 *   composeSignals({auto, inputs, …}) → dashboard inputs → normalized signals
 *   buildExportDoc(result, options)    → compact, importable detection document
 *   parseImport(text)                  → validated { mode, signals, changed, … }
 *   buildHandoff(result, options)      → copy-ready Markdown memo
 *   copyText(text, env)                → clipboard helper with execCommand fallback
 */
'use strict';

const SCHEMA = 'dsh-context-vitals/detection@1';

function bi(zh, en) { return { zh, en }; }

const ANOMALY_TYPES = [
  {
    type: 'forgot_requirement', weight: 7,
    zh: '忘记之前明确交代的要求', en: 'Forgot explicit earlier requirements',
    adviceZh: '把原始要求逐条重贴给助手并请它复述确认；同时把硬性要求写进交接文档。',
    adviceEn: 'Re-state the original requirements one by one and ask the assistant to confirm; record hard constraints in the handoff.',
  },
  {
    type: 'repeated_error', weight: 7,
    zh: '重复犯相同的错误', en: 'Repeats the same mistake',
    adviceZh: '把正确做法与失败原因写成明确规则；若仍然重复，停止当前路径并切换新对话。',
    adviceEn: 'Write the correct approach and failure cause down as an explicit rule; if it still repeats, stop and switch to a new conversation.',
  },
  {
    type: 'contradiction', weight: 6,
    zh: '前后回答自相矛盾', en: 'Contradicts earlier answers',
    adviceZh: '要求列出相互冲突的两个结论并逐项核对依据，只保留有证据支持的一条。',
    adviceEn: 'Ask for both conflicting conclusions side by side, verify each against evidence, and keep only the supported one.',
  },
  {
    type: 'unresponsive_to_correction', weight: 8,
    zh: '被纠正后仍未改进', en: 'No improvement after correction',
    adviceZh: '停止追问，整理纠正内容与已尝试方案并开启新对话，把交接文档放在最前面。',
    adviceEn: 'Stop re-prompting. Summarize the corrections and attempts, start a new conversation, and lead with the handoff memo.',
  },
  {
    type: 'off_task', weight: 6,
    zh: '偏离当前任务', en: 'Drifts away from the task',
    adviceZh: '重贴当前任务目标与边界，请助手先复述目标再继续；把跑题内容移出主线。',
    adviceEn: 'Re-state the goal and boundaries, ask the assistant to restate them, and move off-topic material out of the main thread.',
  },
  {
    type: 'perfunctory', weight: 5,
    zh: '回答明显敷衍或遗漏要求', en: 'Perfunctory or incomplete answers',
    adviceZh: '要求逐条对照需求清单补齐遗漏，并给出可验证的交付物；不要接受笼统答复。',
    adviceEn: 'Ask for a requirement-by-requirement checklist with verifiable deliverables instead of vague answers.',
  },
];
const ANOMALY_BY_TYPE = Object.fromEntries(ANOMALY_TYPES.map((a) => [a.type, a]));

const LEVELS = [
  {
    key: 'good', min: 0, max: 24, emoji: '🟢',
    zh: '状态良好', en: 'Good', shortZh: '良好', shortEn: 'Good',
    adviceZh: '正常使用，继续当前任务。',
    adviceEn: 'Normal use — continue with the current task.',
    alertZh: '', alertEn: '', severity: 'none',
  },
  {
    key: 'mild', min: 25, max: 44, emoji: '🟡',
    zh: '轻度疲劳', en: 'Mild fatigue', shortZh: '轻度', shortEn: 'Mild',
    adviceZh: '重新确认关键要求。',
    adviceEn: 'Re-confirm the key requirements.',
    alertZh: '轻度疲劳：先重新确认关键要求，再继续推进。',
    alertEn: 'Mild fatigue: re-confirm the key requirements before continuing.',
    severity: 'info',
  },
  {
    key: 'attention', min: 45, max: 64, emoji: '🟠',
    zh: '需要注意', en: 'Needs attention', shortZh: '注意', shortEn: 'Attention',
    adviceZh: '整理重要信息，准备交接。',
    adviceEn: 'Organize the important information and prepare a handoff.',
    alertZh: '需要注意：整理重要信息，准备交接。',
    alertEn: 'Needs attention: organize important information and prepare a handoff.',
    severity: 'warn',
  },
  {
    key: 'high', min: 65, max: 84, emoji: '🔴',
    zh: '高风险', en: 'High risk', shortZh: '高风险', shortEn: 'High',
    adviceZh: '建议拆分任务或开启新对话。',
    adviceEn: 'Split the task or start a new conversation.',
    alertZh: '高风险：建议拆分任务或开启新对话。',
    alertEn: 'High risk: split the task or start a new conversation.',
    severity: 'high',
  },
  {
    key: 'critical', min: 85, max: 100, emoji: '⚫',
    zh: '极限状态', en: 'Critical', shortZh: '极限', shortEn: 'Critical',
    adviceZh: '优先生成交接文档，切换新对话。',
    adviceEn: 'Generate the handoff first, then switch to a new conversation.',
    alertZh: '极限状态：优先生成交接文档并切换新对话。',
    alertEn: 'Critical: generate the handoff memo first, then switch to a new conversation.',
    severity: 'critical',
  },
];
const UNKNOWN_LEVEL = {
  key: 'unknown', min: null, max: null, emoji: '⚪',
  zh: '数据不足', en: 'Insufficient data', shortZh: '数据不足', shortEn: 'No data',
  adviceZh: '先读取或手动补充至少一项数据，再开始评估。',
  adviceEn: 'Read or add at least one piece of data before evaluating.',
  alertZh: '', alertEn: '', severity: 'none',
};
const LEVEL_BY_KEY = Object.fromEntries(LEVELS.map((l) => [l.key, l]));

const MODES = {
  lenient: {
    key: 'lenient', zh: '宽松', en: 'Lenient',
    descZh: '更包容轻微信号，适合长线探索与开放式讨论。',
    descEn: 'More forgiving of mild signals; suited to long exploration and open discussion.',
    contextFactor: 0.86, turnsTau: 45, topicsMax: 10, anomalyK: 22,
  },
  normal: {
    key: 'normal', zh: '普通', en: 'Normal',
    descZh: '默认平衡模式：上下文超过 70% 后逐步提高风险权重。',
    descEn: 'Balanced default: risk weight grows after context usage passes 70%.',
    contextFactor: 1, turnsTau: 35, topicsMax: 7, anomalyK: 18,
  },
  strict: {
    key: 'strict', zh: '严格', en: 'Strict',
    descZh: '更早、更重地预警：放大上下文与异常信号，缩短轮数/话题容忍度。',
    descEn: 'Earlier, stronger warnings: amplifies context and anomaly signals and shortens turn/topic tolerance.',
    contextFactor: 1.12, turnsTau: 25, topicsMax: 5, anomalyK: 14,
  },
};
const MODE_KEYS = Object.keys(MODES);

const SOURCE_FACTORS = { live: 1, imported: 0.95, manual: 0.85, estimate: 0.8 };
const VALID_SOURCES = ['live', 'manual', 'imported', 'estimate'];

function clamp(n, lo, hi) { return Math.min(hi, Math.max(lo, n)); }
function round1(n) { return Math.round(n * 10) / 10; }
function round2(n) { return Math.round(n * 100) / 100; }
function finiteOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}
function roundTo(n, digits) {
  const m = Math.pow(10, digits);
  return Math.round(n * m) / m;
}
function fmtNum(n, maxDigits = 1) {
  if (n === null || n === undefined || !Number.isFinite(Number(n))) return '—';
  return String(Number(Number(n).toFixed(maxDigits)));
}
function pick(obj, lang) { return obj ? (lang === 'en' ? obj.en : obj.zh) : ''; }
function makeText(zh, en) { return { zh, en }; }

function levelForScore(score) {
  for (const level of LEVELS) if (score >= level.min && score <= level.max) return level;
  return score < 0 ? LEVELS[0] : LEVELS[LEVELS.length - 1];
}
function confidenceLabel(value) {
  if (value >= 80) return { key: 'high', zh: '高', en: 'High' };
  if (value >= 50) return { key: 'medium', zh: '中', en: 'Medium' };
  return { key: 'low', zh: '低', en: 'Low' };
}

function normalizeSignals(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const ctxRaw = src.context && typeof src.context === 'object' ? src.context : {};
  let usedTokens = finiteOrNull(ctxRaw.usedTokens);
  let windowTokens = finiteOrNull(ctxRaw.windowTokens);
  if (usedTokens !== null) usedTokens = Math.max(0, usedTokens);
  if (windowTokens !== null) windowTokens = windowTokens > 0 ? windowTokens : null;
  let percent = finiteOrNull(ctxRaw.percent);
  if (percent === null && usedTokens !== null && windowTokens !== null) {
    percent = round1((usedTokens / windowTokens) * 100);
  }
  if (percent !== null) percent = clamp(round1(percent), 0, 100);
  let contextSource = VALID_SOURCES.includes(ctxRaw.source) ? ctxRaw.source : (percent !== null ? 'manual' : 'unknown');
  if (percent === null) { contextSource = 'unknown'; usedTokens = null; windowTokens = null; }
  const context = { percent, usedTokens, windowTokens, source: contextSource };

  const turnsRaw = src.turns && typeof src.turns === 'object' ? src.turns : { value: src.turns };
  let turnsVal = finiteOrNull(turnsRaw.value);
  if (turnsVal !== null) turnsVal = clamp(Math.round(turnsVal), 0, 100000);
  const turnsSource = turnsVal !== null ? (VALID_SOURCES.includes(turnsRaw.source) ? turnsRaw.source : 'manual') : 'unknown';
  const turns = { value: turnsVal, source: turnsSource };

  const topicsRaw = src.topics && typeof src.topics === 'object' ? src.topics : { value: src.topics };
  let topicsVal = finiteOrNull(topicsRaw.value);
  if (topicsVal !== null) {
    topicsVal = Math.round(topicsVal);
    if (topicsVal < 1) topicsVal = null;
    if (topicsVal !== null) topicsVal = Math.min(topicsVal, 100);
  }
  let topicList = Array.isArray(topicsRaw.list) ? topicsRaw.list : [];
  topicList = topicList.map((x) => String(x).trim()).filter(Boolean).slice(0, 20).map((x) => x.slice(0, 80));
  if (topicsVal === null && topicList.length > 0) topicsVal = Math.min(topicList.length, 100);
  const topicsSource = topicsVal !== null ? (VALID_SOURCES.includes(topicsRaw.source) ? topicsRaw.source : 'manual') : 'unknown';
  const topics = { value: topicsVal, list: topicList, source: topicsSource };

  const anomRaw = src.anomalies && typeof src.anomalies === 'object' && !Array.isArray(src.anomalies) ? src.anomalies : {};
  const itemsRaw = Array.isArray(anomRaw.items) ? anomRaw.items : (Array.isArray(src.anomalies) ? src.anomalies : []);
  const merged = new Map();
  for (const item of itemsRaw) {
    if (!item || typeof item !== 'object') continue;
    const type = String(item.type || '');
    if (!ANOMALY_BY_TYPE[type]) continue;
    let count = finiteOrNull(item.count);
    if (count === null) count = 1;
    count = clamp(Math.round(count), 1, 99);
    const prev = merged.get(type) || 0;
    merged.set(type, Math.min(99, prev + count));
  }
  const items = ANOMALY_TYPES.filter((a) => merged.has(a.type)).map((a) => {
    const rawItem = itemsRaw.find((x) => x && x.type === a.type);
    const note = rawItem && typeof rawItem.note === 'string' ? rawItem.note.trim().slice(0, 200) : '';
    return { type: a.type, count: merged.get(a.type), ...(note ? { note } : {}) };
  });
  const reviewedRaw = typeof anomRaw.reviewed === 'boolean' ? anomRaw.reviewed : (typeof src.anomaliesReviewed === 'boolean' ? src.anomaliesReviewed : false);
  const reviewed = items.length > 0 ? true : reviewedRaw;
  let anomaliesSource = 'none';
  if (items.length > 0 || reviewed) {
    anomaliesSource = ['manual', 'imported', 'estimate'].includes(anomRaw.source) ? anomRaw.source : 'manual';
  }
  const anomalies = { items, reviewed, source: anomaliesSource };

  return { context, turns, topics, anomalies };
}

/**
 * Dashboard inputs → normalized signals.
 * auto: { contextPercent, usedTokens, windowTokens, turns }   (live, read from DSH projections)
 * inputs: { contextPercent, turns, topics }                   (raw strings from the form)
 * origins: { contextPercent, turns, topics }                 ('manual' | 'imported' | 'estimate')
 * anomalies: { [type]: count }, anomalySource: 'manual' | 'estimate', reviewed: boolean
 */
function composeSignals(opts = {}) {
  const auto = opts.auto || {};
  const inputs = opts.inputs || {};
  const origins = opts.origins || {};
  const errors = {};

  // ① context
  let ctxPercent = null; let ctxUsed = null; let ctxWindow = null; let ctxSource = 'unknown';
  const autoCtx = finiteOrNull(auto.contextPercent);
  if (autoCtx !== null) {
    ctxPercent = clamp(round1(autoCtx), 0, 100);
    ctxUsed = finiteOrNull(auto.usedTokens);
    ctxWindow = finiteOrNull(auto.windowTokens);
    ctxSource = 'live';
  }
  const rawCtx = String(inputs.contextPercent ?? '').trim();
  if (rawCtx !== '') {
    const v = Number(rawCtx);
    if (Number.isFinite(v) && v >= 0 && v <= 100) {
      ctxPercent = round1(v); ctxUsed = null; ctxWindow = null;
      ctxSource = origins.contextPercent === 'estimate' ? 'estimate' : (origins.contextPercent === 'imported' ? 'imported' : 'manual');
    } else {
      errors.contextPercent = 'range';
    }
  }

  // ② turns
  let turnsVal = null; let turnsSource = 'unknown';
  const autoTurns = finiteOrNull(auto.turns);
  if (autoTurns !== null) { turnsVal = clamp(Math.round(autoTurns), 0, 100000); turnsSource = 'live'; }
  const rawTurns = String(inputs.turns ?? '').trim();
  if (rawTurns !== '') {
    const v = Number(rawTurns);
    if (Number.isFinite(v) && Number.isInteger(v) && v >= 0 && v <= 100000) {
      turnsVal = v;
      turnsSource = origins.turns === 'estimate' ? 'estimate' : (origins.turns === 'imported' ? 'imported' : 'manual');
    } else {
      errors.turns = 'range';
    }
  }

  // ③ topics
  let topicsVal = null; let topicsSource = 'unknown';
  const rawTopics = String(inputs.topics ?? '').trim();
  if (rawTopics !== '') {
    const v = Number(rawTopics);
    if (Number.isFinite(v) && Number.isInteger(v) && v >= 1 && v <= 99) {
      topicsVal = v;
      topicsSource = origins.topics === 'estimate' ? 'estimate' : (origins.topics === 'imported' ? 'imported' : 'manual');
    } else {
      errors.topics = 'range';
    }
  }

  // ④ anomalies
  const counts = opts.anomalies || {};
  const items = [];
  for (const a of ANOMALY_TYPES) {
    const n = finiteOrNull(counts[a.type]);
    if (n !== null && n >= 1) items.push({ type: a.type, count: clamp(Math.round(n), 1, 99) });
  }
  const reviewed = items.length > 0 ? true : Boolean(opts.reviewed);
  const anomaliesSource = (items.length > 0 || reviewed)
    ? (opts.anomalySource === 'estimate' ? 'estimate' : (opts.anomalySource === 'imported' ? 'imported' : 'manual'))
    : 'none';

  return {
    signals: {
      context: { percent: ctxPercent, usedTokens: ctxUsed, windowTokens: ctxWindow, source: ctxSource },
      turns: { value: turnsVal, source: turnsSource },
      topics: { value: topicsVal, list: Array.isArray(opts.topicList) ? opts.topicList.slice(0, 20) : [], source: topicsSource },
      anomalies: { items, reviewed, source: anomaliesSource },
    },
    errors,
  };
}

function sourceNote(source, lang) {
  const zh = lang !== 'en';
  switch (source) {
    case 'live': return zh ? '自动读取' : 'auto-read';
    case 'manual': return zh ? '手动补充' : 'manual';
    case 'estimate': return zh ? 'AI 判断' : 'AI estimate';
    case 'imported': return zh ? '导入结果' : 'imported';
    default: return zh ? '未知' : 'unknown';
  }
}

function evaluate(rawSignals, modeKey = 'normal', options = {}) {
  const mode = MODES[modeKey] ? modeKey : 'normal';
  const M = MODES[mode];
  const signals = normalizeSignals(rawSignals);
  const createdAt = options.now || new Date().toISOString();
  const ctx = signals.context;
  const turnsVal = signals.turns.value;
  const topicsVal = signals.topics.value;

  // ① Context pressure — 50 points. Linear-power curve up to 70%; after 70% the
  // remaining 30% of the range is traversed with a concave (front-loaded) boost,
  // so each extra percent of occupancy adds more risk than it did below 70%.
  const base70 = 50 * Math.pow(0.7, 1.15);
  let ctxCurve = 0; let ctxBoostCurve = 0; let ctxEarned = 0; let ctxBoost = 0; let over70 = false;
  if (ctx.percent !== null) {
    const frac = clamp(ctx.percent / 100, 0, 1);
    over70 = frac > 0.7;
    if (frac <= 0.7) ctxCurve = 50 * Math.pow(frac, 1.15);
    else {
      const t = clamp((frac - 0.7) / 0.3, 0, 1);
      ctxCurve = base70 + (50 - base70) * (1 - Math.pow(1 - t, 2));
    }
    ctxBoostCurve = Math.max(0, ctxCurve - Math.min(ctxCurve, base70));
    ctxEarned = Math.min(50, ctxCurve * M.contextFactor);
    const unboosted = frac <= 0.7 ? ctxCurve : base70;
    ctxBoost = Math.max(0, ctxEarned - Math.min(50, unboosted * M.contextFactor));
  }
  ctxEarned = round2(ctxEarned); ctxBoost = round2(ctxBoost); ctxBoostCurve = round2(ctxBoostCurve);

  // ② Anomalies — 30 points, saturating. First occurrence of a type costs its
  // full weight; repeats of the same type add 35% each (up to 99).
  const anomItems = signals.anomalies.items.map((a) => {
    const cat = ANOMALY_BY_TYPE[a.type];
    return { ...a, weight: cat.weight, rawContribution: cat.weight * (1 + 0.35 * (a.count - 1)) };
  });
  const rawAnomalyWeight = anomItems.reduce((sum, a) => sum + a.rawContribution, 0);
  const anomEarned = round2(rawAnomalyWeight > 0 ? 30 * (1 - Math.exp(-rawAnomalyWeight / M.anomalyK)) : 0);
  const anomalyCount = anomItems.reduce((sum, a) => sum + a.count, 0);

  // ③ Length + topic complexity — 20 points (10 turns + 10 topics).
  const turnPts = turnsVal !== null ? 10 * (1 - Math.exp(-turnsVal / M.turnsTau)) : 0;
  const topicPts = topicsVal !== null
    ? 10 * Math.pow(clamp((topicsVal - 1) / (M.topicsMax - 1), 0, 1), 0.8)
    : 0;
  const turnPtsR = round2(turnPts); const topicPtsR = round2(topicPts);
  const complexityEarned = round2(Math.min(20, turnPts + topicPts));

  const rawTotal = ctxEarned + anomEarned + complexityEarned;
  const score = clamp(Math.round(rawTotal), 0, 100);
  const measurable = ctx.percent !== null || turnsVal !== null || topicsVal !== null || anomItems.length > 0;
  const status = measurable ? 'rated' : 'insufficient';
  const level = status === 'rated' ? levelForScore(score) : UNKNOWN_LEVEL;

  // Confidence — weighted data sufficiency, not model confidence in its own answer.
  const factorOf = (source) => SOURCE_FACTORS[source] ?? 0;
  const anomalyFactor = (() => {
    if (!measurable) return 0;
    if (anomItems.length > 0) return signals.anomalies.source === 'manual' ? 1 : (signals.anomalies.source === 'imported' ? 0.95 : 0.85);
    if (signals.anomalies.reviewed) return signals.anomalies.source === 'manual' ? 1 : (signals.anomalies.source === 'imported' ? 0.95 : 0.85);
    return 0.6; // unreviewed "none observed" assumption
  })();
  const confParts = [
    { key: 'context', weight: 50, factor: ctx.percent !== null ? factorOf(ctx.source) : 0, source: ctx.source },
    { key: 'anomalies', weight: 30, factor: anomalyFactor, source: signals.anomalies.source },
    { key: 'turns', weight: 10, factor: turnsVal !== null ? factorOf(signals.turns.source) : 0, source: signals.turns.source },
    { key: 'topics', weight: 10, factor: topicsVal !== null ? factorOf(signals.topics.source) : 0, source: signals.topics.source },
  ];
  const confidenceValue = measurable ? Math.round(confParts.reduce((sum, p) => sum + p.weight * p.factor, 0)) : 0;
  const anomaliesUnverified = anomItems.length === 0 && !signals.anomalies.reviewed;
  let confLabel = confidenceLabel(confidenceValue);
  // A large numeric share can still rest on an unchecked anomaly assumption;
  // never call the overall confidence "high" until that dimension is verified.
  const confidenceCapped = status === 'rated' && anomaliesUnverified && confLabel.key === 'high';
  if (confidenceCapped) confLabel = confidenceLabel(50);
  const confidence = { value: confidenceValue, label: confLabel, cappedByUnverified: confidenceCapped, parts: confParts };

  const unknown = [];
  if (ctx.percent === null) unknown.push('context');
  if (turnsVal === null) unknown.push('turns');
  if (topicsVal === null) unknown.push('topics');
  const basis = buildBasis({ signals, mode, ctx, turnsVal, topicsVal, over70, ctxEarned, ctxBoost, anomItems, rawAnomalyWeight, anomalyCount, anomEarned, turnPtsR, topicPts: topicPtsR, complexityEarned, status, level, confidenceValue, anomaliesUnverified });
  const alerts = buildAlerts({ status, level, ctx, over70, anomItems });
  const suggestions = buildSuggestions({ signals, mode, status, level, ctx, over70, turnsVal, turnPts, topicsVal, topicPts, anomItems, confidenceValue, confidenceKey: confLabel.key, unknowns: unknown, anomaliesUnverified, topicsMax: M.topicsMax, turnsTau: M.turnsTau });

  const result = {
    schema: SCHEMA,
    createdAt,
    mode,
    modeLabel: bi(M.zh, M.en),
    modeDescription: bi(M.descZh, M.descEn),
    status,
    score: status === 'rated' ? score : null,
    rawTotal: round2(rawTotal),
    level: status === 'rated' ? level : UNKNOWN_LEVEL,
    signals,
    confidence,
    unknown,
    anomaliesUnverified,
    breakdown: {
      context: {
        earned: ctxEarned, max: 50, curvePoints: round2(ctxCurve), boost: ctxBoost, boostCurve: ctxBoostCurve,
        percent: ctx.percent, usedTokens: ctx.usedTokens, windowTokens: ctx.windowTokens, source: ctx.source,
        over70, factor: M.contextFactor,
      },
      anomalies: {
        earned: anomEarned, max: 30, rawWeight: round2(rawAnomalyWeight), activeTypes: anomItems.length,
        totalCount: anomalyCount, items: anomItems, reviewed: signals.anomalies.reviewed, source: signals.anomalies.source,
      },
      complexity: {
        earned: complexityEarned, max: 20,
        turns: { value: turnsVal, points: turnPtsR, max: 10, source: signals.turns.source },
        topics: { value: topicsVal, list: signals.topics.list, points: topicPtsR, max: 10, source: signals.topics.source },
      },
    },
    sources: { context: ctx.source, turns: signals.turns.source, topics: signals.topics.source, anomalies: signals.anomalies.source },
    alerts,
    basis,
    suggestions,
  };
  return result;
}

function buildBasis(d) {
  const { signals, ctx, turnsVal, topicsVal, over70, ctxEarned, ctxBoost, anomItems, anomalyCount, anomEarned, turnPtsR, topicPts, complexityEarned, status, confidenceValue, anomaliesUnverified } = d;
  const out = [];
  if (ctx.percent !== null) {
    const zh = `上下文占用 ${fmtNum(ctx.percent)}%` + (ctx.usedTokens != null && ctx.windowTokens != null ? `（${fmtNum(ctx.usedTokens, 0)} / ${fmtNum(ctx.windowTokens, 0)} tokens）` : '')
      + ` → ${fmtNum(ctxEarned)}/50 分` + (ctxBoost > 0 ? `，其中超过 70% 后的非线性加权 +${fmtNum(ctxBoost)} 分` : '')
      + (ctx.source !== 'live' ? `（${sourceNote(ctx.source, 'zh')}）` : '');
    const en = `Context usage ${fmtNum(ctx.percent)}%` + (ctx.usedTokens != null && ctx.windowTokens != null ? ` (${fmtNum(ctx.usedTokens, 0)} / ${fmtNum(ctx.windowTokens, 0)} tokens)` : '')
      + ` → ${fmtNum(ctxEarned)}/50 points` + (ctxBoost > 0 ? `, including +${fmtNum(ctxBoost)} from the non-linear boost above 70%` : '')
      + (ctx.source !== 'live' ? ` (${sourceNote(ctx.source, 'en')})` : '');
    out.push({ key: 'context', zh, en, earned: ctxEarned, max: 50 });
  } else {
    out.push({
      key: 'context', earned: 0, max: 50,
      zh: '上下文占用：未知（不计分，不虚构；可手动补充）',
      en: 'Context usage: unknown (not scored, never guessed; can be added manually)',
    });
  }
  if (anomItems.length > 0) {
    const namesZh = anomItems.map((a) => `${ANOMALY_BY_TYPE[a.type].zh}×${a.count}`).join('、');
    const namesEn = anomItems.map((a) => `${ANOMALY_BY_TYPE[a.type].en}×${a.count}`).join('; ');
    out.push({
      key: 'anomalies', earned: anomEarned, max: 30,
      zh: `异常表现：${anomItems.length} 类、累计 ${anomalyCount} 次（${namesZh}）→ ${fmtNum(anomEarned)}/30 分（${sourceNote(signals.anomalies.source, 'zh')}）`,
      en: `Anomalies: ${anomItems.length} type(s), ${anomalyCount} occurrence(s) (${namesEn}) → ${fmtNum(anomEarned)}/30 points (${sourceNote(signals.anomalies.source, 'en')})`,
    });
  } else if (signals.anomalies.reviewed) {
    out.push({
      key: 'anomalies', earned: 0, max: 30,
      zh: `异常表现：已核对，暂未发现 → 0/30 分（${sourceNote(signals.anomalies.source, 'zh')}）`,
      en: `Anomalies: reviewed, none observed → 0/30 points (${sourceNote(signals.anomalies.source, 'en')})`,
    });
  } else {
    out.push({
      key: 'anomalies', earned: 0, max: 30,
      zh: `异常表现：尚未核验，按“暂未观察到”计 0/30 分，置信度已相应下调${status === 'insufficient' ? '（当前无任何已知数据）' : ''}`,
      en: `Anomalies: not reviewed yet; scored as "none observed" (0/30) with reduced confidence${status === 'insufficient' ? ' (no known data at all)' : ''}`,
    });
  }
  const turnsTxtZh = turnsVal !== null ? `${turnsVal} 轮（${sourceNote(signals.turns.source, 'zh')}）` : '轮数未知';
  const turnsTxtEn = turnsVal !== null ? `${turnsVal} turns (${sourceNote(signals.turns.source, 'en')})` : 'turns unknown';
  const topicsTxtZh = topicsVal !== null ? `${topicsVal} 个话题（${sourceNote(signals.topics.source, 'zh')}）` : '话题数未知';
  const topicsTxtEn = topicsVal !== null ? `${topicsVal} topic(s) (${sourceNote(signals.topics.source, 'en')})` : 'topics unknown';
  out.push({
    key: 'complexity', earned: complexityEarned, max: 20,
    zh: `对话长度与复杂度：${turnsTxtZh}、${topicsTxtZh} → ${fmtNum(turnPtsR)}/10 轮数分 + ${fmtNum(topicPts)}/10 话题分 = ${fmtNum(complexityEarned)}/20 分`,
    en: `Length & complexity: ${turnsTxtEn}, ${topicsTxtEn} → ${fmtNum(turnPtsR)}/10 turn points + ${fmtNum(topicPts)}/10 topic points = ${fmtNum(complexityEarned)}/20 points`,
  });
  out.push({
    key: 'confidence', earned: confidenceValue, max: 100,
    zh: `评估置信度 ${confidenceValue}%（按数据来源加权：自动读取 100%、导入 95%、手动 85%、AI 判断 80%；未核验的“暂无异常”仅按 60% 计；未知项 0%）`,
    en: `Assessment confidence ${confidenceValue}% (weighted by source: auto-read 100%, imported 95%, manual 85%, AI estimate 80%; an unreviewed "no anomalies" assumption counts only 60%; unknown items 0%)`,
  });
  return out;
}

function buildAlerts({ status, level, ctx, over70, anomItems }) {
  const alerts = [];
  if (status === 'rated' && level.severity !== 'none') {
    alerts.push({ key: `level-${level.key}`, severity: level.severity, zh: level.alertZh, en: level.alertEn, level: level.key });
  }
  if (ctx.percent !== null && over70) {
    alerts.push({
      key: 'context-boost', severity: ctx.percent >= 90 ? 'critical' : 'warn',
      zh: `上下文占用 ${fmtNum(ctx.percent)}% 已超过 70%，非线性风险权重已提高。`,
      en: `Context usage ${fmtNum(ctx.percent)}% is above 70%; the non-linear risk weight is now active.`,
    });
  }
  const repeated = anomItems.filter((a) => a.count >= 2);
  if (repeated.length > 0) {
    alerts.push({
      key: 'anomaly-repeat', severity: 'warn',
      zh: `有 ${repeated.length} 类异常反复出现（${repeated.map((a) => `${ANOMALY_BY_TYPE[a.type].zh}×${a.count}`).join('、')}），说明问题没有被修正。`,
      en: `${repeated.length} anomaly type(s) keep repeating (${repeated.map((a) => `${ANOMALY_BY_TYPE[a.type].en}×${a.count}`).join('; ')}); the issue is not being corrected.`,
    });
  }
  return alerts;
}

function buildSuggestions(d) {
  const { signals, status, level, ctx, over70, turnsVal, turnPts, topicsVal, topicPts, anomItems, confidenceValue, confidenceKey, unknowns, anomaliesUnverified, topicsMax, turnsTau } = d;
  const out = [];
  const add = (key, zh, en) => { if (!out.some((x) => x.key === key)) out.push({ key, zh, en }); };
  const levelKey = status === 'rated' ? level.key : 'insufficient';
  if (levelKey === 'insufficient') {
    add('add-data',
      '先补充数据：在对话里说「状态检测」「测一下」或「你降智了吗」，也可以直接在「数据与手动补充」中填写上下文占用、轮数、话题数或勾选异常表现。',
      'Add data first: say “状态检测”, “测一下” or “你降智了吗” in the conversation, or fill in context usage, turns, topics or anomalies in “Data & manual input”.');
  } else if (levelKey === 'good') {
    add('level-good',
      '状态良好：保持当前节奏继续任务；每当上下文明显增长、话题变多或出现异常时再复测一次。',
      'Good state: keep going at the current pace, and re-check whenever context grows noticeably, topics multiply or anomalies appear.');
  } else if (levelKey === 'mild') {
    add('level-mild',
      '轻度疲劳：先暂停并重新确认关键要求——让助手复述目标、硬性约束和验收标准，确认一致后再继续。',
      'Mild fatigue: pause and re-confirm the key requirements — ask the assistant to restate the goal, hard constraints and acceptance criteria before continuing.');
  } else if (levelKey === 'attention') {
    add('level-attention',
      '需要注意：现在整理重要信息并准备交接——把已完成/未完成事项、关键文件与下一步写进下方交接备忘录。',
      'Needs attention: organize the important information now — fill in completed/open items, key files and next steps in the handoff memo below.');
  } else if (levelKey === 'high') {
    add('level-high',
      '高风险：建议拆分任务或开启新对话——先复制交接备忘录，再在新对话中从「下一步」开始推进，不要继续叠加新任务。',
      'High risk: split the task or start a new conversation — copy the handoff memo and resume from “Next steps” in a fresh conversation; do not pile on new work here.');
  } else {
    add('level-critical',
      '极限状态：优先生成并复制交接备忘录，随后立即切换新对话；只携带关键文件、硬性要求、踩过的坑与下一步，避免在旧对话里继续消耗。',
      'Critical: generate and copy the handoff memo first, then switch to a new conversation immediately; carry only key files, hard requirements, pitfalls and next steps.');
  }
  if (status === 'rated' && unknowns.length > 0) {
    add('fill-unknowns',
      `仍有未知项（${unknowns.length} 项）：在「数据与手动补充」中手动填写，或先在对话里运行快捷指令，让检测结果自动填入，以提高置信度。`,
      `${unknowns.length} item(s) are still unknown: add them in “Data & manual input”, or run the in-chat quick command so the detection result fills them in and confidence improves.`);
  }
  if (status === 'rated' && anomaliesUnverified) {
    add('review-anomalies',
      '异常表现尚未核验：勾选出现过的异常，或确认「已核对，暂未发现」，避免高估当前状态。',
      'Anomalies have not been reviewed: tick what occurred, or confirm “Reviewed — none observed”, so the state is not overestimated.');
  }
  if (ctx.percent !== null && ctx.percent > 70) {
    if (ctx.percent >= 90) {
      add('context-90',
        `上下文占用已达 ${fmtNum(ctx.percent)}%，非常接近上限：立即完成交接并开启新对话，把稳定结论沉淀到文件，避免关键要求被挤出上下文。`,
        `Context usage is ${fmtNum(ctx.percent)}%, very close to the limit: finish the handoff and open a new conversation now; persist settled conclusions to files so key requirements are not pushed out.`);
    } else {
      add('context-70',
        `上下文占用 ${fmtNum(ctx.percent)}% 已超过 70%：停止向本对话塞入无关资料，把稳定结论写入文件或交接文档，并考虑为后续工作开新对话。`,
        `Context usage ${fmtNum(ctx.percent)}% is past 70%: stop feeding unrelated material into this conversation, persist settled conclusions to files or the handoff, and consider a new conversation for what comes next.`);
    }
  } else if (ctx.percent !== null && ctx.percent >= 55) {
    add('context-55',
      `上下文已占用 ${fmtNum(ctx.percent)}%：检查是否有可移出主线的资料，把已确认的结论和决策及时记录下来。`,
      `Context is ${fmtNum(ctx.percent)}% full: check for material that can leave the main thread and record confirmed conclusions and decisions.`);
  }
  const topAnomalies = [...anomItems].sort((a, b) => b.rawContribution - a.rawContribution).slice(0, 3);
  for (const a of topAnomalies) {
    const cat = ANOMALY_BY_TYPE[a.type];
    if (a.count >= 2) {
      add(`anomaly-${a.type}`,
        `「${cat.zh}」已重复 ${a.count} 次：${cat.adviceZh}`,
        `“${cat.en}” has happened ${a.count} times: ${cat.adviceEn}`);
    } else {
      add(`anomaly-${a.type}`, `「${cat.zh}」：${cat.adviceZh}`, `“${cat.en}”: ${cat.adviceEn}`);
    }
  }
  if (turnsVal !== null && turnsVal >= turnsTau * 1.2) {
    add('turns-high',
      `对话已进行 ${turnsVal} 轮：做一次阶段性总结，写清已确认的事实、决策和产出，避免重复讨论与来回确认。`,
      `The conversation has reached ${turnsVal} turns: checkpoint the confirmed facts, decisions and outputs to avoid re-discussing and re-confirming.`);
  }
  if (topicsVal !== null && topicsVal >= Math.max(3, topicsMax - 2)) {
    add('topics-many',
      `当前混杂 ${topicsVal} 个话题：为不同话题分别开新对话，当前对话只保留一条主线，减少相互干扰。`,
      `${topicsVal} topics are mixed in one conversation: give each topic its own conversation and keep a single main thread here.`);
  }
  if (status === 'rated' && confidenceKey === 'low' && unknowns.length === 0) {
    add('low-confidence',
      `当前置信度偏低（${confidenceValue}%）：这份评估仅供参考，请先补齐并核对数据后再做决定。`,
      `Confidence is low (${confidenceValue}%): treat this assessment as indicative only and complete/review the data before deciding.`);
  }
  return out;
}

function buildExportDoc(result, options = {}) {
  return {
    schema: SCHEMA,
    createdAt: options.createdAt || result.createdAt || new Date().toISOString(),
    mode: result.mode,
    ...(options.sessionId || options.title ? { sessionId: options.sessionId || undefined, title: options.title || undefined } : {}),
    signals: normalizeSignals(result.signals),
    result: {
      score: result.status === 'rated' ? result.score : null,
      status: result.status,
      level: result.level.key,
      confidence: result.confidence.value,
    },
  };
}

function extractJsonObjects(text) {
  const found = [];
  const seen = new Set();
  const tryPush = (s) => {
    const key = s.trim();
    if (!key || seen.has(key)) return;
    try {
      const parsed = JSON.parse(key);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) { seen.add(key); found.push(parsed); }
    } catch { /* not JSON */ }
  };
  const fence = /```[a-zA-Z0-9_-]*\s*\n?([\s\S]*?)```/g;
  let m;
  while ((m = fence.exec(text)) !== null) tryPush(m[1]);
  tryPush(text.trim());
  const first = text.indexOf('{'); const last = text.lastIndexOf('}');
  if (first >= 0 && last > first) tryPush(text.slice(first, last + 1));
  return found;
}

function parseImport(text) {
  if (typeof text !== 'string' || text.trim() === '') return { ok: false, error: 'EMPTY' };
  const candidates = extractJsonObjects(text);
  if (candidates.length === 0) return { ok: false, error: 'NOT_JSON' };
  const doc = candidates.find((c) => c.schema === SCHEMA);
  if (!doc) {
    const otherSchema = candidates.find((c) => typeof c.schema === 'string');
    return { ok: false, error: 'SCHEMA', found: otherSchema ? otherSchema.schema : null };
  }
  const warnings = [];
  const s = doc.signals && typeof doc.signals === 'object' && !Array.isArray(doc.signals) ? doc.signals : {};
  const changed = [];

  let mode = null;
  if (doc.mode !== undefined) {
    if (MODES[doc.mode]) mode = doc.mode;
    else warnings.push('MODE_IGNORED');
  }

  const out = {
    context: { percent: null, usedTokens: null, windowTokens: null, source: 'unknown' },
    turns: { value: null, source: 'unknown' },
    topics: { value: null, list: [], source: 'unknown' },
    anomalies: { items: [], reviewed: false, source: 'none' },
  };

  if (s.context && typeof s.context === 'object') {
    const rawPct = finiteOrNull(s.context.percent);
    const used = finiteOrNull(s.context.usedTokens);
    const win = finiteOrNull(s.context.windowTokens);
    let pct = rawPct;
    if (pct === null && used !== null && win !== null && win > 0) pct = round1((used / win) * 100);
    if (pct !== null) {
      if (pct < 0 || pct > 100) warnings.push('CONTEXT_RANGE_IGNORED');
      else {
        let src = VALID_SOURCES.includes(s.context.source) ? s.context.source : 'manual';
        if (src === 'live') src = 'imported';
        out.context = {
          percent: round1(pct),
          usedTokens: used !== null && used >= 0 ? used : null,
          windowTokens: win !== null && win > 0 ? win : null,
          source: src,
        };
        changed.push('context');
      }
    }
  }

  if (s.turns && typeof s.turns === 'object') {
    const tv = finiteOrNull(s.turns.value);
    if (tv !== null) {
      if (tv < 0 || !Number.isInteger(tv) || tv > 100000) warnings.push('TURNS_RANGE_IGNORED');
      else {
        let src = VALID_SOURCES.includes(s.turns.source) ? s.turns.source : 'manual';
        if (src === 'live') src = 'imported';
        out.turns = { value: tv, source: src };
        changed.push('turns');
      }
    }
  }

  if (s.topics && typeof s.topics === 'object') {
    const list = Array.isArray(s.topics.list) ? s.topics.list.map((x) => String(x).trim()).filter(Boolean).slice(0, 20).map((x) => x.slice(0, 80)) : [];
    let tv = finiteOrNull(s.topics.value);
    if (tv === null && list.length > 0) tv = list.length;
    if (tv !== null) {
      if (!Number.isInteger(tv) || tv < 1 || tv > 100) warnings.push('TOPICS_RANGE_IGNORED');
      else {
        let src = VALID_SOURCES.includes(s.topics.source) ? s.topics.source : 'manual';
        if (src === 'live') src = 'imported';
        out.topics = { value: tv, list, source: src };
        changed.push('topics');
      }
    }
  }

  if (s.anomalies && typeof s.anomalies === 'object' && !Array.isArray(s.anomalies)) {
    const rawItems = Array.isArray(s.anomalies.items) ? s.anomalies.items : [];
    const merged = new Map();
    let ignored = 0;
    for (const item of rawItems) {
      if (!item || typeof item !== 'object' || !ANOMALY_BY_TYPE[item.type]) { ignored++; continue; }
      let count = finiteOrNull(item.count);
      if (count === null) count = 1;
      if (!Number.isInteger(count) || count < 1 || count > 99) { ignored++; continue; }
      merged.set(item.type, Math.min(99, (merged.get(item.type) || 0) + count));
    }
    if (ignored > 0) warnings.push('ANOMALY_ITEMS_IGNORED');
    const items = ANOMALY_TYPES.filter((a) => merged.has(a.type)).map((a) => ({ type: a.type, count: merged.get(a.type) }));
    const reviewed = Boolean(s.anomalies.reviewed);
    if (items.length > 0 || reviewed) {
      const srcRaw = s.anomalies.source;
      out.anomalies = { items, reviewed: items.length > 0 ? true : reviewed, source: ['manual', 'imported', 'estimate'].includes(srcRaw) ? srcRaw : 'manual' };
      changed.push('anomalies');
    } else if (merged.size > 0) {
      out.anomalies = { items, reviewed: true, source: ['manual', 'imported', 'estimate'].includes(s.anomalies.source) ? s.anomalies.source : 'manual' };
      changed.push('anomalies');
    }
  }

  if (changed.length === 0) return { ok: false, error: 'NO_DATA', warnings };
  return {
    ok: true,
    mode,
    signals: out,
    changed,
    warnings,
    sourceResult: doc.result && typeof doc.result === 'object' ? doc.result : null,
  };
}

function formatStamp(date, lang) {
  try {
    const opts = { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false };
    return new Intl.DateTimeFormat(lang === 'en' ? 'en-GB' : 'zh-CN', opts).format(date);
  } catch { return date.toISOString(); }
}

function safeMemo(value, placeholder) {
  const s = typeof value === 'string' ? value.trim() : '';
  return s === '' ? placeholder : s;
}

/**
 * Copy-ready Markdown handoff memo. Unknown data is never invented; missing
 * human-authored sections are rendered as explicit "to be filled in" markers.
 */
function buildHandoff(result, options = {}) {
  const en = options.lang === 'en';
  const m = options.memo || {};
  const s = normalizeSignals(result.signals);
  const level = result.level;
  const title = (typeof options.title === 'string' && options.title.trim()) || (en ? 'Untitled conversation' : '未命名会话');
  const sessionId = options.sessionId || '';
  const date = options.now ? new Date(options.now) : new Date();
  const stamp = formatStamp(date, en ? 'en' : 'zh');
  const todo = en ? '(To be filled in)' : '（待补充）';
  const ph = (v) => safeMemo(v, todo);
  const modeLabel = pick(result.modeLabel, en ? 'en' : 'zh');
  const scoreTxt = result.status === 'rated' ? `${result.score}/100` : (en ? 'not rated' : '暂未评级');
  const lines = [];
  lines.push(en ? `# Handoff Memo · ${title}` : `# 交接备忘录 · ${title}`);
  lines.push('');
  lines.push(en
    ? `> Generated: ${stamp} | Scoring mode: ${modeLabel} | State: ${level.emoji} ${level.en} (${scoreTxt}, confidence ${result.confidence.value}%)`
    : `> 生成时间：${stamp} ｜ 评分模式：${modeLabel} ｜ 当前状态：${level.emoji} ${level.zh}（${scoreTxt}，置信度 ${result.confidence.value}%）`);
  lines.push(en
    ? '> The score is a custom risk reference, not an official model-intelligence metric. Unknown items are marked explicitly and never invented.'
    : '> 评分为自定义风险参考，并非官方模型智力指标；未知项会明确标注，不会编造。');
  lines.push('');
  lines.push(en ? '## 1. Current task and final goal' : '## 1. 当前任务及最终目标');
  lines.push(ph(m.goal));
  lines.push('');
  lines.push(en ? '## 2. Completed work' : '## 2. 已完成的工作');
  lines.push(ph(m.done));
  lines.push('');
  lines.push(en ? '## 3. Open items' : '## 3. 尚未完成的事项');
  lines.push(ph(m.todo));
  lines.push('');
  lines.push(en ? '## 4. My preferences and hard requirements' : '## 4. 我的个人偏好和硬性要求');
  lines.push(ph(m.preferences));
  lines.push('');
  lines.push(en ? '## 5. Important data, links and files' : '## 5. 重要数据、链接和文件');
  lines.push(`- ${en ? 'Conversation' : '会话'}：${title}`);
  lines.push(`- ${en ? 'Session ID' : '会话 ID'}：${sessionId || (en ? 'unknown' : '未知')}`);
  lines.push(en
    ? `- Risk snapshot: ${level.emoji} ${level.en} · ${scoreTxt} · confidence ${result.confidence.value}% (${result.confidence.label.en}) · mode ${modeLabel}`
    : `- 风险快照：${level.emoji} ${level.zh} · ${scoreTxt} · 置信度 ${result.confidence.value}%（${result.confidence.label.zh}）· ${modeLabel}模式`);
  if (s.context.percent !== null) {
    const tokenPart = s.context.usedTokens != null && s.context.windowTokens != null ? `（${s.context.usedTokens} / ${s.context.windowTokens} tokens）` : '';
    lines.push(`- ${en ? 'Context usage' : '上下文占用'}：${fmtNum(s.context.percent)}%${tokenPart} · ${sourceNote(s.context.source, en ? 'en' : 'zh')}`);
  } else lines.push(`- ${en ? 'Context usage' : '上下文占用'}：${en ? 'unknown' : '未知'}`);
  lines.push(`- ${en ? 'Turns' : '对话轮数'}：${s.turns.value !== null ? `${s.turns.value} · ${sourceNote(s.turns.source, en ? 'en' : 'zh')}` : (en ? 'unknown' : '未知')}`);
  lines.push(`- ${en ? 'Topics' : '话题数量'}：${s.topics.value !== null ? `${s.topics.value}${s.topics.list.length ? `（${s.topics.list.join(en ? '; ' : '、')}）` : ''} · ${sourceNote(s.topics.source, en ? 'en' : 'zh')}` : (en ? 'unknown' : '未知')}`);
  if (s.anomalies.items.length > 0) {
    lines.push(`- ${en ? 'Anomalies' : '已出现异常'}：${s.anomalies.items.map((a) => `${en ? ANOMALY_BY_TYPE[a.type].en : ANOMALY_BY_TYPE[a.type].zh}×${a.count}`).join(en ? '; ' : '、')} · ${sourceNote(s.anomalies.source, en ? 'en' : 'zh')}`);
  } else {
    lines.push(`- ${en ? 'Anomalies' : '已出现异常'}：${s.anomalies.reviewed ? (en ? 'reviewed, none observed' : '已核对，暂未发现') : (en ? 'not reviewed (unknown)' : '尚未核验（未知）')}`);
  }
  lines.push(en
    ? `- Assessment confidence: ${result.confidence.value}% (${result.confidence.label.en}) — weighted data sufficiency, not a guarantee.`
    : `- 评估置信度：${result.confidence.value}%（${result.confidence.label.zh}）——按已知数据加权，不代表结果必然准确。`);
  const artifacts = typeof m.artifacts === 'string' ? m.artifacts.trim() : '';
  if (artifacts) { lines.push(''); lines.push(en ? 'Additional files / links / data:' : '补充的文件、链接与关键数据：'); lines.push(artifacts); }
  lines.push('');
  lines.push(en ? '## 6. Pitfalls already hit and their solutions' : '## 6. 已经踩过的坑及解决方案');
  lines.push(ph(m.pitfalls));
  lines.push('');
  lines.push(en ? '## 7. What to do next' : '## 7. 下一步应该执行的操作');
  const sugg = Array.isArray(result.suggestions) ? result.suggestions : [];
  if (sugg.length === 0) lines.push(todo);
  sugg.forEach((x, i) => lines.push(`${i + 1}. ${en ? x.en : x.zh}`));
  const next = typeof m.next === 'string' ? m.next.trim() : '';
  if (next) { lines.push(''); lines.push(en ? `Additional next steps: ${next}` : `补充的下一步：${next}`); }
  lines.push('');
  return lines.join('\n');
}

/**
 * Copy text using the async Clipboard API when available, falling back to a
 * hidden textarea + document.execCommand('copy'). Accepts injected env for tests.
 */
async function copyText(text, env = {}) {
  const value = String(text ?? '');
  let nav = env.navigator; let doc = env.document;
  if (nav === undefined) { try { nav = typeof navigator !== 'undefined' ? navigator : null; } catch { nav = null; } }
  if (doc === undefined) { try { doc = typeof document !== 'undefined' ? document : null; } catch { doc = null; } }
  let lastError = null;
  if (nav && nav.clipboard && typeof nav.clipboard.writeText === 'function') {
    try {
      await nav.clipboard.writeText(value);
      return { ok: true, method: 'clipboard' };
    } catch (e) { lastError = e; }
  }
  if (doc && typeof doc.createElement === 'function' && doc.body && typeof doc.body.appendChild === 'function') {
    let ta = null;
    try {
      ta = doc.createElement('textarea');
      ta.value = value;
      if (ta.setAttribute) ta.setAttribute('readonly', '');
      if (ta.style) { ta.style.position = 'fixed'; ta.style.top = '0'; ta.style.left = '-9999px'; ta.style.opacity = '0'; }
      doc.body.appendChild(ta);
      if (typeof ta.focus === 'function') ta.focus();
      if (typeof ta.select === 'function') ta.select();
      if (typeof ta.setSelectionRange === 'function') ta.setSelectionRange(0, value.length);
      const ok = typeof doc.execCommand === 'function' ? doc.execCommand('copy') : false;
      if (ok) return { ok: true, method: 'execCommand' };
      lastError = new Error('execCommand copy returned false');
    } catch (e) { lastError = e; }
    finally { try { if (ta && doc.body && typeof doc.body.removeChild === 'function') doc.body.removeChild(ta); } catch { /* ignore */ } }
  }
  return { ok: false, error: lastError ? String(lastError.message || lastError) : 'clipboard unavailable' };
}

function createEngine() {
  return {
    SCHEMA, ANOMALY_TYPES, LEVELS, MODES, MODE_KEYS, UNKNOWN_LEVEL, LEVEL_BY_KEY,
    evaluate, normalizeSignals, composeSignals, buildExportDoc, parseImport, buildHandoff, copyText,
    levelForScore, confidenceLabel, fmtNum, pick, round1,
  };
}

if (typeof module !== 'undefined' && module.exports) { module.exports = createEngine(); }
