/**
 * Camera math & per-asset focus presets for ParallelTown.
 *
 * Perspective camera (fov 30°, elevation 38°, azimuth 45°, target slightly below
 * town center) fitted to the town's bounding sphere so the town fills ~70% of
 * the viewport at both 1366x768 and 1920x1080.
 */

import { ASSET_POS, EXPANSION_PLOTS } from "./townLayout";

export const TOWN_CENTER: [number, number, number] = [0, -0.5, 0];
export const TOWN_BOUNDING_RADIUS_M = 46.5;
export const DEFAULT_FOV_DEG = 30;
export const DEFAULT_ELEVATION_DEG = 38;
export const DEFAULT_AZIMUTH_DEG = 45;

export interface CameraPreset {
  id: string;
  label: string;
  target: [number, number, number];
  position?: [number, number, number];
  offset?: [number, number, number];
}

export const ASSET_FOCUS_PRESETS: CameraPreset[] = [
  { id: "town", label: "Town (All)", target: TOWN_CENTER },
  {
    id: "transformer",
    label: "Transformer",
    target: [ASSET_POS.transformer[0], 1.4, ASSET_POS.transformer[2]],
    offset: [-14, 11, 14],
  },
  {
    id: "bess",
    label: "BESS",
    target: [ASSET_POS.bess[0], 1.4, ASSET_POS.bess[2]],
    offset: [-14, 11, 14],
  },
  {
    id: "solar",
    label: "Solar",
    target: [ASSET_POS.solar[0], 1.0, ASSET_POS.solar[2]],
    offset: [-16, 12, 16],
  },
  {
    id: "hospital",
    label: "Hospital",
    target: [ASSET_POS.hospital[0], 2.8, ASSET_POS.hospital[2]],
    offset: [-17, 13, 17],
  },
  {
    id: "ev",
    label: "EV Hub",
    target: [ASSET_POS.evHub[0], 1.2, ASSET_POS.evHub[2]],
    offset: [-14, 11, 14],
  },
  {
    id: "tank",
    label: "Water Tank",
    target: [ASSET_POS.tank[0], 2.5, ASSET_POS.tank[2]],
    offset: [-14, 11, 14],
  },
  {
    id: "substation",
    label: "Utility Tie",
    target: [ASSET_POS.utilityTie[0], 1.6, ASSET_POS.utilityTie[2]],
    offset: [-14, 11, 14],
  },
  {
    id: "homes",
    label: "Homes",
    target: [ASSET_POS.homes[0], 1.4, ASSET_POS.homes[2]],
    offset: [-16, 12, 16],
  },
  {
    id: "school",
    label: "School",
    target: [ASSET_POS.school[0], 1.4, ASSET_POS.school[2]],
    offset: [-15, 12, 15],
  },
  {
    id: "cold",
    label: "Cold Storage",
    target: [ASSET_POS.coldStorage[0], 1.5, ASSET_POS.coldStorage[2]],
    offset: [-15, 12, 15],
  },
  {
    id: "control_annex",
    label: "Control Annex",
    target: [EXPANSION_PLOTS[0].center[0], 1.8, EXPANSION_PLOTS[0].center[2]],
    offset: [-14, 11, 14],
  },
  {
    id: "park_gazebo",
    label: "Park Gazebo",
    target: [EXPANSION_PLOTS[1].center[0], 1.5, EXPANSION_PLOTS[1].center[2]],
    offset: [-14, 11, 14],
  },
  {
    id: "greenhouse",
    label: "Greenhouse",
    target: [EXPANSION_PLOTS[2].center[0], 1.5, EXPANSION_PLOTS[2].center[2]],
    offset: [-15, 11, 15],
  },
];

/**
 * Compute initial perspective camera distance & position from the town's
 * bounding sphere and viewport aspect ratio so the 68 x 54 town fills ~70% of
 * the limiting dimension.
 */
export function computeTownCameraPose(
  aspect: number,
  fovDeg = DEFAULT_FOV_DEG,
  elevationDeg = DEFAULT_ELEVATION_DEG,
  azimuthDeg = DEFAULT_AZIMUTH_DEG,
): { position: [number, number, number]; target: [number, number, number] } {
  const safeAspect = Math.max(0.5, aspect || 1.33);
  const alphaV = ((fovDeg / 2) * Math.PI) / 180;
  const tanV = Math.tan(alphaV);
  const tanH = tanV * safeAspect;

  // Projected vertical span ~33.0 m half-height, horizontal span ~45.5 m half-width
  // for the 88x70m town slab so it fills ~70-75% of 1366x768 & 1920x1080 viewports.
  const distV = 33.0 / (0.72 * tanV);
  const distH = 45.5 / (0.75 * tanH);
  const distance = Math.min(215, Math.max(115, Math.max(distV, distH)));

  const el = (elevationDeg * Math.PI) / 180;
  const az = (azimuthDeg * Math.PI) / 180;
  const horiz = distance * Math.cos(el);

  const [tx, ty, tz] = TOWN_CENTER;
  const x = tx - horiz * Math.sin(az);
  const y = ty + distance * Math.sin(el);
  const z = tz + horiz * Math.cos(az);

  return {
    position: [x, y, z],
    target: [tx, ty, tz],
  };
}

