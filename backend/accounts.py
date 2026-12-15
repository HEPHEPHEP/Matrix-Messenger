"""Gemeinsame Helfer rund um Konten: Localparts und die LDAP-Einstellungen."""

from __future__ import annotations

import re

import db
import ldap_auth
from security import settings

LOCALPART_OK = re.compile(r"^[a-z0-9._=/+-]{1,64}$")
_LDAP_KEYS = ("server", "domain", "base_dn", "bind_user", "admin_group", "moderator_group")


def to_localpart(login: str) -> str:
    """Anmeldename → Matrix-Localpart (klein, nur erlaubte Zeichen)."""
    login = login.strip()
    if login.startswith("@") and ":" in login:
        login = login[1:].split(":", 1)[0]
    login = ldap_auth.split_login(login).lower()
    return re.sub(r"[^a-z0-9._=/+-]", "_", login)


def _stored_ldap() -> dict:
    value = db.get_setting("ldap", None)
    return value if isinstance(value, dict) else {}


def ldap_config() -> ldap_auth.LdapConfig:
    """Werte aus dem Admin-Bereich haben Vorrang vor den Umgebungsvariablen."""
    env = settings()
    stored = _stored_ldap()
    return ldap_auth.LdapConfig(
        server=stored.get("server", env.ldap_server),
        domain=stored.get("domain", env.ldap_domain),
        base_dn=stored.get("base_dn", env.ldap_base_dn),
        bind_user=stored.get("bind_user", env.ldap_bind_user),
        bind_password=stored.get("bind_password", env.ldap_bind_password),
        admin_group=stored.get("admin_group", env.ldap_admin_group),
        moderator_group=stored.get("moderator_group", env.ldap_moderator_group),
    )


def public_ldap_config() -> dict:
    cfg = ldap_config()
    out = {key: getattr(cfg, key) for key in _LDAP_KEYS}
    out["has_bind_password"] = bool(cfg.bind_password)
    out["enabled"] = cfg.enabled
    return out


def update_ldap_config(changes: dict) -> None:
    current = ldap_config()
    merged = {key: getattr(current, key) for key in _LDAP_KEYS}
    merged["bind_password"] = current.bind_password
    for key in _LDAP_KEYS:
        if key in changes:
            merged[key] = str(changes[key] or "").strip()
    if changes.get("clear_bind_password"):
        merged["bind_password"] = ""
    elif isinstance(changes.get("bind_password"), str) and changes["bind_password"]:
        merged["bind_password"] = changes["bind_password"]
    server = merged["server"].lower()
    if server and not (server.startswith("ldap://") or server.startswith("ldaps://")):
        raise ValueError("Die Server-Adresse muss mit ldap:// oder ldaps:// beginnen")
    db.set_setting("ldap", merged)
