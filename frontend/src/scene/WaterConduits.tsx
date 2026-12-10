/**
 * WaterConduits — Translucent glass-like water pipes & animated cyan flow pulses.
 *
 * Connects:
 *   13_water_pump_house -> 14_elevated_tank -> 07_hospital_tier1 & 09_homes_block
 *
 * Features:
 *   - MeshPhysicalMaterial outer glass conduits (transmission: 0.6, #38BDF8)
 *   - Inner glowing pulse stream + InstancedMesh spheres traveling along
 *     CatmullRomCurve3 routes in useFrame
 *   - Flow speed scales dynamically with simulated pump flow rate (L/min)
 */

import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import type { MicrogridState } from "@/models/contract";
import { useAppStore } from "@/state/store";
import {
  ASSET_POS,
  BRIDGE_SPAN_X,
  BRIDGE_Z,
  EXPANSION_PLOTS,
  ROADS,
} from "./townLayout";

interface WaterConduitsProps {
  state: MicrogridState | null;
  liveMode?: boolean;
  stateRef?: React.MutableRefObject<MicrogridState | null>;
  pipeMeshRef?: (mesh: THREE.Mesh | null) => void;
}

const PULSE_SPHERES_PER_CURVE = 7;

export function WaterConduits({
  state,
  liveMode = false,
  stateRef,
  pipeMeshRef,
}: WaterConduitsProps) {
  const { curves, glassGeo, coreGeo } = useMemo(() => {
    const pumpWeir = ASSET_POS.pumpWeir;
    const pumpHouse = ASSET_POS.pumpHouse;
    const tank = ASSET_POS.tank;
    const hospital = ASSET_POS.hospital;
    const homes = ASSET_POS.homes;
    const coldStorage = ASSET_POS.coldStorage;
    const school = ASSET_POS.school;
    const evHub = ASSET_POS.evHub;
    const neCtrl = EXPANSION_PLOTS[0].center;
    const westPark = EXPANSION_PLOTS[1].center;
    const seGreenhouse = EXPANSION_PLOTS[2].center;

    // Route 1: Pump House intake -> Elevated Tank riser
    const pumpToTank = new THREE.CatmullRomCurve3([
      new THREE.Vector3(pumpWeir[0], 0.14, pumpWeir[2]),
      new THREE.Vector3(pumpHouse[0], 0.24, pumpHouse[2]),
      new THREE.Vector3((pumpHouse[0] + tank[0]) / 2, 0.24, (pumpHouse[2] + tank[2]) / 2),
      new THREE.Vector3(tank[0], 0.35, tank[2]),
    ]);

    // Route 2: Elevated Tank -> Hospital -> EV Hub -> SE-03 Greenhouse & Nutrient Silos
    const tankToSouthLoop = new THREE.CatmullRomCurve3([
      new THREE.Vector3(tank[0], 0.32, tank[2]),
      new THREE.Vector3(ROADS.westX - 1.5, 0.18, tank[2] + 1.8),
      new THREE.Vector3(hospital[0] - 2.6, 0.22, hospital[2]),
      new THREE.Vector3(hospital[0] + 1.2, 0.18, ROADS.southZ - 2.5),
      new THREE.Vector3(evHub[0], 0.2, evHub[2] - 2.2),
      new THREE.Vector3(ROADS.eastX + 1.5, 0.18, ROADS.southZ + 2.6),
      new THREE.Vector3(seGreenhouse[0] + 2.6, 0.22, seGreenhouse[2] - 1.0),
    ]);

    // Route 3: Elevated Tank -> Residential Homes -> Cold Storage -> NE-02 Control Annex HVAC
    const tankToNorthLoop = new THREE.CatmullRomCurve3([
      new THREE.Vector3(tank[0], 0.32, tank[2]),
      new THREE.Vector3(ROADS.westX - 2.2, 0.18, tank[2] - 2.6),
      new THREE.Vector3(ROADS.westX + 1.8, 0.18, ROADS.midZ - 3.0),
      new THREE.Vector3(homes[0] - 4.2, 0.22, homes[2]),
      new THREE.Vector3(homes[0] + 4.4, 0.18, homes[2]),
      new THREE.Vector3(coldStorage[0] - 3.6, 0.22, coldStorage[2]),
      new THREE.Vector3(ROADS.eastX + 2.4, 0.18, ROADS.northZ - 2.2),
      new THREE.Vector3(neCtrl[0] - 1.2, 0.22, neCtrl[2] + 1.2),
    ]);

    // Route 4: Elevated Tank -> Mid Cross Ave -> School Campus
    const tankToSchool = new THREE.CatmullRomCurve3([
      new THREE.Vector3(tank[0], 0.32, tank[2]),
      new THREE.Vector3(ROADS.westX + 0.8, 0.18, ROADS.midZ + 2.3),
      new THREE.Vector3(ROADS.eastX + 1.2, 0.18, ROADS.midZ + 2.3),
      new THREE.Vector3(school[0] - 3.6, 0.22, school[2] - 1.2),
    ]);

    // Route 5: Pump House -> South Bridge Utility Shelf -> W-04 Park Bio-Retention Pond
    const pumpToWestPark = new THREE.CatmullRomCurve3([
      new THREE.Vector3(pumpHouse[0], 0.24, pumpHouse[2]),
      new THREE.Vector3(BRIDGE_SPAN_X[1] + 0.8, 0.18, BRIDGE_Z + 2.25),
      new THREE.Vector3(BRIDGE_SPAN_X[0] - 0.8, 0.22, BRIDGE_Z + 2.25),
      new THREE.Vector3(westPark[0] + 2.2, 0.18, BRIDGE_Z - 2.2),
      new THREE.Vector3(westPark[0] + 1.6, 0.2, westPark[2] + 0.1),
    ]);

    const cList = [
      pumpToTank,
      tankToSouthLoop,
      tankToNorthLoop,
      tankToSchool,
      pumpToWestPark,
    ];
    const outerParts = cList.map((c) => new THREE.TubeGeometry(c, 56, 0.12, 12, false));
    const innerParts = cList.map((c) => new THREE.TubeGeometry(c, 56, 0.055, 8, false));

    const mergeNonIndexed = (geos: THREE.BufferGeometry[]) => {
      const prepared = geos.map((g) => (g.index ? g.toNonIndexed() : g.clone()));
      let count = 0;
      for (const g of prepared) count += g.attributes.position.count;
      const pos = new Float32Array(count * 3);
      const norm = new Float32Array(count * 3);
      const uv = new Float32Array(count * 2);
      let off = 0;
      for (const g of prepared) {
        const p = g.attributes.position as THREE.BufferAttribute;
        const n = g.attributes.normal as THREE.BufferAttribute;
        const u = g.attributes.uv as THREE.BufferAttribute;
        pos.set(p.array as Float32Array, off * 3);
        norm.set(n.array as Float32Array, off * 3);
        uv.set(u.array as Float32Array, off * 2);
        off += p.count;
        g.dispose();
      }
      geos.forEach((g) => g.dispose());
      const out = new THREE.BufferGeometry();
      out.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      out.setAttribute("normal", new THREE.BufferAttribute(norm, 3));
      out.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
      out.computeBoundingSphere();
      return out;
    };

    return {
      curves: cList,
      glassGeo: mergeNonIndexed(outerParts),
      coreGeo: mergeNonIndexed(innerParts),
    };
  }, []);

  const glassMat = useMemo(
    () =>
      new THREE.MeshPhysicalMaterial({
        color: new THREE.Color("#38BDF8"),
        transmission: 0.6,
        thickness: 0.35,
        roughness: 0.14,
        metalness: 0.05,
        transparent: true,
        opacity: 0.58,
      }),
    [],
  );

  const flowShaderMat = useMemo(
    () =>
      new THREE.ShaderMaterial({
        transparent: true,
        uniforms: {
          uOffset: { value: 0 },
          uColor: { value: new THREE.Color("#38BDF8") },
          uOpacity: { value: 0.9 },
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
          uniform float uOpacity;
          varying vec2 vUv;
          void main() {
            float dash = sin((vUv.x * 16.0 - uOffset * 5.0) * 6.28318) * 0.5 + 0.5;
            float pulse = smoothstep(0.35, 0.95, dash);
            gl_FragColor = vec4(uColor * (0.85 + 0.65 * pulse), pulse * uOpacity);
          }
        `,
      }),
    [],
  );

  const pulseSphereGeo = useMemo(() => new THREE.SphereGeometry(0.085, 10, 8), []);
  const pulseSphereMat = useMemo(
    () =>
      new THREE.MeshStandardMaterial({
        color: new THREE.Color("#7DD3FC"),
        emissive: new THREE.Color("#00E5FF"),
        emissiveIntensity: 1.8,
        roughness: 0.2,
        toneMapped: false,
      }),
    [],
  );

  const totalPulses = curves.length * PULSE_SPHERES_PER_CURVE;
  const pulsesInstRef = useRef<THREE.InstancedMesh | null>(null);
  const offsetRef = useRef(0);
  const dummy = useMemo(() => new THREE.Object3D(), []);
  const tmpPt = useMemo(() => new THREE.Vector3(), []);

  useEffect(() => {
    return () => {
      glassGeo.dispose();
      coreGeo.dispose();
      glassMat.dispose();
      flowShaderMat.dispose();
      pulseSphereGeo.dispose();
      pulseSphereMat.dispose();
    };
  }, [glassGeo, coreGeo, glassMat, flowShaderMat, pulseSphereGeo, pulseSphereMat]);

  useFrame((_s, delta) => {
    const store = liveMode ? useAppStore.getState() : null;
    const activeState = store?.state ?? stateRef?.current ?? state;
    const running = liveMode ? (store?.simRunning ?? true) : true;
    const simSpeed = liveMode ? (store?.simSpeed ?? 12) : 6;

    const pumpPct = activeState?.pump_pct ?? 1.0;
    const restricted = Boolean(activeState?.intake_restricted);
    // Effective normalized flow proportional to L/min flow rate
    const effFlow = Math.max(0, Math.min(1, pumpPct * (restricted ? 0.5 : 1.0)));
    const speedScale = running ? 0.35 + (simSpeed / 12) * 0.45 : 0;
    offsetRef.current = (offsetRef.current + delta * effFlow * speedScale * 0.9) % 1000;

    flowShaderMat.uniforms.uOffset.value = offsetRef.current;
    flowShaderMat.uniforms.uOpacity.value = effFlow > 0.02 ? 0.92 : 0.14;
    flowShaderMat.uniforms.uColor.value.set(restricted ? "#FFB300" : "#38BDF8");

    pulseSphereMat.emissive.set(restricted ? "#FFB300" : "#00E5FF");
    pulseSphereMat.emissiveIntensity = effFlow > 0.02 ? 1.5 + 0.8 * effFlow : 0.15;

    const inst = pulsesInstRef.current;
    if (inst) {
      let idx = 0;
      for (let ci = 0; ci < curves.length; ci++) {
        const curve = curves[ci];
        for (let pi = 0; pi < PULSE_SPHERES_PER_CURVE; pi++) {
          const u = ((pi / PULSE_SPHERES_PER_CURVE) + offsetRef.current * 0.35) % 1;
          curve.getPointAt(u, tmpPt);
          dummy.position.copy(tmpPt);
          const sc = effFlow > 0.02 ? 0.85 + 0.3 * effFlow : 0.01;
          dummy.scale.setScalar(sc);
          dummy.updateMatrix();
          inst.setMatrixAt(idx++, dummy.matrix);
        }
      }
      inst.instanceMatrix.needsUpdate = true;
    }
  });

  return (
    <group name="water_conduits_system">
      {/* Glass outer pipes */}
      <mesh
        name="water_pipes"
        geometry={glassGeo}
        material={glassMat}
        ref={(m) => {
          if (pipeMeshRef) pipeMeshRef(m);
        }}
      />
      {/* Inner scrolling cyan pulse core */}
      <mesh
        name="water_pipes_flow_core"
        geometry={coreGeo}
        material={flowShaderMat}
      />
      {/* Moving droplet pulses scaled dynamically with pump flow */}
      <instancedMesh
        ref={pulsesInstRef}
        name="water_flow_pulses"
        args={[pulseSphereGeo, pulseSphereMat, totalPulses]}
      />
    </group>
  );
}

