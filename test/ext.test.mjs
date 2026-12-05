import { chromium } from 'playwright';
import { setTimeout as sleep } from 'node:timers/promises';
import fs from 'node:fs';
import path from 'node:path';
import { startFixture } from './helpers.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const EXT = path.join(ROOT, 'extension');
const PROFILE = '/tmp/ext-profile-' + Date.now();
fs.rmSync(PROFILE, { recursive: true, force: true });

const { proc: server, url } = await startFixture();

const ctx = await chromium.launchPersistentContext(PROFILE, {
  channel: 'chromium',
  headless: true,
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
});

let [sw] = ctx.serviceWorkers();
if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 15000 });
const extId = new URL(sw.url()).host;
console.log('扩展 ID:', extId);

const p1 = await ctx.newPage();
await p1.goto(url + '/a');
const p2 = await ctx.newPage();
await p2.goto(url + '/b');
await sleep(1800);

const popup = await ctx.newPage();
await popup.goto(`chrome-extension://${extId}/popup.html`);
await popup.waitForTimeout(800);
await popup.click('#scanAll');
await popup.waitForFunction(() => /标签页/.test(document.getElementById('status').textContent), { timeout: 30000 }).catch(() => {});
await sleep(1500);

console.log('状态:', await popup.textContent('#status'));

/* ---- 1) 采集结果 ---- */
const scanResult = await popup.evaluate(async () => {
  const res = await new Promise((r) => chrome.runtime.sendMessage({ type: 'SCAN', scope: 'all' }, r));
  return res.bundle;
});
const idbJson = JSON.stringify(scanResult.pages.map((p) => p.indexedDB || []));
const idxJson = JSON.stringify(scanResult.tokenIndex || []);
const envJson = JSON.stringify(scanResult.pages.map((p) => p.env || {}));

/* ---- 2) 导出格式 ---- */
const fmt = await popup.evaluate(async () => {
  const m = await import('./exporter.js');
  const bundle = await new Promise((r) => chrome.runtime.sendMessage({ type: 'SCAN', scope: 'all' }, (x) => r(x.bundle)));
  const state = m.toPlaywrightState(bundle);
  const netscape = m.toNetscape(bundle.cookies);
  const zip = m.makeZip([{ name: 'a.json', data: '{"a":1}' }, { name: 'b.txt', data: 'hello' }]);
  const zipBytes = new Uint8Array(await zip.arrayBuffer()).slice(0, 4);
  const enc = await m.encryptBundle({ hello: 'world' }, 'pw123');
  const dec = await m.decryptBundle(enc, 'pw123');
  const curl = m.toCurl({ method: 'POST', url: 'https://api.x.com/a?b=1', headers: { Authorization: 'Bearer t', 'content-length': '5' }, postData: '{"a":1}' });
  return {
    stateCookieCount: state.cookies.length,
    stateOrigins: state.origins.map((o) => o.origin),
    stateHasLs: state.origins.some((o) => o.localStorage.some((x) => x.name === 'access_token')),
    netscapeHasSession: netscape.includes('session'),
    netscapeSample: netscape.split('\n').slice(4, 7).join(' | '),
    zipMagic: Array.from(zipBytes),
    encOk: dec.hello === 'world' && enc.encrypted === true,
    curl,
    masked: JSON.stringify(m.maskTokens({ access_token: 'abcdefghijklmnopqrst' })).includes('***'),
  };
});

/* ---- 3) 恢复 ---- */
const restore = await popup.evaluate(async (bundle) => {
  const res = await new Promise((r) => chrome.runtime.sendMessage({ type: 'RESTORE', bundle, tabId: null }, r));
  return res.report;
}, scanResult);

console.log('\n--- 采集 ---');
console.log('  IndexedDB demo-db:', idbJson.includes('demo-db'));
console.log('  tokenIndex 含 IndexedDB 内 sk_live_:', idxJson.includes('sk_live_abcdef123456'));
console.log('  tokenIndex 含 access_token:', idxJson.includes('access_token'));
console.log('  tokenIndex 含 HttpOnly session:', idxJson.includes('session'));
console.log('  环境指纹线索(UA/时区/分辨率):', envJson.includes('userAgent') && envJson.includes('timezone'));
console.log('\n--- 导出格式 ---');
console.log('  Playwright state cookie 数:', fmt.stateCookieCount, '| origins:', fmt.stateOrigins.join(','), '| 含 access_token:', fmt.stateHasLs);
console.log('  cookies.txt 样本:', fmt.netscapeSample);
console.log('  ZIP 魔数:', fmt.zipMagic.join(','), fmt.zipMagic.join(',') === '80,75,3,4' ? '✅' : '❌');
console.log('  加密→解密往返:', fmt.encOk ? '✅' : '❌');
console.log('  脱敏:', fmt.masked ? '✅' : '❌');
console.log('  cURL 样例:', fmt.curl);
console.log('\n--- 恢复 ---');
console.log('  cookiesSet:', restore.cookiesSet, '失败:', restore.cookiesFailed.length);

const checks = {
  '扫描到 IndexedDB': idbJson.includes('demo-db'),
  'IndexedDB 内 token 被识别': idxJson.includes('sk_live_abcdef123456'),
  'localStorage token 被识别': idxJson.includes('access_token'),
  'HttpOnly cookie 被识别': idxJson.includes('session'),
  '环境指纹线索已采集': envJson.includes('userAgent') && envJson.includes('timezone'),
  'Playwright state 含 cookie+origin': fmt.stateCookieCount > 0 && fmt.stateOrigins.length > 0,
  'state 含 localStorage access_token': fmt.stateHasLs,
  'cookies.txt 含 session': fmt.netscapeHasSession,
  'ZIP 格式合法': fmt.zipMagic.join(',') === '80,75,3,4',
  '加密往返正确': fmt.encOk,
  '脱敏生效': fmt.masked,
  'cURL 含 Authorization': fmt.curl.includes('Bearer t'),
  '恢复写入 cookie': restore.cookiesSet > 0,
};
console.log('\n--- 校验 ---');
for (const [k, v] of Object.entries(checks)) console.log((v ? '  ✅ ' : '  ❌ ') + k);
const ok = Object.values(checks).every(Boolean);
console.log(ok ? '\n✅ 插件 v2 端到端测试通过' : '\n❌ 插件 v2 端到端测试未通过');

await ctx.close();
server.kill();
process.exit(ok ? 0 : 1);
