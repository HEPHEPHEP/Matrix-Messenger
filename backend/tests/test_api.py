from __future__ import annotations

import io

import pytest
from PIL import Image

import blueprints.push as push_module
import ldap_auth


def _png(size: int = 32) -> bytes:
    buf = io.BytesIO()
    Image.new("RGBA", (size, size), (255, 0, 0, 255)).save(buf, "PNG")
    return buf.getvalue()


def _signin(env, localpart: str, password: str = "secret-pass", admin: bool = False) -> str:
    _, fake, _, login, _ = env
    if fake.user_id(localpart) not in fake.users:
        fake.add_user(localpart, password, admin=admin)
    resp = login(localpart, password)
    assert resp.status_code == 200, resp.get_json()
    return resp.get_json()["access_token"]


# ── Anmeldung ──────────────────────────────────────────────────────
def test_first_server_admin_becomes_admin_others_users(env):
    _, fake, client, login, auth = env
    fake.add_user("boss", "pw-boss-123", admin=True)
    fake.add_user("anna", "pw-anna-123")
    assert login("boss", "pw-boss-123").get_json()["role"] == "admin"
    assert login("anna", "pw-anna-123").get_json()["role"] == "user"
    # Ein zweiter Synapse-Admin wird nicht mehr automatisch Admin, sobald einer existiert
    fake.add_user("other", "pw-other-12", admin=True)
    assert login("other", "pw-other-12").get_json()["role"] == "user"


def test_login_rejects_wrong_password_and_bad_names(env):
    _, fake, _, login, _ = env
    fake.add_user("anna", "pw-anna-123")
    assert login("anna", "falsch").status_code == 401
    assert login("../etc", "x").status_code == 401
    assert login("", "").status_code == 400
    assert login("@anna:test.local", "pw-anna-123").status_code == 200  # volle Matrix-ID erlaubt


def test_login_passes_browser_address_to_synapse(env):
    # Synapse begrenzt Anmeldungen je Adresse – ohne Weitergabe zählten alle Anmeldungen für das Backend
    _, fake, client, _, _ = env
    fake.add_user("anna", "pw-anna-123")
    resp = client.post(
        "/api/auth/login", json={"username": "anna", "password": "pw-anna-123"}, headers={"X-Real-IP": "203.0.113.7"}
    )
    assert resp.status_code == 200
    assert fake.login_ips[-1] == "203.0.113.7"


def test_me_requires_valid_token(env):
    _, _, client, _, auth = env
    assert client.get("/api/auth/me").status_code == 401
    assert client.get("/api/auth/me", headers=auth("unknown")).status_code == 401
    token = _signin(env, "anna")
    data = client.get("/api/auth/me", headers=auth(token)).get_json()
    assert data["user_id"] == "@anna:test.local"
    assert data["settings"]["page_size"] == 40
    assert data["ice_servers"] == ["stun:stun.example.org:3478"]
    assert len(data["push_public_key"]) > 40  # VAPID-Schlüssel wurde erzeugt


# ── Räume ──────────────────────────────────────────────────────────
def test_room_creation_policy_and_voice_marker(env):
    _, fake, client, _, auth = env
    admin = _signin(env, "boss", admin=True)
    user = _signin(env, "anna")
    resp = client.post("/api/rooms", json={"name": "Team", "type": "voice", "retention_days": 30}, headers=auth(user))
    assert resp.status_code == 201
    body = fake.rooms[resp.get_json()["room_id"]]["body"]
    types = {s["type"] for s in body["initial_state"]}
    assert {"io.matrix.room.type", "m.room.retention"} <= types
    assert "m.room.encryption" not in types
    assert body["power_level_content_override"]["users"] == {"@anna:test.local": 100}

    # Verschlüsselung nur auf ausdrücklichen Wunsch (und nur mit dem echten Wahrheitswert)
    enc = client.post("/api/rooms", json={"name": "Geheim", "encrypted": True}, headers=auth(user))
    state = {s["type"]: s["content"] for s in fake.rooms[enc.get_json()["room_id"]]["body"]["initial_state"]}
    assert state["m.room.encryption"] == {"algorithm": "m.megolm.v1.aes-sha2"}
    loose = client.post("/api/rooms", json={"name": "Offen", "encrypted": "ja"}, headers=auth(user))
    assert "m.room.encryption" not in {s["type"] for s in fake.rooms[loose.get_json()["room_id"]]["body"]["initial_state"]}
    assert body["power_level_content_override"]["events"]["de.pliete.call.member"] == 0

    assert client.put("/api/admin/settings", json={"allow_room_creation": False}, headers=auth(admin)).status_code == 200
    assert client.post("/api/rooms", json={"name": "X"}, headers=auth(user)).status_code == 403
    assert client.post("/api/rooms", json={"name": "X"}, headers=auth(admin)).status_code == 201
    assert client.post("/api/rooms", json={"name": "X", "retention_days": 999}, headers=auth(admin)).status_code == 400
    assert client.post("/api/rooms", json={"name": " "}, headers=auth(admin)).status_code == 400


def test_room_delete_requires_room_admin(env):
    _, fake, client, _, auth = env
    _signin(env, "boss", admin=True)
    owner = _signin(env, "anna")
    other = _signin(env, "ben")
    room_id = client.post("/api/rooms", json={"name": "Team"}, headers=auth(owner)).get_json()["room_id"]
    path = "/api/rooms/" + room_id
    assert client.delete(path, headers=auth(other)).status_code == 403
    assert client.delete(path, headers=auth(owner)).status_code == 200
    assert fake.deleted_rooms == [room_id]


# ── Verwaltung ─────────────────────────────────────────────────────
def test_admin_endpoints_need_admin_and_keep_last_admin(env):
    _, fake, client, _, auth = env
    admin = _signin(env, "boss", admin=True)
    user = _signin(env, "anna")
    assert client.get("/api/admin/users", headers=auth(user)).status_code == 403
    users = client.get("/api/admin/users", headers=auth(admin)).get_json()["users"]
    assert {u["user_id"]: u["role"] for u in users} == {"@anna:test.local": "user", "@boss:test.local": "admin"}

    assert client.put("/api/admin/users/@boss:test.local/role", json={"role": "user"}, headers=auth(admin)).status_code == 400
    assert client.post("/api/admin/users/@boss:test.local/deactivate", headers=auth(admin)).status_code == 400
    resp = client.put("/api/admin/users/@anna:test.local/role", json={"role": "moderator"}, headers=auth(admin))
    assert resp.get_json()["role"] == "moderator"
    assert client.get("/api/auth/me", headers=auth(user)).get_json()["role"] == "moderator"  # sofort wirksam


def test_admin_create_user_and_reset_password(env):
    _, fake, client, login, auth = env
    admin = _signin(env, "boss", admin=True)
    resp = client.post(
        "/api/admin/users",
        json={"username": "Lea", "password": "kurz", "display_name": "Lea"},
        headers=auth(admin),
    )
    assert resp.status_code == 400
    resp = client.post(
        "/api/admin/users",
        json={"username": "Lea", "password": "lang-genug-1", "display_name": "Lea", "role": "moderator"},
        headers=auth(admin),
    )
    assert resp.status_code == 201 and resp.get_json()["user_id"] == "@lea:test.local"
    assert login("lea", "lang-genug-1").get_json()["role"] == "moderator"
    assert client.post("/api/admin/users", json={"username": "lea", "password": "lang-genug-1"}, headers=auth(admin)).status_code == 409
    resp = client.post("/api/admin/users/@lea:test.local/password", json={"password": "neu-und-lang"}, headers=auth(admin))
    assert resp.status_code == 200
    assert fake.password_resets[-1] == ("@lea:test.local", "neu-und-lang", True)


def test_settings_validation_and_ldap_password_write_only(env):
    _, _, client, _, auth = env
    admin = _signin(env, "boss", admin=True)
    assert client.put("/api/admin/settings", json={"page_size": 5}, headers=auth(admin)).status_code == 400
    assert client.put("/api/admin/settings", json={"deleted_display": "x"}, headers=auth(admin)).status_code == 400
    resp = client.put(
        "/api/admin/settings",
        json={"page_size": 60, "ldap": {"server": "ldaps://dc.example.org", "base_dn": "DC=example,DC=org", "bind_password": "geheim"}},
        headers=auth(admin),
    )
    data = resp.get_json()
    assert resp.status_code == 200 and data["page_size"] == 60
    assert data["ldap"]["has_bind_password"] is True
    assert "geheim" not in resp.get_data(as_text=True)
    assert client.put("/api/admin/settings", json={"ldap": {"server": "http://x"}}, headers=auth(admin)).status_code == 400


# ── Active Directory ───────────────────────────────────────────────
def _enable_ldap(env, monkeypatch, result):
    _, _, client, _, auth = env
    admin = _signin(env, "boss", admin=True)
    client.put(
        "/api/admin/settings",
        json={"ldap": {"server": "ldap://dc.example.org", "base_dn": "DC=example,DC=org", "domain": "EXAMPLE"}},
        headers=auth(admin),
    )

    def fake_auth(cfg, login, password):
        if isinstance(result, Exception):
            raise result
        return result(login, password)

    monkeypatch.setattr(ldap_auth, "authenticate", fake_auth)


def test_ldap_login_creates_account_with_group_role(env, monkeypatch):
    _, fake, _, login, _ = env

    def directory(login_name, password):
        if password != "ad-pass-1":
            return None
        return ldap_auth.LdapUser(account="max", display_name="Max Muster", groups=["CN=matrix-moderators,OU=G,DC=example,DC=org"])

    _enable_ldap(env, monkeypatch, directory)
    resp = login("EXAMPLE\\max", "ad-pass-1")
    assert resp.status_code == 200, resp.get_json()
    assert resp.get_json()["auth_method"] == "ldap"
    assert resp.get_json()["role"] == "moderator"
    assert fake.users["@max:test.local"]["displayname"] == "Max Muster"
    # Passwort im AD geändert: wird übernommen, ohne andere Geräte abzumelden
    monkeypatch.setattr(
        ldap_auth,
        "authenticate",
        lambda cfg, l, p: ldap_auth.LdapUser("max", "Max Muster", "", []) if p == "ad-pass-2" else None,
    )
    assert login("max", "ad-pass-2").status_code == 200
    assert fake.users["@max:test.local"]["password"] == "ad-pass-2"
    # Altes Passwort funktioniert nicht mehr – kein Rückfall auf das gespeicherte Synapse-Passwort
    assert login("max", "ad-pass-1").status_code == 401


def test_ldap_down_blocks_ldap_users_but_not_local_ones(env, monkeypatch):
    _, fake, _, login, _ = env
    _enable_ldap(env, monkeypatch, lambda l, p: ldap_auth.LdapUser("max", "Max", "", []))
    assert login("max", "ad-pass-1").status_code == 200
    monkeypatch.setattr(ldap_auth, "authenticate", lambda *a: (_ for _ in ()).throw(ldap_auth.LdapUnavailable("down")))
    assert login("max", "ad-pass-1").status_code == 503
    fake.add_user("anna", "pw-anna-123")
    assert login("anna", "pw-anna-123").status_code == 200


def test_ldap_never_adopts_server_admin(env, monkeypatch):
    _, fake, _, login, _ = env
    fake.add_user("root", "local-pass-1", admin=True)
    _enable_ldap(env, monkeypatch, lambda l, p: ldap_auth.LdapUser("root", "Root", "", []))
    before = fake.users["@root:test.local"]["password"]
    assert login("root", "anything-ad").status_code == 401
    assert fake.users["@root:test.local"]["password"] == before


# ── Emojis ─────────────────────────────────────────────────────────
def test_emoji_upload_validation_and_serving(env):
    _, _, client, _, auth = env
    admin = _signin(env, "boss", admin=True)
    user = _signin(env, "anna")

    def upload(token, code, data, name="a.png"):
        return client.post(
            "/api/emoji",
            data={"shortcode": code, "file": (io.BytesIO(data), name)},
            headers=auth(token),
            content_type="multipart/form-data",
        )

    assert upload(user, "party", _png()).status_code == 403
    assert upload(admin, "../evil", _png()).status_code == 400
    assert upload(admin, "svg", b"<svg onload=alert(1)>", "x.svg").status_code == 400
    assert upload(admin, "huge", _png(600)).status_code == 400
    resp = upload(admin, ":Party:", _png())
    assert resp.status_code == 201
    entry = resp.get_json()
    assert entry["shortcode"] == "party"
    assert upload(admin, "party", _png()).status_code == 409

    listing = client.get("/api/emoji", headers=auth(user)).get_json()
    assert [e["shortcode"] for e in listing] == ["party"]
    file_resp = client.get(entry["url"])
    assert file_resp.status_code == 200
    assert "sandbox" in file_resp.headers["Content-Security-Policy"]
    file_resp.close()
    assert client.get("/api/emoji/file/..").status_code == 404

    assert client.delete(f"/api/emoji/{entry['id']}", headers=auth(user)).status_code == 403
    assert client.delete(f"/api/emoji/{entry['id']}", headers=auth(admin)).status_code == 200
    assert client.get(entry["url"]).status_code == 404


# ── Push ───────────────────────────────────────────────────────────
SUB = {"endpoint": "https://push.example.org/abc", "keys": {"p256dh": "BPk", "auth": "xyz"}}


def test_push_subscribe_registers_pusher_and_gateway_delivers(env, monkeypatch):
    _, fake, client, _, auth = env
    token = _signin(env, "anna")
    assert client.post("/api/push/subscribe", json={"subscription": {"endpoint": "http://x"}}, headers=auth(token)).status_code == 400
    assert client.post("/api/push/subscribe", json={"subscription": SUB, "device_name": "Laptop"}, headers=auth(token)).status_code == 200
    pusher = fake.pushers[-1]
    assert pusher["kind"] == "http" and pusher["data"]["url"].endswith("/_matrix/push/v1/notify")

    sent = []
    monkeypatch.setattr(push_module, "webpush", lambda **kw: sent.append(kw))
    note = {
        "event_id": "$e1",
        "room_id": "!r:test.local",
        "type": "m.room.message",
        "sender": "@ben:test.local",
        "sender_display_name": "Ben",
        "room_name": "Team",
        "content": {"msgtype": "m.text", "body": "Hallo"},
        "counts": {"unread": 2},
    }
    wrong = {"notification": {**note, "devices": [{"pushkey": pusher["pushkey"], "data": {"secret": "falsch"}}]}}
    assert client.post("/_matrix/push/v1/notify", json=wrong).get_json()["rejected"] == [pusher["pushkey"]]
    assert sent == []

    right = {"notification": {**note, "devices": [{"pushkey": pusher["pushkey"], "data": pusher["data"]}]}}
    assert client.post("/_matrix/push/v1/notify", json=right).get_json()["rejected"] == []
    assert len(sent) == 1
    assert '"Ben: Hallo"' in sent[0]["data"] and sent[0]["subscription_info"]["endpoint"] == SUB["endpoint"]


def test_push_gateway_drops_expired_subscriptions(env, monkeypatch):
    _, fake, client, _, auth = env
    token = _signin(env, "anna")
    client.post("/api/push/subscribe", json={"subscription": SUB}, headers=auth(token))
    pusher = fake.pushers[-1]

    class Gone:
        status_code = 410

    def expired(**kw):
        raise push_module.WebPushException("gone", response=Gone())

    monkeypatch.setattr(push_module, "webpush", expired)
    body = {"notification": {"event_id": "$e", "room_id": "!r", "type": "m.room.message", "content": {"body": "x"},
                             "devices": [{"pushkey": pusher["pushkey"], "data": pusher["data"]}]}}
    assert client.post("/_matrix/push/v1/notify", json=body).get_json()["rejected"] == [pusher["pushkey"]]
    # Danach unbekannt → ebenfalls abgelehnt, Synapse entfernt den Pusher
    assert client.post("/_matrix/push/v1/notify", json=body).get_json()["rejected"] == [pusher["pushkey"]]


def test_do_not_disturb_suppresses_push(env, monkeypatch):
    _, fake, client, _, auth = env
    token = _signin(env, "anna")
    assert client.get("/api/auth/me", headers=auth(token)).get_json()["dnd"] is False
    assert client.put("/api/auth/me/dnd", json={"enabled": "ja"}, headers=auth(token)).status_code == 400
    assert client.put("/api/auth/me/dnd", json={"enabled": True}, headers=auth(token)).get_json() == {"dnd": True}
    assert client.get("/api/auth/me", headers=auth(token)).get_json()["dnd"] is True

    client.post("/api/push/subscribe", json={"subscription": SUB}, headers=auth(token))
    pusher = fake.pushers[-1]
    sent = []
    monkeypatch.setattr(push_module, "webpush", lambda **kw: sent.append(kw))
    body = {"notification": {"event_id": "$e", "room_id": "!r", "type": "m.room.message", "content": {"body": "x"},
                             "devices": [{"pushkey": pusher["pushkey"], "data": pusher["data"]}]}}
    # Angenommen (nicht abgelehnt, sonst entfernt Synapse den Pusher), aber nicht zugestellt
    assert client.post("/_matrix/push/v1/notify", json=body).get_json()["rejected"] == []
    assert sent == []

    assert client.put("/api/auth/me/dnd", json={"enabled": False}, headers=auth(token)).get_json() == {"dnd": False}
    client.post("/_matrix/push/v1/notify", json=body)
    assert len(sent) == 1


@pytest.mark.parametrize("path", ["/api/nope", "/api/rooms"])
def test_unknown_routes_return_json(env, path):
    _, _, client, _, _ = env
    resp = client.get(path)
    assert resp.status_code in (404, 405)
    assert "error" in resp.get_json()


# ── Namensfarben ───────────────────────────────────────────────────
def test_user_colors(env):
    _, _, client, _, auth = env
    anna = _signin(env, "anna")
    ben = _signin(env, "ben")
    assert client.get("/api/colors", headers=auth(anna)).get_json() == {}
    for bad in ("rot", 360, -1, 12.5, True):
        assert client.put("/api/colors/me", json={"hue": bad}, headers=auth(anna)).status_code == 400
    assert client.put("/api/colors/me", json={"hue": 140}, headers=auth(anna)).get_json() == {"hue": 140}
    assert client.put("/api/colors/me", json={"hue": 0}, headers=auth(ben)).get_json() == {"hue": 0}
    colors = client.get("/api/colors", headers=auth(ben)).get_json()
    assert colors == {"@anna:test.local": 140, "@ben:test.local": 0}
    assert client.put("/api/colors/me", json={"hue": None}, headers=auth(anna)).get_json() == {"hue": None}
    assert client.get("/api/colors", headers=auth(anna)).get_json() == {"@ben:test.local": 0}
    assert client.get("/api/colors").status_code == 401
