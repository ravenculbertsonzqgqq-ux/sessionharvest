import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { startFixture } from './helpers.mjs';

const { proc: server, url } = await startFixture();
const PORT = 9300 + Math.floor(Math.random() * 400);

const browser = await chromium.launch({
  headless: true,
  args: [`--remote-debugging-port=${PORT}`, '--remote-allow-origins=*'],
});
const ctx = await browser.newContext();
const p1 = await ctx.newPage();
await p1.goto(url + '/a');
const p2 = await ctx.newPage();
await p2.goto(url + '/b');
await sleep(1500);

console.log('--- 运行 dump.mjs ---');
const out = spawn(
  'node',
  ['--experimental-websocket', 'cdp/dump.mjs', String(PORT), '--capture', '3', '--reload', '--out', '/tmp/tokens.json'],
  { stdio: 'inherit' }
);
await new Promise((r) => out.on('exit', r));

await browser.close();
server.kill();
