import type { IdxEntry } from "./idx.ts";

export const NOAA_GFS_GCS_BASE_URL = "https://storage.googleapis.com/global-forecast-system";
export const NOAA_GFS_S3_BASE_URL = "https://noaa-gfs-bdp-pds.s3.amazonaws.com";
/** Default legacy constant retained for backwards compatibility. */
export const NOAA_GFS_BASE_URL = NOAA_GFS_S3_BASE_URL;

export type GfsSourceMode = "auto" | "gcs" | "s3";

export function resolveGfsBaseUrls(source?: GfsSourceMode): readonly string[] {
  const mode: GfsSourceMode =
    source ??
    (process.env.GFS_SOURCE === "gcs" ||
    process.env.GFS_SOURCE === "s3" ||
    process.env.GFS_SOURCE === "auto"
      ? process.env.GFS_SOURCE
      : "auto");
  if (mode === "gcs") return [NOAA_GFS_GCS_BASE_URL];
  if (mode === "s3") return [NOAA_GFS_S3_BASE_URL];
  return [NOAA_GFS_GCS_BASE_URL, NOAA_GFS_S3_BASE_URL];
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

export async function fetchWithRetry(
  url: string,
  init: RequestInit | undefined,
  fetchFn: typeof fetch = fetch,
  maxAttempts = 3,
  baseDelayMs = 250,
): Promise<Response> {
  let lastErr: unknown = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetchFn(url, init);
      if (!isRetryableStatus(res.status) || attempt === maxAttempts) {
        return res;
      }
      lastErr = new Error(`HTTP ${res.status} ${res.statusText} for ${url}`);
    } catch (err) {
      lastErr = err;
      if (attempt === maxAttempts) throw err;
    }
    const delayMs = baseDelayMs * 2 ** (attempt - 1);
    await new Promise((r) => setTimeout(r, delayMs));
  }
  throw lastErr ?? new Error(`Failed to fetch ${url}`);
}

export function gfsObjectKey(dateYmd: string, cycleHh: string, forecastHour: number): string {
  const fff = String(forecastHour).padStart(3, "0");
  return `gfs.${dateYmd}/${cycleHh}/atmos/gfs.t${cycleHh}z.pgrb2.0p25.f${fff}`;
}

export function gfsIdxKey(dateYmd: string, cycleHh: string, forecastHour: number): string {
  return `${gfsObjectKey(dateYmd, cycleHh, forecastHour)}.idx`;
}

export async function fetchIdxText(
  dateYmd: string,
  cycleHh: string,
  forecastHour: number,
  fetchFn: typeof fetch = fetch,
  source?: GfsSourceMode,
): Promise<{ key: string; url: string; text: string; ms: number }> {
  const key = gfsIdxKey(dateYmd, cycleHh, forecastHour);
  const baseUrls = resolveGfsBaseUrls(source);
  const t0 = performance.now();
  let lastErr: Error | null = null;

  for (const base of baseUrls) {
    const url = `${base}/${key}`;
    try {
      const res = await fetchWithRetry(url, undefined, fetchFn);
      if (res.ok) {
        const text = await res.text();
        return { key, url, text, ms: performance.now() - t0 };
      }
      lastErr = new Error(`Failed to fetch ${url}: HTTP ${res.status} ${res.statusText}`);
    } catch (err) {
      lastErr = err instanceof Error ? err : new Error(String(err));
    }
  }
  throw lastErr ?? new Error(`Failed to fetch ${key}`);
}

export async function fetchGrib2Range(
  objectKey: string,
  entry: IdxEntry,
  fetchFn: typeof fetch = fetch,
  source?: GfsSourceMode,
): Promise<{ bytes: Uint8Array; rangeHeader: string; status: number; ms: number }> {
  const rangeHeader =
    entry.byteEnd !== undefined
      ? `bytes=${entry.byteStart}-${entry.byteEnd}`
      : `bytes=${entry.byteStart}-`;
  const baseUrls = resolveGfsBaseUrls(source);
  const t0 = performance.now();
  let lastErr: Error | null = null;

  for (const base of baseUrls) {
    const url = `${base}/${objectKey}`;
    try {
      const res = await fetchWithRetry(url, { headers: { Range: rangeHeader } }, fetchFn);
      if (res.status === 206 || res.status === 200) {
        const bytes = new Uint8Array(await res.arrayBuffer());
        return { bytes, rangeHeader, status: res.status, ms: performance.now() - t0 };
      }
      lastErr = new Error(`HTTP Range fetch failed for ${url} (${rangeHeader}): HTTP ${res.status}`);
    } catch (err) {
      lastErr = err instanceof Error ? err : new Error(String(err));
    }
  }
  throw lastErr ?? new Error(`HTTP Range fetch failed for ${objectKey} (${rangeHeader})`);
}

/**
 * Finds the most recent available GFS 0.25deg cycle that has at least `checkHour` published.
 * Checks configured mirrors in order (GCS primary -> S3 fallback in `auto` mode).
 */
export async function findLatestAvailableGfsCycle(
  now = new Date(),
  fetchFn: typeof fetch = fetch,
  checkHour = 12,
  source?: GfsSourceMode,
): Promise<{ dateYmd: string; cycleHh: string; baseUrl: string }> {
  const baseUrls = resolveGfsBaseUrls(source);
  // Check backwards in 6-hour increments starting from the most recent UTC 6h boundary
  const utcMs = now.getTime();
  const sixHoursMs = 6 * 3600 * 1000;
  const latestBoundary = Math.floor(utcMs / sixHoursMs) * sixHoursMs;

  for (let step = 0; step < 8; step++) {
    const candidate = new Date(latestBoundary - step * sixHoursMs);
    const y = candidate.getUTCFullYear();
    const m = String(candidate.getUTCMonth() + 1).padStart(2, "0");
    const d = String(candidate.getUTCDate()).padStart(2, "0");
    const hh = String(candidate.getUTCHours()).padStart(2, "0");
    const dateYmd = `${y}${m}${d}`;
    const idxKey = gfsIdxKey(dateYmd, hh, checkHour);

    for (const base of baseUrls) {
      const url = `${base}/${idxKey}`;
      try {
        const res = await fetchWithRetry(url, { method: "HEAD" }, fetchFn, 2, 150);
        if (res.ok) {
          return { dateYmd, cycleHh: hh, baseUrl: base };
        }
      } catch {
        // Fall through to next mirror or earlier cycle
      }
    }
  }
  throw new Error(
    `Could not locate an available NOAA GFS 0.25deg cycle with f${String(checkHour).padStart(3, "0")} in the last 48 hours`,
  );
}
