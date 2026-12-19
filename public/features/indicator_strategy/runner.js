/**
 * Indicator Strategy Runner
 * -------------------------
 * Bridges indicator signals (via `emitSignal` / `signals(ctx)` hook OR declarative
 * plot rules) into the active Paper Account engine, plots the selected indicator
 * cleanly on the chart, listens to `tv_bar_replay_bar`, tracks repainting, and
 * executes instant in-memory backtests over `TVBarCache` bars.
 */
(function (root) {
    'use strict';

    const _runtimeByAccount = new Map(); // accountId -> { state, repaint, lastBar, prevBar, lastBarTs, lastKey }
    const _plottedStudyByAccount = new Map(); // accountId -> { studyId, name }
    let _replayListenerBound = false;

    function getMath() { return root.TVIndicatorStrategyMath; }
    function getStore() { return root.TVIndicatorStrategyStore; }
    function getPaper() { return root.PaperTrading; }

    function getRuntime(accountId) {
        const id = String(accountId || '');
        if (!_runtimeByAccount.has(id)) {
            const M = getMath();
            _runtimeByAccount.set(id, {
                state: { activeChainId: '', nextChainSeq: 1, openLegs: 0, openSide: '' },
                repaint: M ? new M.RepaintTracker() : { repaintCount: 0, recordClosedBar: () => false, reset: () => {} },
                barIndex: 0,
                prevBar: null,
                lastBar: null,
                prevPlots: null,
                lastPlots: null,
                lastClosedTs: 0,
                lastExecKey: '',
                lastBacktest: null,
            });
        }
        return _runtimeByAccount.get(id);
    }

    function syncRuntimeFromPaper(accountId, symbol) {
        const pt = getPaper();
        const rt = getRuntime(accountId);
        if (!pt) return rt;
        const M = getMath();
        const symClean = String(symbol || '').split(':').pop().toUpperCase();
        const positions = (typeof pt.getPositions === 'function' ? pt.getPositions(accountId) : []) || [];
        const stratPos = positions.filter((p) => {
            if (!p) return false;
            if (symClean && String(p.symbol || '').split(':').pop().toUpperCase() !== symClean) return false;
            return Boolean(M && M.parseChainComment(p.comment));
        });
        rt.state.openLegs = stratPos.length;
        if (stratPos.length > 0) {
            const last = stratPos[stratPos.length - 1];
            const parsed = M ? M.parseChainComment(last.comment) : null;
            rt.state.openSide = String(last.type || '').toUpperCase();
            rt.state.activeChainId = (parsed && parsed.chainId) || rt.state.activeChainId || 'C1';
        } else {
            rt.state.openSide = '';
            rt.state.activeChainId = '';
        }
        return rt;
    }

    function executeIntents(accountId, cfg, symbol, price, intents, barTimeMs) {
        const pt = getPaper();
        const M = getMath();
        if (!pt || !M || !Array.isArray(intents) || !intents.length) return [];
        const acc = typeof pt.getAccountById === 'function' ? pt.getAccountById(accountId) : null;
        if (!acc) return [];
        const sym = symbol || (root.TradeUIInstance && root.TradeUIInstance.currentSymbol) || 'BTCUSD';
        const px = Number(price || 0);
        if (!(px > 0)) return [];
        const ruleHash = M.computeRuleHash(cfg);
        const equity = Number(acc.balance || acc.initialBalance || 100000);
        const results = [];

        for (const it of intents) {
            if (it.action === 'CLOSE') {
                const positions = (typeof pt.getPositions === 'function' ? pt.getPositions(accountId) : []) || [];
                const symClean = String(sym).split(':').pop().toUpperCase();
                for (const p of positions) {
                    if (!p) continue;
                    const pSym = String(p.symbol || '').split(':').pop().toUpperCase();
                    if (symClean && pSym !== symClean) continue;
                    const parsed = M.parseChainComment(p.comment);
                    if (!parsed) continue;
                    if (it.chainId && parsed.chainId !== it.chainId && it.tag !== 'reverse' && it.tag !== 'exit_rule') continue;
                    try {
                        results.push(pt.closePosition(p.ticket, null, {
                            accountId,
                            requestedPrice: px,
                            reason: `Strategy ${it.tag || 'Exit'} (${parsed.chainId})`,
                            _replayExecTs: barTimeMs || undefined,
                        }));
                    } catch (_) {}
                }
            } else if (it.action === 'BUY' || it.action === 'SELL') {
                const calc = M.computeSlTp(cfg, it.action, px);
                const sl = Number(it.sl || 0) > 0 ? Number(it.sl) : calc.sl;
                const tp = Number(it.tp || 0) > 0 ? Number(it.tp) : calc.tp;
                const lots = Number(it.qty || 0) > 0 ? Number(it.qty) : M.computeOrderLots(cfg, equity, px, sl, 1);
                const comment = M.formatChainComment(it.chainId, it.tag || 'sig', ruleHash);
                try {
                    results.push(pt.placeOrder({
                        accountId,
                        symbol: sym,
                        type: it.action,
                        orderType: 'market',
                        lots,
                        price: px,
                        sl,
                        tp,
                        comment,
                        _internalBypass: true,
                        _replayExecTs: barTimeMs || undefined,
                    }));
                } catch (_) {}
            }
        }
        return results;
    }

    function getActiveChart() {
        try {
            const w = root.tvWidget;
            if (!w) return null;
            return typeof w.activeChart === 'function' ? w.activeChart() : (typeof w.chart === 'function' ? w.chart() : null);
        } catch (_) {
            return null;
        }
    }

    async function plotIndicatorOnChart(accountId, cfg) {
        if (!cfg || !cfg.enabled || !cfg.autoPlot || !cfg.indicatorName) return null;
        const chart = getActiveChart();
        if (!chart || typeof chart.createStudy !== 'function') return null;
        const targetName = String(cfg.indicatorName).trim();
        const prev = _plottedStudyByAccount.get(String(accountId));
        if (prev && prev.name === targetName && prev.studyId) {
            try {
                const studies = typeof chart.getAllStudies === 'function' ? chart.getAllStudies() : [];
                if (Array.isArray(studies) && studies.some((s) => s && String(s.id) === String(prev.studyId))) {
                    return prev.studyId;
                }
            } catch (_) {}
        }
        try {
            const studies = typeof chart.getAllStudies === 'function' ? chart.getAllStudies() : [];
            const match = Array.isArray(studies)
                ? studies.find((s) => s && String(s.name || '').toLowerCase() === targetName.toLowerCase())
                : null;
            if (match && match.id) {
                _plottedStudyByAccount.set(String(accountId), { studyId: match.id, name: targetName });
                return match.id;
            }
            const id = await chart.createStudy(targetName, false, false);
            if (id) _plottedStudyByAccount.set(String(accountId), { studyId: id, name: targetName });
            return id || null;
        } catch (_) {
            return null;
        }
    }

    function removePlottedIndicator(accountId) {
        const key = String(accountId || '');
        const prev = _plottedStudyByAccount.get(key);
        if (!prev || !prev.studyId) return false;
        _plottedStudyByAccount.delete(key);
        try {
            const chart = getActiveChart();
            if (chart && typeof chart.removeEntity === 'function') {
                chart.removeEntity(prev.studyId);
                return true;
            }
        } catch (_) {}
        return false;
    }

    function emitSignal(indicatorName, bar, rawIntent, opts = {}) {
        const store = getStore();
        const M = getMath();
        if (!store || !M || !indicatorName) return 0;
        const normName = String(indicatorName).trim().toLowerCase();
        const barTimeMs = Number((bar && bar.time) || Date.now());
        const inReplay = Boolean(root.TVBarReplay && typeof root.TVBarReplay.isActive === 'function' && root.TVBarReplay.isActive());
        if (!opts.allowHistorical && !inReplay && barTimeMs > 0 && barTimeMs < (Date.now() - 300000)) {
            return 0;
        }
        const px = Number((rawIntent && rawIntent.price) || (bar && bar.close) || 0);
        const symbol = opts.symbol || (root.TradeUIInstance && root.TradeUIInstance.currentSymbol) || '';
        const isClosed = opts.closed !== undefined ? Boolean(opts.closed) : true;
        let dispatched = 0;

        for (const cfg of store.listAllConfigsSync()) {
            if (!cfg || !cfg.enabled || cfg.ruleMode !== 'hook') continue;
            if (String(cfg.indicatorName || '').trim().toLowerCase() !== normName) continue;
            if (cfg.execTiming === 'bar_close' && !isClosed) continue;
            const rt = syncRuntimeFromPaper(cfg.accountId, symbol);
            if (isClosed) {
                const sigKey = `${String(rawIntent?.action || '').toUpperCase()}:${rawIntent?.tag || ''}`;
                rt.repaint.recordClosedBar(barTimeMs, sigKey);
            }
            const execKey = `${barTimeMs}:${String(rawIntent?.action || '').toUpperCase()}:${rawIntent?.chainId || ''}`;
            if (rt.lastExecKey === execKey) continue;
            rt.lastExecKey = execKey;
            const intents = M.applyChainPolicy(cfg, rawIntent, rt.state);
            if (intents.length) {
                executeIntents(cfg.accountId, cfg, symbol, px, intents, barTimeMs);
                dispatched += intents.length;
            }
        }
        return dispatched;
    }

    function handleBarTick(detail) {
        if (!detail || !detail.bar) return;
        const store = getStore();
        const M = getMath();
        if (!store || !M) return;
        const { bar, closed, symbol, resolution, plots } = detail;
        const barTimeMs = Number(bar.time || 0);
        if (!(barTimeMs > 0)) return;
        const pt = getPaper();
        const activePaperId = pt && typeof pt.getActiveAccountId === 'function' ? pt.getActiveAccountId() : null;

        for (const cfg of store.listAllConfigsSync()) {
            if (!cfg || !cfg.enabled || cfg.ruleMode !== 'plot_rule') continue;
            if (activePaperId && String(cfg.accountId) !== String(activePaperId)) continue;
            if (cfg.execTiming === 'bar_close' && !closed) continue;
            const rt = syncRuntimeFromPaper(cfg.accountId, symbol);
            const dedupeKey = `${resolution || ''}:${barTimeMs}:${closed ? 1 : 0}`;
            if (rt.lastExecKey === dedupeKey) continue;
            rt.lastExecKey = dedupeKey;
            const curPlots = plots || { plot_0: Number(bar.close || 0) };
            const intents = M.evaluateBarRules(cfg, rt.barIndex, bar, rt.prevBar, curPlots, rt.prevPlots, rt.state);
            if (closed) {
                rt.repaint.recordClosedBar(barTimeMs, intents.length ? intents[0].action : 'NONE');
                rt.prevBar = bar;
                rt.prevPlots = curPlots;
                rt.barIndex += 1;
            }
            if (intents.length) {
                executeIntents(cfg.accountId, cfg, symbol, Number(bar.close || 0), intents, barTimeMs);
            }
        }
    }

    function bindReplayListener() {
        if (_replayListenerBound || typeof window === 'undefined') return;
        _replayListenerBound = true;
        window.addEventListener('tv_bar_replay_bar', (e) => {
            try { handleBarTick(e && e.detail); } catch (_) {}
        });
    }

    async function runInstantBacktest(accountId, cfg, opts = {}) {
        const M = getMath();
        const pt = getPaper();
        if (!M) return null;
        const acc = pt && typeof pt.getAccountById === 'function' ? pt.getAccountById(accountId) : null;
        const sym = String(opts.symbol || (root.TradeUIInstance && root.TradeUIInstance.currentSymbol) || '').trim();
        const res = String(opts.resolution || '5').trim();
        let bars = Array.isArray(opts.bars) ? opts.bars : [];

        if (!bars.length && root.TVBarCache && typeof root.TVBarCache.readBars === 'function' && sym) {
            const broker = /NSE:|BSE:|MCX:/i.test(sym) ? 'FYERS' : 'MT5';
            const nowSec = Math.floor(Date.now() / 1000);
            try {
                const rd = await root.TVBarCache.readBars(broker, sym, res, nowSec - 180 * 86400, nowSec, { touch: false });
                if (rd && Array.isArray(rd.bars) && rd.bars.length) bars = rd.bars;
            } catch (_) {}
        }
        if (!bars.length) {
            return { error: 'No cached bars found for this symbol/timeframe. Open the chart briefly to cache bars first.' };
        }

        // Default fast EMA(9)/EMA(21) plot adapter if custom plotSeriesFn isn't supplied
        let fast = null, slow = null;
        const plotFn = typeof opts.plotSeriesFn === 'function' ? opts.plotSeriesFn : (bar) => {
            const c = Number(bar.close || 0);
            fast = fast === null ? c : fast + (c - fast) * (2 / 10);
            slow = slow === null ? c : slow + (c - slow) * (2 / 22);
            return { plot_0: fast, plot_1: slow, ema_fast: fast, ema_slow: slow };
        };

        const btCfg = cfg.ruleMode === 'hook' && !opts.plotSeriesFn
            ? { ...cfg, ruleMode: 'plot_rule', buyRule: { enabled: true, op: 'cross_over', left: 'ema_fast', right: 'ema_slow', value: 0 }, sellRule: { enabled: true, op: 'cross_under', left: 'ema_fast', right: 'ema_slow', value: 0 } }
            : cfg;
        const result = M.runBacktestOnBars(btCfg, bars, plotFn, {
            initialBalance: acc ? Number(acc.initialBalance || acc.balance || 100000) : 100000,
            commissionPerLot: acc ? Number(acc.commissionPerLot || 0) : 0,
            slippagePts: Number(opts.slippagePts || 0),
        });
        result.symbol = sym;
        result.barsCount = bars.length;
        result.usedFallbackEma = Boolean(cfg.ruleMode === 'hook' && !opts.plotSeriesFn);
        getRuntime(accountId).lastBacktest = result;
        return result;
    }

    function dispatchStudySignals(instance, indName, PineJS, ctx, getInput, mainOut) {
        if (!instance || typeof instance.signals !== 'function' || !PineJS || !PineJS.Std) return 0;
        try {
            const bar = {
                time: PineJS.Std.time(ctx),
                open: PineJS.Std.open(ctx),
                high: PineJS.Std.high(ctx),
                low: PineJS.Std.low(ctx),
                close: PineJS.Std.close(ctx),
                volume: PineJS.Std.volume(ctx),
            };
            const sigs = instance.signals(bar, ctx, getInput, mainOut);
            const arr = Array.isArray(sigs) ? sigs : (sigs ? [sigs] : []);
            let n = 0;
            for (const s of arr) if (s && s.action) n += emitSignal(indName, bar, s);
            return n;
        } catch (_) {
            return 0;
        }
    }

    const api = {
        getRuntime,
        syncRuntimeFromPaper,
        plotIndicatorOnChart,
        removePlottedIndicator,
        emitSignal,
        dispatchStudySignals,
        handleBarTick,
        bindReplayListener,
        runInstantBacktest,
    };

    if (root) root.TVIndicatorStrategyRunner = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
