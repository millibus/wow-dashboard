'use strict';
// The dashboard is the site root, and the old /v2/ and /preview/ addresses
// forward to the root so existing links and bookmarks keep working.

const { test, expect } = require('@playwright/test');

const { stubRenders, blockFonts } = require('./helpers');

test.beforeEach(async ({ page }) => {
  await blockFonts(page);
  await stubRenders(page);
});

test('the site root is the dashboard', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('tablist', { name: 'Dashboard views' })).toBeVisible();
  await expect(page.locator('#freshness')).toContainText('Updated');
  await expect(page.getByRole('button', { name: 'Refresh' })).toBeEnabled();
});

test('old /v2/ links forward to the root and keep their deep link', async ({ page }) => {
  await page.goto('/v2/?guild=riot-act&tab=leaderboard#x');
  await expect(page).toHaveURL(/\/\?guild=riot-act&tab=leaderboard#x$/);
  await expect(page.getByRole('tab', { name: 'Leaderboard' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#guild-title')).toContainText('Riot Act');
});

test('the retired design previews forward to the site root', async ({ page }) => {
  await page.goto('/preview/');
  await expect(page.getByRole('tablist', { name: 'Dashboard views' })).toBeVisible();
  expect(new URL(page.url()).pathname).toBe('/');
});
