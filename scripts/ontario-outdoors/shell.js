// Only compiled shell files enter Cache Storage. The guide and user-initiated maps
// live in IndexedDB. Credentials, dynamic endpoints and navigation queries never enter a cache.
const PREFIX = "austingarrod-ontario-outdoors-";
const CACHE = PREFIX + VERSION;

async function digest(response) {
  const bytes = await response.clone().arrayBuffer();
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash, (v) => v.toString(16).padStart(2, "0")).join("");
}
self.addEventListener("install", (event) =>
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      for (const [url, expected] of Object.entries(SHELL)) {
        const response = await fetch(url, {
          cache: "no-store",
          redirect: "error",
          credentials: "omit",
          referrerPolicy: "no-referrer",
        });
        if (!response.ok || (await digest(response)) !== expected) throw new Error("Incomplete field guide shell.");
        await cache.put(url, response);
      }
      await self.skipWaiting();
    })(),
  ),
);
self.addEventListener("activate", (event) =>
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key.startsWith(PREFIX) && key !== CACHE) await caches.delete(key);
      await self.clients.claim();
    })(),
  ),
);
self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET" || request.headers.has("range") || request.headers.has("authorization")) return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.mode === "navigate" && (url.pathname === APP || url.pathname === APP + "index.html")) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE);
        try {
          const live = await fetch(request);
          if (live.ok && !live.redirected && live.headers.get("content-type")?.includes("text/html")) return live;
        } catch {
          /* A stored, verified page can still load the guide. */
        }
        return (await cache.match(APP)) || Response.error();
      })(),
    );
    return;
  }
  if (url.search || url.pathname === APP || !Object.hasOwn(SHELL, url.pathname)) return;
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      return (await cache.match(url.pathname)) || fetch(request);
    })(),
  );
});
