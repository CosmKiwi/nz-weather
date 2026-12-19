import { describe, expect, test } from "bun:test";
import { combinePrecip6Hr, type DecodedWeatherFrame } from "@cosmkiwi/nz-weather";
import { FrameStore } from "../src/worker/rain-cache.ts";

function fakeFrame(hour: number, apcp: number[]): DecodedWeatherFrame {
  const n = apcp.length;
  return {
    header: {
      magic: "CWX1",
      version: 1,
      flags: 1,
      width: n,
      height: 1,
      forecastHour: hour,
      varCount: 4,
      validEpochSec: BigInt(hour * 3600),
    },
    prmsl: new Float32Array(n).fill(1013),
    u10: new Float32Array(n),
    v10: new Float32Array(n),
    apcp: new Float32Array(apcp),
  };
}

function fullRebuildReference(frames: Map<number, DecodedWeatherFrame>): Map<number, Float32Array> {
  const sorted = [...frames.keys()].sort((a, b) => a - b);
  const out = new Map<number, Float32Array>();
  for (let i = 0; i < sorted.length; i++) {
    const h = sorted[i]!;
    const curr = frames.get(h)!;
    const prevHour = i > 0 ? sorted[i - 1]! : null;
    const prev = prevHour !== null && h - prevHour === 3 ? frames.get(prevHour)! : null;
    out.set(h, combinePrecip6Hr(prev ? prev.apcp : null, curr.apcp));
  }
  return out;
}

describe("FrameStore incremental rain6HrCache", () => {
  test("matches full rebuild identically under out-of-order loads, missing neighbors, and f000", () => {
    const store = new FrameStore();

    // Load out-of-order: f006 before f003, f012 with missing f009, then f000, then f003, then f009
    const loadSequence: Array<[number, number[]]> = [
      [6, [2.0, 4.0, 0.5]],
      [12, [1.5, 0.0, 3.0]],
      [0, [0.0, 0.0, 0.0]],
      [3, [1.0, 2.5, 0.5]],
      [9, [0.5, 1.0, 2.0]],
    ];

    for (const [hour, apcp] of loadSequence) {
      store.insertFrame(hour, fakeFrame(hour, apcp));

      // After EVERY single arrival, incremental cache must equal full O(N) rebuild
      const expected = fullRebuildReference(store.frames);
      expect(store.sortedHours).toEqual([...store.frames.keys()].sort((a, b) => a - b));
      expect(store.rain6HrCache.size).toBe(expected.size);

      for (const [h, refArr] of expected) {
        const actual = store.rain6HrCache.get(h)!;
        expect(Array.from(actual)).toEqual(Array.from(refArr));
      }
    }

    // Spot-check final rolling 6-hr sums
    expect(Array.from(store.rain6HrCache.get(0)!)).toEqual([0, 0, 0]);
    expect(Array.from(store.rain6HrCache.get(3)!)).toEqual([1.0, 2.5, 0.5]);
    expect(Array.from(store.rain6HrCache.get(6)!)).toEqual([3.0, 6.5, 1.0]);
    expect(Array.from(store.rain6HrCache.get(9)!)).toEqual([2.5, 5.0, 2.5]);
    expect(Array.from(store.rain6HrCache.get(12)!)).toEqual([2.0, 1.0, 5.0]);
  });
});
