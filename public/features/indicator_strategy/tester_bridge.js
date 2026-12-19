/**
 * Strategy Tester <-> Paper Account & Ephemeral Temp Sandbox Bridge
 * -----------------------------------------------------------------
 * Zero edits to `strategy_tester_ui.js` (3,472 lines) or `<head>` scripts:
 * - Captures every `instance.signals()` emission (historical + live) from any
 *   custom strategy plotted on chart into a bounded in-memory buffer.
 * - Injects a compact account mode picker + `Save as Paper` button directly
 *   into `#st-header-top`:
 *     • `Temp Sandbox` (default): ephemeral in-memory account; zero IndexedDB
 *       clutter; auto-purged the instant the strategy is removed from chart.
 *     • Any existing Paper Account (e.g. `Paper Sim`): attaches live/replay
 *       execution and displays that account's `[STRAT:...]` P&L, Equity Curve,
 *       Trade Chains, and Trade List inside the existing Strategy Tester tabs.
 * - Intercepts Strategy Tester Range presets (`Max/1Y/6M/3M/1M/Custom/Apply`)
 *   and `Sequential / Overlapping` toggles so every header button works live.
 */
(function (root) {
    'use strict';

    const SANDBOX_ID = '__sandbox__';
    const _signalBuffers = new Map(); // normStratName -> { name, signals: [], seen: Set, timerId }
    const _accountModeByStrat = new Map(); // normStratName -> SANDBOX_ID | paperAccountId
    const _viewOptsByStrat = new Map(); // normStratName -> { allowConcurrentChains, rangePreset, startDate, endDate, isLiveEnd }
    let _uiWired = false;
    let _currencyPatched = false;
    let _lastActiveStrat = '';
    let _lastSymbol = '';

    function resolveDisplayCurrency(strategyName) {
        const name = strategyName || getActiveStrategyName();
        const selId = getSelectedAccountId(name);
        if (selId && selId !== SANDBOX_ID) {
            const pt = getPaper();
            const acc = pt && typeof pt.getAccountById === 'function' ? pt.getAccountById(selId) : null;
            if (acc && acc.currency) return String(acc.currency).toUpperCase() === 'INR' ? 'INR' : 'USD';
        }
        let sym = _lastSymbol;
        if (!sym) {
            try { sym = String(root.tvWidget?.activeChart?.()?.symbol?.() || ''); } catch (_) {}
        }
        const up = String(sym || '').toUpperCase();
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
            const cur = resolveDisplayCurrency();
            if (cur === 'INR') return origFmt(num, showPlus);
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

    function getMath() { return root.TVStrategyTesterMath; }
    function getPaper() { return root.PaperTrading; }
    function getStore() { return root.TVIndicatorStrategyStore; }
    function normKey(name) { return String(name || '').trim().toLowerCase(); }

    function getOrCreateBuffer(strategyName) {
        const key = normKey(strategyName);
        if (!key) return null;
        if (!_signalBuffers.has(key)) {
            _signalBuffers.set(key, { name: String(strategyName).trim(), signals: [], seen: new Set(), timerId: null });
        }
        return _signalBuffers.get(key);
    }

    function getViewOpts(strategyName) {
        const key = normKey(strategyName);
        if (!_viewOptsByStrat.has(key)) {
            _viewOptsByStrat.set(key, {
                allowConcurrentChains: false,
                rangePreset: 'default',
                startDate: '',
                endDate: '',
                isLiveEnd: true,
            });
        }
        return _viewOptsByStrat.get(key);
    }

    function getSelectedAccountId(strategyName) {
        const key = normKey(strategyName);
        return _accountModeByStrat.get(key) || SANDBOX_ID;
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

    function recordStudySignal(strategyName, bar, rawIntent, meta = {}) {
        const M = getMath();
        if (!M || !strategyName || !rawIntent) return false;
        const sig = M.normalizeSignalEvent(bar, rawIntent, meta);
        if (!sig) return false;
        const buf = getOrCreateBuffer(strategyName);
        if (!buf) return false;
        const dk = M.signalDedupKey(sig);
        if (buf.seen.has(dk)) return false;
        buf.seen.add(dk);
        buf.signals.push(sig);
        if (sig.symbol) _lastSymbol = sig.symbol;
        _lastActiveStrat = buf.name;

        const maxLen = M.MAX_SIGNALS_PER_STRAT || 10000;
        if (buf.signals.length > maxLen) {
            const drop = buf.signals.shift();
            if (drop) buf.seen.delete(M.signalDedupKey(drop));
        }
        // Debounce recalculation so 40k-bar boot computes ONCE instead of 500x
        if (buf.timerId) clearTimeout(buf.timerId);
        buf.timerId = setTimeout(() => {
            buf.timerId = null;
            recalculate(buf.name);
        }, 220);
        return true;
    }

    function purgeRemovedStrategies() {
        const eng = root.StrategyEngine;
        if (!eng || !eng.instances) return 0;
        const alive = new Set(Array.from(eng.instances.keys()).map(normKey));
        let purged = 0;
        for (const [k, buf] of Array.from(_signalBuffers.entries())) {
            if (alive.size === 0 || !alive.has(k)) {
                if (buf && buf.timerId) clearTimeout(buf.timerId);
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
        return M.simulateSignals(buf.name, buf.signals, {
            ...opts,
            initialCapital: 100000,
            fixedLots: 0.01,
            markPrice: getMarkPrice(),
        });
    }

    function recalculate(strategyName) {
        const name = strategyName || getActiveStrategyName();
        if (!name) return null;
        const res = computeResults(name);
        if (!res) return null;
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
                autoPlot: false, // already plotted on chart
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
            currency: 'USD',
            switchTab: false,
        });
        const acc = created && created.account;
        if (!acc || !acc.id) return null;
        await setAccountMode(name, acc.id);
        root.FyersAPI?.showToast?.(`Created "${acc.name}" & attached strategy live`, 'success', 4500);
        return acc;
    }

    function syncControlsUI(strategyName) {
        if (typeof document === 'undefined') return;
        const selEl = document.getElementById('st-paper-mode-select');
        const saveBtn = document.getElementById('st-paper-save-btn');
        const scopeEl = document.getElementById('st-data-scope-pill');
        if (!selEl) return;
        patchStrategyTesterCurrency();
        const name = strategyName || getActiveStrategyName();
        const curSel = getSelectedAccountId(name);
        const pt = getPaper();
        const accounts = (pt && typeof pt.getAccounts === 'function') ? (pt.getAccounts() || []) : [];
        const sig = `${curSel}|${accounts.map((a) => `${a.id}:${a.name}`).join(',')}`;
        if (selEl.getAttribute('data-sig') !== sig) {
            selEl.setAttribute('data-sig', sig);
            const esc = (v) => String(v || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
            selEl.innerHTML = `<option value="${SANDBOX_ID}" ${curSel === SANDBOX_ID ? 'selected' : ''}>\u{1F9EA} Temp Sandbox</option>` +
                accounts.map((a) => `<option value="${esc(a.id)}" ${curSel === String(a.id) ? 'selected' : ''}>Paper: ${esc(a.name)}</option>`).join('');
        }
        selEl.value = curSel;
        if (saveBtn) saveBtn.style.display = curSel === SANDBOX_ID ? 'inline-flex' : 'none';
        if (scopeEl) {
            if (curSel !== SANDBOX_ID) {
                scopeEl.textContent = 'Live Paper';
                scopeEl.title = 'Reads actual [STRAT:...] trades & P&L from the selected Paper Account (no duplicate simulation).';
            } else {
                const buf = _signalBuffers.get(normKey(name));
                const n = buf ? buf.signals.length : 0;
                const dSpan = (buf && buf.signals.length >= 2) ? Math.max(1, Math.round((buf.signals[buf.signals.length - 1].time - buf.signals[0].time) / 86400000)) : 0;
                scopeEl.textContent = dSpan ? `Chart: ${dSpan}d (${n} sig)` : (n ? `Chart (${n} sig)` : 'Chart bars');
                scopeEl.title = 'Temp Sandbox simulates ONLY signals emitted by bars loaded on the chart. Scroll left for more bars, or use Paper Account → Indicator Strategy → Run Instant Backtest (All Cached) for full cached history.';
            }
        }
    }

    function injectHeaderControls() {
        if (typeof document === 'undefined') return false;
        if (document.getElementById('st-paper-bridge-wrap')) { syncControlsUI(); return true; }
        const badge = document.getElementById('st-strategy-badge');
        if (!badge || !badge.parentNode) return false;

        const wrap = document.createElement('span');
        wrap.id = 'st-paper-bridge-wrap';
        wrap.style.cssText = 'display:inline-flex;align-items:center;gap:5px;margin-left:8px;';
        wrap.innerHTML = `
            <select id="st-paper-mode-select" title="Choose ephemeral Temp Sandbox (auto-deletes when strategy removed) or attach live to a Paper Trading account"
                style="height:22px;padding:0 6px;border-radius:5px;border:1px solid #cbd5e1;background:#f8fafc;color:#0f172a;font-size:11px;font-weight:600;cursor:pointer;max-width:165px;">
                <option value="${SANDBOX_ID}">\u{1F9EA} Temp Sandbox</option>
            </select>
            <button type="button" id="st-paper-save-btn" title="Save this strategy into a permanent Paper Trading account"
                style="height:22px;padding:0 7px;border-radius:5px;border:1px solid rgba(37,99,235,0.4);background:rgba(37,99,235,0.08);color:#2563eb;font-size:10.5px;font-weight:700;cursor:pointer;white-space:nowrap;">
                + Save Paper
            </button>
            <span id="st-data-scope-pill" title="Data scope used by Strategy Tester"
                style="height:22px;padding:0 7px;border-radius:5px;border:1px solid #e2e8f0;background:#f1f5f9;color:#475569;font-size:10.5px;font-weight:600;display:inline-flex;align-items:center;white-space:nowrap;cursor:help;">Chart bars</span>
        `;
        badge.parentNode.appendChild(wrap);

        const selEl = wrap.querySelector('#st-paper-mode-select');
        const saveBtn = wrap.querySelector('#st-paper-save-btn');
        selEl.addEventListener('change', (e) => { e.stopPropagation(); setAccountMode(getActiveStrategyName(), e.target.value); });
        selEl.addEventListener('click', (e) => e.stopPropagation());
        saveBtn.addEventListener('click', (e) => { e.stopPropagation(); saveSandboxAsPaperAccount(getActiveStrategyName()); });
        syncControlsUI();
        return true;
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
                const opts = getViewOpts(name);
                opts.allowConcurrentChains = modeBtn.getAttribute('data-mode') === 'concurrent';
                setTimeout(() => recalculate(name), 0);
                return;
            }
            const rangeBtn = target.closest('.st-range-btn');
            if (rangeBtn) {
                const name = getActiveStrategyName();
                const opts = getViewOpts(name);
                opts.rangePreset = rangeBtn.getAttribute('data-preset') || 'default';
                if (opts.rangePreset !== 'custom') setTimeout(() => recalculate(name), 0);
                return;
            }
            if (target.closest('#st-btn-apply-range')) {
                const name = getActiveStrategyName();
                const opts = getViewOpts(name);
                const sEl = document.getElementById('st-range-start-date');
                const eEl = document.getElementById('st-range-end-date');
                const lEl = document.getElementById('st-range-live-end');
                opts.startDate = sEl ? sEl.value : '';
                opts.endDate = eEl ? eEl.value : '';
                opts.isLiveEnd = lEl ? Boolean(lEl.checked) : true;
                setTimeout(() => recalculate(name), 0);
            }
        }, true);

        root.addEventListener('strategy_list_updated', () => {
            purgeRemovedStrategies();
            injectHeaderControls();
            syncControlsUI();
        });
        root.addEventListener('tv_paper_state_updated', () => {
            const name = getActiveStrategyName();
            syncControlsUI(name);
            if (name && getSelectedAccountId(name) !== SANDBOX_ID) recalculate(name);
        });
    }

    function init() {
        patchStrategyTesterCurrency();
        bindHeaderOverrides();
        injectHeaderControls();
        // Retry once if StrategyTesterUI mounts slightly after IndicatorStrategy
        if (typeof document !== 'undefined' && !document.getElementById('st-paper-bridge-wrap')) {
            setTimeout(() => { patchStrategyTesterCurrency(); injectHeaderControls(); }, 1200);
        }
    }

    const api = {
        SANDBOX_ID,
        resolveDisplayCurrency,
        patchStrategyTesterCurrency,
        recordStudySignal,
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
