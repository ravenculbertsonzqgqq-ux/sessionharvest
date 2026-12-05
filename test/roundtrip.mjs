/* 端到端「登录态迁移」验证：
 * 环境 A 登录 → CDP 导出 state → 环境 B(全新，未登录) 导入 state → 校验 cookie / localStorage
 * 关键：fixture 只在 /a 下发会话 Cookie；环境 B 先访问 /b（不下发 Cookie），
 *       确保校验到的 Cookie 是「恢复写入」的而不是页面自己发的。
 */
import { chromium } from 'playwright';
import { setTimeout as sleep } from 'node:timers/promises';
import fs from 'node:fs';
import { startFixture, runCmd } from './helpers.mjs';

const STATE = '/tmp/state.json';
const BUNDLE = '/tmp/bundle.json';
const PORT_A = 9700 + Math.floor(Math.random() * 200);
const PORT_B = PORT_A + 1;

const { proc: server, url } = await startFixture();

fs.rmSync('/tmp/profA', { recursive: true, force: true });
fs.rmSync('/tmp/profB', { recursive: true, force: true });

/* ---------------- 环境 A：登录并产生各类凭据 ---------------- */
const A = await chromium.launchPersistentContext('/tmp/profA', {
  channel: 'chromium', headless: true, args: [`--remote-debugging-port=${PORT_A}`],
});
const pa = await A.newPage();
await pa.goto(url + '/a');
await sleep(1800);

console.log('--- 1) 从环境 A 导出 ---');
await runCmd(['--experimental-websocket', 'cdp/export-state.mjs', String(PORT_A), '--format', 'state', '--out', STATE]);
await runCmd(['--experimental-websocket', 'cdp/export-state.mjs', String(PORT_A), '--format', 'bundle', '--out', BUNDLE]);

const state = JSON.parse(fs.readFileSync(STATE, 'utf8'));
const bundle = JSON.parse(fs.readFileSync(BUNDLE, 'utf8'));
const aSession = state.cookies.find((c) => c.name === 'session');
console.log('导出 cookies:', state.cookies.map((c) => `${c.name}${c.httpOnly ? '(HttpOnly)' : ''}`).join(', '));
console.log('导出 origins:', state.origins.map((o) => o.origin + ' [' + o.localStorage.map((x) => x.name).join('/') + ']').join(' | '));
console.log('导出 IndexedDB:', bundle.pages[0]?.indexedDB?.map((d) => `${d.name}[${d.stores.map((s) => s.name).join(',')}]`).join(' ') || '(无)');
console.log('A 的 session 值:', aSession?.value);

/* ---------------- 环境 B：全新环境，未登录 ---------------- */
const B = await chromium.launchPersistentContext('/tmp/profB', {
  channel: 'chromium', headless: true, args: [`--remote-debugging-port=${PORT_B}`],
});
const pb = await B.newPage();
await pb.goto(url + '/b');   // /b 不下发 Cookie
await sleep(800);

console.log('\n--- 2) 环境 B 恢复前 ---');
console.log('cookie:', (await B.cookies(url)).map((c) => c.name).join(', ') || '(无)');
console.log('localStorage.access_token:', await pb.evaluate(() => localStorage.getItem('access_token')));

console.log('\n--- 3) 写入登录态 ---');
console.log(await runCmd(['--experimental-websocket', 'cdp/restore-state.mjs', String(PORT_B), '--in', STATE]));

await sleep(800);
console.log('\n--- 4) 环境 B 恢复后 ---');
const cookiesB = await B.cookies(url);
console.log('cookie:', cookiesB.map((c) => `${c.name}=${c.value}${c.httpOnly ? '(HttpOnly)' : ''}`).join(', ') || '(无)');
const lsB = await pb.evaluate(() => ({ access_token: localStorage.getItem('access_token'), refresh_token: localStorage.getItem('refresh_token') }));
console.log('localStorage:', JSON.stringify(lsB));

const bSession = cookiesB.find((c) => c.name === 'session');
const checks = {
  'HttpOnly session cookie 已恢复且值一致': !!bSession && bSession.value === aSession?.value,
  'refresh_cookie 已恢复': cookiesB.some((c) => c.name === 'refresh_cookie'),
  'localStorage access_token 已恢复': !!lsB.access_token?.startsWith('eyJ'),
  'localStorage refresh_token 已恢复': !!lsB.refresh_token,
  'IndexedDB 已在导出包中': (bundle.pages[0]?.indexedDB || []).length > 0,
};
console.log('\n--- 校验 ---');
for (const [k, v] of Object.entries(checks)) console.log((v ? '  ✅ ' : '  ❌ ') + k);
const ok = Object.values(checks).every(Boolean);

console.log(ok ? '\n✅ 登录态迁移（导出 → 导入 → 复用）验证通过' : '\n❌ 登录态迁移验证未通过');

await A.close();
await B.close();
server.kill();
process.exit(ok ? 0 : 1);
