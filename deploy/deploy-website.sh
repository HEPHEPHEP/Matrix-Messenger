#!/usr/bin/env bash
# Baut die Produktseite (website/) und lädt sie auf den Webserver nach /var/www/mm-website.
#
#   ./deploy/deploy-website.sh [domain] [benutzer@host]     (Standard: mm.pliete.it)
#   Probelauf ohne Hochladen: DRY_RUN=1 ./deploy/deploy-website.sh
#
# Die Live-Demo unter /demo/ kommt getrennt mit deploy/deploy-demo.sh auf den Server.
# Einmalig bzw. bei Änderungen am Caddy-Block:
#   1. DNS: A-/AAAA-Eintrag der Domain auf den Server zeigen lassen.
#   2. ./deploy/caddy-block.sh <domain>  (trägt Produktseite und /demo/ in /etc/caddy/Caddyfile ein)
set -euo pipefail
DOMAIN="${1:-mm.pliete.it}"
# Ziel-Server: zweites Argument, sonst DEPLOY_TARGET, sonst deploy/target.local (eine Zeile benutzer@host, nicht im Repository)
TARGET="${2:-${DEPLOY_TARGET:-$(head -n1 "$(dirname "$0")/target.local" 2>/dev/null | tr -d '\r' || true)}}"
[[ "$TARGET" =~ ^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+$ ]] || { echo "Ziel-Server fehlt oder ist ungültig (benutzer@host): als zweites Argument, in DEPLOY_TARGET oder in deploy/target.local angeben." >&2; exit 1; }
[[ "$DOMAIN" =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ ]] || { echo "Ungültige Domain: $DOMAIN" >&2; exit 1; }
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIST="$ROOT/website/dist"

echo "→ Bauen ($DOMAIN)"
SITE_DOMAIN="$DOMAIN" node "$ROOT/website/build.mjs"
[[ -f "$DIST/index.html" && -f "$DIST/404.html" && -f "$DIST/assets/site.css" ]] || { echo "website/dist/ ist unvollständig." >&2; exit 1; }
grep -q "https://$DOMAIN/" "$DIST/index.html" || { echo "website/dist/ wurde für eine andere Domain gebaut." >&2; exit 1; }

if [[ "${DRY_RUN:-0}" == 1 ]]; then echo "Probelauf (DRY_RUN=1): nichts hochgeladen. Inhalt: $DIST"; exit 0; fi

echo "→ Hochladen"
tar -C "$DIST" -czf - . | ssh "$TARGET" 'set -e; rm -rf /tmp/mm-website-new; mkdir /tmp/mm-website-new; tar -C /tmp/mm-website-new -xzf -'

echo "→ Auf dem Server austauschen"
ssh "$TARGET" 'set -e
  sudo mkdir -p /var/www; sudo rm -rf /var/www/mm-website.alt; [ -d /var/www/mm-website ] && sudo mv /var/www/mm-website /var/www/mm-website.alt
  sudo mv /tmp/mm-website-new /var/www/mm-website && sudo chown -R root:root /var/www/mm-website && sudo chmod -R u=rwX,go=rX /var/www/mm-website
  echo "Dateien auf dem Server: $(sudo find /var/www/mm-website -type f | wc -l)"'

if ssh "$TARGET" "grep -q '/var/www/mm-website' /etc/caddy/Caddyfile"; then
  echo "Fertig: https://$DOMAIN/"
else
  echo
  echo "Caddy liefert die Produktseite noch nicht aus. Einmalig: ./deploy/caddy-block.sh $DOMAIN"
fi
