// The start page: new sessions and the list of existing ones.
let abPref = localStorage.pb_adblock !== '0'; // default for new sessions
const syncSwitch = () => $('#abSwitch').setAttribute('aria-checked', abPref);
syncSwitch();
$('#abSwitch').onclick = () => { abPref = !abPref; localStorage.pb_adblock = abPref ? '1' : '0'; syncSwitch(); };

const start = (opts) => newSession(opts).catch((e) => toast(e.message));
$('#hform').addEventListener('submit', (e) => { e.preventDefault(); const q = $('#hq').value.trim(); $('#hq').value = ''; $('#hq').blur(); start({ url: q }); });
$('#customBtn').onclick = () => sessionDialog('Custom session', 'Start session', {}, (v) => newSession(v));
$('#logout').onclick = async () => { await api('/logout', { method: 'POST' }).catch(() => {}); location.href = '/login'; };

let list = [], listKey = '', loaded = false, cardsLeaving = false;
async function refreshList() {
  try { list = await api('/sessions'); loaded = true; } catch { if (!loaded) return; }
  list.sort((a, b) => b.lastActive - a.lastActive);
  renderList();
}
function renderList() {
  const q = $('#filter').value.trim().toLowerCase();
  const shown = q ? list.filter((s) => [s.name, s.title, s.url].join(' ').toLowerCase().includes(q)) : list;
  const key = q + Math.floor(Date.now() / 60000) + JSON.stringify(shown);
  if (key === listKey || cardsLeaving) return; // nothing changed: don't repaint (keeps thumbnails from flickering)
  const move = moves() && !vt && !home.classList.contains('hidden'), old = new Map([...$('#grid').querySelectorAll('.card')].map((c) => [c.dataset.id, c]));
  const gone = move ? [...old].filter(([id]) => !shown.some((s) => s.id === id)).map(([, c]) => c) : [];
  if (gone.length && !q) { // fold them away first, then close the gap
    cardsLeaving = true;
    gsap.to(gone, { opacity: 0, scale: 0.94, duration: 0.2, ease: 'power2.in', onComplete: () => { cardsLeaving = false; for (const c of gone) c.remove(); renderList(); } });
    return;
  }
  const was = move ? new Map([...old].map(([id, c]) => [id, c.getBoundingClientRect()])) : null;
  listKey = key;
  const run = list.filter((s) => s.live).length;
  $('#count').textContent = [run && run + ' running', list.length - run && list.length - run + ' paused'].filter(Boolean).join(', ');
  $('#wipeAll').classList.toggle('hidden', !list.length);
  $('#filterBox').classList.toggle('hidden', list.length < 2 && !q);
  const grid = $('#grid'), focus = document.activeElement && document.activeElement.dataset.f;
  grid.textContent = '';
  if (!shown.length) grid.append(el('div', { class: 'empty' }, el('b', {}, q ? 'No session matches' : 'No sessions yet'), q ? 'Try another word.' : 'Search above to start one.'));
  for (const s of shown) {
    const blank = isBlank(s.url), title = s.name || s.title || host(s.url) || 'New session';
    const sub = [s.live ? '' : 'Paused', s.name && !blank ? host(s.url) : s.name ? '' : host(s.url), s.tabs > 1 ? s.tabs + ' tabs' : '', ago(s.lastActive)].filter(Boolean).join(', ');
    const pic = [s.pic && `url('/api/sessions/${s.id}/thumb?t=${s.thumb}')`, pictures.has(s.id) && `url('${pictures.get(s.id)}')`].filter(Boolean).join(','); // fresh one on top, the local one until it has loaded
    const card = el('article', { class: 'card' + (s.live ? '' : ' paused'), 'data-id': s.id },
      el('div', { class: 'thumb', style: pic ? 'background-image:' + pic : undefined }, pic ? null : icon('globe-simple')),
      el('button', { type: 'button', class: 'open', 'data-f': s.id, 'aria-label': 'Open ' + title, onclick: () => { location.hash = '#/s/' + s.id; } }),
      el('div', { class: 'badges' },
        s.saved ? el('span', { class: 'badge keep' }, icon('bookmark-simple', true), 'Saved') : null,
        s.proxy ? el('span', { class: 'badge' }, 'Proxy') : null,
        s.guests ? el('span', { class: 'badge keep' }, icon('users-three', true), s.guests === 1 ? '1 guest' : s.guests + ' guests') : null),
      el('div', { class: 'meta' },
        el('b', {}, el('i', { class: 'dot', 'data-c': s.color || '' }), el('span', {}, title)), el('div', { class: 'sub' }, sub),
        el('button', { type: 'button', class: 'ib', 'data-f': s.id + 'm', 'aria-label': 'Options for ' + title, 'aria-haspopup': 'menu', onclick: (e) => cardMenu(e.currentTarget, s) }, icon('dots-three'))));
    grid.append(card);
  }
  if (move && was.size) for (const c of grid.querySelectorAll('.card')) {
    const a = was.get(c.dataset.id), b = c.getBoundingClientRect();
    if (!a) gsap.from(c, { opacity: 0, y: 14, scale: 0.97, duration: 0.4, ease: 'power3.out', clearProps: 'all' });
    else if (Math.abs(a.left - b.left) > 1 || Math.abs(a.top - b.top) > 1) gsap.from(c, { x: a.left - b.left, y: a.top - b.top, duration: 0.4, ease: 'power3.out', clearProps: 'all' });
  }
  const back = focus && grid.querySelector(`[data-f="${focus}"]`);
  if (back) back.focus();
}
const again = () => { listKey = ''; return refreshList(); };
const act = (p) => p.then(again).catch((e) => toast(e.message));
function cardMenu(btn, s) {
  openMenu(btn, [
    { icon: 'pencil-simple', label: 'Name, colour and proxy', run: () => editSession(s, again) },
    { icon: 'bookmark-simple', fill: s.saved, label: s.saved ? 'Stop saving' : 'Save session', run: () => act(setSaved(s.id, !s.saved)) },
    s.live && { icon: 'pause', label: 'Pause session', run: () => act(api('/sessions/' + s.id + '/pause', { method: 'POST' }).then(() => toast('Session paused and saved.', true))) },
    '-',
    { icon: 'trash', label: 'Delete session', danger: true, run: () => act(deleteSession(s)) },
  ], 'Session options');
}
$('#filter').addEventListener('input', renderList);
$('#wipeAll').onclick = async () => {
  const saved = list.filter((s) => s.saved).length;
  if (!(await confirmDialog(`Delete all ${list.length} sessions?`, `Everything in every session will be gone for good${saved ? `, including ${saved} saved` : ''}.`, 'Delete all'))) return;
  await Promise.all(list.map((s) => api('/sessions/' + s.id, { method: 'DELETE' }).catch(() => {})));
  again();
};
setInterval(() => { if (!home.classList.contains('hidden') && !document.hidden && !vt && !menuEl.matches(':popover-open')) refreshList(); }, 4000);

meReady.then(drawMe);
route();
