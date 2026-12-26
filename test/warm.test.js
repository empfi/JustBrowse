const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), http = require('node:http');
const { once } = require('node:events');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('a session that starts from the ready browser is as private as a fresh one', { timeout: 60000 }, async (t) => {
  process.env.DATA_DIR = fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'warm-'));
  process.env.ALLOW_LOCAL_NETWORK = '1';
  const S = require('../lib/sessions');
  const viaProxy = [];
  const site = http.createServer((req, res) => { res.setHeader('content-type', 'text/html'); res.end('<title>Site</title>'); }).listen(0, '127.0.0.1');
  const upstream = http.createServer((req, res) => { viaProxy.push(req.url); res.setHeader('content-type', 'text/html'); res.end('<title>Proxied</title>'); }).listen(0, '127.0.0.1');
  await Promise.all([once(site, 'listening'), once(upstream, 'listening')]);
  const interval = global.setInterval;
  global.setInterval = (...a) => interval(...a).unref();
  try { await S.init({ key: null }); } finally { global.setInterval = interval; }
  t.after(async () => { await S.shutdown(); for (const x of [site, upstream]) { x.closeAllConnections(); x.close(); } });
  const url = 'http://127.0.0.1:' + site.address().port + '/';
  const start = async (o) => { const t0 = Date.now(); const s = await S.createSession({ url, owner: 'fixture', adblock: false, ...o }); s.took = Date.now() - t0; await s.active.page.waitForFunction(() => document.title.length > 0); return s; };

  S.keepWarm(0, false);
  await wait(1500);
  const a = await start();
  t.diagnostic('ready browser: ' + a.took + ' ms');
  assert.equal(a.tabs.length, 1);
  assert.equal((await a.context.pages()).length, 1); // the prepared page is used, not left behind
  await a.active.page.evaluate(() => { document.cookie = 'who=a'; localStorage.who = 'a'; });

  await wait(3500); // the next one gets ready by itself
  const b = await start({ proxy: 'http://127.0.0.1:' + upstream.address().port });
  assert.notEqual(a.browser, b.browser);
  assert.notEqual(a.proxy, b.proxy);
  assert.equal(await b.active.page.title(), 'Proxied');
  assert.ok(viaProxy.length > 0);
  assert.deepEqual(await b.active.page.evaluate(() => [document.cookie, localStorage.who ?? null]), ['', null]);
  assert.equal(await a.active.page.title(), 'Site');

  // Asking for the blocker while the ready browser has none must not give an unfiltered session.
  await wait(3500);
  const c = await start({ adblock: true });
  assert.ok(c.adblock && c.ubol);

  // Two at once, with nothing ready: both work and don't share.
  const [d, e] = await Promise.all([start(), start()]);
  assert.notEqual(d.browser, e.browser);

  // The ready browser dies before anyone needs it.
  S.keepWarm(0, false);
  await wait(3500);
  const dead = S.spareBrowser();
  assert.ok(dead);
  dead.process().kill();
  await wait(500);
  const g = await start();
  assert.equal(await g.active.page.title(), 'Site');
});
