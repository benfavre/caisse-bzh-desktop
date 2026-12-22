// sw.js — Offline-first PWA Service Worker for https://app.caisse.bzh/
// Caches only static shell assets; never caches /__caisse/* relay calls.
const CACHE_NAME = "caisse-prism-web-v2.3.2";
const ASSETS = [
  "./",
  "./index.html",
  "./aot-app.css",
  "./prism-dom-style.js",
  "./app.js",
  "./web-bridge.js",
  "./prism-web-worker.js",
  "./caisse.json",
  "./register-heading.ttf",
  "./register-body.ttf",
  "./register-mono.ttf",
  "./icon.png",
  "./manifest.webmanifest",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("caisse-prism-web-") && k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/__caisse/")) return;

  // Keep the worker, bridge and renderer on one version. A runtime request
  // must never replace a single asset in the installed, complete shell.
  if (!ASSETS.some(asset => new URL(asset, self.registration.scope).pathname === url.pathname)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(url.pathname, { ignoreSearch: true });
    if (req.mode !== "navigate" && cached) return cached;
    try {
      const response = await fetch(req);
      return response.ok || !cached ? response : cached;
    } catch (error) {
      if (cached) return cached;
      throw error;
    }
  })());
});
