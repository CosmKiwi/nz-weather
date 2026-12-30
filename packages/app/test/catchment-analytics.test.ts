import { describe, expect, test } from "bun:test";
import type { CatchmentForecast } from "@cosmkiwi/nz-weather";
import {
  buildCatchmentChartData,
  buildCatchmentTableRows,
  computeCatchmentKpis,
} from "../src/time/catchment-analytics.ts";

function makeCatchment(overrides: Partial<CatchmentForecast> & { id: string; name: string }): CatchmentForecast {
  return {
    region: "Canterbury",
    group: "hydro",
    areaKm2: 1000,
    centroid: [-44.0, 170.2],
    cellCount: 6,
    totalsMm: { h24: 10, h72: 30, h120: 45, h240: 60 },
    peak3hMm: 8,
    peak3hHour: 48,
    meanTemp24hC: 12.0,
    precipMm: [2, 3, 5],
    tmp2mC: [11, 12, 13],
    ...overrides,
  };
}

describe("Catchment analytics KPIs, scheme grouping, and stacked chart data", () => {
  const sample: CatchmentForecast[] = [
    makeCatchment({
      id: "waitaki",
      name: "Waitaki",
      group: "hydro",
      areaKm2: 11918,
      totalsMm: { h24: 5, h72: 20, h120: 30, h240: 40 },
      peak3hMm: 4,
    }),
    makeCatchment({
      id: "pukaki",
      name: "Lake Pukaki",
      group: "hydro",
      areaKm2: 1363,
      totalsMm: { h24: 10, h72: 30, h120: 50, h240: 70 },
      peak3hMm: 19,
    }),
    makeCatchment({
      id: "buller",
      name: "Buller / Kawatiri",
      group: "river",
      region: "West Coast / Tasman",
      areaKm2: 6427,
      totalsMm: { h24: 12, h72: 40, h120: 65, h240: 85 },
      peak3hMm: 14,
      meanTemp24hC: 14.0,
    }),
  ];

  test("computeCatchmentKpis avoids double-counting nested hydro lakes in 72h rain volume", () => {
    const kpis = computeCatchmentKpis(sample);
    // Non-overlapping: Waitaki (20mm * 11918 * 0.001 = 238.36 Mm3) + Buller (40mm * 6427 * 0.001 = 257.08 Mm3)
    // Pukaki is nested inside Waitaki so excluded from volume sum!
    expect(kpis.rainVolumeBasinCount).toBe(2);
    expect(kpis.rainVolume72hMm3).toBeCloseTo(238.36 + 257.08, 1);
    expect(kpis.wettestBasin?.id).toBe("buller");
    // Buller peak rate = 14 * 6427 * 1000 / 10800 = 8331.3 m3/s > Waitaki (4414) > Pukaki (2397.9)
    expect(kpis.peakRainInput?.id).toBe("buller");
    // Active watch (h72 >= 25 or h240 >= 50): pukaki + buller = 2
    expect(kpis.activeWatchCount).toBe(2);
  });

  test("buildCatchmentTableRows groups nested hydro basins under Waitaki Scheme without double-counting area", () => {
    const grouped = buildCatchmentTableRows(sample, "scheme");
    const waitakiScheme = grouped.find((r) => r.id === "scheme-waitaki");
    expect(waitakiScheme).toBeDefined();
    expect(waitakiScheme!.subRows?.map((r) => r.id)).toEqual(["pukaki", "waitaki"]);
    // Area should be Waitaki's 11,918 km2, NOT 11,918 + 1,363
    expect(waitakiScheme!.areaKm2).toBe(11918);
  });

  test("buildCatchmentChartData splits 10d rain into 3 non-negative stacked segments summing to h240", () => {
    const data = buildCatchmentChartData(sample, "rainMm", 10);
    const pukakiSegs = data.filter((d) => d.catchmentId === "pukaki");
    expect(pukakiSegs.map((d) => d.series)).toEqual(["0–24h", "24–72h", "3–10d"]);
    expect(pukakiSegs.map((d) => d.value)).toEqual([10, 20, 40]);
    expect(pukakiSegs.reduce((s, d) => s + d.value, 0)).toBe(70);
  });

  test("buildCatchmentTableRows defaults to North -> South (descending latitude) in both flat and scheme modes", () => {
    const northToSouth: CatchmentForecast[] = [
      makeCatchment({ id: "waiau-southland", name: "Waiau (Southland)", group: "hydro", centroid: [-45.8, 167.6] }),
      makeCatchment({ id: "waikato", name: "Waikato", group: "hydro", centroid: [-37.8, 175.3] }),
      makeCatchment({ id: "clutha", name: "Clutha / Mata-Au", group: "hydro", centroid: [-45.2, 169.3] }),
      makeCatchment({ id: "waitaki", name: "Waitaki", group: "hydro", centroid: [-44.3, 170.3] }),
    ];

    const flat = buildCatchmentTableRows(northToSouth, "flat");
    expect(flat.map((r) => r.id)).toEqual(["waikato", "waitaki", "clutha", "waiau-southland"]);

    const byScheme = buildCatchmentTableRows(northToSouth, "scheme");
    expect(byScheme.map((r) => r.id)).toEqual([
      "scheme-waikato",
      "scheme-waitaki",
      "scheme-clutha",
      "scheme-waiau",
    ]);
  });

  test("computeCatchmentKpis sums additive exclusiveVolumesMm3 across 3-level Waitaki tree without double-counting", () => {
    const threeLevel: CatchmentForecast[] = [
      makeCatchment({
        id: "waitaki",
        parentId: null,
        name: "Waitaki",
        areaKm2: 11918,
        exclusiveAreaKm2: 3478,
        totalsMm: { h24: 5, h72: 20, h120: 30, h240: 40 },
        volumesMm3: { h24: 59.6, h72: 238.4, h120: 357.5, h240: 476.7 },
        exclusiveVolumesMm3: { h24: 17.4, h72: 69.6, h120: 104.3, h240: 139.1 },
      }),
      makeCatchment({
        id: "benmore",
        parentId: "waitaki",
        name: "Lake Benmore (Upper Waitaki)",
        areaKm2: 8440,
        exclusiveAreaKm2: 7077,
        totalsMm: { h24: 5, h72: 20, h120: 30, h240: 40 },
        volumesMm3: { h24: 42.2, h72: 168.8, h120: 253.2, h240: 337.6 },
        exclusiveVolumesMm3: { h24: 35.4, h72: 141.5, h120: 212.3, h240: 283.1 },
      }),
      makeCatchment({
        id: "pukaki",
        parentId: "benmore",
        name: "Lake Pukaki",
        areaKm2: 1363,
        exclusiveAreaKm2: 1363,
        totalsMm: { h24: 5, h72: 20, h120: 30, h240: 40 },
        volumesMm3: { h24: 6.8, h72: 27.3, h120: 40.9, h240: 54.5 },
        exclusiveVolumesMm3: { h24: 6.8, h72: 27.3, h120: 40.9, h240: 54.5 },
      }),
    ];

    const kpis = computeCatchmentKpis(threeLevel);
    // 69.6 + 141.5 + 27.3 = 238.4 Mm3 (exact Waitaki inclusive total!)
    expect(kpis.rainVolume72hMm3).toBeCloseTo(238.4, 1);
    expect(kpis.rainVolumeBasinCount).toBe(1);
  });
});
