// Watch together: guests join one session through a link, after its owner lets them in.
// Guests are kept apart from the owner's own connections (s.guests, not s.clients), so everything meant for the
// owner (downloads, clipboard, dialogs, full addresses, proxy) stays with the owner unless it is sent here.
const crypto = require('crypto');
const dgram = require('dgram');

const MAX_GUESTS = 8, MAX_WAITING = 8;
const COLORS = ['#f0924c', '#5a9cf5', '#e277b8', '#4fc978', '#b78bf5', '#e6c14a', '#4cc9d6', '#f0616d'];
const byToken = new Map(); // invite -> session
const rand = (n) => crypto.randomBytes(n).toString('hex');
const tell = (ws, o) => { if (ws.readyState === 1) ws.send(JSON.stringify(o)); };
const cast = (list, o, except) => { const m = JSON.stringify(o); for (const ws of list) if (ws !== except && ws.readyState === 1) ws.send(m); };
const frac = (n) => (Number.isFinite(n) ? Math.round(Math.min(1, Math.max(0, n)) * 1e4) / 1e4 : 0);

let lan = '';
function findLan() { // which address this computer uses on its network; connecting a UDP socket sends nothing
  try {
    const u = dgram.createSocket('udp4');
    const end = () => { try { u.close(); } catch {} };
    u.on('error', end);
    u.connect(53, '192.0.2.1', () => { try { lan = u.address().address; } catch {} end(); });
  } catch {}
}

findLan();

const person = (ws) => ({ id: ws.gid, name: ws.name, color: ws.color, wants: ws.wants });
const ownerState = (s) => (s.share
  ? { type: 'share', on: true, token: s.share.token, lan, driver: s.share.driver ? s.share.driver.gid : null, guests: [...s.guests].map(person), waiting: [...s.share.waiting].map(person) }
  : { type: 'share', on: false, guests: [], waiting: [], driver: null });
const pageState = (s) => {
  const t = s.active || {};
  let host = '';
  try { host = new URL(t.url).host.replace(/^www\./, ''); } catch {}
  return { type: 'page', title: t.title || '', host, loading: !!t.loading, blank: !host, w: s.vp.width, h: s.vp.height }; // never the full address: it can hold private tokens
};
function sync(s) {
  cast(s.clients, ownerState(s));
  if (!s.share) return;
  const list = [...s.guests].map(person);
  cast(s.guests, { type: 'people', list, driver: s.share.driver ? s.share.driver.gid : null });
}

function start(s) {
  if (!s.share) {
    s.share = { token: rand(16), passes: new Map(), waiting: new Set(), driver: null, count: 0 };
    byToken.set(s.share.token, s);
    findLan(); // for next time, in case the network has changed
  }
  sync(s);
}
function stop(s) {
  if (!s.share) return;
  const all = [...s.guests, ...s.share.waiting];
  byToken.delete(s.share.token);
  setDriver(s, null);
  s.share = null;
  s.guests.clear();
  for (const ws of all) { tell(ws, { type: 'ended' }); ws.close(); }
  sync(s);
}
function setDriver(s, ws) {
  if (!s.share || s.share.driver === ws) return;
  if (s.share.driver && s.releaseInput) s.releaseInput(s); // nothing stays pressed when control changes hands
  s.share.driver = ws;
  if (ws) ws.wants = false;
}

function letIn(s, ws, who) {
  const sh = s.share;
  sh.waiting.delete(ws);
  if (s.guests.size >= MAX_GUESTS) { tell(ws, { type: 'full' }); return ws.close(); }
  let pass = [...sh.passes].find(([, p]) => p === who);
  if (!pass) { pass = [rand(16), who = { gid: ws.gid, name: ws.name, color: COLORS[sh.count++ % COLORS.length] }]; sh.passes.set(...pass); }
  for (const old of s.guests) if (old.gid === who.gid) { leave(s, old); old.close(); } // the same guest, reconnecting
  Object.assign(ws, { gid: who.gid, name: who.name, color: who.color });
  s.guests.add(ws);
  tell(ws, { type: 'in', id: ws.gid, pass: pass[0], color: ws.color });
  tell(ws, pageState(s));
  tell(ws, { type: 'away', on: !s.clients.size });
  sync(s);
  if (s.clients.size) s.showTo(ws);
}

// A new guest connection. Returns false when the invite is not (or no longer) good.
function join(token, name, pass, ws) {
  const s = typeof token === 'string' && byToken.get(token);
  if (!s || s.closed || !s.share) { tell(ws, { type: 'ended' }); return null; }
  Object.assign(ws, { guest: true, gid: rand(4), wants: false, color: '',
    name: String(name || '').replace(/[\p{C}\p{Zl}\p{Zp}]/gu, '').trim().slice(0, 24) || 'Guest' });
  const known = s.share.passes.get(pass);
  if (known) { letIn(s, ws, known); return s; }
  if (s.share.waiting.size >= MAX_WAITING) { tell(ws, { type: 'full' }); return null; }
  s.share.waiting.add(ws);
  tell(ws, { type: 'waiting' });
  sync(s);
  return s;
}
function leave(s, ws) {
  if (!s.share) return;
  const was = s.guests.delete(ws) || s.share.waiting.delete(ws);
  if (s.share.driver === ws) setDriver(s, null);
  if (was) { cast([...s.clients, ...s.guests], { type: 'ptr-gone', id: ws.gid }); sync(s); }
}

// Everyone sees where the others point. About 30 times a second is enough for that.
function pointer(s, ws, m) {
  if (!s.share || !s.guests.size) return;
  ws.ptr = { type: 'ptr', id: ws.gid || 'owner', x: frac(m.x / s.vp.width), y: frac(m.y / s.vp.height) };
  if (ws.ptrTimer) return;
  const out = () => { const p = ws.ptr; ws.ptr = null; if (p && s.share) cast([...s.clients, ...s.guests], p, ws); };
  out();
  ws.ptrTimer = setTimeout(() => { ws.ptrTimer = null; if (ws.ptr) out(); }, 33);
}

// Messages from the owner that are about sharing. Returns true when handled here.
function fromOwner(s, ws, m) {
  if (m.type === 'mm') { pointer(s, ws, m); return !!(s.share && s.share.driver); } // two mice would fight; clicks still work
  if (!/^share/.test(m.type)) return false;
  if (m.type === 'share') { if (m.on) start(s); else stop(s); return true; }
  if (!s.share) return true;
  const wait = [...s.share.waiting].find((g) => g.gid === m.id), g = [...s.guests].find((x) => x.gid === m.id);
  if (m.type === 'share-admit' && wait) {
    if (m.ok) letIn(s, wait);
    else { s.share.waiting.delete(wait); tell(wait, { type: 'declined' }); wait.close(); }
  } else if (m.type === 'share-control') {
    if (g && !m.on) g.wants = false;
    if (g && m.on) setDriver(s, g); else setDriver(s, null);
  } else if (m.type === 'share-kick' && g) {
    for (const [k, p] of s.share.passes) if (p.gid === g.gid) s.share.passes.delete(k);
    leave(s, g); tell(g, { type: 'declined' }); g.close();
  }
  sync(s);
  return true;
}

const DRIVE = new Set(['mm', 'md', 'mu', 'wh', 'kd', 'ku', 'text', 'paste', 'back', 'forward', 'reload', 'stop']);
// Returns true when the message may act on the page.
function fromGuest(s, ws, m) {
  if (!s.share || !s.guests.has(ws) || !s.clients.size) return false; // nothing happens while the owner is away
  const drives = s.share.driver === ws;
  if (m.type === 'mm') pointer(s, ws, m);
  else if (m.type === 'tap') {
    if (Date.now() - (ws.tapped || 0) > 120) { ws.tapped = Date.now(); cast([...s.clients, ...s.guests], { type: 'tap', id: ws.gid, x: frac(m.x / s.vp.width), y: frac(m.y / s.vp.height) }); }
  } else if (m.type === 'ask' && !drives && !ws.wants) { ws.wants = true; sync(s); }
  else if (m.type === 'release') { ws.wants = false; if (drives) setDriver(s, null); sync(s); }
  return drives && DRIVE.has(m.type);
}
const away = (s, on) => { if (on && s.share) setDriver(s, null); cast(s.guests, { type: 'away', on }); sync(s); };

module.exports = { start, stop, join, leave, fromOwner, fromGuest, away, ownerState, pageState, cast };
