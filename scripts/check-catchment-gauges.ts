#!/usr/bin/env bun
/**
 * Standalone observed-gauge sanity-check script (NOT run in CI or 6-hourly ingest).
 *
 * Compares live 24h observed rainfall/flow anchor sites from Otago Regional Council's
 * public AQUARIUS Water Data portal (https://envdata.orc.govt.nz/AQWebPortal/)
 * against our current NOAA GFS 0.25° area-weighted catchment forecasts (`catchments.json`)
 * for Clutha / Lake Hāwea / Lake Wānaka / Lake Wakatipu / Kawarau.
 *
 * Usage:
 *   bun run scripts/check-catchment-gauges.ts [catchmentsUrlOrLocalPath]
 */

import { existsSync, readFileSync } from "node:fs";
import type { CatchmentsPayload } from "@cosmkiwi/nz-weather";

const DEFAULT_SOURCE = "https://cosm.kiwi/nz-weather/data/nz/catchments.json";
const LOCAL_FALLBACK = "out/run/catchments.json";

const ORC_ANCHOR_SITES = [
  { catchmentId: "clutha", label: "Clutha at Balclutha", query: "Clutha" },
  { catchmentId: "hawea", label: "Lake Hāwea / Hāwea River", query: "Hawea" },
  { catchmentId: "wanaka", label: "Lake Wānaka / Matukituki", query: "Wanaka" },
  { catchmentId: "wakatipu", label: "Lake Wakatipu / Kawarau", query: "Kawarau" },
] as const;

async function loadCatchments(arg?: string): Promise<CatchmentsPayload> {
  if (arg && existsSync(arg)) {
    return JSON.parse(readFileSync(arg, "utf8")) as CatchmentsPayload;
  }
  if (!arg && existsSync(LOCAL_FALLBACK)) {
    console.log(`[gauges] Loading local ${LOCAL_FALLBACK}`);
    return JSON.parse(readFileSync(LOCAL_FALLBACK, "utf8")) as CatchmentsPayload;
  }
  const url = arg ?? DEFAULT_SOURCE;
  console.log(`[gauges] Fetching ${url}`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to fetch ${url}: HTTP ${res.status}`);
  return (await res.json()) as CatchmentsPayload;
}

async function probeOrcPortal(query: string): Promise<string> {
  const url = `https://envdata.orc.govt.nz/AQWebPortal/Data/LocationSearch?search=${encodeURIComponent(query)}`;
  try {
    const res = await fetch(url, {
      headers: { Accept: "application/json, text/plain, */*" },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return `ORC HTTP ${res.status}`;
    const text = await res.text();
    try {
      const parsed = JSON.parse(text) as unknown;
      if (Array.isArray(parsed)) {
        return `${parsed.length} ORC site(s) matched`;
      }
    } catch {
      // HTML or non-JSON portal response
    }
    return `ORC reachable (${text.length}B)`;
  } catch (err) {
    return `ORC unreachable (${err instanceof Error ? err.message : String(err)})`;
  }
}

async function main() {
  const payload = await loadCatchments(process.argv[2]);
  const byId = new Map(payload.catchments.map((c) => [c.id, c]));

  console.log(`\nRun: ${payload.runId} | Model: ${payload.model}`);
  console.log(`Disclaimer: ${payload.disclaimer}\n`);
  console.log("Catchment".padEnd(28), "24h mm".padStart(8), "72h mm".padStart(8), "10d mm".padStart(8), "  ORC Portal Check");
  console.log("-".repeat(86));

  for (const anchor of ORC_ANCHOR_SITES) {
    const c = byId.get(anchor.catchmentId);
    const orcStatus = await probeOrcPortal(anchor.query);
    if (!c) {
      console.log(anchor.label.padEnd(28), "missing".padStart(8), "".padStart(8), "".padStart(8), `  ${orcStatus}`);
      continue;
    }
    console.log(
      c.name.padEnd(28),
      c.totalsMm.h24.toFixed(1).padStart(8),
      c.totalsMm.h72.toFixed(1).padStart(8),
      c.totalsMm.h240.toFixed(1).padStart(8),
      `  ${orcStatus}`,
    );
  }
}

await main();
