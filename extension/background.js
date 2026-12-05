/* ===========================================================================
 * background.js —— SessionHarvest 后台 Service Worker
 * 职责：扫描标签页 → 采集登录凭据 → 抓包(Authorization/完整请求) → 恢复登录态
 *
 * ⚠️ 结构注意：消息监听器必须【最先】注册。
 *    "debugger" 是可选权限，未授权时 chrome.debugger 为 undefined，
 *    若在监听器注册前访问它会抛错并中断整个模块，导致插件无响应。
 * =========================================================================== */
import { toCurl, bundleTokenIndex } from './exporter.js';

const DEBUGGER_VERSION = '1.3';
const CAPTURE_MAX = 500;

/* 悬浮球采集结果缓存：tabId -> { at, url, payload }（仅内存，不落盘） */
const floatResults = new Map();

/* ======================================================================
 * 0) 消息路由 —— 必须放在最前面
 * ==================================================================== */
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      switch (msg?.type) {
        case 'PING':
          sendResponse({ ok: true, pong: true, hasDebugger: typeof chrome.debugger !== 'undefined' });
          break;
        case 'SCAN': {
          const bundle = await doScan(msg.scope || 'current');
          sendResponse({ ok: true, bundle });
          break;
        }
        /* 悬浮球：取当前页 Cookie（含 HttpOnly / partitioned） */
        case 'GET_TAB_COOKIES': {
          const url = msg.payload && msg.payload.url;
          let cookies = [];
          try { cookies = url ? await chrome.cookies.getAll({ url }) : []; } catch { cookies = []; }
          sendResponse({ ok: true, cookies });
          break;
        }
        /* 悬浮球：把本页凭据数量同步到工具栏徽标 */
        case 'SET_TAB_BADGE': {
          const n = Math.max(0, Number((msg.payload && msg.payload.count) || 0));
          const tabId = sender.tab && sender.tab.id;
          if (tabId != null) {
            try {
              await chrome.action.setBadgeText({ tabId, text: n ? String(n) : '' });
              await chrome.action.setBadgeBackgroundColor({
                tabId,
                color: n > 3 ? '#dc2626' : n > 0 ? '#f59e0b' : '#64748b',
              });
              await chrome.action.setTitle({
                tabId,
                title: n ? `SessionHarvest · 本页 ${n} 处疑似凭据` : 'SessionHarvest · 本页未发现凭据',
              });
            } catch (e) { /* 标签页可能已关闭 */ }
          }
          sendResponse({ ok: true });
          break;
        }
        /* 悬浮球：回传本页采集结果（存 chrome.storage.session，仅内存，不落盘） */
        case 'FLOAT_RESULT': {
          const tabId = sender.tab && sender.tab.id;
          const payload = (msg.payload && msg.payload.payload) || null;
          if (tabId != null && payload) {
            const rec = { at: Date.now(), url: sender.tab.url, payload };
            floatResults.set(tabId, rec);
            try { await chrome.storage.session.set({ ['sh_float_' + tabId]: rec }); } catch (e) { /* ignore */ }
          }
          sendResponse({ ok: true });
          break;
        }
        /* 悬浮球：读取某标签页最近一次采集结果（供弹窗读取） */
        case 'GET_FLOAT_RESULT': {
          const tabId = msg.payload && msg.payload.tabId;
          let result = floatResults.get(tabId) || null;
          if (!result && tabId != null) {
            try {
              const s = await chrome.storage.session.get('sh_float_' + tabId);
              result = s['sh_float_' + tabId] || null;
            } catch (e) { /* ignore */ }
          }
          sendResponse({ ok: true, result });
          break;
        }
        /* 悬浮球：手动给所有已打开的标签页补注入 */
        case 'INJECT_BALL_ALL': {
          const n = await injectBallIntoAllTabs();
          sendResponse({ ok: true, injected: n });
          break;
        }
        /* 悬浮球：给某个标签页补注入 */
        case 'INJECT_BALL': {
          const tabId = msg.payload && msg.payload.tabId;
          const ok = tabId != null ? await injectBallIntoTab(tabId) : false;
          sendResponse({ ok });
          break;
        }
        case 'CAPTURE_START': {
          if (typeof chrome.debugger === 'undefined') throw new Error('debugger 权限未授权');
          await attachDebugger(msg.tabId);
          sendResponse({ ok: true });
          break;
        }
        case 'CAPTURE_STOP': {
          if (typeof chrome.debugger === 'undefined') throw new Error('debugger 权限未授权');
          const reqs = [...dbgState.requests.values()].map((r) => ({
            ...r,
            body: dbgState.bodies.get(r.requestId),
            curl: toCurl({ method: r.method, url: r.url, headers: r.actualHeaders || r.requestHeaders, postData: r.postData }),
          }));
          await detachDebugger();
          sendResponse({ ok: true, requests: reqs });
          break;
        }
        case 'RESTORE': {
          const report = await restoreBundle(msg.bundle, msg.tabId);
          sendResponse({ ok: true, report });
          break;
        }
        case 'CLEAR_LOG': {
          reqLog.clear();
          sendResponse({ ok: true });
          break;
        }
        default:
          sendResponse({ ok: false, error: '未知指令: ' + msg?.type });
      }
    } catch (e) {
      sendResponse({ ok: false, error: String(e && e.message ? e.message : e) });
    }
  })();
  return true;
});

/* ======================================================================
 * 1) 注入页面上下文的采集函数（必须完全自包含，不能引用外部作用域）
 * ==================================================================== */
async function collectFrameData() {
  const out = {
    url: location.href,
    origin: location.origin,
    title: document.title,
    isTop: window === window.top,
    localStorage: {},
    sessionStorage: {},
    cookie: '',
    indexedDB: [],
    cacheStorage: [],
    serviceWorkers: [],
    webAuthn: false,
    env: null,
    errors: [],
  };

  const clone = (v, seen = new WeakSet()) => {
    if (v === null || typeof v !== 'object') {
      if (typeof v === 'bigint') return { __type: 'BigInt', value: v.toString() };
      if (typeof v === 'undefined') return null;
      return v;
    }
    if (seen.has(v)) return '[Circular]';
    seen.add(v);
    if (v instanceof Date) return { __type: 'Date', value: v.toISOString() };
    if (v instanceof Map) return { __type: 'Map', entries: Array.from(v.entries()).map(([k, x]) => [clone(k, seen), clone(x, seen)]) };
    if (v instanceof Set) return { __type: 'Set', values: Array.from(v).map((x) => clone(x, seen)) };
    if (v instanceof ArrayBuffer) return { __type: 'ArrayBuffer', bytes: Array.from(new Uint8Array(v)) };
    if (ArrayBuffer.isView(v)) return { __type: v.constructor.name, value: Array.from(v) };
    const o = {};
    for (const k of Object.keys(v)) {
      try { o[k] = clone(v[k], seen); } catch (e) { o[k] = '[Unreadable]'; }
    }
    return o;
  };

  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      out.localStorage[k] = localStorage.getItem(k);
    }
  } catch (e) { out.errors.push('localStorage: ' + e.message); }

  try {
    for (let i = 0; i < sessionStorage.length; i++) {
      const k = sessionStorage.key(i);
      out.sessionStorage[k] = sessionStorage.getItem(k);
    }
  } catch (e) { out.errors.push('sessionStorage: ' + e.message); }

  try { out.cookie = document.cookie; } catch (e) { /* 忽略 */ }

  /* IndexedDB —— 加超时保护，避免被其它连接的 versionchange 事务卡死 */
  try {
    if (self.indexedDB && indexedDB.databases) {
      const timeout = (p, ms, label) => Promise.race([
        p,
        new Promise((_, rej) => setTimeout(() => rej(new Error(label + ' 超时(' + ms + 'ms)')), ms)),
      ]);
      const dbs = await timeout(indexedDB.databases(), 2000, 'indexedDB.databases');
      for (const d of dbs) {
        if (!d.name) continue;
        const entry = { name: d.name, version: d.version, stores: [] };
        try {
          const db = await timeout(new Promise((res, rej) => {
            const r = indexedDB.open(d.name);
            r.onsuccess = () => res(r.result);
            r.onerror = () => rej(r.error);
            r.onblocked = () => rej(new Error('blocked'));
          }), 2500, 'indexedDB.open');
          const names = Array.from(db.objectStoreNames);
          for (const name of names) {
            const store = { name, records: [] };
            try {
              const tx = db.transaction(name, 'readonly');
              const os = tx.objectStore(name);
              store.keyPath = os.keyPath;
              store.autoIncrement = os.autoIncrement;
              const data = await timeout(new Promise((res, rej) => {
                const r = os.getAll();
                r.onsuccess = () => res(r.result);
                r.onerror = () => rej(r.error);
              }), 2500, 'getAll');
              store.count = data.length;
              store.records = data.slice(0, 200).map((x) => clone(x));
            } catch (e) { store.error = String(e && e.message); }
            entry.stores.push(store);
          }
          db.close();
        } catch (e) { entry.error = String(e && e.message); }
        out.indexedDB.push(entry);
      }
    }
  } catch (e) { out.errors.push('indexedDB: ' + e.message); }

  /* Cache Storage */
  try {
    if (self.caches) {
      const keys = await caches.keys();
      for (const k of keys) {
        const c = await caches.open(k);
        const reqs = await c.keys();
        out.cacheStorage.push({ name: k, entries: reqs.map((r) => r.url) });
      }
    }
  } catch (e) { out.errors.push('cacheStorage: ' + e.message); }

  /* Service Worker */
  try {
    if (navigator.serviceWorker) {
      const regs = await navigator.serviceWorker.getRegistrations();
      out.serviceWorkers = regs.map((r) => ({ scope: r.scope, active: r.active?.scriptURL, waiting: r.waiting?.scriptURL }));
    }
  } catch (e) { /* 忽略 */ }

  /* 通行密钥（WebAuthn）——只探测存在性，不可导出 */
  try {
    if (window.PublicKeyCredential?.isUserVerifyingPlatformAuthenticatorAvailable) {
      out.webAuthn = await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
    }
  } catch (e) { /* 忽略 */ }

  /* 环境指纹线索（迁移登录态时需保持一致） */
  try {
    out.env = {
      userAgent: navigator.userAgent,
      platform: navigator.platform,
      languages: navigator.languages,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      timezoneOffset: new Date().getTimezoneOffset(),
      screen: {
        width: screen.width, height: screen.height,
        availWidth: screen.availWidth, availHeight: screen.availHeight,
        colorDepth: screen.colorDepth, devicePixelRatio: devicePixelRatio,
      },
      hardwareConcurrency: navigator.hardwareConcurrency,
      deviceMemory: navigator.deviceMemory,
      maxTouchPoints: navigator.maxTouchPoints,
      webdriver: navigator.webdriver,
      uaData: navigator.userAgentData
        ? { brands: navigator.userAgentData.brands, mobile: navigator.userAgentData.mobile, platform: navigator.userAgentData.platform }
        : null,
      canvas: (() => {
        try {
          const c = document.createElement('canvas');
          c.width = 200; c.height = 50;
          const ctx = c.getContext('2d');
          ctx.textBaseline = 'top';
          ctx.font = '14px Arial';
          ctx.fillStyle = '#f60'; ctx.fillRect(0, 0, 100, 25);
          ctx.fillStyle = '#069'; ctx.fillText('hello', 2, 15);
          const d = ctx.getImageData(0, 0, 100, 25).data;
          let h = 0;
          for (let i = 0; i < d.length; i++) h = (h * 31 + d[i]) >>> 0;
          return h.toString(16);
        } catch { return null; }
      })(),
      webgl: (() => {
        try {
          const c = document.createElement('canvas');
          const gl = c.getContext('webgl');
          const d = gl.getExtension('WEBGL_debug_renderer_info');
          return {
            vendor: gl.getParameter(d ? d.UNMASKED_VENDOR_WEBGL : gl.VENDOR),
            renderer: gl.getParameter(d ? d.UNMASKED_RENDERER_WEBGL : gl.RENDERER),
          };
        } catch { return null; }
      })(),
    };
  } catch (e) { /* 忽略 */ }

  return out;
}

/* ======================================================================
 * 2) webRequest 抓包（始终可用，收集 Authorization 等请求头）
 * ==================================================================== */
const reqLog = new Map(); // tabId -> [request]

/* ⚠️ 这里的任何一次抛错都会让整个 Service Worker 启动失败、插件彻底无响应，
 *    所以所有「可选能力」都必须包在 try/catch 里。
 * ⚠️ ResourceType 里没有 'fetch'——fetch 请求在 webRequest 中归类为 'xmlhttprequest'，
 *    传 'fetch' 会抛 TypeError。 */
try {
  chrome.webRequest.onBeforeSendHeaders.addListener(
    (details) => {
      if (details.tabId < 0) return;
      const headers = details.requestHeaders || [];
      const pick = {};
      for (const h of headers) pick[h.name] = h.value;
      const list = reqLog.get(details.tabId) || [];
      list.push({
        method: details.method,
        url: details.url,
        type: details.type,
        timeStamp: details.timeStamp,
        requestHeaders: pick,
      });
      reqLog.set(details.tabId, list.slice(-CAPTURE_MAX));
    },
    { urls: ['<all_urls>'] },
    ['requestHeaders', 'extraHeaders']
  );
} catch (e) {
  console.error('[SessionHarvest] onBeforeSendHeaders 注册失败:', e && e.message);
}

try {
  chrome.webRequest.onBeforeRequest.addListener(
    (details) => {
      if (details.tabId < 0) return;
      const list = reqLog.get(details.tabId) || [];
      const last = list[list.length - 1];
      if (last && last.url === details.url && details.requestBody && details.requestBody.raw) {
        try {
          last.postData = new TextDecoder().decode(details.requestBody.raw).slice(0, 100000);
        } catch { /* 忽略 */ }
      }
    },
    { urls: ['<all_urls>'], types: ['xmlhttprequest'] },
    ['requestBody']
  );
} catch (e) {
  console.error('[SessionHarvest] onBeforeRequest 注册失败:', e && e.message);
}

/* ======================================================================
 * 3) chrome.debugger 抓包（可选权限授权后才可用）
 * ==================================================================== */
const dbgState = { tabId: null, requests: new Map(), bodies: new Map() };

async function attachDebugger(tabId) {
  await chrome.debugger.attach({ tabId }, DEBUGGER_VERSION);
  dbgState.tabId = tabId;
  dbgState.requests = new Map();
  dbgState.bodies = new Map();
  await chrome.debugger.sendCommand({ tabId }, 'Network.enable', { maxPostDataSize: 200000 });
}

async function detachDebugger() {
  if (dbgState.tabId == null) return;
  try { await chrome.debugger.detach({ tabId: dbgState.tabId }); } catch { /* 忽略 */ }
  dbgState.tabId = null;
}

if (typeof chrome.debugger !== 'undefined') {
  try {
    chrome.debugger.onEvent.addListener(async (source, method, params) => {
      if (dbgState.tabId == null || source.tabId !== dbgState.tabId) return;
      if (method === 'Network.requestWillBeSent') {
        dbgState.requests.set(params.requestId, {
          requestId: params.requestId,
          method: params.request.method,
          url: params.request.url,
          requestHeaders: params.request.headers || {},
          postData: params.request.postData ? String(params.request.postData).slice(0, 100000) : undefined,
          mimeType: params.type,
        });
      } else if (method === 'Network.requestWillBeSentExtraInfo') {
        const r = dbgState.requests.get(params.requestId);
        if (r) {
          r.actualHeaders = {};
          for (const h of params.requestHeaders || []) r.actualHeaders[h.name] = h.value;
        }
      } else if (method === 'Network.responseReceived') {
        const r = dbgState.requests.get(params.requestId);
        if (r) { r.status = params.response.status; r.responseHeaders = params.response.headers || {}; r.mimeType = params.response.mimeType; }
      } else if (method === 'Network.loadingFinished') {
        const r = dbgState.requests.get(params.requestId);
        if (!r) return;
        try {
          const body = await chrome.debugger.sendCommand({ tabId: source.tabId }, 'Network.getResponseBody', { requestId: params.requestId });
          if (body?.body) dbgState.bodies.set(params.requestId, String(body.body).slice(0, 200000));
        } catch { /* 响应体可能不可用 */ }
      }
    });
  } catch (e) {
    console.error('[SessionHarvest] debugger 监听注册失败:', e && e.message);
  }
}

/* ======================================================================
 * 3.5) 悬浮球：给「已经打开」的标签页补注入
 * -------------------------------------------------------------------------
 * 内容脚本只在**页面加载时**注入。用户装完扩展后，浏览器里早就开着的
 * 那些标签页不会自动有球 —— 这是「装了却看不到悬浮球」最常见的原因。
 * 这里在安装/更新/启动时主动给所有 http(s) 标签页补一次注入。
 * ==================================================================== */
const BALL_FILES = ['content/floating-ball.js', 'content/floating.js'];

async function injectBallIntoTab(tabId) {
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: BALL_FILES });
    return true;
  } catch (e) {
    /* 受限页面（chrome://、应用商店、file:// 等）注入不了，忽略 */
    return false;
  }
}

async function injectBallIntoAllTabs() {
  let ok = 0;
  try {
    const tabs = await chrome.tabs.query({});
    for (const t of tabs) {
      if (t.id == null) continue;
      if (!/^https?:\/\//i.test(t.url || '')) continue;
      if (await injectBallIntoTab(t.id)) ok++;
    }
  } catch (e) { /* ignore */ }
  return ok;
}

try {
  chrome.runtime.onInstalled.addListener(async (details) => {
    const n = await injectBallIntoAllTabs();
    console.log('[SessionHarvest] 安装/更新完成，已为', n, '个已打开的标签页补注入悬浮球');
  });
} catch (e) { /* ignore */ }

try {
  chrome.runtime.onStartup.addListener(async () => {
    await injectBallIntoAllTabs();
  });
} catch (e) { /* ignore */ }

/* ======================================================================
 * 4) 扫描
 * ==================================================================== */
async function scanOneTab(tab) {
  const page = {
    tabId: tab.id,
    title: tab.title,
    url: tab.url,
    origin: null,
    localStorage: {},
    sessionStorage: {},
    cookie: '',
    indexedDB: [],
    cacheStorage: [],
    serviceWorkers: [],
    env: null,
    frames: [],
    authHeaders: [],
    cookies: [],
    error: null,
  };
  if (!tab.id || !/^(https?|file):/i.test(tab.url || '')) {
    page.error = '非 http(s) 页面，跳过';
    return page;
  }
  try {
    const inject = (target) => Promise.race([
      chrome.scripting.executeScript({ target, func: collectFrameData }),
      new Promise((_, rej) => setTimeout(() => rej(new Error('注入超时(20s)')), 20000)),
    ]);
    let results;
    try {
      results = await inject({ tabId: tab.id, allFrames: true, matchOriginAsFallback: true });
    } catch (e) {
      /* 部分 Chrome 版本不支持 matchOriginAsFallback，退回基础目标 */
      if (!/matchOriginAsFallback/.test(String(e && e.message))) throw e;
      results = await inject({ tabId: tab.id, allFrames: true });
    }
    const frames = results.map((r) => r.result).filter(Boolean);
    const top = frames.find((f) => f.isTop) || frames[0];
    if (top) {
      page.origin = top.origin;
      page.localStorage = top.localStorage || {};
      page.sessionStorage = top.sessionStorage || {};
      page.cookie = top.cookie || '';
      page.indexedDB = top.indexedDB || [];
      page.cacheStorage = top.cacheStorage || [];
      page.serviceWorkers = top.serviceWorkers || [];
      page.env = top.env;
      page.errors = top.errors || [];
      page.frames = frames.filter((f) => !f.isTop).map((f) => ({
        url: f.url, origin: f.origin, localStorage: f.localStorage, sessionStorage: f.sessionStorage, cookie: f.cookie,
      }));
    }
  } catch (e) {
    page.error = String(e && e.message);
  }
  /* 该站点相关的 cookie（含 HttpOnly / partitioned） */
  try {
    page.cookies = await chrome.cookies.getAll({ url: tab.url });
  } catch { page.cookies = []; }
  /* Authorization 等请求头 */
  const logs = reqLog.get(tab.id) || [];
  page.authHeaders = logs
    .filter((r) => r.requestHeaders && (r.requestHeaders.Authorization || r.requestHeaders.authorization))
    .map((r) => ({ url: r.url, method: r.method, header: 'Authorization', value: r.requestHeaders.Authorization || r.requestHeaders.authorization }));
  return page;
}

async function doScan(scope) {
  let tabs = [];
  if (scope === 'current') {
    const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
    tabs = t ? [t] : [];
  } else {
    tabs = await chrome.tabs.query({});
  }
  const pages = [];
  for (const tab of tabs) pages.push(await scanOneTab(tab));
  const domains = new Set();
  for (const p of pages) {
    for (const c of p.cookies || []) domains.add(c.domain);
  }
  const bundle = {
    format: 'sessionharvest',
    version: 2,
    exportedAt: new Date().toISOString(),
    scope,
    domains: [...domains],
    pages,
    cookies: pages.flatMap((p) => p.cookies || []),
  };
  bundle.tokenIndex = bundleTokenIndex(bundle);
  return bundle;
}

/* ======================================================================
 * 5) 恢复登录态（把一份 bundle 写回另一个环境）
 * ==================================================================== */
async function restoreBundle(bundle, tabId) {
  const report = { cookiesSet: 0, cookiesFailed: [], localStorageSet: 0, sessionStorageSet: 0, errors: [] };

  for (const c of bundle.cookies || []) {
    const domain = String(c.domain || '').replace(/^\./, '');
    const url = `${c.secure ? 'https' : 'http'}://${domain}${c.path || '/'}`;
    try {
      await chrome.cookies.set({
        url,
        name: c.name,
        value: c.value,
        path: c.path || '/',
        secure: !!c.secure,
        httpOnly: !!c.httpOnly,
        sameSite: c.sameSite ? String(c.sameSite).toLowerCase() : undefined,
        expirationDate: c.session ? undefined : c.expirationDate,
        storeId: c.storeId,
      });
      report.cookiesSet++;
    } catch (e) {
      report.cookiesFailed.push(`${c.domain}${c.name}: ${e.message}`);
    }
  }

  if (tabId) {
    const byOrigin = new Map();
    for (const p of bundle.pages || []) {
      if (p.origin && p.localStorage && Object.keys(p.localStorage).length) {
        byOrigin.set(p.origin, p.localStorage);
      }
    }
    for (const [origin, ls] of byOrigin) {
      try {
        const res = await chrome.scripting.executeScript({
          target: { tabId },
          func: (payload) => {
            const { ls: data } = payload;
            let n = 0;
            for (const [k, v] of Object.entries(data)) {
              try { localStorage.setItem(k, v); n++; } catch (e) { /* 忽略 */ }
            }
            return n;
          },
          args: [{ origin, ls }],
        });
        report.localStorageSet += res[0]?.result || 0;
      } catch (e) {
        report.errors.push(`localStorage@${origin}: ${e.message}`);
      }
    }
  }
  return report;
}
