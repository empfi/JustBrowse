// Only sustained motion uses video. JPEGs provide first paint, crisp text and fallback.
const Stream = (() => {
  let pc, video, timeout, moving = false, stats, lastAck = 0, status = 'Off';
  const enabled = () => localStorage.pb_rtc === '1';
  const signal = (action, data) => send({type:'rtc', action, ...data});
  function stop(notify = true) {
    clearTimeout(timeout);
    if (notify && pc) signal('stop');
    const old = pc;
    pc = null; moving = false; stats = null;
    old?.close();
    if (video) { video.srcObject = null; video = null; }
    status = enabled() ? 'JPEG fallback' : 'Off';
  }
  function start() {
    if (!enabled() || pc) return;
    if (!window.RTCPeerConnection || !HTMLVideoElement.prototype.requestVideoFrameCallback) {
      status = 'Unavailable'; return;
    }
    const peer = pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }] });
    status = 'Connecting';
    timeout = setTimeout(() => stop(), 16000);
    peer.onconnectionstatechange = () => {
      if (pc !== peer) return;
      if (peer.connectionState === 'connected') {
        clearTimeout(timeout);
        status = 'Connected'; signal('connected');
      } else if (['failed','disconnected','closed'].includes(peer.connectionState)) stop();
    };
    peer.ontrack = e => {
      if (pc !== peer) return;
      const player = video = document.createElement('video');
      player.muted = player.playsInline = true;
      player.srcObject = new MediaStream([e.track]);
      player.play().catch(() => { if (pc === peer) stop(); });
      function frame(now) {
        if (pc !== peer) return;
        player.requestVideoFrameCallback(frame);
        if (!moving || !player.videoWidth) return;
        drawn = ++order;
        picture.forget();
        ResponseFX.painted();
        ctx.drawImage(player,0,0,canvas.width,canvas.height);
        Glow.paint();
        if (now - lastAck > 500) { signal('alive'); lastAck = now; }
      }
      player.requestVideoFrameCallback(frame);
    };
    signal('start');
  }
  async function message(m) {
    const peer = pc;
    if (!peer) return;
    if (m.action === 'off') return stop(false);
    if (m.action === 'stats') { stats = m.stats; return; }
    if (m.action === 'motion') { moving = true; if (typeof resetView === 'function') resetView(); return; }
    if (m.action !== 'offer') return;
    try {
      await peer.setRemoteDescription({type:'offer',sdp:m.sdp});
      await peer.setLocalDescription(await peer.createAnswer());
      if (peer.iceGatheringState !== 'complete') await new Promise(resolve => {
        peer.onicegatheringstatechange = () => { if (peer.iceGatheringState === 'complete') resolve(); };
        setTimeout(resolve,5000);
      });
      if (peer === pc) signal('answer',{sdp:peer.localDescription.sdp});
    } catch { if (peer === pc) stop(); }
  }
  return { start, stop, message,
    get status() { return status; }, get stats() { return stats; },
    get label() {
      if (!moving || !stats?.codec) return status;
      return stats.codec.split('/').pop() + ' ≤ ' + (stats.bitrate / 1e6).toFixed(1) + ' Mbps';
    },
    still() { moving = false; },
    toggle() {
      localStorage.pb_rtc = enabled() ? '0' : '1';
      if (enabled()) start(); else stop();
    }
  };
})();

// Coordinates remain in page space while a small visual lead waits for the next frame.
const ResponseFX = (() => {
  let regions = [], y = 0, max = 0, offset = 0, timer, predicted = false;
  const enabled = () => localStorage.pb_predict === '1';
  function painted() {
    if (!offset) return;
    clearTimeout(timer);
    offset = 0;
    canvas.style.translate = '';
  }
  function reset() {
    painted(); regions = []; y = max = 0;
    predicted = false; canvas.style.cursor = 'default';
  }
  function cursor({cursor,rect}) {
    canvas.style.cursor = cursor;
    predicted = false;
    if (!rect || cursor === 'default') return;
    const [l,t,r,b] = rect;
    if ((r-l)*(b-t) > remoteW*remoteH*.25) return;
    regions.unshift({l,t,r,b,cursor,until:performance.now()+2000});
    if (regions.length > 24) regions.pop();
  }
  function pointer({x,y}) {
    const now = performance.now();
    const hit = regions.find(r => r.until>now && x>=r.l && x<r.r && y>=r.t && y<r.b);
    if (hit) { canvas.style.cursor = hit.cursor; predicted = true; }
    else if (predicted) { canvas.style.cursor = 'default'; predicted = false; }
  }
  function scroll(m) {
    send(m);
    regions = [];
    if (!enabled() || calm.matches || view.s !== 1 || m.ctrl || m.shift || Math.abs(m.dx)>Math.abs(m.dy)) return;
    if (max <= 0 || !m.dy) return;
    const limit = Math.min(20, remoteH*.035);
    const delta = Math.min(max-y, Math.max(-y,m.dy));
    if (!delta) return painted();
    offset = Math.max(-limit, Math.min(limit, offset-delta*.32));
    canvas.style.translate = '0 ' + offset + 'px';
    clearTimeout(timer);
    timer = setTimeout(painted,120);
  }
  canvas.addEventListener('mousedown', painted, true);
  addEventListener('blur', painted);
  return {enabled, painted, reset, cursor, pointer, scroll,
    get offset() { return offset; },
    range(m) { y=m.y; max=m.max; regions=[]; },
    toggle() { localStorage.pb_predict = enabled() ? '0' : '1'; painted(); }
  };
})();
