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
}

export interface ObjectWriter {
  write(
    key: string,
    data: Uint8Array | string,
    options: { type: string; contentEncoding?: string },
  ): Promise<void>;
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

      await writer.write(r2Key, body, {
        type: "application/octet-stream",
        ...(encoding !== "identity" ? { contentEncoding: encoding } : {}),
      });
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
  await writer.write(`data/${regionSlug}/manifest.json`, manifestJson, {
    type: "application/json; charset=utf-8",
  });
  if (isDefaultNz) {
    // Backwards-compatible default alias for v0.1/v0.2.1 clients
    await writer.write("data/manifest.json", manifestJson, {
      type: "application/json; charset=utf-8",
    });
  }

  const elapsedSec = ((performance.now() - t0) / 1000).toFixed(1);
  console.log(
    `[r2] Published ${keysToUpload.length} blobs + data/${regionSlug}/manifest.json${isDefaultNz ? " (+ data/manifest.json)" : ""} to r2://${config.bucket} (${encoding}) in ${elapsedSec}s`,
  );
  return updatedManifest;
}
