import { detectRegionForCoordinate, type RegionSlug } from "@cosmkiwi/nz-weather";
import { NZ_TASMAN_PLACES } from "../map/places.ts";

export interface SharedPin {
  readonly lon: number;
  readonly lat: number;
  readonly label: string;
}

export interface ParsedShareParams {
  readonly pin: SharedPin | null;
  readonly region: RegionSlug | null;
  readonly viewMode: "forecast" | "map" | null;
  /** Rollover-safe UTC epoch ms parsed from `?t=YYYY-MM-DDTHHZ`, or `null` if absent/invalid. */
  readonly targetEpochMs: number | null;
}

const VALID_REGIONS = new Set<RegionSlug>(["oceania", "au-west", "au-east", "nz", "sw-pacific"]);

/**
 * Formats a UTC epoch ms as a compact, rollover-safe UTC hour token: `2026-12-26T06Z`.
 */
export function formatUtcHourToken(epochMs: number): string {
  const rounded = new Date(Math.round(epochMs / 3600_000) * 3600_000);
  const y = rounded.getUTCFullYear();
  const m = String(rounded.getUTCMonth() + 1).padStart(2, "0");
  const d = String(rounded.getUTCDate()).padStart(2, "0");
  const h = String(rounded.getUTCHours()).padStart(2, "0");
  return `${y}-${m}-${d}T${h}Z`;
}

/**
 * Parses `?t=2026-12-26T06Z` (or full ISO-8601 UTC string) into UTC epoch ms.
 */
export function parseUtcTimeToken(raw: string | null): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const compact = /^(\d{4})-(\d{2})-(\d{2})T(\d{2})Z$/i.exec(trimmed);
  if (compact) {
    const ms = Date.UTC(
      Number(compact[1]),
      Number(compact[2]) - 1,
      Number(compact[3]),
      Number(compact[4]),
      0,
      0,
    );
    return Number.isFinite(ms) ? ms : null;
  }
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Resolves a station 3-letter code (e.g. `MEL`, `WLG`) to its `NZ_TASMAN_PLACES` entry.
 */
export function findPlaceByCode(code: string | null) {
  if (!code) return null;
  const upper = code.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(upper)) return null;
  return NZ_TASMAN_PLACES.find((p) => p.code === upper) ?? null;
}

/**
 * Finds a matching known station if `(lon, lat)` is within ~8 km (`0.08°`) and label matches
 * (or is close enough to use the crisp `?place=CODE` shorthand).
 */
export function matchPlaceCodeForPin(pin: SharedPin): string | null {
  const wLon = pin.lon < 0 ? pin.lon + 360 : pin.lon;
  const normLabel = pin.label.trim().toLowerCase();
  for (const p of NZ_TASMAN_PLACES) {
    if (
      p.name.toLowerCase() === normLabel &&
      Math.abs(p.lat - pin.lat) < 0.15 &&
      Math.abs(p.lon - wLon) < 0.15
    ) {
      return p.code;
    }
  }
  return null;
}

/**
 * Builds a clean, rollover-safe share URL for the current pinned location, view, and optional time.
 */
export function buildShareUrl(opts: {
  readonly baseUrl: string;
  readonly pin: SharedPin;
  readonly viewMode: "forecast" | "map";
  readonly activeRegion: RegionSlug;
  readonly validEpochMs?: number | null;
}): string {
  const url = new URL(opts.baseUrl);
  url.search = "";
  url.hash = "";

  const code = matchPlaceCodeForPin(opts.pin);
  if (code) {
    url.searchParams.set("place", code);
  } else {
    const normLon = opts.pin.lon > 180 ? opts.pin.lon - 360 : opts.pin.lon;
    url.searchParams.set("lat", opts.pin.lat.toFixed(3));
    url.searchParams.set("lon", normLon.toFixed(3));
    const cleanLabel = opts.pin.label.trim().slice(0, 48);
    if (cleanLabel) {
      url.searchParams.set("label", cleanLabel);
    }
  }

  // Only include explicit region when user is on Oceania overview or differs from auto-detected region
  const autoRegion = detectRegionForCoordinate(opts.pin.lon, opts.pin.lat)?.slug ?? "nz";
  if (opts.activeRegion !== autoRegion) {
    url.searchParams.set("region", opts.activeRegion);
  }

  if (opts.viewMode === "map" && opts.validEpochMs !== undefined && opts.validEpochMs !== null) {
    url.searchParams.set("t", formatUtcHourToken(opts.validEpochMs));
  }

  url.searchParams.set("view", opts.viewMode);
  return url.toString();
}

/**
 * Parses share URL query parameters (`?place=MEL&t=2026-12-26T06Z&view=map` or
 * `?lat=-37.82&lon=144.98&label=MCG&view=forecast`).
 */
export function parseShareUrl(search: string): ParsedShareParams {
  const params = new URLSearchParams(search);

  const rawView = params.get("view")?.trim().toLowerCase();
  const viewMode: "forecast" | "map" | null =
    rawView === "forecast" || rawView === "map" ? rawView : null;

  const rawRegion = params.get("region")?.trim().toLowerCase() as RegionSlug | undefined;
  let region: RegionSlug | null =
    rawRegion && VALID_REGIONS.has(rawRegion) ? rawRegion : null;

  let pin: SharedPin | null = null;
  const place = findPlaceByCode(params.get("place"));
  if (place) {
    pin = { lon: place.lon, lat: place.lat, label: place.name };
    if (!region) {
      region = detectRegionForCoordinate(place.lon, place.lat)?.slug ?? "oceania";
    }
  } else {
    const latRaw = params.get("lat");
    const lonRaw = params.get("lon");
    if (latRaw !== null && lonRaw !== null) {
      const lat = Number(latRaw);
      const lon = Number(lonRaw);
      if (Number.isFinite(lat) && Number.isFinite(lon) && lat >= -60 && lat <= 0 && lon >= -180 && lon <= 220) {
        const wLon = lon < 0 ? lon + 360 : lon;
        const label =
          params.get("label")?.trim().slice(0, 48) ||
          `${Math.abs(lat).toFixed(2)}°S, ${wLon > 180 ? `${(360 - wLon).toFixed(2)}°W` : `${wLon.toFixed(2)}°E`}`;
        pin = { lon: wLon, lat, label };
        if (!region) {
          region = detectRegionForCoordinate(wLon, lat)?.slug ?? "oceania";
        }
      }
    }
  }

  const targetEpochMs = parseUtcTimeToken(params.get("t"));
  return { pin, region, viewMode, targetEpochMs };
}

/**
 * Resolves a rollover-safe shared `targetEpochMs` into a clamped `hourFloat` within the
 * active GFS manifest window, falling back to `fallbackHour` (e.g. Now) if the shared time
 * is in the past (before `minHour`) or out of range.
 */
export function resolveSharedHourFloat(
  targetEpochMs: number,
  issuedAtMs: number,
  minHour: number,
  maxHour: number,
  fallbackHour: number,
): number {
  const rawHour = (targetEpochMs - issuedAtMs) / 3600_000;
  if (!Number.isFinite(rawHour) || rawHour < minHour - 0.5) {
    return fallbackHour;
  }
  const clamped = Math.min(maxHour, Math.max(minHour, rawHour));
  return Math.round(clamped * 10) / 10;
}

/**
 * Returns the IANA timezone for a pinned location (using its coordinates when on Oceania
 * overview, or the active region's representative timezone).
 */
export function timezoneForPin(
  pin: { readonly lon: number; readonly lat: number } | null,
  activeRegion: RegionSlug,
): string {
  const slug =
    pin && activeRegion === "oceania"
      ? (detectRegionForCoordinate(pin.lon, pin.lat)?.slug ?? "nz")
      : activeRegion;
  if (slug === "au-west") return "Australia/Perth";
  if (slug === "au-east") {
    // Distinguish Melbourne/Sydney (AEDT/AEST) vs Brisbane (AEST no-DST) vs Adelaide (ACDT)
    if (pin && pin.lon < 141) return "Australia/Adelaide";
    if (pin && pin.lat > -28.2) return "Australia/Brisbane";
    return "Australia/Sydney";
  }
  if (slug === "sw-pacific") return "Pacific/Fiji";
  return "Pacific/Auckland";
}
