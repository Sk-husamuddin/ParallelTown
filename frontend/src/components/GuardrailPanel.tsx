/**
 * GuardrailPanel — compact multi-guardrail gauges (Task 1).
 *
 * Renders the guardrail readings derived from contract fields
 * (state/guardrails.ts): value, limit, margin and an ok/warn/breach colour.
 * The transformer chart remains its own panel; this grid sits beside it as
 * one panel among several. Includes a skeleton loading state (Task 5).
 */

import type { GuardrailReading, GuardrailStatus } from "@/state/guardrails";
import { worstGuardrailStatus } from "@/state/guardrails";

const STATUS_STYLES: Record<
  GuardrailStatus,
  { text: string; border: string; bg: string; bar: string; label: string }
> = {
  ok: {
    text: "text-approved-text",
    border: "border-approved-green",
    bg: "bg-approved-bg",
    bar: "bg-approved-green",
    label: "OK",
  },
  warn: {
    text: "text-warn-amber",
    border: "border-warn-amber",
    bg: "bg-warn-bg",
    bar: "bg-warn-amber",
    label: "WARN",
  },
  breach: {
    text: "text-veto-text",
    border: "border-veto-red",
    bg: "bg-veto-bg",
    bar: "bg-veto-red",
    label: "BREACH",
  },
};

function Gauge({ reading }: { reading: GuardrailReading }) {
  const style = STATUS_STYLES[reading.status];
  const valueText =
    reading.key === "bess_soc"
      ? `${(reading.value * 100).toFixed(0)}%`
      : `${reading.value.toFixed(reading.unit === "m" || reading.unit === "pu" ? 2 : 1)}`;
  const marginText =
    reading.key === "bess_soc"
      ? `${reading.margin >= 0 ? "+" : ""}${(reading.margin * 100).toFixed(0)} pts`
      : `${reading.margin >= 0 ? "+" : ""}${reading.margin.toFixed(
          reading.unit === "m" || reading.unit === "pu" ? 2 : 0,
        )} ${reading.unit}`;

  return (
    <div
      data-testid={`guardrail-${reading.key}`}
      data-status={reading.status}
      className={`rounded border p-2.5 flex flex-col gap-1 min-w-0 ${style.border} ${
        reading.status === "ok" ? "bg-surface" : style.bg
      }`}
      title={reading.note}
    >
      <div className="flex items-center justify-between gap-1.5">
        <span className="font-mono text-mono-xs text-muted uppercase truncate">
          {reading.label}
        </span>
        <span
          className={`font-mono text-[10px] px-1.5 py-0.5 rounded font-semibold shrink-0 border ${style.border} ${style.bg} ${style.text}`}
        >
          {style.label}
        </span>
      </div>
      <div className="flex items-baseline gap-2 tabular-nums">
        <span className={`font-mono text-mono-md font-semibold ${style.text}`}>
          {valueText}
          <span className="text-mono-xs text-muted font-normal"> {reading.unit}</span>
        </span>
        <span className="font-mono text-mono-xs text-muted ml-auto shrink-0">
          {marginText}
        </span>
      </div>
      {/* Utilisation bar: fill toward the limit */}
      <div className="h-1.5 w-full bg-surface-muted rounded overflow-hidden">
        <div
          className={`h-full ${style.bar} transition-all duration-state-change`}
          style={{ width: `${Math.round(reading.fill * 100)}%` }}
        />
      </div>
      <div className="flex items-center justify-between font-mono text-[10px] text-muted">
        <span>{reading.limitLabel}</span>
        {reading.vetoCode && (
          <span className={`font-semibold ${style.text}`}>{reading.vetoCode}</span>
        )}
      </div>
    </div>
  );
}

function GaugeSkeleton() {
  return (
    <div className="rounded border border-outline bg-surface p-2.5 flex flex-col gap-1.5">
      <div className="flex justify-between">
        <div className="h-3 w-16 bg-surface-muted rounded animate-pulse" />
        <div className="h-3 w-8 bg-surface-muted rounded animate-pulse" />
      </div>
      <div className="h-4 w-24 bg-surface-muted rounded animate-pulse" />
      <div className="h-1.5 w-full bg-surface-muted rounded animate-pulse" />
      <div className="h-2.5 w-20 bg-surface-muted rounded animate-pulse" />
    </div>
  );
}

export interface GuardrailPanelProps {
  readings: GuardrailReading[] | null;
  loading?: boolean;
  /** Compact = tighter grid for the Scenarios page. */
  compact?: boolean;
}

export function GuardrailPanel({ readings, loading = false, compact = false }: GuardrailPanelProps) {
  const worst = readings ? worstGuardrailStatus(readings) : "ok";
  const counts = readings
    ? readings.reduce(
        (acc, r) => {
          acc[r.status] += 1;
          return acc;
        },
        { ok: 0, warn: 0, breach: 0 } as Record<GuardrailStatus, number>,
      )
    : null;

  const worstPill =
    worst === "ok"
      ? "bg-approved-bg text-approved-text border-approved-green"
      : worst === "warn"
      ? "bg-warn-bg text-warn-amber border-warn-amber"
      : "bg-veto-bg text-veto-text border-veto-red";

  return (
    <section
      data-testid="guardrail-panel"
      className="bg-surface border border-outline rounded p-4 flex flex-col gap-3"
    >
      <div className="flex items-center justify-between gap-2 border-b border-outline pb-2.5">
        <div>
          <h3 className="font-mono text-mono-sm font-semibold text-on-surface uppercase">
            GUARDRAILS // LIVE MARGINS
          </h3>
          <p className="font-body text-body-sm text-muted mt-0.5">
            Every limit below comes from the contract (105 °C hot-spot, 1.00 pu
            feeders, 2.4 m tank floor, ±400 kW BESS, scenario import cap).
          </p>
        </div>
        {loading ? (
          <span className="font-mono text-mono-xs px-2 py-0.5 rounded border border-outline bg-surface-canvas text-muted">
            LOADING…
          </span>
        ) : counts ? (
          <span
            className={`font-mono text-mono-xs px-2 py-1 rounded border font-semibold tabular-nums ${worstPill}`}
          >
            {counts.ok} OK · {counts.warn} WARN · {counts.breach} BREACH
          </span>
        ) : null}
      </div>

      <div
        className={`grid gap-2.5 ${
          compact
            ? "grid-cols-2 md:grid-cols-3 xl:grid-cols-5"
            : "grid-cols-2 md:grid-cols-3 xl:grid-cols-5"
        }`}
      >
        {loading || !readings
          ? Array.from({ length: compact ? 5 : 9 }, (_, i) => <GaugeSkeleton key={i} />)
          : readings.map((r) => <Gauge key={r.key} reading={r} />)}
      </div>
    </section>
  );
}
