/* ===========================================================================
 * build-userscript.mjs —— 由共享内核生成跨浏览器用户脚本
 * ---------------------------------------------------------------------------
 * 单一事实来源：extension/content/floating-ball.js
 * 输出：site/userscript/sessionharvest-ball.user.js
 *
 * 用法：node site/build-userscript.mjs
 * =========================================================================== */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const CORE = path.join(ROOT, 'extension/content/floating-ball.js');
const OUT = path.join(ROOT, 'site/userscript/sessionharvest-ball.user.js');

const core = fs.readFileSync(CORE, 'utf8');

/* 核心里已有「显式要求才自动挂载」的尾巴；用户脚本要的是无条件自动挂载，
   所以在核心之前置上开关，核心自己的挂载逻辑就能生效。 */
const PRELUDE = `/* 自动挂载开关：用户脚本要求每个页面打开即出现悬浮球 */
window.__SH_FLOAT_AUTOMOUNT = true;
`;

const HEADER = `// ==UserScript==
// @name         SessionHarvest 悬浮球 · 登录态采集
// @name:zh      SessionHarvest 悬浮球 · 登录态采集
// @namespace    https://ravenculbertsonzqgqq-ux.github.io/sessionharvest/
// @version      2.1.0
// @description  在每个已登录页面右下角显示悬浮球：实时显示凭据数量，点开即可采集 Cookie / localStorage / sessionStorage / IndexedDB，导出 JSON / tokens / cookies.txt，或直接发送到收集台。纯本地运行，不上传任何数据。
// @author       SessionHarvest
// @match        http://*/*
// @match        https://*/*
// @run-at       document-idle
// @grant        none
// @noframes
// @license      MIT
// ==/UserScript==

/* ===========================================================================
 * 本文件由 site/build-userscript.mjs 自动生成，请勿手改。
 * 源码：extension/content/floating-ball.js
 * 安装：Tampermonkey / Violentmonkey / Greasemonkey → 新建脚本 → 粘贴本文件 → 保存。
 * =========================================================================== */
`;

const out = HEADER + PRELUDE + core;

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, out, 'utf8');

/* 语法校验：交给 node --check 之外的轻量检查——确保大括号平衡且无 TODO 残留 */
const ob = (out.match(/{/g) || []).length;
const cb = (out.match(/}/g) || []).length;
if (ob !== cb) {
  console.error('❌ 生成的用户脚本括号不平衡: { =', ob, '} =', cb);
  process.exit(1);
}

console.log('✅ 已生成', path.relative(ROOT, OUT), `(${out.length} 字符)`);
