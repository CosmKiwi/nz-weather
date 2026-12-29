# Roadmap — `@cosmkiwi/nz-weather`

## `v0.1.x` — Pathfinder Foundation (Shipped)

- [x] Locked `CWX1` v1.0 binary wire contract ([docs/wire-format.md](docs/wire-format.md)) + committed golden fixture (`golden-2x2.cwx1`) with independent SHA-256 verification.
- [x] Pure-Rust `grib2-crop` (`grib 0.21.1` `wasm-default`, zero C/Fortran deps) with `Template0` grid geometry validation and `prod_def().iter()` Template `4.8` parsing.
- [x] Concurrent 6-hour-pair 10-day GFS packer (`f000..f240`, 81 frames + `run.bin` bundle) + atomic R2 publisher (`gzip` default) + `.github/workflows/ingest-gfs.yml`.
- [x] Cloudflare Worker (`packages/worker`) serving `/data/*` (`GET`/`HEAD`), `/api/point`, JSON-RPC 2.0 `/mcp`, and `/llms.txt`.
- [x] Offline-ready Svelte 5 PWA (`packages/app`) with `@cosmkiwi/edge-spatial-wasm@0.2.8` (`verticesF32`) 60 FPS synoptic scrubber, Southern Hemisphere wind barbs, `H`/`L` centers, NZ natural-language `TimeJump` popover (`d0`/`d1`, `+24h`, `Sat morning`, `25/12`, DST-safe `Pacific/Auckland`), velocity-gated magnetic day ticks, Fine/Wet & Wind horizontal spell ribbon (`SpellBar`), and `@cosmkiwi/anz-address-svelte` street pinning.
- [x] Full security, memory, dependency, and test audit ([ISSUES.md](ISSUES.md) — 52 Bun tests + 3 Rust tests + GitHub Actions CI).
- [x] Unified CosmKiwi documentation & Agent Experience pipeline (`README.md`, `ARCHITECTURE.md`, `ROADMAP.md`, `AGENTS.md`, `docs/*.md`, `llms.txt`, TypeDoc + GitHub Pages).
- [x] Single-Origin Cloudflare Worker + PWA `[assets]` Deploy (`https://cosm.kiwi/nz-weather/` serving `/`, `/data/*`, `/api/point`, `/mcp`, and `/llms.txt` via `.github/workflows/release.yml`).

---

## `v0.2.0` & `v0.2.1` — Mobile UX, Natural Earth Basemap, Pan/Zoom & Safari Fix (Shipped)

- [x] **Social Preview Cards (`v0.1.2`):** Bundled `og-preview.jpg` + Open Graph & Twitter Card meta tags served via Cloudflare Worker `[assets]`.
- [x] **Interactive Pan & Zoom (`1×–8×`) & `ViewportState`:** Canvas2D-agnostic `ViewportState` (`centerLon`, `centerLat`, `zoom`, `widthPx`, `heightPx`) over monotonic `150°E..190°E` (ready for `@cosmkiwi/spatial-gl` in Phase 4), wheel/pinch zoom around cursor, pointer-drag pan with zero WASM recomputation, offscreen static basemap + coastline stroke cache, and zoom-adaptive wind-barb stride.
- [x] **Higher-Resolution Natural Earth 1:10m Coastline & Place Labels (Public Domain / CC0):** Offline-compiled via `scripts/build-coastline.ts` (`cosmkiwi-spatial-core` `clipWkbToBounds`, `geometryBoundsWkb`, Visvalingam-Whyatt `simplifyWkb` with `preserveTopology: true`, Chatham Islands wrapped `lon < 0 ? lon + 360 : lon` — 22 polygons, 1,221 vertices, ~19.8 KB raw / ~6.3 KB gz) plus `scripts/build-places.ts` (45 zoom-tiered NZ & Tasman places, ~1.07 KB gz, pixel-density tiers, 3-position collision avoidance, white halo above rain wash, `Places` toggle).
- [x] **Mobile-First `< 768px` Layout & Touch UX:** Portrait zoom-to-fit centered on NZ, full-bleed map default with live Location Pill / `← Map` toggle, collapsible `Layers` popover with persisted `localStorage` preferences, compact icon Play/Pause button, refined wind-barb hierarchy, zero-overlap rain legend & telemetry, and clean portrait day ticks.
- [x] **Spell Ribbon Refinements (`SpellBar`):** Compact clickable **Next fine** indicator, subtle progressive confidence opacity fade for extended-range spells (Days 5–10), and active/hovered wet-spell rainfall-total summary.
- [x] **Safari / iPadOS Fix & Light-Shower Band (`v0.2.1`):** Replaced `using` in `spatial.worker.ts` with explicit `try/finally .free()` for WebKit compatibility and added a soft `0.2–0.5 mm` light-shower rainfall tier.

---

## `v0.2.2` — Packer Speed, Temp/Cloud Planes, Multi-Region Profiles & npm Packaging (Shipped)

- [x] **In-Memory `grib2-crop batch` Mode:** Stream GRIB2 slices via stdin/stdout (`grib::from_bytes()`) with parameterized crop flags (`--lon-min`, `--lat-min`, `--width`, `--height`) to eliminate ~320 process spawns and temp `.grib2` disk I/O per run.
- [x] **Add `TMP:2 m above ground` & `TCDC:entire atmosphere` to `CWX1`:** Leverage `CWX1`'s dynamic `varCount` / plane table (`tmp2m` as `int16` 0.1 °C, `tcdc` as `uint8` 0–100% cloud cover) while keeping `decodeCWX1()` 100% backwards-compatible with 4-plane v0.1 frames and `golden-2x2.cwx1`. Expose `tmp2mC` and `tcdcPct` in `/api/point` and `/mcp`.
- [x] **Regional Profiles & Backwards-Compatible R2 Layout:** Add `oceania` (`110°E..205°E, -52°S..-6°S`, `0.50°` overview `191×93`), `au-west` (`110°E..138°E, -38°S..-10°S`, `113×113`), `au-east` (`132°E..160°E, -46°S..-10°S`, `113×145`), `nz` (`150°E..190°E, -52°S..-28°S`, `161×97`), and `sw-pacific` (`160°E..205°E, -28°S..-6°S`, `181×89`). Serve under `data/{region}/manifest.json` while keeping `data/manifest.json` aliased to `nz`. Extend Natural Earth 1:10m coastline & places compilers across `110°E..205°E, -52°S..-6°S`.
- [x] **npm Packaging (`PRE-PUB-1`) & Notices:** Align `packages/core/package.json` to compiled `dist/*.js` + `dist/*.d.ts` (`"types"` first in `exports`, `"files": ["dist", "llms.txt", "README.md", "LICENSE", "THIRD_PARTY_NOTICES.md"]`) and add `THIRD_PARTY_NOTICES.md`.

---

## `v0.2.3` — Everyday "Simple Mode" (`Forecast | Map`) & Region Switcher (Shipped)

- [x] **Top-Level `Forecast | Map` Toggle:** Persisted in `localStorage` so everyday users can jump straight to a clean daily forecast view alongside the 60 FPS synoptic map.
- [x] **`📍 My Location` & ANZ Address Search:** `navigator.geolocation` + reverse-geocode via `@cosmkiwi/anz-address` `/api/reverse` + `<AddressComplete country="anz" mode="edge" />` with automatic region detection (`nz` / `au-east` / `au-west`) from `(lat, lon)`.
- [x] **Swipeable 10-Day Forecast Cards (`scroll-snap-type: x mandatory`):** Plain-English day summary, Hi/Lo °C, crisp SVG weather icons (Sun / Partly Cloudy / Cloud / Light Rain / Heavy Rain), 4 time-of-day rows (Morning, Afternoon, Evening, Overnight) with icon, °C, expected rain (mm), and plain-English wind in km/h, plus a `View on Map →` jump button.
- [x] **Region Switcher (`NZ | AU East | AU West`) & Sunny/Cloudy `SpellBar`:** Compact region switcher persisted in `localStorage` and Sunny/Partly Cloudy/Overcast ribbon in `SpellBar` powered by `tcdc` (plus optional subtle map-edge nudge when panning toward an adjacent region).

---

## `v0.2.4` & `v0.2.5` — Forecast Polish, Single-Row Map & Worker Hardening (Shipped)

- [x] **Interactive 24-Hour Temperature Ribbon & Sunrise/Sunset (`v0.2.4`):** Full `00h → 24h` 5°C meteorological color bar on every card with mouse/touch scrubbing, astronomical sunrise/sunset markers (`computeSunTimes`), directional wind arrows, strong-wind header icons, unified floating map date chip + `Now` icon, top-right Settings cog, `1×/2×/4×` playback speed, snap-on-release scrubbing, and `@cosmkiwi/anz-address-svelte@0.4.4`.
- [x] **Web Worker Session Isolation, SW Deploy Resilience & `?trace=1` (`v0.2.5`):** Synchronous `onMount`, memoized `wasmReady` with transient-failure retry, serialized `createSpatialWorkerController`, monotonic `sessionId` + `AbortController` + `inFlightCompute`, network-first HTML navigations in `sw.js`, and optional zero-overhead `?trace=1` logging (`WORKER-1`..`WORKER-6` in [ISSUES.md](ISSUES.md)).

---

## `v0.2.6` — Synoptic Station Plots, Live Pin Readouts & UX Polish (Shipped)

- [x] **Synoptic Station Plots on Map:** Population-scaled dots, Canvas2D vector weather glyphs (day/night sun, moon, cloud, rain), live °C temperatures, and tiered directional wind arrows (`≥ 20 km/h` slate, `≥ 40 km/h` amber double-chevron, `≥ 60 km/h` red gale) driven by zero-lag transferable `placeSamples` from the spatial Web Worker.
- [x] **Station Style Setting & Hover/Tap Mini-Card:** Settings (`⚙`) segmented toggle (`Compact` | `Codes` | `Names`, defaulting to `Codes`, persisted in `localStorage`) plus floating hover/tap station mini-card with live metrics and one-click `Pin`.
- [x] **Pinned Location UX & Live Scrubbing:** Always-visible weather/temp/wind icons on the map pin pill, dynamic `pinLiveSummary` + active-day Hi/Lo while scrubbing, one-click Unpin (`×`), and automatic region-default pinning when switching into `Forecast` with no pin.
- [x] **Scrubber Alignment, `f003` Start & New Favicon:** Start scrubber/playback at `f003` (first frame with GFS rain bands), keep native `<input type="range">` thumb synced to **Now** across Wave 1/2 streaming, fixed Hamilton (`HLZ`) & Queenstown (`ZQN`) Natural Earth coordinates, added part-sun/cloud `icon.svg` favicon, 15-hour expiry window, visible `v{APP_VERSION}` footer/modal badge, and `bun run dev:live` / `pack:local` scripts.

---

## `v0.2.7` – `v0.2.12` — Operational Reliability, Share Links & Dynamic OG Cards (Shipped)

- [x] **Cloudflare Cron Trigger → GitHub Actions `workflow_dispatch` (`v0.2.8`):** Separated scheduling from execution — `[triggers] crons = ["15 5,11,17,23 * * *"]` + `[observability] enabled = true` in `packages/worker/wrangler.toml` fires `ingest-gfs.yml` on the exact minute (`GFS_SOURCE=s3`, ~1m 32s for all 5 regions), persists `data/_cron_status.json` to R2 (surfaced in `GET /health?deep=1`), and throws on non-2xx so Cloudflare Cron Events flags failures red.
- [x] **Provider-Neutral GCP Cloud Run Job Fallback (`v0.2.7`):** Added multi-stage `deploy/gcp/Dockerfile`, `deploy/gcp/cloudbuild.yaml`, 5-region resilient `scripts/ingest-all.ts`, and `docs/gcp-cloud-run-ingest.md`, plus NOAA GCS mirror + S3 fallback (`--source auto|gcs|s3`) and 3-attempt exponential backoff retries.
- [x] **Automatic R2 Old-Run Pruning (`--retain-runs 4`):** Count-based retention in `publish-r2.ts` pruning only `YYYYMMDDTHHZ/` prefixes older than the latest 4 cycles after atomic `manifest.json` publication — explicitly protecting the active `runId`, `manifest.json`, and sibling region prefixes.
- [x] **One-Tap Error Retry, Deep `/health?deep=1` & Forecast Icon Alignment:** Added `Retry` button to the app's error banner, `GET /health?deep=1` (`no-store`) reporting `cronStatus` + per-region `runId`/`stale` across all 5 regions, and aligned Forecast day-card icons with 6-hour period rain thresholds.
- [x] **Shareable Forecast Links, Dual Local Time & Dynamic Weather-Mood OG Cards (`v0.2.9`–`v0.2.12`):** Rollover-safe `?place=MEL&t=2026-12-26T06Z&view=map` and `?lat=...&lon=...&label=...` share links from the Map pinned card, Forecast header, and every daily Forecast card; Natural Earth 1:10m Oceania timezone polygons (`cosmkiwi-spatial-core`) with dual local time display; edge-rewritten Open Graph `og:title` live weather stats + dynamic Cosm Kiwi weather-mood `og:image` (`og-sunny`, `og-wind`, `og-cloudy`, `og-snow`, `og-preview`); `cosm.kiwi` + GitHub footer links; and Service Worker `v3` cache eviction.

---

## `v0.3.0` — NZ Hydro & River Catchment Weather Intelligence (Shipped)

- [x] **Offline Catchment Compiler (`scripts/build-catchments.ts`):** Compiled 35 major NZ catchments (19 Hydro storage basins including upstream REC2 dissolves for Lake Pukaki, Tekapo, Ōhau, Benmore, Hāwea, Wānaka, Wakatipu, Te Anau, Manapōuri, Taupō, Tongariro, Waikaremoana, Coleridge, Cobb + 16 flood/civic river basins) from NIWA REC2 V5 / NZ Large Catchments (CC BY 4.0) using `@cosmkiwi/bun-polars@0.3.1` (`gridPolygonWeights()`, GeoParquet 1.1.0) and `@cosmkiwi/edge-spatial-wasm@0.3.1` (`simplifyWkb`), verified to `1.0 ± 1e-12` weight conservation and exact `CWX1` `(row, col)` alignment.
- [x] **Packer Catchment Sidecar (`packages/packer`):** Computes area-weighted `catchments.json` across `f003..f240` in `< 2 ms` per NZ run, publishes `data/{runId}/catchments.json` + atomic `data/nz/catchments.json` to R2, and exposes optional `catchmentsUrl` on `manifest.json`.
- [x] **Edge REST API & MCP Tool (`packages/worker`):** Added `GET /api/catchments` (`?group=hydro|river|all`, `?sort=h24|h72|h120|h240|name`, `?id=<slug>`) and MCP `nz_weather_catchment_forecast` (diacritic-insensitive fuzzy lookup + top-N wettest ranking) + updated `llms.txt` and `docs/edge-api-and-mcp.md`.
- [x] **NZ Catchments UI & Self-Healing Service Worker Cache (`packages/app`):** Added `Catchments` tab on NZ (`All | Hydro | River` filter, sortable table, expandable 10-day rainfall bar sparkline, `View on Map →` polygon highlight) and automatic/one-tap region `FRAME_CACHE` eviction on `CWX1` decode error or `Retry`.
- [x] **Offline Observed Gauge Sanity-Check (`scripts/check-catchment-gauges.ts`):** Standalone ORC AQUARIUS (`envdata.orc.govt.nz`) comparison helper for Clutha / Hāwea / Wānaka / Kawarau anchor sites.
- [x] **Wellies-Aligned Catchments Analytics (`v0.3.1`):** Lazy-loaded `@tanstack/svelte-table@9.3.8` + `@tanstack/charts@1.6.1` Catchments tab with 4 reactive KPI cards (Wettest Basin, non-overlapping 72h Rain Volume, Peak 3h Rain Input, Active Rain Watch), stacked 3-window basin chart (`0–24h` / `24–72h` / `3–10d`, Rainfall / Volume / Peak Rate), `Flat | By Scheme` grouping, row expand chevrons, `Expand All / Collapse All`, `Columns` toggle, `Copy TSV`, and `Export CSV`.

---

## `v0.3.x+` — Multi-Model, Low-Latency & Spatial Intelligence

- [ ] **Multi-Model Ingestion (ECMWF Open Data / ICON):** Leverage `grib`'s already-enabled `wasm-default` (`rust-aec` CCSDS + `hayro-jpeg2000`) to ingest ECMWF IFS 0.25° alongside NOAA GFS.
- [ ] **Sub-10-Second Per-Hour Ingest:** AWS Lambda in `us-east-1` subscribed to NOAA's public GFS SNS topic (`NewGFSObject`) publishing each forecast hour incrementally within 2–5 seconds of arrival.
- [ ] **TLA & River Catchment Spatial Intelligence (`@cosmkiwi/bun-polars`):** Pre-compiled sparse grid-to-TLA and REC2 river-catchment weight tables + `.graph.bin` upstream basin rainfall load watch (paired with observed regional council gauge telemetry).
- [ ] **Direct-to-GPU WebGL2 / WebGPU Renderer (`edge-spatial-wasm` → VRAM):** Thin zero-dependency GPU renderer (~5 KB gzip) uploading `verticesF32`, `earcut` triangle indices (`triangulatePolygonWkb`), instanced wind barbs, and `NetworkGraph` reachable river-edge masks straight to GPU vertex buffers (retaining Canvas2D solely for crisp labels) — unlocking 500k+ REC2 river reaches and catchments at 60 FPS.
- [ ] **Optional Renewable-Energy Planes & Sunny/Cloudy `SpellBar`:** Hub-height 80 m / 100 m wind (`UGRD`/`VGRD`) + solar irradiance (`DSWRF`) and total cloud cover (`TCDC`) published as a separate optional companion plane or Parquet stream (keeping the core 4-variable synoptic `CWX1` frame compact), unlocking a **Sunny / Partly Cloudy / Overcast** ribbon in `SpellBar` (distinguishing sunny drying/PV days from overcast dry spells).
- [ ] **Pressure Tendency (`ΔhPa/3h`) & Run-to-Run Model Comparison:** Compute 3-hour MSLP tendency directly from existing `CWX1` frames (zero new GRIB2 variables) and compare consecutive GFS cycles (`00Z` vs `06Z`) to surface forecast stability/drift.
- [ ] **Expanded MCP Analytical Tools:** Add higher-level agent tools (`nz_weather_forecast_timeline`, `nz_weather_rainfall_window`, `nz_weather_compare_points`, `nz_weather_nearest_grid_point`) so AI agents can query multi-day spells and multi-city comparisons without decoding binary frames.
- [ ] **2-m Surface Temperature, Freezing Level, Frost Windows & Terrain Adjustment:** Optional `TMP:2 m above ground` (and `HGT:0C isotherm` / `TMP:850 mb` for snow-level estimates) as a companion plane/v2 extension, plus optional lapse-rate elevation correction (`~6.5 °C / 1,000 m`) comparing actual elevation from the open **LINZ NZ DEM** against GFS's smoothed model terrain (`HGT:surface`) — unlocking a slim **frost-window indicator** in `SpellBar` for growers, explicitly labeled as *elevation-adjusted model estimates* distinct from raw grid values and station observations.
- [ ] **Offline Broadcast & Social Video Export (`CWX1` → `ffmpeg` / Blender `EEVEE Next`):** Deterministic offline video lane reading the same `CWX1` frames to generate 1080p/4K 60 FPS forecast clips (headless 2D/2.5D via `ffmpeg`, or 3D broadcast flythroughs over LINZ DEM terrain via headless Blender `EEVEE Next` + 2D Skia/CUDA HUD compositing).
- [ ] **`v1.0.0` Format Freeze & `CWX2` Migration Path:** Freeze `CWX1` v1.0 binary layout and `manifest.json` v1.0 schema with long-term backwards compatibility guarantees, and design self-describing `CWX2` header fields (`profileId`, `schemaId`) for future multi-region / multi-plane extensions.
