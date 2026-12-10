"""Deterministic hashing utilities for the replay store.

Floats are rounded before hashing so tiny float noise never changes the hash.
Determinism rules:
  - one random.Random(seed) per request (never global RNG)
  - no set iteration order in outputs
  - no timestamps or compute_ms inside the hashed payload
  - no dict built from set
"""

import hashlib
import json
from typing import Any


def round_floats(o: Any, nd: int = 6) -> Any:
    """Recursively round all floats in o to nd decimal places."""
    if isinstance(o, float):
        return round(o, nd)
    if isinstance(o, dict):
        return {k: round_floats(v, nd) for k, v in o.items()}
    if isinstance(o, list):
        return [round_floats(v, nd) for v in o]
    return o


def canonical(o: Any) -> str:
    """Canonical JSON string for hashing.

    sort_keys=True ensures key order doesn't matter.
    ensure_ascii=True ensures non-ASCII is escaped.
    allow_nan=False rejects NaN/Infinity.
    """
    return json.dumps(
        round_floats(o),
        sort_keys=True,
        separators=(",", ":"),
        ensure_ascii=True,
        allow_nan=False,
    )


def sha256_hex(o: Any) -> str:
    """SHA-256 hex digest of the canonical JSON representation of o."""
    return hashlib.sha256(canonical(o).encode("utf-8")).hexdigest()
