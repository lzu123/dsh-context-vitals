'use strict';
/*
 * Packaging / privacy / registration tests for the Context Vitals bundle.
 * Runs with plain Node (no browser): node --test tests/bundle.test.cjs
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const I18N = require(path.join(ROOT, 'src/i18n.cjs'));
const pkg = JSON.parse(read('package.json'));

test('i18n dictionaries are flat, non-empty and have exact key parity', () => {
  const zh = Object.keys(I18N.zh).sort();
  const en = Object.keys(I18N.en).sort();
  assert.deepEqual(zh, en);
  assert.equal(I18N.zh._lang, 'zh');
  assert.equal(I18N.en._lang, 'en');
  assert.ok(zh.length > 100);
  for (const key of zh) {
    assert.equal(typeof I18N.zh[key], 'string', key);
    assert.equal(typeof I18N.en[key], 'string', key);
    assert.ok(I18N.zh[key].trim().length > 0, 'empty zh ' + key);
    assert.ok(I18N.en[key].trim().length > 0, 'empty en ' + key);
  }
});

test('every literal t("…") key used by the client exists', () => {
  const src = read('src/client.js');
  const keys = new Set();
  const re = /\bt\(\s*'([a-zA-Z0-9_.-]+)'/g;
  let m;
  while ((m = re.exec(src)) !== null) { if (!m[1].endsWith('.')) keys.add(m[1]); }
  assert.ok(keys.size > 60);
  const missing = [...keys].filter((k) => !(k in I18N.zh) || !(k in I18N.en));
  assert.deepEqual(missing, []);
  // Dynamic families used through t(prefix + value).
  const memoKeys = ['goal', 'done', 'todo', 'preferences', 'artifacts', 'pitfalls', 'next'];
  const families = [
    'confidence.high', 'confidence.medium', 'confidence.low',
    'input.error.contextPercent', 'input.error.turns', 'input.error.topics',
    'io.err.NOT_JSON', 'io.err.SCHEMA', 'io.err.NO_DATA', 'io.err.EMPTY',
    'io.field.context', 'io.field.turns', 'io.field.topics', 'io.field.anomalies',
    ...memoKeys.map((k) => 'handoff.fields.' + k), ...memoKeys.map((k) => 'handoff.ph.' + k),
  ];
  for (const key of families) {
    assert.ok(key in I18N.en && key in I18N.zh, key);
  }
});

test('client, engine and host halves contain no network, storage or cookie APIs', () => {
  const forbidden = [
    [/\bfetch\s*\(/, 'fetch()'],
    [/XMLHttpRequest/, 'XMLHttpRequest'],
    [/WebSocket/, 'WebSocket'],
    [/EventSource/, 'EventSource'],
    [/sendBeacon/, 'sendBeacon'],
    [/localStorage/, 'localStorage'],
    [/sessionStorage/, 'sessionStorage'],
    [/indexedDB/, 'indexedDB'],
    [/document\.cookie/, 'document.cookie'],
    [/https?:\/\//, 'http(s) URL'],
    [/import\s*\(/, 'dynamic import()'],
  ];
  for (const rel of ['src/client.js', 'client.js', 'src/engine.cjs', 'index.js']) {
    const text = read(rel);
    for (const [re, label] of forbidden) assert.ok(!re.test(text), `${rel} must not use ${label}`);
    assert.ok(!/from\s+['"](node:)?(fs|http|https|net|tls|dgram|dns|child_process|worker_threads)['"]/.test(text), rel + ' must not import IO modules');
  }
  const client = read('src/client.js');
  const engineSrc = read('src/engine.cjs');
  assert.ok(!/\brequire\s*\(/.test(client), 'client source must not call require()');
  const built = read('client.js');
  assert.equal((built.match(/\brequire\s*\(/g) || []).length, 1, 'built client may only require react');
  // The only persistence-like API allowed is write-only clipboard access (in the shared engine).
  assert.match(engineSrc, /\.clipboard\.writeText/);
  assert.match(read('client.js'), /\.clipboard\.writeText/);
  assert.ok(!/readText\s*\(/.test(client + engineSrc));
  assert.ok(!/ctx\.(filesystem|fs|storage)\b/.test(client));
});

test('manifest, patch, locales, icon and docs are complete and consistent', () => {
  assert.equal(pkg.name, 'dsh-context-vitals');
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.exports['.'], './index.js');
  assert.equal(pkg.exports['./client'], './client.js');
  assert.equal(pkg.exports['./locale/*.json'], './locale/*.json');
  assert.equal(pkg.exports['./icon'], './icon.svg');
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml');
  assert.equal(pkg.dsh.client.platform, 'web');
  assert.equal(pkg.dsh.client.immediately, true);
  for (const rel of ['index.js', 'client.js', 'cordis.patch.yml', 'locale/zh.json', 'locale/en.json', 'icon.svg', 'docs/DETAIL.md', 'src/engine.cjs', 'src/i18n.cjs', 'src/client.js', 'scripts/build-client.cjs']) {
    assert.ok(fs.existsSync(path.join(ROOT, rel)), 'missing ' + rel);
    if (!rel.startsWith('scripts/')) assert.ok(pkg.files.includes(rel), 'files[] missing ' + rel);
  }
  assert.ok(pkg.files.includes('locale/*.json'));
  const patch = read('cordis.patch.yml');
  assert.match(patch, /-\s+insert:/);
  assert.match(patch, /id:\s*dsh-context-vitals\b/);
  assert.match(patch, /name:\s*['"]?dsh-context-vitals['"]?\s*$/m);
  const zh = JSON.parse(read('locale/zh.json'));
  const en = JSON.parse(read('locale/en.json'));
  for (const loc of [zh, en]) {
    assert.ok(loc.meta.title.length > 0 && loc.meta.description.length > 0);
    assert.equal(loc.meta.detail, 'docs/DETAIL.md');
  }
  assert.match(read('icon.svg'), /viewBox="0 0 36 36"/);
  const detail = read('docs/DETAIL.md');
  assert.ok(detail.length > 800);
  assert.ok(/本地/.test(detail));
  assert.ok(pkg.scripts.test.includes('tests/'));
});

test('compiled client.js registers locale, main panel and sidebar entry through the module loader', () => {
  const built = read('client.js');
  let captured = null;
  const sandbox = { window: { __ModuleLoader__: { load(cfg) { captured = cfg; } } } };
  vm.runInNewContext(built, sandbox, { filename: 'client.js' });
  assert.ok(captured, 'module loader was not called');
  assert.equal(captured.id, 'dsh-context-vitals');
  assert.equal(typeof captured.factory, 'function');
  let required = [];
  class ReactComponentStub { constructor(props) { this.props = props; this.state = {}; } }
  const ReactStub = { Component: ReactComponentStub, createElement: (...a) => a, useState: () => {}, useEffect: () => {}, useMemo: () => {}, useRef: () => ({}), useSyncExternalStore: () => {} };
  const plugin = captured.factory((name) => { required.push(name); if (name === 'react') return ReactStub; throw new Error('unexpected require ' + name); });
  assert.deepEqual(required, ['react']);
  assert.equal(plugin.name, 'context-vitals');
  assert.deepEqual([...plugin.inject], ['slots', 'locale']);
  assert.equal(typeof plugin.apply, 'function');

  const log = { locale: null, effects: [], injections: [], registrations: [] };
  const hostT = (key) => (key === '_lang' ? 'en' : key === 'sidebar.label' ? 'Context Vitals' : key);
  const ctx = {
    effect(fn, label) { log.effects.push(label); return fn(); },
    locale: {
      register(ns, dict) { log.locale = { ns, dict }; return () => {}; },
      bind(ns) { assert.equal(ns, 'dsh-context-vitals'); return hostT; },
    },
    slots: {
      inject(name, fn) { log.injections.push(name); return fn(); },
      register(reg, component) { log.registrations.push({ reg, component }); return () => {}; },
    },
  };
  plugin.apply(ctx);
  assert.equal(log.locale.ns, 'dsh-context-vitals');
  assert.equal(log.locale.dict.en._lang, 'en');
  assert.equal(log.locale.dict.zh._lang, 'zh');
  assert.equal(log.injections.length, 2);
  assert.equal(typeof log.registrations[0].component, 'function');
  assert.equal(typeof log.registrations[1].component, 'function');
  const main = log.registrations.find((r) => r.reg.name === 'main');
  const side = log.registrations.find((r) => r.reg.name === 'sidebar.panellist');
  assert.ok(main && side);
  assert.equal(main.reg.key, 'dsh-context-vitals');
  assert.equal(main.reg.locale, 'dsh-context-vitals');
  assert.equal(side.reg.id, 'dsh-context-vitals');
  assert.equal(side.reg.order, 30);
  assert.equal(side.reg.locale, 'dsh-context-vitals');
  assert.equal(side.reg.label(), 'Context Vitals');
  // The sidebar component is a pure icon renderer that works with and without a size and in both locales.
  const iconVNode = side.component({ size: 22 });
  assert.equal(typeof iconVNode[0], 'function', 'sidebar renderer returns the icon component element');
  const icon = iconVNode[0](iconVNode[1]);
  assert.equal(icon[0], 'svg');
  assert.equal(icon[1].width, 22);
  assert.equal(icon[1]['aria-hidden'], 'true');
  const iconDefaultVNode = side.component({});
  const iconDefault = iconDefaultVNode[0](iconDefaultVNode[1]);
  assert.equal(iconDefault[1].width, 20);
  // Sidebar label follows the host locale dynamically.
  let lang = 'zh';
  ctx.locale.bind = () => (key) => (key === '_lang' ? lang : key === 'sidebar.label' ? (lang === 'zh' ? '上下文生命体征' : 'Context Vitals') : key);
  // label closure captured the first binder in this fake; re-apply with a dynamic binder.
  const log2 = { reg: null };
  const ctx2 = { ...ctx, locale: { ...ctx.locale, bind: () => (key) => (key === 'sidebar.label' ? (lang === 'zh' ? '上下文生命体征' : 'Context Vitals') : key) }, slots: { inject: (n, fn) => fn(), register: (reg) => { if (reg.name === 'sidebar.panellist') log2.reg = reg; return () => {}; } } };
  plugin.apply(ctx2);
  assert.equal(log2.reg.label(), '上下文生命体征');
  lang = 'en';
  assert.equal(log2.reg.label(), 'Context Vitals');
  // The main panel is wrapped in a visible error boundary, so a renderer error
  // can never again leave the host slot runtime with an abdicated, blank entry.
  const mainVNode = main.component({ t: () => 'zh' });
  assert.equal(mainVNode[0], plugin.__test.PluginErrorBoundary);
  assert.equal(mainVNode[1].lang, 'zh');
  assert.equal(mainVNode[2][0], plugin.__test.MainPanel);
  const boundary = new plugin.__test.PluginErrorBoundary({ lang: 'en', children: 'ok' });
  assert.equal(boundary.render(), 'ok');
  boundary.state = { message: 'boom' };
  const fallback = boundary.render();
  assert.equal(fallback[0], 'div');
  const fallbackText = JSON.stringify(fallback);
  assert.ok(fallbackText.includes('boom'));
  assert.ok(fallbackText.includes('unexpected error'));
});

test('optional client services resolve via ctx.get and never use undeclared ctx properties', () => {
  const built = read('client.js');
  let captured = null;
  const sandbox = { window: { __ModuleLoader__: { load(cfg) { captured = cfg; } } } };
  vm.runInNewContext(built, sandbox, { filename: 'client.js' });
  class ReactComponentStub { constructor(props) { this.props = props; this.state = {}; } }
  const ReactStub = { Component: ReactComponentStub, createElement: (...a) => a, useState: () => {}, useEffect: () => {}, useMemo: () => {}, useRef: () => ({}), useSyncExternalStore: () => {} };
  const plugin = captured.factory((name) => { if (name === 'react') return ReactStub; throw new Error('unexpected require ' + name); });
  const { service, readAutoVitals } = plugin.__test;
  assert.equal(typeof service, 'function');
  assert.equal(typeof readAutoVitals, 'function');

  // A Cordis client ctx throws on `ctx.sessions` / `ctx.uiWorkspace` unless the
  // service was declared in inject. Only ctx.get() is legal for optional reads.
  const src = read('src/client.js');
  assert.ok(!/ctx\.(sessions|uiWorkspace)\b/.test(src), 'client must not read undeclared ctx.sessions / ctx.uiWorkspace directly');
  const list = {
    getSnapshot: () => ({ ids: ['s1'], byId: { s1: { title: '真实会话', projectionValues: {
      contextPressure: { projectedTokens: 82000, contextWindow: 100000 },
      sessionStats: { turns: 7 }, contextBreakdown: { systemTokens: 10, toolsTokens: 20, messageTokens: 30 },
    } } } }),
    subscribe: () => () => {},
  };
  const sessions = { list, retain: () => ({ ready: Promise.resolve(), release() {} }) };
  const selection = { getSnapshot: () => ({ sessionId: 's1' }), subscribe: () => () => {} };
  const values = { sessions, uiWorkspace: { selection } };
  const cordisCtx = new Proxy({ get(name) { return values[name]; } }, {
    get(target, prop) {
      if (prop in target) return target[prop];
      throw new Error('cannot get property "' + String(prop) + '" without inject');
    },
  });
  assert.equal(service(cordisCtx, 'sessions'), sessions);
  assert.equal(service(cordisCtx, 'uiWorkspace').selection, selection);
  assert.equal(service(cordisCtx, 'missing'), undefined);
  const snap = list.getSnapshot();
  const sel = selection.getSnapshot();
  const auto = readAutoVitals(cordisCtx, snap, sel);
  assert.equal(auto.sessionId, 's1');
  assert.equal(auto.title, '真实会话');
  assert.equal(auto.contextPercent, 82);
  assert.equal(auto.usedTokens, 82000);
  assert.equal(auto.windowTokens, 100000);
  assert.equal(auto.turns, 7);
  assert.equal(auto.breakdown.messages, 30);
  // Plain-object hosts (older tests / previews) still work through the guarded fallback.
  assert.equal(service({ sessions }, 'sessions'), sessions);
  assert.equal(service(null, 'sessions'), undefined);
});

test('bundled artifacts are in sync with sources', () => {
  // Build in memory (no child process, no write) and compare to the shipped artifact.
  const { build } = require(path.join(ROOT, 'scripts/build-client.cjs'));
  const fresh = build();
  const current = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8');
  assert.equal(current, fresh, 'client.js is stale — run scripts/build-client.cjs');
});
