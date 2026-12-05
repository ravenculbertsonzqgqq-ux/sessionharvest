#!/usr/bin/env node
/**
 * 云浏览器「本地/云端 API」→「打开环境 → 拿到 CDP 调试地址」桥接器
 * ---------------------------------------------------------------------------
 * 用法:
 *   node vendor/open.mjs --vendor bitbrowser --id <窗口ID>
 *   node vendor/open.mjs --vendor adspower   --id <user_id>
 *   node vendor/open.mjs --vendor bitbrowser-cloud --id <窗口ID>
 *
 * 环境变量:
 *   BITBROWSER_API_TOKEN   比特浏览器开放平台 API Key (云端 API 用)
 *   ADSPOWER_API_KEY       AdsPower Local API Key
 *   BITBROWSER_API         比特本地 API 地址，默认 http://127.0.0.1:54345
 *   ADSPOWER_API           AdsPower Local API 地址，默认 http://local.adspower.net:50325
 *
 * 输出: JSON { ok, cdp, vendor, raw }
 *   cdp 可直接喂给 cdp/dump.mjs
 */

const args = process.argv.slice(2);
const get = (n, d) => {
  const i = args.indexOf('--' + n);
  return i > -1 ? args[i + 1] : d;
};
const VENDOR = (get('vendor', 'bitbrowser') || '').toLowerCase();
const ID = get('id');
if (!ID) {
  console.error('用法: node vendor/open.mjs --vendor <bitbrowser|adspower|bitbrowser-cloud> --id <环境ID>');
  process.exit(1);
}

async function jsonFetch(url, opts = {}) {
  const res = await fetch(url, opts);
  const text = await res.text();
  let body;
  try { body = JSON.parse(text); } catch { body = text; }
  return { status: res.status, body };
}

function pickCdp(body) {
  const d = body?.data || {};
  const candidates = [
    d.ws,
    d.http,
    d.ws?.puppeteer,
    d.ws?.selenium,
    d.debug_port ? `http://127.0.0.1:${d.debug_port}` : null,
    d.debugPort ? `http://127.0.0.1:${d.debugPort}` : null,
  ].filter(Boolean);
  return candidates[0] || null;
}

async function main() {
  let url;
  let opts = { headers: { 'Content-Type': 'application/json' } };
  let label = VENDOR;

  if (VENDOR === 'bitbrowser' || VENDOR === 'bitbrowser-local') {
    const base = process.env.BITBROWSER_API || 'http://127.0.0.1:54345';
    url = `${base}/browser/open`;
    opts.method = 'POST';
    opts.body = JSON.stringify({ id: ID });
    label = `比特浏览器本地 API (${base})`;
  } else if (VENDOR === 'bitbrowser-cloud') {
    const base = process.env.BITBROWSER_CLOUD_API || 'https://api.bitbrowser.net';
    const token = process.env.BITBROWSER_API_TOKEN;
    if (!token) throw new Error('缺少环境变量 BITBROWSER_API_TOKEN（比特开放平台 API Key）');
    url = `${base}/browser/open`;
    opts.method = 'POST';
    opts.headers = { ...opts.headers, token };
    opts.body = JSON.stringify({ id: ID });
    label = `比特浏览器开放平台 (${base})`;
  } else if (VENDOR === 'adspower') {
    const base = process.env.ADSPOWER_API || 'http://local.adspower.net:50325';
    const key = process.env.ADSPOWER_API_KEY;
    url = `${base}/api/v1/browser/start?user_id=${encodeURIComponent(ID)}`;
    opts.method = 'GET';
    if (key) opts.headers = { ...opts.headers, Authorization: `Bearer ${key}` };
    label = `AdsPower Local API (${base})`;
  } else {
    throw new Error(`未知 vendor: ${VENDOR}`);
  }

  const { status, body } = await jsonFetch(url, opts);
  if (status >= 400) throw new Error(`HTTP ${status}: ${JSON.stringify(body).slice(0, 400)}`);
  if (body && body.success === false) throw new Error(`接口返回失败: ${body.msg || JSON.stringify(body).slice(0, 300)}`);
  if (body && typeof body.code === 'number' && body.code !== 0) throw new Error(`接口返回失败(code=${body.code}): ${body.msg}`);

  const cdp = pickCdp(body);
  console.log(JSON.stringify({ ok: !!cdp, vendor: label, cdp, raw: body }, null, 2));
  if (!cdp) {
    console.error('\n提示: 没解析出调试地址，请直接看 raw 里的 ws / http / debug_port 字段。');
    process.exit(2);
  }
}

main().catch((e) => {
  console.error('失败:', e.message);
  process.exit(1);
});
