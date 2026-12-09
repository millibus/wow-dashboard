'use strict';

const { test, expect } = require('@playwright/test');

const ROSTER_AS_OF = '2025-08-28T00:00:00.000Z';

async function routeStaleRoster(page, { ilvl } = {}) {
  await page.route('**/data/guild-deaths-edge.json*', async route => {
    const res = await route.fetch();
    const data = JSON.parse(await res.text());
    data.lastUpdated = ROSTER_AS_OF;
    if (ilvl) for (const m of data.members) if (m.name === 'Decillin') m.averageIlvl = ilvl;
    await route.fulfill({ response: res, body: JSON.stringify(data) });
  });
}

async function routeSnapshotTs(page, ts) {
  await page.route('**/data/generated-at.json*', route =>
    route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ts }) }));
}

test.beforeEach(async ({ page }) => {
  await routeSnapshotTs(page, ROSTER_AS_OF);
});

test('an old snapshot still opens on its active characters, not an empty grid', async ({ page }) => {
  await routeStaleRoster(page);
  await page.goto('/v1/');
  await expect(page.locator('#stale-banner')).toBeVisible();
  await expect(page.locator('.char-card').first()).toBeVisible();
  await expect(page.locator('#guild-stats')).not.toContainText('Infinity');
});

test('the summary never shows -Infinity when nothing is in scope', async ({ page }) => {
  await page.goto('/v1/');
  await expect(page.locator('#guild-stats')).toContainText('Top ilvl');
  await expect(page.locator('#guild-stats')).not.toContainText('Infinity');
});

test('Refresh reloads the snapshot in place and keeps the search', async ({ page }) => {
  await routeStaleRoster(page);
  await page.goto('/v1/');
  await expect(page.locator('.char-card').first()).toBeVisible();
  await page.locator('#search').fill('Decil');
  await expect(page.locator('.char-card')).toHaveCount(1);

  await page.unroute('**/data/guild-deaths-edge.json*');
  await routeStaleRoster(page, { ilvl: 777 });
  await page.getByRole('button', { name: /Refresh/ }).click();
  await expect(page.locator('.char-card')).toHaveCount(1);
  await expect(page.locator('.char-card')).toContainText('777');
  await expect(page.getByRole('button', { name: /Refresh/ })).toBeEnabled();
});

test('a newer snapshot is picked up automatically, with no reload', async ({ page }) => {
  await page.clock.install();
  await routeStaleRoster(page);
  await page.goto('/v1/');
  await expect(page.locator('.char-card').first()).toBeVisible();
  await page.evaluate(() => { window.__beforeRefresh = true; });

  await page.unroute('**/data/generated-at.json*');
  await routeSnapshotTs(page, '2025-08-28T01:00:00.000Z');
  await page.unroute('**/data/guild-deaths-edge.json*');
  await routeStaleRoster(page, { ilvl: 777 });

  await page.clock.runFor(5 * 60e3 + 1000);
  await expect(page.locator('.char-card', { hasText: '777' })).toBeVisible();
  expect(await page.evaluate(() => window.__beforeRefresh)).toBe(true);
});

test.describe('collections pickers', () => {
  test('list only owned characters the snapshot has data for, and every entry loads', async ({ page }) => {
    await page.route('**/data/collections-deaths-edge.json*', async route => {
      const res = await route.fetch();
      const data = JSON.parse(await res.text());
      delete data['Revän|onyxia'].pets;
      await route.fulfill({ response: res, body: JSON.stringify(data) });
    });
    await page.goto('/v1/?tab=pets');
    const options = page.locator('#pets-char-select option');
    await expect(options).toHaveCount(2);
    await expect(options.nth(1)).toContainText('Decillin');
    await page.selectOption('#pets-char-select', { index: 1 });
    await expect(page.locator('#pets-grid')).not.toContainText('Failed');
    await expect(page.locator('#pets-summary')).not.toBeEmpty();
  });

  test('mounts lists every character with data, not only the active ones', async ({ page }) => {
    await page.goto('/v1/?tab=mounts');
    await expect(page.locator('#mounts-char-select option')).toHaveCount(3);
  });

  test('same-name characters load distinct collections using their own realms', async ({ page }) => {
    await page.route('**/data/guild-deaths-edge.json*', async route => {
      const response = await route.fetch();
      const data = await response.json();
      const original = data.members.find(m => m.name === 'Decillin');
      data.members.push({ ...original, realm: 'Area 52', realmSlug: 'area-52' });
      await route.fulfill({ response, json: data });
    });
    await page.route('**/data/collections-deaths-edge.json*', route => route.fulfill({ json: {
      'Decillin|onyxia': { mounts: { total: 1, mounts: [{ name: 'Onyxia Mount', isUsable: true }] } },
      'Decillin|area-52': { mounts: { total: 1, mounts: [{ name: 'Area 52 Mount', isUsable: true }] } },
    } }));
    await page.goto('/v1/?tab=mounts');
    const picker = page.locator('#mounts-char-select');
    await expect(picker.locator('option')).toHaveCount(3);
    await expect(picker.locator('option').nth(1)).toContainText('Decillin (Onyxia)');
    await expect(picker.locator('option').nth(2)).toContainText('Decillin (Area 52)');
    await picker.selectOption('onyxia|Decillin');
    await expect(page.locator('#mounts-grid')).toContainText('Onyxia Mount');
    await picker.selectOption('area-52|Decillin');
    await expect(page.locator('#mounts-grid')).toContainText('Area 52 Mount');
  });

  test('name-only collections from an older snapshot still load', async ({ page }) => {
    await page.route('**/data/guild-deaths-edge.json*', async route => {
      const response = await route.fetch();
      const data = await response.json();
      for (const member of data.members) delete member.realmSlug;
      await route.fulfill({ response, json: data });
    });
    await page.route('**/data/collections-deaths-edge.json*', route => route.fulfill({ json: {
      Decillin: { mounts: { total: 1, mounts: [{ name: 'Legacy Mount', isUsable: true }] } },
    } }));
    await page.goto('/v1/?tab=mounts');
    const picker = page.locator('#mounts-char-select');
    await expect(picker.locator('option')).toHaveCount(2);
    await picker.selectOption({ index: 1 });
    await expect(page.locator('#mounts-grid')).toContainText('Legacy Mount');
  });

  test('switching guild rebuilds the picker for the new guild', async ({ page }) => {
    await page.goto('/v1/?tab=pets');
    await expect(page.locator('#pets-char-select option')).toHaveCount(3);
    await page.selectOption('#pets-char-select', { index: 1 });
    await expect(page.locator('#pets-summary')).not.toBeEmpty();

    await page.locator('.guild-toggle-btn[data-slug="riot-act"]').click();
    const options = page.locator('#pets-char-select option');
    await expect(options).toHaveCount(2);
    await expect(options.nth(1)).toContainText('Grrumpy');
    await expect(page.locator('#pets-grid')).toContainText('Select a character');
  });
});

test('raids say so when the snapshot has no raid records, instead of showing zeros', async ({ page }) => {
  await page.route('**/data/raid-deaths-edge.json*', async route => {
    const res = await route.fetch();
    const data = JSON.parse(await res.text());
    data.members = [];
    await route.fulfill({ response: res, body: JSON.stringify(data) });
  });
  await page.goto('/v1/?tab=raids');
  await expect(page.locator('#raid-content')).toContainText('Raid progress is not in this snapshot');
});

test('members fetched with no kills show as a real zero, not as unknown', async ({ page }) => {
  await page.route('**/data/raid-deaths-edge.json*', async route => {
    const res = await route.fetch();
    const data = JSON.parse(await res.text());
    for (const m of data.members) m.tiers = [];
    await route.fulfill({ response: res, body: JSON.stringify(data) });
  });
  await page.goto('/v1/?tab=raids');
  await expect(page.locator('#raid-content')).not.toContainText('not in this snapshot');
  await expect(page.locator('#raid-content')).toContainText('0 of 2');
});

test('a guild switch during a slow collections load still builds the new guild\'s picker', async ({ page }) => {
  let release;
  const gate = new Promise(r => { release = r; });
  await page.route('**/data/collections-deaths-edge.json*', async route => {
    await gate;
    await route.continue();
  });
  await page.route('**/data/collections-riot-act.json*', async route => {
    await new Promise(r => setTimeout(r, 300));
    await route.continue();
  });
  await page.goto('/v1/?tab=pets');
  await page.locator('.guild-toggle-btn[data-slug="riot-act"]').click();
  release();
  const options = page.locator('#pets-char-select option');
  await expect(options.nth(1)).toContainText('Grrumpy');
  await expect(options).toHaveCount(2);
});
