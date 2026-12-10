/**
 * ViewportGrid — 8-tile orthographic grid with ResizeObserver-driven sizing.
 *
 * Renders ONLY real tiles from /plan (plan_A..plan_G + LIVE).
 * Never renders placeholder tiles when no plan exists.
 */

import { useMemo, useEffect, useState } from "react";
import { Viewport } from "./Viewport";
import { useAppStore } from "@/state/store";
import type { CandidatePlan, MicrogridState } from "@/models/contract";
import { useTileSize } from "@/hooks/useTileSize";

interface ViewportGridProps {
  tiles?: CandidatePlan[];
}

const NARROW_BREAKPOINT = 1100;

export function ViewportGrid({ tiles }: ViewportGridProps) {
  const {
    plan,
    selectedTileId,
    setSelectedTile,
    state: liveState,
    simSpeed,
    simRunning,
    lastTickTime,
  } = useAppStore();

  useEffect(() => {
    if (
      plan?.selected_action_id &&
      selectedTileId !== plan.selected_action_id
    ) {
      setSelectedTile(plan.selected_action_id);
    }
  }, [plan, selectedTileId, setSelectedTile]);

  const candidateTiles = useMemo(() => {
    if (tiles && tiles.length > 0) return tiles;
    return plan?.tiles ?? [];
  }, [tiles, plan]);

  const [windowWidth, setWindowWidth] = useState(
    typeof window !== "undefined" ? window.innerWidth : 1366,
  );
  useEffect(() => {
    const onResize = () => setWindowWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const columns = windowWidth < NARROW_BREAKPOINT ? 2 : 4;
  const { size: gridSize, ref: gridRef } = useTileSize(columns);

  let simHourRender: number | undefined;
  if (liveState?.sim_hour !== undefined) {
    if (simRunning) {
      const dt = Math.max(0, (performance.now() - lastTickTime) / 1000);
      simHourRender = (liveState.sim_hour + (dt * simSpeed) / 60) % 24;
    } else {
      simHourRender = liveState.sim_hour;
    }
  }

  const isNarrow = windowWidth < NARROW_BREAKPOINT;
  const tileWidth = gridSize?.tileWidth ?? 280;
  const tileHeight = gridSize?.tileHeight ?? 210;

  // Never render placeholder tiles if no /plan tiles exist
  if (candidateTiles.length === 0) {
    return null;
  }

  return (
    <div className="relative w-full h-full overflow-hidden bg-[#02050A]">
      <div
        ref={gridRef}
        className={`grid ${
          isNarrow ? "grid-cols-2 grid-rows-4" : "grid-cols-4 grid-rows-2"
        } gap-[8px] w-full h-full p-[8px] box-border`}
      >
        {candidateTiles.slice(0, 8).map((tile, index) => {
          const isLive = tile.action_id === "LIVE" || index === 7;
          const tileId = isLive ? "LIVE" : tile.action_id;
          const displayState: MicrogridState | null = isLive
            ? (liveState ?? tile.final_state ?? null)
            : (tile.final_state ?? null);

          return (
            <Viewport
              key={tileId}
              index={index}
              tileId={tileId}
              state={displayState}
              selected={selectedTileId === tileId}
              isVetoed={!isLive && tile.verdict === "vetoed"}
              verdict={tile.verdict}
              tile={tile}
              worstCaseHotspot={
                isLive ? undefined : tile.worst_case_result?.peak_hotspot_c
              }
              simHourRender={simHourRender}
              tileWidth={tileWidth}
              tileHeight={tileHeight}
              onSelect={() => setSelectedTile(tileId)}
            />
          );
        })}
      </div>
    </div>
  );
}
