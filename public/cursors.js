// Other people's pointers on top of the page. Used by the owner's view and by the guest page.
const People = (() => {
  const box = document.getElementById('cursors'), screen = document.getElementById('screen'), all = new Map();
  const make = (tag, cls, ...kids) => { const n = document.createElement(tag); n.className = cls; n.append(...kids); return n; };
  const at = (n, x, y) => {
    const r = screen.getBoundingClientRect(), b = box.getBoundingClientRect();
    n.style.transform = `translate(${r.left - b.left + x * r.width}px, ${r.top - b.top + y * r.height}px)`;
  };
  const NS = 'http://www.w3.org/2000/svg';
  function get(id) {
    let p = all.get(id);
    if (!p) {
      const svg = document.createElementNS(NS, 'svg'), path = document.createElementNS(NS, 'path');
      svg.setAttribute('viewBox', '0 0 20 22');
      path.setAttribute('d', 'M2 1.5 L17.5 11.2 L10.4 12.6 L6.6 19.5 Z');
      svg.append(path);
      const label = make('span', '', '');
      p = { el: make('div', 'ptr quiet', svg, label), label, color: '#888', timer: 0 };
      box.append(p.el);
      all.set(id, p);
    }
    return p;
  }
  return {
    roster(list) { // who there is; anyone missing disappears
      for (const [id, p] of all) if (!list.some((x) => x.id === id)) { p.el.remove(); all.delete(id); }
      for (const x of list) { const p = get(x.id); p.label.textContent = x.name; p.color = x.color; p.el.style.setProperty('--who', x.color); }
    },
    move(m) {
      const p = all.get(m.id);
      if (!p) return;
      at(p.el, m.x, m.y);
      p.el.classList.remove('quiet');
      clearTimeout(p.timer);
      p.timer = setTimeout(() => p.el.classList.add('quiet'), 6000);
    },
    tap(m) {
      const p = all.get(m.id), ring = make('div', 'ripple', make('i', ''));
      if (!p) return;
      ring.style.setProperty('--who', p.color);
      at(ring, m.x, m.y);
      box.append(ring);
      setTimeout(() => ring.remove(), 900);
    },
    gone(m) { const p = all.get(m.id); if (p) { p.el.remove(); all.delete(m.id); } },
    clear() { this.roster([]); },
  };
})();
