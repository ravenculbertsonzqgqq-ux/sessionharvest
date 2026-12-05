import { chromium } from 'playwright';
import { setTimeout as sleep } from 'node:timers/promises';

const SITE = process.argv[2] || 'https://ravenculbertsonzqgqq-ux.github.io/sessionharvest/';
const OUT = process.argv[3] || '/home/user/cloud-browser-token-kit/preview-web-collector.png';

const browser = await chromium.launch({ headless: true, args: ['--disable-popup-blocking'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
await page.goto(new URL('web-collector.html', SITE).href, { waitUntil: 'domcontentloaded' });
await sleep(1200);

/* 生成指令（让截图里能看到真实产物） */
await page.click('#wc-gen-instructions');
await page.waitForFunction(() => /javascript:/.test(document.getElementById('wc-instructions').innerText), null, { timeout: 15000 });
await sleep(400);

/* 再喂一条样例结果，让「采集结果」区也有内容 */
await page.evaluate(() => {
  const env = {
    source: 'sessionharvest-inline',
    data: {
      url: 'https://admin.example.com/app', title: '示例后台', origin: 'https://admin.example.com',
      localStorage: { access_token: 'LS_ACCESS_TOKEN_123' },
      sessionStorage: { refresh_token: 'SS_REFRESH_TOKEN_456' },
      cookie: 'visible_token=VISIBLE_TOKEN_xyz', cookies: { visible_token: 'VISIBLE_TOKEN_xyz' },
      indexedDB: [{ name: 'app-db', version: 1, stores: [{ name: 'tokens', count: 1, records: [{ id: 1, access_token: 'IDB_TOKEN_789' }] }] }],
      hitCount: 4,
    },
  };
  window.SHWebCollector.state.envelope = env;
  window.SHWebCollector.state.model = window.SHFormats.normalize(env.data);
  window.SHWebCollector.renderEnvelope(env);
});
await sleep(600);

await page.screenshot({ path: OUT, fullPage: false });
console.log('screenshot →', OUT);
await browser.close();
