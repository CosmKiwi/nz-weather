import { describe, expect, test } from "bun:test";
import { encodeCWX1, NZ_REGION, STANDARD_VARIABLES, type WeatherManifest } from "@cosmkiwi/nz-weather";
import worker, { type R2BucketLike, type R2ObjectLike } from "../src/index.ts";

function makeMockBucket(objects: Record<string, { data: Uint8Array; contentType?: string }>): R2BucketLike {
  return {
    async get(key: string): Promise<R2ObjectLike | null> {
      const hit = objects[key];
      if (!hit) return null;
      return {
        key,
        size: hit.data.byteLength,
        etag: `"mock-${key}"`,
        httpMetadata: { contentType: hit.contentType },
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

function createTestEnv() {
  const { width, height } = NZ_REGION.grid;
  const n = width * height;
  const prmsl = new Float32Array(n).fill(1012.4);
  const u10 = new Float32Array(n).fill(5.0);
  const v10 = new Float32Array(n).fill(-8.0);
  const apcp = new Float32Array(n).fill(2.5);

  const frameBytes = encodeCWX1({
    width,
    height,
    forecastHour: 6,
    validEpochSec: 1797660000n,
    prmsl,
    u10,
    v10,
    apcp,
  });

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
        bytes: frameBytes.byteLength,
        sha256: "test",
      },
    ],
    bundle: null,
  };

  return {
    WEATHER_BUCKET: makeMockBucket({
      "data/manifest.json": {
        data: new TextEncoder().encode(JSON.stringify(manifest)),
        contentType: "application/json",
      },
      "data/20261219T00Z/f006.bin": {
        data: frameBytes,
        contentType: "application/octet-stream",
      },
    }),
  };
}

describe("nz-weather Cloudflare Worker", () => {
  const env = createTestEnv();

  test("serves /data/manifest.json with short cache and CORS", async () => {
    const res = await worker.fetch(new Request("https://example.com/data/manifest.json"), env);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toContain("max-age=60");
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
    const body = (await res.json()) as WeatherManifest;
    expect(body.runId).toBe("20261219T00Z");
  });

  test("serves /data/{runId}/f006.bin with immutable cache header", async () => {
    const res = await worker.fetch(
      new Request("https://example.com/data/20261219T00Z/f006.bin"),
      env,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toContain("immutable");
    expect((await res.arrayBuffer()).byteLength).toBe(124_968);
  });

  test("GET /api/point returns bilinearly interpolated estimate (including antimeridian)", async () => {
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

  test("POST /mcp lists tools and executes nz_weather_point_forecast", async () => {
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
