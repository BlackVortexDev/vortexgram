// VORTEXGRAM — bot webhook request builder + SSRF-safe delivery.
//
// Webhooks are outbound POST requests to a URL configured by the bot owner.
// They reuse server/link-fetch.js so every hop is DNS-pinned and private
// destinations are refused. Delivery is best-effort: a failed webhook never
// blocks the user action that produced the update (the update stays in the
// bot's getUpdates queue).
'use strict';

const crypto = require('crypto');
const { fetchPublicUrl } = require('./link-fetch');

const WEBHOOK_TIMEOUT_MS = 5000;

function signature(secret, body) {
  if (!secret) return null;
  return 'sha256=' + crypto.createHmac('sha256', String(secret)).update(String(body)).digest('hex');
}

/** Build the exact request description for an update (unit-testable). */
function buildRequest(profile, update) {
  const body = JSON.stringify({ update });
  const headers = {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
    'User-Agent': 'VortexGram-Bot-Webhook/1.0',
    'X-Vortex-Event': String((update && update.type) || 'update').slice(0, 40),
  };
  if (profile && profile.webhookSecret) headers['X-Vortex-Signature'] = signature(profile.webhookSecret, body);
  /* Telegram-compatible secret token: echoed verbatim so receivers can check
     it without knowing the HMAC scheme. Never sent on redirects by fetchPublicUrl? */
  if (profile && profile.webhookSecretToken) headers['X-Telegram-Bot-Api-Secret-Token'] = String(profile.webhookSecretToken);
  return {
    url: String(profile && profile.webhookUrl || ''),
    method: 'POST',
    headers,
    body,
  };
}

/**
 * Deliver one update. Returns { ok, status?, error? }. Never throws.
 * `fetcher` is injectable for tests; defaults to the SSRF-safe fetcher.
 */
async function deliverWebhook(profile, update, { fetcher = fetchPublicUrl, timeoutMs = WEBHOOK_TIMEOUT_MS, log } = {}) {
  if (!profile || !profile.webhookUrl) return { ok: false, skipped: true };
  const req = buildRequest(profile, update);
  try {
    const res = await fetcher(req.url, {
      method: req.method,
      body: req.body,
      headers: req.headers,
      maxRedirects: 1,
      timeoutMs,
    });
    const status = Number(res && res.statusCode) || 0;
    try { if (res && typeof res.resume === 'function') res.resume(); } catch (e) {}
    if (status >= 200 && status < 300) return { ok: true, status };
    if (log) log('bot webhook non-2xx: ' + status);
    return { ok: false, status };
  } catch (e) {
    if (log) log('bot webhook failed: ' + String((e && e.message) || e).slice(0, 120));
    return { ok: false, error: String((e && e.message) || e).slice(0, 120) };
  }
}

module.exports = { signature, buildRequest, deliverWebhook, WEBHOOK_TIMEOUT_MS };
