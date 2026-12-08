'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { DEFAULT_FIXTURES } = require('./helpers/fixture-server');
const script = path.join(__dirname, '..', 'verify-fixtures.js');

function fixturesWithNoCharacterDetails() {
  const fixtures = JSON.parse(fs.readFileSync(DEFAULT_FIXTURES, 'utf8'));
  const roster = fixtures['/data/wow/guild/onyxia/deaths-edge/roster'];
  for (const { character } of roster.members) {
    delete fixtures['/profile/wow/character/' + character.realm.slug + '/' + character.name.toLowerCase()];
  }
  return JSON.stringify(fixtures);
}

for (const { label, fixtures, message } of [
  { label: 'the pipeline fails', fixtures: '{}', message: /pipeline exited 1/ },
  { label: 'the fixtures cannot be parsed', fixtures: '[', message: /verify-fixtures:/ },
  { label: 'the output is invalid', fixtures: fixturesWithNoCharacterDetails(), message: /validation problem/ },
]) {
  test('fixture verification removes its temp directory when ' + label, t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-cleanup-test-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const input = path.join(dir, 'fixtures.json');
    fs.writeFileSync(input, fixtures);
    const result = spawnSync(process.execPath, [script, input], {
      env: { ...process.env, TMPDIR: dir, TMP: dir, TEMP: dir, BLIZZARD_RETRY_BASE_MS: '10' },
      encoding: 'utf8',
      timeout: 10000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
    assert.deepEqual(fs.readdirSync(dir), ['fixtures.json']);
  });
}
