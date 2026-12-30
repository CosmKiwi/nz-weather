import type { CatchmentForecast, CatchmentGroup } from "@cosmkiwi/nz-weather";

export type CatchmentFilterGroup = "all" | CatchmentGroup;
export type CatchmentTableGrouping = "flat" | "scheme";
export type CatchmentChartMetric = "rainMm" | "volumeMm3" | "peakRateM3s";

export interface SchemeDef {
  readonly id: string;
  readonly name: string;
  readonly group: CatchmentGroup;
  readonly memberIds: readonly string[];
}

/**
 * Hydrological scheme groupings for NZ's 35 curated catchments.
 * Nested hydro lake sub-basins are grouped under their parent scheme so
 * aggregate rain-volume KPIs never double-count nested headwaters.
 */
export const NZ_CATCHMENT_SCHEMES: readonly SchemeDef[] = [
  {
    id: "scheme-waitaki",
    name: "Waitaki Scheme",
    group: "hydro",
    memberIds: ["waitaki", "benmore", "pukaki", "tekapo", "ohau"],
  },
  {
    id: "scheme-clutha",
    name: "Clutha / Mata-Au Scheme",
    group: "hydro",
    memberIds: ["clutha", "wakatipu", "wanaka", "hawea"],
  },
  {
    id: "scheme-waiau",
    name: "Waiau (Southland) Scheme",
    group: "hydro",
    memberIds: ["waiau-southland", "manapouri", "te-anau"],
  },
  {
    id: "scheme-waikato",
    name: "Waikato Scheme",
    group: "hydro",
    memberIds: ["waikato", "taupo", "tongariro"],
  },
  {
    id: "scheme-other-hydro",
    name: "Other Hydro Basins",
    group: "hydro",
    memberIds: ["rangitaiki", "waikaremoana", "coleridge", "cobb"],
  },
] as const;

/**
 * Top-level non-overlapping hydro catchments used for total NZ hydro rain-volume
 * KPIs (excludes nested lake sub-catchments already inside Waitaki, Clutha, Waiau, Waikato).
 */
export const TOP_LEVEL_HYDRO_IDS: ReadonlySet<string> = new Set([
  "waitaki",
  "clutha",
  "waiau-southland",
  "waikato",
  "rangitaiki",
  "waikaremoana",
  "coleridge",
  "cobb",
]);

export const NESTED_SUB_BASIN_IDS: ReadonlySet<string> = new Set([
  "benmore",
  "pukaki",
  "tekapo",
  "ohau",
  "wakatipu",
  "wanaka",
  "hawea",
  "manapouri",
  "te-anau",
  "taupo",
  "tongariro",
]);

const SCHEME_BY_CATCHMENT_ID = new Map<string, { id: string; name: string }>();
for (const scheme of NZ_CATCHMENT_SCHEMES) {
  for (const memberId of scheme.memberIds) {
    SCHEME_BY_CATCHMENT_ID.set(memberId, { id: scheme.id, name: scheme.name });
  }
}

export function getSchemeForCatchment(c: CatchmentForecast): { id: string; name: string } {
  const hit = SCHEME_BY_CATCHMENT_ID.get(c.id);
  if (hit) return hit;
  return c.group === "hydro"
    ? { id: "scheme-other-hydro", name: "Other Hydro Basins" }
    : { id: "scheme-rivers", name: "Flood & Civic Rivers" };
}

export interface CatchmentTableRow {
  readonly id: string;
  readonly parentId: string | null;
  readonly rowKind: "catchment" | "scheme";
  readonly name: string;
  readonly region: string;
  readonly group: CatchmentGroup;
  readonly schemeId: string;
  readonly schemeName: string;
  readonly isNested: boolean;
  readonly centroidLat: number;
  readonly areaKm2: number;
  readonly exclusiveAreaKm2: number;
  readonly h24: number;
  readonly h72: number;
  readonly h120: number;
  readonly h240: number;
  readonly vol72Mm3: number;
  readonly exclusiveVol72Mm3: number;
  readonly peak3hMm: number;
  readonly peak3hHour: number;
  readonly peakRateM3s: number;
  readonly meanTemp24hC: number | null;
  readonly catchment: CatchmentForecast | null;
  readonly subRows?: CatchmentTableRow[];
}

export function toCatchmentRow(c: CatchmentForecast): CatchmentTableRow {
  const scheme = getSchemeForCatchment(c);
  const vol72Mm3 =
    c.volumesMm3?.h72 ?? Math.round(c.totalsMm.h72 * c.areaKm2 * 0.001 * 10) / 10;
  const exclusiveVol72Mm3 = c.exclusiveVolumesMm3?.h72 ?? vol72Mm3;
  const exclusiveAreaKm2 = c.exclusiveAreaKm2 ?? c.areaKm2;
  const parentId = c.parentId ?? null;
  const peakRateM3s = Math.round(((c.peak3hMm * c.areaKm2 * 1000) / 10_800) * 10) / 10;
  return {
    id: c.id,
    parentId,
    rowKind: "catchment",
    name: c.name,
    region: c.region,
    group: c.group,
    schemeId: scheme.id,
    schemeName: scheme.name,
    isNested: parentId !== null || NESTED_SUB_BASIN_IDS.has(c.id),
    centroidLat: c.centroid[0],
    areaKm2: c.areaKm2,
    exclusiveAreaKm2,
    h24: c.totalsMm.h24,
    h72: c.totalsMm.h72,
    h120: c.totalsMm.h120,
    h240: c.totalsMm.h240,
    vol72Mm3,
    exclusiveVol72Mm3,
    peak3hMm: c.peak3hMm,
    peak3hHour: c.peak3hHour,
    peakRateM3s,
    meanTemp24hC: c.meanTemp24hC,
    catchment: c,
  };
}

export function buildCatchmentTableRows(
  catchments: readonly CatchmentForecast[],
  grouping: CatchmentTableGrouping,
): CatchmentTableRow[] {
  // Default geographic order: North -> South (descending latitude, e.g. -37.5 -> -46.0)
  const leafRows = catchments
    .map(toCatchmentRow)
    .sort((a, b) => b.centroidLat - a.centroidLat || a.name.localeCompare(b.name));
  if (grouping === "flat") return leafRows;

  const byScheme = new Map<string, { name: string; group: CatchmentGroup; rows: CatchmentTableRow[] }>();
  for (const row of leafRows) {
    let bucket = byScheme.get(row.schemeId);
    if (!bucket) {
      bucket = { name: row.schemeName, group: row.group, rows: [] };
      byScheme.set(row.schemeId, bucket);
    }
    bucket.rows.push(row);
  }

  const parentRows: CatchmentTableRow[] = [];
  for (const [schemeId, bucket] of byScheme) {
    // Use non-overlapping members for area & rain-volume aggregation
    const hasExclusive = bucket.rows.every((r) => r.catchment?.exclusiveVolumesMm3 !== undefined);
    const nonOverlapping = bucket.rows.filter((r) => !r.isNested);
    const aggSource = nonOverlapping.length > 0 ? nonOverlapping : bucket.rows;
    const totalArea = hasExclusive
      ? bucket.rows.reduce((s, r) => s + r.exclusiveAreaKm2, 0)
      : aggSource.reduce((s, r) => s + r.areaKm2, 0);
    const totalVol72 = hasExclusive
      ? Math.round(bucket.rows.reduce((s, r) => s + r.exclusiveVol72Mm3, 0) * 10) / 10
      : Math.round(aggSource.reduce((s, r) => s + r.vol72Mm3, 0) * 10) / 10;
    const wAvg = (pick: (r: CatchmentTableRow) => number) => {
      const denom = aggSource.reduce((s, r) => s + r.areaKm2, 0);
      return denom > 0
        ? Math.round((aggSource.reduce((s, r) => s + pick(r) * r.areaKm2, 0) / denom) * 10) / 10
        : 0;
    };

    let maxPeakRow = bucket.rows[0]!;
    let maxRateRow = bucket.rows[0]!;
    let tempSum = 0;
    let tempWeight = 0;
    for (const r of bucket.rows) {
      if (r.peak3hMm > maxPeakRow.peak3hMm) maxPeakRow = r;
      if (r.peakRateM3s > maxRateRow.peakRateM3s) maxRateRow = r;
    }
    for (const r of aggSource) {
      if (r.meanTemp24hC !== null) {
        tempSum += r.meanTemp24hC * r.areaKm2;
        tempWeight += r.areaKm2;
      }
    }

    parentRows.push({
      id: schemeId,
      parentId: null,
      rowKind: "scheme",
      name: bucket.name,
      region: `${bucket.rows.length} ${bucket.rows.length === 1 ? "basin" : "basins"}`,
      group: bucket.group,
      schemeId,
      schemeName: bucket.name,
      isNested: false,
      centroidLat: wAvg((r) => r.centroidLat),
      areaKm2: totalArea,
      exclusiveAreaKm2: totalArea,
      h24: wAvg((r) => r.h24),
      h72: wAvg((r) => r.h72),
      h120: wAvg((r) => r.h120),
      h240: wAvg((r) => r.h240),
      vol72Mm3: totalVol72,
      exclusiveVol72Mm3: totalVol72,
      peak3hMm: maxPeakRow.peak3hMm,
      peak3hHour: maxPeakRow.peak3hHour,
      peakRateM3s: maxRateRow.peakRateM3s,
      meanTemp24hC: tempWeight > 0 ? Math.round((tempSum / tempWeight) * 10) / 10 : null,
      catchment: null,
      subRows: bucket.rows,
    });
  }

  parentRows.sort((a, b) => b.centroidLat - a.centroidLat || a.name.localeCompare(b.name));
  return parentRows;
}

export interface CatchmentKpis {
  readonly wettestBasin: {
    readonly id: string;
    readonly name: string;
    readonly h240: number;
    readonly h72: number;
  } | null;
  readonly rainVolume72hMm3: number;
  readonly rainVolumeBasinCount: number;
  readonly peakRainInput: {
    readonly id: string;
    readonly name: string;
    readonly rateM3s: number;
    readonly peak3hMm: number;
    readonly peak3hHour: number;
  } | null;
  readonly activeWatchCount: number;
  readonly totalBasinCount: number;
  readonly meanTemp24hC: number | null;
}

export function computeCatchmentKpis(
  catchments: readonly CatchmentForecast[],
): CatchmentKpis {
  if (catchments.length === 0) {
    return {
      wettestBasin: null,
      rainVolume72hMm3: 0,
      rainVolumeBasinCount: 0,
      peakRainInput: null,
      activeWatchCount: 0,
      totalBasinCount: 0,
      meanTemp24hC: null,
    };
  }

  let wettest = catchments[0]!;
  let peakInputCatchment = catchments[0]!;
  let peakInputRate = -1;
  let activeWatchCount = 0;
  let tempSum = 0;
  let tempCount = 0;
  let nonOverlapVol72 = 0;
  let nonOverlapCount = 0;

  for (const c of catchments) {
    if (
      c.totalsMm.h240 > wettest.totalsMm.h240 ||
      (c.totalsMm.h240 === wettest.totalsMm.h240 && c.totalsMm.h72 > wettest.totalsMm.h72)
    ) {
      wettest = c;
    }

    const rate = (c.peak3hMm * c.areaKm2 * 1000) / 10_800;
    if (rate > peakInputRate) {
      peakInputRate = rate;
      peakInputCatchment = c;
    }

    if (c.totalsMm.h72 >= 25 || c.totalsMm.h240 >= 50) {
      activeWatchCount += 1;
    }

    if (c.meanTemp24hC !== null) {
      tempSum += c.meanTemp24hC;
      tempCount += 1;
    }

    // Prefer additive exclusiveVolumesMm3 when emitted by packer v0.3.2+ (100% additive across 3-level trees)
    if (c.exclusiveVolumesMm3 !== undefined) {
      nonOverlapVol72 += c.exclusiveVolumesMm3.h72;
      if (c.parentId === null || c.parentId === undefined) {
        nonOverlapCount += 1;
      }
    } else {
      // Fallback for pre-v0.3.2 payloads without exclusiveVolumesMm3
      const isTopLevel = c.group === "river" || TOP_LEVEL_HYDRO_IDS.has(c.id);
      if (isTopLevel) {
        nonOverlapVol72 += c.totalsMm.h72 * c.areaKm2 * 0.001;
        nonOverlapCount += 1;
      }
    }
  }

  return {
    wettestBasin: {
      id: wettest.id,
      name: wettest.name,
      h240: wettest.totalsMm.h240,
      h72: wettest.totalsMm.h72,
    },
    rainVolume72hMm3: Math.round(nonOverlapVol72 * 10) / 10,
    rainVolumeBasinCount: nonOverlapCount,
    peakRainInput: {
      id: peakInputCatchment.id,
      name: peakInputCatchment.name,
      rateM3s: Math.round(peakInputRate * 10) / 10,
      peak3hMm: peakInputCatchment.peak3hMm,
      peak3hHour: peakInputCatchment.peak3hHour,
    },
    activeWatchCount,
    totalBasinCount: catchments.length,
    meanTemp24hC: tempCount > 0 ? Math.round((tempSum / tempCount) * 10) / 10 : null,
  };
}

export interface CatchmentChartDatum {
  readonly id: string;
  readonly catchmentId: string;
  readonly category: string;
  readonly series: string;
  readonly value: number;
  readonly areaKm2: number;
  readonly h24: number;
  readonly h72: number;
  readonly h240: number;
  readonly vol72Mm3: number;
  readonly peakRateM3s: number;
  readonly peak3hMm: number;
  readonly peak3hHour: number;
}

export const CHART_SERIES_ORDER = ["0–24h", "24–72h", "3–10d"] as const;
export const CHART_SERIES_COLORS: Readonly<Record<string, string>> = {
  "0–24h": "#38bdf8", // bright sky cyan — immediate rain
  "24–72h": "#818cf8", // indigo — medium-range rain
  "3–10d": "#f59e0b", // amber — extended-range rain
  "Peak 3h Rate": "#38bdf8",
};

function shortBasinLabel(name: string): string {
  return name
    .replace(/^Lake\s+/i, "")
    .replace(/\s*\([^)]*\)$/, "")
    .replace(/\s*\/\s*.*$/, "");
}

export function buildCatchmentChartData(
  catchments: readonly CatchmentForecast[],
  metric: CatchmentChartMetric,
  limit = 14,
): CatchmentChartDatum[] {
  const rows = catchments.map(toCatchmentRow);
  const sorted = [...rows].sort((a, b) => {
    if (metric === "rainMm") return b.h240 - a.h240 || b.h72 - a.h72;
    if (metric === "volumeMm3") {
      return b.h240 * b.areaKm2 - a.h240 * a.areaKm2;
    }
    return b.peakRateM3s - a.peakRateM3s;
  });

  const top = sorted.slice(0, limit);
  const out: CatchmentChartDatum[] = [];

  for (const r of top) {
    const category = shortBasinLabel(r.name);
    if (metric === "peakRateM3s") {
      out.push({
        id: `${r.id}:peak`,
        catchmentId: r.id,
        category,
        series: "Peak 3h Rate",
        value: r.peakRateM3s,
        areaKm2: r.areaKm2,
        h24: r.h24,
        h72: r.h72,
        h240: r.h240,
        vol72Mm3: r.vol72Mm3,
        peakRateM3s: r.peakRateM3s,
        peak3hMm: r.peak3hMm,
        peak3hHour: r.peak3hHour,
      });
      continue;
    }

    const seg0 = Math.max(0, r.h24);
    const seg1 = Math.max(0, Math.round((r.h72 - r.h24) * 10) / 10);
    const seg2 = Math.max(0, Math.round((r.h240 - r.h72) * 10) / 10);
    const mult = metric === "volumeMm3" ? r.areaKm2 * 0.001 : 1;

    const segments: Array<[string, number]> = [
      ["0–24h", Math.round(seg0 * mult * 10) / 10],
      ["24–72h", Math.round(seg1 * mult * 10) / 10],
      ["3–10d", Math.round(seg2 * mult * 10) / 10],
    ];
    for (const [series, value] of segments) {
      out.push({
        id: `${r.id}:${series}`,
        catchmentId: r.id,
        category,
        series,
        value,
        areaKm2: r.areaKm2,
        h24: r.h24,
        h72: r.h72,
        h240: r.h240,
        vol72Mm3: r.vol72Mm3,
        peakRateM3s: r.peakRateM3s,
        peak3hMm: r.peak3hMm,
        peak3hHour: r.peak3hHour,
      });
    }
  }

  return out;
}
