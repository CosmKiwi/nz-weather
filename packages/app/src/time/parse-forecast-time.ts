export interface ForecastWindow {
  readonly issuedAtMs: number;
  readonly minHour: number;
  readonly maxHour: number;
  readonly totalMaxHour: number;
  readonly nowMs?: number;
}

export type ParsedForecastTime =
  | {
      readonly status: "ok";
      readonly hourFloat: number;
      readonly validMs: number;
      readonly formattedNz: string;
      readonly clamped?: "min" | "max";
    }
  | {
      readonly status: "streaming";
      readonly targetHour: number;
      readonly validMs: number;
      readonly formattedNz: string;
      readonly message: string;
    }
  | {
      readonly status: "out_of_range";
      readonly validMs: number;
      readonly formattedNz: string;
      readonly message: string;
    }
  | {
      readonly status: "invalid";
      readonly message: string;
    };

const NZ_TZ = "Pacific/Auckland";

const nzFullFormatter = new Intl.DateTimeFormat("en-NZ", {
  timeZone: NZ_TZ,
  weekday: "short",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
  timeZoneName: "short",
});

const nzShortDateFormatter = new Intl.DateTimeFormat("en-NZ", {
  timeZone: NZ_TZ,
  day: "numeric",
  month: "short",
});

const nzPartsFormatter = new Intl.DateTimeFormat("en-NZ", {
  timeZone: NZ_TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  weekday: "short",
  hourCycle: "h23",
});

interface NzWallParts {
  readonly year: number;
  readonly month: number; // 1..12
  readonly day: number; // 1..31
  readonly hour: number; // 0..23
  readonly minute: number; // 0..59
  readonly weekday: number; // 0=Sun..6=Sat
}

const WEEKDAY_MAP: Record<string, number> = {
  sun: 0,
  sunday: 0,
  mon: 1,
  monday: 1,
  tue: 2,
  tues: 2,
  tuesday: 2,
  wed: 3,
  weds: 3,
  wednesday: 3,
  thu: 4,
  thur: 4,
  thurs: 4,
  thursday: 4,
  fri: 5,
  friday: 5,
  sat: 6,
  saturday: 6,
};

const MONTH_MAP: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

const TIME_WORD_MAP: Record<string, { hour: number; minute: number }> = {
  dawn: { hour: 6, minute: 0 },
  morning: { hour: 9, minute: 0 },
  noon: { hour: 12, minute: 0 },
  midday: { hour: 12, minute: 0 },
  afternoon: { hour: 15, minute: 0 },
  evening: { hour: 18, minute: 0 },
  night: { hour: 21, minute: 0 },
  midnight: { hour: 0, minute: 0 },
};

export function formatNzTime(utcMs: number): string {
  return nzFullFormatter.format(new Date(utcMs));
}

export function utcMsToNzParts(utcMs: number): NzWallParts {
  const parts = nzPartsFormatter.formatToParts(new Date(utcMs));
  let year = 1970;
  let month = 1;
  let day = 1;
  let hour = 0;
  let minute = 0;
  let weekday = 0;

  for (const p of parts) {
    if (p.type === "year") year = Number.parseInt(p.value, 10);
    else if (p.type === "month") month = Number.parseInt(p.value, 10);
    else if (p.type === "day") day = Number.parseInt(p.value, 10);
    else if (p.type === "hour") hour = Number.parseInt(p.value, 10) % 24;
    else if (p.type === "minute") minute = Number.parseInt(p.value, 10);
    else if (p.type === "weekday") {
      weekday = WEEKDAY_MAP[p.value.toLowerCase().slice(0, 3)] ?? 0;
    }
  }
  return { year, month, day, hour, minute, weekday };
}

/**
 * DST-safe Pacific/Auckland wall-clock -> UTC epoch ms conversion using
 * 2-pass Intl.DateTimeFormat offset refinement (zero external deps).
 */
export function nzWallClockToUtcMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
): number {
  const targetWallAsUtc = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  // Initial guess: NZ is UTC+12/+13
  let guess = targetWallAsUtc - 13 * 3600 * 1000;
  for (let pass = 0; pass < 3; pass++) {
    const p = utcMsToNzParts(guess);
    const actualWallAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, 0, 0);
    const diff = targetWallAsUtc - actualWallAsUtc;
    if (diff === 0) break;
    guess += diff;
  }
  return guess;
}

function addCalendarDays(
  year: number,
  month: number,
  day: number,
  deltaDays: number,
): { year: number; month: number; day: number } {
  const dt = new Date(Date.UTC(year, month - 1, day + deltaDays));
  return {
    year: dt.getUTCFullYear(),
    month: dt.getUTCMonth() + 1,
    day: dt.getUTCDate(),
  };
}

function snapHour(h: number): number {
  return Math.round(h * 10) / 10;
}

export function getNowHourFloat(window: ForecastWindow): number {
  const nowMs = window.nowMs ?? Date.now();
  const raw = (nowMs - window.issuedAtMs) / 3600_000;
  const clamped = Math.min(window.maxHour, Math.max(window.minHour, raw));
  return snapHour(clamped);
}

function evaluateTargetUtcMs(
  validMs: number,
  window: ForecastWindow,
  allowClamp?: boolean,
): ParsedForecastTime {
  const rawHour = (validMs - window.issuedAtMs) / 3600_000;
  const snapped = snapHour(rawHour);
  const formattedNz = formatNzTime(validMs);

  if (snapped < window.minHour - 0.05) {
    if (allowClamp) {
      const clampedMs = window.issuedAtMs + window.minHour * 3600_000;
      return {
        status: "ok",
        hourFloat: snapHour(window.minHour),
        validMs: clampedMs,
        formattedNz: formatNzTime(clampedMs),
        clamped: "min",
      };
    }
    const startLbl = nzShortDateFormatter.format(
      new Date(window.issuedAtMs + window.minHour * 3600_000),
    );
    const endLbl = nzShortDateFormatter.format(
      new Date(window.issuedAtMs + window.totalMaxHour * 3600_000),
    );
    return {
      status: "out_of_range",
      validMs,
      formattedNz,
      message: `Outside forecast window (${startLbl} – ${endLbl})`,
    };
  }

  if (snapped > window.totalMaxHour + 0.05) {
    if (allowClamp) {
      const clampedMs = window.issuedAtMs + window.maxHour * 3600_000;
      return {
        status: "ok",
        hourFloat: snapHour(window.maxHour),
        validMs: clampedMs,
        formattedNz: formatNzTime(clampedMs),
        clamped: "max",
      };
    }
    const startLbl = nzShortDateFormatter.format(
      new Date(window.issuedAtMs + window.minHour * 3600_000),
    );
    const endLbl = nzShortDateFormatter.format(
      new Date(window.issuedAtMs + window.totalMaxHour * 3600_000),
    );
    return {
      status: "out_of_range",
      validMs,
      formattedNz,
      message: `Outside forecast window (${startLbl} – ${endLbl})`,
    };
  }

  if (snapped > window.maxHour + 0.05) {
    if (allowClamp) {
      const clampedMs = window.issuedAtMs + window.maxHour * 3600_000;
      return {
        status: "ok",
        hourFloat: snapHour(window.maxHour),
        validMs: clampedMs,
        formattedNz: formatNzTime(clampedMs),
        clamped: "max",
      };
    }
    const hTarget = `+${Math.round(snapped)}h`;
    const hLoaded = `+${Math.round(window.maxHour)}h`;
    return {
      status: "streaming",
      targetHour: snapped,
      validMs,
      formattedNz,
      message: `${hTarget} is still loading (loaded up to ${hLoaded})…`,
    };
  }

  const finalHour = Math.min(window.maxHour, Math.max(window.minHour, snapped));
  return {
    status: "ok",
    hourFloat: snapHour(finalHour),
    validMs: window.issuedAtMs + finalHour * 3600_000,
    formattedNz,
  };
}

interface ExtractedTime {
  readonly hour: number;
  readonly minute: number;
  readonly rest: string;
}

function extractTimeOfDay(raw: string): ExtractedTime | null {
  // 1. Named time-of-day words
  for (const [word, t] of Object.entries(TIME_WORD_MAP)) {
    const re = new RegExp(`(?:^|\\s)(?:at\\s+)?${word}(?:$|\\s)`, "i");
    if (re.test(raw)) {
      return { hour: t.hour, minute: t.minute, rest: raw.replace(re, " ").trim() };
    }
  }

  // 2. 12-hour clock: 6pm, 6:30pm, 9 am, 12:15am
  const ampmRe = /(?:^|\s)(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)(?:$|\s)/i;
  const ampmMatch = raw.match(ampmRe);
  if (ampmMatch) {
    let h = Number.parseInt(ampmMatch[1]!, 10);
    const m = ampmMatch[2] ? Number.parseInt(ampmMatch[2], 10) : 0;
    const meridiem = ampmMatch[3]!.toLowerCase();
    if (h >= 1 && h <= 12 && m >= 0 && m <= 59) {
      if (meridiem === "am") h = h === 12 ? 0 : h;
      else h = h === 12 ? 12 : h + 12;
      return { hour: h, minute: m, rest: raw.replace(ampmRe, " ").trim() };
    }
  }

  // 3. 24-hour colon clock: 18:00, 09:30
  const hhmmColonRe = /(?:^|\s)(?:at\s+)?(\d{1,2}):(\d{2})(?:$|\s)/;
  const colonMatch = raw.match(hhmmColonRe);
  if (colonMatch) {
    const h = Number.parseInt(colonMatch[1]!, 10);
    const m = Number.parseInt(colonMatch[2]!, 10);
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) {
      return { hour: h, minute: m, rest: raw.replace(hhmmColonRe, " ").trim() };
    }
  }

  // 4. Compact 4-digit 24-hour military clock: 1800, 0930 (avoid matching 4-digit years 2020..2099)
  const milRe = /(?:^|\s)(?:at\s+)?([01]\d|2[0-3])([0-5]\d)(?:$|\s)/;
  const milMatch = raw.match(milRe);
  if (milMatch) {
    const num = Number.parseInt(milMatch[1]! + milMatch[2]!, 10);
    if (num < 1900 || num > 2100) {
      const h = Number.parseInt(milMatch[1]!, 10);
      const m = Number.parseInt(milMatch[2]!, 10);
      return { hour: h, minute: m, rest: raw.replace(milRe, " ").trim() };
    }
  }

  return null;
}

export function parseForecastTime(input: string, window: ForecastWindow): ParsedForecastTime {
  const cleaned = input.trim().replace(/,/g, " ").replace(/\s+/g, " ");
  if (!cleaned) {
    return { status: "invalid", message: "Type a time, e.g. tomorrow 6pm, Sat morning, +24h" };
  }

  const lower = cleaned.toLowerCase();
  const nowMs = window.nowMs ?? Date.now();
  const nowNz = utcMsToNzParts(nowMs);
  const windowStartMs = window.issuedAtMs + window.minHour * 3600_000;
  const anchorMs = Math.max(nowMs, windowStartMs);
  const anchorNz = utcMsToNzParts(anchorMs);

  // 1. Quick keywords
  if (lower === "now") {
    return evaluateTargetUtcMs(nowMs, window, true);
  }
  if (lower === "start" || lower === "init") {
    return evaluateTargetUtcMs(window.issuedAtMs + window.minHour * 3600_000, window);
  }
  if (lower === "end") {
    return evaluateTargetUtcMs(window.issuedAtMs + window.maxHour * 3600_000, window);
  }

  // 2. Forecast hour offsets: +12h, +36, h24, h024, 24h, f024 (meteorology alias)
  const offsetHourMatch = lower.match(/^(?:(?:\+|h|f)(\d+(?:\.\d+)?)h?|(\d+(?:\.\d+)?)h)$/);
  if (offsetHourMatch) {
    const h = Number.parseFloat(offsetHourMatch[1] ?? offsetHourMatch[2]!);
    return evaluateTargetUtcMs(window.issuedAtMs + h * 3600_000, window);
  }

  // "in 6h", "in 2 days" (relative to nowMs)
  const inMatch = lower.match(/^in\s+(\d+(?:\.\d+)?)\s*(h|hr|hrs|hour|hours|d|day|days)$/);
  if (inMatch) {
    const n = Number.parseFloat(inMatch[1]!);
    const unit = inMatch[2]!;
    const hours = unit.startsWith("d") ? n * 24 : n;
    return evaluateTargetUtcMs(nowMs + hours * 3600_000, window);
  }

  // Extract optional time-of-day first so date/day patterns compose cleanly
  const timePart = extractTimeOfDay(lower);
  const datePart = (timePart ? timePart.rest : lower).trim();

  // 3. NZ calendar day offset (0-based): "d0" = today (NZ), "d1" / "+1d" = tomorrow (NZ), "d2" = +2 NZ calendar days
  const dayNumMatch = datePart.match(/^(?:(?:d|day)\s*(\d{1,2})|\+(\d{1,2})d)$/);
  if (dayNumMatch) {
    const dayOffset = Number.parseInt(dayNumMatch[1] ?? dayNumMatch[2]!, 10);
    if (dayOffset >= 0 && dayOffset <= 30) {
      const targetCal = addCalendarDays(anchorNz.year, anchorNz.month, anchorNz.day, dayOffset);
      const h = timePart ? timePart.hour : dayOffset === 0 ? anchorNz.hour : 12;
      const m = timePart ? timePart.minute : dayOffset === 0 ? anchorNz.minute : 0;
      return evaluateTargetUtcMs(
        nzWallClockToUtcMs(targetCal.year, targetCal.month, targetCal.day, h, m),
        window,
      );
    }
  }

  // 4. Relative days: today, tonight, tomorrow/tmr/tmrw
  if (datePart === "today") {
    const h = timePart ? timePart.hour : nowNz.hour;
    const m = timePart ? timePart.minute : nowNz.minute;
    return evaluateTargetUtcMs(
      nzWallClockToUtcMs(nowNz.year, nowNz.month, nowNz.day, h, m),
      window,
    );
  }

  if (datePart === "tonight") {
    const h = timePart ? timePart.hour : 20;
    const m = timePart ? timePart.minute : 0;
    return evaluateTargetUtcMs(
      nzWallClockToUtcMs(nowNz.year, nowNz.month, nowNz.day, h, m),
      window,
    );
  }

  if (datePart === "tomorrow" || datePart === "tmr" || datePart === "tmrw") {
    const tmr = addCalendarDays(nowNz.year, nowNz.month, nowNz.day, 1);
    const h = timePart ? timePart.hour : 12;
    const m = timePart ? timePart.minute : 0;
    return evaluateTargetUtcMs(nzWallClockToUtcMs(tmr.year, tmr.month, tmr.day, h, m), window);
  }

  // 5. Weekdays (forward-anchored inside the forecast window): "sat", "sunday", "next tue"
  const weekdayMatch = datePart.match(/^(next\s+)?([a-z]+)$/);
  if (weekdayMatch && WEEKDAY_MAP[weekdayMatch[2]!] !== undefined) {
    const isNext = Boolean(weekdayMatch[1]);
    const targetDow = WEEKDAY_MAP[weekdayMatch[2]!]!;
    const h = timePart ? timePart.hour : 12;
    const m = timePart ? timePart.minute : 0;

    let deltaDays = (targetDow - anchorNz.weekday + 7) % 7;
    if (isNext && deltaDays === 0) deltaDays = 7;

    let candidateCal = addCalendarDays(anchorNz.year, anchorNz.month, anchorNz.day, deltaDays);
    let candidateMs = nzWallClockToUtcMs(candidateCal.year, candidateCal.month, candidateCal.day, h, m);

    // If same-day candidate is already in the past relative to anchorMs (and > 30m ago), advance 7 days
    if (candidateMs < anchorMs - 30 * 60_000) {
      candidateCal = addCalendarDays(candidateCal.year, candidateCal.month, candidateCal.day, 7);
      candidateMs = nzWallClockToUtcMs(candidateCal.year, candidateCal.month, candidateCal.day, h, m);
    }

    return evaluateTargetUtcMs(candidateMs, window);
  }

  // 6. ISO calendar date: YYYY-MM-DD
  const isoMatch = datePart.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (isoMatch) {
    const y = Number.parseInt(isoMatch[1]!, 10);
    const mo = Number.parseInt(isoMatch[2]!, 10);
    const d = Number.parseInt(isoMatch[3]!, 10);
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      const h = timePart ? timePart.hour : 12;
      const m = timePart ? timePart.minute : 0;
      return evaluateTargetUtcMs(nzWallClockToUtcMs(y, mo, d, h, m), window);
    }
  }

  // 7. NZ DD/MM or DD-MM (strictly DD/MM, never US MM/DD)
  const nzSlashMatch = datePart.match(/^(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?$/);
  if (nzSlashMatch) {
    const d = Number.parseInt(nzSlashMatch[1]!, 10);
    const mo = Number.parseInt(nzSlashMatch[2]!, 10);
    if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      let y = nzSlashMatch[3] ? Number.parseInt(nzSlashMatch[3], 10) : anchorNz.year;
      if (y < 100) y += 2000;
      const h = timePart ? timePart.hour : 12;
      const m = timePart ? timePart.minute : 0;
      let ms = nzWallClockToUtcMs(y, mo, d, h, m);
      // Handle Dec -> Jan year rollover when year omitted
      if (!nzSlashMatch[3] && ms < windowStartMs - 180 * 86400_000) {
        ms = nzWallClockToUtcMs(y + 1, mo, d, h, m);
      }
      return evaluateTargetUtcMs(ms, window);
    }
  }

  // 8. Named month dates: "25 Dec" or "Dec 25" (optional year)
  const dayMonthMatch = datePart.match(/^(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]+)(?:\s+(\d{4}))?$/);
  const monthDayMatch = datePart.match(/^([a-z]+)\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s+(\d{4}))?$/);
  const namedMatch = dayMonthMatch
    ? { d: Number.parseInt(dayMonthMatch[1]!, 10), mStr: dayMonthMatch[2]!, yStr: dayMonthMatch[3] }
    : monthDayMatch
      ? { d: Number.parseInt(monthDayMatch[2]!, 10), mStr: monthDayMatch[1]!, yStr: monthDayMatch[3] }
      : null;

  if (namedMatch && MONTH_MAP[namedMatch.mStr] !== undefined && namedMatch.d >= 1 && namedMatch.d <= 31) {
    const mo = MONTH_MAP[namedMatch.mStr]!;
    const y = namedMatch.yStr ? Number.parseInt(namedMatch.yStr, 10) : anchorNz.year;
    const h = timePart ? timePart.hour : 12;
    const m = timePart ? timePart.minute : 0;
    let ms = nzWallClockToUtcMs(y, mo, namedMatch.d, h, m);
    if (!namedMatch.yStr && ms < windowStartMs - 180 * 86400_000) {
      ms = nzWallClockToUtcMs(y + 1, mo, namedMatch.d, h, m);
    }
    return evaluateTargetUtcMs(ms, window);
  }

  // 9. Standalone time-of-day (e.g. "6pm", "morning", "18:00"): next occurrence in window
  if (timePart && datePart === "") {
    let candidateMs = nzWallClockToUtcMs(
      anchorNz.year,
      anchorNz.month,
      anchorNz.day,
      timePart.hour,
      timePart.minute,
    );
    if (candidateMs < anchorMs - 30 * 60_000) {
      const nextDay = addCalendarDays(anchorNz.year, anchorNz.month, anchorNz.day, 1);
      candidateMs = nzWallClockToUtcMs(
        nextDay.year,
        nextDay.month,
        nextDay.day,
        timePart.hour,
        timePart.minute,
      );
    }
    return evaluateTargetUtcMs(candidateMs, window);
  }

  return {
    status: "invalid",
    message: `Could not understand "${cleaned}" — try "tomorrow 6pm", "Sat morning", "25/12 9am", or "+24h"`,
  };
}
