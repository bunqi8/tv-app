/**
 * Plottable TradingView Custom Strategy Indicator: EMA 3/30/200 Strategy Test
 * ---------------------------------------------------------------------------
 * Seeds a real, editable `LOCAL` custom study into `TVLocalStore` (zero <head>
 * budget cost, never touches existing `5 EMA Crossover`).
 *
 * Plots live on chart:
 *   - EMA 3   (blue line)
 *   - EMA 30  (orange line)
 *   - EMA 200 (pink trend filter line)
 *   - BUY     (green label below bar: close > EMA200 & EMA3 crosses above EMA30)
 *   - SELL    (red label above bar:   close < EMA200 & EMA30 crosses above EMA3)
 *   - SL      (orange xcross:         opposite EMA 3/30 cross closes open leg)
 *
 * Emits structured signals via `instance.signals(...)` -> automatically wired by
 * `custom_indicators.js:1125` into `TVIndicatorStrategy.dispatchStudySignals(...)`
 * so any Paper Account attached to this indicator executes trades live/in replay.
 */
(function (root) {
    'use strict';

    const STUDY_NAME = 'EMA 3/30/200 Strategy Test';
    const STUDY_ID = 'EMA_3_30_200_Strategy_Test_Local@tv-basicstudies-1';
    const STUDY_VER = '1.0.1';

    const STUDY_CODE = `{
    name: "${STUDY_NAME}",
    version: "${STUDY_VER}",
    metainfo: {
        _metainfoVersion: 52,
        isTVScript: false,
        is_hidden_study: false,
        is_price_study: true,
        isCustomIndicator: true,
        format: { type: "price", precision: 2 },
        id: "${STUDY_ID}",
        scriptIdPart: "",
        name: "${STUDY_NAME}",
        description: "${STUDY_NAME}",
        shortDescription: "EMA 3/30/200 Strat",
        defaults: {
            styles: {
                plot_ema3: { plottype: 0, linewidth: 1, color: "#2962FF" },
                plot_ema30: { plottype: 0, linewidth: 2, color: "#FF9800" },
                plot_ema200: { plottype: 0, linewidth: 2, color: "#E91E63" },
                plot_buy: { plottype: "shape_label_up", location: "BelowBar", color: "#089981", textColor: "#ffffff", size: "auto" },
                plot_sell: { plottype: "shape_label_down", location: "AboveBar", color: "#f23645", textColor: "#ffffff", size: "auto" },
                plot_sl_buy: { plottype: "shape_circle", location: "AboveBar", color: "#F59E0B", size: "auto" },
                plot_sl_sell: { plottype: "shape_circle", location: "BelowBar", color: "#F59E0B", size: "auto" }
            },
            inputs: { lenFast: 3, lenMid: 30, lenTrend: 200 }
        },
        plots: [
            { id: "plot_ema3", type: "line" },
            { id: "plot_ema30", type: "line" },
            { id: "plot_ema200", type: "line" },
            { id: "plot_buy", type: "shapes" },
            { id: "plot_sell", type: "shapes" },
            { id: "plot_sl_buy", type: "shapes" },
            { id: "plot_sl_sell", type: "shapes" }
        ],
        styles: {
            plot_ema3: { title: "EMA 3", histogramBase: 0, joinPoints: false },
            plot_ema30: { title: "EMA 30", histogramBase: 0, joinPoints: false },
            plot_ema200: { title: "EMA 200", histogramBase: 0, joinPoints: false },
            plot_buy: { title: "BUY Signal", isHidden: false, text: "BUY" },
            plot_sell: { title: "SELL Signal", isHidden: false, text: "SELL" },
            plot_sl_buy: { title: "BUY SL/Exit", isHidden: false, text: "SL" },
            plot_sl_sell: { title: "SELL SL/Exit", isHidden: false, text: "SL" }
        },
        inputs: [
            { id: "lenFast", name: "Fast EMA (3)", defval: 3, type: "integer", min: 1 },
            { id: "lenMid", name: "Mid EMA (30)", defval: 30, type: "integer", min: 2 },
            { id: "lenTrend", name: "Trend EMA (200)", defval: 200, type: "integer", min: 5 }
        ]
    },
    constructor: function () {
        this.init = function (ctx, get_input) {
            this._context = ctx;
            this._input = get_input;
            this._openSide = "";
            this._chainSeq = 1;
            this._activeChainId = "";
            this._snapOpenSide = "";
            this._snapChainSeq = 1;
            this._snapActiveChainId = "";
            this._barCount = 0;
            this._pendingSignals = [];
            this._lastBarTs = 0;
        };
        this.main = function (ctx, get_input) {
            this._context = ctx || this._context;
            this._input = get_input || this._input;
            var lenFast = Math.max(1, Number(this._input(0)) || 3);
            var lenMid = Math.max(2, Number(this._input(1)) || 30);
            var lenTrend = Math.max(5, Number(this._input(2)) || 200);
            var close = PineJS.Std.close(this._context);
            var barTs = PineJS.Std.time(this._context);
            var isNewBar = barTs !== this._lastBarTs;
            if (isNewBar) {
                this._snapOpenSide = this._openSide;
                this._snapChainSeq = this._chainSeq;
                this._snapActiveChainId = this._activeChainId;
                this._barCount += 1;
                this._lastBarTs = barTs;
            }
            var curOpenSide = this._snapOpenSide;
            var curChainSeq = this._snapChainSeq;
            var curActiveChainId = this._snapActiveChainId;
            var closeSeries = this._context.new_var(close);
            var emaFast = PineJS.Std.ema(closeSeries, lenFast, this._context);
            var emaMid = PineJS.Std.ema(closeSeries, lenMid, this._context);
            var emaTrend = PineJS.Std.ema(closeSeries, lenTrend, this._context);
            var sFast = this._context.new_var(emaFast);
            var sMid = this._context.new_var(emaMid);
            var prevFast = sFast.get(1);
            var prevMid = sMid.get(1);

            var buySig = NaN, sellSig = NaN, slBuySig = NaN, slSellSig = NaN;
            var outSigs = [];
            var warmed = this._barCount >= lenTrend && Number.isFinite(prevFast) && Number.isFinite(prevMid) && Number.isFinite(emaTrend);
            if (warmed) {
                var crossUp = prevFast <= prevMid && emaFast > emaMid;
                var crossDn = prevFast >= prevMid && emaFast < emaMid;

                if (curOpenSide === "BUY" && crossDn) {
                    slBuySig = 1;
                    outSigs.push({ action: "CLOSE", chainId: curActiveChainId, tag: "sl_ema30_cross_ema3" });
                    curOpenSide = "";
                    curActiveChainId = "";
                } else if (curOpenSide === "SELL" && crossUp) {
                    slSellSig = 1;
                    outSigs.push({ action: "CLOSE", chainId: curActiveChainId, tag: "sl_ema3_cross_ema30" });
                    curOpenSide = "";
                    curActiveChainId = "";
                }

                if (!curOpenSide) {
                    if (crossUp && close > emaTrend) {
                        curActiveChainId = "EMA" + (curChainSeq++);
                        curOpenSide = "BUY";
                        buySig = 1;
                        outSigs.push({ action: "BUY", chainId: curActiveChainId, tag: "ema3_x_ema30_above_200" });
                    } else if (crossDn && close < emaTrend) {
                        curActiveChainId = "EMA" + (curChainSeq++);
                        curOpenSide = "SELL";
                        sellSig = 1;
                        outSigs.push({ action: "SELL", chainId: curActiveChainId, tag: "ema30_x_ema3_below_200" });
                    }
                }
            }
            this._openSide = curOpenSide;
            this._chainSeq = curChainSeq;
            this._activeChainId = curActiveChainId;
            this._pendingSignals = outSigs;
            return [
                { value: emaFast },
                { value: emaMid },
                { value: emaTrend },
                { value: buySig },
                { value: sellSig },
                { value: slBuySig },
                { value: slSellSig }
            ];
        };
        this.signals = function () {
            var s = this._pendingSignals || [];
            this._pendingSignals = [];
            return s;
        };
    }
}`;

    function seedLocalStudyIfMissing() {
        const ls = root && root.TVLocalStore;
        if (!ls || typeof ls.getIndicators !== 'function' || typeof ls.saveIndicator !== 'function') {
            return { seeded: false, reason: 'no_local_store' };
        }
        try {
            const all = ls.getIndicators() || {};
            if (Object.prototype.hasOwnProperty.call(all, STUDY_NAME)) {
                const cur = String(all[STUDY_NAME] || '');
                // Auto-upgrade our own v1.0.0 seed that used invalid shape_xcross plottype
                if (cur.includes('version: "1.0.0"') && cur.includes('shape_xcross')) {
                    ls.saveIndicator(STUDY_NAME, STUDY_CODE, STUDY_NAME);
                    return { seeded: true, upgraded: true, name: STUDY_NAME };
                }
                return { seeded: false, reason: 'exists' };
            }
            ls.saveIndicator(STUDY_NAME, STUDY_CODE, null);
            return { seeded: true, name: STUDY_NAME };
        } catch (err) {
            return { seeded: false, reason: (err && err.message) || 'seed_error' };
        }
    }

    const api = { STUDY_NAME, STUDY_ID, STUDY_VER, STUDY_CODE, seedLocalStudyIfMissing };
    if (root) root.TVEma330200Study = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
