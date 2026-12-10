/**
 * Shared parametric spatial layout constants for the expandable 88 x 70 ParallelTown town.
 *
 * Single source of truth consumed by Assets, RiverWater, WaterConduits,
 * AgentNodes, SkyAndWeather, and cameraPresets so terrain, roads, bridges,
 * traffic loops, and future modular districts scale cleanly together.
 */

export const TERRAIN_WIDTH = 88;
export const TERRAIN_DEPTH = 70;
export const TERRAIN_HALF_W = TERRAIN_WIDTH / 2; // 44
export const TERRAIN_HALF_D = TERRAIN_DEPTH / 2; // 35
export const TERRAIN_HEIGHT = 2.2;

export const RIVER_HALF_W = 3.1;
export const RIVER_BANK_OFFSET = 0.96;

/**
 * Meandering river centerline X(z) sweeping from north-west [-34, -35]
 * past the riverbank pump house [-22.3, 12.2] to bottom-left [-16, +35].
 */
export function riverCenterX(z: number): number {
  const t = Math.max(0, Math.min(1, (z + TERRAIN_HALF_D) / TERRAIN_DEPTH));
  const sweep = -34.0 + 18.0 * Math.pow(t, 1.28);
  return sweep + Math.sin(z * 0.11) * 1.1;
}

export const BRIDGE_Z = 21.5;
export const BRIDGE_CENTER_X = riverCenterX(BRIDGE_Z); // ~ -19.55
export const BRIDGE_SPAN_X: [number, number] = [
  Number((BRIDGE_CENTER_X - 5.0).toFixed(2)),
  Number((BRIDGE_CENTER_X + 5.0).toFixed(2)),
];

const PUMP_Z = 12.2;
const PUMP_WEIR_X = Number((riverCenterX(PUMP_Z) + RIVER_HALF_W - 0.15).toFixed(2));
const PUMP_HOUSE_X = Number((PUMP_WEIR_X + 2.45).toFixed(2));

/** Exact [x, y, z] pad centers for all 14 microgrid zones. */
export const ASSET_POS = {
  // Generation & Grid Zone (North / NW)
  utilityTie: [-23.5, 0, -28.0] as [number, number, number],
  substation: [-17.2, 0, -10.5] as [number, number, number],
  transformer: [-17.2, 0, -10.5] as [number, number, number],
  solar: [3.5, 0, -28.5] as [number, number, number],
  bess: [23.5, 0, -27.5] as [number, number, number],

  // Critical Loads (Center Campus Block)
  hospital: [-0.5, 0, 9.5] as [number, number, number],
  generator: [9.2, 0, 9.8] as [number, number, number],

  // Water Infrastructure (West Riverbank & Inland Pad)
  pumpHouse: [PUMP_HOUSE_X, 0, PUMP_Z] as [number, number, number],
  pumpWeir: [PUMP_WEIR_X, 0, PUMP_Z] as [number, number, number],
  tank: [-16.2, 0, 3.8] as [number, number, number],

  // Community & Commercial Zones (North-Center, East & South Avenue)
  homes: [3.5, 0, -10.5] as [number, number, number],
  school: [26.5, 0, 10.0] as [number, number, number],
  coldStorage: [26.5, 0, -10.5] as [number, number, number],
  evHub: [3.5, 0, 28.5] as [number, number, number],
} as const;

/** Two-lane avenue centerlines forming the interconnected town loop. */
export const ROADS = {
  northZ: -19.5,
  midZ: -1.5,
  southZ: BRIDGE_Z,
  westX: -9.5,
  eastX: 16.5,
  outerX: 36.5,
  northLeftX: -27.5,
  midLeftX: -22.5,
  southLeftX: -39.5,
  rightEdgeX: 38.2,
} as const;

/** Parametric vehicle loop & bridge shuttle bounds derived directly from ROADS. */
export const TRAFFIC_LOOP = {
  minX: ROADS.westX + 0.78,
  maxX: ROADS.outerX - 0.78,
  minZ: ROADS.northZ + 0.78,
  maxZ: ROADS.southZ - 0.78,
  bridgeMinX: ROADS.southLeftX + 5.5,
  bridgeMaxX: ROADS.westX + 0.5,
} as const;

export interface ExpansionPlotSpec {
  id: string;
  label: string;
  zone: string;
  center: [number, number, number];
  size: [number, number];
  stubTarget: [number, number, number];
  accent: string;
}

/** Modular expansion district plots wired to road/conduit corridors. */
export const EXPANSION_PLOTS: readonly ExpansionPlotSpec[] = [
  {
    id: "exp_ne_generation",
    label: "SECTOR NE-02 // TELEMETRY & GRID CONTROL ANNEX",
    zone: "North-East Operations Extension",
    center: [34.5, 0, -27.5],
    size: [7.6, 5.4],
    stubTarget: [27.5, 0, -27.5],
    accent: "#00E5FF",
  },
  {
    id: "exp_west_park",
    label: "SECTOR W-04 // HYDRO & GREENWAY TECH",
    zone: "West Riverbank Park Extension",
    center: [-35.5, 0, 8.5],
    size: [7.0, 5.8],
    stubTarget: [-33.5, 0, BRIDGE_Z - 1.5],
    accent: "#38BDF8",
  },
  {
    id: "exp_se_community",
    label: "SECTOR SE-03 // COMMUNITY EXPANSION",
    zone: "South-East Civic Extension",
    center: [26.5, 0, 28.2],
    size: [9.0, 5.6],
    stubTarget: [26.5, 0, BRIDGE_Z + 1.5],
    accent: "#00E5FF",
  },
] as const;

export type AgentZoneId =
  | "grid"
  | "storage"
  | "hospital"
  | "community"
  | "hydro";

