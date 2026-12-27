// Mouse, touch and keyboard for the remote page.
const pos = (e) => { // also correct while pinch-zoomed, because the canvas itself is what gets transformed
  const r = canvas.getBoundingClientRect();
  return { x: Math.round((e.clientX - r.left) * (remoteW / r.width)), y: Math.round((e.clientY - r.top + ResponseFX.offset) * (remoteH / r.height)) };
};
const mods = (e) => ({ alt: e.altKey, ctrl: e.ctrlKey, meta: e.metaKey, shift: e.shiftKey });

/* ---------- mouse ---------- */
const btn = (e) => (e.button === 2 ? 'right' : e.button === 1 ? 'middle' : 'left');
let lastMove = 0, held = new Set();
canvas.addEventListener('mousemove', (e) => {
  ResponseFX.pointer(pos(e));
  const t = performance.now();
  if (t - lastMove < 8) return;
  lastMove = t;
  send({ type: 'mm', ...pos(e), ...mods(e) });
});
canvas.addEventListener('mousedown', (e) => {
  canvas.focus({ preventScroll: true }); e.preventDefault();
  if (e.button === 3 || e.button === 4) return;
  if (e.button === 2) menuAt = { x: e.clientX, y: e.clientY };
  held.add(e.button);
  send({ type: 'mm', ...pos(e), ...mods(e) });
  send({ type: 'md', button: btn(e), clicks: e.detail || 1, ...pos(e), ...mods(e) });
});
addEventListener('mouseup', (e) => {
  if (!inBrowser()) return;
  if (e.button === 3 || e.button === 4) { if (e.target === canvas) { e.preventDefault(); actions[e.button === 3 ? 'back' : 'forward'](); } return; }
  if (!held.delete(e.button)) return; // also released outside the page, so nothing stays "pressed"
  if (e.target === canvas) e.preventDefault();
  send({ type: 'mu', button: btn(e), clicks: e.detail || 1, ...pos(e), ...mods(e) });
});
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (e.ctrlKey) { if (Math.abs(e.deltaY) >= 40) stepZoom(e.deltaY < 0 ? 1 : -1); return; }
  const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? remoteH : 1;
  ResponseFX.scroll({ type: 'wh', ...pos(e), dx: e.deltaX * k, dy: e.deltaY * k, ...mods(e) });
}, { passive: false });

/* ---------- touch: tap = click, hold = right-click, drag = scroll with momentum, two fingers = zoom ---------- */
const view = { s: 1, x: 0, y: 0 }; // pinch zoom happens on this device, so it is instant
function applyView() {
  view.s = Math.min(5, Math.max(1, view.s));
  view.x = Math.min(0, Math.max(stage.clientWidth * (1 - view.s), view.x));
  view.y = Math.min(0, Math.max(stage.clientHeight * (1 - view.s), view.y));
  canvas.style.transform = view.s === 1 ? '' : `translate(${view.x}px, ${view.y}px) scale(${view.s})`;
}
function resetView() { view.s = 1; view.x = view.y = 0; applyView(); }

let tc = null, pinch = null, inertia = 0, holdTimer = 0;
const mid = (t) => { const r = stage.getBoundingClientRect(); return { x: (t[0].clientX + t[1].clientX) / 2 - r.left, y: (t[0].clientY + t[1].clientY) / 2 - r.top, d: Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY) }; };
// Keep the centre available for horizontal scrolling, sliders and maps.
const swipeCue = el('div', { id: 'swipeCue', hidden: true, 'aria-hidden': 'true' });
stage.append(swipeCue);
function edgeStart(t) {
  if (view.s !== 1) return 0;
  const r = canvas.getBoundingClientRect(), zone = Math.min(48, r.width * .12);
  return t.clientX - r.left < zone ? 1 : r.right - t.clientX < zone ? -1 : 0;
}
function edgeProgress(t) {
  const distance = (t.clientX - tc.sx) * tc.edge;
  const threshold = Math.min(96, Math.max(60, stage.clientWidth * .19));
  const progress = Math.max(0, Math.min(1, distance / threshold));
  const ready = progress === 1 && Math.abs(t.clientY - tc.sy) < distance;
  swipeCue.classList.toggle('ready', ready);
  swipeCue.style.opacity = String(.45 + progress * .55);
  swipeCue.style.transform = calm.matches ? '' : 'translateX(' + tc.edge * (progress - 1) * 38 + 'px)';
  return ready;
}
function cancelTouch() {
  clearTimeout(holdTimer);
  cancelAnimationFrame(inertia);
  swipeCue.hidden = true;
  tc = pinch = barStart = null;
}
addEventListener('blur', cancelTouch);
document.addEventListener('visibilitychange', cancelTouch);

canvas.addEventListener('touchstart', (e) => {
  e.preventDefault();
  cancelTouch();
  if (document.activeElement === urlEl) urlEl.blur();
  if (e.touches.length === 2) { tc = null; const m = mid(e.touches); pinch = { ...m, s: view.s, vx: view.x, vy: view.y }; return; }
  if (e.touches.length > 1) return;
  const t = e.touches[0];
  tc = { edge: edgeStart(t), tab: activeId, sx: t.clientX, sy: t.clientY, x: t.clientX, y: t.clientY, moved: false, held: false, vx: 0, vy: 0, t: performance.now() };
  holdTimer = setTimeout(() => {
    if (!tc || tc.moved) return;
    tc.held = true;
    menuAt = { x: tc.sx, y: tc.sy };
    if (navigator.vibrate) navigator.vibrate(12);
    const p = pos({ clientX: tc.sx, clientY: tc.sy });
    send({ type: 'mm', ...p });
    send({ type: 'md', button: 'right', clicks: 1, ...p });
    send({ type: 'mu', button: 'right', clicks: 1, ...p });
  }, 480);
}, { passive: false });
canvas.addEventListener('touchmove', (e) => {
  e.preventDefault();
  if (pinch && e.touches.length === 2) {
    const m = mid(e.touches);
    view.s = Math.min(5, Math.max(1, pinch.s * m.d / pinch.d));
    const k = view.s / pinch.s;
    view.x = m.x - (pinch.x - pinch.vx) * k; view.y = m.y - (pinch.y - pinch.vy) * k;
    return applyView();
  }
  if (!tc || tc.held) return;
  const t = e.touches[0], now = performance.now(), dt = Math.max(1, now - tc.t);
  if (!tc.moved && Math.hypot(t.clientX - tc.sx, t.clientY - tc.sy) < 8) return;
  if (!tc.moved && tc.edge && (t.clientX - tc.sx) * tc.edge > 1.7 * Math.abs(t.clientY - tc.sy)) {
    tc.swiping = true;
    swipeCue.replaceChildren(icon(tc.edge > 0 ? 'arrow-left' : 'arrow-right'));
    swipeCue.classList.toggle('right', tc.edge < 0);
    swipeCue.style.top = Math.max(8, Math.min(stage.clientHeight - 52, tc.sy - stage.getBoundingClientRect().top - 22)) + 'px';
    swipeCue.hidden = false;
  }
  tc.moved = true;
  clearTimeout(holdTimer);
  if (tc.swiping) { edgeProgress(t); return; }
  let dx = tc.x - t.clientX, dy = tc.y - t.clientY;
  if (view.s > 1) { // move around the zoomed picture first; at its edge the page itself scrolls
    const ox = view.x, oy = view.y;
    view.x -= dx; view.y -= dy; applyView();
    dx = (dx - (ox - view.x)) / view.s; dy = (dy - (oy - view.y)) / view.s;
  }
  if (Math.abs(dx) > 0.01 || Math.abs(dy) > 0.01) ResponseFX.scroll({ type: 'wh', ...pos({ clientX: tc.sx, clientY: tc.sy }), dx, dy });
  tc.vx = dx / dt * 16; tc.vy = dy / dt * 16;
  tc.x = t.clientX; tc.y = t.clientY; tc.t = now;
}, { passive: false });
function touchEnd(e) {
  e.preventDefault();
  clearTimeout(holdTimer);
  if (pinch) { if (!e.touches.length) { pinch = null; if (view.s < 1.05) resetView(); } return; }
  if (!tc) return;
  if (tc.swiping) {
    const action = tc.edge > 0 ? actions.back : actions.forward;
    const commit = e.type === 'touchend' && tc.tab === activeId && edgeProgress(e.changedTouches[0]);
    cancelTouch();
    if (commit) action();
    return;
  }
  const p = pos({ clientX: tc.x, clientY: tc.y });
  if (e.type === 'touchcancel' || tc.held) { /* nothing more to do */ }
  else if (!tc.moved) {
    send({ type: 'mm', ...p });
    send({ type: 'md', button: 'left', clicks: 1, ...p });
    send({ type: 'mu', button: 'left', clicks: 1, ...p });
  } else if (performance.now() - tc.t < 60) {
    let { vx, vy } = tc;
    const step = () => {
      vx *= 0.95; vy *= 0.95;
      if (Math.abs(vx) < 0.4 && Math.abs(vy) < 0.4) return;
      ResponseFX.scroll({ type: 'wh', x: p.x, y: p.y, dx: vx, dy: vy });
      inertia = requestAnimationFrame(step);
    };
    inertia = requestAnimationFrame(step);
  }
  tc = null;
}
canvas.addEventListener('touchend', touchEnd, { passive: false });
canvas.addEventListener('touchcancel', touchEnd, { passive: false });

// A tap still belongs to the toolbar button. Consume only directional drags.
const phonebar = $('#phonebar');
let barStart = null;
phonebar.addEventListener('touchstart', e => {
  const t = e.touches[0];
  barStart = e.touches.length === 1 && t ? { x: t.clientX, y: t.clientY } : null;
}, { passive: true });
phonebar.addEventListener('touchcancel', () => { barStart = null; });
phonebar.addEventListener('touchend', e => {
  if (!barStart || !e.changedTouches.length) return;
  const end = e.changedTouches[0], dx = end.clientX - barStart.x, dy = end.clientY - barStart.y;
  barStart = null;
  if (Math.hypot(dx, dy) < 14) return;
  e.preventDefault();
  if (Math.abs(dx) >= 54 && Math.abs(dx) > 1.5 * Math.abs(dy) && tabs.length > 1) stepTab(dx < 0 ? 1 : -1);
  else if (dy < -44 && -dy > 1.5 * Math.abs(dx)) Side.show('tabs');
}, { passive: false });

/* ---------- shortcuts ---------- */
// Ctrl+T, Ctrl+W and Ctrl+Tab belong to the outer browser unless we are in full screen, so Alt works for them too.
function shortcut(e) {
  if (!inBrowser() || document.querySelector('dialog[open]') || menuEl.matches(':popover-open')) return false;
  const altGr = e.getModifierState('AltGraph');
  const ctrl = (e.ctrlKey || e.metaKey) && !e.altKey, alt = e.altKey && !e.ctrlKey && !e.metaKey && !altGr;
  const k = e.key.toLowerCase();
  const newTab = () => send({ type: 'tab-new' }), closeTab = () => send({ type: 'tab-close', id: activeId });
  if (ctrl) {
    if (k === 'l') return urlEl.focus(), true;
    if (k === 't' && !e.shiftKey) return newTab(), true;
    if (k === 'w') return closeTab(), true;
    if (k === 'r') return send({ type: 'reload' }), true;
    if (k === 'f') return openFind(), true;
    if (k === 'tab') return stepTab(e.shiftKey ? -1 : 1), true;
    if (k === '+' || k === '=') return stepZoom(1), true;
    if (k === '-') return stepZoom(-1), true;
    if (k === '0') return setZoom(1), true;
  }
  if (alt) {
    if (e.code === 'KeyT') return newTab(), true;
    if (e.code === 'KeyW') return closeTab(), true;
    if (e.code === 'KeyH') return Side.show('history'), true;
    if (e.code === 'KeyX') return Xray.press(e), true;
    if (k === 'arrowleft') return actions.back(), true;
    if (k === 'arrowright') return actions.forward(), true;
    const n = /^Digit([1-9])$/.exec(e.code);
    if (n) { const t = n[1] === '9' ? tabs[tabs.length - 1] : tabs[n[1] - 1]; if (t) send({ type: 'tab-go', id: t.id }); return true; }
  }
  if (k === 'f5') return send({ type: 'reload' }), true;
  if (k === 'f6') return urlEl.focus(), true;
  if (k === 'f3' || (ctrl && k === 'g')) { if ($('#findbar').classList.contains('hidden')) openFind(); else find(e.shiftKey ? -1 : 1); return true; }
  if (k === 'escape') {
    if (Xray.open) return Xray.hide(), true;
    if (!$('#findbar').classList.contains('hidden')) return closeFind(), true;
    if (tab() && tab().loading && document.activeElement !== urlEl) return send({ type: 'stop' }), true;
  }
  return false;
}
addEventListener('keydown', (e) => { if (shortcut(e)) { e.preventDefault(); e.stopImmediatePropagation(); } }, true);

/* ---------- keyboard ---------- */
const isPaste = (e) => (e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'v';
const keyMsg = (type, e) => {
  const m = { type, key: e.key, code: e.code, keyCode: e.keyCode, ...mods(e) };
  // AltGr characters (like @ on a German keyboard) arrive as Ctrl+Alt on Windows. They are plain text.
  if (e.getModifierState('AltGraph') && [...e.key].length === 1) m.ctrl = m.alt = false;
  return m;
};
canvas.addEventListener('keydown', (e) => { if (isPaste(e)) return; e.preventDefault(); send(keyMsg('kd', e)); });
canvas.addEventListener('keyup', (e) => { if (isPaste(e)) return; e.preventDefault(); send(keyMsg('ku', e)); });
document.addEventListener('paste', (e) => {
  const a = document.activeElement;
  if (!inBrowser() || (a !== kb && /^(INPUT|TEXTAREA)$/.test(a && a.tagName))) return;
  e.preventDefault(); send({ type: 'paste', text: e.clipboardData.getData('text') });
});

/* ---------- on-screen keyboard (phones / tablets) ---------- */
$('#kbBtn').onpointerdown = (e) => e.preventDefault(); // don't steal focus before we look at it
$('#kbBtn').onclick = () => { if (document.activeElement === kb) kb.blur(); else kb.focus(); };
const press = (key, code, keyCode) => { send({ type: 'kd', key, code, keyCode }); send({ type: 'ku', key, code, keyCode }); };
kb.addEventListener('beforeinput', (e) => {
  if (e.inputType === 'deleteContentBackward') { e.preventDefault(); press('Backspace', 'Backspace', 8); }
  else if (e.inputType === 'insertLineBreak' || e.inputType === 'insertParagraph') { e.preventDefault(); press('Enter', 'Enter', 13); }
});
kb.addEventListener('input', (e) => {
  if (e.inputType && e.inputType.startsWith('insert') && kb.value) send({ type: 'text', text: kb.value });
  kb.value = '';
});
for (const [ev, type] of [['keydown', 'kd'], ['keyup', 'ku']]) {
  kb.addEventListener(ev, (e) => {
    if (e.key.length > 1 && !['Backspace', 'Enter', 'Unidentified', 'Process', 'Dead'].includes(e.key)) { e.preventDefault(); send(keyMsg(type, e)); }
  });
}
let editTimer;
function onEditing(isOn) {
  if (!touchDevice) return;
  clearTimeout(editTimer);
  editTimer = setTimeout(() => { if (isOn) kb.focus(); else if (document.activeElement === kb) kb.blur(); }, 120);
}
