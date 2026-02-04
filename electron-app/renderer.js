/**
 * Bambu Lab Display - Frontend Renderer
 * Handles WebSocket communication and UI updates
 */

class BambuDisplay {
    constructor() {
        this.ws = null;
        this.connected = false;
        this.reconnectAttempts = 0;
        this.maxReconnectAttempts = 10;
        this.cameraStreamPaused = false;
        this.printStartTime = null;
        this.lastGcodeState = null;
        this.pendingLightState = null;
        this.pendingLightUntil = 0;
        this.isLoggedIn = false;
        this.printerConfig = null;
        this.isInitialized = false;
        
        // Settings
        this.tempUnit = localStorage.getItem('bambu_tempUnit') || 'c';
        this.displayTimeout = parseInt(localStorage.getItem('bambu_displayTimeout')) || 0;
        this.displayTimeoutTimer = null;
        this.isDisplayDimmed = false;
        
        this.initI18n().then(() => {
            this.initLogin();
        });
    }
    
    // ==========================================
    // Internationalization (i18n)
    // ==========================================
    
    async initI18n() {
        // Initialize i18n system
        await i18n.init();
        
        // Setup language selector in settings
        const languageSelect = document.getElementById('settingLanguage');
        if (languageSelect) {
            languageSelect.value = i18n.currentLanguage;
            languageSelect.addEventListener('change', (e) => {
                i18n.setLanguage(e.target.value);
                this.updateDynamicTexts();
            });
        }
    }
    
    // Update dynamic texts that aren't using data-i18n attributes
    updateDynamicTexts() {
        // Update greeting based on time
        const welcomeTitle = document.getElementById('welcomeTitle');
        if (welcomeTitle) {
            welcomeTitle.textContent = i18n.getGreeting();
        }
        // Re-update temperatures with current unit
        if (this.lastPrinterData) {
            this.updateTemperatureDisplay(this.lastPrinterData);
        }
    }
    
    // ==========================================
    // Temperature Unit Conversion
    // ==========================================
    
    celsiusToFahrenheit(celsius) {
        return (celsius * 9/5) + 32;
    }
    
    formatTemp(celsius) {
        if (this.tempUnit === 'f') {
            return `${this.celsiusToFahrenheit(celsius).toFixed(1)}°F`;
        }
        return `${celsius.toFixed(1)}°C`;
    }
    
    formatTempTarget(celsius) {
        if (this.tempUnit === 'f') {
            return `→ ${this.celsiusToFahrenheit(celsius).toFixed(0)}°F`;
        }
        return `→ ${celsius.toFixed(0)}°C`;
    }
    
    setupTempUnitSelector() {
        const tempUnitSelect = document.getElementById('settingTempUnit');
        if (tempUnitSelect) {
            tempUnitSelect.value = this.tempUnit;
            tempUnitSelect.addEventListener('change', (e) => {
                this.tempUnit = e.target.value;
                localStorage.setItem('bambu_tempUnit', this.tempUnit);
                // Update all temperature displays
                if (this.lastPrinterData) {
                    this.updateTemperatureDisplay(this.lastPrinterData);
                }
                this.addLog(`Temperatureinheit auf ${this.tempUnit === 'c' ? '°C' : '°F'} geändert`, 'info');
            });
        }
    }
    
    // ==========================================
    // Display Timeout / Screen Dimming
    // ==========================================
    
    setupDisplayTimeout() {
        const timeoutSelect = document.getElementById('settingTimeout');
        if (timeoutSelect) {
            timeoutSelect.value = this.displayTimeout.toString();
            timeoutSelect.addEventListener('change', (e) => {
                this.displayTimeout = parseInt(e.target.value);
                localStorage.setItem('bambu_displayTimeout', this.displayTimeout.toString());
                this.resetDisplayTimeout();
                
                const timeoutText = this.displayTimeout === 0 ? 'deaktiviert' : `${this.displayTimeout / 60} Min`;
                this.addLog(`Display Timeout auf ${timeoutText} gesetzt`, 'info');
            });
        }
        
        // Setup activity listeners
        this.setupActivityListeners();
        
        // Start timeout if configured
        this.resetDisplayTimeout();
    }
    
    setupActivityListeners() {
        const events = ['mousedown', 'mousemove', 'keydown', 'touchstart', 'click', 'scroll'];
        
        events.forEach(event => {
            document.addEventListener(event, () => {
                this.wakeDisplay();
                this.resetDisplayTimeout();
            }, { passive: true });
        });
    }
    
    resetDisplayTimeout() {
        // Clear existing timer
        if (this.displayTimeoutTimer) {
            clearTimeout(this.displayTimeoutTimer);
            this.displayTimeoutTimer = null;
        }
        
        // If timeout is disabled, do nothing
        if (this.displayTimeout === 0) {
            return;
        }
        
        // Set new timer
        this.displayTimeoutTimer = setTimeout(() => {
            this.dimDisplay();
        }, this.displayTimeout * 1000);
    }
    
    dimDisplay() {
        if (this.isDisplayDimmed) return;
        
        this.isDisplayDimmed = true;
        
        // Create dimming overlay if not exists
        let overlay = document.getElementById('displayDimOverlay');
        if (!overlay) {
            overlay = document.createElement('div');
            overlay.id = 'displayDimOverlay';
            overlay.className = 'display-dim-overlay';
            
            const dimText = i18n ? i18n.t('settings.displayDimmed') : 'Display gedimmt';
            const tapText = i18n ? i18n.t('settings.tapToActivate') : 'Tippe um zu aktivieren';
            
            overlay.innerHTML = `
                <div class="dim-content">
                    <i class="bi bi-moon-stars"></i>
                    <span>${dimText}</span>
                    <small>${tapText}</small>
                </div>
            `;
            document.body.appendChild(overlay);
        }
        
        // Show overlay with animation
        requestAnimationFrame(() => {
            overlay.classList.add('active');
        });
        
        this.addLog('Display gedimmt wegen Inaktivität', 'info');
    }
    
    wakeDisplay() {
        if (!this.isDisplayDimmed) return;
        
        this.isDisplayDimmed = false;
        
        const overlay = document.getElementById('displayDimOverlay');
        if (overlay) {
            overlay.classList.remove('active');
        }
    }
    
    // ==========================================
    // Login System
    // ==========================================
    
    async initLogin() {
        // Login Elements
        this.loginElements = {
            loginPage: document.getElementById('loginPage'),
            appContainer: document.getElementById('appContainer'),
            loginForm: document.getElementById('loginForm'),
            inputIp: document.getElementById('inputIp'),
            inputSerial: document.getElementById('inputSerial'),
            inputAccessCode: document.getElementById('inputAccessCode'),
            connectBtn: document.getElementById('connectBtn'),
            refreshDiscoveryBtn: document.getElementById('refreshDiscoveryBtn'),
            discoveryStatus: document.getElementById('discoveryStatus'),
            printerList: document.getElementById('printerList'),
            logoutBtn: document.getElementById('logoutBtn')
        };
        
        // Check for saved config (localStorage -> Global -> Backend)
        console.log('initLogin: Lade Config...');
        
        // 1. localStorage
        this.printerConfig = this.loadConfig();
        console.log('initLogin: localStorage Config:', this.printerConfig);

        // 2. Globale Variable (wurde in index.html vorgeladen)
        if (!this.printerConfig && window.BAMBU_PRINTER_CONFIG) {
            this.printerConfig = window.BAMBU_PRINTER_CONFIG;
            console.log('initLogin: Global Config:', this.printerConfig);
        }
        
        // 3. Backend als letzter Fallback (nur wenn wirklich nichts anderes funktioniert)
        if (!this.printerConfig) {
            console.log('initLogin: Keine lokale Config, lade vom Backend...');
            this.printerConfig = await this.loadConfigFromBackend();
            console.log('initLogin: Backend Config:', this.printerConfig);
        }

        if (this.printerConfig) {
            // Speichere in localStorage für nächstes Mal
            this.saveConfig(this.printerConfig);
            console.log('initLogin: Config in localStorage gespeichert');
        }
        
        // Setup listeners und keyboard BEVOR showMainApp/showLoginPage
        this.setupLoginListeners();
        this.setupVirtualKeyboard();
        
        console.log('initLogin: Final printerConfig:', this.printerConfig);
        if (this.printerConfig) {
            // Config exists, go to main app
            console.log('initLogin: -> showMainApp()');
            this.showMainApp();
        } else {
            // No config, show login
            console.log('initLogin: -> showLoginPage()');
            this.showLoginPage();
        }
    }
    
    // ==========================================
    // Virtual Keyboard
    // ==========================================
    
    setupVirtualKeyboard() {
        this.keyboard = {
            element: document.getElementById('virtualKeyboard'),
            preview: document.getElementById('keyboardPreview'),
            title: document.getElementById('keyboardTitle'),
            numericLayout: document.getElementById('keyboardNumeric'),
            alphanumericLayout: document.getElementById('keyboardAlphanumeric'),
            closeBtn: document.getElementById('keyboardCloseBtn'),
            clearBtn: document.getElementById('keyboardClearBtn'),
            confirmBtn: document.getElementById('keyboardConfirmBtn'),
            currentInput: null,
            currentValue: ''
        };
        
        // Setup input focus handlers
        document.querySelectorAll('.keyboard-input').forEach(input => {
            input.addEventListener('click', () => this.openKeyboard(input));
            input.addEventListener('focus', () => this.openKeyboard(input));
        });
        
        // Key press handlers
        this.keyboard.element?.querySelectorAll('.key').forEach(key => {
            key.addEventListener('click', () => {
                const keyValue = key.dataset.key;
                this.handleKeyPress(keyValue);
            });
        });
        
        // Close button
        this.keyboard.closeBtn?.addEventListener('click', () => this.closeKeyboard());
        
        // Clear button
        this.keyboard.clearBtn?.addEventListener('click', () => {
            this.keyboard.currentValue = '';
            this.updateKeyboardPreview();
        });
        
        // Confirm button
        this.keyboard.confirmBtn?.addEventListener('click', () => {
            this.confirmKeyboardInput();
        });
    }
    
    openKeyboard(input) {
        if (!this.keyboard.element) return;
        
        // Mark all inputs as inactive
        document.querySelectorAll('.keyboard-input').forEach(el => el.classList.remove('active'));
        
        // Mark current input as active
        input.classList.add('active');
        
        this.keyboard.currentInput = input;
        this.keyboard.currentValue = input.value || '';
        
        // Set title based on input
        const labelMap = {
            'inputIp': 'IP-Adresse',
            'inputSerial': 'Seriennummer',
            'inputAccessCode': 'Access Code'
        };
        this.keyboard.title.textContent = labelMap[input.id] || 'Eingabe';
        
        // Show appropriate keyboard layout
        const keyboardType = input.dataset.keyboard;
        if (keyboardType === 'serial') {
            this.keyboard.numericLayout?.classList.add('hidden');
            this.keyboard.alphanumericLayout?.classList.remove('hidden');
        } else {
            this.keyboard.numericLayout?.classList.remove('hidden');
            this.keyboard.alphanumericLayout?.classList.add('hidden');
        }
        
        // Update preview
        this.updateKeyboardPreview();
        
        // Show keyboard
        this.keyboard.element.classList.add('active');
        this.loginElements.loginPage?.classList.add('keyboard-open');
        
        // Scroll input into view
        setTimeout(() => {
            input.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }, 100);
    }
    
    closeKeyboard() {
        if (!this.keyboard || !this.keyboard.element) return;
        
        this.keyboard.element.classList.remove('active');
        this.loginElements.loginPage?.classList.remove('keyboard-open');
        
        // Remove active class from input
        document.querySelectorAll('.keyboard-input').forEach(el => el.classList.remove('active'));
        
        this.keyboard.currentInput = null;
    }
    
    handleKeyPress(key) {
        if (key === 'backspace') {
            this.keyboard.currentValue = this.keyboard.currentValue.slice(0, -1);
        } else {
            // Check max length for access code
            if (this.keyboard.currentInput?.id === 'inputAccessCode' && this.keyboard.currentValue.length >= 8) {
                return;
            }
            this.keyboard.currentValue += key;
        }
        
        this.updateKeyboardPreview();
    }
    
    updateKeyboardPreview() {
        if (!this.keyboard.preview) return;
        
        // For access code, show dots
        if (this.keyboard.currentInput?.id === 'inputAccessCode') {
            this.keyboard.preview.value = '•'.repeat(this.keyboard.currentValue.length);
        } else {
            this.keyboard.preview.value = this.keyboard.currentValue;
        }
    }
    
    confirmKeyboardInput() {
        if (this.keyboard.currentInput) {
            this.keyboard.currentInput.value = this.keyboard.currentValue;
        }
        this.closeKeyboard();
    }
    
    setupLoginListeners() {
        // Login Form Submit
        this.loginElements.loginForm?.addEventListener('submit', (e) => {
            e.preventDefault();
            this.handleLogin();
        });
        
        // Refresh Discovery Button
        this.loginElements.refreshDiscoveryBtn?.addEventListener('click', () => {
            this.discoverPrinters();
        });
        
        // Logout Button
        this.loginElements.logoutBtn?.addEventListener('click', async () => {
            const confirmed = await this.showConfirm('Möchtest du dich wirklich abmelden? Die Verbindung zum Drucker wird getrennt.', {
                title: 'Abmelden',
                type: 'warning',
                confirmText: 'Abmelden'
            });
            if (confirmed) {
                this.handleLogout();
            }
        });
    }
    
    loadConfig() {
        try {
            const config = localStorage.getItem('bambu_printer_config');
            if (config) {
                const parsed = JSON.parse(config);
                // Nur gültige Config mit IP zurückgeben
                if (parsed && parsed.ip) {
                    return parsed;
                }
            }
            // Keine gültige Config im localStorage
            return null;
        } catch {
            return null;
        }
    }

    loadConfigFromFile() {
        try {
            // Fallback: lese printer_config.json direkt vom Dateisystem
            const fs = typeof require !== 'undefined' ? require('fs') : null;
            const path = typeof require !== 'undefined' ? require('path') : null;
            if (!fs || !path) {
                console.log('loadConfigFromFile: fs/path nicht verfügbar');
                return null;
            }

            const configPath = path.join(__dirname, '..', 'printer_config.json');
            console.log('loadConfigFromFile: Lese', configPath);
            if (!fs.existsSync(configPath)) {
                console.log('loadConfigFromFile: Datei existiert nicht');
                return null;
            }

            const raw = fs.readFileSync(configPath, 'utf8');
            const parsed = JSON.parse(raw);
            console.log('loadConfigFromFile: Gelesen:', parsed);
            if (parsed && parsed.ip) {
                return {
                    ip: parsed.ip,
                    serial: parsed.serial,
                    accessCode: parsed.access_code
                };
            }
            return null;
        } catch (e) {
            console.error('loadConfigFromFile: Fehler:', e);
            return null;
        }
    }

    async loadConfigFromMain() {
        try {
            const electron = typeof require !== 'undefined' ? require('electron') : null;
            const ipc = electron?.ipcRenderer;
            if (!ipc?.invoke) {
                console.log('loadConfigFromMain: IPC nicht verfügbar');
                return null;
            }
            console.log('loadConfigFromMain: Rufe IPC get-local-config auf...');
            const config = await ipc.invoke('get-local-config');
            console.log('loadConfigFromMain: IPC Antwort:', config);
            if (config && config.ip) {
                return config;
            }
            return null;
        } catch (e) {
            console.error('loadConfigFromMain: Fehler:', e);
            return null;
        }
    }
    
    async loadConfigFromBackend() {
        // Mehrere Versuche, da Backend möglicherweise noch startet
        // 10 Versuche mit 1s Wartezeit = max 10 Sekunden
        for (let attempt = 0; attempt < 10; attempt++) {
            try {
                const response = await fetch('http://localhost:8766/config');
                if (response.ok) {
                    const data = await response.json();
                    if (data.config && data.config.ip) {
                        console.log('Config vom Backend geladen:', data.config);
                        return data.config;
                    }
                    // Config ist null - Backend hat noch keine Config
                    console.log(`Backend erreichbar aber keine Config (Versuch ${attempt + 1}/10)`);
                }
            } catch (e) {
                // Backend noch nicht erreichbar, warten und erneut versuchen
                console.log(`Backend nicht erreichbar (Versuch ${attempt + 1}/10), warte...`);
            }
            await new Promise(resolve => setTimeout(resolve, 1000));
        }
        // Fallback: Config direkt aus Datei laden
        const fileConfig = this.loadConfigFromFile();
        if (fileConfig) {
            console.log('Config aus Datei geladen:', fileConfig);
            return fileConfig;
        }
        console.log('Backend-Config konnte nicht geladen werden');
        return null;
    }
    
    async prefillLoginForm() {
        // Versuche Config aus Backend zu laden (config.py)
        const backendConfig = await this.loadConfigFromBackend();
        if (backendConfig) {
            if (this.loginElements.inputIp && backendConfig.ip) {
                this.loginElements.inputIp.value = backendConfig.ip;
            }
            if (this.loginElements.inputSerial && backendConfig.serial) {
                this.loginElements.inputSerial.value = backendConfig.serial;
            }
            if (this.loginElements.inputAccessCode && backendConfig.accessCode) {
                this.loginElements.inputAccessCode.value = backendConfig.accessCode;
            }
        }
    }
    
    saveConfig(config) {
        localStorage.setItem('bambu_printer_config', JSON.stringify(config));
        this.printerConfig = config;
    }
    
    clearConfig() {
        localStorage.removeItem('bambu_printer_config');
        this.printerConfig = null;
    }
    
    showLoginPage() {
        this.isLoggedIn = false;
        this.loginElements.loginPage?.classList.remove('hidden');
        this.loginElements.appContainer?.classList.add('hidden');
        
        // Lade Credentials aus config.py falls vorhanden
        this.prefillLoginForm();

        // Falls Backend-Config vorhanden, automatisch einloggen
        this.loadConfigFromBackend().then(config => {
            if (config && config.ip) {
                this.saveConfig(config);
                this.showMainApp();
            }
        });
        
        // Start printer discovery
        this.discoverPrinters();
    }
    
    showMainApp() {
        this.isLoggedIn = true;
        this.loginElements.loginPage?.classList.add('hidden');
        this.loginElements.appContainer?.classList.remove('hidden');
        
        // Close keyboard if open
        this.closeKeyboard();
        
        // Initialize main app only once
        if (!this.isInitialized) {
            this.isInitialized = true;
            this.init();
        }
    }
    
    async discoverPrinters() {
        const statusEl = this.loginElements.discoveryStatus;
        const listEl = this.loginElements.printerList;
        const refreshBtn = this.loginElements.refreshDiscoveryBtn;
        
        if (!statusEl || !listEl) return;
        
        // Show loading
        refreshBtn?.classList.add('spinning');
        statusEl.innerHTML = `
            <div class="discovery-loading">
                <div class="spinner"></div>
                <span>Suche nach Druckern...</span>
            </div>
        `;
        statusEl.style.display = 'block';
        listEl.innerHTML = '';
        
        try {
            // Request discovery from backend
            const response = await fetch('http://localhost:8766/discover', {
                method: 'GET',
                timeout: 10000
            }).catch(() => null);
            
            let printers = [];
            
            if (response && response.ok) {
                const data = await response.json();
                printers = data.printers || [];
            }
            
            refreshBtn?.classList.remove('spinning');
            
            if (printers.length > 0) {
                statusEl.style.display = 'none';
                printers.forEach(printer => {
                    const item = document.createElement('div');
                    item.className = 'printer-item';
                    item.innerHTML = `
                        <div class="printer-item-icon">
                            <i class="bi bi-printer-fill"></i>
                        </div>
                        <div class="printer-item-info">
                            <div class="printer-item-name">${printer.model || printer.name || 'Bambu Lab Drucker'}</div>
                            <div class="printer-item-details">${printer.ip} • ${printer.serial || 'Unbekannt'}</div>
                        </div>
                        <div class="printer-item-arrow">
                            <i class="bi bi-chevron-right"></i>
                        </div>
                    `;
                    item.addEventListener('click', () => {
                        this.selectDiscoveredPrinter(printer);
                    });
                    listEl.appendChild(item);
                });
            } else {
                statusEl.innerHTML = `
                    <div class="discovery-empty">
                        <i class="bi bi-printer"></i>
                        Keine Drucker gefunden.<br>
                        <small>Stelle sicher, dass der Drucker im LAN-Modus ist.</small>
                    </div>
                `;
            }
        } catch (error) {
            refreshBtn?.classList.remove('spinning');
            statusEl.innerHTML = `
                <div class="discovery-empty">
                    <i class="bi bi-exclamation-triangle"></i>
                    Suche fehlgeschlagen.<br>
                    <small>Backend nicht erreichbar.</small>
                </div>
            `;
        }
    }
    
    selectDiscoveredPrinter(printer) {
        // Fill form with discovered printer data
        if (this.loginElements.inputIp) {
            this.loginElements.inputIp.value = printer.ip || '';
        }
        if (this.loginElements.inputSerial) {
            this.loginElements.inputSerial.value = printer.serial || '';
        }
        // Access code must be entered manually
        if (this.loginElements.inputAccessCode) {
            this.loginElements.inputAccessCode.value = '';
            this.loginElements.inputAccessCode.focus();
        }
    }
    
    async handleLogin() {
        const ip = this.loginElements.inputIp?.value.trim();
        const serial = this.loginElements.inputSerial?.value.trim();
        const accessCode = this.loginElements.inputAccessCode?.value.trim();
        
        if (!ip || !serial || !accessCode) {
            alert('Bitte fülle alle Felder aus.');
            return;
        }
        
        if (accessCode.length !== 8) {
            alert('Der Access Code muss genau 8 Zeichen haben.');
            return;
        }
        
        // Show loading state
        const btn = this.loginElements.connectBtn;
        const originalContent = btn.innerHTML;
        btn.innerHTML = '<i class="bi bi-arrow-clockwise"></i> Verbinde...';
        btn.classList.add('loading');
        btn.disabled = true;
        
        try {
            // Send config to backend
            const response = await fetch('http://localhost:8766/connect', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ ip, serial, access_code: accessCode })
            }).catch(() => null);
            
            // For now, save config and proceed (backend will use it on next start)
            this.saveConfig({ ip, serial, accessCode });
            
            // Show main app
            setTimeout(() => {
                this.showMainApp();
            }, 500);
            
        } catch (error) {
            btn.innerHTML = originalContent;
            btn.classList.remove('loading');
            btn.disabled = false;
            alert('Verbindung fehlgeschlagen. Bitte überprüfe die Eingaben.');
        }
    }
    
    handleLogout() {
        // Close WebSocket
        if (this.ws) {
            this.ws.close();
            this.ws = null;
        }
        
        // Clear config
        this.clearConfig();
        
        // Show login page
        this.showLoginPage();
    }
    
    init() {
        // DOM Elements
        this.elements = {
            // Connection
            connectionIndicator: document.getElementById('connectionIndicator'),
            connectionText: document.getElementById('connectionText'),
            
            // Camera
            cameraFeed: document.getElementById('cameraFeed'),
            cameraOverlay: document.getElementById('cameraOverlay'),
            cameraPlayPause: document.getElementById('cameraPlayPause'),
            playPauseIcon: document.getElementById('playPauseIcon'),
            cameraFullscreenBtn: document.getElementById('cameraFullscreenBtn'),
            cameraContainer: document.querySelector('.camera-container'),
            
            // Home Page - Print Status
            printStatusCard: document.getElementById('printStatusCard'),
            printStateBadge: document.getElementById('printStateBadge'),
            printTitle: document.getElementById('printTitle'),
            printSettings: document.getElementById('printSettings'),
            progressBarFill: document.getElementById('progressBarFill'),
            progressPercent: document.getElementById('progressPercent'),
            remainingTime: document.getElementById('remainingTime'),
            elapsedTime: document.getElementById('elapsedTime'),
            layerInfo: document.getElementById('layerInfo'),
            pauseBtn: document.getElementById('pauseBtn'),
            stopBtn: document.getElementById('stopBtn'),
            printProjectNameLeft: document.getElementById('printProjectNameLeft'),
            
            // Status Bar
            quickChamberTemp: document.getElementById('quickChamberTemp'),
            lightIcon: document.getElementById('lightIcon'),
            lightToggle: document.getElementById('lightToggle'),
            lightToggleControl: document.getElementById('lightToggleControl'),
            wifiIndicator: document.getElementById('wifiIndicator'),
            wifiIcon: document.getElementById('wifiIcon'),
            wifiStatus: document.getElementById('wifiStatus'),
            
            // Settings Page Info
            infoModel: document.getElementById('infoModel'),
            infoSerial: document.getElementById('infoSerial'),
            infoFirmware: document.getElementById('infoFirmware'),
            infoIp: document.getElementById('infoIp'),
            infoWifi: document.getElementById('infoWifi'),
            infoSsid: document.getElementById('infoSsid'),
            infoNetworkStatus: document.getElementById('infoNetworkStatus'),
            infoAccessCode: document.getElementById('infoAccessCode'),
            infoNozzle: document.getElementById('infoNozzle'),
            infoAms: document.getElementById('infoAms'),
            
            // Temperatures
            nozzleTemp: document.getElementById('nozzleTemp'),
            nozzleTarget: document.getElementById('nozzleTarget'),
            nozzleStatus: document.getElementById('nozzleStatus'),
            bedTemp: document.getElementById('bedTemp'),
            bedTarget: document.getElementById('bedTarget'),
            bedStatus: document.getElementById('bedStatus'),
            
            // Fans
            coolingFan: document.getElementById('coolingFan'),
            coolingFanText: document.getElementById('coolingFanText'),
            auxFan: document.getElementById('auxFan'),
            auxFanText: document.getElementById('auxFanText'),
            chamberFan: document.getElementById('chamberFan'),
            chamberFanText: document.getElementById('chamberFanText'),
            
            // Filament (Home)
            filamentColorDot: document.getElementById('filamentColorDot'),
            filamentTypeHome: document.getElementById('filamentTypeHome'),
            
            // Filament Page
            currentFilamentType: document.getElementById('currentFilamentType'),
            currentFilamentColor: document.getElementById('currentFilamentColor'),
            amsTrayGrid: document.getElementById('amsTrayGrid'),
            filamentSelect: document.getElementById('filamentSelect'),
            filamentColorPicker: document.getElementById('filamentColorPicker'),
            filamentColorText: document.getElementById('filamentColorText'),
            amsCard: document.getElementById('amsCard'),
            amsSettingsCard: document.getElementById('amsSettingsCard'),
            
            // G-Code
            gcodeInput: document.getElementById('gcodeInput'),
            gcodeLog: document.getElementById('gcodeLog'),
            
            // Settings - SD Card
            sdCardStatus: document.getElementById('sdCardStatus'),
            sdFileCount: document.getElementById('sdFileCount'),
            sdUsedSize: document.getElementById('sdUsedSize'),
            sdFileList: document.getElementById('sdFileList'),
            
            // Settings - System Logs
            systemLogs: document.getElementById('systemLogs'),
            clearLogsBtn: document.getElementById('clearLogsBtn'),
            
            // Settings - Info Button
            settingsInfoBtn: document.getElementById('settingsInfoBtn'),
            
            // Temp Cards
            nozzleCard: document.querySelector('.temp-card.nozzle-card'),
            bedCard: document.querySelector('.temp-card.bed-card'),
            
            // Filament Card (Home)
            filamentCardHome: document.getElementById('filamentCardHome')
        };
        
        // Lokale Filament-Einstellungen (verhindert Überschreiben durch Backend)
        this.localFilamentSettings = {
            type: null,
            color: null,
            lastUpdate: 0
        };
        
        // Modal Elements
        this.modalElements = {
            overlay: document.getElementById('customModalOverlay'),
            icon: document.getElementById('modalIcon'),
            title: document.getElementById('modalTitle'),
            message: document.getElementById('modalMessage'),
            confirmBtn: document.getElementById('modalConfirmBtn'),
            cancelBtn: document.getElementById('modalCancelBtn')
        };
        this.modalResolve = null;
        this.setupModal();
        
        this.setupEventListeners();
        this.setupNavigation();
        this.setupTempUnitSelector();
        this.setupDisplayTimeout();
        this.addSystemLog('info', 'Verbinde mit Drucker...');
        this.setupWelcomeRotation();
        this.connect();
    }
    
    // ==========================================
    // Custom Modal
    // ==========================================
    
    setupModal() {
        // Close modal on cancel button
        this.modalElements.cancelBtn?.addEventListener('click', () => {
            this.closeModal(false);
        });
        
        // Confirm button
        this.modalElements.confirmBtn?.addEventListener('click', () => {
            this.closeModal(true);
        });
        
        // Close on overlay click (outside modal)
        this.modalElements.overlay?.addEventListener('click', (e) => {
            if (e.target === this.modalElements.overlay) {
                this.closeModal(false);
            }
        });
        
        // Close on Escape key
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && this.modalElements.overlay?.classList.contains('active')) {
                this.closeModal(false);
            }
        });
    }
    
    /**
     * Show custom confirm modal
     * @param {string} message - The message to display
     * @param {Object} options - Optional settings
     * @param {string} options.title - Modal title (default: "Bestätigung")
     * @param {string} options.type - Modal type: 'info', 'warning', 'danger' (default: 'info')
     * @param {string} options.confirmText - Confirm button text (default: "OK")
     * @param {string} options.cancelText - Cancel button text (default: "Abbrechen")
     * @returns {Promise<boolean>} - Resolves true if confirmed, false if cancelled
     */
    showConfirm(message, options = {}) {
        return new Promise((resolve) => {
            const {
                title = 'Bestätigung',
                type = 'info',
                confirmText = 'OK',
                cancelText = 'Abbrechen'
            } = options;
            
            // Set content
            this.modalElements.title.textContent = title;
            this.modalElements.message.textContent = message;
            this.modalElements.confirmBtn.textContent = confirmText;
            this.modalElements.cancelBtn.textContent = cancelText;
            
            // Set icon and style based on type
            this.modalElements.icon.className = 'custom-modal-icon';
            this.modalElements.confirmBtn.className = 'custom-modal-btn confirm';
            
            switch (type) {
                case 'warning':
                    this.modalElements.icon.classList.add('warning');
                    this.modalElements.icon.innerHTML = '<i class="bi bi-exclamation-triangle"></i>';
                    break;
                case 'danger':
                    this.modalElements.icon.classList.add('danger');
                    this.modalElements.icon.innerHTML = '<i class="bi bi-exclamation-octagon"></i>';
                    this.modalElements.confirmBtn.classList.add('danger');
                    break;
                default:
                    this.modalElements.icon.innerHTML = '<i class="bi bi-question-circle"></i>';
            }
            
            // Store resolve function
            this.modalResolve = resolve;
            
            // Show modal
            this.modalElements.overlay.classList.add('active');
        });
    }
    
    closeModal(result) {
        this.modalElements.overlay.classList.remove('active');
        if (this.modalResolve) {
            this.modalResolve(result);
            this.modalResolve = null;
        }
    }
    
    // ==========================================
    // WebSocket Connection
    // ==========================================
    
    connect() {
        this.updateConnectionStatus('connecting');
        
        try {
            this.ws = new WebSocket('ws://localhost:8765');
            
            this.ws.onopen = () => {
                console.log('✅ WebSocket verbunden');
                this.connected = true;
                this.reconnectAttempts = 0;
                this.updateConnectionStatus('connected');
                this.addSystemLog('success', 'Verbindung hergestellt');
            };
            
            this.ws.onclose = () => {
                console.log('❌ WebSocket getrennt');
                this.connected = false;
                this.updateConnectionStatus('disconnected');
                this.addSystemLog('error', 'Verbindung getrennt');
                this.scheduleReconnect();
            };
            
            this.ws.onerror = (error) => {
                console.error('WebSocket Fehler:', error);
                this.addSystemLog('error', 'WebSocket Fehler');
            };
            
            this.ws.onmessage = (event) => {
                this.handleMessage(JSON.parse(event.data));
            };
            
        } catch (error) {
            console.error('Verbindungsfehler:', error);
            this.addSystemLog('error', `Verbindungsfehler: ${error.message}`);
            this.scheduleReconnect();
        }
    }
    
    scheduleReconnect() {
        if (this.reconnectAttempts < this.maxReconnectAttempts) {
            this.reconnectAttempts++;
            const delay = Math.min(1000 * Math.pow(2, this.reconnectAttempts), 30000);
            console.log(`🔄 Reconnect in ${delay/1000}s (Versuch ${this.reconnectAttempts})`);
            setTimeout(() => this.connect(), delay);
        }
    }
    
    updateConnectionStatus(status) {
        const indicator = this.elements.connectionIndicator;
        const text = this.elements.connectionText;
        
        if (!indicator) return;
        
        indicator.classList.remove('connected', 'disconnected');
        
        switch (status) {
            case 'connected':
                indicator.classList.add('connected');
                indicator.title = 'Verbunden';
                if (text) text.textContent = 'Online';
                break;
            case 'disconnected':
                indicator.classList.add('disconnected');
                indicator.title = 'Getrennt';
                if (text) text.textContent = 'Offline';
                break;
            default:
                indicator.title = 'Verbinde...';
                if (text) text.textContent = 'Verbinde...';
        }
    }
    
    // ==========================================
    // Message Handling
    // ==========================================
    
    handleMessage(data) {
        switch (data.type) {
            case 'status':
                this.updateStatus(data);
                break;
            case 'camera_frame':
                this.updateCamera(data.frame);
                break;
            case 'ack':
                this.logGcode(`✓ ${data.command}`);
                break;
            case 'error':
                this.logGcode(`⚠️ ${data.message}`);
                break;
            case 'event':
                this.logEvent(data);
                break;
        }
    }
    
    logEvent(data) {
        const log = this.elements.gcodeLog;
        if (!log) return;
        
        const entry = document.createElement('div');
        entry.className = 'log-entry event';
        
        const icon = data.icon || 'info-circle';
        entry.innerHTML = `<span class="log-time">[${new Date().toLocaleTimeString()}]</span> <i class="fas fa-${icon}"></i> ${data.message}`;
        
        log.appendChild(entry);
        log.scrollTop = log.scrollHeight;
    }
    
    updateStatus(data) {
        const state = data.gcode_state || 'IDLE';
        const isPrinting = state === 'RUNNING' || state === 'PAUSE';
        const isCalibrating = data.calibration_active || data.print_type === 'calibration';
        
        // Speichere Status für Greeting-Updates
        this.printerStatus = data;
        
        // Aktualisiere Greeting wenn Status sich ändert
        if (this._applyGreetingMessage && this.lastGcodeState !== state) {
            this._applyGreetingMessage();
        }
        
        // Track print start time
        if (state === 'RUNNING' && this.lastGcodeState !== 'RUNNING') {
            if (data.remaining_time && data.print_percent > 0) {
                const remainingMins = data.remaining_time;
                const percent = data.print_percent;
                const elapsedMins = (remainingMins * percent) / (100 - percent);
                this.printStartTime = Date.now() - (elapsedMins * 60 * 1000);
            } else {
                this.printStartTime = Date.now();
            }
        } else if (state !== 'RUNNING' && state !== 'PAUSE') {
            this.printStartTime = null;
        }
        this.lastGcodeState = state;
        
        // Print Status Badge - zeige Kalibrierung wenn aktiv
        if (this.elements.printStateBadge) {
            // Übersetze Status für Anzeige mit i18n
            // FINISH wird als BEREIT angezeigt (P1S hat keinen Bestätigungsschritt)
            const getStatusLabel = (statusKey) => {
                const statusMap = {
                    'IDLE': 'status.idle',
                    'RUNNING': 'status.running',
                    'PAUSE': 'status.pause',
                    'PAUSED': 'status.pause',
                    'FINISH': 'status.idle',
                    'FAILED': 'status.failed',
                    'CALIBRATING': 'status.calibrating'
                };
                return i18n ? i18n.t(statusMap[statusKey] || 'status.unknown') : statusKey;
            };
            
            if (isCalibrating) {
                this.elements.printStateBadge.textContent = getStatusLabel('CALIBRATING');
                this.elements.printStateBadge.className = 'print-state-badge calibrating';
            } else {
                this.elements.printStateBadge.textContent = getStatusLabel(state);
                this.elements.printStateBadge.className = 'print-state-badge ' + state.toLowerCase();
            }
        }
        
        // Update Pause/Resume Button Icon based on state
        if (this.elements.pauseBtn) {
            const icon = this.elements.pauseBtn.querySelector('i');
            if (icon) {
                if (state === 'PAUSE' || state === 'PAUSED') {
                    // Wenn pausiert: Play-Icon zeigen
                    icon.className = 'bi bi-play-fill';
                    this.elements.pauseBtn.title = i18n ? i18n.t('controls.resume') : 'Fortsetzen';
                } else {
                    // Sonst: Pause-Icon zeigen
                    icon.className = 'bi bi-pause-fill';
                    this.elements.pauseBtn.title = i18n ? i18n.t('controls.pause') : 'Pausieren';
                }
            }
        }
        
        // Hole alle möglichen Namen/Dateinamen
        const rawData = data.raw_data || {};
        let subtaskName = data.subtask_name ||
            rawData.subtask_name ||
            rawData.print?.subtask_name ||
            '';
        let gcodeFile = data.gcode_file ||
            rawData.gcode_file ||
            rawData.print?.gcode_file ||
            '';
        
        // Prüfe ob Texte wie Druckeinstellungen aussehen (z.B. "0.2mm layer, 3 walls, 20% infill")
        const looksLikeSettings = (text) => /mm\s*layer|walls|infill/i.test(text);
        
        // Settings aus subtask_name extrahieren falls vorhanden
        let settingsFromSubtask = looksLikeSettings(subtaskName) ? subtaskName : '';
        
        // Bereinige gcode_file (für Titel) - aber nur wenn es KEIN Settings-String ist
        let cleanedFilename = '';
        if (gcodeFile && !looksLikeSettings(gcodeFile)) {
            cleanedFilename = gcodeFile;
            // Entferne Pfad-Präfixe wie /data/Metadata/ oder /cache/
            cleanedFilename = cleanedFilename.replace(/^.*[\/\\]/, '');
            // Entferne Dateiendungen (.gcode, .3mf, .gcode.3mf)
            cleanedFilename = cleanedFilename.replace(/\.(gcode\.3mf|gcode|3mf|stl)$/i, '');
            // Entferne plate_X Präfix falls vorhanden
            if (cleanedFilename.match(/^plate_\d+$/)) {
                cleanedFilename = '';
            }
        }
        
        // Bereinige subtask_name für Titel (nur wenn es KEINE Settings sind)
        let cleanedSubtaskName = '';
        if (subtaskName && !looksLikeSettings(subtaskName)) {
            cleanedSubtaskName = subtaskName;
            cleanedSubtaskName = cleanedSubtaskName.replace(/^.*[\/\\]/, '');
            cleanedSubtaskName = cleanedSubtaskName.replace(/\.(gcode\.3mf|gcode|3mf|stl)$/i, '');
            if (cleanedSubtaskName.match(/^plate_\d+$/)) {
                cleanedSubtaskName = '';
            }
        }
        
        // Der echte Projektname (nicht Settings)
        const realProjectName = cleanedSubtaskName || cleanedFilename || '';
        
        // Print Title - zeige Kalibrierungstyp wenn aktiv, sonst Drucktitel
        if (this.elements.printTitle) {
            if (isCalibrating) {
                // Zeige Kalibrierungstyp
                const calibTypes = {
                    'bed_level': 'Auto-Leveling',
                    'vibration': 'Vibrationskalibrierung',
                    'flow_dynamics': 'Flow Dynamics',
                    'motor_noise': 'Motor Noise Cancellation',
                    'unknown': 'Kalibrierung'
                };
                const calibName = calibTypes[data.calibration_type] || 'Kalibrierung läuft...';
                this.elements.printTitle.textContent = calibName;
            } else {
                // Normaler Druckjob - zeige Drucktitel
                let displayName = realProjectName;
                
                if (!displayName) {
                    if (state === 'RUNNING' || state === 'PAUSE') {
                        displayName = i18n.t('status.printJobActive') || 'Druckjob aktiv';
                    } else {
                        displayName = i18n.t('status.noPrintJob') || 'Kein Druckjob';
                    }
                }

                this.elements.printTitle.textContent = displayName;
            }
        }
        
        // printProjectNameLeft ausblenden (wird nicht mehr separat benötigt)
        if (this.elements.printProjectNameLeft) {
            this.elements.printProjectNameLeft.textContent = '';
            this.elements.printProjectNameLeft.style.display = 'none';
        }
        
        // Print Settings (aus subtask_name wenn es Einstellungen enthält, oder aus raw_data)
        if (this.elements.printSettings) {
            let settingsText = '';
            
            // Wenn subtask_name Einstellungen enthält, nutze diese
            if (settingsFromSubtask) {
                settingsText = settingsFromSubtask;
            } else {
                // Sonst versuche aus raw_data zu bauen
                const settings = [];
                
                // Layer Height
                if (rawData.layer_height) {
                    settings.push(`${rawData.layer_height}mm layer`);
                }
                
                // Walls / Perimeters
                if (rawData.wall_loops || rawData.wall_num) {
                    const walls = rawData.wall_loops || rawData.wall_num;
                    settings.push(`${walls} walls`);
                }
                
                // Infill
                if (rawData.infill_percent || rawData.sparse_infill_density) {
                    const infill = rawData.infill_percent || rawData.sparse_infill_density;
                    settings.push(`${infill}% infill`);
                }
                
                settingsText = settings.join(', ');
            }
            
            this.elements.printSettings.textContent = settingsText;
        }
        
        // Progress Bar - auf 0 setzen wenn nicht druckt
        const isActiveJob = state === 'RUNNING' || state === 'PAUSE';
        const percent = isActiveJob ? (data.print_percent || 0) : 0;
        if (this.elements.progressBarFill) {
            this.elements.progressBarFill.style.width = `${percent}%`;
        }
        if (this.elements.progressPercent) {
            this.elements.progressPercent.textContent = `${percent}%`;
        }
        
        // Elapsed Time (Zeit seit Druckstart)
        if (this.elements.elapsedTime) {
            const startTime = data.gcode_start_time;
            if (startTime && startTime > 0 && (state === 'RUNNING' || state === 'PAUSE')) {
                const now = Math.floor(Date.now() / 1000);
                const elapsedSecs = now - startTime;
                const elapsedHours = Math.floor(elapsedSecs / 3600);
                const elapsedMins = Math.floor((elapsedSecs % 3600) / 60);
                this.elements.elapsedTime.textContent = `${elapsedHours.toString().padStart(2, '0')}:${elapsedMins.toString().padStart(2, '0')}`;
            } else if (this.printStartTime && (state === 'RUNNING' || state === 'PAUSE')) {
                // Fallback: Berechne aus gespeichertem printStartTime
                const elapsedMs = Date.now() - this.printStartTime;
                const elapsedHours = Math.floor(elapsedMs / 3600000);
                const elapsedMins = Math.floor((elapsedMs % 3600000) / 60000);
                this.elements.elapsedTime.textContent = `${elapsedHours.toString().padStart(2, '0')}:${elapsedMins.toString().padStart(2, '0')}`;
            } else {
                this.elements.elapsedTime.textContent = '00:00';
            }
        }
        
        // Remaining Time
        const mins = data.remaining_time || 0;
        const hours = Math.floor(mins / 60);
        const minutes = mins % 60;
        const timeStr = isActiveJob ? `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}` : '00:00';
        
        if (this.elements.remainingTime) {
            this.elements.remainingTime.textContent = timeStr;
        }
        if (this.elements.layerInfo) {
            // Layers auf 0/0 setzen wenn kein Druck läuft
            if (isActiveJob) {
                this.elements.layerInfo.textContent = `${data.current_layer || 0} / ${data.total_layers || 0}`;
            } else {
                this.elements.layerInfo.textContent = '0 / 0';
            }
        }
        
        // Store last printer data for temperature unit updates
        this.lastPrinterData = data;
        
        // Update temperature display
        this.updateTemperatureDisplay(data);
        
        // Status Bar - Chamber Temp
        if (this.elements.quickChamberTemp) {
            const chamber = data.chamber_temp || data.nozzle_temp || 0;
            this.elements.quickChamberTemp.textContent = this.formatTemp(chamber);
        }
        
        // Status Bar - Light Toggle
        const now = Date.now();
        let allowLightUpdate = true;
        if (this.pendingLightUntil && now < this.pendingLightUntil) {
            if (data.light_on !== this.pendingLightState) {
                allowLightUpdate = false;
            } else {
                this.pendingLightState = null;
                this.pendingLightUntil = 0;
                if (this.elements.lightToggle) this.elements.lightToggle.disabled = false;
                if (this.elements.lightToggleControl) this.elements.lightToggleControl.disabled = false;
            }
        } else if (this.pendingLightUntil) {
            this.pendingLightState = null;
            this.pendingLightUntil = 0;
            if (this.elements.lightToggle) this.elements.lightToggle.disabled = false;
            if (this.elements.lightToggleControl) this.elements.lightToggleControl.disabled = false;
        }
        if (allowLightUpdate) {
            this.updateLightUI(data.light_on);
        }
        
        // WiFi Indicator (top right)
        if (this.elements.wifiStatus) {
            this.elements.wifiStatus.textContent = data.wifi_signal ? `${data.wifi_signal} dBm` : '--';
        }
        if (this.elements.wifiIcon) {
            // Grün, außer wenn die Verbindung zum Drucker schlecht/getrennt ist
            if (this.connected) {
                this.elements.wifiIcon.style.color = 'var(--accent-green)';
            } else {
                this.elements.wifiIcon.style.color = 'var(--accent-orange)';
            }
        }
        
        // Fans - mit Cooldown-Check um manuelle Änderungen nicht zu überschreiben
        // 'now' wurde bereits oben deklariert
        const fanCooldown = 10000; // 10 Sekunden Cooldown nach manuellem Schalten
        
        // Lüfter-Toggles sind immer aktiv
        // Hinweis: G-Code-Befehle funktionieren möglicherweise nur während eines Drucks
        
        const cooling = data.cooling_fan || 0;
        if (this.elements.coolingFan) {
            this.elements.coolingFan.style.width = `${cooling}%`;
        }
        if (this.elements.coolingFanText) {
            this.elements.coolingFanText.textContent = `${cooling}%`;
        }
        // Update toggle on control page - nur wenn kein Cooldown aktiv
        const coolingToggle = document.getElementById('coolingFanToggle');
        const coolingStatus = document.getElementById('coolingFanStatus');
        if (coolingToggle) {
            const cooldownActive = this._fanCooldown?.cooling && now < this._fanCooldown.cooling;
            if (!cooldownActive) {
                coolingToggle.checked = cooling > 0;
                if (coolingStatus) {
                    coolingStatus.textContent = cooling > 0 ? 'An' : 'Aus';
                    coolingStatus.classList.toggle('on', cooling > 0);
                }
            }
        }
        
        const aux = data.aux_fan || 0;
        if (this.elements.auxFan) {
            this.elements.auxFan.style.width = `${aux}%`;
        }
        if (this.elements.auxFanText) {
            this.elements.auxFanText.textContent = `${aux}%`;
        }
        // Update toggle on control page
        const auxToggle = document.getElementById('auxFanToggle');
        const auxStatus = document.getElementById('auxFanStatus');
        if (auxToggle) {
            const cooldownActive = this._fanCooldown?.aux && now < this._fanCooldown.aux;
            if (!cooldownActive) {
                auxToggle.checked = aux > 0;
                if (auxStatus) {
                    auxStatus.textContent = aux > 0 ? 'An' : 'Aus';
                    auxStatus.classList.toggle('on', aux > 0);
                }
            }
        }
        
        const chamber = data.chamber_fan || 0;
        if (this.elements.chamberFan) {
            this.elements.chamberFan.style.width = `${chamber}%`;
        }
        if (this.elements.chamberFanText) {
            this.elements.chamberFanText.textContent = `${chamber}%`;
        }
        // Update toggle on control page
        const chamberToggle = document.getElementById('chamberFanToggle');
        const chamberStatus = document.getElementById('chamberFanStatus');
        if (chamberToggle) {
            const cooldownActive = this._fanCooldown?.chamber && now < this._fanCooldown.chamber;
            if (!cooldownActive) {
                chamberToggle.checked = chamber > 0;
                if (chamberStatus) {
                    chamberStatus.textContent = chamber > 0 ? 'An' : 'Aus';
                    chamberStatus.classList.toggle('on', chamber > 0);
                }
            }
        }
        
        // Speed buttons update
        if (data.speed_level) {
            document.querySelectorAll('.speed-btn').forEach(btn => {
                btn.classList.toggle('active', parseInt(btn.dataset.speed) === data.speed_level);
            });
        }
        
        // Settings Page Info
        if (this.elements.infoSerial) {
            const serial = data.serial_number || '--';
            this.elements.infoSerial.dataset.serial = serial;
            // Zeige nur wenn revealed, sonst Punkte
            if (this.elements.infoSerial.dataset.revealed !== 'true') {
                this.elements.infoSerial.textContent = '•••••••••••••••';
            } else {
                this.elements.infoSerial.textContent = serial;
            }
        }
        if (this.elements.infoIp) {
            this.elements.infoIp.textContent = data.printer_ip || '--';
        }
        if (this.elements.infoWifi) {
            this.elements.infoWifi.textContent = data.wifi_signal ? `${data.wifi_signal} dBm` : '-- dBm';
        }
        if (this.elements.infoModel) {
            this.elements.infoModel.textContent = data.product_name || 'Bambu Lab P1S';
        }
        if (this.elements.infoFirmware) {
            this.elements.infoFirmware.textContent = data.firmware_version || '--';
        }
        if (this.elements.infoSsid) {
            // SSID direkt vom Backend (ermittelt aus Windows-Netzwerk)
            this.elements.infoSsid.textContent = data.ssid || 'Unbekannt';
        }
        if (this.elements.infoNetworkStatus) {
            // Netzwerk-Status basierend auf Verbindung
            if (this.connected && data.wifi_signal) {
                this.elements.infoNetworkStatus.innerHTML = '<i class="bi bi-circle-fill" style="color: var(--accent-green); font-size: 8px;"></i> Verbunden';
            } else {
                this.elements.infoNetworkStatus.innerHTML = '<i class="bi bi-circle-fill" style="color: var(--accent-red); font-size: 8px;"></i> Getrennt';
            }
        }
        if (this.elements.infoIp) {
            // IP-Adresse speichern für reveal
            this.elements.infoIp.dataset.ip = data.printer_ip || '';
            // Blurred anzeigen, bei Klick aufdecken
            if (!this.elements.infoIp.dataset.revealed) {
                this.elements.infoIp.textContent = '•••.•••.•••.••';
            }
        }
        if (this.elements.infoAccessCode) {
            // Access Code speichern für reveal
            this.elements.infoAccessCode.dataset.code = data.access_code || '';
            // Blurred anzeigen, bei Klick aufdecken
            if (!this.elements.infoAccessCode.dataset.revealed) {
                this.elements.infoAccessCode.textContent = '••••••••';
            }
        }
        if (this.elements.infoNozzle) {
            this.elements.infoNozzle.textContent = data.nozzle_diameter ? `${data.nozzle_diameter}mm` : '0.4mm';
        }
        if (this.elements.infoAms) {
            this.elements.infoAms.textContent = data.ams_exists === true ? 'Vorhanden' : '-';
        }
        
        // Filament (Home Page)
        if (this.elements.filamentTypeHome) {
            this.elements.filamentTypeHome.textContent = data.filament_type || '--';
        }
        if (this.elements.filamentColorDot) {
            let colorHex = data.filament_color || '';
            if (colorHex && colorHex.length >= 6) {
                colorHex = '#' + colorHex.substring(0, 6);
            } else {
                colorHex = '#888888';
            }
            this.elements.filamentColorDot.style.background = colorHex;
        }
        
        // Filament Page
        if (this.elements.currentFilamentType) {
            // Nur updaten wenn nicht lokal gesetzt oder älter als 10 Sekunden
            const typeAge = Date.now() - this.localFilamentSettings.lastUpdate;
            if (!this.localFilamentSettings.type || typeAge > 10000) {
                this.elements.currentFilamentType.textContent = data.filament_type || '--';
            }
        }
        if (this.elements.currentFilamentColor) {
            // Nur updaten wenn nicht lokal gesetzt oder älter als 10 Sekunden
            const colorAge = Date.now() - this.localFilamentSettings.lastUpdate;
            if (!this.localFilamentSettings.color || colorAge > 10000) {
                let colorHex = data.filament_color || '';
                if (colorHex && colorHex.length >= 6) {
                    colorHex = '#' + colorHex.substring(0, 6);
                } else {
                    colorHex = '#888888';
                }
                this.elements.currentFilamentColor.style.background = colorHex;
                
                // Aktualisiere auch Color Picker
                if (this.elements.filamentColorPicker) {
                    this.elements.filamentColorPicker.value = colorHex;
                }
                if (this.elements.filamentColorText) {
                    this.elements.filamentColorText.value = colorHex;
                }
                
                // Aktualisiere aktive Farb-Markierung
                this.updateActiveColorPreset(colorHex);
            }
        }

        // AMS Card visibility based on ams_exists
        if (this.elements.amsCard) {
            this.elements.amsCard.style.display = data.ams_exists === true ? 'block' : 'none';
        }
        if (this.elements.amsSettingsCard) {
            this.elements.amsSettingsCard.style.display = data.ams_exists === true ? 'block' : 'none';
        }
        
        // AMS Tray Grid (filament page)
        if (this.elements.amsTrayGrid && data.ams_trays) {
            const trays = this.elements.amsTrayGrid.querySelectorAll('.ams-tray');
            data.ams_trays.slice(0, 4).forEach((tray, i) => {
                if (trays[i]) {
                    const colorEl = trays[i].querySelector('.tray-color');
                    const typeEl = trays[i].querySelector('.tray-type');
                    
                    let color = tray.color || '888888';
                    if (color.length >= 6) {
                        color = '#' + color.substring(0, 6);
                    }
                    if (colorEl) colorEl.style.background = color;
                    if (typeEl) typeEl.textContent = tray.type || '--';
                }
            });
        }
        
        // SD Card Status
        this.updateSDCardStatus(data);
    }
    
    // ==========================================
    // Navigation
    // ==========================================
    
    navigateToPage(pageName) {
        // Update nav buttons
        document.querySelectorAll('.nav-btn').forEach(b => {
            b.classList.toggle('active', b.dataset.page === pageName);
        });
        
        // Update pages
        document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
        document.getElementById(`page-${pageName}`)?.classList.add('active');
    }
    
    setupNavigation() {
        document.querySelectorAll('.nav-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const page = btn.dataset.page;
                this.navigateToPage(page);
            });
        });
        
        // Access Code reveal on click
        this.elements.infoAccessCode?.addEventListener('click', () => {
            const el = this.elements.infoAccessCode;
            if (el.dataset.revealed === 'true') {
                el.textContent = '••••••••';
                el.dataset.revealed = 'false';
                el.classList.add('access-code-blurred');
            } else {
                el.textContent = el.dataset.code || '--------';
                el.dataset.revealed = 'true';
                el.classList.remove('access-code-blurred');
            }
        });
        
        // IP Address reveal on click
        this.elements.infoIp?.addEventListener('click', () => {
            const el = this.elements.infoIp;
            if (el.dataset.revealed === 'true') {
                el.textContent = '•••.•••.•••.••';
                el.dataset.revealed = 'false';
                el.classList.add('ip-blurred');
            } else {
                el.textContent = el.dataset.ip || '--';
                el.dataset.revealed = 'true';
                el.classList.remove('ip-blurred');
            }
        });
        
        // Serial Number reveal on click
        this.elements.infoSerial?.addEventListener('click', () => {
            const el = this.elements.infoSerial;
            if (el.dataset.revealed === 'true') {
                el.textContent = '•••••••••••••••';
                el.dataset.revealed = 'false';
                el.classList.add('serial-blurred');
            } else {
                el.textContent = el.dataset.serial || '--';
                el.dataset.revealed = 'true';
                el.classList.remove('serial-blurred');
            }
        });
    }
    
    updateCamera(frameBase64) {
        // Wenn Stream pausiert, keine Updates
        if (this.cameraStreamPaused) {
            return;
        }
        
        const imgSrc = 'data:image/jpeg;base64,' + frameBase64;
        
        // Haupt-Kamera
        this.elements.cameraFeed.src = imgSrc;
        this.elements.cameraOverlay.classList.add('hidden');
    }
    
    toggleCameraFullscreen() {
        const container = this.elements.cameraContainer;
        
        if (!document.fullscreenElement) {
            container?.requestFullscreen().catch(err => {
                console.log('Fullscreen nicht möglich:', err);
            });
        } else {
            document.exitFullscreen();
        }
    }
    
    // ==========================================
    // Commands
    // ==========================================
    
    sendCommand(command, data = {}) {
        if (this.ws && this.connected) {
            this.ws.send(JSON.stringify({ command, ...data }));
        } else {
            console.warn('Nicht verbunden');
        }
    }
    
    logGcode(message) {
        const log = this.elements.gcodeLog;
        const entry = document.createElement('div');
        entry.className = 'log-entry' + (message.startsWith('➡️') ? ' sent' : '');
        entry.textContent = `[${new Date().toLocaleTimeString()}] ${message}`;
        log.appendChild(entry);
        log.scrollTop = log.scrollHeight;
    }

    updateLightUI(lightOn) {
        if (this.elements.lightToggle) {
            this.elements.lightToggle.checked = !!lightOn;
        }
        if (this.elements.lightToggleControl) {
            this.elements.lightToggleControl.checked = !!lightOn;
        }
        if (this.elements.lightIcon) {
            this.elements.lightIcon.style.color = lightOn ? 'var(--accent-yellow)' : 'var(--text-muted)';
            if (lightOn) {
                this.elements.lightIcon.classList.add('active');
            } else {
                this.elements.lightIcon.classList.remove('active');
            }
        }
    }

    setupWelcomeRotation() {
        const titleEl = document.getElementById('welcomeTitle');
        const subtitleEl = document.getElementById('welcomeSubtitle');
        if (!subtitleEl || !titleEl) return;
        
        // Tageszeitabhängige Begrüßungen für den Titel (mit i18n)
        const getGreeting = () => {
            if (!i18n) {
                const hour = new Date().getHours();
                if (hour >= 5 && hour < 11) return 'Guten Morgen';
                if (hour >= 11 && hour < 17) return 'Guten Tag';
                if (hour >= 17 && hour < 22) return 'Guten Abend';
                return 'Gute Nacht';
            }
            return i18n.getGreeting();
        };
        
        // Tageszeitabhängige Sprüche für den Untertitel aus i18n
        const getRandomMessage = (messages) => {
            if (!messages || messages.length === 0) return '';
            return messages[Math.floor(Math.random() * messages.length)];
        };
        
        const getSubtitleMessages = (timeOfDay) => {
            if (i18n && i18n.translations.home && i18n.translations.home.subtitles) {
                return i18n.translations.home.subtitles[timeOfDay] || [];
            }
            // Fallback messages wenn i18n nicht geladen
            return [];
        };
        
        const getSubtitleMessage = () => {
            const hour = new Date().getHours();
            let timeOfDay;
            if (hour >= 5 && hour < 11) timeOfDay = 'morning';
            else if (hour >= 11 && hour < 17) timeOfDay = 'day';
            else if (hour >= 17 && hour < 22) timeOfDay = 'evening';
            else timeOfDay = 'night';
            
            const messages = getSubtitleMessages(timeOfDay);
            return getRandomMessage(messages) || (i18n ? i18n.t('home.printerReady') : 'Drucker bereit.');
        };
        
        const getIdleMessage = () => {
            const messages = getSubtitleMessages('idle');
            return getRandomMessage(messages) || (i18n ? i18n.t('home.printerReady') : 'Drucker bereit.');
        };

        // Status-abhängige Meldungen (mit i18n)
        const getStatusMessage = () => {
            const state = this.printerStatus?.gcode_state || 'IDLE';
            
            switch(state) {
                case 'FINISH':
                    return i18n ? i18n.t('home.printFinished') : '✅ Druck fertig!';
                case 'FAILED':
                    return i18n ? i18n.t('home.printFailed') : '⚠️ Druck fehlgeschlagen.';
                case 'PAUSED':
                case 'PAUSE':
                    return i18n ? i18n.t('home.printPaused') : '⏸️ Druck pausiert.';
                case 'RUNNING':
                    return getSubtitleMessage();
                default:
                    return getIdleMessage();
            }
        };

        const applyMessage = () => {
            titleEl.textContent = getGreeting();
            // Verwende status-abhängige Meldung
            const state = this.printerStatus?.gcode_state || 'IDLE';
            if (state === 'FINISH' || state === 'FAILED' || state === 'PAUSED' || state === 'PAUSE') {
                subtitleEl.textContent = getStatusMessage();
            } else if (state === 'RUNNING') {
                subtitleEl.textContent = getSubtitleMessage();
            } else {
                subtitleEl.textContent = getIdleMessage();
            }
        };

        // Speichere applyMessage für spätere Updates
        this._applyGreetingMessage = applyMessage;

        applyMessage();
        // Aktualisiere alle 10 Minuten
        setInterval(applyMessage, 10 * 60 * 1000);
        
        // Aktualisiere bei Sprachwechsel
        window.addEventListener('languageChanged', () => {
            applyMessage();
        });
    }

    updateActiveColorPreset(currentColor) {
        const presets = document.querySelectorAll('.color-preset');
        let matched = false;

        presets.forEach(btn => {
            btn.classList.remove('active');
        });

        if (currentColor) {
            const upperColor = currentColor.toUpperCase();
            presets.forEach(btn => {
                const presetColor = btn.dataset.color.toUpperCase();
                if (presetColor === upperColor) {
                    btn.classList.add('active');
                    matched = true;
                }
            });
        }

        const wrapper = document.querySelector('#page-filament .color-picker-wrapper');
        if (wrapper) {
            wrapper.classList.toggle('current-color', !!currentColor && !matched);
        }
    }
    
    // ==========================================
    // Event Listeners
    // ==========================================
    
    setupEventListeners() {
        // Filament Card - Navigate to Filament Page
        this.elements.filamentCardHome?.addEventListener('click', () => {
            this.navigateToPage('filament');
        });
        
        // Control Page - Collapsible Cards
        document.querySelectorAll('.control-card.collapsible > h3').forEach(header => {
            header.addEventListener('click', () => {
                header.parentElement.classList.toggle('collapsed');
            });
        });

        // Calibration Buttons
        document.getElementById('calibAutoLevel')?.addEventListener('click', async () => {
            const confirmed = await this.showConfirm('Auto-Leveling starten? Dies kann einige Minuten dauern.', {
                title: 'Auto-Leveling',
                type: 'info',
                confirmText: 'Starten'
            });
            if (confirmed) {
                this.sendCommand('calibration', { type: 'auto_level' });
                this.logGcode('➡️ Auto Leveling gestartet');
            }
        });
        
        document.getElementById('calibVibration')?.addEventListener('click', async () => {
            const confirmed = await this.showConfirm('Vibrationskalibrierung starten?', {
                title: 'Vibrationskompensation',
                type: 'info',
                confirmText: 'Starten'
            });
            if (confirmed) {
                this.sendCommand('calibration', { type: 'vibration' });
                this.logGcode('➡️ Vibrationskalibrierung');
            }
        });
        
        document.getElementById('calibMotorNoise')?.addEventListener('click', async () => {
            const confirmed = await this.showConfirm('Motor Noise Cancellation starten?', {
                title: 'Motor Noise Cancellation',
                type: 'info',
                confirmText: 'Starten'
            });
            if (confirmed) {
                this.sendCommand('calibration', { type: 'motor_noise' });
                this.logGcode('➡️ Motor Noise Cancellation');
            }
        });
        
        document.getElementById('calibFlowDynamic')?.addEventListener('click', async () => {
            const confirmed = await this.showConfirm('Flow Dynamics Kalibrierung starten? Filament wird benötigt.', {
                title: 'Flow Dynamics',
                type: 'warning',
                confirmText: 'Starten'
            });
            if (confirmed) {
                this.sendCommand('calibration', { type: 'flow_dynamics' });
                this.logGcode('➡️ Flow Dynamics Kalibrierung');
            }
        });
        
        // Clear Logs Button
        this.elements.clearLogsBtn?.addEventListener('click', () => {
            this.clearSystemLogs();
        });
        
        // Settings Info Button
        this.elements.settingsInfoBtn?.addEventListener('click', () => {
            this.showInfo('Bambu Lab Display v2.0\n\nEine Touch-optimierte Benutzeroberfläche für Bambu Lab 3D-Drucker.\n\n© 2026 Jan Eggers', {
                title: 'Über',
                type: 'info'
            });
        });
        
        // Print Controls (Home Page)
        this.elements.pauseBtn?.addEventListener('click', () => {
            // Verwende den gespeicherten gcode_state statt des Badge-Texts
            const state = this.lastGcodeState || 'IDLE';
            if (state === 'RUNNING') {
                this.sendCommand('pause');
                this.logGcode('➡️ Pause');
            } else if (state === 'PAUSE' || state === 'PAUSED') {
                this.sendCommand('resume');
                this.logGcode('➡️ Fortsetzen');
            }
        });
        
        this.elements.stopBtn?.addEventListener('click', async () => {
            const confirmed = await this.showConfirm('Druck wirklich stoppen?', {
                title: 'Druck abbrechen',
                type: 'danger',
                confirmText: 'Stoppen'
            });
            if (confirmed) {
                this.sendCommand('stop');
                this.logGcode('➡️ Stoppen');
            }
        });
        
        // Light Toggle Switch
        const handleLightToggle = (checked) => {
            // Optimistic UI update + lock to avoid flicker
            this.pendingLightState = checked;
            this.pendingLightUntil = Date.now() + 4000;
            this.updateLightUI(checked);
            if (this.elements.lightToggle) this.elements.lightToggle.disabled = true;
            if (this.elements.lightToggleControl) this.elements.lightToggleControl.disabled = true;

            if (checked) {
                this.sendCommand('light_on');
                this.logGcode('➡️ Licht An');
            } else {
                this.sendCommand('light_off');
                this.logGcode('➡️ Licht Aus');
            }
        };

        this.elements.lightToggle?.addEventListener('change', (e) => {
            handleLightToggle(e.target.checked);
        });

        this.elements.lightToggleControl?.addEventListener('change', (e) => {
            handleLightToggle(e.target.checked);
        });
        
        // Light Controls (legacy buttons)
        document.getElementById('lightOnBtn')?.addEventListener('click', () => {
            this.sendCommand('light_on');
            this.logGcode('➡️ Licht An');
        });
        
        document.getElementById('lightOffBtn')?.addEventListener('click', () => {
            this.sendCommand('light_off');
            this.logGcode('➡️ Licht Aus');
        });
        
        // Filament Controls
        document.getElementById('unloadFilamentBtn')?.addEventListener('click', async () => {
            const confirmed = await this.showConfirm('Filament entladen? Der Extruder wird aufgeheizt.', {
                title: 'Filament entladen',
                type: 'warning',
                confirmText: 'Entladen'
            });
            if (confirmed) {
                this.sendCommand('unload_filament');
                this.logGcode('➡️ Filament entladen');
            }
        });
        
        document.getElementById('loadFilamentBtn')?.addEventListener('click', () => {
            const temp = prompt('Ladetemperatur (°C):', '220');
            if (temp) {
                const tempNum = parseInt(temp);
                if (tempNum >= 180 && tempNum <= 300) {
                    this.sendCommand('load_filament', { tray_id: 254, temp: tempNum });
                    this.logGcode(`➡️ Filament laden (${tempNum}°C)`);
                } else {
                    alert('Temperatur muss zwischen 180 und 300°C liegen.');
                }
            }
        });

        // Filament Type Selection - entfernt, da Save Button verwendet wird
        
        // Save Filament Type Button
        document.getElementById('saveFilamentTypeBtn')?.addEventListener('click', () => {
            const filamentType = this.elements.filamentSelect?.value;
            if (filamentType) {
                // Speichere lokal
                this.localFilamentSettings.type = filamentType;
                this.localFilamentSettings.lastUpdate = Date.now();
                
                this.sendCommand('set_filament_type', { type: filamentType });
                this.addSystemLog('success', `Filament-Typ gespeichert: ${filamentType}`);
                
                // Aktualisiere Anzeige sofort
                if (this.elements.currentFilamentType) {
                    this.elements.currentFilamentType.textContent = filamentType;
                }
            }
        });
        
        // Save Filament Color Button
        document.getElementById('saveFilamentColorBtn')?.addEventListener('click', () => {
            const color = this.elements.filamentColorText?.value || this.elements.filamentColorPicker?.value;
            if (color && /^#[0-9A-F]{6}$/i.test(color)) {
                // Speichere lokal
                this.localFilamentSettings.color = color;
                this.localFilamentSettings.lastUpdate = Date.now();
                
                this.sendCommand('set_filament_color', { color: color });
                this.addSystemLog('success', `Filament-Farbe gespeichert: ${color}`);
                
                // Aktualisiere Anzeige sofort
                if (this.elements.currentFilamentColor) {
                    this.elements.currentFilamentColor.style.background = color;
                }
                if (this.elements.filamentColorDot) {
                    this.elements.filamentColorDot.style.background = color;
                }
                // Markiere aktive Farbe
                this.updateActiveColorPreset(color);
            } else {
                this.addSystemLog('error', 'Ungültige Farbauswahl');
            }
        });

        // Filament Color Picker
        this.elements.filamentColorPicker?.addEventListener('input', (e) => {
            const color = e.target.value;
            if (this.elements.filamentColorText) {
                this.elements.filamentColorText.value = color;
            }
            // Sofort die Farbvorschau aktualisieren
            if (this.elements.currentFilamentColor) {
                this.elements.currentFilamentColor.style.background = color;
            }
            // LocalFilamentSettings aktualisieren um Backend-Überschreibung zu verhindern
            this.localFilamentSettings.color = color;
            this.localFilamentSettings.lastUpdate = Date.now();
            // Markiere aktive Farbe
            this.updateActiveColorPreset(color);
        });

        this.elements.filamentColorText?.addEventListener('input', (e) => {
            let color = e.target.value.trim();
            // Add # if missing
            if (color && !color.startsWith('#')) {
                color = '#' + color;
            }
            // Validate hex color
            if (/^#[0-9A-F]{6}$/i.test(color)) {
                if (this.elements.filamentColorPicker) {
                    this.elements.filamentColorPicker.value = color;
                }
                // Sofort die Farbvorschau aktualisieren
                if (this.elements.currentFilamentColor) {
                    this.elements.currentFilamentColor.style.background = color;
                }
                // LocalFilamentSettings aktualisieren um Backend-Überschreibung zu verhindern
                this.localFilamentSettings.color = color;
                this.localFilamentSettings.lastUpdate = Date.now();
                // Markiere aktive Farbe
                this.updateActiveColorPreset(color);
            }
        });

        // Color Presets
        document.querySelectorAll('.color-preset').forEach(btn => {
            btn.addEventListener('click', () => {
                const color = btn.dataset.color;
                if (this.elements.filamentColorPicker) {
                    this.elements.filamentColorPicker.value = color;
                }
                if (this.elements.filamentColorText) {
                    this.elements.filamentColorText.value = color;
                }
                // Sofort die Farbvorschau aktualisieren
                if (this.elements.currentFilamentColor) {
                    this.elements.currentFilamentColor.style.background = color;
                }
                // LocalFilamentSettings aktualisieren um Backend-Überschreibung zu verhindern
                this.localFilamentSettings.color = color;
                this.localFilamentSettings.lastUpdate = Date.now();
                // Markiere aktive Farbe
                this.updateActiveColorPreset(color);
                this.addSystemLog('info', `Farbe gewählt (noch nicht gespeichert): ${color}`);
            });
        });
        
        // Speed Controls
        document.querySelectorAll('.btn-speed').forEach(btn => {
            btn.addEventListener('click', () => {
                const level = parseInt(btn.dataset.speed);
                this.sendCommand('set_speed', { level });
                this.logGcode(`➡️ Geschwindigkeit: ${['Silent', 'Standard', 'Sport', 'Ludicrous'][level-1]}`);
            });
        });
        
        // Home Controls
        document.getElementById('homeAllBtn')?.addEventListener('click', () => {
            this.sendCommand('gcode', { gcode: 'G28' });
            this.logGcode('➡️ G28 - Home All');
        });
        
        document.getElementById('homeXBtn')?.addEventListener('click', () => {
            this.sendCommand('gcode', { gcode: 'G28 X' });
            this.logGcode('➡️ G28 X');
        });
        
        document.getElementById('homeYBtn')?.addEventListener('click', () => {
            this.sendCommand('gcode', { gcode: 'G28 Y' });
            this.logGcode('➡️ G28 Y');
        });
        
        document.getElementById('homeZBtn')?.addEventListener('click', () => {
            this.sendCommand('gcode', { gcode: 'G28 Z' });
            this.logGcode('➡️ G28 Z');
        });
        
        document.getElementById('motorsOffBtn')?.addEventListener('click', () => {
            this.sendCommand('gcode', { gcode: 'M84' });
            this.logGcode('➡️ M84 - Motors Aus');
        });
        
        // Camera Toolbar Controls
        this.elements.cameraPlayPause?.addEventListener('click', () => {
            this.cameraStreamPaused = !this.cameraStreamPaused;
            
            if (this.cameraStreamPaused) {
                this.elements.playPauseIcon.classList.remove('fa-pause');
                this.elements.playPauseIcon.classList.add('fa-play');
                this.elements.cameraPlayPause.classList.add('paused');
                this.elements.cameraPlayPause.title = 'Stream fortsetzen';
            } else {
                this.elements.playPauseIcon.classList.remove('fa-play');
                this.elements.playPauseIcon.classList.add('fa-pause');
                this.elements.cameraPlayPause.classList.remove('paused');
                this.elements.cameraPlayPause.title = 'Stream pausieren';
            }
        });
        
        this.elements.cameraFullscreenBtn?.addEventListener('click', () => {
            this.toggleCameraFullscreen();
        });
        
        // Temperature Controls
        this.setupTempControls();
        
        // Temperature Preset Dropdowns
        document.querySelectorAll('.temp-preset-dropdown').forEach(dropdown => {
            dropdown.addEventListener('change', () => {
                const temp = dropdown.value;
                const target = dropdown.dataset.target;
                
                if (temp === 'custom') {
                    // Focus the manual input
                    const input = document.getElementById(`${target}TempInput`);
                    input?.focus();
                    return;
                }
                
                const tempValue = parseInt(temp);
                const slider = document.getElementById(`${target}TempSlider`);
                const input = document.getElementById(`${target}TempInput`);
                
                if (slider) slider.value = tempValue;
                if (input) input.value = tempValue;
                
                this.sendCommand('set_temp', { target, temp: tempValue });
                this.logGcode(`➡️ ${target === 'nozzle' ? 'Düse' : 'Bett'} → ${tempValue}°C`);
            });
        });
        
        // Fan Toggle Switches
        // HINWEIS: Bambu Lab Firmware ignoriert M106 G-Code wenn kein Druck läuft!
        ['cooling', 'aux', 'chamber'].forEach(fan => {
            const toggle = document.getElementById(`${fan}FanToggle`);
            const status = document.getElementById(`${fan}FanStatus`);
            
            if (toggle) {
                toggle.addEventListener('change', () => {
                    const isOn = toggle.checked;
                    const speed = isOn ? 100 : 0;
                    
                    // Prüfe ob Druck läuft - Firmware ignoriert Lüfter-Befehle sonst
                    const state = this.printerStatus?.gcode_state || 'IDLE';
                    const canControlFans = state === 'RUNNING' || state === 'PAUSE';
                    
                    if (!canControlFans && isOn) {
                        // Warnung anzeigen
                        this.logGcode(`⚠️ Lüfter können nur während eines Drucks gesteuert werden (Bambu Firmware-Einschränkung)`);
                    }
                    
                    if (status) {
                        status.textContent = isOn ? 'An' : 'Aus';
                        status.classList.toggle('on', isOn);
                    }
                    
                    // Sofort Home-Seite aktualisieren (ohne auf Drucker-Antwort zu warten)
                    const homeFanFill = document.getElementById(`${fan}Fan`);
                    const homeFanText = document.getElementById(`${fan}FanText`);
                    if (homeFanFill) homeFanFill.style.width = `${speed}%`;
                    if (homeFanText) homeFanText.textContent = `${speed}%`;
                    
                    // Cooldown setzen - Toggle nicht vom Drucker-Status überschreiben für 10 Sekunden
                    if (!this._fanCooldown) this._fanCooldown = {};
                    this._fanCooldown[fan] = Date.now() + 10000;
                    
                    this.sendCommand('set_fan', { fan, speed });
                    this.logGcode(`➡️ ${fan} Lüfter → ${isOn ? 'An (100%)' : 'Aus'}`);
                });
            }
        });
        
        // G-Code Input
        document.getElementById('sendGcodeBtn')?.addEventListener('click', () => {
            const gcode = this.elements.gcodeInput.value.trim();
            if (gcode) {
                this.sendCommand('gcode', { gcode });
                this.logGcode(`➡️ ${gcode}`);
                this.elements.gcodeInput.value = '';
            }
        });
        
        this.elements.gcodeInput?.addEventListener('keypress', (e) => {
            if (e.key === 'Enter') {
                document.getElementById('sendGcodeBtn')?.click();
            }
        });
        
        // Quick G-Code Commands
        document.querySelectorAll('.gcode-btn').forEach(btn => {
            btn.addEventListener('click', () => {
                const gcode = btn.dataset.gcode;
                this.sendCommand('gcode', { gcode });
                this.logGcode(`➡️ ${gcode}`);
            });
        });
    }
    
    setupTempControls() {
        // Nozzle Temperature
        const nozzleSlider = document.getElementById('nozzleTempSlider');
        const nozzleInput = document.getElementById('nozzleTempInput');
        
        if (nozzleSlider && nozzleInput) {
            nozzleSlider.addEventListener('input', () => {
                nozzleInput.value = nozzleSlider.value;
            });
            
            nozzleInput.addEventListener('input', () => {
                nozzleSlider.value = nozzleInput.value;
            });
            
            document.getElementById('setNozzleTemp')?.addEventListener('click', () => {
                const temp = parseInt(nozzleInput.value);
                this.sendCommand('set_temp', { target: 'nozzle', temp });
                this.logGcode(`➡️ Düse → ${temp}°C`);
            });
        }
        
        // Bed Temperature
        const bedSlider = document.getElementById('bedTempSlider');
        const bedInput = document.getElementById('bedTempInput');
        
        if (bedSlider && bedInput) {
            bedSlider.addEventListener('input', () => {
                bedInput.value = bedSlider.value;
            });
            
            bedInput.addEventListener('input', () => {
                bedSlider.value = bedInput.value;
            });
            
            document.getElementById('setBedTemp')?.addEventListener('click', () => {
                const temp = parseInt(bedInput.value);
                this.sendCommand('set_temp', { target: 'bed', temp });
                this.logGcode(`➡️ Bett → ${temp}°C`);
            });
        }
    }
    
    // ==========================================
    // Temperature Display Updates
    // ==========================================
    
    updateTemperatureDisplay(data) {
        if (!data) return;
        
        const nozzle = data.nozzle_temp || 0;
        const nozzleTarget = data.nozzle_target || 0;
        const bed = data.bed_temp || 0;
        const bedTarget = data.bed_target || 0;
        const onText = (typeof i18n !== 'undefined' && i18n.t) ? i18n.t('controls.on') : 'On';
        const offText = (typeof i18n !== 'undefined' && i18n.t) ? i18n.t('controls.off') : 'Off';
        
        // Update nozzle temperature
        if (this.elements.nozzleTemp) {
            this.elements.nozzleTemp.textContent = this.formatTemp(nozzle);
        }
        if (this.elements.nozzleTarget) {
            this.elements.nozzleTarget.textContent = this.formatTempTarget(nozzleTarget);
        }
        if (this.elements.nozzleStatus) {
            const isOn = nozzleTarget > 0;
            this.elements.nozzleStatus.textContent = isOn ? onText : offText;
            this.elements.nozzleStatus.classList.toggle('on', isOn);
            this.elements.nozzleStatus.classList.toggle('off', !isOn);
        }
        
        // Update bed temperature
        if (this.elements.bedTemp) {
            this.elements.bedTemp.textContent = this.formatTemp(bed);
        }
        if (this.elements.bedTarget) {
            this.elements.bedTarget.textContent = this.formatTempTarget(bedTarget);
        }
        if (this.elements.bedStatus) {
            const isOn = bedTarget > 0;
            this.elements.bedStatus.textContent = isOn ? onText : offText;
            this.elements.bedStatus.classList.toggle('on', isOn);
            this.elements.bedStatus.classList.toggle('off', !isOn);
        }
        
        // Dynamic temperature colors (always based on Celsius for consistent thresholds)
        this.updateNozzleTempColor(nozzle);
        this.updateBedTempColor(bed);
    }
    
    // ==========================================
    // Dynamic Temperature Colors
    // ==========================================
    
    updateNozzleTempColor(temp) {
        const card = this.elements.nozzleCard;
        if (!card) return;
        
        // Remove all temp classes
        card.classList.remove('temp-cold', 'temp-warm', 'temp-hot', 'temp-danger');
        
        // Add appropriate class based on temperature
        if (temp < 50) {
            card.classList.add('temp-cold');
        } else if (temp < 150) {
            card.classList.add('temp-warm');
        } else if (temp < 250) {
            card.classList.add('temp-hot');
        } else {
            card.classList.add('temp-danger');
        }
    }
    
    updateBedTempColor(temp) {
        const card = this.elements.bedCard;
        if (!card) return;
        
        // Remove all bed temp classes
        card.classList.remove('bed-cold', 'bed-warm', 'bed-hot');
        
        // Add appropriate class based on temperature
        // Bett: kalt < 35°C, warm 35-60°C, heiß > 60°C
        if (temp < 35) {
            card.classList.add('bed-cold');
        } else if (temp < 60) {
            card.classList.add('bed-warm');
        } else {
            card.classList.add('bed-hot');
        }
    }
    
    // ==========================================
    // System Logs
    // ==========================================
    
    addSystemLog(type, message) {
        const logsContainer = this.elements.systemLogs;
        if (!logsContainer) return;
        
        const timestamp = new Date().toLocaleTimeString('de-DE');
        const entry = document.createElement('div');
        entry.className = `log-entry ${type}`;
        entry.textContent = `[${timestamp}] ${message}`;
        
        logsContainer.appendChild(entry);
        logsContainer.scrollTop = logsContainer.scrollHeight;
        
        // Keep only last 100 entries
        while (logsContainer.children.length > 100) {
            logsContainer.removeChild(logsContainer.firstChild);
        }
    }
    
    clearSystemLogs() {
        const logsContainer = this.elements.systemLogs;
        if (logsContainer) {
            logsContainer.innerHTML = '<div class="log-entry info">[System] Logs gelöscht</div>';
        }
    }
    
    // ==========================================
    // SD Card Status
    // ==========================================
    
    updateSDCardStatus(data) {
        const statusEl = this.elements.sdCardStatus;
        if (!statusEl) return;
        
        // Basis-Status von MQTT
        if (data.sdcard) {
            statusEl.classList.add('available');
            statusEl.classList.remove('unavailable');
            statusEl.innerHTML = '<i class="bi bi-sd-card-fill"></i><span>SD Karte eingelegt</span>';
        } else {
            statusEl.classList.remove('available');
            statusEl.classList.add('unavailable');
            statusEl.innerHTML = '<i class="bi bi-sd-card"></i><span>Keine SD Karte</span>';
        }
        
        // Erweiterte Infos von FTP
        const sdInfo = data.sdcard_info;
        if (sdInfo && sdInfo.available) {
            // Dateianzahl
            if (this.elements.sdFileCount) {
                this.elements.sdFileCount.textContent = sdInfo.file_count || 0;
            }
            
            // Belegter Speicher
            if (this.elements.sdUsedSize) {
                const used = sdInfo.used_size || 0;
                const total = sdInfo.total_size || 0;
                if (total > 0) {
                    this.elements.sdUsedSize.textContent = `${this.formatBytes(used)} / ${this.formatBytes(total)}`;
                } else {
                    this.elements.sdUsedSize.textContent = this.formatBytes(used);
                }
            }
            
            // Dateiliste
            if (this.elements.sdFileList && sdInfo.files) {
                this.elements.sdFileList.innerHTML = '';
                
                // Nur .3mf und .gcode Dateien anzeigen
                const printFiles = sdInfo.files.filter(f => 
                    !f.is_dir && (f.name.endsWith('.3mf') || f.name.endsWith('.gcode'))
                );
                
                printFiles.forEach(file => {
                    const item = document.createElement('div');
                    item.className = 'sd-file-item';
                    item.innerHTML = `
                        <i class="bi bi-file-earmark-code"></i>
                        <span class="sd-file-name" title="${file.name}">${file.name}</span>
                        <span class="sd-file-size">${this.formatBytes(file.size)}</span>
                    `;
                    this.elements.sdFileList.appendChild(item);
                });
                
                // Falls keine Druckdateien, aber andere Dateien
                if (printFiles.length === 0 && sdInfo.files.length > 0) {
                    const info = document.createElement('div');
                    info.className = 'sd-file-item';
                    info.innerHTML = `<span class="sd-file-name" style="color: var(--text-muted);">${sdInfo.files.length} Dateien (keine .3mf/.gcode)</span>`;
                    this.elements.sdFileList.appendChild(info);
                }
            }
        }
    }
    
    formatBytes(bytes) {
        if (!bytes || bytes === 0) return '0 B';
        const k = 1024;
        const sizes = ['B', 'KB', 'MB', 'GB'];
        const i = Math.floor(Math.log(bytes) / Math.log(k));
        return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
    }
}

// Start App
document.addEventListener('DOMContentLoaded', () => {
    window.bambuDisplay = new BambuDisplay();
});
