import type { GridSpec } from "@cosmkiwi/nz-weather";
import type {
  IsolinePayload,
  PlaceSamplesPayload,
  PressureCenter,
  RainBandPayload,
  WindBarbPayload,
} from "../worker/protocol.ts";
import {
  drawBaseMap,
  drawCoastlineStroke,
  drawIsobars,
  drawPin,
  drawPlaceLabels,
  drawPressureCenters,
  drawRainBands,
  drawWindBarbs,
  type PinBadgeData,
  type PlaceLabelMode,
  type RenderedStation,
} from "./layers.ts";
import {
  createDefaultViewport,
  createViewportProjection,
  type MapProjection,
  type ViewportState,
} from "./projection.ts";

export interface RenderState {
  readonly grid: GridSpec;
  readonly viewport: ViewportState | null;
  readonly isolines: IsolinePayload | null;
  readonly rainBands: RainBandPayload | null;
  readonly windBarbs: WindBarbPayload | null;
  readonly centers: readonly PressureCenter[];
  readonly showPlaces: boolean;
  readonly placeSamples?: PlaceSamplesPayload | null;
  readonly placeLabelMode?: PlaceLabelMode;
  readonly validEpochSec?: number | null;
  readonly hoveredPlaceIdx?: number | null;
  readonly pinBadge?: PinBadgeData | null;
  readonly pin: { readonly lon: number; readonly lat: number; readonly label?: string } | null;
}

interface BasemapCache {
  key: string;
  baseCanvas: HTMLCanvasElement;
  coastCanvas: HTMLCanvasElement;
}

let basemapCache: BasemapCache | null = null;

function basemapCacheKey(proj: MapProjection, dpr: number): string {
  return [
    dpr.toFixed(2),
    proj.lonMin.toFixed(2),
    proj.lonMax.toFixed(2),
    proj.latMin.toFixed(2),
    proj.latMax.toFixed(2),
    proj.widthPx,
    proj.heightPx,
    proj.offsetX.toFixed(2),
    proj.offsetY.toFixed(2),
    proj.drawWidth.toFixed(2),
    proj.drawHeight.toFixed(2),
  ].join("|");
}

function getOrBuildBasemapCache(
  proj: MapProjection,
  w: number,
  h: number,
  dpr: number,
): BasemapCache {
  const key = basemapCacheKey(proj, dpr);
  if (basemapCache && basemapCache.key === key) {
    return basemapCache;
  }

  const pw = Math.floor(w * dpr);
  const ph = Math.floor(h * dpr);
  const baseCanvas = basemapCache?.baseCanvas ?? document.createElement("canvas");
  const coastCanvas = basemapCache?.coastCanvas ?? document.createElement("canvas");

  if (baseCanvas.width !== pw || baseCanvas.height !== ph) {
    baseCanvas.width = pw;
    baseCanvas.height = ph;
  }
  if (coastCanvas.width !== pw || coastCanvas.height !== ph) {
    coastCanvas.width = pw;
    coastCanvas.height = ph;
  }

  const baseCtx = baseCanvas.getContext("2d");
  const coastCtx = coastCanvas.getContext("2d");
  if (baseCtx && coastCtx) {
    baseCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    baseCtx.clearRect(0, 0, w, h);
    drawBaseMap(baseCtx, proj);

    coastCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    coastCtx.clearRect(0, 0, w, h);
    drawCoastlineStroke(coastCtx, proj);
  }

  basemapCache = { key, baseCanvas, coastCanvas };
  return basemapCache;
}

export function renderSynopticCanvas(
  canvas: HTMLCanvasElement,
  state: RenderState,
): { drawMs: number; projection: MapProjection; stations: RenderedStation[] } {
  const t0 = performance.now();
  const rect = canvas.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.max(1, Math.floor(rect.width));
  const h = Math.max(1, Math.floor(rect.height));

  if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
  }

  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("2D canvas context unavailable");
  }

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const vp = state.viewport
    ? { ...state.viewport, widthPx: w, heightPx: h }
    : createDefaultViewport(state.grid, w, h);
  const projection = createViewportProjection(state.grid, vp, 8);

  // Blit cached static basemap (ocean + graticule + landmass fill) in ~0.05 ms
  const cached = getOrBuildBasemapCache(projection, w, h, dpr);
  ctx.drawImage(cached.baseCanvas, 0, 0, w, h);

  if (state.rainBands) {
    drawRainBands(ctx, projection, state.rainBands);
  }
  // Blit cached crisp coastline stroke above rainfall wash
  ctx.drawImage(cached.coastCanvas, 0, 0, w, h);
  let stations: RenderedStation[] = [];
  if (state.showPlaces) {
    stations = drawPlaceLabels(
      ctx,
      projection,
      state.pin,
      state.placeSamples ?? null,
      state.placeLabelMode ?? "codes",
      state.validEpochSec ?? null,
      state.hoveredPlaceIdx ?? null,
    );
  }
  if (state.windBarbs) {
    drawWindBarbs(ctx, projection, state.windBarbs);
  }
  if (state.isolines) {
    drawIsobars(ctx, projection, state.isolines);
  }
  if (state.centers.length > 0) {
    drawPressureCenters(ctx, projection, state.centers);
  }
  if (state.pin) {
    drawPin(ctx, projection, state.pin.lon, state.pin.lat, state.pin.label, state.pinBadge ?? null);
  }

  return { drawMs: performance.now() - t0, projection, stations };
}
