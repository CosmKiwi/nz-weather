import { describe, expect, test } from "bun:test";
import {
  convertPrmslPaToHpa,
  convertTmpKelvinToCelsius,
  normalizeApcpTo3Hr,
  normalizeTcdcPct,
} from "../src/normalize.ts";

describe("convertPrmslPaToHpa", () => {
  test("converts Pascals to hectopascals and preserves NaN", () => {
    const out = convertPrmslPaToHpa(new Float32Array([101325, 98540, Number.NaN, Number.POSITIVE_INFINITY]));
    expect(out[0]).toBeCloseTo(1013.25, 2);
    expect(out[1]).toBeCloseTo(985.4, 2);
    expect(Number.isNaN(out[2])).toBe(true);
    expect(Number.isNaN(out[3])).toBe(true);
  });
});

describe("convertTmpKelvinToCelsius & normalizeTcdcPct", () => {
  test("converts Kelvin to Celsius and clamps TCDC to [0, 100] preserving NaN", () => {
    const temps = convertTmpKelvinToCelsius(new Float32Array([273.15, 293.65, Number.NaN]));
    expect(temps[0]).toBeCloseTo(0, 2);
    expect(temps[1]).toBeCloseTo(20.5, 2);
    expect(Number.isNaN(temps[2])).toBe(true);

    const clouds = normalizeTcdcPct(new Float32Array([-5, 0, 62.4, 105, Number.NaN]));
    expect(clouds[0]).toBe(0);
    expect(clouds[1]).toBe(0);
    expect(clouds[2]).toBeCloseTo(62.4, 2);
    expect(clouds[3]).toBe(100);
    expect(Number.isNaN(clouds[4])).toBe(true);
  });
});

describe("normalizeApcpTo3Hr", () => {
  test("3-hour interval passes through values, clamps negative floats to 0, and preserves NaN", () => {
    const curr = new Float32Array([0.0, 4.25, -0.001, Number.NaN]);
    const out = normalizeApcpTo3Hr(curr, null, 3);
    expect(out[0]).toBe(0);
    expect(out[1]).toBeCloseTo(4.25, 4);
    expect(out[2]).toBe(0);
    expect(Number.isNaN(out[3])).toBe(true);
  });

  test("6-hour interval subtracts prior 3-hour accumulation, clamps tiny negative rounding to 0, and propagates NaN", () => {
    const prev3Hr = new Float32Array([2.5, 5.0, 1.0, Number.NaN, 3.0]);
    const curr6Hr = new Float32Array([6.2, 4.9999, 1.0, 4.0, Number.NaN]);
    let anomalyReported = false;
    const out = normalizeApcpTo3Hr(curr6Hr, prev3Hr, 6, {
      onNegativeAnomaly: () => {
        anomalyReported = true;
      },
    });
    expect(out[0]).toBeCloseTo(3.7, 4);
    expect(out[1]).toBe(0);
    expect(out[2]).toBe(0);
    expect(Number.isNaN(out[3])).toBe(true);
    expect(Number.isNaN(out[4])).toBe(true);
    expect(anomalyReported).toBe(false);
  });

  test("6-hour interval reports diagnostic anomaly when negative delta exceeds -0.05 mm while clamping to 0", () => {
    const prev3Hr = new Float32Array([5.0, 2.0]);
    const curr6Hr = new Float32Array([3.8, 2.5]); // cell 0 diff = -1.2 mm
    let reported: { count: number; minDiffMm: number } | null = null;
    const out = normalizeApcpTo3Hr(curr6Hr, prev3Hr, 6, {
      onNegativeAnomaly: (info) => {
        reported = info;
      },
    });
    expect(out[0]).toBe(0);
    expect(out[1]).toBeCloseTo(0.5, 4);
    expect(reported).not.toBeNull();
    expect(reported!.count).toBe(1);
    expect(reported!.minDiffMm).toBeCloseTo(-1.2, 3);
  });

  test("throws when 6-hour interval has no matching prior 3-hour frame or unsupported interval", () => {
    const curr = new Float32Array([1.0, 2.0]);
    expect(() => normalizeApcpTo3Hr(curr, null, 6)).toThrow(/without matching prior 3-hour frame/);
    expect(() => normalizeApcpTo3Hr(curr, new Float32Array([1.0]), 6)).toThrow(
      /without matching prior 3-hour frame/,
    );
    expect(() => normalizeApcpTo3Hr(curr, null, 12)).toThrow(/Unsupported APCP accumulation interval/);
  });
});
