/* ---------- audio ---------- */
// Each remote audio source has its own playback schedule.
let actx, gain, muted = localStorage.pb_muted === '1';
const sources = new Map();
let lead = 0.12, lastUnder = 0, lastDecay = 0; // jitter buffer in seconds; grows after an underrun
// Keep the context unlocked by the user's gesture across async session changes.
// Disconnecting the old gain silences scheduled buffers from the previous page.
let primed = false, playing = false, releaseTimer;
const soundPrompt = document.createElement('button');
soundPrompt.id = 'soundPrompt';
soundPrompt.type = 'button';
soundPrompt.hidden = true;
soundPrompt.textContent = 'Tap for sound';
document.body.append(soundPrompt);

function playback(active) {
  if (playing === active) return;
  playing = active;
  try {
    if (navigator.audioSession) navigator.audioSession.type = active ? 'playback' : 'auto';
  } catch {} // Optional on older Safari versions.
}
function resetOutput() {
  clearTimeout(releaseTimer);
  gain?.disconnect();
  gain = null;
  sources.clear();
  lead = 0.12; lastUnder = lastDecay = 0;
  soundPrompt.hidden = true;
  playback(false);
}
function ensureAudio(gesture = false) {
  if (muted) return;
  if (!actx || actx.state === 'closed') {
    resetOutput();
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    try { actx = new AC({ latencyHint: 'interactive', sampleRate: 48000 }); }
    catch { actx = new AC(); }
    primed = false;
    actx.onstatechange = () => {
      if (actx.state === 'running') soundPrompt.hidden = true;
      else primed = false;
    };
  }
  if (actx.state !== 'running') actx.resume().catch(() => {});
  if (gesture && !primed) {
    // Start a one-frame silent buffer synchronously inside the trusted tap.
    const node = actx.createBufferSource();
    node.buffer = actx.createBuffer(1, 1, actx.sampleRate);
    node.connect(actx.destination);
    node.start();
    primed = true;
  }
}
function unlockSound() {
  if (!muted && (!primed || actx?.state !== 'running')) ensureAudio(true);
}
for (const ev of ['pointerdown','touchend','keydown','click']) {
  addEventListener(ev, unlockSound, {capture:true, passive:true});
}
soundPrompt.onclick = () => ensureAudio(true);
function recoverSound() {
  if (!document.hidden && actx && !muted && actx.state !== 'running') ensureAudio();
}
document.addEventListener('visibilitychange', recoverSound);
addEventListener('pageshow', recoverSound);
function playPcm(ab) {
  if (muted || ab.byteLength < 11) return;
  if (!actx || actx.state === 'closed') ensureAudio();
  if (!actx) return;
  const dv = new DataView(ab, 1, 6);
  const sr = dv.getUint32(0, true), id = dv.getUint16(4, true);
  const i16 = new Int16Array(ab.slice(7));
  if (actx.state !== 'running') {
    if (soundPrompt.hidden && i16.some(v => Math.abs(v) > 300)) {
      soundPrompt.hidden = false;
      ensureAudio();
    }
    return;
  }
  if (!gain) {
    gain = actx.createGain();
    gain.connect(actx.destination);
  }
  if (playing || i16.some(v => Math.abs(v) > 30)) {
    playback(true);
    clearTimeout(releaseTimer);
    releaseTimer = setTimeout(() => playback(false), 2000);
  }
  // AudioBufferSourceNode converts each source rate to the device's output rate.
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
function setMuted(v) {
  muted = v;
  localStorage.pb_muted = v ? '1' : '0';
  if (v) resetOutput();
  else ensureAudio(true);
}
function closeAudio() {
  resetOutput();
  if (actx) {
    actx.onstatechange = null;
    actx.close().catch(() => {});
    actx = null;
    primed = false;
  }
}
