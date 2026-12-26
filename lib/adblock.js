// Ad blocker: filter lists (EasyList, EasyPrivacy, uBlock Origin, AdGuard, Peter Lowe's) via Ghostery's engine.
// Lists are downloaded once and cached on disk for a few days.
const fs = require('fs');
const path = require('path');
const { PuppeteerBlocker, fromPuppeteerDetails } = require('@ghostery/adblocker-puppeteer');

const CACHE_DIR = path.join(__dirname, '..', '.adblock-cache');
const CACHE_FILE = path.join(CACHE_DIR, 'engine-v4.bin');
let blockerPromise = null;
let onBlocked = () => {};
let engine = null;
const asked = new WeakSet(); // the engine reports every match, also when we only asked
// With the blocker off nothing is stopped, but X-ray still wants to know what would have been.
function wouldBlock(request) {
  if (!engine || !/^https?:/.test(request.url())) return null;
  const r = fromPuppeteerDetails(request);
  if (r.isMainFrame()) return null;
  asked.add(r);
  const { match, redirect } = engine.match(r);
  return match || redirect ? r : null;
}

// Ads, trackers, annoyances (cookie banners, overlays) and pop-ups. One list failing to download is fine.
const AD_LISTS = [
  'https://easylist.to/easylist/easylist.txt',
  'https://easylist.to/easylist/easyprivacy.txt',
  'https://easylist.to/easylistgermany/easylistgermany.txt', // regional: German casino and shop ads
  'https://easylist.to/easylist/fanboy-social.txt',
  'https://secure.fanboy.co.nz/fanboy-cookiemonster.txt',
  'https://secure.fanboy.co.nz/fanboy-annoyance.txt',
  'https://pgl.yoyo.org/adservers/serverlist.php?hostformat=adblockplus&showintro=0&mimetype=plaintext',
  ...['filters', 'filters-2024', 'filters-2025', 'badware', 'privacy', 'quick-fixes', 'unbreak', 'resource-abuse',
    'annoyances-cookies', 'annoyances-overlays', 'annoyances-others'].map((n) => `https://ublockorigin.github.io/uAssets/filters/${n}.txt`),
  'https://filters.adtidy.org/extension/ublock/filters/2_without_easylist.txt', // AdGuard base
  'https://filters.adtidy.org/extension/ublock/filters/3.txt', // AdGuard tracking protection
  'https://filters.adtidy.org/extension/ublock/filters/14.txt', // AdGuard annoyances
];

// Always-on rules for the ad networks that adult sites use. $important beats the allow-rules some lists
// carry for these networks (that's how banners were still getting through on a few sites).
const CUSTOM_RULES = [
  'trafficjunky.net', 'trafficjunky.com', 'exoclick.com', 'exosrv.com', 'exdynsrv.com', 'realsrv.com', 'juicyads.com',
  'jads.co', 'ero-advertising.com', 'tsyndicate.com', 'clickadu.com', 'popads.net', 'popcash.net', 'propellerads.com',
  'adsterra.com', 'highperformanceformat.com', 'effectivegatecpm.com', 'a-ads.com', 'plugrush.com', 'adxpansion.com',
  'onclickads.net', 'adsco.re', 'ad-maven.com', 'admaven.com', 'adspyglass.com', 'trafmag.com', 'ads.exoclick.com',
].map((d) => `||${d}^$important`).join('\n') + '\n' + [
  // first-party ad delivery: the site fetches its ad creatives from its own domain
  '||pornhub.com/_xa/ads_batch', '||pornhub.com/_xa/ads', '||pornhub.com/front/ads',
  '||static.trafficjunky.com^$important', '||media.trafficjunky.net^$important',
].join('\n');

async function loadEngine() {
  try {
    if (Date.now() - fs.statSync(CACHE_FILE).mtimeMs < 3 * 86400000) {
      return PuppeteerBlocker.deserialize(new Uint8Array(await fs.promises.readFile(CACHE_FILE)));
    }
  } catch {}
  const texts = await Promise.all(AD_LISTS.map((u) =>
    fetch(u, { signal: AbortSignal.timeout(45000) }).then((r) => (r.ok ? r.text() : ''), () => '')));
  const ok = texts.filter(Boolean);
  if (!ok.length) throw new Error('none of the filter lists could be downloaded');
  console.log(`Ad blocker: ${ok.length}/${AD_LISTS.length} filter lists loaded`);
  const b = PuppeteerBlocker.parse(ok.join('\n') + '\n' + CUSTOM_RULES);
  if (ok.length >= AD_LISTS.length * 0.6) fs.promises.writeFile(CACHE_FILE, b.serialize()).catch(() => {});
  return b;
}

function getBlocker() {
  if (!blockerPromise) {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    blockerPromise = loadEngine().then((b) => {
      const count = (req) => {
        if (asked.has(req)) return;
        try {
          onBlocked(req._originalRequestDetails.frame().page(), req);
        } catch {}
      };
      engine = b;
      b.on('request-blocked', count);
      b.on('request-redirected', count); // neutered stand-ins (uBO style) count as blocked too
      console.log('Ad blocker ready');
      return b;
    });
    blockerPromise.catch((e) => {
      console.log('Ad blocker lists failed to load:', e.message);
      blockerPromise = null;
    });
  }
  return blockerPromise;
}

module.exports = { getBlocker, wouldBlock, listsReady: () => !!engine, onBlocked: (fn) => { onBlocked = fn; } };
