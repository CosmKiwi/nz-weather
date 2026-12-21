/// <reference lib="webworker" />

import init, {
  contourPolygonsFromGrid,
  isolinesFromGrid,
  lerpGridFrames,
  sampleGridBilinear,
  spatialCoreVersion,
} from "@cosmkiwi/edge-spatial-wasm/web";
import {
  decodeCWX1,
  windFromUV,
  type WeatherManifest,
} from "@cosmkiwi/nz-weather";
import type { PointTimelineSample } from "../time/spells.ts";
import { FrameStore } from "./rain-cache.ts";
import type {
  IsolinePayload,
  PinSample,
  PressureCenter,
  RainBandPayload,
  WindBarbPayload,
  WorkerRequest,
  WorkerResponse,
} from "./protocol.ts";

const ISOBAR_LEVELS = new Float32Array(
  Array.from({ length: 27 }, (_, i) => 948 + i * 4), // 948..1052 hPa every 4 hPa
);

// MetVUW-inspired 6-hour accumulated rainfall wash bands (mm), including 0.2-0.5 mm light showers
const RAIN_THRESHOLDS = new Float32Array([0.2, 0.5, 2, 5, 10, 20, 50, 500]);

let manifest: WeatherManifest | null = null;
const store = new FrameStore();

function post(msg: WorkerResponse, transfers: Transferable[] = []) {
  self.postMessage(msg, transfers);
}

function bracketHours(hourFloat: number): { hA: number; hB: number; t: number } | null {
  const sortedHours = store.sortedHours;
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

/**
 * Detects synoptic High (H) and Low (L) MSLP centers using a local window extrema scan
 * with minimum angular separation so only true synoptic features are plotted.
 */
function findPressureCenters(
  prmsl: Float32Array,
  width: number,
  height: number,
  lonMin: number,
  latMin: number,
  dx: number,
  dy: number,
): PressureCenter[] {
  const radius = 6; // 1.5° neighborhood
  const candidates: PressureCenter[] = [];

  for (let r = radius; r < height - radius; r++) {
    for (let c = radius; c < width - radius; c++) {
      const val = prmsl[r * width + c]!;
      if (!Number.isFinite(val)) continue;
      const isHighCandidate = val >= 1016;
      const isLowCandidate = val <= 1008;
      if (!isHighCandidate && !isLowCandidate) continue;

      let isMax = isHighCandidate;
      let isMin = isLowCandidate;

      for (let dr = -radius; dr <= radius && (isMax || isMin); dr++) {
        const rowOff = (r + dr) * width;
        for (let dc = -radius; dc <= radius; dc++) {
          if (dr === 0 && dc === 0) continue;
          const nb = prmsl[rowOff + c + dc]!;
          if (!Number.isFinite(nb)) continue;
          if (isMax && nb >= val) isMax = false;
          if (isMin && nb <= val) isMin = false;
        }
      }

      if (isMax) {
        candidates.push({ kind: "H", lon: lonMin + c * dx, lat: latMin + r * dy, hpa: val });
      } else if (isMin) {
        candidates.push({ kind: "L", lon: lonMin + c * dx, lat: latMin + r * dy, hpa: val });
      }
    }
  }

  // Sort strongest centers first (highest H, lowest L) and enforce >= 6.5° separation per kind
  candidates.sort((a, b) => {
    const scoreA = a.kind === "H" ? a.hpa - 1013 : 1013 - a.hpa;
    const scoreB = b.kind === "H" ? b.hpa - 1013 : 1013 - b.hpa;
    return scoreB - scoreA;
  });

  const kept: PressureCenter[] = [];
  const minDistSq = 6.5 * 6.5;
  for (const cand of candidates) {
    const tooClose = kept.some(
      (k) => k.kind === cand.kind && (k.lon - cand.lon) ** 2 + (k.lat - cand.lat) ** 2 < minDistSq,
    );
    if (!tooClose) kept.push(cand);
    if (kept.length >= 8) break;
  }
  return kept;
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;
  try {
    if (msg.type === "init") {
      await init();
      manifest = msg.manifest;
      store.clear();
      post({ type: "ready", spatialCoreVersion: spatialCoreVersion() });
      return;
    }

    if (msg.type === "loadFrame") {
      if (!manifest) throw new Error("Worker not initialized with manifest");
      const decoded = decodeCWX1(msg.buffer, manifest.variables);
      // Ignore stale/in-flight frames from a previous region or mismatched grid spec
      if (
        decoded.header.width !== manifest.grid.width ||
        decoded.header.height !== manifest.grid.height
      ) {
        return;
      }
      store.insertFrame(msg.hour, decoded);
      post({ type: "frameLoaded", hour: msg.hour });
      return;
    }

    if (msg.type === "sampleTimeline") {
      if (!manifest) throw new Error("Worker not initialized");
      const { width, height, lonMin, latMin, dx, dy } = manifest.grid;
      const { lon, lat } = msg.pin;
      const samples: PointTimelineSample[] = [];
      for (const h of store.sortedHours) {
        const f = store.frames.get(h);
        if (!f) continue;
        const rain3HrMm = sampleGridBilinear(f.apcp, width, height, lonMin, latMin, dx, dy, lon, lat);
        const u = sampleGridBilinear(f.u10, width, height, lonMin, latMin, dx, dy, lon, lat);
        const v = sampleGridBilinear(f.v10, width, height, lonMin, latMin, dx, dy, lon, lat);
        const windVec = Number.isFinite(u) && Number.isFinite(v) ? windFromUV(u, v) : null;
        const windKnots = windVec ? windVec.speedKnots : Number.NaN;
        const windFromDeg = windVec ? windVec.fromDeg : Number.NaN;
        const tmp2mC = f.tmp2m
          ? sampleGridBilinear(f.tmp2m, width, height, lonMin, latMin, dx, dy, lon, lat)
          : Number.NaN;
        const tcdcPct = f.tcdc
          ? sampleGridBilinear(f.tcdc, width, height, lonMin, latMin, dx, dy, lon, lat)
          : Number.NaN;
        samples.push({ hour: h, rain3HrMm, windKnots, windFromDeg, tmp2mC, tcdcPct });
      }
      post({ type: "timelineSampled", samples });
      return;
    }

    if (msg.type === "compute") {
      if (!manifest) throw new Error("Worker not initialized");
      const bracket = bracketHours(msg.hourFloat);
      if (!bracket) return;

      const { width, height, lonMin, latMin, dx, dy } = manifest.grid;
      const frameA = store.frames.get(bracket.hA)!;
      const frameB = store.frames.get(bracket.hB)!;
      const rainA = store.rain6HrCache.get(bracket.hA)!;
      const rainB = store.rain6HrCache.get(bracket.hB)!;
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
        // Explicit try/finally .free() instead of `using` for Safari/iOS WebKit compatibility
        // (Safari lacks native Symbol.dispose, which causes wasm-bindgen `using` to throw).
        const iso = isolinesFromGrid(prmsl, width, height, lonMin, latMin, dx, dy, ISOBAR_LEVELS);
        try {
          const levelValues = iso.levelValues;
          const lineOffsets = iso.lineOffsets;
          const vertices = iso.verticesF32;
          isoMs = performance.now() - t0;
          isoVertices = vertices.length / 2;
          isolines = { levelValues, lineOffsets, vertices };
          transfers.push(levelValues.buffer, lineOffsets.buffer, vertices.buffer);
        } finally {
          iso.free();
        }
      }

      let rainBands: RainBandPayload | null = null;
      let bandsMs = 0;
      let bandVertices = 0;
      if (msg.showRain) {
        const t0 = performance.now();
        const bands = contourPolygonsFromGrid(
          rain6,
          width,
          height,
          lonMin,
          latMin,
          dx,
          dy,
          RAIN_THRESHOLDS,
        );
        try {
          const bandIndices = bands.bandIndices;
          const bandMin = bands.bandMin;
          const bandMax = bands.bandMax;
          const ringOffsets = bands.ringOffsets;
          const vertices = bands.verticesF32;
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
        } finally {
          bands.free();
        }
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

      const centers = msg.showIsobars
        ? findPressureCenters(prmsl, width, height, lonMin, latMin, dx, dy)
        : [];

      let pinSample: PinSample | null = null;
      if (msg.pin && u10 && v10) {
        const { lon, lat } = msg.pin;
        let tmp2mC = Number.NaN;
        if (frameA.tmp2m && frameB.tmp2m) {
          const tA = sampleGridBilinear(frameA.tmp2m, width, height, lonMin, latMin, dx, dy, lon, lat);
          const tB = sampleGridBilinear(frameB.tmp2m, width, height, lonMin, latMin, dx, dy, lon, lat);
          tmp2mC = needLerp ? tA + (tB - tA) * bracket.t : bracket.t >= 1 - 1e-4 ? tB : tA;
        }
        let tcdcPct = Number.NaN;
        if (frameA.tcdc && frameB.tcdc) {
          const cA = sampleGridBilinear(frameA.tcdc, width, height, lonMin, latMin, dx, dy, lon, lat);
          const cB = sampleGridBilinear(frameB.tcdc, width, height, lonMin, latMin, dx, dy, lon, lat);
          tcdcPct = needLerp ? cA + (cB - cA) * bracket.t : bracket.t >= 1 - 1e-4 ? cB : cA;
        }
        pinSample = {
          prmslHpa: sampleGridBilinear(prmsl, width, height, lonMin, latMin, dx, dy, lon, lat),
          u10Ms: sampleGridBilinear(u10, width, height, lonMin, latMin, dx, dy, lon, lat),
          v10Ms: sampleGridBilinear(v10, width, height, lonMin, latMin, dx, dy, lon, lat),
          rain6HrMm: sampleGridBilinear(rain6, width, height, lonMin, latMin, dx, dy, lon, lat),
          tmp2mC,
          tcdcPct,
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
          centers,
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
