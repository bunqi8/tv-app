/**
 * Real Ephemeral Temp Paper Account Bridge (`paper_temp_*`)
 * ----------------------------------------------------------
 * Mirrors any attached strategy's simulated trades & open position directly into
 * a real in-memory Paper Account inside `window.PaperTrading`:
 *   - Shows up natively in the Paper Account tab dropdown (`🧪 Temp: <name>`),
 *     Positions, History, P&L, Ledger, and Activity — zero duplicate fake UI.
 *   - Zero localStorage / IndexedDB writes (`paper_accounts.js` guards skip
 *     `ephemeral` / `paper_temp_*`).
 *   - Auto-deleted when the strategy is removed from the chart, or promoted to
 *     a real permanent Paper Account with one click (`+ Save Paper`).
 */
(function (root) {
    'use strict';

    const TEMP_PREFIX = 'paper_temp_';

    function slugKey(strategyName) {
        return String(strategyName || 'strategy')
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '_')
            .replace(/^_+|_+$/g, '')
            .slice(0, 28) || 'strategy';
    }

    function comboSlug(combo) {
        if (!combo || typeof combo !== 'object') return '';
        const sym = String(combo.symbol || '').trim().split(':').pop().toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 12);
        const res = String(combo.res || combo.resolution || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 6);
        const rawB = String(combo.broker || combo.server || '').trim().toLowerCase().replace(/^mt5@/, '').replace(/[^a-z0-9]+/g, '').slice(0, 10);
        const parts = [rawB, sym, res].filter(Boolean);
        return parts.length ? parts.join('_') : '';
    }

    function getTempAccountId(strategyName, combo = null, signalSource = '') {
        const st = root.TVStrategySnapshotStore;
        if (st?.makeCanonicalAccountId) return st.makeCanonicalAccountId(strategyName, combo);
        const suffix = comboSlug(combo);
        return suffix ? `${TEMP_PREFIX}${slugKey(strategyName).slice(0, 18)}_${suffix}` : `${TEMP_PREFIX}${slugKey(strategyName)}`;
    }

    function isTempAccountId(accountId) {
        return String(accountId || '').startsWith(TEMP_PREFIX);
    }

    function isPersistentSandboxId(accountId) {
        const st = root.TVStrategySnapshotStore;
        if (st?.isPersistentSandboxId) return st.isPersistentSandboxId(accountId);
        const s = String(accountId || '');
        return s.startsWith('paper_temp_strat_') || s.startsWith('paper_temp_hl_') || s.startsWith('paper_temp_tv_');
    }

    function getPaper() {
        return root.PaperTrading;
    }

    function ensureTempAccount(strategyName, opts = {}) {
        const pt = getPaper();
        if (!pt || !pt._meta || !Array.isArray(pt._meta.accounts)) return null;
        const combo = opts.combo || ((opts.symbol || opts.res) ? { symbol: opts.symbol, res: opts.res, broker: opts.broker || opts.server } : null);
        const id = opts.accountId && isTempAccountId(opts.accountId) ? String(opts.accountId) : getTempAccountId(strategyName, combo, opts.signalSource || '');
        const persist = isPersistentSandboxId(id);
        const srvShort = (combo && (combo.broker || combo.server) && root.TVStrategySnapshotStore?.shortBrokerDisplay)
            ? root.TVStrategySnapshotStore.shortBrokerDisplay(combo.broker || combo.server) : '';
        const shortName = String(strategyName || 'Strategy').trim().slice(0, 22);
        const comboBits = combo ? [combo.symbol ? String(combo.symbol).split(':').pop().toUpperCase() : '', combo.res ? String(combo.res).toUpperCase() : '', srvShort].filter(Boolean) : [];
        const comboLbl = comboBits.length ? ` (${comboBits.join(' ')})` : '';
        const currency = String(opts.currency || 'USD').toUpperCase() === 'INR' ? 'INR' : 'USD';
        const initialBalance = Math.max(10, Number(opts.initialBalance || 100000));
        let acc = pt._meta.accounts.find((a) => a && a.id === id);
        if (!acc) {
            acc = {
                id,
                name: `${shortName}${comboLbl}`,
                ephemeral: true,
                persistentSandbox: persist,
                strategyName: String(strategyName || '').trim(),
                boundServer: combo && (combo.server || combo.broker) ? String(combo.server || combo.broker) : '',
                boundBrokerLabel: srvShort,
                currency,
                initialBalance,
                leverage: 100,
                commissionPerLot: 0,
                feeMode: 'custom_lot',
                executionMode: 'mt5', // Hedge mode: matches independent LONG/SHORT strategy chains (Hybrid 1-Way would block mixed sides)
                spreadPips: 0,
                replayPermission: 'forward_only',
                tickerMode: 'all',
                allowedTickers: [],
                brokerBindMode: 'any_broker',
                boundBrokerKey: '',
                boundServer: '',
                boundAccountId: '',
                createdAt: Date.now(),
            };
            pt._meta.accounts.push(acc);
        } else {
            acc.ephemeral = true;
            if (persist) acc.persistentSandbox = true;
            acc.name = `${shortName}${comboLbl}`;
            if (combo && (combo.server || combo.broker)) acc.boundServer = String(combo.server || combo.broker);
            if (srvShort) acc.boundBrokerLabel = srvShort;
            acc.executionMode = 'mt5';
            acc.currency = currency;
            acc.initialBalance = initialBalance;
        }
        return acc;
    }

    function syncSimResult(strategyName, simResult, meta = {}) {
        const pt = getPaper();
        if (!pt || !pt._meta || !simResult) return null;
        const initBal = Number(simResult.summary?.initialCapital || meta.initialBalance || 100000);
        const endBal = Number(simResult.summary?.endingEquity || initBal);
        const acc = ensureTempAccount(strategyName, { accountId: meta.accountId, combo: meta.combo, currency: meta.currency || 'USD', initialBalance: initBal });
        if (!acc) return null;
        const accId = acc.id;
        const scope = 'main';
        const scopeKey = `${accId}::${scope}`;
        const sym = String(meta.symbol || 'BTCUSD').trim();
        const commPerLot = Math.max(0, Number(simResult.config?.commissionPerLot || 0));
        const spreadPips = Math.max(0, Number(simResult.config?.spreadPips || 0));
        const slippagePips = Math.max(0, Number(simResult.config?.slippagePips || 0));
        const swapPerLotPerDay = Number(simResult.config?.swapPerLotPerDay || 0);
        acc.commissionPerLot = commPerLot;
        acc.spreadPips = spreadPips;
        acc.slippagePips = slippagePips;
        acc.swapPerLotPerDay = swapPerLotPerDay;

        // Build real Paper History rows (newest-first, 1 row per closed trade chain)
        // Avoid allocating 80,000+ `new Date().toISOString()` strings on huge All-Cached runs (use numeric ts, iso only for newest 250)
        const historyRows = [];
        const closedChains = Array.isArray(simResult.closedChains) ? simResult.closedChains : [];
        let ticketSeq = 900001;
        const fmtIso = (ms, eager) => (eager ? new Date(ms).toISOString() : '');
        for (let i = 0; i < closedChains.length; i++) {
            const c = closedChains[i];
            if (!c) continue;
            const eager = i < 250;
            const eLeg = (c.entries && c.entries[0]) || null;
            const xLeg = (c.exits && c.exits[c.exits.length - 1]) || null;
            const openTs = Number((eLeg && eLeg.time) || c.startTime || Date.now());
            const closeTs = Number((xLeg && xLeg.time) || c.endTime || openTs);
            const openPx = Number((eLeg && eLeg.price) || c.avgEntryPrice || 0);
            const closePx = Number((xLeg && xLeg.price) || openPx);
            const lots = Number(c.totalEntryQty || (eLeg && eLeg.qty) || 0.01);
            const side = c.direction === 'SHORT' ? 'SELL' : 'BUY';
            const tag = (xLeg && xLeg.tag) || (eLeg && eLeg.tag) || '';
            const netPnl = Number(c.netPnL || 0);
            const commFee = c.commissionTotal != null ? Number(c.commissionTotal) : (commPerLot > 0 ? Number((commPerLot * lots * 2).toFixed(2)) : 0);
            const swapFee = Number(c.swapTotal || 0);
            historyRows.push({
                id: ticketSeq,
                ticket: ticketSeq++,
                accountId: accId,
                scope,
                symbol: sym,
                type: side,
                lots,
                open_price: openPx,
                close_price: closePx,
                gross_profit: Number((netPnl + commFee + swapFee).toFixed(2)),
                profit: netPnl,
                commission: commFee > 0 ? -commFee : 0,
                swap: swapFee !== 0 ? Number((-swapFee).toFixed(2)) : 0,
                durationMs: Math.max(0, closeTs - openTs),
                open_ts: openTs,
                close_ts: closeTs,
                ts: closeTs,
                open_time: fmtIso(openTs, eager),
                close_time: fmtIso(closeTs, eager),
                reason: tag ? `Strategy ${tag} (${c.chainId})` : `Strategy (${c.chainId})`,
                comment: `[STRAT:${c.chainId}] ${tag}`.trim(),
                openComment: `[STRAT:${c.chainId}] ${(eLeg && eLeg.tag) || 'entry'}`.trim(),
            });
        }
        // Newest-first matching PaperIndexedDB.queryPaged(..., 'prev')
        historyRows.sort((a, b) => Number(b.close_ts || 0) - Number(a.close_ts || 0));

        // Build real open positions from openChains
        const openPositions = [];
        const openChains = Array.isArray(simResult.openChains) ? simResult.openChains : [];
        for (let i = 0; i < openChains.length; i++) {
            const c = openChains[i];
            if (!c || !(Number(c.openQty) > 0)) continue;
            const eLeg = (c.entries && c.entries[c.entries.length - 1]) || null;
            const openTs = Number((eLeg && eLeg.time) || c.startTime || Date.now());
            const openPx = Number(c.avgEntryPrice || 0);
            const lots = Number(c.openQty || 0.01);
            const curPx = Number(meta.markPrice || c.markPrice || openPx || 0);
            let posMargin = 0;
            try {
                const sp = pt.getSymbolSpec ? pt.getSymbolSpec(sym, accId) : null;
                if (sp && typeof pt._computeMargin === 'function') posMargin = pt._computeMargin(sym, lots, openPx, sp);
            } catch (_) {}
            openPositions.push({
                ticket: ticketSeq++,
                symbol: sym,
                type: c.direction === 'SHORT' ? 'SELL' : 'BUY',
                lots,
                open_price: openPx,
                current_price: curPx,
                sl: Number(c.sl || 0),
                tp: Number(c.tp || 0),
                profit: Number(c.unrealizedPnL || 0),
                swap: Number(c.swap || 0),
                margin: posMargin,
                ts: openTs,
                open_ts: openTs,
                time: new Date(openTs).toISOString(),
                comment: `[STRAT:${c.chainId}] ${(eLeg && eLeg.tag) || 'entry'}`.trim(),
            });
        }

        // Write into PaperTrading in-memory hot cache & history cache (ZERO IDB writes!)
        if (!pt._hotCache) pt._hotCache = {};
        pt._hotCache[scopeKey] = {
            scopeKey,
            accountId: accId,
            scope,
            balance: endBal,
            initialBalance: initBal,
            positions: openPositions,
            orders: [],
            nextTicket: ticketSeq,
            updatedAt: Date.now(),
        };
        if (pt._historyMemCache && typeof pt._historyMemCache.set === 'function') {
            pt._historyMemCache.set(scopeKey, historyRows);
        }
        // Build in-memory ledger (deposit + newest 1,000 realized P&L entries so 40k+ chains stay instant)
        if (!pt._tempLedgerMap) pt._tempLedgerMap = new Map();
        const ledgerRows = [];
        let runBal = initBal;
        const asc = historyRows.slice().reverse();
        const capStart = Math.max(0, asc.length - 1000);
        const startTs = asc.length ? Math.max(0, Number(asc[0].open_ts || Date.now()) - 1000) : Date.now();
        ledgerRows.push({ accountId: accId, scope, ts: startTs, time: new Date(startTs).toISOString(), kind: 'deposit', amount: initBal, balanceAfter: initBal, note: 'Temp Strategy Sandbox Starting Balance' });
        for (let i = 0; i < asc.length; i++) {
            const r = asc[i];
            runBal = Number((runBal + Number(r.profit || 0)).toFixed(2));
            if (i >= capStart) {
                ledgerRows.push({ accountId: accId, scope, ts: r.close_ts, time: r.close_time || new Date(r.close_ts).toISOString(), kind: 'realized_pnl', amount: Number(r.profit || 0), balanceAfter: runBal, note: `${r.symbol} ${r.type} ${r.lots} (${r.comment})` });
            }
        }
        ledgerRows.reverse();
        pt._tempLedgerMap.set(scopeKey, ledgerRows);
        if (pt._statsCache && typeof pt._statsCache.set === 'function') {
            pt._statsCache.set(scopeKey, computeStats(accId, scope));
        }

        if (typeof pt.getTabAccountId === 'function' && pt.getTabAccountId() === accId && typeof pt._syncEngineActiveState === 'function') {
            try { pt._syncEngineActiveState(); } catch (_) {}
        }
        if (typeof pt.notifyListeners === 'function') {
            try { pt.notifyListeners(); } catch (_) {}
        }
        try {
            const bp = root.TVBrokerPanel;
            if (bp) {
                if (bp.paperPagedHistory && String(bp.paperPagedHistory.key || '').startsWith(`${accId}::`)) bp.paperPagedHistory = null;
                if (bp.paperPagedLedger && String(bp.paperPagedLedger.key || '').startsWith(`${accId}::`)) bp.paperPagedLedger = null;
                if (root.TVBottomDock?.activeTabId === 'paper' || bp.inspectedPaperAccountId === accId) bp.renderOrPatch?.('paper', true);
            }
        } catch (_) {}
        return acc;
    }

    function computeStats(accountId, scope = 'main') {
        const pt = getPaper();
        const rows = (pt && pt._historyMemCache && pt._historyMemCache.get(`${accountId}::${scope}`)) || [];
        let wins = 0, losses = 0, grossProfit = 0, grossLoss = 0, netProfit = 0, running = 0, peak = 0, maxDrawdown = 0;
        const asc = rows.slice().reverse();
        for (const r of asc) {
            const p = Number(r && r.profit || 0);
            netProfit += p;
            if (p >= 0) { wins++; grossProfit += p; }
            else { losses++; grossLoss += Math.abs(p); }
            running += p;
            if (running > peak) peak = running;
            const dd = peak - running;
            if (dd > maxDrawdown) maxDrawdown = dd;
        }
        const totalTrades = rows.length;
        return {
            totalTrades,
            wins,
            losses,
            netProfit: Number(netProfit.toFixed(2)),
            grossProfit: Number(grossProfit.toFixed(2)),
            grossLoss: Number(grossLoss.toFixed(2)),
            maxDrawdown: Number(maxDrawdown.toFixed(2)),
            winRate: totalTrades > 0 ? Number(((wins / totalTrades) * 100).toFixed(1)) : 0,
            profitFactor: grossLoss > 0 ? Number((grossProfit / grossLoss).toFixed(2)) : (grossProfit > 0 ? 99 : 0),
        };
    }

    function removeTempAccount(strategyName, combo = null) {
        const pt = getPaper();
        if (!pt || !pt._meta || !Array.isArray(pt._meta.accounts)) return false;
        const id = isTempAccountId(strategyName) ? String(strategyName) : getTempAccountId(strategyName, combo);
        const before = pt._meta.accounts.length;
        pt._meta.accounts = pt._meta.accounts.filter((a) => !a || a.id !== id);
        for (const sc of ['main', 'replay']) {
            const sk = `${id}::${sc}`;
            if (pt._hotCache) delete pt._hotCache[sk];
            pt._historyMemCache?.delete?.(sk);
            pt._tempLedgerMap?.delete?.(sk);
            pt._statsCache?.delete?.(sk);
        }
        if (before !== pt._meta.accounts.length) {
            if (typeof pt.getTabAccountId === 'function' && pt.getTabAccountId() === id && typeof pt.selectTabAccount === 'function') {
                const fallback = pt._meta.accounts.find((a) => a && !a.ephemeral) || pt._meta.accounts[0];
                if (fallback) pt.selectTabAccount(fallback.id, false);
            }
            if (typeof pt.notifyListeners === 'function') {
                try { pt.notifyListeners(); } catch (_) {}
            }
            try { root.TVBrokerPanel?.renderOrPatch?.('paper', true); } catch (_) {}
            return true;
        }
        return false;
    }

    function removeAllTempAccounts(strategyName, extraIds = null, opts = {}) {
        const pt = getPaper();
        if (!pt || !pt._meta || !Array.isArray(pt._meta.accounts)) return 0;
        const includePersistent = Boolean(opts && opts.includePersistent);
        const want = String(strategyName || '').trim().toLowerCase();
        const slug = slugKey(strategyName);
        const ids = new Set();
        if (extraIds) for (const id of extraIds) if (isTempAccountId(id) && (includePersistent || !isPersistentSandboxId(id))) ids.add(String(id));
        for (const a of pt._meta.accounts) {
            if (!a || !isTempAccountId(a.id)) continue;
            if (!includePersistent && (a.persistentSandbox || isPersistentSandboxId(a.id))) continue;
            const byName = want && String(a.strategyName || '').trim().toLowerCase() === want;
            const bySlug = slug && (a.id === `${TEMP_PREFIX}${slug}` || a.id.startsWith(`${TEMP_PREFIX}${slug.slice(0, 18)}_`));
            if (byName || bySlug) ids.add(a.id);
        }
        let n = 0;
        for (const id of ids) if (removeTempAccount(id)) n++;
        return n;
    }

    function openInPaperTab(strategyName) {
        const pt = getPaper();
        const id = getTempAccountId(strategyName);
        if (!pt || !id) return false;
        if (typeof pt.selectTabAccount === 'function') pt.selectTabAccount(id, false);
        try {
            if (root.TVBrokerPanel) root.TVBrokerPanel.inspectedPaperAccountId = id;
            root.TVBottomDock?.openTab?.('paper');
            if (root.TVBrokerPanel) root.TVBrokerPanel.renderOrPatch?.('paper', true);
        } catch (_) {}
        return true;
    }

    const api = {
        TEMP_PREFIX,
        getTempAccountId,
        isTempAccountId,
        isPersistentSandboxId,
        ensureTempAccount,
        syncSimResult,
        computeStats,
        removeTempAccount,
        removeAllTempAccounts,
        openInPaperTab,
    };
    if (root) root.TVTempPaper = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
