# Bambu Lab P1S/P1P Display & Control

Eine moderne Desktop-Anwendung zur Steuerung und Ueberwachung deines Bambu Lab P1S oder P1P 3D-Druckers ueber das lokale Netzwerk.

![Bambu Lab Display](https://img.shields.io/badge/Bambu%20Lab-P1S%20%7C%20P1P-green)
![Python](https://img.shields.io/badge/Python-3.10%2B-blue)
![Electron](https://img.shields.io/badge/Electron-28-9cf)
![License](https://img.shields.io/badge/License-MIT-yellow)

## Features

- **Live-Status** - Temperaturen, Druckfortschritt, Layer, Restzeit
- **Kamera-Stream** - Live-Bild vom Druckbett (wenn verfuegbar)
- **Temperatur-Steuerung** - Duese und Bett mit Presets fuer PLA, PETG, ABS
- **Drucker-Steuerung** - Pause, Fortsetzen, Stoppen
- **Geschwindigkeits-Modi** - Silent, Standard, Sport, Ludicrous
- **Kammerlicht** - Ein/Aus-Steuerung
- **Luefter-Kontrolle** - Bauteil, Aux, Kammer
- **G-Code Console** - Direkte Befehle senden
- **100% Lokal** - Keine Cloud, keine Internet-Verbindung noetig

---

## Inhaltsverzeichnis

1. [Voraussetzungen](#voraussetzungen)
2. [Drucker-Informationen finden](#drucker-informationen-finden)
3. [Installation](#installation)
4. [Konfiguration](#konfiguration)
5. [App starten](#app-starten)
6. [Verbindung testen](#verbindung-testen)
7. [Fehlerbehebung](#fehlerbehebung)
8. [Technische Details](#technische-details)

---

## Voraussetzungen

### Software

| Software | Version | Download |
|----------|---------|----------|
| Python | 3.10 oder hoeher (64-Bit empfohlen) | [python.org](https://www.python.org/downloads/) |
| Node.js | 18.x oder hoeher | [nodejs.org](https://nodejs.org/) |
| Git | (optional) | [git-scm.com](https://git-scm.com/) |

### Netzwerk

- Drucker und Computer muessen im **selben lokalen Netzwerk** sein
- Der **LAN-Modus** muss am Drucker aktiviert sein
- Firewall muss **Port 8883 (MQTT)** und **Port 6000 (Kamera)** erlauben

---

## Drucker-Informationen finden

Du brauchst **drei Informationen** von deinem Drucker:

### 1. IP-Adresse

**Am Drucker-Touchscreen:**
1. Tippe auf **Einstellungen** (Zahnrad-Symbol)
2. Gehe zu **Netzwerk** oder **WLAN**
3. Die IP-Adresse wird angezeigt (z.B. `192.168.178.65`)

**Alternative - Im Router:**
- Logge dich in deinen Router ein
- Suche nach verbundenen Geraeten
- Finde den Eintrag "Bambu" oder "P1S"

### 2. Access Code (LAN-Zugriffscode)

**Am Drucker-Touchscreen:**
1. Tippe auf **Einstellungen** (Zahnrad-Symbol)
2. Gehe zu **Netzwerk** oder **WLAN**
3. Scrolle zu **LAN Only Mode** oder **LAN Access Code**
4. Der Code ist **8 Zeichen** lang (z.B. `34747899`)

> **Wichtig:** Der Access Code aendert sich, wenn du den LAN-Modus zuruecksetzt!

### 3. Seriennummer

**Am Drucker:**
- Aufkleber auf der **Rueckseite** oder **Unterseite** des Druckers
- Beginnt mit `01P00C...` (P1P) oder `01S00C...` (P1S)
- Beispiel: `01P00C562501837`

**Am Touchscreen:**
1. Tippe auf **Einstellungen**
2. Gehe zu **Geraet** oder **Ueber**
3. Die Seriennummer wird angezeigt

---

## Installation

### Schritt 1: Repository klonen oder herunterladen

```bash
# Mit Git
git clone https://github.com/dein-username/BambuDisplay2.git
cd BambuDisplay2

# Oder: ZIP herunterladen und entpacken
```

### Schritt 2: Python Virtual Environment erstellen

```bash
# Windows (PowerShell)
python -m venv .venv
.\.venv\Scripts\Activate.ps1

# Windows (CMD)
python -m venv .venv
.venv\Scripts\activate.bat

# Linux / macOS
python3 -m venv .venv
source .venv/bin/activate
```

### Schritt 3: Python-Abhaengigkeiten installieren

```bash
pip install -r requirements.txt
```

Dies installiert:
- `paho-mqtt` - MQTT-Client fuer Drucker-Kommunikation
- `websockets` - WebSocket-Server fuer Frontend
- `aiohttp` - Async HTTP
- `opencv-python` - Bildverarbeitung fuer Kamera
- `numpy` - Numerische Berechnungen

### Schritt 4: Node.js-Abhaengigkeiten installieren

```bash
cd electron-app
npm install
cd ..
```

---

## Konfiguration

### config.py bearbeiten

Oeffne die Datei `config.py` und trage deine Drucker-Daten ein:

```python
# === DRUCKER KONFIGURATION ===
# Ersetze diese Werte mit deinen eigenen!

PRINTER_IP = "192.168.178.65"       # Deine IP-Adresse
ACCESS_CODE = "34747899"            # Dein 8-stelliger Access Code
SERIAL_NUMBER = "01P00C562501837"   # Deine Seriennummer

# === MQTT EINSTELLUNGEN ===
MQTT_PORT = 8883                    # Standard-Port, nicht aendern
MQTT_USERNAME = "bblp"              # Standard-Username, nicht aendern

# === KAMERA ===
CAMERA_PORT = 6000                  # Kamera-Stream Port
```

### Wichtige Hinweise zur Konfiguration

| Feld | Format | Beispiel |
|------|--------|----------|
| PRINTER_IP | IPv4-Adresse | `192.168.178.65` |
| ACCESS_CODE | Genau 8 Zeichen | `34747899` |
| SERIAL_NUMBER | 15 Zeichen, beginnt mit 01P/01S | `01P00C562501837` |

---

## App starten

### Schnellstart (empfohlen)

```bash
# Im Hauptverzeichnis
cd electron-app
npm start
```

Die App startet automatisch:
1. Das Python-Backend wird gestartet
2. Die Electron-UI oeffnet sich
3. Verbindung zum Drucker wird hergestellt

### Manueller Start (fuer Debugging)

**Terminal 1 - Backend:**
```bash
# Im Hauptverzeichnis
.\.venv\Scripts\Activate.ps1  # Windows
python -m backend.backend_server
```

**Terminal 2 - Frontend:**
```bash
cd electron-app
npm start
```

---

## Verbindung testen

### Schnelltest (ohne UI)

```bash
python -m tools.test_connection
```

**Erfolgreiche Ausgabe:**
```
======================================
  BAMBU LAB VERBINDUNGSTEST
======================================

Konfiguration:
   IP:           192.168.178.65
   Seriennummer: 01P00C562501837
   Access Code:  ********

Verbinde...
Verbindungsstatus: Success
ERFOLGREICH VERBUNDEN!

DRUCKER STATUS:
   Zustand: IDLE
   Fortschritt: 0%

TEMPERATUREN:
   Bett: 15.2 Grad C (Ziel: 0 Grad C)
   Nozzle: 16.7 Grad C (Ziel: 0 Grad C)

TESTERGEBNIS
ERFOLG! Alle Credentials sind korrekt!
```

### Kamera-Test

```bash
python -m backend.bambu_camera
```

Ein Fenster mit dem Kamera-Stream sollte erscheinen. Druecke `q` zum Beenden.

---

## Fehlerbehebung

### Verbindung fehlgeschlagen

| Fehler | Ursache | Loesung |
|--------|---------|---------|
| `Connection refused` | Drucker nicht erreichbar | Pruefe IP-Adresse, Drucker eingeschaltet? |
| `Authentication failed` | Falscher Access Code | Access Code am Drucker pruefen |
| `Timeout` | Netzwerkproblem | Firewall pruefen, Ping testen |

### Firewall-Einstellungen (Windows)

1. Oeffne **Windows-Sicherheit**
2. Gehe zu **Firewall & Netzwerkschutz**
3. Klicke auf **App durch Firewall zulassen**
4. Fuege `python.exe` aus dem `.venv` Ordner hinzu
5. Erlaube **private Netzwerke**

### Drucker antwortet nicht

1. **LAN-Modus pruefen:**
   - Am Drucker: Einstellungen -> Netzwerk -> LAN Only Mode aktivieren

2. **Drucker neu starten:**
   - Drucker aus- und wieder einschalten
   - Warte 2 Minuten bis er vollstaendig gestartet ist

3. **Access Code erneuern:**
   - Am Drucker: Einstellungen -> Netzwerk -> LAN Access Code -> Zuruecksetzen
   - **Wichtig:** Neuen Code in `config.py` eintragen!

### Kamera funktioniert nicht

Der Kamera-Stream des P1S/P1P nutzt ein proprietaeres Protokoll ueber Port 6000.

**Pruefen:**
1. LAN-Modus muss aktiv sein
2. Firewall muss Port 6000 erlauben
3. Manche Router blockieren den Stream

**Alternative:**
- Die App zeigt eine Simulation wenn die Kamera nicht erreichbar ist
- Die Steuerungsfunktionen funktionieren trotzdem

---

## Technische Details

### Architektur

```
+-------------------------------------------------------------+
|                    Electron App (UI)                        |
|                    electron-app/                            |
|   +-------------+  +-------------+  +-------------+         |
|   | index.html  |  | styles.css  |  | renderer.js |         |
|   +-------------+  +-------------+  +-------------+         |
+-------------------------------------------------------------+
                           |
                           | WebSocket (ws://localhost:8765)
                           v
+-------------------------------------------------------------+
|                  Python Backend                             |
|                  backend/backend_server.py                  |
|   +---------------------+  +---------------------+          |
|   | backend/bambu_connection.py |  | backend/bambu_camera.py |          |
|   |     (MQTT)          |  |    (TCP Stream)     |          |
|   +---------------------+  +---------------------+          |
+-------------------------------------------------------------+
                           |
         +-----------------+------------------+
         |                                    |
         v                                    v
+-----------------+                +-----------------+
|  MQTT (8883)    |                |  Kamera (6000)  |
|  TLS encrypted  |                |  TLS encrypted  |
+-----------------+                +-----------------+
         |                                    |
         +----------------+-------------------+
                          v
               +---------------------+
               |  Bambu Lab P1S/P1P  |
               |    192.168.x.x      |
               +---------------------+
```

### MQTT-Kommunikation

Der Drucker kommuniziert ueber MQTT (Message Queuing Telemetry Transport):

- **Port:** 8883 (TLS verschluesselt)
- **Username:** `bblp` (fest vorgegeben)
- **Password:** Dein Access Code
- **Topics:**
  - `device/{SERIAL}/report` - Status-Updates vom Drucker
  - `device/{SERIAL}/request` - Befehle an den Drucker

### Kamera-Stream

Der Kamera-Stream nutzt ein proprietaeres Protokoll:

- **Port:** 6000 (TLS verschluesselt)
- **Format:** JPEG-Frames im Stream
- **Aufloesung:** 1280x720 (720p)

#### Authentifizierungs-Protokoll

Die Kamera erfordert einen 80-Byte Authentifizierungs-Packet:

```
+------------------+------------------+------------------+
|    Header        |    Username      |   Access Code    |
|    16 Bytes      |    32 Bytes      |    32 Bytes      |
+------------------+------------------+------------------+
```

**Header (16 Bytes):**
```
Bytes 0-3:   0x40 0x00 0x00 0x00  (Typ: 0x40 = Auth)
Bytes 4-7:   0x00 0x30 0x00 0x00  (Payload-Laenge: 0x3000 = 48 bytes)
Bytes 8-15:  0x00 0x00 0x00 0x00 0x00 0x00 0x00 0x00 (Reserviert)
```

**Username (32 Bytes):**
- `bblp` gefolgt von 28 Null-Bytes

**Access Code (32 Bytes):**
- Dein 8-stelliger Access Code gefolgt von 24 Null-Bytes

#### Frame-Format

Nach erfolgreicher Authentifizierung sendet die Kamera Frames:

```
+------------------+------------------+
|   Frame-Header   |   JPEG-Daten     |
|    16 Bytes      |  ~100 KB         |
+------------------+------------------+
```

**Frame-Header (16 Bytes):**
```
Bytes 0-3:   0x00 0x00 0x00 0x00  (Typ: 0x00 = Frame)
Bytes 4-7:   Payload-Laenge (Little-Endian, z.B. 100022 Bytes)
Bytes 8-15:  0x00 0x00 0x00 0x00 0x00 0x00 0x00 0x00 (Reserviert)
```

**JPEG-Daten:**
- Standard JPEG-Bild
- Beginnt mit `0xFF 0xD8` (JPEG Start-Marker)
- Endet mit `0xFF 0xD9` (JPEG End-Marker)

### Verfuegbare Befehle

| Befehl | MQTT Command | Beschreibung |
|--------|--------------|--------------|
| Licht ein | `ledctrl` mit `led_mode: on` | Kammerlicht einschalten |
| Licht aus | `ledctrl` mit `led_mode: off` | Kammerlicht ausschalten |
| Pause | `pause` | Druck pausieren |
| Fortsetzen | `resume` | Druck fortsetzen |
| Stoppen | `stop` | Druck abbrechen |
| Geschwindigkeit | `print_speed` | 1=Silent, 2=Standard, 3=Sport, 4=Ludicrous |
| G-Code | `gcode_line` | Beliebiger G-Code |

---

## Projektstruktur

```
BambuDisplay2/
├── config.py              # Drucker-Konfiguration (IP, Access Code, etc.)
├── requirements.txt       # Python-Abhaengigkeiten
├── README.md              # Diese Dokumentation
├── setup.ps1              # Setup-Skript (venv + npm install)
├── start.ps1              # Start-Skript (Backend + Electron)
│
├── backend/               # Python Backend
│   ├── __init__.py
│   ├── backend_server.py  # WebSocket Server (Bridge zu Electron)
│   ├── bambu_camera.py    # Kamera-Stream Verarbeitung
│   └── bambu_connection.py # MQTT Verbindung zum Drucker
│
├── electron-app/          # Electron Frontend (Desktop UI)
│   ├── package.json       # Node.js Konfiguration
│   ├── main.js            # Electron Hauptprozess
│   ├── index.html         # UI Layout
│   ├── styles.css         # Dark Theme Styling
│   └── renderer.js        # Frontend JavaScript
│
├── tools/                 # Debugging & Test Tools
│   ├── __init__.py
│   ├── test_connection.py # Verbindungstest
│   ├── test_info.py       # Drucker-Info abrufen
│   ├── debug_connection.py # Detailliertes Debugging
│   ├── discover_printer.py # Drucker im Netzwerk finden
│   ├── identify_printer.py # Drucker identifizieren
│   └── get_serial.py      # Seriennummer ermitteln
│
├── examples/              # Beispiel-Skripte
│   ├── __init__.py
│   ├── example_simple.py  # Einfaches Beispiel (Status lesen)
│   └── example_control.py # Steuerungs-Beispiel
│
└── docs/                  # Zusaetzliche Dokumentation
    └── image.png
```

### Ordner-Beschreibung

| Ordner | Beschreibung |
|--------|--------------|
| `backend/` | Python-Backend mit MQTT-Verbindung und WebSocket-Server |
| `electron-app/` | Electron Desktop-App mit moderner Dark-Theme UI |
| `tools/` | Hilfreiche Skripte zum Testen und Debuggen |
| `examples/` | Beispiel-Code fuer eigene Projekte |
| `docs/` | Screenshots und zusaetzliche Dokumentation |

---

## Danksagungen

### Hardware
- [Bambu Lab](https://bambulab.com/) - Fuer die grossartigen P1S/P1P 3D-Drucker

### API & Dokumentation
- [OpenBambuAPI](https://github.com/Doridian/OpenBambuAPI) - Reverse-engineered API Dokumentation fuer Bambu Lab Drucker

### Python Bibliotheken
- [paho-mqtt](https://github.com/eclipse/paho.mqtt.python) - Eclipse MQTT Client
- [websockets](https://github.com/python-websockets/websockets) - WebSocket Implementierung
- [aiohttp](https://github.com/aio-libs/aiohttp) - Async HTTP Client/Server
- [opencv-python](https://github.com/opencv/opencv-python) - Computer Vision / Bildverarbeitung
- [NumPy](https://github.com/numpy/numpy) - Numerische Berechnungen

### Frontend
- [Electron](https://github.com/electron/electron) - Desktop App Framework
- [Font Awesome](https://github.com/FortAwesome/Font-Awesome) - Icons
- [Google Fonts (Inter)](https://fonts.google.com/specimen/Inter) - Schriftart
