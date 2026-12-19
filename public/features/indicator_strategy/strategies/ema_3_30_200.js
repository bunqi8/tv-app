/**
 * Standalone Test Strategy: EMA 3 / 30 / 200 Crossover
 * ----------------------------------------------------
 * Completely isolated from the existing `5 EMAs` chart indicator (zero mutation).
 *
 * Rules (evaluated strictly on closed bars, zero lookahead):
 *   - BUY entry : close > EMA(200) AND EMA(3) crosses ABOVE EMA(30)
 *   - BUY exit/SL: EMA(30) crosses ABOVE EMA(3)  (i.e. EMA(3) crosses below EMA(30))
 *   - SELL entry: close < EMA(200) AND EMA(3) crosses BELOW EMA(30)
 *   - SELL exit/SL: EMA(3) crosses ABOVE EMA(30)
 *
 * Exports:
 *   - aggregateBars(bars, tfMinutes): aggregates canonical 1m bars into higher intraday TF
 *   - createEvaluator(opts): returns per-bar `{ ema_3, ema_30, ema_200, __intents }`
 *   - Registers into `root.TVIndicatorStrategies` for `runner.js` & `store.js`
 */
(function (root) {
    'use strict';

    const STRATEGY_NAME = 'EMA 3/30/200 Crossover (Test)';
    const STRATEGY_ID = 'ema_3_30_200_test';

    function aggregateBars(bars, tfMinutes) {
        const list = Array.isArray(bars) ? bars : [];
        const tfMin = Math.max(1, Math.round(Number(tfMinutes || 1)));
        if (tfMin <= 1 || !list.length) return list.slice();
        const bucketMs = tfMin * 60000;
        const out = [];
        let cur = null;
        let curBucket = -1;
        for (let i = 0; i < list.length; i++) {
            const b = list[i];
            if (!b || !Number.isFinite(Number(b.time))) continue;
            const t = Number(b.time);
            const bucket = Math.floor(t / bucketMs) * bucketMs;
            if (bucket !== curBucket) {
                if (cur) out.push(cur);
                curBucket = bucket;
                cur = {
                    time: bucket,
                    open: Number(b.open),
                    high: Number(b.high),
                    low: Number(b.low),
                    close: Number(b.close),
                    volume: Number(b.volume || 0),
                };
            } else {
                const h = Number(b.high), l = Number(b.low);
                if (h > cur.high) cur.high = h;
                if (l < cur.low) cur.low = l;
                cur.close = Number(b.close);
                cur.volume += Number(b.volume || 0);
            }
        }
        if (cur) out.push(cur);
        return out;
    }

    function createEvaluator(opts = {}) {
        const lenFast = Math.max(1, Math.round(Number(opts.fastLen || 3)));
        const lenMid = Math.max(2, Math.round(Number(opts.midLen || 30)));
        const lenTrend = Math.max(5, Math.round(Number(opts.trendLen || 200)));
        const kFast = 2 / (lenFast + 1);
        const kMid = 2 / (lenMid + 1);
        const kTrend = 2 / (lenTrend + 1);

        let emaFast = null;
        let emaMid = null;
        let emaTrend = null;
        let prevFast = null;
        let prevMid = null;
        let count = 0;
        let openSide = '';
        let chainSeq = 1;
        let activeChainId = '';

        return function evalBar(bar) {
            const c = Number(bar && bar.close);
            if (!Number.isFinite(c)) return { __intents: [] };

            count += 1;
            emaFast = emaFast === null ? c : emaFast + (c - emaFast) * kFast;
            emaMid = emaMid === null ? c : emaMid + (c - emaMid) * kMid;
            emaTrend = emaTrend === null ? c : emaTrend + (c - emaTrend) * kTrend;

            const intents = [];
            const warmed = count >= lenTrend && prevFast !== null && prevMid !== null;
            if (warmed) {
                const crossUp = prevFast <= prevMid && emaFast > emaMid;
                const crossDn = prevFast >= prevMid && emaFast < emaMid;

                // Step 1: Close/SL existing trade first on opposite EMA 3/30 cross
                if (openSide === 'BUY' && crossDn) {
                    intents.push({ action: 'CLOSE', chainId: activeChainId, tag: 'sl_ema30_cross_ema3' });
                    openSide = '';
                    activeChainId = '';
                } else if (openSide === 'SELL' && crossUp) {
                    intents.push({ action: 'CLOSE', chainId: activeChainId, tag: 'sl_ema3_cross_ema30' });
                    openSide = '';
                    activeChainId = '';
                }

                // Step 2: Enter fresh trade only when price agrees with EMA 200 trend filter
                if (!openSide) {
                    if (crossUp && c > emaTrend) {
                        activeChainId = `EMA${chainSeq++}`;
                        openSide = 'BUY';
                        intents.push({ action: 'BUY', chainId: activeChainId, tag: 'ema3_x_ema30_above_200' });
                    } else if (crossDn && c < emaTrend) {
                        activeChainId = `EMA${chainSeq++}`;
                        openSide = 'SELL';
                        intents.push({ action: 'SELL', chainId: activeChainId, tag: 'ema30_x_ema3_below_200' });
                    }
                }
            }

            prevFast = emaFast;
            prevMid = emaMid;
            return {
                plot_0: emaFast,
                plot_1: emaMid,
                plot_2: emaTrend,
                ema_3: emaFast,
                ema_30: emaMid,
                ema_200: emaTrend,
                __intents: intents,
            };
        };
    }

    const spec = {
        id: STRATEGY_ID,
        name: STRATEGY_NAME,
        warmupBars: 200,
        description: 'BUY: Close > EMA200 & EMA3 crosses above EMA30 (SL: EMA30 crosses EMA3). SELL: Close < EMA200 & EMA30 crosses EMA3 (SL: EMA3 crosses EMA30).',
        aggregateBars,
        createEvaluator,
    };

    if (root) {
        if (!root.TVIndicatorStrategies || typeof root.TVIndicatorStrategies !== 'object') {
            root.TVIndicatorStrategies = {};
        }
        root.TVIndicatorStrategies[STRATEGY_NAME.toLowerCase()] = spec;
        root.TVIndicatorStrategies[STRATEGY_ID] = spec;
    }
    if (typeof module !== 'undefined' && module.exports) module.exports = spec;
})(typeof window !== 'undefined' ? window : globalThis);
