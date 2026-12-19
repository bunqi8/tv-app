/* Paper Account Ticker Cache Pinning.
 * Keeps OHLCV bar cache FOREVER for any ticker with executed trades on any active or archived
 * Paper account. When an account is fully deleted (purged) or clean-wiped across all scopes,
 * unshared tickers are released back to a fresh 7-day idle TTL via TVBarCache.touchSymbolAllTimeframes.
 * Pure helpers exported via module.exports for Node unit testing. */
(function (root) {
    'use strict';

    const MAX_PINS_PER_ACC = 200;
    let _index = null; // Map<ticker, Array<{id, name, archived}>>
    let _hydrated = false;
    let _hydratingPromise = null;
    const _runtimeExtra = new Map(); // accountId -> Set<ticker> (for IDB-hydrated closed trades not yet in RAM)

    function normalizeTicker(sym) {
        if (!sym) return '';
        const raw = String(sym).toUpperCase().trim();
        if (!raw) return '';
        const parts = raw.split(':').filter(Boolean);
        return parts.length ? parts[parts.length - 1].trim() : raw;
    }

    function collectAccountSymbols(acc, hotCache, histCache, extraSet) {
        const out = new Set();
        const add = (v) => {
            const t = normalizeTicker(v);
            if (t) out.add(t);
        };
        if (acc && Array.isArray(acc.pinnedTickers)) {
            for (const s of acc.pinnedTickers) add(s);
        }
        const id = acc && acc.id ? String(acc.id) : '';
        if (id && hotCache && typeof hotCache === 'object') {
            for (const sc of ['main', 'replay']) {
                const hot = hotCache[`${id}::${sc}`];
                if (!hot) continue;
                if (Array.isArray(hot.positions)) for (const p of hot.positions) add(p && (p.symbol || p.rawSymbol));
                if (Array.isArray(hot.orders)) for (const o of hot.orders) add(o && (o.symbol || o.rawSymbol));
                if (Array.isArray(hot.fillLog)) for (const f of hot.fillLog) add(f && (f.symbol || f.rawSymbol));
                if (Array.isArray(hot.orderLog)) for (const l of hot.orderLog) add(l && (l.symbol || l.rawSymbol));
            }
        }
        if (id && histCache && typeof histCache.get === 'function') {
            for (const sc of ['main', 'replay']) {
                const rows = histCache.get(`${id}::${sc}`);
                if (Array.isArray(rows)) for (const r of rows) add(r && (r.symbol || r.rawSymbol));
            }
        }
        if (extraSet && typeof extraSet[Symbol.iterator] === 'function') {
            for (const s of extraSet) add(s);
        }
        return Array.from(out);
    }

    function buildPinIndex(accounts, archivedAccounts, hotCache, histCache, extraMap) {
        const idx = new Map();
        const addAccount = (acc, archived) => {
            if (!acc || !acc.id) return;
            const id = String(acc.id);
            const name = String(acc.name || acc.nickname || id);
            const extra = extraMap && typeof extraMap.get === 'function' ? extraMap.get(id) : null;
            const syms = collectAccountSymbols(acc, hotCache, histCache, extra);
            for (const t of syms) {
                let arr = idx.get(t);
                if (!arr) { arr = []; idx.set(t, arr); }
                if (!arr.some((x) => x.id === id)) arr.push({ id, name, archived: Boolean(archived) });
            }
        };
        if (Array.isArray(accounts)) for (const a of accounts) addAccount(a, false);
        if (Array.isArray(archivedAccounts)) for (const a of archivedAccounts) addAccount(a, true);
        return idx;
    }

    function getPinIndex() {
        if (_index) return _index;
        const pt = root.PaperTrading;
        if (!pt || !pt._meta) return new Map();
        _index = buildPinIndex(
            pt._meta.accounts,
            pt._meta.archivedAccounts,
            pt._hotCache,
            pt._historyMemCache,
            _runtimeExtra
        );
        return _index;
    }

    function invalidate() {
        _index = null;
    }

    function recordTradeSymbol(accountId, symbol) {
        const pt = root.PaperTrading;
        const id = accountId ? String(accountId) : '';
        const ticker = normalizeTicker(symbol);
        if (!pt || !id || !ticker) return false;

        let set = _runtimeExtra.get(id);
        if (!set) { set = new Set(); _runtimeExtra.set(id, set); }
        const alreadyExtra = set.has(ticker);
        set.add(ticker);

        const acc = (pt._meta && Array.isArray(pt._meta.accounts))
            ? pt._meta.accounts.find((a) => a && String(a.id) === id)
            : null;
        if (!acc) { invalidate(); return !alreadyExtra; }

        if (!Array.isArray(acc.pinnedTickers)) acc.pinnedTickers = [];
        const hasPersisted = acc.pinnedTickers.some((s) => normalizeTicker(s) === ticker);
        if (hasPersisted) return false;

        acc.pinnedTickers = [ticker, ...acc.pinnedTickers.filter((s) => normalizeTicker(s) !== ticker)].slice(0, MAX_PINS_PER_ACC);
        invalidate();
        if (typeof pt._saveMeta === 'function') {
            try { pt._saveMeta(); } catch (_) {}
        }
        return true;
    }

    function isSeriesPinned(meta, customIndex) {
        if (!meta) return { pinned: false, accountIds: [], accountNames: [], ticker: '', label: '' };
        const ticker = normalizeTicker(meta.symbol || meta.key);
        if (!ticker) return { pinned: false, accountIds: [], accountNames: [], ticker: '', label: '' };
        const idx = customIndex || getPinIndex();
        const owners = idx.get(ticker);
        if (!owners || !owners.length) return { pinned: false, accountIds: [], accountNames: [], ticker, label: '' };
        const names = owners.map((o) => (o.archived ? `${o.name} (Archived)` : o.name));
        const label = names.length === 1
            ? `Forever (Paper: ${names[0]})`
            : `Forever (${names.length} Paper accounts)`;
        return {
            pinned: true,
            accountIds: owners.map((o) => o.id),
            accountNames: names,
            ticker,
            label
        };
    }

    function findReleasedTickers(prevTickers, nextIndex) {
        const out = [];
        const seen = new Set();
        for (const raw of (Array.isArray(prevTickers) ? prevTickers : [])) {
            const t = normalizeTicker(raw);
            if (!t || seen.has(t)) continue;
            seen.add(t);
            const owners = nextIndex.get(t);
            if (!owners || owners.length === 0) out.push(t);
        }
        return out;
    }

    function releaseAccountPins(accountId, prevTickers, nowMs = Date.now()) {
        const id = accountId ? String(accountId) : '';
        const collected = new Set(Array.isArray(prevTickers) ? prevTickers.map(normalizeTicker).filter(Boolean) : []);
        const extra = id ? _runtimeExtra.get(id) : null;
        if (extra) { for (const t of extra) collected.add(t); _runtimeExtra.delete(id); }

        invalidate();
        const nextIdx = getPinIndex();
        const released = findReleasedTickers(Array.from(collected), nextIdx);
        const bc = root.TVBarCache;
        let touchedSeries = 0;
        if (bc && typeof bc.touchSymbolAllTimeframes === 'function') {
            for (const ticker of released) {
                try { touchedSeries += Number(bc.touchSymbolAllTimeframes('', ticker, nowMs) || 0); } catch (_) {}
            }
        }
        return { releasedTickers: released, touchedSeries };
    }

    function getAccountPinReport(accountId) {
        const pt = root.PaperTrading;
        const id = accountId ? String(accountId) : '';
        if (!pt || !pt._meta || !id) return [];
        const acc = (pt._meta.accounts || []).find((a) => a && String(a.id) === id)
            || (pt._meta.archivedAccounts || []).find((a) => a && String(a.id) === id);
        if (!acc) return [];
        const syms = collectAccountSymbols(acc, pt._hotCache, pt._historyMemCache, _runtimeExtra.get(id));
        const idx = getPinIndex();
        return syms.sort().map((ticker) => {
            const owners = idx.get(ticker) || [];
            const otherCount = owners.filter((o) => o.id !== id).length;
            return { ticker, exclusive: otherCount === 0, otherCount };
        });
    }

    async function hydrateAllAccountPins(force = false) {
        if (_hydrated && !force) return getPinIndex();
        if (_hydratingPromise && !force) return _hydratingPromise;
        const pt = root.PaperTrading;
        if (!pt || !pt._meta || !pt._db || typeof pt._db.getAllForScope !== 'function') return getPinIndex();

        _hydratingPromise = (async () => {
            const allAccs = [
                ...(Array.isArray(pt._meta.accounts) ? pt._meta.accounts : []),
                ...(Array.isArray(pt._meta.archivedAccounts) ? pt._meta.archivedAccounts : [])
            ];
            let metaDirty = false;
            await Promise.all(allAccs.map(async (acc) => {
                if (!acc || !acc.id) return;
                const id = String(acc.id);
                let set = _runtimeExtra.get(id);
                if (!set) { set = new Set(); _runtimeExtra.set(id, set); }
                for (const sc of ['main', 'replay']) {
                    const rows = await pt._db.getAllForScope('history', id, sc, 5000).catch(() => []);
                    if (Array.isArray(rows)) {
                        for (const r of rows) {
                            const t = normalizeTicker(r && (r.symbol || r.rawSymbol));
                            if (t) set.add(t);
                        }
                    }
                }
                const liveSyms = collectAccountSymbols(acc, pt._hotCache, pt._historyMemCache, set);
                const prev = Array.isArray(acc.pinnedTickers) ? acc.pinnedTickers.map(normalizeTicker) : [];
                const merged = Array.from(new Set([...prev, ...liveSyms])).filter(Boolean).slice(0, MAX_PINS_PER_ACC);
                if (merged.length !== prev.length) {
                    acc.pinnedTickers = merged;
                    metaDirty = true;
                }
            }));
            if (metaDirty && typeof pt._saveMeta === 'function') {
                try { pt._saveMeta(); } catch (_) {}
            }
            _hydrated = true;
            _hydratingPromise = null;
            invalidate();
            return getPinIndex();
        })().catch(() => { _hydratingPromise = null; return getPinIndex(); });
        return _hydratingPromise;
    }

    const api = {
        normalizeTicker, collectAccountSymbols, buildPinIndex, findReleasedTickers,
        isSeriesPinned, recordTradeSymbol, releaseAccountPins, invalidate,
        getAccountPinReport, hydrateAllAccountPins
    };
    if (root) root.TVPaperCachePin = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
