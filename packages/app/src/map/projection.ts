import type { GridSpec } from "@cosmkiwi/nz-weather";

export const MIN_VIEWPORT_ZOOM = 1;
export const MAX_VIEWPORT_ZOOM = 8;

/**
 * Canvas2D-agnostic viewport state over monotonic longitudes (`150°E..190°E`).
 * Designed so the same state and gesture handlers can drive Canvas2D today
 * and `@cosmkiwi/spatial-gl` (WebGL2/WebGPU) in Phase 4 without rewrites.
 */
export interface ViewportState {
  readonly centerLon: number;
  readonly centerLat: number;
  readonly zoom: number;
  readonly widthPx: number;
  readonly heightPx: number;
}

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
  readonly zoom: number;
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

function gridBounds(grid: GridSpec) {
  const lonMin = grid.lonMin;
  const lonMax = grid.lonMin + (grid.width - 1) * grid.dx;
  const latMin = grid.latMin;
  const latMax = grid.latMin + (grid.height - 1) * grid.dy;
  const yMin = mercatorY(latMin);
  const yMax = mercatorY(latMax);
  const xSpanRad = ((lonMax - lonMin) * Math.PI) / 180;
  const ySpanRad = yMax - yMin;
  return { lonMin, lonMax, latMin, latMax, yMin, yMax, xSpanRad, ySpanRad };
}

function computeBaseScale(
  grid: GridSpec,
  widthPx: number,
  heightPx: number,
  padding: number,
): number {
  const { xSpanRad, ySpanRad } = gridBounds(grid);
  const availW = Math.max(1, widthPx - padding * 2);
  const availH = Math.max(1, heightPx - padding * 2);
  return Math.min(availW / xSpanRad, availH / ySpanRad);
}

/**
 * Returns the default viewport for the given canvas size:
 * - Landscape / square: full-grid fit (`zoom = 1.0`, centered in Mercator space).
 * - Portrait (`heightPx > widthPx * 1.15`, e.g. mobile phones): zoomed to fill
 *   vertically and centered on New Zealand (`172.8°E, -41.2°S`) so the map fills
 *   the screen cleanly while still allowing pinch/button zoom-out to `1.0×`.
 */
export function createDefaultViewport(
  grid: GridSpec,
  widthPx: number,
  heightPx: number,
): ViewportState {
  const w = Math.max(1, widthPx);
  const h = Math.max(1, heightPx);
  const { lonMin, lonMax, yMin, yMax } = gridBounds(grid);

  if (h > w * 1.15) {
    const portraitZoom = Math.min(2.6, Math.max(1.4, (h / w) * 0.95));
    const nzLon = 172.8;
    const nzLat = -41.2;
    const centerLon = nzLon >= lonMin && nzLon <= lonMax ? nzLon : (lonMin + lonMax) * 0.5;
    return clampViewport(grid, {
      centerLon,
      centerLat: nzLat,
      zoom: portraitZoom,
      widthPx: w,
      heightPx: h,
    });
  }

  return {
    centerLon: (lonMin + lonMax) * 0.5,
    centerLat: invMercatorY((yMin + yMax) * 0.5),
    zoom: 1,
    widthPx: w,
    heightPx: h,
  };
}

/**
 * Clamps zoom to `[1, 4]` and keeps the visible viewport centered or within grid bounds.
 */
export function clampViewport(
  grid: GridSpec,
  vp: ViewportState,
  padding = 8,
): ViewportState {
  const { lonMin, lonMax, yMin, yMax } = gridBounds(grid);
  const widthPx = Math.max(1, vp.widthPx);
  const heightPx = Math.max(1, vp.heightPx);
  const zoom = Math.min(MAX_VIEWPORT_ZOOM, Math.max(MIN_VIEWPORT_ZOOM, vp.zoom));
  const scale = computeBaseScale(grid, widthPx, heightPx, padding) * zoom;

  const lonMid = (lonMin + lonMax) * 0.5;
  const yMid = (yMin + yMax) * 0.5;

  const halfVisLonDeg = ((widthPx * 0.5) / scale) * (180 / Math.PI);
  let centerLon = vp.centerLon < 0 ? vp.centerLon + 360 : vp.centerLon;
  if (halfVisLonDeg >= (lonMax - lonMin) * 0.5) {
    centerLon = lonMid;
  } else {
    centerLon = Math.min(lonMax - halfVisLonDeg, Math.max(lonMin + halfVisLonDeg, centerLon));
  }

  const halfVisY = (heightPx * 0.5) / scale;
  let cyMerc = mercatorY(vp.centerLat);
  if (halfVisY >= (yMax - yMin) * 0.5) {
    cyMerc = yMid;
  } else {
    cyMerc = Math.min(yMax - halfVisY, Math.max(yMin + halfVisY, cyMerc));
  }

  return {
    centerLon,
    centerLat: invMercatorY(cyMerc),
    zoom,
    widthPx,
    heightPx,
  };
}

/**
 * Pans the viewport by a screen-pixel delta `(dxPx, dyPx)` (positive = drag right/down).
 */
export function panViewport(
  grid: GridSpec,
  vp: ViewportState,
  dxPx: number,
  dyPx: number,
  padding = 8,
): ViewportState {
  const scale = computeBaseScale(grid, vp.widthPx, vp.heightPx, padding) * vp.zoom;
  const dLonDeg = ((dxPx / scale) * 180) / Math.PI;
  const dY = dyPx / scale;
  return clampViewport(
    grid,
    {
      ...vp,
      centerLon: vp.centerLon - dLonDeg,
      centerLat: invMercatorY(mercatorY(vp.centerLat) + dY),
    },
    padding,
  );
}

/**
 * Zooms the viewport to `nextZoom` while keeping the geographic point under `(px, py)` fixed.
 */
export function zoomViewportAt(
  grid: GridSpec,
  vp: ViewportState,
  px: number,
  py: number,
  nextZoom: number,
  padding = 8,
): ViewportState {
  const clampedZoom = Math.min(MAX_VIEWPORT_ZOOM, Math.max(MIN_VIEWPORT_ZOOM, nextZoom));
  if (Math.abs(clampedZoom - vp.zoom) < 1e-4) return vp;

  const proj = createViewportProjection(grid, vp, padding);
  const [anchorLon, anchorLat] = proj.unproject(px, py);
  const newScale = computeBaseScale(grid, vp.widthPx, vp.heightPx, padding) * clampedZoom;

  const nextCenterLon = anchorLon - (((px - vp.widthPx * 0.5) / newScale) * 180) / Math.PI;
  const nextCyMerc = mercatorY(anchorLat) + (py - vp.heightPx * 0.5) / newScale;

  return clampViewport(
    grid,
    {
      ...vp,
      centerLon: nextCenterLon,
      centerLat: invMercatorY(nextCyMerc),
      zoom: clampedZoom,
    },
    padding,
  );
}

/**
 * Computes zoom-adaptive wind-barb stride so denser barbs appear cleanly as you zoom in.
 */
export function effectiveWindStride(baseStride: number, zoom: number): number {
  return Math.max(2, Math.round(baseStride / Math.sqrt(Math.max(1, zoom))));
}

/**
 * Monotonic Mercator projection driven by a `ViewportState` (`150°E..190°E`, `-52°S..-28°S`).
 * Preserves aspect ratio & angles (conformal) so wind barbs and isobars stay undistorted.
 */
export function createViewportProjection(
  grid: GridSpec,
  viewport: ViewportState,
  padding = 8,
): MapProjection {
  const vp = clampViewport(grid, viewport, padding);
  const { lonMin, lonMax, latMin, latMax, yMax, xSpanRad, ySpanRad } = gridBounds(grid);
  const scale = computeBaseScale(grid, vp.widthPx, vp.heightPx, padding) * vp.zoom;
  const cyMerc = mercatorY(vp.centerLat);
  const halfW = vp.widthPx * 0.5;
  const halfH = vp.heightPx * 0.5;

  const drawWidth = xSpanRad * scale;
  const drawHeight = ySpanRad * scale;
  const offsetX = halfW + (((lonMin - vp.centerLon) * Math.PI) / 180) * scale;
  const offsetY = halfH + (cyMerc - yMax) * scale;

  return {
    lonMin,
    lonMax,
    latMin,
    latMax,
    widthPx: vp.widthPx,
    heightPx: vp.heightPx,
    offsetX,
    offsetY,
    drawWidth,
    drawHeight,
    zoom: vp.zoom,
    project(lon: number, lat: number): [number, number] {
      const wrappedLon = lon < 0 ? lon + 360 : lon;
      const x = halfW + (((wrappedLon - vp.centerLon) * Math.PI) / 180) * scale;
      const y = halfH + (cyMerc - mercatorY(lat)) * scale;
      return [x, y];
    },
    unproject(px: number, py: number): [number, number] {
      const lon = vp.centerLon + (((px - halfW) / scale) * 180) / Math.PI;
      const lat = invMercatorY(cyMerc - (py - halfH) / scale);
      return [lon, lat];
    },
  };
}

/**
 * Convenience helper for default `zoom = 1` full-grid Mercator projection.
 */
export function createMercatorProjection(
  grid: GridSpec,
  widthPx: number,
  heightPx: number,
  padding = 0,
): MapProjection {
  return createViewportProjection(grid, createDefaultViewport(grid, widthPx, heightPx), padding);
}
