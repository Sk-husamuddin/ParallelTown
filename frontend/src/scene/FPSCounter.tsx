/**
 * FPSCounter — displays current FPS and auto-downgrades storm quality tier
 * when FPS drops below target. Helps ensure the 4x2 grid stays smooth.
 *
 * Quality tiers from style_bible.storm_weather.quality_tiers:
 *   high: rain 250, clouds true, lightning true
 *   low:  rain 80,  clouds false, lightning false
 *   off:  rain 0,   clouds false, lightning false
 */

import { useEffect, useState, useCallback } from "react";
import { setQualityTier, getQualityTier, QUALITY_TIER_CONFIG } from "@/scene/drivers";

interface FPSCounterProps {
  targetFps?: number; // downgrade tier if below this
  show?: boolean; // show HUD
}

export function FPSCounter({ targetFps = 30, show = false }: FPSCounterProps) {
  const [fps, setFps] = useState(0);
  const [tier, setTier] = useState<"high" | "low" | "off">("high");

  const tick = useCallback(() => {
    const lastTime = performance.now();
    let frameCount = 0;

    const measure = (now: number) => {
      frameCount++;
      const elapsed = now - lastTime;
      if (elapsed >= 1000) {
        const measuredFps = Math.round((frameCount * 1000) / elapsed);
        setFps(measuredFps);
        frameCount = 0;

        // Auto-downgrade quality tier if FPS below target
        const current = getQualityTier();
        if (measuredFps < targetFps && current === "high") {
          setQualityTier("low");
          setTier("low");
        } else if (measuredFps >= targetFps && current === "low") {
          // Optionally upgrade back, but stay conservative
          setQualityTier("high");
          setTier("high");
        }
      }
      requestAnimationFrame(measure);
    };
    requestAnimationFrame(measure);
  }, [targetFps]);

  useEffect(() => {
    tick();
    setTier(getQualityTier());
  }, [tick]);

  if (!show) return null;

  const tierColors: Record<string, string> = {
    high: "#00E676",
    low: "#FFB300",
    off: "#FF4D4F",
  };

  return (
    <div
      className="absolute top-4 right-4 z-50 bg-bg-panel border border-border-subtle rounded p-2 pointer-events-none"
      style={{ pointerEvents: "none" }}
    >
      <div className="text-[9px] font-mono text-text-secondary">FPS</div>
      <div
        className="text-[11px] font-mono font-bold"
        style={{ color: tierColors[tier] }}
      >
        {fps}
      </div>
      <div className="text-[8px] text-text-muted">{tier}</div>
    </div>
  );
}
