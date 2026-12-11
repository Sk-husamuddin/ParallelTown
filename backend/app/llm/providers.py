"""LLM provider adapters.

- NoneProvider      : default offline fallback, always raises LLMUnavailable
- MockProvider      : canned responses for tests (offline, no network)
- GroqProvider      : httpx call to Groq OpenAI-compatible API + model listing
- GeminiProvider    : httpx call to Google Generative Language API
- AnthropicProvider : httpx call to Anthropic Messages API

No provider logs prompts or API keys. Only provider, latency and success/fail
are logged.
"""

from __future__ import annotations

import json
import logging
import re
from typing import Any

import httpx

from app.llm.interface import (
    LLMProvider,
    LLMUnavailable,
    clear_llm_runtime_error,
    record_llm_runtime_error,
)

log = logging.getLogger("aegis.llm")

# Keys that must never appear in logs (defensive redaction).
_SECRET_KEYS = re.compile(r"(api.?key|secret|token|password)", re.IGNORECASE)


DEFAULT_GROQ_MODEL = "llama-3.3-70b-versatile"
DEFAULT_GROQ_BASE_URL = "https://api.groq.com/openai/v1"

# Curated catalog of AI models hosted on Groq (also dynamically refreshable
# via GET /openai/v1/models when a GROQ_API_KEY is configured).
GROQ_MODELS: list[dict[str, Any]] = [
    {
        "id": "llama-3.3-70b-versatile",
        "label": "Llama 3.3 70B Versatile",
        "family": "llama",
        "context_window": 131072,
        "speed": "fast",
    },
    {
        "id": "llama-3.1-8b-instant",
        "label": "Llama 3.1 8B Instant",
        "family": "llama",
        "context_window": 131072,
        "speed": "ultra-fast",
    },
    {
        "id": "meta-llama/llama-4-scout-17b-16e-instruct",
        "label": "Llama 4 Scout 17B",
        "family": "llama-4",
        "context_window": 131072,
        "speed": "ultra-fast",
    },
    {
        "id": "meta-llama/llama-4-maverick-17b-128e-instruct",
        "label": "Llama 4 Maverick 17B",
        "family": "llama-4",
        "context_window": 131072,
        "speed": "fast",
    },
    {
        "id": "qwen/qwen3-32b",
        "label": "Qwen 3 32B (Reasoning)",
        "family": "qwen",
        "context_window": 131072,
        "speed": "fast",
    },
    {
        "id": "deepseek-r1-distill-llama-70b",
        "label": "DeepSeek R1 Distill 70B",
        "family": "deepseek",
        "context_window": 131072,
        "speed": "reasoning",
    },
    {
        "id": "openai/gpt-oss-120b",
        "label": "GPT-OSS 120B",
        "family": "gpt-oss",
        "context_window": 131072,
        "speed": "standard",
    },
    {
        "id": "openai/gpt-oss-20b",
        "label": "GPT-OSS 20B",
        "family": "gpt-oss",
        "context_window": 131072,
        "speed": "ultra-fast",
    },
    {
        "id": "mixtral-8x7b-32768",
        "label": "Mixtral 8x7B 32K",
        "family": "mixtral",
        "context_window": 32768,
        "speed": "fast",
    },
    {
        "id": "gemma2-9b-it",
        "label": "Gemma 2 9B IT",
        "family": "gemma",
        "context_window": 8192,
        "speed": "ultra-fast",
    },
]


def _redact(text: str) -> str:
    """Redact anything that looks like a secret from log output."""
    return _SECRET_KEYS.sub("***", text)


def _strip_think_tags(text: str) -> str:
    """Remove <think>...</think> blocks emitted by reasoning models."""
    return re.sub(r"<think>[\s\S]*?</think>", "", text, flags=re.IGNORECASE).strip()


def _extract_json(text: str) -> Any:
    """Pull a JSON value out of model output, tolerating reasoning tags & fences."""
    s = _strip_think_tags(text)
    # Strip ```json ... ``` / ``` ... ``` fences
    s = re.sub(r"^```(?:json)?\s*", "", s, flags=re.IGNORECASE)
    s = re.sub(r"\s*```$", "", s)
    start = s.find("{")
    if start == -1:
        raise LLMUnavailable("no JSON object in model output")
    depth = 0
    end = -1
    for i in range(start, len(s)):
        if s[i] == "{":
            depth += 1
        elif s[i] == "}":
            depth -= 1
            if depth == 0:
                end = i + 1
                break
    if end == -1:
        raise LLMUnavailable("unterminated JSON object in model output")
    return json.loads(s[start:end])


class NoneProvider(LLMProvider):
    """Default provider: no LLM configured. Always raises LLMUnavailable so
    callers fall back to deterministic code. Fully offline."""

    def __init__(self) -> None:
        self.provider = "none"

    async def complete_json(self, system, user, schema, timeout_s):  # type: ignore[override]
        log.info("llm provider=none complete_json ok=false reason=disabled")
        raise LLMUnavailable("provider none: LLM disabled")

    async def complete_text(self, system, user, timeout_s):  # type: ignore[override]
        log.info("llm provider=none complete_text ok=false reason=disabled")
        raise LLMUnavailable("provider none: LLM disabled")


class MockProvider(LLMProvider):
    """Canned responses for tests. No network, no keys, fully offline.

    Configure with a dict keyed by the user prompt (or a substring of it)
    -> canned dict (for complete_json) or str (for complete_text).
    """

    def __init__(self, responses: dict[str, Any] | None = None) -> None:
        self.responses = dict(responses or {})
        self.calls: list[tuple[str, str, str, Any, float]] = []
        self.provider = "mock"

    def _match(self, user: str) -> Any:
        for key, value in self.responses.items():
            if key in user:
                return value
        return None

    async def complete_json(self, system, user, schema, timeout_s):  # type: ignore[override]
        t0 = _mono()
        self.calls.append(("json", system, user, schema, timeout_s))
        value = self._match(user)
        if value is None:
            log.info("llm provider=mock complete_json ok=false reason=no_canned_response")
            raise LLMUnavailable("mock: no canned response for prompt")
        if not isinstance(value, dict):
            log.info("llm provider=mock complete_json ok=false reason=canned_not_dict")
            raise LLMUnavailable("mock: canned response is not a JSON object")
        log.info(
            "llm provider=mock complete_json ok=true latency_ms=%.1f",
            (_mono() - t0) * 1000,
        )
        return value

    async def complete_text(self, system, user, timeout_s):  # type: ignore[override]
        t0 = _mono()
        self.calls.append(("text", system, user, timeout_s))
        value = self._match(user)
        if value is None:
            log.info("llm provider=mock complete_text ok=false reason=no_canned_response")
            raise LLMUnavailable("mock: no canned response for prompt")
        if not isinstance(value, str):
            log.info("llm provider=mock complete_text ok=false reason=canned_not_str")
            raise LLMUnavailable("mock: canned response is not a string")
        log.info(
            "llm provider=mock complete_text ok=true latency_ms=%.1f",
            (_mono() - t0) * 1000,
        )
        return value


class _BaseHTTPProvider(LLMProvider):
    """Shared httpx-based logic for Groq, Gemini, and Anthropic."""

    def __init__(self, provider: str, model: str | None, api_key: str | None) -> None:
        self.provider = provider
        self.model = model
        self.api_key = api_key
        # Optional pre-injected AsyncClient (e.g. httpx.MockTransport in tests).
        self._http_client: httpx.AsyncClient | None = None

    async def _request(
        self,
        method: str,
        url: str,
        headers: dict[str, str],
        timeout_s: float,
        *,
        payload: dict[str, Any] | None = None,
        op: str = "complete_json",
    ) -> str:
        """Send an HTTP request and return raw text, or raise LLMUnavailable."""
        t0 = _mono()
        try:
            if self._http_client is not None:
                r = await self._http_client.request(
                    method, url, headers=headers, json=payload, timeout=timeout_s
                )
            else:
                async with httpx.AsyncClient(timeout=timeout_s) as client:
                    r = await client.request(
                        method, url, headers=headers, json=payload, timeout=timeout_s
                    )
        except Exception as exc:  # network / timeout / DNS
            log.info(
                "llm provider=%s %s ok=false reason=network latency_ms=%.1f",
                self.provider, op, (_mono() - t0) * 1000,
            )
            raise LLMUnavailable(f"{self.provider}: network error: {exc}") from exc
        latency_ms = (_mono() - t0) * 1000
        if r.status_code != 200:
            record_llm_runtime_error(r.status_code, r.text[:200])
            log.info(
                "llm provider=%s %s ok=false reason=http_%s latency_ms=%.1f",
                self.provider, op, r.status_code, latency_ms,
            )
            raise LLMUnavailable(f"{self.provider}: HTTP {r.status_code}: {r.text[:200]}")
        clear_llm_runtime_error()
        log.info(
            "llm provider=%s %s ok=true latency_ms=%.1f",
            self.provider, op, latency_ms,
        )
        return r.text

    async def _post_json(
        self, url: str, headers: dict[str, str], payload: dict[str, Any], timeout_s: float
    ) -> str:
        """POST JSON and return the raw response text. Raises LLMUnavailable on failure."""
        return await self._request(
            "POST", url, headers, timeout_s, payload=payload, op="complete_json"
        )

    async def _get_json(
        self, url: str, headers: dict[str, str], timeout_s: float
    ) -> str:
        """GET JSON and return the raw response text. Raises LLMUnavailable on failure."""
        return await self._request("GET", url, headers, timeout_s, op="list_models")

    async def close(self) -> None:
        if self._http_client is not None:
            await self._http_client.aclose()
            self._http_client = None


def _validate_json_schema(value: Any, schema: dict[str, Any], provider_name: str) -> dict[str, Any]:
    """Validate parsed JSON object against `schema`, raising LLMUnavailable on mismatch."""
    if not isinstance(value, dict):
        raise LLMUnavailable(f"{provider_name}: expected JSON object")
    try:
        import jsonschema  # type: ignore

        jsonschema.validate(value, schema)
    except ImportError:
        pass
    except Exception as exc:
        log.info("llm provider=%s complete_json ok=false reason=schema %s", provider_name, exc)
        raise LLMUnavailable(f"{provider_name}: schema mismatch: {exc}") from exc
    return value


class GroqProvider(_BaseHTTPProvider):
    """Groq API provider (OpenAI-compatible REST API). httpx only, no extra SDK."""

    def __init__(
        self,
        model: str | None = None,
        api_key: str | None = None,
        base_url: str | None = None,
    ) -> None:
        super().__init__("groq", model, api_key)
        self.api_key = api_key or ""
        self.model = model or DEFAULT_GROQ_MODEL
        self.base_url = (base_url or DEFAULT_GROQ_BASE_URL).rstrip("/")

    def _headers(self) -> dict[str, str]:
        return {
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
        }

    async def complete_json(self, system, user, schema, timeout_s):  # type: ignore[override]
        text = await self._complete_text_raw(system, user, timeout_s, want_json=True)
        try:
            value = _extract_json(text)
        except (LLMUnavailable, ValueError) as exc:
            log.info("llm provider=groq complete_json ok=false reason=parse %s", exc)
            raise LLMUnavailable(f"groq: invalid JSON: {exc}") from exc
        return _validate_json_schema(value, schema, "groq")

    async def complete_text(self, system, user, timeout_s):  # type: ignore[override]
        raw = await self._complete_text_raw(system, user, timeout_s, want_json=False)
        cleaned = _strip_think_tags(raw)
        if not cleaned:
            raise LLMUnavailable("groq: empty response")
        return cleaned

    async def _complete_text_raw(self, system, user, timeout_s, want_json: bool) -> str:
        sys_text = system or "You are a helpful assistant."
        if want_json and "json" not in sys_text.lower():
            sys_text = f"{sys_text}\n\nReturn ONLY a single JSON object."
        messages: list[dict[str, str]] = [
            {"role": "system", "content": sys_text},
            {"role": "user", "content": user},
        ]
        payload: dict[str, Any] = {
            "model": self.model,
            "messages": messages,
            "temperature": 0.1 if want_json else 0.2,
            "max_tokens": 2048,
        }
        if self.model.lower().startswith("openai/gpt-oss"):
            payload["reasoning_effort"] = "low"
        if want_json:
            payload["response_format"] = {"type": "json_object"}
        url = f"{self.base_url}/chat/completions"
        try:
            raw = await self._post_json(url, self._headers(), payload, timeout_s)
        except LLMUnavailable as exc:
            # Some specialized/reasoning models on Groq reject response_format or reasoning_effort
            if "HTTP 400" in str(exc) and ("response_format" in payload or "reasoning_effort" in payload):
                payload.pop("response_format", None)
                payload.pop("reasoning_effort", None)
                raw = await self._post_json(url, self._headers(), payload, timeout_s)
            else:
                raise
        try:
            data = json.loads(raw)
        except ValueError as exc:
            raise LLMUnavailable(f"groq: unparseable response: {exc}") from exc
        choices = data.get("choices") or []
        if not choices:
            raise LLMUnavailable("groq: empty choices")
        content = (choices[0].get("message") or {}).get("content")
        if not isinstance(content, str) or not content.strip():
            raise LLMUnavailable("groq: empty response")
        return content

    async def list_models(self, timeout_s: float = 4.0) -> list[dict[str, Any]]:
        """Fetch live models from Groq API, enriched with catalog labels."""
        raw = await self._get_json(f"{self.base_url}/models", self._headers(), timeout_s)
        try:
            data = json.loads(raw)
        except ValueError as exc:
            raise LLMUnavailable(f"groq: invalid models response: {exc}") from exc
        catalog_by_id = {m["id"]: m for m in GROQ_MODELS}
        items: list[dict[str, Any]] = []
        for entry in data.get("data", []):
            mid = entry.get("id")
            if not isinstance(mid, str) or not mid:
                continue
            # Filter out non-chat audio/whisper/guard models unless curated
            low = mid.lower()
            if any(skip in low for skip in ("whisper", "tts", "playai", "safeguard", "prompt-guard")):
                continue
            cat = catalog_by_id.get(mid)
            items.append({
                "id": mid,
                "label": cat["label"] if cat else mid,
                "family": cat["family"] if cat else (entry.get("owned_by") or "groq"),
                "context_window": entry.get("context_window") or (cat["context_window"] if cat else None),
                "speed": cat["speed"] if cat else "groq",
            })
        items.sort(key=lambda m: (0 if m["id"] == DEFAULT_GROQ_MODEL else 1, m["id"]))
        return items


class GeminiProvider(_BaseHTTPProvider):
    """Google Generative Language API (gemini). httpx only, no heavy SDK."""

    def __init__(self, model: str | None = None, api_key: str | None = None) -> None:
        super().__init__("gemini", model, api_key)
        self.api_key = api_key or ""
        self.model = model or "gemini-1.5-flash"

    def _url(self) -> str:
        return (
            f"https://generativelanguage.googleapis.com/v1beta/models/{self.model}"
            f":generateContent?key={self.api_key}"
        )

    async def complete_json(self, system, user, schema, timeout_s):  # type: ignore[override]
        text = await self._complete_text_raw(system, user, timeout_s, want_json=True)
        try:
            value = _extract_json(text)
        except (LLMUnavailable, ValueError) as exc:
            log.info("llm provider=gemini complete_json ok=false reason=parse %s", exc)
            raise LLMUnavailable(f"gemini: invalid JSON: {exc}") from exc
        # Validate against schema (best-effort; jsonschema optional)
        try:
            import jsonschema  # type: ignore

            jsonschema.validate(value, schema)
        except ImportError:
            pass
        except Exception as exc:  # schema mismatch
            log.info("llm provider=gemini complete_json ok=false reason=schema %s", exc)
            raise LLMUnavailable(f"gemini: schema mismatch: {exc}") from exc
        return value

    async def complete_text(self, system, user, timeout_s):  # type: ignore[override]
        return await self._complete_text_raw(system, user, timeout_s, want_json=False)

    async def _complete_text_raw(self, system, user, timeout_s, want_json):
        contents = []
        if system:
            contents.append({"role": "user", "parts": [{"text": system}]})
        contents.append({"role": "user", "parts": [{"text": user}]})
        payload: dict[str, Any] = {
            "contents": contents,
            "generationConfig": {
                "temperature": 0.2,
                "maxOutputTokens": 800,
            },
        }
        if want_json:
            payload["generationConfig"]["responseMimeType"] = "application/json"
        url = self._url()
        # Never log the URL (it embeds the API key).
        raw = await self._post_json(url, {}, payload, timeout_s)
        try:
            data = json.loads(raw)
        except ValueError as exc:
            raise LLMUnavailable(f"gemini: unparseable response: {exc}") from exc
        parts = (
            data.get("candidates", [{}])[0]
            .get("content", {})
            .get("parts", [])
        )
        texts = [p.get("text", "") for p in parts if p.get("text")]
        if not texts:
            raise LLMUnavailable("gemini: empty response")
        return "".join(texts)


class AnthropicProvider(_BaseHTTPProvider):
    """Anthropic Messages API. httpx only, no heavy SDK."""

    def __init__(self, model: str | None = None, api_key: str | None = None) -> None:
        super().__init__("anthropic", model, api_key)
        self.api_key = api_key or ""
        self.model = model or "claude-3-haiku-20240307"

    async def complete_json(self, system, user, schema, timeout_s):  # type: ignore[override]
        text = await self._complete_text_raw(system, user, timeout_s, want_json=True)
        try:
            value = _extract_json(text)
        except (LLMUnavailable, ValueError) as exc:
            log.info("llm provider=anthropic complete_json ok=false reason=parse %s", exc)
            raise LLMUnavailable(f"anthropic: invalid JSON: {exc}") from exc
        try:
            import jsonschema  # type: ignore

            jsonschema.validate(value, schema)
        except ImportError:
            pass
        except Exception as exc:
            log.info("llm provider=anthropic complete_json ok=false reason=schema %s", exc)
            raise LLMUnavailable(f"anthropic: schema mismatch: {exc}") from exc
        return value

    async def complete_text(self, system, user, timeout_s):  # type: ignore[override]
        return await self._complete_text_raw(system, user, timeout_s, want_json=False)

    async def _complete_text_raw(self, system, user, timeout_s, want_json):
        system_block = system if system else "You are a helpful assistant."
        payload: dict[str, Any] = {
            "model": self.model,
            "max_tokens": 800,
            "system": system_block,
            "messages": [{"role": "user", "content": user}],
            "temperature": 0.2,
        }
        if want_json:
            payload["system"] = (
                system_block
                + "\n\nReturn ONLY a single JSON object. No markdown fences, no prose."
            )
        headers = {
            "x-api-key": self.api_key,
            "anthropic-version": "2023-06-01",
            "content-type": "application/json",
        }
        url = "https://api.anthropic.com/v1/messages"
        raw = await self._post_json(url, headers, payload, timeout_s)
        try:
            data = json.loads(raw)
        except ValueError as exc:
            raise LLMUnavailable(f"anthropic: unparseable response: {exc}") from exc
        content = data.get("content", [])
        texts = [c.get("text", "") for c in content if c.get("type") == "text"]
        if not texts:
            raise LLMUnavailable("anthropic: empty response")
        return "".join(texts)


def _mono() -> float:
    import time

    return time.perf_counter()
