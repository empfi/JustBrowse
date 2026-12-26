const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const http = require('node:http');
const {once} = require('node:events');
const {spawn} = require('node:child_process');
test('tab and link previews leave the active page unchanged', async t => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'peek-'));
  const visits = [];
  const site = http.createServer((req,res)=>{
    res.setHeader('content-type','text/html');
    if (req.url === '/destination') {
      visits.push(req.headers.cookie);
      return res.end('<title>Trail guide</title><body style="margin:0;padding:60px;background:#d9e3da;color:#19352c;font:28px system-ui"><h1>Trail guide</h1>Explore the northern route</body>');
    }
    res.end(req.url === '/watch' ? `<title>Live studio</title><body style="background:#183740;color:white;font:36px sans-serif"><h1>Live studio</h1>
      <video autoplay muted></video><script>
      const c=document.createElement('canvas'), ctx=c.getContext('2d');
      document.querySelector('video').srcObject=c.captureStream(10);
      let i=0;setInterval(()=>{ctx.fillStyle='#129e83';ctx.fillRect(0,0,300,150);ctx.fillStyle='white';ctx.font='42px sans-serif';ctx.fillText(++i,80,90);document.body.style.backgroundColor=i%3?'#183740':'#364178'},130)
      </script>` : '<title>Foreground</title><script>document.cookie="private=yes"</script><a href="/destination" style="display:block;padding:70px;font:24px system-ui">Read the trail guide</a>');
  }).listen(0,'127.0.0.1');
  await once(site,'listening');
  const port = http.createServer().listen(0,'127.0.0.1');
  await once(port,'listening');
  const PORT = port.address().port;
  port.close();
  const server = spawn(process.execPath,['server.js'],{env:{...process.env,PORT,DATA_DIR:dir,ALLOW_LOCAL_NETWORK:'1'}});
  t.after(()=>{server.kill();site.close();});
  await once(server.stdout,'data');
  const b = await (await import('puppeteer')).launch();
  t.after(()=>b.close());
  const p = await b.newPage();
  p.setDefaultTimeout(9000);
  const errors = [];
  p.on('pageerror',e=>errors.push(e.message));
  await p.setViewport({width:1280,height:800});
  await p.goto('http://localhost:'+PORT);
  await p.evaluate(()=>localStorage.pb_adblock='0');
  await p.type('#password','test-pass-123');
  await p.keyboard.press('Enter');
  await p.waitForSelector('#hq',{visible:true});
  const url = 'http://127.0.0.1:'+site.address().port;
  await p.type('#hq',url+'/');
  await p.keyboard.press('Enter');
  await p.waitForFunction(()=>tab()?.title==='Foreground');
  const start = await p.evaluate(url=>{send({type:'tab-new',background:true,url});return activeId},url+'/watch');
  await p.waitForFunction(()=>tabs[1]?.title==='Live studio' && !tabs[1].loading);
  await new Promise(r=>setTimeout(r,700));
  await p.hover('#tabs .tab:last-child');
  await p.waitForSelector('#tabPeek [aria-label="Pause"]',{visible:true});
  const img = await p.$eval('#tabPeek img',i=>i.src);
  await p.waitForFunction(old=>document.querySelector('#tabPeek img').hasAttribute('src') && document.querySelector('#tabPeek img').src!==old,{},img);
  if(process.env.PEEK_SHOT) await p.screenshot({path:process.env.PEEK_SHOT,captureBeyondViewport:false,clip:{x:260,y:0,width:530,height:350}});
  await p.click('#tabPeek [aria-label="Pause"]');
  await p.waitForSelector('#tabPeek [aria-label="Play"]',{visible:true});
  await p.click('#tabPeek [aria-label="Unmute"]');
  await p.waitForSelector('#tabPeek [aria-label="Mute"]',{visible:true});
  assert.equal(await p.evaluate(()=>activeId),start);
  await p.mouse.move(1100,600);
  await p.waitForSelector('#tabPeek',{hidden:true});
  const screen = await p.$eval('#screen', n=>n.getBoundingClientRect().toJSON());
  const before = await p.evaluate(()=>JSON.stringify([activeId,tabs.map(t=>t.url),hist]));
  await p.keyboard.down('Shift');
  await p.mouse.move(screen.x+110,screen.y+80);
  await p.waitForFunction(()=>document.querySelector('#linkPeek img').naturalWidth>0);
  assert.equal(await p.$eval('#linkPeek strong',n=>n.textContent),'Trail guide');
  assert.deepEqual(visits,[undefined]);
  if(process.env.LINK_SHOT) await p.screenshot({path:process.env.LINK_SHOT});
  await p.keyboard.up('Shift');
  await p.waitForSelector('#linkPeek',{hidden:true});
  assert.equal(await p.evaluate(()=>JSON.stringify([activeId,tabs.map(t=>t.url),hist])),before);
  assert.deepEqual(errors,[]);
});
