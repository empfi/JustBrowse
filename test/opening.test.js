const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), http = require('node:http');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('opening a slow page shows a message, never an empty black page', { timeout: 60000 }, async (t) => {
  const site = http.createServer((req, res) => setTimeout(() => {
    if (req.url === '/gone') return req.socket.destroy();
    res.setHeader('content-type', 'text/html');
    res.end(req.url === '/empty' ? '<title>Empty</title><body style="background:#0a0">' : '<title>Slow</title><body style="background:#fff"><h1>Slow');
  }, 1200)).listen(0, '127.0.0.1');
  const probe = http.createServer().listen(0, '127.0.0.1');
  await Promise.all([once(site, 'listening'), once(probe, 'listening')]);
  const PORT = probe.address().port, base = 'http://127.0.0.1:' + site.address().port;
  probe.close();
  const DATA_DIR = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'opening-'));
  const server = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), env: { ...process.env, PORT, DATA_DIR, ALLOW_LOCAL_NETWORK: '1' } });
  await once(server.stdout, 'data');
  const b = await (await import('puppeteer')).launch();
  t.after(async () => { await b.close(); server.kill(); site.closeAllConnections(); site.close(); });
  const p = await b.newPage(), errors = [];
  p.setDefaultTimeout(9000);
  p.on('pageerror', (e) => errors.push(e.message));
  await p.setViewport({ width: 1280, height: 800 });
  await p.goto('http://localhost:' + PORT);
  await p.evaluate(() => { localStorage.pb_adblock = '0'; });
  await p.type('#password', 'test-pass-123');
  await p.keyboard.press('Enter');
  await p.waitForSelector('#hq', { visible: true });
  // Notes what a person would see: an overlay, or the colour of the picture.
  await p.evaluate(() => {
    window.seen = [];
    const c = document.querySelector('#screen'), shown = (q) => { const e = document.querySelector(q); return e && e.offsetParent; };
    setInterval(() => {
      if (!c.offsetParent) return;
      const v = shown('#status') ? 'status' : shown('#opening') ? 'opening' : shown('#failed') ? 'failed' : shown('#newtab') ? 'newtab' : [...c.getContext('2d').getImageData(c.width >> 1, c.height >> 1, 1, 1).data].slice(0, 3).map((n) => Math.round(n / 10) * 10).join();
      if (v !== seen.at(-1)) seen.push(v);
    }, 10);
  });
  const during = async (act, last) => {
    await p.evaluate(() => { seen.length = 0; });
    await act();
    try { await p.waitForFunction((x) => seen.at(-1) === x, {}, last); } catch (e) { throw new Error('wanted ' + last + ', saw ' + (await p.evaluate(() => seen.join(' > ') + ' | ' + JSON.stringify(tabs)))); }
    await wait(300);
    return p.evaluate(() => seen.slice());
  };
  const clean = (list) => assert.ok(!list.some((c) => /^\d/.test(c) && c.split(',').every((n) => +n < 40)), list.join(' > '));

  await p.type('#hq', base + '/slow');
  let s = await during(() => p.keyboard.press('Enter'), '260,260,260');
  clean(s); assert.ok(s.includes('opening'), s.join(' > '));

  s = await during(async () => { await p.evaluate((url) => send({ type: 'tab-new', url }), base + '/empty'); }, '0,170,0');
  clean(s); assert.ok(s.includes('opening'), s.join(' > ')); // this one never draws any content

  await p.evaluate(() => send({ type: 'tab-new' }));
  await p.waitForFunction(() => seen.at(-1) === 'newtab');
  s = await during(() => p.evaluate((u) => navigate(u), base + '/slow'), '260,260,260');
  clean(s); assert.ok(s.includes('opening'), s.join(' > '));

  s = await during(() => p.evaluate((url) => send({ type: 'tab-new', url }), base + '/gone'), 'failed');
  clean(s);

  // Coming back to a paused session: its last picture stays until the page is there.
  const id = await p.evaluate(() => { send({ type: 'tab-close', id: activeId }); return sid; });
  await p.waitForFunction(() => seen.at(-1) === '260,260,260');
  await wait(600);
  await p.evaluate((id) => api('/sessions/' + id + '/pause', { method: 'POST' }), id);
  await p.waitForSelector(`[data-f="${id}"]`, { visible: true });
  await wait(1000);
  s = await during(async () => { await p.click(`[data-f="${id}"]`); await wait(2500); }, '260,260,260');
  clean(s);
  assert.deepEqual(errors, []);
});
