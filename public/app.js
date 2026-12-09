// app.js — SPA do app de revendas de gás.
// Rotas por hash: (vazio) página neutra · #pedir-<slug> vitrine do cliente
// · #cadastrar cadastro · #gestao[-<slug>] painel do dono · #master Master.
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

const fmt = (cents) => `R$ ${(Number(cents || 0) / 100).toFixed(2).replace('.', ',')}`;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const waDigits = (raw) => String(raw || '').replace(/\D/g, '');
const waLink = (phone, msg) => {
  const d = waDigits(phone).replace(/^0+/, '').replace(/^55/, '');
  return d ? `https://wa.me/55${d}?text=${encodeURIComponent(msg || '')}` : '';
};
const baseUrl = () => location.href.split('#')[0];
const clientLink = (slug) => `${baseUrl()}#pedir-${slug}`;
const ownerLink = (slug) => `${baseUrl()}#gestao-${slug}`;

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
  const res = await fetch(path, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Erro ${res.status}`);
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
  $('#modal-root').innerHTML = `<div class="modal-backdrop" id="modal-backdrop"><div class="modal">${html}</div></div>`;
  $('#modal-backdrop').addEventListener('click', (e) => { if (e.target.id === 'modal-backdrop') closeModal(); });
}
function closeModal() { $('#modal-root').innerHTML = ''; }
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
let cart = {}; // productId -> {qty, mode: 'troca'|'completo'}
let pendingMode = {}; // productId -> 'troca'|'completo' escolhido nos chips antes de entrar no carrinho
let cartType = 'delivery';
let reorderNotice = '';
let myOrdersPhone = localStorage.getItem('gas_phone') || '';
let ownerTab = 'orders';
let ownerOrdersTimer = null;
let myOrdersTimer = null;
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && currentSlug && myOrdersPhone && $('#my-orders-list')) loadMyOrders();
});
let forceOwnerLogin = false;
let forceMasterLogin = false;

function loadCart(slug) {
  try { cart = JSON.parse(localStorage.getItem(`gas_cart_${slug}`) || '{}'); } catch { cart = {}; }
}
function saveCart(slug) {
  localStorage.setItem(`gas_cart_${slug}`, JSON.stringify(cart));
}
function cartCount() { return Object.values(cart).reduce((s, c) => s + (c.qty || 0), 0); }
function productPrice(p, mode) {
  return mode === 'completo' ? Number(p.price_full_cents) : Number(p.price_exchange_cents);
}
function cartSubtotal() {
  if (!storefront) return 0;
  const byId = Object.fromEntries(storefront.products.map((p) => [p.id, p]));
  let total = 0;
  for (const [id, c] of Object.entries(cart)) {
    const p = byId[id]; if (!p) continue;
    total += productPrice(p, c.mode || 'troca') * c.qty;
  }
  return total;
}
const KIND_LABEL = { p13: 'Botijões P13', p45: 'Botijões P45', agua: 'Água mineral', outro: 'Outros produtos' };
const PAY_LABEL = { pix: 'Pix', dinheiro: 'Dinheiro', cartao: 'Cartão (maquininha)', na_entrega: 'Pagar na entrega' };
const STATUS_LABEL = { received: 'Recebido', preparing: 'Em preparo', ready: 'Pronto para retirada', out: 'Saiu para entrega', done: 'Concluído', cancelled: 'Cancelado' };
const PAY_STATUS_LABEL = { pending: 'Pagamento pendente', receipt_sent: 'Comprovante enviado', paid: 'Pago', rejected: 'Comprovante rejeitado' };

// ---------- Roteamento ----------
function route() {
  const hash = location.hash || '';
  clearInterval(ownerOrdersTimer); ownerOrdersTimer = null;
  clearInterval(myOrdersTimer); myOrdersTimer = null;
  pendingMode = {}; // troca de tela limpa o modo escolhido nos chips
  document.body.classList.remove('dark-store');
  resetBrand();
  if (hash.startsWith('#pedir-')) {
    renderStorefront(hash.slice('#pedir-'.length));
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

// ---------- Página inicial neutra ----------
// Landing para novas revendas se cadastrarem. NÃO lista revendas e não
// tem campo de link do cliente: o cliente sempre chega pelo link da
// revenda. A foto do cabeçalho é a entrada oculta do Master (8 toques).
function renderNeutral() {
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
    <p class="footer-note">Gás — app de pedidos para revendas de gás de cozinha</p>`;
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
      location.hash = `#pedir-${slug}`;
      toast('Revenda cadastrada! Aguardando aprovação.');
    } catch (err) { msg.innerHTML = `<div class="alert err">${esc(err.message)}</div>`; }
  });
}

// ---------- Login do dono ----------
function ownerLoginForm(slug, msg) {
  return `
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
    app.innerHTML = `<div class="card"><h2>${esc(b.name)}</h2><div class="alert warn">Esta revenda está aguardando aprovação. Fale com a revenda para saber quando o cadastro será liberado.</div></div>`;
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
  const logoHtml = b.logo_url
    ? `<img class="logo" src="${esc(b.logo_url)}" alt="Logo">`
    : `<span style="font-size:44px;line-height:1">🔥</span>`;
  topnav.innerHTML = `<button class="btn ghost small" id="btn-my-orders">Meus pedidos</button>
    <button class="btn ghost small" id="btn-exit-store">Sair desta revenda</button>`;
  $('#btn-my-orders').addEventListener('click', openMyOrders);
  $('#btn-exit-store').addEventListener('click', () => { location.hash = ''; });
  app.innerHTML = `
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
    ${order.filter((k) => (groups[k] || []).length).map((k) => `
      <div class="card">
        <h2>${esc(KIND_LABEL[k] || k)}</h2>
        ${groups[k].map((p) => productCard(p)).join('')}
      </div>`).join('') || '<div class="card"><p class="muted">Nenhum produto disponível no momento.</p></div>'}
    <div id="cart-bar-slot"></div>
    <p class="footer-note">Pedidos da ${esc(b.name)} — pague por Pix ou na entrega</p>`;
  tapCounter($('#store-head'), 5, () => { forceOwnerLogin = true; location.hash = `#gestao-${slug}`; });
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
function refreshProductCard(id) {
  if (!storefront) return;
  const p = (storefront.products || []).find((x) => String(x.id) === String(id));
  const card = document.querySelector(`[data-card-id="${id}"]`);
  if (!p || !card) return;
  const inCart = cart[id];
  const mode = (inCart && inCart.mode) || pendingMode[id] || 'troca';
  card.querySelectorAll('[data-mode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mode === mode);
  });
  const priceEl = card.querySelector('.price');
  if (priceEl) priceEl.textContent = `${fmt(productPrice(p, mode))} ${mode === 'troca' ? '(na troca)' : '(completo)'}`;
  const qtyEl = card.querySelector('.qty');
  if (qtyEl) {
    const out = Number(p.stock_full || 0) <= 0;
    qtyEl.innerHTML = inCart
      ? `<button data-dec="${p.id}" aria-label="Remover um">−</button><strong>${inCart.qty}</strong><button data-inc="${p.id}" aria-label="Adicionar um">+</button>`
      : `<button data-add="${p.id}" ${out ? 'disabled' : ''} aria-label="Adicionar">+</button>`;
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
    const id = add.dataset.add;
    cart[id] = { qty: 1, mode: pendingMode[id] || 'troca' };
    saveCart(currentSlug); refreshProductCard(id);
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
    const id = card.dataset.addCard;
    if (cart[id]) { cart[id].qty = Math.min(20, cart[id].qty + 1); }
    else { cart[id] = { qty: 1, mode: pendingMode[id] || 'troca' }; }
    saveCart(currentSlug); refreshProductCard(id);
  }
});

// ---------- Checkout ----------
function openCheckout() {
  if (!storefront) return;
  const b = storefront.business;
  const byId = Object.fromEntries(storefront.products.map((p) => [p.id, p]));
  const lines = Object.entries(cart).map(([id, c]) => {
    const p = byId[id]; if (!p) return null;
    return { p, c, unit: productPrice(p, c.mode || 'troca') };
  }).filter(Boolean);
  if (!lines.length) { toast('O carrinho está vazio.'); return; }
  const subtotal = lines.reduce((s, l) => s + l.unit * l.c.qty, 0);
  const fee = cartType === 'delivery' ? Number(b.delivery_fee_cents || 0) : 0;
  const payLabel = cartType === 'delivery' ? 'Pagar na entrega' : 'Pagar na retirada';
  openModal(`
    <h3>Finalizar pedido — ${esc(b.name)}</h3>
    ${reorderNotice ? `<div class="alert info">${esc(reorderNotice)}</div>` : ''}
    ${lines.map((l) => `<div class="cart-line"><span>${l.c.qty}× ${esc(l.p.name)} (${l.c.mode === 'completo' ? 'completo' : 'troca'})</span><span>${fmt(l.unit * l.c.qty)}</span></div>`).join('')}
    <div class="cart-line"><span>Subtotal</span><span>${fmt(subtotal)}</span></div>
    <div class="cart-line"><span>Taxa de entrega</span><span>${cartType === 'delivery' ? fmt(fee) : '—'}</span></div>
    <div class="total-line"><span>Total</span><span>${fmt(subtotal + fee)}</span></div>
    <p class="muted"><small>O desconto de fidelidade, se você já completou a cartela, é aplicado automaticamente.</small></p>
    <form id="checkout-form">
      <label>Seu nome</label>
      <input name="customerName" required maxlength="80" placeholder="Seu nome">
      <label>WhatsApp</label>
      <input name="customerPhone" required minlength="8" maxlength="20" placeholder="(22) 99999-9999" inputmode="tel">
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
        <button type="button" class="chip active" id="sch-now">Para agora</button>
        <button type="button" class="chip" id="sch-later">Agendar</button>
      </div>
      <div id="sch-fields" class="hidden">
        <div class="row">
          <div><label>Data</label><input name="scheduleDate" type="date"></div>
          <div><label>Hora</label><input name="scheduleTime" type="time"></div>
        </div>
      </div>
      <label>Pagamento</label>
      <select name="paymentMethod">
        <option value="pix">Pix ${b.pix_key ? '' : '(indisponível — revenda sem chave Pix)'}</option>
        <option value="dinheiro">Dinheiro</option>
        <option value="cartao">Cartão (maquininha)</option>
        <option value="na_entrega">${payLabel}</option>
      </select>
      <label>Observações</label>
      <textarea name="notes" maxlength="300" rows="2" placeholder="Ex.: tocar a campainha duas vezes"></textarea>
      <div id="checkout-msg"></div>
      <button class="btn block" type="submit" style="margin-top:14px">Confirmar pedido · ${fmt(subtotal + fee)}</button>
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
  let scheduled = false;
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
  $('#checkout-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const msg = $('#checkout-msg');
    msg.innerHTML = '';
    const items = Object.entries(cart).map(([productId, c]) => ({ productId, qty: c.qty, mode: c.mode || 'troca' }));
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
          scheduleDate: scheduled ? fd.get('scheduleDate') : '',
          scheduleTime: scheduled ? fd.get('scheduleTime') : '',
        }),
      });
      cart = {}; saveCart(currentSlug);
      myOrdersPhone = String(fd.get('customerPhone')).trim();
      localStorage.setItem('gas_phone', myOrdersPhone);
      closeModal();
      showOrderSuccess(data);
      renderStorefront(currentSlug);
    } catch (err) { msg.innerHTML = `<div class="alert err">${esc(err.message)}</div>`; }
  });
}
function showOrderSuccess(data) {
  const o = data.order;
  const pix = data.pix;
  openModal(`
    <h3>Pedido #${o.number} recebido! 🎉</h3>
    <p>Total: <strong>${fmt(o.total_cents)}</strong> · ${o.type === 'delivery' ? 'Entrega' : 'Retirada'}${o.scheduled_for ? ` · Agendado` : ''}</p>
    ${data.loyaltyApplied ? `<div class="alert ok">Desconto de fidelidade aplicado neste pedido! 🎁</div>` : ''}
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
      : `<p class="muted">Pagamento: ${esc(PAY_LABEL[o.payment_method] || o.payment_method)} — pague ${o.type === 'delivery' ? 'na entrega' : 'na retirada'}.</p>`}
    <button class="btn block" id="btn-track-order" style="margin-top:12px">Acompanhar meu pedido</button>`);
  const copyBtn = $('#btn-copy-pix');
  if (copyBtn) copyBtn.addEventListener('click', () => copyText(pix.key, 'Chave Pix copiada!'));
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
  openModal(`
    <h3>Meus pedidos</h3>
    <form id="my-orders-form">
      <label>Seu WhatsApp</label>
      <input name="phone" required minlength="8" maxlength="20" value="${esc(myOrdersPhone)}" placeholder="(22) 99999-9999" inputmode="tel">
      <button class="btn block" type="submit" style="margin-top:10px">Ver meus pedidos</button>
    </form>
    <div id="my-orders-list"></div>`);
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
  const items = (o.items || []).map((i) => `${i.quantity}× ${esc(i.name)} (${i.mode === 'completo' ? 'completo' : 'troca'})`).join('<br>');
  return `<div class="card order-card ${o.scheduled_for ? 'scheduled' : ''}">
    <div class="head">
      <strong>Pedido #${o.number}</strong>
      <span class="status ${o.status}">${esc(STATUS_LABEL[o.status] || o.status)}</span>
    </div>
    ${o.scheduled_for ? `<p><span class="status scheduled">📅 Agendado</span></p>` : ''}
    ${orderTimeline(o)}
    <p>${items}</p>
    <p class="muted">${o.type === 'delivery' ? '🛵 Entrega' : '🏪 Retirada'} · ${esc(PAY_LABEL[o.payment_method] || o.payment_method)} · <span class="status pay-${o.payment_status}">${esc(PAY_STATUS_LABEL[o.payment_status] || o.payment_status)}</span></p>
    ${o.payment_note ? `<p class="low">Motivo: ${esc(o.payment_note)}</p>` : ''}
    <p><strong>Total: ${fmt(o.total_cents)}</strong>${o.discount_cents ? ` <small>(desconto ${fmt(o.discount_cents)})</small>` : ''}</p>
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
        cart[p.id] = { qty: Math.min(20, Number(it.quantity) || 1), mode: it.mode || 'troca' };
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

// ---------- Painel do dono ----------
async function renderOwner(slug) {
  topnav.innerHTML = '';
  // Sem sessão ou com login forçado (5 toques): pede a senha sempre.
  if (!getToken() || forceOwnerLogin) {
    app.innerHTML = ownerLoginForm(slug, forceOwnerLogin ? 'Confirme a senha do dono para abrir a gestão.' : '');
    doOwnerLogin(slug);
    return;
  }
  let profile;
  try {
    profile = await apiAuth('/api/owner/profile');
  } catch (e) {
    setToken('');
    app.innerHTML = ownerLoginForm(slug, 'Sessão expirada — entre de novo.');
    doOwnerLogin(slug);
    return;
  }
  const biz = profile.business;
  currentSlug = biz.slug;
  applyBrand(biz.brand_color);
  const tabs = [
    ['orders', '📋 Pedidos'], ['products', '🔥 Produtos'], ['stock', '📦 Estoque'],
    ['drivers', '🛵 Entregadores'], ['customers', '👥 Clientes'], ['finance', '💰 Financeiro'],
    ['plans', '📅 Programadas'], ['share', '🔗 Compartilhar'], ['settings', '⚙️ Ajustes'],
  ];
  topnav.innerHTML = `<span class="muted">${esc(biz.name)}</span>
    <a class="btn ghost small" href="#pedir-${biz.slug}">Ver página do cliente</a>
    <button class="btn ghost small" id="btn-owner-logout">Sair</button>`;
  $('#btn-owner-logout').addEventListener('click', async () => {
    await api('/api/businesses/logout', { method: 'POST', headers: { Authorization: `Bearer ${getToken()}` } }).catch(() => {});
    setToken(''); location.hash = '#cadastrar'; route();
  });
  app.innerHTML = `
    <div class="card">
      <div class="store-head">
        ${biz.logo_url ? `<img class="logo" src="${esc(biz.logo_url)}" alt="Logo">` : '<span style="font-size:44px;line-height:1">🔥</span>'}
        <div><h1>${esc(biz.name)}</h1><p class="muted">${esc(biz.email || '')}</p></div>
      </div>
    </div>
    <div class="tabs">${tabs.map(([k, label]) => `<button class="tab ${ownerTab === k ? 'active' : ''}" data-tab="${k}">${label}</button>`).join('')}</div>
    <div id="owner-body"></div>`;
  $$('.tab').forEach((t) => t.addEventListener('click', () => { ownerTab = t.dataset.tab; renderOwner(biz.slug); }));
  const body = $('#owner-body');
  if (ownerTab === 'orders') await renderOwnerOrders(body, biz);
  else if (ownerTab === 'products') await renderOwnerProducts(body, biz);
  else if (ownerTab === 'stock') await renderOwnerStock(body, biz);
  else if (ownerTab === 'drivers') await renderOwnerDrivers(body, biz);
  else if (ownerTab === 'customers') await renderOwnerCustomers(body, biz);
  else if (ownerTab === 'finance') await renderOwnerFinance(body, biz);
  else if (ownerTab === 'plans') await renderOwnerPlans(body, biz);
  else if (ownerTab === 'share') renderOwnerShare(body, biz);
  else if (ownerTab === 'settings') await renderOwnerSettings(body, biz);
}

// ---------- Pedidos (dono) ----------
async function renderOwnerOrders(body, biz) {
  body.innerHTML = '<p class="muted">Carregando pedidos…</p>';
  const load = async () => {
    try {
      const data = await apiAuth('/api/owner/orders');
      const orders = data.orders || [];
      const drivers = data.drivers || [];
      const byId = Object.fromEntries(drivers.map((d) => [d.id, d]));
      const scheduled = orders.filter((o) => o.scheduled_for && o.status !== 'done' && o.status !== 'cancelled');
      const active = orders.filter((o) => !o.scheduled_for && o.status !== 'done' && o.status !== 'cancelled');
      const done = orders.filter((o) => o.status === 'done' || o.status === 'cancelled');
      const card = (o) => {
        const items = (o.items || []).map((i) => `${i.quantity}× ${esc(i.name)} (${i.mode === 'completo' ? 'completo' : 'troca'})`).join('<br>');
        const nextBtns = {
          received: [['preparing', 'Iniciar preparo']],
          preparing: o.type === 'delivery' ? [['out', 'Saiu p/ entrega']] : [['ready', 'Marcar pronto']],
          ready: [['done', 'Marcar como retirado']],
          out: [['done', 'Marcar como entregue']],
        }[o.status] || [];
        return `<div class="card order-card ${o.scheduled_for ? 'scheduled' : ''}">
          <div class="head"><strong>Pedido #${o.number}</strong><span class="status ${o.status}">${esc(STATUS_LABEL[o.status] || o.status)}</span></div>
          ${o.scheduled_for ? `<p><span class="status scheduled">📅 Agendado</span></p>` : ''}
          <p><strong>${esc(o.customer_name)}</strong> · ${esc(o.customer_phone)} ${o.customer_phone ? `<a class="btn ghost small" href="${waLink(o.customer_phone, `Olá ${o.customer_name}! Aqui é da ${biz.name} — sobre o seu pedido #${o.number}.`)}" target="_blank" rel="noopener">💬 WhatsApp</a>` : ''}</p>
          <p>${items}</p>
          <p class="muted">${o.type === 'delivery' ? `🛵 Entrega — ${esc([o.address_json?.street, o.address_json?.number, o.address_json?.neighborhood].filter(Boolean).join(', '))}` : '🏪 Retirada'}</p>
          ${o.notes ? `<p>Obs.: ${esc(o.notes)}</p>` : ''}
          ${o.driver_id && byId[o.driver_id] ? `<p>Entregador: <strong>${esc(byId[o.driver_id].name)}</strong></p>` : ''}
          <p><strong>Total: ${fmt(o.total_cents)}</strong> · ${esc(PAY_LABEL[o.payment_method] || o.payment_method)} · <span class="status pay-${o.payment_status}">${esc(PAY_STATUS_LABEL[o.payment_status] || o.payment_status)}</span></p>
          ${o.payment_note ? `<p class="low">Motivo da rejeição: ${esc(o.payment_note)}</p>` : ''}
          ${o.receipt_url ? `<p><button class="btn ghost small" data-view-receipt="${o.id}">🧾 Ver comprovante Pix</button></p>` : ''}
          <div class="kbd-row">
            ${nextBtns.map(([s, label]) => `<button class="btn" data-order-status="${o.id}:${s}">${label}</button>`).join('')}
            ${o.status !== 'done' && o.status !== 'cancelled' ? `<button class="btn ghost" data-order-status="${o.id}:cancelled">Cancelar</button>` : ''}
            ${o.payment_status !== 'paid' && o.status !== 'cancelled' ? `<button class="btn green" data-mark-paid="${o.id}">Confirmar pagamento</button>` : ''}
            ${o.payment_status === 'receipt_sent' ? `<button class="btn green" data-receipt-ok="${o.id}">Aprovar comprovante</button><button class="btn danger" data-receipt-no="${o.id}">Recusar comprovante</button>` : ''}
          </div>
          <div style="margin-top:8px">
            <label>Entregador</label>
            <select data-assign-driver="${o.id}">
              <option value="">— Sem entregador —</option>
              ${drivers.filter((d) => d.active !== false).map((d) => `<option value="${d.id}" ${o.driver_id === d.id ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}
            </select>
          </div>
        </div>`;
      };
      body.innerHTML = `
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
    const st = e.target.closest('[data-order-status]');
    if (st) {
      const [id, status] = st.dataset.orderStatus.split(':');
      try { await apiAuth(`/api/owner/orders/${id}/status`, { method: 'POST', body: JSON.stringify({ status }) }); await load(); }
      catch (err) { toast(err.message); }
      return;
    }
    const mp = e.target.closest('[data-mark-paid]');
    if (mp) {
      try { await apiAuth(`/api/owner/orders/${mp.dataset.markPaid}/mark-paid`, { method: 'POST', body: JSON.stringify({}) }); toast('Pagamento confirmado!'); await load(); }
      catch (err) { toast(err.message); }
      return;
    }
    const ok = e.target.closest('[data-receipt-ok]');
    if (ok) {
      try { await apiAuth(`/api/owner/orders/${ok.dataset.receiptOk}/receipt-review`, { method: 'POST', body: JSON.stringify({ action: 'approve' }) }); toast('Comprovante aprovado — pedido pago!'); await load(); }
      catch (err) { toast(err.message); }
      return;
    }
    const no = e.target.closest('[data-receipt-no]');
    if (no) {
      const reason = prompt('Motivo da rejeição do comprovante:');
      if (!reason) return;
      try { await apiAuth(`/api/owner/orders/${no.dataset.receiptNo}/receipt-review`, { method: 'POST', body: JSON.stringify({ action: 'reject', reason }) }); await load(); }
      catch (err) { toast(err.message); }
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
      <p class="muted">Preço da troca (cliente devolve o vazio) e preço completo (vasilhame novo). Ajuste as quantidades na aba Estoque.</p>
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
            <button class="btn ghost small" data-edit-product="${p.id}">Editar</button>
            <button class="btn danger small" data-del-product="${p.id}">Excluir</button>
          </div>
        </div>`).join('') || '<p class="muted">Nenhum produto cadastrado.</p>'}
      </div>
    </div>`;
  $('#btn-new-product').addEventListener('click', () => openProductForm(null, () => renderOwnerProducts(body, biz)));
  body.addEventListener('click', async (e) => {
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
      <table>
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
      </table>
    </div>`;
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
        <div class="menu-item">
          <div class="info">
            <strong>${esc(d.name)}</strong> ${d.active === false ? '<span class="low">(inativo)</span>' : ''}
            <p class="muted">${esc(d.phone || '')} ${d.vehicle ? `· ${esc(d.vehicle)}` : ''}</p>
            <p class="muted">Entregas concluídas: <strong>${d.deliveries_done || 0}</strong></p>
          </div>
          <div class="row" style="flex:0 0 auto">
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
        <div class="menu-item">
          <div class="info">
            <strong>${esc(c.name)}</strong> ${c.needs_return ? '<span class="low">· Precisando voltar</span>' : ''}
            <p class="muted">${esc(c.phone)} · ${c.orders} ${c.orders === 1 ? 'pedido' : 'pedidos'} · último há ${c.days_since_last_order === null ? '—' : `${c.days_since_last_order} dias`} · total pago ${fmt(c.total_cents)}</p>
            ${loyalty.active ? `<p class="muted">Selos: ${c.stamps} de ${loyalty.goal} ${c.rewards_earned ? `· prêmios ganhos: ${c.rewards_earned}` : ''}</p>` : ''}
          </div>
          <a class="btn ghost small" href="${waLink(c.phone, `Olá ${c.name}! Aqui é da ${biz.name} — faz tempo que você não pede gás. Precisando de um botijão?`)}" target="_blank" rel="noopener">💬 WhatsApp</a>
        </div>`).join('') || '<p class="muted">Nenhum cliente ainda.</p>'}
    </div>`;
}

// ---------- Financeiro (dono) ----------
async function renderOwnerFinance(body, biz) {
  const data = await apiAuth('/api/owner/finance');
  const entries = data.entries || [];
  const income = entries.filter((e) => e.kind === 'income' && e.paid).reduce((s, e) => s + Number(e.amount_cents || 0), 0);
  const expense = entries.filter((e) => e.kind === 'expense' && e.paid).reduce((s, e) => s + Number(e.amount_cents || 0), 0);
  body.innerHTML = `
    <div class="card">
      <h3>Financeiro</h3>
      <p>Receitas pagas: <strong style="color:var(--green)">${fmt(income)}</strong> · Despesas pagas: <strong style="color:#b00020">${fmt(expense)}</strong> · Saldo: <strong>${fmt(income - expense)}</strong></p>
      <button class="btn" id="btn-new-entry">＋ Lançamento manual</button>
      <table style="margin-top:12px">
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
      </table>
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
        <div class="menu-item">
          <div class="info">
            <strong>${esc(p.customer_name)}</strong> · ${esc(p.customer_phone)}
            <p class="muted">${p.quantity}× ${esc(p.product_name || '')} (${p.mode === 'completo' ? 'completo' : 'troca'}) · a cada ${p.interval_days} dias · próxima: <strong>${esc(String(p.next_date || '').split('-').reverse().join('/'))}</strong> · ${p.active ? 'Ativa' : 'Pausada'}</p>
          </div>
          <div class="row" style="flex:0 0 auto">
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

// ---------- Compartilhar (dono): link do cliente + QR code ----------
// O QR é gerado NO NAVEGADOR pela biblioteca embutida (vendor/qrcode),
// sem nenhum serviço externo: o cliente aponta a câmera e cai direto
// na página de pedidos DESTA revenda (o link usa o slug da sessão).
function renderOwnerShare(body, biz) {
  const link = clientLink(biz.slug);
  body.innerHTML = `
    <div class="card">
      <h3>🔗 Compartilhar sua revenda</h3>
      <p class="muted">Este é o link da sua página de pedidos. Quem abre vê só os seus produtos e o pedido.</p>
      <div class="linkbox">${esc(link)}</div>
      <div class="kbd-row">
        <button class="btn" id="btn-copy-link">Copiar link</button>
        <a class="btn ghost" id="btn-share-wa" href="${waLink('', `Peça seu gás na ${biz.name}! ${link}`)}" target="_blank" rel="noopener">Enviar pelo WhatsApp</a>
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
    if (typeof qrcode !== 'function') throw new Error('Biblioteca de QR não carregou.');
    const qr = qrcode(0, 'M');
    qr.addData(link);
    qr.make();
    qrDataUrl = qr.createDataURL(8, 4);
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
    $('#print-area').innerHTML = `<div class="qr-sheet">
      <p style="font-size:48px;margin:0">🔥</p>
      <h1>${esc(biz.name)}</h1>
      <p>Peça seu gás pelo app — aponte a câmera do celular para o QR code:</p>
      <img src="${qrDataUrl}" alt="QR code">
      <p class="qr-url">${esc(link)}</p>
    </div>`;
    window.print();
  });
}
window.addEventListener('afterprint', () => { $('#print-area').innerHTML = ''; });

// ---------- Ajustes (dono) ----------
async function renderOwnerSettings(body, biz) {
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
async function renderMaster() {
  document.body.classList.add('dark-store'); // Master também é escuro, como a vitrine
  topnav.innerHTML = '';
  let status;
  try { status = await api('/api/master/status'); } catch { status = { setupDone: false }; }
  if (!getMasterToken() || forceMasterLogin) {
    app.innerHTML = `<div class="card">
      <h2>Master — Five Tecnologia</h2>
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
    try {
      const data = await apiMaster('/api/master/businesses');
      const list = data.businesses || [];
      const pending = list.filter((b) => !b.approved);
      const active = list.filter((b) => b.approved);
      const row = (b) => `<div class="menu-item">
        <div class="info">
          <strong>${esc(b.name)}</strong> ${!b.approved ? '<span class="status scheduled">Pendente</span>' : ''} ${b.status === 'blocked' ? '<span class="status cancelled">Bloqueada</span>' : ''}
          <p class="muted">${esc(b.slug)} · ${esc(b.email)} · ${esc(b.whatsapp || '')} · cadastrada em ${esc(String(b.created_at || '').slice(0, 10).split('-').reverse().join('/'))}</p>
          <p class="muted">${b.orders_count} pedidos · receita paga ${fmt(b.paid_revenue_cents)}</p>
        </div>
        <div class="row" style="flex:0 0 auto">
          ${!b.approved ? `<button class="btn green small" data-approve="${b.id}">Aprovar</button>` : ''}
          ${b.status === 'blocked' ? `<button class="btn ghost small" data-unblock="${b.id}">Desbloquear</button>` : `<button class="btn ghost small" data-block="${b.id}">Bloquear</button>`}
          <button class="btn danger small" data-delete-biz="${b.id}">Excluir</button>
        </div>
      </div>`;
      body.innerHTML = `
        ${pending.length ? `<h3>⏳ Aguardando aprovação (${pending.length})</h3>${pending.map(row).join('')}` : ''}
        <h3>Revendas (${active.length})</h3>
        ${active.map(row).join('') || '<p class="muted">Nenhuma revenda aprovada ainda.</p>'}`;
    } catch (e) { body.innerHTML = `<div class="alert err">${esc(e.message)}</div>`; }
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
