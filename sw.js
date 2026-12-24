/**
 * NutriTrack Pro — Service Worker (Suporte Offline + PWA Instalável)
 * Estratégia:
 *  - App shell local: Network-First com fallback para Cache (atualizações entram rápido quando online e funciona 100% offline).
 *  - Bibliotecas CDN (Chart.js, PDF.js, Mammoth.js, Google Fonts): Stale-While-Revalidate.
 *  - APIs nutricionais (Open Food Facts / USDA): sempre rede direta (sem cache obsoleto).
 */
const CACHE_NAME = 'nutritrack-pro-v112';

const APP_SHELL_ASSETS = [
  './',
  './index.html',
  './privacy.html',
  './style.css',
  './taco-db.js',
  './exercises-db.js',
  './data.js',
  './api.js',
  './parser.js',
  './assessment.js',
  './exercises.js',
  './gps-tracker.js',
  './run-stickers.js',
  './calisthenics.js',
  './cloud.js',
  './assistant.js',
  './social.js',
  './app.js',
  './manifest.json',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => Promise.allSettled(
        APP_SHELL_ASSETS.map((asset) =>
          cache.add(asset).catch((err) => {
            console.warn('[SW] Falha parcial ao pré-cachear asset:', asset, err);
          })
        )
      ))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  // Nunca intercepta chamadas às APIs de busca de alimentos online, Supabase nem vídeos MP4 (para preservar Range/206)
  if (
    url.hostname.includes('openfoodfacts.org') ||
    url.hostname.includes('nal.usda.gov') ||
    url.hostname.includes('supabase.co') ||
    url.pathname.toLowerCase().endsWith('.mp4')
  ) {
    return;
  }

  // Arquivos do próprio aplicativo (mesma origem): Network-First com revalidação forçada (evita cache antigo)
  if (url.origin === self.location.origin) {
    event.respondWith(
      fetch(req, { cache: 'no-cache' })
        .then((res) => {
          if (res && res.status === 200) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
          }
          return res;
        })
        .catch(() => caches.match(req, { ignoreSearch: true }).then((cached) => cached || caches.match('./index.html')))
    );
    return;
  }

  // Bibliotecas CDN (Leaflet, Chart.js, PDF.js, Mammoth, Fontes): Cache-First / Stale-While-Revalidate
  if (
    url.hostname.includes('unpkg.com') ||
    url.hostname.includes('cdn.jsdelivr.net') ||
    url.hostname.includes('fonts.googleapis.com') ||
    url.hostname.includes('fonts.gstatic.com')
  ) {
    event.respondWith(
      caches.match(req).then((cached) => {
        const networkFetch = fetch(req).then((res) => {
          if (res && res.status === 200) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
          }
          return res;
        }).catch(() => cached);
        return cached || networkFetch;
      })
    );
  }
});

// Clique em notificação de medicação (incluindo botão "✅ Já tomei")
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data || {};
  const action = event.action || 'open';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientsList) => {
      if (clientsList.length > 0) {
        const client = clientsList[0];
        client.focus();
        client.postMessage({
          type: 'MED_NOTIFICATION_ACTION',
          action,
          dose: data
        });
        return;
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow('./index.html');
      }
    })
  );
});
