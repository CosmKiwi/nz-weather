# Architecture — `@cosmkiwi/nz-weather`

This document describes the end-to-end architecture of `nz-weather`: how raw NOAA GFS 0.25° global GRIB2 runs become compact binary frames on Cloudflare R2, edge point/MCP APIs, and 60 FPS browser synoptic charts.

---

## 1. Ecosystem & Package Boundaries

`nz-weather` keeps domain responsibilities cleanly separated across the CosmKiwi ecosystem:

| Layer | Package | Responsibility |
| :--- | :--- | :--- |
| **Generic Spatial Primitives** | `@cosmkiwi/edge-spatial-wasm` (`0.2.8+`) | Pure-Rust marching squares (`isolinesFromGrid`, `contourPolygonsFromGrid`), `lerpGridFrames`, and antimeridian-safe `sampleGridBilinear` over flat `Float32Array` grids. Zero weather logic. |
| **Weather Core** | `@cosmkiwi/nz-weather` (`packages/core`) | Zero-dependency runtime package: `CWX1` binary encoder/decoder, `WeatherManifest` schema, `NZ_REGION` profile, `combinePrecip6Hr`, and `windFromUV`. |
| **Ingest Packer** | `@cosmkiwi/nz-weather-pack` (`packages/packer`) | Bun CLI + pure-Rust `grib2-crop` binary (`grib 0.21.1` `wasm-default`). Fetches `.idx` + HTTP `206` Range slices, validates grid geometry, normalizes precip, encodes `CWX1`, and publishes atomically to R2. |
| **Edge Runtime** | `@cosmkiwi/nz-weather-worker` (`packages/worker`) | Cloudflare Worker: immutable R2 mirror (`/data/*`), zero-WASM bilinear `/api/point`, JSON-RPC 2.0 `/mcp`, and `/llms.txt`. |
| **Synoptic PWA** | `@cosmkiwi/nz-weather-app` (`packages/app`) | Svelte 5 + Canvas2D + Web Worker (`@cosmkiwi/edge-spatial-wasm/web`) + optional `@cosmkiwi/anz-address-svelte` address pin + scoped offline `sw.js`. |

`@cosmkiwi/nz-weather` (`packages/core`) never depends on `@cosmkiwi/anz-address` or `@cosmkiwi/edge-spatial-wasm` at runtime.

---

## 2. NOAA GFS Byte-Range Ingestion & `grib2-crop`

Full global GFS 0.25° `.pgrb2.0p25` files are ~500 MB per forecast hour. `packages/packer` skips ~99.4% of every file:

1. **`.idx` Sidecar Parsing (`packages/packer/src/idx.ts`):**
   - Fetches the tiny `.idx` text index for `gfs.t{HH}z.pgrb2.0p25.f{FFF}`.
   - Selects exact byte ranges for only 4 variables: `PRMSL:mean sea level`, `UGRD:10 m above ground`, `VGRD:10 m above ground`, and the shortest `<= 6h` resetting `APCP:surface` bucket (`selectShortIntervalApcp`, ignoring the run-total `0-N` accumulation record).
2. **Parallel 6-Hour Pair Processing (`packages/packer/src/pack.ts`):**
   - Groups steps into independent 6-hour units (`[0]`, `[3, 6]`, `[9, 12]`, ..., `[237, 240]`) with bounded concurrency (`--concurrency 6`).
   - Each pair is self-contained for `f006 - f003` APCP delta subtraction with zero cross-worker dependencies.
   - Temporary files in `out/.tmp/{runId}` are always removed in a `finally` block.
3. **Pure-Rust GRIB2 Decoding (`packages/packer/crates/grib2-crop`):**
   - Uses `grib = "0.21.1"` with `default-features = false, features = ["wasm-default"]` (pure-Rust SIMD `hayro-jpeg2000`, `png`, `rust-aec`, `chrono` — zero C/Fortran dependencies).
   - Validates `GridDefinitionTemplateValues::Template0` (`scanning_mode == 0`, origin `90_000_000, 0` microdeg, step `250_000, 250_000` microdeg) before cropping.
   - Reads GRIB2 Product Definition Template `4.8` time-interval metadata directly via `submsg.prod_def().iter()` (1-based WMO octet `k` at index `k - 6`).
   - Crops global `1440 × 721` to NZ/Tasman (`161 × 97`, `lon 150.0..190.0°E`, `lat -52.0..-28.0°S`) and flips rows from `north-to-south` to `south-to-north` once at ingest.
4. **Normalization (`packages/packer/src/normalize.ts`):**
   - `PRMSL`: `Pa → hPa` (`× 0.01`).
   - `APCP`: Normalized to uniform 3-hour incremental totals (`f000 = 0`, 3h intervals passed through, 6h intervals subtract prior 3h frame, clamped `>= 0.0`).

---

## 3. Binary Wire Format & Atomic R2 Publication

The authoritative byte-level specification lives in [docs/wire-format.md](docs/wire-format.md):

- **Fixed 32-byte little-endian `CWX1` header** decoded via explicit `DataView` (`littleEndian = true`), followed by 4 contiguous variable-major `Int16`/`Uint16` planes (`124,968` bytes uncompressed for NZ `161 × 97`).
- **Transport vs. Integrity:** `bytes` and `sha256` in `manifest.json` always describe the **uncompressed `CWX1`** payload; `wireBytes` and `contentEncoding` describe HTTP transport.
- **Atomic R2 Cutover (`packages/packer/src/publish-r2.ts`):**
  - Defaults to `gzip` encoding (`Content-Encoding: gzip`), natively supported by both browsers and Cloudflare Workers' `DecompressionStream("gzip")`.
  - Uploads all immutable `data/{runId}/f{FFF}.bin` (+ optional `run.bin`) blobs first, recording exact uploaded `wireBytes` and `contentEncoding`.
  - Uploads `data/manifest.json` **last** so clients never observe a partial run.
- **Distinct Freshness Semantics:** `issuedAt` (model cycle init), `updatedAt` (publication time), and `expiresAt` (`issuedAt + 12h` operational freshness deadline) are kept separate so delayed runs are clearly flagged without discarding valid historical frames.

---

## 4. Cloudflare Worker Edge Runtime (`packages/worker`)

- **`GET` / `HEAD /data/*`:** Path-validated (`isSafeDataKey()` rejects `..`, `\`, control chars) R2 mirror; `HEAD` uses `bucket.head()` with zero body streaming; `manifest.json` cached `60s`, immutable `.bin` frames cached `1 year`.
- **`GET /api/point` & `POST /mcp`:** Zero-WASM pure-TS antimeridian-safe bilinear sampling (`sampleGridBilinearTS`) directly over decompressed `CWX1` frames, computing both 3-hr and rolling 6-hr (`f[h-3] + f[h]`) precipitation.
- **`GET /llms.txt` & `/llms-full.txt`:** Agent-readable Markdown discovery endpoints.

---

## 5. Browser 60 FPS Synoptic PWA (`packages/app`)

- **Web Worker (`src/worker/spatial.worker.ts` + `rain-cache.ts`):**
  - Imports `@cosmkiwi/edge-spatial-wasm/web` (`init()`), uses `using` disposal on `GridIsolines` and `GridContourPolygons`, reads half-size `verticesF32` (`Float32Array`), and hands off buffers via zero-copy `Transferable`.
  - `FrameStore` maintains rolling 6-hr precipitation incrementally (`O(1)` per frame load, updating only `hour` and `hour + 3`).
  - Progressive 2-wave streaming loads `f000..f048` first for `< 1s` interactivity, then streams `f051..f240` in the background.
- **Canvas2D Renderer (`src/map/`):**
  - Conformal monotonic Mercator projection (`150°E..190°E`, wrapping negative WGS84 longitudes like Chatham Islands `-176.55°` seamlessly to `183.45°`).
  - Renders MetVUW-style 6-hr rain wash, crisp red 4 hPa isobars + white-halo labels, synoptic `H`/`L` centers, and stride-thinned Southern Hemisphere WMO wind barbs (feathers right of downwind / toward low pressure).
- **Scoped Offline Service Worker (`public/sw.js`):**
  - Strictly scoped to same-origin, non-`Range` requests (`/data/manifest.json` and `/data/{runId}/(fFFF|run).bin`), never intercepting cross-origin `@cosmkiwi/anz-address` Range requests.
  - Guards all `cache.put()` calls with `res.status === 200`, prunes old `runId` keys on manifest refresh, and returns a clean `503` `Response` on offline miss.
- **Interaction Engineering Principles:**
  - **60 FPS interaction over clever caching:** Never throttle playback below smooth `rAF` or add reactive main-thread caches that add scrub lag.
  - **Velocity-aware ergonomics:** Fast scrubbing glides frictionlessly (`> 35 h/s` bypasses detents); slow scrubbing snaps gently to `Now`, NZ midnights, and NZ noons; isobar labels anchor to fixed meridians so they glide without jitter.
  - **NZ-first time & kiosk resilience:** All UI dates/days are DST-safe `Pacific/Auckland` (`TimeJump` natural language + `d0`/`d1`), `visibilitychange` auto-pauses hidden tabs, telemetry uses fixed-width `tabular-nums`, and `manifest.json` auto-refreshes every 15 minutes.
