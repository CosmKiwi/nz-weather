/**
 * Zero-overhead optional trace logger for diagnosing Web Worker lifecycle,
 * region switches, and refresh races.
 *
 * Enable via `?trace=1` in the URL or `localStorage.setItem("nz-weather:trace", "1")`.
 * Privacy guardrail: callers must NEVER pass raw user `(lat, lon)` coordinates.
 */

const TRACE_STORAGE_KEY = "nz-weather:trace";
const T0 = typeof performance !== "undefined" ? performance.now() : Date.now();

let enabledOverride: boolean | null = null;

function detectMainTraceFlag(): boolean {
  try {
    if (typeof location !== "undefined") {
      const qs = new URLSearchParams(location.search);
      if (qs.get("trace") === "1") return true;
      if (qs.get("trace") === "0") return false;
    }
    if (typeof localStorage !== "undefined") {
      return localStorage.getItem(TRACE_STORAGE_KEY) === "1";
    }
  } catch {
    // Ignore storage/location access errors in restricted contexts
  }
  return false;
}

export function isTraceEnabled(): boolean {
  if (enabledOverride !== null) return enabledOverride;
  enabledOverride = detectMainTraceFlag();
  return enabledOverride;
}

export function setTraceEnabled(enabled: boolean): void {
  enabledOverride = enabled;
}

export function traceLog(
  scope: "main" | "worker",
  sessionId: number,
  event: string,
  details?: Record<string, unknown>,
): void {
  if (!isTraceEnabled()) return;
  const elapsed = Math.round((typeof performance !== "undefined" ? performance.now() : Date.now()) - T0);
  if (details) {
    console.debug(`[nz-weather +${elapsed}ms] [${scope} s=${sessionId}] ${event}`, details);
  } else {
    console.debug(`[nz-weather +${elapsed}ms] [${scope} s=${sessionId}] ${event}`);
  }
}
