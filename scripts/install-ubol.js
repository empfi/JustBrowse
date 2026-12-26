const { dir, version } = require('../lib/ubol');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
async function install() {
  const url = 'https://github.com/uBlockOrigin/uBOL-home/releases/download/' + version + '/uBOLite_' + version + '.chromium.zip';
  const res = await fetch(url);
  if (!res.ok) throw Error('Download failed ' + res.status);
  const bytes = Buffer.from(await res.arrayBuffer());
  if (createHash('sha256').update(bytes).digest('hex') !== '23786d6edc047dbb0705bfa23b1abaea564e0569baa8868599f858c35450ebb5') throw Error('uBOL checksum mismatch');
  fs.mkdirSync(dir, {recursive:true});
  const zip = path.join(path.dirname(dir), 'ubol.zip');
  fs.writeFileSync(zip, bytes);
  if (process.platform === 'win32') execFileSync('tar.exe', ['-xf', zip, '-C', dir]);
  else execFileSync('unzip', ['-oq', zip, '-d', dir]);
  console.log('Installed uBlock Origin Lite', version);
}
install().catch(err => { console.error(err); process.exitCode = 1; });
