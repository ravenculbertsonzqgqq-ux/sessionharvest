/* ===========================================================================
 * web-collector.js —— SessionHarvest「无扩展网页采集台」逻辑
 * ---------------------------------------------------------------------------
 * 面向场景：云电脑 **没有书签、没有扩展、且不允许安装任何辅助组件**，
 *           但同一浏览器里已经登录了目标站点。
 *
 * 三条实测可行的路线（每条都做过浏览器级实测，见 test/ 目录）：
 *   A. CORS 借道    —— 采集台直接 fetch(credentials:'include') 目标 API，
 *                      目标 API 若允许带凭据的 CORS，就能读到响应体（常常就是 token）
 *   B. 目标页内自采集 —— 在目标标签页地址栏执行一条 javascript: 指令，
 *                      就地读出该页可见的 Cookie / localStorage / sessionStorage / IndexedDB，
 *                      再把结果送回本页（静态站点也能收，靠 URL hash）
 *   C. 登录态盲测   —— <img> 探针，只判定「会话有效 / 无效」，不取 token
 *
 * 硬限制（浏览器安全边界，实测确认，网页端无法绕过）：
 *   · 跨源 document.cookie / localStorage / sessionStorage / IndexedDB —— 读不到
 *   · HttpOnly Cookie —— 任何网页级代码都读不到（连同源 Service Worker、
 *     Cookie Store API 都读不到），只有扩展 / CDP / 网络层能取
 *   · Service Worker —— 只能控制自己的源，读不到别的源的 Cookie
 *   · document.domain 放宽 —— 目标页不同时 opt-in 就无效（Chrome 已基本堵死）
 * =========================================================================== */
(function () {
  'use strict';

  var state = {
    relayResults: [],
    envelope: null,
    model: null,
    instructions: null,
  };

  /* ------------------------------------------------------------ 小工具 */
  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function nowIso() { return new Date().toISOString(); }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text);
    }
    return new Promise(function (res, rej) {
      try {
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
        res();
      } catch (e) { rej(e); }
    });
  }

  function download(name, text, mime) {
    var blob = new Blob([text], { type: mime || 'application/json;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 3000);
  }

  /* -------------------------------------------------- 采集台自身的地址 */
  function pageDir() {
    return location.pathname.replace(/[^/]*$/, '');
  }
  function collectorPageUrl() {
    return location.origin + pageDir() + 'web-collector.html';
  }
  function harvesterUrl() {
    return location.origin + pageDir() + 'assets/harvest-inline.js';
  }

  /* =====================================================================
   * 路线 B 的指令生成
   * ===================================================================== */

  /** 去掉采集器源码开头的说明注释（剩下的代码体内没有任何注释） */
  function stripHeader(src) {
    return String(src).replace(/^\s*\/\*[\s\S]*?\*\/\s*/, '');
  }

  /** 浏览器把粘贴进地址栏的换行折成空格 —— 生成前先自己折一次，提前暴露语法问题 */
  function flatten(src) {
    return String(src).replace(/[ \t]*\r?\n[ \t]*/g, ' ').replace(/\s{2,}/g, ' ').trim();
  }

  function quoteForCode(s) {
    return JSON.stringify(String(s));
  }

  /** 轻量版：指令只负责把采集器脚本拉进目标页执行（~300 字节） */
  function buildLight(col, srcUrl) {
    return 'javascript:(function(){window.__SH_INLINE_DELIVER={collector:' + quoteForCode(col) +
      '};var s=document.createElement("script");s.src=' + quoteForCode(srcUrl) +
      ';s.onerror=function(){document.title="[SH] 采集脚本被拦截"};' +
      '(document.head||document.documentElement).appendChild(s)})()';
  }

  /** 自包含版：采集器源码整段内联（不依赖目标页允许外部脚本） */
  function buildSelfContained(col, body) {
    return 'javascript:(function(){window.__SH_INLINE_DELIVER={collector:' + quoteForCode(col) +
      '};' + flatten(body) + '})()';
  }

  /** 控制台版：只在目标页控制台打印，不联网 */
  function buildConsole(body) {
    return '(function(){window.__SH_INLINE_DELIVER={mode:"console"};' + flatten(body) + '})()';
  }

  async function buildInstructions() {
    var col = collectorPageUrl();
    var srcUrl = harvesterUrl();
    var body = '';
    try {
      var resp = await fetch(srcUrl, { cache: 'no-store' });
      body = stripHeader(await resp.text());
    } catch (e) {
      body = '';
    }
    var out = {
      light: buildLight(col, srcUrl),
      selfContained: buildSelfContained(col, body),
      console: buildConsole(body),
      collector: col,
      harvester: srcUrl,
      bodyBytes: body.length,
      ok: !!body,
    };
    state.instructions = out;
    return out;
  }

  /* =====================================================================
   * 路线 A：CORS 借道
   * ===================================================================== */

  function readBody(resp) {
    return resp.text().then(function (t) {
      var parsed = null;
      try { parsed = JSON.parse(t); } catch (e) { parsed = null; }
      return { text: t, json: parsed };
    });
  }

  /**
   * 探测一个接口在当前页面下的可达性。
   *   withCredentials → 判断「目标 API 是否允许带凭据的 CORS」
   *   omit           → 诊断用：能读但不能带凭据 = 服务端少了 ACAC / origin 不在白名单
   */
  async function probeUrl(url, opts) {
    opts = opts || {};
    var res = {
      url: url,
      at: nowIso(),
      verdict: 'unknown',
      verdictText: '',
      status: null,
      ms: 0,
      withCred: null,
      noCred: null,
      body: null,
      json: null,
      tokens: [],
      error: null,
    };
    var t0 = performance.now();

    try {
      var r = await fetch(url, { credentials: 'include', mode: 'cors', redirect: 'follow' });
      var b = await readBody(r);
      res.withCred = { ok: r.ok, status: r.status };
      res.status = r.status;
      res.body = b.text;
      res.json = b.json;
    } catch (e) {
      res.withCred = { ok: false, error: String(e && e.message || e) };
      res.error = String(e && e.message || e);
    }

    if (opts.diagnose !== false && !(res.withCred && res.withCred.ok)) {
      try {
        var r2 = await fetch(url, { credentials: 'omit', mode: 'cors', redirect: 'follow' });
        await readBody(r2);
        res.noCred = { ok: r2.ok, status: r2.status };
      } catch (e) {
        res.noCred = { ok: false, error: String(e && e.message || e) };
      }
    }
    res.ms = Math.round(performance.now() - t0);

    var wc = res.withCred || {};
    if (wc.status != null && (wc.status === 401 || wc.status === 403)) {
      res.verdict = 'session-rejected';
      res.verdictText = '请求带上了凭据，但服务端返回 ' + wc.status + '（会话无效或被拒）';
    } else if (wc.ok) {
      res.verdict = 'credentialed-ok';
      res.verdictText = '带凭据读取成功（HTTP ' + res.status + '）';
    } else if (res.noCred && res.noCred.ok) {
      res.verdict = 'cors-no-credentials';
      res.verdictText = '该接口允许 CORS，但【不允许带凭据】（服务端缺 Access-Control-Allow-Credentials 或本站 origin 不在白名单）—— 读得到响应，但拿不到会话';
    } else {
      res.verdict = 'blocked';
      res.verdictText = '浏览器拦截了跨源读取（没有允许带凭据的 CORS）。请改用路线 B 在目标页内采集';
    }

    try {
      if (res.json && window.SHFormats) {
        res.tokens = window.SHFormats.findTokens(res.json, '', [], 0) || [];
      }
    } catch (e) { res.tokens = []; }
    return res;
  }

  async function relayAll(urls, opts) {
    var out = [];
    for (var i = 0; i < urls.length; i++) {
      out.push(await probeUrl(urls[i], opts));
    }
    state.relayResults = out;
    return out;
  }

  /* =====================================================================
   * 路线 C：登录态盲测
   * ===================================================================== */
  function blindProbe(url) {
    return new Promise(function (resolve) {
      var img = new Image();
      var done = false;
      var finish = function (v) {
        if (done) return;
        done = true;
        resolve(v);
      };
      img.onload = function () { finish({ verdict: 'hit', text: '命中：服务端返回了内容（通常意味着 HTTP 200 且会话有效）' }); };
      img.onerror = function () { finish({ verdict: 'miss', text: '未命中：服务端返回了 401/404，或跨站请求没有带上 Cookie' }); };
      img.src = url + (url.indexOf('?') > -1 ? '&' : '?') + 'sh_probe=' + Date.now();
      setTimeout(function () { finish({ verdict: 'timeout', text: '超时：接口没有返回可解码的图片（可能不是图片端点）' }); }, 6000);
    });
  }

  /* =====================================================================
   * 结果接收（路线 B 回传：URL hash）与渲染
   * ===================================================================== */
  function decodeBase64Utf8(b64) {
    var bin = atob(b64);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  function ingestHash(hash) {
    var h = String(hash || '');
    if (h.charAt(0) === '#') h = h.slice(1);
    if (h.indexOf('d=') !== 0) return null;
    var b64 = decodeURIComponent(h.slice(2));
    var json = decodeBase64Utf8(b64);
    var env = JSON.parse(json);
    state.envelope = env;
    try {
      if (window.SHFormats) state.model = window.SHFormats.normalize(env.data || env);
    } catch (e) { state.model = null; }
    return env;
  }

  function fmtTokenTable(model) {
    if (!model || !model.tokens || !model.tokens.length) return '<p class="muted">未识别到疑似凭据。</p>';
    var rows = model.tokens.map(function (t) {
      var v = String(t.value == null ? '' : t.value);
      var short = v.length > 90 ? v.slice(0, 90) + '…' : v;
      return '<tr><td><span class="tag t-' + esc(t.kind) + '">' + esc(t.kind) + '</span></td>' +
        '<td>' + esc(t.source) + '</td><td>' + esc(t.path) + '</td>' +
        '<td><code>' + esc(short) + '</code></td></tr>';
    }).join('');
    return '<table><thead><tr><th>类型</th><th>来源</th><th>路径</th><th>值</th></tr></thead><tbody>' + rows + '</tbody></table>';
  }

  function renderEnvelope(env) {
    var box = $('wc-payload');
    if (!box) return;
    if (!env) { box.innerHTML = '<p class="muted">还没有收到任何采集结果。</p>'; return; }
    var data = env.data || {};
    var model = state.model;
    var stats = [
      ['页面', esc(data.title || data.url || '—')],
      ['来源', esc(data.origin || '—')],
      ['疑似凭据', String(data.hitCount != null ? data.hitCount : (model && model.tokens ? model.tokens.length : 0)) + ' 处'],
      ['Cookie', Object.keys(data.cookies || {}).length + ' 个（非 HttpOnly）'],
      ['localStorage', Object.keys(data.localStorage || {}).length + ' 项'],
      ['sessionStorage', Object.keys(data.sessionStorage || {}).length + ' 项'],
      ['IndexedDB', (data.indexedDB || []).length + ' 个库'],
    ];
    var html = '<div class="stat">' + stats.map(function (s) {
      return '<div><b>' + s[1] + '</b><span>' + s[0] + '</span></div>';
    }).join('') + '</div>';
    html += '<h4 style="margin:14px 0 6px;font-size:14px">疑似凭据清单</h4>' + fmtTokenTable(model);
    html += '<h4 style="margin:14px 0 6px;font-size:14px">原始数据（已折叠）</h4>' +
      '<details><summary class="muted">展开查看完整 JSON</summary><pre>' + esc(JSON.stringify(env, null, 2)) + '</pre></details>';
    box.innerHTML = html;

    var ex = $('wc-exports');
    if (ex && model && window.SHFormats) {
      var F = window.SHFormats;
      var items = [
        ['Playwright storageState', function () { return JSON.stringify(F.toPlaywrightState(model), null, 2); }, 'application/json'],
        ['cookies.txt (Netscape)', function () { return F.toNetscape(model); }, 'text/plain'],
        ['cookies.json', function () { return JSON.stringify(F.toCookieJson(model), null, 2); }, 'application/json'],
        ['tokens.txt', function () { return F.toTokensTxt(model); }, 'text/plain'],
        ['tokens.csv', function () { return F.toTokensCsv(model); }, 'text/csv'],
        ['完整 bundle', function () { return JSON.stringify(F.toBundle(model), null, 2); }, 'application/json'],
      ];
      ex.innerHTML = items.map(function (it, i) {
        return '<button class="btn sm" data-wc-export="' + i + '">' + esc(it[0]) + '</button>';
      }).join(' ') + ' <button class="btn sm" data-wc-export="raw">原始 JSON</button>';
      ex.querySelectorAll('[data-wc-export]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var idx = btn.getAttribute('data-wc-export');
          if (idx === 'raw') {
            download('sessionharvest-inline.json', JSON.stringify(env, null, 2));
            return;
          }
          var it = items[Number(idx)];
          download('sessionharvest-' + it[0].replace(/[^\w.-]+/g, '_').toLowerCase() + '.txt', it[1](), it[2]);
        });
      });
    }
  }

  function renderRelay(results) {
    var box = $('wc-relay-results');
    if (!box) return;
    if (!results || !results.length) { box.innerHTML = '<p class="muted">还没有探测结果。</p>'; return; }
    var cls = { 'credentialed-ok': 'ok', 'cors-no-credentials': 'info', blocked: 'notice', 'session-rejected': 'info' };
    var html = results.map(function (r) {
      var badge = { 'credentialed-ok': '✅ 带凭据读取成功', 'cors-no-credentials': '⚠ 可读但无凭据', blocked: '❌ 被浏览器拦截', 'session-rejected': '⚠ 会话被拒' }[r.verdict] || r.verdict;
      var inner = '<div class="' + (cls[r.verdict] || 'info') + '" style="margin:10px 0">' +
        '<div><strong>' + esc(r.url) + '</strong></div>' +
        '<div style="margin-top:4px">' + esc(badge) + ' · ' + esc(r.verdictText) +
        ' · HTTP ' + (r.status == null ? '—' : r.status) + ' · ' + r.ms + 'ms</div>';
      if (r.tokens && r.tokens.length) {
        inner += '<div style="margin-top:8px">' + r.tokens.map(function (t) {
          var v = String(t.value || '');
          return '<div><span class="tag t-' + esc(t.kind || 'other') + '">' + esc(t.kind || 'other') + '</span> ' +
            '<code>' + esc(v.length > 120 ? v.slice(0, 120) + '…' : v) + '</code>' +
            ' <span class="muted">' + esc(t.path) + '</span></div>';
        }).join('') + '</div>';
      }
      if (r.body) {
        inner += '<details style="margin-top:8px"><summary class="muted">响应体</summary><pre>' + esc(r.body.slice(0, 20000)) + '</pre></details>';
      }
      inner += '</div>';
      return inner;
    }).join('');
    box.innerHTML = html;
  }

  /* =====================================================================
   * 初始化
   * ===================================================================== */
  function bind() {
    var btnRelay = $('wc-run-relay');
    if (btnRelay) {
      btnRelay.addEventListener('click', async function () {
        var raw = ($('wc-relay-input') && $('wc-relay-input').value) || '';
        var urls = raw.split(/[\n,]+/).map(function (s) { return s.trim(); }).filter(Boolean);
        var diag = $('wc-relay-diag') ? $('wc-relay-diag').checked : true;
        if (!urls.length) { alert('请先填写至少一个目标接口地址'); return; }
        btnRelay.disabled = true;
        btnRelay.textContent = '探测中…';
        try {
          var res = await relayAll(urls, { diagnose: diag });
          renderRelay(res);
        } finally {
          btnRelay.disabled = false;
          btnRelay.textContent = '开始借道采集';
        }
      });
    }

    var btnBlind = $('wc-run-blind');
    if (btnBlind) {
      btnBlind.addEventListener('click', async function () {
        var url = ($('wc-blind-input') && $('wc-blind-input').value || '').trim();
        if (!url) { alert('请填写探测地址'); return; }
        var out = $('wc-blind-result');
        out.innerHTML = '<p class="muted">探测中…</p>';
        var r = await blindProbe(url);
        var cls = r.verdict === 'hit' ? 'ok' : (r.verdict === 'miss' ? 'notice' : 'info');
        out.innerHTML = '<div class="' + cls + '"><strong>' + esc(r.verdict.toUpperCase()) + '</strong> · ' + esc(r.text) + '</div>';
      });
    }

    var btnGen = $('wc-gen-instructions');
    if (btnGen) {
      btnGen.addEventListener('click', async function () {
        var box = $('wc-instructions');
        box.innerHTML = '<p class="muted">生成中…</p>';
        var ins = await buildInstructions();
        var parts = [
          ['① 轻量版（推荐，约 300 字节）', ins.light, '需要目标页允许加载外部脚本；被 CSP 拦截时请用自包含版'],
          ['② 自包含版（不依赖外部脚本）', ins.selfContained, '指令较长（' + ins.bodyBytes + ' 字节），目标页 CSP 拦截外部脚本时用这个'],
          ['③ 控制台版（只在目标页打印，不联网）', ins.console, '粘贴到目标页 F12 控制台执行，结果打印在控制台（首次粘贴需先手动输入 allow pasting）'],
        ];
        box.innerHTML = parts.map(function (p, i) {
          return '<div class="card" style="margin:10px 0"><h4 style="margin:0 0 6px;font-size:14px">' + esc(p[0]) + '</h4>' +
            '<div class="muted" style="margin-bottom:6px">' + esc(p[2]) + '</div>' +
            '<pre id="wc-inst-' + i + '">' + esc(p[1]) + '</pre>' +
            '<div class="row" style="margin-top:8px"><button class="btn sm" data-wc-copy-inst="' + i + '">复制这条指令</button></div></div>';
        }).join('');
        box.querySelectorAll('[data-wc-copy-inst]').forEach(function (btn) {
          btn.addEventListener('click', async function () {
            var i = Number(btn.getAttribute('data-wc-copy-inst'));
            var text = (box.querySelector('#wc-inst-' + i) || {}).textContent || '';
            try { await copyText(text); btn.textContent = '已复制 ✓'; } catch (e) { btn.textContent = '复制失败'; }
            setTimeout(function () { btn.textContent = '复制这条指令'; }, 1500);
          });
        });
      });
    }
  }

  function init() {
    bind();
    var env = ingestHash(location.hash);
    if (!env) {
      /* 回传结果已经渲染过一次：URL 里的片段被清掉了（避免密钥留在地址栏/历史里），
         这里从 sessionStorage 恢复，刷新页面结果仍在。 */
      try {
        var cached = sessionStorage.getItem('sh_web_collector_last');
        if (cached) {
          env = JSON.parse(cached);
          state.envelope = env;
          try { if (window.SHFormats) state.model = window.SHFormats.normalize(env.data || env); } catch (e) {}
        }
      } catch (e) {}
    }
    renderEnvelope(env);
    renderRelay(state.relayResults);
    window.addEventListener('hashchange', function () {
      var e = ingestHash(location.hash);
      if (e) renderEnvelope(e);
    });
    if (env) {
      try { sessionStorage.setItem('sh_web_collector_last', JSON.stringify(env)); } catch (e) {}
      try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {}
    }
  }

  window.SHWebCollector = {
    state: state,
    collectorPageUrl: collectorPageUrl,
    harvesterUrl: harvesterUrl,
    stripHeader: stripHeader,
    flatten: flatten,
    buildInstructions: buildInstructions,
    buildLight: buildLight,
    buildSelfContained: buildSelfContained,
    buildConsole: buildConsole,
    probeUrl: probeUrl,
    relayAll: relayAll,
    blindProbe: blindProbe,
    ingestHash: ingestHash,
    decodeBase64Utf8: decodeBase64Utf8,
    renderEnvelope: renderEnvelope,
    renderRelay: renderRelay,
    init: init,
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
