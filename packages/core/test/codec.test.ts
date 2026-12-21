import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  AU_EAST_REGION,
  AU_WEST_REGION,
  assertCWX1GridDimensions,
  CWX1_FLAG_MISSING_SENTINELS,
  CWX1_HEADER_BYTES,
  combinePrecip6Hr,
  decodeCWX1,
  decodeCWX1Header,
  detectRegionForCoordinate,
  encodeCWX1,
  expectedCWX1ByteLength,
  EXTENDED_VARIABLES,
  getRegionProfile,
  NZ_REGION,
  OCEANIA_REGION,
  SW_PACIFIC_REGION,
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

    // flags: 0 rejects non-finite values at encode time so missing data can never silently corrupt
    expect(() =>
      encodeCWX1({
        width: 1,
        height: 1,
        forecastHour: 0,
        validEpochSec: 1797660000n,
        prmsl: new Float32Array([Number.NaN]),
        u10: new Float32Array([0]),
        v10: new Float32Array([0]),
        apcp: new Float32Array([0]),
        flags: 0,
      }),
    ).toThrow(/requires CWX1_FLAG_MISSING_SENTINELS/);

    // flags: 0 succeeds on strictly finite grids
    const finiteOnly = encodeCWX1({
      width: 1,
      height: 1,
      forecastHour: 0,
      validEpochSec: 1797660000n,
      prmsl: new Float32Array([1012.5]),
      u10: new Float32Array([3.2]),
      v10: new Float32Array([-1.4]),
      apcp: new Float32Array([0.5]),
      flags: 0,
    });
    const decodedFinite = decodeCWX1(finiteOnly);
    expect(decodedFinite.header.flags).toBe(0);
    expect(decodedFinite.prmsl[0]).toBeCloseTo(1012.5, 1);
    expect(decodedFinite.apcp[0]).toBeCloseTo(0.5, 1);
  });

  test("validates reserved flags, reserved bytes, zero dimensions, and region grid match", () => {
    const valid = encodeCWX1({
      width: 2,
      height: 2,
      forecastHour: 6,
      validEpochSec: 1797660000n,
      prmsl: new Float32Array([1010, 1011, 1012, 1013]),
      u10: new Float32Array([0, 0, 0, 0]),
      v10: new Float32Array([0, 0, 0, 0]),
      apcp: new Float32Array([0, 0, 0, 0]),
    });

    // Reserved flag bit set -> reject
    const badFlags = new Uint8Array(valid);
    new DataView(badFlags.buffer).setUint16(6, 0x0002, true);
    expect(() => decodeCWX1Header(badFlags)).toThrow(/reserved flag bits/);

    // Zero width -> reject
    const zeroWidth = new Uint8Array(valid);
    new DataView(zeroWidth.buffer).setUint16(8, 0, true);
    expect(() => decodeCWX1Header(zeroWidth)).toThrow(/invalid grid dimensions/);

    // Non-zero reserved byte 24..31 -> reject
    const badReserved = new Uint8Array(valid);
    badReserved[28] = 0xff;
    expect(() => decodeCWX1Header(badReserved)).toThrow(/reserved header byte 28/);

    // Region grid dimension assertion
    const header = decodeCWX1Header(valid);
    expect(() => assertCWX1GridDimensions(header, { width: 2, height: 2 })).not.toThrow();
    expect(() => assertCWX1GridDimensions(header, NZ_REGION.grid)).toThrow(/grid dimension mismatch/);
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

  test("encodes and decodes 6-plane extended CWX1 frames with tmp2m (int16) and tcdc (uint8)", () => {
    expect(expectedCWX1ByteLength(161, 97, 6)).toBe(32 + 161 * 97 * 11);
    expect(expectedCWX1ByteLength(161, 97, EXTENDED_VARIABLES)).toBe(171_819);

    const encoded = encodeCWX1({
      width: 2,
      height: 2,
      forecastHour: 12,
      validEpochSec: 1797660000n,
      prmsl: new Float32Array([1012.3, 1008.4, 1015.0, 999.2]),
      u10: new Float32Array([4.5, -2.1, 0, 12.0]),
      v10: new Float32Array([-3.2, 1.5, 0, -8.4]),
      apcp: new Float32Array([0, 1.4, 0.2, 8.6]),
      tmp2m: new Float32Array([21.4, -3.5, Number.NaN, 34.8]),
      tcdc: new Float32Array([0, 48, 100, Number.NaN]),
    });
    expect(encoded.byteLength).toBe(32 + 4 * 11);

    // Auto-detects 6-plane layout without explicit variables arg
    const decoded = decodeCWX1(encoded);
    expect(decoded.header.varCount).toBe(6);
    expect(decoded.tmp2m).toBeDefined();
    expect(decoded.tcdc).toBeDefined();
    expect(decoded.tmp2m![0]).toBeCloseTo(21.4, 1);
    expect(decoded.tmp2m![1]).toBeCloseTo(-3.5, 1);
    expect(Number.isNaN(decoded.tmp2m![2])).toBe(true);
    expect(decoded.tmp2m![3]).toBeCloseTo(34.8, 1);
    expect(decoded.tcdc![0]).toBe(0);
    expect(decoded.tcdc![1]).toBe(48);
    expect(decoded.tcdc![2]).toBe(100);
    expect(Number.isNaN(decoded.tcdc![3])).toBe(true);
  });
});

describe("multi-region profiles (NZ, AU East, AU West, SW Pacific, Oceania)", () => {
  test("resolves region profiles by slug/ID and detects region from WGS84 coordinates", () => {
    expect(getRegionProfile("nz")).toEqual(NZ_REGION);
    expect(getRegionProfile("AU_EAST")).toEqual(AU_EAST_REGION);
    expect(getRegionProfile("au-west")).toEqual(AU_WEST_REGION);
    expect(getRegionProfile("sw-pacific")).toEqual(SW_PACIFIC_REGION);
    expect(getRegionProfile("oceania")).toEqual(OCEANIA_REGION);
    expect(getRegionProfile("unknown")).toBeNull();

    expect(detectRegionForCoordinate(174.78, -41.29)?.slug).toBe("nz");         // Wellington
    expect(detectRegionForCoordinate(-176.55, -43.95)?.slug).toBe("nz");        // Chatham Islands (antimeridian)
    expect(detectRegionForCoordinate(151.21, -33.87)?.slug).toBe("au-east");    // Sydney (overlap -> closer to AU East)
    expect(detectRegionForCoordinate(145.77, -16.92)?.slug).toBe("au-east");    // Cairns (North Queensland)
    expect(detectRegionForCoordinate(147.33, -42.88)?.slug).toBe("au-east");    // Hobart
    expect(detectRegionForCoordinate(115.86, -31.95)?.slug).toBe("au-west");    // Perth
    expect(detectRegionForCoordinate(130.84, -12.46)?.slug).toBe("au-west");    // Darwin
    expect(detectRegionForCoordinate(178.44, -18.14)?.slug).toBe("sw-pacific"); // Suva, Fiji
    expect(detectRegionForCoordinate(-159.78, -21.21)?.slug).toBe("sw-pacific");// Rarotonga, Cook Islands (antimeridian)
    expect(detectRegionForCoordinate(145.0, -50.0)?.slug).toBe("oceania");      // Southern Ocean fallback (0.50deg)
    expect(detectRegionForCoordinate(0, 0)).toBeNull();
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
