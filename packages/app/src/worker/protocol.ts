import type { WeatherManifest } from "@cosmkiwi/nz-weather";
import type { PointTimelineSample } from "../time/spells.ts";

export interface PinCoord {
  readonly lon: number;
  readonly lat: number;
}

export interface PinSample {
  readonly prmslHpa: number;
  readonly u10Ms: number;
  readonly v10Ms: number;
  readonly rain6HrMm: number;
  /** 2-m air temperature in °C (`NaN` on 4-plane v0.1 frames). */
  readonly tmp2mC: number;
  /** Total cloud cover 0–100% (`NaN` on 4-plane v0.1 frames). */
  readonly tcdcPct: number;
}

export interface IsolinePayload {
  readonly levelValues: Float32Array;
  readonly lineOffsets: Uint32Array;
  readonly vertices: Float32Array;
}

export interface RainBandPayload {
  readonly bandIndices: Uint32Array;
  readonly bandMin: Float32Array;
  readonly bandMax: Float32Array;
  readonly ringOffsets: Uint32Array;
  readonly vertices: Float32Array;
}

export interface WindBarbPayload {
  /** Flat [lon, lat, uMs, vMs, ...] */
  readonly data: Float32Array;
  readonly count: number;
}

/** Stride in floats per sampled place: `[placeIdx, prmslHpa, u10Ms, v10Ms, rain6HrMm, tmp2mC, tcdcPct]`. */
export const PLACE_SAMPLE_STRIDE = 7;

export interface PlaceSamplesPayload {
  /** Flat `[placeIdx, prmslHpa, u10Ms, v10Ms, rain6HrMm, tmp2mC, tcdcPct, ...]` */
  readonly data: Float32Array;
  readonly count: number;
}

export interface PressureCenter {
  readonly kind: "H" | "L";
  readonly lon: number;
  readonly lat: number;
  readonly hpa: number;
}

export interface WorkerTelemetry {
  readonly lerpMs: number;
  readonly isoMs: number;
  readonly bandsMs: number;
  readonly windMs: number;
  readonly totalWasmMs: number;
  readonly isoVertices: number;
  readonly bandVertices: number;
}

export type WorkerRequest =
  | {
      readonly type: "init";
      readonly sessionId: number;
      readonly manifest: WeatherManifest;
      readonly trace?: boolean;
    }
  | {
      readonly type: "loadFrame";
      readonly sessionId: number;
      readonly hour: number;
      readonly buffer: ArrayBuffer;
    }
  | {
      readonly type: "sampleTimeline";
      readonly sessionId: number;
      readonly pin: PinCoord;
    }
  | {
      readonly type: "compute";
      readonly sessionId: number;
      readonly requestId: number;
      readonly hourFloat: number;
      readonly showIsobars: boolean;
      readonly showRain: boolean;
      readonly showWind: boolean;
      readonly showPlaces?: boolean;
      readonly windStride: number;
      readonly pin: PinCoord | null;
    };

export type WorkerResponse =
  | {
      readonly type: "ready";
      readonly sessionId: number;
      readonly spatialCoreVersion: string;
    }
  | {
      readonly type: "frameLoaded";
      readonly sessionId: number;
      readonly hour: number;
    }
  | {
      readonly type: "timelineSampled";
      readonly sessionId: number;
      readonly samples: readonly PointTimelineSample[];
    }
  | {
      readonly type: "computeSkipped";
      readonly sessionId: number;
      readonly requestId: number;
      readonly reason: "no_frames" | "stale_session";
    }
  | {
      readonly type: "computed";
      readonly sessionId: number;
      readonly requestId: number;
      readonly hourFloat: number;
      readonly isolines: IsolinePayload | null;
      readonly rainBands: RainBandPayload | null;
      readonly windBarbs: WindBarbPayload | null;
      readonly centers: readonly PressureCenter[];
      readonly pinSample: PinSample | null;
      readonly placeSamples: PlaceSamplesPayload | null;
      readonly telemetry: WorkerTelemetry;
    }
  | {
      readonly type: "error";
      readonly sessionId: number;
      readonly requestId?: number;
      readonly message: string;
    };
