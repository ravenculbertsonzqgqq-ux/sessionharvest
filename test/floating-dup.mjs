/* 严格验证：补注入不会产生【两个球】
 * ------------------------------------------------------------------
 * 风险点：floating.js 有一条「退化路径」—— 若隔离世界里找不到
 *         window.SessionHarvestBall，就往【页面主世界】注入 <script src>。
 *         如果补注入时走了这条路，DOM 里就会出现两个悬浮球（一个隔离世界、
 *         一个主世界），用户会看到两个球叠在一起。
 *
 * 验证：
 *   1) 补注入后 DOM 里 id=__sh_floating_ball_host__ 的元素必须恰好 1 个
 *   2) 页面主世界里不能出现 SessionHarvestBall（说明没走退化路径）
 *   3) 页面里不能有 <script src="...floating-ball.js"> 残留
 *   4) 连点多次补注入，仍然是 1 个球
 */
import { chromium } from 'playwright';
import { setTimeout as sleep } from 'node:timers/promises';
import fs from 'node:fs';
import path from 'node:path';
import { startFixture } from './helpers.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const EXT = path.join(ROOT, 'extension');
const PROFILE = '/tmp/float-dup-' + Date.now();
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
await sleep(2500);

const probe = () => p.evaluate(() => {
  const hosts = document.querySelectorAll('#__sh_floating_ball_host__');
  const scripts = [...document.querySelectorAll('script[src*="floating-ball"]')].map((s) => s.src);
  return {
    hostCount: hosts.length,
    /* 主世界是否被污染（不该有） */
    mainWorldApi: typeof window.SessionHarvestBall !== 'undefined',
    injectedScripts: scripts,
    /* 每个 host 里的球是否可见 */
    balls: [...hosts].map((h) => {
      const b = h.shadowRoot && h.shadowRoot.querySelector('[data-sh-ball]');
      if (!b) return { visible: false };
      const r = b.getBoundingClientRect();
      return { visible: r.width > 10 && r.height > 10, w: Math.round(r.width) };
    }),
  };
});

console.log('初始:', JSON.stringify(await probe()));

/* 连点 3 次补注入 */
for (let i = 0; i < 3; i++) {
  await sw.evaluate(async () => {
    const tabs = await chrome.tabs.query({});
    const t = tabs.find((x) => x.url && x.url.includes('/a'));
    await chrome.scripting.executeScript({
      target: { tabId: t.id },
      files: ['content/floating-ball.js', 'content/floating.js'],
    });
  });
  await sleep(900);
  console.log(`补注入第 ${i + 1} 次:`, JSON.stringify(await probe()));
}

/* 再模拟"用户删掉了球"，补注入应救回来且仍只有 1 个 */
await p.evaluate(() => {
  const h = document.getElementById('__sh_floating_ball_host__');
  if (h) h.remove();
});
await sleep(300);
await sw.evaluate(async () => {
  const tabs = await chrome.tabs.query({});
  const t = tabs.find((x) => x.url && x.url.includes('/a'));
  await chrome.scripting.executeScript({
    target: { tabId: t.id },
    files: ['content/floating-ball.js', 'content/floating.js'],
  });
});
await sleep(1500);
const after = await probe();
console.log('删除后补注入:', JSON.stringify(after));

await ctx.close();
server.kill();
fs.rmSync(PROFILE, { recursive: true, force: true });

const checks = {
  '始终只有 1 个悬浮球': after.hostCount === 1,
  '页面主世界未被污染': after.mainWorldApi === false,
  '无注入脚本残留': after.injectedScripts.length === 0,
  '球可见': after.balls.length === 1 && after.balls[0].visible === true,
};
console.log('\n--- 校验 ---');
for (const [k, v] of Object.entries(checks)) console.log((v ? '  ✅ ' : '  ❌ ') + k);
const ok = Object.values(checks).every(Boolean);
console.log(ok ? '\n✅ 补注入不会产生重复球' : '\n❌ 存在重复球或主世界污染');
process.exit(ok ? 0 : 1);
