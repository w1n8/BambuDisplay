/**
 * Internationalization (i18n) Module
 * Handles language switching and text translations
 */

class I18n {
    constructor() {
        this.currentLanguage = 'de';
        this.translations = {};
        this.defaultLanguage = 'de';
        this.supportedLanguages = ['de', 'en'];
    }

    /**
     * Initialize the i18n system
     */
    async init() {
        // Load saved language preference
        const savedLang = localStorage.getItem('bambu_language');
        if (savedLang && this.supportedLanguages.includes(savedLang)) {
            this.currentLanguage = savedLang;
        }

        // Load the language file
        await this.loadLanguage(this.currentLanguage);
        
        // Update UI
        this.updateUI();
        
        // Set up language selector
        this.setupLanguageSelector();
        
        console.log(`[i18n] Initialized with language: ${this.currentLanguage}`);
    }

    /**
     * Load a language file
     */
    async loadLanguage(lang) {
        try {
            const response = await fetch(`./locales/${lang}.json`);
            if (!response.ok) {
                throw new Error(`Failed to load language: ${lang}`);
            }
            this.translations = await response.json();
            this.currentLanguage = lang;
            localStorage.setItem('bambu_language', lang);
            return true;
        } catch (error) {
            console.error(`[i18n] Error loading language ${lang}:`, error);
            // Fallback to default language
            if (lang !== this.defaultLanguage) {
                return this.loadLanguage(this.defaultLanguage);
            }
            return false;
        }
    }

    /**
     * Get translation by key (supports nested keys like "settings.account")
     */
    t(key, params = {}) {
        const keys = key.split('.');
        let value = this.translations;
        
        for (const k of keys) {
            if (value && typeof value === 'object' && k in value) {
                value = value[k];
            } else {
                console.warn(`[i18n] Missing translation: ${key}`);
                return key; // Return key as fallback
            }
        }
        
        // Replace parameters like {name} with actual values
        if (typeof value === 'string' && Object.keys(params).length > 0) {
            for (const [paramKey, paramValue] of Object.entries(params)) {
                value = value.replace(new RegExp(`{${paramKey}}`, 'g'), paramValue);
            }
        }
        
        return value;
    }

    /**
     * Switch language
     */
    async setLanguage(lang) {
        if (!this.supportedLanguages.includes(lang)) {
            console.error(`[i18n] Unsupported language: ${lang}`);
            return false;
        }
        
        if (lang === this.currentLanguage) {
            return true;
        }
        
        const success = await this.loadLanguage(lang);
        if (success) {
            this.updateUI();
            // Dispatch event for other components
            window.dispatchEvent(new CustomEvent('languageChanged', { detail: { language: lang } }));
        }
        return success;
    }

    /**
     * Update all UI elements with data-i18n attribute
     */
    updateUI() {
        // Update elements with data-i18n attribute (text content)
        document.querySelectorAll('[data-i18n]').forEach(element => {
            const key = element.getAttribute('data-i18n');
            const translation = this.t(key);
            element.textContent = translation;
        });

        // Update elements with data-i18n-placeholder
        document.querySelectorAll('[data-i18n-placeholder]').forEach(element => {
            const key = element.getAttribute('data-i18n-placeholder');
            element.placeholder = this.t(key);
        });

        // Update elements with data-i18n-title
        document.querySelectorAll('[data-i18n-title]').forEach(element => {
            const key = element.getAttribute('data-i18n-title');
            element.title = this.t(key);
        });

        // Update elements with data-i18n-alt (for images)
        document.querySelectorAll('[data-i18n-alt]').forEach(element => {
            const key = element.getAttribute('data-i18n-alt');
            element.alt = this.t(key);
        });

        // Update document title
        document.title = this.t('app.name');
    }

    /**
     * Setup language selector dropdown
     */
    setupLanguageSelector() {
        const selector = document.getElementById('settingLanguage');
        if (selector) {
            selector.value = this.currentLanguage;
            selector.addEventListener('change', (e) => {
                this.setLanguage(e.target.value);
            });
        }
    }

    /**
     * Get current language
     */
    getLanguage() {
        return this.currentLanguage;
    }

    /**
     * Get all supported languages
     */
    getSupportedLanguages() {
        return this.supportedLanguages;
    }

    /**
     * Get greeting based on time of day
     */
    getGreeting() {
        const hour = new Date().getHours();
        if (hour >= 5 && hour < 12) {
            return this.t('home.welcomeMorning');
        } else if (hour >= 12 && hour < 18) {
            return this.t('home.welcomeDay');
        } else if (hour >= 18 && hour < 22) {
            return this.t('home.welcomeEvening');
        } else {
            return this.t('home.welcomeNight');
        }
    }

    /**
     * Translate status code to localized string
     */
    translateStatus(status) {
        const statusMap = {
            'IDLE': 'status.idle',
            'RUNNING': 'status.running',
            'PAUSE': 'status.pause',
            'FINISH': 'status.finish',
            'FAILED': 'status.failed',
            'PREPARE': 'status.prepare',
            'OFFLINE': 'status.offline'
        };
        
        const key = statusMap[status] || 'status.unknown';
        return this.t(key);
    }

    /**
     * Format time duration
     */
    formatDuration(seconds) {
        if (!seconds || seconds < 0) return '--:--';
        
        const hours = Math.floor(seconds / 3600);
        const minutes = Math.floor((seconds % 3600) / 60);
        
        if (hours > 0) {
            return `${hours}:${minutes.toString().padStart(2, '0')}`;
        }
        return `${minutes}:${(seconds % 60).toString().padStart(2, '0')}`;
    }
}

// Create global instance
const i18n = new I18n();

// Export for use in other modules
window.i18n = i18n;
