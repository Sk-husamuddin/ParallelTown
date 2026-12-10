/**
 * State-driven visual drivers.
 *
 * Every MicrogridState field drives the correct sub-mesh visual per
 * `contract/api_contract.json` → `visual_thresholds` mapping formulas
 * and `asset_registry[].driving_fields`.
 *
 * All drivers MUTATE existing materials/meshes — never rebuild — per
 * style_bible rule: "mutate existing lights/materials, never rebuild".
 *
 * Reserved signal colours (never used as decoration):
 *   #00E5FF #FF6200 #FF9100 #FF1744 #FFB300 #00E676
 */

import * as THREE from "three";
import type { MicrogridState } from "@/models/contract";
import type {
  GuardrailAsset,
  GuardrailStatus,
} from "@/state/guardrails";

// ----------------------------------------------------------------------
// Shared orthographic camera fit (Task 2)
// Fit the 40 m slab (diagonal 40 × √2 ≈ 56.6 m) to fill ~85% of tile width.
// Recompute on every ResizeObserver tick; take the smaller of width/height fit.
// ----------------------------------------------------------------------
const SLAB_DIAGONAL_M = 40 * Math.sqrt(2); // ≈ 56.57 m
const FILL_FRACTION = 0.95;

export function fitCameraForTile(tileWidth: number, tileHeight: number): {
  left: number;
  right: number;
  top: number;
  bottom: number;
} {
  // How many meters per pixel we want so the slab fills 85% of tile width.
  const zoomPxPerM = (tileWidth * FILL_FRACTION) / SLAB_DIAGONAL_M;

  // Viewport extent in meters at this zoom.
  const viewWidthM = tileWidth / zoomPxPerM;
  const viewHeightM = tileHeight / zoomPxPerM;

  // Check vertical fit: the slab diagonal should also fit within the height.
  // Take the smaller zoom (more conservative) so nothing clips.
  const zoomPxPerMHeight = (tileHeight * FILL_FRACTION) / SLAB_DIAGONAL_M;
  const finalZoom = Math.min(zoomPxPerM, zoomPxPerMHeight);

  const viewWidthM2 = tileWidth / finalZoom;
  const viewHeightM2 = tileHeight / finalZoom;

  return {
    left: -viewWidthM2 / 2,
    right: viewWidthM2 / 2,
    top: viewHeightM2 / 2,
    bottom: -viewHeightM2 / 2,
  };
}

const COOL = new THREE.Color("#00E5FF");
const WARM = new THREE.Color("#FF6200");
const VETO = new THREE.Color("#FF1744");
const AMBER = new THREE.Color("#FF9100");
const CHARGE = new THREE.Color("#00E676");
const FLOW = new THREE.Color("#FFB300");
const ACTIVE_WINDOW = new THREE.Color("#FFF8E1");
const DIMMED = new THREE.Color("#1E293B");
const SOLAR_LOW = new THREE.Color("#102A43");
const SOLAR_PEAK = new THREE.Color("#00B0FF");
const TANK_NORMAL = new THREE.Color("#29B6F6");
const DAY_SKY = new THREE.Color("#5CA6DF");
const NIGHT_SKY = new THREE.Color("#091122");

/** Smooth night factor: 0 in daytime / when simHour omitted, 1 at night (19:00..05:30). */
export function nightFactor(simHour?: number): number {
  if (simHour === undefined) return 0;
  const smoothstep = (a: number, b: number, x: number) => {
    const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  const daylight =
    smoothstep(5.5, 6.75, simHour) * (1 - smoothstep(17.75, 19.0, simHour));
  return 1 - daylight;
}

// Emissive material — pragmatic `any` since drivers mutate both
// MeshStandardMaterial (emissive) and ShaderMaterial (uniforms) dynamically.
type EmissiveMat = any;

function emissiveMat(mesh: THREE.Mesh | null): EmissiveMat | null {
  if (!mesh) return null;
  return mesh.material as unknown as EmissiveMat;
}

// ----------------------------------------------------------------------
// Quality tiers (style_bible.storm_weather.quality_tiers)
//   high: rain 250, clouds true, lightning true
//   low:  rain 80,  clouds false, lightning false
//   off:  rain 0,   clouds false, lightning false
// ----------------------------------------------------------------------
export type StormQualityTier = "high" | "low" | "off";

export const QUALITY_TIER_CONFIG: Record<StormQualityTier, { rain: number; clouds: boolean; lightning: boolean }> = {
  high: { rain: 250, clouds: true, lightning: true },
  low:  { rain: 80,  clouds: false, lightning: false },
  off:  { rain: 0,   clouds: false, lightning: false },
};

// Current quality tier — defaults to high
export let currentQualityTier: StormQualityTier = "high";

// Shadow flag — off by default per style_bible (realtime_shadows: false).
// Toggle behind a flag for the FPS fallback tier.
export let shadowsEnabled = false;

export function setShadowsEnabled(enabled: boolean): void {
  shadowsEnabled = enabled;
}

export function getShadowsEnabled(): boolean {
  return shadowsEnabled;
}

// Hysteresis state for FPS-based tier switching
let fpsSampleCount = 0;
let fpsSum = 0;
let lastFpsCheck = 0;
let downgradeTimer: number | null = null;
let upgradeTimer: number | null = null;

export function setQualityTier(tier: StormQualityTier): void {
  currentQualityTier = tier;
}

export function getQualityTier(): StormQualityTier {
  return currentQualityTier;
}

/**
 * Call once per frame with current FPS. Handles hysteresis:
 *   downgrade after 3s below 30 fps, upgrade after 10s above 50 fps.
 */
export function updateQualityTier(fps: number): void {
  const now = performance.now();

  // Accumulate for averaging
  fpsSum += fps;
  fpsSampleCount++;

  if (downgradeTimer !== null && now > downgradeTimer) {
    // Downgrade timer fired
    setQualityTier("low");
    downgradeTimer = null;
    upgradeTimer = null;
  } else if (upgradeTimer !== null && now > upgradeTimer) {
    // Upgrade timer fired
    setQualityTier("high");
    upgradeTimer = null;
    downgradeTimer = null;
  }

  if (fps < 30) {
    if (downgradeTimer === null) {
      downgradeTimer = now + 3000; // 3 seconds
    }
    upgradeTimer = null;
  } else if (fps > 50) {
    if (upgradeTimer === null) {
      upgradeTimer = now + 10000; // 10 seconds
    }
    downgradeTimer = null;
  } else {
    // In hysteresis band — cancel pending timers
    downgradeTimer = null;
    upgradeTimer = null;
  }

  // Periodic average calculation (every ~1 second)
  if (now - lastFpsCheck >= 1000) {
    lastFpsCheck = now;
    fpsSampleCount = 0;
    fpsSum = 0;
  }
}

// ----------------------------------------------------------------------
// Instanced mesh helpers for repeated sub-meshes
// ----------------------------------------------------------------------

/**
 * Create an InstancedMesh with per-instance emissive colors.
 * Requires material with vertexColors: true.
 */
function createInstancedEmissive(
  count: number,
  geometry: THREE.BufferGeometry,
  baseColor: string,
): { inst: THREE.InstancedMesh; instanceColors: Float32Array } {
  const material = new THREE.MeshStandardMaterial({
    color: new THREE.Color(baseColor),
    emissive: new THREE.Color(baseColor),
    emissiveIntensity: 1.0,
    flatShading: true,
    vertexColors: true,
  });
  const inst = new THREE.InstancedMesh(geometry, material, count);
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const c = new THREE.Color(baseColor);
    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }
  inst.geometry.setAttribute(
    "instanceColor",
    new THREE.InstancedBufferAttribute(colors, 3),
  );
  return { inst, instanceColors: colors };
}

/**
 * Update per-instance emissive colors on an InstancedMesh.
 * First `activeCount` instances get activeColor, rest get dimmedColor.
 */
function updateInstancedEmissive(
  inst: THREE.InstancedMesh | null,
  instanceColors: Float32Array | null,
  activeCount: number,
  activeColor: THREE.Color,
  dimmedColor: THREE.Color,
): void {
  if (!inst || !instanceColors) return;
  const mat = inst.material as THREE.MeshStandardMaterial & {
    emissive?: THREE.Color;
  };
  // Set overall material emissive to active (fallback)
  mat.emissive?.copy(activeColor);

  for (let i = 0; i < inst.count; i++) {
    const c = i < activeCount ? activeColor : dimmedColor;
    const base = i * 3;
    instanceColors[base] = c.r;
    instanceColors[base + 1] = c.g;
    instanceColors[base + 2] = c.b;
  }
  (inst.geometry.attributes.instanceColor as THREE.InstancedBufferAttribute)
    .needsUpdate = true;
}

// ----------------------------------------------------------------------
// ceil(pct * 6 - 1e-9) — matches contract curtailment_steps tables
// ----------------------------------------------------------------------
function dimmedCount(pct: number, maxBays: number = 6): number {
  return Math.max(0, Math.ceil(pct * maxBays - 1e-9));
}

// ----------------------------------------------------------------------
// Transformer winding glow — hotspot_c
//   hotspot_c < 95 : #00E5FF intensity 1.2
//   95..105        : lerp #00E5FF -> #FF6200, intensity 1.2 -> 3.0
//   > 105          : #FF1744 intensity 3.0
// ----------------------------------------------------------------------
export function driveTransformerGlow(
  mesh: THREE.Mesh | null,
  hotspotC: number,
): void {
  const mat = emissiveMat(mesh);
  if (!mat) return;
  const t = Math.max(0, Math.min(1, (hotspotC - 95) / 10));
  const color = hotspotC > 105 ? VETO : COOL.clone().lerp(WARM, t);
  const intensity = hotspotC > 105 ? 3.0 : 1.2 + 1.8 * t;
  mat.emissive.copy(color);
  mat.emissiveIntensity = intensity;
  mat.needsUpdate = true;
}

// ----------------------------------------------------------------------
// Transformer warning ring — hotspot_c + verdict
//   vetoed or hotspot>105 : #FF1744 pulsing intensity 1.5+1.0*sin(clock*8)
//   else                  : #00E5FF intensity 1.0
// ----------------------------------------------------------------------
export function driveWarningRing(
  mesh: THREE.Mesh | null,
  hotspotC: number,
  verdict: string,
  clock: number,
): void {
  const mat = emissiveMat(mesh);
  if (!mat) return;
  const vetoed = verdict === "vetoed" || hotspotC > 105;
  const color = vetoed ? VETO : COOL;
  const intensity = vetoed ? 1.5 + Math.sin(clock * 8) : 1.0;
  mat.emissive.copy(color);
  mat.emissiveIntensity = Math.max(0, intensity);
  mat.needsUpdate = true;
}

// ----------------------------------------------------------------------
// Tank water fill — tank_m / tank_min_m / tank_max_m
//   tankShell spans y = 2.30 (0%) to y = 6.10 (100%), height H = 3.80 m.
//   scale.y = clamp(tank_m / tank_max_m, 0.015, 1)
//   position.y = 2.30 + (scale.y * 3.80) / 2  (anchored on tank floor!)
//   color = tank_m < tank_min_m ? #FF1744 : #29B6F6
// ----------------------------------------------------------------------
const TANK_BASE_Y = 2.3;
const TANK_HEIGHT_M = 3.8;

export function driveTankFill(
  mesh: THREE.Mesh | null,
  tankM: number,
  tankMinM: number,
  tankMaxM: number,
): void {
  if (!mesh) return;
  const frac = tankMaxM > 0 ? tankM / tankMaxM : 0;
  const scaleY = Math.max(0.015, Math.min(1, frac));
  mesh.scale.y = scaleY;
  mesh.position.y = TANK_BASE_Y + (scaleY * TANK_HEIGHT_M) / 2;
  const mat = emissiveMat(mesh);
  if (mat) {
    mat.emissive.copy(tankM < tankMinM ? VETO : TANK_NORMAL);
    mat.emissiveIntensity = tankM < tankMinM ? 1.8 : 1.1;
    mat.needsUpdate = true;
  }
}

// ----------------------------------------------------------------------
// EV bays [0..5] — ev_throttle_pct
//   dimmed_count = ceil(pct * 6 - 1e-9); dim from index 5 down
//   active #00E5FF intensity 1.8 ; curtailed #1E293B intensity 0.1
// Supports both Mesh[] and InstancedMesh (for performance).
// ----------------------------------------------------------------------
export function driveEvBays(
  meshes: (THREE.Mesh | null)[] | THREE.InstancedMesh | null,
  evThrottlePct: number,
  instanceColors?: Float32Array | null,
): void {
  const dimmed = dimmedCount(evThrottlePct, 6);
  const activeCount = 6 - dimmed;

  // InstancedMesh path
  if (meshes && (meshes as any).isInstancedMesh) {
    const inst = meshes as THREE.InstancedMesh;
    updateInstancedEmissive(
      inst,
      instanceColors ?? null,
      activeCount,
      CHARGE,
      DIMMED,
    );
    return;
  }

  // Mesh array path
  const meshArray = meshes as (THREE.Mesh | null)[] | null;
  if (meshArray) {
    meshArray.forEach((mesh, i) => {
      const mat = emissiveMat(mesh);
      if (!mat) return;
      const active = i < activeCount;
      mat.emissive.copy(active ? CHARGE : DIMMED);
      mat.emissiveIntensity = active ? 1.8 : 0.1;
      mat.needsUpdate = true;
    });
  }
}

// ----------------------------------------------------------------------
// Homes [0..5] — homes_curtail_pct (+ outage rule)
//   dimmed_houses = ceil(pct * 6 - 1e-9); dim from index 5 down
//   active #FFF8E1 ; curtailed #1E293B
//   Windows off when curtailed or outage_active unless tier1
// Supports both Mesh[] and InstancedMesh (for performance).
// ----------------------------------------------------------------------
export function driveHomes(
  meshes: (THREE.Mesh | null)[] | THREE.InstancedMesh | null,
  homesCurtailPct: number,
  outageActive: boolean,
  instanceColors?: Float32Array | null,
  simHour?: number,
): void {
  const dimmed = dimmedCount(homesCurtailPct, 6);
  const activeCount = outageActive ? 0 : 6 - dimmed;
  const night = nightFactor(simHour);

  // InstancedMesh path
  if (meshes && (meshes as any).isInstancedMesh) {
    const inst = meshes as THREE.InstancedMesh;
    const mat = inst.material as THREE.MeshStandardMaterial | undefined;
    if (mat && "emissiveIntensity" in mat) {
      mat.emissiveIntensity = outageActive || activeCount === 0 ? 0.05 : 0.6 + 2.6 * night;
      mat.needsUpdate = true;
    }
    updateInstancedEmissive(
      inst,
      instanceColors ?? null,
      activeCount,
      ACTIVE_WINDOW,
      DIMMED,
    );
    return;
  }

  // Mesh array path
  const meshArray = meshes as (THREE.Mesh | null)[] | null;
  if (meshArray) {
    meshArray.forEach((mesh, i) => {
      const mat = emissiveMat(mesh);
      if (!mat) return;
      const active = i < activeCount && !outageActive;
      mat.emissive.copy(active ? ACTIVE_WINDOW : DIMMED);
      mat.emissiveIntensity = active ? 1.4 + 1.8 * night : 0.1;
      mat.needsUpdate = true;
    });
  }
}

// ----------------------------------------------------------------------
// Power tubes — bess_kw / load_pu / line_b_pu / line_c_pu / line_b_fault
//   UV flow bus<->BESS; charge/discharge direction & speed
//   Line B/C red if > 1.0 pu or faulted
// ----------------------------------------------------------------------
export function drivePowerTubes(
  mesh: THREE.Mesh | null,
  props: {
    bessKw: number;
    loadPu: number;
    lineBPu: number;
    lineCPu: number;
    lineBFault: boolean;
  },
  uvOffset: { current: number },
  dt: number,
): void {
  const mat = emissiveMat(mesh);
  if (!mat) return;
  const { bessKw, loadPu, lineBPu, lineCPu, lineBFault } = props;

  const uvSpeedBess = -(bessKw / 400) * 1.5;
  const uvSpeedMain = 0.2 + 1.6 * loadPu;
  uvOffset.current += (uvSpeedBess + uvSpeedMain) * dt;

  // Power tubes use ShaderMaterial (uniforms.uColor) not MeshStandardMaterial (emissive)
  const isShader = mat.isShaderMaterial;
  const color =
    lineBFault || lineBPu > 1.0 || lineCPu > 1.0
      ? VETO
      : bessKw > 0
      ? CHARGE
      : bessKw < 0
      ? AMBER
      : new THREE.Color("#FBBF24");
  if (isShader && mat.uniforms && "uColor" in mat.uniforms) {
    (mat.uniforms as Record<string, { value: THREE.Color }>).uColor.value.copy(
      color
    );
  } else if ("emissive" in mat) {
    mat.emissive.copy(color);
  }
  if (mat.uniforms && "uOffset" in mat.uniforms) {
    (mat.uniforms as Record<string, { value: number }>).uOffset.value =
      uvOffset.current;
  }
  mat.needsUpdate = true;
}

export function createPowerTubesMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uOffset: { value: 0 },
      uColor: { value: new THREE.Color("#FBBF24") },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform float uOffset;
      uniform vec3 uColor;
      varying vec2 vUv;
      void main() {
        float flow = fract(vUv.x + uOffset);
        gl_FragColor = vec4(uColor, flow);
      }
    `,
    transparent: true,
  });
}

// ----------------------------------------------------------------------
// Water pipes — pump_pct / intake_restricted
//   eff_flow = pump_pct * (restricted ? 0.5 : 1.0)
//   uv_speed_water = 1.4 * eff_flow
//   color = restricted ? #FFB300 : #29B6F6
// ----------------------------------------------------------------------
export function driveWaterPipes(
  mesh: THREE.Mesh | null,
  pumpPct: number,
  intakeRestricted: boolean,
  uvOffset: { current: number },
  dt: number,
): void {
  if (!mesh) return;
  const mat = emissiveMat(mesh);
  if (!mat) return;
  const effFlow = pumpPct * (intakeRestricted ? 0.5 : 1.0);
  const uvSpeedWater = 1.4 * effFlow;
  uvOffset.current += uvSpeedWater * dt;

  mat.emissive.copy(intakeRestricted ? FLOW : TANK_NORMAL);
  (mesh.material as any).transparent = true;
  (mesh.material as any).opacity = pumpPct > 0.01 ? 0.9 : 0.15;
  if (mat.uniforms && "uOffset" in mat.uniforms) {
    (mat.uniforms as Record<string, { value: number }>).uOffset.value =
      uvOffset.current;
  }
  mat.needsUpdate = true;
}

// ----------------------------------------------------------------------
// BESS containers [0..2] vents — bess_kw
//   discharge >0 : emerald #00E676 ; charge <0 : blue #29B6F6 ; 0 : dim
// ----------------------------------------------------------------------
export function driveBessVents(
  meshes: (THREE.Mesh | null)[],
  bessKw: number,
): void {
  meshes.forEach((mesh) => {
    const mat = emissiveMat(mesh);
    if (!mat) return;
    if (bessKw > 0) mat.emissive.copy(CHARGE);
    else if (bessKw < 0) mat.emissive.copy(new THREE.Color("#29B6F6"));
    else mat.emissive.copy(new THREE.Color("#334155"));
    mat.emissiveIntensity = bessKw !== 0 ? 1.2 : 0.2;
    mat.needsUpdate = true;
  });
}

// ----------------------------------------------------------------------
// BESS SoC bar — bess_soc
//   scale.y = clamp(soc, 0.05, 1) ; <0.25 amber #FF9100 else #00E676
// ----------------------------------------------------------------------
export function driveBessSocBar(
  mesh: THREE.Mesh | null,
  bessSoc: number,
): void {
  if (!mesh) return;
  mesh.scale.y = Math.max(0.05, Math.min(1, bessSoc));
  const mat = emissiveMat(mesh);
  if (mat) {
    mat.emissive.copy(bessSoc < 0.25 ? AMBER : CHARGE);
    mat.needsUpdate = true;
  }
}

// ----------------------------------------------------------------------
// Solar panels — solar_kw
//   ratio = clamp(solar/300,0,1) ; intensity 0.15->1.35 ; roughness 0.65->0.3
//   sheen #102A43 -> #00B0FF
// ----------------------------------------------------------------------
export function driveSolarPanels(
  mesh: THREE.Mesh | null,
  solarKw: number,
): void {
  const mat = emissiveMat(mesh);
  if (!mat) return;
  const ratio = Math.max(0, Math.min(1, solarKw / 300));
  mat.emissive.copy(SOLAR_LOW.clone().lerp(SOLAR_PEAK, ratio));
  mat.emissiveIntensity = 0.15 + 1.35 * ratio;
  if ("roughness" in mat) mat.roughness = 0.65 - 0.35 * ratio;
  mat.needsUpdate = true;
}

// ----------------------------------------------------------------------
// Generator beacon — gen_active / gen_fuel_hours
//   !active : #00E5FF ; active & fuel>=2 : #00E676 ; active & fuel<2 : #FF9100
// ----------------------------------------------------------------------
export function driveGenBeacon(
  mesh: THREE.Mesh | null,
  genActive: boolean,
  genFuelHours: number,
): void {
  const mat = emissiveMat(mesh);
  if (!mat) return;
  if (!genActive) {
    mat.emissive.copy(COOL);
    mat.emissiveIntensity = 1.0;
  } else if (genFuelHours < 2.0) {
    mat.emissive.copy(AMBER);
    mat.emissiveIntensity = 1.5;
  } else {
    mat.emissive.copy(CHARGE);
    mat.emissiveIntensity = 1.2;
  }
  mat.needsUpdate = true;
}

// ----------------------------------------------------------------------
// Hospital building — outage_active
//   #FFF8E1 utility / #E0F7FA generator bus on outage ; tier1 always lit
// ----------------------------------------------------------------------
export function driveHospitalBuilding(
  mesh: THREE.Mesh | null,
  outageActive: boolean,
): void {
  const mat = emissiveMat(mesh);
  if (!mat) return;
  mat.emissive.copy(outageActive ? new THREE.Color("#E0F7FA") : ACTIVE_WINDOW);
  mat.emissiveIntensity = 1.5;
  mat.needsUpdate = true;
}

// ----------------------------------------------------------------------
// Hospital windows — outage_active (Tier 1: always lit, switches color)
//   !outage : #FFF8E1 utility ; outage : #E0F7FA generator bus
// ----------------------------------------------------------------------
export function driveHospitalWindows(
  mesh: THREE.Mesh | null,
  outageActive: boolean,
  simHour?: number,
): void {
  const mat = emissiveMat(mesh);
  if (!mat) return;
  const night = nightFactor(simHour);
  mat.emissive.copy(outageActive ? new THREE.Color("#E0F7FA") : ACTIVE_WINDOW);
  mat.emissiveIntensity = (outageActive ? 1.5 : 1.4) + 1.6 * night;
  mat.needsUpdate = true;
}

// ----------------------------------------------------------------------
// School windows — school_curtail_pct + outage_active (NOT tier1)
//   outage : windows off ; curtail : dim proportionally
// ----------------------------------------------------------------------
export function driveSchoolWindows(
  mesh: THREE.Mesh | null,
  schoolCurtailPct: number,
  outageActive: boolean,
  simHour?: number,
): void {
  const mat = emissiveMat(mesh);
  if (!mat) return;
  const night = nightFactor(simHour);
  if (outageActive) {
    mat.emissive.copy(DIMMED);
    mat.emissiveIntensity = 0.1;
  } else {
    const active = 1 - Math.max(0, Math.min(1, schoolCurtailPct));
    const intensity = active * (1.35 + 1.55 * night);
    mat.emissive.copy(intensity > 0.02 ? ACTIVE_WINDOW : DIMMED);
    mat.emissiveIntensity = Math.max(0.1, intensity);
  }
  mat.needsUpdate = true;
}

// ----------------------------------------------------------------------
// Helipad — outage_active & gen_active : intensity 1.8
// ----------------------------------------------------------------------
export function driveHelipad(
  mesh: THREE.Mesh | null,
  outageActive: boolean,
  genActive: boolean,
): void {
  const mat = emissiveMat(mesh);
  if (!mat) return;
  const on = outageActive && genActive;
  mat.emissive.copy(new THREE.Color("#E0F7FA"));
  mat.emissiveIntensity = on ? 1.8 : 0.5;
  mat.needsUpdate = true;
}

// ----------------------------------------------------------------------
// Clinic telecom tower — clinic_telecom_kw
//   80 kW green #00E676 ; shed amber #FF9100
// ----------------------------------------------------------------------
export function driveTelecomTower(
  mesh: THREE.Mesh | null,
  clinicKw: number,
): void {
  const mat = emissiveMat(mesh);
  if (!mat) return;
  const active = clinicKw >= 80;
  mat.emissive.copy(active ? CHARGE : AMBER);
  mat.emissiveIntensity = active ? 1.2 : 0.6;
  mat.needsUpdate = true;
}

// ----------------------------------------------------------------------
// Utility breaker — outage_active / import_kw
//   import>0 & !outage : cyan #00E5FF closed ; outage : red #FF1744 open
// ----------------------------------------------------------------------
export function driveUtilityBreaker(
  mesh: THREE.Mesh | null,
  outageActive: boolean,
  importKw: number,
): void {
  const mat = emissiveMat(mesh);
  if (!mat) return;
  const closed = !outageActive && importKw > 0;
  mat.emissive.copy(closed ? COOL : VETO);
  mat.emissiveIntensity = closed ? 1.2 : 1.5;
  mat.needsUpdate = true;
}

// ----------------------------------------------------------------------
// River channel — intake_restricted + storm_intensity
//   turbid silt-teal #8D6E63 when restricted ; scale.y = 1+0.5*storm
//   color lerp #1F8FBF -> #8D6E63 via smoothstep(0.4,0.8,s)
// ----------------------------------------------------------------------
export function driveRiverChannel(
  mesh: THREE.Mesh | null,
  intakeRestricted: boolean,
  stormIntensity: number,
): void {
  if (!mesh) return;
  const mat = mesh.material as THREE.Material & {
    isShaderMaterial?: boolean;
    uniforms?: Record<string, { value: unknown }>;
    emissive?: THREE.Color;
  };
  if (mat?.isShaderMaterial && mat.uniforms) {
    if ("uStormIntensity" in mat.uniforms) {
      mat.uniforms.uStormIntensity.value = stormIntensity;
    }
    if ("uIntakeRestricted" in mat.uniforms) {
      mat.uniforms.uIntakeRestricted.value = intakeRestricted ? 1.0 : 0.0;
    }
    mesh.scale.y = 1 + 0.35 * stormIntensity;
    return;
  }
  const smoothstep = (a: number, b: number, x: number) => {
    const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  const mix = smoothstep(0.4, 0.8, stormIntensity);
  const clear = new THREE.Color("#1F8FBF");
  const flood = new THREE.Color("#8D6E63");
  const color = intakeRestricted ? flood : clear.clone().lerp(flood, mix);
  if (mat && "emissive" in mat && mat.emissive) {
    mat.emissive.copy(color);
    mat.needsUpdate = true;
  }
  mesh.scale.y = 1 + 0.5 * stormIntensity;
}

// ----------------------------------------------------------------------
// Road network streetlights — outage_active
//   active : emissive strips ; outage : dim to amber
// ----------------------------------------------------------------------
export function driveRoadNetwork(
  mesh: THREE.Mesh | null,
  outageActive: boolean,
  simHour?: number,
  poolsMesh?: THREE.Mesh | null,
  pointLights?: (THREE.PointLight | null)[],
): void {
  const night = nightFactor(simHour);
  const mat = emissiveMat(mesh);
  if (mat) {
    mat.emissive.copy(outageActive ? AMBER : new THREE.Color("#FFF6CC"));
    mat.emissiveIntensity = outageActive
      ? 0.25 + 0.15 * night
      : 0.35 + 4.15 * night;
    mat.needsUpdate = true;
  }
  if (poolsMesh) {
    const pMat = poolsMesh.material as THREE.MeshBasicMaterial | undefined;
    if (pMat) {
      pMat.opacity = outageActive ? 0.04 * night : 0.65 * night;
      pMat.visible = pMat.opacity > 0.01;
      pMat.needsUpdate = true;
    }
  }
  if (pointLights) {
    const targetIntensity = outageActive ? 0.2 * night : 4.2 * night;
    for (let i = 0; i < pointLights.length; i++) {
      const pl = pointLights[i];
      if (pl) {
        pl.intensity = targetIntensity;
      }
    }
  }
}

// ----------------------------------------------------------------------
// Cold storage clerestory / dock windows — outage_active + sim_hour
// ----------------------------------------------------------------------
export function driveWarehouseWindows(
  mesh: THREE.Mesh | null,
  outageActive: boolean,
  simHour?: number,
): void {
  const mat = emissiveMat(mesh);
  if (!mat) return;
  const night = nightFactor(simHour);
  if (outageActive) {
    mat.emissive.copy(DIMMED);
    mat.emissiveIntensity = 0.08;
  } else {
    mat.emissive.copy(new THREE.Color("#E0F2FE"));
    mat.emissiveIntensity = 0.25 + 2.1 * night;
  }
  mat.needsUpdate = true;
}

// ----------------------------------------------------------------------
// Substation concrete pad — verdict
//   nominal slate / fault warning accent trim
// ----------------------------------------------------------------------
export function driveSubstationPad(
  mesh: THREE.Mesh | null,
  verdict: string,
): void {
  const mat = emissiveMat(mesh);
  if (!mat) return;
  mat.emissive.copy(verdict === "vetoed" ? VETO : new THREE.Color("#90A4AE"));
  mat.needsUpdate = true;
}

// ----------------------------------------------------------------------
// Cold storage beacon — cold_storage_curtailed
//   false : cyan #00E5FF (120 kW) ; true : amber eco-hold #FF9100 (60 kW)
// ----------------------------------------------------------------------
export function driveColdStorageBeacon(
  mesh: THREE.Mesh | null,
  curtailed: boolean,
): void {
  const mat = emissiveMat(mesh);
  if (!mat) return;
  mat.emissive.copy(curtailed ? AMBER : COOL);
  mat.emissiveIntensity = 1.2;
  mat.needsUpdate = true;
}

// ----------------------------------------------------------------------
// Pump glow — pump_pct
//   brightness scales linearly with pump_pct (0.0 when paused)
// ----------------------------------------------------------------------
export function drivePumpGlow(
  mesh: THREE.Mesh | null,
  pumpPct: number,
): void {
  const mat = emissiveMat(mesh);
  if (!mat) return;
  mat.emissive.copy(TANK_NORMAL);
  mat.emissiveIntensity = pumpPct;
  mat.needsUpdate = true;
}

// ----------------------------------------------------------------------
// Terrain slab — ambient_c
//   tint shifts warmer above 40 C
// ----------------------------------------------------------------------
export function driveTerrainSlab(
  mesh: THREE.Mesh | null,
  ambientC: number,
): void {
  const mat = emissiveMat(mesh);
  if (!mat) return;
  const warm = Math.max(0, Math.min(1, (ambientC - 40) / 12));
  const base = new THREE.Color("#8FA3AD");
  mat.emissive.copy(base.clone().lerp(new THREE.Color("#7DA2C4"), warm));
  mat.needsUpdate = true;
}

// ----------------------------------------------------------------------
// Day/night cycle — theme_t = 1 - daylight(sim_hour)
//   lerp DAY<->NIGHT background & lights per frame in linear space
// ----------------------------------------------------------------------
export function driveDayNight(
  scene: THREE.Scene,
  simHour: number,
): void {
  const smoothstep = (a: number, b: number, x: number) => {
    const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  const daylight =
    smoothstep(5.5, 6.75, simHour) * (1 - smoothstep(17.75, 19.0, simHour));
  const themeT = 1 - daylight;

  scene.background = new THREE.Color().lerpColors(DAY_SKY, NIGHT_SKY, themeT);

  scene.traverse((obj) => {
    if ((obj as THREE.DirectionalLight).isDirectionalLight) {
      const light = obj as THREE.DirectionalLight;
      light.color.lerpColors(
        new THREE.Color("#FFF8EE"),
        new THREE.Color("#BBD0F0"),
        themeT,
      );
      light.intensity = 2.1 * (1 - themeT) + 0.9 * themeT;
    }
    if ((obj as THREE.HemisphereLight).isHemisphereLight) {
      const light = obj as THREE.HemisphereLight;
      light.color.lerpColors(
        new THREE.Color("#D6E6F5"),
        new THREE.Color("#1E3A5F"),
        themeT,
      );
      light.groundColor.lerpColors(
        new THREE.Color("#546E7A"),
        new THREE.Color("#0A0E17"),
        themeT,
      );
      light.intensity = 0.95 * (1 - themeT) + 0.55 * themeT;
    }
  });
}

// ----------------------------------------------------------------------
// Storm weather layer — storm_intensity s
//   directional *= (1-0.6*s), hemisphere *= (1-0.35*s)
// ----------------------------------------------------------------------
export function driveStormWeather(scene: THREE.Scene, stormIntensity: number): void {
  const s = Math.max(0, Math.min(1, stormIntensity));
  scene.traverse((obj) => {
    if ((obj as THREE.HemisphereLight).isHemisphereLight) {
      const light = obj as THREE.HemisphereLight;
      light.intensity *= 1 - 0.35 * s;
    }
  });
}

// ----------------------------------------------------------------------
// Guardrail highlight pulse (Task 2) — soft pulse in style-bible palette.
//   warn   → amber #FF9100, gentle 1.6 Hz shimmer
//   breach → crimson #FF1744, faster 2.4 Hz pulse
// Runs AFTER the standard drivers so it multiplies freshly-set absolute
// values; when a guardrail returns to ok the extra body meshes are reset.
// ----------------------------------------------------------------------
const GUARDRAIL_PULSE_COLOR: Record<GuardrailStatus, THREE.Color | null> = {
  ok: null,
  warn: AMBER.clone(),
  breach: VETO.clone(),
};

export function applyGuardrailPulses(
  refs: MeshRefs,
  assetStatus: Partial<Record<GuardrailAsset, GuardrailStatus>> | undefined,
  clock: number,
): void {
  if (!assetStatus) return;

  const pulseFactor = (status: GuardrailStatus): number => {
    if (status === "warn") return 1 + 0.4 * Math.sin(clock * 10.0);
    if (status === "breach") return 1 + 0.5 * Math.abs(Math.sin(clock * 15.0));
    return 1;
  };

  /** Soft tint on a normally-non-emissive body mesh; resets when ok. */
  const tintBody = (mesh: THREE.Mesh | null | undefined, status: GuardrailStatus | undefined) => {
    if (!mesh) return;
    const mat = emissiveMat(mesh) as THREE.MeshStandardMaterial | null;
    if (!mat || !("emissive" in mat)) return;
    const color = status && status !== "ok" ? GUARDRAIL_PULSE_COLOR[status] : null;
    if (!color) {
      if (mat.emissiveIntensity !== 0 || mat.emissive.getHex() !== 0x000000) {
        mat.emissive.setHex(0x000000);
        mat.emissiveIntensity = 0;
        mat.needsUpdate = true;
      }
      return;
    }
    mat.emissive.copy(color);
    mat.emissiveIntensity = 0.22 + 0.16 * (0.5 + 0.5 * Math.sin(clock * (status === "breach" ? 15.0 : 10.0)));
    mat.needsUpdate = true;
  };

  /** Multiply the freshly-set emissiveIntensity of an already-driven mesh. */
  const boost = (mesh: THREE.Mesh | null | undefined, status: GuardrailStatus | undefined) => {
    if (!mesh || !status || status === "ok") return;
    const mat = emissiveMat(mesh) as THREE.MeshStandardMaterial | null;
    if (!mat || !("emissiveIntensity" in mat)) return;
    mat.emissiveIntensity = Math.min(4.5, mat.emissiveIntensity * pulseFactor(status));
    if (status === "warn") mat.emissive.lerp(GUARDRAIL_PULSE_COLOR.warn!, 0.25);
    mat.needsUpdate = true;
  };

  /** Pulsing brightness on the shader-driven power tubes (Line B / C). */
  const boostTubes = (mesh: THREE.Mesh | null | undefined, status: GuardrailStatus | undefined) => {
    if (!mesh || !status || status === "ok") return;
    const mat = emissiveMat(mesh);
    if (!mat) return;
    const factor = 0.72 + 0.38 * (0.5 + 0.5 * Math.sin(clock * (status === "breach" ? 15.0 : 10.0)));
    if (mat.isShaderMaterial && mat.uniforms && "uColor" in mat.uniforms) {
      const uniforms = mat.uniforms as Record<string, { value: THREE.Color }>;
      uniforms.uColor.value.copy(VETO).multiplyScalar(factor);
    } else if ("emissiveIntensity" in mat) {
      mat.emissiveIntensity = Math.min(4.5, mat.emissiveIntensity * pulseFactor(status));
    }
    mat.needsUpdate = true;
  };

  const transformer = assetStatus.transformer;
  boost(refs.transformerGlow, transformer);
  tintBody(refs.transformerBody, transformer);

  const lines = [assetStatus.line_b, assetStatus.line_c];
  const worstLine =
    lines.includes("breach") ? "breach" : lines.includes("warn") ? "warn" : "ok";
  boostTubes(refs.powerTubes, worstLine as GuardrailStatus);

  const tank = assetStatus.tank;
  boost(refs.tankFill, tank);
  tintBody(refs.tankShell, tank);

  const battery = assetStatus.battery;
  if (battery && battery !== "ok") {
    refs.bessVents?.forEach((m) => boost(m, battery));
    boost(refs.bessSocBar, battery);
  }

  const generator = assetStatus.generator;
  boost(refs.genBeacon, generator);
  tintBody(refs.genHousing, generator);
}

// ----------------------------------------------------------------------
// Master driver: apply full MicrogridState to all tracked meshes
// ----------------------------------------------------------------------
export interface MeshRefs {
  transformerGlow?: THREE.Mesh | null;
  /** Highlightable body meshes (guardrail pulse, Task 2). */
  transformerBody?: THREE.Mesh | null;
  tankShell?: THREE.Mesh | null;
  genHousing?: THREE.Mesh | null;
  warningRing?: THREE.Mesh | null;
  tankFill?: THREE.Mesh | null;
  evBays: (THREE.Mesh | null)[] | THREE.InstancedMesh | null;
  evBaysInstanceColors?: Float32Array | null;
  homes: (THREE.Mesh | null)[] | THREE.InstancedMesh | null;
  homesInstanceColors?: Float32Array | null;
  powerTubes?: THREE.Mesh | null;
  waterPipes?: THREE.Mesh | null;
  bessVents: (THREE.Mesh | null)[];
  bessSocBar?: THREE.Mesh | null;
  solarPanels?: THREE.Mesh | null;
  genBeacon?: THREE.Mesh | null;
  hospitalBuilding?: THREE.Mesh | null;
  helipad?: THREE.Mesh | null;
  telecomTower?: THREE.Mesh | null;
  utilityBreaker?: THREE.Mesh | null;
  riverChannel?: THREE.Mesh | null;
  roadNetwork?: THREE.Mesh | null;
  streetlightPools?: THREE.Mesh | null;
  streetPointLights?: (THREE.PointLight | null)[];
  hospitalWindows?: THREE.Mesh | null;
  schoolWindows?: THREE.Mesh | null;
  warehouseWindows?: THREE.Mesh | null;
  substationPad?: THREE.Mesh | null;
  coldStorageBeacon?: THREE.Mesh | null;
  pumpGlow?: THREE.Mesh | null;
  terrainSlab?: THREE.Mesh | null;
}

export interface UvOffsets {
  powerTubes: { current: number };
  waterPipes: { current: number };
}

export function applyStateToMeshRefs(
  scene: THREE.Scene,
  refs: MeshRefs,
  uv: UvOffsets,
  state: MicrogridState,
  clock: number,
  dt: number,
  worstCaseHotspot?: number, // candidate tiles: override hotspot_c for glow
  simHourRender?: number, // interpolated sim_hour for smooth day/night
  guardrailStatuses?: Partial<Record<GuardrailAsset, GuardrailStatus>>, // Task 2 pulse highlights
): void {
  const s = state;

  // Use interpolated sim_hour_render for day/night, fallback to raw sim_hour
  const simHour = simHourRender ?? s.sim_hour;

  // Use worst-case peak hotspot for candidate tile glow, else live hotspot_c
  const displayHotspot = worstCaseHotspot ?? s.hotspot_c;

  driveTransformerGlow(refs.transformerGlow ?? null, displayHotspot);
  driveWarningRing(refs.warningRing ?? null, s.hotspot_c, s.verdict, clock);
  driveTankFill(refs.tankFill ?? null, s.tank_m, s.tank_min_m, s.tank_max_m);
  driveEvBays(
    refs.evBays,
    s.ev_throttle_pct,
    refs.evBaysInstanceColors ?? null,
  );
  driveHomes(
    refs.homes,
    s.homes_curtail_pct,
    s.outage_active,
    refs.homesInstanceColors ?? null,
    simHour,
  );
  drivePowerTubes(refs.powerTubes ?? null, {
    bessKw: s.bess_kw,
    loadPu: s.load_pu,
    lineBPu: s.line_b_pu,
    lineCPu: s.line_c_pu,
    lineBFault: s.line_b_fault,
  }, uv.powerTubes, dt);
  driveWaterPipes(
    refs.waterPipes ?? null,
    s.pump_pct,
    s.intake_restricted,
    uv.waterPipes,
    dt,
  );
  driveBessVents(refs.bessVents, s.bess_kw);
  driveBessSocBar(refs.bessSocBar ?? null, s.bess_soc);
  driveSolarPanels(refs.solarPanels ?? null, s.solar_kw);
  driveGenBeacon(refs.genBeacon ?? null, s.gen_active, s.gen_fuel_hours);
  driveHospitalBuilding(refs.hospitalBuilding ?? null, s.outage_active);
  driveHospitalWindows(refs.hospitalWindows ?? null, s.outage_active, simHour);
  driveHelipad(refs.helipad ?? null, s.outage_active, s.gen_active);
  driveTelecomTower(refs.telecomTower ?? null, s.clinic_telecom_kw);
  driveSchoolWindows(refs.schoolWindows ?? null, s.school_curtail_pct, s.outage_active, simHour);
  driveWarehouseWindows(refs.warehouseWindows ?? null, s.outage_active, simHour);
  driveUtilityBreaker(refs.utilityBreaker ?? null, s.outage_active, s.import_kw);
  driveRiverChannel(refs.riverChannel ?? null, s.intake_restricted, s.storm_intensity);
  driveRoadNetwork(
    refs.roadNetwork ?? null,
    s.outage_active,
    simHour,
    refs.streetlightPools ?? null,
    refs.streetPointLights,
  );
  driveSubstationPad(refs.substationPad ?? null, s.verdict);
  driveColdStorageBeacon(refs.coldStorageBeacon ?? null, s.cold_storage_curtailed);
  drivePumpGlow(refs.pumpGlow ?? null, s.pump_pct);
  driveTerrainSlab(refs.terrainSlab ?? null, s.ambient_c);
  driveDayNight(scene, simHour);
  // Task 2: soft-pulse highlight the assets related to warn/breach guardrails.
  applyGuardrailPulses(refs, guardrailStatuses, clock);
}
