/* 线上悬浮球验收
 * ------------------------------------------------------------------
 * 直接下载**线上发布**的插件 ZIP 与用户脚本，在真实浏览器里验证：
 *   1) 线上插件包可下载、可解压、manifest 版本正确
 *   2) 线上用户脚本可下载、内容正确
 *   3) 用**线上下载的插件**加载，两个标签页自动出现悬浮球
 *   4) 点开面板 → 完整采集 → 拿到 HttpOnly Cookie / IndexedDB / token
 *   5) 工具栏徽标同步
 *   6) 用**线上下载的用户脚本**注入，同样自动出现并可采集
 */
import { chromium } from 'playwright';
import { setTimeout as sleep } from 'node:timers/promises';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { startFixture } from './helpers.mjs';

const SITE = process.argv[2] || 'https://ravenculbertsonzqgqq-ux.github.io/sessionharvest/';
console.log('线上悬浮球验收目标:', SITE);

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-live-float-'));
const EXT_ZIP = path.join(TMP, 'ext.zip');
const EXT_DIR = path.join(TMP, 'extension');

const { proc: server, url } = await startFixture();

/* 1) 下载线上插件包 */
console.log('▶ 下载线上插件包');
const zresp = await fetch(SITE + 'downloads/sessionharvest-extension.zip');
const zbuf = Buffer.from(await zresp.arrayBuffer());
fs.writeFileSync(EXT_ZIP, zbuf);
console.log('  HTTP', zresp.status, zbuf.length, '字节');
execFileSync('unzip', ['-qo', EXT_ZIP, '-d', TMP]);
// ZIP 内含 extension/ 顶层目录，解压后真实路径是 TMP/extension
const EXT_DIR_REAL = fs.existsSync(path.join(EXT_DIR, 'manifest.json'))
  ? EXT_DIR : path.join(TMP, 'extension');

/* 2) 下载线上用户脚本 */
console.log('▶ 下载线上用户脚本');
const uresp = await fetch(SITE + 'userscript/sessionharvest-ball.user.js');
const ubody = await uresp.text();
const US_FILE = path.join(TMP, 'sessionharvest-ball.user.js');
fs.writeFileSync(US_FILE, ubody);
console.log('  HTTP', uresp.status, ubody.length, '字符');

const manifest = JSON.parse(fs.readFileSync(path.join(EXT_DIR_REAL, 'manifest.json'), 'utf8'));
const hasContentScript = (manifest.content_scripts || []).some((c) =>
  (c.js || []).some((j) => j.includes('floating-ball')));
const iconFiles = [...new Set([
  ...Object.values(manifest.icons || {}),
  ...Object.values(manifest.action?.default_icon || {}),
])];
const iconsExist = iconFiles.length > 0 && iconFiles.every((p) => fs.existsSync(path.join(EXT_DIR_REAL, p)));
console.log('  manifest 版本', manifest.version, '| 内容脚本含悬浮球内核:', hasContentScript,
  '| 图标:', iconFiles.length ? iconFiles.join(',') : '❌无', '| 文件齐全:', iconsExist);

/* 3) 用线上插件加载浏览器 */
const PROFILE = path.join(TMP, 'profile');
const ctx = await chromium.launchPersistentContext(PROFILE, {
  channel: 'chromium',
  headless: true,
  args: [`--disable-extensions-except=${EXT_DIR_REAL}`, `--load-extension=${EXT_DIR_REAL}`],
});
let [sw] = ctx.serviceWorkers();
if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 15000 });

const p1 = await ctx.newPage();
await p1.goto(url + '/a');
const p2 = await ctx.newPage();
await p2.goto(url + '/b');
await sleep(3500);

async function ballInfo(page) {
  return page.evaluate(() => {
    /* ⚠️ 必须用 querySelectorAll：getElementById 只返回第一个重复 id 的元素，
       会掩盖「其实有两个球」的问题。 */
    const hosts = document.querySelectorAll('#__sh_floating_ball_host__');
    const host = hosts[0];
    if (!host || !host.shadowRoot) return { exists: false, hostCount: hosts.length };
    const q = (s) => host.shadowRoot.querySelector(s);
    const ball = q('[data-sh-ball]');
    const badge = q('[data-sh-badge]');
    const r = ball ? ball.getBoundingClientRect() : { left: 0, top: 0 };
    const cs = ball ? getComputedStyle(ball) : null;

    /* 命中测试：球中心最顶层是不是它（是否被页面元素挡住） */
    let hitIsBall = false;
    try {
      const el = document.elementFromPoint(Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2));
      hitIsBall = !!(el && (el === host || el.id === '__sh_floating_ball_host__'));
    } catch (e) { /* ignore */ }

    return {
      exists: true,
      hostCount: hosts.length,
      badge: badge ? badge.textContent : null,
      badgeVisible: badge ? !badge.classList.contains('zero') : false,
      hit: ball ? ball.classList.contains('hit') : false,
      left: Math.round(r.left),
      top: Math.round(r.top),
      painted: !!(cs && cs.display !== 'none' && cs.visibility === 'visible' && Number(cs.opacity) > 0
        && r.width > 10 && r.height > 10),
      inViewport: r.left >= 0 && r.top >= 0 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1,
      hitIsBall,
      mainWorldClean: typeof window.SessionHarvestBall === 'undefined',
    };
  });
}
const i1 = await ballInfo(p1);
const i2 = await ballInfo(p2);
console.log('  线上插件·标签页A:', JSON.stringify(i1));
console.log('  线上插件·标签页B:', JSON.stringify(i2));

/* 4) 面板 → 完整采集 */
await p1.evaluate(() => {
  const host = document.getElementById('__sh_floating_ball_host__');
  const ball = host.shadowRoot.querySelector('[data-sh-ball]');
  const r = ball.getBoundingClientRect();
  const o = { bubbles: true, clientX: r.left + 20, clientY: r.top + 20, pointerId: 1, button: 0, isPrimary: true };
  ball.dispatchEvent(new PointerEvent('pointerdown', o));
  ball.dispatchEvent(new PointerEvent('pointerup', o));
});
await sleep(1200);
const panelOpen = await p1.evaluate(() => {
  const host = document.getElementById('__sh_floating_ball_host__');
  return !host.shadowRoot.querySelector('[data-sh-panel]').hidden;
});
await p1.evaluate(() => {
  const host = document.getElementById('__sh_floating_ball_host__');
  host.shadowRoot.querySelector('[data-sh-act="collect"]').click();
});
await sleep(5000);
const collected = await p1.evaluate(() => {
  const host = document.getElementById('__sh_floating_ball_host__');
  const q = (s) => host.shadowRoot.querySelector(s);
  return {
    msg: q('[data-sh-msg]').textContent,
    statHit: q('[data-sh-k-hit]').textContent,
    statIdb: q('[data-sh-k-idb]').textContent,
    bodyText: q('[data-sh-body]').textContent,
  };
});

const extResult = await sw.evaluate(async () => {
  const tabs = await chrome.tabs.query({});
  const t = tabs.find((x) => x.url && x.url.includes('/a'));
  if (!t) return null;
  const s = await chrome.storage.session.get('sh_float_' + t.id);
  const r = s['sh_float_' + t.id];
  if (!r) return null;
  const d = r.payload || {};
  return {
    httpOnlyNames: (d.httpOnlyCookies || []).filter((c) => c.httpOnly).map((c) => c.name),
    idbNames: (d.indexedDB || []).map((x) => x.name),
    tokenPresent: JSON.stringify(d.localStorage || {}).includes('access_token'),
  };
});
console.log('  线上插件采集结果:', JSON.stringify(extResult));

const badgeInfo = await sw.evaluate(async () => {
  const tabs = await chrome.tabs.query({});
  const t = tabs.find((x) => x.url && x.url.includes('/a'));
  if (!t) return null;
  return { text: await chrome.action.getBadgeText({ tabId: t.id }), title: await chrome.action.getTitle({ tabId: t.id }) };
});
console.log('  线上插件工具栏徽标:', JSON.stringify(badgeInfo));
await ctx.close();

/* 5) 线上用户脚本 */
const ctx2 = await chromium.launchPersistentContext(path.join(TMP, 'profile2'), { channel: 'chromium', headless: true });
const page2 = await ctx2.newPage();
await page2.goto(url + '/a');
await page2.addScriptTag({ path: US_FILE });
await sleep(2000);
const usInfo = await page2.evaluate(async () => {
  const api = window.SessionHarvestBall;
  if (!api) return { exists: false };
  const full = await api.collect({ withIndexedDB: true });
  return {
    exists: true,
    mounted: api.isMounted(),
    hostInDom: !!document.getElementById('__sh_floating_ball_host__'),
    idbNames: (full.indexedDB || []).map((x) => x.name),
  };
});
console.log('  线上用户脚本:', JSON.stringify(usInfo));
await ctx2.close();

const checks = {
  '线上插件包可下载': zresp.status === 200 && zbuf.length > 10000,
  '线上插件包可解压且含内核': fs.existsSync(path.join(EXT_DIR_REAL, 'content/floating-ball.js')),
  '线上 manifest 含悬浮球内容脚本': hasContentScript && manifest.version === '2.1.0',
  '线上扩展带图标': iconsExist === true,
  '线上用户脚本可下载': uresp.status === 200 && ubody.includes('window.SessionHarvestBall'),
  '线上插件·标签页A 自动出现悬浮球': i1.exists,
  '线上插件·标签页B 自动出现悬浮球': i2.exists,
  '线上插件每页只有 1 个球（无重复）': i1.hostCount === 1 && i2.hostCount === 1,
  '线上悬浮球真实渲染出来': i1.painted === true && i1.inViewport === true,
  '线上悬浮球未被页面元素遮挡': i1.hitIsBall === true,
  '线上页面主世界未被污染': i1.mainWorldClean === true,
  '球上显示凭据数量': Number(i1.badge) >= 3 && i1.badgeVisible,
  '命中时球体高亮': i1.hit === true,
  '点击可展开面板': panelOpen,
  '完整采集完成': /采集完成/.test(collected.msg),
  '采集中拿到 IndexedDB': Number(collected.statIdb) >= 1,
  '面板列出 token': /access_token/.test(collected.bodyText),
  '扩展补齐 HttpOnly Cookie': !!extResult && extResult.httpOnlyNames.includes('session'),
  '采集中拿到 IndexedDB 库': !!extResult && extResult.idbNames.includes('demo-db'),
  '采集中拿到 access_token': !!extResult && extResult.tokenPresent === true,
  '工具栏徽标同步': !!badgeInfo && /凭据/.test(badgeInfo.title || ''),
  '线上用户脚本可注入并采集': usInfo.exists && usInfo.mounted && usInfo.hostInDom,
  '线上用户脚本采到 IndexedDB': (usInfo.idbNames || []).includes('demo-db'),
};

console.log('\n--- 校验 ---');
for (const [k, v] of Object.entries(checks)) console.log((v ? '  ✅ ' : '  ❌ ') + k);
const ok = Object.values(checks).every(Boolean);
console.log(ok ? '\n✅ 线上悬浮球验收通过' : '\n❌ 线上悬浮球验收未通过');

server.kill();
fs.rmSync(TMP, { recursive: true, force: true });
process.exit(ok ? 0 : 1);
