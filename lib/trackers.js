// Who is behind a blocked address. Only the names people know; everything else is shown by its domain.
const KNOWN = [
  [/(^|\.)(doubleclick\.net|googlesyndication\.com|googleadservices\.com|adservice\.google\.\w+|2mdn\.net|googletagservices\.com)$/, 'Google Ads', 'Ads'],
  [/(^|\.)(google-analytics\.com|googletagmanager\.com|analytics\.google\.com|app-measurement\.com)$/, 'Google Analytics', 'Analytics'],
  [/(^|\.)(facebook\.(com|net)|fbcdn\.net|fbsbx\.com)$/, 'Meta (Facebook)', 'Social'],
  [/(^|\.)(amazon-adsystem\.com|assoc-amazon\.com)$/, 'Amazon Ads', 'Ads'],
  [/(^|\.)(clarity\.ms|bat\.bing\.(com|net)|adnxs\.com|adnxs-simple\.com)$/, 'Microsoft', 'Ads and analytics'],
  [/(^|\.)(tiktok\.com|tiktokcdn\.com|ttwstatic\.com)$/, 'TikTok', 'Social'],
  [/(^|\.)(ads-twitter\.com|analytics\.twitter\.com|platform\.twitter\.com|t\.co)$/, 'X (Twitter)', 'Social'],
  [/(^|\.)(licdn\.com|ads\.linkedin\.com|px\.ads\.linkedin\.com)$/, 'LinkedIn', 'Social'],
  [/(^|\.)(ct\.pinterest\.com|pinimg\.com)$/, 'Pinterest', 'Social'], [/(^|\.)(sc-static\.net|tr\.snapchat\.com)$/, 'Snapchat', 'Social'],
  [/(^|\.)(criteo\.(com|net))$/, 'Criteo', 'Ads'], [/(^|\.)taboola\.com$/, 'Taboola', 'Ads'], [/(^|\.)outbrain(img)?\.com$/, 'Outbrain', 'Ads'],
  [/(^|\.)(rubiconproject\.com|magnite\.com)$/, 'Magnite', 'Ads'], [/(^|\.)pubmatic\.com$/, 'PubMatic', 'Ads'], [/(^|\.)openx\.net$/, 'OpenX', 'Ads'],
  [/(^|\.)casalemedia\.com$/, 'Index Exchange', 'Ads'], [/(^|\.)adsrvr\.org$/, 'The Trade Desk', 'Ads'],
  [/(^|\.)hotjar\.(com|io)$/, 'Hotjar', 'Records visits'], [/(^|\.)fullstory\.com$/, 'FullStory', 'Records visits'], [/(^|\.)mouseflow\.com$/, 'Mouseflow', 'Records visits'],
  [/(^|\.)(scorecardresearch\.com|comscore\.com)$/, 'Comscore', 'Analytics'], [/(^|\.)(chartbeat\.(com|net))$/, 'Chartbeat', 'Analytics'],
  [/(^|\.)(quantserve\.com|quantcast\.com|quantcount\.com)$/, 'Quantcast', 'Analytics'], [/(^|\.)(demdex\.net|omtrdc\.net|2o7\.net|everesttech\.net)$/, 'Adobe', 'Analytics'],
  [/(^|\.)segment\.(com|io)$/, 'Segment', 'Analytics'], [/(^|\.)(mixpanel\.com|mxpnl\.com)$/, 'Mixpanel', 'Analytics'], [/(^|\.)amplitude\.com$/, 'Amplitude', 'Analytics'],
  [/(^|\.)(nr-data\.net|newrelic\.com)$/, 'New Relic', 'Analytics'], [/(^|\.)(mc\.yandex\.(ru|com))$/, 'Yandex', 'Analytics'],
  [/(^|\.)(onetrust\.com|cookielaw\.org)$/, 'OneTrust', 'Cookie banner'], [/(^|\.)(cookiebot\.com)$/, 'Cookiebot', 'Cookie banner'],
];
function who(host, domain, site) {
  if (domain && domain === site) return { name: domain, kind: 'This site itself' };
  for (const [re, name, kind] of KNOWN) if (re.test(host)) return { name, kind };
  return { name: domain || host, kind: 'Ads or tracking' };
}
module.exports = { who };
