import { describe, it, expect } from "vitest";
import { DEFAULT_BASE_STATE } from "@/components/TrajectoryPlayer";
import {
  SCENARIO_PRESETS,
  allPresetStagesValid,
  buildStateFromContractScenario,
  presetById,
  scenarioImportLimitKw,
  stageExpectedStory,
} from "./scenarioPresets";
import { contractScenarioById, CONTRACT } from "./contractData";

describe("scenarioPresets — every preset maps to real contract scenarios", () => {
  it("resolves every preset stage to a contract scenario with an expected story", () => {
    expect(allPresetStagesValid()).toBe(true);
    for (const preset of SCENARIO_PRESETS) {
      for (const stageId of preset.stages) {
        const sc = contractScenarioById(stageId);
        expect(sc, `${stageId} missing from contract`).not.toBeNull();
        expect(sc?.expected?.length ?? 0).toBeGreaterThan(0);
      }
    }
  });

  it("compound_disaster runs the contract scenarios Storm > Line fault > Outage", () => {
    const preset = presetById("compound_disaster");
    expect(preset.stages).toEqual(["storm", "line_b_fault", "blackout"]);
  });

  it("preset names keep their requested visual cues", () => {
    expect(presetById("heatwave").hud.ambient).toBe(true);
    expect(presetById("outage_fuel").hud.fuel).toBe(true);
    expect(presetById("monsoon_pump").hud.water).toBe(true);
  });

  it("expected stories come from the contract, never invented", () => {
    expect(stageExpectedStory("heatwave")).toBe(
      contractScenarioById("heatwave")?.expected,
    );
    expect(stageExpectedStory("not_a_scenario")).toBeNull();
  });
});

describe("buildStateFromContractScenario — contract parameters → MicrogridState", () => {
  it("storm preset applies storm_intensity 0.9, restricted intake and low tank", () => {
    const { state, importLimitKw } = buildStateFromContractScenario(
      "storm",
      DEFAULT_BASE_STATE,
    );
    const p = contractScenarioById("storm")!.parameters as Record<string, number | boolean>;
    expect(state.storm_intensity).toBe(p.storm_intensity);
    expect(state.intake_restricted).toBe(p.intake_restricted);
    expect(state.tank_m).toBeCloseTo(p.tank_m as number, 5);
    expect(state.sim_hour).toBeCloseTo(p.start_hour as number, 5);
    expect(importLimitKw).toBe(p.import_limit_kw);
  });

  it("blackout preset islands the bus, starts the generator with 8 h of fuel", () => {
    const { state } = buildStateFromContractScenario("blackout", DEFAULT_BASE_STATE);
    expect(state.outage_active).toBe(true);
    expect(state.gen_active).toBe(true);
    expect(state.gen_kw).toBe(150); // contract formulas.generator
    expect(state.import_kw).toBe(0); // contract formulas.import_kw
    expect(state.gen_fuel_hours).toBe(8.0); // gen fuel_start_h
  });

  it("line_b_fault preset zeroes Line B and reroutes the load onto Line C", () => {
    const { state } = buildStateFromContractScenario("line_b_fault", DEFAULT_BASE_STATE);
    expect(state.line_b_fault).toBe(true);
    expect(state.line_b_pu).toBe(0);
    // (S + 81) / 450 with no reroute relief — matches the contract's veto note (2.391 pu)
    expect(state.line_c_pu).toBeGreaterThan(1.0);
  });

  it("heatwave preset starts at 43 C ambient / 102.4 C hotspot", () => {
    const { state } = buildStateFromContractScenario("heatwave", DEFAULT_BASE_STATE);
    const p = contractScenarioById("heatwave")!.parameters as Record<string, number>;
    expect(state.ambient_c).toBe(p.ambient_c);
    expect(state.hotspot_c).toBe(p.start_hotspot_c);
  });

  it("returns the base state untouched for an unknown scenario id", () => {
    const { state } = buildStateFromContractScenario("nope", DEFAULT_BASE_STATE);
    expect(state).toBe(DEFAULT_BASE_STATE);
  });

  it("keeps contract constants reachable for the guardrail engine", () => {
    expect(CONTRACT.constants.hotspot_limit_c).toBe(105);
    expect(scenarioImportLimitKw("storm")).toBe(550);
  });
});
