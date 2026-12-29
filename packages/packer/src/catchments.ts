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

  const catchments: CatchmentForecast[] = artifact.catchments.map((c) => {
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

    return {
      id: c.id,
      name: c.name,
      region: c.region,
      group: c.group,
      areaKm2: c.areaKm2,
      centroid: c.centroid,
      cellCount: c.weights.length,
      totalsMm: {
        h24: round1(h24),
        h72: round1(h72),
        h120: round1(h120),
        h240: round1(h240),
      },
      peak3hMm: round1(peak3hMm),
      peak3hHour,
      meanTemp24hC: temp24Count > 0 ? round1(temp24Sum / temp24Count) : null,
      precipMm,
      tmp2mC,
      tcdcPct,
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
