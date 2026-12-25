/**
 * Natural Earth 1:10m Populated Places (Public Domain / CC0) for Oceania
 * in monotonic `110°E..205°E` longitude (Chatham Islands Waitangi at `183.45°E`).
 *
 * Pre-compiled offline via `scripts/build-places.ts`.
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
  { name: "Sydney", code: "SYD", lon: 151.21, lat: -33.87, tier: 1, pop: 4630000 },
  { name: "Melbourne", code: "MEL", lon: 144.97, lat: -37.82, tier: 1, pop: 4170000 },
  { name: "Brisbane", code: "BNE", lon: 153.03, lat: -27.45, tier: 1, pop: 1860000 },
  { name: "Perth", code: "PER", lon: 115.84, lat: -31.95, tier: 1, pop: 1532000 },
  { name: "Auckland", code: "AKL", lon: 174.76, lat: -36.85, tier: 1, pop: 1377200 },
  { name: "Adelaide", code: "ADL", lon: 138.6, lat: -34.93, tier: 1, pop: 1145000 },
  { name: "Wellington", code: "WLG", lon: 174.78, lat: -41.29, tier: 1, pop: 393400 },
  { name: "Christchurch", code: "CHC", lon: 172.63, lat: -43.54, tier: 1, pop: 363200 },
  { name: "Canberra", code: "CBR", lon: 149.13, lat: -35.28, tier: 1, pop: 327700 },
  { name: "Suva", code: "SUV", lon: 178.44, lat: -18.13, tier: 1, pop: 175399 },
  { name: "Dunedin", code: "DUD", lon: 170.49, lat: -45.89, tier: 1, pop: 117700 },
  { name: "Darwin", code: "DRW", lon: 130.85, lat: -12.43, tier: 1, pop: 93080 },
  { name: "Nouméa", code: "NOU", lon: 166.44, lat: -22.26, tier: 1, pop: 93060 },
  { name: "Hobart", code: "HBA", lon: 147.3, lat: -42.85, tier: 1, pop: 80870 },
  { name: "Apia", code: "APW", lon: 188.23, lat: -13.84, tier: 1, pop: 61916 },
  { name: "Port Vila", code: "VLI", lon: 168.32, lat: -17.73, tier: 1, pop: 44040 },
  { name: "Nuku'alofa", code: "TBU", lon: 184.78, lat: -21.14, tier: 1, pop: 42620 },
  { name: "Avarua", code: "RAR", lon: 200.21, lat: -21.2, tier: 1, pop: 5445 },
  { name: "Newcastle", code: "NTL", lon: 151.77, lat: -32.93, tier: 2, pop: 540796 },
  { name: "Gold Coast", code: "OOL", lon: 153.45, lat: -28.08, tier: 2, pop: 527660 },
  { name: "Wollongong", code: "WOL", lon: 150.89, lat: -34.42, tier: 2, pop: 260914 },
  { name: "Geelong", code: "GEX", lon: 144.4, lat: -38.17, tier: 2, pop: 160991 },
  { name: "Cairns", code: "CNS", lon: 145.76, lat: -16.89, tier: 2, pop: 154225 },
  { name: "Hamilton", code: "HLZ", lon: 175.29, lat: -37.78, tier: 2, pop: 148200 },
  { name: "Townsville", code: "TSV", lon: 146.77, lat: -19.25, tier: 2, pop: 138954 },
  { name: "Tauranga", code: "TRG", lon: 176.15, lat: -37.7, tier: 2, pop: 121500 },
  { name: "Palmerston North", code: "PMR", lon: 175.61, lat: -40.35, tier: 2, pop: 82400 },
  { name: "Launceston", code: "LST", lon: 147.13, lat: -41.45, tier: 2, pop: 72458 },
  { name: "Nelson", code: "NSN", lon: 173.25, lat: -41.29, tier: 2, pop: 60800 },
  { name: "Napier", code: "NPE", lon: 176.93, lat: -39.49, tier: 2, pop: 57800 },
  { name: "Rotorua", code: "ROT", lon: 176.25, lat: -38.13, tier: 2, pop: 56200 },
  { name: "Lautoka", code: "LTK", lon: 177.47, lat: -17.62, tier: 2, pop: 55894 },
  { name: "New Plymouth", code: "NPL", lon: 174.07, lat: -39.06, tier: 2, pop: 52500 },
  { name: "Whangarei", code: "WRE", lon: 174.32, lat: -35.73, tier: 2, pop: 52200 },
  { name: "Invercargill", code: "IVC", lon: 168.37, lat: -46.41, tier: 2, pop: 49200 },
  { name: "Kalgoorlie", code: "KGI", lon: 121.46, lat: -30.74, tier: 2, pop: 36852 },
  { name: "Gisborne", code: "GIS", lon: 178.02, lat: -38.66, tier: 2, pop: 34300 },
  { name: "Alice Springs", code: "ASP", lon: 133.88, lat: -23.7, tier: 2, pop: 27710 },
  { name: "Geraldton", code: "GET", lon: 114.6, lat: -28.77, tier: 2, pop: 27258 },
  { name: "Albany", code: "ALH", lon: 117.89, lat: -35.02, tier: 2, pop: 26445 },
  { name: "Queenstown", code: "ZQN", lon: 168.73, lat: -45.02, tier: 2, pop: 16600 },
  { name: "Broome", code: "BME", lon: 122.23, lat: -17.96, tier: 2, pop: 13218 },
  { name: "Pago Pago", code: "PPG", lon: 189.29, lat: -14.28, tier: 2, pop: 12576 },
  { name: "Greymouth", code: "GMN", lon: 171.22, lat: -42.47, tier: 2, pop: 10100 },
  { name: "Funafuti", code: "FUN", lon: 179.22, lat: -8.52, tier: 2, pop: 4749 },
  { name: "Alofi", code: "IUE", lon: 190.09, lat: -19.07, tier: 2, pop: 581 },
  { name: "Waitangi", code: "CHT", lon: 183.65, lat: -44.03, tier: 2, pop: 300 },
  { name: "Albury", code: "ABX", lon: 146.92, lat: -36.06, tier: 3, pop: 104258 },
  { name: "Toowoomba", code: "TWB", lon: 151.96, lat: -27.56, tier: 3, pop: 92800 },
  { name: "Ballarat", code: "BLT", lon: 143.84, lat: -37.56, tier: 3, pop: 85109 },
  { name: "Bendigo", code: "BXG", lon: 144.28, lat: -36.76, tier: 3, pop: 81657 },
  { name: "Mackay", code: "MKY", lon: 149.15, lat: -21.14, tier: 3, pop: 75922 },
  { name: "Hastings", code: "HST", lon: 176.84, lat: -39.64, tier: 3, pop: 66100 },
  { name: "Rockhampton", code: "ROK", lon: 150.52, lat: -23.36, tier: 3, pop: 65850 },
  { name: "Coffs Harbour", code: "CFS", lon: 153.11, lat: -30.31, tier: 3, pop: 62978 },
  { name: "Wagga Wagga", code: "WGA", lon: 147.34, lat: -35.12, tier: 3, pop: 55381 },
  { name: "Port Macquarie", code: "PQQ", lon: 152.92, lat: -31.45, tier: 3, pop: 48547 },
  { name: "Whanganui", code: "WAG", lon: 175.04, lat: -39.93, tier: 3, pop: 43200 },
  { name: "Blenheim", code: "BHE", lon: 173.95, lat: -41.51, tier: 3, pop: 30300 },
  { name: "Timaru", code: "TIU", lon: 171.24, lat: -44.4, tier: 3, pop: 27200 },
  { name: "Bunbury", code: "BUY", lon: 115.65, lat: -33.34, tier: 3, pop: 26998 },
  { name: "Mount Gambier", code: "MGB", lon: 140.77, lat: -37.83, tier: 3, pop: 23209 },
  { name: "Taupo", code: "TUO", lon: 176.08, lat: -38.69, tier: 3, pop: 22600 },
  { name: "Masterton", code: "MRO", lon: 175.65, lat: -40.94, tier: 3, pop: 20200 },
  { name: "Levin", code: "LEV", lon: 175.28, lat: -40.61, tier: 3, pop: 19550 },
  { name: "Whakatane", code: "WHK", lon: 176.98, lat: -37.96, tier: 3, pop: 18700 },
  { name: "Ashburton", code: "ASG", lon: 171.75, lat: -43.9, tier: 3, pop: 17700 },
  { name: "Karratha", code: "KTA", lon: 116.87, lat: -20.73, tier: 3, pop: 16796 },
  { name: "Port Hedland", code: "PHE", lon: 118.61, lat: -20.31, tier: 3, pop: 14288 },
  { name: "Port Augusta", code: "PUG", lon: 137.77, lat: -32.49, tier: 3, pop: 13897 },
  { name: "Oamaru", code: "OAM", lon: 170.99, lat: -45.11, tier: 3, pop: 13000 },
  { name: "Hawera", code: "HWR", lon: 174.28, lat: -39.58, tier: 3, pop: 11100 },
  { name: "Katherine", code: "KTR", lon: 132.27, lat: -14.47, tier: 3, pop: 10141 },
  { name: "Gore", code: "GOR", lon: 168.96, lat: -46.09, tier: 3, pop: 9750 },
  { name: "Esperance", code: "EPR", lon: 121.89, lat: -33.86, tier: 3, pop: 7888 },
  { name: "Thames", code: "TMZ", lon: 175.59, lat: -37.14, tier: 3, pop: 6756 },
  { name: "Kerikeri", code: "KKE", lon: 173.95, lat: -35.23, tier: 3, pop: 5856 },
  { name: "Kaitaia", code: "KAT", lon: 173.27, lat: -35.11, tier: 3, pop: 5202 },
  { name: "Wanaka", code: "WKA", lon: 169.14, lat: -44.7, tier: 3, pop: 5037 },
  { name: "Westport", code: "WSZ", lon: 171.6, lat: -41.76, tier: 3, pop: 3900 },
  { name: "Tennant Creek", code: "TCA", lon: 134.2, lat: -19.65, tier: 3, pop: 3889 },
  { name: "Hokitika", code: "HKK", lon: 171.01, lat: -42.71, tier: 3, pop: 3078 },
  { name: "Picton", code: "PCN", lon: 174.02, lat: -41.28, tier: 3, pop: 2928 },
  { name: "Kaikoura", code: "KBZ", lon: 173.69, lat: -42.4, tier: 3, pop: 2172 },
  { name: "Te Anau", code: "TEU", lon: 167.76, lat: -45.41, tier: 3, pop: 1857 },
  { name: "Oban", code: "SZS", lon: 168.17, lat: -46.89, tier: 3, pop: 310 },
];
