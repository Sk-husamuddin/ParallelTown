/**
 * RiverWater — Animated flowing river channel for 01_terrain_slab.
 *
 * Subdivided river ribbon mesh following riverCenterX(z) with custom GLSL shader:
 *   - Deep-to-shallow teal/cyan gradient (#0E4D64 center -> #2998B8 banks)
 *   - Two overlapping directional downstream ripple layers scrolling by simSpeed (1x-24x)
 *   - Specular sunlight glints, whitewater shoreline foam streaks, and circular
 *     wake rings around 13_water_pump_house intake gates & road bridge piers
 *   - Smoothly blends toward silty floodwater when storm_intensity or intake_restricted rises
 */

import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import type { MicrogridState } from "@/models/contract";
import { useAppStore } from "@/state/store";
import {
  ASSET_POS,
  BRIDGE_CENTER_X,
  BRIDGE_Z,
  RIVER_HALF_W,
  TERRAIN_DEPTH,
  TERRAIN_HALF_D,
  riverCenterX,
} from "./townLayout";

interface RiverWaterProps {
  state: MicrogridState | null;
  liveMode?: boolean;
  stateRef?: React.MutableRefObject<MicrogridState | null>;
  meshRef?: (mesh: THREE.Mesh | null) => void;
}

const RIVER_VERTEX_SHADER = `
  uniform float uTime;
  uniform float uStormIntensity;
  varying vec2 vUv;
  varying vec3 vWorldPos;

  void main() {
    vUv = uv;
    vec3 p = position;
    // Subtle multi-wave surface undulation scaled by storm intensity
    float w1 = sin(uv.y * 42.0 - uTime * 2.2 + uv.x * 6.0);
    float w2 = cos(uv.y * 27.0 - uTime * 1.5 - uv.x * 8.0);
    float amp = 0.022 + 0.035 * uStormIntensity;
    p.y += (w1 + 0.6 * w2) * amp;

    vec4 worldPos = modelMatrix * vec4(p, 1.0);
    vWorldPos = worldPos.xyz;
    gl_Position = projectionMatrix * viewMatrix * worldPos;
  }
`;

const RIVER_FRAGMENT_SHADER = `
  uniform float uTime;
  uniform float uFlowSpeed;
  uniform float uStormIntensity;
  uniform float uIntakeRestricted;
  uniform float uPumpPct;
  uniform vec2 uIntakePos;
  uniform vec2 uBridgePierA;
  uniform vec2 uBridgePierB;

  varying vec2 vUv;
  varying vec3 vWorldPos;

  float wakeRing(vec2 p, vec2 center, float t, float radius, float freq) {
    float d = length(p - center);
    float mask = exp(-d * 0.55) * smoothstep(radius, 0.05, d);
    float ring = sin(d * freq - t * 4.5);
    return max(0.0, ring) * mask;
  }

  void main() {
    // 0 at left bank, 0.5 deep center, 1 right bank
    float edgeDist = abs(vUv.x - 0.5) * 2.0; // 0 center .. 1 banks
    vec3 deepTeal = vec3(0.0549, 0.3020, 0.3922);     // #0e4d64
    vec3 shallowCyan = vec3(0.1608, 0.5961, 0.7216);  // #2998b8
    vec3 turbidSilt = vec3(0.5529, 0.4314, 0.3882);   // #8d6e63

    vec3 baseWater = mix(deepTeal, shallowCyan, pow(edgeDist, 1.25));
    float turbidMix = max(uIntakeRestricted, smoothstep(0.4, 0.85, uStormIntensity));
    baseWater = mix(baseWater, turbidSilt, turbidMix * 0.72);

    // Two overlapping directional sine-wave ripple layers scrolling downstream (+vUv.y)
    float flowPhase = uTime * uFlowSpeed;
    float r1 = sin(vUv.y * 58.0 - flowPhase * 2.6 + sin(vUv.x * 11.0) * 1.4);
    float r2 = sin(vUv.y * 84.0 - flowPhase * 3.9 - vUv.x * 9.5);
    float ripples = 0.5 + 0.25 * r1 + 0.25 * r2;

    // Specular sunlight shimmer
    float spec = pow(clamp(ripples, 0.0, 1.0), 6.0) * (0.48 - 0.25 * uStormIntensity);
    vec3 color = baseWater + vec3(0.24, 0.42, 0.52) * spec;

    // Animated whitewater foam streaks along shoreline & riffles
    float bankFoamBand = smoothstep(0.68, 0.96, edgeDist);
    float foamNoise = sin(vUv.y * 65.0 - flowPhase * 3.1 + vUv.x * 18.0)
                    * cos(vUv.y * 37.0 - flowPhase * 2.0 - vUv.x * 12.0);
    float shorelineFoam = bankFoamBand * smoothstep(0.15, 0.72, foamNoise * 0.5 + 0.5);

    // Circular wake rings around 13_water_pump_house intake & bridge piers
    vec2 xz = vWorldPos.xz;
    float intakeWake = wakeRing(xz, uIntakePos, uTime * max(0.35, uFlowSpeed), 3.4, 7.5)
                     * (0.35 + 0.65 * uPumpPct);
    float pierWake = wakeRing(xz, uBridgePierA, uTime * max(0.35, uFlowSpeed), 2.5, 9.0)
                   + wakeRing(xz, uBridgePierB, uTime * max(0.35, uFlowSpeed), 2.5, 9.0);

    // Downstream wake streaks trailing bridge piers
    float wakeRibbon = (shorelineFoam * 0.55) + (intakeWake * 0.85) + (pierWake * 0.65);
    vec3 foamColor = vec3(0.88, 0.97, 1.0);
    color = mix(color, foamColor, clamp(wakeRibbon, 0.0, 0.85));

    float alpha = mix(0.88, 0.78, edgeDist * 0.4) + clamp(wakeRibbon * 0.15, 0.0, 0.12);
    gl_FragColor = vec4(color, clamp(alpha, 0.72, 0.96));
  }
`;

export function createRiverGeometry(): THREE.BufferGeometry {
  const zSegs = 80;
  const wCols = 8;
  const verts: number[] = [];
  const uvs: number[] = [];

  for (let iz = 0; iz < zSegs; iz++) {
    const z0 = -TERRAIN_HALF_D + (TERRAIN_DEPTH * iz) / zSegs;
    const z1 = -TERRAIN_HALF_D + (TERRAIN_DEPTH * (iz + 1)) / zSegs;
    for (let ix = 0; ix < wCols; ix++) {
      const f0 = ix / wCols;
      const f1 = (ix + 1) / wCols;
      const x00 = riverCenterX(z0) + THREE.MathUtils.lerp(-RIVER_HALF_W, RIVER_HALF_W, f0);
      const x10 = riverCenterX(z0) + THREE.MathUtils.lerp(-RIVER_HALF_W, RIVER_HALF_W, f1);
      const x01 = riverCenterX(z1) + THREE.MathUtils.lerp(-RIVER_HALF_W, RIVER_HALF_W, f0);
      const x11 = riverCenterX(z1) + THREE.MathUtils.lerp(-RIVER_HALF_W, RIVER_HALF_W, f1);

      verts.push(
        x00, 0, z0, x01, 0, z1, x11, 0, z1,
        x00, 0, z0, x11, 0, z1, x10, 0, z0,
      );
      uvs.push(
        f0, iz / zSegs, f0, (iz + 1) / zSegs, f1, (iz + 1) / zSegs,
        f0, iz / zSegs, f1, (iz + 1) / zSegs, f1, iz / zSegs,
      );
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(verts, 3));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geo.computeVertexNormals();
  return geo;
}

export function RiverWater({
  state,
  liveMode = false,
  stateRef,
  meshRef,
}: RiverWaterProps) {
  const geometry = useMemo(() => createRiverGeometry(), []);
  const timeRef = useRef(0);

  const material = useMemo(() => {
    return new THREE.ShaderMaterial({
      vertexShader: RIVER_VERTEX_SHADER,
      fragmentShader: RIVER_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      uniforms: {
        uTime: { value: 0 },
        uFlowSpeed: { value: 1.0 },
        uStormIntensity: { value: state?.storm_intensity ?? 0 },
        uIntakeRestricted: { value: state?.intake_restricted ? 1.0 : 0.0 },
        uPumpPct: { value: state?.pump_pct ?? 1.0 },
        uIntakePos: {
          value: new THREE.Vector2(
            ASSET_POS.pumpWeir[0] - 0.4,
            ASSET_POS.pumpWeir[2],
          ),
        },
        uBridgePierA: {
          value: new THREE.Vector2(BRIDGE_CENTER_X - 1.35, BRIDGE_Z),
        },
        uBridgePierB: {
          value: new THREE.Vector2(BRIDGE_CENTER_X + 1.35, BRIDGE_Z),
        },
      },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    return () => {
      geometry.dispose();
      material.dispose();
    };
  }, [geometry, material]);

  useFrame((_s, delta) => {
    const store = liveMode ? useAppStore.getState() : null;
    const activeState = store?.state ?? stateRef?.current ?? state;
    const running = liveMode ? (store?.simRunning ?? true) : true;
    const speed = liveMode ? (store?.simSpeed ?? 1) : 6;

    // Flow speed scales smoothly from 1x..24x, and freezes cleanly when paused
    const speedFactor = running
      ? Math.max(0.45, Math.min(4.0, 0.5 + speed * 0.14))
      : 0.0;
    const storm = activeState?.storm_intensity ?? 0;

    timeRef.current += delta * speedFactor * (1.0 + 0.65 * storm);
    material.uniforms.uTime.value = timeRef.current;
    material.uniforms.uFlowSpeed.value = 1.0 + 0.45 * storm;
    material.uniforms.uStormIntensity.value = storm;
    material.uniforms.uIntakeRestricted.value = activeState?.intake_restricted ? 1.0 : 0.0;
    material.uniforms.uPumpPct.value = activeState?.pump_pct ?? 1.0;
  });

  return (
    <mesh
      name="river_channel"
      geometry={geometry}
      material={material}
      position={[0, -0.22, 0]}
      ref={(m) => {
        if (meshRef) meshRef(m);
      }}
    />
  );
}

