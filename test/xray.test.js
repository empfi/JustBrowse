const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

test('X-ray masks partial overlaps at every depth and labels each source once', async t => {
  const browser = await (await import('puppeteer')).launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setViewport({width:1000,height:800});
  await page.setContent('<div id="xray"><div id="xrPlane"></div></div>' +
    ['xrList','xrBig','xrSum','xrOn','xrClose','xrayBtn'].map(id => '<div id="'+id+'"></div>').join(''));
  await page.addStyleTag({path:path.resolve('public/style.css')});
  await page.evaluate(() => {
    window.$ = s => document.querySelector(s);
    window.el = (tag,attrs,...kids) => {
      const n = document.createElement(tag);
      for (const k in attrs) n.setAttribute(k, attrs[k]);
      n.append(...kids);
      return n;
    };
    Object.assign(window,{stage:{clientWidth:1000,clientHeight:800}, phone:{matches:false}, calm:{matches:true},
      tab:()=>({url:'https://example.org'}), isBlank:()=>false, send:()=>{}, abOn:true,
      lastFrame:new ArrayBuffer(16)});
  });
  await page.addScriptTag({path:path.resolve('public/xray.js')});
  const result = await page.evaluate(() => {
    Xray.toggle();
    Xray.data({boxes:[[0,0,.4,.4,1],[.3,.1,.4,.2,2],[.35,.15,.3,.1,3]],
      marks:[0,.5].map(x=>({name:'cdn.test',box:[x,0,.1,.1]})),
      who:[{name:'cdn.test',blocked:2,through:0}],ready:true,adblock:true});
    const masks = Array.from(document.querySelectorAll('.xr-base,.slab:not(.bad)'), n =>
      Array.from(n.querySelectorAll(':scope > .hole'), child => [child.offsetWidth, getComputedStyle(child).opacity]));
    return [masks,document.querySelectorAll('.tag').length];
  });
  assert.deepEqual(result, [[[[400,'1'],[400,'1'],[300,'1']],[[100,'1'],[50,'1']],[[300,'1']],[]],1]);
});


