'use strict';

const { test, expect } = require('@playwright/test');
const AxeBuilder = require('@axe-core/playwright').default;
const { stubExternal } = require('./helpers');

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
const BASE = '/?guild=deaths-edge&scope=all';

test.beforeEach(async ({ page }) => { await stubExternal(page); });

async function expectAccessible(page, label) {
  const results = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  const summary = results.violations
    .map(v => `${v.id} (${v.impact}): ${v.help}\n    ${v.nodes.map(n => n.target.join(' ')).join('\n    ')}`)
    .join('\n');
  expect(summary, label).toBe('');
}

test('roster with stage, filter drawer, and character sheet have no WCAG A/AA violations', async ({ page }) => {
  await page.goto(BASE);
  await page.waitForSelector('.roster-grid');
  await page.waitForSelector('.fig.is-loaded');
  await page.waitForSelector('#stage-captions .cap');
  await expectAccessible(page, 'roster with stage');

  await page.getByRole('button', { name: 'Class, race, level' }).click();
  await page.waitForSelector('#filter-panel:not([hidden])');
  await page.getByRole('button', { name: 'Death Knight', exact: true }).click();
  await expectAccessible(page, 'roster with filter drawer');

  await page.locator('.char-card', { hasText: 'Decillin' }).click();
  await page.waitForSelector('#detail-dialog[open] .gear-table');
  await expectAccessible(page, 'character sheet');
});

test('leaderboard and raids views have no WCAG A/AA violations', async ({ page }) => {
  await page.goto(`${BASE}&tab=leaderboard`);
  await page.waitForSelector('.lb-table');
  await expectAccessible(page, 'leaderboard');

  await page.getByRole('tab', { name: 'Raids' }).click();
  await page.waitForSelector('.matrix');
  await expectAccessible(page, 'raids');
});

test('collections and Forever views have no WCAG A/AA violations', async ({ page }) => {
  await page.goto(`${BASE}&tab=collections`);
  await page.waitForSelector('.collection-grid');
  await expectAccessible(page, 'collections');

  await page.getByRole('button', { name: 'Forever', exact: true }).click();
  await page.waitForSelector('.forever');
  await expectAccessible(page, 'Forever (coming soon)');
});

test('the compare dialog has no detectable WCAG A/AA violations', async ({ page }) => {
  await page.goto(`${BASE}&compare=us-onyxia-207690001,us-onyxia-207690003`);
  await page.waitForSelector('#compare-dialog[open] .compare-table tbody tr');
  await expectAccessible(page, 'compare dialog');
});

test('the raid view with no kills has no detectable WCAG A/AA violations', async ({ page }) => {
  await page.route('**/data/v2/raids/deaths-edge.json*', async route => {
    const res = await route.fetch();
    const data = JSON.parse(await res.text());
    for (const m of data.members) m.tiers = [];
    await route.fulfill({ response: res, body: JSON.stringify(data) });
  });
  await page.goto(`${BASE}&tab=raids`);
  await page.waitForSelector('.unopened .boss-list');
  await expectAccessible(page, 'raid view with no kills');
});

test('the stale banner state has no detectable WCAG A/AA violations', async ({ page }) => {
  await page.route('**/data/v2/manifest.json*', async route => {
    const res = await route.fetch();
    const manifest = JSON.parse(await res.text());
    manifest.publishedAt = new Date(Date.now() - 9 * 86400e3).toISOString();
    await route.fulfill({ response: res, body: JSON.stringify(manifest) });
  });
  await page.goto(BASE);
  await page.waitForSelector('#stale-banner:not([hidden])');
  await expectAccessible(page, 'stale banner');
});

test('keyboard users can reach the roster past the skip link', async ({ page }) => {
  await page.goto(BASE);
  await page.waitForSelector('.roster-grid');
  await page.keyboard.press('Tab');
  await expect(page.locator('.skip-link')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/#main/);
});
