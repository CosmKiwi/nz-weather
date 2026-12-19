import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { brotliCompressSync, constants as zlibConstants } from "node:zlib";
import {
  encodeCWX1,
  NZ_REGION,
  STANDARD_VARIABLES,
  type FrameEntry,
  type WeatherManifest,
} from "@cosmkiwi/nz-weather";
import { fetchGrib2Range, fetchIdxText, gfsObjectKey } from "./fetch.ts";
import { parseGfsIdx, selectShortIntervalApcp, selectWeatherTargets, type IdxEntry } from "./idx.ts";
import { convertPrmslPaToHpa, normalizeApcpTo3Hr } from "./normalize.ts";

const PACKER_VERSION = "0.1.0";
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

export interface PackRunOptions {
  readonly dateYmd: string;
  readonly cycleHh: string;
  readonly hours: readonly number[];
  readonly outDir: string;
  readonly writeBrotliSidecar?: boolean;
}

export async function packGfsRun(opts: PackRunOptions): Promise<WeatherManifest> {
  const { dateYmd, cycleHh, hours, outDir, writeBrotliSidecar = false } = opts;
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

  const frames: FrameEntry[] = [];
  let prev3HrApcp: Float32Array | null = null;

  for (const hour of sortedHours) {
    const t0 = performance.now();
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
      apcpEntry ? fetchAndCropVar(objectKey, apcpEntry, tmpDir, `f${fff}_apcp`) : Promise.resolve(null),
    ]);

    const prmslHpa = convertPrmslPaToHpa(prmslRes.grid);

    let apcp3Hr: Float32Array;
    if (hour === 0 || !apcpRes) {
      apcp3Hr = new Float32Array(cellCount); // 0.0 mm
      prev3HrApcp = apcp3Hr;
    } else {
      const intervalHours = apcpRes.meta.temporal.stat_time_range_length;
      if (intervalHours !== 3 && intervalHours !== 6) {
        throw new Error(
          `Unexpected GRIB2 Template 4.8 interval for ${objectKey}: ${String(intervalHours)}h`,
        );
      }
      apcp3Hr = normalizeApcpTo3Hr(apcpRes.grid, prev3HrApcp, intervalHours);
      prev3HrApcp = intervalHours === 3 ? apcp3Hr : null;
    }

    const validEpochSec = issuedEpochSec + BigInt(hour * 3600);
    const validAt = new Date(Number(validEpochSec) * 1000).toISOString();

    const cwx1Bytes = encodeCWX1({
      width,
      height,
      forecastHour: hour,
      validEpochSec,
      prmsl: prmslHpa,
      u10: u10Res.grid,
      v10: v10Res.grid,
      apcp: apcp3Hr,
    });

    const sha256 = createHash("sha256").update(cwx1Bytes).digest("hex");
    const brBytes = brotliCompressSync(cwx1Bytes, {
      params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 6 },
    });

    const relPath = `${runId}/f${fff}.bin`;
    await Bun.write(join(outDir, relPath), cwx1Bytes);
    if (writeBrotliSidecar) {
      await Bun.write(join(outDir, `${relPath}.br`), brBytes);
    }

    frames.push({
      hour,
      validAt,
      path: relPath,
      sourceObjectKey: objectKey,
      bytes: cwx1Bytes.byteLength,
      sha256,
      wireBytes: brBytes.byteLength,
      contentEncoding: "br",
    });

    const elapsedMs = Math.round(performance.now() - t0);
    console.log(
      `[pack] f${fff} -> ${relPath} | raw=${cwx1Bytes.byteLength} B | br=${brBytes.byteLength} B (${((brBytes.byteLength / cwx1Bytes.byteLength) * 100).toFixed(1)}%) | ${elapsedMs}ms`,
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
    bundle: null,
  };

  const manifestPath = join(outDir, "manifest.json");
  await Bun.write(manifestPath, JSON.stringify(manifest, null, 2));
  console.log(`\nWrote manifest -> ${manifestPath} (${frames.length} frames)`);
  return manifest;
}
