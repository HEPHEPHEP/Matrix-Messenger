"""Testumgebung: Flask-App mit nachgebildetem Synapse (keine Netzwerkzugriffe)."""

from __future__ import annotations

import os
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app import create_app  # noqa: E402
from config import Settings  # noqa: E402
from synapse import SynapseError  # noqa: E402

SERVER = "test.local"


class FakeSynapse:
    def __init__(self):
        self.users: dict[str, dict] = {}  # user_id → {password, admin, displayname, deactivated}
        self.tokens: dict[str, str] = {}  # token → user_id
        self.rooms: dict[str, dict] = {}  # room_id → {creator, body, power_levels}
        self.pushers: list[dict] = []
        self.deleted_rooms: list[str] = []
        self.password_resets: list[tuple] = []
        self.login_ips: list[str | None] = []

    # Hilfen für Tests
    def add_user(self, localpart: str, password: str, admin: bool = False) -> str:
        user_id = self.user_id(localpart)
        self.users[user_id] = {"password": password, "admin": admin, "displayname": localpart, "deactivated": False}
        return user_id

    def token_for(self, user_id: str) -> str:
        token = f"tok-{user_id}-{len(self.tokens)}"
        self.tokens[token] = user_id
        return token

    # Nachgebildete Schnittstelle
    def server_name(self) -> str:
        return SERVER

    def user_id(self, localpart: str) -> str:
        return f"@{localpart}:{SERVER}"

    def whoami(self, token: str) -> dict:
        if token not in self.tokens:
            raise SynapseError(401, "M_UNKNOWN_TOKEN", "Unknown token")
        return {"user_id": self.tokens[token], "device_id": "DEV"}

    def login_password(self, localpart: str, password: str, device_name: str, client_ip: str | None = None) -> dict:
        self.login_ips.append(client_ip)
        user_id = self.user_id(localpart)
        user = self.users.get(user_id)
        if not user or user["deactivated"] or user["password"] != password:
            raise SynapseError(403, "M_FORBIDDEN", "Invalid password")
        return {"user_id": user_id, "access_token": self.token_for(user_id), "device_id": "DEV"}

    def power_levels(self, token: str, room_id: str) -> dict:
        room = self.rooms.get(room_id)
        if room is None:
            raise SynapseError(403, "M_FORBIDDEN", "not in room")
        return room["power_levels"]

    def create_room(self, token: str, body: dict) -> dict:
        room_id = f"!room{len(self.rooms)}:{SERVER}"
        self.rooms[room_id] = {
            "creator": self.tokens[token],
            "body": body,
            "power_levels": body["power_level_content_override"],
        }
        return {"room_id": room_id}

    def set_pusher(self, token: str, body: dict) -> dict:
        self.pushers.append({"user_id": self.tokens[token], **body})
        return {}

    def admin_get_user(self, user_id: str) -> dict | None:
        user = self.users.get(user_id)
        return None if user is None else {"name": user_id, **user}

    def admin_put_user(self, user_id: str, body: dict) -> dict:
        user = self.users.setdefault(user_id, {"password": "", "admin": False, "displayname": "", "deactivated": False})
        if "password" in body:
            user["password"] = body["password"]
        if "displayname" in body:
            user["displayname"] = body["displayname"]
        if "admin" in body:
            user["admin"] = body["admin"]
        return {}

    def admin_list_users(self, *, search: str = "", start: str = "0", limit: int = 100) -> dict:
        users = [
            {"name": uid, "displayname": u["displayname"], "deactivated": u["deactivated"], "creation_ts": 1}
            for uid, u in sorted(self.users.items())
            if search in uid
        ]
        return {"users": users, "total": len(users)}

    def admin_deactivate(self, user_id: str) -> dict:
        self.users[user_id]["deactivated"] = True
        return {}

    def admin_reset_password(self, user_id: str, password: str, logout_devices: bool = True) -> dict:
        self.password_resets.append((user_id, password, logout_devices))
        self.users[user_id]["password"] = password
        return {}

    def admin_delete_room(self, room_id: str) -> dict:
        self.deleted_rooms.append(room_id)
        return {"delete_id": "del1"}


@pytest.fixture()
def env(tmp_path, monkeypatch):
    for key in ("AD_SERVER", "AD_BASE_DN", "VAPID_PRIVATE_KEY"):
        monkeypatch.delenv(key, raising=False)
    cfg = Settings(
        synapse_url="http://synapse.invalid",
        synapse_admin_token="admin-token",
        server_name=SERVER,
        data_dir=str(tmp_path),
        push_gateway_url="http://backend:5000/_matrix/push/v1/notify",
        vapid_private_key="",
        vapid_public_key="",
        vapid_contact="mailto:test@example.com",
        ice_servers=["stun:stun.example.org:3478"],
    )
    app = create_app(cfg)
    fake = FakeSynapse()
    app.extensions["synapse"] = fake
    app.testing = True
    client = app.test_client()

    def login(localpart: str, password: str):
        return client.post("/api/auth/login", json={"username": localpart, "password": password})

    def auth(token: str) -> dict:
        return {"Authorization": f"Bearer {token}"}

    return app, fake, client, login, auth
