'use strict';
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const DEFAULT_FIXTURES = process.env.FIXTURES_PATH
  || path.join(__dirname, '..', '..', 'fixtures', 'blizzard-fixtures.json');
const BUILD_SCRIPT = path.join(__dirname, '..', '..', 'build-snapshot.js');

let defaultFixturesRaw = null;

function readFixtures(fixturesPath) {
  if (fixturesPath === DEFAULT_FIXTURES) {
    if (defaultFixturesRaw === null) defaultFixturesRaw = fs.readFileSync(fixturesPath, 'utf8');
    return JSON.parse(defaultFixturesRaw);
  }
  return JSON.parse(fs.readFileSync(fixturesPath, 'utf8'));
}

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

async function startFixtureApi(opts = {}) {
  const { fixturesPath = DEFAULT_FIXTURES, mutate, overrides = {} } = opts;
  let fixtures = readFixtures(fixturesPath);
  if (mutate) fixtures = mutate(fixtures) || fixtures;
  const hits = {};
  const server = http.createServer((req, res) => {
    let pathname;
    try { pathname = new URL(req.url, 'http://x').pathname; }
    catch (_) { pathname = String(req.url).split('?')[0]; }
    try { pathname = decodeURIComponent(pathname); } catch (_) { }
    hits[pathname] = (hits[pathname] || 0) + 1;
    const override = overrides[pathname];
    if (override) {
      res.writeHead(override.status || 500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(override.body || { forced: true }));
      return;
    }
    const body = fixtures[pathname];
    if (body === undefined) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ code: 404, detail: 'Not Found' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  });
  await listen(server);
  return { server, base: `http://127.0.0.1:${server.address().port}`, hits };
}

async function startFakeOauth() {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ access_token: 'fixture-token', expires_in: 3600 }));
  });
  await listen(server);
  return { server, url: `http://127.0.0.1:${server.address().port}/token` };
}

function runSnapshot(outDir, api, oauth, extraEnv = {}) {
  return new Promise((resolve) => {
    execFile(process.execPath, [BUILD_SCRIPT], {
      env: {
        ...process.env,
        BLIZZARD_CLIENT_ID: 'fixture-id',
        BLIZZARD_CLIENT_SECRET: 'fixture-secret',
        BLIZZARD_OAUTH_URL: oauth.url,
        BLIZZARD_API_BASE: api.base,
        BLIZZARD_RETRY_BASE_MS: '2',
        SNAPSHOT_OUT_DIR: outDir,
        GITHUB_OUTPUT: '',
        ...extraEnv,
      },
      timeout: 60000,
    }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }));
  });
}

async function buildBaselineSnapshot(prefix = 'wow-baseline-') {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const oauth = await startFakeOauth();
  const api = await startFixtureApi();
  try {
    const result = await runSnapshot(outDir, api, oauth);
    if (result.code !== 0) {
      fs.rmSync(outDir, { recursive: true, force: true });
      throw new Error(`baseline snapshot failed (${result.code}): ${result.stderr}`);
    }
    return { outDir, hits: api.hits, result };
  } finally {
    oauth.server.close();
    api.server.close();
  }
}

module.exports = { startFixtureApi, startFakeOauth, runSnapshot, buildBaselineSnapshot, DEFAULT_FIXTURES };
