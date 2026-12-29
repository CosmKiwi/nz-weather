import { S3Client } from "bun";
import { join } from "node:path";
import { brotliCompressSync, gzipSync, constants as zlibConstants } from "node:zlib";
import {
  getRegionProfile,
  type BundleEntry,
  type WeatherManifest,
} from "@cosmkiwi/nz-weather";

export type TransportEncoding = "gzip" | "br" | "identity";

export interface R2PublishConfig {
  readonly accountId?: string;
  readonly endpoint?: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly bucket: string;
  /** Default "gzip" so both browsers and Cloudflare Workers DecompressionStream("gzip") decode natively. */
  readonly encoding?: TransportEncoding;
  readonly concurrency?: number;
  /**
   * Optional count-based retention: keep the newest N `YYYYMMDDTHHZ/` runs per region
   * (always protecting the active `manifest.runId` and never touching `manifest.json`).
   */
  readonly retainRuns?: number;
}

export interface ObjectWriter {
  write(
    key: string,
    data: Uint8Array | string,
    options: { type: string; contentEncoding?: string },
  ): Promise<void>;
  list?(prefix: string): Promise<string[]>;
  delete?(key: string): Promise<void>;
}

async function retryOp<T>(fn: () => Promise<T>, maxAttempts = 3, baseDelayMs = 250): Promise<T> {
  let lastErr: unknown = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt === maxAttempts) throw err;
      await new Promise((r) => setTimeout(r, baseDelayMs * 2 ** (attempt - 1)));
    }
  }
  throw lastErr;
}

const RUN_ID_DIR_RE = /^\d{8}T\d{2}Z$/;

/**
 * Count-based R2 pruning: deletes only `YYYYMMDDTHHZ/*` prefixes older than the
 * newest `retainRuns` cycles for a single region, always protecting `activeRunId`
 * and never touching `manifest.json` or sibling region prefixes.
 */
export async function pruneOldR2Runs(
  r2Prefix: string,
  activeRunId: string,
  retainRuns: number,
  writer: ObjectWriter,
): Promise<{ prunedRuns: string[]; deletedKeys: number }> {
  if (!writer.list || !writer.delete || retainRuns < 1) {
    return { prunedRuns: [], deletedKeys: 0 };
  }
  const prefixWithSlash = r2Prefix.endsWith("/") ? r2Prefix : `${r2Prefix}/`;
  const allKeys = await writer.list(prefixWithSlash);

  const keysByRun = new Map<string, string[]>();
  for (const key of allKeys) {
    if (!key.startsWith(prefixWithSlash)) continue;
    const rel = key.slice(prefixWithSlash.length);
    const slashIdx = rel.indexOf("/");
    if (slashIdx <= 0) continue; // never touch top-level files like manifest.json
    const runDir = rel.slice(0, slashIdx);
    if (!RUN_ID_DIR_RE.test(runDir)) continue; // never touch sibling region prefixes (e.g. data/au-east/...)
    const list = keysByRun.get(runDir) ?? [];
    list.push(key);
    keysByRun.set(runDir, list);
  }

  // ISO-8601 YYYYMMDDTHHZ sorts chronologically in descending lexicographic order
  const sortedRuns = [...keysByRun.keys()].sort().reverse();
  const keep = new Set<string>(sortedRuns.slice(0, Math.max(1, retainRuns)));
  keep.add(activeRunId);

  const prunedRuns: string[] = [];
  let deletedKeys = 0;
  for (const runDir of sortedRuns) {
    if (keep.has(runDir)) continue;
    const keys = keysByRun.get(runDir) ?? [];
    for (const key of keys) {
      await retryOp(() => writer.delete!(key));
      deletedKeys += 1;
    }
    prunedRuns.push(runDir);
  }

  return { prunedRuns, deletedKeys };
}

export function readR2ConfigFromEnv(): R2PublishConfig {
  const accountId = process.env.R2_ACCOUNT_ID || process.env.CLOUDFLARE_ACCOUNT_ID;
  const endpoint =
    process.env.R2_ENDPOINT ||
    (accountId ? `https://${accountId}.r2.cloudflarestorage.com` : undefined);
  const accessKeyId = process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
  const bucket = process.env.R2_BUCKET || "nz-weather-data";

  if (!endpoint || !accessKeyId || !secretAccessKey) {
    throw new Error(
      "Missing R2 credentials: set R2_ENDPOINT (or CLOUDFLARE_ACCOUNT_ID / R2_ACCOUNT_ID), R2_ACCESS_KEY_ID, and R2_SECRET_ACCESS_KEY",
    );
  }
  return { accountId, endpoint, accessKeyId, secretAccessKey, bucket };
}

export function encodeTransportPayload(raw: Uint8Array, encoding: TransportEncoding): Uint8Array {
  if (encoding === "gzip") {
    return gzipSync(raw, { level: 6 });
  }
  if (encoding === "br") {
    return brotliCompressSync(raw, {
      params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 6 },
    });
  }
  return raw;
}

/**
 * Atomically publishes a packed run directory to Cloudflare R2:
 * 1. Uploads all immutable `data/{runId}/f{FFF}.bin` (+ optional `run.bin`) blobs first,
 *    recording the exact uploaded `wireBytes` and `contentEncoding`.
 * 2. Uploads `data/manifest.json` LAST so clients never observe a partial run.
 */
export async function publishRunToR2(
  outDir: string,
  manifest: WeatherManifest,
  config: R2PublishConfig,
  writerOverride?: ObjectWriter,
): Promise<WeatherManifest> {
  const encoding: TransportEncoding = config.encoding ?? "gzip";
  const concurrency = config.concurrency ?? 8;

  const writer: ObjectWriter =
    writerOverride ??
    (() => {
      const endpoint =
        config.endpoint ||
        (config.accountId ? `https://${config.accountId}.r2.cloudflarestorage.com` : undefined);
      if (!endpoint) {
        throw new Error("R2PublishConfig requires either endpoint or accountId");
      }
      const client = new S3Client({
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
        bucket: config.bucket,
        endpoint,
      });
      return {
        async write(key, data, options) {
          await client.write(key, data, options);
        },
        async list(prefix) {
          const keys: string[] = [];
          let continuationToken: string | undefined;
          while (true) {
            const res = await client.list({
              prefix,
              ...(continuationToken ? { continuationToken } : {}),
            });
            for (const item of res.contents ?? []) {
              if (item.key) keys.push(item.key);
            }
            if (!res.isTruncated || !res.nextContinuationToken) break;
            continuationToken = res.nextContinuationToken;
          }
          return keys;
        },
        async delete(key) {
          await client.delete(key);
        },
      };
    })();

  const regionSlug = getRegionProfile(manifest.region)?.slug ?? "nz";
  const isDefaultNz = regionSlug === "nz";
  const r2Prefix = isDefaultNz ? "data" : `data/${regionSlug}`;

  const keysToUpload = manifest.frames.map((f) => f.path);
  if (manifest.bundle) {
    keysToUpload.push(manifest.bundle.path);
  }

  const uploadedWireBytes = new Map<string, number>();

  let idx = 0;
  const uploadWorker = async () => {
    while (idx < keysToUpload.length) {
      const relPath = keysToUpload[idx++]!;
      const raw = new Uint8Array(await Bun.file(join(outDir, relPath)).arrayBuffer());
      const body = encodeTransportPayload(raw, encoding);
      const r2Key = `${r2Prefix}/${relPath}`;

      await retryOp(() =>
        writer.write(r2Key, body, {
          type: "application/octet-stream",
          ...(encoding !== "identity" ? { contentEncoding: encoding } : {}),
        }),
      );
      uploadedWireBytes.set(relPath, body.byteLength);
    }
  };

  const t0 = performance.now();
  await Promise.all(
    Array.from({ length: Math.min(concurrency, keysToUpload.length) }, () => uploadWorker()),
  );

  const updatedBundle: BundleEntry | null = manifest.bundle
    ? {
        ...manifest.bundle,
        wireBytes: uploadedWireBytes.get(manifest.bundle.path) ?? manifest.bundle.bytes,
        contentEncoding: encoding,
      }
    : null;

  // Upload optional catchments.json sidecar (versioned under runId + atomic pointer) BEFORE manifest.json
  if (manifest.catchmentsUrl) {
    const localCatchments = Bun.file(join(outDir, manifest.catchmentsUrl));
    if (await localCatchments.exists()) {
      const catchmentsJson = await localCatchments.text();
      await retryOp(() =>
        writer.write(`${r2Prefix}/${manifest.catchmentsUrl}`, catchmentsJson, {
          type: "application/json; charset=utf-8",
        }),
      );
      await retryOp(() =>
        writer.write(`data/${regionSlug}/catchments.json`, catchmentsJson, {
          type: "application/json; charset=utf-8",
        }),
      );
    }
  }

  // Atomic cutover: publish manifest.json LAST with exact uploaded wireBytes & contentEncoding
  const updatedManifest: WeatherManifest = {
    ...manifest,
    updatedAt: new Date().toISOString(),
    frames: manifest.frames.map((f) => ({
      ...f,
      wireBytes: uploadedWireBytes.get(f.path) ?? f.bytes,
      contentEncoding: encoding,
    })),
    bundle: updatedBundle,
  };

  const manifestJson = JSON.stringify(updatedManifest, null, 2);
  await retryOp(() =>
    writer.write(`data/${regionSlug}/manifest.json`, manifestJson, {
      type: "application/json; charset=utf-8",
    }),
  );
  if (isDefaultNz) {
    // Backwards-compatible default alias for v0.1/v0.2.1 clients
    await retryOp(() =>
      writer.write("data/manifest.json", manifestJson, {
        type: "application/json; charset=utf-8",
      }),
    );
  }

  if (config.retainRuns !== undefined && config.retainRuns >= 1) {
    const { prunedRuns, deletedKeys } = await pruneOldR2Runs(
      r2Prefix,
      updatedManifest.runId,
      config.retainRuns,
      writer,
    );
    if (deletedKeys > 0) {
      console.log(
        `[r2] Pruned ${prunedRuns.length} old run(s) (${deletedKeys} objects) under ${r2Prefix}/ (retained ${config.retainRuns})`,
      );
    }
  }

  const elapsedSec = ((performance.now() - t0) / 1000).toFixed(1);
  console.log(
    `[r2] Published ${keysToUpload.length} blobs + data/${regionSlug}/manifest.json${isDefaultNz ? " (+ data/manifest.json)" : ""} to r2://${config.bucket} (${encoding}) in ${elapsedSec}s`,
  );
  return updatedManifest;
}
