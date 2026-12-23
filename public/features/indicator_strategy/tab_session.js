/**
 * Per-Tab Strategy Session Persistence & Complete Cleanup (`window.TVStratTabSession`)
 * ------------------------------------------------------------------------------------
 * Zero `<head>` bytes; uses tab-scoped `sessionStorage` (zero cross-tab localStorage IPC).
 *   1. Remembers the active strategy launched via `+ Test Strategy` per browser tab
 *      so reloading the page reopens the exact same strategy, Paper account, and sub-tab.
 *   2. Performs one authoritative cleanup when closing a Temp strategy (`✕ Close`):
 *      removes ALL matching chart study copies, ALL matching `paper_temp_*` accounts,
 *      plot registry entries, `TVLiveSession`, `TVBacktestAutoSync`, store configs,
 *      and the persisted tab session so reloading NEVER resurrects a deleted temp strategy.
 */
(function (root) {
    'use strict';

    const SS_ACTIVE_KEY = 'tv_active_tab_strategy_v1';
    const SS_DISMISSED_KEY = 'tv_strat_dismissed_v1';
    const normKey = (s) => String(s || '').trim().toLowerCase();

    function readJson(storage, key) {
        try {
            const raw = storage?.getItem?.(key);
            return raw ? JSON.parse(raw) : null;
        } catch (_) { return null; }
    }

    function writeJson(storage, key, val) {
        try {
            if (!storage) return false;
            if (val == null) storage.removeItem(key);
            else storage.setItem(key, JSON.stringify(val));
            return true;
        } catch (_) { return false; }
    }

    function getTabStrategy() {
        const rec = readJson(root.sessionStorage, SS_ACTIVE_KEY);
        return (rec && typeof rec === 'object' && rec.strategyName) ? rec : null;
    }

    function saveTabStrategy(patch = {}) {
        const prev = getTabStrategy() || {};
        const strategyName = String(patch.strategyName || prev.strategyName || '').trim();
        if (!strategyName) return null;
        const next = {
            strategyName,
            accountId: String(patch.accountId !== undefined ? patch.accountId : (prev.accountId || '')).trim(),
            symbol: String(patch.symbol !== undefined ? patch.symbol : (prev.symbol || '')).trim(),
            res: String(patch.res !== undefined ? patch.res : (prev.res || '')).trim(),
            broker: String(patch.broker !== undefined ? patch.broker : (prev.broker || '')).trim(),
            server: String(patch.server !== undefined ? patch.server : (prev.server || '')).trim(),
            runMode: String(patch.runMode || prev.runMode || 'backtest').toLowerCase(),
            signalSource: String(patch.signalSource || prev.signalSource || 'headless').toLowerCase() === 'tv_chart' ? 'tv_chart' : 'headless',
            plotEnabled: patch.plotEnabled !== undefined ? Boolean(patch.plotEnabled) : Boolean(prev.plotEnabled),
            rangePreset: String(patch.rangePreset !== undefined ? patch.rangePreset : (prev.rangePreset || 'default')).toLowerCase(),
            tpMode: String(patch.tpMode !== undefined ? patch.tpMode : (prev.tpMode || 'auto')).toLowerCase() === 'manual' ? 'manual' : 'auto',
            tpRr: (Number(patch.tpRr !== undefined ? patch.tpRr : prev.tpRr) > 0) ? Number(patch.tpRr !== undefined ? patch.tpRr : prev.tpRr) : 1,
            slMode: String(patch.slMode !== undefined ? patch.slMode : (prev.slMode || 'auto')).toLowerCase() === 'manual' ? 'manual' : 'auto',
            slRr: (Number(patch.slRr !== undefined ? patch.slRr : prev.slRr) > 0) ? Number(patch.slRr !== undefined ? patch.slRr : prev.slRr) : 1,
            activeSub: String(patch.activeSub !== undefined ? patch.activeSub : (prev.activeSub || 'chains')),
            dockOpen: patch.dockOpen !== undefined ? Boolean(patch.dockOpen) : (prev.dockOpen !== false),
            updatedAt: Date.now(),
        };
        writeJson(root.sessionStorage, SS_ACTIVE_KEY, next);
        clearDismissed(strategyName);
        return next;
    }

    function patchTabStrategy(patch = {}) {
        const cur = getTabStrategy();
        if (!cur) return null;
        if (patch.strategyName && normKey(patch.strategyName) !== normKey(cur.strategyName)) return cur;
        const next = {
            ...cur,
            ...patch,
            strategyName: cur.strategyName,
            updatedAt: Date.now(),
        };
        writeJson(root.sessionStorage, SS_ACTIVE_KEY, next);
        return next;
    }

    function clearTabStrategy(strategyName = '') {
        if (!strategyName) { writeJson(root.sessionStorage, SS_ACTIVE_KEY, null); return true; }
        const cur = getTabStrategy();
        if (cur && normKey(cur.strategyName) === normKey(strategyName)) {
            writeJson(root.sessionStorage, SS_ACTIVE_KEY, null);
            return true;
        }
        return false;
    }

    function getDismissedSet() {
        const arr = readJson(root.sessionStorage, SS_DISMISSED_KEY);
        return new Set(Array.isArray(arr) ? arr.map(normKey).filter(Boolean) : []);
    }

    function isDismissed(strategyName) {
        const k = normKey(strategyName);
        return Boolean(k && getDismissedSet().has(k));
    }

    function markDismissed(strategyName) {
        const k = normKey(strategyName);
        if (!k) return;
        const set = getDismissedSet();
        set.add(k);
        writeJson(root.sessionStorage, SS_DISMISSED_KEY, Array.from(set).slice(-32));
    }

    function clearDismissed(strategyName) {
        const k = normKey(strategyName);
        if (!k) return;
        const set = getDismissedSet();
        if (!set.delete(k)) return;
        writeJson(root.sessionStorage, SS_DISMISSED_KEY, set.size ? Array.from(set) : null);
    }

    function removeAllMatchingStudies(strategyName) {
        const want = normKey(strategyName);
        if (!want) return 0;
        let removed = 0;
        try {
            const ch = root.tvWidget?.activeChart?.();
            if (!ch || typeof ch.getAllStudies !== 'function' || typeof ch.removeEntity !== 'function') return 0;
            for (const st of (ch.getAllStudies() || [])) {
                if (st && st.id && normKey(st.name) === want) {
                    try { ch.removeEntity(st.id); removed++; } catch (_) {}
                }
            }
        } catch (_) {}
        return removed;
    }

    function forceSaveChartLayout() {
        try {
            const w = root.tvWidget;
            if (!w || typeof w.saveChartToServer !== 'function') return false;
            Promise.resolve(w.saveChartToServer()).catch(() => {});
            return true;
        } catch (_) { return false; }
    }

    function cleanupTempStrategy(strategyName, explicitAccountId = '') {
        const name = String(strategyName || '').trim();
        const want = normKey(name);
        const aid = String(explicitAccountId || '').trim();
        const isSavedStratAcc = Boolean(aid && aid.startsWith('paper_') && !aid.startsWith('paper_temp_') && aid !== 'paper_default' && root.TVIndicatorStrategyStore?.getConfigSync?.(aid)?.indicatorName);
        const isTempTarget = !isSavedStratAcc;
        if (!want) return { removedAccounts: 0, removedStudies: 0 };

        if (isTempTarget) markDismissed(name);
        clearTabStrategy(name);
        try {
            const curActive = root.localStorage?.getItem?.('tv_active_strategy');
            if (!curActive || normKey(curActive) === want) root.localStorage?.removeItem?.('tv_active_strategy');
        } catch (_) {}

        try { root.TVLiveSession?.clearSession?.(name); } catch (_) {}
        try { root.TVBacktestAutoSync?.unregister?.(name); } catch (_) {}

        let removedAccounts = 0;
        const removedIds = new Set();
        // Remove ALL matching chart study copies BEFORE unregistering plot entries so layout save reflects removal accurately
        let removedStudies = removeAllMatchingStudies(name);
        let hadPlotted = removedStudies > 0;
        const pc = root.TVStrategyPlotController;
        if (pc?.listEntries && pc?.unregister) {
            for (const e of pc.listEntries()) {
                if (!e || !e.accountId) continue;
                const matchAcc = Boolean(aid && e.accountId === aid);
                const matchTempStrat = Boolean(isTempTarget && e.accountId.startsWith('paper_temp_') && normKey(e.strategyName) === want);
                if (matchAcc || matchTempStrat) {
                    if (e.plotEnabled || e.studyId) hadPlotted = true;
                    removedIds.add(e.accountId);
                    pc.unregister(e.accountId, true);
                }
            }
        } else if (aid && pc?.unregister) {
            if (pc.getEntry?.(aid)?.plotEnabled || pc.getEntry?.(aid)?.studyId) hadPlotted = true;
            removedIds.add(aid);
            pc.unregister(aid, true);
        }

        const tp = root.TVTempPaper;
        if (isTempTarget && tp) {
            if (typeof tp.removeAllTempAccounts === 'function') {
                removedAccounts = tp.removeAllTempAccounts(name, removedIds);
            } else {
                if (tp.removeTempAccount?.(name)) removedAccounts++;
                if (aid && aid.startsWith('paper_temp_') && tp.removeTempAccount?.(aid)) removedAccounts++;
            }
            const baseId = tp.getTempAccountId?.(name);
            if (baseId) removedIds.add(baseId);
        }
        if (aid && aid.startsWith('paper_temp_')) removedIds.add(aid);

        const store = root.TVIndicatorStrategyStore;
        if (store?.deleteConfig) {
            for (const rid of removedIds) {
                try { store.deleteConfig(rid); } catch (_) {}
            }
        }

        removedStudies += removeAllMatchingStudies(name);
        const layoutSaved = (removedStudies > 0 || hadPlotted) ? forceSaveChartLayout() : false;
        try {
            if (root.TVBrokerPanel && aid && root.TVBrokerPanel.inspectedPaperAccountId === aid) {
                root.TVBrokerPanel.inspectedPaperAccountId = null;
            }
            root.TVBrokerPanel?.renderOrPatch?.('paper', true);
        } catch (_) {}
        return { removedAccounts, removedStudies, layoutSaved, removedIds: Array.from(removedIds) };
    }

    function readSavedDockOpen() {
        try {
            if (root.TVBottomDock && typeof root.TVBottomDock.isOpen === 'boolean') return root.TVBottomDock.isOpen;
            const raw = root.localStorage?.getItem?.('tv_bottom_dock_state_v2');
            if (raw) { const p = JSON.parse(raw); if (typeof p?.isOpen === 'boolean') return p.isOpen; }
        } catch (_) {}
        return false;
    }
    async function restoreTabStrategy() {
        const rec = getTabStrategy();
        if (!rec || !rec.strategyName || isDismissed(rec.strategyName)) return { restored: false };
        const pt = root.PaperTrading;
        const br = root.TVStrategyTesterBridge;
        const pc = root.TVStrategyPlotController;
        const tp = root.TVTempPaper;
        const accId = String(rec.accountId || '').trim();
        const isTemp = !accId || accId.startsWith('paper_temp_') || accId === '__sandbox__';
        if (!isTemp && pt && typeof pt.getAccounts === 'function') {
            const exists = (pt.getAccounts() || []).some((a) => a && String(a.id) === accId);
            if (!exists) { clearTabStrategy(); return { restored: false, reason: 'account_deleted' }; }
        }
        if (br?.setSignalSource) br.setSignalSource(rec.strategyName, rec.signalSource);
        if (br?.getViewOpts) { const vo = br.getViewOpts(rec.strategyName); if (vo) { if (rec.rangePreset) vo.rangePreset = String(rec.rangePreset).toLowerCase(); const slMan = rec.slMode === 'manual'; vo.slMode = slMan ? 'manual' : 'auto'; vo.tpMode = (!slMan && rec.tpMode === 'manual') ? 'manual' : 'auto'; if (Number(rec.tpRr) > 0) vo.tpRr = Number(rec.tpRr); if (Number(rec.slRr) > 0) vo.slRr = Number(rec.slRr); } }
        if (br?.setRunMode) await br.setRunMode(rec.strategyName, rec.runMode, isTemp ? (accId.startsWith('paper_temp_') ? accId : undefined) : accId);
        const effAccId = isTemp && tp?.ensureTempAccount
            ? (tp.ensureTempAccount(rec.strategyName, {
                accountId: accId.startsWith('paper_temp_') ? accId : undefined,
                symbol: rec.symbol, res: rec.res, broker: rec.server || rec.broker,
                currency: br?.resolveDisplayCurrency?.(rec.strategyName) || 'USD',
                initialBalance: 100000,
            })?.id || accId)
            : accId;
        if (effAccId && pc?.register && rec.symbol && rec.res) {
            pc.register({
                accountId: effAccId, strategyName: rec.strategyName, symbol: rec.symbol,
                res: rec.res, broker: (rec.broker !== 'fyers' && rec.server) ? `MT5@${rec.server}` : rec.broker,
                server: rec.server || '', plotEnabled: Boolean(rec.plotEnabled),
            });
        }
        // Select & inspect BEFORE opening dock/sub-tab so openSubTab resolves the exact strategy account immediately
        if (effAccId && pt?.selectTabAccount) pt.selectTabAccount(effAccId, false);
        if (effAccId && root.TVBrokerPanel) root.TVBrokerPanel.inspectedPaperAccountId = effAccId;
        const wantSub = rec.activeSub || (rec.runMode === 'backtest' ? 'chains' : 'positions');
        const wantOpenDock = Boolean(rec.dockOpen === true && readSavedDockOpen() === true);
        if (wantOpenDock) {
            root.TVBottomDock?.openTab?.('paper');
            if (wantSub === 'chains' || wantSub === 'strategy') root.TVPaperStrategyTabs?.openSubTab?.(wantSub);
            else {
                if (root.TVBrokerPanel) root.TVBrokerPanel.subTabs.paper = wantSub;
                root.TVBrokerPanel?.renderOrPatch?.('paper', true);
                root.TVPaperStrategyTabs?.injectSubTabs?.();
            }
        } else {
            if (wantSub === 'chains' || wantSub === 'strategy') root.TVPaperStrategyTabs?.openSubTab?.(wantSub, { silent: true });
        }
        if (rec.runMode === 'backtest' && br?.openStandaloneTest) {
            // Fire async backtest without force-opening a closed bottom dock
            Promise.resolve(br.openStandaloneTest(rec.strategyName, rec.symbol, rec.res, {
                plotted: Boolean(rec.plotEnabled), broker: (rec.broker !== 'fyers' && rec.server) ? `MT5@${rec.server}` : rec.broker,
                accountId: effAccId, activeSub: wantSub, silentDock: !wantOpenDock,
            })).catch(() => {});
            const rb = br.getBuffer?.(rec.strategyName);
            if (rb && !rec.plotEnabled) rb.plotHidden = true;
        }
        return { restored: true, strategyName: rec.strategyName, accountId: effAccId, activeSub: wantSub };
    }

    const api = {
        SS_ACTIVE_KEY, SS_DISMISSED_KEY,
        getTabStrategy, saveTabStrategy, patchTabStrategy, clearTabStrategy,
        isDismissed, markDismissed, clearDismissed,
        removeAllMatchingStudies, forceSaveChartLayout, cleanupTempStrategy, restoreTabStrategy,
    };
    if (root) root.TVStratTabSession = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
