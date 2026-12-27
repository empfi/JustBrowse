// Ambient glow: a tiny copy of the screen behind the frame, so the frame picks up the page's colours.
// It is only 24 by 15 pixels, stretched by the graphics card, and refreshed at most 8 times a second.
const Glow = (() => {
  const c = document.getElementById('glow'), screen = document.getElementById('screen'), W = 24, H = 15, EVERY = 125;
  const SAME = 5; // colours this close (of 255) count as unchanged: a sharper picture or a blinking cursor must not stir the glow
  c.width = W; c.height = H;
  const out = c.getContext('2d', { alpha: false }), picture = out.createImageData(W, H);
  const small = Object.assign(document.createElement('canvas'), {width: W, height: H}).getContext('2d', { alpha: false, willReadFrequently: true });
  const half = Object.assign(document.createElement('canvas'), {width: W * 8, height: H * 8}).getContext('2d', { alpha: false }); // in two steps, so fine text averages out
  half.imageSmoothingQuality = small.imageSmoothingQuality = 'high';
  const now = new Float32Array(W * H * 4), goal = new Float32Array(W * H * 4);
  let on = localStorage.pb_glow !== '0', last = 0, timer = 0, late = 0, tint = '', first = true;
  // Light spreads: every spot takes in the colours around it, and colourful things shine further than grey or black ones.
  const spread = (sigma, n) => { const k = []; for (let i = -n; i <= n; i++) k.push(Math.exp(-i * i / (2 * sigma * sigma))); return k; };
  const kx = spread(2.3, 7), ky = spread(2.3, 7), a = new Float32Array(W * H * 7), b = new Float32Array(W * H * 7);
  function pass(from, to, k, dx, dy) {
    const n = k.length >> 1;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const at = (y * W + x) * 7;
      for (let c = 0; c < 7; c++) to[at + c] = 0;
      for (let i = -n; i <= n; i++) {
        const px = Math.min(W - 1, Math.max(0, x + i * dx)), py = Math.min(H - 1, Math.max(0, y + i * dy)), p = (py * W + px) * 7, g = k[i + n];
        for (let c = 0; c < 7; c++) to[at + c] += from[p + c] * g;
      }
    }
  }
  const total = kx.reduce((s, v) => s + v) * ky.reduce((s, v) => s + v);
  function soften(d) { // changes d in place
    for (let i = 0, j = 0; i < d.length; i += 4, j += 7) {
      const hi = Math.max(d[i], d[i + 1], d[i + 2]) / 255, lo = Math.min(d[i], d[i + 1], d[i + 2]) / 255, w = 0.04 + 3 * (hi - lo) ** 1.6 + 0.12 * hi;
      for (let c = 0; c < 3; c++) { a[j + c] = d[i + c]; a[j + 3 + c] = d[i + c] * w; }
      a[j + 6] = w;
    }
    pass(a, b, kx, 1, 0); pass(b, a, ky, 0, 1);
    for (let i = 0, j = 0; i < d.length; i += 4, j += 7) {
      const mix = [0, 1, 2].map((c) => a[j + c] / total * 0.2 + a[j + 3 + c] / a[j + 6] * 0.8), mean = (mix[0] + mix[1] + mix[2]) / 3;
      const lift = 1 + 2.8 * (1 - Math.max(...mix) / 255) ** 2; // a dark page still gets a light, a bright one no more than it has
      for (let c = 0; c < 3; c++) d[i + c] = (mean + (mix[c] - mean) * 1.45) * lift; // mixed colours turn dull, so bring them back
    }
  }
  function step() { // drift towards the newest colours, then stop working
    timer = 0;
    if (document.hidden || !on) return;
    let far = 0;
    for (let i = 0; i < now.length; i++) { const d = goal[i] - now[i]; now[i] = Math.abs(d) < 0.5 ? goal[i] : now[i] + d * 0.22; far = Math.max(far, Math.abs(d)); }
    picture.data.set(now); out.putImageData(picture, 0, 0);
    if (far >= 0.5) timer = setTimeout(() => requestAnimationFrame(step), 40);
  }
  const apply = () => document.documentElement.classList.toggle('lit', on);
  apply();
  function take() {
    clearTimeout(late); late = 0;
    if (!on || document.hidden || !screen.width) return;
    last = performance.now();
    half.drawImage(screen, 0, 0, W * 8, H * 8);
    small.drawImage(half.canvas, 0, 0, W, H);
    if (tint) { small.globalAlpha = 0.4; small.fillStyle = tint; small.fillRect(0, 0, W, H); small.globalAlpha = 1; } // each session keeps its own mood
    const d = small.getImageData(0, 0, W, H).data;
    soften(d);
    let changed = false;
    for (let i = 0; i < d.length; i += 4) {
      if (!first && Math.abs(d[i] - goal[i]) <= SAME && Math.abs(d[i + 1] - goal[i + 1]) <= SAME && Math.abs(d[i + 2] - goal[i + 2]) <= SAME) continue;
      goal[i] = d[i]; goal[i + 1] = d[i + 1]; goal[i + 2] = d[i + 2]; goal[i + 3] = 255; changed = true;
    }
    first = false;
    if (changed && !timer) timer = setTimeout(() => requestAnimationFrame(step), 0);
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) take(); });
  return {
    get on() { return on; },
    set(v) { on = v; localStorage.pb_glow = v ? '1' : '0'; apply(); if (v) take(); },
    tint(color) { if (tint !== (color || '')) { tint = color || ''; if (last) take(); } },
    show(v) { c.classList.toggle('off', !v); },
    forget() { clearTimeout(late); late = 0; },
    paint() { // call after every picture; one that comes too soon is looked at a moment later
      const wait = EVERY - (performance.now() - last);
      if (wait <= 0) take(); else if (!late) late = setTimeout(take, wait);
    },
  };
})();
