import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const DOCS_SITE = join(ROOT, "docs-site");
const GUIDES_OUT = join(DOCS_SITE, "guides");

const PAGES_BASE = "https://cosmkiwi.github.io/nz-weather";
const RAW_GITHUB_BASE = "https://raw.githubusercontent.com/CosmKiwi/nz-weather/main";

const GUIDE_FILES = [
  "wire-format.md",
  "edge-api-and-mcp.md",
  "packer-and-self-hosting.md",
] as const;

const CORE_SOURCE_FILES = [
  "types.ts",
  "regions.ts",
  "codec.ts",
  "precip.ts",
  "index.ts",
] as const;

function resolveVersion(): string {
  const fromEnv = process.env.RELEASE_VERSION?.trim();
  if (fromEnv) return fromEnv.replace(/^v/, "");

  try {
    const proc = Bun.spawnSync(
      ["git", "describe", "--tags", "--match", "v[0-9]*", "--abbrev=0"],
      { cwd: ROOT, stdout: "pipe", stderr: "pipe" },
    );
    if (proc.exitCode === 0) {
      const tag = new TextDecoder().decode(proc.stdout).trim();
      if (tag) return tag.replace(/^v/, "");
    }
  } catch {
    // Fallback to package.json
  }

  const pkg = JSON.parse(
    readFileSync(join(ROOT, "packages", "core", "package.json"), "utf8"),
  ) as { version: string };
  return pkg.version;
}

function buildLlmsTxt(version: string): string {
  return `# \`@cosmkiwi/nz-weather\` (v${version})

> High-signal New Zealand & Tasman Sea synoptic weather infrastructure: NOAA GFS 0.25° byte-range ingestion, compact \`CWX1\` binary frames on Cloudflare R2, Cloudflare Worker REST + MCP edge API, and a 60 FPS Svelte 5 PWA powered by \`@cosmkiwi/edge-spatial-wasm\` and \`@cosmkiwi/anz-address-svelte\`.

- **Docs Site:** ${PAGES_BASE}/
- **Full Reference:** ${PAGES_BASE}/llms-full.txt
- **Guides:**
  - Wire Format (\`CWX1\` + \`manifest.json\`): ${PAGES_BASE}/guides/wire-format.md
  - Edge API & MCP: ${PAGES_BASE}/guides/edge-api-and-mcp.md
  - Packer & Self-Hosting: ${PAGES_BASE}/guides/packer-and-self-hosting.md
- **Repository Docs (Raw Markdown):**
  - README: ${RAW_GITHUB_BASE}/README.md
  - Architecture: ${RAW_GITHUB_BASE}/ARCHITECTURE.md
  - Roadmap: ${RAW_GITHUB_BASE}/ROADMAP.md
  - Agents Guide: ${RAW_GITHUB_BASE}/AGENTS.md

---

## Choosing the Right Surface

| Goal | Recommended Surface | Notes |
| :--- | :--- | :--- |
| Decode \`CWX1\` frames / 6-hr precip / wind vectors | \`@cosmkiwi/nz-weather\` (\`packages/core\`) | Zero runtime dependencies; TypeScript ESM (\`decodeCWX1\`, \`encodeCWX1\`, \`combinePrecip6Hr\`, \`windFromUV\`). |
| Point forecast from any app or script | Edge Worker \`GET /api/point?lat=&lon=&hour=\` | Zero client download; antimeridian-safe bilinear interpolation over 0.25° GFS grid. |
| NZ hydro & river catchment rainfall | Edge Worker \`GET /api/catchments\` | Area-weighted 0.25° GFS rainfall & temperature across 66 NZ hydro storage & flood river basins (\`?group=hydro\\|river\\|all\`, \`?sort=h24\\|h72\\|h120\\|h240\\|name\`, \`?id=pukaki\`). |
| AI agent / LLM tool calls | Edge Worker \`POST /mcp\` (JSON-RPC 2.0) | Tools: \`nz_weather_manifest\`, \`nz_weather_point_forecast\`, \`nz_weather_catchment_forecast\`. |
| Interactive 60 FPS synoptic map + street pin | \`packages/app\` (Svelte 5 PWA) | Canvas2D + Web Worker (\`@cosmkiwi/edge-spatial-wasm/web\`, \`verticesF32\`) + \`@cosmkiwi/anz-address-svelte\`. |
| Pack NOAA GFS 0.25° runs & publish to R2 | \`@cosmkiwi/nz-weather-pack\` (\`bun run pack:run\`) | Pure-Rust \`grib2-crop\` (\`grib 0.21.1\` \`wasm-default\`, zero C deps) + parallel HTTP 206 Range fetches. |

---

## Critical Gotchas

1. **Honest 0.25° model resolution:** Data is an interpolated **0.25° NOAA GFS numerical model grid** (~21 × 28 km at 41°S) — **not** terrain-adjusted forecasts or station observations. Always surface provenance and disclaimers in UIs.
2. **Antimeridian longitude wrapping (Chatham Islands):** The NZ/Tasman grid spans monotonic \`150.0°E..190.0°E\` (\`170°W\`). Negative WGS84 longitudes (e.g. \`-176.55°\`) are automatically wrapped (\`lon < 0 ? lon + 360 : lon\`) across \`sampleGridBilinearTS\`, \`@cosmkiwi/edge-spatial-wasm\`, and \`projection.ts\`.
3. **3-hour incremental \`apcp\` vs. 6-hour rainfall wash:** Every \`CWX1\` frame stores a uniform **3-hour incremental** precipitation total (\`precipBucketHours: 3\`). Call \`combinePrecip6Hr(prev3Hr, curr3Hr)\` for MetVUW-style rolling 6-hour rainfall totals.
4. **R2 transport encoding defaults to \`gzip\`:** \`publishRunToR2()\` defaults to \`Content-Encoding: gzip\` so both browsers and Cloudflare Workers' \`DecompressionStream("gzip")\` (used by \`/api/point\` and \`/mcp\`) decode frames natively. Only use \`--r2-encoding br\` for static-only buckets without Worker point queries.
5. **Freshness semantics (\`issuedAt\` vs \`updatedAt\` vs \`expiresAt\`):** \`issuedAt\` is the NOAA GFS cycle init time; \`updatedAt\` is publication time; \`expiresAt\` is \`issuedAt + 12h\`. A \`stale: true\` run still serves valid forecast data and should be badged clearly rather than dropped.
6. **Integrity vs. transport bytes:** \`bytes\` and \`sha256\` in \`manifest.json\` **always** describe the **uncompressed \`CWX1\` binary** (what \`fetch()\` delivers after transparent decompression). \`wireBytes\` and \`contentEncoding\` describe HTTP transport.

---

## Canonical Recipes

### 1. Decode \`CWX1\` Frames & Compute Rolling 6-Hr Rain (\`@cosmkiwi/nz-weather\`)
\`\`\`ts
import { combinePrecip6Hr, decodeCWX1, windFromUV } from "@cosmkiwi/nz-weather";

const [buf3, buf6] = await Promise.all([
  fetch("/data/20261219T06Z/f003.bin").then((r) => r.arrayBuffer()),
  fetch("/data/20261219T06Z/f006.bin").then((r) => r.arrayBuffer()),
]);
const f003 = decodeCWX1(buf3);
const f006 = decodeCWX1(buf6);
const rain6Hr = combinePrecip6Hr(f003.apcp, f006.apcp);
const wind = windFromUV(f006.u10[0]!, f006.v10[0]!); // { speedMs, speedKnots, fromDeg }
\`\`\`

### 2. Edge REST Point & Catchment Forecasts (\`GET /api/point\`, \`GET /api/catchments\`)
\`\`\`bash
curl "https://<your-worker>/api/point?lat=-41.2865&lon=174.7762&hour=6"
curl "https://<your-worker>/api/catchments?group=hydro&sort=h72"
curl "https://<your-worker>/api/catchments?id=pukaki"
\`\`\`

### 3. Edge MCP Tool Calls (\`POST /mcp\`)
\`\`\`bash
curl -X POST "https://<your-worker>/mcp" \\
  -H "Content-Type: application/json" \\
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"nz_weather_catchment_forecast","arguments":{"name":"Pukaki"}}}'
\`\`\`

### 4. Pack & Atomically Publish a 10-Day GFS Run (\`packages/packer\`)
\`\`\`bash
bun run build:grib2-crop
bun run pack:run --max-hour 240 --concurrency 8 --bundle --publish-r2
\`\`\`
`;
}

function main() {
  const version = resolveVersion();
  mkdirSync(GUIDES_OUT, { recursive: true });

  // 1. Copy topic guides into docs-site/guides/
  for (const file of GUIDE_FILES) {
    copyFileSync(join(ROOT, "docs", file), join(GUIDES_OUT, file));
  }

  // 2. Write .nojekyll for GitHub Pages
  writeFileSync(join(DOCS_SITE, ".nojekyll"), "", "utf8");

  // 3. Write concise llms.txt to docs-site, packages/core, and packages/worker
  const llmsTxt = buildLlmsTxt(version);
  writeFileSync(join(DOCS_SITE, "llms.txt"), llmsTxt, "utf8");
  writeFileSync(join(ROOT, "packages", "core", "llms.txt"), llmsTxt, "utf8");

  const workerTs = `// Auto-generated by scripts/generate-llms-docs.ts — do not edit manually.\nexport const LLMS_TXT = ${JSON.stringify(llmsTxt)};\n`;
  writeFileSync(join(ROOT, "packages", "worker", "src", "llms-text.ts"), workerTs, "utf8");

  // 4. Build concatenated llms-full.txt
  const sections: string[] = [
    `# @cosmkiwi/nz-weather — Complete Reference (v${version})\n`,
    readFileSync(join(ROOT, "README.md"), "utf8").trim(),
  ];

  for (const file of GUIDE_FILES) {
    sections.push(readFileSync(join(ROOT, "docs", file), "utf8").trim());
  }

  sections.push("# Core TypeScript API (`packages/core/src/*`)");
  for (const file of CORE_SOURCE_FILES) {
    const src = readFileSync(join(ROOT, "packages", "core", "src", file), "utf8").trim();
    sections.push(`## \`packages/core/src/${file}\`\n\n\`\`\`ts\n${src}\n\`\`\``);
  }

  const llmsFull = sections.join("\n\n---\n\n") + "\n";
  writeFileSync(join(DOCS_SITE, "llms-full.txt"), llmsFull, "utf8");

  console.log(
    `[docs:llms] Generated v${version}: llms.txt (${llmsTxt.length} chars), llms-full.txt (${llmsFull.length} chars), 3 guides -> docs-site/`,
  );
}

main();
