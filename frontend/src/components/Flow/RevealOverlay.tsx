/**
 * RevealOverlay — 8-tile 3D futures reveal matching Stitch Swiss-Grid flat aesthetic.
 *
 * Mounts the 8 tile <Viewport> scenes in a 4x2 grid (120 ms stagger).
 * Zero drop shadows and zero backdrop blur per design system rules.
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

  useEffect(() => {
    let cancelled = false;
    let timerId: number | undefined;
    const next = (i: number) => {
      if (cancelled) return;
      if (i >= tiles.length) {
        timerId = window.setTimeout(() => {
          if (!cancelled) onComplete();
        }, 3500);
        return;
      }
      setMountedCount(i + 1);
      timerId = window.setTimeout(() => next(i + 1), STAGGER_MS);
    };
    next(0);
    return () => {
      cancelled = true;
      if (timerId !== undefined) window.clearTimeout(timerId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tiles.length]);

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
          tileWidth={270}
          tileHeight={195}
        />
      </div>
    );
  });

  const modal = (
    <>
      <div className="fixed inset-0 z-50 bg-primary/50" aria-hidden="true" />
      <div
        className="fixed inset-0 z-[60] flex flex-col items-center justify-center p-4"
        role="dialog"
        aria-modal="true"
        aria-label="Plan tiles revealed"
      >
        <div className="bg-surface border border-primary rounded p-5 w-full max-w-[1160px] flex flex-col gap-4 max-h-[90vh]">
          <div className="flex items-center justify-between border-b border-outline pb-3 gap-4">
            <div>
              <h2 className="font-mono text-mono-md font-semibold text-on-surface uppercase">
                Candidate Futures Revealed ({mountedCount}/{tiles.length})
              </h2>
              <p className="font-body text-body-sm text-muted mt-0.5">
                {plan.explanation}
              </p>
            </div>
            <button
              type="button"
              onClick={onComplete}
              className="px-4 py-2 rounded bg-primary text-on-primary font-mono text-mono-sm uppercase tracking-wider shrink-0 hover:opacity-90"
            >
              Continue to Decision →
            </button>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 overflow-y-auto">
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
