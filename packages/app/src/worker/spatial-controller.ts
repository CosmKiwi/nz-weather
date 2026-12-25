import {
  decodeCWX1,
  windFromUV,
  type WeatherManifest,
} from "@cosmkiwi/nz-weather";
import { isTraceEnabled, setTraceEnabled, traceLog } from "../debug/trace.ts";
import type { PointTimelineSample } from "../time/spells.ts";
import { FrameStore } from "./rain-cache.ts";
import {
  PLACE_SAMPLE_STRIDE,
  type IsolinePayload,
  type PinSample,
  type PlaceSamplesPayload,
  type PressureCenter,
  type RainBandPayload,
  type WindBarbPayload,
  type WorkerRequest,
  type WorkerResponse,
} from "./protocol.ts";
import { NZ_TASMAN_PLACES } from "../map/places.ts";

const ISOBAR_LEVELS = new Float32Array(
  Array.from({ length: 27 }, (_, i) => 948 + i * 4), // 948..1052 hPa every 4 hPa
);

// MetVUW-inspired 6-hour accumulated rainfall wash bands (mm), including 0.2-0.5 mm light showers
const RAIN_THRESHOLDS = new Float32Array([0.2, 0.5, 2, 5, 10, 20, 50, 500]);

export interface SpatialWasmRuntime {
  init(): Promise<unknown>;
  spatialCoreVersion(): string;
  lerpGridFrames(a: Float32Array, b: Float32Array, t: number): Float32Array;
  sampleGridBilinear(
    grid: Float32Array,
    width: number,
    height: number,
    lonMin: number,
    latMin: number,
    dx: number,
    dy: number,
    lon: number,
    lat: number,
  ): number;
  isolinesFromGrid(
    grid: Float32Array,
    width: number,
    height: number,
    lonMin: number,
    latMin: number,
    dx: number,
    dy: number,
    levels: Float32Array,
  ): {
    readonly levelValues: Float32Array;
    readonly lineOffsets: Uint32Array;
    readonly verticesF32: Float32Array;
    free(): void;
  };
  contourPolygonsFromGrid(
    grid: Float32Array,
    width: number,
    height: number,
    lonMin: number,
    latMin: number,
    dx: number,
    dy: number,
    thresholds: Float32Array,
  ): {
    readonly bandIndices: Uint32Array;
    readonly bandMin: Float32Array;
    readonly bandMax: Float32Array;
    readonly ringOffsets: Uint32Array;
    readonly verticesF32: Float32Array;
    free(): void;
  };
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
    if (kept.length >= 10) break;
  }
  return kept;
}

/**
 * Serialized, session-isolated controller for the synoptic spatial Web Worker.
 * - Memoizes WASM instantiation once per worker lifetime (`wasmReady`).
 * - Processes every incoming `WorkerRequest` strictly in FIFO order via a Promise queue.
 * - Rejects stale `sessionId` frames/requests (even when two regions share identical grid dimensions).
 * - Guarantees a terminal response (`computed` / `computeSkipped` / `error`) for every `compute`.
 */
export function createSpatialWorkerController(
  wasm: SpatialWasmRuntime,
  post: (msg: WorkerResponse, transfers?: Transferable[]) => void,
) {
  let wasmReady: Promise<unknown> | null = null;
  let activeSessionId = 0;
  let manifest: WeatherManifest | null = null;
  let regionPlaceIndices: number[] = [];
  const store = new FrameStore();
  let queue: Promise<void> = Promise.resolve();

  function ensureWasmReady(): Promise<unknown> {
    if (!wasmReady) {
      wasmReady = wasm.init().catch((err) => {
        wasmReady = null;
        throw err;
      });
    }
    return wasmReady;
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

  async function processMessage(msg: WorkerRequest): Promise<void> {
    try {
      if (msg.type === "init") {
        if (typeof msg.trace === "boolean") {
          setTraceEnabled(msg.trace);
        }
        const tInit0 = performance.now();
        if (isTraceEnabled()) {
          traceLog("worker", msg.sessionId, "worker.init.start", {
            region: msg.manifest.region,
            runId: msg.manifest.runId,
            grid: `${msg.manifest.grid.width}x${msg.manifest.grid.height}`,
          });
        }
        await ensureWasmReady();
        activeSessionId = msg.sessionId;
        manifest = msg.manifest;
        store.clear();
        const { width, height, lonMin, latMin, dx, dy } = manifest.grid;
        const lonMax = lonMin + (width - 1) * dx;
        const latMax = latMin + (height - 1) * dy;
        regionPlaceIndices = [];
        for (let i = 0; i < NZ_TASMAN_PLACES.length; i++) {
          const p = NZ_TASMAN_PLACES[i]!;
          if (p.lon >= lonMin && p.lon <= lonMax && p.lat >= latMin && p.lat <= latMax) {
            regionPlaceIndices.push(i);
          }
        }
        const ver = wasm.spatialCoreVersion();
        if (isTraceEnabled()) {
          traceLog("worker", msg.sessionId, "worker.init.ready", {
            wasmInitMs: Math.round(performance.now() - tInit0),
            version: ver,
          });
        }
        post({ type: "ready", sessionId: msg.sessionId, spatialCoreVersion: ver });
        return;
      }

      // Drop stale-session requests cleanly (never let an old region poison the new one)
      if (!manifest || msg.sessionId !== activeSessionId) {
        if (isTraceEnabled()) {
          traceLog("worker", msg.sessionId, `worker.${msg.type}.drop`, {
            reason: "stale_session",
            activeSessionId,
          });
        }
        if (msg.type === "compute") {
          post({
            type: "computeSkipped",
            sessionId: msg.sessionId,
            requestId: msg.requestId,
            reason: "stale_session",
          });
        }
        return;
      }

      if (msg.type === "loadFrame") {
        const decoded = decodeCWX1(msg.buffer, manifest.variables);
        if (
          decoded.header.width !== manifest.grid.width ||
          decoded.header.height !== manifest.grid.height
        ) {
          if (isTraceEnabled()) {
            traceLog("worker", msg.sessionId, "worker.loadFrame.drop", {
              hour: msg.hour,
              reason: "grid_mismatch",
              got: `${decoded.header.width}x${decoded.header.height}`,
              expected: `${manifest.grid.width}x${manifest.grid.height}`,
            });
          }
          return;
        }
        store.insertFrame(msg.hour, decoded);
        if (isTraceEnabled()) {
          traceLog("worker", msg.sessionId, "worker.loadFrame", {
            hour: msg.hour,
            planes: decoded.header.varCount,
            loaded: store.sortedHours.length,
          });
        }
        post({ type: "frameLoaded", sessionId: msg.sessionId, hour: msg.hour });
        return;
      }

      if (msg.type === "sampleTimeline") {
        const { width, height, lonMin, latMin, dx, dy } = manifest.grid;
        const { lon, lat } = msg.pin;
        const samples: PointTimelineSample[] = [];
        for (const h of store.sortedHours) {
          const f = store.frames.get(h);
          if (!f) continue;
          const rain3HrMm = wasm.sampleGridBilinear(f.apcp, width, height, lonMin, latMin, dx, dy, lon, lat);
          const u = wasm.sampleGridBilinear(f.u10, width, height, lonMin, latMin, dx, dy, lon, lat);
          const v = wasm.sampleGridBilinear(f.v10, width, height, lonMin, latMin, dx, dy, lon, lat);
          const windVec = Number.isFinite(u) && Number.isFinite(v) ? windFromUV(u, v) : null;
          const windKnots = windVec ? windVec.speedKnots : Number.NaN;
          const windFromDeg = windVec ? windVec.fromDeg : Number.NaN;
          const tmp2mC = f.tmp2m
            ? wasm.sampleGridBilinear(f.tmp2m, width, height, lonMin, latMin, dx, dy, lon, lat)
            : Number.NaN;
          const tcdcPct = f.tcdc
            ? wasm.sampleGridBilinear(f.tcdc, width, height, lonMin, latMin, dx, dy, lon, lat)
            : Number.NaN;
          samples.push({ hour: h, rain3HrMm, windKnots, windFromDeg, tmp2mC, tcdcPct });
        }
        post({ type: "timelineSampled", sessionId: msg.sessionId, samples });
        return;
      }

      if (msg.type === "compute") {
        const bracket = bracketHours(msg.hourFloat);
        if (!bracket) {
          if (isTraceEnabled()) {
            traceLog("worker", msg.sessionId, "worker.compute.skip", {
              requestId: msg.requestId,
              reason: "no_frames",
            });
          }
          post({
            type: "computeSkipped",
            sessionId: msg.sessionId,
            requestId: msg.requestId,
            reason: "no_frames",
          });
          return;
        }

        const { width, height, lonMin, latMin, dx, dy } = manifest.grid;
        const frameA = store.frames.get(bracket.hA)!;
        const frameB = store.frames.get(bracket.hB)!;
        const rainA = store.rain6HrCache.get(bracket.hA)!;
        const rainB = store.rain6HrCache.get(bracket.hB)!;
        const needLerp = bracket.t > 1e-4 && bracket.t < 1 - 1e-4;

        const tTotal0 = performance.now();

        const tLerp0 = performance.now();
        const prmsl = needLerp
          ? wasm.lerpGridFrames(frameA.prmsl, frameB.prmsl, bracket.t)
          : bracket.t >= 1 - 1e-4
            ? frameB.prmsl
            : frameA.prmsl;
        const rain6 = needLerp
          ? wasm.lerpGridFrames(rainA, rainB, bracket.t)
          : bracket.t >= 1 - 1e-4
            ? rainB
            : rainA;
        const needPlaces = msg.showPlaces !== false && regionPlaceIndices.length > 0;
        const u10 =
          msg.showWind || msg.pin || needPlaces
            ? needLerp
              ? wasm.lerpGridFrames(frameA.u10, frameB.u10, bracket.t)
              : bracket.t >= 1 - 1e-4
                ? frameB.u10
                : frameA.u10
            : null;
        const v10 =
          msg.showWind || msg.pin || needPlaces
            ? needLerp
              ? wasm.lerpGridFrames(frameA.v10, frameB.v10, bracket.t)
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
          // Explicit try/finally .free() instead of `using` for Safari/WebKit compatibility
          const iso = wasm.isolinesFromGrid(
            prmsl,
            width,
            height,
            lonMin,
            latMin,
            dx,
            dy,
            ISOBAR_LEVELS,
          );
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
          const bands = wasm.contourPolygonsFromGrid(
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
            const tA = wasm.sampleGridBilinear(frameA.tmp2m, width, height, lonMin, latMin, dx, dy, lon, lat);
            const tB = wasm.sampleGridBilinear(frameB.tmp2m, width, height, lonMin, latMin, dx, dy, lon, lat);
            tmp2mC = needLerp ? tA + (tB - tA) * bracket.t : bracket.t >= 1 - 1e-4 ? tB : tA;
          }
          let tcdcPct = Number.NaN;
          if (frameA.tcdc && frameB.tcdc) {
            const cA = wasm.sampleGridBilinear(frameA.tcdc, width, height, lonMin, latMin, dx, dy, lon, lat);
            const cB = wasm.sampleGridBilinear(frameB.tcdc, width, height, lonMin, latMin, dx, dy, lon, lat);
            tcdcPct = needLerp ? cA + (cB - cA) * bracket.t : bracket.t >= 1 - 1e-4 ? cB : cA;
          }
          pinSample = {
            prmslHpa: wasm.sampleGridBilinear(prmsl, width, height, lonMin, latMin, dx, dy, lon, lat),
            u10Ms: wasm.sampleGridBilinear(u10, width, height, lonMin, latMin, dx, dy, lon, lat),
            v10Ms: wasm.sampleGridBilinear(v10, width, height, lonMin, latMin, dx, dy, lon, lat),
            rain6HrMm: wasm.sampleGridBilinear(rain6, width, height, lonMin, latMin, dx, dy, lon, lat),
            tmp2mC,
            tcdcPct,
          };
        }

        let placeSamples: PlaceSamplesPayload | null = null;
        if (needPlaces && u10 && v10) {
          const pData = new Float32Array(regionPlaceIndices.length * PLACE_SAMPLE_STRIDE);
          let off = 0;
          const hasTmp = Boolean(frameA.tmp2m && frameB.tmp2m);
          const hasTcdc = Boolean(frameA.tcdc && frameB.tcdc);
          for (let i = 0; i < regionPlaceIndices.length; i++) {
            const placeIdx = regionPlaceIndices[i]!;
            const p = NZ_TASMAN_PLACES[placeIdx]!;
            let tmp2mC = Number.NaN;
            if (hasTmp) {
              const tA = wasm.sampleGridBilinear(frameA.tmp2m!, width, height, lonMin, latMin, dx, dy, p.lon, p.lat);
              const tB = wasm.sampleGridBilinear(frameB.tmp2m!, width, height, lonMin, latMin, dx, dy, p.lon, p.lat);
              tmp2mC = needLerp ? tA + (tB - tA) * bracket.t : bracket.t >= 1 - 1e-4 ? tB : tA;
            }
            let tcdcPct = Number.NaN;
            if (hasTcdc) {
              const cA = wasm.sampleGridBilinear(frameA.tcdc!, width, height, lonMin, latMin, dx, dy, p.lon, p.lat);
              const cB = wasm.sampleGridBilinear(frameB.tcdc!, width, height, lonMin, latMin, dx, dy, p.lon, p.lat);
              tcdcPct = needLerp ? cA + (cB - cA) * bracket.t : bracket.t >= 1 - 1e-4 ? cB : cA;
            }
            pData[off++] = placeIdx;
            pData[off++] = wasm.sampleGridBilinear(prmsl, width, height, lonMin, latMin, dx, dy, p.lon, p.lat);
            pData[off++] = wasm.sampleGridBilinear(u10, width, height, lonMin, latMin, dx, dy, p.lon, p.lat);
            pData[off++] = wasm.sampleGridBilinear(v10, width, height, lonMin, latMin, dx, dy, p.lon, p.lat);
            pData[off++] = wasm.sampleGridBilinear(rain6, width, height, lonMin, latMin, dx, dy, p.lon, p.lat);
            pData[off++] = tmp2mC;
            pData[off++] = tcdcPct;
          }
          placeSamples = { data: pData, count: regionPlaceIndices.length };
          transfers.push(pData.buffer);
        }

        const totalWasmMs = performance.now() - tTotal0;
        if (isTraceEnabled()) {
          traceLog("worker", msg.sessionId, "worker.compute.done", {
            requestId: msg.requestId,
            hour: Number(msg.hourFloat.toFixed(1)),
            wasmMs: Number(totalWasmMs.toFixed(1)),
          });
        }
        post(
          {
            type: "computed",
            sessionId: msg.sessionId,
            requestId: msg.requestId,
            hourFloat: msg.hourFloat,
            isolines,
            rainBands,
            windBarbs,
            centers,
            pinSample,
            placeSamples,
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
      const message = err instanceof Error ? err.message : String(err);
      if (isTraceEnabled()) {
        traceLog("worker", msg.sessionId, "worker.error", {
          type: msg.type,
          message,
        });
      }
      post({
        type: "error",
        sessionId: msg.sessionId,
        ...(msg.type === "compute" ? { requestId: msg.requestId } : {}),
        message,
      });
    }
  }

  return {
    enqueue(msg: WorkerRequest): Promise<void> {
      const next = queue.then(() => processMessage(msg));
      queue = next.catch(() => {});
      return next;
    },
    get activeSessionId() {
      return activeSessionId;
    },
    get loadedFrameCount() {
      return store.sortedHours.length;
    },
  };
}
