/**
 * BeforeAfterResultCards — Shows "Do nothing" vs "Chosen plan" across
 * Energy Not Served, Battery Use, and Worst-Case Hotspot with clear up/down
 * indicators, plus the Tier-1 protected critical loads line.
 */

import type { BeforeAfterComparison } from "@/state/decisionStory";

interface BeforeAfterResultCardsProps {
  comparison: BeforeAfterComparison;
}

export function BeforeAfterResultCards({
  comparison,
}: BeforeAfterResultCardsProps) {
  if (!comparison.available) return null;

  return (
    <section
      data-testid="before-after-result-cards"
      className="bg-surface border border-outline rounded p-4 flex flex-col gap-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-outline pb-2.5">
        <div>
          <h3 className="font-mono text-mono-sm font-semibold text-on-surface uppercase">
            Before vs After Outcome
          </h3>
          <p className="text-[16px] text-on-surface-muted">
            {comparison.doNothingLabel} vs {comparison.chosenLabel}
          </p>
        </div>
        <span
          className={`font-mono text-mono-xs px-2.5 py-1 rounded border uppercase font-semibold ${
            comparison.hasApprovedPlan
              ? "bg-approved-bg text-approved-text border-approved-green"
              : "bg-veto-bg text-veto-text border-veto-red"
          }`}
        >
          {comparison.hasApprovedPlan ? "Safe Plan Verified" : "Fallback / Blocked"}
        </span>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        {comparison.metrics.map((m) => {
          const arrow =
            m.direction === "down" ? "↓" : m.direction === "up" ? "↑" : "—";
          // Lower is better for ENS, Battery use, and Hotspot temperature
          const isImproved = m.direction === "down";
          const isHotspotUnsafe = m.key === "hotspot" && m.chosenValue > 105;

          const badgeCls = isHotspotUnsafe
            ? "bg-veto-bg text-veto-text border-veto-red"
            : isImproved
            ? "bg-approved-bg text-approved-text border-approved-green"
            : m.direction === "same"
            ? "bg-surface-canvas text-muted border-outline"
            : "bg-warn-bg text-warn-amber border-warn-amber";

          return (
            <div
              key={m.key}
              data-testid={`result-card-${m.key}`}
              className="p-3.5 rounded border border-outline bg-surface-canvas flex flex-col gap-2"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-mono-xs text-muted uppercase font-semibold">
                  {m.label}
                </span>
                <span
                  className={`font-mono text-mono-xs px-2 py-0.5 rounded border font-semibold tabular-nums ${badgeCls}`}
                >
                  {arrow}{" "}
                  {m.direction === "same"
                    ? "0"
                    : `${Math.abs(m.delta).toFixed(1)} ${m.unit}`}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2 items-end pt-1">
                <div>
                  <div className="font-mono text-[11px] text-muted uppercase">
                    Do Nothing
                  </div>
                  <div className="font-mono text-[16px] text-on-surface-muted line-through-none tabular-nums">
                    {m.doNothingValue.toFixed(1)} {m.unit}
                  </div>
                </div>
                <div>
                  <div className="font-mono text-[11px] text-cobalt-blue uppercase font-semibold">
                    Chosen Plan
                  </div>
                  <div className="font-mono text-[20px] font-semibold text-on-surface tabular-nums">
                    {m.chosenValue.toFixed(1)} {m.unit}
                  </div>
                </div>
              </div>

              <div className="text-[14px] text-on-surface-muted">
                {m.summaryLine}
              </div>
            </div>
          );
        })}
      </div>

      {/* Required single line on protected critical loads */}
      <div
        data-testid="protected-critical-loads-line"
        className="px-3.5 py-2.5 rounded border border-approved-green bg-approved-bg text-[16px] font-medium text-approved-text"
      >
        {comparison.protectedLoadsLine}
      </div>
    </section>
  );
}
