// The guest page: shows a session someone shared, their pointers, and takes control when allowed.
const $ = (s) => document.querySelector(s);
const canvas = $('#screen'), ctx = canvas.getContext('2d', { alpha: false }), stage = $('#stage'), kb = $('#kb');
const token = location.hash.slice(1), store = 'pb_watch_' + token.slice(0, 12);
let ws = null, name = '', pass = '', myId = '', mine = false, asked = false, retry = 0, over = false, view = { w: 1280, h: 720 };
const send = (o) => ws && ws.readyState === 1 && ws.send(JSON.stringify(o));
try { const s = JSON.parse(sessionStorage[store] || '{}'); name = s.name || ''; pass = s.pass || ''; } catch {}

/* ---------- what is covering the picture ---------- */
function cover(head, text, ic) {
  $('#wCover').classList.toggle('hidden', !head);
  if (!head) return;
  $('#wJoin').classList.add('hidden'); $('#wState').classList.remove('hidden');
  $('#wHead').textContent = head; $('#wText').textContent = text || ''; $('#wState .ph').className = 'ph ph-' + (ic || 'hourglass-medium');
}
const finish = (head, text, ic) => { over = true; People.clear(); setMine(false); closeAudio(); $('#wAsk').classList.add('hidden'); $('#faces').textContent = ''; $('#wTitle').textContent = 'Watch together'; $('#wHost').textContent = ''; ctx.fillRect(0, 0, canvas.width, canvas.height); cover(head, text, ic); };

/* ---------- connection ---------- */
let inside = false, away = false;
function connect() {
  got = 0;
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/watch?acks=1&t=${token}&name=${encodeURIComponent(name)}&pass=${pass}`);
  ws.binaryType = 'arraybuffer';
  ws.onclose = () => {
    if (over) return;
    setMine(false); inside = false;
    cover('Connection lost', 'Trying again.', 'plugs');
    setTimeout(connect, Math.min(1000 * ++retry, 5000));
  };
  ws.onmessage = (e) => {
    if (typeof e.data === 'string') { const m = JSON.parse(e.data); if (on[m.type]) on[m.type](m); return; }
    const t = new Uint8Array(e.data, 0, 1)[0];
    if (t === 2) playPcm(e.data); else { got++; picture.note(e.data); latest = e.data; if (decoding < 4) pump(); }
  };
}
const status = () => { if (inside) cover(away ? 'They stepped away' : '', 'The page comes back when they do.', 'coffee'); };
const on = {
  waiting() { cover('Waiting to be let in', 'They can see that you\'re here.'); },
  in(m) { retry = 0; myId = m.id; pass = m.pass; sessionStorage[store] = JSON.stringify({ name, pass }); inside = true; $('#wAsk').classList.remove('hidden'); status(); },
  away(m) { away = m.on; status(); },
  declined() { delete sessionStorage[store]; finish('You are not in this session', 'They didn\'t let you in, or removed you.', 'hand-palm'); },
  ended() { finish('This session is no longer shared', 'Ask for a new link if you want to watch again.', 'moon'); },
  full() { finish('This session is full', 'Try again when someone has left.', 'users-three'); },
  page(m) {
    view = { w: m.w, h: m.h };
    $('#wTitle').textContent = m.blank ? 'New tab' : m.title || m.host; $('#wHost').textContent = m.blank ? '' : m.host;
    document.title = (m.title || m.host || 'Watch together');
    layout();
  },
  people(m) {
    const others = m.list.filter((p) => p.id !== myId);
    People.roster([{ id: 'owner', name: 'Host', color: '#f3f3f4' }, ...others]);
    const faces = $('#faces'); faces.textContent = '';
    for (const p of m.list) { const f = document.createElement('span'); f.className = 'face'; f.style.setProperty('--who', p.color); f.textContent = [...p.name][0].toUpperCase(); f.title = p.name + (p.id === myId ? ' (you)' : '') + (m.driver === p.id ? ', has control' : ''); if (m.driver === p.id) f.dataset.on = ''; faces.append(f); }
    asked = (m.list.find((p) => p.id === myId) || {}).wants;
    setMine(m.driver === myId);
  },
  ptr(m) { People.move(m); }, tap(m) { People.tap(m); }, 'ptr-gone'(m) { People.gone(m); },
  cursor(m) { if (mine) canvas.style.cursor = m.cursor; },
  editing(m) { if (mine && matchMedia('(pointer: coarse)').matches) { if (m.on) kb.focus(); else kb.blur(); } },
};
function setMine(v) {
  if (v !== mine) { mine = v; canvas.style.cursor = ''; document.body.classList.toggle('mine', v); if (v) canvas.focus({ preventScroll: true }); else kb.blur(); }
  $('#wNav').classList.toggle('hidden', !v);
  $('#wAsk span').textContent = v ? 'Give back control' : asked ? 'Asked for control' : 'Ask for control';
}
$('#wAsk').onclick = () => { send({ type: mine || asked ? 'release' : 'ask' }); };
for (const b of document.querySelectorAll('[data-k]')) b.onclick = () => { send({ type: b.dataset.k }); canvas.focus({ preventScroll: true }); };
const syncMute = () => { $('#wMute i').className = 'ph ph-speaker-' + (muted ? 'slash' : 'high'); $('#wMute').setAttribute('aria-pressed', muted); $('#wMute').title = muted ? 'Sound off' : 'Sound on'; };
$('#wMute').onclick = () => { setMuted(!muted); syncMute(); }; syncMute();

/* ---------- picture ---------- */
const picture = makePicture(ctx);
let latest = null, decoding = 0, got = 0, order = 0, drawn = 0;
async function pump() { // a few pictures are unpacked side by side, see view.js
  decoding++;
  while (latest) {
    const ab = latest, n = got, from = ws, mine = ++order;
    latest = null;
    try {
      const bmp = await createImageBitmap(new Blob([new Uint8Array(ab, 1)], { type: 'image/jpeg' }));
      if (!over && from === ws && mine > drawn) {
        drawn = mine;
        if (canvas.width !== bmp.width || canvas.height !== bmp.height) { if (bmp.width >= canvas.width || Math.abs(bmp.width / bmp.height - canvas.width / canvas.height) > 0.02) { canvas.width = bmp.width; canvas.height = bmp.height; picture.forget(); } }
        picture.paint(bmp, ab);
        Glow.paint();
      } else bmp.close();
    } catch {}
    if (from === ws) send({ type: 'seen', n });
  }
  decoding--;
}
function layout() { // as large as fits, same shape as the owner's page
  const W = stage.clientWidth, H = stage.clientHeight, k = Math.min(W / view.w, H / view.h);
  Object.assign(canvas.style, { width: view.w * k + 'px', height: view.h * k + 'px', left: (W - view.w * k) / 2 + 'px', top: (H - view.h * k) / 2 + 'px' });
}
new ResizeObserver(layout).observe(stage);

/* ---------- pointing and controlling ---------- */
const pos = (e) => { const r = canvas.getBoundingClientRect(); return { x: (e.clientX - r.left) / r.width * view.w, y: (e.clientY - r.top) / r.height * view.h }; };
const mods = (e) => ({ alt: e.altKey, ctrl: e.ctrlKey, meta: e.metaKey, shift: e.shiftKey });
const btn = (e) => (e.button === 2 ? 'right' : e.button === 1 ? 'middle' : 'left');
let lastMove = 0, finger = null;
const held = new Set();
canvas.addEventListener('pointermove', (e) => {
  if (e.pointerType === 'touch') {
    if (!finger || finger.id !== e.pointerId) return;
    if (!finger.moved && Math.hypot(e.clientX - finger.sx, e.clientY - finger.sy) < 8) return;
    finger.moved = true;
    if (mine) send({ type: 'wh', ...pos({ clientX: finger.sx, clientY: finger.sy }), dx: finger.x - e.clientX, dy: finger.y - e.clientY }); else send({ type: 'mm', ...pos(e) });
    finger.x = e.clientX; finger.y = e.clientY;
    return;
  }
  const t = performance.now();
  if (t - lastMove < 8) return;
  lastMove = t;
  send({ type: 'mm', ...pos(e), ...mods(e) });
});
canvas.addEventListener('pointerdown', (e) => {
  e.preventDefault(); canvas.focus({ preventScroll: true });
  if (e.pointerType === 'touch') { if (!finger) finger = { id: e.pointerId, sx: e.clientX, sy: e.clientY, x: e.clientX, y: e.clientY, moved: false }; return; }
  if (e.button > 2) return;
  canvas.setPointerCapture(e.pointerId);
  send({ type: 'mm', ...pos(e), ...mods(e) });
  if (!mine) return send({ type: 'tap', ...pos(e) });
  held.add(e.button);
  send({ type: 'md', button: btn(e), clicks: 1, ...pos(e), ...mods(e) });
});
const up = (e) => {
  if (e.pointerType === 'touch') {
    if (!finger || finger.id !== e.pointerId) return;
    const f = finger; finger = null;
    if (f.moved || e.type === 'pointercancel') return;
    send({ type: 'mm', ...pos(e) });
    if (!mine) return send({ type: 'tap', ...pos(e) });
    send({ type: 'md', button: 'left', clicks: 1, ...pos(e) }); send({ type: 'mu', button: 'left', clicks: 1, ...pos(e) });
    return;
  }
  if (held.delete(e.button)) send({ type: 'mu', button: btn(e), clicks: 1, ...pos(e), ...mods(e) });
};
canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
canvas.addEventListener('dblclick', (e) => { if (mine) { send({ type: 'md', button: 'left', clicks: 2, ...pos(e) }); send({ type: 'mu', button: 'left', clicks: 2, ...pos(e) }); } });
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (!mine || e.ctrlKey) return;
  const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? view.h : 1;
  send({ type: 'wh', ...pos(e), dx: e.deltaX * k, dy: e.deltaY * k, ...mods(e) });
}, { passive: false });
for (const [ev, type] of [['keydown', 'kd'], ['keyup', 'ku']]) {
  canvas.addEventListener(ev, (e) => {
    if (!mine || e.key === 'Tab' && e.shiftKey || ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'v')) return; // Shift+Tab always leads back to the buttons
    e.preventDefault();
    const m = { type, key: e.key, code: e.code, keyCode: e.keyCode, ...mods(e) };
    if (e.getModifierState('AltGraph') && [...e.key].length === 1) m.ctrl = m.alt = false;
    send(m);
  });
}
document.addEventListener('paste', (e) => { if (!mine || e.target.closest('.field')) return; e.preventDefault(); send({ type: 'paste', text: e.clipboardData.getData('text') }); });
$('#wKeys').onpointerdown = (e) => e.preventDefault();
$('#wKeys').onclick = () => { if (document.activeElement === kb) kb.blur(); else kb.focus(); };
const press = (key, keyCode) => { send({ type: 'kd', key, code: key, keyCode }); send({ type: 'ku', key, code: key, keyCode }); };
kb.addEventListener('beforeinput', (e) => {
  if (e.inputType === 'deleteContentBackward') { e.preventDefault(); press('Backspace', 8); } else if (/^insert(LineBreak|Paragraph)$/.test(e.inputType)) { e.preventDefault(); press('Enter', 13); }
});
kb.addEventListener('input', () => { if (kb.value) send({ type: 'text', text: kb.value }); kb.value = ''; });

/* ---------- start ---------- */
$('#wJoin').addEventListener('submit', (e) => { e.preventDefault(); name = $('#wName').value.trim(); if (!name) return; localStorage.pb_name = name; cover('Connecting'); connect(); });
$('#wName').value = name || localStorage.pb_name || '';
ctx.fillStyle = '#000';
layout();
if (!/^[a-f0-9]{32}$/.test(token)) finish('This link is not complete', 'Ask for it again and open the whole link.', 'link-break');
else if (pass) { cover('Connecting'); connect(); } else $('#wName').focus();
