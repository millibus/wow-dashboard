'use strict';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAC0lEQVR4nGNgQAcAABIAAXfx+gAAAAAASUVORK5CYII=',
  'base64');

async function stubRenders(page, { fail = null } = {}) {
  await page.route(/^https:\/\/render\.worldofwarcraft\.com\//, route => {
    if (fail && fail.test(route.request().url())) return route.abort();
    return route.fulfill({ status: 200, contentType: 'image/png', body: PNG });
  });
}

async function blockFonts(page) {
  if (process.env.TEST_WEB_FONTS) return;
  await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, route => route.abort());
}

async function stubExternal(page) {
  await blockFonts(page);
  await stubRenders(page);
}

function overflowsSideways(page) {
  return page.evaluate(() =>
    document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
}

function settleLayout(page) {
  return page.evaluate(() =>
    new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

module.exports = { stubRenders, blockFonts, stubExternal, overflowsSideways, settleLayout };
