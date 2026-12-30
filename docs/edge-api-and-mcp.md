# Edge API & MCP Guide (`@cosmkiwi/nz-weather-worker`)

`packages/worker` is a lightweight Cloudflare Worker backed by an R2 bucket (`WEATHER_BUCKET`). It mirrors static `CWX1` artifacts, serves zero-WASM edge point forecasts, exposes a JSON-RPC 2.0 MCP server for AI agents, and serves `/llms.txt`.

---

## Endpoints Summary

| Route | Method | Cache-Control | Description |
| :--- | :--- | :--- | :--- |
| `/data/manifest.json` | `GET`, `HEAD` | `public, max-age=60` | Latest atomic `WeatherManifest` (`runId`, `issuedAt`, `expiresAt`, frames). |
| `/data/{runId}/f{FFF}.bin` | `GET`, `HEAD` | `public, max-age=31536000, immutable` | Pre-compressed (`gzip`) `CWX1` binary frame. |
| `/data/{runId}/run.bin` | `GET`, `HEAD` | `public, max-age=31536000, immutable` | Optional concatenated 10-day `CWX1` bundle. |
| `/data/nz/catchments.json` | `GET`, `HEAD` | `public, max-age=60` | Latest NZ area-weighted catchment forecast sidecar (`CatchmentsPayload`). |
| `/api/point` | `GET` | `public, max-age=60` | Bilinearly interpolated model-grid point forecast. |
| `/api/catchments` | `GET` | `public, max-age=60` | Filtered/sorted NZ hydro & river catchment rainfall summaries, or single-ID 10-day time series. |
| `/mcp` | `POST` | — | JSON-RPC 2.0 Model Context Protocol endpoint. |
| `/llms.txt` | `GET` | `public, max-age=3600` | Concise Markdown reference for LLMs & coding agents. |
| `/llms-full.txt` | `GET` | — | `302` redirect to full hosted Markdown bundle on GitHub Pages. |

All routes emit permissive CORS headers (`Access-Control-Allow-Origin: *`).

---

## 1. Static R2 Mirror (`/data/*`)

- Keys are validated by `isSafeDataKey()` — any `..` segment, backslash, empty segment, or ASCII control character returns `400` with zero R2 calls.
- `HEAD /data/*` calls `WEATHER_BUCKET.head(key)` and returns `Content-Length`, `Content-Encoding`, `Cache-Control`, and `ETag` without streaming body bytes.
- Frames are stored with `Content-Encoding: gzip` by default so browsers transparently decompress `fetch()` into raw `CWX1` bytes while the Worker can also decompress them via `DecompressionStream("gzip")` for `/api/point` and `/mcp`.

---

## 2. Point Forecast REST API (`GET /api/point`)

**Query Parameters:**
- `lat` *(required)*: WGS84 latitude (`-52.0` to `-28.0` for NZ).
- `lon` *(required)*: WGS84 longitude (`150.0..180.0` or `-180.0..-170.0` — negative longitudes like Chatham Islands `-176.55` are automatically wrapped to `183.45` across the antimeridian).
- `hour` *(optional, default `0`)*: Forecast lead time in hours (`0..240`). Snaps to the nearest available 3-hour step in `manifest.json`.

Missing or blank `lat`, `lon`, or `hour` return `400` immediately with zero R2 reads. Coordinates outside grid bounds return `400`.

```bash
curl "https://<your-worker>/api/point?lat=-41.2865&lon=174.7762&hour=6"
```

**Response:**
```json
{
  "runId": "20261219T06Z",
  "region": "NZ",
  "issuedAt": "2026-12-19T06:00:00.000Z",
  "updatedAt": "2026-12-19T12:31:05.000Z",
  "expiresAt": "2026-12-19T18:00:00.000Z",
  "stale": false,
  "forecastHour": 6,
  "validAt": "2026-12-19T12:00:00.000Z",
  "coordinate": { "lat": -41.2865, "lon": 174.7762 },
  "estimate": {
    "prmslHpa": 1003.1,
    "windKnots": 14.4,
    "windMs": 7.4,
    "windFromDeg": 302,
    "rain3HrMm": 0.0,
    "rain6HrMm": 0.0
  },
  "source": {
    "model": "NOAA GFS 0.25deg",
    "provider": "NOAA/NCEP",
    "bucket": "noaa-gfs-bdp-pds",
    "license": "Public Domain",
    "resolutionDeg": 0.25,
    "disclaimer": "Interpolated 0.25deg numerical model grid (~21x28 km at 41S); not terrain-adjusted or station observations."
  }
}
```

### Freshness (`stale`) Semantics
- `issuedAt`: NOAA GFS cycle initialization timestamp (`00Z`, `06Z`, `12Z`, `18Z`).
- `updatedAt`: UTC timestamp when `manifest.json` was published.
- `expiresAt`: Operational freshness deadline (`issuedAt + 12h`).
- `stale`: `true` when `Date.now() > Date.parse(expiresAt)`. Stale runs still return valid forecast data so clients can display a clear staleness warning rather than failing silently.

---

## 3. NZ Catchment Forecast REST API (`GET /api/catchments`)

Serves pre-computed `cos(lat)`-weighted 0.25° GFS rainfall and 2-m temperature estimates across 66 major New Zealand hydro storage basins (Waitaki, Lake Pukaki, Lake Tekapo, Lake Ōhau, Lake Benmore, Clutha / Mata-Au, Lake Hāwea, Lake Wānaka, Lake Wakatipu, Lake Manapōuri, Lake Te Anau, Lake Taupō, etc.) and flood/civic river catchments (NIWA REC2 V5, CC BY 4.0). Each catchment includes `parentId` (for 3-level watershed nesting such as `pukaki -> benmore -> waitaki`), `areaKm2` + `exclusiveAreaKm2`, and both inclusive (`volumesMm3`) and additive exclusive/incremental (`exclusiveVolumesMm3`) rainwater volumes (`Mm³`).

**Query Parameters:**
- `group` *(optional, default `all`)*: `all`, `hydro`, or `river`.
- `sort` *(optional, default `h72`)*: `h24`, `h72`, `h120`, `h240`, or `name`.
- `id` *(optional)*: Catchment slug (e.g. `pukaki`, `waitaki`, `clutha`, `wairoa-hb`). When set, returns the full 10-day 3-hourly `precipMm` + `tmp2mC` time series for that catchment (`404` if unknown).

```bash
curl "https://<your-worker>/api/catchments?group=hydro&sort=h72"
curl "https://<your-worker>/api/catchments?id=pukaki"
```

---

## 4. MCP Server (`POST /mcp`)

Implements JSON-RPC 2.0 (`initialize`, `tools/list`, `tools/call`) with three tools:

| Tool | Arguments | Returns |
| :--- | :--- | :--- |
| `nz_weather_manifest` | `{ region?: string }` | Full `WeatherManifest` JSON (`runId`, `issuedAt`, `expiresAt`, available frames, provenance). |
| `nz_weather_point_forecast` | `{ lat: number, lon: number, hour?: number, region?: string }` | Same interpolated 0.25° model-grid forecast JSON as `GET /api/point`. |
| `nz_weather_catchment_forecast` | `{ id?: string, name?: string, group?: "all"\|"hydro"\|"river", window?: "24h"\|"72h"\|"120h"\|"240h", limit?: number }` | Single catchment 10-day time series (by `id` or diacritic-insensitive fuzzy `name`) or top `limit` wettest NZ catchments over `window`. |

```bash
curl -X POST "https://<your-worker>/mcp" \
  -H "Content-Type: application/json" \
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "tools/call",
    "params": {
      "name": "nz_weather_point_forecast",
      "arguments": { "lat": -43.95, "lon": -176.55, "hour": 6 }
    }
  }'
```

**Error Codes:**
- `-32700`: Invalid JSON body (`HTTP 400`).
- `-32601`: Unknown JSON-RPC method or unknown tool name.
- Tool-level validation or out-of-bounds errors return `result.isError: true` with a plain-text explanation.
