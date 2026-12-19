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
 * Normalizes a GFS APCP grid into a uniform 3-hour incremental precipitation plane (mm).
 * - intervalHours === 3: returned directly (clamped >= 0).
 * - intervalHours === 6: subtracts prior 3-hour accumulation (clamped >= 0).
 */
export function normalizeApcpTo3Hr(
  currApcp: Float32Array,
  prev3HrApcp: Float32Array | null,
  intervalHours: number,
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
    for (let i = 0; i < n; i++) {
      const a = currApcp[i]!;
      const b = prev3HrApcp[i]!;
      if (!Number.isFinite(a) || !Number.isFinite(b)) {
        out[i] = Number.NaN;
      } else {
        const diff = a - b;
        out[i] = diff < 0 ? 0 : diff;
      }
    }
    return out;
  }

  throw new Error(`Unsupported APCP accumulation interval: ${intervalHours}h (expected 3 or 6)`);
}
