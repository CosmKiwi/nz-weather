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
