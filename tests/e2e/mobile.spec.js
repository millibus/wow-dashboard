'use strict';

const { test, expect } = require('@playwright/test');
const AxeBuilder = require('@axe-core/playwright').default;
const { stubExternal, overflowsSideways } = require('./helpers');

const BASE = '/?guild=deaths-edge&scope=all';

test.beforeEach(async ({ page }) => { await stubExternal(page); });

async function expectAccessible(page, label) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  const summary = results.violations
    .map(v => `${v.id}: ${v.help}\n    ${v.nodes.map(n => n.target.join(' ')).join('\n    ')}`).join('\n');
  expect(results.violations, `${label}\n${summary}`).toEqual([]);
}

test('the bottom nav replaces the tab strip, switches views, and never scrolls sideways on wide tables', async ({ page }) => {
  await page.goto(BASE);
  await expect(page.locator('#tabs')).toBeHidden();
  const nav = page.locator('#bottom-nav button');
  await expect(nav.first()).toBeVisible();
  await expect(nav).toHaveCount(4);

  await nav.filter({ hasText: 'Raids' }).click();
  await expect(page.locator('.tier-head')).toBeVisible();
  await expect(page.locator('.matrix')).toBeVisible();
  await expect(nav.filter({ hasText: 'Raids' })).toHaveAttribute('aria-current', 'true');
  expect(await overflowsSideways(page)).toBe(false);
});

test('phone header, touch targets, refresh, and sort fit without sideways overflow', async ({ page }) => {
  await page.goto(BASE);
  const viewport = page.viewportSize();
  const nav = page.locator('#bottom-nav button');
  await expect(nav).toHaveCount(4);
  for (const btn of await nav.all()) {
    const box = await btn.boundingBox();
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
  for (const name of ['Retail', 'Forever', 'Deaths Edge', 'Riot Act']) {
    const button = page.getByRole('button', { name, exact: true });
    await expect(button).toBeVisible();
    const box = await button.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
    expect(box.height).toBeGreaterThanOrEqual(36);
  }
  const refresh = page.getByRole('button', { name: 'Refresh' });
  await expect(refresh).toBeVisible();
  await expect(refresh).toBeEnabled();
  const refreshBox = await refresh.boundingBox();
  expect(refreshBox.width).toBeGreaterThanOrEqual(44);
  expect(refreshBox.height).toBeGreaterThanOrEqual(44);
  await expect(page.getByRole('combobox', { name: 'Sort' })).toBeVisible();
  expect(await overflowsSideways(page)).toBe(false);
});

test('the character sheet fills the phone screen and scrolls inside itself', async ({ page }) => {
  await page.goto(BASE);
  await page.locator('.char-card', { hasText: 'Decillin' }).click();
  await page.waitForSelector('#detail-dialog[open] .gear-table');
  const box = await page.locator('#detail-dialog').boundingBox();
  const viewport = page.viewportSize();
  expect(Math.round(box.width)).toBe(viewport.width);
  expect(await overflowsSideways(page)).toBe(false);
  const close = await page.getByRole('button', { name: 'Close dialog' }).boundingBox();
  expect(close.height).toBeGreaterThanOrEqual(44);
});

test('roster, leaderboard, and Forever views have no WCAG A/AA violations on a phone', async ({ page }) => {
  await page.goto(BASE);
  await page.locator('.roster-grid').first().waitFor();
  await expectAccessible(page, 'mobile roster');

  await page.locator('#bottom-nav button', { hasText: 'Leaderboard' }).click();
  await page.locator('.lb-table').first().waitFor();
  await expectAccessible(page, 'mobile leaderboard');

  await page.getByRole('button', { name: 'Forever', exact: true }).click();
  await page.locator('.forever h2').first().waitFor();
  await expectAccessible(page, 'mobile Forever');
});
