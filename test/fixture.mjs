import http from 'node:http';

const JWT = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6ImRlbW8ifQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';

const boot = `
  localStorage.setItem('access_token', '${JWT}');
  localStorage.setItem('refresh_token', 'rt-9f8e7d6c5b4a-abcdefghijklmnop');
  localStorage.setItem('theme', 'dark');
  sessionStorage.setItem('csrfToken', 'csrf-12345');
  document.cookie = 'sid=cookie-value-xyz; path=/';
  console.log('hello from console', { token: '${JWT}' });
  fetch('/api/me').then(r=>r.json()).then(d=>console.log('profile loaded', d));
  fetch('/api/login', {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({u:'alice',p:'x'})}).then(r=>r.json()).then(d=>console.log('login ok', d));
  (async () => {
    try {
      const req = indexedDB.open('demo-db', 1);
      req.onupgradeneeded = (e) => { const db = e.target.result; db.createObjectStore('tokens', {keyPath:'id'}); db.createObjectStore('prefs'); };
      req.onsuccess = (e) => {
        const db = e.target.result;
        const tx = db.transaction('tokens','readwrite');
        const st = tx.objectStore('tokens');
        st.put({id:1, name:'alice', secret:'sk_live_abcdef123456'});
        st.put({id:2, name:'bob'});
      };
    } catch(e) { console.log('idb fail', e); }
    try { const c = await caches.open('v1'); await c.put('/cached', new Response('hi')); } catch(e) {}
  })();
`;

const html = `<!doctype html><html><head><meta charset="utf-8"><title>Demo Site A</title></head>
<body><h1>Demo A</h1><script>${boot}</script></body></html>`;

const html2 = `<!doctype html><html><head><meta charset="utf-8"><title>Demo Site B</title></head>
<body><h1>Demo B</h1><script>
  localStorage.setItem('user_token', '${JWT}');
  sessionStorage.setItem('authorization', 'Bearer abcdefghijklmnopqrstuvwxyz');
</script></body></html>`;

const server = http.createServer((req, res) => {
  if (req.url.startsWith('/api/me')) {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 1, name: 'demo', apiKey: 'ak_live_1234567890', nested: { sessionSecret: 'ss-abcdef' } }));
    return;
  }
  if (req.url.startsWith('/api/login')) {
    res.writeHead(200, {
      'content-type': 'application/json',
      'set-cookie': ['session=hv-abc123; HttpOnly; Path=/', 'refresh_cookie=rc-xyz789; Path=/'],
    });
    res.end(JSON.stringify({ access_token: 'at-server-9999', refresh_token: 'rt-server-8888', expires_in: 3600 }));
    return;
  }
  const headers = {
    'content-type': 'text/html; charset=utf-8',
  };
  // 只有 /a（模拟“登录后落地页”）才下发会话 Cookie，且值带时间戳，
  // 这样迁移测试才能区分“恢复写入的” 和 “页面自己下发的”
  if (req.url === '/a' || req.url === '/') {
    headers['set-cookie'] = [
      `session=hv-${Date.now()}; HttpOnly; Path=/`,
      'refresh_cookie=rc-xyz789; Path=/',
    ];
  }
  res.writeHead(200, headers);
  res.end(req.url === '/b' ? html2 : html);
});

server.listen(0, '127.0.0.1', () => {
  const port = server.address().port;
  console.log(`FIXTURE_PORT=${port}`);
  console.log(`fixture on http://127.0.0.1:${port}`);
});
