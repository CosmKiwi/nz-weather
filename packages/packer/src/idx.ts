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
