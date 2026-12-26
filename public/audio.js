/* ---------- audio ---------- */
// Each audio source in the page has its own schedule. The context runs at the stream's own sample
// rate, so chunks are never resampled one by one (that was the crackle).
let actx, gain, muted = localStorage.pb_muted === '1';
const sources = new Map();
let lead = 0.12, lastUnder = 0, lastDecay = 0; // jitter buffer in seconds; grows after an underrun
function makeCtx(rate = 48000) { // what pages are tapped at, so the first sound needs no new context
  const AC = window.AudioContext || window.webkitAudioContext;
  try { if (actx) actx.close(); } catch {}
  try { actx = new AC({ latencyHint: 'interactive', sampleRate: rate }); } catch { actx = new AC({ latencyHint: 'interactive' }); }
  gain = actx.createGain();
  gain.connect(actx.destination);
  sources.clear();
}
function ensureAudio() {
  if (!actx) makeCtx();
  if (actx.state !== 'running') actx.resume().catch(() => {});
}
['pointerdown', 'touchend', 'keydown', 'click'].forEach((ev) => addEventListener(ev, ensureAudio, { passive: true }));
// Browsers keep a freshly loaded page silent until it is clicked once. Say so instead of just being silent.
let hinted = false;
function blocked(i16) {
  if (hinted || (navigator.userActivation && navigator.userActivation.hasBeenActive) || !i16.some((v) => Math.abs(v) > 300)) return;
  hinted = true;
  if (typeof toast === 'function') toast('Click anywhere to turn on the sound.', true);
}
function playPcm(ab) {
  if (muted) return;
  if (!actx) ensureAudio();
  const dv = new DataView(ab, 1, 6);
  const sr = dv.getUint32(0, true), id = dv.getUint16(4, true);
  if (actx.sampleRate !== sr) makeCtx(sr);
  const i16 = new Int16Array(ab.slice(7));
  if (actx.state !== 'running') { actx.resume().catch(() => {}); return blocked(i16); }
  const n = i16.length >> 1;
  if (!n) return;
  const now = actx.currentTime;
  let src = sources.get(id);
  if (!src) sources.set(id, (src = { t: 0, seen: now }));
  src.seen = now;
  let fade = false;
  if (src.t < now + 0.005) { // ran dry: rebuild the cushion, and keep a bit more of it from now on
    if (src.t && now - lastUnder > 0.5) { lead = Math.min(0.4, lead + 0.04); lastUnder = now; }
    src.t = now + lead;
    fade = true;
  } else if (src.t > now + lead + 0.25) {
    return; // too far ahead: skip a chunk so delay stays bounded
  }
  if (now - lastUnder > 30 && now - lastDecay > 5 && lead > 0.12) { lead = Math.max(0.12, lead - 0.02); lastDecay = now; }
  const buf = actx.createBuffer(2, n, sr);
  const L = buf.getChannelData(0), R = buf.getChannelData(1);
  for (let i = 0; i < n; i++) { L[i] = i16[2 * i] / 32768; R[i] = i16[2 * i + 1] / 32768; }
  if (fade) { const f = Math.min(n, 192); for (let i = 0; i < f; i++) { const g = i / f; L[i] *= g; R[i] *= g; } } // no click when restarting
  const node = actx.createBufferSource();
  node.buffer = buf; node.connect(gain);
  node.start(src.t);
  src.t += buf.duration;
  if (sources.size > 4) for (const [k, v] of sources) if (now - v.seen > 10) sources.delete(k);
}
function setMuted(v) { muted = v; localStorage.pb_muted = v ? '1' : '0'; ensureAudio(); }
function closeAudio() { try { if (actx) actx.close(); } catch {} actx = null; }
