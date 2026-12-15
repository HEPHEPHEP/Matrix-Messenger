@echo off
REM ----------------------------------------------------------------
REM Matrix Messenger - Windows Setup (startet PowerShell-Skript)
REM ----------------------------------------------------------------
echo === Matrix Messenger Setup ===
echo.
echo Starte PowerShell-Setup...
powershell -NoProfile -ExecutionPolicy Bypass -Command "& {[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; & '%~dp0setup.ps1'}"
if %ERRORLEVEL% neq 0 (
    echo.
    echo [!] Setup fehlgeschlagen. Bitte pruefe die Fehlermeldungen oben.
    pause
    exit /b 1
)
pause
