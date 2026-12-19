import { windFromUV } from "@cosmkiwi/nz-weather";
import type { IsolinePayload, RainBandPayload, WindBarbPayload } from "../worker/protocol.ts";
import { NZ_TASMAN_COASTLINE } from "./coastline.ts";
import type { MapProjection } from "./projection.ts";

// MetVUW-inspired 6-hr rainfall wash palette:
// [0.5-2, 2-5, 5-10, 10-20, 20-50, 50+] mm
export const RAIN_BAND_PALETTE: readonly { label: string; color: string }[] = [
  { label: "0.5–2 mm", color: "rgba(138, 92, 246, 0.32)" },   // soft purple
  { label: "2–5 mm", color: "rgba(79, 134, 247, 0.45)" },     // cobalt blue
  { label: "5–10 mm", color: "rgba(34, 184, 207, 0.56)" },    // cyan
  { label: "10–20 mm", color: "rgba(55, 199, 114, 0.65)" },   // green
  { label: "20–50 mm", color: "rgba(250, 204, 21, 0.74)" },   // yellow
  { label: "50+ mm", color: "rgba(239, 68, 68, 0.82)" },      // heavy red
];

export function drawBaseMap(ctx: CanvasRenderingContext2D, proj: MapProjection) {
  // Clean synoptic ocean background
  ctx.fillStyle = "#e8f1f8";
  ctx.fillRect(0, 0, proj.widthPx, proj.heightPx);

  // Subtle map frame
  ctx.fillStyle = "#dfecf6";
  ctx.fillRect(proj.offsetX, proj.offsetY, proj.drawWidth, proj.drawHeight);

  // 5-degree graticule
  ctx.save();
  ctx.beginPath();
  ctx.rect(proj.offsetX, proj.offsetY, proj.drawWidth, proj.drawHeight);
  ctx.clip();

  ctx.strokeStyle = "rgba(30, 58, 95, 0.10)";
  ctx.lineWidth = 1;
  ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.fillStyle = "rgba(30, 58, 95, 0.55)";

  for (let lon = 155; lon <= 185; lon += 5) {
    const [x] = proj.project(lon, proj.latMin);
    ctx.beginPath();
    ctx.moveTo(x, proj.offsetY);
    ctx.lineTo(x, proj.offsetY + proj.drawHeight);
    ctx.stroke();
    const label = lon === 180 ? "180°" : lon > 180 ? `${360 - lon}°W` : `${lon}°E`;
    ctx.fillText(label, x + 3, proj.offsetY + proj.drawHeight - 6);
  }
  for (let lat = -50; lat <= -30; lat += 5) {
    const [, y] = proj.project(proj.lonMin, lat);
    ctx.beginPath();
    ctx.moveTo(proj.offsetX, y);
    ctx.lineTo(proj.offsetX + proj.drawWidth, y);
    ctx.stroke();
    ctx.fillText(`${Math.abs(lat)}°S`, proj.offsetX + 5, y - 4);
  }

  // Landmasses
  ctx.fillStyle = "#d9e2d5";
  ctx.strokeStyle = "#4b5e4c";
  ctx.lineWidth = 1.25;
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

  // Group rings by bandIndex so fills composite cleanly with evenodd holes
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

  const labels: Array<{ x: number; y: number; text: string }> = [];

  for (let l = 0; l < numLines; l++) {
    const start = lineOffsets[l]!;
    const end = lineOffsets[l + 1]!;
    const count = end - start;
    if (count < 2) continue;

    const hpa = Math.round(levelValues[l]!);
    ctx.lineWidth = hpa % 20 === 0 ? 1.85 : 1.2;

    ctx.beginPath();
    for (let v = start; v < end; v++) {
      const [x, y] = proj.project(vertices[v * 2]!, vertices[v * 2 + 1]!);
      if (v === start) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // Place an inline pressure label near the midpoint of longer contours
    if (count >= 12) {
      const mid = start + (count >> 1);
      const [lx, ly] = proj.project(vertices[mid * 2]!, vertices[mid * 2 + 1]!);
      if (
        lx > proj.offsetX + 24 &&
        lx < proj.offsetX + proj.drawWidth - 24 &&
        ly > proj.offsetY + 16 &&
        ly < proj.offsetY + proj.drawHeight - 16
      ) {
        labels.push({ x: lx, y: ly, text: String(hpa) });
      }
    }
  }

  // Draw crisp pill labels
  ctx.font = "600 10px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const lbl of labels) {
    const w = ctx.measureText(lbl.text).width + 6;
    ctx.fillStyle = "rgba(255, 255, 255, 0.82)";
    ctx.fillRect(lbl.x - w * 0.5, lbl.y - 6.5, w, 13);
    ctx.fillStyle = "#991b1b";
    ctx.fillText(lbl.text, lbl.x, lbl.y + 0.5);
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

  ctx.strokeStyle = "rgba(15, 23, 42, 0.72)";
  ctx.fillStyle = "rgba(15, 23, 42, 0.72)";
  ctx.lineWidth = 1.15;
  ctx.lineCap = "round";

  const shaftLen = 17;
  const fullBarbLen = 6.5;
  const halfBarbLen = 3.5;
  const spacing = 3.2;

  const data = barbs.data;
  for (let i = 0; i < barbs.count; i++) {
    const off = i * 4;
    const lon = data[off]!;
    const lat = data[off + 1]!;
    const u = data[off + 2]!;
    const v = data[off + 3]!;
    const [px, py] = proj.project(lon, lat);

    const { speedKnots, fromDeg } = windFromUV(u, v);
    if (speedKnots < 2.5) {
      // Calm circle
      ctx.beginPath();
      ctx.arc(px, py, 2.2, 0, Math.PI * 2);
      ctx.stroke();
      continue;
    }

    const fromRad = (fromDeg * Math.PI) / 180;
    // Upwind unit vector in Canvas2D (+x right, +y down)
    const ux = Math.sin(fromRad);
    const uy = -Math.cos(fromRad);
    // SH feather unit vector (right of downwind = toward low pressure)
    const fx = uy;
    const fy = -ux;

    const tipX = px + ux * shaftLen;
    const tipY = py + uy * shaftLen;

    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.lineTo(tipX, tipY);

    let rem = Math.round(speedKnots / 5) * 5;
    let distFromTip = 0;

    // 50-kt pennants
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

    // 10-kt full barbs
    while (rem >= 10) {
      const bx = tipX - ux * distFromTip;
      const by = tipY - uy * distFromTip;
      ctx.moveTo(bx, by);
      ctx.lineTo(bx + fx * fullBarbLen + ux * 1.4, by + fy * fullBarbLen + uy * 1.4);
      distFromTip += spacing;
      rem -= 10;
    }

    // 5-kt half barb (offset slightly inward if it's the only feather)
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

export function drawPin(
  ctx: CanvasRenderingContext2D,
  proj: MapProjection,
  lon: number,
  lat: number,
  label?: string,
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
    const w = ctx.measureText(label).width + 10;
    ctx.fillStyle = "rgba(15, 23, 42, 0.86)";
    ctx.fillRect(x + 10, y - 10, w, 20);
    ctx.fillStyle = "#ffffff";
    ctx.textBaseline = "middle";
    ctx.fillText(label, x + 15, y);
  }

  ctx.restore();
}
