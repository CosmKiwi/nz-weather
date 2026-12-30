import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { brotliCompressSync, constants as zlibConstants } from "node:zlib";
import {
  encodeCWX1,
  EXTENDED_VARIABLES,
  NZ_REGION,
  type BundleEntry,
  type FrameEntry,
  type GridSpec,
  type RegionProfile,
  type WeatherManifest,
} from "@cosmkiwi/nz-weather";
import { fetchGrib2Range, fetchIdxText, gfsObjectKey } from "./fetch.ts";
import { computeCatchmentsForecast, type CatchmentFramePlanes } from "./catchments.ts";
import { parseGfsIdx, selectShortIntervalApcp, selectWeatherTargets, type IdxEntry } from "./idx.ts";
import {
  convertPrmslPaToHpa,
  convertTmpKelvinToCelsius,
  normalizeApcpTo3Hr,
  normalizeTcdcPct,
} from "./normalize.ts";

const PACKER_VERSION = "0.3.2";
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
  readonly tmp2mC: Float32Array;
  readonly tcdcPct: Float32Array;
}

/**
 * Buffered byte reader over a Bun `ReadableStream<Uint8Array>` for reading exact
 * length-prefixed responses from a long-lived `grib2-crop batch` worker process.
 */
class StreamByteReader {
  private reader: { read(): Promise<{ value?: Uint8Array; done: boolean }> };
  private chunks: Uint8Array[] = [];
  private buffered = 0;

  constructor(stream: { getReader(): { read(): Promise<{ value?: Uint8Array; done: boolean }> } }) {
    this.reader = stream.getReader();
  }

  async readExact(n: number): Promise<Uint8Array> {
    while (this.buffered < n) {
      const { value, done } = await this.reader.read();
      if (done) {
        throw new Error(`Unexpected EOF from grib2-crop batch (needed ${n}B, had ${this.buffered}B)`);
      }
      if (value && value.byteLength > 0) {
        this.chunks.push(value);
        this.buffered += value.byteLength;
      }
    }
    const out = new Uint8Array(n);
    let offset = 0;
    while (offset < n) {
      const head = this.chunks[0]!;
      const take = Math.min(head.byteLength, n - offset);
      out.set(head.subarray(0, take), offset);
      offset += take;
      this.buffered -= take;
      if (take === head.byteLength) {
        this.chunks.shift();
      } else {
        this.chunks[0] = head.subarray(take);
      }
    }
    return out;
  }

  async readU32LE(): Promise<number> {
    const b = await this.readExact(4);
    return new DataView(b.buffer, b.byteOffset, 4).getUint32(0, true);
  }
}

/**
 * Single long-lived `grib2-crop batch` process communicating via binary length-prefixed
 * stdin/stdout frames (zero temp `.grib2` files, zero per-slice process spawn overhead).
 */
class Grib2BatchWorker {
  private proc: ReturnType<typeof Bun.spawn>;
  private reader: StreamByteReader;
  private chain: Promise<unknown> = Promise.resolve();
  private textDecoder = new TextDecoder();

  constructor(grid: GridSpec) {
    const step = Math.max(1, Math.round(grid.dx / 0.25));
    this.proc = Bun.spawn(
      [
        GRIB2_CROP_BIN,
        "batch",
        "--lon-min",
        String(grid.lonMin),
        "--lat-min",
        String(grid.latMin),
        "--width",
        String(grid.width),
        "--height",
        String(grid.height),
        "--step",
        String(step),
      ],
      {
        stdin: "pipe",
        stdout: "pipe",
        stderr: "inherit",
      },
    );
    this.reader = new StreamByteReader(this.proc.stdout as ReadableStream<Uint8Array>);
  }

  decode(gribBytes: Uint8Array, tag: string): Promise<{ grid: Float32Array; meta: Grib2CropMeta }> {
    const run = this.chain.then(() => this.decodeSerial(gribBytes, tag));
    this.chain = run.catch(() => {});
    return run;
  }

  private async decodeSerial(
    gribBytes: Uint8Array,
    tag: string,
  ): Promise<{ grid: Float32Array; meta: Grib2CropMeta }> {
    const stdin = this.proc.stdin as import("bun").FileSink;
    const lenBuf = new Uint8Array(4);
    new DataView(lenBuf.buffer).setUint32(0, gribBytes.byteLength, true);
    stdin.write(lenBuf);
    stdin.write(gribBytes);
    await stdin.flush();

    const statusBytes = await this.reader.readExact(1);
    if (statusBytes[0] !== 0) {
      const errLen = await this.reader.readU32LE();
      const errMsg = this.textDecoder.decode(await this.reader.readExact(errLen));
      throw new Error(`grib2-crop batch failed for ${tag}: ${errMsg}`);
    }

    const metaLen = await this.reader.readU32LE();
    const metaJson = this.textDecoder.decode(await this.reader.readExact(metaLen));
    const meta = JSON.parse(metaJson) as Grib2CropMeta;

    const f32Len = await this.reader.readU32LE();
    const raw = await this.reader.readExact(f32Len);
    // Copy into aligned ArrayBuffer for Float32Array safety
    const aligned = new ArrayBuffer(raw.byteLength);
    new Uint8Array(aligned).set(raw);
    const grid = new Float32Array(aligned);
    return { grid, meta };
  }

  async close(): Promise<void> {
    try {
      const stdin = this.proc.stdin as import("bun").FileSink;
      stdin.write(new Uint8Array(4)); // length 0 -> clean exit
      await stdin.end();
    } catch {
      // Process may already have exited
    }
    await this.proc.exited;
  }
}

class Grib2BatchPool {
  private workers: Grib2BatchWorker[];
  private rr = 0;

  constructor(grid: GridSpec, size: number) {
    this.workers = Array.from({ length: Math.max(1, size) }, () => new Grib2BatchWorker(grid));
  }

  decode(gribBytes: Uint8Array, tag: string): Promise<{ grid: Float32Array; meta: Grib2CropMeta }> {
    const w = this.workers[this.rr++ % this.workers.length]!;
    return w.decode(gribBytes, tag);
  }

  async close(): Promise<void> {
    await Promise.all(this.workers.map((w) => w.close()));
  }
}

async function fetchAndCropVar(
  objectKey: string,
  entry: IdxEntry,
  pool: Grib2BatchPool,
  tag: string,
): Promise<{ grid: Float32Array; meta: Grib2CropMeta; wireBytes: number }> {
  const fetched = await fetchGrib2Range(objectKey, entry);
  const { grid, meta } = await pool.decode(fetched.bytes, tag);
  return { grid, meta, wireBytes: fetched.bytes.byteLength };
}

async function fetchRawHour(
  dateYmd: string,
  cycleHh: string,
  hour: number,
  pool: Grib2BatchPool,
  cellCount: number,
): Promise<RawDecodedHour> {
  const fff = String(hour).padStart(3, "0");
  const objectKey = gfsObjectKey(dateYmd, cycleHh, hour);
  const idxRes = await fetchIdxText(dateYmd, cycleHh, hour);
  const targets = selectWeatherTargets(parseGfsIdx(idxRes.text));

  if (!targets.prmsl || !targets.u10 || !targets.v10) {
    throw new Error(`Missing PRMSL/UGRD/VGRD in ${objectKey}.idx`);
  }

  const apcpEntry = selectShortIntervalApcp(targets.apcpAll, hour);

  const [prmslRes, u10Res, v10Res, apcpRes, tmpRes, tcdcRes] = await Promise.all([
    fetchAndCropVar(objectKey, targets.prmsl, pool, `f${fff}_prmsl`),
    fetchAndCropVar(objectKey, targets.u10, pool, `f${fff}_u10`),
    fetchAndCropVar(objectKey, targets.v10, pool, `f${fff}_v10`),
    apcpEntry
      ? fetchAndCropVar(objectKey, apcpEntry, pool, `f${fff}_apcp`)
      : Promise.resolve(null),
    targets.tmp2m
      ? fetchAndCropVar(objectKey, targets.tmp2m, pool, `f${fff}_tmp2m`)
      : Promise.resolve(null),
    targets.tcdc
      ? fetchAndCropVar(objectKey, targets.tcdc, pool, `f${fff}_tcdc`)
      : Promise.resolve(null),
  ]);

  const nanGrid = () => new Float32Array(cellCount).fill(Number.NaN);

  return {
    hour,
    objectKey,
    prmslHpa: convertPrmslPaToHpa(prmslRes.grid),
    u10: u10Res.grid,
    v10: v10Res.grid,
    apcpRaw: apcpRes ? apcpRes.grid : null,
    apcpIntervalHours: apcpRes ? apcpRes.meta.temporal.stat_time_range_length : null,
    tmp2mC: tmpRes ? convertTmpKelvinToCelsius(tmpRes.grid) : nanGrid(),
    tcdcPct: tcdcRes ? normalizeTcdcPct(tcdcRes.grid) : nanGrid(),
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
  readonly region?: RegionProfile;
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
    region = NZ_REGION,
    concurrency = 6,
    writeBrotliSidecar = false,
    writeBundle = false,
  } = opts;

  const tRun0 = performance.now();
  const runId = `${dateYmd}T${cycleHh}Z`;
  const runDir = join(outDir, runId);
  mkdirSync(runDir, { recursive: true });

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
  // NOAA GFS takes ~4h 45m to publish f240; 15h from cycle init gives ~4h buffer for cron jitter
  const expiresDate = new Date(issuedDate.getTime() + 15 * 3600 * 1000);

  const { width, height } = region.grid;
  const cellCount = width * height;
  const sortedHours = [...hours].sort((a, b) => a - b);
  const units = groupIntoSixHourUnits(sortedHours);

  const packedFrames = new Map<number, { entry: FrameEntry; bytes: Uint8Array }>();
  const catchmentPlanes: CatchmentFramePlanes[] = [];
  const pool = new Grib2BatchPool(region.grid, Math.min(4, Math.max(1, concurrency)));

  try {
    await runWithConcurrency(units, concurrency, async (unit) => {
      const tUnit0 = performance.now();
      // Fetch both hours in the 6-hour unit in parallel
      const raws = await Promise.all(
        unit.map((h) => fetchRawHour(dateYmd, cycleHh, h, pool, cellCount)),
      );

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
          tmp2m: raw.tmp2mC,
          tcdc: raw.tcdcPct,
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
        if (region.slug === "nz" && raw.hour > 0) {
          catchmentPlanes.push({
            hour: raw.hour,
            apcp: apcp3Hr,
            tmp2m: raw.tmp2mC,
            tcdc: raw.tcdcPct,
          });
        }
      }

      const elapsedMs = Math.round(performance.now() - tUnit0);
      const label = unit.map((h) => `f${String(h).padStart(3, "0")}`).join("+");
      console.log(`[pack:${region.slug}] ${label.padEnd(9)} done in ${elapsedMs}ms`);
    });
  } finally {
    await pool.close();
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
      `[bundle:${region.slug}] ${bundlePath} | raw=${(concat.byteLength / 1024 / 1024).toFixed(2)} MB${bundleWireBytes !== undefined ? ` | br=${(bundleWireBytes / 1024 / 1024).toFixed(2)} MB` : ""}`,
    );
  }

  let catchmentsUrl: string | undefined;
  if (region.slug === "nz" && catchmentPlanes.length > 0) {
    const tCatch0 = performance.now();
    const catchmentsPayload = computeCatchmentsForecast({
      runId,
      issuedAt: issuedDate.toISOString(),
      model: "NOAA GFS 0.25°",
      frames: catchmentPlanes,
    });
    const relCatchmentsPath = `${runId}/catchments.json`;
    const catchmentsJson = JSON.stringify(catchmentsPayload);
    await Bun.write(join(outDir, relCatchmentsPath), catchmentsJson);
    await Bun.write(join(outDir, "catchments.json"), catchmentsJson);
    catchmentsUrl = relCatchmentsPath;
    console.log(
      `[catchments:nz] ${relCatchmentsPath} | ${catchmentsPayload.catchments.length} catchments, ${catchmentsPayload.hours.length} steps, ${(catchmentsJson.length / 1024).toFixed(1)} KB (${(performance.now() - tCatch0).toFixed(1)}ms)`,
    );
  }

  const manifest: WeatherManifest = {
    schemaVersion: "1.0",
    region: region.id,
    source: {
      model:
        region.grid.dx === 0.25
          ? "NOAA GFS 0.25deg"
          : `NOAA GFS ${region.grid.dx.toFixed(2)}deg`,
      provider: "NOAA/NCEP",
      bucket: "noaa-gfs-bdp-pds",
      license: "Public Domain",
      resolutionDeg: region.grid.dx,
      disclaimer:
        region.grid.dx === 0.25
          ? "Interpolated 0.25deg numerical model grid (~21x28 km at 41S); not terrain-adjusted or station observations."
          : `Interpolated ${region.grid.dx.toFixed(2)}deg synoptic overview grid (downsampled from NOAA GFS 0.25deg); not terrain-adjusted or station observations.`,
    },
    processing: {
      packerVersion: PACKER_VERSION,
      sourceFormat: "GRIB2",
      rowOrderTransform: "north-to-south-to-south-to-north",
      longitudeTransform: region.longitudeTransform,
      precipitationNormalization: "3-hour-incremental",
      sourceObjectPrefix: `gfs.${dateYmd}/${cycleHh}/atmos/`,
    },
    runId,
    issuedAt: issuedDate.toISOString(),
    updatedAt: new Date().toISOString(),
    expiresAt: expiresDate.toISOString(),
    cadenceHours: 3,
    precipBucketHours: 3,
    grid: region.grid,
    variables: EXTENDED_VARIABLES,
    artifactPrefix: runId,
    frames,
    bundle,
    ...(catchmentsUrl ? { catchmentsUrl } : {}),
  };

  const manifestPath = join(outDir, "manifest.json");
  await Bun.write(manifestPath, JSON.stringify(manifest, null, 2));
  const totalSec = ((performance.now() - tRun0) / 1000).toFixed(1);
  console.log(
    `\nWrote manifest [${region.slug}] -> ${manifestPath} (${frames.length} frames, total ${(totalBytes / 1024 / 1024).toFixed(2)} MB, ${totalSec}s)`,
  );
  return manifest;
}
