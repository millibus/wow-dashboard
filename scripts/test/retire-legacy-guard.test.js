'use strict';
// Guard against reintroducing retired legacy code (api/, docs/v1/, legacy
// docs/data/*.json files) or duplicating the guild list outside
// config/dashboard-config.json. Runs automatically in `npm test` (CI + hourly
// refresh).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.join(__dirname, '..', '..');
const CONFIG_REL = 'config/dashboard-config.json';

function walkFiles(dir, skipDirs) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  (function walk(cur) {
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, entry.name);
      const rel = path.relative(REPO_ROOT, full).split(path.sep).join('/');
      if (entry.isDirectory()) {
        if (skipDirs.has(rel) || entry.name === 'node_modules' || entry.name === '.git') continue;
        walk(full);
      } else if (entry.isFile()) {
        out.push({ full, rel });
      }
    }
  })(dir);
  return out;
}

test('retired legacy paths (api/, docs/v1/, legacy docs/data/*.json) stay deleted', () => {
  assert.equal(
    fs.existsSync(path.join(REPO_ROOT, 'api')),
    false,
    'Retired directory api/ was reintroduced. Fix: delete api/ — the dashboard is static-only on GitHub Pages with hourly GitHub Actions snapshots.',
  );

  assert.equal(
    fs.existsSync(path.join(REPO_ROOT, 'docs', 'v1')),
    false,
    'Retired directory docs/v1/ was reintroduced. Fix: delete docs/v1/ — the current dashboard lives at docs/.',
  );

  assert.equal(
    fs.existsSync(path.join(REPO_ROOT, 'scripts', 'validate-snapshot.js')),
    false,
    'Retired legacy validator scripts/validate-snapshot.js was reintroduced. Fix: delete it and use scripts/validate-snapshot-v2.js.',
  );

  const dataDir = path.join(REPO_ROOT, 'docs', 'data');
  if (fs.existsSync(dataDir)) {
    const legacyJson = fs.readdirSync(dataDir, { withFileTypes: true })
      .filter(e => e.isFile() && e.name.endsWith('.json'))
      .map(e => `docs/data/${e.name}`);
    assert.deepEqual(
      legacyJson,
      [],
      `Legacy snapshot file(s) found in docs/data/: ${legacyJson.join(', ')}. Fix: delete them — all snapshot data belongs under docs/data/v2/.`,
    );
  }

  const ci = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
  assert.doesNotMatch(
    ci,
    /--prefix(?:=|\s+)["']?(?:\.\/)?api(?:[/"'\s]|$)/m,
    'CI must not install or test the retired Express API.',
  );

  const dependabot = fs.readFileSync(path.join(REPO_ROOT, '.github', 'dependabot.yml'), 'utf8');
  assert.doesNotMatch(
    dependabot,
    /directory:\s*["']?\/api["']?/,
    '.github/dependabot.yml still references /api. Fix: remove the /api ecosystem entry from .github/dependabot.yml.',
  );
});

test('guild list exists in exactly one place (config/dashboard-config.json)', () => {
  const cfg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, CONFIG_REL), 'utf8'));
  const slugs = (cfg.guilds || []).map(g => g.slug).filter(Boolean);
  assert.ok(slugs.length >= 2, `Expected at least 2 guilds in ${CONFIG_REL}`);

  const scanRoots = ['scripts', 'docs', 'config', '.github'];
  const skipDirs = new Set([
    'scripts/test',
    'scripts/fixtures',
    'docs/data',
  ]);

  const offenders = [];
  for (const root of scanRoots) {
    for (const { full, rel } of walkFiles(path.join(REPO_ROOT, root), skipDirs)) {
      if (rel === CONFIG_REL) continue;
      const content = fs.readFileSync(full, 'utf8');
      if (slugs.every(slug => content.includes(slug))) {
        offenders.push(rel);
      }
    }
  }

  assert.deepEqual(
    offenders,
    [],
    `Found duplicate guild-list source(s) outside ${CONFIG_REL}: ${offenders.join(', ')}. ` +
    `Fix: remove the hardcoded guild list and read guilds from ${CONFIG_REL} (via scripts/lib/config.js or manifest.config.guilds).`,
  );
});
