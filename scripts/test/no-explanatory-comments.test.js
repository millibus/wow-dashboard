'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  FIX,
  shouldScan,
  scanSource,
  scanTree,
} = require('../check-no-explanatory-comments');

const ROOT = path.join(__dirname, '..', '..');

test('first-party source has no explanatory comments', () => {
  const result = scanTree(ROOT);
  assert.ok(result.fileCount > 0);
  assert.deepEqual(
    result.findings,
    [],
    result.findings.map((f) => `${f.file}:${f.line}`).join('\n'),
  );
});

test('explanatory comments fail and the message says what to write instead', () => {
  const samples = [
    ['a.js', 'const ttl = 300; // 5 min default\n'],
    ['a.js', '/* Cached character fetch (5 min) */\nfunction getCharacter() {}\n'],
    ['a.css', '/* Paper */\n:root { --paper: #fff; }\n'],
    ['a.html', '<!-- Horde: ember dusk over a spiked ridge. -->\n<div></div>\n'],
    ['a.sh', '#!/usr/bin/env bash\n# Open or update ONE issue.\nset -e\n'],
    ['a.html', '<script>\nconst x = 1; // set before first paint\n</script>\n'],
  ];
  for (const [name, source] of samples) {
    const findings = scanSource(name, source);
    assert.ok(findings.length >= 1, name);
    assert.equal(findings[0].message, FIX);
  }
  assert.match(FIX, /Delete this comment/);
  assert.match(FIX, /instead/);
  assert.match(FIX, /name it/);
});

test('license headers, shebangs, directives, and non-comments are allowed', () => {
  const samples = [
    ['a.js', '#!/usr/bin/env node\n/* SPDX-License-Identifier: MIT */\nconst x = 1;\n'],
    ['a.js', '// Copyright 2026 Deaths Edge\nconst x = 1;\n'],
    ['a.js', 'const x = 1; // eslint-disable-line no-unused-vars\n'],
    ['a.js', '// @ts-expect-error fixture has no types\nconst x = notDeclared;\n'],
    ['a.js', '/* istanbul ignore next */\nfunction f() {}\n'],
    ['a.sh', '#!/usr/bin/env bash\n# Copyright 2026 Deaths Edge\n# SPDX-License-Identifier: MIT\necho ok\n'],
    ['a.sh', '#!/usr/bin/env bash\n# shellcheck disable=SC2086\necho $x\n'],
    ['a.sh', 'base=${name#pattern}\n'],
    ['a.sh', 'base=${name##pattern}\n'],
    ['a.sh', 'len=${#name}\n'],
    ['a.sh', 'hex=$((16#ff))\n'],
    ['a.sh', 'shifted=$((n<<shift))\necho ok\n'],
    ['a.sh', 'cat <<< EOF\necho kept\n'],
    ['a.sh', '# noqa\n'],
    ['a.sh', '# type: ignore\n'],
    ['a.html', '<!-- build-start -->\n<div></div>\n<!-- build-end -->\n'],
    ['a.html', '<!-- fingerprint:HTTP_429 -->\n'],
    ['a.js', "const url = 'https://oauth.battle.net/token';\n"],
    ['a.js', 'const url = `https://example.com/token`;\n'],
    ['a.js', 'const s = `${Math.round(ms / 60e3)} min ago`;\n'],
    ['a.js', 'await page.route(/^https:\\/\\/render\\.example\\.com\\//, route => route.abort());\n'],
    ['a.css', '#view:focus { outline: none; }\n'],
    ['a.sh', "existing=$(gh issue list --jq '.[0].number // empty' || true)\n"],
    ['a.sh', 'echo "Closed incident issue #${existing}."\n'],
    ['a.sh', 'cat <<EOF\n# this line is heredoc body, not a shell comment\nEOF\necho ok\n'],
  ];
  for (const [name, source] of samples) {
    const findings = scanSource(name, source);
    assert.deepEqual(findings, [], `${name} flagged ${findings.map((f) => f.line).join(',')}`);
  }
});

test('a license line after code is still flagged', () => {
  const js = scanSource('a.js', 'const x = 1;\n// Copyright 2026\n');
  assert.equal(js.length, 1);
  assert.equal(js[0].line, 2);
  const sh = scanSource('a.sh', 'echo ok\n# Copyright 2026\n');
  assert.equal(sh.length, 1);
  assert.equal(sh[0].line, 2);
  const sameLine = scanSource('a.sh', 'echo ok # Copyright 2026\n');
  assert.equal(sameLine.length, 1);
  assert.equal(sameLine[0].line, 1);
});

test('shell # and << that are syntax do not hide a later comment', () => {
  const shift = scanSource('a.sh', 'shifted=$((n<<shift))\n# real comment\n');
  assert.equal(shift.length, 1);
  assert.equal(shift[0].line, 2);
  const hereString = scanSource('a.sh', 'cat <<< EOF\n# real comment\n');
  assert.equal(hereString.length, 1);
  assert.equal(hereString[0].line, 2);
  const afterHeredoc = scanSource('a.sh', 'cat <<EOF\n# body\nEOF\n# after\n');
  assert.equal(afterHeredoc.length, 1);
  assert.equal(afterHeredoc[0].line, 4);
  const beside = scanSource('a.sh', 'base=${name#pattern} # explains the strip\n');
  assert.equal(beside.length, 1);
  assert.equal(beside[0].column, 22);
});

test('retired paths are not scanned', () => {
  assert.equal(shouldScan('docs/v1/app.js'), false);
  assert.equal(shouldScan('docs/v1/index.html'), false);
  assert.equal(shouldScan('docs/v1/style.css'), false);
  assert.equal(shouldScan('api/server.js'), false);
  assert.equal(shouldScan('docs/data/guild-deaths-edge.json'), false);
  assert.equal(shouldScan('docs/data/generated-at.json'), false);
  assert.equal(shouldScan('docs/data/raid-deaths-edge.json'), false);
  assert.equal(shouldScan('docs/data/collections-deaths-edge.json'), false);
  assert.equal(shouldScan('docs/js/api.js'), true);
  assert.equal(shouldScan('docs/js/dom.js'), true);
  assert.equal(shouldScan('scripts/lib/safe-error.js'), true);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'comment-guard-'));
  fs.mkdirSync(path.join(dir, 'docs/v1'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'api'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'docs/data'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'docs/js'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'docs/v1/app.js'), 'const x = 1; // legacy v1 comment\n');
  fs.writeFileSync(path.join(dir, 'api/server.js'), 'const x = 1; // legacy api comment\n');
  fs.writeFileSync(path.join(dir, 'docs/data/guild-deaths-edge.json'), '{ "note": "legacy" }\n');
  fs.writeFileSync(path.join(dir, 'docs/js/clean.js'), 'export const x = 1;\n');
  assert.deepEqual(scanTree(dir).findings, []);

  fs.writeFileSync(path.join(dir, 'docs/js/clean.js'), 'export const x = 1; // grew back\n');
  const found = scanTree(dir);
  assert.equal(found.findings.length, 1);
  assert.equal(found.findings[0].file, 'docs/js/clean.js');
  assert.equal(found.findings[0].message, FIX);
});
