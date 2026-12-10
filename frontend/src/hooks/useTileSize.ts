/**
 * useTileSize — Compute 4:3 tile dimensions from the grid container width.
 *
 * Tile width  = (containerWidth − 16 − 3×8) / columns
 * Tile height = width × 0.75
 * Recomputed via ResizeObserver — never hard-coded.
 */
import { useEffect, useState, useCallback, useRef } from "react";

export interface TileSize {
  tileWidth: number;
  tileHeight: number;
  containerWidth: number;
  containerHeight: number;
}

const GAP_PX = 8;
const PADDING_PX = 16;
const ASPECT = 0.75; // 4:3

export function useTileSize(columns: number): { size: TileSize | null; ref: React.RefObject<HTMLDivElement> } {
  const [size, setSize] = useState<TileSize | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  const compute = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.clientWidth;
    const h = el.clientHeight;
    const tileWidth = Math.max(1, (w - PADDING_PX - (columns - 1) * GAP_PX) / columns);
    const tileHeight = tileWidth * ASPECT;
    setSize({ tileWidth, tileHeight, containerWidth: w, containerHeight: h });
  }, [columns]);

  useEffect(() => {
    compute();
    const ro = new ResizeObserver(compute);
    ro.observe(ref.current!);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [columns]);

  return { size, ref };
}
