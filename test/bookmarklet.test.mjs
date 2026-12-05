import { chromium } from 'playwright';
import { setTimeout as sleep } from 'node:timers/promises';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { startFixture } from './helpers.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const { proc: server, url } = await startFixture();

/* 读取全部便签变体（每个文件导出独立全局，避免互相覆盖） */
const variants = [
  ['full', 'bookmarklet/dump.js', 'BM_FULL_CODE'],
  ['peek', 'bookmarklet/variants/peek.js', 'BM_PEEK_CODE'],
  ['copy', 'bookmarklet/variants/copy.js', 'BM_COPY_CODE'],
  ['curl', 'bookmarklet/variants/curl.js', 'BM_CURL_CODE'],
];
const codes = {};
for (const [name, file, key] of variants) {
  const sandbox = { window: {} };
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), sandbox);
  const code = sandbox.window[key];
  if (!code) throw new Error(file + ' 未导出 ' + key);
  const bare = code.replace(/^javascript:/, '');
  new Function(bare); // 语法校验
  // URL 敏感字符检查（会在 href 里被截断）
  const bad = ['#', '%', '"', '<', '>', '&', '\\', '\n', '\t'].filter((ch) => bare.includes(ch));
  if (bad.length) throw new Error(file + ' 含 URL 敏感字符: ' + JSON.stringify(bad));
  codes[name] = bare;
  console.log(`[${name}] ${bare.length} 字符，语法/URL 检查通过`);
}

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();
await page.goto(url + '/a');
await sleep(900);

const results = {};
for (const [name] of variants) {
  await page.evaluate(codes[name]);
  await sleep(400);
  const panel = await page.$('[data-tk-box]');
  const text = panel ? await panel.innerText() : '';
  results[name] = { panel: !!panel, text };
  console.log(`[${name}] 面板=${!!panel} 长度=${text.length}`);
  await page.evaluate(() => { const b = document.querySelector('[data-tk-box]'); if (b) b.remove(); });
}

/* CURL 变体需要真的抓到请求（注意：刷新页面后钩子会失效，需重新点击便签） */
const curlPage = await browser.newPage();
await curlPage.goto(url + '/b');
await sleep(500);
await curlPage.evaluate(codes.curl);
await sleep(300);
await curlPage.evaluate(() => {
  fetch('/api/me', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-jwt-token' },
    body: JSON.stringify({ hello: 'world' }),
  }).then((r) => r.json()).catch(() => {});
});
await sleep(1200);
const curlText = await curlPage.evaluate(() => {
  const p = document.querySelector('[data-tk-box]');
  return p ? p.innerText : '';
});
console.log('\n--- CURL 变体抓到 ---');
console.log(curlText.slice(0, 500));

console.log('\n--- FULL 变体输出 ---');
console.log(results.full.text.slice(0, 700));

const checks = {
  'FULL 面板出现': results.full.panel,
  'FULL 含 access_token': results.full.text.includes('access_token'),
  'FULL 含 refresh_token': results.full.text.includes('refresh_token'),
  'FULL 含 csrfToken': results.full.text.includes('csrfToken'),
  'PEEK 面板出现': results.peek.panel,
  'PEEK 含 token': results.peek.text.includes('access_token'),
  'COPY 面板出现(提示条)': results.copy.panel,
  'COPY 含复制提示': /已复制|复制失败/.test(results.copy.text),
  'CURL 面板出现': results.curl.panel,
  'CURL 抓到请求': /curl /.test(curlText),
  'CURL 含 Authorization 头': /Authorization: Bearer test-jwt-token/.test(curlText),
  'CURL 含请求体': /--data-raw/.test(curlText),
};
console.log('\n--- 校验 ---');
for (const [k, v] of Object.entries(checks)) console.log((v ? '  ✅ ' : '  ❌ ') + k);
const ok = Object.values(checks).every(Boolean);
console.log(ok ? '\n✅ 便签脚本（4 种形态）端到端测试通过' : '\n❌ 便签脚本端到端测试未通过');

await browser.close();
server.kill();
process.exit(ok ? 0 : 1);
