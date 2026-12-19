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

- [ ] **P1-1: `O(N²)` `rebuildRain6HrCache()` in browser Web Worker**
  - **Files:** `packages/app/src/worker/spatial.worker.ts`
  - **Root Cause:** `rebuildRain6HrCache()` recomputes all loaded hours on every `loadFrame` (~3,300 `Float32Array(15617)` allocations / ~200 MB churn across 81 frames).
  - **Fix:** Incrementally update only `msg.hour` and `msg.hour + 3` in `rain6HrCache` (`O(1)` per frame load).

- [ ] **P1-2: `App.svelte` double-triggers `requestCompute()` during playback**
  - **Files:** `packages/app/src/App.svelte`
  - **Root Cause:** `tickPlay()` mutates `hourFloat` (which triggers `$effect` → `requestCompute()`) AND calls `requestCompute()` directly, setting `pendingCompute = true` on every animation frame.
  - **Fix:** Remove the redundant manual `requestCompute()` inside `tickPlay()` and let `$effect` drive computation once per tick.

- [ ] **P1-3: `pack.ts` leaks `out/.tmp/{runId}` (~150 MB/run) and double-compresses**
  - **Files:** `packages/packer/src/pack.ts`, `packages/packer/src/publish-r2.ts`
  - **Root Cause:** `tmpDir` is never removed in a `finally` block; `pack.ts` compresses every frame with Brotli even when `writeBrotliSidecar` is false, and `publish-r2.ts` re-reads and re-compresses every frame.
  - **Fix:** Clean up `tmpDir` in a `try { ... } finally { rmSync(tmpDir, { recursive: true, force: true }); }` block, and only compress with the configured transport encoding once (skipping unnecessary Brotli compression when not writing sidecars or publishing). *(Note: batch/stdin mode in `grib2-crop` tracked as a follow-up optimization.)*

- [ ] **P1-4: `grib2-crop` `find_section4_octets()` always reads submessage 0 + byte-copy optimization**
  - **Files:** `packages/packer/crates/grib2-crop/src/main.rs`
  - **Root Cause:** `find_section4_octets()` scans from byte 0 on every loop iteration (misreporting Template 4.8 on multi-submessage inspect files), and writing cropped floats uses `.flat_map(|v| v.to_le_bytes()).collect()` instead of pre-allocated bulk write.
  - **Fix:** Collect all Section 4 slices per GRIB2 message/submessage index, and write cropped `f32` bytes using a pre-allocated `Vec::with_capacity(cropped.len() * 4)`.

- [ ] **P1-5: Root `typecheck` skips `packages/worker` & `packages/app`, and no `ci.yml`**
  - **Files:** `package.json`, `.github/workflows/ci.yml`
  - **Root Cause:** Root `typecheck` only checks `core` and `packer`, and there is no PR/push CI workflow running tests + typecheck + build.
  - **Fix:** Expand root `typecheck` to cover `core`, `packer`, `worker`, and `app` (`tsc` / `svelte-check` / `vite build`), and add `.github/workflows/ci.yml`.

- [ ] **P1-6: Verify Chatham Islands antimeridian pin projection (`-176.55°`)**
  - **Files:** `packages/app/src/map/projection.ts`, `packages/app/test/projection.test.ts`
  - **Root Cause:** `AddressComplete` returns negative longitudes (`-176.55°`) for Chatham Islands; need automated verification that `projection.project(-176.55, -43.95)` matches `projection.project(183.45, -43.95)` on the `150..190` canvas.
  - **Fix:** Add unit test confirming exact pixel parity for `-176.55°` vs `183.45°` (and round-trip `unproject` behavior) on `NZ_REGION`.
