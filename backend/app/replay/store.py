"""Replay store and session management for the microgrid twin.

Sessions are keyed by session_id (from X-Session-Id header, default "default").
Each session holds an Engine instance and a dict of replay records.
"""

from typing import Any

from app.engine.sim import Engine

# --- Session store: session_id -> Engine ---
_SESSIONS: dict[str, Engine] = {}

# --- Replay store: replay_id -> replay record ---
_REPLAYS: dict[str, dict[str, Any]] = {}


def get_session(session_id: str = "default") -> Engine:
    """Get or create an Engine for the given session_id."""
    if session_id not in _SESSIONS:
        _SESSIONS[session_id] = Engine("baseline", {})
    return _SESSIONS[session_id]


def reset_session(session_id: str, scenario_id: str, params: dict[str, Any]) -> Engine:
    """Reset a session's engine to a fresh scenario block."""
    eng = Engine(scenario_id, params)
    _SESSIONS[session_id] = eng
    return eng


def store_replay(replay_id: str, record: dict[str, Any]) -> None:
    """Store a replay record."""
    _REPLAYS[replay_id] = record


def get_replay(replay_id: str) -> dict[str, Any] | None:
    """Retrieve a replay record."""
    return _REPLAYS.get(replay_id)


def list_sessions() -> list[str]:
    """List all active session IDs."""
    return list(_SESSIONS.keys())


def list_replays() -> list[str]:
    """List all stored replay IDs."""
    return list(_REPLAYS.keys())
