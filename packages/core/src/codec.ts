import { EXTENDED_VARIABLES, STANDARD_VARIABLES } from "./regions.ts";
import type { CWX1Header, DecodedWeatherFrame, VariableDType, VariableSpec } from "./types.ts";

export const CWX1_HEADER_BYTES = 32;
export const CWX1_MAGIC = "CWX1" as const;
export const CWX1_VERSION = 1;
export const CWX1_FLAG_MISSING_SENTINELS = 0x0001;
/** Maximum allowed cells per CWX1 frame (16M cells = 128 MB for 4x16-bit planes). */
export const CWX1_MAX_CELLS = 16_777_216;

const MAGIC_BYTES = [0x43, 0x57, 0x58, 0x31] as const; // "CWX1"

export interface EncodeCWX1Input {
  readonly width: number;
  readonly height: number;
  readonly forecastHour: number;
  readonly validEpochSec: bigint | number;
  readonly prmsl: Float32Array;
  readonly u10: Float32Array;
  readonly v10: Float32Array;
  readonly apcp: Float32Array;
  /** Optional 2-m temperature plane (°C). Must be paired with `tcdc` for 6-plane CWX1 frames. */
  readonly tmp2m?: Float32Array;
  /** Optional total cloud cover plane (0–100%). Must be paired with `tmp2m` for 6-plane CWX1 frames. */
  readonly tcdc?: Float32Array;
  readonly flags?: number;
}

export function bytesPerVariable(dtype: VariableDType): number {
  return dtype === "uint8" ? 1 : 2;
}

export function expectedCWX1ByteLength(
  width: number,
  height: number,
  varCountOrSpecs: number | readonly VariableSpec[] = 4,
): number {
  const cellCount = width * height;
  if (typeof varCountOrSpecs === "number") {
    const specs = varCountOrSpecs === 6 ? EXTENDED_VARIABLES : STANDARD_VARIABLES;
    if (varCountOrSpecs === specs.length) {
      let stride = 0;
      for (const s of specs) stride += bytesPerVariable(s.dtype);
      return CWX1_HEADER_BYTES + cellCount * stride;
    }
    return CWX1_HEADER_BYTES + cellCount * varCountOrSpecs * 2;
  }
  let stride = 0;
  for (const s of varCountOrSpecs) stride += bytesPerVariable(s.dtype);
  return CWX1_HEADER_BYTES + cellCount * stride;
}

export function encodeCWX1(input: EncodeCWX1Input): Uint8Array {
  const { width, height, forecastHour, prmsl, u10, v10, apcp, tmp2m, tcdc } = input;
  if ((tmp2m !== undefined) !== (tcdc !== undefined)) {
    throw new RangeError("CWX1 extended frames require both tmp2m and tcdc planes");
  }
  const hasExtended = tmp2m !== undefined && tcdc !== undefined;
  const specs = hasExtended ? EXTENDED_VARIABLES : STANDARD_VARIABLES;
  if (!Number.isInteger(width) || width <= 0 || width > 0xffff) {
    throw new RangeError(`CWX1 invalid width: ${width} (must be integer 1..65535)`);
  }
  if (!Number.isInteger(height) || height <= 0 || height > 0xffff) {
    throw new RangeError(`CWX1 invalid height: ${height} (must be integer 1..65535)`);
  }
  if (!Number.isInteger(forecastHour) || forecastHour < 0 || forecastHour > 0xffff) {
    throw new RangeError(`CWX1 invalid forecastHour: ${forecastHour} (must be integer 0..65535)`);
  }
  const cellCount = width * height;
  if (cellCount > CWX1_MAX_CELLS) {
    throw new RangeError(`CWX1 cell count ${cellCount} exceeds maximum ${CWX1_MAX_CELLS}`);
  }
  if (
    prmsl.length !== cellCount ||
    u10.length !== cellCount ||
    v10.length !== cellCount ||
    apcp.length !== cellCount ||
    (hasExtended && (tmp2m.length !== cellCount || tcdc.length !== cellCount))
  ) {
    throw new RangeError(
      `CWX1 plane length mismatch: expected ${cellCount} cells (${width}x${height})`,
    );
  }

  const varCount = specs.length;
  const flags = input.flags ?? CWX1_FLAG_MISSING_SENTINELS;
  if ((flags & ~CWX1_FLAG_MISSING_SENTINELS) !== 0) {
    throw new RangeError(`CWX1 reserved flag bits must be zero (got 0x${flags.toString(16)})`);
  }
  const allowMissing = (flags & CWX1_FLAG_MISSING_SENTINELS) !== 0;
  const validEpochSec =
    typeof input.validEpochSec === "bigint"
      ? input.validEpochSec
      : BigInt(Math.trunc(input.validEpochSec));

  const buf = new ArrayBuffer(expectedCWX1ByteLength(width, height, specs));
  const view = new DataView(buf);

  // Explicit little-endian 32-byte header
  view.setUint8(0, MAGIC_BYTES[0]);
  view.setUint8(1, MAGIC_BYTES[1]);
  view.setUint8(2, MAGIC_BYTES[2]);
  view.setUint8(3, MAGIC_BYTES[3]);
  view.setUint16(4, CWX1_VERSION, true);
  view.setUint16(6, flags, true);
  view.setUint16(8, width, true);
  view.setUint16(10, height, true);
  view.setUint16(12, forecastHour, true);
  view.setUint16(14, varCount, true);
  view.setBigInt64(16, validEpochSec, true);
  // Bytes 24..32 remain zero-filled

  const planes: readonly Float32Array[] = hasExtended
    ? [prmsl, u10, v10, apcp, tmp2m, tcdc]
    : [prmsl, u10, v10, apcp];
  let byteOffset = CWX1_HEADER_BYTES;

  for (let p = 0; p < varCount; p++) {
    const spec = specs[p]!;
    const src = planes[p]!;
    const invScale = 1 / spec.scale;

    if (spec.dtype === "int16") {
      for (let i = 0; i < cellCount; i++) {
        const v = src[i]!;
        let q: number;
        if (!Number.isFinite(v)) {
          if (!allowMissing) {
            throw new RangeError(
              `CWX1 non-finite value in plane "${spec.name}" at cell ${i} requires CWX1_FLAG_MISSING_SENTINELS`,
            );
          }
          q = spec.missing;
        } else {
          const rounded = Math.round(v * invScale);
          q = rounded < -32767 ? -32767 : rounded > 32767 ? 32767 : rounded;
        }
        view.setInt16(byteOffset, q, true);
        byteOffset += 2;
      }
    } else if (spec.dtype === "uint16") {
      for (let i = 0; i < cellCount; i++) {
        const v = src[i]!;
        let q: number;
        if (!Number.isFinite(v)) {
          if (!allowMissing) {
            throw new RangeError(
              `CWX1 non-finite value in plane "${spec.name}" at cell ${i} requires CWX1_FLAG_MISSING_SENTINELS`,
            );
          }
          q = spec.missing;
        } else {
          const rounded = Math.round(v * invScale);
          q = rounded < 0 ? 0 : rounded > 65534 ? 65534 : rounded;
        }
        view.setUint16(byteOffset, q, true);
        byteOffset += 2;
      }
    } else {
      for (let i = 0; i < cellCount; i++) {
        const v = src[i]!;
        let q: number;
        if (!Number.isFinite(v)) {
          if (!allowMissing) {
            throw new RangeError(
              `CWX1 non-finite value in plane "${spec.name}" at cell ${i} requires CWX1_FLAG_MISSING_SENTINELS`,
            );
          }
          q = spec.missing;
        } else {
          const rounded = Math.round(v * invScale);
          q = rounded < 0 ? 0 : rounded > 254 ? 254 : rounded;
        }
        view.setUint8(byteOffset, q);
        byteOffset += 1;
      }
    }
  }

  return new Uint8Array(buf);
}

export function decodeCWX1Header(bytes: Uint8Array | ArrayBuffer): CWX1Header {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (u8.byteLength < CWX1_HEADER_BYTES) {
    throw new RangeError(
      `CWX1 buffer too short: ${u8.byteLength} bytes (minimum ${CWX1_HEADER_BYTES})`,
    );
  }
  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);

  if (
    view.getUint8(0) !== MAGIC_BYTES[0] ||
    view.getUint8(1) !== MAGIC_BYTES[1] ||
    view.getUint8(2) !== MAGIC_BYTES[2] ||
    view.getUint8(3) !== MAGIC_BYTES[3]
  ) {
    throw new Error("Invalid CWX1 magic header");
  }

  const version = view.getUint16(4, true);
  if (version !== CWX1_VERSION) {
    throw new Error(`Unsupported CWX1 version: ${version}`);
  }

  const flags = view.getUint16(6, true);
  if ((flags & ~CWX1_FLAG_MISSING_SENTINELS) !== 0) {
    throw new Error(`CWX1 reserved flag bits must be zero (got 0x${flags.toString(16)})`);
  }
  const width = view.getUint16(8, true);
  const height = view.getUint16(10, true);
  if (width === 0 || height === 0) {
    throw new RangeError(`CWX1 invalid grid dimensions: ${width}x${height}`);
  }
  if (width * height > CWX1_MAX_CELLS) {
    throw new RangeError(`CWX1 cell count ${width * height} exceeds maximum ${CWX1_MAX_CELLS}`);
  }
  const forecastHour = view.getUint16(12, true);
  const varCount = view.getUint16(14, true);
  const validEpochSec = view.getBigInt64(16, true);
  for (let b = 24; b < CWX1_HEADER_BYTES; b++) {
    if (view.getUint8(b) !== 0) {
      throw new Error(`CWX1 reserved header byte ${b} must be zero`);
    }
  }

  return {
    magic: CWX1_MAGIC,
    version,
    flags,
    width,
    height,
    forecastHour,
    varCount,
    validEpochSec,
  };
}

/**
 * Validates that a decoded CWX1 header matches an expected region grid's dimensions.
 */
export function assertCWX1GridDimensions(
  header: CWX1Header,
  expected: { readonly width: number; readonly height: number },
): void {
  if (header.width !== expected.width || header.height !== expected.height) {
    throw new RangeError(
      `CWX1 grid dimension mismatch: header has ${header.width}x${header.height}, expected ${expected.width}x${expected.height}`,
    );
  }
}

export function decodeCWX1(
  bytes: Uint8Array | ArrayBuffer,
  variables?: readonly VariableSpec[],
): DecodedWeatherFrame {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const header = decodeCWX1Header(u8);
  const specs =
    variables ?? (header.varCount === EXTENDED_VARIABLES.length ? EXTENDED_VARIABLES : STANDARD_VARIABLES);

  if (header.varCount !== specs.length) {
    throw new Error(
      `CWX1 varCount mismatch: header has ${header.varCount}, expected ${specs.length}`,
    );
  }

  const expectedLen = expectedCWX1ByteLength(header.width, header.height, specs);
  if (u8.byteLength !== expectedLen) {
    throw new RangeError(
      `CWX1 byte length mismatch: got ${u8.byteLength}, expected ${expectedLen}`,
    );
  }

  const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const cellCount = header.width * header.height;
  const checkMissing = (header.flags & CWX1_FLAG_MISSING_SENTINELS) !== 0;

  const decoded: Float32Array[] = [];
  let byteOffset = CWX1_HEADER_BYTES;

  for (let p = 0; p < header.varCount; p++) {
    const spec = specs[p]!;
    const out = new Float32Array(cellCount);
    const scale = spec.scale;
    const missing = spec.missing;

    if (spec.dtype === "int16") {
      for (let i = 0; i < cellCount; i++) {
        const raw = view.getInt16(byteOffset, true);
        byteOffset += 2;
        out[i] = checkMissing && raw === missing ? Number.NaN : raw * scale;
      }
    } else if (spec.dtype === "uint16") {
      for (let i = 0; i < cellCount; i++) {
        const raw = view.getUint16(byteOffset, true);
        byteOffset += 2;
        out[i] = checkMissing && raw === missing ? Number.NaN : raw * scale;
      }
    } else {
      for (let i = 0; i < cellCount; i++) {
        const raw = view.getUint8(byteOffset);
        byteOffset += 1;
        out[i] = checkMissing && raw === missing ? Number.NaN : raw * scale;
      }
    }

    decoded.push(out);
  }

  const tmp2mIdx = specs.findIndex((s) => s.name === "tmp2m");
  const tcdcIdx = specs.findIndex((s) => s.name === "tcdc");

  return {
    header,
    prmsl: decoded[0]!,
    u10: decoded[1]!,
    v10: decoded[2]!,
    apcp: decoded[3]!,
    ...(tmp2mIdx >= 0 ? { tmp2m: decoded[tmp2mIdx]! } : {}),
    ...(tcdcIdx >= 0 ? { tcdc: decoded[tcdcIdx]! } : {}),
  };
}
