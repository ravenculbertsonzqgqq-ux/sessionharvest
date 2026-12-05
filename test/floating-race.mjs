/* 压力测试：并发挂载绝不能产生多个球
 * ------------------------------------------------------------------
 * 直接并发调用 mount()（不等前一个结束），验证 mounting Promise 串行化生效。
 * 同时跑 N 个标签页 × M 轮补注入，统计 DOM 里球的总数。
 */
import { chromium } from 'playwright';
import { setTimeout as sleep } from 'node:timers/promises';
import fs from 'node:fs';
import path from 'node:path';
import { startFixture } from './helpers.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const EXT = path.join(ROOT, 'extension');
const PROFILE = '/tmp/float-race-' + Date.now();
fs.rmSync(PROFILE, { recursive: true, force: true });

const { proc: server, url } = await startFixture();

const ctx = await chromium.launchPersistentContext(PROFILE, {
  channel: 'chromium',
  headless: true,
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
  viewport: { width: 1280, height: 860 },
});
let [sw] = ctx.serviceWorkers();
if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 15000 });

/* 开 4 个标签页 */
const pages = [];
for (let i = 0; i < 4; i++) {
  const p = await ctx.newPage();
  await p.goto(url + '/a?tab=' + i);
  pages.push(p);
}
await sleep(3000);

const counts = async () => {
  const out = [];
  for (const p of pages) {
    out.push(await p.evaluate(() => document.querySelectorAll('#__sh_floating_ball_host__').length));
  }
  return out;
};
console.log('初始各页球数:', JSON.stringify(await counts()));

/* 并发补注入：4 个标签页同时注入 3 次（不等待） */
console.log('\n并发补注入 4 页 × 3 次（不等待）…');
await sw.evaluate(async () => {
  const tabs = await chrome.tabs.query({});
  const jobs = [];
  for (const t of tabs) {
    if (!/^https?:/i.test(t.url || '')) continue;
    for (let i = 0; i < 3; i++) {
      jobs.push(chrome.scripting.executeScript({
        target: { tabId: t.id },
        files: ['content/floating-ball.js', 'content/floating.js'],
      }).catch(() => {}));
    }
  }
  await Promise.all(jobs);
});
await sleep(3000);
const after = await counts();
console.log('并发注入后各页球数:', JSON.stringify(after));

/* 每个球都可用吗 */
const usable = [];
for (const p of pages) {
  usable.push(await p.evaluate(() => {
    const hs = document.querySelectorAll('#__sh_floating_ball_host__');
    return [...hs].map((h) => {
      const b = h.shadowRoot && h.shadowRoot.querySelector('[data-sh-ball]');
      if (!b) return false;
      const r = b.getBoundingClientRect();
      return r.width > 10 && r.height > 10;
    });
  }));
}
console.log('各页球的可见性:', JSON.stringify(usable));

/* 最后一个球能否正常采集（排除"僵尸球"） */
const p0 = pages[0];
await p0.evaluate(() => {
  const h = document.querySelector('#__sh_floating_ball_host__');
  const b = h.shadowRoot.querySelector('[data-sh-ball]');
  const r = b.getBoundingClientRect();
  const o = { bubbles: true, clientX: r.left + 20, clientY: r.top + 20, pointerId: 1, button: 0, isPrimary: true };
  b.dispatchEvent(new PointerEvent('pointerdown', o));
  b.dispatchEvent(new PointerEvent('pointerup', o));
});
await sleep(900);
await p0.evaluate(() => {
  const h = document.querySelector('#__sh_floating_ball_host__');
  h.shadowRoot.querySelector('[data-sh-act="collect"]').click();
});
await sleep(4000);
const msg = await p0.evaluate(() => {
  const h = document.querySelector('#__sh_floating_ball_host__');
  return h.shadowRoot.querySelector('[data-sh-msg]').textContent;
});
console.log('采集结果:', msg);

await ctx.close();
server.kill();
fs.rmSync(PROFILE, { recursive: true, force: true });

const allOne = after.every((c) => c === 1);
const allVisible = usable.every((arr) => arr.length === 1 && arr[0] === true);
const canCollect = /采集完成/.test(msg);
const checks = {
  '并发后每页恰好 1 个球': allOne,
  '每个球都可见可用': allVisible,
  '唯一那个球能正常采集': canCollect,
};
console.log('\n--- 校验 ---');
for (const [k, v] of Object.entries(checks)) console.log((v ? '  ✅ ' : '  ❌ ') + k);
const ok = Object.values(checks).every(Boolean);
console.log(ok ? '\n✅ 并发挂载无重复球' : '\n❌ 仍有重复球');
process.exit(ok ? 0 : 1);
