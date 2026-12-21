#!/usr/bin/env bun
/**
 * Offline Natural Earth 1:10m Populated Places (Public Domain / CC0) compiler
 * for @cosmkiwi/nz-weather.
 *
 * Extracts ~45 zoom-tiered NZ & Tasman cities/towns in monotonic 150°E..190°E
 * longitude (Chatham Islands Waitangi wrapped to 183.65°E).
 *
 * Usage:
 *   bun run scripts/build-places.ts [inputGeoJson]
 */

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const INPUT_PATH =
  process.argv[2] ?? join(REPO_ROOT, "out/ne_10m_populated_places_simple.geojson");

const TIER1 = new Set([
  "Auckland",
  "Wellington",
  "Christchurch",
  "Dunedin",
  "Sydney",
  "Melbourne",
  "Brisbane",
  "Adelaide",
  "Hobart",
  "Perth",
  "Darwin",
  "Canberra",
  "Suva",
  "Noumea",
  "Nouméa",
  "Port Vila",
  "Port-Vila",
  "Nuku'alofa",
  "Nukuʻalofa",
  "Apia",
  "Avarua",
]);
const TIER2 = new Set([
  "Whangarei",
  "Hamilton",
  "Tauranga",
  "Rotorua",
  "Gisborne",
  "Napier",
  "New Plymouth",
  "Palmerston North",
  "Nelson",
  "Greymouth",
  "Queenstown",
  "Invercargill",
  "Waitangi",
  "Newcastle",
  "Gold Coast",
  "Cairns",
  "Townsville",
  "Alice Springs",
  "Broome",
  "Kalgoorlie",
  "Geraldton",
  "Albany",
  "Launceston",
  "Geelong",
  "Wollongong",
  "Nadi",
  "Lautoka",
  "Pago Pago",
  "Alofi",
  "Funafuti",
  "Mata-Utu",
]);
const TIER3 = new Set([
  "Kaitaia",
  "Kerikeri",
  "Thames",
  "Whakatane",
  "Taupo",
  "Hastings",
  "Whanganui",
  "Hawera",
  "Levin",
  "Masterton",
  "Blenheim",
  "Picton",
  "Kaikoura",
  "Westport",
  "Hokitika",
  "Ashburton",
  "Timaru",
  "Oamaru",
  "Wanaka",
  "Te Anau",
  "Gore",
  "Oban",
  "Coffs Harbour",
  "Port Macquarie",
  "Rockhampton",
  "Mackay",
  "Toowoomba",
  "Bendigo",
  "Ballarat",
  "Albury",
  "Wagga Wagga",
  "Port Augusta",
  "Mount Gambier",
  "Bunbury",
  "Port Hedland",
  "Karratha",
  "Esperance",
  "Katherine",
  "Tennant Creek",
]);

interface PlaceRow {
  name: string;
  lon: number;
  lat: number;
  tier: 1 | 2 | 3;
  pop: number;
}

interface GeoJsonFC {
  features: Array<{
    geometry: { type: string; coordinates: [number, number] };
    properties: { name?: string; pop_max?: number };
  }>;
}

const fc = JSON.parse(readFileSync(INPUT_PATH, "utf8")) as GeoJsonFC;
const seen = new Set<string>();
const places: PlaceRow[] = [];

for (const f of fc.features) {
  const name = f.properties.name;
  if (!name || seen.has(name)) continue;
  const [lon0, lat] = f.geometry.coordinates;
  const lon = lon0 < 0 ? lon0 + 360 : lon0;
  if (lon < 110 || lon > 205 || lat < -52 || lat > -6) continue;

  let tier: 1 | 2 | 3 | null = null;
  if (TIER1.has(name)) tier = 1;
  else if (TIER2.has(name)) tier = 2;
  else if (TIER3.has(name)) tier = 3;
  if (!tier) continue;

  seen.add(name);
  places.push({
    name,
    lon: Math.round(lon * 100) / 100,
    lat: Math.round(lat * 100) / 100,
    tier,
    pop: f.properties.pop_max ?? 0,
  });
}

// Sort by tier ascending, then population descending (higher-priority labels win collision checks)
places.sort((a, b) => a.tier - b.tier || b.pop - a.pop);

const outPath = join(REPO_ROOT, "packages/app/src/map/places.ts");
const tsSource = `/**
 * Natural Earth 1:10m Populated Places (Public Domain / CC0) for NZ & Tasman
 * in monotonic \`150°E..190°E\` longitude (Chatham Islands Waitangi at \`183.65°E\`).
 *
 * Pre-compiled offline via \`scripts/build-places.ts\`.
 * Zoom tiers:
 * - tier 1: visible at \`1.0×+\` (major cities)
 * - tier 2: visible at \`2.0×+\` (regional centres + Waitangi)
 * - tier 3: visible at \`3.5×+\` (secondary towns)
 */
export interface MapPlace {
  readonly name: string;
  readonly lon: number;
  readonly lat: number;
  readonly tier: 1 | 2 | 3;
}

export const NZ_TASMAN_PLACES: readonly MapPlace[] = [
${places.map((p) => `  { name: ${JSON.stringify(p.name)}, lon: ${p.lon}, lat: ${p.lat}, tier: ${p.tier} },`).join("\n")}
];
`;

writeFileSync(outPath, tsSource, "utf8");
const gz = Bun.gzipSync(Buffer.from(tsSource, "utf8"));
console.log(
  `[places] Compiled ${places.length} zoom-tiered places -> ${(tsSource.length / 1024).toFixed(2)} KB raw (${(gz.length / 1024).toFixed(2)} KB gz)`,
);
