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
  code: string;
  lon: number;
  lat: number;
  tier: 1 | 2 | 3;
  pop: number;
}

const CITY_CODES: Readonly<Record<string, string>> = {
  // NZ
  Auckland: "AKL",
  Wellington: "WLG",
  Christchurch: "CHC",
  Dunedin: "DUD",
  Whangarei: "WRE",
  Hamilton: "HLZ",
  Tauranga: "TRG",
  Rotorua: "ROT",
  Gisborne: "GIS",
  Napier: "NPE",
  "New Plymouth": "NPL",
  "Palmerston North": "PMR",
  Nelson: "NSN",
  Greymouth: "GMN",
  Queenstown: "ZQN",
  Invercargill: "IVC",
  Waitangi: "CHT",
  Kaitaia: "KAT",
  Kerikeri: "KKE",
  Thames: "TMZ",
  Whakatane: "WHK",
  Taupo: "TUO",
  Hastings: "HST",
  Whanganui: "WAG",
  Hawera: "HWR",
  Levin: "LEV",
  Masterton: "MRO",
  Blenheim: "BHE",
  Picton: "PCN",
  Kaikoura: "KBZ",
  Westport: "WSZ",
  Hokitika: "HKK",
  Ashburton: "ASG",
  Timaru: "TIU",
  Oamaru: "OAM",
  Wanaka: "WKA",
  "Te Anau": "TEU",
  Gore: "GOR",
  Oban: "SZS",
  // Australia
  Sydney: "SYD",
  Melbourne: "MEL",
  Brisbane: "BNE",
  Adelaide: "ADL",
  Hobart: "HBA",
  Perth: "PER",
  Darwin: "DRW",
  Canberra: "CBR",
  Newcastle: "NTL",
  "Gold Coast": "OOL",
  Cairns: "CNS",
  Townsville: "TSV",
  "Alice Springs": "ASP",
  Broome: "BME",
  Kalgoorlie: "KGI",
  Geraldton: "GET",
  Albany: "ALH",
  Launceston: "LST",
  Geelong: "GEX",
  Wollongong: "WOL",
  "Coffs Harbour": "CFS",
  "Port Macquarie": "PQQ",
  Rockhampton: "ROK",
  Mackay: "MKY",
  Toowoomba: "TWB",
  Bendigo: "BXG",
  Ballarat: "BLT",
  Albury: "ABX",
  "Wagga Wagga": "WGA",
  "Port Augusta": "PUG",
  "Mount Gambier": "MGB",
  Bunbury: "BUY",
  "Port Hedland": "PHE",
  Karratha: "KTA",
  Esperance: "EPR",
  Katherine: "KTR",
  "Tennant Creek": "TCA",
  // SW Pacific
  Suva: "SUV",
  Noumea: "NOU",
  "Nouméa": "NOU",
  "Port Vila": "VLI",
  "Port-Vila": "VLI",
  "Nuku'alofa": "TBU",
  "Nukuʻalofa": "TBU",
  Apia: "APW",
  Avarua: "RAR",
  Nadi: "NAN",
  Lautoka: "LTK",
  "Pago Pago": "PPG",
  Alofi: "IUE",
  Funafuti: "FUN",
  "Mata-Utu": "WLS",
};

function makeCityCode(name: string): string {
  const mapped = CITY_CODES[name];
  if (mapped) return mapped;
  const letters = name.replace(/[^A-Za-z]/g, "").toUpperCase();
  return (letters.slice(0, 3) || "CTY").padEnd(3, "X");
}

interface GeoJsonFC {
  features: Array<{
    geometry: { type: string; coordinates: [number, number] };
    properties: { name?: string; pop_max?: number };
  }>;
}

const fc = JSON.parse(readFileSync(INPUT_PATH, "utf8")) as GeoJsonFC;
// Sort by pop_max descending BEFORE deduplicating by name so larger cities win
// (e.g. Hamilton NZ ~176k over Hamilton VIC ~10k; Queenstown NZ over Queenstown TAS).
const sortedFeatures = [...fc.features].sort(
  (a, b) => (b.properties.pop_max ?? 0) - (a.properties.pop_max ?? 0),
);

const seen = new Set<string>();
const places: PlaceRow[] = [];

for (const f of sortedFeatures) {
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
    code: makeCityCode(name),
    lon: Math.round(lon * 100) / 100,
    lat: Math.round(lat * 100) / 100,
    tier,
    pop: Math.round(f.properties.pop_max ?? 0),
  });
}

// Sort by tier ascending, then population descending (higher-priority labels win collision checks)
places.sort((a, b) => a.tier - b.tier || b.pop - a.pop);

const outPath = join(REPO_ROOT, "packages/app/src/map/places.ts");
const tsSource = `/**
 * Natural Earth 1:10m Populated Places (Public Domain / CC0) for Oceania
 * in monotonic \`110°E..205°E\` longitude (Chatham Islands Waitangi at \`183.45°E\`).
 *
 * Pre-compiled offline via \`scripts/build-places.ts\`.
 * Zoom tiers:
 * - tier 1: visible at synoptic overview (major cities)
 * - tier 2: visible at mid zoom (regional centres + Waitangi)
 * - tier 3: visible at close zoom (secondary towns)
 */
export interface MapPlace {
  readonly name: string;
  readonly code: string;
  readonly lon: number;
  readonly lat: number;
  readonly tier: 1 | 2 | 3;
  readonly pop: number;
}

export const NZ_TASMAN_PLACES: readonly MapPlace[] = [
${places.map((p) => `  { name: ${JSON.stringify(p.name)}, code: ${JSON.stringify(p.code)}, lon: ${p.lon}, lat: ${p.lat}, tier: ${p.tier}, pop: ${p.pop} },`).join("\n")}
];
`;

writeFileSync(outPath, tsSource, "utf8");
const gz = Bun.gzipSync(Buffer.from(tsSource, "utf8"));
console.log(
  `[places] Compiled ${places.length} zoom-tiered places -> ${(tsSource.length / 1024).toFixed(2)} KB raw (${(gz.length / 1024).toFixed(2)} KB gz)`,
);
