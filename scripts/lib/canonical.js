'use strict';

const VOLATILE_KEYS = new Set([
  'updatedAt', 'carriedForwardAt', 'sourceUpdatedAt', 'fetchedAt', 'lastUpdated', 'ts',
]);

function isOmitted(v) {
  return v === undefined || typeof v === 'function' || typeof v === 'symbol';
}

function unwrap(v) {
  if (v && typeof v === 'object' && typeof v.toJSON === 'function') return v.toJSON();
  return v;
}

function stringifyValue(raw) {
  const v = unwrap(raw);
  if (v === null) return 'null';
  const t = typeof v;
  if (t === 'string') return JSON.stringify(v);
  if (t === 'number') return Number.isFinite(v) ? String(v) : 'null';
  if (t === 'boolean') return v ? 'true' : 'false';
  if (t !== 'object') return undefined;

  if (Array.isArray(v)) {
    const len = v.length;
    if (len === 0) return '[]';
    let out = '[';
    for (let i = 0; i < len; i += 1) {
      if (i > 0) out += ',';
      const encoded = stringifyValue(v[i]);
      out += encoded === undefined ? 'null' : encoded;
    }
    return out + ']';
  }

  const keys = Object.keys(v);
  const len = keys.length;
  if (len === 0) return '{}';
  if (len > 1) keys.sort();
  let out = '{';
  let first = true;
  for (let i = 0; i < len; i += 1) {
    const k = keys[i];
    const encoded = stringifyValue(v[k]);
    if (encoded === undefined) continue;
    if (!first) out += ',';
    first = false;
    out += JSON.stringify(k) + ':' + encoded;
  }
  return out + '}';
}

function canonicalStringify(value) {
  return stringifyValue(value);
}

function normalizeAtomic(raw, inArray) {
  const v = unwrap(raw);
  if (inArray && isOmitted(v)) return null;
  if (typeof v === 'number' && !Number.isFinite(v)) return null;
  return v;
}

function valuesEqual(rawA, rawB, inArray) {
  const a = normalizeAtomic(rawA, inArray);
  const b = normalizeAtomic(rawB, inArray);
  if (a === b) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;

  const aArr = Array.isArray(a);
  if (aArr !== Array.isArray(b)) return false;

  if (aArr) {
    const len = a.length;
    if (len !== b.length) return false;
    for (let i = 0; i < len; i += 1) {
      if (!valuesEqual(a[i], b[i], true)) return false;
    }
    return true;
  }

  const keysA = Object.keys(a);
  let countA = 0;
  for (let i = 0; i < keysA.length; i += 1) {
    const k = keysA[i];
    if (VOLATILE_KEYS.has(k)) continue;
    const va = unwrap(a[k]);
    if (isOmitted(va)) continue;
    countA += 1;
    if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
    const vb = unwrap(b[k]);
    if (isOmitted(vb)) return false;
    if (!valuesEqual(va, vb, false)) return false;
  }

  const keysB = Object.keys(b);
  let countB = 0;
  for (let i = 0; i < keysB.length; i += 1) {
    const k = keysB[i];
    if (VOLATILE_KEYS.has(k)) continue;
    if (!isOmitted(unwrap(b[k]))) countB += 1;
  }
  return countA === countB;
}

function contentEquals(a, b) {
  return valuesEqual(a, b, false);
}

module.exports = { canonicalStringify, contentEquals };
