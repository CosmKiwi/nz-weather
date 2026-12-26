# Multi-stage linux/amd64 container for @cosmkiwi/nz-weather GFS -> R2 Cloud Run Job.
# Build from repo root:
#   docker build --platform linux/amd64 -f deploy/gcp/Dockerfile -t nz-weather-ingest .

# ── Stage 1: Compile pure-Rust grib2-crop helper (zero C/Fortran deps) ──
FROM rust:1-slim AS rust-builder
WORKDIR /build
COPY packages/packer/crates/grib2-crop ./packages/packer/crates/grib2-crop
RUN cargo build --release --manifest-path packages/packer/crates/grib2-crop/Cargo.toml

# ── Stage 2: Lean Bun runtime (core + packer only; skips packages/app & worker) ──
FROM oven/bun:1-slim AS runtime
WORKDIR /app

# Copy compiled grib2-crop binary to the exact path expected by packages/packer
COPY --from=rust-builder \
  /build/packages/packer/crates/grib2-crop/target/release/grib2-crop \
  /app/packages/packer/crates/grib2-crop/target/release/grib2-crop

# Minimal workspace manifest containing only core + packer
COPY packages/core/package.json ./packages/core/package.json
COPY packages/packer/package.json ./packages/packer/package.json
RUN printf '{"name":"nz-weather-ingest","private":true,"workspaces":["packages/core","packages/packer"]}\n' > package.json \
  && bun install --production

# Copy TypeScript sources and build @cosmkiwi/nz-weather dist/ entry (matches package.json exports)
COPY packages/core/src ./packages/core/src
COPY packages/packer/src ./packages/packer/src
COPY scripts/ingest-all.ts ./scripts/ingest-all.ts
RUN bun build packages/core/src/index.ts --outdir packages/core/dist --target bun

ENV GFS_SOURCE=auto
ENV INGEST_MAX_HOUR=240
ENV INGEST_CONCURRENCY=8
ENV RETAIN_RUNS=4

ENTRYPOINT ["bun", "run", "scripts/ingest-all.ts"]
