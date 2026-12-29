import { describe, expect, test } from "bun:test";
import { gzipSync } from "node:zlib";
import {
  AU_EAST_REGION,
  encodeCWX1,
  EXTENDED_VARIABLES,
  NZ_REGION,
  STANDARD_VARIABLES,
  type WeatherManifest,
} from "@cosmkiwi/nz-weather";
import worker, {
  CRON_STATUS_KEY,
  dispatchGfsIngest,
  type R2BucketLike,
  type R2ObjectLike,
  type R2ObjectMetaLike,
} from "../src/index.ts";

interface MockEntry {
  data: Uint8Array;
  contentType?: string;
  contentEncoding?: string;
}

function makeMockBucket(objects: Record<string, MockEntry>): R2BucketLike & {
  getCalls: string[];
  headCalls: string[];
} {
  const getCalls: string[] = [];
  const headCalls: string[] = [];
  return {
    getCalls,
    headCalls,
    async head(key: string): Promise<R2ObjectMetaLike | null> {
      headCalls.push(key);
      const hit = objects[key];
      if (!hit) return null;
      return {
        key,
        size: hit.data.byteLength,
        etag: `"mock-${key}"`,
        httpMetadata: {
          contentType: hit.contentType,
          contentEncoding: hit.contentEncoding,
        },
      };
    },
    async get(key: string): Promise<R2ObjectLike | null> {
      getCalls.push(key);
      const hit = objects[key];
      if (!hit) return null;
      return {
        key,
        size: hit.data.byteLength,
        etag: `"mock-${key}"`,
        httpMetadata: {
          contentType: hit.contentType,
          contentEncoding: hit.contentEncoding,
        },
        body: null,
        async arrayBuffer(): Promise<ArrayBuffer> {
          return hit.data.slice().buffer as ArrayBuffer;
        },
        async text() {
          return new TextDecoder().decode(hit.data);
        },
      };
    },
    async put(key: string, value: string | ArrayBuffer | Uint8Array, options) {
      const bytes =
        typeof value === "string"
          ? new TextEncoder().encode(value)
          : value instanceof Uint8Array
            ? value
            : new Uint8Array(value);
      objects[key] = {
        data: bytes,
        contentType: options?.httpMetadata?.contentType,
      };
    },
  };
}

function createTestEnv(opts: {
  useGzip?: boolean;
  expiresAt?: string;
  includeF003?: boolean;
  contentEncodingOverride?: string;
} = {}) {
  const {
    useGzip = true,
    expiresAt = "2099-01-01T00:00:00Z",
    includeF003 = false,
    contentEncodingOverride,
  } = opts;
  const { width, height } = NZ_REGION.grid;
  const n = width * height;
  const prmsl = new Float32Array(n).fill(1012.4);
  const u10 = new Float32Array(n).fill(5.0);
  const v10 = new Float32Array(n).fill(-8.0);
  const apcp6 = new Float32Array(n).fill(2.5);
  const apcp3 = new Float32Array(n).fill(1.7);

  const rawFrame6 = encodeCWX1({
    width,
    height,
    forecastHour: 6,
    validEpochSec: 1797660000n,
    prmsl,
    u10,
    v10,
    apcp: apcp6,
  });
  const storedFrame6 = useGzip ? new Uint8Array(gzipSync(rawFrame6)) : rawFrame6;

  const rawFrame3 = encodeCWX1({
    width,
    height,
    forecastHour: 3,
    validEpochSec: 1797649200n,
    prmsl,
    u10,
    v10,
    apcp: apcp3,
  });
  const storedFrame3 = useGzip ? new Uint8Array(gzipSync(rawFrame3)) : rawFrame3;

  const frames = [
    ...(includeF003
      ? [
          {
            hour: 3,
            validAt: "2026-12-19T03:00:00Z",
            path: "20261219T00Z/f003.bin",
            sourceObjectKey: "gfs.20261219/00/atmos/gfs.t00z.pgrb2.0p25.f003",
            bytes: rawFrame3.byteLength,
            sha256: "test3",
            wireBytes: storedFrame3.byteLength,
            contentEncoding: (useGzip ? "gzip" : "identity") as "gzip" | "identity",
          },
        ]
      : []),
    {
      hour: 6,
      validAt: "2026-12-19T06:00:00Z",
      path: "20261219T00Z/f006.bin",
      sourceObjectKey: "gfs.20261219/00/atmos/gfs.t00z.pgrb2.0p25.f006",
      bytes: rawFrame6.byteLength,
      sha256: "test6",
      wireBytes: storedFrame6.byteLength,
      contentEncoding: (useGzip ? "gzip" : "identity") as "gzip" | "identity",
    },
  ];

  const manifest: WeatherManifest = {
    schemaVersion: "1.0",
    region: "NZ",
    source: {
      model: "NOAA GFS 0.25deg",
      provider: "NOAA/NCEP",
      bucket: "noaa-gfs-bdp-pds",
      license: "Public Domain",
      resolutionDeg: 0.25,
      disclaimer: "Test model grid",
    },
    processing: {
      packerVersion: "0.1.0",
      sourceFormat: "GRIB2",
      rowOrderTransform: "north-to-south-to-south-to-north",
      longitudeTransform: NZ_REGION.longitudeTransform,
      precipitationNormalization: "3-hour-incremental",
      sourceObjectPrefix: "gfs.20261219/00/atmos/",
    },
    runId: "20261219T00Z",
    issuedAt: "2026-12-19T00:00:00Z",
    updatedAt: "2026-12-19T04:00:00Z",
    expiresAt,
    cadenceHours: 3,
    precipBucketHours: 3,
    grid: NZ_REGION.grid,
    variables: STANDARD_VARIABLES,
    artifactPrefix: "20261219T00Z",
    frames,
    bundle: null,
  };

  const objects: Record<string, MockEntry> = {
    "data/manifest.json": {
      data: new TextEncoder().encode(JSON.stringify(manifest)),
      contentType: "application/json",
    },
    "data/20261219T00Z/f006.bin": {
      data: storedFrame6,
      contentType: "application/octet-stream",
      contentEncoding: contentEncodingOverride ?? (useGzip ? "gzip" : undefined),
    },
  };
  if (includeF003) {
    objects["data/20261219T00Z/f003.bin"] = {
      data: storedFrame3,
      contentType: "application/octet-stream",
      contentEncoding: contentEncodingOverride ?? (useGzip ? "gzip" : undefined),
    };
  }

  const bucket = makeMockBucket(objects);
  return { WEATHER_BUCKET: bucket, storedFrameSize: storedFrame6.byteLength };
}

describe("nz-weather Cloudflare Worker", () => {
  test("serves /data/manifest.json with short cache and CORS", async () => {
    const env = createTestEnv();
    const res = await worker.fetch(new Request("https://example.com/data/manifest.json"), env);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toContain("max-age=60");
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
    const body = (await res.json()) as WeatherManifest;
    expect(body.runId).toBe("20261219T00Z");
  });

  test("handles HEAD /data/{runId}/f006.bin via bucket.head() without streaming body", async () => {
    const env = createTestEnv();
    const res = await worker.fetch(
      new Request("https://example.com/data/20261219T00Z/f006.bin", { method: "HEAD" }),
      env,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toContain("immutable");
    expect(res.headers.get("Content-Encoding")).toBe("gzip");
    expect(res.headers.get("Content-Length")).toBe(String(env.storedFrameSize));
    expect(env.WEATHER_BUCKET.headCalls).toEqual(["data/20261219T00Z/f006.bin"]);
    expect(env.WEATHER_BUCKET.getCalls).toHaveLength(0);
    expect((await res.arrayBuffer()).byteLength).toBe(0);
  });

  test("rejects path traversal and control chars in /data/* with 400 and zero R2 calls", async () => {
    const env = createTestEnv();
    for (const badUrl of [
      "https://example.com/data/..%2Fsecret.json",
      "https://example.com/data/20261219T00Z/%00bad.bin",
      "https://example.com/data/20261219T00Z/foo%5Cbar.bin",
    ]) {
      const res = await worker.fetch(new Request(badUrl), env);
      expect(res.status).toBe(400);
    }
    expect(env.WEATHER_BUCKET.getCalls).toHaveLength(0);
    expect(env.WEATHER_BUCKET.headCalls).toHaveLength(0);
  });

  test("GET /api/point rejects missing or blank lat/lon with 400 and zero R2 calls", async () => {
    const env = createTestEnv();
    for (const badUrl of [
      "https://example.com/api/point",
      "https://example.com/api/point?lat=&lon=174.78",
      "https://example.com/api/point?lat=-41.29",
      "https://example.com/api/point?lat=-41.29&lon=174.78&hour=",
    ]) {
      const res = await worker.fetch(new Request(badUrl), env);
      expect(res.status).toBe(400);
    }
    expect(env.WEATHER_BUCKET.getCalls).toHaveLength(0);
  });

  test("GET /api/point decompresses live gzip R2 frame, computes 6-hr rolling precip (f003+f006), and handles antimeridian", async () => {
    const env = createTestEnv({ includeF003: true });
    const res = await worker.fetch(
      new Request("https://example.com/api/point?lat=-43.95&lon=-176.55&hour=6"),
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      estimate: { prmslHpa: number; rain3HrMm: number; rain6HrMm: number; windKnots: number };
      stale: boolean;
    };
    expect(body.stale).toBe(false);
    expect(body.estimate.prmslHpa).toBeCloseTo(1012.4, 1);
    expect(body.estimate.rain3HrMm).toBeCloseTo(2.5, 1);
    expect(body.estimate.rain6HrMm).toBeCloseTo(4.2, 1); // 1.7 (f003) + 2.5 (f006)
    expect(body.estimate.windKnots).toBeGreaterThan(15);
  });

  test("GET /api/point covers out-of-bounds (0,0), expired manifest (stale:true), missing manifest (503), and br error", async () => {
    // Out-of-bounds (0, 0) -> 400
    const oobRes = await worker.fetch(
      new Request("https://example.com/api/point?lat=0&lon=0&hour=6"),
      createTestEnv(),
    );
    expect(oobRes.status).toBe(400);

    // Expired manifest -> stale: true
    const staleRes = await worker.fetch(
      new Request("https://example.com/api/point?lat=-41.29&lon=174.78&hour=6"),
      createTestEnv({ expiresAt: "2020-01-01T00:00:00Z" }),
    );
    expect(staleRes.status).toBe(200);
    expect(((await staleRes.json()) as { stale: boolean }).stale).toBe(true);

    // Missing manifest -> 503
    const emptyEnv = { WEATHER_BUCKET: makeMockBucket({}) };
    const missRes = await worker.fetch(
      new Request("https://example.com/api/point?lat=-41.29&lon=174.78&hour=6"),
      emptyEnv,
    );
    expect(missRes.status).toBe(503);

    // Unsupported Brotli R2 object throws explicit guidance error
    const brEnv = createTestEnv({ useGzip: false, contentEncodingOverride: "br" });
    await expect(
      worker.fetch(new Request("https://example.com/api/point?lat=-41.29&lon=174.78&hour=6"), brEnv),
    ).rejects.toThrow(/contentEncoding='br'/);
  });

  test("POST /mcp handles initialize, tools/list, nz_weather_manifest, nz_weather_point_forecast, invalid JSON, and unknown tool", async () => {
    const env = createTestEnv();

    // initialize
    const initRes = await worker.fetch(
      new Request("https://example.com/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 0, method: "initialize" }),
      }),
      env,
    );
    expect(initRes.status).toBe(200);
    const initJson = (await initRes.json()) as { result: { serverInfo: { name: string } } };
    expect(initJson.result.serverInfo.name).toBe("nz-weather-mcp");

    // tools/list
    const listRes = await worker.fetch(
      new Request("https://example.com/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
      env,
    );
    expect(listRes.status).toBe(200);
    const listJson = (await listRes.json()) as { result: { tools: Array<{ name: string }> } };
    expect(listJson.result.tools.map((t) => t.name)).toContain("nz_weather_point_forecast");

    // nz_weather_manifest
    const manifestCall = await worker.fetch(
      new Request("https://example.com/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "nz_weather_manifest", arguments: {} },
        }),
      }),
      env,
    );
    expect(manifestCall.status).toBe(200);
    const manifestJson = (await manifestCall.json()) as { result: { content: Array<{ text: string }> } };
    expect(JSON.parse(manifestJson.result.content[0]!.text).runId).toBe("20261219T00Z");

    // nz_weather_point_forecast
    const callRes = await worker.fetch(
      new Request("https://example.com/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: {
            name: "nz_weather_point_forecast",
            arguments: { lat: -41.2865, lon: 174.7762, hour: 6 },
          },
        }),
      }),
      env,
    );
    expect(callRes.status).toBe(200);
    const callJson = (await callRes.json()) as {
      result: { content: Array<{ text: string }> };
    };
    const parsed = JSON.parse(callJson.result.content[0]!.text) as {
      estimate: { prmslHpa: number };
    };
    expect(parsed.estimate.prmslHpa).toBeCloseTo(1012.4, 1);

    // Invalid JSON -> -32700
    const badJsonRes = await worker.fetch(
      new Request("https://example.com/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{not-json",
      }),
      env,
    );
    expect(badJsonRes.status).toBe(400);
    expect(((await badJsonRes.json()) as { error: { code: number } }).error.code).toBe(-32700);

    // Unknown tool -> -32601
    const unknownToolRes = await worker.fetch(
      new Request("https://example.com/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: { name: "does_not_exist", arguments: {} },
        }),
      }),
      env,
    );
    expect(((await unknownToolRes.json()) as { error: { code: number } }).error.code).toBe(-32601);
  });

  test("serves /llms.txt as markdown with CORS and redirects /llms-full.txt with 302 + CORS", async () => {
    const env = createTestEnv();

    const llmsRes = await worker.fetch(new Request("https://example.com/llms.txt"), env);
    expect(llmsRes.status).toBe(200);
    expect(llmsRes.headers.get("Content-Type")).toContain("text/markdown");
    expect(llmsRes.headers.get("Cache-Control")).toContain("max-age=3600");
    expect(llmsRes.headers.get("Access-Control-Allow-Origin")).toBe("*");
    const text = await llmsRes.text();
    expect(text).toContain("@cosmkiwi/nz-weather");
    expect(text).toContain("Choosing the Right Surface");

    const fullRes = await worker.fetch(new Request("https://example.com/llms-full.txt"), env);
    expect(fullRes.status).toBe(302);
    expect(fullRes.headers.get("Location")).toBe(
      "https://cosmkiwi.github.io/nz-weather/llms-full.txt",
    );
    expect(fullRes.headers.get("Access-Control-Allow-Origin")).toBe("*");
  });

  test("handles /nz-weather subpath mount: 301 redirect, /nz-weather/api/point, and ASSETS forwarding", async () => {
    const assetRequests: string[] = [];
    const env = {
      ...createTestEnv(),
      ASSETS: {
        async fetch(req: Request): Promise<Response> {
          assetRequests.push(new URL(req.url).pathname);
          return new Response("<html>PWA</html>", {
            status: 200,
            headers: { "Content-Type": "text/html" },
          });
        },
      },
    };

    // Bare /nz-weather -> 301 /nz-weather/
    const redir = await worker.fetch(new Request("https://cosm.kiwi/nz-weather"), env);
    expect(redir.status).toBe(301);
    expect(redir.headers.get("Location")).toBe("https://cosm.kiwi/nz-weather/");

    // Subpath /nz-weather/api/point strips prefix and succeeds
    const apiRes = await worker.fetch(
      new Request("https://cosm.kiwi/nz-weather/api/point?lat=-41.29&lon=174.78&hour=6"),
      env,
    );
    expect(apiRes.status).toBe(200);

    // Subpath /nz-weather/, /nz-weather/assets/app.js, and /nz-weather/og-preview.jpg forward to ASSETS with prefix stripped
    const pwaRes = await worker.fetch(new Request("https://cosm.kiwi/nz-weather/"), env);
    expect(pwaRes.status).toBe(200);
    expect(await pwaRes.text()).toContain("PWA");
    await worker.fetch(new Request("https://cosm.kiwi/nz-weather/assets/app.js"), env);
    await worker.fetch(new Request("https://cosm.kiwi/nz-weather/og-preview.jpg"), env);
    expect(assetRequests).toEqual(["/", "/assets/app.js", "/og-preview.jpg"]);
  });

  test("serves 6-plane extended CWX1 (tmp2mC, tcdcPct) and auto-detects AU East region", async () => {
    const { width, height } = AU_EAST_REGION.grid;
    const n = width * height;
    const rawFrame = encodeCWX1({
      width,
      height,
      forecastHour: 6,
      validEpochSec: 1797660000n,
      prmsl: new Float32Array(n).fill(1014.2),
      u10: new Float32Array(n).fill(3.0),
      v10: new Float32Array(n).fill(-4.0),
      apcp: new Float32Array(n).fill(0.4),
      tmp2m: new Float32Array(n).fill(24.6),
      tcdc: new Float32Array(n).fill(35),
    });
    const gz = new Uint8Array(gzipSync(rawFrame));
    const auManifest: WeatherManifest = {
      schemaVersion: "1.0",
      region: AU_EAST_REGION.id,
      source: {
        model: "NOAA GFS 0.25deg",
        provider: "NOAA/NCEP",
        bucket: "noaa-gfs-bdp-pds",
        license: "Public Domain",
        resolutionDeg: 0.25,
        disclaimer: "test",
      },
      processing: {
        packerVersion: "0.2.1",
        sourceFormat: "GRIB2",
        rowOrderTransform: "north-to-south-to-south-to-north",
        longitudeTransform: AU_EAST_REGION.longitudeTransform,
        precipitationNormalization: "3-hour-incremental",
        sourceObjectPrefix: "gfs.20261219/00/atmos/",
      },
      runId: "20261219T00Z",
      issuedAt: "2026-12-19T00:00:00Z",
      updatedAt: "2026-12-19T04:00:00Z",
      expiresAt: "2099-01-01T00:00:00Z",
      cadenceHours: 3,
      precipBucketHours: 3,
      grid: AU_EAST_REGION.grid,
      variables: EXTENDED_VARIABLES,
      artifactPrefix: "20261219T00Z",
      frames: [
        {
          hour: 6,
          validAt: "2026-12-19T06:00:00Z",
          path: "20261219T00Z/f006.bin",
          sourceObjectKey: "gfs.20261219/00/atmos/gfs.t00z.pgrb2.0p25.f006",
          bytes: rawFrame.byteLength,
          sha256: "test",
          wireBytes: gz.byteLength,
          contentEncoding: "gzip",
        },
      ],
      bundle: null,
    };

    const env = {
      WEATHER_BUCKET: makeMockBucket({
        "data/au-east/manifest.json": {
          data: new TextEncoder().encode(JSON.stringify(auManifest)),
          contentType: "application/json; charset=utf-8",
        },
        "data/au-east/20261219T00Z/f006.bin": {
          data: gz,
          contentEncoding: "gzip",
        },
      }),
    };

    // Sydney (-33.87, 151.21) auto-detects au-east and returns tmp2mC + tcdcPct
    const res = await worker.fetch(
      new Request("https://cosm.kiwi/nz-weather/api/point?lat=-33.87&lon=151.21&hour=6"),
      env,
    );
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      region: string;
      estimate: { tmp2mC?: number; tcdcPct?: number; prmslHpa: number };
    };
    expect(json.region).toBe("AU_EAST");
    expect(json.estimate.prmslHpa).toBeCloseTo(1014.2, 1);
    expect(json.estimate.tmp2mC).toBeCloseTo(24.6, 1);
    expect(json.estimate.tcdcPct).toBe(35);
  });

  test("GET /health?deep=1 reports per-region runId and staleness with no-store", async () => {
    const env = createTestEnv();
    const res = await worker.fetch(new Request("https://cosm.kiwi/nz-weather/health?deep=1"), env);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const json = (await res.json()) as {
      ok: boolean;
      latestRunId: string | null;
      stale: boolean;
      anyStale: boolean;
      regions: Record<string, { runId: string; stale: boolean } | null>;
    };
    expect(json.ok).toBe(true);
    expect(json.latestRunId).toBe("20261219T00Z");
    expect(json.regions.nz?.runId).toBe("20261219T00Z");
    expect(json.regions["au-east"]).toBeNull();
    expect(json.anyStale).toBe(true);
  });

  test("dispatchGfsIngest persists _cron_status.json, surfaces in /health?deep=1, and throws on non-2xx", async () => {
    const env = { ...createTestEnv(), GITHUB_DISPATCH_TOKEN: "ghp_test_token" };
    const seen: Array<{ url: string; auth: string | null }> = [];
    const okFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const headers = new Headers(init?.headers);
      seen.push({ url, auth: headers.get("Authorization") });
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch;

    const okStatus = await dispatchGfsIngest(env, "15 5,11,17,23 * * *", okFetch);
    expect(okStatus.ok).toBe(true);
    expect(okStatus.httpStatus).toBe(204);
    expect(seen[0]?.url).toBe(
      "https://api.github.com/repos/CosmKiwi/nz-weather/actions/workflows/ingest-gfs.yml/dispatches",
    );
    expect(seen[0]?.auth).toBe("Bearer ghp_test_token");

    // Surfaces inside GET /health?deep=1
    const healthRes = await worker.fetch(
      new Request("https://cosm.kiwi/nz-weather/health?deep=1"),
      env,
    );
    const healthJson = (await healthRes.json()) as {
      cronStatus: { ok: boolean; httpStatus: number } | null;
    };
    expect(healthJson.cronStatus?.ok).toBe(true);
    expect(healthJson.cronStatus?.httpStatus).toBe(204);

    // 401 (expired PAT) persists failure status and throws so Cloudflare marks Cron red
    const failFetch = (async () =>
      new Response("Bad credentials", { status: 401 })) as unknown as typeof fetch;
    await expect(dispatchGfsIngest(env, "15 5,11,17,23 * * *", failFetch)).rejects.toThrow(
      /HTTP 401/,
    );
    const stored = await env.WEATHER_BUCKET.get(CRON_STATUS_KEY);
    expect(stored).not.toBeNull();
    const parsedFail = JSON.parse(await stored!.text()) as { ok: boolean; httpStatus: number };
    expect(parsedFail.ok).toBe(false);
    expect(parsedFail.httpStatus).toBe(401);
  });

  test("rewrites Open Graph title/description/image with live weather stats for shared ?place=WLG&t=... links", async () => {
    const sampleHtml = [
      "<!doctype html><html><head>",
      '<meta property="og:url" content="https://cosm.kiwi/nz-weather/" />',
      '<meta property="og:title" content="NZ Weather — Live 60 FPS New Zealand Forecast" />',
      '<meta property="og:description" content="Default desc" />',
      '<meta property="og:image" content="https://cosm.kiwi/nz-weather/og-preview.jpg" />',
      '<meta name="twitter:title" content="NZ Weather — Live 60 FPS New Zealand Forecast" />',
      '<meta name="twitter:description" content="Default desc" />',
      '<meta name="twitter:image" content="https://cosm.kiwi/nz-weather/og-preview.jpg" />',
      "<title>NZ Weather — Live 60 FPS New Zealand Forecast</title>",
      "</head><body></body></html>",
    ].join("");
    const env = {
      ...createTestEnv(),
      ASSETS: {
        async fetch() {
          return new Response(sampleHtml, {
            status: 200,
            headers: { "Content-Type": "text/html; charset=utf-8" },
          });
        },
      },
    };

    const res = await worker.fetch(
      new Request("https://cosm.kiwi/nz-weather/?place=WLG&t=2026-12-19T06Z&view=map"),
      env,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("public, max-age=300, must-revalidate");
    const html = await res.text();
    // Live weather stats (including km/h wind!) right in og:title + rain og-preview.jpg
    expect(html).toContain("Wellington (2026-12-19T06Z):");
    expect(html).toContain('property="og:title" content="Wellington (2026-12-19T06Z):');
    expect(html).toContain("km/h");
    expect(html).toContain("1012 hPa");
    expect(html).toContain('property="og:image" content="https://cosm.kiwi/nz-weather/og-preview.jpg"');
    expect(html).toContain('name="twitter:image" content="https://cosm.kiwi/nz-weather/og-preview.jpg"');
  });

  test("GET /api/catchments serves filtered/sorted summaries, single-ID series, and 404 for unknown ID", async () => {
    const sampleCatchments = {
      schemaVersion: 1,
      runId: "20261229T00Z",
      issuedAt: "2026-12-29T00:00:00Z",
      region: "nz",
      generatedAt: "2026-12-29T05:00:00Z",
      model: "NOAA GFS 0.25°",
      disclaimer: "Area-weighted 0.25° GFS synoptic model estimate.",
      hours: [3, 6, 9, 12],
      catchments: [
        {
          id: "pukaki",
          name: "Lake Pukaki",
          region: "Canterbury",
          group: "hydro",
          areaKm2: 1363,
          centroid: [-43.88, 170.14],
          cellCount: 9,
          totalsMm: { h24: 18.4, h72: 64.2, h120: 82.0, h240: 110.5 },
          peak3hMm: 9.2,
          peak3hHour: 18,
          meanTemp24hC: 11.3,
          precipMm: [2.1, 4.3, 6.0, 6.0],
          tmp2mC: [10.5, 11.2, 12.0, 11.5],
        },
        {
          id: "ohau",
          name: "Lake Ōhau",
          region: "Canterbury / Otago",
          group: "hydro",
          areaKm2: 1085,
          centroid: [-44.12, 169.82],
          cellCount: 7,
          totalsMm: { h24: 25.0, h72: 45.0, h120: 55.0, h240: 80.0 },
          peak3hMm: 11.0,
          peak3hHour: 9,
          meanTemp24hC: 10.1,
          precipMm: [5.0, 6.0, 11.0, 3.0],
          tmp2mC: [9.8, 10.0, 10.5, 10.1],
        },
        {
          id: "wairoa-hb",
          name: "Wairoa (Hawke's Bay)",
          region: "Hawke's Bay",
          group: "river",
          areaKm2: 3674,
          centroid: [-38.85, 177.25],
          cellCount: 16,
          totalsMm: { h24: 12.0, h72: 88.5, h120: 95.0, h240: 120.0 },
          peak3hMm: 14.5,
          peak3hHour: 48,
          meanTemp24hC: 18.7,
          precipMm: [3.0, 3.0, 3.0, 3.0],
          tmp2mC: [18.0, 18.5, 19.2, 19.1],
        },
      ],
    };

    const env = {
      WEATHER_BUCKET: makeMockBucket({
        "data/nz/catchments.json": {
          data: new TextEncoder().encode(JSON.stringify(sampleCatchments)),
          contentType: "application/json; charset=utf-8",
        },
      }),
    };

    // Default list: sorted by h72 descending, omits precipMm/tmp2mC arrays
    const resList = await worker.fetch(new Request("https://example.com/api/catchments"), env);
    expect(resList.status).toBe(200);
    const listBody = (await resList.json()) as {
      runId: string;
      count: number;
      catchments: Array<{ id: string; precipMm?: number[] }>;
    };
    expect(listBody.runId).toBe("20261229T00Z");
    expect(listBody.count).toBe(3);
    expect(listBody.catchments.map((c) => c.id)).toEqual(["wairoa-hb", "pukaki", "ohau"]);
    expect(listBody.catchments[0]!.precipMm).toBeUndefined();

    // Filter group=hydro & sort=h24
    const resHydro = await worker.fetch(
      new Request("https://example.com/api/catchments?group=hydro&sort=h24"),
      env,
    );
    expect(resHydro.status).toBe(200);
    const hydroBody = (await resHydro.json()) as { catchments: Array<{ id: string }> };
    expect(hydroBody.catchments.map((c) => c.id)).toEqual(["ohau", "pukaki"]);

    // Single ID returns full time series
    const resOne = await worker.fetch(
      new Request("https://example.com/api/catchments?id=pukaki"),
      env,
    );
    expect(resOne.status).toBe(200);
    const oneBody = (await resOne.json()) as {
      hours: number[];
      catchment: { id: string; precipMm: number[]; tmp2mC: number[] };
    };
    expect(oneBody.hours).toEqual([3, 6, 9, 12]);
    expect(oneBody.catchment.id).toBe("pukaki");
    expect(oneBody.catchment.precipMm).toEqual([2.1, 4.3, 6.0, 6.0]);

    // Unknown ID returns 404
    const res404 = await worker.fetch(
      new Request("https://example.com/api/catchments?id=does-not-exist"),
      env,
    );
    expect(res404.status).toBe(404);
  });

  test("MCP nz_weather_catchment_forecast supports fuzzy macron-free lookup and top-N ranking", async () => {
    const sampleCatchments = {
      schemaVersion: 1,
      runId: "20261229T00Z",
      issuedAt: "2026-12-29T00:00:00Z",
      region: "nz",
      generatedAt: "2026-12-29T05:00:00Z",
      model: "NOAA GFS 0.25°",
      disclaimer: "Area-weighted 0.25° GFS synoptic model estimate.",
      hours: [3, 6],
      catchments: [
        {
          id: "ohau",
          name: "Lake Ōhau",
          region: "Canterbury / Otago",
          group: "hydro",
          areaKm2: 1085,
          centroid: [-44.12, 169.82],
          cellCount: 7,
          totalsMm: { h24: 25.0, h72: 45.0, h120: 55.0, h240: 80.0 },
          peak3hMm: 11.0,
          peak3hHour: 9,
          meanTemp24hC: 10.1,
          precipMm: [5.0, 6.0],
          tmp2mC: [9.8, 10.0],
        },
        {
          id: "pukaki",
          name: "Lake Pukaki",
          region: "Canterbury",
          group: "hydro",
          areaKm2: 1363,
          centroid: [-43.88, 170.14],
          cellCount: 9,
          totalsMm: { h24: 18.4, h72: 64.2, h120: 82.0, h240: 110.5 },
          peak3hMm: 9.2,
          peak3hHour: 18,
          meanTemp24hC: 11.3,
          precipMm: [2.1, 4.3],
          tmp2mC: [10.5, 11.2],
        },
      ],
    };

    const env = {
      WEATHER_BUCKET: makeMockBucket({
        "data/nz/catchments.json": {
          data: new TextEncoder().encode(JSON.stringify(sampleCatchments)),
          contentType: "application/json; charset=utf-8",
        },
      }),
    };

    // Fuzzy macron-free name lookup ("Ohau" -> "Lake Ōhau")
    const resFuzzy = await worker.fetch(
      new Request("https://example.com/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 10,
          method: "tools/call",
          params: { name: "nz_weather_catchment_forecast", arguments: { name: "Ohau" } },
        }),
      }),
      env,
    );
    expect(resFuzzy.status).toBe(200);
    const fuzzyJson = (await resFuzzy.json()) as {
      result: { content: Array<{ text: string }> };
    };
    const fuzzyData = JSON.parse(fuzzyJson.result.content[0]!.text) as {
      catchment: { id: string; name: string };
    };
    expect(fuzzyData.catchment.id).toBe("ohau");

    // Top-1 wettest hydro over 72h
    const resTop = await worker.fetch(
      new Request("https://example.com/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 11,
          method: "tools/call",
          params: {
            name: "nz_weather_catchment_forecast",
            arguments: { group: "hydro", window: "72h", limit: 1 },
          },
        }),
      }),
      env,
    );
    const topJson = (await resTop.json()) as {
      result: { content: Array<{ text: string }> };
    };
    const topData = JSON.parse(topJson.result.content[0]!.text) as {
      catchments: Array<{ id: string }>;
    };
    expect(topData.catchments.map((c) => c.id)).toEqual(["pukaki"]);
  });
});
