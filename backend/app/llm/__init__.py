"""LLM provider layer for the ParallelTown backend.

Public interface:
    complete_json(system, user, schema, timeout_s) -> dict
    complete_text(system, user, timeout_s) -> str

Providers are selected by AEGIS_LLM_PROVIDER (default "none"):
    - "none"      : default offline fallback, always raises LLMUnavailable
    - "mock"      : canned responses for tests (offline)
    - "groq"      : httpx call to Groq OpenAI-compatible API
    - "gemini"    : httpx call to Google Generative Language API
    - "anthropic" : httpx call to Anthropic Messages API

The LLM never touches the engine, guardrail, ranking or veto. It only parses
/event text and writes narrative text. Deterministic code always decides.
Missing config = clean fallback (LLMUnavailable), never a crash.
"""

from app.llm.client import (
    LLMClient,
    configure_llm,
    get_llm_status,
    load_backend_dotenv,
)
from app.llm.interface import LLMProvider, LLMUnavailable
from app.llm.providers import GROQ_MODELS, GroqProvider

__all__ = [
    "LLMClient",
    "LLMProvider",
    "LLMUnavailable",
    "GroqProvider",
    "GROQ_MODELS",
    "configure_llm",
    "get_llm_status",
    "load_backend_dotenv",
]
