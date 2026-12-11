/**
 * DecisionStoryStepper — Guided 7-stage plain-English walkthrough of one
 * backend planning run (`PlanResponse` + `ManagerBriefing` + `MicrogridState`).
 *
 * Phase 1 + Phase 2:
 *   - Stages 1–6 (Detect, Impact, Agents, 8 Futures, Physics Check, Best Plan)
 *   - Stage 7 (Manager Briefing, Dashboard & Telegram status, Countdown, Fallback, Execution Result)
 *   - Before-vs-After Result Cards after Stage 6/7
 *   - Next / Back / Pause / Auto-play (default OFF, 5 s/stage) / Replay from stored trace
 */

import { useEffect, useMemo, useState } from "react";
import { BeforeAfterResultCards } from "@/components/Story/BeforeAfterResultCards";
import { ViewportGrid } from "@/scene/ViewportGrid";
import { useAppStore, type ActiveApprovalRecord } from "@/state/store";
import {
  STORY_STAGES,
  buildDecisionStory,
  type AgentConsultView,
  type StoryDetailItem,
} from "@/state/decisionStory";
import type { EventResponse } from "@/api/client";
import type {
  ManagerBriefing,
  MicrogridState,
  PlanResponse,
} from "@/models/contract";
import { pickAlternativeFallback } from "@/utils/terminology";

const AUTOPLAY_INTERVAL_MS = 5000;
const MAX_STAGE_INDEX = STORY_STAGES.length - 1; // 6 (Stage 7)

interface DecisionStoryStepperProps {
  plan: PlanResponse;
  briefing: ManagerBriefing | null;
  liveState: MicrogridState | null;
  eventResponse: Partial<EventResponse> | null;
  activeApproval: ActiveApprovalRecord | null;
  telegramEnabled: boolean;
  telegramConfigured: boolean;
  approvalSubmitting: boolean;
  dispatchingTelegram: boolean;
  resendingTelegram: boolean;
  decisionError: string | null;
  replayNonce: number;
  replayStatus: {
    loading: boolean;
    verified: boolean | null;
    replayId: string | null;
    error: string | null;
  };
  onStageChange?: (stageIndex: number) => void;
  onHighlightAgent?: (agent: AgentConsultView | null) => void;
  onRespondApproval: (approved: boolean) => void;
  onResendTelegram: (briefingId: string) => void;
  onReplay: () => void;
}

function DetailsExpander({
  items,
  label = "Details (raw numbers)",
}: {
  items: StoryDetailItem[];
  label?: string;
}) {
  const [open, setOpen] = useState(false);

  return (
    <div className="border-t border-outline pt-3 mt-2">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="inline-flex items-center gap-2 font-mono text-mono-sm text-cobalt-blue hover:underline"
      >
        <span>{open ? "▾" : "▸"}</span>
        <span>{label}</span>
      </button>
      {open && (
        <dl className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-2 bg-surface-canvas border border-outline rounded p-3">
          {items.map((item) => (
            <div key={item.label} className="flex flex-col gap-0.5">
              <dt className="font-mono text-mono-xs text-muted uppercase">
                {item.label}
              </dt>
              <dd className="font-mono text-mono-sm text-on-surface tabular-nums">
                {item.value}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

export function DecisionStoryStepper({
  plan,
  briefing,
  liveState,
  eventResponse,
  activeApproval,
  telegramEnabled,
  telegramConfigured,
  approvalSubmitting,
  dispatchingTelegram,
  resendingTelegram,
  decisionError,
  replayNonce,
  replayStatus,
  onStageChange,
  onHighlightAgent,
  onRespondApproval,
  onResendTelegram,
  onReplay,
}: DecisionStoryStepperProps) {
  const [stageIndex, setStageIndex] = useState(0);
  const [autoPlay, setAutoPlay] = useState(false); // Default OFF for first run
  const [paused, setPaused] = useState(false);
  const [activeAgentIdx, setActiveAgentIdx] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const setSelectedAgentFilter = useAppStore((s) => s.setSelectedAgentFilter);
  const requestCameraFocus = useAppStore((s) => s.requestCameraFocus);

  const story = useMemo(
    () =>
      buildDecisionStory({
        plan,
        briefing,
        liveState,
        eventResponse,
      }),
    [plan, briefing, liveState, eventResponse],
  );

  // Notify parent whenever stageIndex changes (e.g. so Stage 7 can arm deferred timer)
  useEffect(() => {
    onStageChange?.(stageIndex);
  }, [stageIndex, onStageChange]);

  // Reset back to Stage 1 whenever a new plan or Replay is triggered (keeping Auto-play OFF)
  useEffect(() => {
    setStageIndex(0);
    setAutoPlay(false);
    setPaused(false);
    setActiveAgentIdx(0);
  }, [plan.replay_id, replayNonce]);

  // Auto-play timer: 5 seconds per stage when ON and not paused
  useEffect(() => {
    if (!autoPlay || paused) return;
    if (stageIndex >= MAX_STAGE_INDEX) {
      setAutoPlay(false);
      return;
    }
    const id = window.setTimeout(() => {
      setStageIndex((i) => Math.min(MAX_STAGE_INDEX, i + 1));
    }, AUTOPLAY_INTERVAL_MS);
    return () => window.clearTimeout(id);
  }, [autoPlay, paused, stageIndex]);

  // Highlight active agent on the 3D town during Stage 3 ("agents")
  useEffect(() => {
    const activeStage = STORY_STAGES[stageIndex]?.id;
    if (activeStage === "agents") {
      const agent = story.agents.views[activeAgentIdx] ?? story.agents.views[0];
      if (agent) {
        setSelectedAgentFilter(agent.nodeId);
        requestCameraFocus(agent.cameraPreset);
        onHighlightAgent?.(agent);
      }
    } else {
      setSelectedAgentFilter(null);
      onHighlightAgent?.(null);
    }
  }, [
    stageIndex,
    activeAgentIdx,
    story.agents.views,
    setSelectedAgentFilter,
    requestCameraFocus,
    onHighlightAgent,
  ]);

  useEffect(() => {
    return () => {
      useAppStore.getState().setSelectedAgentFilter(null);
    };
  }, []);

  // Approval countdown clock while pending
  const approvalStatus =
    activeApproval?.status ?? briefing?.approval.status ?? "not_required";
  const isPending = approvalStatus === "pending";

  useEffect(() => {
    if (!isPending) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [isPending, activeApproval?.briefing_id]);

  const effectiveExpiresAtMs =
    activeApproval?.expires_at != null
      ? activeApproval.expires_at * 1000
      : briefing?.approval.expires_at != null
      ? briefing.approval.expires_at * 1000
      : null;

  const timerArmed = effectiveExpiresAtMs != null;
  const secondsLeft =
    isPending && effectiveExpiresAtMs != null
      ? Math.max(0, Math.ceil((effectiveExpiresAtMs - nowMs) / 1000))
      : isPending
      ? 90
      : 0;

  const selectedActionId =
    activeApproval?.action_id ??
    briefing?.decision.selected_action_id ??
    plan.selected_action_id;

  const altPick = pickAlternativeFallback(plan.tiles, selectedActionId);
  const backupActionId =
    activeApproval?.backup_plan_id ??
    briefing?.approval.fallback.action_id ??
    altPick.tile?.action_id ??
    null;

  const fallbackPolicy =
    briefing?.approval.fallback.policy ??
    story.winner.fallbackNote;

  const currentMeta = STORY_STAGES[stageIndex] ?? STORY_STAGES[0];

  const handlePrev = () => {
    setAutoPlay(false);
    setStageIndex((i) => Math.max(0, i - 1));
  };

  const handleNext = () => {
    setAutoPlay(false);
    setStageIndex((i) => Math.min(MAX_STAGE_INDEX, i + 1));
  };

  const handleToggleAutoPlay = () => {
    if (!autoPlay) {
      if (stageIndex >= MAX_STAGE_INDEX) {
        setStageIndex(0);
      }
      setPaused(false);
      setAutoPlay(true);
    } else {
      setAutoPlay(false);
      setPaused(false);
    }
  };

  // Stage 7 plain-English status sentence
  const managerSentence = useMemo(() => {
    if (approvalStatus === "approved_executed") {
      return `Approved by ${activeApproval?.responded_by ?? "operator"}: ${selectedActionId ?? "chosen plan"} has been applied cleanly to the live town.`;
    }
    if (approvalStatus === "timed_out_fallback_executed") {
      return `No manager reply arrived within 90 seconds, so the safety system automatically applied fallback plan ${backupActionId ?? "(hold state)"}.`;
    }
    if (approvalStatus === "rejected_rebrief") {
      return `Original plan was rejected; the manager has been sent the backup option ${backupActionId ?? ""} for review.`;
    }
    if (approvalStatus === "executing") {
      return `Executing ${selectedActionId ?? "selected plan"} on the live town microgrid now.`;
    }
    if (approvalStatus === "pending") {
      return plan.requires_manager_approval
        ? "Waiting for a human manager to approve or reject this plan before execution (both dashboard and Telegram are linked)."
        : `Ready for operator sign-off or automatic execution of ${selectedActionId ?? "the chosen plan"} within the 90-second review window.`;
    }
    return `No manager approval is required for ${selectedActionId ?? "this Tier-3 / battery action"} — the grid applies it safely.`;
  }, [
    approvalStatus,
    activeApproval?.responded_by,
    selectedActionId,
    backupActionId,
    plan.requires_manager_approval,
  ]);

  const managerDetails: StoryDetailItem[] = [
    {
      label: "Briefing ID",
      value: activeApproval?.briefing_id ?? briefing?.briefing_id ?? "—",
    },
    { label: "Replay ID", value: plan.replay_id },
    { label: "Approval status", value: approvalStatus },
    {
      label: "Responded by",
      value: activeApproval?.responded_by ?? briefing?.approval.responded_by ?? "Pending / None",
    },
    {
      label: "Telegram switch",
      value: !telegramConfigured
        ? "Not configured"
        : telegramEnabled
        ? "ON (live bot alerts)"
        : "OFF (paused — dashboard only)",
    },
    {
      label: "Fallback policy",
      value: backupActionId ? `Backup: ${backupActionId}` : fallbackPolicy,
    },
  ];

  const telegramWarning =
    activeApproval?.telegram_warning ?? briefing?.telegram_warning ?? null;
  const activeBriefingId =
    activeApproval?.briefing_id ?? briefing?.briefing_id ?? null;

  return (
    <div
      data-testid="decision-story-stepper"
      className="flex flex-col gap-4 bg-surface border border-outline rounded p-3.5 sm:p-5"
    >
      {/* Persistent 7-stage horizontal stepper bar */}
      <nav aria-label="Decision Story stages" className="w-full overflow-x-auto pb-1">
        <ol className="grid grid-cols-7 gap-2 min-w-[700px]">
          {STORY_STAGES.map((stage) => {
            const isActive = stage.index === stageIndex;
            const isVisited = stage.index < stageIndex;
            return (
              <li key={stage.id}>
                <button
                  type="button"
                  data-testid={`story-step-${stage.id}`}
                  onClick={() => {
                    setAutoPlay(false);
                    setStageIndex(stage.index);
                  }}
                  aria-current={isActive ? "step" : undefined}
                  className={`w-full text-left px-3 py-2.5 rounded border transition-colors duration-state-change flex flex-col gap-1 ${
                    isActive
                      ? "bg-cobalt-blue text-on-cobalt-blue border-cobalt-blue"
                      : isVisited
                      ? "bg-approved-bg text-approved-text border-approved-green"
                      : "bg-surface-canvas text-on-surface border-outline hover:border-primary"
                  }`}
                >
                  <div className="flex items-center justify-between gap-1 font-mono text-mono-xs tabular-nums">
                    <span className="font-semibold">{stage.n}/7</span>
                  </div>
                  <div className="font-label text-label-lg font-semibold truncate">
                    {stage.shortLabel}
                  </div>
                </button>
              </li>
            );
          })}
        </ol>
      </nav>

      {/* Story Navigation, Auto-play & Replay Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-y border-outline py-3 bg-surface-canvas px-4 rounded">
        <div className="flex items-center gap-2">
          <button
            type="button"
            data-testid="story-back-btn"
            onClick={handlePrev}
            disabled={stageIndex === 0}
            className="px-4 py-2 rounded border border-outline bg-surface font-mono text-mono-sm text-on-surface hover:border-primary disabled:opacity-40 disabled:cursor-not-allowed uppercase"
          >
            ← Back
          </button>
          <button
            type="button"
            data-testid="story-next-btn"
            onClick={handleNext}
            disabled={stageIndex >= MAX_STAGE_INDEX}
            className="px-4 py-2 rounded border border-primary bg-primary text-on-primary font-mono text-mono-sm hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed uppercase"
          >
            Next →
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-testid="story-autoplay-toggle"
            onClick={handleToggleAutoPlay}
            className={`px-3.5 py-2 rounded border font-mono text-mono-sm uppercase transition-colors duration-state-change ${
              autoPlay
                ? "bg-cobalt-blue text-on-cobalt-blue border-cobalt-blue"
                : "bg-surface text-on-surface border-outline hover:border-primary"
            }`}
          >
            Auto-play (5s): {autoPlay ? "ON" : "OFF"}
          </button>
          {autoPlay && (
            <button
              type="button"
              data-testid="story-pause-btn"
              onClick={() => setPaused((p) => !p)}
              className="px-3.5 py-2 rounded border border-outline bg-surface font-mono text-mono-sm text-on-surface hover:border-primary uppercase"
            >
              {paused ? "Resume" : "Pause"}
            </button>
          )}
          <button
            type="button"
            data-testid="story-replay-btn"
            disabled={replayStatus.loading}
            onClick={onReplay}
            className="px-3.5 py-2 rounded border border-outline bg-surface font-mono text-mono-sm text-on-surface hover:border-cobalt-blue disabled:opacity-50 uppercase"
            title="Fetch stored trace & hash from /replay/{id} and re-play from Stage 1"
          >
            {replayStatus.loading ? "Replaying…" : "↻ Replay"}
          </button>
          <span className="font-mono text-mono-sm text-muted pl-1 tabular-nums">
            Stage {currentMeta.n} of 7
          </span>
        </div>
      </div>

      {/* Replay loading skeleton so waiting never looks frozen */}
      {replayStatus.loading && (
        <div
          data-testid="story-replay-loading"
          className="px-4 py-3 rounded border border-cobalt-blue bg-surface-canvas font-mono text-mono-xs text-cobalt-blue animate-pulse"
        >
          Verifying stored trace & SHA-256 hash…
        </div>
      )}

      {/* Deterministic Replay verification pill when active */}
      {(replayStatus.verified !== null || replayStatus.error) && (
        <div
          data-testid="story-replay-banner"
          className={`px-4 py-2 rounded border font-mono text-mono-xs flex flex-wrap items-center justify-between gap-2 ${
            replayStatus.error || replayStatus.verified === false
              ? "bg-veto-bg border-veto-red text-veto-text"
              : "bg-approved-bg border-approved-green text-approved-text"
          }`}
        >
          <span>
            {replayStatus.error
              ? `Replay error: ${replayStatus.error}`
              : replayStatus.verified
              ? `✓ Replaying verified stored trace (${replayStatus.replayId}) — SHA-256 hash matches`
              : `⚠ Replay hash mismatch for ${replayStatus.replayId}`}
          </span>
        </div>
      )}

      {/* Active Stage Content (Only one stage active at a time) */}
      <article
        key={currentMeta.id}
        data-testid={`story-panel-${currentMeta.id}`}
        className="flex flex-col gap-4 pt-1"
      >
        <header className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="font-headline text-[22px] leading-7 font-semibold text-on-surface">
            Stage {currentMeta.n}: {currentMeta.title}
          </h2>
          <span className="font-mono text-mono-xs text-muted uppercase">
            {story.scenarioLabel} · {story.replayId}
          </span>
        </header>

        {/* Stage 1: Event Detected */}
        {currentMeta.id === "detect" && (
          <>
            <p className="text-[16px] leading-relaxed text-on-surface">
              {story.detect.sentence}
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="p-4 rounded border border-outline bg-surface-canvas">
                <div className="font-mono text-mono-xs text-muted uppercase">
                  Event Type
                </div>
                <div className="mt-1 text-[18px] font-semibold text-on-surface">
                  {story.detect.eventLabel}
                </div>
              </div>
              <div className="p-4 rounded border border-outline bg-surface-canvas">
                <div className="font-mono text-mono-xs text-muted uppercase">
                  When Detected
                </div>
                <div className="mt-1 text-[18px] font-semibold text-on-surface tabular-nums">
                  {story.detect.whenText}
                </div>
              </div>
            </div>
            <DetailsExpander items={story.detect.details} />
          </>
        )}

        {/* Stage 2: Impact on the Town */}
        {currentMeta.id === "impact" && (
          <>
            <p className="text-[16px] leading-relaxed text-on-surface">
              {story.impact.sentence}
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {story.impact.metrics.map((m) => (
                <div
                  key={m.label}
                  className={`p-4 rounded border ${
                    m.alert
                      ? "bg-veto-bg border-veto-red"
                      : "bg-surface-canvas border-outline"
                  }`}
                >
                  <div className="font-mono text-mono-xs text-muted uppercase">
                    {m.label}
                  </div>
                  <div
                    className={`mt-1 font-mono text-[20px] font-semibold tabular-nums ${
                      m.alert ? "text-veto-text" : "text-on-surface"
                    }`}
                  >
                    {m.value}
                  </div>
                  <div className="mt-1 text-[14px] text-on-surface-muted">
                    {m.note}
                  </div>
                </div>
              ))}
            </div>
            <DetailsExpander items={story.impact.details} />
          </>
        )}

        {/* Stage 3: Agents Consult */}
        {currentMeta.id === "agents" && (
          <>
            <p className="text-[16px] leading-relaxed text-on-surface">
              {story.agents.sentence}
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {story.agents.views.map((agent, idx) => {
                const isSelected = idx === activeAgentIdx;
                return (
                  <button
                    key={agent.id}
                    type="button"
                    data-testid={`story-agent-${agent.id}`}
                    onClick={() => setActiveAgentIdx(idx)}
                    className={`text-left p-4 rounded border transition-colors duration-state-change flex flex-col gap-2 ${
                      isSelected
                        ? "border-2 border-cobalt-blue bg-surface"
                        : "border-outline bg-surface-canvas hover:border-primary"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[16px] text-on-surface">
                        {agent.name}
                      </span>
                      <span
                        className={`font-mono text-mono-xs px-2 py-0.5 rounded border tabular-nums ${
                          agent.severity === "alert"
                            ? "bg-veto-bg text-veto-text border-veto-red"
                            : agent.severity === "warn"
                            ? "bg-warn-bg text-warn-amber border-warn-amber"
                            : "bg-approved-bg text-approved-text border-approved-green"
                        }`}
                      >
                        {agent.metricBadge}
                      </span>
                    </div>
                    <p className="text-[16px] leading-snug text-on-surface-muted">
                      {agent.oneLine}
                    </p>
                    <div className="font-mono text-mono-xs text-cobalt-blue uppercase">
                      {isSelected
                        ? "● Active & glowing on 3D town"
                        : "Click to highlight on 3D town"}
                    </div>
                  </button>
                );
              })}
            </div>
            <DetailsExpander items={story.agents.details} />
          </>
        )}

        {/* Stage 4: 8 Futures Generated — 3D 8-tile matrix + LLM candidates */}
        {currentMeta.id === "futures" && (
          <>
            <p className="text-[16px] leading-relaxed text-on-surface">
              {story.futures.sentence}
            </p>

            {/* Real 4x2 3D Viewport Grid for all 8 candidate futures */}
            <div
              data-testid="story-8-futures-3d-grid"
              className="relative w-full h-[680px] sm:h-[640px] lg:h-[420px] rounded border border-primary bg-viewport-dark overflow-hidden"
            >
              <ViewportGrid tiles={plan.tiles} />
            </div>

            {/* LLM-generated candidate proposals when Groq / LLM advisor was active */}
            {story.futures.llmCandidates.length > 0 && (
              <div
                data-testid="story-llm-candidates"
                className="p-4 rounded border border-cobalt-blue bg-surface-canvas flex flex-col gap-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-mono-sm font-semibold text-cobalt-blue uppercase">
                    LLM-Generated Candidate Proposals ({story.futures.llmCandidates.length})
                  </span>
                  {story.futures.llmSummary && (
                    <span className="font-mono text-mono-xs text-muted tabular-nums">
                      {story.futures.llmSummary.approved} approved · {story.futures.llmSummary.inTop3} in Top 3
                      {story.futures.llmSummary.model ? ` · ${story.futures.llmSummary.model}` : ""}
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  {story.futures.llmCandidates.map((cand) => (
                    <div
                      key={cand.proposalId}
                      className="p-3 rounded border border-outline bg-surface flex flex-col gap-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-mono-xs px-1.5 py-0.5 rounded bg-cobalt-blue text-on-cobalt-blue uppercase">
                            LLM
                          </span>
                          <span className="font-mono text-mono-xs font-semibold text-on-surface">
                            {cand.proposalId}
                          </span>
                        </div>
                        <span
                          className={`font-mono text-[11px] px-2 py-0.5 rounded border uppercase ${
                            cand.statusLabel === "Approved"
                              ? "bg-approved-bg text-approved-text border-approved-green"
                              : cand.statusLabel === "Vetoed" || cand.statusLabel === "Refused"
                              ? "bg-veto-bg text-veto-text border-veto-red"
                              : "bg-surface-canvas text-muted border-outline"
                          }`}
                        >
                          {cand.statusLabel}
                          {cand.inTop3 ? " · Top 3" : ""}
                        </span>
                      </div>
                      <div className="text-[15px] font-medium text-on-surface">
                        {cand.rationale}
                      </div>
                      <div className="text-[14px] text-on-surface-muted">
                        {cand.actionOneLine}
                      </div>
                      {cand.hotspotC != null && (
                        <div className="font-mono text-mono-xs text-muted tabular-nums">
                          Worst peak {cand.hotspotC.toFixed(1)} °C · ENS {(cand.ensKwh ?? 0).toFixed(1)} kWh
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div
              data-testid="story-8-futures-grid"
              className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3"
            >
              {story.futures.items.map((item) => (
                <div
                  key={item.actionId}
                  data-testid={`future-card-${item.actionId}`}
                  className={`p-3.5 rounded border flex flex-col gap-2 ${
                    item.isLive
                      ? "bg-surface-muted border-outline-strong"
                      : "bg-surface-canvas border-outline"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-mono-sm font-semibold text-on-surface uppercase">
                      {item.actionId}
                    </span>
                    <div className="flex items-center gap-1">
                      {item.source === "llm" && (
                        <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-cobalt-blue text-on-cobalt-blue uppercase">
                          LLM
                        </span>
                      )}
                      {item.isLive && (
                        <span className="font-mono text-[11px] px-1.5 py-0.5 rounded border border-outline bg-surface text-muted uppercase">
                          Baseline
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="font-label text-[14px] font-semibold text-on-surface">
                    {item.label}
                  </div>
                  <p className="text-[16px] leading-snug text-on-surface-muted">
                    {item.actionOneLine}
                  </p>
                </div>
              ))}
            </div>
            <DetailsExpander items={story.futures.details} />
          </>
        )}

        {/* Stage 5: Physics Check */}
        {currentMeta.id === "physics" && (
          <>
            <p className="text-[16px] leading-relaxed text-on-surface">
              {story.physics.sentence}
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <span className="font-mono text-mono-sm px-3 py-1.5 rounded border border-approved-green bg-approved-bg text-approved-text font-semibold tabular-nums">
                Passed physics safety: {story.physics.approvedCount}
              </span>
              <span className="font-mono text-mono-sm px-3 py-1.5 rounded border border-veto-red bg-veto-bg text-veto-text font-semibold tabular-nums">
                Blocked by safety limits: {story.physics.vetoedCount}
              </span>
            </div>
            <div
              data-testid="story-physics-checks"
              className="grid grid-cols-1 md:grid-cols-2 gap-3"
            >
              {story.physics.checks.map((chk) => (
                <div
                  key={chk.actionId}
                  className={`p-4 rounded border flex flex-col gap-2 ${
                    chk.passed
                      ? "bg-approved-bg/60 border-approved-green"
                      : "bg-veto-bg/60 border-veto-red"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-mono-sm font-semibold text-on-surface">
                      {chk.actionId} · {chk.label}
                    </span>
                    <span
                      className={`font-mono text-mono-xs px-2 py-0.5 rounded border uppercase font-semibold ${
                        chk.passed
                          ? "bg-approved-bg text-approved-text border-approved-green"
                          : "bg-veto-bg text-veto-text border-veto-red"
                      }`}
                    >
                      {chk.passed ? "Pass" : "Rejected"}
                    </span>
                  </div>
                  <p
                    className={`text-[16px] leading-snug font-medium ${
                      chk.passed ? "text-approved-text" : "text-veto-text"
                    }`}
                  >
                    {chk.reasonLine}
                  </p>
                  <div className="font-mono text-mono-xs text-muted tabular-nums">
                    Peak {chk.hotspotC.toFixed(1)} °C · Feeder {chk.maxFeederPu.toFixed(2)} pu · Tank {chk.minTankM.toFixed(2)} m
                  </div>
                </div>
              ))}
            </div>
            <DetailsExpander items={story.physics.details} />
          </>
        )}

        {/* Stage 6: Best Plan Picked + Before-vs-After Result Cards */}
        {currentMeta.id === "winner" && (
          <>
            <p className="text-[16px] leading-relaxed text-on-surface">
              {story.winner.sentence}
            </p>

            <div className="p-4 rounded border border-outline bg-surface-canvas flex flex-col gap-1.5">
              <div className="font-mono text-mono-xs font-semibold text-muted uppercase">
                How the safe plans are ranked (in strict priority order)
              </div>
              {story.winner.rankingSummary.map((line) => (
                <div key={line} className="text-[16px] text-on-surface">
                  {line}
                </div>
              ))}
            </div>

            {story.winner.hasApprovedPlan ? (
              <div className="flex flex-col gap-2.5">
                {story.winner.rankedApproved.map((opt) => (
                  <div
                    key={opt.actionId}
                    data-testid={`ranked-option-${opt.actionId}`}
                    className={`p-4 rounded border flex flex-wrap items-center justify-between gap-3 ${
                      opt.isWinner
                        ? "border-2 border-cobalt-blue bg-approved-bg"
                        : "border-outline bg-surface-canvas"
                    }`}
                  >
                    <div className="flex items-center gap-3">
                      <span
                        className={`font-mono text-mono-sm font-semibold px-2.5 py-1 rounded ${
                          opt.isWinner
                            ? "bg-cobalt-blue text-on-cobalt-blue"
                            : "bg-surface border border-outline text-on-surface"
                        }`}
                      >
                        #{opt.rank} {opt.isWinner ? "WINNER" : ""}
                      </span>
                      <div className="font-semibold text-[16px] text-on-surface">
                        {opt.actionId}: {opt.label}
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-3 font-mono text-mono-sm text-on-surface tabular-nums">
                      <span>ENS: {opt.ensKwh.toFixed(1)} kWh</span>
                      <span>Battery: {opt.batteryKwh.toFixed(1)} kWh</span>
                      <span>Hotspot: {opt.hotspotC.toFixed(1)} °C</span>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div
                data-testid="no-approved-plan-box"
                className="p-4 rounded border-2 border-veto-red bg-veto-bg flex flex-col gap-3"
              >
                <div className="font-mono text-mono-sm font-semibold text-veto-text uppercase">
                  No Automated Plan Passed All Constraints
                </div>
                <ul className="list-disc pl-5 flex flex-col gap-1 text-[16px] text-veto-text">
                  {story.winner.blockingConstraints.map((reason) => (
                    <li key={reason}>{reason}</li>
                  ))}
                </ul>
                <div className="p-3 rounded border border-outline bg-surface text-[16px] text-on-surface">
                  <strong>Emergency fallback:</strong> {story.winner.fallbackNote}
                </div>
              </div>
            )}

            <BeforeAfterResultCards comparison={story.comparison} />
            <DetailsExpander items={story.winner.details} />
          </>
        )}

        {/* Stage 7: Manager Briefing, Controls, Countdown, Fallback & Execution Result + Result Cards */}
        {currentMeta.id === "manager" && (
          <>
            <p className="text-[16px] leading-relaxed text-on-surface">
              {managerSentence}
            </p>

            {/* Manager Briefing Card */}
            <div className="p-4 rounded border border-outline bg-surface-canvas flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-mono-sm font-semibold text-on-surface uppercase">
                  Manager Briefing
                </span>
                <div className="flex flex-wrap items-center gap-2 font-mono text-mono-xs">
                  <span
                    className={`px-2 py-0.5 rounded border ${
                      telegramEnabled
                        ? "bg-approved-bg text-approved-text border-approved-green"
                        : "bg-surface text-muted border-outline"
                    }`}
                  >
                    Telegram:{" "}
                    {!telegramConfigured
                      ? "Not configured"
                      : telegramEnabled
                      ? "ON (live bot)"
                      : "OFF (dashboard only)"}
                  </span>
                  <span className="px-2 py-0.5 rounded border border-outline bg-surface text-on-surface">
                    Dashboard: Active
                  </span>
                </div>
              </div>

              <div className="text-[16px] text-on-surface">
                <strong>Problem:</strong>{" "}
                {briefing?.problem.summary ?? story.impact.sentence}
              </div>

              {(briefing?.decision.why?.length ?? 0) > 0 && (
                <div>
                  <div className="font-mono text-mono-xs text-muted uppercase mb-1">
                    Why {selectedActionId ?? "this plan"} was recommended
                  </div>
                  <ul className="list-disc pl-5 flex flex-col gap-1 text-[16px] text-on-surface-muted">
                    {briefing!.decision.why.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                </div>
              )}

              {(briefing?.steps?.length ?? 0) > 0 && (
                <div>
                  <div className="font-mono text-mono-xs text-muted uppercase mb-1">
                    Actions to execute
                  </div>
                  <ol className="list-decimal pl-5 flex flex-col gap-1 text-[16px] text-on-surface-muted">
                    {briefing!.steps.map((s) => (
                      <li key={s.n}>{s.text}</li>
                    ))}
                  </ol>
                </div>
              )}
            </div>

            {telegramWarning && (
              <div className="p-3 rounded border border-warn-amber bg-warn-bg flex flex-wrap items-center justify-between gap-2 text-[15px] text-warn-amber">
                <span>Telegram notice: {telegramWarning}</span>
                {activeBriefingId && telegramEnabled && (
                  <button
                    type="button"
                    disabled={resendingTelegram}
                    onClick={() => onResendTelegram(activeBriefingId)}
                    className="px-3 py-1 rounded border border-warn-amber bg-surface font-mono text-mono-xs uppercase disabled:opacity-50"
                  >
                    {resendingTelegram ? "Sending…" : "Send again"}
                  </button>
                )}
              </div>
            )}

            {decisionError && (
              <div className="p-3 rounded border border-veto-red bg-veto-bg text-[16px] text-veto-text">
                {decisionError}
              </div>
            )}

            {/* Interactive Approval Controls & Countdown */}
            {isPending && (
              <div
                data-testid="story-pending-approval"
                className="p-4 rounded border-2 border-signal-orange bg-signal-orange-bg flex flex-col gap-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-mono-sm font-semibold text-signal-orange-text uppercase">
                    {!timerArmed
                      ? dispatchingTelegram && telegramEnabled
                        ? "Sending Telegram briefing…"
                        : "Starting 90s decision window…"
                      : "Awaiting Manager Approval"}
                  </span>
                  <span
                    data-testid="story-approval-countdown"
                    className={`font-mono text-mono-md font-semibold px-3 py-1 rounded border tabular-nums ${
                      !timerArmed
                        ? "bg-surface text-cobalt-blue border-cobalt-blue"
                        : secondsLeft <= 10
                        ? "bg-veto-bg text-veto-text border-veto-red"
                        : "bg-surface text-signal-orange-text border-signal-orange"
                    }`}
                  >
                    {!timerArmed ? "90s ready" : `${secondsLeft}s`}
                  </span>
                </div>

                <div className="text-[16px] text-on-surface">
                  <strong>If no answer in 90s:</strong> {fallbackPolicy}
                </div>

                <div className="flex flex-wrap gap-3">
                  <button
                    type="button"
                    data-testid="story-approve-btn"
                    onClick={() => onRespondApproval(true)}
                    disabled={approvalSubmitting || (timerArmed && secondsLeft <= 0)}
                    className="flex-1 min-w-[140px] py-2.5 px-4 rounded bg-approved-text text-on-primary font-mono text-mono-sm uppercase font-semibold hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {approvalSubmitting
                      ? "Executing…"
                      : `Approve & Apply ${selectedActionId ?? ""}`}
                  </button>
                  <button
                    type="button"
                    data-testid="story-reject-btn"
                    onClick={() => onRespondApproval(false)}
                    disabled={approvalSubmitting || (timerArmed && secondsLeft <= 0)}
                    className="flex-1 min-w-[140px] py-2.5 px-4 rounded bg-surface border border-veto-red text-veto-text hover:bg-veto-bg font-mono text-mono-sm uppercase font-semibold disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {backupActionId ? `Reject → ${backupActionId}` : "Reject"}
                  </button>
                </div>
              </div>
            )}

            {/* Terminal Execution Result Banners */}
            {approvalStatus === "executing" && (
              <div
                data-testid="story-executing-box"
                className="p-4 rounded border border-cobalt-blue bg-surface-canvas text-[16px] text-cobalt-blue font-semibold"
              >
                Applying {selectedActionId ?? "selected plan"} to the live town…
              </div>
            )}

            {approvalStatus === "approved_executed" && (
              <div
                data-testid="story-executed-box"
                className="p-4 rounded border-2 border-approved-green bg-approved-bg text-[16px] text-approved-text font-semibold"
              >
                ✓ Executed {activeApproval?.action_id ?? selectedActionId} ({plan.replay_id}) · Approved via{" "}
                {activeApproval?.responded_by ?? "dashboard"}
              </div>
            )}

            {approvalStatus === "rejected_rebrief" && (
              <div
                data-testid="story-rebrief-box"
                className="p-4 rounded border border-signal-orange bg-signal-orange-bg text-[16px] text-signal-orange-text font-semibold"
              >
                Rejected — manager re-briefed on backup option {backupActionId ?? ""}.
              </div>
            )}

            {approvalStatus === "timed_out_fallback_executed" && (
              <div
                data-testid="story-timeout-box"
                className="p-4 rounded border-2 border-veto-red bg-veto-bg text-[16px] text-veto-text font-semibold"
              >
                90s deadline reached — fallback plan {backupActionId ?? "override"} executed automatically.
              </div>
            )}

            {approvalStatus === "not_required" && (
              <div
                data-testid="story-auto-box"
                className="p-4 rounded border border-approved-green bg-approved-bg text-[16px] text-approved-text font-semibold"
              >
                ✓ Automatic Safe Action — no Tier-2 residential curtailment or outage approval needed.
              </div>
            )}

            <BeforeAfterResultCards comparison={story.comparison} />
            <DetailsExpander items={managerDetails} />
          </>
        )}
      </article>
    </div>
  );
}
