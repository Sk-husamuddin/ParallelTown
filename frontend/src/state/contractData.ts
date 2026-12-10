/**
 * contractData — the single frontend bridge to `contract/api_contract.json`.
 *
 * Every preset, guardrail limit and expected-story string shown in the UI is
 * read from this file's exports so the frontend can never drift from the
 * contract ("the contract wins"). No data is invented here: we only re-shape
 * fields that already exist in the contract JSON.
 */

import contractJson from "../../../contract/api_contract.json";

export interface ContractScenario {
  scenario_id: string;
  category?: string;
  parameters?: Record<string, number | boolean | string | Record<string, unknown>>;
  expected?: string;
}

export const CONTRACT = contractJson as unknown as {
  meta: { version: string; locked: string; name: string };
  constants: {
    hotspot_limit_c: number;
    transformer_kw_basis: number;
    feeder_rating_kva: { line_b: number; line_c: number };
    tank: { max_m: number; min_m: number; area_m2: number; q_pump_max_m3s: number; q_draw_m3s: number };
    bess: { energy_kwh: number; eta_chg: number; eta_dis: number; max_kw: number };
    generator: { kw: number; fuel_start_h: number; burn_h_per_sim_h_when_active: number };
    solar: { peak_kw: number };
    clock: { allowed_sim_speeds: number[]; default_sim_speed: number };
  };
  scenarios: ContractScenario[];
  veto_codes: Record<string, string>;
};

/** Operational scenarios (the 5 canonical ids) in contract order. */
export const CONTRACT_SCENARIOS: ContractScenario[] = CONTRACT.scenarios.filter(
  (s) => !s.scenario_id.startsWith("trap_"),
);

export function contractScenarioById(scenarioId: string): ContractScenario | null {
  return CONTRACT.scenarios.find((s) => s.scenario_id === scenarioId) ?? null;
}

/** Contract constants used by the Physics Lab guardrail gauges. */
export const HOTSPOT_LIMIT_C = CONTRACT.constants.hotspot_limit_c; // 105.0
export const BESS_MAX_KW = CONTRACT.constants.bess.max_kw; // 400
export const BESS_ENERGY_KWH = CONTRACT.constants.bess.energy_kwh; // 1000
export const GEN_FUEL_START_H = CONTRACT.constants.generator.fuel_start_h; // 8.0
export const GEN_LOW_FUEL_H = 2.0; // gen_status_beacon "Low Fuel" breakpoint (visual_thresholds)
export const GEN_BURN_H_PER_SIM_H =
  CONTRACT.constants.generator.burn_h_per_sim_h_when_active; // 1.0
export const FEEDER_LIMIT_PU = 1.0; // feeder rating → 1.00 pu (Feeder Overload breakpoint)
export const LINE_WARN_PU = 0.9; // "Margin" amber breakpoint (visual_thresholds)
export const BESS_SOC_MIN = 0.15; // MicrogridState.bess_soc schema minimum
export const BESS_SOC_WARN = 0.25; // BESS SoC bar amber breakpoint (visual_thresholds)
export const BUS_VOLTAGE_WARN_PU = 0.95; // gantry_busbars flash amber below 0.95
export const BUS_VOLTAGE_MIN_PU = 0.85; // MicrogridState.bus_voltage_pu schema minimum
export const IMPORT_LIMIT_SCHEMA_MAX = 1000; // MicrogridState.import_kw schema maximum
export const HOTSPOT_WARN_C = 95.0; // Transformer Core Glow warm band starts at 95 C
export const VETO_CODES = CONTRACT.veto_codes;
