import { windFromUV } from "@cosmkiwi/nz-weather";
import type {
  IsolinePayload,
  PressureCenter,
  RainBandPayload,
  WindBarbPayload,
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

/**
 * Renders zoom-tiered Natural Earth place labels above the rainfall wash with
 * a crisp white halo, screen-space collision avoidance, and pin proximity skipping.
 */
export function drawPlaceLabels(
  ctx: CanvasRenderingContext2D,
  proj: MapProjection,
  pin: { readonly lon: number; readonly lat: number } | null,
) {
  // Scale tiers by effective pixels-per-degree so mobile (390px) stays uncluttered
  // at synoptic overview and reveals regional/secondary towns as you zoom in.
  const pxPerDeg = proj.drawWidth / Math.max(1, proj.lonMax - proj.lonMin);
  const maxTier = pxPerDeg >= 50 ? 3 : pxPerDeg >= 28 ? 2 : 1;
  const pinPt = pin ? proj.project(pin.lon, pin.lat) : null;

  ctx.save();
  ctx.beginPath();
  ctx.rect(proj.offsetX, proj.offsetY, proj.drawWidth, proj.drawHeight);
  ctx.clip();

  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";

  const placed: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];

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

  for (const place of NZ_TASMAN_PLACES) {
    if (place.tier > maxTier) continue;
    const [x, y] = proj.project(place.lon, place.lat);
    if (x < 4 || x > proj.widthPx - 4 || y < 8 || y > proj.heightPx - 8) continue;

    // Skip labels within 45px of the active pin so e.g. "Wellington" doesn't double up
    if (pinPt && Math.hypot(x - pinPt[0], y - pinPt[1]) < 45) continue;

    const isMajor = place.tier === 1;
    const fontSize = isMajor ? 11 : place.tier === 2 ? 10 : 9.5;
    ctx.font = `${isMajor ? "600" : "500"} ${fontSize}px system-ui, -apple-system, sans-serif`;
    const tw = ctx.measureText(place.name).width;

    // Try 3 candidate placements (right, left, above) so nearby cities like Hamilton & Tauranga both fit
    const candidates = [
      { tx: x + 5, ty: y },
      { tx: x - 5 - tw, ty: y },
      { tx: x - tw * 0.5, ty: y - 9 },
    ];
    let chosen: { tx: number; ty: number; box: { x1: number; y1: number; x2: number; y2: number } } | null = null;
    for (const c of candidates) {
      const box = { x1: c.tx - 2, y1: c.ty - 6.5, x2: c.tx + tw + 2, y2: c.ty + 6.5 };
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

    // Subtle town dot
    ctx.fillStyle = isMajor ? "rgba(30, 41, 59, 0.72)" : "rgba(51, 65, 85, 0.55)";
    ctx.beginPath();
    ctx.arc(x, y, isMajor ? 2.0 : 1.5, 0, Math.PI * 2);
    ctx.fill();

    // Light white halo for legibility over heavy West Coast rain wash
    ctx.strokeStyle = "rgba(255, 255, 255, 0.90)";
    ctx.lineWidth = 3;
    ctx.strokeText(place.name, chosen.tx, chosen.ty);

    ctx.fillStyle = isMajor ? "rgba(30, 41, 59, 0.88)" : "rgba(51, 65, 85, 0.78)";
    ctx.fillText(place.name, chosen.tx, chosen.ty);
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
