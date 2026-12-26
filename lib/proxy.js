// Every session's traffic goes through its own tiny local proxy. That gives us three things:
//  - pages can't reach this machine or the local network (checked after DNS, so tricks with DNS don't help)
//  - a session can use an upstream proxy (http, https or socks5, with a login)
//  - we learn the real reason a site failed to load
const http = require('http');
const net = require('net');
const tls = require('tls');
const dns = require('dns');
const { SocksClient } = require('socks');

const blocked = new net.BlockList();
for (const [a, p] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['224.0.0.0', 4], ['240.0.0.0', 4]]) blocked.addSubnet(a, p, 'ipv4');
for (const [a, p] of [['::', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['2002::', 16],
  ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8]]) blocked.addSubnet(a, p, 'ipv6');

function isPrivate(ip) {
  const v = net.isIP(ip);
  if (v === 4) return blocked.check(ip, 'ipv4');
  if (v !== 6) return true;
  // IPv4 written as IPv6 has no honest use here. (It can't go in the list: Node would then match every IPv4 address.)
  try { if (new URL(`http://[${ip.split('%')[0]}]`).hostname.startsWith('[::ffff:')) return true; } catch { return true; }
  return blocked.check(ip, 'ipv6');
}
const err = (code, msg) => Object.assign(new Error(msg || code), { code });

// Node answers only a few lookups at a time, and a page opens many connections to the same few hosts.
const names = new Map(); // host -> { t, answer }
function resolve(host, family) {
  const key = family + host, now = Date.now(), hit = names.get(key);
  if (hit && now - hit.t < 60000) return hit.answer;
  if (names.size > 2000) names.clear();
  const answer = dns.promises.lookup(host, { all: true, family });
  names.set(key, { t: now, answer });
  answer.catch(() => names.delete(key));
  return answer;
}

function safeLookup(host, opts, cb) {
  const done = (e, list) => {
    if (e) return cb(e);
    const ok = list.filter((x) => !isPrivate(x.address));
    if (!ok.length) return cb(err('EBLOCKED'));
    if (opts.all) cb(null, ok); else cb(null, ok[0].address, ok[0].family);
  };
  resolve(host, opts.family || 0).then((list) => done(null, list), done);
}

function parseProxy(str) {
  str = String(str || '').trim();
  if (!str) return null;
  if (!/^[a-z0-9]+:\/\//i.test(str)) str = 'http://' + str;
  let u;
  try { u = new URL(str); } catch { throw new Error('That proxy address is not valid.'); }
  const type = u.protocol.slice(0, -1);
  if (!['http', 'https', 'socks5'].includes(type)) throw new Error('Use an http, https or socks5 proxy.');
  const port = +u.port || { http: 80, https: 443, socks5: 1080 }[type];
  if (!u.hostname) throw new Error('That proxy address is not valid.');
  return { type, host: u.hostname.replace(/^\[|\]$/g, ''), port, user: decodeURIComponent(u.username), pass: decodeURIComponent(u.password) };
}

const dial = (opts, secure) => new Promise((resolve, reject) => {
  const s = secure ? tls.connect({ servername: net.isIP(opts.host) ? undefined : opts.host, ...opts }) : net.connect(opts);
  const timer = setTimeout(() => s.destroy(err('ETIMEDOUT')), 20000);
  s.once(secure ? 'secureConnect' : 'connect', () => { clearTimeout(timer); s.removeListener('error', reject); s.setNoDelay(true); resolve(s); });
  s.once('error', (e) => { clearTimeout(timer); reject(e.errors ? e.errors[0] : e); });
});

const proxyAuth = (up) => (up.user ? 'Basic ' + Buffer.from(`${up.user}:${up.pass}`).toString('base64') : null);

async function viaHttpProxy(up, host, port) {
  const s = await dial({ host: up.host, port: up.port }, up.type === 'https').catch(() => { throw err('EPROXY'); });
  const target = `${net.isIPv6(host) ? `[${host}]` : host}:${port}`;
  const auth = proxyAuth(up);
  s.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${auth ? `Proxy-Authorization: ${auth}\r\n` : ''}\r\n`);
  return new Promise((resolve, reject) => {
    let buf = Buffer.alloc(0);
    const fail = (code) => { clearTimeout(timer); s.destroy(); reject(err(code)); };
    const onErr = () => fail('EPROXY');
    const timer = setTimeout(onErr, 20000);
    const onData = (d) => {
      buf = Buffer.concat([buf, d]);
      const end = buf.indexOf('\r\n\r\n');
      if (end < 0) { if (buf.length > 16384) onErr(); return; }
      const status = +(/^HTTP\/1\.\d (\d+)/.exec(buf.toString('latin1', 0, 40)) || [])[1];
      if (status === 407) return fail('EPROXYAUTH');
      if (status !== 200) return fail('EPROXYREFUSED');
      clearTimeout(timer);
      s.pause();
      s.removeListener('data', onData); s.removeListener('error', onErr); s.removeListener('close', onErr);
      if (buf.length > end + 4) s.unshift(buf.subarray(end + 4));
      resolve(s);
    };
    s.on('data', onData); s.on('error', onErr); s.on('close', onErr);
  });
}

async function createProxy({ upstream = null, allowLocal = false } = {}) {
  const socks = new Set();
  const reasons = new Map(); // host -> why it failed last
  const track = (s) => { socks.add(s); s.on('error', () => {}); s.on('close', () => socks.delete(s)); return s; };
  const self = { upstream };

  async function open(host, port) {
    const local = net.isIP(host) ? isPrivate(host) : /(^|\.)(localhost|local|internal|lan|home\.arpa)$/i.test(host);
    if (local && !allowLocal) throw err('EBLOCKED');
    const up = self.upstream;
    if (!up) return dial({ host, port, ...(allowLocal ? {} : { lookup: safeLookup }) });
    if (up.type === 'socks5') {
      try {
        return (await SocksClient.createConnection({
          proxy: { host: up.host, port: up.port, type: 5, ...(up.user ? { userId: up.user, password: up.pass } : {}) },
          command: 'connect', destination: { host, port }, timeout: 20000,
        })).socket;
      } catch (e) { throw err(/auth/i.test(e.message) ? 'EPROXYAUTH' : /rejected/i.test(e.message) ? 'EPROXYREFUSED' : 'EPROXY'); }
    }
    return viaHttpProxy(up, host, port);
  }
  const note = (host, e) => { if (reasons.size > 200) reasons.clear(); reasons.set(host.toLowerCase(), e.code || 'EUNKNOWN'); };

  const srv = http.createServer(async (req, res) => { // plain http://
    let u;
    try { u = new URL(req.url); if (u.protocol !== 'http:') throw 0; } catch { return req.socket.destroy(); }
    const host = u.hostname.replace(/^\[|\]$/g, '');
    const up = self.upstream;
    const viaHttp = up && up.type !== 'socks5';
    try {
      const sock = track(viaHttp
        ? await (net.isIP(host) && isPrivate(host) && !allowLocal ? Promise.reject(err('EBLOCKED')) : dial({ host: up.host, port: up.port }, up.type === 'https').catch(() => { throw err('EPROXY'); }))
        : await open(host, +u.port || 80));
      reasons.delete(host.toLowerCase());
      if (req.destroyed) return sock.destroy();
      const headers = { ...req.headers };
      delete headers['proxy-connection']; delete headers['proxy-authorization'];
      headers.connection = 'close';
      if (viaHttp && proxyAuth(up)) headers['proxy-authorization'] = proxyAuth(up);
      const out = http.request({ createConnection: () => sock, method: req.method, path: viaHttp ? u.href : u.pathname + u.search, headers }, (r) => {
        const raw = [];
        for (let i = 0; i < r.rawHeaders.length; i += 2) if (!/^(connection|keep-alive|proxy-.*)$/i.test(r.rawHeaders[i])) raw.push(r.rawHeaders[i], r.rawHeaders[i + 1]);
        try { res.writeHead(r.statusCode, r.statusMessage, raw); } catch { return req.socket.destroy(); }
        r.pipe(res);
        r.on('error', () => res.destroy());
      });
      out.on('error', () => req.socket.destroy());
      res.on('close', () => sock.destroy());
      req.pipe(out);
    } catch (e) { note(host, e); req.socket.destroy(); }
  });

  srv.on('connect', async (req, client, head) => { // https:// and websockets
    track(client);
    let host = '', port = 443;
    try { const u = new URL('http://' + req.url); host = u.hostname.replace(/^\[|\]$/g, ''); port = +u.port || 80; } catch { return client.destroy(); }
    try {
      const s = track(await open(host, port));
      reasons.delete(host.toLowerCase());
      if (client.destroyed) return s.destroy();
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) s.write(head);
      s.pipe(client); client.pipe(s);
      s.on('close', () => client.destroy()); client.on('close', () => s.destroy());
    } catch (e) { note(host, e); client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'); }
  });
  srv.on('connection', track);
  srv.on('clientError', (e, s) => s.destroy());
  srv.requestTimeout = 0; srv.headersTimeout = 60000; srv.timeout = 0;
  await new Promise((res, rej) => { srv.once('error', rej); srv.listen(0, '127.0.0.1', res); });

  self.port = srv.address().port;
  self.reason = (host) => reasons.get(String(host).toLowerCase());
  self.setUpstream = (u) => { self.upstream = u; for (const s of socks) s.destroy(); };
  self.close = () => { srv.close(); for (const s of socks) s.destroy(); };
  return self;
}

module.exports = { createProxy, parseProxy, isPrivate };
