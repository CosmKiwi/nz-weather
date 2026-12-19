# Packer & Self-Hosting Guide (`@cosmkiwi/nz-weather-pack`)

`packages/packer` fetches only the 4 required variables from NOAA GFS 0.25° on AWS S3 (`noaa-gfs-bdp-pds`) using `.idx` byte-range requests, decodes and crops them with the pure-Rust `grib2-crop` helper, normalizes precipitation into uniform 3-hour buckets, encodes `CWX1` frames, and publishes atomically to Cloudflare R2.

---

## 1. Prerequisites & Building `grib2-crop`

- **Bun** `>= 1.2`
- **Rust** (`stable`, zero C/Fortran dependencies — `grib 0.21.1` builds with `wasm-default` pure-Rust codecs)

```bash
bun install
bun run build:grib2-crop
```

This compiles `packages/packer/crates/grib2-crop/target/release/grib2-crop` (`.exe` on Windows) with thin LTO and stripped symbols.

---

## 2. Running the Packer CLI

```bash
# Quick 24-hour local dev pack (9 frames -> out/run/)
bun run pack:run --max-hour 24

# Full 10-day forecast (81 frames + concatenated run.bin bundle)
bun run pack:run --max-hour 240 --concurrency 6 --bundle

# Full 10-day pack + atomic publish to Cloudflare R2 (gzip default)
bun run pack:run --max-hour 240 --concurrency 8 --bundle --publish-r2
```

### CLI Flags

| Flag | Default | Description |
| :--- | :--- | :--- |
| `--max-hour <N>` | `240` | Maximum 3-hourly forecast step (`f000..f{N}`). Cycle discovery checks that `f{N}.idx` is published before starting. |
| `--concurrency <N>` | `6` | Number of 6-hour pairs (`[3,6]`, `[9,12]`, …) processed concurrently. |
| `--out <dir>` | `out/run` | Local output directory for `{runId}/f{FFF}.bin` and `manifest.json`. |
| `--bundle` | `false` | Also emit `{runId}/run.bin` (concatenation of all frames in ascending hour order). |
| `--write-br` | `false` | Emit local `.bin.br` Brotli sidecars alongside raw `CWX1` files. |
| `--publish-r2` | `false` | Atomically upload all frames (+ bundle) and `data/manifest.json` (last) to Cloudflare R2. |
| `--r2-encoding <enc>` | `gzip` | Transport encoding for R2 uploads: `gzip` (recommended for Worker `/api/point` + browser compatibility), `br` (static-only R2), or `identity`. |

---

## 3. Self-Hosting on Cloudflare R2 + Workers

### Step 1: Create the R2 Bucket & API Token
1. Create an R2 bucket (default name: `nz-weather-data`).
2. Create an R2 S3-compatible API token with Object Read & Write permissions on that bucket.
3. Export credentials locally (or add as GitHub repository secrets for `.github/workflows/ingest-gfs.yml`):
   ```bash
   export R2_ACCOUNT_ID="<cloudflare-account-id>"
   export R2_ACCESS_KEY_ID="<r2-access-key-id>"
   export R2_SECRET_ACCESS_KEY="<r2-secret-access-key>"
   export R2_BUCKET="nz-weather-data"
   ```

### Step 2: Deploy `packages/worker`
Update `bucket_name` in `packages/worker/wrangler.toml` if needed, then deploy:
```bash
bun run --cwd packages/worker deploy
```

### Step 3: Build & Host the PWA (`packages/app`)
Point `VITE_DATA_BASE_URL` at your Worker's `/data` URL and build the static bundle (deployable to Cloudflare Pages, Workers Static Assets, or any static host):
```bash
VITE_DATA_BASE_URL="https://<your-worker>/data" bun run build:app
```

---

## 4. Automated 6-Hour Ingest (`.github/workflows/ingest-gfs.yml`)

The included GitHub Actions workflow runs 4× daily (`45 4,10,16,22 * * *` UTC — right after NOAA's `00Z`/`06Z`/`12Z`/`18Z` GFS cycles finish publishing) and supports manual `workflow_dispatch`:
- Caches `grib2-crop` compilation via `Swatinem/rust-cache@v2`.
- Packs all 81 frames (`f000..f240`) + `run.bin` in ~30–40 seconds.
- Publishes atomically to R2 (`data/manifest.json` uploaded last so clients never see a partial run).

For sub-10-second per-hour live ingestion, deploy the same packer logic in an AWS Lambda in `us-east-1` subscribed to NOAA's public GFS SNS topic (`arn:aws:sns:us-east-1:123901341784:NewGFSObject`).
