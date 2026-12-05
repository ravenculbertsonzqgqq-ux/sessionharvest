/* ===========================================================================
 * exporter.js —— 导出格式转换 / ZIP 打包 / 加密 / cURL 生成
 * 纯函数模块，无外部依赖，被 background.js 以 ES Module 方式 import。
 * =========================================================================== */

/* ---------------------------------------------------------- token 关键字 */
export const TOKEN_KEY =
  /(^|[_\-.])(access|refresh|id|user|bearer|session|csrf|xsrf|oauth|auth)?_?token|jwt|authorization|credential|secret|sessionid|authtoken|api[-_]?key|access[-_]?key|sign(ature)?|passwd|password/i;
export const JWT_RE = /^[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}$/;
export const COOKIE_KEY = /token|jwt|auth|session|sid$|refresh|csrf|xsrf|secret|credential|^_/i;

export function findTokens(obj, base = '', out = [], depth = 0) {
  if (depth > 8 || obj == null) return out;
  if (typeof obj === 'string') {
    const t = obj.trim();
    if ((t.startsWith('{') || t.startsWith('[')) && t.length > 2) {
      try { return findTokens(JSON.parse(t), base, out, depth + 1); } catch { /* 非 JSON */ }
    }
    const lastKey = base.split('.').pop() || '';
    if (TOKEN_KEY.test(lastKey) || JWT_RE.test(obj)) {
      if (obj.length > 4) out.push({ path: base, value: obj });
    }
    return out;
  }
  if (typeof obj !== 'object') return out;
  for (const [k, v] of Object.entries(obj)) {
    const p = base ? `${base}.${k}` : k;
    if (typeof v === 'string') {
      if (TOKEN_KEY.test(k) || JWT_RE.test(v)) out.push({ path: p, value: v });
      const t = v.trim();
      if ((t.startsWith('{') || t.startsWith('[')) && t.length > 2) {
        try { findTokens(JSON.parse(t), p, out, depth + 1); } catch { /* 非 JSON */ }
      }
    } else {
      findTokens(v, p, out, depth + 1);
    }
  }
  return out;
}

/* ------------------------------------------------------- Playwright 状态 */
/** 生成 Playwright/Puppeteer 可直接加载的 storageState */
export function toPlaywrightState(bundle) {
  const cookies = [];
  const seen = new Set();
  for (const c of bundle.cookies || []) {
    const key = `${c.name}|${c.domain}|${c.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    cookies.push({
      name: c.name,
      value: c.value,
      domain: c.domain,
      path: c.path || '/',
      expires: c.session ? -1 : c.expirationDate ?? -1,
      httpOnly: !!c.httpOnly,
      secure: !!c.secure,
      sameSite: normalizeSameSite(c.sameSite),
    });
  }
  const origins = [];
  const byOrigin = new Map();
  for (const p of bundle.pages || []) {
    const origin = p.origin || safeOrigin(p.url);
    if (!origin) continue;
    const ls = p.localStorage || {};
    if (!Object.keys(ls).length) continue;
    if (!byOrigin.has(origin)) byOrigin.set(origin, {});
    Object.assign(byOrigin.get(origin), ls);
  }
  for (const [origin, ls] of byOrigin) {
    origins.push({
      origin,
      localStorage: Object.entries(ls).map(([name, value]) => ({ name, value: String(value) })),
    });
  }
  return { cookies, origins };
}

function safeOrigin(url) {
  try { return new URL(url).origin; } catch { return null; }
}

function normalizeSameSite(s) {
  if (!s) return 'Lax';
  const v = String(s).toLowerCase();
  if (v.includes('strict')) return 'Strict';
  if (v.includes('none')) return 'None';
  return 'Lax';
}

/* -------------------------------------------------------- Netscape 格式 */
export function toNetscape(cookies) {
  const lines = [
    '# Netscape HTTP Cookie File',
    '# 由 SessionHarvest 导出 · ' + new Date().toISOString(),
    '# 注意：该文件等同于明文凭据，请妥善保管',
    '',
  ];
  for (const c of cookies || []) {
    const domain = (c.domain || '').replace(/^\./, '');
    const flag = String(domain).startsWith('xn--') || c.secure ? 'TRUE' : 'FALSE';
    const path = c.path || '/';
    const secure = c.secure ? 'TRUE' : 'FALSE';
    const expires = c.session ? 0 : Math.floor(c.expirationDate || 0);
    const name = c.name || '';
    const value = c.value || '';
    lines.push([domain, flag, path, secure, expires, name, value].join('\t'));
  }
  return lines.join('\n') + '\n';
}

/* --------------------------------------------- browser_cookie3 风格 JSON */
export function toCookieJson(cookies) {
  return (cookies || []).map((c) => ({
    domain: c.domain,
    expiry: c.session ? undefined : c.expirationDate,
    hostOnly: !String(c.domain).startsWith('.'),
    httpOnly: !!c.httpOnly,
    name: c.name,
    path: c.path || '/',
    sameSite: c.sameSite,
    secure: !!c.secure,
    session: !!c.session,
    storeId: c.storeId,
    value: c.value,
    ...(c.partitionKey ? { partitionKey: c.partitionKey } : {}),
  }));
}

/* ------------------------------------------------------- cURL 命令生成 */
/** 按 DevTools 的转义规则生成可重放的 curl 命令 */
export function toCurl(req) {
  const q = (s) => "'" + String(s == null ? '' : s).replace(/'/g, "'\\''") + "'";
  const parts = ['curl'];
  const method = (req.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') parts.push('-X', method);
  parts.push(q(req.url));
  const headers = req.headers || {};
  const skip = new Set(['host', 'content-length', 'connection', 'accept-encoding', 'transfer-encoding']);
  for (const [k, v] of Object.entries(headers)) {
    if (skip.has(k.toLowerCase())) continue;
    if (v == null) continue;
    parts.push('-H', q(`${k}: ${v}`));
  }
  if (req.postData) {
    parts.push('--data-raw', q(req.postData));
  }
  parts.push('--compressed');
  return parts.join(' ');
}

/* ------------------------------------------------------------- ZIP 打包 */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(d = new Date()) {
  const y = Math.max(1980, d.getFullYear());
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: ((y - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

/** 无压缩(store) ZIP，纯前端实现，无第三方依赖 */
export function makeZip(files) {
  const enc = new TextEncoder();
  const { time, date } = dosDateTime();
  const parts = [];
  const central = [];
  let offset = 0;

  for (const f of files) {
    const nameBytes = enc.encode(f.name);
    const data = typeof f.data === 'string' ? enc.encode(f.data) : f.data;
    const crc = crc32(data);

    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // UTF-8 文件名
    lv.setUint16(8, 0, true); // store
    lv.setUint16(10, time, true);
    lv.setUint16(12, date, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);
    parts.push(local, data);

    const cen = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cen.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, time, true);
    cv.setUint16(14, date, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    cen.set(nameBytes, 46);
    central.push(cen);

    offset += local.length + data.length;
  }

  const centralSize = central.reduce((a, b) => a + b.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  return new Blob([...parts, ...central, eocd], { type: 'application/zip' });
}

/* --------------------------------------------------------------- 脱敏 */
export function maskTokens(obj, depth = 0) {
  if (depth > 8 || obj == null) return obj;
  if (typeof obj === 'string') {
    if (obj.length > 8 && (JWT_RE.test(obj) || /^[A-Za-z0-9+/=_-]{40,}$/.test(obj))) {
      return obj.slice(0, 6) + '***' + obj.slice(-4);
    }
    return obj;
  }
  if (Array.isArray(obj)) return obj.map((x) => maskTokens(x, depth + 1));
  if (typeof obj !== 'object') return obj;
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = TOKEN_KEY.test(k) && typeof v === 'string' && v.length > 8
      ? v.slice(0, 6) + '***' + v.slice(-4)
      : maskTokens(v, depth + 1);
  }
  return out;
}

/* --------------------------------------------------------------- 加密 */
/** AES-256-GCM + PBKDF2-SHA256(600k)，口令可选 */
export async function encryptBundle(obj, passphrase) {
  if (!passphrase) return { format: 'sessionharvest', version: 2, encrypted: false, data: obj };
  const enc = new TextEncoder();
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const baseKey = await crypto.subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 600000, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt']
  );
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj)));
  const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
  return {
    format: 'sessionharvest',
    version: 2,
    encrypted: true,
    kdf: 'PBKDF2-SHA256/600000',
    cipher: 'AES-256-GCM',
    salt: b64(salt),
    iv: b64(iv),
    data: b64(cipher),
  };
}

export async function decryptBundle(pkg, passphrase) {
  if (!pkg.encrypted) return pkg.data;
  const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const baseKey = await crypto.subtle.importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: unb64(pkg.salt), iterations: 600000, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt']
  );
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(pkg.iv) }, key, unb64(pkg.data));
  return JSON.parse(new TextDecoder().decode(plain));
}

/* --------------------------------------------------------------- 杂项 */
export function bundleTokenIndex(bundle) {
  const idx = [];
  for (const p of bundle.pages || []) {
    const hits = [
      ...findTokens(p.localStorage || {}, 'localStorage'),
      ...findTokens(p.sessionStorage || {}, 'sessionStorage'),
      ...findTokens(p.indexedDB || {}, 'indexedDB'),
      ...findTokens(p.cookie || '', 'cookie'),
    ];
    for (const h of p.authHeaders || []) hits.push({ path: `header:${h.header}`, value: h.value });
    if (hits.length) idx.push({ url: p.url, title: p.title, hits });
  }
  for (const c of bundle.cookies || []) {
    if (COOKIE_KEY.test(c.name) || JWT_RE.test(c.value)) {
      const item = { path: `cookie:${c.domain} ${c.name}${c.httpOnly ? ' (HttpOnly)' : ''}`, value: c.value };
      const g = idx.find((x) => x.url === `cookie:${c.domain}`);
      if (g) g.hits.push(item);
      else idx.push({ url: `cookie:${c.domain}`, title: 'Cookie', hits: [item] });
    }
  }
  return idx;
}
