# `@cosmkiwi/nz-weather`

> **Experimental (`0.x`):** APIs and schemas are stabilizing ahead of `v1.0.0`.  
> **Model Resolution Notice:** Data represents an interpolated **0.25° NOAA GFS numerical model grid** (~21 × 28 km at 41°S) — **not** terrain-adjusted local forecasts or station observations.

High-signal, zero-bloat New Zealand & Tasman Sea synoptic weather infrastructure: streaming NOAA GFS 0.25° byte-range ingestion, compact `CWX1` binary frames on Cloudflare R2, a Cloudflare Worker REST + MCP edge API, and a 60 FPS Svelte 5 PWA powered by [`@cosmkiwi/edge-spatial-wasm`](https://github.com/CosmKiwi/bun-polars) and [`@cosmkiwi/anz-address-svelte`](https://github.com/CosmKiwi/anz-address).

- **Guides:** [Wire Format (`CWX1`)](docs/wire-format.md) · [Edge API & MCP](docs/edge-api-and-mcp.md) · [Packer & Self-Hosting](docs/packer-and-self-hosting.md)
- **Design & Milestones:** [ARCHITECTURE.md](ARCHITECTURE.md) · [ROADMAP.md](ROADMAP.md) · [ISSUES.md](ISSUES.md)
- **API & LLM Docs:** [Docs Site](https://cosmkiwi.github.io/nz-weather/) · [`llms.txt`](https://cosmkiwi.github.io/nz-weather/llms.txt) · [`llms-full.txt`](https://cosmkiwi.github.io/nz-weather/llms-full.txt) · [AGENTS.md](AGENTS.md)

---

## Pipeline Overview

```mermaid
flowchart LR
  S3["NOAA GFS 0.25° S3\n(.idx + HTTP 206 Range)"] --> Rust["grib2-crop (Rust)\n+ packages/packer"]
  Rust --> R2["Cloudflare R2\n(gzip CWX1 + atomic manifest.json)"]
  R2 --> Worker["packages/worker\n(/data, /api/point, /mcp, /llms.txt)"]
  R2 --> App["packages/app (Svelte 5 PWA)\n@cosmkiwi/edge-spatial-wasm\n+ @cosmkiwi/anz-address-svelte"]
```

---

## Packages

| Package | Directory | Role |
| :--- | :--- | :--- |
| **`@cosmkiwi/nz-weather`** | `packages/core` | Zero-dependency TypeScript ESM `CWX1` binary codec, `WeatherManifest` types, `NZ_REGION` spec, 6-hr precip combiner, and wind vector helpers. |
| **`@cosmkiwi/nz-weather-pack`** | `packages/packer` | Bun CLI + pure-Rust `grib2-crop` binary: parses `.idx`, pulls 4 GRIB2 variables via HTTP `206`, normalizes 3-hr precip, encodes `CWX1`, and publishes atomically to R2. |
| **`@cosmkiwi/nz-weather-worker`** | `packages/worker` | Cloudflare Worker serving immutable R2 frames (`/data/*`), `/api/point` bilinear forecasts, JSON-RPC 2.0 `/mcp`, and `/llms.txt`. |
| **`@cosmkiwi/nz-weather-app`** | `packages/app` | Offline-ready Svelte 5 PWA rendering 60 FPS Canvas2D isobars, 6-hr rain wash, Southern Hemisphere wind barbs, and zero-API-key NZ address pinning. |

---

## Highlights (`v0.1.0`)

- **Streaming 10-Day GFS Ingest:** Parallel 6-hour-pair packer (`f000..f240`, 81 frames) skipping ~99.4% of global GRIB2 files via `.idx` + HTTP `206` Range requests, decoded in pure Rust (`grib 0.21.1` `wasm-default`, zero C/Fortran deps), normalized to 3-hr incremental precip, and published atomically to R2 (`gzip` default).
- **60 FPS Synoptic Engine:** Web Worker powered by `@cosmkiwi/edge-spatial-wasm@0.2.8` (`verticesF32` zero-copy `Transferable` handoff) rendering MetVUW-style 6-hr rainfall wash, meridian-anchored smooth 4 hPa red isobars, synoptic `H`/`L` centers, and stride-thinned Southern Hemisphere WMO wind barbs.
- **NZ-First Time Navigation & Interaction Polish:** Natural-language `TimeJump` popover (`tomorrow 6pm`, `Sat morning`, `25/12`, `d0`/`d1`, `+24h`, DST-safe `Pacific/Auckland`), clickable NZ midnight day ticks, velocity-gated magnetic scrubber detents (frictionless fast scrub, gentle slow snap), and fixed-width `tabular-nums` perf telemetry.
- **Zero-API-Key Address Pinning & Kiosk Resilience:** Local NZ address search via `@cosmkiwi/anz-address-svelte`, antimeridian-safe Chatham Islands support (`-176.55° == 183.45°`), scoped offline PWA service worker (`sw.js`), `visibilitychange` auto-pause, and 15-minute background `manifest.json` refresh.
- **Edge REST, MCP & Agent Docs:** Zero-WASM `/api/point`, JSON-RPC 2.0 `/mcp` (`nz_weather_manifest`, `nz_weather_point_forecast`), `/llms.txt`, and GitHub Pages TypeDoc site.

---

## Quick Start

### 1. Build `grib2-crop` & Pack a Live 10-Day GFS Run
```bash
bun install
bun run build:grib2-crop
bun run pack:run --max-hour 240 --concurrency 6 --bundle
```

### 2. Run the Synoptic Viewer Locally
```bash
bun run dev:app
# Open http://localhost:5173 (serves /data/* directly from out/run/)
```

### 3. Query the Edge REST API & MCP Server
```bash
# Point forecast (Wellington, +6h)
curl "https://<your-worker>/api/point?lat=-41.2865&lon=174.7762&hour=6"

# MCP tools/call (JSON-RPC 2.0)
curl -X POST "https://<your-worker>/mcp" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"nz_weather_point_forecast","arguments":{"lat":-41.2865,"lon":174.7762,"hour":6}}}'
```

---

## Verification

```bash
bun test                                                              # 47 Bun tests (core, packer, worker, app, consistency)
cargo test --manifest-path packages/packer/crates/grib2-crop/Cargo.toml # 3 Rust tests
bun run typecheck                                                     # tsc across core, packer, worker + Vite PWA build
```

---

## Licensing & Attribution

- **Code:** MIT License.
- **Weather Data:** Sourced from NOAA/NCEP GFS 0.25° (`noaa-gfs-bdp-pds`), Public Domain.
- **Address Pinning (`packages/app`):** Powered by `@cosmkiwi/anz-address-svelte`. Contains data sourced from the LINZ Data Service licensed for reuse under CC BY 4.0.
