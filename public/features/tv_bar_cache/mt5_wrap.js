/**
 * Server-Scoped MT5 Bar Cache Wrapper & Envelope Guard
 * ---------------------------------------------------------------------------
 * Isolates cached MT5 OHLCV bars per broker server (e.g. MT5@DERIV-DEMO:XAUUSD::1
 * vs MT5@5ERSBOOTCAMP:XAUUSD::1), performs partial gap-fetching, and refuses to
 * mark coverage complete on truncated, syncing, errored, or unverified empty responses.
 */
(function (global) {
    'use strict';

    const MAX_META_ENTRIES = 64;
    const _lastMetaByKey = new Map();
    const _lastOutcomeByKey = new Map();
    const _backoffByKey = new Map();
    const _selfHealedDailyKeys = new Set();
    const _unavailableSymbols = new Set(); // `${brokerNs}::${cleanSym}` confirmed missing on server
    let _legacyPurgeStarted = false;

    function isSymbolNotFoundMeta(metaOrErr) {
        if (!metaOrErr) return false;
        if (typeof metaOrErr === 'string') return /SYMBOL_NOT_FOUND|symbol\s+['"]?[^'"]+['"]?\s+not found on/i.test(metaOrErr);
        return String(metaOrErr.errorCode || metaOrErr.error_code || '') === 'SYMBOL_NOT_FOUND'
            || /symbol\s+['"]?[^'"]+['"]?\s+not found on/i.test(String(metaOrErr.error || ''));
    }

    function markUnavailable(brokerNs, cleanSym) {
        const k = `${String(brokerNs || '').toUpperCase()}::${cleanSymToken(cleanSym)}`;
        _unavailableSymbols.add(k);
        if (_unavailableSymbols.size > 300) _unavailableSymbols.delete(_unavailableSymbols.values().next().value);
    }

    function isUnavailable(brokerNs, cleanSym) {
        return _unavailableSymbols.has(`${String(brokerNs || '').toUpperCase()}::${cleanSymToken(cleanSym)}`);
    }

    function hasCloseDailyDuplicates(bars) {
        if (!Array.isArray(bars) || bars.length < 2) return false;
        const minGapMs = 18 * 3600000;
        for (let i = 1; i < bars.length; i++) {
            const dt = Number(bars[i]?.time || 0) - Number(bars[i - 1]?.time || 0);
            if (dt >= 0 && dt < minGapMs) return true;
        }
        return false;
    }
    const BACKOFF_STEPS_MS = [2000, 5000, 12000, 25000];

    function sanitizeServerToken(raw) {
        return String(raw || '').toUpperCase().trim().replace(/[^A-Z0-9-]+/g, '_').replace(/^_+|_+$/g, '');
    }

    function cleanSymToken(symbol) {
        return String(symbol || 'EURUSD').split(':').pop().toUpperCase().trim();
    }

    function resolveMt5Account(mt5Api, accountId) {
        if (!mt5Api) return null;
        const list = Array.isArray(mt5Api.accounts) ? mt5Api.accounts : [];
        if (accountId != null && accountId !== '') {
            const found = list.find((a) => a && String(a.id) === String(accountId));
            if (found) return found;
        }
        return (typeof mt5Api.getActiveAccount === 'function') ? (mt5Api.getActiveAccount() || null) : null;
    }

    function getMt5BrokerNamespace(acc, accountId = null, serverOverride = '') {
        const srv = sanitizeServerToken(serverOverride || (acc && acc.server) || '');
        if (srv) return `MT5@${srv}`;
        const aid = sanitizeServerToken((acc && acc.id != null ? acc.id : '') || accountId || '');
        if (aid) return `MT5@ACC_${aid}`;
        return 'MT5';
    }

    function metaKey(brokerNs, cleanSym, res) {
        const bc = global.TVBarCache;
        const cRes = bc && typeof bc.canonResolution === 'function' ? bc.canonResolution(res) : String(res || '1').toUpperCase().trim();
        return `${brokerNs}::${cleanSym}::${cRes}`;
    }

    function recordEarliest(brokerNs, cleanSym, payload) {
        if (!payload || typeof payload !== 'object') return;
        const scopedKey = `${brokerNs}::${cleanSym}`;
        if (payload.earliest_time_ms) {
            if (!global._symbolEarliestTime) global._symbolEarliestTime = {};
            global._symbolEarliestTime[scopedKey] = payload.earliest_time_ms;
        }
        if (payload.earliest_date) {
            if (!global._symbolEarliestDate) global._symbolEarliestDate = {};
            global._symbolEarliestDate[scopedKey] = payload.earliest_date;
        }
    }

    function getEarliest(acc, symbol, accountId = null) {
        const cleanSym = cleanSymToken(symbol);
        const ns = getMt5BrokerNamespace(acc, accountId);
        const scopedKey = `${ns}::${cleanSym}`;
        const etMap = global._symbolEarliestTime || null;
        const edMap = global._symbolEarliestDate || null;
        return {
            earliestTimeMs: (etMap && (etMap[scopedKey] || (!acc?.server && etMap[cleanSym]))) || null,
            earliestDate: (edMap && (edMap[scopedKey] || (!acc?.server && edMap[cleanSym]))) || null,
            brokerNs: ns,
            scopedKey
        };
    }

    function recordMeta(acc, symbol, resolution, payload, transport = 'ws', accountId = null) {
        if (!payload || typeof payload !== 'object') return null;
        const cleanSym = cleanSymToken(symbol);
        const srv = payload.server || (acc && acc.server) || '';
        const ns = getMt5BrokerNamespace(acc, accountId, srv);
        recordEarliest(ns, cleanSym, payload);
        const hasEnvelope = typeof payload.status === 'string' && payload.status.length > 0;
        const entry = {
            brokerNs: ns,
            server: String(srv || ''),
            transport,
            hasEnvelope,
            status: hasEnvelope ? String(payload.status) : '',
            complete: hasEnvelope ? Boolean(payload.complete) : null,
            truncated: hasEnvelope ? Boolean(payload.truncated) : null,
            verifiedEmpty: hasEnvelope ? Boolean(payload.verified_empty) : false,
            error: String(payload.error || ''),
            errorCode: String(payload.error_code || ''),
            mt5ErrorCode: Number(payload.mt5_error_code || 0),
            sourceMethod: String(payload.source_method || (hasEnvelope ? 'unknown' : 'legacy')),
            brokerOffsetVerified: typeof payload.broker_offset_verified === 'boolean' ? payload.broker_offset_verified : true,
            atMs: Date.now()
        };
        const mk = metaKey(ns, cleanSym, resolution);
        _lastMetaByKey.delete(mk);
        if (_lastMetaByKey.size >= MAX_META_ENTRIES) {
            const oldest = _lastMetaByKey.keys().next().value;
            if (oldest) _lastMetaByKey.delete(oldest);
        }
        _lastMetaByKey.set(mk, entry);
        // Also index under account-derived ns if server override differed (so wrapper consumeMeta finds it)
        const accNs = getMt5BrokerNamespace(acc, accountId);
        if (accNs !== ns) _lastMetaByKey.set(metaKey(accNs, cleanSym, resolution), entry);
        return entry;
    }

    function setOutcome(brokerNs, cleanSym, resolution, status, error = '', retryAfterMs = 0) {
        const mk = metaKey(brokerNs, cleanSym, resolution);
        const now = Date.now();
        _lastOutcomeByKey.delete(mk);
        if (_lastOutcomeByKey.size >= MAX_META_ENTRIES) {
            const oldest = _lastOutcomeByKey.keys().next().value;
            if (oldest) _lastOutcomeByKey.delete(oldest);
        }
        _lastOutcomeByKey.set(mk, { status: String(status || ''), error: String(error || ''), retryAfterMs: Math.max(0, Number(retryAfterMs || 0)), atMs: now });
        if (status === 'error' || status === 'syncing') {
            const prev = _backoffByKey.get(mk) || { fails: 0, untilMs: 0 };
            const fails = prev.fails + 1;
            const delay = retryAfterMs > 0 ? retryAfterMs : BACKOFF_STEPS_MS[Math.min(fails - 1, BACKOFF_STEPS_MS.length - 1)];
            _backoffByKey.set(mk, { fails, untilMs: now + delay, status, error: String(error || '') });
        } else if (status === 'ok' || status === 'no_data') {
            _backoffByKey.delete(mk);
        }
    }

    function getLastOutcome(acc, symbol, resolution, accountId = null) {
        const cleanSym = cleanSymToken(symbol);
        const ns = getMt5BrokerNamespace(acc, accountId);
        const out = _lastOutcomeByKey.get(metaKey(ns, cleanSym, resolution)) || null;
        if (!out || (Date.now() - out.atMs) > 60000) return null;
        return out;
    }

    function getActiveBackoff(brokerNs, cleanSym, resolution) {
        const mk = metaKey(brokerNs, cleanSym, resolution);
        const bo = _backoffByKey.get(mk);
        if (!bo) return null;
        const remainMs = bo.untilMs - Date.now();
        if (remainMs <= 0) return null;
        return { ...bo, remainMs };
    }

    async function purgeLegacyUnscopedMt5Keys() {
        if (_legacyPurgeStarted) return 0;
        _legacyPurgeStarted = true;
        const bc = global.TVBarCache;
        if (!bc || typeof bc.listAllCaches !== 'function' || typeof bc.deleteSeries !== 'function') return 0;
        try {
            const items = await bc.listAllCaches();
            let removed = 0;
            for (const it of (items || [])) {
                // Auto-clean pre-fix un-scoped MT5:<SYM>::<RES> entries so mixed-server bars never linger
                if (it && String(it.broker || '').toUpperCase() === 'MT5' && String(it.key || '').startsWith('MT5:')) {
                    await bc.deleteSeries('MT5', it.symbol, it.res).catch(() => {});
                    removed++;
                }
            }
            if (removed > 0) console.info(`[TVMt5BarCache] Auto-cleaned ${removed} legacy un-scoped MT5 cache entries.`);
            return removed;
        } catch (_) {
            return 0;
        }
    }

    function consumeMeta(brokerNs, cleanSym, resolution, startedAtMs = 0) {
        const mk = metaKey(brokerNs, cleanSym, resolution);
        const entry = _lastMetaByKey.get(mk) || null;
        if (!entry) return null;
        if (startedAtMs > 0 && entry.atMs < startedAtMs) return null;
        _lastMetaByKey.delete(mk);
        return entry;
    }

    function mergeBarsSorted(listA, listB) {
        const map = new Map();
        if (Array.isArray(listA)) {
            for (const b of listA) if (b && Number.isFinite(Number(b.time))) map.set(Number(b.time), b);
        }
        if (Array.isArray(listB)) {
            for (const b of listB) if (b && Number.isFinite(Number(b.time))) map.set(Number(b.time), b);
        }
        return Array.from(map.values()).sort((a, b) => Number(a.time) - Number(b.time));
    }

    function isBaseCacheTF(res) {
        const raw = String(res || '1').trim();
        const c = (raw === '1M' || /^(1MO|1MN|MN1|MN|MONTH|MONTHLY)$/i.test(raw)) ? 'M'
            : (/^(\d+)\s*m$/.test(raw) ? RegExp.$1
            : (/^(1D|D1|DAY|DAILY)$/i.test(raw) ? 'D' : (/^(1W|W1|WEEK|WEEKLY)$/i.test(raw) ? 'W' : raw.toUpperCase())));
        return global.TVGapAutoHeal?.isBaseCacheTF ? global.TVGapAutoHeal.isBaseCacheTF(c) : (c === '1' || c === 'D' || c === '5S');
    }

    const _lastSaveErrByKey = new Map();
    function setSaveErr(brokerNs, cleanSym, resolution, info) {
        const mk = metaKey(brokerNs, cleanSym, resolution);
        if (!info) { _lastSaveErrByKey.delete(mk); return; }
        _lastSaveErrByKey.set(mk, { ...info, atMs: Date.now() });
    }
    function getLastSaveError(brokerNs, cleanSym, resolution) {
        return _lastSaveErrByKey.get(metaKey(brokerNs, cleanSym, resolution)) || null;
    }

    async function persistFetchOutcome(bc, brokerNs, cleanSym, resolution, reqFrom, reqTo, count, liveBars, meta) {
        if (!bc || typeof bc.saveBars !== 'function') return { confirmedDb: false, reason: 'Cache unavailable' };
        // Strict base-TF write gate: never persist derived intraday (2m-4H) or W/M series
        if (!isBaseCacheTF(resolution)) return { confirmedDb: false, skippedDerived: true };
        const bars = Array.isArray(liveBars) ? liveBars : [];
        const safeCount = Math.max(50, Number(count) || 500);
        const actualFrom = bars.length ? Math.floor(Number(bars[0].time) / 1000) : 0;
        const actualTo = bars.length ? Math.ceil(Number(bars[bars.length - 1].time) / 1000) : 0;
        const endpoint = meta ? `mt5_${meta.transport}_${meta.sourceMethod || 'bars'}` : 'mt5_bridge';

        // Authoritative backend envelope present
        if (meta && meta.hasEnvelope) {
            if (isSymbolNotFoundMeta(meta)) {
                markUnavailable(brokerNs, cleanSym);
                setOutcome(brokerNs, cleanSym, resolution, 'unavailable', meta.error || 'Symbol not available on server');
                // Remove empty 0-bar ghost cache entries instead of logging misleading gaps/failedSpans
                try {
                    const mNow = typeof bc.getMeta === 'function' ? await bc.getMeta(brokerNs, cleanSym, resolution).catch(() => null) : null;
                    if (mNow && !Number(mNow.barCount || 0) && !(Array.isArray(mNow.ranges) && mNow.ranges.length)) {
                        await bc.deleteSeries?.(brokerNs, cleanSym, resolution).catch(() => {});
                    }
                } catch (_) {}
                return { confirmedDb: false, unavailable: true, reason: meta.error || 'Symbol not found on server' };
            }
            if (meta.status === 'error' || meta.status === 'syncing') {
                setOutcome(brokerNs, cleanSym, resolution, meta.status, meta.error || meta.status);
                if (typeof bc.recordCallAttempt === 'function') {
                    bc.recordCallAttempt(brokerNs, cleanSym, resolution, {
                        ok: false, outcome: meta.status, status: meta.status === 'syncing' ? 202 : 500,
                        fromSec: reqFrom, toSec: reqTo, barsCount: bars.length,
                        endpoint, error: meta.error || meta.status, completeness: 'failed'
                    }).catch(() => {});
                }
                return { confirmedDb: false, reason: meta.error || meta.status };
            }
            if (meta.brokerOffsetVerified === false && bars.length > 0) {
                setOutcome(brokerNs, cleanSym, resolution, 'syncing', 'Broker timezone offset unverified — skipped cache write');
                if (typeof bc.recordCallAttempt === 'function') {
                    bc.recordCallAttempt(brokerNs, cleanSym, resolution, {
                        ok: false, outcome: 'offset_unverified', status: 200,
                        fromSec: reqFrom, toSec: reqTo, barsCount: bars.length,
                        endpoint, error: 'Broker UTC offset unverified', completeness: 'unverified'
                    }).catch(() => {});
                }
                return { confirmedDb: false, skippedOffsetUnverified: true, reason: 'Broker UTC offset unverified' };
            }
            if (bars.length === 0) {
                if (meta.status === 'no_data' && meta.verifiedEmpty === true) {
                    setOutcome(brokerNs, cleanSym, resolution, 'no_data', '');
                    const preMeta = typeof bc.getMeta === 'function' ? await bc.getMeta(brokerNs, cleanSym, resolution).catch(() => null) : null;
                    const preOverlapSec = typeof bc.calcSpanOverlapSec === 'function' ? bc.calcSpanOverlapSec(preMeta?.ranges || [], reqFrom, reqTo) : undefined;
                    const sv = await bc.saveBars(brokerNs, cleanSym, resolution, [], {
                        fromSec: reqFrom, toSec: reqTo, isEnd: false, verifiedHttp200: true
                    }).catch((e) => ({ confirmedDb: false, reason: String(e?.message || e) }));
                    const saveOk = !sv || sv.confirmedDb !== false;
                    const sErr = saveOk ? '' : String(sv.reason || 'Empty range save unconfirmed').slice(0, 180);
                    setSaveErr(brokerNs, cleanSym, resolution, saveOk ? null : { error: sErr, deferred: Boolean(sv.deferredByRead) });
                    if (typeof bc.recordCallAttempt === 'function') {
                        await bc.recordCallAttempt(brokerNs, cleanSym, resolution, {
                            ok: saveOk, outcome: saveOk ? 'no_data' : (sv.deferredByRead ? 'save_deferred' : 'save_failed'), status: 200,
                            fromSec: reqFrom, toSec: reqTo, barsCount: 0, endpoint, error: sErr, preOverlapSec,
                            completeness: saveOk ? 'verified_empty' : 'save_failed'
                        }).catch(() => {});
                    }
                    return sv;
                } else {
                    setOutcome(brokerNs, cleanSym, resolution, 'no_data', meta.error || 'Unverified empty response');
                    if (typeof bc.recordCallAttempt === 'function') {
                        bc.recordCallAttempt(brokerNs, cleanSym, resolution, {
                            ok: false, outcome: 'empty_unverified', status: 200,
                            fromSec: reqFrom, toSec: reqTo, barsCount: 0,
                            endpoint, error: meta.error || 'Unverified empty response', completeness: 'unverified'
                        }).catch(() => {});
                    }
                }
                return { confirmedDb: false, reason: meta.error || 'Unverified empty response' };
            }
            const isTrunc = Boolean(meta.truncated || meta.complete === false);
            setOutcome(brokerNs, cleanSym, resolution, 'ok', '');
            const covFrom = isTrunc ? actualFrom : reqFrom;
            const covTo = isTrunc ? actualTo : reqTo;
            // Snapshot overlap BEFORE saveBars so one final audit entry reflects BOTH true DB overlap AND real write outcome
            const preMeta = typeof bc.getMeta === 'function' ? await bc.getMeta(brokerNs, cleanSym, resolution).catch(() => null) : null;
            const preOverlapSec = typeof bc.calcSpanOverlapSec === 'function' ? bc.calcSpanOverlapSec(preMeta?.ranges || [], reqFrom, reqTo) : undefined;
            const sv = await bc.saveBars(brokerNs, cleanSym, resolution, bars, {
                fromSec: covFrom, toSec: covTo, isEnd: false,
                verifiedHttp200: Boolean(covTo > covFrom),
                maxBarsInChunk: isTrunc ? Math.max(1, bars.length + 1) : 50000
            }).catch((e) => ({ confirmedDb: false, reason: String(e?.message || e) }));
            const saveOk = !sv || sv.confirmedDb !== false;
            const sErr = saveOk ? '' : String(sv.reason || (sv.deferredByRead ? 'Deferred: cache read or chart busy' : (sv.refusedOom ? 'Parquet merge OOM / refused' : 'Cache write unconfirmed'))).slice(0, 180);
            setSaveErr(brokerNs, cleanSym, resolution, saveOk ? null : { error: sErr, deferred: Boolean(sv.deferredByRead), refusedOom: Boolean(sv.refusedOom), barsCount: bars.length, endpoint });
            if (typeof bc.recordCallAttempt === 'function') {
                await bc.recordCallAttempt(brokerNs, cleanSym, resolution, {
                    ok: saveOk && !isTrunc,
                    outcome: !saveOk ? (sv.deferredByRead ? 'save_deferred' : 'save_failed') : (isTrunc ? 'truncated' : 'ok'),
                    status: 200, fromSec: reqFrom, toSec: reqTo, gotFromSec: actualFrom, gotToSec: actualTo,
                    barsCount: bars.length, endpoint, error: sErr, preOverlapSec,
                    completeness: !saveOk ? 'save_failed' : (isTrunc ? 'truncated' : 'full')
                }).catch(() => {});
            }
            return sv;
        }

        // Legacy bridge fallback (no completeness envelope): never mark empty or possibly-capped results complete
        if (bars.length > 0) {
            const maybeCapped = bars.length >= safeCount;
            const covFrom = maybeCapped ? actualFrom : reqFrom;
            const covTo = maybeCapped ? actualTo : reqTo;
            const sv = await bc.saveBars(brokerNs, cleanSym, resolution, bars, {
                fromSec: covFrom, toSec: covTo, isEnd: false,
                verifiedHttp200: !maybeCapped && covTo > covFrom,
                maxBarsInChunk: safeCount
            }).catch((e) => ({ confirmedDb: false, reason: String(e?.message || e) }));
            if (sv && sv.confirmedDb === false) {
                setSaveErr(brokerNs, cleanSym, resolution, { error: String(sv.reason || 'Cache write unconfirmed').slice(0, 180), deferred: Boolean(sv.deferredByRead), barsCount: bars.length, endpoint });
            } else {
                setSaveErr(brokerNs, cleanSym, resolution, null);
            }
            return sv;
        }
        return { confirmedDb: false, reason: 'Empty response' };
    }

    function readMt5Hot(acc, symbol, res, fromSec, toSec, opts = {}) {
        const bc = global.TVBarCache;
        if (!bc || typeof bc.readCachedHot !== 'function') return null;
        const brokerNs = getMt5BrokerNamespace(acc, opts.accountId || null);
        return bc.readCachedHot(brokerNs, cleanSymToken(symbol), res, fromSec, toSec, opts);
    }

    const _cacheErrAt = new Map();
    function shouldLogCacheReadErr(key) {
        const now = Date.now(), prev = _cacheErrAt.get(key) || 0;
        if (now - prev < 15000) return false;
        if (_cacheErrAt.size >= MAX_META_ENTRIES) { const ok = _cacheErrAt.keys().next().value; if (ok) _cacheErrAt.delete(ok); }
        _cacheErrAt.set(key, now);
        return true;
    }

    function wrapMt5Api(mt5Api = global.MT5API) {
        const bc = global.TVBarCache;
        if (!mt5Api || !bc || typeof mt5Api.fetchBars !== 'function') return false;
        if (mt5Api._tvBarCacheWrapped && mt5Api._tvMt5ServerScoped) return true;
        if (!global.TVParquetRead && typeof global.TVLazyLoadFeature === 'function' && !global._tvPqReadLoading) {
            global._tvPqReadLoading = true;
            global.TVLazyLoadFeature('features/tv_bar_cache/parquet_read.js?v=20261223pr2', { immediate: true }).catch(() => {});
        }
        if (global.TVBarCacheTabSync && typeof global.TVBarCacheTabSync.onSeriesUpdated === 'function' && !bc._tvTabSyncBound) {
            bc._tvTabSyncBound = true;
            global.TVBarCacheTabSync.onSeriesUpdated((msg) => { if (msg && msg.key && typeof bc.evictHot === 'function') bc.evictHot(msg.key); });
        }
        if (!global.TVBarCacheTabSync && typeof global.TVLazyLoadFeature === 'function' && !global._tvTabSyncLoading) {
            global._tvTabSyncLoading = true;
            global.TVLazyLoadFeature('features/tv_bar_cache/tab_sync.js?v=20261220ts2', { immediate: true })
                .then(() => {
                    if (global.TVBarCacheTabSync && !bc._tvTabSyncBound) {
                        bc._tvTabSyncBound = true;
                        global.TVBarCacheTabSync.onSeriesUpdated((msg) => { if (msg && msg.key && typeof bc.evictHot === 'function') bc.evictHot(msg.key); });
                    }
                }).catch(() => {});
        }
        const origFetchBars = mt5Api._tvOrigFetchBars || mt5Api.fetchBars.bind(mt5Api);
        mt5Api._tvOrigFetchBars = origFetchBars;

        const READ_BARS_TIMEOUT_MS = 4500;
        const readBarsBounded = (brNs, sym, res, f, t) => Promise.race([
            bc.readBars(brNs, sym, res, f, t),
            new Promise((resolve) => setTimeout(() => resolve({ readFailed: true, readError: 'cache_read_timeout', covered: false, bars: [] }), READ_BARS_TIMEOUT_MS)),
        ]);

        const scheduleBgPersist = (fn, delayMs) => {
            if (typeof setTimeout !== 'function') { Promise.resolve().then(fn); return; }
            let tries = 0;
            const run = () => {
                if ((Number(global._tvGetBarsInFlight || 0) > 0 || global.__tvChartReady === false) && tries++ < 25) {
                    setTimeout(run, 1000);
                    return;
                }
                fn();
            };
            setTimeout(run, delayMs);
        };

        mt5Api.fetchBars = async function (symbol, resolution, from = null, to = null, count = 500, accountId = null, opts = {}) {
            const cleanSym = cleanSymToken(symbol);
            const acc = resolveMt5Account(mt5Api, accountId);
            const brokerNs = getMt5BrokerNamespace(acc, accountId);
            // Hard client-side guard: never send multi-day *T / *S raw tick bombs to MT5 workers!
            const resUp = String(resolution || '').toUpperCase().trim();
            if (from != null && to != null && /^\d*(T|S)$/.test(resUp)) {
                const maxSpan = resUp.endsWith('T') ? 3600 : 21600;
                if ((Number(to) - Number(from)) > maxSpan) {
                    if (resUp.endsWith('T')) resolution = '1';
                    else from = Number(to) - maxSpan;
                }
            }
            const skipCacheRead = Boolean(opts && (opts.liveGap || opts.bypassCacheRead));
            const isRanged = Boolean(from != null && to != null && Number(to) > Number(from) && !(opts && opts.fastBoot));
            let cached = null;

            if (isRanged && !skipCacheRead && typeof bc.readBars === 'function') {
                cached = await readBarsBounded(brokerNs, cleanSym, resolution, Number(from), Number(to));
                if (cached && cached.readFailed && typeof bc.recordCallAttempt === 'function' && shouldLogCacheReadErr(`${brokerNs}:${cleanSym}::${resolution}`)) {
                    bc.recordCallAttempt(brokerNs, cleanSym, resolution, {
                        ok: false, outcome: 'cache_read_failed', status: 0,
                        fromSec: Number(from), toSec: Number(to), barsCount: 0,
                        endpoint: 'idb_parquet', error: cached.readError || 'Parquet read failed', completeness: 'failed'
                    }).catch(() => {});
                }
                const isDailyRes = (bc.canonResolution ? bc.canonResolution(resolution) : String(resolution || '').toUpperCase()) === 'D';
                const healKey = `${brokerNs}:${cleanSym}::D`;
                if (isDailyRes && !cached?.readFailed && Array.isArray(cached?.bars) && cached.bars.length > 1 && !_selfHealedDailyKeys.has(healKey) && hasCloseDailyDuplicates(cached.bars) && !(opts && opts.skipPersist)) {
                    _selfHealedDailyKeys.add(healKey);
                    const prevM = typeof bc.getMeta === 'function' ? await bc.getMeta(brokerNs, cleanSym, 'D').catch(() => null) : null;
                    const firstCachedSec = Math.floor(Number(cached.bars[0].time || 0) / 1000);
                    const hFrom = Math.max(0, Math.min(prevM?.earliestMs ? Math.floor(prevM.earliestMs / 1000) : firstCachedSec, firstCachedSec || Number(from)) - 86400);
                    const hTo = Math.ceil(Date.now() / 1000) + 86400;
                    const hT0 = Date.now();
                    const cleanAll = await origFetchBars(symbol, 'D', hFrom, hTo, 10000, accountId, { ...opts, bypassCacheRead: true });
                    const hMeta = consumeMeta(brokerNs, cleanSym, 'D', hT0);
                    if (Array.isArray(cleanAll) && cleanAll.length > 0 && hMeta?.brokerOffsetVerified !== false && !hasCloseDailyDuplicates(cleanAll) && typeof bc.deleteSeries === 'function') {
                        await bc.deleteSeries(brokerNs, cleanSym, 'D').catch(() => {});
                        await global.TVPartitionStore?.deleteSeries?.(healKey).catch?.(() => {});
                        await persistFetchOutcome(bc, hMeta?.brokerNs || brokerNs, cleanSym, 'D', hFrom, hTo, 10000, cleanAll, hMeta);
                        const fMs = Number(from) * 1000, tMs = Number(to) * 1000;
                        return cleanAll.filter((b) => b && b.time >= fMs && b.time <= tMs);
                    }
                }
                if (cached && cached.covered && !cached.readFailed && cached.bars.length > 0) {
                    return cached.bars;
                }

                // Partial gap-fetching: include liveTailSec (2 bars) so recently-closed boundary bar always heals gaplessly
                const nowSecGap = Math.floor(Date.now() / 1000);
                const ivSec = typeof bc.getResolutionIntervalSec === 'function' ? bc.getResolutionIntervalSec(resolution) : 60;
                const liveTail = Number(to) >= nowSecGap - ivSec * 2 ? ivSec * 2 : 0;
                const gaps = (!cached?.readFailed && cached && Array.isArray(cached.ranges) && cached.ranges.length > 0 && typeof bc.findUncoveredGaps === 'function')
                    ? bc.findUncoveredGaps(cached.ranges, Number(from), Number(to), { nowSec: nowSecGap, liveTailSec: liveTail })
                    : [];
                if (gaps.length === 0 && cached && cached.covered && !cached.readFailed && cached.emptyVerified !== false) {
                    // Verified empty range (e.g. weekend / closed market)
                    return [];
                }
                if (gaps.length > 0 && gaps.length <= 4 && !(opts && opts.noGapSplit)) {
                    const tsSync = global.TVBarCacheTabSync;
                    const sKey = typeof bc.makeSeriesKey === 'function' ? bc.makeSeriesKey(brokerNs, cleanSym, resolution) : `${brokerNs}:${cleanSym}::${resolution}`;
                    let merged = cached && Array.isArray(cached.bars) ? cached.bars.slice() : [];
                    for (const g of gaps) {
                        const bo = getActiveBackoff(brokerNs, cleanSym, resolution);
                        if (bo && !(opts && opts.bypassBackoff)) {
                            setOutcome(brokerNs, cleanSym, resolution, bo.status, bo.error || 'Backoff active', bo.remainMs);
                            break;
                        }
                        if (tsSync && tsSync.hasPeerFetching && tsSync.hasPeerFetching(sKey, g.from, g.to)) {
                            await tsSync.waitIfOtherTabFetching(sKey, g.from, g.to, 6000);
                            const reRead = await readBarsBounded(brokerNs, cleanSym, resolution, g.from, g.to).catch(() => null);
                            if (reRead && reRead.covered) {
                                if (Array.isArray(reRead.bars) && reRead.bars.length) merged = mergeBarsSorted(merged, reRead.bars);
                                continue;
                            }
                        }
                        const t0 = Date.now();
                        tsSync?.claimFetch?.(sKey, g.from, g.to);
                        let gBars = [], gMeta = null;
                        try {
                            gBars = await origFetchBars(symbol, resolution, g.from, g.to, count, accountId, opts);
                            gMeta = consumeMeta(brokerNs, cleanSym, resolution, t0);
                            if (opts && opts.skipPersist) {
                                // Ephemeral preview/jump fetch — never create partial resolution entries in TVBarCache
                            } else if (cached && (cached.isLargeParquet || cached.readFailed)) {
                                const saveNs = gMeta?.brokerNs || brokerNs;
                                scheduleBgPersist(() => { persistFetchOutcome(bc, saveNs, cleanSym, resolution, g.from, g.to, count, gBars, gMeta).catch(() => {}); }, 800);
                            } else {
                                await persistFetchOutcome(bc, gMeta?.brokerNs || brokerNs, cleanSym, resolution, g.from, g.to, count, gBars, gMeta);
                            }
                        } finally {
                            tsSync?.releaseFetch?.(sKey, g.from, g.to, Boolean(gMeta ? (gMeta.status !== 'error' && gMeta.status !== 'syncing') : Array.isArray(gBars)));
                        }
                        if (Array.isArray(gBars) && gBars.length > 0) merged = mergeBarsSorted(merged, gBars);
                        if (gMeta && (gMeta.status === 'error' || gMeta.status === 'syncing')) break;
                    }
                    const fMs = Number(from) * 1000, tMs = Number(to) * 1000;
                    return merged.filter((b) => b && b.time >= fMs && b.time <= tMs);
                }
            }

            const boMain = getActiveBackoff(brokerNs, cleanSym, resolution);
            if (isUnavailable(brokerNs, cleanSym) && !(opts && opts.forceProbe)) return [];
            if (boMain && !(opts && opts.bypassBackoff)) {
                setOutcome(brokerNs, cleanSym, resolution, boMain.status, boMain.error || 'Backoff active', boMain.remainMs);
                if (!(opts && opts.noCacheFallback) && cached && Array.isArray(cached.bars) && cached.bars.length > 0) return cached.bars;
                return [];
            }

            const startedAt = Date.now();
            const liveBars = await origFetchBars(symbol, resolution, from, to, count, accountId, opts);
            const meta = consumeMeta(brokerNs, cleanSym, resolution, startedAt);
            const targetNs = (meta && meta.brokerNs) || brokerNs;
            const reqFrom = isRanged ? Number(from) : (liveBars && liveBars.length ? Math.floor(liveBars[0].time / 1000) : Math.floor(Date.now() / 1000));
            const reqTo = isRanged ? Number(to) : (liveBars && liveBars.length ? Math.ceil(liveBars[liveBars.length - 1].time / 1000) : reqFrom);

            // Never block chart render/scroll-back, live gap heals, or Parquet merge after a large/timed-out read
            const deferPersist = Boolean((opts && (opts.fastBoot || opts.liveGap || opts.deferPersist)) || (cached && (cached.isLargeParquet || cached.readFailed)));
            if (opts && opts.skipPersist) {
                if (meta && meta.hasEnvelope) setOutcome(targetNs, cleanSym, resolution, meta.status, meta.error || '');
            } else if (deferPersist) {
                if (meta && meta.hasEnvelope) setOutcome(targetNs, cleanSym, resolution, meta.status, meta.error || '');
                const delayMs = (opts && opts.fastBoot) ? 2500 : ((cached && (cached.isLargeParquet || cached.readFailed)) ? 800 : 250);
                scheduleBgPersist(() => { persistFetchOutcome(bc, targetNs, cleanSym, resolution, reqFrom, reqTo, count, liveBars, meta).catch(() => {}); }, delayMs);
            } else {
                await persistFetchOutcome(bc, targetNs, cleanSym, resolution, reqFrom, reqTo, count, liveBars, meta);
            }

            if (Array.isArray(liveBars) && liveBars.length > 0) return liveBars;

            // Offline / error fallback strictly scoped to this MT5 server namespace
            if (!(opts && opts.noCacheFallback) && !skipCacheRead && !(cached && cached.readFailed) && typeof bc.readBars === 'function') {
                const nowSec = Math.floor(Date.now() / 1000);
                const cFrom = from != null ? Number(from) : (nowSec - 90 * 86400);
                const cTo = to != null ? Number(to) : nowSec;
                const fallback = cached || await readBarsBounded(targetNs, cleanSym, resolution, cFrom, cTo);
                if (fallback && Array.isArray(fallback.bars) && fallback.bars.length > 0) return fallback.bars;
            }
            return Array.isArray(liveBars) ? liveBars : [];
        };

        mt5Api._tvBarCacheWrapped = true;
        mt5Api._tvMt5ServerScoped = true;
        return true;
    }

    function shouldSkipHttpTickPoll(api, ep, target, accId, nowMs = Date.now()) {
        const ws = api && api.wsSockets && ep ? api.wsSockets.get(ep.id) : null;
        if (!ws || ws.readyState !== 1) return false;
        const lastTickMs = Number((api && api._lastTickReceivedTime) || 0);
        const tickAgeMs = lastTickMs > 0 ? (nowMs - lastTickMs) : Infinity;
        // Nudge WS subscribe if ticks paused >= 4s (even when positions/pong keep ws._lastActivityTime fresh!)
        if (tickAgeMs >= 4000 && (!ep._lastWsNudge || (nowMs - ep._lastWsNudge) > 5000)) {
            ep._lastWsNudge = nowMs;
            try { ws.send(JSON.stringify({ action: 'subscribe', symbol: target.symbol, resolution: api.activeResolution || '1', token: api._authTok?.(ep), account_id: accId || null })); } catch (_) {}
        }
        // Only skip HTTP /api/tick fallback while actual TICKS are flowing (never mask a dead tick stream behind pong/positions frames!)
        return tickAgeMs < 8000;
    }

    const api = {
        sanitizeServerToken, cleanSymToken, resolveMt5Account,
        getMt5BrokerNamespace, recordMeta, consumeMeta, getEarliest,
        getLastOutcome, getLastSaveError, getActiveBackoff, purgeLegacyUnscopedMt5Keys,
        isSymbolNotFoundMeta, markUnavailable, isUnavailable,
        shouldSkipHttpTickPoll, hasCloseDailyDuplicates, persistFetchOutcome, readMt5Hot, wrapMt5Api
    };
    global.TVMt5BarCache = api;

    if (global.TVBarCache && global.MT5API) wrapMt5Api(global.MT5API);
    if (global.TVBarCache) {
        const schedPurge = () => { if (typeof setTimeout === 'function') setTimeout(() => { purgeLegacyUnscopedMt5Keys().catch(() => {}); }, 5000); };
        if (typeof global.TVOnChartReady === 'function') global.TVOnChartReady(schedPurge);
        else schedPurge();
    }
})(typeof window !== 'undefined' ? window : globalThis);
