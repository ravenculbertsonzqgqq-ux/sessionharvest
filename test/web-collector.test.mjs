/* ===========================================================================
 * web-collector.test.mjs —— 「无扩展网页采集台」端到端验收
 * ---------------------------------------------------------------------------
 * 覆盖：
 *   [静态] 内联采集器源码：体内无注释 / 折行后仍合法 / 判定正则与 formats.js 同步
 *   [静态] 生成的 javascript: 指令：不含字面 '#'（否则会被当成片段截断）/ 折行后仍合法
 *   [浏览器] 路线 A：CORS 借道 —— 带凭据可读 / 无 CORS 被拦 / 无凭据可读 / 401 会话被拒
 *   [浏览器] 路线 A：HttpOnly Cookie 确实随请求带出（但页面仍读不到它的值）
 *   [浏览器] 路线 A：跨站时 Lax Cookie 不带（同站才带）
 *   [浏览器] 路线 B：地址栏指令（轻量版 / 自包含版 / 折行版）在目标页执行后，
 *                  采集台能收到 localStorage / sessionStorage / IndexedDB / 非 HttpOnly Cookie，
 *                  且【收不到】HttpOnly Cookie
 *   [浏览器] 路线 B：目标页 CSP script-src 'self' 时轻量版失效、自包含版仍然可用
 *   [浏览器] 路线 C：<img> 盲测能区分 200 与 401
 *   [浏览器] 结果渲染与导出（Playwright storageState 下载内容）
 *   [浏览器] 直接带 #d= 打开采集台可渲染结果
 * =========================================================================== */
import { chromium } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const ROOT = path.resolve(import.meta.dirname, '..');
const SITE = path.join(ROOT, 'site');

let pass = 0;
let fail = 0;
const failures = [];

function check(name, cond, extra) {
  if (cond) {
    pass++;
    console.log(`  ✓ ${name}`);
  } else {
    fail++;
    failures.push(name + (extra ? ' — ' + extra : ''));
    console.log(`  ✗ ${name}${extra ? ' — ' + extra : ''}`);
  }
}

function section(t) { console.log(`\n${t}`); }

/* ======================================================================
 * 静态检查
 * ====================================================================== */
section('【静态】内联采集器与指令生成');

const inlineSrc = fs.readFileSync(path.join(SITE, 'assets/harvest-inline.js'), 'utf8');
const formatsSrc = fs.readFileSync(path.join(SITE, 'assets/formats.js'), 'utf8');

const stripped = inlineSrc.replace(/^\s*\/\*[\s\S]*?\*\/\s*/, '');
check('采集器：文件头说明注释可被剥离', stripped !== inlineSrc);
check('采集器：体内不含行注释 //', !stripped.includes('//'));
check('采集器：体内不含块注释 /*', !stripped.includes('/*'));
check('采集器：剥离后非空', stripped.length > 500, `${stripped.length} 字节`);

const flattened = stripped.replace(/[ \t]*\r?\n[ \t]*/g, ' ').replace(/\s{2,}/g, ' ').trim();
let flatOk = true;
try { new Function(flattened); } catch (e) { flatOk = false; }
check('采集器：折行（浏览器粘贴换行）后仍是合法 JS', flatOk);

function extractRe(src, name) {
  const m = src.match(new RegExp(name + '\\s*=\\s*(/.*?/[a-z]*)'));
  return m ? m[1] : null;
}
const fToken = extractRe(formatsSrc, 'TOKEN_KEY');
const fCookie = extractRe(formatsSrc, 'COOKIE_KEY');
const fJwt = extractRe(formatsSrc, 'JWT_RE');
const iToken = extractRe(inlineSrc, 'TOKEN_KEY');
const iCookie = extractRe(inlineSrc, 'COOKIE_KEY');
const iJwt = extractRe(inlineSrc, 'JWT_RE');
check('采集器：TOKEN_KEY 与 formats.js 一致', !!iToken && iToken === fToken, `${iToken} vs ${fToken}`);
check('采集器：COOKIE_KEY 与 formats.js 一致', !!iCookie && iCookie === fCookie, `${iCookie} vs ${fCookie}`);
check('采集器：JWT_RE 与 formats.js 一致', !!iJwt && iJwt === fJwt, `${iJwt} vs ${fJwt}`);

/* ======================================================================
 * 本地服务器：目标站（模拟已登录后台） + 采集台静态站
 * ====================================================================== */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
);

const targetHits = [];
const target = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const origin = req.headers.origin || '';
  const cookie = req.headers.cookie || '';
  targetHits.push({ path: u.pathname, origin: origin || null, cookie: cookie || null });

  const json = (code, obj, extra) => {
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', ...(extra || {}) });
    res.end(JSON.stringify(obj));
  };

  if (u.pathname === '/app' || u.pathname === '/app-csp') {
    const csp = u.pathname === '/app-csp';
    res.setHeader('set-cookie', [
      'session=HTTPONLY_TOKEN_abc; Path=/; HttpOnly; SameSite=Lax',
      'visible=VISIBLE_TOKEN_xyz; Path=/; SameSite=Lax',
    ]);
    const headers = { 'content-type': 'text/html; charset=utf-8' };
    if (csp) headers['content-security-policy'] = "default-src 'self'; script-src 'self'; object-src 'none'";
    res.writeHead(200, headers);
    res.end(`<!doctype html><meta charset=utf-8><title>目标后台</title><body>
<script>
  localStorage.setItem('access_token','LS_ACCESS_TOKEN_123');
  sessionStorage.setItem('refresh_token','SS_REFRESH_TOKEN_456');
  try {
    var rq = indexedDB.open('sh_test_db', 1);
    rq.onupgradeneeded = function (e) { e.target.result.createObjectStore('tokens', { keyPath: 'id' }); };
    rq.onsuccess = function (e) {
      var db = e.target.result;
      var tx = db.transaction('tokens', 'readwrite');
      tx.objectStore('tokens').put({ id: 1, access_token: 'IDB_TOKEN_789' });
    };
  } catch (err) {}
</script></body>`);
    return;
  }

  /* 允许带凭据的 CORS：回显收到的 Cookie 头 */
  if (u.pathname === '/api/whoami') {
    json(200, { user: 'alice', accessToken: 'API_TOKEN_CCC', sawCookie: cookie || null }, {
      'access-control-allow-origin': origin || '*',
      'access-control-allow-credentials': 'true',
      'vary': 'Origin',
    });
    return;
  }

  /* 允许 CORS 但不允许带凭据 */
  if (u.pathname === '/api/nocred') {
    json(200, { accessToken: 'NO_CRED_TOKEN' }, { 'access-control-allow-origin': '*' });
    return;
  }

  /* 完全没有 CORS 头 */
  if (u.pathname === '/api/nocors') {
    json(200, { accessToken: 'SHOULD_NOT_BE_READABLE' });
    return;
  }

  /* 恒定 401：模拟「带上了凭据但会话已失效」 */
  if (u.pathname === '/api/expired') {
    json(401, { error: 'session expired' }, {
      'access-control-allow-origin': origin || '*',
      'access-control-allow-credentials': 'true',
      'vary': 'Origin',
    });
    return;
  }

  /* 需要会话，否则 401（带 CORS 头，浏览器才读得到状态码） */
  if (u.pathname === '/api/me') {
    const cors = {
      'access-control-allow-origin': origin || '*',
      'access-control-allow-credentials': 'true',
      'vary': 'Origin',
    };
    if (!cookie.includes('session=')) { json(401, { error: 'unauthorized' }, cors); return; }
    json(200, { ok: true, secret: 'PRIVATE_DATA' }, cors);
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
await new Promise((r) => target.listen(0, '127.0.0.1', r));
const TPORT = target.address().port;
const TARGET = `http://127.0.0.1:${TPORT}`;
const TARGET_ALT = `http://localhost:${TPORT}`;

/* 采集台静态站 */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json' };
const siteSrv = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/index.html';
  const file = path.join(SITE, p);
  if (!file.startsWith(SITE) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404); res.end('nf'); return;
  }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
  res.end(fs.readFileSync(file));
});
await new Promise((r) => siteSrv.listen(0, '127.0.0.1', r));
const COLLECTOR = `http://127.0.0.1:${siteSrv.address().port}`;

console.log(`\n目标站: ${TARGET}   采集台: ${COLLECTOR}`);

/* ======================================================================
 * 浏览器
 * ====================================================================== */
const browser = await chromium.launch({ headless: true, args: ['--disable-popup-blocking'] });
const ctx = await browser.newContext({ acceptDownloads: true });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });

/* 先去目标站建立会话 */
await page.goto(TARGET + '/app');
await sleep(800);
const targetCookie = await ctx.cookies(TARGET);
check('目标站已建立会话 Cookie（HttpOnly + 普通）',
  targetCookie.some((c) => c.name === 'session' && c.httpOnly) &&
  targetCookie.some((c) => c.name === 'visible' && !c.httpOnly));

/* ---------------- 采集台页面加载 ---------------- */
section('【浏览器】采集台页面');
await page.goto(COLLECTOR + '/web-collector.html');
await sleep(600);
check('页面无 JS 报错', errors.length === 0, errors.join(' | '));
check('页面提供三条路线', await page.evaluate(() => {
  const t = document.body.innerText;
  return /CORS 借道/.test(t) && /目标页内自采集/.test(t) && /登录态盲测/.test(t);
}));

/* ---------------- 路线 A ---------------- */
section('【浏览器】路线 A · CORS 借道');
const verdicts = await page.evaluate(async (t) => {
  const out = {};
  const r1 = await window.SHWebCollector.probeUrl(t + '/api/whoami', { diagnose: true });
  out.whoami = { verdict: r1.verdict, status: r1.status, sawCookie: r1.json && r1.json.sawCookie, tokens: r1.tokens.length };
  const r2 = await window.SHWebCollector.probeUrl(t + '/api/nocors', { diagnose: true });
  out.nocors = { verdict: r2.verdict, body: r2.body };
  const r3 = await window.SHWebCollector.probeUrl(t + '/api/nocred', { diagnose: true });
  out.nocred = { verdict: r3.verdict };
  const r4 = await window.SHWebCollector.probeUrl(t + '/api/expired', { diagnose: true });
  out.me = { verdict: r4.verdict, status: r4.status };
  const r5 = await window.SHWebCollector.probeUrl(t + '/api/me', { diagnose: true });
  out.meOk = { verdict: r5.verdict, status: r5.status };
  return out;
}, TARGET);

check('带凭据的 CORS 接口 → 读取成功', verdicts.whoami.verdict === 'credentialed-ok', JSON.stringify(verdicts.whoami));
check('响应体里确实带上了目标站的 HttpOnly 会话 Cookie',
  !!(verdicts.whoami.sawCookie || '').includes('session=HTTPONLY_TOKEN_abc'),
  String(verdicts.whoami.sawCookie));
check('响应体被识别出疑似 token', verdicts.whoami.tokens >= 1, JSON.stringify(verdicts.whoami));
check('无 CORS 的接口 → 被浏览器拦截', verdicts.nocors.verdict === 'blocked', JSON.stringify(verdicts.nocors));
check('无 CORS 接口的响应体读不到', !String(verdicts.nocors.body || '').includes('SHOULD_NOT_BE_READABLE'));
check('只允许 CORS 不允许带凭据 → 判定为「可读但无凭据」', verdicts.nocred.verdict === 'cors-no-credentials', JSON.stringify(verdicts.nocred));
check('401 → 判定为「会话被拒」', verdicts.me.verdict === 'session-rejected', JSON.stringify(verdicts.me));
check('带会话访问受保护接口 → 200', verdicts.meOk.verdict === 'credentialed-ok' && verdicts.meOk.status === 200, JSON.stringify(verdicts.meOk));

/* 通过界面按钮走一遍（真实点击，不是只查 DOM） */
await page.fill('#wc-relay-input', [
  `${TARGET}/api/whoami`,
  `${TARGET}/api/nocors`,
  `${TARGET}/api/nocred`,
].join('\n'));
await page.click('#wc-run-relay');
await page.waitForFunction(() => /带凭据读取成功|被浏览器拦截/.test(document.getElementById('wc-relay-results').innerText), null, { timeout: 15000 });
const relayText = await page.innerText('#wc-relay-results');
check('界面渲染出「带凭据读取成功」', /带凭据读取成功/.test(relayText));
check('界面渲染出「被浏览器拦截」', /被浏览器拦截/.test(relayText));
check('界面渲染出「可读但无凭据」', /可读但无凭据/.test(relayText));
check('界面直接显示出拿到的 token 值', relayText.includes('API_TOKEN_CCC'));

/* 跨站：Lax Cookie 不带（SameSite 细节） */
const cross = await page.evaluate(async (t) => {
  const r = await fetch(t + '/api/whoami', { credentials: 'include', mode: 'cors' });
  const j = await r.json();
  return j.sawCookie;
}, TARGET_ALT);
check('跨站（localhost vs 127.0.0.1）时 Lax 会话 Cookie 不随请求带出', !String(cross || '').includes('session='), String(cross));

/* ---------------- 路线 B ---------------- */
section('【浏览器】路线 B · 目标页内 javascript: 指令');

const ins = await page.evaluate(() => window.SHWebCollector.buildInstructions());
check('指令生成成功', ins.ok === true, JSON.stringify({ ok: ins.ok, bytes: ins.bodyBytes }));
check('轻量版指令很短（< 600 字节）', ins.light.length < 600, `${ins.light.length} 字节`);
check('指令里不含字面 #（否则会被地址栏当片段截断）', !ins.light.includes('#') && !ins.selfContained.includes('#'));
check('轻量版不含采集器源码（体积小）', !ins.light.includes('indexedDB.databases'));

/** 在目标标签页执行指令（等价于用户在地址栏回车），返回收到的采集包 */
async function runInstruction(targetUrl, instruction) {
  const tab = await ctx.newPage();
  await tab.goto(targetUrl);
  await sleep(700);
  const cdp = await ctx.newCDPSession(tab);
  await cdp.send('Page.navigate', { url: instruction });

  /* 结果有两种落地方式：弹出新标签页，或当前标签页直接跳转。
     统一处理：轮询所有页面，找到 URL 带 #d= 的那个。 */
  let cand = null;
  let hash = '';
  let payload = null;
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline && !cand) {
    for (const p of ctx.pages()) {
      let h = '';
      let env = null;
      try { h = await p.evaluate(() => location.hash || ''); } catch (e) { h = ''; }
      if (h.indexOf('#d=') === 0) { cand = p; hash = h; }
      if (!cand) {
        try { env = await p.evaluate(() => (window.SHWebCollector && window.SHWebCollector.state.envelope) || null); } catch (e) { env = null; }
        if (env) { cand = p; payload = env; }
      }
      if (cand) break;
    }
    if (!cand) await sleep(250);
  }

  if (cand && !payload) {
    for (let i = 0; i < 20 && !payload; i++) {
      try { payload = await cand.evaluate(() => (window.SHWebCollector && window.SHWebCollector.state.envelope) || null); } catch (e) { payload = null; }
      if (!payload) await sleep(200);
    }
  }
  await tab.close().catch(() => {});
  if (cand && cand !== tab) await cand.close().catch(() => {});
  return { hash, payload };
}

/* B1 轻量版 */
const light = await runInstruction(TARGET + '/app', ins.light);
check('轻量版：采集台收到回传（URL 片段）', !!light.payload, JSON.stringify({ hash: (light.hash || '').slice(0, 40) }));
const d1 = light.payload && light.payload.data;
check('轻量版：拿到 localStorage 的 token', d1 && d1.localStorage && d1.localStorage.access_token === 'LS_ACCESS_TOKEN_123');
check('轻量版：拿到 sessionStorage 的 token', d1 && d1.sessionStorage && d1.sessionStorage.refresh_token === 'SS_REFRESH_TOKEN_456');
check('轻量版：拿到非 HttpOnly Cookie', d1 && d1.cookies && d1.cookies.visible === 'VISIBLE_TOKEN_xyz');
check('轻量版：拿到 IndexedDB 记录', d1 && Array.isArray(d1.indexedDB) && d1.indexedDB.some((db) =>
  (db.stores || []).some((s) => (s.records || []).some((r) => r.access_token === 'IDB_TOKEN_789'))));
check('轻量版：拿不到 HttpOnly Cookie（硬限制）', d1 && !String(d1.cookie || '').includes('HTTPONLY_TOKEN_abc'), String(d1 && d1.cookie));
/* 命中计数按 formats.js 的规则算：access_token / refresh_token / IndexedDB 里的 access_token 共 3 处
   （名为 visible 的 Cookie 不算凭据 —— 规则就是这样，不是漏算） */
check('轻量版：命中计数正确（3 处）', d1 && d1.hitCount === 3, String(d1 && d1.hitCount));

/* B2 自包含版（不依赖外部脚本） */
const selfc = await runInstruction(TARGET + '/app', ins.selfContained);
check('自包含版：采集台收到回传', !!selfc.payload);
const d2 = selfc.payload && selfc.payload.data;
check('自包含版：拿到 localStorage 的 token', d2 && d2.localStorage && d2.localStorage.access_token === 'LS_ACCESS_TOKEN_123');

/* B3 折行版（模拟浏览器把粘贴的换行折成空格） */
const flatIns = ins.selfContained.replace(/[ \t]*\r?\n[ \t]*/g, ' ');
const flatRun = await runInstruction(TARGET + '/app', flatIns);
check('折行版：采集台收到回传（粘贴换行也不会失效）', !!flatRun.payload);
const d3 = flatRun.payload && flatRun.payload.data;
check('折行版：拿到 localStorage 的 token', d3 && d3.localStorage && d3.localStorage.access_token === 'LS_ACCESS_TOKEN_123');

/* B4 目标页有 CSP script-src 'self' 时：轻量版失效，自包含版仍可用 */
const cspLight = await runInstruction(TARGET + '/app-csp', ins.light);
check('CSP 页面：轻量版确实失效（外部脚本被拦）', !cspLight.payload);
const cspSelf = await runInstruction(TARGET + '/app-csp', ins.selfContained);
check('CSP 页面：自包含版仍然可用', !!cspSelf.payload);

/* ---------------- 路线 C ---------------- */
section('【浏览器】路线 C · 登录态盲测');
await page.click('#wc-run-blind');
await page.fill('#wc-blind-input', TARGET + '/pixel');
await page.click('#wc-run-blind');
await page.waitForFunction(() => /HIT|MISS|TIMEOUT/.test(document.getElementById('wc-blind-result').innerText), null, { timeout: 12000 });
const blindText = await page.innerText('#wc-blind-result');
check('盲测：有会话的端点 → 命中', /HIT/.test(blindText), blindText.slice(0, 80));
const blindMiss = await page.evaluate((t) => window.SHWebCollector.blindProbe(t + '/no-such-endpoint'), TARGET);
check('盲测：不存在的端点 → 未命中', blindMiss.verdict === 'miss', JSON.stringify(blindMiss));

/* ---------------- 结果渲染与导出 ---------------- */
section('【浏览器】结果渲染与导出');
await page.goto(COLLECTOR + '/web-collector.html');
await sleep(300);
const b64 = await page.evaluate((p) => {
  const bin = String.fromCharCode.apply(null, new TextEncoder().encode(JSON.stringify(p)));
  return btoa(bin);
}, { source: 'sessionharvest-inline', data: { url: TARGET + '/app', title: '目标后台', origin: TARGET, localStorage: { access_token: 'LS_ACCESS_TOKEN_123' }, sessionStorage: {}, cookie: 'visible=VISIBLE_TOKEN_xyz', cookies: { visible: 'VISIBLE_TOKEN_xyz' }, indexedDB: [], hitCount: 2 } });
await page.goto(COLLECTOR + '/web-collector.html#d=' + encodeURIComponent(b64));
await sleep(700);
const payloadText = await page.innerText('#wc-payload');
check('带 #d= 打开时渲染出采集结果', payloadText.includes('LS_ACCESS_TOKEN_123'), payloadText.slice(0, 120));
check('渲染出疑似凭据清单', payloadText.includes('access_token'));
const exportCount = await page.evaluate(() => document.querySelectorAll('[data-wc-export]').length);
check('提供多种导出格式', exportCount >= 6, `${exportCount} 个导出按钮`);
const [download] = await Promise.all([
  page.waitForEvent('download', { timeout: 10000 }),
  page.click('[data-wc-export="0"]'),
]);
const dlPath = await download.path();
const dlText = fs.readFileSync(dlPath, 'utf8');
check('导出的 Playwright storageState 内容正确', dlText.includes('access_token') && dlText.includes('LS_ACCESS_TOKEN_123'), dlText.slice(0, 160));

/* ======================================================================
 * 收尾
 * ====================================================================== */
await browser.close();
target.close();
siteSrv.close();

console.log(`\n════════ 结果：${pass} 通过 / ${fail} 失败 ════════`);
if (fail) {
  console.log('失败项：');
  failures.forEach((f) => console.log('  · ' + f));
  process.exit(1);
}
