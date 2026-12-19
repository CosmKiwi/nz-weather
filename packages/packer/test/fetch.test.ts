import { describe, expect, test } from "bun:test";
import { findLatestAvailableGfsCycle } from "../src/fetch.ts";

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
    const cycle = await findLatestAvailableGfsCycle(now, mockFetch, 240);

    expect(cycle).toEqual({ dateYmd: "20261219", cycleHh: "18" });
    expect(requestedUrls).toHaveLength(2);
    expect(requestedUrls[0]).toContain("gfs.20261220/00/atmos/gfs.t00z.pgrb2.0p25.f240.idx");
    expect(requestedUrls[1]).toContain("gfs.20261219/18/atmos/gfs.t18z.pgrb2.0p25.f240.idx");
  });

  test("throws cleanly after 8 missed cycles", async () => {
    let calls = 0;
    const mockFetch = (async () => {
      calls++;
      return new Response(null, { status: 404 });
    }) as unknown as typeof fetch;

    await expect(
      findLatestAvailableGfsCycle(new Date("2026-12-20T12:00:00Z"), mockFetch, 12),
    ).rejects.toThrow(/Could not locate an available NOAA GFS 0.25deg cycle/);
    expect(calls).toBe(8);
  });
});
