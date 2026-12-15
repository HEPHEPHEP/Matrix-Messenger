"""Push-Benachrichtigungen (Web Push) über ein eigenes Matrix-Push-Gateway.

Ablauf: Der Browser abonniert Web Push → /api/push/subscribe speichert das Abo und meldet bei Synapse
einen "Pusher" an, der auf /_matrix/push/v1/notify zeigt. Synapse ruft das Gateway für jede
benachrichtigungswürdige Nachricht auf (Push-Regeln), das Gateway verschickt die Web-Push-Nachricht.
Früher wurden Abos nur gespeichert, aber nie eine Benachrichtigung gesendet.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import secrets
import threading
import time
from urllib.parse import quote

from cryptography.hazmat.primitives import serialization
from flask import Blueprint, current_app, g, jsonify, request
from py_vapid import Vapid
from pywebpush import WebPushException, webpush

import db
from security import ApiError, fail, json_body, require_auth, settings, synapse
from synapse import SynapseError

push_bp = Blueprint("push", __name__)
gateway_bp = Blueprint("push_gateway", __name__)

APP_ID = "de.pliete.messenger.web"
_vapid: Vapid | None = None
_vapid_public = ""
_lock = threading.Lock()


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def init_vapid() -> None:
    """VAPID-Schlüssel laden – aus der Umgebung oder dauerhaft im Datenverzeichnis (wird einmalig erzeugt)."""
    global _vapid, _vapid_public
    with _lock:
        key: Vapid | None = None
        env_key = settings().vapid_private_key
        if env_key and "your-" not in env_key:
            try:
                key = Vapid.from_string(private_key=env_key)
            except Exception:  # noqa: BLE001 – ungültiger Wert in .env
                current_app.logger.warning("VAPID_PRIVATE_KEY ist ungültig – verwende den gespeicherten Schlüssel")
        if key is None:
            path = os.path.join(settings().data_dir, "vapid_private.pem")
            if not os.path.exists(path):
                fresh = Vapid()
                fresh.generate_keys()
                fresh.save_key(path)
                os.chmod(path, 0o600)
                current_app.logger.info("Neue VAPID-Schlüssel für Push-Benachrichtigungen erzeugt")
            key = Vapid.from_file(path)
        raw = key.public_key.public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
        _vapid, _vapid_public = key, _b64url(raw)


def vapid_public_key() -> str:
    if not _vapid_public:
        raise ApiError(503, "Push ist nicht verfügbar")
    return _vapid_public


def _pushkey(endpoint: str) -> str:
    return _b64url(hashlib.sha256(endpoint.encode()).digest())


@push_bp.post("/subscribe")
@require_auth
def subscribe():
    data = json_body()
    sub = data.get("subscription") or {}
    endpoint = str(sub.get("endpoint", ""))
    keys = sub.get("keys") or {}
    if not endpoint.startswith("https://") or len(endpoint) > 2000:
        fail(400, "Ungültiges Push-Abo")
    if not isinstance(keys.get("p256dh"), str) or not isinstance(keys.get("auth"), str):
        fail(400, "Ungültiges Push-Abo")
    device_name = str(data.get("device_name") or "Browser")[:100]
    pushkey = _pushkey(endpoint)
    secret = secrets.token_urlsafe(24)
    with db.transaction() as con:
        con.execute(
            "INSERT INTO push_subscriptions (pushkey, user_id, endpoint, p256dh, auth, secret, device_name, created_at)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(pushkey) DO UPDATE SET user_id = excluded.user_id,"
            " endpoint = excluded.endpoint, p256dh = excluded.p256dh, auth = excluded.auth, secret = excluded.secret,"
            " device_name = excluded.device_name",
            (pushkey, g.user_id, endpoint, keys["p256dh"], keys["auth"], secret, device_name, int(time.time())),
        )
    synapse().set_pusher(
        g.token,
        {
            "kind": "http",
            "app_id": APP_ID,
            "pushkey": pushkey,
            "app_display_name": "Matrix Messenger",
            "device_display_name": device_name,
            "lang": "de",
            "data": {"url": settings().push_gateway_url, "secret": secret},
        },
    )
    return jsonify({"status": "ok"})


@push_bp.post("/unsubscribe")
@require_auth
def unsubscribe():
    endpoint = str(json_body().get("endpoint", ""))
    if not endpoint:
        fail(400, "endpoint fehlt")
    pushkey = _pushkey(endpoint)
    with db.transaction() as con:
        con.execute("DELETE FROM push_subscriptions WHERE pushkey = ? AND user_id = ?", (pushkey, g.user_id))
    try:
        synapse().set_pusher(g.token, {"kind": None, "app_id": APP_ID, "pushkey": pushkey})
    except SynapseError:
        pass
    return jsonify({"status": "ok"})


# ── Gateway (nur intern: Synapse → Backend) ───────────────────────
LABELS = {"m.image": "Bild", "m.file": "Datei", "m.audio": "Sprachnachricht", "m.video": "Video"}


def _payload(n: dict) -> dict | None:
    if not n.get("event_id"):
        return None  # nur Zähler aktualisiert (z. B. auf einem anderen Gerät gelesen)
    room_id = n.get("room_id", "")
    sender = n.get("sender_display_name") or n.get("sender", "").lstrip("@").split(":")[0]
    room_name = n.get("room_name") or ""
    content = n.get("content") or {}
    etype = n.get("type")
    if etype == "m.room.member" and content.get("membership") == "invite":
        title, body = room_name or "Einladung", f"{sender} hat dich eingeladen"
    elif etype == "m.room.message":
        text = LABELS.get(content.get("msgtype")) or str(content.get("body", ""))[:300]
        title, body = (room_name, f"{sender}: {text}") if room_name else (sender, text)
    elif etype == "m.room.encrypted":
        title, body = room_name or sender, "Verschlüsselte Nachricht"
    else:
        title, body = room_name or sender or "Matrix Messenger", "Neue Aktivität"
    return {
        "title": title,
        "body": body,
        "room_id": room_id,
        "event_id": n.get("event_id"),
        "unread": (n.get("counts") or {}).get("unread", 0),
        "url": f"/#/room/{quote(room_id, safe='')}",
    }


@gateway_bp.post("/_matrix/push/v1/notify")
def notify():
    body = request.get_json(silent=True) or {}
    note = body.get("notification") or {}
    payload = _payload(note)
    rejected: list[str] = []
    for device in note.get("devices") or []:
        pushkey = str(device.get("pushkey", ""))
        secret = str((device.get("data") or {}).get("secret", ""))
        row = db.query_one("SELECT * FROM push_subscriptions WHERE pushkey = ?", (pushkey,))
        if row is None or not hmac.compare_digest(row["secret"], secret):
            rejected.append(pushkey)
            continue
        if payload is None or _vapid is None or db.is_dnd(row["user_id"]):
            continue  # „Nicht stören“: annehmen, aber nicht zustellen
        try:
            webpush(
                subscription_info={"endpoint": row["endpoint"], "keys": {"p256dh": row["p256dh"], "auth": row["auth"]}},
                data=json.dumps(payload),
                vapid_private_key=_vapid,
                vapid_claims={"sub": settings().vapid_contact},  # jedes Mal neu: webpush setzt "aud" je Dienst
                ttl=12 * 3600,
                timeout=10,
            )
        except WebPushException as exc:
            status = getattr(exc.response, "status_code", 0)
            if status in (404, 410):
                with db.transaction() as con:
                    con.execute("DELETE FROM push_subscriptions WHERE pushkey = ?", (pushkey,))
                rejected.append(pushkey)
            else:
                current_app.logger.warning("Web Push fehlgeschlagen (%s): %s", status, exc)
    return jsonify({"rejected": rejected})
