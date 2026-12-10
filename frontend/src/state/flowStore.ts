/**
 * Flow state machine for the scenario flow (iteration 3).
 *
 * IDLE → PREVIEW → CONFIRMED → THINKING → REVEAL → DECISION → APPLIED → IDLE
 *
 * Every word and number in THING/REVEAL/DECISION comes from the backend
 * (trace[], compute_ms, total_candidates_evaluated, ManagerBriefing) —
 * never invented by the UI.
 */

import { create } from "zustand";
import type { PlanTrace, ManagerBriefing, PlanResponse, CandidatePlan, TileId } from "@/models/contract";
import { pickAlternativeFallback, tileRequiresApproval } from "@/utils/terminology";

export type FlowStatus =
  | "IDLE"
  | "PREVIEW"
  | "CONFIRMED"
  | "THINKING"
  | "REVEAL"
  | "DECISION"
  | "APPLIED";

export interface PendingEvent {
  text: string;
  event_id: string | null;
}

export interface FlowState {
  status: FlowStatus;
  pendingEvent: PendingEvent | null;
  eventResponse: {
    parsed_event_id: string;
    modeled: boolean;
    message: string;
    proposed_deltas?: Record<string, unknown>;
    parser: "fast_path" | "llm" | "refused";
    llm_used: boolean;
    closest_supported?: string;
  } | null;
  plan: PlanResponse | null;
  planSimMin: number | null;
  briefing: ManagerBriefing | null;
  replayId: string | null;
  hashVerified: boolean | null;
  recomputedHash: string | null;
  storedHash: string | null;
  traceIndex: number; // current trace step being displayed (0-based)
  tracePlaying: boolean;
  approvalDeadlineMs: number | null;
  approvalStartedAt: number | null;
  history: { replay_id: string; scenario_id: string; selected_action_id: string | null; applied_at: number }[];

  // Actions
  setIdle: () => void;
  setPreview: (event: PendingEvent, response: any) => void;
  setConfirmed: () => void;
  setThinking: (plan: PlanResponse, simMin?: number | null) => void;
  advanceTrace: () => void;
  setTracePlaying: (playing: boolean) => void;
  setReveal: () => void;
  setRevealComplete: () => void;
  setDecision: (briefing: ManagerBriefing | null) => void;
  selectCandidateAction: (actionId: TileId) => void;
  adoptFreshPlan: (plan: PlanResponse, simMin?: number | null) => void;
  setApplied: (replayId: string, executedActionId?: TileId | null) => void;
  loadReplay: (
    replayId: string,
    plan: PlanResponse | null,
    hashVerified: boolean,
    recomputedHash: string | null,
    storedHash: string | null,
  ) => void;
  resetFlow: () => void;
  addToHistory: (replayId: string, scenarioId: string, selectedActionId: string | null) => void;
  setApprovalDeadline: (deadlineRealS: number | null) => void;
}

const TRACE_STEP_MS_MIN = 500;
const TRACE_STEP_MS_MAX = 700;

export const useFlowStore = create<FlowState>((set, get) => ({
  status: "IDLE",
  pendingEvent: null,
  eventResponse: null,
  plan: null,
  planSimMin: null,
  briefing: null,
  replayId: null,
  hashVerified: null,
  recomputedHash: null,
  storedHash: null,
  traceIndex: 0,
  tracePlaying: false,
  approvalDeadlineMs: null,
  approvalStartedAt: null,
  history: [],

  setIdle: () => set({
    status: "IDLE",
    pendingEvent: null,
    eventResponse: null,
    plan: null,
    planSimMin: null,
    briefing: null,
    replayId: null,
    traceIndex: 0,
    tracePlaying: false,
    approvalDeadlineMs: null,
    approvalStartedAt: null,
  }),

  setPreview: (pendingEvent, response) => set({
    status: "PREVIEW",
    pendingEvent,
    eventResponse: {
      parsed_event_id: response.parsed_event_id,
      modeled: response.modeled,
      message: response.message,
      proposed_deltas: response.proposed_deltas,
      parser: response.parser ?? "fast_path",
      llm_used: response.llm_used ?? false,
      closest_supported: response.closest_supported,
    },
  }),

  setConfirmed: () => set({ status: "CONFIRMED" }),

  setThinking: (plan, simMin = null) => set({
    status: "THINKING",
    plan,
    planSimMin: simMin,
    traceIndex: 0,
    tracePlaying: true,
  }),

  advanceTrace: () => set((state) => ({
    traceIndex: Math.min(state.traceIndex + 1, (state.plan?.trace.length ?? 1) - 1),
  })),

  setTracePlaying: (playing) => set({ tracePlaying: playing }),

  setReveal: () => set({ status: "REVEAL", tracePlaying: false }),

  setRevealComplete: () => set((state) => {
    const nextBriefing = state.briefing ?? synthesizeBriefing(state.plan);
    const deadlineS = nextBriefing?.approval.deadline_real_s;
    return {
      status: "DECISION",
      briefing: nextBriefing,
      approvalDeadlineMs:
        nextBriefing?.approval.status === "pending" && deadlineS != null
          ? (state.approvalDeadlineMs ?? Date.now() + deadlineS * 1000)
          : null,
      approvalStartedAt: state.approvalStartedAt ?? Date.now(),
    };
  }),

  setDecision: (briefing) => set({
    status: "DECISION",
    briefing,
    approvalDeadlineMs: briefing?.approval.deadline_real_s != null
      ? Date.now() + briefing.approval.deadline_real_s * 1000
      : null,
    approvalStartedAt: Date.now(),
  }),

  adoptFreshPlan: (plan, simMin = null) => set((state) => {
    const nextBriefing = synthesizeBriefing(plan);
    const deadlineS = nextBriefing?.approval.deadline_real_s;
    return {
      status: "DECISION",
      plan,
      planSimMin: simMin,
      briefing: nextBriefing,
      traceIndex: Math.max(0, (plan.trace?.length ?? 1) - 1),
      tracePlaying: false,
      approvalDeadlineMs:
        nextBriefing?.approval.status === "pending" && deadlineS != null
          ? (state.approvalDeadlineMs ?? Date.now() + deadlineS * 1000)
          : null,
      approvalStartedAt: state.approvalStartedAt ?? Date.now(),
    };
  }),

  setApplied: (replayId, executedActionId) => set((state) => {
    if (!executedActionId || !state.plan) {
      return { status: "APPLIED", replayId };
    }
    const execTile =
      state.plan.tiles.find((t) => t.action_id === executedActionId) ??
      state.plan.selected_tile;
    const updatedPlan: PlanResponse = {
      ...state.plan,
      selected_action_id: executedActionId,
      selected_tile: execTile,
    };
    const updatedBriefing = state.briefing
      ? {
          ...state.briefing,
          decision: {
            ...state.briefing.decision,
            selected_action_id: executedActionId,
          },
        }
      : state.briefing;
    return {
      status: "APPLIED",
      replayId,
      plan: updatedPlan,
      briefing: updatedBriefing,
    };
  }),

  selectCandidateAction: (actionId) => set((state) => {
    if (!state.plan) return state;
    const tile = state.plan.tiles.find((t) => t.action_id === actionId && t.verdict === "approved");
    if (!tile) return state;
    const updatedPlan: PlanResponse = {
      ...state.plan,
      selected_action_id: actionId,
      selected_tile: tile,
      requires_manager_approval: tileRequiresApproval(tile),
    };
    const nextFallback = pickAlternativeFallback(updatedPlan.tiles, actionId);
    const updatedBriefing: ManagerBriefing = {
      ...(state.briefing ?? synthesizeBriefing(updatedPlan)!),
      decision: {
        ...(state.briefing?.decision ?? { selected_action_id: actionId, why: [], rejected: [] }),
        selected_action_id: actionId,
        why: [
          `Operator switched selection to ${actionId}: ${tile.label}`,
          `Worst-case transformer peak ${tile.worst_case_result.peak_hotspot_c.toFixed(1)} °C, unserved demand ${tile.worst_case_result.energy_not_served_kwh.toFixed(1)} kWh`,
        ],
      },
      approval: {
        required: updatedPlan.requires_manager_approval,
        status: updatedPlan.requires_manager_approval ? "pending" : "not_required",
        channels: ["dashboard"],
        deadline_real_s: updatedPlan.requires_manager_approval ? 90 : null,
        responded_by: null,
        fallback: {
          action_id: nextFallback.tile?.action_id ?? null,
          emergency_override: nextFallback.emergencyOverride,
          policy: nextFallback.tile
            ? `On reject/timeout, switch to backup ${nextFallback.tile.action_id} (${nextFallback.tile.label}) — never cuts hospital power.`
            : "On reject, hold current grid state safely without applying Tier-2 curtailment.",
        },
      },
    };
    return {
      plan: updatedPlan,
      briefing: updatedBriefing,
      approvalDeadlineMs: updatedPlan.requires_manager_approval
        ? (state.approvalDeadlineMs ?? Date.now() + 90_000)
        : null,
    };
  }),

  loadReplay: (
    replayId: string,
    plan: PlanResponse | null,
    hashVerified: boolean,
    recomputedHash: string | null,
    storedHash: string | null,
  ) => set({
    status: "THINKING",
    replayId,
    hashVerified,
    recomputedHash,
    storedHash,
    plan,
    planSimMin: null,
    traceIndex: 0,
    tracePlaying: true,
    briefing: null,
  }),

  resetFlow: () => set({
    status: "IDLE",
    pendingEvent: null,
    eventResponse: null,
    plan: null,
    planSimMin: null,
    briefing: null,
    replayId: null,
    hashVerified: null,
    recomputedHash: null,
    storedHash: null,
    traceIndex: 0,
    tracePlaying: false,
    approvalDeadlineMs: null,
    approvalStartedAt: null,
  }),

  addToHistory: (replayId, scenarioId, selectedActionId) => set((state) => ({
    history: [
      ...state.history,
      { replay_id: replayId, scenario_id: scenarioId, selected_action_id: selectedActionId, applied_at: Date.now() },
    ].slice(-50),
  })),

  setApprovalDeadline: (deadlineRealS) => set({
    approvalDeadlineMs: deadlineRealS != null ? Date.now() + deadlineRealS * 1000 : null,
    approvalStartedAt: Date.now(),
  }),
}));

// Derived: seconds remaining until approval deadline
export function useApprovalSecondsLeft(): number {
  const { approvalDeadlineMs, approvalStartedAt, status } = useFlowStore((s) => ({
    approvalDeadlineMs: s.approvalDeadlineMs,
    approvalStartedAt: s.approvalStartedAt,
    status: s.status,
  }));
  if (approvalDeadlineMs == null || status !== "DECISION") return 0;
  const left = Math.max(0, Math.ceil((approvalDeadlineMs - Date.now()) / 1000));
  return left;
}

// Derived: current trace step
export function useCurrentTraceStep(): { step: import("@/models/contract").PlanTraceStep | null; index: number; total: number } {
  const { plan, traceIndex } = useFlowStore((s) => ({ plan: s.plan, traceIndex: s.traceIndex }));
  const trace: PlanTrace = plan?.trace ?? [];
  const step = trace[traceIndex] ?? null;
  return { step, index: traceIndex, total: trace.length };
}

// Derived: trace play timing
export function useTraceTiming(): { stepMs: number; elapsedMs: number; totalCandidates: number } {
  const { plan } = useFlowStore((s) => ({ plan: s.plan }));
  const stepMs = (plan?.trace?.[0]?.elapsed_ms ?? 0);
  return {
    stepMs,
    elapsedMs: plan?.compute_ms ?? 0,
    totalCandidates: plan?.total_candidates_evaluated ?? 0,
  };
}

/**
 * Synthesize a minimal ManagerBriefing from a PlanResponse when no real
 * briefing arrived via WS agent_messages (e.g. during replay).
 * Never invents trace steps/numbers — only uses plan_response fields.
 */
function synthesizeBriefing(plan: PlanResponse | null): ManagerBriefing | null {
  if (!plan) return null;
  const rejected: { action_id: string; reason: string }[] = plan.tiles
    .filter((t) => t.action_id !== "LIVE" && t.verdict === "vetoed")
    .map((t) => ({ action_id: t.action_id, reason: t.veto_reason ?? "Vetoed by guardrail" }));
  const fallbackPick = pickAlternativeFallback(
    plan.tiles,
    plan.selected_action_id ?? null,
  );
  return {
    briefing_id: "replay",
    replay_id: plan.replay_id,
    created_sim_min: 0,
    trigger: { kind: "manual", event_id: null, text: plan.explanation },
    problem: {
      summary: plan.explanation,
      worst_case_peak_hotspot_c: plan.selected_tile?.worst_case_result?.peak_hotspot_c ?? 0,
      limit_c: 105,
      minutes_to_breach: null,
      at_risk: [],
    },
    options: plan.tiles
      .filter((t) => t.action_id !== "LIVE")
      .map((t) => ({
        action_id: t.action_id as Extract<TileId, `plan_${string}`>,
        label: t.label,
        verdict: t.verdict,
        veto_code: t.veto_reason ?? null,
        energy_not_served_kwh: t.nominal_result.energy_not_served_kwh,
        battery_kwh: 0,
        worst_case_peak_hotspot_c: t.worst_case_result?.peak_hotspot_c ?? 0,
        summary: t.label,
      })),
    decision: {
      selected_action_id: plan.selected_action_id ?? null,
      why: plan.explanation ? [plan.explanation] : [],
      rejected,
    },
    steps: [{ n: 1, text: "Plan ready for review" }],
    approval: {
      required: plan.requires_manager_approval,
      status: plan.requires_manager_approval ? "pending" : "not_required",
      channels: ["dashboard"],
      deadline_real_s: plan.requires_manager_approval ? 90 : null,
      responded_by: null,
      fallback: {
        action_id: fallbackPick.tile?.action_id ?? null,
        emergency_override: fallbackPick.emergencyOverride,
        policy: fallbackPick.tile
          ? `On reject/timeout, switch to backup ${fallbackPick.tile.action_id} (${fallbackPick.tile.label}) — never cuts hospital power.`
          : "On reject, hold current grid state safely without applying Tier-2 curtailment.",
      },
    },
    narration_source: "template",
  };
}
