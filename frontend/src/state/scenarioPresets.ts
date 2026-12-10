/**
 * scenarioPresets — judge-facing scenario presets (Task 3).
 *
 * Each preset maps to one or more REAL contract scenarios
 * (`contract/api_contract.json` → `scenarios[]`). The requested preset names
 * map onto contract scenario ids like this:
 *
 *   heatwave          → contract scenario "heatwave"
 *   outage_fuel       → contract scenario "blackout"   (outage_active=true, generator on, fuel countdown)
 *   monsoon_pump      → contract scenario "storm"      (storm layer, river rise, tank dynamics)
 *   compound_disaster → contract scenarios ["storm", "line_b_fault", "blackout"] run as stages
 *
 * The compound sequence is a frontend orchestration of existing contract
 * scenarios — no new physics, no invented parameters. Preset story text comes
 * from the contract field `scenarios[].expected` (there is no `expected_story`
 * field in the contract — `expected` is the contract's name for it).
 */

import type { MicrogridState } from "@/models/contract";
import {
  contractScenarioById,
  CONTRACT_SCENARIOS,
  CONTRACT,
} from "./contractData";

export type ScenarioPresetId =
  | "baseline"
  | "heatwave"
  | "outage_fuel"
  | "monsoon_pump"
  | "compound_disaster";

export interface ScenarioPreset {
  id: ScenarioPresetId;
  label: string;
  blurb: string;
  /** Ordered contract scenario ids this preset runs on the live 3D model. */
  stages: string[];
  /** Scenario-specific HUD cues to render over the 3D viewport. */
  hud: {
    /** ambient temperature readout (heatwave). */
    ambient?: boolean;
    /** fuel-hours countdown (outage_fuel). */
    fuel?: boolean;
    /** river level + tank readout (monsoon_pump). */
    water?: boolean;
  };
  /** UI accent colour (reserved signal palette family). */
  accent: "cyan" | "amber" | "crimson" | "green";
}

export const SCENARIO_PRESETS: ScenarioPreset[] = [
  {
    id: "baseline",
    label: "Normal Day (Baseline)",
    blurb: "Routine afternoon, nominal demand, 220 kW solar.",
    stages: ["baseline"],
    hud: {},
    accent: "cyan",
  },
  {
    id: "heatwave",
    label: "Heatwave",
    blurb: "43 °C rising, EV surge — hot transformer glow + ambient readout.",
    stages: ["heatwave"],
    hud: { ambient: true },
    accent: "amber",
  },
  {
    id: "outage_fuel",
    label: "Outage & Fuel",
    blurb: "Town dims, hospital generator on, fuel-hours countdown.",
    stages: ["blackout"],
    hud: { fuel: true },
    accent: "crimson",
  },
  {
    id: "monsoon_pump",
    label: "Monsoon Pump",
    blurb: "Storm layer, river visibly higher, tank level in motion.",
    stages: ["storm"],
    hud: { water: true },
    accent: "cyan",
  },
  {
    id: "compound_disaster",
    label: "Compound Disaster",
    blurb: "Storm → Line fault → Outage, staged on the live 3D town.",
    stages: ["storm", "line_b_fault", "blackout"],
    hud: { ambient: true, fuel: true, water: true },
    accent: "crimson",
  },
];

export function presetById(id: ScenarioPresetId): ScenarioPreset {
  return SCENARIO_PRESETS.find((p) => p.id === id) ?? SCENARIO_PRESETS[0];
}

/** Compound stage strip labels (Task 3: Storm > Line fault > Outage). */
export const COMPOUND_STAGE_LABELS = ["Storm", "Line fault", "Outage"];

export function stageLabel(preset: ScenarioPreset, stageIndex: number): string {
  if (preset.id === "compound_disaster") {
    return COMPOUND_STAGE_LABELS[stageIndex] ?? `Stage ${stageIndex + 1}`;
  }
  return preset.label;
}

/**
 * The contract's own story for a stage — read from `scenarios[].expected`.
 * Returns null when the id is unknown so the UI never invents copy.
 */
export function stageExpectedStory(scenarioId: string): string | null {
  return contractScenarioById(scenarioId)?.expected ?? null;
}

/** Contract scenario `import_limit_kw` parameter (guardrail input). */
export function scenarioImportLimitKw(scenarioId: string): number | undefined {
  const params = contractScenarioById(scenarioId)?.parameters as
    | { import_limit_kw?: number }
    | undefined;
  return typeof params?.import_limit_kw === "number"
    ? params.import_limit_kw
    : undefined;
}

const num = (v: unknown, fallback: number): number =>
  typeof v === "number" && Number.isFinite(v) ? v : fallback;
const bool = (v: unknown, fallback: boolean): boolean =>
  typeof v === "boolean" ? v : fallback;

/**
 * Build a MicrogridState from a contract scenario's `parameters` block using
 * ONLY contract formulas (feeder_loading, import_kw, load_pu, bus_demand_kw,
 * generator). Used as the offline preview fallback when the backend preset
 * endpoints are unreachable — the numbers still originate from the contract.
 */
export function buildStateFromContractScenario(
  scenarioId: string,
  base: MicrogridState,
): { state: MicrogridState; importLimitKw?: number } {
  const sc = contractScenarioById(scenarioId);
  if (!sc || !sc.parameters) {
    return { state: base };
  }
  const p = sc.parameters as Record<string, unknown>;

  const ambientC = num(p.ambient_c, base.ambient_c);
  const hotspotC = num(p.start_hotspot_c, base.hotspot_c);
  const evRawKw = num(p.ev_raw_kw, base.ev_raw_kw);
  const bessSoc = num(p.bess_soc, base.bess_soc);
  const tankM = num(p.tank_m, base.tank_m);
  const intakeRestricted = bool(p.intake_restricted, base.intake_restricted);
  const outageActive = bool(p.outage_active, base.outage_active);
  const genActive = bool(p.gen_active, outageActive);
  const lineBFault = bool(p.line_b_fault, base.line_b_fault);
  const simHour = num(p.start_hour, base.sim_hour);
  const stormIntensity = num(p.storm_intensity, base.storm_intensity);
  const solarKw = num(p.solar_kw, base.solar_kw);
  const importLimitKw = scenarioImportLimitKw(scenarioId);

  // Contract formulas.bus_demand_kw: sum of consumer kW, hospital excluded
  // from the bus while gen_active == true.
  const hospitalKw = base.hospital_kw; // fixed 150 kW by schema
  const busDemandKw =
    base.homes_kw *
      (1 - num(p.homes_curtail_pct, base.homes_curtail_pct)) +
    base.school_kw *
      (1 - num(p.school_curtail_pct, base.school_curtail_pct)) +
    evRawKw +
    base.cold_storage_kw +
    base.water_pump_kw +
    (genActive ? 0 : hospitalKw);

  // Contract formulas.feeder_loading + import_kw + load_pu.
  const pNet = Math.abs(busDemandKw - solarKw - 0); // bess_kw starts at 0
  const sKva = pNet / 0.95;
  const lineBPu = lineBFault ? 0 : (0.68 * sKva) / 700;
  const lineCPu = lineBFault ? (sKva + 81) / 450 : (0.32 * sKva + 81) / 450;
  const importKw = outageActive ? 0 : pNet;
  const loadPu = importKw / 950.0;

  const state: MicrogridState = {
    ...base,
    scenario_id: scenarioId,
    tile_id: "LIVE",
    timestamp_sim_min: 0,
    ambient_c: ambientC,
    top_oil_c: Math.min(105, hotspotC - 8),
    hotspot_c: hotspotC,
    load_pu: loadPu,
    bus_voltage_pu: base.bus_voltage_pu,
    tank_m: tankM,
    tank_min_m: base.tank_min_m,
    tank_max_m: base.tank_max_m,
    pump_pct: intakeRestricted ? 0 : 1,
    intake_restricted: intakeRestricted,
    ev_raw_kw: evRawKw,
    ev_throttle_pct: 0,
    ev_hub_kw: evRawKw,
    homes_kw: base.homes_kw,
    homes_curtail_pct: 0,
    school_kw: base.school_kw,
    school_curtail_pct: 0,
    bus_demand_kw: busDemandKw,
    solar_kw: solarKw,
    bess_kw: 0,
    bess_soc: bessSoc,
    outage_active: outageActive,
    gen_active: genActive,
    gen_kw: genActive ? 150 : 0, // contract formulas.generator
    gen_fuel_hours: genActive
      ? num(p.fuel_hours, CONTRACT.constants.generator.fuel_start_h)
      : base.gen_fuel_hours,
    import_kw: importKw,
    line_b_pu: lineBPu,
    line_c_pu: lineCPu,
    line_b_fault: lineBFault,
    verdict: "approved",
    sim_hour: simHour % 24,
    storm_intensity: stormIntensity,
  };

  return { state, importLimitKw };
}

/** True when every stage of every preset resolves to a real contract scenario. */
export function allPresetStagesValid(): boolean {
  return SCENARIO_PRESETS.every((p) =>
    p.stages.every((id) => contractScenarioById(id) !== null),
  );
}

/** Canonical contract scenario list for pickers that list scenarios directly. */
export function contractScenarioSummaries() {
  return CONTRACT_SCENARIOS.map((s) => ({
    scenario_id: s.scenario_id,
    category: s.category ?? "",
    expected: s.expected ?? "",
  }));
}
