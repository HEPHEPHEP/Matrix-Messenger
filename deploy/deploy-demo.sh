#!/usr/bin/env bash
# Baut die Demo des Matrix Messengers (statische Dateien) und lädt sie auf den Webserver nach /var/www/mm-demo.
#
#   ./deploy/deploy-demo.sh [domain] [benutzer@host]     (Standard: mm.pliete.it)
#   Probelauf ohne Hochladen: DRY_RUN=1 ./deploy/deploy-demo.sh
#   Ohne neuen Build, wenn frontend/dist-demo schon aktuell ist: SKIP_BUILD=1 ./deploy/deploy-demo.sh
#
# Die Produktseite unter / kommt getrennt mit deploy/deploy-website.sh auf den Server.
# Einmalig bzw. bei Änderungen am Caddy-Block:
#   1. DNS: A-/AAAA-Eintrag der Domain auf den Server zeigen lassen.
#   2. ./deploy/caddy-block.sh <domain>  (trägt Produktseite und /demo/ in /etc/caddy/Caddyfile ein)
set -euo pipefail
DOMAIN="${1:-mm.pliete.it}"
# Ziel-Server: zweites Argument, sonst DEPLOY_TARGET, sonst deploy/target.local (eine Zeile benutzer@host, nicht im Repository)
TARGET="${2:-${DEPLOY_TARGET:-$(head -n1 "$(dirname "$0")/target.local" 2>/dev/null | tr -d '\r' || true)}}"
[[ "$TARGET" =~ ^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+$ ]] || { echo "Ziel-Server fehlt oder ist ungültig (benutzer@host): als zweites Argument, in DEPLOY_TARGET oder in deploy/target.local angeben." >&2; exit 1; }
[[ "$DOMAIN" =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ ]] || { echo "Ungültige Domain: $DOMAIN" >&2; exit 1; }
FRONTEND="$(cd "$(dirname "$0")/../frontend" && pwd)"
DIST="$FRONTEND/dist-demo"

if [[ "${SKIP_BUILD:-0}" != 1 ]]; then
  echo "→ Bauen"
  (cd "$FRONTEND" && npm run --silent build:demo)
fi
[[ -f "$DIST/index.html" && -f "$DIST/theme.js" ]] || { echo "dist-demo/ ist unvollständig – zuerst bauen." >&2; exit 1; }
grep -q 'src="/demo/assets/' "$DIST/index.html" || { echo "dist-demo/ wurde nicht für /demo/ gebaut (npm run build:demo)." >&2; exit 1; }
ls "$DIST"/assets/backend-*.js >/dev/null 2>&1 || { echo "Der simulierte Server fehlt in dist-demo/ – kein Demo-Build?" >&2; exit 1; }
[[ ! -e "$DIST/sw.js" ]] || { echo "dist-demo/ enthält einen Service Worker – das ist kein Demo-Build." >&2; exit 1; }

if [[ "${DRY_RUN:-0}" == 1 ]]; then echo "Probelauf (DRY_RUN=1): nichts hochgeladen. Inhalt: $DIST"; exit 0; fi

echo "→ Hochladen"
tar -C "$DIST" -czf - . | ssh "$TARGET" 'set -e; rm -rf /tmp/mm-demo-new; mkdir /tmp/mm-demo-new; tar -C /tmp/mm-demo-new -xzf -'

echo "→ Auf dem Server austauschen"
ssh "$TARGET" 'set -e
  sudo mkdir -p /var/www; sudo rm -rf /var/www/mm-demo.alt; [ -d /var/www/mm-demo ] && sudo mv /var/www/mm-demo /var/www/mm-demo.alt
  sudo mv /tmp/mm-demo-new /var/www/mm-demo && sudo chown -R root:root /var/www/mm-demo && sudo chmod -R u=rwX,go=rX /var/www/mm-demo
  echo "Dateien auf dem Server: $(sudo find /var/www/mm-demo -type f | wc -l)"'

if ssh "$TARGET" "grep -q '/var/www/mm-demo' /etc/caddy/Caddyfile"; then
  echo "Fertig: https://$DOMAIN/demo/"
else
  echo
  echo "Caddy liefert die Demo noch nicht aus. Einmalig: ./deploy/caddy-block.sh $DOMAIN"
fi
