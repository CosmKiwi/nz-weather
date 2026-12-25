import { describe, expect, test } from "bun:test";
import { encodeCWX1, EXTENDED_VARIABLES, type WeatherManifest } from "@cosmkiwi/nz-weather";
import { PLACE_SAMPLE_STRIDE, type WorkerResponse } from "../src/worker/protocol.ts";
import { NZ_TASMAN_PLACES } from "../src/map/places.ts";
import {
  createSpatialWorkerController,
  type SpatialWasmRuntime,
} from "../src/worker/spatial-controller.ts";

function makeManifest(region: string, width: number, height: number, lonMin: number, latMin: number): WeatherManifest {
  return {
    schemaVersion: "1.0",
    region,
    source: {
      model: "NOAA GFS 0.25deg",
      provider: "NOAA/NCEP",
      bucket: "noaa-gfs-bdp-pds",
      license: "Public Domain",
      resolutionDeg: 0.25,
      disclaimer: "test",
    },
    processing: {
      packerVersion: "0.2.5",
      sourceFormat: "GRIB2",
      rowOrderTransform: "north-to-south-to-south-to-north",
      longitudeTransform: "0-360",
      precipitationNormalization: "3-hour-incremental",
      sourceObjectPrefix: "gfs.20261221/00/atmos/",
    },
    runId: "20261221T00Z",
    issuedAt: "2026-12-21T00:00:00.000Z",
    updatedAt: "2026-12-21T05:00:00.000Z",
    expiresAt: "2026-12-21T12:00:00.000Z",
    cadenceHours: 3,
    precipBucketHours: 3,
    grid: {
      width,
      height,
      lonMin,
      latMin,
      dx: 0.25,
      dy: 0.25,
      rowOrder: "south-to-north",
      crs: "EPSG:4326",
    },
    variables: EXTENDED_VARIABLES,
    artifactPrefix: "20261221T00Z",
    frames: [],
    bundle: null,
  };
}

function makeFakeFrame(width: number, height: number, hour: number, prmslVal: number): ArrayBuffer {
  const n = width * height;
  const bytes = encodeCWX1({
    width,
    height,
    forecastHour: hour,
    validEpochSec: 1797811200n + BigInt(hour * 3600),
    prmsl: new Float32Array(n).fill(prmslVal),
    u10: new Float32Array(n).fill(2),
    v10: new Float32Array(n).fill(-1),
    apcp: new Float32Array(n).fill(0),
    tmp2m: new Float32Array(n).fill(20),
    tcdc: new Float32Array(n).fill(30),
  });
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

function createStubWasm(initGate?: Promise<void>): {
  runtime: SpatialWasmRuntime;
  getInitCount: () => number;
} {
  let initCount = 0;
  const runtime: SpatialWasmRuntime = {
    async init() {
      initCount += 1;
      if (initGate) await initGate;
    },
    spatialCoreVersion: () => "0.2.8-test",
    lerpGridFrames: (a) => a,
    sampleGridBilinear: (grid) => grid[0] ?? Number.NaN,
    isolinesFromGrid: () => ({
      levelValues: new Float32Array(0),
      lineOffsets: new Uint32Array(0),
      verticesF32: new Float32Array(0),
      free() {},
    }),
    contourPolygonsFromGrid: () => ({
      bandIndices: new Uint32Array(0),
      bandMin: new Float32Array(0),
      bandMax: new Float32Array(0),
      ringOffsets: new Uint32Array(0),
      verticesF32: new Float32Array(0),
      free() {},
    }),
  };
  return { runtime, getInitCount: () => initCount };
}

describe("SpatialWorkerController lifecycle & session isolation", () => {
  test("serializes messages while WASM init is pending and returns terminal computeSkipped when !bracket", async () => {
    let releaseInit!: () => void;
    const initGate = new Promise<void>((resolve) => {
      releaseInit = resolve;
    });
    const stub = createStubWasm(initGate);
    const posted: WorkerResponse[] = [];
    const ctrl = createSpatialWorkerController(stub.runtime, (m) => posted.push(m));

    const m1 = makeManifest("NZ", 4, 4, 150, -52);
    // Fire init + compute concurrently BEFORE WASM finishes instantiating
    const pInit = ctrl.enqueue({ type: "init", sessionId: 1, manifest: m1 });
    const pCompute = ctrl.enqueue({
      type: "compute",
      sessionId: 1,
      requestId: 10,
      hourFloat: 6,
      showIsobars: true,
      showRain: true,
      showWind: false,
      windStride: 5,
      pin: null,
    });

    releaseInit();
    await Promise.all([pInit, pCompute]);

    // Never throws "Worker not initialized"; replies in strict order with terminal computeSkipped
    expect(posted.map((m) => m.type)).toEqual(["ready", "computeSkipped"]);
    expect(posted[1]).toEqual({
      type: "computeSkipped",
      sessionId: 1,
      requestId: 10,
      reason: "no_frames",
    });
    expect(stub.getInitCount()).toBe(1);
  });

  test("rejects identical-dimension stale frames (au-east 113x113 vs au-west 113x113) by sessionId and reuses WASM", async () => {
    const stub = createStubWasm();
    const posted: WorkerResponse[] = [];
    const ctrl = createSpatialWorkerController(stub.runtime, (m) => posted.push(m));

    const auEast = makeManifest("AU_EAST", 113, 113, 132, -46);
    const auWest = makeManifest("AU_WEST", 113, 113, 110, -38);

    await ctrl.enqueue({ type: "init", sessionId: 1, manifest: auEast });
    await ctrl.enqueue({ type: "init", sessionId: 2, manifest: auWest });

    // WASM is memoized and only initialized once across region switches
    expect(stub.getInitCount()).toBe(1);
    expect(ctrl.activeSessionId).toBe(2);

    // Late frame from session 1 with IDENTICAL 113x113 dimensions must be dropped
    await ctrl.enqueue({
      type: "loadFrame",
      sessionId: 1,
      hour: 0,
      buffer: makeFakeFrame(113, 113, 0, 1001.0),
    });
    expect(ctrl.loadedFrameCount).toBe(0);

    // Stale compute from session 1 returns terminal computeSkipped(stale_session)
    await ctrl.enqueue({
      type: "compute",
      sessionId: 1,
      requestId: 42,
      hourFloat: 0,
      showIsobars: false,
      showRain: false,
      showWind: false,
      windStride: 5,
      pin: null,
    });
    expect(posted[posted.length - 1]).toEqual({
      type: "computeSkipped",
      sessionId: 1,
      requestId: 42,
      reason: "stale_session",
    });

    // Valid frame for session 2 loads and computes cleanly
    await ctrl.enqueue({
      type: "loadFrame",
      sessionId: 2,
      hour: 0,
      buffer: makeFakeFrame(113, 113, 0, 1018.5),
    });
    expect(ctrl.loadedFrameCount).toBe(1);

    await ctrl.enqueue({
      type: "compute",
      sessionId: 2,
      requestId: 43,
      hourFloat: 0,
      showIsobars: false,
      showRain: false,
      showWind: false,
      windStride: 5,
      pin: { lon: 115.86, lat: -31.95 },
    });
    const last = posted[posted.length - 1]!;
    expect(last.type).toBe("computed");
    if (last.type === "computed") {
      expect(last.sessionId).toBe(2);
      expect(last.requestId).toBe(43);
      expect(last.pinSample?.prmslHpa).toBeCloseTo(1018.5, 1);
    }
  });

  test("recovers cleanly when wasm.init() rejects transiently on first attempt", async () => {
    let attempts = 0;
    const base = createStubWasm();
    const flakyWasm: SpatialWasmRuntime = {
      ...base.runtime,
      async init() {
        attempts += 1;
        if (attempts === 1) {
          throw new Error("Transient WASM fetch failure");
        }
      },
    };
    const posted: WorkerResponse[] = [];
    const ctrl = createSpatialWorkerController(flakyWasm, (m) => posted.push(m));
    const m = makeManifest("NZ", 4, 4, 150, -52);

    await ctrl.enqueue({ type: "init", sessionId: 1, manifest: m });
    expect(posted[0]?.type).toBe("error");
    expect(attempts).toBe(1);

    // Retry on next session succeeds cleanly instead of reusing the rejected promise
    await ctrl.enqueue({ type: "init", sessionId: 2, manifest: m });
    expect(posted[1]).toEqual({
      type: "ready",
      sessionId: 2,
      spatialCoreVersion: "0.2.8-test",
    });
    expect(attempts).toBe(2);
  });

  test("places.ts has NZ coordinates for Hamilton & Queenstown and valid 3-letter codes", () => {
    const hamilton = NZ_TASMAN_PLACES.find((p) => p.name === "Hamilton");
    const queenstown = NZ_TASMAN_PLACES.find((p) => p.name === "Queenstown");
    expect(hamilton).toBeDefined();
    expect(hamilton!.code).toBe("HLZ");
    expect(hamilton!.lon).toBeGreaterThan(174);
    expect(hamilton!.lat).toBeLessThan(-37);

    expect(queenstown).toBeDefined();
    expect(queenstown!.code).toBe("ZQN");
    expect(queenstown!.lon).toBeGreaterThan(168);
    expect(queenstown!.lat).toBeLessThan(-44);

    for (const p of NZ_TASMAN_PLACES) {
      expect(p.code).toMatch(/^[A-Z]{3}$/);
      expect(p.pop).toBeGreaterThanOrEqual(0);
    }
  });

  test("compute populates transferable placeSamples for in-bounds places and skips when showPlaces is false", async () => {
    const posted: WorkerResponse[] = [];
    const { runtime } = createStubWasm();
    const ctrl = createSpatialWorkerController(runtime, (m) => posted.push(m));
    // Grid covering NZ (150..190, -52..-28) using real GridSpec fields (no lonMax/latMax)
    const m: WeatherManifest = {
      ...makeManifest("NZ", 4, 4, 150, -52),
      grid: {
        width: 4,
        height: 4,
        lonMin: 150,
        latMin: -52,
        dx: 13.34,
        dy: 8,
        rowOrder: "south-to-north",
        crs: "EPSG:4326",
      },
    };
    await ctrl.enqueue({ type: "init", sessionId: 1, manifest: m });
    await ctrl.enqueue({ type: "loadFrame", sessionId: 1, hour: 0, buffer: makeFakeFrame(4, 4, 0, 1012) });

    await ctrl.enqueue({
      type: "compute",
      sessionId: 1,
      requestId: 1,
      hourFloat: 0,
      showIsobars: false,
      showRain: false,
      showWind: false,
      showPlaces: true,
      windStride: 5,
      pin: null,
    });
    const compWith = posted.find((r) => r.type === "computed" && r.requestId === 1);
    expect(compWith?.type).toBe("computed");
    if (compWith?.type === "computed") {
      expect(compWith.placeSamples).not.toBeNull();
      expect(compWith.placeSamples!.count).toBeGreaterThan(20);
      expect(compWith.placeSamples!.data.length).toBe(
        compWith.placeSamples!.count * PLACE_SAMPLE_STRIDE,
      );
    }

    await ctrl.enqueue({
      type: "compute",
      sessionId: 1,
      requestId: 2,
      hourFloat: 0,
      showIsobars: false,
      showRain: false,
      showWind: false,
      showPlaces: false,
      windStride: 5,
      pin: null,
    });
    const compWithout = posted.find((r) => r.type === "computed" && r.requestId === 2);
    expect(compWithout?.type).toBe("computed");
    if (compWithout?.type === "computed") {
      expect(compWithout.placeSamples).toBeNull();
    }
  });
});
