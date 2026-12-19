import type { GridSpec } from "@cosmkiwi/nz-weather";

export interface MapProjection {
  readonly lonMin: number;
  readonly lonMax: number;
  readonly latMin: number;
  readonly latMax: number;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly drawWidth: number;
  readonly drawHeight: number;
  project(lon: number, lat: number): [number, number];
  unproject(px: number, py: number): [number, number];
}

function mercatorY(latDeg: number): number {
  const rad = (latDeg * Math.PI) / 180;
  return Math.log(Math.tan(Math.PI / 4 + rad / 2));
}

function invMercatorY(y: number): number {
  return ((2 * Math.atan(Math.exp(y)) - Math.PI / 2) * 180) / Math.PI;
}

/**
 * Monotonic Mercator projection for `150°E..190°E` (`170°W`) and `-52°S..-28°S`.
 * Preserves aspect ratio & angles (conformal) so wind barbs and isobars stay undistorted.
 */
export function createMercatorProjection(
  grid: GridSpec,
  widthPx: number,
  heightPx: number,
  padding = 0,
): MapProjection {
  const lonMin = grid.lonMin;
  const lonMax = grid.lonMin + (grid.width - 1) * grid.dx;
  const latMin = grid.latMin;
  const latMax = grid.latMin + (grid.height - 1) * grid.dy;

  const yMin = mercatorY(latMin);
  const yMax = mercatorY(latMax);
  const xSpanRad = ((lonMax - lonMin) * Math.PI) / 180;
  const ySpanRad = yMax - yMin;

  const availW = Math.max(1, widthPx - padding * 2);
  const availH = Math.max(1, heightPx - padding * 2);
  const scale = Math.min(availW / xSpanRad, availH / ySpanRad);

  const drawWidth = xSpanRad * scale;
  const drawHeight = ySpanRad * scale;
  const offsetX = (widthPx - drawWidth) * 0.5;
  const offsetY = (heightPx - drawHeight) * 0.5;

  const lonSpan = lonMax - lonMin;

  return {
    lonMin,
    lonMax,
    latMin,
    latMax,
    widthPx,
    heightPx,
    offsetX,
    offsetY,
    drawWidth,
    drawHeight,
    project(lon: number, lat: number): [number, number] {
      const wrappedLon = lon < 0 ? lon + 360 : lon;
      const nx = (wrappedLon - lonMin) / lonSpan;
      const ny = (yMax - mercatorY(lat)) / ySpanRad;
      return [offsetX + nx * drawWidth, offsetY + ny * drawHeight];
    },
    unproject(px: number, py: number): [number, number] {
      const nx = (px - offsetX) / drawWidth;
      const ny = (py - offsetY) / drawHeight;
      const lon = lonMin + nx * lonSpan;
      const lat = invMercatorY(yMax - ny * ySpanRad);
      return [lon, lat];
    },
  };
}
