'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { canonicalStringify, contentEquals } = require('./canonical');

const SCHEMA_VERSION = 2;
const REGION = (() => {
  try { return require('./config').loadConfig().region || 'us'; }
  catch (_) { return 'us'; }
})();
const EXPECTED_REFRESH_MINUTES = 60;
const LIMITS = { minMembers: 2, maxShrinkPercent: 40 };

function identityKey(m) { return `${REGION}-${m.realmSlug}-${m.id}`; }
function sha256(buf) { return crypto.createHash('sha256').update(buf).digest('hex'); }

function loadOwnerConfig(configPath) {
  try {
    const cfg = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    const byId = new Map();
    const byName = new Map();
    for (const c of cfg.characters || []) {
      if (c.id) byId.set(String(c.id), c.owner);
      if (c.name) byName.set(c.name.toLowerCase(), c.owner);
    }
    return { byId, byName };
  } catch (_) {
    return { byId: new Map(), byName: new Map() };
  }
}

function resolveOwner(ownerCfg, member) {
  if (member.id && ownerCfg.byId.has(String(member.id))) return ownerCfg.byId.get(String(member.id));
  return ownerCfg.byName.get(member.name.toLowerCase()) || null;
}

function loadPrevSnapshot(v2Root) {
  try {
    const { validateV2Dir } = require('../validate-snapshot-v2');
    if (!fs.existsSync(v2Root) || validateV2Dir(v2Root).length > 0) return null;

    const manifest = JSON.parse(fs.readFileSync(path.join(v2Root, 'manifest.json'), 'utf8'));
    if (manifest.schemaVersion !== SCHEMA_VERSION || typeof manifest.guilds !== 'object') return null;
    const readJson = rel => {
      try { return JSON.parse(fs.readFileSync(path.join(v2Root, rel), 'utf8')); }
      catch (_) { return null; }
    };
    const guilds = {};
    for (const [slug, g] of Object.entries(manifest.guilds)) {
      if (g.status === 'unavailable') continue;
      const roster = readJson(`guilds/${slug}.json`);
      if (!roster || !Array.isArray(roster.members)) return null;
      guilds[slug] = {
        meta: g,
        roster,
        raids: readJson(`raids/${slug}.json`),
        collectionsIndex: readJson(`collections/${slug}/index.json`),
        readCharacter: key => readJson(`characters/${slug}/${key}.json`),
        readCollection: key => readJson(`collections/${slug}/${key}.json`),
      };
    }
    const catalogFile = readJson('raid-catalog.json');
    const catalog = catalogFile
      ? { ...catalogFile, fetchedAt: manifest.catalog?.fetchedAt || catalogFile.fetchedAt || null }
      : null;
    return { manifest, guilds, catalog };
  } catch (_) {
    return null;
  }
}

function summarizeMember(m, detail, owner) {
  const s = detail?.stats || {};
  const eq = Array.isArray(detail?.equipment) ? detail.equipment : null;
  return {
    id: m.id,
    name: m.name,
    realmSlug: m.realmSlug,
    region: REGION,
    rank: m.rank,
    level: detail?.level ?? m.level ?? 0,
    className: detail?.className || null,
    spec: detail?.spec || null,
    race: detail?.race || null,
    faction: detail?.faction || null,
    ilvl: detail?.averageIlvl ?? null,
    lastLogin: detail?.lastLogin ?? null,
    achievementPoints: detail?.achievementPoints ?? null,
    avatarUrl: detail?.avatarUrl ?? null,
    owner,
    stats: { crit: s.crit ?? null, haste: s.haste ?? null, mastery: s.mastery ?? null, vers: s.vers ?? null },
    lifeStats: detail?.lifeStats ?? null,
    equipmentSummary: eq ? {
      count: eq.length,
      emptySockets: eq.filter(i => i.hasEmptySocket).length,
      unenchanted: eq.filter(i => i.enchantCount === 0).length,
    } : null,
  };
}

function carriedState(state) { return state === 'fresh' ? 'carried_forward' : state; }

function carriedComponents(components) {
  return Object.fromEntries(Object.entries(components || {}).map(([name, state]) => [name, carriedState(state)]));
}

function mergeGuild(slug, result, prevGuild, ownerCfg, opts) {
  const now = new Date().toISOString();
  const limits = opts.limits || LIMITS;
  const reuse = opts.reuse || {};
  const prevFetchedAt = opts.prevFetchedAt || {};
  const counts = { attempted: 0, succeeded: 0, failed: 0, carriedForward: 0, reusedWithinCadence: 0 };
  const errors = [];

  if (result.status === 'roster_failed') {
    if (!prevGuild) {
      return { status: 'unavailable', errors: [result.error || 'ROSTER_FAILED'], counts };
    }
    const characters = new Map();
    const collections = new Map();
    const members = prevGuild.roster.members.map(member => ({
      ...member, components: carriedComponents(member.components),
    }));
    for (const member of members) {
      const key = identityKey(member);
      const c = prevGuild.readCharacter(key);
      if (c) characters.set(key, { ...c, status: carriedState(c.status), components: carriedComponents(c.components) });
      const col = prevGuild.readCollection(key);
      if (col) collections.set(key, { ...col, status: carriedState(col.status) });
    }
    const collectionsIndex = {
      ...prevGuild.collectionsIndex,
      characters: Object.fromEntries(Object.entries(prevGuild.collectionsIndex?.characters || {})
        .map(([key, col]) => [key, { ...col, status: carriedState(col.status) }])),
    };
    const raids = {
      ...prevGuild.raids,
      members: (prevGuild.raids?.members || []).map(raid => ({ ...raid, status: carriedState(raid.status) })),
    };
    counts.carriedForward = members.length;
    return {
      status: 'carried_forward',
      roster: { ...prevGuild.roster, members, carriedForwardAt: now },
      characters, collections, collectionsIndex, raids,
      fetchedAt: { ...prevFetchedAt },
      counts, errors: [result.error || 'ROSTER_FAILED'],
    };
  }

  const freshCount = result.members.length;
  const prevCount = prevGuild ? prevGuild.roster.members.length : null;
  const floorBroken = freshCount < limits.minMembers;
  const shrinkBroken = prevCount !== null && freshCount < prevCount * (1 - limits.maxShrinkPercent / 100);
  if ((floorBroken || shrinkBroken) && !opts.sanityOverride) {
    const reason = floorBroken
      ? `SANITY_MEMBER_FLOOR (${freshCount} < ${limits.minMembers})`
      : `SANITY_ROSTER_SHRINK (${freshCount} vs previous ${prevCount})`;
    if (prevGuild) {
      const carried = mergeGuild(slug, { status: 'roster_failed', error: reason }, prevGuild, ownerCfg, opts);
      carried.errors = [reason];
      return carried;
    }
    return { status: 'unavailable', errors: [reason], counts };
  }

  const roster = {
    guild: result.guildName, slug, faction: result.faction, region: REGION,
    realm: result.realmName || null,
    updatedAt: now, members: [],
  };
  const characters = new Map();
  const collections = new Map();
  const collectionsIndex = { characters: {} };
  const raids = { members: [] };
  const prevRaidsById = new Map((prevGuild?.raids?.members || []).map(r => [r.id, r]));
  let guildDegraded = false;

  for (const m of result.members) {
    counts.attempted += 1;
    const key = identityKey(m);
    const owner = resolveOwner(ownerCfg, m);
    const prevChar = prevGuild ? prevGuild.readCharacter(key) : null;

    const PIECES = {
      equipment: { fields: ['equipment'], has: d => Array.isArray(d.equipment) },
      statistics: { fields: ['stats'], has: d => !!d.stats },
      media: { fields: ['avatarUrl', 'mainRawUrl'], has: d => d.avatarUrl != null || d.mainRawUrl != null },
      achievements: { fields: ['lifeStats'], has: d => !!d.lifeStats },
    };
    let detail = m.detail;
    const pieceStatus = { profile: 'unavailable' };
    if (detail) {
      pieceStatus.profile = 'fresh';
      counts.succeeded += 1;
      for (const [piece, spec] of Object.entries(PIECES)) {
        if (m.detail.sources?.[piece] !== 'unavailable') {
          pieceStatus[piece] = 'fresh';
        } else if (prevChar?.detail && spec.has(prevChar.detail)) {
          for (const f of spec.fields) detail = { ...detail, [f]: prevChar.detail[f] };
          if (piece === 'equipment') detail.averageIlvl = detail.averageIlvl || prevChar.detail.averageIlvl;
          pieceStatus[piece] = 'carried_forward';
          counts.carriedForward += 1;
          guildDegraded = true;
        } else {
          for (const f of spec.fields) detail = { ...detail, [f]: null };
          pieceStatus[piece] = 'unavailable';
          guildDegraded = true;
        }
      }
    } else if (prevChar?.detail) {
      detail = prevChar.detail;
      pieceStatus.profile = 'carried_forward';
      for (const piece of Object.keys(PIECES)) pieceStatus[piece] = 'carried_forward';
      counts.carriedForward += 1;
      guildDegraded = true;
    } else {
      for (const piece of Object.keys(PIECES)) pieceStatus[piece] = 'unavailable';
      counts.failed += 1;
      guildDegraded = true;
    }
    const states = Object.values(pieceStatus);
    let detailStatus = 'degraded';
    if (pieceStatus.profile === 'unavailable') detailStatus = 'unavailable';
    else if (states.every(s => s === 'fresh')) detailStatus = 'fresh';
    else if (states.includes('carried_forward')) detailStatus = 'carried_forward';

    let col = m.collections;
    let colStatus = col ? 'fresh' : 'unavailable';
    if (!col && prevGuild && m.expensiveEligible) {
      const prevCol = prevGuild.readCollection(key);
      if (prevCol && !m.collectionsAttempted && reuse.collections) {
        col = prevCol; colStatus = 'fresh'; counts.reusedWithinCadence += 1;
      } else if (prevCol) {
        col = prevCol; colStatus = 'carried_forward'; counts.carriedForward += 1; guildDegraded = true;
      }
    }
    if (!col && m.collectionsAttempted) guildDegraded = true;

    let raid = m.raid && !m.raid.error ? m.raid : null;
    let raidStatus = raid ? 'fresh' : 'unavailable';
    if (!raid && prevGuild?.raids && m.expensiveEligible) {
      const prevRaid = prevRaidsById.get(m.id);
      if (prevRaid && !m.raidAttempted && reuse.raids) {
        raid = prevRaid; raidStatus = 'fresh'; counts.reusedWithinCadence += 1;
      } else if (prevRaid) {
        raid = prevRaid; raidStatus = 'carried_forward'; counts.carriedForward += 1; guildDegraded = true;
      }
    }
    if (m.raid?.error) { errors.push(m.raid.error); guildDegraded = true; }

    const summary = summarizeMember(m, detail, owner);
    summary.components = {
      details: detailStatus,
      ...pieceStatus,
      collections: m.collectionsAttempted || col ? colStatus : 'not_tracked',
      raids: m.raidAttempted || raid ? raidStatus : 'not_tracked',
    };
    roster.members.push(summary);

    if (detail) {
      const { sources, ...detailClean } = detail;
      characters.set(key, {
        identity: { id: m.id, name: m.name, realmSlug: m.realmSlug, region: REGION },
        status: detailStatus,
        components: pieceStatus,
        sourceUpdatedAt: pieceStatus.profile === 'carried_forward' ? (prevChar?.sourceUpdatedAt || null) : now,
        detail: detailClean,
      });
    }
    if (col) {
      collections.set(key, { identity: { id: m.id, name: m.name }, status: colStatus, pets: col.pets, mounts: col.mounts });
      collectionsIndex.characters[key] = {
        name: m.name,
        pets: { total: col.pets?.total ?? 0, unique: col.pets?.unique ?? 0 },
        mounts: { total: col.mounts?.total ?? 0 },
        status: colStatus,
      };
    }
    if (raid) raids.members.push({ id: m.id, name: m.name, status: raidStatus, tiers: raid.tiers || [] });
  }

  roster.members.sort((a, b) => a.id - b.id);
  raids.members.sort((a, b) => a.id - b.id);

  return {
    status: guildDegraded ? 'degraded' : 'fresh',
    roster, characters, collections, collectionsIndex, raids,
    fetchedAt: {
      roster: now,
      raids: reuse.raids ? (prevFetchedAt.raids || now) : now,
      collections: reuse.collections ? (prevFetchedAt.collections || now) : now,
    },
    counts, errors,
  };
}

function buildStaging(outRoot, guildOutputs) {
  const stagingDir = path.join(outRoot, `v2.staging-${process.pid}`);
  const prevRoot = path.join(outRoot, 'v2');
  fs.rmSync(stagingDir, { recursive: true, force: true });
  fs.mkdirSync(stagingDir, { recursive: true });

  const files = {};
  const writeFile = (rel, data) => {
    const full = path.join(stagingDir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    let buf = Buffer.from(canonicalStringify(data));
    let written = data;
    try {
      const prevBuf = fs.readFileSync(path.join(prevRoot, rel));
      if (prevBuf.equals(buf)) {
        buf = prevBuf;
      } else {
        const prevObj = JSON.parse(prevBuf.toString('utf8'));
        if (contentEquals(prevObj, data)) {
          buf = prevBuf;
          written = prevObj;
        }
      }
    } catch (_) { }
    fs.writeFileSync(full, buf);
    files[rel] = { sha256: sha256(buf), bytes: buf.length };
    return written;
  };

  const startedAt = guildOutputs.startedAt;
  const manifestGuilds = {};
  for (const [slug, g] of Object.entries(guildOutputs.guilds)) {
    if (g.status === 'unavailable') {
      manifestGuilds[slug] = { status: 'unavailable', errors: g.errors, counts: g.counts };
      continue;
    }
    const stagedRoster = writeFile(`guilds/${slug}.json`, g.roster);
    writeFile(`raids/${slug}.json`, g.raids);
    writeFile(`collections/${slug}/index.json`, g.collectionsIndex);
    for (const [key, char] of g.characters) writeFile(`characters/${slug}/${key}.json`, char);
    for (const [key, col] of g.collections) writeFile(`collections/${slug}/${key}.json`, col);
    manifestGuilds[slug] = {
      status: g.status,
      counts: g.counts,
      errors: g.errors.slice(0, 10),
      sourceUpdatedAt: stagedRoster.updatedAt || stagedRoster.carriedForwardAt || null,
      componentFetchedAt: g.fetchedAt || {},
      files: {
        roster: `guilds/${slug}.json`,
        raids: `raids/${slug}.json`,
        collectionsIndex: `collections/${slug}/index.json`,
      },
    };
  }

  if (guildOutputs.catalog) {
    const { status, ...catalogFile } = guildOutputs.catalog;
    writeFile('raid-catalog.json', catalogFile);
  }

  const statuses = Object.values(manifestGuilds).map(g => g.status);
  const overallStatus = statuses.every(s => s === 'fresh') ? 'ok'
    : statuses.every(s => s === 'unavailable') ? 'failed'
    : 'degraded';

  const manifest = {
    schemaVersion: SCHEMA_VERSION,
    snapshotId: `${startedAt.replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}`,
    startedAt,
    publishedAt: new Date().toISOString(),
    overallStatus,
    expectedRefreshMinutes: EXPECTED_REFRESH_MINUTES,
    region: REGION,
    warnings: guildOutputs.warnings || [],
    config: guildOutputs.uiConfig || null,
    catalog: guildOutputs.catalog ? {
      status: guildOutputs.catalog.status,
      fetchedAt: guildOutputs.catalog.fetchedAt || null,
      expansionId: guildOutputs.catalog.expansionId ?? null,
      tiers: guildOutputs.catalog.tiers.length,
    } : null,
    guilds: manifestGuilds,
    files,
  };
  const manifestBuf = Buffer.from(canonicalStringify(manifest));
  fs.writeFileSync(path.join(stagingDir, 'manifest.json'), manifestBuf);
  return { stagingDir, manifest };
}

function publishStaging(outRoot, stagingDir) {
  const v2Root = path.join(outRoot, 'v2');
  const old = path.join(outRoot, `v2.old-${process.pid}`);
  if (fs.existsSync(v2Root)) fs.renameSync(v2Root, old);
  fs.renameSync(stagingDir, v2Root);
  fs.rmSync(old, { recursive: true, force: true });
}

module.exports = {
  SCHEMA_VERSION, REGION, LIMITS,
  identityKey, loadOwnerConfig, resolveOwner, loadPrevSnapshot,
  mergeGuild, buildStaging, publishStaging,
};
