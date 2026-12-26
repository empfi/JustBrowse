module.exports = {
  'chrome-headless-shell': { skipDownload: true },
  ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
};
