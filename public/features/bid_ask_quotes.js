/**
 * Official TradingView Native Bid/Ask Quotes Provider (`window.TVBidAskQuotes`)
 * ----------------------------------------------------------------------------
 * Supplies live `bid`, `ask`, and `lp` quotes from MT5 & Fyers streams directly
 * to TradingView's native `mainSeriesProperties.bidAsk` dotted lines and
 * `scalesProperties.showBidAskLabels` price-axis badges (zero custom shapes).
 *
 * O(1) bounded cache (`<= 150` symbols), zero `localStorage` writes per tick.
 */
(function (root) {
    'use strict';

    const MAX_CACHE = 150;
    const _subs = new Map(); // listenerGUID -> { syms: string[], cb: Function }
    const _cache = new Map(); // bareSym -> { bid, ask, lp }

    const bareSym = (s) => String(s || '').split(':').pop().toUpperCase().trim();

    function buildQuote(origSym, bid, ask, lp) {
        const v = {};
        if (Number(lp) > 0) v.lp = Number(lp);
        if (Number(bid) > 0) v.bid = Number(bid);
        if (Number(ask) > 0) v.ask = Number(ask);
        return { s: 'ok', n: origSym, v };
    }

    function resolveKnown(origSym) {
        const k = bareSym(origSym);
        const c = _cache.get(k);
        const ui = root.TradeUIInstance;
        const uiOk = ui && bareSym(ui.currentSymbol) === k;
        const bid = (c && c.bid > 0) ? c.bid : (uiOk ? Number(ui.currentBid || 0) : 0);
        const ask = (c && c.ask > 0) ? c.ask : (uiOk ? Number(ui.currentAsk || 0) : 0);
        const lp = (c && c.lp > 0) ? c.lp : Number(root._tvLatestMarketPrice?.[k] || 0);
        return buildQuote(origSym, bid, ask, lp);
    }

    function emit(symbolInfo, cleanSym, price, bid, ask) {
        const b = Number(bid || 0);
        const a = Number(ask || 0);
        const p = Number(price || 0);
        if (!(b > 0 || a > 0)) return;
        const k = bareSym(cleanSym || symbolInfo?.name || symbolInfo?.ticker);
        if (!k) return;
        if (_cache.size >= MAX_CACHE && !_cache.has(k)) _cache.delete(_cache.keys().next().value);
        _cache.set(k, { bid: b, ask: a, lp: p });
        _subs.forEach((sub) => {
            const hit = sub.syms.filter((s) => bareSym(s) === k);
            if (hit.length) {
                try { sub.cb(hit.map((s) => buildQuote(s, b, a, p))); } catch (_) {}
            }
        });
    }

    function getQuotes(symbols, onDataCallback) {
        const list = (Array.isArray(symbols) ? symbols : []).map(resolveKnown);
        setTimeout(() => { try { onDataCallback?.(list); } catch (_) {} }, 0);
    }

    function subscribeQuotes(symbols, fastSymbols, onRealtimeCallback, listenerGUID) {
        const syms = Array.from(new Set([...(symbols || []), ...(fastSymbols || [])]));
        _subs.set(listenerGUID, { syms, cb: onRealtimeCallback });
        if (syms.length) getQuotes(syms, onRealtimeCallback);
    }

    function unsubscribeQuotes(listenerGUID) {
        _subs.delete(listenerGUID);
    }

    // Flush any subscriptions queued before lazy-load completed
    if (Array.isArray(root._tvBaQ) && root._tvBaQ.length) {
        const pending = root._tvBaQ.splice(0, root._tvBaQ.length);
        for (const [op, a, b, c, d] of pending) {
            if (op === 's') subscribeQuotes(a, b, c, d);
            else if (op === 'u') unsubscribeQuotes(a);
            else if (op === 'g') getQuotes(a, b);
        }
    }

    // Enable official TradingView native Bid/Ask lines & scale labels once (respects later user toggle)
    try {
        if (root.localStorage && !root.localStorage.getItem('tv_bidask_default_v1') && root.tvWidget?.applyOverrides) {
            root.tvWidget.applyOverrides({
                'mainSeriesProperties.bidAsk.visible': true,
                'scalesProperties.showBidAskLabels': true,
            });
            root.localStorage.setItem('tv_bidask_default_v1', '1');
        }
    } catch (_) {}

    const api = { bareSym, buildQuote, emit, getQuotes, subscribeQuotes, unsubscribeQuotes, _cacheSize: () => _cache.size, _subCount: () => _subs.size };
    if (root) root.TVBidAskQuotes = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
