import { describe, expect, test } from "bun:test";
import { NZ_REGION } from "@cosmkiwi/nz-weather";
import { createMercatorProjection } from "../src/map/projection.ts";

describe("createMercatorProjection antimeridian handling", () => {
  const proj = createMercatorProjection(NZ_REGION.grid, 1000, 800, 8);

  test("projects Chatham Islands identically for WGS84 -176.55° and monotonic 183.45°", () => {
    const [xNeg, yNeg] = proj.project(-176.55, -43.95);
    const [xPos, yPos] = proj.project(183.45, -43.95);

    expect(xNeg).toBeCloseTo(xPos, 6);
    expect(yNeg).toBeCloseTo(yPos, 6);
    expect(xNeg).toBeGreaterThan(proj.offsetX);
    expect(xNeg).toBeLessThan(proj.offsetX + proj.drawWidth);
    expect(yNeg).toBeGreaterThan(proj.offsetY);
    expect(yNeg).toBeLessThan(proj.offsetY + proj.drawHeight);
  });

  test("round-trips Wellington and Chatham Islands via project -> unproject", () => {
    for (const [lon, lat] of [
      [174.7762, -41.2865],
      [183.45, -43.95],
      [180.0, -40.0],
    ] as const) {
      const [px, py] = proj.project(lon, lat);
      const [uLon, uLat] = proj.unproject(px, py);
      expect(uLon).toBeCloseTo(lon, 4);
      expect(uLat).toBeCloseTo(lat, 4);
    }
  });
});
