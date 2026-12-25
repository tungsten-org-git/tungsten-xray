// Tungsten X-Ray service worker: offline app shell.
const CACHE_VERSION = 'tungsten-xray-v1.0.1';
const APP_SHELL = [
  './',
  './index.html',
  './manifest.json',
  './css/tokens.css',
  './css/base.css',
  './css/shell.css',
  './css/components.css',
  './css/style.css',
  './js/app.js',
  './js/backup.js',
  './js/bitcoin.js',
  './js/clipboard.js',
  './js/config.js',
  './js/copy-anywhere.js',
  './js/demo-reports.js',
  './js/dom.js',
  './js/evm.js',
  './js/lookups.js',
  './js/monero.js',
  './js/navigation.js',
  './js/pro-gate.js',
  './js/pro-modal.js',
  './js/rpc.js',
  './js/samples.js',
  './js/scanner-format.js',
  './js/scanner-report.js',
  './js/scanner-view.js',
  './js/share-card.js',
  './js/shell.js',
  './js/solana.js',
  './js/state.js',
  './js/summary.js',
  './js/token-flow.js',
  './js/token-search.js',
  './js/tokens.js',
  './js/tron.js',
  './js/ui.js',
  './js/utils.js',
  './js/views.js',
  './js/wallets.js',
  './assets/scanner.js',
  './icons/favicon.svg',
  './icons/icon.svg',
  './js/metrics.js',
  './js/install.js',
  './js/scan-store.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE_VERSION).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((response) => {
        if (response && response.ok) {
          const copy = response.clone();
          caches.open(CACHE_VERSION).then((cache) => cache.put(request, copy));
        }
        return response;
      }).catch(() => caches.match('./index.html'));
    })
  );
});
