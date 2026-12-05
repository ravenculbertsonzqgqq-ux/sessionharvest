import {
  toPlaywrightState, toNetscape, toCookieJson, toCurl, makeZip,
  maskTokens, encryptBundle, decryptBundle, bundleTokenIndex,
} from './exporter.js';

const $ = (id) => document.getElementById(id);
let bundle = null;
let captured = []; // debugger 抓到的请求

function setStatus(text, cls = '') {
  $('status').textContent = text;
  $('status').className = cls;
}
function now() { return new Date().toISOString().replace(/[:.]/g, '-'); }
function stamp() { return new Date().toISOString().slice(0, 19).replace(/[:T]/g, ''); }

async function download(filename, content, mime = 'application/json') {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mime + ';charset=utf-8' });
  const url = URL.createObjectURL(blob);
  try {
    await chrome.downloads.download({ url, filename, saveAs: false });
  } catch {
    const a = document.createElement('a');
    a.href = url; a.download = filename; a.click();
  }
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function msg(m) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(m, (res) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      if (!res?.ok) return reject(new Error(res?.error || '后台无响应'));
      resolve(res);
    });
  });
}

/* ------------------------------------------------------------ 采集 */
async function scan(scope) {
  $('scanCurrent').disabled = $('scanAll').disabled = true;
  setStatus('扫描中…');
  try {
    const res = await msg({ type: 'SCAN', scope });
    bundle = res.bundle;
    const nTok = (bundle.tokenIndex || []).reduce((a, g) => a + g.hits.length, 0);
    const nCookie = (bundle.cookies || []).length;
    setStatus(`${bundle.pages.length} 个标签页 · ${nCookie} 条 Cookie · ${nTok} 处疑似 token`, 'ok');
    $('count').textContent = String(nTok);
    $('out').textContent = JSON.stringify(bundle.tokenIndex?.length ? bundle.tokenIndex : summary(bundle), null, 2);
  } catch (e) {
    setStatus('失败: ' + e.message, 'err');
  } finally {
    $('scanCurrent').disabled = $('scanAll').disabled = false;
  }
}

function summary(b) {
  return {
    pages: b.pages.map((p) => ({ url: p.url, title: p.title, ls: Object.keys(p.localStorage || {}).length, ss: Object.keys(p.sessionStorage || {}).length, idb: (p.indexedDB || []).length, cookies: (p.cookies || []).length, error: p.error })),
    cookies: (b.cookies || []).length,
    domains: b.domains,
  };
}

$('scanCurrent').onclick = () => scan('current');
$('scanAll').onclick = () => scan('all');
$('clearLog').onclick = async () => { await msg({ type: 'CLEAR_LOG' }); setStatus('请求日志已清空', 'ok'); };

/* ------------------------------------------------------------ 抓包 */
$('capStart').onclick = async () => {
  try {
    if (!(await chrome.permissions.request({ permissions: ['debugger'] }))) {
      throw new Error('未授予 debugger 权限（抓包需要）');
    }
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    await msg({ type: 'CAPTURE_START', tabId: tab.id });
    setStatus(`抓包中：${tab.url} —— 去页面操作一下，然后点「停止抓包」`, 'ok');
  } catch (e) {
    setStatus('抓包启动失败: ' + e.message, 'err');
  }
};

$('capStop').onclick = async () => {
  try {
    const res = await msg({ type: 'CAPTURE_STOP' });
    captured = res.requests || [];
    setStatus(`抓到 ${captured.length} 个请求`, 'ok');
    $('out').textContent = captured.map((r) => `# ${r.method} ${r.url}  → ${r.status ?? '?'}\n${r.curl}`).join('\n\n');
  } catch (e) {
    setStatus('抓包停止失败: ' + e.message, 'err');
  }
};

/* ------------------------------------------------------------ 导出 */
function currentBundle() {
  if (!bundle) throw new Error('请先扫描');
  const b = JSON.parse(JSON.stringify(bundle));
  return $('mask').checked ? maskTokens(b) : b;
}

async function maybeEncrypt(obj) {
  const pass = $('pass').value.trim();
  return encryptBundle(obj, pass || null);
}

async function exportFile(kind) {
  try {
    const b = currentBundle();
    const pass = $('pass').value.trim();
    let filename, content, mime = 'application/json';

    if (kind === 'bundle') {
      content = JSON.stringify(await maybeEncrypt(b), null, 2);
      filename = `session-${stamp()}.json`;
    } else if (kind === 'state') {
      const state = toPlaywrightState(b);
      content = JSON.stringify(state, null, 2);
      filename = `storage-state-${stamp()}.json`;
    } else if (kind === 'cookiestxt') {
      content = toNetscape(b.cookies);
      filename = `cookies-${stamp()}.txt`;
      mime = 'text/plain';
    } else if (kind === 'cookiesjson') {
      content = JSON.stringify(toCookieJson(b.cookies), null, 2);
      filename = `cookies-${stamp()}.json`;
    } else if (kind === 'env') {
      content = JSON.stringify({
        exportedAt: b.exportedAt,
        domains: b.domains,
        env: b.pages.map((p) => ({ url: p.url, origin: p.origin, env: p.env })),
      }, null, 2);
      filename = `env-${stamp()}.json`;
    } else if (kind === 'curl') {
      const reqs = captured.length ? captured : [];
      if (!reqs.length) throw new Error('还没有抓包数据，请先「开始抓包」并操作页面');
      content = reqs.map((r) => r.curl).join('\n\n');
      filename = `curl-${stamp()}.txt`;
      mime = 'text/plain';
    } else if (kind === 'zip') {
      const files = [
        { name: 'session.json', data: JSON.stringify(b, null, 2) },
        { name: 'storage-state.json', data: JSON.stringify(toPlaywrightState(b), null, 2) },
        { name: 'cookies.txt', data: toNetscape(b.cookies) },
        { name: 'cookies.json', data: JSON.stringify(toCookieJson(b.cookies), null, 2) },
        { name: 'tokens.json', data: JSON.stringify(b.tokenIndex || [], null, 2) },
        { name: 'env.json', data: JSON.stringify(b.pages.map((p) => ({ url: p.url, env: p.env })), null, 2) },
      ];
      if (captured.length) {
        files.push({ name: 'requests.json', data: JSON.stringify(captured, null, 2) });
        files.push({ name: 'curl.txt', data: captured.map((r) => r.curl).join('\n\n') });
      }
      const blob = makeZip(files);
      await download(`session-${stamp()}.zip`, blob, 'application/zip');
      setStatus('ZIP 已下载', 'ok');
      return;
    }
    await download(filename, content, mime);
    setStatus('已导出 ' + filename, 'ok');
  } catch (e) {
    setStatus('导出失败: ' + e.message, 'err');
  }
}

$('expBundle').onclick = () => exportFile('bundle');
$('expState').onclick = () => exportFile('state');
$('expCookiesTxt').onclick = () => exportFile('cookiestxt');
$('expCookiesJson').onclick = () => exportFile('cookiesjson');
$('expCurl').onclick = () => exportFile('curl');
$('expEnv').onclick = () => exportFile('env');
$('expZip').onclick = () => exportFile('zip');

/* ------------------------------------------------------------ 导入恢复 */
$('restore').onclick = async () => {
  const f = $('importFile').files[0];
  if (!f) return setStatus('请先选择一个导出的 json 文件', 'err');
  try {
    let obj = JSON.parse(await f.text());
    if (obj.encrypted) {
      const pass = prompt('该文件已加密，请输入口令：');
      if (!pass) return setStatus('已取消', 'err');
      obj = await decryptBundle(obj, pass);
    }
    const b = obj.data && obj.data.pages ? obj.data : obj;
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const res = await msg({ type: 'RESTORE', bundle: b, tabId: tab.id });
    setStatus(`恢复完成：Cookie 写入 ${res.report.cookiesSet} 条，localStorage ${res.report.localStorageSet} 项`, 'ok');
    $('out').textContent = JSON.stringify(res.report, null, 2);
  } catch (e) {
    setStatus('恢复失败: ' + e.message, 'err');
  }
};

/* ------------------------------------------------------------ 悬浮球坞 */
function setBallStatus(text, cls = '') {
  const el = $('ballStatus');
  el.textContent = text;
  el.className = cls;
}

async function checkBall() {
  try {
    const tabs = await chrome.tabs.query({});
    const httpTabs = tabs.filter((t) => /^https?:\/\//i.test(t.url || ''));
    const restricted = tabs.length - httpTabs.length;
    setBallStatus(
      `共 ${tabs.length} 个标签页，其中 ${httpTabs.length} 个是 http(s)（可注入），` +
      `${restricted} 个受限页面（chrome:// 、应用商店、file:// 等无法注入）。`,
    );
  } catch (e) {
    setBallStatus('检查失败: ' + e.message, 'err');
  }
}

$('injectBall').onclick = async () => {
  setBallStatus('正在补注入…');
  try {
    const res = await msg({ type: 'INJECT_BALL_ALL' });
    setBallStatus(`已为 ${res.injected} 个标签页补注入悬浮球。若仍看不到，请刷新页面。`, 'ok');
  } catch (e) {
    setBallStatus('补注入失败: ' + e.message, 'err');
  }
};

/* 打开即扫当前页 */
window.addEventListener('load', () => { scan('current'); checkBall(); });
