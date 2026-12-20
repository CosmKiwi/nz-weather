import { createHash } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { brotliCompressSync, constants as zlibConstants } from "node:zlib";
import {
  encodeCWX1,
  NZ_REGION,
  STANDARD_VARIABLES,
  type BundleEntry,
  type FrameEntry,
  type WeatherManifest,
} from "@cosmkiwi/nz-weather";
import { fetchGrib2Range, fetchIdxText, gfsObjectKey } from "./fetch.ts";
import { parseGfsIdx, selectShortIntervalApcp, selectWeatherTargets, type IdxEntry } from "./idx.ts";
import { convertPrmslPaToHpa, normalizeApcpTo3Hr } from "./normalize.ts";

const PACKER_VERSION = "0.1.2";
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

interface Grib2CropMeta {
  prod_template: number;
  repr_template: number;
  temporal: {
    stat_time_range_length: number | null;
  };
}

interface RawDecodedHour {
  readonly hour: number;
  readonly objectKey: string;
  readonly prmslHpa: Float32Array;
  readonly u10: Float32Array;
  readonly v10: Float32Array;
  readonly apcpRaw: Float32Array | null;
  readonly apcpIntervalHours: number | null;
}

async function decodeAndCrop(
  gribBytes: Uint8Array,
  tmpDir: string,
  tag: string,
): Promise<{ grid: Float32Array; meta: Grib2CropMeta }> {
  const gribPath = join(tmpDir, `${tag}.grib2`);
  const f32Path = join(tmpDir, `${tag}.f32`);
  await Bun.write(gribPath, gribBytes);

  const proc = Bun.spawn([GRIB2_CROP_BIN, "crop", gribPath, f32Path], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (exitCode !== 0) {
    throw new Error(`grib2-crop failed for ${tag} (exit ${exitCode}): ${stderr}`);
  }
  const diags = JSON.parse(stdout) as Grib2CropMeta[];
  const meta = diags[0];
  if (!meta) {
    throw new Error(`grib2-crop returned no submessages for ${tag}`);
  }
  const raw = new Uint8Array(await Bun.file(f32Path).arrayBuffer());
  const grid = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
  return { grid, meta };
}

async function fetchAndCropVar(
  objectKey: string,
  entry: IdxEntry,
  tmpDir: string,
  tag: string,
): Promise<{ grid: Float32Array; meta: Grib2CropMeta; wireBytes: number }> {
  const fetched = await fetchGrib2Range(objectKey, entry);
  const { grid, meta } = await decodeAndCrop(fetched.bytes, tmpDir, tag);
  return { grid, meta, wireBytes: fetched.bytes.byteLength };
}

async function fetchRawHour(
  dateYmd: string,
  cycleHh: string,
  hour: number,
  tmpDir: string,
): Promise<RawDecodedHour> {
  const fff = String(hour).padStart(3, "0");
  const objectKey = gfsObjectKey(dateYmd, cycleHh, hour);
  const idxRes = await fetchIdxText(dateYmd, cycleHh, hour);
  const targets = selectWeatherTargets(parseGfsIdx(idxRes.text));

  if (!targets.prmsl || !targets.u10 || !targets.v10) {
    throw new Error(`Missing PRMSL/UGRD/VGRD in ${objectKey}.idx`);
  }

  const apcpEntry = selectShortIntervalApcp(targets.apcpAll, hour);

  const [prmslRes, u10Res, v10Res, apcpRes] = await Promise.all([
    fetchAndCropVar(objectKey, targets.prmsl, tmpDir, `f${fff}_prmsl`),
    fetchAndCropVar(objectKey, targets.u10, tmpDir, `f${fff}_u10`),
    fetchAndCropVar(objectKey, targets.v10, tmpDir, `f${fff}_v10`),
    apcpEntry
      ? fetchAndCropVar(objectKey, apcpEntry, tmpDir, `f${fff}_apcp`)
      : Promise.resolve(null),
  ]);

  return {
    hour,
    objectKey,
    prmslHpa: convertPrmslPaToHpa(prmslRes.grid),
    u10: u10Res.grid,
    v10: v10Res.grid,
    apcpRaw: apcpRes ? apcpRes.grid : null,
    apcpIntervalHours: apcpRes ? apcpRes.meta.temporal.stat_time_range_length : null,
  };
}

/**
 * Groups sorted 3-hourly forecast steps into independent 6-hour units:
 * `[0]`, `[3, 6]`, `[9, 12]`, ..., so 6-hr APCP delta subtraction (`f006 - f003`)
 * never has cross-worker dependencies and runs fully in parallel.
 */
function groupIntoSixHourUnits(sortedHours: readonly number[]): number[][] {
  const units: number[][] = [];
  const hourSet = new Set(sortedHours);
  const visited = new Set<number>();

  for (const h of sortedHours) {
    if (visited.has(h)) continue;
    if (h === 0) {
      units.push([0]);
      visited.add(0);
    } else if (h % 6 === 3 && hourSet.has(h + 3)) {
      units.push([h, h + 3]);
      visited.add(h);
      visited.add(h + 3);
    } else {
      units.push([h]);
      visited.add(h);
    }
  }
  return units;
}

async function runWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIdx = 0;

  async function loop() {
    while (true) {
      const idx = nextIdx++;
      if (idx >= items.length) return;
      results[idx] = await worker(items[idx]!);
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => loop());
  await Promise.all(workers);
  return results;
}

export interface PackRunOptions {
  readonly dateYmd: string;
  readonly cycleHh: string;
  readonly hours: readonly number[];
  readonly outDir: string;
  readonly concurrency?: number;
  readonly writeBrotliSidecar?: boolean;
  readonly writeBundle?: boolean;
}

export async function packGfsRun(opts: PackRunOptions): Promise<WeatherManifest> {
  const {
    dateYmd,
    cycleHh,
    hours,
    outDir,
    concurrency = 6,
    writeBrotliSidecar = false,
    writeBundle = false,
  } = opts;

  const tRun0 = performance.now();
  const runId = `${dateYmd}T${cycleHh}Z`;
  const runDir = join(outDir, runId);
  const tmpDir = join(outDir, ".tmp", runId);
  mkdirSync(runDir, { recursive: true });
  mkdirSync(tmpDir, { recursive: true });

  const issuedDate = new Date(
    Date.UTC(
      Number.parseInt(dateYmd.slice(0, 4), 10),
      Number.parseInt(dateYmd.slice(4, 6), 10) - 1,
      Number.parseInt(dateYmd.slice(6, 8), 10),
      Number.parseInt(cycleHh, 10),
      0,
      0,
    ),
  );
  const issuedEpochSec = BigInt(Math.floor(issuedDate.getTime() / 1000));
  const expiresDate = new Date(issuedDate.getTime() + 12 * 3600 * 1000);

  const { width, height } = NZ_REGION.grid;
  const cellCount = width * height;
  const sortedHours = [...hours].sort((a, b) => a - b);
  const units = groupIntoSixHourUnits(sortedHours);

  const packedFrames = new Map<number, { entry: FrameEntry; bytes: Uint8Array }>();

  try {
    await runWithConcurrency(units, concurrency, async (unit) => {
      const tUnit0 = performance.now();
      // Fetch both hours in the 6-hour unit in parallel
      const raws = await Promise.all(unit.map((h) => fetchRawHour(dateYmd, cycleHh, h, tmpDir)));

      let prev3HrApcp: Float32Array | null = null;
      for (const raw of raws) {
        let apcp3Hr: Float32Array;
        if (raw.hour === 0 || !raw.apcpRaw) {
          apcp3Hr = new Float32Array(cellCount);
          prev3HrApcp = apcp3Hr;
        } else {
          const intervalHours = raw.apcpIntervalHours;
          if (intervalHours !== 3 && intervalHours !== 6) {
            throw new Error(
              `Unexpected GRIB2 Template 4.8 interval for ${raw.objectKey}: ${String(intervalHours)}h`,
            );
          }
          apcp3Hr = normalizeApcpTo3Hr(raw.apcpRaw, prev3HrApcp, intervalHours);
          prev3HrApcp = intervalHours === 3 ? apcp3Hr : null;
        }

        const validEpochSec = issuedEpochSec + BigInt(raw.hour * 3600);
        const validAt = new Date(Number(validEpochSec) * 1000).toISOString();

        const cwx1Bytes = encodeCWX1({
          width,
          height,
          forecastHour: raw.hour,
          validEpochSec,
          prmsl: raw.prmslHpa,
          u10: raw.u10,
          v10: raw.v10,
          apcp: apcp3Hr,
        });

        const sha256 = createHash("sha256").update(cwx1Bytes).digest("hex");

        const fff = String(raw.hour).padStart(3, "0");
        const relPath = `${runId}/f${fff}.bin`;
        await Bun.write(join(outDir, relPath), cwx1Bytes);

        let wireBytes: number | undefined;
        let contentEncoding: "br" | "identity" = "identity";
        if (writeBrotliSidecar) {
          const brBytes = brotliCompressSync(cwx1Bytes, {
            params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 6 },
          });
          await Bun.write(join(outDir, `${relPath}.br`), brBytes);
          wireBytes = brBytes.byteLength;
          contentEncoding = "br";
        }

        const entry: FrameEntry = {
          hour: raw.hour,
          validAt,
          path: relPath,
          sourceObjectKey: raw.objectKey,
          bytes: cwx1Bytes.byteLength,
          sha256,
          ...(wireBytes !== undefined ? { wireBytes } : {}),
          contentEncoding,
        };
        packedFrames.set(raw.hour, { entry, bytes: cwx1Bytes });
      }

      const elapsedMs = Math.round(performance.now() - tUnit0);
      const label = unit.map((h) => `f${String(h).padStart(3, "0")}`).join("+");
      console.log(`[pack] ${label.padEnd(9)} done in ${elapsedMs}ms`);
    });
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }

  const frames: FrameEntry[] = [];
  const orderedBytes: Uint8Array[] = [];
  let totalBytes = 0;
  for (const h of sortedHours) {
    const packed = packedFrames.get(h)!;
    frames.push(packed.entry);
    orderedBytes.push(packed.bytes);
    totalBytes += packed.entry.wireBytes ?? packed.entry.bytes;
  }

  let bundle: BundleEntry | null = null;
  if (writeBundle && orderedBytes.length > 0) {
    const totalLen = orderedBytes.reduce((sum, b) => sum + b.byteLength, 0);
    const concat = new Uint8Array(totalLen);
    let offset = 0;
    for (const b of orderedBytes) {
      concat.set(b, offset);
      offset += b.byteLength;
    }
    const bundleSha = createHash("sha256").update(concat).digest("hex");
    const bundlePath = `${runId}/run.bin`;
    await Bun.write(join(outDir, bundlePath), concat);

    let bundleWireBytes: number | undefined;
    let bundleEncoding: "br" | "identity" = "identity";
    if (writeBrotliSidecar) {
      const bundleBr = brotliCompressSync(concat, {
        params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 6 },
      });
      await Bun.write(join(outDir, `${bundlePath}.br`), bundleBr);
      bundleWireBytes = bundleBr.byteLength;
      bundleEncoding = "br";
    }
    bundle = {
      path: bundlePath,
      bytes: concat.byteLength,
      sha256: bundleSha,
      ...(bundleWireBytes !== undefined ? { wireBytes: bundleWireBytes } : {}),
      contentEncoding: bundleEncoding,
      hours: sortedHours,
    };
    console.log(
      `[bundle] ${bundlePath} | raw=${(concat.byteLength / 1024 / 1024).toFixed(2)} MB${bundleWireBytes !== undefined ? ` | br=${(bundleWireBytes / 1024 / 1024).toFixed(2)} MB` : ""}`,
    );
  }

  const manifest: WeatherManifest = {
    schemaVersion: "1.0",
    region: NZ_REGION.id,
    source: {
      model: "NOAA GFS 0.25deg",
      provider: "NOAA/NCEP",
      bucket: "noaa-gfs-bdp-pds",
      license: "Public Domain",
      resolutionDeg: 0.25,
      disclaimer:
        "Interpolated 0.25deg numerical model grid (~21x28 km at 41S); not terrain-adjusted or station observations.",
    },
    processing: {
      packerVersion: PACKER_VERSION,
      sourceFormat: "GRIB2",
      rowOrderTransform: "north-to-south-to-south-to-north",
      longitudeTransform: NZ_REGION.longitudeTransform,
      precipitationNormalization: "3-hour-incremental",
      sourceObjectPrefix: `gfs.${dateYmd}/${cycleHh}/atmos/`,
    },
    runId,
    issuedAt: issuedDate.toISOString(),
    updatedAt: new Date().toISOString(),
    expiresAt: expiresDate.toISOString(),
    cadenceHours: 3,
    precipBucketHours: 3,
    grid: NZ_REGION.grid,
    variables: STANDARD_VARIABLES,
    artifactPrefix: runId,
    frames,
    bundle,
  };

  const manifestPath = join(outDir, "manifest.json");
  await Bun.write(manifestPath, JSON.stringify(manifest, null, 2));
  const totalSec = ((performance.now() - tRun0) / 1000).toFixed(1);
  console.log(
    `\nWrote manifest -> ${manifestPath} (${frames.length} frames, total ${(totalBytes / 1024 / 1024).toFixed(2)} MB, ${totalSec}s)`,
  );
  return manifest;
}
