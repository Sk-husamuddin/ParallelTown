/**
 * useScenarioSession — shared scenario preset loader for the Physics Lab and
 * the Scenarios page (Task 3).
 *
 * Selecting a preset:
 *   1. POST /reset { scenario_id }        → loads the backend preset into the
 *      live session (contract endpoint 9).
 *   2. POST /simulate { scenario_id }     → runs it on the live 3D model for a
 *      15-minute horizon (not just slider min/max values).
 *   3. Fallback when the backend is unreachable: a MicrogridState built from
 *      the contract scenario `parameters` block (buildStateFromContractScenario)
 *      + the deterministic sample trajectory.
 *
 * Compound preset: stages auto-advance (Storm → Line fault → Outage) with a
 * readable dwell per stage; every stage re-runs the full load flow.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/api/client";
import {
  DEFAULT_BASE_STATE,
  buildSampleTrajectoryForScenario,
  type TrajectorySession,
} from "@/components/TrajectoryPlayer";
import type { MicrogridState } from "@/models/contract";
import {
  presetById,
  scenarioImportLimitKw,
  stageExpectedStory,
  stageLabel,
  buildStateFromContractScenario,
  type ScenarioPresetId,
} from "./scenarioPresets";

/** Dwell per compound stage in ms (readable pacing for judges, Task 4). */
export const COMPOUND_STAGE_DWELL_MS = 10000;

export interface ScenarioBanner {
  /** Increments on every change so the UI can re-trigger its animation. */
  key: number;
  title: string;
  story: string;
  scenarioId: string;
  stageIndex: number;
  stageCount: number;
  isCompound: boolean;
  loading?: boolean;
}

export interface ScenarioSession {
  presetId: ScenarioPresetId;
  stageIndex: number;
  stageScenarioId: string;
  loading: boolean;
  session: TrajectorySession | null;
  banner: ScenarioBanner | null;
  importLimitKw?: number;
  selectPreset: (id: ScenarioPresetId) => void;
  jumpToStage: (stageIndex: number) => void;
}

export function useScenarioSession(initialPreset: ScenarioPresetId = "baseline"): ScenarioSession {
  const [presetId, setPresetId] = useState<ScenarioPresetId>(initialPreset);
  const [stageIndex, setStageIndex] = useState(0);
  const [loading, setLoading] = useState(false);
  const [session, setSession] = useState<TrajectorySession | null>(null);
  const [banner, setBanner] = useState<ScenarioBanner | null>(null);
  const [importLimitKw, setImportLimitKw] = useState<number | undefined>(undefined);

  const bannerKey = useRef(0);
  const loadSeq = useRef(0);

  const preset = presetById(presetId);
  const stageScenarioId = preset.stages[Math.min(stageIndex, preset.stages.length - 1)];

  const loadStage = useCallback(
    async (pid: ScenarioPresetId, index: number) => {
      const p = presetById(pid);
      const scenarioId = p.stages[Math.min(index, p.stages.length - 1)];
      const seq = ++loadSeq.current;

      setLoading(true);
      bannerKey.current += 1;
      setBanner({
        key: bannerKey.current,
        title: stageLabel(p, index),
        story: stageExpectedStory(scenarioId) ?? "",
        scenarioId,
        stageIndex: index,
        stageCount: p.stages.length,
        isCompound: p.stages.length > 1,
        loading: true,
      });

      // 1+2. Load the backend preset, then run it on the live model.
      try {
        await api.postReset({ scenario_id: scenarioId }).catch(() => null);
        const simRes = await api.postSimulate({
          scenario_id: scenarioId,
          horizon_min: 15,
        });
        if (seq !== loadSeq.current) return; // superseded by a newer selection
        const baseState =
          simRes.worst_case_trajectory[0]?.state ??
          simRes.nominal_trajectory[0]?.state ??
          buildStateFromContractScenario(scenarioId, DEFAULT_BASE_STATE).state;
        setSession({
          title: `${stageLabel(p, index)} · ${scenarioId}`,
          source: "live",
          response: simRes,
          baseState,
        });
        setImportLimitKw(scenarioImportLimitKw(scenarioId));
        setLoading(false);
        return;
      } catch {
        // fall through to the contract-parameter fallback
      }

      if (seq !== loadSeq.current) return;
      // 3. Offline fallback — state comes from the contract scenario parameters.
      const { state, importLimitKw: limit } = buildStateFromContractScenario(
        scenarioId,
        DEFAULT_BASE_STATE,
      );
      const sample = buildSampleTrajectoryForScenario(scenarioId);
      setSession({
        ...sample,
        title: `${stageLabel(p, index)} · ${scenarioId}`,
        baseState: state,
      });
      setImportLimitKw(limit);
      setLoading(false);
    },
    [],
  );

  // Load stage 0 whenever the preset changes.
  useEffect(() => {
    void loadStage(presetId, 0);
    setStageIndex(0);
  }, [presetId, loadStage]);

  const selectPreset = useCallback((id: ScenarioPresetId) => {
    if (id === presetId) return;
    setPresetId(id);
    setStageIndex(0);
  }, [presetId]);

  const jumpToStage = useCallback(
    (index: number) => {
      const p = presetById(presetId);
      const next = Math.max(0, Math.min(index, p.stages.length - 1));
      setStageIndex(next);
      void loadStage(presetId, next);
    },
    [presetId, loadStage],
  );

  // Keep a ref of loading for the interval callback without re-creating it.
  const loadingRef = useRef(loading);
  loadingRef.current = loading;

  // Compound preset: auto-advance stages with a readable dwell.
  useEffect(() => {
    if (preset.stages.length <= 1) return;
    const timer = window.setInterval(() => {
      if (loadSeq.current > 0 && loadingRef.current) return; // still loading
      setStageIndex((prev) => {
        const next = (prev + 1) % preset.stages.length;
        void loadStage(presetId, next);
        return next;
      });
    }, COMPOUND_STAGE_DWELL_MS);
    return () => window.clearInterval(timer);
  }, [presetId, preset.stages.length, loadStage]);

  return {
    presetId,
    stageIndex,
    stageScenarioId,
    loading,
    session,
    banner,
    importLimitKw,
    selectPreset,
    jumpToStage,
  };
}

export type { MicrogridState };
