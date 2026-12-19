import { describe, expect, test } from "bun:test";
import { gzipSync } from "node:zlib";
import { encodeCWX1, NZ_REGION, STANDARD_VARIABLES, type WeatherManifest } from "@cosmkiwi/nz-weather";
import worker, { type R2BucketLike, type R2ObjectLike, type R2ObjectMetaLike } from "../src/index.ts";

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
        async arrayBuffer() {
          return hit.data.buffer.slice(hit.data.byteOffset, hit.data.byteOffset + hit.data.byteLength);
        },
        async text() {
          return new TextDecoder().decode(hit.data);
        },
      };
    },
  };
}

function createTestEnv(useGzip = true) {
  const { width, height } = NZ_REGION.grid;
  const n = width * height;
  const prmsl = new Float32Array(n).fill(1012.4);
  const u10 = new Float32Array(n).fill(5.0);
  const v10 = new Float32Array(n).fill(-8.0);
  const apcp = new Float32Array(n).fill(2.5);

  const rawFrame = encodeCWX1({
    width,
    height,
    forecastHour: 6,
    validEpochSec: 1797660000n,
    prmsl,
    u10,
    v10,
    apcp,
  });
  const storedFrame = useGzip ? new Uint8Array(gzipSync(rawFrame)) : rawFrame;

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
    expiresAt: "2099-01-01T00:00:00Z",
    cadenceHours: 3,
    precipBucketHours: 3,
    grid: NZ_REGION.grid,
    variables: STANDARD_VARIABLES,
    artifactPrefix: "20261219T00Z",
    frames: [
      {
        hour: 6,
        validAt: "2026-12-19T06:00:00Z",
        path: "20261219T00Z/f006.bin",
        sourceObjectKey: "gfs.20261219/00/atmos/gfs.t00z.pgrb2.0p25.f006",
        bytes: rawFrame.byteLength,
        sha256: "test",
        wireBytes: storedFrame.byteLength,
        contentEncoding: useGzip ? "gzip" : "identity",
      },
    ],
    bundle: null,
  };

  const bucket = makeMockBucket({
    "data/manifest.json": {
      data: new TextEncoder().encode(JSON.stringify(manifest)),
      contentType: "application/json",
    },
    "data/20261219T00Z/f006.bin": {
      data: storedFrame,
      contentType: "application/octet-stream",
      contentEncoding: useGzip ? "gzip" : undefined,
    },
  });

  return { WEATHER_BUCKET: bucket, storedFrameSize: storedFrame.byteLength };
}

describe("nz-weather Cloudflare Worker", () => {
  test("serves /data/manifest.json with short cache and CORS", async () => {
    const env = createTestEnv(true);
    const res = await worker.fetch(new Request("https://example.com/data/manifest.json"), env);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toContain("max-age=60");
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
    const body = (await res.json()) as WeatherManifest;
    expect(body.runId).toBe("20261219T00Z");
  });

  test("handles HEAD /data/{runId}/f006.bin via bucket.head() without streaming body", async () => {
    const env = createTestEnv(true);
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
    const env = createTestEnv(true);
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
    const env = createTestEnv(true);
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

  test("GET /api/point decompresses live gzip R2 frame and handles Chatham antimeridian", async () => {
    const env = createTestEnv(true);
    const res = await worker.fetch(
      new Request("https://example.com/api/point?lat=-43.95&lon=-176.55&hour=6"),
      env,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      estimate: { prmslHpa: number; rain3HrMm: number; windKnots: number };
      stale: boolean;
    };
    expect(body.stale).toBe(false);
    expect(body.estimate.prmslHpa).toBeCloseTo(1012.4, 1);
    expect(body.estimate.rain3HrMm).toBeCloseTo(2.5, 1);
    expect(body.estimate.windKnots).toBeGreaterThan(15);
  });

  test("POST /mcp lists tools and executes nz_weather_point_forecast on gzip R2 frame", async () => {
    const env = createTestEnv(true);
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

    const callRes = await worker.fetch(
      new Request("https://example.com/mcp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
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
  });
});
