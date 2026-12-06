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
  await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, route => route.abort());
}

function overflowsSideways(page) {
  return page.evaluate(() =>
    document.documentElement.scrollWidth > document.documentElement.clientWidth + 1);
}

module.exports = { stubRenders, blockFonts, overflowsSideways };
