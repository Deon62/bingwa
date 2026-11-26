const path = require('path');
const crypto = require('crypto');
const express = require('express');

const { BUSINESS, CATEGORIES, OFFERS, findOffer, isAvailable } = require('./src/config');
const { db, STATUSES } = require('./src/db');
const payhero = require('./src/payhero');

const env = process.env;
const PORT = Number(env.PORT) || 3000;
// Public base URL for PayHero callbacks. Explicit PUBLIC_URL wins; otherwise use the host's
// own variables (Render / Vercel), and finally the incoming request's host.
const CONFIGURED_URL = (
  env.PUBLIC_URL ||
  env.RENDER_EXTERNAL_URL ||
  (env.VERCEL_PROJECT_PRODUCTION_URL && `https://${env.VERCEL_PROJECT_PRODUCTION_URL}`) ||
  ''
).replace(/\/$/, '');
function publicUrl(req) {
  if (CONFIGURED_URL) return CONFIGURED_URL;
  if (req) return `${req.protocol}://${req.get('host')}`;
  return `http://localhost:${PORT}`;
}

// Secrets must be identical on every server instance (serverless hosts run many).
// If not set explicitly, derive them from stable secrets instead of random bytes.
const STABLE_SEED = [env.PAYHERO_AUTH_TOKEN, env.PAYHERO_API_PASSWORD, env.ADMIN_PASSWORD, env.DATABASE_URL]
  .filter(Boolean).join('|');
const derive = (label, len) => (STABLE_SEED
  ? crypto.createHash('sha256').update(`${label}:${STABLE_SEED}`).digest('hex').slice(0, len)
  : crypto.randomBytes(len / 2).toString('hex'));
const CALLBACK_SECRET = env.CALLBACK_SECRET || derive('callback', 32);
const ADMIN_PATH = '/' + (env.ADMIN_PATH || 'admin').replace(/^\/+|\/+$/g, '');
const IS_PROD = env.NODE_ENV === 'production';
// In development, fall back to "admin" so the dashboard works before .env exists.
const ADMIN_PASSWORD = env.ADMIN_PASSWORD || (IS_PROD ? '' : 'admin');
const SESSION_SECRET = env.SESSION_SECRET || derive('session', 64);

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(express.json({ limit: '50kb' }));

// CORS: the UI is hosted on Vercel and calls this API cross-origin.
// CORS_ORIGINS = comma-separated list of allowed origins (defaults to the Vercel site).
const CORS_ORIGINS = (env.CORS_ORIGINS || 'https://bingwa-iota.vercel.app')
  .split(',').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean);
const corsAllowed = (origin) =>
  CORS_ORIGINS.includes(origin) ||
  /^https:\/\/bingwa[a-z0-9-]*\.vercel\.app$/.test(origin) || // Vercel preview deployments
  (!IS_PROD && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin));
app.use('/api', (req, res, next) => {
  const origin = req.headers.origin;
  if (origin && corsAllowed(origin)) {
    res.set({
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Max-Age': '86400',
      Vary: 'Origin',
    });
  }
  if (req.method === 'OPTIONS') return res.status(204).end();
  next();
});
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'X-Frame-Options': 'DENY',
  });
  next();
});

// ---------- helpers ----------

/** Accepts 07.., 01.., 7.., 2547.., +2547.. → 2547XXXXXXXX (or null). */
function normalizePhone(input) {
  const digits = String(input || '').replace(/\D/g, '');
  const m = digits.match(/^(?:254|0)?([17]\d{8})$/);
  return m ? '254' + m[1] : null;
}

const maskPhone = (p) => (p ? `0${p.slice(3, 6)} *** ${p.slice(-3)}` : '');

function newRef() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (const b of crypto.randomBytes(7)) s += alphabet[b % alphabet.length];
  return `BD${s}`;
}

function publicOrder(o) {
  return {
    ref: o.ref,
    status: o.status,
    offer: o.offer_label,
    amount: o.amount,
    recipient: maskPhone(o.recipient_phone),
    receipt: o.mpesa_receipt,
    message: o.status === 'failed' ? friendlyFailure(o.result_code, o.result_desc) : undefined,
  };
}

function friendlyFailure(code, desc) {
  const byCode = {
    1: 'Insufficient M-PESA balance.',
    1032: 'You cancelled the M-PESA prompt.',
    1037: 'The M-PESA prompt timed out. Please try again.',
    2001: 'Wrong M-PESA PIN entered.',
  };
  return byCode[code] || desc || 'Payment was not completed.';
}

// Tiny in-memory rate limiter (per key, sliding window).
const hits = new Map();
function rateLimited(key, max, windowMs) {
  const now = Date.now();
  const arr = (hits.get(key) || []).filter((t) => now - t < windowMs);
  arr.push(now);
  hits.set(key, arr);
  return arr.length > max;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, arr] of hits) if (!arr.some((t) => now - t < 15 * 60 * 1000)) hits.delete(k);
}, 5 * 60 * 1000).unref();

/** Applies a payment result to an order, never downgrading a paid/delivered/refunded order. */
async function applyResult(order, { state, receipt, resultCode, resultDesc, phone }) {
  if (['delivered', 'refunded'].includes(order.status)) {
    // Still record the receipt if it was missing.
    return receipt && !order.mpesa_receipt ? db.update(order.ref, { mpesa_receipt: receipt }) : order;
  }
  if (state === 'paid') {
    return db.update(order.ref, {
      status: 'paid',
      mpesa_receipt: receipt || order.mpesa_receipt,
      result_code: resultCode ?? 0,
      result_desc: resultDesc || 'Paid',
      paid_phone: phone || order.paid_phone,
      paid_at: order.paid_at || new Date(),
    });
  }
  if (state === 'failed' && order.status === 'pending') {
    return db.update(order.ref, { status: 'failed', result_code: resultCode, result_desc: resultDesc });
  }
  return order;
}

async function refreshFromProvider(order) {
  if (!order.provider_ref) return order;
  const r = await payhero.checkStatus(order.provider_ref);
  order = await db.update(order.ref, { last_checked_at: new Date() });
  return applyResult(order, { state: r.state, receipt: r.receipt, resultDesc: r.resultDesc });
}

// Serverless hosts have no startup hook, so every handler waits for the DB to be ready.
const ready = db.init().catch((err) => {
  console.error('Database init failed:', err.message);
  throw err;
});
const wrap = (fn) => (req, res, next) => ready.then(() => fn(req, res, next)).catch(next);

// Config check (shows no secret values). Open /api/health to see what is missing.
app.get('/api/health', (req, res) => {
  const checks = {
    payhero_credentials: Boolean(env.PAYHERO_AUTH_TOKEN || (env.PAYHERO_API_USERNAME && env.PAYHERO_API_PASSWORD)),
    payhero_channel_id: Boolean(env.PAYHERO_CHANNEL_ID),
    payhero_mock_mode: payhero.MOCK,
    database: db.kind,
    callback_secret_set: Boolean(env.CALLBACK_SECRET),
    admin_password_set: Boolean(env.ADMIN_PASSWORD),
    public_url: publicUrl(req),
  };
  const problems = [];
  if (!checks.payhero_credentials) problems.push('Set PAYHERO_AUTH_TOKEN (or PAYHERO_API_USERNAME + PAYHERO_API_PASSWORD).');
  if (!checks.payhero_channel_id) problems.push('Set PAYHERO_CHANNEL_ID.');
  if (db.kind === 'memory') problems.push('Set DATABASE_URL: in-memory orders are lost between server instances.');
  if (!checks.admin_password_set) problems.push('Set ADMIN_PASSWORD.');
  if (/localhost/.test(checks.public_url)) problems.push('Set PUBLIC_URL to your live https URL.');
  res.json({ ok: problems.length === 0, checks, problems });
});

// ---------- public API ----------

function offersPayload() {
  return {
    business: { name: BUSINESS.name, shortName: BUSINESS.shortName, support: BUSINESS.support, till: BUSINESS.till },
    categories: CATEGORIES,
    offers: OFFERS.map((o) => ({ ...o, available: isAvailable(o) })),
  };
}

app.get('/api/offers', (req, res) => res.json(offersPayload()));

// Home page with the offers embedded, so it renders without waiting for a second request.
const INDEX_HTML = require('fs').readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8');
app.get(['/', '/index.html'], (req, res) => {
  const json = JSON.stringify(offersPayload()).replace(/</g, '\\u003c');
  const html = (IS_PROD ? INDEX_HTML : require('fs').readFileSync(path.join(__dirname, 'public', 'index.html'), 'utf8'))
    .replace('<!--BOOTSTRAP-->', `<script>window.__BOOT__=${json}</script>`);
  res.set('Cache-Control', 'no-cache').type('html').send(html);
});

app.post('/api/orders', wrap(async (req, res) => {
  const offer = findOffer(req.body.offerId);
  if (!offer) return res.status(400).json({ error: 'Please choose a bundle.' });
  if (!isAvailable(offer)) return res.status(400).json({ error: 'This offer is only available from midnight to 7PM.' });

  const payPhone = normalizePhone(req.body.payPhone);
  if (!payPhone) return res.status(400).json({ error: 'Enter a valid Safaricom number, e.g. 0712 345 678.' });
  const recipientPhone = req.body.recipientPhone ? normalizePhone(req.body.recipientPhone) : payPhone;
  if (!recipientPhone) return res.status(400).json({ error: 'Enter a valid number to receive the bundle.' });

  if (rateLimited(`ip:${req.ip}`, 10, 60_000) || (await db.countRecentPending(payPhone, 90)) >= 2) {
    return res.status(429).json({ error: 'Too many attempts. Please wait a minute and try again.' });
  }

  const label = [offer.title, offer.extra, '·', offer.validity].filter(Boolean).join(' ');
  const order = await db.create({
    ref: newRef(),
    offer_id: offer.id,
    offer_label: label,
    category: offer.cat,
    amount: offer.price,
    pay_phone: payPhone,
    recipient_phone: recipientPhone,
  });

  try {
    const { providerRef, checkoutId } = await payhero.stkPush({
      phone: payPhone,
      amount: offer.price,
      externalRef: order.ref,
      callbackUrl: `${publicUrl(req)}/api/payhero/callback/${CALLBACK_SECRET}`,
    });
    await db.update(order.ref, { provider_ref: providerRef, checkout_id: checkoutId });
  } catch (err) {
    console.error('STK push failed', order.ref, err.message, err.provider || '');
    await db.update(order.ref, { status: 'failed', result_desc: `STK not sent: ${err.message}` });
    return res.status(502).json({ error: 'We could not send the M-PESA prompt. Please try again.' });
  }

  res.status(201).json({ ref: order.ref });
}));

app.get('/api/orders/:ref', wrap(async (req, res) => {
  let order = await db.get(String(req.params.ref).toUpperCase());
  if (!order) return res.status(404).json({ error: 'Order not found.' });

  // If the callback hasn't arrived yet, ask PayHero directly (throttled).
  const age = Date.now() - new Date(order.created_at).getTime();
  const sinceCheck = order.last_checked_at ? Date.now() - new Date(order.last_checked_at).getTime() : Infinity;
  if (order.status === 'pending' && age > 15_000 && sinceCheck > 8_000) {
    try {
      order = await refreshFromProvider(order);
    } catch (err) {
      console.error('Status check failed', order.ref, err.message);
    }
  }
  res.json(publicOrder(order));
}));

// PayHero posts the final result here. The secret in the path keeps strangers out.
app.post('/api/payhero/callback/:secret', wrap(async (req, res) => {
  if (req.params.secret !== CALLBACK_SECRET) return res.status(404).end();
  res.json({ ok: true }); // acknowledge immediately

  const cb = payhero.parseCallback(req.body);
  let order = cb.externalRef ? await db.get(cb.externalRef) : null;
  if (!order) {
    console.warn('Callback for unknown order', JSON.stringify(req.body));
    return;
  }
  if (cb.checkoutId && !order.checkout_id) order = await db.update(order.ref, { checkout_id: cb.checkoutId });

  if (cb.state === 'paid' && cb.amount !== null && cb.amount < order.amount) {
    console.warn('Amount mismatch', order.ref, cb.amount, order.amount);
    await db.update(order.ref, { note: `Amount mismatch: got ${cb.amount}, expected ${order.amount}` });
    return;
  }
  await applyResult(order, cb);
}));

// ---------- admin ----------

function sign(value) {
  return crypto.createHmac('sha256', SESSION_SECRET).update(value).digest('base64url');
}

function readCookie(req, name) {
  const match = (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(name + '='));
  return match ? decodeURIComponent(match.slice(name.length + 1)) : null;
}

// Accepts the session from an Authorization: Bearer header (cross-origin UI) or the cookie (same-origin).
function isAdmin(req) {
  const bearer = (req.headers.authorization || '').match(/^Bearer\s+(\S+)$/i);
  const raw = bearer ? bearer[1] : readCookie(req, 'bd_admin');
  if (!raw) return false;
  const [exp, sig] = raw.split('.');
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  const expected = sign(exp);
  return sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
}

function requireAdmin(req, res, next) {
  if (!isAdmin(req)) return res.status(401).json({ error: 'Not signed in.' });
  next();
}

app.post('/api/admin/login', (req, res) => {
  if (rateLimited(`login:${req.ip}`, 8, 15 * 60_000)) {
    return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
  }
  if (!ADMIN_PASSWORD) return res.status(503).json({ error: 'ADMIN_PASSWORD is not configured.' });
  const a = crypto.createHash('sha256').update(String(req.body.password || '')).digest();
  const b = crypto.createHash('sha256').update(ADMIN_PASSWORD).digest();
  if (!crypto.timingSafeEqual(a, b)) return res.status(401).json({ error: 'Wrong password.' });

  const exp = String(Date.now() + 12 * 3600 * 1000);
  const token = `${exp}.${sign(exp)}`;
  res.setHeader('Set-Cookie',
    `bd_admin=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${12 * 3600}${IS_PROD ? '; Secure' : ''}`);
  res.json({ ok: true, token });
});

app.post('/api/admin/logout', (req, res) => {
  res.setHeader('Set-Cookie', 'bd_admin=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0');
  res.json({ ok: true });
});

app.get('/api/admin/me', (req, res) => res.json({ signedIn: isAdmin(req) }));

app.get('/api/admin/stats', requireAdmin, wrap(async (req, res) => res.json(await db.stats())));

app.get('/api/admin/orders', requireAdmin, wrap(async (req, res) => {
  const limit = Math.min(Number(req.query.limit) || 50, 200);
  const page = Math.max(Number(req.query.page) || 1, 1);
  const q = String(req.query.q || '').trim().slice(0, 40);
  // Let admins search "0712..." even though phones are stored as 2547...
  const phone = normalizePhone(q);
  const result = await db.list({
    status: req.query.status || undefined,
    q: phone || q || undefined,
    limit,
    offset: (page - 1) * limit,
  });
  res.json({ ...result, page, limit });
}));

app.get('/api/admin/orders.csv', requireAdmin, wrap(async (req, res) => {
  const { rows } = await db.list({ status: req.query.status || undefined, limit: 5000 });
  const cols = ['created_at', 'ref', 'status', 'offer_label', 'amount', 'pay_phone', 'recipient_phone',
    'mpesa_receipt', 'result_desc', 'paid_at', 'delivered_at', 'note'];
  const esc = (v) => {
    const s = v instanceof Date ? v.toISOString() : v == null ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', `attachment; filename="orders-${Date.now()}.csv"`);
  res.send([cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n'));
}));

app.post('/api/admin/orders/:ref/recheck', requireAdmin, wrap(async (req, res) => {
  const order = await db.get(req.params.ref);
  if (!order) return res.status(404).json({ error: 'Order not found.' });
  if (!order.provider_ref) return res.status(400).json({ error: 'No PayHero reference — the prompt was never sent.' });
  res.json(await refreshFromProvider(order));
}));

app.post('/api/admin/orders/:ref', requireAdmin, wrap(async (req, res) => {
  const order = await db.get(req.params.ref);
  if (!order) return res.status(404).json({ error: 'Order not found.' });
  const fields = {};
  if (req.body.status !== undefined) {
    if (!STATUSES.includes(req.body.status)) return res.status(400).json({ error: 'Invalid status.' });
    fields.status = req.body.status;
    if (req.body.status === 'delivered') fields.delivered_at = new Date();
    if (req.body.status === 'paid' && !order.paid_at) fields.paid_at = new Date();
  }
  if (req.body.note !== undefined) fields.note = String(req.body.note).slice(0, 500);
  if (req.body.receipt !== undefined) fields.mpesa_receipt = String(req.body.receipt).trim().toUpperCase().slice(0, 20) || null;
  res.json(await db.update(order.ref, fields));
}));

app.get(ADMIN_PATH, (req, res) => res.sendFile(path.join(__dirname, 'public', 'admin.html')));

// ---------- static + errors ----------

app.get('/admin.html', (req, res) => res.status(404).end()); // only reachable via ADMIN_PATH
app.use(express.static(path.join(__dirname, 'public'), { index: false, extensions: [], maxAge: IS_PROD ? '1h' : 0 }));

app.use((err, req, res, next) => {
  console.error(err);
  if (res.headersSent) return;
  res.status(500).json({ error: 'Something went wrong. Please try again.' });
});

module.exports = app;

ready.then(() => {
  app.listen(PORT, () => {
    console.log(`Listening on ${publicUrl()} (db: ${db.kind}${payhero.MOCK ? ', PayHero MOCK mode' : ''})`);
    console.log(`Admin: ${publicUrl()}${ADMIN_PATH}`);
    if (db.kind === 'memory') console.warn('No DATABASE_URL set: orders are kept in memory only.');
    if (!env.ADMIN_PASSWORD && !IS_PROD) console.warn('ADMIN_PASSWORD not set: dev admin password is "admin".');
    if (payhero.MOCK) console.warn('PayHero mock mode: no real M-PESA prompts are sent; orders auto-pay after ~8s.');
    if (!env.CALLBACK_SECRET) console.warn('CALLBACK_SECRET not set: using one derived from your other secrets.');
  });
});
