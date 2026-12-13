// app.js — SPA do app de revendas de gás.
// Rotas por hash: (vazio) página neutra · #pedir-<slug> vitrine do cliente
// · #cadastrar cadastro · #gestao[-<slug>] painel do dono · #master Master
// · #entregador-<token> página pública do entregador (só com o link).
// A página do cliente mostra APENAS a loja e o que comprar: nenhum
// banner, seção ou botão de cadastro de revenda — o cadastro fica só na
// página inicial neutra (e no acesso do dono), igual ao app de lanchonete.
// Sem código no endereço → página neutra SEMPRE (nunca reabre a última
// revenda sozinha). Acessos escondidos: 5 toques na logo/nome da revenda
// na vitrine → login do dono; 8 toques na foto do cabeçalho da página
// neutra → login Master. Os toques pedem a senha SEMPRE, mesmo com
// sessão ativa — o dono pode estar com o celular na mão de um cliente.
const $ = (s, el) => (el || document).querySelector(s);
const $$ = (s, el) => Array.from((el || document).querySelectorAll(s));
const app = $('#app');
const topnav = $('#topnav');

const TOKEN_KEY = 'gas_token';
const MASTER_KEY = 'gas_master_token';
const getToken = () => localStorage.getItem(TOKEN_KEY) || '';
const getMasterToken = () => localStorage.getItem(MASTER_KEY) || '';
const setToken = (t) => t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY);
const setMasterToken = (t) => t ? localStorage.setItem(MASTER_KEY, t) : localStorage.removeItem(MASTER_KEY);

// Versão do app, exibida no rodapé da página inicial e do painel do
// dono. Para subir a versão, basta trocar esta constante.
const APP_VERSION = '1.1';
const appVersionText = () => `v${APP_VERSION}`;

const fmt = (cents) => `R$ ${(Number(cents || 0) / 100).toFixed(2).replace('.', ',')}`;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const waDigits = (raw) => String(raw || '').replace(/\D/g, '');
const waLink = (phone, msg) => {
  const d = waDigits(phone).replace(/^0+/, '').replace(/^55/, '');
  return d ? `https://wa.me/55${d}?text=${encodeURIComponent(msg || '')}` : '';
};
// Compartilhar sem destinatário fixo: abre o WhatsApp para o dono
// escolher para quem enviar. waLink('') devolveria '' (href vazio),
// e o clique recarregava o app sem o #pedir-<slug> — caindo na tela
// de cadastro. Nunca usar waLink('') para compartilhar.
const waShareLink = (msg) => `https://wa.me/?text=${encodeURIComponent(msg || '')}`;
const baseUrl = () => location.href.split('#')[0];
const clientLink = (slug) => `${baseUrl()}#pedir-${slug}`;
const ownerLink = (slug) => `${baseUrl()}#gestao-${slug}`;
const driverLink = (token) => `${baseUrl()}#entregador-${token}`;

let toastTimer = null;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3500);
}
function copyText(text, msg) {
  const done = () => toast(msg || 'Copiado!');
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done, () => fallbackCopy(text, done));
  } else fallbackCopy(text, done);
}
function fallbackCopy(text, done) {
  const ta = document.createElement('textarea');
  ta.value = text; document.body.appendChild(ta); ta.select();
  try { document.execCommand('copy'); done(); } catch { toast('Não consegui copiar — copie manualmente.'); }
  document.body.removeChild(ta);
}
async function api(path, opts = {}) {
  let res;
  try {
    res = await fetch(path, {
      ...opts,
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    });
  } catch (e) {
    // Falha de rede (serviço gratuito dormindo/acordando, sem internet):
    // não é erro de autenticação. Marca status 0 para quem chama poder
    // distinguir de um 401/403 e não apagar um login válido por engano.
    const err = new Error('Sem conexão com o servidor');
    err.status = 0;
    throw err;
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Erro ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}
async function apiAuth(path, opts = {}) {
  return api(path, { ...opts, headers: { Authorization: `Bearer ${getToken()}`, ...(opts.headers || {}) } });
}
async function apiMaster(path, opts = {}) {
  return api(path, { ...opts, headers: { Authorization: `Bearer ${getMasterToken()}`, ...(opts.headers || {}) } });
}
async function uploadAuth(path, file, field) {
  const fd = new FormData();
  fd.append(field, file);
  const res = await fetch(path, { method: 'POST', headers: { Authorization: `Bearer ${getToken()}` }, body: fd });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Erro ${res.status}`);
  return data;
}
async function uploadPublic(path, file, field) {
  const fd = new FormData();
  fd.append(field, file);
  const res = await fetch(path, { method: 'POST', body: fd });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Erro ${res.status}`);
  return data;
}

function openModal(html) {
  $('#modal-root').innerHTML = `<div class="modal-backdrop" id="modal-backdrop"><div class="modal"><div class="modal-closebar"><button class="btn ghost small modal-close" id="modal-close" type="button">✕ Fechar</button></div>${html}</div></div>`;
  $('#modal-backdrop').addEventListener('click', (e) => { if (e.target.id === 'modal-backdrop') closeModal(); });
  $('#modal-close').addEventListener('click', closeModal);
}
function closeModal() {
  $('#modal-root').innerHTML = '';
  // Fecha também a atualização automática de "Meus pedidos": sem modal
  // aberto não há lista para atualizar, e a próxima abertura começa
  // silenciosa (primeira carga não toca o bip).
  clearInterval(myOrdersTimer); myOrdersTimer = null;
  myOrdersSig = '';
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });

// Toques rápidos: 5 na logo da revenda → login do dono;
// 8 na foto do cabeçalho neutro → login Master.
function tapCounter(el, count, fn) {
  let taps = 0, timer = null;
  el.addEventListener('click', () => {
    taps += 1;
    clearTimeout(timer);
    timer = setTimeout(() => { taps = 0; }, 1500);
    if (taps >= count) { taps = 0; fn(); }
  });
}

// ---------- Mostrar/ocultar senha (olho) ----------
const EYE_SVG = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';
const EYE_OFF_SVG = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';
function pwField(name, attrs = '') {
  return `<div class="pw-wrap"><input name="${name}" type="password" ${attrs}><button type="button" class="pw-toggle" aria-label="Mostrar senha">${EYE_SVG}</button></div>`;
}
document.addEventListener('click', (e) => {
  const btn = e.target.closest('.pw-toggle');
  if (!btn) return;
  const input = btn.parentElement.querySelector('input');
  if (!input) return;
  const show = input.type === 'password';
  input.type = show ? 'text' : 'password';
  btn.innerHTML = show ? EYE_OFF_SVG : EYE_SVG;
  btn.setAttribute('aria-label', show ? 'Ocultar senha' : 'Mostrar senha');
  btn.classList.toggle('on', show);
});

// ---------- Cor de marca da revenda ----------
// Aplica a cor da revenda nas variáveis do tema (botões, selos e
// destaques). Sem cor configurada, fica o vermelho padrão do app.
function darkenHex(hex, factor) {
  const n = parseInt(hex.slice(1), 16);
  const r = Math.max(0, Math.min(255, Math.round(((n >> 16) & 255) * factor)));
  const g = Math.max(0, Math.min(255, Math.round(((n >> 8) & 255) * factor)));
  const b = Math.max(0, Math.min(255, Math.round((n & 255) * factor)));
  return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, '0')}`;
}
function mixWhite(hex, amount) {
  const n = parseInt(hex.slice(1), 16);
  const r = Math.round(((n >> 16) & 255) + (255 - ((n >> 16) & 255)) * amount);
  const g = Math.round(((n >> 8) & 255) + (255 - ((n >> 8) & 255)) * amount);
  const b = Math.round((n & 255) + (255 - (n & 255)) * amount);
  return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, '0')}`;
}
function applyBrand(color) {
  const c = /^#[0-9a-fA-F]{6}$/.test(String(color || '')) ? color : '#dc2626';
  const root = document.documentElement;
  if (document.body.classList.contains('dark-store')) {
    // Na vitrine escura o destaque precisa ser claro para contrastar:
    // o vermelho padrão vira #f87171; outra cor da revenda é clareada
    // misturando com branco. --red-dark guarda a cor original (botões).
    root.style.setProperty('--red', c.toLowerCase() === '#dc2626' ? '#f87171' : mixWhite(c, 0.35));
    root.style.setProperty('--red-dark', c);
  } else {
    root.style.setProperty('--red', c);
    root.style.setProperty('--red-dark', darkenHex(c, 0.75));
  }
}
function resetBrand() { applyBrand('#dc2626'); }

// ---------- Estado ----------
let currentSlug = null;
let storefront = null; // {business, products, suspended, pending}
let cart = {}; // chave -> {qty, mode, productId, modality: 'comum'|'gas_povo'} (Gás do Povo usa chave productId:gas_povo)
let storeTab = 'comum'; // aba da vitrine: 'comum' | 'gas_povo'
let pendingMode = {}; // productId -> 'troca'|'completo' escolhido nos chips antes de entrar no carrinho
let cartType = 'delivery';
let reorderNotice = '';
let appliedCoupon = null; // {code, discountCents} aplicado no checkout
let myOrdersPhone = localStorage.getItem('gas_phone') || '';
let ownerTab = 'orders';
let ownerOrdersTimer = null;
let ownerOrdersSig = ''; // assinatura dos pedidos p/ detectar mudança e bipar
let myOrdersTimer = null;
let myOrdersSig = ''; // assinatura dos pedidos do cliente p/ detectar mudança e bipar
let driverPhone = localStorage.getItem('gas_driver_phone') || '';
let driverSlug = localStorage.getItem('gas_driver_slug') || '';
let driverListSlug = ''; // revenda da tela de entregas aberta no momento
let driverDeliveriesTimer = null;
let driverDeliveriesSig = ''; // assinatura das entregas p/ detectar chegada e bipar
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && currentSlug && myOrdersPhone && $('#my-orders-list')) loadMyOrders();
  if (document.visibilityState === 'visible' && $('#driver-deliveries-list')) loadDriverDeliveries();
});
let forceOwnerLogin = false;
let forceMasterLogin = false;

function cartKey(productId, modality) { return modality === 'gas_povo' ? `${productId}:gas_povo` : String(productId); }
function loadCart(slug) {
  try { cart = JSON.parse(localStorage.getItem(`gas_cart_${slug}`) || '{}'); } catch { cart = {}; }
  // Carrinhos antigos (chave = productId, sem modality) continuam valendo.
  for (const [key, c] of Object.entries(cart)) {
    if (!c || typeof c !== 'object') { delete cart[key]; continue; }
    c.modality = c.modality === 'gas_povo' || key.endsWith(':gas_povo') ? 'gas_povo' : 'comum';
    c.productId = c.productId || key.replace(/:gas_povo$/, '');
    c.mode = c.modality === 'gas_povo' ? 'troca' : (c.mode || 'troca');
    c.qty = Math.max(1, Math.min(20, Number(c.qty) || 1));
  }
}
function gasPovoCfg() {
  const b = storefront && storefront.business;
  return (b && b.gasPovo) || { enabled: false, price_cents: 0, text: '', payment_text: '' };
}
function itemLabel(i) {
  return `${i.quantity}× ${esc(i.name)} (${i.modality === 'gas_povo' ? 'Gás do Povo — troca' : (i.mode === 'completo' ? 'completo' : 'troca')})`;
}
function gasPovoBadge(o) {
  const has = o && (o.has_gas_povo === true || (o.items || []).some((i) => i.modality === 'gas_povo'));
  return has ? ' <span class="status gas-povo">🏛️ Gás do Povo</span>' : '';
}
function saveCart(slug) {
  localStorage.setItem(`gas_cart_${slug}`, JSON.stringify(cart));
}
function cartCount() { return Object.values(cart).reduce((s, c) => s + (c.qty || 0), 0); }
function productPrice(p, mode, modality) {
  if (modality === 'gas_povo') return Number(gasPovoCfg().price_cents || 0);
  return mode === 'completo' ? Number(p.price_full_cents) : Number(p.price_exchange_cents);
}
function cartSubtotal() {
  if (!storefront) return 0;
  const byId = Object.fromEntries(storefront.products.map((p) => [p.id, p]));
  let total = 0;
  for (const c of Object.values(cart)) {
    const p = byId[c.productId]; if (!p) continue;
    total += productPrice(p, c.mode || 'troca', c.modality) * c.qty;
  }
  return total;
}
const KIND_LABEL = { p13: 'Botijões P13', p45: 'Botijões P45', agua: 'Água mineral', outro: 'Outros produtos' };
const PAY_LABEL = { pix: 'Pix', pix_qr: 'Pix (QR code)', card_online: 'Cartão online', dinheiro: 'Dinheiro', cartao: 'Cartão (maquininha)', na_entrega: 'Pagar na entrega', gas_povo_cartao: 'Gás do Povo — cartão do governo' };
const WEEK_DAY_LABEL = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
const STATUS_LABEL = { received: 'Recebido', preparing: 'Em preparo', ready: 'Pronto para retirada', out: 'Saiu para entrega', done: 'Concluído', cancelled: 'Cancelado' };
const PAY_STATUS_LABEL = { pending: 'Pagamento pendente', receipt_sent: 'Comprovante enviado', paid: 'Pago', rejected: 'Comprovante rejeitado' };

// ---------- Roteamento ----------
function route() {
  const hash = location.hash || '';
  clearInterval(ownerOrdersTimer); ownerOrdersTimer = null;
  clearInterval(myOrdersTimer); myOrdersTimer = null;
  clearInterval(driverDeliveriesTimer); driverDeliveriesTimer = null;
  pendingMode = {}; // troca de tela limpa o modo escolhido nos chips
  document.body.classList.remove('dark-store');
  resetBrand();
  // Manifesto por papel: instalar a partir de cada tela instala a
  // variante certa (ícone e cor próprios). Master e neutra usam o do cliente.
  setInstallManifest(
    (hash.startsWith('#entregador-') || hash.startsWith('#entregas')) ? 'entregador'
    : hash.startsWith('#gestao') ? 'dono' : 'cliente'
  );
  if (hash.startsWith('#pedir-')) {
    renderStorefront(hash.slice('#pedir-'.length));
  } else if (hash.startsWith('#entregador-')) {
    renderDriverPage(hash.slice('#entregador-'.length));
  } else if (hash.startsWith('#entregas-')) {
    renderDriverDeliveries(hash.slice('#entregas-'.length));
  } else if (hash === '#entregas') {
    // Atalho instalado do entregador: abre a tela de entregas da
    // revenda lembrada no aparelho; sem nada lembrado, orienta a
    // abrir um link de entrega primeiro.
    if (driverSlug) { location.hash = `#entregas-${driverSlug}`; return; }
    renderDriverHome();
  } else if (hash === '#cadastrar') {
    renderRegister();
  } else if (hash.startsWith('#gestao')) {
    renderOwner(hash.startsWith('#gestao-') ? hash.slice('#gestao-'.length) : '');
  } else if (hash === '#master') {
    renderMaster();
  } else {
    renderNeutral();
  }
}
window.addEventListener('hashchange', route);

// ---------- Página do entregador (link por pedido, sem login) ----------
// Só quem tem o link (#entregador-<token>) vê o pedido — e só este
// pedido. O entregador confirma a saída, a entrega e o pagamento
// (dinheiro/maquininha/pagar na entrega) pelo celular dele. Pix nunca
// passa por aqui: Pix manual é conferido pelo dono e Pix por gateway
// é automático. Depois de cada ação, a tela é redesenhada com a
// resposta do servidor (sem buscar de novo: após a entrega concluída
// o link expira e o GET voltaria 404 — a confirmação fica na tela).
async function renderDriverPage(token) {
  document.body.classList.add('dark-store');
  topnav.innerHTML = '<span class="muted">🛵 Entrega</span>';
  app.innerHTML = '<p class="muted">Carregando pedido…</p>';
  const render = (o, notice) => {
    // Lembra a revenda no aparelho: o atalho instalado do entregador
    // abre direto a tela de entregas dessa revenda (#entregas).
    if (o.business_slug) {
      driverSlug = o.business_slug;
      try { localStorage.setItem('gas_driver_slug', o.business_slug); } catch {}
    }
    const addr = o.address ? [o.address.street, o.address.number, o.address.complement, o.address.neighborhood].filter(Boolean).join(', ') : '';
    const mapsUrl = addr ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(addr)}` : '';
    const canOut = o.type === 'delivery' && (o.status === 'preparing' || o.status === 'ready');
    const canDone = o.status === 'out';
    const canPaid = o.payment_status === 'pending' && ['dinheiro', 'cartao', 'na_entrega', 'gas_povo_cartao'].includes(o.payment_method);
    app.innerHTML = `
      ${shouldShowInstallBanner() ? installBannerHtml('entregador') : ''}
      <div class="card">
        <h2>🛵 Entrega — Pedido #${o.number}</h2>
        <p class="muted">${esc(o.business_name)}</p>
        ${notice ? `<div class="alert ok">${esc(notice)}</div>` : ''}
        <p><strong>${esc(o.customer_name)}</strong>${o.customer_phone ? ` · ${esc(o.customer_phone)} <a class="btn ghost small" href="tel:${esc(String(o.customer_phone).replace(/\D/g, ''))}">📞 Ligar</a>` : ''}</p>
        ${o.type === 'delivery' && addr ? `<p>📍 ${esc(addr)}${o.address.reference ? ` (${esc(o.address.reference)})` : ''}<br><a class="btn ghost small" href="${mapsUrl}" target="_blank" rel="noopener">Abrir no mapa</a></p>` : '<p>🏪 Retirada no balcão</p>'}
        ${o.notes ? `<p>Obs.: ${esc(o.notes)}</p>` : ''}
        <p>${(o.items || []).map((i) => itemLabel(i)).join('<br>')}</p>
        ${o.delivery_fee_cents ? `<p>Taxa de entrega: ${fmt(o.delivery_fee_cents)}</p>` : ''}
        <p><strong>Total: ${fmt(o.total_cents)}</strong></p>
        <p>Pagamento: <b>${esc(PAY_LABEL[o.payment_method] || o.payment_method)}</b>${gasPovoBadge(o)} — <span class="status pay-${o.payment_status}">${esc(PAY_STATUS_LABEL[o.payment_status] || o.payment_status)}</span></p>
        ${o.has_gas_povo && o.gas_povo_payment_text ? `<p class="muted">${esc(o.gas_povo_payment_text)}</p>` : ''}
        <p>Status: <span class="status ${o.status}">${esc(STATUS_LABEL[o.status] || o.status)}</span></p>
        <div class="kbd-row" style="margin-top:12px">
          ${canOut ? '<button class="btn" id="btn-driver-out">Saiu para entrega</button>' : ''}
          ${canDone ? '<button class="btn" id="btn-driver-done">Entrega concluída</button>' : ''}
          ${canPaid ? '<button class="btn green" id="btn-driver-paid">Pagamento recebido</button>' : ''}
        </div>
        <div id="driver-msg"></div>
        ${o.status === 'done' ? '<p class="muted">Entrega registrada. Obrigado!</p>' : ''}
      </div>`;
    const act = async (action, okMsg) => {
      const msg = $('#driver-msg');
      if (msg) msg.innerHTML = '<p class="muted">Confirmando…</p>';
      try {
        const r = await api(`/api/public/driver-order/${encodeURIComponent(token)}/confirm`, { method: 'POST', body: JSON.stringify({ action }) });
        toast(okMsg);
        // Se o entregador saiu desta página enquanto a confirmação
        // estava no ar, não redesenha por cima da tela atual.
        if (location.hash === `#entregador-${token}`) render(r.order, okMsg);
      } catch (err) {
        if (msg) msg.innerHTML = `<div class="alert err">${esc(err.message)}</div>`;
      }
    };
    const bOut = $('#btn-driver-out');
    if (bOut) bOut.addEventListener('click', () => act('out', 'Saída para entrega confirmada!'));
    const bDone = $('#btn-driver-done');
    if (bDone) bDone.addEventListener('click', () => act('done', 'Entrega concluída!'));
    const bPaid = $('#btn-driver-paid');
    if (bPaid) bPaid.addEventListener('click', () => act('paid', 'Pagamento recebido confirmado!'));
    wireInstallBanner();
  };
  try {
    const data = await api(`/api/public/driver-order?token=${encodeURIComponent(token)}`);
    if (location.hash !== `#entregador-${token}`) return; // saiu da página enquanto carregava
    render(data.order, '');
  } catch (e) {
    if (location.hash !== `#entregador-${token}`) return; // saiu da página enquanto carregava
    app.innerHTML = `<div class="card"><h2>🛵 Entrega</h2><div class="alert err">${esc(e.message || 'Link inválido ou expirado.')}</div><p class="muted">Peça um novo link ao dono da revenda.</p></div>`;
  }
}

// ---------- Minhas entregas (entregador, sem login) ----------
// O entregador se identifica pelo WhatsApp (mesmo modelo do "Meus
// pedidos" do cliente): digita uma vez e fica salvo no aparelho. A
// lista mostra só as entregas em aberto atribuídas a ele naquela
// revenda. Quando o dono atribui o entregador ao pedido, a entrega já
// aparece aqui — sem precisar de WhatsApp. Tocar numa entrega abre a
// página dela (#entregador-<token>), com os botões de ação. A lista
// atualiza sozinha a cada 30 s e bipa quando chega entrega nova
// (na primeira carga não toca, igual ao bip do painel do dono).
function renderDriverHome() {
  document.body.classList.add('dark-store');
  topnav.innerHTML = '<span class="muted">🛵 Entregas</span>';
  app.innerHTML = `
    ${shouldShowInstallBanner() ? installBannerHtml('entregador') : ''}
    <div class="card">
      <h2>🛵 Minhas entregas</h2>
      <p>Para ver suas entregas, abra um link de entrega que o dono da revenda enviou para você (pelo WhatsApp). Depois disso, este aplicativo vai lembrar da sua revenda e abrir suas entregas direto aqui.</p>
      <p class="muted">Cada entrega aparece aqui assim que o dono da revenda escolhe você como entregador do pedido.</p>
    </div>`;
  wireInstallBanner();
}
async function renderDriverDeliveries(slug) {
  if (!slug) { renderDriverHome(); return; }
  document.body.classList.add('dark-store');
  driverListSlug = slug;
  driverSlug = slug;
  try { localStorage.setItem('gas_driver_slug', slug); } catch {}
  topnav.innerHTML = '<span class="muted">🛵 Minhas entregas</span>';
  driverDeliveriesSig = '';
  app.innerHTML = `
    ${shouldShowInstallBanner() ? installBannerHtml('entregador') : ''}
    <div class="card">
      <div class="head">
        <h2>🛵 Minhas entregas</h2>
        <button class="btn ghost small" id="btnSomEntregador" type="button" title="Som ligado — tocar para silenciar os avisos">🔔</button>
      </div>
      <p class="muted">Entregas em aberto atribuídas a você.</p>
      <form id="driver-phone-form">
        <label>Seu WhatsApp</label>
        <input name="phone" required minlength="8" maxlength="20" value="${esc(driverPhone)}" placeholder="(22) 99999-9999" inputmode="tel">
        <button class="btn block" type="submit" style="margin-top:10px">Ver minhas entregas</button>
      </form>
      <div id="driver-deliveries-list"></div>
      <div class="kbd-row" style="margin-top:12px">
        <button class="btn ghost" id="btn-driver-refresh" type="button">↻ Atualizar</button>
        ${driverPhone ? '<button class="btn ghost" id="btn-driver-change-phone" type="button">Trocar número</button>' : ''}
      </div>
    </div>`;
  wireInstallBanner();
  const updateBell = () => {
    const b = $('#btnSomEntregador'); if (!b) return;
    b.textContent = somLigado ? '🔔' : '🔇';
    b.title = somLigado ? 'Som ligado — tocar para silenciar os avisos' : 'Som silenciado — tocar para ativar os avisos';
  };
  updateBell();
  $('#btnSomEntregador').addEventListener('click', () => {
    somLigado = !somLigado;
    localStorage.setItem('gasSom', somLigado ? 'on' : 'off');
    updateBell();
    if (somLigado) beep(1);
  });
  $('#driver-phone-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    driverPhone = new FormData(e.target).get('phone').trim();
    localStorage.setItem('gas_driver_phone', driverPhone);
    renderDriverDeliveries(slug);
  });
  const changeBtn = $('#btn-driver-change-phone');
  if (changeBtn) changeBtn.addEventListener('click', () => {
    driverPhone = '';
    localStorage.removeItem('gas_driver_phone');
    renderDriverDeliveries(slug);
  });
  $('#btn-driver-refresh').addEventListener('click', () => loadDriverDeliveries());
  if (driverPhone) loadDriverDeliveries();
}
async function loadDriverDeliveries() {
  const list = $('#driver-deliveries-list');
  if (!list || !driverListSlug || !driverPhone) return;
  list.innerHTML = '<p class="muted">Carregando…</p>';
  try {
    const data = await api(`/api/public/driver-deliveries?slug=${encodeURIComponent(driverListSlug)}&phone=${encodeURIComponent(driverPhone)}`);
    if (!document.contains(list)) return; // saiu da tela enquanto carregava
    const deliveries = data.deliveries || [];
    const sig = deliveries.map((o) => `${o.number}:${o.status}:${o.payment_status}`).join('|');
    if (driverDeliveriesSig && sig !== driverDeliveriesSig) beep(5);
    driverDeliveriesSig = sig;
    const driverName = data.driver ? data.driver.name : '';
    list.innerHTML = `
      ${driverName ? `<p><strong>${esc(driverName)}</strong></p>` : '<p class="low">Esse WhatsApp não está cadastrado como entregador nesta revenda. Confira o número ou peça ao dono da revenda para cadastrar você.</p>'}
      ${deliveries.length ? deliveries.map((o) => {
        const addr = o.address ? [o.address.street, o.address.number, o.address.complement, o.address.neighborhood].filter(Boolean).join(', ') : '';
        const items = (o.items || []).map((i) => itemLabel(i)).join('<br>');
        return `<div class="card order-card">
          <div class="head">
            <strong>Pedido #${o.number}</strong>
            <span class="status ${o.status}">${esc(STATUS_LABEL[o.status] || o.status)}</span>
          </div>
          <p><strong>${esc(o.customer_name)}</strong>${o.customer_phone ? ` · ${esc(o.customer_phone)}` : ''}</p>
          ${addr ? `<p>📍 ${esc(addr)}</p>` : ''}
          <p>${items}</p>
          <p class="muted">${esc(PAY_LABEL[o.payment_method] || o.payment_method)} · <span class="status pay-${o.payment_status}">${esc(PAY_STATUS_LABEL[o.payment_status] || o.payment_status)}</span></p>
          <p><strong>Total: ${fmt(o.total_cents)}</strong></p>
          ${o.token ? `<a class="btn block" href="#entregador-${o.token}">Abrir entrega</a>` : '<p class="muted">Link ainda não gerado — peça ao dono da revenda para gerar o link desta entrega.</p>'}
        </div>`;
      }).join('') : (driverName ? '<p class="muted">Nenhuma entrega no momento.</p>' : '')}`;
    clearInterval(driverDeliveriesTimer);
    driverDeliveriesTimer = setInterval(() => { if ($('#driver-deliveries-list')) loadDriverDeliveries(); }, 30000);
  } catch (e) { list.innerHTML = `<div class="alert err">${esc(e.message)}</div>`; }
}

// ---------- Manifesto por papel (ícone e cor próprios) ----------
// Cada tela instala uma variante do app: cliente (vermelho), dono
// (vinho) e entregador (âmbar). O navegador identifica o app instalado
// pelo `id` do manifesto, por isso cada variante tem id próprio mesmo
// com o mesmo start_url "/". O Master não instala nada e usa o do
// cliente. A troca acontece no route(), antes do beforeinstallprompt,
// para o prompt nativo instalar a variante da tela atual. O iOS usa o
// apple-touch-icon, por isso ele também é trocado por papel.
const ROLE_MANIFESTS = {
  cliente: { manifest: '/manifest.webmanifest', theme: '#dc2626', icon: '/icons/icon.svg', touch: '/icons/apple-touch-icon.png' },
  dono: { manifest: '/manifest-dono.webmanifest', theme: '#7f1d1d', icon: '/icons/icon-dono.svg', touch: '/icons/apple-touch-icon-dono.png' },
  entregador: { manifest: '/manifest-entregador.webmanifest', theme: '#b45309', icon: '/icons/icon-entregador.svg', touch: '/icons/apple-touch-icon-entregador.png' },
};
function setInstallManifest(role) {
  const m = ROLE_MANIFESTS[role] || ROLE_MANIFESTS.cliente;
  let link = document.querySelector('link[rel="manifest"]');
  if (!link) { link = document.createElement('link'); link.rel = 'manifest'; document.head.appendChild(link); }
  link.setAttribute('href', m.manifest);
  const theme = document.querySelector('meta[name="theme-color"]');
  if (theme) theme.setAttribute('content', m.theme);
  const touch = document.querySelector('link[rel="apple-touch-icon"]');
  if (touch) touch.setAttribute('href', m.touch);
}

// ---------- Instalar o app (PWA) ----------
// O app é instalável pelo navegador (não é APK de verdade): instalar
// cria um atalho com a logo na tela inicial. A cada acesso à vitrine,
// se o app ainda não estiver instalado, o banner pergunta se quer
// instalar. "Agora não" esconde só naquela visita (sessionStorage) —
// na próxima volta a aparecer. O botão "Instalar" usa o prompt nativo
// do Chrome (beforeinstallprompt); quando ele não existe (iOS Safari,
// navegador dentro do WhatsApp etc.), o banner mostra o passo a passo
// manual para instalar pela tela do navegador.
let deferredInstallPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault(); // seguramos o prompt para o botão "Instalar"
  deferredInstallPrompt = e;
});
window.addEventListener('appinstalled', () => {
  deferredInstallPrompt = null;
  hideInstallBanner();
});
function isStandaloneApp() {
  return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches)
    || window.navigator.standalone === true;
}
function isInAppBrowser() {
  return /FBAN|FBAV|Instagram|WhatsApp|Line|Twitter|Telegram/i.test(navigator.userAgent || '');
}
function isIOS() {
  return /iPad|iPhone|iPod/.test(navigator.userAgent || '')
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}
function installDismissedThisVisit() {
  try { return sessionStorage.getItem('gasInstallDismissed') === '1'; } catch { return false; }
}
function dismissInstallThisVisit() {
  try { sessionStorage.setItem('gasInstallDismissed', '1'); } catch { /* ignora */ }
}
function shouldShowInstallBanner() {
  return !isStandaloneApp() && !installDismissedThisVisit();
}
function hideInstallBanner() {
  const banner = $('#install-banner');
  if (banner) banner.remove();
}
function installStepsText() {
  if (isInAppBrowser()) return 'Você está no navegador do WhatsApp — toque nos três pontinhos e escolha "Abrir no Chrome" (ou "Abrir no navegador"). Depois volte aqui e toque em Instalar.';
  if (isIOS()) return 'No Safari: toque em Compartilhar (o quadrado com a seta para cima) e depois em "Adicionar à Tela de Início".';
  return 'A janela de instalar não apareceu aqui. Abra este link direto no Chrome ou no Edge (cole o endereço na barra do navegador) e toque em Instalar — ou no menu ⋮, em "Adicionar à tela inicial".';
}
const INSTALL_BANNER_TEXT = {
  cliente: { icon: '/icons/icon.svg', title: '📲 Instalar o app na tela inicial', text: 'Peça o gás mais rápido, sem abrir o navegador — o atalho fica com a logo na sua tela.' },
  dono: { icon: '/icons/icon-dono.svg', title: '📲 Instalar o painel na tela inicial', text: 'Gerencie sua revenda mais rápido — pedidos, estoque e financeiro num atalho só.' },
  entregador: { icon: '/icons/icon-entregador.svg', title: '📲 Instalar o app de entregas na tela inicial', text: 'Suas entregas num atalho só — saída, conclusão e pagamento sem abrir o navegador.' },
};
function installBannerHtml(role = 'cliente') {
  const t = INSTALL_BANNER_TEXT[role] || INSTALL_BANNER_TEXT.cliente;
  return `<div class="install-banner" id="install-banner">
    <img src="${t.icon}" alt="" width="44" height="44">
    <div class="ib-text">
      <strong>${t.title}</strong>
      <p>${t.text}</p>
      <p class="ib-steps" id="install-steps" hidden></p>
    </div>
    <div class="ib-btns">
      <button class="btn" id="btn-install-app" type="button">Instalar</button>
      <button class="btn ghost" id="btn-install-later" type="button">Agora não</button>
    </div>
  </div>`;
}
function wireInstallBanner() {
  const banner = $('#install-banner');
  if (!banner) return;
  const btnInstall = banner.querySelector('#btn-install-app');
  const steps = banner.querySelector('#install-steps');
  btnInstall.addEventListener('click', async () => {
    if (deferredInstallPrompt) {
      deferredInstallPrompt.prompt();
      try { await deferredInstallPrompt.userChoice; } catch { /* ignora */ }
      deferredInstallPrompt = null;
      hideInstallBanner();
      dismissInstallThisVisit();
      return;
    }
    if (!steps.hidden) { // passo a passo já mostrado; o botão virou "Entendi"
      hideInstallBanner();
      dismissInstallThisVisit();
      return;
    }
    // Sem prompt nativo (iOS Safari, navegador do WhatsApp etc.):
    // mostra o passo a passo manual dentro do próprio banner.
    steps.textContent = installStepsText();
    steps.hidden = false;
    btnInstall.textContent = 'Entendi';
  });
  banner.querySelector('#btn-install-later').addEventListener('click', () => {
    hideInstallBanner();
    dismissInstallThisVisit();
  });
}
// Registra o service worker (só em http/https; em file:// falha e o
// erro é ignorado — o app continua funcionando sem ele).
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}

// ---------- Página inicial neutra ----------
// Landing para novas revendas se cadastrarem. NÃO lista revendas e não
// tem campo de link do cliente: o cliente sempre chega pelo link da
// revenda. A foto do cabeçalho é a entrada oculta do Master (8 toques).
function renderNeutral() {
  document.body.classList.add('dark-store'); // página inicial neutra também é escura, como a vitrine
  currentSlug = null; storefront = null;
  topnav.innerHTML = '';
  app.innerHTML = `
    <div class="hero" id="neutral-hero">
      <div class="hero-inner">
        <h1>Sua revenda com app próprio de pedidos</h1>
        <p>Receba pedidos de botijão por entrega e retirada — direto com o seu cliente, sem intermediário.</p>
        <div class="badge-row"><span class="pill">🔥 P13 e P45</span><span class="pill">💧 Água 20 L</span><span class="pill">📲 Pix</span><span class="pill">📦 Estoque de cheios e vazios</span></div>
      </div>
    </div>
    <div class="card">
      <h2>Para a sua revenda</h2>
      <ul class="feature-list">
        <li>Pedidos por entrega e retirada, com entrega agendada</li>
        <li>Pix com comprovante e aprovação do dono</li>
        <li>Controle de estoque de botijões cheios e vazios</li>
        <li>Entregadores, clientes, fidelidade e financeiro</li>
        <li>QR code do link da sua revenda para colar no balcão</li>
        <li>Sua cor, sua logo e seu nome na página do cliente</li>
      </ul>
      <a class="btn block" href="#cadastrar">Cadastrar minha revenda</a>
      <p class="muted" style="text-align:center"><small>Depois do cadastro, sua revenda aguarda aprovação para começar a vender.</small></p>
    </div>
    <p class="footer-note">Gás — app de pedidos para revendas de gás de cozinha · ${appVersionText()}</p>`;
  tapCounter($('#neutral-hero'), 8, () => { forceMasterLogin = true; location.hash = '#master'; });
}

// ---------- Cadastro de revenda ----------
function renderRegister() {
  document.body.classList.add('dark-store'); // cadastro também é escuro, como a vitrine
  currentSlug = null; storefront = null;
  topnav.innerHTML = `<a class="btn ghost small" href="#">Voltar</a>`;
  app.innerHTML = `
    <div class="card">
      <h2>Cadastrar minha revenda</h2>
      <p class="muted">Crie a conta da sua revenda. Depois do cadastro, ela aguarda aprovação para começar a vender.</p>
      <form id="register-form">
        <label>Nome da revenda</label>
        <input name="name" required maxlength="80" placeholder="Ex.: Gás do Centro">
        <label>E-mail (login do dono)</label>
        <input name="email" type="email" required placeholder="voce@exemplo.com">
        <label>Senha (mínimo 6 caracteres)</label>
        ${pwField('password', 'required minlength="6"')}
        <div id="reg-msg"></div>
        <button class="btn block" type="submit" style="margin-top:14px">Criar conta da revenda</button>
      </form>
    </div>`;
  $('#register-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const msg = $('#reg-msg');
    msg.innerHTML = '';
    try {
      const data = await api('/api/businesses/register', {
        method: 'POST',
        body: JSON.stringify({ name: fd.get('name'), email: fd.get('email'), password: fd.get('password') }),
      });
      const slug = data.business.slug;
      const ownerUrl = ownerLink(slug);
      const cLink = clientLink(slug);
      // Tela de sucesso: os dois links já na mão do dono — o do painel
      // de gestão e o da página de pedidos — com a explicação da
      // aprovação. O fluxo não muda: a revenda nasce pendente e o login
      // só libera depois que o Master aprova.
      topnav.innerHTML = '';
      app.innerHTML = `
        <div class="card">
          <h2>🎉 Revenda cadastrada!</h2>
          <div class="alert warn">Sua revenda está <strong>aguardando aprovação</strong>. Depois de aprovada, você entra no painel com o <strong>e-mail e a senha deste cadastro</strong>.</div>
          <h3>🔑 Seu painel de gestão</h3>
          <p class="muted">É por aqui que você cadastra produtos, vê pedidos, estoque e financeiro.</p>
          <div class="linkbox">${esc(ownerUrl)}</div>
          <div class="kbd-row">
            <button class="btn" id="btn-copy-owner-link">Copiar link do painel</button>
            <a class="btn ghost" href="${esc(ownerUrl)}">Entrar no painel</a>
          </div>
          <h3 style="margin-top:16px">🔗 Sua página de pedidos</h3>
          <p class="muted">É este link que os clientes usam para pedir — quem entra por ele só vê os seus produtos.</p>
          <div class="linkbox">${esc(cLink)}</div>
          <div class="kbd-row">
            <button class="btn" id="btn-copy-client-link2">Copiar link da loja</button>
            <a class="btn ghost" href="${waShareLink(`Peça seu gás na ${data.business.name}! ${cLink}`)}" target="_blank" rel="noopener">Enviar pelo WhatsApp</a>
          </div>
          <p style="margin-top:16px"><a class="btn block" href="#pedir-${esc(slug)}">Ver minha página de pedidos</a></p>
        </div>`;
      $('#btn-copy-owner-link').addEventListener('click', () => copyText(ownerUrl, 'Link do painel copiado!'));
      $('#btn-copy-client-link2').addEventListener('click', () => copyText(cLink, 'Link da loja copiado!'));
      toast('Revenda cadastrada! Aguardando aprovação.');
    } catch (err) { msg.innerHTML = `<div class="alert err">${esc(err.message)}</div>`; }
  });
}

// ---------- Login do dono ----------
function ownerLoginForm(slug, msg) {
  return `
    ${shouldShowInstallBanner() ? installBannerHtml('dono') : ''}
    <div class="card">
      <h2>Entrar como dono</h2>
      ${msg ? `<div class="alert warn">${esc(msg)}</div>` : ''}
      <form id="owner-login-form">
        <label>E-mail</label>
        <input name="email" type="email" required placeholder="voce@exemplo.com">
        <label>Senha</label>
        ${pwField('password', 'required')}
        <div id="login-msg"></div>
        <button class="btn block" type="submit" style="margin-top:14px">Entrar</button>
      </form>
      <p class="muted" style="text-align:center"><a href="#cadastrar">Ainda não tem conta? Cadastrar minha revenda</a></p>
    </div>`;
}
async function doOwnerLogin(slug) {
  wireInstallBanner();
  const form = $('#owner-login-form');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const msg = $('#login-msg');
    msg.innerHTML = '';
    try {
      const data = await api('/api/businesses/login', {
        method: 'POST',
        body: JSON.stringify({ email: fd.get('email'), password: fd.get('password') }),
      });
      setToken(data.token);
      forceOwnerLogin = false;
      ownerOrdersSig = ''; // novo login, nova assinatura de pedidos
      location.hash = `#gestao-${data.business.slug}`;
      route();
    } catch (err) { msg.innerHTML = `<div class="alert err">${esc(err.message)}</div>`; }
  });
}

// ---------- Vitrine do cliente ----------
// Mostra APENAS a loja e o que comprar: produtos, preços e o pedido.
// Nenhuma seção, banner ou botão de "cadastrar como revenda" aqui.
async function renderStorefront(slug) {
  currentSlug = slug;
  loadCart(slug);
  document.body.classList.add('dark-store'); // vitrine do cliente é sempre escura
  topnav.innerHTML = '';
  app.innerHTML = `<div class="card"><p class="muted">Carregando…</p></div>`;
  let data;
  try {
    data = await api(`/api/public/storefront/${encodeURIComponent(slug)}`);
  } catch (e) {
    app.innerHTML = `<div class="alert err">${esc(e.message)}</div><p><a class="btn ghost" href="#">Voltar</a></p>`;
    return;
  }
  storefront = data;
  const b = data.business;
  applyBrand(b.brand_color);
  if (data.suspended) {
    app.innerHTML = `<div class="card"><h2>${esc(b.name)}</h2><div class="alert warn">Esta revenda está temporariamente suspensa. Fale com a revenda para regularizar.</div></div>`;
    return;
  }
  if (data.pending) {
    // Vitrine pendente: além do aviso, o link do painel — o dono
    // sempre acha a gestão, e o login libera depois da aprovação.
    const ownerUrl = ownerLink(b.slug);
    app.innerHTML = `<div class="card"><h2>${esc(b.name)}</h2>
      <div class="alert warn">Esta revenda está aguardando aprovação. Fale com a revenda para saber quando o cadastro será liberado.</div>
      <h3>🔑 Você é o dono?</h3>
      <p class="muted">Entre no painel com o e-mail e a senha do cadastro — o acesso libera depois da aprovação.</p>
      <div class="linkbox">${esc(ownerUrl)}</div>
      <div class="kbd-row">
        <button class="btn" id="btn-copy-pending-owner">Copiar link do painel</button>
        <a class="btn ghost" href="${esc(ownerUrl)}">Entrar no painel</a>
      </div>
    </div>`;
    $('#btn-copy-pending-owner').addEventListener('click', () => copyText(ownerUrl, 'Link do painel copiado!'));
    return;
  }
  const products = data.products || [];
  const groups = {};
  for (const p of products) {
    if (p.available === false) continue;
    (groups[p.kind] = groups[p.kind] || []).push(p);
  }
  const order = ['p13', 'p45', 'agua', 'outro'];
  const heroTitle = b.hero_title || 'Seu gás em casa, sem espera';
  const heroSubtitle = b.hero_subtitle || 'Peça o botijão pelo app e acompanhe a entrega.';
  const closedNow = b.hours && b.hours.enabled && !b.isOpen;
  const closedBanner = closedNow ? (() => {
    const today = (b.hours.days || [])[new Date().getDay()] || {};
    const when = today.closed ? 'fechada hoje' : `fora do horário (hoje: ${esc(today.open || '08:00')} às ${esc(today.close || '19:00')})`;
    return `<div class="alert warn">⏰ Estamos ${when} — você pode <strong>agendar o pedido</strong> para outro horário.</div>`;
  })() : '';
  const logoHtml = b.logo_url
    ? `<img class="logo" src="${esc(b.logo_url)}" alt="Logo">`
    : `<span style="font-size:44px;line-height:1">🔥</span>`;
  topnav.innerHTML = `<button class="btn ghost small" id="btn-my-orders">Meus pedidos</button>
    <button class="btn ghost small" id="btn-exit-store">Sair desta revenda</button>`;
  $('#btn-my-orders').addEventListener('click', openMyOrders);
  $('#btn-exit-store').addEventListener('click', () => { location.hash = ''; });
  app.innerHTML = `
    ${closedBanner}
    ${shouldShowInstallBanner() ? installBannerHtml() : ''}
    <div class="hero ${b.hero_url ? 'has-photo' : ''}" ${b.hero_url ? `style="background-image:url('${esc(b.hero_url)}')"` : ''}>
      <div class="hero-inner">
        <h1>${esc(b.name)}</h1>
        <p>${esc(heroSubtitle)}</p>
        <p class="welcome-line">Bem-vindo à ${esc(b.name)}! Faça seu pedido.</p>
        <div class="badge-row">
          <span class="pill">🔥 ${esc(heroTitle)}</span>
          ${b.delivery_fee_cents > 0 ? `<span class="pill">🛵 Taxa de entrega ${fmt(b.delivery_fee_cents)}</span>` : '<span class="pill">🛵 Entrega grátis</span>'}
          ${b.loyalty && b.loyalty.active ? `<span class="pill">⭐ ${esc(b.loyalty.label)}</span>` : ''}
        </div>
      </div>
    </div>
    <div class="card">
      <div class="store-head" id="store-head">
        ${logoHtml}
        <div>
          <h1>${esc(b.name)}</h1>
          ${b.address ? `<p class="muted">${esc(b.address)}</p>` : ''}
          ${b.description ? `<p>${esc(b.description)}</p>` : ''}
        </div>
      </div>
      ${b.whatsapp ? `<p><a class="btn ghost small" href="${waLink(b.whatsapp, `Olá! Quero pedir gás na ${b.name}.`)}" target="_blank" rel="noopener">💬 Chamar no WhatsApp</a></p>` : ''}
    </div>
    ${b.gasPovo && b.gasPovo.enabled ? `
    <div class="store-tabs" role="tablist" aria-label="Modalidade do gás">
      <button type="button" class="store-tab ${storeTab === 'comum' ? 'active' : ''}" data-store-tab="comum">🔥 Gás comum</button>
      <button type="button" class="store-tab ${storeTab === 'gas_povo' ? 'active' : ''}" data-store-tab="gas_povo">🏛️ Gás do Povo</button>
    </div>` : ''}
    <div id="store-comum" class="${storeTab === 'gas_povo' && b.gasPovo && b.gasPovo.enabled ? 'hidden' : ''}">
    ${order.filter((k) => (groups[k] || []).length).map((k) => `
      <div class="card">
        <h2>${esc(KIND_LABEL[k] || k)}</h2>
        ${groups[k].map((p) => productCard(p)).join('')}
      </div>`).join('') || '<div class="card"><p class="muted">Nenhum produto disponível no momento.</p></div>'}
    </div>
    ${b.gasPovo && b.gasPovo.enabled ? `
    <div id="store-gas-povo" class="${storeTab === 'gas_povo' ? '' : 'hidden'}">
      <div class="card">
        <h2>🏛️ Gás do Povo — botijão de 13 kg</h2>
        <p class="muted">É o mesmo botijão P13, comprado com o cartão do governo.${b.gasPovo.payment_text ? ` ${esc(b.gasPovo.payment_text)}` : ''}</p>
        ${b.gasPovo.text ? `<p>${esc(b.gasPovo.text)}</p>` : ''}
        ${(groups.p13 || []).length ? (groups.p13 || []).map((p) => gasPovoCard(p)).join('') : '<p class="muted">O botijão P13 está indisponível no momento.</p>'}
      </div>
    </div>` : ''}
    <div id="cart-bar-slot"></div>
    <p class="footer-note">Pedidos da ${esc(b.name)} — pague por Pix, na entrega ou com o cartão do governo no Gás do Povo · ${appVersionText()}</p>`;
  $$('[data-store-tab]').forEach((btn) => btn.addEventListener('click', () => {
    storeTab = btn.dataset.storeTab;
    $$('[data-store-tab]').forEach((x) => x.classList.toggle('active', x.dataset.storeTab === storeTab));
    const comum = $('#store-comum'); if (comum) comum.classList.toggle('hidden', storeTab !== 'comum');
    const povo = $('#store-gas-povo'); if (povo) povo.classList.toggle('hidden', storeTab !== 'gas_povo');
  }));
  tapCounter($('#store-head'), 5, () => { forceOwnerLogin = true; location.hash = `#gestao-${slug}`; });
  wireInstallBanner();
  renderCartBar();
}
function productCard(p) {
  const inCart = cart[p.id];
  const mode = (inCart && inCart.mode) || pendingMode[p.id] || 'troca';
  const out = Number(p.stock_full || 0) <= 0;
  const img = p.image_url ? `<img src="${esc(p.image_url)}" alt="">` : '';
  return `<div class="menu-item ${out ? 'unavailable' : ''}" data-card-id="${p.id}" ${out ? '' : `data-add-card="${p.id}"`}>
    ${img}
    <div class="info">
      <strong>${esc(p.name)}</strong>
      ${p.description ? `<p class="muted">${esc(p.description)}</p>` : ''}
      <div style="margin:6px 0">
        <button class="chip ${mode === 'troca' ? 'active' : ''}" data-mode="troca" data-id="${p.id}" ${out ? 'disabled' : ''}>🔄 Troca — ${fmt(p.price_exchange_cents)}</button>
        <button class="chip ${mode === 'completo' ? 'active' : ''}" data-mode="completo" data-id="${p.id}" ${out ? 'disabled' : ''}>🆕 Completo — ${fmt(p.price_full_cents)}</button>
      </div>
      ${out ? '<p class="low">Esgotado no momento</p>' : `<p class="price">${fmt(productPrice(p, mode))} ${mode === 'troca' ? '(na troca)' : '(completo)'}</p>`}
    </div>
    <div class="qty">
      ${inCart ? `<button data-dec="${p.id}" aria-label="Remover um">−</button><strong>${inCart.qty}</strong><button data-inc="${p.id}" aria-label="Adicionar um">+</button>`
        : `<button data-add="${p.id}" ${out ? 'disabled' : ''} aria-label="Adicionar">+</button>`}
    </div>
  </div>`;
}
function gasPovoCard(p) {
  const cfg = gasPovoCfg();
  const key = cartKey(p.id, 'gas_povo');
  const inCart = cart[key];
  const out = Number(p.stock_full || 0) <= 0;
  const noPrice = Number(cfg.price_cents || 0) <= 0;
  const img = p.image_url ? `<img src="${esc(p.image_url)}" alt="">` : '';
  return `<div class="menu-item ${out || noPrice ? 'unavailable' : ''}" data-card-id="${key}" ${out || noPrice ? '' : `data-add-card="${key}"`}>
    ${img}
    <div class="info">
      <strong>${esc(p.name)} — Gás do Povo</strong>
      <p class="muted">Troca do vazio · pagamento com o cartão do governo</p>
      ${out ? '<p class="low">Esgotado no momento</p>'
        : noPrice ? '<p class="low">Preço a definir pela revenda — fale com a revenda.</p>'
        : `<p class="price">${fmt(cfg.price_cents)} (Gás do Povo, na troca)</p>`}
    </div>
    <div class="qty">
      ${inCart ? `<button data-dec="${key}" aria-label="Remover um">−</button><strong>${inCart.qty}</strong><button data-inc="${key}" aria-label="Adicionar um">+</button>`
        : `<button data-add="${key}" ${out || noPrice ? 'disabled' : ''} aria-label="Adicionar">+</button>`}
    </div>
  </div>`;
}
function renderCartBar() {
  const slot = $('#cart-bar-slot');
  if (!slot) return;
  const n = cartCount();
  if (!n) { slot.innerHTML = ''; return; }
  slot.innerHTML = `<div class="cart-bar" id="cart-bar"><span>🛒 ${n} ${n === 1 ? 'item' : 'itens'}</span><span>${fmt(cartSubtotal())} · Ver carrinho</span></div>`;
  $('#cart-bar').addEventListener('click', openCheckout);
}
// Atualização cirúrgica de UM cartão da vitrine (chip Troca/Completo,
// +/−, adicionar): mexe só nos nós que mudaram — chips, preço, contador
// — e na barra do carrinho. NÃO re-renderiza a vitrine: antes, cada
// clique chamava renderStorefront(), que apagava a tela com "Carregando…",
// buscava a vitrine de novo e reconstruía todo o DOM (o piscar a cada
// clique). Os handlers são delegados no document, então trocar o HTML
// interno de .qty não perde nenhum listener.
function refreshProductCard(key) {
  if (!storefront) return;
  const productId = String(key).replace(/:gas_povo$/, '');
  const modality = String(key).endsWith(':gas_povo') ? 'gas_povo' : 'comum';
  const p = (storefront.products || []).find((x) => String(x.id) === productId);
  const card = document.querySelector(`[data-card-id="${key}"]`);
  if (!p || !card) return;
  const inCart = cart[key];
  const mode = modality === 'gas_povo' ? 'troca' : ((inCart && inCart.mode) || pendingMode[productId] || 'troca');
  card.querySelectorAll('[data-mode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mode === mode);
  });
  const priceEl = card.querySelector('.price');
  if (priceEl) priceEl.textContent = modality === 'gas_povo' ? `${fmt(productPrice(p, mode, modality))} (Gás do Povo, na troca)` : `${fmt(productPrice(p, mode))} ${mode === 'troca' ? '(na troca)' : '(completo)'}`;
  const qtyEl = card.querySelector('.qty');
  if (qtyEl) {
    const out = Number(p.stock_full || 0) <= 0;
    qtyEl.innerHTML = inCart
      ? `<button data-dec="${key}" aria-label="Remover um">−</button><strong>${inCart.qty}</strong><button data-inc="${key}" aria-label="Adicionar um">+</button>`
      : `<button data-add="${key}" ${out ? 'disabled' : ''} aria-label="Adicionar">+</button>`;
  }
  renderCartBar();
}
document.addEventListener('click', (e) => {
  const modeBtn = e.target.closest('[data-mode]');
  if (modeBtn && storefront) {
    const id = modeBtn.dataset.id;
    // O chip funciona mesmo antes de o produto entrar no carrinho:
    // guarda o modo escolhido e atualiza o preço na hora.
    pendingMode[id] = modeBtn.dataset.mode;
    if (cart[id]) { cart[id].mode = modeBtn.dataset.mode; saveCart(currentSlug); }
    refreshProductCard(id);
    return;
  }
  const add = e.target.closest('[data-add]');
  if (add && storefront) {
    const key = add.dataset.add;
    const productId = key.replace(/:gas_povo$/, '');
    const modality = key.endsWith(':gas_povo') ? 'gas_povo' : 'comum';
    cart[key] = { qty: 1, productId, modality, mode: modality === 'gas_povo' ? 'troca' : (pendingMode[productId] || 'troca') };
    saveCart(currentSlug); refreshProductCard(key);
    return;
  }
  const inc = e.target.closest('[data-inc]');
  if (inc && storefront) {
    const id = inc.dataset.inc;
    if (cart[id]) { cart[id].qty = Math.min(20, cart[id].qty + 1); saveCart(currentSlug); refreshProductCard(id); }
    return;
  }
  const dec = e.target.closest('[data-dec]');
  if (dec && storefront) {
    const id = dec.dataset.dec;
    if (cart[id]) {
      cart[id].qty -= 1;
      if (cart[id].qty <= 0) delete cart[id];
      saveCart(currentSlug); refreshProductCard(id);
    }
    return;
  }
  // Clicar no cartão do produto (nome, foto ou descrição) também adiciona:
  // antes, só o botãozinho "+" funcionava e o toque no produto não fazia nada.
  const card = e.target.closest('[data-add-card]');
  if (card && storefront) {
    const key = card.dataset.addCard;
    const productId = key.replace(/:gas_povo$/, '');
    const modality = key.endsWith(':gas_povo') ? 'gas_povo' : 'comum';
    if (cart[key]) { cart[key].qty = Math.min(20, cart[key].qty + 1); }
    else { cart[key] = { qty: 1, productId, modality, mode: modality === 'gas_povo' ? 'troca' : (pendingMode[productId] || 'troca') }; }
    saveCart(currentSlug); refreshProductCard(key);
  }
});

// ---------- Checkout ----------
function openCheckout() {
  if (!storefront) return;
  const b = storefront.business;
  const byId = Object.fromEntries(storefront.products.map((p) => [p.id, p]));
  const lines = Object.values(cart).map((c) => {
    const p = byId[c.productId]; if (!p) return null;
    return { p, c, unit: productPrice(p, c.mode || 'troca', c.modality) };
  }).filter(Boolean);
  const hasGasPovo = lines.some((l) => l.c.modality === 'gas_povo');
  const hasComum = lines.some((l) => l.c.modality !== 'gas_povo');
  if (!lines.length) { toast('O carrinho está vazio.'); return; }
  const subtotal = lines.reduce((s, l) => s + l.unit * l.c.qty, 0);
  const fee = cartType === 'delivery' ? Number(b.delivery_fee_cents || 0) : 0;
  const payLabel = cartType === 'delivery' ? 'Pagar na entrega' : 'Pagar na retirada';
  const closedNow = b.hours && b.hours.enabled && !b.isOpen;
  // Trocar Entrega/Retirada reabre o checkout: o cupom já aplicado não
  // pode se perder — guarda o código e revalida contra o subtotal atual
  // ao fim da montagem (o desconto depende do subtotal, que pode mudar).
  const prevCoupon = appliedCoupon;
  appliedCoupon = null;
  openModal(`
    <h3>Finalizar pedido — ${esc(b.name)}</h3>
    ${reorderNotice ? `<div class="alert info">${esc(reorderNotice)}</div>` : ''}
    ${closedNow ? `<div class="alert warn">⏰ Fora do horário de atendimento — só pedido agendado.</div>` : ''}
    ${lines.map((l) => `<div class="cart-line"><span>${l.c.qty}× ${esc(l.p.name)} (${l.c.modality === 'gas_povo' ? 'Gás do Povo — troca' : (l.c.mode === 'completo' ? 'completo' : 'troca')})</span><span>${fmt(l.unit * l.c.qty)}</span></div>`).join('')}
    ${hasGasPovo ? `<div class="alert info">🏛️ <strong>Gás do Povo:</strong> pagamento com o cartão do governo${b.gasPovo && b.gasPovo.payment_text ? ` — ${esc(b.gasPovo.payment_text)}` : ''}. Sem Pix neste pedido.</div>` : ''}
    <div class="cart-line"><span>Subtotal</span><span>${fmt(subtotal)}</span></div>
    <div class="cart-line" id="co-discount-line" style="display:none"><span>Cupom <span id="co-discount-code"></span></span><span id="co-discount-value" style="color:var(--green)"></span></div>
    <div class="cart-line"><span>Taxa de entrega</span><span>${cartType === 'delivery' ? fmt(fee) : '—'}</span></div>
    <div class="total-line"><span>Total</span><span id="co-total">${fmt(subtotal + fee)}</span></div>
    <p class="muted"><small>O desconto de fidelidade, se você já completou a cartela, é aplicado automaticamente.</small></p>
    <form id="checkout-form">
      <label>Seu nome</label>
      <input name="customerName" required maxlength="80" placeholder="Seu nome">
      <label>WhatsApp</label>
      <input name="customerPhone" required minlength="8" maxlength="20" placeholder="(22) 99999-9999" inputmode="tel">
      ${hasComum ? `<label>Cupom de desconto${hasGasPovo ? ' (vale só para o gás comum)' : ''}</label>
      <div class="row"><input id="co-coupon" placeholder="Digite o código do cupom" style="flex:2"><button type="button" class="btn" id="apply-coupon" style="flex:0 0 auto">Aplicar</button></div>
      <div id="coupon-msg"></div>` : ''}
      <label>Como quer receber?</label>
      <div class="row">
        <button type="button" class="chip ${cartType === 'delivery' ? 'active' : ''}" id="ct-delivery">🛵 Entrega</button>
        <button type="button" class="chip ${cartType === 'pickup' ? 'active' : ''}" id="ct-pickup">🏪 Retirada</button>
      </div>
      <div id="addr-fields" class="${cartType === 'pickup' ? 'hidden' : ''}">
        <label>Rua</label>
        <input name="street" placeholder="Rua, avenida...">
        <div class="row">
          <div><label>Número</label><input name="number" placeholder="123"></div>
          <div><label>Complemento</label><input name="complement" placeholder="Apto, casa..."></div>
        </div>
        <div class="row">
          <div><label>Bairro</label><input name="neighborhood" placeholder="Bairro"></div>
          <div><label>Referência</label><input name="reference" placeholder="Perto de..."></div>
        </div>
      </div>
      <label>Quando?</label>
      <div class="row">
        <button type="button" class="chip ${closedNow ? '' : 'active'}" id="sch-now" ${closedNow ? 'disabled' : ''}>Para agora</button>
        <button type="button" class="chip ${closedNow ? 'active' : ''}" id="sch-later">Agendar</button>
      </div>
      <div id="sch-fields" class="${closedNow ? '' : 'hidden'}">
        <div class="row">
          <div><label>Data</label><input name="scheduleDate" type="date"></div>
          <div><label>Hora</label><input name="scheduleTime" type="time"></div>
        </div>
      </div>
      <label>Pagamento</label>
      ${hasGasPovo ? `<select name="paymentMethod">
        <option value="gas_povo_cartao" selected>Gás do Povo — cartão do governo</option>
      </select>
      <p class="muted"><small>O pagamento do Gás do Povo é feito com o cartão do governo${b.gasPovo && b.gasPovo.payment_text ? `: ${esc(b.gasPovo.payment_text)}` : ''}.</small></p>`
      : `<select name="paymentMethod">
        <option value="pix">Pix ${b.pix_key ? '' : '(indisponível — revenda sem chave Pix)'}</option>
        <option value="pix_qr" ${b.pixGateway ? '' : 'disabled'}>Pix com QR code ${b.pixGateway ? '' : '(indisponível — gateway não configurado)'}</option>
        <option value="card_online" ${b.cardGateway ? '' : 'disabled'}>Cartão online ${b.cardGateway ? '' : '(indisponível — gateway não configurado)'}</option>
        <option value="dinheiro">Dinheiro</option>
        <option value="cartao">Cartão (maquininha)</option>
        <option value="na_entrega">${payLabel}</option>
      </select>`}
      <label>Observações</label>
      <textarea name="notes" maxlength="300" rows="2" placeholder="Ex.: tocar a campainha duas vezes"></textarea>
      <div id="checkout-msg"></div>
      <button class="btn block" id="co-submit" type="submit" style="margin-top:14px">Confirmar pedido · ${fmt(subtotal + fee)}</button>
    </form>`);
  reorderNotice = '';
  const setType = (t) => {
    cartType = t;
    $('#ct-delivery').classList.toggle('active', t === 'delivery');
    $('#ct-pickup').classList.toggle('active', t === 'pickup');
    $('#addr-fields').classList.toggle('hidden', t === 'pickup');
    openCheckoutRefresh();
  };
  const openCheckoutRefresh = () => { closeModal(); openCheckout(); };
  $('#ct-delivery').addEventListener('click', () => setType('delivery'));
  $('#ct-pickup').addEventListener('click', () => setType('pickup'));
  let scheduled = closedNow;
  $('#sch-now').addEventListener('click', () => {
    scheduled = false;
    $('#sch-now').classList.add('active'); $('#sch-later').classList.remove('active');
    $('#sch-fields').classList.add('hidden');
  });
  $('#sch-later').addEventListener('click', () => {
    scheduled = true;
    $('#sch-later').classList.add('active'); $('#sch-now').classList.remove('active');
    $('#sch-fields').classList.remove('hidden');
  });
  const refreshTotals = () => {
    const disc = appliedCoupon ? appliedCoupon.discountCents : 0;
    $('#co-total').textContent = fmt(subtotal - disc + fee);
    $('#co-submit').textContent = `Confirmar pedido · ${fmt(subtotal - disc + fee)}`;
    if (appliedCoupon) {
      $('#co-discount-line').style.display = '';
      $('#co-discount-code').textContent = appliedCoupon.code;
      $('#co-discount-value').textContent = `− ${fmt(disc)}`;
    } else {
      $('#co-discount-line').style.display = 'none';
    }
  };
  const applyCoupon = async (code) => {
    const msg = $('#coupon-msg');
    if (!code) { msg.innerHTML = '<div class="alert err">Digite o código do cupom.</div>'; return false; }
    const phone = document.querySelector('#checkout-form input[name="customerPhone"]').value.trim();
    try {
      const data = await api('/api/public/coupons/validate', {
        method: 'POST',
        body: JSON.stringify({ slug: currentSlug, code, phone, subtotalCents: subtotal }),
      });
      appliedCoupon = { code: data.coupon.code, discountCents: data.discountCents };
      refreshTotals();
      msg.innerHTML = `<div class="alert ok">Cupom ${esc(data.coupon.code)} aplicado: − ${fmt(data.discountCents)}. <button type="button" class="btn ghost small" id="remove-coupon">Remover</button></div>`;
      $('#remove-coupon').addEventListener('click', () => {
        appliedCoupon = null;
        $('#co-coupon').value = '';
        msg.innerHTML = '';
        refreshTotals();
      });
      return true;
    } catch (err) { msg.innerHTML = `<div class="alert err">${esc(err.message)}</div>`; return false; }
  };
  const applyCouponBtn = $('#apply-coupon');
  if (applyCouponBtn) applyCouponBtn.addEventListener('click', () => applyCoupon($('#co-coupon').value.trim()));
  $('#checkout-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const msg = $('#checkout-msg');
    msg.innerHTML = '';
    const items = Object.values(cart).map((c) => ({ productId: c.productId, qty: c.qty, mode: c.mode || 'troca', modality: c.modality || 'comum' }));
    try {
      const data = await api('/api/public/orders', {
        method: 'POST',
        body: JSON.stringify({
          slug: currentSlug,
          customerName: fd.get('customerName'),
          customerPhone: fd.get('customerPhone'),
          type: cartType,
          address: cartType === 'delivery' ? {
            street: fd.get('street'), number: fd.get('number'),
            complement: fd.get('complement'), neighborhood: fd.get('neighborhood'),
            reference: fd.get('reference'),
          } : null,
          notes: fd.get('notes'),
          items,
          paymentMethod: fd.get('paymentMethod'),
          couponCode: appliedCoupon ? appliedCoupon.code : '',
          scheduleDate: scheduled ? fd.get('scheduleDate') : '',
          scheduleTime: scheduled ? fd.get('scheduleTime') : '',
        }),
      });
      cart = {}; saveCart(currentSlug);
      appliedCoupon = null;
      myOrdersPhone = String(fd.get('customerPhone')).trim();
      localStorage.setItem('gas_phone', myOrdersPhone);
      closeModal();
      showOrderSuccess(data);
      renderStorefront(currentSlug);
    } catch (err) { msg.innerHTML = `<div class="alert err">${esc(err.message)}</div>`; }
  });
  // Cupom aplicado antes de trocar Entrega/Retirada (que reabre o
  // checkout): restaura, revalidado contra o subtotal atual.
  if (prevCoupon && hasComum && $('#co-coupon')) {
    $('#co-coupon').value = prevCoupon.code;
    applyCoupon(prevCoupon.code);
  }
}
function showOrderSuccess(data) {
  const o = data.order;
  const pix = data.pix;
  openModal(`
    <h3>Pedido #${o.number} recebido! 🎉</h3>
    <p>Total: <strong>${fmt(o.total_cents)}</strong> · ${o.type === 'delivery' ? 'Entrega' : 'Retirada'}${o.scheduled_for ? ` · Agendado` : ''}</p>
    ${data.loyaltyApplied ? `<div class="alert ok">Desconto de fidelidade aplicado neste pedido! 🎁</div>` : ''}
    ${o.coupon_code ? `<div class="alert ok">Cupom ${esc(o.coupon_code)} aplicado: − ${fmt(o.discount_cents)}.</div>` : ''}
    ${data.gatewayPix ? `
      <div class="pix-box">
        <p><strong>Pague com Pix (QR code)</strong></p>
        ${data.gatewayPix.qrCodeImage ? `<p style="text-align:center"><img src="${data.gatewayPix.qrCodeImage}" alt="QR code Pix" style="width:200px;height:200px;border-radius:10px"></p>` : ''}
        ${data.gatewayPix.pixCopyPaste ? `<p class="pix-key">${esc(data.gatewayPix.pixCopyPaste)}</p><button class="btn block" id="btn-copy-gw-pix">Copiar código Pix</button>` : ''}
        <p>Valor: <strong>${fmt(data.gatewayPix.amount_cents)}</strong></p>
        <p class="muted"><small>Depois de pagar, o pedido é confirmado automaticamente.</small></p>
      </div>` : ''}
    ${data.cardCheckout ? `
      <div class="pix-box">
        <p><strong>Pagar com cartão</strong></p>
        <a class="btn block" href="${esc(data.cardCheckout.checkoutUrl)}" target="_blank" rel="noopener">Abrir pagamento com cartão</a>
        <p class="muted"><small>Você será levado ao pagamento seguro do provedor.</small></p>
      </div>` : ''}
    ${pix ? `
      <div class="pix-box">
        <p><strong>Pague com Pix</strong></p>
        <p>Chave Pix (${esc(pix.type || 'chave')}):</p>
        <p class="pix-key">${esc(pix.key)}</p>
        <p>Recebedor: ${esc(pix.holder || '')}</p>
        <p>Valor: <strong>${fmt(pix.amount_cents)}</strong></p>
        <button class="btn block" id="btn-copy-pix">Copiar chave Pix</button>
        <p class="muted"><small>Depois de pagar, anexe o comprovante abaixo para a revenda confirmar.</small></p>
      </div>
      <label>Anexar comprovante Pix</label>
      <input type="file" id="receipt-file" accept="image/png,image/jpeg,image/webp,application/pdf">
      <button class="btn ghost block" id="btn-send-receipt" style="margin-top:8px">Enviar comprovante</button>
      <div id="receipt-msg"></div>`
      : o.payment_method === 'gas_povo_cartao'
        ? `<div class="alert info">🏛️ <strong>Gás do Povo:</strong> pague com o cartão do governo ${o.type === 'delivery' ? 'na entrega' : 'na retirada'}${storefront && storefront.business.gasPovo && storefront.business.gasPovo.payment_text ? ` — ${esc(storefront.business.gasPovo.payment_text)}` : ''}.</div>`
        : `<p class="muted">Pagamento: ${esc(PAY_LABEL[o.payment_method] || o.payment_method)} — pague ${o.type === 'delivery' ? 'na entrega' : 'na retirada'}.</p>`}
    <button class="btn block" id="btn-track-order" style="margin-top:12px">Acompanhar meu pedido</button>`);
  const copyBtn = $('#btn-copy-pix');
  if (copyBtn) copyBtn.addEventListener('click', () => copyText(pix.key, 'Chave Pix copiada!'));
  const copyGwBtn = $('#btn-copy-gw-pix');
  if (copyGwBtn && data.gatewayPix) copyGwBtn.addEventListener('click', () => copyText(data.gatewayPix.pixCopyPaste, 'Código Pix copiado!'));
  const sendBtn = $('#btn-send-receipt');
  if (sendBtn) sendBtn.addEventListener('click', async () => {
    const file = $('#receipt-file').files[0];
    const msg = $('#receipt-msg');
    if (!file) { msg.innerHTML = '<div class="alert err">Escolha o arquivo do comprovante.</div>'; return; }
    msg.innerHTML = '<p class="muted">Enviando…</p>';
    try {
      await uploadPublic(`/api/public/orders/${o.id}/receipt`, file, 'comprovante');
      msg.innerHTML = '<div class="alert ok">Comprovante enviado — aguardando a conferência da revenda.</div>';
    } catch (err) { msg.innerHTML = `<div class="alert err">${esc(err.message)}</div>`; }
  });
  $('#btn-track-order').addEventListener('click', () => { closeModal(); openMyOrders(); });
}

// ---------- Meus pedidos ----------
function openMyOrders() {
  myOrdersSig = '';
  openModal(`
    <div class="modal-head">
      <h3>Meus pedidos</h3>
      <button class="btn ghost small" id="btnSomCliente" type="button" title="Som ligado — tocar para silenciar os avisos">🔔</button>
    </div>
    <form id="my-orders-form">
      <label>Seu WhatsApp</label>
      <input name="phone" required minlength="8" maxlength="20" value="${esc(myOrdersPhone)}" placeholder="(22) 99999-9999" inputmode="tel">
      <button class="btn block" type="submit" style="margin-top:10px">Ver meus pedidos</button>
    </form>
    <div id="my-orders-list"></div>
    <button class="btn ghost block" id="btn-my-orders-back" type="button" style="margin-top:12px">← Voltar à loja</button>`);
  updateSomClienteBtn();
  $('#btnSomCliente').addEventListener('click', () => {
    somLigado = !somLigado;
    localStorage.setItem('gasSom', somLigado ? 'on' : 'off');
    updateSomClienteBtn();
    if (somLigado) beep(1);
  });
  $('#btn-my-orders-back').addEventListener('click', closeModal);
  $('#my-orders-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    myOrdersPhone = new FormData(e.target).get('phone').trim();
    localStorage.setItem('gas_phone', myOrdersPhone);
    await loadMyOrders();
  });
  if (myOrdersPhone) loadMyOrders();
}
async function loadMyOrders() {
  const list = $('#my-orders-list');
  if (!list || !currentSlug) return;
  list.innerHTML = '<p class="muted">Carregando…</p>';
  try {
    const data = await api(`/api/public/my-orders?slug=${encodeURIComponent(currentSlug)}&phone=${encodeURIComponent(myOrdersPhone)}`);
    const orders = data.orders || [];
    // Bip quando um pedido muda de status ou de pagamento (a lista já se
    // atualiza sozinha a cada 20 s). Na primeira carga não toca — igual
    // ao bip do painel do dono.
    const sig = orders.map((o) => `${o.id}:${o.status}:${o.payment_status}`).join('|');
    if (myOrdersSig && sig !== myOrdersSig) beep(5);
    myOrdersSig = sig;
    const loyalty = data.loyalty || {};
    const plans = data.plans || [];
    list.innerHTML = `
      ${loyalty.active ? `<div class="card loyalty-card">
        <strong>⭐ Fidelidade</strong>
        <div class="stamps-row">${'●'.repeat(loyalty.stamps || 0)}${'○'.repeat(Math.max(0, (loyalty.goal || 10) - (loyalty.stamps || 0)))}</div>
        <p class="muted">${loyalty.stamps || 0} de ${loyalty.goal || 10} selos — ${loyalty.remaining || 0} ${loyalty.remaining === 1 ? 'pedido' : 'pedidos'} para ganhar ${esc(loyalty.label || '')}.</p>
      </div>` : ''}
      ${plans.length ? `<div class="card"><strong>📅 Entregas programadas</strong>
        ${plans.map((p) => `<div class="cart-line"><span>${esc(p.product_name || '')} · a cada ${p.interval_days} dias · próxima: ${esc(String(p.next_date || '').split('-').reverse().join('/'))}</span><span>${p.active ? 'Ativa' : 'Pausada'}</span></div>`).join('')}
      </div>` : ''}
      ${orders.length ? orders.map((o) => orderCard(o, true)).join('') : '<p class="muted">Nenhum pedido com esse WhatsApp ainda.</p>'}
      <button class="btn ghost block" id="btn-new-plan">📅 Criar entrega programada</button>`;
    $('#btn-new-plan').addEventListener('click', openRecurringForm);
    clearInterval(myOrdersTimer);
    myOrdersTimer = setInterval(() => { if ($('#my-orders-list')) loadMyOrders(); }, 20000);
  } catch (e) { list.innerHTML = `<div class="alert err">${esc(e.message)}</div>`; }
}
function orderTimeline(o) {
  const steps = o.type === 'delivery'
    ? [['received', 'Recebido'], ['preparing', 'Em preparo'], ['out', 'Saiu para entrega'], ['done', 'Entregue']]
    : [['received', 'Recebido'], ['preparing', 'Em preparo'], ['ready', 'Pronto para retirada'], ['done', 'Retirado']];
  if (o.status === 'cancelled') return '<p class="low">Pedido cancelado.</p>';
  const idx = steps.findIndex(([s]) => s === o.status);
  return `<div class="track">${steps.map(([s, label], i) => `
    ${i ? '<div class="track-line"></div>' : ''}
    <div class="track-step ${i < idx ? 'done' : i === idx ? 'current' : ''}">
      <div class="track-dot">${i < idx ? '✓' : i + 1}</div>
      <div class="track-label">${label}</div>
    </div>`).join('')}</div>`;
}
function orderCard(o, isClient) {
  const items = (o.items || []).map((i) => itemLabel(i)).join('<br>');
  return `<div class="card order-card ${o.scheduled_for ? 'scheduled' : ''}">
    <div class="head">
      <strong>Pedido #${o.number}</strong>
      <span class="status ${o.status}">${esc(STATUS_LABEL[o.status] || o.status)}</span>
    </div>
    ${o.scheduled_for ? `<p><span class="status scheduled">📅 Agendado</span></p>` : ''}
    ${gasPovoBadge(o) ? `<p>${gasPovoBadge(o)}</p>` : ''}
    ${orderTimeline(o)}
    <p>${items}</p>
    <p class="muted">${o.type === 'delivery' ? '🛵 Entrega' : '🏪 Retirada'} · ${esc(PAY_LABEL[o.payment_method] || o.payment_method)} · <span class="status pay-${o.payment_status}">${esc(PAY_STATUS_LABEL[o.payment_status] || o.payment_status)}</span></p>
    ${o.payment_note ? `<p class="low">Motivo: ${esc(o.payment_note)}</p>` : ''}
    <p><strong>Total: ${fmt(o.total_cents)}</strong>${o.discount_cents ? ` <small>(desconto${o.coupon_code ? ` cupom ${esc(o.coupon_code)}` : ''} ${fmt(o.discount_cents)})</small>` : ''}</p>
    ${o.payment_status === 'rejected' && o.payment_method === 'pix' ? `
      <label>Anexar comprovante novamente</label>
      <input type="file" id="receipt-file-${o.id}" accept="image/png,image/jpeg,image/webp,application/pdf">
      <button class="btn ghost small" data-resend-receipt="${o.id}">Enviar comprovante</button>
      <div id="receipt-msg-${o.id}"></div>` : ''}
    ${isClient && o.status !== 'cancelled' ? `<button class="btn ghost small" data-reorder="${o.id}">↻ Pedir novamente</button>` : ''}
  </div>`;
}
document.addEventListener('click', async (e) => {
  const resend = e.target.closest('[data-resend-receipt]');
  if (resend) {
    const id = resend.dataset.resendReceipt;
    const file = $(`#receipt-file-${id}`) ? $(`#receipt-file-${id}`).files[0] : null;
    const msg = $(`#receipt-msg-${id}`);
    if (!file) { if (msg) msg.innerHTML = '<div class="alert err">Escolha o arquivo do comprovante.</div>'; return; }
    try {
      await uploadPublic(`/api/public/orders/${id}/receipt`, file, 'comprovante');
      toast('Comprovante enviado — aguardando conferência.');
      loadMyOrders();
    } catch (err) { if (msg) msg.innerHTML = `<div class="alert err">${esc(err.message)}</div>`; }
    return;
  }
  const reorder = e.target.closest('[data-reorder]');
  if (reorder && storefront) {
    const id = reorder.dataset.reorder;
    try {
      const data = await api(`/api/public/my-orders?slug=${encodeURIComponent(currentSlug)}&phone=${encodeURIComponent(myOrdersPhone)}`);
      const o = (data.orders || []).find((x) => x.id === id);
      if (!o) { toast('Pedido não encontrado.'); return; }
      const byId = Object.fromEntries(storefront.products.map((p) => [p.id, p]));
      cart = {};
      const missing = [];
      for (const it of o.items || []) {
        const p = byId[it.product_id];
        if (!p || p.available === false) { missing.push(it.name); continue; }
        const modality = it.modality === 'gas_povo' ? 'gas_povo' : 'comum';
        cart[cartKey(p.id, modality)] = { qty: Math.min(20, Number(it.quantity) || 1), productId: p.id, modality, mode: modality === 'gas_povo' ? 'troca' : (it.mode || 'troca') };
      }
      saveCart(currentSlug);
      closeModal();
      reorderNotice = missing.length ? `Itens indisponíveis e removidos do pedido repetido: ${missing.join(', ')}.` : '';
      renderStorefront(currentSlug);
      setTimeout(openCheckout, 100);
    } catch (err) { toast(err.message); }
  }
});
function openRecurringForm() {
  if (!storefront) return;
  const products = storefront.products.filter((p) => p.available !== false);
  openModal(`
    <h3>📅 Criar entrega programada</h3>
    <p class="muted">Receba o gás automaticamente de tempos em tempos — a revenda gera o pedido na data certa.</p>
    <form id="recurring-form">
      <label>Seu nome</label>
      <input name="customerName" required maxlength="80" placeholder="Seu nome">
      <label>Endereço de entrega</label>
      <input name="street" required placeholder="Rua e número">
      <label>Produto</label>
      <select name="productId">${products.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select>
      <label>Troca ou completo?</label>
      <select name="mode"><option value="troca">Troca do vazio</option><option value="completo">Completo (vasilhame novo)</option></select>
      <div class="row">
        <div><label>Quantidade</label><input name="quantity" type="number" min="1" max="20" value="1"></div>
        <div><label>A cada (dias)</label><input name="intervalDays" type="number" min="1" max="365" value="30"></div>
      </div>
      <label>Primeira entrega</label>
      <input name="nextDate" type="date" required>
      <label>Pagamento</label>
      <select name="paymentMethod">
        <option value="pix">Pix</option>
        <option value="dinheiro">Dinheiro</option>
        <option value="cartao">Cartão (maquininha)</option>
        <option value="na_entrega">Pagar na entrega</option>
      </select>
      <div id="recurring-msg"></div>
      <button class="btn block" type="submit" style="margin-top:12px">Criar entrega programada</button>
    </form>`);
  $('#recurring-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const msg = $('#recurring-msg');
    msg.innerHTML = '';
    try {
      await api('/api/public/recurring-plans', {
        method: 'POST',
        body: JSON.stringify({
          slug: currentSlug,
          customerName: fd.get('customerName'), customerPhone: myOrdersPhone,
          address: { street: fd.get('street'), number: '', complement: '', neighborhood: '', reference: '' },
          productId: fd.get('productId'), mode: fd.get('mode'),
          quantity: fd.get('quantity'), intervalDays: fd.get('intervalDays'),
          nextDate: fd.get('nextDate'), paymentMethod: fd.get('paymentMethod'),
        }),
      });
      toast('Entrega programada criada!');
      closeModal(); openMyOrders();
    } catch (err) { msg.innerHTML = `<div class="alert err">${esc(err.message)}</div>`; }
  });
}

// Espera em ms (usada nas novas tentativas de conferência de login).
const waitMs = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- Avisos sonoros (Web Audio API, sem arquivo externo) ----------
// Mesmo modelo do app da barbearia: quando chega um pedido novo ou um
// pedido muda de status, o painel do dono toca 5 bips altos. O navegador
// só libera áudio depois da primeira interação do usuário com a página
// — por isso o primeiro bip pode não tocar antes de um toque.
let somLigado = localStorage.getItem('gasSom') !== 'off';
let audioCtx = null;
function ensureAudio() {
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
  } catch (e) { /* sem áudio neste navegador */ }
}
document.addEventListener('pointerdown', ensureAudio);
function beep(times = 5) {
  if (!somLigado) return;
  try {
    ensureAudio(); if (!audioCtx) return;
    const t0 = audioCtx.currentTime + 0.02;
    for (let i = 0; i < times; i++) {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.connect(g); g.connect(audioCtx.destination);
      o.type = 'sine'; o.frequency.value = 880;
      const s = t0 + i * 0.22;
      g.gain.setValueAtTime(0.0001, s);
      g.gain.exponentialRampToValueAtTime(0.9, s + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, s + 0.2);
      o.start(s); o.stop(s + 0.22);
    }
  } catch (e) { /* sem áudio neste navegador */ }
}
function updateSomBtn() {
  const b = $('#btnSom'); if (!b) return;
  b.textContent = somLigado ? '🔔' : '🔇';
  b.title = somLigado ? 'Som ligado — tocar para silenciar os avisos' : 'Som silenciado — tocar para ativar os avisos';
}
// Mesmo botão, na tela "Meus pedidos" do cliente (id próprio porque o
// painel do dono usa #btnSom; a preferência é a mesma, salva por aparelho).
function updateSomClienteBtn() {
  const b = $('#btnSomCliente'); if (!b) return;
  b.textContent = somLigado ? '🔔' : '🔇';
  b.title = somLigado ? 'Som ligado — tocar para silenciar os avisos' : 'Som silenciado — tocar para ativar os avisos';
}

// ---------- Painel do dono ----------
async function renderOwner(slug) {
  topnav.innerHTML = '';
  // Sem sessão ou com login forçado (5 toques): pede a senha sempre.
  if (!getToken() || forceOwnerLogin) {
    app.innerHTML = ownerLoginForm(slug, forceOwnerLogin ? 'Confirme a senha do dono para abrir a gestão.' : '');
    doOwnerLogin(slug);
    return;
  }
  // Confere o login salvo com o servidor. Só apaga o token quando o
  // servidor diz que ele é inválido (401/403). Falha de rede ou erro 5xx
  // (serviço gratuito acordando) NÃO apaga o login: tenta de novo
  // sozinho algumas vezes e, se não conectar, oferece "Tentar de novo"
  // mantendo o token salvo.
  let profile;
  let attempt = 0;
  while (true) {
    if (!(location.hash || '').startsWith('#gestao')) return; // saiu da tela
    try {
      profile = await apiAuth('/api/owner/profile');
      break;
    } catch (e) {
      if (e.status === 401 || e.status === 403) {
        setToken('');
        app.innerHTML = ownerLoginForm(slug, 'Sessão expirada — entre de novo.');
        doOwnerLogin(slug);
        return;
      }
      attempt += 1;
      if (attempt >= 3) {
        app.innerHTML = `
          <div class="card">
            <h2>Sem conexão</h2>
            <div class="alert warn">Não consegui falar com o servidor. Seu login continua salvo — tente de novo em instantes.</div>
            <button class="btn block" id="btn-retry-profile" style="margin-top:12px">Tentar de novo</button>
            <p class="muted" style="text-align:center"><button class="btn ghost small" id="btn-retry-other-account">Entrar com outra conta</button></p>
          </div>`;
        $('#btn-retry-profile').addEventListener('click', () => renderOwner(slug));
        $('#btn-retry-other-account').addEventListener('click', () => {
          setToken('');
          app.innerHTML = ownerLoginForm(slug, '');
          doOwnerLogin(slug);
        });
        return;
      }
      app.innerHTML = `
        <div class="card">
          <h2>Entrar como dono</h2>
          <div class="alert warn">Sem conexão — tentando de novo… (tentativa ${attempt + 1} de 3)</div>
        </div>`;
      await waitMs(2000);
    }
  }
  const biz = profile.business;
  currentSlug = biz.slug;
  applyBrand(biz.brand_color);
  const tabs = [
    ['orders', '📋 Pedidos'], ['products', '🔥 Produtos'], ['stock', '📦 Estoque'],
    ['drivers', '🛵 Entregadores'], ['customers', '👥 Clientes'], ['finance', '💰 Financeiro'],
    ['plans', '📅 Programadas'], ['reports', '📊 Relatórios'], ['coupons', '🎟️ Cupons'],
    ['integrations', '🔌 Integrações'], ['share', '🔗 Compartilhar'], ['settings', '⚙️ Ajustes'],
  ];
  topnav.innerHTML = `<span class="muted">${esc(biz.name)}</span>
    <a class="btn ghost small" href="#pedir-${biz.slug}">Ver página do cliente</a>
    <button class="btn ghost small" id="btnSom" title="Som ligado — tocar para silenciar os avisos">🔔</button>
    <button class="btn ghost small" id="btn-owner-logout">Sair</button>`;
  updateSomBtn();
  $('#btnSom').addEventListener('click', () => {
    somLigado = !somLigado;
    localStorage.setItem('gasSom', somLigado ? 'on' : 'off');
    updateSomBtn();
    if (somLigado) beep(1);
  });
  $('#btn-owner-logout').addEventListener('click', async () => {
    await api('/api/businesses/logout', { method: 'POST', headers: { Authorization: `Bearer ${getToken()}` } }).catch(() => {});
    setToken(''); location.hash = '#cadastrar'; route();
  });
  app.innerHTML = `
    ${shouldShowInstallBanner() ? installBannerHtml('dono') : ''}
    <div class="card">
      <div class="store-head">
        ${biz.logo_url ? `<img class="logo" src="${esc(biz.logo_url)}" alt="Logo">` : '<span style="font-size:44px;line-height:1">🔥</span>'}
        <div><h1>${esc(biz.name)}</h1><p class="muted">${esc(biz.email || '')}</p></div>
      </div>
    </div>
    <div class="tabs">${tabs.map(([k, label]) => `<button class="tab ${ownerTab === k ? 'active' : ''}" data-tab="${k}">${label}</button>`).join('')}</div>
    <div id="owner-body"></div>
    <p class="footer-note">${appVersionText()}</p>`;
  wireInstallBanner();
  $$('.tab').forEach((t) => t.addEventListener('click', () => { ownerTab = t.dataset.tab; renderOwner(biz.slug); }));
  const body = $('#owner-body');
  // Seção de compartilhamento na tela inicial do painel (aba Pedidos):
  // o link da loja fica visível logo que o dono entra, sem precisar
  // procurar em Ajustes. A seção completa continua na aba Compartilhar.
  if (ownerTab === 'orders') {
    const shareSlot = document.createElement('div');
    body.parentNode.insertBefore(shareSlot, body);
    renderOwnerShareHome(shareSlot, biz);
  }
  if (ownerTab === 'orders') await renderOwnerOrders(body, biz);
  else if (ownerTab === 'products') await renderOwnerProducts(body, biz);
  else if (ownerTab === 'stock') await renderOwnerStock(body, biz);
  else if (ownerTab === 'drivers') await renderOwnerDrivers(body, biz);
  else if (ownerTab === 'customers') await renderOwnerCustomers(body, biz);
  else if (ownerTab === 'finance') await renderOwnerFinance(body, biz);
  else if (ownerTab === 'plans') await renderOwnerPlans(body, biz);
  else if (ownerTab === 'reports') await renderOwnerReports(body, biz);
  else if (ownerTab === 'coupons') await renderOwnerCoupons(body, biz);
  else if (ownerTab === 'integrations') await renderOwnerIntegrations(body, biz);
  else if (ownerTab === 'share') renderOwnerShare(body, biz);
  else if (ownerTab === 'settings') await renderOwnerSettings(body, biz);
}

// ---------- Impressão do pedido (comanda térmica 72 mm) ----------
// A comanda é montada num container próprio (#print-area, fora do #app)
// e impressa com window.print(). O CSS @media print esconde o resto do
// app e mostra só o pedido. Imprimir não chama a API: não altera o
// pedido nem o fluxo de status.
function orderTicketHtml(o, business) {
  const typeLine = o.type === 'delivery' ? 'Entrega' : 'Retirada';
  const addressLine = o.type === 'delivery' && o.address_json
    ? `${o.address_json.street || ''}, ${o.address_json.number || ''}${o.address_json.complement ? ' — ' + o.address_json.complement : ''} — ${o.address_json.neighborhood || ''}${o.address_json.reference ? ` (${o.address_json.reference})` : ''}`
    : '';
  const itemsHtml = (o.items || []).map((i) => `
    <div class="tk-line"><span>${i.quantity}× ${esc(i.name)} (${i.mode === 'completo' ? 'completo' : 'troca'})</span><span>${fmt(i.line_total_cents)}</span></div>`).join('');
  return `
    <div class="ticket">
      <div class="tk-center tk-title">${esc(business.name)}</div>
      <div class="tk-center">PEDIDO #${o.number}</div>
      <div class="tk-sep"></div>
      <div>${esc(new Date(o.created_at).toLocaleString('pt-BR'))}</div>
      ${o.scheduled_for ? `<div><b>Agendado para ${esc(new Date(o.scheduled_for).toLocaleString('pt-BR'))}</b></div>` : ''}
      <div>Cliente: <b>${esc(o.customer_name)}</b></div>
      <div>WhatsApp: ${esc(o.customer_phone)}</div>
      <div>Tipo: <b>${esc(typeLine)}</b></div>
      ${addressLine ? `<div>Endereço: ${esc(addressLine)}</div>` : ''}
      <div class="tk-sep"></div>
      ${itemsHtml}
      <div class="tk-sep"></div>
      ${o.discount_cents ? `<div class="tk-line"><span>Subtotal</span><span>${fmt(o.subtotal_cents)}</span></div><div class="tk-line"><span>Desconto${o.coupon_code ? ` (cupom ${esc(o.coupon_code)})` : ''}</span><span>− ${fmt(o.discount_cents)}</span></div>` : ''}
      ${o.delivery_fee_cents ? `<div class="tk-line"><span>Taxa de entrega</span><span>${fmt(o.delivery_fee_cents)}</span></div>` : ''}
      <div class="tk-line tk-total"><span>TOTAL</span><span>${fmt(o.total_cents)}</span></div>
      <div>Pagamento: <b>${esc(PAY_LABEL[o.payment_method] || o.payment_method)}</b>${o.has_gas_povo ? ' — GÁS DO POVO' : ''} — ${esc(PAY_STATUS_LABEL[o.payment_status] || o.payment_status)}</div>
      ${o.notes ? `<div>Obs. do pedido: ${esc(o.notes)}</div>` : ''}
      <div class="tk-sep"></div>
      <div class="tk-center tk-small">Impresso em ${esc(new Date().toLocaleString('pt-BR'))}</div>
    </div>`;
}
function printOrder(o, business) {
  const area = $('#print-area');
  if (!area) return;
  area.innerHTML = orderTicketHtml(o, business);
  window.print();
}

// ---------- Pedidos (dono) ----------
async function renderOwnerOrders(body, biz) {
  body.innerHTML = '<p class="muted">Carregando pedidos…</p>';
  const load = async (opts = {}) => {
    try {
      const data = await apiAuth('/api/owner/orders');
      const orders = data.orders || [];
      // Bip quando chega pedido novo ou um pedido muda de status (a
      // atualização automática roda a cada 20 s). Na primeira carga não
      // toca. Ações do próprio dono passam { silent: true }.
      const sig = orders.map((o) => `${o.id}:${o.status}:${o.payment_status}`).join('|');
      if (!opts.silent && ownerOrdersSig && sig !== ownerOrdersSig) beep(5);
      ownerOrdersSig = sig;
      const drivers = data.drivers || [];
      const byId = Object.fromEntries(drivers.map((d) => [d.id, d]));
      const povoFilter = body.dataset.povoFilter || 'todos';
      const matchPovo = (o) => povoFilter === 'todos'
        || (povoFilter === 'gas_povo' && (o.has_gas_povo === true || (o.items || []).some((i) => i.modality === 'gas_povo')))
        || (povoFilter === 'comum' && !(o.has_gas_povo === true || (o.items || []).some((i) => i.modality === 'gas_povo')));
      const scheduled = orders.filter((o) => matchPovo(o) && o.scheduled_for && o.status !== 'done' && o.status !== 'cancelled');
      const active = orders.filter((o) => matchPovo(o) && !o.scheduled_for && o.status !== 'done' && o.status !== 'cancelled');
      const done = orders.filter((o) => matchPovo(o) && (o.status === 'done' || o.status === 'cancelled'));
      const card = (o) => {
        const items = (o.items || []).map((i) => itemLabel(i)).join('<br>');
        const nextBtns = {
          received: [['preparing', 'Iniciar preparo']],
          preparing: o.type === 'delivery' ? [['out', 'Saiu p/ entrega']] : [['ready', 'Marcar pronto']],
          ready: [['done', 'Marcar como retirado']],
          out: [['done', 'Marcar como entregue']],
        }[o.status] || [];
        return `<div class="card order-card ${o.scheduled_for ? 'scheduled' : ''}">
          <div class="head"><strong>Pedido #${o.number}</strong><span class="status ${o.status}">${esc(STATUS_LABEL[o.status] || o.status)}</span></div>
          ${o.scheduled_for ? `<p><span class="status scheduled">📅 Agendado</span></p>` : ''}
          ${gasPovoBadge(o) ? `<p>${gasPovoBadge(o)}</p>` : ''}
          <p><strong>${esc(o.customer_name)}</strong> · ${esc(o.customer_phone)} ${o.customer_phone ? `<a class="btn ghost small" href="${waLink(o.customer_phone, `Olá ${o.customer_name}! Aqui é da ${biz.name} — sobre o seu pedido #${o.number}.`)}" target="_blank" rel="noopener">💬 WhatsApp</a>` : ''}</p>
          <p>${items}</p>
          <p class="muted">${o.type === 'delivery' ? `🛵 Entrega — ${esc([o.address_json?.street, o.address_json?.number, o.address_json?.neighborhood].filter(Boolean).join(', '))}` : '🏪 Retirada'}</p>
          ${o.notes ? `<p>Obs.: ${esc(o.notes)}</p>` : ''}
          ${o.driver_id && byId[o.driver_id] ? `<p>Entregador: <strong>${esc(byId[o.driver_id].name)}</strong></p>` : ''}
          <p><strong>Total: ${fmt(o.total_cents)}</strong>${o.coupon_code ? ` · cupom ${esc(o.coupon_code)}` : ''} · ${esc(PAY_LABEL[o.payment_method] || o.payment_method)} · <span class="status pay-${o.payment_status}">${esc(PAY_STATUS_LABEL[o.payment_status] || o.payment_status)}</span></p>
          ${o.payment_note ? `<p class="low">Motivo da rejeição: ${esc(o.payment_note)}</p>` : ''}
          ${o.receipt_url ? `<p><button class="btn ghost small" data-view-receipt="${o.id}">🧾 Ver comprovante Pix</button></p>` : ''}
          <div class="kbd-row">
            ${nextBtns.map(([s, label]) => `<button class="btn" data-order-status="${o.id}:${s}">${label}</button>`).join('')}
            ${o.status !== 'done' && o.status !== 'cancelled' ? `<button class="btn ghost" data-order-status="${o.id}:cancelled">Cancelar</button>` : ''}
            ${o.payment_status !== 'paid' && o.status !== 'cancelled' ? `<button class="btn green" data-mark-paid="${o.id}">Confirmar pagamento</button>` : ''}
            ${o.payment_status === 'receipt_sent' ? `<button class="btn green" data-receipt-ok="${o.id}">Aprovar comprovante</button><button class="btn danger" data-receipt-no="${o.id}">Recusar comprovante</button>` : ''}
            <button class="btn ghost" data-print-order="${o.id}">🖨️ Imprimir</button>
            ${o.payment_status !== 'paid' && o.status !== 'cancelled' && (o.payment_method === 'pix' || o.payment_method === 'pix_qr') ? `<button class="btn ghost" data-gateway-pix="${o.id}">💳 Cobrar Pix (QR)</button>` : ''}
          </div>
          <div style="margin-top:8px">
            <label>Entregador</label>
            <select data-assign-driver="${o.id}">
              <option value="">— Sem entregador —</option>
              ${drivers.filter((d) => d.active !== false).map((d) => `<option value="${d.id}" ${o.driver_id === d.id ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}
            </select>
          </div>
          ${o.type === 'delivery' && o.status !== 'done' && o.status !== 'cancelled' ? `
          <div style="margin-top:8px">
            <label>🛵 Link do entregador</label>
            ${o.driver_token ? `<div class="linkbox">${esc(driverLink(o.driver_token))}</div>
            <div class="kbd-row">
              <button class="btn ghost small" data-copy-driver-link="${o.driver_token}">Copiar link</button>
              <button class="btn ghost small" data-driver-link="${o.id}">Gerar novo link</button>
            </div>` : `<p class="muted">Gere o link e envie ao entregador — ele confirma a saída, a entrega e o pagamento pelo celular dele, sem precisar avisar você.</p>
            <button class="btn ghost small" data-driver-link="${o.id}">Enviar link ao entregador</button>`}
          </div>` : ''}
        </div>`;
      };
      body.innerHTML = `
        <div class="row" style="margin-bottom:10px">
          <button class="chip ${povoFilter === 'todos' ? 'active' : ''}" data-povo-filter="todos">Todos os pedidos</button>
          <button class="chip ${povoFilter === 'comum' ? 'active' : ''}" data-povo-filter="comum">🔥 Gás comum</button>
          <button class="chip ${povoFilter === 'gas_povo' ? 'active' : ''}" data-povo-filter="gas_povo">🏛️ Gás do Povo</button>
        </div>
        ${scheduled.length ? `<h3>📅 Agendados</h3><div class="orders-grid">${scheduled.map(card).join('')}</div>` : ''}
        <h3>Pedidos em aberto</h3>
        ${active.length ? `<div class="orders-grid">${active.map(card).join('')}</div>` : '<p class="muted">Nenhum pedido em aberto.</p>'}
        <h3>Concluídos / cancelados</h3>
        ${done.length ? `<div class="orders-grid">${done.slice(0, 20).map(card).join('')}</div>` : '<p class="muted">Nenhum pedido concluído ainda.</p>'}`;
    } catch (e) { body.innerHTML = `<div class="alert err">${esc(e.message)}</div>`; }
  };
  await load();
  clearInterval(ownerOrdersTimer);
  ownerOrdersTimer = setInterval(load, 20000);
  body.addEventListener('click', async (e) => {
    const pf = e.target.closest('[data-povo-filter]');
    if (pf) { body.dataset.povoFilter = pf.dataset.povoFilter; await load({ silent: true }); return; }
    const st = e.target.closest('[data-order-status]');
    if (st) {
      const [id, status] = st.dataset.orderStatus.split(':');
      try { await apiAuth(`/api/owner/orders/${id}/status`, { method: 'POST', body: JSON.stringify({ status }) }); await load({ silent: true }); }
      catch (err) { toast(err.message); }
      return;
    }
    const mp = e.target.closest('[data-mark-paid]');
    if (mp) {
      try { await apiAuth(`/api/owner/orders/${mp.dataset.markPaid}/mark-paid`, { method: 'POST', body: JSON.stringify({}) }); toast('Pagamento confirmado!'); await load({ silent: true }); }
      catch (err) { toast(err.message); }
      return;
    }
    const dl = e.target.closest('[data-driver-link]');
    if (dl) {
      const orderId = dl.dataset.driverLink;
      try {
        const data = await apiAuth(`/api/owner/orders/${orderId}/driver-link`, { method: 'POST', body: JSON.stringify({}) });
        const link = driverLink(data.token);
        const msg = `Olá! Aqui é da ${biz.name} — entrega do pedido #${data.order.number}. Confirme a saída, a entrega e o pagamento neste link: ${link}`;
        if (data.driver_phone) {
          window.open(waLink(data.driver_phone, msg), '_blank');
          toast('Abrindo o WhatsApp do entregador…');
        } else {
          copyText(link, 'Link do entregador copiado — envie a ele!');
        }
        await load({ silent: true });
      } catch (err) { toast(err.message); }
      return;
    }
    const cdl = e.target.closest('[data-copy-driver-link]');
    if (cdl) {
      copyText(driverLink(cdl.dataset.copyDriverLink), 'Link do entregador copiado!');
      return;
    }
    const ok = e.target.closest('[data-receipt-ok]');
    if (ok) {
      try { await apiAuth(`/api/owner/orders/${ok.dataset.receiptOk}/receipt-review`, { method: 'POST', body: JSON.stringify({ action: 'approve' }) }); toast('Comprovante aprovado — pedido pago!'); await load({ silent: true }); }
      catch (err) { toast(err.message); }
      return;
    }
    const no = e.target.closest('[data-receipt-no]');
    if (no) {
      const reason = prompt('Motivo da rejeição do comprovante:');
      if (!reason) return;
      try { await apiAuth(`/api/owner/orders/${no.dataset.receiptNo}/receipt-review`, { method: 'POST', body: JSON.stringify({ action: 'reject', reason }) }); await load({ silent: true }); }
      catch (err) { toast(err.message); }
      return;
    }
    const pr = e.target.closest('[data-print-order]');
    if (pr) {
      try {
        const data = await apiAuth('/api/owner/orders');
        const o = (data.orders || []).find((x) => x.id === pr.dataset.printOrder);
        if (!o) return;
        printOrder(o, biz);
      } catch (err) { toast(err.message); }
      return;
    }
    const gp = e.target.closest('[data-gateway-pix]');
    if (gp) {
      const orderId = gp.dataset.gatewayPix;
      openModal(`<h3>Cobrar Pix (QR code) — Pedido</h3>
        <p class="muted">Gera a cobrança no gateway configurado em Integrações (Asaas ou Mercado Pago) e mostra o QR code com copia-e-cola. O Pix manual continua valendo.</p>
        <label>Provedor</label>
        <select id="gw-provider">
          <option value="">Automático (Asaas primeiro)</option>
          <option value="asaas">Asaas</option>
          <option value="mercadopago">Mercado Pago</option>
        </select>
        <div id="gw-pix-msg"></div>
        <div id="gw-pix-result"></div>
        <button class="btn block" id="btn-gen-gw-pix" style="margin-top:12px">Gerar cobrança Pix</button>`);
      $('#btn-gen-gw-pix').addEventListener('click', async () => {
        const msg = $('#gw-pix-msg');
        msg.innerHTML = '<p class="muted">Gerando…</p>';
        try {
          const data = await apiAuth('/api/owner/gateway/pix', { method: 'POST', body: JSON.stringify({ orderId, gateway: $('#gw-provider').value }) });
          $('#gw-pix-result').innerHTML = `
            <div class="pix-box" style="text-align:center">
              <p><strong>Pix via ${esc(data.gateway === 'asaas' ? 'Asaas' : 'Mercado Pago')}</strong> — ${fmt(data.amount_cents)}</p>
              ${data.qrCodeImage ? `<img src="${data.qrCodeImage}" alt="QR code Pix" style="width:200px;height:200px;border-radius:10px">` : ''}
              ${data.pixCopyPaste ? `<p class="pix-key">${esc(data.pixCopyPaste)}</p><button class="btn block" id="btn-copy-gw-charge">Copiar código Pix</button>` : '<p class="muted">O provedor não devolveu o QR — tente de novo.</p>'}
            </div>`;
          const cp = $('#btn-copy-gw-charge');
          if (cp) cp.addEventListener('click', () => copyText(data.pixCopyPaste, 'Código Pix copiado!'));
          msg.innerHTML = '';
        } catch (err) { msg.innerHTML = `<div class="alert err">${esc(err.message)}</div>`; }
      });
      return;
    }
    const vr = e.target.closest('[data-view-receipt]');
    if (vr) {
      try {
        const data = await apiAuth('/api/owner/orders');
        const o = (data.orders || []).find((x) => x.id === vr.dataset.viewReceipt);
        if (!o || !o.receipt_url) return;
        openModal(`<h3>Comprovante — Pedido #${o.number}</h3>
          ${o.receipt_mime === 'application/pdf'
            ? `<p><a class="btn" href="${o.receipt_url}" target="_blank" rel="noopener">Abrir PDF do comprovante</a></p>`
            : `<img src="${o.receipt_url}" alt="Comprovante" style="width:100%;border-radius:12px">`}
          <div class="kbd-row"><button class="btn green" id="modal-receipt-ok">Aprovar</button><button class="btn danger" id="modal-receipt-no">Recusar</button></div>`);
        $('#modal-receipt-ok').addEventListener('click', async () => {
          try { await apiAuth(`/api/owner/orders/${o.id}/receipt-review`, { method: 'POST', body: JSON.stringify({ action: 'approve' }) }); closeModal(); toast('Comprovante aprovado!'); await load(); }
          catch (err) { toast(err.message); }
        });
        $('#modal-receipt-no').addEventListener('click', async () => {
          const reason = prompt('Motivo da rejeição do comprovante:');
          if (!reason) return;
          try { await apiAuth(`/api/owner/orders/${o.id}/receipt-review`, { method: 'POST', body: JSON.stringify({ action: 'reject', reason }) }); closeModal(); await load(); }
          catch (err) { toast(err.message); }
        });
      } catch (err) { toast(err.message); }
    }
  });
  body.addEventListener('change', async (e) => {
    const sel = e.target.closest('[data-assign-driver]');
    if (!sel) return;
    try {
      await apiAuth(`/api/owner/orders/${sel.dataset.assignDriver}/driver`, { method: 'POST', body: JSON.stringify({ driverId: sel.value }) });
      toast('Entregador atualizado.');
    } catch (err) { toast(err.message); }
  });
}

// ---------- Produtos (dono) ----------
async function renderOwnerProducts(body, biz) {
  const data = await apiAuth('/api/owner/products');
  const products = data.products || [];
  body.innerHTML = `
    <div class="card">
      <div class="row" style="justify-content:space-between"><h3>Produtos</h3><button class="btn" id="btn-new-product">＋ Novo produto</button></div>
      <p class="muted">Preço da troca (cliente devolve o vazio) e preço completo (vasilhame novo). Os produtos P13, P45 e água já vêm cadastrados — ative só os que você vende. Ajuste as quantidades na aba Estoque.</p>
      <div class="prod-grid">
      ${products.map((p) => `
        <div class="prod-card">
          ${p.image_url ? `<img class="prod-img" src="${esc(p.image_url)}" alt="">` : ''}
          <div class="prod-head"><strong>${esc(p.name)}</strong> <span class="muted">(${esc(KIND_LABEL[p.kind] || p.kind)})</span> ${p.available === false ? '<span class="low">Indisponível</span>' : ''}</div>
          ${p.description ? `<p class="muted prod-desc">${esc(p.description)}</p>` : ''}
          <div class="prod-prices">
            <div class="prod-price"><span>Troca</span><strong>${fmt(p.price_exchange_cents)}</strong></div>
            <div class="prod-price"><span>Completo</span><strong>${fmt(p.price_full_cents)}</strong></div>
          </div>
          <p class="muted prod-stock">Cheios: <strong>${Number(p.stock_full || 0)}</strong> · Vazios: <strong>${Number(p.stock_empty || 0)}</strong> ${Number(p.stock_full || 0) <= Number(p.min_stock || 0) && Number(p.min_stock || 0) > 0 ? '<span class="low">— estoque baixo!</span>' : ''}</p>
          <div class="prod-actions">
            <button class="btn ${p.available === false ? 'green' : 'ghost'} small" data-toggle-product="${p.id}">${p.available === false ? 'Ativar' : 'Desativar'}</button>
            <button class="btn ghost small" data-edit-product="${p.id}">Editar</button>
            <button class="btn danger small" data-del-product="${p.id}">Excluir</button>
          </div>
        </div>`).join('') || '<p class="muted">Nenhum produto cadastrado.</p>'}
      </div>
    </div>`;
  $('#btn-new-product').addEventListener('click', () => openProductForm(null, () => renderOwnerProducts(body, biz)));
  body.addEventListener('click', async (e) => {
    const tg = e.target.closest('[data-toggle-product]');
    if (tg) {
      const prod = products.find((p) => p.id === tg.dataset.toggleProduct);
      if (!prod) return;
      try {
        await apiAuth(`/api/owner/products/${prod.id}`, { method: 'PUT', body: JSON.stringify({ available: prod.available === false }) });
        toast(prod.available === false ? 'Produto ativado — já aparece na loja!' : 'Produto desativado.');
        renderOwnerProducts(body, biz);
      } catch (err) { toast(err.message); }
      return;
    }
    const ed = e.target.closest('[data-edit-product]');
    if (ed) { openProductForm(products.find((p) => p.id === ed.dataset.editProduct), () => renderOwnerProducts(body, biz)); return; }
    const del = e.target.closest('[data-del-product]');
    if (del) {
      if (!confirm('Excluir este produto?')) return;
      try { await apiAuth(`/api/owner/products/${del.dataset.delProduct}`, { method: 'DELETE' }); renderOwnerProducts(body, biz); }
      catch (err) { toast(err.message); }
    }
  });
}
function openProductForm(p, onDone) {
  openModal(`
    <h3>${p ? 'Editar produto' : 'Novo produto'}</h3>
    <form id="product-form">
      <label>Nome</label>
      <input name="name" required maxlength="80" value="${esc(p?.name || '')}" placeholder="Ex.: Botijão P13">
      <label>Tipo</label>
      <select name="kind">
        ${['p13', 'p45', 'agua', 'outro'].map((k) => `<option value="${k}" ${p?.kind === k ? 'selected' : ''}>${esc(KIND_LABEL[k])}</option>`).join('')}
      </select>
      <label>Descrição</label>
      <input name="description" maxlength="200" value="${esc(p?.description || '')}">
      <div class="row">
        <div><label>Preço da troca (R$)</label><input name="priceExchange" type="number" step="0.01" min="0" required value="${p ? (Number(p.price_exchange_cents) / 100).toFixed(2) : ''}"></div>
        <div><label>Preço completo (R$)</label><input name="priceFull" type="number" step="0.01" min="0" required value="${p ? (Number(p.price_full_cents) / 100).toFixed(2) : ''}"></div>
      </div>
      <label><input type="checkbox" name="available" ${p?.available === false ? '' : 'checked'} style="width:auto"> Disponível para venda</label>
      <div id="product-msg"></div>
      <button class="btn block" type="submit" style="margin-top:12px">${p ? 'Salvar' : 'Criar produto'}</button>
    </form>
    ${p ? `<div style="margin-top:12px"><label>Foto do produto</label>
      <div class="row">
        <label class="btn ghost" style="text-align:center">📷 Galeria<input type="file" id="prod-photo" accept="image/png,image/jpeg,image/webp" style="display:none"></label>
        <label class="btn ghost" style="text-align:center">📸 Câmera<input type="file" id="prod-camera" accept="image/png,image/jpeg,image/webp" capture="environment" style="display:none"></label>
      </div>
      <div id="prod-photo-msg"></div>
      ${p.image_url ? `<p><img src="${esc(p.image_url)}" style="width:120px;border-radius:10px"><br><button class="btn danger small" id="prod-photo-del">Remover foto</button></p>` : ''}</div>` : ''}`);
  $('#product-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const msg = $('#product-msg');
    msg.innerHTML = '';
    const body = {
      name: fd.get('name'), kind: fd.get('kind'), description: fd.get('description'),
      priceExchangeCents: Math.round(parseFloat(fd.get('priceExchange') || '0') * 100),
      priceFullCents: Math.round(parseFloat(fd.get('priceFull') || '0') * 100),
      available: fd.get('available') === 'on',
    };
    try {
      if (p) await apiAuth(`/api/owner/products/${p.id}`, { method: 'PUT', body: JSON.stringify(body) });
      else await apiAuth('/api/owner/products', { method: 'POST', body: JSON.stringify(body) });
      closeModal(); onDone();
    } catch (err) { msg.innerHTML = `<div class="alert err">${esc(err.message)}</div>`; }
  });
  if (p) {
    const pick = async (file) => {
      const msg = $('#prod-photo-msg');
      try {
        await uploadAuth(`/api/owner/products/${p.id}/image`, file, 'image');
        closeModal(); onDone();
      } catch (err) { msg.innerHTML = `<div class="alert err">${esc(err.message)}</div>`; }
    };
    $('#prod-photo').addEventListener('change', (e) => { if (e.target.files[0]) pick(e.target.files[0]); });
    $('#prod-camera').addEventListener('change', (e) => { if (e.target.files[0]) pick(e.target.files[0]); });
    const delBtn = $('#prod-photo-del');
    if (delBtn) delBtn.addEventListener('click', async () => {
      try { await apiAuth(`/api/owner/products/${p.id}/image`, { method: 'DELETE' }); closeModal(); onDone(); }
      catch (err) { toast(err.message); }
    });
  }
}

// ---------- Estoque (dono) ----------
async function renderOwnerStock(body, biz) {
  const data = await apiAuth('/api/owner/products');
  const products = data.products || [];
  body.innerHTML = `
    <div class="card">
      <h3>📦 Estoque de botijões</h3>
      <p class="muted">Cheios = botijões prontos para vender. Vazios = vasilhames vazios que voltaram dos clientes. Na entrega, o cheio sai e o vazio volta sozinho (só na troca).</p>
      <div class="kbd-row">
        <button class="btn ghost" id="btn-stock-template">⬇️ Baixar modelo (.xlsx)</button>
        <label class="btn" style="text-align:center">📥 Importar planilha<input type="file" id="stock-import-file" accept=".xlsx,.xls,.csv" style="display:none"></label>
      </div>
      <p class="muted"><small>A planilha precisa ter as colunas Produto, Cheios e Vazios (opcional: Estoque mínimo). Só atualiza produtos que já existem — nada é apagado nem criado. Você confere a prévia antes de aplicar.</small></p>
      <div id="stock-import-box"></div>
      <div class="table-wrap"><table>
        <thead><tr><th>Produto</th><th>Cheios</th><th>Vazios</th><th>Mínimo</th><th></th></tr></thead>
        <tbody>
          ${products.map((p) => `<tr>
            <td><strong>${esc(p.name)}</strong>${Number(p.stock_full || 0) <= Number(p.min_stock || 0) && Number(p.min_stock || 0) > 0 ? ' <span class="low">baixo!</span>' : ''}</td>
            <td>${Number(p.stock_full || 0)}</td>
            <td>${Number(p.stock_empty || 0)}</td>
            <td>${Number(p.min_stock || 0)}</td>
            <td><button class="btn ghost small" data-count-stock="${p.id}">Contagem</button></td>
          </tr>`).join('')}
        </tbody>
      </table></div>
    </div>`;
  $('#btn-stock-template').addEventListener('click', async () => {
    try {
      const res = await fetch('/api/owner/stock/template', { headers: { Authorization: `Bearer ${getToken()}` } });
      if (!res.ok) throw new Error('Não consegui baixar o modelo.');
      const blob = await res.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'modelo-estoque.xlsx';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    } catch (err) { toast(err.message); }
  });
  $('#stock-import-file').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const box = $('#stock-import-box');
    box.innerHTML = '<p class="muted">Lendo planilha…</p>';
    try {
      const preview = await uploadAuth('/api/owner/stock/import/preview', file, 'file');
      box.innerHTML = `
        <div class="card" style="margin-top:12px">
          <h3>Prévia da importação</h3>
          <p class="muted">${preview.summary.ok} para aplicar · ${preview.summary.notFound} não encontrados · ${preview.summary.invalid} inválidos. Nada foi gravado ainda.</p>
          <div class="table-wrap"><table>
            <thead><tr><th>Produto</th><th>Cheios</th><th>Vazios</th><th>Mínimo</th><th>Status</th></tr></thead>
            <tbody>
              ${preview.rows.map((r) => `<tr>
                <td><strong>${esc(r.name)}</strong>${r.message ? `<br><small class="muted">${esc(r.message)}</small>` : ''}</td>
                <td>${r.stockFull === null || r.stockFull === undefined ? '—' : `${r.currentFull ?? ''} → <strong>${r.stockFull}</strong>`}</td>
                <td>${r.stockEmpty === null || r.stockEmpty === undefined ? '—' : `${r.currentEmpty ?? ''} → <strong>${r.stockEmpty}</strong>`}</td>
                <td>${r.minStock === null || r.minStock === undefined ? '—' : `${r.currentMin ?? ''} → <strong>${r.minStock}</strong>`}</td>
                <td>${r.status === 'ok' ? '✅ Aplicar' : r.status === 'not_found' ? '⚠️ Não encontrado' : '❌ Inválido'}</td>
              </tr>`).join('')}
            </tbody>
          </table></div>
          <div class="kbd-row">
            <button class="btn" id="btn-apply-import" ${preview.summary.ok ? '' : 'disabled'}>Aplicar ${preview.summary.ok} ${preview.summary.ok === 1 ? 'produto' : 'produtos'}</button>
            <button class="btn ghost" id="btn-cancel-import">Cancelar</button>
          </div>
        </div>`;
      $('#btn-cancel-import').addEventListener('click', () => { box.innerHTML = ''; });
      $('#btn-apply-import').addEventListener('click', async () => {
        const rows = preview.rows.filter((r) => r.status === 'ok').map((r) => ({ itemId: r.itemId, stockFull: r.stockFull, stockEmpty: r.stockEmpty, minStock: r.minStock }));
        try {
          const data = await apiAuth('/api/owner/stock/import/apply', { method: 'POST', body: JSON.stringify({ rows }) });
          toast(`Estoque atualizado: ${data.applied} ${data.applied === 1 ? 'produto' : 'produtos'}.`);
          renderOwnerStock(body, biz);
        } catch (err) { toast(err.message); }
      });
    } catch (err) { box.innerHTML = `<div class="alert err">${esc(err.message)}</div>`; }
    e.target.value = '';
  });
  body.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-count-stock]');
    if (!btn) return;
    const p = products.find((x) => x.id === btn.dataset.countStock);
    if (!p) return;
    openModal(`
      <h3>Contagem — ${esc(p.name)}</h3>
      <form id="stock-form">
        <div class="row">
          <div><label>Botijões cheios</label><input name="stockFull" type="number" min="0" value="${Number(p.stock_full || 0)}"></div>
          <div><label>Vasilhames vazios</label><input name="stockEmpty" type="number" min="0" value="${Number(p.stock_empty || 0)}"></div>
        </div>
        <label>Estoque mínimo (alerta de baixo)</label>
        <input name="minStock" type="number" min="0" value="${Number(p.min_stock || 0)}">
        <div id="stock-msg"></div>
        <button class="btn block" type="submit" style="margin-top:12px">Salvar contagem</button>
      </form>`);
    $('#stock-form').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const fd = new FormData(ev.target);
      try {
        await apiAuth(`/api/owner/products/${p.id}/stock`, {
          method: 'POST',
          body: JSON.stringify({ stockFull: fd.get('stockFull'), stockEmpty: fd.get('stockEmpty'), minStock: fd.get('minStock') }),
        });
        closeModal(); renderOwnerStock(body, biz);
      } catch (err) { $('#stock-msg').innerHTML = `<div class="alert err">${esc(err.message)}</div>`; }
    });
  });
}

// ---------- Entregadores (dono) ----------
async function renderOwnerDrivers(body, biz) {
  const data = await apiAuth('/api/owner/drivers');
  const drivers = data.drivers || [];
  body.innerHTML = `
    <div class="card">
      <div class="row" style="justify-content:space-between"><h3>Entregadores</h3><button class="btn" id="btn-new-driver">＋ Novo entregador</button></div>
      ${drivers.map((d) => `
        <div class="owner-card">
          <div>
            <strong>${esc(d.name)}</strong> ${d.active === false ? '<span class="low">(inativo)</span>' : ''}
            <p class="muted">${esc(d.phone || '')} ${d.vehicle ? `· ${esc(d.vehicle)}` : ''}</p>
            <p class="muted">Entregas concluídas: <strong>${d.deliveries_done || 0}</strong></p>
          </div>
          <div class="owner-card-actions">
            <button class="btn ghost small" data-edit-driver="${d.id}">Editar</button>
            <button class="btn danger small" data-del-driver="${d.id}">Excluir</button>
          </div>
        </div>`).join('') || '<p class="muted">Nenhum entregador cadastrado.</p>'}
    </div>`;
  $('#btn-new-driver').addEventListener('click', () => openDriverForm(null, () => renderOwnerDrivers(body, biz)));
  body.addEventListener('click', async (e) => {
    const ed = e.target.closest('[data-edit-driver]');
    if (ed) { openDriverForm(drivers.find((d) => d.id === ed.dataset.editDriver), () => renderOwnerDrivers(body, biz)); return; }
    const del = e.target.closest('[data-del-driver]');
    if (del) {
      if (!confirm('Excluir este entregador?')) return;
      try { await apiAuth(`/api/owner/drivers/${del.dataset.delDriver}`, { method: 'DELETE' }); renderOwnerDrivers(body, biz); }
      catch (err) { toast(err.message); }
    }
  });
}
function openDriverForm(d, onDone) {
  openModal(`
    <h3>${d ? 'Editar entregador' : 'Novo entregador'}</h3>
    <form id="driver-form">
      <label>Nome</label>
      <input name="name" required maxlength="80" value="${esc(d?.name || '')}">
      <label>WhatsApp</label>
      <input name="phone" maxlength="20" value="${esc(d?.phone || '')}" placeholder="(22) 99999-9999">
      <label>Veículo</label>
      <input name="vehicle" maxlength="60" value="${esc(d?.vehicle || '')}" placeholder="Ex.: Moto Honda CG 160">
      ${d ? `<label><input type="checkbox" name="active" ${d.active === false ? '' : 'checked'} style="width:auto"> Ativo</label>` : ''}
      <div id="driver-msg"></div>
      <button class="btn block" type="submit" style="margin-top:12px">${d ? 'Salvar' : 'Cadastrar entregador'}</button>
    </form>`);
  $('#driver-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const body = { name: fd.get('name'), phone: fd.get('phone'), vehicle: fd.get('vehicle') };
    if (d) body.active = fd.get('active') === 'on';
    try {
      if (d) await apiAuth(`/api/owner/drivers/${d.id}`, { method: 'PUT', body: JSON.stringify(body) });
      else await apiAuth('/api/owner/drivers', { method: 'POST', body: JSON.stringify(body) });
      closeModal(); onDone();
    } catch (err) { $('#driver-msg').innerHTML = `<div class="alert err">${esc(err.message)}</div>`; }
  });
}

// ---------- Clientes (dono) ----------
async function renderOwnerCustomers(body, biz) {
  const data = await apiAuth('/api/owner/customers');
  const customers = data.customers || [];
  const loyalty = data.loyalty || {};
  const needing = customers.filter((c) => c.needs_return);
  body.innerHTML = `
    ${needing.length ? `<div class="alert warn">📣 ${needing.length} ${needing.length === 1 ? 'cliente precisa' : 'clientes precisam'} voltar (20+ dias sem pedir). Chame no WhatsApp!</div>` : ''}
    <div class="card">
      <h3>Clientes (${customers.length})</h3>
      ${customers.map((c) => `
        <div class="owner-card">
          <div>
            <strong>${esc(c.name)}</strong> ${c.needs_return ? '<span class="low">· Precisando voltar</span>' : ''}
            <p class="muted">${esc(c.phone)} · ${c.orders} ${c.orders === 1 ? 'pedido' : 'pedidos'} · último há ${c.days_since_last_order === null ? '—' : `${c.days_since_last_order} dias`} · total pago ${fmt(c.total_cents)}</p>
            ${loyalty.active ? `<p class="muted">Selos: ${c.stamps} de ${loyalty.goal} ${c.rewards_earned ? `· prêmios ganhos: ${c.rewards_earned}` : ''}</p>` : ''}
          </div>
          <div class="owner-card-actions">
            ${c.needs_return ? `<button class="btn small" data-return-reminder="${esc(c.phone)}" data-return-name="${esc(c.name)}">📣 Lembrar cliente</button>` : ''}
            <a class="btn ghost small" href="${waLink(c.phone, `Olá ${c.name}! Aqui é da ${biz.name} — faz tempo que você não pede gás. Precisando de um botijão?`)}" target="_blank" rel="noopener">💬 WhatsApp</a>
          </div>
        </div>`).join('') || '<p class="muted">Nenhum cliente ainda.</p>'}
    </div>`;
  body.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-return-reminder]');
    if (!btn) return;
    try {
      await apiAuth('/api/owner/customers/return-reminder', { method: 'POST', body: JSON.stringify({ phone: btn.dataset.returnReminder, name: btn.dataset.returnName }) });
      toast('Lembrete enviado no WhatsApp!');
    } catch (err) { toast(err.message); }
  });
}

// ---------- Financeiro (dono) ----------
async function renderOwnerFinance(body, biz) {
  const data = await apiAuth('/api/owner/finance');
  const entries = data.entries || [];
  const income = entries.filter((e) => e.kind === 'income' && e.paid).reduce((s, e) => s + Number(e.amount_cents || 0), 0);
  const incomePovo = entries.filter((e) => e.kind === 'income' && e.paid && e.category === 'Vendas — Gás do Povo').reduce((s, e) => s + Number(e.amount_cents || 0), 0);
  const incomeComum = entries.filter((e) => e.kind === 'income' && e.paid && e.category === 'Vendas').reduce((s, e) => s + Number(e.amount_cents || 0), 0);
  const expense = entries.filter((e) => e.kind === 'expense' && e.paid).reduce((s, e) => s + Number(e.amount_cents || 0), 0);
  body.innerHTML = `
    <div class="card">
      <h3>Financeiro</h3>
      <p>Receitas pagas: <strong style="color:var(--green)">${fmt(income)}</strong> · Despesas pagas: <strong style="color:#b00020">${fmt(expense)}</strong> · Saldo: <strong>${fmt(income - expense)}</strong></p>
      <p class="muted">Vendas de gás comum: <strong>${fmt(incomeComum)}</strong> · 🏛️ Vendas Gás do Povo: <strong>${fmt(incomePovo)}</strong></p>
      <button class="btn" id="btn-new-entry">＋ Lançamento manual</button>
      <div class="table-wrap"><table style="margin-top:12px">
        <thead><tr><th>Descrição</th><th>Valor</th><th>Vencimento</th><th>Pago</th><th></th></tr></thead>
        <tbody>
          ${entries.map((e) => `<tr>
            <td>${esc(e.description)} <small class="muted">(${esc(e.category || '')})</small></td>
            <td style="color:${e.kind === 'income' ? 'var(--green)' : '#b00020'}">${e.kind === 'income' ? '+' : '−'} ${fmt(e.amount_cents)}</td>
            <td>${esc(String(e.due_date || '').split('-').reverse().join('/'))}</td>
            <td>${e.paid ? 'Sim' : 'Não'}</td>
            <td>
              <button class="btn ghost small" data-toggle-paid="${e.id}">${e.paid ? 'Desmarcar' : 'Marcar pago'}</button>
              ${e.order_id ? '' : `<button class="btn danger small" data-del-entry="${e.id}">Excluir</button>`}
            </td>
          </tr>`).join('') || '<tr><td colspan="5" class="muted">Nenhum lançamento.</td></tr>'}
        </tbody>
      </table></div>
    </div>`;
  $('#btn-new-entry').addEventListener('click', () => {
    openModal(`
      <h3>Novo lançamento</h3>
      <form id="finance-form">
        <label>Tipo</label>
        <select name="kind"><option value="income">Receita</option><option value="expense">Despesa</option></select>
        <label>Descrição</label>
        <input name="description" required maxlength="120">
        <label>Categoria</label>
        <input name="category" maxlength="60" placeholder="Ex.: Vendas, Combustível">
        <label>Valor (R$)</label>
        <input name="amount" type="number" step="0.01" min="0.01" required>
        <label>Vencimento</label>
        <input name="dueDate" type="date" value="${new Date().toISOString().slice(0, 10)}">
        <label><input type="checkbox" name="paid" checked style="width:auto"> Pago</label>
        <div id="finance-msg"></div>
        <button class="btn block" type="submit" style="margin-top:12px">Salvar lançamento</button>
      </form>`);
    $('#finance-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        await apiAuth('/api/owner/finance', {
          method: 'POST',
          body: JSON.stringify({
            kind: fd.get('kind'), description: fd.get('description'), category: fd.get('category'),
            amountCents: Math.round(parseFloat(fd.get('amount') || '0') * 100),
            dueDate: fd.get('dueDate'), paid: fd.get('paid') === 'on',
          }),
        });
        closeModal(); renderOwnerFinance(body, biz);
      } catch (err) { $('#finance-msg').innerHTML = `<div class="alert err">${esc(err.message)}</div>`; }
    });
  });
  body.addEventListener('click', async (e) => {
    const tg = e.target.closest('[data-toggle-paid]');
    if (tg) {
      const entry = entries.find((x) => x.id === tg.dataset.togglePaid);
      try { await apiAuth(`/api/owner/finance/${tg.dataset.togglePaid}/paid`, { method: 'POST', body: JSON.stringify({ paid: !entry.paid }) }); renderOwnerFinance(body, biz); }
      catch (err) { toast(err.message); }
      return;
    }
    const del = e.target.closest('[data-del-entry]');
    if (del) {
      if (!confirm('Excluir este lançamento?')) return;
      try { await apiAuth(`/api/owner/finance/${del.dataset.delEntry}`, { method: 'DELETE' }); renderOwnerFinance(body, biz); }
      catch (err) { toast(err.message); }
    }
  });
}

// ---------- Entregas programadas (dono) ----------
async function renderOwnerPlans(body, biz) {
  const data = await apiAuth('/api/owner/recurring-plans');
  const plans = data.plans || [];
  body.innerHTML = `
    <div class="card">
      <h3>📅 Entregas programadas</h3>
      <p class="muted">Clientes que recebem gás automaticamente de tempos em tempos. "Gerar pedido agora" cria o pedido e avança a próxima data pelo intervalo.</p>
      ${plans.map((p) => `
        <div class="owner-card">
          <div>
            <strong>${esc(p.customer_name)}</strong> · ${esc(p.customer_phone)}
            <p class="muted">${p.quantity}× ${esc(p.product_name || '')} (${p.mode === 'completo' ? 'completo' : 'troca'}) · a cada ${p.interval_days} dias · próxima: <strong>${esc(String(p.next_date || '').split('-').reverse().join('/'))}</strong> · ${p.active ? 'Ativa' : 'Pausada'}</p>
          </div>
          <div class="owner-card-actions">
            <button class="btn small" data-generate-plan="${p.id}">Gerar pedido agora</button>
            <button class="btn ghost small" data-toggle-plan="${p.id}">${p.active ? 'Pausar' : 'Ativar'}</button>
            <button class="btn danger small" data-del-plan="${p.id}">Excluir</button>
          </div>
        </div>`).join('') || '<p class="muted">Nenhuma entrega programada.</p>'}
    </div>`;
  body.addEventListener('click', async (e) => {
    const gen = e.target.closest('[data-generate-plan]');
    if (gen) {
      try { const r = await apiAuth(`/api/owner/recurring-plans/${gen.dataset.generatePlan}/generate`, { method: 'POST', body: JSON.stringify({}) }); toast(`Pedido #${r.order.number} gerado!`); renderOwnerPlans(body, biz); }
      catch (err) { toast(err.message); }
      return;
    }
    const tg = e.target.closest('[data-toggle-plan]');
    if (tg) {
      const plan = plans.find((x) => x.id === tg.dataset.togglePlan);
      try { await apiAuth(`/api/owner/recurring-plans/${tg.dataset.togglePlan}/active`, { method: 'POST', body: JSON.stringify({ active: !plan.active }) }); renderOwnerPlans(body, biz); }
      catch (err) { toast(err.message); }
      return;
    }
    const del = e.target.closest('[data-del-plan]');
    if (del) {
      if (!confirm('Excluir esta entrega programada?')) return;
      try { await apiAuth(`/api/owner/recurring-plans/${del.dataset.delPlan}`, { method: 'DELETE' }); renderOwnerPlans(body, biz); }
      catch (err) { toast(err.message); }
    }
  });
}

// ---------- Relatórios (dono) ----------
function reportDefaultRange() {
  const to = new Date().toISOString().slice(0, 10);
  const from = new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10);
  return { from, to };
}
async function renderOwnerReports(body, biz) {
  const def = reportDefaultRange();
  body.innerHTML = `
    <div class="card">
      <h3>📊 Relatórios</h3>
      <p class="muted">Pedidos cancelados <strong>não entram</strong> nas vendas nem no ticket médio. Os valores são líquidos (já com o desconto do cupom — o mesmo valor que entra no Financeiro).</p>
      <div class="row">
        <div><label>De</label><input type="date" id="rep-from" value="${def.from}"></div>
        <div><label>Até</label><input type="date" id="rep-to" value="${def.to}"></div>
        <div><label>Cliente inativo há (dias)</label><input type="number" id="rep-inactive" min="1" max="365" value="30"></div>
        <div style="flex:0 0 auto;align-self:flex-end"><button class="btn" id="rep-run">Gerar relatório</button></div>
      </div>
      <div class="kbd-row">
        <button class="btn ghost" id="rep-csv-orders">⬇️ Pedidos (CSV)</button>
        <button class="btn ghost" id="rep-csv-top">⬇️ Mais vendidos (CSV)</button>
        <button class="btn ghost" id="rep-csv-drivers">⬇️ Entregadores (CSV)</button>
        <button class="btn ghost" id="rep-csv-inactive">⬇️ Clientes inativos (CSV)</button>
      </div>
    </div>
    <div id="report-results"><p class="muted">Carregando…</p></div>`;
  const query = () => {
    const from = $('#rep-from').value, to = $('#rep-to').value, inactiveDays = $('#rep-inactive').value;
    return { qs: `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&inactiveDays=${encodeURIComponent(inactiveDays)}` };
  };
  const load = async () => {
    const box = $('#report-results');
    try {
      const r = await apiAuth(`/api/owner/reports?${query().qs}`);
      const s = r.summary;
      box.innerHTML = `
        <div class="grid two">
          <div class="card"><h3>Resumo do período</h3>
            <p>Pedidos: <strong>${s.orders_count}</strong> · Cancelados: <strong>${s.cancelled_count}</strong></p>
            <p>Vendas: <strong>${fmt(s.total_cents)}</strong> · Já pago: <strong>${fmt(s.paid_cents)}</strong></p>
            <p>Ticket médio: <strong>${fmt(s.avg_ticket_cents)}</strong></p>
            <p>Descontos (cupons/fidelidade): <strong>${fmt(s.discount_cents)}</strong> · Taxas de entrega: <strong>${fmt(s.delivery_fee_cents)}</strong></p>
            <p>🔥 Gás comum e demais: <strong>${fmt(s.gas_comum_cents || 0)}</strong> · 🏛️ Gás do Povo: <strong>${fmt(s.gas_povo_cents || 0)}</strong></p>
            <p>Entrega: <strong>${s.by_type.delivery || 0}</strong> · Retirada: <strong>${s.by_type.pickup || 0}</strong></p>
          </div>
          <div class="card"><h3>Mais vendidos</h3>
            ${r.top_items.slice(0, 8).map((t) => `<div class="cart-line"><span>${esc(t.name)}</span><span>${t.quantity}× · ${fmt(t.total_cents)}</span></div>`).join('') || '<p class="muted">Sem vendas no período.</p>'}
          </div>
          <div class="card"><h3>Por entregador</h3>
            ${r.by_driver.map((d) => `<div class="cart-line"><span>${esc(d.name)}</span><span>${d.orders} pedidos · ${d.done} concluídos · ${fmt(d.total_cents)}</span></div>`).join('') || '<p class="muted">Nenhum pedido com entregador no período.</p>'}
          </div>
          <div class="card"><h3>Clientes inativos (${r.inactive_customers.length})</h3>
            ${r.inactive_customers.slice(0, 10).map((c) => `<div class="cart-line"><span>${esc(c.name)} · ${esc(c.phone)}</span><span>${c.days_since_last_order} dias sem pedir</span></div>`).join('') || '<p class="muted">Nenhum cliente inativo.</p>'}
          </div>
        </div>
        <div class="card"><h3>Pedidos do período (${r.orders.length})</h3>
          <div class="table-wrap"><table><thead><tr><th>#</th><th>Data</th><th>Cliente</th><th>Tipo</th><th>Status</th><th>Total</th></tr></thead>
          <tbody>${r.orders.map((o) => `<tr><td>#${o.number}</td><td>${esc(o.date_br)} ${esc(o.time)}</td><td>${esc(o.customer_name)}</td><td>${o.type === 'delivery' ? 'Entrega' : 'Retirada'}</td><td>${esc(STATUS_LABEL[o.status] || o.status)}</td><td>${fmt(o.total_cents)}</td></tr>`).join('') || '<tr><td colspan="6" class="muted">Sem pedidos no período.</td></tr>'}</tbody></table></div>
        </div>`;
    } catch (e) { box.innerHTML = `<div class="alert err">${esc(e.message)}</div>`; }
  };
  const downloadCsv = async (type, filename) => {
    try {
      const res = await fetch(`/api/owner/reports/export.csv?${query().qs}&type=${type}`, { headers: { Authorization: `Bearer ${getToken()}` } });
      if (!res.ok) throw new Error('Não consegui exportar.');
      const blob = await res.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = filename;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    } catch (e) { toast(e.message); }
  };
  $('#rep-run').addEventListener('click', load);
  $('#rep-csv-orders').addEventListener('click', () => downloadCsv('orders', 'relatorio-pedidos.csv'));
  $('#rep-csv-top').addEventListener('click', () => downloadCsv('top_items', 'relatorio-mais-vendidos.csv'));
  $('#rep-csv-drivers').addEventListener('click', () => downloadCsv('drivers', 'relatorio-entregadores.csv'));
  $('#rep-csv-inactive').addEventListener('click', () => downloadCsv('inactive', 'relatorio-clientes-inativos.csv'));
  await load();
}

// ---------- Cupons (dono) ----------
async function renderOwnerCoupons(body, biz) {
  const data = await apiAuth('/api/owner/coupons');
  const coupons = data.coupons || [];
  body.innerHTML = `
    <div class="card">
      <h3>🎟️ Cupons de desconto</h3>
      <p class="muted">O cliente digita o código no checkout. O desconto vale sobre os produtos, nunca sobre a taxa de entrega.</p>
      <form id="coupon-form">
        <div class="row">
          <div><label>Código</label><input name="code" required maxlength="30" placeholder="Ex.: BEMVINDO10" style="text-transform:uppercase"></div>
          <div><label>Tipo</label><select name="discountType"><option value="percent">Percentual (%)</option><option value="fixed">Valor fixo (R$)</option></select></div>
        </div>
        <div class="row">
          <div><label>Percentual (1–100)</label><input name="percent" type="number" min="1" max="100" value="10"></div>
          <div><label>Valor fixo (R$)</label><input name="valueReais" type="number" step="0.01" min="0" value=""></div>
        </div>
        <div class="row">
          <div><label>Pedido mínimo (R$)</label><input name="minOrderReais" type="number" step="0.01" min="0" value="0"></div>
          <div><label>Validade</label><input name="validUntil" type="date"></div>
          <div><label>Usos por cliente (0 = ilimitado)</label><input name="maxUsesPerCustomer" type="number" min="0" value="0"></div>
        </div>
        <div id="coupon-msg"></div>
        <button class="btn" type="submit" style="margin-top:12px">Criar cupom</button>
      </form>
    </div>
    <div class="card">
      <h3>Cupons (${coupons.length})</h3>
      <div class="table-wrap"><table><thead><tr><th>Código</th><th>Desconto</th><th>Mínimo</th><th>Validade</th><th>Usos/cliente</th><th></th></tr></thead>
      <tbody>
        ${coupons.map((c) => `<tr>
          <td><strong>${esc(c.code)}</strong> ${c.active ? '' : '<span class="low">(desativado)</span>'}</td>
          <td>${c.discount_type === 'percent' ? `${c.percent}%` : fmt(c.value_cents)}</td>
          <td>${c.min_order_cents ? fmt(c.min_order_cents) : '—'}</td>
          <td>${c.valid_until ? esc(String(c.valid_until).split('-').reverse().join('/')) : '—'}</td>
          <td>${c.max_uses_per_customer || '∞'}</td>
          <td>
            <button class="btn ghost small" data-cpn-toggle="${c.id}" data-active="${c.active ? '1' : '0'}">${c.active ? 'Desativar' : 'Ativar'}</button>
            <button class="btn ghost small" data-cpn-edit="${c.id}">Editar</button>
            <button class="btn danger small" data-cpn-del="${c.id}">Excluir</button>
          </td>
        </tr>`).join('') || '<tr><td colspan="6" class="muted">Nenhum cupom criado ainda.</td></tr>'}
      </tbody></table></div>
    </div>`;
  $('#coupon-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      await apiAuth('/api/owner/coupons', { method: 'POST', body: JSON.stringify({
        code: fd.get('code'), discountType: fd.get('discountType'),
        percent: fd.get('percent'), valueCents: Math.round(parseFloat(fd.get('valueReais') || '0') * 100),
        minOrderCents: Math.round(parseFloat(fd.get('minOrderReais') || '0') * 100),
        validUntil: fd.get('validUntil'), maxUsesPerCustomer: fd.get('maxUsesPerCustomer'),
      }) });
      toast('Cupom criado!');
      renderOwnerCoupons(body, biz);
    } catch (err) { $('#coupon-msg').innerHTML = `<div class="alert err">${esc(err.message)}</div>`; }
  });
  body.addEventListener('click', async (e) => {
    const tg = e.target.closest('[data-cpn-toggle]');
    if (tg) {
      try { await apiAuth(`/api/owner/coupons/${tg.dataset.cpnToggle}`, { method: 'PUT', body: JSON.stringify({ active: tg.dataset.active !== '1' }) }); renderOwnerCoupons(body, biz); }
      catch (err) { toast(err.message); }
      return;
    }
    const del = e.target.closest('[data-cpn-del]');
    if (del) {
      if (!confirm('Excluir este cupom? Pedidos já feitos com ele não mudam.')) return;
      try { await apiAuth(`/api/owner/coupons/${del.dataset.cpnDel}`, { method: 'DELETE' }); renderOwnerCoupons(body, biz); }
      catch (err) { toast(err.message); }
      return;
    }
    const ed = e.target.closest('[data-cpn-edit]');
    if (ed) {
      const c = coupons.find((x) => x.id === ed.dataset.cpnEdit);
      if (!c) return;
      openModal(`<h3>Editar cupom ${esc(c.code)}</h3>
        <form id="coupon-edit-form">
          <div class="row">
            <div><label>Tipo</label><select name="discountType">
              <option value="percent" ${c.discount_type === 'percent' ? 'selected' : ''}>Percentual (%)</option>
              <option value="fixed" ${c.discount_type === 'fixed' ? 'selected' : ''}>Valor fixo (R$)</option>
            </select></div>
            <div><label>Percentual</label><input name="percent" type="number" min="1" max="100" value="${c.percent || 10}"></div>
            <div><label>Valor fixo (R$)</label><input name="valueReais" type="number" step="0.01" min="0" value="${(Number(c.value_cents) / 100).toFixed(2)}"></div>
          </div>
          <div class="row">
            <div><label>Pedido mínimo (R$)</label><input name="minOrderReais" type="number" step="0.01" min="0" value="${(Number(c.min_order_cents) / 100).toFixed(2)}"></div>
            <div><label>Validade</label><input name="validUntil" type="date" value="${esc(c.valid_until || '')}"></div>
            <div><label>Usos por cliente</label><input name="maxUsesPerCustomer" type="number" min="0" value="${c.max_uses_per_customer || 0}"></div>
          </div>
          <label><input type="checkbox" name="active" ${c.active ? 'checked' : ''} style="width:auto"> Ativo</label>
          <div id="coupon-edit-msg"></div>
          <button class="btn block" type="submit" style="margin-top:12px">Salvar</button>
        </form>`);
      $('#coupon-edit-form').addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const fd = new FormData(ev.target);
        try {
          await apiAuth(`/api/owner/coupons/${c.id}`, { method: 'PUT', body: JSON.stringify({
            code: c.code, discountType: fd.get('discountType'),
            percent: fd.get('percent'), valueCents: Math.round(parseFloat(fd.get('valueReais') || '0') * 100),
            minOrderCents: Math.round(parseFloat(fd.get('minOrderReais') || '0') * 100),
            validUntil: fd.get('validUntil'), maxUsesPerCustomer: fd.get('maxUsesPerCustomer'),
            active: fd.get('active') === 'on',
          }) });
          closeModal(); renderOwnerCoupons(body, biz);
        } catch (err) { $('#coupon-edit-msg').innerHTML = `<div class="alert err">${esc(err.message)}</div>`; }
      });
    }
  });
}

// ---------- Integrações (dono) ----------
async function renderOwnerIntegrations(body, biz) {
  const { integrations: it } = await apiAuth('/api/owner/integrations');
  const waToggle = (key, label) => `<label><input type="checkbox" name="${key}" ${it[key] !== false ? 'checked' : ''} style="width:auto"> ${label}</label>`;
  body.innerHTML = `
    <div class="panels-grid">
      <div class="card">
        <h3>WhatsApp automático</h3>
        <p class="muted">Sem provedor configurado, nada é enviado automaticamente — os botões manuais de WhatsApp continuam funcionando. Com provedor, cada aviso sai uma única vez por pedido.</p>
        <form id="wa-form">
          <label>Provedor</label>
          <select name="provider">
            <option value="none" ${it.wa_provider === 'none' || !it.wa_provider ? 'selected' : ''}>Nenhum</option>
            <option value="evolution" ${it.wa_provider === 'evolution' ? 'selected' : ''}>Evolution API</option>
            <option value="zapi" ${it.wa_provider === 'zapi' ? 'selected' : ''}>Z-API</option>
            <option value="meta" ${it.wa_provider === 'meta' ? 'selected' : ''}>Meta Cloud API</option>
          </select>
          <label>URL base (Evolution)</label><input name="wa_base_url" value="${esc(it.wa_base_url || '')}" placeholder="https://sua-evolution...">
          <label>Instância (Evolution/Z-API)</label><input name="wa_instance" value="${esc(it.wa_instance || '')}">
          <label>ID do número (Meta Cloud API)</label><input name="wa_phone_id" value="${esc(it.wa_phone_id || '')}">
          <label>Chave/token ${it.wa_secret_masked ? `(salva: ${esc(it.wa_secret_masked)} — em branco mantém)` : ''}</label>
          ${pwField('wa_secret', 'placeholder="API key / token"')}
          <p class="muted">Avisos automáticos:</p>
          ${waToggle('wa_notify_received', 'Confirmação de pedido recebido')}
          ${waToggle('wa_notify_preparing', 'Pedido em preparo')}
          ${waToggle('wa_notify_ready', 'Pedido pronto para retirada')}
          ${waToggle('wa_notify_out', 'Pedido saiu para entrega')}
          ${waToggle('wa_notify_done', 'Pedido concluído')}
          ${waToggle('wa_notify_return', 'Lembrete de retorno (20+ dias sem pedir)')}
          <div id="wa-msg"></div>
          <button class="btn block" type="submit" style="margin-top:12px">Salvar WhatsApp</button>
        </form>
        <div class="row" style="margin-top:10px">
          <input id="wa-test-to" placeholder="Número p/ teste (com DDD)" value="${esc(biz.whatsapp || '')}" style="flex:2">
          <button class="btn ghost" id="btn-wa-test" style="flex:0 0 auto">Enviar teste</button>
        </div>
        <div id="wa-test-msg"></div>
      </div>
      <div class="card">
        <h3>Asaas (Pix e cartão)</h3>
        <p class="muted">Com o Asaas ativo, o cliente paga o Pix pelo QR code do Asaas e o cartão pelo checkout — e o pagamento é confirmado sozinho. O Pix manual continua como opção.</p>
        <form id="asaas-form">
          <label><input type="checkbox" name="asaas_enabled" ${it.asaas_enabled ? 'checked' : ''} style="width:auto"> Asaas ativo</label>
          <label>Ambiente</label>
          <select name="asaas_env">
            <option value="sandbox" ${it.asaas_env !== 'producao' ? 'selected' : ''}>Sandbox (testes)</option>
            <option value="producao" ${it.asaas_env === 'producao' ? 'selected' : ''}>Produção</option>
          </select>
          <label>Chave da API ${it.asaas_api_key_masked ? `(salva: ${esc(it.asaas_api_key_masked)} — em branco mantém)` : ''}</label>
          ${pwField('asaas_api_key', 'placeholder="Cole a chave da API do Asaas"')}
          <div id="asaas-msg"></div>
          <button class="btn block" type="submit" style="margin-top:12px">Salvar Asaas</button>
        </form>
      </div>
      <div class="card">
        <h3>Mercado Pago (Pix e cartão)</h3>
        <p class="muted">Com o Mercado Pago ativo, o cliente paga o Pix pelo QR code e o cartão pelo checkout — e o pagamento é confirmado sozinho.</p>
        <form id="mp-form">
          <label><input type="checkbox" name="mp_enabled" ${it.mp_enabled ? 'checked' : ''} style="width:auto"> Mercado Pago ativo</label>
          <label>Access token ${it.mp_access_token_masked ? `(salvo: ${esc(it.mp_access_token_masked)} — em branco mantém)` : ''}</label>
          ${pwField('mp_access_token', 'placeholder="Cole o access token"')}
          <div id="mp-msg"></div>
          <button class="btn block" type="submit" style="margin-top:12px">Salvar Mercado Pago</button>
        </form>
      </div>
    </div>`;
  const save = async (patch, msgEl) => {
    try {
      const data = await apiAuth('/api/owner/integrations', { method: 'POST', body: JSON.stringify(patch) });
      $(msgEl).innerHTML = '<div class="alert ok">Salvo!</div>';
      return data.integrations;
    } catch (err) { $(msgEl).innerHTML = `<div class="alert err">${esc(err.message)}</div>`; return null; }
  };
  $('#wa-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    await save({
      wa_provider: fd.get('provider'), wa_base_url: fd.get('wa_base_url'),
      wa_instance: fd.get('wa_instance'), wa_phone_id: fd.get('wa_phone_id'),
      wa_secret: fd.get('wa_secret'),
      wa_notify_received: fd.get('wa_notify_received') === 'on',
      wa_notify_preparing: fd.get('wa_notify_preparing') === 'on',
      wa_notify_ready: fd.get('wa_notify_ready') === 'on',
      wa_notify_out: fd.get('wa_notify_out') === 'on',
      wa_notify_done: fd.get('wa_notify_done') === 'on',
      wa_notify_return: fd.get('wa_notify_return') === 'on',
    }, '#wa-msg');
  });
  $('#btn-wa-test').addEventListener('click', async () => {
    const msg = $('#wa-test-msg');
    msg.innerHTML = '<p class="muted">Enviando…</p>';
    try {
      await apiAuth('/api/owner/whatsapp-test', { method: 'POST', body: JSON.stringify({ to: $('#wa-test-to').value }) });
      msg.innerHTML = '<div class="alert ok">Mensagem de teste enviada. Confira no WhatsApp.</div>';
    } catch (err) { msg.innerHTML = `<div class="alert err">${esc(err.message)}</div>`; }
  });
  $('#asaas-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    await save({ asaas_enabled: fd.get('asaas_enabled') === 'on', asaas_env: fd.get('asaas_env'), asaas_api_key: fd.get('asaas_api_key') }, '#asaas-msg');
  });
  $('#mp-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    await save({ mp_enabled: fd.get('mp_enabled') === 'on', mp_access_token: fd.get('mp_access_token') }, '#mp-msg');
  });
}

// ---------- Compartilhar: QR + link (tela inicial e aba Compartilhar) ----------
// O QR é gerado NO NAVEGADOR pela biblioteca embutida (vendor/qrcode),
// sem nenhum serviço externo: o cliente aponta a câmera e cai direto
// na página de pedidos DESTA revenda (o link usa o slug da sessão).
// Quem entra por esse link só vê os produtos desta revenda.
function makeQrDataUrl(link) {
  if (typeof qrcode !== 'function') throw new Error('Biblioteca de QR não carregou.');
  const qr = qrcode(0, 'M');
  qr.addData(link);
  qr.make();
  return qr.createDataURL(8, 4);
}
function qrPrintSheetHtml(biz, link, qrDataUrl) {
  return `<div class="qr-sheet">
      <p style="font-size:48px;margin:0">🔥</p>
      <h1>${esc(biz.name)}</h1>
      <p>Peça seu gás pelo app — aponte a câmera do celular para o QR code:</p>
      <img src="${qrDataUrl}" alt="QR code">
      <p class="qr-url">${esc(link)}</p>
    </div>`;
}
// Seção de compartilhamento da tela inicial do painel (aba Pedidos):
// IDs próprios (home-*) para não duplicar os da aba Compartilhar.
function renderOwnerShareHome(slot, biz) {
  const link = clientLink(biz.slug);
  slot.innerHTML = `
    <div class="card">
      <h3>🔗 Compartilhar sua revenda</h3>
      <p class="muted">Seu link de pedidos — quem entra por ele só vê os seus produtos.</p>
      <div class="linkbox">${esc(link)}</div>
      <div class="kbd-row">
        <button class="btn" id="btn-home-copy-link">Copiar link</button>
        <a class="btn ghost" href="${waShareLink(`Peça seu gás na ${biz.name}! ${link}`)}" target="_blank" rel="noopener">Enviar pelo WhatsApp</a>
      </div>
      <div class="qr-box">
        <div id="home-qr-slot"><p class="muted">Gerando QR…</p></div>
        <div class="kbd-row" style="justify-content:center">
          <button class="btn" id="btn-home-qr-download">⬇️ Baixar QR (PNG)</button>
          <button class="btn ghost" id="btn-home-qr-print">🖨️ Imprimir QR</button>
        </div>
      </div>
    </div>`;
  $('#btn-home-copy-link').addEventListener('click', () => copyText(link, 'Link copiado!'));
  let qrDataUrl = '';
  const qslot = $('#home-qr-slot');
  try {
    qrDataUrl = makeQrDataUrl(link);
    qslot.innerHTML = `<img src="${qrDataUrl}" alt="QR code da ${esc(biz.name)}">`;
  } catch (e) {
    qslot.innerHTML = `<div class="alert err">Não consegui gerar o QR neste navegador: ${esc(e.message)} O link acima continua valendo.</div>`;
  }
  $('#btn-home-qr-download').addEventListener('click', () => {
    if (!qrDataUrl) { toast('QR ainda não foi gerado.'); return; }
    const a = document.createElement('a');
    a.href = qrDataUrl;
    a.download = `qr-${biz.slug}.gif`;
    document.body.appendChild(a); a.click(); a.remove();
  });
  $('#btn-home-qr-print').addEventListener('click', () => {
    if (!qrDataUrl) { toast('QR ainda não foi gerado.'); return; }
    $('#print-area').innerHTML = qrPrintSheetHtml(biz, link, qrDataUrl);
    window.print();
  });
}

// ---------- Compartilhar (dono): link do cliente + QR code ----------
function renderOwnerShare(body, biz) {
  const link = clientLink(biz.slug);
  body.innerHTML = `
    <div class="card">
      <h3>🔗 Compartilhar sua revenda</h3>
      <p class="muted">Este é o link da sua página de pedidos. Quem abre vê só os seus produtos e o pedido.</p>
      <div class="linkbox">${esc(link)}</div>
      <div class="kbd-row">
        <button class="btn" id="btn-copy-link">Copiar link</button>
        <a class="btn ghost" id="btn-share-wa" href="${waShareLink(`Peça seu gás na ${biz.name}! ${link}`)}" target="_blank" rel="noopener">Enviar pelo WhatsApp</a>
      </div>
    </div>
    <div class="card qr-box">
      <h3>📷 QR code da sua revenda</h3>
      <p class="muted">Imprima e cole no balcão: o cliente aponta a câmera e cai direto na sua página de pedidos.</p>
      <div id="qr-slot"><p class="muted">Gerando QR…</p></div>
      <div class="kbd-row" style="justify-content:center">
        <button class="btn" id="btn-qr-download">⬇️ Baixar QR (PNG)</button>
        <button class="btn ghost" id="btn-qr-print">🖨️ Imprimir QR</button>
      </div>
    </div>`;
  $('#btn-copy-link').addEventListener('click', () => copyText(link, 'Link copiado!'));
  let qrDataUrl = '';
  const slot = $('#qr-slot');
  try {
    qrDataUrl = makeQrDataUrl(link);
    slot.innerHTML = `<img src="${qrDataUrl}" alt="QR code da ${esc(biz.name)}">`;
  } catch (e) {
    slot.innerHTML = `<div class="alert err">Não consegui gerar o QR neste navegador: ${esc(e.message)} O link acima continua valendo.</div>`;
  }
  $('#btn-qr-download').addEventListener('click', () => {
    if (!qrDataUrl) { toast('QR ainda não foi gerado.'); return; }
    const a = document.createElement('a');
    a.href = qrDataUrl;
    a.download = `qr-${biz.slug}.gif`;
    document.body.appendChild(a); a.click(); a.remove();
  });
  $('#btn-qr-print').addEventListener('click', () => {
    if (!qrDataUrl) { toast('QR ainda não foi gerado.'); return; }
    $('#print-area').innerHTML = qrPrintSheetHtml(biz, link, qrDataUrl);
    window.print();
  });
}
window.addEventListener('afterprint', () => { $('#print-area').innerHTML = ''; });

// ---------- Ajustes (dono) ----------
function parseHoursClient(raw) {
  let obj = null;
  try { obj = typeof raw === 'string' && raw ? JSON.parse(raw) : raw; } catch { obj = null; }
  const days = [];
  for (let i = 0; i < 7; i++) {
    const d = (obj && Array.isArray(obj.days) && obj.days[i]) || {};
    days.push({ closed: d.closed === true, open: d.open || '08:00', close: d.close || '19:00' });
  }
  return { enabled: !!(obj && obj.enabled), days };
}
async function renderOwnerSettings(body, biz) {
  const hours = parseHoursClient(biz.hours_json);
  body.innerHTML = `
    <div class="panels-grid">
      <div class="card">
        <h3>Dados da revenda</h3>
        <form id="settings-form">
          <label>Nome da revenda</label>
          <input name="name" required maxlength="80" value="${esc(biz.name)}">
          <label>Nome do dono</label>
          <input name="owner_name" maxlength="80" value="${esc(biz.owner_name || '')}">
          <label>WhatsApp da revenda</label>
          <input name="whatsapp" maxlength="20" value="${esc(biz.whatsapp || '')}" placeholder="(22) 99999-9999">
          <label>Endereço</label>
          <input name="address" maxlength="200" value="${esc(biz.address || '')}">
          <label>Descrição</label>
          <textarea name="description" rows="2" maxlength="300">${esc(biz.description || '')}</textarea>
          <label>Título da página do cliente</label>
          <input name="hero_title" maxlength="80" value="${esc(biz.hero_title || '')}" placeholder="Seu gás em casa, sem espera">
          <label>Subtítulo da página do cliente</label>
          <input name="hero_subtitle" maxlength="160" value="${esc(biz.hero_subtitle || '')}">
          <label>Cor de destaque da sua revenda</label>
          <div class="row">
            <input type="color" name="brand_color" value="${esc(biz.brand_color || '#dc2626')}" style="flex:0 0 64px">
            <input name="brand_color_text" maxlength="7" value="${esc(biz.brand_color || '#dc2626')}" style="flex:1">
          </div>
          <p class="muted"><small>A cor aparece nos botões e destaques da sua página de pedidos.</small></p>
          <div id="settings-msg"></div>
          <button class="btn block" type="submit" style="margin-top:12px">Salvar dados</button>
        </form>
      </div>
      <div class="card">
        <h3>Logo</h3>
        ${biz.logo_url ? `<p><img class="logo" src="${esc(biz.logo_url)}" alt="Logo"></p><button class="btn danger small" id="btn-logo-del">Remover logo</button>` : '<p class="muted">Sem logo — a página do cliente mostra o ícone 🔥.</p>'}
        <div class="row" style="margin-top:10px">
          <label class="btn ghost" style="text-align:center">📷 Galeria<input type="file" id="logo-photo" accept="image/png,image/jpeg,image/webp" style="display:none"></label>
          <label class="btn ghost" style="text-align:center">📸 Câmera<input type="file" id="logo-camera" accept="image/png,image/jpeg,image/webp" capture="environment" style="display:none"></label>
        </div>
        <div id="logo-msg"></div>
      </div>
      <div class="card">
        <h3>Conta Pix</h3>
        <form id="pix-form">
          <label>Tipo da chave</label>
          <select name="pix_key_type">
            ${['', 'cpf', 'cnpj', 'telefone', 'email', 'aleatoria'].map((t) => `<option value="${t}" ${biz.pix_key_type === t ? 'selected' : ''}>${t === '' ? '— Escolher —' : t}</option>`).join('')}
          </select>
          <label>Chave Pix</label>
          <input name="pix_key" maxlength="120" value="${esc(biz.pix_key || '')}">
          <label>Nome do recebedor</label>
          <input name="pix_holder_name" maxlength="80" value="${esc(biz.pix_holder_name || '')}">
          <div id="pix-msg"></div>
          <button class="btn block" type="submit" style="margin-top:12px">Salvar conta Pix</button>
        </form>
      </div>
      <div class="card">
        <h3>Entrega e fidelidade</h3>
        <form id="fees-form">
          <label>Taxa de entrega (R$)</label>
          <input name="delivery_fee" type="number" step="0.01" min="0" value="${(Number(biz.delivery_fee_cents || 0) / 100).toFixed(2)}">
          <label>Pedido mínimo (R$)</label>
          <input name="min_order" type="number" step="0.01" min="0" value="${(Number(biz.min_order_cents || 0) / 100).toFixed(2)}">
          <label><input type="checkbox" name="loyalty_active" ${biz.loyalty_active ? 'checked' : ''} style="width:auto"> Fidelidade ativa (selos com desconto automático)</label>
          <div class="row">
            <div><label>Selos para ganhar</label><input name="loyalty_goal" type="number" min="2" max="100" value="${Number(biz.loyalty_goal || 10)}"></div>
            <div><label>Desconto (%)</label><input name="loyalty_discount_pct" type="number" min="1" max="90" value="${Number(biz.loyalty_discount_pct || 10)}"></div>
          </div>
          <div id="fees-msg"></div>
          <button class="btn block" type="submit" style="margin-top:12px">Salvar entrega e fidelidade</button>
        </form>
      </div>
      <div class="card">
        <h3>🏛️ Gás do Povo (botijão de 13 kg)</h3>
        <p class="muted">Mesmo botijão P13 do gás comum, vendido na aba Gás do Povo da página do cliente e pago com o cartão do governo. O estoque baixa do mesmo P13. Defina aqui o preço e os textos que o cliente vê.</p>
        <form id="gas-povo-form">
          <label><input type="checkbox" name="gas_povo_enabled" ${biz.gas_povo_enabled !== false ? 'checked' : ''} style="width:auto"> Mostrar a aba Gás do Povo para o cliente</label>
          <label>Preço do P13 no Gás do Povo — troca (R$)</label>
          <input name="gas_povo_price" type="number" step="0.01" min="0" value="${(Number(biz.gas_povo_price_cents || 0) / 100).toFixed(2)}">
          <p class="muted"><small>Enquanto o preço estiver zerado, o cliente vê a aba, mas não consegue pedir.</small></p>
          <label>Texto para o cliente (opcional)</label>
          <textarea name="gas_povo_text" rows="2" maxlength="300" placeholder="Ex.: tenha o cartão do governo em mãos na entrega.">${esc(biz.gas_povo_text || '')}</textarea>
          <label>Como você recebe (opcional)</label>
          <input name="gas_povo_payment_text" maxlength="160" value="${esc(biz.gas_povo_payment_text || '')}" placeholder="Ex.: cartão do governo na maquininha, na entrega">
          <div id="gas-povo-msg"></div>
          <button class="btn block" type="submit" style="margin-top:12px">Salvar Gás do Povo</button>
        </form>
      </div>
      <div class="card">
        <h3>Horário de funcionamento</h3>
        <p class="muted">Fora do horário, a loja avisa e só aceita pedido agendado. Desativado = sempre aberto.</p>
        <form id="hours-form">
          <label><input type="checkbox" name="hours_enabled" ${hours.enabled ? 'checked' : ''} style="width:auto"> Horário de funcionamento ativo</label>
          ${hours.days.map((d, i) => `
            <div class="row" style="align-items:flex-end">
              <div style="flex:0 0 90px"><strong>${WEEK_DAY_LABEL[i]}</strong></div>
              <div><label>Abre</label><input name="open_${i}" type="time" value="${esc(d.open)}"></div>
              <div><label>Fecha</label><input name="close_${i}" type="time" value="${esc(d.close)}"></div>
              <div style="flex:0 0 auto"><label><input type="checkbox" name="closed_${i}" ${d.closed ? 'checked' : ''} style="width:auto"> Fechado</label></div>
            </div>`).join('')}
          <div id="hours-msg"></div>
          <button class="btn block" type="submit" style="margin-top:12px">Salvar horário</button>
        </form>
      </div>
      <div class="card">
        <h3>Trocar senha</h3>
        <form id="password-form">
          <label>Senha atual</label>
          ${pwField('currentPassword', 'required')}
          <label>Nova senha (mínimo 6 caracteres)</label>
          ${pwField('newPassword', 'required minlength="6"')}
          <div id="password-msg"></div>
          <button class="btn block" type="submit" style="margin-top:12px">Trocar senha</button>
        </form>
      </div>
    </div>`;
  const saveProfile = async (patch, msgEl) => {
    try {
      const data = await apiAuth('/api/owner/profile', { method: 'POST', body: JSON.stringify(patch) });
      applyBrand(data.business.brand_color);
      $(msgEl).innerHTML = '<div class="alert ok">Salvo!</div>';
      return data.business;
    } catch (err) { $(msgEl).innerHTML = `<div class="alert err">${esc(err.message)}</div>`; return null; }
  };
  const colorInput = $('input[name="brand_color"]', body);
  const colorText = $('input[name="brand_color_text"]', body);
  if (colorInput && colorText) {
    colorInput.addEventListener('input', () => { colorText.value = colorInput.value; });
    colorText.addEventListener('input', () => {
      if (/^#[0-9a-fA-F]{6}$/.test(colorText.value)) colorInput.value = colorText.value;
    });
  }
  $('#settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    await saveProfile({
      name: fd.get('name'), owner_name: fd.get('owner_name'), whatsapp: fd.get('whatsapp'),
      address: fd.get('address'), description: fd.get('description'),
      hero_title: fd.get('hero_title'), hero_subtitle: fd.get('hero_subtitle'),
      brand_color: fd.get('brand_color_text') || fd.get('brand_color'),
    }, '#settings-msg');
  });
  $('#pix-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    await saveProfile({
      pix_key_type: fd.get('pix_key_type'), pix_key: fd.get('pix_key'), pix_holder_name: fd.get('pix_holder_name'),
    }, '#pix-msg');
  });
  $('#fees-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    await saveProfile({
      delivery_fee_cents: Math.round(parseFloat(fd.get('delivery_fee') || '0') * 100),
      min_order_cents: Math.round(parseFloat(fd.get('min_order') || '0') * 100),
      loyalty_active: fd.get('loyalty_active') === 'on',
      loyalty_goal: fd.get('loyalty_goal'),
      loyalty_discount_pct: fd.get('loyalty_discount_pct'),
    }, '#fees-msg');
  });
  $('#gas-povo-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    await saveProfile({
      gas_povo_enabled: fd.get('gas_povo_enabled') === 'on',
      gas_povo_price_cents: Math.round(parseFloat(fd.get('gas_povo_price') || '0') * 100),
      gas_povo_text: fd.get('gas_povo_text'),
      gas_povo_payment_text: fd.get('gas_povo_payment_text'),
    }, '#gas-povo-msg');
  });
  $('#hours-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const days = [];
    for (let i = 0; i < 7; i++) {
      days.push({ closed: fd.get(`closed_${i}`) === 'on', open: fd.get(`open_${i}`) || '08:00', close: fd.get(`close_${i}`) || '19:00' });
    }
    await saveProfile({ hours: { enabled: fd.get('hours_enabled') === 'on', days } }, '#hours-msg');
  });
  const pickLogo = async (file) => {
    const msg = $('#logo-msg');
    try {
      const data = await uploadAuth('/api/owner/logo', file, 'logo');
      applyBrand(data.business.brand_color);
      toast('Logo atualizada!');
      renderOwnerSettings(body, data.business);
    } catch (err) { msg.innerHTML = `<div class="alert err">${esc(err.message)}</div>`; }
  };
  $('#logo-photo').addEventListener('change', (e) => { if (e.target.files[0]) pickLogo(e.target.files[0]); });
  $('#logo-camera').addEventListener('change', (e) => { if (e.target.files[0]) pickLogo(e.target.files[0]); });
  const delLogo = $('#btn-logo-del');
  if (delLogo) delLogo.addEventListener('click', async () => {
    try { const data = await apiAuth('/api/owner/logo', { method: 'DELETE' }); renderOwnerSettings(body, data.business); }
    catch (err) { toast(err.message); }
  });
  $('#password-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const msg = $('#password-msg');
    msg.innerHTML = '';
    try {
      await apiAuth('/api/businesses/change-password', { method: 'POST', body: JSON.stringify({ currentPassword: fd.get('currentPassword'), newPassword: fd.get('newPassword') }) });
      msg.innerHTML = '<div class="alert ok">Senha trocada!</div>';
      e.target.reset();
    } catch (err) { msg.innerHTML = `<div class="alert err">${esc(err.message)}</div>`; }
  });
}

// ---------- Master ----------
async function renderMaster(msg = '') {
  document.body.classList.add('dark-store'); // Master também é escuro, como a vitrine
  topnav.innerHTML = '';
  // Confere se o Master já foi configurado. Falha de rede (serviço
  // acordando) não pode ser confundida com "ainda não configurado":
  // tenta de novo sozinho e, se não conectar, oferece "Tentar de novo".
  let status = null;
  let statusAttempt = 0;
  while (status === null) {
    if (location.hash !== '#master') return; // saiu da tela
    try { status = await api('/api/master/status'); }
    catch (e) {
      statusAttempt += 1;
      if (statusAttempt >= 3) break;
      app.innerHTML = `<div class="card"><h2>Master — Five Tecnologia</h2><div class="alert warn">Sem conexão — tentando de novo… (tentativa ${statusAttempt + 1} de 3)</div></div>`;
      await waitMs(2000);
    }
  }
  if (status === null) {
    app.innerHTML = `<div class="card">
      <h2>Master — Five Tecnologia</h2>
      <div class="alert warn">Não consegui falar com o servidor. Tente de novo em instantes.</div>
      <button class="btn block" id="btn-master-status-retry" style="margin-top:12px">Tentar de novo</button>
    </div>`;
    $('#btn-master-status-retry').addEventListener('click', () => renderMaster());
    return;
  }
  if (!getMasterToken() || forceMasterLogin) {
    app.innerHTML = `<div class="card">
      <h2>Master — Five Tecnologia</h2>
      ${msg ? `<div class="alert warn">${esc(msg)}</div>` : ''}
      ${status.setupDone
        ? `<form id="master-login-form">
            <label>Senha do Master</label>
            ${pwField('password', 'required')}
            <div id="master-msg"></div>
            <button class="btn block" type="submit" style="margin-top:12px">Entrar</button>
          </form>`
        : `<p class="muted">Primeiro acesso: crie a senha do Master (só você vai saber).</p>
          <form id="master-setup-form">
            <label>Nova senha do Master (mínimo 6 caracteres)</label>
            ${pwField('password', 'required minlength="6"')}
            <div id="master-msg"></div>
            <button class="btn block" type="submit" style="margin-top:12px">Criar senha do Master</button>
          </form>`}
    </div>`;
    const form = $('#master-login-form') || $('#master-setup-form');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const msg = $('#master-msg');
      msg.innerHTML = '';
      try {
        const path = e.target.id === 'master-setup-form' ? '/api/master/setup' : '/api/master/login';
        const data = await api(path, { method: 'POST', body: JSON.stringify({ password: fd.get('password') }) });
        setMasterToken(data.token);
        forceMasterLogin = false;
        renderMaster();
      } catch (err) { msg.innerHTML = `<div class="alert err">${esc(err.message)}</div>`; }
    });
    return;
  }
  app.innerHTML = `<div class="card"><div class="row" style="justify-content:space-between"><h2>Master — Revendas</h2><button class="btn ghost small" id="btn-master-logout">Sair</button></div><div id="master-body"><p class="muted">Carregando…</p></div></div>`;
  $('#btn-master-logout').addEventListener('click', () => { setMasterToken(''); location.hash = ''; route(); });
  const load = async () => {
    const body = $('#master-body');
    // Mesmo tratamento do painel do dono: só apaga o token do Master
    // quando o servidor diz que ele é inválido (401/403). Falha de rede
    // ou erro 5xx tenta de novo sozinho e mantém o token salvo.
    let attempt = 0;
    while (true) {
      if (location.hash !== '#master' || !document.contains(body)) return; // saiu da tela
      try {
        const data = await apiMaster('/api/master/businesses');
        const list = data.businesses || [];
        const pending = list.filter((b) => !b.approved);
        const active = list.filter((b) => b.approved);
        const row = (b) => `<div class="owner-card">
          <div>
            <strong>${esc(b.name)}</strong> ${!b.approved ? '<span class="status scheduled">Pendente</span>' : ''} ${b.status === 'blocked' ? '<span class="status cancelled">Bloqueada</span>' : ''}
            <p class="muted">${esc(b.slug)} · ${esc(b.email)} · ${esc(b.whatsapp || '')} · cadastrada em ${esc(String(b.created_at || '').slice(0, 10).split('-').reverse().join('/'))}</p>
            <p class="muted">${b.orders_count} pedidos · receita paga ${fmt(b.paid_revenue_cents)}</p>
          </div>
          <div class="owner-card-actions">
            ${!b.approved ? `<button class="btn green small" data-approve="${b.id}">Aprovar</button>` : ''}
            ${b.status === 'blocked' ? `<button class="btn ghost small" data-unblock="${b.id}">Desbloquear</button>` : `<button class="btn ghost small" data-block="${b.id}">Bloquear</button>`}
            <button class="btn danger small" data-delete-biz="${b.id}">Excluir</button>
          </div>
        </div>`;
        body.innerHTML = `
          ${pending.length ? `<h3>⏳ Aguardando aprovação (${pending.length})</h3>${pending.map(row).join('')}` : ''}
          <h3>Revendas (${active.length})</h3>
          ${active.map(row).join('') || '<p class="muted">Nenhuma revenda aprovada ainda.</p>'}`;
        return;
      } catch (e) {
        if (e.status === 401 || e.status === 403) {
          setMasterToken('');
          renderMaster('Sessão expirada — entre de novo.');
          return;
        }
        attempt += 1;
        if (attempt >= 3) {
          body.innerHTML = `<div class="alert warn">Sem conexão — não consegui carregar as revendas. Seu login continua salvo.</div><button class="btn" id="btn-master-retry" style="margin-top:12px">Tentar de novo</button>`;
          $('#btn-master-retry').addEventListener('click', load);
          return;
        }
        body.innerHTML = `<p class="muted">Sem conexão — tentando de novo… (tentativa ${attempt + 1} de 3)</p>`;
        await waitMs(2000);
      }
    }
  };
  await load();
  $('#master-body').addEventListener('click', async (e) => {
    const ap = e.target.closest('[data-approve]');
    if (ap) { try { await apiMaster(`/api/master/businesses/${ap.dataset.approve}/approve`, { method: 'POST', body: JSON.stringify({}) }); toast('Revenda aprovada!'); load(); } catch (err) { toast(err.message); } return; }
    const bl = e.target.closest('[data-block]');
    if (bl) { try { await apiMaster(`/api/master/businesses/${bl.dataset.block}/block`, { method: 'POST', body: JSON.stringify({}) }); load(); } catch (err) { toast(err.message); } return; }
    const ub = e.target.closest('[data-unblock]');
    if (ub) { try { await apiMaster(`/api/master/businesses/${ub.dataset.unblock}/unblock`, { method: 'POST', body: JSON.stringify({}) }); load(); } catch (err) { toast(err.message); } return; }
    const del = e.target.closest('[data-delete-biz]');
    if (del) {
      if (!confirm('Excluir esta revenda e TODOS os dados dela (pedidos, clientes, produtos, financeiro)? Não dá para desfazer.')) return;
      try { await apiMaster(`/api/master/businesses/${del.dataset.deleteBiz}`, { method: 'DELETE' }); load(); } catch (err) { toast(err.message); }
    }
  });
}

route();
