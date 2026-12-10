/**
 * ThinkingPanel — 8-Stage Deterministic Reasoning Walkthrough overlay
 * matching Stitch 04_thinking_playback_overlay.
 *
 * Preserves exact stage timing, counts, and trace[] rendering (500-700 ms/step
 * auto-advance + Skip button + prefers-reduced-motion handling).
 */

import { useEffect, useState, useRef } from "react";
import { useFlowStore } from "@/state/flowStore";
import { useAppStore } from "@/state/store";
import { STAGE_LABELS } from "@/utils/terminology";
import type { PlanResponse, PlanTraceStep } from "@/models/contract";

interface ThinkingPanelProps {
  plan: PlanResponse;
}

const STEP_MS_MIN = 500;
const STEP_MS_MAX = 700;
/**
 * Task 4 (pacing for judges): every thinking step stays on screen for at
 * least READABLE_STEP_MS so the trace is readable during a demo. The existing
 * sim-clock speed controls still work — they scale the delay, but never below
 * the readable floor.
 */
const READABLE_STEP_MS = 550;

export function ThinkingPanel({ plan }: ThinkingPanelProps) {
  const { trace, compute_ms, total_candidates_evaluated } = plan;
  const { advanceTrace, setReveal, tracePlaying } = useFlowStore((s) => ({
    advanceTrace: s.advanceTrace,
    setReveal: s.setReveal,
    tracePlaying: s.tracePlaying,
  }));
  const traceIndexFromStore = useFlowStore((s) => s.traceIndex);
  const simSpeed = useAppStore((s) => s.simSpeed);

  const [stepIndex, setStepIndex] = useState(traceIndexFromStore);
  const [played, setPlayed] = useState(false);
  const timerRef = useRef<number | null>(null);
  const reducedMotion = useRef(
    typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );

  const currentStep: PlanTraceStep | null = trace[stepIndex] ?? null;

  useEffect(() => {
    if (timerRef.current) window.clearTimeout(timerRef.current);

    if (reducedMotion.current) {
      setStepIndex(Math.max(0, trace.length - 1));
      setPlayed(true);
      timerRef.current = window.setTimeout(() => {
        setReveal();
      }, 900);
      return () => {
        if (timerRef.current) window.clearTimeout(timerRef.current);
      };
    }

    if (!tracePlaying) {
      setPlayed(true);
      return;
    }

    // Speed controls (1×…24×) scale the step delay; the readable floor wins.
    const speedFactor = 12 / Math.max(1, simSpeed);
    const stepDelay = currentStep
      ? Math.max(
          READABLE_STEP_MS,
          Math.min(
            9000,
            (STEP_MS_MIN + Math.random() * (STEP_MS_MAX - STEP_MS_MIN)) *
              speedFactor,
          ),
        )
      : 0;

    timerRef.current = window.setTimeout(() => {
      if (stepIndex < trace.length - 1) {
        advanceTrace();
        setStepIndex((i) => i + 1);
      } else {
        setPlayed(true);
        timerRef.current = window.setTimeout(() => {
          setReveal();
        }, 600);
      }
    }, stepDelay);

    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tracePlaying, trace.length, stepIndex, advanceTrace, setReveal, simSpeed]);

  const handleSkip = () => {
    if (timerRef.current) window.clearTimeout(timerRef.current);
    setPlayed(true);
    setReveal();
  };

  return (
    <div
      className="fixed top-[48px] right-0 bottom-0 z-[55] w-[380px] xl:w-[440px] bg-surface border-l border-outline flex flex-col pointer-events-auto"
      aria-live="polite"
    >
      {/* Header */}
      <div className="px-5 py-4 border-b border-outline flex items-center justify-between gap-2 bg-surface">
        <div>
          <div className="flex items-center gap-2">
            <span className="font-mono text-mono-xs px-2 py-0.5 rounded bg-cobalt-blue text-on-cobalt-blue uppercase font-semibold">
              THINKING PLAYBACK
            </span>
            <span className="font-mono text-mono-xs text-muted tabular-nums">
              {compute_ms.toFixed(0)} ms
            </span>
          </div>
          <div className="font-mono text-mono-xs text-muted mt-1 tabular-nums">
            {trace.length} stages · {total_candidates_evaluated} candidates tested
          </div>
        </div>
        <button
          type="button"
          onClick={handleSkip}
          className="px-3 py-1 rounded border border-outline bg-surface-canvas font-mono text-mono-xs text-on-surface hover:border-primary uppercase"
        >
          Skip
        </button>
      </div>

      {/* Horizontal compact stage indicator pills */}
      <div className="px-4 py-2.5 border-b border-outline bg-surface-canvas grid grid-cols-4 gap-1.5 font-mono text-mono-xs">
        {trace.map((step, i) => {
          const isCurrent = i === stepIndex;
          const isDone = i < stepIndex;
          return (
            <div
              key={step.n}
              className={`px-2 py-1 rounded border truncate tabular-nums ${
                isCurrent
                  ? "bg-cobalt-blue text-on-cobalt-blue border-cobalt-blue font-semibold"
                  : isDone
                  ? "bg-approved-bg border-approved-green text-approved-text"
                  : "bg-surface border-outline text-muted"
              }`}
            >
              {step.n}. {step.stage.replace("simulate_", "sim ")}
            </div>
          );
        })}
      </div>

      {/* Steps list */}
      <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
        {trace.map((step: PlanTraceStep, i) => {
          const isCurrent = i === stepIndex;
          const isDone = i < stepIndex;
          const stepCounts = Object.entries(step.counts ?? {});
          const meta = STAGE_LABELS[step.stage];

          return (
            <div
              key={step.n}
              className={`p-3 rounded border transition-colors duration-state-change ${
                isCurrent
                  ? "bg-surface border-2 border-cobalt-blue"
                  : isDone
                  ? "bg-surface-canvas border-outline"
                  : "bg-surface border-outline opacity-55"
              }`}
            >
              <div className="flex items-start gap-2 mb-1">
                <span
                  className={`font-mono text-mono-xs font-semibold tabular-nums ${
                    isCurrent
                      ? "text-cobalt-blue"
                      : isDone
                      ? "text-approved-text"
                      : "text-muted"
                  }`}
                >
                  {step.n}.
                </span>
                <div className="flex-1 min-w-0">
                  <div className="font-body text-body-sm font-semibold text-on-surface truncate">
                    {step.title}
                  </div>
                  {meta && (
                    <div className="font-mono text-mono-xs text-muted">
                      {meta.title}
                    </div>
                  )}
                </div>
                <span className="ml-auto font-mono text-mono-xs text-muted tabular-nums shrink-0">
                  {step.elapsed_ms.toFixed(0)} ms
                </span>
              </div>
              <div className="font-body text-body-sm text-on-surface/85 leading-snug mb-2">
                {step.detail}
              </div>

              {stepCounts.length > 0 && (
                <div className="flex flex-wrap gap-1.5 mb-1.5">
                  {stepCounts.map(([key, value]) => (
                    <span
                      key={key}
                      className={`font-mono text-mono-xs px-2 py-0.5 rounded border tabular-nums ${
                        isCurrent
                          ? "border-cobalt-blue bg-surface-canvas text-cobalt-blue"
                          : "border-outline bg-surface-canvas text-muted"
                      }`}
                    >
                      {key}: {value}
                    </span>
                  ))}
                </div>
              )}

              {step.highlight_action_ids.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {step.highlight_action_ids.map((aid) => (
                    <span
                      key={aid}
                      className="font-mono text-mono-xs px-2 py-0.5 rounded border border-cobalt-blue bg-surface-canvas text-cobalt-blue font-semibold"
                    >
                      {aid}
                    </span>
                  ))}
                </div>
              )}
            </div>
          );
        })}

        {played && trace.length > 0 && (
          <div className="font-mono text-mono-xs text-muted text-center pt-1">
            Recorded trace complete — preparing visual reveal…
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="px-5 py-3 border-t border-outline bg-surface-canvas flex items-center justify-between font-mono text-mono-xs text-muted tabular-nums">
        <span>
          Stage: {currentStep?.stage ?? "—"}
        </span>
        <span>
          {stepIndex + 1} / {trace.length}
        </span>
      </div>
    </div>
  );
}
