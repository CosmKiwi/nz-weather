# Issues Register — `@cosmkiwi/nz-weather`

Audit register tracking peer-review findings from initial v0.1 implementation through resolution and verification.

**Legend:** `[ ]` Open · `[x]` Cleared (with verification note)

---

## P0 — Production-Breaking Bugs

- [x] **P0-1: Worker `/api/point` and `/mcp` crash on live Brotli-compressed R2 frames**
  - **Files:** `packages/packer/src/publish-r2.ts`, `packages/packer/src/cli.ts`, `packages/worker/src/index.ts`, `.github/workflows/ingest-gfs.yml`, `docs/wire-format.md`
  - **Root Cause:** `publish-r2.ts` defaults to `encoding: "br"` (`Content-Encoding: br`). `R2Bucket.get()` returns raw compressed bytes, and `readRawFrameBytes()` in `packages/worker/src/index.ts` only decompresses `"gzip"`, causing `decodeCWX1()` to throw `"Invalid CWX1 magic header"` on live `/api/point` and `/mcp` calls.
  - **Resolution:** Switched default R2 upload encoding to `"gzip"` in `publish-r2.ts` and `cli.ts`, updated `readRawFrameBytes()` to support `DecompressionStream("gzip")` from either `obj.body` or `arrayBuffer()` (with an explicit error if `br` is encountered), updated `docs/wire-format.md`, and verified end-to-end with real gzip-encoded R2 frames in `packages/worker/test/worker.test.ts` and `packages/packer/test/publish-r2.test.ts`.

- [x] **P0-2: Service Worker (`sw.js`) breaks cross-origin `anz-address` Range requests, leaks cache forever, and can return `undefined` offline**
  - **Files:** `packages/app/public/sw.js`
  - **Root Cause:** `sw.js` intercepts any URL ending in `/manifest.json` or `.bin` regardless of origin/path (catching `https://cosm.kiwi/nz-address/data/numbers.bin` `206 Partial Content` responses, where `cache.put()` throws `TypeError`). `FRAME_CACHE` never evicts old GFS run prefixes, and `caches.match(req)` on offline miss resolves to `undefined` instead of a valid `Response`.
  - **Resolution:** Scoped interception strictly to same-origin requests with no `Range` header and regex-matched `/data/YYYYMMDDTHHZ/(fFFF|run).bin` paths, guarded all `cache.put()` calls with `res.status === 200`, added `pruneOldRuns(manifest.runId)` on manifest refresh, and added a clean `503` `Response` offline fallback.

- [x] **P0-3: Worker `/api/point` treats missing `lat`/`lon` as `(0, 0)`**
  - **Files:** `packages/worker/src/index.ts`, `packages/worker/test/worker.test.ts`
  - **Root Cause:** `Number(null)` and `Number("")` evaluate to `0` (`Number.isFinite(0) === true`), causing missing params to hit R2 and return `"outside NZ grid bounds"` instead of a clean `400` validation error.
  - **Resolution:** Enforced non-empty trimmed `lat`, `lon`, and optional `hour` strings before `Number()` parsing, returning `400` with zero R2 calls (verified in `worker.test.ts`).

- [x] **P0-4: Worker `/data/*` missing `HEAD` handling and path-traversal guard**
  - **Files:** `packages/worker/src/index.ts`, `packages/worker/test/worker.test.ts`
  - **Root Cause:** `HEAD` requests to `/data/*` stream the full R2 body via `get()` instead of using `head()`, and keys aren't validated against `..` segments or control characters.
  - **Resolution:** Added `head()` to `R2BucketLike` for zero-body `HEAD /data/*` responses with `Content-Length`, and added `isSafeDataKey()` rejecting `..`, `\`, empty segments, and ASCII control chars with `400` and zero R2 calls (verified in `worker.test.ts`).

- [x] **P0-5: `publish-r2.ts` leaves stale `wireBytes` and ignores `bundle.contentEncoding`**
  - **Files:** `packages/packer/src/publish-r2.ts`, `packages/packer/test/publish-r2.test.ts`
  - **Root Cause:** When `encoding !== "br"`, `f.wireBytes` still holds the Brotli byte count from `pack.ts`, and `manifest.bundle` is not updated with the actual uploaded `wireBytes` and `contentEncoding`.
  - **Resolution:** Recorded actual uploaded `wireBytes` and `contentEncoding` per frame and on `manifest.bundle` before atomic `data/manifest.json` upload (verified in `publish-r2.test.ts`).

---

## P1 — Performance, Memory & Hygiene Issues

- [x] **P1-1: `O(N²)` `rebuildRain6HrCache()` in browser Web Worker**
  - **Files:** `packages/app/src/worker/spatial.worker.ts`
  - **Root Cause:** `rebuildRain6HrCache()` recomputes all loaded hours on every `loadFrame` (~3,300 `Float32Array(15617)` allocations / ~200 MB churn across 81 frames).
  - **Resolution:** Replaced with `insertFrameAndUpdateCache()` / `computeRain6HrAt()`, incrementally updating only `msg.hour` and `msg.hour + 3` (`O(1)` per frame load).

- [x] **P1-2: `App.svelte` double-triggers `requestCompute()` during playback**
  - **Files:** `packages/app/src/App.svelte`
  - **Root Cause:** `tickPlay()` mutates `hourFloat` (which triggers `$effect` → `requestCompute()`) AND calls `requestCompute()` directly, setting `pendingCompute = true` on every animation frame.
  - **Resolution:** Removed redundant `requestCompute()` from `tickPlay()` so `$effect` triggers computation once per frame.

- [x] **P1-3: `pack.ts` leaks `out/.tmp/{runId}` (~150 MB/run) and double-compresses**
  - **Files:** `packages/packer/src/pack.ts`, `packages/packer/src/publish-r2.ts`
  - **Root Cause:** `tmpDir` is never removed in a `finally` block; `pack.ts` compresses every frame with Brotli even when `writeBrotliSidecar` is false, and `publish-r2.ts` re-reads and re-compresses every frame.
  - **Resolution:** Wrapped `packGfsRun()` in `try { ... } finally { rmSync(tmpDir, { recursive: true, force: true }); }` and skipped Brotli compression unless `--write-br` is explicitly requested (so `publishRunToR2` compresses once for R2). *(Batch/stdin mode in `grib2-crop` remains a future optimization.)*

- [x] **P1-4: `grib2-crop` `find_section4_octets()` always reads submessage 0 + byte-copy optimization**
  - **Files:** `packages/packer/crates/grib2-crop/src/main.rs`
  - **Root Cause:** `find_section4_octets()` scans from byte 0 on every loop iteration (misreporting Template 4.8 on multi-submessage inspect files), and writing cropped floats uses `.flat_map(|v| v.to_le_bytes()).collect()` instead of pre-allocated bulk write.
  - **Resolution:** Replaced with `collect_all_section4_octets()` indexing Section 4 per submessage, switched cropped `f32` serialization to `Vec::with_capacity(cropped.len() * 4)`, and rebuilt release binary cleanly.

- [x] **P1-5: Root `typecheck` skips `packages/worker` & `packages/app`, and no `ci.yml`**
  - **Files:** `package.json`, `tsconfig.base.json`, `.github/workflows/ci.yml`
  - **Root Cause:** Root `typecheck` only checks `core` and `packer`, and there is no PR/push CI workflow running tests + typecheck + build.
  - **Resolution:** Installed root `typescript` + `@types/bun`, enabled `allowImportingTsExtensions` + `noEmit` in `tsconfig.base.json`, expanded `bun run typecheck` to cover `core`, `packer`, `worker`, and `app` build (0 errors), and added `.github/workflows/ci.yml`.

- [x] **P1-6: Verify Chatham Islands antimeridian pin projection (`-176.55°`)**
  - **Files:** `packages/app/src/map/projection.ts`, `packages/app/test/projection.test.ts`
  - **Root Cause:** `AddressComplete` returns negative longitudes (`-176.55°`) for Chatham Islands; need automated verification that `projection.project(-176.55, -43.95)` matches `projection.project(183.45, -43.95)` on the `150..190` canvas.
  - **Resolution:** Added `packages/app/test/projection.test.ts` verifying exact pixel parity (`-176.55°` === `183.45°`) and `project -> unproject` round-trip accuracy on `NZ_REGION` (2/2 pass).

---

## Step 2 — Upstream Dependency Integration Review

- [x] **DEP-1: Move `@cosmkiwi/edge-spatial-wasm` out of `packages/core` runtime `dependencies`**
  - **Files:** `packages/core/package.json`
  - **Resolution:** Moved `@cosmkiwi/edge-spatial-wasm` (`^0.2.8`) to `devDependencies`, restoring `@cosmkiwi/nz-weather` as a true zero-dependency runtime package so `packages/worker` and `packages/packer` never pull in WASM.

- [x] **DEP-2: Pin `@cosmkiwi/anz-address-svelte` and drop redundant `@cosmkiwi/anz-address` in `packages/app`**
  - **Files:** `packages/app/package.json`, `packages/app/src/App.svelte`
  - **Resolution:** Pinned `@cosmkiwi/anz-address-svelte` to `"^0.4.3"`, imported `type { ResolvedAddress }` directly from `@cosmkiwi/anz-address-svelte`, and removed the redundant `@cosmkiwi/anz-address: "latest"` dependency.

- [x] **DEP-3: Add `[profile.release]` optimizations to `grib2-crop/Cargo.toml`**
  - **Files:** `packages/packer/crates/grib2-crop/Cargo.toml`
  - **Resolution:** Added `lto = "thin"`, `codegen-units = 1`, and `strip = "symbols"` for faster decoding and a smaller release binary.

- [x] **PRE-PUB-1 (Before npm publish): Align `packages/core/package.json` to `dist/*.js` + `dist/*.d.ts`**
  - **Files:** `packages/core/package.json`, `packages/core/tsconfig.build.json`, `THIRD_PARTY_NOTICES.md`, `package.json`
  - **Resolution:** Added `tsconfig.build.json` (`rewriteRelativeImportExtensions: true`) emitting `dist/*.js` + `dist/*.d.ts`, updated `packages/core/package.json` (`"types"` first in `exports`, `"files": ["dist", "llms.txt", "README.md", "LICENSE", "THIRD_PARTY_NOTICES.md"]`), added `build:core` into `typecheck`, and added root `THIRD_PARTY_NOTICES.md`.

---

## Step 3 — Test Suite Coverage Expansion

- [x] **TEST-1: Packer precipitation & pressure normalization + multi-APCP `.idx` selection**
  - **Files:** `packages/packer/test/normalize.test.ts`, `packages/packer/test/idx.test.ts`
  - **Resolution:** Added unit tests for `convertPrmslPaToHpa()`, `normalizeApcpTo3Hr()` (3h pass-through, 6h delta, negative clamp, NaN propagation, missing prior frame & unsupported interval errors), and `selectShortIntervalApcp()` across overlapping GFS intervals and `f000`.

- [x] **TEST-2: Rust `grib2-crop` `#[cfg(test)]` suite + `cargo test` in CI**
  - **Files:** `packages/packer/crates/grib2-crop/src/main.rs`, `.github/workflows/ci.yml`
  - **Resolution:** Added unit tests for `crop_nz_0p25()` (row-flip, antimeridian wrap, wrong dimensions, Wellington & Chatham cell indices) and `collect_all_section4_octets()` + `parse_template_4_8()` on a synthetic 2-submessage GRIB2 buffer; upgraded `.github/workflows/ci.yml` from `cargo check` to `cargo test`.

- [x] **TEST-3: Incremental `rain6HrCache` parity test**
  - **Files:** `packages/app/src/worker/rain-cache.ts`, `packages/app/src/worker/spatial.worker.ts`, `packages/app/test/rain-cache.test.ts`
  - **Resolution:** Extracted `FrameStore` and verified byte-identical parity against full rebuild across out-of-order loads (`f006` before `f003`), missing neighbors, and `f000`.

- [x] **TEST-4: Service Worker (`sw.js`) guard & eviction test**
  - **Files:** `packages/app/test/sw.test.ts`
  - **Resolution:** Verified cross-origin `anz-address` `206` Range requests and same-origin Range requests are never intercepted, non-200 responses are never cached, old `runId` keys are pruned on manifest refresh, and offline misses return `503`.

- [x] **TEST-5: Worker 6-hr rolling precip & error paths**
  - **Files:** `packages/worker/test/worker.test.ts`
  - **Resolution:** Added 2-frame (`f003` + `f006`) rolling 6-hr precip verification, out-of-bounds `(0,0) -> 400`, expired manifest (`stale: true`), missing manifest (`503`), unsupported `br` R2 error, and MCP `initialize` / `nz_weather_manifest` / `-32700` / `-32601`.

- [x] **TEST-6: CWX1 codec clamping, `flags: 0`, and mismatch errors**
  - **Files:** `packages/core/test/codec.test.ts`
  - **Resolution:** Verified `int16`/`uint16` clamping, `±Infinity -> NaN`, `flags: 0` raw sentinel decoding, and plane-length / `varCount` mismatch errors.

- [x] **TEST-7: Mocked GFS cycle discovery across UTC midnight**
  - **Files:** `packages/packer/test/fetch.test.ts`
  - **Resolution:** Verified `findLatestAvailableGfsCycle()` walks backwards across UTC midnight (`00Z -> 18Z` previous day) and throws cleanly after 8 missed cycles.

---

## Step 4 — Upstream `grib` (`0.21.1`) Source Audit

- [x] **GRIB-1: Replace manual Section 4 scanning with `submsg.prod_def().iter()`**
  - **Files:** `packages/packer/crates/grib2-crop/src/main.rs`
  - **Resolution:** Deleted `collect_all_section4_octets()` and the double `fs::read()` pass; read Template 4.8 time-interval fields directly from `submsg.prod_def().iter()` (`k - 6` WMO octet offsets), verified via unit test and live NOAA `f006_apcp_0.grib2` smoke test.

- [x] **GRIB-2: Validate GFS 0.25° grid geometry & scanning mode via `GridDefinitionTemplateValues::Template0`**
  - **Files:** `packages/packer/crates/grib2-crop/src/main.rs`
  - **Resolution:** Added `validate_gfs_0p25_grid()` checking `scanning_mode == 0`, origin `(90_000_000, 0)` microdegrees, and step `(250_000, 250_000)` microdegrees before cropping. Retained `wasm-default` features for future ECMWF/ICON compatibility.

---

## Step 5 — Specification & `llms-full.txt` Review

- [x] **SPEC-1: Fix Brotli vs. gzip inconsistency in `docs/wire-format.md` (`llms-full.txt`)**
  - **Files:** `docs/wire-format.md`, `packages/core/llms.txt`, `packages/worker/src/llms-text.ts`
  - **Resolution:** Aligned `docs/wire-format.md` HTTP header section, wire size estimate, and example `manifest.json` to `"gzip"` as the authoritative default (with `br` documented as a static-only alternative and `identity` for debugging) and regenerated `llms.txt` / `llms-full.txt`.

- [x] **SPEC-2: Enforce `CWX1_FLAG_MISSING_SENTINELS` semantics in `encodeCWX1()`**
  - **Files:** `packages/core/src/codec.ts`, `packages/core/test/codec.test.ts`
  - **Resolution:** `encodeCWX1()` now rejects non-finite values when `CWX1_FLAG_MISSING_SENTINELS` is disabled (`flags: 0`), preventing missing values from silently decoding as `-3276.8` or `6553.5`.

- [x] **SPEC-3: Strengthen `CWX1` header validation & region grid dimension assertion**
  - **Files:** `packages/core/src/codec.ts`, `packages/worker/src/index.ts`, `packages/core/test/codec.test.ts`
  - **Resolution:** Added validation in `encodeCWX1()` and `decodeCWX1Header()` rejecting zero dimensions, cell counts above `CWX1_MAX_CELLS`, non-zero reserved flag bits, and non-zero reserved header bytes `24..31`. Added `assertCWX1GridDimensions()` and wired it into `packages/worker` `/api/point` + `/mcp`.

- [x] **SPEC-4: Preserve negative APCP delta diagnostics & document `combinePrecip6Hr()` incomplete-window contract**
  - **Files:** `packages/packer/src/normalize.ts`, `packages/packer/test/normalize.test.ts`, `packages/core/src/precip.ts`
  - **Resolution:** Added diagnostic reporting in `normalizeApcpTo3Hr()` when 6h−3h deltas drop below `-0.05 mm` (beyond float rounding) while still clamping output `>= 0`, and explicitly documented `combinePrecip6Hr()`'s `!prev3Hr` fallback behavior.

- [x] **SPEC-5: Expose `requestedHour`, `interpolation`, and 3-hour snapping explicitly in Worker REST & MCP**
  - **Files:** `packages/worker/src/index.ts`
  - **Resolution:** Added `requestedHour` and `interpolation: "bilinear"` to `/api/point` and `nz_weather_point_forecast` responses and explicitly documented 3-hour frame snapping in the MCP tool description.

---

## Step 6 — Web Worker Orchestration, Lifecycle & Service Worker Audit

- [x] **WORKER-1 (P0): `onMount(async () => ... return cleanup)` silently ignores teardown**
  - **Files:** `packages/app/src/App.svelte`
  - **Resolution:** Refactored `onMount` to be synchronous with `let disposed = false; void bootstrap();`, checking `disposed` after every `await` in `bootstrap()`, and tearing down `refreshTimer`, `activeStreamController`, and window/document listeners cleanly on unmount.

- [x] **WORKER-2 (P0): Concurrent `self.onmessage = async` before `await init()` throws `"Worker not initialized"`**
  - **Files:** `packages/app/src/worker/spatial-controller.ts`, `packages/app/src/worker/spatial.worker.ts`, `packages/app/test/spatial-controller.test.ts`
  - **Resolution:** Memoized WASM instantiation (`wasmReady`) once per worker lifetime (clearing `wasmReady = null` on transient failure so retries recover cleanly) and serialized all incoming worker requests through a FIFO Promise queue in `createSpatialWorkerController()` (verified in `spatial-controller.test.ts`).

- [x] **WORKER-3 (P0): Missing `sessionId` / `AbortController` and `workerBusy` permanent wedge on `!bracket`**
  - **Files:** `packages/app/src/App.svelte`, `packages/app/src/worker/protocol.ts`, `packages/app/src/worker/spatial-controller.ts`, `packages/app/test/spatial-controller.test.ts`
  - **Resolution:** Added monotonic `sessionId` to all `WorkerRequest`/`WorkerResponse` messages, replaced boolean `workerBusy` with `inFlightCompute: { sessionId, requestId } | null`, aborted prior `AbortController` on `switchRegion()` / refresh / unmount (checking `signal.aborted || sessionId !== activeSessionId` before and after `arrayBuffer()`), untracked `loadedHours` in `$effect` while triggering `requestCompute()` on `frameLoaded` for the active `hourFloat` bracketing frames (`targetLo - 3`, `targetLo`, `targetLo + 3`), guaranteed terminal `computeSkipped` responses when `!bracket` or stale session, attached `worker.onerror` / `worker.onmessageerror`, and verified identical-dimension stale frame rejection (`au-east 113x113` vs `au-west 113x113`) in `spatial-controller.test.ts`.

- [x] **WORKER-4 (P1): `sw.js` serves `index.html` via stale-while-revalidate after deploys**
  - **Files:** `packages/app/public/sw.js`, `packages/app/test/sw.test.ts`
  - **Resolution:** Switched HTML document navigations (`req.mode === "navigate"` / `Accept: text/html`) to network-first with `SHELL_CACHE` fallback strictly on network failure (never HTTP 404), keeping hashed `/assets/*` cache-first for open tabs (verified in `sw.test.ts`).

- [x] **WORKER-5 (P2): Deduplicate `loadedHours` on `frameLoaded`**
  - **Files:** `packages/app/src/App.svelte`
  - **Resolution:** Guarded `loadedHours` updates with `!loadedHours.includes(msg.hour)` alongside `msg.sessionId === activeSessionId`.

- [x] **WORKER-6 (DX): Optional zero-overhead trace logging (`?trace=1` / `localStorage`)**
  - **Files:** `packages/app/src/debug/trace.ts`, `packages/app/src/App.svelte`, `packages/app/src/worker/spatial-controller.ts`
  - **Resolution:** Added `isTraceEnabled()` / `traceLog()` gated by `?trace=1` or `localStorage.getItem("nz-weather:trace") === "1"` (propagated to the worker on `init`), logging session-tagged lifecycle, drop reasons (`aborted | stale_session | http_error`), worker queue timings, and privacy-safe `geo.resolved` (`detectedRegion` / `triggeredSwitch` only — never raw coordinates).
