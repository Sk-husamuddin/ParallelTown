/**
 * Flow state machine tests.
 *
 * Walks IDLE -> PREVIEW -> CONFIRMED -> THINKING -> REVEAL -> DECISION -> APPLIED -> IDLE
 * and asserts each transition, plus trace advancement and the approval deadline.
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useFlowStore } from "./flowStore";
import type { PlanResponse, CandidatePlan, PlanTraceStep } from "@/models/contract";

function makeStep(n: number, stage: PlanTraceStep["stage"]): PlanTraceStep {
  return {
    n,
    stage,
    title: `stage ${n}`,
    detail: `detail ${n}`,
    elapsed_ms: n * 10,
    counts: { candidates: n },
    highlight_action_ids: [],
  };
}

function makePlan(): PlanResponse {
  return {
    replay_id: "rep_abcd1234",
    scenario_id: "heatwave",
    total_candidates_evaluated: 150,
    compute_ms: 42.5,
    selected_action_id: "plan_B",
    selected_tile: {} as CandidatePlan,
    requires_manager_approval: true,
    explanation: "The transformer was forecast to breach 105 C.",
    tiles: [],
    trace: [
      makeStep(1, "detect"),
      makeStep(2, "generate"),
      makeStep(3, "simulate_nominal"),
      makeStep(4, "simulate_worst"),
      makeStep(5, "guardrail"),
      makeStep(6, "rank"),
      makeStep(7, "select"),
      makeStep(8, "approval"),
    ],
  };
}

const EVENT = { text: "create a storm", event_id: null };
const EVENT_RESPONSE = {
  parsed_event_id: "evt_001",
  modeled: true,
  message: "Storm detected; proposed EV throttle 35% + cold storage curtailed.",
  proposed_deltas: { ev_throttle_pct: 0.35, cold_storage_curtailed: true },
};

describe("flow state machine", () => {
  beforeEach(() => {
    act(() => {
      useFlowStore.setState({
        status: "IDLE",
        pendingEvent: null,
        eventResponse: null,
        plan: null,
        briefing: null,
        replayId: null,
        hashVerified: null,
        traceIndex: 0,
        tracePlaying: false,
        approvalDeadlineMs: null,
        approvalStartedAt: null,
        history: [],
      });
    });
  });

  it("walks the full machine IDLE -> PREVIEW -> CONFIRMED -> THINKING -> REVEAL -> DECISION -> APPLIED -> IDLE", () => {
    const { result } = renderHook(() => useFlowStore());

    expect(result.current.status).toBe("IDLE");

    act(() => {
      result.current.setPreview(EVENT, EVENT_RESPONSE);
    });
    expect(result.current.status).toBe("PREVIEW");
    expect(result.current.pendingEvent?.text).toBe("create a storm");
    expect(result.current.eventResponse?.modeled).toBe(true);

    act(() => {
      result.current.setConfirmed();
    });
    expect(result.current.status).toBe("CONFIRMED");

    const plan = makePlan();
    act(() => {
      result.current.setThinking(plan);
    });
    expect(result.current.status).toBe("THINKING");
    expect(result.current.traceIndex).toBe(0);
    expect(result.current.tracePlaying).toBe(true);

    act(() => {
      result.current.advanceTrace();
    });
    expect(result.current.traceIndex).toBe(1);

    act(() => {
      result.current.setReveal();
    });
    expect(result.current.status).toBe("REVEAL");
    expect(result.current.tracePlaying).toBe(false);

    act(() => {
      result.current.setRevealComplete();
    });
    expect(result.current.status).toBe("DECISION");
    expect(result.current.briefing?.decision.selected_action_id).toBe("plan_B");

    act(() => {
      result.current.setApplied("rep_abcd1234");
    });
    expect(result.current.status).toBe("APPLIED");
    expect(result.current.replayId).toBe("rep_abcd1234");

    act(() => {
      result.current.resetFlow();
    });
    expect(result.current.status).toBe("IDLE");
    expect(result.current.traceIndex).toBe(0);
    expect(result.current.replayId).toBeNull();
  });

  it("setApprovalDeadline computes the deadline from deadline_real_s", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-10T10:00:00Z"));
    try {
      const { result } = renderHook(() => useFlowStore());

      act(() => {
        result.current.setApprovalDeadline(90);
      });
      expect(result.current.status).toBe("IDLE");
      expect(result.current.approvalDeadlineMs).toBeCloseTo(Date.now() + 90 * 1000, -1);
      expect(result.current.approvalStartedAt).not.toBeNull();

      act(() => {
        result.current.setApprovalDeadline(null);
      });
      expect(result.current.approvalDeadlineMs).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("setThinking resets trace index and starts playing", () => {
    const { result } = renderHook(() => useFlowStore());

    act(() => {
      result.current.setThinking(makePlan());
    });
    expect(result.current.status).toBe("THINKING");
    expect(result.current.traceIndex).toBe(0);
    expect(result.current.tracePlaying).toBe(true);

    act(() => {
      result.current.advanceTrace();
      result.current.advanceTrace();
    });
    expect(result.current.traceIndex).toBe(2);

    // Clamps at last index
    for (let i = 0; i < 10; i++) {
      act(() => {
        result.current.advanceTrace();
      });
    }
    expect(result.current.traceIndex).toBe(makePlan().trace.length - 1);
  });

  it("tracks planSimMin and adopts a fresh plan directly into DECISION on STALE_PLAN", () => {
    const { result } = renderHook(() => useFlowStore());
    const initial = makePlan();

    act(() => {
      result.current.setThinking(initial, 600);
    });
    expect(result.current.planSimMin).toBe(600);

    const fresh: PlanResponse = {
      ...initial,
      replay_id: "rep_fresh_999",
      selected_action_id: "plan_C",
    };

    act(() => {
      result.current.adoptFreshPlan(fresh, 605);
    });
    expect(result.current.status).toBe("DECISION");
    expect(result.current.plan?.replay_id).toBe("rep_fresh_999");
    expect(result.current.planSimMin).toBe(605);
    expect(result.current.briefing?.decision.selected_action_id).toBe("plan_C");

    act(() => {
      result.current.resetFlow();
    });
    expect(result.current.planSimMin).toBeNull();
  });

  it("synthesizeBriefing picks an alternative approved fallback instead of repeating the rejected plan", () => {
    const { result } = renderHook(() => useFlowStore());
    const mkTile = (
      action_id: CandidatePlan["action_id"],
      verdict: "approved" | "vetoed",
      homes_curtail_pct = 0,
    ): CandidatePlan =>
      ({
        action_id,
        label: action_id,
        verdict,
        veto_reason: verdict === "vetoed" ? "VETO_HOTSPOT" : null,
        score: 0,
        parameters: {
          bess_kw: 200,
          ev_throttle_pct: 0.2,
          cold_storage_curtailed: false,
          pump_pct: 1,
          homes_curtail_pct,
          school_curtail_pct: 0,
          reroute_to_line_c: false,
        },
        nominal_result: {
          peak_hotspot_c: 99,
          max_line_b_pu: 0.8,
          max_line_c_pu: 0.8,
          min_voltage_pu: 0.98,
          min_tank_m: 4.5,
          energy_not_served_kwh: 12,
        },
        worst_case_result: {
          peak_hotspot_c: 101,
          max_line_b_pu: 0.85,
          max_line_c_pu: 0.85,
          min_voltage_pu: 0.97,
          min_tank_m: 4.4,
          energy_not_served_kwh: 12,
        },
        timeline: [],
      }) as unknown as CandidatePlan;

    const multiPlan: PlanResponse = {
      ...makePlan(),
      selected_action_id: "plan_B",
      requires_manager_approval: true,
      tiles: [
        mkTile("plan_A", "vetoed"),
        mkTile("plan_B", "approved", 0.25),
        mkTile("plan_C", "approved", 0.0),
      ],
    };

    act(() => {
      result.current.adoptFreshPlan(multiPlan, 10);
    });
    expect(result.current.briefing?.decision.selected_action_id).toBe("plan_B");
    expect(result.current.briefing?.approval.fallback.action_id).toBe("plan_C");

    act(() => {
      result.current.selectCandidateAction("plan_C");
    });
    expect(result.current.plan?.selected_action_id).toBe("plan_C");
    expect(result.current.plan?.requires_manager_approval).toBe(false);
    expect(result.current.briefing?.decision.selected_action_id).toBe("plan_C");
  });
});
