/* 精确验证：重复注入时的防重入行为
 * ------------------------------------------------------------------
 * 问题：core 顶部有 `if (window.__shFloatingBallLoaded) return;`。
 *      那么「先注入 → 移除 DOM → 再注入」会不会因为守卫而装不上？
 *      这直接决定 auto-inject 补注入对用户是否真的有效。
 * 验证：
 *   A) 连续两次注入 → 球的数量（应恒为 1，不能出现两个球）
 *   B) 注入 → 移除 DOM → 再注入 → 球是否回来
 *   C) 隔离世界标志是否跨注入保留
 */
import { chromium } from 'playwright';
import { setTimeout as sleep } from 'node:timers/promises';
import fs from 'node:fs';
import path from 'node:path';
import { startFixture } from './helpers.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const EXT = path.join(ROOT, 'extension');
const PROFILE = '/tmp/float-guard-' + Date.now();
fs.rmSync(PROFILE, { recursive: true, force: true });

const { proc: server, url } = await startFixture();

const ctx = await chromium.launchPersistentContext(PROFILE, {
  channel: 'chromium',
  headless: true,
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
});
let [sw] = ctx.serviceWorkers();
if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 15000 });
const EXT_ID = new URL(sw.url()).host;

const p = await ctx.newPage();
await p.goto(url + '/a');
await sleep(2500);

const count = () => p.evaluate(() => document.querySelectorAll('#__sh_floating_ball_host__').length);
const flag = () => p.evaluate(() => {
  /* 主世界看不到隔离世界的 window 属性，这里用 DOM 侧写标记来间接观察 */
  return { hosts: document.querySelectorAll('#__sh_floating_ball_host__').length };
});

console.log('A) 初始:', await count());

/* 直接从 SW 调 chrome.scripting.executeScript 注入（与后台补注入同一条路径） */
const inject = async () => {
  return sw.evaluate(async () => {
    const tabs = await chrome.tabs.query({});
    const t = tabs.find((x) => x.url && x.url.includes('/a'));
    await chrome.scripting.executeScript({
      target: { tabId: t.id },
      files: ['content/floating-ball.js', 'content/floating.js'],
    });
    return true;
  });
};

await inject();
await sleep(1200);
console.log('B) 第一次补注入后:', await count(), '(应为 1)');

await inject();
await sleep(1200);
console.log('C) 第二次补注入后:', await count(), '(应为 1，不能有重复球)');

/* 移除 DOM 后再注入 —— 这是「用户手动删了球」或「守卫挡住」的关键场景 */
await p.evaluate(() => {
  const h = document.getElementById('__sh_floating_ball_host__');
  if (h) h.remove();
});
await sleep(300);
console.log('D) 移除 DOM 后:', await count(), '(应为 0)');

await inject();
await sleep(1500);
const after = await count();
console.log('E) 移除后再注入:', after, after === 1 ? '(✅ 球回来了)' : '(❌ 守卫挡住了，补注入无效)');

/* 球回来后是否可用 */
const usable = await p.evaluate(() => {
  const h = document.getElementById('__sh_floating_ball_host__');
  if (!h || !h.shadowRoot) return { ok: false };
  const b = h.shadowRoot.querySelector('[data-sh-ball]');
  const r = b.getBoundingClientRect();
  return { ok: true, w: Math.round(r.width), h: Math.round(r.height), badge: h.shadowRoot.querySelector('[data-sh-badge]').textContent };
});
console.log('F) 补回的球是否可用:', JSON.stringify(usable));

await ctx.close();
server.kill();
fs.rmSync(PROFILE, { recursive: true, force: true });

const ok = after === 1 && usable.ok && usable.w > 10;
console.log(ok ? '\n✅ 防重入行为正确' : '\n❌ 防重入行为有问题');
process.exit(ok ? 0 : 1);
