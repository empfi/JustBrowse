// Shared helpers: requests, dialogs, menus, toasts, preferences.
const $ = (s) => document.querySelector(s);
const api = (path, opt) => fetch('/api' + path, opt).then(async (r) => {
  if (r.status === 401) { location.href = '/login' + location.hash; return new Promise(() => {}); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'The server answered with error ' + r.status + '.');
  return j;
});
const sendJson = (method, body) => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
const el = (tag, props = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === false) continue;
    if (k.startsWith('on')) n[k] = v; else if (k === 'class') n.className = v; else n.setAttribute(k, v === true ? '' : v);
  }
  n.append(...kids.filter((x) => x !== null && x !== undefined && x !== false));
  return n;
};
const icon = (name, fill) => el('i', { class: (fill ? 'ph-fill' : 'ph') + ' ph-' + name, 'aria-hidden': 'true' });
const host = (u) => { try { return new URL(u).host.replace(/^www\./, ''); } catch { return u || ''; } };
const isBlank = (u) => !u || /^about:/.test(u);
const ago = (t) => {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return m + ' min ago';
  const h = Math.round(m / 60);
  if (h < 24) return h + ' h ago';
  const d = Math.round(h / 24);
  return d === 1 ? 'yesterday' : d < 30 ? d + ' days ago' : new Date(t).toLocaleDateString();
};
const size = (b) => (b < 1024 ? b + ' B' : b < 1048576 ? Math.round(b / 1024) + ' KB' : b < 1073741824 ? (b / 1048576).toFixed(1) + ' MB' : (b / 1073741824).toFixed(2) + ' GB');
const phone = matchMedia('(max-width: 640px)');
const touchDevice = matchMedia('(hover: none) and (pointer: coarse)').matches;

/* ---------- motion ---------- */
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const moves = () => typeof gsap !== 'undefined' && !reduced.matches && !document.hidden;

/* ---------- toasts ---------- */
function toast(msg, ok, action) {
  const box = $('#toasts');
  const t = el('div', { class: 'toast' + (ok ? ' ok' : '') }, icon(ok ? 'check-circle' : 'warning-circle'), el('span', {}, msg));
  let going = false;
  const gone = () => { t.remove(); if (!box.children.length && box.matches(':popover-open')) box.hidePopover(); };
  const done = () => {
    if (going) return;
    going = true;
    if (moves()) gsap.to(t, { opacity: 0, y: 10, scale: 0.97, duration: 0.18, ease: 'power2.in', onComplete: gone }); else gone();
  };
  if (action) t.append(el('button', { type:'button', onclick: () => { action.run(); done(); } }, action.label));
  t.append(el('button', { class: 'ib', type: 'button', 'aria-label': 'Close', onclick: done }, icon('x')));
  if (box.matches(':popover-open')) box.hidePopover(); // reopen so it sits above anything opened since
  box.append(t);
  box.showPopover();
  if (moves()) gsap.from(t, { opacity: 0, y: 18, scale: 0.96, duration: 0.35, ease: 'power3.out', clearProps: 'all' });
  const later = () => setTimeout(() => (t.matches(':focus-within, :hover') ? later() : done()), 5000);
  later();
}

/* ---------- dialogs ---------- */
if (!('closedBy' in HTMLDialogElement.prototype)) {
  for (const d of document.querySelectorAll('dialog[closedby="any"]')) {
    d.addEventListener('click', (e) => {
      if (e.target !== d) return;
      const r = d.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) d.close();
    });
  }
}
function confirmDialog(title, body, yes) {
  return new Promise((resolve) => {
    const d = $('#dlg');
    let ok = false;
    $('#dlgTitle').textContent = title; $('#dlgBody').textContent = body; $('#dlgYes').textContent = yes;
    $('#dlgYes').onclick = () => { ok = true; d.close(); };
    $('#dlgNo').onclick = () => d.close();
    d.onclose = () => resolve(ok);
    d.showModal();
    $('#dlgNo').focus();
  });
}
const rowButton = ({ img, ic, title, sub, end, run }) => el('button', { type: 'button', onclick: run },
  img ? el('img', { src: img, alt: '', loading: 'lazy', onerror: (e) => e.target.replaceWith(icon(ic || 'globe-simple')) }) : icon(ic || 'globe-simple'),
  el('div', { class: 't' }, el('b', {}, title), sub ? el('span', {}, sub) : null), end ? el('time', {}, end) : null);

/* ---------- menus ---------- */
// items: { icon, label, run, end, keys, danger, fill } | '-' | a ready element. at: an element or { x, y }.
const menuEl = $('#menu'), menuItems = $('#menuItems');
let menuFrom = null, pressed = null;
// Pressing the button of an open menu closes it; the click that follows must not open it again.
addEventListener('pointerdown', (e) => { pressed = menuFrom && menuEl.matches(':popover-open') && menuFrom.contains(e.target) ? menuFrom : null; }, true);
function openMenu(at, items, label) {
  const src = at instanceof Element ? at : null;
  if (src && pressed === src) { pressed = null; if (menuEl.matches(':popover-open')) menuEl.hidePopover(); return; }
  if (menuEl.matches(':popover-open')) menuEl.hidePopover();
  menuItems.textContent = '';
  menuItems.setAttribute('aria-label', label || 'Menu');
  for (const it of items) {
    if (!it) continue;
    if (it === '-') { if (menuItems.lastChild && menuItems.lastChild.tagName !== 'HR') menuItems.append(el('hr', { 'aria-hidden': 'true' })); continue; }
    if (it instanceof Element) { menuItems.append(it); continue; }
    menuItems.append(el('button', { type: 'button', class: it.danger ? 'danger' : undefined, role: 'checked' in it ? 'menuitemradio' : undefined, 'aria-checked': 'checked' in it ? String(it.checked) : undefined, onclick: () => { menuEl.hidePopover(); it.run(); } },
      it.img ? el('img', { src: it.img, alt: '' }) : icon(it.icon, it.fill), it.label, it.checked ? el('i', { class: 'ph ph-check end', 'aria-hidden': 'true' }) : null, it.end || it.keys ? el('span', { class: 'end' + (it.keys ? ' keys' : ''), 'aria-hidden': it.keys ? 'true' : undefined }, it.end || it.keys) : null));
  }
  if (menuItems.lastChild && menuItems.lastChild.tagName === 'HR') menuItems.lastChild.remove();
  if (!('focusGroup' in HTMLElement.prototype)) {
    menuItems.setAttribute('role', 'menu');
    menuItems.querySelectorAll('button:not([role])').forEach((b) => b.setAttribute('role', 'menuitem'));
  }
  const a = $('#anchor');
  ((src && src.closest('dialog')) || document.body).append(a, menuEl); // an open dialog blocks everything outside it
  const r = src ? src.getBoundingClientRect() : { left: at.x, top: at.y, width: 0, height: 0 };
  Object.assign(a.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
  menuFrom = src;
  menuEl.showPopover({ source: a });
  if (src) src.setAttribute('aria-expanded', 'true');
  if (!CSS.supports('position-area', 'block-end')) {
    const m = menuEl.getBoundingClientRect();
    menuEl.style.setProperty('--x', Math.max(8, Math.min(r.left, innerWidth - m.width - 8)) + 'px');
    menuEl.style.setProperty('--y', (r.top + r.height + m.height + 8 > innerHeight ? Math.max(8, r.top - m.height - 4) : r.top + r.height + 4) + 'px');
  }
  const first = menuItems.querySelector('[aria-checked="true"]') || menuItems.querySelector('button');
  if (first) first.focus({ preventScroll: true });
}
menuEl.addEventListener('toggle', (e) => {
  if (e.newState !== 'closed') return;
  if (menuFrom) menuFrom.setAttribute('aria-expanded', 'false');
});
menuItems.addEventListener('pointermove', (e) => { const b = e.target.closest('button'); if (b && e.pointerType === 'mouse' && document.activeElement !== b) b.focus({ preventScroll: true }); });
menuItems.addEventListener('keydown', (e) => {
  if (e.key === 'Tab') { e.preventDefault(); return menuEl.hidePopover(); }
  const native = 'focusGroup' in HTMLElement.prototype;
  if (!(native ? ['Home', 'End'] : ['ArrowDown', 'ArrowUp', 'Home', 'End']).includes(e.key)) return;
  const all = [...menuItems.querySelectorAll('button')], i = all.indexOf(document.activeElement);
  e.preventDefault();
  all[e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : (i + (e.key === 'ArrowUp' ? -1 : 1) + all.length) % all.length].focus();
});

/* ---------- hints ---------- */
// Shows an element's title in our own style. The title is put aside meanwhile, so the browser doesn't show it as well.
(() => {
  const tip = $('#tip');
  let from = null, text = '', timer = 0, last = 0;
  function hide() {
    clearTimeout(timer);
    if (tip.matches(':popover-open')) { tip.hidePopover(); last = performance.now(); }
    if (from && !from.title) from.title = text;
    from = null;
  }
  function show() {
    if (!from.isConnected || from.getAttribute('aria-expanded') === 'true') return;
    const keys = text.match(/^(.*) \(((?:Ctrl|Alt|Esc)[^)]*)\)$/); // "Reload (Ctrl+R)"
    tip.replaceChildren(keys ? keys[1] : text, ...(keys ? [el('kbd', {}, keys[2])] : []));
    tip.showPopover();
    const r = from.getBoundingClientRect(), t = tip.getBoundingClientRect(), below = r.bottom + 6;
    tip.style.left = Math.max(8, Math.min(innerWidth - t.width - 8, r.left + (r.width - t.width) / 2)) + 'px';
    tip.style.top = (below + t.height + 8 > innerHeight ? r.top - t.height - 6 : below) + 'px';
  }
  function want(e) {
    const n = e.target.closest && e.target.closest('[title]');
    if (n === from && n) return;
    if (from && from.contains(e.target)) return;
    hide();
    if (!n || !n.title || e.pointerType === 'touch') return;
    from = n; text = n.title; n.removeAttribute('title');
    timer = setTimeout(show, performance.now() - last < 300 ? 0 : 450);
  }
  document.addEventListener('pointerover', want);
  document.addEventListener('focusin', (e) => { if (e.target.matches(':focus-visible')) want(e); });
  document.addEventListener('focusout', hide);
  document.documentElement.addEventListener('pointerleave', hide);
  document.addEventListener('pointerdown', hide, true);
  document.addEventListener('keydown', hide, true);
  addEventListener('blur', hide);
})();

/* ---------- search engine ---------- */
let me = { engine: 'duckduckgo' };
const ENGINE_NAMES = { duckduckgo: 'DuckDuckGo', google: 'Google', bing: 'Bing', brave: 'Brave', startpage: 'Startpage', ecosia: 'Ecosia' };
const saveMe = (patch) => api('/me', sendJson('PUT', patch)).then((r) => { me = r; drawMe(); }).catch((e) => toast(e.message));
const meReady = api('/me').then((r) => { me = r; drawMe(); }).catch(() => {});
const engineIcon = (v) => '/engines/' + v + '.svg';
$('#engine').onclick = (e) => openMenu(e.currentTarget, Object.entries(ENGINE_NAMES).map(([v, n]) => ({ img: engineIcon(v), label: n, checked: v === me.engine, run: () => { $('#engine').focus(); if (v !== me.engine) saveMe({ engine: v }); } })), 'Search engine');
function drawMe() {
  $('#engine').replaceChildren(el('img', { src: engineIcon(me.engine), alt: '' }), ENGINE_NAMES[me.engine], icon('caret-down'));
  $('#engine').setAttribute('aria-label', 'Search with ' + ENGINE_NAMES[me.engine]);
}
drawMe();

/* ---------- name, colour and proxy of a session ---------- */
const COLORS = { '': 'None', red: 'Red', orange: 'Orange', yellow: 'Yellow', green: 'Green', blue: 'Blue', pink: 'Pink' };
for (const [c, n] of Object.entries(COLORS)) {
  $('#sColors').append(el('label', { title: n, 'data-c': c }, el('input', { type: 'radio', name: 'color', value: c, 'aria-label': n }), el('i')));
}
$('#sNo').onclick = () => $('#sessDlg').close();
function sessionDialog(title, yes, s, submit) {
  $('#sessDlgTitle').textContent = title; $('#sYes').textContent = yes;
  $('#sName').value = s.name || ''; $('#sProxy').value = s.proxy || ''; $('#sErr').textContent = '';
  $(`#sColors input[value="${s.color || ''}"]`).checked = true;
  $('#sessDlg form').onsubmit = async (e) => {
    e.preventDefault();
    $('#sYes').disabled = true;
    try {
      await submit({ name: $('#sName').value, color: $('#sColors input:checked').value, proxy: $('#sProxy').value.trim() });
      $('#sessDlg').close();
    } catch (err) { $('#sErr').textContent = err.message; }
    $('#sYes').disabled = false;
  };
  $('#sessDlg').showModal();
}
const editSession = (s, done) => sessionDialog('Edit session', 'Save', s, (v) => api('/sessions/' + s.id, sendJson('PATCH', v)).then(() => done && done(v)));
async function setSaved(id, on) {
  const r = await api('/sessions/' + id + '/save', sendJson('POST', { saved: on }));
  toast(r.saved ? 'Session saved. It stays until you delete it.' : 'No longer saved. It will be deleted after a while without use.', true);
  return r.saved;
}
async function deleteSession(s) {
  if (!(await confirmDialog('Delete this session?', `The cookies, logins, tabs and history of "${s.name || s.title || host(s.url) || 'New session'}" will be gone for good.${s.saved ? ' It is a saved session.' : ''}`, 'Delete'))) return false;
  await api('/sessions/' + s.id, { method: 'DELETE' });
  return true;
}
