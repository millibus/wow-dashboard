'use strict';

function sortValue(v) {
  if (Array.isArray(v)) return v.map(sortValue);
  if (v && typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v).sort()) out[k] = sortValue(v[k]);
    return out;
  }
  return v;
}

function canonicalStringify(value) {
  return JSON.stringify(sortValue(value));
}

const VOLATILE_KEYS = new Set([
  'updatedAt', 'carriedForwardAt', 'sourceUpdatedAt', 'fetchedAt', 'lastUpdated', 'ts',
]);

function stripVolatile(v) {
  if (Array.isArray(v)) return v.map(stripVolatile);
  if (v && typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v)) {
      if (!VOLATILE_KEYS.has(k)) out[k] = stripVolatile(v[k]);
    }
    return out;
  }
  return v;
}

function contentEquals(a, b) {
  return canonicalStringify(stripVolatile(a)) === canonicalStringify(stripVolatile(b));
}

module.exports = { canonicalStringify, contentEquals };
