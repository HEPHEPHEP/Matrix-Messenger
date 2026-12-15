# Matrix Messenger auf SITE_DOMAIN: Produktseite (Wurzel, /var/www/mm-website) und Live-Demo (/demo/, /var/www/mm-demo).
#   Hochladen: deploy/deploy-website.sh und deploy/deploy-demo.sh. Beides sind statische Dateien. Die Demo läuft
#   komplett im Browser des Besuchers (simulierter Server, erfundene Daten); dahinter gibt es keinen Synapse,
#   kein Backend und keine Datenbank.
# Eintragen bzw. ersetzen mit deploy/caddy-block.sh; das Skript setzt dabei die echte Domain ein.
# Bewusst ohne "log": Es wird kein Zugriffsprotokoll geführt – so steht es auch in der Datenschutzerklärung.
SITE_DOMAIN {
	encode zstd gzip
	header {
		X-Content-Type-Options nosniff
		X-Frame-Options DENY
		Strict-Transport-Security "max-age=31536000"
		Cross-Origin-Opener-Policy same-origin
		Permissions-Policy "camera=(), microphone=(), geolocation=(), payment=(), usb=()"
		-Server
	}

	redir /demo /demo/ 308

	# Live-Demo
	handle_path /demo/* {
		root * /var/www/mm-demo
		header {
			Referrer-Policy no-referrer
			Content-Security-Policy "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; worker-src 'self'; object-src 'none'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'"
		}
		# Dateien mit Hash im Namen ändern sich nie; fehlende ergeben 404 statt der Startseite
		@assets path /assets/*
		handle @assets {
			header Cache-Control "public, max-age=31536000, immutable"
			file_server
		}
		handle {
			header Cache-Control "no-cache"
			try_files {path} /index.html
			file_server
		}
	}

	# Produktseite
	handle {
		root * /var/www/mm-website
		header {
			Referrer-Policy strict-origin-when-cross-origin
			Content-Security-Policy "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; manifest-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"
		}
		# Stylesheet und Skript werden mit ?v=<Version> eingebunden und dürfen lange im Cache bleiben,
		# Bilder eine Woche, die Seiten selbst werden immer frisch geprüft.
		@versioned {
			path /assets/site.css /assets/site.js
			query v=*
		}
		header @versioned Cache-Control "public, max-age=31536000, immutable"
		@media path /assets/img/* /favicon.png /favicon.svg /apple-touch-icon.png
		header @media Cache-Control "public, max-age=604800"
		@pages not path /assets/* /favicon.png /favicon.svg /apple-touch-icon.png
		header @pages Cache-Control "no-cache"
		try_files {path} {path}.html
		file_server
	}

	# Fehlerseite (auch für /demo/) nie zwischenspeichern – sonst bliebe z. B. eine während des Austauschs
	# fehlende Datei lange "nicht gefunden"
	handle_errors 404 {
		root * /var/www/mm-website
		header Content-Security-Policy "default-src 'none'; style-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'"
		header Cache-Control "no-store"
		rewrite * /404.html
		file_server
	}
}
