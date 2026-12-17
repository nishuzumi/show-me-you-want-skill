#!/usr/bin/env node
// Integration tests for smyw:
// 1. Plan validation (--check)
// 2. Local static directory target & HTML script injection (Before vs After)
// 3. Static-only target (URL targets rejected, missing paths 404, page CSP blocks outbound connections)
// 4. Live Agent Bridge CLI (wait, status, draft absorption, atomic reload, approve, stop)
// 5. Framework-agnostic static CSS dead-class audit & zero framework hardcoding check
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { startLiveServer } from '../skills/smyw/scripts/serve.mjs';

const execFileAsync = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const serveCli = join(root, 'skills/smyw/scripts/serve.mjs');
const bridgeCli = join(root, 'skills/smyw/scripts/bridge.mjs');
const exampleDir = join(root, 'skills/smyw/examples/risk-console');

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

const work = mkdtempSync(join(tmpdir(), 'smyw-mode2-test-'));
cpSync(exampleDir, work, { recursive: true });
const planPath = join(work, 'plan.json');

try {
  await test('CLI --check validates bundled risk-console plan.json', async () => {
    const { stdout } = await execFileAsync('node', [serveCli, planPath, '--check']);
    assert.match(stdout, /校验通过/);
    assert.match(stdout, /界面改动 7 处/);
  });

  await test('CLI runs when invoked through a symlinked skill directory', async () => {
    const linkDir = mkdtempSync(join(tmpdir(), 'smyw-symlink-test-'));
    try {
      const linkedSkill = join(linkDir, 'smyw');
      symlinkSync(join(root, 'skills/smyw'), linkedSkill, 'dir');
      const { stdout } = await execFileAsync('node', [join(linkedSkill, 'scripts/serve.mjs'), planPath, '--check']);
      assert.match(stdout, /校验通过/);
    } finally {
      rmSync(linkDir, { recursive: true, force: true });
    }
  });

  await test('Local-dir target serves shell, injects SDK into Before/After, and serves patch JS', async () => {
    const srv = await startLiveServer({ planPath, port: 0 });
    try {
      const shellRes = await fetch(srv.url);
      assert.equal(shellRes.status, 200);
      const shellHtml = await shellRes.text();
      assert.match(shellHtml, /smyw-boot/);
      assert.match(shellHtml, /订单风控审核工作台/);

      const beforeRes = await fetch(srv.baseUrl + '/index.html?__smyw_side=before&__smyw_page=risk-orders');
      assert.equal(beforeRes.status, 200);
      const beforeHtml = await beforeRes.text();
      assert.match(beforeHtml, /\/__smyw\/inject\.js\?side=before&page=risk-orders&diff=1&patch=0/);

      const afterRes = await fetch(srv.baseUrl + '/index.html?__smyw_side=after&__smyw_page=risk-orders');
      assert.equal(afterRes.status, 200);
      const afterHtml = await afterRes.text();
      assert.match(afterHtml, /\/__smyw\/inject\.js\?side=after&page=risk-orders&diff=1&patch=1/);

      const presentRes = await fetch(srv.baseUrl + '/index.html?__smyw_side=after&__smyw_page=risk-orders&__smyw_panel=panel-rules&__smyw_present=1');
      assert.equal(presentRes.status, 200);
      const presentHtml = await presentRes.text();
      assert.match(presentHtml, /\/__smyw\/inject\.js\?side=after&page=risk-orders&diff=1&patch=1&css=0&panel=panel-rules&present=1/);

      const patchRes = await fetch(srv.baseUrl + '/__smyw/patch/risk-orders.js');
      assert.equal(patchRes.status, 200);
      const patchText = await patchRes.text();
      assert.match(patchText, /window\.__smyw/);

      // Malformed percent-encoding should return 400 without crashing server
      const badLocal = await fetch(srv.baseUrl + '/%E0%A4%A');
      assert.equal(badLocal.status, 400);
      const badPatch = await fetch(srv.baseUrl + '/__smyw/patch/%E0%A4%A.js');
      assert.equal(badPatch.status, 400);
    } finally {
      await srv.close();
    }
  });

  await test('Static target only: URL targets rejected, missing paths 404, page CSP blocks outbound connections', async () => {
    const urlPlan = join(work, 'url-plan.json');
    writeFileSync(urlPlan, JSON.stringify({ ...JSON.parse(readFileSync(planPath, 'utf8')), target: 'http://localhost:3000' }));
    await assert.rejects(
      execFileAsync('node', [serveCli, urlPlan, '--check']),
      /target 不能是 URL（http:\/\/localhost:3000）[\s\S]*snapshot\.mjs http:\/\/localhost:3000\/index\.html/
    );
    await assert.rejects(execFileAsync('node', [serveCli, planPath, '--check', '--target', 'https://example.com']), /target 不能是 URL/);
    await assert.rejects(execFileAsync('node', [serveCli, planPath, '--target', 'http://127.0.0.1:9', '--port', '0']), /target 不能是 URL/);
    await assert.rejects(startLiveServer({ planPath: urlPlan, port: 0 }), /target 不能是 URL/);

    const srv = await startLiveServer({ planPath, port: 0 });
    try {
      const pageRes = await fetch(srv.baseUrl + '/index.html?__smyw_side=after&__smyw_page=risk-orders');
      assert.equal(pageRes.status, 200);
      const csp = pageRes.headers.get('content-security-policy') || '';
      assert.match(csp, /connect-src 'self'/);
      assert.match(csp, /form-action 'self'/);
      for (const p of ['/api/orders', '/risk/orders?__smyw_side=before&__smyw_page=risk-orders', '/missing.css']) {
        assert.equal((await fetch(srv.baseUrl + p)).status, 404, p);
      }
      assert.equal((await fetch(srv.baseUrl + '/api/ping', { method: 'POST' })).status, 404);
    } finally {
      await srv.close();
    }
  });

  await test('Live Agent Bridge CLI: wait --brief, status, hot-reload reply, approve, stop', async () => {
    const srv = await startLiveServer({ planPath, port: 0 });
    try {
      const waitPromise = execFileAsync('node', [bridgeCli, 'wait', planPath, '--brief', '--timeout', '5']);
      await new Promise((r) => setTimeout(r, 150));

      // Verify state shows agentConnected=true while waiter is attached
      const stRes = await fetch(srv.baseUrl + '/__smyw/api/state', { headers: { 'X-SMYW-Token': srv.token } });
      const stJson = await stRes.json();
      assert.equal(stJson.agentConnected, true);

      // Simulate user sending chat message with picked element context
      const chatRes = await fetch(srv.baseUrl + '/__smyw/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-SMYW-Token': srv.token },
        body: JSON.stringify({
          text: '把「确认拦截并加黑」改成「确认拦截」',
          context: { page: 'risk-orders', selector: '#btn-block', label: 'button「确认拦截并加黑」' }
        })
      });
      const chatJson = await chatRes.json();
      assert.equal(chatJson.ok, true);

      const { stdout: waitOut } = await waitPromise;
      const brief = JSON.parse(waitOut);
      assert.equal(brief.ok, true);
      assert.equal(brief.kind, 'chat');
      assert.equal(brief.context.selector, '#btn-block');

      // Agent pushes status, updates plan version to 2, and replies
      await execFileAsync('node', [bridgeCli, 'status', planPath, '正在更新按钮文案…']);
      const sp = JSON.parse(readFileSync(planPath, 'utf8'));
      sp.version = 2;
      writeFileSync(planPath, JSON.stringify(sp, null, 2));

      const { stdout: replyOut } = await execFileAsync('node', [bridgeCli, 'reply', planPath, '--text', '已更新为 v2']);
      const replyJson = JSON.parse(replyOut);
      assert.equal(replyJson.ok, true);
      assert.equal(replyJson.message.versionFrom, 1);
      assert.equal(replyJson.message.versionTo, 2);

      // Verify disk-persisted edits API + empty-text chat with edits + --absorbed reply
      const saveEdRes = await fetch(srv.baseUrl + '/__smyw/api/edits', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-SMYW-Token': srv.token },
        body: JSON.stringify({ ops: [{ id: 'u1', page: 'risk-orders', op: 'text', from: '拦截', to: '确认拦截' }] })
      });
      assert.equal((await saveEdRes.json()).ok, true);
      const getEdRes = await fetch(srv.baseUrl + '/__smyw/api/edits', { headers: { 'X-SMYW-Token': srv.token } });
      assert.equal((await getEdRes.json()).ops.length, 1);

      const waitEditsPromise = execFileAsync('node', [bridgeCli, 'wait', planPath, '--brief', '--timeout', '5']);
      await new Promise((r) => setTimeout(r, 120));
      const emptyChatRes = await fetch(srv.baseUrl + '/__smyw/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-SMYW-Token': srv.token },
        body: JSON.stringify({ text: '', edits: [{ id: 'u1', page: 'risk-orders', op: 'text', from: '拦截', to: '确认拦截' }] })
      });
      const emptyChatJson = await emptyChatRes.json();
      assert.equal(emptyChatJson.ok, true);
      assert.ok(emptyChatJson.editsFile);

      const { stdout: waitEdOut } = await waitEditsPromise;
      const edBrief = JSON.parse(waitEdOut);
      assert.equal(edBrief.editCount, 1);
      assert.ok(edBrief.editsFile);

      const { stdout: absOut } = await execFileAsync('node', [bridgeCli, 'reply', planPath, '--text', '已吸收编辑', '--absorbed', 'u1', '--no-reload']);
      assert.deepEqual(JSON.parse(absOut).absorbed, ['u1']);
      const afterAbs = await (await fetch(srv.baseUrl + '/__smyw/api/edits', { headers: { 'X-SMYW-Token': srv.token } })).json();
      assert.equal(afterAbs.ops.length, 0);
      assert.equal(afterAbs.exists, true);

      const api = async (path, body) => {
        const headers = { 'X-SMYW-Token': srv.token };
        const request = body === undefined ? { headers } : {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        };
        const res = await fetch(srv.baseUrl + '/__smyw/api' + path, request);
        assert.equal(res.status, 200);
        return res.json();
      };
      const ops = [{ id: 'u2-conv', page: 'risk-orders', panel: 'panel-rules', op: 'convert', kind: 'modal' }];
      const planEdits = { flows: [] };
      const readDraft = () => JSON.parse(readFileSync(join(work, '.smyw-edits.json'), 'utf8'));
      const reply = async (text) => {
        const { stdout } = await execFileAsync('node', [bridgeCli, 'reply', planPath, '--text', text]);
        return JSON.parse(stdout);
      };
      await api('/edits', { ops, planEdits });
      await api('/chat', { text: '为什么这里用弹窗？', edits: ops, planEdits });
      assert.deepEqual((await api('/agent/next')).item.editIds, ['u2-conv']);
      assert.deepEqual((await reply('这里需要用户确认')).absorbed, []);
      assert.deepEqual(readDraft().ops, ops);
      assert.deepEqual(readDraft().planEdits, planEdits);

      await api('/chat', { text: '单独更新方案标题' });
      assert.deepEqual((await api('/agent/next')).item.editIds, []);
      sp.version = 3;
      writeFileSync(planPath, JSON.stringify(sp));
      assert.deepEqual((await reply('已更新标题')).absorbed, []);
      assert.deepEqual(readDraft().ops, ops);
      assert.deepEqual(readDraft().planEdits, planEdits);

      await api('/chat', { text: '优化弹窗', edits: ops, planEdits });
      assert.deepEqual((await api('/agent/next')).item.editIds, ['u2-conv']);
      const events = await fetch(srv.baseUrl + '/__smyw/api/events', {
        headers: { 'X-SMYW-Token': srv.token },
        signal: AbortSignal.timeout(5000)
      });
      const reader = events.body.pipeThrough(new TextDecoderStream()).getReader();
      let eventBuffer = '';
      const nextEvent = async () => {
        while (!eventBuffer.includes('\n\n')) {
          const { done, value } = await reader.read();
          assert.equal(done, false, 'SSE stream ended');
          eventBuffer += value;
        }
        const end = eventBuffer.indexOf('\n\n');
        const [event, data] = eventBuffer.slice(0, end).split('\n');
        eventBuffer = eventBuffer.slice(end + 2);
        return { type: event.slice(7), data: JSON.parse(data.slice(6)) };
      };
      const atomicReload = async (version) => {
        sp.version = version;
        writeFileSync(planPath + '.tmp', JSON.stringify(sp));
        renameSync(planPath + '.tmp', planPath);
        while (true) {
          const event = await nextEvent();
          if (event.type === 'plan_updated' && event.data.version === version) return event.data;
        }
      };
      try {
        const watchedUpdate = await atomicReload(4);
        assert.match(watchedUpdate.reason, /^file:/);
        assert.deepEqual(watchedUpdate.inflightEditIds, ['u2-conv']);
        const autoReply = await reply('已转为正式弹窗');
        assert.deepEqual(autoReply.absorbed, ['u2-conv']);
        assert.equal(autoReply.message.versionFrom, 3);
        assert.equal(autoReply.message.versionTo, 4);
        assert.deepEqual(readDraft().ops, []);
        assert.equal(readDraft().planEdits, null);
        assert.deepEqual(await nextEvent(), {
          type: 'edits_absorbed',
          data: { ids: ['u2-conv'], clearPlanEdits: true }
        });
        const replyUpdate = await nextEvent();
        assert.equal(replyUpdate.type, 'plan_updated');
        assert.equal(replyUpdate.data.reason, 'reply');
        assert.deepEqual(replyUpdate.data.inflightEditIds, []);
        assert.deepEqual((await atomicReload(5)).inflightEditIds, []);
      } finally {
        await reader.cancel();
      }

      // User approves plan
      const aprRes = await fetch(srv.baseUrl + '/__smyw/api/approve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-SMYW-Token': srv.token },
        body: JSON.stringify({ feedbackMarkdown: '# OK' })
      });
      assert.equal((await aprRes.json()).approved, true);

      // bridge.mjs stop shuts down cleanly
      const { stdout: stopOut } = await execFileAsync('node', [bridgeCli, 'stop', planPath]);
      assert.equal(JSON.parse(stopOut).ok, true);
    } finally {
      await srv.close();
    }
  });

  // 5. Framework-agnostic static CSS dead-class audit (AntD-style, Tailwind escaped classes, CSS Modules)
  await test('Generic CSS dead-class audit catches typos across AntD, Tailwind, and CSS Modules', async () => {
    const dir = join(work, 'style-audit-test');
    mkdirSync(join(dir, 'app'), { recursive: true });
    mkdirSync(join(dir, 'patches'), { recursive: true });
    writeFileSync(join(dir, 'app/styles.css'), `
      .ant-drawer-header { display: flex; justify-content: space-between; }
      .justify-between { justify-content: space-between; }
      .px-4 { padding-left: 16px; padding-right: 16px; }
      .hover\\:bg-blue-500:hover { background: #3b82f6; }
      @media (min-width: 768px) { .Drawer_modalHeader__3kA9z { padding: 16px; } }
    `);
    writeFileSync(join(dir, 'app/index.html'), '<!doctype html><html><head><link rel="stylesheet" href="/styles.css"></head><body><div id="root"></div></body></html>');
    writeFileSync(join(dir, 'patches/main.js'), `
      const a = '<div class="ant-drawer-head px-4 hover:bg-blue-500 justfy-between modalHeader"></div>';
    `);
    writeFileSync(join(dir, 'plan.json'), JSON.stringify({
      id: 'audit-test',
      title: 'Audit Test',
      target: './app',
      pages: [{ id: 'p1', name: 'P1', path: '/index.html', patch: 'patches/main.js' }]
    }));

    const { stdout } = await execFileAsync('node', [serveCli, join(dir, 'plan.json'), '--check']);
    assert.match(stdout, /\.ant-drawer-head.*ant-drawer-header/);
    assert.match(stdout, /\.justfy-between.*justify-between/);
    assert.match(stdout, /\.modalHeader.*Drawer_modalHeader__3kA9z/);
    assert.doesNotMatch(stdout, /\.px-4\b/);
    assert.doesNotMatch(stdout, /\.hover:bg-blue-500/);

    for (const configDir of [join(dir, 'app'), work]) {
      const config = join(configDir, 'tailwind.config.js');
      writeFileSync(config, 'module.exports = {};\n');
      try {
        const { stdout } = await execFileAsync('node', [serveCli, join(dir, 'plan.json'), '--check']);
        assert.match(stdout, /校验通过/);
        assert.doesNotMatch(stdout, /样式自检/);
      } finally {
        rmSync(config);
      }
    }

    // Verify zero framework hardcoding in inject.js
    const injectSrc = readFileSync(join(root, 'skills/smyw/assets/inject.js'), 'utf8');
    assert.doesNotMatch(injectSrc, /ant-btn|el-button|ant-card|el-card|ant-tag|el-tag|ant-input|el-input/);
  });
} finally {
  rmSync(work, { recursive: true, force: true });
}

console.log(`\nPassed ${passed}/6 integration tests.`);
