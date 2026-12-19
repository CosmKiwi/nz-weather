import type { GridSpec } from "@cosmkiwi/nz-weather";
import type {
  IsolinePayload,
  PressureCenter,
  RainBandPayload,
  WindBarbPayload,
} from "../worker/protocol.ts";
import {
  drawBaseMap,
  drawCoastlineStroke,
  drawIsobars,
  drawPin,
  drawPressureCenters,
  drawRainBands,
  drawWindBarbs,
} from "./layers.ts";
import { createMercatorProjection, type MapProjection } from "./projection.ts";

export interface RenderState {
  readonly grid: GridSpec;
  readonly isolines: IsolinePayload | null;
  readonly rainBands: RainBandPayload | null;
  readonly windBarbs: WindBarbPayload | null;
  readonly centers: readonly PressureCenter[];
  readonly pin: { readonly lon: number; readonly lat: number; readonly label?: string } | null;
}

export function renderSynopticCanvas(
  canvas: HTMLCanvasElement,
  state: RenderState,
): { drawMs: number; projection: MapProjection } {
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
  const projection = createMercatorProjection(state.grid, w, h, 8);

  drawBaseMap(ctx, projection);
  if (state.rainBands) {
    drawRainBands(ctx, projection, state.rainBands);
  }
  // Re-stroke coastline above rainfall wash so NZ shores stay razor-sharp under heavy rain
  drawCoastlineStroke(ctx, projection);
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
    drawPin(ctx, projection, state.pin.lon, state.pin.lat, state.pin.label);
  }

  return { drawMs: performance.now() - t0, projection };
}
