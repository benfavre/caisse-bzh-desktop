const cache = "caisse-tablet-2.3.0";
const assets = ["./", "service.css", "service.js", "manifest.webmanifest", "icon.png"];
self.addEventListener("install", event => event.waitUntil(
  caches.open(cache).then(store => store.addAll(assets)).then(() => self.skipWaiting())
));
self.addEventListener("activate", event => event.waitUntil(
  caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith("caisse-tablet-") && k !== cache)
    .map(k => caches.delete(k)))).then(() => self.clients.claim())
));
self.addEventListener("fetch", event => {
  const req = event.request;
  if (req.method !== "GET" || !assets.some(x => new URL(x, self.registration.scope).href === req.url)) return;
  event.respondWith(caches.open(cache).then(async store => await store.match(req) || fetch(req)));
});
