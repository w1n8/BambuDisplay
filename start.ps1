<#
.SYNOPSIS
    Start-Skript für BambuDisplay2 - Startet die Electron-App mit Python-Backend.

.DESCRIPTION
    Dieses Skript startet die BambuDisplay2 Anwendung:
    1. Prüft ob alle Voraussetzungen erfüllt sind (venv, npm, node_modules)
    2. Startet die Electron-App, die wiederum das Python-Backend startet
    
    Die Electron-App (main.js) startet automatisch das Python-Backend
    über den Befehl: python -m backend.backend_server

.PARAMETER Dev
    Optionaler Switch für den Entwicklungsmodus.
    Öffnet die Chrome DevTools für Debugging.

.NOTES
    Voraussetzungen:
    - setup.ps1 muss vorher ausgeführt worden sein
    - config.py muss mit Drucker-Daten konfiguriert sein
    
.EXAMPLE
    .\start.ps1
    # Startet die App im normalen Modus

.EXAMPLE
    .\start.ps1 -Dev
    # Startet die App mit geöffneten DevTools (für Entwickler)
#>

#requires -Version 5.1

param(
    [switch]$Dev    # -Dev Flag für Entwicklungsmodus (öffnet DevTools)
)

Set-StrictMode -Version Latest      # Strikte Variablenprüfung
$ErrorActionPreference = 'Stop'     # Bei Fehlern abbrechen

# ============================================================================
# HAUPTLOGIK
# ============================================================================

try {
    # Wechsle ins Repository-Verzeichnis
    $repoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
    Set-Location $repoRoot

    Write-Host "== BambuDisplay2 start ==" -ForegroundColor Cyan

    # ------------------------------------------------------------------------
    # VORAUSSETZUNGEN PRÜFEN
    # ------------------------------------------------------------------------
    
    # Prüfe 1: Python Virtual Environment muss existieren
    # (wird vom Backend benötigt für paho-mqtt, websockets, etc.)
    $venvPython = Join-Path $repoRoot '.venv\Scripts\python.exe'
    if (-not (Test-Path $venvPython)) {
        throw "Missing .venv. Run .\setup.ps1 first."
    }

    # Prüfe 2: npm muss verfügbar sein (für Electron)
    if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
        throw "Missing npm (Node.js). Install Node.js 18+ from https://nodejs.org/"
    }

    # Prüfe 3: electron-app Ordner muss existieren
    $electronDir = Join-Path $repoRoot 'electron-app'
    if (-not (Test-Path $electronDir)) {
        throw "Missing folder: $electronDir"
    }

    # Prüfe 4: Node-Module müssen installiert sein
    # (electron, websocket-client, etc.)
    $nodeModules = Join-Path $electronDir 'node_modules'
    if (-not (Test-Path $nodeModules)) {
        throw "Missing electron-app\node_modules. Run .\setup.ps1 first (or run 'npm install' in electron-app)."
    }

    # ------------------------------------------------------------------------
    # BACKEND STARTEN (EXTRA POWERSHELL)
    # ------------------------------------------------------------------------
    # Startet das Python-Backend in einer separaten PowerShell.
    # Electron wird so konfiguriert, dass es den Backend-Start ueberspringt.

    $backendTitle = 'BambuDisplay2 Backend'
    $backendCommand = "`"$venvPython`" -u -m backend.backend_server"
    Start-Process -FilePath powershell -ArgumentList @(
        '-NoExit',
        '-Command',
        "`$Host.UI.RawUI.WindowTitle = '$backendTitle'; `n" +
        "Write-Host 'Backend gestartet (Logs folgen)...' -ForegroundColor Cyan; `n" +
        "`$env:PYTHONUNBUFFERED='1'; `n" +
        "$backendCommand"
    ) -WorkingDirectory $repoRoot

    # Signalisiert der Electron-App, dass das Backend extern gestartet wurde
    $env:BAMBU_BACKEND_EXTERNAL = '1'

    # ------------------------------------------------------------------------
    # WARTE AUF BACKEND
    # ------------------------------------------------------------------------
    # Das Backend braucht einige Sekunden zum Starten (HTTP-Server, Config laden, 
    # Drucker-Verbindung). Warte bis der HTTP-Endpunkt erreichbar ist.
    
    Write-Host "Warte auf Backend..." -ForegroundColor Yellow
    $maxAttempts = 15  # Max 15 Sekunden warten
    $attempt = 0
    $backendReady = $false
    
    while (-not $backendReady -and $attempt -lt $maxAttempts) {
        $attempt++
        try {
            $response = Invoke-WebRequest -Uri 'http://localhost:8766/config' -UseBasicParsing -TimeoutSec 1 -ErrorAction Stop
            if ($response.StatusCode -eq 200) {
                $backendReady = $true
                Write-Host "Backend bereit!" -ForegroundColor Green
            }
        } catch {
            Write-Host "  Versuch $attempt/$maxAttempts..." -ForegroundColor Gray
            Start-Sleep -Seconds 1
        }
    }
    
    if (-not $backendReady) {
        Write-Host "Warnung: Backend nicht erreichbar nach ${maxAttempts}s, starte Electron trotzdem..." -ForegroundColor Yellow
    }

    # ------------------------------------------------------------------------
    # ELECTRON-APP STARTEN
    # ------------------------------------------------------------------------
    # Die Electron-App verbindet sich via WebSocket zum bereits laufenden Backend.
    
    Push-Location $electronDir      # Wechsle ins electron-app Verzeichnis
    try {
        if ($Dev) {
            # Entwicklungsmodus: Öffnet Chrome DevTools für Debugging
            # Nützlich für: JavaScript-Fehler, Netzwerk-Analyse, DOM-Inspektion
            Write-Host "Starting Electron (dev mode) ..." -ForegroundColor Yellow
            npm start -- --dev
        } else {
            # Produktionsmodus: Normale Ausführung ohne DevTools
            Write-Host "Starting Electron ..." -ForegroundColor Yellow
            npm start
        }
    } finally {
        Pop-Location                # Immer zurück zum vorherigen Verzeichnis
    }

} catch {
    # Fehlerbehandlung mit roter Fehlermeldung
    Write-Host "`nStart failed: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
}
