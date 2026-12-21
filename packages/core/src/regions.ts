import type { RegionProfile, RegionSlug, VariableSpec } from "./types.ts";

/** Classic v0.1 4-variable synoptic CWX1 layout (8 bytes/cell uncompressed). */
export const STANDARD_VARIABLES: readonly VariableSpec[] = [
  { name: "prmsl", dtype: "int16", scale: 0.1, unit: "hPa", missing: -32768 },
  { name: "u10", dtype: "int16", scale: 0.1, unit: "m/s", missing: -32768 },
  { name: "v10", dtype: "int16", scale: 0.1, unit: "m/s", missing: -32768 },
  { name: "apcp", dtype: "uint16", scale: 0.1, unit: "mm", missing: 65535 },
] as const;

/** Extended 6-variable CWX1 layout adding 2-m temperature & total cloud cover (11 bytes/cell). */
export const EXTENDED_VARIABLES: readonly VariableSpec[] = [
  ...STANDARD_VARIABLES,
  { name: "tmp2m", dtype: "int16", scale: 0.1, unit: "C", missing: -32768 },
  { name: "tcdc", dtype: "uint8", scale: 1, unit: "%", missing: 255 },
] as const;

export const NZ_REGION: RegionProfile = {
  id: "NZ",
  slug: "nz",
  name: "New Zealand & Tasman Sea",
  grid: {
    width: 161, // 150.0°E .. 190.0°E (170.0°W) at 0.25°
    height: 97, // -52.0°S .. -28.0°S at 0.25°
    lonMin: 150.0,
    latMin: -52.0,
    dx: 0.25,
    dy: 0.25,
    rowOrder: "south-to-north",
    crs: "EPSG:4326",
  },
  longitudeTransform: "0-360-to-monotonic-150-190",
};

export const AU_EAST_REGION: RegionProfile = {
  id: "AU_EAST",
  slug: "au-east",
  name: "Eastern Australia & Tasmania",
  grid: {
    width: 113, // 132.0°E .. 160.0°E at 0.25°
    height: 145, // -46.0°S .. -10.0°S at 0.25°
    lonMin: 132.0,
    latMin: -46.0,
    dx: 0.25,
    dy: 0.25,
    rowOrder: "south-to-north",
    crs: "EPSG:4326",
  },
  longitudeTransform: "0-360-to-monotonic-132-160",
};

export const AU_WEST_REGION: RegionProfile = {
  id: "AU_WEST",
  slug: "au-west",
  name: "Western Australia & Northern Territory",
  grid: {
    width: 113, // 110.0°E .. 138.0°E at 0.25° (6° overlap with au-east)
    height: 113, // -38.0°S .. -10.0°S at 0.25°
    lonMin: 110.0,
    latMin: -38.0,
    dx: 0.25,
    dy: 0.25,
    rowOrder: "south-to-north",
    crs: "EPSG:4326",
  },
  longitudeTransform: "0-360-to-monotonic-110-138",
};

export const SW_PACIFIC_REGION: RegionProfile = {
  id: "SW_PACIFIC",
  slug: "sw-pacific",
  name: "South-West Pacific",
  grid: {
    width: 181, // 160.0°E .. 205.0°E (155.0°W) at 0.25°
    height: 89, // -28.0°S .. -6.0°S at 0.25°
    lonMin: 160.0,
    latMin: -28.0,
    dx: 0.25,
    dy: 0.25,
    rowOrder: "south-to-north",
    crs: "EPSG:4326",
  },
  longitudeTransform: "0-360-to-monotonic-160-205",
};

export const OCEANIA_REGION: RegionProfile = {
  id: "OCEANIA",
  slug: "oceania",
  name: "Oceania (Synoptic Overview)",
  grid: {
    width: 191, // 110.0°E .. 205.0°E (155.0°W) at 0.50°
    height: 93, // -52.0°S .. -6.0°S at 0.50°
    lonMin: 110.0,
    latMin: -52.0,
    dx: 0.5,
    dy: 0.5,
    rowOrder: "south-to-north",
    crs: "EPSG:4326",
  },
  longitudeTransform: "0-360-to-monotonic-110-205",
};

export const REGIONS: Readonly<Record<RegionSlug, RegionProfile>> = {
  nz: NZ_REGION,
  "au-east": AU_EAST_REGION,
  "au-west": AU_WEST_REGION,
  "sw-pacific": SW_PACIFIC_REGION,
  oceania: OCEANIA_REGION,
};

export const REGION_SLUGS: readonly RegionSlug[] = [
  "nz",
  "au-east",
  "au-west",
  "sw-pacific",
  "oceania",
] as const;

/** Resolves a region profile from its slug (`"nz"`, `"au-east"`, `"au-west"`, `"sw-pacific"`, `"oceania"`) or ID. */
export function getRegionProfile(idOrSlug: string): RegionProfile | null {
  const norm = idOrSlug.trim().toLowerCase().replace(/_/g, "-");
  if (norm === "nz") return NZ_REGION;
  if (norm === "au-east") return AU_EAST_REGION;
  if (norm === "au-west") return AU_WEST_REGION;
  if (norm === "sw-pacific") return SW_PACIFIC_REGION;
  if (norm === "oceania") return OCEANIA_REGION;
  return null;
}

/**
 * Picks the best matching region profile for a WGS84 `(lon, lat)` coordinate.
 * Handles antimeridian longitudes (`lon < 0` -> `lon + 360`), prefers the highest-resolution
 * grid (`dx` smallest) first, and tie-breaks by closest region center in overlap zones.
 */
export function detectRegionForCoordinate(lon: number, lat: number): RegionProfile | null {
  const wLon = lon < 0 ? lon + 360 : lon;
  let best: RegionProfile | null = null;
  let bestDx = Infinity;
  let bestDist2 = Infinity;

  for (const slug of REGION_SLUGS) {
    const region = REGIONS[slug];
    const g = region.grid;
    const lonMax = g.lonMin + (g.width - 1) * g.dx;
    const latMax = g.latMin + (g.height - 1) * g.dy;
    if (wLon >= g.lonMin && wLon <= lonMax && lat >= g.latMin && lat <= latMax) {
      const cLon = (g.lonMin + lonMax) * 0.5;
      const cLat = (g.latMin + latMax) * 0.5;
      const d2 = (wLon - cLon) ** 2 + (lat - cLat) ** 2;
      if (g.dx < bestDx - 1e-6 || (Math.abs(g.dx - bestDx) <= 1e-6 && d2 < bestDist2)) {
        bestDx = g.dx;
        bestDist2 = d2;
        best = region;
      }
    }
  }
  return best;
}
