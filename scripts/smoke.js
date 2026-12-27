'use strict';
const {spawn} = require('node:child_process');
const {randomUUID} = require('node:crypto');
const {mkdtempSync} = require('node:fs');
const {tmpdir} = require('node:os');
const {join} = require('node:path');
const assert = require('node:assert/strict');

async function smoke() {
  const password = randomUUID();
  const server = spawn(process.execPath, ['start.js', ...process.argv.slice(2)], {
    env: {...process.env, SERVER_PORT:'18371', PORT:'18372', PASSWORD:password,
      DATA_DIR:mkdtempSync(join(tmpdir(),'justbrowse-')), WARM_BROWSER:'0'},
    stdio:['ignore','pipe','inherit'],
  });
  const url = 'http://127.0.0.1:18371';
  try {
    await new Promise((resolve,reject) => {
      server.once('exit', code => reject(Error('Early exit ' + code)));
      server.stdout.on('data', chunk => {
        process.stdout.write(chunk);
        if (chunk.includes('Private Browser running on http://0.0.0.0:18371')) resolve();
      });
    });
    const post = (route, body, cookie='') => fetch(url + route, {
      method:'POST', headers:{'content-type':'application/json', cookie}, body:JSON.stringify(body)
    });
    const login = await post('/api/login', {password});
    assert.equal(login.status, 200);
    const cookie = login.headers.getSetCookie().map(s=>s.split(';')[0]).join('; ');
    const session = await post('/api/sessions', {width:1024,height:720,adblock:false}, cookie);
    if (!session.ok) throw Error(await session.text());
    assert.match((await session.json()).id, /^[a-f0-9]{24}$/);
    console.log('Passed port allocation, sign-in and Chrome session creation.');
  } finally { server.kill('SIGINT'); }
}
smoke().catch(err=>{console.error(err);process.exitCode=1;});
