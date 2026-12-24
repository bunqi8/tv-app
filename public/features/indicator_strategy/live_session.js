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
    const HISTORY_FRESH = 'fresh';
    const HISTORY_INCLUDE = 'include_history';
    const _sessions = new Map();
    const _policyByModeKey = new Map();
    const _catchUpTimers = new Map();
    const _markerIds = new Map();
    const _markerGen = new Map();
    let _dbPromise = null;
    let _hydrated = false;
    let _pickerCleanup = null;
    let _onlineWired = false;
    const normKey = (name) => String(name || '').trim().toLowerCase();
    const sessKey = (name, accountId = '') => (accountId && String(accountId).trim()) ? `${normKey(name)}::${String(accountId).trim()}` : normKey(name);
    function findSessionKey(strategyName, accountId = '') {
        const nk = normKey(strategyName);
        if (!nk) return '';
        const aid = String(accountId || '').trim();
        if (aid && _sessions.has(`${nk}::${aid}`)) return `${nk}::${aid}`;
        if (_sessions.has(nk) && (!aid || String(_sessions.get(nk)?.accountId || '') === aid)) return nk;
        const insp = String(root.TVBrokerPanel?.inspectedPaperAccountId || '').trim();
        if (!aid && insp && _sessions.has(`${nk}::${insp}`)) return `${nk}::${insp}`;
        if (!aid) for (const [k, s] of _sessions.entries()) if (s && normKey(s.strategyName) === nk) return k;
        return aid ? `${nk}::${aid}` : nk;
    }
    const normMode = (m) => { const s = String(m || '').trim().toLowerCase(); return (s === 'live' || s === 'replay' || s === 'backtest') ? s : 'backtest'; };
    const normPolicy = (p) => (p === HISTORY_INCLUDE || p === true) ? HISTORY_INCLUDE : HISTORY_FRESH;
    const isSavedManualPaper = (id) => { const s = String(id || '').trim(); return Boolean(s && s.startsWith('paper_') && !s.startsWith('paper_temp_')); };
    const modePolicyKey = (name, mode) => `${normMode(mode)}:${normKey(name)}`;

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
        _markerGen.set(key, (_markerGen.get(key) || 0) + 1);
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
        const myGen = _markerGen.get(key) || 0;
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
            const handle = (id) => {
                if (!id) return;
                if ((_markerGen.get(key) || 0) !== myGen) { try { ch.removeEntity?.(id); } catch (_) {} return; }
                _markerIds.set(key, id);
            };
            if (res && typeof res.then === 'function') res.then(handle).catch(() => {});
            else handle(res);
            return res || null;
        } catch (_) { return null; }
    }

    function getHistoryPolicy(strategyName, mode = '', accountId = '') {
        const key = findSessionKey(strategyName, accountId);
        if (!normKey(strategyName)) return HISTORY_FRESH;
        const sess = _sessions.get(key) || null;
        const rm = normMode(mode || sess?.mode || root.TVStrategyTesterBridge?.getRunMode?.(strategyName) || '');
        if (rm !== 'live' && rm !== 'replay') return HISTORY_FRESH;
        if (sess?.historyPolicyByMode && (sess.historyPolicyByMode[rm] === HISTORY_FRESH || sess.historyPolicyByMode[rm] === HISTORY_INCLUDE)) {
            return sess.historyPolicyByMode[rm];
        }
        if (sess && sess.mode === rm) {
            if (sess.historyPolicy === HISTORY_INCLUDE || sess.showPreStart) return HISTORY_INCLUDE;
            if (sess.historyPolicy === HISTORY_FRESH) return HISTORY_FRESH;
        }
        return _policyByModeKey.get(modePolicyKey(strategyName, rm)) || HISTORY_FRESH;
    }

    function startSession(strategyName, mode = 'live', startedAtMs = Date.now(), opts = {}) {
        const accId = opts.accountId !== undefined ? String(opts.accountId || '').trim() : '';
        const key = sessKey(strategyName, accId);
        if (!normKey(strategyName)) return null;
        const rm = normMode(mode);
        if (rm === 'backtest') { clearSession(strategyName, accId); return null; }
        const prev = _sessions.get(key) || _sessions.get(findSessionKey(strategyName, accId)) || {};
        const prevByMode = { live: HISTORY_FRESH, replay: HISTORY_FRESH, ...(prev.historyPolicyByMode || {}) };
        if (!prev.historyPolicyByMode && (prev.mode === 'live' || prev.mode === 'replay')) {
            prevByMode[prev.mode] = (prev.historyPolicy === HISTORY_INCLUDE || prev.showPreStart) ? HISTORY_INCLUDE : HISTORY_FRESH;
        }
        const rawPol = opts.historyPolicy !== undefined
            ? normPolicy(opts.historyPolicy)
            : (opts.showPreStart !== undefined ? (opts.showPreStart ? HISTORY_INCLUDE : HISTORY_FRESH) : (_policyByModeKey.get(modePolicyKey(strategyName, rm)) || prevByMode[rm] || HISTORY_FRESH));
        const effAccId = accId || String(prev.accountId || '');
        const allowSaved = opts.allowSavedHistImport !== undefined
            ? Boolean(opts.allowSavedHistImport)
            : (prev.mode === rm ? Boolean(prev.allowSavedHistImport) : false);
        const effPol = (rawPol === HISTORY_INCLUDE && isSavedManualPaper(effAccId) && !allowSaved) ? HISTORY_FRESH : rawPol;
        prevByMode[rm] = effPol;
        _policyByModeKey.set(modePolicyKey(strategyName, rm), effPol);
        const awaitingCut = Boolean(opts.awaitingReplayCut && rm === 'replay');
        const ts = Number(startedAtMs) > 0 ? Number(startedAtMs) : (awaitingCut ? 0 : (prev.mode === rm && prev.startedAtMs ? prev.startedAtMs : Date.now()));
        const sess = {
            key,
            strategyName: String(strategyName).trim(),
            mode: rm,
            startedAtMs: ts,
            awaitingReplayCut: awaitingCut,
            historyPolicy: effPol,
            historyPolicyByMode: prevByMode,
            allowSavedHistImport: allowSaved,
            showPreStart: effPol === HISTORY_INCLUDE,
            signalSource: 'tv_chart', // Live & Replay run strictly on plotted TV Chart signals (zero Headless work)
            accountId: effAccId,
            symbol: opts.symbol || prev.symbol || '',
            res: opts.res || prev.res || '',
            broker: opts.broker || prev.broker || '',
            server: opts.server || prev.server || '',
            initialCapital: Number(opts.initialCapital || prev.initialCapital || 100000),
            fixedLots: Number(opts.fixedLots || prev.fixedLots || 0.01),
            commissionPerLot: Number(opts.commissionPerLot ?? prev.commissionPerLot ?? 0),
            processedKeys: Array.isArray(opts.processedKeys) ? opts.processedKeys : (Array.isArray(prev.processedKeys) ? prev.processedKeys : []),
            lastProcessedTimeMs: Number(opts.lastProcessedTimeMs || prev.lastProcessedTimeMs || 0),
            keysAtLastMs: Array.isArray(opts.keysAtLastMs) ? opts.keysAtLastMs : (Array.isArray(prev.keysAtLastMs) ? prev.keysAtLastMs : []),
            lastCatchUpAt: Number(opts.lastCatchUpAt || prev.lastCatchUpAt || 0),
            updatedAt: Date.now(),
        };
        _sessions.set(key, sess);
        persistPut(sess);
        if (opts.drawMarker !== false && !awaitingCut && ts > 0) drawStartMarker(strategyName, ts, rm);
        return sess;
    }

    function getSession(strategyName, accountId = '') { return _sessions.get(findSessionKey(strategyName, accountId)) || null; }
    function listSessions() { return Array.from(_sessions.values()); }

    function setHistoryPolicy(strategyName, policy, opts = {}) {
        const key = findSessionKey(strategyName, opts.accountId || '');
        if (!normKey(strategyName)) return null;
        const nextPol = normPolicy(policy);
        const s = _sessions.get(key) || null;
        const rm = normMode(opts.mode || s?.mode || root.TVStrategyTesterBridge?.getRunMode?.(strategyName) || 'live');
        if (rm !== 'live' && rm !== 'replay') {
            _policyByModeKey.set(modePolicyKey(strategyName, rm), nextPol);
            return null;
        }
        if (!s) {
            _policyByModeKey.set(modePolicyKey(strategyName, rm), nextPol);
            return null;
        }
        const accId = opts.accountId || s.accountId || '';
        const allowSaved = opts.allowSavedHistImport !== undefined ? Boolean(opts.allowSavedHistImport) : Boolean(s.allowSavedHistImport);
        if (nextPol === HISTORY_INCLUDE && isSavedManualPaper(accId) && !allowSaved) {
            return null;
        }
        s.historyPolicyByMode = { live: HISTORY_FRESH, replay: HISTORY_FRESH, ...(s.historyPolicyByMode || {}), [rm]: nextPol };
        _policyByModeKey.set(modePolicyKey(strategyName, rm), nextPol);
        if (s.mode === rm) {
            s.historyPolicy = nextPol;
            s.showPreStart = nextPol === HISTORY_INCLUDE;
            if (nextPol === HISTORY_INCLUDE) {
                s.signalSource = 'tv_chart';
                if (isSavedManualPaper(accId) && allowSaved) s.allowSavedHistImport = true;
            }
        }
        s.updatedAt = Date.now();
        persistPut(s);
        if (s.mode === rm && opts.sync !== false) syncLiveCatchUp(strategyName);
        try { root.dispatchEvent?.(new CustomEvent('tv_live_session_changed', { detail: { strategyName: s.strategyName, mode: rm, historyPolicy: nextPol, showPreStart: nextPol === HISTORY_INCLUDE } })); } catch (_) {}
        return s;
    }

    async function confirmSavedPaperHistoryImport(accountId) {
        if (!isSavedManualPaper(accountId)) return true;
        const title = 'Include Pre-Start TV Trades in Saved Paper Account?';
        const body = 'Saved manual Paper accounts use an append-only history watermark.\nHistorical TV Chart trades imported before your start bar cannot be automatically removed if you later switch back to Warmup Only (you would need to wipe the ledger).\n\nTip: Use a Strategy Account for reversible Warmup Only ⇄ +Pre-Start toggling.';
        if (root.TVStrategyLifecycle?.confirmModal) {
            const ans = await root.TVStrategyLifecycle.confirmModal({
                title, body,
                buttons: [
                    { id: 'cancel', label: 'Keep Warmup Only' },
                    { id: 'import', label: 'Import Pre-Start (TV)', cls: 'dan' },
                ],
            });
            return ans === 'import';
        }
        if (typeof root.confirm === 'function') return Boolean(root.confirm(`${title}\n\n${body}`));
        return false;
    }

    async function requestHistoryPolicy(strategyName, nextPolicy, opts = {}) {
        const want = normPolicy(nextPolicy);
        const sess = getSession(strategyName);
        const rm = normMode(opts.mode || sess?.mode || 'live');
        const accId = opts.accountId || sess?.accountId || '';
        let allowSaved = Boolean(opts.allowSavedHistImport || sess?.allowSavedHistImport);
        if (want === HISTORY_INCLUDE && isSavedManualPaper(accId) && !allowSaved) {
            const ok = await confirmSavedPaperHistoryImport(accId);
            if (!ok) return { ok: false, cancelled: true, policy: getHistoryPolicy(strategyName, rm) };
            allowSaved = true;
        }
        const updated = setHistoryPolicy(strategyName, want, { ...opts, mode: rm, accountId: accId, allowSavedHistImport: allowSaved });
        return { ok: Boolean(updated), cancelled: false, session: updated, policy: getHistoryPolicy(strategyName, rm) };
    }

    function setShowPreStart(strategyName, show) {
        return setHistoryPolicy(strategyName, show ? HISTORY_INCLUDE : HISTORY_FRESH, { sync: true });
    }

    function scheduleCatchUp(strategyName, delayMs = 250, accountId = '') {
        const key = findSessionKey(strategyName, accountId);
        if (!normKey(strategyName)) return;
        const prev = _catchUpTimers.get(key);
        if (prev) clearTimeout(prev);
        const tid = setTimeout(() => {
            _catchUpTimers.delete(key);
            syncLiveCatchUp(strategyName);
        }, Math.max(20, Number(delayMs) || 250));
        _catchUpTimers.set(key, tid);
    }

    function clearSession(strategyName, accountId = '') {
        const key = findSessionKey(strategyName, accountId);
        const tid = _catchUpTimers.get(key);
        if (tid) { clearTimeout(tid); _catchUpTimers.delete(key); }
        _sessions.delete(key);
        persistDelete(key);
        removeStartMarker(strategyName);
    }

    function getReplayWindow(strategyName) {
        const sess = getSession(strategyName);
        const br = root.TVBarReplay;
        const cutSec = Number((br && typeof br.isActive === 'function' && br.isActive() && typeof br.getCutoffSec === 'function') ? br.getCutoffSec() : 0);
        const cutMs = cutSec > 0 ? cutSec * 1000 : 0;
        const isReplay = Boolean(sess && sess.mode === 'replay');
        return {
            session: sess,
            isReplay,
            awaitingCut: Boolean(isReplay && sess.awaitingReplayCut),
            startMs: (isReplay && sess.awaitingReplayCut) ? 0 : Number(sess?.startedAtMs || 0),
            cutMs,
        };
    }

    function shouldExecuteReplayBar(strategyName, barTimeMs) {
        const t = Number(barTimeMs || 0);
        if (!(t > 0)) return false;
        const rw = getReplayWindow(strategyName);
        if (!rw.isReplay) return true;
        if (rw.awaitingCut || !(rw.startMs > 0)) return false;
        if (t < rw.startMs) return false;
        if (rw.cutMs > 0 && t > rw.cutMs) return false;
        return true;
    }

    function filterChains(strategyName, openChains, closedChains) {
        const open = Array.isArray(openChains) ? openChains : [];
        const closed = Array.isArray(closedChains) ? closedChains : [];
        const sess = getSession(strategyName);
        if (!sess || sess.mode === 'backtest') {
            return { open, closed, hiddenCount: 0, session: sess };
        }
        if (sess.mode === 'replay' && sess.awaitingReplayCut) {
            return { open: [], closed: [], hiddenCount: open.length + closed.length, session: sess };
        }
        const includeHist = sess.historyPolicy === HISTORY_INCLUDE || Boolean(sess.showPreStart);
        const rw = getReplayWindow(strategyName);
        const maxMs = (rw.isReplay && rw.cutMs > 0) ? rw.cutMs : Infinity;
        if (includeHist && maxMs === Infinity) {
            return { open, closed, hiddenCount: 0, session: sess };
        }
        if (!includeHist && !(sess.startedAtMs > 0)) return { open, closed, hiddenCount: 0, session: sess };
        const minMs = includeHist ? 0 : sess.startedAtMs;
        const keep = (c) => { const t = Number(c?.startTime || c?.endTime || 0); return t >= minMs && t <= maxMs; };
        const fOpen = open.filter(keep);
        const fClosed = closed.filter(keep);
        return { open: fOpen, closed: fClosed, hiddenCount: (open.length - fOpen.length) + (closed.length - fClosed.length), session: sess };
    }

    function filterResultForDisplay(strategyName, simRes) {
        if (!simRes) return simRes;
        const sess = getSession(strategyName);
        if (!sess || sess.mode === 'backtest') return simRes;
        const includeHist = sess.historyPolicy === HISTORY_INCLUDE || Boolean(sess.showPreStart);
        const rw = getReplayWindow(strategyName);
        const maxMs = (rw.isReplay && rw.cutMs > 0) ? rw.cutMs : Infinity;
        if (includeHist && maxMs === Infinity && !sess.awaitingReplayCut) return simRes;
        const f = filterChains(strategyName, simRes.openChains, simRes.closedChains);
        const minMs = includeHist ? 0 : Number(sess.startedAtMs || 0);
        const trades = Array.isArray(simRes.executedTrades)
            ? simRes.executedTrades.filter((tr) => {
                const t = Number(tr?.time || 0);
                if (sess.mode === 'replay' && sess.awaitingReplayCut) return false;
                if (minMs > 0 && t < minMs) return false;
                if (t > maxMs) return false;
                return true;
            })
            : simRes.executedTrades;
        return { ...simRes, openChains: f.open, closedChains: f.closed, executedTrades: trades };
    }

    function filterSignals(strategyName, signals) {
        const list = Array.isArray(signals) ? signals : [];
        const sess = getSession(strategyName);
        if (!sess || sess.mode === 'backtest') return list;
        if (sess.mode === 'replay' && sess.awaitingReplayCut) return [];
        const includeHist = sess.historyPolicy === HISTORY_INCLUDE || Boolean(sess.showPreStart);
        const rw = getReplayWindow(strategyName);
        const maxMs = (rw.isReplay && rw.cutMs > 0) ? rw.cutMs : Infinity;
        const minMs = includeHist ? 0 : Number(sess.startedAtMs || 0);
        if (minMs <= 0 && maxMs === Infinity) return list;
        return list.filter((s) => { const t = Number(s?.time || 0); return t >= minMs && t <= maxMs; });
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

    function withAccountLock(accountId, fn) {
        const locks = (typeof navigator !== 'undefined' && navigator && navigator.locks && typeof navigator.locks.request === 'function')
            ? navigator.locks : null;
        if (!locks) return Promise.resolve().then(fn);
        return locks.request(`tv-strat-acc-${String(accountId || 'default')}`, { mode: 'exclusive' }, fn);
    }

    async function persistGet(key) {
        const db = await openDb();
        if (!db) return null;
        return new Promise((resolve) => {
            try {
                const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
                req.onsuccess = () => resolve(req.result || null);
                req.onerror = () => resolve(null);
            } catch (_) { resolve(null); }
        });
    }

    function applySavedPaperCatchUp(sess, liveSigs, runner, br) {
        const accId = sess.accountId;
        const cfg = root.TVIndicatorStrategyStore?.getConfigSync?.(accId);
        const M = root.TVIndicatorStrategyMath;
        if (!cfg || !M || !runner?.executeIntents) return { signals: liveSigs.length, applied: 0, savedPaper: true };
        const buf = br?.getBuffer?.(sess.strategyName);
        let wmMs = Number(sess.lastProcessedTimeMs || 0);
        const atWm = new Set(Array.isArray(sess.keysAtLastMs) ? sess.keysAtLastMs : []);
        const legacy = new Set(Array.isArray(sess.processedKeys) ? sess.processedKeys : []);
        let applied = 0;
        const rt = runner.syncRuntimeFromPaper ? runner.syncRuntimeFromPaper(accId, sess.symbol || buf?.targetSym || 'BTCUSD') : { state: {} };
        for (const s of liveSigs) {
            const t = Math.floor(Number(s.time || 0));
            const k = `${t}|${String(s.action || '').toUpperCase()}|${s.tag || ''}`;
            // O(1) monotonic watermark check: never rolls off even on 5s strategies running for years
            if (wmMs > 0 && t < wmMs) continue;
            if (t === wmMs && atWm.has(k)) continue;
            if (legacy.has(k)) continue;
            const intents = M.applyChainPolicy ? M.applyChainPolicy(cfg, s, rt.state) : [s];
            if (intents.length) {
                runner.executeIntents(accId, cfg, sess.symbol || buf?.targetSym || 'BTCUSD', Number(s.price || s.close || 0), intents, t, { indicatorName: sess.strategyName, resolution: sess.res || '' });
                applied += intents.length;
            }
            if (t > wmMs) { wmMs = t; atWm.clear(); }
            atWm.add(k);
        }
        sess.lastProcessedTimeMs = wmMs;
        sess.keysAtLastMs = Array.from(atWm).slice(-64);
        sess.lastCatchUpAt = Date.now();
        persistPut(sess);
        return { signals: liveSigs.length, applied, savedPaper: true };
    }

    /**
     * Gap-free offline / day-later catch-up (CLOSED bars ONLY — never records repainting forming bars):
     *   - For `paper_temp_*`: deterministically replays `[startedAtMs -> latest closed bar]`
     *   - For Saved `paper_*`: uses `navigator.locks` + monotonic `lastProcessedTimeMs` watermark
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
        const wantInclude = sess.historyPolicy === HISTORY_INCLUDE || Boolean(sess.showPreStart);
        const guardBlocked = Boolean(wantInclude && isSavedManualPaper(accId) && !sess.allowSavedHistImport);
        const includeHist = wantInclude && !guardBlocked;
        // Live & Replay run strictly on plotted TV Chart signals (zero Headless leakage or recomputation!)
        const pool = Array.isArray(rawSignals) ? rawSignals : (buf?.chartSignals || []);
        if (sess.mode === 'replay' && sess.awaitingReplayCut) {
            return { signals: 0, closed: 0, open: 0, awaitingReplayCut: true };
        }
        const rw = getReplayWindow(sess.strategyName);
        const maxMs = (rw.isReplay && rw.cutMs > 0) ? rw.cutMs : Infinity;
        const minMs = includeHist ? 0 : Number(sess.startedAtMs || 0);
        // Strictly ignore unclosed forming bars (+ future bars > replayCutMs), deduplicate chronologically
        const dedup = new Set();
        const dedupFn = typeof TM.signalDedupKey === 'function'
            ? (s) => TM.signalDedupKey(s)
            : (s) => `${Math.floor(Number(s?.time || 0))}|${String(s?.action || '').toUpperCase()}|${s?.tag || ''}`;
        const liveSigs = pool.filter((s) => {
            const t = Number(s?.time || 0);
            if (!s || !(s.closed !== false) || t < minMs || t > maxMs) return false;
            const dk = dedupFn(s);
            if (dedup.has(dk)) return false;
            dedup.add(dk);
            return true;
        }).sort((a, b) => Number(a.time) - Number(b.time));
        const opts = br?.getViewOpts?.(sess.strategyName) || {};

        // Path A: Saved Paper account — multi-tab locked idempotent replay with monotonic O(1) watermark
        if (isSavedManualPaper(accId)) {
            if (typeof navigator !== 'undefined' && navigator?.locks?.request) {
                withAccountLock(accId, async () => {
                    const fresh = await persistGet(sess.key);
                    if (fresh && Number(fresh.lastProcessedTimeMs || 0) >= Number(sess.lastProcessedTimeMs || 0)) {
                        sess.lastProcessedTimeMs = Number(fresh.lastProcessedTimeMs || 0);
                        sess.keysAtLastMs = Array.isArray(fresh.keysAtLastMs) ? fresh.keysAtLastMs : [];
                    }
                    applySavedPaperCatchUp(sess, liveSigs, runner, br);
                }).catch(() => {});
                return guardBlocked
                    ? { signals: liveSigs.length, lockedAsync: true, savedPaper: true, guardBlocked: true }
                    : { signals: liveSigs.length, lockedAsync: true, savedPaper: true };
            }
            const out = applySavedPaperCatchUp(sess, liveSigs, runner, br);
            return guardBlocked ? { ...out, guardBlocked: true } : out;
        }

        // Path B: Ephemeral / Unified Strategy Account — deterministic exact rebuild from [minMs -> maxMs]
        if (!tp) return null;
        const sim = TM.simulateSignals(sess.strategyName, liveSigs, {
            ...opts,
            symbol: sess.symbol || buf?.targetSym || '',
            allowConcurrentChains: Boolean(opts.allowConcurrentChains),
            initialCapital: Math.max(10, Number(opts.initialCapital || sess.initialCapital || 100000)),
            fixedLots: Math.max(0.0001, Number(opts.fixedLots || sess.fixedLots || 0.01)),
            commissionPerLot: Math.max(0, Number(opts.commissionPerLot ?? sess.commissionPerLot ?? 0)),
            rangePreset: 'default',
            isLiveEnd: true,
        });
        const cur = br?.resolveDisplayCurrency?.(sess.strategyName) || 'USD';
        tp.syncSimResult(sess.strategyName, sim, {
            accountId: accId.startsWith('paper_temp_') ? accId : undefined,
            runMode: sess.mode,
            signalSource: 'tv_chart',
            symbol: sess.symbol || buf?.targetSym || 'BTCUSD',
            currency: cur,
            initialBalance: Math.max(10, Number(opts.initialCapital || sess.initialCapital || 100000)),
        });
        if (liveSigs.length && accId.startsWith('paper_temp_') && root.TVStrategySnapshotManager?.saveRunSnapshot) {
            root.TVStrategySnapshotManager.saveRunSnapshot({
                accountId: accId, strategyName: sess.strategyName, signalSource: 'tv_chart', runMode: sess.mode,
                sym: sess.symbol || buf?.targetSym || '', res: sess.res || buf?.targetRes || '5', broker: sess.server || sess.broker || '',
                signals: liveSigs, simResult: sim, info: { startMs: liveSigs[0].time, endMs: liveSigs[liveSigs.length - 1].time, barsCount: liveSigs.length },
            }).catch(() => {});
        }
        if (root.StrategyEngine?.resultsByStrategy && sim) {
            root.StrategyEngine.resultsByStrategy.set(sess.strategyName, sim);
            try { root.dispatchEvent?.(new CustomEvent('strategy_performance_updated', { detail: sim })); } catch (_) {}
        }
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
                tp.ensureTempAccount(sess.strategyName, { accountId: sess.accountId, symbol: sess.symbol, res: sess.res, broker: sess.server || sess.broker, currency: br?.resolveDisplayCurrency?.(sess.strategyName) || 'USD', initialBalance: sess.initialCapital || 100000 });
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
            if (!sess.awaitingReplayCut && sess.startedAtMs > 0) waitAndDrawStartMarker(sess.strategyName, sess.startedAtMs, sess.mode);
            syncLiveCatchUp(sess.strategyName);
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
                        if (row && row.key && row.mode !== 'backtest') {
                            const rm = normMode(row.mode);
                            const pol = row.historyPolicy === HISTORY_INCLUDE ? HISTORY_INCLUDE : (row.historyPolicy === HISTORY_FRESH ? HISTORY_FRESH : (row.showPreStart ? HISTORY_INCLUDE : HISTORY_FRESH));
                            const byMode = { live: HISTORY_FRESH, replay: HISTORY_FRESH, ...(row.historyPolicyByMode || {}), [rm]: pol };
                            row.historyPolicy = pol;
                            row.historyPolicyByMode = byMode;
                            row.showPreStart = pol === HISTORY_INCLUDE;
                            _policyByModeKey.set(modePolicyKey(row.strategyName || row.key, 'live'), byMode.live);
                            _policyByModeKey.set(modePolicyKey(row.strategyName || row.key, 'replay'), byMode.replay);
                            _sessions.set(row.key, row);
                        }
                    }
                    _hydrated = true;
                    resolve();
                };
                req.onerror = () => { _hydrated = true; resolve(); };
            } catch (_) { _hydrated = true; resolve(); }
        });
        return _sessions.size;
    }

    function onReplayCutChanged(detail) {
        if (!detail || !detail.active || !(Number(detail.cutoffSec) > 0)) return 0;
        const cutMs = Number(detail.cutoffSec) * 1000;
        const isRewind = Boolean(detail.isRewind);
        let updated = 0;
        for (const sess of _sessions.values()) {
            if (!sess || sess.mode !== 'replay') continue;
            const shouldAnchor = Boolean(sess.awaitingReplayCut || isRewind || !(Number(sess.startedAtMs) > 0));
            if (shouldAnchor) {
                sess.startedAtMs = cutMs;
                sess.awaitingReplayCut = false;
                if (isRewind) {
                    sess.lastProcessedTimeMs = 0;
                    sess.keysAtLastMs = [];
                    sess.processedKeys = [];
                    const buf = root.TVStrategyTesterBridge?.getBuffer?.(sess.strategyName);
                    if (buf && Array.isArray(buf.chartSignals)) {
                        buf.chartSignals = buf.chartSignals.filter((s) => Number(s?.time || 0) <= cutMs);
                    }
                    const rt = sess.accountId ? root.TVIndicatorStrategyRunner?.getRuntime?.(sess.accountId) : null;
                    if (rt) rt.lastExecKey = '';
                }
                sess.updatedAt = Date.now();
                persistPut(sess);
                drawStartMarker(sess.strategyName, cutMs, 'replay');
                updated++;
            }
            syncLiveCatchUp(sess.strategyName);
        }
        if (updated > 0) {
            try { root.dispatchEvent?.(new CustomEvent('tv_live_session_changed', { detail: { mode: 'replay', cutMs, isRewind } })); } catch (_) {}
            root.TVPaperStrategyTabs?.injectSubTabs?.();
        }
        return updated;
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
        window.addEventListener('tv_bar_replay_cut_changed', (e) => {
            onReplayCutChanged(e?.detail);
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
        HISTORY_FRESH, HISTORY_INCLUDE, isSavedManualPaper,
        formatStartLabel, drawStartMarker, removeStartMarker,
        startSession, getSession, listSessions, getHistoryPolicy, setHistoryPolicy, requestHistoryPolicy, confirmSavedPaperHistoryImport, setShowPreStart, clearSession,
        getReplayWindow, shouldExecuteReplayBar, onReplayCutChanged,
        filterChains, filterResultForDisplay, filterSignals, syncLiveCatchUp, scheduleCatchUp,
        hydrateSessions, restoreSessionsIntoRuntime,
        startSelectBarOnChart, stopSelectBarOnChart,
    };
    if (root) root.TVLiveSession = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
