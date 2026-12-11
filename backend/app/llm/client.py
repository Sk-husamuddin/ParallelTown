"""LLM client: factory + retry/timeout logic around a provider.

Selects the provider from environment:
    AEGIS_LLM_PROVIDER  (none | mock | groq | gemini | anthropic; default "none")
    AEGIS_LLM_MODEL     (or GROQ_MODEL / AEGIS_GROQ_MODEL)
    AEGIS_LLM_API_KEY   (or provider-specific: GROQ_API_KEY, AEGIS_GROQ_API_KEY,
                         AEGIS_GEMINI_API_KEY, AEGIS_ANTHROPIC_API_KEY)

Hard timeout (default 4 s), one retry at most, then raises LLMUnavailable.
Callers catch it and fall back to deterministic code.
"""

from __future__ import annotations

import asyncio
import concurrent.futures
import logging
import os
from pathlib import Path
import sys
import threading
from typing import Any

from app.llm.interface import (
    LLMProvider,
    LLMUnavailable,
    clear_llm_runtime_error,
    get_llm_runtime_error,
)
from app.llm.providers import (
    AnthropicProvider,
    DEFAULT_GROQ_MODEL,
    GROQ_MODELS,
    GeminiProvider,
    GroqProvider,
    MockProvider,
    NoneProvider,
)

log = logging.getLogger("aegis.llm")

DEFAULT_TIMEOUT_S = 4.0
MAX_RETRIES = 1  # one retry at most, per the task spec
SUPPORTED_PROVIDERS = ("none", "mock", "groq", "gemini", "anthropic")

_CONFIG_LOCK = threading.Lock()
_CONFIG_VERSION = 0
_ENV_LOADED = False


def load_backend_dotenv() -> None:
    """Load backend/.env via os.environ.setdefault (skipped under pytest)."""
    global _ENV_LOADED
    if _ENV_LOADED or "PYTEST_CURRENT_TEST" in os.environ or "pytest" in sys.modules:
        return
    _ENV_LOADED = True
    env_path = Path(__file__).resolve().parents[2] / ".env"
    if not env_path.is_file():
        return
    try:
        for raw_line in env_path.read_text(encoding="utf-8").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, val = line.split("=", 1)
            k = key.strip()
            v = val.strip().strip('"').strip("'")
            if k:
                os.environ.setdefault(k, v)
    except Exception:
        pass


def _resolve_api_key(provider: str) -> str | None:
    api_key = os.environ.get("AEGIS_LLM_API_KEY")
    if provider == "groq":
        return api_key or os.environ.get("AEGIS_GROQ_API_KEY") or os.environ.get("GROQ_API_KEY")
    if provider == "gemini":
        return api_key or os.environ.get("AEGIS_GEMINI_API_KEY")
    if provider == "anthropic":
        return api_key or os.environ.get("AEGIS_ANTHROPIC_API_KEY")
    return api_key


def _resolve_model(provider: str) -> str | None:
    model = os.environ.get("AEGIS_LLM_MODEL")
    if model:
        return model
    if provider == "groq":
        return os.environ.get("AEGIS_GROQ_MODEL") or os.environ.get("GROQ_MODEL") or DEFAULT_GROQ_MODEL
    if provider == "gemini":
        return "gemini-1.5-flash"
    if provider == "anthropic":
        return "claude-3-haiku-20240307"
    return None


def build_provider() -> LLMProvider:
    """Build a provider from environment variables.

    Unknown or misconfigured providers fall back to "none" so the offline
    demo never crashes. Missing API key for groq/gemini/anthropic -> "none".
    """
    load_backend_dotenv()
    provider = os.environ.get("AEGIS_LLM_PROVIDER", "none").lower().strip()
    model = _resolve_model(provider)

    if provider == "mock":
        log.info("llm provider=mock selected")
        return MockProvider()
    if provider == "none":
        log.info("llm provider=none selected (offline fallback)")
        return NoneProvider()
    if provider == "groq":
        key = _resolve_api_key("groq")
        if not key:
            log.info("llm provider=groq selected but no API key -> falling back to none")
            return NoneProvider()
        base_url = os.environ.get("AEGIS_GROQ_BASE_URL")
        log.info("llm provider=groq model=%s", model or DEFAULT_GROQ_MODEL)
        return GroqProvider(model=model, api_key=key, base_url=base_url)
    if provider == "gemini":
        key = _resolve_api_key("gemini")
        if not key:
            log.info("llm provider=gemini selected but no API key -> falling back to none")
            return NoneProvider()
        log.info("llm provider=gemini model=%s", model or "gemini-1.5-flash")
        return GeminiProvider(model=model, api_key=key)
    if provider == "anthropic":
        key = _resolve_api_key("anthropic")
        if not key:
            log.info("llm provider=anthropic selected but no API key -> falling back to none")
            return NoneProvider()
        log.info("llm provider=anthropic model=%s", model or "claude-3-haiku-20240307")
        return AnthropicProvider(model=model, api_key=key)

    log.warning("unknown AEGIS_LLM_PROVIDER %r; falling back to none", provider)
    return NoneProvider()


def get_llm_status() -> dict[str, Any]:
    """Return non-secret runtime status of configured LLM provider and models."""
    load_backend_dotenv()
    configured_provider = os.environ.get("AEGIS_LLM_PROVIDER", "none").lower().strip() or "none"
    built = build_provider()
    key_configured = bool(_resolve_api_key(configured_provider)) if configured_provider in (
        "groq", "gemini", "anthropic"
    ) else configured_provider == "mock"
    ok = not isinstance(built, NoneProvider)
    model = getattr(built, "model", None) or _resolve_model(configured_provider)
    err_state = get_llm_runtime_error()
    return {
        "provider": configured_provider,
        "ok": ok,
        "model": model,
        "key_configured": key_configured,
        "rate_limited": bool(err_state["rate_limited"]),
        "error_code": err_state["error_code"],
        "error_message": err_state["error_message"],
        "available_models": list(GROQ_MODELS) if configured_provider == "groq" else [],
    }


def configure_llm(
    provider: str | None = None,
    model: str | None = None,
    api_key: str | None = None,
) -> dict[str, Any]:
    """Update LLM provider/model/key in process env and refresh active clients."""
    global _CONFIG_VERSION
    with _CONFIG_LOCK:
        if provider is not None:
            norm = provider.lower().strip()
            if norm not in SUPPORTED_PROVIDERS:
                raise ValueError(f"Unsupported LLM provider: {provider!r}")
            os.environ["AEGIS_LLM_PROVIDER"] = norm
        eff_provider = os.environ.get("AEGIS_LLM_PROVIDER", "none").lower().strip()
        if model is not None:
            clean_model = model.strip()
            if clean_model:
                os.environ["AEGIS_LLM_MODEL"] = clean_model
                if eff_provider == "groq":
                    os.environ["GROQ_MODEL"] = clean_model
            else:
                os.environ.pop("AEGIS_LLM_MODEL", None)
        if api_key is not None and api_key.strip():
            clean_key = api_key.strip()
            os.environ["AEGIS_LLM_API_KEY"] = clean_key
            if eff_provider == "groq":
                os.environ["GROQ_API_KEY"] = clean_key
        _CONFIG_VERSION += 1
    clear_llm_runtime_error()
    return get_llm_status()


class LLMClient:
    """Wrap a provider with retry/timeout logic and sync convenience methods.

    complete_json / complete_text raise LLMUnavailable on any failure so
    callers fall back to deterministic code.
    """

    def __init__(
        self,
        provider: LLMProvider | None = None,
        timeout_s: float = DEFAULT_TIMEOUT_S,
        max_retries: int = MAX_RETRIES,
    ) -> None:
        self._explicit_provider = provider
        self._cached_provider: LLMProvider | None = provider
        self._cached_version: int = _CONFIG_VERSION
        self.timeout_s = float(timeout_s)
        self.max_retries = int(max_retries)

    @property
    def provider(self) -> LLMProvider:
        if self._explicit_provider is not None:
            return self._explicit_provider
        if self._cached_provider is None or self._cached_version != _CONFIG_VERSION:
            self._cached_provider = build_provider()
            self._cached_version = _CONFIG_VERSION
        return self._cached_provider

    @provider.setter
    def provider(self, value: LLMProvider) -> None:
        self._explicit_provider = value
        self._cached_provider = value

    # ------------------------------------------------------------------
    # Async entry points
    # ------------------------------------------------------------------
    async def complete_json(
        self, system: str, user: str, schema: dict[str, Any], timeout_s: float | None = None
    ) -> dict[str, Any]:
        eff_timeout = timeout_s or self.timeout_s
        return await self._retry(
            self.provider.complete_json,
            system,
            user,
            schema,
            eff_timeout,
            wait_timeout=eff_timeout,
        )

    async def complete_text(
        self, system: str, user: str, timeout_s: float | None = None
    ) -> str:
        eff_timeout = timeout_s or self.timeout_s
        return await self._retry(
            self.provider.complete_text,
            system,
            user,
            eff_timeout,
            wait_timeout=eff_timeout,
        )

    async def _retry(self, fn, *args, wait_timeout: float) -> Any:
        last_err: Exception | None = None
        for attempt in range(self.max_retries + 1):  # first try + one retry
            try:
                return await asyncio.wait_for(fn(*args), timeout=wait_timeout)
            except asyncio.CancelledError:
                raise
            except LLMUnavailable as exc:
                last_err = exc
                if attempt < self.max_retries:
                    log.info("llm attempt=%d/%d failed, retrying", attempt + 1, self.max_retries + 1)
                    continue
                raise
            except Exception as exc:  # unexpected: treat as unavailable
                last_err = exc
                if attempt < self.max_retries:
                    log.info("llm attempt=%d/%d failed, retrying", attempt + 1, self.max_retries + 1)
                    continue
                raise LLMUnavailable(str(exc)) from exc
        assert last_err is not None
        raise last_err

    # ------------------------------------------------------------------
    # Sync wrappers (safe whether or not an event loop is already running)
    # ------------------------------------------------------------------
    @staticmethod
    def _run_sync(coro_factory) -> Any:
        try:
            asyncio.get_running_loop()
            in_running_loop = True
        except RuntimeError:
            in_running_loop = False

        if not in_running_loop:
            return asyncio.run(coro_factory())

        with concurrent.futures.ThreadPoolExecutor(max_workers=1) as pool:
            return pool.submit(lambda: asyncio.run(coro_factory())).result()

    def complete_json_sync(
        self, system: str, user: str, schema: dict[str, Any], timeout_s: float | None = None
    ) -> dict[str, Any]:
        return self._run_sync(
            lambda: self.complete_json(system, user, schema, timeout_s or self.timeout_s)
        )

    def complete_text_sync(
        self, system: str, user: str, timeout_s: float | None = None
    ) -> str:
        return self._run_sync(
            lambda: self.complete_text(system, user, timeout_s or self.timeout_s)
        )
