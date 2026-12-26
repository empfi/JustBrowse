const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const http = require('node:http');
const {once} = require('node:events');
const {spawn} = require('node:child_process');
test('WebRTC motion, local feedback and JPEG recovery', async t => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'rtc-'));

  const site = http.createServer((req,res)=>{
    res.setHeader('content-type','text/html');
    res.end(`<title>Streaming</title><style>
      body {margin:0;height:4000px;background:#282828}
      a {display:block;width:200px;height:60px;background:white}
      canvas {position:fixed;top:80px;left:0}
    </style><a href="/target">Test link</a><canvas width="820" height="460"></canvas>
    <script>
      let n=0;
      const ctx=document.querySelector('canvas').getContext('2d');
      setInterval(()=>{
        ctx.fillStyle=++n%24<12?'#ed3311':'#1144ee';
        ctx.fillRect(0,0,820,460);
        ctx.fillStyle='white';ctx.fillRect(n%810,0,10,460);
      },32)
    </script>`);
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
  p.setDefaultTimeout(18000);
  const errors = [];
  p.on('pageerror',e=>errors.push(e.message));
  await p.setViewport({width:1280,height:800});
  await p.goto('http://localhost:'+PORT);
  await p.evaluate(()=>{localStorage.pb_adblock='0';localStorage.pb_rtc='1';localStorage.pb_predict='1'});
  await p.type('#password','test-pass-123');
  await p.keyboard.press('Enter');
  await p.waitForSelector('#hq',{visible:true});
  const url = 'http://127.0.0.1:'+site.address().port;
  await p.type('#hq',url+'/');
  await p.keyboard.press('Enter');

  await p.waitForFunction(()=>tab()?.title==='Streaming');
  await p.waitForFunction(()=>Stream.stats?.frames>5);
  if (process.env.STREAM_SHOT) {
    await p.click('[data-do="more"]');
    await new Promise(resolve=>setTimeout(resolve,350));
    await p.screenshot({path:process.env.STREAM_SHOT});
    await p.keyboard.press('Escape');
  }
  const stats = await p.evaluate(()=>Stream.stats);
  assert.ok(stats.bitrate>=400000 && stats.bitrate<=12000000);
  assert.ok([20,30,60].includes(stats.fps));
  if (process.env.RTC_DIAGNOSTICS) {
    console.log(stats);
    console.log(require('node:child_process').execFileSync('nvidia-smi',['--query-gpu=encoder.stats.sessionCount,utilization.encoder','--format=csv'],{encoding:'utf8'}));
  }
  const color = () => p.evaluate(()=>ctx.getImageData(120,180,1,1).data[0]);
  const first = await color();
  await p.waitForFunction(n=>Math.abs(ctx.getImageData(120,180,1,1).data[0]-n)>80,{},first);
  const r = await p.$eval('#screen',n=>n.getBoundingClientRect().toJSON());
  await p.mouse.move(r.x+50,r.y+25);
  await p.waitForFunction(()=>canvas.style.cursor==='pointer');
  await p.mouse.move(r.x+350,r.y+25);
  await p.waitForFunction(()=>canvas.style.cursor==='default');
  assert.equal(await p.evaluate(()=>{ResponseFX.pointer({x:50,y:25});return canvas.style.cursor}),'pointer');
  const lead=await p.evaluate(()=>{
    canvas.dispatchEvent(new WheelEvent('wheel',{clientX:300,clientY:300,deltaY:110}));
    return ResponseFX.offset;
  });
  assert.ok(lead<0);
  await p.waitForFunction(()=>ResponseFX.offset===0);
  // Drop viewer heartbeats to exercise the stalled-video watchdog.
  await p.evaluate(()=>{
    const write = ws.send.bind(ws);
    ws.send = data => { if (!String(data).includes('"action":"alive"')) write(data); };
  });
  await p.waitForFunction(()=>Stream.status==='JPEG fallback');
  const before=await p.evaluate(()=>got);
  await p.waitForFunction(n=>got>n+4,{},before);
  assert.deepEqual(errors,[]);
});
