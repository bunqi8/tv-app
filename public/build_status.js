/**
 * Live Commit & Deployment Status Monitor UI
 * Compares the commit currently loaded in this browser tab (./build_info.json at boot),
 * live deployed ./build_info.json on GitHub Pages, upstream GitHub origin/main + Actions workflow state,
 * and the active MT5 Bridge commit metadata from authenticated bridge WS/REST responses.
 */
(function () {
    'use strict';

    const DEFAULT_REPO = 'bunqi8/tv-app';
    const BRANCH = 'main';
    const WORKFLOW_FILE = 'deploy.yml';
    const GH_USAGE_KEY = 'tv_gh_api_usage_v1';

    function getRepoSlug(monitor) {
        if (typeof window !== 'undefined' && window.TV_APP_REPO) return String(window.TV_APP_REPO);
        const m = monitor || (typeof window !== 'undefined' && window.TVBuildStatus);
        if (m && m.loadedBuild && m.loadedBuild.repo) return String(m.loadedBuild.repo);
        if (m && m.liveDeployedBuild && m.liveDeployedBuild.repo) return String(m.liveDeployedBuild.repo);
        return DEFAULT_REPO;
    }

    function getActiveBranchName(monitor) {
        const m = monitor || (typeof window !== 'undefined' && window.TVBuildStatus);
        if (m && m.liveDeployedBuild && m.liveDeployedBuild.branch) return String(m.liveDeployedBuild.branch);
        if (m && m.loadedBuild && m.loadedBuild.branch) return String(m.loadedBuild.branch);
        if (typeof window !== 'undefined' && window.TV_APP_PREVIEW) {
            return String(window.TV_APP_PREVIEW).replace(/^feat-/, 'feat/');
        }
        return BRANCH;
    }

    function installGitHubQuotaTracker() {
        if (typeof window === 'undefined' || typeof window.fetch !== 'function') return;
        if (window.TVGitHubQuotaTracker && window.TVGitHubQuotaTracker._installed) return;

        const classifyUrl = (urlStr) => {
            const u = String(urlStr || '').toLowerCase();
            if (u.includes('/gists')) return 'gist';
            if (u.includes('tradingview-indicators') || u.includes('/git/trees')) return 'scripts';
            if (u.includes('bunqi8.github.io') || u.includes('/actions/workflows')) return 'status';
            if (u.includes('broker-private')) return 'engine';
            return 'other';
        };

        const loadLog = () => {
            const now = Date.now();
            try {
                const raw = localStorage.getItem(GH_USAGE_KEY);
                const parsed = raw ? JSON.parse(raw) : {};
                const events = Array.isArray(parsed.events)
                    ? parsed.events.filter(e => e && (now - Number(e.ts || 0)) <= 3600 * 1000).slice(-300)
                    : [];
                return { events, latestHeader: parsed.latestHeader || null };
            } catch (_) {
                return { events: [], latestHeader: null };
            }
        };

        const recordEvent = (urlStr, hasAuth, res) => {
            const now = Date.now();
            const state = loadLog();
            const source = classifyUrl(urlStr);
            const status = res ? Number(res.status || 0) : 0;
            let headerSnap = state.latestHeader;
            try {
                if (res && res.headers) {
                    const rem = res.headers.get('X-RateLimit-Remaining');
                    const lim = res.headers.get('X-RateLimit-Limit');
                    const used = res.headers.get('X-RateLimit-Used');
                    const rst = res.headers.get('X-RateLimit-Reset');
                    if (rem !== null || lim !== null) {
                        headerSnap = {
                            remaining: rem !== null ? Number(rem) : null,
                            limit: lim !== null ? Number(lim) : null,
                            used: used !== null ? Number(used) : null,
                            resetAtMs: rst ? Number(rst) * 1000 : null,
                            auth: Boolean(hasAuth),
                            updatedAtMs: now
                        };
                    }
                }
            } catch (_) {}

            state.events.push({ ts: now, src: source, auth: Boolean(hasAuth), st: status });
            state.events = state.events.filter(e => (now - Number(e.ts || 0)) <= 3600 * 1000).slice(-300);
            try {
                localStorage.setItem(GH_USAGE_KEY, JSON.stringify({ events: state.events, latestHeader: headerSnap }));
                window.dispatchEvent(new CustomEvent('tv_gh_usage_updated'));
            } catch (_) {}
        };

        const origFetch = window.fetch.bind(window);
        window.fetch = function (input, init) {
            const urlStr = typeof input === 'string' ? input : (input && input.url ? input.url : '');
            if (!urlStr || !String(urlStr).includes('api.github.com')) {
                return origFetch(input, init);
            }
            let hasAuth = false;
            try {
                const hdrs = (init && init.headers) || (input && input.headers);
                if (hdrs) {
                    if (typeof hdrs.get === 'function') hasAuth = Boolean(hdrs.get('Authorization'));
                    else hasAuth = Boolean(hdrs.Authorization || hdrs.authorization);
                }
            } catch (_) {}

            return origFetch(input, init).then(
                (res) => {
                    recordEvent(urlStr, hasAuth, res);
                    return res;
                },
                (err) => {
                    recordEvent(urlStr, hasAuth, null);
                    throw err;
                }
            );
        };

        window.TVGitHubQuotaTracker = {
            _installed: true,
            clear() {
                try {
                    localStorage.removeItem(GH_USAGE_KEY);
                    window.dispatchEvent(new CustomEvent('tv_gh_usage_updated'));
                } catch (_) {}
            },
            getStats() {
                const now = Date.now();
                const { events, latestHeader } = loadLog();
                let calls1m = 0;
                let calls5m = 0;
                let calls15m = 0;
                let auth1h = 0;
                let unauth1h = 0;
                let err403 = 0;
                const bySrc = { status: 0, scripts: 0, gist: 0, engine: 0, other: 0 };

                events.forEach(e => {
                    const age = now - Number(e.ts || 0);
                    if (age <= 60 * 1000) calls1m++;
                    if (age <= 5 * 60 * 1000) calls5m++;
                    if (age <= 15 * 60 * 1000) calls15m++;
                    if (e.auth) auth1h++;
                    else unauth1h++;
                    if (Number(e.st) === 403) err403++;
                    bySrc[e.src || 'other'] = (bySrc[e.src || 'other'] || 0) + 1;
                });

                const oldestTs = events.length > 0 ? Number(events[0].ts || now) : now;
                const spanMin = Math.max(1, (now - oldestTs) / 60000);
                const ratePerMin = events.length / spanMin;
                const activeHeader = (latestHeader && latestHeader.resetAtMs && latestHeader.resetAtMs < now - 120000)
                    ? null
                    : latestHeader;

                return {
                    calls1h: events.length,
                    calls15m,
                    calls5m,
                    calls1m,
                    ratePerMin: Number(ratePerMin.toFixed(2)),
                    estPerHour: Math.round(ratePerMin * 60),
                    auth1h,
                    unauth1h,
                    err403,
                    bySrc,
                    header: activeHeader
                };
            }
        };
    }

    installGitHubQuotaTracker();

    function escapeHtml(str) {
        return String(str || '').replace(/[&<>"']/g, (ch) => ({
            '&': '&amp;',
            '<': '&lt;',
            '>': '&gt;',
            '"': '&quot;',
            "'": '&#39;'
        }[ch]));
    }

    function formatAge(isoStr) {
        if (!isoStr) return '—';
        const ms = Date.parse(isoStr);
        if (!Number.isFinite(ms)) return '—';
        const diffSec = Math.max(0, Math.round((Date.now() - ms) / 1000));
        if (diffSec < 60) return `${diffSec}s ago`;
        if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
        if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
        return `${Math.floor(diffSec / 86400)}d ago`;
    }

    function formatLocalTime(isoStr) {
        if (!isoStr) return 'Unknown';
        const d = new Date(isoStr);
        if (isNaN(d.getTime())) return String(isoStr);
        try {
            return d.toLocaleString(undefined, {
                month: 'short',
                day: '2-digit',
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit',
                hour12: false
            });
        } catch (_) {
            return d.toISOString();
        }
    }

    class CommitStatusMonitor {
        constructor() {
            this.loadedBuild = null;
            this.liveDeployedBuild = null;
            this.remoteCommit = null;
            this.latestWorkflowRun = null;
            this.bridgeBuild = (window.MT5API && window.MT5API.bridgeBuildInfo) ? window.MT5API.bridgeBuildInfo : null;
            this.lastCheckedAt = 0;
            this.lastRemoteCheckedAt = 0;
            this.rateLimitedUntil = (() => {
                try { return Number(localStorage.getItem('tv_gh_build_status_rl_until') || 0) || 0; } catch (_) { return 0; }
            })();
            this.refreshConfig = this._loadRefreshConfig();
            this.unfocusedSince = (typeof document !== 'undefined' && (document.hidden || (typeof document.hasFocus === 'function' && !document.hasFocus()))) ? Date.now() : 0;
            this.isChecking = false;
            this.isPopoverOpen = false;
            this.isChangelogExpanded = false;
            this.tvReleaseInfo = null;
            this._tvReleaseFetching = false;
            this.isHovered = false;
            this.isPinned = (() => {
                try { return localStorage.getItem('tv_commit_pill_pinned') === '1'; } catch (_) { return false; }
            })();
            this._collapseTimer = null;
            this._fastPollTimer = null;
            this._autoReloadTimer = null;
            this._autoReloadTargetSha = '';
            this._autoReloadRemainingSec = 0;
            this._autoReloadCancelledSha = '';
            this._dismissedAlertKey = '';
            this.pill = null;
            this.popover = null;
            this.alertBanner = null;
            this._mounted = false;
            this._posTimer = null;
        }

        _loadRefreshConfig() {
            const defaults = {
                focusedSec: 90,
                backgroundSec: 0,
                wakeThresholdSec: 20,
                autoReload: true
            };
            try {
                const raw = localStorage.getItem('tv_commit_refresh_settings_v1');
                if (!raw) return defaults;
                const parsed = JSON.parse(raw);
                return {
                    focusedSec: parsed.focusedSec !== undefined ? Number(parsed.focusedSec) : defaults.focusedSec,
                    backgroundSec: parsed.backgroundSec !== undefined ? Number(parsed.backgroundSec) : defaults.backgroundSec,
                    wakeThresholdSec: parsed.wakeThresholdSec !== undefined ? Number(parsed.wakeThresholdSec) : defaults.wakeThresholdSec,
                    autoReload: parsed.autoReload !== undefined ? Boolean(parsed.autoReload) : defaults.autoReload
                };
            } catch (_) {
                return defaults;
            }
        }

        _saveRefreshConfig(partial) {
            this.refreshConfig = { ...this._loadRefreshConfig(), ...partial };
            if (partial && partial.autoReload === true) {
                this._autoReloadCancelledSha = '';
            } else if (partial && partial.autoReload === false) {
                this._cancelAutoReloadTimer();
            }
            try {
                localStorage.setItem('tv_commit_refresh_settings_v1', JSON.stringify(this.refreshConfig));
            } catch (_) {}
            this.render();
        }

        _cancelAutoReloadTimer() {
            if (this._autoReloadTimer) {
                clearInterval(this._autoReloadTimer);
                this._autoReloadTimer = null;
            }
            this._autoReloadTargetSha = '';
            this._autoReloadRemainingSec = 0;
        }

        _triggerReloadNow(targetSha) {
            this._cancelAutoReloadTimer();
            try {
                const verTok = String(
                    targetSha ||
                    (this.liveDeployedBuild && (this.liveDeployedBuild.short_sha || this.liveDeployedBuild.sha)) ||
                    (this.remoteCommit && (this.remoteCommit.short_sha || this.remoteCommit.sha)) ||
                    Date.now()
                ).slice(0, 12);
                localStorage.setItem('tv_app_ver', verTok);
                sessionStorage.setItem('tv_commit_last_autoreload_sha', String(targetSha || ''));
                sessionStorage.setItem('tv_commit_last_autoreload_ts', String(Date.now()));
            } catch (_) {}
            window.location.reload();
        }

        _maybeScheduleAutoReload(st, live) {
            const autoOn = this.refreshConfig && this.refreshConfig.autoReload !== false;
            const liveSha = (live && live.sha) ? String(live.sha) : '';
            if (!autoOn || !st || st.kind !== 'reload_needed' || !liveSha) {
                if (this._autoReloadTimer) this._cancelAutoReloadTimer();
                return;
            }
            if (this._autoReloadCancelledSha && this._autoReloadCancelledSha === liveSha) {
                return;
            }
            try {
                const lastSha = sessionStorage.getItem('tv_commit_last_autoreload_sha') || '';
                const lastTs = Number(sessionStorage.getItem('tv_commit_last_autoreload_ts') || 0);
                if (lastSha === liveSha && Number.isFinite(lastTs) && (Date.now() - lastTs) < 30000) {
                    return;
                }
            } catch (_) {}

            if (this._autoReloadTimer && this._autoReloadTargetSha === liveSha) {
                return;
            }
            this._cancelAutoReloadTimer();
            this._autoReloadTargetSha = liveSha;
            this._autoReloadRemainingSec = 3;
            this._autoReloadTimer = setInterval(() => {
                const curSt = this.computeFrontendState();
                const curLive = (this.liveDeployedBuild && this.liveDeployedBuild.sha) ? String(this.liveDeployedBuild.sha) : '';
                if (!this.refreshConfig || this.refreshConfig.autoReload === false || !curSt || curSt.kind !== 'reload_needed' || curLive !== liveSha) {
                    this._cancelAutoReloadTimer();
                    this.render();
                    return;
                }
                this._autoReloadRemainingSec -= 1;
                if (this._autoReloadRemainingSec <= 0) {
                    this._triggerReloadNow(liveSha);
                    return;
                }
                this.render();
            }, 1000);
        }

        _isWindowFocusedAndVisible() {
            if (typeof document === 'undefined') return true;
            if (document.hidden || document.visibilityState === 'hidden') return false;
            const ae = document.activeElement;
            if (ae && ae.tagName === 'IFRAME') return true;
            if (typeof document.hasFocus === 'function' && !document.hasFocus()) return false;
            return true;
        }

        init() {
            const boot = () => {
                this.mount();
                this.refresh({ checkRemote: true, force: true });
            };
            if (document.readyState === 'loading') {
                document.addEventListener('DOMContentLoaded', boot);
            } else {
                boot();
            }

            window.addEventListener('mt5_bridge_build_update', (e) => {
                if (e && e.detail) {
                    this.bridgeBuild = e.detail;
                    this.render();
                }
            });
            window.addEventListener('tv_gh_usage_updated', () => {
                if (this.isPopoverOpen) this.renderPopover(this.computeFrontendState());
            });

            const markUnfocused = () => {
                if (!this._isWindowFocusedAndVisible() && !this.unfocusedSince) {
                    this.unfocusedSince = Date.now();
                }
                if (this._mounted && this.isPopoverOpen) this.render();
            };

            const onReturnFocus = () => {
                if (typeof document !== 'undefined' && document.hidden) return;
                const now = Date.now();
                const awayMs = this.unfocusedSince ? (now - this.unfocusedSince) : 0;
                this.unfocusedSince = 0;
                const wakeMs = Math.max(20000, Number(this.refreshConfig.wakeThresholdSec || 20) * 1000);
                const cooldownMs = 30000;
                const sinceLastCheck = now - (this.lastCheckedAt || 0);
                const sinceLastRemote = now - (this.lastRemoteCheckedAt || 0);
                // Only wake-refresh if genuinely unfocused for >= wakeMs AND past minimum 30s cooldown
                if (awayMs >= wakeMs && sinceLastCheck >= cooldownMs && Number(this.refreshConfig.focusedSec) !== 0) {
                    this.refresh({ checkRemote: sinceLastRemote >= cooldownMs, force: true });
                } else if (this._mounted && this.isPopoverOpen) {
                    this.render();
                }
            };

            document.addEventListener('visibilitychange', () => {
                if (document.hidden) markUnfocused();
                else onReturnFocus();
            });
            window.addEventListener('blur', () => {
                setTimeout(markUnfocused, 60);
            });
            window.addEventListener('focus', onReturnFocus);

            // Adaptive scheduler: uses Focused cadence when active & focused, slower Background cadence when unfocused/minimized
            setInterval(() => {
                const isFocused = this._isWindowFocusedAndVisible();
                const targetSec = isFocused
                    ? Number(this.refreshConfig.focusedSec)
                    : Number(this.refreshConfig.backgroundSec);
                if (!Number.isFinite(targetSec) || targetSec <= 0) return;

                const now = Date.now();
                const intervalMs = targetSec * 1000;
                const elapsedCheck = now - (this.lastCheckedAt || 0);
                if (elapsedCheck >= intervalMs) {
                    const needRemote = (now - (this.lastRemoteCheckedAt || 0)) >= intervalMs;
                    this.refresh({ checkRemote: needRemote });
                }
            }, 5000);

            this._fastPollTimer = setInterval(() => {
                if (!this._isWindowFocusedAndVisible()) return;
                if (Number(this.refreshConfig.focusedSec) <= 0) return;
                const st = this.computeFrontendState();
                if (st && (st.kind === 'deploying' || st.kind === 'pending_pages' || st.kind === 'deploying_newer' || st.kind === 'pending_newer')) {
                    this.refresh({ checkRemote: (Date.now() - this.lastRemoteCheckedAt) >= 15000 });
                }
            }, 15000);

            // Refresh relative age strings ("2m ago") every 20s cleanly
            setInterval(() => {
                if (this._mounted && !document.hidden) this.render();
            }, 20000);
        }

        mount() {
            if (this._mounted || document.getElementById('tv-commit-pill')) return;
            this._mounted = true;

            if (typeof document !== 'undefined' && document.head && !document.getElementById('tv-commit-anim-style')) {
                const styleTag = document.createElement('style');
                styleTag.id = 'tv-commit-anim-style';
                styleTag.textContent = `
                    @keyframes tvCommitPulseBlue {
                        0%, 100% { box-shadow: 0 0 0 0 rgba(59, 130, 246, 0.55); }
                        50% { box-shadow: 0 0 0 4px rgba(59, 130, 246, 0); }
                    }
                    @keyframes tvCommitPulseAmber {
                        0%, 100% { box-shadow: 0 0 0 0 rgba(245, 158, 11, 0.5); }
                        50% { box-shadow: 0 0 0 4px rgba(245, 158, 11, 0); }
                    }
                    #tv-commit-alert-banner {
                        display: none;
                        align-items: center;
                        justify-content: space-between;
                        gap: 8px;
                        padding: 4px 10px;
                        min-height: 28px;
                        width: 100%;
                        box-sizing: border-box;
                        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
                        font-size: 11.5px;
                        line-height: 1.25;
                        color: #ffffff;
                    }
                    #tv-commit-alert-banner .tv-cb-msg {
                        display: flex;
                        align-items: center;
                        gap: 6px;
                        min-width: 0;
                        flex: 1 1 auto;
                        overflow: hidden;
                    }
                    #tv-commit-alert-banner .tv-cb-text {
                        min-width: 0;
                        overflow: hidden;
                        text-overflow: ellipsis;
                        white-space: nowrap;
                        font-weight: 600;
                    }
                    #tv-commit-alert-banner .tv-cb-actions {
                        display: inline-flex;
                        align-items: center;
                        gap: 5px;
                        flex-shrink: 0;
                    }
                    @media (max-width: 720px) {
                        #tv-commit-alert-banner {
                            padding: 4px 8px;
                            gap: 6px;
                            font-size: 11px;
                        }
                        #tv-commit-alert-banner #tv-commit-banner-details {
                            display: none;
                        }
                    }
                `;
                document.head.appendChild(styleTag);
            }

            const pill = document.createElement('div');
            pill.id = 'tv-commit-pill';
            pill.style.cssText = 'position:relative;pointer-events:auto;background:#ffffff;border:1px solid #d1d4dc;border-radius:5px;height:22px;box-sizing:border-box;padding:0 6px;display:inline-flex;align-items:center;gap:4px;font-family:-apple-system,BlinkMacSystemFont,"Trebuchet MS",Roboto,sans-serif;font-size:11px;font-weight:600;color:#131722;cursor:pointer;user-select:none;flex-shrink:0;transition:background-color 0.15s ease,border-color 0.15s ease';
            pill.title = 'Commit & Deploy Status (Click for details)';
            pill.addEventListener('click', (e) => {
                e.stopPropagation();
                this.togglePopover();
            });
            let dock = document.getElementById('tv-bottom-status-dock');
            if (!dock) {
                dock = document.createElement('div');
                dock.id = 'tv-bottom-status-dock';
                dock.style.cssText = 'position:fixed;bottom:5px;left:50%;transform:translateX(-50%);z-index:99998;display:inline-flex;align-items:center;gap:6px;pointer-events:none;';
                document.body.appendChild(dock);
            }
            dock.insertBefore(pill, dock.firstChild);
            this.pill = pill;

            const pop = document.createElement('div');
            pop.id = 'tv-commit-popover';
            pop.style.cssText = [
                'position:fixed',
                'bottom:38px',
                'left:50%',
                'transform:translateX(-50%)',
                'width:400px',
                'max-width:calc(100vw - 16px)',
                'max-height:calc(100vh - 64px)',
                'box-sizing:border-box',
                'overflow-x:hidden',
                'overflow-y:auto',
                'z-index:100020',
                'background:#131722',
                'border:1px solid #2a2e39',
                'border-radius:10px',
                'padding:12px 14px',
                'box-shadow:0 16px 40px rgba(0,0,0,0.55)',
                'color:#d1d4dc',
                'font-family:-apple-system,BlinkMacSystemFont,"Trebuchet MS",Roboto,sans-serif',
                'font-size:12px',
                'display:none'
            ].join(';');
            pop.addEventListener('click', (e) => e.stopPropagation());
            document.body.appendChild(pop);
            this.popover = pop;

            const banner = document.createElement('div');
            banner.id = 'tv-commit-alert-banner';
            banner.style.cssText = 'position:fixed;bottom:0;left:0;right:0;z-index:100010;';
            document.body.appendChild(banner);
            this.alertBanner = banner;

            document.addEventListener('click', () => {
                if (this.isPopoverOpen) {
                    this.isPopoverOpen = false;
                    if (this.popover) this.popover.style.display = 'none';
                    this.render();
                }
            });

            window.addEventListener('tv_hud_resize', () => this.syncPosition());
            if (typeof ResizeObserver === 'function') {
                const hudEl = document.getElementById('tv-fr-hud-pill');
                if (hudEl) {
                    new ResizeObserver(() => this.syncPosition()).observe(hudEl);
                }
            }

            this.syncPosition();
            this._posTimer = setInterval(() => this.syncPosition(), 1000);
            this.render();
        }

        syncPosition() {
            // Centered cleanly in #tv-bottom-status-dock between left/right TradingView bottom buttons
        }

        togglePopover() {
            this.isPopoverOpen = !this.isPopoverOpen;
            if (!this.popover) return;
            if (this.isPopoverOpen) {
                if (typeof window.__tvCloseOtherFloatingPopups === 'function') {
                    window.__tvCloseOtherFloatingPopups('commit');
                }
                if (typeof window.__tvEnsureIframePopupOutsideClose === 'function') {
                    window.__tvEnsureIframePopupOutsideClose();
                }
            }
            this.popover.style.display = this.isPopoverOpen ? 'block' : 'none';
            this.render();
            if (this.isPopoverOpen) {
                this.syncPosition();
                this.refresh({ checkRemote: true, force: true });
            }
        }

        async refresh({ checkRemote = false, force = false } = {}) {
            if (this.isChecking && !force) return;
            this.isChecking = true;
            this.render();
            try {
                // 1. Always fetch live build_info.json with cache bypass
                const appBase = (typeof window !== 'undefined' && window.TV_APP_BASE) ? String(window.TV_APP_BASE) : '';
                const buildRes = await fetch(`${appBase}build_info.json?_=${Date.now()}`, { cache: 'no-store' }).catch(() => null);
                if (buildRes && buildRes.ok) {
                    const data = await buildRes.json().catch(() => null);
                    if (data && typeof data === 'object') {
                        if (!this.loadedBuild) {
                            this.loadedBuild = { ...data, loadedAt: new Date().toISOString() };
                            window.__TV_LOADED_BUILD__ = this.loadedBuild;
                        }
                        this.liveDeployedBuild = data;
                        try {
                            const liveVer = String(data.short_sha || data.sha || '').slice(0, 12);
                            if (liveVer) localStorage.setItem('tv_app_ver', liveVer);
                        } catch (_) {}
                    }
                }

                let resolvedGhTokens = null;
                // 2. Refresh upstream GitHub commit & workflow status using configured runtime PATs if not rate-limited
                if (checkRemote && Date.now() >= this.rateLimitedUntil) {
                    const tokens = await this._resolveGitHubTokens();
                    resolvedGhTokens = tokens;
                    if (tokens.length > 0 || force) {
                        this.lastRemoteCheckedAt = Date.now();
                        const { cRes, rRes } = await this._fetchGitHubStatusPair(tokens);
                        if ((cRes && cRes.ok) || (rRes && rRes.ok)) {
                            this.rateLimitedUntil = 0;
                            try { localStorage.removeItem('tv_gh_build_status_rl_until'); } catch (_) {}
                        }
                        if ((cRes && cRes.status === 403) || (rRes && rRes.status === 403)) {
                            const resetHeader = (cRes && cRes.headers && cRes.headers.get('X-RateLimit-Reset'))
                                || (rRes && rRes.headers && rRes.headers.get('X-RateLimit-Reset'));
                            const resetMs = resetHeader ? (Number(resetHeader) * 1000) : 0;
                            this.rateLimitedUntil = (resetMs > Date.now()) ? resetMs : (Date.now() + 15 * 60 * 1000);
                            try { localStorage.setItem('tv_gh_build_status_rl_until', String(this.rateLimitedUntil)); } catch (_) {}
                        }
                        if (cRes && cRes.ok) {
                            const cJson = await cRes.json().catch(() => null);
                            if (cJson && cJson.sha) {
                                const msgLines = String((cJson.commit && cJson.commit.message) || '').split('\n');
                                this.remoteCommit = {
                                    sha: cJson.sha,
                                    short_sha: cJson.sha.slice(0, 7),
                                    committed_at: (cJson.commit && (cJson.commit.committer?.date || cJson.commit.author?.date)) || '',
                                    author: (cJson.commit && cJson.commit.author?.name) || '',
                                    message: msgLines[0] || '',
                                    html_url: cJson.html_url || `https://github.com/${getRepoSlug(this)}/commit/${cJson.sha}`
                                };
                            }
                        }
                        if (rRes && rRes.ok) {
                            const rJson = await rRes.json().catch(() => null);
                            const run = rJson && Array.isArray(rJson.workflow_runs) ? rJson.workflow_runs[0] : null;
                            if (run) {
                                this.latestWorkflowRun = {
                                    id: run.id,
                                    run_number: run.run_number,
                                    status: run.status,
                                    conclusion: run.conclusion,
                                    head_sha: run.head_sha,
                                    short_sha: String(run.head_sha || '').slice(0, 7),
                                    created_at: run.created_at,
                                    updated_at: run.updated_at,
                                    html_url: run.html_url
                                };
                            }
                        }
                    }
                }

                // 3. Refresh authenticated MT5 Bridge Server commit info ONLY when proper bridge credentials exist
                if (window.MT5API && this.hasAuthenticatedBridgeConfig()) {
                    if (window.MT5API.bridgeBuildInfo) {
                        this.bridgeBuild = window.MT5API.bridgeBuildInfo;
                    }
                    if (force && typeof window.MT5API.fetchBridgeBuildInfo === 'function') {
                        const freshBridge = await window.MT5API.fetchBridgeBuildInfo();
                        if (freshBridge) this.bridgeBuild = freshBridge;
                    }
                } else {
                    this.bridgeBuild = null;
                }

                // 4. Lazily fetch cached TradingView Charting Library release notes when modal is open
                if (this.isPopoverOpen || (checkRemote && !this.tvReleaseInfo)) {
                    await this._fetchTvReleaseInfo(Boolean(force));
                }
                if ((this.isPopoverOpen || checkRemote) && window.TVBranchSwitcher) {
                    await window.TVBranchSwitcher.fetchPreviews(Boolean(force));
                    if (this.isPopoverOpen && this.bridgeBuild && Date.now() >= this.rateLimitedUntil) {
                        const beTokens = resolvedGhTokens || await this._resolveGitHubTokens();
                        await window.TVBranchSwitcher.fetchBackendRemoteCommit(this.bridgeBuild, beTokens, Boolean(force));
                    }
                }
            } finally {
                this.lastCheckedAt = Date.now();
                this.isChecking = false;
                this.render();
            }
        }

        computeFrontendState() {
            const loaded = this.loadedBuild;
            const live = this.liveDeployedBuild;
            const remote = this.remoteCommit;
            const wf = this.latestWorkflowRun;

            const loadedSha = (loaded && loaded.sha) || '';
            const liveSha = (live && live.sha) || '';
            const remoteSha = (remote && remote.sha) || '';

            const loadedShort = (loaded && loaded.short_sha) || 'local';
            const liveShort = (live && live.short_sha) || '';
            const remoteShort = (remote && remote.short_sha) || '';

            const hasLiveUpdate = Boolean(loadedSha && liveSha && loadedSha !== liveSha);
            const hasNewerBeyondLive = Boolean(remoteSha && liveSha && remoteSha !== liveSha);
            const wfDeploying = Boolean(wf && ['queued', 'in_progress', 'waiting', 'pending'].includes(wf.status));
            const wfFailed = Boolean(wf && wf.status === 'completed' && wf.conclusion && wf.conclusion !== 'success');

            if (hasLiveUpdate && hasNewerBeyondLive && !wfFailed) {
                if (wfDeploying) {
                    return {
                        kind: 'deploying_newer',
                        dot: '#f59e0b',
                        border: 'rgba(245, 158, 11, 0.75)',
                        badgeText: `Deploying ${remoteShort} (${liveShort} live)`,
                        headline: `Deploying newer commit ${remoteShort} (Run #${wf.run_number || ''}) · ${liveShort} is live, tab is on ${loadedShort}`,
                        severity: 'warn'
                    };
                }
                return {
                    kind: 'pending_newer',
                    dot: '#f59e0b',
                    border: 'rgba(245, 158, 11, 0.65)',
                    badgeText: `Updating → ${remoteShort} (${liveShort} live)`,
                    headline: `Pages CDN at ${liveShort}, awaiting ${remoteShort} (tab is on ${loadedShort})`,
                    severity: 'warn'
                };
            }
            if (hasLiveUpdate) {
                const extraNote = (hasNewerBeyondLive && wfFailed)
                    ? ` (latest ${remoteShort} deploy ${wf.conclusion || 'failed'})`
                    : '';
                return {
                    kind: 'reload_needed',
                    dot: '#3b82f6',
                    border: 'rgba(59, 130, 246, 0.75)',
                    badgeText: `Update ${liveShort} Live · Reload`,
                    headline: `New commit ${liveShort} is live on GitHub Pages (this tab is on ${loadedShort})${extraNote}`,
                    severity: 'update'
                };
            }
            if (remoteSha && loadedSha && remoteSha !== loadedSha) {
                if (wfDeploying) {
                    return {
                        kind: 'deploying',
                        dot: '#f59e0b',
                        border: 'rgba(245, 158, 11, 0.7)',
                        badgeText: `Deploying ${loadedShort} → ${remoteShort}`,
                        headline: `GitHub Actions Run #${wf.run_number || ''} is deploying ${remoteShort} (tab running ${loadedShort})`,
                        severity: 'warn'
                    };
                }
                if (wfFailed) {
                    return {
                        kind: 'deploy_failed',
                        dot: '#ef4444',
                        border: 'rgba(239, 68, 68, 0.75)',
                        badgeText: `Deploy Failed · On ${loadedShort}`,
                        headline: `Latest deploy for ${remoteShort} failed (${wf.conclusion}); live remains ${loadedShort}`,
                        severity: 'error'
                    };
                }
                return {
                    kind: 'pending_pages',
                    dot: '#f59e0b',
                    border: 'rgba(245, 158, 11, 0.65)',
                    badgeText: `Pages ${loadedShort} · Latest ${remoteShort}`,
                    headline: `GitHub main is at ${remoteShort}, Pages CDN still serving ${loadedShort}`,
                    severity: 'warn'
                };
            }
            if (loadedSha && (!remoteSha || remoteSha === loadedSha)) {
                return {
                    kind: 'current',
                    dot: '#10b981',
                    border: 'rgba(16, 185, 129, 0.45)',
                    badgeText: `${loadedShort} · ${formatAge(loaded.committed_at || loaded.deployed_at)} · Updated`,
                    headline: `Running latest commit ${loadedShort} (${formatAge(loaded.committed_at)})`,
                    severity: 'ok'
                };
            }
            return {
                kind: 'fallback',
                dot: '#9ca3af',
                border: 'rgba(255, 255, 255, 0.16)',
                badgeText: `${loadedShort}${remoteShort ? ` · Git ${remoteShort}` : ''}`,
                headline: remoteShort
                    ? `Local/untagged build (${loadedShort}); GitHub main is ${remoteShort}`
                    : `Loaded fallback build metadata (${loadedShort})`,
                severity: 'neutral'
            };
        }

        async _resolveGitHubTokens() {
            const raw = [];
            try {
                if (window.MT5API) {
                    if (typeof window.MT5API.ensureSecretsDecrypted === 'function') {
                        await window.MT5API.ensureSecretsDecrypted().catch(() => {});
                    }
                    if (window.MT5API.masterGistToken) raw.push(String(window.MT5API.masterGistToken).trim());
                    (window.MT5API.endpoints || []).forEach(ep => {
                        if (ep && ep.gistToken) raw.push(String(ep.gistToken).trim());
                    });
                }
            } catch (_) {}
            try {
                const engRaw = localStorage.getItem('tv_broker_engine_config');
                if (engRaw) {
                    const eng = JSON.parse(engRaw);
                    if (eng && eng.githubPat) raw.push(String(eng.githubPat).trim());
                }
            } catch (_) {}
            try {
                const tokRaw = localStorage.getItem('tv_script_tokens');
                if (tokRaw) {
                    const toks = JSON.parse(tokRaw);
                    if (Array.isArray(toks)) {
                        toks.forEach(t => { if (t && t.token) raw.push(String(t.token).trim()); });
                    }
                }
            } catch (_) {}
            const unique = Array.from(new Set(raw.filter(t => t && t.length > 10 && !t.startsWith('enc:') && !t.startsWith('b64:'))));
            // Classic ghp_ tokens work broadly across public repos; fine-grained PATs may be repo-scoped
            unique.sort((a, b) => (a.startsWith('ghp_') ? 0 : 1) - (b.startsWith('ghp_') ? 0 : 1));
            return unique;
        }

        async _fetchGitHubStatusPair(tokens) {
            const candidates = (tokens && tokens.length > 0) ? tokens : [null];
            let lastPair = { cRes: null, rRes: null };
            for (const tok of candidates) {
                const ghHeaders = { Accept: 'application/vnd.github+json' };
                if (tok) ghHeaders.Authorization = `Bearer ${tok}`;
                const ts = Date.now();
                const repoSlug = getRepoSlug(this);
                const activeBranch = encodeURIComponent(getActiveBranchName(this));
                const [cRes, rRes] = await Promise.all([
                    fetch(`https://api.github.com/repos/${repoSlug}/commits/${activeBranch}?_=${ts}`, { headers: ghHeaders, cache: 'no-store' }).catch(() => null),
                    fetch(`https://api.github.com/repos/${repoSlug}/actions/workflows/${WORKFLOW_FILE}/runs?branch=${activeBranch}&per_page=1&_=${ts}`, { headers: ghHeaders, cache: 'no-store' }).catch(() => null)
                ]);
                lastPair = { cRes, rRes };
                if ((cRes && cRes.ok) || (rRes && rRes.ok)) {
                    return lastPair;
                }
                const stC = cRes ? cRes.status : 0;
                const stR = rRes ? rRes.status : 0;
                if (tok && (stC === 401 || stC === 403 || stR === 401 || stR === 403)) {
                    continue;
                }
                break;
            }
            return lastPair;
        }

        hasAuthenticatedBridgeConfig() {
            try {
                if (!window.MT5API || typeof window.MT5API.getActiveEndpoint !== 'function') return false;
                const ep = window.MT5API.getActiveEndpoint();
                if (!ep || !ep.enabled || ep.status === 'unauthorized') return false;
                const hasBridgeKey = Boolean(ep.apiKey && String(ep.apiKey).trim().length > 0);
                const hasGistPair = Boolean(ep.gistId && String(ep.gistId).trim().length > 0 && ep.githubToken && String(ep.githubToken).trim().length > 0);
                return Boolean((hasBridgeKey || hasGistPair) && (window.MT5API.isConnected || ep.status === 'online' || window.MT5API.bridgeBuildInfo));
            } catch (_) {
                return false;
            }
        }

        render() {
            if (!this.pill) return;
            const st = this.computeFrontendState();
            const bridgeAllowed = this.hasAuthenticatedBridgeConfig();
            const be = bridgeAllowed ? this.bridgeBuild : null;
            const loaded = this.loadedBuild || {};
            const live = this.liveDeployedBuild || {};
            const remote = this.remoteCommit || {};
            const wf = this.latestWorkflowRun || {};
            this._maybeScheduleAutoReload(st, live);
            const autoCountdownSec = (st.kind === 'reload_needed' && this._autoReloadTimer && this._autoReloadRemainingSec > 0) ? this._autoReloadRemainingSec : 0;
            const beShort = be && be.short_sha && be.short_sha !== 'unknown' ? be.short_sha : '';
            const curBranch = getActiveBranchName(this);
            const brPrefix = curBranch && curBranch !== 'main' ? `${curBranch.replace(/^feat\//, 'f/').slice(0, 14)}·` : '';
            const compactSha = `${brPrefix}${loaded.short_sha || 'dev'}`;
            const isProgressKind = Boolean(st.kind === 'deploying' || st.kind === 'pending_pages' || st.kind === 'deploying_newer' || st.kind === 'pending_newer');

            let pillText = '';
            if (st.kind === 'reload_needed') {
                pillText = autoCountdownSec > 0 ? `Update ${autoCountdownSec}s` : 'Update';
            } else if (isProgressKind) {
                pillText = 'Building';
            } else if (st.kind === 'deploy_failed') {
                pillText = 'Failed';
            }

            const mm = (bridgeAllowed && window.TVBranchSwitcher && typeof window.TVBranchSwitcher.getMismatchState === 'function')
                ? window.TVBranchSwitcher.getMismatchState(this, curBranch, loaded, be)
                : null;
            const hasMm = Boolean(mm && mm.isMismatch);
            if (!pillText && hasMm) pillText = 'Branch';
            const pillDot = (hasMm && st.kind !== 'reload_needed') ? '#d97706' : (st.kind === 'current' ? '#089981' : st.dot);
            const isDark = Boolean((window.TVBottomDock && typeof window.TVBottomDock.getTheme === 'function' && window.TVBottomDock.getTheme().isDark) || document.documentElement.classList.contains('theme-dark'));

            let bg = isDark ? '#1e222d' : '#ffffff';
            let bd = isDark ? '#363c4e' : '#d1d4dc';
            let fg = isDark ? '#d1d4dc' : '#131722';
            if (hasMm || isProgressKind) {
                bg = isDark ? 'rgba(245,158,11,0.14)' : '#fffbeb';
                bd = '#f59e0b';
            } else if (st.kind === 'reload_needed') {
                bg = isDark ? 'rgba(41,98,255,0.16)' : '#eff6ff';
                bd = '#2962ff';
                fg = isDark ? '#93c5fd' : '#2962ff';
            } else if (st.kind === 'deploy_failed') {
                bg = isDark ? 'rgba(242,54,69,0.16)' : '#fef2f2';
                bd = '#f23645';
                fg = isDark ? '#fca5a5' : '#f23645';
            } else if (this.isPopoverOpen) {
                bd = '#2962ff';
                fg = '#2962ff';
            }

            this.pill.style.borderRadius = '5px';
            this.pill.style.height = '22px';
            this.pill.style.padding = pillText ? '0 8px' : '0 6px';
            this.pill.style.gap = '4px';
            this.pill.style.background = bg;
            this.pill.style.borderColor = bd;
            this.pill.style.color = fg;
            this.pill.style.boxShadow = 'none';
            this.pill.style.backdropFilter = 'none';
            this.pill.style.animation = st.kind === 'reload_needed'
                ? 'tvCommitPulseBlue 1.6s infinite'
                : (isProgressKind ? 'tvCommitPulseAmber 1.8s infinite' : 'none');
            this.pill.title = `${compactSha} · ${hasMm ? `Branch mismatch: UI ${mm.feBranch} vs Bridge ${mm.beBranch} | ` : ''}${st.headline}${beShort ? ` | Bridge: ${beShort}` : ''} (Click for details)`;
            this.pill.innerHTML = `<span style="width:6px;height:6px;border-radius:50%;background:${pillDot};flex-shrink:0;"></span><svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="8" cy="8" r="2.5"/><path d="M2 8h3.5M10.5 8H14"/></svg>${pillText ? `<span>${escapeHtml(pillText)}</span>` : ''}`;

            this.renderAlertBanner(st, loaded, live, remote, wf, mm);
            this.syncPosition();
            if (this.isPopoverOpen && this.popover) {
                this.renderPopover(st);
            }
        }

        _syncDockLayoutAfterBanner() {
            try {
                if (window.TVBottomDock && typeof window.TVBottomDock.syncLayout === 'function') {
                    window.TVBottomDock.syncLayout();
                }
            } catch (_) {}
        }

        renderAlertBanner(st, loaded, live, remote, wf, mm = null) {
            if (!this.alertBanner) return;
            const b = this.alertBanner;
            const alertKey = `${st.kind}:${live.short_sha || remote.short_sha || ''}`;
            const suppressedPrimary = Boolean(st.kind === 'current' || st.kind === 'fallback' || (this._dismissedAlertKey && this._dismissedAlertKey === alertKey));

            if (suppressedPrimary) {
                if (mm && mm.isMismatch && !mm.dismissed && window.TVBranchSwitcher && typeof window.TVBranchSwitcher.renderMismatchBanner === 'function') {
                    window.TVBranchSwitcher.renderMismatchBanner(b, mm, this);
                    this._syncDockLayoutAfterBanner();
                    return;
                }
                b.style.display = 'none';
                b.style.animation = 'none';
                this._syncDockLayoutAfterBanner();
                return;
            }

            b.style.display = 'flex';
            b.style.animation = 'none';
            b.style.border = 'none';
            const buildPageUrl = wf.html_url || remote.html_url || live.html_url || `https://github.com/${getRepoSlug(this)}/actions`;
            const buildLinkLabel = wf.run_number ? `↗ Build #${escapeHtml(wf.run_number)}` : '↗ Build';
            const buildLinkHtml = `<a id="tv-commit-banner-build-link" href="${escapeHtml(buildPageUrl)}" target="_blank" rel="noopener noreferrer" title="Open build page in new tab" style="background:rgba(255,255,255,0.16);color:#ffffff;border:1px solid rgba(255,255,255,0.34);border-radius:4px;padding:2px 7px;font-weight:700;font-size:10.5px;text-decoration:none;white-space:nowrap;">${buildLinkLabel}</a>`;
            if (st.kind === 'reload_needed') {
                b.style.background = '#1e3a8a';
                b.style.borderTop = '1px solid #3b82f6';
                const isAutoCounting = Boolean(this._autoReloadTimer && this._autoReloadRemainingSec > 0);
                b.innerHTML = `
                    <div class="tv-cb-msg">
                        <span style="flex-shrink:0;">🚀</span>
                        <span class="tv-cb-text">Update <code style="background:rgba(0,0,0,0.28);padding:1px 4px;border-radius:3px;">${escapeHtml(live.short_sha || '')}</code> live · tab <code>${escapeHtml(loaded.short_sha || '')}</code>${isAutoCounting ? ` · <span style="color:#fde68a;">${this._autoReloadRemainingSec}s</span>` : ''}</span>
                    </div>
                    <div class="tv-cb-actions">
                        <button id="tv-commit-banner-reload" type="button" style="background:#ffffff;color:#1d4ed8;border:none;border-radius:4px;padding:3px 8px;font-weight:800;font-size:11px;cursor:pointer;white-space:nowrap;">⚡ Reload</button>
                        ${isAutoCounting ? `<button id="tv-commit-banner-cancel-auto" type="button" title="Cancel auto-reload for this update" style="background:rgba(255,255,255,0.16);color:#fde68a;border:1px solid rgba(253,230,138,0.55);border-radius:4px;padding:2px 7px;font-weight:700;font-size:10.5px;cursor:pointer;white-space:nowrap;">Cancel</button>` : ''}
                        ${buildLinkHtml}
                        <button id="tv-commit-banner-details" type="button" style="background:rgba(255,255,255,0.14);color:#ffffff;border:1px solid rgba(255,255,255,0.3);border-radius:4px;padding:2px 7px;font-weight:600;font-size:10.5px;cursor:pointer;white-space:nowrap;">Details</button>
                        <button id="tv-commit-banner-close" type="button" title="Dismiss" style="background:none;border:none;color:rgba(255,255,255,0.8);cursor:pointer;font-size:13px;padding:0 3px;line-height:1;">✕</button>
                    </div>
                `;
            } else if (st.kind === 'deploying_newer' || st.kind === 'pending_newer') {
                b.style.background = '#451a03';
                b.style.borderTop = '1px solid #d97706';
                const runTag = wf.run_number ? `#${escapeHtml(wf.run_number)}` : 'CDN';
                const actionVerb = st.kind === 'deploying_newer' ? 'Building' : 'Pending';
                b.innerHTML = `
                    <div class="tv-cb-msg">
                        <span style="flex-shrink:0;">⏳</span>
                        <span class="tv-cb-text">${actionVerb} <code style="background:rgba(0,0,0,0.28);padding:1px 4px;border-radius:3px;">${escapeHtml(remote.short_sha || '')}</code> (${runTag}) · live <code>${escapeHtml(live.short_sha || '')}</code></span>
                    </div>
                    <div class="tv-cb-actions">
                        ${buildLinkHtml}
                        <button id="tv-commit-banner-check" type="button" style="background:#fef3c7;color:#78350f;border:none;border-radius:4px;padding:3px 8px;font-weight:800;font-size:10.5px;cursor:pointer;white-space:nowrap;">↻ Check</button>
                        <button id="tv-commit-banner-reload" type="button" title="Reload intermediate build ${escapeHtml(live.short_sha || '')} now" style="background:rgba(255,255,255,0.14);color:#ffffff;border:1px solid rgba(255,255,255,0.3);border-radius:4px;padding:2px 7px;font-weight:600;font-size:10.5px;cursor:pointer;white-space:nowrap;">Reload ${escapeHtml(live.short_sha || '')}</button>
                        <button id="tv-commit-banner-close" type="button" title="Minimize alert" style="background:none;border:none;color:rgba(255,255,255,0.75);cursor:pointer;font-size:13px;padding:0 3px;line-height:1;">✕</button>
                    </div>
                `;
            } else if (st.kind === 'deploying' || st.kind === 'pending_pages') {
                b.style.background = '#451a03';
                b.style.borderTop = '1px solid #d97706';
                const runTag = wf.run_number ? `#${escapeHtml(wf.run_number)}` : 'CDN';
                b.innerHTML = `
                    <div class="tv-cb-msg">
                        <span style="flex-shrink:0;">⏳</span>
                        <span class="tv-cb-text">Updating → <code style="background:rgba(0,0,0,0.28);padding:1px 4px;border-radius:3px;">${escapeHtml(remote.short_sha || '')}</code> (${runTag}) · on <code>${escapeHtml(loaded.short_sha || '')}</code></span>
                    </div>
                    <div class="tv-cb-actions">
                        ${buildLinkHtml}
                        <button id="tv-commit-banner-check" type="button" style="background:rgba(255,255,255,0.14);color:#fef3c7;border:1px solid rgba(251,191,36,0.55);border-radius:4px;padding:2px 8px;font-weight:700;font-size:10.5px;cursor:pointer;white-space:nowrap;">↻ Check</button>
                        <button id="tv-commit-banner-close" type="button" title="Minimize alert" style="background:none;border:none;color:rgba(255,255,255,0.75);cursor:pointer;font-size:13px;padding:0 3px;line-height:1;">✕</button>
                    </div>
                `;
            } else if (st.kind === 'deploy_failed') {
                b.style.background = '#450a0a';
                b.style.borderTop = '1px solid #ef4444';
                b.innerHTML = `
                    <div class="tv-cb-msg">
                        <span style="flex-shrink:0;">⚠️</span>
                        <span class="tv-cb-text">Deploy <code style="background:rgba(0,0,0,0.28);padding:1px 4px;border-radius:3px;">${escapeHtml(remote.short_sha || '')}</code> failed · live <code>${escapeHtml(loaded.short_sha || '')}</code></span>
                    </div>
                    <div class="tv-cb-actions">
                        <a id="tv-commit-banner-build-link" href="${escapeHtml(buildPageUrl)}" target="_blank" rel="noopener noreferrer" style="background:#ffffff;color:#991b1b;border-radius:4px;padding:2px 8px;font-weight:700;font-size:10.5px;text-decoration:none;white-space:nowrap;">Logs</a>
                        <button id="tv-commit-banner-close" type="button" title="Dismiss" style="background:none;border:none;color:rgba(255,255,255,0.8);cursor:pointer;font-size:13px;padding:0 3px;line-height:1;">✕</button>
                    </div>
                `;
            }

            const buildLink = b.querySelector('#tv-commit-banner-build-link');
            if (buildLink) buildLink.onclick = (ev) => ev.stopPropagation();

            const msgBox = b.querySelector('.tv-cb-msg');
            if (msgBox) {
                msgBox.style.cursor = 'pointer';
                msgBox.onclick = (ev) => { ev.stopPropagation(); if (!this.isPopoverOpen) this.togglePopover(); };
            }
            this._syncDockLayoutAfterBanner();

            const relBtn = document.getElementById('tv-commit-banner-reload');
            if (relBtn) relBtn.onclick = () => this._triggerReloadNow(live.sha || '');
            const cancelAutoBtn = document.getElementById('tv-commit-banner-cancel-auto');
            if (cancelAutoBtn) {
                cancelAutoBtn.onclick = () => {
                    this._autoReloadCancelledSha = String(live.sha || '');
                    this._cancelAutoReloadTimer();
                    this.render();
                };
            }
            const detBtn = document.getElementById('tv-commit-banner-details');
            if (detBtn) detBtn.onclick = (ev) => { ev.stopPropagation(); if (!this.isPopoverOpen) this.togglePopover(); };
            const chkBtn = document.getElementById('tv-commit-banner-check');
            if (chkBtn) chkBtn.onclick = () => this.refresh({ checkRemote: true, force: true });
            const clsBtn = document.getElementById('tv-commit-banner-close');
            if (clsBtn) {
                clsBtn.onclick = () => {
                    if (st.kind === 'reload_needed' && live && live.sha) {
                        this._autoReloadCancelledSha = String(live.sha);
                        this._cancelAutoReloadTimer();
                    }
                    this._dismissedAlertKey = alertKey;
                    b.style.display = 'none';
                    b.style.animation = 'none';
                    this.render();
                };
            }
        }

        renderPopover(st) {
            if (this.popover && typeof document !== 'undefined' && document.activeElement && this.popover.contains(document.activeElement) && document.activeElement.tagName === 'SELECT') {
                return;
            }
            const loaded = this.loadedBuild || {};
            const live = this.liveDeployedBuild || {};
            const remote = this.remoteCommit || {};
            const wf = this.latestWorkflowRun || {};
            const bridgeAllowed = this.hasAuthenticatedBridgeConfig();
            const be = bridgeAllowed ? (this.bridgeBuild || {}) : {};

            const bannerColors = {
                ok: { bg: 'rgba(16,185,129,0.14)', border: 'rgba(16,185,129,0.45)', fg: '#34d399' },
                update: { bg: 'rgba(59,130,246,0.18)', border: 'rgba(59,130,246,0.55)', fg: '#60a5fa' },
                warn: { bg: 'rgba(245,158,11,0.16)', border: 'rgba(245,158,11,0.5)', fg: '#fbbf24' },
                error: { bg: 'rgba(239,68,68,0.18)', border: 'rgba(239,68,68,0.55)', fg: '#f87171' },
                neutral: { bg: 'rgba(156,163,175,0.12)', border: 'rgba(156,163,175,0.35)', fg: '#d1d5db' }
            }[st.severity || 'neutral'];

            const wfLabel = wf.status
                ? `${wf.status}${wf.conclusion ? ` (${wf.conclusion})` : ''}${wf.run_number ? ` · Run #${wf.run_number}` : ''}`
                : 'Unknown';

            const showReloadPrimary = st.kind === 'reload_needed';
            const autoReloadOn = !this.refreshConfig || this.refreshConfig.autoReload !== false;
            const autoCountdownNote = (showReloadPrimary && this._autoReloadTimer && this._autoReloadRemainingSec > 0)
                ? ` · Auto-reloading in ${this._autoReloadRemainingSec}s`
                : '';

            let tvRawVer = '';
            try {
                if (typeof window !== 'undefined' && window.TradingView && typeof window.TradingView.version === 'function') {
                    tvRawVer = String(window.TradingView.version() || '').trim();
                }
            } catch (_) {}
            const tvMatch = tvRawVer.match(/^([^\s(]+(?:\s+v?[0-9][^\s(]*)?)(?:\s*\(internal id ([0-9a-f]+)\s*@\s*([^)]+)\))?/i);
            const tvShortVer = tvMatch ? tvMatch[1].trim() : (tvRawVer || 'Unknown');
            const tvSemverMatch = tvShortVer.match(/([0-9]+\.[0-9]+\.[0-9]+)/);
            const tvLoadedSemver = tvSemverMatch ? tvSemverMatch[1] : '';
            const tvInternalDate = (tvMatch && tvMatch[3]) ? tvMatch[3].slice(0, 10) : '';
            const tvInternalId = (tvMatch && tvMatch[2]) ? tvMatch[2].slice(0, 7) : '';
            const tvMeta = [tvInternalDate, tvInternalId].filter(Boolean).join(' · ');
            const tvInfo = this.tvReleaseInfo;
            const tvLatestVer = (tvInfo && tvInfo.latest_version) ? String(tvInfo.latest_version) : '';
            const tvCmp = (tvLatestVer && tvLoadedSemver) ? this._compareSemver(tvLatestVer, tvLoadedSemver) : 0;
            const tvDocsUrl = (tvInfo && tvInfo.source_url) || 'https://www.tradingview.com/charting-library-docs/latest/releases/release-notes';

            this.popover.innerHTML = `
                <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">
                    <div style="font-weight:800;font-size:13px;color:#ffffff;display:flex;align-items:center;gap:6px;">
                        <span>Deploy & Commit Status</span>
                        ${this.isChecking ? '<span style="font-size:10px;color:#60a5fa;font-weight:600;">Checking…</span>' : ''}
                    </div>
                    <button id="tv-commit-close-btn" type="button" style="background:none;border:none;color:#8b949e;cursor:pointer;font-size:14px;padding:0 4px;">✕</button>
                </div>

                <div style="padding:7px 9px;border-radius:6px;background:${bannerColors.bg};border:1px solid ${bannerColors.border};color:${bannerColors.fg};font-weight:600;font-size:11.5px;margin-bottom:10px;line-height:1.35;">
                    ${escapeHtml(st.headline)}${escapeHtml(autoCountdownNote)}
                </div>

                <div style="border:1px solid #2a2e39;border-radius:7px;padding:8px 10px;margin-bottom:9px;background:#1a1e2b;box-sizing:border-box;overflow:hidden;">
                    <div style="font-weight:700;font-size:11px;color:#9ca3af;text-transform:uppercase;letter-spacing:0.4px;margin-bottom:6px;">Frontend · GitHub Pages</div>
                    <div style="display:grid;grid-template-columns:82px minmax(0,1fr);row-gap:6px;column-gap:8px;font-size:11px;align-items:baseline;">
                        <span style="color:#8b949e;">Tab Loaded:</span>
                        <div style="min-width:0;overflow-wrap:anywhere;">
                            <code style="color:#ffffff;font-weight:700;">${escapeHtml(loaded.short_sha || 'dev')}</code>
                            <span style="color:#9ca3af;margin-left:5px;">${escapeHtml(formatAge(loaded.committed_at || loaded.deployed_at))} (${escapeHtml(formatLocalTime(loaded.committed_at || loaded.deployed_at))})</span>
                            ${loaded.message ? `<div style="color:#9ca3af;font-size:10.5px;margin-top:2px;line-height:1.35;white-space:normal;word-break:break-word;">${escapeHtml(loaded.message)}</div>` : ''}
                        </div>

                        <span style="color:#8b949e;">Pages Live:</span>
                        <div style="min-width:0;overflow-wrap:anywhere;">
                            <code style="color:${live.sha && live.sha !== loaded.sha ? '#60a5fa' : '#d1d4dc'};font-weight:700;">${escapeHtml(live.short_sha || '—')}</code>
                            <span style="color:#9ca3af;margin-left:5px;">${escapeHtml(formatAge(live.deployed_at))} · Deployed ${escapeHtml(formatLocalTime(live.deployed_at))}${live.run_number ? ` (#${escapeHtml(live.run_number)})` : ''}</span>
                        </div>

                        ${window.TVBranchSwitcher ? window.TVBranchSwitcher.renderSectionHtml(getActiveBranchName(this), escapeHtml) : ''}

                        <span style="color:#8b949e;">GitHub (${escapeHtml(getActiveBranchName(this))}):</span>
                        <div style="min-width:0;overflow-wrap:anywhere;">
                            ${remote.short_sha
                                ? `<a href="${escapeHtml(remote.html_url)}" target="_blank" rel="noopener noreferrer" style="color:#60a5fa;font-family:monospace;font-weight:700;text-decoration:none;">${escapeHtml(remote.short_sha)}</a>`
                                : '<code style="color:#9ca3af;">—</code>'}
                            <span style="color:#9ca3af;margin-left:5px;">${remote.committed_at ? `${escapeHtml(formatAge(remote.committed_at))} (${escapeHtml(formatLocalTime(remote.committed_at))})` : 'Not fetched'}</span>
                            ${remote.message ? `<div style="color:#9ca3af;font-size:10.5px;margin-top:2px;line-height:1.35;white-space:normal;word-break:break-word;">${escapeHtml(remote.message)}</div>` : ''}
                        </div>

                        <span style="color:#8b949e;">Pages Build:</span>
                        <div style="min-width:0;overflow-wrap:anywhere;">
                            ${wf.html_url
                                ? `<a href="${escapeHtml(wf.html_url)}" target="_blank" rel="noopener noreferrer" style="color:#d1d4dc;text-decoration:underline;">${escapeHtml(wfLabel)}</a>`
                                : `<span style="color:#9ca3af;">${escapeHtml(wfLabel)}</span>`}
                        </div>

                        <span style="color:#8b949e;">Chart Engine:</span>
                        <div style="min-width:0;overflow-wrap:anywhere;" title="${escapeHtml(tvRawVer || 'TradingView Charting Library')}">
                            <div>
                                <code style="color:#ffffff;font-weight:700;">${escapeHtml(tvShortVer)}</code>${tvMeta ? `<span style="color:#9ca3af;margin-left:5px;">(${escapeHtml(tvMeta)})</span>` : ''}
                            </div>
                            <div style="display:flex;align-items:center;flex-wrap:wrap;gap:6px;margin-top:4px;">
                                ${tvLatestVer
                                    ? (tvCmp > 0
                                        ? `<span style="font-size:10px;font-weight:700;padding:1px 6px;border-radius:4px;background:rgba(59,130,246,0.18);border:1px solid rgba(59,130,246,0.4);color:#60a5fa;">Latest: v${escapeHtml(tvLatestVer)}${tvInfo.latest_date ? ` (${escapeHtml(tvInfo.latest_date.replace(/^[A-Za-z]+\s+/, ''))})` : ''}</span>`
                                        : `<span style="font-size:10px;font-weight:700;padding:1px 6px;border-radius:4px;background:rgba(16,185,129,0.16);border:1px solid rgba(16,185,129,0.38);color:#34d399;">✓ Up to date (v${escapeHtml(tvLatestVer)})</span>`)
                                    : `<span style="font-size:10px;color:#8b949e;">${this._tvReleaseFetching ? 'Checking latest…' : 'Latest check unavailable'}</span>`}
                                <button id="tv-cl-changelog-btn" type="button" style="font-size:10px;font-weight:600;padding:1px 7px;border-radius:4px;border:1px solid #363c4e;background:${this.isChangelogExpanded ? '#232837' : '#131722'};color:#d1d4dc;cursor:pointer;">${this.isChangelogExpanded ? 'Hide Changelog ▴' : 'Changelog ▾'}</button>
                                <a href="${escapeHtml(tvDocsUrl)}" target="_blank" rel="noopener noreferrer" style="font-size:10px;color:#60a5fa;text-decoration:none;">Docs ↗</a>
                            </div>
                        </div>
                    </div>
                    ${this.isChangelogExpanded ? this._renderChartEngineChangelog(tvLoadedSemver, tvInfo, tvDocsUrl) : ''}
                </div>

                <div style="border:1px solid #2a2e39;border-radius:7px;padding:8px 10px;margin-bottom:10px;background:#1a1e2b;box-sizing:border-box;overflow:hidden;">
                    <div style="font-weight:700;font-size:11px;color:#9ca3af;text-transform:uppercase;letter-spacing:0.4px;margin-bottom:6px;">Backend · MT5 Bridge Server</div>
                    ${be && be.short_sha
                        ? `<div style="display:grid;grid-template-columns:82px minmax(0,1fr);row-gap:6px;column-gap:8px;font-size:11px;align-items:baseline;">
                            <span style="color:#8b949e;">Server Host:</span>
                            <span style="color:#a7f3d0;font-weight:600;min-width:0;overflow-wrap:anywhere;">${escapeHtml(be.host || 'bridge')} (${escapeHtml(be.branch || 'main')})</span>
                            <span style="color:#8b949e;">Running SHA:</span>
                            <div style="min-width:0;overflow-wrap:anywhere;">
                                <code style="color:#ffffff;font-weight:700;">${escapeHtml(be.short_sha)}</code>
                                ${be.dirty ? '<span style="margin-left:5px;color:#fbbf24;font-weight:700;">(dirty)</span>' : '<span style="margin-left:5px;color:#34d399;">(clean)</span>'}
                                <span style="color:#9ca3af;margin-left:5px;">${escapeHtml(formatAge(be.committed_at))} (${escapeHtml(formatLocalTime(be.committed_at))})</span>
                                ${be.message ? `<div style="color:#9ca3af;font-size:10.5px;margin-top:2px;line-height:1.35;white-space:normal;word-break:break-word;">${escapeHtml(be.message)}</div>` : ''}
                            </div>
                            <span style="color:#8b949e;">Process Up:</span>
                            <span style="color:#9ca3af;min-width:0;overflow-wrap:anywhere;">Started ${escapeHtml(formatAge(be.started_at))} (${escapeHtml(formatLocalTime(be.started_at))})</span>
                            ${window.TVBranchSwitcher && typeof window.TVBranchSwitcher.renderBackendExtrasHtml === 'function' ? window.TVBranchSwitcher.renderBackendExtrasHtml(be, getActiveBranchName(this), { esc: escapeHtml, formatAge, formatLocalTime }) : ''}
                           </div>`
                        : `<div style="color:#9ca3af;font-size:11px;line-height:1.35;">Protected — requires valid Bridge token &amp; Gist connection.</div>`}
                </div>

                <div style="border:1px solid #2a2e39;border-radius:7px;padding:8px 10px;margin-bottom:10px;background:#1a1e2b;box-sizing:border-box;">
                    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;">
                        <span style="font-weight:700;font-size:11px;color:#9ca3af;text-transform:uppercase;letter-spacing:0.4px;">Auto-Refresh Cadence</span>
                        <span style="font-size:10px;font-weight:700;padding:1px 6px;border-radius:4px;background:${this._isWindowFocusedAndVisible() ? 'rgba(16,185,129,0.16)' : 'rgba(245,158,11,0.16)'};color:${this._isWindowFocusedAndVisible() ? '#34d399' : '#fbbf24'};">${this._isWindowFocusedAndVisible() ? '● Focused' : '◐ Background / Minimized'}</span>
                    </div>
                    <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;font-size:11px;">
                        <label style="display:flex;flex-direction:column;gap:3px;color:#9ca3af;">
                            <span>When Focused</span>
                            <select id="tv-commit-focused-interval" style="background:#131722;color:#e5e7eb;border:1px solid #363c4e;border-radius:5px;padding:4px 6px;font-size:11px;outline:none;cursor:pointer;">
                                ${[
                                    { v: 15, label: '15 sec (Fast)' },
                                    { v: 30, label: '30 sec' },
                                    { v: 60, label: '1 min' },
                                    { v: 90, label: '90 sec (Default)' },
                                    { v: 180, label: '3 min' },
                                    { v: 300, label: '5 min' },
                                    { v: 0, label: 'Manual only' }
                                ].map(opt => `<option value="${opt.v}" ${Number(this.refreshConfig.focusedSec) === opt.v ? 'selected' : ''}>${opt.label}</option>`).join('')}
                            </select>
                        </label>
                        <label style="display:flex;flex-direction:column;gap:3px;color:#9ca3af;">
                            <span>When Unfocused</span>
                            <select id="tv-commit-bg-interval" style="background:#131722;color:#e5e7eb;border:1px solid #363c4e;border-radius:5px;padding:4px 6px;font-size:11px;outline:none;cursor:pointer;">
                                ${[
                                    { v: 0, label: 'Pause until return (Default)' },
                                    { v: 300, label: '5 min' },
                                    { v: 600, label: '10 min' },
                                    { v: 900, label: '15 min' },
                                    { v: 1800, label: '30 min' }
                                ].map(opt => `<option value="${opt.v}" ${Number(this.refreshConfig.backgroundSec) === opt.v ? 'selected' : ''}>${opt.label}</option>`).join('')}
                            </select>
                        </label>
                    </div>
                    <div style="margin-top:8px;padding-top:7px;border-top:1px solid rgba(255,255,255,0.07);display:flex;align-items:center;justify-content:space-between;gap:8px;">
                        <div style="display:flex;flex-direction:column;gap:1px;">
                            <span style="font-size:11px;font-weight:600;color:#e5e7eb;">Auto-Reload Tab When Update Live</span>
                            <span style="font-size:10px;color:#8b949e;">Automatically reloads tab when Pages update is ready</span>
                        </div>
                        <button id="tv-commit-auto-reload-btn" type="button" aria-pressed="${autoReloadOn ? 'true' : 'false'}" style="padding:3px 9px;border-radius:12px;border:1px solid ${autoReloadOn ? 'rgba(16,185,129,0.55)' : '#363c4e'};background:${autoReloadOn ? 'rgba(16,185,129,0.18)' : '#131722'};color:${autoReloadOn ? '#34d399' : '#9ca3af'};font-size:10.5px;font-weight:700;cursor:pointer;white-space:nowrap;">${autoReloadOn ? '● ON (Default)' : '○ OFF'}</button>
                    </div>
                    <div style="margin-top:6px;font-size:10px;color:#8b949e;display:flex;align-items:center;justify-content:space-between;gap:6px;">
                        <span>⚡ Auto-checks immediately when you return to tab</span>
                        ${this.rateLimitedUntil > Date.now() ? `<span style="color:#fbbf24;">Cooldown (${Math.ceil((this.rateLimitedUntil - Date.now()) / 60000)}m)</span>` : ''}
                    </div>
                </div>

                ${this._renderGitHubQuotaCard()}

                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
                    <span style="font-size:10.5px;color:#6b7280;">Checked ${this.lastCheckedAt ? escapeHtml(formatAge(new Date(this.lastCheckedAt).toISOString())) : 'never'}</span>
                    <div style="display:flex;gap:6px;">
                        <button id="tv-commit-check-btn" type="button" style="padding:5px 10px;border-radius:5px;border:1px solid #363c4e;background:#232837;color:#e5e7eb;font-size:11px;font-weight:600;cursor:pointer;">↻ Check Now</button>
                        <button id="tv-commit-reload-btn" type="button" style="padding:5px 11px;border-radius:5px;border:1px solid ${showReloadPrimary ? '#3b82f6' : '#363c4e'};background:${showReloadPrimary ? '#2563eb' : '#232837'};color:#ffffff;font-size:11px;font-weight:700;cursor:pointer;">⚡ Reload Tab</button>
                    </div>
                </div>
            `;

            const closeBtn = document.getElementById('tv-commit-close-btn');
            if (closeBtn) closeBtn.onclick = () => { this.isPopoverOpen = false; this.popover.style.display = 'none'; };

            const chkBtn = document.getElementById('tv-commit-check-btn');
            if (chkBtn) chkBtn.onclick = () => this.refresh({ checkRemote: true, force: true });

            if (window.TVBranchSwitcher) window.TVBranchSwitcher.bindEvents();

            const relBtn = document.getElementById('tv-commit-reload-btn');
            if (relBtn) relBtn.onclick = () => this._triggerReloadNow(live.sha || '');

            const autoRelBtn = document.getElementById('tv-commit-auto-reload-btn');
            if (autoRelBtn) {
                autoRelBtn.onclick = () => {
                    const currentlyOn = !this.refreshConfig || this.refreshConfig.autoReload !== false;
                    this._saveRefreshConfig({ autoReload: !currentlyOn });
                };
            }

            const focusedSel = document.getElementById('tv-commit-focused-interval');
            if (focusedSel) {
                focusedSel.onchange = (e) => {
                    this._saveRefreshConfig({ focusedSec: Number(e.target.value) });
                };
            }
            const bgSel = document.getElementById('tv-commit-bg-interval');
            if (bgSel) {
                bgSel.onchange = (e) => {
                    this._saveRefreshConfig({ backgroundSec: Number(e.target.value) });
                };
            }
            const clearUsageBtn = document.getElementById('tv-gh-usage-clear-btn');
            if (clearUsageBtn) {
                clearUsageBtn.onclick = () => {
                    if (window.TVGitHubQuotaTracker) window.TVGitHubQuotaTracker.clear();
                    this.renderPopover(st);
                };
            }
            const clChangelogBtn = document.getElementById('tv-cl-changelog-btn');
            if (clChangelogBtn) {
                clChangelogBtn.onclick = (ev) => {
                    if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
                    this.isChangelogExpanded = !this.isChangelogExpanded;
                    if (this.isChangelogExpanded && !this.tvReleaseInfo) {
                        this._fetchTvReleaseInfo(true).then(() => {
                            if (this.isPopoverOpen) this.renderPopover(this.computeFrontendState());
                        });
                    }
                    this.renderPopover(this.computeFrontendState());
                };
            }
        }

        _compareSemver(a, b) {
            const pa = String(a || '').split('.').map(n => parseInt(n, 10) || 0);
            const pb = String(b || '').split('.').map(n => parseInt(n, 10) || 0);
            const len = Math.max(pa.length, pb.length);
            for (let i = 0; i < len; i++) {
                const va = pa[i] || 0;
                const vb = pb[i] || 0;
                if (va > vb) return 1;
                if (va < vb) return -1;
            }
            return 0;
        }

        async _fetchTvReleaseInfo(force = false) {
            if (this._tvReleaseFetching) return this.tvReleaseInfo;
            if (this.tvReleaseInfo && !force) return this.tvReleaseInfo;
            this._tvReleaseFetching = true;
            try {
                const appBase = (typeof window !== 'undefined' && window.TV_APP_BASE) ? String(window.TV_APP_BASE) : '';
                const res = await fetch(`${appBase}tv_release_info.json?_=${Date.now()}`, { cache: 'no-store' }).catch(() => null);
                if (res && res.ok) {
                    const data = await res.json().catch(() => null);
                    if (data && Array.isArray(data.releases)) {
                        this.tvReleaseInfo = data;
                    }
                }
            } finally {
                this._tvReleaseFetching = false;
            }
            return this.tvReleaseInfo;
        }

        _renderChartEngineChangelog(loadedSemver, tvInfo, tvDocsUrl) {
            const releases = (tvInfo && Array.isArray(tvInfo.releases)) ? tvInfo.releases : [];
            if (!releases.length) {
                return `
                    <div style="margin-top:8px;padding:8px;border-top:1px solid rgba(255,255,255,0.08);font-size:10.5px;color:#9ca3af;">
                        ${this._tvReleaseFetching ? 'Loading TradingView release notes…' : `No cached release notes found. <a href="${escapeHtml(tvDocsUrl)}" target="_blank" rel="noopener noreferrer" style="color:#60a5fa;">Open TradingView Release Notes ↗</a>`}
                    </div>
                `;
            }

            const rowsHtml = releases.map(rel => {
                const ver = String(rel.version || '');
                const cmp = loadedSemver ? this._compareSemver(ver, loadedSemver) : 0;
                const badge = cmp > 0
                    ? `<span style="font-size:9px;font-weight:700;padding:1px 5px;border-radius:3px;background:rgba(59,130,246,0.2);color:#60a5fa;">NEW</span>`
                    : (cmp === 0 && loadedSemver
                        ? `<span style="font-size:9px;font-weight:700;padding:1px 5px;border-radius:3px;background:rgba(16,185,129,0.18);color:#34d399;">INSTALLED</span>`
                        : '');
                const sections = Array.isArray(rel.sections)
                    ? rel.sections.filter(sec => String(sec.title || '').toLowerCase() !== 'documentation')
                    : [];
                const secHtml = sections.map(sec => {
                    const titleLower = String(sec.title || '').toLowerCase();
                    const titleColor = titleLower.includes('breaking')
                        ? '#f87171'
                        : (titleLower.includes('feature') ? '#34d399' : (titleLower.includes('fix') ? '#fbbf24' : '#93c5fd'));
                    const items = Array.isArray(sec.items) ? sec.items.slice(0, 6) : [];
                    return `
                        <div style="margin-top:4px;">
                            <div style="font-size:9.5px;font-weight:700;color:${titleColor};text-transform:uppercase;letter-spacing:0.3px;">${escapeHtml(sec.title || '')}</div>
                            <ul style="margin:2px 0 0 14px;padding:0;list-style:disc;color:#cbd5e1;font-size:10px;line-height:1.38;">
                                ${items.map(it => `<li style="margin-bottom:2px;">${escapeHtml(it)}</li>`).join('')}
                            </ul>
                        </div>
                    `;
                }).join('');

                return `
                    <div style="padding:7px 8px;border:1px solid rgba(255,255,255,0.07);border-radius:6px;background:#131722;margin-bottom:6px;">
                        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
                            <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                                <code style="color:#ffffff;font-weight:700;font-size:11px;">v${escapeHtml(ver)}</code>
                                ${badge}
                                ${rel.date ? `<span style="font-size:9.5px;color:#8b949e;">${escapeHtml(rel.date)}</span>` : ''}
                            </div>
                            ${rel.blog_url ? `<a href="${escapeHtml(rel.blog_url)}" target="_blank" rel="noopener noreferrer" style="font-size:9.5px;color:#60a5fa;text-decoration:none;white-space:nowrap;">Walkthrough ↗</a>` : ''}
                        </div>
                        ${secHtml || (rel.summary ? `<div style="margin-top:4px;font-size:10px;color:#9ca3af;line-height:1.35;">${escapeHtml(rel.summary)}</div>` : '')}
                    </div>
                `;
            }).join('');

            return `
                <div style="margin-top:9px;padding-top:8px;border-top:1px solid rgba(255,255,255,0.08);">
                    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;">
                        <span style="font-size:10px;font-weight:700;color:#9ca3af;text-transform:uppercase;letter-spacing:0.3px;">Charting Library Releases</span>
                        ${tvInfo && tvInfo.fetched_at ? `<span style="font-size:9.5px;color:#6b7280;">Synced ${escapeHtml(formatAge(tvInfo.fetched_at))}</span>` : ''}
                    </div>
                    <div style="max-height:220px;overflow-y:auto;padding-right:2px;">
                        ${rowsHtml}
                    </div>
                </div>
            `;
        }

        _renderGitHubQuotaCard() {
            const tracker = window.TVGitHubQuotaTracker;
            if (!tracker || typeof tracker.getStats !== 'function') return '';
            const s = tracker.getStats();
            const h = s.header;
            const quotaLine = (h && h.limit)
                ? `${Number(h.remaining).toLocaleString()} / ${Number(h.limit).toLocaleString()} left (${h.auth ? 'PAT' : 'No PAT'})${h.resetAtMs ? ` · resets ${escapeHtml(formatLocalTime(new Date(h.resetAtMs).toISOString()))}` : ''}`
                : 'No response headers captured yet';
            const srcParts = Object.entries(s.bySrc || {})
                .filter(([, cnt]) => cnt > 0)
                .map(([k, cnt]) => `${k}:${cnt}`)
                .join(' · ') || 'none';
            const quotaColor = (h && h.remaining !== null && h.remaining <= 10) ? '#f87171' : ((h && h.auth) ? '#34d399' : '#fbbf24');

            return `
                <div style="border:1px solid #2a2e39;border-radius:7px;padding:8px 10px;margin-bottom:10px;background:#1a1e2b;box-sizing:border-box;">
                    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:5px;">
                        <span style="font-weight:700;font-size:11px;color:#9ca3af;text-transform:uppercase;letter-spacing:0.4px;">Global GitHub API Usage (All Tabs)</span>
                        <button id="tv-gh-usage-clear-btn" type="button" style="background:none;border:none;color:#6b7280;font-size:10px;cursor:pointer;padding:0;">Reset</button>
                    </div>
                    <div style="display:grid;grid-template-columns:92px minmax(0,1fr);row-gap:4px;column-gap:8px;font-size:10.5px;align-items:baseline;">
                        <span style="color:#8b949e;">Browser Calls:</span>
                        <span style="color:#e5e7eb;font-weight:600;">${s.calls1m}/1m · ${s.calls15m}/15m · ${s.calls1h}/1h <span style="color:#9ca3af;font-weight:400;">(~${s.ratePerMin}/m)</span></span>
                        <span style="color:#8b949e;">By Caller:</span>
                        <span style="color:#9ca3af;">${escapeHtml(srcParts)}${s.err403 > 0 ? ` · <span style="color:#f87171;">403:${s.err403}</span>` : ''}</span>
                        <span style="color:#8b949e;">Server Quota:</span>
                        <span style="color:${quotaColor};font-weight:600;">${quotaLine}</span>
                    </div>
                </div>
            `;
        }
    }

    const monitor = new CommitStatusMonitor();
    window.TVCommitStatus = monitor;
    monitor.init();
})();
