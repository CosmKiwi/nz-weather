import {
  combinePrecip6Hr,
  decodeCWX1,
  windFromUV,
  type GridSpec,
  type WeatherManifest,
} from "@cosmkiwi/nz-weather";

export interface R2ObjectLike {
  readonly key: string;
  readonly size: number;
  readonly etag: string;
  readonly httpMetadata?: {
    readonly contentType?: string;
    readonly contentEncoding?: string;
    readonly cacheControl?: string;
  };
  arrayBuffer(): Promise<ArrayBuffer>;
  text(): Promise<string>;
  readonly body: ReadableStream | null;
}

export interface R2BucketLike {
  get(key: string, options?: { range?: { offset?: number; length?: number } }): Promise<R2ObjectLike | null>;
}

export interface Env {
  readonly WEATHER_BUCKET: R2BucketLike;
}

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Range",
};

function jsonResponse(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

/**
 * Pure-TS antimeridian-safe bilinear sampler for lightweight Worker `/api/point`
 * and `/mcp` queries (zero WASM cold-start needed on the edge for single-point reads).
 */
export function sampleGridBilinearTS(
  grid: Float32Array,
  spec: GridSpec,
  lon: number,
  lat: number,
): number {
  const { width, height, lonMin, latMin, dx, dy } = spec;
  const wrappedLon = lon < 0 && lonMin >= 0 ? lon + 360 : lon;
  const gx = (wrappedLon - lonMin) / dx;
  const gy = (lat - latMin) / dy;

  if (gx < 0 || gy < 0 || gx > width - 1 || gy > height - 1) {
    return Number.NaN;
  }

  const x0 = Math.floor(gx);
  const y0 = Math.floor(gy);
  const x1 = Math.min(x0 + 1, width - 1);
  const y1 = Math.min(y0 + 1, height - 1);
  const fx = gx - x0;
  const fy = gy - y0;

  const v00 = grid[y0 * width + x0]!;
  const v10 = grid[y0 * width + x1]!;
  const v01 = grid[y1 * width + x0]!;
  const v11 = grid[y1 * width + x1]!;

  if (
    !Number.isFinite(v00) ||
    !Number.isFinite(v10) ||
    !Number.isFinite(v01) ||
    !Number.isFinite(v11)
  ) {
    return Number.NaN;
  }

  const top = v00 + (v10 - v00) * fx;
  const bot = v01 + (v11 - v01) * fx;
  return top + (bot - top) * fy;
}

async function readManifest(bucket: R2BucketLike): Promise<WeatherManifest | null> {
  const obj = await bucket.get("data/manifest.json");
  if (!obj) return null;
  return JSON.parse(await obj.text()) as WeatherManifest;
}

async function readRawFrameBytes(obj: R2ObjectLike): Promise<ArrayBuffer> {
  const enc = obj.httpMetadata?.contentEncoding;
  if (enc === "gzip" && obj.body && typeof DecompressionStream !== "undefined") {
    const stream = obj.body.pipeThrough(new DecompressionStream("gzip"));
    return new Response(stream).arrayBuffer();
  }
  return obj.arrayBuffer();
}

async function queryPointForecast(
  bucket: R2BucketLike,
  lat: number,
  lon: number,
  requestedHour: number,
) {
  const manifest = await readManifest(bucket);
  if (!manifest) {
    return { error: "No published weather manifest found in R2", status: 503 as const };
  }

  // Snap to nearest available forecast hour
  let nearest = manifest.frames[0];
  let bestDiff = Number.POSITIVE_INFINITY;
  for (const f of manifest.frames) {
    const diff = Math.abs(f.hour - requestedHour);
    if (diff < bestDiff) {
      bestDiff = diff;
      nearest = f;
    }
  }
  if (!nearest) {
    return { error: "Manifest contains no frames", status: 503 as const };
  }

  const frameObj = await bucket.get(`data/${nearest.path}`);
  if (!frameObj) {
    return { error: `Frame ${nearest.path} not found in R2`, status: 404 as const };
  }
  const frame = decodeCWX1(await readRawFrameBytes(frameObj), manifest.variables);

  // Optional previous 3-hr frame for rolling 6-hr precip
  let rain6HrPlane = frame.apcp;
  const prevEntry = manifest.frames.find((f) => f.hour === nearest!.hour - 3);
  if (prevEntry) {
    const prevObj = await bucket.get(`data/${prevEntry.path}`);
    if (prevObj) {
      const prevFrame = decodeCWX1(await readRawFrameBytes(prevObj), manifest.variables);
      rain6HrPlane = combinePrecip6Hr(prevFrame.apcp, frame.apcp);
    }
  }

  const prmslHpa = sampleGridBilinearTS(frame.prmsl, manifest.grid, lon, lat);
  if (!Number.isFinite(prmslHpa)) {
    return {
      error: `Coordinate (${lat}, ${lon}) is outside ${manifest.region} grid bounds`,
      status: 400 as const,
    };
  }

  const u10 = sampleGridBilinearTS(frame.u10, manifest.grid, lon, lat);
  const v10 = sampleGridBilinearTS(frame.v10, manifest.grid, lon, lat);
  const rain3HrMm = sampleGridBilinearTS(frame.apcp, manifest.grid, lon, lat);
  const rain6HrMm = sampleGridBilinearTS(rain6HrPlane, manifest.grid, lon, lat);
  const wind = windFromUV(u10, v10);

  return {
    status: 200 as const,
    data: {
      runId: manifest.runId,
      region: manifest.region,
      issuedAt: manifest.issuedAt,
      updatedAt: manifest.updatedAt,
      expiresAt: manifest.expiresAt,
      stale: Date.now() > Date.parse(manifest.expiresAt),
      forecastHour: nearest.hour,
      validAt: nearest.validAt,
      coordinate: { lat, lon },
      estimate: {
        prmslHpa: Number(prmslHpa.toFixed(1)),
        windKnots: Number(wind.speedKnots.toFixed(1)),
        windMs: Number(wind.speedMs.toFixed(1)),
        windFromDeg: Math.round(wind.fromDeg),
        rain3HrMm: Number(rain3HrMm.toFixed(1)),
        rain6HrMm: Number(rain6HrMm.toFixed(1)),
      },
      source: manifest.source,
    },
  };
}

const MCP_TOOLS = [
  {
    name: "nz_weather_manifest",
    description:
      "Returns the latest NOAA GFS 0.25deg NZ/Tasman weather manifest (runId, issuedAt, expiresAt, available forecast hours, and provenance).",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "nz_weather_point_forecast",
    description:
      "Returns a bilinearly interpolated 0.25deg GFS model grid estimate (MSLP hPa, 10m wind knots/direction, 3-hr & 6-hr rainfall mm) for any NZ/Tasman coordinate.",
    inputSchema: {
      type: "object",
      required: ["lat", "lon"],
      properties: {
        lat: { type: "number", description: "Latitude in WGS84 degrees (-52 to -28)" },
        lon: { type: "number", description: "Longitude in WGS84 degrees (150..180 or -180..-170)" },
        hour: {
          type: "number",
          description: "Forecast lead time in hours (0..240, snaps to nearest 3-hr step; default 0)",
        },
      },
      additionalProperties: false,
    },
  },
] as const;

async function handleMcp(request: Request, env: Env): Promise<Response> {
  let body: { jsonrpc?: string; id?: unknown; method?: string; params?: Record<string, unknown> };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return jsonResponse({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
  }

  const id = body.id ?? null;

  if (body.method === "initialize") {
    return jsonResponse({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: "2024-11-05",
        serverInfo: { name: "nz-weather-mcp", version: "0.1.0" },
        capabilities: { tools: {} },
      },
    });
  }

  if (body.method === "tools/list") {
    return jsonResponse({ jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } });
  }

  if (body.method === "tools/call") {
    const name = body.params?.name as string | undefined;
    const args = (body.params?.arguments ?? {}) as Record<string, unknown>;

    if (name === "nz_weather_manifest") {
      const manifest = await readManifest(env.WEATHER_BUCKET);
      if (!manifest) {
        return jsonResponse({
          jsonrpc: "2.0",
          id,
          result: { isError: true, content: [{ type: "text", text: "Manifest unavailable" }] },
        });
      }
      return jsonResponse({
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: JSON.stringify(manifest, null, 2) }],
        },
      });
    }

    if (name === "nz_weather_point_forecast") {
      const lat = Number(args.lat);
      const lon = Number(args.lon);
      const hour = args.hour !== undefined ? Number(args.hour) : 0;
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(hour)) {
        return jsonResponse({
          jsonrpc: "2.0",
          id,
          result: { isError: true, content: [{ type: "text", text: "Invalid lat/lon/hour" }] },
        });
      }
      const res = await queryPointForecast(env.WEATHER_BUCKET, lat, lon, hour);
      if ("error" in res) {
        return jsonResponse({
          jsonrpc: "2.0",
          id,
          result: { isError: true, content: [{ type: "text", text: res.error }] },
        });
      }
      return jsonResponse({
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: JSON.stringify(res.data, null, 2) }],
        },
      });
    }

    return jsonResponse({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Unknown tool: ${String(name)}` },
    });
  }

  return jsonResponse({
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: `Method not found: ${String(body.method)}` },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    // 1. Static R2 mirror for /data/manifest.json and /data/{runId}/*.bin
    if (path.startsWith("/data/")) {
      const key = path.slice(1); // strip leading "/" -> "data/..."
      const obj = await env.WEATHER_BUCKET.get(key);
      if (!obj) {
        return jsonResponse({ error: "Not found" }, 404);
      }

      const isManifest = key === "data/manifest.json";
      const headers = new Headers(CORS_HEADERS);
      headers.set(
        "Content-Type",
        obj.httpMetadata?.contentType ??
          (isManifest ? "application/json; charset=utf-8" : "application/octet-stream"),
      );
      headers.set(
        "Cache-Control",
        obj.httpMetadata?.cacheControl ??
          (isManifest ? "public, max-age=60" : "public, max-age=31536000, immutable"),
      );
      if (obj.httpMetadata?.contentEncoding) {
        headers.set("Content-Encoding", obj.httpMetadata.contentEncoding);
      }
      headers.set("ETag", obj.etag);

      return new Response(obj.body ?? (await obj.arrayBuffer()), { status: 200, headers });
    }

    // 2. Edge point forecast REST API: GET /api/point?lat=-41.29&lon=174.78&hour=6
    if (path === "/api/point" && request.method === "GET") {
      const lat = Number(url.searchParams.get("lat"));
      const lon = Number(url.searchParams.get("lon"));
      const hour = url.searchParams.has("hour") ? Number(url.searchParams.get("hour")) : 0;
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(hour)) {
        return jsonResponse({ error: "Query params lat, lon (and optional hour) must be numeric" }, 400);
      }
      const res = await queryPointForecast(env.WEATHER_BUCKET, lat, lon, hour);
      if ("error" in res) {
        return jsonResponse({ error: res.error }, res.status);
      }
      return jsonResponse(res.data, 200, { "Cache-Control": "public, max-age=60" });
    }

    // 3. JSON-RPC 2.0 MCP endpoint
    if (path === "/mcp" && request.method === "POST") {
      return handleMcp(request, env);
    }

    // 4. Health / discovery
    if (path === "/" || path === "/health") {
      return jsonResponse({
        service: "@cosmkiwi/nz-weather-worker",
        endpoints: ["/data/manifest.json", "/data/{runId}/f{FFF}.bin", "/api/point", "/mcp"],
      });
    }

    return jsonResponse({ error: "Not found" }, 404);
  },
};
