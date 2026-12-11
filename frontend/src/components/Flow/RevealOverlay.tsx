/**
 * RevealOverlay — 8-tile 3D futures reveal shown right after confirming an
 * event and BEFORE entering the Decision Story walkthrough.
 *
 * Mounts the 8 tile <Viewport> scenes in a 4x2 grid (120 ms stagger) and waits
 * for the user to click "Continue to Decision Story →".
 */

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Viewport } from "@/scene/Viewport";
import type { PlanResponse } from "@/models/contract";

interface RevealOverlayProps {
  plan: PlanResponse;
  onComplete: () => void;
}

const STAGGER_MS = 120;

export function RevealOverlay({ plan, onComplete }: RevealOverlayProps) {
  const { tiles, selected_action_id } = plan;
  const [mountedCount, setMountedCount] = useState(0);
  const [windowWidth, setWindowWidth] = useState(
    typeof window !== "undefined" ? window.innerWidth : 1200,
  );

  useEffect(() => {
    const onResize = () => setWindowWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const tileWidth = windowWidth < 640 ? Math.max(220, Math.min(340, windowWidth - 56)) : 265;
  const tileHeight = Math.round(tileWidth * 0.72);

  useEffect(() => {
    let cancelled = false;
    let timerId: number | undefined;
    const next = (i: number) => {
      if (cancelled || i >= tiles.length) return;
      setMountedCount(i + 1);
      timerId = window.setTimeout(() => next(i + 1), STAGGER_MS);
    };
    next(0);
    return () => {
      cancelled = true;
      if (timerId !== undefined) window.clearTimeout(timerId);
    };
  }, [tiles.length]);

  const llmCount = tiles.filter((t) => t.source === "llm").length;

  const tileEls = tiles.slice(0, mountedCount).map((tile, i) => {
    const isVetoed = tile.verdict === "vetoed";
    const isChosen = tile.action_id === selected_action_id;

    return (
      <div
        key={tile.action_id}
        className={`relative shrink-0 overflow-hidden rounded border bg-viewport-dark transition-all duration-state-change ${
          isChosen
            ? "border-2 border-cobalt-blue"
            : isVetoed
            ? "border-2 border-veto-red opacity-85"
            : "border-outline"
        }`}
      >
        <Viewport
          index={i}
          tileId={tile.action_id}
          state={tile.final_state ?? null}
          selected={isChosen}
          isVetoed={isVetoed}
          verdict={tile.verdict}
          tile={tile}
          worstCaseHotspot={tile.worst_case_result?.peak_hotspot_c}
          tileWidth={tileWidth}
          tileHeight={tileHeight}
        />
      </div>
    );
  });

  const modal = (
    <>
      <div className="fixed inset-0 z-50 bg-primary/50" aria-hidden="true" />
      <div
        data-testid="reveal-overlay"
        className="fixed inset-0 z-[60] flex flex-col items-center justify-center p-3 sm:p-4"
        role="dialog"
        aria-modal="true"
        aria-label="8 Simulated Future Tiles"
      >
        <div className="bg-surface border border-primary rounded p-4 sm:p-5 w-full max-w-[1160px] flex flex-col gap-4 max-h-[92vh]">
          <div className="flex flex-wrap items-center justify-between border-b border-outline pb-3 gap-3">
            <div>
              <h2 className="font-mono text-mono-md font-semibold text-on-surface uppercase">
                8 Simulated Futures ({mountedCount}/{tiles.length})
                {llmCount > 0 ? ` · ${llmCount} LLM in Top Tiles` : ""}
              </h2>
              <p className="font-body text-[15px] text-muted mt-0.5">
                {plan.explanation}
              </p>
            </div>
            <button
              type="button"
              data-testid="reveal-continue-btn"
              onClick={onComplete}
              className="px-4 py-2.5 rounded bg-cobalt-blue text-on-cobalt-blue font-mono text-mono-sm uppercase font-semibold tracking-wider shrink-0 hover:opacity-90"
            >
              Continue to Decision Story →
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 overflow-y-auto justify-items-center">
            {tileEls}
          </div>
        </div>
      </div>
    </>
  );

  if (typeof document !== "undefined") {
    return createPortal(modal, document.body);
  }
  return modal;
}
