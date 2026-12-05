#!/usr/bin/env node
/**
 * cdp/restore-state.mjs —— 把一份登录态「写回」另一个云浏览器环境
 * ---------------------------------------------------------------------------
 * 适用：把 A 账号环境采集到的登录态，迁移到 B 环境（另一个指纹/代理环境）复用。
 *
 * 支持输入：
 *   - Playwright / Puppeteer storageState JSON（{"cookies":[...],"origins":[...]}）
 *   - 本工具的 bundle JSON（{"pages":[...],"cookies":[...],"format":"sessionharvest"}）
 *   - cookies.txt（Netscape 格式，只恢复 cookie）
 *
 * 用法:
 *   node --experimental-websocket cdp/restore-state.mjs 58229 --in state.json
 *   node --experimental-websocket cdp/restore-state.mjs 58229 --in state.json --dry-run
 *   node --experimental-websocket cdp/restore-state.mjs 58229 --in state.json --reload
 *
 * 注意：迁移后务必保证目标环境的 UA / 时区 / 分辨率 / 代理 IP 与源环境一致，
 *       否则很多站点会判定异常并要求重新登录。
 */

import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const positional = args.filter((a) => !a.startsWith('--'));
const flag = (n, d) => { const i = args.indexOf('--' + n); return i > -1 ? args[i + 1] : d; };
const TARGET = positional[0];
const IN = flag('in', null);
const DRY = args.includes('--dry-run');
const RELOAD = args.includes('--reload');
if (!TARGET || !IN) {
  console.error('用法: node --experimental-websocket cdp/restore-state.mjs <debugPort|wsUrl> --in <state.json|cookies.txt> [--dry-run] [--reload]');
  process.exit(1);
}

/* ----------------------------------------------------------- CDP 客户端 */
class CDP {
  constructor(ws) { this.ws = ws; this.seq = 0; this.pending = new Map();
    ws.addEventListener('message', (ev) => this._onMessage(String(ev.data))); }
  static async connect(url) {
    if (typeof WebSocket === 'undefined') throw new Error('需要 Node 22+，或加 --experimental-websocket 运行');
    const ws = new WebSocket(url);
    await new Promise((res, rej) => { ws.addEventListener('open', res, { once: true });
      ws.addEventListener('error', () => rej(new Error('WebSocket 连接失败: ' + url)), { once: true }); });
    return new CDP(ws);
  }
  _onMessage(raw) {
    let msg; try { msg = JSON.parse(raw); } catch { return; }
    if (msg.id != null && this.pending.has(msg.id)) {
      const { resolve, reject } = this.pending.get(msg.id); this.pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message)); else resolve(msg.result);
      return;
    }
  }
  send(method, params = {}, sessionId) {
    const id = ++this.seq; const payload = { id, method, params }; if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify(payload));
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('CDP 超时: ' + method)); } }, 30000);
    });
  }
  close() { try { this.ws.close(); } catch {} }
}

async function resolveWsUrl(t) {
  if (/^wss?:\/\//.test(t)) return t;
  const port = t.replace(/^.*:(\d+).*$/, '$1');
  const j = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  if (!j.webSocketDebuggerUrl) throw new Error('该端口不是 CDP 端点');
  return j.webSocketDebuggerUrl;
}

/* ------------------------------------------------------------ 解析输入 */
function parseInput(text) {
  const cookies = [];
  const origins = new Map(); // origin -> {localStorage:{}, sessionStorage:{}}
  const t = text.trim();

  if (t.startsWith('#') || (t.includes('\t') && !t.startsWith('{'))) {
    /* Netscape cookies.txt */
    for (const line of t.split(/\r?\n/)) {
      if (!line.trim() || line.startsWith('#')) continue;
      const p = line.split('\t');
      if (p.length < 7) continue;
      const [domain, , path, secure, expires, name, ...rest] = p;
      cookies.push({
        name, value: rest.join('\t'), domain: domain.replace(/^\./, ''), path: path || '/',
        secure: secure === 'TRUE', httpOnly: false,
        expires: expires && expires !== '0' ? Number(expires) : undefined,
      });
    }
    return { cookies, origins };
  }

  const obj = JSON.parse(t);
  if (obj.format === 'sessionharvest' && obj.pages) {
    for (const c of obj.cookies || []) cookies.push(c);
    for (const p of obj.pages) {
      if (!p.origin) continue;
      const cur = origins.get(p.origin) || { localStorage: {}, sessionStorage: {} };
      Object.assign(cur.localStorage, p.localStorage || {});
      Object.assign(cur.sessionStorage, p.sessionStorage || {});
      origins.set(p.origin, cur);
    }
    return { cookies, origins };
  }
  /* Playwright storageState */
  for (const c of obj.cookies || []) cookies.push(c);
  for (const o of obj.origins || []) {
    const cur = origins.get(o.origin) || { localStorage: {}, sessionStorage: {} };
    for (const it of o.localStorage || []) cur.localStorage[it.name] = it.value;
    origins.set(o.origin, cur);
  }
  return { cookies, origins };
}

/* ------------------------------------------------------------- 主流程 */
const wsUrl = await resolveWsUrl(TARGET);
const cdp = await CDP.connect(wsUrl);

const { cookies, origins } = parseInput(readFileSync(IN, 'utf8'));
console.error(`[restore] 解析到 cookie ${cookies.length} 条，origin ${origins.size} 个`);

const plan = { cookies: cookies.length, origins: [...origins.keys()], dryRun: DRY };
if (DRY) { console.log(JSON.stringify(plan, null, 2)); cdp.close(); process.exit(0); }

const report = { cookiesSet: 0, cookiesFailed: [], localStorageSet: 0, sessionStorageSet: 0, origins: [], errors: [] };

/* 1) cookies */
const cdpCookies = cookies.map((c) => {
  const domain = String(c.domain || '').replace(/^\./, '');
  const o = {
    name: c.name,
    value: c.value,
    domain: c.domain && c.domain.startsWith('.') ? '.' + domain : domain,
    path: c.path || '/',
    secure: !!c.secure,
    httpOnly: !!c.httpOnly,
  };
  const same = String(c.sameSite || '').toLowerCase();
  if (same.includes('strict')) o.sameSite = 'Strict';
  else if (same.includes('none')) o.sameSite = 'None';
  else if (same.includes('lax')) o.sameSite = 'Lax';
  const exp = c.expires ?? c.expirationDate;
  if (exp != null && exp > 0) o.expires = Math.floor(exp);
  return o;
});
try {
  /* 目标环境可能有多个 browser context（Playwright/无痕/不同指纹环境），逐个写入 */
  let ctxIds = [];
  try { ctxIds = (await cdp.send('Target.getBrowserContexts')).browserContextIds || []; } catch {}
  const targets = ctxIds.length ? ctxIds : [null];
  for (const cid of targets) {
    try {
      await cdp.send('Storage.setCookies', { cookies: cdpCookies, ...(cid ? { browserContextId: cid } : {}) });
    } catch (e) {
      report.errors.push(`Storage.setCookies(${cid || 'default'}): ${e.message}`);
    }
  }
  /* 回读校验：确认真的写进去了 */
  let written = 0;
  for (const cid of targets) {
    try {
      const r = await cdp.send('Storage.getCookies', cid ? { browserContextId: cid } : {});
      const have = new Set((r.cookies || []).map((c) => `${c.name}|${c.domain}|${c.path}`));
      for (const c of cdpCookies) {
        if (have.has(`${c.name}|${c.domain}|${c.path}`)) written++;
      }
    } catch {}
  }
  report.cookiesSet = written;
  if (!written) {
    /* 退路：逐个用 Network.setCookie（需要 url） */
    for (const c of cdpCookies) {
      try {
        await cdp.send('Network.setCookie', { url: `${c.secure ? 'https' : 'http'}://${c.domain.replace(/^\./, '')}${c.path}`, ...c });
        report.cookiesSet++;
      } catch (e2) { report.cookiesFailed.push(`${c.name}: ${e2.message}`); }
    }
  }
} catch (e) {
  report.errors.push('setCookies: ' + e.message);
}

/* 2) localStorage / sessionStorage —— 为每个 origin 找到（或新建）一个标签页 */
const { targetInfos } = await cdp.send('Target.getTargets');
const pages = targetInfos.filter((t) => t.type === 'page');

for (const [origin, data] of origins) {
  let target = pages.find((t) => t.url.startsWith(origin));
  let created = false;
  if (!target) {
    try {
      const { targetId } = await cdp.send('Target.createTarget', { url: origin });
      target = { targetId, url: origin };
      created = true;
    } catch (e) {
      report.errors.push(`无法为 ${origin} 创建标签页: ${e.message}`);
      continue;
    }
  }
  try {
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: target.targetId, flatten: true });
    try { await cdp.send('Page.enable', {}, sessionId); } catch {}

    for (const [k, v] of Object.entries(data.localStorage || {})) {
      try {
        await cdp.send('DOMStorage.setDOMStorageItem', { storageId: { securityOrigin: origin, isLocalStorage: true }, key: k, value: String(v) }, sessionId);
        report.localStorageSet++;
      } catch (e) { report.errors.push(`localStorage ${origin}#${k}: ${e.message}`); }
    }
    for (const [k, v] of Object.entries(data.sessionStorage || {})) {
      try {
        await cdp.send('Runtime.evaluate', {
          expression: `try{sessionStorage.setItem(${JSON.stringify(k)},${JSON.stringify(String(v))})}catch(e){}`,
        }, sessionId);
        report.sessionStorageSet++;
      } catch (e) { report.errors.push(`sessionStorage ${origin}#${k}: ${e.message}`); }
    }
    report.origins.push(origin);
  } catch (e) {
    report.errors.push(`${origin}: ${e.message}`);
  } finally {
    if (created) { try { await cdp.send('Target.closeTarget', { targetId: target.targetId }); } catch {} }
  }
}

/* 3) 可选：刷新页面让新登录态生效 */
if (RELOAD) {
  for (const t of targetInfos.filter((x) => x.type === 'page')) {
    try {
      const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: t.targetId, flatten: true });
      await cdp.send('Page.reload', {}, sessionId);
    } catch { /* 忽略 */ }
  }
}

cdp.close();
console.log(JSON.stringify(report, null, 2));
