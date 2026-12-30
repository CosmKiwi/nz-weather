export type VariableName = "prmsl" | "u10" | "v10" | "apcp" | "tmp2m" | "tcdc";

export type VariableDType = "int16" | "uint16" | "uint8";

export type RegionSlug = "nz" | "au-east" | "au-west" | "sw-pacific" | "oceania";

export interface VariableSpec {
  readonly name: VariableName;
  readonly dtype: VariableDType;
  readonly scale: number;
  readonly unit: string;
  readonly missing: number;
}

export interface GridSpec {
  readonly width: number;
  readonly height: number;
  readonly lonMin: number;
  readonly latMin: number;
  readonly dx: number;
  readonly dy: number;
  readonly rowOrder: "south-to-north";
  readonly crs: "EPSG:4326";
}

export interface RegionProfile {
  readonly id: string;
  readonly slug: RegionSlug;
  readonly name: string;
  readonly grid: GridSpec;
  readonly longitudeTransform: string;
}

export interface SourceProvenance {
  readonly model: string;
  readonly provider: string;
  readonly bucket: string;
  readonly license: string;
  readonly resolutionDeg: number;
  readonly disclaimer: string;
}

export interface ProcessingProvenance {
  readonly packerVersion: string;
  readonly sourceFormat: "GRIB2";
  readonly rowOrderTransform: "north-to-south-to-south-to-north";
  readonly longitudeTransform: string;
  readonly precipitationNormalization: "3-hour-incremental";
  readonly sourceObjectPrefix: string;
}

export interface FrameEntry {
  readonly hour: number;
  readonly validAt: string;
  readonly path: string;
  readonly sourceObjectKey: string;
  /** Uncompressed CWX1 binary length in bytes. */
  readonly bytes: number;
  /** Lowercase hex SHA-256 of the uncompressed CWX1 binary. */
  readonly sha256: string;
  /** Compressed wire transfer size in bytes (when served with contentEncoding). */
  readonly wireBytes?: number;
  /** HTTP Content-Encoding header value (e.g. "br"). */
  readonly contentEncoding?: "br" | "gzip" | "identity";
}

export interface BundleEntry {
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly wireBytes?: number;
  readonly contentEncoding?: "br" | "gzip" | "identity";
  readonly hours: readonly number[];
}

export interface WeatherManifest {
  readonly schemaVersion: "1.0";
  readonly region: string;
  readonly source: SourceProvenance;
  readonly processing: ProcessingProvenance;
  readonly runId: string;
  /** Model cycle initialization timestamp (ISO-8601 UTC). */
  readonly issuedAt: string;
  /** Wall-clock UTC timestamp when manifest was last updated. */
  readonly updatedAt: string;
  /** Operational freshness deadline (issuedAt + 12h, ISO-8601 UTC). */
  readonly expiresAt: string;
  readonly cadenceHours: number;
  readonly precipBucketHours: number;
  readonly grid: GridSpec;
  readonly variables: readonly VariableSpec[];
  readonly artifactPrefix: string;
  readonly frames: readonly FrameEntry[];
  readonly bundle: BundleEntry | null;
  /** Optional relative path to area-weighted catchment forecast sidecar (e.g. `20261229T00Z/catchments.json`). */
  readonly catchmentsUrl?: string;
}

export type CatchmentGroup = "hydro" | "river";

export interface CatchmentTotalsMm {
  readonly h24: number;
  readonly h72: number;
  readonly h120: number;
  readonly h240: number;
}

/** Catchment rainwater volume in million cubic metres (Mm³ = mm × km² × 0.001). */
export interface CatchmentVolumesMm3 {
  readonly h24: number;
  readonly h72: number;
  readonly h120: number;
  readonly h240: number;
}

export interface CatchmentForecast {
  readonly id: string;
  /** Parent catchment ID for nested sub-basins (e.g. `pukaki -> benmore -> waitaki`), or `null` for top-level basins. */
  readonly parentId?: string | null;
  readonly name: string;
  readonly region: string;
  readonly group: CatchmentGroup;
  /** Inclusive total upstream contributing catchment area (km²). */
  readonly areaKm2: number;
  /** Exclusive / incremental residual area (km²) excluding direct nested child catchments (`areaKm2 - Σ child.areaKm2`). */
  readonly exclusiveAreaKm2?: number;
  readonly centroid: readonly [number, number]; // [lat, lon]
  readonly cellCount: number;
  readonly totalsMm: CatchmentTotalsMm;
  /** Inclusive rainwater volume (Mm³) over the full upstream basin. */
  readonly volumesMm3?: CatchmentVolumesMm3;
  /** Exclusive / incremental rainwater volume (Mm³) additive across the entire watershed tree without double-counting. */
  readonly exclusiveVolumesMm3?: CatchmentVolumesMm3;
  readonly peak3hMm: number;
  readonly peak3hHour: number;
  readonly meanTemp24hC: number | null;
  /** 3-hourly area-weighted precipitation (mm) aligned with `hours[]`, rounded to 0.1 mm. */
  readonly precipMm: readonly number[];
  /** 3-hourly area-weighted 2-m temperature (°C) aligned with `hours[]`, rounded to 0.1 °C. */
  readonly tmp2mC: readonly (number | null)[];
  /** 3-hourly area-weighted total cloud cover (0–100%) aligned with `hours[]`. */
  readonly tcdcPct?: readonly (number | null)[];
}

export interface CatchmentsPayload {
  readonly schemaVersion: 1;
  readonly runId: string;
  readonly issuedAt: string;
  readonly region: "nz";
  readonly generatedAt: string;
  readonly model: string;
  readonly disclaimer: string;
  /** Forecast step hours aligned with each catchment's `precipMm[]` / `tmp2mC[]` (e.g. f003..f240). */
  readonly hours: readonly number[];
  readonly catchments: readonly CatchmentForecast[];
}

export interface CWX1Header {
  readonly magic: "CWX1";
  readonly version: number;
  readonly flags: number;
  readonly width: number;
  readonly height: number;
  readonly forecastHour: number;
  readonly varCount: number;
  readonly validEpochSec: bigint;
}

export interface DecodedWeatherFrame {
  readonly header: CWX1Header;
  readonly prmsl: Float32Array;
  readonly u10: Float32Array;
  readonly v10: Float32Array;
  readonly apcp: Float32Array;
  /** Optional 2-m air temperature plane (°C), present in 6-variable CWX1 frames. */
  readonly tmp2m?: Float32Array;
  /** Optional total cloud cover plane (0–100%), present in 6-variable CWX1 frames. */
  readonly tcdc?: Float32Array;
}
