#!/usr/bin/env bun
/**
 * Offline Natural Earth 1:10m Time Zones (Public Domain / CC0) compiler
 * for @cosmkiwi/nz-weather.
 *
 * Uses cosmkiwi-spatial-core (@cosmkiwi/edge-spatial-wasm/web) for:
 *   - clipWkbToBounds() — clips timezone polygons to [110, -52, 205, -6]
 *   - geometryBoundsWkb() — computes exact bounding boxes for fast reject
 *   - simplifyWkb(..., "vw", true) — topology-preserving Visvalingam-Whyatt simplification
 *
 * Usage:
 *   bun run scripts/build-timezones.ts [inputGeoJson]
 */

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  clipWkbToBounds,
  geometryBoundsWkb,
  initSync,
  simplifyWkb,
  spatialCoreVersion,
} from "../packages/app/node_modules/@cosmkiwi/edge-spatial-wasm/web/edge_spatial_wasm.js";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const WASM_PATH = join(
  REPO_ROOT,
  "packages/app/node_modules/@cosmkiwi/edge-spatial-wasm/web/edge_spatial_wasm_bg.wasm",
);

// Initialize cosmkiwi-spatial-core WASM synchronously
initSync({ module: readFileSync(WASM_PATH) });

const INPUT_PATH =
  process.argv[2] ?? join(REPO_ROOT, "out/ne_10m_time_zones.geojson");

const LON_MIN = 110;
const LON_MAX = 205;
const LAT_MIN = -52;
const LAT_MAX = -6;

type Ring = Array<[number, number]>;

function encodePolygonWkb(ring: Ring): Uint8Array {
  const closed =
    ring.length > 0 &&
    (ring[0]![0] !== ring[ring.length - 1]![0] || ring[0]![1] !== ring[ring.length - 1]![1])
      ? [...ring, ring[0]!]
      : ring;
  const n = closed.length;
  const buf = new ArrayBuffer(1 + 4 + 4 + 4 + n * 16);
  const view = new DataView(buf);
  let off = 0;
  view.setUint8(off, 1); off += 1; // little-endian
  view.setUint32(off, 3, true); off += 4; // wkbPolygon
  view.setUint32(off, 1, true); off += 4; // 1 ring
  view.setUint32(off, n, true); off += 4;
  for (let i = 0; i < n; i++) {
    view.setFloat64(off, closed[i]![0], true); off += 8;
    view.setFloat64(off, closed[i]![1], true); off += 8;
  }
  return new Uint8Array(buf);
}

function decodeWkbPolygons(wkb: Uint8Array): Ring[] {
  if (wkb.byteLength < 9) return [];
  const view = new DataView(wkb.buffer, wkb.byteOffset, wkb.byteLength);
  const rings: Ring[] = [];

  function readPolygon(offset: number): number {
    const le = view.getUint8(offset) === 1; offset += 1;
    const geomType = view.getUint32(offset, le) & 0xff; offset += 4;
    if (geomType !== 3) return wkb.byteLength;
    const numRings = view.getUint32(offset, le); offset += 4;
    for (let r = 0; r < numRings; r++) {
      const numPts = view.getUint32(offset, le); offset += 4;
      const ring: Ring = [];
      for (let i = 0; i < numPts; i++) {
        const x = view.getFloat64(offset, le); offset += 8;
        const y = view.getFloat64(offset, le); offset += 8;
        ring.push([x, y]);
      }
      if (r === 0 && ring.length >= 4) {
        rings.push(ring);
      }
    }
    return offset;
  }

  const le = view.getUint8(0) === 1;
  const topType = view.getUint32(1, le) & 0xff;
  if (topType === 3) {
    readPolygon(0);
  } else if (topType === 6) {
    const count = view.getUint32(5, le);
    let off = 9;
    for (let i = 0; i < count && off < wkb.byteLength; i++) {
      off = readPolygon(off);
    }
  }
  return rings;
}

interface GeoJsonFC {
  features: Array<{
    geometry: {
      type: "Polygon" | "MultiPolygon";
      coordinates: number[][][] | number[][][][];
    };
    properties: {
      tz_name1st?: string | null;
      zone?: number;
      name?: string;
    };
  }>;
}

function normalizeZoneTz(tzRaw: string | null | undefined, zone: number | undefined): string | null {
  if (tzRaw === "Pacific/Honolulu") return "Pacific/Rarotonga"; // Southern-hemisphere -10
  if (tzRaw === "Pacific/Enderbury") return "Pacific/Tongatapu"; // +13 Tonga/Samoa
  if (tzRaw === "Pacific/Guadalcanal") return "Pacific/Noumea"; // +11 New Caledonia/Vanuatu
  if (tzRaw) return tzRaw;
  if (zone === -12) return "Etc/GMT+12";
  if (zone === 9) return "Asia/Tokyo";
  return null;
}

const NAUTICAL_FALLBACK_ZONES = new Set(["Asia/Tokyo", "Etc/GMT+12"]);
const TIGHT_COASTAL_ZONES = new Set([
  "Pacific/Chatham",
  "Australia/Lord_Howe",
  "Pacific/Norfolk",
  "Australia/Eucla",
  "Australia/Adelaide",
]);

const fc = JSON.parse(readFileSync(INPUT_PATH, "utf8")) as GeoJsonFC;

interface CompiledTzPoly {
  tz: string;
  isNautical: boolean;
  bbox: [number, number, number, number];
  ring: number[];
  area: number;
}

const compiled: CompiledTzPoly[] = [];

for (const f of fc.features) {
  const tz = normalizeZoneTz(f.properties.tz_name1st, f.properties.zone);
  if (!tz) continue;

  const polys: number[][][][] =
    f.geometry.type === "Polygon"
      ? [f.geometry.coordinates as number[][][]]
      : (f.geometry.coordinates as number[][][][]);

  for (const poly of polys) {
    const outer = poly[0];
    if (!outer || outer.length < 3) continue;

    // Wrap longitudes to monotonic [0, 360) for Pacific antimeridian continuity
    const wrapped: Ring = outer.map(([lon0, lat]) => [lon0! < 0 ? lon0! + 360 : lon0!, lat!]);
    let rawMinX = Infinity;
    let rawMaxX = -Infinity;
    for (const [x] of wrapped) {
      if (x < rawMinX) rawMinX = x;
      if (x > rawMaxX) rawMaxX = x;
    }
    if (rawMaxX - rawMinX > 180) continue;

    const wkb = encodePolygonWkb(wrapped);
    const clippedWkb = clipWkbToBounds(wkb, LON_MIN, LAT_MIN, LON_MAX, LAT_MAX);
    if (!clippedWkb || clippedWkb.byteLength < 9) continue;

    // Topology-preserving Visvalingam-Whyatt simplification via cosmkiwi-spatial-core
    const vwTol = TIGHT_COASTAL_ZONES.has(tz) ? 0.001 : 0.015;
    const simpWkb = simplifyWkb(clippedWkb, vwTol, "vw", true);
    const decodedRings = decodeWkbPolygons(simpWkb);

    for (const ring of decodedRings) {
      const ringWkb = encodePolygonWkb(ring);
      const b = geometryBoundsWkb(ringWkb);
      if (!b || b.length < 4) continue;
      const minX = Math.round(b[0]! * 100) / 100;
      const minY = Math.round(b[1]! * 100) / 100;
      const maxX = Math.round(b[2]! * 100) / 100;
      const maxY = Math.round(b[3]! * 100) / 100;
      const area = (maxX - minX) * (maxY - minY);
      if (area < 0.01) continue;

      // Drop closing duplicate vertex for compact flat array
      const n =
        ring.length > 1 &&
        ring[0]![0] === ring[ring.length - 1]![0] &&
        ring[0]![1] === ring[ring.length - 1]![1]
          ? ring.length - 1
          : ring.length;
      if (n < 3) continue;

      const flat: number[] = [];
      for (let i = 0; i < n; i++) {
        flat.push(Math.round(ring[i]![0] * 100) / 100, Math.round(ring[i]![1] * 100) / 100);
      }

      compiled.push({
        tz,
        isNautical: NAUTICAL_FALLBACK_ZONES.has(tz),
        bbox: [minX, minY, maxX, maxY],
        ring: flat,
        area,
      });
    }
  }
}

// Sort land/island zones BEFORE nautical ocean strips (prevents coastal SA/NT pins from
// falling into the nautical UTC+9 Asia/Tokyo strip), and smallest enclave zones first!
compiled.sort((a, b) => Number(a.isNautical) - Number(b.isNautical) || a.area - b.area);

const outPath = join(REPO_ROOT, "packages/app/src/time/timezones.ts");
const tsSource = `/**
 * Natural Earth 1:10m Time Zones (Public Domain / CC0) for Oceania
 * in monotonic \`110°E..205°E, -52°S..-6°S\` coordinates.
 *
 * Pre-compiled offline via \`scripts/build-timezones.ts\` using \`cosmkiwi-spatial-core\`
 * v${spatialCoreVersion()} (\`clipWkbToBounds\` + topology-preserving \`simplifyWkb\`).
 * Smallest enclave zones (Chatham Islands, Lord Howe, Norfolk, Eucla) and coastal
 * land zones are tested ahead of nautical ocean strips, with DST refinements for
 * Queensland (no DST), Northern Territory (no DST), and Fiji (no DST).
 */

interface TzPoly {
  readonly tz: string;
  readonly bbox: readonly [number, number, number, number];
  /** Flat [lon, lat, ...] ring in monotonic 110..205°E coordinates. */
  readonly ring: readonly number[];
}

const OCEANIA_TZ_POLYS: readonly TzPoly[] = [
${compiled
  .map(
    (c) =>
      `  { tz: ${JSON.stringify(c.tz)}, bbox: [${c.bbox.join(",")}], ring: [${c.ring.join(",")}] },`,
  )
  .join("\n")}
];

function pointInRing(lon: number, lat: number, ring: readonly number[]): boolean {
  let inside = false;
  const n = ring.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = ring[i * 2]!;
    const yi = ring[i * 2 + 1]!;
    const xj = ring[j * 2]!;
    const yj = ring[j * 2 + 1]!;
    const intersects = yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

/**
 * Looks up the DST-accurate IANA timezone for a coordinate in Oceania using
 * Natural Earth 1:10m timezone polygons plus Australian/Pacific DST splits.
 */
export function lookupOceaniaTimezone(lon: number, lat: number): string | null {
  const wLon = lon < 0 ? lon + 360 : lon;
  for (const poly of OCEANIA_TZ_POLYS) {
    const [minX, minY, maxX, maxY] = poly.bbox;
    if (wLon < minX || wLon > maxX || lat < minY || lat > maxY) continue;
    if (!pointInRing(wLon, lat, poly.ring)) continue;

    // Refine shared standard-offset Natural Earth polygons for DST accuracy:
    if (poly.tz === "Australia/Sydney" && lat > -28.2) return "Australia/Brisbane";
    if (poly.tz === "Australia/Adelaide" && lat > -26.0) return "Australia/Darwin";
    if (poly.tz === "Pacific/Auckland" && lat > -28.0) return "Pacific/Fiji";
    return poly.tz;
  }
  return null;
}
`;

writeFileSync(outPath, tsSource, "utf8");
const gz = Bun.gzipSync(Buffer.from(tsSource, "utf8"));
console.log(
  `[timezones] Compiled ${compiled.length} Oceania timezone polygons via cosmkiwi-spatial-core v${spatialCoreVersion()} -> ${(tsSource.length / 1024).toFixed(2)} KB raw (${(gz.length / 1024).toFixed(2)} KB gz)`,
);
