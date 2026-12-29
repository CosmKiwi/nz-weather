# Third-Party Notices — `@cosmkiwi/nz-weather`

This repository (`@cosmkiwi/nz-weather`) is licensed under the **MIT License** ([LICENSE](./LICENSE)).

It incorporates or consumes the following third-party open data and open-source software:

---

## Data Sources

1. **NOAA/NCEP Global Forecast System (GFS 0.25°)**
   - **Source:** `noaa-gfs-bdp-pds` (AWS Open Data / NOAA National Centers for Environmental Prediction)
   - **License:** Public Domain (U.S. Government work)
   - **Usage:** Numerical weather prediction grids (`PRMSL`, `UGRD`, `VGRD`, `APCP`, `TMP`, `TCDC`) cropped and quantized into `CWX1` frames.

2. **Natural Earth 1:10m Land, Populated Places & Time Zones**
   - **Source:** https://www.naturalearthdata.com/
   - **License:** Public Domain (CC0)
   - **Usage:** Offline-compiled NZ, Chatham Islands, Australia, and SW Pacific coastlines, zoom-tiered place stations, and timezone polygons in `packages/app`.

3. **LINZ Data Service (via `@cosmkiwi/anz-address-svelte`)**
   - **Source:** Land Information New Zealand (LINZ) NZ Street Address dataset
   - **License:** [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)
   - **Usage:** Optional address-pinning autocomplete in `packages/app` (`@cosmkiwi/nz-weather-app`). Not bundled in `@cosmkiwi/nz-weather` (`packages/core`).

4. **NIWA *NZ Large Catchments* & *River Environment Classification (REC2 V5)* Watersheds**
   - **Source:** National Institute of Water and Atmospheric Research (NIWA / Earth Sciences New Zealand) — `NZ_Large_Catchments` and `REC2_Layers` ArcGIS Open Data FeatureServers (`https://data-niwa.opendata.arcgis.com/`)
   - **License:** [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)
   - **Usage:** Offline-compiled into exact `cos(lat)`-weighted GFS grid-to-catchment sparse weights (`packages/packer/data/nz-catchments-weights.json`) and simplified catchment boundary outlines (`packages/app/src/map/catchments.ts`) via `@cosmkiwi/bun-polars` and `@cosmkiwi/edge-spatial-wasm`. Not bundled in `@cosmkiwi/nz-weather` (`packages/core`).

---

## Key Open-Source Dependencies

- **`@cosmkiwi/edge-spatial-wasm`** (`packages/app` runtime, `packages/core` dev/test only) — MIT License.
- **`@cosmkiwi/anz-address-svelte`** (`packages/app`) — MIT License.
- **`grib` (`0.21.1`, `wasm-default` including `hayro-jpeg2000`, `rust-aec`, `png`)** (`packages/packer/crates/grib2-crop`) — Dual-licensed under MIT / Apache-2.0.
- **Svelte 5 & Vite** (`packages/app`) — MIT License.

`@cosmkiwi/nz-weather` (`packages/core`) has **zero** runtime dependencies.
