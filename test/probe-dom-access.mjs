/* ===========================================================================
 * probe-dom-access.mjs —— 跨源 iframe 到底什么时候能读 DOM / storage？
 * ---------------------------------------------------------------------------
 * 这是「无扩展网页采集台」最容易被想当然的一处：很多人以为
 * 「同站（*.corp.com）就等于同源，父页面能读子 iframe」。
 * 实测结论：**同站也不行**。只有当 iframe 与页面**完全同源**时才读得到。
 *
 * 跑法：node test/probe-dom-access.mjs
 * =========================================================================== */
import { chromium } from 'playwright';
import { setTimeout as sleep } from 'node:timers/promises';
import https from 'node:https';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const TMP = '/tmp/sh-dom-' + Date.now();
fs.mkdirSync(TMP, { recursive: true });
execFileSync('openssl', [
  'req', '-x509', '-newkey', 'rsa:2048', '-keyout', path.join(TMP, 'k.pem'),
  '-out', path.join(TMP, 'c.pem'), '-days', '2', '-nodes',
  '-subj', '/CN=collector.corp.test',
  '-addext', 'subjectAltName=DNS:collector.corp.test,DNS:admin.corp.test,DNS:other-site.test,DNS:admin.other-site.test,IP:127.0.0.1',
], { stdio: 'ignore' });

const server = https.createServer({
  key: fs.readFileSync(path.join(TMP, 'k.pem')),
  cert: fs.readFileSync(path.join(TMP, 'c.pem')),
}, (req, res) => {
  const u = new URL(req.url, 'https://x');
  if (u.pathname === '/app' || u.pathname === '/app-domain') {
    res.setHeader('set-cookie', 'visible=VISIBLE_TOKEN_xyz; Path=/; SameSite=Lax');
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    const relax = u.pathname === '/app-domain' ? "document.domain='corp.test';" : '';
    res.end(`<!doctype html><meta charset=utf-8><title>admin</title><body><script>
      ${relax}
      localStorage.setItem('access_token','LS_ACCESS_TOKEN_123');
      sessionStorage.setItem('refresh_token','SS_REFRESH_TOKEN_456');
    </script></body>`);
    return;
  }
  if (u.pathname === '/collector') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><meta charset=utf-8><title>collector</title><body>collector</body>');
    return;
  }
  res.writeHead(404); res.end('x');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const P = server.address().port;

const browser = await chromium.launch({
  headless: true,
  args: ['--ignore-certificate-errors', `--host-resolver-rules=MAP collector.corp.test 127.0.0.1,MAP admin.corp.test 127.0.0.1,MAP other-site.test 127.0.0.1,MAP admin.other-site.test 127.0.0.1`],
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

const CASES = [
  { name: '同站不同源（collector.corp.test → admin.corp.test）', top: `https://collector.corp.test:${P}/collector`, child: `https://admin.corp.test:${P}/app`, relax: false },
  { name: '同站不同源 + 父页面设 document.domain', top: `https://collector.corp.test:${P}/collector`, child: `https://admin.corp.test:${P}/app`, relax: true },
  { name: '同站不同源 + 子页面自己设 document.domain', top: `https://collector.corp.test:${P}/collector`, child: `https://admin.corp.test:${P}/app-domain`, relax: true },
  { name: '跨站（corp.test → other-site.test）', top: `https://collector.corp.test:${P}/collector`, child: `https://admin.other-site.test:${P}/app`, relax: true },
  { name: '跨站（other-site.test → admin.other-site.test）', top: `https://other-site.test:${P}/collector`, child: `https://admin.other-site.test:${P}/app`, relax: false },
  { name: '完全同源（collector.corp.test → collector.corp.test）', top: `https://collector.corp.test:${P}/collector`, child: `https://collector.corp.test:${P}/app`, relax: false, expectReadable: true },
];

console.log(`浏览器: ${browser.version()}\n`);
for (const c of CASES) {
  await page.goto(c.top);
  await sleep(400);
  const r = await page.evaluate(async ({ child, relax }) => {
    const out = {};
    const f = document.createElement('iframe');
    f.src = child;
    document.body.appendChild(f);
    await new Promise((res) => { f.onload = res; setTimeout(res, 4000); });
    await new Promise((res) => setTimeout(res, 300));
    if (relax) {
      try { document.domain = 'corp.test'; out.parentRelaxed = true; } catch (e) { out.parentErr = String(e).slice(0, 50); }
    }
    try { out.cookie = f.contentWindow.document.cookie; } catch (e) { out.cookieErr = 'SecurityError'; }
    try { out.ls = f.contentWindow.localStorage.getItem('access_token'); } catch (e) { out.lsErr = 'SecurityError'; }
    try { out.ss = f.contentWindow.sessionStorage.getItem('refresh_token'); } catch (e) { out.ssErr = 'SecurityError'; }
    f.remove();
    return out;
  }, c);
  console.log(`${c.name}\n    ${JSON.stringify(r)}`);
  if (c.expectReadable) {
    check(`${c.name} → 能读（对照组）`, !!r.cookie && r.ls === 'LS_ACCESS_TOKEN_123' && r.ss === 'SS_REFRESH_TOKEN_456');
  } else {
    check(`${c.name} → 读不到`, !r.cookie && !r.ls && !r.ss && !!r.cookieErr);
  }
}

await browser.close();
server.close();
fs.rmSync(TMP, { recursive: true, force: true });

console.log(`\n════════ 结论：${pass} 条成立 / ${fail} 条不成立 ════════`);
console.log('同站（同一可注册域）**不等于**同源；document.domain 放宽在现代 Chrome 已不可用。');
if (fail) {
  failures.forEach((f) => console.log('  · ' + f));
  process.exit(1);
}
