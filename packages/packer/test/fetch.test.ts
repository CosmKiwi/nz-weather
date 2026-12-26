import { describe, expect, test } from "bun:test";
import {
  fetchIdxText,
  findLatestAvailableGfsCycle,
  NOAA_GFS_GCS_BASE_URL,
  NOAA_GFS_S3_BASE_URL,
} from "../src/fetch.ts";

describe("findLatestAvailableGfsCycle", () => {
  test("walks backwards across UTC midnight (00Z -> 18Z previous day)", async () => {
    const requestedUrls: string[] = [];
    const mockFetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      requestedUrls.push(url);
      // 2026-12-20 00Z not ready yet, 2026-12-19 18Z is ready
      const ok = url.includes("gfs.20261219/18/atmos/gfs.t18z.pgrb2.0p25.f240.idx");
      return new Response(null, { status: ok ? 200 : 404 });
    }) as unknown as typeof fetch;

    const now = new Date("2026-12-20T02:15:00Z");
    const cycle = await findLatestAvailableGfsCycle(now, mockFetch, 240, "s3");

    expect(cycle).toEqual({
      dateYmd: "20261219",
      cycleHh: "18",
      baseUrl: NOAA_GFS_S3_BASE_URL,
    });
    expect(requestedUrls).toHaveLength(2);
    expect(requestedUrls[0]).toContain("gfs.20261220/00/atmos/gfs.t00z.pgrb2.0p25.f240.idx");
    expect(requestedUrls[1]).toContain("gfs.20261219/18/atmos/gfs.t18z.pgrb2.0p25.f240.idx");
  });

  test("falls back from GCS to S3 in auto mode and retries transient 503s", async () => {
    const seen: string[] = [];
    let s3Attempts = 0;
    const mockFetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      seen.push(url);
      if (url.startsWith(NOAA_GFS_GCS_BASE_URL)) {
        return new Response(null, { status: 404 });
      }
      s3Attempts += 1;
      if (s3Attempts === 1) {
        return new Response(null, { status: 503 });
      }
      return new Response("1:0:d=2026122000:PRMSL:mean sea level:6 hour fcst:\n", { status: 200 });
    }) as unknown as typeof fetch;

    const res = await fetchIdxText("20261220", "00", 6, mockFetch, "auto");
    expect(res.url.startsWith(NOAA_GFS_S3_BASE_URL)).toBe(true);
    expect(seen[0]?.startsWith(NOAA_GFS_GCS_BASE_URL)).toBe(true);
    expect(s3Attempts).toBe(2);
  });

  test("throws cleanly after 8 missed cycles", async () => {
    let calls = 0;
    const mockFetch = (async () => {
      calls++;
      return new Response(null, { status: 404 });
    }) as unknown as typeof fetch;

    await expect(
      findLatestAvailableGfsCycle(new Date("2026-12-20T12:00:00Z"), mockFetch, 12, "s3"),
    ).rejects.toThrow(/Could not locate an available NOAA GFS 0.25deg cycle/);
    expect(calls).toBe(8);
  });
});
