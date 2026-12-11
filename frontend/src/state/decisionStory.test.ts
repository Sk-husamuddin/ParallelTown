import { describe, expect, it } from "vitest";
import type { ManagerBriefing, MicrogridState, PlanResponse } from "@/models/contract";
import { buildDecisionStory, describeActionOneLine, formatPhysicsCheckReason } from "./decisionStory";

const baseState: MicrogridState = {
  scenario_id: "heatwave",
  tile_id: "LIVE",
  timestamp_sim_min: 12,
  ambient_c: 44.0,
  top_oil_c: 86.0,
  hotspot_c: 102.4,
  load_pu: 0.92,
  bus_voltage_pu: 0.97,
  tank_m: 5.2,
  tank_min_m: 2.4,
  tank_max_m: 8.0,
  pump_pct: 1.0,
  intake_restricted: false,
  water_pump_kw: 35.0,
  ev_raw_kw: 460.0,
  ev_throttle_pct: 0.0,
  ev_hub_kw: 460.0,
  cold_storage_curtailed: false,
  cold_storage_kw: 120.0,
  hospital_kw: 150.0,
  clinic_telecom_kw: 80.0,
  homes_kw: 220.0,
  homes_curtail_pct: 0.0,
  school_kw: 60.0,
  school_curtail_pct: 0.0,
  bus_demand_kw: 1125.0,
  solar_kw: 80.0,
  bess_kw: 0.0,
  bess_soc: 0.82,
  outage_active: false,
  gen_active: false,
  gen_kw: 0.0,
  gen_fuel_hours: 8.0,
  import_kw: 1045.0,
  line_b_pu: 0.96,
  line_c_pu: 0.88,
  line_b_fault: false,
  aging_factor: 1.6,
  verdict: "approved",
  sim_hour: 16.75,
  storm_intensity: 0.0,
};

const makeTile = (
  actionId: PlanResponse["tiles"][number]["action_id"],
  label: string,
  verdict: "approved" | "vetoed",
  bessKw: number,
  evPct: number,
  peakHotspotC: number,
  ensKwh: number,
  vetoReason: string | null = null,
): PlanResponse["tiles"][number] => ({
  action_id: actionId,
  label,
  source: actionId === "plan_B" ? "llm" : "grid",
  parameters: {
    bess_kw: bessKw,
    ev_throttle_pct: evPct,
    cold_storage_curtailed: false,
    pump_pct: 1.0,
    homes_curtail_pct: 0.0,
    school_curtail_pct: 0.0,
    reroute_to_line_c: false,
  },
  nominal_result: {
    peak_hotspot_c: peakHotspotC - 1.5,
    max_line_b_pu: 0.9,
    max_line_c_pu: 0.85,
    min_voltage_pu: 0.96,
    min_tank_m: 4.8,
    energy_not_served_kwh: ensKwh,
  },
  worst_case_result: {
    peak_hotspot_c: peakHotspotC,
    max_line_b_pu: 0.95,
    max_line_c_pu: 0.88,
    min_voltage_pu: 0.95,
    min_tank_m: 4.7,
    energy_not_served_kwh: ensKwh,
  },
  verdict,
  veto_reason: vetoReason,
  score: 0,
  timeline: [],
  final_state: { ...baseState, tile_id: actionId },
});

const samplePlan: PlanResponse = {
  replay_id: "rep_heat01",
  scenario_id: "heatwave",
  total_candidates_evaluated: 100,
  compute_ms: 42.5,
  selected_action_id: "plan_B",
  selected_tile: makeTile("plan_B", "Battery 240 kW + EV 20%", "approved", 240, 0.2, 104.2, 23.0),
  requires_manager_approval: false,
  explanation: "Selected plan_B within 105 C limit.",
  tiles: [
    makeTile("plan_A", "Do nothing", "vetoed", 0, 0, 108.9, 0.0, "VETO_HOTSPOT"),
    makeTile("plan_B", "Battery 240 kW + EV 20%", "approved", 240, 0.2, 104.2, 23.0),
    makeTile("plan_C", "Battery 150 kW + EV 35%", "approved", 150, 0.35, 103.1, 40.3),
    makeTile("plan_D", "Battery 240 kW + EV 35%", "approved", 240, 0.35, 102.0, 40.3),
    makeTile("plan_E", "Small battery", "vetoed", 80, 0.1, 106.8, 11.5, "VETO_HOTSPOT"),
    makeTile("plan_F", "Battery 240 kW + EV 10%", "vetoed", 240, 0.1, 105.3, 11.5, "VETO_HOTSPOT"),
    makeTile("plan_G", "Charge battery", "vetoed", -100, 0, 111.0, 0.0, "VETO_HOTSPOT"),
    makeTile("LIVE", "Live grid state", "approved", 0, 0, 104.0, 0.0),
  ],
  trace: [
    {
      n: 1,
      stage: "detect",
      title: "Forecast breach detected",
      detail: "Heatwave pushes transformer hotspot to 108.9 C.",
      elapsed_ms: 3.1,
      counts: {},
      highlight_action_ids: ["plan_A"],
    },
    {
      n: 2,
      stage: "generate",
      title: "Generated 100 candidate plans",
      detail: "Tested battery, EV throttle, cold storage and pump levers.",
      elapsed_ms: 10.2,
      counts: { candidates: 100 },
      highlight_action_ids: [],
    },
    {
      n: 5,
      stage: "guardrail",
      title: "Guardrail checked all runs",
      detail: "Vetoed 71 plans; 29 passed.",
      elapsed_ms: 38.0,
      counts: { approved: 29, vetoed: 71, VETO_HOTSPOT: 71 },
      highlight_action_ids: ["plan_A"],
    },
  ],
};

const sampleBriefing: ManagerBriefing = {
  briefing_id: "a1b2c3d4",
  replay_id: "rep_heat01",
  created_sim_min: 12,
  trigger: { kind: "event", event_id: "heatwave", text: "Heatwave triggered" },
  problem: {
    summary: "If nothing is done: transformer reaches 108.9 C (limit 105 C).",
    worst_case_peak_hotspot_c: 108.9,
    limit_c: 105,
    minutes_to_breach: 6,
    at_risk: ["transformer"],
  },
  options: [],
  decision: { selected_action_id: "plan_B", why: ["Fits thermal limit"], rejected: [] },
  steps: [{ n: 1, text: "Discharge battery 240 kW" }],
  approval: {
    required: false,
    status: "not_required",
    channels: ["dashboard"],
    deadline_real_s: null,
    responded_by: null,
    fallback: { action_id: "plan_C", emergency_override: false, policy: "Backup plan_C." },
  },
  narration_source: "template",
};

describe("decisionStory Phase 1 builder", () => {
  it("builds Stages 1-6 strictly from real backend data", () => {
    const story = buildDecisionStory({
      plan: samplePlan,
      briefing: sampleBriefing,
      liveState: baseState,
    });

    expect(story.detect.sentence).toContain("108.9 C");
    expect(story.impact.metrics[0].alert).toBe(true);
    expect(story.agents.views.map((a) => a.id)).toEqual([
      "grid",
      "water",
      "hydro",
      "demand",
    ]);
    expect(story.futures.items).toHaveLength(8);
    expect(story.futures.items[1].source).toBe("llm");
    expect(story.physics.approvedCount).toBe(29);
    expect(story.physics.vetoedCount).toBe(71);
    expect(formatPhysicsCheckReason(samplePlan.tiles[0])).toContain(
      "Rejected: hotspot 108.9 °C > limit 105.0 °C.",
    );
    expect(story.winner.hasApprovedPlan).toBe(true);
    expect(story.winner.selectedActionId).toBe("plan_B");
    expect(story.winner.rankedApproved.map((r) => r.actionId)).toEqual([
      "plan_B",
      "plan_C",
      "plan_D",
    ]);

    // Phase 2: Before vs After Result Cards + Protected Critical Loads line
    expect(story.comparison.available).toBe(true);
    expect(story.comparison.hasApprovedPlan).toBe(true);
    const hotspotMetric = story.comparison.metrics.find((m) => m.key === "hotspot");
    expect(hotspotMetric?.doNothingValue).toBeCloseTo(108.9, 1);
    expect(hotspotMetric?.chosenValue).toBeCloseTo(104.2, 1);
    expect(hotspotMetric?.direction).toBe("down");
    expect(story.comparison.protectedLoadsLine).toContain("Tier 1 never curtailed");
  });

  it("extracts LLM-generated candidate proposals into Stage 4 futures", () => {
    const withLlm: PlanResponse = {
      ...samplePlan,
      llm_evidence: {
        status: "ok",
        summary: {
          proposed: 2,
          refused_bounds: 0,
          duplicates: 0,
          vetoed: 1,
          approved: 1,
          in_top3: 1,
          mean_abs_error: { peak_hotspot_c: 0.4, max_line_pu: 0.02, min_tank_m: 0.1 },
        },
        proposals: [
          {
            proposal_id: "llm_1",
            source: "llm",
            levers: { bess_kw: 240, ev_throttle_pct: 0.2 },
            rationale: "Discharge battery and trim EV load",
            predicted: { peak_hotspot_c: 104, max_line_pu: 0.94, min_tank_m: 4.8 },
            bounds: { status: "pass", reason: null },
            dedupe: { status: "kept", duplicate_of: null },
            nominal: { peak_hotspot_c: 102.7, max_line_pu: 0.9, min_tank_m: 4.8, ens_kwh: 23 },
            worst: { peak_hotspot_c: 104.2, max_line_pu: 0.95, min_tank_m: 4.7, ens_kwh: 23, verdict: "approved", veto_code: null, first_breach: null },
            rank: { rank_key: [23, 60, 104.2], position: 1, in_top3: true },
            prediction_error: { peak_hotspot_c: 0.2, max_line_pu: 0.01, min_tank_m: -0.1 },
          },
        ],
        exchange: {
          model: "openai/gpt-oss-120b",
          latency_ms: 420,
          prompt_summary: "heatwave",
          raw_response: "[]",
          parse_status: "ok",
        },
      },
    };
    const story = buildDecisionStory({ plan: withLlm, liveState: baseState });
    expect(story.futures.llmCandidates).toHaveLength(1);
    expect(story.futures.llmCandidates[0].statusLabel).toBe("Approved");
    expect(story.futures.llmCandidates[0].inTop3).toBe(true);
    expect(story.futures.llmSummary?.model).toBe("openai/gpt-oss-120b");
  });

  it("handles a zero-approved-plan case cleanly with blocking constraints and fallback", () => {
    const allVetoedPlan: PlanResponse = {
      ...samplePlan,
      selected_action_id: null,
      tiles: samplePlan.tiles.map((t) =>
        t.action_id === "LIVE"
          ? t
          : { ...t, verdict: "vetoed", veto_reason: "VETO_HOTSPOT" },
      ),
    };
    const story = buildDecisionStory({ plan: allVetoedPlan, liveState: baseState });
    expect(story.winner.hasApprovedPlan).toBe(false);
    expect(story.winner.blockingConstraints.length).toBeGreaterThan(0);
    expect(story.winner.fallbackNote.length).toBeGreaterThan(0);
    expect(describeActionOneLine(samplePlan.tiles[0])).toContain("Do nothing");
  });
});
