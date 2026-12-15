#!/usr/bin/env bash
# ────────────────────────────────────────────────────────────────
# Matrix Messenger – Administrator anlegen und Admin-Token für das Backend eintragen
#   ./create-admin.sh [benutzername]          (Standard: admin)
# Voraussetzung: docker compose up -d läuft. Fragt nach dem Passwort (leer = zufällig erzeugen).
# Der Benutzer wird Synapse-Administrator und damit beim ersten Anmelden auch Administrator im Messenger.
# ────────────────────────────────────────────────────────────────
set -euo pipefail
cd "$(dirname "$0")"
USERNAME="${1:-admin}"
[[ "$USERNAME" =~ ^[a-z0-9._=/-]+$ ]] || { echo "[!] Benutzername darf nur a-z, 0-9 und . _ = / - enthalten." >&2; exit 1; }

docker compose exec -T synapse curl -fsS http://localhost:8008/health >/dev/null 2>&1 \
  || { echo "[!] Synapse antwortet nicht. Zuerst starten: docker compose up -d --build" >&2; exit 1; }

read -rsp "Passwort für '$USERNAME' (leer = zufällig erzeugen): " PASSWORD; echo
GENERATED=0
if [ -z "$PASSWORD" ]; then PASSWORD="$(openssl rand -hex 12)"; GENERATED=1; fi

echo "[1/3] Lege '$USERNAME' an …"
if ! OUT="$(docker compose exec -T synapse register_new_matrix_user -u "$USERNAME" -p "$PASSWORD" -a -c /data/homeserver.yaml http://localhost:8008 2>&1)"; then
  if grep -qi "already taken\|User ID already" <<<"$OUT"; then
    echo "      '$USERNAME' gibt es schon – es wird nur ein neuer Token geholt."
  else
    echo "[!] Anlegen fehlgeschlagen: $OUT" >&2; exit 1
  fi
fi

echo "[2/3] Hole den Admin-Token …"
# Anmeldung im Container (dort gibt es Python); das Passwort geht über stdin, nicht über die Kommandozeile
TOKEN="$(printf '%s' "$PASSWORD" | docker compose exec -T synapse python3 -c '
import json, sys, urllib.request
body = json.dumps({"type": "m.login.password", "identifier": {"type": "m.id.user", "user": sys.argv[1]},
                   "password": sys.stdin.read(), "initial_device_display_name": "Matrix Messenger Backend"}).encode()
req = urllib.request.Request("http://localhost:8008/_matrix/client/v3/login", data=body, headers={"Content-Type": "application/json"})
try:
    print(json.load(urllib.request.urlopen(req, timeout=15)).get("access_token", ""))
except Exception as exc:
    sys.stderr.write(f"{exc}\n")
' "$USERNAME")" || true
[ -n "$TOKEN" ] || { echo "[!] Anmeldung fehlgeschlagen (falsches Passwort?)" >&2; exit 1; }

echo "[3/3] Trage den Token in .env ein und starte das Backend neu …"
if grep -q '^SYNAPSE_ADMIN_TOKEN=' .env; then
  TMP="$(mktemp)"; awk -v t="$TOKEN" '/^SYNAPSE_ADMIN_TOKEN=/ { print "SYNAPSE_ADMIN_TOKEN=" t; next } { print }' .env > "$TMP" && cat "$TMP" > .env && rm -f "$TMP"
else
  printf 'SYNAPSE_ADMIN_TOKEN=%s\n' "$TOKEN" >> .env
fi
# "up -d" statt "restart": nur so übernimmt der Container die geänderte .env
docker compose up -d backend >/dev/null

echo
echo "Fertig. Anmelden im Messenger als '$USERNAME'."
[ "$GENERATED" = 1 ] && echo "Erzeugtes Passwort (bitte notieren, wird nicht gespeichert): $PASSWORD"
exit 0
