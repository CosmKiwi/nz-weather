#!/usr/bin/env bun
/**
 * Offline NZ Hydro & River Catchment compiler for @cosmkiwi/nz-weather.
 *
 * Sources (CC BY 4.0 — NIWA / Earth Sciences New Zealand, REC2 V5):
 *   1. NZ_Large_Catchments (ArcGIS FeatureServer/0): major sea-draining river & parent hydro basins
 *   2. REC2_Layers (ArcGIS FeatureServer/0 river network + FeatureServer/1 watersheds):
 *      exact upstream hydrological sub-catchment dissolves for NZ's hydro storage lakes
 *      (Lake Pukaki, Tekapo, Ōhau, Benmore, Hāwea, Wānaka, Wakatipu, Te Anau, Manapōuri,
 *      Taupō, Tongariro, Waikaremoana, Coleridge, Cobb).
 *
 * Uses @cosmkiwi/bun-polars@0.3.1:
 *   - DataFrame.fromColumns() + writeParquet({ geo: { column: "geom" } }) (GeoParquet 1.1.0)
 *   - gridPolygonWeights(NZ_GRID, df, { geomCol: "geom", crsMode: "geographic" })
 *     (exact cos(lat)-weighted cell-to-polygon area overlap summing to 1.0 ± 1e-12)
 *
 * Uses @cosmkiwi/edge-spatial-wasm@0.3.1:
 *   - simplifyWkb(..., "vw", true) for compact topology-preserving map outlines
 *
 * Outputs:
 *   - packages/packer/data/nz-catchments-weights.json
 *   - packages/app/src/map/catchments.ts
 *   - out/nz-catchments.parquet (GeoParquet 1.1.0 archive)
 *
 * Usage:
 *   bun run scripts/build-catchments.ts [--refresh]
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DataFrame, gridPolygonWeights, readGeoParquetMeta } from "@cosmkiwi/bun-polars";
import {
  initSync,
  simplifyWkb,
  spatialCoreVersion,
} from "../packages/app/node_modules/@cosmkiwi/edge-spatial-wasm/web/edge_spatial_wasm.js";
import { NZ_REGION } from "../packages/core/src/regions.ts";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const WASM_PATH = join(
  REPO_ROOT,
  "packages/app/node_modules/@cosmkiwi/edge-spatial-wasm/web/edge_spatial_wasm_bg.wasm",
);
initSync({ module: readFileSync(WASM_PATH) });

const REFRESH = process.argv.includes("--refresh");
const OUT_DIR = join(REPO_ROOT, "out");
const RAW_CACHE_PATH = join(OUT_DIR, "nz-catchments-raw.json");
const GEOPARQUET_OUT = join(OUT_DIR, "nz-catchments.parquet");
const WEIGHTS_OUT = join(REPO_ROOT, "packages/packer/data/nz-catchments-weights.json");
const APP_OUTLINES_OUT = join(REPO_ROOT, "packages/app/src/map/catchments.ts");

const NIWA_BASE = "https://services3.arcgis.com/fp1tibNcN9mbExhG/ArcGIS/rest/services";
const LARGE_CATCHMENTS_URL = `${NIWA_BASE}/NZ_Large_Catchments/FeatureServer/0/query`;
const REC2_LINES_URL = `${NIWA_BASE}/REC2_Layers/FeatureServer/0/query`;
const REC2_WATERSHEDS_URL = `${NIWA_BASE}/REC2_Layers/FeatureServer/1/query`;

type CatchmentGroup = "hydro" | "river";
type Ring = Array<[number, number]>; // [lon, lat]

interface LargeCatchmentSpec {
  readonly kind: "large";
  readonly id: string;
  readonly parentId?: string | null;
  readonly name: string;
  readonly region: string;
  readonly group: CatchmentGroup;
  readonly objectId: number;
}

interface SubCatchmentSpec {
  readonly kind: "rec2-upstream";
  readonly id: string;
  readonly parentId: string | null;
  readonly name: string;
  readonly region: string;
  readonly group: CatchmentGroup;
  readonly outletHydroId: number;
  /** Bounding box [minLon, minLat, maxLon, maxLat] enclosing all upstream headwaters. */
  readonly searchBbox: readonly [number, number, number, number];
}

type CatchmentSpec = LargeCatchmentSpec | SubCatchmentSpec;

/**
 * 34 curated major NZ hydrological catchments:
 * - 18 Core NZ Hydro Storage Basins (Waitaki, Clutha, Waiau, Waikato + lake headwaters + Rangitāiki/Waikaremoana/Coleridge/Cobb)
 * - 16 Key Flood / Civic River Basins across North & South Islands
 */
const CATCHMENT_SPECS: readonly CatchmentSpec[] = [
  // --- Core NZ Hydro Storage Basins (Parent + Headwater Lake Sub-Basins, with exact 3-level parentId tree) ---
  { kind: "large", id: "waitaki", parentId: null, name: "Waitaki", region: "Canterbury / Otago", group: "hydro", objectId: 71 },
  { kind: "rec2-upstream", id: "benmore", parentId: "waitaki", name: "Lake Benmore (Upper Waitaki)", region: "Canterbury / Otago", group: "hydro", outletHydroId: 458079, searchBbox: [169.35, -44.72, 170.88, -43.35] },
  { kind: "rec2-upstream", id: "pukaki", parentId: "benmore", name: "Lake Pukaki", region: "Canterbury", group: "hydro", outletHydroId: 436172, searchBbox: [169.85, -44.22, 170.38, -43.40] },
  { kind: "rec2-upstream", id: "tekapo", parentId: "benmore", name: "Lake Tekapo", region: "Canterbury", group: "hydro", outletHydroId: 424933, searchBbox: [170.20, -44.06, 170.85, -43.35] },
  { kind: "rec2-upstream", id: "ohau", parentId: "benmore", name: "Lake Ōhau", region: "Canterbury / Otago", group: "hydro", outletHydroId: 439546, searchBbox: [169.48, -44.32, 170.05, -43.75] },

  { kind: "large", id: "clutha", parentId: null, name: "Clutha / Mata-Au", region: "Otago", group: "hydro", objectId: 82 },
  { kind: "rec2-upstream", id: "hawea", parentId: "clutha", name: "Lake Hāwea", region: "Otago", group: "hydro", outletHydroId: 463046, searchBbox: [169.10, -44.64, 169.72, -43.95] },
  { kind: "rec2-upstream", id: "wanaka", parentId: "clutha", name: "Lake Wānaka", region: "Otago", group: "hydro", outletHydroId: 465228, searchBbox: [168.55, -44.75, 169.42, -43.95] },
  { kind: "rec2-upstream", id: "wakatipu", parentId: "clutha", name: "Lake Wakatipu", region: "Otago / Southland", group: "hydro", outletHydroId: 492233, searchBbox: [168.02, -45.42, 168.92, -44.40] },

  { kind: "large", id: "waiau-southland", parentId: null, name: "Waiau (Southland)", region: "Southland", group: "hydro", objectId: 75 },
  { kind: "rec2-upstream", id: "manapouri", parentId: "waiau-southland", name: "Lake Manapōuri", region: "Southland", group: "hydro", outletHydroId: 537358, searchBbox: [167.10, -45.75, 168.25, -44.68] },
  { kind: "rec2-upstream", id: "te-anau", parentId: "manapouri", name: "Lake Te Anau", region: "Southland", group: "hydro", outletHydroId: 526666, searchBbox: [167.25, -45.55, 168.25, -44.68] },

  { kind: "large", id: "waikato", parentId: null, name: "Waikato", region: "Waikato", group: "hydro", objectId: 9 },
  { kind: "rec2-upstream", id: "taupo", parentId: "waikato", name: "Lake Taupō", region: "Waikato", group: "hydro", outletHydroId: 133672, searchBbox: [175.35, -39.35, 176.35, -38.55] },
  { kind: "rec2-upstream", id: "tongariro", parentId: "taupo", name: "Tongariro", region: "Waikato / Manawatū", group: "hydro", outletHydroId: 156342, searchBbox: [175.48, -39.35, 176.08, -38.92] },

  { kind: "large", id: "rangitaiki", parentId: null, name: "Rangitāiki (Matahina)", region: "Bay of Plenty", group: "hydro", objectId: 16 },
  { kind: "rec2-upstream", id: "waikaremoana", parentId: "wairoa-hb", name: "Lake Waikaremoana", region: "Hawke's Bay", group: "hydro", outletHydroId: 149450, searchBbox: [176.82, -38.88, 177.26, -38.55] },
  { kind: "rec2-upstream", id: "coleridge", parentId: "rakaia", name: "Lake Coleridge", region: "Canterbury", group: "hydro", outletHydroId: 381655, searchBbox: [171.22, -43.42, 171.65, -43.15] },
  { kind: "rec2-upstream", id: "cobb", parentId: null, name: "Cobb", region: "Tasman", group: "hydro", outletHydroId: 276819, searchBbox: [172.48, -41.18, 172.76, -40.98] },

  // --- Key Flood / Civic River Basins (all 47 major sea-draining rivers >= 1,000 km2 + Hutt) ---
  { kind: "large", id: "wairoa-northland", name: "Northern Wairoa", region: "Northland", group: "river", objectId: 5 },
  { kind: "large", id: "piako", name: "Piako", region: "Waikato / Hauraki", group: "river", objectId: 8 },
  { kind: "large", id: "waihou", name: "Waihou", region: "Waikato / Hauraki", group: "river", objectId: 7 },
  { kind: "large", id: "kaituna", name: "Kaituna", region: "Bay of Plenty", group: "river", objectId: 12 },
  { kind: "large", id: "whakatane", name: "Whakatāne", region: "Bay of Plenty", group: "river", objectId: 17 },
  { kind: "large", id: "waioeka", name: "Waioeka", region: "Bay of Plenty", group: "river", objectId: 90 },
  { kind: "large", id: "motu", name: "Motu", region: "Bay of Plenty / Gisborne", group: "river", objectId: 14 },
  { kind: "large", id: "waiapu", name: "Waiapu", region: "Gisborne / East Cape", group: "river", objectId: 13 },
  { kind: "large", id: "waipaoa", name: "Waipaoa (Gisborne)", region: "Gisborne", group: "river", objectId: 22 },
  { kind: "large", id: "wairoa-hb", name: "Wairoa (Hawke's Bay)", region: "Hawke's Bay", group: "river", objectId: 24 },
  { kind: "large", id: "mohaka", name: "Mohaka", region: "Hawke's Bay", group: "river", objectId: 25 },
  { kind: "large", id: "ngaruroro", name: "Ngaruroro", region: "Hawke's Bay", group: "river", objectId: 27 },
  { kind: "large", id: "tukituki", name: "Tukituki", region: "Hawke's Bay", group: "river", objectId: 29 },
  { kind: "large", id: "mokau", name: "Mōkau", region: "Taranaki / Waikato", group: "river", objectId: 21 },
  { kind: "large", id: "waitara", name: "Waitara", region: "Taranaki", group: "river", objectId: 23 },
  { kind: "large", id: "patea", name: "Pātea", region: "Taranaki", group: "river", objectId: 30 },
  { kind: "large", id: "waitotara", name: "Waitōtara", region: "Taranaki / Whanganui", group: "river", objectId: 31 },
  { kind: "large", id: "whanganui", name: "Whanganui", region: "Manawatū-Whanganui", group: "river", objectId: 32 },
  { kind: "large", id: "whangaehu", name: "Whangaehu", region: "Manawatū-Whanganui", group: "river", objectId: 33 },
  { kind: "large", id: "rangitikei", name: "Rangitīkei", region: "Manawatū-Whanganui", group: "river", objectId: 35 },
  { kind: "large", id: "manawatu", name: "Manawatū", region: "Manawatū-Whanganui", group: "river", objectId: 37 },
  { kind: "large", id: "ruamahanga", name: "Ruamāhanga", region: "Wellington / Wairarapa", group: "river", objectId: 41 },
  { kind: "large", id: "hutt", name: "Hutt", region: "Wellington", group: "river", objectId: 40 },
  { kind: "large", id: "motueka", name: "Motueka", region: "Tasman", group: "river", objectId: 44 },
  { kind: "large", id: "karamea", name: "Karamea", region: "West Coast / Buller", group: "river", objectId: 45 },
  { kind: "large", id: "wairau", name: "Wairau", region: "Marlborough", group: "river", objectId: 88 },
  { kind: "large", id: "awatere", name: "Awatere", region: "Marlborough", group: "river", objectId: 49 },
  { kind: "large", id: "clarence", name: "Clarence / Waiau Toa", region: "Marlborough / Canterbury", group: "river", objectId: 51 },
  { kind: "large", id: "buller", name: "Buller / Kawatiri", region: "West Coast / Tasman", group: "river", objectId: 50 },
  { kind: "large", id: "grey", name: "Grey / Māwheranui", region: "West Coast", group: "river", objectId: 52 },
  { kind: "large", id: "taramakau", name: "Taramakau", region: "West Coast", group: "river", objectId: 53 },
  { kind: "large", id: "hokitika", name: "Hokitika", region: "West Coast", group: "river", objectId: 55 },
  { kind: "large", id: "haast", name: "Haast", region: "West Coast", group: "river", objectId: 62 },
  { kind: "large", id: "hollyford", name: "Hollyford / Whakatipu Kā Tuka", region: "Fiordland / Southland", group: "river", objectId: 69 },
  { kind: "large", id: "waiau-uwha", name: "Waiau Uwha", region: "Canterbury", group: "river", objectId: 56 },
  { kind: "large", id: "hurunui", name: "Hurunui", region: "Canterbury", group: "river", objectId: 57 },
  { kind: "large", id: "ashley", name: "Ashley / Rakahuri", region: "Canterbury", group: "river", objectId: 85 },
  { kind: "large", id: "waimakariri", name: "Waimakariri", region: "Canterbury", group: "river", objectId: 84 },
  { kind: "large", id: "selwyn", name: "Selwyn / Waikirikiri", region: "Canterbury", group: "river", objectId: 83 },
  { kind: "large", id: "rakaia", name: "Rakaia", region: "Canterbury", group: "river", objectId: 86 },
  { kind: "large", id: "ashburton", name: "Ashburton / Hakatere", region: "Canterbury", group: "river", objectId: 64 },
  { kind: "large", id: "rangitata", name: "Rangitata", region: "Canterbury", group: "river", objectId: 67 },
  { kind: "large", id: "opihi", name: "Opihi", region: "Canterbury", group: "river", objectId: 87 },
  { kind: "large", id: "taieri", name: "Taieri", region: "Otago", group: "river", objectId: 73 },
  { kind: "large", id: "mataura", name: "Mataura", region: "Southland / Otago", group: "river", objectId: 80 },
  { kind: "large", id: "oreti", name: "Ōreti", region: "Southland", group: "river", objectId: 78 },
  { kind: "large", id: "aparima", name: "Aparima", region: "Southland", group: "river", objectId: 77 },
];

interface RawCatchment {
  readonly id: string;
  readonly name: string;
  readonly region: string;
  readonly group: CatchmentGroup;
  readonly areaKm2: number;
  readonly source: string;
  /** Exterior rings in WGS84 [lon, lat] (1+ polygons). */
  readonly rings: Ring[];
}

function wrapLon(lon: number): number {
  return lon < 0 ? lon + 360 : lon;
}

async function fetchJsonPost<T>(url: string, params: Record<string, string>): Promise<T> {
  const body = new URLSearchParams(params).toString();
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as T & { error?: { message?: string } };
      if (json && typeof json === "object" && "error" in json && json.error) {
        throw new Error(`ArcGIS error: ${json.error.message ?? JSON.stringify(json.error)}`);
      }
      return json;
    } catch (err) {
      if (attempt === 4) throw err;
      await new Promise((r) => setTimeout(r, 400 * 2 ** (attempt - 1)));
    }
  }
  throw new Error("Unreachable");
}

function ringSignedAreaDeg2(ring: Ring): number {
  let sum = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const [x1, y1] = ring[i]!;
    const [x2, y2] = ring[i + 1]!;
    sum += x1 * y2 - x2 * y1;
  }
  return sum * 0.5;
}

function ringCentroid(ring: Ring): [number, number] {
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const [x1, y1] = ring[i]!;
    const [x2, y2] = ring[i + 1]!;
    const cross = x1 * y2 - x2 * y1;
    a += cross;
    cx += (x1 + x2) * cross;
    cy += (y1 + y2) * cross;
  }
  if (Math.abs(a) < 1e-12) {
    let sx = 0, sy = 0;
    for (const [x, y] of ring) { sx += x; sy += y; }
    return [sx / ring.length, sy / ring.length];
  }
  return [cx / (3 * a), cy / (3 * a)];
}

/**
 * Dissolves a planar subdivision of touching watershed polygons into clean exterior
 * boundary rings by canceling opposite directed edges `(A->B)` vs `(B->A)` and
 * chaining the remaining boundary edges into closed loops.
 */
function dissolveWatershedRings(polys: Ring[]): Ring[] {
  const edgeCount = new Map<string, number>();
  const coordsByKey = new Map<string, [number, number]>();

  const ptKey = (x: number, y: number): string => {
    const rx = Math.round(x * 1e4) / 1e4;
    const ry = Math.round(y * 1e4) / 1e4;
    const k = `${rx},${ry}`;
    if (!coordsByKey.has(k)) coordsByKey.set(k, [rx, ry]);
    return k;
  };

  for (const ring of polys) {
    // Normalize each sub-polygon ring to CCW so shared interior edges always have opposite orientation
    const oriented = ringSignedAreaDeg2(ring) < 0 ? [...ring].reverse() : ring;
    for (let i = 0; i < oriented.length - 1; i++) {
      const a = ptKey(oriented[i]![0], oriented[i]![1]);
      const b = ptKey(oriented[i + 1]![0], oriented[i + 1]![1]);
      if (a === b) continue;
      const rev = `${b}|${a}`;
      const revCnt = edgeCount.get(rev) ?? 0;
      if (revCnt > 0) {
        if (revCnt === 1) edgeCount.delete(rev);
        else edgeCount.set(rev, revCnt - 1);
      } else {
        const fwd = `${a}|${b}`;
        edgeCount.set(fwd, (edgeCount.get(fwd) ?? 0) + 1);
      }
    }
  }

  // Build adjacency map from remaining boundary edges
  const outAdj = new Map<string, string[]>();
  for (const [edge, count] of edgeCount) {
    const sep = edge.indexOf("|");
    const a = edge.slice(0, sep);
    const b = edge.slice(sep + 1);
    let list = outAdj.get(a);
    if (!list) {
      list = [];
      outAdj.set(a, list);
    }
    for (let k = 0; k < count; k++) list.push(b);
  }

  const loops: Ring[] = [];
  for (const [start] of outAdj) {
    while ((outAdj.get(start)?.length ?? 0) > 0) {
      const loopKeys: string[] = [start];
      let cur = start;
      while (true) {
        const nexts = outAdj.get(cur);
        if (!nexts || nexts.length === 0) break;
        const nxt = nexts.pop()!;
        loopKeys.push(nxt);
        cur = nxt;
        if (cur === start) break;
      }
      if (loopKeys.length >= 4 && loopKeys[loopKeys.length - 1] === start) {
        const ring: Ring = loopKeys.map((k) => coordsByKey.get(k)!);
        // Keep only exterior (CCW, positive area) rings; drop tiny internal holes
        if (ringSignedAreaDeg2(ring) > 1e-6) {
          loops.push(ring);
        }
      }
    }
  }

  loops.sort((a, b) => Math.abs(ringSignedAreaDeg2(b)) - Math.abs(ringSignedAreaDeg2(a)));
  return loops;
}

async function fetchLargeCatchments(specs: readonly LargeCatchmentSpec[]): Promise<RawCatchment[]> {
  console.log(`[niwa] Fetching ${specs.length} parent basins from NZ_Large_Catchments (unsimplified for exact shared ridges)...`);
  const byObjId = new Map<
    number,
    {
      properties: { OBJECTID: number; RivName: string; CUM_AREA: number };
      geometry:
        | { type: "Polygon"; coordinates: number[][][] }
        | { type: "MultiPolygon"; coordinates: number[][][][] };
    }
  >();

  // Fetch in small batches of 8 without maxAllowableOffset so adjacent basins share exact bit-for-bit ridge vertices
  const batchSize = 8;
  for (let i = 0; i < specs.length; i += batchSize) {
    const batch = specs.slice(i, i + batchSize);
    const ids = batch.map((s) => s.objectId).join(",");
    const geo = await fetchJsonPost<{
      features: Array<{
        properties: { OBJECTID: number; RivName: string; CUM_AREA: number };
        geometry:
          | { type: "Polygon"; coordinates: number[][][] }
          | { type: "MultiPolygon"; coordinates: number[][][][] };
      }>;
    }>(LARGE_CATCHMENTS_URL, {
      where: `OBJECTID IN (${ids})`,
      outFields: "OBJECTID,RivName,CUM_AREA",
      geometryPrecision: "4",
      f: "geojson",
    });
    for (const f of geo.features ?? []) {
      byObjId.set(f.properties.OBJECTID, f);
    }
  }
  const out: RawCatchment[] = [];

  for (const spec of specs) {
    const feat = byObjId.get(spec.objectId);
    if (!feat) throw new Error(`Missing OBJECTID=${spec.objectId} (${spec.id}) in NZ_Large_Catchments`);
    const rings: Ring[] = [];
    if (feat.geometry.type === "Polygon") {
      rings.push(feat.geometry.coordinates[0]!.map((p) => [wrapLon(p[0]!), p[1]!]));
    } else if (feat.geometry.type === "MultiPolygon") {
      for (const poly of feat.geometry.coordinates) {
        rings.push(poly[0]!.map((p) => [wrapLon(p[0]!), p[1]!]));
      }
    }
    // Keep only significant polygons (> 0.0005 deg^2 ~ 5 km^2)
    rings.sort((a, b) => Math.abs(ringSignedAreaDeg2(b)) - Math.abs(ringSignedAreaDeg2(a)));
    const kept = rings.filter((r, i) => i === 0 || Math.abs(ringSignedAreaDeg2(r)) > 0.0005);
    const areaKm2 = Math.round((feat.properties.CUM_AREA || 0) / 1e6);
    out.push({
      id: spec.id,
      name: spec.name,
      region: spec.region,
      group: spec.group,
      areaKm2,
      source: `NIWA NZ_Large_Catchments OBJECTID=${spec.objectId}`,
      rings: kept,
    });
  }
  return out;
}

async function fetchRec2UpstreamCatchment(spec: SubCatchmentSpec): Promise<RawCatchment> {
  const t0 = performance.now();
  // 1. Page all river network edges inside searchBbox
  const edges: Array<{ HydroID: number; NextDownID: number; CUM_AREA: number }> = [];
  let offset = 0;
  while (true) {
    const j = await fetchJsonPost<{
      features?: Array<{ attributes: { HydroID: number; NextDownID: number; CUM_AREA: number } }>;
      exceededTransferLimit?: boolean;
    }>(REC2_LINES_URL, {
      geometry: spec.searchBbox.join(","),
      geometryType: "esriGeometryEnvelope",
      inSR: "4326",
      spatialRel: "esriSpatialRelIntersects",
      outFields: "HydroID,NextDownID,CUM_AREA",
      returnGeometry: "false",
      resultOffset: String(offset),
      resultRecordCount: "2000",
      f: "json",
    });
    const feats = j.features ?? [];
    if (feats.length === 0) break;
    for (const f of feats) edges.push(f.attributes);
    if (!j.exceededTransferLimit) break;
    offset += feats.length;
  }

  // 2. Upstream BFS from outletHydroId
  const upMap = new Map<number, number[]>();
  let outletCumArea = 0;
  for (const e of edges) {
    if (e.HydroID === spec.outletHydroId) outletCumArea = e.CUM_AREA;
    let list = upMap.get(e.NextDownID);
    if (!list) {
      list = [];
      upMap.set(e.NextDownID, list);
    }
    list.push(e.HydroID);
  }

  const visited = new Set<number>([spec.outletHydroId]);
  const stack = [spec.outletHydroId];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    for (const up of upMap.get(cur) ?? []) {
      if (!visited.has(up)) {
        visited.add(up);
        stack.push(up);
      }
    }
  }
  const hydroIds = [...visited];

  // 3. Batch-fetch watershed polygons in parallel (300 IDs/request, concurrency 8)
  const batchSize = 300;
  const batches: number[][] = [];
  for (let i = 0; i < hydroIds.length; i += batchSize) {
    batches.push(hydroIds.slice(i, i + batchSize));
  }

  const subRings: Ring[] = [];
  let totalAreaM2 = 0;
  let nextBatch = 0;
  const concurrency = 8;

  await Promise.all(
    Array.from({ length: Math.min(concurrency, batches.length) }, async () => {
      while (true) {
        const bi = nextBatch++;
        if (bi >= batches.length) return;
        const batch = batches[bi]!;
        const geo = await fetchJsonPost<{
          features?: Array<{
            properties: { HydroID: number; Area?: number };
            geometry:
              | { type: "Polygon"; coordinates: number[][][] }
              | { type: "MultiPolygon"; coordinates: number[][][][] };
          }>;
        }>(REC2_WATERSHEDS_URL, {
          where: `HydroID IN (${batch.join(",")})`,
          outFields: "HydroID,Area",
          geometryPrecision: "4",
          f: "geojson",
        });
        for (const f of geo.features ?? []) {
          totalAreaM2 += f.properties.Area ?? 0;
          if (!f.geometry) continue;
          if (f.geometry.type === "Polygon") {
            subRings.push(f.geometry.coordinates[0]!.map((p) => [wrapLon(p[0]!), p[1]!]));
          } else if (f.geometry.type === "MultiPolygon") {
            for (const poly of f.geometry.coordinates) {
              subRings.push(poly[0]!.map((p) => [wrapLon(p[0]!), p[1]!]));
            }
          }
        }
      }
    }),
  );

  // 4. Dissolve touching watersheds into clean outer boundary ring(s)
  const dissolved = dissolveWatershedRings(subRings);
  if (dissolved.length === 0) {
    throw new Error(`Dissolve produced 0 rings for ${spec.id} (${hydroIds.length} watersheds)`);
  }
  const areaKm2 = Math.round((outletCumArea > 0 ? outletCumArea : totalAreaM2) / 1e6);
  const elapsed = ((performance.now() - t0) / 1000).toFixed(1);
  console.log(
    `[niwa] ${spec.id.padEnd(14)} | ${String(hydroIds.length).padStart(5)} watersheds -> ${dissolved.length} ring(s) | ${String(areaKm2).padStart(5)} km2 (${elapsed}s)`,
  );

  return {
    id: spec.id,
    name: spec.name,
    region: spec.region,
    group: spec.group,
    areaKm2,
    source: `NIWA REC2 V5 upstream dissolve (outlet HydroID=${spec.outletHydroId}, n=${hydroIds.length})`,
    rings: dissolved,
  };
}

/** Encodes 1+ exterior rings as ISO WKB little-endian Polygon (3) or MultiPolygon (6). */
function encodeRingsWkb(rings: readonly Ring[]): Uint8Array {
  function encodeSinglePolygon(ring: Ring): Uint8Array {
    const n = ring.length;
    const buf = new ArrayBuffer(1 + 4 + 4 + 4 + n * 16);
    const v = new DataView(buf);
    let o = 0;
    v.setUint8(o, 1); o += 1;
    v.setUint32(o, 3, true); o += 4;
    v.setUint32(o, 1, true); o += 4;
    v.setUint32(o, n, true); o += 4;
    for (const [x, y] of ring) {
      v.setFloat64(o, x, true); o += 8;
      v.setFloat64(o, y, true); o += 8;
    }
    return new Uint8Array(buf);
  }

  if (rings.length === 1) return encodeSinglePolygon(rings[0]!);
  const parts = rings.map(encodeSinglePolygon);
  const totalLen = 1 + 4 + 4 + parts.reduce((s, p) => s + p.byteLength, 0);
  const out = new Uint8Array(totalLen);
  const v = new DataView(out.buffer);
  v.setUint8(0, 1);
  v.setUint32(1, 6, true); // wkbMultiPolygon
  v.setUint32(5, parts.length, true);
  let off = 9;
  for (const p of parts) {
    out.set(p, off);
    off += p.byteLength;
  }
  return out;
}

/** Decodes exterior rings from WKB Polygon (3) or MultiPolygon (6). */
function decodeWkbPolygons(wkb: Uint8Array): Ring[] {
  const view = new DataView(wkb.buffer, wkb.byteOffset, wkb.byteLength);
  const rings: Ring[] = [];

  function readPolygon(offset: number): number {
    const le = view.getUint8(offset) === 1; offset += 1;
    const geomType = view.getUint32(offset, le) & 0xff; offset += 4;
    if (geomType !== 3) throw new Error(`Expected WKB Polygon (3), got ${geomType}`);
    const numRings = view.getUint32(offset, le); offset += 4;
    for (let r = 0; r < numRings; r++) {
      const numPts = view.getUint32(offset, le); offset += 4;
      const ring: Ring = [];
      for (let i = 0; i < numPts; i++) {
        const x = view.getFloat64(offset, le); offset += 8;
        const y = view.getFloat64(offset, le); offset += 8;
        ring.push([x, y]);
      }
      if (r === 0 && ring.length >= 4) rings.push(ring);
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
    for (let p = 0; p < numPolys; p++) offset = readPolygon(offset);
  }
  return rings;
}

async function loadOrFetchRawCatchments(): Promise<RawCatchment[]> {
  const refreshLarge = process.argv.includes("--refresh-large");
  const existingById = new Map<string, RawCatchment>();
  if (existsSync(RAW_CACHE_PATH)) {
    const cached = JSON.parse(readFileSync(RAW_CACHE_PATH, "utf8")) as RawCatchment[];
    for (const c of cached) existingById.set(c.id, c);
  }

  const allCached = !REFRESH && !refreshLarge && CATCHMENT_SPECS.every((s) => existingById.has(s.id));
  if (allCached) {
    console.log(`[cache] Reading all ${CATCHMENT_SPECS.length} cached NIWA catchments from ${RAW_CACHE_PATH}`);
    return CATCHMENT_SPECS.map((s) => existingById.get(s.id)!);
  }

  mkdirSync(OUT_DIR, { recursive: true });
  const largeSpecs = CATCHMENT_SPECS.filter((s): s is LargeCatchmentSpec => s.kind === "large");
  const subSpecs = CATCHMENT_SPECS.filter((s): s is SubCatchmentSpec => s.kind === "rec2-upstream");

  const needLarge =
    REFRESH || refreshLarge ? largeSpecs : largeSpecs.filter((s) => !existingById.has(s.id));
  if (needLarge.length > 0) {
    const fetchedLarge = await fetchLargeCatchments(needLarge);
    for (const c of fetchedLarge) existingById.set(c.id, c);
  }

  for (const sub of subSpecs) {
    if (REFRESH || !existingById.has(sub.id)) {
      const c = await fetchRec2UpstreamCatchment(sub);
      existingById.set(c.id, c);
    }
  }

  const ordered = CATCHMENT_SPECS.map((s) => existingById.get(s.id)!);
  writeFileSync(RAW_CACHE_PATH, JSON.stringify(ordered), "utf8");
  console.log(`[cache] Wrote ${ordered.length} raw catchments -> ${RAW_CACHE_PATH}`);
  return ordered;
}

/**
 * Douglas-Peucker polyline simplification keeping endpoints fixed.
 */
function simplifyArcDP(pts: Ring, tol: number): Ring {
  if (pts.length <= 2) return pts;
  const tolSq = tol * tol;
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;

  const stack: Array<[number, number]> = [[0, pts.length - 1]];
  while (stack.length > 0) {
    const [a, b] = stack.pop()!;
    const [ax, ay] = pts[a]!;
    const [bx, by] = pts[b]!;
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;

    let maxD2 = -1;
    let maxIdx = -1;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = pts[i]!;
      let d2: number;
      if (lenSq === 0) {
        d2 = (px - ax) ** 2 + (py - ay) ** 2;
      } else {
        const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
        const projX = ax + t * dx;
        const projY = ay + t * dy;
        d2 = (px - projX) ** 2 + (py - projY) ** 2;
      }
      if (d2 > maxD2) {
        maxD2 = d2;
        maxIdx = i;
      }
    }
    if (maxD2 > tolSq && maxIdx >= 0) {
      keep[maxIdx] = 1;
      stack.push([a, maxIdx], [maxIdx, b]);
    }
  }

  const out: Ring = [];
  for (let i = 0; i < pts.length; i++) {
    if (keep[i]) out.push(pts[i]!);
  }
  return out;
}

/**
 * Topology-preserving shared-arc coverage simplification (TopoJSON trick):
 * 1. Snaps coordinates to 1e-4° (~10 m, matching NIWA REC2 precision).
 * 2. Identifies junction vertices where the set of touching basins changes.
 * 3. Splits every ring into maximal arcs between junctions, deduplicating
 *    shared arcs regardless of direction (A->B vs B->A).
 * 4. Simplifies each unique arc once (endpoints fixed) and reassembles rings
 *    so neighbouring catchments share exact bit-for-bit ridge vertices (zero slivers).
 */
function simplifyCoverageSharedArcs(
  catchments: readonly RawCatchment[],
  tolDeg: number,
): number[][][] {
  const snap = (n: number) => Math.round(n * 1e4) / 1e4;
  const ptKey = (x: number, y: number) => `${x},${y}`;
  const edgeKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

  // Snap rings & drop consecutive duplicate points
  const snappedRings: Ring[][] = catchments.map((c) =>
    c.rings.map((ring) => {
      const clean: Ring = [];
      for (const [x, y] of ring) {
        const sx = snap(x);
        const sy = snap(y);
        const prev = clean[clean.length - 1];
        if (!prev || prev[0] !== sx || prev[1] !== sy) clean.push([sx, sy]);
      }
      if (clean.length >= 2) {
        const first = clean[0]!;
        const last = clean[clean.length - 1]!;
        if (first[0] !== last[0] || first[1] !== last[1]) clean.push([first[0], first[1]]);
      }
      return clean;
    }),
  );

  // Map each undirected edge to the sorted set of basin indices sharing it
  const edgeBasins = new Map<string, Set<number>>();
  const vertexEdges = new Map<string, Set<string>>();

  for (let bi = 0; bi < snappedRings.length; bi++) {
    for (const ring of snappedRings[bi]!) {
      for (let i = 0; i < ring.length - 1; i++) {
        const a = ptKey(ring[i]![0], ring[i]![1]);
        const b = ptKey(ring[i + 1]![0], ring[i + 1]![1]);
        if (a === b) continue;
        const ek = edgeKey(a, b);
        let bset = edgeBasins.get(ek);
        if (!bset) {
          bset = new Set();
          edgeBasins.set(ek, bset);
        }
        bset.add(bi);
        let va = vertexEdges.get(a);
        if (!va) { va = new Set(); vertexEdges.set(a, va); }
        va.add(ek);
        let vb = vertexEdges.get(b);
        if (!vb) { vb = new Set(); vertexEdges.set(b, vb); }
        vb.add(ek);
      }
    }
  }

  // A vertex is a junction if degree !== 2 OR its incident edges belong to different basin sets
  const edgeSig = (ek: string): string => [...(edgeBasins.get(ek) ?? [])].sort((a, b) => a - b).join(",");
  const junctions = new Set<string>();
  for (const [vk, edges] of vertexEdges) {
    if (edges.size !== 2) {
      junctions.add(vk);
      continue;
    }
    const [e1, e2] = [...edges];
    if (edgeSig(e1!) !== edgeSig(e2!)) {
      junctions.add(vk);
    }
  }

  // Cache simplified arcs keyed canonically so reverse traversals reuse exact reversed vertices
  const arcCache = new Map<string, Ring>();
  const simplifyCanonicalArc = (arc: Ring): Ring => {
    const fwdKey = arc.map(([x, y]) => ptKey(x, y)).join(";");
    const revArc = [...arc].reverse();
    const revKey = revArc.map(([x, y]) => ptKey(x, y)).join(";");
    const canonicalForward = fwdKey <= revKey;
    const key = canonicalForward ? fwdKey : revKey;

    let cached = arcCache.get(key);
    if (!cached) {
      const src = canonicalForward ? arc : revArc;
      cached = simplifyArcDP(src, tolDeg).map(([x, y]) => [
        Math.round(x * 1000) / 1000,
        Math.round(y * 1000) / 1000,
      ]);
      arcCache.set(key, cached);
    }
    return canonicalForward ? cached : [...cached].reverse();
  };

  let sharedArcCount = 0;
  const result: number[][][] = snappedRings.map((rings) => {
    const flatRings: number[][] = [];
    for (const ring of rings) {
      if (ring.length < 4) continue;
      // Open ring (drop closing duplicate)
      const open = ring.slice(0, -1);
      const jIndices: number[] = [];
      for (let i = 0; i < open.length; i++) {
        if (junctions.has(ptKey(open[i]![0], open[i]![1]))) jIndices.push(i);
      }

      const assembled: Ring = [];
      if (jIndices.length === 0) {
        // Isolated ring with no junctions (e.g. island or standalone): split at 2 antipodal points
        const mid = Math.floor(open.length / 2);
        const a1 = simplifyCanonicalArc([...open.slice(0, mid + 1)]);
        const a2 = simplifyCanonicalArc([...open.slice(mid), open[0]!]);
        assembled.push(...a1, ...a2.slice(1));
      } else {
        for (let k = 0; k < jIndices.length; k++) {
          const start = jIndices[k]!;
          const end = jIndices[(k + 1) % jIndices.length]!;
          const arc: Ring = [];
          if (end > start) {
            for (let i = start; i <= end; i++) arc.push(open[i]!);
          } else {
            for (let i = start; i < open.length; i++) arc.push(open[i]!);
            for (let i = 0; i <= end; i++) arc.push(open[i]!);
          }
          const simp = simplifyCanonicalArc(arc);
          if (assembled.length === 0) assembled.push(...simp);
          else assembled.push(...simp.slice(1));
        }
      }

      const flat: number[] = [];
      let prevX = NaN, prevY = NaN;
      for (const [x, y] of assembled) {
        if (x !== prevX || y !== prevY) {
          flat.push(x, y);
          prevX = x;
          prevY = y;
        }
      }
      if (flat.length >= 8) flatRings.push(flat);
    }
    return flatRings;
  });

  sharedArcCount = arcCache.size;
  console.log(
    `[topology] Shared-arc simplification: ${junctions.size} junctions, ${sharedArcCount} unique arcs (tol=${tolDeg}°, zero ridge slivers)`,
  );
  return result;
}

async function main() {
  const catchments = await loadOrFetchRawCatchments();
  mkdirSync(dirname(WEIGHTS_OUT), { recursive: true });
  mkdirSync(OUT_DIR, { recursive: true });

  // 1. Build @cosmkiwi/bun-polars DataFrame with WKB geometries
  const wkbList = catchments.map((c) => encodeRingsWkb(c.rings));
  using polygonsDf = DataFrame.fromColumns({
    id: catchments.map((c) => c.id),
    name: catchments.map((c) => c.name),
    region: catchments.map((c) => c.region),
    group: catchments.map((c) => c.group),
    area_km2: new Float64Array(catchments.map((c) => c.areaKm2)),
    geom: wkbList,
  });

  // Archive as GeoParquet 1.1.0 for offline spatial workflows
  polygonsDf.writeParquet(GEOPARQUET_OUT, {
    compression: "zstd",
    geo: { column: "geom" },
  });
  const geoMeta = readGeoParquetMeta(GEOPARQUET_OUT);
  console.log(
    `[geoparquet] Wrote ${GEOPARQUET_OUT} (version=${geoMeta?.version}, primary=${geoMeta?.primary_column})`,
  );

  // 2. Compute exact cos(lat)-weighted GFS grid-to-catchment sparse weights
  const tW0 = performance.now();
  using weightsDf = gridPolygonWeights(NZ_REGION.grid, polygonsDf, {
    geomCol: "geom",
    crsMode: "geographic",
  });
  const wMs = (performance.now() - tW0).toFixed(1);
  console.log(
    `[bun-polars] gridPolygonWeights() computed ${weightsDf.height} sparse (catchment, cell) weights in ${wMs} ms`,
  );

  const cols = weightsDf.toColumnar(["polygon_idx", "cell_idx", "area_weight"]);
  const polyIdx = (cols.polygon_idx as { data: Uint32Array }).data;
  const cellIdx = (cols.cell_idx as { data: Uint32Array }).data;
  const areaWeight = (cols.area_weight as { data: Float64Array }).data;

  const grouped: Array<Array<[number, number]>> = catchments.map(() => []);
  for (let i = 0; i < weightsDf.height; i++) {
    grouped[polyIdx[i]!]!.push([cellIdx[i]!, areaWeight[i]!]);
  }

  // 3. Verify exact weight conservation (sum === 1.0 ± 1e-12) & build artifacts
  const weightEntries = catchments.map((c, idx) => {
    const pairs = grouped[idx]!;
    if (pairs.length === 0) {
      throw new Error(`Catchment "${c.id}" matched 0 GFS grid cells!`);
    }
    pairs.sort((a, b) => a[0] - b[0]);
    const sum = pairs.reduce((s, [, w]) => s + w, 0);
    if (Math.abs(sum - 1.0) > 1e-12) {
      throw new Error(`Weight conservation failed for "${c.id}": sum=${sum}`);
    }

    // Centroid & bbox from primary exterior ring
    const primaryRing = c.rings[0]!;
    const [cLon, cLat] = ringCentroid(primaryRing);
    let minLon = Infinity, maxLon = -Infinity, minLat = Infinity, maxLat = -Infinity;
    for (const r of c.rings) {
      for (const [x, y] of r) {
        if (x < minLon) minLon = x;
        if (x > maxLon) maxLon = x;
        if (y < minLat) minLat = y;
        if (y > maxLat) maxLat = y;
      }
    }

    const spec = CATCHMENT_SPECS[idx]!;
    return {
      id: c.id,
      parentId: spec.parentId ?? null,
      name: c.name,
      region: c.region,
      group: c.group,
      areaKm2: c.areaKm2,
      centroid: [Math.round(cLat * 1e4) / 1e4, Math.round(cLon * 1e4) / 1e4] as [number, number],
      bbox: [
        Math.round(minLon * 1e3) / 1e3,
        Math.round(minLat * 1e3) / 1e3,
        Math.round(maxLon * 1e3) / 1e3,
        Math.round(maxLat * 1e3) / 1e3,
      ] as [number, number, number, number],
      weights: pairs,
    };
  });

  const weightsArtifact = {
    schemaVersion: 1,
    region: "nz",
    source: "NIWA NZ Large Catchments & REC2 V5 Watersheds (CC BY 4.0)",
    grid: NZ_REGION.grid,
    catchments: weightEntries,
  };

  const weightsJson = JSON.stringify(weightsArtifact, null, 2);
  writeFileSync(WEIGHTS_OUT, weightsJson, "utf8");
  console.log(
    `[weights] Wrote ${WEIGHTS_OUT} (${weightEntries.length} catchments, ${(weightsJson.length / 1024).toFixed(1)} KB raw)`,
  );

  // 4. Simplify outlines with topology-preserving shared-arc coverage simplification (zero ridge slivers)
  const sharedFlatRings = simplifyCoverageSharedArcs(catchments, 0.014);
  let totalVertices = 0;
  const appOutlines = catchments.map((c, idx) => {
    const flatRings = sharedFlatRings[idx]!;
    for (const flat of flatRings) totalVertices += flat.length / 2;
    const meta = weightEntries[idx]!;
    const spec = CATCHMENT_SPECS[idx]!;
    return {
      id: c.id,
      parentId: spec.parentId ?? null,
      name: c.name,
      region: c.region,
      group: c.group,
      areaKm2: c.areaKm2,
      centroid: meta.centroid,
      bbox: meta.bbox,
      rings: flatRings,
    };
  });

  const tsSource = `/**
 * Simplified New Zealand Hydro & River Catchment outlines (NIWA REC2 V5 / NZ Large Catchments, CC BY 4.0)
 * in WGS84 / monotonic \`150°E..190°E\` coordinates.
 *
 * Pre-compiled offline via \`scripts/build-catchments.ts\` using \`@cosmkiwi/bun-polars\`
 * and shared-arc topology-preserving coverage simplification (zero ridge slivers/overlaps).
 *
 * Catchments: ${appOutlines.length} · Vertices: ${totalVertices}
 */
export interface CatchmentOutline {
  readonly id: string;
  readonly parentId: string | null;
  readonly name: string;
  readonly region: string;
  readonly group: "hydro" | "river";
  readonly areaKm2: number;
  readonly centroid: readonly [number, number]; // [lat, lon]
  readonly bbox: readonly [number, number, number, number]; // [minLon, minLat, maxLon, maxLat]
  /** Flat [lon0, lat0, lon1, lat1, ...] exterior rings. */
  readonly rings: readonly (readonly number[])[];
}

export const NZ_CATCHMENT_OUTLINES: readonly CatchmentOutline[] = ${JSON.stringify(appOutlines, null, 2)};

export const NZ_CATCHMENT_OUTLINE_BY_ID: ReadonlyMap<string, CatchmentOutline> = new Map(
  NZ_CATCHMENT_OUTLINES.map((c) => [c.id, c]),
);
`;

  writeFileSync(APP_OUTLINES_OUT, tsSource, "utf8");
  const gz = Bun.gzipSync(Buffer.from(tsSource, "utf8"));
  console.log(
    `[outlines] Wrote ${APP_OUTLINES_OUT} (${appOutlines.length} catchments, ${totalVertices} vertices, ${(tsSource.length / 1024).toFixed(1)} KB raw / ${(gz.length / 1024).toFixed(1)} KB gz)`,
  );
}

await main();
