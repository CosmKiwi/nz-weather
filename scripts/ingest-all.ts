#!/usr/bin/env bun
/**
 * 5-region resilient GFS ingest entrypoint for GCP Cloud Run Jobs & CI.
 *
 * Iterates through all 5 Oceania regions (`nz`, `au-east`, `au-west`,
 * `sw-pacific`, `oceania`), tracks failures across all regions without
 * aborting early (so a single flaky region never blocks the other 4),
 * and exits non-zero at the end if any region failed.
 *
 * Environment overrides:
 *   INGEST_REGIONS   Comma-separated region list (default: nz,au-east,au-west,sw-pacific,oceania)
 *   INGEST_MAX_HOUR  Forecast horizon in hours (default: 240)
 *   RETAIN_RUNS      Count-based R2 retention per region (default: 4)
 *   GFS_SOURCE       auto | gcs | s3 (default: auto — GCS primary, S3 fallback)
 */

import { join } from "node:path";

const DEFAULT_REGIONS = ["nz", "au-east", "au-west", "sw-pacific", "oceania"];
const regions = (process.env.INGEST_REGIONS ?? DEFAULT_REGIONS.join(","))
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const maxHour = process.env.INGEST_MAX_HOUR ?? "240";
const concurrency = process.env.INGEST_CONCURRENCY ?? "8";
const retainRuns = process.env.RETAIN_RUNS ?? "4";
const writeBundle = process.env.INGEST_BUNDLE !== "0";
const publishR2 = process.env.DRY_RUN !== "1";

const cliPath = join(import.meta.dir, "..", "packages", "packer", "src", "cli.ts");

interface RegionResult {
  readonly region: string;
  readonly ok: boolean;
  readonly elapsedSec: string;
  readonly exitCode: number;
}

const results: RegionResult[] = [];
const tAll0 = performance.now();

console.log(
  `[ingest-all] Starting ${regions.length}-region GFS ingest (maxHour=${maxHour}h, concurrency=${concurrency}, bundle=${writeBundle}, retainRuns=${retainRuns}, publishR2=${publishR2}, source=${process.env.GFS_SOURCE ?? "auto"})`,
);

for (const region of regions) {
  const t0 = performance.now();
  const args = [
    "run",
    cliPath,
    "--region",
    region,
    "--max-hour",
    maxHour,
    "--concurrency",
    concurrency,
    "--retain-runs",
    retainRuns,
  ];
  if (writeBundle) {
    args.push("--bundle");
  }
  if (publishR2) {
    args.push("--publish-r2");
  }

  console.log(`\n=== [${region}] bun ${args.join(" ")} ===`);
  const proc = Bun.spawnSync(["bun", ...args], {
    stdout: "inherit",
    stderr: "inherit",
    env: process.env,
  });

  const elapsedSec = ((performance.now() - t0) / 1000).toFixed(1);
  const ok = proc.exitCode === 0;
  results.push({ region, ok, elapsedSec, exitCode: proc.exitCode });
  if (!ok) {
    console.error(`[ingest-all] Region "${region}" FAILED (exit ${proc.exitCode}) after ${elapsedSec}s — continuing remaining regions.`);
  } else {
    console.log(`[ingest-all] Region "${region}" succeeded in ${elapsedSec}s.`);
  }
}

const totalSec = ((performance.now() - tAll0) / 1000).toFixed(1);
const failed = results.filter((r) => !r.ok);

console.log(`\n=== [ingest-all] Summary (${totalSec}s total) ===`);
for (const r of results) {
  console.log(`  ${r.ok ? "OK  " : "FAIL"}  ${r.region.padEnd(11)}  ${r.elapsedSec}s (exit ${r.exitCode})`);
}

if (failed.length > 0) {
  console.error(
    `[ingest-all] ${failed.length}/${results.length} region(s) failed: ${failed.map((f) => f.region).join(", ")}`,
  );
  process.exit(1);
}
