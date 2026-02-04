"""
Bambu Lab FTP-Modul für SD-Karten-Zugriff

Ermöglicht das Auslesen von Dateien und Speicherplatz-Informationen
über den FTPS-Zugang des Druckers.
"""

import ftplib
import ssl
import os
from typing import List, Dict, Optional, Tuple
from dataclasses import dataclass
from datetime import datetime

from config import PRINTER_IP, ACCESS_CODE


@dataclass
class SDCardFile:
    """Repräsentiert eine Datei auf der SD-Karte."""
    name: str
    size: int  # in Bytes
    is_dir: bool
    modified: Optional[str] = None


@dataclass
class SDCardInfo:
    """Informationen über die SD-Karte."""
    available: bool = False
    total_size: int = 0  # in Bytes
    free_size: int = 0   # in Bytes
    used_size: int = 0   # in Bytes
    files: List[SDCardFile] = None
    error: Optional[str] = None
    
    def __post_init__(self):
        if self.files is None:
            self.files = []


class BambuFTP:
    """FTP-Zugriff auf den Bambu Lab Drucker."""
    
    def __init__(self, ip: str = PRINTER_IP, access_code: str = ACCESS_CODE):
        self.ip = ip
        self.access_code = access_code
        self.port = 990  # FTPS implicit TLS
        self._ftp: Optional[ftplib.FTP_TLS] = None
    
    def connect(self) -> bool:
        """Verbindet zum FTP-Server des Druckers (Implicit FTPS)."""
        try:
            # Erstelle SSL-Kontext ohne Zertifikatsprüfung (self-signed cert)
            context = ssl.create_default_context()
            context.check_hostname = False
            context.verify_mode = ssl.CERT_NONE
            
            # Für Implicit FTPS müssen wir die Socket-Verbindung zuerst in SSL wrappen
            import socket
            
            # Einfache Socket-Verbindung
            sock = socket.create_connection((self.ip, self.port), timeout=10)
            # Sofort in SSL wrappen (implicit TLS)
            ssl_sock = context.wrap_socket(sock, server_hostname=self.ip)
            
            # FTP_TLS mit bestehendem SSL-Socket initialisieren
            self._ftp = ftplib.FTP_TLS(context=context)
            self._ftp.sock = ssl_sock
            self._ftp.file = self._ftp.sock.makefile('r', encoding='utf-8')
            
            # Setze fehlende Attribute für makeport/makepasv
            self._ftp.af = socket.AF_INET
            self._ftp.host = self.ip
            
            # Willkommensnachricht lesen
            self._ftp.welcome = self._ftp.getresp()
            
            # Login
            self._ftp.login('bblp', self.access_code)
            self._ftp.prot_p()  # Sichere Datenverbindung
            
            print(f"[FTP] Verbunden mit {self.ip}")
            return True
        except Exception as e:
            print(f"[FTP] Verbindungsfehler: {e}")
            self._ftp = None
            return False
    
    def disconnect(self):
        """Trennt die FTP-Verbindung."""
        if self._ftp:
            try:
                self._ftp.quit()
            except:
                pass
            self._ftp = None
    
    def get_sd_card_info(self) -> SDCardInfo:
        """Holt Informationen über die SD-Karte."""
        info = SDCardInfo()
        
        if not self.connect():
            info.error = "FTP-Verbindung fehlgeschlagen"
            return info
        
        try:
            # Versuche zum SD-Karten-Verzeichnis zu wechseln
            # Übliche Pfade: /sdcard, /mnt/sdcard, /
            sd_paths = ['/sdcard', '/mnt/sdcard', '/']
            current_path = None
            
            for path in sd_paths:
                try:
                    self._ftp.cwd(path)
                    current_path = path
                    break
                except:
                    continue
            
            if current_path is None:
                info.error = "SD-Karten-Verzeichnis nicht gefunden"
                self.disconnect()
                return info
            
            info.available = True
            
            # Dateien auflisten - durchsuche auch Unterverzeichnisse
            files = []
            dirs_to_search = ['', 'model', 'cache']  # Root und wichtige Unterverzeichnisse
            
            for subdir in dirs_to_search:
                try:
                    if subdir:
                        self._ftp.cwd(current_path + '/' + subdir)
                    else:
                        self._ftp.cwd(current_path)
                    
                    # Versuche MLSD für detaillierte Infos
                    try:
                        for name, facts in self._ftp.mlsd():
                            if name in ['.', '..']:
                                continue
                            
                            is_dir = facts.get('type', '').lower() == 'dir'
                            size = int(facts.get('size', 0)) if not is_dir else 0
                            modified = facts.get('modify', '')
                            
                            # Nur Dateien, keine Verzeichnisse (außer im Root)
                            if not is_dir or not subdir:
                                full_name = f"{subdir}/{name}" if subdir else name
                                files.append(SDCardFile(
                                    name=full_name if not is_dir else name,
                                    size=size,
                                    is_dir=is_dir,
                                    modified=modified
                                ))
                    except:
                        # Fallback: Einfache Liste
                        for name in self._ftp.nlst():
                            if name in ['.', '..']:
                                continue
                            
                            # Prüfe ob Verzeichnis
                            is_dir = False
                            size = 0
                            try:
                                self._ftp.cwd(name)
                                self._ftp.cwd('..')
                                is_dir = True
                            except:
                                try:
                                    size = self._ftp.size(name) or 0
                                except:
                                    pass
                            
                            if not is_dir:
                                full_name = f"{subdir}/{name}" if subdir else name
                                files.append(SDCardFile(
                                    name=full_name,
                                    size=size,
                                    is_dir=False
                                ))
                except Exception as e:
                    print(f"[FTP] Fehler bei {subdir}: {e}")
            
            info.files = files
            
            # Berechne Gesamtgröße der Dateien
            info.used_size = sum(f.size for f in files if not f.is_dir)
            
            # SD-Kartengröße automatisch schätzen basierend auf belegtem Speicher
            # Übliche Größen: 8GB, 16GB, 32GB, 64GB, 128GB
            # Wir nehmen die nächstgrößere Standardgröße
            used_gb = info.used_size / (1024 * 1024 * 1024)
            standard_sizes_gb = [8, 16, 32, 64, 128, 256, 512]
            
            # Finde die kleinste Standardgröße, die größer als der belegte Speicher ist
            # mit etwas Puffer (mind. 20% frei)
            estimated_size_gb = 32  # Standard-Fallback
            for size in standard_sizes_gb:
                if used_gb < size * 0.95:  # 95% als Obergrenze
                    estimated_size_gb = size
                    break
            
            info.total_size = estimated_size_gb * 1024 * 1024 * 1024
            info.free_size = info.total_size - info.used_size
            
        except Exception as e:
            info.error = str(e)
        finally:
            self.disconnect()
        
        return info
    
    def list_gcode_files(self) -> List[SDCardFile]:
        """Listet nur .gcode und .3mf Dateien auf."""
        info = self.get_sd_card_info()
        
        if not info.available:
            return []
        
        gcode_extensions = ['.gcode', '.3mf', '.gcode.3mf']
        return [
            f for f in info.files 
            if not f.is_dir and any(f.name.lower().endswith(ext) for ext in gcode_extensions)
        ]


def get_sd_card_status() -> Dict:
    """Hilfsfunktion um SD-Karten-Status als Dict zu bekommen."""
    ftp = BambuFTP()
    info = ftp.get_sd_card_info()
    
    return {
        'available': info.available,
        'total_size': info.total_size,
        'free_size': info.free_size,
        'used_size': info.used_size,
        'file_count': len(info.files),
        'files': [
            {
                'name': f.name,
                'size': f.size,
                'is_dir': f.is_dir
            } for f in info.files[:20]  # Limitiere auf 20 Dateien
        ],
        'error': info.error
    }


# Test
if __name__ == '__main__':
    print("Teste FTP-Verbindung...")
    status = get_sd_card_status()
    print(f"SD-Karte verfügbar: {status['available']}")
    print(f"Dateien: {status['file_count']}")
    for f in status['files']:
        size_kb = f['size'] / 1024
        print(f"  - {f['name']} ({size_kb:.1f} KB)")
    if status['error']:
        print(f"Fehler: {status['error']}")
