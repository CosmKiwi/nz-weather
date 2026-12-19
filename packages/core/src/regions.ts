import type { RegionProfile, VariableSpec } from "./types.ts";

export const STANDARD_VARIABLES: readonly VariableSpec[] = [
  { name: "prmsl", dtype: "int16", scale: 0.1, unit: "hPa", missing: -32768 },
  { name: "u10", dtype: "int16", scale: 0.1, unit: "m/s", missing: -32768 },
  { name: "v10", dtype: "int16", scale: 0.1, unit: "m/s", missing: -32768 },
  { name: "apcp", dtype: "uint16", scale: 0.1, unit: "mm", missing: 65535 },
] as const;

export const NZ_REGION: RegionProfile = {
  id: "NZ",
  name: "New Zealand & Tasman Sea",
  grid: {
    width: 161, // 150.0°E .. 190.0°E (170.0°W) at 0.25°
    height: 97, // -52.0°S .. -28.0°S at 0.25°
    lonMin: 150.0,
    latMin: -52.0,
    dx: 0.25,
    dy: 0.25,
    rowOrder: "south-to-north",
    crs: "EPSG:4326",
  },
  longitudeTransform: "0-360-to-monotonic-150-190",
};
