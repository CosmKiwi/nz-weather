# `@cosmkiwi/nz-weather`

> **Experimental (`0.x`):** APIs and schemas are stabilizing ahead of `v1.0.0`.  
> **Model Resolution Notice:** Data represents an interpolated **0.25° NOAA GFS numerical model grid** (~21 × 28 km at 41°S; `0.50°` on the Oceania synoptic overview) — **not** terrain-adjusted local forecasts or station observations.

High-signal, zero-bloat New Zealand, Australia & South-West Pacific weather infrastructure: streaming NOAA GFS 0.25° byte-range ingestion, compact 6-plane `CWX1` binary frames on Cloudflare R2, a Cloudflare Worker REST + MCP edge API, and a 60 FPS Svelte 5 PWA powered by [`@cosmkiwi/edge-spatial-wasm`](https://github.com/CosmKiwi/bun-polars) and [`@cosmkiwi/anz-address-svelte`](https://github.com/CosmKiwi/anz-address).

- **Live App & API:** [cosm.kiwi/nz-weather](https://cosm.kiwi/nz-weather/) · [`/api/point`](https://cosm.kiwi/nz-weather/api/point?lat=-41.29&lon=174.78&hour=6) · [`/api/catchments`](https://cosm.kiwi/nz-weather/api/catchments?group=hydro&sort=h72) · [`/llms.txt`](https://cosm.kiwi/nz-weather/llms.txt)
- **Guides:** [Wire Format (`CWX1`)](docs/wire-format.md) · [Edge API & MCP](docs/edge-api-and-mcp.md) · [Packer & Self-Hosting](docs/packer-and-self-hosting.md)
- **Design & Milestones:** [ARCHITECTURE.md](ARCHITECTURE.md) · [ROADMAP.md](ROADMAP.md) · [ISSUES.md](ISSUES.md)
- **API & LLM Docs:** [Docs Site](https://cosmkiwi.github.io/nz-weather/) · [`llms.txt`](https://cosmkiwi.github.io/nz-weather/llms.txt) · [`llms-full.txt`](https://cosmkiwi.github.io/nz-weather/llms-full.txt) · [AGENTS.md](AGENTS.md)

---

## Pipeline Overview

```mermaid
flowchart LR
  S3["NOAA GFS 0.25° S3\n(.idx + HTTP 206 Range)"] --> Rust["grib2-crop batch (Rust)\n+ packages/packer"]
  Rust --> R2["Cloudflare R2\n(gzip 6-plane CWX1 + atomic manifest.json)"]
  R2 --> Worker["packages/worker\n(/data, /api/point, /mcp, /llms.txt)"]
  R2 --> App["packages/app (Svelte 5 PWA)\n@cosmkiwi/edge-spatial-wasm\n+ @cosmkiwi/anz-address-svelte"]
```

---

## Packages

| Package | Directory | Role |
| :--- | :--- | :--- |
| **`@cosmkiwi/nz-weather`** | `packages/core` | Zero-dependency TypeScript ESM `CWX1` binary codec (4-plane & 6-plane), `WeatherManifest` types, 5 region profiles (`oceania`, `au-west`, `au-east`, `nz`, `sw-pacific`), 6-hr precip combiner, and wind helpers. |
| **`@cosmkiwi/nz-weather-pack`** | `packages/packer` | Bun CLI + pure-Rust `grib2-crop batch` binary: parses `.idx`, pulls 6 GRIB2 variables via HTTP `206`, normalizes 3-hr precip/temp/cloud, encodes `CWX1`, and publishes atomically to R2. |
| **`@cosmkiwi/nz-weather-worker`** | `packages/worker` | Cloudflare Worker serving immutable R2 frames (`/data/{region}/*`), `/api/point` bilinear forecasts (auto-detecting region), JSON-RPC 2.0 `/mcp`, and `/llms.txt`. |
| **`@cosmkiwi/nz-weather-app`** | `packages/app` | Offline-ready Svelte 5 PWA with `Forecast \| Map` views, 60 FPS Canvas2D synoptic maps, `SpellBar` (Rain, Wind, Sun/Cloud), `📍 My Location`, and zero-API-key ANZ address search. |

---

## Highlights (`v0.3.0`)

- **NZ Hydro & River Catchment Intelligence (`@cosmkiwi/bun-polars@0.3.1`):** 66 curated New Zealand hydro storage basins (Waitaki, Pukaki, Tekapo, Ōhau, Benmore, Clutha, Hāwea, Wānaka, Wakatipu, Manapōuri, Te Anau, Taupō, etc.) and flood/civic river catchments (NIWA REC2 V5, CC BY 4.0) pre-compiled via `gridPolygonWeights()` (`cos(lat)`-weighted) with shared-arc topology-preserving outlines, emitting `catchments.json` in `< 4 ms` per run, served via `GET /api/catchments`, MCP `nz_weather_catchment_forecast`, and an interactive `Catchments` analytics tab.

- **5-Region Oceania Coverage:** Switch seamlessly between **`Oceania`** (`0.50°` synoptic overview from Perth to the Cook Islands), **`AU West`**, **`AU East`** (Hobart to Cape York), **`NZ`** (including antimeridian-safe Chatham Islands), and **`Pacific`** (New Caledonia, Vanuatu, Fiji, Tonga, Samoa, Niue, Tuvalu, Cook Islands).
- **Streaming 10-Day GFS Ingest (`grib2-crop batch`):** Parallel 6-hour-pair packer (`f000..f240`, 81 frames) skipping ~99% of global GRIB2 files via `.idx` + HTTP `206` Range requests, decoded in-memory via a pooled pure-Rust `grib2-crop batch` worker (`grib 0.21.1` `wasm-default`, zero C/Fortran deps), encoding 6-plane `CWX1` (`prmsl`, `u10`, `v10`, `apcp`, `tmp2m`, `tcdc`) and publishing atomically to R2 (`gzip` default).
- **60 FPS Synoptic Engine & `1×–8×` Pan/Zoom:** Web Worker powered by `@cosmkiwi/edge-spatial-wasm@0.2.8` (`verticesF32` zero-copy `Transferable` handoff) rendering MetVUW-style 6-hr rainfall wash, smooth 4 hPa red isobars, `H`/`L` centers, zoom-adaptive Southern Hemisphere WMO wind barbs, Natural Earth 1:10m coastline (`279` polygons, `23.1 KB` gz, offscreen-cached), and zoom-tiered place & Pacific country labels (`86` cities/towns).
- **Everyday `Forecast | Map` Mode, `TimeJump` & `SpellBar`:** Top-level `Forecast | Map` toggle with swipeable 10-day daily cards (Morning/Afternoon/Evening/Overnight, Hi/Lo °C, rain mm, km/h wind, `View on Map →`), `📍 My Location` geolocation + reverse-geocoding, ANZ address search (`<AddressComplete country="anz" mode="edge" />`), natural-language `TimeJump`, velocity-gated magnetic day ticks, and horizontal **Rain / Wind / Sun-Cloud `SpellBar`**.
- **Single-Origin Edge REST, MCP & Agent Docs:** Zero-WASM Cloudflare Worker serving `https://cosm.kiwi/nz-weather/` (`[assets]` PWA, `/data/*`, `/api/point`, JSON-RPC 2.0 `/mcp`, `/llms.txt`) plus GitHub Pages TypeDoc site.

---

## Quick Start

### 1. Build `grib2-crop` & Pack a Live GFS Run
```bash
bun install
bun run build:grib2-crop
bun run pack:run --region oceania --max-hour 48 --concurrency 6 --out out/run/oceania
bun run pack:run --region nz --max-hour 240 --concurrency 6 --bundle --out out/run/nz
```

### 2. Run the App Locally
```bash
bun run dev:app
# Open http://localhost:5173 (serves /data/{region}/* directly from out/run/)
```

### 3. Query the Edge REST API & MCP Server
```bash
# Point forecast (Wellington, +6h — includes tmp2mC and tcdcPct)
curl "https://cosm.kiwi/nz-weather/api/point?lat=-41.2865&lon=174.7762&hour=6"

# NZ hydro & river catchments (top wettest over 72h, or single-basin 10-day series)
curl "https://cosm.kiwi/nz-weather/api/catchments?group=hydro&sort=h72"
curl "https://cosm.kiwi/nz-weather/api/catchments?id=pukaki"

# MCP tools/call (JSON-RPC 2.0)
curl -X POST "https://cosm.kiwi/nz-weather/mcp" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"nz_weather_catchment_forecast","arguments":{"name":"Pukaki"}}}'
```

---

## Verification

```bash
bun test                                                              # 66 Bun tests (core, packer, worker, app, consistency)
cargo test --manifest-path packages/packer/crates/grib2-crop/Cargo.toml # 4 Rust tests
bun run typecheck                                                     # core build + tsc across all packages + Vite PWA build
```

---

## Licensing & Attribution

- **Code:** [MIT License](./LICENSE) (see [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md) for bundled/runtime notices).
- **Weather Data:** Sourced from NOAA/NCEP GFS 0.25° (`noaa-gfs-bdp-pds`), Public Domain.
- **Basemap Coastline & Place Labels (`packages/app`):** Made with [Natural Earth](https://www.naturalearthdata.com/) 1:10m Land & Populated Places, Public Domain (CC0).
- **Address Pinning (`packages/app`):** Powered by `@cosmkiwi/anz-address-svelte`. Contains NZ data sourced from the LINZ Data Service (CC BY 4.0) and Australian G-NAF address data (Geoscape / Commonwealth of Australia, CC BY 4.0).
