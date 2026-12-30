import { readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  CatchmentForecast,
  CatchmentGroup,
  CatchmentsPayload,
  GridSpec,
} from "@cosmkiwi/nz-weather";

export interface CatchmentWeightEntry {
  readonly id: string;
  readonly parentId?: string | null;
  readonly name: string;
  readonly region: string;
  readonly group: CatchmentGroup;
  readonly areaKm2: number;
  readonly centroid: readonly [number, number];
  readonly bbox: readonly [number, number, number, number];
  readonly weights: readonly (readonly [number, number])[];
}

export interface CatchmentWeightsArtifact {
  readonly schemaVersion: 1;
  readonly region: "nz";
  readonly source: string;
  readonly grid: GridSpec;
  readonly catchments: readonly CatchmentWeightEntry[];
}

export const CATCHMENTS_DISCLAIMER =
  "Area-weighted 0.25° GFS synoptic model estimate — not terrain-adjusted orographic rainfall or observed river inflow.";

const DEFAULT_WEIGHTS_PATH = join(
  import.meta.dir,
  "..",
  "data",
  "nz-catchments-weights.json",
);

let cachedWeights: CatchmentWeightsArtifact | null = null;

export function loadNzCatchmentWeights(
  path: string = DEFAULT_WEIGHTS_PATH,
): CatchmentWeightsArtifact {
  if (path === DEFAULT_WEIGHTS_PATH && cachedWeights) return cachedWeights;
  const parsed = JSON.parse(readFileSync(path, "utf8")) as CatchmentWeightsArtifact;
  if (path === DEFAULT_WEIGHTS_PATH) cachedWeights = parsed;
  return parsed;
}

export interface CatchmentFramePlanes {
  readonly hour: number;
  readonly apcp: Float32Array;
  readonly tmp2m: Float32Array;
  readonly tcdc: Float32Array;
}

function weightedMean(
  plane: Float32Array,
  weights: readonly (readonly [number, number])[],
): number | null {
  let sum = 0;
  let wSum = 0;
  for (let i = 0; i < weights.length; i++) {
    const pair = weights[i]!;
    const v = plane[pair[0]!]!;
    if (Number.isFinite(v)) {
      sum += v * pair[1]!;
      wSum += pair[1]!;
    }
  }
  if (wSum <= 0) return null;
  return sum / wSum;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/**
 * Computes compact area-weighted catchment rainfall, temperature, and cloud cover
 * time series across forecast hours (`f003..f240`) from already-decoded GFS planes.
 */
export function computeCatchmentsForecast(opts: {
  readonly runId: string;
  readonly issuedAt: string;
  readonly model: string;
  readonly frames: readonly CatchmentFramePlanes[];
  readonly weightsArtifact?: CatchmentWeightsArtifact;
  readonly generatedAt?: string;
}): CatchmentsPayload {
  const artifact = opts.weightsArtifact ?? loadNzCatchmentWeights();
  const stepFrames = [...opts.frames]
    .filter((f) => f.hour > 0)
    .sort((a, b) => a.hour - b.hour);

  const hours = stepFrames.map((f) => f.hour);

  const rawResults = artifact.catchments.map((c) => {
    const precipMm: number[] = [];
    const tmp2mC: (number | null)[] = [];
    const tcdcPct: (number | null)[] = [];

    let h24 = 0;
    let h72 = 0;
    let h120 = 0;
    let h240 = 0;
    let peak3hMm = 0;
    let peak3hHour = hours[0] ?? 3;
    let temp24Sum = 0;
    let temp24Count = 0;

    for (let i = 0; i < stepFrames.length; i++) {
      const f = stepFrames[i]!;
      const pRaw = weightedMean(f.apcp, c.weights);
      const p = pRaw !== null && pRaw > 0 ? pRaw : 0;
      const pRounded = round1(p);
      precipMm.push(pRounded);

      if (f.hour <= 24) h24 += p;
      if (f.hour <= 72) h72 += p;
      if (f.hour <= 120) h120 += p;
      if (f.hour <= 240) h240 += p;

      if (p > peak3hMm) {
        peak3hMm = p;
        peak3hHour = f.hour;
      }

      const tRaw = weightedMean(f.tmp2m, c.weights);
      tmp2mC.push(tRaw !== null ? round1(tRaw) : null);
      if (tRaw !== null && f.hour <= 24) {
        temp24Sum += tRaw;
        temp24Count += 1;
      }

      const cldRaw = weightedMean(f.tcdc, c.weights);
      tcdcPct.push(cldRaw !== null ? Math.round(cldRaw) : null);
    }

    const parentId = c.parentId ?? null;
    const rawVol = {
      h24: h24 * c.areaKm2 * 0.001,
      h72: h72 * c.areaKm2 * 0.001,
      h120: h120 * c.areaKm2 * 0.001,
      h240: h240 * c.areaKm2 * 0.001,
    };

    return {
      entry: c,
      parentId,
      h24,
      h72,
      h120,
      h240,
      rawVol,
      peak3hMm,
      peak3hHour,
      meanTemp24hC: temp24Count > 0 ? round1(temp24Sum / temp24Count) : null,
      precipMm,
      tmp2mC,
      tcdcPct,
    };
  });

  // Group direct children by parentId so exclusive (incremental) area & volume
  // equal inclusive minus sum of direct children — 100% additive across any 3-level tree.
  const directChildren = new Map<string, typeof rawResults>();
  for (const r of rawResults) {
    if (r.parentId) {
      let list = directChildren.get(r.parentId);
      if (!list) {
        list = [];
        directChildren.set(r.parentId, list);
      }
      list.push(r);
    }
  }

  const catchments: CatchmentForecast[] = rawResults.map((r) => {
    const c = r.entry;
    const kids = directChildren.get(c.id) ?? [];
    const kidsArea = kids.reduce((s, k) => s + k.entry.areaKm2, 0);
    const exclusiveAreaKm2 = Math.max(0, c.areaKm2 - kidsArea);
    const exclVol = (k: "h24" | "h72" | "h120" | "h240") => {
      const childSum = kids.reduce((s, ch) => s + ch.rawVol[k], 0);
      return round1(Math.max(0, r.rawVol[k] - childSum));
    };

    return {
      id: c.id,
      parentId: r.parentId,
      name: c.name,
      region: c.region,
      group: c.group,
      areaKm2: c.areaKm2,
      exclusiveAreaKm2,
      centroid: c.centroid,
      cellCount: c.weights.length,
      totalsMm: {
        h24: round1(r.h24),
        h72: round1(r.h72),
        h120: round1(r.h120),
        h240: round1(r.h240),
      },
      volumesMm3: {
        h24: round1(r.rawVol.h24),
        h72: round1(r.rawVol.h72),
        h120: round1(r.rawVol.h120),
        h240: round1(r.rawVol.h240),
      },
      exclusiveVolumesMm3: {
        h24: exclVol("h24"),
        h72: exclVol("h72"),
        h120: exclVol("h120"),
        h240: exclVol("h240"),
      },
      peak3hMm: round1(r.peak3hMm),
      peak3hHour: r.peak3hHour,
      meanTemp24hC: r.meanTemp24hC,
      precipMm: r.precipMm,
      tmp2mC: r.tmp2mC,
      tcdcPct: r.tcdcPct,
    };
  });

  return {
    schemaVersion: 1,
    runId: opts.runId,
    issuedAt: opts.issuedAt,
    region: "nz",
    generatedAt: opts.generatedAt ?? new Date().toISOString(),
    model: opts.model,
    disclaimer: CATCHMENTS_DISCLAIMER,
    hours,
    catchments,
  };
}
