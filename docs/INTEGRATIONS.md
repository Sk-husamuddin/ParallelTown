# AegisGrid Twin — Integrations (LLM + Telegram)

This document covers the optional LLM and Telegram integrations added in Phase 9
(contract v2.6.0). Everything works offline with **no network, no keys, and no
Telegram**: missing config is a clean fallback, never a crash.

## 1. Environment variables

All of these are optional. Copy `backend/.env.example` to `backend/.env` and set
only the ones you want to use (never commit real secrets — `.env` is gitignored).

| Variable | Provider | Default | Meaning |
|---|---|---|---|
| `AEGIS_LLM_PROVIDER` | all | `none` | `none` \| `mock` \| `gemini` \| `anthropic` |
| `AEGIS_LLM_MODEL` | all | — | Model name (provider default if unset) |
| `AEGIS_LLM_API_KEY` | gemini/anthropic | — | API key (or provider-specific below) |
| `AEGIS_GEMINI_API_KEY` | gemini | — | Gemini API key |
| `AEGIS_ANTHROPIC_API_KEY` | anthropic | — | Anthropic API key |
| `AEGIS_TELEGRAM_BOT_TOKEN` | telegram | — | Bot token from @BotFather |
| `AEGIS_TELEGRAM_CHAT_ID` | telegram | — | Manager chat id |

### Offline fallback (demo default)
With no variables set, `AEGIS_LLM_PROVIDER=none` and no Telegram credentials:
* `/event` uses the deterministic keyword fast path (offline).
* The narrator uses templated text (no LLM calls).
* Telegram no-ops; the dashboard path still works.
* `/health/integrations` reports `llm.provider=none`, `telegram.configured=false`.

## 2. Creating the Telegram bot

1. Open Telegram and message **@BotFather**, send `/newbot`, and follow the
   prompts to name the bot. Copy the **bot token**.
2. Send any message to your new bot.
3. Open `https://api.telegram.org/bot<TOKEN>/getUpdates` in a browser and copy
   `result[].message.chat.id` (or use `id` from the forwarded message).
4. Set the variables in CMD:

```bat
set AEGIS_TELEGRAM_BOT_TOKEN=123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11
set AEGIS_TELEGRAM_CHAT_ID=-1001234567890
```

5. Verify setup with the CLI helper:

```bat
python -m app.telegram_test
```

The helper calls `getMe` (reachability) then sends a test message. With no
credentials it prints a "no-ops" confirmation instead of failing.

## 3. Picking an LLM provider

`AEGIS_LLM_PROVIDER` selects the provider:

| Provider | Setup | Behaviour |
|---|---|---|
| `none` (default) | nothing | Offline fallback. `/event` uses the keyword fast path; narrator uses templates. |
| `mock` | nothing | Canned responses for tests (offline, no network). |
| `gemini` | `AEGIS_GEMINI_API_KEY` | httpx call to Google Generative Language API (no heavy SDK). |
| `anthropic` | `AEGIS_ANTHROPIC_API_KEY` | httpx call to Anthropic Messages API (no heavy SDK). |

A hard timeout (default 4 s) plus one retry is applied, then `LLMUnavailable`
is raised and callers fall back to deterministic code. The LLM never touches the
engine, guardrail, ranking, or veto — it only parses `/event` text and writes
narrative text.

## 4. Endpoints added / changed

### `GET /health/integrations`
```json
{
  "llm":    {"provider": "none", "ok": true},
  "telegram": {"configured": false, "reachable": false}
}
```
No secrets are ever returned.

### `POST /event`
Response now includes `parser: "fast_path" | "llm" | "refused"` so the UI can
show how the text was parsed. Unmodeled/unsafe requests return HTTP 422 with
`REFUSED_OUT_OF_SCOPE`, a reason, and the closest supported alternative.

### `POST /plan`
Unchanged shape (contract v2.6.0 is additive-only). Narration is filled
lazily; `/plan` latency is unchanged.

### `POST /apply` / `GET /replay/{id}`
`narration_source: "llm" \| "template"` is stored beside the replay record
but is **not** part of the hashed payload.

## 5. Offline demo behavior

The offline demo is fully functional without internet:

* Event parsing: deterministic keyword fast path (storm, heatwave, blackout,
  line B/C fault, demand increase/decrease, pump/intake restriction, BESS /
  generator problems).
* Narrator: templated text built from the real plan numbers.
* Telegram: disabled; dashboard-only approvals.
* LLM: not invoked; `LLMUnavailable` → fallback.

No real LLM or Telegram call is ever made unless you set credentials and run
them yourself.
