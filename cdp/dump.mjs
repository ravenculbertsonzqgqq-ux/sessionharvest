#!/usr/bin/env node
/**
 * CDP「全浏览器 F12」采集器
 * ---------------------------------------------------------------------------
 * 直接连云浏览器(比特/AdsPower/紫鸟/GoLogin...)暴露的 remote-debugging-port，
 * 一次性拿到【所有标签页】的：
 *   - localStorage / sessionStorage      (access_token / refresh_token 常在这)
 *   - document.cookie + 全部 Cookie(含 HttpOnly)
 *   - 控制台输出 (等价 F12 Console)
 *   - 网络请求/响应/响应体 (等价 F12 Network)
 *   - 自动扫描出疑似 token / JWT 的字段
 *
 * 用法:
 *   node --experimental-websocket cdp/dump.mjs 58229
 *   node --experimental-websocket cdp/dump.mjs 58229 --capture 15 --reload
 *   node --experimental-websocket cdp/dump.mjs ws://127.0.0.1:58229/devtools/browser/xxx
 *
 *   --capture 秒   抓取网络流量的窗口时长（默认 0 = 不抓包）
 *   --reload       先刷新每个标签页，这样能抓到「首屏」请求（像 F12 那样从零开始看）
 *   --out 文件      把完整 JSON 写到文件
 *
 * 注意: Node 20 没有全局 WebSocket，需要 --experimental-websocket；
 *       Node 22+ 直接 `node cdp/dump.mjs` 即可。
 */

const args = process.argv.slice(2);
const positional = args.filter((a) => !a.startsWith('--'));
const flag = (n, d) => {
  const i = args.indexOf('--' + n);
  return i > -1 ? args[i + 1] : d;
};
const CAPTURE_SECONDS = Number(flag('capture', 0));
const RELOAD = args.includes('--reload');
const OUT = flag('out', null);
const TARGET = positional[0];
if (!TARGET) {
  console.error('用法: node --experimental-websocket cdp/dump.mjs <debugPort|wsUrl> [--capture 秒] [--reload] [--out 文件]');
  process.exit(1);
}

/* ---------------------------------------------------------------- CDP 客户端 */
class CDP {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    this.handlers = new Map();
    ws.addEventListener('message', (ev) => this._onMessage(String(ev.data)));
  }

  static async connect(url) {
    if (typeof WebSocket === 'undefined') {
      throw new Error('此 Node 版本没有全局 WebSocket。请用 node --experimental-websocket 运行，或升级到 Node 22+。');
    }
    const ws = new WebSocket(url);
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true });
      ws.addEventListener('error', () => rej(new Error('WebSocket 连接失败: ' + url)), { once: true });
    });
    return new CDP(ws);
  }

  _onMessage(raw) {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (msg.id != null && this.pending.has(msg.id)) {
      const { resolve, reject } = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      if (msg.error) reject(new Error(`${msg.error.message} (${msg.method || ''})`));
      else resolve(msg.result);
      return;
    }
    if (msg.method) {
      const set = this.handlers.get(msg.method);
      if (set) for (const fn of set) fn(msg.params, msg.sessionId);
    }
  }

  send(method, params = {}, sessionId) {
    const id = ++this.seq;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify(payload));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP 超时: ${method}`));
        }
      }, 20000);
    });
  }

  on(method, fn) {
    if (!this.handlers.has(method)) this.handlers.set(method, new Set());
    this.handlers.get(method).add(fn);
  }

  once(method, fn) {
    const wrapper = (p, sid) => {
      const set = this.handlers.get(method);
      if (set) set.delete(wrapper);
      fn(p, sid);
    };
    this.on(method, wrapper);
  }

  close() { try { this.ws.close(); } catch {} }
}

/* ------------------------------------------------------------- 工具函数 */
async function resolveWsUrl(target) {
  if (/^wss?:\/\//.test(target)) return target;
  const port = target.replace(/^.*:(\d+).*$/, '$1');
  const res = await fetch(`http://127.0.0.1:${port}/json/version`);
  const j = await res.json();
  if (!j.webSocketDebuggerUrl) throw new Error('该端口不是 CDP 端点: ' + JSON.stringify(j).slice(0, 200));
  return j.webSocketDebuggerUrl;
}

// 从任意对象里递归挑出「疑似 token」的值
const TOKEN_KEY = /(^|[_\-.])(access|refresh|id|user|bearer|session|csrf|xsrf|oauth|auth)?_?token|jwt|authorization|credential|secret|sessionid|sid$|authtoken|api[-_]?key|access[-_]?key|sign(ature)?|passwd|password/i;
const JWT_RE = /^[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}$/;
const LONG_B64 = /^[A-Za-z0-9+/=_-]{40,}$/;
const COOKIE_KEY = /token|jwt|auth|session|sid$|refresh|csrf|xsrf|secret|credential|^_/i;

function findTokens(obj, basePath = '', out = [], depth = 0) {
  if (depth > 8 || obj == null) return out;
  if (typeof obj === 'string') {
    // 尝试把 JSON 字符串再解析一层（网络响应体常见）
    const t = obj.trim();
    if ((t.startsWith('{') || t.startsWith('[')) && t.length > 2) {
      try {
        return findTokens(JSON.parse(t), basePath, out, depth + 1);
      } catch { /* 不是 JSON，继续按字符串处理 */ }
    }
    const lastKey = basePath.split('.').pop() || '';
    if (TOKEN_KEY.test(lastKey) || JWT_RE.test(obj) || (LONG_B64.test(obj) && /token|jwt|auth|session/i.test(basePath))) {
      if (obj.length > 4) out.push({ path: basePath, value: obj });
    }
    return out;
  }
  if (typeof obj !== 'object') return out;
  for (const [k, v] of Object.entries(obj)) {
    const p = basePath ? `${basePath}.${k}` : k;
    if (typeof v === 'string') {
      if (TOKEN_KEY.test(k) || JWT_RE.test(v) || (LONG_B64.test(v) && /token|jwt|auth/i.test(p))) {
        if (v.length > 4) out.push({ path: p, value: v });
      }
      // 若是 JSON 字符串（网络响应体），解析后继续往里找
      const t = v.trim();
      if ((t.startsWith('{') || t.startsWith('[')) && t.length > 2) {
        try { findTokens(JSON.parse(t), p, out, depth + 1); } catch { /* 不是 JSON */ }
      }
    } else {
      findTokens(v, p, out, depth + 1);
    }
  }
  return out;
}

const trunc = (v, n = 300) => (typeof v === 'string' && v.length > n ? v.slice(0, n) + `…(${v.length}B)` : v);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------------------------------------------- 主流程 */
const wsUrl = await resolveWsUrl(TARGET);
console.error(`[cdp] 连接 ${wsUrl}`);
const cdp = await CDP.connect(wsUrl);

const version = await cdp.send('Browser.getVersion');
const { targetInfos } = await cdp.send('Target.getTargets');
const pageTargets = targetInfos.filter((t) => t.type === 'page' && t.url && !t.url.startsWith('devtools://'));
console.error(`[cdp] 发现 ${pageTargets.length} 个标签页`);

const pages = [];
for (const t of pageTargets) {
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: t.targetId, flatten: true });
  const page = {
    _sid: sessionId,
    targetId: t.targetId,
    title: t.title,
    url: t.url,
    localStorage: {},
    sessionStorage: {},
    documentCookie: '',
    console: [],
    network: { requests: [], bodies: {} },
    errors: [],
  };
  const fail = (e) => page.errors.push(String(e && e.message ? e.message : e));

  /* ---- 控制台 (F12 Console)：先 enable，Chrome 会把缓冲的历史消息回放出来 ---- */
  cdp.on('Runtime.consoleAPICalled', (p, sid) => {
    if (sid !== sessionId) return;
    page.console.push({
      level: p.type,
      text: (p.args || [])
        .map((a) => (a.value !== undefined ? a.value : a.description || a.unserializableValue || ''))
        .join(' ')
        .slice(0, 2000),
    });
  });
  cdp.on('Runtime.exceptionThrown', (p, sid) => {
    if (sid !== sessionId) return;
    page.console.push({
      level: 'exception',
      text: (p.exceptionDetails?.text || '') + ' ' + (p.exceptionDetails?.exception?.description || ''),
    });
  });
  try { await cdp.send('Runtime.enable', {}, sessionId); } catch (e) { fail(e); }

  /* ---- 网络 (F12 Network) ---- */
  cdp.on('Network.requestWillBeSent', (p, sid) => {
    if (sid !== sessionId) return;
    page.network.requests.push({
      requestId: p.requestId,
      method: p.request.method,
      url: p.request.url,
      requestHeaders: p.request.headers || {},
      postData: p.request.postData ? trunc(p.request.postData, 2000) : undefined,
      ts: p.timestamp,
    });
  });
  cdp.on('Network.responseReceived', (p, sid) => {
    if (sid !== sessionId) return;
    const r = page.network.requests.find((x) => x.requestId === p.requestId);
    if (r) {
      r.status = p.response.status;
      r.mimeType = p.response.mimeType;
      r.responseHeaders = p.response.headers || {};
    }
  });
  if (CAPTURE_SECONDS > 0) {
    try {
      await cdp.send('Network.enable', { maxPostDataSize: 65536 }, sessionId);
    } catch (e) { fail(e); }
  }

  /* ---- 刷新页面，让首屏请求也进得来 ---- */
  if (RELOAD) {
    try {
      await cdp.send('Page.enable', {}, sessionId);
      const loaded = new Promise((res) => cdp.once('Page.loadEventFired', (_p, sid) => sid === sessionId && res()));
      await cdp.send('Page.reload', { ignoreCache: false }, sessionId);
      await Promise.race([loaded, sleep(15000)]);
      await sleep(800); // 等首屏 JS 跑完把 token 写进 storage
    } catch (e) { fail(e); }
  }

  /* ---- 存储 / cookie (页面上下文) ---- */
  try {
    const r = await cdp.send(
      'Runtime.evaluate',
      {
        expression: `(() => {
          const ls = {}, ss = {};
          try { for (let i=0;i<localStorage.length;i++){const k=localStorage.key(i); ls[k]=localStorage.getItem(k);} } catch(e){}
          try { for (let i=0;i<sessionStorage.length;i++){const k=sessionStorage.key(i); ss[k]=sessionStorage.getItem(k);} } catch(e){}
          let ck=''; try { ck = document.cookie; } catch(e){}
          return JSON.stringify({ls, ss, ck});
        })()`,
        returnByValue: true,
      },
      sessionId
    );
    const o = JSON.parse(r.result.value);
    page.localStorage = o.ls;
    page.sessionStorage = o.ss;
    page.documentCookie = o.ck;
  } catch (e) { fail(e); }

  /* ---- DOMStorage (CDP 原生) ---- */
  try {
    const origin = new URL(t.url).origin;
    const l = await cdp.send('DOMStorage.getDOMStorageItems', { storageId: { securityOrigin: origin, isLocalStorage: true } }, sessionId);
    page.localStorage = { ...Object.fromEntries(l.entries || []), ...page.localStorage };
    const s = await cdp.send('DOMStorage.getDOMStorageItems', { storageId: { securityOrigin: origin, isLocalStorage: false } }, sessionId);
    page.sessionStorage = { ...Object.fromEntries(s.entries || []), ...page.sessionStorage };
  } catch { /* chrome:// 等页面无 origin，忽略 */ }

  pages.push(page);
}

/* 等一段时间收集网络流量 */
if (CAPTURE_SECONDS > 0) {
  console.error(`[cdp] 抓取网络流量 ${CAPTURE_SECONDS}s ...`);
  await sleep(CAPTURE_SECONDS * 1000);
  for (const page of pages) {
    for (const req of page.network.requests) {
      if (!req.status || req.status >= 400) continue;
      const ct = String(req.mimeType || req.responseHeaders?.['content-type'] || req.responseHeaders?.['Content-Type'] || '');
      if (!/json|text\/plain/i.test(ct)) continue;
      try {
        const body = await cdp.send('Network.getResponseBody', { requestId: req.requestId }, page._sid);
        if (body && body.body) page.network.bodies[req.url] = trunc(body.body, 20000);
      } catch { /* body 已释放 */ }
    }
  }
} else {
  console.error('[cdp] 未开启 --capture，跳过网络抓包 (只取存储/cookie)');
}

/* ---- 浏览器级 Cookie (含 HttpOnly，网页脚本读不到的那部分) ---- */
let cookies = [];
const cookieErrors = [];
async function grabCookies() {
  // 1) 所有 browser context（Playwright / 某些云浏览器会开独立 context）
  let ctxIds = [];
  try {
    const r = await cdp.send('Target.getBrowserContexts');
    ctxIds = r.browserContextIds || [];
  } catch { /* 浏览器级不可用时忽略 */ }
  const tries = [null, ...ctxIds];
  for (const id of tries) {
    try {
      const r = await cdp.send('Storage.getCookies', id ? { browserContextId: id } : {});
      for (const c of r.cookies || []) {
        if (!cookies.some((x) => x.name === c.name && x.domain === c.domain && x.path === c.path)) cookies.push(c);
      }
    } catch (e) { cookieErrors.push(`Storage.getCookies(${id || 'default'}): ${e.message}`); }
  }
  // 2) 兜底：按页面 URL 取 cookie（能拿到该页所在 context 的）
  if (!cookies.length) {
    for (const page of pages) {
      try {
        const r = await cdp.send('Network.getCookies', { urls: [page.url] }, page._sid);
        for (const c of r.cookies || []) {
          if (!cookies.some((x) => x.name === c.name && x.domain === c.domain && x.path === c.path)) cookies.push(c);
        }
      } catch (e) { cookieErrors.push(`Network.getCookies: ${e.message}`); }
    }
  }
}
await grabCookies();
if (cookieErrors.length) console.error('[cdp] Cookie 读取提示:', cookieErrors.join(' | '));

cdp.close();

/* ------------------------------------------------------------------ 输出 */
const tokenIndex = [];
for (const p of pages) {
  const hits = [
    ...findTokens(p.localStorage, 'localStorage'),
    ...findTokens(p.sessionStorage, 'sessionStorage'),
    ...findTokens(p.network.bodies, 'network'),
    ...findTokens(p.documentCookie ? { cookie: p.documentCookie } : {}, 'cookie'),
  ];
  if (hits.length) tokenIndex.push({ url: p.url, title: p.title, hits });
}
for (const c of cookies) {
  if (COOKIE_KEY.test(c.name) || JWT_RE.test(c.value) || (TOKEN_KEY.test(c.name) && c.value.length > 8)) {
    const item = { path: `cookie:${c.domain} ${c.name}${c.httpOnly ? ' (HttpOnly)' : ''}`, value: c.value };
    const g = tokenIndex.find((x) => x.url === `cookie:${c.domain}`);
    if (g) g.hits.push(item);
    else tokenIndex.push({ url: `cookie:${c.domain}`, title: 'Cookie', hits: [item] });
  }
}

const result = {
  capturedAt: new Date().toISOString(),
  browser: { product: version.product, userAgent: version.userAgent, jsVersion: version.jsVersion },
  endpoints: { cdp: wsUrl },
  tokenIndex,
  pages,
  cookies: cookies.map((c) => ({
    name: c.name, value: c.value, domain: c.domain, path: c.path,
    httpOnly: c.httpOnly, secure: c.secure, sameSite: c.sameSite,
    expires: c.expires, session: c.session, sourceScheme: c.sourceScheme,
  })),
};

const json = JSON.stringify(result, null, 2);
if (OUT) {
  const fs = await import('node:fs');
  fs.writeFileSync(OUT, json);
  console.error(`[cdp] 已写入 ${OUT}`);
}

/* 终端摘要 */
console.log('\n================ 疑似 Token / 授权凭据 ================');
if (!tokenIndex.length) console.log('(未匹配到 token 关键字或 JWT；试试加 --capture 抓网络响应体)');
for (const g of tokenIndex) {
  console.log(`\n▶ ${g.title || '(无标题)'}  ${g.url}`);
  for (const h of g.hits.slice(0, 40)) console.log(`   ${h.path} = ${trunc(h.value, 160)}`);
}
console.log('\n================ 标签页概览 ================');
for (const p of pages) {
  console.log(`- ${p.url}\n    ls=${Object.keys(p.localStorage).length} ss=${Object.keys(p.sessionStorage).length} req=${p.network.requests.length} console=${p.console.length}${p.errors.length ? ' err=' + p.errors.join(';') : ''}`);
}
console.log(`\nCookie 总数: ${cookies.length}  (HttpOnly: ${cookies.filter((c) => c.httpOnly).length})`);
console.log(OUT ? `\n完整 JSON: ${OUT}` : '\n完整 JSON 已打印到 stdout (加 --out file.json 可落盘)');
