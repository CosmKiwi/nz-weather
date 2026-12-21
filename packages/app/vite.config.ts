import { svelte } from "@sveltejs/vite-plugin-svelte";
import { existsSync, createReadStream, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";

const appVersion: string = (
  JSON.parse(readFileSync(resolve(__dirname, "package.json"), "utf8")) as { version?: string }
).version ?? "0.0.0";

/**
 * Serves packed local GFS runs from `<repo>/out/run` at `/data/*` during dev/preview
 * so fresh `bun run pack:run` output is immediately live with zero copying.
 */
function localWeatherDataPlugin(): Plugin {
  const outRoot = resolve(__dirname, "..", "..", "out");
  const regionCandidates: Record<string, string[]> = {
    nz: [
      resolve(outRoot, "run", "nz"),
      resolve(outRoot, "run-nz"),
      resolve(outRoot, "run"),
      resolve(outRoot, "smoke-nz"),
    ],
    "au-east": [
      resolve(outRoot, "run", "au-east"),
      resolve(outRoot, "run-au-east"),
      resolve(outRoot, "smoke-au-east"),
    ],
    "au-west": [
      resolve(outRoot, "run", "au-west"),
      resolve(outRoot, "run-au-west"),
      resolve(outRoot, "smoke-au-west"),
    ],
    "sw-pacific": [
      resolve(outRoot, "run", "sw-pacific"),
      resolve(outRoot, "run-sw-pacific"),
      resolve(outRoot, "smoke-sw-pacific"),
    ],
    oceania: [
      resolve(outRoot, "run", "oceania"),
      resolve(outRoot, "run-oceania"),
      resolve(outRoot, "smoke-oceania"),
    ],
  };
  return {
    name: "nz-weather-local-data",
    configureServer(server) {
      server.middlewares.use("/data", (req, res) => {
        const cleanUrl = (req.url ?? "/").split("?")[0] ?? "/";
        const rel = cleanUrl.replace(/^\/+/, "");
        const firstSlash = rel.indexOf("/");
        const maybeRegion = firstSlash > 0 ? rel.slice(0, firstSlash) : "";
        let candidates = regionCandidates.nz!;
        let subRel = rel;
        if (maybeRegion && regionCandidates[maybeRegion]) {
          candidates = regionCandidates[maybeRegion]!;
          subRel = rel.slice(firstSlash + 1);
        }
        let filePath: string | null = null;
        for (const baseDir of candidates) {
          const candidate = resolve(baseDir, subRel);
          if (
            candidate.startsWith(baseDir) &&
            existsSync(candidate) &&
            !statSync(candidate).isDirectory()
          ) {
            filePath = candidate;
            break;
          }
        }
        if (!filePath) {
          res.statusCode = 404;
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.end(JSON.stringify({ error: `Local data not found: /data/${rel}` }));
          return;
        }
        if (filePath.endsWith(".json")) {
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.setHeader("Cache-Control", "no-cache");
        } else {
          res.setHeader("Content-Type", "application/octet-stream");
          res.setHeader("Cache-Control", "no-cache");
        }
        createReadStream(filePath).pipe(res);
      });
    },
  };
}

export default defineConfig({
  base: "./",
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
  },
  plugins: [svelte(), localWeatherDataPlugin()],
  worker: {
    format: "es",
  },
  optimizeDeps: {
    exclude: ["@cosmkiwi/edge-spatial-wasm"],
  },
  server: {
    fs: {
      allow: [join(__dirname, "..", "..")],
    },
  },
});
