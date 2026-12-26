const fs = require('node:fs');
const path = require('node:path');
const dir = path.resolve(__dirname, '../.adblock-cache/ubol');
const version = '2026.1223.54';
const internal = new WeakSet();

async function configure(context, ext, on) {
  const page = await context.newPage();
  internal.add(page);
  try {
    await page.goto('chrome-extension://' + ext.id + '/dashboard.html', { timeout: 8000 });
    // The split incognito worker can start after the dashboard loads.
    await page.waitForFunction(async level => {
      const mode = await chrome.runtime.sendMessage({ what: 'setDefaultFilteringMode', level }).catch(() => null);
      if (mode !== level) return false;
      if (!level) return true;
      return (await chrome.declarativeNetRequest.getEnabledRulesets()).includes('ublock-filters')
        && (await chrome.scripting.getRegisteredContentScripts()).length > 0;
    }, { timeout: 8000, polling: 150 }, on ? 3 : 0);
  } finally { await page.close().catch(() => {}); }
}

// Chrome writes compiled rules into the extension's own folder, while other browsers may be using theirs from there.
// So each browser gets a folder of its own. The files in it are links, which cost next to nothing.
const RUN = path.resolve(dir, '../ubol-run');
const fsp = fs.promises;
async function link(from, to) {
  await fsp.mkdir(to, { recursive: true });
  await Promise.all((await fsp.readdir(from, { withFileTypes: true })).map((f) => {
    if (f.name === '_metadata') return;
    const a = path.join(from, f.name), b = path.join(to, f.name);
    return f.isDirectory() ? link(a, b) : fsp.link(a, b).catch(() => fsp.copyFile(a, b));
  }));
}
const wipe = (d) => fsp.rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 400 }).catch(() => {});
// Folders are named after the server that made them; clear away what a stopped one left behind.
const swept = fsp.readdir(RUN).catch(() => []).then((all) => Promise.all(all.map((name) => {
  try { process.kill(parseInt(name, 10), 0); } catch (e) { if (e.code === 'ESRCH') return wipe(path.join(RUN, name)); }
})));
let count = 0;
async function install(browser) {
  await swept;
  const own = path.join(RUN, process.pid + '-' + ++count);
  let timer;
  browser.once('disconnected', () => wipe(own));
  try {
    await link(dir, own);
    return await Promise.race([browser.installExtension(own, { enabledInIncognito: true }),
      new Promise((_, no) => { timer = setTimeout(no, 10000, Error('installing it took too long')); })]);
  } finally { clearTimeout(timer); }
}

async function enable(context, existing) {
  if (!fs.existsSync(path.join(dir, 'manifest.json'))) throw Error('Run npm run install:ubol');
  const browser = context.browser();
  const ext = existing || await install(browser);
  try {
    await configure(context, ext, true);
    return ext;
  } catch (err) {
    await browser.uninstallExtension(ext);
    throw err;
  }
}
module.exports = { enable, configure, dir, version, internal };
