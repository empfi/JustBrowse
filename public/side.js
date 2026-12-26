'use strict';
/* The panel that slides in from the right: tabs, history and downloads of this session, with one search field. */
const siteIcon = (url) => { try { return `/api/sessions/${sid}/site-icon/${encodeURIComponent(new URL(url).host)}`; } catch { return ''; } };
const Side = (() => {
  const box = $('#side'), list = $('#sideList'), q = $('#sideQ');
  const WHEN = { all: 'Any time', today: 'Today', yesterday: 'Yesterday', week: 'Last 7 days' };
  const FILE = [[/\.(png|jpe?g|gif|webp|avif|svg|bmp|heic)$/i, 'file-image'], [/\.(mp4|webm|mov|mkv|avi)$/i, 'file-video'], [/\.(mp3|wav|ogg|m4a|flac)$/i, 'file-audio'], [/\.pdf$/i, 'file-pdf'], [/\.(zip|rar|7z|gz|tar)$/i, 'file-zip'], [/\.(txt|md|docx?|odt|csv|xlsx?)$/i, 'file-text']];
  let kind = 'history', when = 'all';

  // Moving around a map or a player only changes the part after "#": that is still the same page.
  const once = (items) => { const seen = new Set(); return items.filter((h) => { const k = h.url.replace(/#.*/, '') + '\n' + (h.title || ''); return !seen.has(k) && seen.add(k); }); };
  const daysAgo = (t) => { const a = new Date(), b = new Date(t); a.setHours(0, 0, 0, 0); b.setHours(0, 0, 0, 0); return Math.round((a - b) / 864e5); };
  const dayName = (t) => { const d = daysAgo(t); return d < 1 ? 'Today' : d === 1 ? 'Yesterday' : new Date(t).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }); };
  const inTime = (t) => { const d = daysAgo(t); return when === 'all' || (when === 'today' ? d < 1 : when === 'yesterday' ? d === 1 : d < 7); };
  const nice = (url) => { const u = url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''); try { return decodeURI(u); } catch { return u; } };
  const has = (...text) => { const words = q.value.trim().toLowerCase().split(/\s+/); const all = text.join(' ').toLowerCase(); return words.every((w) => all.includes(w)); };
  const empty = (none) => list.append(el('div', { class: 'hempty' }, q.value.trim() || (kind === 'history' && when !== 'all') ? 'Nothing found.' : none));

  const sections = {
    history() {
      const days = new Map();
      for (const h of hist) {
        if (!inTime(h.t) || !has(h.title || '', h.url)) continue;
        const d = dayName(h.t);
        if (!days.has(d)) days.set(d, []);
        days.get(d).push(h);
      }
      if (!days.size) return empty('Nothing here yet.');
      for (const [day, items] of days) {
        list.append(el('h3', {}, day));
        for (const h of once(items)) {
          const inNew = () => { box.close(); send({ type: 'tab-new', url: h.url }); };
          const b = rowButton({ img: siteIcon(h.url), title: h.title || host(h.url), sub: nice(h.url), end: new Date(h.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }), run: (e) => { if (e.ctrlKey || e.metaKey) return inNew(); box.close(); navigate(h.url); } });
          b.onauxclick = (e) => { if (e.button === 1) inNew(); };
          b.onmousedown = (e) => { if (e.button === 1) e.preventDefault(); }; // no scroll mode on a middle click
          list.append(b);
        }
      }
    },
    tabs() {
      const found = tabs.filter((t) => has(tabTitle(t), t.url));
      if (!found.length) return empty('No tabs open.');
      for (const t of found) {
        const b = rowButton({ img: t.icon ? iconFor(t) : '', title: tabTitle(t), sub: isBlank(t.url) ? '' : nice(t.url), run: () => { box.close(); send({ type: 'tab-go', id: t.id }); } });
        if (t.id === activeId) b.dataset.on = '';
        list.append(el('div', { class: 'row' }, b, el('button', { type: 'button', class: 'ib', 'aria-label': 'Close tab ' + tabTitle(t), onclick: () => send({ type: 'tab-close', id: t.id }) }, icon('x'))));
      }
    },
    downloads() {
      const found = downloads.filter((d) => has(d.name)).reverse();
      if (!found.length) return empty('Nothing downloaded yet.');
      for (const d of found) {
        const run = d.state === 'inProgress', ok = d.state === 'completed';
        const b = rowButton({ ic: (FILE.find(([r]) => r.test(d.name)) || [0, 'file'])[1], title: d.name, sub: ok ? size(d.got) + ', click to save to this device' : run ? size(d.got) + (d.total ? ' of ' + size(d.total) : '') : 'Cancelled', run: () => ok && saveFile(d.id) });
        if (run && d.total) b.querySelector('.t').append(el('div', { class: 'bar' }, el('i', { style: `width:${Math.min(100, d.got / d.total * 100)}%` })));
        b.disabled = !ok && !run;
        list.append(el('div', { class: 'row' }, b, run ? el('button', { type: 'button', class: 'ib', 'aria-label': 'Cancel ' + d.name, onclick: () => send({ type: 'download-cancel', id: d.id }) }, icon('x')) : null));
      }
    },
  };
  function draw() {
    const top = list.scrollTop;
    list.textContent = '';
    sections[kind]();
    list.scrollTop = top;
  }
  function pick(k) {
    kind = k; q.value = '';
    q.placeholder = 'Search ' + k; q.setAttribute('aria-label', q.placeholder);
    for (const b of $('#sideRail').children) b.dataset.kind === k ? b.setAttribute('aria-current', 'true') : b.removeAttribute('aria-current');
    $('#sideFilter').classList.toggle('hidden', k !== 'history');
    $('#sideNew').classList.toggle('hidden', k !== 'tabs');
    $('#sideNote').classList.toggle('hidden', k !== 'downloads');
    setWhen('all');
    list.scrollTop = 0;
    if (k === 'history') loadHistory().then(() => { if (shows('history')) draw(); });
  }
  function setWhen(w) { when = w; $('#sideFilter').classList.toggle('set', w !== 'all'); draw(); }
  function show(k) {
    pick(k);
    if (!box.open) box.showModal();
    if (touchDevice) $('#sideClose').focus(); else q.focus(); // no surprise keyboard on phones
  }
  const shows = (k) => box.open && kind === k;

  $('#sideBtn').onclick = () => show('history');
  $('#tabsBtn').onclick = () => show('tabs');
  $('#sideClose').onclick = () => box.close();
  $('#sideNew').onclick = () => { box.close(); send({ type: 'tab-new' }); };
  $('#sideRail').onclick = (e) => { const b = e.target.closest('button'); if (!b || b.dataset.kind === kind) return; pick(b.dataset.kind); if (moves()) gsap.from(list, { opacity: 0, x: 10, duration: 0.25, ease: 'power3.out', clearProps: 'all' }); };
  $('#sideFilter').onclick = (e) => openMenu(e.currentTarget, Object.entries(WHEN).map(([w, n]) => ({ icon: w === 'all' ? 'infinity' : 'calendar-blank', label: n, checked: w === when, run: () => { setWhen(w); list.scrollTop = 0; } })), 'Filter');
  q.oninput = () => { draw(); list.scrollTop = 0; };
  box.addEventListener('keydown', (e) => {
    if (e.altKey && e.code === 'KeyH') { e.preventDefault(); return box.close(); }
    if (menuEl.contains(e.target) || e.isComposing) return;
    const rows = [...list.querySelectorAll('button:not(.ib):not(:disabled)')], i = rows.indexOf(document.activeElement);
    if (e.key === 'Enter' && e.target === q && rows[0]) { e.preventDefault(); return rows[0].click(); }
    if ((e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || (i < 0 && e.target !== q)) return;
    e.preventDefault();
    const n = rows[i + (e.key === 'ArrowDown' ? 1 : -1)];
    if (n) n.focus(); else if (i === 0) q.focus();
  });
  box.addEventListener('close', () => { if (box.dataset.quiet) { delete box.dataset.quiet; return; } focusPage(); });
  return { show, shows, draw, once };
})();
