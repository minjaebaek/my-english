const VERSION = "1.1.0";
const scope = self.registration.scope;
const prefix = `my-english-shell:${scope}:`;
const cacheName = prefix + VERSION;
const appURL = new URL("./index.html", scope).href;
const assets = [
  "./index.html", "./manifest.json", "./css/style.css",
  "./js/app.js", "./js/storage.js", "./js/study.js", "./js/review.js",
  "./js/manager.js", "./js/backup.js", "./js/pwa.js", "./js/xlsx.js",
  "./icons/icon-192.png", "./icons/icon-512.png", "./icons/icon-maskable.png",
].map(path => new URL(path, scope).href);
const assetURLs = new Set(assets);

self.addEventListener("install", event => {
  event.waitUntil(caches.open(cacheName).then(cache =>
    cache.addAll(assets.map(url => new Request(url, { cache: "reload" })))));
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(name => name.startsWith(prefix) && name !== cacheName)
      .map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener("message", event => {
  if (event.data?.type === "ACTIVATE_UPDATE") event.waitUntil(self.skipWaiting());
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET" || !request.url.startsWith(scope)) return;
  const url = new URL(request.url);
  const isAppNavigation = request.mode === "navigate" && (url.pathname === new URL(scope).pathname || url.pathname === new URL(appURL).pathname);
  if (!isAppNavigation && !assetURLs.has(request.url)) return;
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    return await cache.match(isAppNavigation ? appURL : request) ?? fetch(request);
  })());
});
