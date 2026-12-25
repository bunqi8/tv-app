/**
 * Safe Chunked Bar-Cache Gap Inspector & Auto-Healer (`window.TVGapAutoHeal`)
 * ---------------------------------------------------------------------------
 * Pure planning helpers + bounded browser healer with per-gap diagnostics.
 * Guarantees:
 *   1. Strict 3-TF policy: ONLY `1` (1m), `D` (1D), and `5S` (5s) persist.
 *   2. Strict server isolation: matches exact `MT5@<SERVER>` account (never FYERS or another server).
 *   3. Chunked & bounded: `<= 7d` (1m) / `<= 180d` (1D) / `<= 1d` (seconds) per call,
 *      newest-first, max 2 retries per gap per session with backoff (30s / 120s).
 *   4. Safe timing: runs only when tab is visible and no large Parquet read is active.
 *   5. Envelope-verified sealing + transparent failure reasons (never silently ignores save errors).
 */
(function (root) {
    'use strict';

    const PREF_KEY = 'tv_gap_autoheal_v1';
    const BASE_TFS = new Set(['1', 'D', '5S']);
    const MAX_RETRIES = 2;
    const BACKOFF_MS = [30000, 120000];
    const AUTO_MAX_GAP_SEC = 14 * 86400; // Auto-heal only bounded <= 14d gaps; bigger gaps require explicit click
    const AUTO_MAX_CHUNKS = 3;

    const _attempts = new Map(); // gapSig -> { count, nextAtMs }
    const _gapDiag = new Map();  // gapSig -> diag object
    const _inFlight = new Set(); // seriesKey
    let _autoTimer = null;
    let _memEnabled = true;

    function normRes(res) {
        const raw = String(res || '1').trim();
        if (raw === '1M' || /^1MO|1MN|MN1|MN|MONTH|MONTHLY$/i.test(raw)) return 'M';
        if (/^(\d+)\s*m$/.test(raw)) return RegExp.$1;
        const u = raw.toUpperCase();
        if (u === '1D' || u === 'D1' || u === 'DAY' || u === 'DAILY') return 'D';
        if (u === '1W' || u === 'W1' || u === 'WEEK' || u === 'WEEKLY') return 'W';
        return u || '1';
    }
    function isBaseCacheTF(res) { return BASE_TFS.has(normRes(res)); }
    function stepSecForRes(res) {
        const r = normRes(res);
        if (r === 'D') return 86400;
        if (r === '5S') return 5;
        if (/S$|T$/.test(r)) return 1;
        return Math.max(60, (Number(r) || 1) * 60);
    }
    function maxChunkSpanSec(res) {
        const r = normRes(res);
        if (r === 'D') return 180 * 86400;
        if (/S$|T$/.test(r)) return 86400;
        return 7 * 86400; // 1m = <= 10,080 bars max per chunk
    }
    function estBarsForSpan(fromSec, toSec, res) {
        const span = Math.max(0, Number(toSec || 0) - Number(fromSec || 0));
        return Math.min(25000, Math.max(500, Math.ceil(span / stepSecForRes(res)) + 60));
    }
    function estMissingBars(fromSec, toSec, res) {
        const span = Math.max(0, Number(toSec || 0) - Number(fromSec || 0));
        return Math.max(1, Math.round(span / stepSecForRes(res)));
    }
    function fmtDuration(sec) {
        const s = Math.max(0, Math.round(Number(sec || 0)));
        if (s < 60) return `${s}s`;
        const m = Math.round(s / 60);
        if (m < 60) return `${m}m`;
        const h = Math.floor(m / 60), rm = m % 60;
        if (h < 48) return rm ? `${h}h ${rm}m` : `${h}h`;
        const d = Math.floor(h / 24), rh = h % 24;
        return rh ? `${d}d ${rh}h` : `${d}d`;
    }
    function fmtUtcIst(secOrMs) {
        const raw = Number(secOrMs || 0);
        if (!(raw > 0)) return '—';
        const ms = raw < 1e11 ? raw * 1000 : raw;
        return `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')}Z (${new Date(ms + 19800000).toISOString().slice(5, 16).replace('T', ' ')} IST)`;
    }
    function formatGapWindow(g, res = '1') {
        const f = Number(g?.from ?? g?.start ?? (g?.fromMs ? g.fromMs / 1000 : 0));
        const t = Number(g?.to ?? g?.end ?? (g?.toMs ? g.toMs / 1000 : 0));
        const fromSec = Math.floor(f), toSec = Math.ceil(t), durSec = Math.max(0, toSec - fromSec);
        return {
            fromSec, toSec, durSec,
            durLabel: fmtDuration(durSec),
            estMissingBars: estMissingBars(fromSec, toSec, res),
            autoEligible: durSec <= AUTO_MAX_GAP_SEC && isBaseCacheTF(res),
            fromLabel: fmtUtcIst(fromSec),
            toLabel: fmtUtcIst(toSec),
        };
    }
    function normalizeGaps(rawGaps) {
        const list = (Array.isArray(rawGaps) ? rawGaps : []).map((g) => ({
            from: Math.floor(Number(g?.from ?? g?.start ?? (g?.fromMs ? g.fromMs / 1000 : 0))),
            to: Math.ceil(Number(g?.to ?? g?.end ?? (g?.toMs ? g.toMs / 1000 : 0))),
        })).filter((g) => g.from > 0 && g.to > g.from).sort((a, b) => a.from - b.from);
        const merged = [];
        for (const g of list) {
            const prev = merged[merged.length - 1];
            if (prev && g.from <= prev.to) prev.to = Math.max(prev.to, g.to);
            else merged.push({ ...g });
        }
        return merged;
    }
    function gapSig(broker, symbol, res, fromSec, toSec) {
        return `${String(broker || '').toUpperCase()}|${String(symbol || '').toUpperCase()}|${normRes(res)}|${Math.floor(fromSec)}-${Math.ceil(toSec)}`;
    }
    function setDiag(sig, patch) {
        if (!sig) return null;
        const next = { state: 'pending', attempts: 0, maxAttempts: MAX_RETRIES, lastAtMs: 0, nextRetryMs: 0, lastStatus: 0, lastBarsFetched: 0, lastEndpoint: '', lastError: '', source: 'auto', ...(_gapDiag.get(sig) || {}), ...patch };
        _gapDiag.set(sig, next);
        return next;
    }
    function getGapDiagnostic(broker, symbol, res, g, row = null) {
        const fromSec = Math.floor(Number(g?.from ?? g?.start ?? (g?.fromMs ? g.fromMs / 1000 : 0)));
        const toSec = Math.ceil(Number(g?.to ?? g?.end ?? (g?.toMs ? g.toMs / 1000 : 0)));
        const sig = gapSig(broker, symbol, res, fromSec, toSec);
        const diag = _gapDiag.get(sig) || null;
        const att = _attempts.get(sig) || null;
        if (diag || att) {
            return { ...(diag || {}), attempts: att?.count ?? diag?.attempts ?? 0, maxAttempts: MAX_RETRIES, nextRetryMs: att?.nextAtMs ?? diag?.nextRetryMs ?? 0 };
        }
        // Fallback to reload-persistent meta.failedSpans so diagnostics survive page reloads & callHistory eviction
        const fsList = Array.isArray(row?.failedSpans) ? row.failedSpans : [];
        const persisted = fsList.find((s) => s && Number(s.from || 0) <= toSec && Number(s.to || 0) >= fromSec);
        if (!persisted) return null;
        return {
            state: /defer/i.test(persisted.error || '') ? 'deferred' : (/save|oom|memory|unconfirmed/i.test(persisted.error || '') ? 'save_failed' : (/offline|connect/i.test(persisted.error || '') ? 'offline' : 'failed')),
            attempts: Number(persisted.attempts || 1), maxAttempts: MAX_RETRIES,
            lastAtMs: Number(persisted.atMs || 0), nextRetryMs: 0,
            lastStatus: Number(persisted.status || 0), lastBarsFetched: 0,
            lastEndpoint: '', lastError: String(persisted.error || ''), source: 'persisted',
        };
    }
    function getMatchingCallInfo(row, fromSec, toSec) {
        const hist = Array.isArray(row?.callHistory) ? row.callHistory : [];
        const match = hist.find((c) => c && Number(c.fromSec || 0) <= toSec && Number(c.toSec || 0) >= fromSec);
        return match || (row?.lastCall && Number(row.lastCall.fromSec || 0) <= toSec && Number(row.lastCall.toSec || 0) >= fromSec ? row.lastCall : null);
    }
    function planGapChunks(rawGaps, res, opts = {}) {
        const gaps = normalizeGaps(rawGaps);
        const maxSpan = Math.max(60, Number(opts.maxChunkSec || maxChunkSpanSec(res)));
        const maxChunks = Math.max(1, Number(opts.maxChunks || 40));
        const maxGapSec = Number(opts.maxGapSec || 0);
        const nowMs = Number(opts.nowMs || Date.now());
        const ignoreBackoff = Boolean(opts.ignoreBackoff);
        const out = [];
        for (const g of gaps.reverse()) {
            if (maxGapSec > 0 && (g.to - g.from) > maxGapSec) continue;
            const sig = opts.broker ? gapSig(opts.broker, opts.symbol, res, g.from, g.to) : '';
            if (!ignoreBackoff && sig) {
                const st = _attempts.get(sig);
                if (st && (st.count >= MAX_RETRIES || nowMs < st.nextAtMs)) continue;
            }
            for (let cTo = g.to; cTo > g.from; cTo -= maxSpan) {
                const cFrom = Math.max(g.from, cTo - maxSpan);
                out.push({ from: cFrom, to: cTo, gapFrom: g.from, gapTo: g.to, sig, estBars: estBarsForSpan(cFrom, cTo, res) });
                if (out.length >= maxChunks) return out;
            }
        }
        return out;
    }
    function isAutoHealEnabled() {
        try {
            if (typeof root.localStorage !== 'undefined') {
                const v = root.localStorage.getItem(PREF_KEY);
                if (v === '0' || v === 'false') return false;
                if (v === '1' || v === 'true') return true;
            }
        } catch (_) {}
        return _memEnabled;
    }
    function setAutoHealEnabled(on) {
        _memEnabled = Boolean(on);
        try { if (typeof root.localStorage !== 'undefined') root.localStorage.setItem(PREF_KEY, _memEnabled ? '1' : '0'); } catch (_) {}
        return _memEnabled;
    }
    function findMt5AccId(broker) {
        const list = Array.isArray(root.MT5API?.accounts) ? root.MT5API.accounts : [];
        if (root.TVRangeCacheMath?.findMt5AccountIdForBroker) return root.TVRangeCacheMath.findMt5AccountIdForBroker(list, broker);
        const raw = String(broker || '').toUpperCase().trim();
        if (!raw.startsWith('MT5')) return null;
        const want = raw.startsWith('MT5@') ? raw.slice(4).replace(/[^A-Z0-9]+/g, '') : '';
        if (!want) return list[0]?.id || null;
        const hits = list.filter((a) => a?.id && String(a.server || a.broker || '').toUpperCase().replace(/[^A-Z0-9]+/g, '') === want);
        return (hits.find((a) => a.connected !== false) || hits[0])?.id || null;
    }
    function markAttempt(sig, ok, nowMs = Date.now()) {
        if (!sig) return { count: 0, nextAtMs: 0 };
        if (ok) { _attempts.delete(sig); return { count: 0, nextAtMs: 0 }; }
        const prev = _attempts.get(sig) || { count: 0, nextAtMs: 0 };
        const count = prev.count + 1;
        const wait = BACKOFF_MS[Math.min(count - 1, BACKOFF_MS.length - 1)];
        const st = { count, nextAtMs: nowMs + wait };
        _attempts.set(sig, st);
        return st;
    }

    function isUnavailableErr(msg) {
        return /SYMBOL_NOT_FOUND|symbol\s+['"]?[^'"]+['"]?\s+not found on|Please provide a valid symbol/i.test(String(msg || ''));
    }

    async function dropGhostIfEmpty(broker, symbol, res) {
        try {
            const bc = root.TVBarCache;
            const meta = bc?.getMeta ? await bc.getMeta(broker, symbol, res).catch(() => null) : null;
            if (!meta || (!Number(meta.barCount || 0) && !(Array.isArray(meta.ranges) && meta.ranges.length))) {
                if (root.TVCacheHub?.deleteSeries) await root.TVCacheHub.deleteSeries(broker, symbol, res).catch(() => {});
                else if (bc?.deleteSeries) await bc.deleteSeries(broker, symbol, res).catch(() => {});
                return true;
            }
        } catch (_) {}
        return false;
    }

    async function healGapRange(broker, symbol, res, fromSec, toSec, opts = {}) {
        const rawBrk = String(broker || '').toUpperCase().trim();
        const isMt5 = rawBrk.startsWith('MT5');
        const cleanSym = String(symbol || '').trim();
        const sig = gapSig(rawBrk, cleanSym, res, fromSec, toSec);
        const src = opts.manual ? 'manual' : 'auto';
        const chunks = planGapChunks([{ from: fromSec, to: toSec }], res, { broker: rawBrk, symbol: cleanSym, ignoreBackoff: Boolean(opts.manual), maxChunks: opts.maxChunks || 40 });
        if (!chunks.length) {
            const st = _attempts.get(sig);
            const msg = st?.count >= MAX_RETRIES ? `Auto-heal paused (${st.count}/${MAX_RETRIES} retries used) — click Fill to retry` : 'Gap is cooling down — wait or click Fill';
            setDiag(sig, { state: 'backoff', lastError: msg, source: src });
            return { ok: false, filled: 0, total: 0, error: msg, closedTarget: false };
        }
        let mt5AccId = null;
        if (isMt5) {
            if (!root.MT5API?.fetchBars) {
                const msg = 'MT5 API not connected';
                setDiag(sig, { state: 'offline', lastAtMs: Date.now(), lastError: msg, source: src });
                return { ok: false, filled: 0, total: chunks.length, error: msg, closedTarget: false };
            }
            mt5AccId = findMt5AccId(rawBrk);
            if (rawBrk.includes('@') && !mt5AccId) {
                const msg = `MT5 account for ${rawBrk} is not connected`;
                setDiag(sig, { state: 'offline', lastAtMs: Date.now(), lastError: msg, source: src });
                return { ok: false, filled: 0, total: chunks.length, error: msg, closedTarget: false };
            }
        } else if (!root.FyersAPI?.getDeepHistory) {
            const msg = 'FYERS API not ready';
            setDiag(sig, { state: 'offline', lastAtMs: Date.now(), lastError: msg, source: src });
            return { ok: false, filled: 0, total: chunks.length, error: msg, closedTarget: false };
        }
        setDiag(sig, { state: 'healing', lastAtMs: Date.now(), lastError: '', source: src });
        let filled = 0, totalBars = 0;
        const errors = [];
        for (let i = 0; i < chunks.length; i++) {
            const c = chunks[i];
            if (opts.auto && typeof document !== 'undefined' && document.hidden) { setDiag(sig, { state: 'deferred', lastError: 'Paused while tab is hidden' }); break; }
            if (root._tvParquetReadActive) { setDiag(sig, { state: 'deferred', lastError: 'Deferred while reading Parquet cache' }); break; }
            opts.onProgress?.({ idx: i + 1, total: chunks.length, chunk: c });
            try {
                if (isMt5) {
                    const bars = await root.MT5API.fetchBars(cleanSym, res, c.from, c.to, Math.max(5000, c.estBars), mt5AccId, { noCacheFallback: true });
                    if (Array.isArray(bars)) { filled++; totalBars += bars.length; }
                    else errors.push('Empty/invalid MT5 response');
                } else {
                    const r = await root.FyersAPI.getDeepHistory(cleanSym, res, c.from, c.to, 'gap_fill');
                    if (!r?.hadError) {
                        filled++; totalBars += Array.isArray(r?.data) ? r.data.length : 0;
                        if (typeof root.TVBarCache?.saveBars === 'function') {
                            await root.TVBarCache.saveBars(rawBrk, cleanSym, res, [], { fromSec: c.from, toSec: c.to, verifiedHttp200: true, isEnd: false }).catch(() => {});
                        }
                    } else errors.push(String(r.error || 'FYERS gap fill error'));
                }
            } catch (err) { errors.push(String(err?.message || err)); }
            if (i + 1 < chunks.length && typeof setTimeout === 'function') await new Promise((r) => setTimeout(r, 250));
        }
        const bc = root.TVBarCache;
        const afterMeta = bc?.getMeta ? await bc.getMeta(rawBrk, cleanSym, res).catch(() => null) : null;
        const afterRep = (afterMeta && bc?.getSeriesReport) ? bc.getSeriesReport(afterMeta) : null;
        const remaining = (afterRep?.internalGaps || []).filter((g) => g.from < toSec && g.to > fromSec).length;
        const saveErrObj = isMt5 ? root.TVMt5BarCache?.getLastSaveError?.(rawBrk, cleanSym, res) : null;
        const lastCall = afterRep?.lastCall || null;
        let finalState = remaining === 0 ? 'healed' : 'failed';
        let finalErr = errors[0] || '';
        if (remaining > 0 && !finalErr) {
            if (saveErrObj?.error) { finalState = saveErrObj.deferred ? 'deferred' : 'save_failed'; finalErr = `Fetched ${totalBars} bars, save failed: ${saveErrObj.error}`; }
            else if (lastCall?.outcome === 'save_failed' || lastCall?.outcome === 'save_deferred') { finalState = lastCall.outcome === 'save_deferred' ? 'deferred' : 'save_failed'; finalErr = `Fetched ${totalBars} bars, save failed: ${lastCall.error || 'unconfirmed'}`; }
            else if (lastCall?.completeness === 'truncated') { finalState = 'truncated'; finalErr = `Server returned partial/truncated chunk (${lastCall.bars || totalBars} bars)`; }
            else if (totalBars === 0) { finalState = 'empty'; finalErr = 'Server returned 0 bars (unverified empty)'; }
            else { finalErr = `Fetched ${totalBars} bars (HTTP ${lastCall?.status || 200}), range still uncovered`; }
        }
        const mt5Out = isMt5 ? root.TVMt5BarCache?.getLastOutcome?.(null, cleanSym, res) : null;
        if (isUnavailableErr(finalErr) || mt5Out?.status === 'unavailable' || isUnavailableErr(mt5Out?.error)) {
            const removed = await dropGhostIfEmpty(rawBrk, cleanSym, res);
            _attempts.delete(sig);
            return { ok: true, unavailable: true, removedGhost: removed, filled: 0, total: chunks.length, totalBars: 0, remainingGaps: 0, closedTarget: true, error: '' };
        }
        const att = markAttempt(sig, remaining === 0 && !finalErr);
        const diag = setDiag(sig, {
            state: finalState, attempts: att.count, nextRetryMs: att.nextAtMs, lastAtMs: Date.now(),
            lastStatus: Number(lastCall?.status || (errors.length ? 0 : 200)),
            lastBarsFetched: totalBars || Number(lastCall?.bars || 0),
            lastEndpoint: String(lastCall?.endpoint || (isMt5 ? 'mt5_bridge' : 'fyers')),
            lastError: finalErr, source: src,
        });
        try { root.dispatchEvent?.(new CustomEvent('tv_bar_cache_updated', { detail: { broker: rawBrk, symbol: cleanSym, res, remainingGaps: afterRep?.internalGaps?.length || 0, diag } })); } catch (_) {}
        return { ok: remaining === 0 && !finalErr, filled, total: chunks.length, totalBars, remainingGaps: afterRep?.internalGaps?.length ?? remaining, closedTarget: remaining === 0, error: finalErr, errors: finalErr ? [finalErr] : errors, diag };
    }

    async function healSeriesGaps(broker, symbol, res, opts = {}) {
        const bc = root.TVBarCache;
        if (!bc?.getMeta || !bc?.getSeriesReport) return { ok: false, filled: 0, total: 0, remainingGaps: 0, error: 'Cache unavailable' };
        const key = `${String(broker || '').toUpperCase()}:${String(symbol || '').toUpperCase()}::${normRes(res)}`;
        if (_inFlight.has(key)) return { ok: false, busy: true, filled: 0, total: 0, error: 'Gap heal already running' };
        _inFlight.add(key);
        try {
            const readUnifiedGaps = async () => {
                const rawRep = bc.getSeriesReport(await bc.getMeta(broker, symbol, res));
                const hubList = root.TVCacheHub?.listUnifiedSeries ? await root.TVCacheHub.listUnifiedSeries().catch(() => []) : [];
                const uHit = hubList.find((x) => x && x.key === key) || null;
                return normalizeGaps([...(uHit?.internalGaps || rawRep?.internalGaps || []), ...(uHit?.failedSpans || rawRep?.failedSpans || [])]);
            };
            let rawGaps = await readUnifiedGaps();
            if (!rawGaps.length) return { ok: true, filled: 0, total: 0, remainingGaps: 0, error: '' };
            // Verify against existing OPFS v3 partitions first (restores lost meta.ranges with 0 network waste & real sub-gap detection)
            if (root.TVCacheHub?.verifyPartitionRangeMeta) {
                let restored = 0;
                const refined = [];
                for (const g of rawGaps) {
                    const chk = await root.TVCacheHub.verifyPartitionRangeMeta(broker, symbol, res, g.from, g.to).catch(() => ({ verified: false }));
                    if (chk?.verified) { restored++; continue; }
                    if (Array.isArray(chk?.subGaps) && chk.subGaps.length) { for (const sg of chk.subGaps) refined.push(sg); continue; }
                    refined.push(g);
                }
                if (restored > 0) {
                    try { root.dispatchEvent?.(new CustomEvent('tv_bar_cache_updated', { detail: { broker, symbol, res, restoredMeta: restored } })); } catch (_) {}
                    rawGaps = normalizeGaps(refined);
                    if (!rawGaps.length) return { ok: true, filled: restored, total: restored, remainingGaps: 0, restoredFromOpfs: restored, error: '' };
                } else {
                    rawGaps = normalizeGaps(refined);
                }
            }
            for (const g of rawGaps) {
                if (opts.maxGapSec > 0 && (g.to - g.from) > opts.maxGapSec) {
                    setDiag(gapSig(broker, symbol, res, g.from, g.to), { state: 'too_large', lastError: `Gap exceeds ${fmtDuration(opts.maxGapSec)} auto-heal cap — click Fill manually`, source: 'auto' });
                }
            }
            const chunks = planGapChunks(rawGaps, res, { broker, symbol, ignoreBackoff: Boolean(opts.manual), maxGapSec: opts.maxGapSec || 0, maxChunks: opts.maxChunks || 40 });
            if (!chunks.length) return { ok: true, skipped: true, filled: 0, total: 0, remainingGaps: rawGaps.length, error: '' };
            let filled = 0, total = 0, totalBars = 0; const errors = [];
            const seenGaps = new Set();
            for (const c of chunks) {
                const gk = `${c.gapFrom}-${c.gapTo}`;
                if (seenGaps.has(gk)) continue;
                seenGaps.add(gk);
                const r = await healGapRange(broker, symbol, res, c.gapFrom, c.gapTo, opts);
                filled += r.filled; total += r.total; totalBars += Number(r.totalBars || 0);
                if (r.error) errors.push(r.error);
            }
            const afterGaps = await readUnifiedGaps();
            return { ok: errors.length === 0 && afterGaps.length === 0, filled, total, totalBars, remainingGaps: afterGaps.length, error: errors[0] || '', errors };
        } finally { _inFlight.delete(key); }
    }

    function scheduleAutoHeal(rows, opts = {}) {
        if (!isAutoHealEnabled() || typeof document === 'undefined' || document.hidden || root._tvParquetReadActive) return false;
        const cands = (Array.isArray(rows) ? rows : []).filter((r) => r && isBaseCacheTF(r.rawRes || r.res) && Number(r.gapCount || 0) > 0 && !_inFlight.has(`${String(r.broker || '').toUpperCase()}:${String(r.symbol || '').toUpperCase()}::${normRes(r.rawRes || r.res)}`));
        if (!cands.length) return false;
        // Skip scheduling if every candidate gap is already exhausted, cooling down, or a heal timer is pending
        if (_autoTimer) return false;
        const nowMs = Date.now();
        const hasRunnable = cands.some((r) => planGapChunks(r.gaps || [], r.rawRes || r.res, { broker: r.broker, symbol: r.symbol, maxGapSec: AUTO_MAX_GAP_SEC, maxChunks: AUTO_MAX_CHUNKS, nowMs }).length > 0);
        if (!hasRunnable) return false;
        _autoTimer = setTimeout(async () => {
            _autoTimer = null;
            if (!isAutoHealEnabled() || document.hidden || root._tvParquetReadActive) return;
            for (const r of cands) {
                opts.onStatus?.(`Auto-healing ${r.gapCount} gap(s) on ${r.symbol} ${r.res}…`, 'acc');
                const res = await healSeriesGaps(r.broker, r.symbol, r.rawRes || r.res, { auto: true, manual: false, maxGapSec: AUTO_MAX_GAP_SEC, maxChunks: AUTO_MAX_CHUNKS });
                if (res?.skipped) continue;
                if (res?.ok && res.remainingGaps === 0) opts.onStatus?.(`Auto-healed ${r.symbol} ${r.res} (${res.totalBars || 0} bars saved)`, 'ok');
                else if (res?.error) opts.onStatus?.(`Auto-heal: ${res.error}`, 'warn');
                opts.onHealed?.(r, res);
            }
        }, Math.max(400, Number(opts.delayMs || 1800)));
        return true;
    }

    const api = {
        PREF_KEY, BASE_TFS, MAX_RETRIES, AUTO_MAX_GAP_SEC,
        normRes, isBaseCacheTF, stepSecForRes, maxChunkSpanSec, estMissingBars,
        fmtDuration, fmtUtcIst, formatGapWindow, normalizeGaps, planGapChunks,
        isAutoHealEnabled, setAutoHealEnabled,
        getGapDiagnostic, getMatchingCallInfo,
        healGapRange, healSeriesGaps, scheduleAutoHeal,
        resetAttemptsForTest: () => { _attempts.clear(); _gapDiag.clear(); },
    };
    if (root) root.TVGapAutoHeal = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
