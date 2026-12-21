import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SW_SOURCE = readFileSync(join(import.meta.dir, "..", "public", "sw.js"), "utf8");

interface MockCache {
  store: Map<string, Response>;
  putCalls: Array<{ url: string; status: number }>;
  match(req: Request): Promise<Response | undefined>;
  put(req: Request, res: Response): Promise<void>;
  keys(): Promise<Request[]>;
  delete(req: Request): Promise<boolean>;
}

function createSwHarness(mockFetch: (req: Request) => Promise<Response>) {
  const cachesMap = new Map<string, MockCache>();
  const getOrCreateCache = (name: string): MockCache => {
    let c = cachesMap.get(name);
    if (!c) {
      const store = new Map<string, Response>();
      const putCalls: Array<{ url: string; status: number }> = [];
      c = {
        store,
        putCalls,
        async match(req: Request) {
          return store.get(req.url)?.clone();
        },
        async put(req: Request, res: Response) {
          if (res.status === 206) {
            throw new TypeError("Partial response (status code 206) is unsupported");
          }
          putCalls.push({ url: req.url, status: res.status });
          store.set(req.url, res.clone());
        },
        async keys() {
          return [...store.keys()].map((u) => new Request(u));
        },
        async delete(req: Request) {
          return store.delete(req.url);
        },
      };
      cachesMap.set(name, c);
    }
    return c;
  };

  const cachesApi = {
    async open(name: string) {
      return getOrCreateCache(name);
    },
    async keys() {
      return [...cachesMap.keys()];
    },
    async delete(name: string) {
      return cachesMap.delete(name);
    },
    async match(req: Request) {
      for (const c of cachesMap.values()) {
        const hit = await c.match(req);
        if (hit) return hit;
      }
      return undefined;
    },
  };

  let fetchHandler: ((event: { request: Request; respondWith: (p: Promise<Response>) => void }) => void) | null =
    null;

  const selfMock = {
    location: new URL("https://weather.cosm.kiwi/"),
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
    addEventListener(type: string, fn: unknown) {
      if (type === "fetch") {
        fetchHandler = fn as typeof fetchHandler;
      }
    },
  };

  // Evaluate sw.js against mocked ServiceWorkerGlobalScope
  const runner = new Function("self", "caches", "fetch", SW_SOURCE);
  runner(selfMock, cachesApi, mockFetch);

  function dispatchFetch(req: Request): { intercepted: boolean; responsePromise: Promise<Response> | null } {
    let responsePromise: Promise<Response> | null = null;
    fetchHandler?.({
      request: req,
      respondWith(p: Promise<Response>) {
        responsePromise = p;
      },
    });
    return { intercepted: responsePromise !== null, responsePromise };
  }

  return { dispatchFetch, cachesMap, getOrCreateCache };
}

describe("Service Worker (sw.js) guards and cache eviction", () => {
  test("never intercepts cross-origin @cosmkiwi/anz-address 206 Range requests", () => {
    const harness = createSwHarness(async () => new Response("partial", { status: 206 }));
    const req = new Request("https://cosm.kiwi/nz-address/data/numbers.bin", {
      headers: { Range: "bytes=0-1023" },
    });
    const { intercepted } = harness.dispatchFetch(req);
    expect(intercepted).toBe(false);
  });

  test("never intercepts same-origin Range requests or caches non-200 responses", async () => {
    const harness = createSwHarness(async (req) => {
      if (req.url.endsWith("f003.bin")) return new Response("not found", { status: 404 });
      return new Response("partial", { status: 206 });
    });

    const rangeReq = new Request("https://weather.cosm.kiwi/data/20261219T06Z/f006.bin", {
      headers: { Range: "bytes=0-63" },
    });
    expect(harness.dispatchFetch(rangeReq).intercepted).toBe(false);

    const notFoundReq = new Request("https://weather.cosm.kiwi/data/20261219T06Z/f003.bin");
    const res = await harness.dispatchFetch(notFoundReq).responsePromise!;
    expect(res.status).toBe(404);
    expect(harness.getOrCreateCache("nz-weather-frames-v2").putCalls).toHaveLength(0);
  });

  test("prunes old GFS runId keys from FRAME_CACHE when a new manifest.json arrives", async () => {
    const harness = createSwHarness(async () =>
      new Response(JSON.stringify({ runId: "20261219T12Z" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const frameCache = harness.getOrCreateCache("nz-weather-frames-v2");
    await frameCache.put(
      new Request("https://weather.cosm.kiwi/data/20261219T06Z/f000.bin"),
      new Response("old", { status: 200 }),
    );
    await frameCache.put(
      new Request("https://weather.cosm.kiwi/data/20261219T12Z/f000.bin"),
      new Response("new", { status: 200 }),
    );

    const manifestReq = new Request("https://weather.cosm.kiwi/data/manifest.json");
    const res = await harness.dispatchFetch(manifestReq).responsePromise!;
    expect(res.status).toBe(200);

    const remainingKeys = (await frameCache.keys()).map((r) => new URL(r.url).pathname);
    expect(remainingKeys).toEqual(["/data/20261219T12Z/f000.bin"]);
  });

  test("handles /nz-weather/ subpath manifest pruning and frame caching", async () => {
    const harness = createSwHarness(async () =>
      new Response(JSON.stringify({ runId: "20261219T12Z" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const frameCache = harness.getOrCreateCache("nz-weather-frames-v2");
    await frameCache.put(
      new Request("https://weather.cosm.kiwi/nz-weather/data/20261219T06Z/f000.bin"),
      new Response("old", { status: 200 }),
    );
    await frameCache.put(
      new Request("https://weather.cosm.kiwi/nz-weather/data/20261219T12Z/f000.bin"),
      new Response("new", { status: 200 }),
    );

    const manifestReq = new Request("https://weather.cosm.kiwi/nz-weather/data/manifest.json");
    const res = await harness.dispatchFetch(manifestReq).responsePromise!;
    expect(res.status).toBe(200);

    const remainingKeys = (await frameCache.keys()).map((r) => new URL(r.url).pathname);
    expect(remainingKeys).toEqual(["/nz-weather/data/20261219T12Z/f000.bin"]);
  });

  test("returns a valid 503 Response on offline miss (never undefined)", async () => {
    const harness = createSwHarness(async () => {
      throw new TypeError("Failed to fetch (offline)");
    });

    const manifestRes = await harness.dispatchFetch(
      new Request("https://weather.cosm.kiwi/data/manifest.json"),
    ).responsePromise!;
    expect(manifestRes).toBeInstanceOf(Response);
    expect(manifestRes.status).toBe(503);

    const frameRes = await harness.dispatchFetch(
      new Request("https://weather.cosm.kiwi/data/20261219T12Z/f006.bin"),
    ).responsePromise!;
    expect(frameRes).toBeInstanceOf(Response);
    expect(frameRes.status).toBe(503);
  });

  test("uses network-first for HTML navigations, falls back to cache only on network error (not 404)", async () => {
    let mode: "fresh" | "offline" | "not_found" = "fresh";
    const harness = createSwHarness(async () => {
      if (mode === "offline") throw new TypeError("Failed to fetch (offline)");
      if (mode === "not_found") return new Response("Not Found", { status: 404 });
      return new Response("<html>v2-deploy</html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      });
    });

    const shellCache = harness.getOrCreateCache("nz-weather-shell-v2");
    const navUrl = "https://weather.cosm.kiwi/nz-weather/";
    await shellCache.put(
      new Request(navUrl),
      new Response("<html>v1-cached</html>", { status: 200 }),
    );

    // 1. Online: serves fresh v2 HTML instead of stale v1 cache
    const freshRes = await harness.dispatchFetch(
      new Request(navUrl, { headers: { Accept: "text/html" } }),
    ).responsePromise!;
    expect(freshRes.status).toBe(200);
    expect(await freshRes.text()).toBe("<html>v2-deploy</html>");

    // 2. Offline network failure: falls back cleanly to cached v2 HTML
    mode = "offline";
    const offlineRes = await harness.dispatchFetch(
      new Request(navUrl, { headers: { Accept: "text/html" } }),
    ).responsePromise!;
    expect(offlineRes.status).toBe(200);
    expect(await offlineRes.text()).toBe("<html>v2-deploy</html>");

    // 3. HTTP 404: returns 404 directly (does NOT serve stale cached HTML)
    mode = "not_found";
    const missingRes = await harness.dispatchFetch(
      new Request(navUrl, { headers: { Accept: "text/html" } }),
    ).responsePromise!;
    expect(missingRes.status).toBe(404);
  });
});
