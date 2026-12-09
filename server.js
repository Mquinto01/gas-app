// server.js — Revendas de gás de cozinha: pedidos de botijões
// (P13/P45) e água 20 L (troca ou completo), entrega e retirada,
// Pix com comprovante, estoque de cheios e vazios, entregadores,
// fidelidade por selos, entregas programadas e financeiro —
// multi-revenda, com QR code do link do cliente na área de
// compartilhamento (gerado no navegador, sem serviço externo).
// Stack: Node + Express, Postgres (DATABASE_URL) ou arquivo local (dev).
// Frontend estático em public/. Sem senhas ou chaves reais no código.
// Pix manual: só a chave Pix com botão copiar — NUNCA gera código
// copia-e-cola. Não há confirmação automática de pagamento: o pedido
// só entra no Financeiro depois que o dono aprova o comprovante Pix
// (ou confirma o pagamento na entrega/retirada).
const express = require('express');
const path = require('path');
const fs = require('fs');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const cors = require('cors');
const store = require('./db');

const app = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret-troque-em-producao';
fs.mkdirSync(path.join(__dirname, 'data'), { recursive: true });

app.use(cors());
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

// Segurança: um erro numa rota async não pode derrubar o processo.
// No Express 4, uma promise rejeitada dentro de um handler async NÃO
// chega ao middleware de erro — vira rejeição não tratada e o Node sai
// (502). Envolve os handlers async para encaminhar o erro ao middleware
// final, que responde 500 em JSON.
const wrapAsync = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
for (const m of ['get', 'post', 'put', 'delete', 'patch']) {
  const orig = app[m].bind(app);
  app[m] = (p, ...handlers) => orig(p, ...handlers.map((h) => (typeof h === 'function' && h.constructor.name === 'AsyncFunction' ? wrapAsync(h) : h)));
}
process.on('unhandledRejection', (err) => console.error('unhandledRejection:', err && err.message ? err.message : err));

// Uploads NÃO vão para o disco: o plano grátis do Render apaga pastas a
// cada reinício/redeploy. O arquivo vai como data URL (base64) para a
// coluna TEXT do banco, que sobrevive a reinícios.
const storage = multer.memoryStorage();
const DATA_MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.pdf': 'application/pdf' };
function fileDataUrl(file) {
  const ext = path.extname(String(file.originalname || '')).toLowerCase();
  const mime = DATA_MIME[ext] || file.mimetype;
  return `data:${mime};base64,${file.buffer.toString('base64')}`;
}
const receiptUpload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ok = /image\/(png|jpeg|webp)|application\/pdf/.test(file.mimetype) || /\.(png|jpe?g|webp|pdf)$/i.test(file.originalname);
    if (ok) return cb(null, true);
    const err = new Error('Envie uma foto, print ou PDF (até 5 MB).'); err.status = 400; cb(err, false);
  },
});
const imageUpload = (maxMB, label) => multer({
  storage,
  limits: { fileSize: maxMB * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ok = /image\/(png|jpeg|webp)/.test(file.mimetype) || /\.(png|jpe?g|webp)$/i.test(file.originalname);
    if (ok) return cb(null, true);
    const err = new Error(`${label}: PNG, JPG ou WebP de até ${maxMB} MB.`); err.status = 400; cb(err, false);
  },
});
const logoUpload = imageUpload(2, 'Logo');
const itemImageUpload = imageUpload(4, 'Foto do produto');

const SUSPENDED_MSG = 'Esta revenda está temporariamente suspensa. Fale com a revenda para regularizar.';
const SUSPENDED_MSG_OWNER = 'Esta revenda está temporariamente suspensa. Fale com o administrador da plataforma para regularizar.';
const PENDING_MSG = 'Esta revenda está aguardando aprovação. Fale com a revenda para saber quando o cadastro será liberado.';
const PENDING_MSG_OWNER = 'Esta revenda está aguardando aprovação. Fale com o administrador da plataforma para liberar o acesso.';
const fmtBRL = (cents) => `R$ ${(Number(cents || 0) / 100).toFixed(2).replace('.', ',')}`;
const DEFAULT_BRAND_COLOR = '#dc2626';

function signToken(biz, role = 'owner') {
  return jwt.sign({ businessId: biz ? biz.id : null, slug: biz ? biz.slug : null, role }, JWT_SECRET, { expiresIn: '30d' });
}
function readToken(req) {
  const h = req.headers.authorization || '';
  return h.startsWith('Bearer ') ? h.slice(7) : null;
}
function verifyToken(req) {
  const token = readToken(req);
  if (!token) return null;
  try { return jwt.verify(token, JWT_SECRET); } catch { return null; }
}
function publicBusiness(b) {
  if (!b) return null;
  const { password_hash, ...rest } = b;
  rest.approved = rest.approved !== false;
  rest.status = rest.status || 'active';
  rest.brand_color = validBrandColor(rest.brand_color) ? rest.brand_color : DEFAULT_BRAND_COLOR;
  return rest;
}
function storefrontBusiness(b) {
  const p = publicBusiness(b);
  p.pixConfigured = Boolean(b.pix_key);
  p.loyalty = publicLoyalty(b);
  return p;
}
function validBrandColor(v) {
  return /^#[0-9a-fA-F]{6}$/.test(String(v || ''));
}
function blockedCheck(biz, res, ownerMsg) {
  if (biz && biz.status === 'blocked') {
    res.status(403).json({ error: ownerMsg ? SUSPENDED_MSG_OWNER : SUSPENDED_MSG });
    return true;
  }
  return false;
}
// Revenda pendente (aguardando aprovação): nada funciona — nem login,
// nem pedidos, nem área do dono. A vitrine ainda carrega para mostrar
// o aviso, como nas suspensas. Revendas antigas, sem o campo, contam
// como aprovadas (approved !== false).
function pendingCheck(biz, res) {
  if (biz && biz.approved === false) {
    res.status(403).json({ error: PENDING_MSG_OWNER });
    return true;
  }
  return false;
}

// ---------- Entregas agendadas ----------
// A data/hora que o cliente digitou é sempre no fuso da revenda
// (America/Sao_Paulo): o servidor no Render roda em UTC, então a
// conversão é explícita. Só aceita dia/horário futuro.
const BIZ_TZ = 'America/Sao_Paulo';
function parseHHMM(raw) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(raw || '').trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}
function saoPauloOffsetMs(date) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: BIZ_TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(date);
  const get = (t) => Number((parts.find((p) => p.type === t) || {}).value || 0);
  const asUTC = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return asUTC - Math.floor(date.getTime() / 1000) * 1000;
}
function saoPauloWallToUtc(dateStr, timeStr) {
  const [y, m, d] = String(dateStr).split('-').map(Number);
  const [hh, mm] = String(timeStr).split(':').map(Number);
  const asUtc = Date.UTC(y, m - 1, d, hh, mm, 0);
  const off1 = saoPauloOffsetMs(new Date(asUtc));
  let utc = asUtc - off1;
  const off2 = saoPauloOffsetMs(new Date(utc));
  if (off2 !== off1) utc = asUtc - off2;
  return new Date(utc);
}
function parseScheduleDate(raw) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(raw || '').trim());
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return String(raw).trim();
}
function validateSchedule(dateRaw, timeRaw, now = new Date()) {
  const date = parseScheduleDate(dateRaw);
  if (!date) return { error: 'Escolha uma data válida para o agendamento.' };
  if (parseHHMM(timeRaw) === null) return { error: 'Escolha um horário válido para o agendamento (HH:MM).' };
  const scheduledFor = saoPauloWallToUtc(date, String(timeRaw).trim());
  if (scheduledFor.getTime() <= now.getTime()) {
    return { error: 'O agendamento precisa ser para um dia/horário futuro.' };
  }
  return { scheduledFor };
}
// "10/12 às 19:00" — data/hora de um ISO (UTC) no relógio de São Paulo.
function fmtScheduled(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: BIZ_TZ, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d);
  const get = (t) => (parts.find((p) => p.type === t) || {}).value || '';
  return `${get('day')}/${get('month')} às ${get('hour')}:${get('minute')}`;
}

// Auth do dono: token JWT owner. Token master não vale aqui, e
// revenda bloqueada ou pendente não opera (nem leitura nem escrita).
async function authOwner(req, res, next) {
  const d = verifyToken(req);
  if (!d) return res.status(401).json({ error: 'Faça login para continuar.' });
  if (d.role !== 'owner' || !d.businessId) return res.status(403).json({ error: 'Acesso negado.' });
  const biz = await store.getBusinessById(d.businessId);
  if (!biz) return res.status(404).json({ error: 'Revenda não encontrada.' });
  if (pendingCheck(biz, res)) return;
  if (blockedCheck(biz, res, true)) return;
  req.auth = d; req.business = biz;
  next();
}
function authMaster(req, res, next) {
  const d = verifyToken(req);
  if (!d) return res.status(403).json({ error: 'Acesso negado.' });
  if (d.role !== 'master') return res.status(403).json({ error: 'Acesso negado.' });
  req.auth = d;
  next();
}

// ---------- Fidelidade por selos ----------
// Regras: só o pedido CONCLUÍDO (status 'done') soma 1 selo para o
// WhatsApp do cliente, naquela revenda. Pedido cancelado não soma.
// Quando o cliente completa N selos, o PRÓXIMO pedido ganha o desconto
// (%) automaticamente e os selos zeram. Pedido concluído com o programa
// desativado não soma — nem retroativamente quando reativado.
// Isolamento: selos são por (revenda, WhatsApp).
function publicLoyalty(biz) {
  const active = biz.loyalty_active === true;
  const goal = Math.max(2, Math.min(100, Number(biz.loyalty_goal) || 10));
  const pct = Math.max(1, Math.min(90, Number(biz.loyalty_discount_pct) || 10));
  return {
    active, goal, discount_pct: pct,
    label: active ? `${pct}% de desconto a cada ${goal} pedidos` : '',
  };
}
async function getLoyaltyRow(businessId, phone) {
  const all = await store.listSafe('gas_loyalty_stamps', businessId);
  return all.find((r) => r.customer_phone === String(phone).trim()) || null;
}
async function awardLoyaltyStamp(biz, order) {
  const program = publicLoyalty(biz);
  if (!program.active) return null;
  const phone = String(order.customer_phone || '').trim();
  if (!phone) return null;
  const now = new Date().toISOString();
  let row = await getLoyaltyRow(biz.id, phone);
  if (!row) {
    row = {
      id: store.uid('loy'), business_id: biz.id, customer_phone: phone,
      stamps: 0, rewards_earned: 0, updated_at: now,
    };
    await store.create('gas_loyalty_stamps', row);
  }
  const stamps = Number(row.stamps || 0) + 1;
  await store.update('gas_loyalty_stamps', row.id, { stamps, updated_at: now });
  return { stamps };
}

// Lança a receita de um pedido pago UMA única vez (por orderId).
async function recordOrderRevenue(order) {
  const existing = await store.financeForOrder(order.id);
  if (existing) return existing;
  return store.create('gas_finance_entries', {
    id: store.uid('fin'), business_id: order.business_id, kind: 'income',
    description: `Pedido #${order.number} — ${order.customer_name}`,
    category: 'Vendas', amount_cents: Number(order.total_cents) || 0,
    due_date: store.todayStr(), paid: true, order_id: order.id,
    created_at: new Date().toISOString(),
  });
}

// Baixa do estoque na entrega (só na primeira conclusão do pedido):
// cada botijão entregue sai dos cheios; na troca, o vazio do cliente
// volta para os vazios. No completo (vasilhame novo), nenhum vazio volta.
async function applyStockOnDelivery(order, items) {
  for (const it of items) {
    if (!it.product_id) continue;
    const product = await store.get('gas_products', it.product_id);
    if (!product || product.business_id !== order.business_id) continue;
    const qty = Number(it.quantity) || 0;
    const full = Math.max(0, Number(product.stock_full || 0) - qty);
    const empty = it.mode === 'troca'
      ? Number(product.stock_empty || 0) + qty
      : Number(product.stock_empty || 0);
    await store.update('gas_products', product.id, { stock_full: full, stock_empty: empty });
  }
}

// ---------- Saúde / público ----------
app.get('/api/health', (_req, res) => res.json({ ok: true, mode: store.mode }));

app.get('/api/public/revendas', async (_req, res) => {
  const list = await store.listBusinesses();
  res.json({ revendas: list.filter((b) => b.status !== 'blocked' && b.approved !== false).map((b) => ({
    name: b.name, slug: b.slug, description: b.description || '',
    logo_url: b.logo_url || '', brand_color: validBrandColor(b.brand_color) ? b.brand_color : DEFAULT_BRAND_COLOR,
    address: b.address || '',
  })) });
});

app.get('/api/public/storefront/:slug?', async (req, res) => {
  const slug = req.params.slug || req.query.slug;
  if (!slug) return res.status(400).json({ error: 'Informe a revenda.' });
  const biz = await store.getBusinessBySlug(String(slug));
  if (!biz) return res.status(404).json({ error: 'Revenda não encontrada.' });
  const business = storefrontBusiness(biz);
  if (biz.status === 'blocked') {
    return res.json({ business, suspended: true, pending: false, products: [] });
  }
  if (biz.approved === false) {
    return res.json({ business, suspended: false, pending: true, products: [] });
  }
  const products = await store.listSafe('gas_products', biz.id);
  res.json({ business, suspended: false, pending: false, products });
});

// ---------- Pedido do cliente ----------
// Preços sempre recalculados no servidor (troca ou completo, por
// produto). O desconto de fidelidade é automático: se o cliente já
// completou a cartela, o desconto (%) sai do subtotal e os selos zeram.
// O estoque é conferido na criação: sem botijões cheios suficientes,
// o pedido é recusado com erro honesto.
app.post('/api/public/orders', async (req, res) => {
  const { slug, customerName, customerPhone, type, address, notes, items, paymentMethod } = req.body;
  const biz = slug ? await store.getBusinessBySlug(String(slug)) : null;
  if (!biz) return res.status(404).json({ error: 'Revenda não encontrada.' });
  if (blockedCheck(biz, res)) return;
  if (pendingCheck(biz, res)) return;
  const wantsSchedule = String(req.body.scheduleDate || '').trim() !== '' || String(req.body.scheduleTime || '').trim() !== '';
  let scheduledForIso = '';
  if (wantsSchedule) {
    const sched = validateSchedule(req.body.scheduleDate, req.body.scheduleTime);
    if (sched.error) return res.status(400).json({ error: sched.error });
    scheduledForIso = sched.scheduledFor.toISOString();
  }
  if (!customerName || !customerPhone) return res.status(400).json({ error: 'Informe nome e WhatsApp.' });
  const orderType = type === 'pickup' ? 'pickup' : 'delivery';
  if (orderType === 'delivery' && (!address || !String(address.street || '').trim() || !String(address.number || '').trim())) {
    return res.status(400).json({ error: 'Informe o endereço de entrega (rua e número).' });
  }
  if (!Array.isArray(items) || !items.length) return res.status(400).json({ error: 'O carrinho está vazio.' });
  if (items.length > 10) return res.status(400).json({ error: 'No máximo 10 itens por pedido.' });
  const payMethod = ['pix', 'dinheiro', 'cartao', 'na_entrega'].includes(paymentMethod) ? paymentMethod : 'pix';
  if (payMethod === 'pix' && !biz.pix_key) {
    return res.status(400).json({ error: 'Esta revenda ainda não cadastrou a conta Pix. Escolha outro pagamento ou fale com a revenda.' });
  }

  const products = await store.listSafe('gas_products', biz.id);
  const productById = Object.fromEntries(products.map((p) => [p.id, p]));
  let subtotal = 0;
  const lines = [];
  const qtyByProduct = {};
  for (const it of items) {
    const qtyRaw = parseInt(it.qty ?? it.quantity, 10);
    if (Number.isNaN(qtyRaw) || qtyRaw < 1 || qtyRaw > 20) {
      return res.status(400).json({ error: 'Quantidade inválida — de 1 a 20 por item.' });
    }
    const qty = qtyRaw;
    const product = productById[it.productId || it.product_id];
    if (!product) return res.status(400).json({ error: 'Um produto do carrinho não existe mais nesta revenda.' });
    if (product.available === false) return res.status(409).json({ error: `O produto "${product.name}" está indisponível no momento.` });
    const mode = it.mode === 'completo' ? 'completo' : 'troca';
    const unit = mode === 'completo' ? Number(product.price_full_cents) : Number(product.price_exchange_cents);
    qtyByProduct[product.id] = (qtyByProduct[product.id] || 0) + qty;
    const lineTotal = unit * qty;
    subtotal += lineTotal;
    lines.push({ productId: product.id, name: product.name, mode, qty, unit, lineTotal });
  }
  // Estoque conferido pelo TOTAL por produto (não por linha): duas linhas
  // do mesmo produto não podem somar mais do que os cheios disponíveis.
  for (const [productId, totalQty] of Object.entries(qtyByProduct)) {
    const product = productById[productId];
    if (Number(product.stock_full || 0) < totalQty) {
      return res.status(409).json({ error: `Estoque insuficiente de "${product.name}" (restam ${Number(product.stock_full || 0)} cheios). Fale com a revenda.` });
    }
  }
  if (Number(biz.min_order_cents || 0) > 0 && subtotal < Number(biz.min_order_cents)) {
    return res.status(400).json({ error: `Pedido mínimo de ${fmtBRL(biz.min_order_cents)} (sem a taxa de entrega).` });
  }
  // Fidelidade: cartela completa = desconto automático neste pedido.
  let discountCents = 0;
  let loyaltyApplied = false;
  let loyaltyRow = null;
  const program = publicLoyalty(biz);
  if (program.active) {
    loyaltyRow = await getLoyaltyRow(biz.id, String(customerPhone).trim());
    if (loyaltyRow && Number(loyaltyRow.stamps || 0) >= program.goal) {
      discountCents = Math.floor(subtotal * (program.discount_pct / 100));
      loyaltyApplied = discountCents > 0;
    }
  }
  const deliveryFee = orderType === 'delivery' ? Number(biz.delivery_fee_cents || 0) : 0;
  const total = subtotal - discountCents + deliveryFee;
  const number = (await store.countOrders(biz.id)) + 1;
  const now = new Date().toISOString();
  const order = {
    id: store.uid('ord'), business_id: biz.id, number,
    customer_name: String(customerName).trim(), customer_phone: String(customerPhone).trim(),
    type: orderType,
    address_json: orderType === 'delivery' ? {
      street: String(address.street || ''), number: String(address.number || ''),
      complement: String(address.complement || ''), neighborhood: String(address.neighborhood || ''),
      reference: String(address.reference || ''),
    } : null,
    notes: String(notes || ''), subtotal_cents: subtotal, delivery_fee_cents: deliveryFee,
    discount_cents: discountCents, loyalty_discount_applied: loyaltyApplied,
    total_cents: total, payment_method: payMethod, payment_status: 'pending',
    payment_note: '', receipt_url: '', receipt_mime: '',
    wa_notified_json: [], status: 'received', driver_id: '',
    scheduled_for: scheduledForIso,
    created_at: now, updated_at: now,
  };
  await store.create('gas_orders', order);
  for (const l of lines) {
    await store.create('gas_order_items', {
      id: store.uid('oi'), order_id: order.id, business_id: biz.id,
      product_id: l.productId, name: l.name, mode: l.mode,
      unit_price_cents: l.unit, quantity: l.qty, line_total_cents: l.lineTotal,
    });
  }
  // Cartela usada: zera os selos e conta o prêmio ganho (uma única vez).
  if (loyaltyApplied && loyaltyRow) {
    await store.update('gas_loyalty_stamps', loyaltyRow.id, {
      stamps: 0, rewards_earned: Number(loyaltyRow.rewards_earned || 0) + 1, updated_at: now,
    });
  }
  res.status(201).json({
    order,
    pix: payMethod === 'pix' ? { key: biz.pix_key, type: biz.pix_key_type, holder: biz.pix_holder_name, amount_cents: total } : null,
    loyaltyApplied,
  });
});

app.get('/api/public/my-orders', async (req, res) => {
  const { slug, phone } = req.query;
  const biz = slug ? await store.getBusinessBySlug(String(slug)) : null;
  if (!biz) return res.status(404).json({ error: 'Revenda não encontrada.' });
  if (!phone) return res.status(400).json({ error: 'Informe o WhatsApp.' });
  const all = await store.listSafe('gas_orders', biz.id);
  const mine = all.filter((o) => o.customer_phone === String(phone).trim());
  const items = await store.listSafe('gas_order_items', biz.id);
  const byOrder = {};
  for (const it of items) (byOrder[it.order_id] = byOrder[it.order_id] || []).push(it);
  const program = publicLoyalty(biz);
  const row = await getLoyaltyRow(biz.id, String(phone).trim());
  const stamps = row ? Number(row.stamps || 0) : 0;
  const loyalty = {
    ...program,
    stamps,
    remaining: program.active ? Math.max(0, program.goal - stamps) : 0,
    rewards_earned: row ? Number(row.rewards_earned || 0) : 0,
  };
  const plans = (await store.listSafe('gas_recurring_plans', biz.id))
    .filter((p) => p.customer_phone === String(phone).trim());
  const products = await store.listSafe('gas_products', biz.id);
  res.json({
    orders: mine.map((o) => ({ ...o, items: byOrder[o.id] || [] })),
    loyalty, plans,
    products: products.map((p) => ({ id: p.id, name: p.name, kind: p.kind })),
  });
});

app.post('/api/public/orders/:id/receipt', receiptUpload.single('comprovante'), async (req, res) => {
  const order = await store.get('gas_orders', req.params.id);
  if (!order) return res.status(404).json({ error: 'Pedido não encontrado.' });
  const biz = await store.getBusinessById(order.business_id);
  if (blockedCheck(biz, res)) return;
  if (pendingCheck(biz, res)) return;
  if (order.payment_method !== 'pix') return res.status(400).json({ error: 'Este pedido não é pago por Pix — não precisa de comprovante.' });
  if (!req.file) return res.status(400).json({ error: 'Anexe o comprovante (foto, print ou PDF de até 5 MB).' });
  const updated = await store.update('gas_orders', order.id, {
    receipt_url: fileDataUrl(req.file),
    receipt_mime: req.file.mimetype || '',
    payment_status: 'receipt_sent',
    payment_note: '',
    updated_at: new Date().toISOString(),
  });
  res.json({ order: updated, message: 'Comprovante enviado — aguardando a conferência da revenda.' });
});

// ---------- Entrega programada (cliente) ----------
app.post('/api/public/recurring-plans', async (req, res) => {
  const { slug, customerName, customerPhone, address, productId, mode, quantity, intervalDays, nextDate, paymentMethod } = req.body;
  const biz = slug ? await store.getBusinessBySlug(String(slug)) : null;
  if (!biz) return res.status(404).json({ error: 'Revenda não encontrada.' });
  if (blockedCheck(biz, res)) return;
  if (pendingCheck(biz, res)) return;
  if (!customerName || !customerPhone) return res.status(400).json({ error: 'Informe nome e WhatsApp.' });
  const product = productId ? (await store.listSafe('gas_products', biz.id)).find((p) => p.id === productId) : null;
  if (!product) return res.status(404).json({ error: 'Produto não encontrado.' });
  if (product.available === false) return res.status(409).json({ error: `O produto "${product.name}" está indisponível no momento.` });
  const interval = parseInt(intervalDays, 10);
  if (Number.isNaN(interval) || interval < 1 || interval > 365) return res.status(400).json({ error: 'O intervalo precisa ser de 1 a 365 dias.' });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(nextDate || ''))) return res.status(400).json({ error: 'Informe a data da próxima entrega (AAAA-MM-DD).' });
  const plan = {
    id: store.uid('rec'), business_id: biz.id,
    customer_name: String(customerName).trim(), customer_phone: String(customerPhone).trim(),
    address_json: address || null,
    product_id: product.id, mode: mode === 'completo' ? 'completo' : 'troca',
    quantity: Math.max(1, Math.min(20, parseInt(quantity, 10) || 1)),
    interval_days: interval, next_date: String(nextDate),
    payment_method: ['pix', 'dinheiro', 'cartao', 'na_entrega'].includes(paymentMethod) ? paymentMethod : 'pix',
    active: true, created_at: new Date().toISOString(),
  };
  await store.create('gas_recurring_plans', plan);
  res.status(201).json({ plan });
});

// ---------- Conta da revenda ----------
app.post('/api/businesses/register', async (req, res) => {
  const { name, email, password } = req.body;
  if (!name || !email || !password) return res.status(400).json({ error: 'Informe nome da revenda, e-mail e senha.' });
  if (String(password).length < 6) return res.status(400).json({ error: 'A senha precisa ter ao menos 6 caracteres.' });
  if (await store.getBusinessByEmail(email)) return res.status(409).json({ error: 'Já existe uma revenda com esse e-mail.' });
  let slug = store.slugify(name);
  if (await store.getBusinessBySlug(slug)) slug = `${slug}-${Math.random().toString(36).slice(2, 6)}`;
  const hash = await bcrypt.hash(String(password), 10);
  const biz = {
    id: store.uid('biz'), name: String(name).trim(), slug, email: String(email).trim(),
    password_hash: hash, owner_name: '', whatsapp: '', description: '', address: '',
    logo_url: '', hero_url: '', brand_color: DEFAULT_BRAND_COLOR,
    hero_title: '', hero_subtitle: '',
    pix_key_type: '', pix_key: '', pix_holder_name: '',
    delivery_fee_cents: 0, min_order_cents: 0,
    status: 'active', approved: false,
    loyalty_active: false, loyalty_goal: 10, loyalty_discount_pct: 10,
    created_at: new Date().toISOString(),
  };
  await store.createBusiness(biz);
  // Revenda nova nasce PENDENTE: não entra na área da revenda — vê a
  // página do cliente com o aviso de aguardando aprovação. O login só
  // é liberado depois que o Master aprova.
  res.status(201).json({ business: publicBusiness(biz), pending: true, clientLink: `#pedir-${slug}` });
});

app.post('/api/businesses/login', async (req, res) => {
  const { email, password } = req.body;
  const biz = await store.getBusinessByEmail(String(email || ''));
  if (!biz || !biz.password_hash) return res.status(401).json({ error: 'E-mail ou senha inválidos.' });
  const ok = await bcrypt.compare(String(password || ''), biz.password_hash);
  if (!ok) return res.status(401).json({ error: 'E-mail ou senha inválidos.' });
  if (biz.approved === false) return res.status(403).json({ error: PENDING_MSG_OWNER });
  if (biz.status === 'blocked') return res.status(403).json({ error: SUSPENDED_MSG_OWNER });
  const token = signToken(biz, 'owner');
  await store.createSession(token, biz.id, false);
  res.json({ business: publicBusiness(biz), token });
});

app.post('/api/businesses/logout', async (req, res) => {
  const token = readToken(req);
  if (token) await store.deleteSession(token).catch(() => {});
  res.json({ ok: true });
});

app.post('/api/businesses/change-password', authOwner, async (req, res) => {
  const { currentPassword, newPassword } = req.body;
  if (!newPassword || String(newPassword).length < 6) return res.status(400).json({ error: 'A nova senha precisa ter ao menos 6 caracteres.' });
  const ok = await bcrypt.compare(String(currentPassword || ''), req.business.password_hash);
  if (!ok) return res.status(401).json({ error: 'Senha atual incorreta.' });
  await store.updateBusiness(req.business.id, { password_hash: await bcrypt.hash(String(newPassword), 10) });
  res.json({ ok: true });
});

// ---------- Área do dono (autenticada, JWT owner) ----------
app.get('/api/owner/profile', authOwner, async (req, res) => {
  res.json({ business: publicBusiness(req.business) });
});

app.post('/api/owner/profile', authOwner, async (req, res) => {
  const patch = {};
  const strFields = ['name', 'owner_name', 'whatsapp', 'description', 'address', 'hero_title', 'hero_subtitle', 'pix_key_type', 'pix_key', 'pix_holder_name'];
  for (const f of strFields) if (req.body[f] !== undefined) patch[f] = String(req.body[f] || '').trim();
  if (req.body.brand_color !== undefined) {
    const c = String(req.body.brand_color || '').trim();
    if (c && !validBrandColor(c)) return res.status(400).json({ error: 'Cor inválida — use o formato #RRGGBB (ex.: #dc2626).' });
    patch.brand_color = c || DEFAULT_BRAND_COLOR;
  }
  const intFields = ['delivery_fee_cents', 'min_order_cents'];
  for (const f of intFields) {
    if (req.body[f] !== undefined) patch[f] = Math.max(0, parseInt(req.body[f], 10) || 0);
  }
  if (req.body.loyalty_active !== undefined) patch.loyalty_active = req.body.loyalty_active === true || req.body.loyalty_active === 'true';
  if (req.body.loyalty_goal !== undefined) {
    const g = parseInt(req.body.loyalty_goal, 10);
    if (Number.isNaN(g) || g < 2 || g > 100) return res.status(400).json({ error: 'A cartela precisa ter de 2 a 100 selos.' });
    patch.loyalty_goal = g;
  }
  if (req.body.loyalty_discount_pct !== undefined) {
    const p = parseInt(req.body.loyalty_discount_pct, 10);
    if (Number.isNaN(p) || p < 1 || p > 90) return res.status(400).json({ error: 'O desconto de fidelidade precisa ser de 1 a 90%.' });
    patch.loyalty_discount_pct = p;
  }
  if (patch.name !== undefined && !patch.name) return res.status(400).json({ error: 'O nome da revenda não pode ficar vazio.' });
  if (patch.email !== undefined) delete patch.email; // e-mail não troca por aqui.
  const updated = await store.updateBusiness(req.business.id, patch);
  res.json({ business: publicBusiness(updated) });
});

app.post('/api/owner/logo', authOwner, logoUpload.single('logo'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Envie uma logo PNG, JPG ou WebP de até 2 MB.' });
  const updated = await store.updateBusiness(req.business.id, { logo_url: fileDataUrl(req.file) });
  res.json({ business: publicBusiness(updated) });
});
app.delete('/api/owner/logo', authOwner, async (req, res) => {
  const updated = await store.updateBusiness(req.business.id, { logo_url: '' });
  res.json({ business: publicBusiness(updated) });
});

// ---------- Produtos (dono) ----------
const PRODUCT_KINDS = ['p13', 'p45', 'agua', 'outro'];
app.get('/api/owner/products', authOwner, async (req, res) => {
  res.json({ products: await store.listSafe('gas_products', req.business.id) });
});
app.post('/api/owner/products', authOwner, async (req, res) => {
  const { name, kind, description, priceExchangeCents, priceFullCents } = req.body;
  if (!String(name || '').trim()) return res.status(400).json({ error: 'Informe o nome do produto.' });
  if (kind !== undefined && !PRODUCT_KINDS.includes(kind)) return res.status(400).json({ error: 'Tipo inválido (p13, p45, agua ou outro).' });
  const ex = parseInt(priceExchangeCents, 10);
  const full = parseInt(priceFullCents, 10);
  if (Number.isNaN(ex) || ex < 0 || Number.isNaN(full) || full < 0) return res.status(400).json({ error: 'Preços inválidos (em centavos).' });
  const products = await store.listSafe('gas_products', req.business.id);
  const product = {
    id: store.uid('prod'), business_id: req.business.id,
    name: String(name).trim(), kind: kind || 'outro',
    description: String(description || '').trim(),
    price_exchange_cents: ex, price_full_cents: full,
    image_url: '', available: req.body.available !== false,
    sort_order: products.length,
    stock_full: 0, stock_empty: 0, min_stock: 0,
    created_at: new Date().toISOString(),
  };
  await store.create('gas_products', product);
  res.status(201).json({ product });
});
app.put('/api/owner/products/:id', authOwner, async (req, res) => {
  const cur = await store.get('gas_products', req.params.id);
  if (!cur || cur.business_id !== req.business.id) return res.status(404).json({ error: 'Produto não encontrado.' });
  const patch = {};
  if (req.body.name !== undefined) {
    if (!String(req.body.name).trim()) return res.status(400).json({ error: 'O nome não pode ficar vazio.' });
    patch.name = String(req.body.name).trim();
  }
  if (req.body.kind !== undefined) {
    if (!PRODUCT_KINDS.includes(req.body.kind)) return res.status(400).json({ error: 'Tipo inválido (p13, p45, agua ou outro).' });
    patch.kind = req.body.kind;
  }
  if (req.body.description !== undefined) patch.description = String(req.body.description || '').trim();
  for (const [field, col] of [['priceExchangeCents', 'price_exchange_cents'], ['priceFullCents', 'price_full_cents']]) {
    if (req.body[field] !== undefined) {
      const v = parseInt(req.body[field], 10);
      if (Number.isNaN(v) || v < 0) return res.status(400).json({ error: 'Preço inválido (em centavos).' });
      patch[col] = v;
    }
  }
  if (req.body.available !== undefined) patch.available = req.body.available === true || req.body.available === 'true';
  if (req.body.sortOrder !== undefined) patch.sort_order = parseInt(req.body.sortOrder, 10) || 0;
  if (req.body.minStock !== undefined) patch.min_stock = Math.max(0, parseInt(req.body.minStock, 10) || 0);
  res.json({ product: await store.update('gas_products', cur.id, patch) });
});
app.delete('/api/owner/products/:id', authOwner, async (req, res) => {
  const cur = await store.get('gas_products', req.params.id);
  if (!cur || cur.business_id !== req.business.id) return res.status(404).json({ error: 'Produto não encontrado.' });
  await store.remove('gas_products', cur.id);
  res.json({ ok: true });
});
app.post('/api/owner/products/:id/image', authOwner, itemImageUpload.single('image'), async (req, res) => {
  const cur = await store.get('gas_products', req.params.id);
  if (!cur || cur.business_id !== req.business.id) return res.status(404).json({ error: 'Produto não encontrado.' });
  if (!req.file) return res.status(400).json({ error: 'Envie uma foto PNG, JPG ou WebP de até 4 MB.' });
  res.json({ product: await store.update('gas_products', cur.id, { image_url: fileDataUrl(req.file) }) });
});
app.delete('/api/owner/products/:id/image', authOwner, async (req, res) => {
  const cur = await store.get('gas_products', req.params.id);
  if (!cur || cur.business_id !== req.business.id) return res.status(404).json({ error: 'Produto não encontrado.' });
  res.json({ product: await store.update('gas_products', cur.id, { image_url: '' }) });
});

// Contagem de estoque: define cheios e vazios de um produto (a primeira
// contagem da revenda é feita aqui — o seed nasce zerado de propósito).
app.post('/api/owner/products/:id/stock', authOwner, async (req, res) => {
  const cur = await store.get('gas_products', req.params.id);
  if (!cur || cur.business_id !== req.business.id) return res.status(404).json({ error: 'Produto não encontrado.' });
  const patch = {};
  if (req.body.stockFull !== undefined) {
    const v = parseInt(req.body.stockFull, 10);
    if (Number.isNaN(v) || v < 0) return res.status(400).json({ error: 'Quantidade de cheios inválida.' });
    patch.stock_full = v;
  }
  if (req.body.stockEmpty !== undefined) {
    const v = parseInt(req.body.stockEmpty, 10);
    if (Number.isNaN(v) || v < 0) return res.status(400).json({ error: 'Quantidade de vazios inválida.' });
    patch.stock_empty = v;
  }
  if (req.body.minStock !== undefined) patch.min_stock = Math.max(0, parseInt(req.body.minStock, 10) || 0);
  res.json({ product: await store.update('gas_products', cur.id, patch) });
});

// ---------- Entregadores (dono) ----------
app.get('/api/owner/drivers', authOwner, async (req, res) => {
  const drivers = await store.listSafe('gas_drivers', req.business.id);
  const orders = await store.listSafe('gas_orders', req.business.id);
  const doneByDriver = {};
  for (const o of orders) {
    if (o.status === 'done' && o.driver_id) doneByDriver[o.driver_id] = (doneByDriver[o.driver_id] || 0) + 1;
  }
  res.json({ drivers: drivers.map((d) => ({ ...d, deliveries_done: doneByDriver[d.id] || 0 })) });
});
app.post('/api/owner/drivers', authOwner, async (req, res) => {
  if (!String(req.body.name || '').trim()) return res.status(400).json({ error: 'Informe o nome do entregador.' });
  const driver = {
    id: store.uid('drv'), business_id: req.business.id,
    name: String(req.body.name).trim(), phone: String(req.body.phone || '').trim(),
    vehicle: String(req.body.vehicle || '').trim(), active: true,
    created_at: new Date().toISOString(),
  };
  await store.create('gas_drivers', driver);
  res.status(201).json({ driver });
});
app.put('/api/owner/drivers/:id', authOwner, async (req, res) => {
  const cur = await store.get('gas_drivers', req.params.id);
  if (!cur || cur.business_id !== req.business.id) return res.status(404).json({ error: 'Entregador não encontrado.' });
  const patch = {};
  if (req.body.name !== undefined) {
    if (!String(req.body.name).trim()) return res.status(400).json({ error: 'O nome não pode ficar vazio.' });
    patch.name = String(req.body.name).trim();
  }
  if (req.body.phone !== undefined) patch.phone = String(req.body.phone || '').trim();
  if (req.body.vehicle !== undefined) patch.vehicle = String(req.body.vehicle || '').trim();
  if (req.body.active !== undefined) patch.active = req.body.active === true || req.body.active === 'true';
  res.json({ driver: await store.update('gas_drivers', cur.id, patch) });
});
app.delete('/api/owner/drivers/:id', authOwner, async (req, res) => {
  const cur = await store.get('gas_drivers', req.params.id);
  if (!cur || cur.business_id !== req.business.id) return res.status(404).json({ error: 'Entregador não encontrado.' });
  await store.remove('gas_drivers', cur.id);
  res.json({ ok: true });
});

// ---------- Pedidos (dono) ----------
// Fluxo: delivery Recebido → Em preparo → Saiu para entrega → Entregue;
// retirada Recebido → Em preparo → Pronto para retirada → Retirado.
// Um passo por vez, sem pular; cancelado não volta; concluído não muda.
const ORDER_STATUSES = ['received', 'preparing', 'ready', 'out', 'done', 'cancelled'];
app.get('/api/owner/orders', authOwner, async (req, res) => {
  const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 100));
  const all = await store.listSafe('gas_orders', req.business.id);
  const items = await store.listSafe('gas_order_items', req.business.id);
  const byOrder = {};
  for (const it of items) (byOrder[it.order_id] = byOrder[it.order_id] || []).push(it);
  const drivers = await store.listSafe('gas_drivers', req.business.id);
  res.json({ orders: all.slice(0, limit).map((o) => ({ ...o, items: byOrder[o.id] || [] })), drivers });
});

app.post('/api/owner/orders/:id/status', authOwner, async (req, res) => {
  const cur = await store.get('gas_orders', req.params.id);
  if (!cur || cur.business_id !== req.business.id) return res.status(404).json({ error: 'Pedido não encontrado.' });
  const status = String(req.body.status || '');
  if (!ORDER_STATUSES.includes(status)) return res.status(400).json({ error: 'Status inválido.' });
  if (cur.status === 'cancelled') return res.status(409).json({ error: 'Pedido cancelado não pode voltar.' });
  if (cur.status === 'done') return res.status(409).json({ error: 'Pedido concluído não pode mudar de status.' });
  const NEXT = {
    received: ['preparing'],
    preparing: ['ready', 'out'],
    ready: ['done'],
    out: ['done'],
  };
  const isNext = (NEXT[cur.status] || []).includes(status)
    && (status !== 'out' || cur.type === 'delivery')
    && (status !== 'ready' || cur.type === 'pickup')
    && (status !== 'done' || (cur.type === 'delivery' ? cur.status === 'out' : cur.status === 'ready'));
  if (status !== 'cancelled' && !isNext) {
    return res.status(409).json({ error: 'Essa mudança de status não segue o fluxo do pedido.' });
  }
  const wasDone = cur.status === 'done';
  const updated = await store.update('gas_orders', cur.id, { status, updated_at: new Date().toISOString() });
  // Na conclusão (primeira vez): baixa do estoque, 1 selo de fidelidade
  // e receita — só se o pagamento já estiver confirmado (paid).
  if (status === 'done' && !wasDone) {
    const items = (await store.listSafe('gas_order_items', req.business.id)).filter((i) => i.order_id === cur.id);
    await applyStockOnDelivery(updated, items);
    if (cur.loyalty_stamp_counted !== true) {
      await store.update('gas_orders', cur.id, { loyalty_stamp_counted: true });
      await awardLoyaltyStamp(req.business, updated);
    }
    if (updated.payment_status === 'paid') await recordOrderRevenue(updated);
  }
  res.json({ order: updated });
});

app.post('/api/owner/orders/:id/driver', authOwner, async (req, res) => {
  const cur = await store.get('gas_orders', req.params.id);
  if (!cur || cur.business_id !== req.business.id) return res.status(404).json({ error: 'Pedido não encontrado.' });
  const driverId = String(req.body.driverId || '');
  if (driverId) {
    const driver = await store.get('gas_drivers', driverId);
    if (!driver || driver.business_id !== req.business.id) return res.status(404).json({ error: 'Entregador não encontrado.' });
  }
  const updated = await store.update('gas_orders', cur.id, { driver_id: driverId, updated_at: new Date().toISOString() });
  res.json({ order: updated });
});

// Conferência do comprovante Pix: aprovar → pago + receita no Financeiro
// (uma única vez); rejeitar exige motivo, apaga o comprovante e volta
// para rejected — o cliente pode anexar novamente.
app.post('/api/owner/orders/:id/receipt-review', authOwner, async (req, res) => {
  const cur = await store.get('gas_orders', req.params.id);
  if (!cur || cur.business_id !== req.business.id) return res.status(404).json({ error: 'Pedido não encontrado.' });
  const action = String(req.body.action || '');
  if (action === 'approve') {
    if (!cur.receipt_url) return res.status(400).json({ error: 'Não há comprovante para aprovar.' });
    const updated = await store.update('gas_orders', cur.id, { payment_status: 'paid', payment_note: '', updated_at: new Date().toISOString() });
    if (updated.status === 'done') await recordOrderRevenue(updated);
    res.json({ order: updated });
  } else if (action === 'reject') {
    const reason = String(req.body.reason || '').trim();
    if (!reason) return res.status(400).json({ error: 'Informe o motivo da rejeição.' });
    const updated = await store.update('gas_orders', cur.id, {
      payment_status: 'rejected', payment_note: reason,
      receipt_url: '', receipt_mime: '', updated_at: new Date().toISOString(),
    });
    res.json({ order: updated });
  } else return res.status(400).json({ error: 'Ação inválida (approve ou reject).' });
});

// Confirmação manual de pagamento (dinheiro ou maquininha na entrega /
// retirada): marca como pago e lança a receita uma única vez (na hora,
// se o pedido já estiver concluído; senão, na conclusão).
app.post('/api/owner/orders/:id/mark-paid', authOwner, async (req, res) => {
  const cur = await store.get('gas_orders', req.params.id);
  if (!cur || cur.business_id !== req.business.id) return res.status(404).json({ error: 'Pedido não encontrado.' });
  if (cur.status === 'cancelled') return res.status(409).json({ error: 'Pedido cancelado não gera receita.' });
  const updated = await store.update('gas_orders', cur.id, { payment_status: 'paid', payment_note: '', updated_at: new Date().toISOString() });
  if (updated.status === 'done') await recordOrderRevenue(updated);
  res.json({ order: updated });
});

// ---------- Financeiro (dono) ----------
app.get('/api/owner/finance', authOwner, async (req, res) => {
  const entries = await store.listSafe('gas_finance_entries', req.business.id);
  res.json({ entries });
});
app.post('/api/owner/finance', authOwner, async (req, res) => {
  const kind = String(req.body.kind || '');
  if (!['income', 'expense'].includes(kind)) return res.status(400).json({ error: 'Tipo inválido (income ou expense).' });
  const amount = parseInt(req.body.amountCents, 10);
  if (Number.isNaN(amount) || amount <= 0) return res.status(400).json({ error: 'Informe o valor em centavos (maior que zero).' });
  const entry = {
    id: store.uid('fin'), business_id: req.business.id, kind,
    description: String(req.body.description || '').trim() || (kind === 'income' ? 'Receita' : 'Despesa'),
    category: String(req.body.category || '').trim(),
    amount_cents: amount, due_date: String(req.body.dueDate || store.todayStr()),
    paid: req.body.paid === true || req.body.paid === 'true',
    order_id: '', created_at: new Date().toISOString(),
  };
  await store.create('gas_finance_entries', entry);
  res.status(201).json({ entry });
});
app.put('/api/owner/finance/:id', authOwner, async (req, res) => {
  const cur = await store.get('gas_finance_entries', req.params.id);
  if (!cur || cur.business_id !== req.business.id) return res.status(404).json({ error: 'Lançamento não encontrado.' });
  const patch = {};
  if (req.body.kind !== undefined) {
    if (!['income', 'expense'].includes(String(req.body.kind))) return res.status(400).json({ error: 'Tipo inválido.' });
    patch.kind = String(req.body.kind);
  }
  if (req.body.description !== undefined) patch.description = String(req.body.description || '').trim();
  if (req.body.category !== undefined) patch.category = String(req.body.category || '').trim();
  if (req.body.amountCents !== undefined) {
    const amount = parseInt(req.body.amountCents, 10);
    if (Number.isNaN(amount) || amount <= 0) return res.status(400).json({ error: 'Valor inválido.' });
    patch.amount_cents = amount;
  }
  if (req.body.dueDate !== undefined) patch.due_date = String(req.body.dueDate || '');
  if (req.body.paid !== undefined) patch.paid = req.body.paid === true || req.body.paid === 'true';
  res.json({ entry: await store.update('gas_finance_entries', cur.id, patch) });
});
app.delete('/api/owner/finance/:id', authOwner, async (req, res) => {
  const cur = await store.get('gas_finance_entries', req.params.id);
  if (!cur || cur.business_id !== req.business.id) return res.status(404).json({ error: 'Lançamento não encontrado.' });
  if (cur.order_id) return res.status(409).json({ error: 'Lançamentos de pedidos não podem ser excluídos.' });
  await store.remove('gas_finance_entries', cur.id);
  res.json({ ok: true });
});
app.post('/api/owner/finance/:id/paid', authOwner, async (req, res) => {
  const cur = await store.get('gas_finance_entries', req.params.id);
  if (!cur || cur.business_id !== req.business.id) return res.status(404).json({ error: 'Lançamento não encontrado.' });
  const paid = req.body.paid === undefined ? true : (req.body.paid === true || req.body.paid === 'true');
  res.json({ entry: await store.update('gas_finance_entries', cur.id, { paid }) });
});

// ---------- Fidelidade (dono) ----------
app.get('/api/owner/loyalty', authOwner, async (req, res) => {
  const rows = await store.listSafe('gas_loyalty_stamps', req.business.id);
  const stats = {
    customers_with_stamps: rows.filter((r) => Number(r.stamps || 0) > 0).length,
    total_rewards: rows.reduce((s, r) => s + (Number(r.rewards_earned || 0) || 0), 0),
    customers: rows.length,
  };
  res.json({ loyalty: publicLoyalty(req.business), stats });
});

// ---------- Clientes (dono): agregado por telefone, cancelados fora ----------
// Cliente sem pedir há 20 dias ou mais aparece com alerta "Precisando
// voltar", com botão de WhatsApp para chamar de volta.
app.get('/api/owner/customers', authOwner, async (req, res) => {
  const orders = await store.listSafe('gas_orders', req.business.id);
  const stampsRows = await store.listSafe('gas_loyalty_stamps', req.business.id);
  const stampsByPhone = Object.fromEntries(stampsRows.map((r) => [r.customer_phone, r]));
  const map = {};
  for (const o of orders) {
    if (o.status === 'cancelled') continue;
    const key = o.customer_phone;
    if (!map[key]) map[key] = { phone: key, name: o.customer_name, orders: 0, total_cents: 0, last_order_at: '' };
    map[key].orders += 1;
    if (o.payment_status === 'paid') map[key].total_cents += Number(o.total_cents) || 0;
    if (String(o.created_at) > String(map[key].last_order_at)) map[key].last_order_at = o.created_at;
  }
  const today = store.todayStr();
  const customers = Object.values(map).map((c) => {
    const row = stampsByPhone[c.phone];
    const lastDate = String(c.last_order_at || '').slice(0, 10);
    const daysSince = lastDate ? Math.round((Date.parse(`${today}T12:00:00Z`) - Date.parse(`${lastDate}T12:00:00Z`)) / 86400000) : null;
    return {
      ...c,
      stamps: row ? Number(row.stamps || 0) : 0,
      rewards_earned: row ? Number(row.rewards_earned || 0) : 0,
      days_since_last_order: daysSince,
      needs_return: daysSince !== null && daysSince >= 20,
    };
  }).sort((a, b) => b.orders - a.orders);
  res.json({ customers, loyalty: publicLoyalty(req.business) });
});

// ---------- Entregas programadas (dono) ----------
app.get('/api/owner/recurring-plans', authOwner, async (req, res) => {
  const plans = await store.listSafe('gas_recurring_plans', req.business.id);
  const products = await store.listSafe('gas_products', req.business.id);
  const byId = Object.fromEntries(products.map((p) => [p.id, p]));
  res.json({ plans: plans.map((p) => ({ ...p, product_name: (byId[p.product_id] || {}).name || '' })) });
});
app.post('/api/owner/recurring-plans/:id/active', authOwner, async (req, res) => {
  const cur = await store.get('gas_recurring_plans', req.params.id);
  if (!cur || cur.business_id !== req.business.id) return res.status(404).json({ error: 'Entrega programada não encontrada.' });
  const active = req.body.active === undefined ? true : (req.body.active === true || req.body.active === 'true');
  res.json({ plan: await store.update('gas_recurring_plans', cur.id, { active }) });
});
app.delete('/api/owner/recurring-plans/:id', authOwner, async (req, res) => {
  const cur = await store.get('gas_recurring_plans', req.params.id);
  if (!cur || cur.business_id !== req.business.id) return res.status(404).json({ error: 'Entrega programada não encontrada.' });
  await store.remove('gas_recurring_plans', cur.id);
  res.json({ ok: true });
});
// Gera agora o pedido da entrega programada e avança a próxima data
// pelo intervalo. Valida estoque e Pix como um pedido normal.
app.post('/api/owner/recurring-plans/:id/generate', authOwner, async (req, res) => {
  const plan = await store.get('gas_recurring_plans', req.params.id);
  if (!plan || plan.business_id !== req.business.id) return res.status(404).json({ error: 'Entrega programada não encontrada.' });
  if (plan.active === false) return res.status(409).json({ error: 'Esta entrega programada está pausada.' });
  const biz = req.business;
  const product = await store.get('gas_products', plan.product_id);
  if (!product || product.business_id !== biz.id) return res.status(404).json({ error: 'Produto não encontrado.' });
  if (product.available === false) return res.status(409).json({ error: `O produto "${product.name}" está indisponível no momento.` });
  const qty = Number(plan.quantity) || 1;
  if (Number(product.stock_full || 0) < qty) {
    return res.status(409).json({ error: `Estoque insuficiente de "${product.name}" (restam ${Number(product.stock_full || 0)} cheios).` });
  }
  if (plan.payment_method === 'pix' && !biz.pix_key) {
    return res.status(400).json({ error: 'A revenda ainda não cadastrou a conta Pix.' });
  }
  const unit = plan.mode === 'completo' ? Number(product.price_full_cents) : Number(product.price_exchange_cents);
  const subtotal = unit * qty;
  const deliveryFee = Number(biz.delivery_fee_cents || 0);
  const number = (await store.countOrders(biz.id)) + 1;
  const now = new Date().toISOString();
  const order = {
    id: store.uid('ord'), business_id: biz.id, number,
    customer_name: plan.customer_name, customer_phone: plan.customer_phone,
    type: 'delivery', address_json: plan.address_json || null,
    notes: 'Entrega programada', subtotal_cents: subtotal, delivery_fee_cents: deliveryFee,
    discount_cents: 0, loyalty_discount_applied: false,
    total_cents: subtotal + deliveryFee, payment_method: plan.payment_method,
    payment_status: 'pending', payment_note: '', receipt_url: '', receipt_mime: '',
    wa_notified_json: [], status: 'received', driver_id: '',
    scheduled_for: '', created_at: now, updated_at: now,
  };
  await store.create('gas_orders', order);
  await store.create('gas_order_items', {
    id: store.uid('oi'), order_id: order.id, business_id: biz.id,
    product_id: product.id, name: product.name, mode: plan.mode,
    unit_price_cents: unit, quantity: qty, line_total_cents: subtotal,
  });
  const next = new Date(`${plan.next_date}T12:00:00Z`);
  next.setUTCDate(next.getUTCDate() + Number(plan.interval_days || 30));
  const updatedPlan = await store.update('gas_recurring_plans', plan.id, { next_date: next.toISOString().slice(0, 10) });
  res.status(201).json({ order, plan: updatedPlan });
});

// ---------- Master (dono da plataforma) ----------
// Painel TOTALMENTE separado: sem botão, menu ou link em nenhuma tela
// pública ou do dono. Só abre pelo código #master (ou 8 toques na foto
// do cabeçalho da página neutra) + senha definida no PRIMEIRO acesso.
// Sem credencial fixa no código e sem env var.
app.get('/api/master/status', async (_req, res) => {
  const platform = await store.getPlatform();
  res.json({ setupDone: Boolean(platform && platform.master_hash) });
});
app.post('/api/master/setup', async (req, res) => {
  const platform = await store.getPlatform();
  if (platform && platform.master_hash) return res.status(409).json({ error: 'A senha do Master já foi definida. Use o login.' });
  const { password } = req.body;
  if (!password || String(password).length < 6) return res.status(400).json({ error: 'A senha do Master precisa ter ao menos 6 caracteres.' });
  await store.setMasterHash(await bcrypt.hash(String(password), 10));
  const token = signToken(null, 'master');
  await store.createSession(token, null, true);
  res.status(201).json({ token });
});
app.post('/api/master/login', async (req, res) => {
  const platform = await store.getPlatform();
  if (!platform || !platform.master_hash) return res.status(400).json({ error: 'Senha do Master ainda não definida. Defina no primeiro acesso.' });
  const ok = await bcrypt.compare(String(req.body.password || ''), platform.master_hash);
  if (!ok) return res.status(401).json({ error: 'Senha inválida.' });
  const token = signToken(null, 'master');
  await store.createSession(token, null, true);
  res.json({ token });
});
app.get('/api/master/businesses', authMaster, async (_req, res) => {
  const list = await store.listBusinesses();
  const out = [];
  for (const b of list) {
    out.push({
      id: b.id, slug: b.slug, name: b.name, email: b.email, status: b.status || 'active',
      approved: b.approved !== false,
      whatsapp: b.whatsapp || '', created_at: b.created_at || '',
      orders_count: await store.countOrders(b.id),
      paid_revenue_cents: await store.paidRevenueCents(b.id),
    });
  }
  // Pendentes primeiro, para o Master aprovar sem procurar.
  out.sort((a, b) => (a.approved === b.approved ? String(a.created_at).localeCompare(String(b.created_at)) : (a.approved ? 1 : -1)));
  res.json({ businesses: out });
});
app.post('/api/master/businesses/:id/approve', authMaster, async (req, res) => {
  const biz = await store.updateBusiness(req.params.id, { approved: true });
  if (!biz) return res.status(404).json({ error: 'Revenda não encontrada.' });
  res.json({ business: { id: biz.id, slug: biz.slug, name: biz.name, email: biz.email, status: biz.status || 'active', approved: true } });
});
app.post('/api/master/businesses/:id/block', authMaster, async (req, res) => {
  const biz = await store.updateBusiness(req.params.id, { status: 'blocked' });
  if (!biz) return res.status(404).json({ error: 'Revenda não encontrada.' });
  res.json({ business: { id: biz.id, slug: biz.slug, name: biz.name, status: 'blocked' } });
});
app.post('/api/master/businesses/:id/unblock', authMaster, async (req, res) => {
  const biz = await store.updateBusiness(req.params.id, { status: 'active' });
  if (!biz) return res.status(404).json({ error: 'Revenda não encontrada.' });
  res.json({ business: { id: biz.id, slug: biz.slug, name: biz.name, status: 'active' } });
});
app.delete('/api/master/businesses/:id', authMaster, async (req, res) => {
  const biz = await store.deleteBusiness(req.params.id);
  if (!biz) return res.status(404).json({ error: 'Revenda não encontrada.' });
  res.json({ ok: true, deleted: { id: biz.id, slug: biz.slug, name: biz.name } });
});

// ---------- Arquivos legados / SPA ----------
app.get('/uploads/*', (_req, res) => res.status(404).json({ error: 'Arquivo não encontrado.' }));

// SPA fallback POR ÚLTIMO: qualquer rota que não seja API serve o app.
app.get('*', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

// Erro final: sempre JSON (nunca HTML de erro do Express).
app.use((err, _req, res, _next) => {
  console.error('error:', err && err.message ? err.message : err);
  if (err.code === 'LIMIT_FILE_SIZE') return res.status(400).json({ error: 'Arquivo maior que o limite permitido.' });
  const status = err.status || 500;
  res.status(status).json({ error: err.message || 'Erro interno do servidor.' });
});

async function start() {
  await store.init();
  const seed = await store.seedIfEmpty(bcrypt);
  if (seed) {
    console.log(`[seed] revendas criadas: ${seed.seeded.join(', ')} — login da conta seed ${seed.loginEnabled ? 'habilitado (DEFAULT_PASSWORD definida)' : 'DESABILITADO (defina DEFAULT_PASSWORD no Render antes do primeiro uso)'}`);
  }
  // Reparo do login da conta demo: se o primeiro boot aconteceu sem
  // DEFAULT_PASSWORD, o seed criou a demo com password_hash vazio (login
  // desabilitado) e o seed não roda de novo porque a tabela de revendas
  // já não está vazia. Quando a variável passa a existir, aplica o hash
  // só na demo — e só se ela ainda estiver sem senha. Nunca altera a
  // senha de nenhuma outra revenda nem de conta que já tenha senha.
  if (process.env.DEFAULT_PASSWORD) {
    const demo = await store.getBusinessBySlug('revenda-demo');
    if (demo && !demo.password_hash) {
      await store.updateBusiness(demo.id, { password_hash: await bcrypt.hash(String(process.env.DEFAULT_PASSWORD), 10) });
      console.log('[seed] login da conta demo reparado (DEFAULT_PASSWORD aplicada)');
    }
  }
  app.listen(PORT, () => console.log(`Gás app rodando na porta ${PORT} (modo ${store.mode})`));
}
start().catch((e) => { console.error('Falha ao iniciar:', e); process.exit(1); });
