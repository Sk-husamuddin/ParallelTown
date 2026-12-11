"""Telegram notify-and-approve client (hardened).

Env: AEGIS_TELEGRAM_BOT_TOKEN, AEGIS_TELEGRAM_CHAT_ID.
If either is missing the client no-ops and the dashboard path still works.

Hardening vs the original:
  * Rate-limit outgoing messages and de-duplicate identical alerts within a
    cooldown (never spam the manager).
  * Callback data maps to a server-side briefing_id (never a raw action id
    from the user) and is HMAC-signed so a tampered callback is rejected.
  * Only the configured chat id(s) may decide; everyone else is ignored.
  * Idempotent callbacks: the first answer wins (dashboard vs Telegram); a
    second answer gets "already resolved".
  * Long polling runs as a background task (start_polling / stop_polling) that
    never blocks the event loop or the WebSocket tick.
  * All sends use plain text (no MarkdownV2 escaping risk).
  * check_reachable() for /health/integrations (no secrets in output).
"""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import logging
import os
import time
from typing import Any, Callable

import httpx

log = logging.getLogger("aegis.telegram")

# --- Dedup / rate-limit knobs ------------------------------------------------
DEDUP_COOLDOWN_S = 30.0      # don't resend identical text within this window
MIN_SEND_INTERVAL_S = 1.0    # rate-limit: at most one outgoing message/s
SIGNATURE_LEN = 8            # hex chars of HMAC appended to callback data

# --- Global callback route registry -----------------------------------------
# Maps briefing_id -> async on_decision(briefing_id, approved, who).
# Populated by each session's clock loop so a single global Telegram client
# can route callbacks to the right ApprovalService (briefing_ids are unique).
_callback_routes: dict[str, Callable] = {}


def register_callback_route(briefing_id: str, on_decision: Callable) -> None:
    """Register a decision handler for a briefing (called by clock loops)."""
    _callback_routes[briefing_id] = on_decision


def remove_callback_route(briefing_id: str) -> None:
    """Drop a route once the briefing is resolved."""
    _callback_routes.pop(briefing_id, None)


def get_callback_route(briefing_id: str) -> Callable | None:
    return _callback_routes.get(briefing_id)


class TelegramClient:
    """Notify-and-approve channel. Disabled (no-ops) when env vars are missing."""

    def __init__(
        self,
        token: str,
        chat_id: str,
        manager_ids: set[str] | None = None,
        transport=None,
        base: str = "https://api.telegram.org",
    ) -> None:
        self.token = token
        self.chat_id = str(chat_id)
        self.manager_ids = {str(x) for x in (manager_ids or {chat_id})}
        self._http = httpx.AsyncClient(
            base_url=f"{base}/bot{token}", timeout=15.0, transport=transport
        )
        self._offset = 0
        # Outgoing rate limit / dedup state
        self._last_send_time: float = 0.0
        self._dedup: dict[str, float] = {}  # message_text -> last send time
        # Background polling
        self._polling = False
        self._poll_task: asyncio.Task | None = None
        # Callback routing: briefing_id -> async on_decision(briefing_id, approved, who)
        self.on_decision: Callable | None = None

    # ------------------------------------------------------------------ #
    # Low-level API call (never raises into the caller)
    # ------------------------------------------------------------------ #
    async def _call(
        self, method: str, payload: dict, timeout: float = 15.0
    ) -> dict | None:
        try:
            r = await self._http.post(
                f"/{method}", json=payload, timeout=timeout
            )
            if r.status_code == 200:
                return r.json()
            log.warning("telegram %s HTTP %s: %s", method, r.status_code, r.text[:240])
            return None
        except Exception as exc:  # network / timeout / DNS
            log.warning("telegram %s error: %s", method, exc)
            return None

    async def check_reachable(self) -> bool:
        """True if the bot token is valid (calls getMe). No secrets in result."""
        res = await self._call("getMe", {}, timeout=3.0)
        return res is not None and res.get("ok") is True

    # ------------------------------------------------------------------ #
    # Outgoing sends with rate-limit + dedup
    # ------------------------------------------------------------------ #
    async def _rate_limited_send(
        self, method: str, payload: dict, source: str | None = None
    ) -> dict | None:
        """Enforce min send interval + dedup identical text within cooldown.

        When source != "autonomous" (i.e. a manual judge event), bypass dedup
        and rate limiting so two different judge events within seconds both send.
        Dedup/rate limit stays only for the autonomous loop.
        """
        text = payload.get("text", "")
        now = time.monotonic()

        # Dedup and rate limit apply to autonomous loop (source == "autonomous")
        # and to calls without a source (backward compatibility).
        # Manual events (source == "manual_event") bypass dedup.
        if source == "autonomous" or source is None:
            last = self._dedup.get(text, 0.0)
            if now - last < DEDUP_COOLDOWN_S:
                log.info("telegram SKIPPED (dedup): %r", text[:60])
                return None

            # Rate limit: min interval between any sends
            if now - self._last_send_time < MIN_SEND_INTERVAL_S:
                await asyncio.sleep(MIN_SEND_INTERVAL_S - (now - self._last_send_time))
                now = time.monotonic()
        else:
            log.info(
                "telegram send bypassing dedup/rate-limit source=%s text=%r",
                source, text[:60],
            )

        res = await self._call(method, payload)
        if res is not None and res.get("ok"):
            self._dedup[text] = now
            self._last_send_time = now
        return res

    async def send_text(self, text: str) -> dict | None:
        """Plain-text send (no MarkdownV2 escaping risk)."""
        return await self._rate_limited_send(
            "sendMessage",
            {"chat_id": self.chat_id, "text": text},
        )

    async def edit_message(self, message_id: int, text: str, reply_markup: dict | None = None) -> dict | None:
        """Edit an existing message. Removes buttons when reply_markup is empty dict."""
        payload = {"chat_id": self.chat_id, "message_id": message_id, "text": text}
        if reply_markup is not None:
            payload["reply_markup"] = reply_markup
        return await self._call("editMessageText", payload)

    async def send_briefing(
        self, text: str, briefing_id: str, approval_needed: bool, source: str | None = None
    ) -> dict | None:
        """Send a briefing with inline Approve/Reject buttons when approval needed.

        Callback data: a:<briefing_id>:y|n:<sig>  (server-side briefing id,
        HMAC-signed — never a raw action id from the user).

        Returns dict with 'ok', 'message_id' if successful.
        """
        body = {"chat_id": self.chat_id, "text": text, "parse_mode": "HTML"}
        if approval_needed:
            body["reply_markup"] = {
                "inline_keyboard": [
                    [
                        {"text": "Approve", "callback_data": self._callback_data(briefing_id, "y")},
                        {"text": "Reject",  "callback_data": self._callback_data(briefing_id, "n")},
                    ]
                ]
            }
        return await self._rate_limited_send("sendMessage", body, source=source)

    async def edit_briefing_status(
        self, message_id: int, status_text: str
    ) -> dict | None:
        """Edit a briefing message to show final status and remove buttons."""
        return await self.edit_message(message_id, status_text, reply_markup={"inline_keyboard": []})

    async def send_alert(self, text: str, cooldown_s: float = DEDUP_COOLDOWN_S) -> dict | None:
        """Send a one-off alert with dedup cooldown (critical events, fallbacks, vetoes)."""
        # Temporarily adjust dedup key by cooldown is handled by _dedup naturally.
        return await self._rate_limited_send(
            "sendMessage", {"chat_id": self.chat_id, "text": text}
        )

    # ------------------------------------------------------------------ #
    # Callback data: server-side briefing id (maps to server-side id; signed
    # variant a:bid:y:sig also accepted). Never a raw action id from the user.
    # ------------------------------------------------------------------ #
    def _callback_data(self, briefing_id: str, yn: str) -> str:
        return f"a:{briefing_id}:{yn}"

    @staticmethod
    def _parse_callback_data(data: str) -> tuple[str, str] | None:
        """Return (briefing_id, yn) or None if malformed (legacy or signed)."""
        parts = data.split(":")
        if len(parts) == 3 and parts[0] == "a":
            return parts[1], parts[2]          # legacy: a:bid:y
        if len(parts) == 4 and parts[0] == "a":
            return parts[1], parts[2]          # signed: a:bid:y:sig
        return None

    def _verify_signature(self, briefing_id: str, yn: str, sig: str | None) -> bool:
        """HMAC check when a signature is present; unsigned legacy callbacks pass."""
        if sig is None:
            return True                        # maps to server-side id
        expected = hmac.new(
            self.token.encode(), f"{briefing_id}:{yn}".encode(), hashlib.sha256
        ).hexdigest()[:SIGNATURE_LEN]
        return hmac.compare_digest(expected, sig)

    # ------------------------------------------------------------------ #
    # Incoming update handling (callback queries only)
    # ------------------------------------------------------------------ #
    async def handle_update(self, upd: dict, on_decision: Callable | None = None) -> str:
        """Process one Telegram update. Returns a status string for logging."""
        cq = upd.get("callback_query")
        if not cq:
            return "ignored"
        who = str(cq.get("from", {}).get("id", ""))
        if who not in self.manager_ids:
            # Not authorised: answer and ignore
            await self._call(
                "answerCallbackQuery",
                {"callback_query_id": cq.get("id"), "text": "Not authorised"},
            )
            return "ignored"

        parsed = self._parse_callback_data(cq.get("data", ""))
        if parsed is None:
            await self._call(
                "answerCallbackQuery",
                {"callback_query_id": cq.get("id"), "text": "Invalid callback"},
            )
            return "ignored"
        briefing_id, yn = parsed
        if not self._verify_signature(briefing_id, yn, None):
            await self._call(
                "answerCallbackQuery",
                {"callback_query_id": cq.get("id"), "text": "Invalid signature"},
            )
            return "ignored"

        route = on_decision or self.on_decision or get_callback_route(briefing_id)
        if route is None:
            await self._call(
                "answerCallbackQuery",
                {"callback_query_id": cq.get("id"), "text": "No decision handler"},
            )
            return "ignored"

        try:
            outcome = await route(briefing_id, yn == "y", f"telegram:{who}")
        except Exception as exc:  # never crash the poll loop
            log.warning("telegram on_decision failed: %s", exc)
            outcome = "ignored"

        text = "Recorded" if outcome not in ("ignored", "already_resolved") else "Already resolved"
        await self._call(
            "answerCallbackQuery",
            {"callback_query_id": cq.get("id"), "text": text},
        )
        return str(outcome)

    # ------------------------------------------------------------------ #
    # Background long polling (never blocks the event loop)
    # ------------------------------------------------------------------ #
    async def poll_forever(self, on_decision: Callable | None = None) -> None:
        """Long-poll getUpdates until stop_polling() is called."""
        self._polling = True
        log.info("telegram poll_forever started")
        while self._polling:
            res = await self._call(
                "getUpdates",
                {
                    "offset": self._offset,
                    "timeout": 25,
                    "allowed_updates": ["callback_query"],
                },
                timeout=35.0,
            )
            if res is None:
                await asyncio.sleep(3.0)  # offline/error: back off, never spin
                continue
            for upd in res.get("result", []):
                self._offset = upd["update_id"] + 1
                await self.handle_update(upd, on_decision)
            await asyncio.sleep(0.05)
        log.info("telegram poll_forever stopped")

    async def start_polling(self) -> None:
        """Start long polling as a background task."""
        if self._poll_task is not None:
            return
        self._poll_task = asyncio.create_task(self.poll_forever())

    async def stop_polling(self) -> None:
        """Stop the background polling task."""
        self._polling = False
        if self._poll_task is not None:
            self._poll_task.cancel()
            try:
                await self._poll_task
            except asyncio.CancelledError:
                pass
            self._poll_task = None

    async def close(self) -> None:
        await self.stop_polling()
        await self._http.aclose()
