import { describe, it, expect } from "vitest";
import { DEFAULT_BASE_STATE } from "@/components/TrajectoryPlayer";
import {
  computeGuardrails,
  guardrailAssetStatuses,
  guardrailAssetStatusesFromState,
  worstGuardrailStatus,
} from "./guardrails";
import type { MicrogridState } from "@/models/contract";

const state = (over: Partial<MicrogridState>): MicrogridState => ({
  ...DEFAULT_BASE_STATE,
  ...over,
});

describe("computeGuardrails — statuses derive from contract breakpoints", () => {
  it("baseline state is all-ok", () => {
    const readings = computeGuardrails(state({}));
    expect(worstGuardrailStatus(readings)).toBe("ok");
    const hotspot = readings.find((r) => r.key === "hotspot");
    expect(hotspot?.limit).toBe(105);
    expect(hotspot?.status).toBe("ok");
    expect(hotspot?.asset).toBe("transformer");
  });

  it("hotspot warns at the 95 C warm band and breaches above 105 C", () => {
    const warn = computeGuardrails(state({ hotspot_c: 99.2 })).find(
      (r) => r.key === "hotspot",
    );
    expect(warn?.status).toBe("warn");
    const breach = computeGuardrails(state({ hotspot_c: 105.1 })).find(
      (r) => r.key === "hotspot",
    );
    expect(breach?.status).toBe("breach");
    expect(breach?.vetoCode).toBe("VETO_HOTSPOT");
  });

  it("lines warn between 0.90 and 1.00 pu and breach above 1.00 pu", () => {
    const warn = computeGuardrails(state({ line_c_pu: 0.95 })).find(
      (r) => r.key === "line_c",
    );
    expect(warn?.status).toBe("warn");
    const breach = computeGuardrails(state({ line_c_pu: 2.391 })).find(
      (r) => r.key === "line_c",
    );
    expect(breach?.status).toBe("breach");
    expect(breach?.vetoCode).toBe("VETO_LINE_C_AMPACITY");
  });

  it("a faulted Line B reads as breach", () => {
    const reading = computeGuardrails(state({ line_b_fault: true })).find(
      (r) => r.key === "line_b",
    );
    expect(reading?.status).toBe("breach");
  });

  it("tank warns near the 2.4 m minimum and breaches below it", () => {
    const warn = computeGuardrails(state({ tank_m: 2.65 })).find(
      (r) => r.key === "tank",
    );
    expect(warn?.status).toBe("warn");
    const breach = computeGuardrails(state({ tank_m: 2.15 })).find(
      (r) => r.key === "tank",
    );
    expect(breach?.status).toBe("breach");
    expect(breach?.vetoCode).toBe("VETO_TANK_MIN");
  });

  it("BESS SoC warns below 0.25 and breaches below the 0.15 schema floor", () => {
    const warn = computeGuardrails(state({ bess_soc: 0.2 })).find(
      (r) => r.key === "bess_soc",
    );
    expect(warn?.status).toBe("warn");
    const breach = computeGuardrails(state({ bess_soc: 0.149 })).find(
      (r) => r.key === "bess_soc",
    );
    expect(breach?.status).toBe("breach");
  });

  it("import uses the scenario import_limit_kw as its cap", () => {
    const opts = { importLimitKw: 550 };
    const warn = computeGuardrails(state({ import_kw: 520 }), opts).find(
      (r) => r.key === "import",
    );
    expect(warn?.status).toBe("warn");
    expect(warn?.limit).toBe(550);
    const breach = computeGuardrails(state({ import_kw: 560 }), opts).find(
      (r) => r.key === "import",
    );
    expect(breach?.status).toBe("breach");
    expect(breach?.vetoCode).toBe("VETO_IMPORT_LIMIT");
  });

  it("generator fuel warns under 2.0 h only while active, standby otherwise", () => {
    const low = computeGuardrails(
      state({ gen_active: true, outage_active: true, gen_fuel_hours: 1.4 }),
    ).find((r) => r.key === "gen_fuel");
    expect(low?.status).toBe("warn");
    const standby = computeGuardrails(
      state({ gen_active: false, gen_fuel_hours: 1.0 }),
    ).find((r) => r.key === "gen_fuel");
    expect(standby?.status).toBe("ok");
    expect(standby?.note).toContain("Standby");
  });
});

describe("guardrail asset mapping (Task 2)", () => {
  it("maps readings to the five highlightable 3D assets", () => {
    const statuses = guardrailAssetStatusesFromState(
      state({ hotspot_c: 102.4, tank_m: 2.5, gen_active: true, gen_fuel_hours: 1.2 }),
    );
    expect(statuses.transformer).toBe("warn");
    expect(statuses.tank).toBe("warn");
    expect(statuses.generator).toBe("warn");
    expect(statuses.battery).toBe("ok");
  });

  it("keeps the worst status when several readings share an asset", () => {
    const statuses = guardrailAssetStatuses([
      { key: "a", label: "", asset: "battery", value: 0, unit: "", limit: 1, limitLabel: "", margin: 0, fill: 0, status: "warn", vetoCode: null, note: "" },
      { key: "b", label: "", asset: "battery", value: 0, unit: "", limit: 1, limitLabel: "", margin: 0, fill: 0, status: "breach", vetoCode: null, note: "" },
    ]);
    expect(statuses.battery).toBe("breach");
  });
});
