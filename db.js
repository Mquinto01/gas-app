// db.js — Camada de dados: Postgres (DATABASE_URL) ou arquivo local
// data/db.json quando não há Postgres configurado.
// As duas modalidades expõem a mesma API assíncrona usada pelo server.js.
// Dinheiro sempre em centavos inteiros. Tudo pertence a uma revenda
// (gas_businesses). Todas as tabelas usam o prefixo gas_* para não
// colidir com os outros apps que compartilham o barbearia-db
// (barbearia e lanchonete sem prefixo, segurança sec_*, bolos brf_*).
// Sem senhas ou chaves reais no código.
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'db.json');
const usePg = Boolean(process.env.DATABASE_URL);
let pool = null;
if (usePg) {
  const { Pool } = require('pg');
  pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.DATABASE_URL.includes('localhost') ? false : { rejectUnauthorized: false },
  });
}

function uid(prefix) {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}
function todayStr() { return new Date().toISOString().slice(0, 10); }
function slugify(text) {
  return String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'revenda';
}

const emptyData = () => ({
  gas_businesses: [], gas_products: [], gas_orders: [], gas_order_items: [],
  gas_drivers: [], gas_finance_entries: [], gas_loyalty_stamps: [],
  gas_recurring_plans: [], gas_sessions: [], gas_platform: [],
  gas_coupons: [], gas_gateway_charges: [],
});

let fileData = null;
function loadFile() {
  if (fileData) return fileData;
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    if (fs.existsSync(DATA_FILE)) fileData = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    else fileData = emptyData();
  } catch { fileData = emptyData(); }
  for (const k of Object.keys(emptyData())) if (!Array.isArray(fileData[k])) fileData[k] = [];
  return fileData;
}
function saveFile() {
  if (!usePg) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(DATA_FILE, JSON.stringify(fileData, null, 2));
  }
}

// Colunas que guardam JSON (string no Postgres, objeto no arquivo).
const JSON_COLS = {
  gas_orders: ['address_json', 'wa_notified_json'],
};
function toPgRow(coll, obj) {
  const row = { ...obj };
  for (const c of JSON_COLS[coll] || []) {
    if (row[c] !== undefined && row[c] !== null && typeof row[c] !== 'string') row[c] = JSON.stringify(row[c]);
    if (row[c] === undefined) row[c] = null;
  }
  return row;
}
function fromPgRow(coll, r) {
  if (!r) return null;
  const row = { ...r };
  for (const c of JSON_COLS[coll] || []) {
    if (typeof row[c] === 'string' && row[c]) {
      try { row[c] = JSON.parse(row[c]); } catch { row[c] = c === 'wa_notified_json' ? [] : null; }
    }
    if (row[c] === null || row[c] === undefined) row[c] = (c === 'wa_notified_json') ? [] : null;
  }
  return row;
}

const PG_SCHEMA = `
CREATE TABLE IF NOT EXISTS gas_businesses (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT UNIQUE NOT NULL,
  email TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL DEFAULT '',
  owner_name TEXT DEFAULT '', whatsapp TEXT DEFAULT '',
  description TEXT DEFAULT '', address TEXT DEFAULT '',
  logo_url TEXT DEFAULT '', hero_url TEXT DEFAULT '',
  brand_color TEXT DEFAULT '#dc2626',
  hero_title TEXT DEFAULT '', hero_subtitle TEXT DEFAULT '',
  pix_key_type TEXT DEFAULT '', pix_key TEXT DEFAULT '', pix_holder_name TEXT DEFAULT '',
  delivery_fee_cents INTEGER DEFAULT 0, min_order_cents INTEGER DEFAULT 0,
  status TEXT DEFAULT 'active', approved BOOLEAN DEFAULT TRUE,
  loyalty_active BOOLEAN DEFAULT FALSE, loyalty_goal INTEGER DEFAULT 10,
  loyalty_discount_pct INTEGER DEFAULT 10,
  wa_provider TEXT DEFAULT '', wa_base_url TEXT DEFAULT '', wa_instance TEXT DEFAULT '',
  wa_secret TEXT DEFAULT '', wa_phone_id TEXT DEFAULT '',
  wa_notify_received BOOLEAN DEFAULT TRUE, wa_notify_preparing BOOLEAN DEFAULT TRUE,
  wa_notify_ready BOOLEAN DEFAULT TRUE, wa_notify_out BOOLEAN DEFAULT TRUE,
  wa_notify_done BOOLEAN DEFAULT FALSE, wa_notify_return BOOLEAN DEFAULT TRUE,
  asaas_api_key TEXT DEFAULT '', asaas_env TEXT DEFAULT 'sandbox', asaas_enabled BOOLEAN DEFAULT FALSE,
  mp_access_token TEXT DEFAULT '', mp_enabled BOOLEAN DEFAULT FALSE,
  hours_json TEXT DEFAULT '',
  gas_povo_enabled BOOLEAN DEFAULT TRUE, gas_povo_price_cents INTEGER DEFAULT 0,
  gas_povo_text TEXT DEFAULT '', gas_povo_payment_text TEXT DEFAULT '',
  created_at TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS gas_products (
  id TEXT PRIMARY KEY, business_id TEXT NOT NULL, name TEXT NOT NULL,
  kind TEXT DEFAULT 'outro', description TEXT DEFAULT '',
  price_exchange_cents INTEGER DEFAULT 0, price_full_cents INTEGER DEFAULT 0,
  image_url TEXT DEFAULT '', available BOOLEAN DEFAULT TRUE,
  sort_order INTEGER DEFAULT 0,
  stock_full INTEGER DEFAULT 0, stock_empty INTEGER DEFAULT 0,
  min_stock INTEGER DEFAULT 0, created_at TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS gas_orders (
  id TEXT PRIMARY KEY, business_id TEXT NOT NULL, number INTEGER DEFAULT 0,
  customer_name TEXT NOT NULL, customer_phone TEXT NOT NULL,
  type TEXT DEFAULT 'delivery',
  address_json TEXT DEFAULT '', notes TEXT DEFAULT '',
  subtotal_cents INTEGER DEFAULT 0, delivery_fee_cents INTEGER DEFAULT 0,
  discount_cents INTEGER DEFAULT 0, loyalty_discount_applied BOOLEAN DEFAULT FALSE,
  total_cents INTEGER DEFAULT 0,
  payment_method TEXT DEFAULT 'pix', payment_status TEXT DEFAULT 'pending',
  payment_note TEXT DEFAULT '', receipt_url TEXT DEFAULT '', receipt_mime TEXT DEFAULT '',
  wa_notified_json TEXT DEFAULT '[]',
  coupon_code TEXT DEFAULT '', coupon_id TEXT DEFAULT '',
  status TEXT DEFAULT 'received', driver_id TEXT DEFAULT '',
  driver_token TEXT DEFAULT '',
  scheduled_for TEXT DEFAULT '',
  loyalty_stamp_counted BOOLEAN DEFAULT FALSE, has_gas_povo BOOLEAN DEFAULT FALSE,
  created_at TEXT DEFAULT '', updated_at TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS gas_order_items (
  id TEXT PRIMARY KEY, order_id TEXT NOT NULL, business_id TEXT NOT NULL,
  product_id TEXT DEFAULT '', name TEXT NOT NULL, mode TEXT DEFAULT 'troca', modality TEXT DEFAULT 'comum',
  unit_price_cents INTEGER DEFAULT 0, quantity INTEGER DEFAULT 1,
  line_total_cents INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS gas_drivers (
  id TEXT PRIMARY KEY, business_id TEXT NOT NULL, name TEXT NOT NULL,
  phone TEXT DEFAULT '', vehicle TEXT DEFAULT '', active BOOLEAN DEFAULT TRUE,
  created_at TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS gas_finance_entries (
  id TEXT PRIMARY KEY, business_id TEXT NOT NULL, kind TEXT NOT NULL,
  description TEXT DEFAULT '', category TEXT DEFAULT '', amount_cents INTEGER DEFAULT 0,
  due_date TEXT DEFAULT '', paid BOOLEAN DEFAULT FALSE, order_id TEXT DEFAULT '',
  created_at TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS gas_loyalty_stamps (
  id TEXT PRIMARY KEY, business_id TEXT NOT NULL, customer_phone TEXT NOT NULL,
  stamps INTEGER DEFAULT 0, rewards_earned INTEGER DEFAULT 0,
  updated_at TEXT DEFAULT '',
  UNIQUE (business_id, customer_phone)
);
CREATE TABLE IF NOT EXISTS gas_recurring_plans (
  id TEXT PRIMARY KEY, business_id TEXT NOT NULL,
  customer_name TEXT NOT NULL, customer_phone TEXT NOT NULL,
  address_json TEXT DEFAULT '', product_id TEXT NOT NULL, mode TEXT DEFAULT 'troca',
  quantity INTEGER DEFAULT 1, interval_days INTEGER DEFAULT 30,
  next_date TEXT DEFAULT '', payment_method TEXT DEFAULT 'pix',
  active BOOLEAN DEFAULT TRUE, created_at TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS gas_sessions (
  token TEXT PRIMARY KEY, business_id TEXT DEFAULT '',
  is_master BOOLEAN DEFAULT FALSE, created_at TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS gas_platform (
  id TEXT PRIMARY KEY, master_hash TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS gas_coupons (
  id TEXT PRIMARY KEY, business_id TEXT NOT NULL, code TEXT NOT NULL,
  discount_type TEXT DEFAULT 'percent', percent INTEGER DEFAULT 0,
  value_cents INTEGER DEFAULT 0, min_order_cents INTEGER DEFAULT 0,
  valid_until TEXT DEFAULT '', max_uses_per_customer INTEGER DEFAULT 0,
  active BOOLEAN DEFAULT TRUE, created_at TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS gas_gateway_charges (
  id TEXT PRIMARY KEY, business_id TEXT NOT NULL, gateway TEXT DEFAULT '',
  charge_id TEXT DEFAULT '', ref_kind TEXT DEFAULT 'order', ref_id TEXT DEFAULT '',
  amount_cents INTEGER DEFAULT 0, status TEXT DEFAULT 'pendente',
  qr_code_image TEXT DEFAULT '', pix_copy_paste TEXT DEFAULT '',
  created_at TEXT DEFAULT ''
);
`;

async function initPg() {
  await pool.query(PG_SCHEMA);
  // Migração: colunas adicionadas depois da criação inicial.
  const mig = [
    ['gas_businesses', `approved BOOLEAN DEFAULT TRUE`],
    ['gas_businesses', `brand_color TEXT DEFAULT '#dc2626'`],
    ['gas_businesses', `hero_title TEXT DEFAULT ''`],
    ['gas_businesses', `hero_subtitle TEXT DEFAULT ''`],
    ['gas_businesses', `owner_name TEXT DEFAULT ''`],
    ['gas_businesses', `loyalty_active BOOLEAN DEFAULT FALSE`],
    ['gas_businesses', `loyalty_goal INTEGER DEFAULT 10`],
    ['gas_businesses', `loyalty_discount_pct INTEGER DEFAULT 10`],
    ['gas_businesses', `wa_provider TEXT DEFAULT ''`],
    ['gas_businesses', `wa_base_url TEXT DEFAULT ''`],
    ['gas_businesses', `wa_instance TEXT DEFAULT ''`],
    ['gas_businesses', `wa_secret TEXT DEFAULT ''`],
    ['gas_businesses', `wa_phone_id TEXT DEFAULT ''`],
    ['gas_businesses', `wa_notify_received BOOLEAN DEFAULT TRUE`],
    ['gas_businesses', `wa_notify_preparing BOOLEAN DEFAULT TRUE`],
    ['gas_businesses', `wa_notify_ready BOOLEAN DEFAULT TRUE`],
    ['gas_businesses', `wa_notify_out BOOLEAN DEFAULT TRUE`],
    ['gas_businesses', `wa_notify_done BOOLEAN DEFAULT FALSE`],
    ['gas_businesses', `wa_notify_return BOOLEAN DEFAULT TRUE`],
    ['gas_businesses', `asaas_api_key TEXT DEFAULT ''`],
    ['gas_businesses', `asaas_env TEXT DEFAULT 'sandbox'`],
    ['gas_businesses', `asaas_enabled BOOLEAN DEFAULT FALSE`],
    ['gas_businesses', `mp_access_token TEXT DEFAULT ''`],
    ['gas_businesses', `mp_enabled BOOLEAN DEFAULT FALSE`],
    ['gas_businesses', `hours_json TEXT DEFAULT ''`],
    ['gas_orders', `coupon_code TEXT DEFAULT ''`],
    ['gas_orders', `coupon_id TEXT DEFAULT ''`],
    ['gas_orders', `loyalty_discount_applied BOOLEAN DEFAULT FALSE`],
    ['gas_orders', `driver_id TEXT DEFAULT ''`],
    ['gas_orders', `driver_token TEXT DEFAULT ''`],
    ['gas_orders', `wa_notified_json TEXT DEFAULT '[]'`],
    ['gas_orders', `scheduled_for TEXT DEFAULT ''`],
    ['gas_orders', `receipt_mime TEXT DEFAULT ''`],
    ['gas_orders', `payment_note TEXT DEFAULT ''`],
    ['gas_orders', `discount_cents INTEGER DEFAULT 0`],
    ['gas_orders', `loyalty_stamp_counted BOOLEAN DEFAULT FALSE`],
    ['gas_businesses', `gas_povo_enabled BOOLEAN DEFAULT TRUE`],
    ['gas_businesses', `gas_povo_price_cents INTEGER DEFAULT 0`],
    ['gas_businesses', `gas_povo_text TEXT DEFAULT ''`],
    ['gas_businesses', `gas_povo_payment_text TEXT DEFAULT ''`],
    ['gas_orders', `has_gas_povo BOOLEAN DEFAULT FALSE`],
    ['gas_order_items', `modality TEXT DEFAULT 'comum'`],
  ];
  for (const [table, col] of mig) {
    const name = col.split(' ')[0];
    await pool.query(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${name} ${col.slice(name.length + 1)}`);
  }
}

// Mapa exaustivo de ordenação: CADA coluna usada no ORDER BY precisa
// existir na tabela da coleção (o bug do "column name does not exist"
// no app de segurança veio de um padrão 'name ASC' caindo numa tabela
// sem a coluna name — aqui não há padrão genérico).
const ORDER_BY = {
  gas_businesses: 'created_at ASC',
  gas_products: 'sort_order ASC, name ASC',
  gas_orders: 'created_at DESC',
  gas_order_items: 'order_id ASC',
  gas_drivers: 'name ASC',
  gas_finance_entries: 'due_date DESC, created_at DESC',
  gas_loyalty_stamps: 'stamps DESC, customer_phone ASC',
  gas_recurring_plans: 'next_date ASC',
  gas_sessions: 'created_at DESC',
  gas_platform: 'id ASC',
  gas_coupons: 'code ASC',
  gas_gateway_charges: 'created_at DESC',
};

const store = {
  mode: usePg ? 'postgres' : 'file',
  uid, slugify, todayStr,

  async init() {
    if (usePg) await initPg();
    else loadFile();
  },

  // ----- Revendas -----
  async listBusinesses() {
    if (usePg) { const { rows } = await pool.query('SELECT * FROM gas_businesses ORDER BY created_at'); return rows; }
    return loadFile().gas_businesses;
  },
  async getBusinessById(id) {
    if (usePg) { const { rows } = await pool.query('SELECT * FROM gas_businesses WHERE id=$1', [id]); return rows[0] || null; }
    return loadFile().gas_businesses.find((b) => b.id === id) || null;
  },
  async getBusinessBySlug(slug) {
    if (usePg) { const { rows } = await pool.query('SELECT * FROM gas_businesses WHERE slug=$1', [slug]); return rows[0] || null; }
    return loadFile().gas_businesses.find((b) => b.slug === slug) || null;
  },
  async getBusinessByEmail(email) {
    if (usePg) { const { rows } = await pool.query('SELECT * FROM gas_businesses WHERE lower(email)=lower($1)', [email]); return rows[0] || null; }
    return loadFile().gas_businesses.find((b) => String(b.email).toLowerCase() === String(email).toLowerCase()) || null;
  },
  async createBusiness(b) {
    if (usePg) {
      const r = toPgRow('gas_businesses', b);
      const cols = Object.keys(r);
      await pool.query(`INSERT INTO gas_businesses (${cols.map((c) => `"${c}"`).join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, cols.map((k) => r[k]));
      return b;
    }
    loadFile().gas_businesses.push(b); saveFile(); return b;
  },
  async updateBusiness(id, patch) {
    const cur = await this.getBusinessById(id);
    if (!cur) return null;
    const clean = {};
    for (const [k, v] of Object.entries(patch || {})) if (v !== undefined) clean[k] = v;
    const next = { ...cur, ...clean };
    if (usePg) {
      const keys = Object.keys(clean);
      if (keys.length) {
        const r = toPgRow('gas_businesses', clean);
        const sets = keys.map((k, i) => `"${k}"=$${i + 2}`).join(', ');
        await pool.query(`UPDATE gas_businesses SET ${sets} WHERE id=$1`, [id, ...keys.map((k) => r[k])]);
      }
      return next;
    }
    const d = loadFile(); const i = d.gas_businesses.findIndex((b) => b.id === id);
    if (i >= 0) d.gas_businesses[i] = next; saveFile(); return next;
  },
  // Exclusão total de uma revenda (só o Master): apaga a revenda e
  // TODOS os dados vinculados. Não pode ser desfeita.
  async deleteBusiness(id) {
    const biz = await this.getBusinessById(id);
    if (!biz) return null;
    if (usePg) {
      await pool.query('DELETE FROM gas_order_items WHERE business_id=$1', [id]);
      await pool.query('DELETE FROM gas_orders WHERE business_id=$1', [id]);
      await pool.query('DELETE FROM gas_products WHERE business_id=$1', [id]);
      await pool.query('DELETE FROM gas_drivers WHERE business_id=$1', [id]);
      await pool.query('DELETE FROM gas_finance_entries WHERE business_id=$1', [id]);
      await pool.query('DELETE FROM gas_loyalty_stamps WHERE business_id=$1', [id]);
      await pool.query('DELETE FROM gas_recurring_plans WHERE business_id=$1', [id]);
      await pool.query('DELETE FROM gas_coupons WHERE business_id=$1', [id]);
      await pool.query('DELETE FROM gas_gateway_charges WHERE business_id=$1', [id]);
      await pool.query('DELETE FROM gas_sessions WHERE business_id=$1', [id]);
      await pool.query('DELETE FROM gas_businesses WHERE id=$1', [id]);
      return biz;
    }
    const d = loadFile();
    for (const coll of ['gas_order_items', 'gas_orders', 'gas_products', 'gas_drivers', 'gas_finance_entries', 'gas_loyalty_stamps', 'gas_recurring_plans', 'gas_coupons', 'gas_gateway_charges', 'gas_sessions']) {
      d[coll] = d[coll].filter((x) => x.business_id !== id);
    }
    d.gas_businesses = d.gas_businesses.filter((b) => b.id !== id);
    saveFile();
    return biz;
  },

  // ----- Genérico por coleção -----
  async listSafe(coll, businessId) {
    if (usePg) {
      const order = ORDER_BY[coll] || 'created_at DESC';
      const { rows } = await pool.query(`SELECT * FROM ${coll} WHERE business_id=$1 ORDER BY ${order}`, [businessId]);
      return rows.map((r) => fromPgRow(coll, r));
    }
    return loadFile()[coll].filter((x) => x.business_id === businessId);
  },
  async listAll(coll, businessId) { return this.listSafe(coll, businessId); },
  async get(coll, id) {
    if (usePg) { const { rows } = await pool.query(`SELECT * FROM ${coll} WHERE id=$1`, [id]); return fromPgRow(coll, rows[0]); }
    return loadFile()[coll].find((x) => x.id === id) || null;
  },
  async create(coll, obj) {
    if (usePg) {
      const r = toPgRow(coll, obj);
      const cols = Object.keys(r);
      await pool.query(`INSERT INTO ${coll} (${cols.map((c) => `"${c}"`).join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, cols.map((k) => r[k]));
      return obj;
    }
    loadFile()[coll].push(obj); saveFile(); return obj;
  },
  async update(coll, id, patch) {
    const cur = await this.get(coll, id);
    if (!cur) return null;
    const clean = {};
    for (const [k, v] of Object.entries(patch || {})) if (v !== undefined) clean[k] = v;
    const next = { ...cur, ...clean };
    if (usePg) {
      const keys = Object.keys(clean);
      if (keys.length) {
        const r = toPgRow(coll, clean);
        const sets = keys.map((k, i) => `"${k}"=$${i + 2}`).join(', ');
        await pool.query(`UPDATE ${coll} SET ${sets} WHERE id=$1`, [id, ...keys.map((k) => r[k])]);
      }
      return next;
    }
    const d = loadFile(); const i = d[coll].findIndex((x) => x.id === id);
    if (i >= 0) d[coll][i] = next; saveFile(); return next;
  },
  async remove(coll, id) {
    if (usePg) { await pool.query(`DELETE FROM ${coll} WHERE id=$1`, [id]); return true; }
    const d = loadFile(); d[coll] = d[coll].filter((x) => x.id !== id); saveFile(); return true;
  },

  // ----- Pedidos -----
  async countOrders(businessId) {
    if (usePg) { const { rows } = await pool.query('SELECT COUNT(*)::int AS n FROM gas_orders WHERE business_id=$1', [businessId]); return rows[0].n; }
    return loadFile().gas_orders.filter((o) => o.business_id === businessId).length;
  },
  async paidRevenueCents(businessId) {
    if (usePg) { const { rows } = await pool.query(`SELECT COALESCE(SUM(amount_cents),0)::int AS total FROM gas_finance_entries WHERE business_id=$1 AND kind='income' AND paid=TRUE AND category IN ('Vendas','Vendas — Gás do Povo')`, [businessId]); return rows[0].total; }
    return loadFile().gas_finance_entries.filter((f) => f.business_id === businessId && f.kind === 'income' && f.paid && (f.category === 'Vendas' || f.category === 'Vendas — Gás do Povo'))
      .reduce((s, f) => s + (Number(f.amount_cents) || 0), 0);
  },
  async financeForOrder(orderId) {
    if (usePg) { const { rows } = await pool.query('SELECT * FROM gas_finance_entries WHERE order_id=$1 LIMIT 1', [orderId]); return fromPgRow('gas_finance_entries', rows[0]); }
    return loadFile().gas_finance_entries.find((f) => f.order_id === orderId) || null;
  },
  // Busca um pedido pelo token do link do entregador (sem saber a
  // revenda antes). O token é aleatório e não adivinhável; a busca é
  // por igualdade exata.
  async findOrderByDriverToken(token) {
    if (!token) return null;
    if (usePg) { const { rows } = await pool.query('SELECT * FROM gas_orders WHERE driver_token=$1 LIMIT 1', [token]); return fromPgRow('gas_orders', rows[0]); }
    return loadFile().gas_orders.find((o) => o.driver_token === token) || null;
  },
  async gatewayChargesForRef(businessId, refKind, refId) {
    if (usePg) { const { rows } = await pool.query('SELECT * FROM gas_gateway_charges WHERE business_id=$1 AND ref_kind=$2 AND ref_id=$3 ORDER BY created_at DESC', [businessId, refKind, refId]); return rows; }
    return loadFile().gas_gateway_charges.filter((g) => g.business_id === businessId && g.ref_kind === refKind && g.ref_id === refId);
  },

  // ----- Master / plataforma -----
  async getPlatform() {
    if (usePg) { const { rows } = await pool.query(`SELECT * FROM gas_platform WHERE id='platform'`); return rows[0] || null; }
    return loadFile().gas_platform.find((p) => p.id === 'platform') || null;
  },
  async setMasterHash(hash) {
    if (usePg) {
      await pool.query(`INSERT INTO gas_platform (id, master_hash) VALUES ('platform', $1) ON CONFLICT (id) DO UPDATE SET master_hash=EXCLUDED.master_hash`, [hash]);
      return true;
    }
    const d = loadFile();
    const cur = d.gas_platform.find((p) => p.id === 'platform');
    if (cur) cur.master_hash = hash; else d.gas_platform.push({ id: 'platform', master_hash: hash });
    saveFile(); return true;
  },

  // ----- Sessões (registro de logins; a auth em si usa JWT) -----
  async createSession(token, businessId, isMaster) {
    const obj = { token, business_id: businessId || '', is_master: !!isMaster, created_at: new Date().toISOString() };
    return this.create('gas_sessions', obj);
  },
  async deleteSession(token) {
    if (usePg) { await pool.query('DELETE FROM gas_sessions WHERE token=$1', [token]); return true; }
    const d = loadFile(); d.gas_sessions = d.gas_sessions.filter((s) => s.token !== token); saveFile(); return true;
  },

  // ----- Seed (só se o banco estiver vazio) -----
  // A senha da conta seed vem de DEFAULT_PASSWORD (hash bcrypt). Sem
  // a variável, a conta é criada com login DESABILITADO
  // (password_hash vazio — o login recusa) e o README explica como
  // definir a variável no Render antes do primeiro uso.
  // O estoque da demo nasce COM estoque de propósito: dá para testar
  // o pedido completo sem antes fazer contagem. O dono ainda pode
  // ajustar a contagem em Produtos → Estoque depois.
  async seedIfEmpty(bcrypt) {
    const list = await this.listBusinesses();
    if (list.length) return null;
    const now = new Date().toISOString();
    let hash = '';
    let loginEnabled = false;
    if (process.env.DEFAULT_PASSWORD) {
      hash = await bcrypt.hash(String(process.env.DEFAULT_PASSWORD), 10);
      loginEnabled = true;
    }
    const demo = {
      id: uid('biz'), name: 'Revenda Demo', slug: 'revenda-demo', email: 'demo@revenda.demo',
      password_hash: hash, owner_name: '', whatsapp: '22999990000',
      description: 'Revenda demo para testar o app: botijões P13 e P45 e água mineral 20 L, com entrega e retirada.',
      address: 'Rua do Gás, 123 - Centro',
      logo_url: '', hero_url: '', brand_color: '#dc2626',
      hero_title: 'Seu gás em casa, sem espera', hero_subtitle: 'Peça o botijão pelo app e acompanhe a entrega.',
      pix_key_type: '', pix_key: '', pix_holder_name: '',
      delivery_fee_cents: 500, min_order_cents: 0,
      status: 'active', approved: true,
      loyalty_active: true, loyalty_goal: 10, loyalty_discount_pct: 10,
      gas_povo_enabled: true, gas_povo_price_cents: 0, gas_povo_text: '', gas_povo_payment_text: '',
      created_at: now,
    };
    await this.createBusiness(demo);
    const products = [
      { name: 'Botijão P13', kind: 'p13', description: 'Botijão de gás de cozinha 13 kg — o mais usado em casa.', price_exchange_cents: 11000, price_full_cents: 31000, sort_order: 0, stock_full: 20, stock_empty: 5 },
      { name: 'Botijão P45', kind: 'p45', description: 'Botijão de gás 45 kg — para restaurantes e uso maior.', price_exchange_cents: 32000, price_full_cents: 52000, sort_order: 1, stock_full: 10, stock_empty: 5 },
      { name: 'Água mineral 20 L', kind: 'agua', description: 'Galão de água mineral 20 litros.', price_exchange_cents: 1200, price_full_cents: 3200, sort_order: 2, stock_full: 15, stock_empty: 5 },
    ];
    for (const p of products) {
      await this.create('gas_products', {
        id: uid('prod'), business_id: demo.id, name: p.name, kind: p.kind,
        description: p.description, price_exchange_cents: p.price_exchange_cents,
        price_full_cents: p.price_full_cents, image_url: '', available: true,
        sort_order: p.sort_order, stock_full: p.stock_full, stock_empty: p.stock_empty, min_stock: 0,
        created_at: now,
      });
    }
    return { seeded: [demo.slug], loginEnabled };
  },
};

module.exports = store;
