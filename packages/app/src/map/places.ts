/**
 * Natural Earth 1:10m Populated Places (Public Domain / CC0) for NZ & Tasman
 * in monotonic `150°E..190°E` longitude (Chatham Islands Waitangi at `183.65°E`).
 *
 * Pre-compiled offline via `scripts/build-places.ts`.
 * Zoom tiers:
 * - tier 1: visible at `1.0×+` (major cities)
 * - tier 2: visible at `2.0×+` (regional centres + Waitangi)
 * - tier 3: visible at `3.5×+` (secondary towns)
 */
export interface MapPlace {
  readonly name: string;
  readonly lon: number;
  readonly lat: number;
  readonly tier: 1 | 2 | 3;
}

export const NZ_TASMAN_PLACES: readonly MapPlace[] = [
  { name: "Sydney", lon: 151.21, lat: -33.87, tier: 1 },
  { name: "Auckland", lon: 174.76, lat: -36.85, tier: 1 },
  { name: "Wellington", lon: 174.78, lat: -41.29, tier: 1 },
  { name: "Christchurch", lon: 172.63, lat: -43.54, tier: 1 },
  { name: "Dunedin", lon: 170.49, lat: -45.89, tier: 1 },
  { name: "Newcastle", lon: 151.77, lat: -32.93, tier: 2 },
  { name: "Gold Coast", lon: 153.45, lat: -28.08, tier: 2 },
  { name: "Hamilton", lon: 175.29, lat: -37.78, tier: 2 },
  { name: "Tauranga", lon: 176.15, lat: -37.7, tier: 2 },
  { name: "Palmerston North", lon: 175.61, lat: -40.35, tier: 2 },
  { name: "Nelson", lon: 173.25, lat: -41.29, tier: 2 },
  { name: "Napier", lon: 176.93, lat: -39.49, tier: 2 },
  { name: "Rotorua", lon: 176.25, lat: -38.13, tier: 2 },
  { name: "New Plymouth", lon: 174.07, lat: -39.06, tier: 2 },
  { name: "Whangarei", lon: 174.32, lat: -35.73, tier: 2 },
  { name: "Invercargill", lon: 168.37, lat: -46.41, tier: 2 },
  { name: "Gisborne", lon: 178.02, lat: -38.66, tier: 2 },
  { name: "Queenstown", lon: 168.73, lat: -45.02, tier: 2 },
  { name: "Greymouth", lon: 171.22, lat: -42.47, tier: 2 },
  { name: "Waitangi", lon: 183.65, lat: -44.03, tier: 2 },
  { name: "Wollongong", lon: 150.89, lat: -34.42, tier: 3 },
  { name: "Hastings", lon: 176.84, lat: -39.64, tier: 3 },
  { name: "Coffs Harbour", lon: 153.11, lat: -30.31, tier: 3 },
  { name: "Port Macquarie", lon: 152.92, lat: -31.45, tier: 3 },
  { name: "Whanganui", lon: 175.04, lat: -39.93, tier: 3 },
  { name: "Blenheim", lon: 173.95, lat: -41.51, tier: 3 },
  { name: "Timaru", lon: 171.24, lat: -44.4, tier: 3 },
  { name: "Taupo", lon: 176.08, lat: -38.69, tier: 3 },
  { name: "Masterton", lon: 175.65, lat: -40.94, tier: 3 },
  { name: "Levin", lon: 175.28, lat: -40.61, tier: 3 },
  { name: "Whakatane", lon: 176.98, lat: -37.96, tier: 3 },
  { name: "Ashburton", lon: 171.75, lat: -43.9, tier: 3 },
  { name: "Oamaru", lon: 170.99, lat: -45.11, tier: 3 },
  { name: "Hawera", lon: 174.28, lat: -39.58, tier: 3 },
  { name: "Gore", lon: 168.96, lat: -46.09, tier: 3 },
  { name: "Thames", lon: 175.59, lat: -37.14, tier: 3 },
  { name: "Kerikeri", lon: 173.95, lat: -35.23, tier: 3 },
  { name: "Kaitaia", lon: 173.27, lat: -35.11, tier: 3 },
  { name: "Wanaka", lon: 169.14, lat: -44.7, tier: 3 },
  { name: "Westport", lon: 171.6, lat: -41.76, tier: 3 },
  { name: "Hokitika", lon: 171.01, lat: -42.71, tier: 3 },
  { name: "Picton", lon: 174.02, lat: -41.28, tier: 3 },
  { name: "Kaikoura", lon: 173.69, lat: -42.4, tier: 3 },
  { name: "Te Anau", lon: 167.76, lat: -45.41, tier: 3 },
  { name: "Oban", lon: 168.17, lat: -46.89, tier: 3 },
];
