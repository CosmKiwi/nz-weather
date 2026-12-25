import { describe, expect, test } from "bun:test";
import {
  buildDailyForecastCards,
  computeSunTimes,
  findNowSample,
  interpolateHourlyTemp,
  pickWeatherIcon,
} from "../src/time/forecast-cards.ts";
import { buildSkySpells, type PointTimelineSample } from "../src/time/spells.ts";

describe("Daily forecast cards & Sky spells", () => {
  const ISSUED_MS = Date.parse("2026-12-20T12:00:00Z"); // Mon 21 Dec 01:00 NZDT
  const NOW_MS = Date.parse("2026-12-20T20:00:00Z"); // Mon 21 Dec 09:00 NZDT

  test("groups 3-hourly samples into Morning/Afternoon/Evening/Overnight cards with Hi/Lo C and km/h wind", () => {
    const samples: PointTimelineSample[] = [
      { hour: 0, rain3HrMm: 0.0, windKnots: 5, windFromDeg: 315, tmp2mC: 14.2, tcdcPct: 10 },  // 01:00 overnight
      { hour: 6, rain3HrMm: 0.0, windKnots: 8, windFromDeg: 320, tmp2mC: 17.5, tcdcPct: 15 },  // 07:00 morning
      { hour: 12, rain3HrMm: 0.1, windKnots: 12, windFromDeg: 310, tmp2mC: 22.8, tcdcPct: 20 }, // 13:00 afternoon
      { hour: 18, rain3HrMm: 2.4, windKnots: 16, windFromDeg: 180, tmp2mC: 18.1, tcdcPct: 85 }, // 19:00 evening
      { hour: 30, rain3HrMm: 0.0, windKnots: 6, windFromDeg: 90, tmp2mC: 20.0, tcdcPct: 40 },   // Tue 07:00 morning
      { hour: 36, rain3HrMm: 0.0, windKnots: 10, windFromDeg: 90, tmp2mC: 24.4, tcdcPct: 12 },  // Tue 13:00 afternoon
    ];

    const cards = buildDailyForecastCards(samples, ISSUED_MS, "nz", NOW_MS);
    expect(cards).toHaveLength(2);

    const today = cards[0]!;
    expect(today.title).toBe("Today");
    expect(today.shortLabel).toBe("Today");
    expect(today.dayIndex).toBe(0);
    expect(today.isExtended).toBe(false);
    expect(today.highC).toBe(23);
    expect(today.lowC).toBe(14);
    expect(today.totalRainMm).toBeCloseTo(2.5, 1);
    expect(today.parts.map((p) => p.key)).toEqual(["morning", "afternoon", "evening", "overnight"]);
    expect(today.parts[0]!.icon).toBe("sun");
    expect(today.parts[2]!.icon).toBe("light-rain");
    expect(today.parts[3]!.icon).toBe("moon"); // Clear overnight -> crescent moon
    expect(today.parts[2]!.windText).toContain("km/h S");
    expect(today.summary).toContain("evening showers");

    const tomorrow = cards[1]!;
    expect(tomorrow.title).toBe("Tomorrow");
    expect(tomorrow.shortLabel).toBe("Tue 22");
    expect(tomorrow.highC).toBe(24);
    expect(tomorrow.totalRainMm).toBe(0);
    expect(tomorrow.icon).toBe("partly-cloudy");

    // findNowSample selects hour 6 (07:00 NZDT, closest to 09:00 NZDT NOW_MS)
    const now = findNowSample(samples, ISSUED_MS, "nz", NOW_MS);
    expect(now?.sample.hour).toBe(6);
    expect(now?.isNight).toBe(false);

    // 24-hour temperature ribbon points (anchored 0..24) & interpolation
    expect(today.hourlyTemps.map((p) => p.hourOfDay)).toEqual([0, 1, 7, 13, 19, 24]);
    const midMorning = interpolateHourlyTemp(today.hourlyTemps, 10);
    expect(midMorning?.tempC).toBeCloseTo((17.5 + 22.8) / 2, 2);

    // Astronomical sunrise/sunset for Wellington on summer solstice (2026-12-21 NZDT)
    const sun = computeSunTimes("2026-12-21", -41.2865, 174.7762, "Pacific/Auckland");
    expect(sun.sunriseHour).not.toBeNull();
    expect(sun.sunsetHour).not.toBeNull();
    expect(sun.sunriseHour!).toBeGreaterThan(5.5);
    expect(sun.sunriseHour!).toBeLessThan(6.1);
    expect(sun.sunsetHour!).toBeGreaterThan(20.6);
    expect(sun.sunsetHour!).toBeLessThan(21.2);
  });

  test("day icon aligns with period rain thresholds so trace drizzle across periods stays cloudy", () => {
    // All 4 samples on the same local AU East day (UTC+11): 02:00, 08:00, 14:00, 20:00
    // 0.2 + 0.1 + 0.0 + 0.2 = 0.5 mm total, but no 6-hour period reaches 0.4 mm
    const traceSamples: PointTimelineSample[] = [
      { hour: 21, rain3HrMm: 0.2, windKnots: 4, tmp2mC: 17, tcdcPct: 75 }, // overnight
      { hour: 27, rain3HrMm: 0.2, windKnots: 5, tmp2mC: 21, tcdcPct: 60 }, // morning
      { hour: 33, rain3HrMm: 0.1, windKnots: 8, tmp2mC: 23, tcdcPct: 45 }, // afternoon
      { hour: 39, rain3HrMm: 0.0, windKnots: 6, tmp2mC: 20, tcdcPct: 20 }, // evening
    ];
    const cards = buildDailyForecastCards(
      traceSamples,
      Date.parse("2026-12-20T18:00:00Z"),
      "au-east",
      Date.parse("2026-12-21T00:00:00Z"),
    );
    expect(cards.length).toBe(1);
    const day = cards[0]!;
    expect(day.totalRainMm).toBe(0.5);
    expect(day.icon).not.toBe("light-rain");
    expect(day.icon).not.toBe("heavy-rain");
  });

  test("pickWeatherIcon classifies day & night sky and rain states", () => {
    expect(pickWeatherIcon(0, 10)).toBe("sun");
    expect(pickWeatherIcon(0, 45)).toBe("partly-cloudy");
    expect(pickWeatherIcon(0, 10, true)).toBe("moon");
    expect(pickWeatherIcon(0, 45, true)).toBe("partly-cloudy-night");
    expect(pickWeatherIcon(0, 85, true)).toBe("cloud");
    expect(pickWeatherIcon(1.2, 90, true)).toBe("light-rain");
    expect(pickWeatherIcon(6.0, 100)).toBe("heavy-rain");
  });

  test("buildSkySpells groups contiguous sunny/partly/cloudy periods and returns [] when tcdc is absent", () => {
    const noCloud: PointTimelineSample[] = [
      { hour: 0, rain3HrMm: 0, windKnots: 5 },
      { hour: 3, rain3HrMm: 0, windKnots: 5 },
    ];
    expect(buildSkySpells(noCloud, ISSUED_MS, 0, 3)).toEqual([]);

    const withCloud: PointTimelineSample[] = [
      { hour: 0, rain3HrMm: 0, windKnots: 5, tcdcPct: 10 },
      { hour: 3, rain3HrMm: 0, windKnots: 5, tcdcPct: 15 }, // sunny
      { hour: 6, rain3HrMm: 0, windKnots: 5, tcdcPct: 50 }, // partly
      { hour: 9, rain3HrMm: 0, windKnots: 5, tcdcPct: 90 }, // cloudy
    ];
    const sky = buildSkySpells(withCloud, ISSUED_MS, 0, 9);
    expect(sky.map((s) => s.band)).toEqual(["sunny", "partly", "cloudy"]);
  });
});
