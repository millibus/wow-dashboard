#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const {
  bnet,
  getToken,
  fetchCharacter,
  fetchPets,
  fetchMounts,
  fetchRaidProgress,
  fetchRaidCatalog,
  batched,
  RAID_TIERS,
  formatMetrics,
  getLifeStatFallbacks,
  getLifeStatReport,
  profileNs,
  realmSlug,
} = require('./lib/blizzard');
const { toSafeError, logSafeError, redact, safeCode } = require('./lib/safe-error');
const v2 = require('./lib/snapshot-v2');
const { validateV2Dir } = require('./validate-snapshot-v2');
const { loadConfig } = require('./lib/config');

try { require('dotenv').config({ path: path.join(__dirname, '..', 'api', '.env') }); } catch (_) {}

const CONFIG = loadConfig();
require('./lib/blizzard').setRegion(CONFIG.region);
const GUILDS = Object.fromEntries(CONFIG.guilds.map(g => [g.slug, g]));

const OUT_DIR = process.env.SNAPSHOT_OUT_DIR || path.join(__dirname, '..', 'docs', 'data');
const OWNER_CONFIG = process.env.SNAPSHOT_TRACKED_PATH
  || path.join(__dirname, '..', 'config', 'tracked-characters.json');

const { canonicalStringify, contentEquals } = require('./lib/canonical');
function writeJson(filename, data) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const filePath = path.join(OUT_DIR, filename);
  if (filename !== 'generated-at.json') {
    try {
      if (contentEquals(JSON.parse(fs.readFileSync(filePath, 'utf8')), data)) {
        console.log(`  ${filename} unchanged — not rewritten`);
        return;
      }
    } catch (_) { }
  }
  fs.writeFileSync(filePath, canonicalStringify(data) + '\n');
  const sizeKb = (fs.statSync(filePath).size / 1024).toFixed(1);
  console.log(`  wrote ${filename} (${sizeKb} KB)`);
}

async function resolveCatalog(prev, warnings) {
  const cadenceMs = CONFIG.cadencesHours.catalog * 3600e3;
  const prevCatalog = prev?.catalog || null;
  if (prevCatalog?.fetchedAt && Date.now() - Date.parse(prevCatalog.fetchedAt) < cadenceMs) {
    return { ...prevCatalog, status: 'fresh' };
  }
  try {
    const c = await fetchRaidCatalog(CONFIG.activeExpansionId, CONFIG.tierOverrides);
    if (!c.tiers.length) throw new Error('CATALOG_EMPTY');
    if (prevCatalog?.tiers?.length && c.tiers.length < prevCatalog.tiers.length * 0.5) {
      warnings.push(`CATALOG_SHRINK: discovery returned ${c.tiers.length} tiers vs previous ${prevCatalog.tiers.length}; carrying previous catalog forward`);
      return { ...prevCatalog, status: 'carried_forward' };
    }
    return { ...c, status: 'fresh', fetchedAt: new Date().toISOString() };
  } catch (err) {
    if (prevCatalog) {
      warnings.push(`CATALOG_DISCOVERY_FAILED (${safeCode(err)}): carrying previous catalog forward`);
      return { ...prevCatalog, status: 'carried_forward' };
    }
    warnings.push(`CATALOG_DISCOVERY_FAILED (${safeCode(err)}): no previous catalog; using built-in fallback tiers`);
    return { expansionId: CONFIG.activeExpansionId, tiers: RAID_TIERS, status: 'carried_forward', fetchedAt: null };
  }
}

async function fetchGuild(slug, catalog, prevGuild, reuse, ownerCfg) {
  const cfg = GUILDS[slug];
  if (!cfg) throw new Error(`Unknown guild slug: ${slug}`);

  console.log(`\n[${slug}] fetching roster…`);
  let rosterData;
  try {
    rosterData = await bnet(`/data/wow/guild/${cfg.realm}/${slug}/roster?namespace=${profileNs()}`);
  } catch (err) {
    logSafeError(`[${slug}] roster fetch failed`, err);
    return { status: 'roster_failed', slug, error: safeCode(err) };
  }
  const eligible = (rosterData.members || []).filter(m => (m.character?.level || 0) >= CONFIG.minMemberLevel);
  console.log(`[${slug}] ${eligible.length} members at level ${CONFIG.minMemberLevel}+`);

  const members = eligible.map(e => ({
    id: e.character?.id ?? null,
    name: e.character?.name,
    realmSlug: e.character?.realm?.slug || realmSlug(cfg.realm),
    rank: e.rank,
    level: e.character?.level || 0,
    detail: null,
    raid: null, raidAttempted: false,
    collections: null, collectionsAttempted: false,
  }));
  const crossRealm = members.filter(m => m.realmSlug !== realmSlug(cfg.realm)).length;
  if (crossRealm) console.log(`[${slug}] ${crossRealm} member(s) on connected realms`);

  console.log(`[${slug}] fetching ${members.length} character details…`);
  await batched(members, 5, async (m) => {
    const full = await fetchCharacter(m.realmSlug, m.name, { lifeStatDefs: CONFIG.lifeStatDefs });
    if (full) {
      m.detail = full;
      if (!m.id && full.id) m.id = full.id;
    }
  }, 200);
  console.log(`[${slug}] ${members.filter(m => m.detail).length} characters populated`);

  const tracked = m => !CONFIG.expensive.trackedOnly || v2.resolveOwner(ownerCfg, m) !== null;
  let expensive = members.filter(m => (m.detail?.level ?? m.level) >= CONFIG.raidMinLevel && tracked(m));
  if (expensive.length > CONFIG.limits.raidMemberCap) {
    console.log(`[${slug}] WARNING: ${expensive.length} eligible members exceed raidMemberCap=${CONFIG.limits.raidMemberCap}; truncating`);
    expensive = expensive.slice(0, CONFIG.limits.raidMemberCap);
  }

  const needsFetch = (m, kind) => {
    if (!reuse[kind] || !prevGuild) return true;
    const key = v2.identityKey(m);
    if (kind === 'raids') return !(prevGuild.raids?.members || []).some(r => r.id === m.id);
    return !prevGuild.readCollection(key);
  };

  const raidTargets = expensive.filter(m => needsFetch(m, 'raids'));
  console.log(`[${slug}] fetching raid progress for ${raidTargets.length}/${expensive.length} tracked members${reuse.raids ? ' (within cadence: reusing the rest)' : ''}…`);
  await batched(raidTargets, 5, async (m) => {
    m.raidAttempted = true;
    m.raid = await fetchRaidProgress(m.realmSlug, m.name, catalog);
  }, 200);

  const colTargets = expensive.filter(m => needsFetch(m, 'collections'));
  console.log(`[${slug}] fetching collections for ${colTargets.length}/${expensive.length} tracked members${reuse.collections ? ' (within cadence: reusing the rest)' : ''}…`);
  await batched(colTargets, 5, async (m) => {
    m.collectionsAttempted = true;
    const [pets, mounts] = await Promise.allSettled([
      fetchPets(m.realmSlug, m.name),
      fetchMounts(m.realmSlug, m.name),
    ]);
    if (pets.status === 'fulfilled' && mounts.status === 'fulfilled') {
      m.collections = { pets: pets.value, mounts: mounts.value };
    }
  }, 200);
  for (const m of expensive) m.expensiveEligible = true;

  return {
    status: 'ok',
    slug,
    guildName: rosterData.guild?.name || slug,
    faction: cfg.faction,
    realm: cfg.realm,
    realmName: rosterData.guild?.realm?.name || titleCase(cfg.realm),
    members: members.filter(m => m.id !== null && m.name),
  };
}

function titleCase(slug) {
  return String(slug).split('-').map(w => w ? w[0].toUpperCase() + w.slice(1) : w).join(' ');
}

function writeLegacy(slug, merged, guildName, faction, catalogTiers) {
  const realmName = merged.roster.realm || titleCase(GUILDS[slug].realm);
  const legacyMembers = [];
  const memberRealm = new Map();
  for (const summary of merged.roster.members) {
    const key = v2.identityKey(summary);
    const char = merged.characters.get(key);
    if (!char) continue;
    const d = char.detail;
    memberRealm.set(summary.id, d.realm || realmName);
    legacyMembers.push({
      ...d,
      realmSlug: summary.realmSlug,
      equipment: Array.isArray(d.equipment) ? d.equipment : [],
      stats: d.stats || {},
      lifeStats: d.lifeStats || {},
      rank: summary.rank,
    });
  }
  writeJson(`guild-${slug}.json`, {
    guild: guildName,
    realm: realmName,
    faction,
    members: legacyMembers,
    lastUpdated: new Date().toISOString(),
  });
  writeJson(`raid-${slug}.json`, {
    tiers: catalogTiers,
    members: merged.raids.members.map(r => ({ name: r.name, realm: memberRealm.get(r.id) || realmName, tiers: r.tiers })),
  });
  const legacyCollections = {};
  for (const member of merged.roster.members) {
    const col = merged.collections.get(v2.identityKey(member));
    if (col) legacyCollections[`${member.name}|${member.realmSlug}`] = { pets: col.pets, mounts: col.mounts };
  }
  writeJson(`collections-${slug}.json`, legacyCollections);
}

function recordFailureCode(code) {
  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `failure_code=${code}\n`);
  }
}

async function oauthPreflight() {
  try {
    await getToken();
    console.log('OAuth preflight: ok');
  } catch (err) {
    const status = err?.response?.status;
    if (err?.safeCode === 'AUTH_BAD_CREDENTIALS' || status === 401 || status === 403) {
      recordFailureCode('AUTH_BAD_CREDENTIALS');
      console.error(redact(
        `ERROR AUTH_BAD_CREDENTIALS: Blizzard rejected the OAuth client credentials (HTTP ${status}). ` +
        'Rotate BLIZZARD_CLIENT_ID / BLIZZARD_CLIENT_SECRET (see README) and re-run the workflow.'
      ));
    } else {
      const code = toSafeError(err).code;
      recordFailureCode(code);
      logSafeError('ERROR OAuth preflight failed before any data was fetched', err);
    }
    process.exit(1);
  }
}

async function main() {
  await oauthPreflight();

  const startedAt = new Date().toISOString();
  const sanityOverride = process.env.SNAPSHOT_SANITY_OVERRIDE === '1';
  if (sanityOverride) console.log('NOTE: sanity guards overridden for this run (schema validation still applies).');

  const slugs = Object.keys(GUILDS);
  console.log(`Building snapshots for: ${slugs.join(', ')}`);

  const prev = v2.loadPrevSnapshot(path.join(OUT_DIR, 'v2'));
  if (!prev) console.log('No valid previous V2 snapshot — carry-forward unavailable this run.');
  const ownerCfg = v2.loadOwnerConfig(OWNER_CONFIG);

  const warnings = [];
  const catalog = await resolveCatalog(prev, warnings);
  console.log(`Raid catalog: ${catalog.status}, ${catalog.tiers.length} tiers (expansion ${catalog.expansionId ?? '?'})`);

  const guildOutputs = {
    startedAt,
    guilds: {},
    warnings,
    catalog,
    uiConfig: {
      levelCap: CONFIG.levelCap,
      raidMinLevel: CONFIG.raidMinLevel,
      archiveThresholdDays: CONFIG.archiveThresholdDays,
      readiness: CONFIG.readiness,
      region: CONFIG.region,
      guilds: CONFIG.guilds.map(g => ({ slug: g.slug, faction: g.faction, realm: g.realm })),
      owners: (() => {
        try {
          const parsed = JSON.parse(fs.readFileSync(OWNER_CONFIG, 'utf8')).owners;
          return Array.isArray(parsed) ? parsed.filter(o => typeof o === 'string') : [];
        } catch (_) { return []; }
      })(),
    },
  };
  const legacyPlan = [];
  for (const slug of slugs) {
    const prevGuild = prev?.guilds?.[slug] || null;
    const withinCadence = kind => {
      const at = prevGuild?.meta?.componentFetchedAt?.[kind];
      return Boolean(at && Date.now() - Date.parse(at) < CONFIG.cadencesHours[kind] * 3600e3);
    };
    const reuse = { raids: withinCadence('raids'), collections: withinCadence('collections') };

    let result;
    try {
      result = await fetchGuild(slug, catalog, prevGuild, reuse, ownerCfg);
    } catch (err) {
      logSafeError(`[${slug}] fetch failed`, err);
      result = { status: 'roster_failed', slug, error: safeCode(err) };
    }
    const merged = v2.mergeGuild(slug, result, prevGuild, ownerCfg, {
      sanityOverride,
      limits: CONFIG.limits,
      reuse,
      prevFetchedAt: prevGuild?.meta?.componentFetchedAt || {},
    });
    if (merged.errors?.length) console.log(`[${slug}] status=${merged.status} errors=${merged.errors.join(',')}`);
    else console.log(`[${slug}] status=${merged.status}`);

    const maxLevel = Math.max(0, ...(merged.roster?.members || []).map(m => m.level || 0));
    if (maxLevel > CONFIG.levelCap) {
      warnings.push(`LEVEL_CAP_DRIFT: observed level ${maxLevel} in ${slug} exceeds configured levelCap ${CONFIG.levelCap} — update config/dashboard-config.json`);
    }

    guildOutputs.guilds[slug] = merged;
    if (merged.status !== 'unavailable') {
      legacyPlan.push({ slug, merged, guildName: merged.roster.guild, faction: merged.roster.faction || GUILDS[slug].faction });
    }
  }
  for (const w of warnings) console.log(`WARNING ${redact(w)}`);

  const anyPublishable = Object.values(guildOutputs.guilds).some(g => g.status !== 'unavailable');
  if (!anyPublishable) {
    recordFailureCode('SNAPSHOT_NOTHING_PUBLISHABLE');
    console.error('ERROR SNAPSHOT_NOTHING_PUBLISHABLE: no guild produced or carried forward valid data; nothing written.');
    process.exit(1);
  }

  const { stagingDir, manifest } = v2.buildStaging(OUT_DIR, guildOutputs);
  const problems = validateV2Dir(stagingDir);
  if (problems.length) {
    recordFailureCode('SNAPSHOT_VALIDATION_FAILED');
    console.error(`ERROR SNAPSHOT_VALIDATION_FAILED: staged V2 snapshot rejected (${problems.length} problems); nothing published.`);
    for (const p of problems.slice(0, 20)) console.error(`  - ${redact(p)}`);
    fs.rmSync(stagingDir, { recursive: true, force: true });
    process.exit(1);
  }
  v2.publishStaging(OUT_DIR, stagingDir);
  console.log(`\nV2 snapshot published: ${manifest.snapshotId} (${manifest.overallStatus}, ${Object.keys(manifest.files).length} files)`);

  for (const { slug, merged, guildName, faction } of legacyPlan) {
    writeLegacy(slug, merged, guildName, faction, catalog.tiers);
  }
  writeJson('generated-at.json', { ts: new Date().toISOString() });

  const fallbacks = getLifeStatFallbacks();
  if (fallbacks.length) {
    console.log(`WARNING LIFE_STAT_NAME_FALLBACK: matched by display name instead of id: ${fallbacks.join(', ')} — backfill ids in config/dashboard-config.json`);
  }
  const report = getLifeStatReport(CONFIG.lifeStatDefs);
  if (report.unmatched.length) {
    console.log(`WARNING LIFE_STAT_UNMATCHED: no character had a statistic matching ${report.unmatched.join(', ')} (${report.achievementsFetches} achievements fetches) — the display name in config/dashboard-config.json is probably stale`);
  }
  if (Object.keys(report.idHints).length) {
    console.log(`LIFE_STAT_ID_SUGGESTIONS: ids observed for name-matched keys — paste into lifeStatDefs to make matching rename-proof: ${JSON.stringify(report.idHints)}`);
  }
  console.log(`\nAPI metrics: ${formatMetrics()}`);
  const degraded = Object.values(guildOutputs.guilds).some(g => g.status !== 'fresh');
  console.log(degraded ? 'Done (degraded — some components carried forward or unavailable).' : 'Done.');
}

main().catch(err => {
  recordFailureCode(toSafeError(err).code);
  logSafeError('Snapshot build failed', err);
  process.exit(1);
});
