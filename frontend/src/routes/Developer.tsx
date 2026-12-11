/**
 * Developer & System States route — Stitch 10_system_states + engineering diagnostics.
 *
 * Displays live API/WebSocket health, Groq/LLM model configurator, performance tier,
 * standardized System States banners, and 41-field raw telemetry state.
 */

import { useEffect, useState } from "react";
import { api } from "@/api/client";
import { useAppStore } from "@/state/store";
import { useFlowStore } from "@/state/flowStore";
import { getQualityTier } from "@/scene/drivers";
import type {
  AIModelInfo,
  HealthIntegrationsResponse,
  HealthResponse,
} from "@/models/contract";

export function Developer() {
  const { state, wsStatus, simSpeed, simRunning, llmRateLimit, setLlmRateLimit, setTelegramStatus } = useAppStore((s) => ({
    state: s.state,
    wsStatus: s.wsStatus,
    simSpeed: s.simSpeed,
    simRunning: s.simRunning,
    llmRateLimit: s.llmRateLimit,
    setLlmRateLimit: s.setLlmRateLimit,
    setTelegramStatus: s.setTelegramStatus,
  }));
  const { plan } = useFlowStore((s) => ({ plan: s.plan }));
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [integrations, setIntegrations] =
    useState<HealthIntegrationsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [models, setModels] = useState<AIModelInfo[]>([]);
  const [modelSource, setModelSource] = useState<"groq_api" | "catalog">("catalog");
  const [selectedProvider, setSelectedProvider] = useState("groq");
  const [selectedModel, setSelectedModel] = useState("llama-3.3-70b-versatile");
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [savingLlm, setSavingLlm] = useState(false);
  const [llmNotice, setLlmNotice] = useState<string | null>(null);
  const [tgUnlockInput, setTgUnlockInput] = useState("");
  const [savingTg, setSavingTg] = useState(false);
  const [tgNotice, setTgNotice] = useState<string | null>(null);

  const syncTgStore = (tg: HealthIntegrationsResponse["telegram"]) => {
    setTelegramStatus({
      configured: tg.configured,
      reachable: tg.reachable,
      enabled: Boolean(tg.enabled),
      unlock_required: Boolean(tg.unlock_required),
      polling: Boolean(tg.polling),
    });
  };

  const refreshIntegrations = async () => {
    const [h, i, m] = await Promise.all([
      api.getHealth(),
      api.getHealthIntegrations(),
      api.getLlmModels().catch(() => null),
    ]);
    setHealth(h);
    setIntegrations(i);
    syncTgStore(i.telegram);
    if (i.llm.provider) {
      setSelectedProvider(i.llm.provider === "none" ? "groq" : i.llm.provider);
    }
    if (i.llm.model) setSelectedModel(i.llm.model);
    if (m) {
      setModels(m.models);
      setModelSource(m.source);
      if (m.active_model) setSelectedModel(m.active_model);
    }
  };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const [h, i, m] = await Promise.all([
          api.getHealth(),
          api.getHealthIntegrations(),
          api.getLlmModels().catch(() => null),
        ]);
        if (!cancelled) {
          setHealth(h);
          setIntegrations(i);
          syncTgStore(i.telegram);
          if (i.llm.provider && i.llm.provider !== "none") {
            setSelectedProvider(i.llm.provider);
          }
          if (i.llm.model) setSelectedModel(i.llm.model);
          if (m) {
            setModels(m.models);
            setModelSource(m.source);
          }
        }
      } catch {
        // Handled cleanly below
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleToggleTelegram = async (nextEnabled: boolean) => {
    setSavingTg(true);
    setTgNotice(null);
    try {
      const res = await api.postTelegramConfig({
        enabled: nextEnabled,
        ...(nextEnabled && tgUnlockInput.trim() ? { unlock_code: tgUnlockInput.trim() } : {}),
      });
      setTgUnlockInput("");
      syncTgStore(res.telegram);
      await refreshIntegrations();
      setTgNotice(
        res.telegram.enabled
          ? "Telegram alerts enabled (ON) and polling active."
          : "Telegram alerts paused (OFF).",
      );
    } catch (err) {
      setTgNotice(err instanceof Error ? err.message : "Failed to update Telegram switch");
    } finally {
      setSavingTg(false);
    }
  };

  const handleSaveLlmConfig = async () => {
    setSavingLlm(true);
    setLlmNotice(null);
    try {
      const res = await api.postLlmConfig({
        provider: selectedProvider,
        model: selectedModel,
        ...(apiKeyInput.trim() ? { api_key: apiKeyInput.trim() } : {}),
      });
      setApiKeyInput("");
      setLlmRateLimit(null);
      await refreshIntegrations();
      setLlmNotice(
        res.llm.ok
          ? `Active: ${res.llm.provider} · ${res.llm.model ?? "default"}`
          : `Provider set to ${res.llm.provider} (set GROQ_API_KEY / API key to go live)`,
      );
    } catch (err) {
      setLlmNotice(
        err instanceof Error ? err.message : "Failed to update LLM config",
      );
    } finally {
      setSavingLlm(false);
    }
  };

  const lastPlanLatency = plan?.compute_ms ?? null;

  return (
    <div className="p-6 h-full overflow-y-auto bg-surface-canvas flex flex-col gap-5">
      <header className="border-b border-outline pb-3">
        <h1 className="font-mono text-mono-lg font-semibold text-on-surface uppercase">
          DEVELOPER DIAGNOSTICS & SYSTEM STATES
        </h1>
        <p className="font-body text-body-sm text-muted mt-0.5">
          Backend health, Groq / AI parser configuration, WebSocket status, performance tier, and system state banners.
        </p>
      </header>

      {/* Active System State Banners (Stitch 10_system_states) */}
      <div className="flex flex-col gap-3">
        {wsStatus !== "connected" && (
          <div className="bg-veto-bg border border-veto-red rounded p-4 flex items-center justify-between gap-4">
            <div className="flex flex-col gap-0.5">
              <span className="font-mono text-mono-sm font-semibold text-veto-text uppercase">
                BACKEND {wsStatus.toUpperCase()}
              </span>
              <span className="font-body text-body-sm text-veto-text">
                WebSocket stream is currently {wsStatus}. Reconnecting automatically to simulation engine.
              </span>
            </div>
          </div>
        )}

        {(integrations?.llm.rate_limited || llmRateLimit?.limited) && (
          <div className="bg-veto-bg border border-veto-red rounded p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-col gap-0.5">
              <span className="font-mono text-mono-sm font-semibold text-veto-text uppercase">
                LLM RATE LIMIT EXCEEDED (HTTP {integrations?.llm.error_code ?? llmRateLimit?.code ?? "429/499"})
              </span>
              <span className="font-body text-body-sm text-veto-text">
                You have used today&apos;s LLM API quota/rate limit. Enter a new API key in{" "}
                <span className="font-mono font-semibold">Groq &amp; AI Model Integrations</span> below and click Apply AI Config.
              </span>
            </div>
          </div>
        )}

        {integrations && !integrations.llm.ok && (
          <div className="bg-warn-bg border border-warn-amber rounded p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-col gap-0.5">
              <span className="font-mono text-mono-sm font-semibold text-warn-amber uppercase">
                OFFLINE PARSER FALLBACK ACTIVE
              </span>
              <span className="font-body text-body-sm text-on-surface">
                AI parser/narrator offline; using deterministic keyword parser and auto-brief narration.
              </span>
            </div>
            <div className="flex items-center gap-2 font-mono text-mono-xs">
              <span className="px-2 py-0.5 rounded bg-surface border border-outline text-on-surface">
                parser: keyword
              </span>
              <span className="px-2 py-0.5 rounded bg-surface border border-outline text-on-surface">
                narration: template
              </span>
            </div>
          </div>
        )}
      </div>

      {/* Diagnostics Cards Grid */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <section className="bg-surface border border-outline rounded p-4 flex flex-col gap-2">
          <div className="font-mono text-mono-xs text-muted uppercase font-semibold border-b border-outline pb-2">
            Backend Health
          </div>
          {loading ? (
            <div className="font-mono text-mono-xs text-muted">Loading…</div>
          ) : health ? (
            <div className="space-y-1 font-mono text-mono-xs text-on-surface tabular-nums">
              <div className="flex justify-between">
                <span className="text-muted">Status</span>
                <span className="text-approved-text font-semibold">
                  {health.ok ? "OK" : "ERROR"}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted">Version</span>
                <span>{health.version}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted">Contract</span>
                <span>{health.contract_version}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted">Mode</span>
                <span>{health.mode}</span>
              </div>
            </div>
          ) : (
            <div className="font-mono text-mono-xs text-veto-text">
              Health endpoint unavailable
            </div>
          )}
        </section>

        <section className="bg-surface border border-outline rounded p-4 flex flex-col gap-2">
          <div className="font-mono text-mono-xs text-muted uppercase font-semibold border-b border-outline pb-2">
            WebSocket & Clock
          </div>
          <div className="space-y-1 font-mono text-mono-xs text-on-surface tabular-nums">
            <div className="flex justify-between">
              <span className="text-muted">WebSocket</span>
              <span
                className={
                  wsStatus === "connected"
                    ? "text-approved-text font-semibold"
                    : "text-veto-text font-semibold"
                }
              >
                {wsStatus}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted">Sim speed</span>
              <span>{simSpeed}×</span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted">Sim running</span>
              <span>{simRunning ? "yes" : "paused"}</span>
            </div>
          </div>
        </section>

        <section className="bg-surface border border-outline rounded p-4 flex flex-col gap-2">
          <div className="font-mono text-mono-xs text-muted uppercase font-semibold border-b border-outline pb-2">
            Performance
          </div>
          <div className="space-y-1 font-mono text-mono-xs text-on-surface tabular-nums">
            <div className="flex justify-between">
              <span className="text-muted">3D quality tier</span>
              <span
                className={
                  getQualityTier() === "high"
                    ? "text-approved-text font-semibold"
                    : "text-warn-amber font-semibold"
                }
              >
                {getQualityTier()}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-muted">Last plan latency</span>
              <span>{lastPlanLatency?.toFixed(0) ?? "—"} ms</span>
            </div>
          </div>
        </section>
      </div>

      {/* Groq & AI Model Config */}
      <section className="bg-surface border border-outline rounded p-5 flex flex-col gap-3">
        <div className="flex items-center justify-between border-b border-outline pb-3">
          <h2 className="font-mono text-mono-md font-semibold text-on-surface uppercase">
            Groq & AI Model Integrations (No Secrets)
          </h2>
          <span className="font-mono text-mono-xs text-muted">
            {modelSource === "groq_api" ? "Live Groq Catalog" : "Built-in Catalog"}
          </span>
        </div>

        {integrations ? (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap gap-6 font-mono text-mono-xs">
              <div>
                <span className="text-muted">LLM Provider: </span>
                <span className="text-on-surface font-semibold">
                  {integrations.llm.provider}
                  {integrations.llm.model ? ` · ${integrations.llm.model}` : ""}
                </span>{" "}
                <span
                  className={
                    integrations.llm.ok ? "text-approved-text" : "text-muted"
                  }
                >
                  ({integrations.llm.ok ? "live" : "offline"})
                </span>
              </div>
              <div>
                <span className="text-muted">Telegram: </span>
                <span
                  className={
                    integrations.telegram.enabled
                      ? "text-approved-text font-semibold"
                      : integrations.telegram.configured
                      ? "text-warn-amber font-semibold"
                      : "text-muted"
                  }
                >
                  {integrations.telegram.configured
                    ? integrations.telegram.enabled
                      ? "ON (live)"
                      : "OFF (paused)"
                    : "not configured"}
                </span>{" "}
                <span className="text-muted">
                  ({integrations.telegram.reachable ? "reachable" : "unreachable"})
                </span>
              </div>
            </div>

            {integrations.telegram.configured && (
              <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-outline">
                <span className="font-mono text-mono-xs text-muted uppercase font-semibold">
                  Telegram Switch:
                </span>
                {!integrations.telegram.enabled && integrations.telegram.unlock_required && (
                  <input
                    type="password"
                    aria-label="Telegram Unlock Code"
                    value={tgUnlockInput}
                    onChange={(e) => setTgUnlockInput(e.target.value)}
                    placeholder="Unlock passphrase"
                    className="bg-surface-canvas border border-outline rounded px-2.5 py-1 font-mono text-mono-xs text-on-surface"
                  />
                )}
                <button
                  type="button"
                  data-testid="dev-telegram-toggle"
                  onClick={() => void handleToggleTelegram(!integrations.telegram.enabled)}
                  disabled={savingTg}
                  className={`px-3 py-1 rounded font-mono text-mono-xs uppercase font-semibold border disabled:opacity-50 ${
                    integrations.telegram.enabled
                      ? "bg-approved-bg text-approved-text border-approved-green"
                      : "bg-surface-canvas text-on-surface border-outline hover:border-primary"
                  }`}
                >
                  {savingTg
                    ? "Updating…"
                    : integrations.telegram.enabled
                    ? "Turn Telegram OFF"
                    : "Turn Telegram ON"}
                </button>
                {tgNotice && (
                  <span className="font-mono text-mono-xs text-muted">{tgNotice}</span>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-outline">
              <select
                aria-label="LLM Provider"
                value={selectedProvider}
                onChange={(e) => setSelectedProvider(e.target.value)}
                className="bg-surface-canvas border border-outline rounded px-3 py-2 font-mono text-mono-xs text-on-surface"
              >
                <option value="groq">groq</option>
                <option value="gemini">gemini</option>
                <option value="anthropic">anthropic</option>
                <option value="mock">mock</option>
                <option value="none">none (offline)</option>
              </select>
              <select
                aria-label="AI Model"
                value={selectedModel}
                onChange={(e) => setSelectedModel(e.target.value)}
                disabled={selectedProvider !== "groq"}
                className="bg-surface-canvas border border-outline rounded px-3 py-2 font-mono text-mono-xs text-on-surface disabled:opacity-50"
              >
                {(models.length > 0
                  ? models
                  : [
                      {
                        id: "llama-3.3-70b-versatile",
                        label: "Llama 3.3 70B Versatile",
                      },
                    ]
                ).map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label} ({m.id})
                  </option>
                ))}
              </select>
              <input
                type="password"
                aria-label="API Key"
                value={apiKeyInput}
                onChange={(e) => setApiKeyInput(e.target.value)}
                placeholder="GROQ_API_KEY (session only)"
                className="bg-surface-canvas border border-outline rounded px-3 py-2 font-mono text-mono-xs text-on-surface"
              />
            </div>

            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => void handleSaveLlmConfig()}
                disabled={savingLlm}
                className="px-4 py-2 rounded bg-primary text-on-primary font-mono text-mono-xs uppercase disabled:opacity-50"
              >
                {savingLlm ? "Applying…" : "Apply AI Config"}
              </button>
              {llmNotice && (
                <span className="font-mono text-mono-xs text-cobalt-blue">
                  {llmNotice}
                </span>
              )}
            </div>
          </div>
        ) : (
          <div className="font-mono text-mono-xs text-veto-text">
            Integrations endpoint unavailable
          </div>
        )}
      </section>

      {/* Raw State */}
      <section className="bg-surface border border-outline rounded p-5 flex flex-col gap-3">
        <div className="font-mono text-mono-xs text-muted uppercase font-semibold border-b border-outline pb-2">
          Raw State (41 Contract Fields)
        </div>
        <div className="font-mono text-mono-xs text-on-surface bg-surface-canvas border border-outline rounded p-3 overflow-x-auto max-h-96 overflow-y-auto tabular-nums">
          <pre>{state ? JSON.stringify(state, null, 2) : "—"}</pre>
        </div>
      </section>
    </div>
  );
}
