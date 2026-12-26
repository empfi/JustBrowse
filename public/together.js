// Watch together, the owner's side: the invite, who is here, who may control the page.
let party = { on: false, guests: [], waiting: [], driver: null };
const shareDlg = $('#shareDlg'), greeted = new Set();
const inviteLink = () => {
  if (!party.token) return '';
  const local = /^(localhost|127\.|\[::1\])/.test(location.host);
  const at = local && party.lan ? party.lan + (location.port ? ':' + location.port : '') : location.host; // "localhost" would point friends at their own computer
  return `${location.protocol}//${at}/watch#${party.token}`;
};
const nameOf = (id) => (party.guests.find((g) => g.id === id) || {}).name || 'Your guest';
const face = (g) => el('span', { class: 'face', style: g.color ? '--who:' + g.color : undefined, 'aria-hidden': 'true' }, [...g.name][0].toUpperCase());
const admit = (g, ok) => send({ type: 'share-admit', id: g.id, ok });
const giveControl = (g, ok) => send({ type: 'share-control', id: g.id, on: ok });

function drawParty() {
  const n = party.guests.length;
  $('#together').classList.toggle('on', party.on);
  $('#together').title = party.on ? `Watching together: ${n} here` : 'Watch together';
  $('#partyCnt').textContent = n; $('#partyCnt').classList.toggle('hidden', !n);
  People.roster(party.guests);

  // Requests, on top of the page. The same buttons are always available in the dialog too.
  const box = $('#knocks'), want = [...party.waiting.map((g) => ['in', g]), ...party.guests.filter((g) => g.wants).map((g) => ['drive', g])];
  const keys = want.map(([k, g]) => k + g.id);
  for (const c of [...box.children]) if (!keys.includes(c.dataset.k)) c.remove();
  for (const [kind, g] of want) {
    if (box.querySelector(`[data-k="${kind + g.id}"]`)) continue;
    const join = kind === 'in', act = join ? admit : giveControl;
    box.append(el('div', { class: 'knock', 'data-k': kind + g.id }, face(g),
      el('p', {}, el('b', {}, g.name), join ? ' wants to join' : ' asks for control'),
      el('button', { type: 'button', class: 'ghost sm', onclick: () => act(g, false) }, 'No'),
      el('button', { type: 'button', class: 'primary sm', onclick: () => act(g, true) }, join ? 'Let in' : 'Allow')));
  }
  $('#driver').classList.toggle('hidden', !party.driver);
  if (party.driver) $('#driverText').textContent = nameOf(party.driver) + ' has control';
  if (shareDlg.open) drawShare();
}
function drawShare() {
  $('#shareOff').classList.toggle('hidden', party.on);
  $('#shareOn').classList.toggle('hidden', !party.on);
  $('#shareEnd').classList.toggle('hidden', !party.on);
  $('#shareLink').value = inviteLink();
  const near = /^http:\/\/(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|localhost|127\.)/.test(inviteLink());
  $('#shareNear').textContent = near ? 'This link works for people on the same network as this computer. For anyone else, the server has to be reachable from the internet, for example through a tunnel.' : 'You decide who gets in: everyone who opens the link has to be let in by you.';
  const box = $('#shareWho');
  const back = document.activeElement && document.activeElement.dataset.f;
  box.textContent = '';
  const b = (key, label, cls, run) => el('button', { type: 'button', class: cls + ' sm', 'data-f': key, onclick: run }, label);
  for (const g of party.waiting) box.append(el('div', { class: 'who' }, face(g), el('div', {}, el('b', {}, g.name), el('span', {}, 'Wants to join')), b('n' + g.id, 'No', 'ghost', () => admit(g, false)), b('y' + g.id, 'Let in', 'primary', () => admit(g, true))));
  for (const g of party.guests) {
    const drives = party.driver === g.id;
    box.append(el('div', { class: 'who' }, face(g), el('div', {}, el('b', {}, g.name), el('span', {}, drives ? 'Has control' : g.wants ? 'Asks for control' : 'Watching')),
      b('k' + g.id, 'Remove', 'ghost', () => send({ type: 'share-kick', id: g.id })),
      b('c' + g.id, drives ? 'Take control back' : 'Give control', drives ? 'primary' : 'ghost', () => giveControl(g, !drives))));
  }
  if (!box.children.length) box.append(el('p', { class: 'hempty' }, 'Nobody has opened the link yet.'));
  const f = back && box.querySelector(`[data-f="${back}"]`);
  if (f) f.focus();
}
function openShare() { drawShare(); shareDlg.showModal(); }
function onParty(m) {
  const before = party;
  party = m;
  if (before.on && m.on) for (const g of m.guests) if (!greeted.has(g.id)) { greeted.add(g.id); toast(g.name + ' joined.', true); }
  drawParty();
}
$('#together').onclick = openShare;
$('#shareStart').onclick = () => send({ type: 'share', on: true });
$('#shareEnd').onclick = () => { send({ type: 'share', on: false }); shareDlg.close(); toast('Nobody else can see this session any more.', true); };
$('#shareClose').onclick = () => shareDlg.close();
$('#driverBack').onclick = () => { send({ type: 'share-control', on: false }); focusPage(); };
let copyT;
$('#shareCopy').onclick = async () => {
  const f = $('#shareLink');
  let ok = false;
  try { await navigator.clipboard.writeText(f.value); ok = true; } catch { f.select(); try { ok = document.execCommand('copy'); } catch {} } // no clipboard without https
  clearTimeout(copyT);
  $('#shareCopy i').className = 'ph ph-' + (ok ? 'check' : 'copy');
  $('#shareTip').textContent = '';
  requestAnimationFrame(() => { $('#shareTip').textContent = ok ? 'Copied' : 'Press Ctrl+C to copy it'; });
  copyT = setTimeout(() => { $('#shareCopy i').className = 'ph ph-copy'; $('#shareTip').textContent = ''; }, 2500);
};
