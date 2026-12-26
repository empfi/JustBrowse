const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const { once } = require('node:events');
test('uBOL blocks before proxy, isolates toggles and survives resume', async t => {
  process.env.DATA_DIR = fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(),'ubol-test-'));
  process.env.ALLOW_LOCAL_NETWORK = '1';
  const S = require('../lib/sessions');
  const hits = [];
  const proxy = http.createServer((req,res)=>{
    hits.push(req.url);
    if(req.url.endsWith('.js')) { res.setHeader('content-type','application/javascript'); res.end(''); }
    else { res.setHeader('content-type','text/html'); res.end('<title>Fixture</title><script src="http://media.trafficjunky.net/ads.js"></script><script src="/good.js"></script>'); }
  }).listen(0,'127.0.0.1');
  await once(proxy,'listening');
  // Don't keep the test process alive for the server's periodic autosaves.
  const interval = global.setInterval;
  global.setInterval = (...args) => interval(...args).unref();
  try { await S.init({key:null}); } finally { global.setInterval = interval; }
  t.after(async()=>{ await S.shutdown(); proxy.close(); });
  const create = () => S.createSession({url:'http://example.test/', owner:'fixture', adblock:true,proxy:'http://127.0.0.1:'+proxy.address().port});
  const load = async s => {
    await s.active.page.waitForFunction(() => document.title === 'Fixture');
    hits.length = 0;
    await s.active.page.goto('http://example.test/check');
    assert.ok(hits.some(x=>x.endsWith('/good.js')),hits.join(','));
    assert.equal(s.tabs.length,1);
    return hits.some(x=>x.endsWith('/ads.js'));
  };
  const a = await create(), b = await create();
  assert.ok(a.ubol && b.ubol);
  assert.equal(await load(a),false);
  assert.ok(a.blocked>0);
  await S.handleMessage(a,null,{type:'adblock',on:false});
  await new Promise(resolve=>setTimeout(resolve,400));
  assert.equal(await load(a),true);
  assert.equal(await load(b),false);
  await S.handleMessage(a,null,{type:'adblock',on:true});
  await new Promise(resolve=>setTimeout(resolve,400));
  assert.ok(a.ubol);
  assert.equal(await load(a),false);
  await S.suspendSession(a);
  await S.resumeSession(a);
  assert.ok(a.ubol);
  assert.equal(await load(a),false);
});
