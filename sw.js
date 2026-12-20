const CACHE_NAME = 'pourfect-v15';
const SCOPE_PATH = new URL(self.registration.scope).pathname.replace(/\/+$/, '');
const scoped = (relPath) => `${SCOPE_PATH}/${relPath.replace(/^\/+/, '')}`;
const INDEX_URL = scoped('index.html');
const ROOT_URL = `${SCOPE_PATH}/`;
const ASSETS_PREFIX = scoped('assets/');

const CORE_ASSETS = [
  ROOT_URL,
  INDEX_URL,
  scoped('privacy.html'),
  scoped('manifest.webmanifest'),
  scoped('app-icon.png'),
  scoped('app-icon-192.png'),
  scoped('home-art.jpg'),
  scoped('stage-bg.jpg'),
  scoped('stage-banaras.jpg'),
  scoped('stage-jaipur.jpg'),
  scoped('stage-shimla.jpg'),
  scoped('stage-darjeeling.jpg'),
  scoped('stage-goa.jpg'),
  scoped('stage-kerala.jpg'),
  scoped('stage-kashmir.jpg'),
];

function isViteDevPath(pathname) {
  return (
    pathname.startsWith('/@vite/') ||
    pathname.startsWith('/@react-refresh') ||
    pathname.startsWith('/@id/') ||
    pathname.startsWith('/@fs/') ||
    pathname.startsWith('/src/') ||
    pathname.startsWith('/node_modules/')
  );
}

async function selfCleanDevServiceWorker() {
  try {
    const keys = await caches.keys();
    await Promise.all(keys.map((k) => caches.delete(k)));
  } catch {
    // ignore
  }
  try {
    await self.registration.unregister();
  } catch {
    // ignore
  }
}

async function precacheShellAndAssets(cache) {
  // Never swallow index.html or core JS/CSS bundle failures during install — aborting preserves the existing working offline cache!
  const probe = await fetch(INDEX_URL, { cache: 'no-store' });
  if (!probe || !probe.ok) {
    throw new Error(`Failed to fetch ${INDEX_URL} during SW install`);
  }
  const html = await probe.clone().text();
  // Never precache or stay registered against a Vite dev server (/src/main.tsx)!
  if (html.includes('/src/main.tsx') || html.includes('/@vite/client')) {
    await selfCleanDevServiceWorker();
    return;
  }
  await cache.put(INDEX_URL, probe);
  const assetMatches =
    html.match(/(?:\/[A-Za-z0-9._-]+)*\/assets\/[A-Za-z0-9._-]+\.(?:js|css|woff2?|svg|png|jpg|jpeg|webp)/g) ||
    [];
  const uniqueAssets = Array.from(new Set(assetMatches));
  await Promise.all(uniqueAssets.map((url) => cache.add(url)));

  // Optional heavy stage images use allSettled so a single slow image doesn't block shell updates
  await Promise.allSettled(
    CORE_ASSETS.filter((url) => url !== INDEX_URL).map((url) => cache.add(url))
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => precacheShellAndAssets(cache)));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;

  // Never intercept cross-origin requests (e.g., Google Fonts) so offline fetches never resolve undefined
  const reqUrl = new URL(event.request.url);
  if (reqUrl.origin !== self.location.origin) return;

  // Hard bypass for Vite dev server URLs: never cache or serve stale /src/* or /@vite/* modules!
  if (isViteDevPath(reqUrl.pathname)) {
    event.waitUntil(selfCleanDevServiceWorker());
    return;
  }

  // Network-first for HTML navigations; never cache Vite dev HTML, and normalize prod key to INDEX_URL
  if (event.request.mode === 'navigate') {
    const cacheKey =
      reqUrl.pathname === ROOT_URL ||
      reqUrl.pathname === SCOPE_PATH ||
      reqUrl.pathname === INDEX_URL
        ? INDEX_URL
        : reqUrl.pathname;
    event.respondWith(
      fetch(event.request)
        .then((res) => {
          if (res && res.status === 200 && res.type === 'basic') {
            const copy = res.clone();
            event.waitUntil(
              copy
                .clone()
                .text()
                .then((html) => {
                  if (html.includes('/src/main.tsx') || html.includes('/@vite/client')) {
                    return selfCleanDevServiceWorker();
                  }
                  return caches.open(CACHE_NAME).then((cache) => cache.put(cacheKey, copy));
                })
                .catch(() => {})
            );
          }
          return res;
        })
        .catch(() =>
          caches
            .match(cacheKey)
            .then((c) => c || caches.match(INDEX_URL))
            .then((c) => c || caches.match(ROOT_URL))
            .then((c) => c || new Response('Offline', { status: 503 }))
        )
    );
    return;
  }

  const isImmutableAsset =
    reqUrl.pathname.startsWith(ASSETS_PREFIX) ||
    /\.(?:jpg|jpeg|png|webp|woff2?)$/i.test(reqUrl.pathname);

  // Cache-first for immutable hashed bundles & static stage artwork (saves ~3.6 MB background re-fetches every visit!)
  if (isImmutableAsset) {
    event.respondWith(
      caches.match(event.request).then((cached) => {
        if (cached) return cached;
        return fetch(event.request)
          .then((res) => {
            if (res && res.status === 200 && res.type === 'basic') {
              const copy = res.clone();
              // Isolate cache.put errors so quota issues NEVER turn a valid 200 OK response into 503!
              event.waitUntil(
                caches
                  .open(CACHE_NAME)
                  .then((cache) => cache.put(event.request, copy))
                  .catch(() => {})
              );
            }
            return res;
          })
          .catch(() => new Response('', { status: 503 }));
      })
    );
    return;
  }

  // Stale-while-revalidate for lightweight mutable prod files (manifest, etc.)
  const revalidatePromise = fetch(event.request)
    .then((res) => {
      if (res && res.status === 200 && res.type === 'basic') {
        const copy = res.clone();
        event.waitUntil(
          caches
            .open(CACHE_NAME)
            .then((cache) => cache.put(event.request, copy))
            .catch(() => {})
        );
      }
      return res;
    })
    .catch(() => null);

  event.waitUntil(revalidatePromise);

  event.respondWith(
    caches.match(event.request).then((cached) => {
      if (cached) return cached;
      return revalidatePromise.then((res) => res || new Response('', { status: 503 }));
    })
  );
});
