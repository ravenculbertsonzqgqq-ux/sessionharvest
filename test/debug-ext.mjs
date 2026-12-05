import { chromium } from 'playwright';
import { setTimeout as sleep } from 'node:timers/promises';
import fs from 'node:fs';
import path from 'node:path';
import { startFixture } from './helpers.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const EXT = path.join(ROOT, 'extension');
const PROFILE = '/tmp/ext-dbg-' + Date.now();
fs.rmSync(PROFILE, { recursive: true, force: true });

const { proc: server, url } = await startFixture();

const ctx = await chromium.launchPersistentContext(PROFILE, {
  channel: 'chromium', headless: true,
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
});

let [sw] = ctx.serviceWorkers();
if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 15000 });
const extId = new URL(sw.url()).host;
console.log('SW url:', sw.url());

/* 1) SW 里能否 import exporter.js */
try {
  const keys = await sw.evaluate(async () => {
    const m = await import(chrome.runtime.getURL('exporter.js'));
    return Object.keys(m);
  });
  console.log('✅ exporter.js 在 SW 中可导入:', keys.join(', '));
} catch (e) {
  console.log('❌ exporter.js 导入失败:', e.message);
}

/* 1b) 关键 API 是否存在 */
try {
  const apis = await sw.evaluate(() => ({
    debugger: typeof chrome.debugger,
    debuggerOnEvent: typeof chrome.debugger?.onEvent,
    webRequest: typeof chrome.webRequest,
    scripting: typeof chrome.scripting,
    cookies: typeof chrome.cookies,
    downloads: typeof chrome.downloads,
  }));
  console.log('APIs:', JSON.stringify(apis));
} catch (e) { console.log('API 探测失败:', e.message); }

try {
  const booted = await sw.evaluate(() => globalThis.__SH_BOOTED);
  console.log('SW 模块是否执行过:', booted);
} catch (e) { console.log('BOOT 探测失败:', e.message); }

/* 2) SW 是否活着 */
try {
  const alive = await sw.evaluate(() => typeof chrome.runtime.onMessage.addListener);
  console.log('✅ SW 存活:', alive);
} catch (e) {
  console.log('❌ SW 无法执行:', e.message);
}

/* 3) 发一个最简消息 */
const msgResult = await sw.evaluate(() => new Promise((res) => {
  const t = setTimeout(() => res({ timeout: true }), 5000);
  chrome.runtime.sendMessage({ type: 'PING' }, (r) => { clearTimeout(t); res({ r, err: chrome.runtime.lastError?.message }); });
}));
console.log('PING 结果:', JSON.stringify(msgResult));

/* 3b) 从 popup 侧发 PING */
{
  const pp = await ctx.newPage();
  await pp.goto(`chrome-extension://${extId}/popup.html`);
  await sleep(800);
  const ping = await pp.evaluate(() => new Promise((res) => {
    const t = setTimeout(() => res({ timeout: true }), 6000);
    chrome.runtime.sendMessage({ type: 'PING' }, (r) => { clearTimeout(t); res({ r, err: chrome.runtime.lastError?.message }); });
  }));
  console.log('popup PING:', JSON.stringify(ping));
  try {
    console.log('SW 收到消息数:', await sw.evaluate(() => globalThis.__SH_MSG_COUNT));
  } catch (e) { console.log('计数读取失败:', e.message); }
  console.log('serviceWorkers 数量:', ctx.serviceWorkers().length);
}

/* 4) 打开目标页并从 popup 侧发 SCAN */
const p = await ctx.newPage();
await p.goto(url + '/a');
await sleep(1500);

const popup = await ctx.newPage();
popup.on('console', (m) => console.log('[popup console]', m.type(), m.text()));
popup.on('pageerror', (e) => console.log('[popup error]', e.message));
await popup.goto(`chrome-extension://${extId}/popup.html`);
await sleep(1000);

const scanMsg = await popup.evaluate(() => new Promise((res) => {
  const t = setTimeout(() => res({ timeout: true, status: document.getElementById('status').textContent }), 25000);
  chrome.runtime.sendMessage({ type: 'SCAN', scope: 'current' }, (r) => {
    clearTimeout(t);
    res({ r: r ? { ok: r.ok, error: r.error, pages: r.bundle?.pages?.length } : null, err: chrome.runtime.lastError?.message });
  });
}));
console.log('SCAN 结果:', JSON.stringify(scanMsg).slice(0, 600));
try {
  const b = await popup.evaluate(() => new Promise((r) => chrome.runtime.sendMessage({ type: 'SCAN', scope: 'all' }, (x) => r(x.bundle))));
  console.log('页面明细:', JSON.stringify((b?.pages || []).map((p) => ({ url: p.url, error: p.error, origin: p.origin, ls: Object.keys(p.localStorage || {}).length, env: !!p.env })), null, 1));
} catch (e) { console.log('明细失败:', e.message); }

await ctx.close();
server.kill();
process.exit(0);
