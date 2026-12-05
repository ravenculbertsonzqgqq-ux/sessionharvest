/* ===========================================================================
 * collector.js —— 收集台：接收 / 解析 / 智能整理 / 多格式导出
 * =========================================================================== */
(function () {
  'use strict';
  const F = window.SHFormats;
  const $ = (s) => document.querySelector(s);
  let model = null;

  /* ------------------------------------------------------------ 导出格式 */
  const FORMATS = [
    { id: 'session', file: 'session.json', label: 'session.json', desc: '完整包：storage + cookies + IndexedDB + 环境指纹 + token 清单', mime: 'application/json',
      build: (m) => JSON.stringify(F.toBundle(m), null, 2) },
    { id: 'state', file: 'storage-state.json', label: 'storage-state.json', desc: 'Playwright / Puppeteer storageState，可直接 context.storageState() 加载', mime: 'application/json',
      build: (m) => JSON.stringify(F.toPlaywrightState(m), null, 2) },
    { id: 'cookiestxt', file: 'cookies.txt', label: 'cookies.txt', desc: 'Netscape 格式，可直接喂给 curl / requests', mime: 'text/plain',
      build: (m) => F.toNetscape(m) },
    { id: 'cookiesjson', file: 'cookies.json', label: 'cookies.json', desc: 'browser_cookie3 / EditThisCookie 风格数组', mime: 'application/json',
      build: (m) => JSON.stringify(F.toCookieJson(m), null, 2) },
    { id: 'tokenstxt', file: 'tokens.txt', label: 'tokens.txt', desc: '键 = 值 清单，带有效期标注', mime: 'text/plain',
      build: (m) => F.toTokensTxt(m) },
    { id: 'tokenscsv', file: 'tokens.csv', label: 'tokens.csv', desc: '表格：类型 / 来源 / 路径 / 有效期 / 值', mime: 'text/csv',
      build: (m) => F.toTokensCsv(m) },
    { id: 'env', file: 'env.json', label: 'env.json', desc: '环境指纹线索，迁移到别的环境时用它对表', mime: 'application/json',
      build: (m) => JSON.stringify({ userAgent: m.userAgent, origin: m.origin, pageUrl: m.pageUrl, env: m.env }, null, 2) },
  ];

  /* ---------------------------------------------------------- 工具函数 */
  function download(name, text, mime) {
    const blob = new Blob([text], { type: (mime || 'text/plain') + ';charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.left = '-9999px';
      document.body.appendChild(ta); ta.select();
      let ok = false; try { ok = document.execCommand('copy'); } catch (e2) {}
      ta.remove(); return ok;
    }
  }
  function esc(s) { return String(s == null ? '' : s); }

  /* ---------------------------------------------------------- 数据接入 */
  function accept(raw, originLabel) {
    const box = $('#paste');
    if (typeof raw === 'string') box.value = raw;
    parse(originLabel);
  }

  function parse(originLabel) {
    const txt = $('#paste').value.trim();
    if (!txt) { msg('请先粘贴或拖入 JSON', true); return; }
    let obj;
    try { obj = JSON.parse(txt); }
    catch (e) { msg('JSON 解析失败：' + e.message, true); return; }
    let m;
    try { m = F.normalize(obj); }
    catch (e) { msg('数据整理失败：' + e.message, true); return; }
    model = m;
    $('#result').classList.remove('hidden');
    render();
    msg('解析成功' + (originLabel ? '（来源：' + originLabel + '）' : ''), false, true);
  }

  function msg(text, isErr, isOk) {
    const el = $('#parseMsg');
    el.textContent = text;
    el.style.color = isErr ? '#fca5a5' : (isOk ? '#6ee7b7' : '');
  }

  /* ------------------------------------------------------------ 渲染 */
  function render() {
    const s = model.stats;
    $('#stats').innerHTML = [
      ['Cookie', s.cookies + (s.httpOnly ? ' <small>(含 ' + s.httpOnly + ' HttpOnly)</small>' : '')],
      ['localStorage', s.localStorage],
      ['sessionStorage', s.sessionStorage],
      ['IndexedDB 记录', s.indexedDB],
      ['识别到的凭据', s.tokens + (s.expired ? ' <small style="color:#fca5a5">(' + s.expired + ' 已过期)</small>' : '')],
    ].map(([k, v]) => '<div><b>' + v + '</b><span>' + k + '</span></div>').join('');

    $('#pageInfo').innerHTML =
      '页面：<strong>' + esc(model.pageTitle || '(无标题)') + '</strong> &nbsp;·&nbsp; ' + esc(model.pageUrl || '(未知)') +
      (model.origin ? ' &nbsp;·&nbsp; origin <code>' + esc(model.origin) + '</code>' : '') +
      (model.userAgent ? '<br>UA：' + esc(model.userAgent).slice(0, 150) : '') +
      (model.env && model.env.timezone ? ' &nbsp;·&nbsp; 时区 ' + esc(model.env.timezone) : '');

    /* token 表 */
    const tb = $('#tokenTable tbody');
    tb.innerHTML = '';
    if (!model.tokens.length) {
      tb.innerHTML = '<tr><td colspan="5" class="muted">未识别到 token / JWT 关键字。可能是该站点把凭据放在 IndexedDB、Cookie 或请求头里，试试「完整采集」形态。</td></tr>';
    }
    for (const t of model.tokens) {
      const tr = document.createElement('tr');
      let exp = '<span class="muted">—</span>';
      if (t.expires) {
        exp = '<span style="color:' + (t.expires.expired ? '#fca5a5' : '#6ee7b7') + '">' +
          (t.expires.expired ? '已过期' : '有效至') + '<br><small>' + esc(t.expires.iso) + '</small></span>';
      } else if (t.isJwt) {
        exp = '<span class="muted">JWT<br><small>' + esc((t.jwt && t.jwt.payload && t.jwt.payload.sub) || '—') + '</small></span>';
      }
      tr.innerHTML =
        '<td><span class="tag t-' + t.kind.replace(/[^a-z_]/g, '') + '">' + esc(t.kind) + '</span><br><small class="muted">' + esc(t.reason) + '</small></td>' +
        '<td>' + esc(t.source) + '</td>' +
        '<td>' + esc(t.path) + '</td>' +
        '<td>' + exp + '</td>' +
        '<td class="v">' + esc(t.value.length > 160 ? t.value.slice(0, 160) + '…' : t.value) + '</td>';
      tb.appendChild(tr);
    }
    renderExport();
  }

  function currentModel() {
    let m = model;
    if ($('#mask').checked) m = F.maskModel(m);
    if ($('#onlyTokens').checked) {
      const c = JSON.parse(JSON.stringify(m));
      const keep = (o) => {
        for (const k of Object.keys(o)) if (!F.TOKEN_KEY.test(k)) delete o[k];
        return o;
      };
      c.localStorage = keep(c.localStorage);
      c.sessionStorage = keep(c.sessionStorage);
      c.cookies = c.cookies.filter((x) => F.COOKIE_KEY.test(x.name));
      c.tokens = c.tokens;
      m = c;
    }
    return m;
  }

  function renderExport() {
    const wrap = $('#exportBtns');
    wrap.innerHTML = '';
    for (const f of FORMATS) {
      const b = document.createElement('button');
      b.className = 'btn sm';
      b.textContent = f.label;
      b.title = f.desc;
      b.onclick = () => {
        const text = f.build(currentModel());
        download(f.file, text, f.mime);
        msg('已导出 ' + f.file + '（' + text.length + ' 字符）', false, true);
      };
      wrap.appendChild(b);
    }
    const cp = document.createElement('button');
    cp.className = 'btn sm'; cp.textContent = '复制当前预览';
    cp.onclick = async () => { await copyText($('#preview').textContent); msg('预览内容已复制', false, true); };
    wrap.appendChild(cp);

    const sel = document.createElement('select');
    sel.id = 'fmtSel';
    for (const f of FORMATS) {
      const o = document.createElement('option');
      o.value = f.id; o.textContent = f.label + ' — ' + f.desc;
      sel.appendChild(o);
    }
    sel.onchange = () => {
      const f = FORMATS.find((x) => x.id === sel.value);
      $('#preview').textContent = f.build(currentModel());
      $('#exportHint').textContent = f.desc;
    };
    wrap.appendChild(sel);
    $('#preview').textContent = FORMATS[0].build(currentModel());
    $('#exportHint').textContent = FORMATS[0].desc;
  }

  /* -------------------------------------------------------- 交互绑定 */
  $('#btnParse').onclick = () => parse();
  $('#btnClear').onclick = () => {
    $('#paste').value = ''; $('#result').classList.add('hidden'); model = null; msg('');
  };
  $('#mask').onchange = renderExport;
  $('#onlyTokens').onchange = renderExport;

  $('#file').onchange = (e) => {
    const f = e.target.files[0];
    if (!f) return;
    f.text().then((t) => accept(t, f.name));
  };

  const drop = $('#drop');
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('hot'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('hot'); }));
  drop.addEventListener('drop', (e) => {
    const f = e.dataTransfer.files[0];
    if (f) f.text().then((t) => accept(t, f.name));
    else {
      const t = e.dataTransfer.getData('text');
      if (t) accept(t, '拖入文本');
    }
  });

  /* 便签 → 收集台 的自动投递 */
  window.addEventListener('message', (ev) => {
    const d = ev.data;
    if (!d || d.type !== 'sh-session' || !d.payload) return;
    accept(JSON.stringify(d.payload), '便签 @ ' + (ev.origin || '未知来源'));
    try { ev.source.postMessage({ type: 'sh-ack' }, ev.origin); } catch (e) {}
  });

  /* 示例数据 */
  $('#btnSample').onclick = () => {
    const jwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6ImRlbW8ifQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
    $('#paste').value = JSON.stringify({
      url: 'https://example.com/dashboard', title: '示例站点', origin: 'https://example.com',
      at: new Date().toISOString(), userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140',
      localStorage: { access_token: jwt, refresh_token: 'rt-demo-1234567890', theme: 'dark' },
      sessionStorage: { csrfToken: 'csrf-demo-9999' },
      cookie: 'session=hv-demo-abc123; sid=xyz789; notatoken=keepme',
      env: { timezone: 'Asia/Shanghai', screen: { width: 1920, height: 1080 }, platform: 'Win32' },
    }, null, 2);
    parse('示例数据');
  };

  /* 代码片段 */
  const SNIPPETS = {
    pw: '// Playwright：直接以已登录状态打开\nconst { chromium } = require(\'playwright\');\nconst browser = await chromium.launch();\nconst context = await browser.newContext({ storageState: \'./storage-state.json\' });\nconst page = await context.newPage();\nawait page.goto(\'https://example.com/dashboard\');\nconsole.log(\'已登录?\', await page.title());',
    node: '// Node 18+ 原生 fetch：带 Cookie 直接调接口\nconst fs = require(\'fs\');\nconst state = JSON.parse(fs.readFileSync(\'./storage-state.json\'));\nconst cookie = state.cookies.map(c => `${c.name}=${c.value}`).join(\'; \');\nconst res = await fetch(\'https://example.com/api/me\', {\n  headers: { Cookie: cookie, \'User-Agent\': \'Mozilla/5.0\' },\n});\nconsole.log(await res.json());',
    py: '# Python requests：带 Cookie 直接调接口\nimport json, requests\nstate = json.load(open(\'storage-state.json\'))\ncookies = \'; \'.join(f"{c[\'name\']}={c[\'value\']}" for c in state[\'cookies\'])\nr = requests.get(\'https://example.com/api/me\', cookies=state[\'cookies\'], headers={\'Cookie\': cookies})\nprint(r.status_code, r.text[:500])',
  };
  document.querySelectorAll('[data-snippet]').forEach((b) => {
    b.onclick = async () => {
      const s = SNIPPETS[b.dataset.snippet];
      $('#snippet').textContent = s;
      await copyText(s);
      msg('代码片段已复制', false, true);
    };
  });
  $('#snippet').textContent = SNIPPETS.pw;
})();
