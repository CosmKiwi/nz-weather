/**
 * Converts NOAA GFS PRMSL from Pascals (Pa) to hectopascals (hPa).
 */
export function convertPrmslPaToHpa(prmslPa: Float32Array): Float32Array {
  const out = new Float32Array(prmslPa.length);
  for (let i = 0; i < prmslPa.length; i++) {
    const v = prmslPa[i]!;
    out[i] = Number.isFinite(v) ? v * 0.01 : Number.NaN;
  }
  return out;
}

/**
 * Converts NOAA GFS 2-m air temperature (`TMP:2 m above ground`) from Kelvin to Celsius.
 */
export function convertTmpKelvinToCelsius(tmpK: Float32Array): Float32Array {
  const out = new Float32Array(tmpK.length);
  for (let i = 0; i < tmpK.length; i++) {
    const v = tmpK[i]!;
    out[i] = Number.isFinite(v) ? v - 273.15 : Number.NaN;
  }
  return out;
}

/**
 * Normalizes NOAA GFS total cloud cover (`TCDC:entire atmosphere`) to `[0, 100]` percent.
 */
export function normalizeTcdcPct(tcdc: Float32Array): Float32Array {
  const out = new Float32Array(tcdc.length);
  for (let i = 0; i < tcdc.length; i++) {
    const v = tcdc[i]!;
    out[i] = Number.isFinite(v) ? Math.min(100, Math.max(0, v)) : Number.NaN;
  }
  return out;
}

const NEGATIVE_DELTA_WARN_THRESHOLD_MM = -0.05;

export interface NormalizeApcpOptions {
  /** Optional diagnostic callback invoked when 6h-3h subtraction finds negative deltas beyond float noise. */
  onNegativeAnomaly?: (info: { count: number; minDiffMm: number }) => void;
}

/**
 * Normalizes a GFS APCP grid into a uniform 3-hour incremental precipitation plane (mm).
 * - intervalHours === 3: returned directly (clamped >= 0).
 * - intervalHours === 6: subtracts prior 3-hour accumulation (clamped >= 0, logging a
 *   diagnostic warning if any cell drops below -0.05 mm due to upstream source discontinuity).
 */
export function normalizeApcpTo3Hr(
  currApcp: Float32Array,
  prev3HrApcp: Float32Array | null,
  intervalHours: number,
  options?: NormalizeApcpOptions,
): Float32Array {
  const n = currApcp.length;
  const out = new Float32Array(n);

  if (intervalHours === 3) {
    for (let i = 0; i < n; i++) {
      const v = currApcp[i]!;
      out[i] = Number.isFinite(v) ? (v < 0 ? 0 : v) : Number.NaN;
    }
    return out;
  }

  if (intervalHours === 6) {
    if (!prev3HrApcp || prev3HrApcp.length !== n) {
      throw new Error(
        `Cannot compute 3-hour delta from 6-hour APCP without matching prior 3-hour frame`,
      );
    }
    let anomalyCount = 0;
    let minDiffMm = 0;
    for (let i = 0; i < n; i++) {
      const a = currApcp[i]!;
      const b = prev3HrApcp[i]!;
      if (!Number.isFinite(a) || !Number.isFinite(b)) {
        out[i] = Number.NaN;
      } else {
        const diff = a - b;
        if (diff < NEGATIVE_DELTA_WARN_THRESHOLD_MM) {
          anomalyCount++;
          if (diff < minDiffMm) minDiffMm = diff;
        }
        out[i] = diff < 0 ? 0 : diff;
      }
    }
    if (anomalyCount > 0) {
      if (options?.onNegativeAnomaly) {
        options.onNegativeAnomaly({ count: anomalyCount, minDiffMm });
      } else {
        console.warn(
          `[normalize] APCP 6h-3h subtraction had ${anomalyCount} cell(s) < ${NEGATIVE_DELTA_WARN_THRESHOLD_MM} mm (min ${minDiffMm.toFixed(3)} mm); clamped to 0`,
        );
      }
    }
    return out;
  }

  throw new Error(`Unsupported APCP accumulation interval: ${intervalHours}h (expected 3 or 6)`);
}
