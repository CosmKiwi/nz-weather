import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  contourPolygonsFromGrid,
  initSync,
  isolinesFromGrid,
  lerpGridFrames,
  sampleGridBilinear,
  spatialCoreVersion,
} from "@cosmkiwi/edge-spatial-wasm/web";
import {
  combinePrecip6Hr,
  decodeCWX1,
  windFromUV,
  type WeatherManifest,
} from "../src/index.ts";

const WASM_PATH = join(
  dirname(fileURLToPath(import.meta.resolve("@cosmkiwi/edge-spatial-wasm/web"))),
  "edge_spatial_wasm_bg.wasm",
);

initSync({ module: readFileSync(WASM_PATH) });

const RUN_DIR = join(import.meta.dir, "..", "..", "..", "out", "run");
const MANIFEST_PATH = join(RUN_DIR, "manifest.json");
const hasPackedRun = existsSync(MANIFEST_PATH);

describe("@cosmkiwi/edge-spatial-wasm synthetic smoke test (always runs in CI)", () => {
  test("executes sampleGridBilinear, lerpGridFrames, isolinesFromGrid, and contourPolygonsFromGrid", () => {
    const w = 10;
    const h = 10;
    const gridA = new Float32Array(w * h);
    const gridB = new Float32Array(w * h);
    for (let r = 0; r < h; r++) {
      for (let c = 0; c < w; c++) {
        gridA[r * w + c] = 1000 + c * 2 + r;
        gridB[r * w + c] = 1004 + c * 2 + r;
      }
    }

    const mid = lerpGridFrames(gridA, gridB, 0.5);
    expect(mid[0]).toBeCloseTo(1002, 4);

    // Antimeridian check: grid spans 175..184°E, sample at -178° (== 182°E)
    const pPos = sampleGridBilinear(mid, w, h, 175, -45, 1, 1, 182, -40);
    const pNeg = sampleGridBilinear(mid, w, h, 175, -45, 1, 1, -178, -40);
    expect(pNeg).toBeCloseTo(pPos, 4);

    using iso = isolinesFromGrid(mid, w, h, 175, -45, 1, 1, new Float32Array([1010, 1014]));
    expect(iso.levelValues.length).toBeGreaterThan(0);
    expect(iso.verticesF32.length).toBeGreaterThan(0);

    using bands = contourPolygonsFromGrid(mid, w, h, 175, -45, 1, 1, new Float32Array([1008, 1016, 1030]));
    expect(bands.bandIndices.length).toBeGreaterThan(0);
    expect(bands.verticesF32.length).toBeGreaterThan(0);
  });
});

if (hasPackedRun) {
  describe("Gate 2: @cosmkiwi/edge-spatial-wasm on real NZ GFS frames", () => {
    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as WeatherManifest;
    const { width, height, lonMin, latMin, dx, dy } = manifest.grid;

  function loadFrame(hour: number) {
    const entry = manifest.frames.find((f) => f.hour === hour);
    if (!entry) throw new Error(`Frame f${String(hour).padStart(3, "0")} not in manifest`);
    const bytes = new Uint8Array(readFileSync(join(RUN_DIR, entry.path)));
    const sha = createHash("sha256").update(bytes).digest("hex");
    expect(sha).toBe(entry.sha256);
    expect(bytes.byteLength).toBe(entry.bytes);
    return decodeCWX1(bytes, manifest.variables);
  }

  test("verifies all packed frames SHA-256 and spatialCoreVersion", () => {
    const ver = spatialCoreVersion();
    expect(ver.length).toBeGreaterThan(0);
    for (const f of manifest.frames) {
      loadFrame(f.hour);
    }
    console.log(
      `\n[Gate 2] cosmkiwi-spatial-core v${ver} | verified ${manifest.frames.length} frames for ${manifest.runId}`,
    );
  });

  test("row-order alignment: sampleGridBilinear matches exact S->N cell index at Wellington grid node", () => {
    const f006 = loadFrame(6);
    // Wellington grid node: lat = -41.25 -> row = (-41.25 - -52.0)/0.25 = 43
    // lon = 174.75 -> col = (174.75 - 150.0)/0.25 = 99
    const directCell = f006.prmsl[43 * width + 99]!;
    const sampled = sampleGridBilinear(f006.prmsl, width, height, lonMin, latMin, dx, dy, 174.75, -41.25);
    expect(sampled).toBeCloseTo(directCell, 4);

    // Also verify Auckland (-36.75, 174.75 -> row 61, col 99)
    const aklCell = f006.prmsl[61 * width + 99]!;
    const aklSampled = sampleGridBilinear(f006.prmsl, width, height, lonMin, latMin, dx, dy, 174.75, -36.75);
    expect(aklSampled).toBeCloseTo(aklCell, 4);
  });

  test("sampleGridBilinear at NZ cities & Chatham Islands antimeridian check", () => {
    const f006 = loadFrame(6);
    const cities = [
      { name: "Wellington", lon: 174.7762, lat: -41.2865 },
      { name: "Auckland", lon: 174.7633, lat: -36.8485 },
      { name: "Christchurch", lon: 172.6362, lat: -43.5321 },
      { name: "Chatham (183.45E)", lon: 183.45, lat: -43.95 },
    ];

    for (const c of cities) {
      const p = sampleGridBilinear(f006.prmsl, width, height, lonMin, latMin, dx, dy, c.lon, c.lat);
      const u = sampleGridBilinear(f006.u10, width, height, lonMin, latMin, dx, dy, c.lon, c.lat);
      const v = sampleGridBilinear(f006.v10, width, height, lonMin, latMin, dx, dy, c.lon, c.lat);
      const r = sampleGridBilinear(f006.apcp, width, height, lonMin, latMin, dx, dy, c.lon, c.lat);
      expect(p).toBeGreaterThan(940);
      expect(p).toBeLessThan(1060);
      expect(Number.isFinite(u)).toBe(true);
      expect(Number.isFinite(v)).toBe(true);
      expect(r).toBeGreaterThanOrEqual(0);
      const w = windFromUV(u, v);
      console.log(
        `  [f006 ${c.name.padEnd(17)}] ${p.toFixed(1)} hPa | wind ${w.speedKnots.toFixed(1)} kt from ${Math.round(w.fromDeg)}° | 3hr rain ${r.toFixed(1)} mm`,
      );
    }

    // Pathfinder check: does sampleGridBilinear auto-wrap -176.55 -> 183.45 on a 150..190 grid?
    const chathamPos = sampleGridBilinear(f006.prmsl, width, height, lonMin, latMin, dx, dy, 183.45, -43.95);
    const chathamNeg = sampleGridBilinear(f006.prmsl, width, height, lonMin, latMin, dx, dy, -176.55, -43.95);
    console.log(
      `  [Antimeridian check] lon=183.45 -> ${chathamPos.toFixed(2)} hPa | lon=-176.55 -> ${Number.isNaN(chathamNeg) ? "NaN (caller must wrap <0 -> +360)" : `${chathamNeg.toFixed(2)} hPa (auto-wrapped!)`}`,
    );
  });

  test("isolinesFromGrid extracts valid 4 hPa MSLP isobars inside NZ/Tasman bounds", () => {
    const f006 = loadFrame(6);
    const levels: number[] = [];
    for (let hpa = 952; hpa <= 1048; hpa += 4) levels.push(hpa);

    using iso = isolinesFromGrid(
      f006.prmsl,
      width,
      height,
      lonMin,
      latMin,
      dx,
      dy,
      new Float32Array(levels),
    );

    const numLines = iso.levelValues.length;
    const vertsF32 = iso.verticesF32;
    const numVerts = vertsF32.length / 2;
    expect(numLines).toBeGreaterThan(0);
    expect(numVerts).toBeGreaterThan(100);
    expect(iso.lineOffsets.length).toBe(numLines + 1);

    for (let i = 0; i < vertsF32.length; i += 2) {
      const x = vertsF32[i]!;
      const y = vertsF32[i + 1]!;
      expect(x).toBeGreaterThanOrEqual(lonMin - 1e-4);
      expect(x).toBeLessThanOrEqual(lonMin + (width - 1) * dx + 1e-4);
      expect(y).toBeGreaterThanOrEqual(latMin - 1e-4);
      expect(y).toBeLessThanOrEqual(latMin + (height - 1) * dy + 1e-4);
    }

    console.log(
      `  [Isolines f006] ${numLines} polylines, ${numVerts} vertices (${(vertsF32.byteLength / 1024).toFixed(1)} KB Float32)`,
    );
  });

  test("contourPolygonsFromGrid extracts watertight 6-hr rainfall bands", () => {
    const f003 = loadFrame(3);
    const f006 = loadFrame(6);
    const rain6hr = combinePrecip6Hr(f003.apcp, f006.apcp);
    const thresholds = new Float32Array([0.5, 2, 5, 10, 20, 50, 500]);

    using bands = contourPolygonsFromGrid(
      rain6hr,
      width,
      height,
      lonMin,
      latMin,
      dx,
      dy,
      thresholds,
    );

    const numRings = bands.bandIndices.length;
    const vertsF32 = bands.verticesF32;
    const numVerts = vertsF32.length / 2;
    expect(numRings).toBeGreaterThan(0);
    expect(numVerts).toBeGreaterThan(50);
    expect(bands.ringOffsets.length).toBe(numRings + 1);

    for (let i = 0; i < vertsF32.length; i += 2) {
      const x = vertsF32[i]!;
      const y = vertsF32[i + 1]!;
      expect(x).toBeGreaterThanOrEqual(lonMin - 1e-4);
      expect(x).toBeLessThanOrEqual(lonMin + (width - 1) * dx + 1e-4);
      expect(y).toBeGreaterThanOrEqual(latMin - 1e-4);
      expect(y).toBeLessThanOrEqual(latMin + (height - 1) * dy + 1e-4);
    }

    console.log(
      `  [Rain Bands f003+f006] ${numRings} rings, ${numVerts} vertices (${(vertsF32.byteLength / 1024).toFixed(1)} KB Float32)`,
    );
  });

  test("lerpGridFrames + 100-frame 60 FPS scrubbing micro-benchmark", () => {
    const f003 = loadFrame(3);
    const f006 = loadFrame(6);
    const f009 = loadFrame(9);
    const rainA = combinePrecip6Hr(f003.apcp, f006.apcp);
    const rainB = combinePrecip6Hr(f006.apcp, f009.apcp);

    const p0 = lerpGridFrames(f006.prmsl, f009.prmsl, 0.0);
    const pHalf = lerpGridFrames(f006.prmsl, f009.prmsl, 0.5);
    const p1 = lerpGridFrames(f006.prmsl, f009.prmsl, 1.0);
    expect(p0[0]).toBeCloseTo(f006.prmsl[0]!, 4);
    expect(p1[0]).toBeCloseTo(f009.prmsl[0]!, 4);
    expect(pHalf[0]).toBeCloseTo((f006.prmsl[0]! + f009.prmsl[0]!) * 0.5, 4);

    const levels = new Float32Array(
      Array.from({ length: 25 }, (_, i) => 952 + i * 4),
    );
    const rainThresholds = new Float32Array([0.5, 2, 5, 10, 20, 50, 500]);

    const times: number[] = [];
    const N = 100;
    for (let i = 0; i < N; i++) {
      const t = i / (N - 1);
      const t0 = performance.now();
      const prmsl = lerpGridFrames(f006.prmsl, f009.prmsl, t);
      const rain = lerpGridFrames(rainA, rainB, t);
      using iso = isolinesFromGrid(prmsl, width, height, lonMin, latMin, dx, dy, levels);
      using bands = contourPolygonsFromGrid(rain, width, height, lonMin, latMin, dx, dy, rainThresholds);
      // Access Float32 buffers to measure real WASM -> JS transfer
      const _v1 = iso.verticesF32;
      const _v2 = bands.verticesF32;
      const _p = sampleGridBilinear(prmsl, width, height, lonMin, latMin, dx, dy, 174.7762, -41.2865);
      if (_v1.length === -1 || _v2.length === -1 || Number.isNaN(_p)) throw new Error("unreachable");
      times.push(performance.now() - t0);
    }

    times.sort((a, b) => a - b);
    const mean = times.reduce((a, b) => a + b, 0) / times.length;
    const p50 = times[Math.floor(times.length * 0.5)]!;
    const p95 = times[Math.floor(times.length * 0.95)]!;
    const max = times[times.length - 1]!;
    console.log(
      `  [Scrub Bench 100 frames] mean=${mean.toFixed(2)}ms | p50=${p50.toFixed(2)}ms | p95=${p95.toFixed(2)}ms | max=${max.toFixed(2)}ms (60 FPS budget = 16.67ms)`,
    );
    expect(p50).toBeLessThan(16.67);
    expect(p95).toBeLessThan(22);
  });
});
}
