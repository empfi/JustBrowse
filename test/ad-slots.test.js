const test = require('node:test');
const assert = require('node:assert/strict');
const {setBlocking} = require('../lib/injected');

test('site banners, dynamic ads and blocker toggle', async t => {
  const browser = await (await import('puppeteer')).launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.setRequestInterception(true);
  page.on('request', r => r.respond({contentType:'text/html', body:`<!doctype html>
    <div class="video-wrapper"><video id="player"></video><div class="clear hd">banner</div></div>
    <div class="videoblock"><img width="300" height="250"></div>
    <iframe title="Campaign"></iframe><div class="sideAds">ad</div><img width="780" height="77">`}));
  await page.evaluateOnNewDocument(setBlocking,true);
  const state = () => page.evaluate(() => Array.from(document.querySelectorAll('video,.hd,img,iframe,.sideAds,canvas'), e => !!e.getClientRects().length));
  await page.goto('https://www.pornhub.com/view_video.php');
  await page.evaluate(() => document.body.insertAdjacentHTML('beforeend','<canvas width="300" height="250"></canvas>'));
  await page.waitForSelector('canvas[data-pb-banner]',{timeout:3000});
  assert.deepEqual(await state(), [true,false,true,false,false,false,false]);
  await page.evaluate(setBlocking,false);
  assert.ok((await state()).every(Boolean));
  await page.goto('https://example.org/');
  assert.ok((await state()).every(Boolean));
});
