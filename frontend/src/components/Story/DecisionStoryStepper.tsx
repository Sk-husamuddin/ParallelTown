/**
 * DecisionStoryStepper — Guided 7-stage plain-English walkthrough of one
 * backend planning run (`PlanResponse` + `ManagerBriefing` + `MicrogridState`).
 *
 * Phase 1 implements Stages 1–6 (plus a read-only Stage 7 Phase 2 placeholder),
 * Next / Back / Pause / Auto-play (default OFF, 5 s per stage when ON),
 * 16px+ projector-readable typography, and a small raw-numbers details expander.
 */

import { useEffect, useMemo, useState } from "react";
import { useAppStore } from "@/state/store";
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

const AUTOPLAY_INTERVAL_MS = 5000;
const PHASE1_MAX_STAGE_INDEX = 5; // Stage 6 (0-based index 5) in Phase 1

interface DecisionStoryStepperProps {
  plan: PlanResponse;
  briefing: ManagerBriefing | null;
  liveState: MicrogridState | null;
  eventResponse: Partial<EventResponse> | null;
  /** Controlled or initial stage index; resets to 0 on new replay_id */
  onHighlightAgent?: (agent: AgentConsultView | null) => void;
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
  onHighlightAgent,
}: DecisionStoryStepperProps) {
  const [stageIndex, setStageIndex] = useState(0);
  const [autoPlay, setAutoPlay] = useState(false); // Default OFF for first run
  const [paused, setPaused] = useState(false);
  const [activeAgentIdx, setActiveAgentIdx] = useState(0);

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

  // Reset back to Stage 1 whenever a new planning run loads, keeping Auto-play OFF
  useEffect(() => {
    setStageIndex(0);
    setAutoPlay(false);
    setPaused(false);
    setActiveAgentIdx(0);
  }, [plan.replay_id]);

  // Auto-play timer: 5 seconds per stage when ON and not paused (stops at Stage 6 in Phase 1)
  useEffect(() => {
    if (!autoPlay || paused) return;
    if (stageIndex >= PHASE1_MAX_STAGE_INDEX) {
      setAutoPlay(false);
      return;
    }
    const id = window.setTimeout(() => {
      setStageIndex((i) => Math.min(PHASE1_MAX_STAGE_INDEX, i + 1));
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

  // Clear 3D agent highlight on unmount
  useEffect(() => {
    return () => {
      useAppStore.getState().setSelectedAgentFilter(null);
    };
  }, []);

  const currentMeta = STORY_STAGES[stageIndex] ?? STORY_STAGES[0];

  const handlePrev = () => {
    setAutoPlay(false);
    setStageIndex((i) => Math.max(0, i - 1));
  };

  const handleNext = () => {
    setAutoPlay(false);
    setStageIndex((i) => Math.min(STORY_STAGES.length - 1, i + 1));
  };

  const handleToggleAutoPlay = () => {
    if (!autoPlay) {
      if (stageIndex >= PHASE1_MAX_STAGE_INDEX) {
        setStageIndex(0);
      }
      setPaused(false);
      setAutoPlay(true);
    } else {
      setAutoPlay(false);
      setPaused(false);
    }
  };

  return (
    <div
      data-testid="decision-story-stepper"
      className="flex flex-col gap-4 bg-surface border border-outline rounded p-5"
    >
      {/* Persistent 7-stage horizontal stepper bar */}
      <nav aria-label="Decision Story stages" className="w-full overflow-x-auto pb-1">
        <ol className="grid grid-cols-7 gap-2 min-w-[700px]">
          {STORY_STAGES.map((stage) => {
            const isActive = stage.index === stageIndex;
            const isVisited = stage.index < stageIndex;
            const isPhase2Stub = stage.index === 6;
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
                      : isPhase2Stub
                      ? "bg-surface-muted text-muted border-outline"
                      : "bg-surface-canvas text-on-surface border-outline hover:border-primary"
                  }`}
                >
                  <div className="flex items-center justify-between gap-1 font-mono text-mono-xs tabular-nums">
                    <span className="font-semibold">
                      {stage.n}/7
                    </span>
                    {isPhase2Stub && (
                      <span className="text-[11px] uppercase opacity-80">
                        Phase 2
                      </span>
                    )}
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

      {/* Story Navigation & Auto-play Bar */}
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
            disabled={stageIndex >= STORY_STAGES.length - 1}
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
          <span className="font-mono text-mono-sm text-muted pl-2 tabular-nums">
            Stage {currentMeta.n} of 7
          </span>
        </div>
      </div>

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

        {/* Stage 4: 8 Futures Generated — 8 tiles appear HERE for the first time */}
        {currentMeta.id === "futures" && (
          <>
            <p className="text-[16px] leading-relaxed text-on-surface">
              {story.futures.sentence}
            </p>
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

        {/* Stage 6: Best Plan Picked */}
        {currentMeta.id === "winner" && (
          <>
            <p className="text-[16px] leading-relaxed text-on-surface">
              {story.winner.sentence}
            </p>

            {/* Ranking rule explanation */}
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
                      <div>
                        <div className="font-semibold text-[16px] text-on-surface">
                          {opt.actionId}: {opt.label}
                        </div>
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

            <DetailsExpander items={story.winner.details} />
          </>
        )}

        {/* Stage 7: Phase 2 placeholder */}
        {currentMeta.id === "manager" && (
          <div className="p-5 rounded border border-outline bg-surface-canvas flex flex-col gap-3">
            <p className="text-[16px] leading-relaxed text-on-surface">
              Stage 7 (interactive Manager Briefing, Approve / Reject controls, Before-vs-After Result Cards, and Replay) will be completed in Phase 2.
            </p>
            {briefing && (
              <div className="text-[16px] text-on-surface-muted">
                Current briefing status:{" "}
                <strong className="font-mono">{briefing.approval.status}</strong> ·{" "}
                {briefing.approval.required
                  ? "Human approval required before execution."
                  : "Auto-executable (Tier 3 / battery only)."}
              </div>
            )}
          </div>
        )}
      </article>
    </div>
  );
}
