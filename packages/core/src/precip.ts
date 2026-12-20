const MS_TO_KNOTS = 1.9438444924406048;

/**
 * Combines two adjacent 3-hour incremental precipitation planes into a
 * rolling 6-hour accumulation plane (matching MetVUW 6-hr rainfall wash).
 *
 * When `prev3Hr` is `null` (incomplete 6-hour window, e.g. `f000` or `f003`
 * before a prior 3-hour bucket exists), returns a copy of `curr3Hr` directly.
 */
export function combinePrecip6Hr(
  prev3Hr: Float32Array | null,
  curr3Hr: Float32Array,
  out?: Float32Array,
): Float32Array {
  const n = curr3Hr.length;
  const dst = out && out.length === n ? out : new Float32Array(n);
  if (!prev3Hr) {
    dst.set(curr3Hr);
    return dst;
  }
  if (prev3Hr.length !== n) {
    throw new RangeError(`Precip plane length mismatch: ${prev3Hr.length} vs ${n}`);
  }
  for (let i = 0; i < n; i++) {
    const a = prev3Hr[i]!;
    const b = curr3Hr[i]!;
    dst[i] = Number.isNaN(a) || Number.isNaN(b) ? Number.NaN : a + b;
  }
  return dst;
}

export interface WindVector {
  readonly speedMs: number;
  readonly speedKnots: number;
  /** Meteorological wind direction in degrees (0-360, direction wind blows FROM). */
  readonly fromDeg: number;
}

export function windFromUV(uMs: number, vMs: number): WindVector {
  const speedMs = Math.hypot(uMs, vMs);
  // Meteorological convention: direction wind is blowing FROM (0° = N, 90° = E)
  const fromDeg = ((Math.atan2(-uMs, -vMs) * 180) / Math.PI + 360) % 360;
  return {
    speedMs,
    speedKnots: speedMs * MS_TO_KNOTS,
    fromDeg,
  };
}
