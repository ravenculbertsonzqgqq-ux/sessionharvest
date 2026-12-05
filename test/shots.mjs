/* 生成悬浮球与首页截图（用于交付预览） */
import { chromium } from 'playwright';
import { setTimeout as sleep } from 'node:timers/promises';
import fs from 'node:fs';
import path from 'node:path';
import { startFixture } from './helpers.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const EXT = path.join(ROOT, 'extension');
const PROFILE = '/tmp/float-shot-' + Date.now();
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

const p = await ctx.newPage();
await p.goto(url + '/a');
await sleep(3500);

/* 展开面板 */
await p.evaluate(() => {
  const host = document.getElementById('__sh_floating_ball_host__');
  const ball = host.shadowRoot.querySelector('[data-sh-ball]');
  const r = ball.getBoundingClientRect();
  const o = { bubbles: true, clientX: r.left + 20, clientY: r.top + 20, pointerId: 1, button: 0, isPrimary: true };
  ball.dispatchEvent(new PointerEvent('pointerdown', o));
  ball.dispatchEvent(new PointerEvent('pointerup', o));
});
await sleep(1000);
await p.evaluate(() => {
  const host = document.getElementById('__sh_floating_ball_host__');
  host.shadowRoot.querySelector('[data-sh-act="collect"]').click();
});
await sleep(4500);

await p.screenshot({ path: path.join(ROOT, 'preview-floating-ball.png') });
console.log('已保存 preview-floating-ball.png');

/* 首页截图 */
const site = await ctx.newPage();
await site.setViewportSize({ width: 1280, height: 1200 });
await site.goto('https://ravenculbertsonzqgqq-ux.github.io/sessionharvest/', { waitUntil: 'domcontentloaded' });
await sleep(2500);
await site.evaluate(() => {
  const h = [...document.querySelectorAll('h2')].find((x) => /悬浮球坞/.test(x.textContent));
  if (h) h.scrollIntoView({ block: 'start' });
});
await sleep(600);
await site.screenshot({ path: path.join(ROOT, 'preview-floating-section.png') });
console.log('已保存 preview-floating-section.png');

await ctx.close();
server.kill();
fs.rmSync(PROFILE, { recursive: true, force: true });
