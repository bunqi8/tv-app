/**
 * GitHub API & Multi-PAT Quota Inspector Modal (Lazy-Loaded via Deploy & Status -> Details ↗)
 *
 * Displays:
 *  - Every configured GitHub PAT (masked safely prefix…suffix) + on-demand GET /rate_limit (0 quota cost)
 *  - Live 1m / 1h call counts, duplicate-avoided savings (-N dup), and error counts
 *  - "Why this many calls?" grouped caller/endpoint breakdown
 *  - Filterable chronological call log across all PATs & unauthenticated calls
 */
(function (window) {
    'use strict';

    if (window.TVGitHubApiInspector) return;

    const STYLE_ID = 'tv-gh-api-inspector-styles';
    const BACKDROP_ID = 'tv-gh-api-backdrop';
    const MODAL_ID = 'tv-gh-api-modal';
    const PAT_ACCOUNTS_KEY = 'tv_gh_pat_accounts_v1';
    const PAT_ACCOUNT_TTL_MS = 24 * 3600 * 1000;

    function escapeHtml(str) {
        return String(str == null ? '' : str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function maskPat(token) {
        const s = String(token || '').trim();
        if (!s || s === 'none') return 'none';
        if (s.includes('…')) return s;
        if (s.length <= 10) return s.slice(0, 2) + '…' + s.slice(-2);
        return s.slice(0, 4) + '…' + s.slice(-4);
    }

    function isEncryptedPayload(val) {
        const s = String(val || '').trim();
        return s.startsWith('enc:') || s.startsWith('b64:');
    }

    function detectDarkTheme() {
        try {
            if (window.TVBottomDock && typeof window.TVBottomDock.getTheme === 'function') {
                return Boolean(window.TVBottomDock.getTheme().isDark);
            }
            if (window.TradeUIInstance && typeof window.TradeUIInstance.getTheme === 'function') {
                return Boolean(window.TradeUIInstance.getTheme().isDark);
            }
            if (document.documentElement.classList.contains('theme-dark')) return true;
        } catch (_) {}
        return false;
    }

    function formatClockTime(ts) {
        try {
            const d = new Date(ts);
            const pad2 = (n) => String(n).padStart(2, '0');
            const pad3 = (n) => String(n).padStart(3, '0');
            return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}.${pad3(d.getMilliseconds())}`;
        } catch (_) {
            return '--:--:--';
        }
    }

    function formatRelAgo(ts) {
        if (!ts || !Number.isFinite(ts)) return '—';
        const sec = Math.max(0, Math.round((Date.now() - ts) / 1000));
        if (sec < 60) return `${sec}s ago`;
        const min = Math.floor(sec / 60);
        if (min < 60) return `${min}m ago`;
        return `${Math.floor(min / 60)}h ${min % 60}m ago`;
    }

    function formatResetCountdown(resetAtMs) {
        if (!resetAtMs || !Number.isFinite(resetAtMs)) return '';
        const diffSec = Math.max(0, Math.round((resetAtMs - Date.now()) / 1000));
        const m = Math.floor(diffSec / 60);
        const s = diffSec % 60;
        return m > 0 ? `resets in ${m}m ${s}s` : `resets in ${s}s`;
    }

    function injectStyles() {
        if (document.getElementById(STYLE_ID)) return;
        const st = document.createElement('style');
        st.id = STYLE_ID;
        st.textContent = `
            #${BACKDROP_ID} {
                position: fixed;
                inset: 0;
                z-index: 1000100;
                background: rgba(15, 23, 42, 0.45);
                backdrop-filter: blur(2px);
                display: flex;
                align-items: center;
                justify-content: center;
                padding: 16px;
                font-family: -apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, Ubuntu, sans-serif;
            }
            #${MODAL_ID} {
                --gh-bg: #ffffff;
                --gh-bg-sub: #f8fafc;
                --gh-bg-card: #f1f5f9;
                --gh-fg: #0f172a;
                --gh-mut: #64748b;
                --gh-bdr: #cbd5e1;
                --gh-acc: #2563eb;
                --gh-ok: #059669;
                --gh-warn: #d97706;
                --gh-bad: #dc2626;
                --gh-row-hover: rgba(148, 163, 184, 0.12);
                width: min(1100px, 96vw);
                max-height: min(86vh, 780px);
                background: var(--gh-bg);
                color: var(--gh-fg);
                border: 1px solid var(--gh-bdr);
                border-radius: 10px;
                box-shadow: 0 20px 48px rgba(0, 0, 0, 0.28);
                display: flex;
                flex-direction: column;
                overflow: hidden;
                font-size: 12px;
                line-height: 1.4;
            }
            #${MODAL_ID}[data-theme="dark"] {
                --gh-bg: #131722;
                --gh-bg-sub: #1e222d;
                --gh-bg-card: #242937;
                --gh-fg: #e2e8f0;
                --gh-mut: #94a3b8;
                --gh-bdr: #363a45;
                --gh-acc: #60a5fa;
                --gh-ok: #34d399;
                --gh-warn: #fbbf24;
                --gh-bad: #f87171;
                --gh-row-hover: rgba(148, 163, 184, 0.10);
            }
            #${MODAL_ID} .gh-btn {
                display: inline-flex;
                align-items: center;
                gap: 5px;
                padding: 4px 10px;
                border-radius: 5px;
                border: 1px solid var(--gh-bdr);
                background: var(--gh-bg-sub);
                color: var(--gh-fg);
                font-size: 11px;
                font-weight: 600;
                cursor: pointer;
                user-select: none;
                transition: background-color .12s ease, border-color .12s ease, transform .08s ease, opacity .12s ease;
            }
            #${MODAL_ID} .gh-btn:hover:not(:disabled) {
                background: var(--gh-bg-card);
                border-color: var(--gh-acc);
            }
            #${MODAL_ID} .gh-btn:active:not(:disabled) {
                transform: translateY(1px) scale(0.96);
            }
            #${MODAL_ID} .gh-btn:disabled {
                opacity: 0.55;
                cursor: default;
            }
            #${MODAL_ID} .gh-btn-pri {
                background: #2563eb;
                border-color: #2563eb;
                color: #ffffff;
            }
            #${MODAL_ID} .gh-btn-pri:hover:not(:disabled) {
                background: #1d4ed8;
                border-color: #1d4ed8;
            }
            #${MODAL_ID} .gh-chip {
                padding: 3px 8px;
                border-radius: 999px;
                border: 1px solid var(--gh-bdr);
                background: transparent;
                color: var(--gh-mut);
                font-size: 11px;
                font-weight: 600;
                cursor: pointer;
                transition: background-color .12s ease, color .12s ease, border-color .12s ease, transform .08s ease;
            }
            #${MODAL_ID} .gh-chip:hover {
                color: var(--gh-fg);
                border-color: var(--gh-acc);
            }
            #${MODAL_ID} .gh-chip:active {
                transform: translateY(1px) scale(0.95);
            }
            #${MODAL_ID} .gh-chip.active {
                background: var(--gh-acc);
                border-color: var(--gh-acc);
                color: #ffffff;
            }
            #${MODAL_ID} .gh-scroll {
                overflow: auto;
                flex: 1 1 auto;
                padding: 12px 14px;
            }
            #${MODAL_ID} table {
                width: 100%;
                border-collapse: collapse;
                font-size: 11.5px;
            }
            #${MODAL_ID} th {
                text-align: left;
                padding: 5px 7px;
                color: var(--gh-mut);
                font-weight: 600;
                font-size: 11px;
                white-space: nowrap;
                border-bottom: 1px solid var(--gh-bdr);
                background: var(--gh-bg-sub);
                position: sticky;
                top: 0;
                z-index: 1;
            }
            #${MODAL_ID} td {
                padding: 5px 7px;
                border-bottom: 1px solid var(--gh-bdr);
                vertical-align: middle;
            }
            #${MODAL_ID} .gh-nw {
                white-space: nowrap;
            }
            #${MODAL_ID} tbody tr:hover {
                background: var(--gh-row-hover);
            }
            #${MODAL_ID} .gh-mono {
                font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
            }
            #${MODAL_ID} .gh-badge {
                display: inline-block;
                padding: 1px 6px;
                border-radius: 4px;
                font-size: 10px;
                font-weight: 700;
                border: 1px solid transparent;
            }
        `;
        document.head.appendChild(st);
    }

    class GitHubApiInspector {
        constructor() {
            this.backdrop = null;
            this.modal = null;
            this.viewMode = 'grouped'; // 'grouped' | 'log'
            this.filterTag = 'all';    // 'all' | 'status' | 'scripts' | 'gist' | 'engine' | 'quota' | 'other' | 'dup' | 'err' | 'nopat'
            this.searchText = '';
            this.selectedPatFilter = ''; // empty or masked PAT tag
            this._isCheckingAll = false;
            this._checkingSinglePat = '';
            this._checkError = '';
            this._autoCheckedTags = new Set();
            this._renderTimer = null;
            this._onEsc = (e) => {
                if (e.key === 'Escape' && this.isOpen()) {
                    e.stopPropagation();
                    this.close();
                }
            };
            this._onUsageUpdated = () => {
                if (!this.isOpen()) return;
                clearTimeout(this._renderTimer);
                this._renderTimer = setTimeout(() => {
                    if (this.isOpen()) this.render();
                }, 120);
            };
            window.addEventListener('tv_gh_usage_updated', this._onUsageUpdated);
        }

        isOpen() {
            return Boolean(this.backdrop && document.body.contains(this.backdrop));
        }

        async open() {
            if (typeof window.__tvCloseOtherFloatingPopups === 'function') {
                try { window.__tvCloseOtherFloatingPopups('ghApi'); } catch (_) {}
            }
            injectStyles();
            if (!this.backdrop) {
                const bd = document.createElement('div');
                bd.id = BACKDROP_ID;
                bd.addEventListener('click', (e) => {
                    if (e.target === bd) this.close();
                });

                const mod = document.createElement('div');
                mod.id = MODAL_ID;
                mod.setAttribute('role', 'dialog');
                mod.setAttribute('aria-label', 'GitHub API Calls & PAT Quotas');
                bd.appendChild(mod);

                this.backdrop = bd;
                this.modal = mod;
            }
            this.modal.setAttribute('data-theme', detectDarkTheme() ? 'dark' : 'light');
            if (!document.body.contains(this.backdrop)) {
                document.body.appendChild(this.backdrop);
                window.addEventListener('keydown', this._onEsc, true);
            }
            this.render();
            // Kick async secret decryption if MT5API has vault entries waiting, then re-render
            if (window.MT5API && typeof window.MT5API.ensureSecretsDecrypted === 'function') {
                try {
                    await window.MT5API.ensureSecretsDecrypted();
                    if (this.isOpen()) this.render();
                } catch (_) {}
            }
            // Also check async fallback resolver for encrypted PAT vault entries
            if (window.MT5API && typeof window.MT5API._resolveAllGitHubPats === 'function') {
                try {
                    const resolved = await window.MT5API._resolveAllGitHubPats();
                    this._extraResolvedPats = Array.isArray(resolved) ? resolved : [];
                    if (this.isOpen()) this.render();
                } catch (_) {}
            }
            // Auto-check unmapped PATs once so @account & shared pool appear immediately
            this._autoResolveMissingAccounts();
        }

        _loadAccountMap() {
            try {
                const raw = localStorage.getItem(PAT_ACCOUNTS_KEY);
                const parsed = raw ? JSON.parse(raw) : {};
                return parsed && typeof parsed === 'object' ? parsed : {};
            } catch (_) {
                return {};
            }
        }

        _saveAccountEntry(patTag, info) {
            if (!patTag || patTag === 'none') return;
            try {
                const map = this._loadAccountMap();
                map[patTag] = { ...(map[patTag] || {}), ...info, updatedAtMs: Date.now() };
                localStorage.setItem(PAT_ACCOUNTS_KEY, JSON.stringify(map));
            } catch (_) {}
        }

        async _autoResolveMissingAccounts() {
            if (this._isCheckingAll) return;
            const pats = this._discoverConfiguredPats();
            const acctMap = this._loadAccountMap();
            const now = Date.now();
            const need = pats.filter((p) => {
                if (this._autoCheckedTags.has(p.tag)) return false;
                const cached = acctMap[p.tag];
                return !cached || !cached.updatedAtMs || (now - cached.updatedAtMs) > PAT_ACCOUNT_TTL_MS;
            });
            if (!need.length) return;
            for (const p of need) {
                this._autoCheckedTags.add(p.tag);
                await this.checkPatRateLimit(p, { resolveAccount: true });
            }
            if (this.isOpen()) this.render();
        }

        close() {
            clearTimeout(this._renderTimer);
            window.removeEventListener('keydown', this._onEsc, true);
            if (this.backdrop && this.backdrop.parentNode) {
                this.backdrop.parentNode.removeChild(this.backdrop);
            }
        }

        /**
         * Discovers all configured PATs cleanly across every source in the app.
         * Never renders full tokens in the DOM — returns masked `tag` + labels + raw token only
         * in memory for 0-cost GET /rate_limit checks.
         */
        _discoverConfiguredPats() {
            const byRaw = new Map(); // rawToken -> { raw, tag, sources: Set<string>, locked: boolean }
            const addToken = (raw, sourceLabel) => {
                const s = String(raw || '').trim();
                if (!s || isEncryptedPayload(s)) return;
                let entry = byRaw.get(s);
                if (!entry) {
                    entry = { raw: s, tag: maskPat(s), sources: new Set(), locked: false };
                    byRaw.set(s, entry);
                }
                if (sourceLabel) entry.sources.add(sourceLabel);
            };

            const api = window.MT5API;
            if (api) {
                if (api.masterGistToken) addToken(api.masterGistToken, 'Master Gist PAT');
                if (Array.isArray(api.endpoints)) {
                    for (let i = 0; i < api.endpoints.length; i++) {
                        const ep = api.endpoints[i];
                        if (ep && ep.gistToken) {
                            addToken(ep.gistToken, `Endpoint: ${ep.name || ep.id || ('#' + (i + 1))}`);
                        }
                    }
                }
            }

            try {
                const rawMaster = localStorage.getItem('tv_master_gist_token');
                if (rawMaster && !isEncryptedPayload(rawMaster)) addToken(rawMaster, 'Master Gist PAT (local)');
            } catch (_) {}

            try {
                const rawEps = localStorage.getItem('tv_endpoints');
                if (rawEps) {
                    const eps = JSON.parse(rawEps);
                    if (Array.isArray(eps)) {
                        eps.forEach((ep, idx) => {
                            if (ep && ep.gistToken && !isEncryptedPayload(ep.gistToken)) {
                                addToken(ep.gistToken, `Endpoint: ${ep.name || ep.id || ('#' + (idx + 1))}`);
                            }
                        });
                    }
                }
            } catch (_) {}

            try {
                const rawScriptTokens = localStorage.getItem('tv_script_tokens');
                if (rawScriptTokens) {
                    const list = JSON.parse(rawScriptTokens);
                    if (Array.isArray(list)) {
                        list.forEach((item, idx) => {
                            const tok = typeof item === 'string' ? item : (item && (item.token || item.pat));
                            if (tok && !isEncryptedPayload(tok)) {
                                const lbl = (item && (item.label || item.name || item.repo)) || ('Token #' + (idx + 1));
                                addToken(tok, `Script Repo (${lbl})`);
                            }
                        });
                    }
                }
            } catch (_) {}

            try {
                const rawEng = localStorage.getItem('tv_broker_engine_config');
                if (rawEng) {
                    const eng = JSON.parse(rawEng);
                    if (eng && eng.githubPat && !isEncryptedPayload(eng.githubPat)) {
                        addToken(eng.githubPat, 'Engine / Bridge PAT');
                    }
                }
            } catch (_) {}

            try {
                const rawOci = localStorage.getItem('tv_oci_ip_guard_v1');
                if (rawOci) {
                    const oci = JSON.parse(rawOci);
                    if (oci && oci.vaultToken && !isEncryptedPayload(oci.vaultToken)) {
                        addToken(oci.vaultToken, 'OCI IP Vault PAT');
                    }
                }
            } catch (_) {}

            if (Array.isArray(this._extraResolvedPats)) {
                this._extraResolvedPats.forEach((tok) => {
                    if (tok && !isEncryptedPayload(tok)) addToken(tok, 'Saved Vault PAT');
                });
            }

            return Array.from(byRaw.values()).map((e) => ({
                raw: e.raw,
                tag: e.tag,
                sources: Array.from(e.sources)
            }));
        }

        async checkPatRateLimit(patEntry, opts = {}) {
            if (!patEntry) return;
            const headers = { Accept: 'application/vnd.github+json' };
            if (patEntry.raw) headers.Authorization = `Bearer ${patEntry.raw}`;
            try {
                await fetch('https://api.github.com/rate_limit?t=' + Date.now(), {
                    headers,
                    cache: 'no-store'
                });
            } catch (e) {
                this._checkError = e && e.message ? e.message : 'Network error checking /rate_limit';
            }
            // Resolve owning GitHub account (@login) via /user if requested, forced, or uncached/stale
            if (patEntry.raw && patEntry.tag && patEntry.tag !== 'none') {
                const acctMap = this._loadAccountMap();
                const cached = acctMap[patEntry.tag];
                const stale = !cached || !cached.updatedAtMs || (Date.now() - cached.updatedAtMs) > PAT_ACCOUNT_TTL_MS;
                if (opts.forceAccount || (opts.resolveAccount !== false && (stale || !cached.login))) {
                    try {
                        const uRes = await fetch('https://api.github.com/user?t=' + Date.now(), {
                            headers,
                            cache: 'no-store'
                        });
                        if (uRes && uRes.ok) {
                            const u = await uRes.json();
                            if (u && u.login) {
                                this._saveAccountEntry(patEntry.tag, {
                                    login: String(u.login),
                                    id: Number(u.id || 0),
                                    type: String(u.type || 'User'),
                                    status: 200
                                });
                            }
                        } else if (uRes) {
                            this._saveAccountEntry(patEntry.tag, {
                                login: (cached && cached.login) || '',
                                status: Number(uRes.status || 0)
                            });
                        }
                    } catch (_) {}
                }
            }
        }

        async checkAllPatQuotas() {
            if (this._isCheckingAll) return;
            this._isCheckingAll = true;
            this._checkError = '';
            this.render();
            try {
                if (window.MT5API && typeof window.MT5API._resolveAllGitHubPats === 'function') {
                    const resolved = await window.MT5API._resolveAllGitHubPats();
                    this._extraResolvedPats = Array.isArray(resolved) ? resolved : [];
                }
                const pats = this._discoverConfiguredPats();
                for (const p of pats) {
                    await this.checkPatRateLimit(p, { forceAccount: true });
                }
                // Also query unauthenticated core quota (0 quota cost)
                await this.checkPatRateLimit({ raw: '', tag: 'none' });
            } finally {
                this._isCheckingAll = false;
                if (this.isOpen()) this.render();
            }
        }

        render() {
            if (!this.modal) return;
            const tracker = window.TVGitHubQuotaTracker;
            const stats = tracker && typeof tracker.getStats === 'function' ? tracker.getStats() : null;
            const detailed = tracker && typeof tracker.getDetailed === 'function' ? tracker.getDetailed() : { events: [], byPat: {}, savedDup: 0 };
            const events = Array.isArray(detailed.events) ? detailed.events : [];
            const now = Date.now();
            const cutoff1h = now - 3600 * 1000;
            const events1h = events.filter((e) => e && e.ts >= cutoff1h);

            const configuredPats = this._discoverConfiguredPats();
            const configuredByTag = new Map();
            configuredPats.forEach((p) => configuredByTag.set(p.tag, p));

            // Collect every PAT tag observed in config, byPat, or events
            const allPatTags = new Set(configuredPats.map((p) => p.tag));
            Object.keys(detailed.byPat || {}).forEach((t) => { if (t) allPatTags.add(t); });
            events1h.forEach((e) => { if (e && e.pat) allPatTags.add(e.pat); });
            allPatTags.add('none');

            const acctMap = this._loadAccountMap();
            const patRows = Array.from(allPatTags).map((tag) => {
                const cfg = configuredByTag.get(tag) || null;
                const quota = (detailed.byPat && detailed.byPat[tag]) || null;
                const acctInfo = tag !== 'none' ? (acctMap[tag] || null) : null;
                let calls1h = 0;
                let dups1h = 0;
                let errs1h = 0;
                let lastUsedTs = 0;
                for (const e of events1h) {
                    if ((e.pat || 'none') !== tag) continue;
                    calls1h++;
                    if (e.dup) dups1h++;
                    if (Number(e.st) >= 400 || Number(e.st) === 0) errs1h++;
                    if (e.ts > lastUsedTs) lastUsedTs = e.ts;
                }
                return {
                    tag,
                    isAnon: tag === 'none',
                    cfg,
                    quota,
                    acctInfo,
                    login: acctInfo && acctInfo.login ? String(acctInfo.login) : '',
                    calls1h,
                    dups1h,
                    errs1h,
                    lastUsedTs
                };
            }).filter((row) => row.isAnon || row.cfg || row.calls1h > 0 || row.quota);

            // Group PATs by owning GitHub account login to make shared 5,000/hr pools explicit
            const accountPools = new Map(); // login -> { login, patTags: [], quota }
            for (const row of patRows) {
                if (row.isAnon || !row.login) continue;
                let pool = accountPools.get(row.login);
                if (!pool) {
                    pool = { login: row.login, patTags: [], quota: null };
                    accountPools.set(row.login, pool);
                }
                pool.patTags.push(row.tag);
                if (row.quota && row.quota.limit > 0) {
                    if (!pool.quota || (row.quota.updatedAtMs || 0) >= (pool.quota.updatedAtMs || 0)) {
                        pool.quota = row.quota;
                    }
                }
            }

            patRows.sort((a, b) => {
                if (a.isAnon !== b.isAnon) return a.isAnon ? 1 : -1;
                if (Boolean(a.cfg) !== Boolean(b.cfg)) return a.cfg ? -1 : 1;
                return b.calls1h - a.calls1h;
            });

            // Filter events1h for Breakdown & Log
            const qSearch = this.searchText.trim().toLowerCase();
            const filteredEvents = events1h.filter((e) => {
                const patTag = e.pat || 'none';
                if (this.selectedPatFilter && patTag !== this.selectedPatFilter) return false;
                if (this.filterTag === 'dup' && !e.dup) return false;
                else if (this.filterTag === 'err' && !(Number(e.st) >= 400 || Number(e.st) === 0)) return false;
                else if (this.filterTag === 'nopat' && e.auth) return false;
                else if (['status', 'scripts', 'gist', 'engine', 'quota', 'other'].includes(this.filterTag) && (e.src || 'other') !== this.filterTag) return false;
                if (qSearch) {
                    const hay = `${e.src} ${e.m} ${e.path} ${patTag} ${e.st}`.toLowerCase();
                    if (!hay.includes(qSearch)) return false;
                }
                return true;
            });

            // Grouped endpoint summary ("Why this many calls?")
            const groupMap = new Map();
            for (const e of filteredEvents) {
                const patTag = e.pat || 'none';
                const key = `${e.src || 'other'}|${e.m || 'GET'}|${e.path || ''}|${patTag}`;
                let g = groupMap.get(key);
                if (!g) {
                    g = {
                        src: e.src || 'other',
                        m: e.m || 'GET',
                        path: e.path || '/',
                        pat: patTag,
                        auth: Boolean(e.auth),
                        count: 0,
                        dups: 0,
                        errs: 0,
                        lastTs: 0,
                        lastSt: e.st
                    };
                    groupMap.set(key, g);
                }
                g.count++;
                if (e.dup) g.dups++;
                if (Number(e.st) >= 400 || Number(e.st) === 0) g.errs++;
                if (e.ts >= g.lastTs) {
                    g.lastTs = e.ts;
                    g.lastSt = e.st;
                }
            }
            const groupedRows = Array.from(groupMap.values()).sort((a, b) => b.count - a.count || b.lastTs - a.lastTs);
            const newestFirstLog = filteredEvents.slice(-250).reverse();

            const s = stats || { calls1m: 0, calls1h: events1h.length, dup1h: 0, savedDup: detailed.savedDup || 0, err403: 0, bySrc: {} };
            const bySrc = s.bySrc || {};

            const srcBadge = (src) => {
                const map = {
                    status: ['var(--gh-acc)', 'rgba(37,99,235,0.12)'],
                    gist: ['var(--gh-ok)', 'rgba(5,150,105,0.12)'],
                    scripts: ['#8b5cf6', 'rgba(139,92,246,0.12)'],
                    engine: ['#0ea5e9', 'rgba(14,165,233,0.12)'],
                    quota: ['var(--gh-mut)', 'rgba(148,163,184,0.14)'],
                    other: ['var(--gh-warn)', 'rgba(217,119,6,0.12)']
                };
                const [fg, bg] = map[src] || map.other;
                return `<span class="gh-badge" style="color:${fg};background:${bg};border-color:${fg}33;">${escapeHtml(src)}</span>`;
            };

            const poolSummaryHtml = (() => {
                const pools = Array.from(accountPools.values());
                if (!pools.length) return '';
                const cards = pools.map((pool) => {
                    const sharedCount = pool.patTags.length;
                    const q = pool.quota;
                    const remStr = (q && q.limit > 0)
                        ? `${q.remaining.toLocaleString()} / ${q.limit.toLocaleString()} left (${formatResetCountdown(q.resetAtMs) || 'reset soon'})`
                        : 'click Check All PAT Quotas';
                    const col = (q && q.limit > 0 && q.remaining < 200) ? 'var(--gh-bad)' : 'var(--gh-ok)';
                    return `
                        <div style="padding:6px 9px;border:1px solid var(--gh-bdr);border-radius:6px;background:var(--gh-bg-sub);display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;font-size:11px;">
                            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                                <span class="gh-badge" style="color:var(--gh-acc);background:rgba(37,99,235,0.12);">@${escapeHtml(pool.login)}</span>
                                <span style="font-weight:600;color:${col};">${escapeHtml(remStr)}</span>
                                ${sharedCount > 1
                                    ? `<span class="gh-badge" style="color:var(--gh-warn);background:rgba(217,119,6,0.12);" title="All PATs on the same GitHub account share one 5,000/hr quota pool">Shares 1 pool across ${sharedCount} PATs: ${pool.patTags.map((t) => escapeHtml(t)).join(', ')}</span>`
                                    : `<span style="color:var(--gh-mut);">${escapeHtml(pool.patTags[0])}</span>`}
                            </div>
                        </div>
                    `;
                }).join('');
                const anyShared = pools.some((p) => p.patTags.length > 1);
                return `
                    <div style="margin-bottom:10px;display:flex;flex-direction:column;gap:5px;">
                        ${cards}
                        ${anyShared ? `<div style="font-size:10.5px;color:var(--gh-mut);">Note: GitHub enforces the 5,000/hr limit per <b>account</b>, not per PAT — PATs owned by the same user draw from the same 5,000/hr bucket.</div>` : ''}
                    </div>
                `;
            })();

            const patTableRows = patRows.map((row) => {
                const q = row.quota;
                let remHtml = '<span style="color:var(--gh-mut);">Not polled yet</span>';
                if (q && q.limit > 0) {
                    const pct = Math.max(0, Math.min(100, Math.round((q.remaining / q.limit) * 100)));
                    const barCol = pct < 15 ? 'var(--gh-bad)' : (pct < 40 ? 'var(--gh-warn)' : 'var(--gh-ok)');
                    const resetTxt = formatResetCountdown(q.resetAtMs);
                    const shortReset = resetTxt ? resetTxt.replace(/^resets in\s+/i, '') : '';
                    remHtml = `
                        <div class="gh-nw" style="display:flex;align-items:center;gap:5px;" title="${escapeHtml(`${q.used} used${resetTxt ? ' · ' + resetTxt : ''}`)}">
                            <b style="color:${barCol};">${q.remaining.toLocaleString()}/${q.limit.toLocaleString()}</b>
                            <span style="color:var(--gh-mut);font-size:10px;">(${q.used}u${shortReset ? ' · ' + escapeHtml(shortReset) : ''})</span>
                        </div>
                        <div style="height:3.5px;border-radius:999px;background:var(--gh-bdr);margin-top:3px;overflow:hidden;min-width:110px;max-width:160px;">
                            <div style="height:100%;width:${pct}%;background:${barCol};"></div>
                        </div>
                    `;
                }
                const labelText = row.isAnon
                    ? 'Unauthenticated (60/hr IP limit)'
                    : (row.cfg ? row.cfg.sources.join(' · ') : 'Historical / Unlisted PAT');
                const pool = row.login ? accountPools.get(row.login) : null;
                const sharedSiblings = pool && pool.patTags.length > 1;
                let acctCellHtml = '<span style="color:var(--gh-mut);">—</span>';
                if (row.isAnon) {
                    acctCellHtml = '<span class="gh-badge" style="color:var(--gh-warn);background:rgba(217,119,6,0.12);">IP 60/h</span>';
                } else if (row.login) {
                    acctCellHtml = `<span class="gh-badge" style="color:var(--gh-acc);background:rgba(37,99,235,0.12);" title="${sharedSiblings ? 'Shares 5,000/hr quota pool with sibling PAT(s) on this account' : 'GitHub account owner'}">@${escapeHtml(row.login)}</span>`;
                } else if (row.acctInfo && row.acctInfo.status && row.acctInfo.status !== 200) {
                    acctCellHtml = `<span style="color:var(--gh-mut);font-size:10.5px;" title="/user returned HTTP ${row.acctInfo.status}">HTTP ${row.acctInfo.status}</span>`;
                } else if (this._checkingSinglePat === row.tag || this._isCheckingAll) {
                    acctCellHtml = '<span style="color:var(--gh-mut);font-size:10.5px;">Checking…</span>';
                }
                const isSelectedPat = this.selectedPatFilter === row.tag;
                return `
                    <tr data-pat-row="${escapeHtml(row.tag)}" style="${isSelectedPat ? 'background:rgba(37,99,235,0.10);' : ''}">
                        <td class="gh-nw">
                            <button type="button" class="gh-btn gh-pat-filter-btn" data-pat="${escapeHtml(row.tag)}" title="Filter calls for this PAT" style="padding:2px 6px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;${isSelectedPat ? 'border-color:var(--gh-acc);color:var(--gh-acc);' : ''}">
                                ${row.isAnon ? 'No PAT' : escapeHtml(row.tag)}
                            </button>
                        </td>
                        <td class="gh-nw">${acctCellHtml}</td>
                        <td>
                            <div style="max-width:155px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(labelText)}">${escapeHtml(labelText)}</div>
                        </td>
                        <td class="gh-nw"><b>${row.calls1h}</b>${row.dups1h > 0 ? ` <span style="color:var(--gh-warn);font-size:10.5px;" title="${row.dups1h} rapid repeats (<20s)">(${row.dups1h}d)</span>` : ''}</td>
                        <td class="gh-nw">${row.errs1h > 0 ? `<b style="color:var(--gh-bad);">${row.errs1h}</b>` : '<span style="color:var(--gh-mut);">0</span>'}</td>
                        <td class="gh-nw">${remHtml}</td>
                        <td class="gh-nw" style="text-align:right;">
                            ${row.cfg || row.isAnon ? `<button type="button" class="gh-btn gh-check-one-btn" style="padding:3px 8px;" data-pat="${escapeHtml(row.tag)}" ${this._checkingSinglePat === row.tag || this._isCheckingAll ? 'disabled' : ''}>${this._checkingSinglePat === row.tag ? 'Checking…' : 'Check'}</button>` : '<span style="color:var(--gh-mut);font-size:10.5px;">Locked</span>'}
                        </td>
                    </tr>
                `;
            }).join('');

            const filterButtons = [
                ['all', `All (${events1h.length})`],
                ['status', `status (${bySrc.status || 0})`],
                ['gist', `gist (${bySrc.gist || 0})`],
                ['scripts', `scripts (${bySrc.scripts || 0})`],
                ['engine', `engine (${bySrc.engine || 0})`],
                ['quota', `quota (${bySrc.quota || 0})`],
                ['other', `other (${bySrc.other || 0})`],
                ['dup', `Duplicates (${s.dup1h || 0})`],
                ['err', `Errors/403 (${s.err403 || 0})`],
                ['nopat', 'No PAT']
            ].map(([id, label]) => `
                <button type="button" class="gh-chip ${this.filterTag === id ? 'active' : ''}" data-filter="${id}">${escapeHtml(label)}</button>
            `).join('');

            let breakdownTableHtml = '';
            if (this.viewMode === 'grouped') {
                const body = groupedRows.length ? groupedRows.map((g) => `
                    <tr>
                        <td class="gh-nw">${srcBadge(g.src)}</td>
                        <td class="gh-mono gh-nw" style="font-weight:700;">${escapeHtml(g.m)}</td>
                        <td class="gh-mono" style="word-break:break-word;max-width:360px;">${escapeHtml(g.path)}</td>
                        <td class="gh-mono gh-nw">${g.pat === 'none' ? '<span style="color:var(--gh-bad);font-weight:600;">No PAT</span>' : escapeHtml(g.pat)}</td>
                        <td class="gh-nw"><b>${g.count}</b></td>
                        <td class="gh-nw">${g.dups > 0 ? `<span style="color:var(--gh-warn);font-weight:700;">${g.dups}</span>` : '<span style="color:var(--gh-mut);">0</span>'}</td>
                        <td class="gh-nw">${g.errs > 0 ? `<b style="color:var(--gh-bad);">${g.errs}</b>` : `<span style="color:${Number(g.lastSt) === 200 || Number(g.lastSt) === 304 ? 'var(--gh-ok)' : 'var(--gh-mut)'};">${g.lastSt || '—'}</span>`}</td>
                        <td class="gh-nw" style="color:var(--gh-mut);">${formatRelAgo(g.lastTs)}</td>
                    </tr>
                `).join('') : `<tr><td colspan="8" style="text-align:center;color:var(--gh-mut);padding:18px;">No matching API calls in the last hour.</td></tr>`;

                breakdownTableHtml = `
                    <table>
                        <thead>
                            <tr>
                                <th>Source</th>
                                <th>Method</th>
                                <th>Endpoint Path</th>
                                <th>PAT Used</th>
                                <th>Calls</th>
                                <th title="Repeated identical requests within 20s">Dup (&lt;20s)</th>
                                <th>Err / Last</th>
                                <th>Last Seen</th>
                            </tr>
                        </thead>
                        <tbody>${body}</tbody>
                    </table>
                `;
            } else {
                const body = newestFirstLog.length ? newestFirstLog.map((e) => {
                    const stNum = Number(e.st);
                    const stColor = stNum >= 400 || stNum === 0 ? 'var(--gh-bad)' : (stNum === 304 || stNum === 200 ? 'var(--gh-ok)' : 'var(--gh-fg)');
                    return `
                        <tr>
                            <td class="gh-mono" style="color:var(--gh-mut);white-space:nowrap;">${formatClockTime(e.ts)}</td>
                            <td>${srcBadge(e.src || 'other')}</td>
                            <td class="gh-mono">${escapeHtml(e.m || 'GET')}</td>
                            <td class="gh-mono" style="word-break:break-all;">${escapeHtml(e.path || '/')}</td>
                            <td class="gh-mono">${!e.pat || e.pat === 'none' ? '<span style="color:var(--gh-bad);font-weight:600;">No PAT</span>' : escapeHtml(e.pat)}</td>
                            <td><b style="color:${stColor};">${e.st || 'ERR'}</b></td>
                            <td>${e.dup ? '<span class="gh-badge" style="color:var(--gh-warn);background:rgba(217,119,6,0.14);border-color:rgba(217,119,6,0.3);">DUP</span>' : ''}</td>
                        </tr>
                    `;
                }).join('') : `<tr><td colspan="7" style="text-align:center;color:var(--gh-mut);padding:18px;">No matching API calls logged.</td></tr>`;

                breakdownTableHtml = `
                    <table>
                        <thead>
                            <tr>
                                <th>Time</th>
                                <th>Source</th>
                                <th>Method</th>
                                <th>Endpoint Path</th>
                                <th>PAT Used</th>
                                <th>Status</th>
                                <th>Flag</th>
                            </tr>
                        </thead>
                        <tbody>${body}</tbody>
                    </table>
                `;
            }

            this.modal.innerHTML = `
                <div style="display:flex;align-items:center;justify-content:space-between;padding:11px 14px;border-bottom:1px solid var(--gh-bdr);background:var(--gh-bg-sub);gap:10px;flex-wrap:wrap;">
                    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                        <span style="font-size:13.5px;font-weight:700;">GitHub API Calls &amp; PAT Quotas</span>
                        <span class="gh-badge" style="color:var(--gh-acc);background:rgba(37,99,235,0.12);">${s.calls1m}/1m · ${s.calls1h}/1h</span>
                        ${s.savedDup > 0 ? `<span class="gh-badge" style="color:var(--gh-ok);background:rgba(5,150,105,0.12);" title="Identical GET requests avoided via in-flight coalescing &amp; cross-tab cache">−${s.savedDup} saved by dedup</span>` : ''}
                        ${s.dup1h > 0 ? `<span class="gh-badge" style="color:var(--gh-warn);background:rgba(217,119,6,0.12);">${s.dup1h} rapid repeats</span>` : ''}
                        ${s.err403 > 0 ? `<span class="gh-badge" style="color:var(--gh-bad);background:rgba(220,38,38,0.12);">${s.err403} 403/rate errors</span>` : ''}
                    </div>
                    <div style="display:flex;align-items:center;gap:6px;">
                        <button type="button" id="tv-gh-check-all-btn" class="gh-btn gh-btn-pri" ${this._isCheckingAll ? 'disabled' : ''} title="Calls GET /rate_limit (uses 0 core API quota)">${this._isCheckingAll ? 'Checking All PATs…' : 'Check All PAT Quotas'}</button>
                        <button type="button" id="tv-gh-refresh-btn" class="gh-btn">Refresh</button>
                        <button type="button" id="tv-gh-reset-btn" class="gh-btn" style="color:var(--gh-bad);">Reset Logs</button>
                        <button type="button" id="tv-gh-close-btn" class="gh-btn" aria-label="Close">✕</button>
                    </div>
                </div>
                <div class="gh-scroll">
                    ${this._checkError ? `<div style="margin-bottom:10px;padding:7px 10px;border-radius:6px;background:rgba(220,38,38,0.12);color:var(--gh-bad);font-weight:600;">${escapeHtml(this._checkError)}</div>` : ''}
                    <div style="margin-bottom:14px;">
                        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;gap:8px;flex-wrap:wrap;">
                            <div style="font-weight:700;font-size:12px;">Configured &amp; Observed PATs (${configuredPats.length} configured${accountPools.size ? ` · ${accountPools.size} ${accountPools.size === 1 ? 'account' : 'accounts'}` : ''}${this.selectedPatFilter ? ` · Filtering: <span class="gh-mono">${escapeHtml(this.selectedPatFilter)}</span> <button type="button" id="tv-gh-clear-pat-filter" class="gh-chip" style="margin-left:4px;">Show All PATs</button>` : ''})</div>
                            <span style="color:var(--gh-mut);font-size:10.5px;">Tokens masked · /rate_limit = 0 quota · Click PAT to filter</span>
                        </div>
                        ${poolSummaryHtml}
                        <div style="border:1px solid var(--gh-bdr);border-radius:7px;overflow:auto;max-height:220px;">
                            <table>
                                <thead>
                                    <tr>
                                        <th>PAT</th>
                                        <th>Account</th>
                                        <th>Source</th>
                                        <th>Calls</th>
                                        <th>Err</th>
                                        <th>Quota Left</th>
                                        <th style="text-align:right;">Verify</th>
                                    </tr>
                                </thead>
                                <tbody>${patTableRows}</tbody>
                            </table>
                        </div>
                    </div>

                    <div>
                        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;gap:8px;flex-wrap:wrap;">
                            <div style="display:flex;align-items:center;gap:6px;">
                                <span style="font-weight:700;font-size:12px;">Why This Many Calls?</span>
                                <button type="button" id="tv-gh-view-grouped" class="gh-chip ${this.viewMode === 'grouped' ? 'active' : ''}">Grouped Endpoints (${groupedRows.length})</button>
                                <button type="button" id="tv-gh-view-log" class="gh-chip ${this.viewMode === 'log' ? 'active' : ''}">Call Log (${newestFirstLog.length})</button>
                            </div>
                            <input id="tv-gh-search-input" type="search" value="${escapeHtml(this.searchText)}" placeholder="Filter path, method, PAT, status…" style="padding:4px 8px;border-radius:5px;border:1px solid var(--gh-bdr);background:var(--gh-bg-sub);color:var(--gh-fg);font-size:11px;min-width:210px;">
                        </div>
                        <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;margin-bottom:8px;">
                            ${filterButtons}
                        </div>
                        <div style="border:1px solid var(--gh-bdr);border-radius:7px;overflow:auto;max-height:300px;">
                            ${breakdownTableHtml}
                        </div>
                    </div>
                </div>
                <div style="padding:8px 14px;border-top:1px solid var(--gh-bdr);background:var(--gh-bg-sub);color:var(--gh-mut);font-size:10.5px;display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;">
                    <span>Dedup active: in-flight identical GET coalescing + 45s cross-tab deploy/commit cache + 90s focus cooldown + 30s active-build poll.</span>
                    <span>Tracking active from t=0ms across all PATs</span>
                </div>
            `;

            // Bind header & view buttons
            const closeBtn = document.getElementById('tv-gh-close-btn');
            if (closeBtn) closeBtn.onclick = () => this.close();
            const refreshBtn = document.getElementById('tv-gh-refresh-btn');
            if (refreshBtn) refreshBtn.onclick = () => this.render();
            const checkAllBtn = document.getElementById('tv-gh-check-all-btn');
            if (checkAllBtn) checkAllBtn.onclick = () => this.checkAllPatQuotas();
            const resetBtn = document.getElementById('tv-gh-reset-btn');
            if (resetBtn) {
                resetBtn.onclick = () => {
                    if (window.TVGitHubQuotaTracker && typeof window.TVGitHubQuotaTracker.clear === 'function') {
                        window.TVGitHubQuotaTracker.clear();
                    }
                    this.render();
                };
            }
            const clearPatBtn = document.getElementById('tv-gh-clear-pat-filter');
            if (clearPatBtn) {
                clearPatBtn.onclick = () => {
                    this.selectedPatFilter = '';
                    this.render();
                };
            }
            const viewGroupedBtn = document.getElementById('tv-gh-view-grouped');
            if (viewGroupedBtn) viewGroupedBtn.onclick = () => { this.viewMode = 'grouped'; this.render(); };
            const viewLogBtn = document.getElementById('tv-gh-view-log');
            if (viewLogBtn) viewLogBtn.onclick = () => { this.viewMode = 'log'; this.render(); };

            const searchInp = document.getElementById('tv-gh-search-input');
            if (searchInp) {
                searchInp.oninput = (ev) => {
                    const pos = ev.target.selectionStart;
                    this.searchText = ev.target.value;
                    this.render();
                    const reFocus = document.getElementById('tv-gh-search-input');
                    if (reFocus) {
                        reFocus.focus();
                        try { reFocus.setSelectionRange(pos, pos); } catch (_) {}
                    }
                };
            }

            this.modal.querySelectorAll('[data-filter]').forEach((btn) => {
                btn.onclick = () => {
                    this.filterTag = btn.getAttribute('data-filter') || 'all';
                    this.render();
                };
            });

            this.modal.querySelectorAll('.gh-pat-filter-btn').forEach((btn) => {
                btn.onclick = () => {
                    const p = btn.getAttribute('data-pat') || '';
                    this.selectedPatFilter = (this.selectedPatFilter === p) ? '' : p;
                    this.render();
                };
            });

            this.modal.querySelectorAll('.gh-check-one-btn').forEach((btn) => {
                btn.onclick = async () => {
                    const tag = btn.getAttribute('data-pat') || '';
                    const entry = tag === 'none'
                        ? { raw: '', tag: 'none' }
                        : configuredPats.find((x) => x.tag === tag);
                    if (!entry) return;
                    this._checkingSinglePat = tag;
                    this._checkError = '';
                    this.render();
                    try {
                        await this.checkPatRateLimit(entry, { forceAccount: true });
                    } finally {
                        this._checkingSinglePat = '';
                        if (this.isOpen()) this.render();
                    }
                };
            });
        }
    }

    window.TVGitHubApiInspector = new GitHubApiInspector();
})(window);
