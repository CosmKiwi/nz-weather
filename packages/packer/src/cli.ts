import { join } from "node:path";
import { findLatestAvailableGfsCycle } from "./fetch.ts";
import { packGfsRun } from "./pack.ts";

function parseArgs(argv: string[]) {
  let maxHour = 240;
  let concurrency = 6;
  let outDir = join(import.meta.dir, "..", "..", "..", "out", "run");
  let writeBr = false;
  let writeBundle = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--max-hour" && argv[i + 1]) {
      maxHour = Number.parseInt(argv[++i]!, 10);
    } else if (arg === "--concurrency" && argv[i + 1]) {
      concurrency = Number.parseInt(argv[++i]!, 10);
    } else if (arg === "--out" && argv[i + 1]) {
      outDir = argv[++i]!;
    } else if (arg === "--write-br") {
      writeBr = true;
    } else if (arg === "--bundle") {
      writeBundle = true;
    }
  }
  return { maxHour, concurrency, outDir, writeBr, writeBundle };
}

async function main() {
  const { maxHour, concurrency, outDir, writeBr, writeBundle } = parseArgs(process.argv.slice(2));
  const { dateYmd, cycleHh } = await findLatestAvailableGfsCycle(new Date(), fetch, maxHour);

  const hours: number[] = [];
  for (let h = 0; h <= maxHour; h += 3) {
    hours.push(h);
  }

  console.log(
    `Packing NOAA GFS ${dateYmd}T${cycleHh}Z (${hours.length} frames: f000..f${String(maxHour).padStart(3, "0")}, concurrency=${concurrency})`,
  );
  await packGfsRun({
    dateYmd,
    cycleHh,
    hours,
    outDir,
    concurrency,
    writeBrotliSidecar: writeBr,
    writeBundle,
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
