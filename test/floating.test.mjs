/* 悬浮球端到端测试（真实浏览器）
 * ------------------------------------------------------------------
 *  1) Chrome 插件版：内容脚本自动在**每个**标签页注入悬浮球（无需点击）
 *  2) 球上徽标显示本页识别到的凭据数量，工具栏徽标同步
 *  3) 点开面板 → 完整采集 → 拿到 IndexedDB / token / HttpOnly Cookie
 *  4) 拖动球 → 位置变化并持久化（chrome.storage.local）
 *  5) 用户脚本版：跨浏览器通用，同样自动注入并可采集
 *
 * 说明：插件内容脚本跑在【隔离世界】，页面脚本读不到它的 JS 状态，
 *      因此采集结果通过「内容脚本 → 后台 → Service Worker」取回。
 */
import { chromium } from 'playwright';
import { setTimeout as sleep } from 'node:timers/promises';
import fs from 'node:fs';
import path from 'node:path';
import { startFixture } from './helpers.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const EXT = path.join(ROOT, 'extension');
const PROFILE = '/tmp/float-profile-' + Date.now();
fs.rmSync(PROFILE, { recursive: true, force: true });

const { proc: server, url } = await startFixture();

/* ======================================================== 插件版 */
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
await sleep(3500);

/* 悬浮球 DOM 在页面里（Shadow DOM 为 open，主世界可读结构） */
async function ballInfo(page) {
  return page.evaluate(() => {
    /* ⚠️ 用 querySelectorAll 而不是 getElementById：
       后者只返回第一个重复 id 的元素，会掩盖「页面上其实有两个球」的问题。 */
    const hosts = document.querySelectorAll('#__sh_floating_ball_host__');
    const host = hosts[0];
    if (!host || !host.shadowRoot) return { exists: false, hostCount: hosts.length };
    const q = (s) => host.shadowRoot.querySelector(s);
    const ball = q('[data-sh-ball]');
    const badge = q('[data-sh-badge]');
    const r = ball ? ball.getBoundingClientRect() : { left: 0, top: 0 };
    const cs = ball ? getComputedStyle(ball) : null;

    /* 命中测试：球中心那个点最顶层是不是它（有没有被页面元素挡住） */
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
      panelHidden: q('[data-sh-panel]') ? q('[data-sh-panel]').hidden : null,
      left: Math.round(r.left),
      top: Math.round(r.top),
      /* 真实可见性：不能只是 DOM 里存在 */
      width: Math.round(r.width),
      height: Math.round(r.height),
      display: cs ? cs.display : null,
      visibility: cs ? cs.visibility : null,
      opacity: cs ? cs.opacity : null,
      painted: !!(cs && cs.display !== 'none' && cs.visibility === 'visible' && Number(cs.opacity) > 0
        && r.width > 10 && r.height > 10),
      inViewport: r.left >= 0 && r.top >= 0 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1,
      hitIsBall,
      mainWorldClean: typeof window.SessionHarvestBall === 'undefined',
    };
  });
}

const info1 = await ballInfo(p1);
const info2 = await ballInfo(p2);
console.log('  标签页A:', JSON.stringify(info1));
console.log('  标签页B:', JSON.stringify(info2));

/* 点开面板 → 完整采集 */
await p1.evaluate(() => {
  const host = document.getElementById('__sh_floating_ball_host__');
  const ball = host.shadowRoot.querySelector('[data-sh-ball]');
  const r = ball.getBoundingClientRect();
  const opts = { bubbles: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, pointerId: 1, button: 0, isPrimary: true };
  ball.dispatchEvent(new PointerEvent('pointerdown', opts));
  ball.dispatchEvent(new PointerEvent('pointerup', opts));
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
    statCk: q('[data-sh-k-ck]').textContent,
    statIdb: q('[data-sh-k-idb]').textContent,
    bodyText: q('[data-sh-body]').textContent,
  };
});

/* 采集结果经由「内容脚本 → 后台」取回（含 HttpOnly Cookie） */
const extResult = await sw.evaluate(async () => {
  const tabs = await chrome.tabs.query({});
  const t = tabs.find((x) => x.url && x.url.includes('/a'));
  if (!t) return null;
  /* Service Worker 不能给自己发消息，直接读 session 存储 */
  const s = await chrome.storage.session.get('sh_float_' + t.id);
  const r = s['sh_float_' + t.id];
  if (!r) return null;
  const d = r.payload || {};
  return {
    hitCount: d.hitCount,
    httpOnlyNames: (d.httpOnlyCookies || []).map((c) => c.name),
    httpOnlyFlags: (d.httpOnlyCookies || []).filter((c) => c.httpOnly).map((c) => c.name),
    sessionValue: (d.httpOnlyCookies || []).find((c) => c.name === 'session')?.value || null,
    idbNames: (d.indexedDB || []).map((x) => x.name),
    tokenPresent: JSON.stringify(d.localStorage || {}).includes('access_token'),
  };
});
console.log('  后台回传:', JSON.stringify(extResult));

/* 消息通道：扩展页 → 后台 GET_FLOAT_RESULT 也能取到同一份结果 */
const msgResult = await (async () => {
  const ep = await ctx.newPage();
  await ep.goto('chrome-extension://' + extId + '/popup.html');
  await sleep(600);
  const r = await ep.evaluate(async () => {
    const tabs = await chrome.tabs.query({});
    const t = tabs.find((x) => x.url && x.url.includes('/a'));
    if (!t) return null;
    const res = await chrome.runtime.sendMessage({ type: 'GET_FLOAT_RESULT', payload: { tabId: t.id } });
    return res && res.result ? { hitCount: res.result.payload.hitCount } : null;
  });
  await ep.close();
  return r;
})();
console.log('  消息通道:', JSON.stringify(msgResult));

/* 一致性交叉校验：
   悬浮球的 Cookie 判定规则必须与站点收集台 formats.js 的 COOKIE_KEY **完全一致**，
   否则悬浮球徽标数字会和收集台里的结果对不上。 */
const siteFormats = fs.readFileSync(path.join(ROOT, 'site/assets/formats.js'), 'utf8');
const coreSrc = fs.readFileSync(path.join(ROOT, 'extension/content/floating-ball.js'), 'utf8');
const ruleMatch = await p1.evaluate(([siteSrc, core]) => {
  const m = core.match(/const COOKIE_KEY_RE = (\/[^\n]+\/[a-z]*);/);
  const t = siteSrc.match(/const COOKIE_KEY = (\/[^\n]+\/[a-z]*);/);
  if (!m || !t) return { ok: false, reason: '未找到两条规则' };
  const coreRe = eval(m[1]);
  const siteRe = eval(t[1]);
  const names = ['session', 'sid', 'refresh_cookie', 'rt', 'csrfToken', 'theme', 'lang', 'sid_ticket', 'remember_me', '_ga', 'access_token', 'JSESSIONID', 'px'];
  const diffs = names.filter((n) => coreRe.test(n) !== siteRe.test(n));
  return { ok: diffs.length === 0, diffs, core: m[1], site: t[1] };
}, [siteFormats, coreSrc]);
console.log('  Cookie 判定规则一致性:', ruleMatch.ok ? '✅ 一致' : '❌ 不一致 ' + JSON.stringify(ruleMatch.diffs));

/* 拖动 → 位置变化并持久化（扩展侧存在 chrome.storage.local） */
const before = await ballInfo(p1);
await p1.evaluate(() => {
  const host = document.getElementById('__sh_floating_ball_host__');
  const ball = host.shadowRoot.querySelector('[data-sh-ball]');
  const r = ball.getBoundingClientRect();
  const base = { bubbles: true, pointerId: 2, button: 0, isPrimary: true };
  ball.dispatchEvent(new PointerEvent('pointerdown', { ...base, clientX: r.left + 20, clientY: r.top + 20 }));
  ball.dispatchEvent(new PointerEvent('pointermove', { ...base, clientX: r.left - 120, clientY: r.top + 60 }));
  ball.dispatchEvent(new PointerEvent('pointerup', { ...base, clientX: r.left - 120, clientY: r.top + 60 }));
});
await sleep(1000);
const after = await ballInfo(p1);
const storedPos = await sw.evaluate(async () => {
  const s = await chrome.storage.local.get('sh_ball_pos');
  return s.sh_ball_pos || null;
});

/* 工具栏徽标：与标签页 URL 匹配 */
const badgeInfo = await sw.evaluate(async () => {
  const tabs = await chrome.tabs.query({});
  const t = tabs.find((x) => x.url && x.url.includes('/a'));
  if (!t) return null;
  return {
    text: await chrome.action.getBadgeText({ tabId: t.id }),
    title: await chrome.action.getTitle({ tabId: t.id }),
  };
});
console.log('  工具栏徽标:', JSON.stringify(badgeInfo));

await ctx.close();

/* ============================================ 用户脚本版（跨浏览器） */
const ctx2 = await chromium.launchPersistentContext('/tmp/float-userscript-' + Date.now(), {
  channel: 'chromium',
  headless: true,
});
const page2 = await ctx2.newPage();
await page2.goto(url + '/a');
await page2.addScriptTag({ path: path.join(ROOT, 'site/userscript/sessionharvest-ball.user.js') });
await sleep(2000);
const userscriptInfo = await page2.evaluate(async () => {
  const api = window.SessionHarvestBall;
  if (!api) return { exists: false };
  const d = await api.quickScan();
  const full = await api.collect({ withIndexedDB: true });
  return {
    exists: true,
    mounted: api.isMounted(),
    hostInDom: !!document.getElementById('__sh_floating_ball_host__'),
    hitCount: d.hitCount,
    idbNames: (full.indexedDB || []).map((x) => x.name),
    tokenHit: d.hits.some((h) => /access_token/.test(h.path)),
  };
});
console.log('  用户脚本版:', JSON.stringify(userscriptInfo));
await ctx2.close();

/* ==================================================== 校验 */
const checks = {
  '插件版：标签页A 自动出现悬浮球': info1.exists,
  '插件版：标签页B 自动出现悬浮球': info2.exists,
  '页面上只有 1 个球（无重复）': info1.hostCount === 1 && info2.hostCount === 1,
  '球真实渲染出来（可见+有面积+在视口内）':
    info1.painted === true && info1.inViewport === true && info2.painted === true,
  '球没被页面元素遮挡（命中测试）': info1.hitIsBall === true,
  '页面主世界未被污染': info1.mainWorldClean === true,
  '徽标显示凭据数量': Number(info1.badge) >= 3 && info1.badgeVisible,
  '识别到凭据时球体高亮': info1.hit === true,
  '点击球可展开面板': panelOpen,
  '完整采集完成': /采集完成/.test(collected.msg),
  '统计出 token 数': Number(collected.statHit) >= 2,
  '统计出 IndexedDB 库': Number(collected.statIdb) >= 1,
  '面板列出 token 详情': /access_token/.test(collected.bodyText),
  '扩展补齐 HttpOnly Cookie': !!extResult && extResult.httpOnlyNames.includes('session'),
  '后台消息通道可取回结果': !!msgResult && Number(msgResult.hitCount) >= 3,
  'Cookie 判定规则与收集台一致': ruleMatch.ok === true,
  '采集中拿到 IndexedDB 库': !!extResult && extResult.idbNames.includes('demo-db'),
  '采集中拿到 access_token': !!extResult && extResult.tokenPresent === true,
  'session Cookie 标记为 HttpOnly': !!extResult && (extResult.httpOnlyFlags || []).includes('session'),
  'HttpOnly session 值正确': !!extResult && /^hv-[A-Za-z0-9_-]+$/.test(extResult.sessionValue || ''),
  '可拖动（位置变化）': after.left !== before.left || after.top !== before.top,
  '拖动位置已持久化': !!storedPos && typeof storedPos.x === 'number',
  '工具栏徽标同步': !!badgeInfo && /凭据/.test(badgeInfo.title || ''),
  '用户脚本版可注入并采集': userscriptInfo.exists && userscriptInfo.mounted && userscriptInfo.hostInDom,
  '用户脚本版识别 token': userscriptInfo.tokenHit === true,
  '用户脚本版采到 IndexedDB': (userscriptInfo.idbNames || []).includes('demo-db'),
};

console.log('\n--- 校验 ---');
for (const [k, v] of Object.entries(checks)) console.log((v ? '  ✅ ' : '  ❌ ') + k);
if (!info1.exists) console.log('  调试 info1:', JSON.stringify(info1));
if (!panelOpen) console.log('  调试 collected:', JSON.stringify(collected));
if (!extResult) console.log('  调试 extResult: null');

const ok = Object.values(checks).every(Boolean);
console.log(ok ? '\n✅ 悬浮球端到端测试通过' : '\n❌ 悬浮球端到端测试未通过');

server.kill();
fs.rmSync(PROFILE, { recursive: true, force: true });
process.exit(ok ? 0 : 1);
