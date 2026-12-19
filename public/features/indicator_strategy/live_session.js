/**
 * Persistent Live / Replay Session, Offline Catch-Up & Chart Bar Picker
 * ---------------------------------------------------------------------
 * Zero `<head>` bytes; stores sessions in IndexedDB (`tv_strategy_live_sessions_v1`)
 * so `● PAPER LIVE` / `▶ PAPER REPLAY`, `startedAtMs`, `signalSource`, and chart
 * divider survive hard reloads, tab closes, and offline->online reconnects.
 */
(function (root) {
    'use strict';

    const DB_NAME = 'tv_strategy_live_sessions_v1';
    const STORE = 'sessions';
    const BANNER_ID = 'tv-live-pick-banner';
    const _sessions = new Map();
    const _markerIds = new Map();
    let _dbPromise = null;
    let _hydrated = false;
    let _pickerCleanup = null;
    let _onlineWired = false;
    const normKey = (name) => String(name || '').trim().toLowerCase();

    function openDb() {
        if (_dbPromise) return _dbPromise;
        _dbPromise = new Promise((resolve) => {
            if (typeof indexedDB === 'undefined') { resolve(null); return; }
            let done = false;
            const finish = (v) => { if (!done) { done = true; resolve(v); } };
            const t = setTimeout(() => finish(null), 1500);
            try {
                const req = indexedDB.open(DB_NAME, 1);
                req.onupgradeneeded = () => {
                    const db = req.result;
                    if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'key' });
                };
                req.onsuccess = () => { clearTimeout(t); finish(req.result || null); };
                req.onerror = req.onblocked = () => { clearTimeout(t); finish(null); };
            } catch (_) { clearTimeout(t); finish(null); }
        });
        return _dbPromise;
    }

    async function persistPut(rec) {
        const db = await openDb();
        if (!db || !rec) return false;
        return new Promise((resolve) => {
            try {
                const tx = db.transaction(STORE, 'readwrite');
                tx.objectStore(STORE).put(rec);
                tx.oncomplete = () => resolve(true);
                tx.onerror = tx.onabort = () => resolve(false);
            } catch (_) { resolve(false); }
        });
    }

    async function persistDelete(key) {
        const db = await openDb();
        if (!db) return false;
        return new Promise((resolve) => {
            try {
                const tx = db.transaction(STORE, 'readwrite');
                tx.objectStore(STORE).delete(key);
                tx.oncomplete = () => resolve(true);
                tx.onerror = tx.onabort = () => resolve(false);
            } catch (_) { resolve(false); }
        });
    }

    function formatStartLabel(ms) {
        if (!(Number(ms) > 0)) return '—';
        const d = new Date(Number(ms));
        const showYr = d.getFullYear() !== new Date().getFullYear();
        try {
            return new Intl.DateTimeFormat('en-US', {
                ...(showYr ? { year: 'numeric' } : {}),
                month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata',
            }).format(d) + ' IST';
        } catch (_) {
            return d.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
        }
    }

    function removeStartMarker(strategyName) {
        const key = normKey(strategyName);
        const shapeId = _markerIds.get(key);
        if (!shapeId) return false;
        _markerIds.delete(key);
        try {
            const ch = root.tvWidget?.activeChart?.();
            if (ch && typeof ch.removeEntity === 'function') { ch.removeEntity(shapeId); return true; }
        } catch (_) {}
        return false;
    }

    function drawStartMarker(strategyName, startedAtMs, mode = 'live') {
        const key = normKey(strategyName);
        if (!key || !(Number(startedAtMs) > 0)) return null;
        if (mode !== 'live' && mode !== 'replay') { removeStartMarker(strategyName); return null; }
        removeStartMarker(strategyName);
        const isReplay = mode === 'replay';
        const color = isReplay ? '#d97706' : '#089981';
        const label = `${isReplay ? 'REPLAY START' : 'LIVE START'} · ${formatStartLabel(startedAtMs)}`;
        try {
            const ch = root.tvWidget?.activeChart?.();
            if (!ch || typeof ch.createShape !== 'function') return null;
            const res = ch.createShape(
                { time: Math.floor(Number(startedAtMs) / 1000) },
                {
                    shape: 'vertical_line', lock: true, disableSelection: true, disableSave: true, disableUndo: true,
                    overrides: { linecolor: color, linestyle: 2, linewidth: 2, showLabel: true, text: label, textcolor: color, fontsize: 11, bold: true },
                }
            );
            const handle = (id) => { if (id) _markerIds.set(key, id); };
            if (res && typeof res.then === 'function') res.then(handle).catch(() => {});
            else handle(res);
            return res || null;
        } catch (_) { return null; }
    }

    function startSession(strategyName, mode = 'live', startedAtMs = Date.now(), opts = {}) {
        const key = normKey(strategyName);
        if (!key) return null;
        const rm = ['backtest', 'live', 'replay'].includes(String(mode || '').toLowerCase()) ? String(mode).toLowerCase() : 'backtest';
        if (rm === 'backtest') { clearSession(strategyName); return null; }
        const prev = _sessions.get(key) || {};
        const ts = Number(startedAtMs) > 0 ? Number(startedAtMs) : (prev.startedAtMs || Date.now());
        const sess = {
            key,
            strategyName: String(strategyName).trim(),
            mode: rm,
            startedAtMs: ts,
            showPreStart: opts.showPreStart !== undefined ? Boolean(opts.showPreStart) : Boolean(prev.showPreStart),
            signalSource: opts.signalSource || prev.signalSource || 'tv_chart',
            accountId: opts.accountId || prev.accountId || '',
            symbol: opts.symbol || prev.symbol || '',
            res: opts.res || prev.res || '',
            broker: opts.broker || prev.broker || '',
            server: opts.server || prev.server || '',
            initialCapital: Number(opts.initialCapital || prev.initialCapital || 100000),
            fixedLots: Number(opts.fixedLots || prev.fixedLots || 0.01),
            commissionPerLot: Number(opts.commissionPerLot ?? prev.commissionPerLot ?? 0),
            processedKeys: Array.isArray(opts.processedKeys) ? opts.processedKeys : (Array.isArray(prev.processedKeys) ? prev.processedKeys : []),
            lastCatchUpAt: Number(opts.lastCatchUpAt || prev.lastCatchUpAt || 0),
            updatedAt: Date.now(),
        };
        _sessions.set(key, sess);
        persistPut(sess);
        if (opts.drawMarker !== false) drawStartMarker(strategyName, ts, rm);
        return sess;
    }

    function getSession(strategyName) { return _sessions.get(normKey(strategyName)) || null; }
    function listSessions() { return Array.from(_sessions.values()); }

    function setShowPreStart(strategyName, show) {
        const s = _sessions.get(normKey(strategyName));
        if (!s) return null;
        s.showPreStart = Boolean(show);
        s.updatedAt = Date.now();
        persistPut(s);
        return s;
    }

    function clearSession(strategyName) {
        const key = normKey(strategyName);
        _sessions.delete(key);
        persistDelete(key);
        removeStartMarker(strategyName);
    }

    function filterChains(strategyName, openChains, closedChains) {
        const open = Array.isArray(openChains) ? openChains : [];
        const closed = Array.isArray(closedChains) ? closedChains : [];
        const sess = getSession(strategyName);
        if (!sess || sess.mode === 'backtest' || sess.showPreStart || !(sess.startedAtMs > 0)) {
            return { open, closed, hiddenCount: 0, session: sess };
        }
        const cut = sess.startedAtMs;
        const fOpen = open.filter((c) => Number(c?.startTime || c?.endTime || 0) >= cut);
        const fClosed = closed.filter((c) => Number(c?.startTime || c?.endTime || 0) >= cut);
        return { open: fOpen, closed: fClosed, hiddenCount: (open.length - fOpen.length) + (closed.length - fClosed.length), session: sess };
    }

    function filterSignals(strategyName, signals) {
        const list = Array.isArray(signals) ? signals : [];
        const sess = getSession(strategyName);
        if (!sess || sess.mode === 'backtest' || sess.showPreStart || !(sess.startedAtMs > 0)) return list;
        return list.filter((s) => Number(s?.time || 0) >= sess.startedAtMs);
    }

    function waitAndDrawStartMarker(strategyName, startedAtMs, mode, tries = 10) {
        if (drawStartMarker(strategyName, startedAtMs, mode)) return;
        if (tries <= 0 || typeof setTimeout === 'undefined') return;
        setTimeout(() => {
            const cur = getSession(strategyName);
            if (cur && cur.mode === mode && cur.startedAtMs === startedAtMs) {
                waitAndDrawStartMarker(strategyName, startedAtMs, mode, tries - 1);
            }
        }, 800);
    }

    /**
     * Gap-free offline / day-later catch-up:
     *   - For `paper_temp_*`: deterministically replays `[startedAtMs -> latest bar]` via `syncSimResult`
     *   - For Saved `paper_*`: idempotently replays ONLY unseen signals `>= startedAtMs` using `processedKeys`
     */
    function syncLiveCatchUp(strategyName, rawSignals = null) {
        const sess = getSession(strategyName);
        if (!sess || sess.mode === 'backtest') return null;
        const TM = root.TVStrategyTesterMath;
        const tp = root.TVTempPaper;
        const br = root.TVStrategyTesterBridge;
        const runner = root.TVIndicatorStrategyRunner;
        if (!TM || typeof TM.simulateSignals !== 'function') return null;
        const accId = sess.accountId || tp?.getTempAccountId?.(sess.strategyName) || '';
        const buf = br?.getBuffer?.(sess.strategyName);
        const pool = Array.isArray(rawSignals)
            ? rawSignals
            : (sess.signalSource === 'headless'
                ? ((buf?.headlessSignals?.length ? buf.headlessSignals : buf?.chartSignals) || [])
                : ((buf?.chartSignals?.length ? buf.chartSignals : buf?.headlessSignals) || []));
        const liveSigs = pool
            .filter((s) => s && Number(s.time || 0) >= sess.startedAtMs)
            .slice()
            .sort((a, b) => Number(a.time) - Number(b.time));
        const opts = br?.getViewOpts?.(sess.strategyName) || {};

        // Path A: Saved Paper account — append-only idempotent replay of unseen missed signals
        if (accId && String(accId).startsWith('paper_') && !String(accId).startsWith('paper_temp_')) {
            if (!runner || typeof runner.executeIntents !== 'function') return null;
            const cfg = root.TVIndicatorStrategyStore?.getConfigSync?.(accId);
            const M = root.TVIndicatorStrategyMath;
            if (!cfg || !M) return null;
            const seen = new Set(Array.isArray(sess.processedKeys) ? sess.processedKeys : []);
            let applied = 0;
            const rt = runner.syncRuntimeFromPaper ? runner.syncRuntimeFromPaper(accId, sess.symbol || buf?.targetSym || 'BTCUSD') : { state: {} };
            for (const s of liveSigs) {
                const k = `${Math.floor(Number(s.time))}|${String(s.action || '').toUpperCase()}|${s.tag || ''}`;
                if (seen.has(k)) continue;
                const intents = M.applyChainPolicy ? M.applyChainPolicy(cfg, s, rt.state) : [s];
                if (intents.length) {
                    runner.executeIntents(accId, cfg, sess.symbol || buf?.targetSym || 'BTCUSD', Number(s.price || s.close || 0), intents, Number(s.time), { indicatorName: sess.strategyName, resolution: sess.res || '' });
                    applied += intents.length;
                }
                seen.add(k);
            }
            if (applied > 0 || seen.size !== (sess.processedKeys?.length || 0)) {
                sess.processedKeys = Array.from(seen).slice(-2000);
                sess.lastCatchUpAt = Date.now();
                persistPut(sess);
            }
            return { signals: liveSigs.length, applied, savedPaper: true };
        }

        // Path B: Ephemeral Temp Paper — deterministic exact rebuild from [startedAtMs -> now]
        if (!tp) return null;
        const sim = TM.simulateSignals(sess.strategyName, liveSigs, {
            allowConcurrentChains: Boolean(opts.allowConcurrentChains),
            initialCapital: Math.max(10, Number(opts.initialCapital || sess.initialCapital || 100000)),
            fixedLots: Math.max(0.0001, Number(opts.fixedLots || sess.fixedLots || 0.01)),
            commissionPerLot: Math.max(0, Number(opts.commissionPerLot ?? sess.commissionPerLot ?? 0)),
            rangePreset: 'default',
            isLiveEnd: true,
        });
        const cur = br?.resolveDisplayCurrency?.(sess.strategyName) || 'USD';
        tp.syncSimResult(sess.strategyName, sim, {
            symbol: sess.symbol || buf?.targetSym || 'BTCUSD',
            currency: cur,
            initialBalance: Math.max(10, Number(opts.initialCapital || sess.initialCapital || 100000)),
        });
        sess.lastCatchUpAt = Date.now();
        persistPut(sess);
        return { signals: liveSigs.length, closed: sim?.closedChains?.length || 0, open: sim?.openChains?.length || 0 };
    }

    async function restoreSessionsIntoRuntime() {
        await hydrateSessions();
        const br = root.TVStrategyTesterBridge;
        const tp = root.TVTempPaper;
        const runner = root.TVIndicatorStrategyRunner;
        for (const sess of _sessions.values()) {
            if (!sess || sess.mode === 'backtest') continue;
            const opts = br?.getViewOpts?.(sess.strategyName);
            if (opts) {
                opts.runMode = sess.mode;
                opts.signalSource = sess.signalSource || 'tv_chart';
            }
            const buf = br?.getBuffer?.(sess.strategyName);
            if (buf && sess.symbol) { buf.targetSym = sess.symbol; buf.targetRes = sess.res || buf.targetRes; buf.locked = true; }
            if (sess.accountId && sess.accountId.startsWith('paper_temp_') && tp?.ensureTempAccount) {
                tp.ensureTempAccount(sess.strategyName, { currency: br?.resolveDisplayCurrency?.(sess.strategyName) || 'USD', initialBalance: sess.initialCapital || 100000 });
            }
            if (sess.accountId && root.TVIndicatorStrategyStore?.saveConfig) {
                await root.TVIndicatorStrategyStore.saveConfig(sess.accountId, {
                    indicatorName: sess.strategyName, enabled: true, runMode: sess.mode, strategyOnlyLock: true,
                    boundSymbol: sess.symbol ? String(sess.symbol).split(':').pop().toUpperCase() : '',
                    boundRes: sess.res || '', boundBroker: sess.broker || '', boundServer: sess.server || '',
                    fixedLots: sess.fixedLots || 0.01,
                });
            }
            if (sess.accountId && runner?.activatePaperModeForStrategy) runner.activatePaperModeForStrategy(sess.accountId);
            waitAndDrawStartMarker(sess.strategyName, sess.startedAtMs, sess.mode);
            syncLiveCatchUp(sess.strategyName);
            // Reopened later (e.g. next day): fetch latest cached bars & fill any missed orders/positions seamlessly
            if (br?.runAllCachedForStrategy && sess.symbol && (sess.signalSource === 'headless' || Date.now() - Number(sess.lastCatchUpAt || 0) > 60000)) {
                br.runAllCachedForStrategy(sess.strategyName, { symbol: sess.symbol, resolution: sess.res || 'D', force: true, compareOnly: sess.signalSource === 'tv_chart' })
                    .then(() => syncLiveCatchUp(sess.strategyName))
                    .catch(() => {});
            }
        }
        wireOnlineCatchUp();
        return _sessions.size;
    }

    async function hydrateSessions() {
        if (_hydrated) return _sessions.size;
        const db = await openDb();
        if (!db) { _hydrated = true; return 0; }
        await new Promise((resolve) => {
            try {
                const req = db.transaction(STORE, 'readonly').objectStore(STORE).getAll();
                req.onsuccess = () => {
                    for (const row of (Array.isArray(req.result) ? req.result : [])) {
                        if (row && row.key && row.mode !== 'backtest') _sessions.set(row.key, row);
                    }
                    _hydrated = true;
                    resolve();
                };
                req.onerror = () => { _hydrated = true; resolve(); };
            } catch (_) { _hydrated = true; resolve(); }
        });
        return _sessions.size;
    }

    function wireOnlineCatchUp() {
        if (_onlineWired || typeof window === 'undefined') return;
        _onlineWired = true;
        window.addEventListener('online', () => {
            for (const sess of _sessions.values()) {
                if (!sess || sess.mode === 'backtest') continue;
                syncLiveCatchUp(sess.strategyName);
                drawStartMarker(sess.strategyName, sess.startedAtMs, sess.mode);
            }
            root.TVPaperStrategyTabs?.injectSubTabs?.();
        });
    }

    function stopSelectBarOnChart() {
        if (_pickerCleanup) { try { _pickerCleanup(); } catch (_) {} _pickerCleanup = null; }
        if (typeof document !== 'undefined') document.getElementById(BANNER_ID)?.remove();
    }

    /** Replay-style interactive start-candle picker (scroll/pan freely, click any candle, Esc to cancel). */
    function startSelectBarOnChart(strategyName, mode = 'live', onPicked = null) {
        if (typeof document === 'undefined') return false;
        stopSelectBarOnChart();
        const ch = root.tvWidget?.activeChart?.();
        const iframe = document.querySelector('iframe[id^="tradingview_"], iframe[name^="tradingview_"], iframe');
        const iframeDoc = iframe?.contentDocument || null;
        if (!ch || !iframeDoc) {
            root.FyersAPI?.showToast?.('Chart is not ready yet for bar selection', 'warning', 2500);
            return false;
        }
        const isReplay = mode === 'replay';
        const color = isReplay ? '#d97706' : '#089981';
        const banner = document.createElement('div');
        banner.id = BANNER_ID;
        banner.style.cssText = `position:fixed;top:14px;left:50%;transform:translateX(-50%);z-index:100140;display:flex;align-items:center;gap:10px;padding:7px 14px;border-radius:999px;background:#0f172a;color:#fff;border:1.5px solid ${color};box-shadow:0 12px 32px rgba(0,0,0,.35);font:600 12px -apple-system,BlinkMacSystemFont,Roboto,sans-serif;`;
        banner.innerHTML = `<span style="width:8px;height:8px;border-radius:50%;background:${color};"></span><span id="tv-lp-txt">Click any candle to set ${isReplay ? 'REPLAY' : 'LIVE'} START · Scroll freely</span><button type="button" id="tv-lp-cancel" style="border:1px solid rgba(255,255,255,.3);background:transparent;color:#fff;border-radius:999px;padding:2px 9px;font-size:11px;cursor:pointer;">Esc</button>`;
        document.body.appendChild(banner);
        const txtEl = banner.querySelector('#tv-lp-txt');

        let hoverSec = 0;
        let downPos = null;
        let unsub = null;
        const onCross = (p) => {
            if (p && Number(p.time) > 0) {
                hoverSec = Number(p.time);
                if (txtEl) txtEl.textContent = `Click to set ${isReplay ? 'REPLAY' : 'LIVE'} START: ${formatStartLabel(hoverSec * 1000)}`;
            }
        };
        try {
            const sub = typeof ch.crossHairMoved === 'function' ? ch.crossHairMoved() : null;
            if (sub?.subscribe) { sub.subscribe(null, onCross); unsub = () => { try { sub.unsubscribe(null, onCross); } catch (_) {} }; }
        } catch (_) {}

        const onDown = (e) => { if (e.button === 0) downPos = { x: e.clientX, y: e.clientY }; };
        const onUp = (e) => {
            if (!downPos || e.button !== 0) return;
            const dist = Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y);
            downPos = null;
            if (dist > 6 || !(hoverSec > 0)) return; // ignore pan/drag!
            const pickedMs = hoverSec * 1000;
            stopSelectBarOnChart();
            startSession(strategyName, mode, pickedMs);
            syncLiveCatchUp(strategyName);
            root.FyersAPI?.showToast?.(`${isReplay ? 'Replay' : 'Live'} start set: ${formatStartLabel(pickedMs)}`, 'success', 2800);
            if (typeof onPicked === 'function') onPicked(pickedMs);
        };
        const onKey = (e) => { if (e.key === 'Escape') stopSelectBarOnChart(); };

        iframeDoc.addEventListener('pointerdown', onDown, true);
        iframeDoc.addEventListener('pointerup', onUp, true);
        window.addEventListener('keydown', onKey, true);
        iframeDoc.addEventListener('keydown', onKey, true);
        banner.querySelector('#tv-lp-cancel').onclick = stopSelectBarOnChart;

        _pickerCleanup = () => {
            if (unsub) unsub();
            iframeDoc.removeEventListener('pointerdown', onDown, true);
            iframeDoc.removeEventListener('pointerup', onUp, true);
            window.removeEventListener('keydown', onKey, true);
            iframeDoc.removeEventListener('keydown', onKey, true);
        };
        return true;
    }

    const api = {
        formatStartLabel, drawStartMarker, removeStartMarker,
        startSession, getSession, listSessions, setShowPreStart, clearSession,
        filterChains, filterSignals, syncLiveCatchUp,
        hydrateSessions, restoreSessionsIntoRuntime,
        startSelectBarOnChart, stopSelectBarOnChart,
    };
    if (root) root.TVLiveSession = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
