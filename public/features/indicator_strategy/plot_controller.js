/**
 * Strategy Plot Controller (`window.TVStrategyPlotController`)
 * ------------------------------------------------------------
 * Ensures every strategy launched via `+ Test Strategy` stays strictly scoped
 * to its bound `(broker, server, symbol, resolution)` combo:
 *   - On matching chart: mounts study (with exact `studyId` + official
 *     `intervalsVisibilities` timeframe lock when supported).
 *   - On non-matching chart: removes the study entity so it never draws,
 *     recalculates, wastes CPU/RAM, or pollutes saved layouts (Paper account,
 *     Live/Replay session & Backtest auto-sync keep running unaffected).
 *   - Supports multiple independent strategy instances on different OR same
 *     tickers/timeframes (keyed strictly by `accountId`, never bare name).
 *   - Zero localStorage writes during chart sync/ticks (Tag 14 IPC safe).
 */
(function initStrategyPlotController(root) {
    'use strict';

    const LS_KEY = 'tv_strat_plot_registry_v1';
    const SS_KEY = 'tv_strat_plot_temp_v1';
    const _entries = new Map(); // accountId -> Entry
    let _lastSavedJson = '';
    let _inited = false;
    let _syncTimer = null;
    let _syncing = false;
    let _resyncQueued = false;
    let _lastChartUnsub = [];

    function normRes(r) {
        const u = String(r || '').trim().toUpperCase();
        if (u === '1D' || u === 'D1' || u === 'DAY' || u === 'DAILY') return 'D';
        if (u === '1W' || u === 'W1' || u === 'WEEK' || u === 'WEEKLY') return 'W';
        if (u === '1MO' || u === '1MN' || u === 'MN1' || u === 'MN' || u === 'MONTH' || u === 'MONTHLY') return 'M';
        return u;
    }

    function normBaseSym(s) {
        return String(s || '').trim().split(':').pop().toUpperCase();
    }

    function parseBrokerHint(raw) {
        const s = String(raw || '').trim();
        if (!s) return { broker: '', server: '' };
        const up = s.toUpperCase();
        if (up.startsWith('MT5@')) return { broker: 'mt5', server: s.slice(4).trim() };
        if (up.startsWith('FYERS')) return { broker: 'fyers', server: '' };
        return { broker: s.toLowerCase(), server: '' };
    }

    function isTempId(id) {
        return String(id || '').startsWith('paper_temp_');
    }

    function buildIntervalsVisibilities(res) {
        const r = normRes(res);
        const vis = {
            ticks: false, seconds: false, secondsFrom: 1, secondsTo: 59,
            minutes: false, minutesFrom: 1, minutesTo: 59,
            hours: false, hoursFrom: 1, hoursTo: 24,
            days: false, daysFrom: 1, daysTo: 366,
            weeks: false, months: false, ranges: false
        };
        if (r === 'D') { vis.days = true; vis.daysFrom = 1; vis.daysTo = 1; }
        else if (r === 'W') { vis.weeks = true; }
        else if (r === 'M') { vis.months = true; }
        else if (/^\d+S$/.test(r)) {
            const s = Math.max(1, Math.min(59, Number(r.slice(0, -1)) || 5));
            vis.seconds = true; vis.secondsFrom = s; vis.secondsTo = s;
        } else if (/^\d+$/.test(r)) {
            const m = Number(r);
            if (m >= 60 && m % 60 === 0) {
                const h = Math.max(1, Math.min(24, m / 60));
                vis.hours = true; vis.hoursFrom = h; vis.hoursTo = h;
            } else {
                const mm = Math.max(1, Math.min(59, m));
                vis.minutes = true; vis.minutesFrom = mm; vis.minutesTo = mm;
            }
        } else {
            return null;
        }
        return vis;
    }

    function matchesCombo(entry, chartCtx) {
        if (!entry || !chartCtx) return false;
        const eSym = normBaseSym(entry.baseSym || entry.symbol);
        const cSym = normBaseSym(chartCtx.baseSym || chartCtx.symbol);
        if (eSym && cSym && eSym !== cSym) return false;
        const eRes = normRes(entry.res);
        const cRes = normRes(chartCtx.res);
        if (eRes && cRes && eRes !== cRes) return false;
        const eB = String(entry.broker || '').trim().toLowerCase();
        const cB = String(chartCtx.broker || '').trim().toLowerCase();
        if (eB && cB && eB !== cB) return false;
        const isFyers = eB === 'fyers' || cB === 'fyers';
        const eSrv = String(entry.server || '').trim().replace(/^mt5@/i, '').toLowerCase();
        const cSrv = String(chartCtx.server || '').trim().replace(/^mt5@/i, '').toLowerCase();
        if (!isFyers && eSrv && cSrv && eSrv !== cSrv) return false;
        return Boolean(eSym && eRes);
    }

    function serializeSaved() {
        const out = {};
        for (const [id, e] of _entries.entries()) {
            if (isTempId(id) || !e) continue;
            out[id] = {
                accountId: id, strategyName: e.strategyName, symbol: e.symbol,
                baseSym: e.baseSym, broker: e.broker, server: e.server,
                res: e.res, plotEnabled: Boolean(e.plotEnabled), inputs: e.inputs || null
            };
        }
        return JSON.stringify(out);
    }

    function persist() {
        try {
            const json = serializeSaved();
            if (json !== _lastSavedJson && root.localStorage) {
                _lastSavedJson = json;
                root.localStorage.setItem(LS_KEY, json);
            }
        } catch (_) {}
        try {
            if (root.sessionStorage) {
                const tmp = {};
                for (const [id, e] of _entries.entries()) {
                    if (!isTempId(id) || !e) continue;
                    tmp[id] = {
                        accountId: id, strategyName: e.strategyName, symbol: e.symbol,
                        baseSym: e.baseSym, broker: e.broker, server: e.server,
                        res: e.res, plotEnabled: Boolean(e.plotEnabled), inputs: e.inputs || null
                    };
                }
                root.sessionStorage.setItem(SS_KEY, JSON.stringify(tmp));
            }
        } catch (_) {}
    }

    function hydrate() {
        const loadMap = (raw) => {
            try {
                const obj = raw ? JSON.parse(raw) : null;
                if (!obj || typeof obj !== 'object') return;
                for (const [id, e] of Object.entries(obj)) {
                    if (!id || !e || !e.strategyName) continue;
                    _entries.set(id, {
                        accountId: id,
                        strategyName: String(e.strategyName).trim(),
                        symbol: String(e.symbol || '').trim(),
                        baseSym: normBaseSym(e.baseSym || e.symbol),
                        broker: String(e.broker || '').trim().toLowerCase(),
                        server: String(e.server || '').trim(),
                        res: normRes(e.res),
                        plotEnabled: Boolean(e.plotEnabled),
                        inputs: e.inputs && typeof e.inputs === 'object' ? e.inputs : null,
                        studyId: ''
                    });
                }
            } catch (_) {}
        };
        try {
            const lsRaw = root.localStorage?.getItem(LS_KEY) || '';
            _lastSavedJson = lsRaw;
            loadMap(lsRaw);
        } catch (_) {}
        try { loadMap(root.sessionStorage?.getItem(SS_KEY) || ''); } catch (_) {}
    }

    function getActiveChart() {
        try { return root.tvWidget?.activeChart?.() || null; } catch (_) { return null; }
    }

    function readChartCtx(ch) {
        const chart = ch || getActiveChart();
        if (!chart) return null;
        let symbol = '', res = '';
        try { symbol = String(chart.symbol?.() || '').trim(); } catch (_) {}
        try { res = normRes(chart.resolution?.() || ''); } catch (_) {}
        const feed = (() => {
            try { return root.TVIndicatorStrategyRunner?.getCurrentFeedMeta?.(symbol) || {}; } catch (_) { return {}; }
        })();
        return {
            symbol,
            baseSym: normBaseSym(symbol),
            res,
            broker: String(feed.broker || '').trim().toLowerCase(),
            server: String(feed.server || '').trim()
        };
    }

    function applyIntervalVisibility(chart, studyId, res) {
        if (!chart || !studyId || typeof chart.getStudyById !== 'function') return false;
        const vis = buildIntervalsVisibilities(res);
        if (!vis) return false;
        try {
            const st = chart.getStudyById(studyId);
            if (st && typeof st.applyOverrides === 'function') {
                st.applyOverrides({ intervalsVisibilities: vis });
                return true;
            }
        } catch (_) {}
        return false;
    }

    function pruneDeadEntries() {
        const pt = root.PaperTrading;
        if (!pt || !Array.isArray(pt._meta?.accounts)) return false;
        const alive = new Set(pt._meta.accounts.map((a) => String(a?.id || '')));
        let changed = false;
        for (const id of Array.from(_entries.keys())) {
            if (!isTempId(id) && !alive.has(id)) {
                _entries.delete(id);
                changed = true;
            }
        }
        return changed;
    }

    function register(opts = {}) {
        const accountId = String(opts.accountId || '').trim();
        const strategyName = String(opts.strategyName || '').trim();
        if (!accountId || !strategyName) return null;
        const parsed = parseBrokerHint(opts.broker);
        const prev = _entries.get(accountId);
        const entry = {
            accountId,
            strategyName,
            symbol: String(opts.symbol || prev?.symbol || '').trim(),
            baseSym: normBaseSym(opts.symbol || prev?.baseSym || prev?.symbol),
            broker: String(parsed.broker || prev?.broker || '').trim().toLowerCase(),
            server: String(opts.server || parsed.server || prev?.server || '').trim(),
            res: normRes(opts.res || opts.resolution || prev?.res),
            plotEnabled: opts.plotEnabled != null ? Boolean(opts.plotEnabled) : Boolean(prev?.plotEnabled),
            inputs: opts.inputs !== undefined ? opts.inputs : (prev?.inputs || null),
            studyId: prev?.studyId || ''
        };
        if (prev && (prev.baseSym !== entry.baseSym || prev.res !== entry.res || prev.strategyName !== entry.strategyName)) {
            entry.studyId = '';
        }
        _entries.set(accountId, entry);
        persist();
        scheduleSync(60);
        return entry;
    }

    function setPlotEnabled(accountId, enabled) {
        const e = _entries.get(String(accountId || '').trim());
        if (!e) return false;
        e.plotEnabled = Boolean(enabled);
        persist();
        scheduleSync(20);
        return true;
    }

    function unregister(accountId, removeFromChart = true) {
        const key = String(accountId || '').trim();
        const e = _entries.get(key);
        if (!e) return false;
        _entries.delete(key);
        persist();
        if (removeFromChart && e.studyId) {
            const sharedStudy = Array.from(_entries.values()).some((o) => o && o.studyId === e.studyId);
            if (!sharedStudy) {
                try { getActiveChart()?.removeEntity?.(e.studyId); } catch (_) {}
            }
        }
        scheduleSync(40);
        return true;
    }

    function onExternalStudyRemoved(accountId) {
        const key = String(accountId || '').trim();
        const e = _entries.get(key);
        if (!e) return false;
        e.plotEnabled = false;
        e.studyId = '';
        persist();
        return true;
    }

    function getEntry(accountId) {
        return _entries.get(String(accountId || '').trim()) || null;
    }

    function listEntries() {
        return Array.from(_entries.values());
    }

    async function syncActiveChart() {
        if (_syncing) { _resyncQueued = true; return false; }
        const chart = getActiveChart();
        const ctx = readChartCtx(chart);
        if (!chart || !ctx || !ctx.baseSym || !ctx.res) return false;
        _syncing = true;
        try {
            if (pruneDeadEntries()) persist();
            const getStudies = () => {
                try { return typeof chart.getAllStudies === 'function' ? (chart.getAllStudies() || []) : []; }
                catch (_) { return []; }
            };
            let studies = getStudies();
            const liveIds = new Set(studies.map((s) => String(s?.id || '')));
            const keptStudyIds = new Set();
            const managedNames = new Set();

            for (const e of _entries.values()) {
                if (!e?.strategyName) continue;
                const nmLow = e.strategyName.toLowerCase();
                managedNames.add(nmLow);
                const match = Boolean(e.plotEnabled && matchesCombo(e, ctx));
                if (!match && e.studyId) {
                    if (liveIds.has(String(e.studyId)) && typeof chart.removeEntity === 'function') {
                        try { chart.removeEntity(e.studyId); liveIds.delete(String(e.studyId)); } catch (_) {}
                    }
                    e.studyId = '';
                }
            }

            // Re-sync existing/missing matching studies
            for (const e of _entries.values()) {
                if (!e?.plotEnabled || !matchesCombo(e, ctx)) continue;
                if (e.studyId && liveIds.has(String(e.studyId))) {
                    keptStudyIds.add(String(e.studyId));
                    continue;
                }
                const reuse = studies.find((s) => s && String(s.name || '').toLowerCase() === e.strategyName.toLowerCase() && !keptStudyIds.has(String(s.id)));
                if (reuse && reuse.id) {
                    e.studyId = String(reuse.id);
                    keptStudyIds.add(e.studyId);
                    applyIntervalVisibility(chart, e.studyId, e.res);
                    continue;
                }
                if (typeof chart.createStudy === 'function') {
                    try {
                        const effInputs = resolveStudyInputs(e.strategyName, e.inputs || null);
                        const id = await chart.createStudy(e.strategyName, false, false, effInputs || undefined);
                        if (id) {
                            e.studyId = String(id);
                            keptStudyIds.add(e.studyId);
                            liveIds.add(e.studyId);
                            applyIntervalVisibility(chart, e.studyId, e.res);
                        }
                    } catch (_) {}
                }
            }

            // Remove orphan or duplicate unowned copies of managed strategies (even on matching charts!)
            if (managedNames.size > 0 && typeof chart.removeEntity === 'function') {
                studies = getStudies();
                for (const s of studies) {
                    const id = String(s?.id || '');
                    const nm = String(s?.name || '').toLowerCase();
                    if (!id || keptStudyIds.has(id)) continue;
                    if (managedNames.has(nm)) {
                        try { chart.removeEntity(id); } catch (_) {}
                    }
                }
            }
            return true;
        } finally {
            _syncing = false;
            if (_resyncQueued) { _resyncQueued = false; scheduleSync(120); }
        }
    }

    const _toggleInFlight = new Set();

    function resolveStudyInputs(strategyName, entryInputs = null) {
        const name = String(strategyName || '').trim();
        const opts = root.TVStrategyTesterBridge?.getViewOpts?.(name) || null;
        const base = { ...(entryInputs && typeof entryInputs === 'object' ? entryInputs : {}), ...(opts?.inputs && typeof opts.inputs === 'object' ? opts.inputs : {}) };
        let eff = base;
        const cp = root.TVChainProtocol;
        if (cp) {
            const code = root.TVHeadlessPine?.findLocalScriptSource?.(name) || '';
            const defs = code ? (root.TVHeadlessPine?.parseScriptInputsMeta?.(code) || []) : [];
            if (defs.length) {
                if (cp.applyDefaultExternalPlotOff) eff = cp.applyDefaultExternalPlotOff(defs, eff);
                if (cp.mergePolicyIntoHeadlessInputs) eff = cp.mergePolicyIntoHeadlessInputs(defs, eff, opts || cp.loadGlobalPolicy?.() || null);
            }
        }
        return (eff && Object.keys(eff).length) ? eff : null;
    }

    function shouldKeepBuffer(strategyName, buf = null) {
        const want = String(strategyName || '').trim().toLowerCase();
        if (!want) return false;
        if (buf && (buf.standalone || buf.plotHidden)) return true;
        const tabRec = root.TVStratTabSession?.getTabStrategy?.();
        if (tabRec && String(tabRec.strategyName || '').trim().toLowerCase() === want) return true;
        for (const e of _entries.values()) {
            if (e && String(e.strategyName || '').trim().toLowerCase() === want) return true;
        }
        return false;
    }

    async function toggleStudyPlot(opts = {}) {
        const stratName = String(opts.strategyName || '').trim();
        const aid = String(opts.accountId || '').trim();
        const ch = opts.chart || getActiveChart();
        if (!stratName || !ch) return { ok: false, skipped: true, plotted: false };
        const lockKey = stratName.toLowerCase();
        if (_toggleInFlight.has(lockKey)) return { ok: false, skipped: true, plotted: false };
        _toggleInFlight.add(lockKey);
        if (_syncTimer) { clearTimeout(_syncTimer); _syncTimer = null; }
        try {
            const br = root.TVStrategyTesterBridge;
            const buf = opts.buf || br?.getBuffer?.(stratName) || null;
            const studies = typeof ch.getAllStudies === 'function' ? (ch.getAllStudies() || []) : [];
            const matching = studies.filter((s) => s && s.id && String(s.name || '').trim().toLowerCase() === lockKey);
            const entry = aid ? (_entries.get(aid) || null) : null;

            if (matching.length > 0) {
                if (buf) buf.plotHidden = true;
                if (entry) { entry.plotEnabled = false; entry.studyId = ''; persist(); }
                if (typeof ch.removeEntity === 'function') {
                    for (const s of matching) {
                        try { ch.removeEntity(s.id); } catch (_) {}
                    }
                }
                root.TVStratTabSession?.patchTabStrategy?.({ strategyName: stratName, plotEnabled: false });
                const otherPlotted = Array.from(_entries.values()).some((o) => o && o.plotEnabled && o.strategyName.toLowerCase() !== lockKey);
                if (!otherPlotted) { try { root.StrategyEngine?.clearTradeShapesOnChart?.(); } catch (_) {} }
                root.dispatchEvent?.(new CustomEvent('tv_strategy_chart_ctx_changed', { detail: { strategyName: stratName, plotEnabled: false, reason: 'plot_toggle' } }));
                return { ok: true, plotted: false, removedCount: matching.length };
            }

            if (buf) buf.plotHidden = false;
            root.TVStratTabSession?.patchTabStrategy?.({ strategyName: stratName, plotEnabled: true });
            if (entry) {
                entry.plotEnabled = true;
                persist();
                const ctx = readChartCtx(ch);
                if (!matchesCombo(entry, ctx)) await jumpToTarget(aid, { skipSchedule: true });
                await syncActiveChart();
                const live = (typeof ch.getAllStudies === 'function' ? (ch.getAllStudies() || []) : []).some((s) => s && String(s.name || '').trim().toLowerCase() === lockKey);
                root.dispatchEvent?.(new CustomEvent('tv_strategy_chart_ctx_changed', { detail: { strategyName: stratName, plotEnabled: live, reason: 'plot_toggle' } }));
                return { ok: true, plotted: live };
            }

            if (typeof ch.createStudy === 'function') {
                const effInputs = resolveStudyInputs(stratName, buf?.inputs || null);
                const id = await ch.createStudy(stratName, false, false, effInputs || undefined);
                if (id && buf?.targetRes) applyIntervalVisibility(ch, String(id), buf.targetRes);
                root.dispatchEvent?.(new CustomEvent('tv_strategy_chart_ctx_changed', { detail: { strategyName: stratName, plotEnabled: Boolean(id), reason: 'plot_toggle' } }));
                return { ok: true, plotted: Boolean(id), studyId: id ? String(id) : '' };
            }
            return { ok: false, plotted: false };
        } finally {
            _toggleInFlight.delete(lockKey);
        }
    }

    function scheduleSync(delayMs = 120) {
        if (_syncTimer) clearTimeout(_syncTimer);
        _syncTimer = setTimeout(async () => {
            _syncTimer = null;
            try { await syncActiveChart(); } catch (_) {}
            root.dispatchEvent?.(new CustomEvent('tv_strategy_chart_ctx_changed'));
        }, delayMs);
    }

    async function jumpToTarget(accountId, opts = {}) {
        const e = getEntry(accountId);
        const ch = getActiveChart();
        if (!e || !ch) return false;
        const curSym = normBaseSym(ch.symbol?.() || '');
        if (e.symbol && e.baseSym && curSym !== e.baseSym && typeof ch.setSymbol === 'function') {
            await new Promise((res) => { try { ch.setSymbol(e.symbol, () => res()); } catch (_) { res(); } setTimeout(res, 1500); });
        }
        if (e.res && normRes(ch.resolution?.() || '') !== normRes(e.res) && typeof ch.setResolution === 'function') {
            await new Promise((res) => { try { ch.setResolution(e.res, () => res()); } catch (_) { res(); } setTimeout(res, 1200); });
        }
        if (!opts.skipSchedule) scheduleSync(150);
        return true;
    }

    function bindChartSubs() {
        for (const fn of _lastChartUnsub) { try { fn(); } catch (_) {} }
        _lastChartUnsub = [];
        const ch = getActiveChart();
        if (!ch) return;
        const sub = (getter, label) => {
            try {
                const ev = ch[getter]?.();
                if (!ev || typeof ev.subscribe !== 'function') return;
                const cb = () => scheduleSync(140);
                ev.subscribe(null, cb);
                _lastChartUnsub.push(() => { try { ev.unsubscribe?.(null, cb); } catch (_) {} });
            } catch (_) { void label; }
        };
        sub('onSymbolChanged', 'sym');
        sub('onIntervalChanged', 'int');
    }

    function init() {
        if (_inited) { bindChartSubs(); scheduleSync(150); return; }
        _inited = true;
        hydrate();
        bindChartSubs();
        root.addEventListener('tv_active_broker_changed', () => scheduleSync(180));
        root.addEventListener('tv_paper_state_updated', () => { if (pruneDeadEntries()) persist(); });
        root.addEventListener('tv:chartReady', () => { bindChartSubs(); scheduleSync(200); });
        scheduleSync(250);
    }

    const api = {
        normRes, normBaseSym, parseBrokerHint, buildIntervalsVisibilities, matchesCombo,
        resolveStudyInputs, shouldKeepBuffer, toggleStudyPlot,
        register, setPlotEnabled, onExternalStudyRemoved, unregister, getEntry, listEntries,
        syncActiveChart, scheduleSync, jumpToTarget, hydrate, init
    };
    if (root) root.TVStrategyPlotController = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
