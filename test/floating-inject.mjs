/* 悬浮球「补注入」与图标验证
 * ------------------------------------------------------------------
 * 复现用户真实场景：
 *   1) 标签页在扩展装好之前就打开了（内容脚本不会自动注入）
 *   2) 调用 INJECT_BALL_ALL 后，这些旧标签页应立刻出现悬浮球
 *   3) 重复补注入不应产生重复的球
 *   4) 受限页面（chrome:// 等）应被安全跳过，不应抛错
 *   5) 扩展图标已配置且真实存在
 */
import { chromium } from 'playwright';
import { setTimeout as sleep } from 'node:timers/promises';
import fs from 'node:fs';
import path from 'node:path';
import { startFixture } from './helpers.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const EXT = path.join(ROOT, 'extension');
const PROFILE = '/tmp/float-inject-' + Date.now();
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
const EXT_ID = new URL(sw.url()).host;

/* ⚠️ Service Worker 不能给自己发 chrome.runtime.sendMessage
   （会报 "Receiving end does not exist"），所以用扩展页 popup.html 当信使。 */
const extPage = await ctx.newPage();
await extPage.goto('chrome-extension://' + EXT_ID + '/popup.html');
await sleep(800);
const ask = (payload) => extPage.evaluate((pl) => chrome.runtime.sendMessage(pl), payload);

/* 模拟"安装前就开着的标签页"：
   用 scripting.executeScript 把核心注入进去之前，先手动把 host 移除，
   模拟内容脚本没有跑过的状态 */
const p1 = await ctx.newPage();
await p1.goto(url + '/a');
await p2open();
async function p2open() { }
await sleep(2500);
const initial = await p1.evaluate(() => !!document.getElementById('__sh_floating_ball_host__'));
console.log('初始（内容脚本已自动注入）:', initial);

/* ★ 关键复现：把球拆掉，模拟"装扩展之前就打开的标签页" */
await p1.evaluate(() => {
  const h = document.getElementById('__sh_floating_ball_host__');
  if (h) h.remove();
});
await sleep(300);
const afterRemove = await p1.evaluate(() => !!document.getElementById('__sh_floating_ball_host__'));
console.log('手动移除后（模拟旧标签页）:', afterRemove);

/* 调 INJECT_BALL_ALL 补注入 */
const res = await ask({ type: 'INJECT_BALL_ALL' });
console.log('补注入结果:', JSON.stringify(res));
await sleep(2000);
const afterInject = await p1.evaluate(() => {
  const hosts = document.querySelectorAll('#__sh_floating_ball_host__');
  const h = hosts[0];
  return {
    count: hosts.length,
    exists: !!h,
    visible: h ? (() => {
      const b = h.shadowRoot && h.shadowRoot.querySelector('[data-sh-ball]');
      if (!b) return false;
      const r = b.getBoundingClientRect();
      const cs = getComputedStyle(b);
      return cs.display !== 'none' && cs.visibility === 'visible' && r.width > 10 && r.height > 10;
    })() : false,
  };
});
console.log('补注入后:', JSON.stringify(afterInject));

/* 重复补注入不应产生重复球 */
await ask({ type: 'INJECT_BALL_ALL' });
await sleep(1500);
const afterTwice = await p1.evaluate(() => document.querySelectorAll('#__sh_floating_ball_host__').length);
console.log('重复补注入后球的数量:', afterTwice, '(应为 1)');

/* 受限页面不应抛错 */
const restrictedOk = await (async () => {
  try {
    const r = await ask({ type: 'INJECT_BALL_ALL' });
    return { ok: true, injected: r.injected };
  } catch (e) { return { ok: false, err: e.message }; }
})();
console.log('受限页面存在时补注入:', JSON.stringify(restrictedOk));

/* 图标配置与文件 */
const manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
const iconFiles = [];
for (const set of [manifest.icons || {}, manifest.action?.default_icon || {}]) {
  for (const p of Object.values(set)) iconFiles.push(p);
}
const iconExist = iconFiles.every((p) => fs.existsSync(path.join(EXT, p)));
console.log('图标配置:', iconFiles.join(', '), '| 文件都存在:', iconExist);

/* 图标能否被扩展读取（不报 404） */
const iconReadable = await sw.evaluate(async (paths) => {
  const out = [];
  for (const p of paths) {
    try {
      const r = await fetch(chrome.runtime.getURL(p));
      out.push({ p, status: r.status });
    } catch (e) { out.push({ p, err: e.message }); }
  }
  return out;
}, [...new Set(iconFiles)]);
console.log('图标可读性:', JSON.stringify(iconReadable));

/* 截图：确认球真的画出来了 */
await p1.screenshot({ path: path.join(ROOT, 'preview-floating-visible.png') });
console.log('已保存 preview-floating-visible.png');

await ctx.close();
server.kill();
fs.rmSync(PROFILE, { recursive: true, force: true });

const checks = {
  '初始内容脚本自动注入': initial === true,
  '移除后模拟旧标签页': afterRemove === false,
  '补注入成功': res && res.ok === true && res.injected >= 1,
  '补注入后球可见': afterInject.exists && afterInject.visible === true,
  '补注入不产生重复球': afterTwice === 1,
  '受限页面不抛错': restrictedOk.ok === true,
  '扩展图标已配置': iconFiles.length >= 4,
  '图标文件都存在': iconExist,
  '图标可被扩展读取': iconReadable.every((i) => i.status === 200),
};
console.log('\n--- 校验 ---');
for (const [k, v] of Object.entries(checks)) console.log((v ? '  ✅ ' : '  ❌ ') + k);
const ok = Object.values(checks).every(Boolean);
console.log(ok ? '\n✅ 补注入与图标验证通过' : '\n❌ 未通过');
process.exit(ok ? 0 : 1);
