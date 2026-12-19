// Fyers Live Data & Native Binary WebSocket Engine (HSM v1.5)
// Fully decoupled and portable module for the frontend

const FYERS_WS_URL = 'wss://socket.fyers.in/hsm/v1-5/prod';

const FYERS_COMMON_INDICES = {
    "NSE:NIFTY50-INDEX": "Nifty 50",
    "NIFTY50-INDEX": "Nifty 50",
    "NSE:NIFTY-INDEX": "Nifty 50",
    "NIFTY-INDEX": "Nifty 50",
    "NSE:NIFTYBANK-INDEX": "Nifty Bank",
    "NIFTYBANK-INDEX": "Nifty Bank",
    "NSE:BANKNIFTY-INDEX": "Nifty Bank",
    "BANKNIFTY-INDEX": "Nifty Bank",
    "NSE:FINNIFTY-INDEX": "Nifty Fin Service",
    "FINNIFTY-INDEX": "Nifty Fin Service",
    "NSE:MIDCPNIFTY-INDEX": "NIFTY MID SELECT",
    "MIDCPNIFTY-INDEX": "NIFTY MID SELECT",
    "NSE:NIFTYMID50-INDEX": "Nifty Midcap 50",
    "NIFTYMID50-INDEX": "Nifty Midcap 50",
    "NSE:NIFTYMIDCAP50-INDEX": "Nifty Midcap 50",
    "NIFTYMIDCAP50-INDEX": "Nifty Midcap 50",
    "NSE:NIFTYMIDCAP100-INDEX": "NIFTY MIDCAP 100",
    "NIFTYMIDCAP100-INDEX": "NIFTY MIDCAP 100",
    "NSE:NIFTYMIDCAP150-INDEX": "NIFTY MIDCAP 150",
    "NIFTYMIDCAP150-INDEX": "NIFTY MIDCAP 150",
    "NSE:NIFTY100-INDEX": "Nifty 100",
    "NIFTY100-INDEX": "Nifty 100",
    "NSE:NIFTY200-INDEX": "Nifty 200",
    "NIFTY200-INDEX": "Nifty 200",
    "NSE:NIFTY500-INDEX": "Nifty 500",
    "NIFTY500-INDEX": "Nifty 500",
    "NSE:NIFTYIT-INDEX": "Nifty IT",
    "NIFTYIT-INDEX": "Nifty IT",
    "NSE:NIFTYAUTO-INDEX": "Nifty Auto",
    "NIFTYAUTO-INDEX": "Nifty Auto",
    "NSE:NIFTYFMCG-INDEX": "Nifty FMCG",
    "NIFTYFMCG-INDEX": "Nifty FMCG",
    "NSE:NIFTYMETAL-INDEX": "Nifty Metal",
    "NIFTYMETAL-INDEX": "Nifty Metal",
    "NSE:NIFTYPHARMA-INDEX": "Nifty Pharma",
    "NIFTYPHARMA-INDEX": "Nifty Pharma",
    "NSE:NIFTYPSUBANK-INDEX": "Nifty PSU Bank",
    "NIFTYPSUBANK-INDEX": "Nifty PSU Bank",
    "NSE:NIFTYPVTBANK-INDEX": "Nifty Pvt Bank",
    "NIFTYPVTBANK-INDEX": "Nifty Pvt Bank",
    "NSE:NIFTYREALTY-INDEX": "Nifty Realty",
    "NIFTYREALTY-INDEX": "Nifty Realty",
    "NSE:NIFTYENERGY-INDEX": "Nifty Energy",
    "NIFTYENERGY-INDEX": "Nifty Energy",
    "NSE:NIFTYINFRA-INDEX": "Nifty Infra",
    "NIFTYINFRA-INDEX": "Nifty Infra",
    "NSE:INDIAVIX-INDEX": "India VIX",
    "INDIAVIX-INDEX": "India VIX",
    "NSE:NIFTYNEXT50-INDEX": "Nifty Next 50",
    "NIFTYNEXT50-INDEX": "Nifty Next 50",
    "NSE:NIFTYNXT50-INDEX": "Nifty Next 50",
    "NIFTYNXT50-INDEX": "Nifty Next 50",
    "BSE:SENSEX-INDEX": "SENSEX",
    "SENSEX-INDEX": "SENSEX",
    "BSE:BANKEX-INDEX": "BANKEX",
    "BANKEX-INDEX": "BANKEX"
};

const FYERS_EXCH_SEG = {
    "1010": "nse_cm",
    "1011": "nse_fo",
    "1120": "mcx_fo",
    "1210": "bse_cm",
    "1012": "cde_fo",
    "1211": "bse_fo",
    "1212": "bcs_fo",
    "1020": "nse_com"
};

const FYERS_SCRIP_FIELDS = [
    "ltp", "vol_traded_today", "last_traded_time", "exch_feed_time",
    "bid_size", "ask_size", "bid_price", "ask_price", "last_traded_qty",
    "tot_buy_qty", "tot_sell_qty", "avg_trade_price", "OI",
    "low_price", "high_price", "Yhigh", "Ylow", "lower_ckt", "upper_ckt",
    "open_price", "prev_close_price"
];

const FYERS_INDEX_FIELDS = [
    "ltp", "prev_close_price", "exch_feed_time",
    "high_price", "low_price", "open_price"
];

const FYERS_PRICE_FIELDS = new Set([
    "ltp", "bid_price", "ask_price", "avg_trade_price",
    "low_price", "high_price", "open_price", "prev_close_price"
]);

function fyersBuildAuthPacket(hsmKey, source = "WebSDK-3.0") {
    const enc = new TextEncoder();
    const hsmBytes = enc.encode(hsmKey);
    const sourceBytes = enc.encode(source);
    const payloadSize = 2 + (3 + hsmBytes.length) + (3 + 1) + (3 + 1) + (3 + sourceBytes.length);
    const buffer = new ArrayBuffer(2 + payloadSize);
    const view = new DataView(buffer);
    const u8 = new Uint8Array(buffer);
    let offset = 0;

    view.setUint16(offset, payloadSize, false); offset += 2;
    view.setUint8(offset, 1); offset += 1;
    view.setUint8(offset, 4); offset += 1;

    view.setUint8(offset, 1); offset += 1;
    view.setUint16(offset, hsmBytes.length, false); offset += 2;
    u8.set(hsmBytes, offset); offset += hsmBytes.length;

    view.setUint8(offset, 2); offset += 1;
    view.setUint16(offset, 1, false); offset += 2;
    view.setUint8(offset, 80); offset += 1;

    view.setUint8(offset, 3); offset += 1;
    view.setUint16(offset, 1, false); offset += 2;
    view.setUint8(offset, 1); offset += 1;

    view.setUint8(offset, 4); offset += 1;
    view.setUint16(offset, sourceBytes.length, false); offset += 2;
    u8.set(sourceBytes, offset); offset += sourceBytes.length;

    return buffer;
}

function fyersBuildModePacket(channel = 11, mode = 'F') {
    const payloadSize = 2 + (3 + 8) + (3 + 1);
    const buffer = new ArrayBuffer(2 + payloadSize);
    const view = new DataView(buffer);
    let offset = 0;

    view.setUint16(offset, payloadSize, false); offset += 2;
    view.setUint8(offset, 12); offset += 1;
    view.setUint8(offset, 2); offset += 1;

    view.setUint8(offset, 1); offset += 1;
    view.setUint16(offset, 8, false); offset += 2;
    view.setBigUint64(offset, 1n << BigInt(channel), false); offset += 8;

    view.setUint8(offset, 2); offset += 1;
    view.setUint16(offset, 1, false); offset += 2;
    view.setUint8(offset, mode === 'L' ? 76 : 70); offset += 1;

    return buffer;
}

function fyersBuildSubscribePacket(hsmSymbols, channel = 11) {
    const enc = new TextEncoder();
    let scripsDataLen = 2;
    const encodedSymbols = hsmSymbols.map(s => {
        const bytes = enc.encode(s);
        scripsDataLen += 1 + bytes.length;
        return bytes;
    });

    const scripsBuf = new Uint8Array(scripsDataLen);
    const sView = new DataView(scripsBuf.buffer);
    let sOff = 0;
    sView.setUint16(sOff, hsmSymbols.length, false); sOff += 2;
    for (const bytes of encodedSymbols) {
        scripsBuf[sOff++] = bytes.length;
        scripsBuf.set(bytes, sOff);
        sOff += bytes.length;
    }

    const payloadSize = 2 + (3 + scripsDataLen) + (3 + 1);
    const buffer = new ArrayBuffer(2 + payloadSize);
    const view = new DataView(buffer);
    const u8 = new Uint8Array(buffer);
    let offset = 0;

    view.setUint16(offset, payloadSize, false); offset += 2;
    view.setUint8(offset, 4); offset += 1;
    view.setUint8(offset, 2); offset += 1;

    view.setUint8(offset, 1); offset += 1;
    view.setUint16(offset, scripsDataLen, false); offset += 2;
    u8.set(scripsBuf, offset); offset += scripsDataLen;

    view.setUint8(offset, 2); offset += 1;
    view.setUint16(offset, 1, false); offset += 2;
    view.setUint8(offset, channel); offset += 1;

    return buffer;
}

function fyersBuildUnsubscribePacket(hsmSymbols, channel = 11) {
    const enc = new TextEncoder();
    let scripsDataLen = 2;
    const encodedSymbols = hsmSymbols.map(s => {
        const bytes = enc.encode(s);
        scripsDataLen += 1 + bytes.length;
        return bytes;
    });

    const scripsBuf = new Uint8Array(scripsDataLen);
    const sView = new DataView(scripsBuf.buffer);
    let sOff = 0;
    sView.setUint16(sOff, hsmSymbols.length, false); sOff += 2;
    for (const bytes of encodedSymbols) {
        scripsBuf[sOff++] = bytes.length;
        scripsBuf.set(bytes, sOff);
        sOff += bytes.length;
    }

    const payloadSize = 2 + (3 + scripsDataLen) + (3 + 1);
    const buffer = new ArrayBuffer(2 + payloadSize);
    const view = new DataView(buffer);
    const u8 = new Uint8Array(buffer);
    let offset = 0;

    view.setUint16(offset, payloadSize, false); offset += 2;
    view.setUint8(offset, 5); offset += 1;
    view.setUint8(offset, 2); offset += 1;

    view.setUint8(offset, 1); offset += 1;
    view.setUint16(offset, scripsDataLen, false); offset += 2;
    u8.set(scripsBuf, offset); offset += scripsDataLen;

    view.setUint8(offset, 2); offset += 1;
    view.setUint16(offset, 1, false); offset += 2;
    view.setUint8(offset, channel); offset += 1;

    return buffer;
}

function fyersBuildPingPacket() {
    return new Uint8Array([0x0, 0x1, 0xb]).buffer;
}

class FyersEngine {
    constructor() {
        this.token = localStorage.getItem('fyers_token') || null;
        this.appId = null; // Can be parsed from token if JWT, or we require user to input it
        this.profileName = null;
        this.fyId = null;
        this.isConnected = false;
        this._isRefreshing = false;
        this.engineLastLoaded = null;
        
        // Initialize multi-account broker management
        this.initBrokerAccounts();
        
        // Auto-refresh scheduler
        this.setupAutoRefreshScheduler();

        // Lazily preload private engine if PAT is present or cached script exists
        setTimeout(() => {
            const cfg = this.getEngineConfig();
            if (cfg && (cfg.githubPat || this.hasCachedPrivateEngine())) {
                this.loadPrivateEngine(false).catch(() => {});
            }
        }, 1500);
        
        // WebSocket state
        this.subscribers = new Map(); // symbol -> Set of callbacks
        this.reconnectAttempts = 0;
        this.maxReconnect = 5;
        this.wsUrl = 'wss://socket.fyers.in/hsm/v1-5/prod';

        // Native Fyers Binary WebSocket (HSM v1.5)
        this.ws = null;
        this.isWsConnected = false;
        this.isWsStreaming = false;
        this.wsTopics = new Map(); // topicId -> topicState
        this.symbolToHsm = new Map(); // symbol -> hsmSymbol
        this.hsmToSymbol = new Map(); // hsmSymbol -> symbol
        this.subscribedHsmSymbols = new Set();
        this.pendingHsmSubQueue = new Set();
        this._wsPingTimer = null;
        this._wsReconnectTimer = null;
        this._wsReconnectAttempts = 0;
        this._dynamicIndexMap = null;
        this.pollTimeout = null;
        
        // Fyers Rate Limiting & Quotes Cache (200 req/min quota protection)
        this._quotesCache = new Map();
        this._setQuotesCache = (k, v) => {
            if (!this._quotesCache || !k) return;
            this._quotesCache.delete(k);
            this._quotesCache.set(k, v);
            while (this._quotesCache.size > 150) {
                const oldest = this._quotesCache.keys().next().value;
                if (oldest === undefined) break;
                this._quotesCache.delete(oldest);
            }
        };
        this._lastQuotesRequestTime = 0;
        this._rateLimitBackoffUntil = 0;

        // Ensure cache db is ready
        this.dbPromise = this.initCacheDB();
    }
    
    async initCacheDB() {
        return new Promise((resolve, reject) => {
            const request = indexedDB.open('fyers_cache_db', 4);
            request.onupgradeneeded = (e) => {
                const db = e.target.result;
                if (!db.objectStoreNames.contains('history')) {
                    db.createObjectStore('history', { keyPath: 'cacheKey' });
                }
                if (!db.objectStoreNames.contains('deep_history')) {
                    db.createObjectStore('deep_history', { keyPath: 'cacheKey' });
                }
                if (!db.objectStoreNames.contains('deep_history_ranges')) {
                    db.createObjectStore('deep_history_ranges', { keyPath: 'symbol_res' });
                }
                if (!db.objectStoreNames.contains('deep_history_bars')) {
                    const store = db.createObjectStore('deep_history_bars', { keyPath: 'id' });
                    store.createIndex('symbol_res', 'symbol_res', { unique: false });
                    store.createIndex('time', 'time', { unique: false });
                }
            };
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
    }

    // ==========================================
    // MULTI-ACCOUNT BROKER TOKEN MANAGER & JWT
    // ==========================================

    parseJwt(token) {
        if (!token || typeof token !== 'string') return null;
        try {
            let clean = token.trim();
            if (clean.includes(':') && clean.split(':').length === 2 && clean.includes('.')) {
                clean = clean.split(':')[1];
            }
            const parts = clean.split('.');
            if (parts.length < 2) return null;
            let base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
            while (base64.length % 4) base64 += '=';
            const jsonStr = decodeURIComponent(Array.prototype.map.call(atob(base64), function(c) {
                return '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2);
            }).join(''));
            return JSON.parse(jsonStr);
        } catch (e) {
            try {
                return JSON.parse(atob(token.trim().split('.')[1]));
            } catch (_) {
                return null;
            }
        }
    }

    extractTokenInfo(token) {
        const payload = this.parseJwt(token);
        if (!payload) return null;
        return {
            fyId: payload.fy_id || payload.userId || payload.user_id || payload.sub || null,
            displayName: payload.display_name || payload.name || payload.fullName || null,
            appId: payload.app_id || payload.client_id || payload.aud || null,
            exp: payload.exp ? Number(payload.exp) : null,
            iat: payload.iat ? Number(payload.iat) : null,
            tokenId: payload.athash || payload.at_hash || payload.token_id || payload.tokenId || null
        };
    }

    hasWebuiHistoryAuth() {
        return (this.getAccounts() || []).some((a) => a && ((a.webuiAccessToken && !this.isWebuiExpired(a)) || (a.webuiRefreshToken && !this.isRefreshExpired(a))));
    }

    async _ensureBarHistoryHooks() {
        if (this._indusHistoryHooked || typeof window === 'undefined' || typeof window.TVLazyLoadFeature !== 'function') return;
        try {
            await (window.__tvBarCacheLoad || window.TVLazyLoadFeature('features/tv_bar_cache.js?v=20261219tvc21', { immediate: true })
                .then(() => window.TVLazyLoadFeature('features/fyers_expired_fno.js?v=20261219fef5', { immediate: true }))
                .then(() => window.TVLazyLoadFeature('features/fyers_indus_history.js?v=20261219fih21', { immediate: true })));
        } catch (_) {}
    }

    getInitials(name, fallbackId) {
        if (name && typeof name === 'string' && name.trim()) {
            const parts = name.trim().split(/\s+/).filter(Boolean);
            if (parts.length >= 2) {
                return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
            } else if (parts.length === 1) {
                return parts[0].slice(0, 2).toUpperCase();
            }
        }
        if (fallbackId && typeof fallbackId === 'string' && fallbackId.trim()) {
            return fallbackId.trim().slice(0, 2).toUpperCase();
        }
        return 'FY';
    }

    formatExpiry(timestampSec) {
        if (!timestampSec) return 'Unknown';
        const date = new Date(timestampSec * 1000);
        const now = Date.now();
        const diffMs = (timestampSec * 1000) - now;
        const isExpired = diffMs <= 0;
        
        const formatted = date.toLocaleDateString('en-GB', {
            day: '2-digit',
            month: 'short',
            year: 'numeric'
        }) + ', ' + date.toLocaleTimeString('en-US', {
            hour: '2-digit',
            minute: '2-digit',
            hour12: true
        });
        
        let relative = '';
        const absDiffSec = Math.floor(Math.abs(diffMs) / 1000);
        if (isExpired) {
            if (absDiffSec < 3600) relative = `${Math.floor(absDiffSec / 60)}m ago`;
            else if (absDiffSec < 86400) relative = `${Math.floor(absDiffSec / 3600)}h ago`;
            else relative = `${Math.floor(absDiffSec / 86400)}d ago`;
            return `${formatted} (Expired ${relative})`;
        } else {
            if (absDiffSec < 3600) relative = `in ${Math.floor(absDiffSec / 60)}m`;
            else if (absDiffSec < 86400) relative = `in ${Math.floor(absDiffSec / 3600)}h`;
            else relative = `in ${Math.floor(absDiffSec / 86400)}d`;
            return `${formatted} (${relative})`;
        }
    }

    isAccountExpired(account) {
        if (!account) return true;
        if (!account.apiAccessToken) {
            // If no API token exists, check WebUI access token if present
            if (account.webuiAccessToken) return this.isWebuiExpired(account);
            return true;
        }
        if (!account.apiExpiresAt) return false;
        return account.apiExpiresAt <= Math.floor(Date.now() / 1000);
    }

    isRefreshExpired(account) {
        if (!account) return true;
        if (!account.refreshExpiresAt) return false;
        return account.refreshExpiresAt <= Math.floor(Date.now() / 1000);
    }

    isWebuiExpired(account) {
        if (!account) return true;
        if (!account.webuiExpiresAt) return false;
        const expSec = Number(account.webuiExpiresAt) > 1e12 ? Math.floor(Number(account.webuiExpiresAt) / 1000) : Number(account.webuiExpiresAt);
        return expSec <= Math.floor(Date.now() / 1000);
    }

    getAccounts() {
        try {
            const raw = localStorage.getItem('tv_broker_accounts');
            if (raw) {
                const list = JSON.parse(raw);
                if (Array.isArray(list)) return list;
            }
        } catch (_) {}
        return [];
    }

    saveAccounts(accounts) {
        localStorage.setItem('tv_broker_accounts', JSON.stringify(accounts || []));
    }

    _getTabPinnedAccountId() {
        try {
            const urlAcc = (typeof window !== 'undefined')
                ? new URLSearchParams(window.location.search || '').get('account_id')
                : null;
            if (urlAcc && String(urlAcc).trim()) {
                const trimId = String(urlAcc).trim();
                const accs = this.getAccounts();
                const hit = accs.find(a => a && (String(a.id) === trimId || (a.fyId && String(a.fyId).toUpperCase() === trimId.toUpperCase())));
                if (hit) {
                    if (typeof sessionStorage !== 'undefined') sessionStorage.setItem('tv_tab_active_fyers_account_id', String(hit.id));
                    return hit.id;
                }
            }
            if (typeof sessionStorage !== 'undefined') {
                const sessAcc = sessionStorage.getItem('tv_tab_active_fyers_account_id');
                if (sessAcc && String(sessAcc).trim()) return String(sessAcc).trim();
            }
        } catch (_) {}
        return null;
    }

    _setTabPinnedAccountId(accountId) {
        if (!accountId) return;
        try {
            if (typeof sessionStorage !== 'undefined') {
                sessionStorage.setItem('tv_tab_active_fyers_account_id', String(accountId));
            }
        } catch (_) {}
        try {
            if (typeof window !== 'undefined' && typeof window.__tvUpdateUrlParams === 'function') {
                window.__tvUpdateUrlParams();
            }
        } catch (_) {}
    }

    getUrlAccountKey(account = null) {
        const acc = account || this.getActiveAccount();
        if (!acc) return null;
        const fy = String(acc.fyId || acc.fy_id || (acc.profile && (acc.profile.fy_id || acc.profile.fyId)) || '').trim();
        if (!fy) return String(acc.id || '');
        const accs = this.getAccounts();
        const sameFyCount = accs.filter(a => a && String(a.fyId || a.fy_id || (a.profile && (a.profile.fy_id || a.profile.fyId)) || '').trim().toUpperCase() === fy.toUpperCase()).length;
        return sameFyCount > 1 ? String(acc.id || fy) : fy;
    }

    getActiveAccountId() {
        const accounts = this.getAccounts();
        const pinnedId = this._getTabPinnedAccountId();
        if (pinnedId && accounts.some(a => a && String(a.id) === String(pinnedId))) {
            return pinnedId;
        }
        return localStorage.getItem('tv_active_broker_id') || null;
    }

    getActiveAccount() {
        const accounts = this.getAccounts();
        if (accounts.length === 0) return null;
        const activeId = this.getActiveAccountId();
        if (activeId) {
            const found = accounts.find(a => a.id === activeId);
            if (found) return found;
        }
        return accounts[0];
    }

    async getDecryptedAccount(account) {
        if (!account) return null;
        const copy = { ...account };
        if (copy.apiAccessToken && copy.apiAccessToken.startsWith('enc:v1:')) {
            copy.apiAccessToken = await this.decryptSensitive(copy.apiAccessToken);
        }
        if (copy.webuiRefreshToken && copy.webuiRefreshToken.startsWith('enc:v1:')) {
            copy.webuiRefreshToken = await this.decryptSensitive(copy.webuiRefreshToken);
        }
        if (copy.webuiAccessToken && copy.webuiAccessToken.startsWith('enc:v1:')) {
            copy.webuiAccessToken = await this.decryptSensitive(copy.webuiAccessToken);
        }
        if (copy.pin && copy.pin.startsWith('enc:v1:')) {
            copy.pin = await this.decryptSensitive(copy.pin);
        }
        if (copy.secretKey && copy.secretKey.startsWith('enc:v1:')) {
            copy.secretKey = await this.decryptSensitive(copy.secretKey);
        }
        return copy;
    }

    async setActiveAccount(accountId, opts = {}) {
        const accounts = this.getAccounts();
        const acc = accounts.find(a => a.id === accountId);
        if (!acc) return false;
        
        this._setTabPinnedAccountId(accountId);
        if (!opts || !opts.tabOnly) {
            localStorage.setItem('tv_active_broker_id', accountId);
        }
        
        // Decrypt API Access Token for in-memory session
        let rawApi = acc.apiAccessToken || '';
        if (rawApi && rawApi.startsWith('enc:v1:')) {
            rawApi = await this.decryptSensitive(rawApi);
        }
        
        const authHeader = (rawApi && rawApi.includes(':'))
            ? rawApi
            : (acc.appId && rawApi ? `${acc.appId}:${rawApi}` : rawApi);
            
        this.token = authHeader || null;
        this.appId = acc.appId || null;
        this.profileName = acc.displayName || 'Fyers User';
        this.fyId = acc.fyId || null;
        const hasValidApi = Boolean(rawApi) && !this.isAccountExpired(acc);
        const hasValidWebui = Boolean(acc.webuiAccessToken) && !this.isWebuiExpired(acc);
        this.isConnected = hasValidApi || hasValidWebui;
        
        // Store encrypted token in localStorage for legacy compatibility
        try {
            if (authHeader && authHeader.trim()) {
                const enc = await this.encryptSensitive(authHeader);
                localStorage.setItem('fyers_token', enc);
            }
        } catch (_) {}
        
        window.dispatchEvent(new CustomEvent('fyers_connection_status', { 
            detail: { connected: this.isConnected, name: this.profileName, account: acc }
        }));
        return true;
    }

    initBrokerAccounts() {
        const accounts = this.getAccounts();

        // Deduplicate any pre-existing duplicate accounts with same (fyId, appId)
        if (accounts.length > 1) {
            const seen = new Map();
            const deduplicated = [];
            let hadDuplicates = false;
            
            for (const acc of accounts) {
                const key = `${(acc.fyId || '').trim().toUpperCase()}|${(acc.appId || '').trim().toUpperCase()}`;
                if (!seen.has(key)) {
                    seen.set(key, acc);
                    deduplicated.push(acc);
                } else {
                    hadDuplicates = true;
                    // Merge any non-empty tokens from duplicate into the retained account
                    const prev = seen.get(key);
                    if (!prev.webuiRefreshToken && acc.webuiRefreshToken) prev.webuiRefreshToken = acc.webuiRefreshToken;
                    if (!prev.webuiAccessToken && acc.webuiAccessToken) prev.webuiAccessToken = acc.webuiAccessToken;
                    if (!prev.apiAccessToken && acc.apiAccessToken) prev.apiAccessToken = acc.apiAccessToken;
                    if (!prev.pin && acc.pin) prev.pin = acc.pin;
                    if (!prev.secretKey && acc.secretKey) prev.secretKey = acc.secretKey;
                    if (acc.updatedAt && (!prev.updatedAt || acc.updatedAt > prev.updatedAt)) {
                        prev.updatedAt = acc.updatedAt;
                    }
                }
            }
            if (hadDuplicates) {
                console.log("[FyersEngine] Cleaned up duplicate accounts with identical (fy_id, app_id).");
                this.saveAccounts(deduplicated);
            }
        }

        // Auto-migrate legacy token if accounts list is currently empty
        if (accounts.length === 0) {
            const legacyToken = localStorage.getItem('fyers_token');
            if (legacyToken) {
                const info = this.extractTokenInfo(legacyToken);
                if (info && info.fyId) {
                    let inferredAppId = info.appId || 'FYERS-APP';
                    if (legacyToken.includes(':') && legacyToken.split(':').length === 2) {
                        inferredAppId = legacyToken.split(':')[0];
                    }
                    const migrated = {
                        id: 'acc_' + Date.now(),
                        broker: 'fyers',
                        appId: inferredAppId,
                        fyId: info.fyId,
                        displayName: info.displayName || info.fyId,
                        initials: this.getInitials(info.displayName, info.fyId),
                        apiAccessToken: legacyToken.includes(':') ? legacyToken.split(':')[1] : legacyToken,
                        webuiRefreshToken: '',
                        webuiAccessToken: '',
                        apiExpiresAt: info.exp,
                        refreshExpiresAt: null,
                        webuiExpiresAt: null,
                        createdAt: Date.now(),
                        updatedAt: Date.now()
                    };
                    this.saveAccounts([migrated]);
                    localStorage.setItem('tv_active_broker_id', migrated.id);
                }
            }
        }
        
        // Auto-encrypt unencrypted credentials & sync active session
        this.autoEncryptAccounts().then(() => {
            const active = this.getActiveAccount();
            if (active) {
                const hasUrlPin = Boolean(this._getTabPinnedAccountId());
                return this.setActiveAccount(active.id, { tabOnly: hasUrlPin });
            }
        }).catch(() => {});
        
        // Synchronous fallback session sync (if already plaintext or immediate)
        const active = this.getActiveAccount();
        if (active) {
            this.appId = active.appId;
            this.profileName = active.displayName;
            this.fyId = active.fyId;
            this.isConnected = !this.isAccountExpired(active);
            if (active.apiAccessToken && !active.apiAccessToken.startsWith('enc:v1:')) {
                const authHeader = (active.apiAccessToken.includes(':'))
                    ? active.apiAccessToken
                    : (active.appId ? `${active.appId}:${active.apiAccessToken}` : active.apiAccessToken);
                this.token = authHeader;
            }
        }
    }

    async autoEncryptAccounts() {
        const accounts = this.getAccounts();
        let changed = false;
        for (const acc of accounts) {
            // 1. API Access Token
            if (acc.apiAccessToken && typeof acc.apiAccessToken === 'string' && !acc.apiAccessToken.startsWith('enc:v1:') && acc.apiAccessToken.trim() !== '') {
                if (!acc.apiExpiresAt) {
                    const info = this.extractTokenInfo(acc.apiAccessToken);
                    if (info && info.exp) acc.apiExpiresAt = info.exp;
                }
                acc.apiAccessToken = await this.encryptSensitive(acc.apiAccessToken);
                changed = true;
            }

            // 2. WebUI Refresh Token
            if (acc.webuiRefreshToken && typeof acc.webuiRefreshToken === 'string' && !acc.webuiRefreshToken.startsWith('enc:v1:') && acc.webuiRefreshToken.trim() !== '') {
                if (!acc.refreshExpiresAt) {
                    const info = this.extractTokenInfo(acc.webuiRefreshToken);
                    if (info && info.exp) acc.refreshExpiresAt = info.exp;
                }
                acc.webuiRefreshToken = await this.encryptSensitive(acc.webuiRefreshToken);
                changed = true;
            }

            // 3. WebUI Access Token
            if (acc.webuiAccessToken && typeof acc.webuiAccessToken === 'string' && !acc.webuiAccessToken.startsWith('enc:v1:') && acc.webuiAccessToken.trim() !== '') {
                if (!acc.webuiExpiresAt) {
                    const info = this.extractTokenInfo(acc.webuiAccessToken);
                    if (info && info.exp) acc.webuiExpiresAt = info.exp;
                }
                acc.webuiAccessToken = await this.encryptSensitive(acc.webuiAccessToken);
                changed = true;
            }

            // If webuiExpiresAt missing but token already encrypted, decrypt once to extract expiry
            if (!acc.webuiExpiresAt && acc.webuiAccessToken && acc.webuiAccessToken.startsWith('enc:v1:')) {
                try {
                    const dec = await this.decryptSensitive(acc.webuiAccessToken);
                    if (dec) {
                        const info = this.extractTokenInfo(dec);
                        if (info && info.exp) {
                            acc.webuiExpiresAt = info.exp;
                            changed = true;
                        }
                    }
                } catch (_) {}
            }

            // 4. PIN
            if (acc.pin && typeof acc.pin === 'string' && !acc.pin.startsWith('enc:v1:') && acc.pin.trim() !== '') {
                acc.pin = await this.encryptSensitive(acc.pin);
                changed = true;
            }

            // 5. Secret Key
            if (acc.secretKey && typeof acc.secretKey === 'string' && !acc.secretKey.startsWith('enc:v1:') && acc.secretKey.trim() !== '') {
                acc.secretKey = await this.encryptSensitive(acc.secretKey);
                changed = true;
            }
        }

        if (changed) {
            this.saveAccounts(accounts);
            window.dispatchEvent(new CustomEvent('fyers_accounts_migrated', { detail: { accounts } }));
        }

        // Also ensure standalone fyers_token in localStorage is encrypted
        const legacyToken = localStorage.getItem('fyers_token');
        if (legacyToken && !legacyToken.startsWith('enc:v1:')) {
            try {
                const enc = await this.encryptSensitive(legacyToken);
                localStorage.setItem('fyers_token', enc);
            } catch (_) {}
        }
    }

    validateTokens({ 
        appId, 
        apiAccessToken, 
        webuiRefreshToken, 
        webuiAccessToken, 
        pin = '', 
        secretKey = '', 
        redirectUri = '', 
        isReplace = false, 
        existingAccount = null 
    }) {
        const cleanAppId = (appId || '').trim();
        const hasApi = Boolean(apiAccessToken && apiAccessToken.trim());
        const hasRefresh = Boolean(webuiRefreshToken && webuiRefreshToken.trim());
        const hasWebui = Boolean(webuiAccessToken && webuiAccessToken.trim());
        const hasPin = Boolean(pin && pin.trim());
        const hasSecret = Boolean(secretKey && secretKey.trim());
        const hasRedirect = Boolean(redirectUri && redirectUri.trim() && (!existingAccount || existingAccount.redirectUri !== redirectUri.trim()));
        
        if (!isReplace) {
            if (!hasApi && !hasRefresh && !hasWebui) {
                return { valid: false, error: "At least one token is required (API Access Token, WebUI Refresh Token, or WebUI Access Token)." };
            }
        } else {
            const hasAnyChange = hasApi || hasRefresh || hasWebui || hasPin || hasSecret || hasRedirect || (appId !== undefined && existingAccount && (existingAccount.appId || '') !== cleanAppId);
            if (!hasAnyChange) {
                return { valid: false, error: "No changes entered to replace.", noChanges: true };
            }
        }
        
        const infoApi = hasApi ? this.extractTokenInfo(apiAccessToken) : (existingAccount && existingAccount.apiAccessToken ? { fyId: existingAccount.fyId, displayName: existingAccount.displayName, exp: existingAccount.apiExpiresAt } : null);
        const infoRefresh = hasRefresh ? this.extractTokenInfo(webuiRefreshToken) : (existingAccount && existingAccount.webuiRefreshToken ? { fyId: existingAccount.fyId, displayName: existingAccount.displayName, exp: existingAccount.refreshExpiresAt } : null);
        const infoWebui = hasWebui ? this.extractTokenInfo(webuiAccessToken) : (existingAccount && existingAccount.webuiAccessToken ? { fyId: existingAccount.fyId, exp: existingAccount.webuiExpiresAt } : null);
        
        if (hasApi && !infoApi) return { valid: false, error: "API Access Token is not a valid JWT format." };
        if (hasRefresh && !infoRefresh) return { valid: false, error: "WebUI Refresh Token is not a valid JWT format." };
        if (hasWebui && !infoWebui) return { valid: false, error: "WebUI Access Token is not a valid JWT format." };
        
        if (hasApi && !infoApi.fyId) return { valid: false, error: "API Access Token missing User ID ('fy_id')." };
        if (hasRefresh && !infoRefresh.fyId) return { valid: false, error: "WebUI Refresh Token missing User ID ('fy_id')." };
        if (hasWebui && !infoWebui.fyId) return { valid: false, error: "WebUI Access Token missing User ID ('fy_id')." };
        
        // Cross-token validation
        const targetFyId = (infoRefresh && infoRefresh.fyId) || (infoWebui && infoWebui.fyId) || (infoApi && infoApi.fyId) || (existingAccount && existingAccount.fyId);
        
        if (infoApi && infoRefresh && infoApi.fyId && infoRefresh.fyId && infoApi.fyId !== infoRefresh.fyId) {
            return {
                valid: false,
                error: `Cross-token validation failed: API Access Token belongs to User ID "${infoApi.fyId}", but WebUI Refresh Token belongs to "${infoRefresh.fyId}". All tokens must belong to the same user.`
            };
        }
        
        if (infoWebui && targetFyId && infoWebui.fyId !== targetFyId) {
            return {
                valid: false,
                error: `Cross-token validation failed: WebUI Access Token belongs to User ID "${infoWebui.fyId}", which does not match User ID "${targetFyId}".`
            };
        }
        
        if (existingAccount && targetFyId && existingAccount.fyId && targetFyId !== existingAccount.fyId) {
            return {
                valid: false,
                error: `Cross-token validation failed: Provided tokens belong to User ID "${targetFyId}", but this account is registered to "${existingAccount.fyId}". Replacement tokens must belong to the same user.`
            };
        }

        // Duplicate Check: Disallow adding or updating an account with the exact same (fyId, appId) combination as another existing account
        if (targetFyId) {
            const accounts = this.getAccounts();
            const duplicateAccount = accounts.find(a => {
                if (existingAccount && a.id === existingAccount.id) return false;
                const sameFy = (a.fyId || '').trim().toUpperCase() === targetFyId.trim().toUpperCase();
                const sameApp = (a.appId || '').trim().toUpperCase() === cleanAppId.toUpperCase();
                return sameFy && sameApp;
            });
            
            if (duplicateAccount) {
                const label = cleanAppId 
                    ? `User ID "${targetFyId}" and App ID "${cleanAppId}"` 
                    : `User ID "${targetFyId}" (WebUI Session)`;
                return {
                    valid: false,
                    isDuplicate: true,
                    duplicateAccount,
                    error: `An account for ${label} already exists ("${duplicateAccount.displayName || targetFyId}"). Duplicate accounts with the same User ID and App ID combination are not allowed.`
                };
            }
        }
        
        const displayName = (infoRefresh && infoRefresh.displayName) || (infoApi && infoApi.displayName) || (existingAccount && existingAccount.displayName) || targetFyId || "Fyers User";
        const initials = this.getInitials(displayName, targetFyId);
        
        return {
            valid: true,
            fyId: targetFyId,
            displayName: displayName,
            initials: initials,
            apiExpiresAt: (infoApi && infoApi.exp) || null,
            refreshExpiresAt: (infoRefresh && infoRefresh.exp) || null,
            webuiExpiresAt: (infoWebui && infoWebui.exp) || null
        };
    }

    // ==========================================
    // HARDWARE-GRADE CLIENT-SIDE AES-256 GCM ENCRYPTION
    // ==========================================

    async getCryptoKey() {
        if (this._cachedCryptoKey) return this._cachedCryptoKey;

        let salt = localStorage.getItem('tv_broker_crypto_salt');
        if (!salt) {
            const randomBytes = new Uint8Array(16);
            if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
                crypto.getRandomValues(randomBytes);
            } else if (typeof window !== 'undefined' && window.crypto && window.crypto.getRandomValues) {
                window.crypto.getRandomValues(randomBytes);
            } else if (typeof require === 'function') {
                require('crypto').randomFillSync(randomBytes);
            }
            salt = Array.from(randomBytes).map(b => b.toString(16).padStart(2, '0')).join('');
            localStorage.setItem('tv_broker_crypto_salt', salt);
        }

        const subtle = (typeof crypto !== 'undefined' && crypto.subtle)
            ? crypto.subtle
            : (typeof window !== 'undefined' && window.crypto && window.crypto.subtle
                ? window.crypto.subtle
                : (typeof require === 'function' ? require('crypto').webcrypto?.subtle : null));

        if (!subtle) {
            throw new Error("Web Crypto API is not available on this platform.");
        }

        const enc = new TextEncoder();
        const baseSeed = `fyers_secure_vault_${typeof window !== 'undefined' && window.location ? window.location.origin : 'tradingview'}_${salt}`;
        const keyMaterial = await subtle.importKey(
            "raw",
            enc.encode(baseSeed),
            { name: "PBKDF2" },
            false,
            ["deriveKey"]
        );

        this._cachedCryptoKey = await subtle.deriveKey(
            {
                name: "PBKDF2",
                salt: enc.encode("fyers_credential_salt_v1"),
                iterations: 100000,
                hash: "SHA-256"
            },
            keyMaterial,
            { name: "AES-GCM", length: 256 },
            false,
            ["encrypt", "decrypt"]
        );

        return this._cachedCryptoKey;
    }

    async encryptSensitive(plaintext) {
        if (!plaintext || typeof plaintext !== 'string' || !plaintext.trim()) return '';
        const clean = plaintext.trim();
        if (clean.startsWith('enc:v1:')) return clean; // already encrypted

        const key = await this.getCryptoKey();
        const subtle = (typeof crypto !== 'undefined' && crypto.subtle)
            ? crypto.subtle
            : (typeof window !== 'undefined' && window.crypto ? window.crypto.subtle : null);

        const iv = new Uint8Array(12);
        if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
            crypto.getRandomValues(iv);
        } else if (typeof window !== 'undefined' && window.crypto && window.crypto.getRandomValues) {
            window.crypto.getRandomValues(iv);
        } else if (typeof require === 'function') {
            require('crypto').randomFillSync(iv);
        }

        const enc = new TextEncoder();
        const encrypted = await subtle.encrypt(
            { name: "AES-GCM", iv },
            key,
            enc.encode(clean)
        );

        let ivBinary = '';
        for (let i = 0; i < iv.length; i++) ivBinary += String.fromCharCode(iv[i]);
        const b64Iv = btoa(ivBinary);

        const cipherBytes = new Uint8Array(encrypted);
        let cipherBinary = '';
        for (let i = 0; i < cipherBytes.length; i++) cipherBinary += String.fromCharCode(cipherBytes[i]);
        const b64Cipher = btoa(cipherBinary);

        return `enc:v1:${b64Iv}:${b64Cipher}`;
    }

    async decryptSensitive(ciphertext) {
        if (!ciphertext || typeof ciphertext !== 'string' || !ciphertext.trim()) return '';
        const clean = ciphertext.trim();
        if (!clean.startsWith('enc:v1:')) return clean; // legacy plaintext fallback

        try {
            const parts = clean.split(':');
            if (parts.length < 4) return clean;
            const b64Iv = parts[2];
            const b64Cipher = parts[3];

            const ivStr = atob(b64Iv);
            const iv = new Uint8Array(ivStr.length);
            for (let i = 0; i < ivStr.length; i++) iv[i] = ivStr.charCodeAt(i);

            const cipherStr = atob(b64Cipher);
            const cipherBytes = new Uint8Array(cipherStr.length);
            for (let i = 0; i < cipherStr.length; i++) cipherBytes[i] = cipherStr.charCodeAt(i);

            const key = await this.getCryptoKey();
            const subtle = (typeof crypto !== 'undefined' && crypto.subtle)
                ? crypto.subtle
                : (typeof window !== 'undefined' && window.crypto ? window.crypto.subtle : null);

            const decrypted = await subtle.decrypt(
                { name: "AES-GCM", iv },
                key,
                cipherBytes.buffer
            );

            return new TextDecoder().decode(decrypted);
        } catch (e) {
            console.error("[FyersEngine] Decryption failed:", e);
            return '';
        }
    }

    async saveAccount({ appId, apiAccessToken, webuiRefreshToken, webuiAccessToken, pin = null, secretKey = null, redirectUri = null, id = null }) {
        const accounts = this.getAccounts();
        const isReplace = Boolean(id);
        const existing = isReplace ? accounts.find(a => a.id === id) : null;
        
        const check = this.validateTokens({
            appId,
            apiAccessToken,
            webuiRefreshToken,
            webuiAccessToken,
            pin: pin || '',
            secretKey: secretKey || '',
            redirectUri: redirectUri || '',
            isReplace,
            existingAccount: existing
        });
        
        if (!check.valid) {
            if (check.noChanges && existing) {
                return { success: true, account: existing, noChanges: true };
            }
            return { success: false, error: check.error };
        }
        
        let accountObj = null;
        if (isReplace && existing) {
            accountObj = existing;
            if (appId !== undefined && appId !== null) {
                accountObj.appId = (appId || '').trim();
            }
            accountObj.fyId = check.fyId;
            accountObj.displayName = check.displayName;
            accountObj.initials = check.initials;
            if (apiAccessToken && apiAccessToken.trim()) {
                let cleanApi = apiAccessToken.trim();
                if (cleanApi.includes(':') && cleanApi.split(':').length === 2 && cleanApi.includes('.')) {
                    cleanApi = cleanApi.split(':')[1];
                }
                accountObj.apiAccessToken = await this.encryptSensitive(cleanApi);
                accountObj.apiExpiresAt = check.apiExpiresAt;
            }
            if (webuiRefreshToken && webuiRefreshToken.trim()) {
                accountObj.webuiRefreshToken = await this.encryptSensitive(webuiRefreshToken.trim());
                accountObj.refreshExpiresAt = check.refreshExpiresAt;
            }
            if (webuiAccessToken && webuiAccessToken.trim()) {
                accountObj.webuiAccessToken = await this.encryptSensitive(webuiAccessToken.trim());
                accountObj.webuiExpiresAt = check.webuiExpiresAt;
            }
            if (pin !== null && pin !== undefined && pin.trim() !== '') {
                accountObj.pin = await this.encryptSensitive(pin.trim());
            }
            if (secretKey !== null && secretKey !== undefined && secretKey.trim() !== '') {
                accountObj.secretKey = await this.encryptSensitive(secretKey.trim());
            }
            if (redirectUri !== null && redirectUri !== undefined && redirectUri.trim() !== '') {
                accountObj.redirectUri = redirectUri.trim();
            }
            accountObj.updatedAt = Date.now();
        } else {
            let cleanApi = (apiAccessToken || '').trim();
            if (cleanApi.includes(':') && cleanApi.split(':').length === 2 && cleanApi.includes('.')) {
                cleanApi = cleanApi.split(':')[1];
            }
            const encApi = cleanApi ? await this.encryptSensitive(cleanApi) : '';
            const encRefresh = webuiRefreshToken ? await this.encryptSensitive(webuiRefreshToken.trim()) : '';
            const encWebui = webuiAccessToken ? await this.encryptSensitive(webuiAccessToken.trim()) : '';
            const encPin = pin ? await this.encryptSensitive(pin.trim()) : '';
            const encSecret = secretKey ? await this.encryptSensitive(secretKey.trim()) : '';
            accountObj = {
                id: 'acc_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6),
                broker: 'fyers',
                appId: (appId || '').trim(),
                fyId: check.fyId,
                displayName: check.displayName,
                initials: check.initials,
                apiAccessToken: encApi,
                webuiRefreshToken: encRefresh,
                webuiAccessToken: encWebui,
                pin: encPin,
                secretKey: encSecret,
                redirectUri: (redirectUri || 'https://trade.fyers.in/api-login/redirect-uri/index.html').trim(),
                apiExpiresAt: check.apiExpiresAt,
                refreshExpiresAt: check.refreshExpiresAt,
                webuiExpiresAt: check.webuiExpiresAt,
                createdAt: Date.now(),
                updatedAt: Date.now()
            };
            accounts.push(accountObj);
        }
        
        this.saveAccounts(accounts);
        
        // If it is the active account or the first account, activate it
        const currentActiveId = this.getActiveAccountId();
        if (!currentActiveId || currentActiveId === accountObj.id || accounts.length === 1) {
            await this.setActiveAccount(accountObj.id);
        } else {
            window.dispatchEvent(new CustomEvent('fyers_connection_status', { 
                detail: { connected: this.isConnected, name: this.profileName, account: this.getActiveAccount() }
            }));
        }
        
        return { success: true, account: accountObj };
    }

    deleteAccount(accountId) {
        let accounts = this.getAccounts();
        const deletedAcc = accounts.find(a => a.id === accountId) || null;
        if (deletedAcc && window.TVAccountArchiveDB && typeof window.TVAccountArchiveDB.archiveAccount === 'function') {
            const fyKey = String(deletedAcc.fyId || deletedAcc.fy_id || deletedAcc.id || '').trim().toUpperCase();
            const fs = window.FyersAccountStream && window.FyersAccountStream.state;
            const matchesLive = Boolean(fs && String(fs.fyId || fs.accountId || '').toUpperCase() === fyKey);
            const recPayload = matchesLive ? {
                history: fs.historyTrades || [],
                historyOrders: fs.historyOrders || [],
                ledger: fs.historyLedger || [],
                realisedPnl: fs.historyRealisedPnl || [],
                chargesBreakdown: fs.historyCharges || null,
                syncManifest: (window.FyersAccountStream._historySyncMeta && window.FyersAccountStream._historySyncMeta.syncManifest) || {},
                profile: fs.profile || null,
                funds: fs.funds || null
            } : null;
            window.TVAccountArchiveDB.archiveAccount('fyers', {
                accountId: deletedAcc.id || fyKey,
                canonId: fyKey,
                fyId: fyKey,
                label: deletedAcc.displayName || deletedAcc.name || fyKey,
                currency: 'INR',
                currencySym: '₹',
                summary: (matchesLive && fs.reportsSummary) ? { netPnl: Number(fs.reportsSummary.net || 0) } : {}
            }, recPayload).catch(() => {});
        }
        const remaining = accounts.filter(a => a.id !== accountId);
        this.saveAccounts(remaining);
        
        const activeId = this.getActiveAccountId();
        if (typeof sessionStorage !== 'undefined' && sessionStorage.getItem('tv_tab_active_fyers_account_id') === accountId) {
            try { sessionStorage.removeItem('tv_tab_active_fyers_account_id'); } catch (_) {}
        }
        if (activeId === accountId) {
            if (remaining.length > 0) {
                this.setActiveAccount(remaining[0].id);
            } else {
                localStorage.removeItem('tv_active_broker_id');
                localStorage.removeItem('fyers_token');
                this.token = null;
                this.appId = null;
                this.profileName = null;
                this.fyId = null;
                this.isConnected = false;
                window.dispatchEvent(new CustomEvent('fyers_connection_status', { detail: { connected: false }}));
            }
        } else {
            window.dispatchEvent(new CustomEvent('fyers_connection_status', { 
                detail: { connected: this.isConnected, name: this.profileName, account: this.getActiveAccount() }
            }));
        }
        return { success: true };
    }

    markActiveAccountExpired(reason) {
        this.isConnected = false;
        window.dispatchEvent(new CustomEvent('fyers_connection_status', { 
            detail: { connected: false, error: reason || 'Token Expired', account: this.getActiveAccount() }
        }));
    }

    setToken(token) {
        this.token = token;
        localStorage.setItem('fyers_token', token);
        const info = this.extractTokenInfo(token);
        if (info && info.fyId) {
            const accounts = this.getAccounts();
            const existing = accounts.find(a => a.fyId === info.fyId);
            if (existing) {
                existing.apiAccessToken = token.includes(':') ? token.split(':')[1] : token;
                existing.apiExpiresAt = info.exp;
                this.saveAccounts(accounts);
            }
        }
    }

    // ==========================================
    // CLOSED-SOURCE PRIVATE ENGINE & AUTO-REFRESH
    // ==========================================

    getEngineConfig() {
        try {
            const raw = localStorage.getItem('tv_broker_engine_config');
            if (raw) {
                const parsed = JSON.parse(raw);
                return {
                    repo: parsed.repo || 'bunqi8/broker-private',
                    filePath: parsed.filePath || 'fyers_auth.js',
                    githubPat: parsed.githubPat || '',
                    autoRefresh: parsed.autoRefresh !== false,
                    leadTimeMinutes: Number(parsed.leadTimeMinutes) || 10
                };
            }
        } catch (_) {}
        return {
            repo: 'bunqi8/broker-private',
            filePath: 'fyers_auth.js',
            githubPat: '',
            autoRefresh: true,
            leadTimeMinutes: 10
        };
    }

    saveEngineConfig({ repo, filePath, githubPat, autoRefresh, leadTimeMinutes }) {
        const current = this.getEngineConfig();
        const updated = {
            repo: (repo !== undefined && repo !== null && repo.trim()) ? repo.trim() : current.repo,
            filePath: (filePath !== undefined && filePath !== null && filePath.trim()) ? filePath.trim() : current.filePath,
            // Strict write-only: if user leaves PAT blank, preserve existing saved PAT
            githubPat: (githubPat !== undefined && githubPat !== null && githubPat.trim() !== '') 
                ? githubPat.trim() 
                : current.githubPat,
            autoRefresh: autoRefresh !== undefined ? Boolean(autoRefresh) : current.autoRefresh,
            leadTimeMinutes: (leadTimeMinutes !== undefined && !isNaN(leadTimeMinutes)) 
                ? Math.max(1, Number(leadTimeMinutes)) 
                : current.leadTimeMinutes
        };
        localStorage.setItem('tv_broker_engine_config', JSON.stringify(updated));
        return updated;
    }

    parseRepo(repoStr) {
        if (!repoStr) return { owner: 'bunqi8', repo: 'broker-private' };
        let clean = repoStr.replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').trim();
        clean = clean.replace(/^\/+|\/+$/g, '');
        const parts = clean.split('/');
        if (parts.length >= 2) {
            return { owner: parts[0], repo: parts[1] };
        }
        return { owner: 'bunqi8', repo: parts[0] || 'broker-private' };
    }

    isPrivateEngineReady() {
        if (window.FyersPrivateEngine && typeof window.FyersPrivateEngine.createE2EESession === 'function') {
            return true;
        }
        const cfg = this.getEngineConfig();
        const hasPat = Boolean(cfg && cfg.githubPat && cfg.githubPat.trim().length > 10);

        if (this.hasCachedPrivateEngine()) {
            const meta = this.getCachedEngineMeta();
            if (meta && meta.version && meta.version >= '1.4.5') {
                return true;
            }
            if (hasPat) {
                return true;
            }
            return false;
        }

        return hasPat;
    }

    hasCachedPrivateEngine() {
        if (window.FyersPrivateEngine && typeof window.FyersPrivateEngine.refreshToken === 'function') {
            return true;
        }
        try {
            const cfg = this.getEngineConfig();
            const { owner, repo } = this.parseRepo(cfg.repo);
            const filePath = cfg.filePath || 'fyers_auth.js';
            const cacheKey = `tv_private_script_${owner}_${repo}_${filePath}`;
            const cached = localStorage.getItem(cacheKey) || sessionStorage.getItem(cacheKey);
            return Boolean(cached && cached.trim().length > 50);
        } catch (_) {
            return false;
        }
    }

    getCachedEngineMeta() {
        try {
            const cfg = this.getEngineConfig();
            const { owner, repo } = this.parseRepo(cfg.repo);
            const filePath = cfg.filePath || 'fyers_auth.js';
            const metaKey = `tv_private_script_meta_${owner}_${repo}_${filePath}`;
            const raw = localStorage.getItem(metaKey);
            return raw ? JSON.parse(raw) : null;
        } catch (_) {
            return null;
        }
    }

    clearCachedPrivateEngine() {
        try {
            const cfg = this.getEngineConfig();
            const { owner, repo } = this.parseRepo(cfg.repo);
            const filePath = cfg.filePath || 'fyers_auth.js';
            const cacheKey = `tv_private_script_${owner}_${repo}_${filePath}`;
            const metaKey = `tv_private_script_meta_${owner}_${repo}_${filePath}`;
            localStorage.removeItem(cacheKey);
            localStorage.removeItem(metaKey);
            sessionStorage.removeItem(cacheKey);
        } catch (_) {}
    }

    async loadPrivateEngine(forceReload = false) {
        // Fast path: if already in memory and reload not forced
        if (!forceReload && window.FyersPrivateEngine && typeof window.FyersPrivateEngine.refreshToken === 'function') {
            const meta = this.getCachedEngineMeta();
            return { 
                success: true, 
                engine: window.FyersPrivateEngine, 
                cached: true, 
                version: window.FyersPrivateEngine.version || (meta ? meta.version : '1.0.0'),
                meta 
            };
        }

        const cfg = this.getEngineConfig();
        const { owner, repo } = this.parseRepo(cfg.repo);
        const filePath = cfg.filePath || 'fyers_auth.js';
        const cacheKey = `tv_private_script_${owner}_${repo}_${filePath}`;
        const metaKey = `tv_private_script_meta_${owner}_${repo}_${filePath}`;

        // Step 1: If not forcing reload, try to load from persistent localStorage cache
        if (!forceReload) {
            try {
                const cachedScript = localStorage.getItem(cacheKey) || sessionStorage.getItem(cacheKey);
                if (cachedScript && cachedScript.trim().length > 50) {
                    (new Function(cachedScript))();
                    if (window.FyersPrivateEngine && typeof window.FyersPrivateEngine.refreshToken === 'function') {
                        const meta = this.getCachedEngineMeta();
                        const ver = window.FyersPrivateEngine.version || (meta ? meta.version : '1.0.0');
                        console.log(`[FyersEngine] Loaded private engine from persistent cache (v${ver}).`);
                        return { 
                            success: true, 
                            engine: window.FyersPrivateEngine, 
                            cached: true, 
                            version: ver,
                            meta 
                        };
                    }
                }
            } catch (e) {
                console.warn("[FyersEngine] Cached private engine execution error:", e);
            }
        }

        // Helper to attempt running the cached script if network / PAT fails
        const tryRunCachedFallback = (reason) => {
            try {
                const cachedScript = localStorage.getItem(cacheKey) || sessionStorage.getItem(cacheKey);
                if (cachedScript && cachedScript.trim().length > 50) {
                    (new Function(cachedScript))();
                    if (window.FyersPrivateEngine && typeof window.FyersPrivateEngine.refreshToken === 'function') {
                        const meta = this.getCachedEngineMeta();
                        const ver = window.FyersPrivateEngine.version || (meta ? meta.version : '1.0.0');
                        console.warn(`[FyersEngine] ${reason}. Successfully fell back to cached engine (v${ver}).`);
                        return {
                            success: true,
                            engine: window.FyersPrivateEngine,
                            cached: true,
                            version: ver,
                            meta,
                            warning: `${reason}. Continuing seamlessly with last cached engine (v${ver}).`
                        };
                    }
                }
            } catch (fallbackErr) {
                console.error("[FyersEngine] Fallback execution failed:", fallbackErr);
            }
            return null;
        };

        // Step 2: If no PAT configured, check if we can fall back to cache
        if (!cfg.githubPat || !cfg.githubPat.trim()) {
            const fallback = tryRunCachedFallback("No GitHub PAT configured");
            if (fallback) return fallback;

            return { 
                success: false, 
                error: "GitHub Personal Access Token (PAT) is required to download the private engine for the first time." 
            };
        }

        // Step 3: Fetch fresh version from GitHub API using PAT
        const rawUrl = `https://api.github.com/repos/${owner}/${repo}/contents/${filePath}`;
        try {
            const res = await fetch(rawUrl, {
                headers: {
                    'Authorization': `Bearer ${cfg.githubPat.trim()}`,
                    'Accept': 'application/vnd.github.v3.raw',
                    'X-GitHub-Api-Version': '2022-11-28'
                }
            });

            if (!res.ok) {
                // If authentication fails (HTTP 401 or 403 - PAT expired or revoked), fall back to cached version!
                if (res.status === 401 || res.status === 403) {
                    const fallback = tryRunCachedFallback(`GitHub PAT expired or invalid (HTTP ${res.status})`);
                    if (fallback) {
                        fallback.patExpired = true;
                        return fallback;
                    }
                    return { 
                        success: false, 
                        patExpired: true,
                        error: `GitHub Authentication Failed (HTTP ${res.status}). Your PAT may be expired or lack "repo" (contents:read) scope.` 
                    };
                }

                if (res.status === 404) {
                    const fallback = tryRunCachedFallback(`File "${filePath}" not found in repo "${owner}/${repo}"`);
                    if (fallback) return fallback;
                    return { 
                        success: false, 
                        error: `File "${filePath}" not found in private repo "${owner}/${repo}". Check repository name and file path.` 
                    };
                }

                const fallback = tryRunCachedFallback(`GitHub API error HTTP ${res.status}`);
                if (fallback) return fallback;

                return { 
                    success: false, 
                    error: `GitHub API error: HTTP ${res.status} (${res.statusText || 'Request failed'})` 
                };
            }

            const scriptText = await res.text();
            if (!scriptText || !scriptText.trim()) {
                const fallback = tryRunCachedFallback("Empty script received from GitHub");
                if (fallback) return fallback;
                return { success: false, error: "Private engine script fetched from repository is empty." };
            }

            // Execute in browser global context
            (new Function(scriptText))();

            if (!window.FyersPrivateEngine || typeof window.FyersPrivateEngine.refreshToken !== 'function') {
                const fallback = tryRunCachedFallback("Script did not implement required engine contract");
                if (fallback) return fallback;
                return { 
                    success: false, 
                    error: "Script loaded, but window.FyersPrivateEngine.refreshToken() is not defined. Verify your script implements the required contract." 
                };
            }

            // Cache permanently in localStorage so it survives tab closures & PAT expiration
            const ver = window.FyersPrivateEngine.version || '1.0.0';
            const meta = {
                version: ver,
                timestamp: Date.now(),
                repo: `${owner}/${repo}`,
                filePath: filePath,
                size: scriptText.length
            };

            try {
                localStorage.setItem(cacheKey, scriptText);
                localStorage.setItem(metaKey, JSON.stringify(meta));
                sessionStorage.setItem(cacheKey, scriptText);
                this.engineLastLoaded = Date.now();
                console.log(`[FyersEngine] Successfully fetched and cached private engine v${ver} from GitHub.`);
            } catch (storageErr) {
                console.warn("[FyersEngine] Failed to write script to localStorage:", storageErr);
            }

            return { 
                success: true, 
                engine: window.FyersPrivateEngine, 
                version: ver,
                fresh: true,
                meta
            };
        } catch (err) {
            // Network failure / offline: fall back to cached version!
            const fallback = tryRunCachedFallback(`Network connection error (${err.message})`);
            if (fallback) return fallback;

            return { success: false, error: `Network error connecting to GitHub: ${err.message}` };
        }
    }

    _getAutoRenewGuard(accountId) {
        try {
            const raw = localStorage.getItem('tv_fyers_autorenew_guard_v1');
            const map = raw ? JSON.parse(raw) : {};
            return (map && typeof map === 'object' && accountId && map[accountId]) ? map[accountId] : {};
        } catch (_) {
            return {};
        }
    }

    _setAutoRenewGuard(accountId, patch) {
        if (!accountId || !patch || typeof patch !== 'object') return;
        try {
            const raw = localStorage.getItem('tv_fyers_autorenew_guard_v1');
            const map = raw ? JSON.parse(raw) : {};
            const next = (map && typeof map === 'object') ? map : {};
            next[accountId] = { ...(next[accountId] || {}), ...patch };
            localStorage.setItem('tv_fyers_autorenew_guard_v1', JSON.stringify(next));
        } catch (_) {}
    }

    formatAccountLabel(accOrId = null) {
        let acc = (accOrId && typeof accOrId === 'object') ? accOrId : null;
        if (!acc && accOrId != null) acc = this.getAccounts().find(a => String(a.id) === String(accOrId) || String(a.fyId) === String(accOrId)) || null;
        if (!acc) acc = this.getActiveAccount();
        if (!acc) return 'FYERS';
        const name = String(acc.displayName || acc.name || '').trim();
        const fid = String(acc.fyId || acc.fy_id || '').trim();
        if (name && fid && name !== fid && !name.includes(fid)) return `${name} (${fid})`;
        return fid || name || String(acc.id || 'FYERS');
    }

    async refreshAccountToken(accountId = null, isManual = false, customPin = null, opts = {}) {
        if (this._isRefreshing) {
            const msg = "Token refresh already in progress...";
            if (isManual) this.showToast(msg, 'warning');
            return { success: false, error: msg };
        }
        this._isRefreshing = true;

        let autoRenewAccountId = null;
        try {
            const accounts = this.getAccounts();
            const targetId = accountId || this.getActiveAccountId();
            const account = accounts.find(a => a.id === targetId);

            if (!account) {
                const err = "Broker account not found.";
                if (isManual) this.showToast(err, 'error');
                return { success: false, error: err };
            }

            const accLbl = this.formatAccountLabel(account);

            if (!account.webuiRefreshToken) {
                const err = `${accLbl}: No WebUI Refresh Token stored.`;
                if (isManual) this.showToast(err, 'warning');
                return { success: false, error: err };
            }

            if (this.isRefreshExpired(account)) {
                const err = `${accLbl}: WebUI Refresh Token has expired. Please replace it with a fresh refresh token.`;
                this.showToast(err, 'error');
                return { success: false, error: err };
            }

            // Load or fetch private engine
            const engineRes = await this.loadPrivateEngine(false);
            if (!engineRes.success) {
                const err = `${accLbl}: Cannot refresh token: ${engineRes.error}`;
                if (isManual) this.showToast(err, 'error');
                return { success: false, error: err };
            }

            const engine = window.FyersPrivateEngine;
            if (!engine || typeof engine.refreshToken !== 'function') {
                const err = `${accLbl}: Private engine refreshToken() method is not defined.`;
                if (isManual) this.showToast(err, 'error');
                return { success: false, error: err };
            }

            if (isManual) {
                this.showToast(`Requesting fresh access token for ${accLbl}...`, 'info', 2000);
            }

            // Decrypt ALL credentials and tokens in memory before passing to engine
            const rawRefresh = (account.webuiRefreshToken && account.webuiRefreshToken.startsWith('enc:v1:'))
                ? await this.decryptSensitive(account.webuiRefreshToken)
                : (account.webuiRefreshToken || '');
            const rawApi = (account.apiAccessToken && account.apiAccessToken.startsWith('enc:v1:'))
                ? await this.decryptSensitive(account.apiAccessToken)
                : (account.apiAccessToken || '');
            const rawWebui = (account.webuiAccessToken && account.webuiAccessToken.startsWith('enc:v1:'))
                ? await this.decryptSensitive(account.webuiAccessToken)
                : (account.webuiAccessToken || '');
            const storedPin = (account.pin && account.pin.startsWith('enc:v1:'))
                ? await this.decryptSensitive(account.pin)
                : (account.pin || '');
            const rawSecret = (account.secretKey && account.secretKey.startsWith('enc:v1:'))
                ? await this.decryptSensitive(account.secretKey)
                : (account.secretKey || '');
            const rawAppId = (account.appId || '').trim();

            let targetPin = customPin || storedPin;
            if (!targetPin) {
                if (isManual) {
                    const promptVal = prompt(`Enter 4-digit Fyers login PIN for ${account.displayName || account.fyId || 'account'} (used for this refresh session only without storing):`);
                    if (promptVal === null) {
                        return { success: false, error: "Token refresh cancelled: PIN was not entered." };
                    }
                    targetPin = promptVal.trim();
                    if (!targetPin) {
                        const err = "4-digit PIN is required to refresh Fyers tokens.";
                        this.showToast(err, 'error');
                        return { success: false, error: err };
                    }
                } else {
                    console.log(`[FyersEngine] Skipping background renewal for ${account.displayName || account.id}: PIN not stored (manual refresh available with 1-time PIN prompt).`);
                    return { success: false, error: "Auto-refresh paused: PIN not stored" };
                }
            }

            const cfg = this.getEngineConfig();
            const leadSec = Math.max(60, (Number(cfg.leadTimeMinutes) || 10) * 60);
            const nowSecPre = Math.floor(Date.now() / 1000);
            const prevApiExp = Number(account.apiExpiresAt || 0);
            const prevWebuiExp = Number(account.webuiExpiresAt || 0);
            const webuiExpiringSoon = !prevWebuiExp || ((prevWebuiExp - nowSecPre) <= (leadSec + 300));
            const forceWebuiRefresh = Boolean(opts && opts.forceWebui) || webuiExpiringSoon;

            if (!isManual) {
                autoRenewAccountId = account.id;
                this._setAutoRenewGuard(account.id, { inFlightAt: Date.now(), lastAttemptAt: Date.now() });
            }

            // If WebUI token is already within or near the lead window, pass empty webuiAccessToken
            // so even cached FyersPrivateEngine v1.4.5 renews Step 1 + Step 2 together in one pass.
            const res = await engine.refreshToken({
                appId: rawAppId,
                webuiRefreshToken: rawRefresh,
                apiAccessToken: rawApi,
                webuiAccessToken: forceWebuiRefresh ? '' : rawWebui,
                forceRefreshWebui: forceWebuiRefresh,
                leadTimeSec: leadSec + 300,
                pin: targetPin,
                secretKey: rawSecret,
                redirectUri: account.redirectUri || 'https://trade.fyers.in/api-login/redirect-uri/index.html'
            });

            if (!res || !res.success) {
                const err = (res && res.error) ? res.error : "Private engine failed to refresh tokens.";
                if (isManual) this.showToast(`${accLbl}: Token refresh failed: ${err}`, 'error');
                return { success: false, error: err };
            }

            // 1. Update API Access Token (Encrypted) if generated
            if (res.apiAccessToken) {
                let cleanApi = res.apiAccessToken.trim();
                if (cleanApi.includes(':') && cleanApi.split(':').length === 2 && cleanApi.includes('.')) {
                    cleanApi = cleanApi.split(':')[1];
                }

                const info = this.extractTokenInfo(cleanApi);
                if (info && info.fyId && account.fyId && info.fyId !== account.fyId) {
                    const err = `Refreshed token User ID ("${info.fyId}") does not match account User ID ("${account.fyId}").`;
                    this.showToast(err, 'error');
                    return { success: false, error: err };
                }

                account.apiAccessToken = await this.encryptSensitive(cleanApi);
                if (info && info.exp) {
                    account.apiExpiresAt = info.exp;
                }
            }

            // 2. Update WebUI Refresh Token (Encrypted)
            if (res.webuiRefreshToken) {
                const cleanRefresh = res.webuiRefreshToken.trim().replace(/^\./, '');
                account.webuiRefreshToken = await this.encryptSensitive(cleanRefresh);
                const refInfo = this.extractTokenInfo(cleanRefresh);
                if (refInfo && refInfo.exp) account.refreshExpiresAt = refInfo.exp;
            }

            // 3. Update WebUI Access Token (Encrypted) - generated during step 1 of refresh
            if (res.webuiAccessToken) {
                const cleanWebui = res.webuiAccessToken.trim().replace(/^\./, '');
                account.webuiAccessToken = await this.encryptSensitive(cleanWebui);
                const webInfo = this.extractTokenInfo(cleanWebui);
                if (webInfo && webInfo.exp) account.webuiExpiresAt = webInfo.exp;
            }

            account.updatedAt = Date.now();
            this.saveAccounts(accounts);

            // Re-activate active account with newly decrypted access token
            const activeId = this.getActiveAccountId();
            if (activeId === account.id || accounts.length === 1) {
                await this.setActiveAccount(account.id);
            }

            const nowSecPost = Math.floor(Date.now() / 1000);
            const cfgPost = this.getEngineConfig();
            const leadSecPost = Math.max(60, (Number(cfgPost.leadTimeMinutes) || 10) * 60);
            const newApiExp = Number(account.apiExpiresAt || 0);
            const newWebuiExp = Number(account.webuiExpiresAt || 0);
            const apiStillNearExpiry = Boolean(res.apiAccessToken && newApiExp && (newApiExp - nowSecPost) <= leadSecPost);
            const webuiStillNearExpiry = Boolean(newWebuiExp && (newWebuiExp - nowSecPost) <= leadSecPost);
            const expAdvanced = (newApiExp > prevApiExp + 60) || (newWebuiExp > prevWebuiExp + 60);

            if (apiStillNearExpiry || webuiStillNearExpiry) {
                // Broker returned a token still inside the lead window (e.g. before Fyers' daily rollover).
                // Wait cleanly until 5s after that expiry (up to 10m) instead of looping every 60s.
                const soonestExp = Math.min(
                    apiStillNearExpiry ? newApiExp : Infinity,
                    webuiStillNearExpiry ? newWebuiExp : Infinity
                );
                const backoffUntil = (soonestExp > nowSecPost)
                    ? Math.min(soonestExp + 5, nowSecPost + 600)
                    : (nowSecPost + 180);
                this._setAutoRenewGuard(account.id, {
                    inFlightAt: 0,
                    lastSuccessAt: Date.now(),
                    waitUntilSec: backoffUntil
                });
            } else {
                this._setAutoRenewGuard(account.id, {
                    inFlightAt: 0,
                    lastSuccessAt: Date.now(),
                    waitUntilSec: 0
                });
            }

            const toastKey = `${newApiExp}_${newWebuiExp}`;
            const prevToastKey = this._getAutoRenewGuard(account.id).lastToastKey || '';
            const shouldToast = isManual || (expAdvanced && prevToastKey !== toastKey);
            if (shouldToast) {
                this._setAutoRenewGuard(account.id, { lastToastKey: toastKey });
                if (res.apiAccessToken) {
                    const expStr = this.formatExpiry(account.apiExpiresAt);
                    this.showToast(`⚡ All tokens refreshed for ${accLbl}! Valid ${expStr}.`, 'success', 5000);
                } else {
                    const webExpStr = account.webuiExpiresAt ? this.formatExpiry(account.webuiExpiresAt) : 'Active';
                    this.showToast(`⚡ WebUI session refreshed for ${accLbl}! WebUI token valid ${webExpStr}.`, 'success', 5000);
                }
            } else {
                console.log(`[FyersEngine] Background refresh completed silently for ${account.displayName || account.fyId} (apiExp=${newApiExp}, webuiExp=${newWebuiExp}, expAdvanced=${expAdvanced}).`);
            }

            window.dispatchEvent(new CustomEvent('fyers_token_refreshed', { detail: { account } }));
            return { success: true, account };
        } catch (e) {
            console.error("[FyersEngine] Token refresh exception:", e);
            const err = `Token refresh error: ${e.message || e}`;
            this.showToast(err, 'error');
            return { success: false, error: err };
        } finally {
            if (autoRenewAccountId) {
                this._setAutoRenewGuard(autoRenewAccountId, { inFlightAt: 0 });
            }
            if (this._isRefreshing) this._isRefreshing = false;
        }
    }

    async createE2EESession(options = { enableWebhook: true, autoDeleteWebhook: true }) {
        let engineRes = await this.loadPrivateEngine(false);
        if (!engineRes.success) {
            throw new Error(engineRes.error || "GitHub PAT required to load private broker engine.");
        }
        if (!window.FyersPrivateEngine || typeof window.FyersPrivateEngine.createE2EESession !== 'function' || (window.FyersPrivateEngine.version && window.FyersPrivateEngine.version < '1.4.5')) {
            console.log("[FyersAPI] Updating private engine to latest v1.4.5...");
            const reloadRes = await this.loadPrivateEngine(true);
            if (reloadRes.success) {
                engineRes = reloadRes;
            }
        }
        if (!window.FyersPrivateEngine || typeof window.FyersPrivateEngine.createE2EESession !== 'function') {
            throw new Error("Private broker engine does not implement createE2EESession(). Please verify your private repository.");
        }
        const receiver = await window.FyersPrivateEngine.createE2EESession(options);
        // Safety guard: guarantee active ephemeral bridge if older cached engine didn't set webhookUrl
        const existingUrl = (receiver && typeof receiver.getWebhookUrl === 'function') ? receiver.getWebhookUrl() : (receiver ? receiver.webhookUrl : null);
        if (receiver && !existingUrl) {
            const randomPart = (typeof crypto !== "undefined" && crypto.randomUUID)
                ? crypto.randomUUID().replace(/-/g, "")
                : (() => {
                    if (typeof crypto === 'undefined' || !crypto.getRandomValues) {
                        throw new Error('Secure Web Crypto CSPRNG required for E2EE channel creation.');
                    }
                    return Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
                })();
            receiver.channelId = `tv_${randomPart}`;
            receiver.webhookUuid = receiver.channelId;
            receiver.webhookUrl = `https://ntfy.sh/${receiver.channelId}`;
            receiver.inspectorUrl = `https://ntfy.sh/${receiver.channelId}`;
        }
        return receiver;
    }

    async generateTokensDirect({ appId, webuiRefreshToken, webuiAccessToken, pin, secretKey, redirectUri }) {
        const engineRes = await this.loadPrivateEngine(false);
        if (!engineRes.success) {
            return { success: false, error: engineRes.error };
        }
        const engine = window.FyersPrivateEngine;
        if (!engine || typeof engine.refreshToken !== 'function') {
            return { success: false, error: "Private engine refreshToken() is not available." };
        }
        return await engine.refreshToken({
            appId,
            webuiRefreshToken,
            webuiAccessToken,
            pin,
            secretKey,
            redirectUri: redirectUri || "https://trade.fyers.in/api-login/redirect-uri/index.html"
        });
    }

    setupAutoRefreshScheduler() {
        if (this._schedulerInterval) clearInterval(this._schedulerInterval);
        
        // Periodic check every 60 seconds
        this._schedulerInterval = setInterval(() => {
            this.checkAndAutoRenewTokens();
        }, 60000);

        // Initial check after 4 seconds
        setTimeout(() => {
            this.checkAndAutoRenewTokens();
        }, 4000);
    }

    async checkAndAutoRenewTokens() {
        const cfg = this.getEngineConfig();
        if (!cfg.autoRefresh) return;
        if (!cfg.githubPat && !this.hasCachedPrivateEngine()) return;

        const active = this.getActiveAccount();
        if (!active || !active.webuiRefreshToken) return;
        if (this.isRefreshExpired(active)) return;

        // Auto-refresh requires stored PIN. If PIN is not stored, auto-refresh is paused.
        if (!active.pin) {
            return;
        }

        const nowMs = Date.now();
        const nowSec = Math.floor(nowMs / 1000);
        const leadSec = Math.max(60, (Number(cfg.leadTimeMinutes) || 10) * 60);

        const guard = this._getAutoRenewGuard(active.id);
        // Cross-tab lock: avoid duplicate refresh calls & toasts across multiple open tabs
        if ((guard.inFlightAt && (nowMs - Number(guard.inFlightAt)) < 60000) ||
            (guard.lastAttemptAt && (nowMs - Number(guard.lastAttemptAt)) < 90000)) {
            return;
        }
        // Backoff until actual cutoff + 5s if previous refresh returned same near-expiry timestamp
        if (guard.waitUntilSec && nowSec < Number(guard.waitUntilSec)) {
            return;
        }

        const remainingApiSec = (active.apiAccessToken && active.apiExpiresAt)
            ? (Number(active.apiExpiresAt) - nowSec)
            : Infinity;
        const remainingWebuiSec = (active.webuiAccessToken && active.webuiExpiresAt)
            ? (Number(active.webuiExpiresAt) - nowSec)
            : Infinity;

        if (remainingApiSec <= leadSec || remainingWebuiSec <= leadSec) {
            const triggerReason = remainingApiSec <= leadSec
                ? `API token expires in ${Math.round(remainingApiSec / 60)}m`
                : `WebUI token expires in ${Math.round(remainingWebuiSec / 60)}m`;
            console.log(`[FyersEngine] ${triggerReason} (<= ${cfg.leadTimeMinutes}m threshold). Running consolidated auto-refresh...`);
            await this.refreshAccountToken(active.id, false, null, {
                forceWebui: remainingWebuiSec <= (leadSec + 300)
            });
        }
    }

    showToast(message, type = 'info', durationMs = null, opts = null) {
        if (typeof document === 'undefined') return;
        if (window.TVNotify && typeof window.TVNotify.show === 'function') {
            window.TVNotify.show({ ...(opts && typeof opts === 'object' ? opts : {}), message, type, durationMs });
        }
    }
    
    async validateAndGetProfile() {
        if (!this.token) return { success: false };
        try {
            // Check Fyers Profile API
            const res = await fetch('https://api-t1.fyers.in/api/v3/profile', {
                headers: { 'Authorization': this.token }
            });
            const data = await res.json();
            if (data.s === 'ok') {
                this.profileName = data.data.name;
                this.isConnected = true;
                window.dispatchEvent(new CustomEvent('fyers_connection_status', { detail: { connected: true, name: this.profileName }}));
                return { success: true, name: this.profileName };
            } else {
                this.isConnected = false;
                window.dispatchEvent(new CustomEvent('fyers_connection_status', { detail: { connected: false }}));
                return { success: false, msg: data.message };
            }
        } catch (e) {
            this.isConnected = false;
            window.dispatchEvent(new CustomEvent('fyers_connection_status', { detail: { connected: false }}));
            return { success: false, msg: e.toString() };
        }
    }

    normalizeSymbol(symbol) {
        let s = String(symbol || '').trim().toUpperCase();
        if (!s) return '';
        s = s.replace(/^(?:FYERS|PAPER):/i, '');
        // Collapse repeated exchange prefixes e.g. MCX:MCX:FOO or NSE:MCX:FOO -> MCX:FOO
        s = s.replace(/^(?:NSE|BSE|MCX):+(?=(?:NSE|BSE|MCX):)/i, '');
        s = s.replace(/^(?:NSE|BSE|MCX):+/i, (m) => `${m.split(':')[0]}:`);
        s = s.replace(/^((?:NSE:)?)(BANKNIFTY-INDEX)$/i, '$1NIFTYBANK-INDEX');
        if (!s.includes(':') && (/-INDEX$/i.test(s) || /(?:FUT|\d+(?:CE|PE))$/.test(s))) s = (/^(?:SENSEX|BANKEX|BSE\d*)(?:\d|-INDEX|$)/i.test(s) ? 'BSE:' : /^(?:GOLD(?:M|GUINEA|PETAL|TEN)?|SILVER(?:M|MIC)?|CRUDEOILM?|NATURALGAS|NATGASMINI|COPPER|ZINC(?:MINI)?|LEAD(?:MINI)?|ALUM(?:INIUM|INI)|NICKEL)\d/i.test(s) ? 'MCX:' : 'NSE:') + s;
        else if (/^NSE:(?:GOLD(?:M|GUINEA|PETAL|TEN)?|SILVER(?:M|MIC)?|CRUDEOILM?|NATURALGAS|NATGASMINI|COPPER|ZINC(?:MINI)?|LEAD(?:MINI)?|ALUM(?:INIUM|INI)|NICKEL)\d.*(?:FUT|\d+(?:CE|PE))$/i.test(s)) s = 'MCX:' + s.slice(4);
        return s;
    }

    isSymbolHistoryInvalid(s) {
        if (typeof window !== 'undefined' && window.FyersIndusHistory?.checkInvalidSymbol) return Boolean(window.FyersIndusHistory.checkInvalidSymbol(this, s) || window.FyersIndusHistory.isKnownExpiredFno?.(s));
        const n = this.normalizeSymbol(s); return (n && this._invalidSymbols?.get(n)) || null;
    }
    _markSymbolInvalid(s, d, st, o) {
        if (typeof window !== 'undefined' && window.FyersIndusHistory?.markInvalidSymbol) return window.FyersIndusHistory.markInvalidSymbol(this, s, d, st, o);
        const m = String(d?.message || `HTTP ${st || 422}`); if (!s || (Number(d?.code) !== -300 && !/invalid symbol|expired/i.test(m))) return false;
        this._invalidSymbols ||= new Map(); this._invalidSymbols.set(s, { invalid: true, msg: m }); return true;
    }
    async getHistory(symbol, resolution, from, to) {
        if (!this._indusHistoryHooked) { await this._ensureBarHistoryHooks(); if (this._indusHistoryHooked) return this.getHistory(symbol, resolution, from, to); }
        symbol = this.normalizeSymbol(symbol);
        if (!symbol || this._invalidSymbols?.has(symbol) || /^\d*(S|T)$/i.test(String(resolution || ''))) return [];
        const mx=(/^\d*(D|W|M)$/i.test(String(resolution||''))?360:/^\d*(S|T)$/i.test(String(resolution||''))?28:90)*86400,fmtIst=s=>new Date((s+19800)*1000).toISOString().split('T')[0];
        if(to-from>mx)from=to-mx;
        const cacheKey=`${symbol}_${resolution}_${from}_${to}`,db=await this.dbPromise;
        const cached=await new Promise(r=>{const q=db.transaction('history','readonly').objectStore('history').get(cacheKey);q.onsuccess=()=>r(q.result);q.onerror=()=>r(null);});
        if(cached&&Date.now()-cached.timestamp<60000)return cached.data;
        const url=`https://api-t1.fyers.in/data/history?symbol=${encodeURIComponent(symbol)}&resolution=${encodeURIComponent(resolution)}&date_format=1&range_from=${fmtIst(from)}&range_to=${fmtIst(to)}`;
        const saveBars=c=>{const b=c.map(x=>({time:x[0]*1000,open:x[1],high:x[2],low:x[3],close:x[4],volume:x[5]}));db.transaction('history','readwrite').objectStore('history').put({cacheKey,data:b,timestamp:Date.now()});return b;};
        try {
            const res = await fetch(url, { headers: { 'Authorization': this.token } });
            const data = await res.json();
            if (data.s === 'ok') return saveBars(data.candles);
            if (res.status === 401 || (data && data.message && /(token|expired|unauthori)/i.test(data.message))) {
                const active = this.getActiveAccount();
                if (active && active.webuiRefreshToken && !this.isRefreshExpired(active)) {
                    const refreshed = await this.refreshAccountToken(active.id, false);
                    if (refreshed.success) {
                        try {
                            const retryRes = await fetch(url, { headers: { 'Authorization': this.token } });
                            const retryData = await retryRes.json();
                            if (retryData.s === 'ok' && retryData.candles) return saveBars(retryData.candles);
                        } catch (_) {}
                    }
                }
                this.markActiveAccountExpired('Token Expired');
            } else { this._markSymbolInvalid(symbol, data, res.status); }
            return [];
        } catch (e) {
            console.error("Fyers history error:", e);
            return [];
        }
    }
    


    async getDeepHistory(symbol, resolution, from, to) {
        if (!this._indusHistoryHooked) { await this._ensureBarHistoryHooks(); if (this._indusHistoryHooked) return this.getDeepHistory(symbol, resolution, from, to); }
        if (!this.token) return { data: [], isEnd: false };
        symbol = this.normalizeSymbol(symbol);
        if (!symbol) return { data: [], isEnd: false };
        if (/^\d*(S|T)$/i.test(String(resolution || '')) || this._unsupportedDataResolutions?.has(String(resolution || '').toUpperCase())) return { data: [], isEnd: true, hadError: false };
        const inv=this._invalidSymbols?.get(symbol),maxRangeSec=(/^\d*(D|W|M)$/i.test(String(resolution||''))?360:/^\d*(S|T)$/i.test(String(resolution||''))?28:90)*86400,symbol_res=`${symbol}_${resolution}`,db=await this.dbPromise;
        let currentTo=to,fetchStartMin=to,globalIsEnd=Boolean(inv),hadError=Boolean(inv),lastErrorMsg=inv?inv.msg:'',allHttp200=false;
        while (!inv && currentTo > from) {
            let currentFrom = Math.max(from, currentTo - maxRangeSec);
            if (currentFrom < fetchStartMin) fetchStartMin = currentFrom;
            
            const ranges = await new Promise(r => {
                const tx = db.transaction('deep_history_ranges', 'readonly');
                const req = tx.objectStore('deep_history_ranges').get(symbol_res);
                req.onsuccess = () => r(req.result ? req.result.ranges : []);
                req.onerror = () => r([]);
            });
            
            let isCovered = false;
            let chunkIsEnd = false;
            for (let r of ranges) {
                if (r.start <= currentFrom && r.end >= currentTo) {
                    isCovered = true;
                    if (r.isEnd) chunkIsEnd = true;
                    break;
                }
            }
            
            if (!isCovered) {
                const fmtIst=s=>new Date((s+19800)*1000).toISOString().split('T')[0],todayIst=fmtIst(Math.floor(Date.now()/1000)),datef=fmtIst(currentFrom),datetRaw=fmtIst(currentTo),datet=datetRaw>todayIst?todayIst:datetRaw;
                const url = `https://api-t1.fyers.in/data/history?symbol=${encodeURIComponent(symbol)}&resolution=${encodeURIComponent(resolution)}&date_format=1&range_from=${datef}&range_to=${datet}`;
                let chunkFetchedOk = false;
                let chunkHttp200 = false;
                let fetchedBars = [];
                for (let attempt = 0; attempt < 3; attempt++) {
                    try {
                        const res = await fetch(url, { headers: { 'Authorization': this.token }, _tvFrSilent: String(resolution || '').toUpperCase().includes('S') });
                        const data = await res.json().catch(() => null);
                        if (res.status === 200 && data?.s === 'ok' && data.candles) {
                            fetchedBars = data.candles.map(c => ({ id: `${symbol_res}_${c[0] * 1000}`, symbol_res, time: c[0] * 1000, open: c[1], high: c[2], low: c[3], close: c[4], volume: c[5] }));
                            chunkFetchedOk = true;
                            chunkHttp200 = true;
                            allHttp200 = true;
                            break;
                        }
                        if (res.status === 200 && data && (data.s === 'no_data' || /no data/i.test(data.message || ''))) {
                            if ((currentTo - currentFrom) >= maxRangeSec * 0.5) chunkIsEnd = true;
                            chunkFetchedOk = true;
                            chunkHttp200 = true;
                            allHttp200 = true;
                            break;
                        }
                        if (res.status === 401 || /token|expired|unauthori/i.test(data?.message || '')) {
                            const active = this.getActiveAccount();
                            if (active?.webuiRefreshToken && !this.isRefreshExpired(active) && (await this.refreshAccountToken(active.id, false)).success) continue;
                            this.markActiveAccountExpired('Token Expired');
                            lastErrorMsg = data?.message || `HTTP ${res.status}`;
                            break;
                        }
                        lastErrorMsg = data?.message || `HTTP ${res.status || 0}`;
                        if (Number(data?.code) === -50 || /seconds resolution is not available/i.test(JSON.stringify(data || ''))) {
                            this._unsupportedDataResolutions ||= new Set();
                            this._unsupportedDataResolutions.add(String(resolution || '').toUpperCase());
                            globalIsEnd = true; chunkIsEnd = true; chunkFetchedOk = true; chunkHttp200 = false; allHttp200 = false; break;
                        }
                        if (this._markSymbolInvalid(symbol, data, res.status)) {
                            lastErrorMsg = this._invalidSymbols.get(symbol)?.msg || lastErrorMsg;
                            globalIsEnd = true;
                            chunkIsEnd = true;
                            break;
                        }
                        if ((res.status === 429 || res.status >= 500 || !data) && attempt < 2) {
                            await new Promise(r => setTimeout(r, 700 * (attempt + 1)));
                            continue;
                        }
                        console.error("Fyers API Error:", data || { status: res.status });
                        break;
                    } catch (e) {
                        lastErrorMsg = e?.message || 'Network error';
                        if (attempt < 2) { await new Promise(r => setTimeout(r, 700 * (attempt + 1))); continue; }
                        console.error("Fyers deep history error:", e);
                    }
                }
                if (!chunkFetchedOk) { hadError = true; allHttp200 = false; break; }
                if (chunkHttp200) {
                    if (fetchedBars.length === 0 && !chunkIsEnd && (currentTo - currentFrom) >= (maxRangeSec - 86400)) chunkIsEnd = true;
                    const tx = db.transaction(['deep_history_ranges', 'deep_history_bars'], 'readwrite');
                    if (fetchedBars.length > 0) {
                        const barStore = tx.objectStore('deep_history_bars');
                        fetchedBars.forEach(b => barStore.put(b));
                    }
                    const merged = [];
                    for (const r of [...ranges, { start: currentFrom, end: currentTo, isEnd: chunkIsEnd }].sort((a, b) => a.start - b.start)) {
                        const prev = merged[merged.length - 1];
                        if (prev && r.start <= prev.end) { prev.end = Math.max(prev.end, r.end); prev.isEnd = prev.isEnd || r.isEnd; }
                        else merged.push({ ...r });
                    }
                    tx.objectStore('deep_history_ranges').put({ symbol_res, ranges: merged });
                    await new Promise(r => { tx.oncomplete = r; tx.onerror = r; });
                }
            }
            
            if (chunkIsEnd) {
                globalIsEnd = true;
                break;
            }
            
            currentTo = currentFrom;
        }
        
        const allFetched = [];
        await new Promise(resolve => {
            const tx = db.transaction('deep_history_bars', 'readonly');
            const index = tx.objectStore('deep_history_bars').index('symbol_res');
            const req = index.getAll(IDBKeyRange.only(symbol_res));
            req.onsuccess = () => {
                const all = req.result || [];
                const rangeLo = Math.min(from, fetchStartMin) * 1000;
                const filtered = all.filter(b => b.time >= rangeLo && b.time <= to * 1000).sort((a, b) => a.time - b.time);
                for (const b of filtered) allFetched.push(b);
                resolve();
            };
            req.onerror = () => resolve();
        });
        const resultBars = allFetched.filter(b => b.time >= from * 1000 && b.time <= to * 1000);
        return { data: resultBars, fullData: allFetched, fetchedFromSec: fetchStartMin, isEnd: globalIsEnd, invalidSymbol: Boolean(this._invalidSymbols?.has(symbol)), hadError, errorMsg: lastErrorMsg, verifiedHttp200: !hadError && allHttp200 };
    }

    
    getSegmentKey(symbol) {
        let exch = 10, seg = 10;
        if (symbol.startsWith('NSE:')) { exch = 10; }
        else if (symbol.startsWith('MCX:')) { exch = 11; }
        else if (symbol.startsWith('BSE:')) { exch = 12; }
        
        if (exch === 11) { seg = 20; }
        else {
            if (symbol.endsWith('FUT') || symbol.endsWith('CE') || symbol.endsWith('PE')) {
                seg = 11;
            }
        }
        return `${exch}:${seg}`;
    }

    async checkMarketStatus() {
        try {
            const res = await fetch('https://api-t1.fyers.in/data/marketStatus', {
                headers: { 'Authorization': this.token }
            });
            const data = await res.json();
            if (data.s === 'ok' && data.marketStatus) return data.marketStatus;
            return null;
        } catch(e) {
            console.error('Market Status Error:', e);
            return null;
        }
    }


    // ==========================================
    // NATIVE FYERS BINARY WEBSOCKET STREAMING (HSM v1.5)
    // ==========================================

    _parseWsBinaryFrame(arrayBuffer) {
        if (!arrayBuffer) return null;
        const buf = arrayBuffer.buffer ? arrayBuffer.buffer : arrayBuffer;
        const byteOffset = arrayBuffer.byteOffset || 0;
        const byteLength = arrayBuffer.byteLength;
        if (byteLength < 3) return null;

        const view = new DataView(buf, byteOffset, byteLength);
        const u8 = new Uint8Array(buf, byteOffset, byteLength);
        const dec = new TextDecoder('utf-8');

        const payloadLen = view.getUint16(0, false);
        const respType = view.getUint8(2);

        if (respType === 1) { // Auth Response
            let offset = 4;
            offset += 1;
            const len = view.getUint16(offset, false); offset += 2;
            const statusStr = dec.decode(u8.subarray(offset, offset + len));
            offset += len;
            offset += 1;
            offset += 2;
            let ackCount = 0;
            if (offset + 4 <= byteLength) {
                ackCount = view.getUint32(offset, false);
            }
            return {
                type: 'auth',
                success: statusStr === 'K',
                statusStr,
                ackCount
            };
        }

        if (respType === 4) { // Subscribe Response
            let offset = 5;
            const len = view.getUint16(offset, true); offset += 2;
            const statusStr = dec.decode(u8.subarray(offset, offset + 1));
            return {
                type: 'subscribe',
                success: statusStr === 'K'
            };
        }

        if (respType === 6) { // Data Feed Response
            const ticks = [];
            let offset = 3;
            const messageNum = view.getUint32(offset, false); offset += 4;
            const scripCount = view.getUint16(offset, false); offset += 2;

            for (let s = 0; s < scripCount && offset < byteLength; s++) {
                const dataType = view.getUint8(offset); offset += 1;

                if (dataType === 83) { // 'S' - Snapshot
                    const topicId = view.getUint16(offset, true); offset += 2;
                    const nameLen = view.getUint8(offset); offset += 1;
                    const topicName = dec.decode(u8.subarray(offset, offset + nameLen)); offset += nameLen;

                    const fieldCount = view.getUint8(offset); offset += 1;
                    const rawValues = [];
                    for (let f = 0; f < fieldCount; f++) {
                        rawValues.push(view.getInt32(offset, false));
                        offset += 4;
                    }
                    offset += 2; // skip 2 bytes padding

                    const multiplier = view.getUint16(offset, false); offset += 2;
                    const precision = view.getUint8(offset); offset += 1;

                    const strings = [];
                    for (let strIdx = 0; strIdx < 3; strIdx++) {
                        const strLen = view.getUint8(offset); offset += 1;
                        strings.push(dec.decode(u8.subarray(offset, offset + strLen)));
                        offset += strLen;
                    }

                    const isIndex = topicName.startsWith('if');
                    const fields = isIndex ? FYERS_INDEX_FIELDS : FYERS_SCRIP_FIELDS;
                    const topicState = {
                        topicId,
                        topicName,
                        multiplier: multiplier || 1,
                        precision: precision || 0,
                        exchange: strings[0],
                        exchangeToken: strings[1],
                        rawSymbol: strings[2],
                        symbol: this.hsmToSymbol.get(topicName) || strings[2] || topicName,
                        isIndex,
                        data: {}
                    };

                    const divisor = Math.pow(10, topicState.precision) * topicState.multiplier;
                    for (let f = 0; f < rawValues.length && f < fields.length; f++) {
                        const val = rawValues[f];
                        if (val !== -2147483648) {
                            const fieldName = fields[f];
                            topicState.data[fieldName] = FYERS_PRICE_FIELDS.has(fieldName) ? (val / divisor) : val;
                        }
                    }

                    this.wsTopics.set(topicId, topicState);
                    const tick = this._formatHsmTick(topicState);
                    if (tick) ticks.push(tick);
                }
                else if (dataType === 85) { // 'U' - Update
                    const topicId = view.getUint16(offset, true); offset += 2;
                    const fieldCount = view.getUint8(offset); offset += 1;
                    const topicState = this.wsTopics.get(topicId);

                    if (topicState) {
                        const fields = topicState.isIndex ? FYERS_INDEX_FIELDS : FYERS_SCRIP_FIELDS;
                        const divisor = Math.pow(10, topicState.precision) * topicState.multiplier;
                        let changed = false;

                        for (let f = 0; f < fieldCount; f++) {
                            const val = view.getInt32(offset, false); offset += 4;
                            if (val !== -2147483648 && f < fields.length) {
                                const fieldName = fields[f];
                                const parsedVal = FYERS_PRICE_FIELDS.has(fieldName) ? (val / divisor) : val;
                                if (topicState.data[fieldName] !== parsedVal) {
                                    topicState.data[fieldName] = parsedVal;
                                    changed = true;
                                }
                            }
                        }

                        if (changed) {
                            const tick = this._formatHsmTick(topicState);
                            if (tick) ticks.push(tick);
                        }
                    } else {
                        offset += fieldCount * 4;
                    }
                }
            }

            return {
                type: 'feed',
                messageNum,
                ticks
            };
        }

        return null;
    }

    _formatHsmTick(topicState) {
        const d = topicState.data;
        const ltp = d.ltp !== undefined ? d.ltp : 0;
        const prevClose = Number(d.prev_close_price || d.open_price || ltp);
        const open = Number(d.open_price !== undefined ? d.open_price : prevClose);
        const high = Number(d.high_price !== undefined ? d.high_price : ltp);
        const low = Number(d.low_price !== undefined ? d.low_price : ltp);

        let ch = 0;
        let chp = 0;
        if (prevClose > 0) {
            ch = Math.round((ltp - prevClose) * 100) / 100;
            chp = Math.round(((ltp - prevClose) / prevClose) * 10000) / 100;
        }

        let tickTime = Date.now();
        if (d.exch_feed_time) {
            tickTime = d.exch_feed_time.toString().length === 10 ? d.exch_feed_time * 1000 : d.exch_feed_time;
        } else if (d.last_traded_time) {
            tickTime = d.last_traded_time.toString().length === 10 ? d.last_traded_time * 1000 : d.last_traded_time;
        }

        return {
            symbol: topicState.symbol,
            hsmToken: topicState.topicName,
            time: tickTime,
            ltp: ltp,
            open: open,
            high: high,
            low: low,
            close: ltp,
            prevClose: prevClose, volume: d.vol_traded_today || 0, lastTradedQty: d.last_traded_qty || 0,
            bid: d.bid_price, ask: d.ask_price, ch: ch, chp: chp,
            daily_open: open, daily_change: chp, change: chp
        };
    }

    _dispatchLiveTick(tick) {
        if (!tick || !tick.symbol) return;
        const symbol = tick.symbol;
        const cleanSym = symbol.split(':').pop().toUpperCase();

        // 1. Update in-memory quotes cache
        const quoteObj = {
            symbol: cleanSym,
            fullSymbol: symbol,
            last: tick.ltp,
            price: tick.ltp,
            open: tick.open,
            prevClose: tick.prevClose,
            change: tick.chp,
            high: tick.high,
            low: tick.low
        };
        if (this._quotesCache) {
            const entry = { data: quoteObj, timestamp: Date.now() };
            this._setQuotesCache(cleanSym, entry);
            this._setQuotesCache(symbol, entry);
            if (cleanSym.endsWith('-INDEX')) {
                this._setQuotesCache(cleanSym.replace('-INDEX', ''), entry);
            }
        }

        // 2. Dispatch to active chart subscribers (matching symbol, clean name, and index aliases)
        const subscriberSets = [];
        if (this.subscribers.has(symbol)) subscriberSets.push(this.subscribers.get(symbol));
        if (this.subscribers.has(cleanSym)) subscriberSets.push(this.subscribers.get(cleanSym));
        const bareSym = symbol.split(':').pop().toUpperCase();
        if (this.subscribers.has(bareSym)) subscriberSets.push(this.subscribers.get(bareSym));

        if (bareSym === 'NIFTYBANK-INDEX' || bareSym === 'BANKNIFTY-INDEX' || bareSym === 'NIFTYBANK') {
            ['BANKNIFTY-INDEX', 'NIFTYBANK-INDEX', 'NSE:BANKNIFTY-INDEX', 'NSE:NIFTYBANK-INDEX'].forEach(alias => {
                if (this.subscribers.has(alias)) subscriberSets.push(this.subscribers.get(alias));
            });
        } else if (bareSym === 'NIFTY50-INDEX' || bareSym === 'NIFTY-INDEX' || bareSym === 'NIFTY') {
            ['NIFTY50-INDEX', 'NSE:NIFTY50-INDEX', 'NIFTY-INDEX', 'NSE:NIFTY-INDEX'].forEach(alias => {
                if (this.subscribers.has(alias)) subscriberSets.push(this.subscribers.get(alias));
            });
        }

        const barTick = {
            time: tick.time, open: tick.open, high: tick.high, low: tick.low, close: tick.close,
            volume: tick.volume, lastTradedQty: tick.lastTradedQty || 0,
            bid: tick.bid, ask: tick.ask, daily_open: tick.open, daily_change: tick.chp, change: tick.chp
        };

        const deliveredCbs = new Set();
        subscriberSets.forEach(subs => {
            if (subs) {
                subs.forEach(sub => {
                    if (sub && typeof sub.cb === 'function' && !deliveredCbs.has(sub.cb)) {
                        deliveredCbs.add(sub.cb);
                        try { sub.cb(barTick); } catch (_) {}
                    }
                });
            }
        });

        // 3. Dispatch to WatchlistUI
        if (window.WatchlistUI && typeof window.WatchlistUI.onLivePrice === 'function') {
            window.WatchlistUI.onLivePrice(symbol, tick.ltp, tick.open, tick.chp);
            const bare = symbol.split(':').pop().toUpperCase();
            if (bare !== symbol) {
                window.WatchlistUI.onLivePrice(bare, tick.ltp, tick.open, tick.chp);
            }
            if (bare === 'NIFTYBANK-INDEX' || bare === 'BANKNIFTY-INDEX') {
                window.WatchlistUI.onLivePrice('BANKNIFTY-INDEX', tick.ltp, tick.open, tick.chp);
                window.WatchlistUI.onLivePrice('NIFTYBANK-INDEX', tick.ltp, tick.open, tick.chp);
                window.WatchlistUI.onLivePrice('NSE:BANKNIFTY-INDEX', tick.ltp, tick.open, tick.chp);
                window.WatchlistUI.onLivePrice('NSE:NIFTYBANK-INDEX', tick.ltp, tick.open, tick.chp);
            } else if (bare === 'NIFTY50-INDEX' || bare === 'NIFTY-INDEX') {
                window.WatchlistUI.onLivePrice('NIFTY50-INDEX', tick.ltp, tick.open, tick.chp);
                window.WatchlistUI.onLivePrice('NSE:NIFTY50-INDEX', tick.ltp, tick.open, tick.chp);
            }
        }

        // 4. Dispatch to TradeUI (suppressed while Bar Replay is active so live WS never pollutes replay Bid/Ask)
        if (!(window.TVBarReplay && typeof window.TVBarReplay.isActive === 'function' && window.TVBarReplay.isActive()) && window.TradeUIInstance && typeof window.TradeUIInstance.onLivePriceUpdate === 'function') {
            window.TradeUIInstance.onLivePriceUpdate(tick.close, symbol, tick.bid, tick.ask, {
                dailyOpen: tick.open,
                dailyChange: tick.chp
            });
        }
    }

    async resolveHsmSymbol(symbol) {
        const cleanSym = this.normalizeSymbol(symbol);
        if (!cleanSym) return null;
        if (this.symbolToHsm.has(cleanSym)) {
            return this.symbolToHsm.get(cleanSym);
        }

        // A. Index check
        let indexKey = cleanSym;
        if (!FYERS_COMMON_INDICES[indexKey]) {
            if (!indexKey.startsWith('NSE:') && !indexKey.startsWith('BSE:')) {
                const prefix = (indexKey.includes('SENSEX') || indexKey.includes('BANKEX')) ? 'BSE:' : 'NSE:';
                if (FYERS_COMMON_INDICES[prefix + indexKey]) {
                    indexKey = prefix + indexKey;
                }
            }
        }

        let exchToken = FYERS_COMMON_INDICES[cleanSym] || FYERS_COMMON_INDICES[indexKey];
        if (exchToken || cleanSym.endsWith('-INDEX') || cleanSym.includes('INDEX')) {
            const isBse = cleanSym.startsWith('BSE:') || indexKey.startsWith('BSE:');
            const seg = isBse ? 'bse_cm' : 'nse_cm';
            if (!exchToken && this._dynamicIndexMap) {
                exchToken = this._dynamicIndexMap[cleanSym] || this._dynamicIndexMap[indexKey];
            }
            if (!exchToken) {
                exchToken = cleanSym.split(':').pop().replace('-INDEX', '') || cleanSym;
            }
            const hsmSym = `if|${seg}|${exchToken}`;
            this.symbolToHsm.set(cleanSym, hsmSym);
            this.symbolToHsm.set(symbol, hsmSym);
            if (!this.hsmToSymbol.has(hsmSym)) {
                this.hsmToSymbol.set(hsmSym, symbol);
            }
            if (cleanSym.includes('BANKNIFTY') || cleanSym.includes('NIFTYBANK')) {
                this.symbolToHsm.set('BANKNIFTY-INDEX', hsmSym);
                this.symbolToHsm.set('NSE:BANKNIFTY-INDEX', hsmSym);
                this.symbolToHsm.set('NIFTYBANK-INDEX', hsmSym);
                this.symbolToHsm.set('NSE:NIFTYBANK-INDEX', hsmSym);
            }
            return hsmSym;
        }

        // B. Check localStorage cached tokens
        try {
            const savedTokens = JSON.parse(localStorage.getItem('fyers_hsm_symbol_tokens') || '{}');
            if (savedTokens[cleanSym]) {
                const hsmSym = savedTokens[cleanSym];
                this.symbolToHsm.set(cleanSym, hsmSym);
                this.symbolToHsm.set(symbol, hsmSym);
                this.hsmToSymbol.set(hsmSym, symbol);
                return hsmSym;
            }
        } catch (_) {}

        // C. Scrip / Derivative: Call symbol-token API
        if (this.token) {
            try {
                const formatted = cleanSym.includes(':') ? cleanSym : `NSE:${cleanSym}`;
                const res = await fetch('https://api-t1.fyers.in/data/symbol-token', {
                    method: 'POST',
                    headers: {
                        'Authorization': this.token,
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({ symbols: [formatted] })
                });
                const data = await res.json();
                if (data && data.s === 'ok' && data.validSymbol) {
                    const fyToken = data.validSymbol[formatted] || Object.values(data.validSymbol)[0];
                    if (fyToken && fyToken.length >= 10) {
                        const exSg = fyToken.substring(0, 4);
                        const seg = FYERS_EXCH_SEG[exSg] || 'nse_cm';
                        const exchToken = fyToken.substring(10);
                        const hsmSym = `sf|${seg}|${exchToken}`;
                        this.symbolToHsm.set(cleanSym, hsmSym);
                        this.symbolToHsm.set(symbol, hsmSym);
                        this.hsmToSymbol.set(hsmSym, symbol);

                        try {
                            const savedTokens = JSON.parse(localStorage.getItem('fyers_hsm_symbol_tokens') || '{}');
                            savedTokens[cleanSym] = hsmSym;
                            localStorage.setItem('fyers_hsm_symbol_tokens', JSON.stringify(savedTokens));
                        } catch (_) {}

                        return hsmSym;
                    }
                }
            } catch (e) {
                console.warn('[FyersWS] Error resolving symbol-token:', e);
            }
        }

        return null;
    }

    async subscribeWsSymbol(symbol) {
        symbol = this.normalizeSymbol(symbol);
        if (!symbol || this.isSymbolHistoryInvalid(symbol)) return;
        if (!this.isWsConnected || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
            this.pendingHsmSubQueue.add(symbol);
            if (!this.ws || this.ws.readyState === WebSocket.CLOSED) {
                this.connectWebSocket();
            }
            return;
        }

        const hsmSym = await this.resolveHsmSymbol(symbol);
        if (!hsmSym) {
            console.warn('[FyersWS] Could not resolve HSM token for:', symbol, 'will use REST fallback.');
            return;
        }

        if (this.subscribedHsmSymbols.has(hsmSym)) return; // already subscribed

        try {
            const subPacket = fyersBuildSubscribePacket([hsmSym], 11);
            this.ws.send(subPacket);
            this.subscribedHsmSymbols.add(hsmSym);
            console.log(`[FyersWS] 🚀 Subscribed ${symbol} (${hsmSym}) over native WebSocket.`);
        } catch (e) {
            console.error('[FyersWS] Failed to send subscribe packet:', e);
        }
    }

    async subscribeWatchlist(symbols) {
        if (!symbols || !Array.isArray(symbols) || symbols.length === 0) return;
        for (const sym of symbols) {
            this.subscribeWsSymbol(sym);
        }
    }

    connectWebSocket() {
        if (!this.token) return;
        this.isConnected = true;

        // Extract hsm_key from JWT
        const jwtPayload = this.parseJwt(this.token);
        const hsmKey = jwtPayload ? jwtPayload.hsm_key : null;

        if (!hsmKey) {
            console.warn('[FyersWS] Active token does not contain hsm_key; falling back to REST polling.');
            this._startRestPollingFallback();
            return;
        }

        // Avoid duplicate connection if already connecting or open
        if (this.ws && (this.ws.readyState === WebSocket.CONNECTING || this.ws.readyState === WebSocket.OPEN)) {
            return;
        }

        try {
            console.log('[FyersWS] Connecting to native Fyers WebSocket (HSM v1.5)...');
            this.ws = new WebSocket(this.wsUrl || FYERS_WS_URL);
            this.ws.binaryType = 'arraybuffer';

            this.ws.onopen = () => {
                console.log('[FyersWS] ✅ WebSocket connected! Transmitting binary Auth packet...');
                const authPacket = fyersBuildAuthPacket(hsmKey);
                this.ws.send(authPacket);

                // Setup 10s ping heartbeat
                if (this._wsPingTimer) clearInterval(this._wsPingTimer);
                this._wsPingTimer = setInterval(() => {
                    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
                        this.ws.send(fyersBuildPingPacket());
                    }
                }, 10000);

                this._wsReconnectAttempts = 0;
            };

            this.ws.onmessage = (event) => {
                const parsed = this._parseWsBinaryFrame(event.data);
                if (!parsed) return;

                if (parsed.type === 'auth') {
                    if (parsed.success) {
                        console.log('[FyersWS] ✅ Binary Authentication Succeeded! Setting Full Mode...');
                        const modePacket = fyersBuildModePacket(11, 'F');
                        this.ws.send(modePacket);
                        this.isWsConnected = true;
                        this.isWsStreaming = true;

                        // Stop REST polling: WebSocket is active!
                        this._stopRestPollingFallback();

                        // If reconnected after network drop or server restart, resume real-time streaming
                        if (this._wasDisconnected) {
                            console.log('[FyersWS] WebSocket reconnected after drop! Real-time streaming active.');
                            this._wasDisconnected = false;
                        }

                        // Flush pending subscriptions
                        const toSub = new Set([...this.subscribers.keys(), ...this.pendingHsmSubQueue]);
                        this.pendingHsmSubQueue.clear();
                        toSub.forEach(sym => this.subscribeWsSymbol(sym));

                        window.dispatchEvent(new CustomEvent('fyers_websocket_status', { detail: { connected: true } }));
                    } else {
                        console.warn('[FyersWS] ❌ Binary Auth Failed. Reason:', parsed.statusStr);
                        this._startRestPollingFallback();
                    }
                }
                else if (parsed.type === 'subscribe') {
                    // Subscription confirmed by server
                }
                else if (parsed.type === 'feed' && parsed.ticks) {
                    for (const tick of parsed.ticks) {
                        this._dispatchLiveTick(tick);
                    }
                }
            };

            this.ws.onerror = (err) => {
                console.error('[FyersWS] WebSocket error:', err);
                if (!this.isWsStreaming) {
                    this._startRestPollingFallback();
                }
            };

            this.ws.onclose = (event) => {
                console.warn('[FyersWS] Connection closed. Code:', event.code, 'Reason:', event.reason);
                this.isWsConnected = false;
                this.isWsStreaming = false;
                this._wasDisconnected = true;
                if (this._wsPingTimer) {
                    clearInterval(this._wsPingTimer);
                    this._wsPingTimer = null;
                }
                this.subscribedHsmSymbols.clear();

                // If we have subscribers, maintain live data via REST polling while disconnected
                if (this.subscribers.size > 0) {
                    this._startRestPollingFallback();
                }

                // Automatic reconnect with backoff
                if (this.isConnected && this.token) {
                    this._wsReconnectAttempts++;
                    const delay = Math.min(30000, 1000 * Math.pow(1.5, this._wsReconnectAttempts));
                    console.log(`[FyersWS] Reconnecting in ${Math.round(delay / 1000)}s (attempt ${this._wsReconnectAttempts})...`);
                    if (this._wsReconnectTimer) clearTimeout(this._wsReconnectTimer);
                    this._wsReconnectTimer = setTimeout(() => {
                        this.connectWebSocket();
                    }, delay);
                }
            };

        } catch (e) {
            console.error('[FyersWS] WebSocket init exception:', e);
            this._startRestPollingFallback();
        }
    }

    disconnectWebSocket() {
        if (this._wsPingTimer) {
            clearInterval(this._wsPingTimer);
            this._wsPingTimer = null;
        }
        if (this._wsReconnectTimer) {
            clearTimeout(this._wsReconnectTimer);
            this._wsReconnectTimer = null;
        }
        if (this.ws) {
            try { this.ws.close(); } catch (_) {}
            this.ws = null;
        }
        this.isWsConnected = false;
        this.isWsStreaming = false;
        this.subscribedHsmSymbols.clear();
    }

    _stopRestPollingFallback() {
        this.isPolling = false;
        if (this.pollTimeout) {
            clearTimeout(this.pollTimeout);
            this.pollTimeout = null;
        }
        console.log('[FyersEngine] Stopped REST polling loop; streaming 100% via WebSocket.');
    }

    _startRestPollingFallback() {
        if (this.isPolling) return;
        this.isPolling = true;
        console.log('[FyersEngine] Activating REST quotes polling fallback.');

        if (!this.segmentState) this.segmentState = new Map();
        if (!this.symbolLastTickTime) this.symbolLastTickTime = new Map();
        this.lastStatusCheck = 0;

        const poll = async () => {
            if (!this.isPolling) return;
            // If WebSocket came back online, stop polling immediately
            if (this.isWsStreaming) {
                this.isPolling = false;
                return;
            }

            const symbols = Array.from(this.subscribers.keys());
            if (symbols.length === 0) {
                this.isPolling = false;
                this.pollTimeout = null;
                return;
            }

            const now = Date.now();
            let symbolsToPoll = [];
            for (let symbol of symbols) {
                if (this.isSymbolHistoryInvalid(symbol)) continue;
                const segKey = this.getSegmentKey(symbol);
                const state = this.segmentState.get(segKey) || "ACTIVE";
                if (state === "ACTIVE") symbolsToPoll.push(symbol);
            }

            const numChunks = Math.ceil(symbolsToPoll.length / 50);
            const dynamicDelayMs = Math.max(1500, numChunks * 500);

            try {
                if (symbolsToPoll.length > 0) {
                    for (let i = 0; i < symbolsToPoll.length; i += 50) {
                        const chunk = symbolsToPoll.slice(i, i + 50);
                        const qUrl = `https://api-t1.fyers.in/data/quotes?symbols=${chunk.join(',')}`;
                        const res = await fetch(qUrl, {
                            headers: { 'Authorization': this.token }
                        });
                        const data = await res.json();

                        if ((data.s === 'error' && (data.code === -15 || (data.message && data.message.toLowerCase().includes('token')))) || res.status === 401) {
                            const active = this.getActiveAccount();
                            if (active && active.webuiRefreshToken && !this.isRefreshExpired(active)) {
                                const refreshed = await this.refreshAccountToken(active.id, false);
                                if (refreshed.success) return;
                            }
                            this.isPolling = false;
                            this.markActiveAccountExpired('Token Expired');
                            return;
                        }

                        if (data.s === 'ok' && data.d) {
                            data.d.forEach(item => {
                                if (item.s === 'ok' && item.v) {
                                    const symbol = item.n;
                                    let tickTime = Date.now();
                                    if (item.v.tt) {
                                        tickTime = item.v.tt.toString().length === 10 ? item.v.tt * 1000 : item.v.tt;
                                    } else if (item.v.exch_tm) {
                                        tickTime = item.v.exch_tm.toString().length === 10 ? item.v.exch_tm * 1000 : item.v.exch_tm;
                                    }

                                    const prevClose = Number(item.v.prev_close_price || item.v.open_price || item.v.o || item.v.lp);
                                    const lp = Number(item.v.lp);
                                    let chp = 0;
                                    if (item.v.chp !== undefined && !isNaN(Number(item.v.chp))) {
                                        chp = Number(item.v.chp);
                                    } else if (prevClose > 0) {
                                        chp = ((lp - prevClose) / prevClose) * 100;
                                    }

                                    const tick = {
                                        symbol: symbol,
                                        time: tickTime,
                                        open: Number(item.v.open_price || item.v.o || lp),
                                        high: Number(item.v.high_price || item.v.h || lp),
                                        low: Number(item.v.low_price || item.v.l || lp),
                                        close: lp,
                                        ltp: lp,
                                        prevClose: prevClose,
                                        volume: item.v.volume || item.v.vol || item.v.v || 0,
                                        bid: item.v.bid || item.v.b,
                                        ask: item.v.ask || item.v.a,
                                        chp: Math.round(chp * 100) / 100
                                    };
                                    this._dispatchLiveTick(tick);
                                } else if (item && item.s === 'error' && item.n) {
                                    this._markSymbolInvalid(item.n, item.v || item, 422);
                                }
                            });
                        }
                    }
                }
            } catch (err) {
                console.warn("[FyersEngine] Polling fallback notice:", err.message);
            }

            if (this.isPolling && !this.isWsStreaming) {
                this.pollTimeout = setTimeout(poll, dynamicDelayMs);
            }
        };

        poll();
    }

    subscribe(symbol, callback, resetCallback) {
        if (!this.subscribers.has(symbol)) {
            this.subscribers.set(symbol, new Set());
        }
        this.subscribers.get(symbol).add({ cb: callback, resetCb: resetCallback });

        // Connect or subscribe via WebSocket
        if (this.isWsStreaming) {
            this.subscribeWsSymbol(symbol);
        } else {
            this.connectWebSocket();
        }
    }

    unsubscribe(symbol, callback) {
        if (this.subscribers.has(symbol)) {
            const subs = this.subscribers.get(symbol);
            for (let sub of subs) {
                if (sub.cb === callback) {
                    subs.delete(sub);
                    break;
                }
            }
            if (subs.size === 0) {
                this.subscribers.delete(symbol);
                const hsmSym = this.symbolToHsm.get(symbol);
                if (hsmSym && this.isWsConnected && this.ws && this.ws.readyState === WebSocket.OPEN) {
                    try {
                        const unsubPacket = fyersBuildUnsubscribePacket([hsmSym], 11);
                        this.ws.send(unsubPacket);
                        this.subscribedHsmSymbols.delete(hsmSym);
                    } catch (_) {}
                }
            }
        }
    }
    
    async fetchQuotes(symbols) {
        if (!this.token) return {};
        const symList = Array.isArray(symbols) ? symbols : [symbols];
        if (symList.length === 0) return {};

        const now = Date.now();
        if (this._rateLimitBackoffUntil && now < this._rateLimitBackoffUntil) {
            // Respect rate-limit cooling period; serve available cached quotes
            const resMap = {};
            symList.forEach(s => {
                const clean = s.split(':').pop().toUpperCase().trim();
                const cached = this._quotesCache ? this._quotesCache.get(clean) : null;
                if (cached) resMap[clean] = cached.data;
            });
            return resMap;
        }

        // Determine if market is paused for these symbols
        const isAnyMarketPaused = symList.some(s => {
            const seg = this.getSegmentKey ? this.getSegmentKey(s) : null;
            return seg && this.segmentState && this.segmentState.get(seg) === 'PAUSED';
        });

        // 2s TTL during active market, 60s TTL if market is paused/closed
        const cacheTtlMs = isAnyMarketPaused ? 60000 : 2000;
        let allFresh = true;
        const resMap = {};

        if (this._quotesCache) {
            for (const s of symList) {
                const clean = s.split(':').pop().toUpperCase().trim();
                const cached = this._quotesCache.get(clean);
                if (cached && (now - cached.timestamp < cacheTtlMs)) {
                    resMap[clean] = cached.data;
                } else {
                    allFresh = false;
                }
            }
        }

        // Auto-subscribe symbols to WebSocket so subsequent updates stream live with 0 REST calls
        if (this.isWsStreaming) {
            symList.forEach(s => this.subscribeWsSymbol(s));
            // When WebSocket is streaming, serve cached live quotes with ZERO REST API calls
            if (Object.keys(resMap).length > 0) {
                return resMap;
            }
        }

        // If all requested symbols have fresh cached quotes, return immediately (zero API calls)
        if (allFresh && Object.keys(resMap).length >= symList.length) {
            return resMap;
        }

        // Throttle quotes requests to strictly stay below Fyers 200 requests/minute quota
        if (now - this._lastQuotesRequestTime < 1200) {
            if (Object.keys(resMap).length > 0) return resMap;
        }
        this._lastQuotesRequestTime = now;

        const formatted = symList.map(s => {
            let clean = this.normalizeSymbol(s);
            if (clean.includes('BANKNIFTY')) {
                clean = clean.replace('BANKNIFTY', 'NIFTYBANK');
            }
            if (!clean.includes(':')) {
                if (clean.includes('SENSEX') || clean.includes('BANKEX')) {
                    clean = `BSE:${clean}`;
                } else if (clean.includes('MCX') || clean.includes('GOLD') || clean.includes('SILVER')) {
                    clean = `MCX:${clean}`;
                } else {
                    clean = `NSE:${clean}`;
                }
            }
            return clean;
        });

        const fetchWithToken = async (token) => {
            const qUrl = `https://api-t1.fyers.in/data/quotes?symbols=${formatted.join(',')}`;
            const res = await fetch(qUrl, {
                headers: { 'Authorization': token }
            });
            let data = null;
            try { data = await res.json(); } catch (_) {}
            return { res, data };
        };

        try {
            let { res, data } = await fetchWithToken(this.token);

            // Handle rate limit 429
            if ((res && res.status === 429) || (data && data.message && data.message.toLowerCase().includes('rate'))) {
                console.warn("[FyersEngine] Fyers API rate limit reached. Backing off for 15 seconds.");
                this._rateLimitBackoffUntil = Date.now() + 15000;
                return resMap;
            }

            // Handle reactive token refresh if token expired
            if ((data && data.s === 'error' && (data.code === -15 || (data.message && data.message.toLowerCase().includes('token')))) || (res && res.status === 401)) {
                const active = this.getActiveAccount();
                if (active && active.webuiRefreshToken && !this.isRefreshExpired(active)) {
                    console.log("[FyersEngine] Token expired during fetchQuotes, attempting reactive refresh...");
                    const refreshed = await this.refreshAccountToken(active.id, false);
                    if (refreshed.success && this.token) {
                        const retry = await fetchWithToken(this.token);
                        data = retry.data;
                    }
                }
            }

            if (data && data.s === 'ok' && data.d) {
                data.d.forEach(item => {
                    if (item.s === 'ok' && item.v) {
                        const rawSym = item.n;
                        const cleanSym = rawSym.split(':').pop().toUpperCase();
                        const lp = Number(item.v.lp);
                        const prevClose = Number(item.v.prev_close_price || item.v.open_price || item.v.o || lp);
                        const open = Number(item.v.open_price || item.v.o || prevClose);
                        
                        let chp = 0;
                        if (item.v.chp !== undefined && !isNaN(Number(item.v.chp))) {
                            chp = Number(item.v.chp);
                        } else if (prevClose > 0) {
                            chp = ((lp - prevClose) / prevClose) * 100;
                        }

                        const quoteObj = {
                            symbol: cleanSym,
                            fullSymbol: rawSym,
                            last: lp,
                            price: lp,
                            open: open,
                            prevClose: prevClose,
                            change: Math.round(chp * 100) / 100,
                            high: Number(item.v.high_price || item.v.h || lp),
                            low: Number(item.v.low_price || item.v.l || lp)
                        };

                        resMap[cleanSym] = quoteObj;
                        resMap[rawSym] = quoteObj;
                        if (cleanSym.endsWith('-INDEX')) {
                            resMap[cleanSym.replace('-INDEX', '')] = quoteObj;
                        }

                        if (cleanSym === 'NIFTYBANK-INDEX' || cleanSym === 'NIFTYBANK') {
                            resMap['BANKNIFTY-INDEX'] = quoteObj;
                            resMap['BANKNIFTY'] = quoteObj;
                            resMap['NSE:BANKNIFTY-INDEX'] = quoteObj;
                        }

                        // Store in persistent in-memory cache
                        if (this._quotesCache) {
                            const entry = { data: quoteObj, timestamp: Date.now() };
                            this._setQuotesCache(cleanSym, entry);
                            this._setQuotesCache(rawSym, entry);
                            if (cleanSym === 'NIFTYBANK-INDEX' || cleanSym === 'NIFTYBANK') {
                                this._setQuotesCache('BANKNIFTY-INDEX', entry);
                                this._setQuotesCache('NSE:BANKNIFTY-INDEX', entry);
                            }
                        }
                    }
                });
            }
            return resMap;
        } catch (e) {
            console.warn('[FyersAPI] fetchQuotes notice:', e.message);
            return resMap;
        }
    }

    async clearCache() {
        const db = await this.dbPromise;
        return new Promise((resolve) => {
            const tx = db.transaction('history', 'readwrite');
            const req = tx.objectStore('history').clear();
            req.onsuccess = () => resolve();
            req.onerror = () => resolve();
        });
    }
}

window.FyersAPI = new FyersEngine();
