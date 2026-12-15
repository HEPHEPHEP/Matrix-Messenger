"""Räume anlegen (mit Richtlinie und einheitlichen Rechten) und löschen.

Alles andere – beitreten, einladen, Name/Thema/Bild, Sichtbarkeit, Rechte – erledigt der Client direkt
über die Matrix-API mit dem eigenen Token. Synapse prüft dort die Raumrechte selbst; der frühere Umweg
über das Admin-Token erlaubte Moderatoren, sich in fremde private Räume einzutragen.
"""

from __future__ import annotations

from flask import Blueprint, g, jsonify

import db
from security import fail, json_body, power_level_of, require_auth, synapse

rooms_bp = Blueprint("rooms", __name__)

VOICE_MARKER = "io.matrix.room.type"  # bestehende Sprachkanäle verwenden diesen Zustand
CALL_MEMBER = "de.pliete.call.member"  # Teilnahme an einem Sprachkanal (siehe Client: voice/)
MEGOLM = "m.megolm.v1.aes-sha2"  # Ende-zu-Ende-Verschlüsselung (Schlüssel verwalten nur die Clients)
DAY_MS = 24 * 60 * 60 * 1000


def power_levels(creator: str) -> dict:
    return {
        "users": {creator: 100},
        "users_default": 0,
        "events_default": 0,
        "state_default": 50,
        "ban": 50,
        "kick": 50,
        "redact": 50,
        "invite": 50,
        "events": {
            "m.room.name": 50,
            "m.room.topic": 50,
            "m.room.avatar": 50,
            "m.room.canonical_alias": 50,
            "m.room.join_rules": 50,
            "m.room.retention": 50,
            "m.room.history_visibility": 100,
            "m.room.power_levels": 100,
            "m.room.encryption": 100,
            "m.room.server_acl": 100,
            "m.room.tombstone": 100,
            CALL_MEMBER: 0,
        },
        "notifications": {"room": 50},
    }


@rooms_bp.post("")
@require_auth
def create_room():
    data = json_body()
    name = str(data.get("name", "")).strip()[:120]
    topic = str(data.get("topic", "")).strip()[:500]
    public = data.get("visibility") == "public"
    voice = data.get("type") == "voice"
    encrypted = data.get("encrypted") is True
    try:
        retention_days = int(data.get("retention_days") or 0)
    except (TypeError, ValueError):
        retention_days = -1
    if not name:
        fail(400, "Bitte einen Namen angeben")
    if not 0 <= retention_days <= 365:
        fail(400, "Die Aufbewahrung muss zwischen 1 und 365 Tagen liegen (0 = unbegrenzt)")
    if g.role == "user" and not db.get_setting("allow_room_creation"):
        fail(403, "Das Anlegen von Räumen ist für Benutzer abgeschaltet – bitte an einen Administrator wenden")

    initial_state: list[dict] = [
        {"type": "m.room.history_visibility", "state_key": "", "content": {"history_visibility": "shared"}},
    ]
    if voice:
        initial_state.append({"type": VOICE_MARKER, "state_key": "", "content": {"type": "voice"}})
    if encrypted:
        initial_state.append({"type": "m.room.encryption", "state_key": "", "content": {"algorithm": MEGOLM}})
    if retention_days:
        initial_state.append(
            {"type": "m.room.retention", "state_key": "", "content": {"max_lifetime": retention_days * DAY_MS}}
        )
    body = {
        "name": name,
        "preset": "public_chat" if public else "private_chat",
        "visibility": "public" if public else "private",
        "initial_state": initial_state,
        "power_level_content_override": power_levels(g.user_id),
    }
    if topic:
        body["topic"] = topic
    result = synapse().create_room(g.token, body)
    return jsonify({"room_id": result["room_id"]}), 201


@rooms_bp.delete("/<path:room_id>")
@require_auth
def delete_room(room_id: str):
    """Raum endgültig löschen: Administratoren oder Raum-Admins (Rechtestufe 100)."""
    if g.role != "admin":
        levels = synapse().power_levels(g.token, room_id)
        if power_level_of(levels, g.user_id) < 100:
            fail(403, "Nur Raum-Admins können den Raum löschen")
    result = synapse().admin_delete_room(room_id)
    return jsonify({"status": "ok", "delete_id": result.get("delete_id")})
