import {
  assertCWX1GridDimensions,
  combinePrecip6Hr,
  decodeCWX1,
  detectRegionForCoordinate,
  getRegionProfile,
  windFromUV,
  type CatchmentForecast,
  type CatchmentsPayload,
  type GridSpec,
  type RegionSlug,
  type WeatherManifest,
} from "@cosmkiwi/nz-weather";
import { LLMS_TXT } from "./llms-text.ts";

const LLMS_FULL_URL = "https://cosmkiwi.github.io/nz-weather/llms-full.txt";

export interface R2ObjectMetaLike {
  readonly key: string;
  readonly size: number;
  readonly etag: string;
  readonly httpMetadata?: {
    readonly contentType?: string;
    readonly contentEncoding?: string;
    readonly cacheControl?: string;
  };
}

export interface R2ObjectLike extends R2ObjectMetaLike {
  arrayBuffer(): Promise<ArrayBuffer>;
  text(): Promise<string>;
  readonly body: ReadableStream | null;
}

export interface R2BucketLike {
  head(key: string): Promise<R2ObjectMetaLike | null>;
  get(
    key: string,
    options?: { range?: { offset?: number; length?: number } },
  ): Promise<R2ObjectLike | null>;
  put?(
    key: string,
    value: string | ArrayBuffer | Uint8Array,
    options?: { httpMetadata?: { contentType?: string } },
  ): Promise<unknown>;
}

export interface AssetsFetcherLike {
  fetch(request: Request): Promise<Response>;
}

export interface Env {
  readonly WEATHER_BUCKET: R2BucketLike;
  readonly ASSETS?: AssetsFetcherLike;
  /** Fine-grained GitHub PAT (Actions: Read & Write scoped to CosmKiwi/nz-weather) for Cron dispatch. */
  readonly GITHUB_DISPATCH_TOKEN?: string;
  /** Optional override for target repo (`owner/repo`, default `CosmKiwi/nz-weather`). */
  readonly GITHUB_REPO?: string;
}

const SHARE_PLACES: Readonly<Record<string, { readonly name: string; readonly lat: number; readonly lon: number }>> = {
  AKL: { name: "Auckland", lat: -36.85, lon: 174.76 },
  WLG: { name: "Wellington", lat: -41.29, lon: 174.78 },
  CHC: { name: "Christchurch", lat: -43.54, lon: 172.63 },
  DUD: { name: "Dunedin", lat: -45.89, lon: 170.49 },
  HLZ: { name: "Hamilton", lat: -37.78, lon: 175.29 },
  TRG: { name: "Tauranga", lat: -37.7, lon: 176.15 },
  ZQN: { name: "Queenstown", lat: -45.02, lon: 168.73 },
  IVC: { name: "Invercargill", lat: -46.41, lon: 168.37 },
  NSN: { name: "Nelson", lat: -41.29, lon: 173.25 },
  NPE: { name: "Napier", lat: -39.49, lon: 176.93 },
  NPL: { name: "New Plymouth", lat: -39.06, lon: 174.07 },
  PMR: { name: "Palmerston North", lat: -40.35, lon: 175.61 },
  ROT: { name: "Rotorua", lat: -38.13, lon: 176.25 },
  GIS: { name: "Gisborne", lat: -38.66, lon: 178.02 },
  WRE: { name: "Whangarei", lat: -35.73, lon: 174.32 },
  GMN: { name: "Greymouth", lat: -42.47, lon: 171.22 },
  CHT: { name: "Waitangi (Chatham Islands)", lat: -44.03, lon: 183.65 },
  SYD: { name: "Sydney", lat: -33.87, lon: 151.21 },
  MEL: { name: "Melbourne", lat: -37.82, lon: 144.97 },
  BNE: { name: "Brisbane", lat: -27.45, lon: 153.03 },
  PER: { name: "Perth", lat: -31.95, lon: 115.84 },
  ADL: { name: "Adelaide", lat: -34.93, lon: 138.6 },
  HBA: { name: "Hobart", lat: -42.85, lon: 147.3 },
  DRW: { name: "Darwin", lat: -12.43, lon: 130.85 },
  CBR: { name: "Canberra", lat: -35.28, lon: 149.13 },
  OOL: { name: "Gold Coast", lat: -28.08, lon: 153.45 },
  CNS: { name: "Cairns", lat: -16.89, lon: 145.76 },
  SUV: { name: "Suva", lat: -18.13, lon: 178.44 },
  NOU: { name: "Nouméa", lat: -22.26, lon: 166.44 },
  VLI: { name: "Port Vila", lat: -17.73, lon: 168.32 },
  APW: { name: "Apia", lat: -13.84, lon: 188.23 },
  TBU: { name: "Nuku'alofa", lat: -21.14, lon: 184.78 },
  RAR: { name: "Avarua", lat: -21.2, lon: 200.21 },
};

const COMPASS_16 = [
  "N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE",
  "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW",
] as const;

function escapeHtmlAttr(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

async function rewriteShareOgHtml(html: string, reqUrl: URL, bucket: R2BucketLike): Promise<string> {
  const placeCode = reqUrl.searchParams.get("place")?.trim().toUpperCase() ?? "";
  const rawLabel = reqUrl.searchParams.get("label")?.trim().slice(0, 48) ?? "";
  const latRaw = reqUrl.searchParams.get("lat");
  const lonRaw = reqUrl.searchParams.get("lon");

  const known = SHARE_PLACES[placeCode];
  let locationName = known?.name ?? "";
  let lat = known?.lat ?? Number.NaN;
  let lon = known?.lon ?? Number.NaN;

  if (!known && latRaw && lonRaw) {
    const pLat = Number(latRaw);
    const pLon = Number(lonRaw);
    if (Number.isFinite(pLat) && Number.isFinite(pLon)) {
      lat = pLat;
      lon = pLon;
      locationName =
        rawLabel ||
        `${Math.abs(pLat).toFixed(2)}°${pLat < 0 ? "S" : "N"}, ${Math.abs(pLon).toFixed(2)}°${pLon >= 0 ? "E" : "W"}`;
    }
  } else if (!locationName && rawLabel) {
    locationName = rawLabel;
  }
  if (!locationName) return html;

  const tParam = reqUrl.searchParams.get("t")?.trim() ?? "";
  const tMatch = /^(\d{4})-(\d{2})-(\d{2})T(\d{2})Z$/i.exec(tParam);
  const timeSuffix = tMatch ? ` (${tParam})` : "";
  let rawTitle = `${locationName} Forecast${timeSuffix} — NZ Weather`;
  let rawDesc = `Live 10-day NOAA GFS forecast for ${locationName}${timeSuffix} — 60 FPS interactive synoptic map & daily cards.`;
  let ogImageUrl = "https://cosm.kiwi/nz-weather/og-preview.jpg";

  // Enrich og:title, og:description & weather-mood og:image with live point forecast from R2
  if (Number.isFinite(lat) && Number.isFinite(lon)) {
    try {
      const regionParam = reqUrl.searchParams.get("region");
      const regionSlug: RegionSlug =
        (regionParam && getRegionProfile(regionParam)?.slug) ||
        detectRegionForCoordinate(lon, lat)?.slug ||
        "nz";
      let targetHour = 6;
      const manifest = await readManifest(bucket, regionSlug);
      if (manifest) {
        const issuedMs = Date.parse(manifest.issuedAt);
        const targetMs = tMatch
          ? Date.UTC(
              Number(tMatch[1]),
              Number(tMatch[2]) - 1,
              Number(tMatch[3]),
              Number(tMatch[4]),
            )
          : Date.now();
        targetHour = Math.max(0, Math.round((targetMs - issuedMs) / 3600_000));
      }
      const pt = await queryPointForecast(bucket, lat, lon, targetHour, regionParam);
      if ("data" in pt && pt.data) {
        const est = pt.data.estimate as {
          prmslHpa?: number | null;
          windKnots?: number | null;
          windFromDeg?: number | null;
          rain6HrMm?: number | null;
          tmp2mC?: number | null;
          tcdcPct?: number | null;
        };
        const windKmh =
          typeof est.windKnots === "number" ? Math.round(est.windKnots * 1.852) : null;
        const tmpC = typeof est.tmp2mC === "number" ? est.tmp2mC : null;
        const rain6 = typeof est.rain6HrMm === "number" ? est.rain6HrMm : null;
        const tcdc = typeof est.tcdcPct === "number" ? est.tcdcPct : null;

        // Pick dynamic Cosm Kiwi weather-mood OG image (zero WASM, 0 ms extra CPU)
        if (windKmh !== null && windKmh >= 40) {
          ogImageUrl = "https://cosm.kiwi/nz-weather/og/og-wind.jpg";
        } else if (tmpC !== null && tmpC <= 2) {
          ogImageUrl = "https://cosm.kiwi/nz-weather/og/og-snow.jpg";
        } else if (rain6 !== null && rain6 >= 0.2) {
          ogImageUrl = "https://cosm.kiwi/nz-weather/og-preview.jpg";
        } else if (tcdc !== null && tcdc < 35) {
          ogImageUrl = "https://cosm.kiwi/nz-weather/og/og-sunny.jpg";
        } else {
          ogImageUrl = "https://cosm.kiwi/nz-weather/og/og-cloudy.jpg";
        }

        const headlineParts: string[] = [];
        const descParts: string[] = [];
        if (tmpC !== null) {
          const s = `${Math.round(tmpC)}°C`;
          headlineParts.push(s);
          descParts.push(s);
        }
        if (windKmh !== null) {
          const dir =
            typeof est.windFromDeg === "number"
              ? ` ${COMPASS_16[Math.round((((est.windFromDeg % 360) + 360) % 360) / 22.5) % 16]}`
              : "";
          const s = `${windKmh} km/h${dir}`;
          headlineParts.push(s);
          descParts.push(s);
        }
        if (rain6 !== null) {
          const s = `${rain6.toFixed(1)} mm/6h`;
          if (rain6 >= 0.2) headlineParts.push(s);
          descParts.push(s);
        }
        if (typeof est.prmslHpa === "number") {
          const s = `${Math.round(est.prmslHpa)} hPa`;
          if (headlineParts.length < 3) headlineParts.push(s);
          descParts.push(s);
        }
        if (headlineParts.length > 0) {
          rawTitle = `${locationName}${timeSuffix}: ${headlineParts.join(" · ")} — NZ Weather`;
          rawDesc = `${locationName}${timeSuffix}: ${descParts.join(" · ")} — Live 60 FPS synoptic map & 10-day GFS forecast.`;
        }
      }
    } catch {
      // Keep default title, description & og-preview.jpg on transient R2 error
    }
  }

  const title = escapeHtmlAttr(rawTitle);
  const desc = escapeHtmlAttr(rawDesc);
  const ogUrl = escapeHtmlAttr(reqUrl.toString());
  const ogImg = escapeHtmlAttr(ogImageUrl);

  return html
    .replace(/<title>[^<]*<\/title>/, () => `<title>${title}</title>`)
    .replace(/(<meta\s+property="og:url"\s+content=")[^"]*(")/, (_, a: string, b: string) => `${a}${ogUrl}${b}`)
    .replace(/(<meta\s+property="og:title"\s+content=")[^"]*(")/, (_, a: string, b: string) => `${a}${title}${b}`)
    .replace(/(<meta\s+property="og:description"\s+content=")[^"]*(")/, (_, a: string, b: string) => `${a}${desc}${b}`)
    .replace(/(<meta\s+property="og:image"\s+content=")[^"]*(")/, (_, a: string, b: string) => `${a}${ogImg}${b}`)
    .replace(/(<meta\s+name="twitter:title"\s+content=")[^"]*(")/, (_, a: string, b: string) => `${a}${title}${b}`)
    .replace(/(<meta\s+name="twitter:description"\s+content=")[^"]*(")/, (_, a: string, b: string) => `${a}${desc}${b}`)
    .replace(/(<meta\s+name="twitter:image"\s+content=")[^"]*(")/, (_, a: string, b: string) => `${a}${ogImg}${b}`);
}

export const CRON_STATUS_KEY = "data/_cron_status.json";

export interface CronDispatchStatus {
  readonly lastTriggeredAt: string;
  readonly cron: string;
  readonly httpStatus: number | null;
  readonly ok: boolean;
  readonly error: string | null;
}

/**
 * Fires GitHub Actions `ingest-gfs.yml` via `workflow_dispatch`, persists a
 * lightweight heartbeat to `data/_cron_status.json` in R2, and throws on
 * non-2xx so Cloudflare's Cron Events history marks failures red.
 */
export async function dispatchGfsIngest(
  env: Env,
  cron: string,
  fetchFn: typeof fetch = fetch,
): Promise<CronDispatchStatus> {
  const lastTriggeredAt = new Date().toISOString();
  const token = env.GITHUB_DISPATCH_TOKEN?.trim();
  const repo = env.GITHUB_REPO?.trim() || "CosmKiwi/nz-weather";

  const writeStatus = async (status: CronDispatchStatus) => {
    if (!env.WEATHER_BUCKET.put) return;
    try {
      await env.WEATHER_BUCKET.put(CRON_STATUS_KEY, JSON.stringify(status, null, 2), {
        httpMetadata: { contentType: "application/json; charset=utf-8" },
      });
    } catch (err) {
      console.error("[cron] Failed to persist _cron_status.json to R2", err);
    }
  };

  if (!token) {
    const status: CronDispatchStatus = {
      lastTriggeredAt,
      cron,
      httpStatus: null,
      ok: false,
      error: "Missing GITHUB_DISPATCH_TOKEN secret",
    };
    await writeStatus(status);
    console.error("[cron] Dispatch skipped:", status);
    throw new Error(status.error!);
  }

  const url = `https://api.github.com/repos/${repo}/actions/workflows/ingest-gfs.yml/dispatches`;
  let httpStatus: number | null = null;
  try {
    const res = await fetchFn(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
        "User-Agent": "nz-weather-worker",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      body: JSON.stringify({
        ref: "main",
        inputs: { max_hour: "240" },
      }),
    });
    httpStatus = res.status;
    if (!res.ok) {
      const bodyText = (await res.text().catch(() => "")).slice(0, 300);
      const status: CronDispatchStatus = {
        lastTriggeredAt,
        cron,
        httpStatus,
        ok: false,
        error: `GitHub dispatch failed (HTTP ${httpStatus})${bodyText ? `: ${bodyText}` : ""}`,
      };
      await writeStatus(status);
      console.error("[cron] GitHub workflow_dispatch failed:", status);
      throw new Error(status.error!);
    }

    const status: CronDispatchStatus = {
      lastTriggeredAt,
      cron,
      httpStatus,
      ok: true,
      error: null,
    };
    await writeStatus(status);
    console.log("[cron] GitHub workflow_dispatch triggered:", status);
    return status;
  } catch (err) {
    if (httpStatus !== null) throw err;
    const message = err instanceof Error ? err.message : String(err);
    const status: CronDispatchStatus = {
      lastTriggeredAt,
      cron,
      httpStatus: null,
      ok: false,
      error: message,
    };
    await writeStatus(status);
    console.error("[cron] GitHub workflow_dispatch threw:", status);
    throw err;
  }
}

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Range",
};

function jsonResponse(
  data: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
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
 * Validates that an R2 data key contains no path-traversal segments (`..`),
 * backslashes, or ASCII control characters.
 */
export function isSafeDataKey(key: string): boolean {
  if (!key.startsWith("data/") || key.length <= 5) return false;
  if (key.includes("\\")) return false;
  for (let i = 0; i < key.length; i++) {
    const code = key.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  const segments = key.split("/");
  for (const seg of segments) {
    if (seg.length === 0 || seg === "." || seg === "..") return false;
  }
  return true;
}

function buildDataHeaders(key: string, meta: R2ObjectMetaLike): Headers {
  const isJson = key.endsWith(".json");
  const isMutablePointer =
    key === "data/manifest.json" ||
    key.endsWith("/manifest.json") ||
    key === "data/nz/catchments.json" ||
    key === "data/catchments.json";
  const headers = new Headers(CORS_HEADERS);
  headers.set(
    "Content-Type",
    meta.httpMetadata?.contentType ??
      (isJson ? "application/json; charset=utf-8" : "application/octet-stream"),
  );
  headers.set(
    "Cache-Control",
    meta.httpMetadata?.cacheControl ??
      (isMutablePointer ? "public, max-age=60" : "public, max-age=31536000, immutable"),
  );
  if (meta.httpMetadata?.contentEncoding) {
    headers.set("Content-Encoding", meta.httpMetadata.contentEncoding);
  }
  headers.set("Content-Length", String(meta.size));
  headers.set("ETag", meta.etag);
  return headers;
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

async function readManifest(
  bucket: R2BucketLike,
  regionSlug: RegionSlug = "nz",
): Promise<WeatherManifest | null> {
  const primary = await bucket.get(`data/${regionSlug}/manifest.json`);
  if (primary) return JSON.parse(await primary.text()) as WeatherManifest;
  if (regionSlug === "nz") {
    const legacy = await bucket.get("data/manifest.json");
    if (legacy) return JSON.parse(await legacy.text()) as WeatherManifest;
  }
  return null;
}

async function readRegionFrameObj(
  bucket: R2BucketLike,
  regionSlug: RegionSlug,
  relPath: string,
): Promise<R2ObjectLike | null> {
  if (regionSlug === "nz") {
    return (await bucket.get(`data/${relPath}`)) ?? (await bucket.get(`data/nz/${relPath}`));
  }
  return bucket.get(`data/${regionSlug}/${relPath}`);
}

async function readRawFrameBytes(obj: R2ObjectLike): Promise<ArrayBuffer> {
  const enc = obj.httpMetadata?.contentEncoding;
  if (enc === "gzip") {
    const sourceStream =
      obj.body ?? new Response(await obj.arrayBuffer()).body;
    if (!sourceStream || typeof DecompressionStream === "undefined") {
      throw new Error("DecompressionStream('gzip') is unavailable in this runtime");
    }
    const stream = sourceStream.pipeThrough(new DecompressionStream("gzip"));
    return new Response(stream).arrayBuffer();
  }
  if (enc === "br") {
    throw new Error(
      "R2 object is Brotli-encoded (contentEncoding='br'), which Workers cannot decompress in /api/point. Publish with --r2-encoding gzip or identity.",
    );
  }
  return obj.arrayBuffer();
}

async function queryPointForecast(
  bucket: R2BucketLike,
  lat: number,
  lon: number,
  requestedHour: number,
  requestedRegion?: string | null,
) {
  let regionSlug: RegionSlug;
  if (requestedRegion && requestedRegion.trim().length > 0) {
    const resolved = getRegionProfile(requestedRegion);
    if (!resolved) {
      return {
        error: `Unknown region "${requestedRegion}" (expected nz, au-east, or au-west)`,
        status: 400 as const,
      };
    }
    regionSlug = resolved.slug;
  } else {
    regionSlug = detectRegionForCoordinate(lon, lat)?.slug ?? "nz";
  }

  const manifest = await readManifest(bucket, regionSlug);
  if (!manifest) {
    return {
      error: `No published weather manifest found in R2 for region "${regionSlug}"`,
      status: 503 as const,
    };
  }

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

  const frameObj = await readRegionFrameObj(bucket, regionSlug, nearest.path);
  if (!frameObj) {
    return { error: `Frame ${nearest.path} not found in R2`, status: 404 as const };
  }
  const frame = decodeCWX1(await readRawFrameBytes(frameObj), manifest.variables);
  assertCWX1GridDimensions(frame.header, manifest.grid);

  let rain6HrPlane = frame.apcp;
  const prevEntry = manifest.frames.find((f) => f.hour === nearest!.hour - 3);
  if (prevEntry) {
    const prevObj = await readRegionFrameObj(bucket, regionSlug, prevEntry.path);
    if (prevObj) {
      const prevFrame = decodeCWX1(await readRawFrameBytes(prevObj), manifest.variables);
      assertCWX1GridDimensions(prevFrame.header, manifest.grid);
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
  const rawTmp2m = frame.tmp2m ? sampleGridBilinearTS(frame.tmp2m, manifest.grid, lon, lat) : Number.NaN;
  const rawTcdc = frame.tcdc ? sampleGridBilinearTS(frame.tcdc, manifest.grid, lon, lat) : Number.NaN;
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
      requestedHour,
      validAt: nearest.validAt,
      interpolation: "bilinear",
      coordinate: { lat, lon },
      estimate: {
        prmslHpa: Number(prmslHpa.toFixed(1)),
        windKnots: Number(wind.speedKnots.toFixed(1)),
        windMs: Number(wind.speedMs.toFixed(1)),
        windFromDeg: Math.round(wind.fromDeg),
        rain3HrMm: Number(rain3HrMm.toFixed(1)),
        rain6HrMm: Number(rain6HrMm.toFixed(1)),
        ...(Number.isFinite(rawTmp2m) ? { tmp2mC: Number(rawTmp2m.toFixed(1)) } : {}),
        ...(Number.isFinite(rawTcdc) ? { tcdcPct: Math.round(rawTcdc) } : {}),
      },
      source: manifest.source,
    },
  };
}

async function readCatchments(bucket: R2BucketLike): Promise<CatchmentsPayload | null> {
  const obj =
    (await bucket.get("data/nz/catchments.json")) ?? (await bucket.get("data/catchments.json"));
  if (!obj) return null;
  return JSON.parse(await obj.text()) as CatchmentsPayload;
}

function foldDiacritics(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

type CatchmentSortKey = "h24" | "h72" | "h120" | "h240" | "name";

function summarizeCatchment(c: CatchmentForecast) {
  return {
    id: c.id,
    parentId: c.parentId ?? null,
    name: c.name,
    region: c.region,
    group: c.group,
    areaKm2: c.areaKm2,
    ...(c.exclusiveAreaKm2 !== undefined ? { exclusiveAreaKm2: c.exclusiveAreaKm2 } : {}),
    centroid: c.centroid,
    cellCount: c.cellCount,
    totalsMm: c.totalsMm,
    ...(c.volumesMm3 ? { volumesMm3: c.volumesMm3 } : {}),
    ...(c.exclusiveVolumesMm3 ? { exclusiveVolumesMm3: c.exclusiveVolumesMm3 } : {}),
    peak3hMm: c.peak3hMm,
    peak3hHour: c.peak3hHour,
    meanTemp24hC: c.meanTemp24hC,
  };
}

function sortCatchments(
  list: readonly CatchmentForecast[],
  sort: CatchmentSortKey,
): CatchmentForecast[] {
  const copy = [...list];
  if (sort === "name") {
    copy.sort((a, b) => a.name.localeCompare(b.name));
  } else {
    copy.sort((a, b) => b.totalsMm[sort] - a.totalsMm[sort] || a.name.localeCompare(b.name));
  }
  return copy;
}

function findCatchmentByIdOrName(
  catchments: readonly CatchmentForecast[],
  query: string,
): CatchmentForecast | null {
  const norm = foldDiacritics(query);
  if (!norm) return null;
  // Exact id or name match first
  const exact = catchments.find(
    (c) => foldDiacritics(c.id) === norm || foldDiacritics(c.name) === norm,
  );
  if (exact) return exact;
  // Substring match (e.g. "Pukaki" -> "Lake Pukaki", "Ohau" -> "Lake Ōhau", "Wairoa" -> "Wairoa (Hawke's Bay)")
  return (
    catchments.find(
      (c) => foldDiacritics(c.id).includes(norm) || foldDiacritics(c.name).includes(norm),
    ) ?? null
  );
}

const MCP_TOOLS = [
  {
    name: "nz_weather_manifest",
    description:
      "Returns the latest NOAA GFS 0.25deg weather manifest (runId, issuedAt, expiresAt, available forecast hours, and provenance) for nz, au-east, or au-west.",
    inputSchema: {
      type: "object",
      properties: {
        region: {
          type: "string",
          description: "Optional region slug: nz (default), au-east, or au-west",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "nz_weather_point_forecast",
    description:
      "Returns a bilinearly interpolated 0.25deg GFS model grid estimate (MSLP hPa, 10m wind knots/direction, 3-hr & 6-hr rainfall mm, 2m temperature °C, and cloud cover %) for any NZ or Australian coordinate. Region auto-detects from (lat, lon) and requested hour snaps to the nearest available 3-hour forecast frame.",
    inputSchema: {
      type: "object",
      required: ["lat", "lon"],
      properties: {
        lat: { type: "number", description: "Latitude in WGS84 degrees (-52 to -10)" },
        lon: { type: "number", description: "Longitude in WGS84 degrees (110..180 or -180..-170)" },
        hour: {
          type: "number",
          description: "Forecast lead time in hours (0..240, snaps to nearest 3-hr step; default 0)",
        },
        region: {
          type: "string",
          description: "Optional region override: nz, au-east, or au-west (auto-detected if omitted)",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "nz_weather_catchment_forecast",
    description:
      "Returns area-weighted 0.25deg GFS rainfall and temperature forecasts for New Zealand's 66 major hydro storage basins (Waitaki, Pukaki, Tekapo, Ōhau, Benmore, Clutha, Hāwea, Wānaka, Wakatipu, Manapōuri, Te Anau, Taupō, etc.) and key flood/civic river catchments. Query a specific catchment by id or fuzzy name for its full 10-day time series, or omit id/name to rank the wettest catchments over 24h/72h/120h/240h.",
    inputSchema: {
      type: "object",
      properties: {
        id: {
          type: "string",
          description: "Optional catchment slug (e.g. 'pukaki', 'waitaki', 'clutha', 'wairoa-hb')",
        },
        name: {
          type: "string",
          description: "Optional fuzzy catchment name (e.g. 'Pukaki', 'Ohau', 'Clutha', 'Wairoa')",
        },
        group: {
          type: "string",
          enum: ["all", "hydro", "river"],
          description: "Filter by catchment group when listing/ranking (default 'all')",
        },
        window: {
          type: "string",
          enum: ["24h", "72h", "120h", "240h"],
          description: "Rainfall accumulation window to rank by when listing (default '72h')",
        },
        limit: {
          type: "number",
          description: "Maximum number of catchments to return when listing (1..80, default 10)",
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
    return jsonResponse(
      { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } },
      400,
    );
  }

  const id = body.id ?? null;

  if (body.method === "initialize") {
    return jsonResponse({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: "2024-11-05",
        serverInfo: { name: "nz-weather-mcp", version: "0.3.2" },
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
      const regionRaw = typeof args.region === "string" ? args.region : "nz";
      const profile = getRegionProfile(regionRaw);
      if (!profile) {
        return jsonResponse({
          jsonrpc: "2.0",
          id,
          result: { isError: true, content: [{ type: "text", text: `Unknown region: ${regionRaw}` }] },
        });
      }
      const manifest = await readManifest(env.WEATHER_BUCKET, profile.slug);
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
      if (typeof args.lat !== "number" || typeof args.lon !== "number") {
        return jsonResponse({
          jsonrpc: "2.0",
          id,
          result: { isError: true, content: [{ type: "text", text: "lat and lon must be numbers" }] },
        });
      }
      const lat = args.lat;
      const lon = args.lon;
      const hour = args.hour !== undefined ? Number(args.hour) : 0;
      const regionArg = typeof args.region === "string" ? args.region : undefined;
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(hour)) {
        return jsonResponse({
          jsonrpc: "2.0",
          id,
          result: { isError: true, content: [{ type: "text", text: "Invalid lat/lon/hour" }] },
        });
      }
      const res = await queryPointForecast(env.WEATHER_BUCKET, lat, lon, hour, regionArg);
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

    if (name === "nz_weather_catchment_forecast") {
      const payload = await readCatchments(env.WEATHER_BUCKET);
      if (!payload) {
        return jsonResponse({
          jsonrpc: "2.0",
          id,
          result: {
            isError: true,
            content: [{ type: "text", text: "NZ catchments forecast data is unavailable" }],
          },
        });
      }

      const idArg = typeof args.id === "string" ? args.id.trim() : "";
      const nameArg = typeof args.name === "string" ? args.name.trim() : "";
      if (idArg || nameArg) {
        const match = findCatchmentByIdOrName(payload.catchments, idArg || nameArg);
        if (!match) {
          return jsonResponse({
            jsonrpc: "2.0",
            id,
            result: {
              isError: true,
              content: [{ type: "text", text: `Catchment not found: "${idArg || nameArg}"` }],
            },
          });
        }
        return jsonResponse({
          jsonrpc: "2.0",
          id,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    runId: payload.runId,
                    issuedAt: payload.issuedAt,
                    model: payload.model,
                    disclaimer: payload.disclaimer,
                    hours: payload.hours,
                    catchment: match,
                  },
                  null,
                  2,
                ),
              },
            ],
          },
        });
      }

      const groupArg = typeof args.group === "string" ? args.group.trim().toLowerCase() : "all";
      if (groupArg !== "all" && groupArg !== "hydro" && groupArg !== "river") {
        return jsonResponse({
          jsonrpc: "2.0",
          id,
          result: {
            isError: true,
            content: [{ type: "text", text: `Invalid group "${groupArg}" (expected all, hydro, or river)` }],
          },
        });
      }
      const windowArg = typeof args.window === "string" ? args.window.trim().toLowerCase() : "72h";
      const windowToSort: Record<string, CatchmentSortKey> = {
        "24h": "h24",
        "72h": "h72",
        "120h": "h120",
        "240h": "h240",
      };
      const sortKey = windowToSort[windowArg];
      if (!sortKey) {
        return jsonResponse({
          jsonrpc: "2.0",
          id,
          result: {
            isError: true,
            content: [{ type: "text", text: `Invalid window "${windowArg}" (expected 24h, 72h, 120h, or 240h)` }],
          },
        });
      }
      const limitRaw = typeof args.limit === "number" && Number.isFinite(args.limit) ? Math.trunc(args.limit) : 10;
      const limit = Math.max(1, Math.min(80, limitRaw));
      const filtered =
        groupArg === "all"
          ? payload.catchments
          : payload.catchments.filter((c) => c.group === groupArg);
      const ranked = sortCatchments(filtered, sortKey).slice(0, limit).map(summarizeCatchment);

      return jsonResponse({
        jsonrpc: "2.0",
        id,
        result: {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  runId: payload.runId,
                  issuedAt: payload.issuedAt,
                  model: payload.model,
                  disclaimer: payload.disclaimer,
                  group: groupArg,
                  window: windowArg,
                  count: ranked.length,
                  catchments: ranked,
                },
                null,
                2,
              ),
            },
          ],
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
  async fetch(
    request: Request,
    env: Env,
    _ctx?: { waitUntil(p: Promise<unknown>): void },
  ): Promise<Response> {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const rawPath = url.pathname;

    // Canonical trailing slash for subpath mount so relative ./assets and ./data resolve cleanly
    if (rawPath === "/nz-weather") {
      return Response.redirect(`${url.origin}/nz-weather/${url.search}`, 301);
    }

    // Strip optional /nz-weather mount prefix so Worker works identically on
    // https://cosm.kiwi/nz-weather/* and root *.workers.dev / localhost
    const path = rawPath.startsWith("/nz-weather/")
      ? rawPath.slice("/nz-weather".length)
      : rawPath;

    // 1. Static R2 mirror for /data/manifest.json and /data/{runId}/*.bin
    if (path.startsWith("/data/")) {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return jsonResponse({ error: "Method not allowed" }, 405);
      }

      let decodedPath: string;
      try {
        decodedPath = decodeURIComponent(path);
      } catch {
        return jsonResponse({ error: "Invalid path encoding" }, 400);
      }

      const key = decodedPath.slice(1); // strip leading "/" -> "data/..."
      if (!isSafeDataKey(key)) {
        return jsonResponse({ error: "Invalid data key" }, 400);
      }

      if (request.method === "HEAD") {
        let meta = await env.WEATHER_BUCKET.head(key);
        let resolvedKey = key;
        if (!meta && key.startsWith("data/nz/")) {
          resolvedKey = `data/${key.slice("data/nz/".length)}`;
          meta = await env.WEATHER_BUCKET.head(resolvedKey);
        }
        if (!meta) return new Response(null, { status: 404, headers: CORS_HEADERS });
        return new Response(null, { status: 200, headers: buildDataHeaders(resolvedKey, meta) });
      }

      let obj = await env.WEATHER_BUCKET.get(key);
      let resolvedKey = key;
      if (!obj && key.startsWith("data/nz/")) {
        resolvedKey = `data/${key.slice("data/nz/".length)}`;
        obj = await env.WEATHER_BUCKET.get(resolvedKey);
      }
      if (!obj) {
        return jsonResponse({ error: "Not found" }, 404);
      }

      const init: ResponseInit & { encodeBody?: "automatic" | "manual" } = {
        status: 200,
        headers: buildDataHeaders(resolvedKey, obj),
        // Tell Cloudflare Workers (workerd) the R2 stream is already pre-compressed
        // so it does NOT double-gzip responses that carry Content-Encoding: gzip.
        // Note: do NOT pass encodeBody:"manual" responses through caches.default —
        // workerd's Cache API does not preserve the manual-encoding flag on cache hits.
        ...(obj.httpMetadata?.contentEncoding ? { encodeBody: "manual" } : {}),
      };
      return new Response(obj.body ?? (await obj.arrayBuffer()), init);
    }

    // 2. Edge point forecast REST API: GET /api/point?lat=-41.29&lon=174.78&hour=6
    if (path === "/api/point" && request.method === "GET") {
      const latRaw = url.searchParams.get("lat")?.trim() ?? "";
      const lonRaw = url.searchParams.get("lon")?.trim() ?? "";
      if (latRaw.length === 0 || lonRaw.length === 0) {
        return jsonResponse({ error: "Missing required query params: lat and lon" }, 400);
      }
      const lat = Number(latRaw);
      const lon = Number(lonRaw);
      const hourRaw = url.searchParams.get("hour");
      const hour = hourRaw !== null ? (hourRaw.trim().length > 0 ? Number(hourRaw) : Number.NaN) : 0;
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(hour)) {
        return jsonResponse(
          { error: "Query params lat, lon (and optional hour) must be finite numbers" },
          400,
        );
      }
      const regionParam = url.searchParams.get("region");
      const res = await queryPointForecast(env.WEATHER_BUCKET, lat, lon, hour, regionParam);
      if ("error" in res) {
        return jsonResponse({ error: res.error }, res.status);
      }
      return jsonResponse(res.data, 200, { "Cache-Control": "public, max-age=60" });
    }

    // 2b. Edge NZ Catchments REST API: GET /api/catchments[?id=&group=hydro|river|all&sort=h24|h72|h120|h240|name]
    if (path === "/api/catchments" && request.method === "GET") {
      const payload = await readCatchments(env.WEATHER_BUCKET);
      if (!payload) {
        return jsonResponse({ error: "NZ catchments forecast data is unavailable" }, 503);
      }
      const idParam = url.searchParams.get("id")?.trim() ?? "";
      if (idParam.length > 0) {
        const match = payload.catchments.find(
          (c) => c.id.toLowerCase() === idParam.toLowerCase(),
        );
        if (!match) {
          return jsonResponse({ error: `Catchment not found: "${idParam}"` }, 404);
        }
        return jsonResponse(
          {
            schemaVersion: payload.schemaVersion,
            runId: payload.runId,
            issuedAt: payload.issuedAt,
            region: payload.region,
            generatedAt: payload.generatedAt,
            model: payload.model,
            disclaimer: payload.disclaimer,
            hours: payload.hours,
            catchment: match,
          },
          200,
          { "Cache-Control": "public, max-age=60" },
        );
      }

      const groupParam = (url.searchParams.get("group")?.trim().toLowerCase() || "all") as
        | "all"
        | "hydro"
        | "river";
      if (groupParam !== "all" && groupParam !== "hydro" && groupParam !== "river") {
        return jsonResponse(
          { error: `Invalid group "${groupParam}" (expected all, hydro, or river)` },
          400,
        );
      }
      const sortParam = (url.searchParams.get("sort")?.trim().toLowerCase() || "h72") as CatchmentSortKey;
      if (
        sortParam !== "h24" &&
        sortParam !== "h72" &&
        sortParam !== "h120" &&
        sortParam !== "h240" &&
        sortParam !== "name"
      ) {
        return jsonResponse(
          { error: `Invalid sort "${sortParam}" (expected h24, h72, h120, h240, or name)` },
          400,
        );
      }

      const filtered =
        groupParam === "all"
          ? payload.catchments
          : payload.catchments.filter((c) => c.group === groupParam);
      const sorted = sortCatchments(filtered, sortParam).map(summarizeCatchment);

      return jsonResponse(
        {
          schemaVersion: payload.schemaVersion,
          runId: payload.runId,
          issuedAt: payload.issuedAt,
          region: payload.region,
          generatedAt: payload.generatedAt,
          model: payload.model,
          disclaimer: payload.disclaimer,
          group: groupParam,
          sort: sortParam,
          count: sorted.length,
          catchments: sorted,
        },
        200,
        { "Cache-Control": "public, max-age=60" },
      );
    }

    // 3. JSON-RPC 2.0 MCP endpoint
    if (path === "/mcp" && request.method === "POST") {
      return handleMcp(request, env);
    }

    // 4. LLM / Agent discovery endpoints
    if (path === "/llms.txt" && (request.method === "GET" || request.method === "HEAD")) {
      return new Response(request.method === "HEAD" ? null : LLMS_TXT, {
        status: 200,
        headers: {
          "Content-Type": "text/markdown; charset=utf-8",
          "Cache-Control": "public, max-age=3600",
          ...CORS_HEADERS,
        },
      });
    }

    if (path === "/llms-full.txt" && (request.method === "GET" || request.method === "HEAD")) {
      return new Response(null, {
        status: 302,
        headers: {
          Location: LLMS_FULL_URL,
          "Cache-Control": "public, max-age=3600",
          ...CORS_HEADERS,
        },
      });
    }

    // 5. Health / discovery
    if (path === "/health" || (path === "/" && !env.ASSETS)) {
      if (path === "/health" && url.searchParams.get("deep") === "1") {
        const slugs: readonly RegionSlug[] = [
          "nz",
          "au-east",
          "au-west",
          "sw-pacific",
          "oceania",
        ];
        const nowMs = Date.now();
        const entries = await Promise.all(
          slugs.map(async (slug) => {
            const m = await readManifest(env.WEATHER_BUCKET, slug);
            if (!m) return [slug, null] as const;
            const stale = nowMs > Date.parse(m.expiresAt);
            return [
              slug,
              {
                runId: m.runId,
                issuedAt: m.issuedAt,
                expiresAt: m.expiresAt,
                frames: m.frames.length,
                stale,
              },
            ] as const;
          }),
        );
        const regions = Object.fromEntries(entries) as Record<
          RegionSlug,
          {
            runId: string;
            issuedAt: string;
            expiresAt: string;
            frames: number;
            stale: boolean;
          } | null
        >;
        const primary = regions.nz;
        const anyStale = Object.values(regions).some((r) => r === null || r.stale);
        let cronStatus: CronDispatchStatus | null = null;
        try {
          const cronObj = await env.WEATHER_BUCKET.get(CRON_STATUS_KEY);
          if (cronObj) {
            cronStatus = JSON.parse(await cronObj.text()) as CronDispatchStatus;
          }
        } catch {
          // Ignore malformed cron status blob
        }
        return jsonResponse(
          {
            ok: Boolean(primary),
            service: "@cosmkiwi/nz-weather-worker",
            latestRunId: primary?.runId ?? null,
            stale: primary?.stale ?? true,
            anyStale,
            cronStatus,
            regions,
          },
          primary ? 200 : 503,
          { "Cache-Control": "no-store" },
        );
      }

      return jsonResponse({
        service: "@cosmkiwi/nz-weather-worker",
        endpoints: [
          "/data/manifest.json",
          "/data/{runId}/f{FFF}.bin",
          "/data/nz/catchments.json",
          "/api/point",
          "/api/catchments",
          "/mcp",
          "/llms.txt",
          "/llms-full.txt",
          "/health",
          "/health?deep=1",
        ],
      });
    }

    // 6. Serve Svelte 5 PWA static assets (with /nz-weather prefix already stripped)
    if (env.ASSETS && (request.method === "GET" || request.method === "HEAD")) {
      const assetUrl = new URL(`${path}${url.search}`, url.origin);
      const assetRes = await env.ASSETS.fetch(new Request(assetUrl.toString(), request));
      const hasShareParams =
        (path === "/" || path === "/index.html") &&
        request.method === "GET" &&
        (url.searchParams.has("place") ||
          (url.searchParams.has("lat") && url.searchParams.has("lon")));
      if (
        hasShareParams &&
        assetRes.status === 200 &&
        assetRes.headers.get("Content-Type")?.includes("text/html")
      ) {
        const html = await assetRes.text();
        const rewritten = await rewriteShareOgHtml(html, url, env.WEATHER_BUCKET);
        const headers = new Headers(assetRes.headers);
        headers.delete("Content-Length");
        headers.delete("Content-Encoding");
        headers.delete("ETag");
        headers.set("Cache-Control", "public, max-age=300, must-revalidate");
        return new Response(rewritten, { status: 200, headers });
      }
      return assetRes;
    }

    return jsonResponse({ error: "Not found" }, 404);
  },

  async scheduled(
    controller: { readonly cron: string },
    env: Env,
    _ctx?: { waitUntil(p: Promise<unknown>): void },
  ): Promise<void> {
    await dispatchGfsIngest(env, controller.cron);
  },
};
