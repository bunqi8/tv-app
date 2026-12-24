/* Cross-Tab Bar Cache Coordinator & Closed-Bar Guard.
 * Zero <head> budget cost (lazy-loaded by tv_bar_cache/mt5_wrap.js).
 * - Filters out currently-forming (unfinished) candles before persisting to IndexedDB/Parquet
 *   so partial OHLCV never corrupts cached history.
 * - Serializes IndexedDB writes per exact `BROKER:SYMBOL::RES` key via Web Locks API
 *   (`navigator.locks`) so concurrent tabs never overwrite each other's Parquet blobs or ranges.
 * - Coordinates same-gap fetches via `BroadcastChannel('tv_bar_cache_v1')` (zero localStorage IPC
 *   -> protects Chromium Tag 14 PartitionAlloc RSS) to prevent duplicate API calls across tabs. */
(function (root) {
    'use strict';

    const CHANNEL_NAME = 'tv_bar_cache_v1';
    const MAX_INFLIGHT = 64;
    const INFLIGHT_TTL_MS = 15000;
    const TAB_ID = `t_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

    let _bc = null;
    let _closed = false;
    const _peerFetches = new Map(); // fetchKey -> { tabId, key, from, to, atMs }
    const _waiters = new Map();     // fetchKey -> Array<resolve>
    const _onUpdateCbs = new Set();

    function barCloseOffsetSec(broker, symbol, res, intervalSec) {
        const iv = Math.max(1, Number(intervalSec) || 60);
        if (String(broker || '').toUpperCase() === 'FYERS' && /^\d*D$/i.test(String(res || '').trim())) {
            // Fyers stamps daily bars at 00:00Z: MCX closes <=23:55 IST (18:25Z), NSE/BSE <=15:30 IST (10:00Z)
            return /^MCX:/i.test(String(symbol || '').trim()) ? 66600 : 36300;
        }
        return iv;
    }

    function filterClosedBars(bars, intervalSec, nowSec = Math.floor(Date.now() / 1000), skewMarginSec = 0, opts = null) {
        if (!Array.isArray(bars) || !bars.length) return [];
        const iv = opts ? barCloseOffsetSec(opts.broker, opts.symbol, opts.res, intervalSec) : Math.max(1, Number(intervalSec) || 60);
        const now = Number(nowSec);
        const skew = Math.max(0, Number(skewMarginSec) || 0);
        if (!Number.isFinite(now)) return bars.slice();
        return bars.filter((b) => {
            if (!b) return false;
            const rawT = Number(b.time ?? b.t ?? 0);
            if (!Number.isFinite(rawT) || rawT <= 0) return false;
            const openSec = rawT >= 1e10 ? Math.floor(rawT / 1000) : Math.floor(rawT);
            return (openSec + iv + skew) <= now;
        });
    }

    function spansOverlap(aFrom, aTo, bFrom, bTo) {
        return Number(aFrom) < Number(bTo) && Number(bFrom) < Number(aTo);
    }

    function fetchKey(key, fromSec, toSec) {
        return `${String(key || '')}|${Math.floor(Number(fromSec || 0))}|${Math.ceil(Number(toSec || 0))}`;
    }

    function prunePeers(nowMs = Date.now()) {
        for (const [fk, rec] of _peerFetches.entries()) {
            if (!rec || (nowMs - rec.atMs) > INFLIGHT_TTL_MS) {
                _peerFetches.delete(fk);
                const ws = _waiters.get(fk);
                if (ws) { _waiters.delete(fk); for (const r of ws) try { r(false); } catch (_) {} }
            }
        }
        while (_peerFetches.size > MAX_INFLIGHT) {
            const oldest = _peerFetches.keys().next().value;
            if (!oldest) break;
            _peerFetches.delete(oldest);
        }
    }

    function resolveMatchingWaiters(key, fromSec, toSec, ok) {
        for (const [fk, ws] of Array.from(_waiters.entries())) {
            const parts = fk.split('|');
            const wKey = parts.slice(0, -2).join('|');
            const wf = Number(parts[parts.length - 2] || 0);
            const wt = Number(parts[parts.length - 1] || 0);
            if (wKey === key && spansOverlap(wf, wt, fromSec, toSec)) {
                _waiters.delete(fk);
                for (const r of ws) try { r(Boolean(ok)); } catch (_) {}
            }
        }
    }

    function handleMessage(ev) {
        const msg = ev && ev.data;
        if (!msg || msg.tabId === TAB_ID || typeof msg !== 'object') return;
        const now = Date.now();
        if (msg.type === 'fetch_start' && msg.key) {
            prunePeers(now);
            _peerFetches.set(fetchKey(msg.key, msg.from, msg.to), {
                tabId: msg.tabId, key: msg.key, from: Number(msg.from), to: Number(msg.to), atMs: now
            });
        } else if (msg.type === 'fetch_done' && msg.key) {
            const fk = fetchKey(msg.key, msg.from, msg.to);
            _peerFetches.delete(fk);
            for (const [pk, rec] of Array.from(_peerFetches.entries())) {
                if (rec && rec.key === msg.key && rec.tabId === msg.tabId && spansOverlap(rec.from, rec.to, msg.from, msg.to)) {
                    _peerFetches.delete(pk);
                }
            }
            resolveMatchingWaiters(msg.key, msg.from, msg.to, msg.ok);
        } else if (msg.type === 'series_updated' && msg.key) {
            for (const cb of _onUpdateCbs) {
                try { cb(msg); } catch (_) {}
            }
        }
    }

    function closeChannel() {
        _closed = true;
        try { _bc && _bc.close(); } catch (_) {}
        _bc = null;
    }

    function ensureChannel() {
        if (_bc || _closed || typeof root.BroadcastChannel !== 'function') return _bc;
        try {
            _bc = new root.BroadcastChannel(CHANNEL_NAME);
            if (typeof _bc.unref === 'function') _bc.unref();
            _bc.onmessage = handleMessage;
            if (typeof root.addEventListener === 'function') {
                root.addEventListener('pagehide', closeChannel, { once: true });
            }
        } catch (_) {
            _bc = null;
        }
        return _bc;
    }

    function post(payload) {
        const ch = ensureChannel();
        if (!ch) return false;
        try { ch.postMessage({ ...payload, tabId: TAB_ID }); return true; } catch (_) { return false; }
    }

    function claimFetch(key, fromSec, toSec) {
        if (!key || !(Number(toSec) > Number(fromSec))) return false;
        return post({ type: 'fetch_start', key: String(key), from: Math.floor(Number(fromSec)), to: Math.ceil(Number(toSec)) });
    }

    function releaseFetch(key, fromSec, toSec, ok = true) {
        if (!key) return false;
        return post({ type: 'fetch_done', key: String(key), from: Math.floor(Number(fromSec)), to: Math.ceil(Number(toSec)), ok: Boolean(ok) });
    }

    function hasPeerFetching(key, fromSec, toSec, nowMs = Date.now()) {
        prunePeers(nowMs);
        for (const rec of _peerFetches.values()) {
            if (rec && rec.key === key && spansOverlap(rec.from, rec.to, fromSec, toSec)) return true;
        }
        return false;
    }

    function waitIfOtherTabFetching(key, fromSec, toSec, timeoutMs = 6000) {
        ensureChannel();
        if (!hasPeerFetching(key, fromSec, toSec)) return Promise.resolve(false);
        const fk = fetchKey(key, fromSec, toSec);
        return new Promise((resolve) => {
            let done = false;
            const finish = (ok) => {
                if (done) return;
                done = true;
                clearTimeout(tid);
                resolve(Boolean(ok));
            };
            const tid = setTimeout(() => finish(false), Math.max(200, Number(timeoutMs) || 6000));
            const list = _waiters.get(fk) || [];
            list.push(finish);
            _waiters.set(fk, list);
        });
    }

    function notifySeriesUpdated(meta) {
        if (!meta || !meta.key) return false;
        return post({
            type: 'series_updated',
            key: String(meta.key),
            broker: String(meta.broker || ''),
            symbol: String(meta.symbol || ''),
            res: String(meta.res || ''),
            updatedAt: Number(meta.updatedAt || Date.now()),
            barCount: Number(meta.barCount || 0)
        });
    }

    function onSeriesUpdated(cb) {
        ensureChannel();
        if (typeof cb === 'function') _onUpdateCbs.add(cb);
        return () => _onUpdateCbs.delete(cb);
    }

    async function withCrossTabLock(key, fn) {
        const nav = root && root.navigator;
        if (nav && nav.locks && typeof nav.locks.request === 'function') {
            try {
                return await nav.locks.request(`tv-bc:${String(key || 'global')}`, { mode: 'exclusive' }, () => fn());
            } catch (_) {
                return await fn();
            }
        }
        return await fn();
    }

    const api = {
        TAB_ID, CHANNEL_NAME,
        barCloseOffsetSec, filterClosedBars, spansOverlap, hasPeerFetching,
        claimFetch, releaseFetch, waitIfOtherTabFetching,
        notifySeriesUpdated, onSeriesUpdated, withCrossTabLock, closeChannel
    };
    if (root) {
        root.TVBarCacheTabSync = api;
        if (typeof window !== 'undefined') ensureChannel();
    }
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
