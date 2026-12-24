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

    function _readState() {
        const raw = readJson(root.sessionStorage, SS_ACTIVE_KEY);
        if (!raw || typeof raw !== 'object') return { active: '', items: [] };
        if (Array.isArray(raw.items)) {
            const items = raw.items.filter((x) => x && typeof x === 'object' && x.strategyName);
            return { active: String(raw.active || ''), items };
        }
        return raw.strategyName ? { active: normKey(raw.strategyName), items: [raw] } : { active: '', items: [] };
    }

    function _writeState(st) {
        if (!st || !Array.isArray(st.items) || !st.items.length) {
            writeJson(root.sessionStorage, SS_ACTIVE_KEY, null);
            return false;
        }
        const active = st.items.some((x) => normKey(x.strategyName) === normKey(st.active))
            ? st.active
            : normKey(st.items[st.items.length - 1].strategyName);
        return writeJson(root.sessionStorage, SS_ACTIVE_KEY, { active, items: st.items.slice(-12) });
    }

    function listTabStrategies() {
        return _readState().items.slice();
    }

    function getTabStrategy() {
        const st = _readState();
        if (!st.items.length) return null;
        return st.items.find((x) => normKey(x.strategyName) === normKey(st.active)) || st.items[st.items.length - 1] || null;
    }

    function setActiveTabStrategy(strategyName) {
        const st = _readState();
        const k = normKey(strategyName);
        if (!k || !st.items.some((x) => normKey(x.strategyName) === k)) return false;
        st.active = k;
        return _writeState(st);
    }

    function saveTabStrategy(patch = {}) {
        const st = _readState();
        const wantKey = normKey(patch.strategyName);
        const matchIdx = wantKey
            ? st.items.findIndex((x) => normKey(x.strategyName) === wantKey && (!patch.accountId || !x.accountId || String(x.accountId) === String(patch.accountId)))
            : st.items.findIndex((x) => normKey(x.strategyName) === normKey(st.active));
        const prev = matchIdx >= 0 ? st.items[matchIdx] : {};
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
        if (matchIdx >= 0) st.items[matchIdx] = next;
        else st.items.push(next);
        st.active = normKey(strategyName);
        _writeState(st);
        clearDismissed(strategyName);
        return next;
    }

    function patchTabStrategy(patch = {}) {
        const st = _readState();
        if (!st.items.length) return null;
        const targetKey = patch.strategyName ? normKey(patch.strategyName) : normKey(st.active);
        const idx = st.items.findIndex((x) => normKey(x.strategyName) === targetKey);
        if (idx < 0) return getTabStrategy();
        const cur = st.items[idx];
        const next = {
            ...cur,
            ...patch,
            strategyName: cur.strategyName,
            updatedAt: Date.now(),
        };
        st.items[idx] = next;
        _writeState(st);
        return next;
    }

    function removeTabStrategy(strategyName = '', accountId = '') {
        if (!strategyName && !accountId) { writeJson(root.sessionStorage, SS_ACTIVE_KEY, null); return true; }
        const st = _readState();
        const want = normKey(strategyName);
        const aid = String(accountId || '').trim();
        const before = st.items.length;
        st.items = st.items.filter((x) => {
            if (!x) return false;
            const matchName = !want || normKey(x.strategyName) === want;
            const matchAid = !aid || !x.accountId || String(x.accountId) === aid;
            return !(matchName && matchAid);
        });
        if (st.items.length === before) return false;
        _writeState(st);
        return true;
    }

    function clearTabStrategy(strategyName = '') {
        return removeTabStrategy(strategyName, '');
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
        const isSavedStratAcc = Boolean(aid && aid.startsWith('paper_') && !aid.startsWith('paper_temp_') && root.TVIndicatorStrategyStore?.getConfigSync?.(aid)?.indicatorName);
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
    async function _restoreOneEntry(rec, isPrimary, wantOpenDock) {
        if (!rec || !rec.strategyName || isDismissed(rec.strategyName)) return { restored: false };
        const pt = root.PaperTrading;
        const br = root.TVStrategyTesterBridge;
        const pc = root.TVStrategyPlotController;
        const tp = root.TVTempPaper;
        const accId = String(rec.accountId || '').trim();
        const isTemp = !accId || accId.startsWith('paper_temp_') || accId === '__sandbox__';
        if (!isTemp && pt && typeof pt.getAccounts === 'function') {
            const exists = (pt.getAccounts() || []).some((a) => a && String(a.id) === accId);
            if (!exists) { removeTabStrategy(rec.strategyName, accId); return { restored: false, reason: 'account_deleted' }; }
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
        if (isPrimary) {
            if (effAccId && pt?.selectTabAccount) pt.selectTabAccount(effAccId, false);
            if (effAccId && root.TVBrokerPanel) root.TVBrokerPanel.inspectedPaperAccountId = effAccId;
            const wantSub = rec.activeSub || (rec.runMode === 'backtest' ? 'chains' : 'positions');
            if (wantOpenDock) {
                root.TVBottomDock?.openTab?.('paper');
                if (wantSub === 'chains' || wantSub === 'strategy') root.TVPaperStrategyTabs?.openSubTab?.(wantSub);
                else {
                    if (root.TVBrokerPanel) root.TVBrokerPanel.subTabs.paper = wantSub;
                    root.TVBrokerPanel?.renderOrPatch?.('paper', true);
                    root.TVPaperStrategyTabs?.injectSubTabs?.();
                }
            } else if (wantSub === 'chains' || wantSub === 'strategy') {
                root.TVPaperStrategyTabs?.openSubTab?.(wantSub, { silent: true });
            }
        }
        if (rec.runMode === 'backtest' && br?.openStandaloneTest) {
            Promise.resolve(br.openStandaloneTest(rec.strategyName, rec.symbol, rec.res, {
                plotted: Boolean(rec.plotEnabled), broker: (rec.broker !== 'fyers' && rec.server) ? `MT5@${rec.server}` : rec.broker,
                accountId: effAccId, activeSub: rec.activeSub || 'chains', silentDock: !isPrimary || !wantOpenDock,
            })).catch(() => {});
            const rb = br.getBuffer?.(rec.strategyName);
            if (rb && !rec.plotEnabled) rb.plotHidden = true;
        }
        return { restored: true, strategyName: rec.strategyName, accountId: effAccId, activeSub: rec.activeSub || 'chains' };
    }

    async function restoreTabStrategy() {
        const items = listTabStrategies().filter((x) => x && x.strategyName && !isDismissed(x.strategyName));
        if (!items.length) return { restored: false };
        const active = getTabStrategy();
        const wantOpenDock = Boolean(active?.dockOpen === true && readSavedDockOpen() === true);
        let primaryOut = { restored: false }, count = 0;
        for (const rec of items) {
            const isPrimary = Boolean(active && normKey(rec.strategyName) === normKey(active.strategyName) && String(rec.accountId || '') === String(active.accountId || ''));
            const out = await _restoreOneEntry(rec, isPrimary, wantOpenDock);
            if (out?.restored) count++;
            if (isPrimary) primaryOut = out;
        }
        return count > 0 ? { ...primaryOut, restored: true, count } : primaryOut;
    }

    const api = {
        SS_ACTIVE_KEY, SS_DISMISSED_KEY,
        listTabStrategies, getTabStrategy, setActiveTabStrategy, saveTabStrategy, patchTabStrategy, removeTabStrategy, clearTabStrategy,
        isDismissed, markDismissed, clearDismissed,
        removeAllMatchingStudies, forceSaveChartLayout, cleanupTempStrategy, restoreTabStrategy,
    };
    if (root) root.TVStratTabSession = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
