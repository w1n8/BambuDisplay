"""
Bambu Lab Backend Server

WebSocket-Server der die Verbindung zum Drucker herstellt
und Daten an das Electron-Frontend sendet.
"""

import logging
import asyncio
import json
import time
import base64
import sys
import io
import subprocess
import re
import os
import socket
import struct
from pathlib import Path
from typing import Set, Optional
import websockets
from aiohttp import web

from .bambu_connection import BambuConnection, PrinterStatus
from .bambu_camera import BambuCamera, BambuCameraSimple
from .bambu_ftp import get_sd_card_status

# Logging Setup
logging.basicConfig(
    level=logging.DEBUG,
    format='%(asctime)s [%(levelname)s] %(message)s',
    datefmt='%H:%M:%S'
)
log = logging.getLogger('Backend')

# Reduziere Logging fuer websockets (sonst zu viele Frame-Logs)
logging.getLogger('websockets').setLevel(logging.WARNING)

# Config Datei Pfad
CONFIG_FILE = Path(__file__).parent.parent / "printer_config.json"

# Lade Konfiguration aus Datei oder verwende Defaults
def load_printer_config():
    """Laedt die Drucker-Konfiguration aus JSON-Datei."""
    if CONFIG_FILE.exists():
        try:
            with open(CONFIG_FILE, 'r') as f:
                config = json.load(f)
                log.info(f"Konfiguration geladen: {CONFIG_FILE}")
                return config
        except Exception as e:
            log.error(f"Fehler beim Laden der Config: {e}")
    
    return None

def save_printer_config(config):
    """Speichert die Drucker-Konfiguration in JSON-Datei."""
    try:
        with open(CONFIG_FILE, 'w') as f:
            json.dump(config, f, indent=2)
        log.info(f"Konfiguration gespeichert: {CONFIG_FILE}")
        return True
    except Exception as e:
        log.error(f"Fehler beim Speichern: {e}")
        return False

# Drucker Discovery
def discover_bambu_printers(timeout: float = 5.0):
    """Sucht nach Bambu Lab Druckern im Netzwerk via SSDP."""
    printers = []
    SSDP_ADDR = "239.255.255.250"
    SSDP_PORT = 2021
    
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
        sock.settimeout(timeout)
        
        # Multicast beitreten
        mreq = struct.pack("4sl", socket.inet_aton(SSDP_ADDR), socket.INADDR_ANY)
        sock.setsockopt(socket.IPPROTO_IP, socket.IP_ADD_MEMBERSHIP, mreq)
        sock.bind(('', SSDP_PORT))
        
        seen_ips = set()
        start_time = time.time()
        
        while time.time() - start_time < timeout:
            try:
                data, addr = sock.recvfrom(4096)
                ip = addr[0]
                
                if ip in seen_ips:
                    continue
                seen_ips.add(ip)
                
                try:
                    info = json.loads(data.decode('utf-8'))
                    printer = {'ip': ip}
                    
                    if 'dev_name' in info:
                        printer['name'] = info['dev_name']
                    if 'dev_id' in info:
                        printer['serial'] = info['dev_id']
                    if 'dev_product_name' in info:
                        printer['model'] = info['dev_product_name']
                    if 'dev_signal' in info:
                        printer['wifi_signal'] = info['dev_signal']
                    
                    printers.append(printer)
                    log.info(f"Drucker gefunden: {ip} ({printer.get('name', 'unbekannt')})")
                except json.JSONDecodeError:
                    pass
            except socket.timeout:
                break
            except Exception:
                continue
        
        sock.close()
    except Exception as e:
        log.error(f"Discovery Fehler: {e}")
    
    return printers

# Fix fuer Windows Console Encoding
if sys.platform == 'win32':
    sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8', errors='replace')
    sys.stderr = io.TextIOWrapper(sys.stderr.buffer, encoding='utf-8', errors='replace')


def get_current_ssid():
    """Ermittelt die SSID des aktuellen WLAN-Netzwerks (Windows)."""
    try:
        if sys.platform == 'win32':
            # Windows: netsh Befehl
            result = subprocess.run(
                ['netsh', 'wlan', 'show', 'interfaces'],
                capture_output=True,
                text=True,
                encoding='utf-8',
                errors='replace'
            )
            
            if result.returncode == 0:
                # Suche nach SSID-Zeile
                for line in result.stdout.split('\n'):
                    if 'SSID' in line and 'BSSID' not in line:
                        # Format: "    SSID                   : MeinNetzwerk"
                        match = re.search(r':\s*(.+)', line)
                        if match:
                            ssid = match.group(1).strip()
                            if ssid:
                                return ssid
        else:
            # Linux/Mac könnten hier andere Befehle nutzen
            pass
    except Exception as e:
        log.warning(f"WLAN SSID konnte nicht ermittelt werden: {e}")
    
    return "Lokales Netzwerk"


class BambuBackendServer:
    """WebSocket Backend Server fuer die Electron UI."""
    
    def __init__(self, host: str = "localhost", port: int = 8765, http_port: int = 8766):
        self.host = host
        self.port = port
        self.http_port = http_port
        
        self.clients: Set = set()
        self.printer: Optional[BambuConnection] = None
        self.camera: Optional[BambuCamera] = None
        
        self._running = False
        self._status_task: Optional[asyncio.Task] = None
        self._camera_task: Optional[asyncio.Task] = None
        self._sdcard_task: Optional[asyncio.Task] = None
        self._sdcard_info: dict = {}
        
        # Printer config
        self._config = load_printer_config()
        
        # SSID einmalig beim Start ermitteln
        self._ssid = get_current_ssid()
        log.info(f"Erkanntes WLAN: {self._ssid}")

        # Lokale Overrides fuer Filament (verhindert sofortiges Zurueckspringen)
        self._filament_override = {
            "type": None,
            "color": None,
            "ts": 0
        }
        
        # Letzte bekannte Werte fuer Event-Erkennung
        self._last_state = {
            "gcode_state": None,
            "light_on": None,
            "speed_level": None,
            "subtask_name": None,
            "bed_target": None,
            "nozzle_target": None,
            "print_percent": None
        }
        
    async def start(self):
        """Startet den WebSocket-Server und HTTP-API."""
        log.info(f"========================================")
        log.info(f"  BAMBU DISPLAY BACKEND GESTARTET")
        log.info(f"========================================")
        log.info(f"WebSocket: ws://{self.host}:{self.port}")
        log.info(f"HTTP API:  http://{self.host}:{self.http_port}")
        
        self._running = True
        
        # HTTP API Server starten
        http_task = asyncio.create_task(self._start_http_server())
        
        # Drucker verbinden (falls Config vorhanden)
        if self._config:
            await self._connect_printer()
        else:
            log.warning("Keine Konfiguration gefunden - warte auf Login")
        
        # WebSocket Server starten
        async with websockets.serve(
            self._handle_client,
            self.host,
            self.port,
            ping_interval=30,
            ping_timeout=10
        ):
            log.info(f"WebSocket Server laeuft - bereit fuer Verbindungen")
            
            # Status-Broadcast-Task starten
            self._status_task = asyncio.create_task(self._broadcast_status_loop())
            
            # Kamera-Task starten
            self._camera_task = asyncio.create_task(self._broadcast_camera_loop())
            
            # SD-Karten-Task starten
            self._sdcard_task = asyncio.create_task(self._update_sdcard_loop())
            
            # Server laeuft bis gestoppt
            try:
                await asyncio.Future()  # Laeuft ewig
            except asyncio.CancelledError:
                pass
    
    async def _start_http_server(self):
        """Startet den HTTP API Server fuer Discovery und Connect."""
        app = web.Application()
        app.router.add_get('/discover', self._http_discover)
        app.router.add_post('/connect', self._http_connect)
        app.router.add_post('/disconnect', self._http_disconnect)
        app.router.add_get('/config', self._http_get_config)
        
        # CORS Headers
        async def cors_middleware(app, handler):
            async def middleware_handler(request):
                if request.method == 'OPTIONS':
                    return web.Response(headers={
                        'Access-Control-Allow-Origin': '*',
                        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
                        'Access-Control-Allow-Headers': 'Content-Type'
                    })
                response = await handler(request)
                response.headers['Access-Control-Allow-Origin'] = '*'
                return response
            return middleware_handler
        
        app.middlewares.append(cors_middleware)
        
        runner = web.AppRunner(app)
        await runner.setup()
        site = web.TCPSite(runner, self.host, self.http_port)
        await site.start()
        log.info(f"HTTP API Server gestartet auf Port {self.http_port}")
    
    async def _http_discover(self, request):
        """HTTP Endpoint: Drucker Discovery."""
        log.info("Discovery angefordert...")
        loop = asyncio.get_event_loop()
        printers = await loop.run_in_executor(None, discover_bambu_printers, 5.0)
        return web.json_response({'printers': printers})
    
    async def _http_connect(self, request):
        """HTTP Endpoint: Mit Drucker verbinden."""
        try:
            data = await request.json()
            ip = data.get('ip')
            serial = data.get('serial')
            access_code = data.get('access_code')
            
            if not all([ip, serial, access_code]):
                return web.json_response({'success': False, 'error': 'Missing fields'}, status=400)
            
            # Config speichern
            config = {
                'ip': ip,
                'serial': serial,
                'access_code': access_code,
                'camera_port': 6000
            }
            save_printer_config(config)
            self._config = config
            
            # Neu verbinden
            await self._connect_printer()
            
            return web.json_response({'success': True})
        except Exception as e:
            return web.json_response({'success': False, 'error': str(e)}, status=500)
    
    async def _http_disconnect(self, request):
        """HTTP Endpoint: Drucker trennen."""
        if self.printer:
            self.printer.disconnect()
            self.printer = None
        if self.camera:
            self.camera.disconnect()
            self.camera = None
        return web.json_response({'success': True})
    
    async def _http_get_config(self, request):
        """HTTP Endpoint: Aktuelle Config abfragen."""
        if self._config:
            # Gebe vollstaendige Config zurueck fuer Auto-Login
            return web.json_response({'config': {
                'ip': self._config.get('ip'),
                'serial': self._config.get('serial'),
                'accessCode': self._config.get('access_code')
            }})
        return web.json_response({'config': None})
    
    async def _connect_printer(self):
        """Verbindet zum Drucker."""
        if not self._config:
            log.warning("Keine Drucker-Konfiguration vorhanden")
            return
        
        log.info(f"Verbinde zum Drucker {self._config['ip']}...")
        
        self.printer = BambuConnection(
            ip=self._config['ip'],
            access_code=self._config['access_code'],
            serial_number=self._config['serial']
        )
        
        if self.printer.connect():
            log.info("Drucker erfolgreich verbunden!")
            
            # Kamera verbinden
            await self._connect_camera()
        else:
            log.error("Drucker-Verbindung fehlgeschlagen")
    
    async def _connect_camera(self):
        """Verbindet zur Kamera."""
        if not self._config:
            return
            
        log.info("Verbinde zur Kamera...")
        
        self.camera = BambuCamera(
            ip=self._config['ip'],
            access_code=self._config['access_code'],
            port=self._config.get('camera_port', 6000)
        )
        
        if not self.camera.connect():
            log.warning("Kamera nicht verfuegbar, verwende Simulation")
            self.camera = BambuCameraSimple()
            self.camera.connect()
    
    async def _handle_client(self, websocket):
        """Handler fuer neue WebSocket-Verbindungen."""
        self.clients.add(websocket)
        client_id = id(websocket)
        log.info(f"Client {client_id} verbunden ({len(self.clients)} aktiv)")
        
        try:
            # Sende initialen Status
            await self._send_status(websocket)
            
            # Empfange Befehle vom Client
            async for message in websocket:
                await self._handle_message(websocket, message)
                
        except websockets.exceptions.ConnectionClosed:
            pass
        finally:
            self.clients.discard(websocket)
            log.info(f"Client {client_id} getrennt ({len(self.clients)} aktiv)")
    
    async def _handle_message(self, websocket, message: str):
        """Verarbeitet eingehende Nachrichten vom Client."""
        try:
            data = json.loads(message)
            cmd = data.get("command")
            
            log.debug(f"Befehl empfangen: {cmd} | Daten: {data}")
            
            if not self.printer:
                await websocket.send(json.dumps({
                    "type": "error",
                    "message": "Drucker nicht verbunden"
                }))
                return
            
            # Befehle verarbeiten
            if cmd == "light_on":
                self.printer.set_light(True)
            
            elif cmd == "light_off":
                self.printer.set_light(False)
            
            elif cmd == "set_speed":
                level = data.get("level", 2)
                self.printer.set_speed(level)
            
            elif cmd == "pause":
                self.printer.pause_print()
            
            elif cmd == "resume":
                self.printer.resume_print()
            
            elif cmd == "stop":
                self.printer.stop_print()
            
            elif cmd == "gcode":
                gcode = data.get("gcode", "")
                if gcode:
                    self.printer.send_gcode(gcode)
            
            elif cmd == "set_temp":
                target = data.get("target")  # "nozzle" oder "bed"
                temp = data.get("temp", 0)
                if target == "nozzle":
                    self.printer.send_gcode(f"M104 S{temp}")
                elif target == "bed":
                    self.printer.send_gcode(f"M140 S{temp}")
            
            elif cmd == "set_fan":
                fan_type = data.get("fan")  # "cooling", "aux", "chamber"
                speed = data.get("speed", 0)
                pwm = int(speed * 255 / 100)
                
                log.info(f"🌀 Lüfter-Befehl empfangen: {fan_type} -> {speed}% (PWM: {pwm})")
                
                # Hinweis: Lüftersteuerung via G-Code funktioniert nur während eines aktiven Drucks!
                # Im IDLE-Zustand ignoriert der Drucker M106-Befehle
                if fan_type == "cooling":
                    gcode = f"M106 P1 S{pwm}\n"
                    log.info(f"🌀 Sende G-Code: {gcode.strip()}")
                    self.printer.send_gcode(gcode)
                elif fan_type == "aux":
                    gcode = f"M106 P2 S{pwm}\n"
                    log.info(f"🌀 Sende G-Code: {gcode.strip()}")
                    self.printer.send_gcode(gcode)
                elif fan_type == "chamber":
                    gcode = f"M106 P3 S{pwm}\n"
                    log.info(f"🌀 Sende G-Code: {gcode.strip()}")
                    self.printer.send_gcode(gcode)
            
            elif cmd == "reconnect":
                await self._connect_printer()
            
            elif cmd == "unload_filament":
                self.printer.unload_filament()
            
            elif cmd == "load_filament":
                tray_id = data.get("tray_id", 254)  # 254 = extern
                temp = data.get("temp", 220)
                self.printer.load_filament(tray_id, temp)
            
            elif cmd == "set_filament_type":
                filament_type = data.get("type", "PLA")
                # Sende Filament-Typ an Drucker (über Tray Info)
                self.printer.set_filament_type(filament_type)
                # Lokal cachen fuer UI
                self._filament_override["type"] = filament_type
                self._filament_override["ts"] = time.time()
            
            elif cmd == "set_filament_color":
                color = data.get("color", "#888888")
                # Sende Filament-Farbe an Drucker
                self.printer.set_filament_color(color)
                # Lokal cachen fuer UI
                self._filament_override["color"] = color
                self._filament_override["ts"] = time.time()

            elif cmd == "calibration":
                calib_type = data.get("type")
                log.info(f"Kalibrierung gestartet: {calib_type}")
                
                # Bambu Lab spezifische Kalibrierungsbefehle via MQTT
                if calib_type == "vibration":
                    # Vibrationskompensation (Input Shaper)
                    self.printer.start_calibration("vibration")
                    log.info("Vibrationskalibrierung gesendet")
                elif calib_type == "motor_noise":
                    # Motor Noise Cancellation
                    self.printer.start_calibration("motor_noise")
                    log.info("Motor Noise Cancellation gesendet")
                elif calib_type == "flow_dynamics":
                    # Flow Dynamics (Pressure Advance)
                    self.printer.start_calibration("flow_dynamics")
                    log.info("Flow Dynamics Kalibrierung gesendet")
                elif calib_type == "auto_level":
                    # Bed Leveling
                    self.printer.start_calibration("bed_level")
                    log.info("Auto-Leveling gesendet")
                else:
                    log.warning(f"Unbekannter Kalibrierungstyp: {calib_type}")
                    await websocket.send(json.dumps({
                        "type": "error",
                        "message": f"Unbekannter Kalibrierungstyp: {calib_type}"
                    }))
                    return
            
            elif cmd == "get_status":
                await self._send_status(websocket)
            
            # Bestaetigung senden
            await websocket.send(json.dumps({
                "type": "ack",
                "command": cmd
            }))
            
        except json.JSONDecodeError:
            log.error("Ungueltige JSON-Nachricht empfangen")
        except Exception as e:
            log.exception(f"Fehler bei Befehlsverarbeitung: {e}")
    
    async def _send_status(self, websocket):
        """Sendet den aktuellen Status an einen Client."""
        if not self.printer or not self._config:
            status_data = {
                "type": "status",
                "connected": False,
                "printer_ip": self._config.get('ip', '') if self._config else '',
                "serial_number": self._config.get('serial', '') if self._config else ''
            }
        else:
            s = self.printer.status

            # Override Filament-Werte falls Drucker noch nicht aktualisiert hat
            override_active = (time.time() - self._filament_override["ts"]) < 600
            filament_type = s.filament_type
            filament_color = s.filament_color
            if override_active:
                override_type = self._filament_override["type"]
                override_color = self._filament_override["color"]

                if override_type:
                    # Wenn Drucker bereits aktualisiert hat, Override loeschen
                    if s.filament_type == override_type:
                        self._filament_override["type"] = None
                    else:
                        filament_type = override_type

                if override_color:
                    expected_color = override_color.lstrip("#").upper() + "FF"
                    # Wenn Drucker bereits aktualisiert hat, Override loeschen
                    if s.filament_color == expected_color:
                        self._filament_override["color"] = None
                    else:
                        filament_color = expected_color

            status_data = {
                "type": "status",
                "connected": s.connected,
                "printer_ip": self._config.get('ip', ''),
                "serial_number": self._config.get('serial', ''),
                
                # Geräteinfo
                "product_name": s.product_name,
                "firmware_version": s.firmware_version,
                
                # Temperaturen
                "bed_temp": s.bed_temp,
                "bed_target": s.bed_target,
                "nozzle_temp": s.nozzle_temp,
                "nozzle_target": s.nozzle_target,
                
                # Druckstatus
                "gcode_state": s.gcode_state,
                "print_percent": s.print_percent,
                "remaining_time": s.remaining_time,
                "current_layer": s.current_layer,
                "total_layers": s.total_layers,
                
                # Geschwindigkeit & Luefter
                "speed_level": s.speed_level,
                "cooling_fan": s.cooling_fan,
                "aux_fan": s.aux_fan,
                "chamber_fan": s.chamber_fan,
                
                # Sonstiges
                "wifi_signal": s.wifi_signal,
                "light_on": s.light_on,
                "subtask_name": s.subtask_name,
                "gcode_file": s.gcode_file,
                "gcode_start_time": s.gcode_start_time,
                "ams_exists": s.ams_exists,
                "sdcard": s.sdcard,
                
                # SD-Karten-Details (via FTP)
                "sdcard_info": self._sdcard_info,
                
                # Netzwerk-Infos (aus config und System)
                "printer_ip": self._config.get('ip', '') if self._config else '',
                "access_code": self._config.get('access_code', '') if self._config else '',
                "ssid": self._ssid,  # SSID des aktuellen Netzwerks
                
                # Filament-Info
                "filament_type": filament_type,
                "filament_color": filament_color,
                "tray_now": s.tray_now,
                
                # Kalibrierung
                "calibration_active": s.calibration_active,
                "calibration_type": s.calibration_type,
                "print_type": s.print_type,
                "mc_print_sub_stage": s.mc_print_sub_stage,
                
                # Raw Data für erweiterte Infos (z.B. SSID)
                "raw_data": s.raw_data
            }
        
        await websocket.send(json.dumps(status_data))
    
    async def _broadcast_status_loop(self):
        """Sendet regelmaessig Status-Updates an alle Clients."""
        while self._running:
            if self.clients and self.printer:
                # Prüfe auf Statusänderungen und sende Events
                await self._check_for_events()
                
                for client in list(self.clients):
                    try:
                        await self._send_status(client)
                    except:
                        pass
            
            await asyncio.sleep(1)  # Status alle 1 Sekunde
    
    async def _check_for_events(self):
        """Prüft auf Statusänderungen und sendet Events."""
        if not self.printer:
            return
        
        s = self.printer.status
        events = []
        
        # Druckstatus-Änderung
        if self._last_state["gcode_state"] is not None and s.gcode_state != self._last_state["gcode_state"]:
            old_state = self._last_state["gcode_state"]
            new_state = s.gcode_state
            state_names = {
                "IDLE": "Bereit",
                "RUNNING": "Druckt",
                "PAUSE": "Pausiert",
                "FINISH": "Fertig",
                "FAILED": "Fehlgeschlagen",
                "PREPARE": "Vorbereitung"
            }
            events.append({
                "event": "state_change",
                "message": f"Status: {state_names.get(old_state, old_state)} → {state_names.get(new_state, new_state)}",
                "icon": "exchange-alt"
            })
        self._last_state["gcode_state"] = s.gcode_state
        
        # Licht-Änderung
        if self._last_state["light_on"] is not None and s.light_on != self._last_state["light_on"]:
            events.append({
                "event": "light_change",
                "message": f"Licht {'eingeschaltet' if s.light_on else 'ausgeschaltet'}",
                "icon": "lightbulb"
            })
        self._last_state["light_on"] = s.light_on
        
        # Geschwindigkeits-Änderung
        if self._last_state["speed_level"] is not None and s.speed_level != self._last_state["speed_level"]:
            speed_names = {1: "Silent", 2: "Standard", 3: "Sport", 4: "Ludicrous"}
            events.append({
                "event": "speed_change",
                "message": f"Geschwindigkeit: {speed_names.get(s.speed_level, s.speed_level)}",
                "icon": "tachometer-alt"
            })
        self._last_state["speed_level"] = s.speed_level
        
        # Neuer Druckjob
        if self._last_state["subtask_name"] is not None and s.subtask_name != self._last_state["subtask_name"] and s.subtask_name:
            events.append({
                "event": "new_print",
                "message": f"Neuer Druck: {s.subtask_name}",
                "icon": "print"
            })
        self._last_state["subtask_name"] = s.subtask_name
        
        # Bett-Temperatur Ziel geändert
        if self._last_state["bed_target"] is not None and abs(s.bed_target - self._last_state["bed_target"]) > 5:
            if s.bed_target > 0:
                events.append({
                    "event": "temp_change",
                    "message": f"Bett Ziel: {s.bed_target}°C",
                    "icon": "border-all"
                })
            elif self._last_state["bed_target"] > 0:
                events.append({
                    "event": "temp_change",
                    "message": "Bett Heizung aus",
                    "icon": "border-all"
                })
        self._last_state["bed_target"] = s.bed_target
        
        # Düsen-Temperatur Ziel geändert
        if self._last_state["nozzle_target"] is not None and abs(s.nozzle_target - self._last_state["nozzle_target"]) > 5:
            if s.nozzle_target > 0:
                events.append({
                    "event": "temp_change",
                    "message": f"Düse Ziel: {s.nozzle_target}°C",
                    "icon": "fire"
                })
            elif self._last_state["nozzle_target"] > 0:
                events.append({
                    "event": "temp_change",
                    "message": "Düse Heizung aus",
                    "icon": "fire"
                })
        self._last_state["nozzle_target"] = s.nozzle_target
        
        # Druck abgeschlossen (100%)
        if self._last_state["print_percent"] is not None:
            if self._last_state["print_percent"] < 100 and s.print_percent == 100:
                events.append({
                    "event": "print_complete",
                    "message": "Druck abgeschlossen! 🎉",
                    "icon": "check-circle"
                })
        self._last_state["print_percent"] = s.print_percent
        
        # Events an alle Clients senden
        for event in events:
            event_data = json.dumps({
                "type": "event",
                **event
            })
            for client in list(self.clients):
                try:
                    await client.send(event_data)
                except:
                    pass
    
    async def _broadcast_camera_loop(self):
        """Sendet Kamera-Frames an alle Clients."""
        import cv2
        
        camera_streaming = False
        
        while self._running:
            if self.clients and self.camera:
                frame = self.camera.get_frame()
                if frame is not None:
                    # Log nur beim Start des Streams
                    if not camera_streaming:
                        log.info("Kamera-Stream gestartet")
                        camera_streaming = True
                    
                    # Frame zu JPEG komprimieren und Base64 kodieren
                    _, buffer = cv2.imencode('.jpg', frame, [cv2.IMWRITE_JPEG_QUALITY, 70])
                    jpg_base64 = base64.b64encode(buffer).decode('utf-8')
                    
                    frame_data = json.dumps({
                        "type": "camera_frame",
                        "frame": jpg_base64
                    })
                    
                    for client in list(self.clients):
                        try:
                            await client.send(frame_data)
                        except:
                            pass
                else:
                    # Kein Frame verfuegbar
                    if camera_streaming:
                        log.info("Kamera-Stream pausiert")
                        camera_streaming = False
            else:
                # Keine Clients oder Kamera
                if camera_streaming:
                    log.info("Kamera-Stream pausiert (keine Clients)")
                    camera_streaming = False
            
            await asyncio.sleep(0.1)  # ~10 FPS
    
    async def _update_sdcard_loop(self):
        """Aktualisiert SD-Karten-Infos periodisch (alle 30 Sekunden)."""
        first_run = True
        while self._running:
            try:
                # FTP-Abfrage in Thread ausfuehren um Event-Loop nicht zu blockieren
                loop = asyncio.get_event_loop()
                self._sdcard_info = await loop.run_in_executor(None, get_sd_card_status)
                # Nur beim ersten Mal loggen
                if first_run:
                    log.info(f"SD-Karte: {self._sdcard_info.get('file_count', 0)} Dateien gefunden")
                    first_run = False
            except Exception as e:
                log.warning(f"SD-Karte Fehler: {e}")
                self._sdcard_info = {'available': False, 'error': str(e)}
            
            await asyncio.sleep(30)  # Alle 30 Sekunden aktualisieren
    
    def stop(self):
        """Stoppt den Server."""
        self._running = False
        
        if self._status_task:
            self._status_task.cancel()
        if self._camera_task:
            self._camera_task.cancel()
        if self._sdcard_task:
            self._sdcard_task.cancel()
        
        if self.camera:
            self.camera.disconnect()
        if self.printer:
            self.printer.disconnect()
        
        log.info("Server gestoppt")


async def main():
    """Hauptfunktion."""
    server = BambuBackendServer(host="localhost", port=8765)
    
    try:
        await server.start()
    except KeyboardInterrupt:
        log.info("Beende Server...")
        server.stop()


if __name__ == "__main__":
    log.info("=" * 50)
    log.info("  BAMBU LAB BACKEND SERVER")
    log.info("=" * 50)
    
    asyncio.run(main())
