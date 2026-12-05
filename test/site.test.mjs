/* 站点端到端测试：
 *  - 本地起静态服务 + 本地 fixture 站点
 *  - 校验 index.html 加载无报错、4 个便签链接可用
 *  - 校验自定义生成器产出的代码可用（语法 + URL 安全）
 *  - 校验收集台：解析 → 智能归类 → 多格式导出
 *  - 校验「完整采集」便签：IndexedDB 采集 + 一键发送到收集台
 */
import { chromium } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { startFixture } from './helpers.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const TMP = '/tmp/site-test-' + Date.now();
fs.cpSync(path.join(ROOT, 'site'), TMP, { recursive: true });

const { proc: fixtureProc, url: FIXTURE } = await startFixture();

/* ---- 本地静态服务（站点 + fixture 共用不同端口） ---- */
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.md': 'text/plain' };
const server = http.createServer((req, res) => {
  const p = path.join(TMP, decodeURIComponent(req.url.split('?')[0]) === '/' ? 'index.html' : decodeURIComponent(req.url.split('?')[0]));
  if (!p.startsWith(TMP) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) {
    res.writeHead(404); res.end('nf'); return;
  }
  res.writeHead(200, { 'content-type': (MIME[path.extname(p)] || 'application/octet-stream') + '; charset=utf-8' });
  res.end(fs.readFileSync(p));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const SITE = `http://127.0.0.1:${server.address().port}/`;

/* ---- 用本地地址重新构建便签（保证「发送到收集台」指向本地站点） ---- */
await new Promise((res, rej) => {
  const b = spawn('node', [path.join(ROOT, 'site/build-bookmarklets.mjs'), '--urls', SITE + ',https://fallback.example/', '--out', path.join(TMP, 'bookmarklets')], { stdio: 'inherit' });
  b.on('exit', (c) => (c === 0 ? res() : rej(new Error('build failed'))));
});

const browser = await chromium.launch({ headless: true, args: ['--disable-popup-blocking'] });
const page = await browser.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

await page.goto(SITE);
await sleep(700);

/* ---- 1) 便签链接 ---- */
const links = await page.evaluate(() => ['bm-full', 'bm-peek', 'bm-copy', 'bm-curl'].map((id) => {
  const a = document.getElementById(id);
  return { id, href: (a && a.getAttribute('href')) || '', title: (a && a.title) || '' };
}));
for (const l of links) console.log(`  ${l.id}: ${l.href.slice(0, 42)}… (${l.href.length} 字符)`);

/* ---- 2) 生成器 ---- */
await page.click('#gIdb');      // 关掉 IndexedDB
await page.click('#gIdb');      // 再打开
await page.selectOption('#gCookie', { label: '' }).catch(() => {});
await page.waitForTimeout(200);
const gen = await page.evaluate(() => {
  const code = document.getElementById('gPreview').textContent;
  const href = document.getElementById('gLink').getAttribute('href') || '';
  return { code, href };
});
const genBad = ['#', '%', '"', '<', '>', '&', '\\'].filter((c) => gen.href.includes(c));

/* ---- 2.5) 悬浮球坞入口 ---- */
const ballLinks = await page.evaluate(() => ({
  hasSection: /悬浮球坞/.test(document.body.innerText),
  extZip: !!document.querySelector('a[href$="sessionharvest-extension.zip"]'),
  userScript: !!document.querySelector('a[href*="sessionharvest-ball.user.js"]'),
}));
const userScriptResp = await page.request.get(SITE + 'userscript/sessionharvest-ball.user.js');
const userScriptBody = await userScriptResp.text();
const userScriptOk = userScriptResp.status() === 200
  && userScriptBody.includes('@match        http://*/*')
  && userScriptBody.includes('window.SessionHarvestBall')
  && userScriptBody.includes('window.__SH_FLOAT_AUTOMOUNT = true;');
console.log('  悬浮球章节:', JSON.stringify(ballLinks), '| 用户脚本 HTTP', userScriptResp.status(), userScriptBody.length, '字符');

/* ---- 3) 收集台解析 ---- */
await page.click('#btnSample');
await sleep(400);
const stats = await page.textContent('#stats');
const rows = await page.$$eval('#tokenTable tbody tr', (rs) => rs.length);
const kinds = await page.$$eval('#tokenTable tbody .tag', (ts) => ts.map((t) => t.textContent.trim()));

/* ---- 4) 导出格式 ---- */
const dl = page.waitForEvent('download', { timeout: 15000 });
await page.click('#exportBtns button:nth-child(2)'); // storage-state.json
const d = await dl;
const dlName = d.suggestedFilename();

/* ---- 5) 完整采集便签 + 发送到收集台 ---- */
const target = await browser.newPage();
await target.goto(FIXTURE + '/a');
await sleep(1500);
const fullCode = await page.evaluate(() => document.getElementById('bm-full').getAttribute('href'));
await target.evaluate((code) => { eval(code.replace(/^javascript:/, '')); }, fullCode);
await sleep(2500);
const panelText = await target.evaluate(() => {
  const b = document.querySelector('[data-sh-box]');
  return b ? b.innerText : '';
});
const idbState = (panelText.match(/IndexedDB:\s*(\w+)/) || [])[1];
const hasIdb = panelText.includes('demo-db');
const hasTokens = panelText.includes('access_token') && panelText.includes('refresh_token');

/* 点「发送到收集台」：便签会 window.open 收集台窗口并 postMessage 投递数据 */
const popupPromise = target.context().waitForEvent('page', { timeout: 15000 }).catch(() => null);
await target.evaluate(() => {
  const btns = Array.from(document.querySelectorAll('[data-sh-box] button'));
  const b = btns.find((x) => x.textContent.includes('发送到收集台'));
  if (b) b.click();
});
await sleep(2500);
const collector = await popupPromise;
let collectorHasData = 0;
if (collector) {
  await collector.waitForLoadState('domcontentloaded').catch(() => {});
  await sleep(1200);
  collectorHasData = await collector.evaluate(() => document.getElementById('paste').value.length);
  const rowsC = await collector.$$eval('#tokenTable tbody tr', (rs) => rs.length).catch(() => 0);
  console.log('  收集台弹窗数据长度:', collectorHasData, '| token 行数:', rowsC);
}

const checks = {
  '页面无 JS 报错': errors.length === 0,
  '4 个便签链接就绪': links.every((l) => l.href.startsWith('javascript:') && l.href.length > 500),
  '页面含悬浮球坞章节': ballLinks.hasSection,
  '悬浮球坞有插件与用户脚本入口': ballLinks.extZip && ballLinks.userScript,
  '用户脚本可下载且内容正确': userScriptOk,
  '生成器产物 URL 安全': genBad.length === 0,
  '生成器产物可执行': (() => { try { new Function(gen.href.replace(/^javascript:/, '')); return true; } catch (e) { return false; } })(),
  '收集台统计已渲染': /Cookie/.test(stats) && /识别到的凭据/.test(stats),
  'token 表有行': rows > 0,
  'token 已智能归类': kinds.includes('access_token') || kinds.includes('refresh_token'),
  '导出文件可下载': dlName === 'storage-state.json',
  '便签面板出现': panelText.length > 0,
  '便签采集到 IndexedDB': hasIdb && idbState === 'done',
  '便签采集到 token': hasTokens,
  '数据已送到收集台': collectorHasData > 100,
};
console.log('\n--- 校验 ---');
for (const [k, v] of Object.entries(checks)) console.log((v ? '  ✅ ' : '  ❌ ') + k);
if (errors.length) console.log('  JS 报错:', errors.slice(0, 5));
const ok = Object.values(checks).every(Boolean);
console.log(ok ? '\n✅ 站点端到端测试通过' : '\n❌ 站点端到端测试未通过');

await browser.close();
server.close();
fixtureProc.kill();
fs.rmSync(TMP, { recursive: true, force: true });
process.exit(ok ? 0 : 1);
