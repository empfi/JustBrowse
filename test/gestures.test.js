const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const os = require('node:os');
const { once } = require('node:events');
const { spawn } = require('node:child_process');

test('mobile gestures: edge back/forward, cancel, centre scroll, pinch, and toolbar swipes', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gestures-'));
  const portSock = http.createServer().listen(0, '127.0.0.1');
  await once(portSock, 'listening');
  const PORT = portSock.address().port;
  portSock.close();

  const server = spawn(process.execPath, ['server.js'], {
    env: { ...process.env, PORT, DATA_DIR: dir, ALLOW_LOCAL_NETWORK: '1', WARM_BROWSER: '0' },
  });
  t.after(() => {
    server.kill();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  });
  await once(server.stdout, 'data');

  const browser = await (await import('puppeteer')).launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setViewport({ width: 390, height: 844, hasTouch: true, isMobile: true });
  page.setDefaultTimeout(12000);

  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));

  await page.goto('http://localhost:' + PORT);
  await page.evaluate(() => { localStorage.pb_adblock = '0'; });
  await page.type('#password', 'test-pass-123');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#hq', { visible: true });
  await page.type('#hq', 'https://example.invalid/');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#screen', { visible: true });
  await page.waitForSelector('#phonebar', { visible: true });
  await page.waitForFunction(() => ws && ws.readyState === 1);

  const result = await page.evaluate(() => {
    const log = [];
    const origBack = actions.back;
    const origForward = actions.forward;
    const origSideShow = Side.show;
    const origWsSend = WebSocket.prototype.send;
    const origScroll = ResponseFX.scroll;
    const origTabs = tabs;
    const origActiveId = activeId;

    actions.back = () => log.push('back');
    actions.forward = () => log.push('forward');
    Side.show = (m) => log.push('side:' + m);
    ResponseFX.scroll = (m) => log.push('scroll:' + Math.round(m.dx));
    WebSocket.prototype.send = function (raw) {
      try {
        const m = JSON.parse(raw);
        if (m.type === 'md') log.push('click');
        else if (m.type === 'tab-go') log.push('tab-go:' + m.id);
      } catch {}
    };

    const fire = (target, type, touches, changed = touches) => {
      const ev = new Event(type, { bubbles: true, cancelable: true });
      const toList = (pts) => pts.map((p, i) => ({ identifier: i, clientX: p[0], clientY: p[1] }));
      ev.touches = toList(touches);
      ev.changedTouches = toList(changed);
      target.dispatchEvent(ev);
      return ev;
    };

    const rect = canvas.getBoundingClientRect();
    const cue = document.getElementById('swipeCue');
    const bar = document.getElementById('phonebar');
    const br = bar.getBoundingClientRect();
    const midY = rect.top + rect.height / 2;

    // 1. Left edge swipe right commits back
    fire(canvas, 'touchstart', [[rect.left + 12, midY]]);
    fire(canvas, 'touchmove', [[rect.left + 50, midY]]);
    const cueShownLeft = !cue.hidden && !cue.classList.contains('right');
    fire(canvas, 'touchmove', [[rect.left + 110, midY]]);
    const cueReadyLeft = cue.classList.contains('ready');
    fire(canvas, 'touchend', [], [[rect.left + 110, midY]]);
    const cueHiddenAfter = cue.hidden;

    // 2. Left edge swipe dragged back cancels
    fire(canvas, 'touchstart', [[rect.left + 12, midY]]);
    fire(canvas, 'touchmove', [[rect.left + 110, midY]]);
    fire(canvas, 'touchend', [], [[rect.left + 20, midY]]);

    // 3. Right edge swipe left commits forward
    fire(canvas, 'touchstart', [[rect.right - 12, midY]]);
    fire(canvas, 'touchmove', [[rect.right - 110, midY]]);
    const cueRight = !cue.hidden && cue.classList.contains('right') && cue.classList.contains('ready');
    fire(canvas, 'touchend', [], [[rect.right - 110, midY]]);

    // 4. Centre horizontal drag scrolls instead of triggering back/forward
    const beforeCentre = log.length;
    fire(canvas, 'touchstart', [[rect.left + rect.width / 2, midY]]);
    fire(canvas, 'touchmove', [[rect.left + rect.width / 2 + 120, midY]]);
    const cueHiddenCentre = cue.hidden;
    fire(canvas, 'touchend', [], [[rect.left + rect.width / 2 + 120, midY]]);
    const centreEvents = log.slice(beforeCentre);

    // 5. While zoomed, left edge drag pans instead of going back
    const beforeZoom = log.length;
    view.s = 2; view.x = -100; view.y = 0; applyView();
    fire(canvas, 'touchstart', [[rect.left + 12, midY]]);
    fire(canvas, 'touchmove', [[rect.left + 110, midY]]);
    const cueHiddenZoomed = cue.hidden;
    fire(canvas, 'touchend', [], [[rect.left + 110, midY]]);
    const zoomEvents = log.slice(beforeZoom);
    resetView();

    // 6. Toolbar swipe left switches to next tab when >1 tab
    tabs = [{ id: 1 }, { id: 2 }, { id: 3 }];
    activeId = 2;
    const barY = br.top + br.height / 2;
    const barX = br.left + br.width / 2;
    fire(bar, 'touchstart', [[barX + 40, barY]]);
    const swipeEv = fire(bar, 'touchend', [], [[barX - 40, barY]]);

    // 7. Toolbar swipe right switches to previous tab
    fire(bar, 'touchstart', [[barX - 40, barY]]);
    fire(bar, 'touchend', [], [[barX + 40, barY]]);

    // 8. Toolbar swipe up opens tab list
    fire(bar, 'touchstart', [[barX, barY + 10]]);
    fire(bar, 'touchend', [], [[barX, barY - 60]]);

    // 9. Toolbar tap is NOT prevented
    fire(bar, 'touchstart', [[barX, barY]]);
    const tapEv = fire(bar, 'touchend', [], [[barX + 2, barY + 1]]);

    // Restore
    tabs = origTabs;
    activeId = origActiveId;
    actions.back = origBack;
    actions.forward = origForward;
    Side.show = origSideShow;
    WebSocket.prototype.send = origWsSend;
    ResponseFX.scroll = origScroll;

    return {
      log,
      cueShownLeft,
      cueReadyLeft,
      cueHiddenAfter,
      cueRight,
      centreEvents,
      cueHiddenCentre,
      zoomEvents,
      cueHiddenZoomed,
      swipePrevented: swipeEv.defaultPrevented,
      tapPrevented: tapEv.defaultPrevented,
    };
  });

  assert.deepEqual(errors, []);
  assert.equal(result.cueShownLeft, true, 'left cue should appear');
  assert.equal(result.cueReadyLeft, true, 'left cue should light up past threshold');
  assert.equal(result.cueHiddenAfter, true, 'cue should hide on release');
  assert.equal(result.cueRight, true, 'right cue should appear and light up');
  assert.equal(result.cueHiddenCentre, true, 'centre swipe must not show cue');
  assert.equal(result.cueHiddenZoomed, true, 'zoomed edge drag must not show cue');
  assert.equal(result.centreEvents.some((e) => e.startsWith('scroll:')), true, 'centre drag should scroll');
  assert.equal(result.centreEvents.includes('back'), false);
  assert.equal(result.zoomEvents.includes('back'), false);
  assert.equal(result.swipePrevented, true, 'toolbar swipe should cancel button click');
  assert.equal(result.tapPrevented, false, 'toolbar tap should pass through to button');
  assert.deepEqual(
    result.log.filter((e) => !e.startsWith('scroll:')),
    ['back', 'forward', 'tab-go:3', 'tab-go:1', 'side:tabs'],
  );
});
