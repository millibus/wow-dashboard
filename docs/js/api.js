import { DATA_BASE, FRESHNESS } from './config.js';

const snapshotBuckets = new Map();
const inflightFiles = new Map();

function bucketFor(snapshotId, create = false) {
  if (!snapshotId) return null;
  let bucket = snapshotBuckets.get(snapshotId);
  if (bucket) {
    snapshotBuckets.delete(snapshotId);
    snapshotBuckets.set(snapshotId, bucket);
    return bucket;
  }
  if (!create) return null;
  bucket = new Map();
  snapshotBuckets.set(snapshotId, bucket);
  while (snapshotBuckets.size > 2) {
    const oldest = snapshotBuckets.keys().next().value;
    snapshotBuckets.delete(oldest);
  }
  return bucket;
}

export function getCachedSnapshotFile(manifest, rel) {
  const bucket = bucketFor(manifest?.snapshotId);
  return bucket && bucket.has(rel) ? bucket.get(rel) : undefined;
}

export async function fetchManifest() {
  let manifest;
  if (typeof window !== 'undefined' && window.__bootManifest) {
    const bootPromise = window.__bootManifest;
    delete window.__bootManifest;
    manifest = await bootPromise;
  } else {
    const res = await fetch(`${DATA_BASE}manifest.json`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`MANIFEST_HTTP_${res.status}`);
    manifest = await res.json();
  }
  if (manifest.schemaVersion !== 2) throw new Error('MANIFEST_SCHEMA_MISMATCH');
  return manifest;
}

async function fetchSnapshotFileUncached(manifest, rel) {
  const hash = manifest?.files?.[rel]?.sha256;
  if (hash) {
    const res = await fetch(`${DATA_BASE}${rel}?v=${hash.slice(0, 16)}`);
    if (res.ok) return res.json();
    if (res.status !== 404) throw new Error(`FILE_HTTP_${res.status}`);
  }
  const res = await fetch(`${DATA_BASE}${rel}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`FILE_HTTP_${res.status}`);
  return res.json();
}

export async function fetchSnapshotFile(manifest, rel) {
  const snap = manifest?.snapshotId || '';
  if (snap) {
    const cached = getCachedSnapshotFile(manifest, rel);
    if (cached !== undefined) return cached;
    const inflightKey = `${snap}\0${rel}`;
    const existing = inflightFiles.get(inflightKey);
    if (existing) return existing;
    const p = fetchSnapshotFileUncached(manifest, rel).then(data => {
      bucketFor(snap, true).set(rel, data);
      return data;
    }).finally(() => {
      inflightFiles.delete(inflightKey);
    });
    inflightFiles.set(inflightKey, p);
    return p;
  }
  return fetchSnapshotFileUncached(manifest, rel);
}

export async function checkForUpdates(current) {
  const latest = await fetchManifest();
  const updated = !!current?.snapshotId && latest.snapshotId !== current.snapshotId;
  return { updated, manifest: latest };
}

export function identityKey(member) {
  return `${member.region}-${member.realmSlug}-${member.id}`;
}

export function freshness(manifest, now = Date.now()) {
  const published = Date.parse(manifest?.publishedAt || '');
  if (!Number.isFinite(published)) {
    return { state: 'stale', level: 'warn', ageMs: null, label: 'Unknown age' };
  }
  const ageMs = Math.max(0, now - published);
  if (ageMs < FRESHNESS.freshMaxMs) return { state: 'fresh', level: null, ageMs, label: relAge(ageMs) };
  if (ageMs < FRESHNESS.agingMaxMs) return { state: 'aging', level: null, ageMs, label: relAge(ageMs) };
  const level = ageMs > FRESHNESS.alertMaxMs ? 'alert' : 'warn';
  return { state: 'stale', level, ageMs, label: relAge(ageMs) };
}

export function relAge(ms) {
  if (ms < 90e3) return 'just now';
  if (ms < 3600e3) return `${Math.round(ms / 60e3)} min ago`;
  if (ms < 48 * 3600e3) return `${Math.round(ms / 3600e3)} h ago`;
  return `${Math.round(ms / 86400e3)} days ago`;
}
