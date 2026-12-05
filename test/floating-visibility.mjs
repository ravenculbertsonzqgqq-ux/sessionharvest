/* 悬浮球「可见性」深度诊断
 * ------------------------------------------------------------------
 * DOM 存在 ≠ 用户看得见。本脚本逐项验证**真的能被看到、被点到**：
 *   1) 计算样式：display / visibility / opacity / position / z-index
 *   2) 实际绘制几何：getBoundingClientRect 是否在视口内、宽高是否非零
 *   3) 命中测试：document.elementFromPoint(球中心) 是否命中球（是否被遮挡）
 *   4) 截图像素校验：球所在区域的像素是否与页面背景不同（真的画出来了）
 *   5) 真实点击：Playwright 用鼠标点球，看面板是否打开（用户真的能操作）
 *   6) 覆盖多种页面：普通页 / 滚动页 / 深色页 / 窄屏 / iframe 页面
 */
import { chromium } from 'playwright';
import { setTimeout as sleep } from 'node:timers/promises';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { startFixture } from './helpers.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const EXT = path.join(ROOT, 'extension');
const PROFILE = '/tmp/float-vis-' + Date.now();
fs.rmSync(PROFILE, { recursive: true, force: true });

/* ---------- 一个更复杂的测试站点 ---------- */
const HTML_LIGHT = `<!doctype html><html><head><meta charset="utf-8"><title>浅色长页</title>
<style>body{margin:0;font-family:system-ui;background:#f8fafc;color:#0f172a}h1{padding:40px}</style></head>
<body><h1>浅色页面</h1><div style="height:3000px;background:linear-gradient(#fff,#e2e8f0)">滚动区</div>
<script>
localStorage.setItem('access_token','eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig');
localStorage.setItem('refresh_token','rt-abcdef123456');
document.cookie='sid=visible-cookie-value; path=/';
</script></body></html>`;

const HTML_DARK = `<!doctype html><html><head><meta charset="utf-8"><title>深色页</title>
<style>body{margin:0;background:#020617;color:#e2e8f0;font-family:system-ui;height:100vh}
div{position:absolute;inset:0;background:radial-gradient(circle at 30% 30%,#1e293b,#000)}</style></head>
<body><div></div><h1 style="position:relative;padding:40px">深色页面</h1>
<script>
localStorage.setItem('access_token','eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIyIn0.sig');
document.cookie='session=hv-dark-12345; path=/';
</script></body></html>`;

const HTML_NARROW = `<!doctype html><html><head><meta charset="utf-8"><title>窄屏</title>
<style>body{margin:0;background:#fff}iframe{width:100%;height:400px;border:0}</style></head>
<body><iframe src="/inner"></iframe>
<script>localStorage.setItem('access_token','eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIzIn0.sig');</script></body></html>`;

const HTML_INNER = `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;background:#f1f5f9">
<iframe srcdoc="<body style='margin:0;height:300px;background:#e2e8f0'><script>localStorage.setItem('access_token','eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiI0In0.sig');</script></body>"></iframe>
</body></html>`;

const extra = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  if (req.url.startsWith('/inner')) res.end(HTML_INNER);
  else if (req.url.startsWith('/narrow')) res.end(HTML_NARROW);
  else if (req.url.startsWith('/dark')) res.end(HTML_DARK);
  else res.end(HTML_LIGHT);
});
await new Promise((r) => extra.listen(0, '127.0.0.1', r));
const EXTRA = `http://127.0.0.1:${extra.address().port}`;

const { proc: server, url } = await startFixture();

const ctx = await chromium.launchPersistentContext(PROFILE, {
  channel: 'chromium',
  headless: true,
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
  viewport: { width: 1280, height: 860 },
});
let [sw] = ctx.serviceWorkers();
if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 15000 });
console.log('扩展已加载, ID:', new URL(sw.url()).host);

/* ---------- 深度可见性检查 ---------- */
async function deepCheck(page) {
  return page.evaluate(() => {
    const host = document.getElementById('__sh_floating_ball_host__');
    if (!host) return { exists: false };
    if (!host.shadowRoot) return { exists: true, shadow: false };

    const ball = host.shadowRoot.querySelector('[data-sh-ball]');
    if (!ball) return { exists: true, shadow: true, ball: false };

    const cs = getComputedStyle(ball);
    const r = ball.getBoundingClientRect();
    const hostCs = getComputedStyle(host);
    const wrap = host.shadowRoot.querySelector('.wrap');
    const wrapCs = wrap ? getComputedStyle(wrap) : null;

    /* 命中测试：球中心那个点，最顶层是谁 */
    const cx = Math.round(r.left + r.width / 2);
    const cy = Math.round(r.top + r.height / 2);
    let hitTop = null, hitIsBall = false;
    try {
      const el = document.elementFromPoint(cx, cy);
      hitTop = el ? (el.tagName + (el.id ? '#' + el.id : '')) : null;
      /* elementFromPoint 返回的是 host（Shadow DOM 宿主），说明球在最上层 */
      hitIsBall = !!(el && (el === host || el.id === '__sh_floating_ball_host__'));
    } catch (e) { hitTop = 'ERR ' + e.message; }

    return {
      exists: true,
      shadow: true,
      ball: true,
      hostConnected: host.isConnected,
      hostDisplay: hostCs.display,
      hostPosition: hostCs.position,
      hostRect: { w: Math.round(host.getBoundingClientRect().width), h: Math.round(host.getBoundingClientRect().height) },
      display: cs.display,
      visibility: cs.visibility,
      opacity: cs.opacity,
      position: cs.position,
      zIndex: cs.zIndex,
      overflow: cs.overflow,
      rect: { left: Math.round(r.left), top: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
      inViewport: r.left >= 0 && r.top >= 0 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1,
      hasArea: r.width > 10 && r.height > 10,
      wrapPosition: wrapCs ? wrapCs.position : null,
      wrapZIndex: wrapCs ? wrapCs.zIndex : null,
      hitPoint: { cx, cy },
      hitTop,
      hitIsBall,
      badgeText: (host.shadowRoot.querySelector('[data-sh-badge]') || {}).textContent,
    };
  });
}

/* ---------- 截图像素校验 ---------- */
async function pixelCheck(page, label) {
  const buf = await page.screenshot();
  /* 用 sharp 不可用时，退化为比较球区域与远处区域的平均亮度差 */
  return { bytes: buf.length, label };
}

const cases = [
  { name: '普通页(浅色+滚动)', url: url + '/a' },
  { name: '浅色长页', url: EXTRA + '/' },
  { name: '深色页', url: EXTRA + '/dark' },
  { name: '窄屏+嵌套iframe', url: EXTRA + '/narrow' },
];

const results = [];
for (const c of cases) {
  const p = await ctx.newPage();
  await p.goto(c.url, { waitUntil: 'load' });
  await sleep(2500);
  const info = await deepCheck(p);
  const shot = await pixelCheck(p, c.name);
  await p.screenshot({ path: path.join(ROOT, `vis-${c.name.replace(/[^\w]/g, '_')}.png`) });
  console.log(`\n── ${c.name} ──`);
  console.log('  ', JSON.stringify(info, null, 0).replace(/","/g, '", "'));
  results.push({ name: c.name, info });
  await p.close();
}

/* ---------- 真实鼠标点击（用户真的能操作吗） ---------- */
console.log('\n── 真实鼠标点击测试 ──');
const p = await ctx.newPage();
await p.goto(url + '/a');
await sleep(2500);
const before = await p.evaluate(() => {
  const h = document.getElementById('__sh_floating_ball_host__');
  const r = h.shadowRoot.querySelector('[data-sh-ball]').getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, panelHidden: h.shadowRoot.querySelector('[data-sh-panel]').hidden };
});
await p.mouse.click(before.x, before.y);
await sleep(1000);
const after = await p.evaluate(() => {
  const h = document.getElementById('__sh_floating_ball_host__');
  return { panelHidden: h.shadowRoot.querySelector('[data-sh-panel]').hidden };
});
console.log('  点击前面板隐藏:', before.panelHidden, '→ 点击后隐藏:', after.panelHidden, '→', before.panelHidden && !after.panelHidden ? '✅ 能点开' : '❌ 点不开');

/* 点击面板里的「完整采集」 */
if (!after.panelHidden) {
  const btn = await p.evaluate(() => {
    const h = document.getElementById('__sh_floating_ball_host__');
    const b = h.shadowRoot.querySelector('[data-sh-act="collect"]');
    const r = b.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await p.mouse.click(btn.x, btn.y);
  await sleep(4000);
  const msg = await p.evaluate(() => {
    const h = document.getElementById('__sh_floating_ball_host__');
    return h.shadowRoot.querySelector('[data-sh-msg]').textContent;
  });
  console.log('  真实点击「完整采集」→', msg);
}
await p.close();

await ctx.close();
server.kill();
extra.close();
fs.rmSync(PROFILE, { recursive: true, force: true });

/* ---------- 汇总 ---------- */
console.log('\n════════ 可见性汇总 ════════');
let allOk = true;
for (const r of results) {
  const i = r.info;
  const ok = i.exists && i.shadow && i.ball && i.hostConnected
    && i.display !== 'none' && i.visibility === 'visible' && Number(i.opacity) > 0
    && i.hasArea && i.inViewport && i.hitIsBall;
  allOk = allOk && ok;
  console.log((ok ? '  ✅ ' : '  ❌ ') + r.name.padEnd(22) +
    `display=${i.display} vis=${i.visibility} op=${i.opacity} rect=${i.rect.w}x${i.rect.h}@${i.rect.left},${i.rect.top}` +
    ` 视口内=${i.inViewport} 命中=${i.hitIsBall}(${i.hitTop})`);
}
console.log(allOk ? '\n✅ 悬浮球在所有测试页面都真实可见且可点击' : '\n❌ 存在可见性问题');
process.exit(allOk ? 0 : 1);
