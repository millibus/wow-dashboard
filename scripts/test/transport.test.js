'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { execFile } = require('node:child_process');
const path = require('node:path');

const LIB = path.join(__dirname, '..', 'lib', 'blizzard.js');
const BASE_ENV = { ...process.env };

function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

async function withBlizzard(env, fn) {
  const merged = {
    BLIZZARD_CLIENT_ID: 'test-id',
    BLIZZARD_CLIENT_SECRET: 'test-secret',
    BLIZZARD_RETRY_BASE_MS: '5',
    BLIZZARD_TIMEOUT_MS: '2000',
    BLIZZARD_DEADLINE_MS: '10000',
    BLIZZARD_MAX_CONCURRENT: '8',
    BLIZZARD_OAUTH_URL: undefined,
    BLIZZARD_API_BASE: undefined,
    ...env,
  };
  const saved = {};
  for (const key of Object.keys(merged)) {
    saved[key] = process.env[key];
    if (merged[key] === undefined) delete process.env[key];
    else process.env[key] = merged[key];
  }
  delete require.cache[require.resolve(LIB)];
  const blizzard = require(LIB);
  try {
    return await fn(blizzard);
  } finally {
    delete require.cache[require.resolve(LIB)];
    for (const key of Object.keys(merged)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

function runClient(code, env) {
  const script = `
    const blizzard = require(${JSON.stringify(LIB)});
    (async () => { ${code} })().then(
      (out) => { console.log('RESULT:' + JSON.stringify(out ?? null)); },
      (err) => { console.log('ERR:' + JSON.stringify({ code: err.safeCode || err.code, status: err.response && err.response.status, message: String(err.message).slice(0, 80) })); process.exitCode = 1; },
    );
  `;
  return new Promise((resolve) => {
    execFile(process.execPath, ['-e', script], {
      env: {
        ...BASE_ENV,
        BLIZZARD_CLIENT_ID: 'test-id',
        BLIZZARD_CLIENT_SECRET: 'test-secret',
        BLIZZARD_RETRY_BASE_MS: '5',
        BLIZZARD_TIMEOUT_MS: '2000',
        BLIZZARD_DEADLINE_MS: '10000',
        ...env,
      },
      timeout: 30000,
    }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }));
  });
}

function okJson(res, body) {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

const TOKEN_OK = { access_token: 'tok-1', expires_in: 3600 };

test.describe('blizzard transport', { concurrency: 3 }, () => {
  test.describe('core', { concurrency: 1 }, () => {
    test('token-endpoint 401 is fatal AUTH_BAD_CREDENTIALS with no retries', async () => {
      let tokenRequests = 0;
      const oauth = await listen((req, res) => {
        tokenRequests += 1;
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'unauthorized' }));
      });
      try {
        await assert.rejects(
          () => withBlizzard(
            { BLIZZARD_OAUTH_URL: `http://127.0.0.1:${oauth.address().port}/token` },
            b => b.getToken(),
          ),
          err => err.safeCode === 'AUTH_BAD_CREDENTIALS',
        );
        assert.equal(tokenRequests, 1, 'a 401 on the token endpoint must never be retried');
      } finally { oauth.close(); }
    });

    test('bad credentials surfacing through bnet() stay fatal — no retries, no API hits', async () => {
      let tokenRequests = 0;
      const oauth = await listen((req, res) => {
        tokenRequests += 1;
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'unauthorized' }));
      });
      let apiHits = 0;
      const api = await listen((req, res) => { apiHits += 1; okJson(res, {}); });
      try {
        await assert.rejects(
          () => withBlizzard({
            BLIZZARD_OAUTH_URL: `http://127.0.0.1:${oauth.address().port}/token`,
            BLIZZARD_API_BASE: `http://127.0.0.1:${api.address().port}`,
          }, b => b.bnet('/x')),
          err => err.safeCode === 'AUTH_BAD_CREDENTIALS',
        );
        assert.equal(tokenRequests, 1, 'the fatal token failure must not be retried by the resource call');
        assert.equal(apiHits, 0, 'no API request may be attempted without a token');
      } finally { oauth.close(); api.close(); }
    });

    test('resource 401 re-auths once and retries once', async () => {
      let tokens = 0;
      const oauth = await listen((req, res) => { tokens += 1; okJson(res, { access_token: `tok-${tokens}`, expires_in: 3600 }); });
      let apiHits = 0;
      const api = await listen((req, res) => {
        apiHits += 1;
        if (req.headers.authorization === 'Bearer tok-2') return okJson(res, { fine: true });
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end('{}');
      });
      try {
        const res = await withBlizzard({
          BLIZZARD_OAUTH_URL: `http://127.0.0.1:${oauth.address().port}/token`,
          BLIZZARD_API_BASE: `http://127.0.0.1:${api.address().port}`,
        }, b => b.bnet('/x'));
        assert.deepEqual(res, { fine: true });
        assert.equal(tokens, 2, 'exactly one re-auth');
        assert.equal(apiHits, 2, 'exactly one retry after re-auth');
      } finally { oauth.close(); api.close(); }
    });

    test('timeout aborts the request and eventually fails with a network code', async () => {
      const oauth = await listen((req, res) => okJson(res, TOKEN_OK));
      const api = await listen(() => { });
      try {
        await assert.rejects(
          () => withBlizzard({
            BLIZZARD_OAUTH_URL: `http://127.0.0.1:${oauth.address().port}/token`,
            BLIZZARD_API_BASE: `http://127.0.0.1:${api.address().port}`,
            BLIZZARD_TIMEOUT_MS: '60',
            BLIZZARD_DEADLINE_MS: '350',
          }, b => b.bnet('/slow')),
          err => /ETIMEDOUT|ABORT_ERR|UND_ERR/.test(err.safeCode || err.code || ''),
        );
      } finally { oauth.close(); api.close(); }
    });

    test('retries exhaust after 3 attempts on persistent 500s, and 404 never retries', async () => {
      const oauth = await listen((req, res) => okJson(res, TOKEN_OK));
      let hits500 = 0;
      let hits404 = 0;
      const api = await listen((req, res) => {
        if (req.url.startsWith('/gone')) {
          hits404 += 1;
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end('{}');
          return;
        }
        hits500 += 1;
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end('{}');
      });
      try {
        const env = {
          BLIZZARD_OAUTH_URL: `http://127.0.0.1:${oauth.address().port}/token`,
          BLIZZARD_API_BASE: `http://127.0.0.1:${api.address().port}`,
        };
        await withBlizzard(env, async b => {
          await assert.rejects(() => b.bnet('/broken'), err => err.response?.status === 500);
          await assert.rejects(() => b.bnet('/gone'), err => err.response?.status === 404);
        });
        assert.equal(hits500, 4, '1 attempt + 3 retries');
        assert.equal(hits404, 1, '404 must not be retried');
      } finally { oauth.close(); api.close(); }
    });

    test('a Retry-After beyond the overall deadline fails fast instead of sleeping past it', async () => {
      const oauth = await listen((req, res) => okJson(res, TOKEN_OK));
      let hits = 0;
      const api = await listen((req, res) => {
        hits += 1;
        res.writeHead(429, { 'Retry-After': '30' });
        res.end('{}');
      });
      try {
        const started = Date.now();
        await assert.rejects(
          () => withBlizzard({
            BLIZZARD_OAUTH_URL: `http://127.0.0.1:${oauth.address().port}/token`,
            BLIZZARD_API_BASE: `http://127.0.0.1:${api.address().port}`,
            BLIZZARD_DEADLINE_MS: '500',
          }, b => b.bnet('/swamped')),
          err => err.response?.status === 429,
        );
        const elapsed = Date.now() - started;
        assert.equal(hits, 1, 'no retry may start when the wait cannot fit the deadline');
        assert.ok(elapsed < 5000, `failed fast (took ${elapsed}ms) instead of sleeping 30s`);
      } finally { oauth.close(); api.close(); }
    });

    test('global limiter bounds concurrency and token refresh is locked to one request', async () => {
      let tokenRequests = 0;
      const oauth = await listen((req, res) => {
        tokenRequests += 1;
        setTimeout(() => okJson(res, TOKEN_OK), 30);
      });
      let inFlight = 0;
      let peak = 0;
      const api = await listen((req, res) => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        setTimeout(() => { inFlight -= 1; okJson(res, { ok: true }); }, 15);
      });
      try {
        const m = await withBlizzard({
          BLIZZARD_OAUTH_URL: `http://127.0.0.1:${oauth.address().port}/token`,
          BLIZZARD_API_BASE: `http://127.0.0.1:${api.address().port}`,
          BLIZZARD_MAX_CONCURRENT: '4',
        }, async b => {
          await Promise.all(Array.from({ length: 20 }, (_, i) => b.bnet('/c/' + i)));
          return b.getMetrics();
        });
        assert.equal(tokenRequests, 1, '20 parallel calls must share one token request');
        assert.ok(peak <= 4, `server saw ${peak} concurrent requests; limit is 4`);
        assert.ok(m.maxConcurrent <= 4, `client metrics report maxConcurrent=${m.maxConcurrent}`);
        assert.equal(m.requests, 21, '20 API calls + 1 token request');
      } finally { oauth.close(); api.close(); }
    });

    for (const { endpoint, timeout, deadline } of [
      { endpoint: 'resource', timeout: '80', deadline: '300' },
      { endpoint: 'OAuth', timeout: '3000', deadline: '100' },
    ]) {
      test(endpoint + ' timeout covers a JSON response stalled after headers', async t => {
        let partialResponses = 0;
        function stallAfterHeaders(_req, res) {
          partialResponses += 1;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.write('{');
          const timer = setTimeout(() => res.end('}'), 500);
          res.once('close', () => clearTimeout(timer));
        }
        const oauth = await listen(endpoint === 'OAuth' ? stallAfterHeaders : (_req, res) => okJson(res, TOKEN_OK));
        t.after(() => oauth.close());
        const api = await listen(stallAfterHeaders);
        t.after(() => api.close());
        await assert.rejects(
          () => withBlizzard({
            BLIZZARD_OAUTH_URL: 'http://127.0.0.1:' + oauth.address().port + '/token',
            BLIZZARD_API_BASE: 'http://127.0.0.1:' + api.address().port,
            BLIZZARD_TIMEOUT_MS: timeout,
            BLIZZARD_DEADLINE_MS: deadline,
          }, b => (endpoint === 'OAuth' ? b.getToken() : b.bnet('/slow-body'))),
          err => err.code === 'ETIMEDOUT',
        );
        assert.ok(partialResponses > 0, 'at least one response began');
      });
    }
  });

  test('429 honors Retry-After in seconds, then succeeds', async () => {
    const oauth = await listen((req, res) => okJson(res, TOKEN_OK));
    let hits = 0;
    let gapMs = 0;
    let last = 0;
    const api = await listen((req, res) => {
      hits += 1;
      const now = Date.now();
      if (hits === 2) gapMs = now - last;
      last = now;
      if (hits === 1) {
        res.writeHead(429, { 'Retry-After': '1' });
        res.end('{}');
        return;
      }
      okJson(res, { ok: true });
    });
    try {
      const { stdout } = await runClient("return await blizzard.bnet('/limited');", {
        BLIZZARD_OAUTH_URL: `http://127.0.0.1:${oauth.address().port}/token`,
        BLIZZARD_API_BASE: `http://127.0.0.1:${api.address().port}`,
      });
      assert.ok(stdout.includes('RESULT:{"ok":true}'), `got: ${stdout}`);
      assert.equal(hits, 2);
      assert.ok(gapMs >= 950, `waited only ${gapMs}ms; Retry-After: 1 must dominate the 5ms backoff`);
    } finally { oauth.close(); api.close(); }
  });

  test('429 honors an HTTP-date Retry-After', async () => {
    const oauth = await listen((req, res) => okJson(res, TOKEN_OK));
    let hits = 0;
    let gapMs = 0;
    let last = 0;
    let expectedGapMs = 0;
    const api = await listen((req, res) => {
      hits += 1;
      const now = Date.now();
      if (hits === 2) gapMs = now - last;
      last = now;
      if (hits === 1) {
        const target = Math.ceil((now + 250) / 1000) * 1000;
        expectedGapMs = target - now;
        res.writeHead(429, { 'Retry-After': new Date(target).toUTCString() });
        res.end('{}');
        return;
      }
      okJson(res, { ok: true });
    });
    try {
      const { stdout } = await runClient("return await blizzard.bnet('/limited');", {
        BLIZZARD_OAUTH_URL: `http://127.0.0.1:${oauth.address().port}/token`,
        BLIZZARD_API_BASE: `http://127.0.0.1:${api.address().port}`,
      });
      assert.ok(stdout.includes('RESULT:{"ok":true}'), `got: ${stdout}`);
      assert.equal(hits, 2);
      assert.ok(
        gapMs >= Math.max(180, expectedGapMs - 80),
        `waited only ${gapMs}ms after an HTTP-date Retry-After targeting +${expectedGapMs}ms`,
      );
    } finally { oauth.close(); api.close(); }
  });
});
