const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');

let mainWindow;
let pythonProcess;

// Config beim Start laden und global verfügbar machen
function loadPrinterConfig() {
    try {
        const configPath = path.join(__dirname, '..', 'printer_config.json');
        if (fs.existsSync(configPath)) {
            const raw = fs.readFileSync(configPath, 'utf8');
            const parsed = JSON.parse(raw);
            if (parsed && parsed.ip) {
                return {
                    ip: parsed.ip,
                    serial: parsed.serial,
                    accessCode: parsed.access_code
                };
            }
        }
    } catch (e) {
        console.error('Fehler beim Laden der Config:', e);
    }
    return null;
}

const PRINTER_CONFIG = loadPrinterConfig();
console.log('📄 Printer Config geladen:', PRINTER_CONFIG ? 'Ja' : 'Nein');

function createWindow() {
    mainWindow = new BrowserWindow({
        width: 1400,
        height: 900,
        minWidth: 1000,
        minHeight: 700,
        webPreferences: {
            nodeIntegration: true,
            contextIsolation: false
        },
        backgroundColor: '#1a1a2e',
        title: 'Bambu Lab Display',
        icon: path.join(__dirname, 'assets', 'icon.png'),
        autoHideMenuBar: true
    });

    // Config als globale Variable im Renderer verfügbar machen
    mainWindow.webContents.on('did-finish-load', () => {
        if (PRINTER_CONFIG) {
            mainWindow.webContents.executeJavaScript(`
                window.BAMBU_PRINTER_CONFIG = ${JSON.stringify(PRINTER_CONFIG)};
                console.log('📄 Config von Main-Prozess erhalten:', window.BAMBU_PRINTER_CONFIG);
            `);
        }
    });

    mainWindow.loadFile('index.html');

    // DevTools im Development-Modus
    if (process.argv.includes('--dev')) {
        mainWindow.webContents.openDevTools();
    }

    mainWindow.on('closed', () => {
        mainWindow = null;
    });
}

function startPythonBackend() {
    // Python Backend starten
    const pythonPath = process.platform === 'win32' 
        ? path.join(__dirname, '..', '.venv', 'Scripts', 'python.exe')
        : path.join(__dirname, '..', '.venv', 'bin', 'python');

    console.log('🐍 Starte Python Backend...');
    console.log(`   Python: ${pythonPath}`);
    console.log('   Module: backend.backend_server');
    
    pythonProcess = spawn(pythonPath, ['-m', 'backend.backend_server'], {
        cwd: path.join(__dirname, '..'),
        stdio: ['ignore', 'pipe', 'pipe']
    });

    pythonProcess.stdout.on('data', (data) => {
        console.log(`[Backend] ${data.toString().trim()}`);
    });

    pythonProcess.stderr.on('data', (data) => {
        console.error(`[Backend Error] ${data.toString().trim()}`);
    });

    pythonProcess.on('close', (code) => {
        console.log(`[Backend] Prozess beendet mit Code ${code}`);
    });

    pythonProcess.on('error', (err) => {
        console.error(`[Backend] Fehler beim Starten: ${err.message}`);
    });
}

app.whenReady().then(() => {
    // IPC: Lokale Config bereitstellen (printer_config.json)
    ipcMain.handle('get-local-config', async () => {
        try {
            const configPath = path.join(__dirname, '..', 'printer_config.json');
            if (!fs.existsSync(configPath)) return null;
            const raw = fs.readFileSync(configPath, 'utf8');
            const parsed = JSON.parse(raw);
            if (parsed && parsed.ip) {
                return {
                    ip: parsed.ip,
                    serial: parsed.serial,
                    accessCode: parsed.access_code
                };
            }
            return null;
        } catch (e) {
            console.error(`[Backend] Fehler beim Lesen der Config: ${e.message}`);
            return null;
        }
    });

    // Python Backend starten (optional)
    if (process.env.BAMBU_BACKEND_EXTERNAL !== '1') {
        startPythonBackend();
    } else {
        console.log('🐍 Backend extern gestartet (BAMBU_BACKEND_EXTERNAL=1)');
    }
    
    // Warte kurz, dann Fenster öffnen
    setTimeout(() => {
        createWindow();
    }, 2000);
});

app.on('window-all-closed', () => {
    // Python Prozess beenden
    if (pythonProcess) {
        pythonProcess.kill();
    }
    
    if (process.platform !== 'darwin') {
        app.quit();
    }
});

app.on('activate', () => {
    if (mainWindow === null) {
        createWindow();
    }
});

app.on('before-quit', () => {
    if (pythonProcess) {
        pythonProcess.kill();
    }
});
