<#
.SYNOPSIS
    Setup-Skript für BambuDisplay2 - Installiert alle Abhängigkeiten.

.DESCRIPTION
    Dieses Skript richtet die komplette Entwicklungsumgebung ein:
    1. Erstellt eine Python Virtual Environment (.venv)
    2. Installiert alle Python-Pakete aus requirements.txt
    3. Installiert Node.js-Abhängigkeiten für die Electron-App

.NOTES
    Voraussetzungen:
    - Python 3.10+ muss installiert und im PATH sein
    - Node.js 18+ mit npm muss installiert sein
    
    Ausführung: .\setup.ps1

.EXAMPLE
    .\setup.ps1
    # Führt die komplette Installation durch
#>

#requires -Version 5.1
Set-StrictMode -Version Latest      # Aktiviert strikte Variablenprüfung
$ErrorActionPreference = 'Stop'     # Bricht bei Fehlern sofort ab

# ============================================================================
# HILFSFUNKTIONEN
# ============================================================================

function Assert-Command {
    <#
    .SYNOPSIS
        Prüft ob ein Befehl/Programm verfügbar ist.
    .PARAMETER Name
        Name des Befehls (z.B. 'npm', 'python')
    .PARAMETER InstallHint
        Hinweis zur Installation, falls nicht gefunden
    #>
    param(
        [Parameter(Mandatory=$true)][string]$Name,
        [Parameter(Mandatory=$true)][string]$InstallHint
    )
    if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) {
        throw "Missing required command '$Name'. $InstallHint"
    }
}

# ============================================================================
# HAUPTLOGIK
# ============================================================================

try {
    # Wechsle ins Repository-Verzeichnis (dort wo dieses Skript liegt)
    $repoRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
    Set-Location $repoRoot

    Write-Host "== BambuDisplay2 setup ==" -ForegroundColor Cyan

    # ------------------------------------------------------------------------
    # SCHRITT 1: Python finden
    # ------------------------------------------------------------------------
    # Versucht verschiedene Python-Befehle in Prioritätsreihenfolge:
    # 1. 'py -3' (Windows Python Launcher - bevorzugt)
    # 2. 'python' (Standard)
    # 3. 'python3' (Linux/Mac Konvention)
    $pythonArgs = $null
    if (Get-Command py -ErrorAction SilentlyContinue) {
        $pythonArgs = @('py', '-3')
    } elseif (Get-Command python -ErrorAction SilentlyContinue) {
        $pythonArgs = @('python')
    } elseif (Get-Command python3 -ErrorAction SilentlyContinue) {
        $pythonArgs = @('python3')
    } else {
        throw "Python not found. Install Python 3.10+ from https://www.python.org/downloads/ (and ensure it's on PATH)."
    }

    # Prüfe ob npm (Node.js) installiert ist
    Assert-Command -Name npm -InstallHint "Install Node.js 18+ from https://nodejs.org/"

    # ------------------------------------------------------------------------
    # SCHRITT 2: Python Virtual Environment erstellen
    # ------------------------------------------------------------------------
    # Die .venv isoliert Python-Pakete vom System und anderen Projekten
    $venvPython = Join-Path $repoRoot '.venv\Scripts\python.exe'
    $venvExists = Test-Path $venvPython

    if (-not $venvExists) {
        Write-Host "Creating venv in .venv ..." -ForegroundColor Yellow
        # Erstellt neue virtuelle Umgebung mit dem gefundenen Python
        & $pythonArgs[0] @($pythonArgs[1..($pythonArgs.Length-1)]) -m venv .venv
    } else {
        Write-Host "Found existing venv: .venv" -ForegroundColor Green
    }

    # Sicherheitscheck: Wurde die venv erfolgreich erstellt?
    if (-not (Test-Path $venvPython)) {
        throw "Virtual environment creation failed (missing $venvPython)."
    }

    # ------------------------------------------------------------------------
    # SCHRITT 3: Python-Pakete installieren
    # ------------------------------------------------------------------------
    Write-Host "Upgrading pip ..." -ForegroundColor Yellow
    & $venvPython -m pip install --upgrade pip

    Write-Host "Installing Python requirements ..." -ForegroundColor Yellow
    # Installiert: paho-mqtt, websockets, aiohttp, opencv-python, numpy
    & $venvPython -m pip install -r (Join-Path $repoRoot 'requirements.txt')

    # ------------------------------------------------------------------------
    # SCHRITT 4: Node.js/Electron-Abhängigkeiten installieren
    # ------------------------------------------------------------------------
    $electronDir = Join-Path $repoRoot 'electron-app'
    if (-not (Test-Path $electronDir)) {
        throw "Missing folder: $electronDir"
    }

    Write-Host "Installing Node dependencies (electron-app) ..." -ForegroundColor Yellow
    Push-Location $electronDir      # Wechsle temporär ins electron-app Verzeichnis
    try {
        npm install                 # Installiert Pakete aus package.json
    } finally {
        Pop-Location                # Wechsle zurück zum vorherigen Verzeichnis
    }

    # ------------------------------------------------------------------------
    # FERTIG - Zeige nächste Schritte
    # ------------------------------------------------------------------------
    Write-Host "`nSetup complete." -ForegroundColor Green
    Write-Host "Next:" -ForegroundColor Cyan
    Write-Host "  1) Edit config.py with your printer IP / access code / serial" -ForegroundColor Gray
    Write-Host "  2) Run .\start.ps1" -ForegroundColor Gray

} catch {
    # Fehlerbehandlung: Zeige Fehlermeldung und beende mit Exit-Code 1
    Write-Host "`nSetup failed: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
}
