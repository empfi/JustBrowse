const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const http = require('node:http');
const {once} = require('node:events');
const {spawn} = require('node:child_process');

test('touch unlock survives session changes, different audio rates and interruptions', async t => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'sound-'));
  const site = http.createServer((req,res)=>{
    res.setHeader('content-type','text/html');
    res.end(`<title>Audio test</title><script>
      const ac = new AudioContext({sampleRate:44100});
      const osc = ac.createOscillator(), volume = ac.createGain();
      volume.gain.value = 0.05;
      osc.connect(volume).connect(ac.destination);
      osc.start();
    </script>`);
  }).listen(0,'127.0.0.1');
  await once(site,'listening');
  const port = http.createServer().listen(0,'127.0.0.1');
  await once(port,'listening');
  const PORT = port.address().port;
  port.close();
  const server = spawn(process.execPath,['server.js'],{env:{...process.env,PORT,DATA_DIR:dir,ALLOW_LOCAL_NETWORK:'1',WARM_BROWSER:'0'}});
  t.after(()=>{server.kill();site.close();});
  await once(server.stdout,'data');
  const webkit = process.env.TEST_WEBKIT;
  const b = webkit ? await require(webkit).webkit.launch() : await (await import('puppeteer')).launch();
  t.after(()=>b.close());
  const viewport = {width:390,height:844};
  const p = await b.newPage({viewport,hasTouch:true,isMobile:true});
  if (!webkit) await p.setViewport({...viewport,hasTouch:true,isMobile:true});
  p.setDefaultTimeout(12000);
  const errors = [];
  p.on('pageerror',e=>{errors.push(e.message);console.error(e.message)});
  // Windows Playwright WebKit omits Web Audio. Model the gesture gate there,
  // and use the real browser audio graph everywhere it is available.
  if (webkit) await p.addInitScript(() => {
    if (window.AudioContext || window.webkitAudioContext) return;
    let gesture = false;
    addEventListener('touchend', () => { gesture = true; setTimeout(()=>gesture=false,0); }, true);
    window.testGate = true;
    Object.defineProperty(navigator, 'audioSession', {value:{type:'auto'}});
    window.AudioContext = class {
      state = 'suspended';
      sampleRate = 44100;
      destination = {};
      async resume() {
        if (gesture) { this.state = 'running'; this.onstatechange?.(); }
      }
      async suspend() { this.state = 'interrupted'; this.onstatechange?.(); }
      async close() { this.state = 'closed'; }
      createGain() { return {connect(){},disconnect(){}}; }
      createBuffer(channels,n,rate) {
        const data = Array.from({length:channels},()=>new Float32Array(n));
        return {duration:n/rate,getChannelData:i=>data[i]};
      }
      createBufferSource() {
        return {connect(){},start(){
          if (this.buffer.getChannelData(0).some(v=>Math.abs(v)>0.01)) window.testSignal = true;
        }};
      }
      get currentTime() { return performance.now()/1000; }
    };
  });
  await p.goto('http://localhost:'+PORT);
  await p.evaluate(()=>{localStorage.pb_adblock='0'});
  await p.type('#password','test-pass-123');
  await p.keyboard.press('Enter');
  await p.waitForSelector('#hq',{visible:true});
  await p.tap('#hq');
  await p.evaluate(()=>{window.unlocked = actx;});
  await p.type('#hq','http://127.0.0.1:'+site.address().port+'/');
  await p.keyboard.press('Enter');
  await p.waitForFunction(()=>typeof gain!=='undefined' && gain && sources.size>0);
  assert.equal(await p.evaluate(()=>actx===window.unlocked),true);
  await p.evaluate(()=>{
    if (window.testGate) return;
    window.analyser=actx.createAnalyser();
    gain.connect(window.analyser);
  });
  await p.waitForFunction(()=>{
    if (window.testGate) return window.testSignal;
    const samples = new Float32Array(window.analyser.fftSize);
    window.analyser.getFloatTimeDomainData(samples);
    return samples.some(v=>Math.abs(v)>0.01);
  });
  if (await p.evaluate(()=>window.testGate)) {
    assert.equal(await p.evaluate(()=>navigator.audioSession.type),'playback');
  }
  await p.evaluate(()=>setMuted(true));
  assert.equal(await p.evaluate(()=>!gain && !sources.size),true);
  await p.evaluate(()=>setMuted(false));
  await p.waitForFunction(()=>sources.size>0);
  await p.evaluate(async()=>{
    await actx.suspend();
    document.dispatchEvent(new Event('visibilitychange'));
  });
  if (await p.evaluate(()=>window.testGate)) {
    await p.waitForSelector('#soundPrompt',{state:'visible'});
    await p.tap('#soundPrompt');
    await p.waitForSelector('#soundPrompt',{state:'hidden'});
  }
  await p.waitForFunction(()=>actx.state==='running');
  assert.deepEqual(errors,[]);
});
