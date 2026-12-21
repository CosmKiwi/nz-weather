import { join } from "node:path";
import { getRegionProfile, NZ_REGION, type RegionProfile } from "@cosmkiwi/nz-weather";
import { findLatestAvailableGfsCycle } from "./fetch.ts";
import { packGfsRun } from "./pack.ts";
import { publishRunToR2, readR2ConfigFromEnv } from "./publish-r2.ts";

function parseArgs(argv: string[]) {
  let maxHour = 240;
  let concurrency = 6;
  let outDir: string | null = null;
  let region: RegionProfile = NZ_REGION;
  let writeBr = false;
  let writeBundle = false;
  let publishR2 = false;
  let r2Encoding: "gzip" | "br" | "identity" = "gzip";

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--max-hour" && argv[i + 1]) {
      maxHour = Number.parseInt(argv[++i]!, 10);
    } else if (arg === "--concurrency" && argv[i + 1]) {
      concurrency = Number.parseInt(argv[++i]!, 10);
    } else if (arg === "--region" && argv[i + 1]) {
      const slug = argv[++i]!;
      const resolved = getRegionProfile(slug);
      if (!resolved) {
        throw new Error(
          `Unknown --region "${slug}" (expected nz, au-east, au-west, sw-pacific, or oceania)`,
        );
      }
      region = resolved;
    } else if (arg === "--out" && argv[i + 1]) {
      outDir = argv[++i]!;
    } else if (arg === "--write-br") {
      writeBr = true;
    } else if (arg === "--bundle") {
      writeBundle = true;
    } else if (arg === "--publish-r2") {
      publishR2 = true;
    } else if (arg === "--r2-encoding" && argv[i + 1]) {
      const enc = argv[++i]!;
      if (enc === "br" || enc === "gzip" || enc === "identity") {
        r2Encoding = enc;
      }
    }
  }
  const resolvedOutDir =
    outDir ??
    join(
      import.meta.dir,
      "..",
      "..",
      "..",
      "out",
      region.slug === "nz" ? "run" : `run-${region.slug}`,
    );
  return {
    maxHour,
    concurrency,
    region,
    outDir: resolvedOutDir,
    writeBr,
    writeBundle,
    publishR2,
    r2Encoding,
  };
}

async function main() {
  const { maxHour, concurrency, region, outDir, writeBr, writeBundle, publishR2, r2Encoding } =
    parseArgs(process.argv.slice(2));
  const { dateYmd, cycleHh } = await findLatestAvailableGfsCycle(new Date(), fetch, maxHour);

  const hours: number[] = [];
  for (let h = 0; h <= maxHour; h += 3) {
    hours.push(h);
  }

  console.log(
    `Packing NOAA GFS ${dateYmd}T${cycleHh}Z [${region.slug}] (${hours.length} frames: f000..f${String(maxHour).padStart(3, "0")}, concurrency=${concurrency})`,
  );
  const manifest = await packGfsRun({
    dateYmd,
    cycleHh,
    hours,
    outDir,
    region,
    concurrency,
    writeBrotliSidecar: writeBr,
    writeBundle,
  });

  if (publishR2) {
    const r2Config = readR2ConfigFromEnv();
    await publishRunToR2(outDir, manifest, { ...r2Config, encoding: r2Encoding });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
