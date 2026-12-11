"""LLM provider interface and shared exception.

The LLM never touches the engine, guardrail, ranking or veto. It only parses
/event text and writes narrative text. Deterministic code always decides.
"""

from __future__ import annotations

import threading
from typing import Any


_STATUS_LOCK = threading.Lock()
_RUNTIME_ERROR_STATE: dict[str, Any] = {
    "rate_limited": False,
    "error_code": None,
    "error_message": None,
}


def is_rate_limit_error(status_code: int | None = None, text: str = "") -> bool:
    """Return True when HTTP status or body indicates a daily quota or rate limit (429 / 499)."""
    if status_code in (429, 499):
        return True
    low = (text or "").lower()
    return any(
        tok in low
        for tok in (
            "http 429",
            "http 499",
            "rate_limit",
            "rate limit",
            "tokens per day",
            "requests per day",
            "daily limit",
            "quota",
            "too many requests",
        )
    )


def record_llm_runtime_error(status_code: int | None = None, detail: str = "") -> None:
    """Record rate-limit/quota exhaustion so UI health/status endpoints can alert the user."""
    if not is_rate_limit_error(status_code, detail):
        return
    code = status_code or (499 if "499" in (detail or "") else 429)
    with _STATUS_LOCK:
        _RUNTIME_ERROR_STATE["rate_limited"] = True
        _RUNTIME_ERROR_STATE["error_code"] = code
        _RUNTIME_ERROR_STATE["error_message"] = (
            f"LLM rate limit reached (HTTP {code}): today's API quota/limit has been used. "
            "Please change your API key in Developer -> Groq & AI Model Integrations."
        )


def clear_llm_runtime_error() -> None:
    """Clear recorded rate-limit state after a successful call or API config update."""
    with _STATUS_LOCK:
        _RUNTIME_ERROR_STATE["rate_limited"] = False
        _RUNTIME_ERROR_STATE["error_code"] = None
        _RUNTIME_ERROR_STATE["error_message"] = None


def get_llm_runtime_error() -> dict[str, Any]:
    with _STATUS_LOCK:
        return dict(_RUNTIME_ERROR_STATE)


class LLMUnavailable(Exception):
    """Raised when the LLM cannot produce a usable result
    (timeout, network error, invalid output, provider misconfigured).

    Callers catch this and fall back to deterministic code. It is never
    allowed to propagate as a 500 / stack trace.
    """


class LLMProvider:
    """Pluggable LLM provider. Subclass per provider (none, mock, gemini, anthropic)."""

    async def complete_json(
        self, system: str, user: str, schema: dict[str, Any], timeout_s: float
    ) -> dict[str, Any]:
        """Return JSON parsed from the model and validated against `schema`.

        Raises LLMUnavailable on any failure (timeout, invalid JSON,
        schema mismatch, network error).
        """
        raise NotImplementedError

    async def complete_text(
        self, system: str, user: str, timeout_s: float
    ) -> str:
        """Return plain narrative text from the model.

        Raises LLMUnavailable on any failure.
        """
        raise NotImplementedError
