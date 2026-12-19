/// <reference lib="webworker" />

import init, {
  contourPolygonsFromGrid,
  isolinesFromGrid,
  lerpGridFrames,
  sampleGridBilinear,
  spatialCoreVersion,
} from "@cosmkiwi/edge-spatial-wasm/web";
import {
  combinePrecip6Hr,
  decodeCWX1,
  type DecodedWeatherFrame,
  type WeatherManifest,
} from "@cosmkiwi/nz-weather";
import type {
  IsolinePayload,
  PinSample,
  RainBandPayload,
  WindBarbPayload,
  WorkerRequest,
  WorkerResponse,
} from "./protocol.ts";

const ISOBAR_LEVELS = new Float32Array(
  Array.from({ length: 27 }, (_, i) => 948 + i * 4), // 948..1052 hPa every 4 hPa
);

// MetVUW-inspired 6-hour accumulated rainfall wash bands (mm)
const RAIN_THRESHOLDS = new Float32Array([0.5, 2, 5, 10, 20, 50, 500]);

let manifest: WeatherManifest | null = null;
const frames = new Map<number, DecodedWeatherFrame>();
const rain6HrCache = new Map<number, Float32Array>();
let sortedHours: number[] = [];

function post(msg: WorkerResponse, transfers: Transferable[] = []) {
  self.postMessage(msg, transfers);
}

function rebuildRain6HrCache() {
  sortedHours = [...frames.keys()].sort((a, b) => a - b);
  rain6HrCache.clear();
  for (let i = 0; i < sortedHours.length; i++) {
    const h = sortedHours[i]!;
    const curr = frames.get(h)!;
    const prevHour = i > 0 ? sortedHours[i - 1]! : null;
    const prev = prevHour !== null && h - prevHour === 3 ? frames.get(prevHour)! : null;
    rain6HrCache.set(h, combinePrecip6Hr(prev ? prev.apcp : null, curr.apcp));
  }
}

function bracketHours(hourFloat: number): { hA: number; hB: number; t: number } | null {
  if (sortedHours.length === 0) return null;
  const first = sortedHours[0]!;
  const last = sortedHours[sortedHours.length - 1]!;
  if (hourFloat <= first) return { hA: first, hB: first, t: 0 };
  if (hourFloat >= last) return { hA: last, hB: last, t: 0 };

  let lo = 0;
  let hi = sortedHours.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (sortedHours[mid]! <= hourFloat) lo = mid;
    else hi = mid;
  }
  const hA = sortedHours[lo]!;
  const hB = sortedHours[hi]!;
  const t = hB === hA ? 0 : (hourFloat - hA) / (hB - hA);
  return { hA, hB, t };
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;
  try {
    if (msg.type === "init") {
      await init();
      manifest = msg.manifest;
      frames.clear();
      rain6HrCache.clear();
      sortedHours = [];
      post({ type: "ready", spatialCoreVersion: spatialCoreVersion() });
      return;
    }

    if (msg.type === "loadFrame") {
      if (!manifest) throw new Error("Worker not initialized with manifest");
      const decoded = decodeCWX1(msg.buffer, manifest.variables);
      frames.set(msg.hour, decoded);
      rebuildRain6HrCache();
      post({ type: "frameLoaded", hour: msg.hour });
      return;
    }

    if (msg.type === "compute") {
      if (!manifest) throw new Error("Worker not initialized");
      const bracket = bracketHours(msg.hourFloat);
      if (!bracket) return;

      const { width, height, lonMin, latMin, dx, dy } = manifest.grid;
      const frameA = frames.get(bracket.hA)!;
      const frameB = frames.get(bracket.hB)!;
      const rainA = rain6HrCache.get(bracket.hA)!;
      const rainB = rain6HrCache.get(bracket.hB)!;
      const needLerp = bracket.t > 1e-4 && bracket.t < 1 - 1e-4;

      const tTotal0 = performance.now();

      const tLerp0 = performance.now();
      const prmsl = needLerp
        ? lerpGridFrames(frameA.prmsl, frameB.prmsl, bracket.t)
        : bracket.t >= 1 - 1e-4
          ? frameB.prmsl
          : frameA.prmsl;
      const rain6 = needLerp
        ? lerpGridFrames(rainA, rainB, bracket.t)
        : bracket.t >= 1 - 1e-4
          ? rainB
          : rainA;
      const u10 =
        msg.showWind || msg.pin
          ? needLerp
            ? lerpGridFrames(frameA.u10, frameB.u10, bracket.t)
            : bracket.t >= 1 - 1e-4
              ? frameB.u10
              : frameA.u10
          : null;
      const v10 =
        msg.showWind || msg.pin
          ? needLerp
            ? lerpGridFrames(frameA.v10, frameB.v10, bracket.t)
            : bracket.t >= 1 - 1e-4
              ? frameB.v10
              : frameA.v10
          : null;
      const lerpMs = performance.now() - tLerp0;

      const transfers: Transferable[] = [];

      let isolines: IsolinePayload | null = null;
      let isoMs = 0;
      let isoVertices = 0;
      if (msg.showIsobars) {
        const t0 = performance.now();
        using iso = isolinesFromGrid(prmsl, width, height, lonMin, latMin, dx, dy, ISOBAR_LEVELS);
        const levelValues = iso.levelValues;
        const lineOffsets = iso.lineOffsets;
        const vertices = iso.vertices;
        isoMs = performance.now() - t0;
        isoVertices = vertices.length / 2;
        isolines = { levelValues, lineOffsets, vertices };
        transfers.push(levelValues.buffer, lineOffsets.buffer, vertices.buffer);
      }

      let rainBands: RainBandPayload | null = null;
      let bandsMs = 0;
      let bandVertices = 0;
      if (msg.showRain) {
        const t0 = performance.now();
        using bands = contourPolygonsFromGrid(
          rain6,
          width,
          height,
          lonMin,
          latMin,
          dx,
          dy,
          RAIN_THRESHOLDS,
        );
        const bandIndices = bands.bandIndices;
        const bandMin = bands.bandMin;
        const bandMax = bands.bandMax;
        const ringOffsets = bands.ringOffsets;
        const vertices = bands.vertices;
        bandsMs = performance.now() - t0;
        bandVertices = vertices.length / 2;
        rainBands = { bandIndices, bandMin, bandMax, ringOffsets, vertices };
        transfers.push(
          bandIndices.buffer,
          bandMin.buffer,
          bandMax.buffer,
          ringOffsets.buffer,
          vertices.buffer,
        );
      }

      let windBarbs: WindBarbPayload | null = null;
      let windMs = 0;
      if (msg.showWind && u10 && v10) {
        const t0 = performance.now();
        const stride = Math.max(2, Math.round(msg.windStride));
        const cols = Math.floor((width - 2) / stride) + 1;
        const rows = Math.floor((height - 2) / stride) + 1;
        const data = new Float32Array(cols * rows * 4);
        let k = 0;
        for (let r = 1; r < height - 1; r += stride) {
          const lat = latMin + r * dy;
          const rowOff = r * width;
          for (let c = 1; c < width - 1; c += stride) {
            const idx = rowOff + c;
            const u = u10[idx]!;
            const v = v10[idx]!;
            if (!Number.isFinite(u) || !Number.isFinite(v)) continue;
            data[k++] = lonMin + c * dx;
            data[k++] = lat;
            data[k++] = u;
            data[k++] = v;
          }
        }
        const trimmed = data.slice(0, k);
        windBarbs = { data: trimmed, count: k / 4 };
        transfers.push(trimmed.buffer);
        windMs = performance.now() - t0;
      }

      let pinSample: PinSample | null = null;
      if (msg.pin && u10 && v10) {
        const { lon, lat } = msg.pin;
        pinSample = {
          prmslHpa: sampleGridBilinear(prmsl, width, height, lonMin, latMin, dx, dy, lon, lat),
          u10Ms: sampleGridBilinear(u10, width, height, lonMin, latMin, dx, dy, lon, lat),
          v10Ms: sampleGridBilinear(v10, width, height, lonMin, latMin, dx, dy, lon, lat),
          rain6HrMm: sampleGridBilinear(rain6, width, height, lonMin, latMin, dx, dy, lon, lat),
        };
      }

      const totalWasmMs = performance.now() - tTotal0;
      post(
        {
          type: "computed",
          requestId: msg.requestId,
          hourFloat: msg.hourFloat,
          isolines,
          rainBands,
          windBarbs,
          pinSample,
          telemetry: {
            lerpMs,
            isoMs,
            bandsMs,
            windMs,
            totalWasmMs,
            isoVertices,
            bandVertices,
          },
        },
        transfers,
      );
    }
  } catch (err) {
    post({
      type: "error",
      message: err instanceof Error ? err.message : String(err),
    });
  }
};
