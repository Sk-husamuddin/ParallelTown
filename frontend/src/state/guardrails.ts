/**
 * guardrails — multi-guardrail engine for the Physics Lab (Tasks 1 & 2).
 *
 * Every reading is derived ONLY from fields that exist in
 * `contract/api_contract.json`:
 *   - MicrogridState fields (hotspot_c, line_b_pu, line_c_pu, tank_m, …)
 *   - constants (hotspot_limit_c, bess.max_kw, generator.fuel_start_h, …)
 *   - visual_thresholds breakpoints (95 C warm band, 0.90/1.00 pu, 0.25 SoC…)
 *   - scenario parameter `import_limit_kw` (passed in by the caller)
 *
 * There is no `guardrails` array in the contract (v2.6.0) — this module is the
 * frontend derivation the task asks for, and every threshold it uses is
 * traceable to a contract field. Statuses: ok / warn / breach.
 */

import type { MicrogridState } from "@/models/contract";
import {
  BESS_MAX_KW,
  BESS_SOC_MIN,
  BESS_SOC_WARN,
  BUS_VOLTAGE_MIN_PU,
  BUS_VOLTAGE_WARN_PU,
  FEEDER_LIMIT_PU,
  GEN_LOW_FUEL_H,
  HOTSPOT_LIMIT_C,
  HOTSPOT_WARN_C,
  IMPORT_LIMIT_SCHEMA_MAX,
  LINE_WARN_PU,
} from "./contractData";

export type GuardrailStatus = "ok" | "warn" | "breach";

/** The 3D town assets a guardrail can highlight (Task 2). */
export type GuardrailAsset =
  | "transformer"
  | "line_b"
  | "line_c"
  | "tank"
  | "battery"
  | "generator";

export interface GuardrailReading {
  key: string;
  label: string;
  /** 3D asset to pulse when warn/breach; null = panel-only gauge. */
  asset: GuardrailAsset | null;
  value: number;
  unit: string;
  limit: number;
  limitLabel: string;
  /** Remaining safety margin in `unit` (>=0 healthy, 0 at limit, <0 over). */
  margin: number;
  /** 0..1 utilisation of the limit for the gauge bar. */
  fill: number;
  status: GuardrailStatus;
  /** Contract veto code fired when breached (contract.veto_codes). */
  vetoCode: string | null;
  note: string;
}

export interface GuardrailOptions {
  /** Contract scenario parameter `import_limit_kw` for the active preset. */
  importLimitKw?: number;
}

function makeReading(
  partial: Omit<GuardrailReading, "status" | "fill" | "margin"> & {
    /** true when larger value = worse (default). false = value is a floor. */
    higherIsWorse?: boolean;
    warnAt: number;
    breachAt: number;
    fraction?: (v: number) => number;
  },
): GuardrailReading {
  const higherIsWorse = partial.higherIsWorse ?? true;
  const { value, warnAt, breachAt } = partial;
  let status: GuardrailStatus;
  if (higherIsWorse) {
    status = value >= breachAt ? "breach" : value >= warnAt ? "warn" : "ok";
  } else {
    status = value <= breachAt ? "breach" : value < warnAt ? "warn" : "ok";
  }
  const fill = partial.fraction
    ? Math.max(0, Math.min(1, partial.fraction(value)))
    : Math.max(0, Math.min(1, value / Math.max(1e-9, breachAt)));
  // margin = value - limit (positive = healthy, negative = over)
  const margin = higherIsWorse ? value - partial.limit : partial.limit - value;
  return {
    key: partial.key,
    label: partial.label,
    asset: partial.asset,
    value,
    unit: partial.unit,
    limit: partial.limit,
    limitLabel: partial.limitLabel,
    margin,
    fill,
    status,
    vetoCode: status === "breach" ? partial.vetoCode : null,
    note: partial.note,
  };
}

/**
 * Compute every guardrail gauge for one state snapshot.
 * `state.tank_min_m` / `state.tank_max_m` carry the live tank bounds exactly as
 * the contract schema defines them.
 */
export function computeGuardrails(
  state: MicrogridState,
  opts: GuardrailOptions = {},
): GuardrailReading[] {
  const importLimit =
    opts.importLimitKw && opts.importLimitKw > 0
      ? opts.importLimitKw
      : IMPORT_LIMIT_SCHEMA_MAX;

  // Tank warn band = 25% of the operating span above the minimum (UI margin).
  const tankSpan = Math.max(0.1, state.tank_max_m - state.tank_min_m);
  const tankWarnFloor = state.tank_min_m + 0.25 * tankSpan;

  const readings: GuardrailReading[] = [
    makeReading({
      key: "hotspot",
      label: "Transformer hot-spot",
      asset: "transformer",
      value: state.hotspot_c,
      unit: "°C",
      limit: HOTSPOT_LIMIT_C,
      limitLabel: `limit ${HOTSPOT_LIMIT_C.toFixed(0)} °C`,
      warnAt: HOTSPOT_WARN_C,
      breachAt: HOTSPOT_LIMIT_C,
      fraction: (v) => (v - 60) / (HOTSPOT_LIMIT_C - 60),
      vetoCode: "VETO_HOTSPOT",
      note: "IEC 60076-7 winding hot-spot (worst case)",
    }),
    makeReading({
      key: "line_b",
      label: "Feeder Line B",
      asset: "line_b",
      value: state.line_b_fault ? FEEDER_LIMIT_PU : state.line_b_pu,
      unit: "pu",
      limit: FEEDER_LIMIT_PU,
      limitLabel: "limit 1.00 pu",
      warnAt: LINE_WARN_PU,
      breachAt: state.line_b_fault ? FEEDER_LIMIT_PU : FEEDER_LIMIT_PU + 1e-9,
      vetoCode: "VETO_LINE_B_AMPACITY",
      note: state.line_b_fault ? "Line B faulted (modeled) — reroute required" : "Ampacity 700 kVA feeder",
    }),
    makeReading({
      key: "line_c",
      label: "Feeder Line C",
      asset: "line_c",
      value: state.line_c_pu,
      unit: "pu",
      limit: FEEDER_LIMIT_PU,
      limitLabel: "limit 1.00 pu",
      warnAt: LINE_WARN_PU,
      breachAt: FEEDER_LIMIT_PU + 1e-9,
      vetoCode: "VETO_LINE_C_AMPACITY",
      note: "Ampacity 450 kVA feeder (reroute target)",
    }),
    makeReading({
      key: "tank",
      label: "Water tank level",
      asset: "tank",
      value: state.tank_m,
      unit: "m",
      limit: state.tank_min_m,
      limitLabel: `min ${state.tank_min_m.toFixed(1)} m`,
      warnAt: tankWarnFloor,
      breachAt: state.tank_min_m,
      higherIsWorse: false,
      fraction: (v) => v / Math.max(0.1, state.tank_max_m),
      vetoCode: "VETO_TANK_MIN",
      note: "Town reserve, 25 m² tank",
    }),
    makeReading({
      key: "bess_soc",
      label: "BESS state of charge",
      asset: "battery",
      value: state.bess_soc,
      unit: "",
      limit: BESS_SOC_MIN,
      limitLabel: `min ${BESS_SOC_MIN.toFixed(2)}`,
      warnAt: BESS_SOC_WARN,
      breachAt: BESS_SOC_MIN,
      higherIsWorse: false,
      fraction: (v) => v,
      vetoCode: "VETO_BESS_LIMIT",
      note: "1 MWh battery, floor 0.15",
    }),
    makeReading({
      key: "bess_kw",
      label: "BESS power",
      asset: "battery",
      value: Math.abs(state.bess_kw),
      unit: "kW",
      limit: BESS_MAX_KW,
      limitLabel: `±${BESS_MAX_KW.toFixed(0)} kW`,
      warnAt: BESS_MAX_KW * 0.9,
      breachAt: BESS_MAX_KW + 1e-9,
      vetoCode: "VETO_BESS_LIMIT",
      note: state.bess_kw > 0 ? "discharging" : state.bess_kw < 0 ? "charging" : "idle",
    }),
    makeReading({
      key: "import",
      label: "Grid import",
      asset: null,
      value: state.import_kw,
      unit: "kW",
      limit: importLimit,
      limitLabel:
        opts.importLimitKw && opts.importLimitKw > 0
          ? `limit ${importLimit.toFixed(0)} kW`
          : "no scenario cap",
      warnAt: importLimit * 0.9,
      breachAt: importLimit + 1e-9,
      vetoCode: "VETO_IMPORT_LIMIT",
      note: state.outage_active ? "outage active — import 0 (islanded)" : "Scenario import cap",
    }),
    makeReading({
      key: "gen_fuel",
      label: "Generator fuel",
      asset: "generator",
      value: state.gen_fuel_hours,
      unit: "h",
      limit: GEN_LOW_FUEL_H,
      limitLabel: `low < ${GEN_LOW_FUEL_H.toFixed(1)} h`,
      warnAt: GEN_LOW_FUEL_H,
      breachAt: 1e-9,
      higherIsWorse: false,
      fraction: (v) => v / Math.max(1, state.gen_fuel_hours || 8),
      vetoCode: null,
      note: state.gen_active
        ? `ATS on, burning 1 h/sim-h (${state.gen_kw.toFixed(0)} kW)`
        : "Standby (utility bus)",
    }),
    makeReading({
      key: "bus_voltage",
      label: "Bus voltage",
      asset: null,
      value: state.bus_voltage_pu,
      unit: "pu",
      limit: BUS_VOLTAGE_WARN_PU,
      limitLabel: `warn < ${BUS_VOLTAGE_WARN_PU.toFixed(2)} pu`,
      warnAt: BUS_VOLTAGE_WARN_PU,
      breachAt: BUS_VOLTAGE_MIN_PU,
      higherIsWorse: false,
      fraction: (v) => (v - 0.8) / (1.05 - 0.8),
      vetoCode: null,
      note: "Gantry busbars flash amber < 0.95 pu",
    }),
  ];

  // Override: when generator is NOT active, fuel status is always ok (standby).
  const genFuel = readings.find((r) => r.key === "gen_fuel");
  if (genFuel && !state.gen_active) {
    genFuel.status = "ok";
    genFuel.vetoCode = null;
    genFuel.fill = 0;
    genFuel.margin = genFuel.limit;
  }

  return readings;
}

/** Map of 3D asset → worst status across its readings (Task 2 consumers). */
export function guardrailAssetStatuses(
  readings: GuardrailReading[],
): Partial<Record<GuardrailAsset, GuardrailStatus>> {
  const rank: Record<GuardrailStatus, number> = { ok: 0, warn: 1, breach: 2 };
  const out: Partial<Record<GuardrailAsset, GuardrailStatus>> = {};
  for (const r of readings) {
    if (!r.asset) continue;
    const prev = out[r.asset];
    if (!prev || rank[r.status] > rank[prev]) out[r.asset] = r.status;
  }
  return out;
}

/** Convenience: derive the 3D asset status map straight from a state snapshot. */
export function guardrailAssetStatusesFromState(
  state: MicrogridState,
  opts: GuardrailOptions = {},
): Partial<Record<GuardrailAsset, GuardrailStatus>> {
  return guardrailAssetStatuses(computeGuardrails(state, opts));
}

/** Worst status across all readings (drives the panel summary pill). */
export function worstGuardrailStatus(readings: GuardrailReading[]): GuardrailStatus {
  const rank: Record<GuardrailStatus, number> = { ok: 0, warn: 1, breach: 2 };
  return readings.reduce<GuardrailStatus>(
    (worst, r) => (rank[r.status] > rank[worst] ? r.status : worst),
    "ok",
  );
}
