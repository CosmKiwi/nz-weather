import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");

function readText(relPath: string): string {
  return readFileSync(join(ROOT, relPath), "utf8");
}

describe("workspace version consistency", () => {
  const corePkg = JSON.parse(readText("packages/core/package.json")) as { version: string };
  const expected = corePkg.version;

  test("all package.json files share the same version", () => {
    for (const rel of [
      "packages/core/package.json",
      "packages/packer/package.json",
      "packages/worker/package.json",
      "packages/app/package.json",
    ]) {
      const pkg = JSON.parse(readText(rel)) as { version: string };
      expect(pkg.version).toBe(expected);
    }
  });

  test("grib2-crop Cargo.toml, PACKER_VERSION, MCP serverInfo.version, and llms.txt match", () => {
    const cargo = readText("packages/packer/crates/grib2-crop/Cargo.toml");
    const cargoMatch = cargo.match(/\[package\][\s\S]*?\nversion\s*=\s*"([^"]+)"/);
    expect(cargoMatch?.[1]).toBe(expected);

    const packTs = readText("packages/packer/src/pack.ts");
    const packMatch = packTs.match(/const PACKER_VERSION\s*=\s*"([^"]+)"/);
    expect(packMatch?.[1]).toBe(expected);

    const workerTs = readText("packages/worker/src/index.ts");
    const workerMatch = workerTs.match(
      /serverInfo:\s*\{\s*name:\s*"nz-weather-mcp",\s*version:\s*"([^"]+)"/,
    );
    expect(workerMatch?.[1]).toBe(expected);

    const llmsTxt = readText("packages/core/llms.txt");
    expect(llmsTxt).toContain(`(v${expected})`);
  });
});
