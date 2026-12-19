import type { IdxEntry } from "./idx.ts";

export const NOAA_GFS_BASE_URL = "https://noaa-gfs-bdp-pds.s3.amazonaws.com";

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
): Promise<{ key: string; url: string; text: string; ms: number }> {
  const key = gfsIdxKey(dateYmd, cycleHh, forecastHour);
  const url = `${NOAA_GFS_BASE_URL}/${key}`;
  const t0 = performance.now();
  const res = await fetchFn(url);
  if (!res.ok) {
    throw new Error(`Failed to fetch ${url}: HTTP ${res.status} ${res.statusText}`);
  }
  const text = await res.text();
  return { key, url, text, ms: performance.now() - t0 };
}

export async function fetchGrib2Range(
  objectKey: string,
  entry: IdxEntry,
  fetchFn: typeof fetch = fetch,
): Promise<{ bytes: Uint8Array; rangeHeader: string; status: number; ms: number }> {
  const url = `${NOAA_GFS_BASE_URL}/${objectKey}`;
  const rangeHeader =
    entry.byteEnd !== undefined
      ? `bytes=${entry.byteStart}-${entry.byteEnd}`
      : `bytes=${entry.byteStart}-`;
  const t0 = performance.now();
  const res = await fetchFn(url, {
    headers: { Range: rangeHeader },
  });
  if (res.status !== 206 && res.status !== 200) {
    throw new Error(`HTTP Range fetch failed for ${url} (${rangeHeader}): HTTP ${res.status}`);
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  return { bytes, rangeHeader, status: res.status, ms: performance.now() - t0 };
}

/**
 * Finds the most recent available GFS 0.25deg cycle that has at least `checkHour` published.
 */
export async function findLatestAvailableGfsCycle(
  now = new Date(),
  fetchFn: typeof fetch = fetch,
  checkHour = 12,
): Promise<{ dateYmd: string; cycleHh: string }> {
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
    const url = `${NOAA_GFS_BASE_URL}/${gfsIdxKey(dateYmd, hh, checkHour)}`;
    const res = await fetchFn(url, { method: "HEAD" });
    if (res.ok) {
      return { dateYmd, cycleHh: hh };
    }
  }
  throw new Error(
    `Could not locate an available NOAA GFS 0.25deg cycle with f${String(checkHour).padStart(3, "0")} in the last 48 hours`,
  );
}
