# Wire Format Specification: `CWX1` & `manifest.json` (v1.0)

**Status:** Locked v1.0 Contract  
**Scope:** `@cosmkiwi/nz-weather` (`packages/core`), `@cosmkiwi/nz-weather-pack` (`packages/packer`), and future `AU` / `SW_PACIFIC` region profiles.

---

## 1. Design Goals

1. **Zero-copy-friendly & explicit endianness:** Fixed 32-byte little-endian header decoded via `DataView` (explicit `littleEndian = true`), keeping all typed-array planes 8-byte aligned.
2. **Transport vs. integrity separation:** R2 serves frames pre-compressed with `Content-Encoding: gzip` (default, natively supported by both browsers and Cloudflare Workers' `DecompressionStream("gzip")` for `/api/point` and `/mcp`) or `br` (for static-only R2 buckets) and `Content-Type: application/octet-stream`. Because browsers transparently decompress `fetch()` into raw bytes, `bytes` and `sha256` in `manifest.json` **always** describe the uncompressed `CWX1` payload, while `wireBytes` and `contentEncoding` describe HTTP transport.
3. **Self-verifying frames:** Every `f{FFF}.bin` carries its own `width`, `height`, `forecastHour`, `varCount`, and `validEpochSec`.
4. **Honest provenance & freshness:** `manifest.json` separates model cycle time (`issuedAt`), publication time (`updatedAt`), and operational freshness deadline (`expiresAt = issuedAt + 12h`), and records explicit processing provenance and model resolution disclaimers.

---

## 2. Binary Frame Format (`CWX1`)

File path convention (immutable R2 prefix):
`data/{runId}/f{FFF}.bin` (e.g. `data/20261219T00Z/f003.bin`)

HTTP headers on R2:
- `Content-Type: application/octet-stream`
- `Content-Encoding: gzip` *(default; `br` supported for static-only R2 buckets, `identity` for debugging)*
- `Cache-Control: public, max-age=31536000, immutable`

### 2.1 Fixed 32-Byte Header (Little-Endian)

All multi-byte integers are **little-endian** and MUST be read/written with `DataView` (`littleEndian = true`).

| Byte Offset | Size | Type | Field | Description |
| ---: | ---: | :--- | :--- | :--- |
| `0` | 4 | `uint8[4]` | `magic` | ASCII `"CWX1"` (`0x43, 0x57, 0x58, 0x31`) |
| `4` | 2 | `uint16` | `version` | Format version (`1`) |
| `6` | 2 | `uint16` | `flags` | Bitfield: `bit 0` (`0x0001`) = missing-value sentinels active; bits `1..15` reserved (`0`) |
| `8` | 2 | `uint16` | `width` | Grid columns (NZ default: `161`) |
| `10` | 2 | `uint16` | `height` | Grid rows (NZ default: `97`) |
| `12` | 2 | `uint16` | `forecastHour` | Forecast lead time in hours (`0, 3, 6, ..., 240`) |
| `14` | 2 | `uint16` | `varCount` | Number of variable planes (`4`) |
| `16` | 8 | `int64` | `validEpochSec` | UTC Unix epoch seconds for this frame's valid time (`BigInt` via `DataView.getBigInt64`) |
| `24` | 8 | `uint8[8]` | `reserved` | Zero-filled (`0x00`) |

### 2.2 Variable Planes (Byte Offset `32` Onward)

Payload layout is **variable-major**, contiguous, little-endian, and **row-major south-to-north**:
- `row = 0` corresponds to `latMin` (`-52.0°S`); `row = height - 1` corresponds to `latMin + (height - 1) * dy` (`-28.0°S`).
- `col = 0` corresponds to `lonMin` (`150.0°E`); `col = width - 1` corresponds to `lonMin + (width - 1) * dx` (`190.0°E` / `170.0°W`).
- Cell index: `idx = row * width + col`.

For the standard v1.0 4-variable layout (`cellCount = width * height`):

| Plane | Variable | `dtype` | Bytes / Cell | Scale | Valid Range | Missing Sentinel → `NaN` |
| :---: | :--- | :--- | ---: | ---: | :--- | :--- |
| `0` | `prmsl` | `int16` | 2 | `0.1` hPa | `-3276.7 .. +3276.7` hPa | `-32768` (`0x8000`) |
| `1` | `u10` | `int16` | 2 | `0.1` m/s | `-3276.7 .. +3276.7` m/s | `-32768` (`0x8000`) |
| `2` | `v10` | `int16` | 2 | `0.1` m/s | `-3276.7 .. +3276.7` m/s | `-32768` (`0x8000`) |
| `3` | `apcp` | `uint16` | 2 | `0.1` mm | `0.0 .. 6553.4` mm | `65535` (`0xFFFF`) |

Total uncompressed size for `161 × 97` (`15,617` cells):
`32 + (15,617 × 4 × 2) = 124,968` bytes (~35–45 KB gzip / ~20–35 KB Brotli on the wire).

### 2.3 Quantization & Dequantization Rules

- **Encode (`float -> int`):**
  - If `!Number.isFinite(v)`: write missing sentinel (`-32768` for `int16`, `65535` for `uint16`).
  - For `int16`: `clamp(Math.round(v / scale), -32767, 32767)`.
  - For `uint16`: `clamp(Math.round(v / scale), 0, 65534)`.
- **Decode (`int -> Float32Array`):**
  - If `flags & 0x0001` and `raw === missing`: emit `NaN`.
  - Otherwise: `raw * scale`.

### 2.4 Precipitation Normalization Contract (`apcp`)

- Every frame stores a **uniform 3-hour incremental** precipitation total (`precipBucketHours: 3`), in mm:
  - `f000`: zero-filled (`0.0 mm`).
  - `f003`: 0–3h accumulation.
  - `f006`: 3–6h incremental delta (computed from GFS 0–6h minus 0–3h, clamped at `>= 0.0` for floating-point rounding).
  - Subsequent 3-hourly steps follow the same verified GFS statistical interval rules (verified live in Gate 1 against GRIB2 Product Definition Template 4.8 time-interval metadata).
- Clients desiring MetVUW-style 6-hour accumulated rainfall wash sum two adjacent 3-hour frames (`f[i] + f[i - 1]`) in `packages/core`.

---

## 3. `manifest.json` Schema (v1.0)

Served at `data/manifest.json` with `Cache-Control: public, max-age=60`.

```json
{
  "schemaVersion": "1.0",
  "region": "NZ",
  "source": {
    "model": "NOAA GFS 0.25deg",
    "provider": "NOAA/NCEP",
    "bucket": "noaa-gfs-bdp-pds",
    "license": "Public Domain",
    "resolutionDeg": 0.25,
    "disclaimer": "Interpolated 0.25deg numerical model grid (~21x28 km at 41S); not terrain-adjusted or station observations."
  },
  "processing": {
    "packerVersion": "0.1.0",
    "sourceFormat": "GRIB2",
    "rowOrderTransform": "north-to-south-to-south-to-north",
    "longitudeTransform": "0-360-to-monotonic-150-190",
    "precipitationNormalization": "3-hour-incremental",
    "sourceObjectPrefix": "gfs.20261219/00/atmos/"
  },
  "runId": "20261219T00Z",
  "issuedAt": "2026-12-19T00:00:00Z",
  "updatedAt": "2026-12-19T04:12:08Z",
  "expiresAt": "2026-12-19T12:00:00Z",
  "cadenceHours": 3,
  "precipBucketHours": 3,
  "grid": {
    "width": 161,
    "height": 97,
    "lonMin": 150.0,
    "latMin": -52.0,
    "dx": 0.25,
    "dy": 0.25,
    "rowOrder": "south-to-north",
    "crs": "EPSG:4326"
  },
  "variables": [
    { "name": "prmsl", "dtype": "int16",  "scale": 0.1, "unit": "hPa", "missing": -32768 },
    { "name": "u10",   "dtype": "int16",  "scale": 0.1, "unit": "m/s", "missing": -32768 },
    { "name": "v10",   "dtype": "int16",  "scale": 0.1, "unit": "m/s", "missing": -32768 },
    { "name": "apcp",  "dtype": "uint16", "scale": 0.1, "unit": "mm",  "missing": 65535  }
  ],
  "artifactPrefix": "20261219T00Z",
  "frames": [
    {
      "hour": 0,
      "validAt": "2026-12-19T00:00:00Z",
      "path": "20261219T00Z/f000.bin",
      "sourceObjectKey": "gfs.20261219/00/atmos/gfs.t00z.pgrb2.0p25.f000",
      "bytes": 124968,
      "sha256": "<sha256-of-uncompressed-cwx1-bytes>",
      "wireBytes": 40803,
      "contentEncoding": "gzip"
    }
  ],
  "bundle": null
}
```

### Freshness Field Semantics

| Field | Meaning | UI Usage |
| :--- | :--- | :--- |
| `issuedAt` | NOAA GFS model cycle initialization time (`00Z`, `06Z`, `12Z`, `18Z`). | Displayed as run timestamp (e.g., `GFS 00Z`). |
| `updatedAt` | Wall-clock UTC time when `manifest.json` was last updated with a new frame. | Shows live ingest progress while `f000..f240` arrive. |
| `expiresAt` | Operational freshness deadline (`issuedAt + 12h`). | Triggers a clear "Stale run" badge if `now > expiresAt`, without discarding valid historical frames. |

---

## 4. Golden Fixture Verification

`packages/core/test/fixtures/golden-2x2.cwx1` is a committed 64-byte (`32` header + `2 × 2 × 4 × 2 = 32` payload) reference `CWX1` frame covering:
- Explicit little-endian header encoding (`width=2, height=2, forecastHour=6, varCount=4, validEpochSec=1797660000`).
- Positive/negative `int16` values (`prmsl`, `u10`, `v10`), `uint16` `apcp`, and missing-value sentinels (`-32768`, `65535` → `NaN`).
- An independently computed SHA-256 checksum verified in `packages/core/test/codec.test.ts`.
