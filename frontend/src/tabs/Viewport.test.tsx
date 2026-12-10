/**
 * Viewport tests — tile text budget and veto mark checks.
 * Tests that each viewport tile contains at most 4 elements,
 * vetoed tiles show an icon, and selected tiles have a border.
 */

/// <reference types="@testing-library/jest-dom" />

import { describe, it, expect } from "vitest";
import { render, fireEvent } from "@testing-library/react";
import { Viewport } from "@/scene/Viewport";
import type { MicrogridState, CandidatePlan } from "@/models/contract";

function makeState(overrides: Partial<MicrogridState> = {}): MicrogridState {
  return {
    scenario_id: "test",
    tile_id: "plan_A",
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
    ev_throttle_pct: 0.0,
    ev_hub_kw: 160,
    cold_storage_curtailed: false,
    cold_storage_kw: 120,
    hospital_kw: 150,
    clinic_telecom_kw: 80,
    homes_kw: 220,
    homes_curtail_pct: 0.0,
    school_kw: 60,
    school_curtail_pct: 0.0,
    bus_demand_kw: 825,
    solar_kw: 220,
    bess_kw: -50,
    bess_soc: 0.82,
    outage_active: false,
    gen_active: false,
    gen_kw: 0,
    gen_fuel_hours: 8,
    import_kw: 655,
    line_b_pu: 0.67,
    line_c_pu: 0.67,
    line_b_fault: false,
    aging_factor: 0.26,
    verdict: "approved",
    sim_hour: 14.85,
    storm_intensity: 0.0,
    ...overrides,
  };
}

function makeTile(overrides: Partial<CandidatePlan> = {}): CandidatePlan {
  return {
    action_id: "plan_C",
    label: "plan_C",
    parameters: {
      bess_kw: 0,
      ev_throttle_pct: 0,
      cold_storage_curtailed: false,
      pump_pct: 0,
      homes_curtail_pct: 0,
      school_curtail_pct: 0,
      reroute_to_line_c: false,
    },
    nominal_result: {
      peak_hotspot_c: 0,
      max_line_b_pu: 0,
      max_line_c_pu: 0,
      min_voltage_pu: 0,
      min_tank_m: 0,
      energy_not_served_kwh: 0,
    },
    worst_case_result: {
      peak_hotspot_c: 0,
      max_line_b_pu: 0,
      max_line_c_pu: 0,
      min_voltage_pu: 0,
      min_tank_m: 0,
      energy_not_served_kwh: 0,
    },
    verdict: "vetoed",
    veto_reason: "VETO_HOTSPOT: worst-case hot-spot above 105 C",
    score: 0,
    timeline: [],
    final_state: makeState(),
    ...overrides,
  };
}

describe("Viewport tile text budget", () => {
  it("renders at most 4 text elements per tile", () => {
    const { container } = render(
      <Viewport
        index={0}
        tileId="plan_A"
        state={makeState()}
        selected={false}
        isVetoed={false}
        worstCaseHotspot={undefined}
      />
    );

    // Count only leaf elements (elements with no child elements that have text)
    const allElements = Array.from(
      container.querySelectorAll("span, div")
    );
    const textElements = allElements.filter(
      (el) =>
        el.textContent?.trim().length > 0 &&
        !Array.from(el.children).some(
          (child) => child.textContent?.trim().length > 0
        )
    );

    // Label chip + verdict pill + hotspot number + limit text = max 4
    expect(textElements.length).toBeLessThanOrEqual(4);
  });

  it("vetoed tile shows veto mark", () => {
    const { getByText } = render(
      <Viewport
        index={0}
        tileId="plan_C"
        state={makeState({ verdict: "vetoed" })}
        selected={false}
        isVetoed={true}
        worstCaseHotspot={106.5}
      />
    );

    expect(getByText("✕ Vetoed")).toBeInTheDocument();
  });

  it("vetoed tile shows veto code on hover", () => {
    const { container, getByText } = render(
      <Viewport
        index={0}
        tileId="plan_C"
        state={makeState({ verdict: "vetoed" })}
        selected={false}
        isVetoed={true}
        worstCaseHotspot={106.5}
        tile={makeTile()}
      />
    );

    // Trigger hover to show tooltip with veto code
    const viewport = container.firstChild as HTMLElement;
    fireEvent.mouseEnter(viewport);

    expect(getByText(/VETO_HOTSPOT/)).toBeInTheDocument();
  });

  it("tooltip battery value has no stray $", () => {
    const { container } = render(
      <Viewport
        index={0}
        tileId="plan_A"
        state={makeState({ bess_kw: 240 })}
        selected={false}
        isVetoed={false}
        worstCaseHotspot={undefined}
      />
    );

    // Trigger hover to show tooltip
    const viewport = container.firstChild as HTMLElement;
    fireEvent.mouseEnter(viewport);

    // Battery line should read "bess 240 kW" — never "$240 kW"
    const tooltip = container.querySelector(
      "div.absolute.bottom-2.right-2"
    );
    expect(tooltip).not.toBeNull();
    expect(tooltip?.textContent).not.toContain("$");
    expect(tooltip?.textContent).toContain("bess 240 kW");
  });

  it("LIVE tile reads LIVE in verdict badge", () => {
    const { container, getAllByText } = render(
      <Viewport
        index={7}
        tileId="LIVE"
        state={makeState({ tile_id: "LIVE" })}
        selected={false}
        isVetoed={false}
        worstCaseHotspot={undefined}
      />
    );

    // Both the label chip and verdict badge read "LIVE" for the LIVE tile
    const liveTexts = getAllByText("LIVE");
    expect(liveTexts.length).toBeGreaterThanOrEqual(1);
    // Neither should read "viewport_8"
    expect(container.textContent).not.toContain("viewport_8");
  });

  it("LIVE tile shows LIVE badge", () => {
    const { container } = render(
      <Viewport
        index={7}
        tileId="LIVE"
        state={makeState({ tile_id: "LIVE" })}
        selected={false}
        isVetoed={false}
        worstCaseHotspot={undefined}
      />
    );

    // The LIVE badge is the span with green background
    const liveBadge = Array.from(
      container.querySelectorAll("span")
    ).find((el) => {
      const cls = el.className || "";
      return (
        cls.includes("bg-[#10B981]") &&
        el.textContent?.trim() === "LIVE"
      );
    });

    expect(liveBadge).not.toBeNull();
    expect((liveBadge as HTMLElement).textContent).toBe("LIVE");
  });

  it("selected tile has green border", () => {
    const { container } = render(
      <Viewport
        index={0}
        tileId="plan_A"
        state={makeState()}
        selected={true}
        isVetoed={false}
        worstCaseHotspot={undefined}
      />
    );

    const viewport = container.firstChild as HTMLElement;
    expect(viewport).toHaveStyle("box-shadow: 0 0 0 2px #10B981");
  });
});
