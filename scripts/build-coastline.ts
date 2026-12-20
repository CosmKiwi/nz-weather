#!/usr/bin/env bun
/**
 * Offline Natural Earth 1:10m (Public Domain / CC0) coastline compiler for @cosmkiwi/nz-weather.
 *
 * Uses cosmkiwi-spatial-core (@cosmkiwi/edge-spatial-wasm/web) for:
 *   - clipWkbToBounds() — clips SE Australia & Tasman margins to [149.5, -52.5, 190.5, -27.5]
 *   - geometryBoundsWkb() — drops sub-pixel offshore rocks/islets
 *   - simplifyWkb(..., "vw", true) — topology-preserving Visvalingam-Whyatt simplification
 *
 * All longitudes are normalized into monotonic 150°E..190°E (lon < 0 ? lon + 360 : lon)
 * so Chatham Islands (-176.55° -> 183.45°) render seamlessly across the antimeridian.
 *
 * Usage:
 *   bun run scripts/build-coastline.ts [inputGeoJson] [vwTolerance]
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

const INPUT_PATH = process.argv[2] ?? join(REPO_ROOT, "out/ne_10m_land.geojson");
const VW_TOLERANCE = Number(process.argv[3] ?? "0.0008");
const MIN_EXTENT_DEG = 0.08; // drop islets smaller than ~8 km across

// NZ + Tasman clip box (slightly padded beyond 150..190 / -52..-28 so clipped borders sit outside frame)
const CLIP_MIN_X = 149.5;
const CLIP_MIN_Y = -52.5;
const CLIP_MAX_X = 190.5;
const CLIP_MAX_Y = -27.5;

type Ring = Array<[number, number]>;

function wrapLon(lon: number): number {
  return lon < 0 ? lon + 360 : lon;
}

/** Encodes a single exterior ring as ISO WKB little-endian Polygon (type 3). */
function encodePolygonWkb(ring: Ring): Uint8Array {
  const n = ring.length;
  const buf = new ArrayBuffer(1 + 4 + 4 + 4 + n * 16);
  const view = new DataView(buf);
  let off = 0;
  view.setUint8(off, 1); off += 1; // little-endian
  view.setUint32(off, 3, true); off += 4; // wkbPolygon
  view.setUint32(off, 1, true); off += 4; // 1 ring (exterior)
  view.setUint32(off, n, true); off += 4;
  for (let i = 0; i < n; i++) {
    view.setFloat64(off, ring[i]![0], true); off += 8;
    view.setFloat64(off, ring[i]![1], true); off += 8;
  }
  return new Uint8Array(buf);
}

/** Decodes exterior rings from a WKB Polygon (3) or MultiPolygon (6). */
function decodeWkbPolygons(wkb: Uint8Array): Ring[] {
  const view = new DataView(wkb.buffer, wkb.byteOffset, wkb.byteLength);
  const rings: Ring[] = [];

  function readPolygon(offset: number): number {
    const le = view.getUint8(offset) === 1; offset += 1;
    const geomType = view.getUint32(offset, le) & 0xff; offset += 4;
    if (geomType !== 3) {
      throw new Error(`Expected WKB Polygon (3), got ${geomType}`);
    }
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
  const geomType = view.getUint32(1, le) & 0xff;
  if (geomType === 3) {
    readPolygon(0);
  } else if (geomType === 6) {
    const numPolys = view.getUint32(5, le);
    let offset = 9;
    for (let p = 0; p < numPolys; p++) {
      offset = readPolygon(offset);
    }
  }
  return rings;
}

function ringBboxIntersectsClip(ring: Ring): boolean {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [x, y] of ring) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return maxX >= CLIP_MIN_X && minX <= CLIP_MAX_X && maxY >= CLIP_MIN_Y && minY <= CLIP_MAX_Y;
}

interface GeoJsonFeatureCollection {
  features: Array<{
    geometry:
      | { type: "Polygon"; coordinates: number[][][] }
      | { type: "MultiPolygon"; coordinates: number[][][][] };
  }>;
}

const raw = JSON.parse(readFileSync(INPUT_PATH, "utf8")) as GeoJsonFeatureCollection;

const outputRings: Ring[] = [];
let rawVertexCount = 0;
let keptVertexCount = 0;

function processExteriorRing(coords: number[][]) {
  if (coords.length < 4) return;
  const wrapped: Ring = coords.map((pt) => [wrapLon(pt[0]!), pt[1]!]);
  // Guard against antimeridian-spanning rings (e.g. Antarctica): reject if span > 180°
  let minX = Infinity, maxX = -Infinity;
  for (const [x] of wrapped) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
  }
  if (maxX - minX > 180) return;
  if (!ringBboxIntersectsClip(wrapped)) return;

  rawVertexCount += wrapped.length;
  const wkb = encodePolygonWkb(wrapped);
  const clipped = clipWkbToBounds(wkb, CLIP_MIN_X, CLIP_MIN_Y, CLIP_MAX_X, CLIP_MAX_Y);
  if (!clipped || clipped.byteLength === 0) return;

  const bounds = geometryBoundsWkb(clipped);
  if (!bounds) return;
  const spanX = bounds[2]! - bounds[0]!;
  const spanY = bounds[3]! - bounds[1]!;
  if (Math.max(spanX, spanY) < MIN_EXTENT_DEG) return;

  const simplified = simplifyWkb(clipped, VW_TOLERANCE, "vw", true);
  const decoded = decodeWkbPolygons(simplified);
  for (const ring of decoded) {
    // Round to 3 decimal places (~100 m precision) and drop consecutive duplicates
    const clean: Ring = [];
    for (const [x, y] of ring) {
      const rx = Math.round(x * 1000) / 1000;
      const ry = Math.round(y * 1000) / 1000;
      const prev = clean[clean.length - 1];
      if (!prev || prev[0] !== rx || prev[1] !== ry) {
        clean.push([rx, ry]);
      }
    }
    if (clean.length >= 4) {
      outputRings.push(clean);
      keptVertexCount += clean.length;
    }
  }
}

for (const feat of raw.features) {
  const geom = feat.geometry;
  if (!geom) continue;
  if (geom.type === "Polygon") {
    processExteriorRing(geom.coordinates[0]!);
  } else if (geom.type === "MultiPolygon") {
    for (const poly of geom.coordinates) {
      processExteriorRing(poly[0]!);
    }
  }
}

// Sort largest polygons first for clean readability
outputRings.sort((a, b) => b.length - a.length);

// Emit compact flat-encoded coastline.ts (decodes once at module load into CoastPolygon[])
const flatEncoded = outputRings.map((ring) => {
  const nums: number[] = [];
  for (const [x, y] of ring) {
    nums.push(x, y);
  }
  return nums;
});

const outPath = join(REPO_ROOT, "packages/app/src/map/coastline.ts");
const tsSource = `/**
 * Natural Earth 1:10m (Public Domain / CC0) NZ & Tasman coastline polygons
 * in monotonic \`150°E..190°E\` longitude (Chatham Islands wrapped \`lon < 0 ? lon + 360 : lon\`).
 *
 * Pre-compiled offline via \`scripts/build-coastline.ts\` using \`cosmkiwi-spatial-core\`
 * v${spatialCoreVersion()} (\`clipWkbToBounds\`, \`geometryBoundsWkb\`, Visvalingam-Whyatt
 * \`simplifyWkb\` with \`preserveTopology: true\`, tolerance=${VW_TOLERANCE}).
 *
 * Polygons: ${outputRings.length} · Vertices: ${keptVertexCount} (simplified from ${rawVertexCount})
 */
export interface CoastPolygon {
  readonly name: string;
  readonly coords: ReadonlyArray<readonly [number, number]>;
}

const RAW_RINGS: readonly (readonly number[])[] = [
${flatEncoded.map((nums) => `  [${nums.join(",")}],`).join("\n")}
];

export const NZ_TASMAN_COASTLINE: readonly CoastPolygon[] = RAW_RINGS.map((flat, idx) => {
  const coords: Array<readonly [number, number]> = [];
  for (let i = 0; i < flat.length; i += 2) {
    coords.push([flat[i]!, flat[i + 1]!]);
  }
  return { name: \`land-\${idx}\`, coords };
});
`;

writeFileSync(outPath, tsSource, "utf8");
const gz = Bun.gzipSync(Buffer.from(tsSource, "utf8"));
console.log(
  `[coastline] cosmkiwi-spatial-core v${spatialCoreVersion()} | ${outputRings.length} polygons, ${keptVertexCount} vertices (from ${rawVertexCount}) -> ${(tsSource.length / 1024).toFixed(1)} KB raw (${(gz.length / 1024).toFixed(1)} KB gz)`,
);
