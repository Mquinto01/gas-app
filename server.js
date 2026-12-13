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
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const cors = require('cors');
const XLSX = require('xlsx');
const store = require('./db');

const app = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret-troque-em-producao';
fs.mkdirSync(path.join(__dirname, 'data'), { recursive: true });

app.use(cors());
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders(res, filePath) {
    // PWA: o manifesto precisa do content-type certo para o navegador
    // aceitar a instalação; o service worker precisa do cabeçalho de
    // escopo e nunca pode ficar em cache (senão a atualização trava).
    if (filePath.endsWith('manifest.webmanifest')) res.setHeader('Content-Type', 'application/manifest+json');
    if (filePath.endsWith('/sw.js')) {
      res.setHeader('Service-Worker-Allowed', '/');
      res.setHeader('Cache-Control', 'no-store');
    }
  },
}));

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

// Planilha de estoque: .xlsx, .xls ou .csv (até 2 MB), só na memória.
const sheetUpload = multer({
  storage,
  limits: { fileSize: 2 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ok = /\.(xlsx|xls|csv)$/i.test(file.originalname || '');
    if (ok) return cb(null, true);
    const err = new Error('Envie uma planilha .xlsx, .xls ou .csv (até 2 MB).'); err.status = 400; cb(err, false);
  },
});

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
function maskSecret(v) {
  const s = String(v || '');
  if (!s) return '';
  return s.length > 4 ? `••••${s.slice(-4)}` : '••••';
}
function publicBusiness(b) {
  if (!b) return null;
  // Chaves de integração NUNCA saem do servidor em valor: nem na API
  // pública, nem no perfil do dono. A tela mostra só os últimos 4
  // caracteres (via /api/owner/integrations) e em branco mantém a salva.
  const { password_hash, wa_secret, asaas_api_key, mp_access_token, ...rest } = b;
  rest.approved = rest.approved !== false;
  rest.status = rest.status || 'active';
  rest.brand_color = validBrandColor(rest.brand_color) ? rest.brand_color : DEFAULT_BRAND_COLOR;
  return rest;
}
// Gás do Povo: mesmo botijão P13, modalidade separada do gás comum,
// com preço e textos próprios definidos pela revenda (o app não
// inventa regra, valor nem elegibilidade do programa).
function gasPovoConfig(b) {
  return {
    enabled: b.gas_povo_enabled !== false,
    price_cents: Math.max(0, Number(b.gas_povo_price_cents) || 0),
    text: String(b.gas_povo_text || ''),
    payment_text: String(b.gas_povo_payment_text || ''),
  };
}
function storefrontBusiness(b) {
  const p = publicBusiness(b);
  p.gasPovo = gasPovoConfig(b);
  p.pixConfigured = Boolean(b.pix_key);
  p.loyalty = publicLoyalty(b);
  // O cliente só precisa saber SE o gateway está ativo — nunca a chave.
  p.pixGateway = Boolean((b.asaas_enabled && b.asaas_api_key) || (b.mp_enabled && b.mp_access_token));
  p.cardGateway = p.pixGateway;
  const hours = parseHours(b.hours_json);
  p.hours = hours;
  p.isOpen = isOpenNow(b, new Date()).open;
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

// ---------- WhatsApp (por revenda) ----------
// Provedores: Evolution API, Z-API ou Meta Cloud API. Sem provedor
// configurado, nada é enviado automaticamente — os botões manuais de
// WhatsApp (wa.me) continuam funcionando. Cada aviso sai uma única vez
// por pedido (orders.wa_notified_json); o lembrete de retorno (20+ dias
// sem pedir) é enviado pelo botão do dono em Clientes.
function waNumberBR(raw) {
  const d = String(raw || '').replace(/\D/g, '').replace(/^0+/, '');
  if (!d) return '';
  if (d.startsWith('55') && d.length >= 12) return d;
  return `55${d}`;
}
function waConfigured(biz) {
  if (!biz || !biz.wa_provider || biz.wa_provider === 'none') return false;
  if (biz.wa_provider === 'evolution') return Boolean(biz.wa_base_url && biz.wa_instance && biz.wa_secret);
  if (biz.wa_provider === 'zapi') return Boolean(biz.wa_instance && biz.wa_secret);
  if (biz.wa_provider === 'meta') return Boolean(biz.wa_phone_id && biz.wa_secret);
  return false;
}
// Chamadas a provedores externos (WhatsApp, Asaas, Mercado Pago) com
// tempo limite: um provedor fora do ar não pode travar a criação de
// pedidos nem o painel do dono — o erro volta em segundos, não minutos.
const FETCH_TIMEOUT_MS = 10000;
const fetchTimeout = () => AbortSignal.timeout(FETCH_TIMEOUT_MS);
async function sendWhatsApp(biz, to, text) {
  const phone = waNumberBR(to);
  if (!phone) throw new Error('Número de WhatsApp inválido.');
  if (!waConfigured(biz)) throw new Error('WhatsApp não configurado nesta revenda. Conecte o provedor em Integrações.');
  let res;
  if (biz.wa_provider === 'evolution') {
    const base = String(biz.wa_base_url).replace(/\/+$/, '');
    res = await fetch(`${base}/message/sendText/${encodeURIComponent(biz.wa_instance)}`, {
      method: 'POST',
      signal: fetchTimeout(),
      headers: { 'Content-Type': 'application/json', apikey: biz.wa_secret },
      body: JSON.stringify({ number: phone, text }),
    });
  } else if (biz.wa_provider === 'zapi') {
    res = await fetch(`https://api.z-api.io/instances/${encodeURIComponent(biz.wa_instance)}/token/${encodeURIComponent(biz.wa_secret)}/send-text`, {
      method: 'POST',
      signal: fetchTimeout(),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone, message: text }),
    });
  } else if (biz.wa_provider === 'meta') {
    res = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(biz.wa_phone_id)}/messages`, {
      method: 'POST',
      signal: fetchTimeout(),
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${biz.wa_secret}` },
      body: JSON.stringify({ messaging_product: 'whatsapp', to: phone, type: 'text', text: { body: text } }),
    });
  } else throw new Error('Provedor de WhatsApp desconhecido.');
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`WhatsApp (${biz.wa_provider}) recusou o envio (HTTP ${res.status}). ${body.slice(0, 120)}`);
  }
  return true;
}
// Envia uma vez só por evento. Sem provedor, volta false em silêncio.
async function maybeNotify(biz, order, event, text) {
  const flag = { received: 'wa_notify_received', preparing: 'wa_notify_preparing', ready: 'wa_notify_ready', out: 'wa_notify_out', done: 'wa_notify_done' }[event];
  if (flag && biz[flag] === false) return { sent: false, reason: 'disabled' };
  if (!waConfigured(biz)) return { sent: false, reason: 'not_configured' };
  const notified = Array.isArray(order.wa_notified_json) ? order.wa_notified_json : [];
  if (notified.includes(event)) return { sent: false, reason: 'already_sent' };
  try {
    await sendWhatsApp(biz, order.customer_phone, text);
  } catch (e) {
    return { sent: false, reason: 'error', error: e.message };
  }
  await store.update('gas_orders', order.id, { wa_notified_json: [...notified, event] });
  return { sent: true };
}
function orderNotifyText(biz, order, event) {
  const base = `Olá ${order.customer_name}! Aqui é da ${biz.name}.`;
  const map = {
    received: order.scheduled_for
      ? `${base} Seu pedido #${order.number} foi agendado para ${fmtScheduled(order.scheduled_for)}. Total: ${fmtBRL(order.total_cents)}.`
      : `${base} Seu pedido #${order.number} foi recebido. Total: ${fmtBRL(order.total_cents)}.`,
    preparing: `${base} Seu pedido #${order.number} está sendo preparado!`,
    ready: `${base} Seu pedido #${order.number} está pronto para retirada! Pode vir buscar.`,
    out: `${base} Seu pedido #${order.number} saiu para entrega!`,
    done: `${base} Seu pedido #${order.number} foi concluído. Obrigado pela preferência!`,
  };
  return map[event] || map.received;
}

// ---------- Gateway (Asaas / Mercado Pago) ----------
// Pix com QR/copia-e-cola do gateway e cartão via checkout externo.
// Sem gateway configurado, as opções aparecem como indisponíveis —
// nunca simuladas. O webhook NUNCA é confiado sozinho: o pagamento só
// é confirmado depois de consultar o provedor com a chave da revenda.
function asaasBase(biz) {
  return biz.asaas_env === 'producao' ? 'https://api.asaas.com/v3' : 'https://api-sandbox.asaas.com/v3';
}
async function asaasFetch(biz, path, opts = {}) {
  const res = await fetch(`${asaasBase(biz)}${path}`, {
    ...opts,
    signal: fetchTimeout(),
    headers: { 'Content-Type': 'application/json', access_token: biz.asaas_api_key, ...(opts.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.errors ? data.errors.map((e) => e.description).join('; ') : `Asaas recusou (HTTP ${res.status}).`);
  return data;
}
async function mpFetch(biz, path, opts = {}) {
  const res = await fetch(`https://api.mercadopago.com${path}`, {
    ...opts,
    signal: fetchTimeout(),
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${biz.mp_access_token}`, ...(opts.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || `Mercado Pago recusou (HTTP ${res.status}).`);
  return data;
}
function gatewayRef(kind, id) { return `${kind}:${id}`; }
function parseGatewayRef(ref) {
  const m = /^(\w+):(.+)$/.exec(String(ref || ''));
  return m ? { kind: m[1], id: m[2] } : null;
}
function gatewayPixEnabled(biz) {
  return Boolean((biz.asaas_enabled && biz.asaas_api_key) || (biz.mp_enabled && biz.mp_access_token));
}
function preferredGateway(biz) {
  if (biz.asaas_enabled && biz.asaas_api_key) return 'asaas';
  if (biz.mp_enabled && biz.mp_access_token) return 'mercadopago';
  return '';
}
async function createAsaasPix(biz, refKind, refId, amountCents, description, clientName, clientPhone) {
  const customer = await asaasFetch(biz, '/customers', {
    method: 'POST',
    body: JSON.stringify({ name: clientName || 'Cliente', mobilePhone: waNumberBR(clientPhone) || undefined }),
  });
  const payment = await asaasFetch(biz, '/payments', {
    method: 'POST',
    body: JSON.stringify({
      customer: customer.id, billingType: 'PIX', value: Number(amountCents || 0) / 100,
      dueDate: store.todayStr(), description, externalReference: gatewayRef(refKind, refId),
    }),
  });
  const qr = await asaasFetch(biz, `/payments/${payment.id}/pixQrCode`);
  return { gateway: 'asaas', chargeId: payment.id, qrCodeImage: qr.encodedImage ? `data:image/png;base64,${qr.encodedImage}` : '', pixCopyPaste: qr.payload || '' };
}
async function createMercadoPagoPix(biz, refKind, refId, amountCents, description, clientName, clientEmail, req) {
  const baseUrl = process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`;
  const email = /@/.test(String(clientEmail || '')) ? String(clientEmail) : 'cliente@gas.app';
  const payment = await mpFetch(biz, '/v1/payments', {
    method: 'POST',
    headers: { 'X-Idempotency-Key': gatewayRef(refKind, refId) },
    body: JSON.stringify({
      transaction_amount: Number(amountCents || 0) / 100,
      payment_method_id: 'pix', description,
      external_reference: gatewayRef(refKind, refId),
      notification_url: `${baseUrl}/api/webhooks/mercadopago`,
      payer: { email, first_name: clientName || 'Cliente' },
    }),
  });
  const td = payment.point_of_interaction && payment.point_of_interaction.transaction_data;
  return {
    gateway: 'mercadopago', chargeId: String(payment.id),
    qrCodeImage: td && td.qr_code_base64 ? `data:image/png;base64,${td.qr_code_base64}` : '',
    pixCopyPaste: (td && td.qr_code) || '',
  };
}
async function createGatewayPix(biz, refKind, refId, amountCents, description, clientName, clientPhone, clientEmail, gateway, req) {
  const gw = gateway || preferredGateway(biz);
  if (gw === 'asaas') return createAsaasPix(biz, refKind, refId, amountCents, description, clientName, clientPhone);
  if (gw === 'mercadopago') return createMercadoPagoPix(biz, refKind, refId, amountCents, description, clientName, clientEmail, req);
  throw new Error('Nenhum gateway de pagamento ativo. Ative Asaas ou Mercado Pago em Integrações.');
}
// Cartão via checkout externo do gateway (o cliente paga no site do
// provedor e volta para o app). Sem gateway, a opção não aparece.
async function createCardCheckout(biz, order, req) {
  const baseUrl = process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`;
  const valueReais = Number(order.total_cents || 0) / 100;
  if (biz.mp_enabled && biz.mp_access_token) {
    const data = await mpFetch(biz, '/checkout/preferences', {
      method: 'POST',
      body: JSON.stringify({
        external_reference: gatewayRef('order', order.id),
        items: [{ title: `Pedido #${order.number} — ${biz.name}`, quantity: 1, unit_price: valueReais, currency_id: 'BRL' }],
        back_urls: { success: baseUrl, failure: baseUrl, pending: baseUrl },
        auto_return: 'approved',
      }),
    });
    return { checkoutUrl: data.sandbox_init_point || data.init_point || '', provider: 'mercadopago', preferenceId: data.id || '' };
  }
  if (biz.asaas_enabled && biz.asaas_api_key) {
    const due = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
    const data = await asaasFetch(biz, '/paymentLinks', {
      method: 'POST',
      body: JSON.stringify({
        name: `Pedido #${order.number} — ${biz.name}`,
        billingType: 'CREDIT_CARD', chargeType: 'DETACHED', value: valueReais,
        dueDateLimitDays: 3, endDate: due,
        description: `Pedido #${order.number} da revenda ${biz.name}`,
        externalReference: gatewayRef('order', order.id),
      }),
    });
    return { checkoutUrl: data.url || '', provider: 'asaas', paymentLinkId: data.id || '' };
  }
  throw new Error('Nenhum gateway de pagamento ativo. Ative Asaas ou Mercado Pago em Integrações.');
}
// Confirmação de pagamento vinda de um gateway (webhook verificado):
// a cobrança vira "pago", o pedido vira "pago" e a receita entra no
// Financeiro UMA única vez (na hora, se o pedido já estiver concluído;
// senão, na conclusão — o fluxo de status já lança quando pago).
async function confirmGatewayPayment(biz, refKind, refId) {
  const charges = await store.gatewayChargesForRef(biz.id, refKind, refId);
  for (const g of charges.filter((x) => x.status !== 'pago')) {
    await store.update('gas_gateway_charges', g.id, { status: 'pago' });
  }
  if (refKind !== 'order') return false;
  const order = await store.get('gas_orders', refId);
  if (!order || order.business_id !== biz.id) return false;
  if (order.payment_status !== 'paid') {
    await store.update('gas_orders', order.id, { payment_status: 'paid', updated_at: new Date().toISOString() });
  }
  const updated = await store.get('gas_orders', order.id);
  if (updated.status === 'done') await recordOrderRevenue(updated);
  return true;
}

// ---------- Cupons de desconto ----------
// Código sempre em maiúsculas, sem espaços. O desconto é sobre o
// subtotal (itens), nunca sobre a taxa de entrega. Percentual usa
// Math.floor para nunca descontar mais do que o combinado; valor fixo
// é limitado ao subtotal (o total nunca fica negativo).
function normalizeCouponCode(raw) {
  return String(raw || '').trim().toUpperCase().replace(/\s+/g, '');
}
function couponDiscountCents(coupon, subtotalCents) {
  if (!coupon) return 0;
  if (coupon.discount_type === 'fixed') return Math.min(Math.max(0, Number(coupon.value_cents) || 0), subtotalCents);
  return Math.floor(subtotalCents * (Math.min(100, Math.max(0, Number(coupon.percent) || 0)) / 100));
}
async function validateCoupon(biz, code, customerPhone, subtotalCents) {
  const norm = normalizeCouponCode(code);
  if (!norm) throw new Error('Informe o código do cupom.');
  const all = await store.listSafe('gas_coupons', biz.id);
  const coupon = all.find((c) => normalizeCouponCode(c.code) === norm);
  if (!coupon) throw new Error('Cupom não encontrado. Confira o código e tente de novo.');
  if (coupon.active === false) throw new Error('Este cupom está desativado.');
  if (coupon.valid_until && String(coupon.valid_until).slice(0, 10) < store.todayStr()) {
    throw new Error('Este cupom expirou.');
  }
  if (Number(coupon.min_order_cents || 0) > 0 && subtotalCents < Number(coupon.min_order_cents)) {
    throw new Error(`Este cupom só vale para pedidos a partir de ${fmtBRL(coupon.min_order_cents)} (sem a taxa de entrega).`);
  }
  const maxUses = Number(coupon.max_uses_per_customer || 0);
  if (maxUses > 0 && customerPhone) {
    const orders = await store.listSafe('gas_orders', biz.id);
    const used = orders.filter((o) => o.coupon_id === coupon.id
      && o.customer_phone === String(customerPhone).trim()
      && o.status !== 'cancelled').length;
    if (used >= maxUses) throw new Error('Você já usou este cupom o número máximo de vezes.');
  }
  const discountCents = couponDiscountCents(coupon, subtotalCents);
  if (discountCents <= 0) throw new Error('Este cupom não dá desconto para este pedido.');
  return { coupon, discountCents };
}
function publicCoupon(c) {
  return {
    id: c.id, code: c.code, discount_type: c.discount_type,
    percent: Number(c.percent) || 0, value_cents: Number(c.value_cents) || 0,
    min_order_cents: Number(c.min_order_cents) || 0, valid_until: c.valid_until || '',
    max_uses_per_customer: Number(c.max_uses_per_customer) || 0,
    active: c.active !== false, created_at: c.created_at || '',
  };
}
function parseCouponBody(body) {
  const type = String(body.discountType || body.discount_type || 'percent');
  if (!['percent', 'fixed'].includes(type)) return { error: 'Tipo de cupom inválido (percent ou fixed).' };
  const code = normalizeCouponCode(body.code);
  if (!code) return { error: 'Informe o código do cupom (ex.: BEMVINDO10).' };
  if (code.length > 30) return { error: 'O código pode ter no máximo 30 caracteres.' };
  const patch = { code, discount_type: type };
  if (type === 'percent') {
    const percent = parseInt(body.percent, 10);
    if (Number.isNaN(percent) || percent < 1 || percent > 100) return { error: 'O percentual precisa ser de 1 a 100.' };
    patch.percent = percent; patch.value_cents = 0;
  } else {
    const valueCents = parseInt(body.valueCents ?? body.value_cents, 10);
    if (Number.isNaN(valueCents) || valueCents <= 0) return { error: 'O valor fixo precisa ser maior que zero (em centavos).' };
    patch.value_cents = valueCents; patch.percent = 0;
  }
  const minOrder = parseInt(body.minOrderCents ?? body.min_order_cents, 10);
  patch.min_order_cents = Number.isNaN(minOrder) ? 0 : Math.max(0, minOrder);
  const validUntil = String(body.validUntil ?? body.valid_until ?? '').trim();
  if (validUntil && !/^\d{4}-\d{2}-\d{2}$/.test(validUntil)) return { error: 'Validade inválida — use o formato AAAA-MM-DD.' };
  patch.valid_until = validUntil;
  const maxUses = parseInt(body.maxUsesPerCustomer ?? body.max_uses_per_customer, 10);
  patch.max_uses_per_customer = Number.isNaN(maxUses) ? 0 : Math.max(0, maxUses);
  if (body.active !== undefined) patch.active = body.active === true || body.active === 'true';
  return { patch };
}

// ---------- Horário de funcionamento ----------
// Por revenda, 7 dias (domingo=0 … sábado=6) com abrir/fechar ou dia
// fechado. Desativado = sempre aberto (comportamento antigo). Guardado
// como JSON em hours_json. Fora do horário, a vitrine avisa e o pedido
// "para agora" é recusado — só pedido agendado passa.
function defaultHours() {
  return { enabled: false, days: Array.from({ length: 7 }, () => ({ closed: false, open: '08:00', close: '19:00' })) };
}
function parseHours(raw) {
  let obj = raw;
  if (typeof raw === 'string' && raw.trim()) {
    try { obj = JSON.parse(raw); } catch { return defaultHours(); }
  }
  if (!obj || typeof obj !== 'object') return defaultHours();
  const days = [];
  for (let i = 0; i < 7; i++) {
    const d = (Array.isArray(obj.days) && obj.days[i]) || {};
    days.push({
      closed: d.closed === true,
      open: parseHHMM(d.open) !== null ? String(d.open) : '08:00',
      close: parseHHMM(d.close) !== null ? String(d.close) : '19:00',
    });
  }
  return { enabled: obj.enabled === true, days };
}
function isOpenNow(biz, now = new Date()) {
  const hours = parseHours(biz.hours_json);
  if (!hours.enabled) return { open: true, hours, today: hours.days[new Date().getDay()] };
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: BIZ_TZ, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
  const get = (t) => (parts.find((p) => p.type === t) || {}).value || '';
  const wd = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[get('weekday')] ?? new Date().getDay();
  const today = hours.days[wd];
  if (today.closed) return { open: false, hours, today, reason: 'closed_day' };
  const nowMin = Number(get('hour')) * 60 + Number(get('minute'));
  const openMin = parseHHMM(today.open);
  const closeMin = parseHHMM(today.close);
  if (nowMin < openMin) return { open: false, hours, today, reason: 'before_open' };
  if (nowMin >= closeMin) return { open: false, hours, today, reason: 'after_close' };
  return { open: true, hours, today };
}

// ---------- Catálogo padrão de produtos ----------
// Toda revenda nova nasce com os mesmos produtos da demo (P13, P45 e
// água 20 L, com os preços padrão) — mas INATIVOS: o dono só escolhe
// quais ele vende e ativa, sem cadastrar do zero. Ele pode editar os
// preços e criar outros produtos. Revendas já cadastradas que ainda
// não têm nenhum produto ganham o catálogo no próximo boot (backfill).
const DEFAULT_PRODUCTS = [
  { name: 'Botijão P13', kind: 'p13', description: 'Botijão de gás de cozinha 13 kg — o mais usado em casa.', price_exchange_cents: 11000, price_full_cents: 31000, sort_order: 0 },
  { name: 'Botijão P45', kind: 'p45', description: 'Botijão de gás 45 kg — para restaurantes e uso maior.', price_exchange_cents: 32000, price_full_cents: 52000, sort_order: 1 },
  { name: 'Água mineral 20 L', kind: 'agua', description: 'Galão de água mineral 20 litros.', price_exchange_cents: 1200, price_full_cents: 3200, sort_order: 2 },
];
async function seedDefaultProducts(businessId) {
  const existing = await store.listSafe('gas_products', businessId);
  if (existing.length) return 0;
  const now = new Date().toISOString();
  for (const p of DEFAULT_PRODUCTS) {
    await store.create('gas_products', {
      id: store.uid('prod'), business_id: businessId,
      name: p.name, kind: p.kind, description: p.description,
      price_exchange_cents: p.price_exchange_cents, price_full_cents: p.price_full_cents,
      image_url: '', available: false, sort_order: p.sort_order,
      stock_full: 0, stock_empty: 0, min_stock: 0, created_at: now,
    });
  }
  return DEFAULT_PRODUCTS.length;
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
  // Financeiro separado para conferência: itens Gás do Povo lançam na
  // categoria própria; o restante (gás comum, taxa e descontos) em
  // Vendas. A soma dos lançamentos é sempre o total do pedido.
  const items = (await store.listSafe('gas_order_items', order.business_id)).filter((i) => i.order_id === order.id);
  const povoCents = items.filter((i) => i.modality === 'gas_povo')
    .reduce((sum, i) => sum + (Number(i.line_total_cents) || 0), 0);
  const total = Number(order.total_cents) || 0;
  const comumCents = total - povoCents;
  const now = new Date().toISOString();
  let first = null;
  if (povoCents > 0) {
    first = await store.create('gas_finance_entries', {
      id: store.uid('fin'), business_id: order.business_id, kind: 'income',
      description: `Pedido #${order.number} — Gás do Povo — ${order.customer_name}`,
      category: 'Vendas — Gás do Povo', amount_cents: povoCents,
      due_date: store.todayStr(), paid: true, order_id: order.id, created_at: now,
    });
  }
  if (comumCents > 0 || povoCents === 0) {
    const entry = await store.create('gas_finance_entries', {
      id: store.uid('fin'), business_id: order.business_id, kind: 'income',
      description: `Pedido #${order.number} — ${order.customer_name}`,
      category: 'Vendas', amount_cents: comumCents,
      due_date: store.todayStr(), paid: true, order_id: order.id, created_at: now,
    });
    if (!first) first = entry;
  }
  return first;
}

// Efeitos da conclusão do pedido (primeira vez): baixa do estoque,
// 1 selo de fidelidade e receita — só se o pagamento já estiver
// confirmado (paid). Mesma regra no endpoint do dono e no link do
// entregador; a receita é lançada uma única vez por pedido.
async function applyDoneEffects(business, order) {
  const items = (await store.listSafe('gas_order_items', business.id)).filter((i) => i.order_id === order.id);
  await applyStockOnDelivery(order, items);
  if (order.loyalty_stamp_counted !== true) {
    await store.update('gas_orders', order.id, { loyalty_stamp_counted: true });
    await awardLoyaltyStamp(business, order);
  }
  if (order.payment_status === 'paid') await recordOrderRevenue(order);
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
const APP_VERSION = '1.1';
app.get('/api/health', (_req, res) => res.json({ ok: true, mode: store.mode, version: APP_VERSION }));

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
  const products = (await store.listSafe('gas_products', biz.id)).filter((p) => p.available !== false);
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
  const payMethod = ['pix', 'dinheiro', 'cartao', 'na_entrega', 'pix_qr', 'card_online', 'gas_povo_cartao'].includes(paymentMethod) ? paymentMethod : 'pix';
  const wantsGasPovo = items.some((it) => it && it.modality === 'gas_povo');
  if (wantsGasPovo && payMethod !== 'gas_povo_cartao') {
    return res.status(400).json({ error: 'Pedido com Gás do Povo é pago com o cartão do governo — selecione essa forma de pagamento.' });
  }
  if (!wantsGasPovo && payMethod === 'gas_povo_cartao') {
    return res.status(400).json({ error: 'O cartão do governo vale só para o botijão P13 na aba Gás do Povo.' });
  }
  if (payMethod === 'pix' && !biz.pix_key) {
    return res.status(400).json({ error: 'Esta revenda ainda não cadastrou a conta Pix. Escolha outro pagamento ou fale com a revenda.' });
  }
  if ((payMethod === 'pix_qr' || payMethod === 'card_online') && !gatewayPixEnabled(biz)) {
    return res.status(400).json({ error: 'Pagamento online indisponível — a revenda ainda não ativou o gateway (Asaas ou Mercado Pago). Escolha outro pagamento ou fale com a revenda.' });
  }
  // Fora do horário de funcionamento, só pedido agendado passa.
  if (!wantsSchedule) {
    const open = isOpenNow(biz);
    if (!open.open) {
      const t = open.today;
      const msg = open.reason === 'closed_day'
        ? 'A revenda está fechada hoje. Você pode agendar o pedido para outro dia.'
        : `A revenda está fora do horário de atendimento (hoje: ${t.open} às ${t.close}). Você pode agendar o pedido.`;
      return res.status(400).json({ error: msg });
    }
  }

  const products = await store.listSafe('gas_products', biz.id);
  const productById = Object.fromEntries(products.map((p) => [p.id, p]));
  let subtotal = 0;
  let subtotalComum = 0;
  const povoCfg = gasPovoConfig(biz);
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
    const modality = it.modality === 'gas_povo' ? 'gas_povo' : 'comum';
    let mode = it.mode === 'completo' ? 'completo' : 'troca';
    let unit;
    if (modality === 'gas_povo') {
      if (product.kind !== 'p13') return res.status(400).json({ error: 'O Gás do Povo vale só para o botijão de 13 kg (P13).' });
      if (!povoCfg.enabled) return res.status(409).json({ error: 'Esta revenda não está vendendo Gás do Povo no momento.' });
      if (povoCfg.price_cents <= 0) return res.status(409).json({ error: 'A revenda ainda não definiu o preço do Gás do Povo. Fale com a revenda.' });
      mode = 'troca'; // mesmo botijão P13, na troca do vazio
      unit = povoCfg.price_cents;
    } else {
      unit = mode === 'completo' ? Number(product.price_full_cents) : Number(product.price_exchange_cents);
    }
    qtyByProduct[product.id] = (qtyByProduct[product.id] || 0) + qty;
    const lineTotal = unit * qty;
    subtotal += lineTotal;
    if (modality === 'comum') subtotalComum += lineTotal;
    lines.push({ productId: product.id, name: product.name, mode, modality, qty, unit, lineTotal });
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
  // Cupom de desconto (se informado): vale sobre o subtotal; a
  // fidelidade, se também valer, é calculada sobre o que sobrou.
  let discountCents = 0;
  let coupon = null;
  if (req.body.couponCode !== undefined && String(req.body.couponCode || '').trim() !== '') {
    try {
      if (subtotalComum <= 0) return res.status(400).json({ error: 'Cupom não se aplica ao Gás do Povo.' });
      const v = await validateCoupon(biz, req.body.couponCode, String(customerPhone).trim(), subtotalComum);
      coupon = v.coupon;
      discountCents += v.discountCents;
    } catch (e) { return res.status(400).json({ error: e.message }); }
  }
  let loyaltyApplied = false;
  let loyaltyRow = null;
  const program = publicLoyalty(biz);
  if (program.active) {
    loyaltyRow = await getLoyaltyRow(biz.id, String(customerPhone).trim());
    if (loyaltyRow && Number(loyaltyRow.stamps || 0) >= program.goal) {
      const loyaltyDiscount = Math.floor(Math.max(0, subtotalComum - discountCents) * (program.discount_pct / 100));
      if (loyaltyDiscount > 0) { discountCents += loyaltyDiscount; loyaltyApplied = true; }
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
    coupon_code: coupon ? coupon.code : '', coupon_id: coupon ? coupon.id : '',
    total_cents: total, payment_method: payMethod, payment_status: 'pending',
    payment_note: '', receipt_url: '', receipt_mime: '',
    wa_notified_json: [], status: 'received', driver_id: '', driver_token: '',
    scheduled_for: scheduledForIso, has_gas_povo: wantsGasPovo,
    created_at: now, updated_at: now,
  };
  await store.create('gas_orders', order);
  // Pagamento online pelo gateway: a cobrança é criada ANTES dos itens.
  // Se o provedor recusar, o pedido é apagado e o erro dele é devolvido
  // — nunca fica pedido sem cobrança nem cobrança sem pedido.
  let gatewayPix = null;
  let cardCheckout = null;
  if (payMethod === 'pix_qr' || payMethod === 'card_online') {
    try {
      if (payMethod === 'pix_qr') {
        const pix = await createGatewayPix(biz, 'order', order.id, total, `Pedido #${number} — ${biz.name}`, String(customerName).trim(), String(customerPhone).trim(), '', '', req);
        const saved = await store.create('gas_gateway_charges', {
          id: store.uid('gw'), business_id: biz.id, gateway: pix.gateway, charge_id: pix.chargeId,
          ref_kind: 'order', ref_id: order.id, amount_cents: total, status: 'pendente',
          qr_code_image: pix.qrCodeImage || '', pix_copy_paste: pix.pixCopyPaste || '', created_at: now,
        });
        gatewayPix = { ...pix, id: saved.id, amount_cents: total, status: 'pendente' };
      } else {
        cardCheckout = await createCardCheckout(biz, order, req);
      }
    } catch (e) {
      await store.remove('gas_orders', order.id);
      return res.status(400).json({ error: e.message });
    }
  }
  for (const l of lines) {
    await store.create('gas_order_items', {
      id: store.uid('oi'), order_id: order.id, business_id: biz.id,
      product_id: l.productId, name: l.name, mode: l.mode, modality: l.modality,
      unit_price_cents: l.unit, quantity: l.qty, line_total_cents: l.lineTotal,
    });
  }
  // Cartela usada: zera os selos e conta o prêmio ganho (uma única vez).
  if (loyaltyApplied && loyaltyRow) {
    await store.update('gas_loyalty_stamps', loyaltyRow.id, {
      stamps: 0, rewards_earned: Number(loyaltyRow.rewards_earned || 0) + 1, updated_at: now,
    });
  }
  // Aviso automático de pedido recebido (uma única vez, se configurado).
  await maybeNotify(biz, order, 'received', orderNotifyText(biz, order, 'received'));
  // O token do entregador nunca sai em resposta pública.
  const { driver_token, ...publicOrder } = order;
  res.status(201).json({
    order: publicOrder,
    pix: payMethod === 'pix' ? { key: biz.pix_key, type: biz.pix_key_type, holder: biz.pix_holder_name, amount_cents: total } : null,
    gatewayPix,
    cardCheckout,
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
    orders: mine.map((o) => { const { driver_token, ...rest } = o; return { ...rest, items: byOrder[o.id] || [] }; }),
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
  const { driver_token, ...publicOrder } = updated;
  res.json({ order: publicOrder, message: 'Comprovante enviado — aguardando a conferência da revenda.' });
});

// ---------- Link do entregador ----------
// Telefone: compara só os dígitos, aceitando com ou sem o 55 do Brasil
// (o entregador pode digitar 22999997777 ou 552299997777 e casa com o
// cadastro, e vice-versa). DDD 55 não existe, então tirar o 55 inicial
// de um número de 12 ou 13 dígitos é seguro.
function phoneDigits(phone) { return String(phone || '').replace(/\D/g, ''); }
function samePhone(a, b) {
  const da = phoneDigits(a), db = phoneDigits(b);
  if (!da || !db) return false;
  if (da === db) return true;
  const strip55 = (d) => ((d.length === 12 || d.length === 13) && d.startsWith('55') ? d.slice(2) : d);
  return strip55(da) === strip55(db);
}

// Página pública do entregador: sem login, só com o token do pedido.
// O token é aleatório (24 bytes) e não adivinhável; sem ele, nada é
// revelado — token errado, revenda bloqueada/pendente, pedido cancelado
// ou concluído devolvem o mesmo erro genérico, sem dizer se o pedido
// existe. A resposta traz só os dados que a página precisa (nunca o
// token nem pedidos de outros clientes).
const DRIVER_PAYABLE = ['dinheiro', 'cartao', 'na_entrega', 'gas_povo_cartao'];
function driverOrderPublic(order, items, business, driver) {
  return {
    number: order.number,
    business_name: business ? business.name : '',
    business_slug: business ? business.slug : '',
    customer_name: order.customer_name,
    customer_phone: order.customer_phone,
    type: order.type,
    address: order.address_json || null,
    notes: order.notes || '',
    items: (items || []).map((i) => ({
      name: i.name, mode: i.mode, modality: i.modality || 'comum', quantity: i.quantity,
      unit_price_cents: i.unit_price_cents, line_total_cents: i.line_total_cents,
    })),
    subtotal_cents: order.subtotal_cents, delivery_fee_cents: order.delivery_fee_cents,
    discount_cents: order.discount_cents, total_cents: order.total_cents,
    payment_method: order.payment_method, payment_status: order.payment_status,
    has_gas_povo: order.has_gas_povo === true,
    gas_povo_payment_text: business ? String(business.gas_povo_payment_text || '') : '',
    status: order.status, driver_name: driver ? driver.name : '',
    scheduled_for: order.scheduled_for || '',
  };
}
async function driverOrderRefresh(order) {
  const business = await store.getBusinessById(order.business_id);
  const items = (await store.listSafe('gas_order_items', order.business_id)).filter((i) => i.order_id === order.id);
  const driver = order.driver_id ? await store.get('gas_drivers', order.driver_id) : null;
  return driverOrderPublic(order, items, business, driver);
}
async function findDriverOrder(token) {
  if (!token || !/^[0-9a-f]{32,64}$/.test(token)) return null;
  return store.findOrderByDriverToken(token);
}
app.get('/api/public/driver-order', async (req, res) => {
  const order = await findDriverOrder(String(req.query.token || '').trim());
  if (!order) return res.status(404).json({ error: 'Link inválido ou expirado.' });
  if (order.status === 'cancelled' || order.status === 'done') return res.status(404).json({ error: 'Link inválido ou expirado.' });
  const business = await store.getBusinessById(order.business_id);
  if (!business || business.status === 'blocked' || business.approved === false) return res.status(404).json({ error: 'Link inválido ou expirado.' });
  res.json({ order: await driverOrderRefresh(order) });
});
app.post('/api/public/driver-order/:token/confirm', async (req, res) => {
  const order = await findDriverOrder(String(req.params.token || '').trim());
  if (!order) return res.status(404).json({ error: 'Link inválido ou expirado.' });
  if (order.status === 'cancelled') return res.status(404).json({ error: 'Link inválido ou expirado.' });
  const business = await store.getBusinessById(order.business_id);
  if (!business || business.status === 'blocked' || business.approved === false) return res.status(404).json({ error: 'Link inválido ou expirado.' });
  const action = String(req.body.action || '');
  const now = new Date().toISOString();
  if (action === 'out') {
    // Saiu para entrega: só pedido de entrega, em preparo (ou pronto).
    if (order.status === 'done') return res.status(409).json({ error: 'Pedido já concluído.' });
    if (order.type !== 'delivery' || !['preparing', 'ready'].includes(order.status)) {
      return res.status(409).json({ error: 'Este pedido não pode sair para entrega agora.' });
    }
    const updated = await store.update('gas_orders', order.id, { status: 'out', updated_at: now });
    await maybeNotify(business, updated, 'out', orderNotifyText(business, updated, 'out'));
    return res.json({ order: await driverOrderRefresh(updated) });
  }
  if (action === 'done') {
    // Entrega concluída: só de "saiu para entrega"; mesmos efeitos da
    // conclusão pelo dono (estoque, selo, receita se já estiver pago).
    if (order.status === 'done') return res.status(409).json({ error: 'Pedido já concluído.' });
    if (order.status !== 'out') return res.status(409).json({ error: 'Este pedido ainda não saiu para entrega.' });
    const updated = await store.update('gas_orders', order.id, { status: 'done', updated_at: now });
    await applyDoneEffects(business, updated);
    await maybeNotify(business, updated, 'done', orderNotifyText(business, updated, 'done'));
    return res.json({ order: await driverOrderRefresh(updated) });
  }
  if (action === 'paid') {
    // Pagamento recebido: só dinheiro, maquininha ou pagar na entrega,
    // com pagamento ainda pendente. Pix NUNCA passa por aqui — Pix
    // manual é conferido pelo dono e Pix por gateway é automático.
    // Vale também depois da entrega concluída (o entregador recebe o
    // dinheiro na porta); se o pedido já estiver concluído, a receita
    // entra no Financeiro na hora, igual ao "Confirmar pagamento" do dono.
    if (!DRIVER_PAYABLE.includes(order.payment_method)) {
      return res.status(409).json({ error: 'Este pagamento não é confirmado pelo entregador (Pix é conferido pelo dono).' });
    }
    if (order.payment_status !== 'pending') return res.status(409).json({ error: 'Este pagamento já foi confirmado.' });
    const updated = await store.update('gas_orders', order.id, { payment_status: 'paid', payment_note: '', updated_at: now });
    if (updated.status === 'done') await recordOrderRevenue(updated);
    return res.json({ order: await driverOrderRefresh(updated) });
  }
  return res.status(400).json({ error: 'Ação inválida.' });
});

// ---------- Minhas entregas (entregador, sem login) ----------
// O entregador se identifica pelo WhatsApp (mesmo modelo do "Meus
// pedidos" do cliente): o telefone digitado casa com o cadastro de
// entregadores da revenda (com ou sem o 55). A resposta traz só os
// pedidos de entrega em aberto atribuídos a ele, cada um com o token
// do próprio pedido — nunca tokens de pedidos de outros entregadores
// nem dados de outros entregadores. Número não cadastrado vê lista
// vazia (o front mostra "nenhuma entrega"), sem revelar cadastros.
app.get('/api/public/driver-deliveries', async (req, res) => {
  const { slug, phone } = req.query;
  const biz = slug ? await store.getBusinessBySlug(String(slug)) : null;
  if (!biz) return res.status(404).json({ error: 'Revenda não encontrada.' });
  if (biz.status === 'blocked' || biz.approved === false) return res.status(404).json({ error: 'Revenda não encontrada.' });
  if (!phone || phoneDigits(phone).length < 8) return res.status(400).json({ error: 'Informe o WhatsApp.' });
  const drivers = await store.listSafe('gas_drivers', biz.id);
  const me = drivers.find((d) => samePhone(d.phone, phone));
  if (!me) return res.json({ driver: null, deliveries: [] });
  const all = await store.listSafe('gas_orders', biz.id);
  const mine = all.filter((o) => o.driver_id === me.id && o.type === 'delivery' && o.status !== 'cancelled' && o.status !== 'done');
  const items = await store.listSafe('gas_order_items', biz.id);
  const byOrder = {};
  for (const it of items) (byOrder[it.order_id] = byOrder[it.order_id] || []).push(it);
  res.json({
    driver: { id: me.id, name: me.name },
    deliveries: mine.map((o) => ({ ...driverOrderPublic(o, byOrder[o.id] || [], biz, me), token: o.driver_token || '' })),
  });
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
    gas_povo_enabled: true, gas_povo_price_cents: 0, gas_povo_text: '', gas_povo_payment_text: '',
    created_at: new Date().toISOString(),
  };
  await store.createBusiness(biz);
  // Catálogo padrão: a revenda nova já nasce com P13, P45 e água 20 L
  // (preços da demo), INATIVOS — o dono só ativa os que vende.
  await seedDefaultProducts(biz.id);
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
  const strFields = ['name', 'owner_name', 'whatsapp', 'description', 'address', 'hero_title', 'hero_subtitle', 'pix_key_type', 'pix_key', 'pix_holder_name', 'gas_povo_text', 'gas_povo_payment_text'];
  for (const f of strFields) if (req.body[f] !== undefined) patch[f] = String(req.body[f] || '').trim();
  if (req.body.brand_color !== undefined) {
    const c = String(req.body.brand_color || '').trim();
    if (c && !validBrandColor(c)) return res.status(400).json({ error: 'Cor inválida — use o formato #RRGGBB (ex.: #dc2626).' });
    patch.brand_color = c || DEFAULT_BRAND_COLOR;
  }
  const intFields = ['delivery_fee_cents', 'min_order_cents', 'gas_povo_price_cents'];
  for (const f of intFields) {
    if (req.body[f] !== undefined) patch[f] = Math.max(0, parseInt(req.body[f], 10) || 0);
  }
  if (req.body.gas_povo_enabled !== undefined) patch.gas_povo_enabled = req.body.gas_povo_enabled === true || req.body.gas_povo_enabled === 'true';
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
  if (req.body.hours !== undefined) {
    patch.hours_json = JSON.stringify(parseHours(req.body.hours));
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
  if (status === 'done' && !wasDone) await applyDoneEffects(req.business, updated);
  // Aviso automático de mudança de status (uma única vez, se configurado).
  const notifyEvent = { preparing: 'preparing', ready: 'ready', out: 'out', done: 'done' }[status];
  if (notifyEvent) {
    await maybeNotify(req.business, updated, notifyEvent, orderNotifyText(req.business, updated, notifyEvent));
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
  // Ao atribuir um entregador a um pedido sem link, o token já nasce
  // aqui — a entrega aparece no aplicativo do entregador ("Minhas
  // entregas") sem o dono precisar gerar o link. O botão de WhatsApp
  // continua existindo como alternativa. Remover o entregador não
  // apaga o token que já existe.
  const patch = { driver_id: driverId, updated_at: new Date().toISOString() };
  if (driverId && !cur.driver_token && cur.status !== 'cancelled' && cur.status !== 'done') {
    patch.driver_token = crypto.randomBytes(24).toString('hex');
  }
  const updated = await store.update('gas_orders', cur.id, patch);
  res.json({ order: updated });
});

// Link do entregador: gera um token aleatório e não adivinhável para o
// pedido. Gerar de novo invalida o link anterior (só há um token por
// pedido). O link em si é montado no navegador (#entregador-<token>).
app.post('/api/owner/orders/:id/driver-link', authOwner, async (req, res) => {
  const cur = await store.get('gas_orders', req.params.id);
  if (!cur || cur.business_id !== req.business.id) return res.status(404).json({ error: 'Pedido não encontrado.' });
  if (cur.status === 'cancelled') return res.status(409).json({ error: 'Pedido cancelado não precisa de link do entregador.' });
  if (cur.status === 'done') return res.status(409).json({ error: 'Pedido já concluído — não precisa de link do entregador.' });
  const token = crypto.randomBytes(24).toString('hex');
  const updated = await store.update('gas_orders', cur.id, { driver_token: token, updated_at: new Date().toISOString() });
  const driver = cur.driver_id ? await store.get('gas_drivers', cur.driver_id) : null;
  res.json({ order: updated, token, driver_phone: driver ? (driver.phone || '') : '' });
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

// ---------- Cupons de desconto (público: validar no checkout) ----------
app.post('/api/public/coupons/validate', async (req, res) => {
  const { slug, code, phone, subtotalCents } = req.body;
  const biz = slug ? await store.getBusinessBySlug(String(slug)) : null;
  if (!biz) return res.status(404).json({ error: 'Revenda não encontrada.' });
  if (blockedCheck(biz, res)) return;
  if (pendingCheck(biz, res)) return;
  try {
    const { coupon, discountCents } = await validateCoupon(biz, code, phone ? String(phone).trim() : '', Number(subtotalCents) || 0);
    res.json({ valid: true, coupon: publicCoupon(coupon), discountCents });
  } catch (e) { res.status(400).json({ error: e.message }); }
});

// ---------- Integrações (dono): WhatsApp + Asaas + Mercado Pago ----------
// Segredos nunca voltam em texto claro: a tela mostra só os últimos 4
// caracteres e campo em branco mantém a chave salva.
const WA_NOTIFY_DEFAULTS = { wa_notify_received: true, wa_notify_preparing: true, wa_notify_ready: true, wa_notify_out: true, wa_notify_done: false, wa_notify_return: true };
const INTEGRATION_FIELDS = ['wa_provider', 'wa_base_url', 'wa_instance', 'wa_phone_id',
  'wa_notify_received', 'wa_notify_preparing', 'wa_notify_ready', 'wa_notify_out', 'wa_notify_done', 'wa_notify_return',
  'asaas_env', 'asaas_enabled', 'mp_enabled'];
const INTEGRATION_SECRETS = ['wa_secret', 'asaas_api_key', 'mp_access_token'];
function publicIntegrations(biz) {
  const out = {};
  for (const f of INTEGRATION_FIELDS) {
    if (biz[f] !== undefined && biz[f] !== null) out[f] = biz[f];
    else if (WA_NOTIFY_DEFAULTS[f] !== undefined) out[f] = WA_NOTIFY_DEFAULTS[f];
    else if (f.endsWith('_enabled')) out[f] = false;
    else if (f === 'asaas_env') out[f] = 'sandbox';
    else out[f] = '';
  }
  for (const f of INTEGRATION_SECRETS) out[`${f}_masked`] = maskSecret(biz[f]);
  return out;
}
app.get('/api/owner/integrations', authOwner, async (req, res) => {
  res.json({ integrations: publicIntegrations(req.business) });
});
app.post('/api/owner/integrations', authOwner, async (req, res) => {
  const patch = {};
  for (const f of INTEGRATION_FIELDS) {
    if (req.body[f] === undefined) continue;
    if (f.startsWith('wa_notify') || f.endsWith('_enabled')) patch[f] = req.body[f] === true || req.body[f] === 'true';
    else if (f === 'wa_provider') patch[f] = ['none', 'evolution', 'zapi', 'meta'].includes(String(req.body[f])) ? String(req.body[f]) : 'none';
    else if (f === 'asaas_env') patch[f] = req.body[f] === 'producao' ? 'producao' : 'sandbox';
    else patch[f] = String(req.body[f] || '').trim();
  }
  // Chaves: valor vazio ou mascarado = manter a chave já salva.
  for (const f of INTEGRATION_SECRETS) {
    const v = req.body[f];
    if (v !== undefined && String(v).trim() !== '' && !String(v).startsWith('••••')) patch[f] = String(v).trim();
  }
  const updated = await store.updateBusiness(req.business.id, patch);
  res.json({ integrations: publicIntegrations(updated) });
});
app.post('/api/owner/whatsapp-test', authOwner, async (req, res) => {
  const to = String(req.body.to || req.business.whatsapp || '').trim();
  if (!to) return res.status(400).json({ error: 'Informe o número para o teste (ou cadastre o WhatsApp da revenda).' });
  try {
    await sendWhatsApp(req.business, to, `Teste do app ${req.business.name}: sua integração de WhatsApp está funcionando!`);
    res.json({ ok: true, message: 'Mensagem de teste enviada. Confira no WhatsApp.' });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});
// Lembrete de retorno (cliente 20+ dias sem pedir): enviado pelo botão
// do dono em Clientes, pelo provedor configurado — não abre o wa.me.
app.post('/api/owner/customers/return-reminder', authOwner, async (req, res) => {
  const phone = String(req.body.phone || '').trim();
  const name = String(req.body.name || '').trim();
  if (!phone) return res.status(400).json({ error: 'Informe o WhatsApp do cliente.' });
  if (req.business.wa_notify_return === false) return res.status(400).json({ error: 'O lembrete de retorno está desativado em Integrações.' });
  try {
    await sendWhatsApp(req.business, phone, `Olá ${name || 'cliente'}! Aqui é da ${req.business.name} — faz tempo que você não pede gás. Precisando de um botijão?`);
    res.json({ ok: true, message: 'Lembrete enviado no WhatsApp.' });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// ---------- Cobrança Pix do gateway (dono) ----------
app.get('/api/owner/gateway/charges', authOwner, async (req, res) => {
  const refKind = String(req.query.ref_kind || '');
  const refId = String(req.query.ref_id || '');
  if (refKind !== 'order' || !refId) return res.status(400).json({ error: 'Informe o pedido (ref_kind=order e ref_id).' });
  const list = await store.gatewayChargesForRef(req.business.id, refKind, refId);
  res.json({ charges: list.map((g) => ({ id: g.id, gateway: g.gateway, charge_id: g.charge_id, amount_cents: g.amount_cents, status: g.status, qrCodeImage: g.qr_code_image || '', pixCopyPaste: g.pix_copy_paste || '', created_at: g.created_at })) });
});
app.post('/api/owner/gateway/pix', authOwner, async (req, res) => {
  const biz = req.business;
  const orderId = String(req.body.orderId || req.body.id || '');
  const gateway = String(req.body.gateway || '');
  const order = await store.get('gas_orders', orderId);
  if (!order || order.business_id !== biz.id) return res.status(404).json({ error: 'Pedido não encontrado.' });
  if (order.status === 'cancelled') return res.status(400).json({ error: 'Pedido cancelado não pode ser cobrado.' });
  if (order.payment_status === 'paid') return res.status(400).json({ error: 'Este pedido já está pago.' });
  const amountCents = Number(order.total_cents) || 0;
  if (!amountCents) return res.status(400).json({ error: 'O valor é R$ 0,00 — não há o que cobrar via Pix.' });
  if (gateway && !['asaas', 'mercadopago'].includes(gateway)) return res.status(400).json({ error: 'Escolha Asaas ou Mercado Pago.' });
  if (gateway === 'asaas' && !(biz.asaas_enabled && biz.asaas_api_key)) return res.status(400).json({ error: 'Pagamento via Asaas não está ativo. Ative em Integrações.' });
  if (gateway === 'mercadopago' && !(biz.mp_enabled && biz.mp_access_token)) return res.status(400).json({ error: 'Pagamento via Mercado Pago não está ativo. Ative em Integrações.' });
  if (!gateway && !gatewayPixEnabled(biz)) return res.status(400).json({ error: 'Nenhum gateway ativo. Ative Asaas ou Mercado Pago em Integrações.' });
  try {
    const pix = await createGatewayPix(biz, 'order', order.id, amountCents, `Pedido #${order.number} — ${biz.name}`, order.customer_name, order.customer_phone, '', gateway, req);
    const saved = await store.create('gas_gateway_charges', {
      id: store.uid('gw'), business_id: biz.id, gateway: pix.gateway, charge_id: pix.chargeId,
      ref_kind: 'order', ref_id: order.id, amount_cents: amountCents, status: 'pendente',
      qr_code_image: pix.qrCodeImage || '', pix_copy_paste: pix.pixCopyPaste || '', created_at: new Date().toISOString(),
    });
    res.status(201).json({ ...pix, id: saved.id, amount_cents: amountCents, status: 'pendente' });
  } catch (e) {
    // Nunca registra a chave: só o gateway e a mensagem do provedor.
    console.error(`[gateway ${gateway || 'auto'}]`, e.message);
    res.status(400).json({ error: e.message });
  }
});

// ---------- Webhooks dos gateways (sem login; validados no provedor) ----------
// O corpo do webhook nunca é confiado sozinho: o pagamento só é
// confirmado depois de consultar o Asaas / Mercado Pago com a chave da
// revenda. Sem chave da revenda, o webhook não confirma nada.
app.post('/api/webhooks/asaas', async (req, res) => {
  try {
    const payment = req.body && req.body.payment;
    const event = req.body && req.body.event;
    if (!payment || !payment.id) return res.json({ ok: true });
    if (!['PAYMENT_RECEIVED', 'PAYMENT_CONFIRMED'].includes(event) && !['RECEIVED', 'CONFIRMED'].includes(payment.status)) return res.json({ ok: true });
    const ref = parseGatewayRef(payment.externalReference);
    if (!ref || ref.kind !== 'order') return res.json({ ok: true });
    const target = await store.get('gas_orders', ref.id);
    if (!target) return res.json({ ok: true });
    const biz = await store.getBusinessById(target.business_id);
    if (!biz || !biz.asaas_api_key) return res.json({ ok: true });
    const confirmed = await asaasFetch(biz, `/payments/${payment.id}`);
    if (!['RECEIVED', 'CONFIRMED'].includes(confirmed.status)) return res.json({ ok: true });
    await confirmGatewayPayment(biz, ref.kind, ref.id);
    res.json({ ok: true });
  } catch (e) { console.error('[webhook asaas]', e.message); res.json({ ok: true }); }
});
app.post('/api/webhooks/mercadopago', async (req, res) => {
  try {
    const paymentId = (req.body && req.body.data && req.body.data.id) || (req.body && req.body.id);
    if (!paymentId) return res.json({ ok: true });
    // O token da revenda só é conhecido pelo external_reference — o MP
    // envia o id e o servidor tenta cada revenda com gateway ativo.
    const businesses = await store.listBusinesses();
    for (const biz of businesses) {
      if (!biz.mp_enabled || !biz.mp_access_token) continue;
      let payment;
      try { payment = await mpFetch(biz, `/v1/payments/${paymentId}`); } catch { continue; }
      const ref = parseGatewayRef(payment.external_reference);
      if (!ref || ref.kind !== 'order') continue;
      const target = await store.get('gas_orders', ref.id);
      if (!target || target.business_id !== biz.id) continue;
      if (payment.status !== 'approved') continue;
      await confirmGatewayPayment(biz, ref.kind, ref.id);
      break;
    }
    res.json({ ok: true });
  } catch (e) { console.error('[webhook mp]', e.message); res.json({ ok: true }); }
});

// ---------- Cupons de desconto (dono) ----------
app.get('/api/owner/coupons', authOwner, async (req, res) => {
  const coupons = await store.listSafe('gas_coupons', req.business.id);
  res.json({ coupons: coupons.map(publicCoupon) });
});
app.post('/api/owner/coupons', authOwner, async (req, res) => {
  const { patch, error } = parseCouponBody(req.body);
  if (error) return res.status(400).json({ error });
  const existing = await store.listSafe('gas_coupons', req.business.id);
  if (existing.some((c) => normalizeCouponCode(c.code) === patch.code)) {
    return res.status(409).json({ error: `Já existe um cupom com o código "${patch.code}".` });
  }
  const coupon = {
    id: store.uid('cpn'), business_id: req.business.id,
    active: true, created_at: new Date().toISOString(), ...patch,
  };
  await store.create('gas_coupons', coupon);
  res.status(201).json({ coupon: publicCoupon(coupon) });
});
app.put('/api/owner/coupons/:id', authOwner, async (req, res) => {
  const cur = await store.get('gas_coupons', req.params.id);
  if (!cur || cur.business_id !== req.business.id) return res.status(404).json({ error: 'Cupom não encontrado.' });
  const { patch, error } = parseCouponBody({ ...cur, ...req.body });
  if (error) return res.status(400).json({ error });
  const existing = await store.listSafe('gas_coupons', req.business.id);
  if (existing.some((c) => c.id !== cur.id && normalizeCouponCode(c.code) === patch.code)) {
    return res.status(409).json({ error: `Já existe um cupom com o código "${patch.code}".` });
  }
  res.json({ coupon: publicCoupon(await store.update('gas_coupons', cur.id, patch)) });
});
app.delete('/api/owner/coupons/:id', authOwner, async (req, res) => {
  const cur = await store.get('gas_coupons', req.params.id);
  if (!cur || cur.business_id !== req.business.id) return res.status(404).json({ error: 'Cupom não encontrado.' });
  await store.remove('gas_coupons', cur.id);
  res.json({ ok: true });
});

// ---------- Relatórios (dono) ----------
// Contagem honesta, igual ao Financeiro: pedido cancelado NÃO entra em
// vendas nem no ticket médio; os valores são líquidos (total_cents já
// vem com o desconto do cupom — o Financeiro lança o mesmo valor).
// A data do pedido é a data em que ele foi feito (created_at), no fuso
// de São Paulo. Tudo é filtrado por business_id do token.
function spDateParts(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: BIZ_TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d);
  const get = (t) => (parts.find((p) => p.type === t) || {}).value || '';
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    date_br: `${get('day')}/${get('month')}/${get('year')}`,
    hour: Number(get('hour')),
    time: `${get('hour')}:${get('minute')}`,
  };
}
function isValidDateStr(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s || ''))) return false;
  const [y, m, d] = String(s).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}
function addDaysStr(dateStr, days) {
  const dt = new Date(`${dateStr}T12:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}
function parseReportQuery(req) {
  const today = spDateParts(new Date().toISOString()).date;
  const to = String(req.query.to || today).trim();
  const from = String(req.query.from || addDaysStr(today, -29)).trim();
  if (!isValidDateStr(from) || !isValidDateStr(to)) return { error: 'Período inválido — use datas no formato AAAA-MM-DD.' };
  if (from > to) return { error: 'A data inicial não pode ser depois da data final.' };
  const days = Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86400000) + 1;
  if (days > 366) return { error: 'O período pode ter no máximo 366 dias.' };
  const inactiveDays = req.query.inactiveDays === undefined ? 30 : parseInt(req.query.inactiveDays, 10);
  if (Number.isNaN(inactiveDays) || inactiveDays < 1 || inactiveDays > 365) {
    return { error: 'Dias sem pedir precisa ser de 1 a 365.' };
  }
  return { from, to, inactiveDays };
}
async function buildReport(businessId, from, to, inactiveDays) {
  const orders = await store.listSafe('gas_orders', businessId);
  const items = await store.listSafe('gas_order_items', businessId);
  const drivers = await store.listSafe('gas_drivers', businessId);
  const byOrder = {};
  for (const it of items) (byOrder[it.order_id] = byOrder[it.order_id] || []).push(it);
  const inPeriod = (o) => {
    const p = spDateParts(o.created_at);
    return p && p.date >= from && p.date <= to;
  };
  const valid = orders.filter((o) => inPeriod(o) && o.status !== 'cancelled');
  const cancelledCount = orders.filter((o) => inPeriod(o) && o.status === 'cancelled').length;
  const totalCents = valid.reduce((s, o) => s + (Number(o.total_cents) || 0), 0);
  const paidCents = valid.filter((o) => o.payment_status === 'paid').reduce((s, o) => s + (Number(o.total_cents) || 0), 0);
  const gasPovoCents = valid.reduce((s, o) => s + (byOrder[o.id] || [])
    .filter((i) => i.modality === 'gas_povo')
    .reduce((a, i) => a + (Number(i.line_total_cents) || 0), 0), 0);
  const byType = { delivery: 0, pickup: 0 };
  for (const o of valid) if (byType[o.type] !== undefined) byType[o.type] += 1;
  const byStatus = {};
  for (const o of valid) byStatus[o.status] = (byStatus[o.status] || 0) + 1;
  const topMap = {};
  for (const o of valid) {
    for (const it of byOrder[o.id] || []) {
      const key = `${it.product_id ? `prod:${it.product_id}` : `name:${it.name}`}:${it.modality || 'comum'}`;
      if (!topMap[key]) topMap[key] = { name: it.modality === 'gas_povo' ? `${it.name} — Gás do Povo` : it.name, quantity: 0, total_cents: 0 };
      topMap[key].quantity += Number(it.quantity) || 0;
      topMap[key].total_cents += Number(it.line_total_cents) || 0;
    }
  }
  const topItems = Object.values(topMap)
    .map((t) => ({ ...t, avg_unit_cents: t.quantity ? Math.round(t.total_cents / t.quantity) : 0 }))
    .sort((a, b) => (b.quantity - a.quantity) || (b.total_cents - a.total_cents) || a.name.localeCompare(b.name, 'pt-BR'));
  const driverById = Object.fromEntries(drivers.map((d) => [d.id, d]));
  const driverMap = {};
  for (const o of valid) {
    if (!o.driver_id) continue;
    const d = driverById[o.driver_id];
    const key = o.driver_id;
    if (!driverMap[key]) driverMap[key] = { driver_id: key, name: d ? d.name : 'Sem nome', orders: 0, done: 0, total_cents: 0 };
    driverMap[key].orders += 1;
    if (o.status === 'done') driverMap[key].done += 1;
    driverMap[key].total_cents += Number(o.total_cents) || 0;
  }
  const byDriver = Object.values(driverMap).sort((a, b) => b.orders - a.orders);
  const peakHours = Array.from({ length: 24 }, (_, hour) => ({ hour, orders: 0 }));
  for (const o of valid) {
    const p = spDateParts(o.created_at);
    if (p) peakHours[p.hour].orders += 1;
  }
  const today = spDateParts(new Date().toISOString()).date;
  const custMap = {};
  for (const o of orders) {
    if (o.status === 'cancelled') continue;
    const key = o.customer_phone;
    if (!custMap[key]) custMap[key] = { name: o.customer_name, phone: key, orders: 0, total_paid_cents: 0, last_order_at: '' };
    custMap[key].orders += 1;
    if (o.payment_status === 'paid') custMap[key].total_paid_cents += Number(o.total_cents) || 0;
    if (String(o.created_at) > String(custMap[key].last_order_at)) {
      custMap[key].last_order_at = o.created_at;
      custMap[key].name = o.customer_name;
    }
  }
  const inactiveCustomers = Object.values(custMap).map((c) => {
    const last = spDateParts(c.last_order_at);
    const daysSince = last ? Math.round((Date.parse(`${today}T12:00:00Z`) - Date.parse(`${last.date}T12:00:00Z`)) / 86400000) : null;
    return { ...c, last_order_date: last ? last.date : '', last_order_date_br: last ? last.date_br : '', days_since_last_order: daysSince };
  }).filter((c) => c.days_since_last_order !== null && c.days_since_last_order > inactiveDays)
    .sort((a, b) => b.days_since_last_order - a.days_since_last_order);
  const ordersOut = [...valid].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))).map((o) => {
    const p = spDateParts(o.created_at);
    return {
      number: o.number, date: p ? p.date : '', date_br: p ? p.date_br : '', time: p ? p.time : '',
      customer_name: o.customer_name, customer_phone: o.customer_phone,
      type: o.type, status: o.status, payment_method: o.payment_method, payment_status: o.payment_status,
      subtotal_cents: Number(o.subtotal_cents) || 0,
      discount_cents: Number(o.discount_cents) || 0,
      delivery_fee_cents: Number(o.delivery_fee_cents) || 0,
      total_cents: Number(o.total_cents) || 0,
      coupon_code: o.coupon_code || '', has_gas_povo: o.has_gas_povo === true,
      driver_name: (driverById[o.driver_id] || {}).name || '',
      items_summary: (byOrder[o.id] || []).map((i) => `${i.quantity}× ${i.name}${i.modality === 'gas_povo' ? ' (Gás do Povo)' : ''}`).join('; '),
    };
  });
  return {
    period: { from, to, inactive_days: inactiveDays },
    summary: {
      orders_count: valid.length,
      cancelled_count: cancelledCount,
      total_cents: totalCents,
      paid_cents: paidCents,
      avg_ticket_cents: valid.length ? Math.round(totalCents / valid.length) : 0,
      discount_cents: valid.reduce((s, o) => s + (Number(o.discount_cents) || 0), 0),
      delivery_fee_cents: valid.reduce((s, o) => s + (Number(o.delivery_fee_cents) || 0), 0),
      gas_povo_cents: gasPovoCents,
      gas_comum_cents: totalCents - gasPovoCents,
      by_type: byType,
      by_status: byStatus,
    },
    top_items: topItems,
    by_driver: byDriver,
    peak_hours: peakHours,
    inactive_customers: inactiveCustomers,
    orders: ordersOut,
  };
}
app.get('/api/owner/reports', authOwner, async (req, res) => {
  const q = parseReportQuery(req);
  if (q.error) return res.status(400).json({ error: q.error });
  res.json(await buildReport(req.business.id, q.from, q.to, q.inactiveDays));
});
function csvCell(v) {
  const s = String(v == null ? '' : v);
  return /[;"\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function csvRes(res, filename, header, rows) {
  const lines = [header.map(csvCell).join(';'), ...rows.map((r) => r.map(csvCell).join(';'))];
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(`\ufeff${lines.join('\n')}`);
}
app.get('/api/owner/reports/export.csv', authOwner, async (req, res) => {
  const q = parseReportQuery(req);
  if (q.error) return res.status(400).json({ error: q.error });
  const r = await buildReport(req.business.id, q.from, q.to, q.inactiveDays);
  const type = String(req.query.type || 'orders');
  if (type === 'top_items') {
    return csvRes(res, 'relatorio-mais-vendidos.csv',
      ['Produto', 'Quantidade', 'Total (R$)', 'Preço médio (R$)'],
      r.top_items.map((t) => [t.name, t.quantity, (t.total_cents / 100).toFixed(2).replace('.', ','), (t.avg_unit_cents / 100).toFixed(2).replace('.', ',')]));
  }
  if (type === 'inactive') {
    return csvRes(res, 'relatorio-clientes-inativos.csv',
      ['Cliente', 'WhatsApp', 'Pedidos', 'Total pago (R$)', 'Último pedido', 'Dias sem pedir'],
      r.inactive_customers.map((c) => [c.name, c.phone, c.orders, (c.total_paid_cents / 100).toFixed(2).replace('.', ','), c.last_order_date_br, c.days_since_last_order]));
  }
  if (type === 'drivers') {
    return csvRes(res, 'relatorio-entregadores.csv',
      ['Entregador', 'Pedidos', 'Concluídos', 'Total (R$)'],
      r.by_driver.map((d) => [d.name, d.orders, d.done, (d.total_cents / 100).toFixed(2).replace('.', ',')]));
  }
  return csvRes(res, 'relatorio-pedidos.csv',
    ['Pedido', 'Data', 'Hora', 'Cliente', 'WhatsApp', 'Tipo', 'Status', 'Pagamento', 'Situação', 'Subtotal (R$)', 'Desconto (R$)', 'Taxa (R$)', 'Total (R$)', 'Cupom', 'Gás do Povo', 'Entregador', 'Itens'],
    r.orders.map((o) => [o.number, o.date_br, o.time, o.customer_name, o.customer_phone, o.type === 'delivery' ? 'Entrega' : 'Retirada', o.status, o.payment_method, o.payment_status, (o.subtotal_cents / 100).toFixed(2).replace('.', ','), (o.discount_cents / 100).toFixed(2).replace('.', ','), (o.delivery_fee_cents / 100).toFixed(2).replace('.', ','), (o.total_cents / 100).toFixed(2).replace('.', ','), o.coupon_code, o.has_gas_povo ? 'Sim' : 'Não', o.driver_name, o.items_summary]));
});

// ---------- Importação de estoque por planilha ----------
// Colunas aceitas (primeira linha). Produto, Cheios e Vazios são as
// principais; Estoque mínimo é opcional. A importação só atualiza
// produtos que já existem (comparação por nome, sem diferenciar
// maiúscula/minúscula nem acentos) — nada é apagado e nenhum produto
// novo é criado. A aplicação só acontece depois da prévia confirmada.
function normText(v) {
  return String(v == null ? '' : v).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim().replace(/\s+/g, ' ');
}
const STOCK_COLS = {
  name: ['produto', 'item', 'nome'],
  stockFull: ['cheios', 'botijoes cheios', 'botijões cheios', 'quantidade cheios', 'estoque cheios'],
  stockEmpty: ['vazios', 'vasilhames vazios', 'quantidade vazios', 'estoque vazios'],
  minStock: ['estoque minimo', 'estoque min', 'minimo', 'min'],
};
function parseSheetNumber(v) {
  if (v == null || v === '') return NaN;
  if (typeof v === 'number') return v;
  const s = String(v).replace(/R\$\s*/i, '').trim().replace(',', '.').replace(/[^0-9.\-]/g, '');
  return s === '' || s === '-' || s === '.' ? NaN : parseFloat(s);
}
function parseStockSheet(buffer) {
  const wb = XLSX.read(buffer, { type: 'buffer' });
  const ws = wb.Sheets[wb.SheetNames[0]];
  if (!ws) return { error: 'A planilha não tem nenhuma aba.' };
  const aoa = XLSX.utils.sheet_to_json(ws, { header: 1, defval: null, raw: true });
  if (!aoa.length) return { error: 'A planilha está vazia.' };
  let headerIdx = -1; let colIdx = null;
  for (let i = 0; i < Math.min(aoa.length, 5); i++) {
    const cells = (aoa[i] || []).map((c) => normText(c));
    const idx = {};
    for (const [key, aliases] of Object.entries(STOCK_COLS)) idx[key] = cells.findIndex((c) => aliases.includes(c));
    if (idx.name >= 0 && (idx.stockFull >= 0 || idx.stockEmpty >= 0)) { headerIdx = i; colIdx = idx; break; }
  }
  if (headerIdx < 0) return { error: 'Não encontrei as colunas esperadas. A primeira linha precisa ter pelo menos "Produto" e "Cheios" ou "Vazios" (opcional: "Estoque mínimo").' };
  const rows = []; const seen = new Set();
  for (let r = headerIdx + 1; r < aoa.length; r++) {
    const line = aoa[r] || [];
    if (line.every((c) => c == null || String(c).trim() === '')) continue;
    const name = String(line[colIdx.name] == null ? '' : line[colIdx.name]).trim();
    if (!name) continue;
    const key = normText(name);
    if (seen.has(key)) { rows.push({ name, invalid: true, message: 'Produto repetido na planilha — só a primeira linha será aplicada.' }); continue; }
    seen.add(key);
    const row = { name };
    if (colIdx.stockFull >= 0) {
      const v = parseSheetNumber(line[colIdx.stockFull]);
      if (Number.isNaN(v) || v < 0) { rows.push({ name, invalid: true, message: 'Quantidade de cheios inválida — informe um número maior ou igual a zero.' }); continue; }
      row.stockFull = Math.floor(v);
    }
    if (colIdx.stockEmpty >= 0) {
      const v = parseSheetNumber(line[colIdx.stockEmpty]);
      if (Number.isNaN(v) || v < 0) { rows.push({ name, invalid: true, message: 'Quantidade de vazios inválida — informe um número maior ou igual a zero.' }); continue; }
      row.stockEmpty = Math.floor(v);
    }
    if (colIdx.minStock >= 0) {
      const min = parseSheetNumber(line[colIdx.minStock]);
      if (!Number.isNaN(min) && min >= 0) row.minStock = Math.floor(min);
    }
    rows.push(row);
  }
  return { rows };
}
app.get('/api/owner/stock/template', authOwner, async (req, res) => {
  const products = await store.listSafe('gas_products', req.business.id);
  const aoa = [['Produto', 'Cheios', 'Vazios', 'Estoque mínimo']];
  for (const p of products) aoa.push([p.name, Number(p.stock_full) || 0, Number(p.stock_empty) || 0, Number(p.min_stock) || 0]);
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = [{ wch: 28 }, { wch: 10 }, { wch: 10 }, { wch: 16 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Estoque');
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="modelo-estoque.xlsx"');
  res.send(buf);
});
app.post('/api/owner/stock/import/preview', authOwner, sheetUpload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Escolha um arquivo .xlsx, .xls ou .csv.' });
  let parsed;
  try { parsed = parseStockSheet(req.file.buffer); } catch (e) {
    return res.status(400).json({ error: 'Não consegui ler essa planilha. Verifique se o arquivo não está corrompido e tente de novo.' });
  }
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  if (!parsed.rows.length) return res.status(400).json({ error: 'A planilha não tem linhas de produtos para importar.' });
  const products = await store.listSafe('gas_products', req.business.id);
  const byName = new Map(products.map((p) => [normText(p.name), p]));
  const rows = parsed.rows.map((r) => {
    if (r.invalid) return { name: r.name, status: 'invalid', message: r.message, stockFull: null, stockEmpty: null, minStock: null };
    const cur = byName.get(normText(r.name));
    if (!cur) return { name: r.name, status: 'not_found', message: 'Produto não encontrado — não será aplicado nem criado.', stockFull: r.stockFull ?? null, stockEmpty: r.stockEmpty ?? null, minStock: r.minStock ?? null };
    return {
      name: r.name, status: 'ok', itemId: cur.id,
      currentFull: Number(cur.stock_full) || 0, currentEmpty: Number(cur.stock_empty) || 0, currentMin: Number(cur.min_stock) || 0,
      stockFull: r.stockFull ?? null, stockEmpty: r.stockEmpty ?? null, minStock: r.minStock ?? null,
    };
  });
  res.json({ rows, summary: {
    ok: rows.filter((r) => r.status === 'ok').length,
    notFound: rows.filter((r) => r.status === 'not_found').length,
    invalid: rows.filter((r) => r.status === 'invalid').length,
  } });
});
app.post('/api/owner/stock/import/apply', authOwner, async (req, res) => {
  const rows = Array.isArray(req.body.rows) ? req.body.rows : [];
  if (!rows.length) return res.status(400).json({ error: 'Nenhuma linha para aplicar.' });
  let applied = 0;
  for (const r of rows) {
    if (!r.itemId) continue;
    const cur = await store.get('gas_products', r.itemId);
    if (!cur || cur.business_id !== req.business.id) continue;
    const patch = {};
    if (r.stockFull !== undefined && r.stockFull !== null) {
      const v = parseInt(r.stockFull, 10);
      if (Number.isNaN(v) || v < 0) continue;
      patch.stock_full = v;
    }
    if (r.stockEmpty !== undefined && r.stockEmpty !== null) {
      const v = parseInt(r.stockEmpty, 10);
      if (Number.isNaN(v) || v < 0) continue;
      patch.stock_empty = v;
    }
    if (r.minStock !== undefined && r.minStock !== null) patch.min_stock = Math.max(0, parseInt(r.minStock, 10) || 0);
    if (Object.keys(patch).length) { await store.update('gas_products', cur.id, patch); applied += 1; }
  }
  res.json({ ok: true, applied });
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
  if (err.code === 'LIMIT_UNEXPECTED_FILE') return res.status(400).json({ error: 'Campo de arquivo inválido.' });
  const status = err.status || 500;
  res.status(status).json({ error: err.message || 'Erro interno do servidor.' });
});

async function start() {
  await store.init();
  const seed = await store.seedIfEmpty(bcrypt);
  if (seed) {
    console.log(`[seed] revendas criadas: ${seed.seeded.join(', ')} — login da conta seed ${seed.loginEnabled ? 'habilitado (DEFAULT_PASSWORD definida)' : 'DESABILITADO (defina DEFAULT_PASSWORD no Render antes do primeiro uso)'}`);
  }
  // Backfill do catálogo padrão: revendas já cadastradas que ainda não
  // têm nenhum produto ganham P13, P45 e água (inativos, para ativar).
  for (const b of await store.listBusinesses()) {
    const n = await seedDefaultProducts(b.id);
    if (n) console.log(`[seed] catálogo padrão criado para ${b.slug} (${n} produtos inativos)`);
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
