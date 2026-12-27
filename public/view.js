// The browser view: connection, picture, tabs, toolbar.
const home = $('#home'), browser = $('#browser'), canvas = $('#screen'), ctx = canvas.getContext('2d', { alpha: false });
const stage = $('#stage'), statusEl = $('#status'), urlEl = $('#url'), kb = $('#kb');
const inBrowser = () => !browser.classList.contains('hidden');

let sid = null, ws = null, retry = 0, retryTimer = 0, remoteW = 1280, remoteH = 720;
let tabs = [], activeId = null, info = {}, downloads = [], abOn = false, abN = 0, hist = [];
const tab = () => tabs.find((t) => t.id === activeId) || null;
const send = (o) => ws && ws.readyState === 1 && ws.send(JSON.stringify(o));
const focusPage = () => { if (!touchDevice) canvas.focus({ preventScroll: true }); };
function navigate(url) { urlDirty = false; send({ type: 'navigate', url }); urlEl.blur(); focusPage(); }

/* ---------- size ---------- */
let mobile = localStorage.pb_mobile ? localStorage.pb_mobile === '1' : touchDevice;
let dpr = 1; // sharpness: up to 2x, but capped so frames stay under about 2400px wide
const calcDpr = (w) => Math.max(1, Math.min(window.devicePixelRatio || 1, 2, 2400 / w));
const stageSize = () => ({ w: Math.max(200, Math.floor(stage.clientWidth)), h: Math.max(200, Math.floor(stage.clientHeight)) });
function fit() { // keep the layout glued to the visible area (on-screen keyboards)
  document.body.style.height = (window.visualViewport ? visualViewport.height : innerHeight) + 'px';
  scrollTo(0, 0);
}
fit();
if (window.visualViewport) { visualViewport.addEventListener('resize', fit); visualViewport.addEventListener('scroll', fit); }
addEventListener('resize', fit);
addEventListener('fullscreenchange', () => { if (document.fullscreenElement) cssFullscreen = false; sendResize(); });
const picture = makePicture(ctx);
const clearPicture = () => { picture.forget(); ctx.fillStyle = getComputedStyle(stage).backgroundColor; ctx.fillRect(0, 0, canvas.width, canvas.height); };
function sendResize() {
  ResponseFX.reset();
  if (!inBrowser()) return;
  const { w, h } = stageSize();
  dpr = calcDpr(w);
  remoteW = w; remoteH = h;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    clearPicture(); // resizing leaves it black
    if (lastFrame && !latest) onFrame(lastFrame); // resizing clears the canvas
  }
  resetView();
  send({ type: 'resize', width: w, height: h, mobile, dpr });
}
let rt;
new ResizeObserver(() => { clearTimeout(rt); rt = setTimeout(() => { if (stage.clientWidth !== remoteW || stage.clientHeight !== remoteH) Xray.hide(); sendResize(); }, 100); }).observe(stage);

/* ---------- routing ---------- */
function route() {
  const m = location.hash.match(/^#\/s\/([a-f0-9]+)$/);
  if (!m) return home.classList.contains('hidden') && inBrowser() ? morph(showHome, sid, false) : showHome();
  if (m[1] === sid && ws) return;
  if (home.classList.contains('hidden')) openSession(m[1]); else morph(() => openSession(m[1]), m[1], true);
}
addEventListener('hashchange', route);

// Switch views with the session's card growing into the page, or the page shrinking back into its card.
const calm = matchMedia('(prefers-reduced-motion: reduce)');
let vt = null;
const cardOf = (id) => (id ? $(`#grid [data-id="${id}"]`) : null);
function morph(update, id, opening) {
  const land = () => { const c = !opening && cardOf(id); if (opening) { if (document.activeElement === document.body) focusPage(); } else if (c) c.querySelector('.open').focus({ preventScroll: true }); };
  if (!document.startViewTransition || document.hidden || calm.matches) return Promise.resolve(update()).then(land);
  if (vt) vt.skipTransition();
  const root = document.documentElement;
  const mark = () => {
    for (const x of document.querySelectorAll('#grid .thumb')) x.style.viewTransitionName = '';
    const c = cardOf(id);
    if (c) c.querySelector('.thumb').style.viewTransitionName = 'session';
    return c;
  };
  root.classList.remove('vt-open', 'vt-close');
  root.classList.add('vt', opening ? 'vt-open' : 'vt-close');
  if (opening) mark();
  const t = vt = document.startViewTransition(async () => {
    await update();
    if (!opening) { const c = mark(); if (c) c.scrollIntoView({ block: 'nearest' }); }
  });
  t.ready.catch(() => {});
  t.finished.catch(() => {}).finally(() => {
    if (vt !== t) return;
    vt = null;
    root.classList.remove('vt', 'vt-open', 'vt-close');
    for (const x of document.querySelectorAll('#grid .thumb')) x.style.viewTransitionName = '';
    land();
  });
  return t.updateCallbackDone;
}
const atMost = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(r, ms))]).catch(() => {});

let statusTimer = 0;
function setStatus(text, loud) {
  statusEl.classList.toggle('loud', !!loud);
  clearTimeout(statusTimer);
  $('#statusText').textContent = text || ''; statusEl.classList.toggle('hidden', !text);
}
function showBrowser(status) {
  home.classList.add('hidden'); browser.classList.remove('hidden');
  setStatus(status);
}
async function showHome() {
  await atMost(keepPicture(), 200);
  disconnect();
  browser.classList.add('hidden'); home.classList.remove('hidden');
  document.title = 'Private Browser';
  listKey = '';
  if (list.length) renderList();
  return atMost(refreshList(), 400); // the card we shrink into should be there and up to date
}
async function newSession(opts = {}) {
  const from = location.hash;
  await morph(() => { disconnect(); showBrowser('Starting private session'); }, null, true);
  const { w, h } = stageSize();
  dpr = calcDpr(w);
  try {
    const made = await api('/sessions', sendJson('POST', { ...opts, width: w, height: h, mobile, dpr, adblock: abPref }));
    if (abPref && !made.adblock) toast('Ad blocker lists could not be loaded, so this session is unfiltered.');
    location.hash = '#/s/' + made.id;
  } catch (e) {
    if (location.hash === from) showHome();
    throw e;
  }
}

/* ---------- connection ---------- */
function disconnect() {
  Stream.stop(false); ResponseFX.reset();
  LinkPeek.hide(); TabPreview.hide();
  clearTimeout(retryTimer);
  sid = null; latest = lastFrame = null; tabs = []; activeId = null; info = {}; downloads = []; hist = [];
  if (ws) { ws.onclose = null; ws.close(); ws = null; }
  resetOutput();
  closeFind(true); closeSuggest();
  Xray.hide(); onParty({ on: false, guests: [], waiting: [], driver: null });
  for (const d of ['#shareDlg', '#pageDlg', '#upDlg', '#side']) if ($(d).open) { $(d).dataset.quiet = 1; $(d).close(); }
  kb.blur();
  setStill(false);
  clearPicture();
  Glow.forget();
}
function openSession(id) {
  if (id === sid && ws) return;
  disconnect();
  sid = id;
  urlEl.value = '';
  showBrowser(statusEl.classList.contains('hidden') ? '' : $('#statusText').textContent); // a new session is already saying something
  statusTimer = setTimeout(setStatus, 600, 'Connecting'); // usually it's there before anyone could read this
  draw(); drawInfo(); drawDownloads();
  sendResize();
  if (!muted) ensureAudio(); // ready before the first sound arrives
  connect();
  return atMost(showPicture(id), 250);
}
// The last picture of each session, so switching never flashes an empty page.
const pictures = new Map();
let still = false;
const setStill = (v) => { still = v; statusEl.classList.toggle('over', v); }; // the canvas shows such a picture, waiting for the live one
async function keepPicture() {
  if (!sid || !lastFrame || !tab() || isBlank(tab().url)) return;
  const old = pictures.get(sid);
  const url = URL.createObjectURL(new Blob([new Uint8Array(lastFrame, 1)], { type: 'image/jpeg' }));
  pictures.set(sid, url);
  if (old) URL.revokeObjectURL(old);
  const img = new Image();
  img.src = url;
  await img.decode();
}
async function showPicture(id) {
  const known = list.find((s) => s.id === id);
  if (!pictures.has(id) && !(known && known.pic)) return;
  const img = new Image();
  img.src = pictures.get(id) || `/api/sessions/${id}/thumb?t=${known.thumb}`;
  await img.decode();
  if (sid === id && !lastFrame) { setStill(true); picture.forget(); ctx.drawImage(img, 0, 0, canvas.width, canvas.height); Glow.paint(); draw(); }
}
function connect() {
  const mine = sid;
  ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws?acks=1&s=' + mine);
  ws.binaryType = 'arraybuffer';
  got = 0;
  ws.onopen = () => { retry = 0; sendResize(); };
  ws.onclose = () => {
    Stream.stop(false); ResponseFX.reset();
    LinkPeek.hide();
    if (sid !== mine) return;
    setStatus('Connection lost. Reconnecting', true);
    if (retry++) api('/me').catch(() => {}); // sends us to the login page if that's why
    retryTimer = setTimeout(connect, Math.min(1000 * retry, 5000));
  };
  ws.onmessage = (e) => {
    if (typeof e.data === 'string') { const m = JSON.parse(e.data); if (on[m.type]) on[m.type](m); return; }
    const t = new Uint8Array(e.data, 0, 1)[0];
    if (t === 1 || t === 3) { Stream.still(); got++; picture.note(e.data); onFrame(e.data); } else if (t === 2) playPcm(e.data); // 3 = full-resolution frame once the page is still
  };
}
const leave = (msg, ok) => { toast(msg, ok); if (location.hash) location.hash = ''; else showHome(); };

let sawTabs = false;
const on = {
  'link-peek'(m) { LinkPeek.update(m); },
  preview(m) { TabPreview.update(m); },
  rtc(m) { Stream.message(m); },
  ready(m) { Stream.start(); setAb(m.adblock, m.blocked, !!m.ubol); urlDirty = false; sawTabs = false; loadHistory(); },
  info(m) { info = m; drawInfo(); },
  tabs(m) {
    const before = activeId, was = tab();
    tabs = m.tabs; activeId = m.active;
    TabPreview.sync(before !== activeId);
    if (before && before !== activeId) setStill(false);
    if (before !== activeId) { urlDirty = false; closeFind(true); resetView(); }
    if (before !== activeId || (was && tab() && was.url !== tab().url)) { Xray.hide(); LinkPeek.hide(); ResponseFX.reset(); Stream.still(); }
    draw();
    if (!sawTabs) setStatus(''); // only now is there something to show instead
    if ((!sawTabs || before !== activeId) && tab() && isBlank(tab().url) && !tab().loading) urlEl.focus();
    sawTabs = true;
  },
  gone() { leave('That session no longer exists.'); },
  paused() { leave('Session paused and saved.', true); },
  error(m) { leave(m.message); },
  editing(m) { onEditing(m.on); },
  adblock(m) { setAb(m.on, m.blocked, !!m.ubol); },
  blocked(m) { setAb(abOn, m.blocked); Xray.more(); },
  xray(m) { Xray.data(m); },
  share(m) { onParty(m); },
  ptr(m) { People.move(m); }, tap(m) { People.tap(m); }, 'ptr-gone'(m) { People.gone(m); },
  resumed(m) {
    if (m.id !== activeId) return;
    const sec = Math.floor(m.time), h = Math.floor(sec / 3600), two = (n) => String(n).padStart(2, '0');
    const at = (h ? h + ':' + two(Math.floor(sec / 60) % 60) : Math.floor(sec / 60)) + ':' + two(sec % 60);
    toast('Resumed at ' + at, true, { label: 'Start over', run: () => send({ type: 'start-over', id: m.id }) });
  },
  notice(m) { toast(m.message, m.ok); },
  status(m) { setStatus(m.message); },
  cursor(m) { ResponseFX.cursor(m); },
  'scroll-range'(m) { ResponseFX.range(m); },
  copy(m) { copyText(m.text); },
  menu(m) { pageMenu(m); },
  found(m) { if (m.q === $('#findq').value) $('#findn').textContent = m.q ? (m.n ? m.i + ' of ' + m.n : 'No match') : ''; },
  dialog(m) { pageDialog(m); },
  'dialog-done'() { quietClose('#pageDlg'); },
  chooser(m) { fileDialog(m.multiple); },
  'chooser-done'() { quietClose('#upDlg'); },
  downloads(m) {
    const done = m.items.filter((d) => d.state === 'completed' && !downloads.some((o) => o.id === d.id && o.state === 'completed'));
    const first = !on.downloads.seen; on.downloads.seen = true;
    downloads = m.items; drawDownloads();
    if (!first) for (const d of done) if (!fetched.has(d.id)) toast(`"${d.name}" is ready. Open Downloads to save it.`, true);
  },
  'fetch-file'(m) { fetched.add(m.id); saveFile(m.id); },
};

/* ---------- picture: always draw only the newest frame ---------- */
let latest = null, lastFrame = null, decoding = 0;
let got = 0; // pictures received on this connection
let order = 0, drawn = 0;
// Unpacking a picture takes longer than the time between two of them, so a few are unpacked side by side.
function onFrame(ab) { latest = lastFrame = ab; if (decoding < 4) unpack(); }
async function unpack() {
  decoding++;
  while (latest) {
    const ab = latest, n = got, from = ws, mine = ++order;
    latest = null;
    try {
      const bmp = await createImageBitmap(new Blob([new Uint8Array(ab, 1)], { type: 'image/jpeg' }));
      if (from === ws && lastFrame && mine > drawn) { drawn = mine; ResponseFX.painted(); picture.paint(bmp, ab); Glow.paint(); } // never an older one over a newer one
      else bmp.close();
    } catch {}
    if (from === ws) send({ type: 'seen', n }); // the server paces itself by this
  }
  decoding--;
}

/* ---------- tabs + address bar ---------- */
let urlDirty = false;
const iconFor = (t) => `/api/sessions/${sid}/icon/${t.id}?v=${t.icon}`;
const tabTitle = (t) => t.title || (isBlank(t.url) ? 'New tab' : host(t.url));
let tabsKey = '';
/* The tab strip. Tabs keep their element, so new ones can grow in and closed ones can fold away. */
const tabEls = new Map();
let tabsOf = null;
function makeTab(id) {
  const main = el('button', { type: 'button', role: 'tab', 'data-k': id, onclick: () => { send({ type: 'tab-go', id }); } }, icon('globe-simple'), el('span'));
  const close = el('button', { type: 'button', class: 'cl', onclick: () => send({ type: 'tab-close', id }) }, icon('x'));
  return el('div', { class: 'tab', onauxclick: (e) => { if (e.button === 1) send({ type: 'tab-close', id }); } }, main, close);
}
function dropTab(t, animate) {
  if (!animate) { if (moves()) gsap.killTweensOf(t); return t.remove(); }
  t.classList.add('moving', 'leaving'); t.inert = true;
  delete t.firstChild.dataset.k; t.removeAttribute('data-on');
  gsap.killTweensOf(t);
  gsap.to(t, { width: 0, minWidth: 0, marginRight: -2, opacity: 0, duration: 0.24, ease: 'power3.inOut', onComplete: () => t.remove() });
}
function drawTabs() {
  const strip = $('#tabs'), same = tabsOf === sid && tabEls.size > 0, animate = same && moves();
  if (tabsOf !== sid) { tabsOf = sid; tabEls.clear(); if (typeof gsap !== 'undefined') gsap.killTweensOf([...strip.children]); strip.textContent = ''; }
  const hadFocus = strip.contains(document.activeElement);
  for (const [id, t] of tabEls) if (!tabs.some((x) => x.id === id)) { tabEls.delete(id); dropTab(t, animate); }
  let before = null;
  for (const x of tabs) {
    let t = tabEls.get(x.id);
    const on = x.id === activeId, title = tabTitle(x), fresh = !t;
    if (fresh) tabEls.set(x.id, t = makeTab(x.id));
    let at = before ? before.nextElementSibling : strip.firstElementChild;
    while (at && at !== t && at.classList.contains('leaving')) at = at.nextElementSibling;
    if (at !== t) strip.insertBefore(t, at);
    before = t;
    const [main, close] = t.children, look = x.loading ? 'spin' : x.icon ? iconFor(x) : '';
    if (t.dataset.look !== look) { t.dataset.look = look; main.firstChild.replaceWith(x.loading ? el('i', { class: 'spin' }) : x.icon ? el('img', { src: look, alt: '' }) : icon('globe-simple')); }
    if (main.lastChild.textContent !== title) main.lastChild.textContent = title;
    t.toggleAttribute('data-on', on);
    main.setAttribute('aria-selected', String(on)); main.setAttribute('aria-label', title); close.setAttribute('aria-label', 'Close tab ' + title);
    main.tabIndex = close.tabIndex = on ? 0 : -1;
    if (fresh && animate) {
      t.classList.add('moving');
      gsap.from(t, { width: 0, minWidth: 0, marginRight: -2, opacity: 0, duration: 0.34, ease: 'power3.out', clearProps: 'all', onComplete: () => { t.classList.remove('moving'); if (t.hasAttribute('data-on')) t.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } });
    }
  }
  const cur = tabEls.get(activeId);
  if (cur) { cur.scrollIntoView({ block: 'nearest', inline: 'nearest' }); if (hadFocus) cur.firstChild.focus(); }
}
function draw() {
  const t = tab();
  const key = JSON.stringify([activeId, tabs.map((x) => [x.id, tabTitle(x), x.icon, x.loading])]);
  if (key !== tabsKey) {
    tabsKey = key;
    drawTabs();
    $('#tabCount').textContent = tabs.length || 1;
    if (Side.shows('tabs')) Side.draw();
  }
  const url = t ? t.url : '', blank = isBlank(url);
  if (!urlDirty && urlEl.value !== (blank ? '' : url)) { urlEl.value = blank ? '' : url; if (document.activeElement === urlEl) urlEl.select(); }
  const bad = /^http:/i.test(url);
  $('#lock').className = bad ? 'bad' : '';
  $('#lock i').className = 'ph ph-' + (blank || (t && t.error) ? 'magnifying-glass' : bad ? 'warning' : 'lock-simple');
  $('#lock em').textContent = bad && !phone.matches ? 'Not secure' : '';
  $('#lock').title = blank ? '' : bad ? 'This page is not encrypted. Others on the way can read it.' : 'The connection to this site is encrypted';
  const loading = !!(t && t.loading);
  $('#progress').classList.toggle('hidden', !loading);
  $('#reload i').className = 'ph ph-' + (loading ? 'x' : 'arrow-clockwise');
  $('#reload').title = loading ? 'Stop (Esc)' : 'Reload (Ctrl+R)';
  $('#reload').setAttribute('aria-label', loading ? 'Stop' : 'Reload');
  const err = t && t.error && !loading ? t.error : null;
  $('#failed').classList.toggle('hidden', !err);
  if (err) { $('#failTitle').textContent = err.title; $('#failText').textContent = err.text; $('#failUrl').textContent = err.url; $('#failCode').textContent = err.code; }
  const nt = !!t && blank && !loading;
  if (nt && $('#newtab').classList.contains('hidden')) loadHistory().then(drawNewTab);
  $('#newtab').classList.toggle('hidden', !nt);
  const opening = !!t && t.fresh && (!blank || loading) && !err && !still;
  if (opening) $('#openingText').textContent = 'Opening ' + host(url);
  $('#opening').classList.toggle('hidden', !opening);
  Glow.show(!nt && !err && !opening);
  const z = t ? Math.round(t.zoom * 100) : 100;
  $('#zoomChip').textContent = z + '%';
  $('#zoomChip').classList.toggle('hidden', z === 100);
  if (inBrowser()) document.title = t && !blank ? tabTitle(t) : 'Private Browser';
}
function drawInfo() {
  const known = list.find((s) => s.id === sid) || {};
  $('#sessName').textContent = info.name || known.name || 'Sessions';
  browser.dataset.c = ('color' in info ? info.color : known.color) || ''; // no colour chosen: a plain grey frame
  Glow.tint(info.color ? getComputedStyle(browser).getPropertyValue('--c').trim() : '');
}
function drawNewTab() {
  const recent = Side.once(hist).slice(0, 8);
  $('#ntRecent').textContent = '';
  for (const h of recent) $('#ntRecent').append(rowButton({ img: siteIcon(h.url), title: h.title || host(h.url), sub: h.url, end: ago(h.t), run: () => navigate(h.url) }));
  $('#ntHead').classList.toggle('hidden', !recent.length);
  $('#ntEmpty').classList.toggle('hidden', !!recent.length);
}
async function loadHistory() { const id = sid; try { const h = await api('/sessions/' + id + '/history'); if (id === sid) hist = h; } catch {} }
$('#failRetry').onclick = () => send({ type: 'reload' });
$('#zoomChip').onclick = () => setZoom(1);
$('#newTab').onclick = () => send({ type: 'tab-new' });
$('#sessionsBtn').onclick = () => { location.hash = ''; };
$('#tabs').addEventListener('keydown', (e) => {
  const d = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
  if (d) { e.preventDefault(); stepTab(d); }
});
const stepTab = (d) => { const i = tabs.findIndex((t) => t.id === activeId), n = tabs[(i + d + tabs.length) % tabs.length]; if (n) send({ type: 'tab-go', id: n.id }); };

/* address suggestions: this session's history, nothing is sent anywhere while typing */
let sugSel = -1;
function closeSuggest() { $('#suggest').classList.add('hidden'); urlEl.setAttribute('aria-expanded', 'false'); urlEl.removeAttribute('aria-activedescendant'); sugSel = -1; }
function suggest() {
  const q = urlEl.value.trim().toLowerCase();
  if (!q || !urlDirty) return closeSuggest();
  const seen = new Set(), out = [];
  const add = (x) => {
    const u = x.url.toLowerCase(), h = host(u);
    if (seen.has(u) || !(u.includes(q) || (x.title || '').toLowerCase().includes(q))) return;
    seen.add(u);
    out.push({ ...x, score: (h.startsWith(q) ? 4 : 0) + ((x.title || '').toLowerCase().startsWith(q) ? 1 : 0) });
  };
  Side.once(hist).forEach(add);
  out.sort((a, b) => b.score - a.score);
  const box = $('#suggest');
  box.textContent = '';
  sugSel = -1;
  if (!out.length) return closeSuggest();
  box.className = 'rows';
  out.slice(0, 7).forEach((x, i) => {
    const b = rowButton({ img: siteIcon(x.url), title: x.title || host(x.url), sub: x.url, run: () => { closeSuggest(); navigate(x.url); } });
    b.id = 'sug' + i; b.dataset.url = x.url; b.tabIndex = -1; b.setAttribute('role', 'option');
    b.onpointerdown = (e) => e.preventDefault(); // keep the address bar focused until the click lands
    box.append(b);
  });
  urlEl.setAttribute('aria-expanded', 'true');
}
urlEl.addEventListener('input', () => { urlDirty = true; suggest(); });
urlEl.addEventListener('blur', () => { urlDirty = false; closeSuggest(); draw(); });
urlEl.addEventListener('keydown', (e) => {
  const list = [...$('#suggest').querySelectorAll('button')];
  if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); navigate(sugSel >= 0 && list[sugSel] ? list[sugSel].dataset.url : urlEl.value); }
  else if (e.key === 'Escape') { if (list.length && sugSel >= 0) closeSuggest(); else { urlEl.blur(); focusPage(); } }
  else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && list.length && !$('#suggest').classList.contains('hidden')) {
    e.preventDefault();
    sugSel = (sugSel + (e.key === 'ArrowDown' ? 1 : -1) + list.length + (sugSel < 0 && e.key === 'ArrowUp' ? 1 : 0)) % list.length;
    list.forEach((b, i) => b.setAttribute('aria-selected', i === sugSel));
    urlEl.setAttribute('aria-activedescendant', 'sug' + sugSel);
  }
});
// One click selects the whole address, like a normal browser. (The mouse release would otherwise undo the selection.)
let urlWasFocused = false;
urlEl.addEventListener('mousedown', () => { urlWasFocused = document.activeElement === urlEl; });
urlEl.addEventListener('mouseup', (e) => { if (!urlWasFocused) e.preventDefault(); });
urlEl.addEventListener('click', () => { if (!urlWasFocused && urlEl.selectionStart === urlEl.selectionEnd) urlEl.select(); });
// The lock and the edges of the bar count as the address too.
$('.urlbox').addEventListener('mousedown', (e) => {
  if (e.button || e.target === urlEl || e.target.closest('button, #suggest')) return;
  e.preventDefault();
  urlEl.focus(); urlEl.select();
});
urlEl.addEventListener('focus', () => { urlEl.select(); loadHistory(); });

/* ---------- toolbar ---------- */
let usingUbol = false;
function setAb(isOn, n, ubol = usingUbol) {
  usingUbol = ubol;
  abOn = !!isOn; abN = n || 0;
  $('#ab').classList.toggle('on', abOn);
  $('#ab i').className = abOn ? 'ph ph-shield-check' : 'ph ph-shield-slash';
  $('#ab').title = abOn ? (usingUbol ? 'uBlock Origin Lite · Complete' : 'Ghostery filtering') : 'Ad blocker off · Click to enable';
  $('#ab').setAttribute('aria-label', $('#ab').title);
  $('#ab').setAttribute('aria-pressed', abOn);
  $('#abCnt').textContent = !abOn ? 'Blocker off' : (abN > 999 ? '999+' : abN) + ' blocked';
  $('#abCnt').classList.toggle('hidden', abOn && !abN);
}
$('#ab').onclick = () => send({ type: 'adblock', on: !abOn });
const syncMute = () => { $('#mute i').className = 'ph ph-speaker-' + (muted ? 'slash' : 'high'); $('#mute').title = muted ? 'Sound off' : 'Sound on'; $('#mute').setAttribute('aria-pressed', muted); };
syncMute();
const flipMute = () => { setMuted(!muted); syncMute(); };
$('#mute').onclick = flipMute;
$('#reload').onclick = () => send({ type: tab() && tab().loading ? 'stop' : 'reload' });
const actions = {
  back: () => send({ type: 'back' }),
  forward: () => send({ type: 'forward' }),
  home: () => { send({ type: 'navigate', url: '', home: true }); focusPage(); },
  more: (b) => moreMenu(b),
};
for (const b of document.querySelectorAll('[data-do]')) b.onclick = () => actions[b.dataset.do](b);

const ZOOMS = [0.3, 0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
const setZoom = (z) => send({ type: 'zoom', zoom: z });
function stepZoom(d) {
  const z = tab() ? tab().zoom : 1;
  setZoom(d > 0 ? ZOOMS.find((x) => x > z + 0.01) || 3 : [...ZOOMS].reverse().find((x) => x < z - 0.01) || 0.3);
}
let cssFullscreen = false;
async function toggleFullscreen() {
  if (document.fullscreenElement || cssFullscreen) {
    if (document.fullscreenElement) { try { await document.exitFullscreen(); } catch {} }
    cssFullscreen = false;
    document.body.classList.remove('fullscreen');
    if (navigator.keyboard && navigator.keyboard.unlock) navigator.keyboard.unlock();
    sendResize();
    return;
  }
  // Try the real Fullscreen API first (desktop + Android Chrome), then fall back to a CSS full-screen for mobile browsers that lack it.
  for (const target of [document.documentElement, stage, canvas]) {
    if (!target || typeof target.requestFullscreen !== 'function') continue;
    try {
      await target.requestFullscreen();
      if (navigator.keyboard && navigator.keyboard.lock) await navigator.keyboard.lock(['KeyT', 'KeyW', 'KeyN', 'Tab']).catch(() => {});
      return;
    } catch {}
  }
  cssFullscreen = true;
  document.body.classList.add('fullscreen');
  sendResize();
}
function pauseSession() { api('/sessions/' + sid + '/pause', { method: 'POST' }).catch((e) => toast(e.message)); }
async function removeCurrent() {
  const id = sid, t = tab() || {};
  try { if (await deleteSession({ id, ...info, title: t.title, url: t.url })) { if (location.hash) location.hash = ''; } } catch (e) { toast(e.message); }
}
function moreMenu(btn) {
  const t = tab(), small = phone.matches;
  const pct = el('button', { type: 'button', class: 'z', 'aria-label': 'Reset zoom', onclick: () => { setZoom(1); pct.textContent = '100%'; } }, Math.round((t ? t.zoom : 1) * 100) + '%');
  const step = (d) => () => { stepZoom(d); setTimeout(() => { if (tab()) pct.textContent = Math.round(tab().zoom * 100) + '%'; }, 120); };
  const id = sid;
  openMenu(btn, [
    small && { icon: 'squares-four', label: 'All sessions', run: () => { location.hash = ''; } },
    small && { icon: 'house', label: 'Search engine home', run: actions.home },
    small && '-',
    { icon: 'bookmark-simple', fill: info.saved, label: info.saved ? 'Session is saved' : 'Save session', end: info.saved ? 'On' : 'Off', run: () => setSaved(id, !info.saved).catch((e) => toast(e.message)) },
    { icon: 'pause', label: 'Pause session', run: pauseSession },
    { icon: 'pencil-simple', label: 'Name, colour and proxy', end: info.proxy ? 'Proxy on' : '', run: () => editSession({ id, ...info }) },
    '-',
    { icon: 'clock-counter-clockwise', label: 'History', keys: 'Alt+H', run: () => Side.show('history') },
    { icon: 'download-simple', label: 'Downloads', run: () => Side.show('downloads') },
    { icon: 'magnifying-glass', label: 'Find in page', keys: 'Ctrl+F', run: openFind },
    el('div', { class: 'zoomrow' }, icon('magnifying-glass-plus'), el('span', {}, 'Zoom'),
      el('button', { type: 'button', class: 'z', 'aria-label': 'Zoom out', onclick: step(-1) }, icon('minus')), pct,
      el('button', { type: 'button', class: 'z', 'aria-label': 'Zoom in', onclick: step(1) }, icon('plus'))),
    '-',
    { icon: mobile ? 'desktop' : 'device-mobile', label: mobile ? 'Desktop site' : 'Mobile site', run: () => { mobile = !mobile; localStorage.pb_mobile = mobile ? '1' : '0'; sendResize(); } },
    small && { icon: 'prohibit', label: 'Ad blocker', end: abOn ? (usingUbol ? 'uBlock Lite' : 'Ghostery') + ' · ' + abN + ' blocked' : 'Off', run: () => send({ type: 'adblock', on: !abOn }) },
    small && { icon: muted ? 'speaker-slash' : 'speaker-high', label: 'Sound', end: muted ? 'Off' : 'On', run: flipMute },
    small && { icon: 'cube-focus', label: 'X-ray', run: Xray.toggle },
    small && { icon: 'users-three', label: 'Watch together', end: party.guests.length ? party.guests.length + ' here' : '', run: openShare },
    { icon: 'broadcast', label: 'WebRTC video', end: Stream.label, run: Stream.toggle },
    { icon: 'mouse-scroll', label: 'Predict scrolling', end: ResponseFX.enabled() ? 'On' : 'Off', run: ResponseFX.toggle },
    { icon: 'sun-dim', label: 'Ambient glow', end: Glow.on ? 'On' : 'Off', run: () => Glow.set(!Glow.on) },
    { icon: 'corners-out', label: (document.fullscreenElement || cssFullscreen) ? 'Exit full screen' : 'Full screen', run: toggleFullscreen },
    '-',
    { icon: 'trash', label: 'Delete session', danger: true, run: removeCurrent },
  ], 'More');
}

/* ---------- downloads ---------- */
const fetched = new Set(); // already saved to this device
function saveFile(id) {
  fetched.add(id);
  const a = el('a', { href: `/api/sessions/${sid}/files/${id}`, download: '' });
  document.body.append(a); a.click(); a.remove();
}
function drawDownloads() {
  const busy = downloads.filter((d) => d.state === 'inProgress').length;
  $('#dlBtn').classList.toggle('hidden', !downloads.length);
  $('#dlCnt').textContent = busy; $('#dlCnt').classList.toggle('hidden', !busy);
  if (Side.shows('downloads')) Side.draw();
}
$('#dlBtn').onclick = () => Side.show('downloads');

/* ---------- questions from the page ---------- */
const quietClose = (id) => { if ($(id).open) { $(id).dataset.quiet = 1; $(id).close(); } };
function pageDialog(m) {
  const d = $('#pageDlg');
  $('#pageDlgTitle').textContent = (m.host || 'This page') + ' says';
  $('#pageDlgBody').textContent = m.message;
  const inp = $('#pageDlgInput');
  inp.classList.toggle('hidden', m.kind !== 'prompt'); inp.value = m.value;
  $('#pageDlgNo').classList.toggle('hidden', m.kind === 'alert');
  let ok = m.kind === 'alert';
  d.querySelector('form').onsubmit = (e) => { e.preventDefault(); ok = true; d.close(); };
  $('#pageDlgNo').onclick = () => d.close();
  d.onclose = () => { if (d.dataset.quiet) { delete d.dataset.quiet; return; } send({ type: 'dialog', ok, text: m.kind === 'prompt' ? inp.value : undefined }); focusPage(); };
  if (!d.open) d.showModal();
  if (m.kind === 'prompt') { inp.focus(); inp.select(); } else $('#pageDlgYes').focus();
}
function fileDialog(multiple) {
  const d = $('#upDlg'), f = $('#upFile'), note = 'Files you choose are sent to this session and removed when it is paused or deleted.';
  $('#upTitle').textContent = multiple ? 'This page wants files' : 'This page wants a file';
  $('#upBody').textContent = note;
  $('#upYes').disabled = false;
  f.multiple = multiple; f.value = '';
  let ids = [], xhr = null;
  $('#upYes').onclick = () => f.click();
  $('#upNo').onclick = () => d.close();
  f.onchange = async () => {
    if (!f.files.length) return;
    $('#upYes').disabled = true;
    try {
      const got = [];
      for (const file of f.files) {
        got.push(await new Promise((res, rej) => {
          xhr = new XMLHttpRequest();
          xhr.open('POST', `/api/sessions/${sid}/upload?name=${encodeURIComponent(file.name)}`);
          xhr.upload.onprogress = (e) => { $('#upBody').textContent = `Sending ${file.name}: ${Math.round(e.loaded / (e.total || 1) * 100)}%`; };
          xhr.onload = () => { let j = {}; try { j = JSON.parse(xhr.responseText); } catch {} if (xhr.status === 200) res(j.id); else rej(new Error(j.error || 'The file could not be sent.')); };
          xhr.onerror = () => rej(new Error('The file could not be sent.'));
          xhr.onabort = () => rej(new Error(''));
          xhr.send(file);
        }));
      }
      ids = got;
      d.close();
    } catch (e) { $('#upBody').textContent = e.message || note; $('#upYes').disabled = false; }
  };
  d.onclose = () => { if (xhr && xhr.readyState !== 4) xhr.abort(); if (d.dataset.quiet) { delete d.dataset.quiet; return; } send({ type: 'files', ids }); focusPage(); };
  if (!d.open) d.showModal();
}

/* ---------- right-click menu ---------- */
let menuAt = { x: 0, y: 0 };
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch {} // needs https or localhost
  const back = document.activeElement;
  const t = el('textarea', { style: 'position:fixed;opacity:0' });
  t.value = text; document.body.append(t); t.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch {}
  t.remove(); if (back) back.focus({ preventScroll: true });
  return ok;
}
const copyItem = (label, ic, text) => ({ icon: ic, label, run: async () => { if (!(await copyText(text))) toast('Your browser did not allow copying.'); focusPage(); } });
async function pasteHere() {
  focusPage();
  try { const text = await navigator.clipboard.readText(); if (text) send({ type: 'paste', text }); } catch { toast('Your browser did not allow pasting here. Press Ctrl+V instead.'); }
}
function pageMenu(m) {
  const short = m.sel.length > 24 ? m.sel.slice(0, 24) + '...' : m.sel;
  const imgWeb = /^https?:/.test(m.img);
  openMenu(menuAt, [
    m.link && { icon: 'arrow-square-out', label: 'Open link in new tab', run: () => send({ type: 'tab-new', url: m.link, background: true, child: true }) },
    m.link && copyItem('Copy link', 'link', m.link),
    m.link && '-',
    imgWeb && { icon: 'image', label: 'Open image in new tab', run: () => send({ type: 'tab-new', url: m.img, background: true, child: true }) },
    m.img && { icon: 'download-simple', label: 'Save image', run: () => send({ type: 'save-image', url: m.img }) },
    imgWeb && copyItem('Copy image address', 'link', m.img),
    m.img && '-',
    m.edit && m.sel && { icon: 'scissors', label: 'Cut', run: () => { send({ type: 'edit', key: 'x' }); focusPage(); } },
    m.sel && copyItem('Copy', 'copy', m.sel),
    m.edit && { icon: 'clipboard', label: 'Paste', run: pasteHere },
    m.edit && { icon: 'selection-all', label: 'Select all', run: () => { send({ type: 'edit', key: 'a' }); focusPage(); } },
    m.sel && !m.edit && { icon: 'magnifying-glass', label: `Search for "${short.replace(/\s+/g, ' ')}"`, run: () => send({ type: 'tab-new', url: m.sel.slice(0, 300), search: true, child: true }) },
    '-',
    !m.link && !m.img && !m.sel && !m.edit && { icon: 'arrow-left', label: 'Back', run: actions.back },
    !m.link && !m.img && !m.sel && !m.edit && { icon: 'arrow-right', label: 'Forward', run: actions.forward },
    { icon: 'arrow-clockwise', label: 'Reload', run: () => send({ type: 'reload' }) },
  ], 'Page menu');
}

/* ---------- find in page ---------- */
function openFind() { $('#findbar').classList.remove('hidden'); $('#findq').focus(); $('#findq').select(); if ($('#findq').value) find(0); }
function closeFind(quiet) {
  if ($('#findbar').classList.contains('hidden')) return;
  $('#findbar').classList.add('hidden'); $('#findn').textContent = '';
  if (!quiet) { send({ type: 'find', q: '' }); focusPage(); }
}
const find = (step) => send({ type: 'find', q: $('#findq').value, step });
let findT;
$('#findq').addEventListener('input', () => { clearTimeout(findT); findT = setTimeout(() => find(0), 120); });
$('#findq').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); find(e.shiftKey ? -1 : 1); } });
$('#findPrev').onclick = () => find(-1);
$('#findNext').onclick = () => find(1);
$('#findClose').onclick = () => closeFind();
