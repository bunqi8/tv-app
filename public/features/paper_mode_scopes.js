/**
 * Normal Paper 3-Ledger Scopes & Strategy Mode Switcher (`window.TVPaperModeScopes`)
 * ------------------------------------------------------------------------------------
 * Zero `<head>` bytes, zero cross-tab `localStorage` IPC (tab-local `sessionStorage`).
 *
 * 1. Normal Paper accounts default to `replayPermission: 'all_isolated'`, giving
 *    3 isolated ledgers inside ONE account:
 *      - `'main'`     (● Live)     — forward live paper trades
 *      - `'replay'`   (▶ Replay)   — bar-replay simulated trades
 *      - `'backtest'` (BT Backtest)— isolated backtest / strategy sandbox trades
 *    Renders an instant `[● Live | ▶ Replay | BT]` segmented pill inside the Paper
 *    header bar so users can jump between any ledger anytime and automatically
 *    hydrate + catch up that ledger's own trade data.
 *
 * 2. Strategy Accounts (`paper_temp_strat_*`) keep 1 unified account row with
 *    3 isolated mode scopes (`bt` | `live` | `replay`) × 2 internal ledgers (`HL` | `TV`).
 */
(function (root) {
    'use strict';

    const SS_KEY = 'tv_paper_mode_scopes_v1';
    const SS_STRAT_VIEW_KEY = 'tv_strat_acc_view_v1';
    const PILL_ID = 'tv-pms-seg';
    const CSS_ID = 'tv-pms-css';
    const VALID_SCOPES = new Set(['main', 'replay', 'backtest']);
    let _memOverrides = Object.create(null); // fallback in non-browser tests
    let _memStratViews = Object.create(null);
    let _observer = null;
    let _wired = false;
    let _inObs = false;

    function readStratViews() {
        try { if (typeof sessionStorage !== 'undefined') { const r = sessionStorage.getItem(SS_STRAT_VIEW_KEY); if (r) return JSON.parse(r) || {}; } } catch (_) {}
        return _memStratViews;
    }
    function writeStratView(accId, patch) {
        if (!accId) return;
        const map = { ...readStratViews() };
        map[accId] = { ...(map[accId] || {}), ...patch };
        _memStratViews = map;
        try { if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(SS_STRAT_VIEW_KEY, JSON.stringify(map)); } catch (_) {}
    }
    function getSavedStratView(accId) {
        const v = readStratViews()[String(accId || '').trim()];
        return (v && typeof v === 'object') ? v : null;
    }

    function normalizePermission(perm) {
        const p = String(perm || '').trim().toLowerCase();
        if (p === 'all_isolated' || p === 'both_isolated' || p === 'replay_dedicated') return p;
        if (p === 'forward_only' || p === 'live_only') return p;
        return 'both_isolated';
    }

    function hasBacktestLedger(acc, pt = null, stratStore = null) {
        if (!acc || !acc.id) return false;
        const id = String(acc.id);
        if (id.startsWith('paper_temp_')) return true;
        if (String(acc.replayPermission || '').toLowerCase() === 'all_isolated') return true;
        const store = stratStore || root.TVIndicatorStrategyStore;
        const cfg = store?.getConfigSync?.(id);
        if (cfg && cfg.indicatorName) return true;
        if (pt) {
            const hot = pt._hotCache?.[`${id}::backtest`];
            if (hot && ((hot.positions?.length || 0) > 0 || (hot.orders?.length || 0) > 0)) return true;
            const hist = pt._historyMemCache?.get?.(`${id}::backtest`);
            if (Array.isArray(hist) && hist.length > 0) return true;
            const st = pt._statsCache?.get?.(`${id}::backtest`);
            if (st && Number(st.totalTrades || 0) > 0) return true;
        }
        return false;
    }

    function isMultiLedger(perm) {
        const p = String(perm || '').trim().toLowerCase();
        return p === 'all_isolated' || p === 'both_isolated';
    }

    function toScopeId(mode) {
        const m = String(mode || '').trim().toLowerCase();
        if (m === 'replay' || m === 'rpl') return 'replay';
        if (m === 'backtest' || m === 'bt') return 'backtest';
        return 'main';
    }

    function scopeToRunMode(sc) {
        if (sc === 'replay') return 'replay';
        if (sc === 'backtest') return 'backtest';
        return 'live';
    }

    function scopeToLabel(sc) {
        if (sc === 'replay') return 'Replay';
        if (sc === 'backtest') return 'Backtest';
        return 'Live';
    }

    function getAllowedScopesForAccount(acc, hasReplayHot = false, hasBacktestHot = false, pt = null, stratStore = null) {
        if (!acc) return ['main'];
        const p = String(acc.replayPermission || 'both_isolated').toLowerCase();
        const showBt = Boolean(hasBacktestHot || hasBacktestLedger(acc, pt, stratStore));
        if (p === 'all_isolated') return ['main', 'replay', 'backtest'];
        if (p === 'both_isolated') return showBt ? ['main', 'replay', 'backtest'] : ['main', 'replay'];
        if (p === 'replay_dedicated') return showBt ? ['replay', 'backtest'] : ['replay'];
        const out = ['main'];
        if (hasReplayHot) out.push('replay');
        if (showBt) out.push('backtest');
        return out;
    }

    function readMap() {
        try {
            if (typeof sessionStorage !== 'undefined') {
                const raw = sessionStorage.getItem(SS_KEY);
                if (raw) {
                    const obj = JSON.parse(raw);
                    if (obj && typeof obj === 'object') return obj;
                }
            }
        } catch (_) {}
        return _memOverrides;
    }

    function writeMap(obj) {
        _memOverrides = obj && typeof obj === 'object' ? obj : Object.create(null);
        try {
            if (typeof sessionStorage !== 'undefined') {
                sessionStorage.setItem(SS_KEY, JSON.stringify(_memOverrides));
            }
        } catch (_) {}
    }

    function getScopeOverride(accId) {
        const id = String(accId || '').trim();
        if (!id) return '';
        const v = String(readMap()[id] || '').trim().toLowerCase();
        return VALID_SCOPES.has(v) ? v : '';
    }

    function setScopeOverride(accId, mode) {
        const id = String(accId || '').trim();
        if (!id) return 'main';
        const sc = toScopeId(mode);
        const map = { ...readMap(), [id]: sc };
        writeMap(map);
        return sc;
    }

    function clearScopeOverride(accId) {
        const id = String(accId || '').trim();
        if (!id) return;
        const map = { ...readMap() };
        if (Object.prototype.hasOwnProperty.call(map, id)) {
            delete map[id];
            writeMap(map);
        }
    }

    function injectStyles() {
        if (typeof document === 'undefined' || !document.head || document.getElementById(CSS_ID)) return;
        const st = document.createElement('style');
        st.id = CSS_ID;
        st.textContent = `
            #${PILL_ID} { display:inline-flex; align-items:center; gap:2px; padding:2px; border-radius:7px; background:rgba(148,163,184,0.16); border:1px solid rgba(148,163,184,0.3); flex-shrink:0; margin-right:2px; }
            #${PILL_ID} .tv-pms-btn { height:20px; padding:0 7px; border:0; border-radius:5px; background:transparent; color:inherit; opacity:.72; font-size:10.5px; font-weight:700; cursor:pointer; white-space:nowrap; display:inline-flex; align-items:center; gap:3px; transition:all .12s; }
            #${PILL_ID} .tv-pms-btn:hover { opacity:1; background:rgba(148,163,184,0.16); }
            #${PILL_ID} .tv-pms-btn.is-on { opacity:1; color:#fff; background:#059669; box-shadow:0 1px 2px rgba(0,0,0,.18); }
            #${PILL_ID} .tv-pms-btn[data-pms="replay"].is-on { background:#d97706; }
            #${PILL_ID} .tv-pms-btn[data-pms="backtest"].is-on { background:#2563eb; }
            #${PILL_ID} .tv-pms-cnt { font-size:9px; opacity:.88; font-weight:800; padding:0 3px; border-radius:999px; background:rgba(15,23,42,0.18); }
            #${PILL_ID} .tv-pms-btn.is-on .tv-pms-cnt { background:rgba(255,255,255,0.28); }
        `;
        document.head.appendChild(st);
    }

    function getScopeCount(pt, accId, sc) {
        const h = pt?._hotCache?.[`${accId}::${sc}`];
        if (!h) return 0;
        return (Array.isArray(h.positions) ? h.positions.length : 0) + (Array.isArray(h.orders) ? h.orders.length : 0);
    }

    function switchPaperScope(accId, nextMode, opts = {}) {
        const id = String(accId || '').trim();
        const pt = root.PaperTrading;
        const bp = root.TVBrokerPanel;
        if (!id || !pt) return 'main';
        const sc = setScopeOverride(id, nextMode);
        if (bp) {
            bp.inspectedPaperScope = sc;
            bp.paperHistoryPage = 0;
            bp.paperLedgerPage = 0;
            bp.paperPagedHistory = null;
            bp.paperPagedLedger = null;
        }
        pt.hydrateScope?.(id, sc);
        if (typeof pt.getTabAccountId === 'function' && pt.getTabAccountId() === id) {
            pt._syncEngineActiveState?.();
        }
        // Trigger mode-specific catch-up without polluting other ledgers
        const boundStrat = root.TVPaperStrategyTabs?.resolveStrategyForAccount?.(id) || '';
        if (sc === 'main') {
            pt.scheduleOfflineCatchUp?.(20);
            if (boundStrat) root.TVLiveSession?.syncLiveCatchUp?.(boundStrat);
        } else if (sc === 'replay') {
            if (boundStrat) root.TVLiveSession?.syncLiveCatchUp?.(boundStrat);
        } else if (sc === 'backtest') {
            if (boundStrat) root.TVStrategySnapshotUI?.checkSilentCacheDelta?.(id);
        }
        if (!opts.silent) {
            try { root.dispatchEvent?.(new CustomEvent('tv_paper_mode_scope_changed', { detail: { accountId: id, scope: sc } })); } catch (_) {}
            bp?.renderOrPatch?.('paper', true);
            bp?.syncBadgesToDock?.();
            root.FyersAPI?.showToast?.(`Paper Ledger: ${scopeToLabel(sc)} (isolated)`, 'info', 1800);
        }
        return sc;
    }

    const _restoredViewAccounts = new Set();
    async function restoreSavedStratView(stratName, accId) {
        const aid = String(accId || '').trim();
        if (!stratName || !aid.startsWith('paper_temp_') || _restoredViewAccounts.has(aid)) return null;
        _restoredViewAccounts.add(aid);
        const saved = getSavedStratView(aid);
        if (!saved) return null;
        const rm = ['backtest', 'live', 'replay'].includes(saved.mode) ? saved.mode : 'backtest';
        const src = saved.btSource === 'tv_chart' ? 'tv_chart' : 'headless';
        if (rm === 'backtest') {
            await switchStrategyLedger(stratName, aid, src);
        } else {
            await switchStrategyMode(stratName, aid, rm, { silent: true });
        }
        try { root.dispatchEvent?.(new CustomEvent('tv_strategy_chart_ctx_changed', { detail: { strategyName: stratName } })); } catch (_) {}
        return { mode: rm, btSource: src };
    }

    async function switchStrategyLedger(stratName, accId, nextSrc) {
        const br = root.TVStrategyTesterBridge, tp = root.TVTempPaper, sm = root.TVStrategySnapshotManager;
        const rm = br?.getRunMode?.(stratName) || 'backtest';
        const src = nextSrc === 'tv_chart' ? 'tv_chart' : 'headless';
        if (rm === 'backtest') writeStratView(accId, { btSource: src, mode: 'backtest' });
        if (tp?.switchStrategyView) tp.switchStrategyView(accId, rm, rm === 'backtest' ? src : 'tv_chart');
        if (br?.setSignalSource) br.setSignalSource(stratName, rm === 'backtest' ? src : 'tv_chart', { skipPersist: rm !== 'backtest' });
        if (accId && sm?.ensureHydratedFromSnapshot && !tp?.hasLedgerEntry?.(accId, rm, rm === 'backtest' ? src : 'tv_chart')) {
            await sm.ensureHydratedFromSnapshot(accId, rm, rm === 'backtest' ? src : 'tv_chart');
        }
        return src;
    }

    async function switchStrategyMode(stratName, accId, nextMode, opts = {}) {
        const br = root.TVStrategyTesterBridge;
        const tp = root.TVTempPaper;
        const sm = root.TVStrategySnapshotManager;
        const st = root.TVStrategySnapshotStore;
        const prevMode = br?.getRunMode?.(stratName) || 'backtest';
        const rm = ['backtest', 'live', 'replay'].includes(String(nextMode || '').toLowerCase()) ? String(nextMode).toLowerCase() : 'backtest';
        const saved = getSavedStratView(accId);
        const curSrc = (tp?.getActiveView?.(accId)?.signalSource) || (br?.getSignalSource?.(stratName)) || 'headless';
        if (prevMode === 'backtest' && rm !== 'backtest') writeStratView(accId, { btSource: curSrc });
        const btLedgers = st?.getAccountLedgersSync?.(accId, 'backtest') || null;
        const fallbackBtSrc = (btLedgers?.hl || !btLedgers?.tv) ? 'headless' : 'tv_chart';
        const effSrc = rm === 'backtest' ? (saved?.btSource || fallbackBtSrc) : 'tv_chart';
        writeStratView(accId, { mode: rm, ...(rm === 'backtest' ? { btSource: effSrc } : {}) });
        await br?.setRunMode?.(stratName, rm, accId);
        if (rm !== 'backtest') {
            const bRun = br?.getBuffer?.(stratName);
            if (bRun && bRun.cachedBusy) { bRun.aborted = true; bRun.runSeq = (bRun.runSeq || 0) + 1; bRun.cachedBusy = false; }
            br?.setSignalSource?.(stratName, 'tv_chart', { skipPersist: true });
        } else {
            br?.setSignalSource?.(stratName, effSrc, { skipPersist: false });
        }
        // Atomically switch BOTH Paper ledger AND Chains simResult (never leaks another mode/ledger!)
        if (tp?.switchStrategyView) tp.switchStrategyView(accId, rm, effSrc);
        else tp?.switchStrategyModeView?.(accId, rm);
        if (rm === 'backtest') {
            root.TVLiveSession?.clearSession?.(stratName, accId);
            const buf = br?.getBuffer?.(stratName);
            if (buf?.targetSym && effSrc !== 'tv_chart') {
                root.TVBacktestAutoSync?.register?.(stratName, {
                    accountId: accId, symbol: buf.targetSym, res: buf.targetRes || 'D',
                    lastBarCount: buf.cachedInfo?.barsCount || 0, lastSpanEndMs: buf.cachedInfo?.endMs || 0,
                });
            }
            if (sm?.ensureHydratedFromSnapshot && !tp?.hasLedgerEntry?.(accId, 'backtest', effSrc)) {
                await sm.ensureHydratedFromSnapshot(accId, 'backtest', effSrc);
            }
            root.TVStrategySnapshotUI?.checkSilentCacheDelta?.(accId);
        } else {
            root.TVBacktestAutoSync?.unregister?.(stratName);
            if (sm?.ensureHydratedFromSnapshot && !tp?.hasLedgerEntry?.(accId, rm, 'tv_chart')) {
                await sm.ensureHydratedFromSnapshot(accId, rm, 'tv_chart');
            }
            const prevSess = root.TVLiveSession?.getSession?.(stratName, accId);
            if (!prevSess || prevSess.mode !== rm || prevSess.accountId !== accId) {
                root.TVLiveSession?.startSession?.(stratName, rm, Date.now(), { accountId: accId, signalSource: 'tv_chart' });
            }
            root.TVLiveSession?.syncLiveCatchUp?.(stratName);
        }
        if (!opts.silent) {
            root.FyersAPI?.showToast?.(`Strategy mode: PAPER ${rm.toUpperCase()}${rm !== 'backtest' ? ' (TV Chart only)' : ''} (no broker orders)`, 'info', 2200);
        }
        return rm;
    }

    function syncHeaderPill() {
        if (typeof document === 'undefined') return false;
        const slot = document.getElementById('tv-dock-slot-paper');
        const pt = root.PaperTrading;
        const bp = root.TVBrokerPanel;
        if (!slot || !pt) return false;
        const hdr = slot.querySelector('.tv-bp-hdr-bar .tv-bp-toolbar') || slot.querySelector('.tv-bp-hdr-bar');
        const existing = slot.querySelector(`#${PILL_ID}`);
        const accId = String(bp?.inspectedPaperAccountId || pt.getTabAccountId?.() || '');
        // Strategy accounts have their own Run [Backtest | Live | Replay] pill in Strategy tab
        if (!hdr || !accId || accId.startsWith('paper_temp_')) {
            if (existing) existing.remove();
            return false;
        }
        const acc = pt.getAccountById?.(accId);
        if (!acc || !isMultiLedger(acc.replayPermission)) {
            if (existing) existing.remove();
            return false;
        }
        injectStyles();
        const scopes = hasBacktestLedger(acc, pt) ? ['main', 'replay', 'backtest'] : ['main', 'replay'];
        let curSc = (bp?.inspectedPaperScope === 'main' || bp?.inspectedPaperScope === 'replay' || bp?.inspectedPaperScope === 'backtest')
            ? bp.inspectedPaperScope
            : (pt.getActiveScope?.(accId) || 'main');
        // Safety: never strand user inside a hidden backtest scope with 0 data / no bound strategy
        if (curSc === 'backtest' && !scopes.includes('backtest')) {
            clearScopeOverride(accId);
            if (bp) bp.inspectedPaperScope = 'main';
            curSc = 'main';
        }
        const sig = `${accId}|${curSc}|${scopes.map((s) => `${s}:${getScopeCount(pt, accId, s)}`).join(',')}`;
        if (existing && existing.getAttribute('data-pms-sig') === sig) return true;
        const el = existing || document.createElement('div');
        el.id = PILL_ID;
        el.setAttribute('data-pms-sig', sig);
        el.setAttribute('role', 'tablist');
        el.setAttribute('aria-label', 'Paper Ledger Mode');
        el.innerHTML = scopes.map((sc) => {
            const cnt = getScopeCount(pt, accId, sc);
            const lbl = sc === 'main' ? '● Live' : (sc === 'replay' ? '▶ Replay' : 'BT');
            const tip = `${scopeToLabel(sc)} isolated ledger${cnt > 0 ? ` (${cnt} open)` : ''} — click to switch & catch up`;
            return `<button type="button" class="tv-pms-btn${curSc === sc ? ' is-on' : ''}" data-pms="${sc}" role="tab" aria-selected="${curSc === sc ? 'true' : 'false'}" title="${tip}">${lbl}${cnt > 0 ? `<span class="tv-pms-cnt">${cnt}</span>` : ''}</button>`;
        }).join('');
        el.querySelectorAll('.tv-pms-btn').forEach((btn) => {
            btn.onclick = (e) => {
                e.stopPropagation();
                const next = btn.getAttribute('data-pms');
                if (next && next !== curSc) switchPaperScope(accId, next);
            };
        });
        if (!existing) hdr.insertBefore(el, hdr.firstChild);
        return true;
    }

    function runMuted(slot, fn) {
        if (_inObs) return fn();
        _inObs = true;
        _observer?.disconnect?.();
        try { return fn(); }
        finally {
            _inObs = false;
            if (_observer && slot) {
                _observer.takeRecords?.();
                _observer.observe(slot, { childList: true, subtree: true });
            }
        }
    }

    function watchSlot() {
        if (_observer || typeof MutationObserver === 'undefined' || typeof document === 'undefined') return;
        const slot = document.getElementById('tv-dock-slot-paper');
        if (!slot) return;
        _observer = new MutationObserver(() => {
            if (_inObs) return;
            runMuted(slot, () => {
                if (!slot.querySelector(`#${PILL_ID}`)) syncHeaderPill();
            });
        });
        _observer.observe(slot, { childList: true, subtree: true });
    }

    function init() {
        if (_wired || typeof document === 'undefined') return;
        _wired = true;
        injectStyles();
        syncHeaderPill();
        watchSlot();
        root.addEventListener('tv_paper_state_updated', () => { watchSlot(); syncHeaderPill(); });
        root.addEventListener('tv_paper_account_inspected', () => syncHeaderPill());
        root.addEventListener('tv_paper_mode_scope_changed', () => syncHeaderPill());
        root.addEventListener('tv_bottom_dock_tab_changed', () => { watchSlot(); syncHeaderPill(); });
        setTimeout(() => { watchSlot(); syncHeaderPill(); }, 900);
    }

    const api = {
        SS_KEY,
        normalizePermission,
        hasBacktestLedger,
        isMultiLedger,
        toScopeId,
        scopeToRunMode,
        scopeToLabel,
        getAllowedScopesForAccount,
        getScopeOverride,
        setScopeOverride,
        clearScopeOverride,
        switchPaperScope,
        switchStrategyLedger,
        switchStrategyMode,
        restoreSavedStratView,
        getSavedStratView,
        syncHeaderPill,
        init,
    };
    if (root) root.TVPaperModeScopes = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
