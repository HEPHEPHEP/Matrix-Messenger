# ----------------------------------------------------------------
# Matrix Messenger - Einrichtung unter Windows (PowerShell 5.1 oder 7)
# Ausfuehren: .\setup.ps1   (oder setup.bat per Doppelklick)
#
# Legt an, was noch fehlt - Vorhandenes bleibt unveraendert:
#   .env                     aus .env.example, mit zufaelligem Datenbank-Passwort
#   config\homeserver.yaml   aus config\homeserver.template.yaml, mit eigenen Geheimnissen
#   nginx\ssl\*.pem          selbst signiertes Zertifikat (nur fuer Tests)
# ----------------------------------------------------------------
Set-Location $PSScriptRoot
$utf8 = New-Object System.Text.UTF8Encoding $false

function New-Secret([int]$Bytes = 32) {
    $buf = New-Object byte[] $Bytes
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    $rng.GetBytes($buf)
    $rng.Dispose()
    return -join ($buf | ForEach-Object { $_.ToString("x2") })
}

function Read-EnvFile {
    $values = @{}
    foreach ($line in [System.IO.File]::ReadAllLines((Join-Path $PSScriptRoot ".env"), $utf8)) {
        if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$') { $values[$Matches[1]] = $Matches[2].Trim() }
    }
    return $values
}

function Set-EnvValue([string]$Key, [string]$Value) {
    $path = Join-Path $PSScriptRoot ".env"
    $text = [System.IO.File]::ReadAllText($path, $utf8)
    if ($text -match "(?m)^$Key=.*$") {
        $text = [regex]::Replace($text, "(?m)^$Key=.*$", "$Key=$Value")
    } else {
        if (-not $text.EndsWith("`n")) { $text += "`n" }
        $text += "$Key=$Value`n"
    }
    [System.IO.File]::WriteAllText($path, $text, $utf8)
}

Write-Host ""
Write-Host "=== Matrix Messenger - Einrichtung ===" -ForegroundColor Cyan
Write-Host ""

# -- .env ----------------------------------------------------------
if (-not (Test-Path ".env")) {
    Copy-Item ".env.example" ".env"
    Write-Host "[+] .env aus .env.example angelegt." -ForegroundColor Green
} else {
    Write-Host "[i] .env ist schon vorhanden." -ForegroundColor Yellow
}
$envValues = Read-EnvFile
if (-not $envValues["POSTGRES_PASSWORD"]) {
    Set-EnvValue "POSTGRES_PASSWORD" (New-Secret 24)
    Write-Host "[+] Zufaelliges Datenbank-Passwort in .env eingetragen." -ForegroundColor Green
    $envValues = Read-EnvFile
} elseif ($envValues["POSTGRES_PASSWORD"] -eq "change_me_in_production") {
    Write-Host "[!] POSTGRES_PASSWORD ist noch das Beispiel-Passwort. Fuer eine neue Installation" -ForegroundColor Yellow
    Write-Host "    in .env ein eigenes eintragen (bei bestehender Datenbank nicht einfach aendern)." -ForegroundColor Yellow
}
$serverName = if ($envValues["SERVER_NAME"]) { $envValues["SERVER_NAME"] } else { "localhost" }
$publicUrl = if ($envValues["PUBLIC_URL"]) { $envValues["PUBLIC_URL"] } else { "https://$serverName" }
$subnet = if ($envValues["DOCKER_SUBNET"]) { $envValues["DOCKER_SUBNET"] } else { "172.29.77.0/24" }

# -- config\homeserver.yaml ---------------------------------------
$homeserver = Join-Path $PSScriptRoot "config\homeserver.yaml"
if (-not (Test-Path $homeserver)) {
    $text = [System.IO.File]::ReadAllText((Join-Path $PSScriptRoot "config\homeserver.template.yaml"), $utf8)
    $text = $text.Replace("__SERVER_NAME__", $serverName).Replace("__PUBLIC_BASEURL__", $publicUrl.TrimEnd("/") + "/")
    $text = $text.Replace("__POSTGRES_PASSWORD__", $envValues["POSTGRES_PASSWORD"]).Replace("__DOCKER_SUBNET__", $subnet)
    $text = $text.Replace("__REGISTRATION_SHARED_SECRET__", (New-Secret)).Replace("__MACAROON_SECRET_KEY__", (New-Secret))
    $text = $text.Replace("__FORM_SECRET__", (New-Secret)).Replace("`r`n", "`n")
    [System.IO.File]::WriteAllText($homeserver, $text, $utf8)
    Write-Host "[+] config\homeserver.yaml erzeugt (Servername: $serverName)." -ForegroundColor Green
} else {
    Write-Host "[i] config\homeserver.yaml ist schon vorhanden." -ForegroundColor Yellow
    $current = [System.IO.File]::ReadAllText($homeserver, $utf8)
    if ($current -notmatch "(?m)^enable_authenticated_media:\s*true" -or $current -notmatch "(?m)^ip_range_whitelist:") {
        Write-Host "[!] Fuer Version 2 bitte in config\homeserver.yaml ergaenzen (siehe config\homeserver.template.yaml):" -ForegroundColor Yellow
        Write-Host "      enable_authenticated_media: true" -ForegroundColor Yellow
        Write-Host "      ip_range_whitelist: [""$subnet""]   (Push-Benachrichtigungen)" -ForegroundColor Yellow
    }
    if ($current -notmatch "(?m)^\s+msc3026_enabled:\s*true") {
        Write-Host "[!] Fuer den Status 'Nicht stoeren' in config\homeserver.yaml ergaenzen:" -ForegroundColor Yellow
        Write-Host "      experimental_features:" -ForegroundColor Yellow
        Write-Host "        msc3026_enabled: true" -ForegroundColor Yellow
    }
}

# -- Zertifikat (selbst signiert, nur zum Testen) ------------------
if (-not (Test-Path "nginx\ssl")) { New-Item -ItemType Directory -Path "nginx\ssl" | Out-Null }
if (-not (Test-Path "nginx\ssl\fullchain.pem")) {
    $openssl = $null
    $cmd = Get-Command openssl -ErrorAction SilentlyContinue
    if ($cmd) { $openssl = $cmd.Source }
    if (-not $openssl) {
        $candidates = @("$env:ProgramFiles\Git\usr\bin\openssl.exe", "${env:ProgramFiles(x86)}\Git\usr\bin\openssl.exe",
            "$env:LOCALAPPDATA\Programs\Git\usr\bin\openssl.exe")
        $git = Get-Command git -ErrorAction SilentlyContinue
        if ($git) { $candidates += (Join-Path (Split-Path (Split-Path $git.Source)) "usr\bin\openssl.exe") }
        $openssl = $candidates | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
    }
    if ($openssl) {
        & $openssl req -x509 -nodes -days 825 -newkey rsa:2048 -keyout "nginx\ssl\privkey.pem" -out "nginx\ssl\fullchain.pem" `
            -subj "/CN=$serverName" -addext "subjectAltName=DNS:$serverName" 2>$null
        if ($LASTEXITCODE -eq 0) {
            Write-Host "[+] Selbst signiertes Zertifikat fuer $serverName erstellt (nur zum Testen)." -ForegroundColor Green
        } else {
            Write-Host "[!] openssl konnte kein Zertifikat erstellen." -ForegroundColor Red
        }
    } else {
        Write-Host "[!] openssl nicht gefunden (z. B. mit Git for Windows installieren)." -ForegroundColor Red
        Write-Host "    Alternativ eigene Zertifikate ablegen: nginx\ssl\fullchain.pem und nginx\ssl\privkey.pem" -ForegroundColor Yellow
    }
} else {
    Write-Host "[i] Zertifikat ist schon vorhanden." -ForegroundColor Yellow
}

# -- Docker --------------------------------------------------------
Write-Host ""
$dockerReady = $false
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    Write-Host "[!] Docker wurde nicht gefunden: https://www.docker.com/products/docker-desktop/" -ForegroundColor Red
} else {
    docker info *> $null
    if ($LASTEXITCODE -eq 0) {
        $dockerReady = $true
        Write-Host "[+] Docker laeuft." -ForegroundColor Green
    } else {
        Write-Host "[!] Docker ist installiert, aber nicht gestartet - bitte Docker Desktop starten." -ForegroundColor Yellow
    }
}

Write-Host ""
Write-Host "Naechste Schritte:" -ForegroundColor Cyan
if (-not $dockerReady) { Write-Host "  0. Docker Desktop starten" }
Write-Host "  1. Starten:          docker compose up -d --build" -ForegroundColor White
Write-Host "  2. Admin anlegen:    .\create-admin.ps1" -ForegroundColor White
Write-Host "  3. Im Browser:       $publicUrl" -ForegroundColor White
Write-Host ""
