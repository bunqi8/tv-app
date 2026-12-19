/**
 * Official TradingView Native Bid/Ask Lines (`window.TVBidAskQuotes`)
 * ------------------------------------------------------------------
 * Standalone TradingView Charting Library (`core.standalone.js`) stores
 * `bidAsk` / `showBidAskLabels` in its property schema without shipping the
 * Trading Terminal `subscribeQuotes` line renderer.
 *
 * This module renders **exactly 2** native TradingView `horizontal_line`
 * entities using TradingView's official Bid/Ask palette:
 *   - Bid: `#2962FF` (1px dotted, official right-axis price pill, no extras)
 *   - Ask: `#F7525F` (1px dotted, official right-axis price pill, no extras)
 *
 * Broker Last-Price line policy:
 *   - MT5 / non-Fyers feeds (with active Bid/Ask spread): hides TV's native
 *     Last Price line & right-axis pill so only Ask and Bid stay visible.
 *   - Fyers feeds (`NSE`, `BSE`, `MCX`, `NFO`, `BFO`, `CDS`) and Bar Replay
 *     (or when Bid/Ask is disabled / zero-spread): keeps all 3 visible.
 *
 * Strict hygiene: `lock: true`, `disableSelection: true`, `disableSave: true`,
 * `disableUndo: true`, rAF-coalesced updates with equality dedupe, O(1) bounded
 * quote cache (`<= 150` symbols), zero `localStorage` writes per tick, and
 * auto-hidden during Bar Replay or when a feed has no bid/ask spread.
 */
(function (root) {
    'use strict';

    const MAX_CACHE = 150;
    const BID_COLOR = '#2962FF';
    const ASK_COLOR = '#F7525F';
    const FYERS_EXCH_RE = /^(NSE|BSE|MCX|NFO|BFO|CDS)$/;
    const _subs = new Map();
    const _cache = new Map();

    let _bidLineId = null;
    let _askLineId = null;
    let _lastSym = '';
    let _lastBid = 0;
    let _lastAsk = 0;
    let _lastDrawnBid = 0;
    let _lastDrawnAsk = 0;
    let _lastPriceVisible = null;
    let _rafId = 0;
    let _creating = false;
    let _bound = false;

    const bareSym = (s) => String(s || '').split(':').pop().toUpperCase().trim();

    function isFyersSymbol(sym, symbolInfo) {
        const raw = String(symbolInfo?.full_name || symbolInfo?.name || sym || '').trim().toUpperCase();
        const exch = String(symbolInfo?.exchange || symbolInfo?.listed_exchange || (raw.includes(':') ? raw.split(':')[0] : '')).trim().toUpperCase();
        if (FYERS_EXCH_RE.test(exch)) return true;
        if (symbolInfo?.broker === 'fyers' || symbolInfo?.source === 'fyers') return true;
        if (raw && typeof root.__tvIsIndianSymbol === 'function') {
            try { if (root.__tvIsIndianSymbol(raw)) return true; } catch (_) {}
        }
        return false;
    }

    function chartSymExt(ch) {
        try { return ch && typeof ch.symbolExt === 'function' ? ch.symbolExt() : null; } catch (_) { return null; }
    }

    function applyLastPriceVisibility(show) {
        const next = Boolean(show);
        if (_lastPriceVisible === next) return;
        _lastPriceVisible = next;
        try {
            root.tvWidget?.applyOverrides?.({
                'mainSeriesProperties.showPriceLine': next,
                'scalesProperties.showSeriesLastValue': next,
            });
        } catch (_) {}
    }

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

    function activeChart() {
        try { return root.tvWidget?.activeChart?.() || null; } catch (_) { return null; }
    }

    function isBidAskEnabled() {
        try {
            const raw = root.localStorage?.getItem('tv_bidask_lines_enabled');
            if (raw === '0' || raw === 'false') return false;
        } catch (_) {}
        return true;
    }

    function removeLines(chart) {
        const ch = chart || activeChart();
        if (ch && typeof ch.removeEntity === 'function') {
            if (_bidLineId) { try { ch.removeEntity(_bidLineId, { disableUndo: true }); } catch (_) {} }
            if (_askLineId) { try { ch.removeEntity(_askLineId, { disableUndo: true }); } catch (_) {} }
        }
        _bidLineId = null;
        _askLineId = null;
        _lastDrawnBid = 0;
        _lastDrawnAsk = 0;
    }

    function updateShapePrice(ch, id, price, timeSec) {
        if (!ch || !id || !(price > 0)) return false;
        try {
            const shp = typeof ch.getShapeById === 'function' ? ch.getShapeById(id) : null;
            if (!shp) return false;
            if (typeof shp.setPoints === 'function') {
                shp.setPoints([{ time: timeSec, price }]);
                return true;
            }
        } catch (_) {}
        return false;
    }

    function makeLineOpts(color) {
        return {
            shape: 'horizontal_line',
            lock: true,
            disableSelection: true,
            disableSave: true,
            disableUndo: true,
            zOrder: 'bottom',
            overrides: {
                linecolor: color,
                linestyle: 1, // official dotted line matching TV bid/ask default
                linewidth: 1,
                showPrice: true,
                showLabel: false,
                text: '',
            },
        };
    }

    async function syncLinesNow() {
        _rafId = 0;
        const ch = activeChart();
        if (!ch) return;
        const inReplay = Boolean(root.TVBarReplay?.isActive?.() || root.TVBarReplayBridge?.isCuttingHistory?.());
        if (inReplay || !isBidAskEnabled()) {
            if (_bidLineId || _askLineId) removeLines(ch);
            applyLastPriceVisibility(true);
            return;
        }
        const rawChartSym = typeof ch.symbol === 'function' ? String(ch.symbol() || '') : '';
        const curSym = bareSym(rawChartSym);
        if (!curSym) return;
        if (_lastSym && _lastSym !== curSym) {
            removeLines(ch);
            _lastBid = 0;
            _lastAsk = 0;
        }
        _lastSym = curSym;

        const c = _cache.get(curSym);
        const onFyers = (c && typeof c.isFyers === 'boolean') ? c.isFyers : isFyersSymbol(rawChartSym, chartSymExt(ch));
        const ui = root.TradeUIInstance;
        const uiOk = ui && bareSym(ui.currentSymbol) === curSym;
        const bid = Number(c?.bid || (uiOk ? ui.currentBid : 0) || _lastBid || 0);
        const ask = Number(c?.ask || (uiOk ? ui.currentAsk : 0) || _lastAsk || 0);
        if (!(bid > 0) && !(ask > 0)) {
            applyLastPriceVisibility(true);
            return;
        }
        // Hide duplicate overlapping lines when feed has zero spread (e.g. cash index)
        if (bid > 0 && ask > 0 && Math.abs(ask - bid) < 1e-9) {
            if (_bidLineId || _askLineId) removeLines(ch);
            applyLastPriceVisibility(true);
            return;
        }
        // MT5/non-Fyers: hide Last Price line & pill so only Ask & Bid stay.
        // Fyers: keep all three (Last + Bid + Ask).
        applyLastPriceVisibility(onFyers);

        const timeSec = Math.floor(Date.now() / 1000);
        const needCreate = (bid > 0 && !_bidLineId) || (ask > 0 && !_askLineId);
        if (needCreate && !_creating && typeof ch.createShape === 'function') {
            _creating = true;
            try {
                if (bid > 0 && !_bidLineId) {
                    _bidLineId = await ch.createShape({ time: timeSec, price: bid }, makeLineOpts(BID_COLOR));
                    _lastDrawnBid = bid;
                }
                if (ask > 0 && !_askLineId) {
                    _askLineId = await ch.createShape({ time: timeSec, price: ask }, makeLineOpts(ASK_COLOR));
                    _lastDrawnAsk = ask;
                }
            } catch (_) {
            } finally {
                _creating = false;
            }
            return;
        }
        if (bid > 0 && _bidLineId && bid !== _lastDrawnBid) {
            if (updateShapePrice(ch, _bidLineId, bid, timeSec)) _lastDrawnBid = bid;
            else { _bidLineId = null; _lastDrawnBid = 0; }
        }
        if (ask > 0 && _askLineId && ask !== _lastDrawnAsk) {
            if (updateShapePrice(ch, _askLineId, ask, timeSec)) _lastDrawnAsk = ask;
            else { _askLineId = null; _lastDrawnAsk = 0; }
        }
    }

    function scheduleSync() {
        if (_rafId) return;
        const raf = typeof root.requestAnimationFrame === 'function'
            ? root.requestAnimationFrame.bind(root)
            : (fn) => setTimeout(fn, 16);
        _rafId = raf(syncLinesNow);
    }

    function emit(symbolInfo, cleanSym, price, bid, ask) {
        const b = Number(bid || 0);
        const a = Number(ask || 0);
        const p = Number(price || 0);
        if (!(b > 0 || a > 0)) return;
        const k = bareSym(cleanSym || symbolInfo?.name || symbolInfo?.ticker);
        if (!k) return;
        const isFyers = isFyersSymbol(cleanSym || symbolInfo?.name || symbolInfo?.ticker, symbolInfo);
        if (_cache.size >= MAX_CACHE && !_cache.has(k)) _cache.delete(_cache.keys().next().value);
        _cache.set(k, { bid: b, ask: a, lp: p, isFyers });
        _subs.forEach((sub) => {
            const hit = sub.syms.filter((s) => bareSym(s) === k);
            if (hit.length) {
                try { sub.cb(hit.map((s) => buildQuote(s, b, a, p))); } catch (_) {}
            }
        });
        const curSym = bareSym(activeChart()?.symbol?.() || _lastSym);
        if (!curSym || k === curSym) {
            if (b !== _lastBid || a !== _lastAsk) {
                _lastBid = b;
                _lastAsk = a;
                scheduleSync();
            }
        }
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

    function setEnabled(flag) {
        try { root.localStorage?.setItem('tv_bidask_lines_enabled', flag ? '1' : '0'); } catch (_) {}
        if (!flag) {
            removeLines();
            applyLastPriceVisibility(true);
        } else {
            scheduleSync();
        }
    }

    function bindChartEvents() {
        if (_bound) return;
        const ch = activeChart();
        if (!ch) return;
        _bound = true;
        try {
            ch.onSymbolChanged?.().subscribe(null, () => {
                removeLines(ch);
                const nextRaw = String(ch.symbol?.() || '');
                _lastSym = bareSym(nextRaw);
                _lastBid = 0;
                _lastAsk = 0;
                applyLastPriceVisibility(isFyersSymbol(nextRaw, chartSymExt(ch)));
                setTimeout(scheduleSync, 250);
            });
        } catch (_) {}
        if (typeof root.addEventListener === 'function') {
            root.addEventListener('beforeunload', () => removeLines());
        }
        // Keep TradingView's own bidAsk setting aligned cleanly for visual inspection
        try {
            root.tvWidget?.applyOverrides?.({
                'mainSeriesProperties.bidAsk.visible': true,
                'scalesProperties.showBidAskLabels': true,
            });
        } catch (_) {}
        setTimeout(scheduleSync, 350);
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

    bindChartEvents();

    const api = {
        bareSym,
        isFyersSymbol,
        buildQuote,
        emit,
        getQuotes,
        subscribeQuotes,
        unsubscribeQuotes,
        syncLinesNow,
        removeLines,
        setEnabled,
        isEnabled: isBidAskEnabled,
        _lastPriceVisible: () => _lastPriceVisible,
        _lineIds: () => ({ bid: _bidLineId, ask: _askLineId }),
        _cacheSize: () => _cache.size,
        _subCount: () => _subs.size,
    };
    if (root) root.TVBidAskQuotes = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
