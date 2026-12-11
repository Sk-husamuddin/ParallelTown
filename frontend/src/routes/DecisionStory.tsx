/**
 * DecisionStory route — Guided 7-stage plain-English "Decision Story" view
 * (Phase 1 + Phase 2: Stages 1–7, interactive Manager Approval & Telegram
 * status, Before-vs-After Result Cards, and deterministic Replay from /replay/{id}).
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/api/client";
import { LiveScene } from "@/components/LiveScene";
import { RevealOverlay } from "@/components/Flow/RevealOverlay";
import { DecisionStoryStepper } from "@/components/Story/DecisionStoryStepper";
import { useFlowStore } from "@/state/flowStore";
import { useAppStore } from "@/state/store";
import type { AgentConsultView } from "@/state/decisionStory";
import type { ApprovalStatus } from "@/models/contract";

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
    activeApproval,
    telegramStatus,
    setState: setLiveState,
    setPlan,
    setBriefing,
    setActiveApproval,
    setTelegramStatus,
    addAgentMessage,
    requestCameraFocus,
    handleApprovalUpdate,
  } = useAppStore((s) => ({
    liveState: s.state,
    appPlan: s.plan,
    appBriefing: s.currentBriefing,
    activeApproval: s.activeApproval,
    telegramStatus: s.telegramStatus,
    setState: s.setState,
    setPlan: s.setPlan,
    setBriefing: s.setBriefing,
    setActiveApproval: s.setActiveApproval,
    setTelegramStatus: s.setTelegramStatus,
    addAgentMessage: s.addAgentMessage,
    requestCameraFocus: s.requestCameraFocus,
    handleApprovalUpdate: s.handleApprovalUpdate,
  }));

  const {
    plan: flowPlan,
    briefing: flowBriefing,
    eventResponse,
    addToHistory,
  } = useFlowStore((s) => ({
    plan: s.plan,
    briefing: s.briefing,
    eventResponse: s.eventResponse,
    addToHistory: s.addToHistory,
  }));

  const activePlan = flowPlan ?? appPlan;
  const activeBriefing = flowBriefing ?? appBriefing;

  const [loadingEvent, setLoadingEvent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [highlightedAgent, setHighlightedAgent] = useState<AgentConsultView | null>(
    null,
  );
  const [currentStageIndex, setCurrentStageIndex] = useState(0);
  const [showPreReveal, setShowPreReveal] = useState(false);
  const [approvalSubmitting, setApprovalSubmitting] = useState(false);
  const [dispatchingTelegram, setDispatchingTelegram] = useState(false);
  const [resendingTelegram, setResendingTelegram] = useState(false);
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const [replayNonce, setReplayNonce] = useState(0);
  const [replayStatus, setReplayStatus] = useState<{
    loading: boolean;
    verified: boolean | null;
    replayId: string | null;
    error: string | null;
  }>({ loading: false, verified: null, replayId: null, error: null });

  const pollIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const dispatchedBidRef = useRef<Set<string>>(new Set());

  // Fetch initial Telegram status if store doesn't have it yet
  useEffect(() => {
    if (telegramStatus) return;
    let cancelled = false;
    api
      .getHealthIntegrations()
      .then((res) => {
        if (!cancelled) {
          setTelegramStatus({
            configured: Boolean(res.telegram.configured),
            reachable: Boolean(res.telegram.reachable),
            enabled: Boolean(res.telegram.enabled),
            unlock_required: Boolean(res.telegram.unlock_required),
            polling: Boolean(res.telegram.polling),
          });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [telegramStatus, setTelegramStatus]);

  // 2s polling fallback while activeApproval is pending
  useEffect(() => {
    const bid = activeApproval?.briefing_id;
    const status = activeApproval?.status;
    if (!bid || bid === "replay" || status !== "pending") {
      if (pollIntervalRef.current) {
        clearInterval(pollIntervalRef.current);
        pollIntervalRef.current = null;
      }
      return;
    }

    const pollOnce = async () => {
      try {
        const st = await api.getApprovalState(bid);
        if (!st) return;
        if (st.plan) setPlan(st.plan);
        if (st.briefing) setBriefing(st.briefing);
        handleApprovalUpdate({
          type: "approval_update",
          briefing_id: st.briefing_id,
          plan_id: st.plan_id ?? null,
          action_id: st.action_id,
          backup_plan_id: st.backup_plan_id ?? st.fallback_action_id ?? null,
          status: st.status,
          source: st.source,
          responded_by: st.responded_by,
          message: st.message ?? null,
          expires_at: st.expires_at,
          rebrief_briefing_id: st.rebrief_briefing_id ?? null,
          telegram_warning: st.telegram_warning ?? null,
        });
      } catch {
        // non-fatal poll failure
      }
    };

    pollIntervalRef.current = setInterval(() => {
      void pollOnce();
    }, 2000);

    return () => {
      if (pollIntervalRef.current) {
        clearInterval(pollIntervalRef.current);
        pollIntervalRef.current = null;
      }
    };
  }, [
    activeApproval?.briefing_id,
    activeApproval?.status,
    handleApprovalUpdate,
    setBriefing,
    setPlan,
  ]);

  // Arm deferred Telegram & 90s timer cleanly once the user enters Stage 7 (Manager & Result)
  useEffect(() => {
    if (currentStageIndex !== 6) return;
    const bid = activeApproval?.briefing_id;
    if (!bid || bid === "replay" || activeApproval?.status !== "pending") return;
    if (activeApproval.expires_at != null) return;
    if (dispatchedBidRef.current.has(bid)) return;

    dispatchedBidRef.current.add(bid);
    setDispatchingTelegram(true);
    api
      .postDispatchApprovalTelegram(bid)
      .then((res) => {
        const latest = useAppStore.getState().activeApproval;
        if (latest && latest.briefing_id === bid && latest.status === "pending") {
          setActiveApproval({
            ...latest,
            expires_at: res.expires_at ?? Date.now() / 1000 + 90,
            telegram_warning: res.telegram_warning ?? null,
          });
        }
      })
      .catch(() => {})
      .finally(() => {
        setDispatchingTelegram(false);
      });
  }, [
    currentStageIndex,
    activeApproval?.briefing_id,
    activeApproval?.status,
    activeApproval?.expires_at,
    setActiveApproval,
  ]);

  const handleRunPreset = async (presetId: string, text: string) => {
    if (loadingEvent) return;
    setLoadingEvent(presetId);
    setError(null);
    setDecisionError(null);
    setReplayStatus({ loading: false, verified: null, replayId: null, error: null });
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
        setShowPreReveal(true);
      }
      if (evRes.briefing_id) {
        const nextStatus: ApprovalStatus =
          (evRes.briefing?.approval?.status as ApprovalStatus | undefined) ??
          (evRes.requires_manager_approval ? "pending" : "not_required");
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
          status: nextStatus,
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

  const handleRespondApproval = useCallback(
    async (approved: boolean) => {
      const bid = activeApproval?.briefing_id ?? activeBriefing?.briefing_id;
      if (
        !bid ||
        bid === "replay" ||
        approvalSubmitting ||
        activeApproval?.status !== "pending"
      ) {
        return;
      }
      setApprovalSubmitting(true);
      setDecisionError(null);
      const selectedId =
        activeApproval.action_id ?? activePlan?.selected_action_id ?? null;

      if (approved) {
        setActiveApproval({
          ...activeApproval,
          status: "executing",
          message: `Executing ${selectedId ?? "plan"}…`,
        });
      }

      try {
        const res = await api.postApprovalRespond(bid, {
          approved,
          responded_by: "dashboard",
        });
        if (res.state) setLiveState(res.state);

        if (res.status === "approved_executed") {
          const planId =
            res.plan_id ??
            activeApproval.plan_id ??
            activePlan?.replay_id ??
            "";
          const execId = res.executed_action_id ?? selectedId ?? "";
          if (planId && activePlan) {
            addToHistory(planId, activePlan.scenario_id, execId);
          }
          setActiveApproval({
            briefing_id: bid,
            plan_id: planId,
            action_id: execId,
            backup_plan_id: activeApproval.backup_plan_id,
            status: "approved_executed",
            source: activeApproval.source,
            responded_by: res.approval?.responded_by ?? "dashboard",
            expires_at: null,
            message: `Approved & executed ${execId} (${planId})`,
            telegram_warning: res.approval?.telegram_warning ?? null,
          });
        } else if (res.status === "rejected_rebrief") {
          if (res.rebrief_briefing && res.rebrief_approval) {
            setBriefing(res.rebrief_briefing);
            setActiveApproval({
              briefing_id: res.rebrief_approval.briefing_id,
              plan_id: res.rebrief_approval.plan_id ?? activeApproval.plan_id,
              action_id: res.rebrief_approval.action_id,
              backup_plan_id:
                res.rebrief_approval.backup_plan_id ??
                res.rebrief_approval.fallback_action_id ??
                null,
              status: res.rebrief_approval.status as ApprovalStatus,
              source: res.rebrief_approval.source,
              responded_by: res.rebrief_approval.responded_by,
              expires_at: res.rebrief_approval.expires_at,
              message: `Rejected ${selectedId ?? ""} — re-brief sent to manager`,
              telegram_warning: res.rebrief_approval.telegram_warning ?? null,
            });
          } else {
            setActiveApproval({
              ...activeApproval,
              status: "rejected_rebrief",
              responded_by: res.approval?.responded_by ?? "dashboard",
              expires_at: null,
              message: "Rejected — re-brief sent to manager",
            });
          }
        } else if (res.approval) {
          setActiveApproval({
            briefing_id: res.approval.briefing_id,
            plan_id: res.approval.plan_id ?? null,
            action_id: res.approval.action_id,
            backup_plan_id:
              res.approval.backup_plan_id ??
              res.approval.fallback_action_id ??
              null,
            status: res.approval.status as ApprovalStatus,
            source: res.approval.source,
            responded_by: res.approval.responded_by,
            expires_at: res.approval.expires_at,
            message: res.approval.message ?? null,
            rebrief_briefing_id: res.approval.rebrief_briefing_id ?? null,
            telegram_warning: res.approval.telegram_warning ?? null,
          });
        }
      } catch (err) {
        setDecisionError(
          err instanceof Error ? err.message : "Failed to submit approval decision",
        );
        setActiveApproval({ ...activeApproval, status: "pending" });
      } finally {
        setApprovalSubmitting(false);
      }
    },
    [
      activeApproval,
      activeBriefing?.briefing_id,
      activePlan,
      addToHistory,
      approvalSubmitting,
      setActiveApproval,
      setBriefing,
      setLiveState,
    ],
  );

  const handleResendTelegram = useCallback(
    async (briefingId: string) => {
      if (resendingTelegram) return;
      setResendingTelegram(true);
      try {
        const res = await api.postResendTelegram(briefingId);
        if (activeApproval && activeApproval.briefing_id === briefingId) {
          setActiveApproval({
            ...activeApproval,
            telegram_warning: res.ok
              ? null
              : res.warning ?? "Telegram resend failed",
          });
        }
      } catch (err) {
        if (activeApproval && activeApproval.briefing_id === briefingId) {
          setActiveApproval({
            ...activeApproval,
            telegram_warning:
              err instanceof Error ? err.message : "Telegram resend failed",
          });
        }
      } finally {
        setResendingTelegram(false);
      }
    },
    [activeApproval, resendingTelegram, setActiveApproval],
  );

  const handleReplay = useCallback(async () => {
    if (!activePlan?.replay_id || replayStatus.loading) return;
    const targetId = activePlan.replay_id;
    setReplayStatus({
      loading: true,
      verified: null,
      replayId: targetId,
      error: null,
    });
    try {
      const res = await api.getReplay(targetId);
      const storedPlan = res.plan_response ?? activePlan;
      if (res.plan_response) {
        setPlan(res.plan_response);
        useFlowStore.setState({
          plan: res.plan_response,
          replayId: res.replay_id,
          hashVerified: res.match,
          recomputedHash: res.hash ?? res.recomputed_hash ?? null,
          storedHash: res.stored_hash,
        });
      }
      setReplayStatus({
        loading: false,
        verified: res.match,
        replayId: res.replay_id,
        error: null,
      });
      // Reset stepper cleanly to Stage 1 with verified stored trace
      if (storedPlan) {
        setReplayNonce((n) => n + 1);
      }
    } catch (err) {
      setReplayStatus({
        loading: false,
        verified: null,
        replayId: targetId,
        error:
          err instanceof Error ? err.message : "Failed to load stored replay",
      });
    }
  }, [activePlan, replayStatus.loading, setPlan]);

  return (
    <div className="h-full w-full overflow-y-auto bg-surface-canvas p-3 sm:p-5 flex flex-col gap-4 sm:gap-5">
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
        {/* Left: Live 3D Town Twin (5 cols on xl) */}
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
          <div className="h-[240px] sm:h-[340px] xl:h-[460px] w-full bg-viewport-dark relative">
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
              activeApproval={activeApproval}
              telegramEnabled={Boolean(telegramStatus?.enabled)}
              telegramConfigured={Boolean(telegramStatus?.configured)}
              approvalSubmitting={approvalSubmitting}
              dispatchingTelegram={dispatchingTelegram}
              resendingTelegram={resendingTelegram}
              decisionError={decisionError}
              replayNonce={replayNonce}
              replayStatus={replayStatus}
              onStageChange={setCurrentStageIndex}
              onHighlightAgent={setHighlightedAgent}
              onRespondApproval={handleRespondApproval}
              onResendTelegram={handleResendTelegram}
              onReplay={() => void handleReplay()}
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
                No event plan is loaded yet. Start the preset storm crisis below (or trigger any event in Playground) to step through all 7 stages.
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

      {/* Show the 8 3D tiles of future before entering the Decision Story */}
      {showPreReveal && activePlan && (
        <RevealOverlay
          plan={activePlan}
          onComplete={() => setShowPreReveal(false)}
        />
      )}
    </div>
  );
}
