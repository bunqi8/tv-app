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
    const GH_SHARED_STATUS_KEY = 'tv_gh_status_cache_v1';
    const HF_SHARED_STATUS_KEY = 'tv_hf_status_cache_v1';

    function getActiveCdn() {
        if (typeof window !== 'undefined' && window.TV_APP_CDN) {
            return String(window.TV_APP_CDN).toLowerCase() === 'hf' ? 'hf' : 'gh';
        }
        try {
            const base = String((typeof window !== 'undefined' && window.TV_APP_BASE) || '');
            if (/\.hf\.space/i.test(base)) return 'hf';
            const saved = (localStorage.getItem('tv_app_cdn_origin') || '').toLowerCase();
            if (saved === 'hf' || saved === 'gh') return saved;
            if (/\.hf\.space$/i.test(window.location.hostname || '')) return 'hf';
        } catch (_) {}
        return 'gh';
    }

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

    // Uses window.TVGitHubQuotaTracker installed early in flight_recorder.js (captures Wave 1 + all PATs)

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
            this.isSettingsExpanded = false;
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
            this._bootTs = Date.now();
            this._tabId = `${Math.random().toString(36).slice(2, 10)}_${this._bootTs.toString(36)}`;
            this._bc = null;
        }

        _hasAnyGitHubToken() {
            if (this._hasResolvedPat) return true;
            try {
                if ((localStorage.getItem('tv_master_gist_token') || '').trim()) return true;
                const scripts = JSON.parse(localStorage.getItem('tv_script_tokens') || '[]');
                if (Array.isArray(scripts) && scripts.some((s) => s && String(s.token || '').trim())) return true;
                const accts = JSON.parse(localStorage.getItem('tv_gh_accounts_v1') || '[]');
                if (Array.isArray(accts) && accts.some((a) => a && String(a.token || '').trim())) return true;
                const oci = JSON.parse(localStorage.getItem('tv_oci_vault_cfg_v1') || 'null');
                if (oci && oci.vaultToken && String(oci.vaultToken).trim()) return true;
                const eps = JSON.parse(localStorage.getItem('mt5_endpoints_v1') || '[]');
                if (Array.isArray(eps) && eps.some((e) => e && String(e.githubToken || '').trim())) return true;
            } catch (_) {}
            return false;
        }

        _loadRefreshConfig() {
            const hasPat = this._hasAnyGitHubToken();
            const defaults = {
                focusedSec: hasPat ? 90 : 0,
                backgroundSec: 0,
                wakeThresholdSec: 20,
                autoReload: true,
                userPickedFocused: false
            };
            try {
                const raw = localStorage.getItem('tv_commit_refresh_settings_v1');
                if (!raw) return defaults;
                const parsed = JSON.parse(raw);
                const userPicked = Boolean(parsed.userPickedFocused);
                const focusedSec = (!hasPat && !userPicked)
                    ? 0
                    : (parsed.focusedSec !== undefined ? Number(parsed.focusedSec) : defaults.focusedSec);
                return {
                    focusedSec,
                    backgroundSec: parsed.backgroundSec !== undefined ? Number(parsed.backgroundSec) : defaults.backgroundSec,
                    wakeThresholdSec: parsed.wakeThresholdSec !== undefined ? Number(parsed.wakeThresholdSec) : defaults.wakeThresholdSec,
                    autoReload: parsed.autoReload !== undefined ? Boolean(parsed.autoReload) : defaults.autoReload,
                    userPickedFocused: userPicked
                };
            } catch (_) {
                return defaults;
            }
        }

        _saveRefreshConfig(partial) {
            const nextPatch = { ...partial };
            if (nextPatch.focusedSec !== undefined) nextPatch.userPickedFocused = true;
            this.refreshConfig = { ...this._loadRefreshConfig(), ...nextPatch };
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

        _triggerReloadNow(targetSha, { fromBroadcast = false } = {}) {
            this._cancelAutoReloadTimer();
            const now = Date.now();
            const shaStr = String(targetSha || '');
            let verTok = String(now).slice(0, 12);
            try {
                verTok = String(
                    shaStr ||
                    (this.liveDeployedBuild && (this.liveDeployedBuild.short_sha || this.liveDeployedBuild.sha)) ||
                    (this.remoteCommit && (this.remoteCommit.short_sha || this.remoteCommit.sha)) ||
                    now
                ).slice(0, 12);
const isTab=window.TV_APP_PREVIEW_SCOPE==='tab',curBase=window.TV_APP_BASE||'';
(isTab?sessionStorage:localStorage).setItem(isTab?'tv_app_ver_tab':'tv_app_ver',verTok);
if(isTab){if(curBase)localStorage.removeItem('tv_asset_manifest_snap_v1::'+curBase);}
else for(let i=localStorage.length-1;i>=0;i--){const k=localStorage.key(i);if(k&&k.startsWith('tv_asset_manifest_snap_v1::'))localStorage.removeItem(k);}
sessionStorage.setItem('tv_commit_last_autoreload_sha',shaStr);
sessionStorage.setItem('tv_commit_last_autoreload_ts',String(now));
if(!fromBroadcast&&!isTab){const msg={type:'tv_reload_build',sha:shaStr,verTok,base:curBase,branch:getActiveBranchName(this),from:this._tabId,ts:now};
                    try { localStorage.setItem('tv_commit_reload_broadcast_v1', JSON.stringify(msg)); } catch (_) {}
                    try {
                        if (this._bc) this._bc.postMessage(msg);
                        else if (typeof BroadcastChannel === 'function') {
                            const ch = new BroadcastChannel('tv_commit_reload_sync_v1');
                            ch.postMessage(msg);
                            ch.close();
                        }
                    } catch (_) {}
                }
            } catch (_) {}
            window.location.reload();
        }

        _handleCrossTabReloadSignal(msg) {
            if (!msg || msg.type !== 'tv_reload_build' || msg.from === this._tabId || window.TV_APP_PREVIEW_SCOPE === 'tab') return;
            if (msg.base && window.TV_APP_BASE && msg.base !== window.TV_APP_BASE) return;
            const ts = Number(msg.ts || 0);
            if (!Number.isFinite(ts) || ts <= this._bootTs || (Date.now() - ts) > 120000) return;
            this.refreshConfig = this._loadRefreshConfig();
            if (!this.refreshConfig || this.refreshConfig.autoReload === false) return;
            const loadedSha = (this.loadedBuild && this.loadedBuild.sha) ? String(this.loadedBuild.sha) : '';
            if (msg.sha && loadedSha && loadedSha === String(msg.sha)) return;
            try {
                const lastTs = Number(sessionStorage.getItem('tv_commit_last_autoreload_ts') || 0);
                if (Number.isFinite(lastTs) && (Date.now() - lastTs) < 20000) return;
            } catch (_) {}
            this._triggerReloadNow(msg.sha || msg.verTok, { fromBroadcast: true });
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
            return true;
        }

        init() {
            const boot = () => {
                this.mount();
                let refreshed = false;
                const runRefresh = () => {
                    if (refreshed) return;
                    refreshed = true;
                    const cdn = getActiveCdn();
                    const hasPat = this._hasAnyGitHubToken();
                    this.refresh({ checkRemote: cdn === 'hf' || hasPat, force: false });
                };
                if (window.__tvChartReady) {
                    setTimeout(runRefresh, 80);
                } else {
                    window.addEventListener('tv:chartReady', () => setTimeout(runRefresh, 80), { once: true });
                    setTimeout(runRefresh, 25000);
                }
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
                if (this.isPopoverOpen) this._updateUsageCardInPlace();
            });

            const markUnfocused = () => {
                if (!this._isWindowFocusedAndVisible() && !this.unfocusedSince) {
                    this.unfocusedSince = Date.now();
                }
                if (this._mounted && this.isPopoverOpen) this.render();
            };

            const onReturnFocus = () => {
                if (typeof document !== 'undefined' && document.hidden) return;
                try {
                    const rawBcast = localStorage.getItem('tv_commit_reload_broadcast_v1');
                    if (rawBcast) this._handleCrossTabReloadSignal(JSON.parse(rawBcast));
                } catch (_) {}
                const now = Date.now();
                const awayMs = this.unfocusedSince ? (now - this.unfocusedSince) : 0;
                this.unfocusedSince = 0;
                const wakeMs = Math.max(20000, Number(this.refreshConfig.wakeThresholdSec || 20) * 1000);
                const cooldownMs = 90000;
                const sinceLastCheck = now - (this.lastCheckedAt || 0);
                const sinceLastRemote = now - (this.lastRemoteCheckedAt || 0);
                if (awayMs >= wakeMs && sinceLastCheck >= cooldownMs && Number(this.refreshConfig.focusedSec) !== 0) {
                    this.refresh({ checkRemote: sinceLastRemote >= cooldownMs, force: false });
                } else if (this._mounted && this.isPopoverOpen) {
                    this.render();
                }
            };

            document.addEventListener('visibilitychange', () => {
                if (document.hidden) markUnfocused();
                else onReturnFocus();
            });
            try {
                if (typeof BroadcastChannel === 'function') {
                    this._bc = new BroadcastChannel('tv_commit_reload_sync_v1');
                    this._bc.onmessage = (ev) => this._handleCrossTabReloadSignal(ev && ev.data);
                }
            } catch (_) {}
            window.addEventListener('storage', (e) => {
                if (!e || !e.newValue) return;
                if (e.key === 'tv_commit_reload_broadcast_v1') {
                    try { this._handleCrossTabReloadSignal(JSON.parse(e.newValue)); } catch (_) {}
                } else if (e.key === 'tv_commit_refresh_settings_v1') {
                    this.refreshConfig = this._loadRefreshConfig();
                    if (this._mounted) this.render();
                }
            });
            window.addEventListener('blur', () => {
                setTimeout(markUnfocused, 60);
            });
            window.addEventListener('focus', onReturnFocus);

            // Unified 1s clock + scheduler so countdown reaches 0s cleanly and immediately refreshes
            setInterval(() => {
                if (!this._mounted) return;
                const now = Date.now(), isFocused = this._isWindowFocusedAndVisible();
                const rawTarget = isFocused ? Number(this.refreshConfig.focusedSec) : Number(this.refreshConfig.backgroundSec);
                const effSec = this._getEffectiveTargetSec(rawTarget, isFocused);
                const stNow = this.computeFrontendState();
                const isProg = Boolean(stNow && /^(deploying|pending_pages|deploying_newer|pending_newer)$/.test(stNow.kind));
                if (Number.isFinite(effSec) && effSec > 0 && now >= this.rateLimitedUntil) {
                    const intervalMs = effSec * 1000;
                    if ((now - (this.lastCheckedAt || 0)) >= intervalMs) {
                        const needRemote = (now - (this.lastRemoteCheckedAt || 0)) >= (isProg ? Math.min(intervalMs, 28000) : intervalMs);
                        this.refresh({ checkRemote: needRemote, force: Boolean(isProg && needRemote) });
                    }
                } else if (isFocused && (now - (this.lastCheckedAt || 0)) >= 30000) {
                    // Always poll free static build_info.json (0 GitHub API quota) on visible tabs so new deploys auto-reload
                    this.refresh({ checkRemote: false, force: false });
                }
                if (this.isPopoverOpen && !document.hidden) this._updateLiveClock();
            }, 1000);
            setInterval(() => {
                if (this._mounted && !document.hidden && !this.isPopoverOpen) this.render();
            }, 20000);
        }

        _getEffectiveTargetSec(rawTarget, isFocused) {
            if (!Number.isFinite(rawTarget) || rawTarget <= 0) return 0;
            if (!isFocused) return rawTarget;
            const st = this.computeFrontendState();
            const isProg = Boolean(st && (st.kind === 'deploying' || st.kind === 'pending_pages' || st.kind === 'deploying_newer' || st.kind === 'pending_newer'));
            return isProg ? Math.min(rawTarget, 30) : rawTarget;
        }

        mount() {
            if (this._mounted || document.getElementById('tv-commit-pill')) return;
            this._mounted = true;

            if (typeof document !== 'undefined' && document.head && !document.getElementById('tv-commit-anim-style')) {
                const styleTag = document.createElement('style');
                styleTag.id = 'tv-commit-anim-style';
                styleTag.textContent = `@keyframes tvCommitPulseBlue{0%,100%{box-shadow:0 0 0 0 rgba(59,130,246,.55)}50%{box-shadow:0 0 0 4px rgba(59,130,246,0)}}
@keyframes tvCommitPulseAmber{0%,100%{box-shadow:0 0 0 0 rgba(245,158,11,.5)}50%{box-shadow:0 0 0 4px rgba(245,158,11,0)}}
#tv-commit-alert-banner{display:none;align-items:center;justify-content:space-between;gap:8px;padding:6px 11px;min-height:32px;width:fit-content;max-width:100%;border-radius:8px;box-shadow:0 6px 20px rgba(0,0,0,0.22);box-sizing:border-box;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;font-size:11.5px;line-height:1.25;color:#fff}
#tv-commit-alert-banner .tv-cb-msg{display:flex;align-items:center;gap:6px;min-width:0;flex:1 1 auto;overflow:hidden}
#tv-commit-alert-banner .tv-cb-text{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600}
#tv-commit-alert-banner .tv-cb-actions{display:inline-flex;align-items:center;gap:5px;flex-shrink:0}
#tv-commit-popover{--p-bg:#fff;--p-sub:#f8fafd;--p-hov:#f0f3fa;--p-bd:#e0e3eb;--p-bds:#d1d4dc;--p-fg:#131722;--p-mut:#6a6d78;--p-acc:#2962ff;--p-ok:#089981;--p-warn:#d97706;--p-err:#f23645;position:fixed;bottom:38px;right:12px;width:368px;max-width:calc(100vw - 16px);max-height:calc(100dvh - 56px);box-sizing:border-box;overflow:hidden;flex-direction:column;z-index:2147483647;background:var(--p-bg);border:1px solid var(--p-bd);border-radius:8px;box-shadow:0 8px 28px rgba(19,23,34,.18);color:var(--p-fg);font-family:-apple-system,BlinkMacSystemFont,"Trebuchet MS",Roboto,sans-serif;font-size:11.5px;color-scheme:light;display:none;touch-action:pan-y}
#tv-commit-popover-body{flex:1 1 auto;min-height:0;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;padding-bottom:6px}
#tv-commit-popover[data-theme="dark"]{--p-bg:#1e222d;--p-sub:#181c27;--p-hov:#2a2e39;--p-bd:#2a2e39;--p-bds:#363c4e;--p-fg:#d1d4dc;--p-mut:#868993;--p-warn:#f59e0b;color-scheme:dark}
.cbs-hd{position:sticky;top:0;z-index:6;background:var(--p-bg);display:flex;align-items:center;justify-content:space-between;padding:8px 10px 8px 12px;border-bottom:1px solid var(--p-bd)}
@media(max-width:720px){#tv-commit-alert-banner{padding:4px 8px;gap:6px;font-size:11px}#tv-commit-alert-banner #tv-commit-banner-details{display:none}#tv-commit-popover{left:8px;right:8px;width:auto;max-width:calc(100vw - 16px);max-height:calc(100dvh - 24px);transform:none}}
.cbs-st{padding:7px 12px;border-bottom:1px solid var(--p-bd);font-size:11px;font-weight:600;line-height:1.35}
.cbs-sec{padding:8px 12px;border-bottom:1px solid var(--p-bd)}
.cbs-grid{display:grid;grid-template-columns:72px minmax(0,1fr);row-gap:5px;column-gap:8px;font-size:11px;align-items:baseline}
.cbs-k{color:var(--p-mut)}.cbs-v{min-width:0;overflow-wrap:anywhere}
.cbs-btn{background:var(--p-bg);color:var(--p-fg);border:1px solid var(--p-bds);border-radius:4px;padding:4px 9px;font-size:11px;font-weight:600;cursor:pointer;transition:transform 0.08s ease,background-color 0.14s ease,border-color 0.14s ease,filter 0.12s ease}.cbs-btn:hover{background:var(--p-hov);border-color:var(--p-acc)}.cbs-btn:active{transform:translateY(1px) scale(0.96)}
.cbs-pri{background:var(--p-acc);color:#fff;border-color:var(--p-acc)}.cbs-pri:hover{background:#1e53e5;filter:brightness(1.06)}
#tv-commit-popover button:not(:disabled),#tv-commit-popover a,.cbs-det summary{transition:transform 0.08s ease,filter 0.12s ease,background-color 0.14s ease,border-color 0.14s ease}
#tv-commit-popover button:not(.cbs-btn):not(:disabled):hover,#tv-commit-popover a:hover,.cbs-det summary:hover{filter:brightness(0.9);opacity:0.92}
#tv-commit-popover button:not(:disabled):active,#tv-commit-popover a:active,.cbs-det summary:active{transform:translateY(1px) scale(0.95)}
#tv-commit-pill{transition:transform 0.08s ease,background-color 0.14s ease,border-color 0.14s ease,box-shadow 0.14s ease,filter 0.12s ease}#tv-commit-pill:hover{filter:brightness(0.97)}#tv-commit-pill:active{transform:translateY(1px) scale(0.95)}
#tv-commit-alert-banner button,#tv-commit-alert-banner a{transition:transform 0.08s ease,filter 0.14s ease,box-shadow 0.14s ease,background-color 0.14s ease}
#tv-commit-alert-banner button:hover,#tv-commit-alert-banner a:hover{filter:brightness(1.12);box-shadow:0 1px 4px rgba(0,0,0,0.28)}
#tv-commit-alert-banner button:active,#tv-commit-alert-banner a:active{transform:translateY(1px) scale(0.95)!important;filter:brightness(0.88);box-shadow:none}
.cbs-sel{background:var(--p-bg);color:var(--p-fg);border:1px solid var(--p-bds);border-radius:4px;padding:3px 6px;font-size:11px;cursor:pointer}
.cbs-det summary{cursor:pointer;color:var(--p-mut);font-size:11px;font-weight:600;list-style:none;padding:7px 12px;user-select:none;display:flex;align-items:center;justify-content:space-between}
.cbs-det summary::-webkit-details-marker{display:none}.cbs-det[open] summary{color:var(--p-acc);border-bottom:1px solid var(--p-bd)}
.cbs-ft{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 12px;background:var(--p-sub);border-top:1px solid var(--p-bd)}`;
                document.head.appendChild(styleTag);
            }

            const pill = document.createElement('div');
            pill.id = 'tv-commit-pill';
            pill.style.cssText = 'position:relative;pointer-events:auto;background:#ffffff;border:1px solid #d1d4dc;border-radius:5px;height:22px;box-sizing:border-box;padding:0 6px;display:inline-flex;align-items:center;gap:4px;font-family:-apple-system,BlinkMacSystemFont,"Trebuchet MS",Roboto,sans-serif;font-size:11px;font-weight:600;color:#131722;cursor:pointer;user-select:none;flex-shrink:0';
            pill.title = 'Commit & Deploy Status (Click for details)';
            pill.addEventListener('click', (e) => {
                e.stopPropagation();
                this.togglePopover();
            });
            let dock = document.getElementById('tv-dock-status-slot') || document.getElementById('tv-bottom-status-dock');
            if (!dock) {
                dock = document.createElement('div');
                dock.id = 'tv-bottom-status-dock';
                dock.style.cssText = 'position:fixed;bottom:38px;right:12px;z-index:99998;display:inline-flex;align-items:center;gap:6px;pointer-events:none;opacity:0;transition:opacity 0.15s ease;';
                document.body.appendChild(dock);
                setTimeout(() => { if (!window.__tvBottomDockActive && window.__tvBottomDockFailed && dock.children.length > 0 && dock.style.display !== 'none') dock.style.opacity = '1'; }, 5000);
            }
            dock.insertBefore(pill, dock.firstChild);
            this.pill = pill;

            const pop = document.createElement('div');
            pop.id = 'tv-commit-popover';
            pop.style.display = 'none';
            pop.addEventListener('click', (e) => e.stopPropagation());
            document.body.appendChild(pop);
            this.popover = pop;

            const banner = document.createElement('div');
            banner.id = 'tv-commit-alert-banner';
            banner.style.cssText = 'position:fixed;bottom:40px;right:12px;z-index:2147483647;';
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
            window.addEventListener('resize', () => this.syncPosition());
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

        syncPosition(){const p=this.popover;if(!p||!this.isPopoverOpen)return;const vw=innerWidth||document.documentElement?.clientWidth||1200,vh=innerHeight||document.documentElement?.clientHeight||800,m=vw<=720,d=8;let r=null;try{const b=this.pill?.isConnected?this.pill.getBoundingClientRect():null;if(b&&b.width>0&&b.height>0)r=b}catch(_){}if(m){p.style.left=`${d}px`;p.style.right=`${d}px`;p.style.width='auto'}else{const w=Math.min(372,vw-16);p.style.width=`${w}px`;p.style.left='auto';p.style.right=`${Math.max(d,Math.min(vw-w-d,r?Math.round(vw-r.right):12))}px`}if(r&&r.top<vh*0.45){const t=Math.max(d,Math.round(r.bottom+6));p.style.top=`${t}px`;p.style.bottom='auto';p.style.maxHeight=`${Math.max(180,vh-t-d)}px`}else if(r){const b=Math.max(d,Math.round(vh-r.top+6));p.style.bottom=`${b}px`;p.style.top='auto';p.style.maxHeight=`${Math.max(180,vh-b-d)}px`}else{const f=m?44:40;p.style.top='auto';p.style.bottom=`${f}px`;p.style.maxHeight=`${Math.max(180,vh-f-d)}px`}}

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
            this.popover.style.display = this.isPopoverOpen ? 'flex' : 'none';
            this.render();
            if (this.isPopoverOpen) {
                this.syncPosition();
                requestAnimationFrame(() => this.syncPosition());
                const cdn = getActiveCdn();
                const hasPat = this._hasAnyGitHubToken();
                if (window.TVBranchSwitcher && typeof window.TVBranchSwitcher.fetchPreviews === 'function') {
                    window.TVBranchSwitcher.fetchPreviews(true).then(() => {
                        if (this.isPopoverOpen) {
                            this.render();
                            this.syncPosition();
                        }
                    }).catch(() => {});
                }
                this.refresh({ checkRemote: true, force: cdn === 'hf' || hasPat });
                if (window.TVBranchSwitcher && typeof window.TVBranchSwitcher.refreshHfSpacesVisibility === 'function') {
                    window.TVBranchSwitcher.refreshHfSpacesVisibility(false).then(() => {
                        if (this.isPopoverOpen) {
                            this._lastPopoverSig = '';
                            this.render();
                            this.syncPosition();
                        }
                    }).catch(() => {});
                }
            }
        }

        async refresh({ checkRemote = false, force = false } = {}) {
            if (this.isChecking && !force && (Date.now() - (this._checkingSince || 0)) < 12000) return;
            this.isChecking = true;
            this._checkingSince = Date.now();
            const gen = (this._refreshGen = (this._refreshGen || 0) + 1);
            const stuckGuard = setTimeout(() => {
                if (this._refreshGen === gen && this.isChecking) {
                    this.isChecking = false;
                    this.render();
                }
            }, 12500);
            this.render();
            const previewsP = ((this.isPopoverOpen || checkRemote) && window.TVBranchSwitcher && typeof window.TVBranchSwitcher.fetchPreviews === 'function')
                ? window.TVBranchSwitcher.fetchPreviews(Boolean(force)).then(() => { if (this.isPopoverOpen) this.render(); }).catch(() => null)
                : Promise.resolve(null);
            try {
                // 1. Always fetch live build_info.json with cache bypass
                const appBase = (typeof window !== 'undefined' && window.TV_APP_BASE) ? String(window.TV_APP_BASE) : '';
                const buildOpts = { cache: 'no-store' };
                if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') buildOpts.signal = AbortSignal.timeout(6000);
                const buildRes = await fetch(`${appBase}build_info.json?_=${Date.now()}`, buildOpts).catch(() => null);
                if (buildRes && buildRes.ok) {
                    const data = await buildRes.json().catch(() => null);
                    if (data && typeof data === 'object') {
                        if (!this.loadedBuild) {
                            const manSha = (typeof window !== 'undefined' && window.__tvAssetCacheStats && window.__tvAssetCacheStats.manifestSha)
                                ? String(window.__tvAssetCacheStats.manifestSha).trim()
                                : '';
                            if (manSha && data.short_sha && manSha !== String(data.short_sha)) {
                                this.loadedBuild = { ...data, sha: manSha, short_sha: manSha, _fromManifest: true, loadedAt: new Date().toISOString() };
                            } else {
                                this.loadedBuild = { ...data, loadedAt: new Date().toISOString() };
                            }
                            window.__TV_LOADED_BUILD__ = this.loadedBuild;
                        }
                        this.liveDeployedBuild = data;
                        try {
                            const liveVer = String(data.short_sha || data.sha || '').slice(0, 12);
                            if (liveVer) (window.TV_APP_PREVIEW_SCOPE === 'tab' ? sessionStorage : localStorage).setItem(window.TV_APP_PREVIEW_SCOPE === 'tab' ? 'tv_app_ver_tab' : 'tv_app_ver', liveVer);
                        } catch (_) {}
                    }
                }

                if (checkRemote) {
                    const opts = { repoSlug: getRepoSlug(this), branch: getActiveBranchName(this), workflowFile: WORKFLOW_FILE, force: Boolean(force) };
                    if (window.TVBranchSwitcher && typeof window.TVBranchSwitcher.refreshRemoteStatus === 'function') {
                        await window.TVBranchSwitcher.refreshRemoteStatus(this, opts);
                    } else if (getActiveCdn() === 'hf') {
                        const r = await fetch(`https://huggingface.co/api/spaces/${opts.repoSlug}/commits/main?limit=1&_=${Date.now()}`, { cache: 'no-store' }).catch(() => null);
                        const arr = r && r.ok ? await r.json().catch(() => null) : null;
                        const top = Array.isArray(arr) ? arr[0] : null;
                        if (top && top.id) {
                            this.remoteCommit = { provider: 'hf', sha: String(top.id), short_sha: String(top.id).slice(0, 7), committed_at: String(top.date || ''), message: String(top.title || '').split('\n')[0], html_url: `https://huggingface.co/spaces/${opts.repoSlug}/commit/${top.id}` };
                            this.latestWorkflowRun = null;
                        }
                    } else if (Date.now() >= this.rateLimitedUntil) {
                        const tokens = await this._resolveGitHubTokens();
                        if (tokens.length > 0 && !this._hasResolvedPat) { this._hasResolvedPat = true; this.refreshConfig = this._loadRefreshConfig(); }
                        if (tokens.length > 0 || force) {
                            this.lastRemoteCheckedAt = Date.now();
                            const { cRes, rRes } = await this._fetchGitHubStatusPair(tokens);
                            if (cRes && cRes.ok) { const c = await cRes.json().catch(() => null); if (c && c.sha) this.remoteCommit = { provider: 'gh', sha: c.sha, short_sha: c.sha.slice(0, 7), committed_at: c.commit?.committer?.date || '', message: String(c.commit?.message || '').split('\n')[0], html_url: c.html_url || '' }; }
                            if (rRes && rRes.ok) { const r = await rRes.json().catch(() => null); const run = r && r.workflow_runs && r.workflow_runs[0]; if (run) this.latestWorkflowRun = { id: run.id, run_number: run.run_number, status: run.status, conclusion: run.conclusion, head_sha: run.head_sha, short_sha: String(run.head_sha || '').slice(0, 7), html_url: run.html_url }; }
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
                await previewsP;
            } finally {
                clearTimeout(stuckGuard);
                if (this._refreshGen === gen) {
                    this.lastCheckedAt = Date.now();
                    this.isChecking = false;
                }
                this.render();
            }
        }

        computeFrontendState() {
            const loaded = this.loadedBuild;
            const live = this.liveDeployedBuild;
            const remote = this.remoteCommit;
            const wf = this.latestWorkflowRun;
            const activeCdn = getActiveCdn();
            const cdnLabel = activeCdn === 'hf' ? 'HF Mirror' : 'GitHub Pages';

            const loadedSha = (loaded && loaded.sha) || '';
            const liveSha = (live && live.sha) || '';
            const remoteSha = (remote && remote.provider !== 'hf' && remote.sha) || '';

            const loadedShort = (loaded && loaded.short_sha) || 'local';
            const liveShort = (live && live.short_sha) || '';
            const remoteShort = (remote && remote.short_sha) || '';
            const curBr = getActiveBranchName(this);

            const hasLiveUpdate = Boolean(loadedShort && liveShort && loadedSha !== liveSha && loadedShort !== liveShort);

            if (activeCdn === 'hf') {
                if (hasLiveUpdate) {
                    return {
                        kind: 'reload_needed',
                        dot: '#3b82f6',
                        border: 'rgba(59, 130, 246, 0.75)',
                        badgeText: `Update ${liveShort} Live · Reload`,
                        headline: `New commit ${liveShort} is live on ${cdnLabel} (this tab is on ${loadedShort})`,
                        severity: 'update'
                    };
                }
                const hfAt = (remote && remote.provider === 'hf' && remote.committed_at) ? Date.parse(remote.committed_at) : 0;
                const depAt = (live && live.deployed_at) ? Date.parse(live.deployed_at) : 0;
                const hfSyncPending = Boolean(hfAt && depAt && (hfAt - depAt) > 45000);
                if (hfSyncPending) {
                    return {
                        kind: 'pending_pages',
                        dot: '#f59e0b',
                        border: 'rgba(245, 158, 11, 0.65)',
                        badgeText: `HF Syncing · ${loadedShort}`,
                        headline: `HF Space repo updated (${remoteShort}), CDN rebuild finishing (tab: ${loadedShort})`,
                        severity: 'warn'
                    };
                }
                if (loadedSha) {
                    return {
                        kind: 'current',
                        dot: '#10b981',
                        border: 'rgba(16, 185, 129, 0.45)',
                        badgeText: `${loadedShort} · ${formatAge(loaded.committed_at || loaded.deployed_at)} · HF`,
                        headline: `Running latest commit ${loadedShort} on ${cdnLabel} (${formatAge(loaded.committed_at)})`,
                        severity: 'ok'
                    };
                }
                return {
                    kind: 'fallback',
                    dot: '#9ca3af',
                    border: 'rgba(255, 255, 255, 0.16)',
                    badgeText: `${loadedShort} · HF`,
                    headline: `Loaded fallback metadata (${loadedShort}) on ${cdnLabel}`,
                    severity: 'neutral'
                };
            }

            const wfMatchesRemote = Boolean(wf && wf.head_sha && remoteSha && wf.head_sha === remoteSha);
            const hasNewerBeyondLive = Boolean(remoteSha && liveSha && remoteSha !== liveSha);
            const wfDeploying = Boolean(wfMatchesRemote && wf && ['queued', 'in_progress', 'waiting', 'pending'].includes(wf.status));
            const wfFailed = Boolean(wfMatchesRemote && wf && wf.status === 'completed' && wf.conclusion && wf.conclusion !== 'success');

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
                    headline: `${cdnLabel} at ${liveShort}, awaiting ${remoteShort} (tab is on ${loadedShort})`,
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
                    headline: `New commit ${liveShort} is live on ${cdnLabel} (this tab is on ${loadedShort})${extraNote}`,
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
                if (!wfMatchesRemote) {
                    return {
                        kind: 'awaiting_run',
                        dot: '#f59e0b',
                        border: 'rgba(245, 158, 11, 0.7)',
                        badgeText: `Awaiting CI · ${remoteShort}`,
                        headline: `GitHub ${curBr} is at ${remoteShort}, no Actions run started yet (deployed: ${loadedShort})`,
                        severity: 'warn'
                    };
                }
                return {
                    kind: 'pending_pages',
                    dot: '#f59e0b',
                    border: 'rgba(245, 158, 11, 0.65)',
                    badgeText: `Pages ${loadedShort} · Latest ${remoteShort}`,
                    headline: `GitHub ${curBr} is at ${remoteShort}, Pages CDN still serving ${loadedShort}`,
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
                    ? `Local/untagged build (${loadedShort}); GitHub ${curBr} is ${remoteShort}`
                    : `Loaded fallback build metadata (${loadedShort})`,
                severity: 'neutral'
            };
        }

        async _resolveGitHubTokens() {
            if (window.MT5API && typeof window.MT5API._resolveAllGitHubPats === 'function') {
                return window.MT5API._resolveAllGitHubPats();
            }
            return [];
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
                const ghSig = (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') ? AbortSignal.timeout(7000) : undefined;
                const [cRes, rRes] = await Promise.all([
                    fetch(`https://api.github.com/repos/${repoSlug}/commits/${activeBranch}?_=${ts}`, { headers: ghHeaders, cache: 'no-store', signal: ghSig }).catch(() => null),
                    fetch(`https://api.github.com/repos/${repoSlug}/actions/workflows/${WORKFLOW_FILE}/runs?branch=${activeBranch}&per_page=1&_=${ts}`, { headers: ghHeaders, cache: 'no-store', signal: ghSig }).catch(() => null)
                ]);
                lastPair = { cRes, rRes };
                if ((cRes && cRes.ok) || (rRes && rRes.ok)) {
                    const scopes = String((cRes && cRes.headers && cRes.headers.get('X-OAuth-Scopes')) || (rRes && rRes.headers && rRes.headers.get('X-OAuth-Scopes')) || '');
                    if (tok && (/\bworkflow\b/.test(scopes) || (!scopes && tok.startsWith('github_pat_')))) {
                        this._workflowDispatchToken = tok;
                    }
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

        async _dispatchWorkflowRun(targetSha, isAuto = false) {
            if (window.TVBranchSwitcher && typeof window.TVBranchSwitcher.dispatchWorkflowRun === 'function') {
                return window.TVBranchSwitcher.dispatchWorkflowRun(this, targetSha, isAuto, {
                    repoSlug: getRepoSlug(this),
                    branch: getActiveBranchName(this),
                    workflowFile: WORKFLOW_FILE
                });
            }
            return false;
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
            const isProgressKind = Boolean(st.kind === 'awaiting_run' || st.kind === 'deploying' || st.kind === 'pending_pages' || st.kind === 'deploying_newer' || st.kind === 'pending_newer');

            let pillText = '';
            if (st.kind === 'reload_needed') {
                pillText = autoCountdownSec > 0 ? `Update ${autoCountdownSec}s` : 'Update';
            } else if (st.kind === 'awaiting_run') {
                pillText = 'Pending CI';
            } else if (isProgressKind) {
                pillText = 'Building';
            } else if (st.kind === 'deploy_failed') {
                pillText = 'Failed';
            }

            const mm = (bridgeAllowed && window.TVBranchSwitcher && typeof window.TVBranchSwitcher.getMismatchState === 'function')
                ? window.TVBranchSwitcher.getMismatchState(this, curBranch, loaded, be)
                : null;
            const hasMm = Boolean(mm && mm.isMismatch && !mm.dismissed);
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
            const nextPillHtml = `<span style="width:6px;height:6px;border-radius:50%;background:${pillDot};flex-shrink:0;"></span><svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="8" cy="8" r="2.5"/><path d="M2 8h3.5M10.5 8H14"/></svg>${pillText ? `<span>${escapeHtml(pillText)}</span>` : ''}`;
            if (this._lastPillHtml !== nextPillHtml) {
                this._lastPillHtml = nextPillHtml;
                this.pill.innerHTML = nextPillHtml;
            }

            this.renderAlertBanner(st, loaded, live, remote, wf, mm);
            this.syncPosition();
            if (this.isPopoverOpen && this.popover) {
                this.renderPopover(st);
            }
        }

        getMismatchMuted(pairKey) {
            return Boolean(window.TVBranchSwitcher && typeof window.TVBranchSwitcher._isPairDismissed === 'function' && window.TVBranchSwitcher._isPairDismissed(pairKey));
        }

        renderAlertBanner(st, loaded, live, remote, wf, mm = null) {
            if (!this.alertBanner) return;
            const b = this.alertBanner;
            const alertKey = `${st.kind}:${live.short_sha || remote.short_sha || ''}`;
            const suppressedPrimary = Boolean(st.kind === 'current' || st.kind === 'fallback' || (this._dismissedAlertKey && this._dismissedAlertKey === alertKey));

            if (suppressedPrimary) {
                if (mm && mm.isMismatch && !mm.dismissed && window.TVBranchSwitcher && typeof window.TVBranchSwitcher.renderMismatchBanner === 'function') {
                    window.TVBranchSwitcher.renderMismatchBanner(b, mm, this);
                    if (window.TVNotify && typeof window.TVNotify.placeBanner === 'function') {
                        window.TVNotify.placeBanner(b, 'branch:' + mm.key, document.getElementById('tv-commit-banner-layer'));
                    }
                    return;
                }
                b.style.display = 'none';
                b.style.animation = 'none';
                return;
            }
            if (window.TVBranchSwitcher && typeof window.TVBranchSwitcher.renderBuildAlertBanner === 'function') {
                window.TVBranchSwitcher.renderBuildAlertBanner(this, st, loaded, live, remote, wf, {
                    escapeHtml,
                    repoSlug: getRepoSlug(this),
                    workflowFile: WORKFLOW_FILE
                });
                return;
            }
            if (!this._loadingBannerMod && typeof window.TVLazyLoadFeature === 'function') {
                this._loadingBannerMod = true;
                window.TVLazyLoadFeature('features/branch_switcher.js?v=20261219devsync6', { immediate: true })
                    .then(() => { this._loadingBannerMod = false; this.render(); }, () => { this._loadingBannerMod = false; });
            }
        }

        _fmtSec(sec) {
            const s = Math.max(0, Math.floor(sec));
            const h = Math.floor(s / 3600);
            const m = Math.floor((s % 3600) / 60);
            const rem = s % 60;
            if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m ${String(rem).padStart(2, '0')}s`;
            if (m > 0) return `${m}m ${String(rem).padStart(2, '0')}s`;
            return `${rem}s`;
        }

        _getLiveTimingText() {
            const now = Date.now();
            const checkedTxt = this.lastCheckedAt
                ? `Checked ${this._fmtSec((now - this.lastCheckedAt) / 1000)} ago`
                : 'Not checked yet';
            const isFocused = this._isWindowFocusedAndVisible();
            const rawTarget = isFocused
                ? Number(this.refreshConfig && this.refreshConfig.focusedSec)
                : Number(this.refreshConfig && this.refreshConfig.backgroundSec);
            const targetSec = this._getEffectiveTargetSec(rawTarget, isFocused);
            let nextTxt = '';
            if (!Number.isFinite(targetSec) || targetSec <= 0) {
                nextTxt = isFocused ? 'Next: Manual' : 'Next: Paused';
            } else if (this.rateLimitedUntil > now) {
                nextTxt = `Cooldown ${this._fmtSec((this.rateLimitedUntil - now) / 1000)}`;
            } else {
                const remSec = Math.max(0, Math.ceil((targetSec * 1000 - (now - (this.lastCheckedAt || now))) / 1000));
                nextTxt = `Next ${this._fmtSec(remSec)}`;
            }
            return `${checkedTxt} · ${nextTxt}`;
        }

        _updateLiveClock() {
            const el = (typeof document !== 'undefined') ? document.getElementById('tv-commit-live-timing') : null;
            if (el) el.textContent = this._getLiveTimingText();
        }

        _updateUsageCardInPlace() {
            clearTimeout(this._usageUpdTimer);
            this._usageUpdTimer = setTimeout(() => {
                const slot = document.getElementById('tv-gh-usage-card-slot');
                if (!slot) return;
                const html = this._renderGitHubQuotaCard();
                if (slot._lastHtml === html) return;
                slot._lastHtml = html;
                slot.innerHTML = html;
                this._bindUsageButtons();
            }, 80);
        }

        _bindUsageButtons() {
            const clearUsageBtn = document.getElementById('tv-gh-usage-clear-btn');
            if (clearUsageBtn) {
                clearUsageBtn.onclick = () => {
                    if (window.TVGitHubQuotaTracker) window.TVGitHubQuotaTracker.clear();
                    if (window.TVHfQuotaTracker) window.TVHfQuotaTracker.clear();
                    this._updateUsageCardInPlace();
                };
            }
            const detUsageBtn = document.getElementById('tv-gh-usage-details-btn');
            if (detUsageBtn) {
                detUsageBtn.onclick = (ev) => {
                    if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
                    detUsageBtn.disabled = true;
                    detUsageBtn.textContent = 'Opening…';
                    const openMod = () => {
                        detUsageBtn.disabled = false;
                        detUsageBtn.textContent = 'Details ↗';
                        if (window.TVGitHubApiInspector) window.TVGitHubApiInspector.open();
                    };
                    if (window.TVGitHubApiInspector) openMod();
                    else if (typeof window.TVLazyLoadFeature === 'function') {
                        window.TVLazyLoadFeature('features/github_api_inspector.js?v=20261207gh4', { immediate: true }).then(openMod, openMod);
                    }
                };
            }
        }

        renderPopover(st) {
            const act = (this.popover && typeof document !== 'undefined') ? document.activeElement : null;
            if (act && this.popover.contains(act) && (act.tagName === 'SELECT' || act.tagName === 'INPUT')) {
                const hdrChk = this.popover.querySelector('#tv-commit-hdr-checking');
                if (hdrChk) hdrChk.style.display = this.isChecking ? 'inline' : 'none';
                if (!act._tvDeferredRenderBound) {
                    act._tvDeferredRenderBound = true;
                    act.addEventListener('blur', () => {
                        act._tvDeferredRenderBound = false;
                        if (this.isPopoverOpen) this.render();
                    }, { once: true });
                }
                return;
            }
            const loaded = this.loadedBuild || {};
            const live = this.liveDeployedBuild || {};
            const remote = this.remoteCommit || {};
            const wf = this.latestWorkflowRun || {};
            const bridgeAllowed = this.hasAuthenticatedBridgeConfig();
            const be = bridgeAllowed ? (this.bridgeBuild || {}) : {};

            const isDark = Boolean((window.TVBottomDock && typeof window.TVBottomDock.getTheme === 'function' && window.TVBottomDock.getTheme().isDark) || document.documentElement.classList.contains('theme-dark'));
            this.popover.setAttribute('data-theme', isDark ? 'dark' : 'light');

            const bannerColors = {
                ok: { bg: isDark ? 'rgba(8,153,129,0.14)' : 'rgba(8,153,129,0.08)', fg: 'var(--p-ok)' },
                update: { bg: isDark ? 'rgba(41,98,255,0.16)' : '#eff6ff', fg: 'var(--p-acc)' },
                warn: { bg: isDark ? 'rgba(245,158,11,0.14)' : '#fffbeb', fg: 'var(--p-warn)' },
                error: { bg: isDark ? 'rgba(242,54,69,0.16)' : '#fef2f2', fg: 'var(--p-err)' },
                neutral: { bg: 'var(--p-sub)', fg: 'var(--p-mut)' }
            }[st.severity || 'neutral'];

            const wfMatchesGh = Boolean(wf && wf.head_sha && remote && remote.sha && wf.head_sha === remote.sha);
            const wfWorkflowUrl = `https://github.com/${getRepoSlug(this)}/actions/workflows/${WORKFLOW_FILE}`;
            const wfLabel = (remote && remote.sha && wf && wf.head_sha && !wfMatchesGh)
                ? `No Actions run yet (last: #${wf.run_number || '?'} on ${wf.short_sha || ''})`
                : (wf.status
                    ? `${wf.status}${wf.conclusion ? ` (${wf.conclusion})` : ''}${wf.run_number ? ` · #${wf.run_number}` : ''}`
                    : 'Unknown');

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

const bodyHtml = `<div class="cbs-hd">
<div style="font-weight:700;font-size:12.5px;display:flex;align-items:center;gap:6px;">
<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="var(--p-acc)" stroke-width="1.7" aria-hidden="true"><circle cx="8" cy="8" r="2.5"/><path d="M2 8h3.5M10.5 8H14"/></svg>
<span>Deploy &amp; Status</span>
<span id="tv-commit-hdr-checking" style="font-size:10px;color:var(--p-acc);font-weight:600;display:${this.isChecking ? 'inline' : 'none'};">Checking…</span>
</div>
<button id="tv-commit-close-btn" type="button" aria-label="Close Deploy Status" title="Close" style="background:none;border:none;color:var(--p-mut);cursor:pointer;width:28px;height:28px;border-radius:6px;display:inline-flex;align-items:center;justify-content:center;padding:0;flex-shrink:0;"><svg width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M3 3l8 8M11 3l-8 8"/></svg></button>
</div>
<div class="cbs-st" style="background:${bannerColors.bg};color:${bannerColors.fg};">${escapeHtml(st.headline)}${escapeHtml(autoCountdownNote)}</div>
<div class="cbs-sec"><div class="cbs-grid">
<span class="cbs-k">Frontend:</span>
<div class="cbs-v" title="${escapeHtml(loaded.message || '')}"><code style="font-weight:700;">${escapeHtml(loaded.short_sha || 'dev')}</code>
<span style="color:var(--p-mut);margin-left:4px;">${escapeHtml(formatAge(loaded.committed_at || loaded.deployed_at))}</span>
${live.short_sha && live.short_sha !== loaded.short_sha ? `<span style="color:var(--p-acc);margin-left:6px;font-weight:600;">Live ${escapeHtml(live.short_sha)}</span>` : `<span style="color:var(--p-mut);margin-left:4px;">· Live${live.run_number ? ` #${escapeHtml(live.run_number)}` : ''}</span>`}
</div>
<span class="cbs-k">${getActiveCdn() === 'hf' ? 'HF Space:' : 'GitHub:'}</span>
<div class="cbs-v" title="${escapeHtml(remote.message || '')}">
${getActiveCdn() === 'hf'
? `${remote.short_sha ? `<a href="${escapeHtml(remote.html_url || `https://huggingface.co/spaces/${getRepoSlug(this)}/commits/main`)}" target="_blank" rel="noopener noreferrer" style="color:var(--p-acc);font-family:monospace;font-weight:700;text-decoration:none;">${escapeHtml(remote.short_sha)}</a>` : '<code style="color:var(--p-mut);">—</code>'}
<span style="color:var(--p-mut);margin-left:4px;">${remote.committed_at ? escapeHtml(formatAge(remote.committed_at)) : 'Not fetched'} · HF Direct</span>`
: `${remote.short_sha ? `<a href="${escapeHtml(remote.html_url)}" target="_blank" rel="noopener noreferrer" style="color:var(--p-acc);font-family:monospace;font-weight:700;text-decoration:none;">${escapeHtml(remote.short_sha)}</a>` : '<code style="color:var(--p-mut);">—</code>'}
<span style="color:var(--p-mut);margin-left:4px;">${remote.committed_at ? escapeHtml(formatAge(remote.committed_at)) : (this._hasAnyGitHubToken() ? 'Not fetched' : 'Manual (No PAT)')} · </span>
${(remote.sha && wf.head_sha && !wfMatchesGh) ? `<a href="${escapeHtml(wfWorkflowUrl)}" target="_blank" rel="noopener noreferrer" style="color:var(--p-warn);font-weight:600;text-decoration:underline;">${escapeHtml(wfLabel)}</a>${this._workflowDispatchToken ? ` <button id="tv-commit-pop-dispatch" type="button" class="cbs-btn" style="margin-left:4px;padding:1px 6px;font-size:10px;">▶ Run</button>` : ''}` : (wf.html_url ? `<a href="${escapeHtml(wf.html_url)}" target="_blank" rel="noopener noreferrer" style="color:var(--p-fg);text-decoration:underline;">${escapeHtml(wfLabel)}</a>` : `<span style="color:var(--p-mut);">${escapeHtml(wfLabel)}</span>`)}`}
</div>
${window.TVBranchSwitcher ? window.TVBranchSwitcher.renderSectionHtml(getActiveBranchName(this), escapeHtml) : ''}
<span class="cbs-k">Engine:</span>
<div class="cbs-v" title="${escapeHtml(tvRawVer || 'TradingView Charting Library')}"><code style="font-weight:700;">${escapeHtml(tvShortVer)}</code>${tvMeta ? `<span style="color:var(--p-mut);margin-left:4px;font-size:10px;">${escapeHtml(tvMeta)}</span>` : ''}
<div style="display:flex;align-items:center;flex-wrap:wrap;gap:6px;margin-top:3px;">
${tvLatestVer ? (tvCmp > 0 ? `<span style="font-size:10px;font-weight:700;padding:1px 5px;border-radius:3px;background:#eff6ff;color:var(--p-acc);border:1px solid rgba(41,98,255,0.28);">v${escapeHtml(tvLatestVer)} avail</span>` : `<span style="font-size:10px;font-weight:600;color:var(--p-ok);">✓ Latest</span>`) : ''}
<button id="tv-cl-changelog-btn" type="button" style="background:none;border:none;color:var(--p-mut);font-size:10.5px;font-weight:600;padding:0;cursor:pointer;">${this.isChangelogExpanded ? 'Changelog ▴' : 'Changelog ▾'}</button>
<a href="${escapeHtml(tvDocsUrl)}" target="_blank" rel="noopener noreferrer" style="font-size:10.5px;color:var(--p-acc);text-decoration:none;">Docs ↗</a>
</div></div>
</div>${this.isChangelogExpanded ? this._renderChartEngineChangelog(tvLoadedSemver, tvInfo, tvDocsUrl) : ''}</div>
<div class="cbs-sec">${be && be.short_sha ? `<div class="cbs-grid"><span class="cbs-k">Bridge:</span><div class="cbs-v" title="${escapeHtml(be.message || '')}"><code style="font-weight:700;">${escapeHtml(be.short_sha)}</code><span style="margin-left:4px;color:${be.dirty ? 'var(--p-warn)' : 'var(--p-ok)'};font-weight:600;">${be.dirty ? 'dirty' : 'clean'}</span><span style="color:var(--p-mut);margin-left:4px;">· ${escapeHtml(be.host || 'bridge')} (${escapeHtml(be.branch || 'main')}) · up ${escapeHtml(formatAge(be.started_at))}</span></div>${window.TVBranchSwitcher && typeof window.TVBranchSwitcher.renderBackendExtrasHtml === 'function' ? window.TVBranchSwitcher.renderBackendExtrasHtml(be, getActiveBranchName(this), { esc: escapeHtml, formatAge, formatLocalTime }) : ''}</div>` : `<div style="color:var(--p-mut);font-size:11px;">Bridge: Protected (requires valid token &amp; Gist).</div>`}</div>

                <div id="tv-hf-vis-section">
                    ${window.TVBranchSwitcher && typeof window.TVBranchSwitcher.renderHfControlHtml === 'function' ? window.TVBranchSwitcher.renderHfControlHtml(this, escapeHtml) : ''}
                </div>

                <details id="tv-commit-settings-det" class="cbs-det"${this.isSettingsExpanded ? ' open' : ''}>
                    <summary>
                        <span>Auto-Refresh &amp; API Quota</span>
                        <span style="font-weight:500;">${this._isWindowFocusedAndVisible() ? 'Focused' : 'Paused'} · ${autoReloadOn ? 'Auto-Reload' : 'Manual'} ▾</span>
                    </summary>
                    <div class="cbs-sec" style="background:var(--p-sub);border-bottom:none;">
                        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;font-size:11px;margin-bottom:7px;">
                            <label style="display:flex;flex-direction:column;gap:2px;color:var(--p-mut);">Focused
                                <select id="tv-commit-focused-interval" class="cbs-sel">
                                    ${[{ v: 15, label: '15s' }, { v: 30, label: '30s' }, { v: 60, label: '1m' }, { v: 90, label: this._hasAnyGitHubToken() ? '90s (Default)' : '90s' }, { v: 180, label: '3m' }, { v: 300, label: '5m' }, { v: 0, label: this._hasAnyGitHubToken() ? 'Manual' : 'Manual (No PAT default)' }].map(opt => `<option value="${opt.v}" ${Number(this.refreshConfig.focusedSec) === opt.v ? 'selected' : ''}>${opt.label}</option>`).join('')}
                                </select>
                            </label>
                            <label style="display:flex;flex-direction:column;gap:2px;color:var(--p-mut);">Unfocused
                                <select id="tv-commit-bg-interval" class="cbs-sel">
                                    ${[{ v: 0, label: 'Pause (Default)' }, { v: 300, label: '5m' }, { v: 600, label: '10m' }, { v: 900, label: '15m' }, { v: 1800, label: '30m' }].map(opt => `<option value="${opt.v}" ${Number(this.refreshConfig.backgroundSec) === opt.v ? 'selected' : ''}>${opt.label}</option>`).join('')}
                                </select>
                            </label>
                        </div>
                        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding-bottom:7px;border-bottom:1px solid var(--p-bd);">
                            <span style="font-size:11px;font-weight:600;">Auto-reload tab when update live</span>
                            <button id="tv-commit-auto-reload-btn" type="button" aria-pressed="${autoReloadOn ? 'true' : 'false'}" class="cbs-btn" style="${autoReloadOn ? 'color:var(--p-ok);border-color:var(--p-ok);' : ''}">${autoReloadOn ? 'ON' : 'OFF'}</button>
                        </div>
                        ${window.TVOciIpGuard && window.TVOciIpGuard.renderBuildStatusToggleHtml ? window.TVOciIpGuard.renderBuildStatusToggleHtml() : ''}
                        <div id="tv-gh-usage-card-slot">${this._renderGitHubQuotaCard()}</div>
                    </div>
                </details>
            `;
            const structSig = bodyHtml.replace(/display:(?:inline|none);">Checking…/, 'Checking…');
            let bodySlot = document.getElementById('tv-commit-popover-body');
            let ftEl = this.popover.querySelector('.cbs-ft');
            if (!bodySlot || !ftEl) {
                this.popover.innerHTML = `<div id="tv-commit-popover-body"></div>
                <div class="cbs-ft">
                    <span id="tv-commit-live-timing" style="font-size:10.5px;color:var(--p-mut);font-variant-numeric:tabular-nums;white-space:nowrap;">${escapeHtml(this._getLiveTimingText())}</span>
                    <div style="display:flex;gap:6px;flex-shrink:0;">
                        <button id="tv-commit-check-btn" type="button" class="cbs-btn" style="min-width:56px;">Check</button>
                        <button id="tv-commit-reload-btn" type="button" class="cbs-btn ${showReloadPrimary ? 'cbs-pri' : ''}">Reload Tab</button>
                    </div>
                </div>`;
                bodySlot = document.getElementById('tv-commit-popover-body');
                this._lastPopoverSig = '';
                document.getElementById('tv-commit-check-btn').onclick = () => this.refresh({ checkRemote: true, force: true });
                document.getElementById('tv-commit-reload-btn').onclick = () => this._triggerReloadNow((this.liveDeployedBuild || {}).sha || '');
            }
            const hdrChecking = document.getElementById('tv-commit-hdr-checking');
            if (hdrChecking) hdrChecking.style.display = this.isChecking ? 'inline' : 'none';
            const relBtnFt = document.getElementById('tv-commit-reload-btn');
            if (relBtnFt) relBtnFt.className = `cbs-btn ${showReloadPrimary ? 'cbs-pri' : ''}`;
            this._updateLiveClock();
            if (this._lastPopoverSig === structSig) return;
            this._lastPopoverSig = structSig;
            bodySlot.innerHTML = bodyHtml;

            const closeBtn = document.getElementById('tv-commit-close-btn');
            if (closeBtn) closeBtn.onclick = () => { this.isPopoverOpen = false; this.popover.style.display = 'none'; this.render(); };

            const det = document.getElementById('tv-commit-settings-det');
            if (det) det.addEventListener('toggle', () => { this.isSettingsExpanded = Boolean(det.open); });

            if (window.TVBranchSwitcher) window.TVBranchSwitcher.bindEvents();
            const popDisp = document.getElementById('tv-commit-pop-dispatch');
            if (popDisp) {
                popDisp.onclick = async () => {
                    popDisp.disabled = true;
                    popDisp.textContent = 'Running…';
                    await this._dispatchWorkflowRun((this.remoteCommit && this.remoteCommit.sha) || '', false);
                    this.render();
                };
            }
            if (window.TVOciIpGuard && window.TVOciIpGuard.bindBuildStatusToggle) window.TVOciIpGuard.bindBuildStatusToggle(() => { this._lastPopoverSig = ''; this.renderPopover(st); });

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
            this._bindUsageButtons();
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
            return (window.TVBranchSwitcher && typeof window.TVBranchSwitcher.compareSemver === 'function') ? window.TVBranchSwitcher.compareSemver(a, b) : 0;
        }

        async _fetchTvReleaseInfo(force = false) {
            if (window.TVBranchSwitcher && typeof window.TVBranchSwitcher.fetchTvReleaseInfo === 'function') {
                return window.TVBranchSwitcher.fetchTvReleaseInfo(this, force);
            }
            return this.tvReleaseInfo;
        }

        _renderChartEngineChangelog(loadedSemver, tvInfo, tvDocsUrl) {
            if (window.TVBranchSwitcher && typeof window.TVBranchSwitcher.renderChartEngineChangelog === 'function') {
                return window.TVBranchSwitcher.renderChartEngineChangelog(loadedSemver, tvInfo, tvDocsUrl, {
                    escapeHtml,
                    compareSemver: (a, b) => this._compareSemver(a, b),
                    isFetching: Boolean(this._tvReleaseFetching)
                });
            }
            return `<div style="margin-top:8px;padding:8px;border-top:1px solid var(--p-bd);font-size:10.5px;color:var(--p-mut);"><a href="${escapeHtml(tvDocsUrl)}" target="_blank" rel="noopener noreferrer" style="color:var(--p-acc);">Open TradingView Release Notes ↗</a></div>`;
        }

        _renderGitHubQuotaCard() {
            if (window.TVBranchSwitcher && typeof window.TVBranchSwitcher.renderQuotaCardHtml === 'function') {
                return window.TVBranchSwitcher.renderQuotaCardHtml(this, escapeHtml);
            }
            return `<div style="margin-top:7px;display:flex;justify-content:space-between;align-items:center;font-size:10.5px;color:var(--p-mut);"><span>API Quota</span><span style="display:inline-flex;gap:5px;"><button id="tv-gh-usage-details-btn" type="button" class="cbs-btn" style="padding:1px 6px;font-size:10px;">Details ↗</button><button id="tv-gh-usage-clear-btn" type="button" class="cbs-btn" style="padding:1px 6px;font-size:10px;">Reset</button></span></div>`;
        }
    }

    const monitor = new CommitStatusMonitor();
    window.TVCommitStatus = monitor;
    monitor.init();
})();
