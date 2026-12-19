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
    let _currencyPatched = false;
    let _paginationPatched = false;
    let _presencePatched = false;
    let _lastActiveStrat = '';
    let _lastSymbol = '';

    function patchStrategyTesterPresence() {
        const ui = root.StrategyTesterUI;
        if (_presencePatched || !ui || typeof ui.checkStrategyPresence !== 'function') return false;
        _presencePatched = true;
        const origCheck = ui.checkStrategyPresence.bind(ui);
        ui.checkStrategyPresence = function () { purgeRemovedStrategies(); if (_signalBuffers.size > 0) return; return origCheck(); };
        return true;
    }

    function patchStrategyTesterPagination() {
        const ui = root.StrategyTesterUI;
        if (_paginationPatched || !ui) return false;
        _paginationPatched = true;
        const PAGE_SIZE = 100;
        const makePager = (label, pageProp, total, page, totalPages) => {
            if (totalPages <= 1) return null;
            const d = document.createElement('div');
            d.style.cssText = 'display:flex;align-items:center;justify-content:space-between;padding:8px 10px;font-size:11px;color:#475569;border-top:1px solid #e2e8f0;';
            const s = page * PAGE_SIZE + 1, e = Math.min(total, (page + 1) * PAGE_SIZE);
            d.innerHTML = `<span>Showing ${s.toLocaleString()}–${e.toLocaleString()} of ${total.toLocaleString()} ${label}</span><div style="display:flex;gap:6px;align-items:center;"><button type="button" data-dir="-1" ${page <= 0 ? 'disabled' : ''} style="padding:3px 9px;border:1px solid #cbd5e1;border-radius:4px;background:#fff;cursor:pointer;font-size:11px;">← Prev</button><span>Page ${page + 1} / ${totalPages}</span><button type="button" data-dir="1" ${page >= totalPages - 1 ? 'disabled' : ''} style="padding:3px 9px;border:1px solid #cbd5e1;border-radius:4px;background:#fff;cursor:pointer;font-size:11px;">Next →</button></div>`;
            d.querySelectorAll('button').forEach((b) => b.addEventListener('click', (ev) => {
                ev.stopPropagation();
                ui[pageProp] = Math.max(0, Math.min(totalPages - 1, page + Number(b.getAttribute('data-dir'))));
                ui.renderActiveTab?.();
            }));
            return d;
        };
        if (typeof ui.renderTradeChains === 'function') {
            const origChains = ui.renderTradeChains.bind(ui);
            ui.renderTradeChains = function (body) {
                const cd = this.currentData;
                const closed = (cd && Array.isArray(cd.closedChains)) ? cd.closedChains : [];
                const open = (cd && Array.isArray(cd.openChains)) ? cd.openChains : [];
                const total = open.length + closed.length;
                if (!cd || total <= PAGE_SIZE) return origChains(body);
                const totalPages = Math.ceil(total / PAGE_SIZE);
                const page = Math.max(0, Math.min(totalPages - 1, Number(this._chainsPage || 0)));
                this._chainsPage = page;
                const slice = [...open, ...closed].slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
                this.currentData = { ...cd, openChains: slice.filter((c) => c && c.status === 'OPEN'), closedChains: slice.filter((c) => c && c.status !== 'OPEN') };
                try { origChains(body); } finally { this.currentData = cd; }
                const pager = makePager('chains', '_chainsPage', total, page, totalPages);
                if (pager && body && typeof body.appendChild === 'function') body.appendChild(pager);
            };
        }
        if (typeof ui.renderTradesList === 'function') {
            const origTrades = ui.renderTradesList.bind(ui);
            ui.renderTradesList = function (body) {
                const cd = this.currentData;
                const all = (cd && Array.isArray(cd.executedTrades)) ? cd.executedTrades : [];
                if (!cd || all.length <= PAGE_SIZE) return origTrades(body);
                const totalPages = Math.ceil(all.length / PAGE_SIZE);
                const page = Math.max(0, Math.min(totalPages - 1, Number(this._tradesPage || 0)));
                this._tradesPage = page;
                const slice = all.slice().reverse().slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
                this.currentData = { ...cd, executedTrades: slice };
                try { origTrades(body); } finally { this.currentData = cd; }
                const pager = makePager('trades (newest first)', '_tradesPage', all.length, page, totalPages);
                if (pager && body && typeof body.appendChild === 'function') body.appendChild(pager);
            };
        }
        return true;
    }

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
    function targetKey(sym, res) { return `${String(sym || '').toUpperCase()}|${normRes(res)}`; }
    function resetBufferForTarget(buf, sym, res) {
        if (!buf) return;
        const nextKey = targetKey(sym, res);
        if (buf.activeTargetKey && buf.activeTargetKey !== nextKey) {
            buf.signals = [];
            buf.seen = new Set();
            buf.chartSignals = [];
            buf.chartSeen = new Set();
            buf.headlessSignals = [];
            buf.headlessActive = false;
            buf.cachedRunKey = '';
            buf.cachedInfo = null;
            buf.lastParity = null;
            buf.lastInsights = null;
        }
        buf.activeTargetKey = nextKey;
    }
    function resolveChartTarget() {
        let sym = _lastSymbol || '';
        let res = '5';
        try {
            const ch = root.tvWidget?.activeChart?.();
            if (ch) {
                if (typeof ch.symbol === 'function' && ch.symbol()) sym = String(ch.symbol());
                if (typeof ch.resolution === 'function' && ch.resolution()) res = String(ch.resolution());
            }
        } catch (_) {}
        return { symbol: sym, resolution: res };
    }

    function resolveDisplayCurrency(strategyName) {
        const name = strategyName || getActiveStrategyName();
        const selId = getSelectedAccountId(name);
        if (selId && selId !== SANDBOX_ID) {
            const pt = getPaper();
            const acc = pt && typeof pt.getAccountById === 'function' ? pt.getAccountById(selId) : null;
            if (acc && acc.currency) return String(acc.currency).toUpperCase() === 'INR' ? 'INR' : 'USD';
        }
        const { symbol } = resolveChartTarget();
        const up = String(symbol || '').toUpperCase();
        if (/^(NSE|BSE|MCX):/.test(up) || /NIFTY|SENSEX|BANKEX|FINNIFTY|MIDCPNIFTY/.test(up)) return 'INR';
        return up ? 'USD' : 'INR';
    }

    function patchStrategyTesterCurrency() {
        const ui = root.StrategyTesterUI;
        if (_currencyPatched || !ui || typeof ui.formatCurrency !== 'function') return false;
        _currencyPatched = true;
        const origFmt = ui.formatCurrency.bind(ui);
        const origCompact = typeof ui.formatCurrencyCompact === 'function' ? ui.formatCurrencyCompact.bind(ui) : null;
        ui.formatCurrency = function (num, showPlus = false) {
            if (resolveDisplayCurrency() === 'INR') return origFmt(num, showPlus);
            if (num === null || num === undefined || isNaN(num)) return '$0.00';
            const val = Number(num);
            const absStr = Math.abs(val).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
            if (val < 0) return `\u2212$${absStr}`;
            if (showPlus && val > 0) return `+$${absStr}`;
            return `$${absStr}`;
        };
        if (origCompact) {
            ui.formatCurrencyCompact = function (num) {
                if (resolveDisplayCurrency() === 'INR') return origCompact(num);
                if (num === null || num === undefined || isNaN(num)) return '$0';
                return `$${Number(num).toLocaleString('en-US')}`;
            };
        }
        return true;
    }

    function getOrCreateBuffer(strategyName) {
        const key = normKey(strategyName);
        if (!key) return null;
        if (!_signalBuffers.has(key)) {
            _signalBuffers.set(key, {
                name: String(strategyName).trim(),
                signals: [],
                chartSignals: [],
                chartSeen: new Set(),
                headlessSignals: [],
                headlessActive: false,
                activeTargetKey: '',
                seen: new Set(),
                timerId: null,
                cachedTimerId: null,
                cachedRunKey: '',
                cachedBusy: false,
                cachedInfo: null,
                lastParity: null,
                lastInsights: null,
            });
        }
        return _signalBuffers.get(key);
    }

    function getViewOpts(strategyName) {
        const key = normKey(strategyName);
        if (!_viewOptsByStrat.has(key)) {
            _viewOptsByStrat.set(key, { allowConcurrentChains: false, rangePreset: 'default', startDate: '', endDate: '', isLiveEnd: true });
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
        buf.signals.push(sig);
        const maxLen = Math.max(M.MAX_SIGNALS_PER_STRAT || 10000, 250000);
        if (buf.signals.length > maxLen) {
            const drop = buf.signals.shift();
            if (drop) buf.seen.delete(M.signalDedupKey(drop));
        }
        return true;
    }

    function setProgress(pct, label) {
        if (typeof document === 'undefined') return;
        const wrap = document.getElementById('st-prog-wrap');
        const fill = document.getElementById('st-prog-fill');
        const pill = document.getElementById('st-data-scope-pill');
        if (wrap) wrap.style.display = (pct > 0 && pct < 100) ? 'inline-flex' : 'none';
        if (fill) fill.style.width = `${Math.max(0, Math.min(100, pct))}%`;
        if (pill && label) pill.textContent = label;
    }

    function scheduleAutoAllCachedRun(strategyName) {
        const buf = getOrCreateBuffer(strategyName);
        if (!buf || buf.cachedBusy) return;
        const { symbol, resolution } = resolveChartTarget();
        if (!symbol) return;
        const runKey = `${normKey(buf.name)}|${symbol.toUpperCase()}|${resolution}`;
        if (buf.cachedRunKey === runKey || buf.cachedTimerId) return;
        buf.cachedTimerId = setTimeout(() => {
            buf.cachedTimerId = null;
            runAllCachedForStrategy(buf.name, { force: false }).catch(() => {});
        }, 1500);
    }

    function ensureStrategyTabVisible(strategyName) {
        const name = String(strategyName || '').trim();
        if (!name) return;
        _lastActiveStrat = name;
        try {
            if (root.StrategyEngine && !root.StrategyEngine.activeStrategyName) {
                root.StrategyEngine.activeStrategyName = name;
            }
            if (root.TVBottomDock) {
                root.TVBottomDock.syncStrategyTab?.({ visible: true, name, activate: false });
                root.TVBottomDock.renderTabs?.(true);
            }
        } catch (_) {}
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
            if (!nm) continue;
            const code = hp.findLocalScriptSource(nm);
            if (!code || !/this\.signals\s*=/.test(code)) continue;
            const buf = getOrCreateBuffer(nm);
            if (!buf) continue;
            ensureStrategyTabVisible(buf.name);
            const tp = getTempPaper();
            if (tp && getSelectedAccountId(buf.name) === SANDBOX_ID) {
                tp.ensureTempAccount(buf.name, { currency: resolveDisplayCurrency(buf.name), initialBalance: 100000 });
            }
            syncControlsUI(buf.name);
            scheduleAutoAllCachedRun(buf.name);
            found++;
        }
        return found;
    }

    async function runAllCachedForStrategy(strategyName, opts = {}) {
        const name = strategyName || getActiveStrategyName();
        const buf = getOrCreateBuffer(name);
        const runner = getRunner();
        const hp = getHeadless();
        const M = getMath();
        if (!buf || !runner || !hp || !M) return null;
        if (buf.cachedBusy) return null;

        const target = resolveChartTarget();
        const sym = String(opts.symbol || target.symbol || _lastSymbol || '').trim();
        const res = String(opts.resolution || target.resolution || '5').trim();
        if (!sym) return null;
        resetBufferForTarget(buf, sym, res);
        const runKey = `${normKey(buf.name)}|${targetKey(sym, res)}`;
        if (!opts.force && buf.cachedRunKey === runKey) return buf.cachedInfo;

        const code = hp.findLocalScriptSource(buf.name);
        if (!code) {
            buf.cachedRunKey = runKey;
            buf.cachedInfo = { barsCount: 0, error: 'Script not in local storage (chart signals only)' };
            syncControlsUI(buf.name);
            return buf.cachedInfo;
        }

        buf.cachedBusy = true;
        buf.cachedInfo = { busy: true, sym, res, pct: 5 };
        syncControlsUI(buf.name);
        setProgress(5, `1/3 Loading ${sym} ${res} cache…`);
        try {
            const loaded = await runner.loadCachedBarsForBacktest(sym, res, { lookbackDays: 'all' });
            if (!loaded || !Array.isArray(loaded.bars) || !loaded.bars.length) {
                buf.cachedRunKey = runKey;
                buf.cachedInfo = { barsCount: 0, error: (loaded && loaded.diag) || 'No cached bars' };
                setProgress(0);
                syncControlsUI(buf.name);
                return buf.cachedInfo;
            }
            setProgress(15, `2/3 Running script on ${loaded.bars.length.toLocaleString()} bars (0%)…`);
            const evalRes = typeof hp.runScriptOnBarsAsync === 'function'
                ? await hp.runScriptOnBarsAsync(buf.name, loaded.bars, {
                    symbol: sym,
                    code,
                    chunkSize: 12000,
                    onProgress: (pct) => {
                        const uiPct = 15 + Math.round(pct * 0.72);
                        buf.cachedInfo = { busy: true, sym, res, pct: uiPct };
                        setProgress(uiPct, `2/3 Running script (${pct}% · ${loaded.bars.length.toLocaleString()} bars)…`);
                    },
                })
                : hp.runScriptOnBars(buf.name, loaded.bars, { symbol: sym, code });
            if (!evalRes || !evalRes.ok || !evalRes.hasSignalsFn) {
                buf.cachedRunKey = runKey;
                buf.cachedInfo = { barsCount: loaded.bars.length, error: (evalRes && evalRes.error) || 'Script has no signals()' };
                setProgress(0);
                syncControlsUI(buf.name);
                return buf.cachedInfo;
            }
            setProgress(90, `3/3 Building chains (${evalRes.signals.length.toLocaleString()} signals)…`);
            await new Promise((r) => setTimeout(r, 0));
            const headNorm = [];
            const fresh = new Map();
            for (const raw of evalRes.signals) {
                const s = M.normalizeSignalEvent({ time: raw.time, open: raw.open, high: raw.high, low: raw.low, close: raw.close }, raw, { symbol: sym });
                if (s) { headNorm.push(s); fresh.set(M.signalDedupKey(s), s); }
            }
            // Single clean source of truth: NEVER interleave chart-emitted signals onto
            // headless All-Cached signals (different warmup / TV 23:05Z vs 00:00Z stamps
            // create duplicate chain IDs and swallow later sequential trades).
            // Chart signals are strictly compared inside Parity Audit.
            buf.headlessSignals = headNorm;
            buf.headlessActive = true;
            buf.signals = Array.from(fresh.values()).sort((a, b) => a.time - b.time);
            buf.seen = new Set(fresh.keys());
            buf.cachedRunKey = runKey;
            buf.cachedInfo = {
                barsCount: loaded.bars.length,
                startMs: loaded.rangeStartMs || evalRes.rangeStartMs || 0,
                endMs: loaded.rangeEndMs || evalRes.rangeEndMs || 0,
                sourceNote: loaded.aggTo ? `${loaded.aggTo}m from 1m` : String(loaded.sourceRes || res),
                resolution: normRes(res),
                broker: loaded.broker || '',
                isAllCached: true,
                error: '',
            };
            if (sym) _lastSymbol = sym;
            ensureStrategyTabVisible(buf.name);
            recalculate(buf.name);
            setProgress(100);
            return buf.cachedInfo;
        } catch (err) {
            buf.cachedInfo = { barsCount: 0, error: String((err && err.message) || err) };
            setProgress(0);
            syncControlsUI(buf.name);
            return buf.cachedInfo;
        } finally {
            buf.cachedBusy = false;
            setProgress(0);
            syncControlsUI(buf.name);
        }
    }

    function recordStudySignal(strategyName, bar, rawIntent, meta = {}) {
        const M = getMath();
        if (!M || !strategyName || !rawIntent) return false;
        const sig = M.normalizeSignalEvent(bar, rawIntent, meta);
        if (!sig) return false;
        const buf = getOrCreateBuffer(strategyName);
        if (!buf) return false;
        const target = resolveChartTarget();
        resetBufferForTarget(buf, sig.symbol || target.symbol, target.resolution);
        const dk = M.signalDedupKey(sig);
        if (!buf.chartSeen.has(dk)) {
            buf.chartSeen.add(dk);
            buf.chartSignals.push(sig);
            if (buf.chartSignals.length > 20000) buf.chartSignals.shift();
        }
        // Only ingest chart signals into the simulation stream while headless All-Cached hasn't taken over
        if (!buf.headlessActive) {
            if (!ingestSignalIntoBuffer(buf, sig)) return false;
        } else {
            // Re-run Parity Audit only (never contaminate headless signal stream)
            if (buf.timerId) clearTimeout(buf.timerId);
            buf.timerId = setTimeout(() => {
                buf.timerId = null;
                const pa = root.TVParityAudit;
                if (pa) {
                    buf.lastParity = pa.compareSignals(buf.chartSignals, buf.headlessSignals, { resolution: target.resolution });
                }
                syncControlsUI(buf.name);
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

    function purgeRemovedStrategies() {
        const eng = root.StrategyEngine;
        if (!eng || !eng.instances) return 0;
        const alive = new Set(Array.from(eng.instances.keys()).map(normKey));
        try {
            const ch = root.tvWidget?.activeChart?.();
            const studies = (ch && typeof ch.getAllStudies === 'function') ? (ch.getAllStudies() || []) : [];
            for (const st of studies) {
                if (st && st.name) alive.add(normKey(st.name));
            }
        } catch (_) {}
        const tp = getTempPaper();
        let purged = 0;
        for (const [k, buf] of Array.from(_signalBuffers.entries())) {
            if (alive.size === 0 || !alive.has(k)) {
                if (buf && buf.timerId) clearTimeout(buf.timerId);
                if (buf && buf.cachedTimerId) clearTimeout(buf.cachedTimerId);
                if (tp && buf && buf.name) tp.removeTempAccount(buf.name);
                _signalBuffers.delete(k);
                _accountModeByStrat.delete(k);
                _viewOptsByStrat.delete(k);
                purged++;
            }
        }
        if (purged > 0 && alive.size === 0) _lastActiveStrat = '';
        return purged;
    }

    function getMarkPrice() {
        try {
            const lq = root._liveQuotesBySymbol;
            if (lq && _lastSymbol && lq[_lastSymbol] && Number(lq[_lastSymbol].lp || lq[_lastSymbol].price) > 0) {
                return Number(lq[_lastSymbol].lp || lq[_lastSymbol].price);
            }
        } catch (_) {}
        return 0;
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
        if (!buf || !buf.signals.length) return null;
        const markPx = getMarkPrice();
        const barWindow = (buf.cachedInfo && buf.cachedInfo.startMs > 0)
            ? { startMs: buf.cachedInfo.startMs, endMs: buf.cachedInfo.endMs, barsCount: buf.cachedInfo.barsCount }
            : null;
        const res = M.simulateSignals(buf.name, buf.signals, {
            ...opts,
            initialCapital: 100000,
            fixedLots: 0.01,
            markPrice: markPx,
            barWindow,
        });
        // Mirror into the REAL ephemeral Temp Paper Account visible in the Paper tab
        const tp = getTempPaper();
        if (tp && res) {
            const { symbol } = resolveChartTarget();
            tp.syncSimResult(buf.name, res, {
                symbol: symbol || _lastSymbol || 'BTCUSD',
                currency: resolveDisplayCurrency(buf.name),
                initialBalance: 100000,
                markPrice: markPx,
            });
        }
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
                chainMode: getViewOpts(name).allowConcurrentChains ? 'concurrent' : 'sequential',
                autoPlot: false,
            });
            root.FyersAPI?.showToast?.(`"${name}" attached live to Paper account`, 'success', 3500);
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
        root.FyersAPI?.showToast?.(`Saved "${acc.name}" permanently & attached live`, 'success', 4500);
        return acc;
    }

    function openInPaper(strategyName) {
        const name = strategyName || getActiveStrategyName();
        const selId = getSelectedAccountId(name);
        if (selId === SANDBOX_ID) getTempPaper()?.openInPaperTab?.(name);
        else {
            const pt = getPaper();
            if (pt?.selectTabAccount) pt.selectTabAccount(selId, false);
            root.TVBrokerPanel?.openTab?.('paper');
            root.TVBrokerPanel?.renderOrPatch?.('paper', true);
        }
    }

    function openParityAudit(strategyName) {
        const name = strategyName || getActiveStrategyName();
        const buf = _signalBuffers.get(normKey(name));
        const pa = root.TVParityAudit;
        if (!pa || !buf) return;
        const { resolution } = resolveChartTarget();
        const res = (buf.cachedInfo && buf.cachedInfo.resolution) || resolution;
        pa.openParityModal(
            buf.name,
            buf.lastParity || pa.compareSignals(buf.chartSignals, buf.headlessSignals, { resolution: res }),
            buf.lastInsights || pa.computeStrategyInsights(root.StrategyEngine?.resultsByStrategy?.get(buf.name), buf.cachedInfo)
        );
    }

    function syncControlsUI(strategyName) {
        if (typeof document === 'undefined') return;
        patchStrategyTesterCurrency();
        patchStrategyTesterPagination();
        patchStrategyTesterPresence();
        const ui = getUI();
        if (ui) {
            ui.patchStrategyTabs?.(api);
            ui.syncUI?.(api, strategyName);
        }
    }

    function injectHeaderControls() {
        if (typeof document === 'undefined') return false;
        patchStrategyTesterCurrency();
        patchStrategyTesterPagination();
        patchStrategyTesterPresence();
        const ui = getUI();
        if (ui) {
            ui.patchStrategyTabs?.(api);
            return Boolean(ui.injectControls?.(api));
        }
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
                getViewOpts(name).allowConcurrentChains = modeBtn.getAttribute('data-mode') === 'concurrent';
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

    function init() {
        patchStrategyTesterCurrency();
        patchStrategyTesterPagination();
        patchStrategyTesterPresence();
        bindHeaderOverrides();
        injectHeaderControls();
        const tryScan = (idx) => {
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
        SANDBOX_ID,
        hasAttachedStrategy: () => _signalBuffers.size > 0 || Boolean(_lastActiveStrat),
        getActiveStrategyName,
        getBuffer: (name) => _signalBuffers.get(normKey(name || getActiveStrategyName())) || null,
        getViewOpts,
        openInPaper,
        openParityAudit,
        resolveDisplayCurrency,
        patchStrategyTesterCurrency,
        patchStrategyTesterPagination,
        scanAttachedChartStrategies,
        recordStudySignal,
        runAllCachedForStrategy,
        purgeRemovedStrategies,
        getSelectedAccountId,
        setAccountMode,
        saveSandboxAsPaperAccount,
        computeResults,
        recalculate,
        injectHeaderControls,
        syncControlsUI,
        init,
    };
    if (root) root.TVStrategyTesterBridge = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
