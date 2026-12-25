/**
 * MT5 Fleet Manager Orchestrator (`window.TVMt5FleetUI`)
 * Coordinates modular Accounts, Bridges, and Parquet views with fast auto-recovery and non-blocking feedback.
 */
(function initMt5FleetOrchestrator(global) {
    'use strict';

    function isReady() {
        return Boolean(
            global.TVMt5FleetStyles &&
            global.TVMt5FleetAccountsView &&
            global.TVMt5FleetBridgesView &&
            global.TVMt5FleetParquetView
        );
    }

    function notify(id, type, message, durationMs = 4500) {
        if (global.TVNotify && typeof global.TVNotify.show === 'function') {
            global.TVNotify.show({ id, type, message, durationMs });
            return true;
        }
        return false;
    }

    function getHeaderStatus(theme) {
        const api = global.MT5API;
        const eps = api ? api.getEndpoints() : [];
        const ch = global.TVConnectionHealth;
        if (ch && typeof ch.evaluateMt5Health === 'function') {
            const sum = ch.getFleetSummary(api);
            const activeH = ch.evaluateMt5Health(api, null);
            const counts = sum.total > 0 ? `${sum.online}/${sum.total} Live` : '0 Acc';
            if (activeH.state === 'online') {
                return { text: `${counts} · ${activeH.label}`, color: theme.success, bg: theme.successSoft, border: theme.successBorder };
            }
            if (activeH.state === 'degraded') {
                return { text: `${counts} · ${activeH.label}`, color: theme.warning, bg: theme.warningSoft, border: theme.warningBorder };
            }
            if (sum.online > 0) {
                return { text: `${counts} · Chart: ${activeH.label}`, color: theme.warning, bg: theme.warningSoft, border: theme.warningBorder };
            }
            return { text: `${counts} · ${activeH.label}`, color: theme.error, bg: theme.errorSoft || theme.warningSoft, border: theme.errorBorder || theme.warningBorder };
        }
        const isConn = Boolean(api && api.isConnected);
        const wsOpenCnt = eps.filter(e => {
            const s = api && api.wsSockets ? api.wsSockets.get(e.id) : null;
            return e && e.enabled && s && s.readyState === 1;
        }).length;
        const hasDnsPending = !isConn && eps.some(e => e && e.enabled && e._offlineReason === 'tunnel_dns_nxdomain');
        if (isConn) {
            return { text: wsOpenCnt > 0 ? 'Live · WS' : 'Live', color: theme.success, bg: theme.successSoft, border: theme.successBorder };
        }
        if (hasDnsPending) {
            return { text: 'DNS Auto-Recover', color: theme.warning, bg: theme.warningSoft, border: theme.warningBorder };
        }
        return { text: 'Standby', color: theme.warning, bg: theme.warningSoft, border: theme.warningBorder };
    }

    function ensureHeadStyle(cssText) {
        if (typeof document === 'undefined' || !document.head) return false;
        let st = document.getElementById('tv-fm-head-style');
        if (!st) {
            st = document.createElement('style');
            st.id = 'tv-fm-head-style';
            document.head.appendChild(st);
        }
        if (st.textContent !== cssText) st.textContent = cssText;
        return true;
    }

    function computeLiveSignature(ctx) {
        const api = global.MT5API;
        if (!api) return '';
        const ch = global.TVConnectionHealth;
        const theme = (ctx && typeof ctx.getTheme === 'function') ? ctx.getTheme() : {};
        const hdr = getHeaderStatus(theme).text;
        const eps = (api.getEndpoints ? api.getEndpoints() : []).map(e => {
            const s = api.wsSockets ? api.wsSockets.get(e.id) : null;
            return `${e.id}:${e.enabled ? 1 : 0}:${e.status || ''}:${e._offlineReason || ''}:${s ? s.readyState : -1}`;
        }).join('|');
        const activeId = String(api.getActiveAccount?.()?.id || '');
        const accs = (api.accounts || []).map(a => {
            const aid = String(a.id || '');
            const paused = Boolean(api.isAccountPaused?.(aid));
            const h = ch?.evaluateMt5Health?.(api, a);
            const openCnt = Array.isArray(a.positions) ? a.positions.length : Number(a.positions_count || a.open_positions || 0);
            const ab = a.async_bridge;
            return `${aid}:${a.is_connected ? 1 : 0}:${aid === activeId ? 1 : 0}:${a.trade_allowed ? 1 : 0}:${paused ? 1 : 0}:${a.is_verification_failed ? 1 : 0}:${ab?.attached ? 1 : 0}:${ab?.ready ? 1 : 0}:${openCnt}:${h?.state || ''}:${h?.label || ''}`;
        }).join('|');
        return `${hdr}#${eps}#${accs}`;
    }

    function stopLiveWatch(ctx) {
        if (ctx && ctx._fleetLiveTimer) {
            clearInterval(ctx._fleetLiveTimer);
            ctx._fleetLiveTimer = null;
        }
    }

    function ensureLiveWatch(ctx) {
        if (!ctx || !ctx.isOpen || ctx.viewMode !== 'list') {
            stopLiveWatch(ctx);
            return;
        }
        if (ctx._fleetLiveTimer) return;
        ctx._fleetLiveTimer = setInterval(() => {
            if (!ctx.isOpen || ctx.viewMode !== 'list') {
                stopLiveWatch(ctx);
                return;
            }
            const api = global.MT5API;
            if (!api) return;
            const accs = api.accounts || [];
            const anyOff = accs.some(a => !a.is_connected && !api.isAccountPaused?.(a.id));
            const anyEpOff = (api.getEndpoints?.() || []).some(e => e && e.enabled && e.status !== 'online');
            if (!anyOff && !anyEpOff) {
                stopLiveWatch(ctx);
                syncListModalLive(ctx);
                return;
            }
            if (typeof api.syncAccounts === 'function' && !ctx.switchingAccountId) {
                api.syncAccounts(true).catch(() => {});
            }
            syncListModalLive(ctx);
        }, 2500);
    }

    function syncListModalLive(ctx) {
        const modal = document.getElementById(ctx?.modalId);
        if (!ctx || !modal || !ctx.isOpen || ctx.viewMode !== 'list') return false;
        const sig = computeLiveSignature(ctx);
        const renderedCards = modal.querySelectorAll('.mt5-account-card');
        const accounts = global.MT5API ? (global.MT5API.accounts || []) : [];
        const uniqueCount = new Set(accounts.map(a => `${String(a.login || '').trim()}::${String(a.server || '').trim().toLowerCase()}`)).size;
        const hasEmptyPlaceholder = Boolean(modal.querySelector('.mt5-modal-body div[style*="dashed"]'));
        const isFiltered = Boolean(ctx.fleetSearchQuery || (ctx.fleetFilter && ctx.fleetFilter !== 'all'));
        const countMismatch = !isFiltered && (renderedCards.length !== uniqueCount || (hasEmptyPlaceholder && accounts.length > 0));
        if (sig !== ctx._lastFleetLiveSig || countMismatch) {
            const activeEl = document.activeElement;
            const hadSearchFocus = Boolean(activeEl && activeEl.id === 'tv-fm-acc-search');
            const posStart = hadSearchFocus ? activeEl.selectionStart : null;
            const posEnd = hadSearchFocus ? activeEl.selectionEnd : null;
            ctx._lastFleetLiveSig = sig;
            ctx.renderModal();
            if (hadSearchFocus) {
                const nextIn = document.getElementById(ctx.modalId)?.querySelector('#tv-fm-acc-search');
                if (nextIn) {
                    nextIn.focus();
                    try { nextIn.setSelectionRange(posStart, posEnd); } catch (_) {}
                }
            }
            ensureLiveWatch(ctx);
            return true;
        }
        ctx.updateFleetCardsInPlace?.();
        ensureLiveWatch(ctx);
        return false;
    }

    function buildModalHtml(ctx, theme, accounts, activeAcc, endpoints, discoveryAuthors) {
        const S = global.TVMt5FleetStyles;
        const { SVG, buildCss } = S;
        const st = getHeaderStatus(theme);
        if (ctx) ctx._lastFleetLiveSig = computeLiveSignature(ctx);

        let bodyHtml = '';
        if (ctx.activeTab === 'fleet') {
            if (ctx.viewMode === 'list') {
                bodyHtml = global.TVMt5FleetAccountsView.renderAccountsHtml(ctx, theme, accounts, activeAcc);
            } else {
                bodyHtml = ctx._renderLegacySubViewHtml(theme, accounts, activeAcc);
            }
        } else if (ctx.activeTab === 'parquet') {
            bodyHtml = global.TVMt5FleetParquetView.renderParquetHtml(ctx, theme);
        } else {
            bodyHtml = global.TVMt5FleetBridgesView.renderBridgesHtml(ctx, theme);
        }

        const cssText = buildCss(theme);
        const inlineStyleTag = ensureHeadStyle(cssText) ? '' : `<style>${cssText}</style>`;

        return `
            ${inlineStyleTag}
            <div class="tv-fm-shell">
                <div class="tv-fm-header">
                    <div class="tv-fm-brand">
                        <span class="tv-fm-logo">${SVG.bolt}</span>
                        <div style="display:flex;align-items:center;gap:7px;min-width:0;flex-wrap:wrap;">
                            <strong style="font-size:13.5px;font-weight:700;color:${theme.text};white-space:nowrap;">MT5 Fleet Manager</strong>
                            <span class="tv-fm-chip" style="background:${st.bg};color:${st.color};border-color:${st.border};">
                                <span style="width:6px;height:6px;border-radius:50%;background:${st.color};display:inline-block;"></span>
                                <span>${st.text}</span>
                            </span>
                        </div>
                    </div>

                    <div class="tv-fm-nav" role="tablist">
                        <button id="mt5-tab-fleet" type="button" class="tv-fm-tab ${ctx.activeTab === 'fleet' ? 'is-active' : ''}">
                            ${SVG.accounts}<span>Accounts (${accounts.length})</span>
                        </button>
                        <button id="mt5-tab-settings" type="button" class="tv-fm-tab ${ctx.activeTab === 'settings' ? 'is-active' : ''}">
                            ${SVG.bridges}<span>Bridges (${endpoints.length})</span>
                        </button>
                        <button id="mt5-tab-parquet" type="button" class="tv-fm-tab ${ctx.activeTab === 'parquet' ? 'is-active' : ''}">
                            ${SVG.parquet}<span>Parquet (${discoveryAuthors.length + 1})</span>
                        </button>
                    </div>

                    <button id="mt5-modal-btn-close" type="button" class="tv-fm-btn tv-fm-btn-sm" title="Close (Esc)" aria-label="Close MT5 Fleet Manager">${SVG.close}</button>
                </div>

                <div class="mt5-modal-body tv-fm-body">
                    ${bodyHtml}
                </div>
            </div>
        `;
    }

    async function runSmartSync(mode = 'fleet') {
        const api = global.MT5API;
        if (!api) return { recovered: 0 };
        if (global.TVMt5TunnelGuard && typeof global.TVMt5TunnelGuard.fastRecoverEndpoints === 'function') {
            return global.TVMt5TunnelGuard.fastRecoverEndpoints(api, { manual: true, mode });
        }
        await api.syncAllEndpointsFromGist?.(false).catch(() => null);
        await api.syncAccounts?.(true).catch(() => null);
        return { recovered: (api.endpoints || []).filter(e => e && e.enabled && e.status === 'online').length };
    }

    function bindFleetEnhancements(ctx, modal) {
        if (!modal) return;
        const { SVG } = global.TVMt5FleetStyles;

        // Live search input without losing caret across re-render
        const searchIn = modal.querySelector('#tv-fm-acc-search');
        if (searchIn) {
            searchIn.oninput = (e) => {
                const pos = e.target.selectionStart;
                ctx.fleetSearchQuery = e.target.value || '';
                ctx.renderModal();
                const nextIn = document.getElementById(ctx.modalId)?.querySelector('#tv-fm-acc-search');
                if (nextIn) {
                    nextIn.focus();
                    try { nextIn.setSelectionRange(pos, pos); } catch (_) {}
                }
            };
        }

        // Filter pills
        modal.querySelectorAll('.tv-fm-acc-filter').forEach((btn) => {
            btn.onclick = () => {
                ctx.fleetFilter = btn.getAttribute('data-filter') || 'all';
                ctx.renderModal();
            };
        });

        // Upgraded Fleet Sync button (Gist -> DoH -> WS/Accounts recovery)
        const btnFleetSync = modal.querySelector('#mt5-btn-fleet-sync');
        if (btnFleetSync && global.MT5API) {
            btnFleetSync.onclick = async () => {
                btnFleetSync.disabled = true;
                btnFleetSync.innerHTML = `${SVG.sync}<span>Syncing…</span>`;
                try {
                    const res = await runSmartSync('fleet');
                    const onlineCnt = (global.MT5API.endpoints || []).filter(e => e && e.enabled && e.status === 'online').length;
                    if (onlineCnt > 0) {
                        notify('mt5-fleet-sync', 'success', `Fleet synced · ${onlineCnt} bridge online`, 3200);
                    } else if (res && res.nxdomainCount > 0) {
                        notify('mt5-fleet-sync', 'warning', 'Bridge tunnel DNS offline/propagating — auto-recovery monitoring Gist', 4500);
                    } else {
                        notify('mt5-fleet-sync', 'warning', 'No online bridge reached — auto-recovery active in background', 4000);
                    }
                } finally {
                    ctx.renderModal();
                }
            };
        }

        // Non-blocking Sync All Gists button
        const btnSyncAllGists = modal.querySelector('#mt5-btn-sync-all-gists');
        if (btnSyncAllGists && global.MT5API) {
            btnSyncAllGists.onclick = async () => {
                btnSyncAllGists.disabled = true;
                btnSyncAllGists.innerHTML = `${SVG.sync}<span>Syncing…</span>`;
                try {
                    const res = await global.MT5API.syncAllEndpointsFromGist(false);
                    const rec = await runSmartSync('gists');
                    if (!res || res.total === 0) {
                        notify('mt5-gist-sync', 'info', 'No bridges have Auto-Discovery Gist configured', 3500);
                    } else {
                        notify('mt5-gist-sync', rec.recovered > 0 ? 'success' : 'warning',
                            `Checked ${res.total} Gist(s) · ${res.updated} URL(s) updated · ${rec.recovered > 0 ? `${rec.recovered} online` : 'tunnel DNS recovering'}`, 4500);
                    }
                } finally {
                    ctx.renderModal();
                }
            };
        }

        // Non-blocking Ping All button using DoH pre-flight
        const btnTestConn = modal.querySelector('#mt5-btn-test-conn');
        if (btnTestConn && global.MT5API) {
            btnTestConn.onclick = async () => {
                btnTestConn.disabled = true;
                btnTestConn.innerHTML = `${SVG.sync}<span>Checking…</span>`;
                try {
                    const res = await runSmartSync('ping_all');
                    const enabled = (global.MT5API.endpoints || []).filter(e => e && e.enabled);
                    notify('mt5-ping-all', res.recovered > 0 ? 'success' : 'warning',
                        res.recovered > 0 ? `${res.recovered}/${enabled.length} bridge(s) online` : `0/${enabled.length} online (${res.nxdomainCount ? 'Quick Tunnel DNS recovering' : 'unreachable'})`, 4500);
                } finally {
                    ctx.renderModal();
                }
            };
        }

        // Bind GitHub PAT -> Auto-Discover Private Gist ID + QR/Camera + URL mask + update-in-place hints
        if (global.TVMt5FleetGistAuto && typeof global.TVMt5FleetGistAuto.bindAutoGistControls === 'function') {
            const theme = (ctx && typeof ctx.getTheme === 'function') ? ctx.getTheme() : {};
            global.TVMt5FleetGistAuto.bindAutoGistControls(modal, ctx, theme);
        }
    }

    global.TVMt5FleetUI = {
        isReady,
        buildModalHtml,
        bindFleetEnhancements,
        computeLiveSignature,
        syncListModalLive,
        ensureLiveWatch,
        stopLiveWatch,
        runSmartSync,
        notify,
    };
})(typeof window !== 'undefined' ? window : globalThis);
