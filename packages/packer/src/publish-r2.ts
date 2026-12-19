import { S3Client } from "bun";
import { join } from "node:path";
import { brotliCompressSync, gzipSync, constants as zlibConstants } from "node:zlib";
import type { WeatherManifest } from "@cosmkiwi/nz-weather";

export interface R2PublishConfig {
  readonly accountId: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly bucket: string;
  readonly encoding?: "br" | "gzip" | "identity";
  readonly concurrency?: number;
}

export function readR2ConfigFromEnv(): R2PublishConfig {
  const accountId = process.env.R2_ACCOUNT_ID;
  const accessKeyId = process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
  const bucket = process.env.R2_BUCKET ?? "nz-weather-data";

  if (!accountId || !accessKeyId || !secretAccessKey) {
    throw new Error(
      "Missing R2 credentials: set R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, and R2_SECRET_ACCESS_KEY",
    );
  }
  return { accountId, accessKeyId, secretAccessKey, bucket };
}

function encodePayload(raw: Uint8Array, encoding: "br" | "gzip" | "identity"): Uint8Array {
  if (encoding === "br") {
    return brotliCompressSync(raw, {
      params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 6 },
    });
  }
  if (encoding === "gzip") {
    return gzipSync(raw, { level: 6 });
  }
  return raw;
}

/**
 * Atomically publishes a packed run directory to Cloudflare R2:
 * 1. Uploads all immutable `data/{runId}/f{FFF}.bin` (+ optional `run.bin`) blobs first.
 * 2. Uploads `data/manifest.json` LAST so clients never observe a partial run.
 */
export async function publishRunToR2(
  outDir: string,
  manifest: WeatherManifest,
  config: R2PublishConfig,
): Promise<void> {
  const encoding = config.encoding ?? "br";
  const concurrency = config.concurrency ?? 8;

  const client = new S3Client({
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    bucket: config.bucket,
    endpoint: `https://${config.accountId}.r2.cloudflarestorage.com`,
  });

  const keysToUpload = manifest.frames.map((f) => f.path);
  if (manifest.bundle) {
    keysToUpload.push(manifest.bundle.path);
  }

  let idx = 0;
  const uploadWorker = async () => {
    while (idx < keysToUpload.length) {
      const relPath = keysToUpload[idx++]!;
      const raw = new Uint8Array(await Bun.file(join(outDir, relPath)).arrayBuffer());
      const body = encodePayload(raw, encoding);
      const r2Key = `data/${relPath}`;

      await client.write(r2Key, body, {
        type: "application/octet-stream",
        ...(encoding !== "identity" ? { contentEncoding: encoding } : {}),
      });
    }
  };

  const t0 = performance.now();
  await Promise.all(
    Array.from({ length: Math.min(concurrency, keysToUpload.length) }, () => uploadWorker()),
  );

  // Atomic cutover: publish manifest.json LAST
  const updatedManifest: WeatherManifest = {
    ...manifest,
    updatedAt: new Date().toISOString(),
    frames: manifest.frames.map((f) => ({ ...f, contentEncoding: encoding })),
  };
  await client.write("data/manifest.json", JSON.stringify(updatedManifest, null, 2), {
    type: "application/json; charset=utf-8",
  });

  const elapsedSec = ((performance.now() - t0) / 1000).toFixed(1);
  console.log(
    `[r2] Published ${keysToUpload.length} blobs + data/manifest.json to r2://${config.bucket} (${encoding}) in ${elapsedSec}s`,
  );
}
