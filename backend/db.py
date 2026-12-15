"""Dauerhafte Daten des Backends in SQLite (Rollen, Einstellungen, Emojis, Push-Abos).

Früher lagen Rollen und Push-Abos nur im Arbeitsspeicher und gingen bei jedem Neustart verloren.
"""

from __future__ import annotations

import json
import os
import sqlite3
import threading
import time
from contextlib import contextmanager
from typing import Any, Iterator

ROLES = ("user", "moderator", "admin")
_ROLE_RANK = {r: i for i, r in enumerate(ROLES)}

_SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    user_id     TEXT PRIMARY KEY,
    role        TEXT NOT NULL DEFAULT 'user',
    ldap_role   TEXT,
    auth_method TEXT NOT NULL DEFAULT 'local',
    created_at  INTEGER NOT NULL,
    last_login  INTEGER
);
CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS emoji (
    id           TEXT PRIMARY KEY,
    shortcode    TEXT NOT NULL UNIQUE,
    filename     TEXT NOT NULL,
    content_type TEXT NOT NULL,
    animated     INTEGER NOT NULL DEFAULT 0,
    uploaded_by  TEXT,
    created_at   INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS push_subscriptions (
    pushkey     TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL,
    endpoint    TEXT NOT NULL,
    p256dh      TEXT NOT NULL,
    auth        TEXT NOT NULL,
    secret      TEXT NOT NULL,
    device_name TEXT,
    created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS push_by_user ON push_subscriptions(user_id);
-- „Nicht stören“: solange ein Eintrag besteht, stellt das Push-Gateway nichts zu
CREATE TABLE IF NOT EXISTS do_not_disturb (
    user_id TEXT PRIMARY KEY,
    since   INTEGER NOT NULL
);
-- Selbst gewählte Namensfarbe (Farbton 0–359); ohne Eintrag berechnet die Oberfläche eine aus der ID
CREATE TABLE IF NOT EXISTS user_colors (
    user_id TEXT PRIMARY KEY,
    hue     INTEGER NOT NULL
);
"""

DEFAULT_SETTINGS: dict[str, Any] = {
    "allow_room_creation": True,
    "deleted_display": "placeholder",  # "placeholder" | "hide"
    "page_size": 40,
}

_local = threading.local()
_path = ""


def init(data_dir: str) -> None:
    global _path
    os.makedirs(data_dir, exist_ok=True)
    _path = os.path.join(data_dir, "messenger.db")
    # executescript verwaltet die Transaktion selbst (CREATE … IF NOT EXISTS ist wiederholbar)
    _connection().executescript(_SCHEMA)


def _connection() -> sqlite3.Connection:
    con = getattr(_local, "con", None)
    if con is None or getattr(_local, "path", None) != _path:
        if con is not None:
            con.close()
        con = sqlite3.connect(_path, timeout=10, isolation_level=None, check_same_thread=False)
        con.row_factory = sqlite3.Row
        con.execute("PRAGMA journal_mode=WAL")
        con.execute("PRAGMA foreign_keys=ON")
        _local.con, _local.path = con, _path
    return con


@contextmanager
def transaction() -> Iterator[sqlite3.Connection]:
    con = _connection()
    con.execute("BEGIN IMMEDIATE")
    try:
        yield con
    except BaseException:
        con.execute("ROLLBACK")
        raise
    else:
        con.execute("COMMIT")


def query(sql: str, params: tuple = ()) -> list[sqlite3.Row]:
    return _connection().execute(sql, params).fetchall()


def query_one(sql: str, params: tuple = ()) -> sqlite3.Row | None:
    return _connection().execute(sql, params).fetchone()


# ── Rollen ────────────────────────────────────────────────────────
def effective_role(row: sqlite3.Row | dict | None) -> str:
    """Höhere der beiden Rollen: manuell vergeben oder aus AD-Gruppen abgeleitet."""
    if not row:
        return "user"
    roles = [row["role"] or "user", row["ldap_role"] or "user"]
    return max(roles, key=lambda r: _ROLE_RANK.get(r, 0))


def get_user(user_id: str) -> sqlite3.Row | None:
    return query_one("SELECT * FROM users WHERE user_id = ?", (user_id,))


def ensure_user(user_id: str, *, role: str = "user", auth_method: str = "local") -> sqlite3.Row:
    with transaction() as con:
        con.execute(
            "INSERT OR IGNORE INTO users (user_id, role, auth_method, created_at) VALUES (?, ?, ?, ?)",
            (user_id, role, auth_method, int(time.time())),
        )
    row = get_user(user_id)
    assert row is not None
    return row


def record_login(user_id: str, *, auth_method: str, ldap_role: str | None = None) -> None:
    with transaction() as con:
        con.execute(
            "INSERT OR IGNORE INTO users (user_id, role, auth_method, created_at) VALUES (?, 'user', ?, ?)",
            (user_id, auth_method, int(time.time())),
        )
        con.execute(
            "UPDATE users SET auth_method = ?, ldap_role = ?, last_login = ? WHERE user_id = ?",
            (auth_method, ldap_role, int(time.time()), user_id),
        )


def set_role(user_id: str, role: str) -> None:
    with transaction() as con:
        con.execute(
            "INSERT OR IGNORE INTO users (user_id, role, auth_method, created_at) VALUES (?, 'user', 'local', ?)",
            (user_id, int(time.time())),
        )
        con.execute("UPDATE users SET role = ? WHERE user_id = ?", (role, user_id))


def admin_user_ids() -> list[str]:
    return [r["user_id"] for r in query("SELECT * FROM users") if effective_role(r) == "admin"]


def users_by_id(user_ids: list[str]) -> dict[str, sqlite3.Row]:
    if not user_ids:
        return {}
    marks = ",".join("?" * len(user_ids))
    return {r["user_id"]: r for r in query(f"SELECT * FROM users WHERE user_id IN ({marks})", tuple(user_ids))}


def delete_user(user_id: str) -> None:
    with transaction() as con:
        con.execute("DELETE FROM users WHERE user_id = ?", (user_id,))
        con.execute("DELETE FROM push_subscriptions WHERE user_id = ?", (user_id,))
        con.execute("DELETE FROM do_not_disturb WHERE user_id = ?", (user_id,))
        con.execute("DELETE FROM user_colors WHERE user_id = ?", (user_id,))


# ── Namensfarben ─────────────────────────────────────────────────
def user_colors() -> dict[str, int]:
    return {r["user_id"]: r["hue"] for r in query("SELECT user_id, hue FROM user_colors")}


def set_user_color(user_id: str, hue: int | None) -> None:
    with transaction() as con:
        if hue is None:
            con.execute("DELETE FROM user_colors WHERE user_id = ?", (user_id,))
        else:
            con.execute(
                "INSERT INTO user_colors (user_id, hue) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET hue = excluded.hue",
                (user_id, hue),
            )


# ── Nicht stören ─────────────────────────────────────────────────
def is_dnd(user_id: str) -> bool:
    return query_one("SELECT 1 FROM do_not_disturb WHERE user_id = ?", (user_id,)) is not None


def set_dnd(user_id: str, enabled: bool) -> None:
    with transaction() as con:
        if enabled:
            con.execute("INSERT OR IGNORE INTO do_not_disturb (user_id, since) VALUES (?, ?)", (user_id, int(time.time())))
        else:
            con.execute("DELETE FROM do_not_disturb WHERE user_id = ?", (user_id,))


# ── Einstellungen ────────────────────────────────────────────────
def get_setting(key: str, default: Any = None) -> Any:
    row = query_one("SELECT value FROM settings WHERE key = ?", (key,))
    if row is None:
        return DEFAULT_SETTINGS.get(key, default)
    try:
        return json.loads(row["value"])
    except ValueError:
        return default


def set_setting(key: str, value: Any) -> None:
    with transaction() as con:
        con.execute(
            "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            (key, json.dumps(value)),
        )


def app_settings() -> dict[str, Any]:
    return {key: get_setting(key) for key in DEFAULT_SETTINGS}
