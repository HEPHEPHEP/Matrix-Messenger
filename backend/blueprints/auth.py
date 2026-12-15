"""Anmeldung (Active Directory oder lokales Synapse-Konto) und Sitzungsinfo."""

from __future__ import annotations

from flask import Blueprint, g, jsonify, request

import db
import ldap_auth
from accounts import LOCALPART_OK, ldap_config, to_localpart
from security import ApiError, fail, json_body, require_auth, resolve_user, settings, synapse
from synapse import SynapseError

auth_bp = Blueprint("auth", __name__)

DEVICE_NAME = "Matrix Messenger (Web)"


def _client_ip() -> str | None:
    """Adresse des Browsers. nginx setzt X-Real-IP; das Backend ist nur über nginx erreichbar."""
    ip = request.headers.get("X-Real-IP", "").strip() or request.remote_addr or ""
    return ip[:64] or None


def _local_login(localpart: str, password: str) -> dict:
    try:
        return synapse().login_password(localpart, password, DEVICE_NAME, _client_ip())
    except SynapseError as exc:
        if exc.status in (400, 401, 403, 404):
            fail(401, "Benutzername oder Passwort ist falsch")
        if exc.status == 429:
            fail(429, "Zu viele Anmeldeversuche – bitte kurz warten")
        raise


def _ldap_login(localpart: str, user: ldap_auth.LdapUser, password: str) -> dict:
    """AD hat das Passwort bestätigt: Konto bei Synapse anlegen bzw. Passwort angleichen, dann anmelden."""
    user_id = synapse().user_id(localpart)
    if synapse().admin_get_user(user_id) is None:
        synapse().admin_put_user(user_id, {"password": password, "displayname": user.display_name, "admin": False})
    try:
        return synapse().login_password(localpart, password, DEVICE_NAME, _client_ip())
    except SynapseError as exc:
        if exc.status not in (401, 403):
            raise
    # Passwort wurde im AD geändert: übernehmen, ohne die anderen Geräte abzumelden
    synapse().admin_put_user(user_id, {"password": password, "logout_devices": False})
    return synapse().login_password(localpart, password, DEVICE_NAME, _client_ip())


@auth_bp.post("/login")
def login():
    data = json_body()
    login_name = str(data.get("username", "")).strip()
    password = str(data.get("password", ""))
    if not login_name or not password:
        fail(400, "Benutzername und Passwort erforderlich")
    localpart = to_localpart(login_name)
    if not LOCALPART_OK.match(localpart):
        fail(401, "Benutzername oder Passwort ist falsch")

    cfg = ldap_config()
    try:
        user_id = synapse().user_id(localpart)
    except SynapseError:
        user_id = ""  # ohne Admin-Token (Ersteinrichtung) nur lokale Anmeldung
    row = db.get_user(user_id) if user_id else None
    result: dict | None = None
    auth_method = "local"
    ldap_role: str | None = None

    if user_id and cfg.enabled and not (row and row["auth_method"] == "local"):
        try:
            ad_user = ldap_auth.authenticate(cfg, login_name, password)
        except ldap_auth.LdapUnavailable:
            ad_user = None
            if row and row["auth_method"] == "ldap":
                fail(503, "Der Anmeldeserver (Active Directory) ist nicht erreichbar")
        if ad_user is not None:
            existing = synapse().admin_get_user(user_id)
            # Bestehende Serveradmin-Konten werden nie automatisch zu AD-Konten
            if not (row is None and existing and existing.get("admin")):
                result = _ldap_login(localpart, ad_user, password)
                auth_method = "ldap"
                ldap_role = ldap_auth.role_from_groups(cfg, ad_user.groups)
        elif row and row["auth_method"] == "ldap":
            # Kein Rückfall auf ein altes, in Synapse gespeichertes AD-Passwort
            fail(401, "Benutzername oder Passwort ist falsch")

    if result is None:
        result = _local_login(localpart, password)

    user_id = result["user_id"]
    resolve_user(user_id)
    db.record_login(user_id, auth_method=auth_method, ldap_role=ldap_role)
    return jsonify(
        {
            "access_token": result["access_token"],
            "device_id": result.get("device_id"),
            "user_id": user_id,
            "role": db.effective_role(db.get_user(user_id)),
            "auth_method": auth_method,
        }
    )


@auth_bp.get("/me")
@require_auth
def me():
    """Alles, was der Client nach dem Start braucht: Rolle, Einstellungen, Push und Sprachkanäle."""
    from blueprints.push import vapid_public_key

    try:
        push_key = vapid_public_key()
    except ApiError:
        push_key = ""
    return jsonify(
        {
            "user_id": g.user_id,
            "device_id": g.device_id,
            "role": g.role,
            "auth_method": g.user_row["auth_method"],
            "settings": db.app_settings(),
            "push_public_key": push_key,
            "ice_servers": settings().ice_servers,
            "dnd": db.is_dnd(g.user_id),
        }
    )


@auth_bp.put("/me/dnd")
@require_auth
def set_dnd():
    """„Nicht stören“ an/aus. Gilt für alle Geräte: Das Push-Gateway stellt dann keine Benachrichtigungen zu."""
    enabled = json_body().get("enabled")
    if not isinstance(enabled, bool):
        fail(400, "„enabled“ muss true oder false sein")
    db.set_dnd(g.user_id, enabled)
    return jsonify({"dnd": enabled})
