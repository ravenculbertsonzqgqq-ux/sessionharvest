/* ===========================================================================
 * formats.js —— 浏览器端格式转换与「智能整理」库
 * 被 index.html 的收集台与自定义生成器共用（普通 <script>，非 module）
 * =========================================================================== */
(function (global) {
  'use strict';

  /* --------------------------------------------------------- token 识别 */
  const TOKEN_KEY =
    /(^|[_\-.])(access|refresh|id|user|bearer|session|csrf|xsrf|oauth|auth)?_?token|jwt|authorization|credential|secret|sessionid|authtoken|api[-_]?key|access[-_]?key|sign(ature)?/i;
  const COOKIE_KEY = /token|jwt|auth|session|sid$|refresh|csrf|xsrf|secret|credential|^_|remember/i;
  const JWT_RE = /^[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}$/;

  function decodeJwt(t) {
    try {
      const p = String(t).split('.');
      if (p.length < 2) return null;
      const dec = (seg) => {
        const b64 = seg.replace(/-/g, '+').replace(/_/g, '/');
        const pad = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
        const bin = atob(pad);
        const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
        return JSON.parse(new TextDecoder().decode(bytes));
      };
      const header = dec(p[0]);
      const payload = dec(p[1]);
      return { header, payload, signatureLen: p[2] ? p[2].length : 0 };
    } catch (e) {
      return null;
    }
  }

  function classify(key, value) {
    const k = String(key || '');
    const isJwt = JWT_RE.test(String(value || ''));
    let kind = 'other';
    let reason = '';
    if (/refresh/i.test(k)) { kind = 'refresh_token'; reason = '键名含 refresh'; }
    else if (/csrf|xsrf/i.test(k)) { kind = 'csrf'; reason = '键名含 csrf/xsrf'; }
    else if (/id[_-]?token/i.test(k)) { kind = 'id_token'; reason = '键名含 id_token'; }
    else if (/access/i.test(k)) { kind = 'access_token'; reason = '键名含 access'; }
    else if (/api[_-]?key|apikey/i.test(k)) { kind = 'api_key'; reason = '键名含 api_key'; }
    else if (/session|sid$/i.test(k)) { kind = 'session'; reason = '键名含 session/sid'; }
    else if (/jwt/i.test(k)) { kind = 'jwt'; reason = '键名含 jwt'; }
    else if (/secret|password|passwd|pwd/i.test(k)) { kind = 'secret'; reason = '键名含 secret/password'; }
    else if (/auth|bearer|credential|token/i.test(k)) { kind = 'auth_token'; reason = '键名含 auth/token'; }
    else if (isJwt) { kind = 'jwt'; reason = '值是 JWT 结构'; }
    return { kind, reason, isJwt, decoded: isJwt ? decodeJwt(value) : null };
  }

  function expiryInfo(value, meta) {
    if (meta && meta.decoded && meta.decoded.payload && meta.decoded.payload.exp) {
      const ts = meta.decoded.payload.exp * 1000;
      return { ts, iso: new Date(ts).toISOString(), expired: ts < Date.now(), source: 'JWT exp' };
    }
    if (meta && meta.expires) {
      const ts = meta.expires * 1000;
      if (ts > 0) return { ts, iso: new Date(ts).toISOString(), expired: ts < Date.now(), source: 'cookie.expires' };
    }
    return null;
  }

  /** 递归找出所有疑似 token */
  function findTokens(obj, base, out, depth) {
    base = base || ''; out = out || []; depth = depth || 0;
    if (depth > 8 || obj == null) return out;
    if (typeof obj === 'string') {
      const t = obj.trim();
      if ((t.startsWith('{') || t.startsWith('[')) && t.length > 2) {
        try { return findTokens(JSON.parse(t), base, out, depth + 1); } catch (e) { /* 非 JSON */ }
      }
      const last = base.split('.').pop() || '';
      if ((TOKEN_KEY.test(last) || JWT_RE.test(obj)) && obj.length > 4) {
        out.push({ path: base, value: obj });
      }
      return out;
    }
    if (typeof obj !== 'object') return out;
    for (const k of Object.keys(obj)) {
      const p = base ? base + '.' + k : k;
      const v = obj[k];
      if (typeof v === 'string') {
        if (TOKEN_KEY.test(k) || JWT_RE.test(v)) out.push({ path: p, value: v });
        const t = v.trim();
        if ((t.startsWith('{') || t.startsWith('[')) && t.length > 2) {
          try { findTokens(JSON.parse(t), p, out, depth + 1); } catch (e) { /* 非 JSON */ }
        }
      } else {
        findTokens(v, p, out, depth + 1);
      }
    }
    return out;
  }

  /* ------------------------------------------------------- 统一数据模型 */
  /**
   * 把任意来源的原始 JSON（插件包 / 便签输出 / CDP bundle）整理成统一模型
   */
  function normalize(raw) {
    const src = typeof raw === 'string' ? JSON.parse(raw) : raw;
    const model = {
      capturedAt: src.exportedAt || src.at || src.capturedAt || new Date().toISOString(),
      source: src.format || 'unknown',
      pageUrl: '',
      pageTitle: '',
      origin: '',
      userAgent: '',
      localStorage: {},
      sessionStorage: {},
      cookies: [],
      indexedDB: [],
      env: null,
      raw: src,
    };

    /* ---- 情形 A：插件 / CDP 的 bundle（pages[] 结构） ---- */
    const pages = src.pages || [];
    if (pages.length) {
      const p = pages[0];
      model.pageUrl = p.url || '';
      model.pageTitle = p.title || '';
      model.origin = p.origin || '';
      model.localStorage = p.localStorage || {};
      model.sessionStorage = p.sessionStorage || {};
      model.indexedDB = p.indexedDB || [];
      model.env = p.env || (pages.find((x) => x.env) || {}).env || null;
      model.cookies = (src.cookies && src.cookies.length ? src.cookies : pages.flatMap((x) => x.cookies || []));
      if (src.browser && src.browser.userAgent) model.userAgent = src.browser.userAgent;
      if (p.authHeaders && p.authHeaders.length) model.authHeaders = p.authHeaders;
    }
    /* ---- 情形 B：便签输出（扁平结构） ---- */
    if (!pages.length) {
      model.pageUrl = src.url || '';
      model.pageTitle = src.title || '';
      model.origin = src.origin || '';
      model.localStorage = src.localStorage || {};
      model.sessionStorage = src.sessionStorage || {};
      model.cookies = parseCookieString(src.cookie || '');
      if (src.env) model.env = src.env;
      if (src.indexedDB) model.indexedDB = src.indexedDB;
    }
    if (!model.userAgent && model.env) model.userAgent = model.env.userAgent || '';

    /* ---- 归一化 cookie ---- */
    model.cookies = (model.cookies || []).map((c) => ({
      name: c.name,
      value: c.value,
      domain: c.domain || model.origin || '',
      path: c.path || '/',
      secure: !!c.secure,
      httpOnly: !!c.httpOnly,
      session: c.session !== undefined ? !!c.session : !c.expirationDate && !c.expires,
      expirationDate: c.expirationDate || c.expires || undefined,
      sameSite: c.sameSite,
      storeId: c.storeId,
    }));

    /* ---- 归一化 IndexedDB ---- */
    model.indexedDB = (model.indexedDB || []).map((db) => ({
      name: db.name,
      version: db.version,
      stores: (db.stores || []).map((s) => ({
        name: s.name,
        keyPath: s.keyPath,
        count: s.count,
        records: s.records || [],
      })),
    }));

    /* ---- token 清单（智能分类） ---- */
    const hits = [];
    const push = (source, path, key, value, extra) => {
      const meta = classify(key, value);
      const exp = expiryInfo(value, Object.assign({ expires: extra && extra.expires }, meta));
      hits.push({
        source, path, key, value,
        kind: meta.kind, reason: meta.reason,
        isJwt: meta.isJwt,
        jwt: meta.decoded ? { header: meta.decoded.header, payload: meta.decoded.payload } : null,
        expires: exp,
      });
    };
    for (const [k, v] of Object.entries(model.localStorage)) push('localStorage', 'localStorage.' + k, k, v);
    for (const [k, v] of Object.entries(model.sessionStorage)) push('sessionStorage', 'sessionStorage.' + k, k, v);
    for (const c of model.cookies) {
      if (COOKIE_KEY.test(c.name) || JWT_RE.test(c.value)) {
        push('cookie', 'cookie:' + c.domain + ' ' + c.name, c.name, c.value, { expires: c.expirationDate });
      }
    }
    for (const db of model.indexedDB) {
      for (const st of db.stores) {
        for (const rec of st.records) {
          for (const h of findTokens(rec, db.name + '.' + st.name, [], 0)) {
            push('indexedDB', h.path, h.path.split('.').pop(), h.value);
          }
        }
      }
    }
    for (const h of model.authHeaders || []) {
      push('header', 'header:' + h.header, h.header, h.value);
    }
    model.tokens = hits;

    /* ---- 统计 ---- */
    model.stats = {
      cookies: model.cookies.length,
      httpOnly: model.cookies.filter((c) => c.httpOnly).length,
      localStorage: Object.keys(model.localStorage).length,
      sessionStorage: Object.keys(model.sessionStorage).length,
      indexedDB: model.indexedDB.reduce((a, d) => a + d.stores.reduce((b, s) => b + (s.records || []).length, 0), 0),
      tokens: model.tokens.length,
      expired: model.tokens.filter((t) => t.expires && t.expires.expired).length,
    };
    return model;
  }

  function parseCookieString(s) {
    const out = [];
    if (!s) return out;
    for (const part of String(s).split(';')) {
      const kv = part.split('=');
      const name = (kv.shift() || '').trim();
      if (!name) continue;
      out.push({ name, value: kv.join('='), domain: '', path: '/', secure: false, httpOnly: false, session: true });
    }
    return out;
  }

  /* ------------------------------------------------------------ 导出格式 */
  function toPlaywrightState(model) {
    const cookies = model.cookies.map((c) => ({
      name: c.name, value: c.value, domain: c.domain || model.origin, path: c.path || '/',
      expires: c.session ? -1 : Math.floor(c.expirationDate || 0),
      httpOnly: !!c.httpOnly, secure: !!c.secure, sameSite: normSame(c.sameSite),
    }));
    const origins = [];
    if (model.origin && Object.keys(model.localStorage).length) {
      origins.push({
        origin: model.origin,
        localStorage: Object.entries(model.localStorage).map(([name, value]) => ({ name, value: String(value) })),
      });
    }
    return { cookies, origins };
  }

  function normSame(s) {
    if (!s) return 'Lax';
    const v = String(s).toLowerCase();
    if (v.includes('strict')) return 'Strict';
    if (v.includes('none')) return 'None';
    return 'Lax';
  }

  function toNetscape(model) {
    const lines = [
      '# Netscape HTTP Cookie File',
      '# SessionHarvest 导出 · ' + new Date().toISOString(),
      '# ' + (model.pageUrl || ''),
      '# ⚠️ 等同明文凭据，请妥善保管',
      '',
    ];
    for (const c of model.cookies) {
      const d = String(c.domain || '').replace(/^\./, '') || hostOf(model.pageUrl);
      const flag = String(d).startsWith('.') ? 'TRUE' : 'FALSE';
      const exp = c.session ? 0 : Math.floor(c.expirationDate || 0);
      lines.push([d, flag, c.path || '/', c.secure ? 'TRUE' : 'FALSE', exp, c.name, c.value].join('\t'));
    }
    return lines.join('\n') + '\n';
  }

  function toCookieJson(model) {
    return model.cookies.map((c) => ({
      domain: c.domain, hostOnly: !String(c.domain).startsWith('.'),
      path: c.path, secure: c.secure, httpOnly: c.httpOnly, sameSite: c.sameSite,
      session: c.session, expirationDate: c.expirationDate, name: c.name, value: c.value,
    }));
  }

  function toTokensTxt(model) {
    const lines = ['# SessionHarvest token 清单 · ' + new Date().toISOString(),
      '# ' + (model.pageUrl || ''), ''];
    for (const t of model.tokens) {
      const exp = t.expires ? (t.expires.expired ? ' [已过期 ' + t.expires.iso + ']' : ' [有效至 ' + t.expires.iso + ']') : '';
      lines.push('[' + t.kind + '] ' + t.path + exp);
      lines.push(t.value);
      lines.push('');
    }
    return lines.join('\n');
  }

  function toTokensCsv(model) {
    const esc = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
    const rows = [['kind', 'source', 'path', 'expires', 'expired', 'value'].map(esc).join(',')];
    for (const t of model.tokens) {
      rows.push([t.kind, t.source, t.path, t.expires ? t.expires.iso : '', t.expires ? (t.expires.expired ? 'yes' : 'no') : '', t.value].map(esc).join(','));
    }
    return rows.join('\n');
  }

  function toCurl(req) {
    const q = (s) => "'" + String(s == null ? '' : s).replace(/'/g, "'\\''") + "'";
    const parts = ['curl'];
    const m = String(req.method || 'GET').toUpperCase();
    if (m !== 'GET' && m !== 'HEAD') parts.push('-X', m);
    parts.push(q(req.url));
    const skip = new Set(['host', 'content-length', 'connection', 'accept-encoding', 'transfer-encoding']);
    for (const k of Object.keys(req.headers || {})) {
      const v = req.headers[k];
      if (v == null || skip.has(k.toLowerCase())) continue;
      parts.push('-H', q(k + ': ' + v));
    }
    if (req.postData) parts.push('--data-raw', q(req.postData));
    parts.push('--compressed');
    return parts.join(' ');
  }

  function hostOf(u) { try { return new URL(u).host; } catch (e) { return ''; } }

  function maskValue(v) {
    const s = String(v == null ? '' : v);
    if (s.length <= 10) return '***';
    return s.slice(0, 4) + '***' + s.slice(-3);
  }

  function maskModel(model) {
    const m = JSON.parse(JSON.stringify(model));
    for (const k of Object.keys(m.localStorage)) if (TOKEN_KEY.test(k)) m.localStorage[k] = maskValue(m.localStorage[k]);
    for (const k of Object.keys(m.sessionStorage)) if (TOKEN_KEY.test(k)) m.sessionStorage[k] = maskValue(m.sessionStorage[k]);
    m.cookies = m.cookies.map((c) => (COOKIE_KEY.test(c.name) ? Object.assign({}, c, { value: maskValue(c.value) }) : c));
    m.tokens = m.tokens.map((t) => Object.assign({}, t, { value: maskValue(t.value) }));
    return m;
  }

  function toBundle(model) {
    return {
      format: 'sessionharvest',
      version: 2,
      exportedAt: new Date().toISOString(),
      page: { url: model.pageUrl, title: model.pageTitle, origin: model.origin },
      userAgent: model.userAgent,
      localStorage: model.localStorage,
      sessionStorage: model.sessionStorage,
      cookies: model.cookies,
      indexedDB: model.indexedDB,
      env: model.env,
      tokens: model.tokens,
      stats: model.stats,
    };
  }

  global.SHFormats = {
    TOKEN_KEY, COOKIE_KEY, JWT_RE,
    decodeJwt, classify, expiryInfo, findTokens,
    normalize, parseCookieString,
    toPlaywrightState, toNetscape, toCookieJson, toTokensTxt, toTokensCsv, toCurl,
    toBundle, maskModel, maskValue, hostOf,
  };
})(window);
