// Only compiled shell files enter Cache Storage. The guide and user-initiated maps
// live in IndexedDB. Credentials, dynamic endpoints and navigation queries never enter a cache.
const PREFIX = "austingarrod-ontario-outdoors-";
const CACHE = PREFIX + VERSION;

async function digest(response) {
  const bytes = await response.clone().arrayBuffer();
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash, (v) => v.toString(16).padStart(2, "0")).join("");
}
async function install() {
  // Never mix versions or touch downloaded maps. Only reuse a response after
  // comparing its bytes with the new build, including files with stable URLs.
  const keys = (await caches.keys()).filter((key) => key.startsWith(PREFIX) && key !== CACHE);
  const previous = await Promise.all(keys.map((key) => caches.open(key)));
  const cache = await caches.open(CACHE);
  try {
    await saveFiles(cache, Object.entries(SHELL), previous);
  } catch (error) {
    await caches.delete(CACHE);
    throw error;
  }
  await self.skipWaiting();
}

async function saveFiles(cache, queue, previous = []) {
  const save = async () => {
    while (queue.length) {
      const [url, expected] = queue.shift();
      let response;
      for (const old of previous) {
        const candidate = await old.match(url);
        if (candidate?.ok && (await digest(candidate)) === expected) {
          response = candidate;
          break;
        }
      }
      if (!response) {
        response = await fetch(url, {
          cache: "no-store",
          redirect: "error",
          credentials: "omit",
          referrerPolicy: "no-referrer",
        });
        if (!response.ok || (await digest(response)) !== expected) {
          throw new Error("Incomplete field guide shell.");
        }
      }
      await cache.put(url, response);
    }
  };
  const results = await Promise.allSettled(Array.from({ length: 4 }, save));
  const failure = results.find((result) => result.status === "rejected");
  if (failure) throw failure.reason;
}

self.addEventListener("install", (event) => event.waitUntil(install()));
self.addEventListener("message", (event) => {
  if (event.data?.type !== "outdoors:installed-release" || !event.ports[0]) return;
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      const urls = new Set((await cache.keys()).map((request) => request.url));
      const missing = Object.entries(SHELL).filter(([path]) => !urls.has(self.location.origin + path));
      if (missing.length && event.data.repair === RELEASE) {
        // The browser may have evicted just one asset. Never clear the rest
        // of an active copy when a repair fails.
        try {
          await saveFiles(cache, missing);
        } catch {
          event.ports[0].postMessage(null);
          return;
        }
      } else if (missing.length) {
        event.ports[0].postMessage(null);
        return;
      }
      event.ports[0].postMessage(RELEASE);
    })(),
  );
});
self.addEventListener("activate", (event) =>
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys())
        if (key.startsWith(PREFIX) && key !== CACHE) await caches.delete(key);
      await self.clients.claim();
    })(),
  ),
);
self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET" || request.headers.has("range") || request.headers.has("authorization"))
    return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.mode === "navigate" && (url.pathname === APP || url.pathname === APP + "index.html")) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE);
        try {
          const live = await fetch(request);
          if (live.ok && !live.redirected && live.headers.get("content-type")?.includes("text/html"))
            return live;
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
