const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), http = require('node:http');
const { once } = require('node:events');
const { spawn, execFileSync } = require('node:child_process');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, fn, ms = 15000) => { for (const end = Date.now() + ms; Date.now() < end; await wait(150)) { const v = await fn(); if (v) return v; } assert.fail('Timed out: ' + what); };

let hasFfmpeg = true;
try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); } catch { hasFfmpeg = false; }

async function fixture(t) {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'position-'));
  const file = path.join(dir, 'clip.webm');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=s=320x180:r=5:d=120', '-c:v', 'libvpx', '-g', '5', '-deadline', 'realtime', '-cpu-used', '8', file]);
  const clip = fs.readFileSync(file);
  const video = '<video src="/clip.webm" width="640" controls muted></video>';
  const pages = {
    '/direct': `<title>Direct</title>${video}<div id=late></div><script>setTimeout(()=>late.style.height='4000px',900)</script>`,
    '/framed': '<title>Framed</title><iframe src="/inner" width=700 height=420></iframe>',
    '/inner': video,
    '/click': `<title>Click</title><button id=go style="width:300px;height:200px" onclick='this.outerHTML=${JSON.stringify(video)}'>Play</button>`,
    '/loop': `<title>Loop</title>${video.replace('muted', 'muted loop')}`,
  };
  const site = http.createServer((req, res) => {
    if (req.url === '/clip.webm') {
      const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || ''), from = m ? +m[1] : 0, to = m && m[2] ? +m[2] : clip.length - 1;
      res.writeHead(m ? 206 : 200, { 'content-type': 'video/webm', 'accept-ranges': 'bytes', 'content-length': to - from + 1, ...(m && { 'content-range': `bytes ${from}-${to}/${clip.length}` }) });
      return res.end(clip.subarray(from, to + 1));
    }
    res.setHeader('content-type', 'text/html');
    res.end(pages[req.url] || '');
  }).listen(0, '127.0.0.1');
  await once(site, 'listening');
  t.after(() => { site.closeAllConnections(); site.close(); });
  return { dir, base: 'http://127.0.0.1:' + site.address().port };
}
const opts = { skip: !hasFfmpeg && 'needs ffmpeg', timeout: 110000 };
const state = () => { const v = document.querySelector('video'); return v && { t: v.currentTime, rate: v.playbackRate, vol: v.volume, y: scrollY }; };
const put = async (f, time) => { await f.waitForFunction(() => document.querySelector('video')?.readyState > 0); await f.evaluate((time) => { const v = document.querySelector('video'); v.currentTime = time; v.playbackRate = 1.5; v.volume = 0.4; }, time); };

test('pausing and resuming a session', opts, async (t) => {
  const { dir, base } = await fixture(t);
  process.env.DATA_DIR = dir; process.env.ALLOW_LOCAL_NETWORK = '1';
  const S = require('../lib/sessions');
  const interval = global.setInterval;
  global.setInterval = (...a) => interval(...a).unref();
  try { await S.init({ key: null }); } finally { global.setInterval = interval; }
  t.after(() => S.shutdown());
  const run = async (url, before) => {
    const s = await S.createSession({ url: base + url, owner: 'fixture', adblock: false });
    await until('load', () => s.active.url === base + url && s.active.title && !s.active.loading);
    await before(s.active.page);
    await S.suspendSession(s, true);
    const said = [];
    const viewer = { readyState: 1, bufferedAmount: 0, send: (m) => { if (typeof m === 'string') said.push(JSON.parse(m)); }, ping() {}, close() {} };
    const back = () => { s.clients.add(viewer); return S.resumeSession(s); }; // pausing sends every viewer away
    await back();
    return { s, back, resumed: () => said.find((m) => m.type === 'resumed'), page: () => s.active.page };
  };
  const frame = (page) => until('inner frame', () => page.frames().find((f) => f.url().endsWith('/inner')));

  await Promise.all([
    t.test('direct video, late growing page, start over', async () => {
      const r = await run('/direct', async (p) => { await put(p, 63); await p.waitForFunction(() => document.body.scrollHeight > 3000); await p.evaluate(() => scrollTo(0, 1800)); });
      assert.ok(Math.abs((await until('resumed', r.resumed)).time - 63) < 1);
      const v = await until('scroll', async () => { const v = await r.page().evaluate(state); return v && v.y === 1800 && v; });
      assert.ok(Math.abs(v.t - 63) < 1); assert.equal(v.rate, 1.5); assert.equal(v.vol, 0.4);
      await S.handleMessage(r.s, null, { type: 'start-over', id: r.s.active.id });
      assert.ok((await r.page().evaluate(state)).t < 1);
    }),
    t.test('video inside a frame', async () => {
      const r = await run('/framed', async (p) => put(await frame(p), 41));
      await until('resumed', r.resumed);
      assert.ok(Math.abs((await (await frame(r.page())).evaluate(state)).t - 41) < 1);
    }),
    t.test('click to play, paused again before it was ever played', async () => {
      const r = await run('/click', async (p) => { await p.click('#go'); await put(p, 77); });
      await until('page', () => r.page() && r.s.active.title === 'Click' && !r.s.active.restoring);
      await S.suspendSession(r.s, true);
      await r.back();
      await until('page', () => r.page() && r.s.active.title === 'Click' && !r.s.active.loading);
      await wait(1500);
      assert.equal(r.resumed(), undefined);
      await r.page().click('#go');
      await until('resumed', r.resumed);
      assert.ok(Math.abs((await r.page().evaluate(state)).t - 77) < 1);
    }),
    t.test('a looping background video is left alone', async () => {
      const r = await run('/loop', (p) => put(p, 30));
      await until('video', () => r.page().evaluate(state).catch(() => null));
      await wait(2000);
      assert.equal(r.resumed(), undefined);
    }),
  ]);
});

test('the server is killed and the user comes back', opts, async (t) => {
  const { dir, base } = await fixture(t);
  const probe = http.createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const PORT = probe.address().port;
  probe.close();
  let server;
  const start = async () => {
    server = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'), env: { ...process.env, PORT, DATA_DIR: dir, ALLOW_LOCAL_NETWORK: '1' } });
    server.stderr.on('data', (d) => t.diagnostic(String(d)));
    await until('server', () => fetch('http://localhost:' + PORT + '/login').then((r) => r.ok, () => false));
  };
  await start();
  const b = await (await import('puppeteer')).launch();
  t.after(async () => { await b.close(); server.kill(); });
  const p = await b.newPage(), errors = [];
  p.setDefaultTimeout(20000);
  p.on('pageerror', (e) => errors.push(e.message));
  await p.setViewport({ width: 1280, height: 800 });
  const login = async () => { await p.waitForSelector('#password'); await p.type('#password', 'test-pass-123'); await p.keyboard.press('Enter'); };
  await p.goto('http://localhost:' + PORT);
  await p.evaluate(() => { localStorage.pb_adblock = '0'; });
  await login();
  await p.waitForSelector('#hq', { visible: true });
  await p.type('#hq', base + '/click');
  await p.keyboard.press('Enter');
  await p.waitForFunction(() => tab()?.title === 'Click' && !tab().loading);
  await wait(1000);
  await p.mouse.click(150, 200); // Play
  await wait(1500);
  await p.mouse.click(340, 250); // start the film
  await wait(12000);
  await p.evaluate(() => setSaved(sid, true));
  server.kill('SIGKILL');
  await once(server, 'exit');
  await start();
  await p.reload();
  if (await p.$('#password')) await login();
  await p.waitForFunction(() => tab()?.title === 'Click' && !tab().loading);
  await wait(1500);
  // The saved title shows before the page itself is there, so click until it reacts.
  const label = await until('resume message', async () => {
    await p.mouse.click(150, 200);
    await wait(1200);
    return p.evaluate(() => [...document.querySelectorAll('.toast')].find((x) => /Resumed at \d+:\d\d/.test(x.textContent))?.textContent);
  }, 20000);
  t.diagnostic(label);
  if (process.env.RESUME_SHOT) await p.screenshot({ path: process.env.RESUME_SHOT });
  await p.evaluate(() => [...document.querySelectorAll('.toast button')].find((x) => x.textContent === 'Start over').click());
  await p.waitForFunction(() => ![...document.querySelectorAll('.toast')].some((x) => /Resumed/.test(x.textContent)));
  assert.deepEqual(errors, []);
});
