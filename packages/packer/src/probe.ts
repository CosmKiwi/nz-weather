import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  fetchGrib2Range,
  fetchIdxText,
  findLatestAvailableGfsCycle,
  gfsObjectKey,
} from "./fetch.ts";
import { parseGfsIdx, selectWeatherTargets, type IdxEntry } from "./idx.ts";

interface Grib2CropDiag {
  index: number;
  discipline: number;
  category: number | null;
  parameter: number | null;
  grid_shape: [number, number];
  grid_template: number;
  prod_template: number;
  repr_template: number;
  temporal: {
    reference_time: string;
    forecast_time: string | null;
    forecast_time_raw: string | null;
    stat_end_year: number | null;
    stat_end_month: number | null;
    stat_end_day: number | null;
    stat_end_hour: number | null;
    stat_end_minute: number | null;
    stat_end_second: number | null;
    stat_num_time_ranges: number | null;
    stat_process_type: number | null;
    stat_time_range_unit: number | null;
    stat_time_range_length: number | null;
  };
  global_stats: { count: number; nan_count: number; min: number | null; max: number | null };
  nz_crop_stats: { count: number; nan_count: number; min: number | null; max: number | null } | null;
  wellington_value: number | null;
  auckland_value: number | null;
}

const BINARY_NAME = process.platform === "win32" ? "grib2-crop.exe" : "grib2-crop";
const GRIB2_CROP_BIN = join(
  import.meta.dir,
  "..",
  "crates",
  "grib2-crop",
  "target",
  "release",
  BINARY_NAME,
);

async function runGrib2Crop(
  gribPath: string,
  cropOutPath?: string,
): Promise<{ diags: Grib2CropDiag[]; ms: number }> {
  const args = cropOutPath
    ? [GRIB2_CROP_BIN, "crop", gribPath, cropOutPath]
    : [GRIB2_CROP_BIN, "inspect", gribPath];
  const t0 = performance.now();
  const proc = Bun.spawn(args, { stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  const ms = performance.now() - t0;
  if (exitCode !== 0) {
    throw new Error(`grib2-crop failed (exit ${exitCode}): ${stderr}`);
  }
  return { diags: JSON.parse(stdout) as Grib2CropDiag[], ms };
}

async function probeVariable(
  label: string,
  objectKey: string,
  entry: IdxEntry,
  tmpDir: string,
  cropOutPath?: string,
) {
  const fetched = await fetchGrib2Range(objectKey, entry);
  const gribPath = join(tmpDir, `${label}.grib2`);
  await Bun.write(gribPath, fetched.bytes);
  const decoded = await runGrib2Crop(gribPath, cropOutPath);
  return {
    label,
    idxLine: entry.rawLine,
    forecastInfo: entry.forecastInfo,
    rangeHeader: fetched.rangeHeader,
    httpStatus: fetched.status,
    wireBytes: fetched.bytes.byteLength,
    fetchMs: Math.round(fetched.ms),
    decodeMs: Math.round(decoded.ms),
    submessages: decoded.diags,
  };
}

async function main() {
  const outDir = join(import.meta.dir, "..", "..", "..", "out", "gate1-probe");
  mkdirSync(outDir, { recursive: true });

  const { dateYmd, cycleHh } = await findLatestAvailableGfsCycle();
  console.log(`\n=== Gate 1 Live NOAA GFS Probe: ${dateYmd} ${cycleHh}Z ===`);

  const hours = [3, 6, 9, 12];
  const report: Record<string, unknown> = {
    runId: `${dateYmd}T${cycleHh}Z`,
    probedAt: new Date().toISOString(),
    hours: {},
  };

  const apcpGrids = new Map<number, Float32Array>();

  for (const hr of hours) {
    const fff = String(hr).padStart(3, "0");
    const objectKey = gfsObjectKey(dateYmd, cycleHh, hr);
    const idxRes = await fetchIdxText(dateYmd, cycleHh, hr);
    const entries = parseGfsIdx(idxRes.text);
    const targets = selectWeatherTargets(entries);

    const tasks: Array<Promise<ReturnType<typeof probeVariable> extends Promise<infer T> ? T : never>> = [];
    if (targets.prmsl) tasks.push(probeVariable(`f${fff}_prmsl`, objectKey, targets.prmsl, outDir));
    if (targets.u10) tasks.push(probeVariable(`f${fff}_u10`, objectKey, targets.u10, outDir));
    if (targets.v10) tasks.push(probeVariable(`f${fff}_v10`, objectKey, targets.v10, outDir));
    targets.apcpAll.forEach((apcpEntry, i) => {
      const cropPath = i === 0 ? join(outDir, `f${fff}_apcp.f32`) : undefined;
      tasks.push(probeVariable(`f${fff}_apcp_${i}`, objectKey, apcpEntry, outDir, cropPath));
    });

    const results = await Promise.all(tasks);
    const totalWireBytes = results.reduce((sum, r) => sum + r.wireBytes, 0);

    console.log(
      `\n[f${fff}] ${objectKey} | idx=${Math.round(idxRes.ms)}ms | 4-var wire=${(totalWireBytes / 1024 / 1024).toFixed(2)} MB`,
    );

    for (const r of results) {
      const sm = r.submessages[0];
      if (!sm) continue;
      const t = sm.temporal;
      const statInfo =
        sm.prod_template === 8
          ? `Template 4.8 [proc=${t.stat_process_type}, unit=${t.stat_time_range_unit}, len=${t.stat_time_range_length}h, end=${t.stat_end_year}-${String(t.stat_end_month).padStart(2, "0")}-${String(t.stat_end_day).padStart(2, "0")}T${String(t.stat_end_hour).padStart(2, "0")}:00Z]`
          : `Template 4.${sm.prod_template} [valid=${t.forecast_time}]`;
      console.log(
        `  ${r.label.padEnd(13)} | idx="${r.forecastInfo}" | repr=5.${sm.repr_template} | ${statInfo} | NZ=[${sm.nz_crop_stats?.min?.toFixed(2)}..${sm.nz_crop_stats?.max?.toFixed(2)}] | fetch=${r.fetchMs}ms decode=${r.decodeMs}ms`,
      );
    }

    // Load cropped APCP f32 for delta check
    if (targets.apcpAll.length > 0) {
      const raw = new Uint8Array(await Bun.file(join(outDir, `f${fff}_apcp.f32`)).arrayBuffer());
      apcpGrids.set(hr, new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4));
    }

    (report.hours as Record<string, unknown>)[`f${fff}`] = {
      objectKey,
      idxFetchMs: Math.round(idxRes.ms),
      totalWireBytes,
      apcpMessageCount: targets.apcpAll.length,
      variables: results,
    };
  }

  // Verify delta subtraction f006 - f003 and f012 - f009
  const deltaChecks: Record<string, unknown> = {};
  for (const [endHr, prevHr] of [
    [6, 3],
    [12, 9],
  ] as const) {
    const endGrid = apcpGrids.get(endHr);
    const prevGrid = apcpGrids.get(prevHr);
    if (endGrid && prevGrid) {
      let minDelta = Number.POSITIVE_INFINITY;
      let maxDelta = Number.NEGATIVE_INFINITY;
      let negCount = 0;
      for (let i = 0; i < endGrid.length; i++) {
        const d = endGrid[i]! - prevGrid[i]!;
        if (d < -1e-4) negCount++;
        if (d < minDelta) minDelta = d;
        if (d > maxDelta) maxDelta = d;
      }
      deltaChecks[`f${String(endHr).padStart(3, "0")}_minus_f${String(prevHr).padStart(3, "0")}`] = {
        minDelta,
        maxDelta,
        negativeCellCount: negCount,
      };
      console.log(
        `\n[APCP Delta Check] f${String(endHr).padStart(3, "0")} - f${String(prevHr).padStart(3, "0")}: min=${minDelta.toFixed(4)} mm, max=${maxDelta.toFixed(4)} mm, negativeCells=${negCount}`,
      );
    }
  }
  report.apcpDeltaChecks = deltaChecks;

  const reportPath = join(outDir, "gate1-probe-report.json");
  await Bun.write(reportPath, JSON.stringify(report, null, 2));
  console.log(`\nSaved diagnostic report -> ${reportPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
