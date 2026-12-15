"""Konfiguration des Backends – ausschließlich aus Umgebungsvariablen."""

from __future__ import annotations

import os
from dataclasses import dataclass, field


def _env(name: str, default: str = "") -> str:
    return os.environ.get(name, default).strip()


def _int(name: str, default: int) -> int:
    try:
        return int(_env(name, str(default)))
    except ValueError:
        return default


def _list(name: str, default: str = "") -> list[str]:
    return [p.strip() for p in _env(name, default).split(",") if p.strip()]


@dataclass(frozen=True)
class Settings:
    synapse_url: str
    synapse_admin_token: str
    server_name: str
    data_dir: str
    push_gateway_url: str
    vapid_private_key: str
    vapid_public_key: str
    vapid_contact: str
    ice_servers: list[str] = field(default_factory=list)
    token_cache_seconds: int = 60
    # Voreinstellungen für LDAP/Active Directory. Im Admin-Bereich geänderte Werte
    # werden in der Datenbank gespeichert und haben Vorrang.
    ldap_server: str = ""
    ldap_domain: str = ""
    ldap_base_dn: str = ""
    ldap_bind_user: str = ""
    ldap_bind_password: str = ""
    ldap_admin_group: str = "matrix-admins"
    ldap_moderator_group: str = "matrix-moderators"


def load_settings() -> Settings:
    return Settings(
        synapse_url=_env("SYNAPSE_URL", "http://synapse:8008").rstrip("/"),
        synapse_admin_token=_env("SYNAPSE_ADMIN_TOKEN"),
        server_name=_env("MATRIX_SERVER_NAME"),
        data_dir=_env("DATA_DIR", "/data"),
        push_gateway_url=_env("PUSH_GATEWAY_URL", "http://backend:5000/_matrix/push/v1/notify"),
        vapid_private_key=_env("VAPID_PRIVATE_KEY"),
        vapid_public_key=_env("VAPID_PUBLIC_KEY"),
        vapid_contact=_env("VAPID_CONTACT", "mailto:admin@example.com"),
        ice_servers=_list("ICE_SERVERS", "stun:stun.l.google.com:19302"),
        token_cache_seconds=_int("TOKEN_CACHE_SECONDS", 60),
        ldap_server=_env("AD_SERVER"),
        ldap_domain=_env("AD_DOMAIN"),
        ldap_base_dn=_env("AD_BASE_DN"),
        ldap_bind_user=_env("AD_BIND_USER"),
        ldap_bind_password=_env("AD_BIND_PASSWORD"),
        ldap_admin_group=_env("AD_ADMIN_GROUP", "matrix-admins"),
        ldap_moderator_group=_env("AD_MODERATOR_GROUP", "matrix-moderators"),
    )
