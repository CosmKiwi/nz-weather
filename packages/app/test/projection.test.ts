import { describe, expect, test } from "bun:test";
import { NZ_REGION } from "@cosmkiwi/nz-weather";
import {
  clampViewport,
  createDefaultViewport,
  createMercatorProjection,
  createViewportProjection,
  effectiveWindStride,
  panViewport,
  zoomViewportAt,
} from "../src/map/projection.ts";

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

describe("ViewportState pan/zoom contract", () => {
  const grid = NZ_REGION.grid;

  test("zoomViewportAt keeps the geographic coordinate under the cursor fixed", () => {
    const vp0 = createDefaultViewport(grid, 1000, 800);
    const proj0 = createViewportProjection(grid, vp0, 8);
    // Focus directly on Wellington
    const [wPx, wPy] = proj0.project(174.7762, -41.2865);

    const vpZoomed = zoomViewportAt(grid, vp0, wPx, wPy, 2.5, 8);
    expect(vpZoomed.zoom).toBeCloseTo(2.5, 4);

    const projZoomed = createViewportProjection(grid, vpZoomed, 8);
    const [wPx2, wPy2] = projZoomed.project(174.7762, -41.2865);
    expect(wPx2).toBeCloseTo(wPx, 1);
    expect(wPy2).toBeCloseTo(wPy, 1);

    // Antimeridian parity still holds when zoomed in
    const [cNegX, cNegY] = projZoomed.project(-176.55, -43.95);
    const [cPosX, cPosY] = projZoomed.project(183.45, -43.95);
    expect(cNegX).toBeCloseTo(cPosX, 5);
    expect(cNegY).toBeCloseTo(cPosY, 5);
  });

  test("panViewport and clampViewport keep center within grid bounds and zoom in [1, 8]", () => {
    const vp0 = createDefaultViewport(grid, 1000, 800);
    const zoomed = clampViewport(grid, { ...vp0, zoom: 10 }, 8);
    expect(zoomed.zoom).toBe(8);

    const pannedFarWest = panViewport(grid, zoomed, 50_000, 0, 8);
    expect(pannedFarWest.centerLon).toBeGreaterThanOrEqual(grid.lonMin);

    const pannedFarEast = panViewport(grid, zoomed, -50_000, 0, 8);
    const lonMax = grid.lonMin + (grid.width - 1) * grid.dx;
    expect(pannedFarEast.centerLon).toBeLessThanOrEqual(lonMax);

    // Zooming back to 1x snaps cleanly to default centered viewport
    const reset = clampViewport(grid, { ...pannedFarEast, zoom: 0.5 }, 8);
    expect(reset.zoom).toBe(1);
    expect(reset.centerLon).toBeCloseTo(vp0.centerLon, 4);
  });

  test("createDefaultViewport starts zoomed-to-fit centered on NZ in portrait mode", () => {
    const portrait = createDefaultViewport(grid, 390, 844);
    expect(portrait.zoom).toBeGreaterThan(1.5);
    expect(portrait.zoom).toBeLessThanOrEqual(2.6);
    expect(portrait.centerLon).toBeCloseTo(172.8, 1);

    // Users can still zoom out to full 1x Tasman view
    const zoomedOut = clampViewport(grid, { ...portrait, zoom: 1 }, 8);
    expect(zoomedOut.zoom).toBe(1);
  });

  test("effectiveWindStride reveals denser barbs as zoom increases", () => {
    expect(effectiveWindStride(6, 1)).toBe(6);
    expect(effectiveWindStride(6, 2)).toBe(4);
    expect(effectiveWindStride(6, 4)).toBe(3);
    expect(effectiveWindStride(3, 4)).toBe(2);
  });
});
