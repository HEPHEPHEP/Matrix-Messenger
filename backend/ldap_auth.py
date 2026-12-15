"""Anmeldung gegen Active Directory bzw. LDAP (ldap3, reines Python – keine Systembibliotheken nötig)."""

from __future__ import annotations

import os
import ssl
from dataclasses import dataclass, field

from ldap3 import SUBTREE, Connection, Server, Tls
from ldap3.core.exceptions import LDAPException
from ldap3.utils.conv import escape_filter_chars


class LdapUnavailable(Exception):
    """Der Verzeichnisdienst ist nicht erreichbar – das ist kein falsches Passwort."""


@dataclass(frozen=True)
class LdapConfig:
    server: str = ""
    domain: str = ""
    base_dn: str = ""
    bind_user: str = ""
    bind_password: str = ""
    admin_group: str = "matrix-admins"
    moderator_group: str = "matrix-moderators"

    @property
    def enabled(self) -> bool:
        return bool(self.server and self.base_dn)


@dataclass
class LdapUser:
    account: str
    display_name: str
    mail: str = ""
    groups: list[str] = field(default_factory=list)


def split_login(login: str) -> str:
    """Kontoname aus 'DOMÄNE\\name', 'name@firma.local' oder 'name'."""
    login = login.strip()
    if "\\" in login:
        login = login.split("\\", 1)[1]
    if "@" in login:
        login = login.split("@", 1)[0]
    return login


def _server(cfg: LdapConfig) -> Server:
    verify = os.environ.get("AD_TLS_VERIFY", "true").lower() not in ("0", "false", "no")
    tls = Tls(
        validate=ssl.CERT_REQUIRED if verify else ssl.CERT_NONE,
        ca_certs_file=os.environ.get("AD_CA_FILE") or None,
    )
    return Server(cfg.server, use_ssl=cfg.server.lower().startswith("ldaps://"), tls=tls, connect_timeout=5)


def _bind_name(cfg: LdapConfig, login: str) -> str:
    login = login.strip()
    if "\\" in login or "@" in login or not cfg.domain:
        return login
    return f"{cfg.domain}\\{login}"


def _first(attrs: dict, name: str) -> str:
    value = attrs.get(name)
    if isinstance(value, list):
        value = value[0] if value else ""
    return str(value or "")


def authenticate(cfg: LdapConfig, login: str, password: str) -> LdapUser | None:
    """Prüft Benutzername und Passwort. None = abgelehnt, LdapUnavailable = Server nicht erreichbar."""
    if not cfg.enabled or not login or not password:
        return None
    account = split_login(login)
    try:
        conn = Connection(_server(cfg), user=_bind_name(cfg, login), password=password, receive_timeout=10)
        if not conn.bind():
            return None
        try:
            conn.search(
                cfg.base_dn,
                f"(&(objectClass=user)(sAMAccountName={escape_filter_chars(account)}))",
                search_scope=SUBTREE,
                attributes=["sAMAccountName", "displayName", "mail", "memberOf"],
                size_limit=2,
            )
            entries = conn.response or []
            entries = [e for e in entries if e.get("type") == "searchResEntry"]
            if len(entries) != 1:
                return None
            attrs = entries[0].get("attributes", {})
            groups = attrs.get("memberOf") or []
            return LdapUser(
                account=_first(attrs, "sAMAccountName") or account,
                display_name=_first(attrs, "displayName") or account,
                mail=_first(attrs, "mail"),
                groups=[str(g) for g in (groups if isinstance(groups, list) else [groups])],
            )
        finally:
            conn.unbind()
    except LDAPException as exc:
        raise LdapUnavailable(str(exc)) from exc


def _group_cn(dn: str) -> str:
    first = dn.split(",", 1)[0]
    return first.split("=", 1)[1] if "=" in first else first


def role_from_groups(cfg: LdapConfig, groups: list[str]) -> str:
    """Rolle aus Gruppenmitgliedschaften: Vergleich über den Gruppennamen (CN) oder den vollständigen DN."""

    def member_of(wanted: str) -> bool:
        wanted = wanted.strip().lower()
        if not wanted:
            return False
        return any(g.lower() == wanted or _group_cn(g).lower() == wanted for g in groups)

    if member_of(cfg.admin_group):
        return "admin"
    if member_of(cfg.moderator_group):
        return "moderator"
    return "user"


def test_connection(cfg: LdapConfig) -> str:
    """Verbindung (und, falls hinterlegt, Dienstkonto) prüfen. Liefert eine Meldung für die Oberfläche."""
    if not cfg.enabled:
        return "LDAP ist nicht eingerichtet (Server und Base DN fehlen)."
    try:
        if cfg.bind_user and cfg.bind_password:
            conn = Connection(_server(cfg), user=cfg.bind_user, password=cfg.bind_password, receive_timeout=10)
            if not conn.bind():
                raise LdapUnavailable("Das Dienstkonto wurde abgelehnt (Benutzer oder Passwort falsch).")
            conn.search(cfg.base_dn, "(objectClass=*)", search_scope="BASE", attributes=["distinguishedName"])
            found = bool(conn.response)
            conn.unbind()
            if not found:
                raise LdapUnavailable("Verbunden, aber die Base DN wurde nicht gefunden.")
            return "Verbindung und Dienstkonto in Ordnung."
        conn = Connection(_server(cfg), receive_timeout=10)
        conn.open()
        conn.unbind()
        return "Server erreichbar. Ohne Dienstkonto wird die Anmeldung erst beim ersten Login geprüft."
    except LDAPException as exc:
        raise LdapUnavailable(f"Server nicht erreichbar: {exc}") from exc
