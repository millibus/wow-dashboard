const { test, expect } = require('@playwright/test');

test('failed raids import offers a retry that restores the view', async ({ page }) => {
  const pattern = '**/views/raids.js*';
  await page.route(pattern, route => route.abort());
  await page.goto('/?guild=deaths-edge&scope=all&tab=raids');
  await expect(page.getByText('This view could not be loaded.')).toBeVisible();
  await page.unroute(pattern);
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.locator('.matrix').first()).toBeVisible();
});
