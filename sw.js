// TaoPocket service worker: real phone pop-up notifications for
// miner STOP/RESTART (Web Push), even when the site is closed.
self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});
self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

// Fetch handler (Chrome installability) — network-first, nothing
// cached: /api/* must always be fresh miner truth, and pages/assets
// always come from the network so deploys show immediately.
self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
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
