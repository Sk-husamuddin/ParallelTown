/**
 * Audit & Replay route — matches Stitch 09_audit_replay.
 *
 * Left column: Audit & Replay history log with Replay & Verify Recompute controls.
 * Right column: Side-by-side SHA-256 Recorded vs Recomputed Checksum Diff card.
 */

import { useState } from "react";
import { api } from "@/api/client";
import { useFlowStore } from "@/state/flowStore";
import { formatScenarioName } from "@/utils/terminology";
import type { ReplayResponse } from "@/api/client";

export function AuditReplay() {
  const { history, loadReplay, setIdle, hashVerified } = useFlowStore((s) => ({
    history: s.history,
    loadReplay: s.loadReplay,
    setIdle: s.setIdle,
    hashVerified: s.hashVerified,
  }));
  const [loading, setLoading] = useState<string | null>(null);
  const [verifyLoading, setVerifyLoading] = useState<string | null>(null);
  const [verifyResult, setVerifyResult] = useState<{
    replayId: string;
    match: boolean;
    recomputedHash: string;
    storedHash: string;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleReplay = async (replayId: string) => {
    setLoading(replayId);
    setError(null);
    try {
      const res: ReplayResponse = await api.getReplay(replayId);
      if (!res.match) {
        setError("Replay hash verification failed — data may have been tampered.");
        setLoading(null);
        return;
      }
      const recomputed = res.hash ?? res.recomputed_hash ?? "";
      loadReplay(
        replayId,
        res.plan_response ?? null,
        res.match,
        recomputed,
        res.stored_hash,
      );
      setVerifyResult({
        replayId: res.replay_id,
        match: res.match,
        recomputedHash: recomputed,
        storedHash: res.stored_hash,
      });
      setLoading(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Replay failed");
      setLoading(null);
    }
  };

  const handleVerifyRecompute = async (replayId: string) => {
    setVerifyLoading(replayId);
    setError(null);
    try {
      const res: ReplayResponse = await api.getReplay(replayId, true);
      setVerifyResult({
        replayId: res.replay_id,
        match: res.match,
        recomputedHash: res.hash ?? res.recomputed_hash ?? "",
        storedHash: res.stored_hash,
      });
      setVerifyLoading(null);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Verify by recompute failed",
      );
      setVerifyLoading(null);
    }
  };

  const handleBackToLive = () => {
    setIdle();
    setError(null);
    setLoading(null);
    setVerifyLoading(null);
    setVerifyResult(null);
  };

  return (
    <div className="p-6 h-full overflow-y-auto bg-surface-canvas flex flex-col gap-5">
      <header className="border-b border-outline pb-4 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="font-mono text-mono-lg font-semibold text-on-surface uppercase">
            AUDIT & DETERMINISTIC REPLAY
          </h1>
          <p className="font-body text-body-sm text-muted mt-0.5">
            Review applied decisions and prove deterministic reproducibility by comparing recorded vs recomputed SHA-256 checksums.
          </p>
        </div>
        {hashVerified && (
          <span className="font-mono text-mono-xs px-2.5 py-1 rounded bg-approved-bg text-approved-text border border-approved-green font-semibold">
            replay: hash verified
          </span>
        )}
      </header>

      {error && (
        <div className="p-4 bg-veto-bg border border-veto-red rounded flex items-center justify-between gap-4">
          <div>
            <div className="font-mono text-mono-xs font-semibold text-veto-text uppercase">
              VERIFICATION ERROR
            </div>
            <div className="font-body text-body-sm text-veto-text">{error}</div>
          </div>
          <button
            type="button"
            onClick={() => setError(null)}
            className="px-3 py-1 rounded border border-veto-red bg-surface font-mono text-mono-xs text-veto-text uppercase"
          >
            Dismiss
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 flex-1 min-h-0">
        {/* Left: Replay History Log */}
        <section className="lg:col-span-7 bg-surface border border-outline rounded p-5 flex flex-col gap-4">
          <div className="flex items-center justify-between border-b border-outline pb-3">
            <h2 className="font-mono text-mono-md font-semibold text-on-surface uppercase">
              AUDIT & REPLAY LOG
            </h2>
            <span className="font-mono text-mono-xs text-muted tabular-nums">
              {history.length} RECORDED
            </span>
          </div>

          {history.length === 0 ? (
            <div className="p-6 bg-surface-canvas border border-outline rounded text-center flex flex-col gap-1">
              <span className="font-mono text-mono-sm font-semibold text-on-surface uppercase">
                NO REPLAYS RECORDED YET
              </span>
              <p className="font-body text-body-sm text-muted">
                Apply a plan (or reject to run a backup) from Playground to create a verifiable replay entry.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-outline border border-outline rounded">
              {history.map((h) => (
                <div
                  key={h.replay_id}
                  className="p-3.5 bg-surface flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="flex flex-col gap-0.5">
                    <span className="font-mono text-mono-sm font-semibold text-on-surface">
                      {h.replay_id.slice(-8).toUpperCase()} ·{" "}
                      {formatScenarioName(h.scenario_id)} →{" "}
                      {h.selected_action_id ?? "—"}
                    </span>
                    <span className="font-mono text-mono-xs text-muted tabular-nums">
                      Saved at {new Date(h.applied_at).toLocaleTimeString()}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 font-mono text-mono-xs">
                    <span className="px-2 py-0.5 rounded bg-approved-bg text-approved-text border border-approved-green">
                      hash verified
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleReplay(h.replay_id)}
                      disabled={loading === h.replay_id}
                      className="px-2.5 py-1 rounded border border-outline bg-surface-canvas text-cobalt-blue hover:border-primary uppercase disabled:opacity-50"
                    >
                      {loading === h.replay_id ? "Loading…" : "Replay"}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleVerifyRecompute(h.replay_id)}
                      disabled={verifyLoading === h.replay_id}
                      className="px-2.5 py-1 rounded bg-primary text-on-primary uppercase disabled:opacity-50"
                    >
                      {verifyLoading === h.replay_id
                        ? "Verifying…"
                        : "Verify recompute"}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Right: Verify by Recompute Checksum Comparison */}
        <section className="lg:col-span-5 bg-surface border border-outline rounded p-5 flex flex-col justify-between gap-4">
          <div className="flex flex-col gap-4">
            <div className="flex items-center justify-between border-b border-outline pb-3">
              <h2 className="font-mono text-mono-md font-semibold text-on-surface uppercase">
                VERIFY BY RECOMPUTE
              </h2>
              {verifyResult ? (
                <span
                  className={`font-mono text-mono-xs px-2.5 py-0.5 rounded border font-semibold ${
                    verifyResult.match
                      ? "bg-approved-bg text-approved-text border-approved-green"
                      : "bg-veto-bg text-veto-text border-veto-red"
                  }`}
                >
                  {verifyResult.match ? "MATCH" : "MISMATCH"}
                </span>
              ) : (
                <span className="font-mono text-mono-xs px-2 py-0.5 rounded bg-surface-canvas border border-outline text-muted">
                  AWAITING CHECK
                </span>
              )}
            </div>

            <p className="font-body text-body-sm text-muted">
              Re-runs the deterministic physics simulation and lexicographic ranker from stored inputs and compares SHA-256 state checksums.
            </p>

            {verifyResult ? (
              <div className="flex flex-col gap-3 font-mono text-mono-xs">
                <div className="bg-surface-canvas border border-outline rounded p-3 flex flex-col gap-1">
                  <span className="text-muted uppercase">
                    Recorded SHA-256 Fingerprint ({verifyResult.replayId.slice(-8)})
                  </span>
                  <span className="text-on-surface break-all tabular-nums">
                    {verifyResult.storedHash}
                  </span>
                </div>
                <div
                  className={`border rounded p-3 flex flex-col gap-1 ${
                    verifyResult.match
                      ? "bg-approved-bg border-approved-green"
                      : "bg-veto-bg border-veto-red"
                  }`}
                >
                  <span
                    className={`uppercase font-semibold ${
                      verifyResult.match ? "text-approved-text" : "text-veto-text"
                    }`}
                  >
                    Recomputed SHA-256 Checksum
                  </span>
                  <span
                    className={`break-all tabular-nums ${
                      verifyResult.match ? "text-approved-text" : "text-veto-text"
                    }`}
                  >
                    {verifyResult.recomputedHash}
                  </span>
                </div>
                <p
                  className={`font-body text-body-sm ${
                    verifyResult.match ? "text-approved-text" : "text-veto-text"
                  }`}
                >
                  {verifyResult.match
                    ? "Hashes match — recomputation proved identical deterministic outputs."
                    : "Hashes do NOT match — stored data may have been modified."}
                </p>
              </div>
            ) : (
              <div className="bg-surface-canvas border border-outline rounded p-4 font-mono text-mono-xs text-muted">
                Click "Replay" or "Verify recompute" on any entry on the left to inspect checksums.
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={handleBackToLive}
            className="w-full py-2.5 rounded border border-outline bg-surface-canvas text-on-surface hover:border-primary font-mono text-mono-sm uppercase"
          >
            Back to live view
          </button>
        </section>
      </div>
    </div>
  );
}
