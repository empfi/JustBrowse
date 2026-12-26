// X-ray: the page lifts apart into its layers, with everyone who tried to follow you marked in it.
const Xray = (() => {
  const root = $('#xray'), plane = $('#xrPlane'), list = $('#xrList');
  let open = false, data = null, url = '', raf = 0, again = 0, heldSince = 0, w = 1, h = 1;
  const cur = { x: 0, z: 0, s: 1, tx: 0, ty: 0 }, mouse = { x: 0, y: 0 };
  const target = () => {
    if (!open) return { x: 0, z: 0, s: 1, tx: 0, ty: 0 };
    const rx = 36 - mouse.y * 6, rz = -10 + mouse.x * 8;
    return { x: rx, z: rz, ...fit(rx, rz) };
  };
  const STEP = 16; // px between layers
  let signs = 0; // height of the tallest name tag
  // Size and position that show the whole tilted page, names included, in the middle of the free space.
  function fit(rx, rz) {
    const P = parseFloat(getComputedStyle(plane.parentElement).perspective) || 1900, X = rx * Math.PI / 180, Z = rz * Math.PI / 180;
    const room = phone.matches ? { x: 16, y: 16, w: w - 32, h: h * 0.5 } : { x: 36, y: 28, w: w - 330 - 72, h: h - 56 };
    const corners = [[-1, -1, 0], [1, -1, 0], [-1, 1, 0], [1, 1, 0], [-1, -1, signs], [1, -1, signs]];
    let s = 0.7, tx = 0, ty = 0;
    for (let i = 0; i < 6; i++) {
      const at = corners.map(([cx, cy, z]) => {
        const px = cx * w / 2, py = cy * h / 2, x1 = px * Math.cos(Z) - py * Math.sin(Z), y1 = px * Math.sin(Z) + py * Math.cos(Z);
        const near = P / (P - s * (y1 * Math.sin(X) + z * Math.cos(X)));
        return [(x1 * s + tx) * near + w / 2, ((y1 * Math.cos(X) - z * Math.sin(X)) * s + ty) * near + h / 2];
      });
      const xs = at.map((p) => p[0]), ys = at.map((p) => p[1]);
      const l = Math.min(...xs), r = Math.max(...xs), t = Math.min(...ys), d = Math.max(...ys);
      s = Math.min(1, s * Math.min(room.w / (r - l), room.h / (d - t)));
      tx += room.x + room.w / 2 - (l + r) / 2; ty += room.y + room.h / 2 - (t + d) / 2;
    }
    return { s, tx, ty };
  }
  function frame() {
    const t = target(), k = calm.matches ? 1 : 0.13;
    let moving = false;
    for (const p in cur) { const d = t[p] - cur[p]; if (Math.abs(d) > (p === 's' ? 0.0008 : 0.04)) { cur[p] += d * k; moving = true; } else cur[p] = t[p]; }
    plane.style.setProperty('--rx', cur.x + 'deg'); plane.style.setProperty('--rz', cur.z + 'deg');
    plane.style.transform = `translate(${cur.tx}px, ${cur.ty}px) scale3d(${cur.s}, ${cur.s}, ${cur.s}) rotateX(${cur.x}deg) rotateZ(${cur.z}deg)`;
    raf = moving ? requestAnimationFrame(frame) : 0;
    if (!moving && !open) finish();
  }
  const run = () => { if (!raf) raf = requestAnimationFrame(frame); };
  function finish() {
    root.classList.add('hidden');
    plane.textContent = '';
    if (url) URL.revokeObjectURL(url);
    url = ''; data = null;
  }
  const px = (b) => ({ left: b[0] * w, top: b[1] * h, width: b[2] * w, height: b[3] * h });
  function piece(b, z, cls) {
    const r = px(b), n = el('div', { class: cls });
    for (const k in r) n.style[k] = r[k] + 'px';
    n.style.setProperty('--z', z + 'px');
    return n;
  }
  function build() {
    plane.textContent = '';
    const boxes = data.boxes.filter((b) => b[2] * w >= 40 && b[3] * h >= 20).sort((a, b) => a[4] - b[4]); // crumbs only make noise
    plane.classList.toggle('apart', boxes.length > 3); // only darken what has something floating above it
    // Cover every intersection, including partial overlaps and the original frame.
    // Keep masks inside their source layer so they move with it during the transition.
    const base = piece([0, 0, 1, 1], 0, 'xr-base');
    plane.append(base);
    const layers = [[0, 0, w, h, 0, base]];
    for (const b of boxes) {
      const round = (b[5] || 0) * w + 'px';
      const x = Math.round(b[0] * w), y = Math.round(b[1] * h);
      const right = Math.round((b[0] + b[2]) * w), bottom = Math.round((b[1] + b[3]) * h);
      // One step above whatever it lies on, so things side by side stay level.
      const level = 1 + Math.max(...layers.map(([left, top, r, d, depth]) => (Math.min(right, r) - Math.max(left, x) > 1 && Math.min(bottom, d) - Math.max(top, y) > 1 ? depth : 0)));
      if (level > 3) continue;
      for (const [left, top, r, d, depth, layer] of layers) {
        if (depth >= level) continue;
        const l = Math.max(left, x), t = Math.max(top, y);
        const width = Math.min(right, r) - l, height = Math.min(bottom, d) - t;
        if (width > 0 && height > 0) {
          const gap = piece([(l-left)/w, (t-top)/h, width/w, height/h], 0, 'hole');
          if (width === right - x && height === bottom - y) gap.style.borderRadius = round;
          layer.append(gap);
        }
      }
      const n = piece([x/w, y/h, (right-x)/w, (bottom-y)/h], level * STEP, 'slab');
      n.style.borderRadius = round;
      n.style.backgroundPosition = -x + 'px ' + -y + 'px';
      plane.append(n);
      layers.push([x, y, right, bottom, level, n]);
    }
    // What was stopped is coloured in on the page itself: every layer it lies on gets its own share, so it moves with that layer.
    const over = (x, y, r, b) => layers.filter(([left, top, right, bottom]) => Math.min(right, r) - Math.max(left, x) > 1 && Math.min(bottom, b) - Math.max(top, y) > 1);
    // Its name stands up from there on a thin line.
    const pin = (x, left, top, z, tall, cls) => {
      const n = el('div', { class: 'pin' + cls, 'data-who': x }, el('i'), el('span', { class: 'tag' }, x));
      n.style.left = left + 'px'; n.style.top = top + 'px';
      n.style.setProperty('--z', z + 'px'); n.style.setProperty('--h', tall + 'px'); n.style.setProperty('--i', plane.querySelectorAll('.pin').length);
      signs = Math.max(signs, z + tall + 34);
      plane.append(n);
    };
    signs = 0;
    const placed = new Set();
    for (const m of data.marks) {
      const x = Math.round(m.box[0] * w), y = Math.round(m.box[1] * h), right = Math.round((m.box[0] + m.box[2]) * w), bottom = Math.round((m.box[1] + m.box[3]) * h);
      const cls = m.through ? ' through' : '';
      for (const [left, top, r, d, , layer] of over(x, y, right, bottom)) {
        const l = Math.max(left, x), t = Math.max(top, y), rr = Math.min(right, r), bb = Math.min(bottom, d);
        const n = piece([(l - left) / w, (t - top) / h, (rr - l) / w, (bb - t) / h], 0, 'xr-hit' + cls);
        n.style.borderWidth = [t === y, rr === right, bb === bottom, l === x].map((edge) => (edge ? '2px' : '0')).join(' '); // only its real edges
        n.dataset.who = m.name;
        layer.prepend(n); // the gaps left by lifted pieces stay on top
      }
      if (placed.has(m.name)) continue;
      const mx = (x + right) / 2, my = (y + bottom) / 2;
      pin(m.name, mx, my, Math.max(0, ...over(mx - 2, my - 2, mx + 2, my + 2).map((q) => q[4])) * STEP, 80 + (placed.size % 3) * 34, cls);
      placed.add(m.name);
    }
    // Most trackers have no place on the page. Their names stand along its back edge.
    const rest = data.who.filter((x) => !placed.has(x.name) && x.kind !== 'This site itself').slice(0, 14);
    rest.forEach((x, i) => pin(x.name, (i + 0.5) / rest.length * w, 0, 0, 70 + (i % 4) * 34, x.blocked ? '' : ' through'));
    run(); // the tags changed what has to fit
  }
  function panel() {
    const blocked = data.who.reduce((n, x) => n + x.blocked, 0), through = data.who.reduce((n, x) => n + x.through, 0);
    const some = (n, one, many) => n + ' ' + (n === 1 ? one : many);
    $('#xrBig').textContent = blocked + through;
    $('#xrSum').textContent = !data.ready ? 'The filter lists are not loaded yet, so trackers can\'t be recognised.'
      : !data.who.length ? 'No known ads or trackers on this page.'
        : data.adblock ? `${blocked === 1 ? 'request' : 'requests'} stopped, from ${some(data.who.length, 'source', 'sources')}.`
          : `${through === 1 ? 'request' : 'requests'} got through, to ${some(data.who.length, 'source', 'sources')}. The ad blocker is off.`;
    $('#xrBig').classList.toggle('through', !data.adblock && through > 0);
    $('#xrOn').classList.toggle('hidden', data.adblock || !data.ready);
    list.textContent = '';
    for (const x of data.who) {
      const li = el('li', { class: x.blocked ? '' : 'through' }, el('i'), el('div', {}, el('b', {}, x.name), el('span', {}, x.kind)), el('em', {}, x.blocked + x.through + (x.blocked ? ' stopped' : ' got through')));
      li.onpointerenter = () => { for (const n of plane.querySelectorAll('[data-who]')) n.classList.toggle('dim', n.dataset.who !== x.name); };
      li.onpointerleave = () => { for (const n of plane.querySelectorAll('.dim')) n.classList.remove('dim'); };
      list.append(li);
    }
  }
  // The page's average colour. The gaps left behind should look like part of it.
  function average() {
    const c = el('canvas', { width: 8, height: 8 }), g = c.getContext && c.getContext('2d');
    if (!g || typeof canvas === 'undefined') return [16, 16, 21];
    g.drawImage(canvas, 0, 0, 8, 8);
    const d = g.getImageData(0, 0, 8, 8).data;
    const sum = [0, 0, 0];
    for (let i = 0; i < d.length; i++) if (i % 4 < 3) sum[i % 4] += d[i];
    return sum.map((n) => n / 64);
  }
  function show() {
    const t = tab();
    if (open || !lastFrame || !t || isBlank(t.url) || t.error) { if (!open) toast('Open a page first, then X-ray it.'); return; }
    open = true;
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    finish();
    w = stage.clientWidth; h = stage.clientHeight;
    url = URL.createObjectURL(new Blob([new Uint8Array(lastFrame, 1)], { type: 'image/jpeg' }));
    root.style.setProperty('--pic', `url('${url}')`);
    plane.style.setProperty('--w', w + 'px'); plane.style.setProperty('--h', h + 'px');
    mouse.x = mouse.y = signs = 0;
    const mean = average(), light = (mean[0] + mean[1] + mean[2]) / 3 > 140;
    plane.classList.toggle('light', light);
    root.style.setProperty('--lit', light ? 0.62 : 1.15); // a dark page needs a lighter room to stand out
    root.style.setProperty('--gap', `rgb(${mean.map((n) => Math.round(n * (light ? 0.9 : 0.72))).join(' ')})`);
    plane.parentElement.style.perspective = Math.max(1900, w * 1.7) + 'px'; // wide windows would bend the page out of shape
    data = { boxes: [], marks: [], who: [], adblock: abOn, ready: true };
    $('#xrBig').textContent = ''; $('#xrSum').textContent = 'Looking through the page'; $('#xrOn').classList.add('hidden'); list.textContent = '';
    root.classList.remove('hidden', 'open');
    void root.offsetWidth; // start flat, exactly on top of the page
    root.classList.add('open');
    $('#xrayBtn').setAttribute('aria-pressed', 'true'); $('#xrayBtn').classList.add('on');
    root.focus({ preventScroll: true });
    send({ type: 'xray' });
    run();
  }
  function hide() {
    if (!open) return;
    open = false; heldSince = 0;
    clearTimeout(again); again = 0;
    root.classList.remove('open');
    $('#xrayBtn').setAttribute('aria-pressed', 'false'); $('#xrayBtn').classList.remove('on');
    if (root.contains(document.activeElement)) focusPage();
    run();
  }
  root.addEventListener('pointermove', (e) => {
    if (calm.matches || e.target.closest('#xrPanel')) return;
    const r = root.getBoundingClientRect();
    mouse.x = (e.clientX - r.left) / r.width * 2 - 1; mouse.y = (e.clientY - r.top) / r.height * 2 - 1;
    run();
  });
  root.addEventListener('click', (e) => { if (!e.target.closest('#xrPanel')) hide(); });
  $('#xrClose').onclick = hide;
  $('#xrOn').onclick = () => { hide(); send({ type: 'adblock', on: true }); };
  $('#xrayBtn').onclick = () => (open ? hide() : show());
  // Hold Alt+X to look and let go to return; a short press keeps it open.
  addEventListener('keyup', (e) => {
    if (!heldSince || (e.code !== 'KeyX' && e.key !== 'Alt')) return;
    if (e.key === 'Alt') e.preventDefault(); // or the outer browser would open its own menu
    if (performance.now() - heldSince > 400) hide();
    heldSince = 0;
  }, true);
  return {
    get open() { return open; },
    hide,
    toggle() { if (open) hide(); else show(); },
    press(e) { if (e.repeat) return; if (open) return hide(); show(); if (open) heldSince = performance.now(); },
    data(m) {
      if (!open) return;
      const first = !again;
      data = m;
      if (first) { again = -1; root.classList.remove('open'); build(); void root.offsetWidth; root.classList.add('open'); }
      panel();
    },
    more() { // something new was blocked while looking
      if (open && again === -1) again = setTimeout(() => { again = -1; send({ type: 'xray' }); }, 900);
    },
  };
})();
