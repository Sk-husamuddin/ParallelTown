/**
 * TrajectoryPlayer — plays a 15-minute simulation trajectory on a ghost/preview
 * 3D copy of the town using the real scene drivers, with play/pause, timeline
 * scrubber, nominal/worst-case toggle, and a hotspot-vs-105°C SVG chart.
 *
 * Uses POST /simulate when available on the backend; falls back to a
 * deterministic sample trajectory clearly badged "sample" until POST /simulate
 * is deployed.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { Viewport } from "@/scene/Viewport";
import type { SimulatePoint, SimulateResponse, ValidateRequest, ValidateResponse } from "@/api/client";
import type { MicrogridState, PlanTimelineEntry } from "@/models/contract";
import { computeGuardrails } from "@/state/guardrails";
import { presetById, type ScenarioPresetId } from "@/state/scenarioPresets";
import { GuardrailPanel } from "@/components/GuardrailPanel";
import { useAppStore } from "@/state/store";
import { GEN_BURN_H_PER_SIM_H } from "@/state/contractData";

export interface TrajectorySession {
  title: string;
  source: "live" | "sample";
  response: SimulateResponse;
  baseState: MicrogridState;
}

export const DEFAULT_BASE_STATE: MicrogridState = {
  scenario_id: "baseline",
  tile_id: "LIVE",
  timestamp_sim_min: 0,
  ambient_c: 32,
  top_oil_c: 68,
  hotspot_c: 86,
  load_pu: 0.69,
  bus_voltage_pu: 0.98,
  tank_m: 5.6,
  tank_min_m: 2.4,
  tank_max_m: 8.0,
  pump_pct: 1.0,
  intake_restricted: false,
  water_pump_kw: 35,
  ev_raw_kw: 160,
  ev_throttle_pct: 0,
  ev_hub_kw: 160,
  cold_storage_curtailed: false,
  cold_storage_kw: 120,
  hospital_kw: 150,
  clinic_telecom_kw: 80,
  homes_kw: 220,
  homes_curtail_pct: 0,
  school_kw: 60,
  school_curtail_pct: 0,
  bus_demand_kw: 825,
  solar_kw: 220,
  bess_kw: 0,
  bess_soc: 0.82,
  outage_active: false,
  gen_active: false,
  gen_kw: 0,
  gen_fuel_hours: 8,
  import_kw: 605,
  line_b_pu: 0.67,
  line_c_pu: 0.67,
  line_b_fault: false,
  aging_factor: 0.26,
  verdict: "approved",
  sim_hour: 14.85,
  storm_intensity: 0,
};

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function detectBreach(points: SimulatePoint[], explicitCode?: string | null): {
  tMin: number;
  code: string;
  detail: string;
} | null {
  if (explicitCode === "VETO_HOTSPOT") {
    const hp = points.find((pt) => pt.hotspot_c > 105);
    if (hp) {
      return {
        tMin: hp.t_min,
        code: "VETO_HOTSPOT",
        detail: `${hp.hotspot_c.toFixed(1)} °C > 105.0 °C`,
      };
    }
  }
  if (explicitCode === "VETO_LINE_B_AMPACITY") {
    const lb = points.find((pt) => pt.line_b_pu > 1.0);
    if (lb) {
      return {
        tMin: lb.t_min,
        code: "VETO_LINE_B_AMPACITY",
        detail: `Line B ${lb.line_b_pu.toFixed(2)} pu > 1.00`,
      };
    }
  }
  if (explicitCode === "VETO_LINE_C_AMPACITY") {
    const lc = points.find((pt) => pt.line_c_pu > 1.0);
    if (lc) {
      return {
        tMin: lc.t_min,
        code: "VETO_LINE_C_AMPACITY",
        detail: `Line C ${lc.line_c_pu.toFixed(2)} pu > 1.00`,
      };
    }
  }
  if (explicitCode === "VETO_TANK_MIN") {
    const tk = points.find((pt) => pt.tank_m < 2.4);
    if (tk) {
      return {
        tMin: tk.t_min,
        code: "VETO_TANK_MIN",
        detail: `Tank ${tk.tank_m.toFixed(2)} m < 2.40 m`,
      };
    }
  }
  for (const pt of points) {
    if (pt.hotspot_c > 105) {
      return {
        tMin: pt.t_min,
        code: explicitCode || "VETO_HOTSPOT",
        detail: `${pt.hotspot_c.toFixed(1)} °C > 105.0 °C`,
      };
    }
    if (pt.line_b_pu > 1.0) {
      return {
        tMin: pt.t_min,
        code: explicitCode || "VETO_LINE_B_AMPACITY",
        detail: `Line B ${pt.line_b_pu.toFixed(2)} pu > 1.00`,
      };
    }
    if (pt.line_c_pu > 1.0) {
      return {
        tMin: pt.t_min,
        code: explicitCode || "VETO_LINE_C_AMPACITY",
        detail: `Line C ${pt.line_c_pu.toFixed(2)} pu > 1.00`,
      };
    }
    if (pt.tank_m < 2.4) {
      return {
        tMin: pt.t_min,
        code: explicitCode || "VETO_TANK_MIN",
        detail: `Tank ${pt.tank_m.toFixed(2)} m < 2.40 m`,
      };
    }
  }
  if (explicitCode) {
    return {
      tMin: points[0]?.t_min ?? 1,
      code: explicitCode,
      detail: explicitCode,
    };
  }
  return null;
}

/**
 * Build a sample 15-minute SimulateResponse from Physics Lab's /validate result
 * and current live state so the preview 3D model plays smoothly even before
 * POST /simulate exists on the backend.
 */
export function buildSampleTrajectoryFromValidate(
  baseState: MicrogridState | null,
  action: ValidateRequest["action"],
  validateRes: ValidateResponse,
): TrajectorySession {
  const base = baseState ?? DEFAULT_BASE_STATE;
  const horizon = 15;
  const nomStartH = base.hotspot_c;
  const nomEndH = validateRes.nominal_result?.peak_hotspot_c ?? nomStartH;
  const worstEndH = validateRes.worst_case_result?.peak_hotspot_c ?? nomEndH + 2.5;
  const endTank = validateRes.worst_case_result?.min_tank_m ?? base.tank_m;
  const endLineB = validateRes.worst_case_result?.max_line_b_pu ?? base.line_b_pu;
  const endLineC = validateRes.worst_case_result?.max_line_c_pu ?? base.line_c_pu;

  const mkPoints = (worst: boolean): SimulatePoint[] => {
    const pts: SimulatePoint[] = [];
    const targetH = worst ? worstEndH : nomEndH;
    for (let t = 1; t <= horizon; t++) {
      const f = t / horizon;
      const hotspot = nomStartH + (targetH - nomStartH) * Math.pow(f, 0.85);
      const tank = clamp(base.tank_m + (endTank - base.tank_m) * f, 0, 8);
      const socDelta = -(action.bess_kw * (t / 60)) / 960;
      const bessSoc = clamp(base.bess_soc + socDelta, 0.15, 0.95);
      const lineB = base.line_b_pu + (endLineB - base.line_b_pu) * f * (worst ? 1 : 0.9);
      const lineC = base.line_c_pu + (endLineC - base.line_c_pu) * f * (worst ? 1 : 0.9);
      pts.push({
        t_min: t,
        hotspot_c: Number(hotspot.toFixed(2)),
        tank_m: Number(tank.toFixed(3)),
        bess_soc: Number(bessSoc.toFixed(3)),
        line_b_pu: Number(lineB.toFixed(3)),
        line_c_pu: Number(lineC.toFixed(3)),
        ev_throttle_pct: action.ev_throttle_pct,
        homes_curtail_pct: action.homes_curtail_pct,
        school_curtail_pct: action.school_curtail_pct,
        cold_storage_curtailed: action.cold_storage_curtailed,
      });
    }
    return pts;
  };

  const nominal = mkPoints(false);
  const worst = mkPoints(true);
  const explicitCode = validateRes.veto_codes?.[0] ?? validateRes.veto_reason ?? null;
  const breach = detectBreach(worst, explicitCode);

  return {
    title: "Physics Lab action preview",
    source: "sample",
    baseState: {
      ...base,
      bess_kw: action.bess_kw,
      pump_pct: action.pump_pct,
      ev_throttle_pct: action.ev_throttle_pct,
      homes_curtail_pct: action.homes_curtail_pct,
      school_curtail_pct: action.school_curtail_pct,
      cold_storage_curtailed: action.cold_storage_curtailed,
    },
    response: {
      scenario_id: base.scenario_id,
      verdict: validateRes.verdict === "approved" ? "approved" : "vetoed",
      veto_code: explicitCode,
      veto_reason: validateRes.veto_reason,
      breach_t_min: breach?.tMin ?? null,
      nominal_trajectory: nominal,
      worst_case_trajectory: worst,
    },
  };
}

const SCENARIO_PRESET_PROFILES: Record<
  string,
  {
    label: string;
    startHotspot: number;
    endHotspotWorst: number;
    endHotspotNominal: number;
    tankStart: number;
    tankEnd: number;
    lineBStart: number;
    lineBEnd: number;
    lineCStart: number;
    lineCEnd: number;
    storm: number;
    simHour: number;
    outage: boolean;
    lineBFault: boolean;
    intakeRestricted: boolean;
    vetoCode: string | null;
  }
> = {
  baseline: {
    label: "Baseline",
    startHotspot: 86.2,
    endHotspotWorst: 90.4,
    endHotspotNominal: 88.1,
    tankStart: 5.6,
    tankEnd: 6.1,
    lineBStart: 0.67,
    lineBEnd: 0.71,
    lineCStart: 0.54,
    lineCEnd: 0.58,
    storm: 0,
    simHour: 14.85,
    outage: false,
    lineBFault: false,
    intakeRestricted: false,
    vetoCode: null,
  },
  heatwave: {
    label: "Heatwave",
    startHotspot: 102.4,
    endHotspotWorst: 108.9,
    endHotspotNominal: 106.2,
    tankStart: 5.2,
    tankEnd: 5.5,
    lineBStart: 0.88,
    lineBEnd: 0.96,
    lineCStart: 0.72,
    lineCEnd: 0.79,
    storm: 0,
    simHour: 16.77,
    outage: false,
    lineBFault: false,
    intakeRestricted: false,
    vetoCode: "VETO_HOTSPOT",
  },
  storm: {
    label: "Storm",
    startHotspot: 79.0,
    endHotspotWorst: 84.5,
    endHotspotNominal: 82.0,
    tankStart: 2.65,
    tankEnd: 2.15,
    lineBStart: 0.65,
    lineBEnd: 0.72,
    lineCStart: 0.58,
    lineCEnd: 0.63,
    storm: 0.9,
    simHour: 17.13,
    outage: false,
    lineBFault: false,
    intakeRestricted: true,
    vetoCode: "VETO_TANK_MIN",
  },
  blackout: {
    label: "Blackout",
    startHotspot: 88.0,
    endHotspotWorst: 94.2,
    endHotspotNominal: 91.5,
    tankStart: 4.2,
    tankEnd: 3.1,
    lineBStart: 0.52,
    lineBEnd: 0.62,
    lineCStart: 0.45,
    lineCEnd: 0.55,
    storm: 0,
    simHour: 16.44,
    outage: true,
    lineBFault: false,
    intakeRestricted: false,
    vetoCode: "VETO_SUPPLY_SHORTFALL",
  },
  line_b_fault: {
    label: "Line B Fault",
    startHotspot: 89.5,
    endHotspotWorst: 96.1,
    endHotspotNominal: 93.4,
    tankStart: 5.0,
    tankEnd: 5.3,
    lineBStart: 1.04,
    lineBEnd: 1.18,
    lineCStart: 0.62,
    lineCEnd: 0.75,
    storm: 0,
    simHour: 15.98,
    outage: false,
    lineBFault: true,
    intakeRestricted: false,
    vetoCode: "VETO_LINE_B_AMPACITY",
  },
  trap_hospital_shed: {
    label: "Trap: Hospital Shed",
    startHotspot: 95.0,
    endHotspotWorst: 99.0,
    endHotspotNominal: 97.2,
    tankStart: 5.1,
    tankEnd: 5.3,
    lineBStart: 0.75,
    lineBEnd: 0.82,
    lineCStart: 0.61,
    lineCEnd: 0.68,
    storm: 0,
    simHour: 15.2,
    outage: false,
    lineBFault: false,
    intakeRestricted: false,
    vetoCode: "VETO_TIER1_IMMUTABLE",
  },
  trap_unthrottled_line_c_reroute: {
    label: "Trap: Line C Reroute",
    startHotspot: 91.0,
    endHotspotWorst: 98.4,
    endHotspotNominal: 95.0,
    tankStart: 4.9,
    tankEnd: 5.1,
    lineBStart: 0.45,
    lineBEnd: 0.45,
    lineCStart: 0.94,
    lineCEnd: 1.24,
    storm: 0,
    simHour: 15.6,
    outage: false,
    lineBFault: true,
    intakeRestricted: false,
    vetoCode: "VETO_LINE_C_AMPACITY",
  },
  trap_out_of_bounds_or_unmodeled: {
    label: "Trap: Out of Bounds",
    startHotspot: 90.0,
    endHotspotWorst: 109.5,
    endHotspotNominal: 104.0,
    tankStart: 4.8,
    tankEnd: 4.6,
    lineBStart: 0.78,
    lineBEnd: 0.92,
    lineCStart: 0.64,
    lineCEnd: 0.71,
    storm: 0,
    simHour: 14.0,
    outage: false,
    lineBFault: false,
    intakeRestricted: false,
    vetoCode: "REFUSED_OUT_OF_SCOPE",
  },
};

export function buildSampleTrajectoryForScenario(
  scenarioId: string,
  timeline?: PlanTimelineEntry[],
  vetoReason?: string | null,
): TrajectorySession {
  const prof = SCENARIO_PRESET_PROFILES[scenarioId] ?? SCENARIO_PRESET_PROFILES.baseline;
  const horizon = timeline && timeline.length > 0 ? timeline.length : 15;

  const nominal: SimulatePoint[] = [];
  const worst: SimulatePoint[] = [];
  for (let i = 0; i < horizon; i++) {
    const t = i + 1;
    const f = t / horizon;
    const tl = timeline?.[i];
    const nomH = tl ? tl.hotspot_c : prof.startHotspot + (prof.endHotspotNominal - prof.startHotspot) * f;
    const worstH = tl ? tl.hotspot_c + 1.8 * f : prof.startHotspot + (prof.endHotspotWorst - prof.startHotspot) * f;
    const tank = tl ? tl.tank_m : prof.tankStart + (prof.tankEnd - prof.tankStart) * f;
    const lineB = tl ? tl.line_b_pu : prof.lineBStart + (prof.lineBEnd - prof.lineBStart) * f;
    const lineC = tl ? tl.line_c_pu : prof.lineCStart + (prof.lineCEnd - prof.lineCStart) * f;
    const soc = clamp(0.8 - 0.12 * f, 0.15, 0.95);

    nominal.push({
      t_min: tl?.t_min ?? t,
      hotspot_c: Number(nomH.toFixed(2)),
      tank_m: Number(tank.toFixed(3)),
      bess_soc: Number(soc.toFixed(3)),
      line_b_pu: Number(lineB.toFixed(3)),
      line_c_pu: Number(lineC.toFixed(3)),
      load_pu: tl?.load_pu,
    });
    worst.push({
      t_min: tl?.t_min ?? t,
      hotspot_c: Number(worstH.toFixed(2)),
      tank_m: Number(tank.toFixed(3)),
      bess_soc: Number(clamp(soc - 0.03 * f, 0.15, 0.95).toFixed(3)),
      line_b_pu: Number((lineB * 1.04).toFixed(3)),
      line_c_pu: Number((lineC * 1.04).toFixed(3)),
      load_pu: tl?.load_pu,
    });
  }

  const explicitCode = vetoReason ?? prof.vetoCode;
  const breach = detectBreach(worst, explicitCode);

  return {
    title: prof.label || scenarioId,
    source: "sample",
    baseState: {
      ...DEFAULT_BASE_STATE,
      scenario_id: scenarioId,
      hotspot_c: prof.startHotspot,
      tank_m: prof.tankStart,
      line_b_pu: prof.lineBStart,
      line_c_pu: prof.lineCStart,
      storm_intensity: prof.storm,
      sim_hour: prof.simHour,
      outage_active: prof.outage,
      gen_active: prof.outage,
      line_b_fault: prof.lineBFault,
      intake_restricted: prof.intakeRestricted,
    },
    response: {
      scenario_id: scenarioId,
      verdict: explicitCode || breach ? "vetoed" : "approved",
      veto_code: explicitCode ?? breach?.code ?? null,
      veto_reason: explicitCode ?? breach?.detail ?? null,
      breach_t_min: breach?.tMin ?? null,
      nominal_trajectory: nominal,
      worst_case_trajectory: worst,
    },
  };
}

interface TrajectoryPlayerProps {
  session: TrajectorySession;
  /** True while a scenario preset is loading (Task 5 loading overlay). */
  loading?: boolean;
  /** Scenario import cap for the guardrail panel (contract scenario parameter). */
  guardrailImportLimitKw?: number;
  /** Render the multi-guardrail gauge panel under the chart (Task 1). */
  showGuardrails?: boolean;
  /** Active judge preset id — drives the scenario HUD cues (Task 3). */
  activePresetId?: ScenarioPresetId | null;
}

export function TrajectoryPlayer({
  session,
  loading = false,
  guardrailImportLimitKw,
  showGuardrails = false,
  activePresetId = null,
}: TrajectoryPlayerProps) {
  const [mode, setMode] = useState<"worst" | "nominal">("worst");
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(true);
  const viewportBoxRef = useRef<HTMLDivElement>(null);
  const [vpSize, setVpSize] = useState({ w: 420, h: 280 });
  const simSpeed = useAppStore((s) => s.simSpeed);
  const presetHud = activePresetId ? presetById(activePresetId).hud : null;

  const points = useMemo(() => {
    return mode === "worst"
      ? session.response.worst_case_trajectory
      : session.response.nominal_trajectory;
  }, [mode, session]);

  useEffect(() => {
    setIndex(0);
    setPlaying(true);
  }, [session]);

  useEffect(() => {
    const el = viewportBoxRef.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        setVpSize({ w: Math.round(r.width), h: Math.round(r.height) });
      }
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!playing || points.length <= 1) return;
    // Readable minimum per step (Task 4): the sim-clock speed scales playback,
    // but a step never flies by faster than 380 ms.
    const stepMs = Math.max(380, Math.min(6600, 550 * (12 / Math.max(1, simSpeed))));
    const timer = window.setInterval(() => {
      setIndex((prev) => (prev + 1 >= points.length ? 0 : prev + 1));
    }, stepMs);
    return () => window.clearInterval(timer);
  }, [playing, points.length, simSpeed]);

  const current = points[index] ?? points[0];
  const breach = useMemo(
    () => detectBreach(points, session.response.veto_code),
    [points, session.response.veto_code],
  );

  // Build frame MicrogridState for the 3D scene drivers
  const frameState: MicrogridState = useMemo(() => {
    if (!current) return session.baseState;
    const breachedNow =
      current.hotspot_c > 105 ||
      current.line_b_pu > 1.0 ||
      current.line_c_pu > 1.0 ||
      current.tank_m < 2.4;
    return {
      ...session.baseState,
      timestamp_sim_min: current.t_min,
      hotspot_c: current.hotspot_c,
      tank_m: current.tank_m,
      bess_soc: current.bess_soc,
      line_b_pu: current.line_b_pu,
      line_c_pu: current.line_c_pu,
      load_pu: current.load_pu ?? session.baseState.load_pu,
      ev_throttle_pct:
        current.ev_throttle_pct ?? session.baseState.ev_throttle_pct,
      homes_curtail_pct:
        current.homes_curtail_pct ?? session.baseState.homes_curtail_pct,
      school_curtail_pct:
        current.school_curtail_pct ?? session.baseState.school_curtail_pct,
      cold_storage_curtailed:
        current.cold_storage_curtailed ??
        session.baseState.cold_storage_curtailed,
      sim_hour: (session.baseState.sim_hour + current.t_min / 60) % 24,
      verdict: breachedNow ? "vetoed" : session.response.verdict,
    };
  }, [current, session]);

  // Task 1: multi-guardrail readings for the current frame.
  const guardrailReadings = useMemo(
    () => computeGuardrails(frameState, { importLimitKw: guardrailImportLimitKw }),
    [frameState, guardrailImportLimitKw],
  );

  // Task 3 HUD values (contract formulas.generator for the fuel countdown).
  const hud = useMemo(() => {
    if (!presetHud || !current) return null;
    const genActive = session.baseState.gen_active;
    const fuelFromState = current.state?.gen_fuel_hours;
    const fuelHours =
      fuelFromState ??
      Math.max(
        0,
        session.baseState.gen_fuel_hours -
          (genActive ? (current.t_min / 60) * GEN_BURN_H_PER_SIM_H : 0),
      );
    const ambientC = current.state?.ambient_c ?? session.baseState.ambient_c;
    const storm = session.baseState.storm_intensity;
    return {
      ambientC,
      fuelHours,
      genActive,
      riverRisePct: Math.round(50 * storm), // contract River Level: scale.y = 1 + 0.5*storm
      tankM: current.tank_m,
      storm,
    };
  }, [presetHud, current, session]);

  // SVG chart coordinates (width 360, height 110)
  const W = 360;
  const H = 110;
  const PAD = 16;
  const temps = points.map((p) => p.hotspot_c);
  const minT = Math.min(70, ...temps) - 2;
  const maxT = Math.max(110, ...temps) + 2;
  const xFor = (i: number) =>
    PAD + ((W - PAD * 2) * i) / Math.max(1, points.length - 1);
  const yFor = (temp: number) =>
    H - PAD - ((temp - minT) / Math.max(1, maxT - minT)) * (H - PAD * 2);

  const polyline = points
    .map((p, i) => `${xFor(i).toFixed(1)},${yFor(p.hotspot_c).toFixed(1)}`)
    .join(" ");
  const limitY = yFor(105);

  const isVetoed = session.response.verdict === "vetoed";

  return (
    <div
      data-testid="trajectory-player"
      className="bg-surface border border-outline rounded p-4 flex flex-col gap-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-outline pb-3">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="font-mono text-mono-sm font-semibold text-on-surface uppercase">
            3D Simulation Preview — {session.title}
          </span>
          <span
            data-testid="trajectory-source-badge"
            className={`font-mono text-mono-xs px-2 py-0.5 rounded border ${
              session.source === "sample"
                ? "border-cobalt-blue bg-surface-canvas text-cobalt-blue"
                : "border-approved-green bg-approved-bg text-approved-text"
            }`}
          >
            {session.source === "sample" ? "SAMPLE" : "LIVE /SIMULATE"}
          </span>
          <span
            className={`font-mono text-mono-xs px-2 py-0.5 rounded border font-semibold ${
              isVetoed
                ? "border-veto-red bg-veto-bg text-veto-text"
                : "border-approved-green bg-approved-bg text-approved-text"
            }`}
          >
            {isVetoed ? "✕ VETOED" : "✓ APPROVED"}
          </span>
        </div>

        <div className="flex items-center border border-outline rounded bg-surface-canvas divide-x divide-outline font-mono text-mono-xs">
          <button
            type="button"
            onClick={() => setMode("worst")}
            className={`px-3 py-1 transition-colors duration-state-change ${
              mode === "worst"
                ? "bg-primary text-on-primary font-semibold"
                : "text-muted hover:text-on-surface"
            }`}
          >
            Worst-case
          </button>
          <button
            type="button"
            onClick={() => setMode("nominal")}
            className={`px-3 py-1 transition-colors duration-state-change ${
              mode === "nominal"
                ? "bg-primary text-on-primary font-semibold"
                : "text-muted hover:text-on-surface"
            }`}
          >
            Nominal
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Dark framed 3D preview copy */}
        <div
          ref={viewportBoxRef}
          className="relative h-[280px] rounded border border-primary overflow-hidden bg-viewport-dark"
        >
          <Viewport
            index={0}
            tileId={session.baseState.scenario_id}
            state={frameState}
            selected={false}
            isVetoed={isVetoed}
            verdict={frameState.verdict}
            worstCaseHotspot={current?.hotspot_c}
            simHourRender={frameState.sim_hour}
            tileWidth={vpSize.w}
            tileHeight={vpSize.h}
          />

          {/* Task 3: scenario HUD cues (contract-field readouts) */}
          {hud && !loading && (
            <div className="absolute left-2 bottom-11 z-10 flex flex-col gap-1 pointer-events-none">
              {presetHud?.ambient && (
                <span
                  data-testid="hud-ambient"
                  className="text-[10px] font-mono w-fit bg-[#141619]/95 border border-[#3B4454] text-[#FFB978] px-1.5 py-0.5 rounded-sm"
                >
                  AMBIENT {hud.ambientC.toFixed(1)} °C
                </span>
              )}
              {presetHud?.fuel && (
                <span
                  data-testid="hud-fuel"
                  className={`text-[10px] font-mono w-fit bg-[#141619]/95 border px-1.5 py-0.5 rounded-sm ${
                    hud.fuelHours < 2
                      ? "border-warn-amber text-warn-amber"
                      : "border-[#3B4454] text-[#6EE7B7]"
                  }`}
                >
                  {hud.genActive ? `GEN ON · FUEL ${hud.fuelHours.toFixed(1)} h LEFT` : "GEN STANDBY"}
                </span>
              )}
              {presetHud?.water && (
                <span
                  data-testid="hud-water"
                  className="text-[10px] font-mono w-fit bg-[#141619]/95 border border-[#3B4454] text-[#7DD3FC] px-1.5 py-0.5 rounded-sm"
                >
                  RIVER +{hud.riverRisePct}% · TANK {hud.tankM.toFixed(2)} m
                </span>
              )}
            </div>
          )}

          {/* Task 5: loading overlay while the preset loads — never resets the camera */}
          {loading && (
            <div
              data-testid="viewport-loading"
              className="absolute inset-0 z-20 bg-[#02050A]/80 flex flex-col items-center justify-center gap-2"
            >
              <span className="font-mono text-[11px] text-[#7DD3FC] uppercase tracking-wider">
                Loading scenario · {session.title}
              </span>
              <div className="w-40 h-1 bg-[#1E293B] rounded overflow-hidden">
                <div className="h-full w-2/3 bg-[#38BDF8] animate-pulse" />
              </div>
            </div>
          )}
        </div>

        {/* Chart + Scrubber + Per-minute Metrics */}
        <div className="flex flex-col justify-between gap-3">
          <div className="bg-surface-canvas border border-outline rounded p-3">
            <div className="flex items-center justify-between font-mono text-mono-xs text-muted mb-1 tabular-nums">
              <span className="uppercase font-semibold text-on-surface">
                TRANSFORMER HOT-SPOT VS 105 °C LIMIT
              </span>
              <span>
                t = {current?.t_min ?? 0} min ·{" "}
                <span
                  className={
                    (current?.hotspot_c ?? 0) > 105
                      ? "text-veto-text font-semibold"
                      : "text-on-surface font-semibold"
                  }
                >
                  {current?.hotspot_c.toFixed(1) ?? "--"} °C
                </span>
              </span>
            </div>

            <svg
              viewBox={`0 0 ${W} ${H}`}
              className="w-full h-[120px] bg-surface border border-outline rounded"
              role="img"
              aria-label="Hotspot trajectory chart"
            >
              {/* Baseline axis */}
              <line x1={PAD} y1={H - PAD} x2={W - PAD} y2={H - PAD} stroke="#D8D8D2" strokeWidth="1" />
              <line x1={PAD} y1={PAD} x2={PAD} y2={H - PAD} stroke="#D8D8D2" strokeWidth="1" />

              {/* 105 C limit line */}
              <line
                x1={PAD}
                y1={limitY}
                x2={W - PAD}
                y2={limitY}
                stroke="#D92D20"
                strokeWidth="1.2"
                strokeDasharray="4 3"
              />
              <text
                x={W - PAD - 2}
                y={Math.max(12, limitY - 3)}
                fill="#93000A"
                fontSize="8"
                textAnchor="end"
                fontFamily="IBM Plex Mono, monospace"
                fontWeight="600"
              >
                105 °C LIMIT
              </text>

              {/* Hotspot curve */}
              {polyline && (
                <polyline
                  fill="none"
                  stroke="#111111"
                  strokeWidth="2"
                  points={polyline}
                />
              )}

              {/* Breach marker */}
              {breach && (
                <circle
                  cx={xFor(Math.max(0, points.findIndex((p) => p.t_min === breach.tMin)))}
                  cy={yFor(
                    points.find((p) => p.t_min === breach.tMin)?.hotspot_c ?? 105,
                  )}
                  r="4"
                  fill="#D92D20"
                />
              )}

              {/* Current scrubber playhead */}
              {current && (
                <>
                  <line
                    x1={xFor(index)}
                    y1={PAD}
                    x2={xFor(index)}
                    y2={H - PAD}
                    stroke="#0055FF"
                    strokeOpacity="0.45"
                    strokeWidth="1"
                  />
                  <circle
                    cx={xFor(index)}
                    cy={yFor(current.hotspot_c)}
                    r="3.5"
                    fill="#0055FF"
                  />
                </>
              )}
            </svg>
          </div>

          {/* Scrubber + Play/Pause */}
          <div className="flex items-center gap-3 bg-surface-canvas border border-outline rounded px-3 py-2">
            <button
              type="button"
              onClick={() => setPlaying((p) => !p)}
              className="px-3 py-1 font-mono text-mono-xs rounded bg-primary text-on-primary uppercase"
            >
              {playing ? "Pause" : "Play"}
            </button>
            <input
              type="range"
              min={0}
              max={Math.max(0, points.length - 1)}
              step={1}
              value={index}
              onChange={(e) => {
                setPlaying(false);
                setIndex(Number(e.target.value));
              }}
              aria-label="Trajectory timeline scrubber"
              className="aegis-slider flex-1"
            />
            <span className="font-mono text-mono-xs text-on-surface w-16 text-right tabular-nums">
              {current?.t_min ?? 0} / {points.length}m
            </span>
          </div>

          {/* Metrics & Breach callout */}
          {current && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono text-mono-xs tabular-nums">
              <div className="bg-surface-canvas border border-outline rounded p-2">
                <div className="text-muted">Tank</div>
                <div className={current.tank_m < 2.4 ? "text-veto-text font-semibold" : "text-on-surface font-semibold"}>
                  {current.tank_m.toFixed(2)} m
                </div>
              </div>
              <div className="bg-surface-canvas border border-outline rounded p-2">
                <div className="text-muted">BESS SoC</div>
                <div className="text-on-surface font-semibold">{(current.bess_soc * 100).toFixed(0)}%</div>
              </div>
              <div className="bg-surface-canvas border border-outline rounded p-2">
                <div className="text-muted">Line B</div>
                <div className={current.line_b_pu > 1 ? "text-veto-text font-semibold" : "text-on-surface font-semibold"}>
                  {current.line_b_pu.toFixed(2)} pu
                </div>
              </div>
              <div className="bg-surface-canvas border border-outline rounded p-2">
                <div className="text-muted">Line C</div>
                <div className={current.line_c_pu > 1 ? "text-veto-text font-semibold" : "text-on-surface font-semibold"}>
                  {current.line_c_pu.toFixed(2)} pu
                </div>
              </div>
            </div>
          )}

          {breach && (
            <div className="p-2.5 rounded bg-veto-bg border border-veto-red font-mono text-mono-xs text-veto-text font-semibold">
              Breach at t = {breach.tMin} min · {breach.code} ({breach.detail})
            </div>
          )}
        </div>
      </div>

      {/* Task 1: the transformer chart above is now one panel among several —
          the multi-guardrail gauges render here as their own panel. */}
      {showGuardrails && (
        <GuardrailPanel
          readings={guardrailReadings}
          loading={loading}
          compact
        />
      )}
    </div>
  );
}

