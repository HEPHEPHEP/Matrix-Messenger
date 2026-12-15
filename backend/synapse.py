"""Zugriff auf Synapse (Client-Server-API und Admin-API).

Jede Antwort wird geprüft: Fehler werden als SynapseError gemeldet statt als unbehandelte
Ausnahme beim Lesen von HTML-Fehlerseiten zu enden.
"""

from __future__ import annotations

import threading
import time
from typing import Any
from urllib.parse import quote

import requests
from requests.adapters import HTTPAdapter


class SynapseError(Exception):
    def __init__(self, status: int, errcode: str = "M_UNKNOWN", error: str = "Unbekannter Fehler"):
        super().__init__(f"{status} {errcode}: {error}")
        self.status = status
        self.errcode = errcode
        self.error = error


def q(value: str) -> str:
    """Pfadsegment kodieren (Raum- und Benutzer-IDs enthalten '!', ':' und '@')."""
    return quote(value, safe="")


class Synapse:
    def __init__(self, base_url: str, admin_token: str, server_name: str = ""):
        self.base_url = base_url.rstrip("/")
        self.admin_token = admin_token
        self._server_name = server_name
        self._lock = threading.Lock()
        self._session = requests.Session()
        adapter = HTTPAdapter(pool_connections=4, pool_maxsize=32)
        self._session.mount("http://", adapter)
        self._session.mount("https://", adapter)

    # ── Grundlagen ────────────────────────────────────────────────
    def request(
        self,
        method: str,
        path: str,
        *,
        token: str | None = None,
        admin: bool = False,
        json: Any = None,
        params: dict | None = None,
        timeout: float = 15,
        client_ip: str | None = None,
    ) -> Any:
        headers = {}
        if client_ip:
            # Synapse begrenzt Anmeldungen je IP-Adresse; ohne diese Angabe zählten alle für das Backend
            headers["X-Forwarded-For"] = client_ip
        if admin:
            if not self.admin_token:
                raise SynapseError(503, "M_NOT_CONFIGURED", "SYNAPSE_ADMIN_TOKEN ist nicht gesetzt")
            token = self.admin_token
        if token:
            headers["Authorization"] = f"Bearer {token}"
        try:
            resp = self._session.request(
                method, self.base_url + path, json=json, params=params, headers=headers, timeout=timeout
            )
        except requests.RequestException as exc:
            raise SynapseError(502, "M_UNREACHABLE", "Synapse ist nicht erreichbar") from exc
        try:
            data = resp.json() if resp.content else {}
        except ValueError:
            data = {}
        if resp.status_code >= 400:
            if not isinstance(data, dict):
                data = {}
            raise SynapseError(
                resp.status_code,
                data.get("errcode", "M_UNKNOWN"),
                data.get("error", f"HTTP {resp.status_code}"),
            )
        return data

    # ── Server ────────────────────────────────────────────────────
    def server_name(self) -> str:
        if self._server_name:
            return self._server_name
        with self._lock:
            if not self._server_name:
                user_id = self.request("GET", "/_matrix/client/v3/account/whoami", admin=True).get("user_id", "")
                if ":" not in user_id:
                    raise SynapseError(502, "M_UNKNOWN", "Servername konnte nicht ermittelt werden")
                self._server_name = user_id.split(":", 1)[1]
        return self._server_name

    def user_id(self, localpart: str) -> str:
        return f"@{localpart}:{self.server_name()}"

    # ── Benutzer-Token ────────────────────────────────────────────
    def whoami(self, token: str) -> dict:
        return self.request("GET", "/_matrix/client/v3/account/whoami", token=token, timeout=10)

    def login_password(self, localpart: str, password: str, device_name: str, client_ip: str | None = None) -> dict:
        return self.request(
            "POST",
            "/_matrix/client/v3/login",
            json={
                "type": "m.login.password",
                "identifier": {"type": "m.id.user", "user": localpart},
                "password": password,
                "initial_device_display_name": device_name,
            },
            client_ip=client_ip,
        )

    def power_levels(self, token: str, room_id: str) -> dict:
        try:
            return self.request("GET", f"/_matrix/client/v3/rooms/{q(room_id)}/state/m.room.power_levels/", token=token)
        except SynapseError as exc:
            if exc.status == 404:
                return {}
            raise

    def create_room(self, token: str, body: dict) -> dict:
        return self.request("POST", "/_matrix/client/v3/createRoom", token=token, json=body, timeout=30)

    def set_pusher(self, token: str, body: dict) -> dict:
        return self.request("POST", "/_matrix/client/v3/pushers/set", token=token, json=body)

    # ── Admin-API ─────────────────────────────────────────────────
    def admin_get_user(self, user_id: str) -> dict | None:
        try:
            return self.request("GET", f"/_synapse/admin/v2/users/{q(user_id)}", admin=True)
        except SynapseError as exc:
            if exc.status == 404:
                return None
            raise

    def admin_put_user(self, user_id: str, body: dict) -> dict:
        return self.request("PUT", f"/_synapse/admin/v2/users/{q(user_id)}", admin=True, json=body)

    def admin_list_users(self, *, search: str = "", start: str = "0", limit: int = 100) -> dict:
        params: dict[str, Any] = {"from": start, "limit": limit, "guests": "false", "deactivated": "true"}
        if search:
            params["name"] = search
        return self.request("GET", "/_synapse/admin/v2/users", admin=True, params=params)

    def admin_deactivate(self, user_id: str) -> dict:
        return self.request("POST", f"/_synapse/admin/v1/deactivate/{q(user_id)}", admin=True, json={"erase": False})

    def admin_reset_password(self, user_id: str, password: str, logout_devices: bool = True) -> dict:
        return self.request(
            "POST",
            f"/_synapse/admin/v1/reset_password/{q(user_id)}",
            admin=True,
            json={"new_password": password, "logout_devices": logout_devices},
        )

    def admin_delete_room(self, room_id: str) -> dict:
        return self.request(
            "DELETE", f"/_synapse/admin/v2/rooms/{q(room_id)}", admin=True, json={"block": False, "purge": True}, timeout=30
        )


class TokenCache:
    """Kurzzeit-Cache für geprüfte Zugangstoken, damit nicht jede Anfrage Synapse fragt."""

    def __init__(self, ttl: int, max_entries: int = 5000):
        self.ttl = ttl
        self.max_entries = max_entries
        self._data: dict[str, tuple[float, dict]] = {}
        self._lock = threading.Lock()

    def get(self, key: str) -> dict | None:
        with self._lock:
            hit = self._data.get(key)
            if hit and hit[0] > time.monotonic():
                return hit[1]
            self._data.pop(key, None)
            return None

    def put(self, key: str, value: dict) -> None:
        with self._lock:
            if len(self._data) >= self.max_entries:
                now = time.monotonic()
                self._data = {k: v for k, v in self._data.items() if v[0] > now}
                if len(self._data) >= self.max_entries:
                    self._data.clear()
            self._data[key] = (time.monotonic() + self.ttl, value)

    def drop(self, key: str) -> None:
        with self._lock:
            self._data.pop(key, None)
