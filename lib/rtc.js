'use strict';
// Dedicated, empty encoder browser. Never enable direct WebRTC on proxied browsing pages.
const puppeteer = require('puppeteer');
let encoder, users = 0;
async function acquire() {
  users++;
  encoder ||= puppeteer.launch({
    pipe: true, headless: true, executablePath: process.env.CHROME_PATH || undefined,
    args: ['--disable-dev-shm-usage', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
      ...(process.env.GPU === '0' ? ['--disable-gpu', '--disable-accelerated-video-encode'] :
        ['--enable-gpu', '--enable-accelerated-video-encode']),
      ...(process.env.NO_SANDBOX === '1' ? ['--no-sandbox'] : [])]
  });
  return encoder;
}
function release() {
  if (--users) return;
  encoder.then(browser => browser.close()).catch(() => {});
  encoder = null;
}

// Runs only in the blank encoder context. The native sender handles congestion control.
async function offer(iceServers, gpu) {
  const pc = window.peer = new RTCPeerConnection({ iceServers });
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', {alpha:false});
  const track = canvas.captureStream(60).getVideoTracks()[0];
  track.contentHint = 'motion';
  const tx = pc.addTransceiver(track, {direction:'sendonly', sendEncodings:[{maxBitrate:6000000}]});
  const codecs = RTCRtpSender.getCapabilities('video').codecs;
  if (gpu && tx.setCodecPreferences) {
    // High profile is available on hardware encoders that support it. Keep all fallbacks.
    const rank = c => c.mimeType !== 'video/H264' ? 2 : /profile-level-id=64/i.test(c.sdpFmtpLine) ? 0 : 1;
    tx.setCodecPreferences(codecs.sort((a,b) => rank(a)-rank(b)));
  }
  window.paint = async data => {
    const img = new Image();
    img.src = 'data:image/jpeg;base64,' + data;
    await img.decode();
    const w = img.width & ~1, h = img.height & ~1;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w; canvas.height = h;
    }
    ctx.drawImage(img, 0, 0, w, h);
  };
  window.tune = async () => {
    const stats = await pc.getStats();
    const out = [...stats.values()].find(x => x.type === 'outbound-rtp' && x.kind === 'video');
    if (!out) return;
    const pair = stats.get(stats.get(out.transportId)?.selectedCandidatePairId);
    const available = pair?.availableOutgoingBitrate;
    const params = tx.sender.getParameters(), layer = params.encodings[0];
    const budget = Math.min(12000000, Math.max(400000, Math.round((available || 7000000)*.85)));
    const fps = budget < 1500000 ? 20 : budget < 3500000 ? 30 : 60;
    if (Math.abs(layer.maxBitrate-budget) > budget*.15 || layer.maxFramerate !== fps) {
      layer.maxBitrate = budget; layer.maxFramerate = fps;
      await tx.sender.setParameters(params);
    }
    return {codec:stats.get(out.codecId)?.mimeType, hardware:out.powerEfficientEncoder,
      encoder:out.encoderImplementation, bitrate:layer.maxBitrate, fps, frames:out.framesEncoded};
  };
  await pc.setLocalDescription(await pc.createOffer());
  if (pc.iceGatheringState !== 'complete') await new Promise(resolve => {
    pc.onicegatheringstatechange = () => { if (pc.iceGatheringState === 'complete') resolve(); };
    setTimeout(resolve, 5000);
  });
  return pc.localDescription.sdp;
}

function stop(ws) { ws.rtc?.close(); }
async function signal(s, ws, m, refresh) {
  if (m.action === 'stop') return stop(ws);
  const old = ws.rtc;
  if (m.action === 'alive' && old) { old.lastSeen = Date.now(); return; }
  if (m.action === 'answer' && old?.page && !old.answered && typeof m.sdp === 'string' && m.sdp.length < 64000) {
    old.answered = true;
    try {
      await old.page.evaluate(sdp => peer.setRemoteDescription({type:'answer',sdp}), m.sdp);
    } catch { old.close(); }
    return;
  }
  if (m.action === 'connected' && old?.answered && !old.ready) {
    old.ready = true;
    clearTimeout(old.timeout);
    return;
  }
  if (m.action !== 'start' || old || !s.clients.has(ws) || ws.readyState !== 1) return;
  if (Date.now() - (ws.rtcStart || 0) < 1500) {
    ws.send(JSON.stringify({type:'rtc', action:'off'})); return;
  }
  ws.rtcStart = Date.now();
  const tell = data => { if (ws.readyState === 1) ws.send(JSON.stringify({type:'rtc', ...data})); };
  let context, tick, settle, pending, busy = false, previous = 0, streak = 0;
  const link = ws.rtc = {
    close() {
      if (ws.rtc !== link) return;
      delete ws.rtc;
      clearTimeout(link.timeout); clearInterval(tick); clearTimeout(settle);
      pending = null;
      context?.close().catch(() => {});
      release();
      tell({action:'off'});
      if (s.clients.has(ws)) refresh();
    },
    motion(data) {
      if (!link.ready) return false;
      if (link.tab !== s.active || link.url !== s.active?.url) {
        link.tab = s.active; link.url = s.active?.url; previous = 0;
      }
      const now = Date.now();
      streak = now - previous < 115 ? streak+1 : 1;
      previous = now;
      if (streak < 4) return false;
      if (!link.active) {
        link.active = true; link.lastSeen = now;
        tell({action:'motion'});
      }
      if (now - link.lastSeen > 2500) { link.close(); return true; }
      // Never let an encoder backlog delay input. Keep only the newest waiting picture.
      pending = data;
      if (!busy) pump();
      clearTimeout(settle);
      settle = setTimeout(() => {
        if (link.active) refresh();
      }, 160);
      return true;
    },
    pause() {
      link.active = false; pending = null; clearTimeout(settle);
    }
  };
  async function pump() {
    busy = true;
    try {
      while (pending && ws.rtc === link) {
        const data = pending; pending = null;
        await link.page.evaluate(x => paint(x), data);
      }
    } catch { link.close(); }
    finally { busy = false; }
  }
  link.timeout = setTimeout(link.close, 14000);
  try {
    const browser = await acquire();
    if (ws.rtc !== link) return;
    context = await browser.createBrowserContext();
    if (ws.rtc !== link) return await context.close();
    link.page = await context.newPage();
    const ice = JSON.parse(process.env.RTC_ICE_SERVERS || '[{"urls":"stun:stun.l.google.com:19302"},{"urls":"stun:stun1.l.google.com:19302"}]');
    const sdp = await link.page.evaluate(offer, ice, process.env.GPU !== '0');
    if (ws.rtc !== link) return;
    tell({action:'offer', sdp});
    tick = setInterval(async () => {
      if (!link.ready || !link.active) return;
      try {
        const stats = await link.page.evaluate(() => tune());
        if (stats && ws.rtc === link) tell({action:'stats',stats});
      } catch { link.close(); }
    }, 1500);
  } catch { link.close(); }
}
module.exports = {signal, stop};
