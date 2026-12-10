// Service worker do app de gás — deixa o app instalável (PWA) e
// funciona offline depois da primeira visita. Regras de segurança:
//  - Chamadas de API (/api/*) NUNCA passam pelo cache: sempre rede.
//  - O shell (app.js, styles.css) usa rede primeiro com fallback de
//    cache, para um deploy novo chegar sem ficar preso no cache velho.
//  - Ícones e manifesto usam cache primeiro (quase nunca mudam).
const CACHE = 'gas-app-v2';
const PRECACHE = [
  '/', '/index.html', '/styles.css', '/app.js',
  '/manifest.webmanifest', '/manifest-dono.webmanifest', '/manifest-entregador.webmanifest',
  '/icons/icon.svg', '/icons/icon-maskable.svg',
  '/icons/icon-dono.svg', '/icons/icon-dono-maskable.svg',
  '/icons/icon-entregador.svg', '/icons/icon-entregador-maskable.svg',
  '/icons/icon-192.png', '/icons/icon-512.png', '/icons/icon-maskable-512.png',
  '/icons/icon-dono-192.png', '/icons/icon-dono-512.png', '/icons/icon-dono-maskable-512.png',
  '/icons/icon-entregador-192.png', '/icons/icon-entregador-512.png', '/icons/icon-entregador-maskable-512.png',
  '/vendor/qrcode.min.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(PRECACHE)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return; // API: sempre rede, sem cache.

  // Navegação: rede primeiro; sem rede, abre o shell em cache.
  if (event.request.mode === 'navigate') {
    event.respondWith(
      fetch(event.request).then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put('/index.html', copy)).catch(() => {});
        }
        return res;
      }).catch(() => caches.match('/index.html'))
    );
    return;
  }

  // Shell do app: rede primeiro (deploy novo chega na hora), cache de reserva.
  if (url.pathname === '/app.js' || url.pathname === '/styles.css' || url.pathname.startsWith('/vendor/')) {
    event.respondWith(
      fetch(event.request).then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(event.request, copy)).catch(() => {});
        }
        return res;
      }).catch(() => caches.match(event.request))
    );
    return;
  }

  // Demais arquivos estáticos (ícones, manifesto): cache primeiro.
  event.respondWith(
    caches.match(event.request).then((hit) => hit || fetch(event.request).then((res) => {
      if (res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(event.request, copy)).catch(() => {});
      }
      return res;
    }))
  );
});
