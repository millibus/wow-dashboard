'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { startFixtureApi, startFakeOauth, runSnapshot, buildBaselineSnapshot } = require('./helpers/fixture-server');
const { canonicalStringify, contentEquals } = require('../lib/canonical');

const sha = p => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

test.describe('canonical snapshot writes', { concurrency: true }, () => {
  let baseline;

  test.before(async () => {
    baseline = await buildBaselineSnapshot('pr5-base-');
  });

  test.after(() => {
    if (baseline?.outDir) fs.rmSync(baseline.outDir, { recursive: true, force: true });
  });

  function copyBaseline(prefix) {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    fs.cpSync(baseline.outDir, outDir, { recursive: true });
    return outDir;
  }

  test('canonicalStringify is key-order independent; contentEquals ignores volatile timestamps', () => {
    assert.equal(canonicalStringify({ b: 1, a: { d: 2, c: [3] } }), canonicalStringify({ a: { c: [3], d: 2 }, b: 1 }));
    assert.ok(contentEquals(
      { name: 'X', updatedAt: '2026-01-01T00:00:00Z', lastUpdated: 'a', sourceUpdatedAt: 'b' },
      { name: 'X', updatedAt: '2026-02-02T00:00:00Z', lastUpdated: 'c', sourceUpdatedAt: 'd' },
    ));
    assert.ok(!contentEquals({ name: 'X', level: 90 }, { name: 'X', level: 91 }));
  });

  test('an unchanged second run produces byte-identical data files', async () => {
    const outDir = copyBaseline('pr5-stable-');
    const files = [
      'v2/guilds/deaths-edge.json',
      'v2/characters/deaths-edge/us-onyxia-207690001.json',
      'v2/collections/deaths-edge/index.json',
      'v2/raid-catalog.json',
    ];
    const oauth = await startFakeOauth();
    const api = await startFixtureApi();
    try {
      const before = Object.fromEntries(files.map(f => [f, sha(path.join(outDir, f))]));
      const beforeManifest = JSON.parse(fs.readFileSync(path.join(outDir, 'v2/manifest.json'), 'utf8'));

      const r = await runSnapshot(outDir, api, oauth);
      assert.equal(r.code, 0, r.stderr);

      const manifest = JSON.parse(fs.readFileSync(path.join(outDir, 'v2/manifest.json'), 'utf8'));
      assert.notEqual(manifest.startedAt, beforeManifest.startedAt, 'second run must have a newer timestamp');

      for (const f of files) {
        assert.equal(sha(path.join(outDir, f)), before[f], `${f} must be byte-identical when nothing changed`);
      }

      assert.equal(manifest.files['guilds/deaths-edge.json'].sha256, before['v2/guilds/deaths-edge.json']);
      const roster = JSON.parse(fs.readFileSync(path.join(outDir, 'v2/guilds/deaths-edge.json'), 'utf8'));
      assert.equal(manifest.guilds['deaths-edge'].sourceUpdatedAt, roster.updatedAt,
        'manifest sourceUpdatedAt must reflect the staged (reused) roster, not the current run');
    } finally {
      oauth.server.close();
      api.server.close();
      fs.rmSync(outDir, { recursive: true, force: true });
    }
  });

  test('a real data change still produces new bytes and a new hash', async () => {
    const outDir = copyBaseline('pr5-change-');
    const charFile = 'v2/characters/deaths-edge/us-onyxia-207690001.json';
    const oauth = await startFakeOauth();
    const api = await startFixtureApi({
      mutate: fixtures => { fixtures['/profile/wow/character/onyxia/decillin'].equipped_item_level = 215; },
    });
    try {
      const before = sha(path.join(outDir, charFile));
      assert.equal((await runSnapshot(outDir, api, oauth)).code, 0);

      assert.notEqual(sha(path.join(outDir, charFile)), before, 'changed data must produce a new file');
      const char = JSON.parse(fs.readFileSync(path.join(outDir, charFile), 'utf8'));
      assert.equal(char.detail.averageIlvl, 215);
    } finally {
      oauth.server.close();
      api.server.close();
      fs.rmSync(outDir, { recursive: true, force: true });
    }
  });
});
