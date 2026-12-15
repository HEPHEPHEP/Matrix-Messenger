# Matrix Messenger

Selbst gehosteter Team-Messenger auf Basis des Matrix-Protokolls (Synapse) – mit Web-Oberfläche,
Ende-zu-Ende-Verschlüsselung, Sprachkanälen mit Bildschirmfreigabe, Benutzerverwaltung und optionaler
Anmeldung per Active Directory.

**Live-Demo:** https://mm.pliete.it/demo/ – läuft vollständig im Browser mit erfundenen Daten.

## Funktionen

- Gruppenchats, Direktnachrichten und persönliche Notizen; Einladungen annehmen oder ablehnen
- Ende-zu-Ende-Verschlüsselung (Olm/Megolm wie im Matrix-Standard, mit der Krypto-Bibliothek von matrix.org):
  Direktnachrichten und Notizen immer, Gruppenchats voreingestellt, Sprachkanäle auf Wunsch; Bilder und Dateien
  werden im Browser verschlüsselt. Schlüsselsicherung auf dem Server mit Wiederherstellungsschlüssel
- Antworten, Bearbeiten, Löschen, Reaktionen, Erwähnungen (`@Name` mit Vervollständigung), Markdown
- Bilder und Dateien hochladen (mit Fortschritt), Bildvorschau mit Vollbildansicht
- Ungelesen-Zähler, Markierung „Neue Nachrichten“, Lesebestätigungen, Tipp-Anzeige
- Suche im Raum, Raumverzeichnis („Räume entdecken“), Raumeinstellungen, Raumbild
- Sprachkanäle (WebRTC, direkte Verbindungen zwischen den Teilnehmern) mit Stummschalten, Sprecher-Anzeige und
  Bildschirmfreigabe; in verschlüsselten Sprachkanälen läuft auch der Verbindungsaufbau verschlüsselt
- Anwesenheit und eigener Status (Online, Nicht stören, Abwesend, Unsichtbar), eigene Emojis,
  Push-Benachrichtigungen (Web Push)
- Räume stummschalten: nur noch Erwähnungen benachrichtigen (Push-Regeln, gilt auf allen Geräten)
- Rollen Benutzer / Moderator / Administrator; Verwaltung von Konten, Rollen und Einstellungen
- Anmeldung mit Synapse-Konto oder per Active Directory/LDAP (Konten entstehen bei der ersten Anmeldung)
- Helles, dunkles und System-Design; als App installierbar (PWA); für Smartphones angepasst

## Aufbau

```
Browser ──HTTPS──> nginx ──┬── /            Web-Oberfläche (React, im Image gebaut)
                           ├── /_matrix/    Synapse (Matrix-Client-API, Medien)
                           └── /api/        Backend (Flask)
                                              │
                             Synapse ─────────┘  Push-Gateway (nur im Docker-Netz)
                             PostgreSQL
```

- **frontend/** – React 19 + TypeScript, gebaut mit Vite. Spricht direkt mit der Matrix-Client-API
  (Sync, Nachrichten, Medien) und nur für Messenger-eigene Funktionen mit dem Backend.
- **backend/** – schlanke Flask-API: Anmeldung (Synapse oder AD), Rollen und Einstellungen (SQLite),
  Benutzerverwaltung über die Synapse-Admin-API, Räume mit passenden Berechtigungen, eigene Emojis,
  Push-Gateway für Synapse und Web Push. Prüft jeden Zugriff mit dem Matrix-Token des Benutzers.
- **config/** – Synapse-Konfiguration (`homeserver.yaml` wird aus der Vorlage erzeugt).
- **nginx/** – Reverse Proxy mit TLS, Sicherheits-Headern und Cache-Regeln.
- **website/** – Produktseite für mm.pliete.it (statisches HTML/CSS, `node website/build.mjs` baut nach `website/dist/`).
- **deploy/** – Bereitstellung von Produktseite und Demo auf einem Webserver mit Caddy.

## Einrichtung

Voraussetzung: Docker mit Compose (unter Windows Docker Desktop).

Zuerst Servername und Adresse festlegen: `.env.example` nach `.env` kopieren und dort `SERVER_NAME` und
`PUBLIC_URL` eintragen. Der Servername ist Teil jeder Benutzer-ID und später nicht mehr änderbar; ohne Anpassung
läuft alles unter `localhost`.

```powershell
.\setup.ps1                     # Windows (oder setup.bat per Doppelklick)
```
```bash
./setup.sh                      # Linux/macOS
```

Das Skript übernimmt eine vorhandene `.env` (sonst legt es sie aus `.env.example` an), trägt ein zufälliges
Datenbank-Passwort ein und erzeugt `config/homeserver.yaml` mit eigenen Geheimnissen sowie ein selbst signiertes
Zertifikat für Tests. Vorhandene Dateien ändert es nicht: Wer den Servername nachträglich ändern will, muss
`config/homeserver.yaml` und `nginx/ssl/*.pem` vor dem ersten Start löschen und das Skript erneut ausführen.

```bash
docker compose up -d --build    # starten
./create-admin.sh               # bzw. .\create-admin.ps1 – ersten Administrator anlegen
```

`create-admin` fragt nach einem Passwort (leer = zufällig), legt den Benutzer als Synapse-Administrator an und
trägt einen Admin-Token für das Backend in `.env` ein. Danach im Browser unter `PUBLIC_URL` anmelden; weitere
Benutzer legt man in der Verwaltung an.

Für den Betrieb im Internet:

- echtes Zertifikat nach `nginx/ssl/fullchain.pem` und `nginx/ssl/privkey.pem` (z. B. Let's Encrypt) und in
  `nginx/nginx.conf` die Zeile `Strict-Transport-Security` aktivieren
- für Sprachkanäle über verschiedene Netze einen TURN-Server einrichten (`turn_uris` und `turn_shared_secret`
  in `config/homeserver.yaml`)
- Active Directory unter Verwaltung → Active Directory einstellen (oder `AD_*` in `.env`)

### Umstieg von Version 1

- `docker compose up -d --build` übernimmt die vorhandenen Volumes (Synapse, PostgreSQL, eigene Emojis).
- In der vorhandenen `config/homeserver.yaml` `enable_authenticated_media: true` setzen und
  `ip_range_whitelist: ["172.29.77.0/24"]` ergänzen (Push); `setup` weist darauf hin.
- Für den Status „Nicht stören“ dort außerdem `experimental_features: {msc3026_enabled: true}` eintragen.
- Die alte `config/homeserver.yaml` lag mit Geheimnissen im Repository. Sie wird nicht mehr versioniert;
  `registration_shared_secret`, `macaroon_secret_key` und `form_secret` sollten neu erzeugt werden
  (ein neuer `macaroon_secret_key` meldet alle Geräte ab).
- Rollen werden beim ersten Anmelden neu ermittelt: Synapse-Administratoren werden Administratoren,
  AD-Benutzer erhalten die Rolle ihrer Gruppe; Moderatoren vergibt man in der Verwaltung.
- Ende-zu-Ende-Verschlüsselung braucht keine Änderung an Synapse. Die Content-Security-Policy in `nginx/nginx.conf`
  erlaubt dafür jetzt WebAssembly (`'wasm-unsafe-eval'`); ein eigener Reverse Proxy braucht denselben Eintrag.
  Bestehende Räume bleiben unverschlüsselt, bis ein Raum-Admin die Verschlüsselung in den Raumeinstellungen
  einschaltet; neue Direktnachrichten sind sofort verschlüsselt.

## Entwicklung

```bash
# Backend (Python 3.13)
cd backend
pip install -r requirements-dev.txt
pytest

# Web-Oberfläche (Node 24)
cd frontend
npm install
npm run dev          # http://localhost:5173 – leitet /_matrix und /api an localhost:8008 bzw. :5000 weiter
npm run dev:demo     # Demo ohne Server
npm test             # Unit-Tests (Vitest)
npm run build        # Typprüfung + Produktions-Build nach dist/
```

## Demo

`npm run build:demo` baut eine eigenständige Fassung nach `frontend/dist-demo/` (Basis `/demo/`). Darin ersetzt ein
simulierter Server im Browser Synapse und das Backend: erfundene Personen antworten, tippen, reagieren und
betreten Sprachkanäle. Änderungen bleiben im Browser des Besuchers (localStorage/IndexedDB) und lassen sich über
„Demo zurücksetzen“ verwerfen. Die normale Fassung enthält keinen Demo-Code.

Auch die Verschlüsselung ist in der Demo echt: Jede erfundene Person hat ein eigenes Gerät mit eigenen Schlüsseln
(`frontend/src/demo/simcrypto.ts`); Direktnachrichten, Notizen und der Raum „Ärzte“ liegen im simulierten Server nur
als Geheimtext vor. Geteilte Bildschirme der erfundenen Personen zeichnet die Demo selbst (`DemoScreen.tsx`).

Bereitstellen auf dem Webserver (Caddy) – Produktseite unter `/`, Demo unter `/demo/`:

```bash
./deploy/caddy-block.sh           # einmalig: Block für mm.pliete.it in /etc/caddy/Caddyfile eintragen
./deploy/deploy-website.sh        # Produktseite bauen und nach /var/www/mm-website hochladen
./deploy/deploy-demo.sh           # Demo bauen und nach /var/www/mm-demo hochladen
```

Den Server (`benutzer@host`) nennen die Skripte nicht selbst: Er kommt als zweites Argument, aus `DEPLOY_TARGET` oder aus
der Datei `deploy/target.local` (eine Zeile, nicht im Repository).

Lokale Vorschau von beidem: `node website/build.mjs && node website/tools/preview.mjs` (http://localhost:4180/). Die
Bilder der Produktseite entstehen aus der Demo mit `website/tools/shots.mjs` und `website/tools/images.py`.

## Sicherheit

- Das Backend vertraut nur Matrix-Tokens, die Synapse bestätigt; Rollen liegen serverseitig.
- Medien werden nur angemeldet ausgeliefert; Inhalte werden vor der Anzeige bereinigt (DOMPurify).
- Strikte Content-Security-Policy ohne Inline-Skripte; Synapse-Verwaltung und Push-Gateway sind von außen
  nicht erreichbar; Anmeldeversuche sind begrenzt.
- **Ende-zu-Ende-Verschlüsselung:** In verschlüsselten Räumen speichert der Server nur Geheimtext; die Schlüssel
  liegen in den Browsern der Mitglieder (IndexedDB). Ohne eingerichtete Schlüsselsicherung gehen sie beim Abmelden
  verloren – der Messenger warnt davor. Der Messenger läuft je Konto nur in einem Tab, damit zwei Tabs die Schlüssel
  nicht gegenseitig überschreiben.
- **Grenzen der Verschlüsselung:** Geräte werden nicht gegenseitig bestätigt (keine Cross-Signing-Verifizierung);
  die Fingerabdrücke lassen sich im Profil vergleichen. Wer einem Raum später beitritt, sieht ältere verschlüsselte
  Nachrichten nicht. Die Suche in verschlüsselten Räumen durchsucht nur die geladenen Nachrichten, und Push-
  Benachrichtigungen zeigen dort nur „Verschlüsselte Nachricht“. Ton und Bild der Sprachkanäle sind wie bei jedem
  WebRTC-Gespräch per DTLS-SRTP zwischen den Teilnehmenden verschlüsselt.

## Lizenz

Matrix Messenger ist freie Software unter der GNU Affero General Public License, Version 3 oder (nach Wahl) jeder
späteren Version (AGPL-3.0-or-later), siehe [LICENSE](LICENSE). Nutzen, verändern und betreiben darf ihn jeder, auch
gewerblich. Wer eine veränderte Fassung weitergibt oder anderen über das Netz anbietet, muss deren Quellcode unter
derselben Lizenz zugänglich machen.

© 2026 Pliete.IT – Henning Pliete
