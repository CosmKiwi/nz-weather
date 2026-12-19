import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CWX1_FLAG_MISSING_SENTINELS,
  CWX1_HEADER_BYTES,
  combinePrecip6Hr,
  decodeCWX1,
  decodeCWX1Header,
  encodeCWX1,
  expectedCWX1ByteLength,
  NZ_REGION,
  windFromUV,
} from "../src/index.ts";

const GOLDEN_PATH = join(import.meta.dir, "fixtures", "golden-2x2.cwx1");
// Independently verified with PowerShell Get-FileHash -Algorithm SHA256
const GOLDEN_SHA256 = "7c64a3bee2bc498da2e718702d54dcc0ac07e7807f136ddff33a435f9c788075";

describe("CWX1 binary codec", () => {
  test("golden-2x2.cwx1 matches independent SHA-256 and decodes exact values + NaNs", () => {
    const goldenBytes = new Uint8Array(readFileSync(GOLDEN_PATH));
    expect(goldenBytes.byteLength).toBe(64);
    expect(expectedCWX1ByteLength(2, 2, 4)).toBe(64);

    const actualHash = createHash("sha256").update(goldenBytes).digest("hex");
    expect(actualHash).toBe(GOLDEN_SHA256);

    const frame = decodeCWX1(goldenBytes);
    expect(frame.header).toEqual({
      magic: "CWX1",
      version: 1,
      flags: CWX1_FLAG_MISSING_SENTINELS,
      width: 2,
      height: 2,
      forecastHour: 6,
      varCount: 4,
      validEpochSec: 1797660000n,
    });

    expect(frame.prmsl[0]).toBeCloseTo(1013.2, 4);
    expect(frame.prmsl[1]).toBeCloseTo(998.5, 4);
    expect(Number.isNaN(frame.prmsl[2])).toBe(true);
    expect(frame.prmsl[3]).toBeCloseTo(1024.0, 4);

    expect(frame.u10[0]).toBeCloseTo(-12.5, 4);
    expect(frame.u10[1]).toBeCloseTo(0.0, 4);
    expect(frame.u10[2]).toBeCloseTo(18.3, 4);
    expect(Number.isNaN(frame.u10[3])).toBe(true);

    expect(frame.v10[0]).toBeCloseTo(5.4, 4);
    expect(frame.v10[1]).toBeCloseTo(-7.2, 4);
    expect(Number.isNaN(frame.v10[2])).toBe(true);
    expect(frame.v10[3]).toBeCloseTo(0.0, 4);

    expect(frame.apcp[0]).toBeCloseTo(0.0, 4);
    expect(frame.apcp[1]).toBeCloseTo(12.6, 4);
    expect(frame.apcp[2]).toBeCloseTo(6553.4, 3);
    expect(Number.isNaN(frame.apcp[3])).toBe(true);

    // Re-encoding the decoded values reproduces byte-identical golden fixture
    const reencoded = encodeCWX1({
      width: 2,
      height: 2,
      forecastHour: 6,
      validEpochSec: 1797660000n,
      prmsl: frame.prmsl,
      u10: frame.u10,
      v10: frame.v10,
      apcp: frame.apcp,
    });
    expect(reencoded).toEqual(goldenBytes);
  });

  test("NZ_REGION expected uncompressed frame size is 124,968 bytes", () => {
    const { width, height } = NZ_REGION.grid;
    expect(width).toBe(161);
    expect(height).toBe(97);
    expect(expectedCWX1ByteLength(width, height, 4)).toBe(CWX1_HEADER_BYTES + 161 * 97 * 4 * 2);
    expect(expectedCWX1ByteLength(width, height, 4)).toBe(124_968);
  });

  test("rejects bad magic or truncated buffer", () => {
    expect(() => decodeCWX1Header(new Uint8Array(16))).toThrow(/too short/);
    const bad = new Uint8Array(64);
    bad.set([0x4e, 0x5a, 0x57, 0x31], 0); // "NZW1" instead of "CWX1"
    expect(() => decodeCWX1Header(bad)).toThrow(/Invalid CWX1 magic/);
  });

  test("clamps out-of-range values, maps Infinity to NaN, and respects flags: 0", () => {
    const encoded = encodeCWX1({
      width: 2,
      height: 1,
      forecastHour: 3,
      validEpochSec: 1797660000n,
      prmsl: new Float32Array([5000, -5000]),
      u10: new Float32Array([Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]),
      v10: new Float32Array([0, 0]),
      apcp: new Float32Array([-5.0, 9999.0]),
    });
    const decoded = decodeCWX1(encoded);
    expect(decoded.prmsl[0]).toBeCloseTo(3276.7, 1);
    expect(decoded.prmsl[1]).toBeCloseTo(-3276.7, 1);
    expect(Number.isNaN(decoded.u10[0])).toBe(true);
    expect(Number.isNaN(decoded.u10[1])).toBe(true);
    expect(decoded.apcp[0]).toBe(0);
    expect(decoded.apcp[1]).toBeCloseTo(6553.4, 1);

    // flags: 0 disables sentinel -> NaN decoding (raw -32768 / 65535 decode numerically)
    const noSentinels = encodeCWX1({
      width: 1,
      height: 1,
      forecastHour: 0,
      validEpochSec: 1797660000n,
      prmsl: new Float32Array([Number.NaN]),
      u10: new Float32Array([0]),
      v10: new Float32Array([0]),
      apcp: new Float32Array([Number.NaN]),
      flags: 0,
    });
    const decodedRaw = decodeCWX1(noSentinels);
    expect(Number.isNaN(decodedRaw.prmsl[0])).toBe(false);
    expect(decodedRaw.prmsl[0]).toBeCloseTo(-3276.8, 1);
    expect(decodedRaw.apcp[0]).toBeCloseTo(6553.5, 1);
  });

  test("rejects plane-length mismatch and varCount mismatch", () => {
    expect(() =>
      encodeCWX1({
        width: 2,
        height: 2,
        forecastHour: 0,
        validEpochSec: 0n,
        prmsl: new Float32Array(3), // wrong length
        u10: new Float32Array(4),
        v10: new Float32Array(4),
        apcp: new Float32Array(4),
      }),
    ).toThrow(/plane length mismatch/);

    const valid = encodeCWX1({
      width: 1,
      height: 1,
      forecastHour: 0,
      validEpochSec: 0n,
      prmsl: new Float32Array([1013]),
      u10: new Float32Array([0]),
      v10: new Float32Array([0]),
      apcp: new Float32Array([0]),
    });
    // Mutate header varCount from 4 -> 3
    new DataView(valid.buffer).setUint16(14, 3, true);
    expect(() => decodeCWX1(valid)).toThrow(/varCount mismatch/);
  });
});

describe("precip & wind helpers", () => {
  test("combinePrecip6Hr sums two 3-hr planes and preserves NaN", () => {
    const prev = new Float32Array([1.2, 0.0, Number.NaN, 4.5]);
    const curr = new Float32Array([2.3, 5.1, 1.0, Number.NaN]);
    const out = combinePrecip6Hr(prev, curr);
    expect(out[0]).toBeCloseTo(3.5, 4);
    expect(out[1]).toBeCloseTo(5.1, 4);
    expect(Number.isNaN(out[2])).toBe(true);
    expect(Number.isNaN(out[3])).toBe(true);
  });

  test("windFromUV follows meteorological FROM convention", () => {
    // Wind blowing toward north (v > 0, u = 0) comes FROM the south (180°)
    const southerly = windFromUV(0, 10);
    expect(southerly.fromDeg).toBeCloseTo(180, 4);
    expect(southerly.speedKnots).toBeCloseTo(19.4384, 3);

    // Wind blowing toward east (u > 0, v = 0) comes FROM the west (270°)
    const westerly = windFromUV(10, 0);
    expect(westerly.fromDeg).toBeCloseTo(270, 4);
  });
});
