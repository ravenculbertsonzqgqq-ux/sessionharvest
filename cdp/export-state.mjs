#!/usr/bin/env node
/**
 * cdp/export-state.mjs —— 从云浏览器环境导出「可迁移的登录态」
 * ---------------------------------------------------------------------------
 * 直接通过 CDP 读取目标环境，导出：
 *   - cookies（含 HttpOnly / partitioned）
 *   - localStorage / sessionStorage（每个 origin）
 *   - IndexedDB 对象仓库
 *   - 环境指纹线索（UA / 时区 / 分辨率 / WebGL …，迁移时需保持一致）
 *
 * 输出格式：
 *   --format state    Playwright / Puppeteer storageState（cookies + origins）
 *   --format bundle   完整包（本工具自有格式，含 IndexedDB / env / tokenIndex）
 *   --format cookiestxt   Netscape cookies.txt
 *   --format json     上述 state 的 JSON（等价 state）
 *
 * 用法:
 *   node --experimental-websocket cdp/export-state.mjs 58229 --out state.json
 *   node --experimental-websocket cdp/export-state.mjs 58229 --format bundle --out bundle.json
 *   node --experimental-websocket cdp/export-state.mjs 58229 --match example.com
 */

import { writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const positional = args.filter((a) => !a.startsWith('--'));
const flag = (n, d) => { const i = args.indexOf('--' + n); return i > -1 ? args[i + 1] : d; };
const TARGET = positional[0];
const FORMAT = (flag('format', 'state') || 'state').toLowerCase();
const OUT = flag('out', null);
const MATCH = flag('match', null);
if (!TARGET) {
  console.error('用法: node --experimental-websocket cdp/export-state.mjs <debugPort|wsUrl> [--format state|bundle|cookiestxt] [--out 文件] [--match 域名]');
  process.exit(1);
}

/* ----------------------------------------------------------- CDP 客户端 */
class CDP {
  constructor(ws) { this.ws = ws; this.seq = 0; this.pending = new Map(); this.handlers = new Map();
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
    if (msg.method) { const s = this.handlers.get(msg.method); if (s) for (const fn of s) fn(msg.params, msg.sessionId); }
  }
  send(method, params = {}, sessionId) {
    const id = ++this.seq; const payload = { id, method, params }; if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify(payload));
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('CDP 超时: ' + method)); } }, 30000);
    });
  }
  on(m, fn) { if (!this.handlers.has(m)) this.handlers.set(m, new Set()); this.handlers.get(m).add(fn); }
  close() { try { this.ws.close(); } catch {} }
}

async function resolveWsUrl(t) {
  if (/^wss?:\/\//.test(t)) return t;
  const port = t.replace(/^.*:(\d+).*$/, '$1');
  const j = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  if (!j.webSocketDebuggerUrl) throw new Error('该端口不是 CDP 端点');
  return j.webSocketDebuggerUrl;
}

const TOKEN_KEY = /(^|[_\-.])(access|refresh|id|user|bearer|session|csrf|xsrf|oauth|auth)?_?token|jwt|authorization|credential|secret|sessionid|authtoken|api[-_]?key|access[-_]?key|sign(ature)?/i;
const JWT_RE = /^[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}$/;

function findTokens(obj, base = '', out = [], depth = 0) {
  if (depth > 8 || obj == null) return out;
  if (typeof obj === 'string') {
    const t = obj.trim();
    if ((t.startsWith('{') || t.startsWith('[')) && t.length > 2) { try { return findTokens(JSON.parse(t), base, out, depth + 1); } catch {} }
    if ((TOKEN_KEY.test(base.split('.').pop() || '') || JWT_RE.test(obj)) && obj.length > 4) out.push({ path: base, value: obj });
    return out;
  }
  if (typeof obj !== 'object') return out;
  for (const [k, v] of Object.entries(obj)) {
    const p = base ? `${base}.${k}` : k;
    if (typeof v === 'string') {
      if (TOKEN_KEY.test(k) || JWT_RE.test(v)) out.push({ path: p, value: v });
      const t = v.trim();
      if ((t.startsWith('{') || t.startsWith('[')) && t.length > 2) { try { findTokens(JSON.parse(t), p, out, depth + 1); } catch {} }
    } else findTokens(v, p, out, depth + 1);
  }
  return out;
}

/* --------------------------------------------- 页面内采集（自包含脚本） */
const COLLECT_SRC = `(async () => {
  const out = { url: location.href, origin: location.origin, title: document.title,
    localStorage: {}, sessionStorage: {}, cookie: '', indexedDB: [], env: null, errors: [] };
  const clone = (v, seen = new WeakSet()) => {
    if (v === null || typeof v !== 'object') {
      if (typeof v === 'bigint') return { __type: 'BigInt', value: v.toString() };
      if (typeof v === 'undefined') return null;
      return v;
    }
    if (seen.has(v)) return '[Circular]';
    seen.add(v);
    if (v instanceof Date) return { __type: 'Date', value: v.toISOString() };
    if (v instanceof Map) return { __type: 'Map', entries: Array.from(v.entries()).map(([k,x]) => [clone(k,seen), clone(x,seen)]) };
    if (v instanceof Set) return { __type: 'Set', values: Array.from(v).map(x => clone(x,seen)) };
    const o = {}; for (const k of Object.keys(v)) { try { o[k] = clone(v[k], seen); } catch(e) { o[k] = '[Unreadable]'; } }
    return o;
  };
  try { for (let i=0;i<localStorage.length;i++){ const k=localStorage.key(i); out.localStorage[k]=localStorage.getItem(k);} } catch(e){ out.errors.push('ls: '+e.message); }
  try { for (let i=0;i<sessionStorage.length;i++){ const k=sessionStorage.key(i); out.sessionStorage[k]=sessionStorage.getItem(k);} } catch(e){ out.errors.push('ss: '+e.message); }
  try { out.cookie = document.cookie; } catch(e){}
  try {
    if (self.indexedDB && indexedDB.databases) {
      const dbs = await indexedDB.databases();
      for (const d of dbs) {
        if (!d.name) continue;
        const entry = { name: d.name, version: d.version, stores: [] };
        try {
          const db = await new Promise((res, rej) => { const r = indexedDB.open(d.name); r.onsuccess=()=>res(r.result); r.onerror=()=>rej(r.error); r.onblocked=()=>rej(new Error('blocked')); });
          for (const name of Array.from(db.objectStoreNames)) {
            const store = { name, records: [] };
            try {
              const tx = db.transaction(name,'readonly'); const os = tx.objectStore(name);
              store.keyPath = os.keyPath; store.autoIncrement = os.autoIncrement;
              const data = await new Promise((res, rej) => { const r = os.getAll(); r.onsuccess=()=>res(r.result); r.onerror=()=>rej(r.error); });
              store.count = data.length; store.records = data.slice(0,200).map(x => clone(x));
            } catch(e) { store.error = String(e && e.message); }
            entry.stores.push(store);
          }
          db.close();
        } catch(e) { entry.error = String(e && e.message); }
        out.indexedDB.push(entry);
      }
    }
  } catch(e) { out.errors.push('idb: '+e.message); }
  try {
    out.env = {
      userAgent: navigator.userAgent, platform: navigator.platform, languages: navigator.languages,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, timezoneOffset: new Date().getTimezoneOffset(),
      screen: { width: screen.width, height: screen.height, availWidth: screen.availWidth, availHeight: screen.availHeight, colorDepth: screen.colorDepth, devicePixelRatio: devicePixelRatio },
      hardwareConcurrency: navigator.hardwareConcurrency, deviceMemory: navigator.deviceMemory,
      maxTouchPoints: navigator.maxTouchPoints, webdriver: navigator.webdriver,
      uaData: navigator.userAgentData ? { brands: navigator.userAgentData.brands, mobile: navigator.userAgentData.mobile, platform: navigator.userAgentData.platform } : null
    };
  } catch(e) {}
  return out;
})()`;

/* ------------------------------------------------------------- 主流程 */
const wsUrl = await resolveWsUrl(TARGET);
const cdp = await CDP.connect(wsUrl);
const version = await cdp.send('Browser.getVersion');
const { targetInfos } = await cdp.send('Target.getTargets');
let targets = targetInfos.filter((t) => t.type === 'page' && /^https?:/i.test(t.url || ''));
if (MATCH) targets = targets.filter((t) => t.url.includes(MATCH));
console.error(`[export] 目标标签页 ${targets.length} 个`);

const pages = [];
for (const t of targets) {
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: t.targetId, flatten: true });
  const page = { url: t.url, title: t.title, origin: null, localStorage: {}, sessionStorage: {}, cookie: '', indexedDB: [], env: null };
  try {
    const r = await cdp.send('Runtime.evaluate', { expression: COLLECT_SRC, returnByValue: true, awaitPromise: true }, sessionId);
    const o = r.result?.value;
    if (o) Object.assign(page, o);
  } catch (e) { page.error = e.message; }
  try {
    const origin = new URL(t.url).origin;
    const l = await cdp.send('DOMStorage.getDOMStorageItems', { storageId: { securityOrigin: origin, isLocalStorage: true } }, sessionId);
    page.localStorage = { ...Object.fromEntries(l.entries || []), ...page.localStorage };
    const s = await cdp.send('DOMStorage.getDOMStorageItems', { storageId: { securityOrigin: origin, isLocalStorage: false } }, sessionId);
    page.sessionStorage = { ...Object.fromEntries(s.entries || []), ...page.sessionStorage };
  } catch {}
  pages.push(page);
}

/* cookies（含 HttpOnly） */
let cookies = [];
try {
  let ctxIds = [];
  try { ctxIds = (await cdp.send('Target.getBrowserContexts')).browserContextIds || []; } catch {}
  for (const id of [null, ...ctxIds]) {
    try {
      const r = await cdp.send('Storage.getCookies', id ? { browserContextId: id } : {});
      for (const c of r.cookies || []) if (!cookies.some((x) => x.name === c.name && x.domain === c.domain && x.path === c.path)) cookies.push(c);
    } catch {}
  }
} catch {}
cdp.close();

/* ------------------------------------------------------------- 组装输出 */
const normalizeSameSite = (s) => {
  if (!s) return 'Lax';
  const v = String(s).toLowerCase();
  if (v.includes('strict')) return 'Strict';
  if (v.includes('none')) return 'None';
  return 'Lax';
};

const stateCookies = cookies.map((c) => ({
  name: c.name, value: c.value, domain: c.domain, path: c.path || '/',
  expires: c.session ? -1 : c.expires ?? -1,
  httpOnly: !!c.httpOnly, secure: !!c.secure, sameSite: normalizeSameSite(c.sameSite),
}));

const originMap = new Map();
for (const p of pages) {
  if (!p.origin) continue;
  if (!Object.keys(p.localStorage || {}).length) continue;
  originMap.set(p.origin, { ...(originMap.get(p.origin) || {}), ...p.localStorage });
}
const state = {
  cookies: stateCookies,
  origins: [...originMap].map(([origin, ls]) => ({ origin, localStorage: Object.entries(ls).map(([name, value]) => ({ name, value: String(value) })) })),
};

const tokenIndex = [];
for (const p of pages) {
  const hits = [
    ...findTokens(p.localStorage || {}, 'localStorage'),
    ...findTokens(p.sessionStorage || {}, 'sessionStorage'),
    ...findTokens(p.indexedDB || {}, 'indexedDB'),
    ...findTokens(p.cookie || '', 'cookie'),
  ];
  if (hits.length) tokenIndex.push({ url: p.url, title: p.title, hits });
}

let outText;
if (FORMAT === 'cookiestxt') {
  const lines = ['# Netscape HTTP Cookie File', '# 由 SessionHarvest 导出 ' + new Date().toISOString(), ''];
  for (const c of cookies) {
    const d = String(c.domain || '').replace(/^\./, '');
    lines.push([d, 'FALSE', c.path || '/', c.secure ? 'TRUE' : 'FALSE', c.session ? 0 : Math.floor(c.expires || 0), c.name, c.value].join('\t'));
  }
  outText = lines.join('\n') + '\n';
} else if (FORMAT === 'bundle') {
  outText = JSON.stringify({
    format: 'sessionharvest', version: 2, exportedAt: new Date().toISOString(),
    browser: { product: version.product, userAgent: version.userAgent },
    domains: [...new Set(cookies.map((c) => c.domain))],
    pages, cookies, tokenIndex,
  }, null, 2);
} else {
  outText = JSON.stringify(state, null, 2);
}

if (OUT) { writeFileSync(OUT, outText); console.error(`[export] 已写入 ${OUT}`); }
else console.log(outText);

console.error(`[export] cookie=${cookies.length} origin=${state.origins.length} 疑似token=${tokenIndex.reduce((a, g) => a + g.hits.length, 0)}`);
