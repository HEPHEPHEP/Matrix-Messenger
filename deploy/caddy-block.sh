#!/usr/bin/env bash
# Trägt den Block für mm.pliete.it (Produktseite und Live-Demo unter /demo/) in /etc/caddy/Caddyfile ein
# oder ersetzt den vorhandenen Block derselben Domain. Alle anderen Sites in der Datei bleiben unverändert.
#
#   ./deploy/caddy-block.sh [domain] [benutzer@host]        (Standard: mm.pliete.it)
#   Nur Unterschied anzeigen und prüfen, nichts ändern: CHECK_ONLY=1 ./deploy/caddy-block.sh
#
# Ablauf auf dem Server: neue Datei bauen → Unterschied anzeigen → "caddy validate" → erst dann Sicherung anlegen,
# austauschen und Caddy neu laden. Ist die Prüfung nicht erfolgreich, bleibt alles, wie es war.
# Ersetzt wird ab der Zeile "<domain> {" samt der Kommentarzeilen direkt darüber bis zur nächsten Zeile "}".
set -euo pipefail
DOMAIN="${1:-mm.pliete.it}"
# Ziel-Server: zweites Argument, sonst DEPLOY_TARGET, sonst deploy/target.local (eine Zeile benutzer@host, nicht im Repository)
TARGET="${2:-${DEPLOY_TARGET:-$(head -n1 "$(dirname "$0")/target.local" 2>/dev/null | tr -d '\r' || true)}}"
[[ "$TARGET" =~ ^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+$ ]] || { echo "Ziel-Server fehlt oder ist ungültig (benutzer@host): als zweites Argument, in DEPLOY_TARGET oder in deploy/target.local angeben." >&2; exit 1; }
[[ "$DOMAIN" =~ ^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ ]] || { echo "Ungültige Domain: $DOMAIN" >&2; exit 1; }
HERE="$(cd "$(dirname "$0")" && pwd)"
CHECK=0; if [[ "${CHECK_ONLY:-0}" == 1 ]]; then CHECK=1; fi

sed "s/SITE_DOMAIN/$DOMAIN/g" "$HERE/Caddyfile.mm" | ssh "$TARGET" 'cat > /tmp/mm-block.caddy'
ssh "$TARGET" "DOMAIN=$DOMAIN CHECK=$CHECK bash -s" <<'REMOTE'
set -euo pipefail
CF=/etc/caddy/Caddyfile
NEW=/tmp/mm-Caddyfile.neu   # bleibt zur Kontrolle liegen und wird beim nächsten Lauf überschrieben
awk -v dom="$DOMAIN" -v newf=/tmp/mm-block.caddy '
  BEGIN { while ((getline l < newf) > 0) nb = nb l "\n" }
  { line[NR] = $0 }
  END {
    start = 0
    for (i = 1; i <= NR; i++) if (line[i] == dom " {") { start = i; break }
    if (!start) { for (i = 1; i <= NR; i++) print line[i]; printf "\n%s", nb; exit 0 }
    s = start; while (s > 1 && line[s-1] ~ /^#/) s--
    e = start; while (e <= NR && line[e] != "}") e++
    if (e > NR) { print "Ende des Blocks \"" dom " {\" nicht gefunden" > "/dev/stderr"; exit 3 }
    for (i = 1; i < s; i++) print line[i]
    printf "%s", nb
    for (i = e + 1; i <= NR; i++) print line[i]
  }' "$CF" > "$NEW"

if cmp -s "$CF" "$NEW"; then echo "Der Block für $DOMAIN ist schon aktuell."; exit 0; fi
echo "Änderungen an $CF:"
diff -u "$CF" "$NEW" || true
echo
sudo caddy validate --adapter caddyfile --config "$NEW" 2>&1 | grep -v '^{"level":"info"' | tail -4
if [ "$CHECK" = 1 ]; then echo "Nur geprüft (CHECK_ONLY=1): Die neue Fassung ist gültig, geändert wurde nichts."; exit 0; fi
BACKUP="$CF.vor-mm-$(date +%Y%m%d%H%M%S)"
sudo cp -p "$CF" "$BACKUP"
sudo install -m 644 -o root -g root "$NEW" "$CF"
sudo systemctl reload caddy
echo "Caddy neu geladen. Sicherung der vorherigen Fassung: $BACKUP"
REMOTE
