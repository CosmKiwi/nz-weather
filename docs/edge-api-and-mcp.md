# Edge API & MCP Guide (`@cosmkiwi/nz-weather-worker`)

`packages/worker` is a lightweight Cloudflare Worker backed by an R2 bucket (`WEATHER_BUCKET`). It mirrors static `CWX1` artifacts, serves zero-WASM edge point forecasts, exposes a JSON-RPC 2.0 MCP server for AI agents, and serves `/llms.txt`.

---

## Endpoints Summary

| Route | Method | Cache-Control | Description |
| :--- | :--- | :--- | :--- |
| `/data/manifest.json` | `GET`, `HEAD` | `public, max-age=60` | Latest atomic `WeatherManifest` (`runId`, `issuedAt`, `expiresAt`, frames). |
| `/data/{runId}/f{FFF}.bin` | `GET`, `HEAD` | `public, max-age=31536000, immutable` | Pre-compressed (`gzip`) `CWX1` binary frame. |
| `/data/{runId}/run.bin` | `GET`, `HEAD` | `public, max-age=31536000, immutable` | Optional concatenated 10-day `CWX1` bundle. |
| `/api/point` | `GET` | `public, max-age=60` | Bilinearly interpolated model-grid point forecast. |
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

## 3. MCP Server (`POST /mcp`)

Implements JSON-RPC 2.0 (`initialize`, `tools/list`, `tools/call`) with two tools:

| Tool | Arguments | Returns |
| :--- | :--- | :--- |
| `nz_weather_manifest` | `{}` | Full `WeatherManifest` JSON (`runId`, `issuedAt`, `expiresAt`, available frames, provenance). |
| `nz_weather_point_forecast` | `{ lat: number, lon: number, hour?: number }` | Same interpolated 0.25° model-grid forecast JSON as `GET /api/point`. |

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
