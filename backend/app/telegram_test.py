"""CLI helper: send a Telegram test message to verify setup.

Usage (CMD):
    cd /d C:\aegisgrid-twin\backend
    set AEGIS_TELEGRAM_BOT_TOKEN=123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11
    set AEGIS_TELEGRAM_CHAT_ID=-1001234567890
    python -m app.telegram_test

With no credentials the client no-ops and prints a confirmation (offline demo
path still works).
"""

from __future__ import annotations

import asyncio
import os
import sys

from app.notify.telegram import TelegramClient


async def _main() -> int:
    token = os.environ.get("AEGIS_TELEGRAM_BOT_TOKEN", "").strip()
    chat_id = os.environ.get("AEGIS_TELEGRAM_CHAT_ID", "").strip()

    if not token or not chat_id:
        print("telegram_test: AEGIS_TELEGRAM_BOT_TOKEN / AEGIS_TELEGRAM_CHAT_ID")
        print("telegram_test: not set -> Telegram client no-ops (offline demo OK).")
        print("telegram_test: set them in CMD and re-run to send a real test message.")
        return 0

    client = TelegramClient(token, chat_id)
    try:
        ok = await client.check_reachable()
        if not ok:
            print("telegram_test: bot token not reachable (check credentials/network).")
            return 1
        res = await client.send_text(
            "ParallelTown: Telegram test message. Integration is working."
        )
        if res is not None and res.get("ok"):
            print("telegram_test: test message sent successfully.")
            return 0
        print("telegram_test: sendMessage returned non-ok; check credentials/network.")
        return 1
    finally:
        await client.close()


def main() -> None:
    raise SystemExit(asyncio.run(_main()))


if __name__ == "__main__":
    main()
