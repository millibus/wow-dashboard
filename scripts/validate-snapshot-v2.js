#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const EXPECTED_GUILDS = require('./lib/config').loadConfig().guilds.map(g => g.slug);
const FORBIDDEN = [/authorization/i, /bearer /i, /client_secret/i, /access_token/i];
const STATUSES = new Set(['fresh', 'degraded', 'carried_forward', 'unavailable']);
const COMPONENT_STATES = new Set(['fresh', 'carried_forward', 'unavailable', 'not_tracked']);

function walkJsonFiles(root) {
  const out = [];
  (function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.json')) out.push(path.relative(root, full).split(path.sep).join('/'));
    }
  })(root);
  return out;
}

function unsafeRel(rel) {
  return path.isAbsolute(rel) || rel.split('/').includes('..');
}

function validateV2Dir(dir) {
  const errors = [];
  const err = (file, msg) => errors.push(`${file}: ${msg}`);

  let manifest;
  try { manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')); }
  catch (_) { return [`${dir}: manifest.json missing or unparsable`]; }

  if (manifest.schemaVersion !== 2) err('manifest.json', `schemaVersion must be 2, got ${manifest.schemaVersion}`);
  for (const field of ['snapshotId', 'startedAt', 'publishedAt', 'overallStatus', 'region']) {
    if (!manifest[field]) err('manifest.json', `${field} missing`);
  }
  if (!['ok', 'degraded', 'failed'].includes(manifest.overallStatus)) {
    err('manifest.json', `overallStatus invalid: ${manifest.overallStatus}`);
  }
  if (typeof manifest.guilds !== 'object' || manifest.guilds === null) {
    err('manifest.json', 'guilds missing');
    return errors;
  }
  for (const slug of EXPECTED_GUILDS) {
    if (!manifest.guilds[slug]) err('manifest.json', `guild ${slug} missing from manifest`);
  }

  const fileCache = new Map();
  const readCachedBuf = rel => {
    if (fileCache.has(rel)) return fileCache.get(rel);
    const full = path.join(dir, rel);
    if (!fs.existsSync(full)) {
      fileCache.set(rel, null);
      return null;
    }
    const buf = fs.readFileSync(full);
    fileCache.set(rel, buf);
    return buf;
  };

  const listed = manifest.files || {};
  for (const [rel, meta] of Object.entries(listed)) {
    if (unsafeRel(rel)) { err(rel, 'manifest path escapes the snapshot directory'); continue; }
    const buf = readCachedBuf(rel);
    if (!buf) { err(rel, 'listed in manifest but missing'); continue; }
    if (crypto.createHash('sha256').update(buf).digest('hex') !== meta.sha256) err(rel, 'hash mismatch with manifest');
  }
  const diskFiles = new Set();
  for (const rel of walkJsonFiles(dir)) {
    diskFiles.add(rel);
    if (rel === 'manifest.json') continue;
    if (!listed[rel]) err(rel, 'orphan file not listed in manifest');
    const buf = readCachedBuf(rel);
    const raw = buf ? buf.toString('utf8') : '';
    for (const re of FORBIDDEN) {
      if (re.test(raw)) err(rel, `contains forbidden string matching ${re}`);
    }
  }

  for (const [slug, g] of Object.entries(manifest.guilds)) {
    if (!STATUSES.has(g.status)) err('manifest.json', `guild ${slug} status invalid: ${g.status}`);
    if (g.status === 'unavailable') continue;

    let roster;
    const rosterRel = `guilds/${slug}.json`;
    const rosterBuf = readCachedBuf(rosterRel);
    try {
      if (!rosterBuf) throw new Error('missing');
      roster = JSON.parse(rosterBuf.toString('utf8'));
    } catch (_) { err(rosterRel, 'missing or unparsable'); continue; }
    const rosterBytes = rosterBuf.length;
    if (rosterBytes > 200000) {
      err(rosterRel, `roster summary is ${rosterBytes} bytes — exceeds the 200KB initial-load budget`);
    }
    if (!Array.isArray(roster.members) || roster.members.length < 1) {
      err(rosterRel, 'members must be a non-empty array');
      continue;
    }
    roster.members.forEach((m, i) => {
      if (typeof m.id !== 'number') err(rosterRel, `members[${i}].id must be a number (stable identity)`);
      if (!m.name) err(rosterRel, `members[${i}].name missing`);
      if (!m.realmSlug) err(rosterRel, `members[${i}].realmSlug missing`);
      if (!m.components) { err(rosterRel, `members[${i}].components missing`); return; }
      for (const [comp, state] of Object.entries(m.components)) {
        if (!COMPONENT_STATES.has(state) && !(comp === 'details' && state === 'degraded')) {
          err(rosterRel, `members[${i}].components.${comp} has undocumented state '${state}'`);
        }
      }
    });

    for (const rel of Object.values(g.files || {})) {
      if (!diskFiles.has(rel) && !fs.existsSync(path.join(dir, rel))) err(rel, `guild ${slug} references missing file`);
    }

    const charDir = path.join(dir, 'characters', slug);
    if (fs.existsSync(charDir)) {
      for (const f of fs.readdirSync(charDir)) {
        const charRel = `characters/${slug}/${f}`;
        let c;
        try {
          const buf = readCachedBuf(charRel);
          c = JSON.parse(buf ? buf.toString('utf8') : fs.readFileSync(path.join(charDir, f), 'utf8'));
        } catch (_) { err(charRel, 'unparsable'); continue; }
        if (typeof c?.identity?.id !== 'number') err(charRel, 'identity.id missing');
        if (!c?.detail || (c.detail.equipment !== null && !Array.isArray(c.detail.equipment))) {
          err(charRel, 'detail.equipment must be an array or null');
        }
        if (c?.identity && `${manifest.region}-${c.identity.realmSlug}-${c.identity.id}.json` !== f) {
          err(charRel, 'filename does not match identity key');
        }
      }
    }

    try {
      const idxRel = `collections/${slug}/index.json`;
      const idxBuf = readCachedBuf(idxRel);
      const idx = JSON.parse(idxBuf ? idxBuf.toString('utf8') : fs.readFileSync(path.join(dir, idxRel), 'utf8'));
      for (const key of Object.keys(idx.characters || {})) {
        const colRel = `collections/${slug}/${key}.json`;
        if (!diskFiles.has(colRel) && !fs.existsSync(path.join(dir, colRel))) {
          err(idxRel, `entry ${key} has no backing file`);
        }
      }
    } catch (_) { err(`collections/${slug}/index.json`, 'missing or unparsable'); }
  }

  return errors;
}

if (require.main === module) {
  const args = process.argv.slice(2).filter(a => !a.startsWith('--'));
  const allowMissing = process.argv.includes('--allow-missing');
  const dir = args[0] || path.join(__dirname, '..', 'docs', 'data', 'v2');
  if (!fs.existsSync(dir)) {
    if (allowMissing) { console.log(`V2 snapshot dir ${dir} absent — skipping (allowed).`); process.exit(0); }
    console.error(`V2 snapshot dir ${dir} does not exist`);
    process.exit(1);
  }
  const problems = validateV2Dir(dir);
  if (problems.length) {
    console.error(`V2 snapshot validation FAILED (${problems.length} problems):`);
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log(`V2 snapshot validation passed for ${dir}`);
}

module.exports = { validateV2Dir, EXPECTED_GUILDS };
