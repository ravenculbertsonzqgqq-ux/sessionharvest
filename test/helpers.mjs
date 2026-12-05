import { spawn } from 'node:child_process';

/** 启动本地 fixture 站点，端口随机分配，避免端口冲突 */
export function startFixture() {
  const proc = spawn('node', ['test/fixture.mjs'], { stdio: ['ignore', 'pipe', 'pipe'] });
  return new Promise((resolve, reject) => {
    let buf = '';
    const onData = (d) => {
      buf += String(d);
      const m = buf.match(/FIXTURE_PORT=(\d+)/);
      if (m) resolve({ proc, port: Number(m[1]), url: `http://127.0.0.1:${m[1]}` });
    };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    proc.on('exit', (c) => reject(new Error('fixture 启动失败: ' + buf)));
    setTimeout(() => reject(new Error('fixture 启动超时')), 10000);
  });
}

/** 执行一条命令并返回合并输出 */
export function runCmd(args, opts = {}) {
  return new Promise((res, rej) => {
    const p = spawn('node', args, { stdio: ['ignore', 'pipe', 'pipe'], ...opts });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    p.on('exit', (c) => (c === 0 ? res(out) : rej(new Error(out))));
  });
}
