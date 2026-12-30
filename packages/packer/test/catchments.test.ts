import { describe, expect, test } from "bun:test";
import { NZ_REGION } from "@cosmkiwi/nz-weather";
import {
  computeCatchmentsForecast,
  loadNzCatchmentWeights,
  type CatchmentFramePlanes,
} from "../src/catchments.ts";

describe("NZ Catchment Weights & CWX1 Grid Alignment", () => {
  const artifact = loadNzCatchmentWeights();

  test("every catchment weight vector sums to 1.0 ± 1e-12 with valid CWX1 cell indices", () => {
    const totalCells = NZ_REGION.grid.width * NZ_REGION.grid.height;
    expect(artifact.catchments.length).toBeGreaterThanOrEqual(25);
    expect(artifact.grid.width).toBe(NZ_REGION.grid.width);
    expect(artifact.grid.height).toBe(NZ_REGION.grid.height);

    for (const c of artifact.catchments) {
      expect(c.weights.length).toBeGreaterThan(0);
      let sum = 0;
      for (const [cellIdx, w] of c.weights) {
        expect(Number.isInteger(cellIdx)).toBe(true);
        expect(cellIdx).toBeGreaterThanOrEqual(0);
        expect(cellIdx).toBeLessThan(totalCells);
        expect(w).toBeGreaterThan(0);
        sum += w;
      }
      expect(Math.abs(sum - 1.0)).toBeLessThan(1e-12);
    }
  });

  test("Lake Pukaki (-44.07, 170.17) maps to the exact CWX1 (row, col) cell and matches published area", () => {
    const pukaki = artifact.catchments.find((c) => c.id === "pukaki");
    expect(pukaki).toBeDefined();
    expect(pukaki!.group).toBe("hydro");
    expect(pukaki!.areaKm2).toBeGreaterThan(1250);
    expect(pukaki!.areaKm2).toBeLessThan(1500);

    // Exact CWX1 south-to-north row-major index for Lake Pukaki (-44.07°S, 170.17°E)
    const expectedRow = Math.round((-44.07 - NZ_REGION.grid.latMin) / NZ_REGION.grid.dy); // 32 (-44.00°S)
    const expectedCol = Math.round((170.17 - NZ_REGION.grid.lonMin) / NZ_REGION.grid.dx); // 81 (170.25°E)
    const expectedCellIdx = expectedRow * NZ_REGION.grid.width + expectedCol;

    const matchedCell = pukaki!.weights.find(([idx]) => idx === expectedCellIdx);
    expect(matchedCell).toBeDefined();
    expect(matchedCell![1]).toBeGreaterThan(0.05);
  });

  test("major hydro & river basins match known published catchment areas", () => {
    const byId = new Map(artifact.catchments.map((c) => [c.id, c]));
    expect(byId.get("waitaki")!.areaKm2).toBeGreaterThan(11_000);
    expect(byId.get("waitaki")!.areaKm2).toBeLessThan(12_800);
    expect(byId.get("clutha")!.areaKm2).toBeGreaterThan(20_000);
    expect(byId.get("clutha")!.areaKm2).toBeLessThan(22_000);
    expect(byId.get("tekapo")!.areaKm2).toBeGreaterThan(1_300);
    expect(byId.get("tekapo")!.areaKm2).toBeLessThan(1_600);
    expect(byId.get("taupo")!.areaKm2).toBeGreaterThan(3_200);
    expect(byId.get("taupo")!.areaKm2).toBeLessThan(3_700);
    expect(byId.get("hutt")!.group).toBe("river");
  });

  test("computeCatchmentsForecast produces exact finite totals and skips f000", () => {
    const cellCount = NZ_REGION.grid.width * NZ_REGION.grid.height;
    const frames: CatchmentFramePlanes[] = [];
    for (let h = 0; h <= 240; h += 3) {
      const apcp = new Float32Array(cellCount).fill(h === 0 ? 0 : 1.5);
      const tmp2m = new Float32Array(cellCount).fill(14.2);
      const tcdc = new Float32Array(cellCount).fill(65);
      frames.push({ hour: h, apcp, tmp2m, tcdc });
    }

    const t0 = performance.now();
    const payload = computeCatchmentsForecast({
      runId: "20261229T00Z",
      issuedAt: "2026-12-29T00:00:00.000Z",
      model: "NOAA GFS 0.25°",
      frames,
      weightsArtifact: artifact,
    });
    const elapsedMs = performance.now() - t0;

    expect(payload.schemaVersion).toBe(1);
    expect(payload.region).toBe("nz");
    expect(payload.hours.length).toBe(80); // f003..f240
    expect(payload.hours[0]).toBe(3);
    expect(payload.hours[payload.hours.length - 1]).toBe(240);
    expect(elapsedMs).toBeLessThan(50); // typically < 2 ms

    for (const c of payload.catchments) {
      // 8 steps in 24h * 1.5mm = 12.0mm; 24 steps in 72h = 36.0mm; 40 in 120h = 60.0mm; 80 in 240h = 120.0mm
      expect(c.totalsMm.h24).toBeCloseTo(12.0, 1);
      expect(c.totalsMm.h72).toBeCloseTo(36.0, 1);
      expect(c.totalsMm.h120).toBeCloseTo(60.0, 1);
      expect(c.totalsMm.h240).toBeCloseTo(120.0, 1);
      expect(c.peak3hMm).toBeCloseTo(1.5, 1);
      expect(c.meanTemp24hC).toBeCloseTo(14.2, 1);
      expect(c.precipMm.length).toBe(80);
      expect(c.tmp2mC.length).toBe(80);
    }

    // Verify 3-level watershed parentId tree & exact additive conservation of exclusive area + volume
    const byId = new Map(payload.catchments.map((c) => [c.id, c]));
    expect(byId.get("waitaki")!.parentId).toBeNull();
    expect(byId.get("benmore")!.parentId).toBe("waitaki");
    expect(byId.get("pukaki")!.parentId).toBe("benmore");
    expect(byId.get("tekapo")!.parentId).toBe("benmore");
    expect(byId.get("ohau")!.parentId).toBe("benmore");
    expect(byId.get("manapouri")!.parentId).toBe("waiau-southland");
    expect(byId.get("te-anau")!.parentId).toBe("manapouri");
    expect(byId.get("taupo")!.parentId).toBe("waikato");
    expect(byId.get("tongariro")!.parentId).toBe("taupo");
    expect(byId.get("waikaremoana")!.parentId).toBe("wairoa-hb");
    expect(byId.get("coleridge")!.parentId).toBe("rakaia");

    const topLevelArea = payload.catchments
      .filter((c) => c.parentId === null)
      .reduce((s, c) => s + c.areaKm2, 0);
    const sumExclusiveArea = payload.catchments.reduce(
      (s, c) => s + (c.exclusiveAreaKm2 ?? 0),
      0,
    );
    expect(sumExclusiveArea).toBe(topLevelArea);

    const topLevelVol72 = payload.catchments
      .filter((c) => c.parentId === null)
      .reduce((s, c) => s + (c.volumesMm3?.h72 ?? 0), 0);
    const sumExclusiveVol72 = payload.catchments.reduce(
      (s, c) => s + (c.exclusiveVolumesMm3?.h72 ?? 0),
      0,
    );
    expect(Math.abs(sumExclusiveVol72 - topLevelVol72)).toBeLessThan(1.0);
  });
});
