// Login + encryption at rest.
// A random master key encrypts every stored file (AES-256-GCM). The key itself is only ever stored wrapped:
// once by the password (scrypt) and once per logged-in device (by that device's secret login token).
// So the data folder on its own is useless to someone who copies it.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const MAGIC = Buffer.from('PBX1');
const TOKEN_DAYS = 30;
const sha = (x) => crypto.createHash('sha256').update(x).digest('hex');
const scrypt = (pw, salt) => new Promise((res, rej) =>
  crypto.scrypt(pw.normalize('NFKC'), salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (e, k) => (e ? rej(e) : res(k))));
const tokenKey = (t) => Buffer.from(crypto.hkdfSync('sha256', Buffer.from(t, 'hex'), '', 'pb-token', 32));

function seal(key, buf, aad) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([c.update(buf), c.final()]);
  return Buffer.concat([MAGIC, iv, c.getAuthTag(), ct]);
}
function unseal(key, buf, aad) {
  const d = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(4, 16), { authTagLength: 16 });
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(buf.subarray(16, 32));
  return Buffer.concat([d.update(buf.subarray(32)), d.final()]);
}

class Vault {
  constructor(dir) {
    this.file = path.join(dir, 'auth.json');
    this.key = null;
    this.data = null;
    this.onOpen = () => {};
    this.setupCode = crypto.randomInt(0, 1e8).toString().padStart(8, '0');
    if (fs.existsSync(this.file)) this.data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
  }

  get needsSetup() { return !this.data; }

  // PASSWORD from the environment: create or unlock right at startup.
  async useEnv(pw, oldPw) {
    if (!this.data) return this.create(pw);
    if (await this.#unlock(pw)) return;
    if (oldPw && (await this.#unlock(oldPw))) {
      await this.#wrap(pw);
      return;
    }
    throw new Error('PASSWORD does not match the one the stored data is encrypted with. To change it, start once with OLD_PASSWORD set to the previous one.');
  }

  async create(pw) {
    if (this.data) throw new Error('A password is already set.');
    this.key = crypto.randomBytes(32);
    this.data = { v: 1, tokens: [] };
    await this.#wrap(pw);
    this.onOpen();
  }

  async #wrap(pw) {
    const salt = crypto.randomBytes(16);
    const k = await scrypt(pw, salt);
    this.data.salt = salt.toString('hex');
    this.data.wrapped = seal(k, this.key, 'master').toString('base64');
    this.data.tokens = []; // a new password signs every device out
    this.#save();
  }

  async #unlock(pw) {
    const k = await scrypt(pw, Buffer.from(this.data.salt, 'hex'));
    let key;
    try { key = unseal(k, Buffer.from(this.data.wrapped, 'base64'), 'master'); } catch { return false; }
    this.#opened(key);
    return true;
  }

  #opened(key) { if (!this.key) { this.key = key; this.onOpen(); } }

  #save() {
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  async login(pw) { return (await this.#unlock(pw)) ? this.issue() : null; }

  issue() {
    const token = crypto.randomBytes(32).toString('hex');
    const now = Date.now();
    this.data.tokens = this.data.tokens.filter((t) => t.exp > now).slice(-49);
    this.data.tokens.push({ h: sha(token), exp: now + TOKEN_DAYS * 86400000, w: seal(tokenKey(token), this.key, 'token').toString('base64') });
    this.#save();
    return token;
  }

  // True for a valid login. After a restart, the first valid device also unlocks the stored data.
  check(token) {
    if (!this.data || !/^[a-f0-9]{64}$/.test(token || '')) return false;
    const h = sha(token);
    const t = this.data.tokens.find((x) => x.h === h && x.exp > Date.now());
    if (!t) return false;
    if (!this.key) {
      try { this.#opened(unseal(tokenKey(token), Buffer.from(t.w, 'base64'), 'token')); } catch { return false; }
    }
    return true;
  }

  revoke(token) {
    const h = sha(token || '');
    this.data.tokens = this.data.tokens.filter((t) => t.h !== h);
    this.#save();
  }

  encrypt(buf, name) { return seal(this.key, Buffer.from(buf), name); }
  // Files written before encryption existed are returned as they are.
  decrypt(buf, name) { return buf.subarray(0, 4).equals(MAGIC) ? unseal(this.key, buf, name) : buf; }
  isEncrypted(buf) { return buf.subarray(0, 4).equals(MAGIC); }
}

// Failed logins per address: 5 tries, then a lockout that doubles each time (1 minute up to 1 hour).
class Limiter {
  constructor() { this.m = new Map(); setInterval(() => this.sweep(), 600000).unref(); }
  key(ip = '') {
    ip = ip.replace(/^::ffff:/, '');
    return ip.includes(':') ? ip.split(':').slice(0, 4).join(':') : ip; // IPv6: whole /64
  }
  sweep() { for (const [k, v] of this.m) if (Date.now() - v.t > 86400000) this.m.delete(k); }
  wait(ip) { const e = this.m.get(this.key(ip)); return e ? Math.max(0, Math.ceil((e.until - Date.now()) / 1000)) : 0; }
  attempt(ip) { // counted before the password is checked, so parallel guesses can't slip through
    const k = this.key(ip);
    const e = this.m.get(k) || { n: 0, until: 0, t: 0 };
    e.n++; e.t = Date.now();
    if (e.n >= 5) e.until = Date.now() + Math.min(3600000, 60000 * 2 ** (e.n - 5));
    this.m.set(k, e);
  }
  ok(ip) { this.m.delete(this.key(ip)); }
}

module.exports = { Vault, Limiter };
