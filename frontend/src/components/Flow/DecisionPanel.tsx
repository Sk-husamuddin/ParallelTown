/**
 * DecisionPanel — Bottom briefing modal matching Stitch 02_briefing_decision_states.
 *
 * Preserves manager approval flow, 90s countdown, Approve & Apply,
 * and safe Reject fallback (never applies the rejected plan).
 */

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { api, ApiError } from "@/api/client";
import { useFlowStore } from "@/state/flowStore";
import { useAppStore } from "@/state/store";
import { explainVeto } from "@/utils/terminology";
import type { ManagerBriefing, TileId } from "@/models/contract";

interface DecisionPanelProps {
  briefing: ManagerBriefing;
  onApply: () => void;
  onDismiss: () => void;
}

const DEFAULT_DEADLINE_S = 90;

export function DecisionPanel({
  briefing,
  onApply,
  onDismiss,
}: DecisionPanelProps) {
  const { setApplied, plan, approvalDeadlineMs } = useFlowStore((s) => ({
    setApplied: s.setApplied,
    plan: s.plan,
    approvalDeadlineMs: s.approvalDeadlineMs,
  }));
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<{
    code?: string;
    reason: string;
    vetoCodes?: string[];
  } | null>(null);
  const [fallbackShown, setFallbackShown] = useState(false);
  const [showOptions, setShowOptions] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const approval = briefing.approval;
  const deadlineRealS = approval.deadline_real_s ?? DEFAULT_DEADLINE_S;
  const selectedActionId =
    briefing.decision.selected_action_id ?? plan?.selected_action_id ?? null;
  const selectedTile =
    plan?.tiles?.find((t) => t.action_id === selectedActionId) ??
    plan?.selected_tile ??
    null;
  const hasApprovedSelection =
    selectedActionId != null && selectedTile?.verdict === "approved";

  const isResolved =
    approval.status === "approved_executed" ||
    approval.status === "rejected_fallback_executed" ||
    approval.status === "timed_out_fallback_executed";

  const responderLabel = approval.responded_by ?? "system";

  useEffect(() => {
    if (!approval.required || approval.status !== "pending") return;
    const effectiveDeadline =
      approvalDeadlineMs ?? Date.now() + deadlineRealS * 1000;
    const timer = window.setInterval(() => {
      const now = Date.now();
      setNowMs(now);
      if (now >= effectiveDeadline) {
        window.clearInterval(timer);
        setFallbackShown(true);
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [approval.required, approval.status, approvalDeadlineMs, deadlineRealS]);

  const effectiveDeadline =
    approvalDeadlineMs ?? nowMs + deadlineRealS * 1000;
  const secondsLeft =
    approval.required && approval.status === "pending"
      ? Math.max(0, Math.ceil((effectiveDeadline - nowMs) / 1000))
      : 0;

  const executeRespond = async (approved: boolean) => {
    if (!plan || submitting) return;
    if (!briefing.briefing_id || briefing.briefing_id === "replay") {
      onDismiss();
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await api.postApprovalRespond(briefing.briefing_id, {
        approved,
        responded_by: "dashboard",
      });
      if (res.state) useAppStore.getState().setState(res.state);
      if (res.executed_action_id) {
        setApplied(plan.replay_id, res.executed_action_id as TileId);
        onApply();
      } else {
        onDismiss();
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setError({
          code: err.code,
          reason: err.message,
          vetoCodes: err.vetoCodes,
        });
      } else {
        setError({
          reason: err instanceof Error ? err.message : "Failed to submit decision",
        });
      }
    } finally {
      setSubmitting(false);
    }
  };

  const executeApply = (_managerApproved: boolean) => executeRespond(true);
  const executeReject = () => executeRespond(false);

  const canActPending =
    approval.status === "pending" &&
    approval.required &&
    secondsLeft > 0 &&
    !submitting;

  const modal = (
    <>
      <div className="fixed inset-0 z-50 bg-primary/45" aria-hidden="true" />
      <div
        className="fixed bottom-0 left-0 right-0 z-[60] bg-surface border-t-2 border-primary p-5 max-h-[82vh] overflow-y-auto"
        role="dialog"
        aria-modal="true"
        aria-label={
          isResolved ? "Approval resolved" : "Manager briefing & decision"
        }
      >
        <div className="max-w-4xl mx-auto flex flex-col gap-4">
          {isResolved ? (
            <>
              <div className="flex items-center justify-between border-b border-outline pb-3">
                <span className="font-mono text-mono-md font-semibold text-on-surface uppercase">
                  Approval Resolved
                </span>
                <span className="font-mono text-mono-xs px-2.5 py-0.5 rounded bg-approved-bg text-approved-text border border-approved-green uppercase">
                  {approval.status}
                </span>
              </div>
              <p className="font-body text-body-md text-on-surface">
                {approval.status === "approved_executed"
                  ? "Approved and executed"
                  : approval.status === "rejected_fallback_executed"
                  ? "Rejected — fallback executed"
                  : "Timed out — fallback executed"}{" "}
                <span className="text-muted">
                  (by <span className="font-mono text-on-surface">{responderLabel}</span>)
                </span>
              </p>
              <button
                type="button"
                onClick={onDismiss}
                className="self-start px-4 py-2 rounded border border-outline bg-surface text-on-surface hover:border-primary font-mono text-mono-xs uppercase"
              >
                Back to live
              </button>
            </>
          ) : (
            <>
              <div className="flex items-center justify-between border-b border-outline pb-3">
                <span className="font-mono text-mono-md font-semibold text-on-surface uppercase">
                  Manager Briefing
                </span>
                <span className="font-mono text-mono-xs px-2 py-0.5 rounded bg-surface-canvas border border-outline text-muted">
                  narration: {briefing.narration_source}
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="bg-surface-canvas border border-outline rounded p-4 flex flex-col gap-1.5">
                  <span className="font-mono text-mono-xs text-muted uppercase">
                    Problem
                  </span>
                  <div className="font-body text-body-sm text-on-surface whitespace-pre-wrap">
                    {briefing.problem.summary}
                  </div>
                  <div className="font-mono text-mono-xs text-muted tabular-nums pt-1">
                    Worst-case peak:{" "}
                    <span className="text-veto-text font-semibold">
                      {briefing.problem.worst_case_peak_hotspot_c.toFixed(1)} °C
                    </span>{" "}
                    (limit {briefing.problem.limit_c} °C)
                    {briefing.problem.minutes_to_breach != null &&
                      ` · breach in ${briefing.problem.minutes_to_breach} min`}
                  </div>
                </div>

                <div className="bg-approved-bg border border-approved-green rounded p-4 flex flex-col gap-1.5">
                  <span className="font-mono text-mono-xs text-approved-text uppercase font-semibold">
                    Decision
                  </span>
                  <div className="font-mono text-mono-sm font-semibold text-approved-text">
                    {briefing.decision.selected_action_id
                      ? `Recommended: ${briefing.decision.selected_action_id}${
                          selectedTile?.label ? ` — ${selectedTile.label}` : ""
                        }`
                      : "No approved plan available"}
                  </div>
                  <ul className="list-disc list-inside font-body text-body-sm text-on-surface space-y-0.5">
                    {briefing.decision.why.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                </div>
              </div>

              <div>
                <button
                  type="button"
                  onClick={() => setShowOptions((v) => !v)}
                  className="font-mono text-mono-xs text-cobalt-blue underline"
                >
                  {showOptions
                    ? "Hide options weighed"
                    : `Show options weighed (${briefing.options.length})`}
                </button>
                {showOptions && (
                  <div className="mt-2 border border-outline rounded p-2 max-h-36 overflow-y-auto bg-surface-canvas divide-y divide-outline">
                    {briefing.options.map((o) => (
                      <div
                        key={o.action_id}
                        className="flex items-center gap-2 font-mono text-mono-xs py-1.5"
                      >
                        <span
                          className={`px-1.5 py-0.5 rounded border ${
                            o.verdict === "vetoed"
                              ? "border-veto-red text-veto-text bg-veto-bg"
                              : "border-approved-green text-approved-text bg-approved-bg"
                          }`}
                        >
                          {o.verdict === "vetoed" ? "✕" : "✓"}
                        </span>
                        <span className="text-on-surface font-semibold">
                          {o.action_id}
                        </span>
                        <span className="text-muted truncate">{o.label}</span>
                        <span className="ml-auto text-on-surface tabular-nums">
                          {o.worst_case_peak_hotspot_c.toFixed(1)} °C
                        </span>
                        {o.veto_code && (
                          <span
                            className="text-veto-text truncate max-w-[220px]"
                            title={explainVeto(o.veto_code)}
                          >
                            {explainVeto(o.veto_code)}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {error && (
                <div className="p-3 rounded bg-veto-bg border border-veto-red font-mono text-mono-xs text-veto-text">
                  <strong>{error.code ? `${error.code}: ` : ""}</strong>
                  {error.reason}
                </div>
              )}

              {fallbackShown && (
                <div className="p-3.5 bg-veto-bg border border-veto-red rounded flex flex-col gap-1">
                  <span className="font-mono text-mono-xs font-semibold text-veto-text uppercase">
                    ⏱ Approval timed out — fallback policy triggered
                  </span>
                  <span className="font-body text-body-sm text-veto-text">
                    {approval.fallback.policy}
                  </span>
                </div>
              )}

              {!fallbackShown &&
                approval.required &&
                approval.status === "pending" && (
                  <div className="p-4 rounded border border-signal-orange bg-signal-orange-bg flex flex-col gap-3">
                    <div className="flex items-center justify-between">
                      <span className="font-body text-body-sm font-semibold text-on-surface">
                        Manager approval required (Tier-2 curtailment or outage)
                      </span>
                      <span
                        className={`font-mono text-mono-md font-semibold px-2.5 py-0.5 rounded border tabular-nums ${
                          secondsLeft <= 10
                            ? "bg-veto-bg text-veto-text border-veto-red"
                            : "bg-surface text-signal-orange-text border-signal-orange"
                        }`}
                      >
                        {secondsLeft}s remaining
                      </span>
                    </div>
                    <div className="font-mono text-mono-xs text-on-surface-muted">
                      {approval.fallback.emergency_override &&
                      approval.fallback.action_id &&
                      (!plan?.tiles?.find(
                        (t) => t.action_id === approval.fallback.action_id,
                      ) ||
                        plan.tiles.find(
                          (t) => t.action_id === approval.fallback.action_id,
                        )?.verdict === "approved")
                        ? `If there is no reply, fallback: ${approval.fallback.action_id} — ${approval.fallback.policy}`
                        : approval.fallback.policy}
                    </div>
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => void executeApply(true)}
                        disabled={!canActPending}
                        className="px-4 py-2 rounded font-mono text-mono-sm uppercase bg-approved-text text-on-primary disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        {submitting ? "Applying…" : "Approve & Apply"}
                      </button>
                      <button
                        type="button"
                        onClick={() => void executeReject()}
                        disabled={!canActPending}
                        className="px-4 py-2 rounded font-mono text-mono-sm uppercase bg-surface border border-veto-red text-veto-text hover:bg-veto-bg disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        Reject
                      </button>
                    </div>
                  </div>
                )}

              {!approval.required && (
                <div className="flex items-center gap-3">
                  {hasApprovedSelection && selectedActionId && (
                    <button
                      type="button"
                      onClick={() => void executeApply(false)}
                      disabled={submitting}
                      className="px-4 py-2 rounded bg-primary text-on-primary font-mono text-mono-sm uppercase disabled:opacity-50"
                    >
                      {submitting ? "Applying…" : `Apply ${selectedActionId}`}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={onDismiss}
                    className="px-4 py-2 rounded border border-outline bg-surface text-on-surface hover:border-primary font-mono text-mono-sm uppercase"
                  >
                    Back to live
                  </button>
                </div>
              )}

              {approval.required && (
                <div>
                  <button
                    type="button"
                    onClick={onDismiss}
                    className="px-3 py-1.5 rounded border border-outline bg-surface text-muted hover:text-on-surface font-mono text-mono-xs uppercase"
                  >
                    Dismiss to right panel
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </>
  );

  if (typeof document !== "undefined") {
    return createPortal(modal, document.body);
  }
  return modal;
}
