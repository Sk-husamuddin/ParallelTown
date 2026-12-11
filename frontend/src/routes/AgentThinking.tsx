/**
 * Agent Thinking route — horizontal 8-stage pipeline stepper above 2-column
 * Message Stream + Decision Trace matching Stitch 07_agent_thinking.
 */

import { useEffect, useState } from "react";
import { useFlowStore } from "@/state/flowStore";
import { useAppStore } from "@/state/store";
import { STAGE_LABELS, explainVeto } from "@/utils/terminology";
import type { AgentMessage, LLMProposalLedgerEntry } from "@/models/contract";

function formatLevers(levers: LLMProposalLedgerEntry["levers"]): string[] {
  const chips: string[] = [];
  if (typeof levers.bess_kw === "number" && levers.bess_kw !== 0) {
    chips.push(`BESS ${levers.bess_kw > 0 ? "+" : ""}${levers.bess_kw} kW`);
  }
  if (typeof levers.ev_throttle_pct === "number" && levers.ev_throttle_pct > 0) {
    chips.push(`EV ${(levers.ev_throttle_pct * 100).toFixed(0)}%`);
  }
  if (levers.cold_storage_curtailed) chips.push("Cold Storage ½");
  if (typeof levers.pump_pct === "number" && levers.pump_pct !== 1) {
    chips.push(`Pump ${(levers.pump_pct * 100).toFixed(0)}%`);
  }
  if (typeof levers.homes_curtail_pct === "number" && levers.homes_curtail_pct > 0) {
    chips.push(`Homes ${(levers.homes_curtail_pct * 100).toFixed(0)}%`);
  }
  if (typeof levers.school_curtail_pct === "number" && levers.school_curtail_pct > 0) {
    chips.push(`School ${(levers.school_curtail_pct * 100).toFixed(0)}%`);
  }
  if (levers.reroute_to_line_c) chips.push("Reroute Line C");
  if (chips.length === 0) chips.push("No active lever changes");
  return chips;
}

function isLargePredictionError(metric: "peak_hotspot_c" | "max_line_pu" | "min_tank_m", err: number | null): boolean {
  if (err === null) return false;
  const abs = Math.abs(err);
  if (metric === "peak_hotspot_c") return abs >= 2.0;
  if (metric === "max_line_pu") return abs >= 0.05;
  return abs >= 0.25;
}

export function AgentThinking() {
  const { agentMessages, appPlan, appBriefing, llmRateLimit } = useAppStore((s) => ({
    agentMessages: s.agentMessages,
    appPlan: s.plan,
    appBriefing: s.currentBriefing,
    llmRateLimit: s.llmRateLimit,
  }));

  const { plan: flowPlan, briefing: flowBriefing, status } = useFlowStore((s) => ({
    plan: s.plan,
    briefing: s.briefing,
    status: s.status,
  }));

  const plan = flowPlan ?? appPlan;
  const briefing = flowBriefing ?? appBriefing;

  const trace: import("@/models/contract").PlanTraceStep[] = plan?.trace ?? [];
  const llmEvidence = plan?.llm_evidence ?? null;
  const [toast, setToast] = useState<{ message: string; kind: string } | null>(null);
  const [expandedProposals, setExpandedProposals] = useState<Record<string, boolean>>({});

  const toggleProposal = (id: string) => {
    setExpandedProposals((prev) => ({ ...prev, [id]: !prev[id] }));
  };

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
    <div className="p-3 sm:p-6 h-full overflow-y-auto bg-surface-canvas flex flex-col gap-4 sm:gap-5">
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

      {/* UNDER GENERATE STAGE: Hybrid LLM Proposals & Evidence Ledger */}
      <section
        data-testid="llm-proposals-panel"
        className="bg-surface border border-outline rounded p-4 flex flex-col gap-3 shrink-0"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-outline pb-2.5">
          <div className="flex items-center gap-2">
            <h2 className="font-mono text-mono-sm font-semibold text-on-surface uppercase">
              LLM PROPOSALS (STAGE 2 HYBRID EVIDENCE LEDGER)
            </h2>
            {llmEvidence && (
              <span className="font-mono text-mono-xs px-2 py-0.5 rounded border border-outline bg-surface-canvas text-muted uppercase">
                status: {llmEvidence.status}
              </span>
            )}
          </div>
          {llmEvidence?.exchange && (
            <span className="font-mono text-mono-xs text-muted tabular-nums">
              {llmEvidence.exchange.model} · {llmEvidence.exchange.latency_ms.toFixed(0)} ms LLM
            </span>
          )}
        </div>

        {!llmEvidence || llmEvidence.proposals.length === 0 ? (
          llmEvidence?.status === "rate_limited" || llmRateLimit?.limited ? (
            <div className="font-body text-body-sm text-veto-text bg-veto-bg border border-veto-red rounded p-3">
              LLM rate limit reached ({llmEvidence?.exchange?.parse_status || `HTTP ${llmRateLimit?.code ?? "429/499"}`}): You have used all of today&apos;s API limits. Open{" "}
              <span className="font-mono font-semibold">Developer → Groq &amp; AI Model Integrations</span> to change your API key.
            </div>
          ) : (
            <div className="font-body text-body-sm text-muted bg-surface-canvas border border-outline rounded p-3">
              No LLM proposals for this event (provider off or unavailable)
            </div>
          )
        ) : (
          <>
            {/* Summary Strip */}
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2 font-mono text-mono-xs tabular-nums">
              <div className="bg-surface-canvas border border-outline rounded p-2">
                <div className="text-muted">PROPOSED</div>
                <div className="font-semibold text-on-surface">{llmEvidence.summary.proposed}</div>
              </div>
              <div className="bg-surface-canvas border border-outline rounded p-2">
                <div className="text-muted">REFUSED</div>
                <div className="font-semibold text-veto-text">{llmEvidence.summary.refused_bounds}</div>
              </div>
              <div className="bg-surface-canvas border border-outline rounded p-2">
                <div className="text-muted">DUPLICATES</div>
                <div className="font-semibold text-on-surface">{llmEvidence.summary.duplicates}</div>
              </div>
              <div className="bg-surface-canvas border border-outline rounded p-2">
                <div className="text-muted">VETOED</div>
                <div className="font-semibold text-veto-text">{llmEvidence.summary.vetoed}</div>
              </div>
              <div className="bg-surface-canvas border border-outline rounded p-2">
                <div className="text-muted">APPROVED</div>
                <div className="font-semibold text-approved-text">{llmEvidence.summary.approved}</div>
              </div>
              <div className="bg-surface-canvas border border-outline rounded p-2">
                <div className="text-muted">IN TOP 3</div>
                <div className="font-semibold text-cobalt-blue">{llmEvidence.summary.in_top3}</div>
              </div>
              <div className="bg-surface-canvas border border-outline rounded p-2">
                <div className="text-muted">MEAN ABS ERR</div>
                <div className="font-semibold text-on-surface truncate" title="Mean absolute error across predicted metrics (Hot-Spot / Line / Tank)">
                  {llmEvidence.summary.mean_abs_error.peak_hotspot_c != null
                    ? `${llmEvidence.summary.mean_abs_error.peak_hotspot_c.toFixed(1)}°C`
                    : "—"}
                  {" / "}
                  {llmEvidence.summary.mean_abs_error.max_line_pu != null
                    ? `${llmEvidence.summary.mean_abs_error.max_line_pu.toFixed(2)}pu`
                    : "—"}
                  {" / "}
                  {llmEvidence.summary.mean_abs_error.min_tank_m != null
                    ? `${llmEvidence.summary.mean_abs_error.min_tank_m.toFixed(2)}m`
                    : "—"}
                </div>
              </div>
            </div>

            {/* Per-Proposal Rows */}
            <div className="flex flex-col gap-2">
              {llmEvidence.proposals.map((prop) => {
                const isExpanded = Boolean(expandedProposals[prop.proposal_id]);
                const levers = formatLevers(prop.levers);
                const isRefused = prop.bounds.status === "refused";
                const isDup = prop.dedupe?.status === "duplicate";
                const isVetoed = prop.worst?.verdict === "vetoed";
                const isApproved = prop.worst?.verdict === "approved";

                let badgeClass = "bg-surface-canvas text-muted border-outline";
                let badgeText = "PENDING";
                if (isRefused) {
                  badgeClass = "bg-veto-bg text-veto-text border-veto-red";
                  badgeText = "REFUSED (BOUNDS)";
                } else if (isDup) {
                  badgeClass = "bg-surface-canvas text-muted border-outline";
                  badgeText = `DUPLICATE (${prop.dedupe?.duplicate_of ?? "existing"})`;
                } else if (isVetoed) {
                  badgeClass = "bg-veto-bg text-veto-text border-veto-red";
                  badgeText = `VETOED · ${prop.worst?.veto_code ?? "GUARDRAIL"}`;
                } else if (isApproved) {
                  badgeClass = "bg-approved-bg text-approved-text border-approved-green";
                  badgeText = "APPROVED";
                }

                const hotMargin = isLargePredictionError("peak_hotspot_c", prop.prediction_error?.peak_hotspot_c ?? null);
                const lineMargin = isLargePredictionError("max_line_pu", prop.prediction_error?.max_line_pu ?? null);
                const tankMargin = isLargePredictionError("min_tank_m", prop.prediction_error?.min_tank_m ?? null);

                return (
                  <div
                    key={prop.proposal_id}
                    className="border border-outline rounded bg-surface-canvas p-3 flex flex-col gap-2"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="flex flex-col gap-1 min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-mono-xs font-semibold text-cobalt-blue">
                            {prop.proposal_id}
                          </span>
                          <span className={`font-mono text-mono-xs px-2 py-0.5 rounded border font-semibold ${badgeClass}`}>
                            {badgeText}
                          </span>
                          {prop.rank?.in_top3 && (
                            <span className="font-mono text-mono-xs px-2 py-0.5 rounded bg-cobalt-blue text-on-cobalt-blue font-semibold">
                              TOP 3 (#{prop.rank.position})
                            </span>
                          )}
                          {(hotMargin || lineMargin || tankMargin) && (
                            <span className="font-mono text-mono-xs px-2 py-0.5 rounded border border-veto-red bg-veto-bg text-veto-text font-semibold">
                              PREDICTION DRIFT
                            </span>
                          )}
                        </div>
                        <p className="font-body text-body-sm text-on-surface">
                          {prop.rationale || "No rationale provided."}
                        </p>
                        {(isRefused && prop.bounds.reason) && (
                          <p className="font-mono text-mono-xs text-veto-text">
                            {explainVeto(prop.bounds.reason)}
                          </p>
                        )}
                        {(isVetoed && prop.worst?.veto_code) && (
                          <p className="font-mono text-mono-xs text-veto-text">
                            {explainVeto(prop.worst.veto_code)}
                          </p>
                        )}
                        <div className="flex flex-wrap gap-1 pt-0.5">
                          {levers.map((chip) => (
                            <span
                              key={chip}
                              className="font-mono text-mono-xs px-2 py-0.5 rounded bg-surface border border-outline text-muted"
                            >
                              {chip}
                            </span>
                          ))}
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => toggleProposal(prop.proposal_id)}
                        className="font-mono text-mono-xs px-2.5 py-1 rounded border border-outline bg-surface hover:border-primary text-on-surface shrink-0"
                      >
                        {isExpanded ? "Hide ledger" : "Inspect ledger"}
                      </button>
                    </div>

                    {isExpanded && (
                      <div className="border-t border-outline pt-2.5 grid grid-cols-1 lg:grid-cols-2 gap-3 font-mono text-mono-xs tabular-nums">
                        <div className="flex flex-col gap-1.5 bg-surface border border-outline rounded p-2.5">
                          <div className="font-semibold text-muted uppercase">Pipeline Stages</div>
                          <div>
                            <span className="text-muted">1. Bounds: </span>
                            <span className={isRefused ? "text-veto-text font-semibold" : "text-approved-text font-semibold"}>
                              {prop.bounds.status}
                            </span>
                            {prop.bounds.reason ? ` — ${explainVeto(prop.bounds.reason)}` : ""}
                          </div>
                          <div>
                            <span className="text-muted">2. Dedupe: </span>
                            {prop.dedupe
                              ? prop.dedupe.status === "kept"
                                ? "kept (unique)"
                                : `duplicate of ${prop.dedupe.duplicate_of}`
                              : "not reached"}
                          </div>
                          <div>
                            <span className="text-muted">3. Nominal Sim: </span>
                            {prop.nominal
                              ? `${prop.nominal.peak_hotspot_c.toFixed(1)} °C · ${prop.nominal.max_line_pu.toFixed(2)} pu · ${prop.nominal.min_tank_m.toFixed(2)} m · ENS ${prop.nominal.ens_kwh.toFixed(2)} kWh`
                              : "not reached"}
                          </div>
                          <div>
                            <span className="text-muted">4. Worst-Case: </span>
                            {prop.worst
                              ? `${prop.worst.peak_hotspot_c.toFixed(1)} °C · ${prop.worst.max_line_pu.toFixed(2)} pu · ${prop.worst.min_tank_m.toFixed(2)} m · ${prop.worst.verdict.toUpperCase()}`
                              : "not reached"}
                          </div>
                          {prop.worst?.first_breach && (
                            <div className="text-veto-text">
                              First breach at t+{prop.worst.first_breach.t_min} min: {prop.worst.first_breach.metric} = {prop.worst.first_breach.value} (limit {prop.worst.first_breach.limit})
                            </div>
                          )}
                          <div>
                            <span className="text-muted">5. Rank: </span>
                            {prop.rank
                              ? prop.rank.position != null
                                ? `#${prop.rank.position} approved (in_top3=${String(prop.rank.in_top3)}) · key=[${prop.rank.rank_key.join(", ")}]`
                                : `unranked (${prop.worst?.verdict ?? "vetoed"}) · key=[${prop.rank.rank_key.join(", ")}]`
                              : "not reached"}
                          </div>
                        </div>

                        <div className="flex flex-col gap-1.5 bg-surface border border-outline rounded p-2.5">
                          <div className="font-semibold text-muted uppercase">
                            Predicted vs Simulated (Worst-Case Error = Sim - Pred)
                          </div>
                          <div className="grid grid-cols-4 gap-1 border-b border-outline pb-1 text-muted font-semibold">
                            <span>Metric</span>
                            <span>Predicted</span>
                            <span>Simulated</span>
                            <span>Error (Δ)</span>
                          </div>
                          <div className={`grid grid-cols-4 gap-1 px-1 py-0.5 rounded ${hotMargin ? "bg-veto-bg text-veto-text font-semibold" : ""}`}>
                            <span>Hot-Spot</span>
                            <span>{prop.predicted.peak_hotspot_c != null ? `${prop.predicted.peak_hotspot_c.toFixed(1)} °C` : "—"}</span>
                            <span>{prop.worst ? `${prop.worst.peak_hotspot_c.toFixed(1)} °C` : "—"}</span>
                            <span>
                              {prop.prediction_error?.peak_hotspot_c != null
                                ? `${prop.prediction_error.peak_hotspot_c > 0 ? "+" : ""}${prop.prediction_error.peak_hotspot_c.toFixed(2)} °C`
                                : "—"}
                            </span>
                          </div>
                          <div className={`grid grid-cols-4 gap-1 px-1 py-0.5 rounded ${lineMargin ? "bg-veto-bg text-veto-text font-semibold" : ""}`}>
                            <span>Max Line</span>
                            <span>{prop.predicted.max_line_pu != null ? `${prop.predicted.max_line_pu.toFixed(3)} pu` : "—"}</span>
                            <span>{prop.worst ? `${prop.worst.max_line_pu.toFixed(3)} pu` : "—"}</span>
                            <span>
                              {prop.prediction_error?.max_line_pu != null
                                ? `${prop.prediction_error.max_line_pu > 0 ? "+" : ""}${prop.prediction_error.max_line_pu.toFixed(3)} pu`
                                : "—"}
                            </span>
                          </div>
                          <div className={`grid grid-cols-4 gap-1 px-1 py-0.5 rounded ${tankMargin ? "bg-veto-bg text-veto-text font-semibold" : ""}`}>
                            <span>Min Tank</span>
                            <span>{prop.predicted.min_tank_m != null ? `${prop.predicted.min_tank_m.toFixed(2)} m` : "—"}</span>
                            <span>{prop.worst ? `${prop.worst.min_tank_m.toFixed(2)} m` : "—"}</span>
                            <span>
                              {prop.prediction_error?.min_tank_m != null
                                ? `${prop.prediction_error.min_tank_m > 0 ? "+" : ""}${prop.prediction_error.min_tank_m.toFixed(2)} m`
                                : "—"}
                            </span>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        )}

        {llmEvidence?.exchange && (
          <details className="border border-outline rounded bg-surface-canvas p-2.5 font-mono text-mono-xs">
            <summary className="cursor-pointer font-semibold text-on-surface select-none">
              Raw LLM exchange ({llmEvidence.exchange.model} · {llmEvidence.exchange.latency_ms.toFixed(0)} ms · {llmEvidence.exchange.parse_status})
            </summary>
            <div className="mt-2.5 flex flex-col gap-2 border-t border-outline pt-2">
              <div>
                <div className="text-muted uppercase font-semibold mb-0.5">Prompt Summary</div>
                <pre className="whitespace-pre-wrap break-words bg-surface border border-outline rounded p-2 text-on-surface">
                  {llmEvidence.exchange.prompt_summary || "—"}
                </pre>
              </div>
              <div>
                <div className="text-muted uppercase font-semibold mb-0.5">Raw JSON Response</div>
                <pre className="whitespace-pre-wrap break-words bg-surface border border-outline rounded p-2 text-on-surface max-h-56 overflow-y-auto">
                  {llmEvidence.exchange.raw_response || "—"}
                </pre>
              </div>
            </div>
          </details>
        )}
      </section>

      {/* BOTTOM: 2-Column Split (Message Stream + Decision Trace) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start shrink-0">
        {/* Left: Message Stream */}
        <section className="lg:col-span-7 bg-surface border border-outline rounded p-4 sm:p-5 flex flex-col gap-3 min-w-0 overflow-hidden h-[340px] lg:h-[420px]">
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
