const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

test('small changes only repaint their own spot, and nothing old stays behind', async (t) => {
  const b = await (await import('puppeteer')).launch();
  t.after(() => b.close());
  const p = await b.newPage();
  await p.setContent('<canvas id=c width=640 height=400></canvas>');
  await p.addScriptTag({ path: path.resolve('public/picture.js') });
  const r = await p.evaluate(async () => {
    const ctx = document.querySelector('#c').getContext('2d', { alpha: false }), pic = makePicture(ctx);
    const src = new OffscreenCanvas(640, 400), g = src.getContext('2d');
    const scene = (boxes) => { const l = g.createLinearGradient(0, 0, 640, 400); l.addColorStop(0, '#1f3a5f'); l.addColorStop(1, '#c97b4a'); g.fillStyle = l; g.fillRect(0, 0, 640, 400); g.fillStyle = '#fff'; g.font = '30px sans-serif'; g.fillText('Some text on the page', 60, 200); for (const [x, y, w, h, c] of boxes) { g.fillStyle = c; g.fillRect(x, y, w, h); } };
    const shot = async (sharp, pair) => { const j = new Uint8Array(await (await src.convertToBlob({ type: 'image/jpeg', quality: sharp ? 0.95 : 0.45 })).arrayBuffer()), u = new Uint8Array(j.length + 1 + (pair ? 1 : 0)); u[0] = sharp ? 3 : 1; u.set(j, 1); if (pair) u[u.length - 1] = 1; return u.buffer; };
    const open = (ab) => createImageBitmap(new Blob([new Uint8Array(ab, 1)], { type: 'image/jpeg' }));
    const show = async (ab, drop) => { pic.note(ab); if (!drop) pic.paint(await open(ab), ab); };
    const read = () => ctx.getImageData(0, 0, 640, 400).data.slice();
    const far = (x, y) => { let m = 0; for (let i = 0; i < x.length; i++) m = Math.max(m, Math.abs(x[i] - y[i])); return m; };
    const spot = (d, x, y) => [...d.slice((y * 640 + x) * 4, (y * 640 + x) * 4 + 3)];
    const out = {};
    scene([]); await show(await shot(false)); await show(await shot(true, true));
    const sharp = read();
    scene([[300, 300, 40, 30, '#ff0000']]); await show(await shot(false));
    const box = read();
    out.boxShown = spot(box, 320, 315)[0] > 200 && spot(box, 320, 315)[1] < 60;
    out.restSame = far(sharp.slice(0, 640 * 256 * 4), box.slice(0, 640 * 256 * 4));
    scene([[100, 100, 40, 30, '#00ff00']]); await show(await shot(false)); // the red box went away, a green one came
    const moved = read();
    out.redGone = spot(moved, 320, 315)[1] > 60; out.greenShown = spot(moved, 120, 115)[1] > 200;
    scene([[0, 0, 640, 300, '#123456']]); const big = await shot(false); await show(big); // nearly everything changed
    const want = new OffscreenCanvas(640, 400).getContext('2d', { alpha: false }); want.drawImage(await open(big), 0, 0);
    out.bigIsWhole = far(read(), want.getImageData(0, 0, 640, 400).data);
    // A light picture that was skipped: the sharp one after it must not be paired with an older light one.
    scene([]); await show(await shot(false)); scene([[300, 300, 40, 30, '#ff0000']]); await show(await shot(false), true); await show(await shot(true, true));
    scene([]); await show(await shot(false));
    out.skippedGone = spot(read(), 320, 315)[1] > 60;
    return out;
  });
  assert.deepEqual(r, { boxShown: true, restSame: 0, redGone: true, greenShown: true, bigIsWhole: 0, skippedGone: true });
});
