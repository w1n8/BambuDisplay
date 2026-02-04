"""
Bambu Lab P1S Verbindungsmodul

Dieses Modul stellt die Verbindung zum Drucker über MQTT her
und empfängt Live-Status-Updates.
"""

import json
import ssl
import time
import logging
import threading
from dataclasses import dataclass, field
from typing import Callable, Optional
import paho.mqtt.client as mqtt

# Logging Setup
log = logging.getLogger('BambuConn')

from config import (
    PRINTER_IP, 
    ACCESS_CODE, 
    SERIAL_NUMBER,
    MQTT_PORT,
    MQTT_USERNAME
)


@dataclass
class PrinterStatus:
    """Speichert den aktuellen Druckerstatus."""
    
    # Verbindungsstatus
    connected: bool = False
    
    # Geräteinfo
    product_name: str = ""
    firmware_version: str = ""
    
    # Temperaturen
    bed_temp: float = 0.0
    bed_target: float = 0.0
    nozzle_temp: float = 0.0
    nozzle_target: float = 0.0
    
    # Druckfortschritt
    gcode_state: str = "IDLE"  # IDLE, RUNNING, PAUSED, FAILED, FINISH
    print_percent: int = 0
    remaining_time: int = 0  # Minuten
    current_layer: int = 0
    total_layers: int = 0
    
    # Geschwindigkeit
    speed_level: int = 2  # 1=Silent, 2=Standard, 3=Sport, 4=Ludicrous
    
    # Lüfter (Prozent)
    cooling_fan: int = 0
    aux_fan: int = 0
    chamber_fan: int = 0
    
    # AMS (Automatic Material System)
    ams_exists: bool = False
    current_filament: str = ""
    
    # Aktuelles Filament (vt_tray = externer Spulenhalter)
    filament_type: str = ""        # z.B. "PLA", "PETG", "ABS"
    filament_color: str = ""       # Hex-Farbe z.B. "FF5733FF"
    tray_now: int = 255             # Aktive Tray-ID (254=extern, 255=keine)
    vt_tray: dict = field(default_factory=dict)
    
    # WiFi
    wifi_signal: int = 0
    
    # Kammerlicht
    light_on: bool = False
    
    # SD-Karte
    sdcard: bool = False
    
    # Aktueller Druckjob
    subtask_name: str = ""
    gcode_file: str = ""           # Pfad zur G-Code Datei
    gcode_start_time: int = 0       # Unix-Timestamp Druckstart
    
    # Kalibrierung
    print_type: str = ""            # "idle", "print", "calibration", etc.
    mc_print_sub_stage: int = 0     # Sub-Stage (Kalibrierungsschritt)
    calibration_active: bool = False
    calibration_type: str = ""      # z.B. "bed_level", "vibration"
    
    # Rohdaten für erweiterte Nutzung
    raw_data: dict = field(default_factory=dict)


class BambuConnection:
    """Hauptklasse für die Verbindung zum Bambu Lab P1S."""
    
    def __init__(
        self,
        ip: str = PRINTER_IP,
        access_code: str = ACCESS_CODE,
        serial_number: str = SERIAL_NUMBER,
        on_status_update: Optional[Callable[[PrinterStatus], None]] = None
    ):
        self.ip = ip
        self.access_code = access_code
        self.serial_number = serial_number
        self.on_status_update = on_status_update
        
        self.status = PrinterStatus()
        self._client: Optional[mqtt.Client] = None
        self._connected = False
        self._last_pushall = 0
        self._last_jobinfo_request = 0
        
        # MQTT Topics
        self._report_topic = f"device/{serial_number}/report"
        self._request_topic = f"device/{serial_number}/request"
    
    def connect(self) -> bool:
        """Stellt die Verbindung zum Drucker her."""
        try:
            # MQTT Client erstellen (v2 API)
            self._client = mqtt.Client(
                callback_api_version=mqtt.CallbackAPIVersion.VERSION2,
                client_id=f"bambu_display_{int(time.time())}"
            )
            
            # Callbacks setzen
            self._client.on_connect = self._on_connect
            self._client.on_disconnect = self._on_disconnect
            self._client.on_message = self._on_message
            
            # Authentifizierung
            self._client.username_pw_set(MQTT_USERNAME, self.access_code)
            
            # TLS Konfiguration (Bambu nutzt selbstsignierte Zertifikate)
            self._client.tls_set(cert_reqs=ssl.CERT_NONE)
            self._client.tls_insecure_set(True)
            
            # Verbinden
            print(f"🔄 Verbinde zu {self.ip}:{MQTT_PORT}...")
            self._client.connect(self.ip, MQTT_PORT, keepalive=60)
            
            # Starte MQTT Loop in separatem Thread
            self._client.loop_start()
            
            # Warte auf Verbindung
            timeout = 10
            while not self._connected and timeout > 0:
                time.sleep(0.5)
                timeout -= 0.5
            
            return self._connected
            
        except Exception as e:
            print(f"❌ Verbindungsfehler: {e}")
            return False
    
    def disconnect(self):
        """Trennt die Verbindung zum Drucker."""
        if self._client:
            self._client.loop_stop()
            self._client.disconnect()
            self._connected = False
            self.status.connected = False
            print("🔌 Verbindung getrennt")
    
    def _on_connect(self, client, userdata, flags, reason_code, properties):
        """Callback bei erfolgreicher Verbindung."""
        if reason_code == 0:
            print(f"✅ Verbunden mit Drucker {self.serial_number}")
            self._connected = True
            self.status.connected = True
            
            # Abonniere Status-Updates
            client.subscribe(self._report_topic)
            print(f"📬 Abonniere Topic: {self._report_topic}")
            
            # Fordere vollständigen Status an
            self._request_full_status()
        else:
            print(f"❌ Verbindung fehlgeschlagen: {reason_code}")
    
    def _on_disconnect(self, client, userdata, flags, reason_code, properties):
        """Callback bei Verbindungsabbruch."""
        self._connected = False
        self.status.connected = False
        print(f"⚠️ Verbindung verloren: {reason_code}")
    
    # Bekannte Fehlercodes
    ERROR_CODES = {
        84033543: "Drucker nicht bereit - bitte fertigen Druck am Display bestätigen",
        84033539: "Drucker ist beschäftigt",
        84033540: "Aktion nicht erlaubt im aktuellen Zustand",
    }
    
    def _on_message(self, client, userdata, message):
        """Callback für eingehende MQTT Nachrichten."""
        try:
            payload = json.loads(message.payload.decode('utf-8'))
            
            # Logge wichtige Antworten vom Drucker
            if "print" in payload and isinstance(payload["print"], dict):
                cmd = payload["print"].get("command", "")
                result = payload["print"].get("result", "")
                err_code = payload["print"].get("err_code", 0)
                reason = payload["print"].get("reason", "")
                
                # Logge Antworten auf Steuerungsbefehle
                if cmd in ["pause", "resume", "stop", "calibration", "gcode_file", "project_file"]:
                    if err_code and err_code != 0:
                        err_msg = self.ERROR_CODES.get(err_code, f"Unbekannter Fehler")
                        err_hex = hex(err_code) if isinstance(err_code, int) else err_code
                        log.error(f"❌ FEHLER bei '{cmd}': Code {err_code} ({err_hex}) - {err_msg}")
                        print(f"❌ Befehl '{cmd}' fehlgeschlagen: {err_msg}")
                    elif result == "fail":
                        log.error(f"❌ Drucker-Fehler bei '{cmd}': {payload['print']}")
                        print(f"❌ Befehl '{cmd}' abgelehnt: {reason or 'Unbekannter Grund'}")
                    elif result == "success":
                        log.info(f"✅ MQTT RX <- command={cmd} erfolgreich")
                        print(f"✅ Befehl '{cmd}' erfolgreich ausgeführt")
                    else:
                        # Logge auch unbekannte Antworten
                        log.debug(f"📨 MQTT RX <- command={cmd}: {payload['print']}")
            
            self._parse_status(payload)
            
            # Callback aufrufen wenn definiert
            if self.on_status_update:
                self.on_status_update(self.status)
                
        except json.JSONDecodeError:
            print(f"⚠️ Ungültige JSON-Daten empfangen")
        except Exception as e:
            print(f"⚠️ Fehler beim Verarbeiten: {e}")
    
    def _parse_status(self, data: dict):
        """Parst die empfangenen Statusdaten."""
        # Speichere Rohdaten (print-Felder zusammenführen, damit subtask_name erhalten bleibt)
        if "print" in data and isinstance(data.get("print"), dict):
            existing_print = self.status.raw_data.get("print")
            if isinstance(existing_print, dict):
                merged_print = existing_print.copy()
                merged_print.update(data["print"])
                self.status.raw_data["print"] = merged_print
            else:
                self.status.raw_data["print"] = data["print"]
        
        # Update andere Top-Level Keys
        for key, value in data.items():
            if key != "print":
                self.status.raw_data[key] = value
        
        # Info-Daten (von get_version)
        if "info" in data:
            info_data = data["info"]
            if "module" in info_data:
                for module in info_data["module"]:
                    if module.get("name") == "ota":
                        self.status.product_name = module.get("product_name", "")
                        self.status.firmware_version = module.get("sw_ver", "")
                        break
        
        # Hauptdaten sind oft in "print" verschachtelt
        print_data = data.get("print", data)
        
        # Temperaturen
        if "bed_temper" in print_data:
            self.status.bed_temp = float(print_data["bed_temper"])
        if "bed_target_temper" in print_data:
            self.status.bed_target = float(print_data["bed_target_temper"])
        if "nozzle_temper" in print_data:
            self.status.nozzle_temp = float(print_data["nozzle_temper"])
        if "nozzle_target_temper" in print_data:
            self.status.nozzle_target = float(print_data["nozzle_target_temper"])
        
        # Druckstatus
        if "gcode_state" in print_data:
            new_state = print_data["gcode_state"]
            if new_state != self.status.gcode_state:
                print(f"📊 Status-Wechsel: {self.status.gcode_state} → {new_state}")
            self.status.gcode_state = new_state
        if "mc_percent" in print_data:
            self.status.print_percent = int(print_data["mc_percent"])
        if "mc_remaining_time" in print_data:
            self.status.remaining_time = int(print_data["mc_remaining_time"])
        if "layer_num" in print_data:
            self.status.current_layer = int(print_data["layer_num"])
        if "total_layer_num" in print_data:
            self.status.total_layers = int(print_data["total_layer_num"])
        
        # Geschwindigkeit
        if "spd_lvl" in print_data:
            self.status.speed_level = int(print_data["spd_lvl"])
        
        # Lüfter - Werte können als String kommen und sind im Bereich 0-15 oder 0-100
        # cooling_fan_speed = Part Cooling Fan
        for field in ["cooling_fan_speed", "fan_speed"]:
            if field in print_data:
                raw_value = print_data[field]
                try:
                    value = int(str(raw_value).replace("%", ""))
                    # Bambu sendet oft 0-15 Skalierung, umrechnen auf 0-100%
                    if value <= 15 and value > 0:
                        value = int(value * 100 / 15)
                    self.status.cooling_fan = value
                except (ValueError, TypeError):
                    pass
                break
        # big_fan1_speed = Aux Fan
        for field in ["big_fan1_speed", "aux_fan_speed"]:
            if field in print_data:
                raw_value = print_data[field]
                try:
                    value = int(str(raw_value).replace("%", ""))
                    if value <= 15 and value > 0:
                        value = int(value * 100 / 15)
                    self.status.aux_fan = value
                except (ValueError, TypeError):
                    pass
                break
        # big_fan2_speed = Chamber Fan / Heatbreak Fan
        for field in ["big_fan2_speed", "chamber_fan_speed", "heatbreak_fan_speed"]:
            if field in print_data:
                raw_value = print_data[field]
                try:
                    value = int(str(raw_value).replace("%", ""))
                    if value <= 15 and value > 0:
                        value = int(value * 100 / 15)
                    self.status.chamber_fan = value
                except (ValueError, TypeError):
                    pass
                break
        
        # WiFi
        if "wifi_signal" in print_data:
            self.status.wifi_signal = int(print_data["wifi_signal"].replace("dBm", ""))
        
        # Licht
        if "lights_report" in print_data:
            for light in print_data["lights_report"]:
                if light.get("node") == "chamber_light":
                    self.status.light_on = light.get("mode") == "on"
        
        # Druckjob-Name
        if "subtask_name" in print_data:
            self.status.subtask_name = print_data["subtask_name"]
        elif "task_name" in print_data:
            self.status.subtask_name = print_data["task_name"]
        elif "project_name" in print_data:
            self.status.subtask_name = print_data["project_name"]
        elif "title" in print_data:
            self.status.subtask_name = print_data["title"]
        
        # G-Code Datei
        if "gcode_file" in print_data:
            self.status.gcode_file = print_data["gcode_file"]

        # Fallback: subtask_name aus gcode_file ableiten
        if not self.status.subtask_name and self.status.gcode_file:
            # Pfad entfernen und Endungen säubern
            name = self.status.gcode_file.split("/")[-1].split("\\")[-1]
            name = name.replace(".gcode.3mf", "").replace(".3mf", "").replace(".gcode", "")
            if name:
                self.status.subtask_name = name
        
        # Druckstart-Zeit (Unix-Timestamp)
        if "gcode_start_time" in print_data:
            try:
                self.status.gcode_start_time = int(print_data["gcode_start_time"])
            except (ValueError, TypeError):
                pass
        
        # SD-Karte
        if "sdcard" in print_data:
            self.status.sdcard = bool(print_data["sdcard"])
        
        # AMS - prüfen ob AMS Daten vorhanden sind
        if "ams" in print_data:
            ams_data = print_data["ams"]
            # Prüfe ob AMS wirklich existiert (nicht nur ein leeres dict)
            self.status.ams_exists = bool(ams_data) and (
                isinstance(ams_data, dict) or 
                (isinstance(ams_data, list) and len(ams_data) > 0)
            )
        else:
            self.status.ams_exists = False
        
        # Aktive Tray (welches Filament ist geladen)
        if "tray_now" in print_data:
            self.status.tray_now = int(print_data["tray_now"])
        
        # Externes Filament (vt_tray = externer Spulenhalter ohne AMS)
        if "vt_tray" in print_data:
            vt = print_data["vt_tray"]
            self.status.filament_type = vt.get("tray_type", "")
            self.status.filament_color = vt.get("tray_color", "")
            self.status.vt_tray = vt
        
        # Kalibrierung / Print-Typ
        if "print_type" in print_data:
            self.status.print_type = print_data["print_type"]
            # Prüfe ob Kalibrierung läuft
            self.status.calibration_active = self.status.print_type == "calibration"
        
        # Sub-Stage (zeigt Fortschritt bei Kalibrierung)
        if "mc_print_sub_stage" in print_data:
            self.status.mc_print_sub_stage = int(print_data["mc_print_sub_stage"])
        
        # Kalibrierungs-spezifische Fortschrittswerte
        # Bei Kalibrierung: gcode_state oft "RUNNING" aber mit print_type="calibration"
        if self.status.calibration_active:
            # subtask_name enthält oft den Kalibrierungstyp
            calib_name = self.status.subtask_name.lower() if self.status.subtask_name else ""
            if "level" in calib_name or "bed" in calib_name:
                self.status.calibration_type = "bed_level"
            elif "vibr" in calib_name or "resonan" in calib_name:
                self.status.calibration_type = "vibration"
            elif "flow" in calib_name or "dynamic" in calib_name:
                self.status.calibration_type = "flow_dynamics"
            elif "noise" in calib_name or "motor" in calib_name:
                self.status.calibration_type = "motor_noise"
            else:
                self.status.calibration_type = "unknown"
    
    def _request_full_status(self, force: bool = False):
        """Fordert den vollständigen Druckerstatus an."""
        # Verhindere zu häufige Anfragen (max alle 5 Minuten für P1S)
        now = time.time()
        if not force and now - self._last_pushall < 300:  # 5 Minuten
            return
        
        self._last_pushall = now
        
        # Druckstatus anfordern
        command = {
            "pushing": {
                "sequence_id": str(int(time.time())),
                "command": "pushall",
                "version": 1,
                "push_target": 1
            }
        }
        self._send_command(command)
        
        # Geräteinfo anfordern
        info_command = {
            "info": {
                "sequence_id": str(int(time.time())),
                "command": "get_version"
            }
        }
        self._send_command(info_command)
        
        print("📤 Vollständiger Status angefordert")
    
    def _send_command(self, command: dict, qos: int = 0) -> bool:
        """Sendet einen Befehl an den Drucker.
        
        Args:
            command: Der zu sendende Befehl als Dictionary
            qos: Quality of Service Level (0, 1 oder 2). 
                 Für Drucksteuerung (pause/resume/stop) wird QoS 1 empfohlen.
        """
        if self._client and self._connected:
            payload = json.dumps(command)
            log.info(f"MQTT TX -> {payload}")
            result = self._client.publish(self._request_topic, payload, qos=qos)
            log.info(f"MQTT publish result: rc={result.rc}, mid={result.mid}, qos={qos}")
            return result.rc == 0
        else:
            log.warning(f"Befehl nicht gesendet - Verbindung fehlt (connected={self._connected})")
            return False
    
    # === STEUERUNGSFUNKTIONEN ===
    
    def set_light(self, on: bool):
        """Schaltet das Kammerlicht ein/aus."""
        command = {
            "system": {
                "sequence_id": str(int(time.time())),
                "command": "ledctrl",
                "led_node": "chamber_light",
                "led_mode": "on" if on else "off",
                "led_on_time": 500,
                "led_off_time": 500,
                "loop_times": 0,
                "interval_time": 0
            }
        }
        self._send_command(command)
        print(f"💡 Licht {'ein' if on else 'aus'}geschaltet")
    
    def set_speed(self, level: int):
        """
        Setzt die Druckgeschwindigkeit.
        1 = Silent, 2 = Standard, 3 = Sport, 4 = Ludicrous
        """
        if level < 1 or level > 4:
            print("⚠️ Ungültiges Speed-Level (1-4)")
            return
        
        command = {
            "print": {
                "sequence_id": str(int(time.time())),
                "command": "print_speed",
                "param": str(level)
            }
        }
        self._send_command(command)
        speed_names = {1: "Silent", 2: "Standard", 3: "Sport", 4: "Ludicrous"}
        print(f"🚀 Geschwindigkeit: {speed_names[level]}")
    
    def pause_print(self):
        """Pausiert den aktuellen Druck."""
        command = {
            "print": {
                "sequence_id": str(int(time.time())),
                "command": "pause"
            }
        }
        self._send_command(command, qos=1)
        print("⏸️ Druck pausiert")
    
    def resume_print(self):
        """Setzt den pausierten Druck fort."""
        command = {
            "print": {
                "sequence_id": str(int(time.time())),
                "command": "resume"
            }
        }
        self._send_command(command, qos=1)
        print("▶️ Druck fortgesetzt")
    
    def stop_print(self):
        """Stoppt den aktuellen Druck."""
        command = {
            "print": {
                "sequence_id": str(int(time.time())),
                "command": "stop"
            }
        }
        self._send_command(command, qos=1)
        print("⏹️ Druck gestoppt")
    
    def send_gcode(self, gcode: str):
        """Sendet einen G-Code Befehl an den Drucker."""
        command = {
            "print": {
                "sequence_id": str(int(time.time())),
                "command": "gcode_line",
                "param": gcode
            }
        }
        self._send_command(command)
        print(f"📝 G-Code gesendet: {gcode}")
    
    def unload_filament(self):
        """Entlädt das Filament aus dem Extruder."""
        command = {
            "print": {
                "sequence_id": str(int(time.time())),
                "command": "unload_filament"
            }
        }
        self._send_command(command)
        print("📤 Filament wird entladen...")
    
    def load_filament(self, tray_id: int = 254, temp: int = 220):
        """
        Lädt Filament vom externen Spulenhalter (oder AMS-Tray).
        tray_id: 254 = externer Spulenhalter, 0-15 = AMS Trays
        temp: Ladetemperatur
        """
        command = {
            "print": {
                "sequence_id": str(int(time.time())),
                "command": "ams_change_filament",
                "target": tray_id,
                "curr_temp": temp,
                "tar_temp": temp
            }
        }
        self._send_command(command)
        print(f"📥 Filament wird geladen (Tray {tray_id}, {temp}°C)...")
    
    def set_filament_type(self, filament_type: str):
        """
        Setzt den Filament-Typ für den externen Spulenhalter (vt_tray).
        filament_type: z.B. "PLA", "PETG", "ABS", etc.
        """
        vt_tray = dict(self.status.vt_tray) if isinstance(self.status.vt_tray, dict) else {}
        vt_tray.update({
            "tray_id": vt_tray.get("tray_id", 254),
            "tray_type": filament_type,
            "tray_info_idx": vt_tray.get("tray_info_idx", filament_type)
        })

        command = {
            "print": {
                "sequence_id": str(int(time.time())),
                "command": "pushall",
                "push_target": 1,
                "vt_tray": vt_tray
            }
        }
        self._send_command(command)
        # Aktualisiere lokalen Status sofort
        self.status.filament_type = filament_type
        print(f"🎯 Filament-Typ gesetzt: {filament_type}")
    
    def start_calibration(self, calib_type: str):
        """
        Startet eine Kalibrierung auf dem Drucker.
        calib_type: 'vibration', 'motor_noise', 'flow_dynamics', 'bed_level'
        
        Für P1-Serie: Verwendet gcode_file als Fallback wenn calibration nicht funktioniert.
        """
        log.info(f"=== Starte Kalibrierung: {calib_type} ===")
        
        # Bitmask für calibration command (wie in BambuStudio)
        # bit 0 (1): xcam_cali
        # bit 1 (2): bed_leveling  
        # bit 2 (4): vibration
        # bit 3 (8): motor_noise
        calib_options = {
            "bed_level": 2,       # bit 1
            "vibration": 4,       # bit 2
            "motor_noise": 8,     # bit 3
            "flow_dynamics": 1,   # bit 0 (nur X1)
        }
        
        option = calib_options.get(calib_type, 0)
        
        if option == 0:
            log.error(f"Unbekannter Kalibrierungstyp: {calib_type}")
            print(f"⚠️ Unbekannter Kalibrierungstyp: {calib_type}")
            return
        
        # Methode 1: Versuche den calibration Command (neuere Firmware)
        command = {
            "print": {
                "sequence_id": str(int(time.time())),
                "command": "calibration",
                "option": option
            }
        }
        log.info(f"Sende calibration command: option={option}")
        result = self._send_command(command)
        
        # Methode 2: Als Backup auch gcode_file senden (P1-Serie / ältere Firmware)
        # auto_cali_for_user.gcode führt alle Kalibrierungen durch
        if calib_type in ["bed_level", "vibration", "motor_noise"]:
            time.sleep(0.5)  # Kurz warten
            backup_cmd = {
                "print": {
                    "sequence_id": str(int(time.time())),
                    "command": "gcode_file", 
                    "param": "/usr/etc/print/auto_cali_for_user.gcode"
                }
            }
            log.info(f"Sende gcode_file Backup: auto_cali_for_user.gcode")
            self._send_command(backup_cmd)
        
        log.info(f"🔧 Kalibrierung '{calib_type}' Befehle gesendet")
        print(f"🔧 Kalibrierung '{calib_type}' gestartet")
    
    def set_filament_color(self, color: str):
        """
        Setzt die Filament-Farbe für den externen Spulenhalter.
        color: Hex-Farbe (z.B. "#FF0000")
        """
        # Konvertiere Hex zu RGBA Format für Bambu (ohne # und mit FF am Ende)
        if color.startswith('#'):
            color = color[1:]
        color_rgba = color.upper() + "FF"  # FF = volle Deckkraft
        
        vt_tray = dict(self.status.vt_tray) if isinstance(self.status.vt_tray, dict) else {}
        vt_tray.update({
            "tray_id": vt_tray.get("tray_id", 254),
            "tray_color": color_rgba,
            "tray_type": vt_tray.get("tray_type", self.status.filament_type),
            "tray_info_idx": vt_tray.get("tray_info_idx", self.status.filament_type)
        })

        command = {
            "print": {
                "sequence_id": str(int(time.time())),
                "command": "pushall",
                "push_target": 1,
                "vt_tray": vt_tray
            }
        }
        self._send_command(command)
        # Aktualisiere lokalen Status sofort
        self.status.filament_color = color_rgba
        print(f"🎨 Filament-Farbe gesetzt: {color} -> {color_rgba}")


def format_time(minutes: int) -> str:
    """Formatiert Minuten in lesbare Zeit."""
    if minutes <= 0:
        return "--:--"
    hours = minutes // 60
    mins = minutes % 60
    return f"{hours:02d}:{mins:02d}"


def main():
    """Hauptfunktion zum Testen der Verbindung."""
    
    def on_status(status: PrinterStatus):
        """Callback für Status-Updates."""
        # Bildschirm "aufräumen" mit einfachem Trenner
        print("\n" + "=" * 50)
        print(f"🖨️  BAMBU LAB P1S STATUS")
        print("=" * 50)
        print(f"Status:      {status.gcode_state}")
        print(f"Druckjob:    {status.subtask_name or 'Keiner'}")
        print(f"Fortschritt: {status.print_percent}%")
        print(f"Restzeit:    {format_time(status.remaining_time)}")
        print(f"Layer:       {status.current_layer}/{status.total_layers}")
        print("-" * 50)
        print(f"Düse:        {status.nozzle_temp:.1f}°C / {status.nozzle_target:.1f}°C")
        print(f"Bett:        {status.bed_temp:.1f}°C / {status.bed_target:.1f}°C")
        print(f"Kühlung:     {status.cooling_fan}%")
        print("-" * 50)
        print(f"Licht:       {'💡 An' if status.light_on else '🌑 Aus'}")
        print(f"WiFi:        {status.wifi_signal} dBm")
        print("=" * 50)
    
    # Verbindung herstellen
    bambu = BambuConnection(on_status_update=on_status)
    
    if bambu.connect():
        print("\n✅ Verbindung erfolgreich!")
        print("Empfange Status-Updates... (Ctrl+C zum Beenden)\n")
        
        try:
            while True:
                time.sleep(1)
        except KeyboardInterrupt:
            print("\n👋 Beende...")
            bambu.disconnect()
    else:
        print("❌ Verbindung fehlgeschlagen!")
        print("\n📋 Checkliste:")
        print("   1. Ist der Drucker eingeschaltet und im WLAN?")
        print("   2. Stimmt die IP-Adresse in config.py?")
        print("   3. Stimmt der Access Code (8 Zeichen)?")
        print("   4. Ist die Seriennummer korrekt?")


if __name__ == "__main__":
    main()
