/* ===========================================================================
 * web-collector-live.test.mjs —— 线上「无扩展网页采集台」真机验收
 * ---------------------------------------------------------------------------
 * 走的是最接近真实使用的一条链路：
 *   线上采集台（GitHub Pages / Surge）生成指令
 *      → 在一个「目标站」标签页里执行这条指令
 *      → 目标页现场加载**线上**的内联采集器，采集本地登录态
 *      → 结果回传到**线上**采集台页面并渲染出来
 * 全程真实网络、真实浏览器，不 mock。
 *
 * 用法：node test/web-collector-live.test.mjs https://ravenculbertsonzqgqq-ux.github.io/sessionharvest/
 * =========================================================================== */
import { chromium } from 'playwright';
import http from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';

const SITE = (process.argv[2] || 'https://ravenculbertsonzqgqq-ux.github.io/sessionharvest/').replace(/\/?$/, '/');
console.log('线上采集台:', SITE);

let pass = 0;
let fail = 0;
const failures = [];
function check(name, cond, extra) {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; failures.push(name + (extra ? ' — ' + extra : '')); console.log(`  ✗ ${name}${extra ? ' — ' + extra : ''}`); }
}

/* 本地「目标站」：放一个 localStorage token 与一个普通 Cookie */
const target = http.createServer((req, res) => {
  if (req.url === '/app') {
    res.setHeader('set-cookie', 'visible=LIVE_VISIBLE_TOKEN; Path=/; SameSite=Lax');
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><meta charset=utf-8><title>线上验收目标页</title><body><script>
      localStorage.setItem('access_token','LIVE_LS_TOKEN_777');
      sessionStorage.setItem('refresh_token','LIVE_SS_TOKEN_888');
    </script></body>`);
    return;
  }
  res.writeHead(404); res.end('nf');
});
await new Promise((r) => target.listen(0, '127.0.0.1', r));
const TARGET = `http://127.0.0.1:${target.address().port}`;
console.log('本地目标页:', TARGET, '\n');

const browser = await chromium.launch({ headless: true, args: ['--disable-popup-blocking'] });
const ctx = await browser.newContext();
const page = await ctx.newPage();

/* 1) 线上采集台可打开 */
const resp = await page.goto(new URL('web-collector.html', SITE).href, { waitUntil: 'domcontentloaded' });
await sleep(1200);
check('线上网页采集台 200', resp.status() === 200, String(resp.status()));

/* 2) 线上能生成指令，且指令引用的是线上采集器 */
const ins = await page.evaluate(() => window.SHWebCollector.buildInstructions());
check('线上生成指令成功', !!ins.ok);
check('指令指向线上内联采集器', String(ins.harvester).startsWith(SITE.replace(/\/$/, '')), ins.harvester);
check('指令指向线上采集台页面', String(ins.collector).startsWith(SITE.replace(/\/$/, '')), ins.collector);
check('轻量版指令很短', ins.light.length < 600, `${ins.light.length} 字符`);

/* 3) 在目标页执行指令（等价于用户在地址栏回车），结果回传到线上采集台 */
const tab = await ctx.newPage();
await tab.goto(TARGET + '/app');
await sleep(800);
const cdp = await ctx.newCDPSession(tab);
await cdp.send('Page.navigate', { url: ins.light });

/* 轮询所有页面，找渲染出结果的线上采集台 */
let resultPage = null;
let payload = null;
const deadline = Date.now() + 20000;
while (Date.now() < deadline && !payload) {
  for (const p of ctx.pages()) {
    let env = null;
    try { env = await p.evaluate(() => (window.SHWebCollector && window.SHWebCollector.state.envelope) || null); } catch (e) { env = null; }
    if (env && env.data && env.data.localStorage && env.data.localStorage.access_token === 'LIVE_LS_TOKEN_777') {
      resultPage = p;
      payload = env;
      break;
    }
  }
  if (!payload) await sleep(400);
}

check('线上采集台收到了回传', !!payload);
if (payload) {
  check('回传里有目标页的 localStorage token', payload.data.localStorage.access_token === 'LIVE_LS_TOKEN_777');
  check('回传里有目标页的 sessionStorage token', payload.data.sessionStorage.refresh_token === 'LIVE_SS_TOKEN_888');
  check('回传里有目标页的非 HttpOnly Cookie', (payload.data.cookies || {}).visible === 'LIVE_VISIBLE_TOKEN');
  check('结果页面是线上域名', resultPage && resultPage.url().startsWith(SITE.replace(/\/$/, '')), resultPage ? resultPage.url() : 'null');
  const shown = await resultPage.innerText('#wc-payload').catch(() => '');
  check('线上页面把 token 渲染出来了', shown.includes('LIVE_LS_TOKEN_777'), shown.slice(0, 120));
}

await browser.close();
target.close();

console.log(`\n════════ 线上采集台验收：${pass} 通过 / ${fail} 失败 ════════`);
if (fail) {
  failures.forEach((f) => console.log('  · ' + f));
  process.exit(1);
}
