"""Matrix Messenger – schlankes API-Backend.

Der Client spricht für Chat, Räume, Profile, Medien und Anrufe direkt mit Synapse. Dieses Backend
übernimmt nur, was dort fehlt: Anmeldung (lokal oder Active Directory), Rollen und Verwaltung,
Richtlinien beim Anlegen/Löschen von Räumen, eigene Emojis und das Push-Gateway.
"""

from __future__ import annotations

import logging

from flask import Flask, jsonify
from werkzeug.exceptions import HTTPException

import db
from blueprints.admin import admin_bp
from blueprints.auth import auth_bp
from blueprints.colors import colors_bp
from blueprints.emoji import emoji_bp, migrate_legacy
from blueprints.push import gateway_bp, init_vapid, push_bp
from blueprints.rooms import rooms_bp
from config import Settings, load_settings
from security import ApiError
from synapse import Synapse, SynapseError, TokenCache

SYNAPSE_MESSAGES = {
    "M_FORBIDDEN": "Dafür fehlt die Berechtigung",
    "M_LIMIT_EXCEEDED": "Zu viele Anfragen – bitte kurz warten",
    "M_USER_IN_USE": "Dieser Benutzername ist bereits vergeben",
    "M_INVALID_USERNAME": "Ungültiger Benutzername",
    "M_WEAK_PASSWORD": "Das Passwort ist zu schwach",
    "M_NOT_FOUND": "Nicht gefunden",
    "M_UNKNOWN_TOKEN": "Sitzung abgelaufen – bitte neu anmelden",
    "M_NOT_CONFIGURED": "Die Serververwaltung ist nicht eingerichtet (SYNAPSE_ADMIN_TOKEN fehlt)",
    "M_UNREACHABLE": "Der Matrix-Server ist nicht erreichbar",
}


def create_app(config: Settings | None = None) -> Flask:
    cfg = config or load_settings()
    app = Flask(__name__, static_folder=None)
    app.config["MAX_CONTENT_LENGTH"] = 2 * 1024 * 1024  # nur Emoji-Uploads; Dateien gehen direkt an Synapse
    app.json.ensure_ascii = False
    if not app.debug:
        logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")

    db.init(cfg.data_dir)
    app.extensions["settings"] = cfg
    app.extensions["synapse"] = Synapse(cfg.synapse_url, cfg.synapse_admin_token, cfg.server_name)
    app.extensions["token_cache"] = TokenCache(cfg.token_cache_seconds)

    app.register_blueprint(auth_bp, url_prefix="/api/auth")
    app.register_blueprint(rooms_bp, url_prefix="/api/rooms")
    app.register_blueprint(admin_bp, url_prefix="/api/admin")
    app.register_blueprint(emoji_bp, url_prefix="/api/emoji")
    app.register_blueprint(colors_bp, url_prefix="/api/colors")
    app.register_blueprint(push_bp, url_prefix="/api/push")
    app.register_blueprint(gateway_bp)

    @app.get("/api/health")
    def health():
        return jsonify({"status": "ok"})

    @app.errorhandler(ApiError)
    def api_error(exc: ApiError):
        return jsonify({"error": exc.message}), exc.status

    @app.errorhandler(SynapseError)
    def synapse_error(exc: SynapseError):
        status = exc.status if 400 <= exc.status < 500 else 502
        if exc.errcode == "M_NOT_CONFIGURED":
            status = 503
        message = SYNAPSE_MESSAGES.get(exc.errcode) or exc.error
        if status >= 500:
            app.logger.warning("Synapse-Fehler: %s", exc)
        return jsonify({"error": message, "errcode": exc.errcode}), status

    @app.errorhandler(HTTPException)
    def http_error(exc: HTTPException):
        messages = {404: "Nicht gefunden", 405: "Methode nicht erlaubt", 413: "Die Datei ist zu groß"}
        return jsonify({"error": messages.get(exc.code or 500, exc.description)}), exc.code

    @app.errorhandler(Exception)
    def unexpected(exc: Exception):
        app.logger.exception("Unerwarteter Fehler")
        return jsonify({"error": "Interner Fehler"}), 500

    with app.app_context():
        migrate_legacy()
        try:
            init_vapid()
        except Exception:  # noqa: BLE001 – Push ist optional, der Rest soll trotzdem laufen
            app.logger.exception("VAPID-Schlüssel konnten nicht geladen werden – Push ist deaktiviert")

    return app


if __name__ == "__main__":
    create_app().run(host="0.0.0.0", port=5000, debug=True)
