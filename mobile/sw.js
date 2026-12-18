const CACHE = 'bazaar-mobile-v16-static-only';
const SCOPE_URL = new URL(self.registration.scope);
const STATIC_PATHS = new Set([
  new URL('./', SCOPE_URL).pathname,
  new URL('./index.html', SCOPE_URL).pathname,
  new URL('./mobile.css', SCOPE_URL).pathname,
  new URL('./mobile.js', SCOPE_URL).pathname,
  new URL('./manifest.webmanifest', SCOPE_URL).pathname,
  new URL('./config.js', SCOPE_URL).pathname,
]);

function isCacheableStaticRequest(request) {
  if (request.method !== 'GET') return false;
  const url = new URL(request.url);
  return url.origin === SCOPE_URL.origin &&
    url.pathname.startsWith(SCOPE_URL.pathname) &&
    STATIC_PATHS.has(url.pathname);
}

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE)
      .then(cache => cache.addAll([
        './',
        './index.html',
        './mobile.css',
        './mobile.js',
        './manifest.webmanifest',
        './config.js',
      ]))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys
          .filter(key => key.startsWith('bazaar-mobile-') && key !== CACHE)
          .map(key => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (!isCacheableStaticRequest(request)) return;

  event.respondWith(
    fetch(request)
      .then(response => {
        if (response.ok && response.type === 'basic') {
          const copy = response.clone();
          event.waitUntil(caches.open(CACHE).then(cache => cache.put(request, copy)));
        }
        return response;
      })
      .catch(async () => {
        const cached = await caches.match(request, { ignoreSearch: true });
        if (cached) return cached;

        if (request.mode === 'navigate') {
          const appShell = await caches.match('./index.html');
          if (appShell) return appShell;
        }

        return Response.error();
      })
  );
});
