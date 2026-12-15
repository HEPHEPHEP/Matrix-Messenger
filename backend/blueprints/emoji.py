"""Eigene Emojis: Liste, Hochladen (Admins/Moderatoren), Löschen und Auslieferung.

Bilder werden mit Pillow geprüft; SVG ist nicht mehr erlaubt (Skripte in SVG wären auf der eigenen
Domain ausführbar). Dateinamen entstehen nur noch aus einer zufälligen ID.
"""

from __future__ import annotations

import io
import json
import os
import re
import time
import uuid

from flask import Blueprint, current_app, g, jsonify, request, send_from_directory
from PIL import Image, UnidentifiedImageError

import db
from security import fail, require_auth, require_role, settings

emoji_bp = Blueprint("emoji", __name__)

SHORTCODE = re.compile(r"^[a-z0-9_+-]{2,32}$")
SAFE_FILENAME = re.compile(r"^[A-Za-z0-9_+-][A-Za-z0-9_.+-]{0,119}$")
FORMATS = {"PNG": ("png", "image/png"), "GIF": ("gif", "image/gif"), "WEBP": ("webp", "image/webp"), "JPEG": ("jpg", "image/jpeg")}
MAX_BYTES = 1024 * 1024
MAX_SIDE = 512


def emoji_dir() -> str:
    path = os.path.join(settings().data_dir, "emoji", "custom")
    os.makedirs(path, exist_ok=True)
    return path


def _entry(row) -> dict:
    return {
        "id": row["id"],
        "shortcode": row["shortcode"],
        "url": f"/api/emoji/file/{row['filename']}",
        "animated": bool(row["animated"]),
        "uploaded_by": row["uploaded_by"],
    }


def migrate_legacy() -> None:
    """Übernimmt die frühere custom_emoji.json einmalig in die Datenbank."""
    legacy = os.path.join(settings().data_dir, "emoji", "custom_emoji.json")
    if not os.path.exists(legacy) or db.query_one("SELECT 1 FROM emoji LIMIT 1"):
        return
    try:
        with open(legacy, encoding="utf-8") as fh:
            items = json.load(fh)
    except (OSError, ValueError):
        return
    with db.transaction() as con:
        for item in items if isinstance(items, list) else []:
            code = str(item.get("shortcode", "")).lower()
            filename = str(item.get("filename", ""))
            if not SHORTCODE.match(code) or not SAFE_FILENAME.match(filename):
                continue
            if not os.path.exists(os.path.join(emoji_dir(), filename)):
                continue
            con.execute(
                "INSERT OR IGNORE INTO emoji (id, shortcode, filename, content_type, animated, uploaded_by, created_at)"
                " VALUES (?, ?, ?, ?, ?, ?, ?)",
                (
                    str(item.get("id") or uuid.uuid4().hex[:12]),
                    code,
                    filename,
                    str(item.get("content_type") or "image/png"),
                    1 if item.get("animated") else 0,
                    item.get("uploaded_by"),
                    int(time.time()),
                ),
            )
    os.replace(legacy, legacy + ".migriert")
    current_app.logger.info("Eigene Emojis aus custom_emoji.json übernommen")


@emoji_bp.get("")
@require_auth
def list_emoji():
    return jsonify([_entry(r) for r in db.query("SELECT * FROM emoji ORDER BY shortcode")])


@emoji_bp.post("")
@require_auth
@require_role("admin", "moderator")
def add_emoji():
    upload = request.files.get("file")
    shortcode = request.form.get("shortcode", "").strip().strip(":").lower().replace(" ", "_")
    if not SHORTCODE.match(shortcode):
        fail(400, "Kürzel: 2–32 Zeichen aus a–z, 0–9, _ + -")
    if upload is None:
        fail(400, "Keine Datei hochgeladen")
    data = upload.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        fail(400, "Die Datei ist größer als 1 MB")
    try:
        image = Image.open(io.BytesIO(data))
        image.verify()
        image = Image.open(io.BytesIO(data))
    except (UnidentifiedImageError, OSError, ValueError):
        fail(400, "Die Datei ist kein gültiges Bild (PNG, GIF, WebP oder JPEG)")
    if image.format not in FORMATS:
        fail(400, "Erlaubt sind PNG, GIF, WebP und JPEG")
    if image.width > MAX_SIDE or image.height > MAX_SIDE:
        fail(400, f"Das Bild darf höchstens {MAX_SIDE}×{MAX_SIDE} Pixel groß sein")
    if db.query_one("SELECT 1 FROM emoji WHERE shortcode = ?", (shortcode,)):
        fail(409, f":{shortcode}: gibt es bereits")

    ext, content_type = FORMATS[image.format]
    emoji_id = uuid.uuid4().hex[:12]
    filename = f"{emoji_id}.{ext}"
    with open(os.path.join(emoji_dir(), filename), "wb") as fh:
        fh.write(data)
    animated = bool(getattr(image, "is_animated", False))
    with db.transaction() as con:
        con.execute(
            "INSERT INTO emoji (id, shortcode, filename, content_type, animated, uploaded_by, created_at)"
            " VALUES (?, ?, ?, ?, ?, ?, ?)",
            (emoji_id, shortcode, filename, content_type, 1 if animated else 0, g.user_id, int(time.time())),
        )
    return jsonify(_entry(db.query_one("SELECT * FROM emoji WHERE id = ?", (emoji_id,)))), 201


@emoji_bp.delete("/<emoji_id>")
@require_auth
@require_role("admin", "moderator")
def delete_emoji(emoji_id: str):
    row = db.query_one("SELECT * FROM emoji WHERE id = ?", (emoji_id,))
    if row is None:
        fail(404, "Emoji nicht gefunden")
    if g.role != "admin" and row["uploaded_by"] != g.user_id:
        fail(403, "Moderatoren können nur selbst hochgeladene Emojis löschen")
    with db.transaction() as con:
        con.execute("DELETE FROM emoji WHERE id = ?", (emoji_id,))
    path = os.path.join(emoji_dir(), row["filename"])
    if SAFE_FILENAME.match(row["filename"]):
        try:
            os.remove(path)
        except FileNotFoundError:
            pass
        except OSError:
            current_app.logger.warning("Emoji-Datei %s konnte nicht gelöscht werden", path)
    return jsonify({"status": "ok"})


@emoji_bp.get("/file/<filename>")
def serve_emoji(filename: str):
    if not SAFE_FILENAME.match(filename):
        fail(404, "Nicht gefunden")
    response = send_from_directory(emoji_dir(), filename, max_age=31536000)
    response.headers["Content-Security-Policy"] = "default-src 'none'; sandbox"
    response.headers["X-Content-Type-Options"] = "nosniff"
    return response
