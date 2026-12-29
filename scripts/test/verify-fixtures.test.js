'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const { DEFAULT_FIXTURES } = require('./helpers/fixture-server');
const script = path.join(__dirname, '..', 'verify-fixtures.js');

function fixturesWithForbiddenToken() {
  const fixtures = JSON.parse(fs.readFileSync(DEFAULT_FIXTURES, 'utf8'));
  const roster = fixtures['/data/wow/guild/onyxia/deaths-edge/roster'];
  roster.guild.name = 'Bearer leaked-token';
  return JSON.stringify(fixtures);
}

function runVerify(input, dir) {
  return new Promise((resolve) => {
    execFile(process.execPath, [script, input], {
      env: { ...process.env, TMPDIR: dir, TMP: dir, TEMP: dir, BLIZZARD_RETRY_BASE_MS: '2' },
      encoding: 'utf8',
      timeout: 10000,
    }, (error, stdout, stderr) => resolve({
      error: error && typeof error.code !== 'number' ? error : null,
      status: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
      stdout,
      stderr,
    }));
  });
}

test.describe('verify-fixtures cleanup', { concurrency: 2 }, () => {
  for (const { label, fixtures, message } of [
    { label: 'the pipeline fails', fixtures: '{}', message: /pipeline exited 1/ },
    { label: 'the fixtures cannot be parsed', fixtures: '[', message: /verify-fixtures:/ },
    { label: 'the output fails v2 validation', fixtures: fixturesWithForbiddenToken(), message: /SNAPSHOT_VALIDATION_FAILED|validation problem/ },
  ]) {
    test('fixture verification removes its temp directory when ' + label, async t => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-cleanup-test-'));
      t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
      const input = path.join(dir, 'fixtures.json');
      fs.writeFileSync(input, fixtures);
      const result = await runVerify(input, dir);
      assert.ifError(result.error);
      assert.equal(result.status, 1);
      assert.match(result.stderr, message);
      assert.deepEqual(fs.readdirSync(dir), ['fixtures.json']);
    });
  }
});
