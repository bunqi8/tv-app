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
                state: { activeChainId: '', nextChainSeq: 1, openLegs: 0, openSide: '', openChainIds: new Set(), openChainsCount: 0 },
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
        const openIds = new Set(stratPos.map((p) => M?.parseChainComment?.(p.comment)?.chainId).filter(Boolean));
        rt.state.openLegs = stratPos.length;
        rt.state.openChainIds = openIds;
        rt.state.openChainsCount = openIds.size;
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

    // HARD INVARIANT: Strategies execute strictly in Paper Trading accounts ONLY.
    // Real broker execution (MT5 / Fyers) is NEVER allowed here; live broker
    // execution will run exclusively on a dedicated bridge server later.
    function isPaperOnlyAccount(accountId) {
        const id = String(accountId || '').trim();
        return id.startsWith('paper_');
    }

    function normBaseSym(s) { return String(s || '').split(':').pop().trim().toUpperCase(); }
    function normResToken(r) {
        const u = String(r || '').trim().toUpperCase();
        if (u === '1D' || u === 'D1' || u === 'DAY') return 'D';
        if (u === '1W' || u === 'W1' || u === 'WEEK') return 'W';
        if (u === '1MO' || u === 'MN' || u === 'MN1' || u === 'MONTH') return 'M';
        return u;
    }
    function getCurrentFeedMeta(symbol) {
        try {
            const fc = getPaper()?.getUnderlyingFeedContext?.(symbol || '') || {};
            return { broker: String(fc.brokerKey || '').trim().toLowerCase(), server: String(fc.server || '').trim() };
        } catch (_) { return { broker: '', server: '' }; }
    }
    function isStrategyOnlyAccount(accountId) {
        const id = String(accountId || '').trim();
        if (!id.startsWith('paper_')) return false;
        if (id.startsWith('paper_temp_')) return true;
        const cfg = getStore()?.getConfigSync?.(id);
        return Boolean(cfg && cfg.strategyOnlyLock !== false && (cfg.enabled || cfg.runMode === 'live' || cfg.runMode === 'replay'));
    }
    function checkManualOrderGuard(accountId, opts = null) {
        if (opts && (opts._strategyExec || opts._internalBypass || opts._replayRebuild)) return { ok: true };
        if (!isStrategyOnlyAccount(accountId)) return { ok: true };
        return {
            ok: false,
            code: 'STRATEGY_ONLY_LOCK',
            error: 'Strategy-only Paper account — manual orders are blocked to keep strategy records clean.',
        };
    }
    function checkStrategyCombo(cfg, ctx = {}) {
        if (!cfg || !isPaperOnlyAccount(cfg.accountId)) return false;
        if (ctx.indicatorName && cfg.indicatorName && String(cfg.indicatorName).trim().toLowerCase() !== String(ctx.indicatorName).trim().toLowerCase()) return false;
        if (cfg.boundSymbol && ctx.symbol && normBaseSym(cfg.boundSymbol) !== normBaseSym(ctx.symbol)) return false;
        if (cfg.boundRes && ctx.resolution && normResToken(cfg.boundRes) !== normResToken(ctx.resolution)) return false;
        const cB = String(cfg.boundBroker || '').trim().toLowerCase();
        const xB = String(ctx.broker || '').trim().toLowerCase();
        if (cB && xB && cB !== xB) return false;
        const isFyers = cB === 'fyers' || xB === 'fyers';
        const cSrv = String(cfg.boundServer || '').trim().replace(/^mt5@/i, '').toLowerCase();
        const xSrv = String(ctx.server || '').trim().replace(/^mt5@/i, '').toLowerCase();
        if (!isFyers && cSrv && xSrv && cSrv !== xSrv) return false;
        return true;
    }
    function activatePaperModeForStrategy(paperAccId) {
        const id = String(paperAccId || '').trim();
        if (!id.startsWith('paper_')) return false;
        const pt = getPaper();
        try {
            if (root.TradingEngine && typeof root.TradingEngine.setBrokerMode === 'function') root.TradingEngine.setBrokerMode('paper', id);
            else if (pt && typeof pt.setTabPaperMode === 'function') pt.setTabPaperMode(true, id);
            else if (pt && typeof pt.selectTabAccount === 'function') pt.selectTabAccount(id, true);
            if (root.TVBrokerPanel) {
                root.TVBrokerPanel.inspectedPaperAccountId = null;
                root.TVBrokerPanel.renderOrPatch?.('paper', true);
                root.TVBrokerPanel.syncBadgesToDock?.();
            }
            return true;
        } catch (_) { return false; }
    }

    function executeIntents(accountId, cfg, symbol, price, intents, barTimeMs, meta = {}) {
        const pt = getPaper();
        const M = getMath();
        if (!pt || !M || !Array.isArray(intents) || !intents.length) return [];
        if (!isPaperOnlyAccount(accountId)) {
            console.warn('[IndicatorStrategy] Blocked non-Paper account execution:', accountId);
            return [];
        }
        const feed = getCurrentFeedMeta(symbol);
        if (!checkStrategyCombo(cfg, { indicatorName: meta.indicatorName || cfg.indicatorName, symbol, resolution: meta.resolution || '', broker: feed.broker, server: feed.server })) {
            return [];
        }
        const acc = typeof pt.getAccountById === 'function' ? pt.getAccountById(accountId) : null;
        if (!acc) return [];
        const sym = symbol || (root.TradeUIInstance && root.TradeUIInstance.currentSymbol) || 'BTCUSD';
        const px = Number(price || 0);
        if (!(px > 0)) return [];
        const ruleHash = M.computeRuleHash(cfg);
        const equity = Number(acc.balance || acc.initialBalance || 100000);
        const results = [];

        for (const it of intents) {
            if (it.action === 'CLOSE' || it.action === 'CLOSE_LEG' || it.action === 'EXIT_LEG') {
                const positions = (typeof pt.getPositions === 'function' ? pt.getPositions(accountId) : []) || [];
                const symClean = normBaseSym(sym);
                for (const p of positions) {
                    if (!p) continue;
                    if (symClean && normBaseSym(p.symbol) !== symClean) continue;
                    const parsed = M.parseChainComment(p.comment);
                    if (!parsed) continue;
                    if (it.chainId && parsed.chainId !== it.chainId && it.tag !== 'reverse' && it.tag !== 'exit_rule') continue;
                    try {
                        results.push(pt.closePosition(p.ticket, null, {
                            accountId,
                            requestedPrice: px,
                            reason: `Strategy ${it.tag || 'Exit'} (${parsed.chainId})`,
                            _strategyExec: true,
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
                        _strategyExec: true,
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

    function resolutionToMs(res) {
        const u = normResToken(res);
        if (!u) return 60000;
        if (/^(\d+)S$/.test(u)) return Math.max(1000, Number(RegExp.$1) * 1000);
        if (u === 'D') return 86400000;
        if (u === 'W') return 604800000;
        if (u === 'M') return 2592000000;
        const mins = Number(u);
        return (Number.isFinite(mins) && mins > 0) ? mins * 60000 : 60000;
    }

    function getLiveCutoffMs(res) {
        return Math.max(300000, Math.round(resolutionToMs(res) * 1.5));
    }

    function emitSignal(indicatorName, bar, rawIntent, opts = {}) {
        const barTimeMs = Number((bar && bar.time) || Date.now());
        const symbol = opts.symbol || (root.TradeUIInstance && root.TradeUIInstance.currentSymbol) || '';
        const timingMath = root.TVStrategyTesterMath;
        const isModAct = timingMath?.isModifyAction ? timingMath.isModifyAction(rawIntent?.action) : /^(UPDATE_SL|MODIFY_SL|UPDATE_TP|UPDATE_LEVEL|MODIFY)$/i.test(String(rawIntent?.action || ''));
        const isClosed = opts.closed !== undefined ? Boolean(opts.closed) : true;
        // Always capture confirmed (or explicit touch/intrabar) study signals + UPDATE_TP/MODIFY_TP
        // for Temp Sandbox / Strategy Tester so TV Chart Only matches Headless 1:1.
        if (indicatorName && rawIntent && root.TVStrategyTesterBridge && typeof root.TVStrategyTesterBridge.recordStudySignal === 'function') {
            try { root.TVStrategyTesterBridge.recordStudySignal(indicatorName, bar, rawIntent, { symbol, closed: isClosed, resolution: opts.resolution }); } catch (_) {}
        }
        const store = getStore();
        const M = getMath();
        if (!store || !M || !indicatorName) return 0;
        const inReplay = Boolean(root.TVBarReplay && typeof root.TVBarReplay.isActive === 'function' && root.TVBarReplay.isActive());
        const curRes = opts.resolution || (root.tvWidget?.activeChart?.()?.resolution?.() || '');
        const sess = root.TVLiveSession?.getSession?.(indicatorName) || null;
        const cutoffMs = getLiveCutoffMs(curRes);
        const afterSessionStart = Boolean(sess && sess.mode === 'live' && sess.startedAtMs > 0 && barTimeMs >= sess.startedAtMs);
        const allowReplayBar = !inReplay || !root.TVLiveSession?.shouldExecuteReplayBar || root.TVLiveSession.shouldExecuteReplayBar(indicatorName, barTimeMs);
        if (!opts.allowHistorical && !inReplay && !afterSessionStart && barTimeMs > 0 && barTimeMs < (Date.now() - cutoffMs)) return 0;
        const px = Number((rawIntent && rawIntent.price) || (bar && bar.close) || 0);
        let dispatched = 0;

        const feedNow = getCurrentFeedMeta(symbol);
        for (const cfg of store.listAllConfigsSync()) {
            if (!cfg || !cfg.enabled || cfg.ruleMode !== 'hook') continue;
            if (!checkStrategyCombo(cfg, { indicatorName, symbol, resolution: curRes, broker: feedNow.broker, server: feedNow.server })) continue;
            const rm = String(cfg.runMode || 'live').toLowerCase();
            if (rm === 'backtest') continue;
            if (rm === 'live' && inReplay) continue;
            if (rm === 'replay' && (!inReplay || !allowReplayBar)) continue;
            const allowNow = timingMath?.shouldAcceptSignal
                ? timingMath.shouldAcceptSignal(rawIntent, isClosed, cfg.execTiming)
                : (isClosed || cfg.execTiming === 'intrabar');
            if (!allowNow) continue;
            if (isModAct) {
                const actUp = String(rawIntent?.action || '').toUpperCase().trim();
                if (actUp === 'UPDATE_SL' || actUp === 'MODIFY_SL' || actUp === 'UPDATE_TP') {
                    dispatched += applyDynamicSlTp(cfg.accountId, symbol, rawIntent, barTimeMs);
                }
                continue;
            }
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
                executeIntents(cfg.accountId, cfg, symbol, px, intents, barTimeMs, { indicatorName, resolution: curRes });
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

        const inReplay = Boolean(root.TVBarReplay && typeof root.TVBarReplay.isActive === 'function' && root.TVBarReplay.isActive());
        const feedNow = getCurrentFeedMeta(symbol);
        for (const cfg of store.listAllConfigsSync()) {
            if (!cfg || !cfg.enabled || cfg.ruleMode !== 'plot_rule') continue;
            if (!checkStrategyCombo(cfg, { symbol, resolution, broker: feedNow.broker, server: feedNow.server })) continue;
            const rm = String(cfg.runMode || 'live').toLowerCase();
            if (rm === 'backtest') continue;
            if (rm === 'live' && inReplay) continue;
            if (rm === 'replay' && (!inReplay || (root.TVLiveSession?.shouldExecuteReplayBar && !root.TVLiveSession.shouldExecuteReplayBar(cfg.indicatorName, barTimeMs)))) continue;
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
                executeIntents(cfg.accountId, cfg, symbol, Number(bar.close || 0), intents, barTimeMs, { resolution });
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

    function aggregateBars(bars, tfMinutes, opts = {}) {
        const sl = root.TVStrategyStreamLoader || (typeof require === 'function' ? require('./stream_loader.js') : null);
        return sl && typeof sl.aggregateBars === 'function' ? sl.aggregateBars(bars, tfMinutes, opts) : (Array.isArray(bars) ? bars.slice() : []);
    }

    function resolveRegisteredStrategy(cfg) {
        const reg = root.TVIndicatorStrategies;
        if (!reg || typeof reg !== 'object' || !cfg) return null;
        const byId = cfg.indicatorId ? reg[String(cfg.indicatorId)] : null;
        if (byId && typeof byId.createEvaluator === 'function') return byId;
        const byName = cfg.indicatorName ? reg[String(cfg.indicatorName).trim().toLowerCase()] : null;
        return (byName && typeof byName.createEvaluator === 'function') ? byName : null;
    }

    function detectActiveSymbol() {
        try {
            const chSym = root.tvWidget?.activeChart?.()?.symbol?.();
            if (chSym) return String(chSym).trim();
        } catch (_) {}
        const tu = root.TradeUIInstance && root.TradeUIInstance.currentSymbol;
        if (tu) return String(tu).trim();
        const mt = root.MT5API && root.MT5API.activeSymbol;
        if (mt) return String(mt).trim();
        return '';
    }

    async function loadCachedBarsForBacktest(sym, res, opts = {}) {
        const bc = root.TVBarCache;
        if (!bc || typeof bc.readBars !== 'function') return { bars: [], broker: '', sourceRes: res, diag: 'TVBarCache unavailable' };
        const cleanBare = String(sym || '').split(':').pop().toUpperCase().trim();
        const isFyers = /^(NSE|BSE|MCX):/i.test(sym) || /-(INDEX|EQ|FUT)$/i.test(cleanBare);
        const nowSec = Math.floor(Date.now() / 1000);
        const rawDays = opts.lookbackDays;
        const isAllCached = rawDays === undefined || rawDays === null || rawDays === '' || rawDays === 0 || String(rawDays).toLowerCase() === 'all' || String(rawDays).toLowerCase() === 'max';
        const lookbackDays = isAllCached ? 0 : Math.max(1, Number(rawDays));
        const all = (typeof bc.listAllCaches === 'function') ? await bc.listAllCaches().catch(() => []) : [];
        const candidates = [];
        for (const m of (all || [])) {
            if (!m || !(m.barCount > 0)) continue;
            const mBare = String(m.symbol || '').split(':').pop().toUpperCase().trim();
            if (cleanBare && mBare !== cleanBare && !mBare.startsWith(cleanBare) && !cleanBare.startsWith(mBare)) continue;
            if (cleanBare) {
                const mFyers = String(m.broker || '').toUpperCase().startsWith('FYERS');
                if (isFyers !== mFyers) continue;
            }
            candidates.push(m);
        }
        // Fallback: if strict symbol prefix didn't match, retry matching bare symbol across ALL brokers
        if (!candidates.length && cleanBare) {
            for (const m of (all || [])) {
                if (!m || !(m.barCount > 0)) continue;
                const mBare = String(m.symbol || '').split(':').pop().toUpperCase().trim();
                if (mBare === cleanBare) candidates.push(m);
            }
        }
        const normRes = (r) => {
            const s = String(r || '').trim().toUpperCase();
            if (s === '1D' || s === 'D1' || s === 'DAY' || s === 'DAILY') return 'D';
            if (s === '1W' || s === 'W1' || s === 'WEEK' || s === 'WEEKLY') return 'W';
            if (s === '1MO' || s === '1MN' || s === 'MN1' || s === 'MN' || s === 'MONTH' || s === 'MONTHLY') return 'M';
            return s;
        };
        const wantResNorm = normRes(res);
        const wantBrokerU = String(opts.broker || '').trim().toUpperCase();
        const brkList = wantBrokerU ? candidates.filter((m) => String(m.broker || '').trim().toUpperCase() === wantBrokerU) : [];
        const pool = brkList.length ? brkList : candidates;
        const exact = pool.find((m) => normRes(m.res) === wantResNorm);
        const base1m = pool.find((m) => normRes(m.res) === '1');
        const baseD = pool.find((m) => normRes(m.res) === 'D');
        const baseS = pool.find((m) => normRes(m.res) === '5S' || normRes(m.res) === '1S');
        const isWm = wantResNorm === 'W' || wantResNorm === 'M';
        const isSec = /^\d+S$/.test(wantResNorm);
        const base = /^\d+$/.test(wantResNorm) ? base1m : (isWm ? baseD : (isSec ? baseS : null));
        const pick = root.TVStrategyStreamLoader?.pickHigherCoverageCache
            ? root.TVStrategyStreamLoader.pickHigherCoverageCache(exact, base)
            : (() => {
                if (!exact) return base;
                if (!base) return exact;
                const sp = (m) => { const e = Number(m?.earliestMs || 0), l = Number(m?.latestMs || 0); return (e > 0 && l > e) ? (l - e) : 0; };
                const es = sp(exact), bs = sp(base);
                return (bs > 0 && (es === 0 || bs > es * 1.5) && Number(base.barCount || 0) > Number(exact.barCount || 0) * 2) ? base : exact;
            })();
        if (!pick && !(all || []).length) {
            return { bars: [], broker: '', sourceRes: res, diag: `No cached series in IndexedDB yet (sym="${sym || '(empty)'}")` };
        }
        if (!pick) {
            const avail = (all || []).slice(0, 4).map((m) => `${m.broker}:${m.symbol}(${m.res})`).join(', ');
            return { bars: [], broker: '', sourceRes: res, diag: `No compatible cache for "${sym || '(empty)'}" ${res} (need ${res} or base TF). Available: ${avail}` };
        }
        const broker = String(pick.broker);
        const readSym = String(pick.symbol);
        const readRes = String(pick.res);
        const earliestSec = pick.earliestMs > 0 ? Math.floor(pick.earliestMs / 1000) : (pick.spanStartSec || 0);
        const rawEndSec = pick.latestMs > 0 ? Math.min(nowSec, Math.ceil(pick.latestMs / 1000)) : nowSec;
        const optEnd = Number(opts.endSec || 0);
        const endSec = (optEnd > 0 && optEnd < rawEndSec) ? Math.max(earliestSec || 0, Math.ceil(optEnd)) : rawEndSec;
        const optStart = Number(opts.startSec || 0);
        const rawStartSec = optStart > 0 ? Math.max(earliestSec || 0, Math.min(endSec, Math.floor(optStart))) : (isAllCached ? Math.max(0, earliestSec) : Math.max(earliestSec || 0, endSec - lookbackDays * 86400));
        const effAllCached = isAllCached && !(optStart > 0) && !(optEnd > 0);
        const wantMin = /^\d+$/.test(wantResNorm) ? Number(wantResNorm) : 0;
        const wantSec = isSec ? Number(wantResNorm.slice(0, -1)) : 0;
        const baseSec = isSec ? Number(normRes(readRes).slice(0, -1) || 0) : 0;
        const aggArg = (normRes(readRes) === '1' && wantMin > 1) ? wantMin : ((normRes(readRes) === 'D' && isWm) ? wantResNorm : ((isSec && baseSec > 0 && wantSec > baseSec) ? (wantSec / 60) : 0));
        const willAggregate = Boolean(aggArg);
        // Snap lookback startSec down to full candle boundary so aggregated bar #0 is never truncated
        const snapStep = wantMin > 1 ? wantMin * 60 : (wantSec > 1 ? wantSec : 0);
        const aggOff = (snapStep >= 1800 && isFyers && !/^MCX:/i.test(sym) && (13500 % snapStep)) ? (13500 % snapStep) : 0;
        const startSec = (!effAllCached && willAggregate && snapStep > 1) ? (aggOff ? Math.floor((rawStartSec - aggOff) / snapStep) * snapStep + aggOff : Math.floor(rawStartSec / snapStep) * snapStep) : rawStartSec;
        const YEAR_SEC = 365 * 86400;
        const aggFn = (chunkBars, arg) => aggregateBars(chunkBars, arg, { symbol: sym });
        try {
            let bars = [];
            if (opts.evaluator && (endSec - startSec) > YEAR_SEC && Number(pick.barCount || 0) > 250000 && root.TVStrategyStreamLoader?.streamToEvaluator) {
                const streamed = await root.TVStrategyStreamLoader.streamToEvaluator({ bc, broker, readSym, readRes, startSec, endSec, totalBarCount: pick.barCount, evaluator: opts.evaluator, willAggregate, aggregateBars: aggFn, aggArg, onProgress: opts.onProgress, shouldCancel: opts.shouldCancel });
                return { bars: [], streamed, broker, sourceRes: readRes, aggTo: willAggregate ? wantResNorm : '', isAllCached: effAllCached, rangeStartMs: streamed.rangeStartMs, rangeEndMs: streamed.rangeEndMs, totalCachedBars: Number(pick.barCount || 0), diag: '' };
            }
            if (opts.evaluator && !willAggregate && (endSec - startSec) > YEAR_SEC && Number(pick.barCount || 0) > 250000) {
                const totalSpan = Math.max(1, endSec - startSec);
                for (let cFrom = startSec; cFrom <= endSec; cFrom += YEAR_SEC) {
                    if (typeof opts.shouldCancel === 'function' && opts.shouldCancel()) return { bars: [], streamed: { ok: false, cancelled: true, signals: [], barsCount: 0 }, broker, sourceRes: readRes, diag: '' };
                    const cTo = Math.min(endSec, cFrom + YEAR_SEC);
                    const rd = await bc.readBars(broker, readSym, readRes, cFrom, cTo, { touch: false });
                    const chunk = (rd && Array.isArray(rd.bars)) ? rd.bars : [];
                    if (chunk.length && await opts.evaluator.feedChunk(chunk, null, opts.shouldCancel) === -1) return { bars: [], streamed: { ok: false, cancelled: true, signals: [], barsCount: 0 }, broker, sourceRes: readRes, diag: '' };
                    if (typeof opts.onProgress === 'function') opts.onProgress(Math.min(99, Math.round(((cTo - startSec) / totalSpan) * 100)), 'stream', new Date(cTo * 1000).getUTCFullYear());
                    if (cFrom === endSec) break;
                    if (typeof setTimeout === 'function') await new Promise((r) => setTimeout(r, 0));
                }
                if (typeof opts.shouldCancel === 'function' && opts.shouldCancel()) return { bars: [], streamed: { ok: false, cancelled: true, signals: [], barsCount: 0 }, broker, sourceRes: readRes, diag: '' };
                const streamed = opts.evaluator.finish();
                return { bars: [], streamed, broker, sourceRes: readRes, aggTo: '', isAllCached: effAllCached, rangeStartMs: streamed.rangeStartMs, rangeEndMs: streamed.rangeEndMs, totalCachedBars: Number(pick.barCount || 0), diag: '' };
            }
            if (willAggregate && (endSec - startSec) > YEAR_SEC) {
                // Stream 1-year chunks so multi-year 1m caches (e.g. 4.7M BTCUSD bars) never spike V8 JS heap
                const totalSpan = Math.max(1, endSec - startSec);
                const bucketMap = new Map();
                for (let cFrom = startSec; cFrom <= endSec; cFrom += YEAR_SEC) {
                    if (typeof opts.shouldCancel === 'function' && opts.shouldCancel()) return { bars: [], broker, sourceRes: readRes, diag: '' };
                    const cTo = Math.min(endSec, cFrom + YEAR_SEC);
                    const rd = await bc.readBars(broker, readSym, readRes, cFrom, cTo, { touch: false });
                    const chunk = (rd && Array.isArray(rd.bars)) ? rd.bars : [];
                    if (chunk.length) {
                        const agg = aggFn(chunk, aggArg);
                        for (let i = 0; i < agg.length; i++) {
                            const b = agg[i], ex = bucketMap.get(b.time);
                            if (!ex) bucketMap.set(b.time, b);
                            else { if (b.high > ex.high) ex.high = b.high; if (b.low < ex.low) ex.low = b.low; ex.close = b.close; ex.volume = Number(ex.volume || 0) + Number(b.volume || 0); }
                        }
                    }
                    if (typeof opts.onProgress === 'function') opts.onProgress(Math.min(99, Math.round(((cTo - startSec) / totalSpan) * 100)), 'load', new Date(cTo * 1000).getUTCFullYear());
                    if (cFrom === endSec) break;
                    if (typeof setTimeout === 'function') await new Promise((r) => setTimeout(r, 0));
                }
                bars = Array.from(bucketMap.values()).sort((a, b) => a.time - b.time);
            } else {
                const rd = await bc.readBars(broker, readSym, readRes, startSec, endSec, { touch: false });
                bars = (rd && Array.isArray(rd.bars)) ? rd.bars : [];
                if (bars.length && willAggregate) bars = aggFn(bars, aggArg);
            }
            const rangeStartMs = bars.length ? Number(bars[0].time) : 0;
            const rangeEndMs = bars.length ? Number(bars[bars.length - 1].time) : 0;
            const diag = bars.length ? '' : `Cache ${broker}:${readSym}(${readRes}) has ${Number(pick.barCount || 0).toLocaleString()} bars (${pick.codec || 'unknown'}), but readBars(${new Date(startSec * 1000).toISOString().slice(0, 10)}..${new Date(endSec * 1000).toISOString().slice(0, 10)}) returned 0 — DuckDB ready=${Boolean(root.db)}`;
            return { bars, broker, sourceRes: readRes, aggTo: willAggregate ? wantResNorm : '', isAllCached: effAllCached, rangeStartMs, rangeEndMs, totalCachedBars: Number(pick.barCount || 0), diag };
        } catch (err) {
            return { bars: [], broker, sourceRes: readRes, diag: `Read error on ${broker}:${readSym}(${readRes}): ${(err && err.message) || err}` };
        }
    }

    async function runInstantBacktest(accountId, cfg, opts = {}) {
        const M = getMath();
        const pt = getPaper();
        if (!M) return null;
        const acc = pt && typeof pt.getAccountById === 'function' ? pt.getAccountById(accountId) : null;
        const sym = String(opts.symbol || detectActiveSymbol()).trim();
        const res = String(opts.resolution || '5').trim();
        let bars = Array.isArray(opts.bars) ? opts.bars : [];
        let brokerUsed = '';
        let sourceNote = '';
        let loadedMeta = null;

        if (!bars.length) {
            const loaded = await loadCachedBarsForBacktest(sym, res, opts);
            loadedMeta = loaded;
            bars = loaded.bars;
            brokerUsed = loaded.broker;
            sourceNote = loaded.aggTo ? `${loaded.aggTo}m from 1m` : `${loaded.sourceRes}`;
            if (!bars.length) {
                return { error: loaded.diag || 'No cached bars found for this symbol/timeframe. Open the chart or run Cache Ticker first.' };
            }
        }

        const regStrat = resolveRegisteredStrategy(cfg);
        let plotFn = typeof opts.plotSeriesFn === 'function' ? opts.plotSeriesFn : null;
        let usedRealStrategy = false;
        let usedHeadlessLocal = false;
        let headlessSignals = null;
        if (!plotFn && regStrat) {
            plotFn = regStrat.createEvaluator(opts.strategyOpts || {});
            usedRealStrategy = true;
        }
        if (!plotFn && cfg && cfg.indicatorName && root.TVHeadlessPine && typeof root.TVHeadlessPine.runScriptOnBars === 'function') {
            const hp = root.TVHeadlessPine.runScriptOnBars(cfg.indicatorName, bars, { symbol: sym, inputs: opts.inputs || {} });
            if (hp && hp.ok && hp.hasSignalsFn) {
                headlessSignals = hp;
                usedHeadlessLocal = true;
            }
        }
        if (usedHeadlessLocal && headlessSignals && root.TVStrategyTesterMath?.simulateSignals) {
            const initBal = acc ? Number(acc.initialBalance || acc.balance || 100000) : 100000;
            const sim = root.TVStrategyTesterMath.simulateSignals(cfg.indicatorName, headlessSignals.signals, {
                initialCapital: initBal,
                fixedLots: Number(cfg.fixedLots || 0.01),
                commissionPerLot: acc ? Number(acc.commissionPerLot || 0) : 0,
                allowConcurrentChains: cfg.chainMode === 'concurrent',
                maxConcurrentChains: Number(cfg.maxConcurrentChains || 0),
                symbol: sym,
                contractSize: Number(getPaper()?.getSymbolSpec?.(sym)?.contractSize || 0),
                markPrice: bars.length ? Number(bars[bars.length - 1].close || 0) : 0,
            });
            const s = sim.summary || {};
            const out = {
                netPnL: s.netProfit || 0,
                totalTrades: s.totalChains || 0,
                winCount: s.winningChains || 0,
                lossCount: s.losingChains || 0,
                winRatePct: s.winRate || 0,
                profitFactor: s.profitFactor || 0,
                maxDrawdownPct: s.maxDrawdownPct || 0,
                endingEquity: s.endingEquity || initBal,
                symbol: sym,
                broker: brokerUsed,
                sourceNote,
                strategyName: headlessSignals.name || cfg.indicatorName,
                barsCount: bars.length,
                isAllCached: Boolean(loadedMeta && loadedMeta.isAllCached),
                rangeStartMs: (loadedMeta && loadedMeta.rangeStartMs) || (bars.length ? Number(bars[0].time) : 0),
                rangeEndMs: (loadedMeta && loadedMeta.rangeEndMs) || (bars.length ? Number(bars[bars.length - 1].time) : 0),
                totalCachedBars: (loadedMeta && loadedMeta.totalCachedBars) || bars.length,
                usedFallbackEma: false,
                usedHeadlessLocal: true,
                simResult: sim,
            };
            getRuntime(accountId).lastBacktest = out;
            return out;
        }
        if (!plotFn) {
            let fast = null, slow = null;
            plotFn = (bar) => {
                const c = Number(bar.close || 0);
                fast = fast === null ? c : fast + (c - fast) * (2 / 10);
                slow = slow === null ? c : slow + (c - slow) * (2 / 22);
                return { plot_0: fast, plot_1: slow, ema_fast: fast, ema_slow: slow };
            };
        }

        const btCfg = (cfg.ruleMode === 'hook' && !opts.plotSeriesFn && !usedRealStrategy)
            ? { ...cfg, ruleMode: 'plot_rule', buyRule: { enabled: true, op: 'cross_over', left: 'ema_fast', right: 'ema_slow', value: 0 }, sellRule: { enabled: true, op: 'cross_under', left: 'ema_fast', right: 'ema_slow', value: 0 } }
            : (usedRealStrategy ? { ...cfg, ruleMode: 'hook', warmupBars: Math.max(Number(cfg.warmupBars || 0), Number(regStrat.warmupBars || 0)) } : cfg);
        const result = M.runBacktestOnBars(btCfg, bars, plotFn, {
            initialBalance: acc ? Number(acc.initialBalance || acc.balance || 100000) : 100000,
            commissionPerLot: acc ? Number(acc.commissionPerLot || 0) : 0,
            slippagePts: Number(opts.slippagePts || 0),
        });
        result.symbol = sym;
        result.broker = brokerUsed;
        result.sourceNote = sourceNote;
        result.strategyName = usedRealStrategy ? regStrat.name : '';
        result.barsCount = bars.length;
        result.isAllCached = Boolean(loadedMeta && loadedMeta.isAllCached);
        result.rangeStartMs = (loadedMeta && loadedMeta.rangeStartMs) || (bars.length ? Number(bars[0].time) : 0);
        result.rangeEndMs = (loadedMeta && loadedMeta.rangeEndMs) || (bars.length ? Number(bars[bars.length - 1].time) : 0);
        result.totalCachedBars = (loadedMeta && loadedMeta.totalCachedBars) || bars.length;
        result.usedFallbackEma = Boolean(cfg.ruleMode === 'hook' && !opts.plotSeriesFn && !usedRealStrategy);
        getRuntime(accountId).lastBacktest = result;
        return result;
    }

    const _studyBarState = new WeakMap();

    function getExecTiming(indicatorName) {
        const store = getStore();
        if (!store || !indicatorName) return 'bar_close';
        const target = String(indicatorName).trim().toLowerCase();
        for (const cfg of store.listAllConfigsSync()) {
            if (cfg && cfg.enabled && String(cfg.indicatorName || '').trim().toLowerCase() === target) {
                return cfg.execTiming === 'intrabar' ? 'intrabar' : 'bar_close';
            }
        }
        return 'bar_close';
    }

    function applyDynamicSlTp(accountId, symbol, rawIntent, barTimeMs) {
        const pt = getPaper();
        const M = getMath();
        if (!pt || typeof pt.modifyPosition !== 'function' || !isPaperOnlyAccount(accountId)) return 0;
        const positions = (typeof pt.getPositions === 'function' ? pt.getPositions(accountId) : []) || [];
        const symClean = normBaseSym(symbol);
        const wantChain = String(rawIntent?.chainId || '').trim();
        const nextSl = rawIntent?.sl !== undefined ? Number(rawIntent.sl) : undefined;
        const nextTp = rawIntent?.tp !== undefined ? Number(rawIntent.tp) : undefined;
        if (!(nextSl > 0) && !(nextTp > 0)) return 0;
        let updated = 0;
        for (const p of positions) {
            if (!p) continue;
            if (symClean && normBaseSym(p.symbol) !== symClean) continue;
            const parsed = M?.parseChainComment ? M.parseChainComment(p.comment) : null;
            if (!parsed) continue;
            if (wantChain && parsed.chainId !== wantChain) continue;
            const patch = { ticket: p.ticket, accountId, _strategyExec: true, _internalBypass: true, _replayExecTs: barTimeMs || undefined };
            let changed = false;
            if (nextSl > 0 && Number(p.sl || 0) !== nextSl) { patch.sl = nextSl; changed = true; }
            if (nextTp > 0 && Number(p.tp || 0) !== nextTp) { patch.tp = nextTp; changed = true; }
            if (!changed) continue;
            try { pt.modifyPosition(patch); updated++; } catch (_) {}
        }
        return updated;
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
            const chObj = root.tvWidget?.activeChart?.();
            const curRes = chObj?.resolution?.() || '';
            const curSym = chObj?.symbol?.() || root.TradeUIInstance?.currentSymbol || '';
            const resMs = resolutionToMs(curRes);
            const hasIsLast = Boolean(ctx?.symbol && typeof ctx.symbol.isLastBar === 'boolean');
            const isForming = hasIsLast ? ctx.symbol.isLastBar : (bar.time > 0 && (Date.now() - bar.time) < resMs);

            let st = _studyBarState.get(instance);
            if (!st) {
                st = { lastTime: 0, pendingBar: null, pendingSigs: [] };
                _studyBarState.set(instance, st);
            }
            let n = 0;
            // Bar rollover: finalize the previous bar's final (non-repainted) signals with closed: true
            if (st.lastTime > 0 && bar.time > st.lastTime && st.pendingBar && st.pendingSigs.length) {
                const closeState = { closed: true, isLastBar: false, isForming: false, isConfirmedClose: true, barTime: st.pendingBar.time };
                for (const ps of st.pendingSigs) {
                    if (ps && ps.action) n += emitSignal(indName, st.pendingBar, ps, { closed: true, barState: closeState, resolution: curRes });
                }
                st.pendingBar = null;
                st.pendingSigs = [];
            } else if (st.lastTime > 0 && bar.time < st.lastTime) {
                // History reload/reset: discard stale pending forming-bar signals
                st.pendingBar = null;
                st.pendingSigs = [];
            }

            root.TVStrategyTesterBridge?.notifyStudyBar?.(indName, bar.time, { symbol: curSym, resolution: curRes });
            const barState = { closed: !isForming, isLastBar: isForming, isForming, isConfirmedClose: !isForming, barTime: bar.time };
            const sigs = instance.signals(bar, ctx, getInput, mainOut, barState);
            const arr = Array.isArray(sigs) ? sigs : (sigs ? [sigs] : []);

            st.lastTime = bar.time;
            if (isForming) {
                // Overwrite with latest tick's signals so vanished intrabar crosses never fire on close
                st.pendingBar = bar;
                st.pendingSigs = arr.filter((s) => s && s.action);
            } else {
                st.pendingBar = null;
                st.pendingSigs = [];
            }

            // Emit immediately: closed historical bars execute now; forming-bar signals only fire if
            // the strategy declared trigger:'touch'|'intrabar' (or account execTiming==='intrabar').
            for (const s of arr) {
                if (s && s.action) n += emitSignal(indName, bar, s, { closed: !isForming, barState, resolution: curRes });
            }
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
        getExecTiming,
        applyDynamicSlTp,
        handleBarTick,
        bindReplayListener,
        runInstantBacktest,
        aggregateBars,
        loadCachedBarsForBacktest,
        isPaperOnlyAccount,
        isStrategyOnlyAccount,
        checkManualOrderGuard,
        checkStrategyCombo,
        activatePaperModeForStrategy,
        getCurrentFeedMeta,
        normResToken,
        normBaseSym,
        resolutionToMs,
        getLiveCutoffMs,
    };

    if (root) root.TVIndicatorStrategyRunner = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
