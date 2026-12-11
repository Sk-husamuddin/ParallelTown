/**
 * PreviewCard — PREVIEW & REFUSAL states matching Stitch 02 & 03 blueprints.
 *
 * - Zero backdrop blur (flat #111111/45 scrim behind solid white #FFFFFF card).
 * - Modeled preview: cobalt-blue structural frame, parsed scenario, humanized deltas, Confirm / Edit / Cancel.
 * - Unmodeled / out-of-scope refusal: veto-red structural frame (03_refusal_state), closest supported hint.
 */

import { useEffect } from "react";
import { createPortal } from "react-dom";
import { formatEventDelta, SCENARIO_LABELS } from "@/utils/terminology";

interface PreviewCardProps {
  event: { text: string; event_id: string | null };
  response: {
    parsed_event_id: string;
    modeled: boolean;
    message: string;
    proposed_deltas?: Record<string, unknown>;
    parser: "fast_path" | "llm" | "refused";
    llm_used: boolean;
    closest_supported?: string;
  };
  submitting?: boolean;
  confirmError?: string | null;
  onConfirm: () => void;
  onEdit: () => void;
  onCancel: () => void;
}

const parserLabel = (parser: string) => {
  switch (parser) {
    case "fast_path":
      return "Offline Rules";
    case "llm":
      return "AI Parser";
    case "refused":
      return "Unsupported";
    default:
      return parser;
  }
};

export function PreviewCard({
  event,
  response,
  submitting = false,
  confirmError = null,
  onConfirm,
  onEdit,
  onCancel,
}: PreviewCardProps) {
  const deltas = response.proposed_deltas ?? {};
  const isRefused = !response.modeled;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting) {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onCancel, submitting]);

  const modal = (
    <>
      <div
        className="fixed inset-0 z-50 bg-primary/45"
        onClick={() => {
          if (!submitting) onCancel();
        }}
        aria-hidden="true"
      />
      <div
        className="fixed inset-0 z-[60] flex items-center justify-center p-3 sm:p-6 pointer-events-none"
        role="dialog"
        aria-modal="true"
        aria-label={isRefused ? "Event Refused" : "Confirm Grid Event"}
      >
        <div
          className={`bg-surface rounded w-full max-w-xl max-h-[92vh] overflow-y-auto p-4 sm:p-6 pointer-events-auto flex flex-col gap-4 ${
            isRefused
              ? "border-2 border-veto-red"
              : "border border-cobalt-blue"
          }`}
        >
          <header className="flex items-center justify-between border-b border-outline pb-3 gap-3">
            <div className="flex items-center gap-2.5">
              {isRefused ? (
                <span className="font-mono text-mono-xs px-2 py-0.5 rounded bg-veto-bg text-veto-text border border-veto-red font-semibold uppercase">
                  EVENT REFUSED
                </span>
              ) : (
                <span className="font-mono text-mono-xs px-2 py-0.5 rounded bg-surface-canvas text-on-surface border border-outline font-semibold uppercase">
                  EVENT PREVIEW
                </span>
              )}
              <h2 className="font-headline text-headline-md text-on-surface">
                {isRefused
                  ? "Request Blocked by Safety Scope"
                  : "Confirm Grid Event"}
              </h2>
            </div>
            <span
              data-testid="parser-badge"
              className={`font-mono text-mono-xs px-2 py-0.5 rounded border shrink-0 ${
                response.parser === "refused"
                  ? "border-veto-red bg-veto-bg text-veto-text"
                  : response.parser === "llm"
                  ? "border-cobalt-blue bg-cobalt-blue text-on-cobalt-blue"
                  : "border-outline bg-surface-canvas text-muted"
              }`}
            >
              {parserLabel(response.parser)}
            </span>
          </header>

          <div className="bg-surface-canvas border border-outline rounded p-3 flex flex-col gap-1">
            <span className="font-mono text-mono-xs text-muted uppercase">
              You said
            </span>
            <div className="font-mono text-mono-sm text-on-surface whitespace-pre-wrap">
              {event.text}
            </div>
          </div>

          {response.modeled && response.parsed_event_id && (
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-mono text-mono-xs text-muted uppercase">
                Detected Scenario:
              </span>
              <span className="font-mono text-mono-xs px-2.5 py-0.5 rounded bg-surface-canvas border border-outline text-cobalt-blue font-semibold">
                {SCENARIO_LABELS[response.parsed_event_id] ??
                  response.parsed_event_id}
              </span>
            </div>
          )}

          {!response.modeled && (
            <div className="flex flex-col gap-3">
              <div className="bg-veto-bg border border-veto-red rounded p-3.5 flex flex-col gap-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-mono-xs font-semibold text-veto-text uppercase">
                    Refusal — out of scope
                  </span>
                  <span className="font-mono text-mono-xs text-veto-text">
                    HARD CONSTRAINT
                  </span>
                </div>
                <p className="font-body text-body-sm text-veto-text whitespace-pre-wrap">
                  {response.message}
                </p>
              </div>
              {response.closest_supported && (
                <div className="bg-approved-bg border border-approved-green rounded p-3.5 flex flex-col gap-1">
                  <span className="font-mono text-mono-xs font-semibold text-approved-text uppercase">
                    Closest Supported Alternative
                  </span>
                  <p className="font-body text-body-sm text-on-surface">
                    {response.closest_supported}
                  </p>
                </div>
              )}
            </div>
          )}

          {response.modeled && (
            <div className="flex flex-col gap-2">
              <span className="font-mono text-mono-xs text-muted uppercase">
                What changes
              </span>
              <div className="bg-surface-canvas border border-outline rounded p-3 font-body text-body-sm text-on-surface whitespace-pre-wrap">
                {response.message}
              </div>
              {Object.keys(deltas).length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {Object.entries(deltas).map(([key, value]) => {
                    const fmt = formatEventDelta(key, value);
                    return (
                      <span
                        key={key}
                        className="font-mono text-mono-xs px-2.5 py-0.5 rounded border border-outline bg-surface text-on-surface tabular-nums"
                      >
                        {fmt.label}: {fmt.valueText}
                      </span>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {confirmError && (
            <div
              data-testid="confirm-error-banner"
              className="bg-veto-bg border border-veto-red rounded p-3 font-mono text-mono-xs text-veto-text"
            >
              {confirmError}
            </div>
          )}

          <footer className="flex flex-wrap items-center gap-2.5 sm:gap-3 border-t border-outline pt-4">
            <button
              type="button"
              onClick={onConfirm}
              disabled={!response.modeled || submitting}
              className={`px-5 py-2 rounded font-mono text-mono-sm uppercase tracking-wider transition-colors duration-state-change ${
                !response.modeled || submitting
                  ? "bg-surface-muted text-muted border border-outline cursor-not-allowed"
                  : "bg-primary text-on-primary border border-primary hover:opacity-90"
              }`}
            >
              {submitting ? "Applying…" : "Confirm"}
            </button>
            <button
              type="button"
              onClick={onEdit}
              disabled={submitting}
              className="px-4 py-2 rounded border border-outline bg-surface text-on-surface hover:border-primary font-mono text-mono-sm uppercase"
            >
              Edit
            </button>
            <button
              type="button"
              onClick={onCancel}
              disabled={submitting}
              className="ml-auto px-4 py-2 rounded border border-outline bg-surface text-muted hover:text-on-surface hover:border-primary font-mono text-mono-sm uppercase"
            >
              Cancel
            </button>
          </footer>
        </div>
      </div>
    </>
  );

  if (typeof document !== "undefined") {
    return createPortal(modal, document.body);
  }
  return modal;
}
