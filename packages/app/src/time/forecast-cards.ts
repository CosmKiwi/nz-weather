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
  readonly windFromDeg: number | null;
  readonly windText: string;
  readonly cloudPct: number | null;
  readonly targetHour: number;
}

export interface HourlyTempPoint {
  /** Local hour of day in `[0, 24)` (e.g. 1, 4, 7, 10, 13, 16, 19, 22). */
  readonly hourOfDay: number;
  readonly tempC: number;
  readonly forecastHour: number;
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
  /** Sorted 24-hour local temperature points (`0..24`) for the interactive day ribbon. */
  readonly hourlyTemps: readonly HourlyTempPoint[];
  /** Local sunrise hour in `[0, 24)` (e.g. `5.75` = 05:45), or `null` if polar. */
  readonly sunriseHour: number | null;
  /** Local sunset hour in `[0, 24)` (e.g. `20.9` = 20:54), or `null` if polar. */
  readonly sunsetHour: number | null;
  readonly sunriseLabel: string | null;
  readonly sunsetLabel: string | null;
  /** Representative forecast hour (local midday or nearest available) for `View on Map ->`. */
  readonly mapJumpHour: number;
}

/**
 * Pure-TS NOAA astronomical sunrise/sunset calculator (zero dependencies, accurate to ~1-2 min).
 * Returns local wall-clock hours in `[0, 24)` for the given `YYYY-MM-DD`, `(lat, lon)`, and IANA timezone.
 */
export function computeSunTimes(
  dateKey: string,
  lat: number,
  lon: number,
  timeZone: string,
): {
  readonly sunriseHour: number | null;
  readonly sunsetHour: number | null;
  readonly sunriseLabel: string | null;
  readonly sunsetLabel: string | null;
} {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!m || !Number.isFinite(lat) || !Number.isFinite(lon)) {
    return { sunriseHour: null, sunsetHour: null, sunriseLabel: null, sunsetLabel: null };
  }
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const normLon = lon > 180 ? lon - 360 : lon;

  // Day of year (1..366)
  const utcNoonMs = Date.UTC(year, month - 1, day, 12, 0, 0);
  const startOfYearMs = Date.UTC(year, 0, 0, 0, 0, 0);
  const doy = Math.floor((utcNoonMs - startOfYearMs) / 86_400_000);

  // Fractional year gamma (radians) at solar noon
  const gamma = ((2 * Math.PI) / 365) * (doy - 1);
  const eqtime =
    229.18 *
    (0.000075 +
      0.001868 * Math.cos(gamma) -
      0.032077 * Math.sin(gamma) -
      0.014615 * Math.cos(2 * gamma) -
      0.040849 * Math.sin(2 * gamma));
  const decl =
    0.006918 -
    0.399912 * Math.cos(gamma) +
    0.070257 * Math.sin(gamma) -
    0.006758 * Math.cos(2 * gamma) +
    0.000907 * Math.sin(2 * gamma) -
    0.002697 * Math.cos(3 * gamma) +
    0.00148 * Math.sin(3 * gamma);

  const latRad = (lat * Math.PI) / 180;
  const zenithRad = (90.833 * Math.PI) / 180;
  const cosHa =
    Math.cos(zenithRad) / (Math.cos(latRad) * Math.cos(decl)) - Math.tan(latRad) * Math.tan(decl);
  if (cosHa < -1 || cosHa > 1) {
    return { sunriseHour: null, sunsetHour: null, sunriseLabel: null, sunsetLabel: null };
  }
  const haDeg = (Math.acos(cosHa) * 180) / Math.PI;

  // Sunrise & sunset in UTC minutes from 00:00 UTC of dateKey
  const sunriseUtcMin = 720 - 4 * (normLon + haDeg) - eqtime;
  const sunsetUtcMin = 720 - 4 * (normLon - haDeg) - eqtime;

  // Compute local timezone offset (minutes east of UTC) at local midday
  const utcMidMs = Date.UTC(year, month - 1, day, 0, 0, 0);
  const offsetParts = new Intl.DateTimeFormat("en-NZ", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date(utcMidMs));
  const gp = (t: string) => Number(offsetParts.find((p) => p.type === t)?.value ?? "0");
  const localH = gp("hour") === 24 ? 0 : gp("hour");
  const localAsUtcMs = Date.UTC(gp("year"), gp("month") - 1, gp("day"), localH, gp("minute"), 0);
  const tzOffsetMin = Math.round((localAsUtcMs - utcMidMs) / 60_000);

  const wrapHour = (mins: number) => (((mins + tzOffsetMin) % 1440) + 1440) % 1440 / 60;
  const fmtHour = (h: number) => {
    const total = Math.round(h * 60) % 1440;
    return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
  };

  const sunriseHour = wrapHour(sunriseUtcMin);
  const sunsetHour = wrapHour(sunsetUtcMin);
  return {
    sunriseHour,
    sunsetHour,
    sunriseLabel: fmtHour(sunriseHour),
    sunsetLabel: fmtHour(sunsetHour),
  };
}

/**
 * Linearly interpolates temperature at an arbitrary local `hourOfDay` (`0..24`)
 * across a day's sorted `hourlyTemps` points.
 */
export function interpolateHourlyTemp(
  points: readonly HourlyTempPoint[],
  hourOfDay: number,
): { readonly hourOfDay: number; readonly tempC: number; readonly forecastHour: number } | null {
  if (points.length === 0) return null;
  const first = points[0]!;
  const last = points[points.length - 1]!;
  if (hourOfDay <= first.hourOfDay) return first;
  if (hourOfDay >= last.hourOfDay) return last;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i]!;
    const b = points[i + 1]!;
    if (hourOfDay >= a.hourOfDay && hourOfDay <= b.hourOfDay) {
      const span = b.hourOfDay - a.hourOfDay;
      const t = span > 0 ? (hourOfDay - a.hourOfDay) / span : 0;
      return {
        hourOfDay,
        tempC: a.tempC + (b.tempC - a.tempC) * t,
        forecastHour: a.forecastHour + (b.forecastHour - a.forecastHour) * t,
      };
    }
  }
  return last;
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

  let windText: string;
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
  pinLat?: number,
  pinLon?: number,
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
        windFromDeg:
          maxWindDeg !== undefined && Number.isFinite(maxWindDeg) ? Math.round(maxWindDeg) : null,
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

    const rawHourly: HourlyTempPoint[] = day.all
      .filter((x) => x.sample.tmp2mC !== undefined && Number.isFinite(x.sample.tmp2mC))
      .map((x) => ({
        hourOfDay: x.localHour,
        tempC: x.sample.tmp2mC!,
        forecastHour: x.sample.hour,
      }))
      .sort((a, b) => a.hourOfDay - b.hourOfDay);

    // Anchor 00:00 and 24:00 so the temperature ribbon spans the full 24h overnight-to-overnight
    const hourlyTemps: HourlyTempPoint[] = [...rawHourly];
    if (hourlyTemps.length > 0) {
      const firstPt = hourlyTemps[0]!;
      const lastPt = hourlyTemps[hourlyTemps.length - 1]!;
      if (firstPt.hourOfDay > 0) {
        hourlyTemps.unshift({
          hourOfDay: 0,
          tempC: firstPt.tempC,
          forecastHour: Math.max(0, firstPt.forecastHour - firstPt.hourOfDay),
        });
      }
      if (lastPt.hourOfDay < 24) {
        hourlyTemps.push({
          hourOfDay: 24,
          tempC: lastPt.tempC,
          forecastHour: lastPt.forecastHour + (24 - lastPt.hourOfDay),
        });
      }
    }

    const sun =
      pinLat !== undefined && pinLon !== undefined
        ? computeSunTimes(dateKey, pinLat, pinLon, timeZone)
        : { sunriseHour: null, sunsetHour: null, sunriseLabel: null, sunsetLabel: null };

    // Align the day icon's rain threshold with the 6-hour period icons and buildDaySummary:
    // trace drizzle spread across 4 periods (e.g. 0.2 + 0.1 + 0 + 0.2 = 0.5 mm) shouldn't
    // display a rain icon when every period is dry/cloudy.
    const maxPartRainMm = Math.max(0, ...builtParts.map((p) => p.rainMm));
    const dayIconRainMm = totalRainMm >= 12 ? Math.max(maxPartRainMm, 4.0) : maxPartRainMm;

    cards.push({
      dateKey,
      dayIndex,
      shortLabel,
      title,
      subtitle: day.subtitle,
      isExtended: dayIndex >= 5,
      icon: pickWeatherIcon(dayIconRainMm, avgCloud),
      highC,
      lowC,
      totalRainMm,
      maxWindKmh,
      summary: buildDaySummary(builtParts, totalRainMm, maxWindKmh),
      parts: builtParts,
      hourlyTemps,
      sunriseHour: sun.sunriseHour,
      sunsetHour: sun.sunsetHour,
      sunriseLabel: sun.sunriseLabel,
      sunsetLabel: sun.sunsetLabel,
      mapJumpHour,
    });
  }

  return cards;
}
