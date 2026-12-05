/* 线上验收：对已部署的真实站点跑一遍完整用户流程
 *   1. 首页可访问、无 JS 报错
 *   2. 4 个便签链接可拖拽（javascript: 且 URL 安全）
 *   3. 自定义生成器可生成可执行产物
 *   4. 收集台：导入 → 智能归类 → 多格式导出
 *   5. 完整采集便签：采集真实页面 → 弹窗投递到线上收集台
 */
import { chromium } from 'playwright';
import { startFixture } from './helpers.mjs';
import { setTimeout as sleep } from 'node:timers/promises';

const SITE = process.argv[2] || 'https://sessionharvest.surge.sh/';
console.log('线上验收目标:', SITE);

const { proc: fixtureProc, url: FIXTURE } = await startFixture();
const browser = await chromium.launch({ headless: true, args: ['--disable-popup-blocking'] });
const page = await browser.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

const resp = await page.goto(SITE, { waitUntil: 'domcontentloaded' });
console.log('  HTTP', resp.status());
await sleep(1500);

/* 1) 便签链接 */
const links = await page.evaluate(() => ['bm-full', 'bm-peek', 'bm-copy', 'bm-curl'].map((id) => {
  const a = document.getElementById(id);
  return { id, href: (a && a.getAttribute('href')) || '' };
}));
for (const l of links) console.log(`  ${l.id}: ${l.href.slice(0, 40)}… (${l.href.length})`);

/* 2) 生成器 */
await page.click('#gMask');
await sleep(200);
const gen = await page.evaluate(() => ({
  href: document.getElementById('gLink').getAttribute('href') || '',
  preview: document.getElementById('gPreview').textContent.slice(0, 60),
}));
const genBad = ['#', '%', '"', '<', '>', '&', '\\'].filter((c) => gen.href.includes(c));

/* 2.5) 悬浮球坞：章节 + 用户脚本可下载 */
const ballLinks = await page.evaluate(() => ({
  hasSection: /悬浮球坞/.test(document.body.innerText),
  extZip: !!document.querySelector('a[href$="sessionharvest-extension.zip"]'),
  userScript: !!document.querySelector('a[href*="sessionharvest-ball.user.js"]'),
}));
const usResp = await page.request.get(new URL('userscript/sessionharvest-ball.user.js', SITE).href);
const usBody = await usResp.text();
const userScriptOk = usResp.status() === 200
  && usBody.includes('@match        http://*/*')
  && usBody.includes('window.SessionHarvestBall')
  && usBody.includes('window.__SH_FLOAT_AUTOMOUNT = true;');
const zipResp = await page.request.get(new URL('downloads/sessionharvest-extension.zip', SITE).href);
console.log('  悬浮球章节:', JSON.stringify(ballLinks), '| 用户脚本 HTTP', usResp.status(), usBody.length, '字符 | 插件包 HTTP', zipResp.status());

/* 3) 收集台：示例数据 */
await page.click('#btnSample');
await sleep(600);
const stats = await page.textContent('#stats');
const rows = await page.$$eval('#tokenTable tbody tr', (rs) => rs.length);
const kinds = await page.$$eval('#tokenTable tbody .tag', (ts) => ts.map((t) => t.textContent.trim()));

/* 4) 导出 */
const dl = page.waitForEvent('download', { timeout: 20000 });
await page.click('#exportBtns button:nth-child(2)');
const d = await dl;

/* 5) 完整采集便签 → 线上收集台 */
const target = await browser.newPage();
await target.goto(FIXTURE + '/a');
await sleep(2000);
const fullHref = await page.evaluate(() => document.getElementById('bm-full').getAttribute('href'));
await target.evaluate((code) => { eval(code.replace(/^javascript:/, '')); }, fullHref);
await sleep(3000);
const panelText = await target.evaluate(() => {
  const b = document.querySelector('[data-sh-box]');
  return b ? b.innerText : '';
});
const idbState = (panelText.match(/IndexedDB:\s*(\w+)/) || [])[1];

const popupPromise = target.context().waitForEvent('page', { timeout: 20000 }).catch(() => null);
await target.evaluate(() => {
  const b = Array.from(document.querySelectorAll('[data-sh-box] button')).find((x) => x.textContent.includes('发送到收集台'));
  if (b) b.click();
});
const collector = await popupPromise;
let collectedLen = 0, collectorRows = 0, collectorUrl = '';
if (collector) {
  await collector.waitForLoadState('domcontentloaded').catch(() => {});
  await sleep(2500);
  collectorUrl = collector.url();
  collectedLen = await collector.evaluate(() => document.getElementById('paste').value.length).catch(() => 0);
  collectorRows = await collector.$$eval('#tokenTable tbody tr', (rs) => rs.length).catch(() => 0);
}

/* 4) 无扩展网页采集台（线上页面必须真的能用） */
const wcUrl = new URL('web-collector.html', SITE).href;
const wcResp = await page.goto(wcUrl, { waitUntil: 'domcontentloaded' });
await sleep(1200);
const wcState = await page.evaluate(async () => {
  const out = { hasApi: !!window.SHWebCollector, text: document.body.innerText };
  try {
    const ins = await window.SHWebCollector.buildInstructions();
    out.light = ins.light || '';
    out.selfLen = (ins.selfContained || '').length;
    out.ok = ins.ok;
  } catch (e) { out.err = String(e); }
  return out;
});
const harvesterResp = await page.request.get(new URL('assets/harvest-inline.js', SITE).href);
const harvesterBody = await harvesterResp.text();
console.log('  网页采集台 HTTP', wcResp.status(), '| 指令生成', wcState.ok, '| 轻量版', (wcState.light || '').length, '字符 | 自包含版', wcState.selfLen, '字符');

const checks = {
  '线上首页 200': resp.status() === 200,
  '线上网页采集台 200': wcResp.status() === 200,
  '线上网页采集台三条路线齐全': /CORS 借道/.test(wcState.text) && /目标页内自采集/.test(wcState.text) && /登录态盲测/.test(wcState.text),
  '线上网页采集台指令可生成': !!wcState.ok && wcState.light.startsWith('javascript:') && wcState.selfLen > 1000,
  '线上内联采集器可下载': harvesterResp.status() === 200 && harvesterBody.includes('SessionHarvestInline'),
  '页面无 JS 报错': errors.length === 0,
  '4 个便签链接就绪': links.every((l) => l.href.startsWith('javascript:') && l.href.length > 500),
  '线上页面含悬浮球坞章节': ballLinks.hasSection,
  '悬浮球坞入口齐全': ballLinks.extZip && ballLinks.userScript,
  '线上用户脚本可下载': userScriptOk,
  '线上插件包可下载': zipResp.status() === 200,
  '生成器产物 URL 安全': genBad.length === 0,
  '生成器产物可执行': (() => { try { new Function(gen.href.replace(/^javascript:/, '')); return true; } catch (e) { return false; } })(),
  '收集台统计已渲染': /Cookie/.test(stats),
  'token 表有行': rows > 0,
  'token 已智能归类': kinds.some((k) => /token|jwt/i.test(k)),
  '导出文件可下载': !!d.suggestedFilename(),
  '便签面板出现': panelText.length > 0,
  '便签采到 IndexedDB': idbState === 'done' && panelText.includes('demo-db'),
  '便签采到 token': panelText.includes('access_token'),
  '便签投递到线上收集台': collectedLen > 100 && collectorRows > 0,
};
console.log('\n--- 校验 ---');
for (const [k, v] of Object.entries(checks)) console.log((v ? '  ✅ ' : '  ❌ ') + k);
if (errors.length) console.log('  JS 报错:', errors.slice(0, 5));
if (collectorUrl) console.log('  收集台窗口:', collectorUrl);

const ok = Object.values(checks).every(Boolean);
console.log(ok ? '\n✅ 线上验收通过' : '\n❌ 线上验收未通过');

await browser.close();
fixtureProc.kill();
process.exit(ok ? 0 : 1);
