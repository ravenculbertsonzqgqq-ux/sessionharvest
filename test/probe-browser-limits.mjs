/* ===========================================================================
 * probe-browser-limits.mjs —— 浏览器安全边界实测（无扩展 / 无书签 / 纯网页）
 * ---------------------------------------------------------------------------
 * 这份脚本是「无扩展网页采集台」所有结论的**实测依据**，每条结论都在真实
 * Chromium 里跑一遍，不是理论推断。跑法：
 *
 *     node test/probe-browser-limits.mjs
 *
 * 它会起一个本地 HTTPS 站点（用 hosts 解析规则把几个域名指到 127.0.0.1），
 * 然后逐条验证：
 *
 *   1. 跨源 iframe 读不到别的源的 document.cookie / localStorage / sessionStorage
 *   2. 目标页的 HttpOnly Cookie 不出现在 document.cookie 里
 *   3. 同源 Service Worker 的 request.headers 里**没有** Cookie（服务端却收到了）
 *   4. Service Worker 的 CookieStore API 只返回非 HttpOnly，allowHttpOnly 也拿不到
 *   5. document.domain 放宽读不到跨源 iframe（目标页不同时 opt-in 就无效）
 *   6. 目标 API 允许带凭据 CORS → 响应可读，且会话 Cookie 确实随请求发出
 *   7. 跨站时 SameSite=Lax 的 Cookie 不会随请求带出；SameSite=None 的会
 *   8. JSONP 端点可跨源取数据（目标站提供时）
 *   9. javascript: URL 能在目标页上下文执行（网页采集台路线 B 的基础）
 *  10. sendBeacon / no-cors POST 可跨源投递（网页采集台的回传通道）
 *  11. <img> 探针可区分「会话有效(200)」与「无效(401)」（盲测路线）
 * =========================================================================== */
import { chromium } from 'playwright';
import { setTimeout as sleep } from 'node:timers/promises';
import https from 'node:https';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const TMP = '/tmp/sh-limits-' + Date.now();
fs.mkdirSync(TMP, { recursive: true });
execFileSync('openssl', [
  'req', '-x509', '-newkey', 'rsa:2048', '-keyout', path.join(TMP, 'k.pem'),
  '-out', path.join(TMP, 'c.pem'), '-days', '2', '-nodes',
  '-subj', '/CN=collector.corp.test',
  '-addext', 'subjectAltName=DNS:collector.corp.test,DNS:admin.corp.test,DNS:admin.other-site.test',
], { stdio: 'ignore' });

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

let PORT = 0;
const serverSaw = [];
const server = https.createServer({
  key: fs.readFileSync(path.join(TMP, 'k.pem')),
  cert: fs.readFileSync(path.join(TMP, 'c.pem')),
}, (req, res) => {
  const u = new URL(req.url, 'https://x');
  const origin = req.headers.origin || '';
  const cookie = req.headers.cookie || '';
  serverSaw.push({ path: u.pathname, cookie: cookie || null });

  const json = (code, obj, extra) => {
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', ...(extra || {}) });
    res.end(JSON.stringify(obj));
  };
  const cors = {
    'access-control-allow-origin': origin || '*',
    'access-control-allow-credentials': 'true',
    'vary': 'Origin',
  };

  /* 目标站应用页：种下各种 cookie 与 storage */
  if (u.pathname === '/app') {
    res.setHeader('set-cookie', [
      'session=HTTPONLY_TOKEN_abc; Path=/; HttpOnly; SameSite=Lax',
      'visible=VISIBLE_TOKEN_xyz; Path=/; SameSite=Lax',
      'none_token=NONE_VALUE_1; Path=/; SameSite=None; Secure',
    ]);
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><meta charset=utf-8><title>admin</title><body><script>
      localStorage.setItem('access_token','LS_ACCESS_TOKEN_123');
      sessionStorage.setItem('refresh_token','SS_REFRESH_TOKEN_456');
    </script></body>`);
    return;
  }

  /* 同源 Service Worker：如实报告它能看到什么 */
  if (u.pathname === '/sw.js') {
    res.writeHead(200, { 'content-type': 'application/javascript', 'service-worker-allowed': '/' });
    res.end(`
self.addEventListener('install', e => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (event) => {
  const u = new URL(event.request.url);
  if (u.pathname !== '/api/whoami') return;
  event.respondWith((async () => {
    const out = {
      swRequestCookieGet: event.request.headers.get('cookie'),
      swRequestHasCookie: event.request.headers.has('cookie'),
      swRequestHeaderNames: [...event.request.headers.keys()],
      swCookieStoreNames: 'n/a',
      swCookieStoreHttpOnly: null,
    };
    try {
      if (self.cookieStore) {
        const all = await self.cookieStore.getAll();
        out.swCookieStoreNames = all.map(c => c.name);
        try {
          const one = await self.cookieStore.get({ name: 'session', allowHttpOnly: true });
          out.swCookieStoreHttpOnly = one ? one.value : null;
        } catch (e) { out.swCookieStoreHttpOnly = 'throw:' + e.name; }
      } else { out.swCookieStoreNames = 'no-api'; }
    } catch (e) { out.swCookieStoreNames = 'throw:' + e.name; }
    return new Response(JSON.stringify(out), { headers: {
      'content-type': 'application/json',
      'access-control-allow-origin': origin || '*',
      'access-control-allow-credentials': 'true',
      'vary': 'Origin',
    } });
  })());
});
`);
    return;
  }

  if (u.pathname === '/collector') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><meta charset=utf-8><title>collector</title><body>collector</body>');
    return;
  }

  /* 允许带凭据的 CORS：回显服务端收到的 Cookie */
  if (u.pathname === '/api/whoami') {
    json(200, { user: 'alice', accessToken: 'API_TOKEN_CCC', sawCookie: cookie || null }, cors);
    return;
  }

  /* JSONP */
  if (u.pathname === '/api/jsonp') {
    const cb = u.searchParams.get('callback') || 'cb';
    res.writeHead(200, { 'content-type': 'application/javascript' });
    res.end(`${cb}({"accessToken":"JSONP_TOKEN_DDD"})`);
    return;
  }

  /* 盲测像素：有会话才给图 */
  if (u.pathname === '/pixel') {
    if (!cookie.includes('session=')) { res.writeHead(401); res.end('unauthorized'); return; }
    res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' });
    res.end(PNG);
    return;
  }

  res.writeHead(404, { 'content-type': 'text/plain' });
  res.end('nope');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
PORT = server.address().port;
const COL = `https://collector.corp.test:${PORT}`;
const ADMIN = `https://admin.corp.test:${PORT}`;
const CROSS = `https://admin.other-site.test:${PORT}`;

const browser = await chromium.launch({
  headless: true,
  args: [
    '--ignore-certificate-errors',
    '--host-resolver-rules=MAP collector.corp.test 127.0.0.1,MAP admin.corp.test 127.0.0.1,MAP admin.other-site.test 127.0.0.1',
  ],
});
const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
const page = await ctx.newPage();

let pass = 0;
let fail = 0;
const failures = [];
function check(name, cond, extra) {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; failures.push(name + (extra ? ' — ' + extra : '')); console.log(`  ✗ ${name}${extra ? ' — ' + extra : ''}`); }
}

/* 先建立会话 */
await page.goto(ADMIN + '/app');
await sleep(700);

console.log('\n【1】跨源 iframe 读不到别的源的 storage');
await page.goto(COL + '/collector');
const xframe = await page.evaluate(async (a) => {
  const out = {};
  const f = document.createElement('iframe');
  f.src = a + '/app';
  document.body.appendChild(f);
  await new Promise((r) => { f.onload = r; setTimeout(r, 4000); });
  await new Promise((r) => setTimeout(r, 300));
  try { out.cookie = f.contentWindow.document.cookie; } catch (e) { out.cookieErr = String(e).slice(0, 60); }
  try { out.ls = f.contentWindow.localStorage.getItem('access_token'); } catch (e) { out.lsErr = String(e).slice(0, 60); }
  try { out.ss = f.contentWindow.sessionStorage.getItem('refresh_token'); } catch (e) { out.ssErr = String(e).slice(0, 60); }
  f.remove();
  return out;
}, ADMIN);
check('跨源 iframe 读 document.cookie 被拦', !xframe.cookie && !!xframe.cookieErr, JSON.stringify(xframe).slice(0, 160));
check('跨源 iframe 读 localStorage 被拦', !xframe.ls && !!xframe.lsErr);
check('跨源 iframe 读 sessionStorage 被拦', !xframe.ss && !!xframe.ssErr);

console.log('\n【2】HttpOnly Cookie 不在页面上下文里');
await page.goto(ADMIN + '/app');
await sleep(500);
const cookieView = await page.evaluate(() => ({
  doc: document.cookie,
  ls: localStorage.getItem('access_token'),
}));
check('document.cookie 里没有 HttpOnly 的 session', !cookieView.doc.includes('HTTPONLY_TOKEN_abc'), cookieView.doc);
check('document.cookie 里能看见非 HttpOnly 的 visible', cookieView.doc.includes('VISIBLE_TOKEN_xyz'), cookieView.doc);

console.log('\n【3】同源 Service Worker 也读不到 Cookie 请求头');
const swInfo = await page.evaluate(async () => {
  await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  await navigator.serviceWorker.ready;
  await new Promise((r) => setTimeout(r, 700));
  const r = await fetch('/api/whoami', { credentials: 'include' });
  return await r.json();
});
check('SW 的 request.headers.get("cookie") 为 null', swInfo.swRequestCookieGet === null, String(swInfo.swRequestCookieGet));
check('SW 的 request.headers 里根本没有 cookie 字段', !swInfo.swRequestHeaderNames.includes('cookie'), JSON.stringify(swInfo.swRequestHeaderNames));
check('服务端确实收到了 Cookie（说明 Cookie 在网络层被加上、只是页面层看不到）',
  String(swInfo.sawCookie || '').includes('session=HTTPONLY_TOKEN_abc') || serverSaw.some((s) => String(s.cookie || '').includes('session=')),
  JSON.stringify(swInfo.sawCookie));

console.log('\n【4】CookieStore API 拿不到 HttpOnly');
const cs = swInfo.swCookieStoreNames;
check('cookieStore.getAll() 只返回非 HttpOnly 的 cookie',
  Array.isArray(cs) && !cs.includes('session'), JSON.stringify(cs));
check('cookieStore.get({allowHttpOnly:true}) 依然拿不到 HttpOnly 值',
  swInfo.swCookieStoreHttpOnly === null, String(swInfo.swCookieStoreHttpOnly));

console.log('\n【5】document.domain 放宽无效');
/* 注意：必须先把页面切到「采集台」这个源，否则 iframe 与页面同源，会误判成「能读」 */
await page.goto(COL + '/collector');
await sleep(300);
const relax = await page.evaluate(async (a) => {
  const f = document.createElement('iframe');
  f.src = a + '/app';
  document.body.appendChild(f);
  await new Promise((r) => { f.onload = r; setTimeout(r, 4000); });
  await new Promise((r) => setTimeout(r, 300));
  const out = {};
  try { document.domain = 'corp.test'; out.parentRelaxed = true; } catch (e) { out.parentErr = String(e).slice(0, 60); }
  try { out.cookie = f.contentWindow.document.cookie; } catch (e) { out.readErr = String(e).slice(0, 80); }
  f.remove();
  return out;
}, ADMIN);
check('即使父页面放宽 document.domain，仍读不到子框架', !relax.cookie && !!relax.readErr, JSON.stringify(relax).slice(0, 160));

console.log('\n【6】允许带凭据的 CORS：响应可读 + 会话已发出');
await page.goto(COL + '/collector');
const same = await page.evaluate(async (a) => {
  const r = await fetch(a + '/api/whoami', { credentials: 'include', mode: 'cors' });
  return await r.json();
}, ADMIN);
check('同站：跨源 fetch 读到了响应体', same.accessToken === 'API_TOKEN_CCC', JSON.stringify(same));
check('同站：请求带上了 SameSite=Lax 的会话 Cookie', String(same.sawCookie || '').includes('session=HTTPONLY_TOKEN_abc'), String(same.sawCookie));

console.log('\n【7】跨站：SameSite 决定 Cookie 带不带');
await page.goto(CROSS + '/app');
await sleep(600);
await page.goto(COL + '/collector');
const cross = await page.evaluate(async (a) => {
  const r = await fetch(a + '/api/whoami', { credentials: 'include', mode: 'cors' });
  return await r.json();
}, CROSS);
check('跨站：响应体照样读得到', cross.accessToken === 'API_TOKEN_CCC');
check('跨站：Lax 的 Cookie 不带', !String(cross.sawCookie || '').includes('session='), String(cross.sawCookie));
check('跨站：SameSite=None 的 Cookie 会带', String(cross.sawCookie || '').includes('none_token=NONE_VALUE_1'), String(cross.sawCookie));

console.log('\n【8】JSONP');
const jsonp = await page.evaluate(async (a) => {
  try {
    return await new Promise((res, rej) => {
      const cb = '__shcb' + Date.now();
      window[cb] = (d) => { res(d); delete window[cb]; };
      const s = document.createElement('script');
      s.src = a + '/api/jsonp?callback=' + cb;
      s.onerror = () => rej(new Error('script error'));
      document.head.appendChild(s);
      setTimeout(() => rej(new Error('timeout')), 6000);
    });
  } catch (e) { return { err: String(e).slice(0, 60) }; }
}, ADMIN);
check('JSONP 能跨源把数据取回来', jsonp && jsonp.accessToken === 'JSONP_TOKEN_DDD', JSON.stringify(jsonp));

console.log('\n【9】javascript: URL 可在目标页上下文执行');
await page.goto(ADMIN + '/app');
await sleep(500);
const cdp = await ctx.newCDPSession(page);
let jsRan = false;
try {
  await cdp.send('Page.navigate', { url: 'javascript:(()=>{window.__sh_jsran=1})()' });
  await sleep(500);
  jsRan = await page.evaluate(() => window.__sh_jsran === 1);
} catch (e) { /* ignore */ }
check('javascript: URL 执行成功（网页采集台路线 B 的基础）', jsRan === true);

console.log('\n【10】跨源回传通道');
await page.goto(COL + '/collector');
const beacon = await page.evaluate(async (col) => {
  const out = {};
  try {
    await fetch(col + '/collect', {
      method: 'POST', mode: 'no-cors',
      headers: { 'content-type': 'text/plain;charset=UTF-8' },
      body: 'probe-no-cors', keepalive: true,
    });
    out.noCors = 'sent';
  } catch (e) { out.noCors = String(e).slice(0, 60); }
  try { navigator.sendBeacon(col + '/collect', 'probe-beacon'); out.beacon = 'sent'; }
  catch (e) { out.beacon = String(e).slice(0, 60); }
  return out;
}, COL);
check('no-cors POST 可跨源发出', beacon.noCors === 'sent', String(beacon.noCors));
check('sendBeacon 可跨源发出', beacon.beacon === 'sent', String(beacon.beacon));

console.log('\n【11】<img> 盲测可区分 200 / 401');
await page.goto(COL + '/collector');
const oracle = await page.evaluate(async (a) => {
  const probe = (url) => new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve('hit');
    img.onerror = () => resolve('miss');
    img.src = url + (url.indexOf('?') > -1 ? '&' : '?') + 't=' + Date.now();
    setTimeout(() => resolve('timeout'), 5000);
  });
  return { withSession: await probe(a + '/pixel'), without: await probe(a + '/no-such-endpoint') };
}, ADMIN);
check('有会话的端点 → 命中', oracle.withSession === 'hit', JSON.stringify(oracle));
check('不存在的端点 → 未命中', oracle.without === 'miss', JSON.stringify(oracle));

await browser.close();
server.close();
fs.rmSync(TMP, { recursive: true, force: true });

console.log(`\n════════ 实测结论：${pass} 条成立 / ${fail} 条不成立 ════════`);
if (fail) {
  failures.forEach((f) => console.log('  · ' + f));
  process.exit(1);
}
