#!/usr/bin/env bun
/**
 * Refreshes local GFS forecast data for all 5 regions into `out/run` & `out/run-<region>`.
 *
 * Usage:
 *   bun run pack:local           # 48h dev run across all 5 regions
 *   bun run pack:local:full      # 240h (10-day) full run across all 5 regions
 *   bun run scripts/pack-local.ts --max-hour 72 --regions nz,oceania
 */

import { join } from "node:path";

const DEFAULT_REGIONS = ["oceania", "nz", "au-east", "au-west", "sw-pacific"];
let maxHour = 48;
let regions = DEFAULT_REGIONS;

for (let i = 2; i < process.argv.length; i++) {
  const arg = process.argv[i];
  if (arg === "--max-hour" && process.argv[i + 1]) {
    maxHour = Number.parseInt(process.argv[++i]!, 10);
  } else if (arg === "--regions" && process.argv[i + 1]) {
    regions = process.argv[++i]!.split(",").map((s) => s.trim()).filter(Boolean);
  }
}

const cliPath = join(import.meta.dir, "..", "packages", "packer", "src", "cli.ts");
console.log(`[pack:local] Packing ${regions.join(", ")} (maxHour=${maxHour}h)...`);

for (const region of regions) {
  console.log(`\n=== Packing region: ${region} ===`);
  const proc = Bun.spawnSync(["bun", "run", cliPath, "--region", region, "--max-hour", String(maxHour)], {
    stdout: "inherit",
    stderr: "inherit",
  });
  if (proc.exitCode !== 0) {
    console.error(`[pack:local] Failed on region "${region}" (exit ${proc.exitCode})`);
    process.exit(proc.exitCode);
  }
}

console.log("\n[pack:local] All regions refreshed cleanly.");
