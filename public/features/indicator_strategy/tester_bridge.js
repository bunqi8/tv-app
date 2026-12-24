/**
 * Unified Strategy Tester <-> Real Ephemeral Temp Paper Account Bridge
 * ---------------------------------------------------------------------
 * - ONE source of truth for temp testing: creates a real ephemeral Paper Account
 *   (`Temp: <name>`, `ephemeral: true`, zero localStorage/IDB writes) inside
 *   `window.PaperTrading` so it appears directly in the Paper tab (Positions,
 *   History, P&L, Ledger, Activity) and auto-deletes when the strategy is removed.
 * - Executes the user's EXACT local pasted JS script via `TVHeadlessPine` over
 *   **All Cached** bars (`TVBarCache` yearly streaming 1m->higher TF) by default,
 *   with live/replay chart signals merged seamlessly on top (zero duplicates).
 * - Mounts controls on a clean dedicated toolbar row above `#st-range-bar` so the
 *   Strategy Tester title and tabs never overlap or clip.
 */
(function (root) {
    'use strict';

    const SANDBOX_ID = '__sandbox__';
    const _signalBuffers = new Map(); // normStratName -> { name, signals: [], seen: Set, timerId, cachedRunKey, cachedInfo, cachedBusy }
    const _accountModeByStrat = new Map(); // normStratName -> SANDBOX_ID | paperAccountId
    const _viewOptsByStrat = new Map();
    let _uiWired = false;
    let _lastActiveStrat = '';
    let _lastSymbol = '';

    function patchStrategyTesterPresence() { return Boolean(root.TVStrategyTesterPatches?.patchPresence?.(api)); }
    function patchStrategyTesterPagination() { return Boolean(root.TVStrategyTesterPatches?.patchPagination?.()); }

    function getMath() { return root.TVStrategyTesterMath; }
    function getPaper() { return root.PaperTrading; }
    function getTempPaper() { return root.TVTempPaper; }
    function getHeadless() { return root.TVHeadlessPine; }
    function getRunner() { return root.TVIndicatorStrategyRunner; }
    function getStore() { return root.TVIndicatorStrategyStore; }
    function normKey(name) { return String(name || '').trim().toLowerCase(); }

    function getUI() { return root.TVStrategyBridgeUI; }
    function normRes(r) {
        const s = String(r || '').trim().toUpperCase();
        if (s === '1D' || s === 'D1' || s === 'DAY' || s === 'DAILY') return 'D';
        if (s === '1W' || s === 'W1' || s === 'WEEK' || s === 'WEEKLY') return 'W';
        if (s === '1MO' || s === '1MN' || s === 'MN1' || s === 'MN' || s === 'MONTH' || s === 'MONTHLY') return 'M';
        return s;
    }
    function targetKey(sym, res) { return `${String(sym || '').trim().split(':').pop().toUpperCase()}|${normRes(res)}`; }
    function resetBufferForTarget(buf, sym, res) {
        if (!buf) return;
        const nextKey = targetKey(sym, res);
        if (buf.activeTargetKey && buf.activeTargetKey !== nextKey) {
            buf.signals = []; buf.seen = new Set(); buf.chartSignals = []; buf.chartSeen = new Set();
            buf.headlessSignals = []; buf.headlessActive = false; buf.cachedRunKey = '';
            buf.cachedInfo = null; buf.lastParity = null; buf.lastInsights = null; buf.lastChartBarMs = 0;
        }
        buf.activeTargetKey = nextKey;
    }
    function resolveChartTarget() {
        let sym = _lastSymbol || '', res = '5';
        try { const ch = root.tvWidget?.activeChart?.(); if (ch) { if (typeof ch.symbol === 'function' && ch.symbol()) sym = String(ch.symbol()); if (typeof ch.resolution === 'function' && ch.resolution()) res = String(ch.resolution()); } } catch (_) {}
        return { symbol: sym, resolution: res };
    }

    function resolveDisplayCurrency(strategyName, explicitAccId = '') {
        const name = strategyName || getActiveStrategyName(), buf = _signalBuffers.get(normKey(name));
        const bound = root.TVStrategySnapshotStore?.getBoundCurrencyForStrategy?.(name, buf, explicitAccId || getSelectedAccountId(name));
        if (bound) return bound;
        const selId = explicitAccId || getSelectedAccountId(name), acc = selId && selId !== SANDBOX_ID ? getPaper()?.getAccountById?.(selId) : null;
        if (acc && acc.currency) return String(acc.currency).toUpperCase() === 'INR' ? 'INR' : 'USD';
        const up = String((buf && buf.targetSym) || resolveChartTarget().symbol || _lastSymbol || '').toUpperCase();
        return (/^(NSE|BSE|MCX):/.test(up) || /NIFTY|SENSEX|BANKEX|FINNIFTY|MIDCPNIFTY/.test(up)) ? 'INR' : (up ? 'USD' : 'INR');
    }

    function patchStrategyTesterCurrency() { return Boolean(root.TVStrategyTesterPatches?.patchCurrency?.(api)); }

    function getOrCreateBuffer(strategyName) {
        const key = normKey(strategyName);
        if (!key) return null;
        if (!_signalBuffers.has(key)) {
            _signalBuffers.set(key, {
                name: String(strategyName).trim(), signals: [], chartSignals: [], chartSeen: new Set(),
                headlessSignals: [], headlessActive: false, activeTargetKey: '', seen: new Set(),
                targetSym: '', targetRes: '', locked: true, standalone: false, lastChartBarMs: 0, chartResetCount: 0,
                timerId: null, cachedTimerId: null, cachedRunKey: '', cachedBusy: false,
                cachedInfo: null, lastParity: null, lastInsights: null,
            });
        }
        return _signalBuffers.get(key);
    }

    function getViewOpts(strategyName) {
        const key = normKey(strategyName);
        if (!_viewOptsByStrat.has(key)) {
            const pol = root.TVChainProtocol?.loadGlobalPolicy?.() || { allowConcurrentChains: false, maxConcurrentChains: 5 };
            _viewOptsByStrat.set(key, { allowConcurrentChains: Boolean(pol.allowConcurrentChains), maxConcurrentChains: pol.maxConcurrentChains, tpMode: 'auto', tpRr: 1, slMode: 'auto', slRr: 1, rangePreset: 'default', startDate: '', endDate: '', isLiveEnd: true });
        }
        return _viewOptsByStrat.get(key);
    }

    function getSelectedAccountId(strategyName) {
        return _accountModeByStrat.get(normKey(strategyName)) || SANDBOX_ID;
    }

    function getActiveStrategyName() {
        const eng = root.StrategyEngine;
        if (eng && eng.activeStrategyName) return String(eng.activeStrategyName);
        if (_lastActiveStrat) return _lastActiveStrat;
        try {
            const saved = root.localStorage && root.localStorage.getItem('tv_active_strategy');
            if (saved) return saved;
        } catch (_) {}
        const first = _signalBuffers.values().next().value;
        return first ? first.name : '';
    }

    function ingestSignalIntoBuffer(buf, sig) {
        const M = getMath();
        if (!M || !buf || !sig) return false;
        const dk = M.signalDedupKey(sig);
        if (buf.seen.has(dk)) return false;
        buf.seen.add(dk);
        const n = buf.signals.length;
        buf.signals.push(sig);
        if (n > 0 && sig.time < buf.signals[n - 1].time) buf.signals.sort((a, b) => a.time - b.time);
        if (buf.signals.length > Math.max(M.MAX_SIGNALS_PER_STRAT || 10000, 250000)) { buf.capHit = true; const dr = buf.signals.shift(); if (dr) buf.seen.delete(M.signalDedupKey(dr)); }
        return true;
    }

    function setProgress(pct, label, meta) {
        if (typeof document === 'undefined') return;
        const w = document.getElementById('st-prog-wrap'), f = document.getElementById('st-prog-fill'), p = document.getElementById('st-data-scope-pill');
        if (w) w.style.display = (pct > 0 && pct < 100) ? 'inline-flex' : 'none';
        if (f) f.style.width = `${Math.max(0, Math.min(100, pct))}%`;
        if (p && label) p.textContent = label;
        root.TVStrategyPanelUI?.syncProgress?.(pct, label, meta);
    }

    const SRC_KEY = 'tv_strat_signal_source_v1';
    const _rSrc = () => { try { return JSON.parse(root.localStorage?.getItem(SRC_KEY) || '{}') || {}; } catch (_) { return {}; } };
    function getSignalSource(s) { const n = s || getActiveStrategyName(), o = getViewOpts(n); if (!o.signalSource) { const sv = _rSrc()[normKey(n)]; if (sv === 'tv_chart' || sv === 'headless') o.signalSource = sv; } return o.signalSource === 'tv_chart' ? 'tv_chart' : 'headless'; }
    function setSignalSource(strategyName, src, opt = {}) {
        const name = strategyName || getActiveStrategyName(), buf = getOrCreateBuffer(name), opts = getViewOpts(name), M = getMath(), next = src === 'tv_chart' ? 'tv_chart' : 'headless';
        if (opts.signalSource === next && (opt.skipPersist || _rSrc()[normKey(name)] === next)) return next;
        opts.signalSource = next; if (!opt.skipPersist) { try { const p = _rSrc(); if (p[normKey(name)] !== next) { p[normKey(name)] = next; root.localStorage?.setItem(SRC_KEY, JSON.stringify(p)); } } catch (_) {} root.TVStratTabSession?.patchTabStrategy?.({ strategyName: name, signalSource: next }); }
        if (buf && M) {
            const arr = next === 'tv_chart' ? (buf.chartSignals || []) : (buf.headlessSignals || []);
            let sorted = arr; for (let i = 1; i < arr.length; i++) if (arr[i].time < arr[i - 1].time) { sorted = arr.slice().sort((a, b) => a.time - b.time); break; }
            buf.headlessActive = next !== 'tv_chart' && buf.headlessSignals.length > 0;
            buf.signals = sorted === arr ? arr.slice() : sorted; buf.seen = new Set(buf.signals.map((s) => M.signalDedupKey(s)));
            if (root.TVStrategySnapshotManager && buf.targetSym && !buf.tempAccountId) buf.tempAccountId = root.TVStrategySnapshotManager.getAccountId(buf.name, next, { symbol: buf.targetSym, res: buf.targetRes, broker: buf.targetBroker });
            if (buf.signals.length) recalculate(buf.name); else if (root.StrategyEngine?.resultsByStrategy) root.StrategyEngine.resultsByStrategy.delete(buf.name);
            if (!opt.skipPersist && next === 'headless' && !buf.headlessSignals.length && buf.targetSym && getRunMode(buf.name) === 'backtest') runAllCachedForStrategy(buf.name, { force: false }).catch(() => {});
        }
        return next;
    }
    function scheduleAutoAllCachedRun(strategyName) {
        const buf = getOrCreateBuffer(strategyName);
        if (!buf || buf.cachedBusy || getSignalSource(buf.name) === 'tv_chart' || root.TVLiveSession?.getSession?.(buf.name)) return;
        const { symbol, resolution } = resolveChartTarget();
        if (!symbol) return;
        const runKey = `${normKey(buf.name)}|${symbol.toUpperCase()}|${resolution}`;
        if (buf.cachedRunKey === runKey || buf.cachedTimerId) return;
        buf.cachedTimerId = setTimeout(async () => {
            buf.cachedTimerId = null;
            const sl = root.TVStrategyStreamLoader;
            if (sl?.shouldDeferAutoCachedRun) {
                const dg = await sl.shouldDeferAutoCachedRun(symbol, resolution, { broker: buf.targetBroker || '' });
                if (dg.defer) { buf.cachedInfo = { barsCount: 0, deferred: true, cachedBars: dg.barCount, label: dg.label, error: '' }; syncControlsUI(buf.name); return; }
            }
            runAllCachedForStrategy(buf.name, { force: false }).catch(() => {});
        }, 1500);
    }

    function ensureStrategyTabVisible(strategyName) {
        const name = String(strategyName || '').trim();
        if (!name) return;
        _lastActiveStrat = name;
        try {
            if (root.StrategyEngine && !root.StrategyEngine.activeStrategyName) root.StrategyEngine.activeStrategyName = name;
            // Unified mode: strategies live inside the Paper tab (no separate top-level Strategy dock tab)
            if (root.TVPaperStrategyTabs && typeof root.TVPaperStrategyTabs.isUnifiedMode === 'function' && root.TVPaperStrategyTabs.isUnifiedMode()) {
                root.TVBottomDock?.syncStrategyTab?.({ visible: false });
                root.TVPaperStrategyTabs?.injectSubTabs?.();
                return;
            }
            if (root.TVBottomDock) {
                root.TVBottomDock.syncStrategyTab?.({ visible: true, name, activate: false });
                root.TVBottomDock.renderTabs?.(true);
            }
        } catch (_) {}
    }

    function getStrategyNameForAccount(accountId) {
        const id = String(accountId || '');
        if (!id) return '';
        for (const [k, accId] of _accountModeByStrat.entries()) if (String(accId) === id && _signalBuffers.get(k)?.name) return _signalBuffers.get(k).name;
        const tp = getTempPaper();
        if (tp?.getTempAccountId) for (const buf of _signalBuffers.values()) if (buf?.name && (buf.tempAccountId === id || tp.getTempAccountId(buf.name) === id)) return buf.name;
        return root.TVStrategyPlotController?.getEntry?.(id)?.strategyName || String(getPaper()?._meta?.accounts?.find?.((a) => a && a.id === id)?.strategyName || '');
    }

    function getRunMode(strategyName) {
        const opts = getViewOpts(strategyName || getActiveStrategyName());
        return String(opts.runMode || 'backtest').toLowerCase();
    }

    async function setRunMode(strategyName, mode, explicitAccountId) {
        const name = strategyName || getActiveStrategyName();
        const rm = ['backtest', 'live', 'replay'].includes(String(mode || '').toLowerCase()) ? String(mode).toLowerCase() : 'backtest';
        const opts = getViewOpts(name);
        opts.runMode = rm;
        const selId = explicitAccountId && String(explicitAccountId).startsWith('paper_') ? String(explicitAccountId) : getSelectedAccountId(name);
        if (explicitAccountId && selId.startsWith('paper_')) _accountModeByStrat.set(normKey(name), selId.startsWith('paper_temp_') ? SANDBOX_ID : selId);
        const store = getStore();
        const cfgId = selId === SANDBOX_ID ? (getTempPaper()?.getTempAccountId?.(name) || '') : String(selId || '');
        if (cfgId.startsWith('paper_') && store && typeof store.saveConfig === 'function') {
            const curCfg = (typeof store.getConfigSync === 'function' ? store.getConfigSync(cfgId) : null) || {};
            const isTemp = cfgId.startsWith('paper_temp_');
            await store.saveConfig(cfgId, { ...curCfg, indicatorName: curCfg.indicatorName || name, ruleMode: curCfg.ruleMode || 'hook', enabled: rm !== 'backtest', runMode: rm, fixedLots: curCfg.fixedLots || opts.fixedLots || 0.01, chainMode: opts.allowConcurrentChains ? 'concurrent' : 'sequential', maxConcurrentChains: opts.maxConcurrentChains || 5, warmupBars: isTemp ? 0 : (curCfg.warmupBars ?? 0) });
        }
        root.TVStratTabSession?.patchTabStrategy?.({ strategyName: name, runMode: rm }); syncControlsUI(name); return rm;
    }

    function scanAttachedChartStrategies() {
        const hp = getHeadless();
        if (!hp || typeof hp.findLocalScriptSource !== 'function') return 0;
        let studies = [];
        try {
            const ch = root.tvWidget?.activeChart?.();
            if (ch && typeof ch.getAllStudies === 'function') studies = ch.getAllStudies() || [];
        } catch (_) { studies = []; }
        if (!Array.isArray(studies) || !studies.length) return 0;
        let found = 0;
        for (const st of studies) {
            const nm = st && st.name ? String(st.name).trim() : '';
            if (!nm || root.TVStratTabSession?.isDismissed?.(nm)) continue;
            const code = hp.findLocalScriptSource(nm);
            if (!code || !/this\.signals\s*=/.test(code)) continue;
            const buf = getOrCreateBuffer(nm);
            if (!buf) continue;
            ensureStrategyTabVisible(buf.name);
            const tp = getTempPaper();
            if (tp && getSelectedAccountId(buf.name) === SANDBOX_ID && !getPaper()?._meta?.accounts?.some((a) => a && a.ephemeral && normKey(a.strategyName) === normKey(buf.name))) {
                tp.ensureTempAccount(buf.name, { currency: resolveDisplayCurrency(buf.name), initialBalance: 100000 });
            }
            syncControlsUI(buf.name);
            scheduleAutoAllCachedRun(buf.name);
            found++;
        }
        return found;
    }

    async function runAllCachedForStrategy(strategyName, opts = {}) {
        const name = strategyName || getActiveStrategyName(), buf = getOrCreateBuffer(name);
        const runner = getRunner(), hp = getHeadless(), M = getMath(), rc = root.TVStrategyRunCache;
        if (!buf || !runner || !hp || !M) return null;
        if (!opts.compareOnly && (getSignalSource(buf.name) === 'tv_chart' || getRunMode(buf.name) !== 'backtest')) return buf.cachedInfo;
        const bmRun = root.TVStrategySnapshotStore?.resolveBoundMetaSync?.(opts.accountId || buf.tempAccountId || '') || null;
        const target = resolveChartTarget(), useLocked = Boolean((buf.locked || buf.standalone || bmRun?.symbol) && !opts.symbol && !opts.resolution);
        const sym = String(opts.symbol || (useLocked ? (bmRun?.symbol || buf.targetSym) : target.symbol) || target.symbol || _lastSymbol || '').trim();
        const res = String(opts.resolution || opts.res || (useLocked ? (bmRun?.res || buf.targetRes) : target.resolution) || target.resolution || '5').trim();
        const wantBroker = String(opts.broker || (bmRun?.broker && (!opts.symbol || targetKey(opts.symbol, res).split('|')[0] === targetKey(bmRun.symbol, res).split('|')[0]) ? bmRun.broker : '') || buf.targetBroker || '').trim();
        if (!sym) return null;
        const runKey = `${normKey(buf.name)}|${targetKey(sym, res)}`;
        if (buf.cachedBusy) {
            if (!opts.force && !opts.bypassCache && buf.cachedRunKey === runKey) return buf.cachedInfo;
            buf.runSeq = (buf.runSeq || 0) + 1; buf.aborted = true; buf.cachedBusy = false;
        }
        resetBufferForTarget(buf, sym, res); buf.targetSym = sym; buf.targetRes = normRes(res);
        if (!opts.force && !opts.bypassCache && buf.cachedRunKey === runKey) return buf.cachedInfo;
        const code = hp.findLocalScriptSource(buf.name);
        if (!code) {
            buf.cachedRunKey = runKey; buf.cachedInfo = { barsCount: 0, error: 'Script not in local storage (chart signals only)' };
            syncControlsUI(buf.name); return buf.cachedInfo;
        }
        let didLoadPhase = false, finishedOk = false; const mySeq = (buf.runSeq = (buf.runSeq || 0) + 1); buf.aborted = false;
        const isCancelled = () => Boolean(buf.aborted || buf.runSeq !== mySeq || _signalBuffers.get(normKey(buf.name)) !== buf);
        buf.cachedBusy = true; buf.cachedInfo = { busy: true, sym, res, pct: 3 };
        syncControlsUI(buf.name); setProgress(3, `1/3 Reading ${sym} ${res} cache…`, { busy: true, sym, res });
        try {
            const scriptDefs = hp.parseScriptInputsMeta?.(code) || [], chartInputs = root.TVParityAudit?.readChartStudyInputs?.(buf.name) || {}, baseInputs = { ...chartInputs, ...(opts.inputs || (getViewOpts(buf.name).inputs || {})) };
            if (!opts.compareOnly && !Number(root._tvGetBarsInFlight || 0)) { const mr = root.TVChainProtocol?.applyPolicyToChartStudy?.(buf.name, getViewOpts(buf.name), scriptDefs); if (mr?.changed) { buf.chartSignals = []; buf.chartSeen = new Set(); } }
            const effInputs = (!opts.compareOnly && root.TVChainProtocol?.mergePolicyIntoHeadlessInputs) ? root.TVChainProtocol.mergePolicyIntoHeadlessInputs(scriptDefs, baseInputs, getViewOpts(buf.name)) : baseInputs;
            const sm = root.TVStrategySnapshotManager;
            const snapAid = opts.accountId || sm?.getAccountId?.(buf.name, 'headless', { symbol: sym, res, broker: wantBroker }) || '';
            if (!opts.compareOnly && snapAid) buf.tempAccountId = snapAid;
            if (sm && !opts.compareOnly && !opts.bypassCache && !opts.forceFull && !opts.partialRange && snapAid && root.TVStrategySnapshotStore?.getMetaSync?.(snapAid, 'headless')) {
                const cu = await sm.catchUpHeadlessSnapshot(snapAid, { viewOpts: getViewOpts(buf.name), force: Boolean(opts.force), onStatus: (m) => { if (m?.syncNote) setProgress(65, m.syncNote, { busy: true, sym, res }); } });
                if (isCancelled()) return null;
                if (cu && Array.isArray(cu.signals) && (cu.ok || cu.modified || cu.deepWarmup || cu.offline)) {
                    buf.headlessSignals = cu.signals; buf.headlessActive = true; buf.signals = cu.signals.slice(); buf.seen = new Set(cu.signals.map((s) => M.signalDedupKey(s)));
                    buf.cachedRunKey = runKey; buf.cachedInfo = { ...(cu.meta?.info || {}), barsCount: Number(cu.meta?.barSource?.barsEvaluated || 0), startMs: Number(cu.meta?.barSource?.anchorStartMs || 0), endMs: Number(cu.meta?.barSource?.lastBarMs || 0), fromSnapshot: true, syncState: cu.meta?.syncState || 'synced', syncNote: cu.meta?.syncNote || '', error: '' };
                    if (sym) _lastSymbol = sym;
                    ensureStrategyTabVisible(buf.name); recalculate(buf.name); finishedOk = true;
                    setProgress(100, cu.meta?.syncNote || '✓ Loaded saved snapshot', { done: true, sym, res });
                    return buf.cachedInfo;
                }
            }
            const tpPol = opts.compareOnly ? null : getViewOpts(buf.name);
            const bdRun = root.TVBrokerDefaults?.resolveFromWindow?.(sym, null) || null, feeCtx = (tpPol?.coverFeesInTp && root.TVChainTpOverride?.buildFeeCtx) ? root.TVChainTpOverride.buildFeeCtx(tpPol, bdRun, Number((bdRun && bdRun.contractSize) || getPaper()?.getSymbolSpec?.(sym)?.contractSize || 0)) : null;
            let cacheKey = '';
            if (rc && !opts.bypassCache) {
                const qSig = await rc.getQuickCacheSig(root.TVBarCache, sym, res, wantBroker);
                if (isCancelled()) return null;
                if (qSig) {
                    cacheKey = rc.buildKey({ stratName: buf.name, codeHash: rc.fnv1a(code), sym, res, broker: qSig.broker, barCount: qSig.barCount, endMs: qSig.endMs, defs: scriptDefs, inputs: effInputs, tpPolicy: tpPol, feeCtx });
                    const hit = rc.get(cacheKey);
                    if (hit) {
                        buf.headlessSignals = hit.signals;
                        buf.cachedRunKey = runKey; buf.cachedInfo = { ...hit.info, fromCache: true };
                        if (!opts.compareOnly && getSignalSource(buf.name) !== 'tv_chart') { buf.headlessActive = true; buf.signals = hit.signals.slice(); buf.seen = new Set(hit.keys); rc.mergeLiveTail?.(buf.signals, buf.seen, buf.chartSignals, buf.cachedInfo.endMs, (s) => M.signalDedupKey(s)); }
                        if (sym) _lastSymbol = sym;
                        ensureStrategyTabVisible(buf.name); recalculate(buf.name); finishedOk = true;
                        setProgress(100, `⚡ Cached · ${hit.info.barsCount.toLocaleString()} bars · ${hit.signals.length.toLocaleString()} signals`, { done: true, sym, res });
                        return buf.cachedInfo;
                    }
                }
            }
            const ev = hp.createStreamEvaluator ? hp.createStreamEvaluator(buf.name, { symbol: sym, code, inputs: effInputs, tpPolicy: tpPol, feeCtx, chunkSize: 12000 }) : null;
            const loaded = await runner.loadCachedBarsForBacktest(sym, res, { broker: wantBroker, lookbackDays: 'all', startSec: opts.startSec, endSec: opts.endSec, evaluator: (ev && ev.ok) ? ev : null, shouldCancel: isCancelled, onProgress: (pct, ph, yr) => { if (isCancelled()) return; const isLoad = ph === 'load'; if (isLoad) didLoadPhase = true; const uiPct = isLoad ? 4 + Math.round(pct * 0.4) : 6 + Math.round(pct * 0.8); const msg = `${isLoad ? '1/3 Reading' : '2/3 Streaming'} ${yr ? `${yr} · ` : ''}${sym} ${res} (${pct}%)…`; buf.cachedInfo = { busy: true, sym, res, pct: uiPct, label: msg }; setProgress(uiPct, msg, { busy: true, sym, res }); } });
            if (isCancelled() || loaded?.streamed?.cancelled) return null;
            const hasStreamed = Boolean(loaded && loaded.streamed);
            if (!hasStreamed && (!loaded || !Array.isArray(loaded.bars) || !loaded.bars.length)) {
                const em = (loaded && loaded.diag) || 'No cached bars'; buf.cachedRunKey = runKey; buf.cachedInfo = { barsCount: 0, error: em }; setProgress(0, em, { error: true, sym, res }); syncControlsUI(buf.name); return buf.cachedInfo;
            }
            const evalRes = hasStreamed ? loaded.streamed : (typeof hp.runScriptOnBarsAsync === 'function' ? await hp.runScriptOnBarsAsync(buf.name, loaded.bars, { symbol: sym, code, inputs: effInputs, tpPolicy: tpPol, feeCtx, chunkSize: 12000, shouldCancel: isCancelled, onProgress: (pct) => { if (isCancelled()) return; const uiPct = didLoadPhase ? 45 + Math.round(pct * 0.43) : 15 + Math.round(pct * 0.72); const msg = `2/3 Running strategy (${pct}% · ${loaded.bars.length.toLocaleString()} bars)…`; buf.cachedInfo = { busy: true, sym, res, pct: uiPct, label: msg }; setProgress(uiPct, msg, { busy: true, sym, res }); } }) : hp.runScriptOnBars(buf.name, loaded.bars, { symbol: sym, code }));
            if (isCancelled() || evalRes?.cancelled) return null;
            const barsCnt = hasStreamed ? Number(evalRes?.barsCount || 0) : loaded.bars.length; if (loaded) loaded.bars = null;
            if (!evalRes || !evalRes.ok || !evalRes.hasSignalsFn) {
                const em = (evalRes && evalRes.error) || 'Script has no signals()'; buf.cachedRunKey = runKey; buf.cachedInfo = { barsCount: barsCnt, error: em }; setProgress(0, em, { error: true, sym, res }); syncControlsUI(buf.name); return buf.cachedInfo;
            }
            setProgress(92, `3/3 Building chains (${evalRes.signals.length.toLocaleString()} signals)…`, { busy: true, sym, res });
            await new Promise((r) => setTimeout(r, 0));
            if (isCancelled()) return null;
            const fresh = new Map();
            for (const raw of evalRes.signals) {
                const s = M.normalizeSignalEvent({ time: raw.time, open: raw.open, high: raw.high, low: raw.low, close: raw.close }, raw, { symbol: sym });
                if (s) fresh.set(M.signalDedupKey(s), s);
            }
            const headSorted = Array.from(fresh.values()).sort((a, b) => a.time - b.time), freshKeys = Array.from(fresh.keys());
            buf.headlessSignals = headSorted;
            buf.cachedRunKey = runKey;
            buf.cachedInfo = { barsCount: barsCnt, startMs: loaded.rangeStartMs || evalRes.rangeStartMs || 0, endMs: loaded.rangeEndMs || evalRes.rangeEndMs || 0, sourceNote: loaded.aggTo ? `${loaded.aggTo}m from 1m` : String(loaded.sourceRes || res), resolution: normRes(res), broker: loaded.broker || '', isAllCached: !opts.partialRange, partialRange: Boolean(opts.partialRange), error: '' };
            if (!opts.compareOnly && getSignalSource(buf.name) !== 'tv_chart') { buf.headlessActive = true; buf.signals = headSorted.slice(); buf.seen = new Set(freshKeys); }
            if (rc && cacheKey) rc.set(cacheKey, { signals: headSorted, keys: freshKeys, info: buf.cachedInfo });
            if (sym) _lastSymbol = sym;
            ensureStrategyTabVisible(buf.name); const freshSim = recalculate(buf.name); finishedOk = true;
            if (sm && !opts.compareOnly && !opts.partialRange && snapAid) sm.saveRunSnapshot({ accountId: snapAid, strategyName: buf.name, signalSource: 'headless', sym, res, broker: loaded.broker || wantBroker, code, defs: scriptDefs, inputs: effInputs, tpPolicy: tpPol, viewOpts: getViewOpts(buf.name), signals: headSorted, simResult: freshSim, info: buf.cachedInfo }).catch(() => {});
            setProgress(100, `✓ Done · ${barsCnt.toLocaleString()} bars · ${evalRes.signals.length.toLocaleString()} signals`, { done: true, sym, res });
            return buf.cachedInfo;
        } catch (err) {
            if (isCancelled()) return null;
            const em = String((err && err.message) || err); buf.cachedInfo = { barsCount: 0, error: em }; setProgress(0, em, { error: true, sym, res }); syncControlsUI(buf.name); return buf.cachedInfo;
        } finally {
            buf.cachedBusy = false; if (!finishedOk && !isCancelled()) setProgress(0); if (!isCancelled()) syncControlsUI(buf.name);
        }
    }

    function notifyStudyBar(strategyName, barTime, meta = {}) {
        const buf = _signalBuffers.get(normKey(strategyName)), M = getMath();
        if (!buf || !M) return false;
        const tMs = M.normalizeTsMs(barTime);
        if (!(tMs > 0)) return false;
        const target = resolveChartTarget(), sym = meta.symbol || target.symbol || '', res = meta.resolution || target.resolution || '';
        if (sym && res && ((buf.locked || buf.standalone) && buf.targetSym && buf.targetRes ? targetKey(sym, res) !== targetKey(buf.targetSym, buf.targetRes) : (buf.activeTargetKey && targetKey(sym, res) !== buf.activeTargetKey))) return false;
        if (buf.lastChartBarMs > 0 && tMs < buf.lastChartBarMs) {
            const lsS = root.TVLiveSession?.getSession?.(buf.name);
            if (lsS && (lsS.mode === 'live' || lsS.mode === 'replay') && !meta.forceReset) { buf.earliestChartBarMs = Math.min(buf.earliestChartBarMs || tMs, tMs); return false; }
            buf.chartSignals = []; buf.chartSeen = new Set(); buf.lastParity = null;
            if (getSignalSource(buf.name) === 'tv_chart' || !buf.headlessActive) { buf.signals = []; buf.seen = new Set(); }
            if (buf.timerId) { clearTimeout(buf.timerId); buf.timerId = null; }
            buf.lastChartBarMs = tMs; buf.chartResetCount = (buf.chartResetCount || 0) + 1;
            return true;
        }
        if (tMs > buf.lastChartBarMs) buf.lastChartBarMs = tMs;
        if (!buf.earliestChartBarMs || tMs < buf.earliestChartBarMs) buf.earliestChartBarMs = tMs;
        return false;
    }

    function recordStudySignal(strategyName, bar, rawIntent, meta = {}) {
        const M = getMath();
        if (!M || !strategyName || !rawIntent || root.TVStratTabSession?.isDismissed?.(strategyName)) return false;
        const isClosed = meta.closed !== undefined ? Boolean(meta.closed) : true;
        const accTiming = meta.accountTiming || getRunner()?.getExecTiming?.(strategyName) || 'bar_close';
        if (M.shouldAcceptSignal && !M.shouldAcceptSignal(rawIntent, isClosed, accTiming)) return false;
        const sig = M.normalizeSignalEvent(bar, rawIntent, { ...meta, closed: isClosed, accountTiming: accTiming });
        if (!sig) return false;
        const buf = getOrCreateBuffer(strategyName);
        if (!buf) return false;
        const target = resolveChartTarget();
        // Respect locked/standalone target: ignore live chart ticks from unrelated panes/symbols
        if ((buf.locked || buf.standalone) && buf.targetSym && buf.targetRes && targetKey(sig.symbol || target.symbol, target.resolution) !== targetKey(buf.targetSym, buf.targetRes)) {
            return false;
        }
        resetBufferForTarget(buf, sig.symbol || target.symbol, target.resolution);
        if (!buf.targetSym) buf.targetSym = sig.symbol || target.symbol;
        else if (!buf.targetSym.includes(':') && (sig.symbol || '').includes(':')) buf.targetSym = sig.symbol;
        if (!buf.targetRes) buf.targetRes = normRes(target.resolution);
        const dk = M.signalDedupKey(sig);
        if (!buf.chartSeen.has(dk)) {
            buf.chartSeen.add(dk);
            const cn = buf.chartSignals.length;
            buf.chartSignals.push(sig);
            if (cn > 0 && sig.time < buf.chartSignals[cn - 1].time) buf.chartSignals.sort((a, b) => a.time - b.time);
            if (buf.chartSignals.length > 50000) { buf.capHit = true; const dr = buf.chartSignals.shift(); if (dr) buf.chartSeen.delete(M.signalDedupKey(dr)); }
            if (isClosed && getRunMode(buf.name) !== 'backtest' && root.TVLiveSession?.getHistoryPolicy?.(buf.name) === 'include_history') root.TVLiveSession.scheduleCatchUp?.(buf.name, 250);
        }
        root.TVChunkRecorder?.onChartSignal?.(buf.name, sig);
        // Only ingest chart signals into the simulation stream while headless All-Cached hasn't taken over
        const tvOnly = getSignalSource(buf.name) === 'tv_chart';
        if (tvOnly || !buf.headlessActive) {
            if (!ingestSignalIntoBuffer(buf, sig)) return false;
        } else {
            const endMs = Number(buf.cachedInfo?.endMs || 0);
            if (endMs > 0 && sig.time > endMs && ingestSignalIntoBuffer(buf, sig)) buf._tailDirty = true;
            if (buf.timerId) clearTimeout(buf.timerId);
            buf.timerId = setTimeout(() => {
                buf.timerId = null;
                if (buf._tailDirty) { buf._tailDirty = false; recalculate(buf.name); return; }
                const pa = root.TVParityAudit; if (pa) buf.lastParity = pa.compareSignals(buf.chartSignals, buf.headlessSignals, { resolution: target.resolution });
                root.TVStrategySnapshotManager?.scheduleTvSave?.(buf, target); syncControlsUI(buf.name);
            }, 400);
            return true;
        }
        if (sig.symbol) _lastSymbol = sig.symbol;
        _lastActiveStrat = buf.name;

        if (buf.timerId) clearTimeout(buf.timerId);
        buf.timerId = setTimeout(() => {
            buf.timerId = null;
            recalculate(buf.name);
            scheduleAutoAllCachedRun(buf.name);
        }, 240);
        return true;
    }

    function removeBufferInternal(k, buf, notifyDetached = false) {
        if (buf) { buf.aborted = true; buf.runSeq = (buf.runSeq || 0) + 1; if (buf.timerId) clearTimeout(buf.timerId); if (buf.cachedTimerId) clearTimeout(buf.cachedTimerId); if (buf.cachedBusy) setProgress(0, ''); }
        const selId = _accountModeByStrat.get(k) || SANDBOX_ID;
        if (selId === SANDBOX_ID) { const tp = getTempPaper(); if (tp?.removeAllTempAccounts) tp.removeAllTempAccounts(buf.name, buf.tempAccountId ? [buf.tempAccountId] : null); else tp?.removeTempAccount?.(buf.name); const tid = tp?.getTempAccountId?.(buf.name); if (tid) getStore()?.deleteConfig?.(tid); if (buf.tempAccountId) getStore()?.deleteConfig?.(buf.tempAccountId); }
        else if (notifyDetached) root.FyersAPI?.showToast?.(`${buf.name} detached from chart — Saved Paper account & history kept`, 'info', 4000);
        _signalBuffers.delete(k);
        _accountModeByStrat.delete(k);
        _viewOptsByStrat.delete(k);
    }

    function purgeRemovedStrategies() {
        const eng = root.StrategyEngine;
        const alive = new Set((eng && eng.instances) ? Array.from(eng.instances.keys()).map(normKey) : []);
        try {
            const ch = root.tvWidget?.activeChart?.();
            const studies = (ch && typeof ch.getAllStudies === 'function') ? (ch.getAllStudies() || []) : [];
            for (const st of studies) if (st && st.name) alive.add(normKey(st.name));
        } catch (_) {}
        let purged = 0;
        let removedActive = false;
        for (const [k, buf] of Array.from(_signalBuffers.entries())) {
            if (buf && buf.standalone) continue; if (buf && (buf.plotHidden || root.TVStrategyPlotController?.shouldKeepBuffer?.(buf.name, buf))) continue;
            if (alive.size === 0 || !alive.has(k)) {
                if (normKey(_lastActiveStrat) === k) removedActive = true;
                removeBufferInternal(k, buf, true);
                purged++;
            }
        }
        if (purged > 0) {
            const next = _signalBuffers.values().next().value;
            if (removedActive || !next) {
                _lastActiveStrat = next ? next.name : '';
                if (!_lastActiveStrat) { try { root.localStorage?.removeItem('tv_active_strategy'); } catch (_) {} }
                if (next) switchStrategy(next.name);
                else if (root.StrategyTesterUI && (!eng?.instances || eng.instances.size === 0)) root.StrategyTesterUI.destroyAll?.();
            }
        }
        return purged;
    }

    function closeStrategy(strategyName, opts = {}) {
        const nm = strategyName || getActiveStrategyName(), k = normKey(nm), buf = _signalBuffers.get(k);
        const aid = _accountModeByStrat.get(k) || buf?.tempAccountId || '';
        if (!opts?.skipCleanup) root.TVStratTabSession?.cleanupTempStrategy?.(nm, aid === SANDBOX_ID ? (buf?.tempAccountId || '') : aid);
        if (!buf) return false;
        removeBufferInternal(k, buf, false);
        const next = _signalBuffers.values().next().value;
        _lastActiveStrat = next ? next.name : '';
        if (next) switchStrategy(next.name);
        else { try { if (!opts?.skipCleanup) root.localStorage?.removeItem('tv_active_strategy'); } catch (_) {} root.StrategyTesterUI?.destroyAll?.(); }
        return true;
    }

    function switchStrategy(strategyName) {
        const nm = String(strategyName || '').trim();
        if (!nm) return false;
        _lastActiveStrat = nm;
        if (root.StrategyEngine) root.StrategyEngine.activeStrategyName = nm;
        ensureStrategyTabVisible(nm);
        recalculate(nm);
        syncControlsUI(nm);
        return true;
    }

    function toggleTargetLock(strategyName) {
        const buf = _signalBuffers.get(normKey(strategyName || getActiveStrategyName()));
        if (!buf) return false;
        buf.locked = !buf.locked;
        if (!buf.locked) {
            const t = resolveChartTarget();
            if (t.symbol && targetKey(t.symbol, t.resolution) !== targetKey(buf.targetSym, buf.targetRes)) {
                buf.standalone = false;
                if (getSignalSource(buf.name) !== 'tv_chart') runAllCachedForStrategy(buf.name, { symbol: t.symbol, resolution: t.resolution, force: true }).catch(() => {});
            }
        }
        syncControlsUI(buf.name);
        return buf.locked;
    }

    async function openStandaloneTest(strategyName, symbol, resolution, opts = {}) {
        const buf = getOrCreateBuffer(strategyName);
        if (!buf) return null;
        buf.standalone = !opts.plotted;
        buf.locked = true;
        buf.targetSym = String(symbol || '').trim();
        buf.targetRes = normRes(resolution || '5');
        buf.targetBroker = String(opts.broker || '').trim();
        if (opts.accountId && String(opts.accountId).startsWith('paper_temp_')) buf.tempAccountId = String(opts.accountId);
        _lastSymbol = buf.targetSym; _lastActiveStrat = buf.name; ensureStrategyTabVisible(buf.name);
        const tp = getTempPaper();
        if (tp && getSelectedAccountId(buf.name) === SANDBOX_ID) {
            const acc = tp.ensureTempAccount(buf.name, { accountId: buf.tempAccountId, symbol: buf.targetSym, res: buf.targetRes, broker: buf.targetBroker, currency: resolveDisplayCurrency(buf.name), initialBalance: 100000 });
            if (acc?.id) buf.tempAccountId = acc.id;
        }
        if (root.TVPaperStrategyTabs?.isUnifiedMode?.()) {
            const pt = getPaper();
            const tid = getSelectedAccountId(buf.name) === SANDBOX_ID ? (buf.tempAccountId || tp?.getTempAccountId?.(buf.name)) : getSelectedAccountId(buf.name);
            if (tid && pt?.selectTabAccount) pt.selectTabAccount(tid, false);
            if (root.TVBrokerPanel && tid) root.TVBrokerPanel.inspectedPaperAccountId = tid;
            const cur = root.TVPaperStrategyTabs; if (cur && cur.isUnifiedMode?.()) cur.openSubTab(opts.activeSub || 'chains', { silent: Boolean(opts.silentDock) });
        } else {
            root.StrategyTesterUI?.show?.();
            root.TVBottomDock?.syncStrategyTab?.({ visible: true, name: buf.name, activate: true });
        }
        if (getSignalSource(buf.name) === 'tv_chart' && buf.signals.length > 0) recalculate(buf.name);
        return runAllCachedForStrategy(buf.name, { symbol: buf.targetSym, resolution: buf.targetRes, broker: buf.targetBroker, force: true });
    }

    function getMarkPrice(sym) {
        try {
            const raw = String(sym || _lastSymbol || '').trim(), clean = raw.split(':').pop().toUpperCase();
            const lq = root._liveQuotesBySymbol || {}, pq = getPaper()?._lastQuotesBySym || {};
            const q = lq[raw] || lq[clean] || pq[clean] || null;
            const px = Number(q && (q.lp || q.price || q.bid || q.last || 0));
            return px > 0 ? px : 0;
        } catch (_) { return 0; }
    }

    function computeResults(strategyName) {
        const M = getMath();
        if (!M || !strategyName) return null;
        const key = normKey(strategyName);
        const selId = getSelectedAccountId(strategyName);
        const opts = getViewOpts(strategyName);

        if (selId !== SANDBOX_ID) {
            const pt = getPaper();
            const acc = pt && typeof pt.getAccountById === 'function' ? pt.getAccountById(selId) : null;
            if (acc) {
                const pos = typeof pt.getPositions === 'function' ? (pt.getPositions(selId) || []) : [];
                let hist = [];
                if (pt._historyMemCache && typeof pt._historyMemCache.get === 'function') {
                    hist = [...(pt._historyMemCache.get(`${selId}::main`) || []), ...(pt._historyMemCache.get(`${selId}::replay`) || [])];
                } else if (typeof pt.getHistory === 'function') {
                    hist = pt.getHistory(selId) || [];
                }
                return M.buildResultsFromPaperAccount(strategyName, acc, pos, hist, opts);
            }
        }

        const buf = _signalBuffers.get(key);
        if (!buf || !buf.signals.length || root.TVStratTabSession?.isDismissed?.(buf.name)) return null;
        const bmSim = root.TVStrategySnapshotStore?.resolveBoundMetaSync?.(buf.tempAccountId || '') || null, simSym = bmSim?.symbol || buf.targetSym || resolveChartTarget().symbol || _lastSymbol || '', markPx = getMarkPrice(simSym);
        const bd = root.TVBrokerDefaults?.resolveFromWindow?.(simSym, null) || null, srcNow = getSignalSource(buf.name), pin = root.TVStrategySnapshotManager?.getPinnedFees?.(buf.tempAccountId, srcNow) || null;
        const simCs = Number((pin && pin.contractSize) || (bd && bd.contractSize) || getPaper()?.getSymbolSpec?.(simSym)?.contractSize || 0);
        const effLots = opts._sizingCustom ? Math.max(0.0001, Number(opts.fixedLots) || 0.01) : Math.max(0.0001, Number((pin && pin.fixedLots) || (bd && bd.defaultLots) || opts.fixedLots || 0.01));
        const effComm = opts._sizingCustom ? Math.max(0, Number(opts.commissionPerLot) || 0) : Math.max(0, Number((pin && pin.commissionPerLot) ?? (bd && bd.commissionPerLot) ?? opts.commissionPerLot ?? 0));
        const effSpread = opts._sizingCustom ? Math.max(0, Number(opts.spreadPips) || 0) : Math.max(0, Number((pin && pin.spreadPips) ?? opts.spreadPips ?? 0));
        const effSlip = opts._sizingCustom ? Math.max(0, Number(opts.slippagePips) || 0) : Math.max(0, Number((pin && pin.slippagePips) ?? (bd && bd.slippagePips) ?? opts.slippagePips ?? 0));
        const effSwap = opts._sizingCustom ? (Number(opts.swapPerLotPerDay) || 0) : (Number((pin && pin.swapPerLotPerDay) ?? (bd && bd.swapPerLotPerDay) ?? opts.swapPerLotPerDay ?? 0) || 0);
        const swapTzOffsetSec = Number((pin && pin.swapTzOffsetSec) ?? (bd && bd.swapTzOffsetSec) ?? 0);
        const barWindow = (buf.cachedInfo && buf.cachedInfo.startMs > 0) ? { startMs: buf.cachedInfo.startMs, endMs: buf.cachedInfo.endMs, barsCount: buf.cachedInfo.barsCount } : null;
        const res = M.simulateSignals(buf.name, buf.signals, { ...opts, symbol: simSym, contractSize: simCs, pipUnit: (pin && pin.pipUnit) || (bd && bd.pipUnit) || 0.01, initialCapital: Math.max(10, Number(opts.initialCapital) || 100000), fixedLots: effLots, commissionPerLot: effComm, spreadPips: effSpread, slippagePips: effSlip, swapPerLotPerDay: effSwap, swapTzOffsetSec, markPrice: markPx, barWindow });
        const tp = getTempPaper(), curRm = String(opts.runMode || 'backtest').toLowerCase();
        const combo = { symbol: simSym, res: buf.targetRes || resolveChartTarget().resolution, broker: buf.targetBroker || (buf.cachedInfo?.broker || '') };
        const dstAid = (buf.tempAccountId && root.TVStrategySnapshotStore?.isUnifiedStrategyId?.(buf.tempAccountId) && /_r\d+$/.test(buf.tempAccountId)) ? buf.tempAccountId : (root.TVStrategySnapshotManager?.getAccountId?.(buf.name, srcNow, combo) || buf.tempAccountId);
        if (dstAid) buf.tempAccountId = dstAid;
        if (tp && res && curRm === 'backtest' && !root.TVStratTabSession?.isDismissed?.(buf.name)) {
            tp.syncSimResult(buf.name, res, { accountId: dstAid, signalSource: srcNow, cachedInfo: buf.cachedInfo || null, combo, symbol: simSym || 'BTCUSD', currency: resolveDisplayCurrency(buf.name), initialBalance: Math.max(10, Number(opts.initialCapital) || 100000), markPrice: markPx });
            if (srcNow === 'tv_chart' && buf.chartSignals.length && root.TVStrategySnapshotManager) root.TVStrategySnapshotManager.saveRunSnapshot({ accountId: dstAid, strategyName: buf.name, signalSource: 'tv_chart', sym: simSym, res: combo.res, broker: combo.broker, viewOpts: opts, signals: buf.chartSignals, simResult: res, info: { startMs: buf.chartSignals[0].time, endMs: buf.chartSignals[buf.chartSignals.length - 1].time, barsCount: buf.chartSignals.length } }).catch(() => {});
        } else if (curRm !== 'backtest') { root.TVLiveSession?.syncLiveCatchUp?.(buf.name); }
        return res;
    }

    function recalculate(strategyName) {
        const name = strategyName || getActiveStrategyName();
        if (!name) return null;
        const res = computeResults(name);
        if (!res) return null;
        const buf = _signalBuffers.get(normKey(name));
        const pa = root.TVParityAudit;
        if (buf && pa) {
            const { resolution } = resolveChartTarget();
            buf.lastParity = pa.compareSignals(buf.chartSignals, buf.headlessSignals, { resolution: (buf.cachedInfo && buf.cachedInfo.resolution) || resolution });
            buf.lastInsights = pa.computeStrategyInsights(res, buf.cachedInfo);
        }
        if (root.StrategyEngine && root.StrategyEngine.resultsByStrategy) {
            root.StrategyEngine.resultsByStrategy.set(name, res);
            if (!root.StrategyEngine.activeStrategyName) root.StrategyEngine.activeStrategyName = name;
        }
        try {
            if (typeof root.dispatchEvent === 'function') {
                root.dispatchEvent(new CustomEvent('strategy_performance_updated', { detail: res }));
            }
        } catch (_) {}
        if (root.StrategyTesterUI && typeof root.StrategyTesterUI.updateData === 'function') {
            try { root.StrategyTesterUI.updateData(res); } catch (_) {}
        }
        syncControlsUI(name);
        return res;
    }

    async function setAccountMode(strategyName, nextAccountId) {
        const name = strategyName || getActiveStrategyName();
        if (!name) return;
        const key = normKey(name);
        const sel = nextAccountId || SANDBOX_ID;
        _accountModeByStrat.set(key, sel);
        const store = getStore();
        if (sel !== SANDBOX_ID && store && typeof store.saveConfig === 'function') {
            const curCfg = (typeof store.getConfigSync === 'function' ? store.getConfigSync(sel) : null) || {};
            await store.saveConfig(sel, {
                ...curCfg,
                enabled: true,
                indicatorName: name,
                ruleMode: 'hook',
                execTiming: curCfg.execTiming || 'bar_close',
                chainMode: getViewOpts(name).allowConcurrentChains ? 'concurrent' : 'sequential', maxConcurrentChains: getViewOpts(name).maxConcurrentChains || 5,
                autoPlot: false,
            });
            root.FyersAPI?.showToast?.(`"${name}" attached to Paper Live (simulated only — no broker orders)`, 'success', 3500);
        }
        syncControlsUI(name);
        recalculate(name);
    }

    async function saveSandboxAsPaperAccount(strategyName) {
        const name = strategyName || getActiveStrategyName();
        const pt = getPaper();
        if (!name || !pt || typeof pt.createAccount !== 'function') {
            root.FyersAPI?.showToast?.('Paper Trading engine is still loading', 'warning');
            return null;
        }
        const created = await pt.createAccount({
            name: `${name.slice(0, 26)} (Paper)`,
            initialBalance: 100000,
            currency: resolveDisplayCurrency(name),
            switchTab: false,
        });
        const acc = created && created.account;
        if (!acc || !acc.id) return null;
        await setAccountMode(name, acc.id);
        root.FyersAPI?.showToast?.(`Saved "${acc.name}" permanently — Paper Live (no broker orders)`, 'success', 4500);
        return acc;
    }

    function openInPaper(strategyName) {
        const name = strategyName || getActiveStrategyName(), selId = getSelectedAccountId(name);
        if (selId === SANDBOX_ID) getTempPaper()?.openInPaperTab?.(name);
        else { getPaper()?.selectTabAccount?.(selId, false); root.TVBrokerPanel?.openTab?.('paper'); root.TVBrokerPanel?.renderOrPatch?.('paper', true); }
    }
    function openParityAudit(strategyName) {
        const name = strategyName || getActiveStrategyName(), buf = _signalBuffers.get(normKey(name)), pa = root.TVParityAudit;
        if (!pa || !buf) return;
        const res = (buf.cachedInfo && buf.cachedInfo.resolution) || resolveChartTarget().resolution;
        pa.openParityModal(buf.name, buf.lastParity || pa.compareSignals(buf.chartSignals, buf.headlessSignals, { resolution: res }), buf.lastInsights || pa.computeStrategyInsights(root.StrategyEngine?.resultsByStrategy?.get(buf.name), buf.cachedInfo), {
            chartSignals: buf.chartSignals, headlessSignals: buf.headlessSignals, signalSource: getSignalSource(buf.name), curSym: resolveDisplayCurrency(buf.name) === 'INR' ? '₹' : '$', simOpts: getViewOpts(buf.name),
            onRunHeadless: async () => { await runAllCachedForStrategy(buf.name, { force: true, compareOnly: true }); openParityAudit(buf.name); },
        });
    }
    function syncControlsUI(strategyName) {
        if (typeof document === 'undefined') return;
        patchStrategyTesterCurrency(); patchStrategyTesterPagination(); patchStrategyTesterPresence();
        const ui = getUI(); if (ui) { ui.patchStrategyTabs?.(api); ui.syncUI?.(api, strategyName); }
    }
    function injectHeaderControls() {
        if (typeof document === 'undefined') return false;
        patchStrategyTesterCurrency(); patchStrategyTesterPagination(); patchStrategyTesterPresence();
        const ui = getUI(); if (ui) { ui.patchStrategyTabs?.(api); return Boolean(ui.injectControls?.(api)); }
        return false;
    }

    function bindHeaderOverrides() {
        if (_uiWired || typeof document === 'undefined') return;
        _uiWired = true;
        const isBridgeManaged = () => {
            const name = getActiveStrategyName();
            const k = normKey(name);
            return Boolean(k && (_signalBuffers.has(k) || getSelectedAccountId(name) !== SANDBOX_ID));
        };
        document.addEventListener('click', (e) => {
            const target = e.target && e.target.closest ? e.target : null;
            if (!target || !isBridgeManaged()) return;
            const modeBtn = target.closest('#st-mode-btn-seq, #st-mode-btn-con');
            if (modeBtn) {
                const name = getActiveStrategyName();
                const o = getViewOpts(name); o.allowConcurrentChains = modeBtn.getAttribute('data-mode') === 'concurrent'; root.TVChainProtocol?.saveGlobalPolicy?.(o); const mr = root.TVChainProtocol?.applyPolicyToChartStudy?.(name, o); if (mr?.changed) { const b = _signalBuffers.get(normKey(name)); if (b) { b.chartSignals = []; b.chartSeen = new Set(); } }
                if (root.StrategyTesterUI) { root.StrategyTesterUI._chainsPage = 0; root.StrategyTesterUI._tradesPage = 0; }
                setTimeout(() => recalculate(name), 20);
                return;
            }
            const rangeBtn = target.closest('.st-range-btn');
            if (rangeBtn) {
                const name = getActiveStrategyName();
                const opts = getViewOpts(name);
                opts.rangePreset = rangeBtn.getAttribute('data-preset') || 'default';
                if (root.StrategyTesterUI) { root.StrategyTesterUI._chainsPage = 0; root.StrategyTesterUI._tradesPage = 0; }
                document.querySelectorAll('.st-range-btn').forEach((b) => b.classList.toggle('active', b === rangeBtn));
                if (opts.rangePreset !== 'custom') setTimeout(() => recalculate(name), 20);
                return;
            }
            if (target.closest('#st-btn-apply-range')) {
                const name = getActiveStrategyName();
                const opts = getViewOpts(name);
                opts.rangePreset = 'custom';
                opts.startDate = document.getElementById('st-range-start-date')?.value || '';
                opts.endDate = document.getElementById('st-range-end-date')?.value || '';
                opts.isLiveEnd = Boolean(document.getElementById('st-range-live-end')?.checked ?? true);
                if (root.StrategyTesterUI) { root.StrategyTesterUI._chainsPage = 0; root.StrategyTesterUI._tradesPage = 0; }
                setTimeout(() => recalculate(name), 20);
            }
        }, true);

        root.addEventListener('strategy_list_updated', () => { purgeRemovedStrategies(); if (_signalBuffers.size > 0) { const nm = getActiveStrategyName(); if (nm) ensureStrategyTabVisible(nm); } injectHeaderControls(); syncControlsUI(); });
        root.addEventListener('tv_paper_state_updated', () => {
            const name = getActiveStrategyName();
            syncControlsUI(name);
            if (name && getSelectedAccountId(name) !== SANDBOX_ID) recalculate(name);
        });
    }

    let _chartSubWired = false;
    function bindChartChangeEvents() {
        if (_chartSubWired) return;
        try {
            const ch = root.tvWidget?.activeChart?.();
            if (!ch || typeof ch.onSymbolChanged !== 'function') return;
            _chartSubWired = true;
            const onTargetChange = () => {
                const t = resolveChartTarget();
                if (!t.symbol) return;
                for (const buf of _signalBuffers.values()) {
                    if (buf.locked || buf.standalone) continue;
                    if (targetKey(t.symbol, t.resolution) !== targetKey(buf.targetSym, buf.targetRes)) {
                        if (getRunMode(buf.name) === 'backtest' && getSignalSource(buf.name) !== 'tv_chart') runAllCachedForStrategy(buf.name, { symbol: t.symbol, resolution: t.resolution, force: true }).catch(() => {});
                    }
                }
            };
            ch.onSymbolChanged().subscribe(null, onTargetChange);
            if (typeof ch.onIntervalChanged === 'function') ch.onIntervalChanged().subscribe(null, onTargetChange);
        } catch (_) {}
    }

    function init() {
        patchStrategyTesterCurrency();
        patchStrategyTesterPagination();
        patchStrategyTesterPresence();
        bindHeaderOverrides();
        bindChartChangeEvents();
        injectHeaderControls();
        const tryScan = (idx) => {
            bindChartChangeEvents();
            if (scanAttachedChartStrategies() > 0) return;
            const delays = [700, 1500, 2800, 5000, 8000];
            if (idx < delays.length) setTimeout(() => tryScan(idx + 1), delays[idx]);
        };
        tryScan(0);
        if (typeof document !== 'undefined' && !document.getElementById('st-paper-bridge-bar')) {
            setTimeout(() => { patchStrategyTesterCurrency(); patchStrategyTesterPagination(); patchStrategyTesterPresence(); injectHeaderControls(); }, 1200);
        }
    }

    const api = {
        SANDBOX_ID, hasAttachedStrategy: () => _signalBuffers.size > 0 || Boolean(_lastActiveStrat),
        hasActiveBuffer: () => _signalBuffers.size > 0,
        getActiveStrategyName, getBuffer: (name) => _signalBuffers.get(normKey(name || getActiveStrategyName())) || null,
        getViewOpts, openInPaper, openParityAudit, openStandaloneTest, closeStrategy, switchStrategy, toggleTargetLock,
        getStrategyNameForAccount, getRunMode, setRunMode, getSignalSource, setSignalSource,
        resolveDisplayCurrency, patchStrategyTesterCurrency, patchStrategyTesterPagination,
        scanAttachedChartStrategies, notifyStudyBar, recordStudySignal, runAllCachedForStrategy, purgeRemovedStrategies,
        getSelectedAccountId, setAccountMode, saveSandboxAsPaperAccount, computeResults, recalculate,
        injectHeaderControls, syncControlsUI, init,
    };
    if (root) root.TVStrategyTesterBridge = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
