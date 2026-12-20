import { svelte } from "@sveltejs/vite-plugin-svelte";
import { existsSync, createReadStream, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";

/**
 * Serves packed local GFS runs from `<repo>/out/run` at `/data/*` during dev/preview
 * so fresh `bun run pack:run` output is immediately live with zero copying.
 */
function localWeatherDataPlugin(): Plugin {
  const outRunDir = resolve(__dirname, "..", "..", "out", "run");
  return {
    name: "nz-weather-local-data",
    configureServer(server) {
      server.middlewares.use("/data", (req, res, next) => {
        const cleanUrl = (req.url ?? "/").split("?")[0] ?? "/";
        const rel = cleanUrl.replace(/^\/+/, "");
        const filePath = resolve(outRunDir, rel);
        if (!filePath.startsWith(outRunDir) || !existsSync(filePath) || statSync(filePath).isDirectory()) {
          next();
          return;
        }
        if (filePath.endsWith(".json")) {
          res.setHeader("Content-Type", "application/json; charset=utf-8");
          res.setHeader("Cache-Control", "no-cache");
        } else {
          res.setHeader("Content-Type", "application/octet-stream");
          res.setHeader("Cache-Control", "public, max-age=3600");
        }
        createReadStream(filePath).pipe(res);
      });
    },
  };
}

export default defineConfig({
  base: "./",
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
