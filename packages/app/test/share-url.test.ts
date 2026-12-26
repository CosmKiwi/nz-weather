import { describe, expect, test } from "bun:test";
import {
  buildShareUrl,
  formatUtcHourToken,
  parseShareUrl,
  resolveSharedHourFloat,
  timezoneForPin,
} from "../src/time/share-url.ts";

describe("Share URL codec & timezone helpers", () => {
  test("encodes known station pins as crisp ?place=CODE&t=...&view=... and round-trips", () => {
    const validMs = Date.UTC(2026, 11, 26, 6, 0, 0);
    const url = buildShareUrl({
      baseUrl: "https://cosm.kiwi/nz-weather/",
      pin: { lon: 144.97, lat: -37.82, label: "Melbourne" },
      viewMode: "map",
      activeRegion: "au-east",
      validEpochMs: validMs,
    });

    expect(url).toBe("https://cosm.kiwi/nz-weather/?place=MEL&t=2026-12-26T06Z&view=map");

    const parsed = parseShareUrl(new URL(url).search);
    expect(parsed.pin?.label).toBe("Melbourne");
    expect(parsed.region).toBe("au-east");
    expect(parsed.viewMode).toBe("map");
    expect(parsed.targetEpochMs).toBe(validMs);
  });

  test("encodes custom address coordinates with label and preserves oceania overview region", () => {
    const url = buildShareUrl({
      baseUrl: "https://cosm.kiwi/nz-weather/",
      pin: { lon: 144.983, lat: -37.82, label: "MCG" },
      viewMode: "forecast",
      activeRegion: "oceania",
    });

    expect(url).toContain("lat=-37.820");
    expect(url).toContain("lon=144.983");
    expect(url).toContain("label=MCG");
    expect(url).toContain("region=oceania");
    expect(url).toContain("view=forecast");
    expect(new URL(url).searchParams.has("t")).toBe(false);

    const parsed = parseShareUrl(new URL(url).search);
    expect(parsed.pin?.label).toBe("MCG");
    expect(parsed.pin?.lat).toBeCloseTo(-37.82, 2);
    expect(parsed.pin?.lon).toBeCloseTo(144.983, 2);
    expect(parsed.region).toBe("oceania");
    expect(parsed.viewMode).toBe("forecast");
  });

  test("resolveSharedHourFloat stays pinned to wall-clock UTC across GFS rollovers and falls back if past", () => {
    const targetMs = Date.UTC(2026, 11, 31, 2, 0, 0); // Thu 31 Dec 02Z
    // Run 1: issued 26 Dec 00Z -> +122h
    expect(
      resolveSharedHourFloat(targetMs, Date.UTC(2026, 11, 26, 0, 0, 0), 3, 240, 12),
    ).toBe(122);
    // Run 2 (6h later): issued 26 Dec 06Z -> +116h (same wall-clock moment!)
    expect(
      resolveSharedHourFloat(targetMs, Date.UTC(2026, 11, 26, 6, 0, 0), 3, 240, 12),
    ).toBe(116);
    // Past target (before minHour) -> falls back to Now (12)
    expect(
      resolveSharedHourFloat(Date.UTC(2026, 11, 20, 0, 0, 0), Date.UTC(2026, 11, 26, 0, 0, 0), 3, 240, 12),
    ).toBe(12);
    expect(formatUtcHourToken(targetMs)).toBe("2026-12-31T02Z");
  });

  test("timezoneForPin uses Natural Earth 10m polygons accurately across Oceania (incl. Chatham & Date Line)", () => {
    expect(timezoneForPin({ lon: 151.21, lat: -33.87 }, "au-east")).toBe("Australia/Sydney");
    expect(timezoneForPin({ lon: 144.97, lat: -37.82 }, "au-east")).toBe("Australia/Sydney");
    expect(timezoneForPin({ lon: 153.03, lat: -27.45 }, "au-east")).toBe("Australia/Brisbane");
    expect(timezoneForPin({ lon: 138.6, lat: -34.93 }, "au-east")).toBe("Australia/Adelaide");
    expect(timezoneForPin({ lon: 137.21, lat: -35.8 }, "au-east")).toBe("Australia/Adelaide"); // Kangaroo Island coastal check
    expect(timezoneForPin({ lon: 115.84, lat: -31.95 }, "au-west")).toBe("Australia/Perth");
    expect(timezoneForPin({ lon: 130.85, lat: -12.43 }, "au-west")).toBe("Australia/Darwin");
    expect(timezoneForPin({ lon: 130.84, lat: -12.46 }, "au-west")).toBe("Australia/Darwin"); // Darwin Harbour coastal check
    expect(timezoneForPin({ lon: 174.78, lat: -41.29 }, "oceania")).toBe("Pacific/Auckland");
    expect(timezoneForPin({ lon: 183.65, lat: -44.03 }, "nz")).toBe("Pacific/Chatham");
    expect(timezoneForPin({ lon: -176.35, lat: -44.03 }, "nz")).toBe("Pacific/Chatham");
    expect(timezoneForPin({ lon: 166.44, lat: -22.26 }, "sw-pacific")).toBe("Pacific/Noumea");
    expect(timezoneForPin({ lon: 178.44, lat: -18.13 }, "sw-pacific")).toBe("Pacific/Fiji");
    expect(timezoneForPin({ lon: 184.78, lat: -21.14 }, "sw-pacific")).toBe("Pacific/Tongatapu");
    expect(timezoneForPin({ lon: 189.29, lat: -14.28 }, "sw-pacific")).toBe("Pacific/Pago_Pago");
    expect(timezoneForPin({ lon: 200.21, lat: -21.2 }, "sw-pacific")).toBe("Pacific/Rarotonga");
  });
});
