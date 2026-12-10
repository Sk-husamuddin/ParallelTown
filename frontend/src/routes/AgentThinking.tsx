/**
 * Agent Thinking route — horizontal 8-stage pipeline stepper above 2-column
 * Message Stream + Decision Trace matching Stitch 07_agent_thinking.
 */

import { useEffect, useState } from "react";
import { useFlowStore } from "@/state/flowStore";
import { useAppStore } from "@/state/store";
import { STAGE_LABELS } from "@/utils/terminology";
import type { AgentMessage } from "@/models/contract";

export function AgentThinking() {
  const { agentMessages, appPlan, appBriefing } = useAppStore((s) => ({
    agentMessages: s.agentMessages,
    appPlan: s.plan,
    appBriefing: s.currentBriefing,
  }));

  const { plan: flowPlan, briefing: flowBriefing, status } = useFlowStore((s) => ({
    plan: s.plan,
    briefing: s.briefing,
    status: s.status,
  }));

  const plan = flowPlan ?? appPlan;
  const briefing = flowBriefing ?? appBriefing;

  const trace: import("@/models/contract").PlanTraceStep[] = plan?.trace ?? [];
  const [toast, setToast] = useState<{ message: string; kind: string } | null>(null);

  useEffect(() => {
    const autoMsgs = (agentMessages as AgentMessage[]).filter(
      (m) => m.kind === "auto_action",
    );
    if (autoMsgs.length > 0) {
      const latest = autoMsgs[autoMsgs.length - 1];
      setToast({ message: latest.text, kind: latest.severity });
      const t = window.setTimeout(() => setToast(null), 5000);
      return () => window.clearTimeout(t);
    }
  }, [agentMessages]);

  const stageLabel = (stage: string) =>
    STAGE_LABELS[stage] ?? { title: stage, subtitle: "" };

  const isAuto = (kind: string) => kind === "auto_action";
  const selectedTile = plan?.tiles?.find(
    (t) => t.action_id === plan.selected_action_id,
  );

  return (
    <div className="p-6 h-full overflow-y-auto bg-surface-canvas flex flex-col gap-5">
      <header className="border-b border-outline pb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="font-mono text-mono-lg font-semibold text-on-surface uppercase">
            Agent Thinking (Decision Trace)
          </h1>
          <p className="font-body text-body-sm text-muted mt-0.5">
            Live telemetry stream on the left and deterministic 8-stage physics & guardrail reasoning on the right.
          </p>
        </div>
        {plan && (
          <span className="font-mono text-mono-xs px-2.5 py-1 rounded bg-surface border border-outline text-muted tabular-nums">
            TOTAL ELAPSED: {plan.compute_ms.toFixed(0)} ms
          </span>
        )}
      </header>

      {/* Non-blocking autonomous toast — bottom-right so it never covers headers */}
      {toast && (
        <div className="fixed bottom-5 right-6 z-50 flex items-center gap-2 bg-surface border border-primary px-4 py-2 rounded font-mono text-mono-xs text-on-surface">
          <span
            className={`w-2 h-2 rounded-full ${
              toast.kind === "critical" || toast.kind === "warning"
                ? "bg-veto-red"
                : "bg-approved-green"
            }`}
          />
          <span className="text-muted uppercase">auto ·</span>
          <span>{toast.message}</span>
        </div>
      )}

      {/* TOP: 8-Stage Trace Pipeline */}
      <section className="bg-surface border border-outline rounded p-4 flex flex-col gap-3 shrink-0">
        <div className="flex items-center justify-between">
          <h2 className="font-mono text-mono-md font-semibold text-on-surface uppercase">
            8-STAGE AGENT TRACE PIPELINE
          </h2>
          <span className="font-mono text-mono-xs text-muted tabular-nums">
            {trace.length > 0
              ? `${plan?.total_candidates_evaluated ?? 0} candidates · ${plan?.compute_ms.toFixed(0) ?? 0} ms`
              : "Awaiting plan run"}
          </span>
        </div>

        {trace.length === 0 ? (
          <div className="font-body text-body-sm text-muted bg-surface-canvas border border-outline rounded p-3">
            No trace yet. Trigger any event from Playground to populate all 8 stages.
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 font-mono text-mono-xs tabular-nums">
            {trace.map((step) => {
              const isHighlight =
                step.stage === "guardrail" || step.stage === "select";
              return (
                <div
                  key={step.n}
                  className={`rounded p-3 border flex flex-col gap-1 min-w-0 ${
                    isHighlight
                      ? "bg-approved-bg border-approved-green text-approved-text"
                      : "bg-surface-canvas border-outline text-on-surface"
                  }`}
                  title={step.detail}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-semibold break-words leading-snug">
                      {step.n}. {step.stage.replace(/_/g, " ")}
                    </span>
                    <span
                      className={`shrink-0 whitespace-nowrap ${
                        isHighlight ? "text-approved-text" : "text-muted"
                      }`}
                    >
                      {step.elapsed_ms.toFixed(0)} ms
                    </span>
                  </div>
                  <span className="font-body text-body-sm leading-snug break-words">
                    {stageLabel(step.stage).title}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* BOTTOM: 2-Column Split (Message Stream + Decision Trace) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start shrink-0">
        {/* Left: Message Stream */}
        <section className="lg:col-span-7 bg-surface border border-outline rounded p-5 flex flex-col gap-3 min-w-0 overflow-hidden h-[420px]">
          <header className="flex items-center justify-between gap-3 border-b border-outline pb-3">
            <h2 className="font-mono text-mono-sm font-semibold text-on-surface uppercase">
              LIVE TELEMETRY & AGENT STREAM
            </h2>
            <span className="font-mono text-mono-xs text-muted">
              {(agentMessages as AgentMessage[]).length} messages
            </span>
          </header>

          <div className="flex-1 overflow-y-auto divide-y divide-outline">
            {(agentMessages as AgentMessage[]).length === 0 ? (
              <div className="py-6 font-body text-body-sm text-muted">
                No agent messages yet. Start a scenario from Playground to see the agent think.
              </div>
            ) : (
              (agentMessages as AgentMessage[]).map((m) => (
                <div key={m.id} className="py-3 flex flex-col gap-1">
                  <div className="flex items-center justify-between font-mono text-mono-xs">
                    <div className="flex items-center gap-2">
                      <span
                        className={`px-2 py-0.5 rounded border font-semibold ${
                          isAuto(m.kind)
                            ? "bg-approved-bg border-approved-green text-approved-text"
                            : m.severity === "critical" || m.severity === "warning"
                            ? "bg-veto-bg border-veto-red text-veto-text"
                            : "bg-primary text-on-primary border-primary"
                        }`}
                      >
                        {m.kind}
                      </span>
                      <span className="text-muted uppercase">
                        {isAuto(m.kind) ? "auto" : "operator"}
                      </span>
                    </div>
                    <span className="text-muted tabular-nums">
                      t+{Math.round(m.t_sim_min)} min
                    </span>
                  </div>
                  <p className="font-body text-body-sm text-on-surface whitespace-pre-wrap">
                    {m.text}
                  </p>
                </div>
              ))
            )}
          </div>
        </section>

        {/* Right: Structured Decision Trace + Constraints */}
        <section className="lg:col-span-5 bg-surface border border-outline rounded p-5 flex flex-col gap-4 min-w-0 overflow-y-auto h-[420px]">
          <header className="flex items-center justify-between border-b border-outline pb-3">
            <h2 className="font-mono text-mono-sm font-semibold text-on-surface uppercase">
              DECISION TRACE
            </h2>
            <span
              className={`font-mono text-mono-xs px-2 py-0.5 rounded border font-semibold ${
                plan?.selected_action_id
                  ? "bg-approved-bg text-approved-text border-approved-green"
                  : "bg-surface-canvas text-muted border-outline"
              }`}
            >
              {plan?.selected_action_id ? "PASS" : "STANDBY"}
            </span>
          </header>

          <div className="border border-outline rounded divide-y divide-outline">
            <div className="p-3 flex flex-col gap-1">
              <span className="font-mono text-mono-xs font-semibold text-muted uppercase">
                Constraints Checked
              </span>
              <div className="font-mono text-mono-xs text-on-surface flex flex-col gap-0.5 tabular-nums">
                <div>Transformer Hot-Spot &lt;= 105 °C (VETO_HOTSPOT)</div>
                <div>Line B & C &lt;= 1.00 pu (VETO_LINE_B/C_AMPACITY)</div>
                <div>Water Tank &gt;= 2.4 m (VETO_TANK_MIN)</div>
                <div>Hospital & Telecom Tier 1 Immutable (VETO_TIER1_IMMUTABLE)</div>
              </div>
            </div>

            <div className="p-3 flex flex-col gap-1">
              <span className="font-mono text-mono-xs font-semibold text-muted uppercase">
                Ordered Ranking Criteria (Lexicographic)
              </span>
              <div className="font-mono text-mono-xs text-on-surface flex flex-col gap-0.5">
                <div>1. Lowest Unserved Energy (ENS, kWh)</div>
                <div>2. Lowest Battery Use (0.25 × |kW|)</div>
                <div>3. Lowest Worst-Case Peak Temp (°C)</div>
              </div>
            </div>

            {plan && (
              <div className="p-3 flex flex-col gap-1">
                <span className="font-mono text-mono-xs font-semibold text-muted uppercase">
                  Selected Action ({plan.selected_action_id ?? "none"})
                </span>
                <div className="bg-surface-canvas border border-outline rounded p-2 font-mono text-mono-xs text-on-surface">
                  {selectedTile?.label ?? plan.explanation}
                </div>
              </div>
            )}

            {trace.length > 0 && (
              <div className="p-3 flex flex-col gap-2 max-h-60 overflow-y-auto">
                <span className="font-mono text-mono-xs font-semibold text-muted uppercase">
                  Stage Breakdown
                </span>
                {trace.map((step) => (
                  <div
                    key={step.n}
                    className="bg-surface-canvas border border-outline rounded p-2 flex flex-col gap-0.5"
                  >
                    <div className="flex justify-between font-mono text-mono-xs">
                      <span className="font-semibold text-on-surface">
                        {step.n}. {stageLabel(step.stage).title}
                      </span>
                      <span className="text-muted tabular-nums">
                        {step.elapsed_ms.toFixed(0)} ms
                      </span>
                    </div>
                    <div className="font-body text-body-sm text-muted">
                      {step.detail}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>

      {briefing ? (
        <section className="bg-surface border border-outline rounded p-4 flex flex-col gap-2 shrink-0 min-w-0">
          <div className="flex items-center justify-between border-b border-outline pb-2">
            <span className="font-mono text-mono-xs text-muted uppercase font-semibold">
              Manager Briefing ({briefing.decision.selected_action_id ?? "—"})
            </span>
            <span className="font-mono text-mono-xs text-cobalt-blue">
              Approval: {briefing.approval.status}
              {briefing.approval.deadline_real_s != null &&
                ` (${briefing.approval.deadline_real_s}s deadline)`}
            </span>
          </div>
          <p className="font-body text-body-sm text-on-surface">
            {briefing.problem.summary}
          </p>
          <ul className="list-disc list-inside font-body text-body-sm text-muted space-y-0.5">
            {briefing.decision.why.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </section>
      ) : (
        status === "IDLE" && (
          <div className="font-mono text-mono-xs text-muted">
            No briefing yet. Agent briefings appear here once a plan is generated.
          </div>
        )
      )}
    </div>
  );
}
