// TaoPocket service worker: real phone pop-up notifications for
// miner STOP/RESTART (Web Push), even when the site is closed.
const OFFLINE_CACHE = "taopocket-offline-v3";
const OFFLINE_URL = "/offline.html";

self.addEventListener("install", (event) => {
  // Cache only the offline fallback page. Miner data is never cached.
  event.waitUntil((async () => {
    try {
      const cache = await caches.open(OFFLINE_CACHE);
      await cache.add(OFFLINE_URL);
    } catch { /* offline page is polish; install must not fail */ }
    await self.skipWaiting();
  })());
});
self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== OFFLINE_CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

// Fetch handler (Chrome installability) — network-first, nothing
// cached except the offline page: /api/* must always be fresh miner
// truth, and pages/assets always come from the network so deploys
// show immediately. Only a failed page navigation falls back to
// the honest offline page — stale miner data is never served.
self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  if (event.request.mode === "navigate") {
    event.respondWith((async () => {
      try {
        return await fetch(event.request);
      } catch {
        const cache = await caches.open(OFFLINE_CACHE);
        const offline = await cache.match(OFFLINE_URL);
        return offline || new Response(
          "You're offline — TaoPocket needs a connection for live miner data.",
          { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } }
        );
      }
    })());
    return;
  }
  event.respondWith(fetch(event.request));
});

self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = {}; }
  const title = data.title || "TaoPocket — miner update";
  const options = {
    body: data.body || "Miner state changed. Open TaoPocket to check.",
    icon: data.icon || "/assets/taopocket-logo.jpg",
    badge: data.badge || "/assets/taopocket-logo.jpg",
    tag: data.tag || "taopocket-miner",
    renotify: true,
    vibrate: [120, 60, 120],
    data: { url: data.url || "/" },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || "/";
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
      if (new URL(client.url).origin === self.location.origin && "focus" in client) {
        return client.focus();
      }
    }
    return self.clients.openWindow(target);
  })());
});

// Browser rotated the subscription: resubscribe with the same key
// and re-register with the server so pop-ups keep arriving.
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil((async () => {
    try {
      const key = event.oldSubscription?.options?.applicationServerKey;
      const sub = event.newSubscription ||
        await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      await fetch("/api/push", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", "x-taopocket-control": "1" },
        body: JSON.stringify({ action: "subscribe", subscription: sub.toJSON() }),
      });
    } catch { /* site re-subscribes on next visit */ }
  })());
});
