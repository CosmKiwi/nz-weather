import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeCWX1, NZ_REGION, STANDARD_VARIABLES, type WeatherManifest } from "@cosmkiwi/nz-weather";
import { pruneOldR2Runs, publishRunToR2, type ObjectWriter } from "../src/publish-r2.ts";

describe("publishRunToR2", () => {
  test("defaults to gzip, updates frame and bundle wireBytes/contentEncoding, and writes manifest last", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nz-weather-r2-"));
    try {
      const runId = "20261219T00Z";
      mkdirSync(join(dir, runId), { recursive: true });

      const frame = encodeCWX1({
        width: 2,
        height: 2,
        forecastHour: 6,
        validEpochSec: 1797660000n,
        prmsl: new Float32Array([1012, 1013, 1014, 1015]),
        u10: new Float32Array([1, 2, 3, 4]),
        v10: new Float32Array([-1, -2, -3, -4]),
        apcp: new Float32Array([0, 1, 2, 3]),
      });

      await Bun.write(join(dir, `${runId}/f006.bin`), frame);
      await Bun.write(join(dir, `${runId}/run.bin`), frame);

      const manifest: WeatherManifest = {
        schemaVersion: "1.0",
        region: "NZ",
        source: {
          model: "NOAA GFS 0.25deg",
          provider: "NOAA/NCEP",
          bucket: "noaa-gfs-bdp-pds",
          license: "Public Domain",
          resolutionDeg: 0.25,
          disclaimer: "Test",
        },
        processing: {
          packerVersion: "0.1.0",
          sourceFormat: "GRIB2",
          rowOrderTransform: "north-to-south-to-south-to-north",
          longitudeTransform: NZ_REGION.longitudeTransform,
          precipitationNormalization: "3-hour-incremental",
          sourceObjectPrefix: "gfs.20261219/00/atmos/",
        },
        runId,
        issuedAt: "2026-12-19T00:00:00Z",
        updatedAt: "2026-12-19T04:00:00Z",
        expiresAt: "2026-12-19T12:00:00Z",
        cadenceHours: 3,
        precipBucketHours: 3,
        grid: NZ_REGION.grid,
        variables: STANDARD_VARIABLES,
        artifactPrefix: runId,
        frames: [
          {
            hour: 6,
            validAt: "2026-12-19T06:00:00Z",
            path: `${runId}/f006.bin`,
            sourceObjectKey: "gfs.20261219/00/atmos/gfs.t00z.pgrb2.0p25.f006",
            bytes: frame.byteLength,
            sha256: "abc",
            wireBytes: 999999, // intentionally stale value from another encoding
            contentEncoding: "br",
          },
        ],
        bundle: {
          path: `${runId}/run.bin`,
          bytes: frame.byteLength,
          sha256: "def",
          wireBytes: 888888, // intentionally stale
          contentEncoding: "br",
          hours: [6],
        },
      };

      const writtenOrder: string[] = [];
      const writtenObjects = new Map<
        string,
        { data: Uint8Array | string; type: string; contentEncoding?: string }
      >();

      const mockWriter: ObjectWriter = {
        async write(key, data, options) {
          writtenOrder.push(key);
          writtenObjects.set(key, { data, ...options });
        },
      };

      const published = await publishRunToR2(
        dir,
        manifest,
        {
          accountId: "acc",
          accessKeyId: "key",
          secretAccessKey: "sec",
          bucket: "nz-weather-data",
        },
        mockWriter,
      );

      // Atomic cutover: manifest.json MUST be uploaded last
      expect(writtenOrder[writtenOrder.length - 1]).toBe("data/manifest.json");

      const frameObj = writtenObjects.get(`data/${runId}/f006.bin`)!;
      expect(frameObj.contentEncoding).toBe("gzip");
      expect(frameObj.data).toBeInstanceOf(Uint8Array);
      const unzipped = Bun.gunzipSync(frameObj.data as Uint8Array<ArrayBuffer>);
      expect(Array.from(unzipped)).toEqual(Array.from(frame));

      const bundleObj = writtenObjects.get(`data/${runId}/run.bin`)!;
      expect(bundleObj.contentEncoding).toBe("gzip");

      // Manifest wireBytes and contentEncoding match actual uploaded gzip lengths
      expect(published.frames[0]?.contentEncoding).toBe("gzip");
      expect(published.frames[0]?.wireBytes).toBe((frameObj.data as Uint8Array).byteLength);
      expect(published.bundle?.contentEncoding).toBe("gzip");
      expect(published.bundle?.wireBytes).toBe((bundleObj.data as Uint8Array).byteLength);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("pruneOldR2Runs keeps newest N runs + activeRunId, never deletes manifest.json or sibling regions", async () => {
    const existingKeys = [
      "data/manifest.json",
      "data/nz/manifest.json",
      "data/au-east/20261217T00Z/f006.bin",
      "data/20261218T00Z/f006.bin",
      "data/20261218T06Z/f006.bin",
      "data/20261218T12Z/f006.bin",
      "data/20261218T18Z/f006.bin",
      "data/20261219T00Z/f006.bin",
      "data/20261219T06Z/f006.bin",
    ];
    const deleted: string[] = [];
    const writer: ObjectWriter = {
      async write() {},
      async list(prefix) {
        return existingKeys.filter((k) => k.startsWith(prefix));
      },
      async delete(key) {
        deleted.push(key);
      },
    };

    const res = await pruneOldR2Runs("data", "20261218T00Z", 3, writer);
    // Keep newest 3 (19T06Z, 19T00Z, 18T18Z) + explicitly protected activeRunId (18T00Z)
    // Prune 18T12Z and 18T06Z only; never touch manifest.json or data/au-east/...
    expect(res.prunedRuns.sort()).toEqual(["20261218T06Z", "20261218T12Z"]);
    expect(deleted.sort()).toEqual([
      "data/20261218T06Z/f006.bin",
      "data/20261218T12Z/f006.bin",
    ]);
    expect(deleted).not.toContain("data/manifest.json");
    expect(deleted).not.toContain("data/nz/manifest.json");
    expect(deleted).not.toContain("data/au-east/20261217T00Z/f006.bin");
    expect(deleted).not.toContain("data/20261218T00Z/f006.bin");
  });
});
