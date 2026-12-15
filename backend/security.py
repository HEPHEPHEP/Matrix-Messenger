"""Anmeldung prüfen, Rollen auflösen, einheitliche Fehler.

Das Backend gibt keine eigenen Tokens mehr aus: Es prüft das Matrix-Zugangstoken direkt bei Synapse
(mit kurzem Cache). Abmelden, Deaktivieren oder Passwortwechsel wirken damit sofort auch hier, und die
Rolle wird bei jeder Anfrage aus der Datenbank gelesen statt in einem nie ablaufenden Token zu stehen.
"""

from __future__ import annotations

import functools
import hashlib
from typing import Callable

from flask import current_app, g, request

import db
from config import Settings
from synapse import Synapse, SynapseError, TokenCache


class ApiError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


def fail(status: int, message: str) -> None:
    raise ApiError(status, message)


def synapse() -> Synapse:
    return current_app.extensions["synapse"]


def settings() -> Settings:
    return current_app.extensions["settings"]


def token_cache() -> TokenCache:
    return current_app.extensions["token_cache"]


def token_key(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def resolve_user(user_id: str):
    """Datensatz des Benutzers; beim ersten Kontakt angelegt (Synapse-Serveradmins werden Admin)."""
    row = db.get_user(user_id)
    if row is not None:
        return row
    role = "user"
    if not db.admin_user_ids():
        # Erster Start: Ohne Admin in der Datenbank zählen Synapse-Serveradmins als Admin.
        try:
            info = synapse().admin_get_user(user_id)
            if info and info.get("admin"):
                role = "admin"
        except SynapseError:
            pass
    return db.ensure_user(user_id, role=role)


def require_auth(view: Callable) -> Callable:
    @functools.wraps(view)
    def wrapper(*args, **kwargs):
        header = request.headers.get("Authorization", "")
        if not header.startswith("Bearer "):
            fail(401, "Nicht angemeldet")
        token = header[7:].strip()
        key = token_key(token)
        info = token_cache().get(key)
        if info is None:
            try:
                who = synapse().whoami(token)
            except SynapseError as exc:
                if exc.status in (401, 403):
                    fail(401, "Sitzung abgelaufen – bitte neu anmelden")
                raise
            info = {"user_id": who["user_id"], "device_id": who.get("device_id")}
            token_cache().put(key, info)
        g.token = token
        g.user_id = info["user_id"]
        g.device_id = info.get("device_id")
        g.user_row = resolve_user(g.user_id)
        g.role = db.effective_role(g.user_row)
        return view(*args, **kwargs)

    return wrapper


def require_role(*roles: str) -> Callable:
    def decorator(view: Callable) -> Callable:
        @functools.wraps(view)
        def wrapper(*args, **kwargs):
            if getattr(g, "role", "user") not in roles:
                fail(403, "Dafür fehlt die Berechtigung")
            return view(*args, **kwargs)

        return wrapper

    return decorator


def json_body() -> dict:
    data = request.get_json(silent=True)
    return data if isinstance(data, dict) else {}


def power_level_of(power_levels: dict, user_id: str) -> int:
    users = power_levels.get("users") or {}
    try:
        return int(users.get(user_id, power_levels.get("users_default", 0)))
    except (TypeError, ValueError):
        return 0
