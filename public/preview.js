const TabPreview = (() => {
  const strip = $('#tabs');
  const title = el('strong'), host = el('small'), state = el('span');
  const thumb = el('canvas');
  const pic = el('img', { alt: '' });
  const button = () => el('button', { type: 'button', class: 'ib' });
  const play = button(), mute = button();
  const controls = el('div', { class: 'peek-controls' }, play, mute);
  const card = el('div', { id: 'tabPeek', hidden: true },
    el('div', { class: 'peek-frame' }, pic, state),
    el('div', { class: 'peek-row' }, el('div', { class: 'peek-copy' }, title, host), controls));
  document.body.append(card);
  let id, token = 0, delay, close, tick, pending;
  function hide() {
    clearTimeout(delay); clearTimeout(close); clearInterval(tick);
    token++; id = pending = null; card.hidden = true;
    pic.removeAttribute('src'); pic.hidden = true;
    controls.hidden = true;
  }
  function sync(changed) {
    if (!id) return;
    const t = tabs.find(t => t.id === id);
    if (changed || !t) return hide();
    title.textContent = tabTitle(t);
    try { host.textContent = new URL(t.url).hostname; } catch { host.textContent = ''; }
  }
  function request() {
    send({type:'preview', id, token, action: pending});
  }
  function show(key) {
    const anchor = strip.querySelector('[data-k="' + key + '"]');
    if (!anchor || document.hidden) return hide();
    const rect = anchor.closest('.tab').getBoundingClientRect();
    card.hidden = false;
    card.style.left = Math.max(8, Math.min(innerWidth - card.offsetWidth - 8, rect.left)) + 'px';
    card.style.top = (rect.bottom - 1) + 'px';
    state.textContent = 'Loading preview…';
    id = key; sync(false);
    request(); tick = setInterval(request, 330);
  }
  function update(m) {
    if (m.id !== id || m.token !== token) return;
    pending = null;
    let src = m.image ? 'data:image/jpeg;base64,' + m.image : '';
    if (m.active && lastFrame && canvas.width && canvas.height) {
      const ratio = Math.min(420 / canvas.width, 300 / canvas.height);
      thumb.width = Math.round(canvas.width * ratio);
      thumb.height = Math.round(canvas.height * ratio);
      thumb.getContext('2d').drawImage(canvas, 0, 0, thumb.width, thumb.height);
      src = thumb.toDataURL('image/jpeg', 0.7);
    }
    if (src) { pic.src = src; pic.hidden = false; state.textContent = ''; }
    else if (pic.hidden) state.textContent = 'Open tab to view';
    controls.hidden = !m.media;
    if (!m.media) return;
    const set = (btn, action, glyph) => {
      btn.setAttribute('aria-label', action);
      btn.title = action;
      btn.onclick = () => { pending = action.toLowerCase(); token++; request(); };
      if (btn.dataset.glyph !== glyph) { btn.dataset.glyph = glyph; btn.replaceChildren(icon(glyph, true)); }
    };
    set(play, m.media.paused ? 'Play' : 'Pause', m.media.paused ? 'play' : 'pause');
    set(mute, m.media.muted ? 'Unmute' : 'Mute', m.media.muted ? 'speaker-slash' : 'speaker-high');
  }
  function enter(e) {
    const item = e.target.closest('.tab');
    if (!item || (e.relatedTarget instanceof Node && item.contains(e.relatedTarget)) || e.pointerType === 'touch') return;
    clearTimeout(close);
    const key = item.querySelector('[data-k]').dataset.k;
    if (id === key) return;
    const wait = id ? 110 : 320;
    hide();
    delay = setTimeout(() => show(key), wait);
  }
  function leave() { clearTimeout(delay); clearTimeout(close); close = setTimeout(hide, 180); }
  strip.addEventListener('pointerover', enter);
  strip.addEventListener('pointerleave', leave);
  strip.addEventListener('pointerdown', hide);
  strip.addEventListener('scroll', hide);
  card.onpointerenter = () => clearTimeout(close);
  card.onpointerleave = leave;
  card.onclick = e => { if (!controls.contains(e.target)) { send({type:'tab-go', id}); hide(); } };
  addEventListener('keydown', e => { if (e.key === 'Escape') hide(); });
  addEventListener('blur', hide);
  addEventListener('resize', hide);
  document.addEventListener('visibilitychange', hide);
  hide();
  return { hide, sync, update };
})();

// Shift-hover previews never take pointer or keyboard focus from the remote page.
const LinkPeek = (() => {
  const title = el('strong'), address = el('small'), state = el('span');
  const image = el('img', {alt: '', hidden: true});
  const card = el('div', {id:'linkPeek', hidden:true, role:'status'},
    el('div', {class:'peek-frame'}, state, image),
    el('div', {class:'peek-row'}, icon('link-simple'), el('div', {class:'peek-copy'}, title, address)));
  document.body.append(card);
  let hover, origin, timer, token = 0, pending = false;
  function hide() {
    clearTimeout(timer);
    if (pending) send({type:'link-peek', cancel:true});
    pending = false;
    origin = null;
    token++;
    card.hidden = image.hidden = true;
    image.removeAttribute('src');
    title.textContent = address.textContent = '';
  }
  function schedule(e) {
    if (origin && Math.hypot(e.clientX-origin.clientX, e.clientY-origin.clientY) < 7) return;
    hide();
    origin = e;
    timer = setTimeout(() => {
      pending = true;
      send({type:'link-peek', token, id:activeId, ...pos(e)});
    }, 350);
  }
  canvas.addEventListener('mousemove', e => {
    hover = e;
    if (e.shiftKey && !e.buttons && !e.ctrlKey && !e.altKey && !e.metaKey) schedule(e);
    else if (origin) hide();
  });
  function reset() { hover = null; hide(); }
  for (const event of ['mouseleave','mousedown','wheel']) canvas.addEventListener(event, reset);
  for (const event of ['blur','resize']) addEventListener(event, reset);
  addEventListener('keydown', e => {
    if (e.key === 'Shift' && !e.repeat && hover && !hover.buttons && (document.activeElement === canvas || document.activeElement === document.body) &&
        !e.altKey && !e.ctrlKey && !e.metaKey) schedule(hover);
    else if (e.key !== 'Shift' && origin) hide();
  }, true);
  addEventListener('keyup', e => { if (e.key === 'Shift') hide(); }, true);
  function update(m) {
    if (m.token !== token || !origin) return;
    pending = !!m.loading;
    address.textContent = m.url;
    title.textContent = m.title || host(m.url);
    state.textContent = m.error ? 'Preview unavailable' : m.loading ? 'Loading preview…' : '';
    if (m.image) { image.src = 'data:image/jpeg;base64,' + m.image; image.hidden = false; }
    card.hidden = false;
    const {clientX:x, clientY:y} = origin;
    const w = card.offsetWidth, h = card.offsetHeight;
    const top = Math.max(8, canvas.getBoundingClientRect().top + 8);
    const below = y + 24 + h <= innerHeight - 8;
    const above = y - 24 - h >= top;
    const left = below || above ? x - 24 : x < innerWidth/2 ? x + 18 : x - w - 18;
    const preferred = below ? y + 24 : above ? y - h - 24 : y - h/2;
    card.style.left = Math.max(8, Math.min(innerWidth-w-8, left)) + 'px';
    card.style.top = Math.max(8, Math.min(innerHeight-h-8, Math.max(top, preferred))) + 'px';
  }
  return {hide:reset, update};
})();
