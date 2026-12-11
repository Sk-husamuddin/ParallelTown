/**
 * AgentNodes — 5 floating 3D holographic AI agent entities hovering above zones.
 *
 * Each agent mesh includes:
 *   - Geometric crystal core (octahedron / icosahedron)
 *   - Two orthogonal counter-rotating thin holographic torus rings
 *   - Vertical translucent light-beam tether pointing down to the supervised asset
 *   - Gentle sine-wave vertical bobbing animation in useFrame
 *
 * Interactive in liveMode:
 *   - Hover: 1.2x scale, brighter emissive, pointer cursor, <Html> status/decision card
 *   - Click: focuses camera on zone and filters the right-hand Agent Message Feed
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useFrame } from "@react-three/fiber";
import { Html } from "@react-three/drei";
import * as THREE from "three";
import type { MicrogridState } from "@/models/contract";
import { useAppStore } from "@/state/store";
import { ASSET_POS, type AgentZoneId } from "./townLayout";

export interface AgentNodeSpec {
  id: AgentZoneId;
  name: string;
  role: string;
  focusPresetId: string;
  color: string;
  position: [number, number, number];
  assetTopY: number;
  hoverY: number;
  geometryType: "octahedron" | "icosahedron";
  keywords: string[];
}

export const AGENT_NODES: AgentNodeSpec[] = [
  {
    id: "grid",
    name: "Grid / Substation Agent",
    role: "Thermal & feeder guard",
    focusPresetId: "substation",
    color: "#00E5FF",
    position: [ASSET_POS.substation[0], 0, ASSET_POS.substation[2]],
    assetTopY: 2.8,
    hoverY: 6.7,
    geometryType: "octahedron",
    keywords: ["transformer", "hot-spot", "hotspot", "line", "feeder", "substation", "import", "outage", "blackout"],
  },
  {
    id: "storage",
    name: "Solar / BESS Storage Agent",
    role: "Dispatch & state-of-charge",
    focusPresetId: "bess",
    color: "#FFB300",
    position: [(ASSET_POS.solar[0] + ASSET_POS.bess[0]) / 2, 0, ASSET_POS.bess[2]],
    assetTopY: 2.3,
    hoverY: 6.4,
    geometryType: "icosahedron",
    keywords: ["bess", "battery", "solar", "charge", "discharge", "kwh"],
  },
  {
    id: "hospital",
    name: "Hospital Critical Load Agent",
    role: "Tier-1 protected supply",
    focusPresetId: "hospital",
    color: "#00E676",
    position: [ASSET_POS.hospital[0], 0, ASSET_POS.hospital[2]],
    assetTopY: 4.5,
    hoverY: 7.4,
    geometryType: "octahedron",
    keywords: ["hospital", "tier 1", "tier-1", "generator", "telecom", "clinic"],
  },
  {
    id: "community",
    name: "EV & Community Demand Agent",
    role: "Tier-2/3 load shaping",
    focusPresetId: "ev",
    color: "#B388FF",
    position: [ASSET_POS.evHub[0], 0, ASSET_POS.evHub[2]],
    assetTopY: 2.9,
    hoverY: 6.9,
    geometryType: "icosahedron",
    keywords: ["ev", "homes", "school", "cold", "curtail", "throttle", "demand", "heatwave"],
  },
  {
    id: "hydro",
    name: "Hydro / Water Pump Agent",
    role: "Intake & tank reserve",
    focusPresetId: "tank",
    color: "#40C4FF",
    position: [ASSET_POS.pumpHouse[0], 0, ASSET_POS.pumpHouse[2]],
    assetTopY: 3.1,
    hoverY: 7.0,
    geometryType: "octahedron",
    keywords: ["water", "tank", "pump", "river", "storm", "intake"],
  },
];

function summarizeAgentTelemetry(
  id: AgentZoneId,
  state: MicrogridState | null,
): { status: string; metric: string; alert: boolean } {
  if (!state) {
    return { status: "Standby", metric: "Awaiting telemetry", alert: false };
  }
  switch (id) {
    case "grid": {
      const alert = state.hotspot_c > 105 || state.line_b_pu > 1 || state.line_c_pu > 1 || state.outage_active;
      return {
        status: state.outage_active ? "Islanded Backup" : alert ? "Thermal / Line Watch" : "Nominal",
        metric: `Temp ${state.hotspot_c.toFixed(1)} °C · Line B ${(state.line_b_pu * 100).toFixed(0)}% (${state.line_b_pu.toFixed(2)} pu)`,
        alert,
      };
    }
    case "storage": {
      const alert = state.bess_soc < 0.25;
      const mode =
        state.bess_kw > 5
          ? `Discharging ${state.bess_kw.toFixed(0)} kW`
          : state.bess_kw < -5
          ? `Charging ${Math.abs(state.bess_kw).toFixed(0)} kW`
          : "Idle hold";
      return {
        status: alert ? "Low SoC" : mode,
        metric: `SoC ${(state.bess_soc * 100).toFixed(0)}% · Solar ${state.solar_kw.toFixed(0)} kW`,
        alert,
      };
    }
    case "hospital":
      return {
        status: state.outage_active ? "Backup Generator Active" : "Tier-1 Protected",
        metric: `Critical ${(state.hospital_kw + state.clinic_telecom_kw).toFixed(0)} kW (0% shed)`,
        alert: state.outage_active && state.gen_fuel_hours < 2,
      };
    case "community": {
      const curtailed = state.ev_throttle_pct > 0 || state.homes_curtail_pct > 0 || state.school_curtail_pct > 0 || state.cold_storage_curtailed;
      return {
        status: curtailed ? "Demand Shaping Active" : "Full Service",
        metric: `EV ${Math.round(state.ev_throttle_pct * 100)}% throttle · Homes ${Math.round(state.homes_curtail_pct * 100)}%`,
        alert: false,
      };
    }
    case "hydro": {
      const alert = state.tank_m < state.tank_min_m || state.intake_restricted;
      return {
        status: state.intake_restricted ? "Intake Restricted" : state.pump_pct < 0.05 ? "Pump Paused" : "Pumping Normal",
        metric: `Tank ${state.tank_m.toFixed(2)} m · Pump ${Math.round(state.pump_pct * 100)}%`,
        alert,
      };
    }
  }
}

interface SingleAgentProps {
  spec: AgentNodeSpec;
  phase: number;
  liveMode: boolean;
  state: MicrogridState | null;
}

function SingleAgentNode({ spec, phase, liveMode, state }: SingleAgentProps) {
  const [hovered, setHovered] = useState(false);
  const bobGroupRef = useRef<THREE.Group | null>(null);
  const coreRef = useRef<THREE.Mesh | null>(null);
  const ringARef = useRef<THREE.Mesh | null>(null);
  const ringBRef = useRef<THREE.Mesh | null>(null);

  const selectedFilter = useAppStore((s) => (liveMode ? s.selectedAgentFilter : null));
  const isSelected = selectedFilter === spec.id;

  const { coreGeo, ringAGeo, ringBGeo, beamGeo } = useMemo(() => {
    const cg =
      spec.geometryType === "octahedron"
        ? new THREE.OctahedronGeometry(0.66, 0)
        : new THREE.IcosahedronGeometry(0.64, 0);
    const ra = new THREE.TorusGeometry(1.06, 0.045, 10, 42);
    const rb = new THREE.TorusGeometry(1.32, 0.032, 8, 42);
    const beamH = Math.max(1.5, spec.hoverY - spec.assetTopY);
    const bg = new THREE.CylinderGeometry(0.05, 0.34, beamH, 16, 1, true);
    bg.translate(0, -beamH / 2, 0);
    return { coreGeo: cg, ringAGeo: ra, ringBGeo: rb, beamGeo: bg };
  }, [spec.geometryType, spec.hoverY, spec.assetTopY]);

  const { coreMat, ringMat, beamMat } = useMemo(() => {
    const col = new THREE.Color(spec.color);
    return {
      coreMat: new THREE.MeshStandardMaterial({
        color: col,
        emissive: col,
        emissiveIntensity: 1.35,
        roughness: 0.2,
        metalness: 0.65,
        toneMapped: false,
      }),
      ringMat: new THREE.MeshStandardMaterial({
        color: col,
        emissive: col,
        emissiveIntensity: 1.55,
        roughness: 0.25,
        metalness: 0.3,
        transparent: true,
        opacity: 0.9,
        toneMapped: false,
      }),
      beamMat: new THREE.MeshBasicMaterial({
        color: col,
        transparent: true,
        opacity: 0.22,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    };
  }, [spec.color]);

  useEffect(() => {
    return () => {
      coreGeo.dispose();
      ringAGeo.dispose();
      ringBGeo.dispose();
      beamGeo.dispose();
      coreMat.dispose();
      ringMat.dispose();
      beamMat.dispose();
    };
  }, [coreGeo, ringAGeo, ringBGeo, beamGeo, coreMat, ringMat, beamMat]);

  useEffect(() => {
    if (!hovered) return;
    document.body.style.cursor = "pointer";
    return () => {
      document.body.style.cursor = "auto";
    };
  }, [hovered]);

  const clockRef = useRef(phase);
  useFrame((_s, delta) => {
    clockRef.current += delta;
    const t = clockRef.current;

    if (bobGroupRef.current) {
      bobGroupRef.current.position.y = spec.hoverY + Math.sin(t * 1.9 + phase) * 0.28;
      const targetScale = hovered || isSelected ? 1.2 : 1.0;
      const cur = bobGroupRef.current.scale.x;
      const next = cur + (targetScale - cur) * Math.min(1, delta * 10);
      bobGroupRef.current.scale.setScalar(next);
    }
    if (coreRef.current) {
      coreRef.current.rotation.y += delta * 0.9;
    }
    if (ringARef.current) {
      ringARef.current.rotation.z += delta * 1.45;
      ringARef.current.rotation.x = 0.68;
    }
    if (ringBRef.current) {
      ringBRef.current.rotation.z -= delta * 1.1;
      ringBRef.current.rotation.y = 0.92;
      ringBRef.current.rotation.x = -0.52;
    }

    const activeBoost = hovered || isSelected ? 2.6 : 1.5;
    ringMat.emissiveIntensity = activeBoost;
    coreMat.emissiveIntensity = hovered || isSelected ? 2.0 : 1.3;
    beamMat.opacity = hovered || isSelected ? 0.36 : 0.2;
  });

  const liveState = liveMode ? (useAppStore.getState().state ?? state) : state;
  const info = summarizeAgentTelemetry(spec.id, liveState);
  const latestDecision = liveMode
    ? useAppStore
        .getState()
        .agentMessages.slice()
        .reverse()
        .find((m) =>
          spec.keywords.some((kw) => m.text.toLowerCase().includes(kw)),
        )?.text
    : undefined;

  return (
    <group
      name={`agent_node_${spec.id}`}
      position={[spec.position[0], 0, spec.position[2]]}
    >
      {/* Vertical translucent light-beam tether down to supervised asset */}
      <mesh
        position={[0, spec.hoverY - 0.1, 0]}
        geometry={beamGeo}
        material={beamMat}
      />

      <group
        ref={bobGroupRef}
        position={[0, spec.hoverY, 0]}
        onPointerOver={
          liveMode
            ? (e) => {
                e.stopPropagation();
                setHovered(true);
              }
            : undefined
        }
        onPointerOut={
          liveMode
            ? (e) => {
                e.stopPropagation();
                setHovered(false);
              }
            : undefined
        }
        onClick={
          liveMode
            ? (e) => {
                e.stopPropagation();
                const st = useAppStore.getState();
                st.requestCameraFocus(spec.focusPresetId);
                st.setSelectedAgentFilter(
                  st.selectedAgentFilter === spec.id ? null : spec.id,
                );
              }
            : undefined
        }
      >
        {/* Invisible slightly larger hit sphere for effortless hover/click (keep visible=true so Three.js Raycaster intersects it) */}
        {liveMode && (
          <mesh>
            <sphereGeometry args={[1.55, 10, 8]} />
            <meshBasicMaterial transparent opacity={0} depthWrite={false} />
          </mesh>
        )}

        <mesh ref={coreRef} geometry={coreGeo} material={coreMat} />
        <mesh ref={ringARef} geometry={ringAGeo} material={ringMat} />
        <mesh ref={ringBRef} geometry={ringBGeo} material={ringMat} />

        {liveMode && (hovered || isSelected) && (
          <Html
            position={[0, 1.9, 0]}
            center
            style={{ pointerEvents: "none" }}
          >
            <div className="min-w-[210px] max-w-[260px] rounded border border-[#2A2A2A] bg-[#0A0A0A]/95 px-2.5 py-2 shadow-xl backdrop-blur-sm">
              <div className="flex items-center justify-between gap-2 mb-1">
                <span className="text-[11px] font-semibold text-white whitespace-nowrap">
                  {spec.name}
                </span>
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{ backgroundColor: spec.color }}
                />
              </div>
              <div className="text-[10px] font-mono text-[#38BDF8] mb-0.5">
                {info.status}
              </div>
              <div className="text-[10px] font-mono text-[#CBD5E1]">
                {info.metric}
              </div>
              <div className="mt-1 pt-1 border-t border-[#1E293B] text-[9px] text-[#94A3B8] leading-snug">
                {latestDecision
                  ? latestDecision.slice(0, 95)
                  : `Monitoring ${spec.role} · Click to focus & filter feed`}
              </div>
            </div>
          </Html>
        )}
      </group>
    </group>
  );
}

interface AgentNodesProps {
  liveMode?: boolean;
  state: MicrogridState | null;
}

export function AgentNodes({ liveMode = false, state }: AgentNodesProps) {
  return (
    <group name="ai_agent_nodes">
      {AGENT_NODES.map((spec, idx) => (
        <SingleAgentNode
          key={spec.id}
          spec={spec}
          phase={idx * 1.25}
          liveMode={liveMode}
          state={state}
        />
      ))}
    </group>
  );
}

