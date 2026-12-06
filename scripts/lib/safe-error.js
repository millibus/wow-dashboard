'use strict';

const RETRYABLE_NETWORK_CODES = new Set([
  'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'ECONNABORTED',
  'ENOTFOUND', 'EAI_AGAIN', 'EPIPE', 'ERR_SOCKET_CONNECTION_TIMEOUT',
]);

function collectSecrets() {
  const id = process.env.BLIZZARD_CLIENT_ID;
  const secret = process.env.BLIZZARD_CLIENT_SECRET;
  const values = [];
  for (const v of [id, secret]) {
    if (v && v.length >= 6) {
      values.push(v);
      values.push(Buffer.from(v).toString('base64'));
    }
  }
  if (id && secret) {
    values.push(Buffer.from(`${id}:${secret}`).toString('base64'));
  }
  return values;
}

function redact(str) {
  let out = String(str);
  for (const secret of collectSecrets()) {
    out = out.split(secret).join('[REDACTED]');
  }
  return out;
}

function isHttpError(err) {
  return Boolean(err && typeof err === 'object' && (err.isAxiosError || err.config || err.response));
}

function safeCode(err) {
  if (!err || typeof err !== 'object') return 'UNKNOWN';
  if (typeof err.safeCode === 'string') return err.safeCode;
  const status = err.response && err.response.status;
  if (typeof status === 'number') return `HTTP_${status}`;
  if (typeof err.code === 'string' && RETRYABLE_NETWORK_CODES.has(err.code)) return `NETWORK_${err.code}`;
  if (typeof err.code === 'string' && /^E[A-Z_]+$/.test(err.code)) return `SYS_${err.code}`;
  return 'UNKNOWN';
}

function toSafeError(err, extra = {}) {
  const out = { code: safeCode(err), ...extra };
  if (err && typeof err === 'object') {
    const status = err.response && err.response.status;
    if (typeof status === 'number') out.status = status;
    if (err.config && typeof err.config === 'object') {
      if (typeof err.config.method === 'string') out.method = err.config.method.toUpperCase();
      if (typeof err.config.url === 'string') {
        try { out.path = new URL(err.config.url).pathname; } catch (_) { }
      }
    }
    if (!isHttpError(err) && typeof err.message === 'string') {
      out.message = redact(err.message);
    }
  }
  return out;
}

function formatSafeError(err, extra = {}) {
  const safe = toSafeError(err, extra);
  const parts = [safe.code];
  if (safe.status !== undefined) parts.push(`status=${safe.status}`);
  if (safe.method) parts.push(safe.method);
  if (safe.path) parts.push(safe.path);
  if (safe.attempt !== undefined) parts.push(`attempt=${safe.attempt}`);
  if (safe.requestId) parts.push(`requestId=${safe.requestId}`);
  if (safe.message) parts.push(`- ${safe.message}`);
  return redact(parts.join(' '));
}

function logSafeError(prefix, err, extra = {}) {
  console.error(redact(`${prefix}: ${formatSafeError(err, extra)}`));
}

module.exports = { redact, safeCode, toSafeError, formatSafeError, logSafeError };
