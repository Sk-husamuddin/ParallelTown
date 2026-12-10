import { useRef, useEffect } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import type { MicrogridState } from "@/models/contract";
import {
  getQualityTier,
  QUALITY_TIER_CONFIG,
  StormQualityTier,
} from "@/scene/drivers";
import { useAppStore } from "@/state/store";
import { TERRAIN_DEPTH, TERRAIN_HALF_D, TERRAIN_HALF_W, TERRAIN_WIDTH } from "./townLayout";

// Real-life atmospheric palette: bright azure day, warm golden dawn/dusk, deep starry night, slate storm
const DAY_SKY = new THREE.Color("#5CA6DF");
const DAWN_DUSK_SKY = new THREE.Color("#D98657");
const NIGHT_SKY = new THREE.Color("#091122");
const STORM_SKY = new THREE.Color("#2A3646");
// Heatwave cue: sky warms as ambient_c climbs past 40 C (asset_registry drives
// the terrain warmer above 40.0 C; the sky follows the same contract field).
const HEAT_SKY = new THREE.Color("#C96F3A");
const HEAT_DIR = new THREE.Color("#FFD9A8");

const DAY_DIR_HEX = new THREE.Color("#FFE066");
const GOLDEN_DIR_HEX = new THREE.Color("#FFB978");
const NIGHT_DIR_HEX = new THREE.Color("#B4CDF2");

const DAY_HEMI_SKY = new THREE.Color("#DDF0FF");
const NIGHT_HEMI_SKY = new THREE.Color("#1E3A5F");
const DAY_HEMI_GROUND = new THREE.Color("#5D7682");
const NIGHT_HEMI_GROUND = new THREE.Color("#0A0E17");

const FAIR_CLOUD_DAY = new THREE.Color("#FFFFFF");
const FAIR_CLOUD_NIGHT = new THREE.Color("#334155");
const STORM_CLOUD_DAY = new THREE.Color("#4B5B6E");
const STORM_CLOUD_NIGHT = new THREE.Color("#1D2633");

const _tmpColor = new THREE.Color();
const _tmpCloudFair = new THREE.Color();
const _tmpCloudStorm = new THREE.Color();
const _tmpMatrix = new THREE.Matrix4();
const _tmpPos = new THREE.Vector3();
const _tmpQuat = new THREE.Quaternion();
const _tmpScale = new THREE.Vector3();

const CLOUD_COUNT = 16;
const PUFFS_PER_CLOUD = 6;
const TOTAL_PUFFS = CLOUD_COUNT * PUFFS_PER_CLOUD;
const MAX_RAIN_DROPS = 1050;
const SPLASH_COUNT = 96;
const STAR_COUNT = 260;
const SKY_SPAN_W = TERRAIN_WIDTH + 24;
const SKY_SPAN_D = TERRAIN_DEPTH + 22;
const SKY_HALF_W = SKY_SPAN_W / 2;
const SKY_HALF_D = SKY_SPAN_D / 2;

interface CloudCluster {
  x: number;
  y: number;
  z: number;
  speed: number;
  scale: number;
  isFairWeather: boolean;
  puffOffsets: [number, number, number, number, number, number][];
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function smoothstep(a: number, b: number, x: number): number {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Real-life daylight curve: sunrise ~6:00 AM (5.5–6.75), sunset ~6:30 PM (17.75–19.0). */
function daylight(h: number): number {
  return smoothstep(5.5, 6.75, h) * (1 - smoothstep(17.75, 19.0, h));
}

/** Smooth bell around dawn (06:00) and sunset (18:15) for warm golden horizon light. */
function goldenHourFactor(h: number): number {
  const dawn = Math.exp(-Math.pow((h - 6.0) / 0.85, 2));
  const dusk = Math.exp(-Math.pow((h - 18.25) / 0.85, 2));
  return clamp(Math.max(dawn, dusk), 0, 1);
}

interface SkyAndWeatherProps {
  state: MicrogridState | null;
  simHourRender?: number;
  stormIntensity?: number;
  liveMode?: boolean;
  stateRef?: React.MutableRefObject<MicrogridState | null>;
}

export function SkyAndWeather({
  state,
  simHourRender,
  stormIntensity,
  liveMode = false,
  stateRef,
}: SkyAndWeatherProps) {
  const { scene } = useThree();
  const dirLightRef = useRef<THREE.DirectionalLight | null>(null);
  const hemiLightRef = useRef<THREE.HemisphereLight | null>(null);
  const bgColorRef = useRef<THREE.Color>(new THREE.Color("#5CA6DF"));
  const clockRef = useRef(0);
  const lightningRef = useRef({ nextFlash: 0, activeUntil: 0 });

  // Celestial objects: Sun group, Moon group, Starfield
  const sunGroupRef = useRef<THREE.Group | null>(null);
  const sunCoreMatRef = useRef<THREE.MeshBasicMaterial | null>(null);
  const sunCoronaMatRef = useRef<THREE.MeshBasicMaterial | null>(null);
  const sunOuterMatRef = useRef<THREE.MeshBasicMaterial | null>(null);

  const moonGroupRef = useRef<THREE.Group | null>(null);
  const moonCoreMatRef = useRef<THREE.MeshBasicMaterial | null>(null);
  const moonHaloMatRef = useRef<THREE.MeshBasicMaterial | null>(null);
  const starsRef = useRef<THREE.Points | null>(null);

  // Volumetric puffy clouds
  const cloudRef = useRef<THREE.InstancedMesh | null>(null);
  const cloudClusters = useRef<CloudCluster[]>([]);

  // Multi-layer rain + splashes
  const rainRef = useRef<THREE.LineSegments | null>(null);
  const rainSpeeds = useRef<Float32Array>(new Float32Array(MAX_RAIN_DROPS));
  const rainLengths = useRef<Float32Array>(new Float32Array(MAX_RAIN_DROPS));
  const splashRef = useRef<THREE.InstancedMesh | null>(null);
  const splashData = useRef<{
    x: Float32Array;
    z: Float32Array;
    phase: Float32Array;
    speed: Float32Array;
  } | null>(null);

  useEffect(() => {
    scene.background = bgColorRef.current;

    const dirLight = new THREE.DirectionalLight(0xfff8eb, 1.8);
    dirLight.position.set(-22, 36, 18);
    dirLight.castShadow = false;
    dirLight.name = "dirLight_key";
    scene.add(dirLight);
    dirLightRef.current = dirLight;

    const hemiLight = new THREE.HemisphereLight(0xddf0ff, 0x5d7682, 0.95);
    hemiLight.position.set(0, 12, 0);
    hemiLight.name = "hemiLight_fill";
    scene.add(hemiLight);
    hemiLightRef.current = hemiLight;

    // --- 1. Sun (Core + Corona + Warm Solar Halo) ---
    const sunGroup = new THREE.Group();
    sunGroup.name = "celestial_sun";
    const sunCoreGeo = new THREE.SphereGeometry(2.8, 24, 24);
    const sunCoreMat = new THREE.MeshBasicMaterial({
      color: 0xffd700,
      transparent: true,
      opacity: 1,
      fog: false,
    });
    const sunCoronaGeo = new THREE.SphereGeometry(4.6, 24, 24);
    const sunCoronaMat = new THREE.MeshBasicMaterial({
      color: 0xffed4e,
      transparent: true,
      opacity: 0.5,
      depthWrite: false,
      fog: false,
    });
    const sunOuterGeo = new THREE.SphereGeometry(7.8, 24, 24);
    const sunOuterMat = new THREE.MeshBasicMaterial({
      color: 0xffe066,
      transparent: true,
      opacity: 0.22,
      depthWrite: false,
      fog: false,
    });
    sunGroup.add(new THREE.Mesh(sunOuterGeo, sunOuterMat));
    sunGroup.add(new THREE.Mesh(sunCoronaGeo, sunCoronaMat));
    sunGroup.add(new THREE.Mesh(sunCoreGeo, sunCoreMat));
    scene.add(sunGroup);
    sunGroupRef.current = sunGroup;
    sunCoreMatRef.current = sunCoreMat;
    sunCoronaMatRef.current = sunCoronaMat;
    sunOuterMatRef.current = sunOuterMat;

    // --- 2. Moon + Halo + Night Starfield ---
    const moonGroup = new THREE.Group();
    moonGroup.name = "celestial_moon";
    const moonCoreGeo = new THREE.SphereGeometry(2.0, 20, 20);
    const moonCoreMat = new THREE.MeshBasicMaterial({
      color: 0xe6efff,
      transparent: true,
      opacity: 0,
      fog: false,
    });
    const moonHaloGeo = new THREE.SphereGeometry(3.8, 20, 20);
    const moonHaloMat = new THREE.MeshBasicMaterial({
      color: 0x93c5fd,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      fog: false,
    });
    moonGroup.add(new THREE.Mesh(moonHaloGeo, moonHaloMat));
    moonGroup.add(new THREE.Mesh(moonCoreGeo, moonCoreMat));
    scene.add(moonGroup);
    moonGroupRef.current = moonGroup;
    moonCoreMatRef.current = moonCoreMat;
    moonHaloMatRef.current = moonHaloMat;

    const starPositions = new Float32Array(STAR_COUNT * 3);
    for (let i = 0; i < STAR_COUNT; i++) {
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.random() * (Math.PI * 0.42);
      const r = TERRAIN_HALF_W + 52 + Math.random() * 16;
      starPositions[i * 3] = Math.sin(phi) * Math.cos(theta) * r;
      starPositions[i * 3 + 1] = Math.max(16, Math.cos(phi) * r * 0.72);
      starPositions[i * 3 + 2] = Math.sin(phi) * Math.sin(theta) * r;
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute("position", new THREE.BufferAttribute(starPositions, 3));
    const starMat = new THREE.PointsMaterial({
      color: 0xe2ecff,
      size: 0.45,
      transparent: true,
      opacity: 0,
      sizeAttenuation: true,
      depthWrite: false,
    });
    const stars = new THREE.Points(starGeo, starMat);
    stars.name = "night_stars";
    stars.visible = false;
    scene.add(stars);
    starsRef.current = stars;

    // --- 3. Organic Multi-Puff Clouds (replaces flat boxes) ---
    const puffGeo = new THREE.IcosahedronGeometry(1.0, 2);
    const cloudMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.94,
      metalness: 0.0,
      transparent: true,
      opacity: 0.65,
      depthWrite: false,
    });
    const cloudInst = new THREE.InstancedMesh(puffGeo, cloudMat, TOTAL_PUFFS);
    cloudInst.name = "cloud_layer";
    cloudInst.frustumCulled = false;
    scene.add(cloudInst);
    cloudRef.current = cloudInst;

    const clusters: CloudCluster[] = [];
    for (let c = 0; c < CLOUD_COUNT; c++) {
      const puffOffsets: [number, number, number, number, number, number][] = [
        [0, 0.18, 0, 2.5 + Math.random() * 0.9, 1.05 + Math.random() * 0.35, 2.2 + Math.random() * 0.7],
        [-2.0 - Math.random() * 0.8, -0.05, 0.2, 2.0 + Math.random() * 0.7, 0.85, 1.8 + Math.random() * 0.6],
        [2.0 + Math.random() * 0.8, -0.08, -0.2, 2.0 + Math.random() * 0.7, 0.82, 1.8 + Math.random() * 0.6],
        [0.4, 0.52, -0.5, 1.8 + Math.random() * 0.6, 0.95, 1.7 + Math.random() * 0.5],
        [-0.9, 0.45, 0.6, 1.65 + Math.random() * 0.5, 0.88, 1.65 + Math.random() * 0.5],
        [0.9, -0.1, 0.9, 1.7 + Math.random() * 0.6, 0.75, 1.6 + Math.random() * 0.5],
      ];
      clusters.push({
        x: -SKY_HALF_W + (c / CLOUD_COUNT) * SKY_SPAN_W + (Math.random() - 0.5) * 10,
        y: 25 + Math.random() * 10,
        z: -TERRAIN_HALF_D - 4 + Math.random() * (TERRAIN_DEPTH + 8),
        speed: 0.65 + Math.random() * 0.75,
        scale: 0.9 + Math.random() * 0.5,
        isFairWeather: c < 7,
        puffOffsets,
      });
    }
    cloudClusters.current = clusters;

    // --- 4. Fine Multi-Speed Wind-Slanted Rain Streaks ---
    const rainPositions = new Float32Array(MAX_RAIN_DROPS * 2 * 3);
    const speeds = rainSpeeds.current;
    const lengths = rainLengths.current;
    for (let i = 0; i < MAX_RAIN_DROPS; i++) {
      const isForeground = i % 3 !== 0;
      const len = isForeground ? 1.55 + Math.random() * 1.1 : 1.0 + Math.random() * 0.6;
      speeds[i] = isForeground ? 42 + Math.random() * 14 : 30 + Math.random() * 8;
      lengths[i] = len;

      const x = (Math.random() - 0.5) * SKY_SPAN_W;
      const y = Math.random() * 40;
      const z = (Math.random() - 0.5) * SKY_SPAN_D;
      const base = i * 6;
      rainPositions[base] = x;
      rainPositions[base + 1] = y;
      rainPositions[base + 2] = z;
      rainPositions[base + 3] = x - 0.25 * len;
      rainPositions[base + 4] = y - len;
      rainPositions[base + 5] = z - 0.08 * len;
    }
    const rainGeo = new THREE.BufferGeometry();
    rainGeo.setAttribute("position", new THREE.BufferAttribute(rainPositions, 3));
    const rainMat = new THREE.LineBasicMaterial({
      color: 0xcbe2f7,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    const rainLines = new THREE.LineSegments(rainGeo, rainMat);
    rainLines.name = "rain_layer";
    rainLines.frustumCulled = false;
    rainLines.visible = false;
    scene.add(rainLines);
    rainRef.current = rainLines;

    // --- 5. Ground & River Raindrop Splash Ripples ---
    const splashGeo = new THREE.RingGeometry(0.14, 0.24, 12);
    splashGeo.rotateX(-Math.PI / 2);
    const splashMat = new THREE.MeshBasicMaterial({
      color: 0xdbeafe,
      transparent: true,
      opacity: 0.45,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const splashInst = new THREE.InstancedMesh(splashGeo, splashMat, SPLASH_COUNT);
    splashInst.name = "rain_splashes";
    splashInst.frustumCulled = false;
    splashInst.visible = false;
    scene.add(splashInst);
    splashRef.current = splashInst;

    const sx = new Float32Array(SPLASH_COUNT);
    const sz = new Float32Array(SPLASH_COUNT);
    const sp = new Float32Array(SPLASH_COUNT);
    const ss = new Float32Array(SPLASH_COUNT);
    for (let i = 0; i < SPLASH_COUNT; i++) {
      sx[i] = (Math.random() - 0.5) * (TERRAIN_WIDTH - 4);
      sz[i] = (Math.random() - 0.5) * (TERRAIN_DEPTH - 4);
      sp[i] = Math.random();
      ss[i] = 1.6 + Math.random() * 1.4;
    }
    splashData.current = { x: sx, z: sz, phase: sp, speed: ss };

    return () => {
      scene.remove(dirLight);
      scene.remove(hemiLight);
      scene.remove(sunGroup);
      scene.remove(moonGroup);
      scene.remove(stars);
      scene.remove(cloudInst);
      scene.remove(rainLines);
      scene.remove(splashInst);
      sunCoreGeo.dispose();
      sunCoreMat.dispose();
      sunCoronaGeo.dispose();
      sunCoronaMat.dispose();
      sunOuterGeo.dispose();
      sunOuterMat.dispose();
      moonCoreGeo.dispose();
      moonCoreMat.dispose();
      moonHaloGeo.dispose();
      moonHaloMat.dispose();
      starGeo.dispose();
      starMat.dispose();
      puffGeo.dispose();
      cloudMat.dispose();
      rainGeo.dispose();
      rainMat.dispose();
      splashGeo.dispose();
      splashMat.dispose();
    };
  }, [scene]);

  useFrame((_state, delta) => {
    const dtFrame = Math.min(delta, 0.1);
    clockRef.current += dtFrame;
    let activeState = stateRef?.current ?? state;
    let simHour = simHourRender ?? activeState?.sim_hour;
    let sIntensityVal = stormIntensity ?? activeState?.storm_intensity;

    if (liveMode) {
      const store = useAppStore.getState();
      activeState = store.state;
      if (activeState) {
        sIntensityVal = activeState.storm_intensity;
        if (store.simRunning) {
          const dt = Math.max(0, (performance.now() - store.lastTickTime) / 1000);
          simHour = (activeState.sim_hour + (dt * store.simSpeed) / 60) % 24;
        } else {
          simHour = activeState.sim_hour;
        }
      }
    }

    if (!activeState || simHour === undefined || sIntensityVal === undefined) return;

    const sIntensity = clamp(sIntensityVal, 0, 1);
    const dl = daylight(simHour);
    const themeT = 1 - dl;
    const golden = goldenHourFactor(simHour);

    // Sky color: bright daylight blue <-> warm golden dawn/dusk <-> starry indigo night <-> overcast storm slate
    bgColorRef.current
      .lerpColors(DAY_SKY, NIGHT_SKY, themeT)
      .lerp(DAWN_DUSK_SKY, golden * 0.42 * (1 - 0.7 * sIntensity))
      .lerp(STORM_SKY, 0.78 * sIntensity);

    // Heatwave cue: warmer sky tint above 40 C ambient (contract ambient_c).
    const heat = clamp((activeState.ambient_c - 40) / 12, 0, 1);
    if (heat > 0) {
      bgColorRef.current.lerp(HEAT_SKY, heat * 0.34 * (1 - sIntensity));
    }

    // --- Real-Life Orbital Sun Arc (6:00 AM Sunrise -> 12:00 PM Noon -> 6:30 PM Sunset) ---
    const sunT = (simHour - 5.5) / 13.3; // 0..1 across daytime arc
    const sunElevAngle = clamp(sunT, 0, 1) * Math.PI;
    const sunX = -Math.cos(sunElevAngle) * (TERRAIN_HALF_W + 26);
    const sunY = Math.sin(sunElevAngle) * 48 - 2;
    const sunZ = -(TERRAIN_HALF_D + 8);
    const sunVisible = simHour >= 5.35 && simHour <= 18.95 && sunY > -3;

    if (sunGroupRef.current) {
      sunGroupRef.current.visible = sunVisible;
      sunGroupRef.current.position.set(sunX, Math.max(-2, sunY), sunZ);
      const sunVisibilityAlpha = clamp((sunY + 2) / 10, 0, 1) * (1 - 0.85 * sIntensity);
      if (sunCoreMatRef.current) sunCoreMatRef.current.opacity = sunVisibilityAlpha;
      if (sunCoronaMatRef.current) sunCoronaMatRef.current.opacity = 0.36 * sunVisibilityAlpha;
      if (sunOuterMatRef.current) sunOuterMatRef.current.opacity = 0.14 * sunVisibilityAlpha;
    }

    // --- Real-Life Night Moon Arc (6:30 PM -> 6:00 AM) + Stars ---
    const nightHour = simHour >= 18.0 ? simHour - 18.0 : simHour + 6.0; // 0..12
    const moonT = clamp(nightHour / 12.0, 0, 1);
    const moonAngle = moonT * Math.PI;
    const moonX = -Math.cos(moonAngle) * (TERRAIN_HALF_W + 22);
    const moonY = Math.sin(moonAngle) * 44;
    const moonZ = -(TERRAIN_HALF_D + 6);
    const moonVisible = themeT > 0.18 && moonY > 0;

    if (moonGroupRef.current) {
      moonGroupRef.current.visible = moonVisible;
      moonGroupRef.current.position.set(moonX, moonY, moonZ);
      const moonAlpha = clamp((themeT - 0.18) / 0.45, 0, 1) * (1 - 0.88 * sIntensity);
      if (moonCoreMatRef.current) moonCoreMatRef.current.opacity = 0.92 * moonAlpha;
      if (moonHaloMatRef.current) moonHaloMatRef.current.opacity = 0.2 * moonAlpha;
    }

    if (starsRef.current) {
      const starAlpha = clamp((themeT - 0.3) / 0.5, 0, 1) * (1 - 0.92 * sIntensity);
      starsRef.current.visible = starAlpha > 0.04;
      const starMat = starsRef.current.material as THREE.PointsMaterial;
      starMat.opacity = starAlpha * (0.75 + 0.15 * Math.sin(clockRef.current * 1.4));
    }

    // --- Directional + Hemisphere Lighting synced to real sun/moon ---
    if (dirLightRef.current) {
      const d = dirLightRef.current;
      d.color
        .lerpColors(DAY_DIR_HEX, NIGHT_DIR_HEX, themeT)
        .lerp(GOLDEN_DIR_HEX, golden * 0.5 * (1 - sIntensity));
      if (heat > 0) d.color.lerp(HEAT_DIR, heat * 0.3);
      d.intensity = (2.2 * (1 - themeT) + 0.95 * themeT) * (1 - 0.58 * sIntensity);

      if (dl >= 0.15 && sunVisible) {
        d.position.set(sunX * 0.65, Math.max(18, sunY * 0.85), 22);
      } else {
        d.position.set(moonX * 0.55, Math.max(20, moonY * 0.85), 22);
      }
    }

    if (hemiLightRef.current) {
      const h = hemiLightRef.current;
      h.color.lerpColors(DAY_HEMI_SKY, NIGHT_HEMI_SKY, themeT);
      h.groundColor.lerpColors(DAY_HEMI_GROUND, NIGHT_HEMI_GROUND, themeT);
      h.intensity = (1.0 * (1 - themeT) + 0.58 * themeT) * (1 - 0.35 * sIntensity);
    }

    const tier: StormQualityTier = getQualityTier();
    const tierCfg = QUALITY_TIER_CONFIG[tier];

    // --- Volumetric Puffy Clouds (bright fair-weather wisps in clear sky + thick storm overcast) ---
    const cloudInst = cloudRef.current;
    const clusters = cloudClusters.current;
    const cloudsEnabled = tierCfg.clouds && (liveMode || sIntensity > 0.05);
    if (cloudInst && clusters.length > 0) {
      cloudInst.visible = cloudsEnabled;
      if (cloudsEnabled) {
        const cloudMat = cloudInst.material as THREE.MeshStandardMaterial;
        const cloudOpacity = clamp(
          (0.45 * dl + 0.18) * (1 - sIntensity) + 0.84 * sIntensity,
          0.15,
          0.88,
        );
        cloudMat.opacity = cloudOpacity;

        _tmpCloudFair.lerpColors(FAIR_CLOUD_DAY, FAIR_CLOUD_NIGHT, themeT);
        _tmpCloudStorm.lerpColors(STORM_CLOUD_DAY, STORM_CLOUD_NIGHT, themeT);
        cloudMat.color.lerpColors(_tmpCloudFair, _tmpCloudStorm, clamp(sIntensity * 1.15, 0, 1));

        // Active clusters ramp smoothly from fair-weather count (5) to full overcast (14)
        const activeClouds = sIntensity < 0.08 ? 5 : Math.min(CLOUD_COUNT, Math.round(5 + 9 * sIntensity));
        const activePuffs = activeClouds * PUFFS_PER_CLOUD;
        cloudInst.count = activePuffs;

        const windBoost = 1 + 3.8 * sIntensity;
        let instIdx = 0;
        for (let c = 0; c < activeClouds; c++) {
          const cl = clusters[c];
          cl.x += cl.speed * windBoost * dtFrame;
          if (cl.x > SKY_HALF_W + 4) cl.x = -SKY_HALF_W - 4;
          const altitudeDrop = sIntensity * 2.8;
          const growth = cl.scale * (1 + 0.32 * sIntensity);

          for (let p = 0; p < PUFFS_PER_CLOUD; p++) {
            const [ox, oy, oz, sx, sy, sz] = cl.puffOffsets[p];
            _tmpPos.set(cl.x + ox * growth, cl.y - altitudeDrop + oy * growth, cl.z + oz * growth);
            _tmpScale.set(sx * growth, sy * growth, sz * growth);
            _tmpMatrix.compose(_tmpPos, _tmpQuat, _tmpScale);
            cloudInst.setMatrixAt(instIdx++, _tmpMatrix);
          }
        }
        cloudInst.instanceMatrix.needsUpdate = true;
      }
    }

    // --- Realistic Multi-Layer Wind-Slanted Rain ---
    const rainLines = rainRef.current;
    if (rainLines) {
      const maxDropsForView = liveMode ? MAX_RAIN_DROPS : tierCfg.rain;
      const qualityScale = tierCfg.rain / 250;
      const activeCount = Math.min(
        MAX_RAIN_DROPS,
        Math.round(maxDropsForView * sIntensity * qualityScale),
      );
      rainLines.visible = activeCount > 0 && sIntensity > 0.02;
      if (rainLines.visible) {
        rainLines.geometry.setDrawRange(0, activeCount * 2);
        const rainMat = rainLines.material as THREE.LineBasicMaterial;
        rainMat.opacity = clamp(0.28 + 0.52 * sIntensity, 0, 0.8);

        const positions = rainLines.geometry.attributes.position as THREE.BufferAttribute;
        const posArray = positions.array as Float32Array;
        const speeds = rainSpeeds.current;
        const lengths = rainLengths.current;
        const windLeanX = 0.22 + 0.36 * sIntensity;
        const windLeanZ = 0.08 + 0.1 * sIntensity;

        for (let i = 0; i < activeCount; i++) {
          const base = i * 6;
          const dy = speeds[i] * (0.85 + 0.45 * sIntensity) * dtFrame;
          const dx = windLeanX * dy;
          const dz = windLeanZ * dy;

          posArray[base] += dx;
          posArray[base + 1] -= dy;
          posArray[base + 2] += dz;
          posArray[base + 3] += dx;
          posArray[base + 4] -= dy;
          posArray[base + 5] += dz;

          if (posArray[base + 1] < -0.5) {
            const resetY = 30 + (i % 9);
            const rx = ((i * 37) % SKY_SPAN_W) - SKY_HALF_W + (Math.random() - 0.5) * 4;
            const rz = ((i * 53) % SKY_SPAN_D) - SKY_HALF_D + (Math.random() - 0.5) * 4;
            const len = lengths[i];
            posArray[base] = rx;
            posArray[base + 1] = resetY;
            posArray[base + 2] = rz;
            posArray[base + 3] = rx - windLeanX * len;
            posArray[base + 4] = resetY - len;
            posArray[base + 5] = rz - windLeanZ * len;
          }
        }
        positions.needsUpdate = true;
      }
    }

    // --- Expanding Raindrop Splash Ripples across Town & River ---
    const splashInst = splashRef.current;
    const sData = splashData.current;
    if (splashInst && sData) {
      const showSplashes = liveMode && sIntensity > 0.12 && tierCfg.rain > 0;
      splashInst.visible = showSplashes;
      if (showSplashes) {
        const activeSplashes = Math.min(SPLASH_COUNT, Math.round(SPLASH_COUNT * sIntensity));
        splashInst.count = activeSplashes;
        const splashMat = splashInst.material as THREE.MeshBasicMaterial;
        splashMat.opacity = clamp(0.45 * sIntensity, 0.1, 0.5);

        for (let i = 0; i < activeSplashes; i++) {
          sData.phase[i] += sData.speed[i] * dtFrame;
          if (sData.phase[i] >= 1) {
            sData.phase[i] = 0;
            sData.x[i] = (Math.random() - 0.5) * (TERRAIN_WIDTH - 4);
            sData.z[i] = (Math.random() - 0.5) * (TERRAIN_DEPTH - 4);
          }
          const ph = sData.phase[i];
          const sc = 0.25 + ph * 1.45;
          _tmpPos.set(sData.x[i], 0.16, sData.z[i]);
          _tmpScale.set(sc, 1, sc);
          _tmpMatrix.compose(_tmpPos, _tmpQuat, _tmpScale);
          splashInst.setMatrixAt(i, _tmpMatrix);
        }
        splashInst.instanceMatrix.needsUpdate = true;
      }
    }

    // --- Subtle Storm Lightning Flash ---
    if (tierCfg.lightning && sIntensity >= 0.6 && hemiLightRef.current) {
      const now = clockRef.current;
      if (now >= lightningRef.current.nextFlash) {
        lightningRef.current.activeUntil = now + 0.09;
        lightningRef.current.nextFlash = now + 3.5 + Math.random() * 5;
      }
      if (now < lightningRef.current.activeUntil) {
        hemiLightRef.current.intensity *= 1.85;
        bgColorRef.current.lerp(_tmpColor.setHex(0xcbe2ff), 0.32);
      }
    }
  });

  return null;
}
