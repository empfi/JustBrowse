// Sessions: one isolated browser context each, with real tabs, stored encrypted on disk.
const path = require('path');
const crypto = require('crypto');
const fs = require('fs');
const puppeteer = require('puppeteer');
const { getBlocker, onBlocked, wouldBlock, listsReady } = require('./adblock');
const { who } = require('./trackers');
const share = require('./share');
const { createProxy, parseProxy } = require('./proxy');
const position = require('./position');
const page$ = require('./injected');

const env = process.env;
const MAX_SESSIONS = parseInt(env.MAX_SESSIONS || '8', 10); // running at once, per browser
const MAX_TOTAL = parseInt(env.MAX_TOTAL || '40', 10); // running at once, whole server
const IDLE_MINUTES = parseInt(env.IDLE_MINUTES || '30', 10);
const MAX_DOWNLOAD = parseInt(env.MAX_DOWNLOAD_MB || '2048', 10) * 1048576;
let ubolWarned = false;
function warnUbolOnce(msg) { if (ubolWarned) return; ubolWarned = true; console.warn('uBlock Origin Lite unavailable:', msg); }
const ALLOW_LOCAL = env.ALLOW_LOCAL_NETWORK === '1';
const MAX_STORED = 60; // per browser, including paused sessions
const MAX_TABS = 30;
const COLORS = ['', 'red', 'orange', 'yellow', 'green', 'blue', 'pink'];
const DATA_DIR = path.resolve(env.DATA_DIR || path.join(__dirname, '..', 'data'));
const SESS_DIR = path.join(DATA_DIR, 'sessions');
const FILES_DIR = path.join(DATA_DIR, 'files'); // downloads and uploads of running sessions, never kept
fs.mkdirSync(SESS_DIR, { recursive: true });

const FRAME = Buffer.from([1]), SHARP = Buffer.from([3]);
const sessions = new Map();
let vault = null;

const ENGINES = {
  duckduckgo: { home: 'https://duckduckgo.com/', q: 'https://duckduckgo.com/?q=' },
  google: { home: 'https://www.google.com/', q: 'https://www.google.com/search?q=' },
  bing: { home: 'https://www.bing.com/', q: 'https://www.bing.com/search?q=' },
  brave: { home: 'https://search.brave.com/', q: 'https://search.brave.com/search?q=' },
  startpage: { home: 'https://www.startpage.com/', q: 'https://www.startpage.com/sp/search?query=' },
  ecosia: { home: 'https://www.ecosia.org/', q: 'https://www.ecosia.org/search?q=' },
};

const within = (p, ms, fallback) => {
  let t;
  return Promise.race([Promise.resolve(p).catch(() => fallback), new Promise((r) => { t = setTimeout(r, ms, fallback); })]).finally(() => clearTimeout(t));
};
const isBlank = (u) => !u || /^about:/.test(u);
const isWeb = (u) => /^https?:\/\//i.test(u || '');
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^\[|\]$/g, ''); } catch { return ''; } };
const httpError = (status, msg) => Object.assign(new Error(msg), { status });

function normalizeUrl(input, engine) {
  input = String(input || '').trim().slice(0, 8000);
  if (!input) return 'about:blank';
  if (/^https?:\/\//i.test(input) || /^about:blank$/i.test(input)) return input;
  if (/^(localhost|(\d{1,3}\.){3}\d{1,3}|\[[\da-f:]+\])(:\d+)?([/?#]\S*)?$/i.test(input)) return 'http://' + input;
  if (/^[\p{L}\p{N}_-]+(\.[\p{L}\p{N}_-]+)*\.\p{L}[\p{L}\p{N}-]+(:\d+)?([/?#]\S*)?$/iu.test(input)) return 'https://' + input;
  return (ENGINES[engine] || ENGINES.duckduckgo).q + encodeURIComponent(input);
}

function normVp(v = {}) {
  const clamp = (n, lo, hi, d) => (Number.isFinite(+n) ? Math.max(lo, Math.min(hi, Math.round(+n))) : d);
  return {
    width: clamp(v.width, 200, 3840, 1280), height: clamp(v.height, 200, 3840, 720),
    mobile: !!v.mobile, dpr: Math.max(1, Math.min(3, Number(v.dpr) || 1)),
  };
}

/* --------------------------------------------------------------- browser */
const UA = {};
const ubol = require('./ubol');
const connections = new WeakMap();
const owners = new WeakMap(); // browser -> the session using it

// Extension settings and DNR rules belong to a Chrome profile, not to a tab.
async function launchBrowser() {
  return puppeteer.launch({
      pipe: true, enableExtensions: true,
      headless: true,
      defaultViewport: null,
      executablePath: env.CHROME_PATH || undefined,
      handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false, // we save the sessions first
      args: [
        // Chrome's sandbox stays on. Only containers that can't support it should set NO_SANDBOX=1.
        ...(env.NO_SANDBOX === '1' ? ['--no-sandbox', '--disable-setuid-sandbox'] : []),
        '--disable-dev-shm-usage',
        '--autoplay-policy=no-user-gesture-required',
        '--disable-blink-features=AutomationControlled',
        '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
        '--disable-quic', '--webrtc-ip-handling-policy=disable_non_proxied_udp', // nothing may go around the session's proxy
        // GPU rendering is worth about 20% on heavy pages; set GPU=0 if it misbehaves on your machine.
        ...(env.GPU === '0' ? ['--disable-gpu'] : ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-gpu-rasterization', '--enable-zero-copy',
          ...(process.platform === 'win32' ? ['--use-angle=d3d11'] : [])]),
      ],
    }).then(async (b) => {
      const full = await b.userAgent();
      const ver = (full.match(/Chrome\/([\d.]+)/) || [])[1] || '150.0.0.0';
      const major = ver.split('.')[0];
      const fullVer = (await b.version()).split('/')[1] || ver;
      const brands = (v) => [{ brand: 'Chromium', version: v }, { brand: 'Google Chrome', version: v }, { brand: 'Not_A Brand', version: v === major ? '24' : '24.0.0.0' }];
      const meta = { brands: brands(major), fullVersionList: brands(fullVer), fullVersion: fullVer, bitness: '64', wow64: false };
      const os = { win32: ['Windows', '15.0.0'], darwin: ['macOS', '15.0.0'] }[process.platform] || ['Linux', ''];
      UA.desktop = { userAgent: full.replace('HeadlessChrome', 'Chrome'), userAgentMetadata: { ...meta, platform: os[0], platformVersion: os[1], architecture: process.arch.startsWith('arm') ? 'arm' : 'x86', model: '', mobile: false } };
      UA.mobile = {
        userAgent: `Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Mobile Safari/537.36`,
        userAgentMetadata: { ...meta, platform: 'Android', platformVersion: '14.0.0', architecture: '', bitness: '', model: 'Pixel 8', mobile: true },
      };
      b.on('disconnected', () => {
        const s = owners.get(b);
        if (s && s.browser === b) { console.log('Chrome stopped unexpectedly. The session starts again when it is opened.'); markDead(s); }
        if (spare && spare.browser === b) dropSpare();
      });
      const browserCdp = await b.target().createCDPSession();
      connections.set(b, browserCdp);
      browserCdp.on('Browser.downloadWillBegin', onDownloadBegin);
      browserCdp.on('Browser.downloadProgress', onDownloadProgress);
      return b;
    });
}

// Everything slow about starting a session, none of it specific to one: Chrome, an isolated context behind its own
// proxy, the ad blocker and an empty page.
const inTime = (p, ms, what) => { // like within(), but being late is an error
  let t;
  return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(new Error(what + ' took too long')), ms); })]).finally(() => clearTimeout(t));
};
const closeBrowser = (b) => inTime(b.close(), 5000, 'Closing Chrome').catch(() => { try { b.process().kill(); } catch {} });
async function makeBrowser(adblock) {
  let browser, proxy;
  try {
    [browser, proxy] = await Promise.all([launchBrowser(), createProxy({ allowLocal: ALLOW_LOCAL })]);
    // isolated: own cookies, storage, cache. "<-loopback>" sends even localhost through the proxy, which refuses it.
    const context = await inTime(browser.createBrowserContext({ proxyServer: `http://127.0.0.1:${proxy.port}`, proxyBypassList: ['<-loopback>'] }), 8000, 'Starting Chrome');
    const ext = adblock ? await ubol.enable(context).catch((e) => { warnUbolOnce(e.message); return null; }) : null;
    return { browser, proxy, context, ubol: ext, page: await inTime(context.newPage(), 8000, 'Opening a page') };
  } catch (e) { if (proxy) proxy.close(); if (browser) closeBrowser(browser); throw e; }
}

// One of those is kept ready while someone is around, so sessions open at once. It has never been used by anyone,
// and each one serves a single session.
const WARM = env.WARM_BROWSER !== '0', WARM_MINUTES = 10;
let spare = null, spareTimer = null, spareAdblock = true, lastUse = 0, spareFailed = 0, ending = false;
function keepWarm(delay = 0, adblock = spareAdblock) {
  lastUse = Date.now();
  spareAdblock = adblock;
  if (!WARM || ending || spare || spareTimer || Date.now() - spareFailed < 60000) return;
  spareTimer = setTimeout(() => {
    spareTimer = null;
    const me = spare = { adblock: spareAdblock, browser: null, ready: makeBrowser(spareAdblock) };
    me.ready.then((v) => { me.browser = v.browser; }, () => { spareFailed = Date.now(); if (spare === me) spare = null; });
  }, delay);
  spareTimer.unref();
}
function dropSpare() {
  clearTimeout(spareTimer); spareTimer = null;
  const me = spare;
  spare = null;
  return me ? me.ready.then((v) => { v.proxy.close(); return closeBrowser(v.browser); }).catch(() => {}) : Promise.resolve();
}
async function takeBrowser(adblock) {
  if (spare && spare.adblock !== adblock) dropSpare();
  const me = spare;
  spare = null;
  if (me) {
    // Half ready still beats starting over. Asking for its version shows that it is really still there.
    const v = await within(me.ready, 6000, null);
    if (v && v.browser.connected && await within(v.browser.version(), 1000, null)) return v;
    me.ready.then((x) => { x.proxy.close(); closeBrowser(x.browser); }, () => {});
  }
  return makeBrowser(adblock).catch(() => makeBrowser(adblock)); // a Chrome that got stuck gets a second chance
}
const bcdp = (context, m, p) => connections.get(context.browser()).send(m, p);

async function setCookies(context, cookies) {
  try { await bcdp(context, 'Storage.setCookies', { cookies, browserContextId: context.id }); } catch {
    for (const c of cookies) await bcdp(context, 'Storage.setCookies', { cookies: [c], browserContextId: context.id }).catch(() => {});
  }
}
const slimCookie = (c) => {
  const o = { name: c.name, value: c.value, domain: c.domain, path: c.path, secure: c.secure, httpOnly: c.httpOnly };
  if (c.sameSite) o.sameSite = c.sameSite;
  if (!c.session && c.expires > 0) o.expires = c.expires;
  if (c.priority) o.priority = c.priority;
  return o;
};

/* -------------------------------------------------------------- messages */
function broadcast(s, obj) {
  const msg = JSON.stringify(obj);
  for (const ws of s.clients) if (ws.readyState === 1) ws.send(msg);
  if (obj.type === 'cursor' || obj.type === 'editing') share.cast(s.guests, obj); // all that guests get from here
}
const viewers = (s) => (s.guests.size && s.clients.size ? [...s.clients, ...s.guests] : s.clients); // guests see nothing while the owner is away
function broadcastBin(s, msg, limit) {
  for (const ws of viewers(s)) {
    if (ws.readyState !== 1) continue;
    if (ws.bufferedAmount < limit) ws.send(msg); else ws.stale = true;
  }
}
const tabInfo = (t) => ({ id: t.id, url: t.url, title: t.title, icon: t.icon ? t.icon.v : 0, loading: t.loading, fresh: !!t.fresh, error: t.error, zoom: t.zoom });
const tabsMessage = (s) => ({ type: 'tabs', active: s.active ? s.active.id : null, tabs: s.tabs.map(tabInfo) });
function sendTabs(s) {
  if (s.tabsTimer) return;
  s.tabsTimer = setTimeout(() => { s.tabsTimer = null; broadcast(s, tabsMessage(s)); if (s.guests.size) share.cast(s.guests, share.pageState(s)); }, 25);
}
const infoMessage = (s) => ({ type: 'info', name: s.name, color: s.color, proxy: s.proxyUrl, saved: s.saved });
const notice = (s, message, ok) => broadcast(s, { type: 'notice', message, ok: !!ok });

/* ------------------------------------------------------------ ad blocker */
const pageSession = new WeakMap(); // Page -> session (to attribute blocked requests)
onBlocked((page, req) => { const s = pageSession.get(page); if (s) { bumpBlocked(s); noteTracker(s, page, req, true); } });
// What X-ray shows: per page, who was called and how often.
function noteTracker(s, page, req, blocked) {
  const t = s.tabs.find((x) => x.page === page);
  if (!t || !req.hostname) return;
  let e = t.trackers.get(req.hostname);
  if (!e) { if (t.trackers.size >= 300) return; t.trackers.set(req.hostname, (e = { domain: req.domain, blocked: 0, through: 0 })); }
  e[blocked ? 'blocked' : 'through']++;
}
async function xray(s) {
  const t = s.active, out = { type: 'xray', boxes: [], marks: [], who: [], adblock: s.adblock, ready: !!s.ubol || listsReady() };
  if (!t || !t.page || !isWeb(t.url)) return out;
  const r = await within(t.page.evaluate(page$.xray), 2500, null);
  if (s.active !== t) return out;
  const site = hostOf(t.url).split('.').slice(-2).join('.');
  const groups = new Map();
  for (const [host, e] of t.trackers) {
    const w = who(host, e.domain, site), g = groups.get(w.name) || { ...w, blocked: 0, through: 0 };
    g.blocked += e.blocked; g.through += e.through;
    groups.set(w.name, g);
  }
  out.who = [...groups.values()].sort((a, b) => b.blocked + b.through - a.blocked - a.through).slice(0, 80);
  // The page produced these numbers, so they are checked like any other input.
  const box = (a) => (Array.isArray(a) && a.length === 4 && a.every((n) => Number.isFinite(n) && n >= 0 && n <= 1) ? a.map((n) => Math.round(n * 1e4) / 1e4) : null);
  if (r && Array.isArray(r.boxes)) for (const b of r.boxes.slice(0, 240)) { const x = Array.isArray(b) && box(b.slice(0, 4)); if (x) out.boxes.push([...x, Math.min(4, Math.max(1, b[4] | 0)), Number.isFinite(b[5]) ? Math.min(0.5, Math.max(0, b[5])) : 0]); }
  if (r && Array.isArray(r.marks)) {
    for (const m of r.marks.slice(0, 600)) {
      if (out.marks.length >= 24 || !Array.isArray(m)) continue;
      const x = box(m.slice(1, 5)), host = hostOf(String(m[0])), e = t.trackers.get(host);
      if (!x || (m[0] && !e)) continue;
      // The site's own pictures are not trackers, and a picture that is there was not stopped.
      if (e && (e.domain === site || (m[5] && !e.through))) continue;
      if (out.marks.some((o) => Math.abs(o.box[0] - x[0]) + Math.abs(o.box[1] - x[1]) < 0.01)) continue;
      out.marks.push({ box: x, name: m[0] ? who(host, e.domain, site).name : 'Ad space', through: e ? !e.blocked : !s.adblock });
    }
  }
  return out;
}
function bumpBlocked(s) {
  s.blocked++;
  if (!s.blockedTimer) s.blockedTimer = setTimeout(() => { s.blockedTimer = null; broadcast(s, { type: 'blocked', blocked: s.blocked }); }, 400);
}
async function applyAdblock(s, page) {
  try {
    const b = await getBlocker();
    if (s.adblock) await b.enableBlockingInPage(page);
    else if (b.isBlockingEnabled(page)) await b.disableBlockingInPage(page);
  } catch {}
}
async function setAbFlag(s, page) {
  try {
    if (page.__pbAbId) await page.removeScriptToEvaluateOnNewDocument(page.__pbAbId);
    page.__pbAbId = (await page.evaluateOnNewDocument(page$.setBlocking, s.adblock, !!s.ubol)).identifier;
    await within(Promise.all(page.frames().map((f) => f.evaluate(page$.setBlocking, s.adblock, !!s.ubol).catch(() => {}))), 2000);
  } catch {}
}
async function enableBlocker(s) {
  s.fallback = false;
  try {
    const existing = s.disabledExtension;
    s.disabledExtension = null;
    s.ubol = await ubol.enable(s.context, existing);
    return true;
  } catch (err) {
    warnUbolOnce(err.message);
    s.fallback = await getBlocker().then(() => true, () => false);
    return s.fallback;
  }
}
async function setAdblock(s, on) {
  if (s.adblock === on) return;
  if (on && !(await enableBlocker(s))) {
    notice(s, 'No ad blocker available.');
    return;
  }
  if (!on && s.ubol) {
    await ubol.configure(s.context, s.ubol, false); s.disabledExtension = s.ubol;
    s.ubol = null;
  }
  s.adblock = on; s.blocked = 0;
  for (const t of s.tabs) if (t.page) { await setAbFlag(s, t.page); if (s.fallback) await applyAdblock(s, t.page); }
  broadcast(s, { type: 'adblock', on, ubol: !!s.ubol, blocked: 0 });
  if (s.active && s.active.page && isWeb(s.active.url)) s.active.page.reload().catch(() => {});
}

/* ------------------------------------------------------------ persistence */
const fileFor = (id, ext = 'json') => path.join(SESS_DIR, `${id}.${ext}`);

async function writeEncrypted(file, buf, name) {
  const tmp = `${file}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  await fs.promises.writeFile(tmp, vault.encrypt(buf, name), { mode: 0o600 });
  await fs.promises.rename(tmp, file);
}

async function persist(s, force = false) {
  if (s.closed || !vault.key) return;
  const body = {
    v: 2, id: s.id, owner: s.owner, name: s.name, color: s.color, proxy: s.proxyUrl, created: s.created, saved: s.saved, adblock: s.adblock, vp: s.vp,
    tabs: s.tabs.map((t) => ({ url: t.error ? t.error.url : t.url, title: t.title, back: t.savedBack, zoom: t.zoom, position: t.position })),
    active: Math.max(0, s.tabs.indexOf(s.active)), history: s.history, storage: s.storage, cookies: s.cookies,
  };
  const json = JSON.stringify(body);
  const now = Date.now();
  if (json !== s.lastJson || force || now - s.lastWrite > 60000) {
    s.lastJson = json; s.lastWrite = now;
    try {
      await writeEncrypted(fileFor(s.id), JSON.stringify({ ...body, lastActive: s.lastActive }), s.id);
      if (s.closed) fs.promises.unlink(fileFor(s.id)).catch(() => {});
    } catch (e) { s.lastJson = ''; console.log('Could not save session:', e.message); }
  }
  if (s.iconsDirty && !s.closed) {
    s.iconsDirty = false;
    const all = [...(await iconsOf(s))].map(([h, i]) => [h, i.type, i.buf.toString('base64')]);
    await writeEncrypted(fileFor(s.id, 'icons'), JSON.stringify(all), s.id + '.icons').catch(() => { s.iconsDirty = true; });
    if (s.closed) fs.promises.unlink(fileFor(s.id, 'icons')).catch(() => {});
  }
  if (s.lastFrame && s.lastFrame !== s.thumbWritten && !s.closed) {
    s.thumbWritten = s.lastFrame; s.hasThumb = true;
    await writeEncrypted(fileFor(s.id, 'jpg'), s.lastFrame, s.id + '.jpg').catch(() => {});
    if (s.closed) fs.promises.unlink(fileFor(s.id, 'jpg')).catch(() => {});
  }
}

async function thumb(s) {
  if (s.lastFrame) return s.lastFrame;
  return vault.decrypt(await fs.promises.readFile(fileFor(s.id, 'jpg')), s.id + '.jpg');
}

// Read the live browser state into the session object, then write it to disk.
// A light snapshot skips the page-side reads, which would run in the page's main thread while someone is using it.
async function snapshot(s, light = false) {
  if (!s.live || s.closed || !s.context) return;
  const r = await within(bcdp(s.context, 'Storage.getCookies', { browserContextId: s.context.id }), 3000, null);
  if (r) s.cookies = r.cookies.map(slimCookie);
  if (!light) await Promise.all(s.tabs.map(async (t) => {
    if (!t.page || t.dialog) return;
    await within(position.capture(t), 1500, null);
    if (!t.page) return;
    const st = await within(t.page.evaluate(page$.captureStorage), 2000, null);
    if (st && st.origin && st.origin !== 'null' && !(s.restoreData && st.origin in s.restoreData)) {
      if (!Object.keys(st.data).length) delete s.storage[st.origin];
      else if (JSON.stringify(st.data).length < 1_000_000) s.storage[st.origin] = st.data;
    }
    const h = await within(t.aux.send('Page.getNavigationHistory'), 1000, null);
    if (h) t.savedBack = t.back.concat(h.entries.slice(0, h.currentIndex).map((e) => e.url)).filter(isWeb).slice(-50);
  }));
  await persist(s);
}

function loadPersisted() {
  let n = 0, moved = 0;
  for (const f of fs.readdirSync(SESS_DIR)) {
    const file = path.join(SESS_DIR, f);
    if (f.endsWith('.tmp')) { fs.unlink(file, () => {}); continue; }
    const m = /^([a-f0-9]{24})\.(json|jpg)$/.exec(f);
    if (!m) continue;
    try {
      const raw = fs.readFileSync(file);
      const name = m[2] === 'jpg' ? m[1] + '.jpg' : m[1];
      const plain = vault.decrypt(raw, name);
      if (m[2] === 'json') {
        const d = JSON.parse(plain.toString('utf8'));
        if (d.id !== m[1] || !/^[a-f0-9]{32}$/.test(d.owner || '')) continue;
        sessions.set(d.id, makeSession(d));
        sessions.get(d.id).hasThumb = fs.existsSync(fileFor(d.id, 'jpg'));
        n++;
      }
      if (!vault.isEncrypted(raw)) { // saved by an older version: encrypt it now
        fs.writeFileSync(file + '.tmp', vault.encrypt(plain, name));
        fs.renameSync(file + '.tmp', file);
        moved++;
      }
    } catch (e) { console.log(`Could not read ${f}:`, e.message); }
  }
  if (n) console.log(`Restored ${n} session(s) from disk (they start when you open them)`);
  if (moved) console.log(`Encrypted ${moved} file(s) saved by an older version`);
}

/* -------------------------------------------------------------- sessions */
function makeTab(f = {}) {
  return {
    id: crypto.randomBytes(5).toString('hex'), page: null, aux: null, url: f.url || '', title: f.title || '', icon: null, iconUrl: '',
    loading: false, error: null, opener: null, zoom: Math.min(3, Math.max(0.3, +f.zoom || 1)), mobile: undefined,
    position: f.position || null, awaiting: null, restoring: false, restart: null, savingPosition: null, fresh: false, revealing: false, freshTimer: null, back: f.back || [], fwd: [], savedBack: f.back || [], dialog: null, chooser: null, lw: 0, lh: 0, lastFail: '', trackers: new Map(),
  };
}

function makeSession(f) {
  let tabs = (f.tabs || []).map(makeTab);
  if (!tabs.length && f.url && !isBlank(f.url)) tabs = [makeTab({ url: f.url, title: f.title, back: (f.history || []).slice(0, -1).map((h) => h.url).slice(-50) })]; // v1 file
  return {
    id: f.id, owner: f.owner, name: f.name || '', color: f.color || '', proxyUrl: f.proxy || '', proxy: null,
    context: null, tabs, active: tabs[f.active || 0] || tabs[0] || null, cdp: null, live: false, resuming: null, suspending: null, chain: Promise.resolve(),
    clients: new Set(), guests: new Set(), share: null, lastFrame: null, screencasting: false, restarting: false, streamKey: '',
    created: f.created || Date.now(), lastActive: f.lastActive || Date.now(), idleSince: Date.now(),
    vp: normVp(f.vp || {}), buttons: 0, closed: false, adblock: !!f.adblock, blocked: 0, blockedTimer: null, tabsTimer: null,
    saved: !!f.saved, history: f.history || [], storage: f.storage || {}, cookies: f.cookies || [], restoreData: null, downloads: new Map(), uploads: new Map(), dlTimer: null,
    hasThumb: false, icons: null, iconsDirty: false, iconTries: new Map(), making: 0, seq: 0, sharpTimer: null, sharpBusy: false, sharpStart: 0, sharpEnd: 0, odd: null, normal: null, motionWidth: 0, level: 1, calm: 0, patience: 2, slow: 0, before: null, motion: null, sentNow: 0, nextFrame: null, sharpWait: 60, sharpSeq: -1, sharpAt: 0, held: null, lastScroll: 0, lastInput: 0, lastJson: '', lastWrite: 0, thumbWritten: null, bgClick: 0,
  };
}

const liveCount = (owner, except) => [...sessions.values()].filter((x) => x !== except && (x.live || x.resuming) && (!owner || x.owner === owner)).length;

// At the limit, pause the session you haven't looked at for longest instead of refusing.
async function makeRoom(owner, except) {
  while (liveCount(owner, except) >= MAX_SESSIONS || liveCount(null, except) >= MAX_TOTAL) {
    const old = [...sessions.values()].filter((x) => x.owner === owner && x.live && !x.clients.size && !x.resuming).sort((a, b) => a.lastActive - b.lastActive)[0];
    if (!old) throw httpError(429, 'Too many sessions are open right now. Pause one first.');
    await suspendSession(old);
    if (old.live) throw httpError(429, 'Too many sessions are open right now. Pause one first.');
  }
}

async function startContext(s) {
  const upstream = parseProxy(s.proxyUrl);
  const b = await takeBrowser(s.adblock);
  owners.set(b.browser, s);
  Object.assign(s, { browser: b.browser, proxy: b.proxy, context: b.context, ubol: b.ubol, firstPage: b.page, fallback: false });
  s.proxy.setUpstream(upstream);
  s.context.on('targetcreated', (t) => { onTarget(s, t).catch(() => {}); });
  fs.mkdirSync(path.join(FILES_DIR, s.id), { recursive: true });
  await bcdp(s.context, 'Browser.setDownloadBehavior', { behavior: 'allowAndName', browserContextId: s.context.id, downloadPath: path.join(FILES_DIR, s.id), eventsEnabled: true });
}

function stopContext(s) {
  const { context, proxy, browser } = s;
  s.browser = null; s.ubol = null; s.disabledExtension = null; s.firstPage = null;
  s.live = false; s.context = null; s.proxy = null; s.cdp = null; s.screencasting = false; s.streamKey = '';
  s.downloads.clear(); s.uploads.clear();
  for (const t of s.tabs) Object.assign(t, { page: null, aux: null, loading: false, error: null, dialog: null, chooser: null, back: t.savedBack, fwd: [], mobile: undefined });
  if (proxy) proxy.close();
  const wipe = () => fs.promises.rm(path.join(FILES_DIR, s.id), { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(() => {});
  return (context ? within(context.close(), 5000) : Promise.resolve()).then(() => browser && closeBrowser(browser)).then(wipe);
}

async function createSession({ url, adblock, owner, name, color, proxy, engine, ...vp }) {
  if ([...sessions.values()].filter((x) => x.owner === owner).length >= MAX_STORED) throw httpError(429, 'Too many stored sessions. Delete some first.');
  const s = makeSession({ id: crypto.randomBytes(12).toString('hex'), owner, vp });
  setInfo(s, { name, color, proxy });
  await makeRoom(owner);
  s.adblock = !!adblock;
  sessions.set(s.id, s);
  const target = normalizeUrl(url, engine);
  s.tabs = [makeTab({ url: isBlank(target) ? '' : target })];
  s.active = s.tabs[0];
  try { await resumeSession(s, true); } catch (e) { closeSession(s); throw e; }
  persist(s, true);
  return s;
}

// Start a stored session: fresh isolated browser context, then put its data back.
function resumeSession(s, hasRoom) {
  if (s.resuming) return s.resuming;
  if (s.live) return Promise.resolve();
  const adblock = s.adblock;
  s.resuming = (async () => {
    if (s.suspending) await s.suspending;
    if (!hasRoom) await makeRoom(s.owner, s);
    try {
      try { await startContext(s); } catch (e) { // its Chrome died while being set up: once more with a new one
        if (!s.browser || s.browser.connected || s.closed) throw e;
        await stopContext(s);
        await startContext(s);
      }
      s.live = true; s.chain = Promise.resolve(); s.buttons = 0;
      if (s.cookies.length) await setCookies(s.context, s.cookies);
      s.restoreData = Object.keys(s.storage).length ? structuredClone(s.storage) : null;
      if (s.adblock && !s.ubol) s.adblock = await enableBlocker(s);
      if (!s.tabs.length) s.tabs = [makeTab()];
      await activate(s, s.active && s.tabs.includes(s.active) ? s.active : s.tabs[0]); // other tabs load when you open them
      if (s.closed) throw httpError(410, 'That session was closed.');
    } catch (e) { stopContext(s); throw e; }
  })();
  const p = s.resuming;
  p.catch(() => {}).finally(() => { s.resuming = null; keepWarm(2000, adblock); }); // the next one, once this one is up
  return p;
}

// Free the browser but keep all data on disk.
function suspendSession(s, force = false) {
  if (s.suspending) return s.suspending;
  if (!s.live || (s.clients.size && !force)) return Promise.resolve();
  s.suspending = (async () => {
    await snapshot(s);
    if ((s.clients.size && !force) || !s.live) return; // someone came back meanwhile
    dropClients(s, { type: 'paused' });
    await stopContext(s);
    await persist(s, true);
  })().finally(() => { s.suspending = null; s.idleSince = Date.now(); });
  return s.suspending;
}

function dropClients(s, msg) {
  for (const ws of s.clients) { try { if (msg) ws.send(JSON.stringify(msg)); ws.close(); } catch {} }
  s.clients.clear();
  share.stop(s);
}

// The browser process died: sessions fall back to stored data and clients reconnect.
function markDead(s) {
  if (!s.live) return;
  stopContext(s);
  dropClients(s);
}

function closeSession(s) {
  if (s.closed) return;
  s.closed = true;
  sessions.delete(s.id);
  dropClients(s, { type: 'gone' });
  clearTimeout(s.blockedTimer); clearTimeout(s.tabsTimer); clearTimeout(s.sharpTimer); clearTimeout(s.dlTimer);
  stopContext(s); // destroys cookies, storage, cache, history, files
  for (const ext of ['json', 'jpg', 'icons']) fs.promises.unlink(fileFor(s.id, ext)).catch(() => {});
}

// Validates and applies name, colour and proxy. Throws on a bad proxy.
function setInfo(s, { name, color, proxy }) {
  if (proxy !== undefined) {
    const str = String(proxy || '').trim().slice(0, 500);
    let up;
    try { up = parseProxy(str); } catch (e) { throw httpError(400, e.message); }
    if (str !== s.proxyUrl) {
      s.proxyUrl = str;
      if (s.proxy) { s.proxy.setUpstream(up); if (s.active && s.active.page && isWeb(s.active.url)) s.active.page.reload().catch(() => {}); }
    }
  }
  if (name !== undefined) s.name = String(name || '').trim().slice(0, 60);
  if (color !== undefined && COLORS.includes(color)) s.color = color;
  broadcast(s, infoMessage(s));
}

/* ------------------------------------------------------------------ tabs */
// Tab operations run one after another per session, so quick clicks can't race each other.
function queue(s, fn) {
  s.chain = s.chain.then(() => (s.live && !s.closed ? fn() : undefined)).catch((e) => { if (s.live && !s.closed) console.log('Tab error:', e.message); });
  return s.chain;
}

function noteNav(s, tab, url) {
  if (!isWeb(url)) return;
  const last = s.history[s.history.length - 1];
  if (last && last.url === url) return;
  s.history.push({ url, title: '', t: Date.now() });
  if (s.history.length > 300) s.history.shift();
}
function setTitle(s, tab, title) {
  if (tab.error) return;
  tab.title = String(title || '').slice(0, 300);
  for (let i = s.history.length - 1; i >= 0 && i > s.history.length - 20; i--) if (s.history[i].url === tab.url) { s.history[i].title = tab.title; break; }
  sendTabs(s);
}

const installRestore = async (s, page) => { page.__pbRestoreId = (await page.evaluateOnNewDocument(page$.restoreStorage, s.restoreData)).identifier; };
// Stored localStorage is applied on the first visit of each site only (so logging out sticks).
async function restored(s, url) {
  let origin;
  try { origin = new URL(url).origin; } catch { return; }
  if (!s.restoreData || !(origin in s.restoreData)) return;
  delete s.restoreData[origin];
  if (!Object.keys(s.restoreData).length) s.restoreData = null;
  for (const t of s.tabs) {
    if (!t.page || !t.page.__pbRestoreId) continue;
    const id = t.page.__pbRestoreId;
    t.page.__pbRestoreId = null;
    await t.page.removeScriptToEvaluateOnNewDocument(id).catch(() => {});
    if (s.restoreData) await installRestore(s, t.page).catch(() => {});
  }
}

const REASONS = {
  EBLOCKED: ['Blocked for your safety', 'This address is on the server\'s own machine or local network. Sessions can\'t open those.'],
  ENOTFOUND: ['Site not found', 'No website exists at this address. Check it for typos.'],
  ECONNREFUSED: ['Connection refused', 'The site is not accepting connections.'],
  ETIMEDOUT: ['The site took too long', 'It may be down or very busy.'],
  EPROXY: ['Proxy not reachable', 'The proxy set for this session did not answer.'],
  EPROXYAUTH: ['Proxy login failed', 'Check the user name and password of this session\'s proxy.'],
  EPROXYREFUSED: ['Proxy refused the connection', 'The proxy set for this session would not connect to this site.'],
};
function describeFail(s, tab, url, code) {
  const why = s.proxy && s.proxy.reason(hostOf(url));
  const [title, text] = (/^net::ERR_(TUNNEL|EMPTY|PROXY|CONNECTION|SOCKET)/.test(code) && REASONS[why])
    || (/CERT|SSL/.test(code) ? ['Connection is not secure', 'The site\'s certificate is not valid, so the page was not loaded.'] : ['This page could not be loaded', 'The site may be down, or the connection was interrupted.']);
  return { url, title, text, code: code.replace('net::', '') || why || '' };
}

async function wire(s, tab, ses) { // extra features for a page and each of its cross-site frames
  ses.on('Fetch.requestPaused', (e) => {
    const headers = (e.responseHeaders || []).slice();
    if (!headers.some((h) => /^access-control-allow-origin$/i.test(h.name))) headers.push({ name: 'Access-Control-Allow-Origin', value: '*' });
    const plain = () => ses.send('Fetch.continueRequest', { requestId: e.requestId }).catch(() => {});
    if (!e.responseStatusCode) return plain();
    ses.send('Fetch.continueResponse', { requestId: e.requestId, responseCode: e.responseStatusCode, responseHeaders: headers }).catch(plain);
  });
  ses.on('Page.fileChooserOpened', (e) => {
    tab.chooser = { ses, node: e.backendNodeId, multiple: e.mode === 'selectMultiple' };
    if (s.active === tab) broadcast(s, { type: 'chooser', multiple: tab.chooser.multiple });
  });
  ses.on('sessionattached', (child) => { // held until we are ready, so its first requests aren't missed
    wire(s, tab, child).catch(() => {}).finally(() => child.send('Runtime.runIfWaitingForDebugger').catch(() => {}));
  });
  await Promise.all([
    ses.send('Page.enable'),
    ses.send('Fetch.enable', { patterns: [{ resourceType: 'Media', requestStage: 'Response' }] }),
    ses.send('Page.setInterceptFileChooserDialog', { enabled: true }),
    ses.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }),
  ].map((p) => p.catch(() => {})));
}

function onPageMessage(s, tab, type, a, b, c) {
  if (s.closed) return;
  if (type === 'audio') {
    if (!s.clients.size || typeof a !== 'string' || a.length > 200000) return;
    const hdr = Buffer.alloc(7); // [2][sample rate u32][source id u16]
    hdr[0] = 2;
    hdr.writeUInt32LE(Math.max(8000, Math.min(192000, b >>> 0)), 1);
    hdr.writeUInt16LE((c || 0) & 0xffff, 5);
    return broadcastBin(s, Buffer.concat([hdr, Buffer.from(a, 'base64')]), 3_000_000); // audio gets more headroom than video
  }
  if (type === 'position') {
    if (!s.live || tab.savingPosition || !tab.page) return;
    tab.savingPosition = setTimeout(async () => {
      try { await position.capture(tab); await persist(s); } catch {} finally { tab.savingPosition = null; }
    }, 1000);
    return;
  }
  if (type === 'popup') { if (s.adblock) bumpBlocked(s); return; }
  if (type === 'title') return setTitle(s, tab, a);
  if (s.active !== tab) return;
  if (type === 'editing') broadcast(s, { type: 'editing', on: !!a });
  else if (type === 'cursor' && typeof a === 'string' && /^[a-z-]{1,20}$/.test(a)) {
    const rect = Array.isArray(b) && b.length === 4 && b.every(Number.isFinite) ? b.map(v => v * tab.zoom) : null;
    broadcast(s, {type:'cursor', cursor:a, rect});
  } else if (type === 'scroll-range' && Number.isFinite(a) && Number.isFinite(b)) {
    broadcast(s, {type:'scroll-range', y:a * tab.zoom, max:b * tab.zoom});
  }
  else if (type === 'menu' && a) {
    const str = (x) => (typeof x === 'string' ? x : '');
    broadcast(s, { type: 'menu', link: isWeb(a.link) ? a.link : '', img: /^(https?|data|blob):/.test(str(a.img)) ? a.img : '', sel: str(a.sel).trim(), edit: !!a.edit });
  }
}

// A page opened by another page becomes a tab.
function adopt(s, opener, pop) {
  if (s.closed || !s.live || pageSession.has(pop)) return;
  pageSession.set(pop, s);
  if (s.tabs.length >= MAX_TABS) return pop.close().catch(() => {});
  const t = makeTab({ url: pop.url() });
  t.opener = opener;
  s.tabs.splice(s.tabs.indexOf(opener) + 1, 0, t);
  const background = Date.now() - s.bgClick < 1500; // opened with Ctrl or the middle button
  queue(s, async () => {
    await attachPage(s, t, pop);
    if (!background || !s.active || !s.active.page) return activate(s, t);
    await applyViewport(s, t);
    await within(s.active.page.bringToFront(), 2000);
    sendTabs(s);
  });
}
async function newPage(s) {
  const first = s.firstPage;
  s.firstPage = null;
  if (first && !first.isClosed()) { pageSession.set(first, s); return first; }
  s.making++;
  try { const p = await s.context.newPage(); pageSession.set(p, s); return p; } finally { s.making--; }
}
// Links opened with Ctrl or the middle button don't trigger a popup event, so look for pages nobody has claimed.
async function onTarget(s, target) {
  if (target.type() !== 'page') return;
  const from = s.active;
  const page = await within(target.page(), 5000, null);
  for (let i = 0; i < 40 && (s.making || i < 3); i++) await new Promise((r) => setTimeout(r, 50));
  if (page && !ubol.internal.has(page) && !page.isClosed() && s.tabs.includes(from)) adopt(s, from, page);
}

async function attachPage(s, tab, page) {
  tab.page = page;
  pageSession.set(page, s);
  page.on('close', () => { if (tab.page === page) queue(s, () => removeTab(s, tab)); });
  page.on('error', () => { // the page's process crashed
    tab.error = { url: tab.url, title: 'This page crashed', text: 'Something went wrong while showing it.', code: '' };
    tab.loading = false; sendTabs(s);
  });
  page.on('dialog', (d) => onDialog(s, tab, d));
  page.on('popup', (pop) => { if (pop) adopt(s, tab, pop); });
  page.on('requestfailed', r => {
    if (!s.ubol || r.failure()?.errorText !== 'net::ERR_BLOCKED_BY_CLIENT') return;
    try {
      const req = require('@ghostery/adblocker-puppeteer').fromPuppeteerDetails(r);
      bumpBlocked(s);
      noteTracker(s, page, req, true);
    } catch {}
  });
  page.on('request', (r) => { if (s.adblock) return; try { const q = wouldBlock(r); if (q) noteTracker(s, page, q, false); } catch {} });
  page.on('requestfailed', (r) => { try { if (r.isNavigationRequest() && r.frame() === page.mainFrame()) tab.lastFail = (r.failure() || {}).errorText || ''; } catch {} });

  const aux = await page.createCDPSession();
  tab.aux = aux;
  const main = page.mainFrame()._id;
  const navigated = (url, failedUrl) => {
    if (!failedUrl && (!tab.position || tab.position.url !== url)) { tab.position = null; tab.awaiting = null; tab.restart = null; }
    s.blocked = s.active === tab ? 0 : s.blocked;
    if (s.active === tab) broadcast(s, { type: 'blocked', blocked: 0 });
    if (failedUrl) {
      tab.url = failedUrl; tab.title = hostOf(failedUrl); tab.icon = null; tab.iconUrl = '';
      tab.error = describeFail(s, tab, failedUrl, tab.lastFail);
    } else {
      if (tab.error || hostOf(url) !== hostOf(tab.url)) { tab.icon = null; tab.iconUrl = ''; }
      tab.error = null; tab.url = url; noteNav(s, tab, url);
    }
    sendTabs(s);
  };
  aux.on('Page.frameNavigated', ({ frame }) => {
    if (frame.parentId) return;
    if (!frame.unreachableUrl) tab.title = '';
    tab.trackers.clear();
    navigated(frame.url, frame.unreachableUrl);
  });
  // The first thing worth showing. Events of the empty page that came before don't count.
  aux.on('Page.lifecycleEvent', (e) => { if (e.frameId === main && e.name === 'firstContentfulPaint' && isWeb(tab.page && tab.page.url())) reveal(s, tab); });
  aux.on('Page.navigatedWithinDocument', (e) => { if (e.frameId === main) navigated(e.url); });
  aux.on('Page.frameStartedLoading', (e) => { if (e.frameId === main) { tab.loading = true; sendTabs(s); } });
  aux.on('Page.frameStoppedLoading', (e) => {
    if (e.frameId !== main) return;
    tab.loading = false; sendTabs(s);
    if (isWeb(page.url()) || tab.error) reveal(s, tab); // pages that never draw anything themselves
    restored(s, tab.url).catch(() => {});
    if (!tab.dialog) within(page.title(), 1500, null).then((x) => { if (x !== null && !tab.loading) setTitle(s, tab, x); });
    loadIcon(s, tab).catch(() => {});
  });
  aux.send('Page.setLifecycleEventsEnabled', { enabled: true }).catch(() => {});
  aux.on('Page.screencastFrame', (f) => onFrame(s, tab, aux, f));

  await page.exposeFunction('__pb', (...a) => { onPageMessage(s, tab, ...a); });
  await wire(s, tab, aux);
  if (s.restoreData) await installRestore(s, page);
  await setAbFlag(s, page);
  if (s.adblock && !s.ubol) await applyAdblock(s, page); // before any navigation so the first requests are filtered
  await page.evaluateOnNewDocument(page$.injected);
  await within(Promise.all(page.frames().map((f) => f.evaluate(page$.injected).catch(() => {}))), 2000);
  if (page.url() && !isBlank(page.url())) { // a popup that already went somewhere
    tab.url = page.url(); noteNav(s, tab, tab.url);
    setTitle(s, tab, await within(page.title(), 1500, ''));
    loadIcon(s, tab).catch(() => {});
  }
}

// Until a new tab's first page has drawn something, Chrome only has an empty (often black) page to show. Viewers
// are told to wait instead.
function hideUntilPainted(s, tab) {
  clearTimeout(tab.freshTimer);
  tab.fresh = true;
  tab.freshTimer = setTimeout(() => reveal(s, tab), 8000);
}
async function reveal(s, tab) {
  if (!tab.fresh || tab.revealing) return;
  tab.revealing = true; tab.revealAt = Date.now();
  clearTimeout(tab.freshTimer);
  try {
    // Pictures that came by earlier may still be the empty page, so ask for one. If the stream delivers first, onFrame takes over.
    const r = s.active === tab && s.cdp && s.clients.size && !tab.dialog && !tab.error
      ? await within(s.cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 74, optimizeForSpeed: true, captureBeyondViewport: false }), 1500, null) : null;
    if (r && tab.fresh && s.live && s.active === tab) { tab.fresh = false; showFrame(s, r.data); }
  } catch {} finally { tab.revealing = false; tab.fresh = false; sendTabs(s); }
}

function go(tab, url) {
  if (!tab.page) return Promise.resolve();
  return tab.page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
}
// Navigation through history from before the session was paused: Chrome's own history starts fresh each time.
const goRestored = (tab, url) => go(tab, url).then(() => tab.aux && tab.aux.send('Page.resetNavigationHistory').catch(() => {}));

async function activate(s, tab) {
  if (!s.tabs.includes(tab)) return;
  if (s.active && s.active !== tab) await stopScreencast(s);
  s.active = tab;
  sendTabs(s);
  if (!tab.page) {
    const url = tab.url, title = tab.title, pos = tab.position;
    await attachPage(s, tab, await newPage(s));
    tab.url = url; tab.title = title; tab.position = pos;
    await applyViewport(s, tab);
    if (isWeb(url)) {
      hideUntilPainted(s, tab);
      const page = tab.page, settled = () => { if (tab.page === page) tab.restoring = false; };
      tab.restoring = !!pos && pos.url === url;
      goRestored(tab, url).then(() => {
        if (tab.page !== page || !tab.restoring) return;
        return position.restore(tab, pos, { settled, resumed: (time) => { if (s.active === tab) broadcast(s, { type: 'resumed', id: tab.id, time }); } });
      }).catch(settled);
    }
  } else await applyViewport(s, tab);
  await within(tab.page.bringToFront(), 2000);
  s.cdp = tab.aux; s.buttons = 0; s.blocked = 0;
  broadcast(s, { type: 'blocked', blocked: 0 });
  broadcast(s, { type: 'cursor', cursor: 'default' });
  sendTabs(s);
  pendingPrompts(s, (m) => broadcast(s, m));
  if (s.clients.size) await startScreencast(s);
}

function openTab(s, url, { background = false, opener = null } = {}) {
  if (s.tabs.length >= MAX_TABS) return notice(s, `A session can have up to ${MAX_TABS} tabs.`);
  const t = makeTab({ url: isBlank(url) ? '' : url });
  t.opener = opener;
  s.tabs.splice(opener ? s.tabs.indexOf(opener) + 1 : s.tabs.length, 0, t);
  sendTabs(s);
  if (!background) return queue(s, () => activate(s, t));
  return queue(s, async () => {
    await attachPage(s, t, await newPage(s));
    t.url = url;
    await applyViewport(s, t);
    if (s.active && s.active.page) await within(s.active.page.bringToFront(), 2000);
    hideUntilPainted(s, t);
    goRestored(t, url);
  });
}

async function removeTab(s, tab) {
  const i = s.tabs.indexOf(tab);
  if (i < 0) return;
  const page = tab.page;
  tab.page = null;
  s.tabs.splice(i, 1);
  for (const t of s.tabs) if (t.opener === tab) t.opener = null;
  if (s.active === tab) {
    if (s.cdp) await within(stopScreencast(s), 1000);
    s.screencasting = false; s.cdp = null; s.active = null;
    if (!s.tabs.length) s.tabs.push(makeTab());
    await activate(s, (tab.opener && s.tabs.includes(tab.opener) && tab.opener) || s.tabs[Math.min(i, s.tabs.length - 1)]);
  }
  if (page && !page.isClosed()) await within(page.close(), 3000);
  sendTabs(s);
}

async function moveHistory(s, dir) {
  const t = s.active;
  if (!t || !t.aux) return;
  const h = await t.aux.send('Page.getNavigationHistory').catch(() => null);
  if (!h) return;
  const next = h.entries[h.currentIndex + dir];
  if (next && !(isBlank(next.url) && t.back.length)) return t.aux.send('Page.navigateToHistoryEntry', { entryId: next.id }).catch(() => {});
  if (dir < 0) {
    if (t.back.length) {
      for (const e of h.entries.slice(h.currentIndex + 1).reverse()) t.fwd.push(e.url);
      if (isWeb(t.url)) t.fwd.push(t.url);
      return goRestored(t, t.back.pop());
    }
    if (t.opener) return queue(s, () => removeTab(s, t)); // a new-tab link: Back returns to where it came from
  } else if (t.fwd.length) {
    if (isWeb(t.url)) t.back.push(t.url);
    return goRestored(t, t.fwd.pop());
  }
}

async function loadIcon(s, tab) {
  if (!tab.page || tab.error || !isWeb(tab.url) || tab.dialog) return;
  const url = await within(tab.page.evaluate(page$.iconUrl), 1500, '');
  if (!url || url === tab.iconUrl) return;
  tab.iconUrl = url;
  const site = siteOf(tab.url);
  const r = await fetchViaPage(tab, url, 150000, false);
  if (tab.iconUrl !== url) return;
  const type = iconType(r);
  tab.icon = type ? { buf: r.buf, type, v: crypto.randomInt(1, 1e9) } : null;
  sendTabs(s);
  if (type) await keepIcon(s, site, { buf: r.buf, type });
}
const iconType = (r) => (r && (sniffImage(r.buf) || (/<svg/i.test(r.buf.toString('latin1', 0, 1000)) ? 'image/svg+xml' : ''))) || '';

// Icons of visited sites, for the history. Kept encrypted next to the session and deleted with it.
const siteOf = (url) => { try { return new URL(url).host; } catch { return ''; } };
function iconsOf(s) {
  s.icons = s.icons || fs.promises.readFile(fileFor(s.id, 'icons'))
    .then((raw) => new Map(JSON.parse(vault.decrypt(raw, s.id + '.icons').toString('utf8')).map(([h, type, b]) => [h, { type, buf: Buffer.from(b, 'base64') }])))
    .catch(() => new Map());
  return s.icons;
}
async function keepIcon(s, site, icon) {
  const all = await iconsOf(s), old = all.get(site);
  if (old && old.buf.equals(icon.buf)) return;
  all.delete(site); all.set(site, icon);
  let bytes = 0;
  for (const i of all.values()) bytes += i.buf.length;
  for (const [h, i] of all) { if (all.size <= 100 && bytes <= 2e6) break; all.delete(h); bytes -= i.buf.length; }
  s.iconsDirty = true;
}
// A site visited before icons were kept: ask it once, through this session's own Chrome and without cookies.
async function siteIcon(s, site) {
  const known = (await iconsOf(s)).get(site);
  if (known) return known;
  const visit = s.history.find((h) => siteOf(h.url) === site), tab = s.active;
  if (!visit || !s.live || !tab || !tab.page || !tab.aux) return null;
  if (!s.iconTries.has(site)) {
    s.iconTries.set(site, (async () => {
      const r = await within(fetchViaPage(tab, new URL('/favicon.ico', visit.url).href, 150000, false), 4000, null);
      const type = iconType(r);
      if (type) await keepIcon(s, site, { buf: r.buf, type });
    })().catch(() => {}));
  }
  await s.iconTries.get(site);
  return (await iconsOf(s)).get(site) || null;
}

/* --------------------------------------------------------- page requests */
function onDialog(s, tab, d) {
  const type = d.type();
  if (type === 'beforeunload' || !s.clients.size) return (type === 'alert' || type === 'beforeunload' ? d.accept() : d.dismiss()).catch(() => {});
  tab.dialog = d;
  if (s.active === tab) pendingPrompts(s, (m) => broadcast(s, m));
}
function answerDialog(s, ok, text) {
  const t = s.active;
  if (!t || !t.dialog) return;
  const d = t.dialog;
  t.dialog = null;
  (ok ? d.accept(typeof text === 'string' ? text.slice(0, 5000) : undefined) : d.dismiss()).catch(() => {});
  broadcast(s, { type: 'dialog-done' });
}
function pendingPrompts(s, send) {
  const t = s.active;
  if (!t) return;
  if (t.dialog) send({ type: 'dialog', kind: t.dialog.type(), message: t.dialog.message().slice(0, 3000), value: t.dialog.defaultValue() || '', host: hostOf(t.url) });
  if (t.chooser) send({ type: 'chooser', multiple: t.chooser.multiple });
}
async function answerChooser(s, ids) {
  const t = s.active;
  if (!t || !t.chooser) return;
  const { ses, node, multiple } = t.chooser;
  t.chooser = null;
  broadcast(s, { type: 'chooser-done' });
  const files = (Array.isArray(ids) ? ids : []).map((i) => s.uploads.get(i)).filter(Boolean);
  if (files.length) await ses.send('DOM.setFileInputFiles', { files: multiple ? files : files.slice(0, 1), backendNodeId: node }).catch(() => notice(s, 'The page did not accept the file.'));
}

// The active page is about to be left alone: nothing may keep waiting for an answer.
function clientsGone(s) {
  for (const t of s.tabs) {
    if (t.dialog) { t.dialog.dismiss().catch(() => {}); t.dialog = null; }
    t.chooser = null;
    if (t.page) for (const f of t.page.frames()) f.evaluate(() => document.querySelectorAll('video,audio').forEach((m) => { try { m.pause(); } catch {} })).catch(() => {});
  }
}

/* ----------------------------------------------------------------- files */
const safeName = (n) => {
  n = path.basename(String(n || '').replace(/\\/g, '/')).replace(/[\x00-\x1f<>:"/\\|?*\u202a-\u202e\u2066-\u2069]/g, '_').replace(/[. ]+$/, '').slice(-150);
  return !n || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(n) ? 'file_' + n : n;
};
const downloadList = (s) => [...s.downloads.values()].map(({ id, name, state, got, total }) => ({ id, name, state, got, total }));
function sendDownloads(s) {
  if (s.dlTimer) return;
  s.dlTimer = setTimeout(() => { s.dlTimer = null; broadcast(s, { type: 'downloads', items: downloadList(s) }); }, 200);
}
const early = new Map(); // downloads whose session isn't known yet
function claimDownload(guid) {
  const e = early.get(guid);
  if (!e) return null;
  for (const s of sessions.values()) {
    if (!s.live) continue;
    const mine = s.tabs.some((t) => t.page && t.page.frames().some((f) => f._id === e.frameId))
      || [guid, guid + '.crdownload'].some((n) => fs.existsSync(path.join(FILES_DIR, s.id, n)));
    if (!mine) continue;
    early.delete(guid);
    s.downloads.set(guid, { id: guid, name: safeName(e.suggestedFilename), state: 'inProgress', got: 0, total: 0, file: path.join(FILES_DIR, s.id, guid) });
    sendDownloads(s);
    return s;
  }
  return null;
}
function onDownloadBegin(e) { if (early.size > 100) early.clear(); early.set(e.guid, e); claimDownload(e.guid); }
function onDownloadProgress(e) {
  const s = [...sessions.values()].find((x) => x.downloads.has(e.guid)) || claimDownload(e.guid);
  if (!s) return;
  const d = s.downloads.get(e.guid);
  Object.assign(d, { got: e.receivedBytes, total: e.totalBytes, state: e.state });
  if (e.state === 'inProgress' && Math.max(e.totalBytes, e.receivedBytes) > MAX_DOWNLOAD) {
    cancelDownload(s, e.guid);
    notice(s, `"${d.name}" is larger than the ${Math.round(MAX_DOWNLOAD / 1048576)} MB limit.`);
  }
  sendDownloads(s);
}
const cancelDownload = (s, guid) => s.context && s.downloads.has(guid) && bcdp(s.context, 'Browser.cancelDownload', { guid, browserContextId: s.context.id }).catch(() => {});

async function fetchViaPage(tab, url, max, creds) {
  const r = await within(tab.aux.send('Network.loadNetworkResource', { frameId: tab.page.mainFrame()._id, url, options: { disableCache: false, includeCredentials: creds } }), 20000, null);
  const res = r && r.resource;
  if (!res || !res.success || !res.stream) return null;
  const parts = [];
  let n = 0;
  try {
    for (;;) {
      const c = await tab.aux.send('IO.read', { handle: res.stream, size: 262144 });
      const b = Buffer.from(c.data, c.base64Encoded ? 'base64' : 'utf8');
      n += b.length;
      if (n > max) return null;
      parts.push(b);
      if (c.eof) break;
    }
  } catch { return null; } finally { tab.aux.send('IO.close', { handle: res.stream }).catch(() => {}); }
  return { buf: Buffer.concat(parts) };
}
function sniffImage(b) {
  const h = b.toString('latin1', 0, 16);
  if (h.startsWith('\x89PNG')) return 'image/png';
  if (h.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (h.startsWith('GIF8')) return 'image/gif';
  if (h.startsWith('RIFF') && h.slice(8, 12) === 'WEBP') return 'image/webp';
  if (h.slice(4, 8) === 'ftyp' && /avif|avis/.test(h.slice(8, 12))) return 'image/avif';
  if (h.startsWith('\0\0\x01\0')) return 'image/x-icon';
  return '';
}
async function saveImage(s, url, ws) {
  const t = s.active;
  if (!t || !t.page) return;
  let buf = null;
  if (/^data:/.test(url)) { const m = /^data:([^,]*),(.*)$/s.exec(url); if (m) buf = /;base64/i.test(m[1]) ? Buffer.from(m[2], 'base64') : Buffer.from(decodeURIComponent(m[2])); }
  else {
    const r = isWeb(url) && (await fetchViaPage(t, url, 60_000_000, true));
    buf = r ? r.buf : null;
    if (!buf) {
      const b64 = await within(t.page.evaluate(async (u) => { const b = await (await fetch(u)).blob(); return new Promise((res) => { const f = new FileReader(); f.onload = () => res(f.result.split(',')[1]); f.readAsDataURL(b); }); }, url), 15000, null);
      if (b64) buf = Buffer.from(b64, 'base64');
    }
  }
  if (!buf || !buf.length || !s.live) return notice(s, 'That image could not be saved.');
  const type = sniffImage(buf);
  const ext = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/avif': 'avif', 'image/x-icon': 'ico' }[type] || 'svg';
  let base = 'image';
  if (isWeb(url)) { try { base = decodeURIComponent(new URL(url).pathname.split('/').pop()).replace(/\.[a-z0-9]{2,5}$/i, '') || 'image'; } catch {} }
  const id = crypto.randomUUID();
  const file = path.join(FILES_DIR, s.id, id);
  await fs.promises.writeFile(file, buf);
  s.downloads.set(id, { id, name: safeName(`${base}.${ext}`), state: 'completed', got: buf.length, total: buf.length, file });
  sendDownloads(s);
  if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'fetch-file', id }));
}

/* ----------------------------------------------------------------- video */
// Viewers confirm every picture once it is on screen, so we know how long each one took. Only a few are ever on
// the way: a slow connection skips frames instead of falling behind. A long-distance one may have more under way.
function sendPicture(s, ws, type, buf) {
  if (ws.readyState !== 1) return false;
  if (!hasRoom(ws)) { ws.stale = true; return false; }
  ws.rtc?.pause();
  ws.stale = false;
  if (buf === s.lastFrame) type = s.sharpSeq === s.seq ? SHARP : FRAME; // a late viewer may get the sharp one right away
  // See public/picture.js: tells the viewer that it also got the light picture this sharp one belongs to.
  const pair = type === SHARP && ws.lightSeq === s.seq;
  if (type === FRAME) ws.lightSeq = s.seq;
  if (ws.acks) ws.sent.push({ at: Date.now(), sharp: type === SHARP });
  ws.sentTotal++; if (!ws.guest) s.sentNow++; // guests don't decide the picture quality
  ws.send(Buffer.concat(pair ? [type, buf, FRAME] : [type, buf]));
  return true;
}
const hasRoom = (ws) => (ws.acks ? ws.sent.length < Math.floor(ws.room) : ws.bufferedAmount < 400_000);
function onPictureSeen(s, ws, total) {
  if (!ws.acks || !Number.isInteger(total)) return;
  const left = Math.max(0, ws.sentTotal - total);
  while (ws.sent.length > left) {
    const p = ws.sent.shift();
    if (p.sharp) continue; // much bigger, says nothing about pictures in motion
    const took = Math.max(0, Date.now() - p.at - ws.rtt); // sending, waiting in line and drawing, without the distance
    ws.took = ws.took ? ws.took * 0.8 + took * 0.2 : took;
    if (took > 115) ws.room = Math.max(1, ws.room - 0.34);
    else if (took < 75) ws.room = Math.min(8, 4 + Math.ceil(ws.rtt / 25), ws.room + 0.4);
  }
  if (ws.stale && s.lastFrame) sendPicture(s, ws, FRAME, s.lastFrame);
  if (s.nextFrame) s.nextFrame();
}
// Network distance, measured apart from the pictures. The lowest recent value is the one without a queue.
function onPong(ws, sentAt) {
  const rtt = Date.now() - sentAt;
  if (rtt < 0 || rtt >= 5000) return;
  ws.rtt = ws.rttKnown ? Math.min(rtt, ws.rtt + 1) : rtt;
  ws.rttKnown = true;
  // A distant connection needs more pictures on the way to stay smooth. Start with a matching number instead of
  // ramping up from two over several seconds.
  if (!ws.ramped) { ws.ramped = true; ws.room = Math.max(ws.room, Math.min(8, 2 + Math.ceil(ws.rtt / 40))); }
}

function showFrame(s, data) {
  s.held = s.odd = null;
  s.motion = data;
  s.lastFrame = Buffer.from(data, 'base64');
  s.seq++;
  scheduleSharpen(s);
  for (const ws of viewers(s)) if (!ws.rtc?.motion(data)) sendPicture(s, ws, FRAME, s.lastFrame);
}

function jpegSize(data) { // width x height, from the start of a base64 picture
  const b = Buffer.from(data.slice(0, 4096), 'base64');
  for (let i = 2; i + 9 < b.length && b[i] === 0xff; i += 2 + b.readUInt16BE(i + 2)) if (b[i + 1] === 0xc0 || b[i + 1] === 0xc2) return b.readUInt16BE(i + 7) + 'x' + b.readUInt16BE(i + 5);
  return '';
}
function onFrame(s, tab, cdp, { data, sessionId, metadata }) {
  let acked = false;
  const ack = () => { if (acked) return; acked = true; if (s.nextFrame === ready) s.nextFrame = null; clearTimeout(timer); cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {}); };
  const ready = () => { for (const ws of viewers(s)) if (hasRoom(ws)) return ack(); };
  const timer = setTimeout(ack, 250); // safety net
  // A picture taken before the page drew anything can still be on its way: it shows the empty page.
  if (s.active !== tab || (tab.fresh && (!tab.revealing || metadata.timestamp * 1000 < tab.revealAt))) return ack();
  if (tab.fresh) { tab.fresh = false; sendTabs(s); }
  // While Chrome takes the sharp picture of a scaled page, it also sends a few drawn at the wrong size.
  if (Date.now() - s.sharpAt < 3000 && s.normal && s.normal.key === s.streamKey && (metadata.deviceWidth > s.normal.width + 1 || jpegSize(data) !== s.normal.size)) return ack();
  // One of them can even have the right size. The real one follows at once, so a clearly different picture waits for a moment.
  if (s.normal && s.motion && (s.sharpBusy || Date.now() - s.sharpEnd < 60) && Math.abs(data.length / s.motion.length - 1) > 0.03) {
    s.odd = data;
    setTimeout(() => { if (s.odd === data && s.live && s.active === tab) showFrame(s, data); }, 60);
    return ack();
  }
  s.odd = null;
  if (data === s.motion) { s.held = null; return ack(); } // nothing changed
  if (s.sharpBusy && s.lastInput < s.sharpAt) { s.held = data; return ack(); } // see sharpen()
  showFrame(s, data);
  s.motionWidth = metadata.deviceWidth;
  if (!s.clients.size) return ack();
  // Chrome makes the next picture as soon as one viewer can take it, so it is always a fresh one.
  s.nextFrame = ready;
  ready();
}

const QUALITY = [45, 60, 74, 88]; // pictures in motion; picked by how well the connection keeps up

async function startScreencast(s) {
  if (s.screencasting || !s.cdp || !s.active) return;
  s.screencasting = true;
  s.motion = s.held = null;
  const { lw, lh } = s.active, cdp = s.cdp;
  s.streamKey = `${lw}x${lh}`;
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: QUALITY[s.level], maxWidth: lw, maxHeight: lh, everyNthFrame: 1 })
    .catch(() => { // Chrome refuses for a moment while a page is being swapped for the next one
      if (s.cdp !== cdp) return;
      s.screencasting = false;
      setTimeout(() => { if (s.live && s.clients.size && s.cdp === cdp) startScreencast(s); }, 100);
    });
}
async function stopScreencast(s) {
  if (!s.screencasting || !s.cdp) return;
  s.screencasting = false;
  await within(s.cdp.send('Page.stopScreencast'), 1000);
}
async function restartScreencast(s) {
  if (s.restarting) return;
  s.restarting = true;
  try { await stopScreencast(s); if (s.clients.size) await startScreencast(s); } finally { s.restarting = false; }
}

// When the page stops changing, grab one device-resolution frame so text and images turn crisp.
// Pages that never quite rest (animated images) make the wait longer, so we don't capture for nothing.
function scheduleSharpen(s) {
  clearTimeout(s.sharpTimer);
  s.sharpTimer = setTimeout(() => {
    // Never grab the full picture while the user is still scrolling, moving or typing: it costs frames and time.
    if (Date.now() - Math.max(s.lastScroll, s.lastInput) < 150) return scheduleSharpen(s);
    sharpen(s, s.seq);
  }, s.sharpWait);
}
async function sharpen(s, seq) {
  const t = s.active;
  if (!s.live || !s.clients.size || !s.cdp || !t || t.dialog || t.fresh) return;
  if (s.sharpBusy) return scheduleSharpen(s);
  if (seq === s.sharpSeq) return; // already sharp
  const scale = s.vp.dpr * t.zoom;
  if (scale < 1.05 && s.level === QUALITY.length - 1) return; // the moving picture was already this good
  s.sharpBusy = true; s.sharpAt = s.sharpStart = Date.now(); s.held = null;
  s.normal = s.motion && s.motionWidth ? { key: s.streamKey, size: jpegSize(s.motion), width: s.motionWidth } : null;
  try {
    // No clip: it counts from the top of the document, so a scrolled page would come out blank.
    const r = await within(s.cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: s.level ? 90 : 78, optimizeForSpeed: true, captureBeyondViewport: false }), 5000, null);
    if (!r || !s.clients.size || s.active !== t) return;
    const took = Date.now() - s.sharpStart;
    if (seq !== s.seq) { s.sharpWait = Math.min(2000, s.sharpWait * 1.6); return; } // the page moved on while we captured
    s.sharpSeq = seq;
    s.lastFrame = Buffer.from(r.data, 'base64');
    for (const ws of viewers(s)) sendPicture(s, ws, SHARP, s.lastFrame);
    // Capturing makes Chrome send an odd frame or two, then the same one as before. Those are held back; if the
    // page has not returned to the same picture by now, it really changed.
    await new Promise((r) => setTimeout(r, 60));
    // A slow capture (a busy or GPU-less machine) costs frames. Wait longer before the next one so motion stays smooth.
    if (took > 80) s.sharpWait = Math.min(2000, Math.max(s.sharpWait, took * 3));
    else if (!s.held) s.sharpWait = Math.max(60, s.sharpWait * 0.7);
  } finally {
    s.sharpBusy = false; s.sharpEnd = Date.now();
    if (s.held && s.live && s.active === t) { s.sharpWait = Math.min(2000, s.sharpWait * 1.6); showFrame(s, s.held); }
  }
}

async function applyViewport(s, tab) {
  if (!tab.aux || !tab.page) return;
  const { width, height, dpr, mobile } = s.vp;
  tab.lw = Math.max(100, Math.round(width / tab.zoom)); tab.lh = Math.max(100, Math.round(height / tab.zoom));
  const was = tab.mobile;
  if (was !== mobile) {
    tab.mobile = mobile;
    await within(tab.page.setUserAgent(UA[mobile ? 'mobile' : 'desktop']), 2000);
    await within(tab.aux.send('Emulation.setTouchEmulationEnabled', { enabled: mobile, maxTouchPoints: mobile ? 5 : 1 }), 2000);
  }
  await within(tab.aux.send('Emulation.setDeviceMetricsOverride', { width: tab.lw, height: tab.lh, deviceScaleFactor: dpr * tab.zoom, mobile, screenWidth: tab.lw, screenHeight: tab.lh }), 2000);
  if (was !== undefined && was !== mobile && isWeb(tab.url)) tab.page.reload().catch(() => {}); // sites pick their layout while loading
  if (s.active === tab && s.screencasting && s.streamKey !== `${tab.lw}x${tab.lh}`) await restartScreencast(s);
}

/* ----------------------------------------------------------------- input */
const BUTTON = { left: 1, right: 2, middle: 4 };
const COMMANDS = { a: 'selectAll', c: 'copy', x: 'cut', z: 'undo', y: 'redo' };

async function copySelection(s, ws) {
  const t = s.active;
  if (!t || !t.page || ws.guest) return; // guests don't get to copy things out
  const got = await Promise.all(t.page.frames().map((f) => within(f.evaluate(page$.selectedText), 1000, '')));
  const text = got.find(Boolean);
  if (text && ws.readyState === 1) ws.send(JSON.stringify({ type: 'copy', text }));
}

// Lets go of everything a guest may have been holding down.
function releaseInput(s) {
  if (!s.cdp) return;
  const send = (m, p) => s.cdp.send(m, p).catch(() => {});
  for (const [button, bit] of Object.entries(BUTTON)) if (s.buttons & bit) send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: -1, y: -1, button, buttons: 0, clickCount: 1 });
  s.buttons = 0;
  for (const [key, code, vk] of [['Shift', 'ShiftLeft', 16], ['Control', 'ControlLeft', 17], ['Alt', 'AltLeft', 18], ['Meta', 'MetaLeft', 91]]) send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk });
}

async function handleMessage(s, ws, m, engine) {
  if (m.type !== 'seen') s.lastInput = Date.now();
  const t = s.active;
  if (!t) return;
  const send = (method, params) => s.cdp && s.cdp.send(method, params).catch(() => {});
  const mods = (m.alt ? 1 : 0) | (m.ctrl ? 2 : 0) | (m.meta ? 4 : 0) | (m.shift ? 8 : 0);
  const px = (n) => (Number.isFinite(n) ? n / t.zoom : 0);
  const find = (id) => s.tabs.find((x) => x.id === id);
  switch (m.type) {
    case 'mm':
      return send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: px(m.x), y: px(m.y), buttons: s.buttons, modifiers: mods,
        button: s.buttons & 1 ? 'left' : s.buttons & 2 ? 'right' : s.buttons & 4 ? 'middle' : 'none' });
    case 'md':
    case 'mu': {
      const bit = BUTTON[m.button] || 1;
      if (m.type === 'md') s.buttons |= bit; else s.buttons &= ~bit;
      if ((m.button === 'middle' || m.ctrl || m.meta) && !m.shift) s.bgClick = Date.now();
      return send('Input.dispatchMouseEvent', { type: m.type === 'md' ? 'mousePressed' : 'mouseReleased', x: px(m.x), y: px(m.y),
        button: BUTTON[m.button] ? m.button : 'left', buttons: s.buttons, clickCount: Math.min(3, m.clicks | 0 || 1), modifiers: mods });
    }
    case 'seen': return onPictureSeen(s, ws, m.n);
    case 'wh':
      s.lastScroll = Date.now();
      return send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: px(m.x), y: px(m.y), deltaX: +m.dx || 0, deltaY: +m.dy || 0, modifiers: mods });
    case 'kd':
    case 'ku': {
      if (typeof m.key !== 'string') return;
      const down = m.type === 'kd';
      const printable = [...m.key].length === 1 && !m.ctrl && !m.meta;
      const enter = m.key === 'Enter';
      const p = {
        type: down ? (printable || enter ? 'keyDown' : 'rawKeyDown') : 'keyUp', modifiers: mods, key: m.key, code: String(m.code || ''),
        windowsVirtualKeyCode: m.keyCode | 0, nativeVirtualKeyCode: m.keyCode | 0,
      };
      if (down && (printable || enter)) { p.text = enter ? '\r' : m.key; p.unmodifiedText = p.text; }
      const cmd = (m.ctrl || m.meta) && COMMANDS[m.key.toLowerCase()];
      if (down && cmd) p.commands = [cmd];
      if (down && cmd === 'cut') await copySelection(s, ws); // read it before it's gone
      send('Input.dispatchKeyEvent', p);
      if (down && cmd === 'copy') setTimeout(() => copySelection(s, ws), 60);
      return;
    }
    case 'edit': { // from the right-click menu
      const cmd = COMMANDS[m.key];
      if (!cmd) return;
      if (cmd === 'copy' || cmd === 'cut') await copySelection(s, ws);
      return send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: '', commands: [cmd] });
    }
    case 'text':
    case 'paste': return typeof m.text === 'string' && m.text && send('Input.insertText', { text: m.text.slice(0, 200000) });

    case 'navigate': {
      if (typeof m.url !== 'string') return;
      const url = m.home ? (ENGINES[engine] || ENGINES.duckduckgo).home : normalizeUrl(m.url, engine);
      if (isBlank(t.url)) hideUntilPainted(s, t);
      t.fwd = []; t.loading = true; sendTabs(s);
      await s.chain; // a tab that is still being set up would forget this address
      return go(t, url).then(() => { if (!t.page) return; within(t.aux.send('Page.getNavigationHistory'), 1000, null).then((h) => { if (h && h.currentIndex > 0 && isBlank(h.entries[0].url)) t.aux.send('Page.resetNavigationHistory').catch(() => {}); }); });
    }
    case 'back': return moveHistory(s, -1);
    case 'forward': return moveHistory(s, 1);
    case 'reload': return t.page && (t.error ? go(t, t.error.url) : t.page.reload().catch(() => {}));
    case 'stop': return send('Page.stopLoading');
    case 'zoom':
      t.zoom = Math.min(3, Math.max(0.3, +m.zoom || 1));
      sendTabs(s);
      return queue(s, () => applyViewport(s, t)).then(() => scheduleSharpen(s));
    case 'find': {
      if (!t.page) return;
      const r = await within(t.page.evaluate(page$.findInPage, String(m.q || '').slice(0, 200), Math.sign(m.step | 0)), 4000, { n: 0, i: 0 });
      if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'found', q: m.q, ...r }));
      return;
    }

    case 'start-over': if (m.id === t.id && t.restart) await t.restart(); return;
    case 'tab-new': return openTab(s, m.search ? (ENGINES[engine] || ENGINES.duckduckgo).q + encodeURIComponent(String(m.url)) : m.url ? normalizeUrl(m.url, engine) : '', { background: !!m.background, opener: m.child ? t : null });
    case 'tab-go': { const x = find(m.id); return x && x !== t && queue(s, () => activate(s, x)); }
    case 'tab-close': { const x = find(m.id); return x && queue(s, () => removeTab(s, x)); }

    case 'resize': {
      const nv = normVp(m), o = s.vp;
      if (nv.width === o.width && nv.height === o.height && nv.mobile === o.mobile && nv.dpr === o.dpr) return;
      s.vp = nv;
      sendTabs(s); // guests need the new size
      return queue(s, () => applyViewport(s, s.active));
    }
    case 'xray': { const r = await xray(s); if (ws.readyState === 1) ws.send(JSON.stringify(r)); return; }
    case 'adblock': return setAdblock(s, !!m.on);
    case 'dialog': return answerDialog(s, !!m.ok, m.text);
    case 'files': return answerChooser(s, m.ids);
    case 'save-image': return typeof m.url === 'string' && saveImage(s, m.url, ws);
    case 'download-cancel': return cancelDownload(s, m.id);
  }
}

/* ---------------------------------------------------------- housekeeping */
function startTimers() {
  // Viewers that can't confirm pictures (an old page still open) get skipped ones once their line is free.
  setInterval(() => {
    for (const s of sessions.values()) for (const ws of viewers(s)) {
      while (ws.sent && ws.sent.length && Date.now() - ws.sent[0].at > 3000) ws.sent.shift(); // a confirmation got lost
      if (ws.stale && s.lastFrame) sendPicture(s, ws, FRAME, s.lastFrame);
    }
  }, 100);

  // Picture quality: step down when a viewer falls behind, step up while things move smoothly. A step up has to
  // prove itself: if it costs frames or adds delay it is undone, and the next try waits longer.
  setInterval(() => {
    for (const s of sessions.values()) {
      const fps = s.sentNow; s.sentNow = 0;
      if (!s.live || !s.clients.size || !s.screencasting || fps < 8) continue; // only judge while the page moves
      const all = [...s.clients];
      const took = Math.max(...all.map((ws) => (ws.acks ? ws.took : ws.bufferedAmount > 300_000 ? 999 : 0)));
      const set = (level) => { s.level = level; s.calm = 0; restartScreencast(s); };
      if (s.before && ++s.before.age >= 3) { // the first two seconds after a step are still settling
        const b = s.before; s.before = null;
        if (fps < b.fps * 0.85 || took > b.took * 1.4 + 8) { s.patience = Math.min(60, s.patience * 3); set(s.level - 1); continue; }
      }
      if (took > 110) { s.before = null; if (s.level > 0 && ++s.slow >= 2) { s.slow = 0; s.patience = Math.min(60, s.patience * 2); set(s.level - 1); } continue; }
      s.slow = 0;
      if (Date.now() - s.sharpAt < 1500) continue; // the page mostly rests: a new level would only repaint all of it
      if (!s.before && took < 50 && ++s.calm >= s.patience && s.level < QUALITY.length - 1) { s.before = { fps, took, age: 0 }; set(s.level + 1); }
    }
  }, 1000);

  // Network distance to every viewer.
  setInterval(() => {
    for (const s of sessions.values()) for (const ws of viewers(s)) if (ws.acks && ws.readyState === 1) ws.ping(String(Date.now()));
  }, 2000);

  // Autosave every live session. While someone is watching, read the page's own state only every half minute: those
  // reads run in the page's main thread and get in the way of the page. Leaving a session saves it in full anyway.
  let saving = false, autosaves = 0;
  setInterval(async () => {
    if (saving) return;
    saving = true;
    autosaves++;
    try {
      for (const s of [...sessions.values()]) if (s.live && !s.resuming) await snapshot(s, s.clients.size > 0 && autosaves % 6 !== 0);
    } catch {} finally { saving = false; }
  }, 5000);

  setInterval(() => {
    if ([...sessions.values()].some((s) => s.clients.size)) keepWarm();
    else if (spare && Date.now() - lastUse > WARM_MINUTES * 60000) dropSpare();
  }, 30000);

  // Idle: unsaved sessions are wiped, saved ones are paused (data stays on disk).
  setInterval(() => {
    for (const s of [...sessions.values()]) {
      if (s.clients.size || s.resuming || s.suspending || Date.now() - s.idleSince < IDLE_MINUTES * 60000) continue;
      if (s.saved) suspendSession(s); else closeSession(s);
    }
  }, 30000);
}

async function init(v) {
  vault = v;
  await fs.promises.rm(FILES_DIR, { recursive: true, force: true }).catch(() => {});
  fs.mkdirSync(FILES_DIR, { recursive: true });
  startTimers();
}
async function shutdown() {
  ending = true;
  const gone = dropSpare();
  await Promise.all([...sessions.values()].filter((x) => x.live).map((x) => snapshot(x)));
  await fs.promises.rm(FILES_DIR, { recursive: true, force: true }).catch(() => {});
  await Promise.all([gone, ...[...sessions.values()].map(s => s.browser && stopContext(s))]);
}

module.exports = {
  sessions, DATA_DIR, FILES_DIR, ENGINES, ALLOW_LOCAL, init, shutdown, loadPersisted, createSession, resumeSession, suspendSession, closeSession, setInfo,
  persist, snapshot, thumb, broadcast, tabsMessage, infoMessage, downloadList, pendingPrompts, handleMessage, startScreencast, stopScreencast, scheduleSharpen, sendPicture, onPong, onPictureSeen, releaseInput,
  keepWarm, spareBrowser: () => spare && spare.browser, clientsGone, safeName, httpError, isWeb, writeEncrypted, siteIcon, FRAME,
};

