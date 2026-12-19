/**
 * MetaTrader 5 (MT5) Multi-Account Client API for TradingView
 * Connects to the 24/7 MT5 Cloud Bridge via secure REST and WebSockets.
 * Handles prop firm multi-account fleets, real-time tick feeds, and parallel trade execution.
 */

(function(window) {
    'use strict';

    class MT5Client {
        constructor() {
            this.configKey = 'tv_mt5_bridge_config';
            this.endpoints = [];
            this.activeEndpointId = null;
            this.masterGistToken = '';
            this._decryptPromise = null;
            this._secretsDecrypted = false;
            this.wsSockets = new Map();
            this._wsPendingRequests = new Map();
            this.loadConfig();

            this.accounts = [];
            this.activeAccountId = null;
            this._notifiedEventsKey = 'mt5_notified_order_events_v1';
            this._pendingCloseChecks = new Map(); this._intentionalCloseTickets = new Set();
            this._intentionalOpenTickets = new Set(); this._suppressOpenNotifUntil = 0; this._suppressCloseNotifUntil = 0;
            this._accountPositionsMap = new Map();
            this._notifiedOrderEvents = this._loadNotifiedOrderEvents();
            this._stealthEventsCacheKey = 'mt5_stealth_events_cache_v1';
            this._stealthSeenIdsKey = 'mt5_stealth_seen_ids_v1';
            this._stealthBootMs = Date.now();
            this._stealthBaselineHydrated = false;
            this.stealthEventHistory = this._loadStealthEventHistory();
            this.stealthEventsSeen = this._loadStealthSeenIds();
            this._preferredAccountByExchange = (() => {
                try { return JSON.parse(localStorage.getItem('mt5_pref_acc_by_ex') || '{}') || {}; } catch (_) { return {}; }
            })();

            if (typeof window !== 'undefined' && typeof window.__tvIsIndianSymbol !== 'function') {
                window.__tvIsIndianSymbol = (s) => this._isIndianSymbol(s);
            }
            // Sync URL ?account_id= into per-tab sessionStorage immediately at boot
            try {
                if (typeof window !== 'undefined' && typeof sessionStorage !== 'undefined') {
                    const urlParams = new URLSearchParams(window.location.search || '');
                    const urlAcc = urlParams.get('account_id');
                    const urlSym = urlParams.get('symbol') || '';
                    const trimUrlAcc = urlAcc ? String(urlAcc).trim() : '';
                    const isFyers = this._isFyersUrlAccount(trimUrlAcc);
                    const isIndianSym = this._isIndianSymbol(urlSym);
                    if (trimUrlAcc && !isFyers && !isIndianSym) {
                        sessionStorage.setItem('tv_tab_active_account_id', trimUrlAcc);
                    }
                }
            } catch (_) {}

            try {
                const cachedAccs = localStorage.getItem('mt5_accounts_cache');
                if (cachedAccs) {
                    const parsed = JSON.parse(cachedAccs);
                    if (Array.isArray(parsed) && parsed.length > 0) {
                        this.accounts = parsed;
                        this.activeAccountId = this._resolveTabActiveAccountId(null);
                        // Hydrate per-account position baselines immediately so reloads/restarts never re-fire old opens
                        this.accounts.forEach(acc => {
                            if (Array.isArray(acc.positions) && acc.positions.length > 0) {
                                const map = new Map();
                                acc.positions.forEach(p => {
                                    if (p && p.ticket != null) map.set(String(p.ticket), p);
                                });
                                if (map.size > 0) {
                                    this._accountPositionsMap.set(String(acc.id), map);
                                }
                            }
                        });
                    }
                }
            } catch (_) {}
            const activeCachedAcc = this.accounts.find(a => String(a.id) === String(this.activeAccountId));
            this.positions = (activeCachedAcc && Array.isArray(activeCachedAcc.positions)) ? [...activeCachedAcc.positions] : [];
            this.orders = (activeCachedAcc && Array.isArray(activeCachedAcc.orders)) ? [...activeCachedAcc.orders] : [];
            this.ws = null;
            this.activeSymbol = 'EURUSD';
            this.tickListeners = new Map();
            // Compatibility shim for Set-like .add() invocations across legacy UI modules
            this.tickListeners.add = (cb) => {
                if (typeof cb === 'function') this.tickListeners.set(cb, {});
            };
            this.accountListeners = new Set();
            this.positionListeners = new Set();
            this.orderListeners = new Set();
            this.symbolSpecListeners = new Set();
            this.dynamicSlListeners = new Set();
            this.stealthListeners = new Set();
            this.copierLinkListeners = new Set();
            this.fleetMirrorListeners = new Set();
            this.notificationListeners = new Set();
            this.pingListeners = new Set();
            this.dynamicSlRules = new Map();
            this.stealthTargets = new Map();
            this.copierGroups = new Map();
            this.copierLinks = new Map();
            try {
                const rawGroups = localStorage.getItem('tv_copier_groups_backup_v2');
                if (rawGroups) {
                    const parsedG = JSON.parse(rawGroups);
                    if (parsedG && typeof parsedG === 'object') {
                        Object.entries(parsedG).forEach(([gid, g]) => {
                            if (g && g.members) this.copierGroups.set(String(gid), g);
                        });
                    }
                }
                const rawLinks = localStorage.getItem('tv_copier_links_backup_v1');
                if (rawLinks) {
                    const parsedLinks = JSON.parse(rawLinks);
                    if (parsedLinks && typeof parsedLinks === 'object') {
                        Object.entries(parsedLinks).forEach(([k, v]) => {
                            if (v && v.target_account_id && v.target_ticket && v.source_account_id && v.source_ticket) {
                                this.copierLinks.set(String(k), v);
                            }
                        });
                    }
                }
            } catch (_) {}
            try {
                const rawStealth = localStorage.getItem('tv_stealth_targets_v1');
                if (rawStealth) {
                    const parsedStealth = JSON.parse(rawStealth);
                    if (Array.isArray(parsedStealth)) {
                        parsedStealth.forEach(r => {
                            if (r && r.ticket != null && r.account_id) {
                                this.stealthTargets.set(`${String(r.account_id)}:${String(r.ticket)}`, r);
                            }
                        });
                    }
                }
            } catch (_) {}
            this.stealthEventsSeen = new Set();
            this.globalStealthEnabled = (() => {
                try { return localStorage.getItem('tv_stealth_enabled') === '1'; } catch (_) { return false; }
            })();
            this.tradeTimeframes = new Map();
            try {
                const rawTfs = localStorage.getItem('tv_trade_entry_tf_v1');
                if (rawTfs) {
                    const parsedTfs = JSON.parse(rawTfs);
                    if (parsedTfs && typeof parsedTfs === 'object') {
                        Object.entries(parsedTfs).forEach(([k, v]) => {
                            if (v) this.tradeTimeframes.set(String(k), String(v));
                        });
                    }
                }
            } catch (_) {}
            this._previousPositionsMap = new Map();
            this._hasInitialPositionsSnapshot = false;
            this.isConnected = false;
            this.pingMs = 0;
            this.bridgeBuildInfo = null;
            this._bootedAt = Date.now();
            this._lastVisibleTs = Date.now();

            // Auto-sync accounts periodically across all enabled bridges
            this.syncTimer = null;
            this.initAutoSync();

            // Self-Healing 24/7 Watchdog: Heartbeat, zombie socket detector, and un-killable connection guardian
            this._selfHealingTimer = null;
            this.initSelfHealingWatchdog();

            // Listen for system network recovery, tab visibility change, and window focus
            if (typeof window !== 'undefined') {
                const triggerWake = () => {
                    const now = Date.now();
                    if ((now - (this._bootedAt || 0)) < 15000) {
                        this._lastVisibleTs = now;
                        return;
                    }
                    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
                        return;
                    }
                    const elapsed = now - (this._lastVisibleTs || now);
                    if (elapsed > 5000) {
                        const isMajorWake = elapsed > 20000;
                        console.log(`[MT5API] ⚡ System resume event detected (${Math.round(elapsed / 1000)}s sleep)! Executing self-healing sync...`);
                        this.executeSelfHealingWakeRoutine(isMajorWake);
                    }
                    this._lastVisibleTs = now;
                };

                window.addEventListener('online', () => {
                    console.log('[MT5API] 🌐 Network back online! Reconnecting bridge sockets & syncing positions...');
                    this.executeSelfHealingWakeRoutine(true);
                });

                document.addEventListener('visibilitychange', () => {
                    if (document.visibilityState === 'visible') {
                        triggerWake();
                    } else {
                        this._lastVisibleTs = Date.now();
                    }
                });

                window.addEventListener('focus', () => {
                    triggerWake();
                });

                window.addEventListener('storage', (e) => {
                    if (e && e.key === this._notifiedEventsKey) {
                        try {
                            const latest = this._loadNotifiedOrderEvents();
                            Object.assign(this._notifiedOrderEvents, latest);
                        } catch (_) {}
                    }
                });
            }
        }

        whenAccountsReady(timeoutMs = 6000) {
            const hasEnabled = (this.endpoints || []).some(e => e && e.enabled && e.status !== 'unauthorized' && (e.gistId || !this._isPlaceholderEndpointUrl(e.url)));
            const hasOnline = (this.endpoints || []).some(e => e && e.enabled && e.status === 'online');
            if (!hasEnabled || (this.accounts && this.accounts.length > 0 && (hasOnline || this._initialSyncCompleted))) {
                return Promise.resolve(this.accounts || []);
            }
            return new Promise((resolve) => {
                let done = false;
                const finish = () => { if (!done) { done = true; clearTimeout(tid); resolve(this.accounts || []); } };
                const tid = setTimeout(finish, timeoutMs);
                (this._accountsReadyWaiters || (this._accountsReadyWaiters = [])).push(finish);
                Promise.resolve(this._bootGistGatePromise).then(() => this._activeSyncPromise).then(finish, finish);
            });
        }

        // Backward compatibility getters/setters for legacy single-endpoint callers
        get endpoint() {
            const active = this.getActiveEndpoint();
            return active ? active.url : '';
        }

        set endpoint(val) {
            const active = this.getActiveEndpoint();
            if (active) {
                active.url = (val || '').trim().replace(/\/+$/, '');
            } else if (val) {
                this.addEndpoint({ name: 'Primary Bridge', url: val });
            }
        }

        get apiKey() {
            const active = this.getActiveEndpoint();
            return active ? active.apiKey : '';
        }

        set apiKey(val) {
            const active = this.getActiveEndpoint();
            if (active) active.apiKey = (val || '').trim();
        }

        loadConfig() {
            try {
                const raw = localStorage.getItem(this.configKey);
                const cfg = raw ? JSON.parse(raw) : {};

                let endpoints = Array.isArray(cfg.endpoints) ? cfg.endpoints : [];

                // Migrate legacy single endpoint format if present
                if (endpoints.length === 0 && cfg.endpoint) {
                    let ep = cfg.endpoint.trim().replace(/\/+$/, '');
                    if (typeof window !== 'undefined' && window.location.protocol === 'https:' && ep.startsWith('http://') && !ep.includes('localhost') && !ep.includes('127.0.0.1')) {
                        ep = ep.replace('http://', 'https://');
                    }
                    if (ep) {
                        endpoints.push({
                            id: 'ep_migrated',
                            name: 'Primary Bridge',
                            url: ep,
                            apiKey: cfg.apiKey || '',
                            enabled: true,
                            status: 'unknown',
                            ping: 0
                        });
                    }
                }

                // If running on localhost and no endpoints configured, offer localhost default
                if (endpoints.length === 0 && typeof window !== 'undefined' && (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1')) {
                    endpoints = [
                        {
                            id: 'ep_localhost',
                            name: 'Localhost Bridge',
                            url: 'http://localhost:8000',
                            apiKey: '',
                            enabled: true,
                            status: 'unknown',
                            ping: 0
                        }
                    ];
                }

                this.endpoints = endpoints;
                this.masterGistToken = cfg.masterGistToken || '';
                this.activeEndpointId = cfg.activeEndpointId || (this.endpoints[0] ? this.endpoints[0].id : null);
                this._dedupedOnLoad = this.deduplicateEndpoints();
                this.multiAccountSelection = new Set(cfg.multiAccountSelection || []);
                this.pausedAccountIds = new Set(cfg.pausedAccountIds || []);
            } catch (_) {
                this.endpoints = [];
                this.masterGistToken = '';
                this.activeEndpointId = null;
                this.multiAccountSelection = new Set();
                this.pausedAccountIds = new Set();
            }

            // Immediately kick off asynchronous decryption of encrypted secrets in background
            this.decryptConfigSecrets();

            // Instantly restore cached accounts on page load for 0ms exchange rendering
            try {
                const rawAccs = localStorage.getItem('mt5_accounts_cache');
                if (rawAccs) {
                    const parsed = JSON.parse(rawAccs);
                    if (Array.isArray(parsed) && parsed.length > 0) {
                        this.accounts = parsed;
                        const active = parsed.find(a => a.is_active);
                        if (active && !this.activeAccountId) this.activeAccountId = active.id;
                    }
                }
            } catch (_) {}
        }

        async decryptConfigSecrets() {
            if (this._decryptPromise) return this._decryptPromise;
            this._decryptPromise = (async () => {
                try {
                    if (this.masterGistToken && (this.masterGistToken.startsWith('enc:v1:') || this.masterGistToken.startsWith('b64:v1:'))) {
                        this.masterGistToken = await this.decryptVaultSecret(this.masterGistToken);
                    }
                    for (const ep of (this.endpoints || [])) {
                        if (ep.apiKey && (ep.apiKey.startsWith('enc:v1:') || ep.apiKey.startsWith('b64:v1:'))) {
                            ep.apiKey = await this.decryptVaultSecret(ep.apiKey);
                        }
                        if (ep.shieldToken && (ep.shieldToken.startsWith('enc:v1:') || ep.shieldToken.startsWith('b64:v1:'))) {
                            ep.shieldToken = await this.decryptVaultSecret(ep.shieldToken);
                        }
                        if (ep.gistId && (ep.gistId.startsWith('enc:v1:') || ep.gistId.startsWith('b64:v1:'))) {
                            ep.gistId = await this.decryptVaultSecret(ep.gistId);
                        }
                        if (ep.gistToken && (ep.gistToken.startsWith('enc:v1:') || ep.gistToken.startsWith('b64:v1:'))) {
                            ep.gistToken = await this.decryptVaultSecret(ep.gistToken);
                        }
                    }
                    this._secretsDecrypted = true;
                    const dedupedAfterDecrypt = this.deduplicateEndpoints();
                    if (dedupedAfterDecrypt || this._dedupedOnLoad) {
                        this._dedupedOnLoad = false;
                        await this.saveConfig();
                        this.notifyAccountListeners();
                    }
                } catch (e) {
                    console.warn('[MT5API] Error decrypting config secrets:', e);
                }
            })();
            return this._decryptPromise;
        }

        async ensureSecretsDecrypted() {
            if (this._decryptPromise) await this._decryptPromise;
        }

        async saveConfig() {
            try {
                const encryptedEndpoints = await Promise.all((this.endpoints || []).map(async (e) => {
                    const encApiKey = e.apiKey ? await this.encryptVaultSecret(e.apiKey) : '';
                    const encShieldToken = e.shieldToken ? await this.encryptVaultSecret(e.shieldToken) : '';
                    const encGistId = e.gistId ? await this.encryptVaultSecret(e.gistId) : '';
                    const encGistToken = e.gistToken ? await this.encryptVaultSecret(e.gistToken) : '';
                    return {
                        id: e.id,
                        name: e.name,
                        url: e.url,
                        apiKey: encApiKey,
                        shieldToken: encShieldToken,
                        gistId: encGistId,
                        gistToken: encGistToken,
                        enabled: e.enabled !== false,
                        status: e.status || 'unknown',
                        ping: e.ping || 0,
                        error: e.error || null
                    };
                }));

                const encMasterToken = this.masterGistToken ? await this.encryptVaultSecret(this.masterGistToken) : '';

                const payload = {
                    endpoints: encryptedEndpoints,
                    masterGistToken: encMasterToken,
                    activeEndpointId: this.activeEndpointId,
                    endpoint: this.endpoint,
                    multiAccountSelection: Array.from(this.multiAccountSelection || []),
                    pausedAccountIds: Array.from(this.pausedAccountIds || [])
                };
                localStorage.setItem(this.configKey, JSON.stringify(payload));
            } catch (e) {
                console.error('[MT5API] Failed to save config:', e);
            }
        }

        _scanLocalFallbackPats() {
            const out = [];
            for (const [k, f] of [['tv_broker_engine_config', o => [o.githubPat]], ['tv_oci_ip_guard_v1', o => [o.vaultToken]], ['tv_script_tokens', a => Array.isArray(a) ? a.map(t => t?.token) : []]]) {
                try { const v = JSON.parse(localStorage.getItem(k) || 'null'); if (v) out.push(...f(v)); } catch (_) {}
            }
            return out;
        }

        async _resolveAllGitHubPats(extra = []) {
            await this.ensureSecretsDecrypted();
            const raw = [...(Array.isArray(extra) ? extra : [extra])];
            if (this.masterGistToken) raw.push(this.masterGistToken);
            (this.endpoints || []).forEach(ep => { if (ep && ep.gistToken) raw.push(ep.gistToken); });
            raw.push(...this._scanLocalFallbackPats());
            const uniq = Array.from(new Set(raw.map(t => String(t || '').trim()).filter(t => t.length > 10 && !t.startsWith('enc:') && !t.startsWith('b64:'))));
            uniq.sort((a, b) => (a.startsWith('ghp_') ? 0 : 1) - (b.startsWith('ghp_') ? 0 : 1));
            return uniq;
        }

        // --- Master GitHub Gist Token Subsystem ---
        getMasterGistToken() {
            if (this.masterGistToken && this.masterGistToken.trim()) return this.masterGistToken;
            const hit = this._scanLocalFallbackPats().map(t => String(t || '').trim()).find(t => t.length > 10 && !t.startsWith('enc:') && !t.startsWith('b64:'));
            return hit || '';
        }

        hasMasterGistToken() {
            return Boolean(this.getMasterGistToken());
        }

        async setMasterGistToken(token) {
            await this.ensureSecretsDecrypted();
            this.masterGistToken = (token || '').trim();
            await this.saveConfig();
            this.syncAllEndpointsFromGist(false).then(() => this.syncAccounts(true));
            return true;
        }

        async clearMasterGistToken() {
            await this.ensureSecretsDecrypted();
            this.masterGistToken = '';
            await this.saveConfig();
            this.syncAccounts(true);
            return true;
        }

        getEndpointGistToken(endpointId) {
            const ep = (this.endpoints || []).find(e => e.id === endpointId);
            if (ep && ep.gistToken && ep.gistToken.trim()) {
                return ep.gistToken.trim();
            }
            return this.getMasterGistToken().trim();
        }

        // --- Multi-Bridge Endpoint Management ---
        getEndpoints() {
            return this.endpoints || [];
        }

        async syncEndpointFromGist(endpointId, testEndpoint = false) {
            await this.ensureSecretsDecrypted();
            const ep = (this.endpoints || []).find(e => e.id === endpointId);
            const token = this.getEndpointGistToken(endpointId);
            if (!ep || !ep.gistId) {
                return { success: false, reason: 'Gist ID not configured for this bridge' };
            }

            if (ep._isGistSyncing) {
                return { success: false, reason: 'Gist sync already in progress' };
            }
            ep._isGistSyncing = true;

            try {
                const url = `https://api.github.com/gists/${ep.gistId.trim()}?t=${Date.now()}`;
                const cands = await this._resolveAllGitHubPats(token ? [token] : []);
                let res = null;
                for (const tok of (cands.length > 0 ? cands : [null])) {
                    const headers = { 'Accept': 'application/vnd.github.v3+json' };
                    if (tok) headers['Authorization'] = `token ${tok}`;
                    const fetchOpts = { headers };
                    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
                        fetchOpts.signal = AbortSignal.timeout(4500);
                    }
                    res = await fetch(url, fetchOpts);
                    if (res.ok || !tok || (res.status !== 401 && res.status !== 403)) break;
                }
                if (!res || !res.ok) throw new Error(`GitHub Gist HTTP ${res ? res.status : 0}`);
                const data = await res.json();
                const files = data.files || {};

                // Look for bridge_endpoint.json or mt5_bridges.json or first .json file in Gist
                let rawContent = null;
                if (files['bridge_endpoint.json'] && files['bridge_endpoint.json'].content) {
                    rawContent = files['bridge_endpoint.json'].content;
                } else if (files['mt5_bridges.json'] && files['mt5_bridges.json'].content) {
                    rawContent = files['mt5_bridges.json'].content;
                } else {
                    const firstJson = Object.values(files).find(f => f.filename && f.filename.endsWith('.json') && f.content);
                    if (firstJson) rawContent = firstJson.content;
                }

                if (!rawContent) throw new Error('No valid JSON endpoint data found in Gist');
                const parsed = JSON.parse(rawContent);

                // Extract encrypted vault or URL payload
                let targetBlob = parsed.vault || parsed.payload || parsed.endpoint_url || parsed.url;
                if (!targetBlob && parsed.bridges) {
                    const matching = Object.values(parsed.bridges).find(b => b && (b.vault || b.payload || b.endpoint_url || b.url));
                    if (matching) targetBlob = matching.vault || matching.payload || matching.endpoint_url || matching.url;
                }

                if (!targetBlob) throw new Error('No encrypted vault payload found in Gist');

                const tg = window.TVMt5TunnelGuard; if (tg?.shouldSkipGistDecrypt?.(ep, Boolean(testEndpoint))) return { success: false, error: ep.error, skipped: true };
                const vaultData = await this.decryptE2EVault(targetBlob, ep.apiKey);
                if (!vaultData || vaultData.error) throw tg?.makeDecryptErr?.(ep) || new Error('Failed to decrypt Gist vault.');
                tg?.clearAuthBlockOnUpdate?.(ep);

                const decryptedUrl = vaultData.endpoint_url || vaultData.url || (typeof vaultData === 'string' ? vaultData : '');
                if (!decryptedUrl || !decryptedUrl.startsWith('http')) {
                    throw new Error('Invalid endpoint URL inside decrypted Gist vault.');
                }

                const clean = decryptedUrl.trim().replace(/\/+$/, '');
                const changed = clean !== ep.url;
                if (changed) {
                    console.log(`[MT5API] 🔄 Auto-Discovery: Updated ${ep.name} endpoint URL from Gist.`);
                    window.TVMt5TunnelGuard?.invalidateDnsCache(clean);
                    ep.url = clean;
                    ep._lastUrlChangedAt = Date.now();
                    ep._wsDnsVerified = false;
                }
                const shieldChanged = Boolean(vaultData.shield_token && vaultData.shield_token !== ep.shieldToken);
                if (shieldChanged) ep.shieldToken = vaultData.shield_token;
                if (vaultData.shield_date) ep.shieldDate = vaultData.shield_date;
                if (vaultData.autoHealedKey && vaultData.autoHealedKey !== ep.apiKey) {
                    console.log(`[MT5API] Auto-healed bridge ${ep.name} API key OCR typos.`);
                    ep.apiKey = vaultData.autoHealedKey;
                }
                if (changed || shieldChanged) {
                    ep.status = 'unknown';
                    ep.ping = 0;
                    ep._reconnectAttempts = 0;
                    ep._gistErrBackoff = 3000;
                    ep._lastGistAutoCheck = 0;
                    this._resetEndpointBackoff?.(ep);
                    this.saveConfig();
                    this.reconnectWebSocket(ep.id);
                    if (testEndpoint) {
                        await this.testSingleEndpoint(ep.id, false, { waitForTunnel: true });
                    }
                }
                ep._gistErrBackoff = 3000;
                return { success: true, url: clean, changed };
            } catch (err) {
                if (!err?._tgLogged) console.warn(`[MT5API] Gist sync failed for ${ep.name}:`, err);
                return { success: false, error: err.message };
            } finally {
                ep._isGistSyncing = false;
            }
        }

        async syncAllEndpointsFromGist(testEndpoints = false) {
            await this.ensureSecretsDecrypted();
            const configured = (this.endpoints || []).filter(e => e.gistId && this.getEndpointGistToken(e.id));
            if (configured.length === 0) return { total: 0, updated: 0 };
            const results = await Promise.all(configured.map(e => this.syncEndpointFromGist(e.id, testEndpoints)));
            const updated = results.filter(r => r.success && r.changed).length;
            return { total: configured.length, updated };
        }

        getActiveEndpoint() {
            if (!this.endpoints || this.endpoints.length === 0) return null;
            // Only consider endpoints that are enabled, online, and NOT unauthorized
            const viable = this.endpoints.filter(e => e.enabled && e.status === 'online' && e.status !== 'unauthorized');
            if (viable.length === 0) return null;

            // An endpoint is only active for general market queries IF it actually has added & enabled accounts!
            const withAccounts = viable.filter(e => 
                (this.accounts || []).some(a => (a.endpointId === e.id || a.endpointUrl === e.url) && !this.isAccountPaused(a.id))
            );

            if (this.activeEndpointId) {
                const matched = withAccounts.find(e => e.id === this.activeEndpointId);
                if (matched) return matched;
            }

            if (withAccounts.length > 0) return withAccounts[0];

            // If no online bridge has added accounts, do NOT arbitrarily return an empty or offline bridge
            return null;
        }

        getEndpointForAccount(accountId) {
            if (accountId && this.accounts) {
                let acc = this.accounts.find(a => String(a.id) === String(accountId));
                if (!acc) {
                    const cleanId = String(accountId).replace(/^mt5_/, '');
                    acc = this.accounts.find(a => String(a.login) === cleanId || String(a.id).replace(/^mt5_/, '') === cleanId);
                }
                if (acc) {
                    // Check if this account is paused
                    if (acc.is_paused || this.isAccountPaused(acc.id)) {
                        return null;
                    }

                    const accLogin = String(acc.login || '').trim();
                    const accServer = (acc.server || '').trim().toLowerCase();

                    // Collect all candidate instances for this physical account across all bridges
                    const candidates = this.accounts.filter(a => {
                        if (String(a.id) === String(acc.id)) return true;
                        if (accLogin && String(a.login || '').trim() === accLogin) {
                            if (!accServer || !a.server || (a.server || '').trim().toLowerCase() === accServer) return true;
                        }
                        return false;
                    });

                    // Multi-Candidate Scoring: Route strictly to the healthiest online, authorized bridge
                    let bestCandidate = null;
                    let bestScore = -1;

                    for (const cand of candidates) {
                        const ep = this.endpoints.find(e => e.id === cand.endpointId || e.url === cand.endpointUrl);
                        if (!ep || !ep.enabled || ep.status !== 'online' || ep.status === 'unauthorized') continue;

                        let score = 0;
                        // MT5 terminal is connected and live
                        if (cand.is_connected) score += 1000;
                        // Live financial data from broker (> 0 balance) gets strong priority over empty/zero instances
                        if (Number(cand.balance || 0) > 0) score += 500;
                        if (Number(cand.equity || 0) > 0) score += 100;
                        // Account is not paused in standby mode
                        if (!cand.is_paused && !this.isAccountPaused(cand.id)) score += 200;
                        // Direct match with requested account instance
                        if (cand.id === acc.id) score += 25;
                        // Lower ping bonus (0 to 50 pts)
                        const ping = typeof ep.ping === 'number' ? ep.ping : 50;
                        score += Math.max(0, 50 - Math.min(50, ping));

                        if (score > bestScore) {
                            bestScore = score;
                            bestCandidate = { cand, ep };
                        }
                    }

                    if (bestCandidate && bestCandidate.ep) {
                        if (acc.endpointId && bestCandidate.ep.id !== acc.endpointId) {
                            console.log(`[MT5API] 🔀 HA Sibling Route: Routing account #${accLogin} via healthiest online bridge '${bestCandidate.ep.name}' (score: ${bestScore}).`);
                        }
                        return bestCandidate.ep;
                    }

                    // Direct endpoint fallback: only if the specific direct endpoint is online and authorized!
                    if (acc.endpointId) {
                        const directEp = this.endpoints.find(e => e.id === acc.endpointId);
                        if (directEp && directEp.enabled && directEp.status === 'online' && directEp.status !== 'unauthorized') {
                            return directEp;
                        }
                    }

                    // Target account has no online, authorized bridge currently connected: return null!
                    return null;
                }
            }
            // If accountId was not provided, only route via an active endpoint that actually has added & enabled accounts!
            return this.getActiveEndpoint();
        }

        isLocalVmBridge(ep) {
            if (!ep) return false;
            const name = (ep.name || '').toLowerCase();
            const url = (ep.url || '').toLowerCase();

            // 1. Explicit local / vmware / lan keywords in name or url
            const isVmKeyword = name.includes('local') || name.includes('vmware') || 
                                name.includes('desktop') || name.includes('lan') || 
                                name.includes('home') || name.includes('workstation');
            
            // 2. Contains 'vm' but is NOT cloud-hosted (e.g. Oracle VM is cloud, not local)
            const hasVmNotCloud = name.includes('vm') && !name.includes('cloud') && !name.includes('oracle') && !name.includes('aws') && !name.includes('vps') && !name.includes('azure');

            // 3. Private RFC1918 IPv4 ranges or localhost
            const isPrivateIp = url.includes('127.0.0.1') || url.includes('localhost') ||
                                url.includes('192.168.') || url.includes('10.') ||
                                /172\.(1[6-9]|2[0-9]|3[0-1])\./.test(url);

            return Boolean(isVmKeyword || hasVmNotCloud || isPrivateIp);
        }

        _getCleanSecret(val) {
            const s = (val || '').trim();
            if (!s || s.startsWith('enc:v1:') || s.startsWith('b64:v1:')) return '';
            return s;
        }

        _getDecryptedShieldToken(ep) {
            if (!ep) return '';
            let shield = this._getCleanSecret(ep.shieldToken);
            if (!shield && ep.url) {
                try {
                    const parsed = new URL(ep.url);
                    const pathPart = parsed.pathname.replace(/^\/+|\/+$/g, '');
                    if (pathPart && !pathPart.includes('/')) {
                        shield = pathPart;
                    }
                } catch (_) {}
            }
            return shield;
        }

        _authTok(ep, raw) {
            const k = this._getCleanSecret(raw !== undefined ? raw : (ep ? ep.apiKey : (this.apiKey || '')));
            if (!k || k === 'none') return '';
            const s = window.TVMt5AuthSigner;
            return (s && s.getAuthToken) ? s.getAuthToken(k, ep?.id || 'default') : k;
        }
        getReqHeaders(endpointObj) {
            const ep = endpointObj || this.getActiveEndpoint();
            const h = { 'Content-Type': 'application/json' };
            const tok = this._authTok(ep);
            if (tok) h['Authorization'] = `Bearer ${tok}`;
            const shield = this._getDecryptedShieldToken(ep);
            if (shield) h['X-Shield-Token'] = shield;
            return h;
        }

        getHeaders() {
            return this.getReqHeaders(this.getActiveEndpoint());
        }

        _isPlaceholderEndpointUrl(url) {
            const clean = String(url || '').trim().toLowerCase();
            return !clean || clean === 'https://discovering-endpoint' || clean.startsWith('https://discovering-endpoint/');
        }

        _normalizeEndpointBaseUrl(url) {
            const clean = String(url || '').trim().replace(/\/+$/, '');
            if (this._isPlaceholderEndpointUrl(clean)) return '';
            const withoutShield = clean.replace(/\/gw_[^/]+$/i, '');
            try {
                const parsed = new URL(withoutShield);
                const pathPart = parsed.pathname.replace(/\/+$/, '');
                return `${parsed.protocol.toLowerCase()}//${parsed.host.toLowerCase()}${pathPart}`;
            } catch (_) {
                return withoutShield.toLowerCase();
            }
        }

        _extractShieldFromUrl(url) {
            const clean = String(url || '').trim().replace(/\/+$/, '');
            if (!clean) return '';
            try {
                const parsed = new URL(clean);
                const pathPart = parsed.pathname.replace(/^\/+|\/+$/g, '');
                if (pathPart && !pathPart.includes('/')) {
                    return pathPart;
                }
            } catch (_) {}
            return '';
        }

        _isGenericBridgeName(name) {
            const clean = String(name || '').trim().toLowerCase();
            return !clean || /^(primary bridge|mt5 bridge|cloud bridge|bridge server \d+)$/.test(clean);
        }

        _usesDynamicDiscovery(ep) {
            if (!ep) return false;
            const url = String(ep.url || '').toLowerCase();
            return Boolean((ep.gistId && String(ep.gistId).trim()) || url.includes('.trycloudflare.com') || this._isPlaceholderEndpointUrl(url));
        }

        findMatchingEndpoint({ url = '', gistId = '', name = '' } = {}) {
            const cleanGist = String(gistId || '').trim();
            const cleanUrl = String(url || '').trim().replace(/\/+$/, '');
            const baseUrl = this._normalizeEndpointBaseUrl(cleanUrl);
            const cleanName = String(name || '').trim();
            const hasExplicitName = !this._isGenericBridgeName(cleanName);
            const eps = this.endpoints || [];

            if (cleanGist) {
                const byGist = eps.find(e => e.gistId && String(e.gistId).trim() === cleanGist);
                if (byGist) return byGist;
            }

            if (baseUrl) {
                const byUrl = eps.find(e => {
                    const eBase = this._normalizeEndpointBaseUrl(e.url);
                    return eBase && eBase === baseUrl;
                });
                if (byUrl) return byUrl;
            }

            // Re-pairing a rotated cloud/Gist bridge (tunnel URL and Gist ID both changed, same bridge_id name)
            const incomingIsDynamic = this._usesDynamicDiscovery({ url: cleanUrl, gistId: cleanGist });
            if (hasExplicitName && incomingIsDynamic) {
                const targetName = cleanName.toLowerCase();
                const byDynamicName = eps.find(e =>
                    (e.name || '').trim().toLowerCase() === targetName && this._usesDynamicDiscovery(e)
                );
                if (byDynamicName) return byDynamicName;
            }

            return null;
        }

        _mergeEndpointFields(target, { name, url, apiKey, shieldToken, gistId, gistToken, enabled } = {}) {
            if (!target) return target;
            const cleanName = String(name || '').trim();
            if (cleanName && (!this._isGenericBridgeName(cleanName) || this._isGenericBridgeName(target.name))) {
                target.name = cleanName;
            }
            const cleanUrl = String(url || '').trim().replace(/\/+$/, '');
            if (cleanUrl && !this._isPlaceholderEndpointUrl(cleanUrl)) {
                target.url = cleanUrl;
            }
            const cleanKey = String(apiKey || '').trim();
            if (cleanKey) target.apiKey = cleanKey;

            const autoShield = String(shieldToken || '').trim() || this._extractShieldFromUrl(cleanUrl);
            if (autoShield) target.shieldToken = autoShield;

            const cleanGist = String(gistId || '').trim();
            if (cleanGist) target.gistId = cleanGist;

            const cleanToken = String(gistToken || '').trim();
            if (cleanToken) target.gistToken = cleanToken;

            if (enabled !== undefined) target.enabled = enabled !== false;
            return target;
        }

        deduplicateEndpoints() {
            const list = Array.isArray(this.endpoints) ? this.endpoints : [];
            if (list.length <= 1) return false;

            const rank = (ep) => (
                (ep.status === 'online' ? 4 : 0) +
                (ep.id === this.activeEndpointId ? 2 : 0) +
                (ep.enabled !== false ? 1 : 0)
            );

            const kept = [];
            let removed = false;
            for (const ep of list) {
                const epGist = String(ep.gistId || '').trim();
                const epBase = this._normalizeEndpointBaseUrl(ep.url);
                const match = kept.find(k => {
                    const kGist = String(k.gistId || '').trim();
                    const kBase = this._normalizeEndpointBaseUrl(k.url);
                    if (epGist && kGist && epGist === kGist) return true;
                    if (epBase && kBase && epBase === kBase) return true;
                    return false;
                });

                if (!match) {
                    kept.push(ep);
                    continue;
                }

                removed = true;
                const keepIncoming = rank(ep) > rank(match);
                const winner = keepIncoming ? ep : match;
                const loser = keepIncoming ? match : ep;

                this._mergeEndpointFields(winner, {
                    name: loser.name,
                    url: loser.url,
                    apiKey: loser.apiKey,
                    shieldToken: loser.shieldToken,
                    gistId: loser.gistId,
                    gistToken: loser.gistToken,
                    enabled: winner.enabled !== false || loser.enabled !== false,
                });
                if (this.activeEndpointId === loser.id) {
                    this.activeEndpointId = winner.id;
                }
                if (keepIncoming) {
                    const idx = kept.indexOf(match);
                    if (idx >= 0) kept[idx] = winner;
                }
            }

            if (removed) {
                this.endpoints = kept;
            }
            return removed;
        }

        addEndpoint({ name, url, apiKey, shieldToken = '', gistId = '', gistToken = '', enabled = true }) {
            const cleanUrl = (url || '').trim().replace(/\/+$/, '');
            if (!cleanUrl) return { success: false, error: 'Endpoint URL is required' };
            const cleanKey = (apiKey || '').trim();
            const cleanGistId = (gistId || '').trim();
            const cleanGistToken = (gistToken || '').trim();
            const autoShield = (shieldToken || '').trim() || this._extractShieldFromUrl(cleanUrl);
            const fallbackName = `Bridge Server ${this.endpoints.length + 1}`;
            const cleanName = (name || '').trim() || fallbackName;

            const existing = this.findMatchingEndpoint({
                url: cleanUrl,
                gistId: cleanGistId,
                name: (name || '').trim(),
            });

            if (existing) {
                this._mergeEndpointFields(existing, {
                    name: (name || '').trim(),
                    url: cleanUrl,
                    apiKey: cleanKey,
                    shieldToken: autoShield,
                    gistId: cleanGistId,
                    gistToken: cleanGistToken,
                    enabled,
                });
                if (!this.activeEndpointId) {
                    this.activeEndpointId = existing.id;
                }
                this.deduplicateEndpoints();
                this.saveConfig();
                this.syncAccounts(true);
                this.ensureWebSocket();
                return { success: true, endpoint: existing, updatedExisting: true };
            }

            const id = 'ep_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6);
            const newEp = {
                id,
                name: cleanName,
                url: cleanUrl,
                apiKey: cleanKey,
                shieldToken: autoShield,
                gistId: cleanGistId,
                gistToken: cleanGistToken,
                enabled: enabled !== false,
                status: 'unknown',
                ping: 0
            };

            this.endpoints.push(newEp);
            if (this.endpoints.length === 1 || !this.activeEndpointId) {
                this.activeEndpointId = id;
            }
            this.saveConfig();
            this.syncAccounts(true);
            this.ensureWebSocket();
            return { success: true, endpoint: newEp, updatedExisting: false };
        }

        updateEndpoint(id, updates = {}) {
            const ep = this.endpoints.find(e => e.id === id);
            if (!ep) return false;
            if (updates.name !== undefined) ep.name = String(updates.name).trim();
            if (updates.url !== undefined) ep.url = String(updates.url).trim().replace(/\/+$/, '');
            if (updates.apiKey !== undefined) ep.apiKey = String(updates.apiKey).trim();
            if (updates.shieldToken !== undefined) ep.shieldToken = String(updates.shieldToken).trim();
            if (updates.gistId !== undefined) ep.gistId = String(updates.gistId).trim();
            if (updates.gistToken !== undefined) ep.gistToken = String(updates.gistToken).trim();
            if (updates.enabled !== undefined) ep.enabled = Boolean(updates.enabled);

            // Auto-detect shield token from URL path if not explicitly set
            if (!ep.shieldToken && ep.url) {
                const extracted = this._extractShieldFromUrl(ep.url);
                if (extracted) ep.shieldToken = extracted;
            }

            this.saveConfig();
            this.syncAccounts(true);
            this.ensureWebSocket();
            return true;
        }

        deleteEndpoint(id) {
            const idx = this.endpoints.findIndex(e => e.id === id);
            if (idx < 0) return false;
            this.endpoints.splice(idx, 1);
            if (this.activeEndpointId === id) {
                const remaining = this.endpoints.find(e => e.enabled) || this.endpoints[0];
                this.activeEndpointId = remaining ? remaining.id : null;
            }
            if (this.wsSockets.has(id)) {
                try {
                    this.wsSockets.get(id).close();
                } catch (_) {}
                this.wsSockets.delete(id);
            }
            this.saveConfig();
            this.syncAccounts(true);
            return true;
        }

        toggleEndpoint(id) {
            const ep = this.endpoints.find(e => e.id === id);
            if (!ep) return false;
            ep.enabled = !ep.enabled;
            this.saveConfig();
            this.syncAccounts(true);
            this.ensureWebSocket();
            return ep.enabled;
        }

        setActiveEndpoint(id) {
            const ep = this.endpoints.find(e => e.id === id);
            if (!ep) return false;
            this.activeEndpointId = id;
            this.saveConfig();
            this.notifyAccountListeners();
            return true;
        }

        setConnection(endpoint, apiKey) {
            const active = this.getActiveEndpoint();
            if (active) {
                active.url = (endpoint || '').trim().replace(/\/+$/, '');
                active.apiKey = (apiKey || '').trim();
            } else {
                this.addEndpoint({
                    name: 'Primary Bridge',
                    url: endpoint,
                    apiKey: apiKey,
                    enabled: true
                });
            }
            this.saveConfig();
            this.syncAccounts(true);
            this.reconnectWebSocket();
        }

        async testSingleEndpoint(endpointId, retry = false, opts = {}) {
            const ep = this.endpoints.find(e => e.id === endpointId);
            if (!ep) return { success: false, error: 'Endpoint not found' };
            if (typeof window !== 'undefined' && window.TVMt5TunnelGuard?.testSingleEndpointSmart) {
                const pre = await window.TVMt5TunnelGuard.testSingleEndpointSmart(this, endpointId, retry, opts);
                if (pre) return pre;
            }

            const isFreshQuickTunnel = Boolean(
                opts.waitForTunnel ||
                (ep._lastUrlChangedAt && (Date.now() - ep._lastUrlChangedAt) < 45000 && String(ep.url || '').includes('trycloudflare.com'))
            );
            const maxWarmupAttempts = isFreshQuickTunnel ? 5 : 1; // Up to ~12-15s across fresh DNS/tunnel warmup
            let lastErr = null;
            let data = null;
            let ping = 0;

            for (let attempt = 1; attempt <= maxWarmupAttempts; attempt++) {
                const start = performance.now();
                try {
                    const res = await fetch(`${ep.url}/health`, {
                        headers: this.getReqHeaders(ep),
                        signal: AbortSignal.timeout(5000)
                    });
                    if (!res.ok) {
                        const transientHttp = isFreshQuickTunnel && (res.status === 502 || res.status === 503 || res.status === 530);
                        if (transientHttp && attempt < maxWarmupAttempts) {
                            await new Promise(r => setTimeout(r, 2500));
                            continue;
                        }
                        throw new Error(`HTTP ${res.status}`);
                    }
                    data = await res.json();
                    ping = Math.round(performance.now() - start);
                    lastErr = null;
                    break;
                } catch (err) {
                    lastErr = err;
                    const errMsg = String((err && err.message) || err || '');
                    const isNetworkOrTimeout = /fetch|network|timeout|abort/i.test(errMsg) || (err && (err.name === 'TypeError' || err.name === 'TimeoutError'));
                    if (isFreshQuickTunnel && isNetworkOrTimeout && attempt < maxWarmupAttempts) {
                        await new Promise(r => setTimeout(r, 2500));
                        continue;
                    }
                    break;
                }
            }

            if (lastErr) {
                if (ep.gistId && !retry) {
                    try {
                        const sync = await this.syncEndpointFromGist(endpointId);
                        if (sync.success && sync.changed) return this.testSingleEndpoint(endpointId, true, { waitForTunnel: true });
                    } catch (_) {}
                }
                ep.status = 'offline'; ep.error = lastErr.message; this.saveConfig();
                return { success: false, error: lastErr.message };
            }

            try {
                ep.ping = ping; ep.status = 'online'; ep.error = null; ep._offlineReason = null; this._resetEndpointBackoff(ep);
                try {
                    const accRes = await fetch(`${ep.url}/api/accounts`, { headers: this.getReqHeaders(ep), signal: AbortSignal.timeout(6000) });
                    if (accRes.status === 401 || accRes.status === 403) {
                        ep.error = 'Invalid API Key (HTTP 401 Unauthorized)'; this.saveConfig();
                        return { success: false, error: 'Authentication Failed (HTTP 401): The Bridge API Key is incorrect. Please click Edit and enter the strong API Key.' };
                    }
                    if (accRes.ok) await this.syncAccounts(true);
                } catch (authErr) { console.warn('[MT5API] Could not sync accounts during test:', authErr); }
                this.saveConfig();
                return { success: true, ping, data };
            } catch (err) {
                ep.status = 'offline'; ep.error = err.message; this.saveConfig();
                return { success: false, error: err.message };
            }
        }

        async testEndpointDetails({ url, apiKey, shieldToken = '' }) {
            const cleanUrl = (url || '').trim().replace(/\/+$/, '');
            if (!cleanUrl) return { success: false, skipped: true, error: 'Endpoint URL is required' };
            const cleanKey = (apiKey || '').trim();

            let autoShield = (shieldToken || '').trim();
            if (!autoShield) {
                try {
                    const parsed = new URL(cleanUrl);
                    const pathPart = parsed.pathname.replace(/^\/+|\/+$/g, '');
                    if (pathPart && !pathPart.includes('/')) {
                        autoShield = pathPart;
                    }
                } catch (_) {}
            }

            const dummyEp = {
                url: cleanUrl,
                apiKey: cleanKey,
                shieldToken: autoShield
            };

            const start = performance.now();
            try {
                const res = await fetch(`${cleanUrl}/health`, {
                    headers: this.getReqHeaders(dummyEp),
                    signal: AbortSignal.timeout(8000)
                });
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const data = await res.json();
                const ping = Math.round(performance.now() - start);

                // Check API key against /api/accounts
                try {
                    const accRes = await fetch(`${cleanUrl}/api/accounts`, {
                        headers: this.getReqHeaders(dummyEp),
                        signal: AbortSignal.timeout(6000)
                    });
                    if (accRes.status === 401 || accRes.status === 403) {
                        return {
                            success: false,
                            authFailed: true,
                            ping,
                            error: 'Bridge Online, but API Key is Invalid (HTTP 401 Unauthorized)'
                        };
                    }
                    if (accRes.ok) {
                        const accData = await accRes.json();
                        const count = Array.isArray(accData.accounts) ? accData.accounts.length : 0;
                        return {
                            success: true,
                            ping,
                            accountsCount: count,
                            data
                        };
                    }
                } catch (authErr) {
                    console.warn('[MT5API] Accounts check during test error:', authErr);
                }
                return { success: true, ping, data };
            } catch (err) {
                return { success: false, ping: 0, error: err.message };
            }
        }

        async testGistAccess({ gistId, gistToken = '', apiKey = '' }) {
            const cleanGistId = (gistId || '').trim();
            if (!cleanGistId) {
                return { success: false, skipped: true, error: 'Gist ID not provided' };
            }

            const masterToken = this.getMasterGistToken();
            const token = (gistToken || '').trim() || masterToken;
            const isUsingMaster = !(gistToken || '').trim() && Boolean(masterToken);

            const headers = {
                'Accept': 'application/vnd.github.v3+json'
            };
            if (token) {
                headers['Authorization'] = `token ${token.trim()}`;
            }

            try {
                const gistFetchUrl = `https://api.github.com/gists/${cleanGistId}?t=${Date.now()}`;
                const res = await fetch(gistFetchUrl, {
                    headers,
                    signal: AbortSignal.timeout(8000)
                });

                if (res.status === 401) {
                    return {
                        success: false,
                        status: 401,
                        error: `GitHub 401 Unauthorized: Invalid PAT token (${isUsingMaster ? 'Master Token' : 'Custom Token'})`
                    };
                }
                if (res.status === 404) {
                    return {
                        success: false,
                        status: 404,
                        error: `Gist Not Found (HTTP 404): Ensure 32-char ID is correct and PAT has 'gist' scope.`
                    };
                }
                if (!res.ok) {
                    return {
                        success: false,
                        status: res.status,
                        error: `GitHub API error (HTTP ${res.status})`
                    };
                }

                const data = await res.json();
                const files = data.files || {};
                let rawContent = null;
                if (files['bridge_endpoint.json'] && files['bridge_endpoint.json'].content) {
                    rawContent = files['bridge_endpoint.json'].content;
                } else if (files['mt5_bridges.json'] && files['mt5_bridges.json'].content) {
                    rawContent = files['mt5_bridges.json'].content;
                } else {
                    const firstJson = Object.values(files).find(f => f.filename && f.filename.endsWith('.json') && f.content);
                    if (firstJson) rawContent = firstJson.content;
                }

                let decrypted = false;
                let decryptedUrl = null;
                let decryptError = null;
                let shieldToken = null;
                let shieldDate = null;
                let isOlder = false;
                let bridgeName = null;
                let autoHealedKey = null;

                if (rawContent) {
                    try {
                        const parsed = JSON.parse(rawContent);
                        bridgeName = parsed.bridge || (parsed.bridges ? Object.keys(parsed.bridges)[0] : null);

                        let targetBlob = parsed.vault || parsed.payload || parsed.endpoint_url || parsed.url;
                        if (!targetBlob && parsed.bridges) {
                            const m = Object.values(parsed.bridges).find(b => b && (b.vault || b.payload || b.endpoint_url || b.url));
                            if (m) targetBlob = m.vault || m.payload || m.endpoint_url || m.url;
                        }

                        if (targetBlob && typeof targetBlob === 'string') {
                            if (targetBlob.startsWith('http')) {
                                decrypted = true;
                                decryptedUrl = targetBlob.trim().replace(/\/+$/, '');
                            } else if (targetBlob.startsWith('e2e:v2:') || targetBlob.startsWith('e2e:v1:')) {
                                if (!apiKey) {
                                    decryptError = 'Bridge API Key is required to decrypt this zero-trust Gist vault.';
                                } else {
                                    const vaultData = await this.decryptE2EVault(targetBlob, apiKey);
                                    if (vaultData && !vaultData.error) {
                                        decrypted = true;
                                        decryptedUrl = (vaultData.endpoint_url || vaultData.url || (typeof vaultData === 'string' ? vaultData : '')).trim().replace(/\/+$/, '');
                                        shieldToken = vaultData.shield_token || null;
                                        shieldDate = vaultData.shield_date || null;
                                        if (vaultData.server_name) bridgeName = vaultData.server_name;
                                        if (vaultData.autoHealedKey) autoHealedKey = vaultData.autoHealedKey;
                                    } else {
                                        decryptError = 'Invalid API Key: Unable to decrypt Gist vault. Please check for character typos (e.g. 1 vs l, _ vs -, 0 vs O). Click 👁️ to inspect your API Key.';
                                    }
                                }
                            }
                        }

                        if (decryptedUrl && !shieldToken) {
                            try {
                                const p = new URL(decryptedUrl);
                                const part = p.pathname.replace(/^\/+|\/+$/g, '');
                                if (part && part.startsWith('gw_')) shieldToken = part;
                            } catch (_) {}
                        }

                        if (shieldToken && !shieldDate && shieldToken.startsWith('gw_')) {
                            const parts = shieldToken.split('_');
                            if (parts.length >= 2 && parts[1].length === 11) {
                                shieldDate = parts[1];
                            }
                        }

                        if (shieldDate) {
                            const todayStr = this.getCurrentDayStr();
                            isOlder = Boolean(shieldDate < todayStr);
                        }
                    } catch (parseErr) {
                        decryptError = 'Invalid Gist JSON: ' + parseErr.message;
                    }
                }

                return {
                    success: true,
                    isUsingMaster,
                    hasToken: Boolean(token),
                    filesCount: Object.keys(files).length,
                    hasPayload: Boolean(rawContent),
                    decrypted,
                    decryptedUrl,
                    shieldToken,
                    shieldDate,
                    isOlder,
                    bridgeName,
                    autoHealedKey,
                    decryptError,
                    owner: data.owner ? data.owner.login : 'anonymous'
                };
            } catch (err) {
                return { success: false, error: err.message };
            }
        }

        async testConnection() {
            const enabled = (this.endpoints || []).filter(e => e.enabled);
            if (enabled.length === 0) {
                return { success: false, error: 'Bridge Endpoint URL is not configured. Please add or enable at least one bridge endpoint below.' };
            }
            const results = await Promise.all(enabled.map(e => this.testSingleEndpoint(e.id)));
            const successful = results.filter(r => r.success);
            const anySuccess = successful.length > 0;
            this.isConnected = anySuccess;
            if (anySuccess) {
                this.pingMs = successful[0].ping;
                this.syncAccounts(true);
            } else {
                // If all enabled endpoints are offline, attempt auto-discovery on any configured Gists
                try {
                    const syncRes = await this.syncAllEndpointsFromGist();
                    if (syncRes && syncRes.updated > 0) {
                        return this.testConnection();
                    }
                } catch (_) {}
            }
            return {
                success: anySuccess,
                total: enabled.length,
                online: successful.length,
                ping: anySuccess ? successful[0].ping : 0,
                error: anySuccess ? null : (results[0]?.error || 'Failed to connect to configured bridge endpoints'),
                results
            };
        }

        isAccountPaused(accountId) {
            if (!this.pausedAccountIds) return false;
            const strId = String(accountId);
            if (this.pausedAccountIds.has(strId)) return true;
            // Also check if physical login is paused
            const acc = (this.accounts || []).find(a => String(a.id) === strId || String(a.login) === strId);
            if (acc && acc.login && this.pausedAccountIds.has(String(acc.login))) return true;
            return false;
        }

        toggleAccountPause(accountId) {
            if (!this.pausedAccountIds) this.pausedAccountIds = new Set();
            const idStr = String(accountId);
            const isPaused = this.isAccountPaused(idStr);

            // Find all matching instances and logins to keep everything synchronized across all bridges
            const acc = (this.accounts || []).find(a => String(a.id) === idStr || String(a.login) === idStr);
            const targetLogin = acc ? String(acc.login || '').trim() : '';
            const matchingAccs = acc ? (this.accounts || []).filter(a => String(a.login || '').trim() === targetLogin) : [];
            const idsToUpdate = new Set([idStr, ...(targetLogin ? [targetLogin] : []), ...matchingAccs.map(a => String(a.id))]);

            if (isPaused) {
                idsToUpdate.forEach(id => this.pausedAccountIds.delete(id));
                console.log(`[MT5API] ✓ Account ${idStr} (and siblings) resumed to Online mode.`);
            } else {
                idsToUpdate.forEach(id => {
                    this.pausedAccountIds.add(id);
                    if (this.multiAccountSelection) {
                        this.multiAccountSelection.delete(id);
                    }
                });
                console.log(`[MT5API] ⏸️ Account ${idStr} (and siblings) paused (Standby mode).`);
            }
            this.saveConfig();
            this.syncAccounts(true);
            this.notifyAccountListeners();
            return !this.isAccountPaused(idStr);
        }

        async setAutoTrading(accountId, enabled = null) {
            try {
                const targetAcc = accountId || this.activeAccountId;
                const ep = this.getEndpointForAccount(targetAcc);
                if (!ep) return { success: false, error: 'Bridge endpoint offline' };

                let result = null;
                try {
                    const wsRes = await this.wsRequest(ep.id, {
                        action: 'set_autotrading',
                        account_id: targetAcc,
                        enabled: (enabled === null || enabled === undefined) ? null : Boolean(enabled)
                    }, 4000);
                    if (wsRes && wsRes.success !== undefined) {
                        result = wsRes;
                    }
                } catch (wsErr) {
                    console.warn('[MT5API] WS setAutoTrading fallback to HTTP:', wsErr.message);
                }

                if (!result) {
                    if (!ep.url) return { success: false, error: 'Bridge URL offline' };
                    const res = await fetch(`${ep.url}/api/accounts/autotrading`, {
                        method: 'POST',
                        headers: this.getReqHeaders(ep),
                        body: JSON.stringify({
                            account_id: targetAcc,
                            enabled: (enabled === null || enabled === undefined) ? null : Boolean(enabled)
                        })
                    });
                    result = await res.json();
                }

                if (result && typeof result.trade_allowed === 'boolean') {
                    const acc = (this.accounts || []).find(a => String(a.id) === String(targetAcc));
                    if (acc) acc.trade_allowed = result.trade_allowed;
                    this.notifyAccountListeners();
                    this.syncAccounts(true).catch(() => {});
                }
                return result || { success: false, error: 'Unknown response' };
            } catch (e) {
                return { success: false, error: e.message };
            }
        }

        initAutoSync() {
            // Decrypt secrets first; if a cached bridge URL already exists, connect REST + WS immediately
            // in parallel with background Gist URL verification (avoiding a 1.5s startup stall).
            this._bootGistGateSettled = false;
            const bootPipeline = this.ensureSecretsDecrypted().then(async () => {
                const enabledEps = (this.endpoints || []).filter(e => e && e.enabled);
                const hasCachedUrl = enabledEps.some(e => e.url && !this._isPlaceholderEndpointUrl(e.url));
                const hasQuickGist = enabledEps.some(e => e.gistId && this.getEndpointGistToken(e.id) && String(e.url || '').includes('.trycloudflare.com'));
                const hasGistConfigured = enabledEps.some(e => e.gistId && this.getEndpointGistToken(e.id));
                const runGistCheck = () => this.syncAllEndpointsFromGist(false).then(res => {
                    if (res && res.updated > 0) {
                        console.log(`[MT5API] 🚀 Startup Gist auto-discovery updated ${res.updated} bridge URL(s).`);
                        if (this._bootGistGateSettled) { this.syncAccounts(true); this.ensureWebSocket(); }
                    }
                    return res;
                }).catch(err => { console.warn('[MT5API] Startup Gist auto-discovery check:', err); return null; });
                if (hasCachedUrl && !hasQuickGist) {
                    this._bootGistGateSettled = true;
                    this.syncAccounts();
                    this.ensureWebSocket();
                    if (hasGistConfigured) this._afterChartReady(() => { runGistCheck(); });
                } else {
                    if (hasGistConfigured) await Promise.race([runGistCheck(), new Promise(r => setTimeout(r, hasCachedUrl ? 1100 : 1500))]);
                    this._bootGistGateSettled = true;
                    this.syncAccounts();
                    this.ensureWebSocket();
                }
            });
            this._bootGistGatePromise = bootPipeline.finally(() => {
                this._bootGistGateSettled = true;
            });

            if (this.syncTimer) clearInterval(this.syncTimer);
            this._lastFastSyncAt = 0;
            this.syncTimer = setInterval(() => {
                if (!this._bootGistGateSettled) return;
                const eps = (this.endpoints || []).filter(e => e && e.enabled && e.status !== 'unauthorized');
                const offlineEps = eps.filter(e => e.status !== 'online');
                const hasOfflineGist = offlineEps.some(e => e.gistId);
                const hasProbeableOffline = offlineEps.some(e => this._canProbeEndpoint(e, false));
                const anyWsClosed = eps.some(e => e.status === 'online' && (!this.wsSockets.get(e.id) || this.wsSockets.get(e.id).readyState !== WebSocket.OPEN));
                const now = Date.now();
                if (hasOfflineGist && typeof window !== 'undefined' && window.TVMt5TunnelGuard?.fastRecoverEndpoints) {
                    this._lastFastSyncAt = now; window.TVMt5TunnelGuard.fastRecoverEndpoints(this, { manual: false });
                } else if (hasProbeableOffline || (anyWsClosed && (now - (this._lastFastSyncAt || 0) >= 15000))) {
                    this._lastFastSyncAt = now; this.syncAccounts();
                }
            }, 3000);
        }

        initSelfHealingWatchdog() {
            if (this._selfHealingTimer) clearInterval(this._selfHealingTimer);

            let lastWatchdogTick = Date.now();

            this._selfHealingTimer = setInterval(async () => {
                const now = Date.now();
                const drift = now - lastWatchdogTick;
                lastWatchdogTick = now;

                // 1. Clock Drift Detection (ignores normal heavy page-boot CPU stalls during first 15s or < 20s)
                if ((now - (this._bootedAt || 0)) > 15000 && drift > 20000) {
                    const isMajorWake = drift > 35000;
                    console.log(`[MT5API] ⚡ System sleep or suspended tab detected (drift: ${Math.round(drift / 1000)}s). Executing self-healing wake routine...`);
                    this.executeSelfHealingWakeRoutine(isMajorWake);
                    return;
                }

                // 2. Active Socket Zombie & Health Check
                const viableEndpoints = (this.endpoints || []).filter(e => e.enabled && e.status !== 'unauthorized');
                for (const ep of viableEndpoints) {
                    const sock = this.wsSockets.get(ep.id);
                    if (!sock) {
                        if (!ep._reconnectTimer && this._canProbeEndpoint(ep, false)) this.ensureWebSocket();
                        continue;
                    }

                    if (sock.readyState === WebSocket.CONNECTING) {
                        const connectingAge = now - (sock._createdAt || now);
                        if (connectingAge >= 4000 && !sock._hedgedRetrySpawned) {
                            sock._hedgedRetrySpawned = true;
                            const pastBootGrace = (now - (this._bootedAt || 0)) > 10000;
                            if (ep.gistId && (!ep.url || (pastBootGrace && (!ep._lastGistAutoCheck || (now - ep._lastGistAutoCheck > 3000))))) {
                                ep._lastGistAutoCheck = now;
                                this.syncEndpointFromGist(ep.id, false).then((r) => {
                                    if (!r || !r.changed) this._openEndpointWebSocket(ep, { replaceConnecting: true });
                                }).catch(() => {
                                    this._openEndpointWebSocket(ep, { replaceConnecting: true });
                                });
                            } else {
                                this._openEndpointWebSocket(ep, { replaceConnecting: true });
                            }
                        } else if (connectingAge > 20000) {
                            console.warn(`[MT5API] ⚠️ Stuck WebSocket handshake for '${ep.name}' (${Math.round(connectingAge / 1000)}s). Re-checking tunnel & reconnecting...`);
                            try {
                                sock.onclose = null;
                                sock.onerror = null;
                                sock.close();
                            } catch (_) {}
                            this.wsSockets.delete(ep.id);
                            if (this.ws === sock) this.ws = null;
                            if (ep.gistId) {
                                ep._lastGistAutoCheck = now;
                                this.syncEndpointFromGist(ep.id, false).catch(() => {}).finally(() => this.ensureWebSocket());
                            } else {
                                this.ensureWebSocket();
                            }
                        }
                    } else if (sock.readyState === WebSocket.OPEN) {
                        const lastActivity = sock._lastActivityTime || sock._connectedAt || now;
                        const silenceSec = (now - lastActivity) / 1000;

                        // If socket has been completely silent (no ticks, no pongs) for > 45s:
                        if (silenceSec > 45) {
                            console.warn(`[MT5API] ⚠️ Zombie socket detected for '${ep.name}' (${Math.round(silenceSec)}s silence). Forcing self-healing reconnect...`);
                            if (sock._pingTimer) {
                                clearInterval(sock._pingTimer);
                                sock._pingTimer = null;
                            }
                            try {
                                sock.onclose = null;
                                sock.onerror = null;
                                sock.close();
                            } catch (_) {}
                            this.wsSockets.delete(ep.id);
                            if (this.ws === sock) this.ws = null;
                            this.ensureWebSocket();
                        }
                    } else if (sock.readyState === WebSocket.CLOSING || sock.readyState === WebSocket.CLOSED) {
                        // Clean up closed socket and reconnect
                        if (sock._pingTimer) {
                            clearInterval(sock._pingTimer);
                            sock._pingTimer = null;
                        }
                        this.wsSockets.delete(ep.id);
                        if (this.ws === sock) this.ws = null;
                        if (this._canProbeEndpoint(ep, false)) this.ensureWebSocket();
                    }
                }

                // 3. Stalled Chart Stream Self-Healing
                // If there are active chart listeners but zero ticks received in > 5 seconds:
                if (this.tickListeners && this.tickListeners.size > 0) {
                    const tickSilence = (now - (this._lastTickReceivedTime || now)) / 1000;
                    if (tickSilence > 5) {
                        this.triggerSelfHealingTickRecovery();
                    }
                }
            }, 2500);
        }

        async executeSelfHealingWakeRoutine(isMajorWake = false) {
            if (this._isSelfHealing) return;
            this._isSelfHealing = true;
            this.wasDisconnected = true;
            console.log(`[MT5API] ⚡ Executing self-healing wake sequence (major: ${isMajorWake})...`);

            try {
                // 1. Terminate only closed/stalled sockets; preserve healthy active/connecting WebSockets
                let needReconnect = false;
                (this.endpoints || []).forEach(ep => {
                    if (!ep || !ep.enabled || ep.status === 'unauthorized') return;
                    this._resetEndpointBackoff(ep);
                    const sock = this.wsSockets.get(ep.id);
                    if (!sock || sock.readyState === WebSocket.CLOSING || sock.readyState === WebSocket.CLOSED) {
                        needReconnect = true;
                    } else if (sock.readyState === WebSocket.OPEN) {
                        const idleMs = Date.now() - (sock._lastActivityTime || sock._connectedAt || 0);
                        if (idleMs > 12000) needReconnect = true;
                    }
                });
                if (needReconnect) {
                    this.reconnectWebSocket();
                } else {
                    this.ensureWebSocket();
                }

                // 2. Fetch fresh accounts status from bridges
                try {
                    await this.syncAccounts(true);
                } catch (_) {}

                // 3. Sync positions, orders, Dynamic SL rules, and floating PnL immediately
                try {
                    await Promise.all([
                        this.fetchPositions(),
                        this.fetchOrders().catch(() => {}),
                        this.fetchDynamicSlRules()
                    ]);
                } catch (_) {}

                // 4. Trigger non-destructive chart recovery (seamless tick backfill; no white-screen wipe)
                this.refreshActiveChart(false);
            } finally {
                setTimeout(() => {
                    this._isSelfHealing = false;
                }, 1500);
            }
        }

        async triggerSelfHealingTickRecovery() {
            if (!this.endpoints || this.endpoints.length === 0 || !this.tickListeners || this.tickListeners.size === 0) return;
            const now = Date.now();
            if (this._isRecoveringTicks || this._fallbackTickInFlight || (now - (this._lastTickReceivedTime || 0) < 1800)) return;
            this._isRecoveringTicks = true;
            this._lastTickReceivedTime = this._lastTickReceivedTime || 0;
            this._lastTickRecoveryAttempt = now;

            try {
                // Group listeners by symbol + accountId so EVERY open chart gets ticks!
                const targets = new Map();
                this.tickListeners.forEach((info) => {
                    if (info && info.symbol) {
                        const key = `${info.symbol}_${info.accountId || ''}`;
                        if (!targets.has(key)) {
                            targets.set(key, { symbol: info.symbol, accountId: info.accountId, endpointId: info.endpointId });
                        }
                    }
                });

                for (const target of targets.values()) {
                    let targetAcc = null;
                    if (target.accountId && this.accounts) {
                        targetAcc = this.accounts.find(a => String(a.id) === String(target.accountId));
                    }
                    if (!targetAcc) targetAcc = this.getActiveAccount();
                    const ep = this.getEndpointForAccount(targetAcc ? targetAcc.id : null);
                    if (!ep || !ep.url || !ep.enabled || ep.status !== 'online') continue;

                    const accParam = targetAcc ? `&account_id=${encodeURIComponent(targetAcc.id)}` : '';
                    const url = `${ep.url}/api/tick?symbol=${encodeURIComponent(target.symbol)}&resolution=${encodeURIComponent(this.activeResolution || '1')}${accParam}`;
                    const res = await fetch(url, { headers: this.getReqHeaders(ep), signal: AbortSignal.timeout(4500) });
                    if (res.ok) {
                        const data = await res.json();
                        if (data && data.success) {
                            this._lastTickReceivedTime = Date.now();
                            const tickMsg = { type: 'tick', endpointId: ep ? ep.id : null, ...data };
                            this._dispatchTickToListeners(tickMsg, ep ? ep.id : null);
                        }
                    }
                }
            } catch (_) {
            } finally {
                this._isRecoveringTicks = false;
            }
        }

        _resetEndpointBackoff(ep) {
            if (!ep) return;
            ep._failCount = 0; ep._nextRetryAt = 0; ep._wsDnsVerified = false; ep._wsDnsCheckedAt = 0;
            if (typeof window !== 'undefined') window.TVMt5TunnelGuard?.invalidateDnsCache(ep.url);
        }
        async _checkQuickTunnelDns(ep, force = false) {
            const url = String(ep && ep.url || '');
            if (!url.includes('.trycloudflare.com') || typeof window === 'undefined') return { ok: true };
            if (!window.TVMt5TunnelGuard && typeof window.TVLazyLoadFeature === 'function') {
                try { await Promise.race([window.TVLazyLoadFeature('features/mt5_tunnel_guard.js?v=20261219tg4', { immediate: true }), new Promise(r => setTimeout(r, 800))]); } catch (_) {}
            }
            return window.TVMt5TunnelGuard ? window.TVMt5TunnelGuard.checkQuickTunnelDns(url, { force }) : { ok: true };
        }
        async _tryGistRecoverAccounts(ep) {
            const now = Date.now(), backoffMs = ep._gistErrBackoff || 3000;
            if (!ep.gistId || (ep._lastGistAutoCheck && (now - ep._lastGistAutoCheck <= backoffMs))) return null;
            ep._lastGistAutoCheck = now; ep._gistErrBackoff = Math.min(15000, Math.round(backoffMs * 1.5));
            try {
                const syncRes = await this.syncEndpointFromGist(ep.id, false);
                if (syncRes && syncRes.success && syncRes.changed) {
                    console.log(`[MT5API] ✨ Discovered rotated tunnel URL for '${ep.name}'. Retrying accounts fetch...`);
                    const retryStart = performance.now();
                    const retryRes = await fetch(`${ep.url}/api/accounts`, { headers: this.getReqHeaders(ep), signal: AbortSignal.timeout(8000) });
                    if (retryRes.status === 401) { ep.status = 'unauthorized'; ep.error = '401 Unauthorized: Invalid or missing API key'; return { ep, data: null, error: ep.error }; }
                    if (retryRes.ok) {
                        const retryData = await retryRes.json();
                        ep.ping = Math.round(performance.now() - retryStart);
                        ep.status = 'online'; ep.error = null; ep._gistErrBackoff = 3000; this._resetEndpointBackoff(ep);
                        ep.hasAccounts = Array.isArray(retryData.accounts) && retryData.accounts.length > 0;
                        return { ep, data: retryData };
                    }
                }
            } catch (autoErr) { console.warn(`[MT5API] Gist auto-heal failed for '${ep.name}':`, autoErr.message); }
            return null;
        }
        _noteEndpointFailure(ep, errMsg = '') {
            if (!ep) return;
            ep._failCount = Math.min(8, Number(ep._failCount || 0) + 1);
            const steps = [3000, 6000, 10000, 15000, 22000, 30000];
            let delay = steps[Math.min(ep._failCount - 1, steps.length - 1)];
            if (typeof document !== 'undefined' && document.hidden) delay = Math.min(45000, delay * 2);
            ep._nextRetryAt = Date.now() + delay;
            if (ep.status !== 'unauthorized') { ep.status = 'offline'; ep.error = errMsg; }
        }
        _canProbeEndpoint(ep, force = false) {
            return Boolean(ep && ep.enabled && ep.status !== 'unauthorized' && (force || !ep._nextRetryAt || Date.now() >= ep._nextRetryAt));
        }
        _canFetchResource(ep, accId = null, opts = {}) {
            const g = typeof window !== 'undefined' ? window.TVMt5TunnelGuard : null;
            if (g && g.canFetchEndpointResource) return g.canFetchEndpointResource(this, ep, accId, opts);
            return Boolean(ep && ep.enabled && ep.url && ep.status === 'online');
        }

        _fetchAccountsWithHedge(ep, totalTimeoutMs = 9500, hedgeAfterMs = 2800) {
            const url = `${ep.url}/api/accounts`;
            if (typeof AbortController === 'undefined') {
                const tStart = performance.now();
                return fetch(url, { headers: this.getReqHeaders(ep), signal: AbortSignal.timeout(totalTimeoutMs) })
                    .then(res => ({ res, start: tStart }));
            }

            return new Promise((resolve, reject) => {
                let settled = false;
                let inflight = 0;
                let lastErr = null;
                const ctrls = [];
                let hedgeTimer = null;
                let maxTimer = null;

                const cleanup = () => {
                    if (hedgeTimer) { clearTimeout(hedgeTimer); hedgeTimer = null; }
                    if (maxTimer) { clearTimeout(maxTimer); maxTimer = null; }
                };

                const finishWin = (res, startTs, winCtrl) => {
                    if (settled) return;
                    settled = true;
                    cleanup();
                    for (const c of ctrls) {
                        if (c !== winCtrl) {
                            try { c.abort(); } catch (_) {}
                        }
                    }
                    resolve({ res, start: startTs });
                };

                const finishFail = (err) => {
                    if (settled) return;
                    settled = true;
                    cleanup();
                    for (const c of ctrls) {
                        try { c.abort(); } catch (_) {}
                    }
                    reject(err || new Error('signal timed out'));
                };

                const launchAttempt = () => {
                    if (settled) return;
                    const ctrl = new AbortController();
                    ctrls.push(ctrl);
                    inflight++;
                    const attemptStart = performance.now();
                    fetch(url, {
                        headers: this.getReqHeaders(ep),
                        cache: 'no-store',
                        signal: ctrl.signal
                    }).then(res => {
                        inflight--;
                        finishWin(res, attemptStart, ctrl);
                    }).catch(err => {
                        inflight--;
                        if (settled) return;
                        lastErr = err;
                        if (inflight === 0) {
                            finishFail(lastErr);
                        }
                    });
                };

                launchAttempt();
                const effHedge = (ep && ep.status === 'online' && !(ep._failCount > 0)) ? hedgeAfterMs : 0;
                if (effHedge > 0 && effHedge < totalTimeoutMs - 500) {
                    hedgeTimer = setTimeout(() => {
                        hedgeTimer = null;
                        if (!settled) launchAttempt();
                    }, effHedge);
                }
                maxTimer = setTimeout(() => {
                    finishFail(lastErr || new Error('signal timed out'));
                }, totalTimeoutMs);
            });
        }

        // --- Parallel Multi-Bridge Account Sync ---
        _mergeBridgeAccountRecord(ep, acc) {
            const isPaused = this.isAccountPaused(acc.id);
            const accSrv = String(acc.server || '').trim().toLowerCase();
            const oldAcc = (this.accounts || []).find(a => String(a.id) === String(acc.id))
                || (this.accounts || []).find(a => String(a.login) === String(acc.login) && (!accSrv || !a.server || String(a.server).trim().toLowerCase() === accSrv));
            const keepPositions = (oldAcc && Array.isArray(oldAcc.positions) && oldAcc.positions.length > 0)
                ? oldAcc.positions
                : (Array.isArray(acc.positions) ? acc.positions : []);
            const keepOrders = (oldAcc && Array.isArray(oldAcc.orders) && oldAcc.orders.length > 0)
                ? oldAcc.orders
                : (Array.isArray(acc.orders) ? acc.orders : []);
            return {
                ...acc,
                async_bridge: acc.async_bridge ?? (oldAcc ? oldAcc.async_bridge : null) ?? null,
                endpointId: ep.id,
                endpointName: ep.name,
                endpointUrl: ep.url,
                endpointApiKey: ep.apiKey,
                is_paused: isPaused,
                is_connected: Boolean(acc.is_connected && !isPaused && ep.status === 'online'),
                positions: keepPositions,
                orders: keepOrders,
                has_password: Boolean(acc.has_password),
                has_dpapi: Boolean(acc.has_dpapi),
                has_native_vault: Boolean(acc.has_native_vault && acc.is_connected),
                survives_reboot: Boolean(acc.survives_reboot || acc.has_dpapi || (acc.has_native_vault && acc.is_connected)),
                is_verified: Boolean(acc.is_connected && !isPaused && ep.status === 'online'),
                auth_mode: acc.auth_mode || (acc.has_dpapi ? 'dpapi_vaulted' : (acc.is_connected ? 'mt5_native_vault' : 'awaiting_credentials')),
                auth_label: acc.auth_label || (acc.has_dpapi ? 'Bridge Secured (DPAPI)' : (acc.is_connected ? 'Official MT5 Saved' : 'Awaiting Password'))
            };
        }

        async syncAccounts(force = false, opts = {}) {
            if (this._activeSyncPromise) return this._activeSyncPromise;
            if (!opts?.bypassCooldown && this._lastSyncAccountsOkAt && (Date.now() - this._lastSyncAccountsOkAt) < (force ? 1200 : 4000) && this.accounts?.length) return;
            return (this._activeSyncPromise = this._runSyncAccounts(force).finally(() => { this._activeSyncPromise = null; }));
        }

        async _runSyncAccounts(force = false) {
            await this.ensureSecretsDecrypted();
            const enabledEndpoints = (this.endpoints || []).filter(e => e.enabled);
            if (enabledEndpoints.length === 0) {
                this.isConnected = false;
                this.accounts = [];
                this.notifyAccountListeners();
                return;
            }

            const fetchPromises = enabledEndpoints.map(async (ep) => {
                if (!force && ep.status === 'unauthorized') return { ep, data: null, error: ep.error };
                if (!this._canProbeEndpoint(ep, force)) return { ep, data: null, error: ep.error };
                if (!force && ep.status !== 'online' && String(ep.url || '').includes('.trycloudflare.com')) {
                    const dns = await this._checkQuickTunnelDns(ep, false);
                    if (dns && dns.nxdomain) {
                        const recovered = await this._tryGistRecoverAccounts(ep);
                        if (recovered) return recovered;
                        this._noteEndpointFailure(ep, 'Quick Tunnel DNS offline (NXDOMAIN)');
                        return { ep, data: null, error: ep.error };
                    }
                }
                const wsSock = this.wsSockets ? this.wsSockets.get(ep.id) : null;
                const wsHealthy = Boolean(wsSock && wsSock.readyState === WebSocket.OPEN && (Date.now() - (wsSock._lastActivityTime || wsSock._connectedAt || 0)) < 10000);
                try {
                    const { res, start } = await this._fetchAccountsWithHedge(ep, 9500, 2800);
                    if (res.status === 401) { ep.status = 'unauthorized'; ep.error = '401 Unauthorized: Invalid or missing API key'; console.warn(`[MT5API] ⚠️ Bridge '${ep.name}' rejected API key (401 Unauthorized).`); return { ep, data: null, error: ep.error }; }
                    if (!res.ok) throw window.TVMt5TunnelGuard?.makeHttpErr?.(ep, res.status) || new Error(`HTTP ${res.status}`);
                    const data = await res.json();
                    ep.ping = Math.round(performance.now() - start); ep.status = 'online'; ep.error = null; ep._gistErrBackoff = 3000; this._resetEndpointBackoff(ep);
                    ep.hasAccounts = Array.isArray(data.accounts) && data.accounts.length > 0;
                    return { ep, data };
                } catch (err) {
                    if (wsHealthy) {
                        ep.status = 'online'; this._resetEndpointBackoff(ep);
                        const cachedForEp = (this.accounts || []).filter(a => a.endpointId === ep.id);
                        if (cachedForEp.length > 0) return { ep, data: { accounts: cachedForEp, active_account_id: this.activeAccountId }, preservedWs: true };
                    }
                    if (typeof window !== 'undefined') window.TVMt5TunnelGuard?.invalidateDnsCache(ep.url);
                    const recovered = await this._tryGistRecoverAccounts(ep);
                    if (recovered) return recovered;
                    this._noteEndpointFailure(ep, err.message);
                    if (force && !err?._tgLogged) console.warn(`[MT5API] Endpoint '${ep.name}' sync error:`, err.message);
                    return { ep, data: null, error: err.message };
                }
            });

            const results = await Promise.allSettled(fetchPromises);
            const allAccounts = [];
            let anyOnline = false;
            let primaryActiveId = null;

            for (const r of results) {
                if (r.status === 'fulfilled' && r.value) {
                    const { ep, data } = r.value;
                    if (data && Array.isArray(data.accounts)) {
                        anyOnline = true;
                        if (ep.id === this.activeEndpointId && data.active_account_id) {
                            primaryActiveId = data.active_account_id;
                        }
                        const accountsList = data.accounts || [];
                        accountsList.forEach(acc => {
                            allAccounts.push(this._mergeBridgeAccountRecord(ep, acc));
                        });
                    } else if (ep && ep.status !== 'unauthorized') {
                        // Bridge is offline/reconnecting: preserve existing cached accounts for this bridge
                        // as standby (is_connected: false) unless the bridge is unauthorized!
                        const cachedForEp = (this.accounts || []).filter(a => a.endpointId === ep.id);
                        cachedForEp.forEach(acc => {
                            allAccounts.push({
                                ...acc,
                                endpointId: ep.id,
                                endpointName: ep.name,
                                endpointUrl: ep.url,
                                endpointApiKey: ep.apiKey,
                                is_connected: false
                            });
                        });
                    }
                }
            }

            // Merge in local client vault accounts if not present in any bridge report,
            // and attach local vault metadata to matching bridge accounts
            const localVault = this.getClientVault();
            if (localVault && Array.isArray(localVault)) {
                localVault.forEach(v => {
                    const vLogin = String(v.login || '').trim();
                    const vServer = String(v.server || '').trim();
                    if (!vLogin) return;
                    const bridgeMatches = allAccounts.filter(a => String(a.login || '').trim() === vLogin && this.isServerMatch(a.server, vServer));

                    if (bridgeMatches.length > 0) {
                        bridgeMatches.forEach(bm => {
                            const isLiveConnected = Boolean(bm.is_connected || bm.is_verified);
                            if (isLiveConnected && v.verification_failed) {
                                v.verification_failed = false;
                                v.last_error = null;
                                v.is_verified = true;
                                try {
                                    localStorage.setItem('mt5_client_vault', JSON.stringify(localVault));
                                } catch (_) {}
                            }
                            const isRejected = Boolean(v.verification_failed && !isLiveConnected);
                            const isStaged = Boolean((v.staged_offline || v.is_verified === false) && !isLiveConnected && !isRejected);

                            bm.has_local_vault = true;
                            bm.is_local_vault_verified = !isStaged && !isRejected;
                            bm.is_staged_offline = isStaged;
                            bm.is_verification_failed = isRejected;
                            bm.last_error = isRejected ? (v.last_error || 'Broker rejected credentials') : (isLiveConnected ? null : bm.last_error);
                            if (isRejected && !bm.has_dpapi && !bm.has_native_vault) {
                                bm.auth_mode = 'local_rejected';
                                bm.auth_label = '❌ Rejected by Broker';
                            }
                        });
                    } else {
                        allAccounts.push({
                            id: `local_${vLogin}_${vServer}`,
                            login: Number(vLogin) || vLogin,
                            server: v.server || '',
                            nickname: v.nickname || `MT5 ${vLogin}`,
                            is_connected: false,
                            is_paused: false,
                            has_local_vault: true,
                            is_local_vault_verified: !isStaged && !isRejected,
                            is_staged_offline: isStaged && !isRejected,
                            is_verification_failed: isRejected,
                            last_error: isRejected ? (v.last_error || 'Broker rejected credentials') : null,
                            is_verified: false,
                            has_password: true,
                            has_dpapi: false,
                            has_native_vault: false,
                            survives_reboot: false,
                            auth_mode: isRejected ? 'local_rejected' : (isStaged ? 'local_staged_offline' : 'local_vaulted'),
                            auth_label: isRejected ? '❌ Rejected by Broker' : (isStaged ? 'Staged Offline (Unverified)' : 'Local Vaulted'),
                            balance: 0,
                            equity: 0,
                            currency: 'USD',
                            endpointId: v.endpointId || (Array.isArray(v.targetEndpoints) ? v.targetEndpoints[0] : null) || 'local',
                            endpointName: 'Local Browser Vault'
                        });
                    }
                });
            }

            const wasPreviouslyConnected = this.isConnected;
            this.accounts = allAccounts;
            this.isConnected = anyOnline;
            if (anyOnline) this._lastSyncAccountsOkAt = Date.now();
            this._initialSyncCompleted = true;
            if (Array.isArray(this._accountsReadyWaiters)) {
                const waiters = this._accountsReadyWaiters.splice(0);
                waiters.forEach(fn => { try { fn(this.accounts); } catch (_) {} });
            }
            if (typeof this._resolveAccountsReady === 'function') {
                this._resolveAccountsReady(this.accounts);
                this._resolveAccountsReady = null;
            }

            // Resolve active account for THIS tab: chart broker exchange + per-tab pinned account always win over global backend active_account_id
            const prevAccId = this.activeAccountId;
            this.activeAccountId = this._resolveTabActiveAccountId(primaryActiveId);
            if (String(this.activeAccountId || '') !== String(prevAccId || '')) {
                const resolvedAcc = this.getActiveAccount();
                this.positions = (resolvedAcc && Array.isArray(resolvedAcc.positions))
                    ? resolvedAcc.positions.filter(p => !p.account_id || String(p.account_id) === String(resolvedAcc.id))
                    : [];
                this.orders = (resolvedAcc && Array.isArray(resolvedAcc.orders))
                    ? resolvedAcc.orders.filter(o => !o.account_id || String(o.account_id) === String(resolvedAcc.id))
                    : [];
                this.notifyPositionListeners(this.positions);
                this.notifyOrderListeners(this.orders);
            }

            // Cache accounts to localStorage (throttled when unchanged/background to avoid cross-tab StorageEvent IPC)
            try {
                this._saveAccountsCache?.(false);
                if (typeof configurationData !== 'undefined' && typeof window.getExchangesConfig === 'function') {
                    configurationData.exchanges = window.getExchangesConfig();
                }
            } catch (_) {}

            // Auto-Connect & Auto-Refresh: When connection is established/restored, auto-sync open chart & quotes!
            const prevConnectedCount = this._lastConnectedCount || 0;
            const curConnectedCount = (this.accounts || []).filter(a => a.is_connected).length;
            this._lastConnectedCount = curConnectedCount;

            if ((!wasPreviouslyConnected && anyOnline) || (curConnectedCount > prevConnectedCount)) {
                const onlineBridges = enabledEndpoints.filter(e => e.status === 'online').length;
                console.log(`[MT5API] ✓ Bridge Fleet Connected (${onlineBridges} bridge online, ${curConnectedCount} accounts active)! Auto-syncing live chart & quotes...`);
                this._lastChartResetAt = 0;
                this.ensureWebSocket();
                this.refreshActiveChart(false, { bypassCooldown: true });
            } else if (anyOnline && curConnectedCount > 0 && typeof window !== 'undefined' && window.TVMt5TunnelGuard && !window.TVMt5TunnelGuard.hasRenderedChartBars()) {
                window.TVMt5TunnelGuard.onBridgeOnlineTransition(this, {});
            }

            const jr = (!wasPreviouslyConnected && anyOnline) || (curConnectedCount > prevConnectedCount);
            this._afterChartReady(() => {
                const t = Date.now();
                if (!this._allSymbols && !this._loadingSymbolsPromise && anyOnline) this.loadAllSymbolsCache();
                if (jr || !this._lastPreloadAt || (t - this._lastPreloadAt) > 15000) { this._lastPreloadAt = t; this.preloadAllAccountsData(); this.checkAndAutoHealLocalVaults().catch(() => {}); }
                if (this.activeAccountId && (jr || !this._lastPostSyncStateAt || (t - this._lastPostSyncStateAt) > 10000)) { this._lastPostSyncStateAt = t; this.fetchPositions(this.activeAccountId); this.fetchOrders(this.activeAccountId).catch(() => {}); this.fetchDynamicSlRules(this.activeAccountId).catch(() => {}); }
            });

            // Sync positions immediately from matched active account cache before network fetch resolves
            const curActiveSync = this.getActiveAccount();
            if (curActiveSync && Array.isArray(curActiveSync.positions) && curActiveSync.positions.length > 0) {
                this.positions = [...curActiveSync.positions];
                this.notifyPositionListeners(this.positions);
            }

            this.notifyAccountListeners();
        }

        _afterChartReady(fn, maxWaitMs = 2200) {
            if (typeof window === 'undefined' || window.__tvChartReady) {
                try { fn(); } catch (_) {}
                return;
            }
            let done = false;
            const run = () => {
                if (done) return;
                done = true;
                clearTimeout(tid);
                try { fn(); } catch (_) {}
            };
            const tid = setTimeout(run, maxWaitMs);
            window.addEventListener('tv:chartReady', run, { once: true });
        }

        _isChartModelReady(chartArg = null) {
            if (typeof window === 'undefined' || !window.tvWidget || window.__tvChartReady === false) return false;
            let chart = chartArg;
            try {
                if (!chart && typeof window.tvWidget.activeChart === 'function') chart = window.tvWidget.activeChart();
                return Boolean(chart && chart._chartWidget && typeof chart._chartWidget.model === 'function' && chart._chartWidget.model());
            } catch (_) {
                return false;
            }
        }

        async refreshActiveChart(forceReset = false, opts = {}) {
            if (typeof window !== 'undefined' && window.TVBarReplay?.isActive?.()) return;
            let chart = null, currentSymbol = null;
            if (window.tvWidget && typeof window.tvWidget.activeChart === 'function') {
                try { chart = window.tvWidget.activeChart(); currentSymbol = chart && typeof chart.symbol === 'function' ? chart.symbol() : null; } catch (_) {}
            }
            if ((typeof window !== 'undefined' && window.__tvChartReady === false) || !chart || !currentSymbol || !this._isChartModelReady(chart)) {
                if ((this.isConnected || forceReset || (opts && opts.bypassCooldown)) && !this._deferredChartRefreshQueued) {
                    this._deferredChartRefreshQueued = true;
                    this._afterChartReady(() => { this._deferredChartRefreshQueued = false; this.refreshActiveChart(forceReset, opts); }, 4000);
                }
                return;
            }
            const cleanTicker = currentSymbol.split(':').pop().toUpperCase().trim();
            const activeAcc = this.getActiveAccount(), brokerExchange = this.getCleanBrokerExchange(activeAcc);
            const isMt5 = this.isMt5Symbol(cleanTicker) || currentSymbol.startsWith('MT5:') || (brokerExchange && currentSymbol.includes(brokerExchange));
            if (!isMt5) return;
            this.ensureWebSocket();
            let chartHasRenderedBars = false;
            try {
                const bars = chart._chartWidget?.model?.()?.mainSeries?.()?.bars?.();
                if (bars && typeof bars.size === 'function' && bars.size() > 0) chartHasRenderedBars = true;
            } catch (_) {}
            let curRes = this.activeResolution || '1';
            try { const r = typeof chart.resolution === 'function' && chart.resolution(); if (r) curRes = r; } catch (_) {}
            const unifiedKey = `${cleanTicker}_${curRes}`, altUnifiedKey = `${cleanTicker}_${this.activeResolution || curRes}`;
            const lastBarObj = window._tvLastBar && (window._tvLastBar[unifiedKey] || window._tvLastBar[altUnifiedKey]);
            const hasBar = chartHasRenderedBars || !!lastBarObj;
            const pendingStitch = Boolean(window._tvPendingTailStitch && (window._tvPendingTailStitch[unifiedKey] || window._tvPendingTailStitch[altUnifiedKey] || Object.keys(window._tvPendingTailStitch).some(k => k.endsWith(`_${cleanTicker}_${curRes}`) && window._tvPendingTailStitch[k])));
            const isSeverelyStaleBar = Boolean(hasBar && lastBarObj && lastBarObj.time && ((Date.now() - Number(lastBarObj.time)) > 3600 * 1000));
            if (!chartHasRenderedBars || !hasBar || pendingStitch || (forceReset && isSeverelyStaleBar)) {
                const nowMs = Date.now(), bypass = Boolean(opts && opts.bypassCooldown);
                if (!bypass && this._lastChartResetAt && (nowMs - this._lastChartResetAt) < 5000) return;
                if (this.isConnected || chartHasRenderedBars) this._lastChartResetAt = nowMs;
                if (window._tvPendingTailStitch) {
                    delete window._tvPendingTailStitch[unifiedKey];
                    delete window._tvPendingTailStitch[altUnifiedKey];
                    for (const k of Object.keys(window._tvPendingTailStitch)) if (k.endsWith(`_${cleanTicker}_${curRes}`)) delete window._tvPendingTailStitch[k];
                }
                if (!chartHasRenderedBars) {
                    console.log(`[MT5API] 🔄 Recovering empty/error chart for ${currentSymbol} cleanly via series re-mount...`);
                    this.recoverEmptyChartSeries(chart, currentSymbol, curRes);
                } else {
                    console.log(`[MT5API] 🔄 ${pendingStitch ? 'Stitching offline Parquet tail with live MT5' : 'Refreshing stale chart'} for ${currentSymbol} via resetData()...`);
                    try {
                        if (typeof chart.resetData === 'function') chart.resetData();
                        else if (typeof chart.setSymbol === 'function' && this._isChartModelReady(chart)) Promise.resolve(chart.setSymbol(currentSymbol)).catch(() => {});
                    } catch (_) {}
                }
            } else {
                this.triggerSelfHealingTickRecovery();
                if (this.activeAccountId) this.fetchPositions(this.activeAccountId).catch(() => {});
            }
        }

        schedulePendingStitchRetry(attempt = 0) {
            if (typeof window === 'undefined') return;
            const delays = [5000, 10000, 20000];
            if (attempt >= delays.length) return;
            if (this._pendingStitchRetryTimer) {
                clearTimeout(this._pendingStitchRetryTimer);
                this._pendingStitchRetryTimer = null;
            }
            this._pendingStitchRetryTimer = setTimeout(() => {
                this._pendingStitchRetryTimer = null;
                const pendMap = window._tvPendingTailStitch;
                if (!pendMap || Object.keys(pendMap).length === 0) return;
                this.refreshActiveChart(false);
                if (window._tvPendingTailStitch && Object.keys(window._tvPendingTailStitch).length > 0) {
                    this.schedulePendingStitchRetry(attempt + 1);
                }
            }, delays[attempt]);
        }

        async fetchBridgeBuildInfo() {
            try {
                const ep = this.getActiveEndpoint();
                if (!ep || !ep.enabled || !ep.url || !ep.apiKey || ep.status === 'unauthorized') {
                    this.bridgeBuildInfo = null;
                    return null;
                }
                const res = await fetch(`${String(ep.url).replace(/\/+$/, '')}/api/fleet/status`, {
                    headers: this.getReqHeaders(ep),
                    signal: AbortSignal.timeout(5000)
                });
                if (!res.ok) {
                    if (res.status === 401 || res.status === 403 || res.status === 404) {
                        this.bridgeBuildInfo = null;
                    }
                    return this.bridgeBuildInfo;
                }
                const data = await res.json();
                if (data && data.bridge_build) {
                    this.bridgeBuildInfo = { ...data.bridge_build, endpointId: ep.id, updatedAt: Date.now() };
                    if (typeof window !== 'undefined') {
                        window.dispatchEvent(new CustomEvent('mt5_bridge_build_update', { detail: this.bridgeBuildInfo }));
                    }
                }
                return this.bridgeBuildInfo;
            } catch (_) {
                return this.bridgeBuildInfo;
            }
        }

        recoverEmptyChartSeries(chartArg = null, symArg = null, resArg = null) {
            if (typeof window === 'undefined' || !window.tvWidget || window.__tvChartReady === false || window.TVBarReplay?.isActive?.()) return;
            let chart = chartArg;
            try {
                if (!chart && typeof window.tvWidget.activeChart === 'function') chart = window.tvWidget.activeChart();
            } catch (_) {}
            if (!chart || !this._isChartModelReady(chart)) return;

            let curSym = symArg;
            let curRes = resArg || this.activeResolution || '5';
            try {
                if (!curSym && typeof chart.symbol === 'function') curSym = chart.symbol();
                if (!resArg && typeof chart.resolution === 'function') curRes = chart.resolution() || curRes;
            } catch (_) {}
            if (!curSym) return;

            const hasBarsRendered = () => {
                try {
                    const ms = chart._chartWidget?.model?.()?.mainSeries?.();
                    const bars = ms && typeof ms.bars === 'function' ? ms.bars() : null;
                    return Boolean(bars && typeof bars.size === 'function' && bars.size() > 0);
                } catch (_) { return false; }
            };

            if (!hasBarsRendered() && typeof window !== 'undefined' && window._tvLastBar) {
                const clean = String(curSym).split(':').pop().toUpperCase().trim();
                delete window._tvLastBar[`${clean}_${curRes}`];
                for (const k of Object.keys(window._tvLastBar)) {
                    if (k.endsWith(`_${clean}_${curRes}`)) delete window._tvLastBar[k];
                }
            }
            try {
                if (typeof window.tvWidget.resetCache === 'function') window.tvWidget.resetCache();
            } catch (_) {}

            try {
                if (typeof chart.setSymbol === 'function' && this._isChartModelReady(chart)) {
                    Promise.resolve(chart.setSymbol(curSym, () => {
                        try { if (typeof chart.resetData === 'function') chart.resetData(); } catch (_) {}
                    })).catch(() => {});
                }
            } catch (_) {}

            // TradingView ignores setSymbol when the exact same symbol is already in SeriesError ('!') state;
            // toggling resolution once cleanly re-subscribes and clears 'Unknown subscription'.
            if (!this._seriesNudgePending) {
                this._seriesNudgePending = true;
                setTimeout(() => {
                    this._seriesNudgePending = false;
                    if (hasBarsRendered() || !this._isChartModelReady(chart)) return;
                    try {
                        const tmpRes = String(curRes) === '1' ? '5' : '1';
                        if (typeof chart.setResolution === 'function') {
                            Promise.resolve(chart.setResolution(tmpRes, () => {
                                setTimeout(() => {
                                    if (!this._isChartModelReady(chart)) return;
                                    try { Promise.resolve(chart.setResolution(curRes)).catch(() => {}); } catch (_) {}
                                }, 80);
                            })).catch(() => {});
                        } else if (typeof chart.resetData === 'function') {
                            chart.resetData();
                        }
                    } catch (_) {}
                }, 650);
            }
        }

        startSymbolSyncWatcher(symbol, resolution, accountId = null) {
            const cleanSym = String(symbol || '').split(':').pop().trim();
            if (!cleanSym) return;
            const targetId = accountId || this.activeAccountId;
            const watcherKey = `${cleanSym}_${resolution}_${targetId || ''}`;
            if (this._symbolSyncWatcherTimer && this._symbolSyncWatcherKey === watcherKey) {
                return; // Already actively polling this exact empty symbol
            }
            if (this._symbolSyncWatcherTimer) {
                clearInterval(this._symbolSyncWatcherTimer);
                this._symbolSyncWatcherTimer = null;
            }
            this._symbolSyncWatcherKey = watcherKey;

            const getAcc = () => (this.accounts || []).find(a => String(a.id) === String(targetId)) || this.getActiveAccount();
            if (window.MT5UI && typeof window.MT5UI.showChartSyncingBanner === 'function') {
                window.MT5UI.showChartSyncingBanner({ acc: getAcc(), symbol: cleanSym, resolution, attempt: 0 });
            }

            let attempts = 0;
            const maxAttempts = 45; // 45 * 2s = 90s auto-healing window
            this._symbolSyncWatcherTimer = setInterval(async () => {
                if (typeof document !== 'undefined' && document.hidden) return;
                attempts++;
                const curChartSym = this.activeSymbol ? String(this.activeSymbol).split(':').pop().trim() : cleanSym;
                if (curChartSym.toUpperCase() !== cleanSym.toUpperCase()) {
                    clearInterval(this._symbolSyncWatcherTimer);
                    this._symbolSyncWatcherTimer = null;
                    this._symbolSyncWatcherKey = null;
                    return;
                }

                try {
                    const nowSec = Math.floor(Date.now() / 1000);
                    const bars = await this.fetchBars(cleanSym, resolution, nowSec - 86400 * 7, nowSec + 120, 300, targetId);
                    if (Array.isArray(bars) && bars.length > 0) {
                        clearInterval(this._symbolSyncWatcherTimer);
                        this._symbolSyncWatcherTimer = null;
                        this._symbolSyncWatcherKey = null;
                        console.log(`[MT5API] ✨ Broker history arrived for ${cleanSym} (${bars.length} bars) after ${attempts} polls. Rendering chart...`);
                        if (window.MT5UI && typeof window.MT5UI.showChartConnectedBanner === 'function') {
                            window.MT5UI.showChartConnectedBanner(getAcc());
                        }
                        this.recoverEmptyChartSeries();
                        return;
                    }
                } catch (_) {}

                if (attempts >= maxAttempts) {
                    clearInterval(this._symbolSyncWatcherTimer);
                    this._symbolSyncWatcherTimer = null;
                    this._symbolSyncWatcherKey = null;
                    if (window.MT5UI && typeof window.MT5UI.showChartConnectionErrorBanner === 'function') {
                        window.MT5UI.showChartConnectionErrorBanner(getAcc(), `No historical bars returned yet for ${cleanSym}. Click Settings or reload when market opens.`);
                    }
                } else if (window.MT5UI && typeof window.MT5UI.showChartSyncingBanner === 'function') {
                    window.MT5UI.showChartSyncingBanner({ acc: getAcc(), symbol: cleanSym, resolution, attempt: attempts });
                }
            }, 2000);
        }

        startAccountConnectingWatcher(accountId = null) {
            const targetId = accountId || this.activeAccountId;
            const findAcc = () => (this.accounts || []).find(a => String(a.id) === String(targetId) || String(a.login) === String(targetId));
            let acc = findAcc();
            if (!acc) return;

            if (acc.is_connected) {
                if (window.MT5UI && typeof window.MT5UI.showChartConnectedBanner === 'function') {
                    window.MT5UI.showChartConnectedBanner(acc);
                }
                return;
            }

            if (window.MT5UI && typeof window.MT5UI.showChartConnectingBanner === 'function') {
                window.MT5UI.showChartConnectingBanner(acc);
            }

            if (this._accountConnectingWatcherTimer) {
                clearInterval(this._accountConnectingWatcherTimer);
                this._accountConnectingWatcherTimer = null;
            }

            let attempts = 0;
            const maxAttempts = 18; // 18 * 2.5s = 45s max
            this._accountConnectingWatcherTimer = setInterval(async () => {
                attempts++;
                const watchEp = this.getEndpointForAccount(targetId);
                if (watchEp && watchEp.status === 'offline') {
                    clearInterval(this._accountConnectingWatcherTimer); this._accountConnectingWatcherTimer = null;
                    return;
                }
                try { await this.syncAccounts(false); } catch (_) {}

                acc = findAcc();
                const isNowConnected = Boolean(acc && acc.is_connected);
                const isFailed = Boolean(acc && (acc.is_verification_failed || acc.auth_mode === 'local_rejected'));

                if (isNowConnected) {
                    clearInterval(this._accountConnectingWatcherTimer);
                    this._accountConnectingWatcherTimer = null;
                    console.log(`[MT5API] ✨ Auto-healer: Account #${acc.login} (${acc.server}) is now CONNECTED! Resuming live stream...`);
                    if (window.MT5UI && typeof window.MT5UI.showChartConnectedBanner === 'function') {
                        window.MT5UI.showChartConnectedBanner(acc);
                    }
                    this.refreshActiveChart(false);
                    this.notifyAccountListeners();
                    return;
                }

                if (isFailed || attempts >= maxAttempts) {
                    clearInterval(this._accountConnectingWatcherTimer);
                    this._accountConnectingWatcherTimer = null;
                    if (window.MT5UI && typeof window.MT5UI.showChartConnectionErrorBanner === 'function') {
                        window.MT5UI.showChartConnectionErrorBanner(acc, isFailed ? (acc.last_error || 'Broker rejected credentials') : 'Connection timed out. Check MT5 terminal.');
                    }
                }
            }, 2500);
        }

        getActiveAccount() {
            if (!this.activeAccountId && this.accounts.length > 0) {
                const firstConnectedWithBal = this.accounts.find(a => a.is_connected && !a.is_paused && Number(a.balance || 0) > 0);
                const firstConnected = this.accounts.find(a => a.is_connected && !a.is_paused);
                return firstConnectedWithBal || firstConnected || this.accounts[0];
            }
            const direct = this.accounts.find(a => a.id === this.activeAccountId);
            if (direct) {
                const directEp = direct.endpointId ? this.endpoints.find(e => e.id === direct.endpointId) : null;
                const isDirectEpOffline = !directEp || !directEp.enabled || directEp.status === 'offline';
                const directBal = Number(direct.balance || 0);

                // If direct active account is disconnected/offline, OR has zero balance while an online sibling has positive balance
                const accLogin = String(direct.login || '').trim();
                const accServer = (direct.server || '').trim().toLowerCase();
                if (accLogin) {
                    const siblingWithBal = this.accounts.find(a => 
                        String(a.login || '').trim() === accLogin &&
                        (a.server || '').trim().toLowerCase() === accServer &&
                        (a.endpointId !== direct.endpointId || a.id !== direct.id) &&
                        a.is_connected &&
                        !a.is_paused &&
                        Number(a.balance || 0) > 0 &&
                        (() => {
                            const sEp = this.endpoints.find(e => e.id === a.endpointId);
                            return sEp && sEp.enabled && sEp.status !== 'offline';
                        })()
                    );
                    if (siblingWithBal && (directBal === 0 || !direct.is_connected || isDirectEpOffline)) {
                        return siblingWithBal;
                    }
                    if (!direct.is_connected || isDirectEpOffline) {
                        const onlineSibling = this.accounts.find(a => 
                            String(a.login || '').trim() === accLogin &&
                            (a.server || '').trim().toLowerCase() === accServer &&
                            (a.endpointId !== direct.endpointId || a.id !== direct.id) &&
                            a.is_connected &&
                            !a.is_paused &&
                            (() => {
                                const sEp = this.endpoints.find(e => e.id === a.endpointId);
                                return sEp && sEp.enabled && sEp.status !== 'offline';
                            })()
                        );
                        if (onlineSibling) {
                            return onlineSibling;
                        }
                    }
                }
                return direct;
            }
            return null;
        }

        getCleanBrokerExchange(acc = null) {
            const target = acc || this.getActiveAccount();
            if (!target) return 'MT5';
            const raw = `${target.server || ''} ${target.broker_name || ''} ${target.nickname || ''}`.toUpperCase();
            if (raw.includes('EXNESS')) return 'EXNESS';
            if (raw.includes('DERIV')) return 'DERIV';
            if (raw.includes('FTMO')) return 'FTMO';
            if (raw.includes('METAQUOTES')) return 'METAQUOTES';
            if (raw.includes('ICMARKET') || raw.includes('IC MARKET')) return 'IC MARKETS';
            if (raw.includes('PEPPERSTONE')) return 'PEPPERSTONE';
            if (raw.includes('VANTAGE')) return 'VANTAGE';
            if (raw.includes('FUNDEDNEXT')) return 'FUNDEDNEXT';
            if (raw.includes('FIVEPERCENT') || raw.includes('FIVE PERCENT') || raw.includes('THE5ERS') || raw.includes('5ERS')) return 'THE 5%ERS';
            if (raw.includes('OCTAFX') || raw.includes('OCTA')) return 'OCTAFX';
            if (raw.includes('XM')) return 'XM';
            if (raw.includes('FBS')) return 'FBS';
            if (raw.includes('HOTFOREX') || raw.includes('HFM')) return 'HFM';
            if (raw.includes('AVATRADE')) return 'AVATRADE';
            if (raw.includes('ROBOFOREX')) return 'ROBOFOREX';
            if (raw.includes('TICKMILL')) return 'TICKMILL';
            if (raw.includes('FXPRO')) return 'FXPRO';
            if (raw.includes('IG')) return 'IG';

            const firstWord = (target.server || target.nickname || 'MT5').split(/[-_\s]/)[0].toUpperCase();
            return firstWord || 'MT5';
        }

        getBrokerExchangeName(accOrServer = null) {
            if (!accOrServer) return this.getCleanBrokerExchange();
            if (typeof accOrServer === 'object') return this.getCleanBrokerExchange(accOrServer);
            if (typeof accOrServer === 'string') {
                const str = accOrServer.trim();
                const matched = this.accounts.find(a => 
                    String(a.id) === str || 
                    (a.server && a.server.toLowerCase() === str.toLowerCase()) ||
                    (a.nickname && a.nickname.toLowerCase() === str.toLowerCase())
                );
                if (matched) return this.getCleanBrokerExchange(matched);
                const raw = str.toUpperCase();
                if (raw.includes('FUNDEDNEXT')) return 'FUNDEDNEXT';
                if (raw.includes('FIVEPERCENT') || raw.includes('5ERS') || raw.includes('THE5ERS')) return 'THE 5%ERS';
                if (raw.includes('METAQUOTES')) return 'METAQUOTES';
                if (raw.includes('EXNESS')) return 'EXNESS';
                if (raw.includes('FTMO')) return 'FTMO';
                const firstWord = str.split(/[-_\s]/)[0].toUpperCase();
                return firstWord || 'MT5';
            }
            return 'MT5';
        }

        async isSymbolSupportedByAccount(ticker, accountId) {
            if (!ticker) return false;
            const q = ticker.toUpperCase().trim();

            if (!this._accountSymbolsCache) this._accountSymbolsCache = new Map();
            let symbols = this._accountSymbolsCache.get(accountId);

            if (!symbols) {
                try {
                    const ep = this.getEndpointForAccount(accountId);
                    if (ep && ep.url) {
                        const accParam = accountId ? `?account_id=${encodeURIComponent(accountId)}` : '';
                        const res = await fetch(`${ep.url}/api/symbols${accParam}`, { headers: this.getReqHeaders(ep) });
                        if (res.ok) {
                            const data = await res.json();
                            symbols = data.symbols || [];
                            this._accountSymbolsCache.set(accountId, symbols);
                        }
                    }
                } catch (e) {
                    console.warn('[MT5API] Could not fetch symbols for account check:', e);
                }
            }

            if (!symbols || symbols.length === 0) {
                const UNIVERSAL = ['EURUSD', 'GBPUSD', 'USDJPY', 'USDCHF', 'USDCAD', 'AUDUSD', 'NZDUSD', 'XAUUSD', 'XAGUSD', 'BTCUSD', 'ETHUSD'];
                if (UNIVERSAL.includes(q)) return true;
                return false;
            }

            const aliasMap = {
                'NAS100': ['USTEC', 'US100', 'NQ'],
                'USTEC': ['NAS100', 'US100', 'NQ'],
                'SP500': ['US500', 'ES'],
                'US500': ['SP500', 'ES'],
                'US30': ['DJ30', 'YM', 'WS30'],
                'DAX40': ['FDAX', 'GER40', 'DE40'],
                'FDAX': ['DAX40', 'GER40', 'DE40'],
                'XTIUSD': ['WTI', 'USOIL', 'CL'],
                'WTI': ['XTIUSD', 'USOIL', 'CL'],
                'XBRUSD': ['BRN', 'UKOIL'],
                'BRN': ['XBRUSD', 'UKOIL']
            };

            const aliases = aliasMap[q] || [];
            const searchTargets = [q, ...aliases];

            return symbols.some(s => {
                const sSym = (s.symbol || s.name || '').toUpperCase().trim();
                return searchTargets.includes(sSym);
            });
        }

        async preloadAllAccountsData() {
            if (!this.accounts || this.accounts.length === 0) return;
            for (const acc of this.accounts) {
                const accId = String(acc.id);
                const cached = this._accountSymbolsCache && this._accountSymbolsCache.get(accId);
                if (!cached || cached.length <= 2) {
                    this.getSymbolsForAccount(accId).catch(() => {});
                }
            }
        }

        async checkAndAutoHealLocalVaults() {
            const vault = this.getClientVault();
            if (!vault || vault.length === 0) return;
            this._autoHealAttempts = this._autoHealAttempts || new Set();

            const onlineEndpoints = (this.endpoints || []).filter(e => e.enabled && e.status === 'online' && e.url);
            if (onlineEndpoints.length === 0) return;

            for (const vaultEntry of vault) {
                const targetLogin = Number(vaultEntry.login);
                const targetServer = String(vaultEntry.server || '').trim();
                if (!targetLogin || !targetServer || !vaultEntry.password) continue;

                const compositeKey = `${targetLogin}_${targetServer.toLowerCase()}`;

                const matchingAcc = (this.accounts || []).find(a => 
                    Number(a.login) === targetLogin && 
                    this.isServerMatch(a.server, targetServer)
                );
                const canonicalServer = matchingAcc && matchingAcc.server ? matchingAcc.server : targetServer;

                const isStagedOffline = Boolean(vaultEntry.staged_offline || vaultEntry.is_verified === false);
                const lacksDpapi = matchingAcc && !matchingAcc.has_dpapi;
                const isDisconnected = matchingAcc && !matchingAcc.is_connected;

                // Needs auto-healing if:
                // 1) Password was staged offline (needs broker verification)
                // 2) Account is connected on bridge but missing hardware DPAPI
                // 3) Account is on bridge but currently disconnected/not logged in
                const needsHealing = isStagedOffline || lacksDpapi || isDisconnected;
                if (!needsHealing) {
                    if (matchingAcc && matchingAcc.is_connected && (vaultEntry.verification_failed || vaultEntry.staged_offline || vaultEntry.is_verified === false)) {
                        vaultEntry.is_verified = true;
                        vaultEntry.staged_offline = false;
                        vaultEntry.verification_failed = false;
                        vaultEntry.last_error = null;
                        try {
                            const raw = localStorage.getItem('mt5_client_vault');
                            const vList = raw ? JSON.parse(raw) : [];
                            const vIdx = vList.findIndex(v => Number(v.login) === targetLogin && this.isServerMatch(v.server, targetServer));
                            if (vIdx >= 0) {
                                vList[vIdx].is_verified = true;
                                vList[vIdx].staged_offline = false;
                                vList[vIdx].verification_failed = false;
                                vList[vIdx].last_error = null;
                                localStorage.setItem('mt5_client_vault', JSON.stringify(vList));
                            }
                        } catch (_) {}
                    }
                    continue;
                }

                if (this._autoHealAttempts.has(compositeKey)) continue;
                this._autoHealAttempts.add(compositeKey);

                console.log(`[MT5API] 🛡️ Auto-Healing #${targetLogin} on '${canonicalServer}' (staged_offline=${isStagedOffline}, lacks_dpapi=${lacksDpapi}). Probing broker...`);

                try {
                    const rawPass = await this.decryptVaultSecret(vaultEntry.password);
                    if (!rawPass) continue;

                    const res = await this.verifyAndUpdateBrokerPassword(targetLogin, canonicalServer, rawPass);
                    if (res && res.verified) {
                        console.log(`[MT5API] ✓ Auto-healed Account #${targetLogin} on '${canonicalServer}'! Broker verified & secured in Bridge DPAPI.`);

                        // Update local vault entry explicitly
                        vaultEntry.server = canonicalServer;
                        vaultEntry.is_verified = true;
                        vaultEntry.staged_offline = false;
                        vaultEntry.verification_failed = false;
                        vaultEntry.last_error = null;
                        vaultEntry.verified_at = Date.now();
                        try {
                            const raw = localStorage.getItem('mt5_client_vault');
                            const vList = raw ? JSON.parse(raw) : [];
                            const vIdx = vList.findIndex(v => Number(v.login) === targetLogin && this.isServerMatch(v.server, targetServer));
                            if (vIdx >= 0) {
                                vList[vIdx].server = canonicalServer;
                                vList[vIdx].is_verified = true;
                                vList[vIdx].staged_offline = false;
                                vList[vIdx].verification_failed = false;
                                vList[vIdx].last_error = null;
                                vList[vIdx].verified_at = Date.now();
                                localStorage.setItem('mt5_client_vault', JSON.stringify(vList));
                            }
                        } catch (_) {}

                        if (matchingAcc) {
                            matchingAcc.has_dpapi = true;
                            matchingAcc.is_verified = true;
                            matchingAcc.is_verification_failed = false;
                            matchingAcc.auth_mode = 'dpapi_vaulted';
                            matchingAcc.auth_label = 'Bridge Secured (DPAPI)';
                        }

                        if (window.MT5UI && typeof window.MT5UI.showFloatingSwitchToast === 'function') {
                            const toastTitle = isStagedOffline ? 'Offline Password Verified' : 'Auto-Healed Account';
                            const accLbl = this.formatAccountLabel(matchingAcc || vaultEntry, targetLogin);
                            const toastMsg = `${accLbl} broker verified & secured in Bridge DPAPI`;
                            window.MT5UI.showFloatingSwitchToast(toastTitle, toastMsg, 100, true);
                        }
                        this.notifyAccountListeners();
                    } else if (res && res.verified === false) {
                        if (matchingAcc && matchingAcc.is_connected) {
                            console.log(`[MT5API] Auto-heal probe notice: Account #${targetLogin} is actively connected on bridge. Preserving active status.`);
                            vaultEntry.is_verified = true;
                            vaultEntry.verification_failed = false;
                            vaultEntry.last_error = null;
                        } else {
                            console.warn(`[MT5API] Auto-heal rejected for #${targetLogin} on '${canonicalServer}': Broker rejected vault password.`);
                            vaultEntry.verification_failed = true;
                            vaultEntry.last_error = res?.error || 'Broker rejected credentials';
                            try {
                                const raw = localStorage.getItem('mt5_client_vault');
                                const vList = raw ? JSON.parse(raw) : [];
                                const vIdx = vList.findIndex(v => Number(v.login) === targetLogin && this.isServerMatch(v.server, targetServer));
                                if (vIdx >= 0) {
                                    vList[vIdx].verification_failed = true;
                                    vList[vIdx].last_error = vaultEntry.last_error;
                                    localStorage.setItem('mt5_client_vault', JSON.stringify(vList));
                                }
                            } catch (_) {}

                            if (matchingAcc) {
                                matchingAcc.is_verification_failed = true;
                                matchingAcc.last_error = vaultEntry.last_error;
                                matchingAcc.auth_mode = 'local_rejected';
                                matchingAcc.auth_label = '❌ Rejected by Broker';
                            }
                        }
                        this.notifyAccountListeners();
                    } else {
                        // Transient connection or network issue: allow retry on next reconnect
                        this._autoHealAttempts.delete(compositeKey);
                    }
                } catch (e) {
                    console.warn(`[MT5API] Auto-heal probe error for #${targetLogin}:`, e);
                    this._autoHealAttempts.delete(compositeKey);
                }
            }
        }

        async setActiveAccount(id, onProgress = null, skipChartSwitch = false) {
            const report = (step, title, detail, pct) => {
                if (typeof onProgress === 'function') {
                    try { onProgress(step, title, detail, pct); } catch (_) {}
                }
            };

            const targetAcc = this.accounts.find(a => String(a.id) === String(id));
            const accName = targetAcc ? (targetAcc.nickname || targetAcc.login || id) : id;
            const brokerName = targetAcc ? (targetAcc.broker_name || targetAcc.server || 'Broker') : 'Broker';

            try {
                if (this.isAccountPaused(id)) {
                    this.pausedAccountIds.delete(String(id));
                    this.saveConfig();
                }

                this.activeAccountId = id;
                this._setTabPinnedAccountId(id);
                const targetLogin = targetAcc ? String(targetAcc.login || '').trim() : '';
                const targetServer = targetAcc ? (targetAcc.server || '').trim().toLowerCase() : '';
                const targetEx = targetAcc ? this.getCleanBrokerExchange(targetAcc) : '';
                if (targetAcc && targetEx) {
                    this._preferredAccountByExchange[targetEx] = String(targetAcc.id);
                    try { localStorage.setItem('mt5_pref_acc_by_ex', JSON.stringify(this._preferredAccountByExchange)); } catch (_) {}
                }
                this.accounts.forEach(a => {
                    const matchId = String(a.id) === String(id);
                    const matchPhysical = targetLogin && String(a.login || '').trim() === targetLogin && (!targetServer || (a.server || '').trim().toLowerCase() === targetServer);
                    a.is_active = matchId || matchPhysical;
                });

                this.positions = (targetAcc && Array.isArray(targetAcc.positions))
                    ? targetAcc.positions.filter(p => !p.account_id || String(p.account_id) === String(id))
                    : [];
                this.orders = (targetAcc && Array.isArray(targetAcc.orders))
                    ? targetAcc.orders.filter(o => !o.account_id || String(o.account_id) === String(id))
                    : [];
                this.notifyAccountListeners();
                this.notifyPositionListeners(this.positions);
                this.notifyOrderListeners(this.orders);
                this.ensureWebSocket();
                this.fetchDynamicSlRules(id).catch(() => {});
                this.fetchStealthTargets(id).catch(() => {});

                if (!skipChartSwitch) {
                    this.switchChartFeedToAccount(id);
                }

                // If target account is still initializing its broker session, show chart clue and start auto-healer
                if (targetAcc && !targetAcc.is_connected) {
                    if (window.MT5UI && typeof window.MT5UI.showChartConnectingBanner === 'function') {
                        window.MT5UI.showChartConnectingBanner(targetAcc);
                    }
                    this.startAccountConnectingWatcher(id);
                }

                report(5, `✓ Active Feed Switched!`, `Connected to ${accName} (${brokerName}). Live chart feed ready.`, 100);

                const ep = this.getEndpointForAccount(id);
                if (ep) {
                    this.wsRequest(ep.id, {
                        action: 'set_active_account',
                        account_id: id
                    }, 2500).then(() => {
                        this.fetchPositions(id);
                        this.fetchOrders(id).catch(() => {});
                        this.fetchFleetMirrorSnapshot().catch(() => {});
                        this.loadAllSymbolsCache();
                    }).catch(() => {
                        if (ep.url) {
                            fetch(`${ep.url}/api/accounts/active`, {
                                method: 'POST',
                                headers: this.getReqHeaders(ep),
                                body: JSON.stringify({ account_id: id })
                            }).then(async res => {
                                if (res.ok) {
                                    this.fetchPositions(id);
                                    this.loadAllSymbolsCache();
                                }
                            }).catch(e => {
                                console.warn('[MT5API] Background active account switch note:', e.message);
                            });
                        }
                    });
                }

                return true;
            } catch (e) {
                console.error('[MT5API] Failed to set active account:', e);
                report(0, `Switch Error`, e.message || 'Connection failed', 0);
            }
            return false;
        }

        async switchChartFeedToAccount(accountId) {
            let chart = null;
            let currentSymbol = null;
            if (window.tvWidget && typeof window.tvWidget.activeChart === 'function') {
                try {
                    chart = window.tvWidget.activeChart();
                    if (chart && typeof chart.symbol === 'function') {
                        currentSymbol = chart.symbol();
                    }
                } catch (_) {}
            }
            if (!chart && window.tvWidget && typeof window.tvWidget.chart === 'function') {
                try {
                    chart = window.tvWidget.chart();
                    if (chart && typeof chart.symbol === 'function') {
                        currentSymbol = chart.symbol();
                    }
                } catch (_) {}
            }

            if (!chart || !currentSymbol) return;

            const cleanTicker = currentSymbol.split('|')[0].split(':').pop().toUpperCase().trim();
            const isMt5 = this.isMt5Symbol(currentSymbol) || this.isMt5Symbol(cleanTicker);
            if (!isMt5) {
                return;
            }

            const targetAcc = this.accounts.find(a => String(a.id) === String(accountId)) || this.getActiveAccount();
            const newBrokerExchange = this.getCleanBrokerExchange(targetAcc);
            const targetSymbol = newBrokerExchange ? `${newBrokerExchange}:${cleanTicker}` : cleanTicker;

            console.log(`[MT5API] ⚡ Switching open chart feed from '${currentSymbol}' to '${targetSymbol}' (${targetAcc ? targetAcc.nickname : accountId})`);

            if (window._barsCache) {
                for (const k in window._barsCache) {
                    if (k.toUpperCase().includes(cleanTicker)) delete window._barsCache[k];
                }
            }
            if (window._tvLastBar) {
                for (const k in window._tvLastBar) {
                    if (k.toUpperCase().includes(cleanTicker)) delete window._tvLastBar[k];
                }
            }
            if (window._symbolEarliestTime) delete window._symbolEarliestTime[cleanTicker];
            if (window._symbolEarliestDate) delete window._symbolEarliestDate[cleanTicker];

            if (window.tvWidget && typeof window.tvWidget.resetCache === 'function') {
                try { window.tvWidget.resetCache(); } catch (_) {}
            }
            if (window._mt5ResetCallbacks) {
                window._mt5ResetCallbacks.forEach(cb => {
                    try { if (typeof cb === 'function') cb(); } catch (_) {}
                });
            }

            try {
                if (!this._isChartModelReady(chart)) return;
                if (chart.symbol() !== targetSymbol && typeof chart.setSymbol === 'function') {
                    Promise.resolve(chart.setSymbol(targetSymbol, () => {
                        try {
                            if (typeof window.__tvUpdateUrlParams === 'function') window.__tvUpdateUrlParams();
                            if (window.tvWidget && typeof window.tvWidget.saveChartToServer === 'function') {
                                window.tvWidget.saveChartToServer();
                            }
                        } catch (_) {}
                    })).catch(() => {});
                } else if (typeof chart.resetData === 'function') {
                    chart.resetData();
                }
            } catch (chartErr) {
                console.warn('[MT5API] Error updating chart on active account switch:', chartErr);
            }

            if (this.activeSymbol) {
                this.subscribeQuotes(this.activeSymbol, this.activeResolution, null, targetAcc ? targetAcc.id : accountId);
            }
        }

        _isFyersUrlAccount(val) {
            const s = String(val || '').trim();
            if (!s) return false;
            if (s.startsWith('acc_')) return true;
            try {
                if (typeof window !== 'undefined' && window.FyersAPI && typeof window.FyersAPI.getAccounts === 'function') {
                    const accs = window.FyersAPI.getAccounts();
                    if (accs.some(a => a && (String(a.id) === s || String(a.fyId || '').toUpperCase() === s.toUpperCase()))) return true;
                }
                const raw = typeof localStorage !== 'undefined' ? localStorage.getItem('tv_broker_accounts') : null;
                if (raw) {
                    const arr = JSON.parse(raw);
                    if (Array.isArray(arr) && arr.some(a => a && (String(a.id) === s || String(a.fyId || '').toUpperCase() === s.toUpperCase()))) return true;
                }
            } catch (_) {}
            return false;
        }

        _getTabPinnedAccountId() {
            try {
                if (typeof window !== 'undefined') {
                    const urlAcc = new URLSearchParams(window.location.search || '').get('account_id');
                    const trimUrl = urlAcc ? String(urlAcc).trim() : '';
                    if (trimUrl && !this._isFyersUrlAccount(trimUrl)) return trimUrl;
                }
                if (typeof sessionStorage !== 'undefined') {
                    const sessAcc = sessionStorage.getItem('tv_tab_active_account_id');
                    if (sessAcc && String(sessAcc).trim() && !this._isFyersUrlAccount(sessAcc)) return String(sessAcc).trim();
                }
            } catch (_) {}
            return null;
        }

        _isIndianSymbol(rawSym) {
            const s = String(rawSym || '').trim();
            if (!s) return false;
            return /(?:NSE|BSE|MCX|NFO|BFO|CDS):|-(?:EQ|INDEX|BE|SM|BL|BZ|IL)$|^[A-Z0-9&-]+?\d{2}[A-Z]{3}\d+(?:\.\d+)?(?:CE|PE)$|^[A-Z0-9&-]+?\d+(?:CE|PE|FUT)$|NIFTY|SENSEX|BANKEX|CRUDEOIL|GOLDM|GOLDGUINEA|GOLDPETAL|SILVERM|NATURALGAS|NATGASMINI|COPPER|ZINC|RELIANCE|TCS|INFY|HDFCBANK|ICICIBANK|SBIN/.test(s.toUpperCase());
        }

        _setTabPinnedAccountId(accountId) {
            if (!accountId) return;
            try {
                if (typeof sessionStorage !== 'undefined') {
                    sessionStorage.setItem('tv_tab_active_account_id', String(accountId));
                }
            } catch (_) {}
            try {
                if (typeof window !== 'undefined') {
                    if (typeof window.__tvUpdateUrlParams === 'function') {
                        window.__tvUpdateUrlParams();
                    } else {
                        const urlParams = new URLSearchParams(window.location.search || '');
                        const openSym = (typeof this._getOpenChartSymbol === 'function' ? this._getOpenChartSymbol() : '') || urlParams.get('symbol') || '';
                        if (!this._isIndianSymbol(openSym)) {
                            const u = new URL(window.location.href);
                            u.searchParams.set('account_id', String(accountId));
                            window.history.replaceState({}, '', u.toString());
                        }
                    }
                }
            } catch (_) {}
        }

        _getOpenChartSymbol() {
            try {
                if (typeof window !== 'undefined' && window.tvWidget && typeof window.tvWidget.activeChart === 'function') {
                    const cSym = window.tvWidget.activeChart().symbol();
                    if (cSym && String(cSym).trim()) return String(cSym).trim();
                }
            } catch (_) {}
            try {
                if (typeof window !== 'undefined') {
                    const uSym = new URLSearchParams(window.location.search || '').get('symbol');
                    if (uSym && String(uSym).trim()) return String(uSym).trim();
                }
            } catch (_) {}
            return '';
        }

        _getChartBoundExchange(symOverride = null) {
            const sym = symOverride || this._getOpenChartSymbol();
            if (!sym || !String(sym).includes(':')) return '';
            const symEx = String(sym).split(':')[0].toUpperCase().trim();
            if (!symEx || symEx === 'MT5' || symEx === 'PAPER' || symEx === 'FYERS' || symEx === 'NSE' || symEx === 'BSE' || symEx === 'MCX') {
                return '';
            }
            return symEx;
        }

        _doesAccountMatchExchange(acc, exchange) {
            if (!acc || !exchange) return false;
            const symEx = String(exchange).toUpperCase().trim();
            const cleanEx = this.getCleanBrokerExchange(acc);
            return cleanEx === symEx ||
                (acc.server && acc.server.toUpperCase().includes(symEx)) ||
                (acc.nickname && acc.nickname.toUpperCase().includes(symEx));
        }

        resolveAccountForExchange(exchange, preferredId = null) {
            const list = (this.accounts || []).filter(a => a && !this.isAccountPaused(a.id));
            if (list.length === 0) return null;
            const symEx = String(exchange || '').toUpperCase().trim();
            if (!symEx || symEx === 'MT5') {
                return this.getActiveAccount() || list.find(a => a.is_connected) || list[0];
            }
            const matches = list.filter(a => this._doesAccountMatchExchange(a, symEx));
            if (matches.length === 0) return null;

            const curActive = this.getActiveAccount();
            if (curActive && matches.some(a => String(a.id) === String(curActive.id))) {
                return curActive;
            }
            if (preferredId) {
                const prefMatch = matches.find(a => String(a.id) === String(preferredId));
                if (prefMatch) return prefMatch;
            }
            const exPrefId = this._preferredAccountByExchange && this._preferredAccountByExchange[symEx];
            return (exPrefId && matches.find(a => String(a.id) === String(exPrefId) && a.is_connected))
                || matches.find(a => a.is_connected && Number(a.balance || 0) > 0)
                || matches.find(a => a.is_connected)
                || (exPrefId && matches.find(a => String(a.id) === String(exPrefId)))
                || matches[0];
        }

        _resolveTabActiveAccountId(backendPrimaryId = null) {
            const accounts = this.accounts || [];
            if (accounts.length === 0) return null;
            const hasAcc = (id) => id && accounts.some(a => String(a.id) === String(id) && !this.isAccountPaused(a.id));
            const tabPinnedId = this._getTabPinnedAccountId();
            const curId = hasAcc(tabPinnedId) ? tabPinnedId : (hasAcc(this.activeAccountId) ? this.activeAccountId : null);
            const chartEx = this._getChartBoundExchange();

            if (chartEx) {
                const curAcc = curId ? accounts.find(a => String(a.id) === String(curId)) : null;
                if (curAcc && this._doesAccountMatchExchange(curAcc, chartEx)) {
                    this._preferredAccountByExchange[chartEx] = String(curAcc.id);
                    return curAcc.id;
                }
                const resolved = this.resolveAccountForExchange(chartEx, backendPrimaryId);
                if (resolved) {
                    this._preferredAccountByExchange[chartEx] = String(resolved.id);
                    try { localStorage.setItem('mt5_pref_acc_by_ex', JSON.stringify(this._preferredAccountByExchange)); } catch (_) {}
                    try {
                        if (typeof sessionStorage !== 'undefined') sessionStorage.setItem('tv_tab_active_account_id', String(resolved.id));
                    } catch (_) {}
                    return resolved.id;
                }
            }

            if (curId) return curId;
            if (hasAcc(backendPrimaryId)) return backendPrimaryId;
            const firstActive = accounts.find(a => a.is_active && !this.isAccountPaused(a.id));
            return firstActive ? firstActive.id : (accounts[0] ? accounts[0].id : null);
        }

        syncActiveAccountForSymbolExchange(symbol) {
            const symEx = this._getChartBoundExchange(symbol);
            if (!symEx) return false;
            const curActive = this.getActiveAccount();
            if (curActive && this._doesAccountMatchExchange(curActive, symEx)) {
                this._preferredAccountByExchange[symEx] = String(curActive.id);
                return false;
            }
            const chosen = this.resolveAccountForExchange(symEx);
            if (chosen && String(chosen.id) !== String(this.activeAccountId)) {
                console.log(`[MT5API] 🔀 Auto-syncing active account to '${chosen.nickname || chosen.login}' (${chosen.server}) to match chart exchange '${symEx}'.`);
                this.setActiveAccount(chosen.id, null, true);
                return true;
            }
            return false;
        }

        getAccountsForTicker(symbol) {
            const rawSym = String(symbol || '').split(':').pop().toUpperCase().trim();
            const targetCanon = this.canonicalizeSymbol(rawSym);
            const curActive = this.getActiveAccount();
            const curActiveId = curActive ? String(curActive.id) : String(this.activeAccountId || '');
            const byPhys = new Map();
            for (const a of (this.accounts || [])) {
                if (!a || !a.id) continue;
                if (this.isAccountPaused(a.id)) continue;
                const phys = a.login
                    ? `${String(a.login).trim()}::${String(a.server || '').trim().toLowerCase()}`
                    : String(a.id);
                const prev = byPhys.get(phys);
                const isCur = String(a.id) === curActiveId;
                const prevIsCur = prev && String(prev.id) === curActiveId;
                if (!prev || isCur || (!prevIsCur && !prev.is_connected && a.is_connected)) {
                    byPhys.set(phys, a);
                }
            }
            const out = [];
            for (const acc of byPhys.values()) {
                const aid = String(acc.id);
                let catalog = (this._accountSymbolsCache && this._accountSymbolsCache.get(aid)) || null;
                if (!catalog) {
                    try {
                        const raw = localStorage.getItem(`mt5_symbols_${aid}`);
                        if (raw) {
                            const p = JSON.parse(raw);
                            if (Array.isArray(p) && p.length > 0) {
                                if (!this._accountSymbolsCache) this._accountSymbolsCache = new Map();
                                this._accountSymbolsCache.set(aid, p);
                                catalog = p;
                            }
                        }
                    } catch (_) {}
                }
                let supportsSymbol = true;
                let symbolKnown = false;
                let brokerSymbol = rawSym;
                if (Array.isArray(catalog) && catalog.length > 0 && rawSym) {
                    symbolKnown = true;
                    const names = catalog.map(it => typeof it === 'string' ? it : (it && (it.name || it.symbol || ''))).filter(Boolean);
                    const exact = names.find(n => n.toUpperCase() === rawSym);
                    const canon = exact || names.find(n => this.canonicalizeSymbol(n) === targetCanon);
                    supportsSymbol = Boolean(canon);
                    if (canon) brokerSymbol = canon;
                }
                out.push({
                    account: acc,
                    exchange: this.getCleanBrokerExchange(acc),
                    isActive: aid === curActiveId,
                    supportsSymbol,
                    symbolKnown,
                    brokerSymbol
                });
            }
            return out;
        }

        async fetchAccountFullDetails(accountId, onProgress = null) {
            // First synchronize accounts from bridge so we have the absolute latest login, server, balance, equity
            try {
                await this.syncAccounts(true);
            } catch (_) {}

            let acc = this.accounts.find(a => String(a.id) === String(accountId));
            if (!acc) {
                const cleanId = String(accountId).replace(/^mt5_/, '');
                acc = this.accounts.find(a => String(a.login) === cleanId || String(a.id).replace(/^mt5_/, '') === cleanId);
            }
            if (!acc) acc = this.getActiveAccount();
            if (!acc) return null;
            const targetId = acc.id;

            if (onProgress) onProgress(1, 'Connecting to MT5 Profile', `Checking #${acc.login} (${acc.server})...`, 25);

            let symbols = [];
            if (!this._accountSymbolsCache) this._accountSymbolsCache = new Map();
            if (this._accountSymbolsCache.has(targetId)) {
                const cached = this._accountSymbolsCache.get(targetId);
                if (Array.isArray(cached) && cached.length > 2) {
                    symbols = cached;
                }
            }

            if (symbols.length <= 2) {
                try {
                    const localSyms = localStorage.getItem(`mt5_symbols_${targetId}`);
                    if (localSyms) {
                        const parsed = JSON.parse(localSyms);
                        if (Array.isArray(parsed) && parsed.length > 2) {
                            symbols = parsed;
                            this._accountSymbolsCache.set(targetId, symbols);
                        } else {
                            localStorage.removeItem(`mt5_symbols_${targetId}`);
                        }
                    }
                } catch (_) {}
            }

            if (symbols.length <= 2) {
                if (onProgress) onProgress(2, 'Loading Supported Tickers', 'Querying broker symbols and market watch...', 50);
                try {
                    const ep = this.getEndpointForAccount(targetId);
                    if (ep && ep.url) {
                        const accParam = `?account_id=${encodeURIComponent(targetId)}`;
                        const res = await fetch(`${ep.url}/api/symbols${accParam}`, {
                            headers: this.getReqHeaders(ep)
                        });
                        if (res.ok) {
                            const data = await res.json();
                            if (data.symbols && data.symbols.length > 2) {
                                symbols = data.symbols;
                                this._accountSymbolsCache.set(targetId, symbols);
                                try {
                                    const lean = symbols.length > 500
                                        ? symbols.map(s => ({ name: s.name || s.symbol, category: s.category || s.type || 'Other', digits: s.digits, min_lot: s.min_lot, max_lot: s.max_lot, lot_step: s.lot_step, description: s.description }))
                                        : symbols;
                                    localStorage.setItem(`mt5_symbols_${targetId}`, JSON.stringify(lean));
                                } catch (_) {}
                            }
                        }
                    }
                } catch (e) {}
            } else {
                const ep = this.getEndpointForAccount(targetId);
                if (ep && ep.url) {
                    const accParam = `?account_id=${encodeURIComponent(targetId)}`;
                    fetch(`${ep.url}/api/symbols${accParam}`, { headers: this.getReqHeaders(ep) })
                        .then(r => r.ok ? r.json() : null)
                        .then(data => {
                            if (data && data.symbols && data.symbols.length > 2) {
                                this._accountSymbolsCache.set(targetId, data.symbols);
                                try {
                                    const lean = data.symbols.length > 500
                                        ? data.symbols.map(s => ({ name: s.name || s.symbol, category: s.category || s.type || 'Other', digits: s.digits, min_lot: s.min_lot, max_lot: s.max_lot, lot_step: s.lot_step, description: s.description }))
                                        : data.symbols;
                                    localStorage.setItem(`mt5_symbols_${targetId}`, JSON.stringify(lean));
                                } catch (_) {}
                            }
                        }).catch(() => {});
                }
            }

            if (onProgress) onProgress(3, 'Fetching Active Positions', 'Retrieving open trades and floating PnL...', 75);
            let positions = [];
            try {
                positions = await this.fetchPositions(targetId);
            } catch (_) {
                positions = acc.positions || [];
            }
            acc.positions = positions;

            if (onProgress) onProgress(4, 'Synchronizing Order History', 'Loading closed trade deals and performance metrics...', 90);
            let history = [];
            try {
                history = await this.fetchOrderHistory(targetId);
            } catch (_) {}

            let lastTradeTime = null;
            if (positions && positions.length > 0) {
                const times = positions.map(p => Number(p.time || 0) * 1000).filter(t => t > 0);
                if (times.length > 0) lastTradeTime = Math.max(...times);
            }
            if (!lastTradeTime && history && history.length > 0) {
                const histTimes = history.map(h => Number(h.time || 0)).filter(t => t > 0);
                if (histTimes.length > 0) lastTradeTime = Math.max(...histTimes);
            }

            const categories = {};
            symbols.forEach(s => {
                const cat = s.category || s.type || 'Other';
                if (!categories[cat]) categories[cat] = 0;
                categories[cat]++;
            });

            if (onProgress) onProgress(5, 'Ready', 'Full account specifications loaded successfully', 100);

            return {
                account: acc,
                symbols: symbols,
                positions: positions,
                history: history,
                categories: categories,
                lastTradeTime: lastTradeTime,
                lastTradeFormatted: lastTradeTime ? new Date(lastTradeTime).toLocaleString() : (acc.created_at ? `Account added: ${new Date(acc.created_at * 1000).toLocaleDateString()}` : 'Ready'),
                totalSymbols: symbols.length,
                fetchedAt: Date.now()
            };
        }

        async _readArchiveRecord(accountId = null) {
            if (typeof window !== 'undefined' && window.TVMt5HistorySync) {
                return window.TVMt5HistorySync.readArchiveRecord(this, accountId);
            }
            if (!window.TVAccountArchiveDB || typeof window.TVAccountArchiveDB.getRecords !== 'function') return null;
            const targetId = accountId || (this.getActiveAccount() ? this.getActiveAccount().id : null);
            return targetId ? await window.TVAccountArchiveDB.getRecords('mt5', targetId).catch(() => null) : null;
        }

        getCachedOrderHistorySync(accountId = null) {
            const targetId = accountId || (this.getActiveAccount() ? this.getActiveAccount().id : null);
            return (targetId && this._idbHistoryMemCache && this._idbHistoryMemCache.get(String(targetId))) || [];
        }

        async warmHistoryFromIdb(accountId = null) {
            if (typeof window !== 'undefined' && window.TVMt5HistorySync) {
                return window.TVMt5HistorySync.warmHistoryFromIdb(this, accountId);
            }
            return this.getCachedOrderHistorySync(accountId);
        }

        async fetchOrderHistory(accountId = null, opts = {}) {
            if (typeof window !== 'undefined' && window.TVMt5HistorySync && typeof window.TVMt5HistorySync.fetchOrderHistory === 'function') {
                return window.TVMt5HistorySync.fetchOrderHistory(this, accountId, opts);
            }
            // Compact fallback when standalone (e.g. unit sandboxes before lazy features mount)
            const targetId = accountId || (this.getActiveAccount() ? this.getActiveAccount().id : null);
            let cachedHistory = [];
            let liveHistory = [];
            const idbRec = await this._readArchiveRecord(targetId);
            if (idbRec && Array.isArray(idbRec.history) && idbRec.history.length > 0) cachedHistory = idbRec.history;
            if (!cachedHistory.length) {
                try {
                    const parsed = JSON.parse(localStorage.getItem(`mt5_history_cache_${targetId}`) || 'null');
                    if (Array.isArray(parsed)) cachedHistory = parsed;
                } catch (_) {}
            }
            if (this._historyEndpointSupported !== false) {
                const ep = this.getEndpointForAccount(targetId);
                if (ep) {
                    const saveCompactCache = (rows) => {
                        try { localStorage.setItem(`mt5_history_cache_${targetId}`, JSON.stringify((rows || []).slice(0, 300))); } catch (_) {}
                    };
                    try {
                        const wsRes = await this.wsRequest(ep.id, { action: 'get_history', account_id: targetId ? String(targetId) : null, days: 3650, limit: 0 }, 18000);
                        if (wsRes && Array.isArray(wsRes.history) && wsRes.history.length > 0) { liveHistory = wsRes.history; this._historyEndpointSupported = true; saveCompactCache(liveHistory); }
                    } catch (_) {}
                    if (liveHistory.length === 0 && ep.url) {
                        const accParam = targetId ? `?account_id=${encodeURIComponent(targetId)}&days=3650&limit=0` : '?days=3650&limit=0';
                        const res = await fetch(`${ep.url}/api/history${accParam}`, { headers: this.getReqHeaders(ep), signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(20000) : undefined }).catch(() => null);
                        if (res && res.ok) {
                            const data = await res.json();
                            if (data.history && data.history.length > 0) { liveHistory = data.history; this._historyEndpointSupported = true; saveCompactCache(liveHistory); }
                        } else if (res && res.status === 404) { this._historyEndpointSupported = false; }
                    }
                }
            }
            const combinedMap = new Map();
            (liveHistory.length > 0 ? liveHistory : cachedHistory).forEach(h => { if (h) combinedMap.set(String(h.ticket), h); });
            this.getStoredTradeHistory(targetId).forEach(h => { if (h && !combinedMap.has(String(h.ticket))) combinedMap.set(String(h.ticket), h); });
            const merged = Array.from(combinedMap.values()).sort((a, b) => Number(b.time || 0) - Number(a.time || 0));
            if (targetId && merged.length > 0 && window.TVAccountArchiveDB && typeof window.TVAccountArchiveDB.saveAccountSnapshot === 'function') {
                const tAcc = (this.accounts || []).find(a => String(a.id) === String(targetId) || String(a.login) === String(targetId));
                window.TVAccountArchiveDB.saveAccountSnapshot('mt5', {
                    accountId: targetId, canonId: (tAcc && tAcc.login) ? `${tAcc.login}_${tAcc.server || ''}` : targetId,
                    login: tAcc ? String(tAcc.login || '') : '', label: tAcc ? (tAcc.nickname || tAcc.broker || `MT5 #${tAcc.login || targetId}`) : `MT5 #${targetId}`,
                    server: tAcc ? String(tAcc.server || '') : '', currency: tAcc ? String(tAcc.currency || 'USD') : 'USD',
                    summary: tAcc ? { balance: Number(tAcc.balance || 0), equity: Number(tAcc.equity || tAcc.balance || 0) } : {}
                }, { history: merged }).catch(() => {});
            }
            return merged;
        }

        getStoredTradeHistory(accountId) {
            if (!accountId || typeof localStorage === 'undefined') return [];
            try {
                const raw = localStorage.getItem(`mt5_trade_history_${accountId}`);
                return raw ? JSON.parse(raw) : [];
            } catch (_) {
                return [];
            }
        }

        saveTradeToHistory(accountId, trade) {
            if (!accountId || !trade || typeof localStorage === 'undefined') return;
            try {
                const existing = this.getStoredTradeHistory(accountId);
                const idx = existing.findIndex(t => String(t.ticket) === String(trade.ticket));
                if (idx >= 0) {
                    existing[idx] = { ...existing[idx], ...trade };
                } else {
                    existing.unshift(trade);
                }
                localStorage.setItem(`mt5_trade_history_${accountId}`, JSON.stringify(existing.slice(0, 500)));
            } catch (_) {}
        }

        // Master Client Vault Cryptographic Subsystem (AES-GCM-256 via Web Crypto API)
        async getVaultCryptoKey() {
            if (this._vaultCryptoKey) return this._vaultCryptoKey;
            if (typeof window === 'undefined' || !window.crypto || !window.crypto.subtle) {
                return null;
            }
            try {
                let token = localStorage.getItem('mt5_vault_device_token');
                if (!token) {
                    const raw = new Uint8Array(32);
                    window.crypto.getRandomValues(raw);
                    token = btoa(String.fromCharCode(...raw));
                    localStorage.setItem('mt5_vault_device_token', token);
                }
                const rawKey = Uint8Array.from(atob(token), c => c.charCodeAt(0));
                this._vaultCryptoKey = await window.crypto.subtle.importKey(
                    'raw',
                    rawKey,
                    { name: 'AES-GCM' },
                    false,
                    ['encrypt', 'decrypt']
                );
                return this._vaultCryptoKey;
            } catch (e) {
                console.warn('[MT5API] Could not initialize vault key:', e);
                return null;
            }
        }

        async encryptVaultSecret(plaintext) {
            if (!plaintext) return '';
            if (typeof plaintext === 'string' && (plaintext.startsWith('enc:v1:') || plaintext.startsWith('b64:v1:'))) {
                return plaintext;
            }
            try {
                const key = await this.getVaultCryptoKey();
                if (!key) {
                    return 'b64:v1:' + btoa(unescape(encodeURIComponent(plaintext)));
                }
                const iv = new Uint8Array(12);
                window.crypto.getRandomValues(iv);
                const encoded = new TextEncoder().encode(plaintext);
                const ciphertext = await window.crypto.subtle.encrypt(
                    { name: 'AES-GCM', iv },
                    key,
                    encoded
                );
                const ivB64 = btoa(String.fromCharCode(...iv));
                const ctB64 = btoa(String.fromCharCode(...new Uint8Array(ciphertext)));
                return `enc:v1:${ivB64}:${ctB64}`;
            } catch (e) {
                console.warn('[MT5API] Vault encryption fallback:', e);
                return 'b64:v1:' + btoa(unescape(encodeURIComponent(plaintext)));
            }
        }

        async decryptVaultSecret(encryptedStr) {
            if (!encryptedStr) return '';
            if (typeof encryptedStr !== 'string') return String(encryptedStr);

            if (!encryptedStr.startsWith('enc:v1:') && !encryptedStr.startsWith('b64:v1:')) {
                return encryptedStr;
            }

            try {
                if (encryptedStr.startsWith('b64:v1:')) {
                    return decodeURIComponent(escape(atob(encryptedStr.slice(7))));
                }

                const parts = encryptedStr.split(':');
                if (parts.length !== 4) return '';
                const ivB64 = parts[2];
                const ctB64 = parts[3];
                const iv = Uint8Array.from(atob(ivB64), c => c.charCodeAt(0));
                const ct = Uint8Array.from(atob(ctB64), c => c.charCodeAt(0));

                const key = await this.getVaultCryptoKey();
                if (!key) return '';

                const decrypted = await window.crypto.subtle.decrypt(
                    { name: 'AES-GCM', iv },
                    key,
                    ct
                );
                return new TextDecoder().decode(decrypted);
            } catch (e) {
                console.warn('[MT5API] Failed to decrypt vault secret:', e);
                return '';
            }
        }

        // End-to-End (E2E) In-Transit Payload Encryption Subsystem (AES-GCM-256 via Bridge Secret)
        async deriveE2EKey(apiKey) {
            const secret = (apiKey || this.apiKey || '').trim();
            if (!secret) return null;
            if (typeof window === 'undefined' || !window.crypto || !window.crypto.subtle) return null;
            try {
                const rawKey = await window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret));
                return await window.crypto.subtle.importKey(
                    'raw',
                    rawKey,
                    { name: 'AES-GCM' },
                    false,
                    ['encrypt', 'decrypt']
                );
            } catch (e) {
                console.warn('[MT5API] Could not derive E2E key:', e);
                return null;
            }
        }

        async encryptE2EPayload(plaintext, apiKey) {
            if (!plaintext) return '';
            if (typeof plaintext === 'string' && plaintext.startsWith('e2e:v1:')) return plaintext;
            const key = await this.deriveE2EKey(apiKey);
            if (!key) {
                throw new Error('Bridge API key required for E2E encryption.');
            }
            const iv = new Uint8Array(12);
            window.crypto.getRandomValues(iv);
            const encoded = new TextEncoder().encode(plaintext);
            const ciphertext = await window.crypto.subtle.encrypt(
                { name: 'AES-GCM', iv },
                key,
                encoded
            );
            const ivB64 = btoa(String.fromCharCode(...iv));
            const ctB64 = btoa(String.fromCharCode(...new Uint8Array(ciphertext)));
            return `e2e:v1:${ivB64}:${ctB64}`;
        }

        async decryptE2EPayload(payload, apiKey) {
            if (!payload) return '';
            if (typeof payload !== 'string' || !payload.startsWith('e2e:v1:')) return payload;
            try {
                const parts = payload.split(':');
                if (parts.length !== 4) return payload;
                const ivB64 = parts[2];
                const ctB64 = parts[3];
                const iv = Uint8Array.from(atob(ivB64), c => c.charCodeAt(0));
                const ct = Uint8Array.from(atob(ctB64), c => c.charCodeAt(0));
                const key = await this.deriveE2EKey(apiKey);
                if (!key) return payload;
                const decrypted = await window.crypto.subtle.decrypt(
                    { name: 'AES-GCM', iv },
                    key,
                    ct
                );
                return new TextDecoder().decode(decrypted);
            } catch (e) {
                console.warn('[MT5API] E2E payload decryption failed:', e.message || e);
                return '';
            }
        }

        getCurrentDayStr() {
            const d = new Date();
            const months = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];
            const y = d.getUTCFullYear();
            const m = months[d.getUTCMonth()];
            const day = String(d.getUTCDate()).padStart(2, '0');
            return `${y}-${m}-${day}`;
        }

        async derivePBKDF2Key(secret, salt) {
            if (typeof window === 'undefined' || !window.crypto || !window.crypto.subtle) return null;
            const sec = (secret || this.apiKey || '').trim();
            if (!sec) return null;
            const keyMaterial = await window.crypto.subtle.importKey(
                'raw',
                new TextEncoder().encode(sec),
                { name: 'PBKDF2' },
                false,
                ['deriveBits', 'deriveKey']
            );
            return await window.crypto.subtle.deriveKey(
                {
                    name: 'PBKDF2',
                    salt: salt,
                    iterations: 100000,
                    hash: 'SHA-256'
                },
                keyMaterial,
                { name: 'AES-GCM', length: 256 },
                false,
                ['encrypt', 'decrypt']
            );
        }

        generateOcrKeyVariations(str) {
            if (!str || typeof str !== 'string') return [];
            const clean = str.trim();
            const list = [clean];
            const confusions = {
                '1': ['l', 'I'],
                'l': ['1', 'I'],
                'I': ['1', 'l'],
                'F': ['f'],
                'f': ['F'],
                '-': ['_'],
                '_': ['-'],
                '0': ['O', 'o'],
                'O': ['0', 'o'],
                'o': ['0', 'O'],
            };
            for (let i = 0; i < clean.length; i++) {
                const c = clean[i];
                if (confusions[c]) {
                    for (const rep of confusions[c]) {
                        list.push(clean.substring(0, i) + rep + clean.substring(i + 1));
                    }
                }
            }
            // Pairwise combinations of single-character OCR substitutions
            const n = list.length;
            for (let j = 1; j < n; j++) {
                for (let k = j + 1; k < n; k++) {
                    let merged = clean.split('');
                    for (let idx = 0; idx < clean.length; idx++) {
                        if (list[j][idx] !== clean[idx]) merged[idx] = list[j][idx];
                        if (list[k][idx] !== clean[idx]) merged[idx] = list[k][idx];
                    }
                    list.push(merged.join(''));
                }
            }
            return [...new Set(list)];
        }

        async decryptE2EVault(blob, apiKey) {
            if (!blob || typeof blob !== 'string') return null;
            const inputKey = (apiKey || '').trim();

            if (blob.startsWith('e2e:v2:')) {
                const parts = blob.split(':');
                if (parts.length !== 5) return null;
                const salt = Uint8Array.from(atob(parts[2]), c => c.charCodeAt(0));
                const iv = Uint8Array.from(atob(parts[3]), c => c.charCodeAt(0));
                const ct = Uint8Array.from(atob(parts[4]), c => c.charCodeAt(0));

                const candidates = this.generateOcrKeyVariations(inputKey);
                for (const candKey of candidates) {
                    try {
                        const key = await this.derivePBKDF2Key(candKey, salt);
                        if (!key) continue;
                        const decrypted = await window.crypto.subtle.decrypt(
                            { name: 'AES-GCM', iv },
                            key,
                            ct
                        );
                        const decStr = new TextDecoder().decode(decrypted);
                        let result;
                        try {
                            result = JSON.parse(decStr);
                        } catch (_) {
                            result = { endpoint_url: decStr };
                        }
                        if (candKey !== inputKey) {
                            result.autoHealedKey = candKey;
                        }
                        return result;
                    } catch (_) {}
                }
                return { error: 'AUTH_FAILED', message: 'Decryption failed for all key candidates' };
            } else if (blob.startsWith('e2e:v1:')) {
                const candidates = this.generateOcrKeyVariations(inputKey);
                for (const candKey of candidates) {
                    const dec = await this.decryptE2EPayload(blob, candKey);
                    if (dec && dec.startsWith('http')) {
                        const res = { endpoint_url: dec };
                        if (candKey !== inputKey) res.autoHealedKey = candKey;
                        return res;
                    }
                }
                return { error: 'AUTH_FAILED', message: 'Decryption failed' };
            }
            return { endpoint_url: blob };
        }

        cleanServerKey(s) {
            if (!s || typeof s !== 'string') return '';
            return s.toLowerCase().replace(/[\s_\-]+/g, '');
        }

        isServerMatch(s1, s2) {
            if (!s1 || !s2) return false;
            const k1 = this.cleanServerKey(s1);
            const k2 = this.cleanServerKey(s2);
            return k1 === k2 || k1.includes(k2) || k2.includes(k1);
        }

        normalizePassphrase(str) {
            if (!str || typeof str !== 'string') return '';
            return str.toLowerCase().trim().replace(/[\s_\-]+/g, '-').replace(/^-+|-+$/g, '');
        }

        async derivePassphraseKey(passphrase, salt) {
            const norm = this.normalizePassphrase(passphrase);
            if (!norm) return null;
            const enc = new TextEncoder();
            const keyMaterial = await window.crypto.subtle.importKey(
                'raw',
                enc.encode(norm),
                { name: 'PBKDF2' },
                false,
                ['deriveKey']
            );
            return await window.crypto.subtle.deriveKey(
                {
                    name: 'PBKDF2',
                    salt: salt,
                    iterations: 600000,
                    hash: 'SHA-256'
                },
                keyMaterial,
                { name: 'AES-GCM', length: 256 },
                false,
                ['decrypt']
            );
        }

        async decryptQRVault(blob, passphrase) {
            if (!blob || typeof blob !== 'string') return { success: false, error: 'Invalid QR code data' };
            const cleanBlob = blob.trim();
            if (!cleanBlob.startsWith('qr:v1:')) {
                return { success: false, error: 'Unsupported QR code format (expected qr:v1:...)' };
            }
            try {
                const parts = cleanBlob.split(':');
                if (parts.length !== 5) {
                    return { success: false, error: 'Malformed QR vault structure' };
                }
                const salt = Uint8Array.from(atob(parts[2]), c => c.charCodeAt(0));
                const iv = Uint8Array.from(atob(parts[3]), c => c.charCodeAt(0));
                const ct = Uint8Array.from(atob(parts[4]), c => c.charCodeAt(0));

                const key = await this.derivePassphraseKey(passphrase, salt);
                if (!key) return { success: false, error: 'Empty or invalid passphrase' };

                const decrypted = await window.crypto.subtle.decrypt(
                    { name: 'AES-GCM', iv },
                    key,
                    ct
                );
                const decStr = new TextDecoder().decode(decrypted);
                const data = JSON.parse(decStr);
                return {
                    success: true,
                    gistId: data.g || '',
                    pat: data.p || '',
                    apiKey: data.k || ''
                };
            } catch (err) {
                return { success: false, error: 'Incorrect 4-word Diceware passphrase. Please check BRIDGE_INFO.txt on your Desktop.' };
            }
        }

        async saveAccountToClientVault(accountData, endpointTarget) {
            try {
                const raw = localStorage.getItem('mt5_client_vault');
                const vault = raw ? JSON.parse(raw) : [];
                const targetLogin = String(accountData.login || '').trim();
                const targetServer = (accountData.server || '').trim().toLowerCase();

                const idx = vault.findIndex(a => {
                    const aLogin = String(a.login || '').trim();
                    const aServer = (a.server || '').trim().toLowerCase();
                    return aLogin === targetLogin && (aServer === targetServer || aServer.includes(targetServer) || targetServer.includes(aServer));
                });
                const existing = idx >= 0 ? vault[idx] : null;

                let targets = [];
                if (Array.isArray(endpointTarget)) {
                    targets = endpointTarget;
                } else if (endpointTarget) {
                    targets = [endpointTarget];
                } else if (existing && Array.isArray(existing.targetEndpoints)) {
                    targets = existing.targetEndpoints;
                } else if (existing && existing.endpointId) {
                    targets = [existing.endpointId];
                }

                let encryptedPassword = '';
                if (accountData.password) {
                    encryptedPassword = await this.encryptVaultSecret(accountData.password);
                } else if (existing && existing.password) {
                    encryptedPassword = existing.password.startsWith('enc:v1:')
                        ? existing.password
                        : await this.encryptVaultSecret(existing.password);
                }

                const isVerified = accountData.is_verified !== undefined
                    ? Boolean(accountData.is_verified)
                    : (existing && existing.is_verified !== undefined ? Boolean(existing.is_verified) : true);
                const stagedOffline = accountData.staged_offline !== undefined
                    ? Boolean(accountData.staged_offline)
                    : (existing && existing.staged_offline !== undefined ? Boolean(existing.staged_offline) : false);
                const verificationFailed = accountData.verification_failed !== undefined
                    ? Boolean(accountData.verification_failed)
                    : (isVerified ? false : (existing && existing.verification_failed !== undefined ? Boolean(existing.verification_failed) : false));

                const item = {
                    nickname: accountData.nickname || (existing ? existing.nickname : ''),
                    server: accountData.server || (existing ? existing.server : ''),
                    login: accountData.login || (existing ? existing.login : ''),
                    password: encryptedPassword,
                    lot_multiplier: accountData.lot_multiplier !== undefined ? accountData.lot_multiplier : (existing ? existing.lot_multiplier : 1.0),
                    risk_percent: accountData.risk_percent !== undefined ? accountData.risk_percent : (existing ? existing.risk_percent : 1.0),
                    targetEndpoints: targets,
                    endpointId: targets[0] || (existing ? existing.endpointId : null),
                    is_verified: isVerified,
                    staged_offline: stagedOffline,
                    verification_failed: verificationFailed,
                    last_error: verificationFailed ? (accountData.last_error || (existing ? existing.last_error : '')) : null,
                    verified_at: accountData.verified_at || (existing ? existing.verified_at : (isVerified ? Date.now() : null)),
                    staged_at: accountData.staged_at || (existing ? existing.staged_at : (stagedOffline ? Date.now() : null)),
                    saved_at: Date.now()
                };
                if (idx >= 0) {
                    vault[idx] = item;
                } else {
                    vault.push(item);
                }
                localStorage.setItem('mt5_client_vault', JSON.stringify(vault));

                // Clear auto-heal attempt lock when credentials are updated/saved
                const compositeKey = `${targetLogin}_${targetServer}`;
                if (this._autoHealAttempts && this._autoHealAttempts.has(compositeKey)) {
                    this._autoHealAttempts.delete(compositeKey);
                }
            } catch (e) {
                console.error('[MT5API] Failed to save to client vault:', e);
            }
        }

        async verifyAndSaveLocalPassword(login, server, rawPassword) {
            try {
                const targetLogin = Number(login);
                const targetServer = String(server || '').trim();
                const cleanPass = String(rawPassword || '').trim();

                if (!targetLogin || !targetServer || !cleanPass) {
                    return { success: false, error: 'Login, server, and password are required.' };
                }

                // 1. Check if an active/online bridge endpoint exists
                const onlineEndpoints = (this.endpoints || []).filter(e => e.enabled && e.status === 'online' && e.url);
                const hasOnlineBridge = onlineEndpoints.length > 0;

                // 2. If a bridge is online, enforce the Broker Verification Gate
                if (hasOnlineBridge) {
                    console.log(`[MT5API] 🔒 Online bridge available (${onlineEndpoints.length}). Verifying credentials with broker for #${targetLogin}...`);

                    const verifyRes = await this.verifyAndUpdateBrokerPassword(targetLogin, targetServer, cleanPass);

                    if (verifyRes && verifyRes.verified) {
                        return {
                            success: true,
                            verified: true,
                            is_verified: true,
                            staged_offline: false,
                            broker: verifyRes.broker,
                            balance: verifyRes.balance,
                            message: 'Broker verified & saved to encrypted Local Vault and Bridge DPAPI!'
                        };
                    } else {
                        // Broker rejected! DO NOT save to local vault or bridge!
                        const errMsg = verifyRes?.error || 'Broker rejected credentials. Verification failed.';
                        console.warn(`[MT5API] ❌ Broker verification rejected for #${targetLogin}:`, errMsg);
                        return {
                            success: false,
                            verified: false,
                            error: errMsg
                        };
                    }
                } else {
                    // 3. No bridge online: Offline Staging Fallback
                    console.log(`[MT5API] ⚠️ No bridge online. Staging credentials offline in local encrypted vault for #${targetLogin}...`);

                    const matchingInstances = (this.accounts || []).filter(a => 
                        Number(a.login) === targetLogin && 
                        String(a.server || '').trim().toLowerCase() === targetServer.toLowerCase()
                    );

                    await this.saveAccountToClientVault({
                        server: targetServer,
                        login: targetLogin,
                        password: cleanPass,
                        is_verified: false,
                        staged_offline: true,
                        staged_at: Date.now()
                    }, matchingInstances.map(i => i.endpointId));

                    // Update in-memory account representation if present
                    matchingInstances.forEach(inst => {
                        inst.has_local_vault = true;
                        inst.is_local_vault_verified = false;
                        inst.is_staged_offline = true;
                    });

                    this.notifyAccountListeners();

                    return {
                        success: true,
                        verified: false,
                        is_verified: false,
                        staged_offline: true,
                        message: 'Saved to Local Vault (Staged Offline). Will auto-verify with broker once a bridge connects.'
                    };
                }
            } catch (err) {
                console.error('[MT5API] verifyAndSaveLocalPassword error:', err);
                return { success: false, error: err.message };
            }
        }

        async getAccountPasswordFromVault(login, server) {
            const vault = this.getClientVault();
            const targetLogin = String(login || '').trim();
            const targetServer = (server || '').trim().toLowerCase();

            const entry = vault.find(a => {
                const aLogin = String(a.login || '').trim();
                const aServer = (a.server || '').trim().toLowerCase();
                return aLogin === targetLogin && (aServer === targetServer || aServer.includes(targetServer) || targetServer.includes(aServer));
            });

            if (!entry || !entry.password) return '';
            return await this.decryptVaultSecret(entry.password);
        }

        getClientVault() {
            try {
                const raw = localStorage.getItem('mt5_client_vault');
                return raw ? JSON.parse(raw) : [];
            } catch (_) {
                return [];
            }
        }

        async addAccount(accountData, endpointTarget = null, onProgress = null) {
            const report = (step, text, pct) => {
                if (typeof onProgress === 'function') {
                    try { onProgress({ step, text, pct }); } catch (_) {}
                }
            };

            try {
                let targets = [];
                if (Array.isArray(endpointTarget)) {
                    targets = endpointTarget;
                } else if (endpointTarget) {
                    targets = [endpointTarget];
                } else {
                    const active = this.getActiveEndpoint();
                    if (active) targets = [active.id];
                }

                if (targets.length === 0) {
                    return { success: false, error: 'No bridge endpoint available to add account to.' };
                }

                report(1, 'Encrypting account credentials with E2E AES-256-GCM...', 15);

                let lastSuccessAccount = null;
                const errors = [];
                const successfulTargets = [];

                for (let i = 0; i < targets.length; i++) {
                    const epId = targets[i];
                    const ep = this.endpoints.find(e => e.id === epId);
                    if (!ep || !ep.url) continue;

                    try {
                        const basePct = 20 + Math.floor((i / targets.length) * 60);
                        report(2, `Sending encrypted configuration to ${ep.name}...`, basePct);

                        const bridgeApiKey = ep.apiKey || this.apiKey || '';
                        if (!bridgeApiKey) {
                            errors.push(`${ep.name}: Bridge API key required for E2E credential encryption.`);
                            continue;
                        }
                        const encryptedPasswordForBridge = await this.encryptE2EPayload(accountData.password, bridgeApiKey);
                        const payload = {
                            ...accountData,
                            password: encryptedPasswordForBridge
                        };

                        report(3, `Provisioning isolated MT5 directory on ${ep.name}...`, basePct + 15);
                        report(4, `Launching terminal & authenticating with ${accountData.server}...`, basePct + 30);

                        // 35-second client-side timeout ensures UI never hangs indefinitely
                        let res;
                        try {
                            res = await fetch(`${ep.url}/api/accounts/add`, {
                                method: 'POST',
                                headers: this.getReqHeaders(ep),
                                body: JSON.stringify(payload),
                                signal: AbortSignal.timeout(35000)
                            });
                        } catch (fetchErr) {
                            if (fetchErr.name === 'TimeoutError' || fetchErr.name === 'AbortError') {
                                throw new Error(`Connection timed out after 35s while ${ep.name} was initializing MT5.`);
                            }
                            throw fetchErr;
                        }

                        const data = await res.json();
                        if (data.success) {
                            lastSuccessAccount = data.account;
                            successfulTargets.push(ep.id);
                        } else {
                            errors.push(`${ep.name}: ${data.error || 'Failed'}`);
                        }
                    } catch (err) {
                        errors.push(`${ep.name}: ${err.message}`);
                    }
                }

                if (successfulTargets.length > 0) {
                    report(5, 'Saving credentials to client vault & syncing fleet catalog...', 90);
                    // Master Client Vault: Persist securely in browser's local storage bounded to these bridges
                    await this.saveAccountToClientVault({
                        ...accountData,
                        is_verified: true,
                        staged_offline: false,
                        verified_at: Date.now()
                    }, successfulTargets);
                    await this.syncAccounts(true);
                    report(5, 'Account connected and verified successfully!', 100);

                    // If newly added account is currently initializing its terminal handshake, show visual clue & auto-heal
                    const targetLogin = Number(accountData.login);
                    const newlyAdded = (this.accounts || []).find(a => Number(a.login) === targetLogin) || this.getActiveAccount();
                    if (newlyAdded && !newlyAdded.is_connected) {
                        if (window.MT5UI && typeof window.MT5UI.showChartConnectingBanner === 'function') {
                            window.MT5UI.showChartConnectingBanner(newlyAdded);
                        }
                        this.startAccountConnectingWatcher(newlyAdded.id);
                    }

                    return { success: true, account: lastSuccessAccount, targets: successfulTargets };
                }

                return { success: false, error: errors.join('; ') || 'Failed to add account' };
            } catch (e) {
                return { success: false, error: e.message };
            }
        }

        async updateAccountBridgeRouting(login, server, newEndpointIds, manualPassword = '') {
            try {
                const targetLogin = String(login || '').trim();
                const targetServer = (server || '').trim().toLowerCase();

                const currentInstances = (this.accounts || []).filter(a => {
                    const aLogin = String(a.login || '').trim();
                    const aServer = (a.server || '').trim().toLowerCase();
                    return aLogin === targetLogin && (aServer === targetServer || aServer.includes(targetServer) || targetServer.includes(aServer));
                });
                const currentEndpointIds = currentInstances.map(a => a.endpointId);

                const toAdd = newEndpointIds.filter(id => !currentEndpointIds.includes(id));
                const toRemove = currentEndpointIds.filter(id => !newEndpointIds.includes(id));

                const errors = [];
                const added = [];
                const removed = [];

                // 1. Resolve password from manual input or local encrypted vault
                let password = (manualPassword || '').trim();
                if (!password) {
                    password = await this.getAccountPasswordFromVault(targetLogin, targetServer);
                }

                if (toAdd.length > 0 && !password) {
                    return {
                        success: false,
                        error: 'Account password required to deploy credentials to newly authorized bridge server(s).'
                    };
                }

                const raw = localStorage.getItem('mt5_client_vault');
                const vault = raw ? JSON.parse(raw) : [];
                const idx = vault.findIndex(a => {
                    const aLogin = String(a.login || '').trim();
                    const aServer = (a.server || '').trim().toLowerCase();
                    return aLogin === targetLogin && (aServer === targetServer || aServer.includes(targetServer) || targetServer.includes(aServer));
                });
                const vaultItem = idx >= 0 ? vault[idx] : null;

                // Deploy to newly authorized bridge servers
                if (toAdd.length > 0) {
                    const nickname = vaultItem?.nickname || currentInstances[0]?.nickname || `MT5 ${login}`;
                    const lotMultiplier = vaultItem?.lot_multiplier ?? currentInstances[0]?.lot_multiplier ?? 1.0;
                    const riskPercent = vaultItem?.risk_percent ?? currentInstances[0]?.risk_percent ?? 1.0;

                    const accountData = {
                        nickname,
                        server,
                        login: Number(login),
                        password,
                        lot_multiplier: lotMultiplier,
                        risk_percent: riskPercent
                    };

                    for (const epId of toAdd) {
                        const ep = this.endpoints.find(e => e.id === epId);
                        if (!ep || !ep.url) continue;

                        try {
                            const bridgeApiKey = ep.apiKey || this.apiKey || '';
                            if (!bridgeApiKey) {
                                errors.push(`${ep.name}: Bridge API key required for E2E credential encryption.`);
                                continue;
                            }
                            const encryptedPasswordForBridge = await this.encryptE2EPayload(password, bridgeApiKey);
                            const payload = {
                                ...accountData,
                                password: encryptedPasswordForBridge
                            };

                            const res = await fetch(`${ep.url}/api/accounts/add`, {
                                method: 'POST',
                                headers: this.getReqHeaders(ep),
                                body: JSON.stringify(payload)
                            });
                            const data = await res.json();
                            if (data.success) {
                                added.push(ep.name);
                            } else {
                                errors.push(`${ep.name}: ${data.error || 'Failed to add'}`);
                            }
                        } catch (err) {
                            errors.push(`${ep.name}: ${err.message}`);
                        }
                    }
                }

                // Revoke from unchecked bridge servers
                for (const epId of toRemove) {
                    const ep = this.endpoints.find(e => e.id === epId);
                    if (!ep || !ep.url) continue;

                    const inst = currentInstances.find(a => a.endpointId === epId);
                    if (inst && inst.id) {
                        try {
                            await fetch(`${ep.url}/api/accounts/${inst.id}`, {
                                method: 'DELETE',
                                headers: this.getReqHeaders(ep)
                            });
                            removed.push(ep.name);
                        } catch (err) {
                            console.warn(`[MT5API] Could not delete account from ${ep.name}:`, err);
                        }
                    }
                }

                // Update master client vault (encrypts password into AES-GCM before saving)
                await this.saveAccountToClientVault({
                    nickname: vaultItem?.nickname || currentInstances[0]?.nickname || `MT5 ${login}`,
                    server,
                    login: Number(login),
                    password: password || '',
                    lot_multiplier: vaultItem?.lot_multiplier ?? currentInstances[0]?.lot_multiplier ?? 1.0,
                    risk_percent: vaultItem?.risk_percent ?? currentInstances[0]?.risk_percent ?? 1.0,
                    targetEndpoints: newEndpointIds
                }, newEndpointIds);

                await this.syncAccounts(true);

                return {
                    success: errors.length === 0,
                    added,
                    removed,
                    syncedFromBridge,
                    errors
                };
            } catch (e) {
                return { success: false, error: e.message };
            }
        }

        async verifyAndUpdateBrokerPassword(login, server, newPassword) {
            try {
                const targetLogin = Number(login);
                const targetServer = String(server || '').trim();
                const cleanPass = String(newPassword || '').trim();

                if (!targetLogin || !targetServer || !cleanPass) {
                    return { success: false, error: 'Login, server, and new password are required' };
                }

                // 1. Find all endpoints hosting this composite account key (login + server)
                const matchingInstances = (this.accounts || []).filter(a => 
                    Number(a.login) === targetLogin && 
                    this.isServerMatch(a.server, targetServer)
                );

                // 2. Select primary probe bridge
                let primaryEp = null;
                let primaryInst = null;
                if (matchingInstances.length > 0) {
                    primaryInst = matchingInstances.find(a => a.endpointId === this.activeEndpointId) || matchingInstances[0];
                    primaryEp = (this.endpoints || []).find(e => e.id === primaryInst.endpointId);
                }
                if (!primaryEp || primaryEp.status !== 'online') {
                    primaryEp = this.getActiveEndpoint() || (this.endpoints || []).find(e => e.enabled && e.status === 'online' && e.url);
                }

                if (!primaryEp || !primaryEp.url) {
                    return { success: false, error: 'No online bridge server is available to verify credentials with broker' };
                }

                const probeServer = (matchingInstances.length > 0 && matchingInstances[0].server) ? matchingInstances[0].server : targetServer;

                // 3. Broker Verification Gate: Probe primary bridge
                const encPayload = await this.encryptE2EPayload(cleanPass, primaryEp.apiKey);
                const probeRes = await fetch(`${primaryEp.url}/api/accounts/verify_credentials`, {
                    method: 'POST',
                    headers: this.getReqHeaders(primaryEp),
                    body: JSON.stringify({
                        login: targetLogin,
                        server: probeServer,
                        password: encPayload
                    }),
                    signal: AbortSignal.timeout(15000)
                });

                if (!probeRes.ok) {
                    const errData = await probeRes.json().catch(() => ({}));
                    return { 
                        success: false, 
                        error: errData.detail || errData.error || `Bridge returned HTTP ${probeRes.status}` 
                    };
                }

                const probeData = await probeRes.json();
                if (!probeData.verified) {
                    return {
                        success: false,
                        verified: false,
                        error: probeData.error || 'Broker rejected credentials. Existing working password preserved.'
                    };
                }

                // 4. Broker verified! Ensure primary bridge and all other bridges have this account saved
                const hasOnPrimary = matchingInstances.some(inst => inst.endpointId === primaryEp.id);
                if (!hasOnPrimary && primaryEp) {
                    try {
                        const epPayload = await this.encryptE2EPayload(cleanPass, primaryEp.apiKey);
                        await fetch(`${primaryEp.url}/api/accounts/add`, {
                            method: 'POST',
                            headers: this.getReqHeaders(primaryEp),
                            body: JSON.stringify({
                                nickname: primaryInst ? primaryInst.nickname : `MT5 ${targetLogin}`,
                                server: targetServer,
                                login: targetLogin,
                                password: epPayload,
                                lot_multiplier: 1.0,
                                risk_percent: 1.0
                            })
                        });
                    } catch (addErr) {
                        console.warn(`[MT5API] Could not auto-provision verified account to ${primaryEp.name}:`, addErr);
                    }
                }

                // Replicate to all other connected bridges for this composite key
                for (const inst of matchingInstances) {
                    if (inst.endpointId === primaryEp.id || inst.endpointId === 'local') continue;
                    const ep = (this.endpoints || []).find(e => e.id === inst.endpointId);
                    if (!ep || !ep.url) continue;
                    try {
                        const epPayload = await this.encryptE2EPayload(cleanPass, ep.apiKey);
                        await fetch(`${ep.url}/api/accounts/add`, {
                            method: 'POST',
                            headers: this.getReqHeaders(ep),
                            body: JSON.stringify({
                                nickname: inst.nickname || `MT5 ${targetLogin}`,
                                server: targetServer,
                                login: targetLogin,
                                password: epPayload,
                                lot_multiplier: inst.lot_multiplier || 1.0,
                                risk_percent: inst.risk_percent || 1.0
                            })
                        });
                    } catch (epErr) {
                        console.warn(`[MT5API] Could not replicate verified password to ${ep.name}:`, epErr);
                    }
                }

                // 5. Update master client vault in browser with verified status
                const targetEndpoints = matchingInstances.length > 0 
                    ? matchingInstances.map(i => i.endpointId) 
                    : (primaryEp ? [primaryEp.id] : []);

                await this.saveAccountToClientVault({
                    nickname: primaryInst ? primaryInst.nickname : `MT5 ${targetLogin}`,
                    server: targetServer,
                    login: targetLogin,
                    password: cleanPass,
                    is_verified: true,
                    staged_offline: false,
                    verification_failed: false,
                    last_error: null,
                    verified_at: Date.now()
                }, targetEndpoints);

                // 6. Refresh fleet accounts catalog
                await this.syncAccounts(true);

                return {
                    success: true,
                    verified: true,
                    broker: probeData.broker,
                    balance: probeData.balance
                };
            } catch (err) {
                return { success: false, error: `Verification request failed: ${err.message}` };
            }
        }

        async deleteAccount(id, targetEndpointIds = null) {
            try {
                const targetAcc = (this.accounts || []).find(a => String(a.id) === String(id) || String(a.login) === String(id));
                const targetLogin = targetAcc ? String(targetAcc.login || '').trim() : '';
                const targetServer = targetAcc ? (targetAcc.server || '').trim().toLowerCase() : '';

                // Find all matching instances across all bridges
                const matchingAccs = (this.accounts || []).filter(a => {
                    if (String(a.id) === String(id) || String(a.login) === String(id)) return true;
                    if (targetLogin && String(a.login || '').trim() === targetLogin) {
                        if (!targetServer || !a.server || (a.server || '').trim().toLowerCase() === targetServer) return true;
                    }
                    return false;
                });

                // Filter by targetEndpointIds if provided
                const targetEndpointsFilter = Array.isArray(targetEndpointIds) && targetEndpointIds.length > 0
                    ? targetEndpointIds
                    : null;

                // Dispatch DELETE to all bridge endpoints hosting this account
                const deletePromises = [];
                const contactedEpIds = new Set();

                for (const m of matchingAccs) {
                    if (targetEndpointsFilter && !targetEndpointsFilter.includes(m.endpointId)) {
                        continue;
                    }
                    const ep = this.endpoints.find(e => e.id === m.endpointId || e.url === m.endpointUrl);
                    if (ep && ep.url && !contactedEpIds.has(ep.id)) {
                        contactedEpIds.add(ep.id);
                        const deleteUrl = `${ep.url}/api/accounts/${encodeURIComponent(m.id)}`;
                        deletePromises.push(
                            fetch(deleteUrl, {
                                method: 'DELETE',
                                headers: this.getReqHeaders(ep)
                            }).catch(err => console.warn(`[MT5API] Bridge ${ep.name} delete error:`, err))
                        );
                    }
                }

                // Fallback: If no instances found, attempt delete on default/mapped endpoint
                if (contactedEpIds.size === 0 && !targetEndpointsFilter) {
                    const ep = this.getEndpointForAccount(id);
                    if (ep && ep.url) {
                        deletePromises.push(
                            fetch(`${ep.url}/api/accounts/${encodeURIComponent(id)}`, {
                                method: 'DELETE',
                                headers: this.getReqHeaders(ep)
                            }).catch(err => console.warn(`[MT5API] Bridge ${ep.name} delete fallback error:`, err))
                        );
                    }
                }

                await Promise.allSettled(deletePromises);

                // Check if any instances of this account remain on any bridge
                const remainingInstances = (this.accounts || []).filter(a => {
                    if (contactedEpIds.has(a.endpointId)) return false;
                    if (targetLogin && String(a.login) === targetLogin) return true;
                    return false;
                });

                // Clean from client vault only if deleted from all bridges
                if (!targetEndpointsFilter || remainingInstances.length === 0) {
                    try {
                        const raw = localStorage.getItem('mt5_client_vault');
                        if (raw) {
                            const vault = JSON.parse(raw);
                            const filtered = vault.filter(v => {
                                if (String(v.id) === String(id) || String(v.login) === String(id)) return false;
                                if (targetLogin && String(v.login) === targetLogin) {
                                    if (!targetServer || !v.server || (v.server || '').toLowerCase() === targetServer) return false;
                                }
                                return true;
                            });
                            localStorage.setItem('mt5_client_vault', JSON.stringify(filtered));
                        }
                    } catch (_) {}
                }

                // Preserve complete account history, ledger & P&L summary in IndexedDB before removing active account/vault
                if (targetAcc && window.TVAccountArchiveDB && typeof window.TVAccountArchiveDB.archiveAccount === 'function') {
                    let cachedDeals = [];
                    try {
                        const idbPrev = await this._readArchiveRecord(targetAcc.id);
                        if (idbPrev && Array.isArray(idbPrev.history) && idbPrev.history.length > 0) cachedDeals = idbPrev.history;
                    } catch (_) {}
                    const bpHist = (window.TVBrokerPanel && window.TVBrokerPanel.historyCache && window.TVBrokerPanel.historyCache.get(String(targetAcc.id))) || null;
                    const bpRows = Array.isArray(bpHist) ? bpHist : (bpHist && Array.isArray(bpHist.rows) ? bpHist.rows : []);
                    if (bpRows.length > cachedDeals.length) cachedDeals = bpRows;
                    if (cachedDeals.length === 0) {
                        try {
                            const fetched = await this.fetchOrderHistory(targetAcc.id).catch(() => []);
                            if (Array.isArray(fetched) && fetched.length > 0) cachedDeals = fetched;
                        } catch (_) {}
                    }
                    const localHist = this.getStoredTradeHistory(targetAcc.id);
                    if (localHist.length > cachedDeals.length) cachedDeals = localHist;
                    await window.TVAccountArchiveDB.archiveAccount('mt5', {
                        accountId: String(targetAcc.id),
                        canonId: targetLogin ? `${targetLogin}_${targetAcc.server || ''}` : String(targetAcc.id),
                        login: targetLogin,
                        label: targetAcc.nickname || targetAcc.broker || `MT5 #${targetLogin || targetAcc.id}`,
                        server: targetAcc.server || '',
                        currency: targetAcc.currency || 'USD',
                        summary: {
                            balance: Number(targetAcc.balance || 0),
                            equity: Number(targetAcc.equity || targetAcc.balance || 0),
                            netPnl: cachedDeals.reduce((s, d) => s + Number(d.profit || 0) + Number(d.swap || 0) + Number(d.commission || 0) + Number(d.fee || 0), 0)
                        }
                    }, { history: cachedDeals }).catch(() => {});
                }

                // Clean from local state and caches
                const deletedIds = new Set([String(id), ...(targetLogin ? [targetLogin] : []), ...matchingAccs.filter(a => contactedEpIds.has(a.endpointId)).map(a => String(a.id))]);
                deletedIds.forEach(did => {
                    this.pausedAccountIds.delete(did);
                    this.multiAccountSelection.delete(did);
                    if (this._accountSymbolsCache) this._accountSymbolsCache.delete(did);
                    localStorage.removeItem(`mt5_symbols_${did}`);
                });

                if (this.activeAccountId && deletedIds.has(String(this.activeAccountId))) {
                    this.activeAccountId = null;
                }

                this.accounts = this.accounts.filter(a => !deletedIds.has(String(a.id)));
                await this.syncAccounts(true);
                return true;
            } catch (e) {
                console.error('[MT5API] Failed to delete account across bridges:', e);
            }
            return false;
        }

        // --- MT5 Symbol Catalog & Instant In-Memory Search ---
        async loadAllSymbolsCache() {
            if (this._loadingSymbolsPromise) return this._loadingSymbolsPromise;
            this._loadingSymbolsPromise = (async () => {
                try {
                    const acc = this.getActiveAccount();
                    const ep = this.getEndpointForAccount(acc ? acc.id : null);
                    if (!ep) return this.getMockSymbols();

                    // 1. Try WebSocket RPC first
                    try {
                        const wsRes = await this.wsRequest(ep.id, {
                            action: 'get_symbols',
                            account_id: acc ? acc.id : null
                        }, 3500);
                        if (wsRes && wsRes.symbols && wsRes.symbols.length > 0) {
                            this._allSymbols = wsRes.symbols;
                            if (!this._symbolMap) this._symbolMap = new Map();
                            this._allSymbols.forEach(s => {
                                this._symbolMap.set(String(s.symbol || s.name || '').toUpperCase(), s);
                            });
                            console.log(`[MT5API] Cached ${this._allSymbols.length} MT5 symbols in local memory via WebSocket.`);
                            this.notifySymbolSpecListeners();
                            return this._allSymbols;
                        }
                    } catch (_) {}

                    // 2. HTTP REST fallback
                    if (!this._canFetchResource(ep, acc ? acc.id : null, { requireConnectedAccount: false })) return this.getMockSymbols();
                    const accParam = acc ? `?account_id=${encodeURIComponent(acc.id)}` : '';
                    const fetchSyms = (base) => fetch(`${String(base).replace(/\/+$/, '')}/api/symbols${accParam}`, { headers: this.getReqHeaders(ep), signal: AbortSignal.timeout(8000) });
                    let res = await fetchSyms(ep.url);
                    if ((res.status === 404 || res.status === 502 || res.status === 503) && ep.gistId) {
                        const sync = await this.syncEndpointFromGist(ep.id, false).catch(() => null);
                        if (sync && sync.url) {
                            this.ensureWebSocket();
                            res = await fetchSyms(sync.url);
                        }
                    }
                    if (!res.ok) throw window.TVMt5TunnelGuard?.makeHttpErr?.(ep, res.status) || new Error(`HTTP ${res.status}`);
                    const data = await res.json();
                    const list = Array.isArray(data.symbols) ? data.symbols : [];
                    if (list.length === 0) {
                        console.warn('[MT5API] Worker returned 0 symbols (terminal may still be connecting); using fallback catalog temporarily.');
                        return this.getMockSymbols();
                    }
                    this._allSymbols = list;
                    if (!this._symbolMap) this._symbolMap = new Map();
                    this._allSymbols.forEach(s => {
                        this._symbolMap.set(String(s.symbol || s.name || '').toUpperCase(), s);
                    });
                    console.log(`[MT5API] Cached ${this._allSymbols.length} MT5 symbols in local memory for instant search.`);
                    this.notifySymbolSpecListeners();
                    return this._allSymbols;
                } catch (e) {
                    console.warn('[MT5API] Failed to cache symbols:', e.message);
                    return this.getMockSymbols();
                } finally {
                    this._loadingSymbolsPromise = null;
                }
            })();
            return this._loadingSymbolsPromise;
        }

        async getSymbolsForAccount(accountId) {
            if (!accountId) return this._allSymbols || [];
            const accId = String(accountId);
            if (!this._accountSymbolsCache) this._accountSymbolsCache = new Map();

            // 1. In-memory cache hit
            if (this._accountSymbolsCache.has(accId)) {
                const mem = this._accountSymbolsCache.get(accId);
                if (Array.isArray(mem) && mem.length > 0) return mem;
            }

            // 2. localStorage cache hit
            try {
                const local = localStorage.getItem(`mt5_symbols_${accId}`);
                if (local) {
                    const parsed = JSON.parse(local);
                    if (Array.isArray(parsed) && parsed.length > 0) {
                        this._accountSymbolsCache.set(accId, parsed);
                        return parsed;
                    }
                }
            } catch (_) {}

            // 3. Direct fetch from bridge (WebSocket RPC first, HTTP fallback)
            try {
                const ep = this.getEndpointForAccount(accId);
                if (ep) {
                    // Try WebSocket RPC
                    try {
                        const wsRes = await this.wsRequest(ep.id, {
                            action: 'get_symbols',
                            account_id: accId
                        }, 10000);
                        if (wsRes && wsRes.symbols && wsRes.symbols.length > 0) {
                            this._accountSymbolsCache.set(accId, wsRes.symbols);
                            try {
                                const lean = wsRes.symbols.length > 500
                                    ? wsRes.symbols.map(s => ({ name: s.name || s.symbol, category: s.category || s.type || 'Other', digits: s.digits, min_lot: s.min_lot, max_lot: s.max_lot, lot_step: s.lot_step, description: s.description }))
                                    : wsRes.symbols;
                                localStorage.setItem(`mt5_symbols_${accId}`, JSON.stringify(lean));
                            } catch (_) {}
                            return wsRes.symbols;
                        }
                    } catch (_) {}

                    // HTTP fallback
                    if (this._canFetchResource(ep, accId)) {
                        const res = await fetch(`${ep.url}/api/symbols?account_id=${encodeURIComponent(accId)}`, {
                            headers: this.getReqHeaders(ep),
                            signal: AbortSignal.timeout(25000)
                        });
                        if (res.ok) {
                            const data = await res.json();
                            const syms = data.symbols || [];
                            if (syms.length > 0) {
                                this._accountSymbolsCache.set(accId, syms);
                                try {
                                    const lean = syms.length > 500
                                        ? syms.map(s => ({ name: s.name || s.symbol, category: s.category || s.type || 'Other', digits: s.digits, min_lot: s.min_lot, max_lot: s.max_lot, lot_step: s.lot_step, description: s.description }))
                                        : syms;
                                    localStorage.setItem(`mt5_symbols_${accId}`, JSON.stringify(lean));
                                } catch (_) {}
                                return syms;
                            }
                        }
                    }
                }
            } catch (e) {
                console.warn(`[MT5API] Failed to fetch symbols for account ${accId}:`, e.message);
            }

            return this._allSymbols || this.getMockSymbols();
        }

        async fetchSymbols(search = '', category = '', targetAccountId = null) {
            let all = null;
            if (targetAccountId) {
                all = await this.getSymbolsForAccount(targetAccountId);
            } else {
                if (!this._allSymbols || this._allSymbols.length === 0) {
                    await this.loadAllSymbolsCache();
                }
                all = (this._allSymbols && this._allSymbols.length > 0) ? this._allSymbols : this.getMockSymbols();
            }

            if (!Array.isArray(all) || all.length === 0) {
                all = this.getMockSymbols();
            }

            let filtered = all;

            if (category) {
                const catLower = category.toLowerCase().trim();
                filtered = filtered.filter(s => {
                    const t = (s.type || '').toLowerCase();
                    const c = (s.category || '').toLowerCase();
                    return t === catLower || c.includes(catLower);
                });
            }

            if (search) {
                const q = search.toUpperCase().trim();
                const exact = [];
                const starts = [];
                const contains = [];

                for (let i = 0; i < filtered.length; i++) {
                    const s = filtered[i];
                    const sym = (s.symbol || s.name || '').toUpperCase();
                    const desc = (s.description || '').toUpperCase();

                    if (sym === q) {
                        exact.push(s);
                    } else if (sym.startsWith(q)) {
                        starts.push(s);
                    } else if (sym.includes(q) || desc.includes(q)) {
                        contains.push(s);
                    }
                }

                return [...exact, ...starts, ...contains];
            }

            const POPULAR = ['XAUUSD', 'EURUSD', 'GBPUSD', 'USDJPY', 'US30', 'USTEC', 'US500', 'BTCUSD', 'ETHUSD', 'XAGUSD', 'AUDUSD', 'USDCAD', 'USDCHF'];
            const popSet = new Set(POPULAR);
            const boosted = [];
            const regular = [];

            for (let i = 0; i < filtered.length; i++) {
                const s = filtered[i];
                if (popSet.has(s.symbol.toUpperCase())) {
                    boosted.push(s);
                } else {
                    regular.push(s);
                }
            }

            boosted.sort((a, b) => POPULAR.indexOf(a.symbol.toUpperCase()) - POPULAR.indexOf(b.symbol.toUpperCase()));
            return [...boosted, ...regular];
        }

        _saveSymbolInfoCache(c, s) {
            if (!c || !s) return;
            try {
                const raw = localStorage.getItem('tv_mt5_syminfo_cache_v1');
                const m = (raw && JSON.parse(raw)) || {};
                m[c] = { description: s.description || c, type: s.type || '', digits: s.digits, pricescale: s.pricescale, timezone: s.timezone || '', earliest_time: s.earliest_time || 0, earliest_time_ms: s.earliest_time_ms || 0, earliest_date: s.earliest_date || '' };
                const ks = Object.keys(m);
                if (ks.length > 40) delete m[ks[0]];
                localStorage.setItem('tv_mt5_syminfo_cache_v1', JSON.stringify(m));
            } catch (_) {}
        }
        _cacheSymbolInfo(clean, info, skipSave) {
            if (!info) return;
            if (!skipSave) info._fetchedAt = Date.now();
            (this._symbolMap || (this._symbolMap = new Map())).set(clean, info);
            if (info.earliest_time_ms) (window._symbolEarliestTime || (window._symbolEarliestTime = {}))[clean] = info.earliest_time_ms;
            if (info.earliest_date) (window._symbolEarliestDate || (window._symbolEarliestDate = {}))[clean] = info.earliest_date;
            if (!skipSave) this._saveSymbolInfoCache(clean, info);
        }

        async fetchSymbolInfo(symbol, targetAccountId = null, forceRefresh = false) {
            const clean = (symbol || 'EURUSD').split(':').pop().toUpperCase().trim();
            if (!forceRefresh) {
                const cached = this.getSymbolInfo(clean);
                if (cached) return cached;
            }
            try {
                const acc = targetAccountId 
                    ? (this.accounts.find(a => String(a.id) === String(targetAccountId)) || this.getActiveAccount())
                    : this.getActiveAccount();
                if (!acc) return null;
                const ep = this.getEndpointForAccount(acc ? acc.id : null);
                if (!ep || !ep.enabled || ep.status !== 'online') return null;

                // 1. Try WebSocket RPC first
                try {
                    const wsRes = await this.wsRequest(ep.id, {
                        action: 'get_symbol_info',
                        symbol: clean,
                        account_id: acc ? acc.id : null
                    }, 3000);
                    if (wsRes && wsRes.symbol_info) {
                        this._cacheSymbolInfo(clean, wsRes.symbol_info);
                        return wsRes.symbol_info;
                    }
                } catch (_) {}

                // 2. HTTP REST fallback
                if (!ep.url) return null;
                const accParam = acc ? `&account_id=${encodeURIComponent(acc.id)}` : '';
                const fetchSymInfo = (base) => fetch(`${String(base).replace(/\/+$/, '')}/api/symbol_info?symbol=${encodeURIComponent(clean)}${accParam}`, {
                    headers: this.getReqHeaders(ep),
                    signal: AbortSignal.timeout(8000)
                });
                let res = await fetchSymInfo(ep.url);
                if ((res.status === 404 || res.status === 502 || res.status === 503) && ep.gistId) {
                    const sync = await this.syncEndpointFromGist(ep.id, false).catch(() => null);
                    if (sync && sync.changed && sync.url) {
                        this.ensureWebSocket();
                        res = await fetchSymInfo(sync.url);
                    }
                }
                if (res.ok) {
                    const data = await res.json();
                    if (data.symbol_info) {
                        this._cacheSymbolInfo(clean, data.symbol_info);
                        return data.symbol_info;
                    }
                }
            } catch (_) {}
            return null;
        }

        getSymbolInfo(symbol) {
            const clean = (symbol || 'EURUSD').split(':').pop().toUpperCase().trim();
            if (this._symbolMap && this._symbolMap.has(clean)) return this._symbolMap.get(clean);
            try {
                const m = JSON.parse(localStorage.getItem('tv_mt5_syminfo_cache_v1') || 'null');
                const hit = m && m[clean];
                if (hit) { this._cacheSymbolInfo(clean, hit, true); return hit; }
            } catch (_) {}
            return null;
        }

        isMt5Symbol(symbol) {
            if (!symbol) return false;
            const s = String(symbol).toUpperCase().trim();
            if (s.startsWith('MT5:')) return true;
            const clean = s.split('|')[0].split(':').pop().trim();
            if (this._symbolMap && this._symbolMap.has(clean)) return true;
            const KNOWN_BROKERS = ['THE 5%ERS', 'FUNDEDNEXT', 'FTMO', 'EXNESS', 'IC MARKETS', 'PEPPERSTONE', 'VANTAGE', 'METAQUOTES', 'OCTAFX', 'XM', 'FBS', 'HFM', 'AVATRADE', 'ROBOFOREX', 'TICKMILL', 'FXPRO', 'IG'];
            if (KNOWN_BROKERS.some(b => s.startsWith(b + ':'))) return true;
            if (this.accounts && this.accounts.some(a => s.startsWith(this.getCleanBrokerExchange(a) + ':'))) return true;
            const POPULAR = ['EURUSD', 'GBPUSD', 'USDJPY', 'USDCHF', 'USDCAD', 'AUDUSD', 'NZDUSD', 'XAUUSD', 'XAGUSD', 'US30', 'USTEC', 'US500', 'DE40', 'UK100', 'BTCUSD', 'ETHUSD', 'WTI', 'BRENT', 'XTIUSD', 'XBRUSD', 'USOIL', 'UKOIL', 'NGAS', 'NAS100', 'SP500', 'GER40', 'DJ30'];
            return POPULAR.some(p => clean.startsWith(p));
        }

        getMockSymbols(query = '') {
            const POPULAR = [
                { symbol: 'XAUUSD', name: 'XAUUSD', full_name: 'MT5:XAUUSD', description: 'Gold vs US Dollar', category: 'Metals', digits: 2, pricescale: 100, type: 'commodity', tradeable: true },
                { symbol: 'XAGUSD', name: 'XAGUSD', full_name: 'MT5:XAGUSD', description: 'Silver vs US Dollar', category: 'Metals', digits: 2, pricescale: 100, type: 'commodity', tradeable: true },
                { symbol: 'EURUSD', name: 'EURUSD', full_name: 'MT5:EURUSD', description: 'Euro vs US Dollar', category: 'Forex', digits: 5, pricescale: 100000, type: 'forex', tradeable: true },
                { symbol: 'GBPUSD', name: 'GBPUSD', full_name: 'MT5:GBPUSD', description: 'British Pound vs US Dollar', category: 'Forex', digits: 5, pricescale: 100000, type: 'forex', tradeable: true },
                { symbol: 'USDJPY', name: 'USDJPY', full_name: 'MT5:USDJPY', description: 'US Dollar vs Japanese Yen', category: 'Forex', digits: 3, pricescale: 1000, type: 'forex', tradeable: true },
                { symbol: 'US30', name: 'US30', full_name: 'MT5:US30', description: 'Wall Street 30 Index', category: 'Indexes', digits: 1, pricescale: 10, type: 'index', tradeable: true },
                { symbol: 'USTEC', name: 'USTEC', full_name: 'MT5:USTEC', description: 'US Tech 100 Index', category: 'Indexes', digits: 2, pricescale: 100, type: 'index', tradeable: true },
                { symbol: 'US500', name: 'US500', full_name: 'MT5:US500', description: 'US SPX 500 Index', category: 'Indexes', digits: 2, pricescale: 100, type: 'index', tradeable: true },
                { symbol: 'BTCUSD', name: 'BTCUSD', full_name: 'MT5:BTCUSD', description: 'Bitcoin vs US Dollar', category: 'Crypto', digits: 2, pricescale: 100, type: 'crypto', tradeable: true },
                { symbol: 'ETHUSD', name: 'ETHUSD', full_name: 'MT5:ETHUSD', description: 'Ethereum vs US Dollar', category: 'Crypto', digits: 2, pricescale: 100, type: 'crypto', tradeable: true },
            ];
            if (!query) return POPULAR;
            const q = query.toUpperCase();
            return POPULAR.filter(s => s.symbol.includes(q) || s.description.toUpperCase().includes(q));
        }

        // --- Datafeed Historical Bars ---
        async fetchQuotes(symbols, targetAccountId = null) {
            if (!symbols || (Array.isArray(symbols) && symbols.length === 0)) return {};
            try {
                const symParam = Array.isArray(symbols) ? symbols.join(',') : symbols;
                const acc = targetAccountId 
                    ? (this.accounts.find(a => String(a.id) === String(targetAccountId)) || this.getActiveAccount())
                    : this.getActiveAccount();
                if (!acc) return {};
                const ep = this.getEndpointForAccount(acc ? acc.id : null);
                if (!ep || !ep.enabled || ep.status !== 'online') return {};

                let quotes = null;

                // 1. Try WebSocket RPC first
                try {
                    const wsRes = await this.wsRequest(ep.id, {
                        action: 'get_quotes',
                        symbols: symParam,
                        account_id: acc ? acc.id : null
                    }, 3000);
                    if (wsRes && wsRes.quotes) {
                        quotes = wsRes.quotes;
                    }
                } catch (_) {}

                // 2. HTTP REST fallback (skip dead/unauthorized endpoints so background polling doesn't flood network errors)
                if (!quotes && ep.url && ep.status !== 'offline' && ep.status !== 'unauthorized') {
                    const accParam = acc ? `&account_id=${encodeURIComponent(acc.id)}` : '';
                    const url = `${ep.url}/api/quotes?symbols=${encodeURIComponent(symParam)}${accParam}`;
                    const res = await fetch(url, { headers: this.getReqHeaders(ep) });
                    if (res.ok) {
                        const data = await res.json();
                        quotes = data.quotes || {};
                    }
                }

                if (!quotes) quotes = {};
                if (quotes && typeof quotes === 'object') {
                    const qAccId = acc ? String(acc.id || '') : '';
                    for (const [qSym, qVal] of Object.entries(quotes)) {
                        this._recordLiveQuote(qSym, qVal, qAccId);
                    }
                }

                const POPULAR_DEFAULTS = {
                    'BTCUSD': { last: 67420.50, open: 66880.00, change: 0.81, bid: 67415.00, ask: 67425.00 },
                    'ETHUSD': { last: 2640.20, open: 2615.00, change: 0.96, bid: 2639.50, ask: 2641.00 }
                };
                for (const s of (Array.isArray(symbols) ? symbols : [symbols])) {
                    const clean = s.split(':').pop().toUpperCase().trim();
                    if (!quotes[clean] && POPULAR_DEFAULTS[clean]) {
                        quotes[clean] = { symbol: clean, ...POPULAR_DEFAULTS[clean] };
                    }
                }
                return quotes;
            } catch (e) {
                return {};
            }
        }

        async fetchBars(symbol, resolution, from = null, to = null, count = 500, accountId = null, opts = {}) {
            const isFastBoot = Boolean(opts && opts.fastBoot);
            const cleanSym = (symbol || 'EURUSD').split(':').pop();
            let acc = accountId
                ? (this.accounts.find(a => String(a.id) === String(accountId)) || this.getActiveAccount())
                : this.getActiveAccount();
            let targetAccId = acc ? acc.id : null;
            let ep = this.getEndpointForAccount(targetAccId);
            if (!this._canFetchResource(ep, targetAccId, { allowConnectingWs: true, requireConnectedAccount: false, allowUnknown: isFastBoot })) {
                const syncWait = (this._bootGistGatePromise && !this._bootGistGateSettled)
                    ? Promise.resolve(this._bootGistGatePromise).then(() => this._activeSyncPromise)
                    : this._activeSyncPromise;
                if (syncWait) await Promise.race([syncWait, new Promise(r => setTimeout(r, isFastBoot ? 2200 : 3000))]).catch(() => {});
                acc = accountId ? (this.accounts.find(a => String(a.id) === String(accountId)) || this.getActiveAccount()) : this.getActiveAccount();
                targetAccId = acc ? acc.id : null;
                ep = this.getEndpointForAccount(targetAccId);
                if (!this._canFetchResource(ep, targetAccId, { allowConnectingWs: true, requireConnectedAccount: false, allowUnknown: isFastBoot })) return [];
            }
            if (!acc) return [];
            const wsSock = this.wsSockets && this.wsSockets.get(ep.id);
            const wsOpen = Boolean(wsSock && wsSock.readyState === WebSocket.OPEN);

            // 1. Try WebSocket RPC first
            if (ep && wsOpen) {
                try {
                    const wsTimeout = isFastBoot
                        ? 4500
                        : ((Number(count) > 1000 || (to && from && (to - from) > 86400 * 2)) ? 13000 : 9000);
                    const wsRes = await this.wsRequest(ep.id, {
                        action: 'get_bars',
                        symbol: cleanSym,
                        resolution: String(resolution),
                        count: Number(count) || 500,
                        from: from ? Math.floor(from) : null,
                        to: to ? Math.ceil(to) : null,
                        account_id: targetAccId
                    }, wsTimeout);

                    if (wsRes && wsRes.success && Array.isArray(wsRes.bars)) {
                        ep.status = 'online';
                        if (wsRes.earliest_time_ms) {
                            if (!window._symbolEarliestTime) window._symbolEarliestTime = {};
                            window._symbolEarliestTime[cleanSym] = wsRes.earliest_time_ms;
                        }
                        if (wsRes.earliest_date) {
                            if (!window._symbolEarliestDate) window._symbolEarliestDate = {};
                            window._symbolEarliestDate[cleanSym] = wsRes.earliest_date;
                        }
                        return wsRes.bars;
                    }
                } catch (_) {}
            }

            // 2. HTTP REST fallback (matches 12s backend bar fetch + auto-recovers rotated tunnel URLs)
            try {
                if (!ep || !ep.url) return [];
                const accParam = acc ? `&account_id=${encodeURIComponent(acc.id)}` : '';
                let rangeParams = '';
                if (from && to) {
                    rangeParams = `&from=${Math.floor(from)}&to=${Math.ceil(to)}`;
                }
                const pathAndQuery = `/api/bars?symbol=${encodeURIComponent(cleanSym)}&resolution=${encodeURIComponent(resolution)}&count=${count}${rangeParams}${accParam}`;
                const httpTimeout = isFastBoot
                    ? 5500
                    : ((Number(count) > 1000 || (to && from && (to - from) > 86400 * 2)) ? 15000 : 12000);
                const doFetchBars = (base) => fetch(`${String(base).replace(/\/+$/, '')}${pathAndQuery}`, {
                    headers: this.getReqHeaders(ep),
                    signal: AbortSignal.timeout(httpTimeout)
                });
                let res = await doFetchBars(ep.url);
                if ((res.status === 404 || res.status === 502 || res.status === 503 || res.status === 504) && ep.gistId) {
                    const sync = await Promise.race([
                        this.syncEndpointFromGist(ep.id, false).catch(() => null),
                        new Promise(r => setTimeout(() => r(null), isFastBoot ? 1500 : 4000))
                    ]);
                    if (sync && sync.changed && sync.url) {
                        this.ensureWebSocket();
                        res = await doFetchBars(sync.url);
                    }
                }
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                const data = await res.json();
                ep.status = 'online';
                if (data.earliest_time_ms) {
                    if (!window._symbolEarliestTime) window._symbolEarliestTime = {};
                    window._symbolEarliestTime[cleanSym] = data.earliest_time_ms;
                }
                if (data.earliest_date) {
                    if (!window._symbolEarliestDate) window._symbolEarliestDate = {};
                    window._symbolEarliestDate[cleanSym] = data.earliest_date;
                }
                return data.bars || [];
            } catch (e) {
                if (ep && ep.gistId && !this._isPlaceholderEndpointUrl(ep.url) && (!navigator || navigator.onLine !== false)) {
                    try {
                        const sync = await Promise.race([this.syncEndpointFromGist(ep.id, false).catch(() => null), new Promise(r => setTimeout(() => r(null), 2200))]);
                        if (sync && sync.changed && sync.url) {
                            this.ensureWebSocket();
                            const r2 = await fetch(`${String(sync.url).replace(/\/+$/, '')}${pathAndQuery}`, { headers: this.getReqHeaders(ep), signal: AbortSignal.timeout(isFastBoot ? 4500 : 8000) });
                            if (r2.ok) { const d2 = await r2.json(); ep.status = 'online'; return d2.bars || []; }
                        }
                    } catch (_) {}
                }
                console.warn('[MT5API] fetchBars failed, using fallback:', e);
                return [];
            }
        }

        async triggerHFSync(symbol, server = null) {
            if (window.MT5_HF_SYNC_ENABLED !== true) return { success: false, disabled: true };
            try {
                const ep = this.getActiveEndpoint();
                if (!this._canFetchResource(ep, null, { requireConnectedAccount: false })) return;
                const cleanSym = String(symbol || '').split(':').pop().toUpperCase().trim();
                const headers = this.getReqHeaders(ep);
                await fetch(`${ep.url}/api/hf/sync`, {
                    method: 'POST',
                    headers,
                    body: JSON.stringify({ symbol: cleanSym, server: server || null })
                });
            } catch (_) {}
        }

        // --- Curated HF Universe Management (Max 50 / category) ---
        canonicalizeSymbol(symbol) {
            let clean = String(symbol || '').toUpperCase().trim();
            clean = clean.split(':').pop();
            clean = clean.replace(/(\.US|\.M|\.RAW|\.PRO|\.ECN|\.STD|\.I|_I|_SB|\+)$/i, '');
            clean = clean.replace(/#\d+$/, '');
            const aliases = {
                'GOLD': 'XAUUSD', 'SILVER': 'XAGUSD', 'PLATINUM': 'XPTUSD', 'PALLADIUM': 'XPDUSD',
                'WTI': 'USOIL', 'BRENT': 'UKOIL', 'CRUDE': 'USOIL', 'OIL': 'USOIL',
                'USOILCASH': 'USOIL', 'UKOILCASH': 'UKOIL', 'BRENTCASH': 'UKOIL', 'NATGAS': 'NGAS',
                'DJI': 'US30', 'DJ30': 'US30', 'WS30': 'US30',
                'SPX': 'US500', 'SP500': 'US500', 'SPX500': 'US500',
                'NAS100': 'US100', 'NDX': 'US100', 'NDX100': 'US100', 'USTEC': 'US100',
                'DAX': 'GER40', 'DE40': 'GER40', 'GER30': 'GER40',
                'EUSTX50': 'EU50', 'FTSE': 'UK100', 'CAC': 'FRA40',
                'NIKKEI': 'JP225', 'N225': 'JP225', 'HANGSENG': 'HK50', 'HSI': 'HK50',
                'BTC': 'BTCUSD', 'ETH': 'ETHUSD', 'SOL': 'SOLUSD'
            };
            return aliases[clean] || clean;
        }

        getDefaultUniverse() {
            return {
                max_per_category: 50,
                categories: {
                    forex: [
                        "EURUSD", "GBPUSD", "USDJPY", "USDCHF", "USDCAD", "AUDUSD", "NZDUSD",
                        "EURGBP", "EURJPY", "EURCHF", "EURAUD", "EURCAD", "EURNZD", "EURSEK", "EURNOK",
                        "GBPJPY", "GBPCHF", "GBPAUD", "GBPCAD", "GBPNZD",
                        "AUDJPY", "CADJPY", "CHFJPY", "NZDJPY",
                        "AUDCAD", "AUDNZD", "AUDCHF", "NZDCAD", "NZDCHF", "CADCHF",
                        "USDSEK", "USDNOK", "USDMXN", "USDZAR", "USDSGD", "USDHKD", "USDCNH", "USDTRY", "USDPLN",
                        "AUDSGD", "NZDSGD", "SGDJPY", "EURSGD", "GBPSGD", "EURHKD", "EURHUF"
                    ],
                    nasdaq: [
                        "AAPL", "MSFT", "NVDA", "AMZN", "GOOGL", "META", "TSLA", "AVGO", "ASML", "ADBE",
                        "AMD", "QCOM", "NFLX", "INTC", "CSCO", "TXN", "AMAT", "MU", "CRM", "ORCL",
                        "SPY", "QQQ", "IWM", "DIA", "SOXX", "XLK", "XLF", "XLE", "XLV", "XLI",
                        "JPM", "V", "MA", "BAC", "WMT", "PG", "JNJ", "UNH", "HD", "DIS",
                        "BA", "CAT", "GE", "XOM", "CVX", "LLY", "ABBV", "PFE", "COST", "KO"
                    ],
                    crypto: [
                        "BTCUSD", "ETHUSD", "SOLUSD", "BNBUSD", "XRPUSD", "ADAUSD", "DOGEUSD", "AVAXUSD",
                        "DOTUSD", "LINKUSD", "MATICUSD", "LTCUSD", "BCHUSD", "NEARUSD", "ATOMUSD", "UNIUSD",
                        "ICPUSD", "ETCUSD", "XLMUSD", "FILUSD"
                    ],
                    commodity: [
                        "XAUUSD", "XAGUSD", "XPTUSD", "XPDUSD",
                        "USOIL", "UKOIL", "NGAS", "COPPER",
                        "WHEAT", "CORN", "SOYBEAN", "COFFEE", "SUGAR"
                    ],
                    index: [
                        "US30", "US500", "US100", "US2000",
                        "GER40", "UK100", "FRA40", "EU50", "ESP35", "ITA40",
                        "JP225", "HK50", "CHINA50", "AUS200", "VIX", "SWI20", "NTH25"
                    ]
                },
                timeframes: {
                    default: ["1m", "1D"],
                    per_ticker: {
                        "XAUUSD": ["1m", "5m", "1h", "1D"],
                        "EURUSD": ["1m", "5m", "1h", "1D"],
                        "BTCUSD": ["1m", "5m", "1h", "1D"],
                        "US30": ["1m", "5m", "1h", "1D"],
                        "US100": ["1m", "5m", "1h", "1D"]
                    }
                }
            };
        }

        async fetchHFUniverse(force = false) {
            if (this._hfUniverse && !force && (Date.now() - (this._lastUniverseFetch || 0) < 30000)) {
                return this._hfUniverse;
            }
            try {
                const ep = this.getActiveEndpoint();
                if (ep && ep.url) {
                    const headers = this.getReqHeaders(ep);
                    const res = await fetch(`${ep.url}/api/hf/universe`, { headers });
                    if (res.ok) {
                        const data = await res.json();
                        if (data && data.success) {
                            this._hfUniverse = data;
                            this._lastUniverseFetch = Date.now();
                            window.dispatchEvent(new CustomEvent('mt5_universe_updated', { detail: data }));
                            return data;
                        }
                    }
                }
            } catch (e) {
                console.warn('[MT5API] fetchHFUniverse error:', e);
            }
            if (!this._hfUniverse) {
                this._hfUniverse = this.getDefaultUniverse();
            }
            return this._hfUniverse;
        }

        async addHFUniverseTicker(category, symbol, timeframes = null) {
            const ep = this.getActiveEndpoint();
            if (!ep || !ep.url) return { success: false, error: 'No active bridge endpoint' };
            const clean = this.canonicalizeSymbol(symbol);
            const headers = this.getReqHeaders(ep);
            const res = await fetch(`${ep.url}/api/hf/universe/add`, {
                method: 'POST',
                headers,
                body: JSON.stringify({ category: category.toLowerCase().trim(), symbol: clean, timeframes })
            });
            const data = await res.json();
            if (data && data.success) {
                await this.fetchHFUniverse(true);
            }
            return data;
        }

        async removeHFUniverseTicker(symbol, deleteHf = true) {
            const ep = this.getActiveEndpoint();
            if (!ep || !ep.url) return { success: false, error: 'No active bridge endpoint' };
            const clean = this.canonicalizeSymbol(symbol);
            const headers = this.getReqHeaders(ep);
            const res = await fetch(`${ep.url}/api/hf/universe/remove`, {
                method: 'POST',
                headers,
                body: JSON.stringify({ symbol: clean, delete_hf: deleteHf })
            });
            const data = await res.json();
            if (data && data.success) {
                await this.fetchHFUniverse(true);
            }
            return data;
        }

        async setHFUniverseTimeframes(symbol, timeframes) {
            const ep = this.getActiveEndpoint();
            if (!ep || !ep.url) return { success: false, error: 'No active bridge endpoint' };
            const clean = this.canonicalizeSymbol(symbol);
            const headers = this.getReqHeaders(ep);
            const res = await fetch(`${ep.url}/api/hf/universe/timeframes`, {
                method: 'POST',
                headers,
                body: JSON.stringify({ symbol: clean, timeframes })
            });
            const data = await res.json();
            if (data && data.success) {
                await this.fetchHFUniverse(true);
            }
            return data;
        }

        async cleanUnmanagedHFRepos() {
            const ep = this.getActiveEndpoint();
            if (!ep || !ep.url) return { success: false, error: 'No active bridge endpoint' };
            const headers = this.getReqHeaders(ep);
            const res = await fetch(`${ep.url}/api/hf/universe/clean_unmanaged`, {
                method: 'POST',
                headers
            });
            const data = await res.json();
            await this.fetchHFUniverse(true);
            return data;
        }

        async retryHFSync() {
            const ep = this.getActiveEndpoint();
            if (!ep || !ep.url) return { success: false, error: 'No active bridge endpoint' };
            const headers = this.getReqHeaders(ep);
            const res = await fetch(`${ep.url}/api/hf/retry_sync`, {
                method: 'POST',
                headers
            });
            return await res.json();
        }

        getAllManagedTickers() {
            const u = this._hfUniverse || this.getDefaultUniverse();
            const cats = u.categories || {};
            const list = [];
            const seen = new Set();
            for (const cat in cats) {
                if (Array.isArray(cats[cat])) {
                    for (const s of cats[cat]) {
                        const c = this.canonicalizeSymbol(s);
                        if (!seen.has(c)) {
                            seen.add(c);
                            list.push(c);
                        }
                    }
                }
            }
            return list;
        }

        isManagedSymbol(symbol) {
            const u = this._hfUniverse || this.getDefaultUniverse();
            const clean = this.canonicalizeSymbol(symbol);
            const cats = u.categories || {};
            for (const cat in cats) {
                if (Array.isArray(cats[cat])) {
                    if (cats[cat].some(s => this.canonicalizeSymbol(s) === clean)) return true;
                }
            }
            return false;
        }

        getTickerCategory(symbol) {
            const u = this._hfUniverse || this.getDefaultUniverse();
            const clean = this.canonicalizeSymbol(symbol);
            const cats = u.categories || {};
            for (const cat in cats) {
                if (Array.isArray(cats[cat])) {
                    if (cats[cat].some(s => this.canonicalizeSymbol(s) === clean)) return cat;
                }
            }
            return 'other';
        }

        getTickerTimeframes(symbol) {
            const u = this._hfUniverse || this.getDefaultUniverse();
            const clean = this.canonicalizeSymbol(symbol);
            const tfCfg = u.timeframes || {};
            const perTicker = tfCfg.per_ticker || {};
            if (perTicker[clean] && Array.isArray(perTicker[clean])) {
                return perTicker[clean];
            }
            return tfCfg.default || ['1m', '1D'];
        }

        // --- Real-Time Multi-Bridge WebSocket Quote Streams ---
        subscribeQuotes(symbol, resolution, callback, accountId = null) {
            if (typeof resolution === 'function') {
                callback = resolution;
                resolution = null;
            }
            const clean = (symbol || '').split(':').pop().toUpperCase().trim();
            if (clean && !this.isMt5Symbol(clean)) {
                return;
            }
            if (clean) {
                this.activeSymbol = clean;
            }
            if (resolution) {
                this.activeResolution = String(resolution);
            }

            let targetAcc = null;
            if (accountId && this.accounts) {
                targetAcc = this.accounts.find(a => String(a.id) === String(accountId));
            }
            if (!targetAcc) {
                targetAcc = this.getActiveAccount();
            }

            const targetEp = this.getEndpointForAccount(targetAcc ? targetAcc.id : null);
            const targetEpId = targetEp ? targetEp.id : null;

            if (callback) {
                this.tickListeners.set(callback, {
                    endpointId: targetEpId,
                    accountId: targetAcc ? targetAcc.id : null,
                    symbol: clean
                });
            }
            // Defer initial WebSocket/RPC subscription until vault secrets decrypt and initial Gist check settles (<1.5s)
            if (!this._secretsDecrypted && this._decryptPromise) {
                this._decryptPromise.then(() => this.subscribeQuotes(symbol, resolution, null, accountId)).catch(() => {});
                return;
            }
            if (this._bootGistGatePromise && !this._bootGistGateSettled) {
                this._bootGistGatePromise.then(() => this.subscribeQuotes(symbol, resolution, null, accountId)).catch(() => {});
                return;
            }
            this.ensureWebSocket();
            this.startFallbackTickPolling();

            // Direct subscription strictly to the specific bridge endpoint hosting this account
            if (targetEp) {
                const targetSocket = this.wsSockets.get(targetEp.id);
                if (targetSocket && targetSocket.readyState === WebSocket.OPEN) {
                    try {
                        targetSocket.send(JSON.stringify({
                            action: 'subscribe',
                            symbol: this.activeSymbol,
                            resolution: this.activeResolution || '1',
                            token: this._authTok(targetEp),
                            account_id: targetAcc ? targetAcc.id : null
                        }));
                    } catch (_) {}
                }
            } else {
                this.wsSockets.forEach((socket, epId) => {
                    if (socket && socket.readyState === WebSocket.OPEN) {
                        const ep = (this.endpoints || []).find(e => e.id === epId);
                        try {
                            socket.send(JSON.stringify({
                                action: 'subscribe',
                                symbol: this.activeSymbol,
                                resolution: this.activeResolution || '1',
                                token: this._authTok(ep),
                                account_id: targetAcc ? targetAcc.id : null
                            }));
                        } catch (_) {}
                    }
                });
            }
        }

        unsubscribeQuotes(callback) {
            this.tickListeners.delete(callback);
        }

        _recordLiveQuote(rawSym, quoteObj, accountId = '') {
            if (!rawSym || !quoteObj) return;
            const cleanSym = String(rawSym).split(':').pop().toUpperCase().trim();
            if (!cleanSym) return;
            const bid = Number(quoteObj.bid || quoteObj.last || quoteObj.close || 0);
            const ask = Number(quoteObj.ask || quoteObj.last || quoteObj.close || 0);
            if (!(bid > 0 || ask > 0)) return;
            const qRec = {
                symbol: cleanSym,
                bid: bid > 0 ? bid : ask,
                ask: ask > 0 ? ask : bid,
                last: Number(quoteObj.last || quoteObj.close || bid || ask || 0),
                time: Number(quoteObj.time || Date.now()),
                updatedAt: Date.now(),
                market_open: typeof quoteObj.market_open === 'boolean' ? quoteObj.market_open : null,
                trade_mode: quoteObj.trade_mode != null ? Number(quoteObj.trade_mode) : null,
                accountId: accountId ? String(accountId) : '',
                endpointId: quoteObj.endpointId ? String(quoteObj.endpointId) : ''
            };
            const prevRec = this._liveQuotesBySymbol ? this._liveQuotesBySymbol.get(cleanSym) : null;
            if (typeof qRec.market_open === 'boolean' && this._symbolMap) {
                const cachedSym = this._symbolMap.get(cleanSym);
                if (cachedSym) {
                    cachedSym.market_open = qRec.market_open;
                    cachedSym._fetchedAt = Date.now();
                }
            }
            if (typeof qRec.market_open === 'boolean' && prevRec && typeof prevRec.market_open === 'boolean' && prevRec.market_open !== qRec.market_open) {
                if (typeof this.fetchSymbolInfo === 'function') {
                    setTimeout(() => { this.fetchSymbolInfo(cleanSym, qRec.accountId || null, true).catch(() => {}); }, 100);
                }
            }
            if (!this._liveQuotesBySymbol) this._liveQuotesBySymbol = new Map();
            if (!this._liveQuotesByAccountSymbol) this._liveQuotesByAccountSymbol = new Map();
            const canonSym = typeof this.canonicalizeSymbol === 'function' ? this.canonicalizeSymbol(cleanSym) : cleanSym;
            const actId = this.activeAccountId ? String(this.activeAccountId) : '';
            if (!qRec.accountId || !actId || qRec.accountId === actId || !this._liveQuotesBySymbol.has(cleanSym)) {
                this._liveQuotesBySymbol.delete(cleanSym);
                this._liveQuotesBySymbol.set(cleanSym, qRec);
                if (canonSym && canonSym !== cleanSym) {
                    this._liveQuotesBySymbol.delete(canonSym);
                    this._liveQuotesBySymbol.set(canonSym, qRec);
                }
                while (this._liveQuotesBySymbol.size > 150) {
                    const oldest = this._liveQuotesBySymbol.keys().next().value;
                    if (oldest === undefined) break;
                    this._liveQuotesBySymbol.delete(oldest);
                }
            }
            if (qRec.accountId) {
                const k1 = `${qRec.accountId}:${cleanSym}`;
                this._liveQuotesByAccountSymbol.delete(k1);
                this._liveQuotesByAccountSymbol.set(k1, qRec);
                if (canonSym && canonSym !== cleanSym) {
                    const k2 = `${qRec.accountId}:${canonSym}`;
                    this._liveQuotesByAccountSymbol.delete(k2);
                    this._liveQuotesByAccountSymbol.set(k2, qRec);
                }
                while (this._liveQuotesByAccountSymbol.size > 150) {
                    const oldestAcc = this._liveQuotesByAccountSymbol.keys().next().value;
                    if (oldestAcc === undefined) break;
                    this._liveQuotesByAccountSymbol.delete(oldestAcc);
                }
            }
        }

        /** Dispatches a live tick to matching listeners, filtering by bridge, account, and symbol when specified. */
        _dispatchTickToListeners(tickMsg, endpointId) {
            const msgSym = tickMsg && tickMsg.symbol ? String(tickMsg.symbol).split(':').pop().toUpperCase().trim() : '';
            if (msgSym && tickMsg) {
                this._recordLiveQuote(msgSym, { ...tickMsg, endpointId }, tickMsg.account_id ? String(tickMsg.account_id) : '');
            }
            let deliveredToChart = false;
            this.tickListeners.forEach((info, cb) => {
                if (info && info.endpointId && endpointId && info.endpointId !== endpointId) return;
                if (tickMsg.account_id && info && info.accountId && String(tickMsg.account_id) !== String(info.accountId)) return;
                if (msgSym && info && info.symbol && info.symbol !== msgSym) return;
                deliveredToChart = true;
                try { cb(tickMsg); } catch (_) {}
            });
            if (deliveredToChart || (this.tickListeners && this.tickListeners.size === 0)) {
                this._lastTickReceivedTime = Date.now();
            }
            if (typeof window !== 'undefined' && window.TVBrokerPanel && typeof window.TVBrokerPanel.onMt5QuoteTick === 'function') {
                try { window.TVBrokerPanel.onMt5QuoteTick(tickMsg); } catch (_) {}
            }
        }

        startFallbackTickPolling() {
            if (this._fallbackTickTimer) return;
            this._fallbackTickTimer = setInterval(async () => {
                if (!this.endpoints || this.endpoints.length === 0 || !this.tickListeners || this.tickListeners.size === 0) return;
                if (this._fallbackTickInFlight) return;
                if (Date.now() - (this._lastTickReceivedTime || 0) < 1800) {
                    return;
                }

                // Group active listeners by unique symbol and accountId so every open chart gets ticks
                const targets = new Map();
                this.tickListeners.forEach((info) => {
                    if (info && info.symbol) {
                        const key = `${info.symbol}_${info.accountId || ''}`;
                        if (!targets.has(key)) {
                            targets.set(key, { symbol: info.symbol, accountId: info.accountId, endpointId: info.endpointId });
                        }
                    }
                });

                this._fallbackTickInFlight = true;
                try {
                    for (const target of targets.values()) {
                        try {
                            let targetAcc = null;
                            if (target.accountId && this.accounts) {
                                targetAcc = this.accounts.find(a => String(a.id) === String(target.accountId));
                            }
                            if (!targetAcc) targetAcc = this.getActiveAccount();
                            const ep = this.getEndpointForAccount(targetAcc ? targetAcc.id : null);
                            if (!this._canFetchResource(ep, targetAcc ? targetAcc.id : null, { requireConnectedAccount: false })) continue;
                            const accParam = targetAcc ? `&account_id=${encodeURIComponent(targetAcc.id)}` : '';
                            const url = `${ep.url}/api/tick?symbol=${encodeURIComponent(target.symbol)}&resolution=${encodeURIComponent(this.activeResolution || '1')}${accParam}`;
                            try {
                                const res = await fetch(url, { headers: this.getReqHeaders(ep), signal: AbortSignal.timeout(4500) });
                                if (res.ok) {
                                    ep._tickFailCount = 0;
                                    const data = await res.json();
                                    if (data && data.success) { ep.status = 'online'; this._lastTickReceivedTime = Date.now(); this._dispatchTickToListeners({ type: 'tick', endpointId: ep ? ep.id : null, ...data }, ep ? ep.id : null); }
                                } else if (res.status >= 500 || res.status === 404) {
                                    ep._tickFailCount = (ep._tickFailCount || 0) + 1;
                                    if (ep._tickFailCount >= 2) { this._noteEndpointFailure(ep, `HTTP ${res.status}`); window.TVMt5TunnelGuard?.fastRecoverEndpoints?.(this, { manual: false }); }
                                }
                            } catch (_) {
                                ep._tickFailCount = (ep._tickFailCount || 0) + 1;
                                if (ep._tickFailCount >= 2) { this._noteEndpointFailure(ep, 'Tick poll unreachable'); window.TVMt5TunnelGuard?.fastRecoverEndpoints?.(this, { manual: false }); }
                            }
                        } catch (_) {}
                    }
                } finally {
                    this._fallbackTickInFlight = false;
                }
            }, 1000);
        }

        ensureWebSocket() {
            // Wait for vault decryption and brief boot Gist URL sync (<1.5s) before opening WebSockets
            if (!this._secretsDecrypted && this._decryptPromise) {
                if (!this._wsWaitingDecrypt) {
                    this._wsWaitingDecrypt = true;
                    this._decryptPromise.finally(() => {
                        this._wsWaitingDecrypt = false;
                        this.ensureWebSocket();
                    });
                }
                return;
            }
            if (this._bootGistGatePromise && !this._bootGistGateSettled) {
                if (!this._wsWaitingBootGist) {
                    this._wsWaitingBootGist = true;
                    this._bootGistGatePromise.finally(() => {
                        this._wsWaitingBootGist = false;
                        this.ensureWebSocket();
                    });
                }
                return;
            }

            // Connect WebSockets to all enabled bridge endpoints that are not unauthorized
            const enabledEndpoints = (this.endpoints || []).filter(e => e && e.enabled && e.status !== 'unauthorized' && !this._isPlaceholderEndpointUrl(e.url));
            if (enabledEndpoints.length === 0) return;

            enabledEndpoints.forEach(ep => {
                const existing = this.wsSockets.get(ep.id);
                if (existing && (existing.readyState === WebSocket.OPEN || existing.readyState === WebSocket.CONNECTING)) {
                    return;
                }
                this._openEndpointWebSocket(ep);
            });
        }

        _openEndpointWebSocket(ep, opts = {}) {
            if (!ep || !ep.enabled || ep.status === 'unauthorized' || this._isPlaceholderEndpointUrl(ep.url)) return;
            if (!opts.force && !opts.replaceConnecting && !opts.makeBeforeBreak && (ep._reconnectTimer || (ep._nextRetryAt && Date.now() < ep._nextRetryAt))) return;
            const existing = this.wsSockets.get(ep.id);
            if (!opts.makeBeforeBreak && existing && existing.readyState === WebSocket.OPEN) return;
            if (existing && existing.readyState === WebSocket.CONNECTING && !opts.replaceConnecting) return;
            if (!opts.force && !opts.makeBeforeBreak && ep.status !== 'online' && String(ep.url || '').includes('.trycloudflare.com')) {
                if (!ep._wsDnsVerified || (Date.now() - (ep._wsDnsCheckedAt || 0) > 12000)) {
                    if (!ep._wsDnsChecking) {
                        ep._wsDnsChecking = true;
                        this._checkQuickTunnelDns(ep, false).then((dns) => {
                            ep._wsDnsChecking = false;
                            if (dns && dns.nxdomain) { this._noteEndpointFailure(ep, 'Quick Tunnel DNS offline (NXDOMAIN)'); return; }
                            ep._wsDnsVerified = true; ep._wsDnsCheckedAt = Date.now();
                            if (ep.enabled) this._openEndpointWebSocket(ep, opts);
                        }).catch(() => { ep._wsDnsChecking = false; });
                    }
                    return;
                }
            }

            try {
                const wsProto = ep.url.startsWith('https') ? 'wss:' : 'ws:';
                const host = ep.url.replace(/^https?:\/\//, '');
                let wsUrl = `${wsProto}//${host}/ws/quotes`;

                // Origin Zero-Trust query parameter for WebSocket
                const shield = this._getDecryptedShieldToken(ep);
                if (shield) {
                    wsUrl += (wsUrl.includes('?') ? '&' : '?') + `shield_token=${encodeURIComponent(shield)}`;
                }

                const rawKey = this._authTok(ep);

                const socket = new WebSocket(wsUrl);
                socket._createdAt = Date.now();
                // Preserve existing OPEN/CONNECTING socket until new socket wins in onopen (make-before-break)
                if (!existing || (existing.readyState !== WebSocket.CONNECTING && existing.readyState !== WebSocket.OPEN)) {
                    this.wsSockets.set(ep.id, socket);
                    if (ep.id === this.activeEndpointId || !this.ws) this.ws = socket;
                }

                let pingTimer = null;
                const sendLivePing = () => {
                    if (socket.readyState === WebSocket.OPEN) {
                        try {
                            socket.send(JSON.stringify({ action: 'ping', token: rawKey, t: performance.now() }));
                        } catch (_) {}
                    }
                };

                socket.onopen = () => {
                    if (socket.readyState !== WebSocket.OPEN) return;
                    const curBest = this.wsSockets.get(ep.id);
                    if (curBest && curBest !== socket && curBest.readyState === WebSocket.OPEN && !opts.makeBeforeBreak) {
                        try { socket.close(); } catch (_) {}
                        return;
                    }
                    this.wsSockets.set(ep.id, socket);
                    if (ep.id === this.activeEndpointId || !this.ws || this.ws === curBest) {
                        this.ws = socket;
                    }
                    if (curBest && curBest !== socket && opts.makeBeforeBreak) {
                        const closeOld = () => { try { curBest.onclose = null; curBest.onerror = null; if (curBest._pingTimer) { clearInterval(curBest._pingTimer); curBest._pingTimer = null; } curBest.close(); } catch (_) {} };
                        const hasPending = this._wsPendingRequests && Array.from(this._wsPendingRequests.values()).some(p => p && p.epId === ep.id);
                        if (hasPending) setTimeout(closeOld, 2500); else closeOld();
                    }
                    socket._connectedAt = Date.now();
                    socket._lastActivityTime = Date.now();
                        const activeToken = this._authTok(ep) || rawKey;

                        // 1. Re-subscribe all active chart / quote listeners currently registered
                        let reSubscribedCount = 0;
                        if (this.tickListeners && this.tickListeners.size > 0) {
                            const subsByAcc = new Map();
                            this.tickListeners.forEach((info) => {
                                if (info && info.symbol) {
                                    const epMatches = (!info.endpointId || info.endpointId === ep.id);
                                    if (epMatches) {
                                        const subKey = `${info.symbol}_${info.accountId || ''}`;
                                        subsByAcc.set(subKey, { symbol: info.symbol, account_id: info.accountId });
                                    }
                                }
                            });
                            subsByAcc.forEach((sub) => {
                                reSubscribedCount++;
                                try {
                                    socket.send(JSON.stringify({
                                        action: 'subscribe',
                                        symbol: sub.symbol,
                                        resolution: this.activeResolution || '1',
                                        token: activeToken,
                                        account_id: sub.account_id
                                    }));
                                } catch (_) {}
                            });
                        }

                        // 2. If no existing subscriptions were sent, send primary active symbol handshake
                        if (reSubscribedCount === 0) {
                            const acc = this.getActiveAccount();
                            const accEp = this.getEndpointForAccount(acc ? acc.id : null);
                            const handshakeAid = (acc && accEp && accEp.id === ep.id) ? acc.id : null;
                            const handshake = {
                                action: 'subscribe',
                                symbol: this.activeSymbol,
                                resolution: this.activeResolution || '1',
                                token: activeToken,
                                account_id: handshakeAid
                            };
                            try {
                                socket.send(JSON.stringify(handshake));
                            } catch (_) {}
                        }
                        socket._wsAuthed = true;

                        // 3. Chart-First: defer positions, pending orders, Dynamic SL rules, and Fleet Mirror snapshot until chart ready
                        this._afterChartReady(() => {
                            this.fetchPositions().catch(() => {});
                            this.fetchOrders().catch(() => {});
                            this.fetchDynamicSlRules().catch(() => {});
                            this.fetchFleetMirrorSnapshot().catch(() => {});
                        });

                        ep._reconnectAttempts = 0;
                        ep._gistErrBackoff = 3000;
                        const wasEpOffline = ep.status !== 'online';
                        ep.status = 'online';
                        ep.error = null;
                        if (wasEpOffline || !this.isConnected) {
                            this.syncAccounts(true).catch(() => {});
                        }
                        if (typeof window !== 'undefined' && window.TVMt5TunnelGuard && !window.TVMt5TunnelGuard.hasRenderedChartBars()) {
                            window.TVMt5TunnelGuard.onBridgeOnlineTransition(this, { bypassCooldown: true });
                        }

                        // Send instant ping and schedule continuous 2.5s live ping heartbeat
                        sendLivePing();
                        if (socket._pingTimer) clearInterval(socket._pingTimer);
                        socket._pingTimer = setInterval(sendLivePing, 2500);
                        pingTimer = socket._pingTimer;
                    };

                    socket.onmessage = (evt) => {
                        socket._lastActivityTime = Date.now();
                        try {
                            const msg = JSON.parse(evt.data);

                            // Intercept Hugging Face Parquet Archival author broadcasts
                            if (msg.hf_author) {
                                window.HF_AUTHOR = msg.hf_author;
                                try { localStorage.setItem('hf_author', msg.hf_author); } catch (_) {}
                                if (window.MT5ParquetIndex && typeof window.MT5ParquetIndex.setAuthor === 'function') {
                                    window.MT5ParquetIndex.setAuthor(msg.hf_author);
                                }
                            }

                            if (msg.req_id && this._wsPendingRequests && this._wsPendingRequests.has(msg.req_id)) {
                                const pending = this._wsPendingRequests.get(msg.req_id);
                                if (msg.type === 'order_close_all_progress' || msg.type === 'order_place_batch_progress' || msg.type === 'order_modify_batch_progress') {
                                    pending.resetTimer?.();
                                    try { pending.onProgress?.(msg); } catch (_) {}
                                    return;
                                }
                                clearTimeout(pending.timer);
                                this._wsPendingRequests.delete(msg.req_id);
                                pending.resolve(msg);
                                return;
                            }

                            if (msg.type === 'pong' && msg.t) {
                                const livePing = Math.round(performance.now() - Number(msg.t));
                                ep.ping = livePing; ep.status = 'online'; this._resetEndpointBackoff(ep);
                                if (ep.id === this.activeEndpointId) {
                                    this.pingMs = livePing;
                                }
                                this.notifyPingListeners(ep.id, livePing);
                            } else if (msg.type === 'tick') {
                                msg.endpointId = ep.id;
                                this._dispatchTickToListeners(msg, ep.id);
                            } else if (msg.type === 'positions') {
                                ep.status = 'online'; this._resetEndpointBackoff(ep);
                                const newPositions = Array.isArray(msg.positions) ? msg.positions : [];
                                // Reliably update positions strictly for accounts serviced by this WebSocket endpoint
                                const epAccounts = (this.accounts || []).filter(acc => !acc.endpointId || acc.endpointId === ep.id || acc.endpointUrl === ep.url);
                                epAccounts.forEach(acc => {
                                    const accPositions = newPositions.filter(p => this._matchesPositionAccount(p, acc));
                                    acc.positions = this.processPositionDiff(acc.id, accPositions);
                                });

                                const curActive = this.getActiveAccount();
                                if (curActive) {
                                    const activeEp = this.getEndpointForAccount(curActive.id);
                                    if (!activeEp || activeEp.id === ep.id) {
                                        const matchedAcc = epAccounts.find(a => String(a.id) === String(curActive.id));
                                        let activePos;
                                        if (matchedAcc) {
                                            activePos = matchedAcc.positions || [];
                                        } else {
                                            const rawActivePos = newPositions.filter(p => this._matchesPositionAccount(p, curActive));
                                            activePos = this.processPositionDiff(curActive.id, rawActivePos);
                                        }
                                        curActive.positions = activePos;
                                        const curAccRef = (this.accounts || []).find(a => String(a.id) === String(curActive.id));
                                        if (curAccRef) curAccRef.positions = activePos;
                                        this.positions = activePos;
                                        this._persistAccountsCache();
                                        this.notifyPositionListeners(this.positions);
                                    } else {
                                        this._persistAccountsCache();
                                        if (typeof window !== 'undefined' && window.TVBrokerPanel && typeof window.TVBrokerPanel.scheduleRefresh === 'function') {
                                            window.TVBrokerPanel.scheduleRefresh('mt5');
                                        }
                                    }
                                } else if (newPositions.length === 0 || epAccounts.length <= 1) {
                                    this.positions = newPositions;
                                    this.notifyPositionListeners(this.positions);
                                } else {
                                    this._persistAccountsCache();
                                    if (typeof window !== 'undefined' && window.TVBrokerPanel && typeof window.TVBrokerPanel.scheduleRefresh === 'function') {
                                        window.TVBrokerPanel.scheduleRefresh('mt5');
                                    }
                                }
                            } else if (msg.type === 'orders') {
                                ep.status = 'online';
                                this._applyWebSocketOrdersUpdate(ep.id, msg.orders);
                            } else if (msg.type === 'accounts') {
                                ep.status = 'online';
                                this.handleWebSocketAccountsUpdate(ep.id, msg);
                            } else if (msg.type === 'dynamic_sl') {
                                this._handleDynamicSlSnapshot(msg, ep.id);
                            } else if (msg.type === 'stealth_targets') {
                                this._handleStealthSnapshot(msg, ep.id);
                            } else if (msg.type === 'copier_links_response' || msg.type === 'copier_links') {
                                this._handleCopierLinksSnapshot(msg);
                            } else if (msg.type === 'fleet_mirror_snapshot_response') {
                                this._applyFleetMirrorSnapshot(msg, ep.id);
                            } else if (msg.type === 'hf_status' || (msg.type === 'connected' && msg.hf_status)) {
                                if (msg.bridge_build) {
                                    this.bridgeBuildInfo = { ...msg.bridge_build, endpointId: ep.id, updatedAt: Date.now() };
                                    if (typeof window !== 'undefined') {
                                        window.dispatchEvent(new CustomEvent('mt5_bridge_build_update', { detail: this.bridgeBuildInfo }));
                                    }
                                }
                                const st = msg.status || msg.hf_status;
                                const auth = msg.author || msg.hf_author;
                                if (window.MT5ParquetIndex && st) {
                                    window.MT5ParquetIndex.bridgeStatus = { ...(window.MT5ParquetIndex.bridgeStatus || {}), ...st };
                                    if (auth && auth !== 'deep776') {
                                        window.MT5ParquetIndex.setAuthor(auth);
                                    }
                                    window.dispatchEvent(new CustomEvent('mt5_hf_status_update', { detail: { status: st, author: auth } }));
                                }
                            } else if (msg.type === 'alert_event') {
                                if (typeof window !== 'undefined') {
                                    window.dispatchEvent(new CustomEvent('mt5_alert_event', { detail: msg }));
                                }
                            } else if (msg.type === 'tunnel_migration' && msg.new_url) {
                                const g = typeof window !== 'undefined' ? window.TVMt5TunnelGuard : null;
                                const rawMig = String(msg.new_url).trim().replace(/\/+$/, '');
                                const safeUrl = g ? g.validateMigrationUrl(rawMig, ep.url) : (rawMig.startsWith('https://') && !rawMig.includes('..') && !/[\s"'<>\\]/.test(rawMig) ? rawMig : null);
                                if (safeUrl && safeUrl !== ep.url) {
                                    console.log(`[MT5API] 🚀 Validated make-before-break tunnel migration for ${ep.name}.`);
                                    if (g) g.invalidateDnsCache(safeUrl);
                                    ep.url = safeUrl; ep._lastUrlChangedAt = Date.now(); ep._reconnectAttempts = 0;
                                    this._resetEndpointBackoff(ep); this.saveConfig();
                                    this._openEndpointWebSocket(ep, { replaceConnecting: true, force: true, makeBeforeBreak: true });
                                    this.syncAccounts(true);
                                }
                            }
                        } catch (_) {}
                    };

                    socket.onclose = () => {
                        if (socket._pingTimer) {
                            clearInterval(socket._pingTimer);
                            socket._pingTimer = null;
                        }
                        if (pingTimer) {
                            clearInterval(pingTimer);
                            pingTimer = null;
                        }
                        // Ignore close events from a superseded hedged challenger or loser socket
                        if (this.wsSockets.get(ep.id) !== socket) {
                            return;
                        }
                        this.wsSockets.delete(ep.id);
                        if (this.ws === socket) this.ws = null;

                        // Reject any pending RPC requests for this closed bridge
                        if (this._wsPendingRequests) {
                            this._wsPendingRequests.forEach((pending, reqId) => {
                                if (pending.epId === ep.id) {
                                    clearTimeout(pending.timer);
                                    this._wsPendingRequests.delete(reqId);
                                    pending.reject(new Error(`WebSocket disconnected for ${ep.name || ep.id}`));
                                }
                            });
                        }

                        // Deduplicate and backoff reconnect timers
                        if (ep._reconnectTimer) {
                            clearTimeout(ep._reconnectTimer);
                            ep._reconnectTimer = null;
                        }

                        ep._reconnectAttempts = (ep._reconnectAttempts || 0) + 1;
                        if (!socket._connectedAt || ep.status !== 'online') this._noteEndpointFailure(ep, ep.error || 'WebSocket disconnected');
                        const baseDelay = Math.min(15000, Math.round(1500 * Math.pow(1.5, Math.min(ep._reconnectAttempts - 1, 6))));
                        const delayMs = Math.max(baseDelay, Math.max(0, (ep._nextRetryAt || 0) - Date.now()));

                        ep._reconnectTimer = setTimeout(() => {
                            ep._reconnectTimer = null;
                            if (!ep.enabled) return;

                            const now = Date.now();
                            const gistInterval = Math.min(20000, Math.round(3500 * Math.pow(1.5, Math.min(ep._reconnectAttempts - 1, 5))));
                            const pastBootGrace = Boolean(window.__tvChartReady || (now - (this._bootedAt || 0)) > 12000);

                            if (ep.gistId && (!ep.url || pastBootGrace) && (!ep._lastGistAutoCheck || (now - ep._lastGistAutoCheck > gistInterval))) {
                                ep._lastGistAutoCheck = now;
                                this.syncEndpointFromGist(ep.id, false).then((syncRes) => {
                                    if (!syncRes || !syncRes.changed) {
                                        this.syncAccounts(false);
                                        if (ep.enabled) this.ensureWebSocket();
                                    }
                                }).catch(() => {
                                    if (ep.enabled) this.ensureWebSocket();
                                });
                            } else {
                                if (ep.enabled) this.ensureWebSocket();
                            }
                        }, delayMs);
                    };

                    socket.onerror = () => {
                        if (socket.readyState === WebSocket.OPEN) {
                            try { socket.close(); } catch (_) {}
                        }
                    };
                } catch (err) {
                    console.warn(`[MT5API] WebSocket init error for ${ep.name}:`, err);
                }
        }

        reconnectWebSocket(targetEndpointId = null) {
            if (this._wsPendingRequests) {
                this._wsPendingRequests.forEach((pending, reqId) => {
                    if (!targetEndpointId || pending.epId === targetEndpointId) {
                        clearTimeout(pending.timer);
                        pending.reject(new Error('WebSocket reconnected'));
                        this._wsPendingRequests.delete(reqId);
                    }
                });
            }
            (this.endpoints || []).forEach(ep => {
                if (!ep) return;
                if (targetEndpointId && ep.id !== targetEndpointId) return;
                ep._reconnectAttempts = 0;
                if (ep._reconnectTimer) {
                    clearTimeout(ep._reconnectTimer);
                    ep._reconnectTimer = null;
                }
            });
            this.wsSockets.forEach((sock, epId) => {
                if (targetEndpointId && epId !== targetEndpointId) return;
                if (sock._pingTimer) {
                    clearInterval(sock._pingTimer);
                    sock._pingTimer = null;
                }
                try {
                    sock.onclose = null;
                    sock.onerror = null;
                    sock.close();
                } catch (_) {}
                this.wsSockets.delete(epId);
                if (this.ws === sock) this.ws = null;
            });
            this.ensureWebSocket();
        }

        async waitForWebSocketReady(endpointId, timeoutMs = 2200) {
            const ep = (this.endpoints || []).find(e => e && e.id === endpointId);
            if (!ep || !ep.enabled || ep.status === 'unauthorized' || this._isPlaceholderEndpointUrl(ep.url)) {
                return false;
            }
            const existing = this.wsSockets && this.wsSockets.get(ep.id);
            if (existing && existing.readyState === WebSocket.OPEN) {
                return true;
            }
            if (ep._reconnectTimer) {
                clearTimeout(ep._reconnectTimer);
                ep._reconnectTimer = null;
            }
            if (this._decryptPromise && !this._secretsDecrypted) {
                try { await Promise.race([this._decryptPromise, new Promise(r => setTimeout(r, 800))]); } catch (_) {}
            }
            this.ensureWebSocket();

            const deadline = Date.now() + timeoutMs;
            while (Date.now() < deadline) {
                const s = this.wsSockets && this.wsSockets.get(ep.id);
                if (s && s.readyState === WebSocket.OPEN) {
                    return true;
                }
                if (s && (s.readyState === WebSocket.CLOSING || s.readyState === WebSocket.CLOSED)) {
                    break;
                }
                await new Promise(r => setTimeout(r, 25));
            }
            const finalSock = this.wsSockets && this.wsSockets.get(ep.id);
            return Boolean(finalSock && finalSock.readyState === WebSocket.OPEN);
        }

        wsRequest(endpointId, payload, timeoutMs = 4000, opts = null) {
            return new Promise((resolve, reject) => {
                const ep = (endpointId ? (this.endpoints || []).find(e => e.id === endpointId) : null) || this.getActiveEndpoint();
                if (!ep) return reject(new Error('No active bridge endpoint configured'));
                const socket = this.wsSockets.get(ep.id);
                if (!socket || socket.readyState !== WebSocket.OPEN) return reject(new Error(`WebSocket not connected for ${ep.name || ep.id}`));
                const reqId = `ws_req_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
                const pending = { resolve, reject, timer: null, epId: ep.id, onProgress: opts?.onProgress || null, resetTimer: null };
                pending.resetTimer = () => {
                    if (pending.timer) clearTimeout(pending.timer);
                    pending.timer = setTimeout(() => { this._wsPendingRequests?.delete(reqId); reject(new Error(`WebSocket request timed out (${timeoutMs}ms)`)); }, timeoutMs);
                };
                pending.resetTimer();
                if (!this._wsPendingRequests) this._wsPendingRequests = new Map();
                this._wsPendingRequests.set(reqId, pending);
                try { socket.send(JSON.stringify({ ...payload, req_id: reqId, token: this._authTok(ep) || undefined })); }
                catch (err) { clearTimeout(pending.timer); this._wsPendingRequests.delete(reqId); reject(err); }
            });
        }

        handleWebSocketAccountsUpdate(endpointId, data) {
            const ep = (this.endpoints || []).find(e => e.id === endpointId);
            if (!ep || !data || !Array.isArray(data.accounts)) return;

            const accountsList = data.accounts;
            const updatedEpAccounts = accountsList.map(acc => this._mergeBridgeAccountRecord(ep, acc));

            // Merge with accounts from other endpoints
            const prevActive = this.getActiveAccount();
            const wasPrevActiveConnected = Boolean(prevActive && prevActive.is_connected);

            const otherAccounts = (this.accounts || []).filter(a => a.endpointId !== ep.id);
            this.accounts = [...otherAccounts, ...updatedEpAccounts];
            this.isConnected = true;

            const wsPrimaryId = (ep.id === this.activeEndpointId && data.active_account_id) ? data.active_account_id : null;
            this.activeAccountId = this._resolveTabActiveAccountId(wsPrimaryId);
            if (String(this.activeAccountId || '') !== String(prevActive ? prevActive.id : '')) {
                const resolvedAcc = this.getActiveAccount();
                this.positions = (resolvedAcc && Array.isArray(resolvedAcc.positions))
                    ? resolvedAcc.positions.filter(p => !p.account_id || String(p.account_id) === String(resolvedAcc.id))
                    : [];
                this.orders = (resolvedAcc && Array.isArray(resolvedAcc.orders))
                    ? resolvedAcc.orders.filter(o => !o.account_id || String(o.account_id) === String(resolvedAcc.id))
                    : [];
                this.notifyPositionListeners(this.positions);
                this.notifyOrderListeners(this.orders);
            }

            // Sync is_active across sibling physical instances
            const curActive = this.getActiveAccount();
            const curLogin = curActive ? String(curActive.login || '').trim() : '';
            if (curLogin) {
                this.accounts.forEach(a => {
                    if (String(a.login || '').trim() === curLogin) {
                        a.is_active = true;
                    }
                });
            }

            this._saveAccountsCache?.(true);

            const isNowActiveConnected = Boolean(curActive && curActive.is_connected);

            // Auto-heal chart silently if active feed account transitioned to connected via WebSocket broadcast
            if (!wasPrevActiveConnected && isNowActiveConnected && curActive) {
                console.log(`[MT5API] ✨ WebSocket pushed live connection for #${curActive.login} (${curActive.server})! Resuming live feed...`);
                if (this._accountConnectingWatcherTimer) {
                    clearInterval(this._accountConnectingWatcherTimer);
                    this._accountConnectingWatcherTimer = null;
                }
                if (window.MT5UI && typeof window.MT5UI.showChartConnectedBanner === 'function') {
                    window.MT5UI.showChartConnectedBanner(curActive);
                }
                this.refreshActiveChart(false);
            }

            this.notifyAccountListeners();
        }

        // --- Orders & Positions Execution ---
        fetchPositions(accountId = null, opts = {}) {
            const g = typeof window !== 'undefined' && window.TVMt5TunnelGuard, k = `pos:${accountId || 'ALL'}`;
            return g?.dedupeAsync ? g.dedupeAsync(this, k, 1500, Boolean(opts?._confirmCloseCheck || opts?.force), () => this._fetchPositionsInner(accountId, opts), () => accountId ? this.accounts?.find(a => String(a.id) === String(accountId))?.positions : this.positions) : this._fetchPositionsInner(accountId, opts);
        }
        async _fetchPositionsInner(accountId = null, opts = {}) {
            if (accountId) {
                const ep = this.getEndpointForAccount(accountId);
                if (!ep) return [];

                const cleanLogin = String(accountId).replace(/^mt5_/, '');
                const matchAcc = (a) => String(a.id) === String(accountId) || (cleanLogin && (String(a.login) === cleanLogin || String(a.id).replace(/^mt5_/, '') === cleanLogin));
                const diffOpts = (opts && opts._confirmCloseCheck) ? { confirmedClose: true } : {};

                // 1. Try WebSocket RPC first
                try {
                    const wsRes = await this.wsRequest(ep.id, {
                        action: 'get_positions',
                        account_id: String(accountId)
                    }, 3000);
                    if (wsRes && wsRes.success && Array.isArray(wsRes.positions)) {
                        return this._applySingleAccountPositions(accountId, wsRes.positions, matchAcc, diffOpts);
                    }
                } catch (_) {}

                // 2. HTTP REST fallback (skip when endpoint is known offline/unauthorized unless forced)
                if (this._canFetchResource(ep, accountId, opts || {})) {
                    try {
                        const accParam = `?account_id=${encodeURIComponent(accountId)}`;
                        const res = await fetch(`${ep.url}/api/positions${accParam}`, {
                            headers: this.getReqHeaders(ep)
                        });
                        if (res.ok) {
                            const data = await res.json();
                            const pos = Array.isArray(data.positions) ? data.positions : [];
                            return this._applySingleAccountPositions(accountId, pos, matchAcc, diffOpts);
                        }
                    } catch (e) {}
                }
                const acc = this.accounts.find(matchAcc);
                return (acc && acc.positions) ? acc.positions : [];
            }

            // Global parallel sync: fetch positions strictly from online enabled endpoints that have added accounts!
            const viableEndpoints = (this.endpoints || []).filter(e => 
                e.enabled && 
                e.status === 'online' && 
                e.status !== 'unauthorized' &&
                (this.accounts || []).some(a => (a.endpointId === e.id || a.endpointUrl === e.url) && !this.isAccountPaused(a.id))
            );
            if (viableEndpoints.length === 0) return this.positions || [];

            const allPromises = viableEndpoints.map(async ep => {
                // Try WebSocket RPC first
                try {
                    const wsRes = await this.wsRequest(ep.id, { action: 'get_positions' }, 3000);
                    if (wsRes && wsRes.success && Array.isArray(wsRes.positions)) {
                        return {
                            epId: ep.id,
                            epUrl: ep.url,
                            ok: true,
                            positions: wsRes.positions.map(p => ({
                                ...p,
                                endpointId: ep.id,
                                endpointName: ep.name
                            }))
                        };
                    }
                } catch (_) {}

                // HTTP fallback
                if (this._canFetchResource(ep)) {
                    try {
                        const res = await fetch(`${ep.url}/api/positions`, {
                            headers: this.getReqHeaders(ep), _tvFrSilent: true,
                            signal: AbortSignal.timeout(9000)
                        });
                        if (res.ok) {
                            const data = await res.json();
                            return {
                                epId: ep.id,
                                epUrl: ep.url,
                                ok: true,
                                positions: (data.positions || []).map(p => ({
                                    ...p,
                                    endpointId: ep.id,
                                    endpointName: ep.name
                                }))
                            };
                        }
                    } catch (_) {}
                }
                return { epId: ep.id, epUrl: ep.url, ok: false, positions: [] };
            });

            const results = await Promise.allSettled(allPromises);
            const succeededEpIds = new Set();
            const succeededEpUrls = new Set();
            const combinedPositions = [];
            for (const r of results) {
                if (r.status === 'fulfilled' && r.value && r.value.ok) {
                    succeededEpIds.add(r.value.epId);
                    if (r.value.epUrl) succeededEpUrls.add(r.value.epUrl);
                    combinedPositions.push(...r.value.positions);
                }
            }

            if (succeededEpIds.size === 0) {
                return this.positions || [];
            }

            // Deduplicate positions across multi-bridge reports by ticket
            const seenTickets = new Set();
            const dedupedPositions = [];
            for (const p of combinedPositions) {
                const key = p.ticket != null ? String(p.ticket) : `${p.symbol}_${p.type}_${p.time}`;
                if (!seenTickets.has(key)) {
                    seenTickets.add(key);
                    dedupedPositions.push(p);
                }
            }

            // Distribute positions to accounts whose endpoints responded cleanly (preserve cache on transient failures)
            if (this.accounts) {
                this.accounts.forEach(a => {
                    const epResponded = (!a.endpointId && !a.endpointUrl) ||
                        succeededEpIds.has(a.endpointId) ||
                        (a.endpointUrl && succeededEpUrls.has(a.endpointUrl));
                    if (!epResponded) return;
                    const accPositions = dedupedPositions.filter(p => this._matchesPositionAccount(p, a));
                    a.positions = this.processPositionDiff(a.id, accPositions);
                });
            }

            const activeAcc = this.getActiveAccount();
            if (activeAcc) {
                const activeEpResponded = (!activeAcc.endpointId && !activeAcc.endpointUrl) ||
                    succeededEpIds.has(activeAcc.endpointId) ||
                    (activeAcc.endpointUrl && succeededEpUrls.has(activeAcc.endpointUrl));
                if (activeEpResponded) {
                    const activePos = dedupedPositions.filter(p =>
                        this._matchesPositionAccount(p, activeAcc) ||
                        (!p.account_id && (this.accounts || []).length <= 1)
                    );
                    const effectiveActive = this.processPositionDiff(activeAcc.id, activePos);
                    activeAcc.positions = effectiveActive;
                    this.positions = effectiveActive;
                }
            } else {
                this.positions = dedupedPositions;
            }
            this._persistAccountsCache();
            this.notifyPositionListeners(this.positions);
            return this.positions || [];
        }

        async _fetchOrderWithGistRetry(ep, path, fetchOpts = {}, allowRetry = true) {
            if (!ep || !ep.url) throw new Error('Bridge URL offline');
            const cleanBase = String(ep.url).replace(/\/+$/, '');
            const runFetch = (baseUrl) => fetch(`${baseUrl}${path}`, {
                ...fetchOpts,
                headers: {
                    ...this.getReqHeaders(ep),
                    ...(fetchOpts.headers || {})
                }
            });
            try {
                const res = await runFetch(cleanBase);
                if (allowRetry && (res.status === 502 || res.status === 503 || res.status === 504)) {
                    const sync = await this.syncEndpointFromGist(ep.id, false).catch(() => null);
                    const nextBase = String((sync && sync.url) || ep.url || '').replace(/\/+$/, '');
                    if (nextBase) {
                        this.ensureWebSocket();
                        return await runFetch(nextBase);
                    }
                }
                return res;
            } catch (err) {
                if (allowRetry) {
                    const sync = await this.syncEndpointFromGist(ep.id, false).catch(() => null);
                    const nextBase = String((sync && sync.url) || ep.url || '').replace(/\/+$/, '');
                    if (nextBase) {
                        this.ensureWebSocket();
                        return await runFetch(nextBase);
                    }
                }
                throw err;
            }
        }

        _resolveEffectiveOrderType(type, orderType = 'market') {
            let effectiveType = String(type || 'BUY').toUpperCase();
            if (orderType === 'exact_limit' && !effectiveType.includes('EXACT_LIMIT')) {
                return effectiveType.includes('BUY') ? 'BUY_EXACT_LIMIT' : 'SELL_EXACT_LIMIT';
            }
            if (orderType === 'limit' && !effectiveType.includes('LIMIT')) {
                return effectiveType.includes('BUY') ? 'BUY_LIMIT' : 'SELL_LIMIT';
            }
            if (orderType === 'stop' && !effectiveType.includes('STOP')) {
                return effectiveType.includes('BUY') ? 'BUY_STOP' : 'SELL_STOP';
            }
            return effectiveType;
        }

        async placeOrder({ symbol, type, orderType = 'market', price = 0.0, lots, sl = 0.0, tp = 0.0, comment = "TV Order", accountId = null, entryTimeframe = null, hideSl = null, hideTp = null, baseBufferPts = null, exactLimit = null, reduceOnly = false }) {
            try {
                const rawArgs = arguments[0] || {};
                if (!rawArgs.reduceOnly && !rawArgs._internalBypass && window.TradingEngine && typeof window.TradingEngine.isHybridMode === 'function' && window.TradingEngine.isHybridMode(symbol)) {
                    if (rawArgs.isReverse || rawArgs._isReverse || /^(?:TV Rev\b|DOM Reverse\b)/i.test(String(comment || ''))) {
                        return { success: false, blocked: true, code: 'HYBRID_REVERSE_BLOCKED', error: 'Reverse is disabled in Hybrid 1-Way Mode — close all orders to 0 first.' };
                    }
                    const lock = typeof window.TradingEngine.getHybridDirectionalLockAsync === 'function'
                        ? await window.TradingEngine.getHybridDirectionalLockAsync(symbol)
                        : null;
                    const sideU = String(type || '').toUpperCase().includes('SELL') ? 'SELL' : 'BUY';
                    if (lock && (lock.lockedSide === sideU || lock.lockedSide === 'BOTH')) {
                        return { success: false, blocked: true, code: 'HYBRID_DIRECTION_LOCK', error: lock.reason };
                    }
                }
                const targetAcc = accountId || this.activeAccountId;
                if (targetAcc && this.isAccountPaused(targetAcc)) {
                    return { success: false, error: 'Cannot place order: This account is currently paused (Standby mode). Click Resume in MT5 Fleet first.' };
                }
                const ep = this.getEndpointForAccount(targetAcc);
                if (!ep) {
                    return { success: false, error: 'Bridge endpoint is not configured or offline for this account.' };
                }
                const cleanSym = (symbol || 'EURUSD').split(':').pop();
                const effectiveType = this._resolveEffectiveOrderType(type, orderType);
                const isExactLimit = (exactLimit !== null && exactLimit !== undefined)
                    ? Boolean(exactLimit)
                    : (orderType === 'exact_limit' || effectiveType.includes('EXACT_LIMIT'));
                const resolvedEntryTf = this._normalizeTfToken(entryTimeframe || this.activeResolution || '');
                const effHideSl = (hideSl !== null && hideSl !== undefined) ? Boolean(hideSl) : (Boolean(this.globalStealthEnabled) && Number(sl) > 0);
                const effHideTp = (hideTp !== null && hideTp !== undefined) ? Boolean(hideTp) : (Boolean(this.globalStealthEnabled) && Number(tp) > 0);

                // 1. Try WebSocket RPC first (15s budget matching backend worker execution timeout)
                try {
                    const wsRes = await this.wsRequest(ep.id, {
                        action: 'order_place',
                        account_id: targetAcc,
                        symbol: cleanSym,
                        type: effectiveType,
                        price: Number(price) || 0.0,
                        lots: Number(lots),
                        sl: Number(sl) || 0.0,
                        tp: Number(tp) || 0.0,
                        comment,
                        entry_timeframe: resolvedEntryTf || null,
                        hide_sl: effHideSl,
                        hide_tp: effHideTp,
                        base_buffer_pts: baseBufferPts != null ? Number(baseBufferPts) : null,
                        exact_limit: isExactLimit,
                        reduce_only: Boolean(reduceOnly)
                    }, 15000);
                    if (wsRes && (wsRes.success !== undefined || wsRes.ticket !== undefined || wsRes.order !== undefined)) {
                        if (wsRes.success && wsRes.ticket && resolvedEntryTf) {
                            this._recordLocalTradeTimeframe(targetAcc, wsRes.ticket, resolvedEntryTf);
                        }
                        if (wsRes.success && (effHideSl || effHideTp)) {
                            this.fetchStealthTargets(targetAcc).catch(() => {});
                        }
                        if (wsRes.pending || effectiveType.includes('LIMIT') || effectiveType.includes('STOP')) {
                            this.fetchOrders(targetAcc).catch(() => {});
                        }
                        this.fetchPositions(targetAcc).catch(() => {});
                        return wsRes;
                    }
                } catch (wsErr) {
                    const msg = String((wsErr && wsErr.message) || '');
                    // CRITICAL: If order was already sent over open WS and timed out waiting for broker confirmation,
                    // do NOT fire a duplicate HTTP order_place that could open a second position.
                    if (msg.includes('timed out')) {
                        this.fetchPositions(targetAcc).catch(() => {});
                        return { success: false, uncertainTimeout: true, error: 'Order timed out waiting for broker confirmation — verify open positions before retrying.' };
                    }
                    console.warn('[MT5API] WS placeOrder fallback to HTTP:', msg);
                }

                // 2. HTTP REST fallback
                if (!ep.url) {
                    return { success: false, error: 'Bridge URL not configured' };
                }
                const res = await this._fetchOrderWithGistRetry(ep, '/api/orders/place', {
                    method: 'POST',
                    body: JSON.stringify({
                        account_id: targetAcc,
                        symbol: cleanSym,
                        type: effectiveType,
                        price: Number(price) || 0.0,
                        lots: Number(lots),
                        sl: Number(sl) || 0.0,
                        tp: Number(tp) || 0.0,
                        comment,
                        entry_timeframe: resolvedEntryTf || null,
                        hide_sl: effHideSl,
                        hide_tp: effHideTp,
                        base_buffer_pts: baseBufferPts != null ? Number(baseBufferPts) : null,
                        exact_limit: isExactLimit,
                        reduce_only: Boolean(reduceOnly)
                    })
                });
                const data = await res.json();
                if (data && data.success && data.ticket && resolvedEntryTf) {
                    this._recordLocalTradeTimeframe(targetAcc, data.ticket, resolvedEntryTf);
                }
                if (data && data.success && (effHideSl || effHideTp)) {
                    this.fetchStealthTargets(targetAcc).catch(() => {});
                }
                if (data && (data.pending || effectiveType.includes('LIMIT') || effectiveType.includes('STOP'))) {
                    this.fetchOrders(targetAcc).catch(() => {});
                }
                this.fetchPositions(targetAcc).catch(() => {});
                return data;
            } catch (e) {
                return { success: false, error: e.message };
            }
        }

        async modifyPosition({ ticket, sl, tp, hideSl = null, hideTp = null, accountId = null }) {
            try {
                const targetAcc = accountId || this.activeAccountId;
                const ep = this.getEndpointForAccount(targetAcc);
                if (!ep) return { success: false, error: 'Bridge endpoint offline' };

                const existingStealth = this.getStealthTarget ? this.getStealthTarget(ticket, targetAcc) : null;
                // Preserve existing SL or TP if the caller only provided one target
                const candidatePositions = [
                    ...(Array.isArray(this.positions) ? this.positions : []),
                    ...((this.accounts || []).flatMap(a => Array.isArray(a.positions) ? a.positions : []))
                ];
                const existingPos = candidatePositions.find(
                    p => String(p.ticket) === String(ticket) && (!targetAcc || !p.account_id || String(p.account_id) === String(targetAcc))
                );
                const curEffectiveSl = (existingStealth && existingStealth.hide_sl && existingStealth.sl) ? Number(existingStealth.sl) : Number((existingPos && existingPos.sl) || 0);
                const curEffectiveTp = (existingStealth && existingStealth.hide_tp && existingStealth.tp) ? Number(existingStealth.tp) : Number((existingPos && existingPos.tp) || 0);

                const safeSl = (sl !== undefined && sl !== null && !Number.isNaN(Number(sl)))
                    ? Number(sl)
                    : curEffectiveSl;
                const safeTp = (tp !== undefined && tp !== null && !Number.isNaN(Number(tp)))
                    ? Number(tp)
                    : curEffectiveTp;

                const wsModifyPayload = {
                    action: 'order_modify',
                    account_id: targetAcc,
                    ticket: Number(ticket),
                    sl: safeSl,
                    tp: safeTp
                };
                if (hideSl !== null && hideSl !== undefined) wsModifyPayload.hide_sl = Boolean(hideSl);
                if (hideTp !== null && hideTp !== undefined) wsModifyPayload.hide_tp = Boolean(hideTp);

                const applyLocalPatch = (finalSl, finalTp) => {
                    let changed = false;
                    const patchList = (list) => {
                        if (!Array.isArray(list)) return;
                        list.forEach(p => {
                            if (String(p.ticket) === String(ticket) && (!targetAcc || !p.account_id || String(p.account_id) === String(targetAcc))) {
                                p.sl = finalSl;
                                p.tp = finalTp;
                                changed = true;
                            }
                        });
                    };
                    patchList(this.positions);
                    (this.accounts || []).forEach(a => patchList(a.positions));
                    if (changed) {
                        this.notifyPositionListeners(this.positions);
                    }
                };

                const startedAt = Date.now();
                let wsFallbackReason = '';

                // Ensure WebSocket is open (await immediate handshake if reconnecting) so edits travel over WS
                const sock = this.wsSockets && this.wsSockets.get(ep.id);
                let wsReady = Boolean(sock && sock.readyState === WebSocket.OPEN);
                if (!wsReady) {
                    wsReady = await this.waitForWebSocketReady(ep.id, 2200);
                }

                // 1. Primary path: instant WebSocket RPC (zero HTTP/CORS preflight round-trip)
                if (wsReady) {
                    try {
                        const wsRes = await this.wsRequest(ep.id, wsModifyPayload, 15000);
                        if (wsRes && (wsRes.success !== undefined || wsRes.ticket !== undefined)) {
                            const finalSl = wsRes.broker_sl !== undefined ? Number(wsRes.broker_sl) : (wsRes.sl !== undefined ? Number(wsRes.sl) : safeSl);
                            const finalTp = wsRes.broker_tp !== undefined ? Number(wsRes.broker_tp) : (wsRes.tp !== undefined ? Number(wsRes.tp) : safeTp);
                            if (wsRes.success) {
                                if ((hideSl === true || hideTp === true) && wsRes.rule === undefined && !wsRes.stealth_supported) {
                                    return {
                                        success: false,
                                        error: 'Bridge server does not have Stealth mode running yet — pull & restart mt5-bridge-server.'
                                    };
                                }
                                applyLocalPatch(finalSl, finalTp);
                                if (wsRes.rule !== undefined) {
                                    this._applySingleStealthUpdate(targetAcc, ticket, wsRes.rule);
                                }
                                if (hideSl === true || hideTp === true) {
                                    this.fetchStealthTargets(targetAcc).catch(() => {});
                                }
                            }
                            return {
                                ...wsRes,
                                sl: finalSl,
                                tp: finalTp,
                                transport: 'websocket',
                                latencyMs: Date.now() - startedAt
                            };
                        }
                    } catch (wsErr) {
                        wsFallbackReason = wsErr.message || 'WS RPC failed';
                        console.warn('[MT5API] WS modifyPosition fallback to HTTP:', wsFallbackReason);
                    }
                } else {
                    wsFallbackReason = `WebSocket unavailable for ${ep.name || ep.id}`;
                    console.warn('[MT5API] WS modifyPosition fallback to HTTP:', wsFallbackReason);
                }

                // 2. HTTP REST fallback (only when WebSocket is unavailable or timed out)
                if (!ep.url) return { success: false, error: 'Bridge URL offline', transport: 'none', wsReason: wsFallbackReason };
                const httpBody = {
                    account_id: targetAcc,
                    ticket: Number(ticket),
                    sl: safeSl,
                    tp: safeTp
                };
                if (hideSl !== null && hideSl !== undefined) httpBody.hide_sl = Boolean(hideSl);
                if (hideTp !== null && hideTp !== undefined) httpBody.hide_tp = Boolean(hideTp);
                const res = await this._fetchOrderWithGistRetry(ep, '/api/orders/modify', {
                    method: 'POST',
                    body: JSON.stringify(httpBody)
                });
                let data = null;
                try { data = await res.json(); } catch (_) {}
                if (!res.ok || !data) {
                    const errMsg = (data && (data.error || data.detail)) || `HTTP ${res.status || 'Error'}`;
                    return {
                        success: false,
                        error: String(errMsg),
                        transport: 'http_fallback',
                        wsReason: wsFallbackReason,
                        latencyMs: Date.now() - startedAt
                    };
                }
                const finalSl = data.broker_sl !== undefined ? Number(data.broker_sl) : (data.sl !== undefined ? Number(data.sl) : safeSl);
                const finalTp = data.broker_tp !== undefined ? Number(data.broker_tp) : (data.tp !== undefined ? Number(data.tp) : safeTp);
                if (data.success) {
                    if ((hideSl === true || hideTp === true) && data.rule === undefined && !data.stealth_supported) {
                        return {
                            success: false,
                            error: 'Bridge server does not have Stealth mode running yet — pull & restart mt5-bridge-server.'
                        };
                    }
                    applyLocalPatch(finalSl, finalTp);
                    if (data.rule !== undefined) {
                        this._applySingleStealthUpdate(targetAcc, ticket, data.rule);
                    }
                    if (hideSl === true || hideTp === true) {
                        this.fetchStealthTargets(targetAcc).catch(() => {});
                    }
                    this.fetchPositions(targetAcc).catch(() => {});
                }
                return {
                    ...data,
                    sl: finalSl,
                    tp: finalTp,
                    transport: 'http_fallback',
                    wsReason: wsFallbackReason,
                    latencyMs: Date.now() - startedAt
                };
            } catch (e) {
                return { success: false, error: e.message };
            }
        }

        async closePosition({ ticket, lots = null, accountId = null, optimistic = false }) {
            if (optimistic && window.TVMt5BulkClose?.closePositionFast) {
                return await window.TVMt5BulkClose.closePositionFast(this, { ticket, lots, accountId, optimistic: true });
            }
            try {
                const targetAcc = accountId || this.activeAccountId;
                const ep = this.getEndpointForAccount(targetAcc);
                if (!ep) return { success: false, error: 'Bridge endpoint offline' };

                const applyLocalClosePatch = () => {
                    if (lots) return;
                    const filterOut = (list) => Array.isArray(list)
                        ? list.filter(p => !(String(p.ticket) === String(ticket) && (!targetAcc || !p.account_id || String(p.account_id) === String(targetAcc))))
                        : list;
                    const beforeLen = Array.isArray(this.positions) ? this.positions.length : 0;
                    this.positions = filterOut(this.positions);
                    (this.accounts || []).forEach(a => {
                        if (Array.isArray(a.positions)) a.positions = filterOut(a.positions);
                    });
                    if (Array.isArray(this.positions) && this.positions.length !== beforeLen) {
                        this.notifyPositionListeners(this.positions);
                    }
                };

                const startedAt = Date.now();
                let wsFallbackReason = '';
                const sock = this.wsSockets && this.wsSockets.get(ep.id);
                let wsReady = Boolean(sock && sock.readyState === WebSocket.OPEN);
                if (!wsReady) {
                    wsReady = await this.waitForWebSocketReady(ep.id, 2200);
                }

                // 1. Primary path: instant WebSocket RPC
                if (wsReady) {
                    try {
                        const wsRes = await this.wsRequest(ep.id, {
                            action: 'order_close',
                            account_id: targetAcc,
                            ticket: Number(ticket),
                            lots: lots ? Number(lots) : null
                        }, 15000);
                        if (wsRes && (wsRes.success !== undefined || wsRes.ticket !== undefined)) {
                            if (wsRes.success !== false) {
                                if (!lots) this._intentionalCloseTickets.add(String(ticket));
                                applyLocalClosePatch();
                            }
                            return {
                                ...wsRes,
                                transport: 'websocket',
                                latencyMs: Date.now() - startedAt
                            };
                        }
                    } catch (wsErr) {
                        wsFallbackReason = wsErr.message || 'WS close RPC failed';
                        console.warn('[MT5API] WS closePosition fallback to HTTP:', wsFallbackReason);
                    }
                } else {
                    wsFallbackReason = `WebSocket unavailable for ${ep.name || ep.id}`;
                    console.warn('[MT5API] WS closePosition fallback to HTTP:', wsFallbackReason);
                }

                // 2. HTTP REST fallback
                if (!ep.url) return { success: false, error: 'Bridge URL offline', transport: 'none', wsReason: wsFallbackReason };
                const res = await this._fetchOrderWithGistRetry(ep, '/api/orders/close', {
                    method: 'POST',
                    body: JSON.stringify({
                        account_id: targetAcc,
                        ticket: Number(ticket),
                        lots: lots ? Number(lots) : null
                    })
                });
                const data = await res.json().catch(() => null);
                if (!res.ok) return { success: false, status: res.status, error: (data && (data.detail || data.error)) || `HTTP ${res.status}`, transport: 'http_fallback', wsReason: wsFallbackReason, latencyMs: Date.now() - startedAt };
                if (data && data.success) {
                    if (!lots) this._intentionalCloseTickets.add(String(ticket));
                    applyLocalClosePatch();
                }
                this.fetchPositions(targetAcc, { _confirmCloseCheck: true }).catch(() => {});
                return { ...(data || { success: false }), transport: 'http_fallback', wsReason: wsFallbackReason, latencyMs: Date.now() - startedAt };
            } catch (e) { return { success: false, error: e.message }; }
        }
        async closeAllPositions(opts = {}) {
            if (!window.TVMt5BulkClose && typeof window.TVLazyLoadFeature === 'function') await window.TVLazyLoadFeature('features/mt5_bulk_close.js');
            return window.TVMt5BulkClose?.closeAllPositions ? await window.TVMt5BulkClose.closeAllPositions(this, opts) : { success: false, error: 'Bulk close module unavailable', closed: [], failed: [], cancelled: [], results: [], closed_count: 0, failed_count: 0, cancelled_count: 0 };
        }
        async placeBatchOrders(opts = {}) {
            if (!window.TVMt5BulkClose && typeof window.TVLazyLoadFeature === 'function') await window.TVLazyLoadFeature('features/mt5_bulk_close.js');
            return window.TVMt5BulkClose?.placeBatchOrders ? await window.TVMt5BulkClose.placeBatchOrders(this, opts) : { success: false, error: 'Batch order module unavailable', placed: [], failed: [], results: [], placed_count: 0, failed_count: 0 };
        }
        async modifyBatchPositions(opts = {}) {
            if (!window.TVMt5BatchModify && typeof window.TVLazyLoadFeature === 'function') await window.TVLazyLoadFeature('features/mt5_batch_modify.js');
            return window.TVMt5BatchModify?.modifyBatchPositions ? await window.TVMt5BatchModify.modifyBatchPositions(this, opts) : { success: false, error: 'Batch modify module unavailable', modified: [], failed: [], results: [], modified_count: 0, failed_count: 0 };
        }

        _normalizeSymbolSpec(raw) {
            if (!raw || typeof raw !== 'object') return null;
            const minLot = Number(raw.min_lot ?? raw.volume_min ?? 0.01);
            const maxLot = Number(raw.max_lot ?? raw.volume_max ?? 100.0);
            const lotStep = Number(raw.lot_step ?? raw.volume_step ?? 0.01);
            const digits = Number(raw.digits ?? 2);
            const point = Number(raw.point || (digits > 0 ? Math.pow(10, -digits) : 0.01));
            const sym = String(raw.symbol || raw.name || '').trim();
            if (!sym && !(minLot > 0)) return null;
            const stepStr = Number.isFinite(lotStep) && lotStep > 0 ? lotStep.toString() : '0.01';
            const volPrecision = Math.min(6, Math.max(2, (stepStr.includes('.') ? stepStr.split('.')[1].length : 0)));
            return {
                symbol: sym,
                min_lot: (Number.isFinite(minLot) && minLot > 0) ? minLot : 0.01,
                max_lot: (Number.isFinite(maxLot) && maxLot > 0) ? maxLot : 100.0,
                lot_step: (Number.isFinite(lotStep) && lotStep > 0) ? lotStep : 0.01,
                vol_precision: volPrecision,
                digits: Number.isFinite(digits) ? digits : 2,
                point,
                contract_size: Number(raw.contract_size || raw.trade_contract_size || 0) || 0,
                trade_mode: raw.trade_mode,
                tradeable: raw.tradeable !== false,
                exchange: raw.exchange || ''
            };
        }

        getSymbolSpec(symbol, accountId = null) {
            const targetId = accountId || this.activeAccountId;
            const rawUpper = String(symbol || this.activeSymbol || '').toUpperCase().trim();
            const stripped = rawUpper.includes(':') ? rawUpper.split(':').pop() : rawUpper;
            const noSep = stripped.replace(/[\/\-]/g, '');
            const candidates = Array.from(new Set([stripped, noSep, noSep.replace(/(PRO|ECN|RAW|STD|M|C)$/i, '')].filter(Boolean)));
            const findInList = (list) => {
                if (!Array.isArray(list)) return null;
                for (const c of candidates) {
                    const hit = list.find(s => String(s && (s.symbol || s.name) || '').toUpperCase() === c);
                    if (hit && (hit.min_lot != null || hit.volume_min != null)) return hit;
                }
                for (const c of candidates) {
                    const hit = list.find(s => {
                        const sn = String(s && (s.symbol || s.name) || '').toUpperCase();
                        return sn && sn.replace(/[.\-_]/g, '').startsWith(c) && (s.min_lot != null || s.volume_min != null);
                    });
                    if (hit) return hit;
                }
                return null;
            };

            if (this._symbolSpecMap) {
                for (const c of candidates) {
                    const key = `${targetId || 'default'}:${c}`;
                    if (this._symbolSpecMap.has(key)) return this._symbolSpecMap.get(key);
                }
            }

            if (this._symbolMap) {
                for (const c of candidates) {
                    const m = this._symbolMap.get(c);
                    if (m && (m.min_lot != null || m.volume_min != null)) return this._normalizeSymbolSpec(m);
                }
            }
            if (targetId && this._accountSymbolsCache && this._accountSymbolsCache.has(targetId)) {
                const hit = findInList(this._accountSymbolsCache.get(targetId));
                if (hit) return this._normalizeSymbolSpec(hit);
            }
            if (Array.isArray(this._allSymbols) && this._allSymbols.length > 0) {
                const hit = findInList(this._allSymbols);
                if (hit) return this._normalizeSymbolSpec(hit);
            }
            if (targetId) {
                try {
                    const rawLocal = localStorage.getItem(`mt5_symbols_${targetId}`);
                    if (rawLocal) {
                        const parsed = JSON.parse(rawLocal);
                        if (Array.isArray(parsed) && parsed.length > 0 && this._accountSymbolsCache) {
                            this._accountSymbolsCache.set(targetId, parsed);
                        }
                        const hit = findInList(parsed);
                        if (hit) return this._normalizeSymbolSpec(hit);
                    }
                } catch (_) {}
            }
            return null;
        }

        async ensureSymbolSpec(symbol, accountId = null) {
            const cached = this.getSymbolSpec(symbol, accountId);
            if (cached) return cached;
            const targetId = accountId || this.activeAccountId;
            const ep = this.getEndpointForAccount(targetId);
            if (!ep || !ep.url) return null;
            const cleanSym = String(symbol || '').split(':').pop().trim();
            if (!cleanSym) return null;
            try {
                const accParam = targetId ? `&account_id=${encodeURIComponent(targetId)}` : '';
                const res = await fetch(`${ep.url}/api/symbol_info?symbol=${encodeURIComponent(cleanSym)}${accParam}`, {
                    headers: this.getReqHeaders(ep),
                    signal: AbortSignal.timeout(4000)
                });
                if (!res.ok) return null;
                const info = await res.json();
                const norm = this._normalizeSymbolSpec(info);
                if (norm) {
                    if (!this._symbolSpecMap) this._symbolSpecMap = new Map();
                    this._symbolSpecMap.set(`${targetId || 'default'}:${cleanSym.toUpperCase()}`, norm);
                    if (norm.symbol) this._symbolSpecMap.set(`${targetId || 'default'}:${norm.symbol.toUpperCase()}`, norm);
                    this.notifySymbolSpecListeners();
                }
                return norm;
            } catch (_) {
                return null;
            }
        }

        _applyWebSocketOrdersUpdate(endpointId, rawOrders) {
            const list = Array.isArray(rawOrders) ? rawOrders : [];
            const epAccounts = (this.accounts || []).filter(acc => !acc.endpointId || acc.endpointId === endpointId);
            epAccounts.forEach(acc => {
                acc.orders = list.filter(o => !o.account_id || String(o.account_id) === String(acc.id));
            });
            const curActive = this.getActiveAccount();
            if (curActive) {
                const activeEp = this.getEndpointForAccount(curActive.id);
                if (!activeEp || activeEp.id === endpointId) {
                    this.orders = list.filter(o => !o.account_id || String(o.account_id) === String(curActive.id));
                    curActive.orders = this.orders;
                    this.notifyOrderListeners(this.orders);
                } else {
                    this.notifyFleetMirrorListeners();
                }
            } else if (list.length === 0 || epAccounts.length <= 1) {
                this.orders = list;
                this.notifyOrderListeners(this.orders);
            } else {
                this.notifyFleetMirrorListeners();
            }
            this._persistAccountsCache();
        }

        fetchOrders(accountId = null, opts = {}) {
            const ta = accountId || this.activeAccountId, g = typeof window !== 'undefined' && window.TVMt5TunnelGuard;
            return g?.dedupeAsync ? g.dedupeAsync(this, `ord:${ta || 'ALL'}`, 1500, Boolean(opts?.force), () => this._fetchOrdersInner(ta), () => ta ? this.accounts?.find(a => String(a.id) === String(ta))?.orders : this.orders) : this._fetchOrdersInner(ta);
        }
        async _fetchOrdersInner(targetAcc = null) {
            const ep = this.getEndpointForAccount(targetAcc);
            if (!this._canFetchResource(ep, targetAcc)) return this.orders || [];

            const applyList = (orders) => {
                const clean = Array.isArray(orders) ? orders : [];
                if (targetAcc) {
                    const matched = (this.accounts || []).find(a => String(a.id) === String(targetAcc));
                    if (matched) matched.orders = clean;
                    if (String(this.activeAccountId) === String(targetAcc)) {
                        this.orders = clean;
                        this.notifyOrderListeners(this.orders);
                    }
                } else {
                    this.orders = clean;
                    this.notifyOrderListeners(this.orders);
                }
                return clean;
            };

            try {
                const wsRes = await this.wsRequest(ep.id, {
                    action: 'get_orders',
                    account_id: targetAcc ? String(targetAcc) : null
                }, 3000);
                if (wsRes && wsRes.success && Array.isArray(wsRes.orders)) {
                    return applyList(wsRes.orders);
                }
            } catch (_) {}

            if (ep.url) {
                try {
                    const accParam = targetAcc ? `?account_id=${encodeURIComponent(targetAcc)}` : '';
                    const res = await fetch(`${ep.url}/api/orders${accParam}`, {
                        headers: this.getReqHeaders(ep)
                    });
                    if (res.ok) {
                        const data = await res.json();
                        return applyList(data.orders || []);
                    }
                } catch (_) {}
            }
            return this.orders || [];
        }

        async modifyPendingOrder({ ticket, price = null, lots = null, sl = null, tp = null, hideSl = null, hideTp = null, reduceOnly = null, accountId = null }) {
            try {
                const targetAcc = accountId || this.activeAccountId;
                const ep = this.getEndpointForAccount(targetAcc);
                if (!ep) return { success: false, error: 'Bridge endpoint offline' };

                const payload = {
                    account_id: targetAcc,
                    ticket: Number(ticket)
                };
                if (price !== null && price !== undefined && Number(price) > 0) payload.price = Number(price);
                if (lots !== null && lots !== undefined && Number(lots) > 0) payload.lots = Number(lots);
                if (sl !== null && sl !== undefined && !Number.isNaN(Number(sl))) payload.sl = Number(sl);
                if (tp !== null && tp !== undefined && !Number.isNaN(Number(tp))) payload.tp = Number(tp);
                if (hideSl !== null && hideSl !== undefined) payload.hide_sl = Boolean(hideSl);
                if (hideTp !== null && hideTp !== undefined) payload.hide_tp = Boolean(hideTp);
                if (reduceOnly !== null && reduceOnly !== undefined) payload.reduce_only = Boolean(reduceOnly);

                const applyOptimisticPendingOrder = (resObj) => {
                    if (!resObj || resObj.success === false || !Array.isArray(this.orders)) return;
                    const idx = this.orders.findIndex(o => String(o && o.ticket) === String(ticket));
                    if (idx >= 0) {
                        const prev = this.orders[idx];
                        const next = { ...prev };
                        if (payload.price !== undefined) next.price = payload.price;
                        if (payload.lots !== undefined) next.lots = payload.lots;
                        if (payload.sl !== undefined) next.sl = payload.sl;
                        if (payload.tp !== undefined) next.tp = payload.tp;
                        if (payload.hide_sl !== undefined) next.hide_sl = payload.hide_sl; if (payload.hide_tp !== undefined) next.hide_tp = payload.hide_tp;
                        if (payload.reduce_only !== undefined) { next.reduce_only = payload.reduce_only; next.reduceOnly = payload.reduce_only; }
                        if (resObj.new_ticket || resObj.ticket) next.ticket = resObj.new_ticket || resObj.ticket;
                        this.orders[idx] = next;
                        if (typeof this.notifyOrderListeners === 'function') {
                            this.notifyOrderListeners(this.orders);
                        }
                    }
                };

                const sock = this.wsSockets && this.wsSockets.get(ep.id);
                let wsReady = Boolean(sock && sock.readyState === WebSocket.OPEN);
                if (!wsReady) wsReady = await this.waitForWebSocketReady(ep.id, 2200);
                if (wsReady) {
                    try {
                        const wsRes = await this.wsRequest(ep.id, { action: 'order_modify_pending', ...payload }, 15000);
                        if (wsRes && (wsRes.success !== undefined || wsRes.ticket !== undefined)) {
                            applyOptimisticPendingOrder(wsRes);
                            this.fetchOrders(targetAcc).catch(() => {});
                            return wsRes;
                        }
                    } catch (_) {}
                }

                if (!ep.url) return { success: false, error: 'Bridge URL offline' };
                const res = await this._fetchOrderWithGistRetry(ep, '/api/orders/pending/modify', {
                    method: 'POST',
                    body: JSON.stringify(payload)
                });
                const data = await res.json();
                applyOptimisticPendingOrder(data);
                this.fetchOrders(targetAcc).catch(() => {});
                return data || { success: false, error: 'Invalid response' };
            } catch (e) {
                return { success: false, error: e.message };
            }
        }

        async cancelPendingOrder({ ticket, accountId = null }) {
            try {
                const targetAcc = accountId || this.activeAccountId;
                const ep = this.getEndpointForAccount(targetAcc);
                if (!ep) return { success: false, error: 'Bridge endpoint offline' };

                const sock = this.wsSockets && this.wsSockets.get(ep.id);
                let wsReady = Boolean(sock && sock.readyState === WebSocket.OPEN);
                if (!wsReady) wsReady = await this.waitForWebSocketReady(ep.id, 2200);
                if (wsReady) {
                    try {
                        const wsRes = await this.wsRequest(ep.id, {
                            action: 'order_cancel',
                            account_id: targetAcc,
                            ticket: Number(ticket)
                        }, 15000);
                        if (wsRes && (wsRes.success !== undefined || wsRes.ticket !== undefined)) {
                            if (wsRes.success) {
                                this.orders = (this.orders || []).filter(o => String(o.ticket) !== String(ticket));
                                this.notifyOrderListeners(this.orders);
                            }
                            this.fetchOrders(targetAcc).catch(() => {});
                            return wsRes;
                        }
                    } catch (_) {}
                }

                if (!ep.url) return { success: false, error: 'Bridge URL offline' };
                const res = await this._fetchOrderWithGistRetry(ep, '/api/orders/pending/cancel', {
                    method: 'POST',
                    body: JSON.stringify({ account_id: targetAcc, ticket: Number(ticket) })
                });
                const data = await res.json();
                if (data && data.success) {
                    this.orders = (this.orders || []).filter(o => String(o.ticket) !== String(ticket));
                    this.notifyOrderListeners(this.orders);
                }
                this.fetchOrders(targetAcc).catch(() => {});
                return data || { success: false, error: 'Invalid response' };
            } catch (e) {
                return { success: false, error: e.message };
            }
        }

        // --- Multi-Bridge Parallel Broadcast Execution ---
        async broadcastOrder({ accountIds, symbol, type, orderType = 'market', price = 0.0, baseLots, sl = 0.0, tp = 0.0, hideSl = null, hideTp = null, exactLimit = null, reduceOnly = false, entryTimeframe = null }) {
            try {
                const activeAccountIds = (accountIds || []).filter(id => !this.isAccountPaused(id));
                if (activeAccountIds.length === 0) {
                    return { success: false, error: 'No active accounts selected for order broadcast (selected accounts are paused in standby mode).' };
                }

                // Physical deduplication: If multiple bridges host the SAME physical account (login + server),
                // execute on that account ONCE using its best/healthiest bridge route to prevent double orders on the broker!
                const seenPhysical = new Set();
                const dedupedAccountIds = [];
                for (const accId of activeAccountIds) {
                    const acc = this.accounts.find(a => String(a.id) === String(accId) || String(a.login) === String(accId));
                    const physKey = acc && acc.login ? `${String(acc.login).trim()}::${String(acc.server || '').trim().toLowerCase()}` : String(accId);
                    if (!seenPhysical.has(physKey)) {
                        seenPhysical.add(physKey);
                        dedupedAccountIds.push(acc ? acc.id : accId);
                    }
                }

                const cleanSym = (symbol || 'EURUSD').split(':').pop();
                const effectiveType = this._resolveEffectiveOrderType(type, orderType);
                const isExactLimit = (exactLimit !== null && exactLimit !== undefined)
                    ? Boolean(exactLimit)
                    : (orderType === 'exact_limit' || effectiveType.includes('EXACT_LIMIT'));
                const effHideSl = (hideSl !== null && hideSl !== undefined) ? Boolean(hideSl) : (Boolean(this.globalStealthEnabled) && Number(sl) > 0);
                const effHideTp = (hideTp !== null && hideTp !== undefined) ? Boolean(hideTp) : (Boolean(this.globalStealthEnabled) && Number(tp) > 0);
                const resolvedEntryTf = this._normalizeTfToken(entryTimeframe || this.activeResolution || '');

                // Group deduped accounts by their optimal bridge endpoint
                const endpointMap = new Map();
                for (const accId of dedupedAccountIds) {
                    const ep = this.getEndpointForAccount(accId);
                    if (!ep || !ep.url) continue;
                    if (!endpointMap.has(ep.id)) {
                        endpointMap.set(ep.id, { ep, accIds: [] });
                    }
                    endpointMap.get(ep.id).accIds.push(accId);
                }

                if (endpointMap.size === 0) {
                    return { success: false, error: 'No active bridge endpoints reachable for selected accounts.' };
                }

                const requests = Array.from(endpointMap.values()).map(async ({ ep, accIds }) => {
                    // 1. Try WebSocket RPC first
                    try {
                        const wsRes = await this.wsRequest(ep.id, {
                            action: 'order_broadcast',
                            account_ids: accIds,
                            symbol: cleanSym,
                            type: effectiveType,
                            price: Number(price) || 0.0,
                            base_lots: Number(baseLots),
                            sl: Number(sl) || 0.0,
                            tp: Number(tp) || 0.0,
                            hide_sl: effHideSl,
                            hide_tp: effHideTp,
                            exact_limit: isExactLimit,
                            reduce_only: Boolean(reduceOnly),
                            entry_timeframe: resolvedEntryTf || null
                        }, 6000);
                        if (wsRes && (wsRes.success !== undefined || wsRes.results)) {
                            return { ep, data: wsRes };
                        }
                    } catch (_) {}

                    // 2. HTTP REST fallback
                    if (ep.url) {
                        try {
                            const res = await fetch(`${ep.url}/api/orders/broadcast`, {
                                method: 'POST',
                                headers: this.getReqHeaders(ep),
                                body: JSON.stringify({
                                    account_ids: accIds,
                                    symbol: cleanSym,
                                    type: effectiveType,
                                    price: Number(price) || 0.0,
                                    base_lots: Number(baseLots),
                                    sl: Number(sl) || 0.0,
                                    tp: Number(tp) || 0.0,
                                    hide_sl: effHideSl,
                                    hide_tp: effHideTp,
                                    exact_limit: isExactLimit,
                                    reduce_only: Boolean(reduceOnly),
                                    entry_timeframe: resolvedEntryTf || null
                                })
                            });
                            const data = await res.json();
                            return { ep, data };
                        } catch (err) {
                            return { ep, data: { success: false, error: err.message, results: [] } };
                        }
                    }
                    return { ep, data: { success: false, error: 'Endpoint unreachable', results: [] } };
                });

                const settled = await Promise.allSettled(requests);
                const aggregatedResults = [];
                let totalSuccessful = 0;
                let totalFailed = 0;

                for (const s of settled) {
                    if (s.status === 'fulfilled' && s.value.data) {
                        const d = s.value.data;
                        if (Array.isArray(d.results)) {
                            aggregatedResults.push(...d.results);
                            totalSuccessful += (d.successful || 0);
                            totalFailed += (d.failed || 0);
                        } else if (d.success) {
                            totalSuccessful++;
                            aggregatedResults.push(d);
                        } else {
                            totalFailed++;
                            aggregatedResults.push(d);
                        }
                    }
                }

                if (resolvedEntryTf) {
                    aggregatedResults.forEach(item => {
                        if (item && item.success && item.ticket && item.account_id) {
                            this._recordLocalTradeTimeframe(item.account_id, item.ticket, resolvedEntryTf);
                        }
                    });
                }

                await this.fetchPositions();
                return {
                    success: totalSuccessful > 0,
                    successful: totalSuccessful,
                    failed: totalFailed,
                    results: aggregatedResults
                };
            } catch (e) {
                return { success: false, error: e.message };
            }
        }

        // --- Listeners & Event Notification ---
        onAccountUpdate(cb) {
            this.accountListeners.add(cb);
            cb({ accounts: this.accounts, activeAccount: this.getActiveAccount(), isConnected: this.isConnected, ping: this.pingMs });
        }

        notifyAccountListeners() {
            const payload = {
                accounts: this.accounts,
                activeAccount: this.getActiveAccount(),
                isConnected: this.isConnected,
                ping: this.pingMs
            };
            this.accountListeners.forEach(cb => {
                try { cb(payload); } catch (_) {}
            });
            if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
                try { window.dispatchEvent(new CustomEvent('mt5_accounts_updated', { detail: payload })); } catch (_) {}
            }
        }

        onPositionUpdate(cb) {
            this.positionListeners.add(cb);
            cb(this.positions);
        }

        _normalizeTfToken(res) {
            const s = String(res || '').trim().toUpperCase();
            if (!s) return '';
            if (s.endsWith('M') && /^\d+$/.test(s.slice(0, -1))) return s.slice(0, -1);
            if (s.endsWith('H') && /^\d+$/.test(s.slice(0, -1))) return String(Number(s.slice(0, -1)) * 60);
            if (s === '1D' || s === 'D') return 'D';
            if (s === '1W' || s === 'W') return 'W';
            return s;
        }

        _persistTradeTimeframesCache() {
            try {
                const obj = {};
                if (this.tradeTimeframes) {
                    const entries = Array.from(this.tradeTimeframes.entries()).slice(-300);
                    entries.forEach(([k, v]) => { obj[k] = v; });
                }
                localStorage.setItem('tv_trade_entry_tf_v1', JSON.stringify(obj));
            } catch (_) {}
        }

        _recordLocalTradeTimeframe(accountId, ticket, tf) {
            const cleanTf = this._normalizeTfToken(tf);
            const aid = String(accountId || this.activeAccountId || '').trim();
            const tkt = String(ticket || '').trim();
            if (!cleanTf || !aid || !tkt) return;
            if (!this.tradeTimeframes) this.tradeTimeframes = new Map();
            this.tradeTimeframes.set(`${aid}:${tkt}`, cleanTf);
            this._persistTradeTimeframesCache();
        }

        _accountIdsMatch(aId, bId) {
            const a = String(aId || '').trim();
            const b = String(bId || '').trim();
            if (!a || !b) return true;
            if (a === b) return true;
            const cleanA = a.replace(/^mt5_/, '');
            const cleanB = b.replace(/^mt5_/, '');
            if (cleanA && cleanA === cleanB) return true;
            const accA = (this.accounts || []).find(acc => {
                const id = String(acc.id || '').trim();
                const lg = String(acc.login || '').trim();
                return id === a || id.replace(/^mt5_/, '') === cleanA || (lg && (lg === a || lg === cleanA));
            });
            if (accA) {
                const id = String(accA.id || '').trim();
                const lg = String(accA.login || '').trim();
                if (b === id || cleanB === id.replace(/^mt5_/, '') || (lg && (b === lg || cleanB === lg))) {
                    return true;
                }
            }
            return false;
        }

        getTradeEntryTimeframe(ticket, accountId = null) {
            const tkt = String(ticket || '').trim();
            if (!tkt || !this.tradeTimeframes) return null;
            const targetAcc = String(accountId || this.activeAccountId || '').trim();
            if (targetAcc && this.tradeTimeframes.has(`${targetAcc}:${tkt}`)) {
                return this.tradeTimeframes.get(`${targetAcc}:${tkt}`);
            }
            for (const [k, v] of this.tradeTimeframes.entries()) {
                const idx = k.lastIndexOf(':');
                if (idx <= 0) continue;
                const kAcc = k.slice(0, idx);
                const kTkt = k.slice(idx + 1);
                if (kTkt === tkt && this._accountIdsMatch(kAcc, targetAcc)) {
                    return v;
                }
            }
            return null;
        }

        getDynamicSlRule(ticket, accountId = null) {
            const tkt = String(ticket || '').trim();
            if (!tkt || !this.dynamicSlRules) return null;
            const targetAcc = String(accountId || this.activeAccountId || '').trim();
            if (targetAcc && this.dynamicSlRules.has(`${targetAcc}:${tkt}`)) {
                return this.dynamicSlRules.get(`${targetAcc}:${tkt}`);
            }
            for (const rule of this.dynamicSlRules.values()) {
                if (!rule) continue;
                if (String(rule.ticket) === tkt && this._accountIdsMatch(rule.account_id, targetAcc)) {
                    return rule;
                }
            }
            return null;
        }

        onDynamicSlUpdate(cb) {
            if (typeof cb !== 'function') return;
            if (!this.dynamicSlListeners) this.dynamicSlListeners = new Set();
            this.dynamicSlListeners.add(cb);
            try { cb(Array.from((this.dynamicSlRules || new Map()).values())); } catch (_) {}
        }

        notifyDynamicSlListeners() {
            if (!this.dynamicSlListeners) return;
            const snapshot = Array.from((this.dynamicSlRules || new Map()).values());
            this.dynamicSlListeners.forEach(cb => {
                try { cb(snapshot); } catch (_) {}
            });
        }

        _handleDynamicSlSnapshot(msg, epId = null) {
            if (!msg) return;
            if (!this.dynamicSlRules) this.dynamicSlRules = new Map();
            if (!this.tradeTimeframes) this.tradeTimeframes = new Map();

            const incomingRules = Array.isArray(msg.rules) ? msg.rules : [];
            const epAccountIds = new Set(
                (this.accounts || [])
                    .filter(a => !epId || !a.endpointId || a.endpointId === epId)
                    .map(a => String(a.id))
            );
            // Replace rules belonging to this endpoint (or all if single bridge)
            Array.from(this.dynamicSlRules.keys()).forEach(k => {
                const r = this.dynamicSlRules.get(k);
                if (!epId || !r || epAccountIds.size === 0 || epAccountIds.has(String(r.account_id))) {
                    this.dynamicSlRules.delete(k);
                }
            });
            incomingRules.forEach(r => {
                if (r && r.ticket != null && r.account_id) {
                    this.dynamicSlRules.set(`${String(r.account_id)}:${String(r.ticket)}`, r);
                }
            });

            if (msg.trade_timeframes && typeof msg.trade_timeframes === 'object') {
                Object.entries(msg.trade_timeframes).forEach(([k, v]) => {
                    if (v) this.tradeTimeframes.set(String(k), this._normalizeTfToken(v));
                });
                this._persistTradeTimeframesCache();
            }
            this.notifyDynamicSlListeners();
        }

        async fetchDynamicSlRules(accountId = null) {
            const targetAcc = accountId || this.activeAccountId;
            const ep = this.getEndpointForAccount(targetAcc);
            if (!this._canFetchResource(ep, targetAcc, { requireConnectedAccount: false })) return { success: false, rules: [] };
            try {
                const sock = this.wsSockets && this.wsSockets.get(ep.id);
                if (sock && sock.readyState === WebSocket.OPEN) {
                    const wsRes = await this.wsRequest(ep.id, { action: 'get_dynamic_sl' }, 4000);
                    if (wsRes && wsRes.success) {
                        this._handleDynamicSlSnapshot(wsRes, ep.id);
                        return wsRes;
                    }
                }
            } catch (_) {}
            if (!ep.url) return { success: false, rules: [] };
            try {
                const url = accountId ? `${ep.url}/api/dynamic_sl?account_id=${encodeURIComponent(accountId)}` : `${ep.url}/api/dynamic_sl`;
                const res = await fetch(url, { headers: this.getReqHeaders(ep) });
                const data = await res.json();
                if (data && data.success) {
                    this._handleDynamicSlSnapshot(data, ep.id);
                }
                return data;
            } catch (e) {
                return { success: false, error: e.message, rules: [] };
            }
        }

        async setDynamicSlRule(params) {
            try {
                const targetAcc = (params && params.accountId) || (params && params.account_id) || this.activeAccountId;
                const ep = this.getEndpointForAccount(targetAcc);
                if (!ep) return { success: false, error: 'Bridge endpoint offline' };

                const existingStealth = this.getStealthTarget ? this.getStealthTarget(params.ticket, targetAcc) : null;
                const payload = {
                    account_id: String(targetAcc),
                    ticket: Number(params.ticket),
                    trigger_price: Number(params.triggerPrice != null ? params.triggerPrice : params.trigger_price),
                    timeframe: params.timeframe ? this._normalizeTfToken(params.timeframe) : null,
                    fallback_timeframe: this._normalizeTfToken(params.fallbackTimeframe || params.fallback_timeframe || this.activeResolution || '1'),
                    exit_mode: String(params.exitMode || params.exit_mode || 'market').toLowerCase(),
                    exit_preset: String(params.exitPreset || params.exit_preset || ((params.exitMode || params.exit_mode) === 'specific_price' ? 'custom' : 'market')).toLowerCase(),
                    exit_price: Number(params.exitPrice != null ? params.exitPrice : (params.exit_price || 0)),
                    hard_sl: Number(params.hardSl != null ? params.hardSl : (params.hard_sl || 0)),
                    digits: Number(params.digits || 0),
                    wick_trail: params.wickTrail !== undefined ? Boolean(params.wickTrail) : (params.wick_trail !== undefined ? Boolean(params.wick_trail) : true),
                    hard_sl_locked: Boolean(params.hardSlLocked !== undefined ? params.hardSlLocked : params.hard_sl_locked),
                    hide_sl: params.hideSl !== undefined ? Boolean(params.hideSl) : (params.hide_sl !== undefined ? Boolean(params.hide_sl) : (existingStealth ? Boolean(existingStealth.hide_sl) : Boolean(this.globalStealthEnabled))),
                    hide_tp: params.hideTp !== undefined ? Boolean(params.hideTp) : (params.hide_tp !== undefined ? Boolean(params.hide_tp) : (existingStealth ? Boolean(existingStealth.hide_tp) : Boolean(this.globalStealthEnabled)))
                };

                let result = null;
                const sock = this.wsSockets && this.wsSockets.get(ep.id);
                let wsReady = Boolean(sock && sock.readyState === WebSocket.OPEN);
                if (!wsReady) {
                    wsReady = await this.waitForWebSocketReady(ep.id, 1800);
                }
                if (wsReady) {
                    try {
                        result = await this.wsRequest(ep.id, { action: 'set_dynamic_sl', ...payload }, 15000);
                    } catch (wsErr) {
                        const msg = String((wsErr && wsErr.message) || '');
                        if (msg.includes('timed out')) {
                            this.fetchPositions(targetAcc).catch(() => {});
                            return { success: false, error: msg };
                        }
                    }
                }
                if (!result && ep.url) {
                    const res = await this._fetchOrderWithGistRetry(ep, '/api/dynamic_sl', {
                        method: 'POST',
                        body: JSON.stringify(payload)
                    });
                    let data = null;
                    try { data = await res.json(); } catch (_) {}
                    if (!res.ok) {
                        const errDetail = (data && (data.error || data.detail)) || `HTTP ${res.status}`;
                        const friendly = res.status === 404
                            ? 'Bridge server does not have Dynamic SL enabled yet — pull & restart mt5-bridge-server'
                            : String(errDetail);
                        return { success: false, status: res.status, error: friendly };
                    }
                    result = data;
                }
                if (!result) return { success: false, error: 'Bridge request failed' };
                if (!result.success) {
                    return {
                        success: false,
                        error: result.error || result.detail || 'Bridge rejected Dynamic SL rule'
                    };
                }
                if (result.rule && result.rule.ticket != null && !Array.isArray(result.rules)) {
                    result.rules = [result.rule];
                }
                this._handleDynamicSlSnapshot(result, ep.id);
                if (result.hard_sl_applied && Number(result.hard_sl_applied) > 0) {
                    this.fetchPositions(targetAcc).catch(() => {});
                }
                return result;
            } catch (e) {
                return { success: false, error: e.message };
            }
        }

        async deleteDynamicSlRule(ticket, accountId = null) {
            try {
                const targetAcc = accountId || this.activeAccountId;
                const ep = this.getEndpointForAccount(targetAcc);
                if (!ep) return { success: false, error: 'Bridge endpoint offline' };

                let result = null;
                const sock = this.wsSockets && this.wsSockets.get(ep.id);
                let wsReady = Boolean(sock && sock.readyState === WebSocket.OPEN);
                if (!wsReady) {
                    wsReady = await this.waitForWebSocketReady(ep.id, 1800);
                }
                if (wsReady) {
                    try {
                        result = await this.wsRequest(ep.id, {
                            action: 'delete_dynamic_sl',
                            account_id: String(targetAcc),
                            ticket: Number(ticket)
                        }, 15000);
                    } catch (wsErr) {
                        const msg = String((wsErr && wsErr.message) || '');
                        if (msg.includes('timed out')) {
                            this.fetchPositions(targetAcc).catch(() => {});
                            return { success: false, error: msg };
                        }
                    }
                }
                if (!result && ep.url) {
                    const res = await this._fetchOrderWithGistRetry(ep, `/api/dynamic_sl/${encodeURIComponent(targetAcc)}/${Number(ticket)}`, {
                        method: 'DELETE'
                    });
                    let data = null;
                    try { data = await res.json(); } catch (_) {}
                    if (!res.ok) {
                        return {
                            success: false,
                            error: (data && (data.error || data.detail)) || `HTTP ${res.status}`
                        };
                    }
                    result = data;
                }
                if (!result) {
                    return { success: false, error: 'Bridge offline or request timed out' };
                }
                if (!result.success) {
                    return {
                        success: false,
                        error: result.error || result.detail || 'Bridge rejected Dynamic SL removal'
                    };
                }
                if (Array.isArray(result.rules)) {
                    this._handleDynamicSlSnapshot(result, ep.id);
                } else if (this.dynamicSlRules) {
                    this.dynamicSlRules.delete(`${String(targetAcc)}:${String(ticket)}`);
                    this.notifyDynamicSlListeners();
                }
                this.fetchPositions(targetAcc).catch(() => {});
                return result;
            } catch (e) {
                return { success: false, error: e.message };
            }
        }

        isGlobalStealthEnabled() {
            return Boolean(this.globalStealthEnabled);
        }

        setGlobalStealthEnabled(enabled) {
            this.globalStealthEnabled = Boolean(enabled);
            try { localStorage.setItem('tv_stealth_enabled', this.globalStealthEnabled ? '1' : '0'); } catch (_) {}
            this.notifyStealthListeners();
            // Persist best-effort on active bridge endpoint
            try {
                const targetAcc = this.activeAccountId;
                const ep = this.getEndpointForAccount(targetAcc);
                if (ep) {
                    const sock = this.wsSockets && this.wsSockets.get(ep.id);
                    if (sock && sock.readyState === WebSocket.OPEN) {
                        this.wsRequest(ep.id, { action: 'set_stealth_config', global_enabled: this.globalStealthEnabled }, 4000).catch(() => {});
                    } else if (ep.url) {
                        fetch(`${ep.url}/api/stealth_config`, {
                            method: 'POST',
                            headers: this.getReqHeaders(ep),
                            body: JSON.stringify({ global_enabled: this.globalStealthEnabled })
                        }).catch(() => {});
                    }
                }
            } catch (_) {}
            return this.globalStealthEnabled;
        }

        getAllStealthTargets() {
            return Array.from((this.stealthTargets || new Map()).values());
        }

        getStealthTarget(ticket, accountId = null) {
            const tkt = String(ticket || '').trim();
            if (!tkt || !this.stealthTargets) return null;
            const targetAcc = String(accountId || this.activeAccountId || '').trim();
            if (targetAcc && this.stealthTargets.has(`${targetAcc}:${tkt}`)) {
                return this.stealthTargets.get(`${targetAcc}:${tkt}`);
            }
            for (const rule of this.stealthTargets.values()) {
                if (!rule) continue;
                if (String(rule.ticket) === tkt && this._accountIdsMatch(rule.account_id, targetAcc)) {
                    return rule;
                }
            }
            return null;
        }

        onStealthUpdate(cb) {
            if (typeof cb !== 'function') return;
            if (!this.stealthListeners) this.stealthListeners = new Set();
            this.stealthListeners.add(cb);
            try { cb(this.getAllStealthTargets(), this.globalStealthEnabled); } catch (_) {}
        }

        notifyStealthListeners() {
            if (!this.stealthListeners) return;
            const snap = this.getAllStealthTargets();
            this.stealthListeners.forEach(cb => {
                try { cb(snap, this.globalStealthEnabled); } catch (_) {}
            });
        }

        _persistStealthTargetsCache() {
            try {
                const arr = Array.from((this.stealthTargets || new Map()).values());
                localStorage.setItem('tv_stealth_targets_v1', JSON.stringify(arr));
            } catch (_) {}
        }

        _applySingleStealthUpdate(accountId, ticket, rule) {
            if (!this.stealthTargets) this.stealthTargets = new Map();
            const key = `${String(accountId || this.activeAccountId || '')}:${String(ticket)}`;
            if (rule && rule.ticket != null) {
                this.stealthTargets.set(key, rule);
            } else {
                this.stealthTargets.delete(key);
            }
            this._persistStealthTargetsCache();
            this.notifyStealthListeners();
        }

        _handleStealthSnapshot(msg, epId = null) {
            if (!msg) return;
            if (!this.stealthTargets) this.stealthTargets = new Map();
            if (!this.stealthEventsSeen) this.stealthEventsSeen = new Set();

            if (msg.global_enabled !== undefined && msg.global_enabled !== null) {
                try {
                    if (localStorage.getItem('tv_stealth_enabled') === null) {
                        this.globalStealthEnabled = Boolean(msg.global_enabled);
                        localStorage.setItem('tv_stealth_enabled', this.globalStealthEnabled ? '1' : '0');
                    }
                } catch (_) {}
            }

            const incoming = Array.isArray(msg.targets) ? msg.targets : [];
            const readySet = Array.isArray(msg.ready_accounts) ? new Set(msg.ready_accounts.map(a => String(a))) : null;
            const epAccountIds = new Set(
                (this.accounts || [])
                    .filter(a => !epId || !a.endpointId || a.endpointId === epId)
                    .map(a => String(a.id))
            );
            Array.from(this.stealthTargets.keys()).forEach(k => {
                const r = this.stealthTargets.get(k);
                const rAid = r ? String(r.account_id || '') : '';
                // If server sent ready_accounts, don't clear cached stealth targets for workers still booting
                if (readySet && readySet.size === 0 && incoming.length === 0) return;
                if (readySet && rAid && !readySet.has(rAid) && !incoming.some(it => String(it.account_id || '') === rAid)) {
                    return;
                }
                if (!epId || !r || epAccountIds.size === 0 || epAccountIds.has(rAid)) {
                    this.stealthTargets.delete(k);
                }
            });
            incoming.forEach(r => {
                if (r && r.ticket != null) {
                    const aid = String(r.account_id || this.activeAccountId || '');
                    this.stealthTargets.set(`${aid}:${String(r.ticket)}`, { ...r, account_id: aid });
                }
            });
            this._persistStealthTargetsCache();

            if (Array.isArray(msg.events)) {
                const isBaselinePass = !this._stealthBaselineHydrated;
                this._stealthBaselineHydrated = true;
                this._mergeStealthEvents(msg.events, !isBaselinePass, incoming);
            }
            this.notifyStealthListeners();
        }

        _pruneStealthEventsList(list) {
            const nowMs = Date.now();
            const ttlMs = 48 * 3600 * 1000;
            const maxTotal = 100;
            const maxPerTicket = 25;
            const filtered = (Array.isArray(list) ? list : []).filter(ev => {
                if (!ev || !ev.id) return false;
                const tsMs = Number(ev.ts || 0) * 1000;
                if (tsMs > 0 && (nowMs - tsMs) > ttlMs) return false;
                return true;
            });
            const counts = new Map();
            const keptRev = [];
            for (let i = filtered.length - 1; i >= 0; i--) {
                const ev = filtered[i];
                const tk = String(ev.ticket || '');
                const c = counts.get(tk) || 0;
                if (c >= maxPerTicket) continue;
                counts.set(tk, c + 1);
                keptRev.push(ev);
                if (keptRev.length >= maxTotal) break;
            }
            keptRev.reverse();
            return keptRev;
        }

        _pruneStealthSeenSet(seenSet) {
            const nowMs = Date.now();
            const ttlMs = 48 * 3600 * 1000;
            const valid = [];
            (seenSet || []).forEach(id => {
                const str = String(id || '');
                if (!str) return;
                const ms = parseInt(str.split('_')[0], 10);
                if (Number.isFinite(ms) && ms > 1e11 && (nowMs - ms) > ttlMs) return;
                valid.push(str);
            });
            return new Set(valid.slice(-150));
        }

        _loadStealthEventHistory() {
            try {
                const raw = localStorage.getItem(this._stealthEventsCacheKey || 'mt5_stealth_events_cache_v1');
                if (raw) {
                    const parsed = JSON.parse(raw);
                    if (Array.isArray(parsed)) return this._pruneStealthEventsList(parsed);
                }
            } catch (_) {}
            return [];
        }

        _loadStealthSeenIds() {
            try {
                const raw = localStorage.getItem(this._stealthSeenIdsKey || 'mt5_stealth_seen_ids_v1');
                if (raw) {
                    const parsed = JSON.parse(raw);
                    if (Array.isArray(parsed)) return this._pruneStealthSeenSet(parsed);
                }
            } catch (_) {}
            return new Set();
        }

        _persistStealthEvents() {
            try {
                this.stealthEventHistory = this._pruneStealthEventsList(this.stealthEventHistory);
                this.stealthEventsSeen = this._pruneStealthSeenSet(this.stealthEventsSeen);
                localStorage.setItem(this._stealthEventsCacheKey || 'mt5_stealth_events_cache_v1', JSON.stringify(this.stealthEventHistory));
                localStorage.setItem(this._stealthSeenIdsKey || 'mt5_stealth_seen_ids_v1', JSON.stringify(Array.from(this.stealthEventsSeen)));
            } catch (_) {}
        }

        _mergeStealthEvents(eventsList, emitNew = false, activeTargets = null) {
            if (!Array.isArray(eventsList) || eventsList.length === 0) return;
            if (!Array.isArray(this.stealthEventHistory)) this.stealthEventHistory = [];
            if (!this.stealthEventsSeen) this.stealthEventsSeen = new Set();

            const nowMs = Date.now();
            const ttlMs = 48 * 3600 * 1000;
            const bootMs = Number(this._stealthBootMs || nowMs);
            const openTicketSet = new Set();
            if (Array.isArray(activeTargets)) {
                activeTargets.forEach(t => { if (t && t.ticket != null) openTicketSet.add(String(t.ticket)); });
            } else if (this.stealthTargets) {
                this.stealthTargets.forEach(t => { if (t && t.ticket != null) openTicketSet.add(String(t.ticket)); });
            }
            (this.positions || []).forEach(p => { if (p && p.ticket != null) openTicketSet.add(String(p.ticket)); });
            (this.accounts || []).forEach(a => {
                if (Array.isArray(a && a.positions)) {
                    a.positions.forEach(p => { if (p && p.ticket != null) openTicketSet.add(String(p.ticket)); });
                }
            });

            const byId = new Map();
            this.stealthEventHistory.forEach(e => {
                if (e && e.id) byId.set(String(e.id), e);
            });
            let changed = false;
            const closureEvents = new Set(['tp_gapped_closed', 'rule_closed', 'rule_removed']);
            eventsList.forEach(ev => {
                if (!ev || !ev.id) return;
                const tsMs = Number(ev.ts || 0) * 1000;
                if (tsMs > 0 && (nowMs - tsMs) > ttlMs) return;
                const idStr = String(ev.id);
                if (!byId.has(idStr)) {
                    byId.set(idStr, ev);
                    changed = true;
                }
                if (!this.stealthEventsSeen.has(idStr)) {
                    this.stealthEventsSeen.add(idStr);
                    changed = true;
                    const isFresh = tsMs > 0
                        ? ((nowMs - tsMs) <= 20000 && tsMs >= (bootMs - 5000))
                        : false;
                    const evName = String(ev.event || '');
                    const ticketStillOpen = ev.ticket != null && openTicketSet.has(String(ev.ticket));
                    if (emitNew && isFresh && (ticketStillOpen || closureEvents.has(evName))) {
                        try {
                            window.dispatchEvent(new CustomEvent('mt5_stealth_event', { detail: ev }));
                        } catch (_) {}
                    }
                }
            });
            if (changed) {
                const sorted = Array.from(byId.values())
                    .sort((a, b) => Number(a.ts || 0) - Number(b.ts || 0));
                this.stealthEventHistory = this._pruneStealthEventsList(sorted);
                this.stealthEventsSeen = this._pruneStealthSeenSet(this.stealthEventsSeen);
                this._persistStealthEvents();
            }
        }

        getStealthLogs(ticket = null) {
            const list = Array.isArray(this.stealthEventHistory) ? this.stealthEventHistory : [];
            if (ticket == null) return [...list];
            return list.filter(e => String(e.ticket) === String(ticket));
        }

        async fetchStealthLogs({ ticket = null, accountId = null, limit = 120 } = {}) {
            const targetAcc = accountId || this.activeAccountId;
            const ep = this.getEndpointForAccount(targetAcc);
            if (!ep) return { success: false, logs: this.getStealthLogs(ticket) };

            const payload = { action: 'get_stealth_logs', limit };
            if (accountId) payload.account_id = String(accountId);
            if (ticket != null) payload.ticket = Number(ticket);

            try {
                const sock = this.wsSockets && this.wsSockets.get(ep.id);
                if (sock && sock.readyState === WebSocket.OPEN) {
                    const wsRes = await this.wsRequest(ep.id, payload, 4000);
                    if (wsRes && wsRes.success && Array.isArray(wsRes.logs)) {
                        this._mergeStealthEvents(wsRes.logs, false);
                        return { ...wsRes, logs: this.getStealthLogs(ticket) };
                    }
                }
            } catch (_) {}

            if (!this._canFetchResource(ep, accountId)) return { success: false, logs: this.getStealthLogs(ticket) };
            try {
                const qs = new URLSearchParams();
                if (accountId) qs.set('account_id', String(accountId));
                if (ticket != null) qs.set('ticket', String(ticket));
                qs.set('limit', String(limit || 120));
                const res = await fetch(`${ep.url}/api/stealth_logs?${qs.toString()}`, { headers: this.getReqHeaders(ep) });
                const data = await res.json();
                if (data && data.success && Array.isArray(data.logs)) {
                    this._mergeStealthEvents(data.logs, false);
                    return { ...data, logs: this.getStealthLogs(ticket) };
                }
            } catch (_) {}
            return { success: false, logs: this.getStealthLogs(ticket) };
        }

        async fetchStealthTargets(accountId = null) {
            const targetAcc = accountId || this.activeAccountId;
            const ep = this.getEndpointForAccount(targetAcc);
            if (!this._canFetchResource(ep, targetAcc)) return { success: false, targets: [] };
            try {
                const sock = this.wsSockets && this.wsSockets.get(ep.id);
                if (sock && sock.readyState === WebSocket.OPEN) {
                    const wsRes = await this.wsRequest(ep.id, { action: 'get_stealth_targets' }, 4000);
                    if (wsRes && wsRes.success) {
                        this._handleStealthSnapshot(wsRes, ep.id);
                        return wsRes;
                    }
                }
            } catch (_) {}
            if (!ep.url) return { success: false, targets: [] };
            try {
                const res = await fetch(`${ep.url}/api/stealth_targets`, { headers: this.getReqHeaders(ep) });
                const data = await res.json();
                if (data && data.success) {
                    this._handleStealthSnapshot(data, ep.id);
                }
                return data;
            } catch (e) {
                return { success: false, error: e.message, targets: [] };
            }
        }

        async setStealthTarget({ ticket, sl = undefined, tp = undefined, hideSl = undefined, hideTp = undefined, baseBufferPts = undefined, accountId = null }) {
            try {
                const targetAcc = accountId || this.activeAccountId;
                const ep = this.getEndpointForAccount(targetAcc);
                if (!ep) return { success: false, error: 'Bridge endpoint offline' };

                const payload = {
                    account_id: String(targetAcc),
                    ticket: Number(ticket)
                };
                if (sl !== undefined && sl !== null) payload.sl = Number(sl);
                if (tp !== undefined && tp !== null) payload.tp = Number(tp);
                if (hideSl !== undefined && hideSl !== null) payload.hide_sl = Boolean(hideSl);
                if (hideTp !== undefined && hideTp !== null) payload.hide_tp = Boolean(hideTp);
                if (baseBufferPts !== undefined && baseBufferPts !== null) payload.base_buffer_pts = Number(baseBufferPts);

                let result = null;
                const sock = this.wsSockets && this.wsSockets.get(ep.id);
                let wsReady = Boolean(sock && sock.readyState === WebSocket.OPEN);
                if (!wsReady) wsReady = await this.waitForWebSocketReady(ep.id, 1800);
                if (wsReady) {
                    try {
                        result = await this.wsRequest(ep.id, { action: 'set_stealth_target', ...payload }, 15000);
                    } catch (wsErr) {
                        const msg = String((wsErr && wsErr.message) || '');
                        if (msg.includes('timed out')) {
                            this.fetchPositions(targetAcc).catch(() => {});
                            this.fetchStealthTargets(targetAcc).catch(() => {});
                            return { success: false, error: msg };
                        }
                    }
                }
                if (!result && ep.url) {
                    const res = await this._fetchOrderWithGistRetry(ep, '/api/stealth_target', {
                        method: 'POST',
                        body: JSON.stringify(payload)
                    });
                    result = await res.json();
                }
                if (!result) return { success: false, error: 'Bridge request failed' };
                if (result.success) {
                    if (Array.isArray(result.targets)) {
                        this._handleStealthSnapshot(result, ep.id);
                    } else if (result.rule !== undefined) {
                        this._applySingleStealthUpdate(targetAcc, ticket, result.rule);
                    }
                    this.fetchPositions(targetAcc).catch(() => {});
                }
                return result;
            } catch (e) {
                return { success: false, error: e.message };
            }
        }

        async deleteStealthTarget(ticket, accountId = null, restoreToBroker = false) {
            try {
                const targetAcc = accountId || this.activeAccountId;
                const ep = this.getEndpointForAccount(targetAcc);
                if (!ep) return { success: false, error: 'Bridge endpoint offline' };

                let result = null;
                const sock = this.wsSockets && this.wsSockets.get(ep.id);
                let wsReady = Boolean(sock && sock.readyState === WebSocket.OPEN);
                if (!wsReady) wsReady = await this.waitForWebSocketReady(ep.id, 1800);
                if (wsReady) {
                    try {
                        result = await this.wsRequest(ep.id, {
                            action: 'delete_stealth_target',
                            account_id: String(targetAcc),
                            ticket: Number(ticket),
                            restore_to_broker: Boolean(restoreToBroker)
                        }, 15000);
                    } catch (_) {}
                }
                if (!result && ep.url) {
                    const res = await this._fetchOrderWithGistRetry(
                        ep,
                        `/api/stealth_target/${encodeURIComponent(targetAcc)}/${Number(ticket)}?restore_to_broker=${restoreToBroker ? 'true' : 'false'}`,
                        { method: 'DELETE' }
                    );
                    result = await res.json();
                }
                if (result && result.success) {
                    if (Array.isArray(result.targets)) {
                        this._handleStealthSnapshot(result, ep.id);
                    } else {
                        this._applySingleStealthUpdate(targetAcc, ticket, null);
                    }
                    this.fetchPositions(targetAcc).catch(() => {});
                }
                return result || { success: false, error: 'Stealth delete failed' };
            } catch (e) {
                return { success: false, error: e.message };
            }
        }

        _matchesPositionAccount(pos, acc) {
            if (!pos || !acc) return false;
            const pAid = String(pos.account_id || '').trim();
            if (!pAid) {
                const connectedAccs = (this.accounts || []).filter(a => a && a.is_connected && !a.is_paused);
                return (this.accounts || []).length <= 1 || connectedAccs.length <= 1;
            }
            const accId = String(acc.id || '').trim();
            const altAccId = String(acc.account_id || '').trim();
            const cleanId = accId.replace(/^mt5_/, '');
            const cleanLogin = String(acc.login || '').trim();
            return pAid === accId ||
                (altAccId && pAid === altAccId) ||
                (cleanId && pAid === cleanId) ||
                (cleanLogin && (pAid === cleanLogin || pAid.replace(/^mt5_/, '') === cleanLogin));
        }

        _persistAccountsCache(force = false) {
            this._saveAccountsCache(force);
        }

        _saveAccountsCache(force = false) {
            try {
                if (!Array.isArray(this.accounts) || (!force && this.accounts.length === 0)) return;
                const json = JSON.stringify(this.accounts);
                if (json === this._lastAccountsCacheJson) return;
                const now = Date.now();
                if (!force && this._lastAccountsCacheAt && (now - this._lastAccountsCacheAt) < 20000) return;
                this._lastAccountsCacheJson = json;
                this._lastAccountsCacheAt = now;
                localStorage.setItem('mt5_accounts_cache', json);
            } catch (_) {}
        }

        _loadNotifiedOrderEvents() {
            try {
                const raw = localStorage.getItem(this._notifiedEventsKey || 'mt5_notified_order_events_v1');
                if (raw) {
                    const parsed = JSON.parse(raw);
                    if (parsed && typeof parsed === 'object') return parsed;
                }
            } catch (_) {}
            return {};
        }

        _getCanonicalAccountKey(acc, fallbackId) {
            const login = acc && acc.login != null ? String(acc.login).trim() : '';
            if (login) return login;
            return String(fallbackId || (acc && acc.id) || 'default').replace(/^mt5_/, '').trim();
        }

        _hasOrderEventFired(accKey, ticketKey, eventType, sig = null) {
            const key = `${accKey}:${ticketKey}:${eventType}`;
            const disk = this._loadNotifiedOrderEvents();
            if (disk && typeof disk === 'object') {
                Object.assign(this._notifiedOrderEvents, disk);
            }
            const entry = this._notifiedOrderEvents[key];
            if (!entry) return false;
            const maxAgeMs = 30 * 86400000;
            if (!entry.ts || (Date.now() - entry.ts) > maxAgeMs) return false;
            if (eventType === 'modified') {
                return entry.sig === sig;
            }
            return true;
        }

        _recordOrderEvent(accKey, ticketKey, eventType, sig = null) {
            const key = `${accKey}:${ticketKey}:${eventType}`;
            const now = Date.now();
            const merged = Object.assign({}, this._loadNotifiedOrderEvents(), this._notifiedOrderEvents);
            merged[key] = { ts: now, sig };
            const cutoff = now - (30 * 86400000);
            const entries = Object.entries(merged).filter(([, v]) => v && v.ts >= cutoff);
            if (entries.length > 800) {
                entries.sort((a, b) => (a[1].ts || 0) - (b[1].ts || 0));
                entries.splice(0, entries.length - 800);
            }
            const pruned = Object.fromEntries(entries);
            this._notifiedOrderEvents = pruned;
            try {
                localStorage.setItem(this._notifiedEventsKey || 'mt5_notified_order_events_v1', JSON.stringify(pruned));
            } catch (_) {}
        }

        canonicalizeSymbol(sym) {
            let s = String(sym || '').split(':').pop().toUpperCase().trim();
            if (!s) return '';
            // Strip common broker suffix tags (.m, .i, .pro, .e, .ec, .r, .raw, .std, .c, .p, +, etc.)
            s = s.replace(/(\.(M|I|E|EC|PRO|RAW|STD|R|C|P|A|B|PLUS)|[_+]+)$/i, '');
            const aliasMap = {
                GOLD: 'XAUUSD',
                XAU: 'XAUUSD',
                SILVER: 'XAGUSD',
                XAG: 'XAGUSD',
                DJ30: 'US30',
                WALLST30: 'US30',
                US30CASH: 'US30',
                USTEC: 'NAS100',
                NDX: 'NAS100',
                US100: 'NAS100',
                SPX500: 'US500',
                SP500: 'US500',
                DE40: 'GER40',
                DAX40: 'GER40',
                XBTUSD: 'BTCUSD'
            };
            if (aliasMap[s]) return aliasMap[s];
            return s;
        }

        resolveBrokerSymbolForAccount(sourceSym, accountId = null) {
            const targetAcc = String(accountId || this.activeAccountId || '').trim();
            const rawSym = String(sourceSym || '').split(':').pop().trim();
            if (!rawSym) return rawSym;
            const targetCanon = this.canonicalizeSymbol(rawSym);
            const catalog = (targetAcc && this._accountSymbolsCache && this._accountSymbolsCache.get(targetAcc))
                || (Array.isArray(this._allSymbols) ? this._allSymbols : null);
            if (Array.isArray(catalog) && catalog.length > 0) {
                const names = catalog.map(it => typeof it === 'string' ? it : (it && (it.name || it.symbol || ''))).filter(Boolean);
                const exact = names.find(n => n.toUpperCase() === rawSym.toUpperCase());
                if (exact) return exact;
                const canonMatch = names.find(n => this.canonicalizeSymbol(n) === targetCanon);
                if (canonMatch) return canonMatch;
            }
            return rawSym;
        }

        async ensureAutoTradingEnabled(accountId = null) {
            const targetAcc = accountId || this.activeAccountId;
            if (!targetAcc) return { success: true, trade_allowed: true };
            const acc = (this.accounts || []).find(a => String(a.id) === String(targetAcc));
            if (acc && acc.trade_allowed === true) {
                return { success: true, trade_allowed: true, changed: false };
            }
            return await this.setAutoTrading(targetAcc, true);
        }

        onCopierLinksUpdate(cb) {
            if (typeof cb === 'function') this.copierLinkListeners.add(cb);
        }

        notifyCopierLinkListeners() {
            if (!this.copierLinkListeners) return;
            const list = Array.from((this.copierLinks || new Map()).values());
            this.copierLinkListeners.forEach(cb => {
                try { cb(list); } catch (_) {}
            });
        }

        onFleetMirrorUpdate(cb) {
            if (typeof cb === 'function') this.fleetMirrorListeners.add(cb);
        }

        notifyFleetMirrorListeners() {
            if (!this.fleetMirrorListeners) return;
            this.fleetMirrorListeners.forEach(cb => {
                try { cb(); } catch (_) {}
            });
        }

        _persistCopierLinksBackup() {
            try {
                const obj = {};
                (this.copierLinks || new Map()).forEach((v, k) => { obj[String(k)] = v; });
                localStorage.setItem('tv_copier_links_backup_v1', JSON.stringify(obj));
                const gObj = {};
                (this.copierGroups || new Map()).forEach((v, k) => { gObj[String(k)] = v; });
                localStorage.setItem('tv_copier_groups_backup_v2', JSON.stringify(gObj));
            } catch (_) {}
        }

        _handleCopierLinksSnapshot(msg) {
            if (!msg) return;
            if (!this.copierLinks) this.copierLinks = new Map();
            if (!this.copierGroups) this.copierGroups = new Map();
            const groupsObj = (msg.copier_groups && typeof msg.copier_groups === 'object')
                ? msg.copier_groups
                : ((msg.groups && typeof msg.groups === 'object') ? msg.groups : null);
            const linksObj = (msg.copier_links && typeof msg.copier_links === 'object')
                ? msg.copier_links
                : ((msg.links && typeof msg.links === 'object') ? msg.links : null);
            if (groupsObj) {
                this.copierGroups.clear();
                Object.entries(groupsObj).forEach(([gid, g]) => {
                    if (g && g.members) this.copierGroups.set(String(gid), g);
                });
            }
            if (linksObj) {
                this.copierLinks.clear();
                Object.entries(linksObj).forEach(([k, v]) => {
                    if (v && v.target_account_id && v.target_ticket) {
                        this.copierLinks.set(String(k), v);
                    }
                });
                this._persistCopierLinksBackup();
                this.notifyCopierLinkListeners();
            }
        }

        getCopierGroupForTrade(accountId, ticket) {
            const link = this.getCopierLink(accountId, ticket);
            if (!link) return null;
            if (link.group_id && this.copierGroups && this.copierGroups.has(String(link.group_id))) {
                return this.copierGroups.get(String(link.group_id));
            }
            return null;
        }

        getAllCopierGroups() {
            return Array.from((this.copierGroups || new Map()).values());
        }

        getCopierLink(targetAccountId, targetTicket) {
            if (!targetAccountId || !targetTicket || !this.copierLinks) return null;
            return this.copierLinks.get(`${String(targetAccountId).trim()}:${String(targetTicket).trim()}`) || null;
        }

        getAllCopierLinks() {
            return Array.from((this.copierLinks || new Map()).values());
        }

        async fetchCopierLinks(accountId = null) {
            const targetAcc = accountId || this.activeAccountId;
            const ep = this.getEndpointForAccount(targetAcc) || (this.endpoints || []).find(e => e.enabled && e.url);
            if (!this._canFetchResource(ep, targetAcc)) return { success: false, links: {} };
            try {
                const sock = this.wsSockets && this.wsSockets.get(ep.id);
                if (sock && sock.readyState === WebSocket.OPEN) {
                    const wsRes = await this.wsRequest(ep.id, { action: 'get_copier_links' }, 4000);
                    if (wsRes && wsRes.success) {
                        this._handleCopierLinksSnapshot(wsRes);
                        return wsRes;
                    }
                }
            } catch (_) {}
            if (!ep.url) return { success: false, links: {} };
            try {
                const res = await fetch(`${ep.url}/api/copier_links`, { headers: this.getReqHeaders(ep) });
                const data = await res.json();
                if (data && data.success) this._handleCopierLinksSnapshot(data);
                return data;
            } catch (e) {
                return { success: false, error: e.message, links: {} };
            }
        }

        async upsertCopierLink(payload) {
            try {
                const targetAcc = (payload && payload.target_account_id) || this.activeAccountId;
                const ep = this.getEndpointForAccount(targetAcc) || (this.endpoints || []).find(e => e.enabled && e.url);
                const cleanPayload = {
                    ...payload,
                    target_account_id: String(targetAcc),
                    target_ticket: Number(payload.target_ticket),
                    source_account_id: String(payload.source_account_id),
                    source_ticket: Number(payload.source_ticket),
                    is_sync_accept: Boolean(payload.is_sync_accept)
                };
                if (ep) {
                    try {
                        const sock = this.wsSockets && this.wsSockets.get(ep.id);
                        if (sock && sock.readyState === WebSocket.OPEN) {
                            const wsRes = await this.wsRequest(ep.id, { action: 'upsert_copier_link', ...cleanPayload }, 4000);
                            if (wsRes && wsRes.success) {
                                this._handleCopierLinksSnapshot(wsRes);
                                this.notifyFleetMirrorListeners();
                                return wsRes;
                            }
                        }
                    } catch (_) {}
                    if (ep.url) {
                        const res = await this._fetchOrderWithGistRetry(ep, '/api/copier_link', {
                            method: 'POST',
                            body: JSON.stringify(cleanPayload)
                        });
                        const data = await res.json();
                        if (data && data.success) {
                            this._handleCopierLinksSnapshot(data);
                            this.notifyFleetMirrorListeners();
                        }
                        return data;
                    }
                }
                return { success: false, error: 'Bridge endpoint offline' };
            } catch (e) {
                return { success: false, error: e.message };
            }
        }

        async ackCopierSync(accountId, ticket, appliedSnapshot = null) {
            try {
                const targetAcc = String(accountId || this.activeAccountId || '').trim();
                const tkt = Number(ticket);
                if (!targetAcc || !tkt) return { success: false };
                const ep = this.getEndpointForAccount(targetAcc) || (this.endpoints || []).find(e => e.enabled && e.url);
                if (ep) {
                    try {
                        const sock = this.wsSockets && this.wsSockets.get(ep.id);
                        if (sock && sock.readyState === WebSocket.OPEN) {
                            const wsRes = await this.wsRequest(ep.id, { action: 'ack_copier_sync', account_id: targetAcc, ticket: tkt, applied_snapshot: appliedSnapshot }, 4000);
                            if (wsRes && wsRes.success) {
                                this._handleCopierLinksSnapshot(wsRes);
                                this.notifyFleetMirrorListeners();
                                return wsRes;
                            }
                        }
                    } catch (_) {}
                    if (ep.url) {
                        const res = await this._fetchOrderWithGistRetry(ep, '/api/copier_link/ack', {
                            method: 'POST',
                            body: JSON.stringify({ account_id: targetAcc, ticket: tkt, applied_snapshot: appliedSnapshot })
                        });
                        const data = await res.json();
                        if (data && data.success) {
                            this._handleCopierLinksSnapshot(data);
                            this.notifyFleetMirrorListeners();
                        }
                        return data;
                    }
                }
                return { success: false, error: 'Bridge endpoint offline' };
            } catch (e) {
                return { success: false, error: e.message };
            }
        }

        async deleteCopierLink(targetAccountId, targetTicket) {
            try {
                const targetAcc = String(targetAccountId || this.activeAccountId || '').trim();
                const tkt = Number(targetTicket);
                const ep = this.getEndpointForAccount(targetAcc) || (this.endpoints || []).find(e => e.enabled && e.url);
                if (ep) {
                    try {
                        const sock = this.wsSockets && this.wsSockets.get(ep.id);
                        if (sock && sock.readyState === WebSocket.OPEN) {
                            const wsRes = await this.wsRequest(ep.id, { action: 'delete_copier_link', target_account_id: targetAcc, target_ticket: tkt }, 4000);
                            if (wsRes && wsRes.success) {
                                this._handleCopierLinksSnapshot(wsRes);
                                this.notifyFleetMirrorListeners();
                                return wsRes;
                            }
                        }
                    } catch (_) {}
                    if (ep.url) {
                        const res = await fetch(`${ep.url}/api/copier_link/${encodeURIComponent(targetAcc)}/${encodeURIComponent(tkt)}`, {
                            method: 'DELETE',
                            headers: this.getReqHeaders(ep)
                        });
                        const data = await res.json();
                        if (data && data.success) {
                            this._handleCopierLinksSnapshot(data);
                            this.notifyFleetMirrorListeners();
                        }
                        return data;
                    }
                }
                return { success: false, error: 'Bridge endpoint offline' };
            } catch (e) {
                return { success: false, error: e.message };
            }
        }

        _applyFleetMirrorSnapshot(data, epId = null) {
            if (!data || !data.success) return;
            const epAccounts = (this.accounts || []).filter(acc => !epId || !acc.endpointId || acc.endpointId === epId);
            if (Array.isArray(data.accounts)) {
                data.accounts.forEach(srvAcc => {
                    const local = (this.accounts || []).find(a => String(a.id) === String(srvAcc.id));
                    if (local) {
                        local.balance = srvAcc.balance ?? local.balance;
                        local.equity = srvAcc.equity ?? local.equity;
                        local.trade_allowed = srvAcc.trade_allowed ?? local.trade_allowed;
                        local.is_connected = srvAcc.is_connected ?? local.is_connected;
                    }
                });
            }
            if (Array.isArray(data.positions)) {
                epAccounts.forEach(acc => {
                    const accPos = data.positions.filter(p => this._matchesPositionAccount(p, acc));
                    acc.positions = this.processPositionDiff(acc.id, accPos);
                });
                const curActive = this.getActiveAccount();
                if (curActive && (!epId || !curActive.endpointId || curActive.endpointId === epId)) {
                    this.positions = curActive.positions || data.positions.filter(p => this._matchesPositionAccount(p, curActive));
                    this.notifyPositionListeners(this.positions);
                }
            }
            if (Array.isArray(data.orders)) {
                epAccounts.forEach(acc => {
                    acc.orders = data.orders.filter(o => !o.account_id || String(o.account_id) === String(acc.id));
                });
                const curActive = this.getActiveAccount();
                if (curActive && (!epId || !curActive.endpointId || curActive.endpointId === epId)) {
                    this.orders = curActive.orders || [];
                    this.notifyOrderListeners(this.orders);
                }
            }
            if (data.stealth_snapshot && typeof data.stealth_snapshot === 'object') {
                this._handleStealthSnapshot(data.stealth_snapshot, epId);
            } else if (Array.isArray(data.stealth_targets)) {
                this._handleStealthSnapshot({ targets: data.stealth_targets }, epId);
            }
            if (data.dynamic_sl_snapshot && typeof data.dynamic_sl_snapshot === 'object') {
                this._handleDynamicSlSnapshot(data.dynamic_sl_snapshot, epId);
            } else if (Array.isArray(data.dynamic_sl_rules)) {
                this._handleDynamicSlSnapshot({ rules: data.dynamic_sl_rules }, epId);
            }
            this._handleCopierLinksSnapshot(data);
            this._persistAccountsCache();
            this.notifyFleetMirrorListeners();
        }

        async fetchFleetMirrorSnapshot(opts = {}) {
            const targets = (this.endpoints || []).filter(e => this._canFetchResource(e, null, { allowConnectingWs: true, requireConnectedAccount: false, force: Boolean(opts && opts.force) }));
            if (targets.length === 0) return { success: false, error: 'Bridge offline or no endpoints configured' };

            const results = await Promise.all(targets.map(async (ep) => {
                try {
                    const sock = this.wsSockets && this.wsSockets.get(ep.id);
                    if (sock && sock.readyState === WebSocket.OPEN) {
                        const wsRes = await this.wsRequest(ep.id, { action: 'get_fleet_mirror_snapshot' }, opts.timeoutMs || 5000);
                        if (wsRes && wsRes.success) {
                            this._applyFleetMirrorSnapshot(wsRes, ep.id);
                            return wsRes;
                        }
                    }
                } catch (_) {}
                if (ep.url) {
                    try {
                        const res = await fetch(`${ep.url}/api/fleet/mirror_snapshot`, { headers: this.getReqHeaders(ep) });
                        const data = await res.json();
                        if (data && data.success) {
                            this._applyFleetMirrorSnapshot(data, ep.id);
                            return data;
                        }
                    } catch (_) {}
                }
                return null;
            }));
            return results.find(r => r && r.success) || { success: false };
        }

        _scheduleCloseVerification(targetId) {
            if (!this._pendingCloseChecks) this._pendingCloseChecks = new Map();
            let pending = this._pendingCloseChecks.get(targetId);
            if (!pending) {
                pending = { timer: null, missingTickets: new Set() };
                this._pendingCloseChecks.set(targetId, pending);
            }
            if (pending.timer) return pending;
            pending.timer = setTimeout(() => {
                const cur = this._pendingCloseChecks.get(targetId);
                if (cur) cur.timer = null;
                if (!cur || cur.missingTickets.size === 0) return;
                this.fetchPositions(targetId, { _confirmCloseCheck: true }).catch(() => {});
            }, 750);
            return pending;
        }

        _applySingleAccountPositions(accountId, pos, matchAcc = null, opts = {}) {
            const safePos = Array.isArray(pos) ? pos : [];
            const cleanLogin = String(accountId).replace(/^mt5_/, '');
            const matcher = matchAcc || ((a) =>
                String(a.id) === String(accountId) ||
                (cleanLogin && (String(a.login) === cleanLogin || String(a.id).replace(/^mt5_/, '') === cleanLogin))
            );
            const effectivePos = this.processPositionDiff(accountId, safePos, opts);
            const acc = (this.accounts || []).find(matcher);
            if (acc) acc.positions = effectivePos;
            const activeAcc = this.getActiveAccount();
            const isActiveTarget = activeAcc
                ? (matcher(activeAcc) || String(activeAcc.id) === String(accountId))
                : (!this.activeAccountId || String(this.activeAccountId) === String(accountId));
            if (isActiveTarget) {
                this.positions = effectivePos;
                this.notifyPositionListeners(this.positions);
            }
            this._persistAccountsCache();
            return effectivePos;
        }

        notifyPositionListeners(customPositions = null) {
            const posToSend = customPositions !== null ? customPositions : this.positions;
            this.positionListeners.forEach(cb => {
                try { cb(posToSend); } catch (_) {}
            });
            if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
                try { window.dispatchEvent(new CustomEvent('mt5_positions_updated', { detail: posToSend })); } catch (_) {}
            }
        }

        onOrderUpdate(cb) {
            if (typeof cb === 'function') this.orderListeners.add(cb);
        }

        notifyOrderListeners(customOrders = null) {
            const list = customOrders !== null ? customOrders : this.orders;
            this.orderListeners.forEach(cb => {
                try { cb(list); } catch (_) {}
            });
            if (typeof window !== 'undefined' && typeof CustomEvent === 'function') {
                try { window.dispatchEvent(new CustomEvent('mt5_orders_updated', { detail: list })); } catch (_) {}
            }
        }

        onSymbolSpecUpdate(cb) {
            if (typeof cb === 'function') this.symbolSpecListeners.add(cb);
        }

        notifySymbolSpecListeners() {
            this.symbolSpecListeners.forEach(cb => {
                try { cb(); } catch (_) {}
            });
        }

        onNotification(cb) {
            this.notificationListeners.add(cb);
        }

        notifyNotificationListeners(notif) {
            if (this.notificationListeners.size > 0) {
                this.notificationListeners.forEach(cb => {
                    try { cb(notif); } catch (_) {}
                });
            } else if (window.MT5UI && typeof window.MT5UI.showNotification === 'function') {
                try { window.MT5UI.showNotification(notif); } catch (_) {}
            }
        }

        onPing(cb) {
            if (typeof cb === 'function') this.pingListeners.add(cb);
        }

        offPing(cb) {
            this.pingListeners.delete(cb);
        }

        onTick(cb) {
            if (typeof cb === 'function') {
                this.tickListeners.set(cb, {});
            }
        }

        offTick(cb) {
            this.tickListeners.delete(cb);
        }

        notifyPingListeners(endpointId, pingMs) {
            this.pingListeners.forEach(cb => {
                try { cb(endpointId, pingMs); } catch (_) {}
            });
        }

        formatAccountLabel(accOrId, fallbackLogin = '') {
            let acc = (accOrId && typeof accOrId === 'object') ? accOrId : null;
            if (!acc && accOrId != null) {
                const key = String(accOrId).replace(/^mt5_/, '');
                acc = (this.accounts || []).find(a => String(a.id) === String(accOrId) || String(a.login) === key);
            }
            const login = String((acc && acc.login) || fallbackLogin || (typeof accOrId === 'string' || typeof accOrId === 'number' ? accOrId : '') || '').replace(/^mt5_/, '');
            const nick = String((acc && (acc.nickname || acc.label || acc.broker)) || '').trim();
            if (nick && login && nick !== login && nick !== `#${login}` && !nick.includes(`#${login}`)) return `${nick} (#${login})`;
            return nick || (login ? `#${login}` : 'MT5 Account');
        }

        processPositionDiff(accountId, newPositions = [], opts = {}) {
            const safeIncoming = Array.isArray(newPositions) ? newPositions : [];
            const cleanId = String(accountId || '').replace(/^mt5_/, '');
            let acc = (this.accounts || []).find(a => String(a.id) === String(accountId));
            if (!acc && cleanId) {
                acc = (this.accounts || []).find(a => String(a.login) === cleanId || String(a.id).replace(/^mt5_/, '') === cleanId);
            }
            const targetId = acc ? String(acc.id) : String(accountId || 'default');
            const accKey = this._getCanonicalAccountKey(acc, targetId);
            const accName = this.formatAccountLabel(acc || accountId, targetId);

            if (!this._accountPositionsMap) this._accountPositionsMap = new Map();
            let prevPositions = this._accountPositionsMap.get(targetId);
            if (!prevPositions && cleanId && this._accountPositionsMap.has(cleanId)) {
                prevPositions = this._accountPositionsMap.get(cleanId);
                this._accountPositionsMap.delete(cleanId);
                this._accountPositionsMap.set(targetId, prevPositions);
            }

            // While account/terminal is reconnecting, restarting, or paused, NEVER treat shrinking/empty list as closed!
            if (acc && (acc.is_paused || acc.is_connected === false)) {
                if (!prevPositions) {
                    if (Array.isArray(acc.positions) && acc.positions.length > 0) return acc.positions;
                    return safeIncoming;
                }
                if (safeIncoming.length < prevPositions.size) {
                    return Array.from(prevPositions.values());
                }
            }

            if (!prevPositions) {
                // Initial baseline snapshot for this specific account - DO NOT notify on first load!
                const map = new Map();
                safeIncoming.forEach(p => {
                    map.set(String(p.ticket), p);
                });
                this._accountPositionsMap.set(targetId, map);
                return safeIncoming;
            }

            const incomingMap = new Map();
            const effectiveMap = new Map();
            const pendingState = this._pendingCloseChecks ? this._pendingCloseChecks.get(targetId) : null;

            // 1. Check for newly opened or modified positions
            safeIncoming.forEach(p => {
                const ticketKey = String(p.ticket);
                incomingMap.set(ticketKey, p);
                effectiveMap.set(ticketKey, p);
                if (pendingState && pendingState.missingTickets) {
                    pendingState.missingTickets.delete(ticketKey);
                }

                if (!prevPositions.has(ticketKey)) {
                    const isIntentionalOpen = this._intentionalOpenTickets && this._intentionalOpenTickets.has(ticketKey);
                    const isBatchSuppressedOpen = Number(this._suppressOpenNotifUntil || 0) > Date.now();
                    if (isIntentionalOpen) this._intentionalOpenTickets.delete(ticketKey);
                    if (!this._hasOrderEventFired(accKey, ticketKey, 'opened')) {
                        this._recordOrderEvent(accKey, ticketKey, 'opened');
                        if (!isIntentionalOpen && !isBatchSuppressedOpen) {
                            this.notifyNotificationListeners({ type: 'opened', action: 'Position Opened', ticket: p.ticket, symbol: p.symbol, side: p.type, lots: p.lots != null ? p.lots : p.volume, price: p.open_price != null ? p.open_price : p.price_open, sl: p.sl, tp: p.tp, accountId: targetId, accountName: accName, time: Date.now() });
                        }
                    }
                } else {
                    // Check for SL/TP modification
                    const oldP = prevPositions.get(ticketKey);
                    if (oldP && (
                        Math.abs(Number(oldP.sl || 0) - Number(p.sl || 0)) > 1e-8 ||
                        Math.abs(Number(oldP.tp || 0) - Number(p.tp || 0)) > 1e-8
                    )) {
                        const modSig = `${Number(p.sl || 0)}_${Number(p.tp || 0)}`;
                        if (!this._hasOrderEventFired(accKey, ticketKey, 'modified', modSig)) {
                            this._recordOrderEvent(accKey, ticketKey, 'modified', modSig);
                            this.notifyNotificationListeners({
                                type: 'modified',
                                action: 'Order Modified',
                                ticket: p.ticket,
                                symbol: p.symbol,
                                side: p.type,
                                lots: p.lots != null ? p.lots : p.volume,
                                oldSl: oldP.sl,
                                newSl: p.sl,
                                oldTp: oldP.tp,
                                newTp: p.tp,
                                accountName: accName,
                                time: Date.now()
                            });
                        }
                    }
                }
            });

            // 2. Check for missing (potentially closed) positions
            const isConfirmedClose = Boolean(opts && opts.confirmedClose);
            let needsVerify = false;
            prevPositions.forEach((oldP, ticketKey) => {
                if (!incomingMap.has(ticketKey)) {
                    const isIntentional = this._intentionalCloseTickets && this._intentionalCloseTickets.has(ticketKey);
                    if (isIntentional || isConfirmedClose) {
                        if (this._intentionalCloseTickets) this._intentionalCloseTickets.delete(ticketKey);
                        if (pendingState && pendingState.missingTickets) pendingState.missingTickets.delete(ticketKey);
                        if (!this._hasOrderEventFired(accKey, ticketKey, 'closed')) {
                            this._recordOrderEvent(accKey, ticketKey, 'closed');
                            if (!(Number(this._suppressCloseNotifUntil || 0) > Date.now())) {
                                this.notifyNotificationListeners({ type: 'closed', action: 'Position Closed', ticket: oldP.ticket, symbol: oldP.symbol, side: oldP.type, lots: oldP.lots != null ? oldP.lots : oldP.volume, price: oldP.current_price != null ? oldP.current_price : oldP.price_current, profit: oldP.profit, accountId: targetId, accountName: accName, time: Date.now() });
                            }
                        }
                    } else {
                        // Hold line & defer closure notification briefly until direct RPC confirms absence (prevents blip vanish/spam)
                        effectiveMap.set(ticketKey, oldP);
                        needsVerify = true;
                    }
                }
            });

            if (needsVerify) {
                const pending = this._scheduleCloseVerification(targetId);
                prevPositions.forEach((_, ticketKey) => {
                    if (!incomingMap.has(ticketKey) && !(this._intentionalCloseTickets && this._intentionalCloseTickets.has(ticketKey))) {
                        pending.missingTickets.add(ticketKey);
                    }
                });
            }

            this._accountPositionsMap.set(targetId, effectiveMap);
            return Array.from(effectiveMap.values());
        }
    }

    // Export singleton
    window.MT5API = new MT5Client();

})(window);
