'use strict';
/* Puts pictures on the canvas without flicker.
   While a page moves, light pictures come in; once it rests, one sharp picture follows. The two never have exactly the same
   colours. So when a small thing changes on a resting page (a blinking cursor, a button lighting up), only the changed
   squares are painted and the rest stays sharp. A light picture has the same pixels wherever the page is the same, so
   comparing it with the light picture before it shows what changed. */
function makePicture(ctx) {
  const T = 16, MOST = 0.4; // size of a square; when more than this share changed, the whole picture is painted
  const tag = new WeakMap(); // which light picture a message is, or which one a sharp picture belongs to
  let count = 0, base = null, baseNo = -1, basePixels = null, resting = false, pad = null, streak = 0, last = 0;
  function pixels(bmp) {
    if (!pad || pad.canvas.width !== bmp.width || pad.canvas.height !== bmp.height) {
      const scratch = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(bmp.width, bmp.height)
        : Object.assign(document.createElement('canvas'), {width:bmp.width, height:bmp.height});
      pad = scratch.getContext('2d', { alpha: false, willReadFrequently: true });
    }
    pad.drawImage(bmp, 0, 0);
    return new Uint32Array(pad.getImageData(0, 0, bmp.width, bmp.height).data.buffer);
  }
  const all = (bmp) => ctx.drawImage(bmp, 0, 0, ctx.canvas.width, ctx.canvas.height);
  function changes(a, b, W, H) { // runs of changed squares: [x, y, width, height], or null when it is too much
    const cols = Math.ceil(W / T), rows = Math.ceil(H / T), most = cols * rows * MOST, runs = [];
    let n = 0;
    for (let r = 0; r < rows; r++) {
      const hit = new Uint8Array(cols), end = Math.min(H, (r + 1) * T);
      for (let y = r * T; y < end; y++) for (let i = y * W, x = 0; x < W; x++, i++) if (a[i] !== b[i]) { hit[x >> 4] = 1; x |= T - 1; i = y * W + x; }
      for (let c = 0; c < cols; c++) {
        if (!hit[c]) continue;
        const from = c;
        while (c < cols && hit[c]) c++;
        n += c - from;
        runs.push([from * T, r * T, Math.min(W, c * T) - from * T, end - r * T]);
      }
      if (n > most) return null;
    }
    return runs;
  }
  return {
    // Call for every message as it arrives. The server adds a 1 at the end of a sharp picture if we were sent the light one it belongs to.
    note(ab) {
      const u = new Uint8Array(ab), sharp = u[0] === 3;
      if (!sharp) count++;
      tag.set(ab, { no: count, sharp, pair: sharp && u[u.length - 1] === 1 });
    },
    // Paints a picture. Light ones are kept to compare the next one with, and closed later.
    paint(bmp, ab) {
      const m = tag.get(ab) || { no: -2, sharp: false };
      if (m.sharp) { all(bmp); bmp.close(); resting = m.pair && baseNo === m.no; return; }
      let now = null, runs = null;
      // Something that keeps moving gets whole pictures after a moment: comparing each one would cost frames.
      const t = performance.now();
      streak = t - last < 80 ? streak + 1 : 0; last = t;
      if (streak > 20) resting = false;
      if (resting && base && base.width === bmp.width && base.height === bmp.height) {
        now = pixels(bmp);
        runs = changes(now, basePixels || pixels(base), bmp.width, bmp.height);
      }
      if (runs) {
        const kx = ctx.canvas.width / bmp.width, ky = ctx.canvas.height / bmp.height;
        for (const [x, y, w, h] of runs) ctx.drawImage(bmp, x, y, w, h, x * kx, y * ky, w * kx, h * ky);
      } else { all(bmp); resting = false; }
      if (base && base !== bmp) base.close();
      base = bmp; baseNo = m.no; basePixels = runs ? now : null;
    },
    forget() { resting = false; }, // something else was painted, or the canvas was cleared
  };
}
