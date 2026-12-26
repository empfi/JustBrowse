const http = require('http');
const path = require('path');
const crypto = require('crypto');
const fs = require('fs');
const { pipeline } = require('stream/promises');
const { Transform } = require('stream');
const express = require('express');
const { WebSocketServer } = require('ws');
const { Vault, Limiter } = require('./lib/vault');
const S = require('./lib/sessions');
const { getBlocker } = require('./lib/adblock');
const share = require('./lib/share');

const PORT = process.env.PORT || 3000;
const MAX_UPLOAD = parseInt(process.env.MAX_UPLOAD_MB || '1024', 10) * 1048576;
const vault = new Vault(S.DATA_DIR);
const limiter = new Limiter();
vault.onOpen = () => {
  S.loadPersisted();
  const last = [...S.sessions.values()].sort((a, b) => b.lastActive - a.lastActive)[0];
  S.keepWarm(0, last ? last.adblock : true);
};

const app = express();
app.disable('x-powered-by');
// Set TRUST_PROXY=1 behind a reverse proxy or tunnel, so failed logins are counted per visitor and not for everyone at once.
if (process.env.TRUST_PROXY) app.set('trust proxy', /^\d+$/.test(process.env.TRUST_PROXY) ? +process.env.TRUST_PROXY : process.env.TRUST_PROXY);

/* ------------------------------------------------------------------ auth */
const parseCookies = (h = '') => Object.fromEntries(h.split(';').map((c) => c.trim().split(/=(.*)/s).slice(0, 2)).filter((a) => a[0]));
const uidFrom = (req) => { const u = parseCookies(req.headers.cookie).pb_uid; return /^[a-f0-9]{32}$/.test(u || '') ? u : null; };
const tokenFrom = (req) => parseCookies(req.headers.cookie).pb_auth;
const sameOrigin = (req) => { // browsers always say where a request comes from; other sites get nothing
  const o = req.headers.origin;
  if (!o) return true;
  try { const h = new URL(o).host; return h === req.headers.host || h === req.headers['x-forwarded-host']; } catch { return false; }
};
const isLoopback = (req) => /^(::1|127\.|::ffff:127\.)/.test(req.socket.remoteAddress || '')
  && !['x-forwarded-for', 'x-real-ip', 'forwarded', 'cf-connecting-ip'].some((h) => req.headers[h]);
const cookie = (req, name, value, age) => {
  const secure = req.secure || req.headers['x-forwarded-proto'] === 'https';
  return `${name}=${value}; Path=/; Max-Age=${age}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
};

app.use((req, res, next) => {
  res.set({
    'Content-Security-Policy': "default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; connect-src 'self' ws: wss:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
  });
  if (req.method !== 'GET' && req.method !== 'HEAD' && !sameOrigin(req)) return res.status(403).json({ error: 'Wrong origin' });
  next();
});

const asset = (dir) => express.static(path.join(__dirname, dir), { maxAge: '30d', dotfiles: 'allow' });
app.use('/vendor/geist', asset('node_modules/@fontsource-variable/geist/files'));
app.use('/vendor/phosphor', asset('node_modules/@phosphor-icons/web/src'));
const page = (f) => (req, res) => res.set('Cache-Control', 'no-cache').sendFile(f, { root: path.join(__dirname, 'public') });
app.get('/style.css', page('style.css'));
app.get('/login.js', page('login.js'));
app.get('/login', (req, res, next) => (vault.check(tokenFrom(req)) ? res.redirect('/') : page('login.html')(req, res, next)));
// The page for guests. It holds nothing private: the invite is checked when it connects, and the owner lets people in.
app.get('/watch', page('watch.html'));
for (const f of ['watch.js', 'picture.js', 'cursors.js', 'glow.js', 'audio.js']) app.get('/' + f, page(f));
app.get('/api/auth', (req, res) => res.json({ setup: vault.needsSetup, code: vault.needsSetup && !isLoopback(req) }));

let loginChain = Promise.resolve(); // password checks are slow on purpose; do them one at a time
app.post('/api/login', express.json({ limit: '4kb' }), (req, res) => {
  const { password, code } = req.body || {};
  if (typeof password !== 'string' || !password || password.length > 500) return res.status(400).json({ error: 'Enter your password.' });
  const refuse = () => {
    const wait = limiter.wait(req.ip);
    if (wait) res.status(429).json({ error: `Too many attempts. Try again in ${wait < 90 ? wait + ' seconds' : Math.ceil(wait / 60) + ' minutes'}.` });
    return wait;
  };
  if (refuse()) return;
  loginChain = loginChain.then(async () => {
    if (refuse()) return;
    let token = null;
    limiter.attempt(req.ip);
    if (vault.needsSetup) {
      if (!isLoopback(req) && String(code || '').replace(/\s/g, '') !== vault.setupCode) return res.status(403).json({ error: 'That setup code is not right. It is printed where the server was started.' });
      limiter.ok(req.ip);
      if (password.length < 8) return res.status(400).json({ error: 'Use at least 8 characters.' });
      await vault.create(password);
      token = vault.issue();
    } else token = await vault.login(password);
    if (!token) return res.status(401).json({ error: 'That password is not right.' });
    limiter.ok(req.ip);
    res.append('Set-Cookie', cookie(req, 'pb_auth', token, 30 * 86400));
    if (!uidFrom(req)) res.append('Set-Cookie', cookie(req, 'pb_uid', crypto.randomBytes(16).toString('hex'), 31536000));
    res.json({ ok: true });
  }).catch((e) => { console.log('Login error:', e.message); if (!res.headersSent) res.status(500).json({ error: 'Something went wrong. Try again.' }); });
});

app.use((req, res, next) => {
  if (!vault.check(tokenFrom(req))) return req.path.startsWith('/api/') ? res.status(401).json({ error: 'Please log in again.' }) : res.redirect('/login');
  // Each browser has its own anonymous id. Sessions belong to it and are invisible to everyone else.
  let uid = uidFrom(req);
  if (!uid) { uid = crypto.randomBytes(16).toString('hex'); res.append('Set-Cookie', cookie(req, 'pb_uid', uid, 31536000)); }
  req.uid = uid;
  next();
});
app.post('/api/logout', (req, res) => {
  const token = tokenFrom(req);
  vault.revoke(token);
  for (const ws of wss.clients) if (ws.token === token) ws.close(4001);
  res.append('Set-Cookie', cookie(req, 'pb_auth', '', 0));
  res.json({ ok: true });
});
app.use(express.static(path.join(__dirname, 'public'), { dotfiles: 'allow', setHeaders: (res) => res.set('Cache-Control', 'no-cache') }));

/* ----------------------------------------------- search preferences */
const USERS = path.join(S.DATA_DIR, 'users');
fs.mkdirSync(USERS, { recursive: true });
const users = new Map();
function user(uid) {
  let u = users.get(uid);
  if (!u) {
    u = { engine: 'duckduckgo' };
    const f = path.join(USERS, uid);
    if (fs.existsSync(f)) { try { Object.assign(u, JSON.parse(vault.decrypt(fs.readFileSync(f), uid).toString())); } catch (e) { console.log('Could not read preferences:', e.message); } }
    users.set(uid, u);
  }
  return u;
}
app.get('/api/me', (req, res) => res.json({ engine: user(req.uid).engine }));
app.put('/api/me', express.json({ limit: '1mb' }), async (req, res) => {
  const u = user(req.uid), b = req.body || {};
  if (S.ENGINES[b.engine]) u.engine = b.engine;
  try { await S.writeEncrypted(path.join(USERS, req.uid), JSON.stringify(u), req.uid); } catch { return res.status(500).json({ error: 'Could not save that.' }); }
  res.json({ engine: u.engine });
});

/* -------------------------------------------------------------- sessions */
const json = express.json({ limit: '20kb' });
const wrap = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((e) => {
  if (!e.status) console.log('Request failed:', e.message);
  if (!res.headersSent) res.status(e.status || 500).json({ error: e.status ? e.message : 'Something went wrong on the server.' });
});
app.param('id', (req, res, next, id) => {
  const s = S.sessions.get(id);
  if (!s || s.owner !== req.uid) return res.status(404).json({ error: 'No such session' });
  req.s = s;
  next();
});

app.get('/api/sessions', (req, res) => {
  S.keepWarm();
  res.json([...S.sessions.values()].filter((s) => s.owner === req.uid).map((s) => {
    const t = s.active || {};
    return { id: s.id, url: t.url || '', title: t.title || '', name: s.name, color: s.color, proxy: s.proxyUrl, tabs: s.tabs.length, live: s.live, saved: s.saved, guests: s.guests.size, created: s.created, lastActive: s.lastActive, thumb: s.lastWrite, pic: !!s.lastFrame || s.hasThumb };
  }));
});
app.post('/api/sessions', json, wrap(async (req, res) => {
  const s = await S.createSession({ ...(req.body || {}), engine: user(req.uid).engine, owner: req.uid });
  res.json({ id: s.id, adblock: s.adblock });
}));
app.delete('/api/sessions/:id', (req, res) => { S.closeSession(req.s); res.json({ ok: true }); });
app.patch('/api/sessions/:id', json, wrap(async (req, res) => {
  S.setInfo(req.s, req.body || {});
  await S.persist(req.s, true);
  res.json({ ok: true });
}));
app.post('/api/sessions/:id/save', json, wrap(async (req, res) => {
  const s = req.s;
  s.saved = !!(req.body && req.body.saved);
  s.idleSince = Date.now();
  S.broadcast(s, S.infoMessage(s));
  if (s.live) await S.snapshot(s);
  await S.persist(s, true);
  res.json({ saved: s.saved });
}));
app.post('/api/sessions/:id/pause', wrap(async (req, res) => {
  req.s.saved = true; // pausing means you want it back later
  if (req.s.resuming) await req.s.resuming.catch(() => {});
  await S.suspendSession(req.s, true);
  await S.persist(req.s, true);
  res.json({ ok: true });
}));
app.get('/api/sessions/:id/history', (req, res) => res.json([...req.s.history].reverse()));
app.get('/api/sessions/:id/thumb', wrap(async (req, res) => {
  res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' });
  try { res.send(await S.thumb(req.s)); } catch { res.status(404).end(); }
}));
const sendIcon = (res, icon) => {
  if (!icon) return res.status(404).set('Cache-Control', 'no-store').end();
  res.set({ 'Content-Type': icon.type, 'Cache-Control': 'private, max-age=3600', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" }).send(icon.buf);
};
app.get('/api/sessions/:id/icon/:tab', (req, res) => sendIcon(res, (req.s.tabs.find((x) => x.id === req.params.tab) || {}).icon));
app.get('/api/sessions/:id/site-icon/:site', wrap(async (req, res) => sendIcon(res, await S.siteIcon(req.s, req.params.site))));
app.get('/api/sessions/:id/files/:file', (req, res) => {
  const d = req.s.downloads.get(req.params.file);
  if (!d || d.state !== 'completed') return res.status(404).json({ error: 'That file is no longer available.' });
  res.set({ 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' });
  res.download(d.file, d.name, { dotfiles: 'allow' }, (e) => { if (e && !res.headersSent) res.status(404).end(); });
});
app.post('/api/sessions/:id/upload', wrap(async (req, res) => {
  const s = req.s;
  if (!s.live) throw S.httpError(409, 'The session is not running.');
  const id = crypto.randomUUID();
  const dir = path.join(S.FILES_DIR, s.id, 'up-' + id);
  await fs.promises.mkdir(dir, { recursive: true });
  const file = path.join(dir, S.safeName(req.query.name));
  let n = 0;
  const limit = new Transform({ transform(c, e, cb) { n += c.length; cb(n > MAX_UPLOAD ? S.httpError(413, 'That file is too large.') : null, c); } });
  try { await pipeline(req, limit, fs.createWriteStream(file)); } catch (e) { fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {}); throw e; }
  s.uploads.set(id, file);
  res.json({ id });
}));
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

/* ------------------------------------------------------------- websocket */
const server = http.createServer(app);
server.requestTimeout = 0; // big uploads on slow lines
const wss = new WebSocketServer({ noServer: true, maxPayload: 2_000_000 }); // no compression: lowest latency

server.on('upgrade', (req, socket, head) => {
  socket.on('error', () => {});
  const guest = new URL(req.url, 'http://x').pathname === '/watch';
  if (!sameOrigin(req) || (!guest && !vault.check(tokenFrom(req)))) { socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n'); return; }
  socket.setNoDelay(true);
  wss.handleUpgrade(req, socket, head, (ws) => (guest ? onGuest(ws, req) : wss.emit('connection', ws, req)));
});

function track(ws, q) { // what pacing the picture needs to know about a viewer
  Object.assign(ws, { acks: q.get('acks') === '1', sent: [], sentTotal: 0, room: 2, took: 0, rtt: 0, stale: false, isAlive: true });
  ws.on('error', () => {});
  ws.on('pong', (d) => { ws.isAlive = true; if (d.length) S.onPong(ws, +d); });
  ws.ping(String(Date.now()));
}

function onGuest(ws, req) {
  const q = new URL(req.url, 'http://x').searchParams;
  track(ws, q);
  const s = share.join(q.get('t'), q.get('name'), q.get('pass'), ws);
  if (!s) return ws.close();
  ws.on('message', async (raw, isBinary) => {
    if (isBinary || s.closed || !s.live || raw.length > 250_000) return;
    let m;
    try { m = JSON.parse(raw.toString()); } catch { return; }
    if (!m || typeof m !== 'object') return;
    if (m.type === 'seen') return S.onPictureSeen(s, ws, m.n);
    if (!share.fromGuest(s, ws, m)) return;
    try { await S.handleMessage(s, ws, m); } catch (e) { console.log('Message failed:', m.type, e.message); }
  });
  ws.on('close', () => share.leave(s, ws));
}

wss.on('connection', async (ws, req) => {
  const send = (o) => ws.readyState === 1 && ws.send(JSON.stringify(o));
  const q = new URL(req.url, 'http://x').searchParams;
  const s = S.sessions.get(q.get('s'));
  const uid = uidFrom(req);
  track(ws, q);
  if (!s || s.owner !== uid) { send({ type: 'gone' }); return ws.close(); }
  ws.token = tokenFrom(req);
  s.releaseInput = S.releaseInput;
  s.showTo = (g) => { if (s.lastFrame) S.sendPicture(s, g, S.FRAME, s.lastFrame); };
  s.clients.add(ws);
  if (s.clients.size === 1) share.away(s, false);
  s.lastActive = Date.now();
  if (!s.live) send({ type: 'status', message: 'Restoring session' });
  const ready = S.resumeSession(s);

  ws.on('message', async (raw, isBinary) => {
    if (isBinary || s.closed) return;
    try { await ready; } catch { return; }
    if (!s.live) return;
    let m;
    try { m = JSON.parse(raw.toString()); } catch { return; }
    if (!m || typeof m !== 'object') return;
    if (m.type === 'rtc') return require('./lib/rtc').signal(s, ws, m, () => {
      if (s.lastFrame) S.sendPicture(s, ws, S.FRAME, s.lastFrame);
    });
    if (m.type === 'link-peek') return require('./lib/linkPeek')(s, ws, m);
    if (m.type === 'preview') return require('./lib/preview')(s, ws, m);
    if (m.type !== 'seen') s.lastActive = Date.now();
    if (share.fromOwner(s, ws, m)) return;
    try { await S.handleMessage(s, ws, m, user(uid).engine); } catch (e) { console.log('Message failed:', m.type, e.message); }
  });
  ws.on('close', () => {
    ws.rtc?.close();
    ws.cancelPeek?.();
    s.clients.delete(ws);
    s.lastActive = s.idleSince = Date.now();
    s.buttons = 0;
    if (!s.clients.size) share.away(s, true);
    if (!s.clients.size && s.live && !s.suspending) { S.stopScreencast(s); S.clientsGone(s); S.snapshot(s).catch(() => {}); } // nobody watching
  });

  try { await ready; } catch (e) {
    s.clients.delete(ws);
    if (!e.status) console.log('Could not start session:', e.message);
    send({ type: 'error', message: e.status ? e.message : 'The session could not be started.' });
    return ws.close();
  }
  if (s.closed || ws.readyState !== 1) return;
  send({ type: 'ready', adblock: s.adblock, ubol: !!s.ubol, blocked: s.blocked });
  send(S.infoMessage(s));
  send(S.tabsMessage(s));
  send(share.ownerState(s));
  send({ type: 'downloads', items: S.downloadList(s) });
  S.pendingPrompts(s, send);
  if (s.lastFrame) S.sendPicture(s, ws, S.FRAME, s.lastFrame);
  S.startScreencast(s);
  S.scheduleSharpen(s);
});

setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 25000);

/* ----------------------------------------------------------------- start */
(async () => {
  await S.init(vault); // before unlocking: that is when saved sessions are read
  if (process.env.PASSWORD) await vault.useEnv(process.env.PASSWORD, process.env.OLD_PASSWORD);
  server.listen(Number(PORT), process.env.HOST || undefined, () => {
    console.log(`Private Browser running on http://${process.env.HOST || 'localhost'}:${PORT}`);
    if (vault.needsSetup) console.log(`First start: open it on this computer to choose a password. From another device you also need this setup code: ${vault.setupCode}`);
    if (S.ALLOW_LOCAL) console.log('WARNING: ALLOW_LOCAL_NETWORK is on. Sessions can reach this machine and your local network.');
    if (process.env.NO_SANDBOX === '1') console.log('WARNING: NO_SANDBOX is on. A malicious page has an easier path to this machine.');
    console.log(`Session data is stored encrypted in ${S.DATA_DIR}`);
    getBlocker().catch(() => {}); // warm up the filter lists in the background
  });
})().catch((e) => { console.error(e.message); process.exit(1); });

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  setTimeout(() => process.exit(0), 8000);
  try { await S.shutdown(); } catch {}
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
