/**
 * Futures route — 4x2 Candidate Plan Matrix matching Stitch 05_futures.
 *
 * Preserves <ViewportGrid tiles={tiles} />, real /plan tiles (plan_A..plan_G + LIVE),
 * and empty state ([data-testid="futures-empty"]). Adds All/Approved/Vetoed filter
 * pills and crisp white comparison cards with plain-English + technical telemetry.
 */

import { useState } from "react";
import { useFlowStore } from "@/state/flowStore";
import { useAppStore } from "@/state/store";
import { ViewportGrid } from "@/scene/ViewportGrid";
import { explainVeto, formatScenarioName } from "@/utils/terminology";
import type { CandidatePlan } from "@/models/contract";

function formatParams(tile: CandidatePlan): string[] {
  const p = tile.parameters;
  if (!p) return [];
  const items: string[] = [];
  if (p.bess_kw !== 0) items.push(`BESS ${p.bess_kw > 0 ? "+" : ""}${p.bess_kw} kW`);
  if (p.ev_throttle_pct > 0) items.push(`EV ${(p.ev_throttle_pct * 100).toFixed(0)}%`);
  if (p.cold_storage_curtailed) items.push("Cold storage curtailed");
  if (p.pump_pct < 1) items.push(`Pump ${(p.pump_pct * 100).toFixed(0)}%`);
  if (p.homes_curtail_pct > 0) items.push(`Homes ${(p.homes_curtail_pct * 100).toFixed(0)}%`);
  if (p.school_curtail_pct > 0) items.push(`School ${(p.school_curtail_pct * 100).toFixed(0)}%`);
  if (p.reroute_to_line_c) items.push("Reroute Line C");
  if (items.length === 0) items.push("Do nothing");
  return items;
}

export function Futures() {
  const flowPlan = useFlowStore((s) => s.plan);
  const { appPlan, selectedTileId, setSelectedTile } = useAppStore((s) => ({
    appPlan: s.plan,
    selectedTileId: s.selectedTileId,
    setSelectedTile: s.setSelectedTile,
  }));

  const [filter, setFilter] = useState<"all" | "approved" | "vetoed">("all");
  const plan = flowPlan ?? appPlan;
  const tiles = plan?.tiles ?? [];

  const approvedCount = tiles.filter(
    (t) => t.action_id === "LIVE" || t.verdict === "approved",
  ).length;
  const vetoedCount = tiles.filter(
    (t) => t.action_id !== "LIVE" && t.verdict === "vetoed",
  ).length;

  const filteredTiles = tiles.filter((t) => {
    if (filter === "all") return true;
    if (filter === "approved") return t.action_id === "LIVE" || t.verdict === "approved";
    return t.action_id !== "LIVE" && t.verdict === "vetoed";
  });

  return (
    <div className="p-3 sm:p-6 h-full overflow-y-auto bg-surface-canvas flex flex-col gap-4 sm:gap-5">
      <header className="flex flex-wrap items-center justify-between border-b border-outline pb-4 gap-3">
        <div>
          <h1 className="font-mono text-mono-lg font-semibold text-on-surface uppercase">
            Candidate Futures (Plan Comparison)
          </h1>
          <p className="font-body text-body-sm text-muted mt-0.5">
            {plan && tiles.length > 0
              ? `${formatScenarioName(plan.scenario_id)} · ${plan.total_candidates_evaluated} options simulated · ${plan.compute_ms.toFixed(0)} ms · Lexicographic ranking (lowest unserved energy, lowest battery use, lowest peak temp).`
              : "Lexicographic ranking across 7 tested action plans + LIVE state."}
          </p>
        </div>

        {tiles.length > 0 && (
          <div className="flex items-center border border-outline rounded bg-surface divide-x divide-outline font-mono text-mono-xs">
            <button
              type="button"
              onClick={() => setFilter("all")}
              className={`px-3.5 py-1.5 transition-colors duration-state-change ${
                filter === "all"
                  ? "bg-cobalt-blue text-on-cobalt-blue font-semibold"
                  : "text-muted hover:text-on-surface"
              }`}
            >
              All ({tiles.length})
            </button>
            <button
              type="button"
              onClick={() => setFilter("approved")}
              className={`px-3.5 py-1.5 transition-colors duration-state-change ${
                filter === "approved"
                  ? "bg-cobalt-blue text-on-cobalt-blue font-semibold"
                  : "text-muted hover:text-on-surface"
              }`}
            >
              Approved ({approvedCount})
            </button>
            <button
              type="button"
              onClick={() => setFilter("vetoed")}
              className={`px-3.5 py-1.5 transition-colors duration-state-change ${
                filter === "vetoed"
                  ? "bg-cobalt-blue text-on-cobalt-blue font-semibold"
                  : "text-muted hover:text-on-surface"
              }`}
            >
              Vetoed ({vetoedCount})
            </button>
          </div>
        )}
      </header>

      {tiles.length === 0 ? (
        <div
          data-testid="futures-empty"
          className="bg-surface border border-outline rounded p-8 flex flex-col items-center justify-center text-center gap-2"
        >
          <div className="font-mono text-mono-sm font-semibold text-on-surface uppercase">
            EMPTY STATE // NO SIMULATED PLANS YET
          </div>
          <p className="font-body text-body-sm text-muted max-w-lg">
            Run an event from Playground first to compare the 8 simulated grid futures (plan_A Do Nothing baseline, plan_B–plan_D Top Safe Plans, plan_E–plan_G Unsafe Plans blocked by guardrail, plus LIVE).
          </p>
        </div>
      ) : (
        <>
          <p className="font-body text-body-sm text-muted">
            Comparing 7 simulated control strategies (
            <span className="font-mono text-on-surface">plan_A</span> = No Action baseline,{" "}
            <span className="font-mono text-on-surface">plan_B–plan_D</span> = Top Safe Plans,{" "}
            <span className="font-mono text-on-surface">plan_E–plan_G</span> = Unsafe Plans blocked by guardrail) alongside{" "}
            <span className="font-mono text-on-surface">LIVE</span>.
          </p>

          <div className="relative w-full h-[680px] sm:h-[640px] lg:h-[440px] rounded border border-primary bg-viewport-dark overflow-hidden shrink-0">
            <ViewportGrid tiles={tiles} />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 items-stretch pb-4">
            {filteredTiles.map((tile) => {
              const isLive = tile.action_id === "LIVE";
              const isVetoed = !isLive && tile.verdict === "vetoed";
              const isChosen = !isLive && tile.action_id === plan?.selected_action_id;
              const isSelected = selectedTileId === tile.action_id;
              const worstHotspot =
                tile.worst_case_result?.peak_hotspot_c ?? tile.final_state?.hotspot_c;
              const nominalHotspot = tile.nominal_result?.peak_hotspot_c;
              const ensKwh = tile.worst_case_result?.energy_not_served_kwh;
              const paramChips = formatParams(tile);

              return (
                <button
                  key={tile.action_id}
                  type="button"
                  onClick={() => setSelectedTile(tile.action_id)}
                  className={`text-left bg-surface rounded p-4 flex flex-col justify-between gap-3 transition-colors duration-state-change ${
                    isChosen || isSelected
                      ? "border-2 border-cobalt-blue"
                      : isVetoed
                      ? "border border-veto-red"
                      : isLive
                      ? "border border-primary"
                      : "border border-outline hover:border-primary"
                  }`}
                >
                  <div className="flex flex-col gap-2.5 w-full">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-mono-md font-semibold text-on-surface">
                          {tile.action_id}
                        </span>
                        {tile.source === "llm" && (
                          <span
                            title="Proposed by hybrid LLM advisor and verified by physics & guardrail"
                            className="font-mono text-mono-xs px-1.5 py-0.5 rounded bg-surface-canvas text-cobalt-blue border border-cobalt-blue font-semibold"
                          >
                            LLM
                          </span>
                        )}
                        {isChosen && (
                          <span className="font-mono text-mono-xs px-1.5 py-0.5 rounded bg-cobalt-blue text-on-cobalt-blue font-semibold">
                            SELECTED
                          </span>
                        )}
                      </div>
                      {isLive ? (
                        <span className="font-mono text-mono-xs px-2 py-0.5 rounded bg-approved-bg text-approved-text border border-approved-green font-semibold">
                          LIVE
                        </span>
                      ) : (
                        <span
                          className={`font-mono text-mono-xs px-2 py-0.5 rounded border ${
                            isVetoed
                              ? "bg-veto-bg text-veto-text border-veto-red"
                              : "bg-approved-bg text-approved-text border-approved-green"
                          }`}
                        >
                          {isVetoed ? "vetoed" : "approved"}
                        </span>
                      )}
                    </div>

                    <div
                      className="font-mono text-mono-xs text-on-surface truncate"
                      title={tile.label}
                    >
                      {tile.label}
                    </div>

                    <div className="border-t border-outline pt-2 flex flex-col gap-1 font-mono text-mono-xs tabular-nums">
                      <div className="flex justify-between">
                        <span className="text-muted">
                          {isLive ? "Live Transformer Temp" : "Worst-Case Temp (Peak)"}
                        </span>
                        <span
                          className={`font-semibold ${
                            typeof worstHotspot === "number" && worstHotspot > 105
                              ? "text-veto-text"
                              : "text-on-surface"
                          }`}
                        >
                          {typeof worstHotspot === "number"
                            ? `${worstHotspot.toFixed(1)} °C`
                            : "—"}
                        </span>
                      </div>
                      {typeof nominalHotspot === "number" && (
                        <div className="flex justify-between">
                          <span className="text-muted">Nominal Temp</span>
                          <span className="text-on-surface">
                            {nominalHotspot.toFixed(1)} °C
                          </span>
                        </div>
                      )}
                      {typeof ensKwh === "number" && (
                        <div className="flex justify-between">
                          <span className="text-muted">Unserved Energy (ENS)</span>
                          <span className="text-on-surface">
                            {ensKwh.toFixed(1)} kWh
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap gap-1">
                      {paramChips.map((chip) => (
                        <span
                          key={chip}
                          className="font-mono text-mono-xs px-2 py-0.5 rounded bg-surface-canvas border border-outline text-muted"
                        >
                          {chip}
                        </span>
                      ))}
                    </div>
                  </div>

                  {isVetoed && tile.veto_reason ? (
                    <div className="w-full font-mono text-mono-xs text-veto-text bg-veto-bg border border-veto-red rounded px-2.5 py-1.5 break-words">
                      {explainVeto(tile.veto_reason)}
                    </div>
                  ) : (
                    <div className="w-full font-mono text-mono-xs text-approved-text bg-approved-bg border border-approved-green rounded px-2.5 py-1.5">
                      {isLive
                        ? "Live operating trajectory"
                        : "Veto: NONE — All physics limits satisfied"}
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
