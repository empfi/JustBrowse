'use strict';
// Single entry point for Pelican and local installs. Keep the server in this
// process so the panel's stop signal reaches its session snapshot handler.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const env = process.env;
process.chdir(__dirname);

function run(file, args, cwd = __dirname) {
  execFileSync(file, args, {cwd, stdio: 'inherit'});
}

function prepareLinux(chrome) {
  const cache = path.join(__dirname, '.pelican');
  const arch = execFileSync('dpkg-architecture', ['-qDEB_HOST_MULTIARCH'], {encoding:'utf8'}).trim();
  const libs = path.join(cache, 'root/usr/lib', arch);
  env.LD_LIBRARY_PATH = [libs, env.LD_LIBRARY_PATH].filter(Boolean).join(':');
  const missing = () => execFileSync('ldd', [chrome], {encoding:'utf8'}).split('\n').filter(line => line.includes('not found'));
  if (!missing().length) return;

  // The generic Pelican Node 24 image is Debian trixie. Download signed
  // distribution packages without installing anything into the base image.
  console.log('Preparing Chrome libraries for Pelican...');
  const archives = path.join(cache, 'archives');
  fs.mkdirSync(path.join(archives, 'partial'), {recursive:true});
  const opts = ['-o', 'Debug::NoLocking=1', '-o', 'Dir::Cache::archives=' + archives,
    '-o', 'Dir::Cache::pkgcache=', '-o', 'Dir::Cache::srcpkgcache='];
  const lists = path.join(cache, 'lists');
  fs.mkdirSync(path.join(lists,'partial'), {recursive:true});
  opts.push('-o', 'Dir::State::lists=' + lists, '-o', 'Acquire::Languages=none');
  run('apt-get', [...opts, 'update']);
  run('apt-get', [...opts, '--download-only', '--no-install-recommends', '-y', 'install',
    'libatk-bridge2.0-0t64', 'libatk1.0-0t64', 'libcups2t64', 'libdrm2', 'libxkbcommon0',
    'libxcomposite1', 'libxdamage1', 'libxfixes3', 'libxrandr2', 'libgbm1', 'libasound2t64',
    'libpango-1.0-0', 'libcairo2', 'libnss3', 'libx11-xcb1', 'libxshmfence1']);
  for (const name of fs.readdirSync(archives)) {
    if (name.endsWith('.deb')) run('dpkg-deb', ['-x', path.join(archives,name), path.join(cache,'root')]);
  }
  const left = missing();
  if (left.length) throw Error('Missing Chrome libraries: ' + left.join(', '));
}

async function start() {
  const port = env.SERVER_PORT || env.PORT || '3000';
  if (!/^\d+$/.test(port) || Number(port)<1 || Number(port)>65535) throw Error('Invalid SERVER_PORT or PORT');
  env.PORT = String(Number(port));
  if (env.SERVER_PORT) {
    env.HOST = '0.0.0.0';
    // Generic Node eggs expose NODE_ARGS, but often do not allow custom env vars.
    if (process.argv.slice(2).includes('--no-sandbox')) env.NO_SANDBOX = '1';
    if (process.platform === 'linux' && !fs.existsSync('/dev/dri') && !fs.existsSync('/dev/nvidia0')) {
      env.GPU ??= '0';
    }
    env.WARM_BROWSER ??= '0';
    env.MAX_TOTAL ??= '3';
    env.MAX_SESSIONS ??= '2';
  }
  if (!fs.existsSync('node_modules/puppeteer/package.json')) {
    if (process.platform === 'win32') throw Error('Run npm ci first.');
    run('npm', ['ci','--omit=dev','--no-audit','--no-fund']);
  }
  if (process.platform === 'linux' && env.SERVER_PORT) {
    const chrome = env.CHROME_PATH || await require('puppeteer').executablePath();
    if (!env.CHROME_PATH && !fs.existsSync(chrome)) {
      run(process.execPath, ['node_modules/puppeteer/install.mjs']);
    }
    if (!fs.existsSync(chrome)) throw Error('Chrome unavailable. Check CHROME_PATH or the Puppeteer download.');
    if (!env.CHROME_PATH) prepareLinux(chrome);
    const check = spawnSync(chrome, ['--version'], {encoding:'utf8'});
    if (check.status !== 0) throw Error(check.stderr || check.error?.message || 'Chrome failed to start');
    console.log(check.stdout.trim(), process.arch);
    // --version does not create any renderer processes. Exercise one before
    // announcing readiness, keeping diagnostics away from real user pages.
    const {mkdtempSync, rmSync} = fs;
    const profile = mkdtempSync(path.join(require('node:os').tmpdir(), 'justbrowse-probe-'));
    const runProbe = (noSandbox) => spawnSync(chrome, [
      '--headless', '--disable-dev-shm-usage', '--no-first-run', '--disable-background-networking',
      '--user-data-dir=' + profile, ...(noSandbox ? ['--no-sandbox'] : []),
      ...(env.GPU === '0' ? ['--disable-gpu'] : []), '--dump-dom', 'about:blank'
    ], {encoding:'utf8', timeout:20000, killSignal:'SIGKILL'});
    try {
      // Auto-detect sandbox support unless the operator explicitly disabled it.
      if (env.NO_SANDBOX !== '1') {
        let probe = runProbe(false);
        if (!(probe.status === 0 && probe.stdout && probe.stdout.includes('<html'))) {
          const log = probe.stderr || '';
          if (/sandbox|namespace|zygote/i.test(log)) {
            console.log('Chrome sandbox unavailable in this container; falling back to --no-sandbox.');
            env.NO_SANDBOX = '1';
            probe = runProbe(true);
          }
          if (!(probe.status === 0 && probe.stdout && probe.stdout.includes('<html'))) {
            const l2 = probe.stderr || '';
            const reason = l2.split('\n').find(line => /FATAL|No usable sandbox|namespace|shared libraries|without --no-sandbox/i.test(line));
            const detail = reason || probe.error?.message || l2.trim().slice(-800) || 'No renderer output';
            throw Error('Chrome renderer failed (' + (probe.signal || probe.status) + '): ' + detail);
          }
        }
      } else {
        const probe = runProbe(true);
        if (probe.status !== 0 || !probe.stdout?.includes('<html')) {
          const log = probe.stderr || '';
          const reason = log.split('\n').find(line => /FATAL|No usable sandbox|namespace|shared libraries|without --no-sandbox/i.test(line));
          const detail = reason || probe.error?.message || log.trim().slice(-800) || 'No renderer output';
          throw Error('Chrome renderer failed (' + (probe.signal || probe.status) + '): ' + detail);
        }
      }
    } finally {
      rmSync(profile, {recursive:true, force:true, maxRetries:3});
    }
  }
  require('./server');
}
start().catch(error => {
  console.error('Startup failed:',error.message);
  process.exitCode = 1;
});
