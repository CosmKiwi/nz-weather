import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

const PACKAGE_JSONS = [
  "packages/core/package.json",
  "packages/packer/package.json",
  "packages/worker/package.json",
  "packages/app/package.json",
] as const;

function updateJsonVersion(relPath: string, version: string) {
  const fullPath = join(ROOT, relPath);
  const raw = readFileSync(fullPath, "utf8");
  const updated = raw.replace(/"version":\s*"[^"]+"/, `"version": "${version}"`);
  if (updated === raw && !raw.includes(`"version": "${version}"`)) {
    throw new Error(`Could not locate "version" field in ${relPath}`);
  }
  writeFileSync(fullPath, updated, "utf8");
}

function updateRegexInFile(relPath: string, pattern: RegExp, replacement: string) {
  const fullPath = join(ROOT, relPath);
  const raw = readFileSync(fullPath, "utf8");
  if (!pattern.test(raw)) {
    throw new Error(`Pattern ${pattern} did not match in ${relPath}`);
  }
  const updated = raw.replace(pattern, replacement);
  writeFileSync(fullPath, updated, "utf8");
}

function main() {
  const rawArg = process.argv[2]?.trim();
  if (!rawArg) {
    console.error("Usage: bun run bump <semver>  (e.g. bun run bump 0.2.0)");
    process.exit(2);
  }
  const version = rawArg.replace(/^v/, "");
  if (!SEMVER_RE.test(version)) {
    console.error(`Invalid semver version: "${rawArg}"`);
    process.exit(2);
  }

  for (const pkgPath of PACKAGE_JSONS) {
    updateJsonVersion(pkgPath, version);
  }

  // Stamp packages/packer/crates/grib2-crop/Cargo.toml [package] version
  updateRegexInFile(
    "packages/packer/crates/grib2-crop/Cargo.toml",
    /(\[package\][\s\S]*?\nversion\s*=\s*")[^"]+(")/,
    `$1${version}$2`,
  );

  // Stamp PACKER_VERSION in packages/packer/src/pack.ts
  updateRegexInFile(
    "packages/packer/src/pack.ts",
    /(const PACKER_VERSION\s*=\s*")[^"]+(")/,
    `$1${version}$2`,
  );

  // Stamp serverInfo.version in packages/worker/src/index.ts
  updateRegexInFile(
    "packages/worker/src/index.ts",
    /(serverInfo:\s*\{\s*name:\s*"nz-weather-mcp",\s*version:\s*")[^"]+(")/,
    `$1${version}$2`,
  );

  // Regenerate llms.txt & worker llms-text.ts in lockstep
  const proc = Bun.spawnSync(["bun", "run", "docs:llms"], {
    cwd: ROOT,
    env: { ...process.env, RELEASE_VERSION: version },
    stdout: "inherit",
    stderr: "inherit",
  });
  if (proc.exitCode !== 0) {
    process.exit(proc.exitCode ?? 1);
  }

  console.log(`[bump] Stamped v${version} across all packages, Cargo.toml, code, and llms.txt`);
}

main();
