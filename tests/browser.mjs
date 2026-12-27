#!/usr/bin/env node
// Headless Chromium E2E regression tests for smyw browser runtime (shell.js + inject.js + serve.mjs).
// Zero external dependencies: drives Chromium over CDP using Node's built-in WebSocket.
//
// Covers regressions discovered during real-world usage:
// 1. Default editing mode mounts all secondary panel iframes without swallowing panel-mount clicks
// 2. Converting a card to modal survives subsequent main-page edits (no blank/collapsed modal)
// 3. Secondary panel text edits sync into 1:1 interactive preview
// 4. Drag-relinking a panel wire updates 1:1 runtime (old trigger muted, new trigger opens panel)
// 5. Trigger Router fallback portal (__smyw_present=1) opens & Esc closes portal before exiting 1:1
// 6. Entering & exiting 1:1 interactive mode keeps canvas wires intact; live wire layer survives redraw
// 7. Agent attach-edits toggle pill & edits_absorbed scrubs Undo/Redo history
// 8. Universal panel isolation matrix: Tailwind v4 translate+grid+%, Flex drawer, vh-clamped body + fixed-px scroll list, hostile ancestors + layered !important, asymmetric Before/After & page-scoped height sync
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startLiveServer } from '../skills/smyw/scripts/serve.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const exampleDir = join(root, 'skills/smyw/examples/risk-console');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findChromeBinary() {
  if (process.env.SMYW_CHROME && existsSync(process.env.SMYW_CHROME)) return process.env.SMYW_CHROME;
  const staticPaths = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser'
  ];
  for (const p of staticPaths) if (existsSync(p)) return p;
  for (const bin of ['google-chrome', 'chromium', 'chromium-browser']) {
    try {
      const hit = execFileSync('which', [bin], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      if (hit && existsSync(hit)) return hit;
    } catch {}
  }
  const cacheDirs = [
    join(homedir(), 'Library/Caches/ms-playwright'),
    join(homedir(), '.cache/ms-playwright')
  ];
  for (const base of cacheDirs) {
    if (!existsSync(base)) continue;
    for (const ent of readdirSync(base)) {
      if (!ent.startsWith('chromium')) continue;
      const sub = join(base, ent);
      for (const child of readdirSync(sub)) {
        for (const name of ['chrome-headless-shell', 'chrome', 'Chromium.app/Contents/MacOS/Chromium']) {
          const cand = join(sub, child, name);
          if (existsSync(cand)) return cand;
        }
      }
    }
  }
  return null;
}

function fetchJson(url) {
  return new Promise((res, rej) => {
    http.get(url, (r) => {
      let b = '';
      r.on('data', (c) => { b += c; });
      r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } });
    }).on('error', rej);
  });
}

function getFreePort() {
  return new Promise((res, rej) => {
    const s = http.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => res(port));
    });
    s.on('error', rej);
  });
}

const chromeBin = findChromeBinary();
if (!chromeBin) {
  if (process.argv.includes('--require-browser')) {
    console.error('✖ No Chromium/Chrome binary found (set SMYW_CHROME to override)');
    process.exit(1);
  }
  console.log('↷ Skipped browser E2E tests (no Chromium/Chrome binary found)');
  process.exit(0);
}

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log('✔ ' + name);
  } catch (e) {
    console.error('✖ ' + name);
    console.error(e);
    process.exitCode = 1;
  }
}

const work = mkdtempSync(join(tmpdir(), 'smyw-browser-test-'));
cpSync(exampleDir, work, { recursive: true });
const planPath = join(work, 'plan.json');
// Extra panel: a target nested deep inside the app layout, wider than the old 780px clamp.
{
  const plan = JSON.parse(readFileSync(planPath, 'utf8'));
  plan.pages[0].panels.push({ id: 'panel-nested', name: '嵌套卡片', kind: 'subpage', change: 'modified', width: 1000, extract: '#timeline-card' });
  // Matrix fixture pages covering mainstream modal/drawer/popover isolation patterns
  const appDir = join(work, 'app');
  writeFileSync(join(appDir, 'matrix-host.html'), '<!doctype html><html><body><main style="padding:24px">Matrix Host</main></body></html>');
  writeFileSync(join(appDir, 'tw-grid-before.html'), [
    '<!doctype html><html><head><meta charset="utf-8"><style>',
    '  @layer utilities {',
    '    .tw-center { position: fixed; top: 50%; left: 50%; translate: -50% -50%; }',
    '    .tw-size { width: min(820px, calc(100% - 2rem)); height: 300px; max-height: calc(100% - 2rem); overflow: hidden; }',
    '  }',
    '  body[data-scroll-locked] { position: fixed; top: -180px; width: 100%; padding-right: 16px; }',
    '  .sheet { display: grid; grid-template: auto minmax(0,1fr) / 200px minmax(0,1fr); background: #fff; }',
    '  .sheet > h2 { margin: 0; padding: 20px; background: #f3f1ee; }',
    '  .nav { grid-area: 2 / 1; background: #f3f1ee; padding: 12px; display: flex; flex-direction: column; gap: 6px; }',
    '  .pane { grid-area: 1 / 2 / 3 / 3; padding: 20px; display: flex; flex-direction: column; min-height: 0; }',
    '  .close-btn { position: absolute; top: 16px; right: 16px; width: 32px; height: 32px; }',
    '</style></head><body data-scroll-locked="1">',
    '  <div class="veil" style="position:fixed;inset:0;background:rgba(0,0,0,.5)"></div>',
    '  <div role="dialog" class="sheet tw-center tw-size">',
    '    <h2>设置</h2>',
    '    <div class="nav"><button>常规</button><button>AI 模型</button></div>',
    '    <div class="pane"><h3>旧版设置</h3><p>内容较少，高度约 300px。</p></div>',
    '    <button class="close-btn" id="tw-close">✕</button>',
    '  </div>',
    '</body></html>'
  ].join('\n'));
  writeFileSync(join(appDir, 'tw-grid-after.html'), [
    '<!doctype html><html><head><meta charset="utf-8"><style>',
    '  @layer utilities {',
    '    .tw-center { position: fixed; top: 50%; left: 50%; translate: -50% -50%; }',
    '    .tw-size { width: min(820px, calc(100% - 2rem)); height: min(640px, calc(100% - 2rem)); max-height: calc(100% - 2rem); overflow: hidden; }',
    '  }',
    '  body[data-scroll-locked] { position: fixed; top: -220px; width: 100%; padding-right: 16px; }',
    '  .sheet { display: grid; grid-template: auto minmax(0,1fr) / 200px minmax(0,1fr); background: #fff; }',
    '  .sheet > h2 { margin: 0; padding: 20px; background: #f3f1ee; }',
    '  .nav { grid-area: 2 / 1; background: #f3f1ee; padding: 12px; display: flex; flex-direction: column; gap: 6px; }',
    '  .pane { grid-area: 1 / 2 / 3 / 3; padding: 20px; display: flex; flex-direction: column; min-height: 0; }',
    '  .pane-body { flex: 1; min-height: 0; overflow-y: auto; }',
    '  .close-btn { position: absolute; top: 16px; right: 16px; width: 32px; height: 32px; }',
    '</style></head><body data-scroll-locked="1">',
    '  <div class="veil" style="position:fixed;inset:0;background:rgba(0,0,0,.5)"></div>',
    '  <div role="dialog" class="sheet tw-center tw-size">',
    '    <h2>设置</h2>',
    '    <div class="nav"><button>常规</button><button>AI 模型</button><button>更新</button><button>数据</button></div>',
    '    <div class="pane"><h3>更新</h3><div class="pane-body"><div style="height:420px;background:#eef6ff;padding:12px">新版更新配置与进度卡片</div></div></div>',
    '    <button class="close-btn" id="tw-close">✕</button>',
    '  </div>',
    '</body></html>'
  ].join('\n'));
  writeFileSync(join(appDir, 'flex-drawer.html'), [
    '<!doctype html><html><head><meta charset="utf-8"><style>',
    '  .drawer { position: fixed; top: 0; right: 0; bottom: 0; width: 480px; height: 100vh; display: flex; flex-direction: column; background: #fff; }',
    '  .drawer-head { padding: 16px 20px; border-bottom: 1px solid #eee; font-weight: 600; }',
    '  .drawer-body { flex: 1; min-height: 0; overflow-y: auto; padding: 16px 20px; }',
    '  .drawer-foot { padding: 12px 20px; border-top: 1px solid #eee; background: #fafafa; }',
    '</style></head><body>',
    '  <aside class="drawer" id="mx-drawer">',
    '    <div class="drawer-head">详情抽屉</div>',
    '    <div class="drawer-body"><p>主内容区域自动撑开并可滚动。</p></div>',
    '    <div class="drawer-foot" id="mx-drawer-foot"><button>保存修改</button></div>',
    '  </aside>',
    '</body></html>'
  ].join('\n'));
  writeFileSync(join(appDir, 'vh-scroll.html'), [
    '<!doctype html><html><head><meta charset="utf-8"><style>',
    '  .vh-modal { position: fixed; top: 50%; left: 50%; transform: translate(-50%, -50%); width: 700px; padding: 20px; background: #fff; }',
    '  .vh-head { height: 48px; font-weight: 600; }',
    '  .vh-body { max-height: calc(100vh - 160px); overflow-y: auto; }',
    '  .vh-block { height: 260px; background: #f6f8fa; margin-bottom: 12px; padding: 12px; }',
    '  .fixed-list { max-height: 110px; overflow-y: auto; border: 1px solid #ddd; padding: 8px; }',
    '  .fixed-row { height: 34px; }',
    '  .vh-foot { height: 44px; margin-top: 12px; }',
    '</style></head><body>',
    '  <div class="vh-modal" id="mx-vh-modal">',
    '    <div class="vh-head">带视口高度上限与固定滚动列表的弹窗</div>',
    '    <div class="vh-body" id="mx-vh-body">',
    '      <div class="vh-block">核心表单区域（应完整展示不被 240px 或反馈闭环压扁）</div>',
    '      <div class="fixed-list" id="mx-fixed-list">',
    '        <div class="fixed-row">Row 1</div><div class="fixed-row">Row 2</div><div class="fixed-row">Row 3</div>',
    '        <div class="fixed-row">Row 4</div><div class="fixed-row">Row 5</div><div class="fixed-row">Row 6</div>',
    '      </div>',
    '    </div>',
    '    <div class="vh-foot"><button id="mx-expand">展开更多</button></div>',
    '  </div>',
    '</body></html>'
  ].join('\n'));
  writeFileSync(join(appDir, 'hostile-anc.html'), [
    '<!doctype html><html><head><meta charset="utf-8"><style>',
    '  @layer utilities { .tw-layer-imp { position: fixed !important; top: 50% !important; left: 50% !important; translate: -50% -50% !important; } }',
    '  body { display: flex; align-items: center; justify-content: center; min-height: 100vh; }',
    '  .anc-outer { transform: translate(60px, 40px) scale(0.85); translate: 30px 20px; padding: 36px; border: 12px solid #222; }',
    '  .anc-clip { overflow: hidden; max-height: 160px; clip-path: inset(20px); contain: paint; }',
    '  .nested-modal { width: 660px; min-width: 660px; background: #fff; }',
    '  .nested-modal h3 { margin-top: 28px; }',
    '  .nested-modal .inner { height: 340px; padding: 16px; background: #eefaf0; }',
    '</style></head><body>',
    '  <div class="anc-outer"><div class="anc-clip">',
    '    <div class="sib-noise">页面噪音兄弟节点</div>',
    '    <div class="nested-modal tw-layer-imp" id="mx-hostile"><h3>嵌套在恶劣祖先链中的弹窗</h3><div class="inner">完整内容应无偏移、无裁剪</div></div>',
    '  </div></div>',
    '</body></html>'
  ].join('\n'));
  writeFileSync(join(appDir, 'tall-scoped.html'), [
    '<!doctype html><html><head><meta charset="utf-8"><style>',
    '  .tall-panel { height: 700px; padding: 20px; background: #fff; }',
    '</style></head><body><div class="tall-panel" id="mx-tall">同 ID 跨页作用域校验面板（700px）</div></body></html>'
  ].join('\n'));
  plan.pages.push({
    id: 'panel-matrix',
    name: '面板隔离矩阵',
    path: '/matrix-host.html',
    viewport: 1200,
    panels: [
      { id: 'mx-tw-grid', name: 'Tailwind v4 Grid 弹窗', kind: 'modal', change: 'modified', width: 820, beforePath: '/tw-grid-before.html', path: '/tw-grid-after.html', extract: '.sheet' },
      { id: 'mx-flex-drawer', name: 'Flex 吸底抽屉', kind: 'drawer', change: 'added', width: 480, path: '/flex-drawer.html', extract: '#mx-drawer' },
      { id: 'mx-vh-scroll', name: 'vh 滚动弹窗', kind: 'modal', change: 'added', width: 640, path: '/vh-scroll.html', extract: '#mx-vh-modal' },
      { id: 'mx-hostile', name: '恶劣祖先链嵌套弹窗', kind: 'modal', change: 'added', width: 600, path: '/hostile-anc.html', extract: '#mx-hostile' },
      { id: 'panel-rules', name: '跨页同名面板', kind: 'modal', change: 'added', width: 500, path: '/tall-scoped.html', extract: '#mx-tall' }
    ]
  });
  writeFileSync(planPath, JSON.stringify(plan, null, 2));
}
const srv = await startLiveServer({ planPath, port: 0 });
const cdpPort = await getFreePort();
const chrome = spawn(chromeBin, [
  '--headless', '--disable-gpu', '--no-sandbox',
  `--remote-debugging-port=${cdpPort}`,
  '--window-size=1440,900',
  'about:blank'
], { stdio: 'ignore' });

let ws = null;
const runtimeExceptions = [];

try {
  let target = null;
  for (let i = 0; i < 50; i++) {
    try {
      const list = await fetchJson(`http://127.0.0.1:${cdpPort}/json/list`);
      target = list.find((t) => t.type === 'page');
      if (target) break;
    } catch {}
    await sleep(120);
  }
  if (!target) throw new Error('Failed to connect to headless Chromium CDP');

  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let msgId = 1;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const { res, rej } = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) rej(new Error(m.error.message));
      else res(m.result);
    } else if (m.method === 'Runtime.exceptionThrown') {
      runtimeExceptions.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    }
  };
  const send = (method, params = {}) => new Promise((res, rej) => {
    const id = msgId++;
    pending.set(id, { res, rej });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evalJs = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Page.navigate', { url: srv.url });
  await sleep(2000);

  await test('Default edit mode mounts all secondary panel iframes without swallowing clicks', async () => {
    const res = await evalJs(`(() => {
      const st = window.smyw.state;
      const frames = [...document.querySelectorAll('#smyw-canvas-layer iframe[data-smyw-frame="after"][data-smyw-page="risk-orders"][data-smyw-panel]')];
      const mounted = frames.map((f) => {
        const root = f.contentDocument?.querySelector('[data-smyw-panel-keep="target"]');
        return { panel: f.dataset.smywPanel, hasRoot: !!root, len: root ? root.textContent.trim().length : 0 };
      });
      return { editing: st.editing, count: frames.length, mounted };
    })()`);
    assert.equal(res.editing, true);
    assert.equal(res.count, 5);
    for (const m of res.mounted) {
      assert.equal(m.hasRoot, true, `panel ${m.panel} did not mount`);
      assert.ok(m.len > 10, `panel ${m.panel} rendered empty`);
    }
  });

  await test('Nested extract hides page siblings and honors panel width beyond 780px', async () => {
    const res = await evalJs(`(async () => {
      const f = document.querySelector('#smyw-canvas-layer iframe[data-smyw-frame="after"][data-smyw-panel="panel-nested"]');
      for (let i = 0; i < 40 && !f?.contentDocument?.querySelector('[data-smyw-panel-keep="target"]'); i++) await new Promise((r) => setTimeout(r, 100));
      const doc = f.contentDocument;
      const shown = (sel) => { const el = doc.querySelector(sel); return !!el && el.getClientRects().length > 0; };
      return {
        width: f.contentWindow.innerWidth,
        target: shown('#timeline-card'),
        leaked: ['.ant-layout-sider', '#app-header', '#filter-card', '#table-card', '#meta-card', '#decision-card'].filter(shown)
      };
    })()`);
    assert.equal(res.target, true);
    assert.deepEqual(res.leaked, []);
    assert.equal(res.width, 1000);
  });

  await test('Converted modal stays populated after subsequent main-page edits', async () => {
    const res = await evalJs(`(async () => {
      const postFrom = (frame, msg) => frame.contentWindow.eval('window.parent.postMessage(' + JSON.stringify(msg) + ', "*")');
      const mainAfter = document.querySelector('#smyw-canvas-layer iframe[data-smyw-frame="after"][data-smyw-page="risk-orders"]:not([data-smyw-panel])');
      const doc = mainAfter.contentDocument;
      const card = doc.querySelector('[data-smyw-id="chg-ai"]') || doc.querySelector('[data-smyw-id]');
      const cardSel = '[data-smyw-id="' + card.getAttribute('data-smyw-id') + '"]';

      postFrom(mainAfter, {
        type: 'smyw:edit-commit', op: 'convert', page: 'risk-orders', panel: '',
        target: { sel: cardSel }, kind: 'modal', label: '归因弹窗', trigger: '打开归因'
      });
      await new Promise((r) => setTimeout(r, 1500));

      const convOp = window.smyw.state.editOps.find((o) => o.op === 'convert');
      const convPanelId = convOp ? 'user-panel-' + convOp.id : null;
      const convFrame = document.querySelector('#smyw-canvas-layer iframe[data-smyw-frame="after"][data-smyw-panel="' + convPanelId + '"]');
      const beforeLen = convFrame?.contentDocument?.querySelector('[data-smyw-panel-keep="target"]')?.textContent.trim().length || 0;

      // Trigger another edit on main page
      const titleEl = doc.querySelector('.ant-breadcrumb strong, th, button');
      const titleSel = titleEl.id ? '#' + titleEl.id : '.ant-breadcrumb strong';
      postFrom(mainAfter, {
        type: 'smyw:edit-commit', op: 'text', page: 'risk-orders', panel: '',
        target: { sel: titleSel }, from: titleEl.textContent.trim(), to: '新页面标题'
      });
      await new Promise((r) => setTimeout(r, 700));

      const afterLen = convFrame?.contentDocument?.querySelector('[data-smyw-panel-keep="target"]')?.textContent.trim().length || 0;
      window.smyw.doUndo();
      window.smyw.doUndo();
      await new Promise((r) => setTimeout(r, 300));
      return { convPanelId, beforeLen, afterLen, opsLeft: window.smyw.state.editOps.length };
    })()`);
    assert.ok(res.convPanelId);
    assert.ok(res.beforeLen > 10);
    assert.equal(res.afterLen, res.beforeLen);
    assert.equal(res.opsLeft, 0);
  });

  await test('Wire relink + panel text edit work live in 1:1 interactive preview & preserve canvas wires on exit', async () => {
    const res = await evalJs(`(async () => {
      const postFrom = (frame, msg) => frame.contentWindow.eval('window.parent.postMessage(' + JSON.stringify(msg) + ', "*")');
      const mainAfter = document.querySelector('#smyw-canvas-layer iframe[data-smyw-frame="after"][data-smyw-page="risk-orders"]:not([data-smyw-panel])');
      const pnFrame = document.querySelector('#smyw-canvas-layer iframe[data-smyw-frame="after"][data-smyw-page="risk-orders"][data-smyw-panel="panel-rules"]');
      const pnRoot = pnFrame.contentDocument.querySelector('[data-smyw-panel-keep="target"]');
      const pnTitle = pnRoot.querySelector('.ant-modal-title span, h3, strong') || pnRoot.firstElementChild;
      const pnTitleSel = pnTitle.id ? '#' + pnTitle.id : '.ant-modal-title span';

      // Edit text inside secondary panel
      postFrom(pnFrame, {
        type: 'smyw:edit-commit', op: 'text', page: 'risk-orders', panel: 'panel-rules',
        target: { sel: pnTitleSel }, from: pnTitle.textContent.trim(), to: 'RULES_EDITED_E2E'
      });
      // Relink panel-rules from #p-open-rules -> #p-switch
      postFrom(mainAfter, {
        type: 'smyw:relink-commit', panelId: 'panel-rules', sourcePage: 'risk-orders',
        selector: '#p-switch', text: '自动刷新', label: '#p-switch', locator: { sel: '#p-switch', text: '自动刷新' }
      });
      await new Promise((r) => setTimeout(r, 400));

      // Enter 1:1 interactive preview
      window.smyw.setMode('interact');
      await new Promise((r) => setTimeout(r, 1400));

      const ia = document.querySelector('#smyw-doc-layer iframe[data-smyw-interact="1"]');
      const isVis = (el) => {
        if (!el) return false;
        const cs = ia.contentWindow.getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0;
      };

      // Old trigger must be muted
      ia.contentDocument.querySelector('#p-open-rules').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 350));
      const oldOpened = isVis(ia.contentDocument.querySelector('#m-rules .ant-modal'));

      // New trigger opens modal with edited text
      ia.contentDocument.querySelector('#p-switch').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 700));
      const modalEl = ia.contentDocument.querySelector('#m-rules .ant-modal');
      const newOpened = isVis(modalEl);
      const hasEditedText = !!modalEl?.textContent.includes('RULES_EDITED_E2E');

      // Exit 1:1 mode back to canvas -> wires and live-wire layer must remain intact
      window.smyw.setMode('canvas');
      await new Promise((r) => setTimeout(r, 400));
      const staticWires = document.querySelectorAll('#cv-wire-static path').length;
      const liveG = document.getElementById('cv-wire-live');
      const sentinel = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      sentinel.id = 'test-live-sentinel';
      liveG.appendChild(sentinel);
      window.smyw.render();
      await new Promise((r) => setTimeout(r, 100));
      const liveSurvived = !!document.getElementById('test-live-sentinel');
      sentinel.remove();

      return { oldOpened, newOpened, hasEditedText, staticWires, liveSurvived };
    })()`);
    assert.equal(res.oldOpened, false);
    assert.equal(res.newOpened, true);
    assert.equal(res.hasEditedText, true);
    assert.equal(res.staticWires, 10);
    assert.equal(res.liveSurvived, true);
  });

  await test('Trigger Router fallback portal opens with __smyw_present=1 and Esc closes portal first', async () => {
    const res = await evalJs(`(async () => {
      window.smyw.setMode('interact');
      await new Promise((r) => setTimeout(r, 1200));
      const ia = document.querySelector('#smyw-doc-layer iframe[data-smyw-interact="1"]');
      ia.contentWindow.eval('window.parent.postMessage({ type: "smyw:route-portal", routeId: "r1", panelId: "panel-rules", page: "risk-orders" }, "*")');
      await new Promise((r) => setTimeout(r, 800));

      const portal = document.getElementById('smyw-ia-portal');
      const portalFrame = portal?.querySelector('iframe[data-smyw-portal="1"]');
      const portalSrc = portalFrame?.getAttribute('src') || '';
      const portalMounted = !!portalFrame?.contentDocument?.querySelector('[data-smyw-panel-keep="target"]');

      // First Escape closes portal ONLY (stays in interact mode)
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await new Promise((r) => setTimeout(r, 150));
      const portalAfterEsc1 = !!document.getElementById('smyw-ia-portal');
      const modeAfterEsc1 = window.smyw.state.mode;

      // Second Escape exits interact mode back to canvas
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await new Promise((r) => setTimeout(r, 200));
      const modeAfterEsc2 = window.smyw.state.mode;

      return { portalSrc, portalMounted, portalAfterEsc1, modeAfterEsc1, modeAfterEsc2 };
    })()`);
    assert.match(res.portalSrc, /__smyw_present=1/);
    assert.equal(res.portalMounted, true);
    assert.equal(res.portalAfterEsc1, false);
    assert.equal(res.modeAfterEsc1, 'interact');
    assert.equal(res.modeAfterEsc2, 'canvas');
  });

  await test('Agent attach-edits toggle pill works and edits_absorbed scrubs Undo stack', async () => {
    const res = await evalJs(`(async () => {
      window.smyw.state.rightTab = 'agent';
      window.smyw.render();
      const pill = document.querySelector('.chat-ctx-pill');
      const pillBefore = pill?.textContent.trim() || '';
      pill?.click();
      await new Promise((r) => setTimeout(r, 80));
      const attachAfterClick = window.smyw.state.attachEdits;
      const pillAfter = document.querySelector('.chat-ctx-pill')?.textContent.trim() || '';

      // Re-enable attach and submit edits to live server
      document.querySelector('.chat-ctx-pill')?.click();
      const boot = JSON.parse(document.getElementById('smyw-boot').textContent);
      const ops = window.smyw.state.editOps.map((o) => ({ id: o.id, op: o.op, page: o.page }));
      await fetch('/__smyw/api/edits', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-SMYW-Token': boot.token },
        body: JSON.stringify({ ops })
      });
      await fetch('/__smyw/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-SMYW-Token': boot.token },
        body: JSON.stringify({ text: '落地这些修改', edits: ops })
      });
      await fetch('/__smyw/api/agent/next', { headers: { 'X-SMYW-Token': boot.token } });
      return { pillBefore, attachAfterClick, pillAfter, submittedIds: ops.map((o) => o.id) };
    })()`);
    assert.match(res.pillBefore, /附带 2 处编辑/);
    assert.equal(res.attachAfterClick, false);
    assert.match(res.pillAfter, /不附带编辑/);

    // Bump plan version on disk and reply -> triggers edits_absorbed SSE event
    const sp = JSON.parse(readFileSync(planPath, 'utf8'));
    sp.version = 2;
    writeFileSync(planPath, JSON.stringify(sp, null, 2));
    const replyRes = await fetch(srv.baseUrl + '/__smyw/api/agent/reply', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-SMYW-Token': srv.token },
      body: JSON.stringify({ text: '已落地为 v2' })
    });
    const replyJson = await replyRes.json();
    assert.deepEqual(replyJson.absorbed, res.submittedIds);
    await sleep(600);

    // Undo after absorption must NOT resurrect absorbed edits!
    const afterAbsorb = await evalJs(`(() => {
      const beforeUndo = window.smyw.state.editOps.length;
      window.smyw.doUndo();
      const afterUndo = window.smyw.state.editOps.length;
      return { beforeUndo, afterUndo };
    })()`);
    assert.equal(afterAbsorb.beforeUndo, 0);
    assert.equal(afterAbsorb.afterUndo, 0);
  });

  await test('Universal panel isolation matrix enforces layout fidelity, viewport height contract, and side/page scoping', async () => {
    const res = await evalJs(`(async () => {
      const waitFrame = async (page, panel, side = 'after') => {
        const sel = '#smyw-canvas-layer iframe[data-smyw-frame="' + side + '"][data-smyw-page="' + page + '"][data-smyw-panel="' + panel + '"]';
        for (let i = 0; i < 60; i++) {
          const f = document.querySelector(sel);
          const t = f?.contentDocument?.querySelector('[data-smyw-panel-keep="target"]');
          if (t && f.contentWindow.__smyw?.panelGeometry) return f;
          await new Promise((r) => setTimeout(r, 100));
        }
        throw new Error('Timed out waiting for ' + sel);
      };
      const bodyOf = (page, panel, side = 'after') =>
        document.querySelector('[data-panel-page="' + page + '"][data-panel-id="' + panel + '"] [data-panel-body="' + panel + '"][data-panel-side="' + side + '"]');

      const twAfter = await waitFrame('panel-matrix', 'mx-tw-grid', 'after');
      const twBefore = await waitFrame('panel-matrix', 'mx-tw-grid', 'before');
      const drawerF = await waitFrame('panel-matrix', 'mx-flex-drawer', 'after');
      const vhF = await waitFrame('panel-matrix', 'mx-vh-scroll', 'after');
      const hostileF = await waitFrame('panel-matrix', 'mx-hostile', 'after');
      const scopedTallF = await waitFrame('panel-matrix', 'panel-rules', 'after');
      const riskRulesF = await waitFrame('risk-orders', 'panel-rules', 'after');
      await new Promise((r) => setTimeout(r, 500));

      // 1. Tailwind v4 translate + grid + min(640px, calc(100%-2rem)) + absolute close button + scroll-locked body
      const twGeom = twAfter.contentWindow.__smyw.panelGeometry();
      const twNavR = twAfter.contentDocument.querySelector('.nav').getBoundingClientRect();
      const twPaneR = twAfter.contentDocument.querySelector('.pane').getBoundingClientRect();
      const twCloseR = twAfter.contentDocument.querySelector('#tw-close').getBoundingClientRect();
      // Trigger a late shorter-side resize on Before -> must NOT clobber After's 640px artboard height
      twBefore.contentDocument.querySelector('.sheet').style.height = '280px';
      await new Promise((r) => setTimeout(r, 350));
      const twAfterBodyH = parseFloat(bodyOf('panel-matrix', 'mx-tw-grid', 'after').style.height);
      const twBeforeBodyH = parseFloat(bodyOf('panel-matrix', 'mx-tw-grid', 'before').style.height);

      // 2. Flex drawer with 100vh + sticky bottom footer
      const drawerGeom = drawerF.contentWindow.__smyw.panelGeometry();
      const drawerCs = drawerF.contentWindow.getComputedStyle(drawerF.contentDocument.querySelector('#mx-drawer'));
      const drawerFootR = drawerF.contentDocument.querySelector('#mx-drawer-foot').getBoundingClientRect();
      const drawerBodyH = parseFloat(bodyOf('panel-matrix', 'mx-flex-drawer', 'after').style.height);

      // 3. vh-clamped scrollable body + fixed-px inner scroll list + content-box padding + dynamic expansion via ResizeObserver
      const vhGeomBefore = vhF.contentWindow.__smyw.panelGeometry();
      const vhScrollBodyR = vhF.contentDocument.querySelector('#mx-vh-body').getBoundingClientRect();
      const fixedListEl = vhF.contentDocument.querySelector('#mx-fixed-list');
      const fixedListR = fixedListEl.getBoundingClientRect();
      const fixedListScrollable = fixedListEl.scrollHeight > fixedListEl.clientHeight + 20;
      const vhArtboardBefore = parseFloat(bodyOf('panel-matrix', 'mx-vh-scroll', 'after').style.height);
      const vhIframeH = vhF.contentWindow.innerHeight;
      // Dynamically append a 220px block inside vh-body -> ResizeObserver must grow panel artboard
      const extra = vhF.contentDocument.createElement('div');
      extra.style.cssText = 'height:220px;background:#ffe;margin-top:8px';
      extra.textContent = '动态展开内容';
      vhF.contentDocument.querySelector('#mx-vh-body').appendChild(extra);
      await new Promise((r) => setTimeout(r, 450));
      const vhArtboardAfter = parseFloat(bodyOf('panel-matrix', 'mx-vh-scroll', 'after').style.height);

      // 4. Hostile ancestor chain + Tailwind v4 layered !important + collapsing first-child margin + flex-centered body
      const hostileGeom = hostileF.contentWindow.__smyw.panelGeometry();
      const hostileNoiseShown = hostileF.contentDocument.querySelector('.sib-noise').getClientRects().length > 0;

      // 5. Same panel id ('panel-rules') on two different pages must not overwrite each other's height
      const riskRulesH = parseFloat(bodyOf('risk-orders', 'panel-rules', 'after').style.height);
      const matrixRulesH = parseFloat(bodyOf('panel-matrix', 'panel-rules', 'after').style.height);
      const scopedTallGeom = scopedTallF.contentWindow.__smyw.panelGeometry();
      const riskRulesGeom = riskRulesF.contentWindow.__smyw.panelGeometry();

      return {
        twGeom, twNavR: { left: twNavR.left, right: twNavR.right, top: twNavR.top },
        twPaneR: { left: twPaneR.left, right: twPaneR.right, top: twPaneR.top },
        twCloseR: { left: twCloseR.left, right: twCloseR.right, top: twCloseR.top, bottom: twCloseR.bottom },
        twAfterBodyH, twBeforeBodyH,
        drawerGeom, drawerFlexDir: drawerCs.flexDirection, drawerFootBottom: drawerFootR.bottom, drawerBodyH,
        vhGeomBefore, vhScrollBodyH: vhScrollBodyR.height, fixedListH: fixedListR.height, fixedListScrollable,
        vhArtboardBefore, vhArtboardAfter, vhIframeH,
        hostileGeom, hostileNoiseShown,
        riskRulesH, matrixRulesH, scopedTallGeom, riskRulesGeom
      };
    })()`);

    // 1. Tailwind v4 translate + grid + % height + absolute child + asymmetric Before/After
    assert.equal(res.twGeom.ok, true, 'Tailwind v4 grid modal geometry invariant failed: ' + JSON.stringify(res.twGeom));
    assert.equal(res.twGeom.display, 'grid');
    assert.equal(res.twGeom.position, 'relative');
    assert.equal(res.twGeom.width, 820);
    assert.ok(res.twGeom.height >= 636 && res.twGeom.height <= 644, 'expected ~640px height, got ' + res.twGeom.height);
    assert.ok(res.twNavR.right <= res.twPaneR.left + 1, 'grid two-column layout collapsed');
    assert.ok(res.twCloseR.left >= 0 && res.twCloseR.right <= 820 && res.twCloseR.top >= 0 && res.twCloseR.bottom <= 644, 'absolute close button escaped panel');
    assert.ok(res.twAfterBodyH >= 636 && res.twBeforeBodyH >= 636, 'shorter Before side clobbered After height');

    // 2. Flex drawer
    assert.equal(res.drawerGeom.ok, true, 'Flex drawer geometry invariant failed: ' + JSON.stringify(res.drawerGeom));
    assert.equal(res.drawerGeom.display, 'flex');
    assert.equal(res.drawerFlexDir, 'column');
    assert.equal(res.drawerGeom.width, 480);
    assert.ok(res.drawerGeom.height >= 896, 'drawer should fill desktop viewport height, got ' + res.drawerGeom.height);
    assert.ok(res.drawerFootBottom >= 880, 'drawer sticky footer should stay pinned at bottom, got ' + res.drawerFootBottom);
    assert.ok(res.drawerBodyH >= 896);

    // 3. vh-clamped body + fixed-px inner scroll list + dynamic ResizeObserver expansion
    assert.equal(res.vhGeomBefore.ok, true, 'vh-scroll modal geometry invariant failed: ' + JSON.stringify(res.vhGeomBefore));
    assert.equal(res.vhGeomBefore.width, 640);
    assert.ok(res.vhScrollBodyH >= 360, 'vh-clamped body collapsed: ' + res.vhScrollBodyH);
    assert.ok(res.fixedListH >= 100 && res.fixedListH <= 130, 'fixed-px inner scroll list should stay ~110px, got ' + res.fixedListH);
    assert.equal(res.fixedListScrollable, true, 'fixed-px inner scroll list should stay scrollable');
    assert.ok(res.vhIframeH >= 900, 'panel iframe viewport height should stay >= 900px, got ' + res.vhIframeH);
    assert.ok(res.vhArtboardBefore >= 480 && res.vhArtboardBefore <= 660, 'artboard should fit content tightly, got ' + res.vhArtboardBefore);
    assert.ok(res.vhArtboardAfter >= res.vhArtboardBefore + 180, 'ResizeObserver did not grow artboard after dynamic expansion');

    // 4. Hostile ancestor chain + layered !important + collapsing margin
    assert.equal(res.hostileGeom.ok, true, 'hostile ancestor modal geometry invariant failed: ' + JSON.stringify(res.hostileGeom));
    assert.equal(res.hostileGeom.width, 600);
    assert.ok(res.hostileGeom.height >= 340, 'hostile ancestor clipped target height: ' + res.hostileGeom.height);
    assert.equal(res.hostileNoiseShown, false, 'ancestor sibling leaked into panel');

    // 5. Cross-page same panel id scoping
    assert.equal(res.scopedTallGeom.ok, true);
    assert.equal(res.riskRulesGeom.ok, true);
    assert.ok(res.matrixRulesH >= 695, 'panel-matrix panel-rules height was clobbered: ' + res.matrixRulesH);
    assert.ok(res.riskRulesH < 500, 'risk-orders panel-rules height was polluted by panel-matrix: ' + res.riskRulesH);
  });

  assert.deepEqual(runtimeExceptions, [], 'Uncaught browser runtime exceptions occurred');
  ws.close();
} finally {
  chrome.kill('SIGKILL');
  await srv.close();
  rmSync(work, { recursive: true, force: true });
}

console.log(`\nPassed ${passed}/7 browser E2E regression tests.`);
