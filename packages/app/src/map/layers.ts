import { windFromUV } from "@cosmkiwi/nz-weather";
import {
  PLACE_SAMPLE_STRIDE,
  type IsolinePayload,
  type PlaceSamplesPayload,
  type PressureCenter,
  type RainBandPayload,
  type WindBarbPayload,
} from "../worker/protocol.ts";
import { NZ_TASMAN_COASTLINE } from "./coastline.ts";
import { NZ_TASMAN_PLACES } from "./places.ts";
import type { MapProjection } from "./projection.ts";

// High-contrast MetVUW-inspired 6-hr rainfall wash palette:
// [0.2-0.5, 0.5-2, 2-5, 5-10, 10-20, 20-50, 50+] mm
export const RAIN_BAND_PALETTE: readonly { label: string; color: string }[] = [
  { label: "0.2–0.5 mm", color: "rgba(232, 121, 249, 0.22)" }, // light shower / drizzle mist
  { label: "0.5–2 mm", color: "rgba(217, 70, 239, 0.44)" },   // vivid magenta-violet
  { label: "2–5 mm", color: "rgba(124, 58, 237, 0.56)" },     // electric purple
  { label: "5–10 mm", color: "rgba(37, 99, 235, 0.68)" },     // cobalt blue
  { label: "10–20 mm", color: "rgba(16, 185, 129, 0.76)" },   // emerald green
  { label: "20–50 mm", color: "rgba(250, 204, 21, 0.85)" },   // bright yellow
  { label: "50+ mm", color: "rgba(239, 68, 68, 0.90)" },      // heavy red
];

export function drawBaseMap(ctx: CanvasRenderingContext2D, proj: MapProjection) {
  // Clean bright synoptic backdrop so magenta/blue rain wash pops clearly
  ctx.fillStyle = "#eaf2f8";
  ctx.fillRect(0, 0, proj.widthPx, proj.heightPx);

  ctx.fillStyle = "#f4f8fc";
  ctx.fillRect(proj.offsetX, proj.offsetY, proj.drawWidth, proj.drawHeight);

  ctx.save();
  ctx.beginPath();
  ctx.rect(proj.offsetX, proj.offsetY, proj.drawWidth, proj.drawHeight);
  ctx.clip();

  // 5-degree graticule
  ctx.strokeStyle = "rgba(30, 58, 95, 0.11)";
  ctx.lineWidth = 1;
  ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.fillStyle = "rgba(30, 58, 95, 0.60)";

  const labelY = Math.min(proj.heightPx - 6, proj.offsetY + proj.drawHeight - 6);
  const labelX = Math.max(5, proj.offsetX + 5);

  for (let lon = 155; lon <= 185; lon += 5) {
    const [x] = proj.project(lon, proj.latMin);
    if (x < -40 || x > proj.widthPx + 40) continue;
    ctx.beginPath();
    ctx.moveTo(x, Math.max(0, proj.offsetY));
    ctx.lineTo(x, Math.min(proj.heightPx, proj.offsetY + proj.drawHeight));
    ctx.stroke();
    const label = lon === 180 ? "180°" : lon > 180 ? `${360 - lon}°W` : `${lon}°E`;
    ctx.fillText(label, x + 3, labelY);
  }
  for (let lat = -50; lat <= -30; lat += 5) {
    const [, y] = proj.project(proj.lonMin, lat);
    if (y < -20 || y > proj.heightPx + 20) continue;
    ctx.beginPath();
    ctx.moveTo(Math.max(0, proj.offsetX), y);
    ctx.lineTo(Math.min(proj.widthPx, proj.offsetX + proj.drawWidth), y);
    ctx.stroke();
    ctx.fillText(`${Math.abs(lat)}°S`, labelX, y - 4);
  }

  // Landmasses (drawn before rain wash, coastline re-stroked cleanly on top)
  ctx.fillStyle = "#dde5d8";
  for (const poly of NZ_TASMAN_COASTLINE) {
    if (poly.coords.length < 3) continue;
    ctx.beginPath();
    for (let i = 0; i < poly.coords.length; i++) {
      const [lon, lat] = poly.coords[i]!;
      const [x, y] = proj.project(lon, lat);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.fill();
  }

  ctx.restore();
}

export function drawCoastlineStroke(ctx: CanvasRenderingContext2D, proj: MapProjection) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(proj.offsetX, proj.offsetY, proj.drawWidth, proj.drawHeight);
  ctx.clip();

  ctx.strokeStyle = "#334155";
  ctx.lineWidth = 1.2;
  ctx.lineJoin = "round";
  for (const poly of NZ_TASMAN_COASTLINE) {
    if (poly.coords.length < 3) continue;
    ctx.beginPath();
    for (let i = 0; i < poly.coords.length; i++) {
      const [lon, lat] = poly.coords[i]!;
      const [x, y] = proj.project(lon, lat);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.stroke();
  }
  ctx.restore();
}

export function drawRainBands(
  ctx: CanvasRenderingContext2D,
  proj: MapProjection,
  bands: RainBandPayload,
) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(proj.offsetX, proj.offsetY, proj.drawWidth, proj.drawHeight);
  ctx.clip();

  const { bandIndices, ringOffsets, vertices } = bands;
  const numRings = bandIndices.length;

  for (let b = 0; b < RAIN_BAND_PALETTE.length; b++) {
    ctx.fillStyle = RAIN_BAND_PALETTE[b]!.color;
    ctx.beginPath();
    let hasAny = false;
    for (let r = 0; r < numRings; r++) {
      if (bandIndices[r] !== b) continue;
      const start = ringOffsets[r]!;
      const end = ringOffsets[r + 1]!;
      if (end - start < 3) continue;
      hasAny = true;
      for (let v = start; v < end; v++) {
        const [x, y] = proj.project(vertices[v * 2]!, vertices[v * 2 + 1]!);
        if (v === start) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
    }
    if (hasAny) {
      ctx.fill("evenodd");
    }
  }

  ctx.restore();
}

export function drawIsobars(
  ctx: CanvasRenderingContext2D,
  proj: MapProjection,
  isolines: IsolinePayload,
) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(proj.offsetX, proj.offsetY, proj.drawWidth, proj.drawHeight);
  ctx.clip();

  const { levelValues, lineOffsets, vertices } = isolines;
  const numLines = levelValues.length;

  ctx.strokeStyle = "#c81e1e"; // Classic MetVUW crisp red isobar
  ctx.lineJoin = "round";
  ctx.lineCap = "round";

  const rawLabels: Array<{ x: number; y: number; hpa: number; priority: number }> = [];
  const anchorLons = [156, 166, 176, 184] as const;

  for (let l = 0; l < numLines; l++) {
    const start = lineOffsets[l]!;
    const end = lineOffsets[l + 1]!;
    const count = end - start;
    if (count < 2) continue;

    const hpa = Math.round(levelValues[l]!);
    ctx.lineWidth = hpa % 20 === 0 ? 1.9 : 1.25;

    ctx.beginPath();
    let maxLat = -90;
    let maxLatLon = 0;
    let placedOnAnchor = false;

    for (let v = start; v < end; v++) {
      const lon = vertices[v * 2]!;
      const lat = vertices[v * 2 + 1]!;
      const [x, y] = proj.project(lon, lat);
      if (v === start) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);

      if (lat > maxLat) {
        maxLat = lat;
        maxLatLon = lon;
      }

      // Geometrically stable label placement: exact sub-pixel crossing of fixed anchor meridians
      if (count >= 10 && v > start) {
        const prevLon = vertices[(v - 1) * 2]!;
        const prevLat = vertices[(v - 1) * 2 + 1]!;
        if (prevLon !== lon) {
          const minX = prevLon < lon ? prevLon : lon;
          const maxX = prevLon < lon ? lon : prevLon;
          for (let aIdx = 0; aIdx < anchorLons.length; aIdx++) {
            const anchor = anchorLons[aIdx]!;
            if (anchor >= minX && anchor < maxX) {
              const frac = (anchor - prevLon) / (lon - prevLon);
              const crossLat = prevLat + (lat - prevLat) * frac;
              const [lx, ly] = proj.project(anchor, crossLat);
              if (
                lx > proj.offsetX + 28 &&
                lx < proj.offsetX + proj.drawWidth - 28 &&
                ly > proj.offsetY + 18 &&
                ly < proj.offsetY + proj.drawHeight - 18
              ) {
                rawLabels.push({ x: lx, y: ly, hpa, priority: aIdx });
                placedOnAnchor = true;
              }
            }
          }
        }
      }
    }
    ctx.stroke();

    // Fallback for compact closed rings that don't cross an anchor meridian: northernmost crest
    if (!placedOnAnchor && count >= 16) {
      const [lx, ly] = proj.project(maxLatLon, maxLat);
      if (
        lx > proj.offsetX + 28 &&
        lx < proj.offsetX + proj.drawWidth - 28 &&
        ly > proj.offsetY + 18 &&
        ly < proj.offsetY + proj.drawHeight - 18
      ) {
        rawLabels.push({ x: lx, y: ly, hpa, priority: 10 });
      }
    }
  }

  // Deterministic ordering so label collision winners never flip-flop between adjacent frames
  rawLabels.sort((a, b) => a.hpa - b.hpa || a.priority - b.priority || a.y - b.y);

  const labels: Array<{ x: number; y: number; text: string }> = [];
  const minLabelDistSq = 60 * 60;
  for (const cand of rawLabels) {
    const overlaps = labels.some((p) => (p.x - cand.x) ** 2 + (p.y - cand.y) ** 2 < minLabelDistSq);
    if (!overlaps) {
      labels.push({ x: cand.x, y: cand.y, text: String(cand.hpa) });
    }
  }

  // Crisp white halo + red numeral labels
  ctx.font = "700 10.5px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineWidth = 3.2;
  ctx.strokeStyle = "rgba(255, 255, 255, 0.92)";
  ctx.fillStyle = "#991b1b";
  for (const lbl of labels) {
    ctx.strokeText(lbl.text, lbl.x, lbl.y);
    ctx.fillText(lbl.text, lbl.x, lbl.y);
  }

  ctx.restore();
}

export function drawPressureCenters(
  ctx: CanvasRenderingContext2D,
  proj: MapProjection,
  centers: readonly PressureCenter[],
) {
  if (centers.length === 0) return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(proj.offsetX, proj.offsetY, proj.drawWidth, proj.drawHeight);
  ctx.clip();

  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  for (const c of centers) {
    const [x, y] = proj.project(c.lon, c.lat);
    const color = c.kind === "H" ? "#1d4ed8" : "#b91c1c";

    ctx.font = "800 18px system-ui, -apple-system, sans-serif";
    ctx.lineWidth = 4;
    ctx.strokeStyle = "rgba(255, 255, 255, 0.95)";
    ctx.fillStyle = color;
    ctx.strokeText(c.kind, x, y - 4);
    ctx.fillText(c.kind, x, y - 4);

    ctx.font = "700 10px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.lineWidth = 3;
    const hpaText = String(Math.round(c.hpa));
    ctx.strokeText(hpaText, x, y + 10);
    ctx.fillText(hpaText, x, y + 10);
  }

  ctx.restore();
}

/**
 * Draws thinned WMO Southern Hemisphere wind barbs.
 * Convention (Buys Ballot's law, SH):
 * - Shaft points UPWIND (toward `fromDeg`).
 * - Feathers point toward LOW pressure = to the RIGHT when looking downwind.
 */
export function drawWindBarbs(
  ctx: CanvasRenderingContext2D,
  proj: MapProjection,
  barbs: WindBarbPayload,
) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(proj.offsetX, proj.offsetY, proj.drawWidth, proj.drawHeight);
  ctx.clip();

  ctx.strokeStyle = "rgba(30, 58, 95, 0.46)";
  ctx.fillStyle = "rgba(30, 58, 95, 0.46)";
  ctx.lineWidth = 0.95;
  ctx.lineCap = "round";

  const shaftLen = 13.5;
  const fullBarbLen = 5.4;
  const halfBarbLen = 2.9;
  const spacing = 2.7;

  const data = barbs.data;
  for (let i = 0; i < barbs.count; i++) {
    const off = i * 4;
    const lon = data[off]!;
    const lat = data[off + 1]!;
    const u = data[off + 2]!;
    const v = data[off + 3]!;
    const [px, py] = proj.project(lon, lat);
    // Skip barbs outside the visible viewport when zoomed in
    if (px < -24 || px > proj.widthPx + 24 || py < -24 || py > proj.heightPx + 24) {
      continue;
    }

    const { speedKnots, fromDeg } = windFromUV(u, v);
    if (speedKnots < 2.5) {
      ctx.beginPath();
      ctx.arc(px, py, 1.8, 0, Math.PI * 2);
      ctx.stroke();
      continue;
    }

    const fromRad = (fromDeg * Math.PI) / 180;
    const ux = Math.sin(fromRad);
    const uy = -Math.cos(fromRad);
    const fx = uy;
    const fy = -ux;

    const tipX = px + ux * shaftLen;
    const tipY = py + uy * shaftLen;

    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.lineTo(tipX, tipY);

    let rem = Math.round(speedKnots / 5) * 5;
    let distFromTip = 0;

    while (rem >= 50) {
      const b1x = tipX - ux * distFromTip;
      const b1y = tipY - uy * distFromTip;
      const b2x = tipX - ux * (distFromTip + 4.5);
      const b2y = tipY - uy * (distFromTip + 4.5);
      ctx.moveTo(b1x, b1y);
      ctx.lineTo(b1x + fx * fullBarbLen, b1y + fy * fullBarbLen);
      ctx.lineTo(b2x, b2y);
      distFromTip += 5.5;
      rem -= 50;
    }

    while (rem >= 10) {
      const bx = tipX - ux * distFromTip;
      const by = tipY - uy * distFromTip;
      ctx.moveTo(bx, by);
      ctx.lineTo(bx + fx * fullBarbLen + ux * 1.4, by + fy * fullBarbLen + uy * 1.4);
      distFromTip += spacing;
      rem -= 10;
    }

    if (rem >= 5) {
      if (distFromTip === 0) distFromTip = spacing;
      const bx = tipX - ux * distFromTip;
      const by = tipY - uy * distFromTip;
      ctx.moveTo(bx, by);
      ctx.lineTo(bx + fx * halfBarbLen + ux * 0.8, by + fy * halfBarbLen + uy * 0.8);
    }

    ctx.stroke();
  }

  ctx.restore();
}

const PACIFIC_COUNTRY_LABELS: readonly { readonly name: string; readonly lon: number; readonly lat: number }[] = [
  { name: "NEW CALEDONIA", lon: 165.4, lat: -21.2 },
  { name: "VANUATU", lon: 167.2, lat: -15.6 },
  { name: "FIJI", lon: 178.1, lat: -17.3 },
  { name: "TONGA", lon: 185.4, lat: -20.0 },
  { name: "SAMOA", lon: 187.8, lat: -13.1 },
  { name: "AMERICAN SAMOA", lon: 190.4, lat: -14.8 },
  { name: "NIUE", lon: 190.1, lat: -18.5 },
  { name: "COOK ISLANDS", lon: 200.2, lat: -20.5 },
  { name: "TUVALU", lon: 179.2, lat: -7.8 },
  { name: "WALLIS & FUTUNA", lon: 183.8, lat: -13.3 },
];

export type PlaceLabelMode = "compact" | "codes" | "names";

export interface RenderedStation {
  readonly placeIdx: number;
  readonly x: number;
  readonly y: number;
  readonly r: number;
  readonly prmslHpa: number;
  readonly u10Ms: number;
  readonly v10Ms: number;
  readonly rain6HrMm: number;
  readonly tmp2mC: number;
  readonly tcdcPct: number;
}

type StationIconKind =
  | "sun"
  | "moon"
  | "partly-cloudy"
  | "partly-cloudy-night"
  | "cloud"
  | "light-rain"
  | "heavy-rain";

function pickStationIcon(rain6HrMm: number, tcdcPct: number, isNight: boolean): StationIconKind {
  if (Number.isFinite(rain6HrMm) && rain6HrMm >= 6) return "heavy-rain";
  if (Number.isFinite(rain6HrMm) && rain6HrMm >= 0.4) return "light-rain";
  if (Number.isFinite(tcdcPct)) {
    if (tcdcPct >= 75) return "cloud";
    if (tcdcPct >= 30) return isNight ? "partly-cloudy-night" : "partly-cloudy";
  }
  return isNight ? "moon" : "sun";
}

function drawTinyCloud(ctx: CanvasRenderingContext2D, cx: number, cy: number, fill: string) {
  ctx.beginPath();
  ctx.arc(cx - 2.6, cy + 0.8, 2.5, Math.PI * 0.5, Math.PI * 1.5);
  ctx.arc(cx - 0.5, cy - 1.1, 3.0, Math.PI * 1.0, Math.PI * 1.95);
  ctx.arc(cx + 2.7, cy + 0.5, 2.3, Math.PI * 1.4, Math.PI * 0.5);
  ctx.closePath();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.92)";
  ctx.lineWidth = 2.0;
  ctx.stroke();
  ctx.fillStyle = fill;
  ctx.fill();
}

function drawStationWeatherIcon(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  kind: StationIconKind,
) {
  ctx.save();
  if (kind === "sun") {
    // Halo
    ctx.beginPath();
    ctx.arc(cx, cy, 4.6, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(255, 255, 255, 0.78)";
    ctx.fill();
    // Rays
    ctx.strokeStyle = "#d97706";
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4;
      ctx.moveTo(cx + Math.cos(a) * 3.5, cy + Math.sin(a) * 3.5);
      ctx.lineTo(cx + Math.cos(a) * 5.2, cy + Math.sin(a) * 5.2);
    }
    ctx.stroke();
    // Core
    ctx.beginPath();
    ctx.arc(cx, cy, 2.7, 0, Math.PI * 2);
    ctx.fillStyle = "#f59e0b";
    ctx.fill();
  } else if (kind === "moon") {
    ctx.beginPath();
    ctx.arc(cx, cy, 4.4, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(255, 255, 255, 0.82)";
    ctx.fill();
    ctx.fillStyle = "#4f46e5";
    ctx.beginPath();
    ctx.arc(cx, cy, 3.5, 0.45, Math.PI * 1.78);
    ctx.arc(cx + 1.5, cy - 0.8, 2.8, Math.PI * 1.62, 0.65, true);
    ctx.closePath();
    ctx.fill();
  } else if (kind === "partly-cloudy") {
    ctx.beginPath();
    ctx.arc(cx + 2.4, cy - 2.3, 2.4, 0, Math.PI * 2);
    ctx.fillStyle = "#f59e0b";
    ctx.fill();
    drawTinyCloud(ctx, cx - 0.6, cy + 1.0, "#64748b");
  } else if (kind === "partly-cloudy-night") {
    ctx.fillStyle = "#4f46e5";
    ctx.beginPath();
    ctx.arc(cx + 2.5, cy - 2.4, 2.3, 0.4, Math.PI * 1.8);
    ctx.arc(cx + 3.4, cy - 2.9, 1.8, Math.PI * 1.6, 0.6, true);
    ctx.closePath();
    ctx.fill();
    drawTinyCloud(ctx, cx - 0.6, cy + 1.0, "#64748b");
  } else if (kind === "cloud") {
    drawTinyCloud(ctx, cx, cy + 0.3, "#64748b");
  } else if (kind === "light-rain" || kind === "heavy-rain") {
    const heavy = kind === "heavy-rain";
    drawTinyCloud(ctx, cx, cy - 1.1, heavy ? "#334155" : "#475569");
    ctx.strokeStyle = heavy ? "#1d4ed8" : "#2563eb";
    ctx.lineWidth = heavy ? 1.45 : 1.2;
    ctx.lineCap = "round";
    ctx.beginPath();
    const offsets = heavy ? [-2.6, 0, 2.6] : [-1.6, 1.6];
    for (const dx of offsets) {
      ctx.moveTo(cx + dx, cy + 2.5);
      ctx.lineTo(cx + dx - 0.8, cy + 5.1);
    }
    ctx.stroke();
  }
  ctx.restore();
}

function drawDirectionalWindIcon(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  fromDeg: number,
  windKmh: number,
  onDarkBg = false,
) {
  const isGale = windKmh >= 60;
  const isStrong = windKmh >= 40;
  // Arrow points in the direction the wind is blowing TOWARD (fromDeg + 180°)
  const toRad = (((fromDeg + 180) % 360) * Math.PI) / 180;

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(toRad);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  const drawShape = () => {
    ctx.beginPath();
    // Main shaft pointing up (-y)
    ctx.moveTo(0, 4.2);
    ctx.lineTo(0, -4.0);
    // Arrowhead
    ctx.moveTo(-2.7, -1.3);
    ctx.lineTo(0, -4.2);
    ctx.lineTo(2.7, -1.3);
    if (isStrong) {
      // Second chevron / strong-wind barb behind the head
      ctx.moveTo(-2.8, 1.8);
      ctx.lineTo(0, -0.8);
      ctx.lineTo(2.8, 1.8);
    }
    ctx.stroke();
  };

  if (!onDarkBg) {
    ctx.strokeStyle = "rgba(255, 255, 255, 0.9)";
    ctx.lineWidth = isStrong ? 3.2 : 2.6;
    drawShape();
  }

  ctx.strokeStyle = isGale
    ? onDarkBg
      ? "#f87171"
      : "#dc2626"
    : isStrong
      ? onDarkBg
        ? "#fbbf24"
        : "#d97706"
      : onDarkBg
        ? "#cbd5e1"
        : "#475569";
  ctx.lineWidth = isStrong ? 1.55 : 1.25;
  drawShape();

  ctx.restore();
}

/**
 * Renders zoom-tiered Natural Earth synoptic station plots (population-scaled dots,
 * weather icon, temperature, windy indicator, and optional 3-letter code or full name)
 * above the rainfall wash with screen-space collision avoidance.
 *
 * Returns the screen-space hit-test list of rendered stations for hover/tap mini-cards.
 */
export function drawPlaceLabels(
  ctx: CanvasRenderingContext2D,
  proj: MapProjection,
  pin: { readonly lon: number; readonly lat: number } | null,
  placeSamples: PlaceSamplesPayload | null = null,
  labelMode: PlaceLabelMode = "codes",
  validEpochSec: number | null = null,
  hoveredPlaceIdx: number | null = null,
): RenderedStation[] {
  // Scale tiers by effective pixels-per-degree so mobile (390px) stays uncluttered
  // at synoptic overview and reveals regional/secondary towns as you zoom in.
  const pxPerDeg = proj.drawWidth / Math.max(1, proj.lonMax - proj.lonMin);
  const maxTier = pxPerDeg >= 44 ? 3 : pxPerDeg >= 24 ? 2 : 1;
  const pinPt = pin ? proj.project(pin.lon, pin.lat) : null;

  // Build quick placeIdx -> offset map into placeSamples.data
  const sampleOffsetByIdx = new Map<number, number>();
  if (placeSamples && placeSamples.count > 0) {
    const data = placeSamples.data;
    for (let i = 0; i < placeSamples.count; i++) {
      const off = i * PLACE_SAMPLE_STRIDE;
      sampleOffsetByIdx.set(Math.round(data[off]!), off);
    }
  }

  ctx.save();
  ctx.beginPath();
  ctx.rect(proj.offsetX, proj.offsetY, proj.drawWidth, proj.drawHeight);
  ctx.clip();

  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";

  const placed: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
  const rendered: RenderedStation[] = [];

  function hasCollision(box: { x1: number; y1: number; x2: number; y2: number }): boolean {
    for (const prev of placed) {
      if (box.x1 < prev.x2 && box.x2 > prev.x1 && box.y1 < prev.y2 && box.y2 > prev.y1) {
        return true;
      }
    }
    return false;
  }

  // Subtle uppercase country/territory labels for South-West Pacific islands
  if (proj.latMax > -26 && proj.lonMax > 164) {
    ctx.font = "700 9.5px system-ui, -apple-system, sans-serif";
    ctx.textAlign = "center";
    for (const country of PACIFIC_COUNTRY_LABELS) {
      if (
        country.lon < proj.lonMin ||
        country.lon > proj.lonMax ||
        country.lat < proj.latMin ||
        country.lat > proj.latMax
      ) {
        continue;
      }
      const [cx, cy] = proj.project(country.lon, country.lat);
      const tw = ctx.measureText(country.name).width;
      const box = { x1: cx - tw * 0.5 - 3, y1: cy - 6, x2: cx + tw * 0.5 + 3, y2: cy + 6 };
      if (box.x1 < 2 || box.x2 > proj.widthPx - 2 || box.y1 < 2 || box.y2 > proj.heightPx - 2) {
        continue;
      }
      if (hasCollision(box)) continue;
      placed.push(box);
      ctx.strokeStyle = "rgba(255, 255, 255, 0.92)";
      ctx.lineWidth = 3;
      ctx.strokeText(country.name, cx, cy);
      ctx.fillStyle = "rgba(71, 85, 105, 0.86)";
      ctx.fillText(country.name, cx, cy);
    }
    ctx.textAlign = "left";
  }

  for (let placeIdx = 0; placeIdx < NZ_TASMAN_PLACES.length; placeIdx++) {
    const place = NZ_TASMAN_PLACES[placeIdx]!;
    if (place.tier > maxTier) continue;
    const [x, y] = proj.project(place.lon, place.lat);
    if (x < 6 || x > proj.widthPx - 6 || y < 8 || y > proj.heightPx - 8) continue;

    // Skip stations within 40px of the active pin so e.g. "Wellington" doesn't double up
    if (pinPt && Math.hypot(x - pinPt[0], y - pinPt[1]) < 40) continue;

    // Population-scaled dot radius (~2.2px small towns -> ~4.8px major metros)
    const dotR = Math.max(
      2.2,
      Math.min(4.8, 2.0 + Math.log10(Math.max(1000, place.pop) / 1000) * 0.78),
    );
    const isMajor = place.tier === 1;
    const isHovered = hoveredPlaceIdx === placeIdx;

    const sampleOff = sampleOffsetByIdx.get(placeIdx);
    const prmslHpa = sampleOff !== undefined ? placeSamples!.data[sampleOff + 1]! : Number.NaN;
    const u10Ms = sampleOff !== undefined ? placeSamples!.data[sampleOff + 2]! : Number.NaN;
    const v10Ms = sampleOff !== undefined ? placeSamples!.data[sampleOff + 3]! : Number.NaN;
    const rain6HrMm = sampleOff !== undefined ? placeSamples!.data[sampleOff + 4]! : Number.NaN;
    const tmp2mC = sampleOff !== undefined ? placeSamples!.data[sampleOff + 5]! : Number.NaN;
    const tcdcPct = sampleOff !== undefined ? placeSamples!.data[sampleOff + 6]! : Number.NaN;

    const hasWeather = Number.isFinite(tmp2mC);
    const windVec =
      Number.isFinite(u10Ms) && Number.isFinite(v10Ms) ? windFromUV(u10Ms, v10Ms) : null;
    const windKmh = windVec ? windVec.speedKnots * 1.852 : 0;
    const showWindIcon = windVec !== null && windKmh >= 20;

    // Determine solar local hour for day/night icon (fast, zero Intl cost in 60 FPS loop)
    let isNight = false;
    if (validEpochSec !== null) {
      const solarHr = (((validEpochSec / 3600 + place.lon / 15) % 24) + 24) % 24;
      isNight = solarHr < 6 || solarHr >= 20;
    }

    const tempStr = hasWeather ? `${Math.round(tmp2mC)}°` : "";
    const labelStr =
      labelMode === "names"
        ? place.name
        : labelMode === "codes"
          ? place.code
          : hasWeather
            ? ""
            : place.code;

    const fontSize = isMajor ? 10.5 : 9.5;
    const labelFont = `${isMajor ? "600" : "500"} ${fontSize}px system-ui, -apple-system, sans-serif`;
    const tempFont = `700 ${isMajor ? 10.5 : 9.5}px system-ui, -apple-system, sans-serif`;

    ctx.font = labelFont;
    const labelW = labelStr ? ctx.measureText(labelStr).width : 0;
    ctx.font = tempFont;
    const tempW = tempStr ? ctx.measureText(tempStr).width : 0;

    const iconW = hasWeather ? 12 : 0;
    const windW = hasWeather && showWindIcon ? 10 : 0;
    const gap = 2.5;
    const badgeW =
      (labelW > 0 ? labelW + (hasWeather ? gap : 0) : 0) +
      (iconW > 0 ? iconW + gap : 0) +
      tempW +
      (windW > 0 ? gap + windW : 0);

    // Try 3 candidate placements (right, left, above) relative to the station dot
    const dotPad = dotR + 3.5;
    const candidates = [
      { bx: x + dotPad, by: y },
      { bx: x - dotPad - badgeW, by: y },
      { bx: x - badgeW * 0.5, by: y - dotR - 9 },
    ];

    let chosen: {
      bx: number;
      by: number;
      box: { x1: number; y1: number; x2: number; y2: number };
    } | null = null;
    for (const c of candidates) {
      const box = {
        x1: Math.min(x - dotR - 1, c.bx - 2),
        y1: Math.min(y - dotR - 1, c.by - 7),
        x2: Math.max(x + dotR + 1, c.bx + badgeW + 2),
        y2: Math.max(y + dotR + 1, c.by + 7),
      };
      if (box.x1 < 2 || box.x2 > proj.widthPx - 2 || box.y1 < 2 || box.y2 > proj.heightPx - 2) {
        continue;
      }
      if (!hasCollision(box)) {
        chosen = { ...c, box };
        break;
      }
    }
    if (!chosen) continue;
    placed.push(chosen.box);

    // Draw population-scaled station dot
    ctx.beginPath();
    ctx.arc(x, y, isHovered ? dotR + 1.4 : dotR, 0, Math.PI * 2);
    ctx.fillStyle = isHovered
      ? "#2563eb"
      : isMajor
        ? "rgba(15, 23, 42, 0.85)"
        : "rgba(51, 65, 85, 0.72)";
    ctx.fill();
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = isHovered ? 1.8 : 1.25;
    ctx.stroke();

    // Draw badge elements left-to-right: [label?] [icon?] [temp?] [wind?]
    let curX = chosen.bx;
    const cy = chosen.by;

    if (labelStr) {
      ctx.font = labelFont;
      ctx.strokeStyle = "rgba(255, 255, 255, 0.92)";
      ctx.lineWidth = 3;
      ctx.strokeText(labelStr, curX, cy);
      ctx.fillStyle = isHovered
        ? "#1d4ed8"
        : isMajor
          ? "rgba(15, 23, 42, 0.92)"
          : "rgba(51, 65, 85, 0.82)";
      ctx.fillText(labelStr, curX, cy);
      curX += labelW + (hasWeather ? gap : 0);
    }

    if (hasWeather) {
      const iconKind = pickStationIcon(rain6HrMm, tcdcPct, isNight);
      drawStationWeatherIcon(ctx, curX + 6, cy, iconKind);
      curX += iconW + gap;

      ctx.font = tempFont;
      ctx.strokeStyle = "rgba(255, 255, 255, 0.94)";
      ctx.lineWidth = 3.2;
      ctx.strokeText(tempStr, curX, cy);
      ctx.fillStyle = isHovered ? "#1d4ed8" : "#0f172a";
      ctx.fillText(tempStr, curX, cy);
      curX += tempW;

      if (showWindIcon && windVec) {
        drawDirectionalWindIcon(ctx, curX + gap + 5, cy, windVec.fromDeg, windKmh, false);
      }
    }

    rendered.push({
      placeIdx,
      x,
      y,
      r: Math.max(dotR + 4, 8),
      prmslHpa,
      u10Ms,
      v10Ms,
      rain6HrMm,
      tmp2mC,
      tcdcPct,
    });
  }

  ctx.restore();
  return rendered;
}

export interface PinBadgeData {
  readonly tmp2mC: number;
  readonly rain6HrMm: number;
  readonly tcdcPct: number;
  readonly u10Ms: number;
  readonly v10Ms: number;
  readonly validEpochSec: number | null;
}

export function drawPin(
  ctx: CanvasRenderingContext2D,
  proj: MapProjection,
  lon: number,
  lat: number,
  label?: string,
  badge?: PinBadgeData | null,
) {
  const [x, y] = proj.project(lon, lat);
  ctx.save();

  ctx.strokeStyle = "#0f172a";
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(x - 8, y);
  ctx.lineTo(x + 8, y);
  ctx.moveTo(x, y - 8);
  ctx.lineTo(x, y + 8);
  ctx.stroke();

  ctx.fillStyle = "#f97316";
  ctx.beginPath();
  ctx.arc(x, y, 3.8, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "#ffffff";
  ctx.lineWidth = 1.4;
  ctx.stroke();

  if (label) {
    ctx.font = "600 11px system-ui, -apple-system, sans-serif";
    const labelW = ctx.measureText(label).width;
    const hasTemp = Boolean(badge && Number.isFinite(badge.tmp2mC));
    const tempStr = hasTemp ? `${Math.round(badge!.tmp2mC)}°` : "";
    const tempW = hasTemp ? ctx.measureText(tempStr).width : 0;
    const windVec =
      badge && Number.isFinite(badge.u10Ms) && Number.isFinite(badge.v10Ms)
        ? windFromUV(badge.u10Ms, badge.v10Ms)
        : null;
    const windKmh = windVec ? windVec.speedKnots * 1.852 : 0;
    const showWind = hasTemp && windVec !== null && windKmh >= 20;
    const extraW = hasTemp ? 5 + 12 + 4 + tempW + (showWind ? 13 : 0) : 0;
    const pillW = labelW + 12 + extraW;
    const pillX = x + 10;
    const pillY = y - 10.5;
    const pillH = 21;

    ctx.fillStyle = "rgba(15, 23, 42, 0.88)";
    ctx.beginPath();
    ctx.roundRect(pillX, pillY, pillW, pillH, 4);
    ctx.fill();

    ctx.fillStyle = "#ffffff";
    ctx.textBaseline = "middle";
    ctx.fillText(label, pillX + 6, y);

    if (hasTemp && badge) {
      let isNight = false;
      if (badge.validEpochSec !== null) {
        const wLon = lon < 0 ? lon + 360 : lon;
        const solarHr = (((badge.validEpochSec / 3600 + wLon / 15) % 24) + 24) % 24;
        isNight = solarHr < 6 || solarHr >= 20;
      }
      const iconKind = pickStationIcon(badge.rain6HrMm, badge.tcdcPct, isNight);
      const iconCx = pillX + 6 + labelW + 5 + 6;
      drawStationWeatherIcon(ctx, iconCx, y, iconKind);
      ctx.font = "700 11px system-ui, -apple-system, sans-serif";
      ctx.fillStyle = "#fde68a";
      ctx.fillText(tempStr, iconCx + 10, y);

      if (showWind && windVec) {
        drawDirectionalWindIcon(ctx, iconCx + 10 + tempW + 7, y, windVec.fromDeg, windKmh, true);
      }
    }
  }

  ctx.restore();
}
