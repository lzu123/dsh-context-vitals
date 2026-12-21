/*
 * Context Vitals — browser client source.
 * scripts/build-client.cjs wraps this file together with src/engine.cjs and
 * src/i18n.cjs into the single client.js artifact loaded by window.__ModuleLoader__.
 *
 * Privacy: this component keeps all state in React memory. It uses no browser
 * network transport and no persistent storage of any kind, and it never sends
 * inputs anywhere. The only host data it reads is the local session list and
 * the active session's projections.
 */
'use strict';

function createClientPlugin(React, engine, I18N) {
  const h = React.createElement;
  const { useState, useEffect, useMemo, useRef, useSyncExternalStore } = React;
  const NS = 'dsh-context-vitals';
  const PLUGIN_ID = 'dsh-context-vitals';
  const NOOP_SUB = () => () => {};
  const EMPTY_LIST = { ids: [], byId: {} };

  const EMPTY_INPUTS = { contextPercent: '', turns: '', topics: '' };
  const EMPTY_ORIGINS = { contextPercent: 'manual', turns: 'manual', topics: 'manual' };
  const EMPTY_MEMO = { goal: '', done: '', todo: '', preferences: '', artifacts: '', pitfalls: '', next: '' };

  // ———————————————————————————————————————————————— utilities

  // Resolve an optional host service exactly the way Cordis expects.
  // Reading an undeclared service as a plain ctx property throws inside a real
  // DSH client fiber ("cannot get property ... without inject"), whereas
  // `ctx.get(name)` is the supported, non-injected lookup. Plain-object test
  // hosts have no `get`, so keep a guarded property fallback for them.
  function service(ctx, name) {
    try {
      if (ctx && typeof ctx.get === 'function') {
        const value = ctx.get(name);
        if (value !== undefined && value !== null) return value;
      }
    } catch (e) { /* service not available (yet) */ }
    try { return ctx ? ctx[name] : undefined; } catch (e) { return undefined; }
  }

  function translatorFor(lang) {
    const dict = lang === 'en' ? I18N.en : I18N.zh;
    return function t(key, params) {
      let s = dict[key];
      if (s === undefined) s = I18N.zh[key];
      if (s === undefined) s = I18N.en[key];
      if (s === undefined) return key;
      if (!params) return s;
      return s.replace(/\{(\w+)\}/g, (m, name) => (name in params ? String(params[name]) : m));
    };
  }
  const pickLang = (obj, lang) => (obj ? (lang === 'en' ? obj.en : obj.zh) : '');
  const pickAdvice = (level, lang) => (lang === 'en' ? level.adviceEn : level.adviceZh);
  const pickDesc = (m, lang) => (lang === 'en' ? m.descEn : m.descZh);
  const pickAnomaly = (a, lang) => (lang === 'en' ? a.en : a.zh);
  const pickAnomalyAdvice = (a, lang) => (lang === 'en' ? a.adviceEn : a.adviceZh);
  const zoom = (obj, lang) => (obj ? (lang === 'en' ? obj.en : obj.zh) : '');

  function fmtTokens(n) {
    if (n === null || n === undefined || !Number.isFinite(Number(n))) return '—';
    const v = Number(n);
    if (v < 1000) return String(Math.round(v));
    if (v < 1e6) { const k = v / 1000; return (k >= 100 ? String(Math.round(k)) : String(Math.round(k * 10) / 10)) + 'k'; }
    return (v / 1e6).toFixed(1) + 'M';
  }
  function fmtPts(n) {
    if (n === null || n === undefined || !Number.isFinite(Number(n))) return '0';
    return String(Math.round(Number(n) * 10) / 10);
  }
  function pctText(n) { return String(Math.round(Number(n) * 10) / 10); }
  function sourceLabel(source, t) {
    switch (source) {
      case 'live': return t('source.live');
      case 'manual': return t('source.manual');
      case 'imported': return t('source.imported');
      case 'estimate': return t('source.estimate');
      case 'none': return t('source.none');
      default: return t('source.unknown');
    }
  }

  function readAutoVitals(ctx, listSnap, selSnap, workspace) {
    const byId = (listSnap && listSnap.byId) || {};
    const ids = (listSnap && listSnap.ids) || [];
    const ws = workspace !== undefined ? workspace : service(ctx, 'uiWorkspace');
    let id = null;
    try {
      const sel = selSnap || (ws && ws.selection && typeof ws.selection.getSnapshot === 'function' ? ws.selection.getSnapshot() : null);
      if (sel && typeof sel.sessionId === 'string' && byId[sel.sessionId]) id = sel.sessionId;
    } catch (e) { id = null; }
    if (!id) {
      const mainRetained = [];
      for (const k of Object.keys(byId)) {
        const r = byId[k];
        if (r && r.retainedBy && Number(r.retainedBy.mainView) > 0) mainRetained.push(k);
      }
      if (mainRetained.length === 1) id = mainRetained[0];
    }
    // Only fall back to the sole listed session when the host exposes no
    // selection store at all; otherwise an unspecific selection means unknown.
    const hasSelectionStore = Boolean(ws && ws.selection);
    if (!id && !hasSelectionStore && ids.length === 1 && byId[ids[0]]) id = ids[0];
    const empty = { sessionId: null, title: null, contextPercent: null, usedTokens: null, windowTokens: null, turns: null, breakdown: null };
    if (!id || !byId[id]) return empty;
    const row = byId[id];
    const pv = row.projectionValues || {};
    let used = null; let win = null; let pct = null;
    const cp = pv.contextPressure && typeof pv.contextPressure === 'object' ? pv.contextPressure : null;
    if (cp) {
      const w = Number(cp.contextWindow);
      if (Number.isFinite(w) && w > 0) win = w;
      let tok = null;
      if (cp.projectedTokens !== undefined && cp.projectedTokens !== null && Number.isFinite(Number(cp.projectedTokens))) tok = Number(cp.projectedTokens);
      else if (cp.pressureTokens !== undefined && cp.pressureTokens !== null && Number.isFinite(Number(cp.pressureTokens))) tok = Number(cp.pressureTokens);
      if (tok !== null && win !== null) {
        used = tok;
        pct = Math.min(100, Math.max(0, Math.round((tok / win) * 1000) / 10));
      }
    }
    let turns = null;
    const st = pv.sessionStats && typeof pv.sessionStats === 'object' ? pv.sessionStats : null;
    if (st && st.turns !== undefined && st.turns !== null && Number.isFinite(Number(st.turns))) turns = Math.max(0, Math.round(Number(st.turns)));
    else if (Array.isArray(pv.turnOutline)) turns = pv.turnOutline.length;
    let breakdown = null;
    const cbd = pv.contextBreakdown && typeof pv.contextBreakdown === 'object' ? pv.contextBreakdown : null;
    if (cbd && [cbd.systemTokens, cbd.toolsTokens, cbd.messageTokens].every((x) => x !== undefined && x !== null && Number.isFinite(Number(x)))) {
      breakdown = { system: Number(cbd.systemTokens), tools: Number(cbd.toolsTokens), messages: Number(cbd.messageTokens) };
    }
    let title = null;
    if (typeof row.title === 'string' && row.title.trim()) title = row.title.trim();
    else if (typeof row.displayTitle === 'string' && row.displayTitle.trim()) title = row.displayTitle.trim();
    return { sessionId: id, title, contextPercent: pct, usedTokens: used, windowTokens: win, turns, breakdown };
  }

  function useAutoVitals(ctx) {
    const sessions = useMemo(() => service(ctx, 'sessions'), [ctx]);
    const workspace = useMemo(() => service(ctx, 'uiWorkspace'), [ctx]);
    const list = sessions && sessions.list ? sessions.list : null;
    const selection = workspace && workspace.selection ? workspace.selection : null;
    const subList = useMemo(() => (list && typeof list.subscribe === 'function' ? (cb) => list.subscribe(cb) : NOOP_SUB), [list]);
    const getList = useMemo(() => (list && typeof list.getSnapshot === 'function' ? () => list.getSnapshot() : () => EMPTY_LIST), [list]);
    const listSnap = useSyncExternalStore(subList, getList, getList);
    const subSel = useMemo(() => (selection && typeof selection.subscribe === 'function' ? (cb) => selection.subscribe(cb) : NOOP_SUB), [selection]);
    const getSel = useMemo(() => (selection && typeof selection.getSnapshot === 'function' ? () => selection.getSnapshot() : () => null), [selection]);
    const selSnap = useSyncExternalStore(subSel, getSel, getSel);
    const auto = useMemo(() => readAutoVitals(ctx, listSnap, selSnap, workspace), [ctx, listSnap, selSnap, workspace]);
    useEffect(() => {
      const id = auto.sessionId;
      if (!id || !sessions || typeof sessions.retain !== 'function') return undefined;
      let ref = null;
      try {
        ref = sessions.retain(id, { source: 'context-vitals' });
        if (ref && ref.ready && typeof ref.ready.catch === 'function') ref.ready.catch(() => {});
      } catch (e) { ref = null; }
      return () => { try { if (ref && typeof ref.release === 'function') ref.release(); } catch (e) { /* ignore */ } };
    }, [auto.sessionId, sessions]);
    return auto;
  }

  function useReducedMotion() {
    const [reduced, setReduced] = useState(false);
    useEffect(() => {
      if (typeof window === 'undefined' || !window.matchMedia) return undefined;
      let mq;
      try { mq = window.matchMedia('(prefers-reduced-motion: reduce)'); } catch (e) { return undefined; }
      const on = () => setReduced(Boolean(mq.matches));
      on();
      if (mq.addEventListener) mq.addEventListener('change', on); else if (mq.addListener) mq.addListener(on);
      return () => { if (mq.removeEventListener) mq.removeEventListener('change', on); else if (mq.removeListener) mq.removeListener(on); };
    }, []);
    return reduced;
  }

  function useAnimatedNumber(target, reduced, duration = 900) {
    const [display, setDisplay] = useState(target);
    const fromRef = useRef(target);
    useEffect(() => {
      if (target === null || target === undefined) { setDisplay(null); fromRef.current = null; return undefined; }
      if (reduced || typeof requestAnimationFrame === 'undefined') { setDisplay(target); fromRef.current = target; return undefined; }
      const from = typeof fromRef.current === 'number' ? fromRef.current : target;
      const to = target;
      if (from === to) { setDisplay(to); return undefined; }
      let raf = 0;
      const start = (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
      const step = (now) => {
        const p = Math.min(1, Math.max(0, (now - start) / duration));
        const e = 1 - Math.pow(1 - p, 3);
        setDisplay(from + (to - from) * e);
        if (p < 1) raf = requestAnimationFrame(step); else { fromRef.current = to; setDisplay(to); }
      };
      raf = requestAnimationFrame(step);
      return () => { if (raf) cancelAnimationFrame(raf); fromRef.current = to; };
    }, [target, reduced, duration]);
    return display;
  }

  // ———————————————————————————————————————————————— icons

  function Svg({ size = 16, children, viewBox = '0 0 24 24', ...rest }) {
    return h('svg', { width: size, height: size, viewBox, fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', focusable: 'false', ...rest }, children);
  }
  const IconLock = ({ size = 14 }) => h(Svg, { size }, h('rect', { x: 5, y: 10.5, width: 14, height: 9.5, rx: 2.6 }), h('path', { d: 'M8.2 10.5V8a3.8 3.8 0 0 1 7.6 0v2.5' }), h('circle', { cx: 12, cy: 15.2, r: 1.1, fill: 'currentColor', stroke: 'none' }));
  const IconCheck = ({ size = 13 }) => h(Svg, { size, strokeWidth: 2.6 }, h('path', { d: 'M5 12.6l4.6 4.6L19 6.8' }));
  const IconPlus = ({ size = 14 }) => h(Svg, { size, strokeWidth: 2.2 }, h('path', { d: 'M12 5v14M5 12h14' }));
  const IconMinus = ({ size = 14 }) => h(Svg, { size, strokeWidth: 2.2 }, h('path', { d: 'M5 12h14' }));
  const IconCopy = ({ size = 15 }) => h(Svg, { size }, h('rect', { x: 9, y: 9, width: 10.5, height: 11, rx: 2.4 }), h('path', { d: 'M15 9V6.4A2.4 2.4 0 0 0 12.6 4H6.4A2.4 2.4 0 0 0 4 6.4v6.2A2.4 2.4 0 0 0 6.4 15H9' }));
  const IconSpark = ({ size = 14 }) => h(Svg, { size }, h('path', { d: 'M12 3.5l1.9 5.1 5.1 1.9-5.1 1.9L12 17.5l-1.9-5.1L5 10.5l5.1-1.9L12 3.5z' }), h('path', { d: 'M19 16.2l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7.7-1.8z' }));
  const IconAlert = ({ size = 15 }) => h(Svg, { size }, h('circle', { cx: 12, cy: 12, r: 9 }), h('path', { d: 'M12 7.6v5.2' }), h('circle', { cx: 12, cy: 16.3, r: 1, fill: 'currentColor', stroke: 'none' }));
  const IconInfo = ({ size = 14 }) => h(Svg, { size }, h('circle', { cx: 12, cy: 12, r: 9 }), h('path', { d: 'M12 11v5.2' }), h('circle', { cx: 12, cy: 7.8, r: 1, fill: 'currentColor', stroke: 'none' }));
  const IconDownload = ({ size = 14 }) => h(Svg, { size }, h('path', { d: 'M12 4v11' }), h('path', { d: 'M7.5 10.8L12 15.3l4.5-4.5' }), h('path', { d: 'M4.5 19.5h15' }));

  function AppGlyph({ size = 26 }) {
    return h('svg', { width: size, height: size, viewBox: '0 0 32 32', fill: 'none', 'aria-hidden': 'true', focusable: 'false' },
      h('path', { d: 'M5 19.5a11 11 0 0 1 22 0', stroke: '#fff', strokeWidth: 2.6, strokeLinecap: 'round', opacity: 0.45 }),
      h('path', { d: 'M5 19.5a11 11 0 0 1 14.5-10.3', stroke: '#fff', strokeWidth: 2.6, strokeLinecap: 'round' }),
      h('path', { d: 'M16 20.2l5.3-7.1', stroke: '#fff', strokeWidth: 2.6, strokeLinecap: 'round' }),
      h('circle', { cx: 16, cy: 20.2, r: 2.3, fill: '#fff' }),
      h('path', { d: 'M10.5 24.5h11', stroke: '#fff', strokeWidth: 2.2, strokeLinecap: 'round', opacity: 0.6 })
    );
  }

  function SidebarIcon(props) {
    const size = props && typeof props.size === 'number' && props.size > 0 ? props.size : 20;
    return h('svg', { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', focusable: 'false' },
      h('path', { d: 'M4 16.2a8.2 8.2 0 1 1 16 0' }),
      h('path', { d: 'M12 15.9l4.1-5.6' }),
      h('circle', { cx: 12, cy: 16.2, r: 1.6, fill: 'currentColor', stroke: 'none' }),
      h('path', { d: 'M5.2 20h13.6' })
    );
  }

  // ———————————————————————————————————————————————— gauge

  function Gauge({ result, t, lang }) {
    const rated = result.status === 'rated';
    const score = rated ? result.score : 0;
    const rotation = (Math.min(100, Math.max(0, score)) - 50) * 1.8;
    const cx = 170; const cy = 176; const r = 118;
    const arcPath = 'M 52 176 A 118 118 0 0 1 288 176';
    const ticks = [];
    for (let i = 0; i <= 20; i++) {
      const frac = i / 20; const a = Math.PI * (1 - frac);
      const x1 = cx + (r + 15) * Math.cos(a); const y1 = cy - (r + 15) * Math.sin(a);
      const x2 = cx + (r + (i % 5 === 0 ? 19 : 18)) * Math.cos(a); const y2 = cy - (r + (i % 5 === 0 ? 19 : 18)) * Math.sin(a);
      ticks.push(h('line', { key: 'tk' + i, x1, y1, x2, y2, stroke: 'var(--cv-line-strong)', strokeWidth: i % 5 === 0 ? 1.5 : 1, strokeLinecap: 'round', opacity: i % 5 === 0 ? 0.95 : 0.5 }));
    }
    const labels = [0, 25, 50, 75, 100].map((v) => {
      const a = Math.PI * (1 - v / 100); const rr = r + 35;
      return h('text', { key: 'lb' + v, x: cx + rr * Math.cos(a), y: cy - rr * Math.sin(a) + 3.7, textAnchor: 'middle', fontSize: '10.5', fontWeight: 600, fill: 'var(--cv-text-3)', style: { fontVariantNumeric: 'tabular-nums' } }, String(v));
    });
    return h('div', { className: 'cv-gauge-wrap' },
      h('svg', { className: 'cv-gauge-svg', viewBox: '0 0 340 196', role: 'img', 'aria-label': t('gauge.aria', { score: rated ? String(result.score) : t('breakdown.unknown'), level: pickLang(result.level, lang) }) },
        h('defs', null,
          h('linearGradient', { id: 'cv-band-grad', x1: '52', y1: '176', x2: '288', y2: '176', gradientUnits: 'userSpaceOnUse' },
            ['var(--cv-band-1)', 'var(--cv-band-2)', 'var(--cv-band-3)', 'var(--cv-band-4)', 'var(--cv-band-5)'].map((c, i) => h('stop', { key: i, offset: (i * 25) + '%', stopColor: c }))
          ),
          h('linearGradient', { id: 'cv-arc-grad', x1: '52', y1: '176', x2: '288', y2: '176', gradientUnits: 'userSpaceOnUse' },
            h('stop', { offset: '0%', stopColor: 'var(--cv-arc-from)' }),
            h('stop', { offset: '100%', stopColor: 'var(--cv-arc-to)' })
          ),
          h('linearGradient', { id: 'cv-needle-grad', x1: '170', y1: '168', x2: '170', y2: '62', gradientUnits: 'userSpaceOnUse' },
            h('stop', { offset: '0%', stopColor: 'var(--cv-arc-from)', stopOpacity: '0.16' }),
            h('stop', { offset: '40%', stopColor: 'var(--cv-arc-from)', stopOpacity: '0.62' }),
            h('stop', { offset: '100%', stopColor: 'var(--cv-arc-to)', stopOpacity: '1' })
          )
        ),
        h('path', { d: arcPath, fill: 'none', stroke: 'url(#cv-band-grad)', strokeWidth: 18, strokeLinecap: 'round', opacity: 0.28 }),
        ticks, labels,
        rated ? h('path', { className: 'cv-gauge-progress', d: arcPath, fill: 'none', stroke: 'url(#cv-arc-grad)', strokeWidth: 18, strokeLinecap: 'round', pathLength: 100, strokeDasharray: Math.max(score, 0.01) + ' 100', style: { opacity: score <= 0 ? 0 : 1 } }) : null,
        h('g', { className: 'cv-needle', style: { transform: 'rotate(' + rotation + 'deg)', transformOrigin: '170px 176px', opacity: rated ? 1 : 0.4, transition: 'transform .95s cubic-bezier(.22,1.25,.36,1), opacity .3s ease' } },
          h('line', { x1: 170, y1: 168, x2: 170, y2: 63, stroke: 'url(#cv-needle-grad)', strokeWidth: 6, strokeLinecap: 'round' }),
          h('circle', { cx: 170, cy: 63, r: 4.2, fill: 'var(--cv-arc-to)' })
        ),
        h('circle', { cx: 170, cy: 176, r: 10.5, fill: 'var(--cv-card)', stroke: 'var(--cv-line-strong)', strokeWidth: 1 }),
        h('circle', { cx: 170, cy: 176, r: 4.6, fill: 'var(--cv-arc-to)' })
      )
    );
  }

  function GaugeCard({ result, animated, reduced, t, lang }) {
    const level = result.level;
    const rated = result.status === 'rated';
    return h('section', { className: 'cv-card cv-gauge-card', 'aria-labelledby': 'cv-gauge-title' },
      h('div', { className: 'cv-card-head' },
        h('div', null,
          h('div', { className: 'cv-eyebrow' }, t('gauge.eyebrow')),
          h('h2', { className: 'cv-card-title', id: 'cv-gauge-title' }, t('gauge.title'))
        ),
        h('span', { className: 'cv-mode-tag' }, t('gauge.modeTag', { mode: pickLang(result.modeLabel, lang) }))
      ),
      h('div', { className: 'cv-gauge-stage' },
        h(Gauge, { result, t, lang }),
        h('div', { className: 'cv-readout', 'aria-hidden': 'true' },
          h('span', { className: 'cv-score-num' }, rated && animated !== null && animated !== undefined ? String(Math.round(animated)) : '—'),
          h('span', { className: 'cv-score-unit' }, t('gauge.unit'))
        )
      ),
      h('div', { className: 'cv-chips' },
        h('span', { className: 'cv-chip cv-level-chip' }, h('span', { className: 'cv-level-dot' }), pickLang(level, lang)),
        h('span', { className: 'cv-chip cv-conf-chip' }, t('gauge.confidence') + ' ' + result.confidence.value + '% · ' + t('confidence.' + result.confidence.label.key))
      ),
      h('p', { className: 'cv-gauge-advice' }, pickAdvice(level, lang)),
      h('div', { className: 'cv-legend', 'aria-hidden': 'true' },
        engine.LEVELS.map((l) => h('span', { key: l.key, className: 'cv-legend-item' + (rated && result.level.key === l.key ? ' is-active' : ''), title: l.min + '–' + l.max + ' ' + pickLang(l, lang) },
          h('i', { className: 'cv-legend-dot', 'data-lv': l.key }), pickLang({ zh: l.shortZh, en: l.shortEn }, lang)
        ))
      ),
      h('p', { className: 'cv-gauge-note' }, t('gauge.note'))
    );
  }

  function SourceBadge({ source, t }) {
    return h('span', { className: 'cv-source cv-source-' + source }, sourceLabel(source, t));
  }

  // ———————————————————————————————————————————————— breakdown

  function BreakdownCard({ result, t, lang }) {
    const b = result.breakdown;
    const sep = t('breakdown.sep');
    const ctx = b.context;
    let ctxSub;
    if (ctx.percent !== null) {
      if (ctx.usedTokens !== null && ctx.windowTokens !== null) {
        ctxSub = t('data.contextLive', { used: fmtTokens(ctx.usedTokens), win: fmtTokens(ctx.windowTokens), pct: pctText(ctx.percent) }) + sep + sourceLabel(ctx.source, t);
      } else {
        ctxSub = pctText(ctx.percent) + '%' + sep + sourceLabel(ctx.source, t);
      }
    } else {
      ctxSub = t('breakdown.unknown');
    }
    const an = b.anomalies;
    let anSub;
    if (an.activeTypes > 0) anSub = t('breakdown.anomaliesActive', { types: an.activeTypes, count: an.totalCount }) + sep + sourceLabel(an.source, t);
    else if (an.reviewed) anSub = t('breakdown.anomaliesReviewed') + sep + sourceLabel(an.source, t);
    else anSub = t('breakdown.anomaliesUnverified');
    const cp = b.complexity;
    const cpSub = (cp.turns.value !== null ? t('breakdown.turns', { n: cp.turns.value }) : t('breakdown.unknownTurns')) + sep + (cp.topics.value !== null ? t('breakdown.topics', { n: cp.topics.value }) : t('breakdown.unknownTopics'));

    const bar = (key, cls, name, earned, max, sub, extra) => h('div', { className: 'cv-bar-row', key },
      h('div', { className: 'cv-bar-head' },
        h('div', { className: 'cv-bar-name' }, h('span', { className: 'cv-bar-icon ' + cls }), name),
        h('div', { className: 'cv-bar-val' }, h('span', { className: 'cv-pts' }, fmtPts(earned)), h('span', { className: 'cv-pts-max' }, ' / ' + max))
      ),
      h('div', { className: 'cv-bar-track' }, h('div', { className: 'cv-bar-fill ' + cls, style: { width: Math.max(0, Math.min(100, (earned / max) * 100)) + '%' } })),
      h('div', { className: 'cv-bar-sub' }, h('span', null, sub)),
      extra || null
    );
    const confKey = 'confidence.' + result.confidence.label.key;
    return h('section', { className: 'cv-card cv-breakdown-card', 'aria-labelledby': 'cv-breakdown-title' },
      h('div', { className: 'cv-card-head' },
        h('h2', { className: 'cv-card-title', id: 'cv-breakdown-title' }, t('breakdown.title')),
        h('span', { className: 'cv-card-meta' }, t('breakdown.total') + ' ' + (result.status === 'rated' ? result.score : '—') + ' / 100')
      ),
      h('div', { className: 'cv-bars' },
        bar('context', 'ctx', t('comp.context'), ctx.earned, ctx.max, ctxSub,
          ctx.boost > 0 ? h('div', { className: 'cv-bar-note' }, t('breakdown.boost', { pts: fmtPts(ctx.boost) })) : null),
        bar('anomalies', 'anom', t('comp.anomalies'), an.earned, an.max, anSub),
        bar('complexity', 'cplx', t('comp.complexity'), cp.earned, cp.max, cpSub)
      ),
      h('div', { className: 'cv-confidence' },
        h('div', { className: 'cv-conf-head' },
          h('span', { className: 'cv-conf-title' }, t('confidence.title')),
          h('span', { className: 'cv-conf-val' }, result.confidence.value + '%'),
          h('span', { className: 'cv-conf-chip' }, t(confKey))
        ),
        h('div', { className: 'cv-conf-track' }, h('div', { className: 'cv-conf-fill', style: { width: result.confidence.value + '%' } })),
        h('p', { className: 'cv-conf-note' }, t('confidence.note'))
      )
    );
  }

  // ———————————————————————————————————————————————— advice

  function AlertIcon({ severity }) {
    return severity === 'info' ? h(IconInfo, { size: 15 }) : h(IconAlert, { size: 15 });
  }

  function AdviceCard({ result, t, lang }) {
    const alerts = result.alerts || [];
    const suggestions = result.suggestions || [];
    return h('section', { className: 'cv-card cv-advice-card', 'aria-labelledby': 'cv-advice-title' },
      h('div', { className: 'cv-card-head' },
        h('h2', { className: 'cv-card-title', id: 'cv-advice-title' }, t('advice.title'))
      ),
      alerts.length > 0 ? h('ul', { className: 'cv-alerts', 'aria-live': 'polite' },
        alerts.map((a) => h('li', { key: a.key, className: 'cv-alert cv-alert-' + a.severity },
          h('span', { className: 'cv-alert-icon' }, h(AlertIcon, { severity: a.severity })),
          h('span', null, pickLang(a, lang))
        ))
      ) : null,
      h('ol', { className: 'cv-suggestions' },
        suggestions.map((s, i) => h('li', { key: s.key, className: 'cv-sugg' },
          h('span', { className: 'cv-sugg-index', 'aria-hidden': 'true' }, String(i + 1)),
          h('p', null, pickLang(s, lang))
        ))
      ),
      h('div', { className: 'cv-quick' },
        h('div', { className: 'cv-quick-head' }, h(IconSpark, { size: 14 }), h('span', null, t('advice.quickTitle'))),
        h('p', { className: 'cv-quick-desc' }, t('advice.quickDesc')),
        h('div', { className: 'cv-phrases' },
          h('q', { className: 'cv-phrase' }, t('advice.quickPhrase1')),
          h('q', { className: 'cv-phrase' }, t('advice.quickPhrase2')),
          h('q', { className: 'cv-phrase' }, t('advice.quickPhrase3'))
        ),
        h('p', { className: 'cv-quick-note' }, t('advice.quickNote'))
      )
    );
  }

  // ———————————————————————————————————————————————— data card

  function DataCard({ auto, result, inputs, errors, reviewed, anomalyCounts, importText, importMsg, copyDetection, actions, t, lang }) {
    const sig = result.signals;
    const ctxKnown = sig.context.percent !== null;
    const turnsKnown = sig.turns.value !== null;
    const topicsKnown = sig.topics.value !== null;
    const activeAnomalies = sig.anomalies.items;
    const ctxLive = auto.contextPercent !== null && auto.contextPercent !== undefined;
    let ctxAutoText;
    if (ctxLive) {
      if (auto.usedTokens !== null && auto.windowTokens !== null) ctxAutoText = t('data.contextLive', { used: fmtTokens(auto.usedTokens), win: fmtTokens(auto.windowTokens), pct: pctText(auto.contextPercent) });
      else ctxAutoText = t('data.contextLiveNoTokens', { pct: pctText(auto.contextPercent) });
    } else ctxAutoText = t('data.contextUnknown');
    // The first line always reports what is actually being scored. When a
    // manual/imported value overrides auto-read data, say so and show the
    // auto-read value only as secondary "overridden" context.
    const ctxOverridden = ctxKnown && sig.context.source !== 'live' && sig.context.source !== 'unknown';
    const ctxLiveText = ctxOverridden
      ? t('data.contextCurrent', { pct: pctText(sig.context.percent), source: sourceLabel(sig.context.source, t) })
      : ctxAutoText;
    const turnsAutoKnown = auto.turns !== null && auto.turns !== undefined;
    const turnsOverridden = turnsKnown && sig.turns.source !== 'live' && sig.turns.source !== 'unknown';
    const turnsLiveText = turnsOverridden
      ? t('data.turnsCurrent', { n: sig.turns.value, source: sourceLabel(sig.turns.source, t) })
      : (turnsAutoKnown ? t('data.turnsLive', { n: auto.turns }) : t('data.turnsUnknown'));
    const topicsLiveText = topicsKnown ? t('breakdown.topics', { n: sig.topics.value }) + t('breakdown.sep') + sourceLabel(sig.topics.source, t) : t('data.topicsUnknown');

    const field = (id, label, source, liveText, value, placeholder, unit, errorKey, onChange, onClear, extra) => h('div', { className: 'cv-data-group', key: id },
      h('div', { className: 'cv-data-top' },
        h('label', { className: 'cv-label', htmlFor: 'cv-in-' + id }, label),
        h(SourceBadge, { source, t })
      ),
      h('div', { className: 'cv-data-live' }, liveText),
      extra || null,
      h('div', { className: 'cv-input-line' },
        h('label', { className: 'cv-input-label', htmlFor: 'cv-in-' + id }, t('data.manualLabel')),
        h('div', { className: 'cv-input-box' },
          h('input', {
            id: 'cv-in-' + id, className: 'cv-input' + (unit ? ' has-unit' : ''), type: 'number', inputMode: unit === '%' ? 'decimal' : 'numeric',
            min: id === 'context' ? 0 : (id === 'topics' ? 1 : 0), max: id === 'context' ? 100 : (id === 'topics' ? 99 : 100000), step: id === 'context' ? 0.1 : 1,
            value, placeholder, onChange, 'aria-invalid': errorKey ? 'true' : undefined, 'aria-describedby': errorKey ? 'cv-err-' + id : undefined, autoComplete: 'off', spellCheck: false,
          }),
          unit ? h('span', { className: 'cv-unit', 'aria-hidden': 'true' }, unit) : null
        ),
        value !== '' ? h('button', { type: 'button', className: 'cv-link', onClick: onClear }, t('data.clear')) : null
      ),
      errorKey ? h('div', { id: 'cv-err-' + id, className: 'cv-input-error', role: 'alert' }, t('input.error.' + (id === 'context' ? 'contextPercent' : id))) : null
    );

    const ctxExtra = (ctxOverridden && ctxLive) || auto.breakdown
      ? h('div', { className: 'cv-data-extra' },
        ctxOverridden && ctxLive ? h('div', { className: 'cv-data-sub' }, t('data.overridden', { live: ctxAutoText })) : null,
        auto.breakdown ? h('div', { className: 'cv-data-sub' }, t('data.breakdown', { system: fmtTokens(auto.breakdown.system), tools: fmtTokens(auto.breakdown.tools), messages: fmtTokens(auto.breakdown.messages) })) : null
      )
      : null;
    const turnsExtra = turnsOverridden && turnsAutoKnown
      ? h('div', { className: 'cv-data-sub' }, t('data.turnsOverridden', { n: auto.turns }))
      : null;
    const anBadge = activeAnomalies.length === 0 && sig.anomalies.reviewed ? 'reviewed' : sig.anomalies.source;
    return h('section', { className: 'cv-card cv-data-card', 'aria-labelledby': 'cv-data-title' },
      h('div', { className: 'cv-card-head' },
        h('h2', { className: 'cv-card-title', id: 'cv-data-title' }, t('data.title')),
        h('span', { className: 'cv-card-meta' }, t('data.subtitle'))
      ),
      field('context', t('data.context'), sig.context.source, ctxLiveText, inputs.contextPercent, t('data.ctxPlaceholder'), '%', errors.contextPercent,
        (e) => actions.input('contextPercent', e.target.value), () => actions.clear('contextPercent'), ctxExtra),
      h('div', { className: 'cv-divider' }),
      field('turns', t('data.turns'), sig.turns.source, turnsLiveText, inputs.turns, t('data.turnsPlaceholder'), null, errors.turns,
        (e) => actions.input('turns', e.target.value), () => actions.clear('turns'), turnsExtra),
      h('div', { className: 'cv-divider' }),
      field('topics', t('data.topics'), sig.topics.source, topicsLiveText, inputs.topics, t('data.topicsPlaceholder'), null, errors.topics,
        (e) => actions.input('topics', e.target.value), () => actions.clear('topics'), null),
      h('div', { className: 'cv-divider' }),
      h('div', { className: 'cv-data-top' },
        h('span', { className: 'cv-label' }, t('data.anomalies')),
        anBadge === 'reviewed' ? h('span', { className: 'cv-source cv-source-reviewed' }, t('source.reviewed')) : h(SourceBadge, { source: anBadge, t })
      ),
      h('p', { className: 'cv-data-hint' }, t('data.anomaliesHint')),
      h('div', { className: 'cv-anomaly-list' },
        engine.ANOMALY_TYPES.map((a) => {
          const count = anomalyCounts[a.type] || 0;
          const active = count > 0;
          const label = pickAnomaly(a, lang);
          return h('div', { key: a.type, className: 'cv-anomaly' + (active ? ' is-active' : '') },
            h('button', { type: 'button', className: 'cv-anomaly-toggle', role: 'checkbox', 'aria-checked': active, 'aria-label': t('data.toggleAnomaly', { label }), onClick: () => actions.toggleAnomaly(a.type) },
              h('span', { className: 'cv-check', 'aria-hidden': 'true' }, active ? h(IconCheck, { size: 12 }) : null),
              h('span', { className: 'cv-anomaly-label' }, label)
            ),
            active ? h('div', { className: 'cv-stepper' },
              h('button', { type: 'button', className: 'cv-step-btn', 'aria-label': t('data.dec', { label }), onClick: () => actions.decAnomaly(a.type) }, h(IconMinus, { size: 13 })),
              h('span', { className: 'cv-step-count', 'aria-label': t('data.count', { n: count }) }, String(count)),
              h('button', { type: 'button', className: 'cv-step-btn', 'aria-label': t('data.inc', { label }), onClick: () => actions.incAnomaly(a.type) }, h(IconPlus, { size: 13 }))
            ) : null
          );
        })
      ),
      activeAnomalies.length === 0 ? h('button', { type: 'button', className: 'cv-reviewed' + (reviewed ? ' is-on' : ''), role: 'checkbox', 'aria-checked': reviewed, onClick: actions.toggleReviewed },
        h('span', { className: 'cv-check cv-check-square' + (reviewed ? ' is-on' : ''), 'aria-hidden': 'true' }, reviewed ? h(IconCheck, { size: 12 }) : null),
        h('span', null, t('data.reviewedLabel'))
      ) : null,
      h('p', { className: 'cv-data-hint' }, t('data.reviewedHint')),
      h('div', { className: 'cv-divider' }),
      h('div', { className: 'cv-io' },
        h('div', { className: 'cv-io-head' },
          h('span', { className: 'cv-label' }, t('io.title')),
          h('button', { type: 'button', className: 'cv-btn cv-btn-ghost cv-btn-sm', onClick: actions.copyDetection },
            h(copyDetection.status === 'copied' ? IconCheck : IconCopy, { size: 13 }),
            h('span', null, copyDetection.status === 'copied' ? t('io.copied') : (copyDetection.status === 'failed' ? t('io.copyFailed') : t('io.copyDetection')))
          )
        ),
        h('textarea', { className: 'cv-import-area', rows: 2, value: importText, onChange: (e) => actions.setImportText(e.target.value), placeholder: t('io.placeholder'), 'aria-label': t('io.placeholder'), spellCheck: false }),
        h('div', { className: 'cv-io-actions' },
          h('button', { type: 'button', className: 'cv-btn cv-btn-primary cv-btn-sm', disabled: importText.trim() === '', onClick: actions.doImport }, h(IconDownload, { size: 13 }), h('span', null, t('io.import'))),
          importText !== '' ? h('button', { type: 'button', className: 'cv-btn cv-btn-ghost cv-btn-sm', onClick: actions.clearImport }, t('io.clear')) : null,
          importMsg ? h('span', { className: 'cv-import-msg', 'data-ok': importMsg.ok ? 'true' : 'false', role: 'status', 'aria-live': 'polite' }, importMsg.text) : null
        ),
        h('p', { className: 'cv-io-note' }, t('io.noSyncNote'))
      )
    );
  }

  // ———————————————————————————————————————————————— handoff

  function HandoffCard({ memo, memoText, copyState, pending, actions, t, lang }) {
    const fieldDefs = [
      { key: 'goal', span: true, rows: 2 },
      { key: 'done', span: false, rows: 3 },
      { key: 'todo', span: false, rows: 3 },
      { key: 'preferences', span: true, rows: 2 },
      { key: 'pitfalls', span: true, rows: 3 },
    ];
    const extraDefs = [
      { key: 'artifacts', rows: 2 },
      { key: 'next', rows: 2 },
    ];
    const ta = (def, extra) => h('div', { key: def.key, className: 'cv-field' + (def.span ? ' span-2' : '') },
      h('label', { className: 'cv-field-label', htmlFor: 'cv-memo-' + def.key }, t('handoff.fields.' + def.key)),
      h('textarea', {
        id: 'cv-memo-' + def.key, className: 'cv-field-ta', rows: def.rows, value: memo[def.key],
        onChange: (e) => actions.memo(def.key, e.target.value),
        placeholder: t('handoff.ph.' + def.key), spellCheck: false,
      })
    );
    let statusText = '';
    let status = copyState.status;
    if (status === 'copying') statusText = t('handoff.copying');
    else if (status === 'copied') statusText = pending > 0 ? t('handoff.pending', { n: pending }) : t('handoff.copied');
    else if (status === 'failed') statusText = t('handoff.copyFailed');
    return h('section', { className: 'cv-card cv-handoff-card', 'aria-labelledby': 'cv-handoff-title' },
      h('div', { className: 'cv-handoff-head' },
        h('div', { className: 'cv-handoff-heading' },
          h('h2', { className: 'cv-card-title', id: 'cv-handoff-title' }, t('handoff.title')),
          h('p', { className: 'cv-handoff-sub' }, t('handoff.subtitle'))
        ),
        h('div', { className: 'cv-handoff-cta' },
          h('button', { type: 'button', className: 'cv-btn cv-btn-primary', onClick: actions.copyHandoff, disabled: status === 'copying' },
            h(IconCopy, { size: 15 }),
            h('span', null, t('handoff.copy'))
          ),
          h('div', { className: 'cv-copy-status', 'data-status': status, role: 'status', 'aria-live': 'polite' }, statusText || t('handoff.copyHint'))
        )
      ),
      h('div', { className: 'cv-handoff-grid' }, fieldDefs.map((d) => ta(d))),
      h('p', { className: 'cv-handoff-auto' }, h(IconInfo, { size: 13 }), h('span', null, t('handoff.autoNote'))),
      h('details', { className: 'cv-handoff-more' },
        h('summary', null, t('handoff.more')),
        h('div', { className: 'cv-handoff-more-grid' }, extraDefs.map((d) => ta(d)))
      ),
      h('details', { className: 'cv-handoff-preview' },
        h('summary', null, t('handoff.preview')),
        h('textarea', { className: 'cv-preview-area', readOnly: true, rows: 12, value: memoText, 'aria-label': t('handoff.preview'), onFocus: (e) => { try { e.currentTarget.select(); } catch (err) { /* ignore */ } } })
      )
    );
  }

  // ———————————————————————————————————————————————— main panel

  function MainPanel({ ctx, lang }) {
    const t = translatorFor(lang);
    const reduced = useReducedMotion();
    const auto = useAutoVitals(ctx);
    const [mode, setMode] = useState('normal');
    const [inputs, setInputs] = useState(EMPTY_INPUTS);
    const [origins, setOrigins] = useState(EMPTY_ORIGINS);
    const [anomalyCounts, setAnomalyCounts] = useState({});
    const [anomalySource, setAnomalySource] = useState('manual');
    const [reviewed, setReviewed] = useState(false);
    const [topicList, setTopicList] = useState([]);
    const [importText, setImportText] = useState('');
    const [importMsg, setImportMsg] = useState(null);
    const [copyDetection, setCopyDetection] = useState({ status: 'idle' });
    const [memo, setMemo] = useState(EMPTY_MEMO);
    const [copyState, setCopyState] = useState({ status: 'idle', pending: 0 });
    const copyEpoch = useRef(0);

    const composed = engine.composeSignals({
      auto: { contextPercent: auto.contextPercent, usedTokens: auto.usedTokens, windowTokens: auto.windowTokens, turns: auto.turns },
      inputs, origins, anomalies: anomalyCounts, anomalySource, reviewed, topicList,
    });
    const errors = composed.errors;
    const result = engine.evaluate(composed.signals, mode);
    const animated = useAnimatedNumber(result.status === 'rated' ? result.score : null, reduced);
    const memoTitle = auto.title || '';
    const goalText = memo.goal.trim() !== '' ? memo.goal : (memoTitle !== '' ? t('handoff.goalFromTitle', { title: memoTitle }) : '');
    const effectiveMemo = { goal: goalText, done: memo.done, todo: memo.todo, preferences: memo.preferences, artifacts: memo.artifacts, pitfalls: memo.pitfalls, next: memo.next };
    const memoText = engine.buildHandoff(result, { lang, title: memoTitle, sessionId: auto.sessionId || '', memo: effectiveMemo, now: new Date() });
    // An auto-draft inferred from the session title is deliberately NOT counted
    // as a confirmed goal: the user still has to confirm or replace it.
    const pendingCount = [memo.goal, memo.done, memo.todo, memo.preferences, memo.pitfalls].filter((x) => String(x || '').trim() === '').length;

    // Copy feedback must never outlive the state it referred to. Any change to
    // the scored inputs or the memo resets both copy states; in-flight copies
    // notice the bumped epoch and stay silent.
    useEffect(() => {
      copyEpoch.current += 1;
      setCopyDetection((prev) => (prev.status === 'idle' ? prev : { status: 'idle' }));
      setCopyState((prev) => (prev.status === 'idle' && prev.pending === 0 ? prev : { status: 'idle', pending: 0 }));
    }, [mode, inputs, origins, anomalyCounts, anomalySource, reviewed, topicList, memo, lang, auto.contextPercent, auto.usedTokens, auto.windowTokens, auto.turns, auto.title, auto.sessionId, result.status, result.score, result.level.key]);

    const actions = {
      input(field, value) {
        setInputs((prev) => ({ ...prev, [field]: value }));
        setOrigins((prev) => ({ ...prev, [field]: 'manual' }));
        if (field === 'topics' && topicList.length > 0 && value !== String(topicList.length)) setTopicList([]);
      },
      clear(field) {
        setInputs((prev) => ({ ...prev, [field]: '' }));
        setOrigins((prev) => ({ ...prev, [field]: 'manual' }));
        if (field === 'topics') setTopicList([]);
      },
      toggleAnomaly(type) {
        setAnomalyCounts((prev) => {
          const next = { ...prev };
          if ((next[type] || 0) > 0) delete next[type]; else next[type] = 1;
          return next;
        });
        setAnomalySource('manual');
      },
      incAnomaly(type) {
        setAnomalyCounts((prev) => ({ ...prev, [type]: Math.min(99, (prev[type] || 0) + 1) }));
        setAnomalySource('manual');
      },
      decAnomaly(type) {
        setAnomalyCounts((prev) => {
          const next = { ...prev }; const cur = next[type] || 0;
          if (cur <= 1) delete next[type]; else next[type] = cur - 1;
          return next;
        });
        setAnomalySource('manual');
      },
      toggleReviewed() { setReviewed((v) => !v); setAnomalySource('manual'); },
      setImportText(value) { setImportText(value); },
      clearImport() { setImportText(''); setImportMsg(null); },
      async doImport() {
        const trimmed = importText.trim();
        if (trimmed === '') { setImportMsg({ ok: false, text: t('io.err.EMPTY') }); return; }
        const imp = engine.parseImport(trimmed);
        if (!imp.ok) {
          let msg = t('io.err.' + imp.error, { schema: engine.SCHEMA });
          if (imp.error === 'SCHEMA' && imp.found) msg += ' [' + imp.found + ']';
          setImportMsg({ ok: false, text: msg });
          return;
        }
        if (imp.mode) setMode(imp.mode);
        const impSig = imp.signals;
        const newInputs = { ...inputs };
        const newOrigins = { ...origins };
        let newReviewed = reviewed;
        let newAnomalySource = anomalySource;
        if (impSig.context.source !== 'unknown') {
          newInputs.contextPercent = String(impSig.context.percent);
          newOrigins.contextPercent = impSig.context.source === 'estimate' ? 'estimate' : 'imported';
        }
        if (impSig.turns.source !== 'unknown') {
          newInputs.turns = String(impSig.turns.value);
          newOrigins.turns = impSig.turns.source === 'estimate' ? 'estimate' : 'imported';
        }
        if (impSig.topics.source !== 'unknown') {
          newInputs.topics = String(impSig.topics.value);
          newOrigins.topics = impSig.topics.source === 'estimate' ? 'estimate' : 'imported';
          setTopicList(impSig.topics.list || []);
        }
        if (imp.changed.indexOf('anomalies') !== -1) {
          const counts = {};
          for (const it of impSig.anomalies.items) counts[it.type] = it.count;
          setAnomalyCounts(counts);
          newReviewed = impSig.anomalies.reviewed;
          newAnomalySource = impSig.anomalies.source === 'estimate' ? 'estimate' : 'imported';
          setReviewed(newReviewed);
          setAnomalySource(newAnomalySource);
        }
        setInputs(newInputs); setOrigins(newOrigins);
        const fields = imp.changed.map((k) => t('io.field.' + k)).join(lang === 'en' ? ', ' : '、');
        const modeNote = imp.mode ? t('io.modeApplied', { mode: pickLang(engine.MODES[imp.mode], lang) }) : '';
        let text = t('io.imported', { fields, modeNote });
        if (imp.warnings && imp.warnings.length > 0) text += t('io.warnSuffix');
        setImportMsg({ ok: true, text });
      },
      async copyDetection() {
        const epoch = copyEpoch.current;
        const doc = engine.buildExportDoc(result, { createdAt: new Date().toISOString(), sessionId: auto.sessionId || '', title: auto.title || '' });
        const r = await engine.copyText(JSON.stringify(doc, null, 2));
        if (epoch !== copyEpoch.current) return;
        setCopyDetection({ status: r.ok ? 'copied' : 'failed' });
      },
      memo(key, value) { setMemo((prev) => ({ ...prev, [key]: value })); },
      async copyHandoff() {
        const epoch = copyEpoch.current;
        setCopyState({ status: 'copying', pending: 0 });
        const fresh = engine.buildHandoff(result, { lang, title: memoTitle, sessionId: auto.sessionId || '', memo: effectiveMemo, now: new Date() });
        const r = await engine.copyText(fresh);
        if (epoch !== copyEpoch.current) return;
        if (r.ok) setCopyState({ status: 'copied', pending: pendingCount });
        else setCopyState({ status: 'failed', pending: 0 });
      },
    };

    const sessTitle = auto.title || t('handoff.untitled');
    const shortId = auto.sessionId ? (auto.sessionId.length > 22 ? auto.sessionId.slice(0, 8) + '…' + auto.sessionId.slice(-4) : auto.sessionId) : '';

    return h('div', { className: 'cv-root', 'data-level': result.level.key, lang: lang === 'en' ? 'en' : 'zh' },
      h('style', null, STYLES),
      h('div', { className: 'cv-inner' },
        h('header', { className: 'cv-header' },
          h('div', { className: 'cv-title-wrap' },
            h('div', { className: 'cv-app-icon' }, h(AppGlyph, { size: 26 })),
            h('div', { className: 'cv-heading' },
              h('h1', { className: 'cv-h1' }, t('app.title')),
              h('p', { className: 'cv-sub' }, t('app.subtitle'))
            )
          ),
          h('div', { className: 'cv-toolbar' },
            h('div', { className: 'cv-segmented', role: 'group', 'aria-label': t('mode.label') },
              engine.MODE_KEYS.map((k) => {
                const m = engine.MODES[k]; const active = mode === k;
                return h('button', { key: k, type: 'button', className: 'cv-seg-btn' + (active ? ' is-active' : ''), 'aria-pressed': active, title: pickDesc(m, lang), onClick: () => setMode(k) }, pickLang(m, lang));
              })
            ),
            h('span', { className: 'cv-local-chip', title: t('app.localTitle') }, h(IconLock, { size: 13 }), h('span', null, t('app.localChip')))
          )
        ),
        h('div', { className: 'cv-session', 'aria-label': t('header.sessionAria'), 'aria-live': 'off' },
          h('span', { className: 'cv-session-kicker' }, t('header.session')),
          auto.sessionId ? h('span', { className: 'cv-session-title', title: sessTitle }, sessTitle) : h('span', { className: 'cv-session-title is-empty' }, t('header.noSession')),
          auto.sessionId ? h('code', { className: 'cv-session-id', title: auto.sessionId }, shortId) : null
        ),
        h('div', { className: 'cv-grid' },
          h(GaugeCard, { result, animated, reduced, t, lang }),
          h(BreakdownCard, { result, t, lang }),
          h(AdviceCard, { result, t, lang }),
          h(DataCard, { auto, result, inputs, errors, reviewed, anomalyCounts, importText, importMsg, copyDetection, actions, t, lang })
        ),
        h(HandoffCard, { memo, memoText, copyState, pending: pendingCount, actions, t, lang }),
        h('footer', { className: 'cv-footer' }, h(IconLock, { size: 12 }), h('span', null, t('footer.privacy')))
      )
    );
  }

  // ———————————————————————————————————————————————— styles

  const STYLES = `
.cv-root{
  --cv-bg:#f5f5f7; --cv-card:#ffffff; --cv-card-2:#fbfbfd;
  --cv-text:#1d1d1f; --cv-text-2:#5f5f66; --cv-text-3:#6e6e73;
  --cv-line:rgba(0,0,0,.065); --cv-line-strong:rgba(0,0,0,.13); --cv-track:rgba(0,0,0,.065);
  --cv-accent:#0071e3; --cv-accent-hover:#0077ed; --cv-accent-soft:rgba(0,113,227,.12);
  --cv-fill-1:rgba(0,0,0,.035); --cv-fill-2:rgba(0,0,0,.06); --cv-fill-3:rgba(0,0,0,.1);
  --cv-shadow:0 1px 2px rgba(0,0,0,.028),0 14px 36px rgba(0,0,0,.055);
  --cv-band-1:#30c759; --cv-band-2:#a8dc2f; --cv-band-3:#ffb800; --cv-band-4:#ff8a00; --cv-band-5:#ff3b30;
  --cv-good:#1b7a34; --cv-warn:#b25000;
  box-sizing:border-box; width:100%; height:100%; overflow-y:auto; overflow-x:hidden; position:relative;
  container-type:inline-size; container-name:cv;
  background:radial-gradient(900px 480px at 8% -8%, rgba(0,113,227,.065), transparent 62%), var(--cv-bg);
  color:var(--cv-text); font-family:-apple-system,BlinkMacSystemFont,"SF Pro Display","SF Pro Text","PingFang SC","Helvetica Neue","Segoe UI","Microsoft YaHei UI","Microsoft YaHei",sans-serif;
  font-size:15px; line-height:1.45; -webkit-font-smoothing:antialiased; text-rendering:optimizeLegibility;
}
.cv-root *{box-sizing:border-box;}
.cv-root::-webkit-scrollbar{width:10px;height:10px;}
.cv-root::-webkit-scrollbar-thumb{background:var(--cv-fill-3);border-radius:999px;border:3px solid transparent;background-clip:content-box;}
.cv-root button:focus-visible,.cv-root summary:focus-visible,.cv-root textarea:focus-visible,.cv-root a:focus-visible{outline:2px solid var(--cv-accent);outline-offset:2px;}
.cv-root[data-level="good"]{--cv-arc:#34c759;--cv-arc-from:#5ddb8b;--cv-arc-to:#1fb955;--cv-text-level:#1b7a34;--cv-soft:rgba(52,199,89,.13);--cv-glow:rgba(52,199,89,.32);}
.cv-root[data-level="mild"]{--cv-arc:#ffb300;--cv-arc-from:#ffd95a;--cv-arc-to:#ffb300;--cv-text-level:#8f5d00;--cv-soft:rgba(255,180,0,.15);--cv-glow:rgba(255,180,0,.32);}
.cv-root[data-level="attention"]{--cv-arc:#ff8a00;--cv-arc-from:#ffb347;--cv-arc-to:#ff7a00;--cv-text-level:#a24600;--cv-soft:rgba(255,138,0,.14);--cv-glow:rgba(255,138,0,.32);}
.cv-root[data-level="high"]{--cv-arc:#ff453a;--cv-arc-from:#ff8177;--cv-arc-to:#ff3b30;--cv-text-level:#bf241c;--cv-soft:rgba(255,69,58,.13);--cv-glow:rgba(255,69,58,.3);}
.cv-root[data-level="critical"]{--cv-arc:#d61f45;--cv-arc-from:#ff5c7a;--cv-arc-to:#b3122e;--cv-text-level:#8b0f29;--cv-soft:rgba(180,24,52,.13);--cv-glow:rgba(180,24,52,.3);}
.cv-root[data-level="unknown"]{--cv-arc:#8e8e93;--cv-arc-from:#c7c7cc;--cv-arc-to:#8e8e93;--cv-text-level:#5f5f66;--cv-soft:rgba(142,142,147,.14);--cv-glow:rgba(142,142,147,.25);}
body[data-ds-dark-theme] .cv-root{
  --cv-bg:#0b0b0d; --cv-card:#1c1c1e; --cv-card-2:#242426;
  --cv-text:#f5f5f7; --cv-text-2:#b4b4ba; --cv-text-3:#98989f;
  --cv-line:rgba(255,255,255,.085); --cv-line-strong:rgba(255,255,255,.16); --cv-track:rgba(255,255,255,.09);
  --cv-accent:#0a84ff; --cv-accent-hover:#2c95ff; --cv-accent-soft:rgba(10,132,255,.24);
  --cv-fill-1:rgba(255,255,255,.05); --cv-fill-2:rgba(255,255,255,.09); --cv-fill-3:rgba(255,255,255,.14);
  --cv-shadow:0 1px 1px rgba(0,0,0,.35),0 18px 44px rgba(0,0,0,.38);
  --cv-band-1:#30d158; --cv-band-2:#b6e03c; --cv-band-3:#ffd60a; --cv-band-4:#ff9f0a; --cv-band-5:#ff453a;
  --cv-good:#5ee07f; --cv-warn:#ffb340;
  background:radial-gradient(900px 480px at 8% -8%, rgba(10,132,255,.11), transparent 62%), var(--cv-bg);
}
body[data-ds-dark-theme] .cv-root[data-level="good"]{--cv-arc:#30d158;--cv-arc-from:#7df0a4;--cv-arc-to:#30d158;--cv-text-level:#5ee07f;--cv-soft:rgba(48,209,88,.16);--cv-glow:rgba(48,209,88,.35);}
body[data-ds-dark-theme] .cv-root[data-level="mild"]{--cv-arc:#ffd60a;--cv-arc-from:#ffe66d;--cv-arc-to:#ffd60a;--cv-text-level:#ffd60a;--cv-soft:rgba(255,214,10,.14);--cv-glow:rgba(255,214,10,.3);}
body[data-ds-dark-theme] .cv-root[data-level="attention"]{--cv-arc:#ff9f0a;--cv-arc-from:#ffc46b;--cv-arc-to:#ff9f0a;--cv-text-level:#ffb340;--cv-soft:rgba(255,159,10,.16);--cv-glow:rgba(255,159,10,.32);}
body[data-ds-dark-theme] .cv-root[data-level="high"]{--cv-arc:#ff453a;--cv-arc-from:#ff9a8f;--cv-arc-to:#ff453a;--cv-text-level:#ff8177;--cv-soft:rgba(255,69,58,.17);--cv-glow:rgba(255,69,58,.35);}
body[data-ds-dark-theme] .cv-root[data-level="critical"]{--cv-arc:#ff375f;--cv-arc-from:#ff7a9c;--cv-arc-to:#ff2d55;--cv-text-level:#ff7a9c;--cv-soft:rgba(255,55,95,.19);--cv-glow:rgba(255,55,95,.35);}
body[data-ds-dark-theme] .cv-root[data-level="unknown"]{--cv-arc:#8e8e93;--cv-arc-from:#98989d;--cv-arc-to:#636366;--cv-text-level:#b4b4ba;--cv-soft:rgba(142,142,147,.2);--cv-glow:rgba(142,142,147,.25);}
.cv-inner{max-width:1120px;margin:0 auto;padding:clamp(20px,3vw,34px) clamp(16px,3vw,36px) 44px;display:flex;flex-direction:column;gap:clamp(14px,1.8vw,20px);}
.cv-header{display:flex;align-items:flex-start;justify-content:space-between;gap:14px 24px;flex-wrap:wrap;padding:4px 4px 0;}
.cv-title-wrap{display:flex;align-items:center;gap:14px;min-width:0;}
.cv-app-icon{width:46px;height:46px;border-radius:14px;display:flex;align-items:center;justify-content:center;background:linear-gradient(145deg,#0a84ff,#0051c7);box-shadow:0 8px 20px rgba(0,113,227,.28),inset 0 1px 0 rgba(255,255,255,.35);color:#fff;flex:0 0 auto;}
.cv-heading{min-width:0;}
.cv-h1{margin:0;font-size:clamp(24px,2.6vw,30px);line-height:1.15;font-weight:700;letter-spacing:-.025em;color:var(--cv-text);}
.cv-sub{margin:5px 0 0;font-size:14px;color:var(--cv-text-2);line-height:1.45;}
.cv-toolbar{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding-top:6px;}
.cv-segmented{display:inline-flex;padding:3px;border-radius:14px;background:var(--cv-fill-2);gap:2px;}
.cv-seg-btn{appearance:none;border:0;background:transparent;color:var(--cv-text-2);font:inherit;font-size:13px;font-weight:600;padding:8px 16px;min-height:38px;border-radius:11px;cursor:pointer;transition:background .22s ease,color .22s ease,box-shadow .22s ease;letter-spacing:.01em;}
.cv-seg-btn:hover{color:var(--cv-text);}
.cv-seg-btn.is-active{background:var(--cv-card);color:var(--cv-text);box-shadow:0 1px 3px rgba(0,0,0,.14),0 0 0 .5px rgba(0,0,0,.04);}
body[data-ds-dark-theme] .cv-seg-btn.is-active{background:#48484a;box-shadow:0 1px 3px rgba(0,0,0,.35);}
.cv-local-chip{display:inline-flex;align-items:center;gap:6px;font-size:12.5px;font-weight:600;color:var(--cv-text-2);background:var(--cv-fill-1);border:1px solid var(--cv-line);padding:7px 12px;border-radius:999px;white-space:nowrap;}
.cv-session{display:flex;align-items:center;flex-wrap:wrap;gap:6px 10px;padding:0 6px;margin-top:-4px;font-size:13px;color:var(--cv-text-2);min-height:22px;}
.cv-session-kicker{font-weight:600;color:var(--cv-text-3);font-size:12px;letter-spacing:.03em;}
.cv-session-title{color:var(--cv-text);font-weight:600;max-width:min(62ch,100%);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.cv-session-title.is-empty{font-weight:500;color:var(--cv-text-2);}
.cv-session-id{font-family:ui-monospace,"SF Mono",Menlo,Consolas,monospace;font-size:11.5px;color:var(--cv-text-3);background:var(--cv-fill-1);padding:2px 7px;border-radius:6px;}
.cv-grid{display:grid;grid-template-columns:minmax(0,.94fr) minmax(0,1.06fr);grid-template-areas:"gauge breakdown" "advice data";gap:clamp(14px,1.8vw,20px);align-items:start;}
.cv-gauge-card{grid-area:gauge;}.cv-breakdown-card{grid-area:breakdown;}.cv-advice-card{grid-area:advice;}.cv-data-card{grid-area:data;}
.cv-card{background:var(--cv-card);border:1px solid var(--cv-line);border-radius:26px;padding:clamp(18px,2.4vw,28px);box-shadow:var(--cv-shadow);position:relative;min-width:0;}
.cv-card-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:8px;}
.cv-eyebrow{font-size:12px;font-weight:600;letter-spacing:.08em;color:var(--cv-text-3);text-transform:uppercase;margin-bottom:4px;}
.cv-card-title{margin:0;font-size:19px;font-weight:700;letter-spacing:-.015em;color:var(--cv-text);line-height:1.25;}
.cv-card-meta{font-size:12.5px;font-weight:600;color:var(--cv-text-3);white-space:nowrap;padding-top:3px;font-variant-numeric:tabular-nums;}
.cv-mode-tag{font-size:12px;font-weight:600;color:var(--cv-text-2);background:var(--cv-fill-1);padding:5px 10px;border-radius:999px;white-space:nowrap;border:1px solid var(--cv-line);}
.cv-gauge-card{overflow:hidden;}
.cv-gauge-card::before{content:"";position:absolute;inset:-45% -20% auto;height:72%;background:radial-gradient(closest-side,var(--cv-soft),transparent);opacity:.75;pointer-events:none;}
.cv-gauge-card>*{position:relative;}
.cv-gauge-stage{container-type:inline-size;width:min(100%,388px);margin:2px auto 0;}
.cv-gauge-wrap{width:100%;}
.cv-gauge-svg{display:block;width:100%;height:auto;overflow:visible;}
.cv-gauge-progress{transition:stroke-dasharray .95s cubic-bezier(.22,1,.36,1);}
.cv-needle{transform-box:view-box;transform-origin:170px 176px;will-change:transform;}
.cv-readout{display:flex;justify-content:center;align-items:baseline;gap:5px;margin-top:-4px;line-height:1;}
.cv-score-num{font-size:clamp(54px,20cqw,76px);font-weight:700;letter-spacing:-.045em;color:var(--cv-text);font-variant-numeric:tabular-nums;line-height:1;}
.cv-score-unit{font-size:15px;font-weight:600;color:var(--cv-text-3);letter-spacing:-.01em;}
.cv-chips{display:flex;justify-content:center;align-items:center;gap:8px;flex-wrap:wrap;margin-top:15px;}
.cv-chip{display:inline-flex;align-items:center;gap:6px;font-size:13px;font-weight:600;padding:6px 12px;border-radius:999px;white-space:nowrap;font-variant-numeric:tabular-nums;}
.cv-level-chip{background:var(--cv-soft);color:var(--cv-text-level);transition:background .3s ease,color .3s ease;}
.cv-level-dot{width:8px;height:8px;border-radius:50%;background:var(--cv-arc);box-shadow:0 0 0 3px var(--cv-soft);}
.cv-conf-chip{background:var(--cv-fill-1);color:var(--cv-text-2);}
.cv-gauge-advice{text-align:center;margin:13px auto 0;font-size:15px;font-weight:500;color:var(--cv-text);max-width:30ch;line-height:1.5;}
.cv-legend{display:flex;justify-content:center;gap:4px;flex-wrap:wrap;margin-top:15px;}
.cv-legend-item{display:inline-flex;align-items:center;gap:5px;font-size:11.5px;font-weight:600;color:var(--cv-text-3);padding:3px 7px;border-radius:999px;transition:background .25s ease,color .25s ease;white-space:nowrap;}
.cv-legend-item.is-active{background:var(--cv-soft);color:var(--cv-text-level);}
.cv-legend-dot{width:6px;height:6px;border-radius:50%;display:inline-block;}
.cv-legend-dot[data-lv="good"]{background:#34c759;}
.cv-legend-dot[data-lv="mild"]{background:#ffcc00;}
.cv-legend-dot[data-lv="attention"]{background:#ff9500;}
.cv-legend-dot[data-lv="high"]{background:#ff453a;}
.cv-legend-dot[data-lv="critical"]{background:#2c2c2e;}
body[data-ds-dark-theme] .cv-legend-dot[data-lv="critical"]{background:#a1a1a6;}
.cv-gauge-note{margin:12px 0 0;text-align:center;font-size:11.5px;color:var(--cv-text-3);line-height:1.45;}
.cv-bars{display:flex;flex-direction:column;gap:18px;margin-top:14px;}
.cv-bar-head{display:flex;align-items:baseline;justify-content:space-between;gap:12px;margin-bottom:8px;}
.cv-bar-name{display:flex;align-items:center;gap:8px;font-size:14.5px;font-weight:600;color:var(--cv-text);min-width:0;}
.cv-bar-icon{width:8px;height:8px;border-radius:50%;flex:0 0 auto;}
.cv-bar-icon.ctx{background:#0a84ff;}.cv-bar-icon.anom{background:#ff9f0a;}.cv-bar-icon.cplx{background:#5e5ce6;}
.cv-bar-val{font-variant-numeric:tabular-nums;white-space:nowrap;}
.cv-pts{font-size:19px;font-weight:700;letter-spacing:-.02em;color:var(--cv-text);}
.cv-pts-max{font-size:12.5px;font-weight:600;color:var(--cv-text-3);}
.cv-bar-track{height:8px;border-radius:999px;background:var(--cv-track);overflow:hidden;position:relative;}
.cv-bar-fill{height:100%;border-radius:999px;transition:width .85s cubic-bezier(.22,1,.36,1);}
.cv-bar-fill.ctx{background:linear-gradient(90deg,#0a84ff,#64d2ff);}
.cv-bar-fill.anom{background:linear-gradient(90deg,#ff9f0a,#ff453a);}
.cv-bar-fill.cplx{background:linear-gradient(90deg,#5e5ce6,#bf5af2);}
.cv-bar-sub{display:flex;justify-content:space-between;gap:8px;margin-top:7px;font-size:12.5px;color:var(--cv-text-2);line-height:1.45;flex-wrap:wrap;}
.cv-bar-note{display:inline-flex;align-items:center;gap:5px;margin-top:6px;font-size:11.5px;font-weight:600;color:var(--cv-text-level);background:var(--cv-soft);padding:3px 9px;border-radius:9px;}
.cv-source{display:inline-flex;align-items:center;gap:5px;font-size:11px;font-weight:600;padding:2px 8px;border-radius:999px;white-space:nowrap;color:var(--cv-text-2);background:var(--cv-fill-1);border:1px solid var(--cv-line);line-height:1.55;}
.cv-source::before{content:"";width:5px;height:5px;border-radius:50%;background:var(--cv-text-3);flex:0 0 auto;}
.cv-source-live{color:#0a66c8;background:rgba(10,132,255,.1);border-color:rgba(10,132,255,.16);}
.cv-source-live::before{background:#0a84ff;}
.cv-source-manual::before{background:#ff9f0a;}
.cv-source-estimate::before{background:#bf5af2;}
.cv-source-imported::before{background:#30d158;}
.cv-source-reviewed{color:var(--cv-good);background:rgba(52,199,89,.11);border-color:rgba(52,199,89,.2);}
.cv-source-reviewed::before{background:#34c759;}
.cv-source-unknown::before{background:#8e8e93;}
.cv-source-none::before{background:#ff9f0a;}
body[data-ds-dark-theme] .cv-source-live{color:#64b5ff;background:rgba(10,132,255,.16);border-color:rgba(10,132,255,.26);}
.cv-confidence{margin-top:22px;padding-top:18px;border-top:1px solid var(--cv-line);}
.cv-conf-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap;}
.cv-conf-title{font-size:13px;font-weight:600;color:var(--cv-text-2);}
.cv-conf-val{font-size:19px;font-weight:700;letter-spacing:-.02em;color:var(--cv-text);font-variant-numeric:tabular-nums;margin-left:auto;}
.cv-conf-chip{font-size:11.5px;font-weight:700;padding:2px 8px;border-radius:999px;background:var(--cv-fill-2);color:var(--cv-text-2);}
.cv-conf-track{height:6px;border-radius:999px;background:var(--cv-track);overflow:hidden;margin-top:9px;}
.cv-conf-fill{height:100%;border-radius:999px;background:linear-gradient(90deg,#34c759,#0a84ff);transition:width .85s cubic-bezier(.22,1,.36,1);}
.cv-conf-note{margin:9px 0 0;font-size:12px;line-height:1.55;color:var(--cv-text-3);}
.cv-advice-card .cv-card-head{margin-bottom:12px;}
.cv-alerts{display:flex;flex-direction:column;gap:8px;list-style:none;margin:0 0 15px;padding:0;}
.cv-alert{display:flex;align-items:flex-start;gap:9px;font-size:13px;line-height:1.5;font-weight:500;padding:10px 12px;border-radius:14px;background:var(--cv-fill-1);color:var(--cv-text);}
.cv-alert-icon{flex:0 0 auto;margin-top:1px;display:inline-flex;}
.cv-alert-info{background:rgba(10,132,255,.09);}
.cv-alert-info .cv-alert-icon{color:#0a7cf0;}
body[data-ds-dark-theme] .cv-alert-info{background:rgba(10,132,255,.15);}
body[data-ds-dark-theme] .cv-alert-info .cv-alert-icon{color:#64b5ff;}
.cv-alert-warn{background:rgba(255,159,10,.11);}
.cv-alert-warn .cv-alert-icon{color:#d97706;}
body[data-ds-dark-theme] .cv-alert-warn{background:rgba(255,159,10,.14);}
body[data-ds-dark-theme] .cv-alert-warn .cv-alert-icon{color:#ffb340;}
.cv-alert-high{background:rgba(255,69,58,.1);}
.cv-alert-high .cv-alert-icon{color:#de3429;}
body[data-ds-dark-theme] .cv-alert-high{background:rgba(255,69,58,.16);}
body[data-ds-dark-theme] .cv-alert-high .cv-alert-icon{color:#ff8177;}
.cv-alert-critical{background:rgba(180,24,52,.1);}
.cv-alert-critical .cv-alert-icon{color:#b3122e;}
body[data-ds-dark-theme] .cv-alert-critical{background:rgba(255,55,95,.17);}
body[data-ds-dark-theme] .cv-alert-critical .cv-alert-icon{color:#ff7a9c;}
.cv-suggestions{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:11px;}
.cv-sugg{display:flex;align-items:flex-start;gap:10px;}
.cv-sugg-index{flex:0 0 auto;width:22px;height:22px;border-radius:50%;background:var(--cv-fill-2);color:var(--cv-text-2);font-size:11.5px;font-weight:700;display:inline-flex;align-items:center;justify-content:center;margin-top:1px;font-variant-numeric:tabular-nums;}
.cv-sugg p{margin:0;font-size:13.5px;line-height:1.6;color:var(--cv-text);}
.cv-quick{margin-top:18px;padding:14px 16px;border-radius:18px;background:var(--cv-fill-1);border:1px solid var(--cv-line);}
.cv-quick-head{display:flex;align-items:center;gap:7px;font-size:13px;font-weight:700;color:var(--cv-text);margin-bottom:5px;}
.cv-quick-head svg{color:var(--cv-accent);flex:0 0 auto;}
.cv-quick-desc{margin:0;font-size:12.5px;line-height:1.55;color:var(--cv-text-2);}
.cv-phrases{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 14px;margin:10px 0 8px;}
.cv-phrase{font:inherit;font-size:13px;font-weight:700;padding:0;border:0;border-radius:0;background:none;color:var(--cv-text);box-shadow:none;quotes:"「" "」" "『" "』";}
.cv-quick-note{margin:0;font-size:12px;line-height:1.55;color:var(--cv-text-3);}
.cv-data-card .cv-card-head{margin-bottom:14px;align-items:baseline;}
.cv-data-group{padding:2px 0;}
.cv-data-top{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;}
.cv-label{font-size:14px;font-weight:700;color:var(--cv-text);letter-spacing:-.005em;}
.cv-data-live{margin-top:6px;font-size:13px;line-height:1.5;color:var(--cv-text-2);}
.cv-data-sub{margin-top:4px;font-size:12px;line-height:1.5;color:var(--cv-text-3);}
.cv-input-line{display:flex;align-items:center;gap:9px;margin-top:9px;flex-wrap:wrap;}
.cv-input-label{font-size:12.5px;font-weight:600;color:var(--cv-text-2);}
.cv-input-box{display:inline-flex;align-items:center;position:relative;}
.cv-input{appearance:textfield;-moz-appearance:textfield;width:96px;height:40px;border-radius:11px;border:1px solid var(--cv-line-strong);background:var(--cv-card);color:var(--cv-text);padding:0 11px;font:inherit;font-size:14px;font-weight:600;font-variant-numeric:tabular-nums;transition:border-color .18s ease,box-shadow .18s ease;text-align:left;}
.cv-input::placeholder{color:var(--cv-text-3);font-weight:500;opacity:.8;}
.cv-input:focus{outline:none;border-color:var(--cv-accent);box-shadow:0 0 0 3px var(--cv-accent-soft);}
.cv-input[aria-invalid="true"]{border-color:#ff3b30;box-shadow:0 0 0 3px rgba(255,59,48,.13);}
.cv-input::-webkit-inner-spin-button,.cv-input::-webkit-outer-spin-button{-webkit-appearance:none;margin:0;}
.cv-input.has-unit{padding-right:28px;}
.cv-unit{position:absolute;right:11px;font-size:12.5px;font-weight:600;color:var(--cv-text-3);pointer-events:none;}
.cv-link{appearance:none;border:0;background:transparent;padding:6px 9px;border-radius:8px;font:inherit;font-size:12.5px;font-weight:600;color:var(--cv-accent);cursor:pointer;min-height:40px;}
.cv-link:hover{background:var(--cv-accent-soft);}
.cv-input-error{font-size:12px;font-weight:500;color:#d70015;margin-top:5px;}
body[data-ds-dark-theme] .cv-input-error{color:#ff8177;}
.cv-divider{height:1px;background:var(--cv-line);margin:16px 0;}
.cv-data-hint{margin:5px 0 0;font-size:12.5px;line-height:1.55;color:var(--cv-text-3);}
.cv-anomaly-list{display:flex;flex-direction:column;gap:7px;margin-top:10px;}
.cv-anomaly{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:3px 8px 3px 4px;border-radius:14px;background:var(--cv-fill-1);border:1px solid transparent;transition:background .2s ease,border-color .2s ease;min-height:50px;}
.cv-anomaly.is-active{background:rgba(255,159,10,.11);border-color:rgba(255,159,10,.18);}
body[data-ds-dark-theme] .cv-anomaly.is-active{background:rgba(255,159,10,.14);border-color:rgba(255,159,10,.22);}
.cv-anomaly-toggle{appearance:none;border:0;background:transparent;font:inherit;font-size:13.5px;font-weight:500;color:var(--cv-text);display:flex;align-items:center;gap:9px;flex:1;min-width:0;padding:10px 6px;border-radius:10px;cursor:pointer;text-align:left;min-height:44px;}
.cv-check{width:19px;height:19px;border-radius:50%;border:1.5px solid var(--cv-line-strong);background:var(--cv-card);display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto;color:#fff;transition:background .18s ease,border-color .18s ease;}
.cv-check-square{border-radius:6px;}
.cv-anomaly.is-active .cv-check,.cv-check.is-on{background:#ff9f0a;border-color:#ff9f0a;}
.cv-anomaly-label{line-height:1.35;}
.cv-stepper{display:inline-flex;align-items:center;gap:2px;flex:0 0 auto;background:var(--cv-card);border:1px solid var(--cv-line);border-radius:999px;padding:2px;box-shadow:0 1px 2px rgba(0,0,0,.04);}
.cv-step-btn{appearance:none;border:0;background:transparent;width:36px;height:36px;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;color:var(--cv-text-2);cursor:pointer;transition:background .15s ease,color .15s ease;}
.cv-step-btn:hover{background:var(--cv-fill-2);color:var(--cv-text);}
.cv-step-btn:active{transform:scale(.94);}
.cv-step-count{min-width:20px;text-align:center;font-size:12.5px;font-weight:700;color:var(--cv-text);font-variant-numeric:tabular-nums;}
.cv-reviewed{appearance:none;display:flex;align-items:center;gap:9px;width:100%;margin-top:8px;padding:8px 10px;border-radius:12px;border:1px dashed var(--cv-line-strong);background:transparent;font:inherit;font-size:12.5px;font-weight:500;color:var(--cv-text-2);cursor:pointer;text-align:left;min-height:44px;transition:background .18s ease,border-color .18s ease,color .18s ease;}
.cv-reviewed:hover{background:var(--cv-fill-1);}
.cv-reviewed.is-on{border-style:solid;border-color:rgba(52,199,89,.35);background:rgba(52,199,89,.09);color:var(--cv-text);}
.cv-reviewed.is-on .cv-check{background:#34c759;border-color:#34c759;}
.cv-io-head{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;}
.cv-btn{appearance:none;border:0;border-radius:999px;font:inherit;font-weight:600;font-size:13.5px;padding:8px 16px;min-height:40px;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:7px;transition:background .18s ease,opacity .18s ease,transform .12s ease,box-shadow .18s ease;white-space:nowrap;line-height:1.2;}
.cv-btn:active{transform:scale(.975);}
.cv-btn:disabled{opacity:.45;cursor:default;pointer-events:none;}
.cv-btn-primary{background:var(--cv-accent);color:#fff;box-shadow:0 4px 14px rgba(0,113,227,.25);}
.cv-btn-primary:hover{background:var(--cv-accent-hover);}
.cv-btn-ghost{background:var(--cv-fill-2);color:var(--cv-text);}
.cv-btn-ghost:hover{background:var(--cv-fill-3);}
.cv-btn-sm{font-size:12.5px;padding:8px 14px;min-height:40px;}
.cv-import-area{display:block;width:100%;margin-top:10px;border-radius:15px;border:1px solid var(--cv-line-strong);background:var(--cv-card);color:var(--cv-text);padding:11px 13px;font:inherit;font-size:13px;line-height:1.5;resize:vertical;min-height:66px;transition:border-color .18s ease,box-shadow .18s ease;}
.cv-import-area::placeholder{color:var(--cv-text-3);}
.cv-import-area:focus{outline:none;border-color:var(--cv-accent);box-shadow:0 0 0 3px var(--cv-accent-soft);}
.cv-io-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:10px;}
.cv-import-msg{font-size:12.5px;font-weight:600;line-height:1.45;color:var(--cv-text-2);min-width:0;flex:1 1 160px;}
.cv-import-msg[data-ok="true"]{color:var(--cv-good);}
.cv-import-msg[data-ok="false"]{color:#d70015;}
body[data-ds-dark-theme] .cv-import-msg[data-ok="false"]{color:#ff8177;}
.cv-io-note{margin:8px 0 0;font-size:12px;line-height:1.5;color:var(--cv-text-3);}
.cv-handoff-card{padding:clamp(20px,2.6vw,30px);}
.cv-handoff-head{display:flex;align-items:flex-start;justify-content:space-between;gap:14px 20px;flex-wrap:wrap;margin-bottom:18px;}
.cv-handoff-heading{max-width:62ch;}
.cv-handoff-sub{margin:6px 0 0;font-size:13px;line-height:1.6;color:var(--cv-text-2);}
.cv-handoff-cta{display:flex;flex-direction:column;align-items:flex-end;gap:6px;}
.cv-handoff-cta .cv-btn{font-size:14px;padding:10px 20px;min-height:44px;}
.cv-copy-status{font-size:12.5px;font-weight:600;color:var(--cv-text-2);min-height:18px;text-align:right;max-width:36ch;line-height:1.45;}
.cv-copy-status[data-status="copied"]{color:var(--cv-good);}
.cv-copy-status[data-status="failed"]{color:#d70015;}
body[data-ds-dark-theme] .cv-copy-status[data-status="failed"]{color:#ff8177;}
.cv-handoff-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px 16px;}
.cv-field{display:flex;flex-direction:column;gap:6px;min-width:0;}
.cv-field.span-2{grid-column:1/-1;}
.cv-field-label{font-size:12.5px;font-weight:700;color:var(--cv-text-2);letter-spacing:.005em;}
.cv-field-ta{display:block;width:100%;border-radius:14px;border:1px solid var(--cv-line);background:var(--cv-fill-1);color:var(--cv-text);padding:10px 12px;font:inherit;font-size:13.5px;line-height:1.55;resize:vertical;min-height:62px;transition:border-color .18s ease,box-shadow .18s ease,background .18s ease;}
.cv-field-ta::placeholder{color:var(--cv-text-3);}
.cv-field-ta:focus{outline:none;background:var(--cv-card);border-color:var(--cv-accent);box-shadow:0 0 0 3px var(--cv-accent-soft);}
.cv-handoff-auto{margin:14px 0 0;font-size:12px;line-height:1.55;color:var(--cv-text-3);display:flex;align-items:flex-start;gap:6px;}
.cv-handoff-auto svg{flex:0 0 auto;margin-top:2px;}
.cv-handoff-more{margin-top:14px;border-top:1px solid var(--cv-line);padding-top:12px;}
.cv-handoff-more summary{cursor:pointer;font-size:12.5px;font-weight:600;color:var(--cv-text-2);list-style:none;display:flex;align-items:center;gap:7px;min-height:40px;padding:4px 0;user-select:none;}
.cv-handoff-more summary::-webkit-details-marker{display:none;}
.cv-handoff-more summary::before{content:"＋";font-weight:600;color:var(--cv-text-3);font-size:13px;width:14px;text-align:center;}
.cv-handoff-more[open] summary::before{content:"−";}
.cv-handoff-more-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px 16px;margin-top:12px;}
.cv-handoff-preview{margin-top:14px;border-top:1px solid var(--cv-line);padding-top:12px;}
.cv-handoff-preview summary{cursor:pointer;font-size:12.5px;font-weight:600;color:var(--cv-text-2);min-height:40px;padding:4px 0;display:flex;align-items:center;user-select:none;}
.cv-preview-area{display:block;width:100%;margin-top:10px;border-radius:14px;border:1px solid var(--cv-line);background:var(--cv-fill-1);color:var(--cv-text-2);padding:12px 14px;font-family:ui-monospace,"SF Mono",Menlo,Consolas,monospace;font-size:12px;line-height:1.6;resize:vertical;min-height:180px;white-space:pre;}
.cv-footer{display:flex;align-items:center;justify-content:center;gap:7px;font-size:12px;color:var(--cv-text-3);text-align:center;flex-wrap:wrap;padding:2px 0 6px;}
.cv-crash{display:flex;align-items:center;justify-content:center;padding:32px 16px;box-sizing:border-box;}
.cv-crash-card{width:100%;max-width:620px;background:var(--cv-card);border:1px solid var(--cv-line);border-radius:22px;padding:24px;box-shadow:var(--cv-shadow);color:var(--cv-text);}
.cv-crash-card h1{margin:0 0 8px;font-size:20px;line-height:1.35;font-weight:700;}
.cv-crash-card p{margin:0 0 12px;color:var(--cv-text-2);font-size:14px;line-height:1.65;}
.cv-crash-card code{display:block;padding:12px;border-radius:12px;background:var(--cv-fill-1);border:1px solid var(--cv-line);color:var(--cv-text);white-space:pre-wrap;word-break:break-word;font-family:ui-monospace,"SF Mono",Menlo,Consolas,monospace;font-size:12px;line-height:1.6;}
.cv-crash-card .cv-crash-hint{margin:12px 0 0;font-size:12px;color:var(--cv-text-3);}
body[data-ds-dark-theme] .cv-app-icon{background:linear-gradient(145deg,#0a84ff,#0a5bd0);box-shadow:0 8px 20px rgba(0,0,0,.4),inset 0 1px 0 rgba(255,255,255,.3);}
body[data-ds-dark-theme] .cv-btn-primary{box-shadow:0 4px 16px rgba(10,132,255,.3);}
@container cv (max-width:880px){
  .cv-grid{grid-template-columns:minmax(0,1fr);grid-template-areas:"gauge" "breakdown" "advice" "data";}
}
@container cv (max-width:620px){
  .cv-inner{padding:16px 12px 32px;gap:14px;}
  .cv-card{border-radius:22px;padding:18px 16px;}
  .cv-handoff-card{padding:18px 16px;}
  .cv-header{gap:12px;}
  .cv-app-icon{width:40px;height:40px;border-radius:12px;}
  .cv-toolbar{width:100%;justify-content:space-between;padding-top:0;gap:8px;}
  .cv-local-chip{font-size:11.5px;padding:6px 10px;}
  .cv-seg-btn{padding:9px 14px;min-height:42px;}
  .cv-handoff-grid,.cv-handoff-more-grid{grid-template-columns:minmax(0,1fr);}
  .cv-field.span-2{grid-column:auto;}
  .cv-handoff-cta{width:100%;align-items:stretch;}
  .cv-handoff-cta .cv-btn{width:100%;}
  .cv-copy-status{text-align:left;max-width:none;}
  .cv-legend{gap:2px;}
  .cv-legend-item{font-size:11px;padding:3px 5px;}
  .cv-card-head{flex-wrap:wrap;}
  .cv-card-meta{white-space:normal;}
  .cv-session{padding:0 2px;}
}
@media (max-width:900px){
  .cv-grid{grid-template-columns:minmax(0,1fr);grid-template-areas:"gauge" "breakdown" "advice" "data";}
}
@media (prefers-reduced-motion:reduce){
  .cv-root *{transition-duration:.001ms !important;animation-duration:.001ms !important;}
}
`;

  // ———————————————————————————————————————————————— plugin entry

  // A slot renderer that throws is abdicated by the host slot runtime — the
  // panel would disappear without a trace. Keep a readable, localized fallback
  // so an unexpected host/runtime change is visible and reportable instead.
  class PluginErrorBoundary extends React.Component {
    constructor(props) {
      super(props);
      this.state = { message: '' };
    }
    static getDerivedStateFromError(error) {
      let message = 'Unknown error';
      try { message = error && error.message ? String(error.message) : String(error); } catch (e) { /* keep default */ }
      return { message };
    }
    componentDidCatch(error) {
      try { if (typeof console !== 'undefined' && typeof console.error === 'function') console.error('[context-vitals] render failed:', error); } catch (e) { /* ignore */ }
    }
    render() {
      if (this.state.message) {
        const t = translatorFor(this.props.lang);
        return h('div', { className: 'cv-root cv-crash', role: 'alert', lang: this.props.lang === 'en' ? 'en' : 'zh' },
          h('style', null, STYLES),
          h('div', { className: 'cv-crash-card' },
            h('h1', null, t('app.title')),
            h('p', null, t('crash.message')),
            h('code', null, this.state.message),
            h('p', { className: 'cv-crash-hint' }, t('crash.hint'))
          )
        );
      }
      return this.props.children;
    }
  }

  function apply(ctx) {
    const hostT = ctx.locale.bind(NS);
    ctx.effect(() => ctx.locale.register(NS, I18N), 'context-vitals: locale');
    ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PLUGIN_ID, locale: NS }, (props) => {
      let lang = 'zh';
      try {
        const marker = props && typeof props.t === 'function' ? props.t('_lang') : hostT('_lang');
        if (marker === 'en') lang = 'en';
      } catch (e) { lang = 'zh'; }
      return h(PluginErrorBoundary, { lang }, h(MainPanel, { ctx, lang }));
    }));
    ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
      name: 'sidebar.panellist', id: PLUGIN_ID, order: 30,
      label: () => { try { return hostT('sidebar.label'); } catch (e) { return '上下文生命体征'; } },
      locale: NS,
    }, (props) => h(SidebarIcon, { size: props && typeof props.size === 'number' ? props.size : undefined })));
  }

  return { name: 'context-vitals', inject: ['slots', 'locale'], apply, __test: { service, readAutoVitals, useAutoVitals, MainPanel, PluginErrorBoundary } };
}
