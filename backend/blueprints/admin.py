"""Verwaltung: Benutzer, Rollen, globale Einstellungen und LDAP."""

from __future__ import annotations

from flask import Blueprint, g, jsonify, request

import db
import ldap_auth
from accounts import LOCALPART_OK, ldap_config, public_ldap_config, to_localpart, update_ldap_config
from security import fail, json_body, require_auth, require_role, synapse

admin_bp = Blueprint("admin", __name__)

MIN_PASSWORD = 8


def _user_entry(u: dict, row) -> dict:
    return {
        "user_id": u["name"],
        "displayname": u.get("displayname") or "",
        "avatar_url": u.get("avatar_url") or "",
        "deactivated": bool(u.get("deactivated")),
        "role": db.effective_role(row),
        "manual_role": row["role"] if row else "user",
        "ldap_role": row["ldap_role"] if row else None,
        "auth_method": row["auth_method"] if row else "local",
        "last_login": row["last_login"] if row else None,
        "created": u.get("creation_ts"),
    }


def _would_remove_last_admin(user_id: str) -> bool:
    admins = db.admin_user_ids()
    return admins == [user_id]


@admin_bp.get("/users")
@require_auth
@require_role("admin")
def list_users():
    data = synapse().admin_list_users(
        search=request.args.get("search", "").strip(), start=request.args.get("from", "0"), limit=100
    )
    users = data.get("users", [])
    rows = db.users_by_id([u["name"] for u in users])
    return jsonify(
        {
            "users": [_user_entry(u, rows.get(u["name"])) for u in users],
            "next": data.get("next_token"),
            "total": data.get("total", len(users)),
        }
    )


@admin_bp.post("/users")
@require_auth
@require_role("admin")
def create_user():
    data = json_body()
    localpart = to_localpart(str(data.get("username", "")))
    password = str(data.get("password", ""))
    display_name = str(data.get("display_name", "")).strip()[:100]
    role = str(data.get("role", "user"))
    if not LOCALPART_OK.match(localpart):
        fail(400, "Ungültiger Benutzername (erlaubt: a–z, 0–9 sowie . _ - =)")
    if len(password) < MIN_PASSWORD:
        fail(400, f"Das Passwort muss mindestens {MIN_PASSWORD} Zeichen lang sein")
    if role not in db.ROLES:
        fail(400, "Ungültige Rolle")
    user_id = synapse().user_id(localpart)
    if synapse().admin_get_user(user_id) is not None:
        fail(409, f"{user_id} existiert bereits")
    synapse().admin_put_user(user_id, {"password": password, "displayname": display_name or localpart, "admin": False})
    db.ensure_user(user_id, role=role, auth_method="local")
    db.set_role(user_id, role)
    return jsonify({"user_id": user_id}), 201


@admin_bp.put("/users/<path:user_id>/role")
@require_auth
@require_role("admin")
def set_role(user_id: str):
    role = str(json_body().get("role", ""))
    if role not in db.ROLES:
        fail(400, "Ungültige Rolle")
    if role != "admin" and _would_remove_last_admin(user_id):
        fail(400, "Es muss mindestens ein Administrator bleiben")
    db.set_role(user_id, role)
    row = db.get_user(user_id)
    return jsonify({"user_id": user_id, "role": db.effective_role(row), "manual_role": role})


@admin_bp.post("/users/<path:user_id>/deactivate")
@require_auth
@require_role("admin")
def deactivate(user_id: str):
    if user_id == g.user_id:
        fail(400, "Das eigene Konto kann nicht deaktiviert werden")
    if _would_remove_last_admin(user_id):
        fail(400, "Der letzte Administrator kann nicht deaktiviert werden")
    synapse().admin_deactivate(user_id)
    db.delete_user(user_id)
    return jsonify({"status": "ok"})


@admin_bp.post("/users/<path:user_id>/password")
@require_auth
@require_role("admin")
def reset_password(user_id: str):
    password = str(json_body().get("password", ""))
    row = db.get_user(user_id)
    if row and row["auth_method"] == "ldap":
        fail(400, "Dieses Konto meldet sich über Active Directory an – das Passwort wird dort geändert")
    if len(password) < MIN_PASSWORD:
        fail(400, f"Das Passwort muss mindestens {MIN_PASSWORD} Zeichen lang sein")
    synapse().admin_reset_password(user_id, password, logout_devices=True)
    return jsonify({"status": "ok"})


@admin_bp.get("/settings")
@require_auth
@require_role("admin")
def get_settings():
    return jsonify({**db.app_settings(), "ldap": public_ldap_config()})


@admin_bp.put("/settings")
@require_auth
@require_role("admin")
def put_settings():
    data = json_body()
    if "allow_room_creation" in data:
        db.set_setting("allow_room_creation", bool(data["allow_room_creation"]))
    if "deleted_display" in data:
        if data["deleted_display"] not in ("placeholder", "hide"):
            fail(400, "Ungültiger Wert für gelöschte Nachrichten")
        db.set_setting("deleted_display", data["deleted_display"])
    if "page_size" in data:
        try:
            size = int(data["page_size"])
        except (TypeError, ValueError):
            size = 0
        if not 10 <= size <= 200:
            fail(400, "Die Anzahl der Nachrichten muss zwischen 10 und 200 liegen")
        db.set_setting("page_size", size)
    if isinstance(data.get("ldap"), dict):
        try:
            update_ldap_config(data["ldap"])
        except ValueError as exc:
            fail(400, str(exc))
    return jsonify({**db.app_settings(), "ldap": public_ldap_config()})


@admin_bp.post("/ldap/test")
@require_auth
@require_role("admin")
def test_ldap():
    try:
        return jsonify({"ok": True, "message": ldap_auth.test_connection(ldap_config())})
    except ldap_auth.LdapUnavailable as exc:
        return jsonify({"ok": False, "message": str(exc)})
