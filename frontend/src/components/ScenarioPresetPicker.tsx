/**
 * ScenarioPresetPicker — preset dropdown + story banner + compound stage strip
 * (Tasks 3 & 4).
 *
 * - Dropdown lists the judge presets (each maps to real contract scenarios).
 * - On selection (or compound stage change) a short banner shows the preset
 *   label and the contract's `expected` story, then auto-hides.
 * - For the compound preset a stage strip (Storm > Line fault > Outage) shows
 *   the current stage highlighted; stages are clickable to jump.
 */

import { useEffect, useRef, useState } from "react";
import {
  SCENARIO_PRESETS,
  presetById,
  type ScenarioPresetId,
  type ScenarioPreset,
} from "@/state/scenarioPresets";
import type { ScenarioBanner } from "@/state/useScenarioSession";

const BANNER_VISIBLE_MS = 8000;

const ACCENT_CHIP: Record<ScenarioPreset["accent"], string> = {
  cyan: "bg-hydro-bg text-hydro-cyan border-hydro-cyan",
  amber: "bg-warn-bg text-warn-amber border-warn-amber",
  crimson: "bg-veto-bg text-veto-text border-veto-red",
  green: "bg-approved-bg text-approved-text border-approved-green",
};

export interface ScenarioPresetPickerProps {
  activePresetId: ScenarioPresetId;
  loading: boolean;
  banner: ScenarioBanner | null;
  activeStageIndex?: number;
  onSelect: (id: ScenarioPresetId) => void;
  onJumpStage?: (stageIndex: number) => void;
  /** Hide the label column (used inside dense headers). */
  dense?: boolean;
}

export function ScenarioPresetPicker({
  activePresetId,
  loading,
  banner,
  activeStageIndex = 0,
  onSelect,
  onJumpStage,
  dense = false,
}: ScenarioPresetPickerProps) {
  const preset = presetById(activePresetId);
  const isCompound = preset.stages.length > 1;
  const [bannerOpen, setBannerOpen] = useState(false);
  const bannerTimer = useRef<number | null>(null);

  // Task 4: show the banner whenever the scenario or stage changes, then hide.
  useEffect(() => {
    if (!banner) return;
    setBannerOpen(true);
    if (bannerTimer.current) window.clearTimeout(bannerTimer.current);
    bannerTimer.current = window.setTimeout(
      () => setBannerOpen(false),
      BANNER_VISIBLE_MS,
    );
    return () => {
      if (bannerTimer.current) window.clearTimeout(bannerTimer.current);
    };
  }, [banner?.key, banner]);

  return (
    <div className="flex flex-col gap-2.5" data-testid="scenario-preset-picker">
      <div className="flex flex-wrap items-center gap-3">
        {!dense && (
          <label
            htmlFor="scenario-preset-select"
            className="font-mono text-mono-xs text-muted uppercase font-semibold shrink-0"
          >
            Scenario preset
          </label>
        )}
        <div className="relative">
          <select
            id="scenario-preset-select"
            data-testid="scenario-preset-select"
            value={activePresetId}
            disabled={loading}
            onChange={(e) => onSelect(e.target.value as ScenarioPresetId)}
            className={`appearance-none w-full sm:w-auto sm:min-w-[240px] pl-3 pr-8 py-2 rounded border bg-surface font-mono text-mono-sm text-on-surface uppercase tracking-wide border-outline hover:border-primary disabled:opacity-60 disabled:cursor-wait transition-colors duration-state-change`}
          >
            {SCENARIO_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
                {p.stages.length > 1 ? " (staged)" : ""}
              </option>
            ))}
          </select>
          <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 font-mono text-mono-xs text-muted">
            ▾
          </span>
        </div>

        {loading && (
          <span
            data-testid="preset-loading"
            className="font-mono text-mono-xs px-2.5 py-1 rounded border border-cobalt-blue bg-surface text-cobalt-blue uppercase font-semibold"
          >
            Loading preset…
          </span>
        )}

        <span className={`font-mono text-mono-xs px-2.5 py-1 rounded border font-semibold uppercase ${ACCENT_CHIP[preset.accent]}`}>
          {isCompound ? `${preset.stages.length} STAGES` : "CONTRACT SCENARIO"}
        </span>
      </div>

      {/* Task 4 pacing banner: label + contract expected story */}
      {banner && bannerOpen && (
        <div
          key={banner.key}
          data-testid="scenario-banner"
          className="rounded border border-cobalt-blue bg-surface px-3.5 py-2.5 flex items-start gap-3 scenario-banner-enter"
        >
          <span className="font-mono text-mono-xs px-2 py-0.5 rounded bg-cobalt-blue text-on-cobalt-blue font-semibold uppercase shrink-0 mt-0.5">
            {banner.isCompound ? `STAGE ${banner.stageIndex + 1}/${banner.stageCount}` : "PRESET"}
          </span>
          <div className="min-w-0">
            <div className="font-mono text-mono-sm font-semibold text-on-surface uppercase">
              {banner.title}
            </div>
            <p className="font-body text-body-sm text-muted leading-snug mt-0.5">
              {banner.loading ? "Loading expected story…" : banner.story}
            </p>
          </div>
        </div>
      )}

      {/* Compound disaster stage strip: Storm > Line fault > Outage */}
      {isCompound && (
        <div
          data-testid="compound-stage-strip"
          className="flex items-stretch gap-1.5"
          role="tablist"
          aria-label="Compound disaster stages"
        >
          {preset.stages.map((stageId, i) => {
            const active = i === activeStageIndex;
            return (
              <button
                key={stageId}
                type="button"
                role="tab"
                aria-selected={active}
                disabled={loading}
                onClick={() => onJumpStage?.(i)}
                className={`flex-1 px-3 py-2 rounded border font-mono text-mono-xs uppercase tracking-wide transition-colors duration-state-change disabled:opacity-60 ${
                  active
                    ? "bg-cobalt-blue text-on-cobalt-blue border-cobalt-blue font-semibold"
                    : "bg-surface text-muted border-outline hover:border-primary hover:text-on-surface"
                }`}
              >
                <span className="opacity-70 mr-1.5">{i + 1}</span>
                {["Storm", "Line fault", "Outage"][i] ?? stageId}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
