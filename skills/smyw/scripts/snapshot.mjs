#!/usr/bin/env node
// smyw snapshot: open a running page once in local Chrome (CDP, zero npm deps) and freeze the rendered DOM
// into a static, script-free directory that serve.mjs can review fully offline.
//
// Usage:
//   node snapshot.mjs <url> <outDir> [--viewport 1440x900] [--wait <selector>] [--steps <json|steps.json>]
//                     [--file <path.html>] [--delay 500] [--timeout 30000] [--chrome <path>]
//
// Requires Node >= 22 (global WebSocket). Uses a throwaway Chrome profile; never reads or writes cookies,
// localStorage or request headers. Non-GET/HEAD/OPTIONS requests are blocked while the page is open.
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join, posix, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ASSET_DIR = '_snapshot';
const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const EXT_BY_MIME = {
  'text/css': '.css',
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/avif': '.avif',
  'image/svg+xml': '.svg',
  'image/x-icon': '.ico',
  'image/vnd.microsoft.icon': '.ico',
  'font/woff2': '.woff2',
  'font/woff': '.woff',
  'font/ttf': '.ttf',
  'font/otf': '.otf',
  'application/font-woff': '.woff',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'audio/mpeg': '.mp3'
};
const KNOWN_EXT = new Set([...Object.values(EXT_BY_MIME), '.jpeg']);
const KEYS = {
  Enter: [13, '\r'], Tab: [9, ''], Escape: [27, ''], Backspace: [8, ''], Delete: [46, ''],
  ArrowUp: [38, ''], ArrowDown: [40, ''], ArrowLeft: [37, ''], ArrowRight: [39, ''], Space: [32, ' ']
};

// Rewrites every url(...) / @import reference in CSS text. `map(raw, kind)` returns the replacement URL,
// or null to keep the reference untouched. Runs both in Node and (via toString) inside the page.
export function rewriteCssUrls(css, map) {
  return css.replace(
    /(@import\s+)?url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]*))\s*\)|@import\s+(?:"([^"]*)"|'([^']*)')/gi,
    (m, imp, dq, sq, bare, idq, isq) => {
      const isUrl = dq !== undefined || sq !== undefined || bare !== undefined;
      const raw = isUrl ? (dq ?? sq ?? bare) : (idq ?? isq);
      const kind = imp || !isUrl ? 'css' : 'asset';
      const next = map(raw, kind);
      if (next == null) return m;
      return `${isUrl ? imp || '' : '@import '}url("${next}")`;
    }
  );
}

// ---- in-page phases (serialized with toString; must stay self-contained) ----

function markCanvasesInPage() {
  const roots = [document];
  for (let k = 0; k < roots.length; k++) {
    for (const el of roots[k].querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
  }
  const out = [];
  roots.flatMap((r) => [...r.querySelectorAll('canvas')]).forEach((c, idx) => {
    c.setAttribute('data-smyw-canvas', String(idx));
    const item = { idx };
    let ctx = null;
    try { ctx = c.getContext('2d'); } catch {}
    if (ctx) { try { item.data = c.toDataURL('image/png'); } catch {} }
    const r = c.getBoundingClientRect();
    if (!item.data && r.width > 0 && r.height > 0) {
      item.clip = { x: r.left + window.scrollX, y: r.top + window.scrollY, width: r.width, height: r.height };
    }
    out.push(item);
  });
  return out;
}

async function freezeInPage(opts, rewriteCssUrls) {
  const { assetPrefix, canvasFiles } = opts;
  const roots = [document];
  for (let k = 0; k < roots.length; k++) {
    for (const el of roots[k].querySelectorAll('*')) if (el.shadowRoot) roots.push(el.shadowRoot);
  }
  const qsa = (sel) => roots.flatMap((r) => [...r.querySelectorAll(sel)]);
  const warnings = [];
  const assets = [];
  const seen = new Map();
  const base = document.baseURI;
  const tok = (raw, kind = 'asset') => {
    const v = String(raw || '').trim();
    if (!v || v.startsWith('#') || /^(data|blob|about|javascript|mailto|tel):/i.test(v)) return null;
    let abs;
    try { abs = new URL(v, base); } catch { return null; }
    if (abs.protocol !== 'http:' && abs.protocol !== 'https:') return null;
    const hash = abs.hash;
    abs.hash = '';
    let n = seen.get(abs.href);
    if (n === undefined) {
      n = assets.length;
      seen.set(abs.href, n);
      assets.push({ url: abs.href, kind });
    } else if (kind === 'css') assets[n].kind = 'css';
    return `__SMYW_ASSET_${n}__${hash}`;
  };
  const rewriteAttr = (el, name, kind) => {
    const next = tok(el.getAttribute(name), kind);
    if (next != null) el.setAttribute(name, next);
  };

  // blob: images die with the page; inline them first (the only await, so the DOM pass below is atomic).
  for (const img of qsa('img[src^="blob:"]')) {
    try {
      const blob = await (await fetch(img.src)).blob();
      img.src = await new Promise((res, rej) => {
        const fr = new FileReader();
        fr.onload = () => res(fr.result);
        fr.onerror = rej;
        fr.readAsDataURL(blob);
      });
    } catch { warnings.push('无法内联 blob 图片：' + img.src); }
  }

  // Form state lives in properties; write it back into attributes so the frozen HTML keeps it.
  for (const el of qsa('input')) {
    const t = (el.getAttribute('type') || 'text').toLowerCase();
    if (t === 'checkbox' || t === 'radio') el.toggleAttribute('checked', el.checked);
    else if (t === 'password') el.removeAttribute('value');
    else if (t !== 'file' && t !== 'hidden') el.setAttribute('value', el.value);
  }
  for (const el of qsa('textarea')) el.textContent = el.value;
  for (const el of qsa('option')) el.toggleAttribute('selected', el.selected);

  // Constructable stylesheets are not part of the DOM; materialize them as <style>.
  const sheetText = (sheets) => sheets.map((s) => [...s.cssRules].map((r) => r.cssText).join('\n')).join('\n');
  for (const root of roots) {
    const sheets = root.adoptedStyleSheets || [];
    if (!sheets.length) continue;
    const st = document.createElement('style');
    st.textContent = sheetText(sheets);
    if (root === document) document.head.appendChild(st);
    else root.prepend(st);
  }

  // CSS-in-JS libraries insert rules through CSSOM, leaving <style> text empty: serialize from CSSOM.
  for (const st of qsa('style')) {
    let text = st.textContent;
    try { if (st.sheet && st.sheet.cssRules) text = [...st.sheet.cssRules].map((r) => r.cssText).join('\n'); } catch {}
    st.textContent = rewriteCssUrls(text, tok);
  }

  const stripSel = [
    'script', 'base', 'meta[charset]',
    'link[rel~="modulepreload" i]', 'link[rel~="preload" i]', 'link[rel~="prefetch" i]',
    'link[rel~="preconnect" i]', 'link[rel~="dns-prefetch" i]', 'link[rel~="manifest" i]'
  ].join(',');
  for (const el of qsa(stripSel)) el.remove();
  for (const el of qsa('meta[http-equiv]')) {
    if (/^(content-security-policy|refresh|content-type)$/i.test(el.getAttribute('http-equiv'))) el.remove();
  }

  // Inline handlers, javascript: URLs, element scroll offsets and inline-style url() refs.
  for (const el of qsa('*')) {
    for (const a of [...el.attributes]) {
      if (/^on/i.test(a.name)) el.removeAttribute(a.name);
      else if (/^\s*javascript:/i.test(a.value) && /^(href|src|action|formaction|xlink:href)$/i.test(a.name)) {
        if (a.name.toLowerCase() === 'href') el.setAttribute('href', '#');
        else el.removeAttribute(a.name);
      }
    }
    if (el.scrollTop || el.scrollLeft) {
      el.setAttribute('data-smyw-scroll', `${Math.round(el.scrollLeft)},${Math.round(el.scrollTop)}`);
    }
    const style = el.getAttribute('style');
    if (style && /url\(/i.test(style)) el.setAttribute('style', rewriteCssUrls(style, tok));
  }

  for (const el of qsa('link[href]')) {
    const rel = (el.getAttribute('rel') || '').toLowerCase().split(/\s+/);
    if (rel.includes('stylesheet')) rewriteAttr(el, 'href', 'css');
    else if (rel.some((r) => r === 'icon' || r === 'apple-touch-icon' || r === 'mask-icon')) rewriteAttr(el, 'href');
  }
  for (const el of qsa('img[src], input[src], video[src], audio[src], source[src], track[src], embed[src]')) rewriteAttr(el, 'src');
  for (const el of qsa('video[poster]')) rewriteAttr(el, 'poster');
  for (const el of qsa('object[data]')) rewriteAttr(el, 'data');
  for (const el of qsa('img[srcset], source[srcset]')) {
    const v = el.getAttribute('srcset');
    if (/data:/i.test(v)) continue;
    el.setAttribute('srcset', v.split(',').map((part) => {
      const [u, ...desc] = part.trim().split(/\s+/);
      return [tok(u) ?? u, ...desc].join(' ');
    }).join(', '));
  }
  const XLINK = 'http://www.w3.org/1999/xlink';
  for (const el of qsa('image, use, feImage')) {
    if (el.hasAttribute('href')) rewriteAttr(el, 'href');
    const xl = el.getAttributeNS(XLINK, 'href');
    const next = xl && tok(xl);
    if (next != null && xl) el.setAttributeNS(XLINK, 'xlink:href', next);
  }
  for (const el of qsa('iframe, frame')) {
    if (el.getAttribute('src') || el.hasAttribute('srcdoc')) warnings.push('内嵌 iframe 未冻结，已置空：' + (el.getAttribute('src') || 'srcdoc'));
    el.removeAttribute('srcdoc');
    el.setAttribute('src', 'about:blank');
  }

  // Same-origin absolute links must stay inside the review server, never jump back to the live app.
  for (const [sel, attr] of [['a[href], area[href]', 'href'], ['form[action]', 'action'], ['[formaction]', 'formaction']]) {
    for (const el of qsa(sel)) {
      const v = el.getAttribute(attr);
      if (!v || v.startsWith('#')) continue;
      try {
        const u = new URL(v, base);
        if (u.origin === location.origin) el.setAttribute(attr, u.pathname + u.search + u.hash);
      } catch {}
    }
  }

  // Canvas pixels were captured in the previous phase; swap each canvas for a same-size <img>
  // (after the URL pass above, since its src already points into the local asset dir).
  for (const c of qsa('canvas[data-smyw-canvas]')) {
    const name = canvasFiles[c.getAttribute('data-smyw-canvas')];
    c.removeAttribute('data-smyw-canvas');
    if (!name) continue;
    const w = c.offsetWidth || c.getBoundingClientRect().width;
    const h = c.offsetHeight || c.getBoundingClientRect().height;
    const img = document.createElement('img');
    for (const a of c.attributes) if (a.name !== 'width' && a.name !== 'height') img.setAttribute(a.name, a.value);
    img.setAttribute('src', assetPrefix + name);
    img.setAttribute('alt', '');
    img.style.width = w + 'px';
    img.style.height = h + 'px';
    c.replaceWith(img);
  }

  const charset = document.createElement('meta');
  charset.setAttribute('charset', 'utf-8');
  (document.head || document.documentElement).prepend(charset);

  const dt = document.doctype;
  const doctype = dt
    ? `<!DOCTYPE ${dt.name}${dt.publicId ? ` PUBLIC "${dt.publicId}"` : ''}${dt.systemId ? `${dt.publicId ? '' : ' SYSTEM'} "${dt.systemId}"` : ''}>\n`
    : '';
  const root = document.documentElement;
  const attrs = [...root.attributes].map((a) => ` ${a.name}="${a.value.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"`).join('');
  const shadowRoots = roots.filter((r) => r !== document);
  const inner = typeof root.getHTML === 'function'
    ? root.getHTML({ serializableShadowRoots: true, shadowRoots })
    : root.innerHTML;
  const source = (location.origin + location.pathname).replace(/--/g, '-\u2010');
  const html = `${doctype}<!-- smyw static snapshot of ${source} at ${new Date().toISOString()}; scripts removed, review-only -->\n` +
    `<html${attrs}>${inner}</html>\n`;
  return { html, assets, warnings };
}

// ---- Node side ----

export function findChrome(explicit) {
  if (explicit) return existsSync(explicit) ? explicit : null;
  if (process.env.SMYW_CHROME && existsSync(process.env.SMYW_CHROME)) return process.env.SMYW_CHROME;
  const staticPaths = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'
  ];
  for (const p of staticPaths) if (existsSync(p)) return p;
  for (const bin of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']) {
    try {
      const hit = execFileSync('which', [bin], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      if (hit && existsSync(hit)) return hit;
    } catch {}
  }
  return null;
}

function parseSteps(raw) {
  if (!raw) return [];
  const text = raw.trim().startsWith('[') ? raw : readFileSync(resolve(raw), 'utf8');
  const steps = JSON.parse(text);
  if (!Array.isArray(steps)) throw new Error('--steps 必须是 JSON 数组');
  for (const s of steps) {
    const known = s && typeof s === 'object' && ['click', 'fill', 'press', 'wait', 'sleep'].filter((k) => k in s);
    if (!known || known.length !== 1) throw new Error(`无法识别的步骤：${JSON.stringify(s)}（每步只能是 click / fill+value / press / wait / sleep 之一）`);
    if (s.press && !KEYS[s.press] && String(s.press).length !== 1) throw new Error(`不支持的按键：${s.press}（可用：${Object.keys(KEYS).join(' / ')} 或单个字符）`);
  }
  return steps;
}

function htmlPathFor(pageUrl, file) {
  let rel = file;
  if (!rel) {
    let p = pageUrl.pathname;
    try { p = decodeURIComponent(p); } catch {}
    if (p.endsWith('/')) p += 'index.html';
    else if (!/\.html?$/i.test(p)) p += '/index.html';
    rel = p;
  }
  rel = posix.normalize(String(rel).replace(/\\/g, '/')).replace(/^\/+/, '');
  if (!rel || rel === '.' || rel.startsWith('..')) throw new Error(`--file 必须是输出目录内的相对路径：${file}`);
  return rel;
}

function connectCdp(wsUrl) {
  return new Promise((resolveConn, rejectConn) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map();
    const listeners = new Set();
    ws.onopen = () => resolveConn({
      send(method, params = {}, sessionId) {
        return new Promise((res, rej) => {
          const i = ++id;
          pending.set(i, { res, rej, method });
          ws.send(JSON.stringify({ id: i, method, params, sessionId }));
        });
      },
      on(fn) { listeners.add(fn); },
      close() { try { ws.close(); } catch {} }
    });
    ws.onerror = () => rejectConn(new Error('无法连接 Chrome DevTools'));
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) {
        const p = pending.get(m.id);
        pending.delete(m.id);
        if (m.error) p.rej(new Error(`${p.method}: ${m.error.message}`));
        else p.res(m.result);
      } else if (m.method) {
        for (const fn of listeners) fn(m);
      }
    };
    ws.onclose = () => {
      for (const p of pending.values()) p.rej(new Error('Chrome DevTools 连接已断开'));
      pending.clear();
    };
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function withTimeout(promise, ms, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(message)), ms); })
  ]).finally(() => clearTimeout(timer));
}

async function launchChrome(bin, viewport) {
  const userDir = mkdtempSync(join(tmpdir(), 'smyw-snapshot-chrome-'));
  const args = [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-background-networking', '--disable-sync',
    '--disable-component-update', '--mute-audio', '--hide-scrollbars',
    // Throwaway profile: skip the OS keyring (a D-Bus keyring lookup can stall navigation ~25s on Linux).
    '--password-store=basic', '--use-mock-keychain',
    `--user-data-dir=${userDir}`, '--remote-debugging-port=0',
    `--window-size=${viewport.width},${viewport.height}`, 'about:blank'
  ];
  if (typeof process.getuid === 'function' && process.getuid() === 0) args.unshift('--no-sandbox');
  const proc = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  proc.stderr.on('data', (c) => { stderr = (stderr + c).slice(-2000); });
  const exited = new Promise((r) => proc.once('exit', r));
  const stop = async () => {
    if (proc.exitCode === null && proc.signalCode === null) {
      proc.kill('SIGKILL');
      await exited;
    }
    rmSync(userDir, { recursive: true, force: true, maxRetries: 3 });
  };
  const portFile = join(userDir, 'DevToolsActivePort');
  for (let i = 0; i < 150 && !existsSync(portFile); i++) {
    if (proc.exitCode !== null) break;
    await sleep(100);
  }
  const lines = existsSync(portFile) ? readFileSync(portFile, 'utf8').trim().split('\n') : [];
  if (lines.length < 2) {
    await stop();
    throw new Error('Chrome 启动失败' + (stderr.trim() ? '：' + stderr.trim().split('\n').slice(-3).join(' ') : ''));
  }
  return { wsUrl: `ws://127.0.0.1:${lines[0]}${lines[1]}`, stop };
}

export async function snapshot(opts) {
  if (typeof WebSocket === 'undefined') throw new Error(`snapshot.mjs 需要 Node ≥ 22（全局 WebSocket），当前 ${process.version}`);
  const pageUrl = new URL(opts.url);
  if (pageUrl.protocol !== 'http:' && pageUrl.protocol !== 'https:') throw new Error('只支持 http(s) 页面地址：' + opts.url);
  const outDir = resolve(opts.outDir);
  const viewport = opts.viewport || { width: 1440, height: 900 };
  const timeout = opts.timeout || 30000;
  const steps = opts.steps || [];
  const htmlRel = htmlPathFor(pageUrl, opts.file);
  const depth = htmlRel.split('/').length - 1;
  const assetsDir = join(outDir, ASSET_DIR);
  const bin = findChrome(opts.chrome);
  if (!bin) throw new Error('找不到本机 Chrome / Chromium（可用 --chrome <path> 或环境变量 SMYW_CHROME 指定）');

  const chrome = await launchChrome(bin, viewport);
  let cdp = null;
  try {
    cdp = await connectCdp(chrome.wsUrl);
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    const send = (method, params) => cdp.send(method, params, sessionId);

    const responses = new Map();
    const blocked = [];
    let loadFired = () => {};
    cdp.on((m) => {
      if (m.sessionId !== sessionId) return;
      if (m.method === 'Network.responseReceived') {
        responses.set(m.params.response.url, { requestId: m.params.requestId, mimeType: m.params.response.mimeType });
      } else if (m.method === 'Page.loadEventFired') {
        loadFired();
      } else if (m.method === 'Fetch.requestPaused') {
        const { requestId, request } = m.params;
        if (READ_METHODS.has(request.method)) {
          send('Fetch.continueRequest', { requestId }).catch(() => {});
        } else {
          blocked.push(`${request.method} ${request.url}`);
          send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }).catch(() => {});
        }
      }
    });

    await send('Page.enable');
    await send('Network.enable', { maxTotalBufferSize: 256 * 1024 * 1024, maxResourceBufferSize: 64 * 1024 * 1024 });
    await send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Request' }] });
    await send('Emulation.setDeviceMetricsOverride', { width: viewport.width, height: viewport.height, deviceScaleFactor: 1, mobile: false });

    const evaluate = async (expression) => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error('页面内执行失败：' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
      return r.result.value;
    };
    const waitFor = async (sel) => {
      const deadline = Date.now() + timeout;
      const expr = `(() => { const el = document.querySelector(${JSON.stringify(sel)}); return !!el && el.getClientRects().length > 0; })()`;
      while (!(await evaluate(expr))) {
        if (Date.now() > deadline) throw new Error(`等待选择器超时（${timeout}ms）：${sel}`);
        await sleep(100);
      }
    };
    const press = async (key) => {
      const [code, text] = KEYS[key] || [key.toUpperCase().charCodeAt(0), key];
      const base = { key: key === 'Space' ? ' ' : key, windowsVirtualKeyCode: code };
      if (KEYS[key]) base.code = key;
      await send('Input.dispatchKeyEvent', { ...base, type: text ? 'keyDown' : 'rawKeyDown', text });
      await send('Input.dispatchKeyEvent', { ...base, type: 'keyUp' });
    };

    const loaded = new Promise((r) => { loadFired = r; });
    const nav = await send('Page.navigate', { url: pageUrl.href });
    if (nav.errorText) throw new Error(`无法打开 ${pageUrl.href}：${nav.errorText}（确认页面已在运行；snapshot 不会替你启动服务）`);
    await withTimeout(loaded, timeout, `页面加载超时（${timeout}ms）`);
    if (opts.wait) await waitFor(opts.wait);

    for (const step of steps) {
      if ('wait' in step) await waitFor(step.wait);
      else if ('sleep' in step) await sleep(Number(step.sleep) || 0);
      else if ('press' in step) await press(String(step.press));
      else {
        const sel = step.click ?? step.fill;
        await waitFor(sel);
        if ('click' in step) {
          const pt = await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.scrollIntoView({ block: 'center', inline: 'center' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
          await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pt.x, y: pt.y });
          await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
          await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
        } else {
          await evaluate(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.focus(); if (typeof el.select === 'function') el.select(); else { const r = document.createRange(); r.selectNodeContents(el); const s = getSelection(); s.removeAllRanges(); s.addRange(r); } })()`);
          const value = String(step.value ?? '');
          if (value) await send('Input.insertText', { text: value });
          else await press('Backspace');
        }
      }
    }
    await sleep(opts.delay ?? 500);
    await evaluate('document.fonts ? document.fonts.ready.then(() => true) : true');

    mkdirSync(assetsDir, { recursive: true });
    const writeAsset = (buf, ext) => {
      const name = createHash('sha256').update(buf).digest('hex').slice(0, 16) + ext;
      writeFileSync(join(assetsDir, name), buf);
      return name;
    };

    const canvasFiles = {};
    for (const c of await evaluate(`(${markCanvasesInPage})()`)) {
      let buf = null;
      if (c.data) buf = Buffer.from(c.data.slice(c.data.indexOf(',') + 1), 'base64');
      else if (c.clip) {
        const shot = await send('Page.captureScreenshot', { format: 'png', clip: { ...c.clip, scale: 1 }, captureBeyondViewport: true });
        buf = Buffer.from(shot.data, 'base64');
      }
      if (buf) canvasFiles[c.idx] = writeAsset(buf, '.png');
    }

    const assetPrefix = '../'.repeat(depth) + ASSET_DIR + '/';
    const frozen = await evaluate(`(${freezeInPage})(${JSON.stringify({ assetPrefix, canvasFiles })}, ${rewriteCssUrls})`);
    const warnings = [...frozen.warnings];

    // Download every referenced resource: Chrome's own response bodies first, plain GET as fallback.
    const assets = frozen.assets.map((a) => ({ ...a }));
    const byUrl = new Map(assets.map((a, i) => [a.url, i]));
    const register = (url, kind) => {
      let n = byUrl.get(url);
      if (n === undefined) {
        n = assets.length;
        byUrl.set(url, n);
        assets.push({ url, kind });
      }
      return n;
    };
    const fetchBody = async (url) => {
      const hit = responses.get(url);
      if (hit) {
        try {
          const r = await send('Network.getResponseBody', { requestId: hit.requestId });
          return { buf: Buffer.from(r.body, r.base64Encoded ? 'base64' : 'utf8'), mime: hit.mimeType };
        } catch {}
      }
      try {
        const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(timeout) });
        if (!res.ok) return null;
        return { buf: Buffer.from(await res.arrayBuffer()), mime: (res.headers.get('content-type') || '').split(';')[0].trim() };
      } catch { return null; }
    };
    const cssTexts = new Map();
    const download = async (n) => {
      const a = assets[n];
      const got = await fetchBody(a.url);
      if (!got) { warnings.push('资源下载失败，已置空：' + a.url); return; }
      if (a.kind === 'css') {
        const text = rewriteCssUrls(got.buf.toString('utf8'), (raw, kind) => {
          const v = String(raw || '').trim();
          if (!v || v.startsWith('#') || /^(data|blob|about):/i.test(v)) return null;
          let abs;
          try { abs = new URL(v, a.url); } catch { return null; }
          if (abs.protocol !== 'http:' && abs.protocol !== 'https:') return null;
          const hash = abs.hash;
          abs.hash = '';
          return `__SMYW_ASSET_${register(abs.href, kind)}__${hash}`;
        });
        cssTexts.set(n, text);
        a.name = createHash('sha256').update(a.url).digest('hex').slice(0, 16) + '.css';
        return;
      }
      const urlExt = extname(new URL(a.url).pathname).toLowerCase();
      a.name = writeAsset(got.buf, KNOWN_EXT.has(urlExt) ? urlExt : EXT_BY_MIME[got.mime] || '.bin');
    };
    for (let next = 0; next < assets.length;) {
      const batch = [];
      for (; next < assets.length && batch.length < 8; next++) batch.push(download(next));
      await Promise.all(batch);
    }

    const resolveTokens = (text, prefix) => text.replace(/__SMYW_ASSET_(\d+)__/g, (_, n) => {
      const a = assets[Number(n)];
      return a && a.name ? prefix + a.name : 'data:,';
    });
    for (const [n, text] of cssTexts) writeFileSync(join(assetsDir, assets[n].name), resolveTokens(text, ''));
    const htmlFile = join(outDir, htmlRel);
    mkdirSync(dirname(htmlFile), { recursive: true });
    writeFileSync(htmlFile, resolveTokens(frozen.html, assetPrefix));

    return {
      htmlFile,
      pagePath: '/' + htmlRel,
      assetCount: assets.filter((a) => a.name).length,
      canvasCount: Object.keys(canvasFiles).length,
      blocked,
      warnings
    };
  } finally {
    if (cdp) {
      await withTimeout(cdp.send('Browser.close'), 1500, 'close').catch(() => {});
      cdp.close();
    }
    await chrome.stop();
  }
}

function parseViewport(v) {
  const m = /^(\d+)x(\d+)$/i.exec(String(v || ''));
  if (!m) throw new Error(`--viewport 格式应为 <宽>x<高>，如 1440x900，收到 ${v}`);
  return { width: Number(m[1]), height: Number(m[2]) };
}

// Compare real paths so the CLI also runs when invoked through a symlinked skill dir (same as serve.mjs).
function isEntryPoint() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  const usage = '用法: node snapshot.mjs <url> <outDir> [--viewport 1440x900] [--wait <selector>] [--steps <json|steps.json>] [--file <path.html>] [--delay 500] [--timeout 30000] [--chrome <path>]';
  const args = process.argv.slice(2);
  const opts = {};
  const positional = [];
  try {
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === '--viewport') opts.viewport = parseViewport(args[++i]);
      else if (a === '--wait') opts.wait = args[++i];
      else if (a === '--steps') opts.steps = parseSteps(args[++i]);
      else if (a === '--file') opts.file = args[++i];
      else if (a === '--delay') opts.delay = Number(args[++i]);
      else if (a === '--timeout') opts.timeout = Number(args[++i]);
      else if (a === '--chrome') opts.chrome = args[++i];
      else if (a === '-h' || a === '--help') { console.log(usage); process.exit(0); }
      else positional.push(a);
    }
  } catch (e) {
    console.error('✖ ' + e.message);
    process.exit(2);
  }
  if (positional.length !== 2) {
    console.error(usage);
    process.exit(2);
  }
  [opts.url, opts.outDir] = positional;
  try {
    const r = await snapshot(opts);
    console.log('✔ 已生成静态快照：' + r.htmlFile);
    console.log(`  资源 ${r.assetCount} 个 · 画布转图片 ${r.canvasCount} 个`);
    console.log(`  plan.json：target 指向 ${relative(process.cwd(), resolve(opts.outDir)) || '.'}（相对 plan.json 填写），页面 path 填 "${r.pagePath}"`);
    if (r.blocked.length) {
      console.log(`⚠ 已拦截 ${r.blocked.length} 个写请求（快照只读）：`);
      for (const b of r.blocked.slice(0, 10)) console.log('    ' + b);
    }
    for (const w of r.warnings) console.log('⚠ ' + w);
  } catch (e) {
    console.error('✖ ' + e.message);
    process.exit(1);
  }
}
