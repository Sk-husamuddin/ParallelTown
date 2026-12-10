"""LLM provider interface and shared exception.

The LLM never touches the engine, guardrail, ranking or veto. It only parses
/event text and writes narrative text. Deterministic code always decides.
"""

from __future__ import annotations

from typing import Any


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
