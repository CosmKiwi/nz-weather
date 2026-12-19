export interface IdxEntry {
  readonly recordNumber: number;
  readonly byteStart: number;
  /** Inclusive byte end, or undefined if this is the final record in the file. */
  readonly byteEnd: number | undefined;
  readonly refTime: string;
  readonly variable: string;
  readonly level: string;
  readonly forecastInfo: string;
  readonly rawLine: string;
}

/**
 * Parses a NOAA GFS `.idx` sidecar file into byte-range entries.
 * Format: `recNum:byteOffset:d=YYYYMMDDHH:VAR:LEVEL:FORECAST_INFO:`
 */
export function parseGfsIdx(text: string): IdxEntry[] {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const parsed: Array<Omit<IdxEntry, "byteEnd">> = [];
  for (const line of lines) {
    const parts = line.split(":");
    if (parts.length < 6) continue;
    const recordNumber = Number.parseInt(parts[0]!, 10);
    const byteStart = Number.parseInt(parts[1]!, 10);
    if (!Number.isFinite(recordNumber) || !Number.isFinite(byteStart)) continue;
    parsed.push({
      recordNumber,
      byteStart,
      refTime: parts[2] ?? "",
      variable: parts[3] ?? "",
      level: parts[4] ?? "",
      forecastInfo: parts.slice(5).join(":").replace(/:+$/, ""),
      rawLine: line,
    });
  }

  return parsed.map((entry, idx) => {
    const next = parsed[idx + 1];
    return {
      ...entry,
      byteEnd: next ? next.byteStart - 1 : undefined,
    };
  });
}

export interface TargetVarSelection {
  readonly prmsl: IdxEntry | undefined;
  readonly u10: IdxEntry | undefined;
  readonly v10: IdxEntry | undefined;
  /** All APCP:surface entries (some forecast hours may carry more than one interval). */
  readonly apcpAll: readonly IdxEntry[];
}

export function selectWeatherTargets(entries: readonly IdxEntry[]): TargetVarSelection {
  let prmsl: IdxEntry | undefined;
  let u10: IdxEntry | undefined;
  let v10: IdxEntry | undefined;
  const apcpAll: IdxEntry[] = [];

  for (const e of entries) {
    if (e.variable === "PRMSL" && e.level === "mean sea level") {
      prmsl ??= e;
    } else if (e.variable === "UGRD" && e.level === "10 m above ground") {
      u10 ??= e;
    } else if (e.variable === "VGRD" && e.level === "10 m above ground") {
      v10 ??= e;
    } else if (e.variable === "APCP" && e.level === "surface") {
      apcpAll.push(e);
    }
  }

  return { prmsl, u10, v10, apcpAll };
}

/**
 * Picks the 3-hr or 6-hr resetting APCP bucket from NOAA's `.idx` entries
 * (excluding the 0-N run-total accumulation record).
 */
export function selectShortIntervalApcp(
  apcpAll: readonly IdxEntry[],
  forecastHour: number,
): IdxEntry | undefined {
  if (forecastHour === 0 || apcpAll.length === 0) return undefined;
  let best: { entry: IdxEntry; span: number } | undefined;
  for (const entry of apcpAll) {
    const m = entry.forecastInfo.match(/(\d+)-(\d+)\s+hour\s+acc/i);
    if (!m) continue;
    const start = Number.parseInt(m[1]!, 10);
    const end = Number.parseInt(m[2]!, 10);
    const span = end - start;
    if (end === forecastHour && (span === 3 || span === 6)) {
      if (!best || span < best.span) {
        best = { entry, span };
      }
    }
  }
  return best?.entry ?? apcpAll[0];
}
