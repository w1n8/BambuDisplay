"""
Bambu Lab Kamera-Stream Modul

Dieses Modul stellt den Kamera-Stream des Druckers bereit.
Der P1S/P1P nutzt einen proprietaeren Stream ueber Port 6000.

Protokoll (basierend auf Home Assistant Integration):
1. TCP-Verbindung zu IP:6000 mit TLS
2. Auth-Paket senden:
   - 4 Bytes: 0x40 0x00 0x00 0x00
   - 4 Bytes: 0x00 0x30 0x00 0x00
   - 4 Bytes: 0x00 0x00 0x00 0x00
   - 4 Bytes: 0x00 0x00 0x00 0x00
   - Username "bblp" (32 bytes, null-padded)
   - Access Code (32 bytes, null-padded)
3. Frames empfangen:
   - 16 Byte Header pro Frame
   - Bytes 0-3: Payload-Groesse (Little-Endian)
   - Dann JPEG-Daten
"""

import socket
import struct
import threading
import time
import ssl
from typing import Callable, Optional
import numpy as np
import cv2

from config import PRINTER_IP, ACCESS_CODE, CAMERA_PORT

# JPEG Magic Bytes
JPEG_START = b'\xff\xd8\xff'
JPEG_END = b'\xff\xd9'


class BambuCamera:
    """Klasse fuer den Kamera-Stream vom Bambu Lab Drucker."""
    
    def __init__(
        self,
        ip: str = PRINTER_IP,
        access_code: str = ACCESS_CODE,
        port: int = CAMERA_PORT,
        on_frame: Optional[Callable[[np.ndarray], None]] = None
    ):
        self.ip = ip
        self.access_code = access_code
        self.port = port
        self.on_frame = on_frame
        
        self._socket: Optional[socket.socket] = None
        self._ssl_socket: Optional[ssl.SSLSocket] = None
        self._running = False
        self._thread: Optional[threading.Thread] = None
        self._last_frame: Optional[np.ndarray] = None
        self._frame_lock = threading.Lock()
        self._frame_count = 0
        
    def connect(self) -> bool:
        """Stellt die Verbindung zur Kamera her."""
        try:
            print(f"[CAMERA] Verbinde zur Kamera {self.ip}:{self.port}...")
            
            # TCP Socket erstellen
            self._socket = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            self._socket.settimeout(10)
            
            # SSL Context (Bambu nutzt selbstsignierte Zertifikate)
            ssl_context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
            ssl_context.check_hostname = False
            ssl_context.verify_mode = ssl.CERT_NONE
            ssl_context.minimum_version = ssl.TLSVersion.TLSv1_2
            
            # Mit SSL verbinden
            self._ssl_socket = ssl_context.wrap_socket(
                self._socket, 
                server_hostname=self.ip
            )
            self._ssl_socket.connect((self.ip, self.port))
            
            # Authentifizierung senden
            auth_data = self._create_auth_packet()
            self._ssl_socket.sendall(auth_data)
            
            # Non-blocking fuer recv setzen
            self._ssl_socket.setblocking(False)
            
            # Starte Empfangs-Thread
            self._running = True
            self._thread = threading.Thread(target=self._receive_loop, daemon=True)
            self._thread.start()
            
            # Warte kurz um zu pruefen ob Frames kommen
            time.sleep(2)
            if self._frame_count > 0:
                print(f"[CAMERA] Verbunden ({self._frame_count} Frames)")
                return True
            else:
                time.sleep(3)
                if self._frame_count > 0:
                    print(f"[CAMERA] Verbunden ({self._frame_count} Frames)")
                    return True
                print("[CAMERA] Keine Frames - Stream nicht verfuegbar")
                return False
                
        except socket.timeout:
            print("[CAMERA] Verbindungs-Timeout")
            return False
        except ssl.SSLError as e:
            print(f"[CAMERA] SSL-Fehler: {e}")
            return False
        except ConnectionRefusedError:
            print("[CAMERA] Verbindung abgelehnt - LAN-Modus pruefen!")
            return False
        except Exception as e:
            print(f"[CAMERA] Fehler: {e}")
            import traceback
            traceback.print_exc()
            return False
    
    def _create_auth_packet(self) -> bytes:
        """Erstellt das Authentifizierungspaket fuer die Kamera.
        
        Format nach Home Assistant ha-bambulab Integration:
        - Byte 0-3:   0x40 0x00 0x00 0x00 (Little-Endian: 0x40)
        - Byte 4-7:   0x00 0x30 0x00 0x00 (Little-Endian: 0x3000)
        - Byte 8-11:  0x00 0x00 0x00 0x00
        - Byte 12-15: 0x00 0x00 0x00 0x00
        - Username 32 Bytes (null-padded)
        - Access Code 32 Bytes (null-padded)
        Total: 16 + 32 + 32 = 80 Bytes
        """
        auth_data = bytearray()
        
        # Header (16 Bytes)
        auth_data += struct.pack("<I", 0x40)    # 0x40 0x00 0x00 0x00
        auth_data += struct.pack("<I", 0x3000)  # 0x00 0x30 0x00 0x00
        auth_data += struct.pack("<I", 0)       # Padding
        auth_data += struct.pack("<I", 0)       # Padding
        
        # Username "bblp" - 32 Bytes mit Null-Padding
        username = "bblp"
        for i in range(len(username)):
            auth_data += struct.pack("<c", username[i].encode('ascii'))
        for i in range(32 - len(username)):
            auth_data += struct.pack("<x")  # Null-Byte
        
        # Access Code - 32 Bytes mit Null-Padding
        for i in range(len(self.access_code)):
            auth_data += struct.pack("<c", self.access_code[i].encode('ascii'))
        for i in range(32 - len(self.access_code)):
            auth_data += struct.pack("<x")  # Null-Byte
        
        return bytes(auth_data)
    
    def _receive_loop(self):
        """Empfaengt kontinuierlich Frames von der Kamera.
        
        Frame-Format:
        - 16 Byte Header:
          - Bytes 0-3: Payload-Groesse (Little-Endian)
          - Bytes 4-7: 0x00000000
          - Bytes 8-11: 0x00000001
          - Bytes 12-15: 0x00000000
        - Dann JPEG-Daten
        """
        img_buffer = None
        payload_size = 0
        read_chunk_size = 65536
        
        while self._running:
            try:
                data = self._ssl_socket.recv(read_chunk_size)
                
                if not data:
                    break
                
                if img_buffer is not None and len(data) > 0:
                    # Wir sammeln Daten fuer ein Bild
                    img_buffer += data
                    
                    if len(img_buffer) >= payload_size:
                        # Bild komplett
                        jpeg_data = img_buffer[:payload_size]
                        
                        # Validiere JPEG
                        if jpeg_data[:3] == JPEG_START and jpeg_data[-2:] == JPEG_END:
                            self._decode_frame(jpeg_data)
                        # Ungueltige JPEGs still ignorieren
                        
                        # Buffer zuruecksetzen
                        img_buffer = None
                        payload_size = 0
                        
                elif len(data) == 16:
                    # Header empfangen - neues Bild beginnt
                    payload_size = int.from_bytes(data[0:4], byteorder='little')
                    img_buffer = bytearray()
                    
                elif len(data) > 16 and img_buffer is None:
                    # Manchmal kommt Header + Daten zusammen
                    payload_size = int.from_bytes(data[0:4], byteorder='little')
                    img_buffer = bytearray(data[16:])
                    
            except ssl.SSLWantReadError:
                # Keine Daten verfuegbar, kurz warten
                time.sleep(0.05)
                continue
            except Exception as e:
                if self._running:
                    print(f"[CAMERA] Verbindung unterbrochen: {e}")
                break
        
        self._running = False
    
    def _decode_frame(self, jpeg_data: bytes):
        """Dekodiert einen JPEG-Frame."""
        try:
            frame = cv2.imdecode(
                np.frombuffer(jpeg_data, dtype=np.uint8),
                cv2.IMREAD_COLOR
            )
            if frame is not None:
                self._frame_count += 1
                with self._frame_lock:
                    self._last_frame = frame
                
                if self.on_frame:
                    self.on_frame(frame)
                    
                # Frame-Zaehler nur bei erstem Frame loggen
                if self._frame_count == 1:
                    print("[CAMERA] Stream laeuft")
        except Exception as e:
            print(f"[CAMERA] Decode-Fehler: {e}")
    
    def get_frame(self) -> Optional[np.ndarray]:
        """Gibt den letzten empfangenen Frame zurueck."""
        with self._frame_lock:
            if self._last_frame is not None:
                return self._last_frame.copy()
        return None
    
    def disconnect(self):
        """Trennt die Kamera-Verbindung."""
        self._running = False
        
        if self._ssl_socket:
            try:
                self._ssl_socket.close()
            except:
                pass
            self._ssl_socket = None
            
        if self._socket:
            try:
                self._socket.close()
            except:
                pass
            self._socket = None
            
        print("[CAMERA] Verbindung getrennt")
    
    @property
    def is_connected(self) -> bool:
        """Gibt zurueck, ob die Kamera verbunden ist."""
        return self._running and self._frame_count > 0


# Fallback: Simulations-Kamera fuer Tests
class BambuCameraSimple:
    """Simulierte Kamera-Klasse die Testbilder generiert.
    
    Wird automatisch verwendet wenn die echte Kamera nicht erreichbar ist.
    """
    
    def __init__(self, on_frame: Optional[Callable[[np.ndarray], None]] = None):
        self.on_frame = on_frame
        self._running = False
        self._thread: Optional[threading.Thread] = None
        self._last_frame: Optional[np.ndarray] = None
        self._frame_lock = threading.Lock()
        
    def connect(self) -> bool:
        """Startet die Generierung von Testbildern."""
        print("[CAMERA] Starte Kamera-Simulation...")
        self._running = True
        self._thread = threading.Thread(target=self._generate_loop, daemon=True)
        self._thread.start()
        return True
    
    def _generate_loop(self):
        """Generiert kontinuierlich Testbilder."""
        frame_count = 0
        while self._running:
            # Erstelle ein Testbild (1280x720)
            frame = np.zeros((720, 1280, 3), dtype=np.uint8)
            
            # Dunkler Hintergrund
            frame[:] = (40, 40, 40)
            
            # Rahmen
            cv2.rectangle(frame, (10, 10), (1270, 710), (60, 60, 60), 2)
            
            # Titel
            cv2.putText(
                frame,
                "BAMBU LAB KAMERA",
                (400, 280),
                cv2.FONT_HERSHEY_SIMPLEX,
                1.5,
                (0, 180, 0),
                2
            )
            
            # Frame-Zaehler
            cv2.putText(
                frame,
                f"Frame: {frame_count}",
                (550, 360),
                cv2.FONT_HERSHEY_SIMPLEX,
                1,
                (180, 180, 180),
                2
            )
            
            # Hinweis
            cv2.putText(
                frame,
                "Kamera-Stream nicht verfuegbar",
                (420, 440),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.7,
                (100, 100, 100),
                1
            )
            
            cv2.putText(
                frame,
                "Pruefe: LAN-Modus aktiv? Port 6000 offen?",
                (380, 480),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.6,
                (80, 80, 80),
                1
            )
            
            with self._frame_lock:
                self._last_frame = frame
            
            if self.on_frame:
                self.on_frame(frame)
            
            frame_count += 1
            time.sleep(1/10)  # 10 FPS
    
    def get_frame(self) -> Optional[np.ndarray]:
        """Gibt den letzten Frame zurueck."""
        with self._frame_lock:
            if self._last_frame is not None:
                return self._last_frame.copy()
        return None
    
    def disconnect(self):
        """Stoppt die Generierung."""
        self._running = False
        print("[CAMERA] Simulation gestoppt")
    
    @property
    def is_connected(self) -> bool:
        """Gibt zurueck, ob die Simulation laeuft."""
        return self._running


def test_camera():
    """Testet die Kamera-Verbindung."""
    
    def on_frame(frame):
        cv2.imshow("Bambu Camera", frame)
        if cv2.waitKey(1) & 0xFF == ord('q'):
            return
    
    print("=" * 50)
    print("  BAMBU LAB KAMERA TEST")
    print("=" * 50)
    
    camera = BambuCamera(on_frame=on_frame)
    
    if camera.connect():
        print("\nKamera verbunden! Druecke 'q' zum Beenden...")
        try:
            while camera.is_connected:
                frame = camera.get_frame()
                if frame is not None:
                    cv2.imshow("Bambu Camera", frame)
                if cv2.waitKey(1) & 0xFF == ord('q'):
                    break
                time.sleep(0.05)
        except KeyboardInterrupt:
            pass
        camera.disconnect()
    else:
        print("\nKamera nicht erreichbar, starte Simulation...")
        camera = BambuCameraSimple(on_frame=on_frame)
        camera.connect()
        try:
            while True:
                frame = camera.get_frame()
                if frame is not None:
                    cv2.imshow("Bambu Camera (Simulation)", frame)
                if cv2.waitKey(1) & 0xFF == ord('q'):
                    break
                time.sleep(0.05)
        except KeyboardInterrupt:
            pass
        camera.disconnect()
    
    cv2.destroyAllWindows()


if __name__ == "__main__":
    test_camera()
