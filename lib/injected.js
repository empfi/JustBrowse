// Everything in this file is sent to and runs inside the remote pages.

// Runs inside the remote page: taps all audio (media elements + WebAudio) and
// reports what the viewer needs to know: text field focus, cursor shape, right-click target and title.
function injected() {
  if (window.__pbInjected) return;
  window.__pbInjected = true;
  for (const event of ['pause','seeked','ended']) document.addEventListener(event, e => {
    if (e.target instanceof HTMLVideoElement) window.__pb('position');
  }, true);
  const Ctx = window.AudioContext || window.webkitAudioContext;
  const origConnect = AudioNode.prototype.connect;
  const taps = new WeakMap();
  let nextId = 1 + Math.floor(Math.random() * 60000);

  const toB64 = (i16) => {
    const u8 = new Uint8Array(i16.buffer);
    let s = '';
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(s);
  };

  function tapFor(ctx) {
    let t = taps.get(ctx);
    if (t) return t;
    const id = nextId++ & 0xffff || 1;
    const rate = ctx.sampleRate;
    const dec = Math.max(1, Math.floor(rate / 48000)); // 96 kHz -> 48 kHz: half the data, same audible quality
    const size = rate >= 88200 ? 4096 : 2048;
    const quietMax = Math.ceil((0.6 * rate) / size);
    let quiet = 0;
    t = ctx.createScriptProcessor(size, 2, 2);
    t.onaudioprocess = (e) => {
      const inp = e.inputBuffer;
      const l = inp.getChannelData(0);
      const r = inp.numberOfChannels > 1 ? inp.getChannelData(1) : l;
      const n = Math.floor(l.length / dec);
      const out = new Int16Array(n * 2);
      let peak = 0;
      for (let i = 0; i < n; i++) {
        let a = 0, b = 0;
        for (let k = 0; k < dec; k++) { a += l[i * dec + k]; b += r[i * dec + k]; }
        a /= dec; b /= dec;
        const aa = Math.abs(a), ab = Math.abs(b);
        if (aa > peak) peak = aa;
        if (ab > peak) peak = ab;
        out[2 * i] = Math.max(-1, Math.min(1, a)) * 32767;
        out[2 * i + 1] = Math.max(-1, Math.min(1, b)) * 32767;
      }
      // Silence is skipped to save bandwidth, but a short quiet tail is sent so the stream has no hard gaps.
      if (peak < 0.0005) { if (++quiet > quietMax) return; } else quiet = 0;
      try { window.__pb('audio', toB64(out), rate / dec, id); } catch (_) {}
    };
    origConnect.call(t, ctx.destination);
    taps.set(ctx, t);
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    return t;
  }

  AudioNode.prototype.connect = function (dest, ...rest) {
    const res = origConnect.call(this, dest, ...rest);
    try {
      if (dest instanceof AudioDestinationNode && this !== taps.get(dest.context)) origConnect.call(this, tapFor(dest.context));
    } catch (_) {}
    return res;
  };

  let mctx;
  function hook(el) {
    if (el.__pb) return;
    el.__pb = 1;
    try {
      mctx = mctx || new Ctx({ sampleRate: 48000 });
      if (mctx.state === 'suspended') mctx.resume().catch(() => {});
      mctx.createMediaElementSource(el).connect(mctx.destination);
    } catch (_) {}
  }
  // Media from another domain can only be tapped if it is requested with CORS. The server adds the matching response
  // header, so here we just have to ask for it, ideally before loading starts. If a server refuses, undo it.
  const attr = (el) => el.getAttribute('crossorigin');
  const mediaUrl = (el) => { const s = el.querySelector('source[src]'); return el.currentSrc || el.src || (s && s.src) || ''; };
  function askCors(el, url) {
    if (attr(el) !== null || el.__pbNoCors || el.srcObject || !/^https?:/i.test(url)) return false;
    el.crossOrigin = 'anonymous';
    el.addEventListener('error', () => {
      if (el.__pbNoCors) return;
      el.__pbNoCors = true;
      const t = el.currentTime, go = !el.paused || el.autoplay;
      el.removeAttribute('crossorigin');
      el.load();
      if (t) el.currentTime = t;
      if (go) origPlay.call(el).catch(() => {});
    }, { once: true });
    return true;
  }
  const origPlay = HTMLMediaElement.prototype.play;
  const srcDesc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src');
  Object.defineProperty(HTMLMediaElement.prototype, 'src', { ...srcDesc, set(v) {
    try { askCors(this, new URL(v, document.baseURI).href); } catch (_) {}
    srcDesc.set.call(this, v);
  } });
  function reask(el) { // already loading without CORS: ask again and carry on where it was
    if (!askCors(el, mediaUrl(el))) return;
    const t = el.currentTime;
    el.load();
    if (t) el.currentTime = t;
  }
  HTMLMediaElement.prototype.play = function () { if (!this.__pb) reask(this); hook(this); return origPlay.apply(this, arguments); };
  document.addEventListener('playing', (e) => {
    const el = e.target;
    if (!(el instanceof HTMLMediaElement) || el.__pb) return;
    if (attr(el) === null && !el.__pbNoCors && /^https?:/i.test(mediaUrl(el))) { reask(el); hook(el); origPlay.call(el).catch(() => {}); } else hook(el);
  }, true);
  new MutationObserver((list) => {
    for (const m of list) for (const n of m.addedNodes) {
      if (n.nodeType !== 1) continue;
      if (n instanceof HTMLMediaElement) askCors(n, mediaUrl(n));
      else if (n.tagName === 'SOURCE' && n.parentNode instanceof HTMLMediaElement) askCors(n.parentNode, n.src);
      else if (n.firstElementChild) n.querySelectorAll('video,audio').forEach((v) => askCors(v, mediaUrl(v)));
    }
  }).observe(document, { childList: true, subtree: true });

  // Pop-up / pop-under guard (only active while the ad blocker is on, via window.__pbAb).
  const baseDomain = (h) => {
    const p = h.split('.');
    if (p.length <= 2) return h;
    return p[p.length - 1].length === 2 && /^(co|com|org|net|gov|ac|edu)$/.test(p[p.length - 2]) ? p.slice(-3).join('.') : p.slice(-2).join('.');
  };
  const topHost = () => {
    try { const o = location.ancestorOrigins; return new URL(o && o.length ? o[o.length - 1] : location.href).hostname; } catch (_) { return location.hostname; }
  };
  const AUTH = /(^|\.)(accounts\.google\.com|appleid\.apple\.com|login\.microsoftonline\.com|login\.live\.com|facebook\.com|github\.com|discord\.com|twitter\.com|x\.com|paypal\.com|auth0\.com|okta\.com|steamcommunity\.com)$/;
  const isAd = (href) => {
    try {
      const u = new URL(href, location.href);
      if (!/^https?:$/.test(u.protocol)) return false;
      if (baseDomain(u.hostname) === baseDomain(topHost())) return false;
      return !(AUTH.test(u.hostname) || /\/(oauth|authorize|login|signin|sso)\b/i.test(u.pathname));
    } catch (_) { return false; }
  };
  const origOpen = window.open;
  window.open = function (url) {
    if (window.__pbAb && url && isAd(url)) { try { window.__pb('popup'); } catch (_) {} return null; }
    return origOpen.apply(this, arguments);
  };
  document.addEventListener('click', (e) => {
    if (!window.__pbAb || e.isTrusted) return; // scripts clicking hidden links is how pop-unders are made
    const a = e.target && e.target.closest && e.target.closest('a[target]');
    if (a && /^_?(blank|new)/i.test(a.target) && isAd(a.href)) {
      e.preventDefault(); e.stopImmediatePropagation();
      try { window.__pb('popup'); } catch (_) {}
    }
  }, true);

  const tell = (on) => { try { window.__pb('editing', on); } catch (_) {} };
  const editable = (t) =>
    t && (t.isContentEditable || t.tagName === 'TEXTAREA' ||
      (t.tagName === 'INPUT' && !/^(button|checkbox|radio|submit|range|color|file|image|reset)$/i.test(t.type || '')));
  addEventListener('focusin', (e) => tell(!!editable(e.target)), true);
  addEventListener('focusout', () => tell(false), true);

  /* cursor shape */
  let lastCursor = '', lastTarget, pend = null;
  if (top === self) {
    let scrollPending = false;
    const limits = () => {
      if (scrollPending) return;
      scrollPending = true;
      requestAnimationFrame(() => {
        scrollPending = false;
        const root = document.scrollingElement;
        if (root) window.__pb('scroll-range', scrollY, root.scrollHeight - innerHeight);
      });
    };
    addEventListener('load', limits);
    addEventListener('resize', limits);
    addEventListener('scroll', limits, {passive:true});
    addEventListener('scroll', e => {
      if (e.target !== document) window.__pb('scroll-range', 0, 0);
    }, {capture:true, passive:true});
  }
  const overText = (x, y) => {
    const c = document.caretPositionFromPoint && document.caretPositionFromPoint(x, y);
    const n = c && c.offsetNode;
    if (!n || n.nodeType !== 3) return false;
    const r = document.createRange();
    r.selectNodeContents(n);
    for (const b of r.getClientRects()) if (x >= b.left && x <= b.right && y >= b.top && y <= b.bottom) return true;
    return false;
  };
  const cursorAt = (e) => {
    const t = e.composedPath()[0];
    if (!(t instanceof Element)) return 'default';
    const cs = getComputedStyle(t);
    const c = cs.cursor.split(',').pop().trim(); // image cursors: use their keyword fallback
    if (c !== 'auto') return c;
    if (editable(t)) return 'text';
    return cs.userSelect !== 'none' && overText(e.clientX, e.clientY) ? 'text' : 'default';
  };
  addEventListener('mousemove', (e) => {
    const first = !pend;
    pend = e;
    if (first) requestAnimationFrame(() => {
      const ev = pend; pend = null;
      let c = 'default';
      try { c = cursorAt(ev); } catch (_) {}
      const target = ev.composedPath()[0];
      if (c !== lastCursor || (c !== 'default' && target !== lastTarget) || top !== self) {
        lastCursor = c; lastTarget = target;
        const r = top === self && c !== 'default' && target instanceof Element && target.getBoundingClientRect();
        window.__pb('cursor', c, r ? [r.left, r.top, r.right, r.bottom] : null);
      }
    });
    // composedPath() is empty after dispatch, so remember the target now
    const p = e.composedPath(); e.composedPath = () => p;
  }, { capture: true, passive: true });
  addEventListener('mouseout', (e) => { if (!e.relatedTarget) lastCursor = ''; }, { capture: true, passive: true });

  /* right-click: only when the page doesn't show a menu of its own */
  addEventListener('contextmenu', (e) => {
    const path = e.composedPath();
    setTimeout(() => {
      if (e.defaultPrevented) return;
      const el = path.filter((n) => n instanceof Element);
      const link = el.find((n) => n.tagName === 'A' && n.href);
      const img = el[0] && el[0].tagName === 'IMG' ? el[0].currentSrc || el[0].src : '';
      try {
        window.__pb('menu', { link: link ? String(link.href) : '', img, sel: String(getSelection()).slice(0, 20000), edit: !!editable(el[0]) });
      } catch (_) {}
    }, 0);
  }, true);

  /* title: apps change it without loading a new page */
  if (top === self) {
    let lastTitle = null;
    setInterval(() => { if (document.title !== lastTitle) { lastTitle = document.title; try { window.__pb('title', lastTitle); } catch (_) {} } }, 700);
  }
}

// These two run inside the remote page.
function captureStorage() {
  try {
    const o = {};
    for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); o[k] = localStorage.getItem(k); }
    return { origin: location.origin, data: o };
  } catch (_) { return null; }
}
function restoreStorage(store) {
  try {
    const d = store[location.origin];
    if (d) for (const k in d) localStorage.setItem(k, d[k]);
  } catch (_) {}
}


// The selected text, also inside form fields.
function selectedText() {
  const a = document.activeElement;
  try { if (a && typeof a.selectionStart === 'number' && a.type !== 'password' && a.selectionEnd > a.selectionStart) return a.value.slice(a.selectionStart, a.selectionEnd); } catch (_) {}
  return String(getSelection());
}

function iconUrl() {
  const l = [...document.querySelectorAll('link[rel~="icon" i]')].map((x) => ({ h: x.href, s: parseInt(x.sizes && x.sizes[0]) || (/svg/.test(x.type + x.href) ? 64 : 16) }));
  l.sort((a, b) => Math.abs(a.s - 32) - Math.abs(b.s - 32));
  return l.length ? l[0].h : /^https?:$/.test(location.protocol) ? location.origin + '/favicon.ico' : '';
}

// Find in page. step: 0 = new search, 1 = next, -1 = previous. Matches may span several elements within a block.
function findInPage(q, step) {
  const H = CSS.highlights;
  const st = window.__pbFind || (window.__pbFind = { ranges: [], i: 0 });
  H.delete('pb-find'); H.delete('pb-cur');
  if (!q) { st.ranges = []; return { n: 0, i: 0 }; }
  if (!st.sheet) {
    st.sheet = new CSSStyleSheet();
    st.sheet.replaceSync('::highlight(pb-find){background:#ffe27a;color:#000}::highlight(pb-cur){background:#ff9632;color:#000}');
  }
  if (!document.adoptedStyleSheets.includes(st.sheet)) document.adoptedStyleSheets = [...document.adoptedStyleSheets, st.sheet];
  if (!step || st.q !== q) {
    st.q = q; st.ranges = []; st.i = 0;
    const w = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
    const nodes = [];
    let text = '', lastBlock = null;
    const block = (e) => { while (e && /^inline/.test(getComputedStyle(e).display) && e.parentElement) e = e.parentElement; return e; };
    for (let n; (n = w.nextNode());) {
      const p = n.parentElement;
      if (!n.data.trim() && !text) continue;
      if (!p || /^(SCRIPT|STYLE|NOSCRIPT|TEXTAREA)$/.test(p.tagName) || !p.checkVisibility({ visibilityProperty: true })) continue;
      const b = block(p);
      if (b !== lastBlock) { text += '\n'; lastBlock = b; }
      nodes.push([text.length, n]);
      const low = n.data.toLowerCase();
      text += low.length === n.data.length ? low : n.data;
    }
    const at = (pos, end) => {
      let lo = 0, hi = nodes.length - 1;
      while (lo < hi) { const m = (lo + hi + 1) >> 1; if (end ? nodes[m][0] < pos : nodes[m][0] <= pos) lo = m; else hi = m - 1; }
      return [nodes[lo][1], pos - nodes[lo][0]];
    };
    const needle = q.toLowerCase();
    for (let i = text.indexOf(needle); i >= 0 && st.ranges.length < 2000; i = text.indexOf(needle, i + needle.length)) {
      try { const r = document.createRange(); r.setStart(...at(i)); r.setEnd(...at(i + needle.length, true)); st.ranges.push(r); } catch (_) {}
    }
    const k = st.ranges.findIndex((r) => r.getBoundingClientRect().top >= 0);
    if (k > 0) st.i = k;
  } else if (st.ranges.length) st.i = (st.i + step + st.ranges.length) % st.ranges.length;
  const n = st.ranges.length;
  if (!n) return { n: 0, i: 0 };
  const cur = st.ranges[st.i];
  H.set('pb-find', new Highlight(...st.ranges));
  const hc = new Highlight(cur); hc.priority = 1; H.set('pb-cur', hc);
  const e = cur.startContainer.parentElement;
  if (e) e.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
  return { n, i: st.i + 1 };
}

// X-ray: the building blocks of what is on screen, and every place a known ad or tracker sits in.
function xray() {
  const W = innerWidth, H = innerHeight, boxes = [], under = [], marks = [];
  const LAYERS = [['header,nav,aside,footer,form,table,article,[role="dialog"]', 1], ['p,li,figure,blockquote,pre,dl', 2], ['img,video,canvas,iframe,h1,h2,h3', 3], ['button,input,textarea,select,[role="button"]', 4]];
  const cut = (r) => [Math.max(0, r.left) / W, Math.max(0, r.top) / H, (Math.min(W, r.right) - Math.max(0, r.left)) / W, (Math.min(H, r.bottom) - Math.max(0, r.top)) / H];
  const seen = (r) => r.width >= 14 && r.height >= 10 && r.right > 4 && r.bottom > 4 && r.left < W - 4 && r.top < H - 4;
  // Many containers paint nothing themselves. Lifting those would show empty bands across the page.
  const paints = (c) => c.backgroundImage !== 'none' || !/^(transparent|.*[,/] ?0\))$/.test(c.backgroundColor) || c.boxShadow !== 'none' || (parseFloat(c.borderTopWidth) > 0 && parseFloat(c.borderLeftWidth) > 0);
  for (const [sel, z] of LAYERS) {
    const picked = new Set();
    let n = 0;
    for (const e of document.querySelectorAll(sel)) {
      if (n >= 80) break;
      let r = e.getBoundingClientRect();
      if (!seen(r) || r.width * r.height > W * H * 0.7) continue;
      let up = e.parentElement, inside = false;
      while (up && !inside) { inside = picked.has(up); up = up.parentElement; }
      if (inside || (e.checkVisibility && !e.checkVisibility({ opacityProperty: true, visibilityProperty: true }))) continue;
      const look = getComputedStyle(e);
      if ((z === 1 || z === 4) && !paints(look)) continue;
      if (/^(H[1-3]|P|LI)$/.test(e.tagName) && !paints(look)) { // only as wide as its text, not the whole row
        const text = document.createRange();
        text.selectNodeContents(e);
        const q = text.getBoundingClientRect();
        if (q.width && q.right > r.left && q.left < r.right) r = new DOMRect(Math.max(r.left, q.left - 6), r.top, Math.min(r.right, q.right + 6) - Math.max(r.left, q.left - 6), r.height);
        if (!seen(r)) continue;
      }
      const b = cut(r), at = document.elementFromPoint((b[0] + b[2] / 2) * W, (b[1] + b[3] / 2) * H);
      picked.add(e); n++;
      (at && !e.contains(at) && !at.contains(e) ? under : boxes).push([...b, z, Math.min(parseFloat(look.borderTopLeftRadius) || 0, r.width / 2, r.height / 2) / W]); // the second kind is covered by something else
    }
  }
  let looked = 0;
  for (const e of document.querySelectorAll('iframe[src],img[src],ins.adsbygoogle,[id^="div-gpt-ad"],[id^="google_ads"]')) {
    if (++looked > 600) break;
    const slot = !/^(IFRAME|IMG)$/.test(e.tagName);
    let box = null;
    const own = e.getBoundingClientRect();
    if (own.width >= 24 && own.height >= 14) { if (seen(own)) box = cut(own); }
    else if (e.tagName !== 'IMG') { // hidden: mark a strip where it would have been
      let x = e;
      for (let i = 0; x.parentElement && i < 5; i++, x = x.parentElement) {
        const p = x.parentElement.getBoundingClientRect(), before = x.previousElementSibling && x.previousElementSibling.getBoundingClientRect();
        if (p.width < 60 || p.height < 14) continue;
        const top = before && before.height ? before.bottom : p.top, strip = { left: p.left, right: p.right, top, bottom: top + 46, width: p.width, height: 46 };
        if (seen(strip)) box = cut(strip);
        break;
      }
    }
    if (box) marks.push([slot ? '' : String(e.src).slice(0, 2000), ...box, e.tagName === 'IMG' && e.naturalWidth > 1]);
  }
  return { boxes: boxes.length < 6 ? boxes.concat(under) : boxes, marks }; // a popup over everything still leaves a page to take apart
}

function setBlocking(on, ubol) {
  window.__pbAb = on;
  if (!/(^|\.)pornhub\.(com|org|net)$/i.test(location.hostname)) return;
  window.__pbClearSlots?.();
  if (!on || ubol) return;

  // First-party banners can arrive as blob images without a filterable network URL.
  const style = document.createElement('style');
  style.textContent = `
    .sideAds, .adsbytrafficjunky, iframe[title*="campaign" i],
    .playerFlvContainer > #pb_template[style],
    .video-wrapper > #player ~ div.hd.clear,
    a[data-event="header_paid_tabs"], .realsex, #customSkinCTA,
    [data-pb-banner], a:has(> [data-pb-banner]):not(:has(video,h3)) {
      display: none !important;
    }`;
  const media = 'img,iframe,canvas';
  const sizes = new Set(['300x250', '300x500', '300x600', '728x90', '950x100', '970x90', '970x100']);
  const resize = new ResizeObserver(entries => {
    for (const { target, contentRect: r } of entries) {
      const scaledBanner = r.width >= 600 && r.height >= 55 && Math.abs(r.width / r.height - 10) < 0.25;
      if (!scaledBanner && !sizes.has(Math.round(r.width) + 'x' + Math.round(r.height))) continue;
      if (target.closest('.videoblock,.videobox,[data-video-id],#player')) continue;
      target.setAttribute('data-pb-banner', '');
    }
  });
  function watch(node) {
    if (node.nodeType !== 1) return;
    if (node.matches(media)) resize.observe(node);
    node.querySelectorAll(media).forEach(n => resize.observe(n));
  }
  const changes = new MutationObserver(records => {
    if (!style.isConnected && document.documentElement) (document.head || document.documentElement).append(style);
    for (const record of records) {
      for (const n of record.addedNodes) watch(n);
      for (const n of record.removedNodes) {
        if (n.nodeType !== 1 || n.isConnected) continue;
        resize.unobserve(n);
        n.querySelectorAll(media).forEach(child => resize.unobserve(child));
      }
    }
  });
  changes.observe(document, { childList: true, subtree: true });
  if (document.documentElement) {
    (document.head || document.documentElement).append(style);
    watch(document.documentElement);
  }
  window.__pbClearSlots = () => {
    changes.disconnect();
    resize.disconnect();
    style.remove();
    document.querySelectorAll('[data-pb-banner]').forEach(n => n.removeAttribute('data-pb-banner'));
    delete window.__pbClearSlots;
  };
}

module.exports = { setBlocking, xray, injected, captureStorage, restoreStorage, selectedText, iconUrl, findInPage };
