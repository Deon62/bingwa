// PayHero (payhero.co.ke) client: sends the M-PESA STK prompt and checks its status.
// Docs: https://docs.payhero.co.ke

const env = process.env;
const BASE = env.PAYHERO_BASE_URL || 'https://backend.payhero.co.ke/api/v2';
const HAS_KEYS = Boolean(env.PAYHERO_AUTH_TOKEN || (env.PAYHERO_API_USERNAME && env.PAYHERO_API_PASSWORD));
// Mock when asked to, or automatically in development when no PayHero keys are set.
const MOCK = env.PAYHERO_MOCK === 'true' || (!HAS_KEYS && env.NODE_ENV !== 'production');

function authHeader() {
  // PayHero dashboard → API Keys gives a ready "Basic xxx" token, or a username + password.
  if (env.PAYHERO_AUTH_TOKEN) {
    const t = env.PAYHERO_AUTH_TOKEN.trim();
    return t.startsWith('Basic ') ? t : `Basic ${t}`;
  }
  return 'Basic ' + Buffer.from(`${env.PAYHERO_API_USERNAME}:${env.PAYHERO_API_PASSWORD}`).toString('base64');
}

async function call(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { Authorization: authHeader(), 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

/**
 * Sends the STK prompt. Returns { providerRef, checkoutId } or throws.
 * phone: 2547XXXXXXXX
 */
async function stkPush({ phone, amount, externalRef, callbackUrl }) {
  if (MOCK) {
    const providerRef = `MOCK-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    mockStarted.set(providerRef, Date.now());
    return { providerRef, checkoutId: `ws_CO_${providerRef}` };
  }
  const { ok, data } = await call('POST', '/payments', {
    amount: Math.round(amount),
    phone_number: '0' + phone.slice(3),
    channel_id: Number(env.PAYHERO_CHANNEL_ID),
    provider: 'm-pesa',
    external_reference: externalRef,
    callback_url: callbackUrl,
  });
  if (!ok || data.success === false || !data.reference) {
    const err = new Error(data.error_message || data.message || data.error || 'Could not send M-PESA prompt');
    err.provider = data;
    throw err;
  }
  return { providerRef: data.reference, checkoutId: data.CheckoutRequestID || null };
}

/**
 * Returns { state: 'paid' | 'failed' | 'pending', receipt, resultDesc }.
 */
async function checkStatus(providerRef) {
  if (MOCK) {
    const started = mockStarted.get(providerRef) || 0;
    return Date.now() - started > 8000
      ? { state: 'paid', receipt: 'MOCK' + String(Date.now()).slice(-6), resultDesc: 'Mock payment succeeded' }
      : { state: 'pending', receipt: null, resultDesc: 'Mock: waiting for PIN' };
  }
  const { ok, status, data } = await call('GET', `/transaction-status?reference=${encodeURIComponent(providerRef)}`);
  if (!ok) return { state: 'pending', receipt: null, resultDesc: data.error_message || `Status check failed (${status})` };
  const s = String(data.status || '').toUpperCase();
  const state = s === 'SUCCESS' ? 'paid' : s === 'FAILED' ? 'failed' : 'pending';
  return {
    state,
    receipt: data.provider_reference || data.third_party_reference || null,
    resultDesc: data.status,
  };
}

/** Normalises PayHero's callback body. */
function parseCallback(body) {
  const r = (body && body.response) || {};
  const code = r.ResultCode !== undefined ? Number(r.ResultCode) : null;
  const success = code === 0 || String(r.Status || '').toLowerCase() === 'success';
  return {
    externalRef: r.ExternalReference || null,
    checkoutId: r.CheckoutRequestID || null,
    receipt: r.MpesaReceiptNumber || null,
    amount: r.Amount !== undefined ? Number(r.Amount) : null,
    phone: r.Phone ? String(r.Phone) : null,
    resultCode: code,
    resultDesc: r.ResultDesc || r.Status || null,
    state: success ? 'paid' : 'failed',
  };
}

const mockStarted = new Map();

module.exports = { stkPush, checkStatus, parseCallback, MOCK };
