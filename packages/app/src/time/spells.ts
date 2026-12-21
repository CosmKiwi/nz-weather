import { formatNzTime } from "./parse-forecast-time.ts";

export interface PointTimelineSample {
  readonly hour: number;
  readonly rain3HrMm: number;
  readonly windKnots: number;
  readonly windFromDeg?: number;
  readonly tmp2mC?: number;
  readonly tcdcPct?: number;
}

export type RainIntensity = "fine" | "light" | "moderate" | "heavy";
export type WindBand = "calm" | "breezy" | "strong" | "gale";
export type SkyBand = "sunny" | "partly" | "cloudy";

export interface RainSpellSegment {
  readonly kind: "fine" | "wet";
  readonly intensity: RainIntensity;
  readonly startHour: number;
  readonly endHour: number;
  readonly durationHours: number;
  readonly leftPct: number;
  readonly widthPct: number;
  readonly totalMm: number;
  readonly maxWindKnots: number;
  /** Visual confidence opacity (1.0 for Days 0-4, gently tapering to 0.72 by Day 10). */
  readonly confidence: number;
  readonly label: string;
  readonly summary: string;
  readonly tooltip: string;
}

export interface WindSpellSegment {
  readonly band: WindBand;
  readonly startHour: number;
  readonly endHour: number;
  readonly durationHours: number;
  readonly leftPct: number;
  readonly widthPct: number;
  readonly maxWindKnots: number;
  readonly confidence: number;
  readonly tooltip: string;
}

export interface SkySpellSegment {
  readonly band: SkyBand;
  readonly startHour: number;
  readonly endHour: number;
  readonly durationHours: number;
  readonly leftPct: number;
  readonly widthPct: number;
  readonly avgCloudPct: number;
  readonly confidence: number;
  readonly tooltip: string;
}

export function classifySkyBand(tcdcPct: number): SkyBand | null {
  if (!Number.isFinite(tcdcPct)) return null;
  if (tcdcPct < 25) return "sunny";
  if (tcdcPct < 70) return "partly";
  return "cloudy";
}

function skyBandLabel(b: SkyBand): string {
  return b === "sunny" ? "Clear / Sunny (<25% cloud)" : b === "partly" ? "Partly Cloudy (25–70%)" : "Overcast (70%+ cloud)";
}

/**
 * Groups sorted 3-hourly point samples into contiguous Sky / Cloud cover bands
 * (Sunny / Partly Cloudy / Overcast) powered by GFS `TCDC`.
 * Returns `[]` cleanly when `tcdcPct` is absent (4-plane v0.1 frames).
 */
export function buildSkySpells(
  samples: readonly PointTimelineSample[],
  issuedAtMs: number,
  minHour: number,
  maxHour: number,
): SkySpellSegment[] {
  if (samples.length < 2 || maxHour <= minHour) return [];
  const hasCloud = samples.some((s) => Number.isFinite(s.tcdcPct));
  if (!hasCloud) return [];

  const span = maxHour - minHour;
  const segments: SkySpellSegment[] = [];

  let i = 0;
  while (i < samples.length - 1) {
    const firstNext = samples[i + 1]!;
    const band = classifySkyBand(firstNext.tcdcPct ?? Number.NaN);
    if (!band) {
      i++;
      continue;
    }
    const startHour = samples[i]!.hour;
    let endHour = firstNext.hour;
    let cloudSum = firstNext.tcdcPct!;
    let cloudCount = 1;

    let j = i + 1;
    while (j < samples.length - 1) {
      const next = samples[j + 1]!;
      const nextBand = classifySkyBand(next.tcdcPct ?? Number.NaN);
      if (nextBand !== band) break;
      endHour = next.hour;
      cloudSum += next.tcdcPct!;
      cloudCount++;
      j++;
    }

    const durationHours = endHour - startHour;
    const leftPct = Math.max(0, ((startHour - minHour) / span) * 100);
    const rightPct = Math.min(100, ((endHour - minHour) / span) * 100);
    const widthPct = Math.max(0, rightPct - leftPct);
    const durStr = formatDurationCompact(durationHours);
    const avgCloudPct = Math.round(cloudSum / cloudCount);
    const startStr = formatNzTime(issuedAtMs + startHour * 3600_000);
    const endStr = formatNzTime(issuedAtMs + endHour * 3600_000);

    segments.push({
      band,
      startHour,
      endHour,
      durationHours,
      leftPct,
      widthPct,
      avgCloudPct,
      confidence: spellConfidence((startHour + endHour) * 0.5),
      tooltip: `${skyBandLabel(band)} for ${durStr} (avg ${avgCloudPct}%): ${startStr} → ${endStr}`,
    });

    i = j;
  }

  return segments;
}

export interface NextFineSummary {
  readonly status: "now" | "upcoming" | "none";
  readonly label: string;
  readonly targetHour: number | null;
}

/**
 * Progressive forecast confidence weight (1.0 through 96h / Day 4,
 * gently tapering to 0.72 at 240h / Day 10 so extended-range spells
 * never visually imply the same certainty as tomorrow).
 */
export function spellConfidence(midHour: number): number {
  if (midHour <= 96) return 1;
  const t = Math.min(1, (midHour - 96) / (240 - 96));
  return Number((1 - t * 0.28).toFixed(2));
}

function formatCompactNzStart(ms: number): string {
  const parts = new Intl.DateTimeFormat("en-NZ", {
    timeZone: "Pacific/Auckland",
    weekday: "short",
    hour: "numeric",
    hour12: true,
  }).formatToParts(new Date(ms));
  const wd = parts.find((p) => p.type === "weekday")?.value ?? "";
  const hr = parts.find((p) => p.type === "hour")?.value ?? "";
  const dp = (parts.find((p) => p.type === "dayPeriod")?.value ?? "").toLowerCase().replace(/\./g, "");
  return `${wd} ${hr}${dp}`.trim();
}

/**
 * Summarizes the active or next upcoming fine spell relative to `currentHour`.
 */
export function findNextFineSummary(
  rainSpells: readonly RainSpellSegment[],
  currentHour: number,
  issuedAtMs: number,
): NextFineSummary | null {
  if (rainSpells.length === 0) return null;
  const active = rainSpells.find((s) => currentHour >= s.startHour && currentHour <= s.endHour);
  if (active && active.kind === "fine") {
    const rem = Math.max(3, active.endHour - currentHour);
    return {
      status: "now",
      label: `Fine · ${formatDurationCompact(rem)} left`,
      targetHour: active.startHour,
    };
  }
  const upcoming = rainSpells.find((s) => s.kind === "fine" && s.startHour > currentHour);
  if (upcoming) {
    const when = formatCompactNzStart(issuedAtMs + upcoming.startHour * 3600_000);
    return {
      status: "upcoming",
      label: `Next fine: ${when} (${formatDurationCompact(upcoming.durationHours)})`,
      targetHour: upcoming.startHour,
    };
  }
  return {
    status: "none",
    label: "Wet through window",
    targetHour: null,
  };
}

export const WET_THRESHOLD_MM_3HR = 0.5;

export function classifyRainIntensity(rain3HrMm: number): RainIntensity {
  if (!Number.isFinite(rain3HrMm) || rain3HrMm < WET_THRESHOLD_MM_3HR) return "fine";
  if (rain3HrMm < 2.0) return "light";
  if (rain3HrMm < 10.0) return "moderate";
  return "heavy";
}

export function classifyWindBand(windKnots: number): WindBand {
  if (!Number.isFinite(windKnots) || windKnots < 10) return "calm";
  if (windKnots < 20) return "breezy";
  if (windKnots < 30) return "strong";
  return "gale";
}

export function formatDurationCompact(hours: number): string {
  const rounded = Math.round(hours);
  if (rounded >= 48) {
    const days = rounded / 24;
    return Number.isInteger(days) ? `${days}d` : `${days.toFixed(1)}d`;
  }
  return `${rounded}h`;
}

function intensityRank(i: RainIntensity): number {
  return i === "fine" ? 0 : i === "light" ? 1 : i === "moderate" ? 2 : 3;
}

function windBandLabel(b: WindBand): string {
  return b === "calm" ? "Calm (<10 kt)" : b === "breezy" ? "Breezy (10–20 kt)" : b === "strong" ? "Strong (20–30 kt)" : "Gale (30+ kt)";
}

/**
 * Groups sorted 3-hourly point samples into contiguous Fine (< 0.5 mm/3h) and
 * Wet (>= 0.5 mm/3h) spells aligned to `[minHour, maxHour]` percentage coordinates.
 */
export function buildRainSpells(
  samples: readonly PointTimelineSample[],
  issuedAtMs: number,
  minHour: number,
  maxHour: number,
): RainSpellSegment[] {
  if (samples.length < 2 || maxHour <= minHour) return [];
  const span = maxHour - minHour;
  const segments: RainSpellSegment[] = [];

  let i = 0;
  while (i < samples.length - 1) {
    // Each interval [samples[i].hour, samples[i+1].hour] represents the 3-hr bucket ending at samples[i+1]
    const firstNext = samples[i + 1]!;
    const firstIntensity = classifyRainIntensity(firstNext.rain3HrMm);
    const kind: "fine" | "wet" = firstIntensity === "fine" ? "fine" : "wet";

    const startHour = samples[i]!.hour;
    let endHour = firstNext.hour;
    let peakIntensity: RainIntensity = firstIntensity;
    let totalMm = Number.isFinite(firstNext.rain3HrMm) ? firstNext.rain3HrMm : 0;
    let maxWind = Number.isFinite(firstNext.windKnots) ? firstNext.windKnots : 0;

    let j = i + 1;
    while (j < samples.length - 1) {
      const next = samples[j + 1]!;
      const nextIntensity = classifyRainIntensity(next.rain3HrMm);
      const nextKind: "fine" | "wet" = nextIntensity === "fine" ? "fine" : "wet";
      if (nextKind !== kind) break;
      endHour = next.hour;
      if (intensityRank(nextIntensity) > intensityRank(peakIntensity)) {
        peakIntensity = nextIntensity;
      }
      if (Number.isFinite(next.rain3HrMm)) totalMm += next.rain3HrMm;
      if (Number.isFinite(next.windKnots) && next.windKnots > maxWind) maxWind = next.windKnots;
      j++;
    }

    const durationHours = endHour - startHour;
    const leftPct = Math.max(0, ((startHour - minHour) / span) * 100);
    const rightPct = Math.min(100, ((endHour - minHour) / span) * 100);
    const widthPct = Math.max(0, rightPct - leftPct);

    const durStr = formatDurationCompact(durationHours);
    const label = kind === "fine" ? `Fine ${durStr}` : `Wet ${durStr}`;
    const startStr = formatNzTime(issuedAtMs + startHour * 3600_000);
    const endStr = formatNzTime(issuedAtMs + endHour * 3600_000);
    const confidence = spellConfidence((startHour + endHour) * 0.5);
    const rangeNote = confidence < 0.9 ? " · extended range" : "";
    const summary =
      kind === "fine"
        ? `Fine ${durStr} · max ${Math.round(maxWind)} kt${rangeNote}`
        : `Wet ${durStr} · ${totalMm.toFixed(1)} mm total · max ${Math.round(maxWind)} kt${rangeNote}`;
    const tooltip =
      kind === "fine"
        ? `Fine spell (${durStr}): ${startStr} → ${endStr} · max wind ${Math.round(maxWind)} kt${rangeNote}`
        : `Wet spell (${durStr}, ${peakIntensity}): ${startStr} → ${endStr} · ${totalMm.toFixed(1)} mm total · max wind ${Math.round(maxWind)} kt${rangeNote}`;

    segments.push({
      kind,
      intensity: peakIntensity,
      startHour,
      endHour,
      durationHours,
      leftPct,
      widthPct,
      totalMm,
      maxWindKnots: maxWind,
      confidence,
      label,
      summary,
      tooltip,
    });

    i = j;
  }

  return segments;
}

/**
 * Groups sorted 3-hourly point samples into contiguous wind-strength bands
 * (Calm / Breezy / Strong / Gale) aligned to `[minHour, maxHour]`.
 */
export function buildWindSpells(
  samples: readonly PointTimelineSample[],
  issuedAtMs: number,
  minHour: number,
  maxHour: number,
): WindSpellSegment[] {
  if (samples.length < 2 || maxHour <= minHour) return [];
  const span = maxHour - minHour;
  const segments: WindSpellSegment[] = [];

  let i = 0;
  while (i < samples.length - 1) {
    const firstNext = samples[i + 1]!;
    const band = classifyWindBand(firstNext.windKnots);
    const startHour = samples[i]!.hour;
    let endHour = firstNext.hour;
    let maxWind = Number.isFinite(firstNext.windKnots) ? firstNext.windKnots : 0;

    let j = i + 1;
    while (j < samples.length - 1) {
      const next = samples[j + 1]!;
      if (classifyWindBand(next.windKnots) !== band) break;
      endHour = next.hour;
      if (Number.isFinite(next.windKnots) && next.windKnots > maxWind) maxWind = next.windKnots;
      j++;
    }

    const durationHours = endHour - startHour;
    const leftPct = Math.max(0, ((startHour - minHour) / span) * 100);
    const rightPct = Math.min(100, ((endHour - minHour) / span) * 100);
    const widthPct = Math.max(0, rightPct - leftPct);
    const durStr = formatDurationCompact(durationHours);
    const startStr = formatNzTime(issuedAtMs + startHour * 3600_000);
    const endStr = formatNzTime(issuedAtMs + endHour * 3600_000);

    segments.push({
      band,
      startHour,
      endHour,
      durationHours,
      leftPct,
      widthPct,
      maxWindKnots: maxWind,
      confidence: spellConfidence((startHour + endHour) * 0.5),
      tooltip: `${windBandLabel(band)} for ${durStr}: ${startStr} → ${endStr} (peak ${Math.round(maxWind)} kt)`,
    });

    i = j;
  }

  return segments;
}
