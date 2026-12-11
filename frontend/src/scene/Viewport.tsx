import { Component, memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import * as THREE from "three";
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import type { MicrogridState, CandidatePlan } from "@/models/contract";
import { Assets } from "./Assets";
import { SkyAndWeather } from "./SkyAndWeather";
import {
  ASSET_FOCUS_PRESETS,
  computeTownCameraPose,
  DEFAULT_FOV_DEG,
} from "./cameraPresets";

export interface FocusCommand {
  presetId: string;
  nonce: number;
}

interface ViewportProps {
  index: number; // 0..7
  tileId: string;
  state: MicrogridState | null;
  selected: boolean;
  isVetoed: boolean;
  verdict?: string;
  tile?: CandidatePlan;
  worstCaseHotspot?: number;
  simHourRender?: number;
  tileWidth?: number;
  tileHeight?: number;
  onSelect?: () => void;
  /** When true, Assets & SkyAndWeather read live ticks directly in useFrame (0 React re-renders per tick). */
  liveMode?: boolean;
  /** External camera focus/reset command (increment nonce to trigger smooth transition). */
  focusCommand?: FocusCommand | null;
}

const VETO_FLASH_MS = 600;
const GL_CONFIG = {
  preserveDrawingBuffer: true,
  antialias: true,
  powerPreference: "high-performance" as const,
};

declare global {
  interface Window {
    __AEGIS_RENDER_STATS__?: {
      canvasRenders: number;
      cameraMountSetups: number;
      cameraResets: number;
    };
  }
}

function bumpStat(key: "canvasRenders" | "cameraMountSetups" | "cameraResets"): void {
  if (typeof window === "undefined") return;
  if (!window.__AEGIS_RENDER_STATS__) {
    window.__AEGIS_RENDER_STATS__ = {
      canvasRenders: 0,
      cameraMountSetups: 0,
      cameraResets: 0,
    };
  }
  window.__AEGIS_RENDER_STATS__[key] += 1;
}

interface CameraRigProps {
  focusCommandRef: React.MutableRefObject<FocusCommand | null>;
}

const CameraRig = memo(function CameraRig({ focusCommandRef }: CameraRigProps) {
  const { camera, size } = useThree();
  const controlsRef = useRef<OrbitControlsImpl | null>(null);
  const initializedRef = useRef(false);
  const lastHandledNonceRef = useRef<number>(-1);

  const animRef = useRef<{
    active: boolean;
    destPos: THREE.Vector3;
    destTarget: THREE.Vector3;
  }>({
    active: false,
    destPos: new THREE.Vector3(),
    destTarget: new THREE.Vector3(),
  });

  // Initial pose ONLY once on mount — never reset on state ticks or resizes.
  useEffect(() => {
    if (initializedRef.current) return;
    initializedRef.current = true;
    bumpStat("cameraMountSetups");

    const aspect = size.height > 0 ? size.width / size.height : 1.33;
    const pose = computeTownCameraPose(aspect, DEFAULT_FOV_DEG);
    camera.position.set(pose.position[0], pose.position[1], pose.position[2]);
    if (camera instanceof THREE.PerspectiveCamera) {
      camera.fov = DEFAULT_FOV_DEG;
      camera.aspect = aspect;
      camera.updateProjectionMatrix();
    }
    if (controlsRef.current) {
      controlsRef.current.target.set(
        pose.target[0],
        pose.target[1],
        pose.target[2],
      );
      controlsRef.current.update();
    } else {
      camera.lookAt(pose.target[0], pose.target[1], pose.target[2]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Update aspect ratio on resize without resetting position or target
  useEffect(() => {
    if (camera instanceof THREE.PerspectiveCamera && size.height > 0) {
      camera.aspect = size.width / size.height;
      camera.updateProjectionMatrix();
    }
  }, [camera, size.width, size.height]);

  // Cancel scripted focus animation immediately if user drags/zooms
  useEffect(() => {
    const ctrl = controlsRef.current;
    if (!ctrl) return;
    const stopAnim = () => {
      animRef.current.active = false;
    };
    ctrl.addEventListener("start", stopAnim);
    return () => {
      ctrl.removeEventListener("start", stopAnim);
    };
  }, []);

  useFrame((_s, delta) => {
    const cmd = focusCommandRef.current;
    if (cmd && cmd.nonce !== lastHandledNonceRef.current) {
      lastHandledNonceRef.current = cmd.nonce;
      const preset =
        ASSET_FOCUS_PRESETS.find((p) => p.id === cmd.presetId) ??
        ASSET_FOCUS_PRESETS[0];
      if (preset.id === "town" || !preset.offset) {
        const aspect = size.height > 0 ? size.width / size.height : 1.33;
        const pose = computeTownCameraPose(aspect, DEFAULT_FOV_DEG);
        animRef.current.destPos.set(...pose.position);
        animRef.current.destTarget.set(...pose.target);
        bumpStat("cameraResets");
      } else {
        const [tx, ty, tz] = preset.target;
        const [ox, oy, oz] = preset.offset;
        animRef.current.destTarget.set(tx, ty, tz);
        animRef.current.destPos.set(tx + ox, ty + oy, tz + oz);
      }
      animRef.current.active = true;
    }

    if (animRef.current.active && controlsRef.current) {
      const t = 1 - Math.exp(-6.0 * Math.min(delta, 0.1));
      camera.position.lerp(animRef.current.destPos, t);
      controlsRef.current.target.lerp(animRef.current.destTarget, t);
      controlsRef.current.update();
      if (
        camera.position.distanceTo(animRef.current.destPos) < 0.08 &&
        controlsRef.current.target.distanceTo(animRef.current.destTarget) < 0.05
      ) {
        camera.position.copy(animRef.current.destPos);
        controlsRef.current.target.copy(animRef.current.destTarget);
        controlsRef.current.update();
        animRef.current.active = false;
      }
    }
  });

  return (
    <OrbitControls
      ref={controlsRef}
      makeDefault
      enableRotate={true}
      enableZoom={true}
      enablePan={true}
      enableDamping={true}
      dampingFactor={0.08}
      rotateSpeed={0.75}
      zoomSpeed={0.9}
      panSpeed={0.75}
      minPolarAngle={0.15}
      maxPolarAngle={Math.PI / 2 - 0.06}
      minDistance={12}
      maxDistance={260}
    />
  );
});

interface SceneCanvasProps {
  liveMode: boolean;
  stateRef: React.MutableRefObject<MicrogridState | null>;
  worstCaseHotspotRef: React.MutableRefObject<number | undefined>;
  focusCommandRef: React.MutableRefObject<FocusCommand | null>;
  initialState: MicrogridState | null;
  initialSimHour?: number;
  initialAspect: number;
}

class CanvasErrorBoundary extends Component<
  { children: ReactNode },
  { hasError: boolean }
> {
  state = { hasError: false };
  static getDerivedStateFromError() {
    return { hasError: true };
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="absolute inset-0 flex items-center justify-center text-[10px] font-mono text-[#64748B] bg-[#02050A]">
          3D preview unavailable
        </div>
      );
    }
    return this.props.children;
  }
}

const SceneCanvas = memo(function SceneCanvas({
  liveMode,
  stateRef,
  worstCaseHotspotRef,
  focusCommandRef,
  initialState,
  initialSimHour,
  initialAspect,
}: SceneCanvasProps) {
  if (liveMode) {
    bumpStat("canvasRenders");
  }

  const glRef = useRef<THREE.WebGLRenderer | null>(null);
  useEffect(() => {
    return () => {
      const gl = glRef.current;
      if (gl) {
        try {
          const ctx = gl.getContext();
          gl.dispose();
          ctx?.getExtension("WEBGL_lose_context")?.loseContext();
        } catch {
          // ignore cleanup on already-lost WebGL contexts
        }
        glRef.current = null;
      }
    };
  }, []);

  const camera = useMemo(() => {
    const cam = new THREE.PerspectiveCamera(
      DEFAULT_FOV_DEG,
      initialAspect,
      0.5,
      600,
    );
    const pose = computeTownCameraPose(initialAspect, DEFAULT_FOV_DEG);
    cam.position.set(pose.position[0], pose.position[1], pose.position[2]);
    cam.lookAt(pose.target[0], pose.target[1], pose.target[2]);
    return cam;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <CanvasErrorBoundary>
      <Canvas
        camera={camera}
        gl={GL_CONFIG}
        className="absolute inset-0 w-full h-full"
        onCreated={({ gl }) => {
          glRef.current = gl;
        }}
      >
        <SkyAndWeather
          state={initialState}
          simHourRender={initialSimHour}
          liveMode={liveMode}
          stateRef={stateRef}
        />
        <Assets
          state={initialState}
          worstCaseHotspot={worstCaseHotspotRef.current}
          simHourRender={initialSimHour}
          liveMode={liveMode}
          stateRef={stateRef}
          worstCaseHotspotRef={worstCaseHotspotRef}
        />
        <CameraRig focusCommandRef={focusCommandRef} />
      </Canvas>
    </CanvasErrorBoundary>
  );
});

export function Viewport({
  tileId,
  state,
  selected,
  isVetoed,
  tile,
  worstCaseHotspot,
  simHourRender,
  tileWidth = 331,
  tileHeight = 248,
  onSelect,
  liveMode = false,
  focusCommand = null,
}: ViewportProps) {
  const [vetoFlash, setVetoFlash] = useState(false);
  const [hover, setHover] = useState(false);
  const viewportRef = useRef<HTMLDivElement>(null);

  // Refs updated synchronously without causing SceneCanvas / CameraRig re-renders
  const stateRef = useRef<MicrogridState | null>(state);
  stateRef.current = state;
  const worstCaseHotspotRef = useRef<number | undefined>(worstCaseHotspot);
  worstCaseHotspotRef.current = worstCaseHotspot;
  const focusCommandRef = useRef<FocusCommand | null>(focusCommand);
  focusCommandRef.current = focusCommand;

  useEffect(() => {
    if (!isVetoed) return;
    setVetoFlash(true);
    const id = window.setTimeout(() => setVetoFlash(false), VETO_FLASH_MS);
    return () => window.clearTimeout(id);
  }, [isVetoed]);

  const borderClass = selected
    ? "border-[#0D8A4E] border-2"
    : isVetoed
    ? "border-[#D92D20] border"
    : "border-[#2A3342] border";

  const displayHotspot = worstCaseHotspot ?? state?.hotspot_c;

  function buildLabel(): string {
    if (tileId === "LIVE") return "LIVE";
    const lbl = tile?.label;
    if (lbl && lbl !== tileId && lbl.trim() !== "") {
      return lbl.startsWith(tileId) ? lbl : `${tileId} · ${lbl}`;
    }
    const p = tile?.parameters;
    if (!p) return tileId;
    const parts: string[] = [];
    if (p.bess_kw !== 0) parts.push(`BESS ${p.bess_kw} kW`);
    if (p.ev_throttle_pct > 0) parts.push(`EV ${(p.ev_throttle_pct * 100).toFixed(0)}%`);
    if (p.cold_storage_curtailed) parts.push("cold storage curtailed");
    if (p.pump_pct > 0) parts.push(`pump ${(p.pump_pct * 100).toFixed(0)}%`);
    if (p.homes_curtail_pct > 0) parts.push(`Tier-2 homes ${(p.homes_curtail_pct * 100).toFixed(0)}%`);
    if (p.school_curtail_pct > 0) parts.push(`Tier-2 school ${(p.school_curtail_pct * 100).toFixed(0)}%`);
    if (p.reroute_to_line_c) parts.push("reroute to Line C");
    const summary = parts.length > 0 ? parts.join(" + ") : "Do nothing";
    return `${tileId} · ${summary}`;
  }

  const chipLabel = buildLabel();
  const hotspotIsVeto = typeof displayHotspot === "number" && displayHotspot > 105;
  const initialAspect = tileHeight > 0 ? tileWidth / tileHeight : 1.33;

  return (
    <div
      ref={viewportRef}
      onClick={onSelect}
      className={`relative bg-[#02050A] overflow-hidden ${borderClass} ${
        onSelect ? "cursor-pointer" : ""
      }`}
      style={{
        width: tileWidth,
        height: tileHeight,
        ...(selected ? { boxShadow: "0 0 0 2px #10B981" } : undefined),
      }}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    >
      {vetoFlash && (
        <div
          className="absolute inset-0 z-20 pointer-events-none"
          style={{
            backgroundColor: "rgba(255, 23, 68, 0.18)",
            animation: `vetoPulse ${VETO_FLASH_MS}ms ease-out`,
          }}
        />
      )}

      {/* Tile content — max 4 text elements */}
      {!liveMode && (
        <>
          <div className="absolute top-2 left-2 right-2 z-10 flex items-start justify-between gap-1.5 pointer-events-none">
            <span className="inline-block min-w-0 truncate text-[10px] font-mono bg-[#141619]/95 px-1.5 py-0.5 border border-[#3B4454] text-[#F1F5F9] rounded-sm">
              {chipLabel}
            </span>

            <div className="flex items-start gap-1 shrink-0">
              {tileId === "LIVE" ? (
                <span className="text-[10px] font-mono bg-[#10B981] px-1.5 py-0.5 text-white font-semibold rounded-sm">
                  LIVE
                </span>
              ) : (
                <>
                  {tile?.source === "llm" && (
                    <span className="text-[10px] font-mono bg-[#7C3AED] px-1.5 py-0.5 text-white font-semibold rounded-sm">
                      LLM
                    </span>
                  )}
                  <span
                    className={`text-[10px] font-mono px-1.5 py-0.5 rounded-sm ${
                      isVetoed
                        ? "bg-[#2A0E12]/95 border border-[#D92D20] text-[#FCA5A5]"
                        : "bg-[#0C261A]/95 border border-[#0D8A4E] text-[#6EE7B7]"
                    }`}
                  >
                    {isVetoed ? "✕ Vetoed" : "✓ Approved"}
                  </span>
                  {selected && (
                    <span className="text-[10px] font-mono bg-[#0055FF] px-1.5 py-0.5 text-white font-semibold rounded-sm">
                      Chosen
                    </span>
                  )}
                </>
              )}
            </div>
          </div>

          <div className="absolute bottom-2 left-2 z-10 pointer-events-none">
            <div
              className={`text-[11px] font-mono bg-[#141619]/95 px-1.5 py-1 border border-[#3B4454] rounded-sm ${
                hotspotIsVeto ? "text-[#FCA5A5]" : "text-white"
              }`}
            >
              <div>
                {typeof displayHotspot === "number"
                  ? `${displayHotspot.toFixed(1)} °C`
                  : "--"}
              </div>
              <div className="text-[9px] text-[#CBD5E1]">limit 105 °C</div>
            </div>
          </div>
        </>
      )}

      <SceneCanvas
        liveMode={liveMode}
        stateRef={stateRef}
        worstCaseHotspotRef={worstCaseHotspotRef}
        focusCommandRef={focusCommandRef}
        initialState={state}
        initialSimHour={simHourRender}
        initialAspect={initialAspect}
      />

      {!liveMode && hover && state && (
        <div className="absolute bottom-2 right-2 z-30 bg-[#141619] border border-[#3B4454] text-[10px] font-mono px-2 py-1 text-white rounded-sm pointer-events-none max-w-[75%]">
          <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[#F1F5F9]">
            <span>tank {state.tank_m.toFixed(2)} m</span>
            <span>bess {state.bess_kw.toFixed(0)} kW</span>
            <span>L-B {state.line_b_pu.toFixed(2)}</span>
            <span>L-C {state.line_c_pu.toFixed(2)}</span>
          </div>
          {tile?.veto_reason && (
            <div className="mt-1 text-[10px] text-[#FCA5A5] font-mono break-words">
              {tile.veto_reason}
            </div>
          )}
        </div>
      )}

      <style>{`
        @keyframes vetoPulse {
          0% { opacity: 1; }
          100% { opacity: 0; }
        }
      `}</style>
    </div>
  );
}
