// Called only by the authenticated owner socket. Never broadcast previews to guests.
async function preview(s, ws, m) {
  const tab = s.tabs.find(t => t.id === m.id);
  if (!Number.isSafeInteger(m.token) || !tab || ws.previewBusy || ws.bufferedAmount > 300000) return;
  const now = Date.now();
  if (now - (ws.previewTime || 0) < (m.action ? 80 : 180)) return;
  ws.previewTime = now;
  ws.previewBusy = true;
  const reply = { type: 'preview', id: tab.id, token: m.token };
  const page = tab.page;
  try {
    if (!page || !tab.aux || tab.dialog || tab.error) return;
    const frames = page.frames().slice(0, 12);
    const candidates = await Promise.all(frames.map(f => f.evaluate(() => {
      const items = Array.from(document.querySelectorAll('video,audio'));
      let best = null;
      items.forEach((v, index) => {
        if (!v.currentSrc && !v.srcObject) return;
        const score = (v.paused ? 0 : 1e9) + v.clientWidth * v.clientHeight;
        if (!best || score > best.score) best = { index, score, paused: v.paused, muted: v.muted };
      });
      return best;
    }).catch(() => null)));
    const best = candidates.filter(Boolean).sort((a,b) => b.score - a.score)[0];
    if (best) {
      reply.media = best;
      if (['play','pause','mute','unmute'].includes(m.action)) {
        reply.media = await frames[candidates.indexOf(best)].evaluate((i, action) => {
          const v = document.querySelectorAll('video,audio')[i];
          if (!v) return null;
          if (action === 'play') v.play().catch(() => {});
          else if (action === 'pause') v.pause();
          else v.muted = action === 'mute';
          return { paused: v.paused, muted: v.muted };
        }, best.index, m.action);
      }
    }
    if (s.active === tab) { reply.active = true; return; }
    const { cssVisualViewport: v } = await tab.aux.send('Page.getLayoutMetrics');
    const scale = Math.min(1, 420 / v.clientWidth, 300 / v.clientHeight) / (s.vp.dpr * tab.zoom || 1);
    const shot = await tab.aux.send('Page.captureScreenshot', {
      format: 'jpeg', quality: 64, captureBeyondViewport: false,
      clip: { x: v.pageX, y: v.pageY, width: v.clientWidth, height: v.clientHeight, scale },
    });
    if (shot.data.length < 500000) reply.image = shot.data;
  } catch { /* Tab navigating or closed. The next hover sample retries. */ }
  finally {
    ws.previewBusy = false;
    if (ws.readyState === 1 && s.clients.has(ws) && tab.page === page) ws.send(JSON.stringify(reply));
  }
}
module.exports = preview;
