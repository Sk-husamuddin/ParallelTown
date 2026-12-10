/**
 * Shared terminology helpers providing both technical precision and
 * plain-English explanations across the ParallelTown UI.
 */

import type { CandidatePlan } from "@/models/contract";

export const VETO_LABELS: Record<string, string> = {
  VETO_HOTSPOT: "Transformer overheating (core > 105 °C safe limit)",
  VETO_LINE_B_AMPACITY: "Feeder Line B overloaded (> 100% capacity / 1.00 pu)",
  VETO_LINE_C_AMPACITY: "Feeder Line C overloaded (> 100% capacity / 1.00 pu)",
  VETO_TANK_MIN: "Town water reserve too low (< 2.4 m minimum)",
  VETO_TIER1_IMMUTABLE: "Hospital & telecom protected (Tier 1 cannot be cut)",
  VETO_SUPPLY_SHORTFALL: "Local generation cannot cover town power demand",
  VETO_IMPORT_LIMIT: "Power drawn from main grid exceeds safe limit",
  VETO_BESS_LIMIT: "Battery power or charge level outside safe limits",
  REFUSED_OUT_OF_SCOPE: "Request unsupported or outside safe physical bounds",
};

export function explainVeto(code?: string | null): string {
  if (!code) return "Blocked by safety guardrail";
  const prefix = code.split(":")[0]?.trim() ?? code;
  return VETO_LABELS[prefix] ?? code;
}

export const SCENARIO_LABELS: Record<string, string> = {
  baseline: "Normal Day (Baseline)",
  heatwave: "Heatwave (High Temp & EV Surge)",
  storm: "Severe Storm (Low Solar & River Surge)",
  blackout: "Grid Outage (Islanded Backup Mode)",
  line_b_fault: "Line B Fault (Feeder Tripped)",
};

export function formatScenarioName(scenarioId?: string | null): string {
  if (!scenarioId) return "—";
  return SCENARIO_LABELS[scenarioId] ?? scenarioId;
}

const DELTA_LABELS: Record<string, string> = {
  ambient_c: "Air Temperature",
  ambient_target_c: "Target Air Temperature",
  ambient_ramp_c_per_min: "Heating Rate (°C/min)",
  storm_intensity: "Storm Severity",
  storm_target: "Target Storm Severity",
  outage_active: "Main Utility Grid Cut (Outage)",
  gen_active: "Hospital Backup Generator",
  line_b_fault: "Feeder Line B Fault",
  intake_restricted: "River Pump Intake Restricted",
  ev_raw_kw: "EV Charging Demand",
  demand_multiplier: "Town Demand Multiplier",
  demand_multiplier_target: "Target Town Demand",
  solar_kw: "Solar Output",
  import_limit_kw: "Grid Import Limit",
};

export function formatEventDelta(key: string, val: unknown): { label: string; valueText: string } {
  const label = DELTA_LABELS[key] ?? key.replace(/_/g, " ");
  if (typeof val === "boolean") {
    return { label, valueText: val ? "Yes (Active)" : "No (Normal)" };
  }
  if (typeof val === "number") {
    if (key.includes("storm")) return { label, valueText: `${Math.round(val * 100)}%` };
    if (key.includes("ambient_c")) return { label, valueText: `${val.toFixed(1)} °C` };
    if (key.includes("_kw")) return { label, valueText: `${val.toFixed(0)} kW` };
    if (key.includes("multiplier")) return { label, valueText: `${Math.round(val * 100)}% of normal` };
    return { label, valueText: String(val) };
  }
  return { label, valueText: String(val) };
}

export const STAGE_LABELS: Record<string, { title: string; subtitle: string }> = {
  detect: {
    title: "Detect Risk",
    subtitle: "Check sensors for heat, line overload, outage, or water shortage",
  },
  generate: {
    title: "Generate Options",
    subtitle: "Create battery, EV, cooling, and pump control combinations",
  },
  simulate_nominal: {
    title: "Normal Forecast (15 min)",
    subtitle: "Simulate next 15 min under expected weather and demand",
  },
  simulate_worst: {
    title: "Worst-Case Stress Test",
    subtitle: "Re-test under harsher heat ramp (+33%) and load spike (+10%)",
  },
  guardrail: {
    title: "Safety Guardrail Filter",
    subtitle: "Block any plan overheating transformer, overloading lines, or hurting hospitals",
  },
  rank: {
    title: "Rank Safe Plans",
    subtitle: "Prioritize keeping lights on (lowest ENS), then lowest battery wear & temperature",
  },
  select: {
    title: "Select Best Plan",
    subtitle: "Pick the lowest-impact approved strategy",
  },
  approval: {
    title: "Operator Approval Check",
    subtitle: "Require human sign-off if homes/school are reduced or grid is islanded",
  },
};

export function tileRequiresApproval(
  tile: Pick<CandidatePlan, "parameters" | "final_state"> | null | undefined,
): boolean {
  if (!tile) return false;
  const p = tile.parameters;
  const outage = Boolean(tile.final_state?.outage_active);
  return Boolean(
    outage ||
      (p?.homes_curtail_pct ?? 0) > 0 ||
      (p?.school_curtail_pct ?? 0) > 0,
  );
}

/**
 * Pick the safest alternative approved candidate plan for fallback / reject
 * (never returns a vetoed plan and avoids returning the rejected plan when
 * an alternative approved plan exists).
 */
export function pickAlternativeFallback(
  tiles: CandidatePlan[] | undefined | null,
  excludeActionId: string | null,
): { tile: CandidatePlan | null; emergencyOverride: boolean } {
  if (!tiles || tiles.length === 0) {
    return { tile: null, emergencyOverride: false };
  }
  const approved = tiles.filter(
    (t) => t.action_id !== "LIVE" && t.verdict === "approved",
  );
  if (approved.length === 0) {
    return { tile: null, emergencyOverride: false };
  }
  // Prefer a different approved plan that needs NO manager approval (Tier 3 only)
  const freeAlt = approved.find(
    (t) => t.action_id !== excludeActionId && !tileRequiresApproval(t),
  );
  if (freeAlt) {
    return { tile: freeAlt, emergencyOverride: false };
  }
  // Next prefer any non-excluded approved option as emergency override during outage/crisis
  const anyAlt = approved.find((t) => t.action_id !== excludeActionId);
  if (anyAlt) {
    return { tile: anyAlt, emergencyOverride: true };
  }
  return { tile: null, emergencyOverride: false };
}

