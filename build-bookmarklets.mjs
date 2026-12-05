#!/usr/bin/env node
/**
 * build-bookmarklets.mjs —— 由 src/*.js 模板生成可用的便签脚本
 * ---------------------------------------------------------------------------
 *   node site/build-bookmarklets.mjs --url https://your.site/repo/ --out site/bookmarklets
 *   node site/build-bookmarklets.mjs --urls https://a.com/,https://b.com/ --out site/bookmarklets
 *
 * 产物会自动校验：
 *   1) 不含 URL 敏感字符（# % " < > & \ 换行）——否则拖到书签栏会被截断
 *   2) 语法正确（new Function 解析）
 *
 * 收集台地址支持多个候选：便签会按顺序尝试，第一个能应答（sh-ack）的即被采用，
 * 因此同一份便签在 GitHub Pages / 备用域名 / 本地调试之间都能投递。
 */
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const flag = (n, d) => { const i = args.indexOf('--' + n); return i > -1 ? args[i + 1] : d; };
const flagAll = (n) => args.reduce((acc, v, i) => (v === '--' + n && args[i + 1] ? [...acc, args[i + 1]] : acc), []);

const rawUrls = [...flagAll('url'), ...(flag('urls', '') ? flag('urls', '').split(',') : [])]
  .map((s) => String(s || '').trim())
  .filter(Boolean);
if (!rawUrls.length) rawUrls.push('https://ravenculbertsonzqgqq-ux.github.io/sessionharvest/');

const OUT_DIR = flag('out', path.resolve(path.dirname(new URL(import.meta.url).pathname), 'bookmarklets'));
const SRC_DIR = path.join(OUT_DIR, 'src');

const COLLECTOR_URLS = [...new Set(rawUrls.map((u) => (u.endsWith('/') ? u : u + '/')))];
const URL_LIST_JSON = '[' + COLLECTOR_URLS.map((u) => "'" + u + "'").join(',') + ']';
const ORIGIN_LIST_JSON = '[' + COLLECTOR_URLS.map((u) => {
  try { return "'" + new URL(u).origin + "'"; } catch { return "'*'"; }
}).join(',') + ']';

const FORBIDDEN = ['#', '%', '"', '<', '>', '&', '\\', '\n', '\r', '\t'];
const files = readdirSync(SRC_DIR).filter((f) => f.endsWith('.js'));

let failed = 0;
for (const f of files) {
  const src = readFileSync(path.join(SRC_DIR, f), 'utf8');
  const m = src.match(/window\.(BM_[A-Z]+)_NAME\s*=\s*'([^']*)'/);
  const t = src.match(/window\.(BM_[A-Z]+)_TEMPLATE\s*=\s*\n?\s*"([\s\S]*?)";\s*$/m);
  if (!m || !t) { console.error(`✗ ${f}: 缺少 BM_*_NAME / BM_*_TEMPLATE`); failed++; continue; }
  const key = m[1];
  const name = m[2];
  const code = t[2]
    .replace('__COLLECTOR_URLS__', URL_LIST_JSON)
    .replace('__COLLECTOR_ORIGINS__', ORIGIN_LIST_JSON);

  const bad = FORBIDDEN.filter((ch) => code.includes(ch));
  if (bad.length) {
    console.error(`✗ ${f}: 产物含 URL 敏感字符 ${JSON.stringify(bad)}`);
    failed++;
    continue;
  }
  try {
    new Function(code.replace(/^javascript:/, ''));
  } catch (e) {
    console.error(`✗ ${f}: 语法错误 — ${e.message}`);
    failed++;
    continue;
  }
  const out = `/* ${name} — 由 site/bookmarklets/src/${f} 构建，请勿手改
 * 收集台候选: ${COLLECTOR_URLS.join(' , ')}
 * 生成: node site/build-bookmarklets.mjs --urls ${COLLECTOR_URLS.join(',')}
 */
window.${key}_NAME = ${JSON.stringify(name)};
window.${key}_CODE = ${JSON.stringify(code)};
window.${key}_COLLECTORS = ${JSON.stringify(COLLECTOR_URLS)};
window.BM_NAME = window.${key}_NAME;
window.BM_CODE = window.${key}_CODE;
`;
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(path.join(OUT_DIR, f), out);
  console.log(`✓ ${f}  ${key}  ${code.length} 字符`);
}

if (failed) { console.error(`\n构建失败：${failed} 个文件有问题`); process.exit(1); }
console.log(`\n构建完成 → ${OUT_DIR}`);
console.log(`收集台候选: ${COLLECTOR_URLS.join(' , ')}`);
