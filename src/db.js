// Order storage. Uses Postgres when DATABASE_URL is set, otherwise an in-memory
// store (fine for local testing, NOT for production: data is lost on restart).

const STATUSES = ['pending', 'paid', 'delivered', 'failed', 'refunded'];
const FIELDS = [
  'status', 'provider_ref', 'checkout_id', 'mpesa_receipt', 'result_code',
  'result_desc', 'paid_phone', 'note', 'paid_at', 'delivered_at', 'last_checked_at',
];

function pgStore(url) {
  const { Pool } = require('pg');
  const pool = new Pool({
    connectionString: url,
    ssl: /localhost|127\.0\.0\.1/.test(url) ? false : { rejectUnauthorized: false },
  });

  return {
    kind: 'postgres',
    async init() {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS orders (
          ref                 TEXT PRIMARY KEY,
          offer_id            TEXT NOT NULL,
          offer_label         TEXT NOT NULL,
          category            TEXT NOT NULL,
          amount              INTEGER NOT NULL,
          pay_phone           TEXT NOT NULL,
          recipient_phone     TEXT NOT NULL,
          status              TEXT NOT NULL DEFAULT 'pending',
          provider_ref TEXT UNIQUE,
          checkout_id TEXT,
          mpesa_receipt       TEXT,
          result_code         INTEGER,
          result_desc         TEXT,
          paid_phone          TEXT,
          note                TEXT,
          created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
          updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
          paid_at             TIMESTAMPTZ,
          delivered_at        TIMESTAMPTZ,
          last_checked_at     TIMESTAMPTZ
        );
        CREATE INDEX IF NOT EXISTS orders_status_idx ON orders (status, created_at DESC);
        CREATE INDEX IF NOT EXISTS orders_phone_idx ON orders (pay_phone);
        CREATE INDEX IF NOT EXISTS orders_recipient_idx ON orders (recipient_phone);
      `);
    },
    async create(o) {
      const { rows } = await pool.query(
        `INSERT INTO orders (ref, offer_id, offer_label, category, amount, pay_phone, recipient_phone)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [o.ref, o.offer_id, o.offer_label, o.category, o.amount, o.pay_phone, o.recipient_phone]
      );
      return rows[0];
    },
    async get(ref) {
      const { rows } = await pool.query('SELECT * FROM orders WHERE ref = $1', [ref]);
      return rows[0] || null;
    },
    async getByProviderRef(id) {
      const { rows } = await pool.query('SELECT * FROM orders WHERE provider_ref = $1', [id]);
      return rows[0] || null;
    },
    async update(ref, fields) {
      const keys = Object.keys(fields).filter((k) => FIELDS.includes(k));
      if (!keys.length) return this.get(ref);
      const sets = keys.map((k, i) => `${k} = $${i + 2}`).join(', ');
      const { rows } = await pool.query(
        `UPDATE orders SET ${sets}, updated_at = now() WHERE ref = $1 RETURNING *`,
        [ref, ...keys.map((k) => fields[k])]
      );
      return rows[0] || null;
    },
    async countRecentPending(phone, seconds) {
      const { rows } = await pool.query(
        `SELECT count(*)::int AS n FROM orders
         WHERE pay_phone = $1 AND status = 'pending' AND created_at > now() - ($2 || ' seconds')::interval`,
        [phone, String(seconds)]
      );
      return rows[0].n;
    },
    async list({ status, q, limit = 50, offset = 0 }) {
      const where = [];
      const args = [];
      if (status && STATUSES.includes(status)) {
        args.push(status);
        where.push(`status = $${args.length}`);
      }
      if (q) {
        args.push(`%${q}%`);
        const p = `$${args.length}`;
        where.push(`(ref ILIKE ${p} OR pay_phone ILIKE ${p} OR recipient_phone ILIKE ${p} OR mpesa_receipt ILIKE ${p})`);
      }
      const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
      const total = (await pool.query(`SELECT count(*)::int AS n FROM orders ${w}`, args)).rows[0].n;
      args.push(limit, offset);
      const { rows } = await pool.query(
        `SELECT * FROM orders ${w} ORDER BY created_at DESC LIMIT $${args.length - 1} OFFSET $${args.length}`,
        args
      );
      return { rows, total };
    },
    async stats() {
      const { rows } = await pool.query(`
        SELECT
          count(*) FILTER (WHERE status = 'paid')::int AS awaiting_delivery,
          count(*) FILTER (WHERE status = 'pending')::int AS pending,
          count(*) FILTER (WHERE status IN ('paid','delivered')
            AND paid_at >= date_trunc('day', now() AT TIME ZONE 'Africa/Nairobi') AT TIME ZONE 'Africa/Nairobi')::int AS paid_today,
          coalesce(sum(amount) FILTER (WHERE status IN ('paid','delivered')
            AND paid_at >= date_trunc('day', now() AT TIME ZONE 'Africa/Nairobi') AT TIME ZONE 'Africa/Nairobi'), 0)::int AS revenue_today
        FROM orders`);
      return rows[0];
    },
  };
}

function memoryStore() {
  const orders = new Map();
  const now = () => new Date().toISOString();
  const kenyaDay = (d) => new Date(d).toLocaleDateString('en-CA', { timeZone: 'Africa/Nairobi' });

  return {
    kind: 'memory',
    async init() {},
    async create(o) {
      const row = {
        ...o, status: 'pending', provider_ref: null, checkout_id: null, mpesa_receipt: null,
        result_code: null, result_desc: null, paid_phone: null, note: null, created_at: now(),
        updated_at: now(), paid_at: null, delivered_at: null, last_checked_at: null,
      };
      orders.set(o.ref, row);
      return { ...row };
    },
    async get(ref) {
      return orders.has(ref) ? { ...orders.get(ref) } : null;
    },
    async getByProviderRef(id) {
      for (const o of orders.values()) if (o.provider_ref === id) return { ...o };
      return null;
    },
    async update(ref, fields) {
      const o = orders.get(ref);
      if (!o) return null;
      for (const k of Object.keys(fields)) if (FIELDS.includes(k)) o[k] = fields[k] instanceof Date ? fields[k].toISOString() : fields[k];
      o.updated_at = now();
      return { ...o };
    },
    async countRecentPending(phone, seconds) {
      const since = Date.now() - seconds * 1000;
      return [...orders.values()].filter(
        (o) => o.pay_phone === phone && o.status === 'pending' && new Date(o.created_at).getTime() > since
      ).length;
    },
    async list({ status, q, limit = 50, offset = 0 }) {
      const needle = (q || '').toLowerCase();
      const rows = [...orders.values()]
        .filter((o) => !status || o.status === status)
        .filter((o) => !needle || [o.ref, o.pay_phone, o.recipient_phone, o.mpesa_receipt]
          .some((v) => (v || '').toLowerCase().includes(needle)))
        .sort((a, b) => b.created_at.localeCompare(a.created_at));
      return { rows: rows.slice(offset, offset + limit), total: rows.length };
    },
    async stats() {
      const today = kenyaDay(Date.now());
      const all = [...orders.values()];
      const paidToday = all.filter((o) => ['paid', 'delivered'].includes(o.status) && o.paid_at && kenyaDay(o.paid_at) === today);
      return {
        awaiting_delivery: all.filter((o) => o.status === 'paid').length,
        pending: all.filter((o) => o.status === 'pending').length,
        paid_today: paidToday.length,
        revenue_today: paidToday.reduce((s, o) => s + o.amount, 0),
      };
    },
  };
}

const db = process.env.DATABASE_URL ? pgStore(process.env.DATABASE_URL) : memoryStore();
module.exports = { db, STATUSES };
