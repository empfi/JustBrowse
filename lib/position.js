// Remembers where a tab was: how far the page was scrolled and where its main video was.

// Runs in every frame. A looping or barely started video is decoration, not something to come back to.
function inspect() {
  let best = null;
  for (const v of document.querySelectorAll('video')) {
    if (!Number.isFinite(v.duration) || v.loop || v.ended || v.currentTime < 5) continue;
    const area = v.clientWidth * v.clientHeight;
    if (!best || area > best.area) best = { area, duration: v.duration, time: v.currentTime, volume: v.volume, muted: v.muted, rate: v.playbackRate };
  }
  return { x: scrollX, y: scrollY, best };
}

async function capture(tab) {
  const page = tab.page, url = tab.url;
  const usable = () => tab.page === page && tab.url === url && !tab.error && !tab.restoring;
  if (!page || !usable() || page.url() !== url) return;
  // A frame that never answers must not hold up the others.
  const ask = (f) => Promise.race([f.evaluate(inspect).catch(() => null), new Promise((r) => setTimeout(r, 1000, null))]);
  const values = await Promise.all(page.frames().slice(0, 16).map(ask));
  if (!values[0] || !usable()) return;
  const pos = { url, x: Number(values[0].x) || 0, y: Number(values[0].y) || 0 };
  // Not resumed yet (a player that waits for a click, or an advert first): keep the old spot.
  if (tab.awaiting) pos.video = tab.awaiting;
  else for (const r of values) {
    const v = r && r.best;
    if (!v || ![v.area, v.duration, v.time, v.volume, v.rate].every(Number.isFinite)) continue;
    if (!pos.video || v.area > pos.video.area) pos.video = { area: v.area, duration: v.duration, time: v.time, volume: v.volume, rate: v.rate, muted: !!v.muted };
  }
  tab.position = pos;
}

// Pages grow while they load, so keep trying for a while, but never against the user.
function scrollBack(x, y) {
  if (!x && !y) return;
  return new Promise((resolve) => {
    const stop = new AbortController();
    const end = () => { stop.abort(); resolve(); };
    for (const type of ['wheel', 'touchstart', 'keydown', 'pointerdown']) addEventListener(type, end, { capture: true, passive: true, signal: stop.signal });
    let tries = 0;
    (function apply() {
      if (stop.signal.aborted) return;
      const there = Math.abs(scrollY - y) < 2 && Math.abs(scrollX - x) < 2;
      if (++tries > 40 || (tries > 4 && there)) return end();
      if (!there) scrollTo({ left: x, top: y, behavior: 'instant' });
      setTimeout(apply, 250);
    })();
  });
}

// The length identifies the video, so an advert playing first is left alone.
function seek(v, again) {
  const fits = (p) => Math.abs(p.duration - v.duration) < 1 && p.seekable.length && p.seekable.end(p.seekable.length - 1) >= v.time;
  const p = [...document.querySelectorAll('video')].filter(fits).sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0];
  if (!p) return false;
  if (again && p.currentTime > v.time - 2) return true;
  p.volume = v.volume; p.muted = v.muted; p.playbackRate = v.rate;
  p.currentTime = v.time;
  return true;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// `settled` is called once the scroll position may be recorded again.
async function restore(tab, pos, { settled, resumed }) {
  const page = tab.page, v = pos.video;
  const valid = () => tab.page === page && tab.url === pos.url && page.url() === pos.url;
  if (!valid()) return settled();
  tab.awaiting = v || null;
  page.evaluate(scrollBack, pos.x, pos.y).catch(() => {}).then(settled);
  for (let i = 0; v && valid() && tab.awaiting === v; i++) {
    for (const f of page.frames().slice(0, 16)) {
      if (!await f.evaluate(seek, v).catch(() => false)) continue;
      await sleep(800); // some players jump back to the start while they set themselves up
      await f.evaluate(seek, v, true).catch(() => {});
      if (!valid()) return;
      tab.awaiting = null;
      tab.restart = () => valid() && f.evaluate(seek, { ...v, time: 0 }).catch(() => {});
      return resumed(v.time);
    }
    await sleep(i < 40 ? 250 : 1000);
  }
}

module.exports = { capture, restore };
