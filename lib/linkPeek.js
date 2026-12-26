// A disposable context keeps preview requests out of session cookies, tabs and history.
module.exports = async function linkPeek(s, ws, m) {
  ws.cancelPeek?.();
  const tab = s.active;
  if (m.cancel || !tab?.page || tab.id !== m.id || !Number.isSafeInteger(m.token) ||
      !Number.isFinite(m.x) || !Number.isFinite(m.y) || !s.clients.has(ws)) return;
  if (Date.now() - (ws.peekTime || 0) < 200) return;
  ws.peekTime = Date.now();
  let context, url;
  const current = () => ws.cancelPeek === cancel && s.active === tab && ws.readyState === 1 && s.clients.has(ws);
  const reply = data => {
    if (current()) ws.send(JSON.stringify({ type: 'link-peek', token: m.token, url, ...data }));
  };
  function cancel() {
    clearTimeout(deadline);
    if (ws.cancelPeek === cancel) delete ws.cancelPeek;
    if (context) { context.close().catch(() => {}); context = null; }
  }
  ws.cancelPeek = cancel;
  const deadline = setTimeout(() => { if (url) reply({ error: true }); cancel(); }, 9500);
  try {
    const href = await tab.page.evaluate((x, y) => {
      let node = document.elementFromPoint(x, y);
      while (node?.shadowRoot) {
        const child = node.shadowRoot.elementFromPoint(x, y);
        if (!child || child === node) break;
        node = child;
      }
      const a = node?.closest('a[href],area[href]');
      if (!a || a.hasAttribute('download')) return;
      const link = new URL(a.getAttribute('href'), a.baseURI);
      if (link.href.split('#')[0] === location.href.split('#')[0]) return;
      return link.href;
    }, m.x / tab.zoom, m.y / tab.zoom);
    if (!current() || typeof href !== 'string' || href.length > 8192) return;
    const target = new URL(href);
    if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) return;
    url = target.href;
    reply({ loading: true });
    context = await s.browser.createBrowserContext({
      proxyServer: 'http://127.0.0.1:' + s.proxy.port, proxyBypassList: ['<-loopback>'],
      downloadBehavior: { policy: 'deny' }
    });
    if (!current()) return;
    const page = await context.newPage({ background: true });
    page.on('dialog', d => d.dismiss().catch(() => {}));
    page.on('popup', p => p?.close().catch(() => {}));
    await page.setViewport({ width: 1024, height: 640 });
    await page.setRequestInterception(true);
    page.on('request', req => {
      const block = req.resourceType() === 'media' || !['GET','HEAD'].includes(req.method());
      (block ? req.abort() : req.continue()).catch(() => {});
    });
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 6500 });
    await page.waitForNetworkIdle({ idleTime: 250, timeout: 1200 }).catch(() => {});
    if (!current()) return;
    const title = (await page.title()).slice(0, 180);
    const image = await page.screenshot({ type: 'jpeg', quality: 76, encoding: 'base64' });
    reply({ title, image });
  } catch { if (url) reply({ error: true }); }
  finally { cancel(); }
};
