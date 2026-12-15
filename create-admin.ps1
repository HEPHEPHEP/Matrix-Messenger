# ----------------------------------------------------------------
# Matrix Messenger - Administrator anlegen und Admin-Token fuer das Backend eintragen
# Ausfuehren: .\create-admin.ps1 [-Username admin] [-Password ...]
# Voraussetzung: docker compose up -d laeuft
#
# Ohne -Password wird nach einem Passwort gefragt (leer lassen = zufaelliges Passwort erzeugen).
# Der Benutzer wird Synapse-Administrator und damit beim ersten Anmelden auch Administrator im Messenger.
# ----------------------------------------------------------------
param(
    [string]$Username = "admin",
    [string]$Password
)
Set-Location $PSScriptRoot
$utf8 = New-Object System.Text.UTF8Encoding $false
$OutputEncoding = $utf8   # Umlaute im Passwort unverfaelscht an docker uebergeben

function New-Secret([int]$Bytes = 12) {
    $buf = New-Object byte[] $Bytes
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    $rng.GetBytes($buf)
    $rng.Dispose()
    return -join ($buf | ForEach-Object { $_.ToString("x2") })
}

Write-Host ""
Write-Host "=== Administrator anlegen ===" -ForegroundColor Cyan

if ($Username -notmatch '^[a-z0-9._=/-]+$') {
    Write-Host "[!] Benutzername darf nur a-z, 0-9 und . _ = / - enthalten." -ForegroundColor Red
    exit 1
}

docker compose exec -T synapse curl -fsS http://localhost:8008/health *> $null
if ($LASTEXITCODE -ne 0) {
    Write-Host "[!] Synapse antwortet nicht. Zuerst starten: docker compose up -d --build" -ForegroundColor Red
    exit 1
}

$generated = $false
if (-not $Password) {
    $secure = Read-Host "Passwort fuer '$Username' (leer = zufaellig erzeugen)" -AsSecureString
    $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try { $Password = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
    if (-not $Password) { $Password = New-Secret; $generated = $true }
}

Write-Host "[1/3] Lege '$Username' an ..."
$out = docker compose exec -T synapse register_new_matrix_user -u $Username -p $Password -a -c /data/homeserver.yaml http://localhost:8008 2>&1 | Out-String
if ($out -match "already taken|User ID already") {
    Write-Host "      '$Username' gibt es schon - es wird nur ein neuer Token geholt." -ForegroundColor Yellow
} elseif ($LASTEXITCODE -ne 0) {
    Write-Host "[!] Anlegen fehlgeschlagen: $out" -ForegroundColor Red
    exit 1
}

Write-Host "[2/3] Hole den Admin-Token ..."
# Anmeldung im Container (dort gibt es Python); Benutzer und Passwort gehen ueber stdin, nicht ueber die Kommandozeile
$py = "import json,sys,urllib.request as u; d=json.load(sys.stdin); " +
    "b=json.dumps({'type':'m.login.password','identifier':{'type':'m.id.user','user':d['user']},'password':d['password']," +
    "'initial_device_display_name':'Matrix Messenger Backend'}).encode(); " +
    "r=u.Request('http://localhost:8008/_matrix/client/v3/login',data=b,headers={'Content-Type':'application/json'}); " +
    "print(json.load(u.urlopen(r,timeout=15)).get('access_token',''))"
$payload = @{ user = $Username; password = $Password } | ConvertTo-Json -Compress
$token = ($payload | docker compose exec -T synapse python3 -c $py 2>$null | Out-String).Trim()
if (-not $token) {
    Write-Host "[!] Anmeldung fehlgeschlagen (falsches Passwort?)" -ForegroundColor Red
    exit 1
}

Write-Host "[3/3] Trage den Token in .env ein und starte das Backend neu ..."
$envPath = Join-Path $PSScriptRoot ".env"
$text = [System.IO.File]::ReadAllText($envPath, $utf8)
if ($text -match "(?m)^SYNAPSE_ADMIN_TOKEN=.*$") {
    $text = [regex]::Replace($text, "(?m)^SYNAPSE_ADMIN_TOKEN=.*$", "SYNAPSE_ADMIN_TOKEN=$token")
} else {
    $text = $text.TrimEnd() + "`nSYNAPSE_ADMIN_TOKEN=$token`n"
}
[System.IO.File]::WriteAllText($envPath, $text, $utf8)
# "up -d" statt "restart": nur so uebernimmt der Container die geaenderte .env
docker compose up -d backend 2>&1 | Out-Null

Write-Host ""
Write-Host "Fertig. Anmelden im Messenger als '$Username'." -ForegroundColor Green
if ($generated) {
    Write-Host "Erzeugtes Passwort (bitte notieren, wird nicht gespeichert): $Password" -ForegroundColor Yellow
}
Write-Host ""
