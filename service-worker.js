// @ts-nocheck -- existing strict-lint exception, tracked in #54
// Stamped by `pnpm sw:stamp` from the contents of every precached file, so any
// change to the app changes this file byte-for-byte and browsers install an update.
const VERSION = 'afafb3a88031';
const CACHE_PREFIX = `chess-domination-${self.registration.scope}-`;
const CACHE_NAME = `${CACHE_PREFIX}${VERSION}`;

const FILES_TO_CACHE = [
  './scripts/chessboard-element.bundled.js',
  './scripts/findIssues.js',
  './scripts/highlighter.js',
  './scripts/main.js',
  './scripts/pwa.js',
  './scripts/share.js',
  './scripts/solver.js',
  './scripts/utils.js',
  './scripts/storage.js',
  './manifest.json',
  './favicons/icon.svg',
  './favicons/favicon.ico',
  './favicons/browserconfig.xml',
  './favicons/maskable-192x192.png',
  './favicons/maskable-512x512.png',
  './favicons/apple-touch-icon.png',
  './favicons/favicon-16x16.png',
  './favicons/favicon-32x32.png',
  './favicons/android-chrome-192x192.png',
  './favicons/android-chrome-512x512.png',
  './favicons/mstile-150x150.png',
  './favicons/large.png',
  './sounds/beeps.mp3',
  './sounds/click1.mp3',
  './sounds/click2.mp3',
  './sounds/click3.mp3',
  './sounds/click4.mp3',
  './sounds/click5.mp3',
  './sounds/click6.mp3',
  './sounds/click7.mp3',
  './style/global.css',
  './img/pieces/wB.webp',
  './img/pieces/wK.webp',
  './img/pieces/wN.webp',
  './img/pieces/wP.webp',
  './img/pieces/wQ.webp',
  './img/pieces/wR.webp',
  './img/rosette.webp',
  './index.html'
];

const assetURLs = new Set(FILES_TO_CACHE.map(path => new URL(path, self.registration.scope).href));
const indexURL = new URL('./index.html', self.registration.scope).href;

self.addEventListener('install', event => {
  // No skipWaiting here: the page decides when the new version takes over, so an
  // update never swaps files out from under a game in progress.
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    // Bypass the HTTP cache so a new version never precaches stale files.
    await cache.addAll(FILES_TO_CACHE.map(path => new Request(path, { cache: 'reload' })));
  })());
});

self.addEventListener('message', event => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names
      .filter(name => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME)
      .map(name => caches.delete(name)));
    // Turn off any navigation preload left enabled by an older worker.
    await self.registration.navigationPreload?.disable();
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  // The shared ad loader (ihtfy.com/ads/) can share this origin; it always goes to the network.
  if (url.pathname.startsWith('/ads/')) return;

  const pageURL = url.origin + url.pathname;
  const isAppNavigation = event.request.mode === 'navigate'
    && (pageURL === self.registration.scope || pageURL === indexURL);
  // Versioned precache: HTML and assets only change together with a new service worker.
  const assetURL = new URL(url.pathname, url.origin).href;
  if (!isAppNavigation && !assetURLs.has(assetURL)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    return await cache.match(isAppNavigation ? indexURL : assetURL) || fetch(event.request);
  })());
});
