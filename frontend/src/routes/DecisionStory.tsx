/**
 * DecisionStory route — Guided step-by-step "Decision Story" view (Phase 1:
 * Stages 1–6) paired with the live 3D town so active zone agents glow in place.
 */

import { useState } from "react";
import { api } from "@/api/client";
import { LiveScene } from "@/components/LiveScene";
import { DecisionStoryStepper } from "@/components/Story/DecisionStoryStepper";
import { useFlowStore } from "@/state/flowStore";
import { useAppStore } from "@/state/store";
import type { AgentConsultView } from "@/state/decisionStory";

const QUICK_EVENTS = [
  { id: "storm", label: "Storm Demo", text: "storm" },
  { id: "heatwave", label: "Heatwave", text: "heatwave" },
  { id: "blackout", label: "Blackout", text: "blackout" },
  { id: "line_b_fault", label: "Line B Fault", text: "line_b_fault" },
] as const;

export function DecisionStory() {
  const {
    liveState,
    appPlan,
    appBriefing,
    setPlan,
    setBriefing,
    setActiveApproval,
    addAgentMessage,
    requestCameraFocus,
  } = useAppStore((s) => ({
    liveState: s.state,
    appPlan: s.plan,
    appBriefing: s.currentBriefing,
    setPlan: s.setPlan,
    setBriefing: s.setBriefing,
    setActiveApproval: s.setActiveApproval,
    addAgentMessage: s.addAgentMessage,
    requestCameraFocus: s.requestCameraFocus,
  }));

  const {
    plan: flowPlan,
    briefing: flowBriefing,
    eventResponse,
  } = useFlowStore((s) => ({
    plan: s.plan,
    briefing: s.briefing,
    eventResponse: s.eventResponse,
  }));

  const activePlan = flowPlan ?? appPlan;
  const activeBriefing = flowBriefing ?? appBriefing;

  const [loadingEvent, setLoadingEvent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [highlightedAgent, setHighlightedAgent] = useState<AgentConsultView | null>(
    null,
  );

  const handleRunPreset = async (presetId: string, text: string) => {
    if (loadingEvent) return;
    setLoadingEvent(presetId);
    setError(null);
    try {
      const evRes = await api.postEvent({
        text,
        event_id: presetId,
        confirmed: true,
        defer_telegram: true,
      });

      if (evRes.briefing) {
        setBriefing(evRes.briefing);
      }
      if (evRes.plan) {
        setPlan(evRes.plan);
        useFlowStore.setState({
          plan: evRes.plan,
          briefing: evRes.briefing ?? null,
          planSimMin: liveState?.timestamp_sim_min ?? null,
          eventResponse: {
            parsed_event_id: evRes.parsed_event_id,
            modeled: evRes.modeled,
            message: evRes.message,
            proposed_deltas: evRes.proposed_deltas,
            parser: evRes.parser,
            llm_used: evRes.llm_used,
          },
        });
      }
      if (evRes.briefing_id) {
        setActiveApproval({
          briefing_id: evRes.briefing_id,
          plan_id: evRes.plan_id ?? evRes.briefing?.replay_id ?? null,
          action_id:
            evRes.briefing?.decision.selected_action_id ??
            evRes.plan?.selected_action_id ??
            null,
          backup_plan_id:
            evRes.backup_plan_id ??
            evRes.briefing?.approval.fallback.action_id ??
            null,
          status: evRes.requires_manager_approval ? "pending" : "not_required",
          source: "manual_event",
          responded_by: null,
          expires_at: evRes.expires_at ?? null,
          message: evRes.briefing?.problem.summary ?? evRes.message,
          telegram_warning: evRes.telegram_warning ?? null,
        });
      }
      addAgentMessage({
        id: `story_evt_${Date.now()}`,
        t_sim_min: liveState?.timestamp_sim_min ?? 0,
        kind: "info",
        severity: "info",
        text: `Decision Story loaded: ${evRes.parsed_event_id} (${evRes.plan_id ?? ""})`,
        briefing: null,
      });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to run scenario event",
      );
    } finally {
      setLoadingEvent(null);
    }
  };

  return (
    <div className="h-full w-full overflow-y-auto bg-surface-canvas p-5 flex flex-col gap-5">
      {/* Header + quick trigger strip */}
      <header className="bg-surface border border-outline rounded p-4 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-headline text-[22px] font-semibold text-on-surface">
            Decision Story
          </h1>
          <p className="text-[16px] text-on-surface-muted mt-0.5">
            Step-by-step walkthrough of how ParallelTown detects a crisis, simulates 8 futures, and verifies physics safety.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-mono-xs text-muted uppercase mr-1">
            Load Scenario:
          </span>
          {QUICK_EVENTS.map((ev) => (
            <button
              key={ev.id}
              type="button"
              data-testid={`story-trigger-${ev.id}`}
              disabled={loadingEvent !== null}
              onClick={() => void handleRunPreset(ev.id, ev.text)}
              className="px-3.5 py-2 rounded border border-outline bg-surface-canvas hover:border-primary font-mono text-mono-xs text-on-surface uppercase disabled:opacity-50"
            >
              {loadingEvent === ev.id ? "Running…" : ev.label}
            </button>
          ))}
        </div>
      </header>

      {error && (
        <div className="p-4 rounded border border-veto-red bg-veto-bg text-[16px] text-veto-text">
          {error}
        </div>
      )}

      {/* Main split: Live 3D town alongside the guided stepper */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        {/* Left: Live 3D Town Twin (4 cols on xl) */}
        <section className="xl:col-span-5 bg-surface border border-outline rounded overflow-hidden flex flex-col">
          <div className="px-4 py-2.5 border-b border-outline bg-surface-canvas flex items-center justify-between gap-2">
            <span className="font-mono text-mono-xs font-semibold text-on-surface uppercase">
              Live 3D Town View
            </span>
            <div className="flex items-center gap-2">
              {highlightedAgent && (
                <span className="font-mono text-mono-xs px-2 py-0.5 rounded bg-cobalt-blue text-on-cobalt-blue">
                  Focus: {highlightedAgent.name}
                </span>
              )}
              <button
                type="button"
                onClick={() => requestCameraFocus("town")}
                className="px-2.5 py-1 rounded border border-outline bg-surface font-mono text-mono-xs text-on-surface hover:border-primary uppercase"
              >
                Reset View
              </button>
            </div>
          </div>
          <div className="h-[340px] xl:h-[460px] w-full bg-viewport-dark relative">
            <LiveScene />
          </div>
        </section>

        {/* Right: Stepper / Loading / Empty State (7 cols on xl) */}
        <section className="xl:col-span-7 flex flex-col gap-4">
          {loadingEvent ? (
            <div
              data-testid="story-loading-skeleton"
              className="bg-surface border border-outline rounded p-6 flex flex-col gap-4 animate-pulse"
            >
              <div className="h-7 w-2/3 bg-surface-muted rounded" />
              <div className="h-5 w-full bg-surface-muted rounded" />
              <div className="grid grid-cols-2 gap-3">
                <div className="h-24 bg-surface-muted rounded" />
                <div className="h-24 bg-surface-muted rounded" />
              </div>
              <div className="text-[16px] text-muted font-mono">
                Running physics planner for {loadingEvent}…
              </div>
            </div>
          ) : activePlan ? (
            <DecisionStoryStepper
              plan={activePlan}
              briefing={activeBriefing}
              liveState={liveState}
              eventResponse={eventResponse}
              onHighlightAgent={setHighlightedAgent}
            />
          ) : (
            <div
              data-testid="story-empty-state"
              className="bg-surface border border-outline rounded p-8 flex flex-col items-start gap-4"
            >
              <h2 className="font-headline text-[22px] font-semibold text-on-surface">
                Ready to walk through a crisis decision
              </h2>
              <p className="text-[16px] leading-relaxed text-on-surface-muted">
                No event plan is loaded yet. Start the preset storm crisis below (or trigger any event in Playground) to step through Stages 1–6.
              </p>
              <button
                type="button"
                data-testid="story-start-storm-btn"
                onClick={() => void handleRunPreset("storm", "storm")}
                className="px-5 py-3 rounded bg-cobalt-blue text-on-cobalt-blue font-mono text-mono-sm uppercase font-semibold hover:opacity-90"
              >
                Start Storm Demo →
              </button>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
