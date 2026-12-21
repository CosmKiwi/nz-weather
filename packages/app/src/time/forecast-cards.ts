import type { RegionSlug } from "@cosmkiwi/nz-weather";
import type { PointTimelineSample } from "./spells.ts";

export type WeatherIconKind =
  | "sun"
  | "partly-cloudy"
  | "moon"
  | "partly-cloudy-night"
  | "cloud"
  | "light-rain"
  | "heavy-rain";
export type DayPartKey = "morning" | "afternoon" | "evening" | "overnight";

export interface DayPartForecast {
  readonly key: DayPartKey;
  readonly label: string;
  readonly icon: WeatherIconKind;
  readonly tempC: number | null;
  readonly rainMm: number;
  readonly windKmh: number;
  readonly windDir: string;
  readonly windText: string;
  readonly cloudPct: number | null;
  readonly targetHour: number;
}

export interface DailyForecastCard {
  /** Local ISO date key `YYYY-MM-DD`. */
  readonly dateKey: string;
  /** 0-based index within the rendered card deck. */
  readonly dayIndex: number;
  /** Compact pill label for the 10-day glance strip, e.g. `Today`, `Tue 22`. */
  readonly shortLabel: string;
  /** Friendly heading, e.g. `Today`, `Tomorrow`, `Wed 23 Dec`. */
  readonly title: string;
  /** Subtitle date, e.g. `Mon 21 Dec`. */
  readonly subtitle: string;
  /** True for extended-range outlook cards (Day 6+). */
  readonly isExtended: boolean;
  readonly icon: WeatherIconKind;
  readonly highC: number | null;
  readonly lowC: number | null;
  readonly totalRainMm: number;
  readonly maxWindKmh: number;
  readonly summary: string;
  readonly parts: readonly DayPartForecast[];
  /** Representative forecast hour (local midday or nearest available) for `View on Map ->`. */
  readonly mapJumpHour: number;
}

const KNOTS_TO_KMH = 1.852;
const COMPASS_16 = [
  "N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE",
  "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW",
] as const;

export function regionTimeZone(region: RegionSlug): string {
  if (region === "au-east") return "Australia/Sydney";
  if (region === "au-west") return "Australia/Perth";
  if (region === "sw-pacific") return "Pacific/Fiji";
  return "Pacific/Auckland";
}

export function compassFromDeg(deg: number | undefined): string {
  if (deg === undefined || !Number.isFinite(deg)) return "";
  return COMPASS_16[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16]!;
}

export function describeWindKmh(kmh: number, dir: string): string {
  const rounded = Math.round(kmh);
  if (rounded < 8) return "Calm";
  return dir ? `${rounded} km/h ${dir}` : `${rounded} km/h`;
}

export function pickWeatherIcon(
  rainMm: number,
  cloudPct: number | null,
  isNight = false,
): WeatherIconKind {
  if (rainMm >= 4.0) return "heavy-rain";
  if (rainMm >= 0.4) return "light-rain";
  if (cloudPct !== null && Number.isFinite(cloudPct)) {
    if (cloudPct >= 70) return "cloud";
    if (cloudPct >= 25) return isNight ? "partly-cloudy-night" : "partly-cloudy";
  }
  return isNight ? "moon" : "sun";
}

/**
 * Finds the timeline sample closest to `nowMs` so the Forecast Hero card always reflects
 * current conditions even if the user scrubbed the Map to a future day.
 */
export function findNowSample(
  samples: readonly PointTimelineSample[],
  issuedAtMs: number,
  region: RegionSlug = "nz",
  nowMs: number = Date.now(),
): {
  readonly sample: PointTimelineSample;
  readonly rain6HrMm: number;
  readonly isNight: boolean;
} | null {
  if (samples.length === 0) return null;
  const nowHour = (nowMs - issuedAtMs) / 3600_000;
  let bestIdx = 0;
  let bestDist = Infinity;
  for (let i = 0; i < samples.length; i++) {
    const d = Math.abs(samples[i]!.hour - nowHour);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  const curr = samples[bestIdx]!;
  const prev = bestIdx > 0 ? samples[bestIdx - 1]! : null;
  const currRain = Number.isFinite(curr.rain3HrMm) ? curr.rain3HrMm : 0;
  const prevRain =
    prev && curr.hour - prev.hour <= 3.1 && Number.isFinite(prev.rain3HrMm) ? prev.rain3HrMm : 0;
  const lp = localDateParts(issuedAtMs + curr.hour * 3600_000, regionTimeZone(region));
  const isNight = lp.hour < 6 || lp.hour >= 20;
  return {
    sample: curr,
    rain6HrMm: Number((currRain + prevRain).toFixed(1)),
    isNight,
  };
}

function localDateParts(ms: number, timeZone: string): {
  dateKey: string;
  hour: number;
  weekday: string;
  day: string;
  month: string;
} {
  const parts = new Intl.DateTimeFormat("en-NZ", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    hour12: false,
  }).formatToParts(new Date(ms));

  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const year = get("year");
  const monthNum = get("month");
  const day = get("day");
  const rawHour = Number.parseInt(get("hour"), 10);
  const hour = rawHour === 24 ? 0 : rawHour;
  const monthShort = new Intl.DateTimeFormat("en-NZ", {
    timeZone,
    month: "short",
  }).format(new Date(ms));

  return {
    dateKey: `${year}-${monthNum}-${day}`,
    hour,
    weekday: get("weekday"),
    day: String(Number.parseInt(day, 10)),
    month: monthShort,
  };
}

function classifyDayPart(localHour: number): DayPartKey {
  if (localHour >= 6 && localHour < 12) return "morning";
  if (localHour >= 12 && localHour < 18) return "afternoon";
  if (localHour >= 18) return "evening";
  return "overnight";
}

const PART_ORDER: readonly { key: DayPartKey; label: string }[] = [
  { key: "morning", label: "Morning" },
  { key: "afternoon", label: "Afternoon" },
  { key: "evening", label: "Evening" },
  { key: "overnight", label: "Overnight" },
];

function buildDaySummary(
  parts: readonly DayPartForecast[],
  totalRainMm: number,
  maxWindKmh: number,
): string {
  const wetParts = parts.filter((p) => p.rainMm >= 0.4);
  let skyText: string;

  if (totalRainMm >= 12) {
    skyText = "Heavy rain periods";
  } else if (wetParts.length >= 3) {
    skyText = "Rain or showers on and off";
  } else if (wetParts.length > 0) {
    const names = wetParts.map((p) => p.label.toLowerCase());
    if (wetParts.length === 1) {
      skyText =
        wetParts[0]!.rainMm >= 4
          ? `${wetParts[0]!.label} rain`
          : `Passing ${names[0]} showers`;
    } else {
      skyText = `${wetParts[0]!.label} & ${names[1]} showers`;
    }
  } else {
    const clouds = parts.map((p) => p.cloudPct).filter((c): c is number => c !== null);
    const avgCloud = clouds.length ? clouds.reduce((a, b) => a + b, 0) / clouds.length : 15;
    if (avgCloud < 25) skyText = "Mostly sunny & fine";
    else if (avgCloud < 65) skyText = "Partly cloudy & dry";
    else skyText = "Mostly cloudy, staying dry";
  }

  let windText = "";
  if (maxWindKmh >= 55) windText = ", gale winds";
  else if (maxWindKmh >= 37) windText = ", strong winds";
  else if (maxWindKmh >= 20) windText = ", breezy";
  else windText = ", light winds";

  return `${skyText}${windText}`;
}

/**
 * Aggregates 3-hourly point forecast samples into swipeable local-time daily forecast cards
 * (Morning / Afternoon / Evening / Overnight) for `nz`, `au-east`, or `au-west`.
 */
export function buildDailyForecastCards(
  samples: readonly PointTimelineSample[],
  issuedAtMs: number,
  region: RegionSlug = "nz",
  nowMs: number = Date.now(),
): DailyForecastCard[] {
  if (samples.length === 0) return [];
  const timeZone = regionTimeZone(region);
  const todayKey = localDateParts(nowMs, timeZone).dateKey;
  const tomorrowKey = localDateParts(nowMs + 24 * 3600_000, timeZone).dateKey;

  interface BucketItem {
    sample: PointTimelineSample;
    localHour: number;
  }

  const byDate = new Map<
    string,
    {
      subtitle: string;
      parts: Map<DayPartKey, BucketItem[]>;
      all: BucketItem[];
    }
  >();

  for (const sample of samples) {
    const validMs = issuedAtMs + sample.hour * 3600_000;
    const lp = localDateParts(validMs, timeZone);
    let day = byDate.get(lp.dateKey);
    if (!day) {
      day = {
        subtitle: `${lp.weekday} ${lp.day} ${lp.month}`,
        parts: new Map(),
        all: [],
      };
      byDate.set(lp.dateKey, day);
    }
    const partKey = classifyDayPart(lp.hour);
    const list = day.parts.get(partKey) ?? [];
    list.push({ sample, localHour: lp.hour });
    day.parts.set(partKey, list);
    day.all.push({ sample, localHour: lp.hour });
  }

  const cards: DailyForecastCard[] = [];

  for (const [dateKey, day] of byDate) {
    // Skip past days before today when forecast run is older than midnight
    if (dateKey < todayKey) continue;

    const builtParts: DayPartForecast[] = [];
    for (const { key, label } of PART_ORDER) {
      const items = day.parts.get(key);
      if (!items || items.length === 0) continue;

      const temps = items
        .map((x) => x.sample.tmp2mC)
        .filter((v): v is number => v !== undefined && Number.isFinite(v));
      const clouds = items
        .map((x) => x.sample.tcdcPct)
        .filter((v): v is number => v !== undefined && Number.isFinite(v));
      const rainMm = items.reduce(
        (sum, x) => sum + (Number.isFinite(x.sample.rain3HrMm) ? x.sample.rain3HrMm : 0),
        0,
      );
      let maxWindKt = 0;
      let maxWindDeg: number | undefined;
      for (const x of items) {
        if (Number.isFinite(x.sample.windKnots) && x.sample.windKnots >= maxWindKt) {
          maxWindKt = x.sample.windKnots;
          maxWindDeg = x.sample.windFromDeg;
        }
      }
      const windKmh = maxWindKt * KNOTS_TO_KMH;
      const windDir = compassFromDeg(maxWindDeg);
      const tempC =
        temps.length > 0
          ? Number((temps.reduce((a, b) => a + b, 0) / temps.length).toFixed(0))
          : null;
      const cloudPct =
        clouds.length > 0
          ? Math.round(clouds.reduce((a, b) => a + b, 0) / clouds.length)
          : null;

      builtParts.push({
        key,
        label,
        icon: pickWeatherIcon(rainMm, cloudPct, key === "overnight"),
        tempC,
        rainMm: Number(rainMm.toFixed(1)),
        windKmh: Math.round(windKmh),
        windDir,
        windText: describeWindKmh(windKmh, windDir),
        cloudPct,
        targetHour: items[0]!.sample.hour,
      });
    }

    if (builtParts.length === 0) continue;

    const allTemps = day.all
      .map((x) => x.sample.tmp2mC)
      .filter((v): v is number => v !== undefined && Number.isFinite(v));
    const highC = allTemps.length > 0 ? Math.round(Math.max(...allTemps)) : null;
    const lowC = allTemps.length > 0 ? Math.round(Math.min(...allTemps)) : null;
    const totalRainMm = Number(
      day.all
        .reduce((s, x) => s + (Number.isFinite(x.sample.rain3HrMm) ? x.sample.rain3HrMm : 0), 0)
        .toFixed(1),
    );
    const maxWindKmh = Math.round(
      Math.max(
        0,
        ...day.all.map((x) =>
          Number.isFinite(x.sample.windKnots) ? x.sample.windKnots * KNOTS_TO_KMH : 0,
        ),
      ),
    );

    const allClouds = day.all
      .map((x) => x.sample.tcdcPct)
      .filter((v): v is number => v !== undefined && Number.isFinite(v));
    const avgCloud =
      allClouds.length > 0
        ? Math.round(allClouds.reduce((a, b) => a + b, 0) / allClouds.length)
        : null;

    // Pick midday sample (closest to 12:00 local) as the Map jump hour
    let mapJumpHour = day.all[0]!.sample.hour;
    let bestMiddayDist = Infinity;
    for (const item of day.all) {
      const dist = Math.abs(item.localHour - 12);
      if (dist < bestMiddayDist) {
        bestMiddayDist = dist;
        mapJumpHour = item.sample.hour;
      }
    }

    const title =
      dateKey === todayKey ? "Today" : dateKey === tomorrowKey ? "Tomorrow" : day.subtitle;
    const dayIndex = cards.length;
    const shortLabel =
      dateKey === todayKey
        ? "Today"
        : day.subtitle.split(" ").slice(0, 2).join(" ");

    cards.push({
      dateKey,
      dayIndex,
      shortLabel,
      title,
      subtitle: day.subtitle,
      isExtended: dayIndex >= 5,
      icon: pickWeatherIcon(totalRainMm, avgCloud),
      highC,
      lowC,
      totalRainMm,
      maxWindKmh,
      summary: buildDaySummary(builtParts, totalRainMm, maxWindKmh),
      parts: builtParts,
      mapJumpHour,
    });
  }

  return cards;
}
