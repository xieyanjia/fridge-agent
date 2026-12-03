"""Bounded, persistent storage for successful public TheMealDB responses.

Household inventory is never stored here. API keys are represented only by a
SHA-256 namespace in the cache key. Failed responses never replace good data.
All I/O is best effort: a cache failure must not break a successful API call.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import sqlite3
import time
from contextlib import closing
from pathlib import Path


MAX_STALE = 30 * 24 * 60 * 60
LIMITS = {"search": 64, "detail": 256}
ROOT = Path(__file__).resolve().parent


def now() -> float:
    """Epoch clock, kept explicit so expiry behavior can be tested offline."""
    return time.time()


def cache_path() -> Path:
    return Path(os.getenv("PANTRY_RECIPE_CACHE") or ROOT / "instance" / "themealdb-cache.sqlite3").expanduser().resolve()


def cache_key(kind: str, params: dict) -> str:
    namespace = hashlib.sha256(os.getenv("THEMEALDB_KEY", "1").encode()).hexdigest()
    canonical = json.dumps({"provider": "themealdb", "namespace": namespace, "kind": kind,
                            "params": params}, ensure_ascii=False, sort_keys=True,
                           separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _successful(kind: str, payload: object) -> bool:
    if not isinstance(payload, dict) or payload.get("live") is not True or payload.get("cached") is True:
        return False
    if payload.get("source") != "TheMealDB" or not isinstance(payload.get("retrieved"), str):
        return False
    if kind == "search":
        return isinstance(payload.get("results"), list) and bool(payload["results"]) and all(
            isinstance(row, dict) and row.get("id") and row.get("name") for row in payload["results"])
    if kind == "detail":
        return bool(payload.get("name")) and isinstance(payload.get("ingredients"), list) and isinstance(payload.get("steps"), list)
    return False


def read(kind: str, params: dict, *, at: float | None = None) -> dict | None:
    if kind not in LIMITS:
        return None
    try:
        path = cache_path()
        if not path.is_file():
            return None
        with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=0.3)) as connection:
            row = connection.execute("SELECT payload,stored_at FROM entries WHERE kind=? AND cache_key=?",
                                     (kind, cache_key(kind, params))).fetchone()
        if not row:
            return None
        stamp = float(row[1])
        age = (now() if at is None else at) - stamp
        if not math.isfinite(stamp) or age < -300 or age > MAX_STALE:
            return None
        payload = json.loads(row[0])
        if not _successful(kind, payload):
            return None
        return {"payload": payload, "stored_at": stamp}
    except (OSError, sqlite3.Error, ValueError, TypeError, OverflowError):
        return None


def write(kind: str, params: dict, payload: dict, *, at: float | None = None) -> bool:
    if not _successful(kind, payload):
        return False
    try:
        stamp = now() if at is None else float(at)
        if not math.isfinite(stamp):
            return False
        serialized = json.dumps(payload, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
        if len(serialized.encode("utf-8")) > 600_000:
            return False
        path = cache_path()
        path.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(path, timeout=0.5)) as connection, connection:
            connection.execute("CREATE TABLE IF NOT EXISTS entries ("
                               "kind TEXT NOT NULL,cache_key TEXT NOT NULL,payload TEXT NOT NULL,"
                               "stored_at REAL NOT NULL,PRIMARY KEY(kind,cache_key))")
            connection.execute("CREATE INDEX IF NOT EXISTS entries_age ON entries(kind,stored_at)")
            connection.execute("INSERT INTO entries(kind,cache_key,payload,stored_at) VALUES(?,?,?,?) "
                               "ON CONFLICT(kind,cache_key) DO UPDATE SET "
                               "payload=excluded.payload,stored_at=excluded.stored_at",
                               (kind, cache_key(kind, params), serialized, stamp))
            connection.execute("DELETE FROM entries WHERE stored_at < ?", (stamp - MAX_STALE,))
            connection.execute("DELETE FROM entries WHERE kind=? AND cache_key IN ("
                               "SELECT cache_key FROM entries WHERE kind=? ORDER BY stored_at DESC,rowid DESC "
                               "LIMIT -1 OFFSET ?)", (kind, kind, LIMITS[kind]))
        return True
    except (OSError, sqlite3.Error, ValueError, TypeError, OverflowError):
        return False
