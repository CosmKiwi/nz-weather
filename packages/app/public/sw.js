const SHELL_CACHE = "nz-weather-shell-v2";
const FRAME_CACHE = "nz-weather-frames-v2";

// Matches only our own weather manifest & binary frames (works at both / and /nz-weather/, across all regions)
const WEATHER_MANIFEST_RE = /^(?:\/nz-weather)?\/data\/(?:(?:nz|au-east|au-west|sw-pacific|oceania)\/)?manifest\.json$/;
const WEATHER_FRAME_RE = /^(?:\/nz-weather)?\/data\/(?:(?:nz|au-east|au-west|sw-pacific|oceania)\/)?[0-9]{8}T[0-9]{2}Z\/(?:f[0-9]{3}|run)\.bin$/;

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k !== SHELL_CACHE && k !== FRAME_CACHE)
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

async function pruneOldRuns(activeRunId) {
  if (typeof activeRunId !== "string" || !/^[0-9]{8}T[0-9]{2}Z$/.test(activeRunId)) return;
  const keepSegment = `/${activeRunId}/`;
  const cache = await caches.open(FRAME_CACHE);
  const requests = await cache.keys();
  await Promise.all(
    requests
      .filter((r) => !new URL(r.url).pathname.includes(keepSegment))
      .map((r) => cache.delete(r)),
  );
}

function offlineResponse(isJson) {
  return new Response(
    isJson ? JSON.stringify({ error: "Offline and resource not cached" }) : "Offline",
    {
      status: 503,
      headers: {
        "Content-Type": isJson ? "application/json; charset=utf-8" : "text/plain; charset=utf-8",
      },
    },
  );
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  // Never intercept HTTP Range requests (e.g., partial binary reads)
  if (req.headers.has("Range")) return;

  const url = new URL(req.url);

  // Strictly scope to same-origin requests so cross-origin @cosmkiwi/anz-address
  // requests (e.g. https://cosm.kiwi/nz-address/data/*.bin) are never touched.
  if (url.origin !== self.location.origin) return;

  // 1. Network-first for weather manifest.json + prune stale GFS run caches
  if (WEATHER_MANIFEST_RE.test(url.pathname)) {
    event.respondWith(
      fetch(req)
        .then(async (res) => {
          if (res.status === 200) {
            const forCache = res.clone();
            const forPrune = res.clone();
            const cache = await caches.open(SHELL_CACHE);
            await cache.put(req, forCache);
            try {
              const manifest = await forPrune.json();
              if (manifest && typeof manifest.runId === "string") {
                await pruneOldRuns(manifest.runId);
              }
            } catch {
              // Ignore malformed JSON during prune
            }
          }
          return res;
        })
        .catch(async () => (await caches.match(req)) ?? offlineResponse(true)),
    );
    return;
  }

  // 2. Cache-first for immutable CWX1 weather frames (only status === 200)
  if (WEATHER_FRAME_RE.test(url.pathname)) {
    event.respondWith(
      caches.open(FRAME_CACHE).then(async (cache) => {
        const hit = await cache.match(req);
        if (hit) return hit;
        try {
          const res = await fetch(req);
          if (res.status === 200) {
            await cache.put(req, res.clone());
          }
          return res;
        } catch {
          return offlineResponse(false);
        }
      }),
    );
    return;
  }

  // 3. Network-first for HTML document navigations so deploys never serve stale index.html
  // pointing at removed hashed JS/WASM assets. Fall back to SHELL_CACHE only on network error
  // (never on HTTP 404).
  const accept = req.headers.get("Accept") || "";
  const isNavigation =
    req.mode === "navigate" ||
    accept.includes("text/html") ||
    url.pathname === "/" ||
    url.pathname === "/nz-weather/" ||
    url.pathname.endsWith("/index.html");

  if (isNavigation) {
    event.respondWith(
      fetch(req)
        .then(async (res) => {
          if (res.status === 200) {
            const cache = await caches.open(SHELL_CACHE);
            await cache.put(req, res.clone());
          }
          return res;
        })
        .catch(async () => {
          const cache = await caches.open(SHELL_CACHE);
          return (await cache.match(req)) ?? offlineResponse(false);
        }),
    );
    return;
  }

  // 4. Cache-first for hashed static JS/CSS/WASM assets (leaving existing hashed assets intact for open tabs)
  event.respondWith(
    caches.open(SHELL_CACHE).then(async (cache) => {
      const hit = await cache.match(req);
      if (hit) return hit;
      try {
        const res = await fetch(req);
        if (res.status === 200) {
          await cache.put(req, res.clone());
        }
        return res;
      } catch {
        return offlineResponse(false);
      }
    }),
  );
});
