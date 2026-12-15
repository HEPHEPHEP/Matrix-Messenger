#!/usr/bin/env bash
# ────────────────────────────────────────────────────────────────
# Matrix Messenger – Einrichtung (Linux/macOS)
#   ./setup.sh
#
# Legt an, was noch fehlt – Vorhandenes bleibt unverändert:
#   .env                    aus .env.example, mit zufälligem Datenbank-Passwort
#   config/homeserver.yaml  aus config/homeserver.template.yaml, mit eigenen Geheimnissen
#   nginx/ssl/*.pem         selbst signiertes Zertifikat (nur für Tests)
# ────────────────────────────────────────────────────────────────
set -euo pipefail
cd "$(dirname "$0")"

secret() { openssl rand -hex "${1:-32}"; }
env_get() { sed -n "s/^$1=//p" .env | tail -n1 | tr -d '\r'; }
env_set() {
  if grep -q "^$1=" .env; then
    local tmp; tmp="$(mktemp)"
    awk -v k="$1" -v v="$2" 'BEGIN { FS = OFS = "=" } $1 == k { print k "=" v; next } { print }' .env > "$tmp" && cat "$tmp" > .env && rm -f "$tmp"
  else
    printf '%s=%s\n' "$1" "$2" >> .env
  fi
}

command -v openssl >/dev/null || { echo "[!] openssl wird benötigt." >&2; exit 1; }

echo "=== Matrix Messenger – Einrichtung ==="

if [ ! -f .env ]; then
  cp .env.example .env
  chmod 600 .env
  echo "[+] .env aus .env.example angelegt."
else
  echo "[i] .env ist schon vorhanden."
fi

if [ -z "$(env_get POSTGRES_PASSWORD)" ]; then
  env_set POSTGRES_PASSWORD "$(secret 24)"
  echo "[+] Zufälliges Datenbank-Passwort in .env eingetragen."
elif [ "$(env_get POSTGRES_PASSWORD)" = "change_me_in_production" ]; then
  echo "[!] POSTGRES_PASSWORD ist noch das Beispiel-Passwort – für eine neue Installation ein eigenes eintragen."
fi

SERVER_NAME="$(env_get SERVER_NAME)"; SERVER_NAME="${SERVER_NAME:-localhost}"
PUBLIC_URL="$(env_get PUBLIC_URL)"; PUBLIC_URL="${PUBLIC_URL:-https://$SERVER_NAME}"
SUBNET="$(env_get DOCKER_SUBNET)"; SUBNET="${SUBNET:-172.29.77.0/24}"

if [ ! -f config/homeserver.yaml ]; then
  # Werte enthalten nur [0-9a-zA-Z.:/-] – sicher für sed mit | als Trenner
  sed -e "s|__SERVER_NAME__|$SERVER_NAME|g" \
      -e "s|__PUBLIC_BASEURL__|${PUBLIC_URL%/}/|g" \
      -e "s|__POSTGRES_PASSWORD__|$(env_get POSTGRES_PASSWORD)|g" \
      -e "s|__DOCKER_SUBNET__|$SUBNET|g" \
      -e "s|__REGISTRATION_SHARED_SECRET__|$(secret)|g" \
      -e "s|__MACAROON_SECRET_KEY__|$(secret)|g" \
      -e "s|__FORM_SECRET__|$(secret)|g" \
      config/homeserver.template.yaml > config/homeserver.yaml
  chmod 644 config/homeserver.yaml
  echo "[+] config/homeserver.yaml erzeugt (Servername: $SERVER_NAME)."
else
  echo "[i] config/homeserver.yaml ist schon vorhanden."
  if ! grep -Eq '^enable_authenticated_media:[[:space:]]*true' config/homeserver.yaml || ! grep -q '^ip_range_whitelist:' config/homeserver.yaml; then
    echo "[!] Für Version 2 bitte in config/homeserver.yaml ergänzen (siehe config/homeserver.template.yaml):"
    echo "      enable_authenticated_media: true"
    echo "      ip_range_whitelist: [\"$SUBNET\"]   (Push-Benachrichtigungen)"
  fi
  if ! grep -Eq '^[[:space:]]+msc3026_enabled:[[:space:]]*true' config/homeserver.yaml; then
    echo "[!] Für den Status „Nicht stören“ in config/homeserver.yaml ergänzen:"
    echo "      experimental_features:"
    echo "        msc3026_enabled: true"
  fi
fi

mkdir -p nginx/ssl
if [ ! -f nginx/ssl/fullchain.pem ]; then
  openssl req -x509 -nodes -days 825 -newkey rsa:2048 \
    -keyout nginx/ssl/privkey.pem -out nginx/ssl/fullchain.pem \
    -subj "/CN=$SERVER_NAME" -addext "subjectAltName=DNS:$SERVER_NAME" 2>/dev/null
  chmod 600 nginx/ssl/privkey.pem
  echo "[+] Selbst signiertes Zertifikat für $SERVER_NAME erstellt (nur zum Testen)."
else
  echo "[i] Zertifikat ist schon vorhanden."
fi

echo
echo "Nächste Schritte:"
echo "  1. Starten:        docker compose up -d --build"
echo "  2. Admin anlegen:  ./create-admin.sh"
echo "  3. Im Browser:     $PUBLIC_URL"
