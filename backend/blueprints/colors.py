"""Namensfarben: Jeder wählt im Profil einen Farbton für Namen und Avatar; alle sehen ihn."""

from __future__ import annotations

from flask import Blueprint, g, jsonify

import db
from security import fail, json_body, require_auth

colors_bp = Blueprint("colors", __name__)


@colors_bp.get("")
@require_auth
def list_colors():
    return jsonify(db.user_colors())


@colors_bp.put("/me")
@require_auth
def set_my_color():
    """Farbton 0–359 setzen; null stellt wieder auf die automatische Farbe zurück."""
    hue = json_body().get("hue")
    if hue is not None and (isinstance(hue, bool) or not isinstance(hue, int) or not 0 <= hue <= 359):
        fail(400, "„hue“ muss eine ganze Zahl von 0 bis 359 oder null sein")
    db.set_user_color(g.user_id, hue)
    return jsonify({"hue": hue})
