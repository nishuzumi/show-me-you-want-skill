#!/usr/bin/env node
// snapshot.mjs end-to-end: freeze a local page that has scripts, a canvas, form fields, linked CSS (@import + font)
// and a write request, then check the output is script-free, self-contained and servable offline by serve.mjs.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { startLiveServer } from '../skills/smyw/scripts/serve.mjs';
import { findChrome } from '../skills/smyw/scripts/snapshot.mjs';

const execFileAsync = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const snapshotCli = join(root, 'skills/smyw/scripts/snapshot.mjs');
const serveCli = join(root, 'skills/smyw/scripts/serve.mjs');

if (typeof WebSocket === 'undefined') {
  console.log(`↷ Skipped snapshot tests (snapshot.mjs needs Node >= 22, running ${process.version})`);
  process.exit(0);
}
if (!findChrome()) {
  if (process.argv.includes('--require-browser')) {
    console.error('✖ No Chromium/Chrome binary found (set SMYW_CHROME to override)');
    process.exit(1);
  }
  console.log('↷ Skipped snapshot tests (no Chromium/Chrome binary found)');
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

// 1x1 PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const PAGE = `<!doctype html>
<html lang="zh-CN" data-theme="dark"><head>
<meta charset="utf-8"><title>Fixture</title>
<link rel="stylesheet" href="/static/site.css">
<link rel="modulepreload" href="/static/mod.js">
<script src="/static/app.js"></script>
<style>.inline-bg { background: url(/static/dot.png); }</style>
</head><body>
<canvas id="chart" class="chart" width="40" height="20" style="display:block"></canvas>
<input id="name" value="initial">
<textarea id="note"></textarea>
<label><input id="agree" type="checkbox"> agree</label>
<select id="sel"><option>a</option><option>b</option></select>
<button id="go" onclick="document.body.dataset.clicked = '1'">Go</button>
<img id="logo" src="/static/dot.png" alt="">
<a id="home" href="http://HOST/dashboard?x=1">home</a>
<div id="list" style="height:50px;overflow:auto"><div style="height:500px">rows</div></div>
<script>
  const ctx = document.getElementById('chart').getContext('2d');
  ctx.fillStyle = '#ff0000';
  ctx.fillRect(0, 0, 40, 20);
  document.getElementById('name').value = 'typed by script';
  document.getElementById('sel').value = 'b';
  document.getElementById('list').scrollTop = 120;
  document.getElementById('go').addEventListener('click', () => {
    fetch('/api/write', { method: 'POST', body: 'x' }).catch(() => {});
    document.body.insertAdjacentHTML('beforeend', '<p id="sent">sent</p>');
  });
</script>
</body></html>`;

const requests = [];
const fixture = createServer((req, res) => {
  requests.push(`${req.method} ${req.url}`);
  const send = (type, body) => { res.writeHead(200, { 'Content-Type': type }); res.end(body); };
  if (req.url === '/app/page') return send('text/html; charset=utf-8', PAGE.replace('HOST', req.headers.host));
  if (req.url === '/static/site.css') return send('text/css', '@import "theme.css";\n@font-face { font-family: Fx; src: url(fonts/fx.woff2) format("woff2"); }\nbody { font-family: Fx, sans-serif; }\n.x { background: url(\'../static/dot.png\'); }\n');
  if (req.url === '/static/theme.css') return send('text/css', '.theme { color: rgb(1, 2, 3); }\n');
  if (req.url === '/static/fonts/fx.woff2') return send('font/woff2', Buffer.from('not-a-real-font'));
  if (req.url === '/static/dot.png') return send('image/png', PNG);
  if (req.url === '/static/app.js' || req.url === '/static/mod.js') return send('application/javascript', 'window.loaded = true;');
  res.writeHead(404);
  res.end();
});
await new Promise((r) => fixture.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${fixture.address().port}`;
const work = mkdtempSync(join(tmpdir(), 'smyw-snapshot-test-'));
const outDir = join(work, 'app');

try {
  let cliOut = '';
  await test('snapshot.mjs freezes the page after steps and blocks write requests', async () => {
    const steps = JSON.stringify([
      { fill: '#note', value: '用户输入的草稿' },
      { click: '#agree' },
      { click: '#go' },
      { wait: '#sent' }
    ]);
    const { stdout } = await execFileAsync('node', [snapshotCli, `${origin}/app/page`, outDir, '--viewport', '800x600', '--wait', '#chart', '--steps', steps]);
    cliOut = stdout;
    assert.match(stdout, /已生成静态快照/);
    assert.match(stdout, /页面 path 填 "\/app\/page\/index\.html"/);
    assert.match(stdout, /已拦截 1 个写请求[\s\S]*POST .*\/api\/write/);
    assert.ok(!requests.some((r) => !r.startsWith('GET ')), 'fixture received a non-GET request: ' + requests.join(', '));
  });

  const htmlFile = join(outDir, 'app/page/index.html');
  const html = existsSync(htmlFile) ? readFileSync(htmlFile, 'utf8') : '';

  await test('Output has no scripts, canvas became an image, and form state is kept', async () => {
    assert.ok(cliOut, 'snapshot did not run');
    assert.doesNotMatch(html, /<script/i);
    assert.doesNotMatch(html, /modulepreload/);
    assert.doesNotMatch(html, /onclick=/);
    assert.doesNotMatch(html, /<canvas/i);
    const img = /<img([^>]*)class="chart"([^>]*)>/.exec(html);
    assert.ok(img, 'canvas was not replaced by <img class="chart">');
    const src = /src="([^"]+)"/.exec(img[0])[1];
    assert.match(src, /^\.\.\/\.\.\/_snapshot\/[0-9a-f]{16}\.png$/);
    assert.match(img[0], /width: 40px; height: 20px/);
    const png = readFileSync(join(outDir, 'app/page', src));
    assert.equal(png.subarray(1, 4).toString(), 'PNG');

    assert.match(html, /<input id="name" value="typed by script">/);
    assert.match(html, /<textarea id="note">用户输入的草稿<\/textarea>/);
    assert.match(html, /<input id="agree" type="checkbox" checked="">/);
    assert.match(html, /<option selected="">b<\/option>/);
    assert.match(html, /id="list"[^>]*data-smyw-scroll="0,120"/);
    assert.match(html, /<p id="sent">sent<\/p>/);
    assert.match(html, /<a id="home" href="\/dashboard\?x=1">/);
    assert.match(html, /<html lang="zh-CN" data-theme="dark">/);
  });

  await test('Every resource is local: rewritten to relative paths and servable after the live page is gone', async () => {
    assert.ok(cliOut, 'snapshot did not run');
    const assetsDir = join(outDir, '_snapshot');
    const cssFiles = readdirSync(assetsDir).filter((f) => f.endsWith('.css'));
    const allText = [html, ...cssFiles.map((f) => readFileSync(join(assetsDir, f), 'utf8'))].join('\n');
    assert.doesNotMatch(allText, /(?:src|href|srcset)="https?:|url\("?https?:/);
    assert.doesNotMatch(allText, /__SMYW_ASSET_|data:,/);
    assert.match(allText, /rgb\(1, 2, 3\)/);
    assert.match(allText, /@import url\("[0-9a-f]{16}\.css"\)/);
    assert.match(allText, /url\("[0-9a-f]{16}\.woff2"\)/);
    assert.match(html, /\.inline-bg \{ background: url\("\.\.\/\.\.\/_snapshot\/[0-9a-f]{16}\.png"\)/);

    await new Promise((r) => fixture.close(r));
    writeFileSync(join(work, 'plan.json'), JSON.stringify({
      id: 'snapshot-test',
      title: 'Snapshot Test',
      target: './app',
      pages: [{ id: 'p1', name: 'P1', path: '/app/page' }]
    }));
    const { stdout } = await execFileAsync('node', [serveCli, join(work, 'plan.json'), '--check']);
    assert.match(stdout, /校验通过/);

    const srv = await startLiveServer({ planPath: join(work, 'plan.json'), port: 0 });
    try {
      const pageUrl = `${srv.baseUrl}/app/page?__smyw_side=before&__smyw_page=p1`;
      const page = await fetch(pageUrl);
      assert.equal(page.status, 200);
      const body = await page.text();
      assert.match(body, /\/__smyw\/inject\.js\?side=before&page=p1/);
      const refs = [...body.matchAll(/(?:src|href)="(\.\.\/[^"]+)"/g)].map((m) => m[1]);
      assert.ok(refs.length >= 3, 'expected stylesheet, canvas image and logo refs');
      for (const ref of refs) {
        const res = await fetch(new URL(ref, pageUrl));
        assert.equal(res.status, 200, ref);
        if (ref.endsWith('.css')) {
          assert.match(res.headers.get('content-type'), /text\/css/);
          for (const m of (await res.text()).matchAll(/url\("([^"]+)"\)/g)) {
            assert.equal((await fetch(new URL(m[1], new URL(ref, pageUrl)))).status, 200, m[1]);
          }
        }
      }
    } finally {
      await srv.close();
    }
  });
} finally {
  if (fixture.listening) await new Promise((r) => fixture.close(r));
  rmSync(work, { recursive: true, force: true });
}

console.log(`\nPassed ${passed}/3 snapshot tests.`);
