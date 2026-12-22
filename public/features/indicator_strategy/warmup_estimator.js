/**
 * Dynamic Strategy Warmup & Minimal Candles Estimator (`window.TVWarmupEstimator`)
 * --------------------------------------------------------------------------------
 * Pure module (zero DOM, zero `<head>` bytes; runs directly in `node --test`).
 * Inspects ANY strategy's source code + current input values to compute:
 *   - `minBars`: hard minimum candles before the script can emit valid signals
 *   - `recommendedBars`: safe warmup candles for recursive EMA/RMA/ATR/RSI convergence
 *   - `reason`: crisp human explanation of the dominant driver
 *   - `factors`: sorted top contributors for hover tooltips / diagnostics
 */
(function (root) {
    'use strict';

    const IGNORE_ID_RE = /^(in_)?(mult|multiplier|ratio|rr_?ratio|factor|step|scale|percent|pct|level|ob|os|over_?bought|over_?sold|max_?iter\w*|max_?overlap|overlap|past_?count|hist\w*bars?|show_?\w*|draw_?\w*|trigger|type|mode|strength|width|size|risk|lot|lots|comm|spread|cap|capital|sl|tp|color|key_?val\w*|chan\w*width|calc_?method)$/i;
    const IGNORE_NAME_RE = /(multiplier|factor|step|scale|over\s*bought|over\s*sold|level|iteration|historical bars|past count|shown|overlap|ratio|r:r|percent|%|width\s*%|strength|trigger|type:|sensitivity|key\s*vaul?e|min\w*\s+lot|commission|spread|capital|show\s+|draw\s+|expose\s+)/i;
    const PIVOT_RE = /(pivot|swing|lookback|fractal)/i;
    const RECURSIVE_PERIOD_RE = /(ema|rma|atr|rsi|macd|supertrend|super\s*trend|adx|t3|tema|hull|wavetrend|average\s+length|channel\s+length|slow|fast|trend|memory|smoothing)/i;
    const RECURSIVE_CODE_RE = /(PineJS\.Std\.(ema|rma|atr|rsi|macd)|prevAtr|ema\(|rma\(|ta\.ema|ta\.rma|ta\.atr|ta\.rsi|supertrend|smma|wilder)/i;
    const NON_RECURSIVE_RE = /(loopback|range\s+length|box\s+detection|bb|bollinger|sma|wma|vwma|normaliz)/i;

    function parseInputsMeta(scriptSrc) {
        const src = String(scriptSrc || '');
        if (!src) return [];
        if (root.TVHeadlessPine?.parseScriptInputsMeta) {
            try {
                const parsed = root.TVHeadlessPine.parseScriptInputsMeta(src);
                if (Array.isArray(parsed)) return parsed;
            } catch (_) {}
        }
        try {
            const m = /\binputs\s*:\s*\[/.exec(src);
            if (!m) return [];
            let depth = 0, q = '', esc = false, end = -1;
            const st = m.index + m[0].length - 1;
            for (let i = st; i < src.length; i++) {
                const c = src[i];
                if (q) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === q) q = ''; continue; }
                if (c === '"' || c === "'" || c === '`') q = c;
                else if (c === '[') depth++;
                else if (c === ']' && --depth === 0) { end = i; break; }
            }
            if (end <= st) return [];
            const raw = Function(`"use strict"; return (${src.slice(st, end + 1)});`)();
            return Array.isArray(raw) ? raw : [];
        } catch (_) {
            return [];
        }
    }

    function readInputVal(defs, idx, overrides) {
        const d = defs[idx];
        if (!d) return undefined;
        if (overrides && typeof overrides === 'object') {
            if (Object.prototype.hasOwnProperty.call(overrides, d.id)) return overrides[d.id];
            if (Object.prototype.hasOwnProperty.call(overrides, idx)) return overrides[idx];
        }
        return d.defval;
    }

    function isDisabledPairedToggle(defs, idx, overrides) {
        const d = defs[idx];
        const nm = String(d?.name || '');
        const m = /^(MA\s*\d+|EMA\s*\d+|SMA\s*\d+|BB|RSI|MACD)\s+(Length|Period)/i.exec(nm);
        if (!m) return false;
        const prefix = m[1].toLowerCase().replace(/\s+/g, '');
        for (let i = 0; i < defs.length; i++) {
            const other = defs[i];
            if (!other || other.type !== 'bool') continue;
            const onm = String(other.name || '').toLowerCase().replace(/\s+/g, '');
            if (onm.includes(prefix) && onm.includes('enable')) {
                return readInputVal(defs, i, overrides) === false;
            }
        }
        return false;
    }

    function scanHardcodedFloor(src) {
        let best = 0;
        const re = /(?:bar_index|barIdx|context\.symbol\.index|symbol\.index)\s*>=\s*(\d{1,4})/g;
        let m;
        while ((m = re.exec(src))) {
            const n = Number(m[1]);
            if (Number.isFinite(n) && n >= 2 && n <= 2000) best = Math.max(best, n + 1);
        }
        return best;
    }

    function hasPivotDoubling(src, inpId) {
        const escId = String(inpId || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        if (new RegExp(`2\\s*\\*\\s*(?:${escId}|length|prd|len|pLen|swingLen)\\b`, 'i').test(src)) return true;
        return /barIdx\s*>=\s*2\s*\*\s*length|index\s*>=\s*2\s*\*\s*prd|pIdx\s*-\s*length/i.test(src);
    }

    function estimateStrategyWarmup(scriptSrc, overrideInputs = null, opts = {}) {
        const src = String(scriptSrc || '');
        const defs = Array.isArray(opts.inputDefs) ? opts.inputDefs : parseInputsMeta(src);
        const hasRecursiveCode = RECURSIVE_CODE_RE.test(src);
        const factors = [];
        let bestMin = scanHardcodedFloor(src);
        let bestRec = bestMin > 0 ? bestMin + 20 : 0;

        for (let i = 0; i < defs.length; i++) {
            const d = defs[i];
            if (!d || d.isHidden || d.type === 'bool' || d.type === 'text' || Array.isArray(d.options)) continue;
            const id = String(d.id || '').trim();
            const nm = String(d.name || id).trim();
            if ((id && IGNORE_ID_RE.test(id)) || (nm && IGNORE_NAME_RE.test(nm))) continue;
            if (isDisabledPairedToggle(defs, i, overrideInputs)) continue;
            const n = Number(readInputVal(defs, i, overrideInputs));
            if (!Number.isFinite(n) || n < 2 || n > 2000) continue;

            const isPivot = PIVOT_RE.test(id) || PIVOT_RE.test(nm);
            const isDoubled = isPivot && hasPivotDoubling(src, id);
            const isNonRec = NON_RECURSIVE_RE.test(nm) || NON_RECURSIVE_RE.test(id);
            const isRec = !isNonRec && (RECURSIVE_PERIOD_RE.test(nm) || RECURSIVE_PERIOD_RE.test(id) || hasRecursiveCode);

            let fMin = Math.ceil(n);
            let fRec = Math.ceil(n) + 20;
            let kind = 'window';
            if (isDoubled) {
                fMin = Math.ceil(n * 2);
                fRec = Math.max(fMin + 20, Math.ceil(n * (hasRecursiveCode ? 4 : 3)));
                kind = 'pivot×2';
            } else if (isPivot) {
                fMin = Math.ceil(n);
                fRec = Math.max(fMin + 20, Math.ceil(n * 2));
                kind = 'pivot';
            } else if (isRec) {
                fMin = Math.ceil(n);
                fRec = Math.min(2000, Math.max(fMin + 40, Math.ceil(n * 3)));
                kind = 'recursive';
            } else if (isNonRec) {
                fMin = Math.ceil(n);
                fRec = Math.ceil(n + Math.max(20, Math.round(n * 0.25)));
                kind = 'lookback';
            }
            factors.push({ id, name: nm, value: n, min: fMin, rec: fRec, kind });
            if (fMin > bestMin) bestMin = fMin;
            if (fRec > bestRec) bestRec = fRec;
        }

        if (bestMin <= 0) bestMin = 20;
        if (bestRec <= 0) bestRec = 50;
        const minBars = Math.max(10, Math.min(5000, Math.ceil(bestMin)));
        const recommendedBars = Math.max(minBars, Math.min(5000, Math.ceil(bestRec)));
        factors.sort((a, b) => (b.rec - a.rec) || (b.min - a.min));
        const top = factors[0] || null;
        const topLabel = top ? (new RegExp(`\\(${top.value}\\)`).test(top.name) ? top.name : `${top.name} (${top.value})`) : '';
        const reason = top
            ? `${topLabel}${top.kind === 'pivot×2' ? ' · 2× pivot' : (top.kind === 'recursive' ? ' · EMA/ATR convergence' : '')}`
            : (hasRecursiveCode ? 'Recursive indicator warmup' : 'Standard lookback warmup');
        return {
            minBars,
            recommendedBars,
            reason,
            factors: factors.slice(0, 4),
            hasRecursive: hasRecursiveCode,
        };
    }

    function evaluateLoadedBars(warmup, loadedBars) {
        const w = warmup && typeof warmup === 'object' ? warmup : { minBars: 20, recommendedBars: 50, reason: '' };
        const n = Math.max(0, Math.floor(Number(loadedBars) || 0));
        if (n <= 0) {
            return { level: 'idle', shortText: `Min ${w.minBars} · Rec ${w.recommendedBars}b`, tooltip: `Needs min ${w.minBars} bars (${w.recommendedBars} recommended for proper convergence) — ${w.reason}` };
        }
        if (n < w.minBars) {
            return { level: 'bad', shortText: `✕ ${n.toLocaleString()}/${w.minBars}b`, tooltip: `Too few bars loaded (${n.toLocaleString()}). Strategy needs at least ${w.minBars} bars (${w.recommendedBars} recommended) — ${w.reason}` };
        }
        if (n < w.recommendedBars) {
            return { level: 'warn', shortText: `⚠ ${n.toLocaleString()}/${w.recommendedBars}b`, tooltip: `Below recommended warmup (${n.toLocaleString()} loaded; min ${w.minBars}, recommended ${w.recommendedBars}) — ${w.reason}` };
        }
        return { level: 'ok', shortText: `Min ${w.minBars} · Rec ${w.recommendedBars}b`, tooltip: `Warmup OK (${n.toLocaleString()} bars loaded · min ${w.minBars}, recommended ${w.recommendedBars}) — ${w.reason}` };
    }

    const api = {
        parseInputsMeta,
        estimateStrategyWarmup,
        evaluateLoadedBars,
    };
    if (root) root.TVWarmupEstimator = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
