'use strict';

const { test, expect } = require('@playwright/test');
const { stubRenders, blockFonts } = require('./helpers');

const ALL = '/?guild=deaths-edge&scope=all';

test.beforeEach(async ({ page }) => {
  await blockFonts(page);
  await stubRenders(page);
});

test.describe('roster filters', () => {
  test('race pills narrow the grid and round-trip through the URL', async ({ page }) => {
    await page.goto(ALL);
    await expect(page.locator('.char-card')).toHaveCount(4);
    const drawer = page.getByRole('button', { name: 'Class, race, level' });
    await expect(drawer).toHaveAttribute('aria-expanded', 'false');
    await drawer.click();
    await expect(drawer).toHaveAttribute('aria-expanded', 'true');
    await page.getByRole('button', { name: 'Undead', exact: true }).click();
    await expect(page.locator('.char-card')).toHaveCount(1);
    await expect(page.locator('.char-name')).toHaveText('Decillin');
    await expect(page).toHaveURL(/races=Undead/);
    await page.reload();
    await expect(page.locator('.char-card')).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Undead', exact: true })).toHaveAttribute('aria-pressed', 'true');
  });

  test('level pills come from config and filter by minimum level', async ({ page }) => {
    await page.goto(ALL);
    await page.getByRole('button', { name: 'Class, race, level' }).click();
    await page.getByRole('button', { name: '90 (cap)' }).click();
    await expect(page.locator('.char-card')).toHaveCount(1);
    await expect(page.locator('.char-name')).toHaveText('Decillin');
    await expect(page).toHaveURL(/minlvl=90/);
    await page.getByRole('button', { name: 'Any', exact: true }).click();
    await expect(page.locator('.char-card')).toHaveCount(4);
  });
});

test.describe('compare mode', () => {
  test('two picked cards open a side-by-side comparison', async ({ page }) => {
    await page.goto(ALL);
    await page.getByRole('button', { name: 'Compare', exact: true }).click();
    await expect(page.locator('#compare-bar')).toContainText('pick two');
    await page.locator('.char-card', { hasText: 'Decillin' }).click();
    await expect(page.locator('#compare-bar')).toContainText('Decillin selected');
    await expect(page.locator('.char-card', { hasText: 'Decillin' })).toHaveAttribute('aria-pressed', 'true');
    await page.locator('.char-card', { hasText: 'Revän' }).click();

    const dialog = page.locator('#compare-dialog');
    await expect(dialog).toHaveAttribute('open', '');
    await expect(dialog.locator('.compare-name')).toHaveText(['Decillin', 'Revän']);
    await page.waitForSelector('#compare-dialog .compare-table tbody tr');
    await expect(page).toHaveURL(/compare=us-onyxia-207690001(,|%2C)us-onyxia-207690003/);

    const levelRow = dialog.locator('tbody tr', { hasText: /^Level/ });
    await expect(levelRow.locator('td').nth(0)).toHaveClass(/is-best/);
    const ilvlRow = dialog.locator('tbody tr', { hasText: 'Item level' });
    await expect(ilvlRow.locator('td').nth(0)).toHaveText('209');
    await expect(ilvlRow.locator('td').nth(1)).toHaveText('95');
    await expect(ilvlRow.locator('td.is-best')).toHaveCount(0);

    await page.keyboard.press('Escape');
    await expect(dialog).not.toHaveAttribute('open', '');
    await expect(page.locator('#compare-toggle')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#compare-bar')).toContainText('pick two');
  });

  test('a comparison is deep-linkable', async ({ page }) => {
    await page.goto(`${ALL}&compare=us-onyxia-207690001,us-onyxia-207690003`);
    await expect(page.locator('#compare-dialog')).toHaveAttribute('open', '');
    await expect(page.locator('#compare-dialog .compare-name')).toHaveCount(2);
  });

  test('a duplicated key in the URL never opens a self-comparison', async ({ page }) => {
    await page.goto(`${ALL}&compare=us-onyxia-207690001,us-onyxia-207690001`);
    await expect(page.locator('.char-card').first()).toBeVisible();
    await expect(page.locator('#compare-dialog')).not.toHaveAttribute('open', '');
    await expect(page.locator('#compare-bar')).toContainText('Decillin selected');
  });

  test('exit compare clears the selection and restores normal card clicks', async ({ page }) => {
    await page.goto(`${ALL}&compare=us-onyxia-207690001`);
    await page.getByRole('button', { name: 'Exit compare' }).click();
    await expect(page.locator('#compare-bar')).toBeHidden();
    await expect(page).not.toHaveURL(/compare=/);
    await page.locator('.char-card', { hasText: 'Decillin' }).click();
    await expect(page.locator('#detail-dialog')).toHaveAttribute('open', '');
  });
});

test.describe('character sheet', () => {
  test('shows the full-body render, with the character named in its alt text', async ({ page }) => {
    await page.goto(ALL);
    await page.locator('.char-card', { hasText: 'Decillin' }).click();
    await page.waitForSelector('#detail-dialog[open] .gear-table');
    const render = page.locator('#detail-dialog .sheet-art img');
    await expect(render).toHaveCount(1);
    await expect(render).toHaveAttribute('alt', /Decillin/);
    await expect(render).toHaveAttribute('src', /207690001-main-raw\.png$/);
    await expect(render).toHaveAttribute('width', '1600');
    await expect(render).toHaveAttribute('height', '1200');
  });

  test('a render that fails to load falls back to the initial, never a broken image', async ({ page }) => {
    await page.unroute(/^https:\/\/render\.worldofwarcraft\.com\//);
    await stubRenders(page, { fail: /main-raw/ });
    await page.goto(ALL);
    await page.locator('.char-card', { hasText: 'Decillin' }).click();
    await page.waitForSelector('#detail-dialog[open] .gear-table');
    await expect(page.locator('#detail-dialog .arch-frame.is-empty .arch-initial')).toHaveText('D');
    await expect(page.locator('#detail-dialog .sheet-art img')).toHaveCount(0);
  });

  test('states gear facts plainly, without a verdict', async ({ page }) => {
    await page.goto(ALL);
    await page.locator('.char-card', { hasText: 'Decillin' }).click();
    await page.waitForSelector('#detail-dialog[open] .gear-table');
    const dialog = page.locator('#detail-dialog');
    await expect(dialog.locator('.section-aside').first()).toContainText(/empty socket|no empty sockets/);
    await expect(dialog).not.toContainText(/ready|at risk|watch/i);
  });
});

test.describe('refresh', () => {
  test('is disabled until the initial manifest has loaded', async ({ page }) => {
    let release;
    const gate = new Promise(r => { release = r; });
    let first = true;
    await page.route('**/data/v2/manifest.json*', async route => {
      if (first) { first = false; await gate; }
      await route.continue();
    });
    await page.goto(ALL, { waitUntil: 'commit' });
    const button = page.getByRole('button', { name: 'Refresh' });
    await expect(button).toBeDisabled();
    release();
    await expect(button).toBeEnabled();
    await expect(page.locator('.roster-grid')).toBeVisible();
  });

  test('reports up to date when the snapshot id is unchanged', async ({ page }) => {
    await page.goto(ALL);
    await page.getByRole('button', { name: 'Refresh' }).click();
    await expect(page.locator('#update-notice')).toContainText('Up to date');
  });

  test('applies a newer snapshot in place, keeping filters and without a page reload', async ({ page }) => {
    await page.goto(`${ALL}&races=Undead`);
    await expect(page.locator('.char-card')).toHaveCount(1);
    await page.evaluate(() => { window.__beforeRefresh = true; });
    await routeNewerSnapshot(page, 'Decillin', 'Decillinia');

    await page.getByRole('button', { name: 'Refresh' }).click();
    await expect(page.locator('#update-notice')).toContainText('Updated to the latest snapshot');
    await expect(page.locator('.char-card .char-name')).toHaveText(['Decillinia']);
    expect(await page.evaluate(() => window.__beforeRefresh)).toBe(true);
    await expect(page).toHaveURL(/races=Undead/);
  });

  test('a newer snapshot whose roster fails to load is retried, not half-applied', async ({ page }) => {
    await page.goto(ALL);
    await expect(page.locator('.char-card').first()).toBeVisible();
    await routeNewerSnapshot(page, 'Decillin', 'Decillinia');
    let failures = 1;
    await page.route('**/data/v2/guilds/deaths-edge.json*', async route => {
      if (failures > 0) { failures -= 1; return route.fulfill({ status: 503, body: 'nope' }); }
      return route.fallback();
    });

    await page.getByRole('button', { name: 'Refresh' }).click();
    await expect(page.locator('#update-notice')).toContainText('Could not reach');
    await expect(page.locator('.char-card .char-name', { hasText: 'Decillin' })).toBeVisible();

    await page.getByRole('button', { name: 'Refresh' }).click();
    await expect(page.locator('#update-notice')).toContainText('Updated to the latest snapshot');
    await expect(page.locator('.char-card .char-name', { hasText: 'Decillinia' })).toBeVisible();
  });

  test('a raids request from the previous snapshot never answers for the new one', async ({ page }) => {
    let release;
    const gate = new Promise(r => { release = r; });
    let first = true;
    await page.route('**/data/v2/raids/deaths-edge.json*', async route => {
      if (!first) return route.fallback();
      first = false;
      const res = await route.fetch();
      const data = JSON.parse(await res.text());
      data.members = [];
      await gate;
      await route.fulfill({ response: res, body: JSON.stringify(data) });
    });
    await page.goto(`${ALL}&tab=raids`);
    await routeNewerSnapshot(page, 'Decillin', 'Decillin');

    await page.getByRole('button', { name: 'Refresh' }).click();
    await expect(page.locator('#update-notice')).toContainText('Updated to the latest snapshot');
    release();
    await expect(page.locator('.matrix-name', { hasText: 'Decillin' })).toBeVisible();
    await page.waitForTimeout(300);
    await expect(page.locator('.matrix-name', { hasText: 'Decillin' })).toBeVisible();
  });

  test('checks for a newer snapshot automatically while the tab is open', async ({ page }) => {
    await page.clock.install();
    await page.goto(ALL);
    await expect(page.locator('.char-card').first()).toBeVisible();
    await routeNewerSnapshot(page, 'Decillin', 'Decillinia');

    await page.clock.runFor(5 * 60e3 + 1000);
    await expect(page.locator('.char-card .char-name', { hasText: 'Decillinia' })).toBeVisible();
  });
});

async function routeNewerSnapshot(page, from, to) {
  await page.route('**/data/v2/manifest.json*', async route => {
    const res = await route.fetch();
    const manifest = JSON.parse(await res.text());
    manifest.snapshotId = `${manifest.snapshotId}-newer`;
    await route.fulfill({ response: res, body: JSON.stringify(manifest) });
  });
  await page.route('**/data/v2/guilds/deaths-edge.json*', async route => {
    const res = await route.fetch();
    await route.fulfill({ response: res, body: (await res.text()).replaceAll(`"${from}"`, `"${to}"`) });
  });
}

test.describe('empty roster', () => {
  test('filters that match nothing offer a Clear filters action', async ({ page }) => {
    await page.goto(`${ALL}&q=zzzz`);
    await expect(page.locator('.empty-state')).toContainText('No characters match these filters');
    await page.getByRole('button', { name: 'Clear filters' }).click();
    await expect(page.locator('.char-card')).toHaveCount(4);
    await expect(page.locator('#search')).toHaveValue('');
    await expect(page).not.toHaveURL(/q=/);
  });

  test('an empty seen-lately scope offers to show every character', async ({ page }) => {
    await page.goto('/?guild=deaths-edge&scope=active');
    await expect(page.locator('.empty-state')).toContainText('Nobody has been on lately');
    await page.getByRole('button', { name: /Show all 4 characters/ }).click();
    await expect(page.locator('.char-card')).toHaveCount(4);
  });
});

test('the character dialog links to the Blizzard armory', async ({ page }) => {
  await page.goto(ALL);
  await page.locator('.char-card', { hasText: 'Decillin' }).click();
  const link = page.getByRole('link', { name: /View on Armory/ });
  await expect(link).toHaveAttribute('href', 'https://worldofwarcraft.blizzard.com/en-us/character/us/onyxia/decillin');
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', /noopener/);
});

test('switching back to a guild whose first load is still in flight never shows the other guild', async ({ page }) => {
  let release;
  const gate = new Promise(r => { release = r; });
  let held = 0;
  await page.route('**/data/v2/guilds/deaths-edge.json*', async route => {
    if (held === 0) { held += 1; await gate; }
    await route.continue();
  });
  await page.goto(ALL, { waitUntil: 'commit' });
  await expect(page.locator('#guild-switcher button').first()).toBeVisible();
  await page.getByRole('button', { name: 'Riot Act' }).click();
  await expect(page.locator('#guild-title')).toContainText('Riot');
  await expect(page.locator('.char-card').first()).toBeVisible();
  await page.getByRole('button', { name: 'Deaths Edge' }).click();
  await expect(page.locator('#guild-title')).toHaveText(/Death'?s Edge/);
  await expect(page.locator('.char-card')).toHaveCount(0);
  await expect(page.locator('.empty-state')).toContainText('Loading roster');
  release();
  await expect(page.locator('.char-card')).toHaveCount(4);
  await expect(page.locator('.char-name').first()).toHaveText('Decillin');
});

test('header realm and region come from the snapshot, not constants', async ({ page }) => {
  await page.goto(ALL);
  await expect(page.locator('#guild-subtitle')).toHaveText('Horde · Onyxia-US · 4 members');
  await expect(page.locator('#guild-title')).toHaveText("Death's Edge");
});
