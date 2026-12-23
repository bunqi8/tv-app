/**
 * Headless PineJS Shim & Local Custom-Script Runner
 * -------------------------------------------------
 * Runs any user-added local TradingView JS indicator/strategy (from `tv_local_indicators`
 * or `window.TVLocalStore`) identically over arbitrary OHLCV arrays — e.g. ALL cached
 * bars from `TVBarCache` (2011 -> 2026) — without requiring TradingView to render them
 * on canvas and without committing custom scripts to git.
 *
 * Pure JS (zero DOM dependencies): runs cleanly in browser AND `node --test`.
 */
(function (root) {
    'use strict';

    function isFiniteNum(v) {
        return typeof v === 'number' && Number.isFinite(v);
    }

    function nz(v, rep = 0) {
        const n = Number(v);
        return Number.isFinite(n) ? n : rep;
    }

    function na(v) {
        return v === null || v === undefined || !Number.isFinite(Number(v));
    }

    function createPineContext(bars, ringCap = 512, symMeta = null) {
        const cap = Math.max(16, Math.floor(Number(ringCap) || 512));
        const unlimCap = Math.max(cap, 4096);
        const vars = [];
        let varCursor = 0;
        let curIdx = 0;

        const ctx = {
            symbol: { index: 0, time: 0, info: symMeta?.info || null, ticker: String(symMeta?.ticker || ''), isLastBar: false },
            _bars: bars,
            _barOffset: 0,
            _evalSeq: 0,
            _resetBar(i, isLast = false) {
                curIdx = i;
                varCursor = 0;
                ctx._evalSeq += 1;
                ctx.symbol.index = i;
                ctx.symbol.isLastBar = Boolean(isLast);
                const local = bars[i - ctx._barOffset];
                ctx.symbol.time = local ? Number(local.time || 0) : 0;
            },
            _setWindow(nextBars, offset) {
                bars = nextBars;
                ctx._bars = nextBars;
                ctx._barOffset = offset;
            },
            _allocVar(initialVal, slotCap) {
                const slot = varCursor++;
                let v = vars[slot];
                if (!v || v._cap < slotCap) {
                    const ring = new Float64Array(slotCap);
                    ring.fill(NaN);
                    const idxs = new Int32Array(slotCap);
                    idxs.fill(-1);
                    v = {
                        _cap: slotCap,
                        _ring: ring,
                        _idxs: idxs,
                        get(offset = 0) {
                            const off = Math.max(0, Math.floor(Number(offset) || 0));
                            if (off >= slotCap) return NaN;
                            const target = curIdx - off;
                            if (target < 0) return NaN;
                            const pos = target % slotCap;
                            return idxs[pos] === target ? ring[pos] : NaN;
                        },
                        set(val) {
                            const pos = curIdx % slotCap;
                            ring[pos] = Number(val);
                            idxs[pos] = curIdx;
                            return val;
                        },
                    };
                    vars[slot] = v;
                }
                const pos = curIdx % v._cap;
                v._ring[pos] = Number(initialVal);
                v._idxs[pos] = curIdx;
                return v;
            },
            new_var(initialVal) { return ctx._allocVar(initialVal, cap); },
            new_unlimited_var(initialVal) { return ctx._allocVar(initialVal, unlimCap); },
        };
        return ctx;
    }

    function makeSeriesKey(fnName, slot) {
        return `${fnName}_${slot}`;
    }

    function createPineJS() {
        // Per-context memoized state for stateful indicators (ema, rma, sma, etc.)
        const stateByCtx = new WeakMap();
        function getState(ctx) {
            let st = stateByCtx.get(ctx);
            if (!st) {
                st = { ema: new Map(), rma: new Map(), sma: new Map(), barCursor: 0, lastBarIdx: -1, lastEvalSeq: -1 };
                stateByCtx.set(ctx, st);
            }
            if (st.lastBarIdx !== ctx.symbol.index || st.lastEvalSeq !== ctx._evalSeq) {
                st.lastBarIdx = ctx.symbol.index;
                st.lastEvalSeq = ctx._evalSeq;
                st.barCursor = 0;
            }
            return st;
        }
        function curBar(ctx) {
            return (ctx && ctx._bars && ctx._bars[ctx.symbol.index - (ctx._barOffset || 0)]) || null;
        }
        function readSeries(src, off = 0, ctx = null) {
            if (src && typeof src.get === 'function') return Number(src.get(off));
            if (off === 0 && typeof src === 'number') return src;
            if (ctx && ctx._bars) {
                const b = ctx._bars[ctx.symbol.index - (ctx._barOffset || 0) - off];
                return b ? Number(b.close) : NaN;
            }
            return NaN;
        }

        const Std = {
            n: (ctx) => (ctx && ctx.symbol ? Number(ctx.symbol.index || 0) : NaN),
            time: (ctx) => { const b = curBar(ctx); return b ? Number(b.time) : NaN; },
            open: (ctx) => { const b = curBar(ctx); return b ? Number(b.open) : NaN; },
            high: (ctx) => { const b = curBar(ctx); return b ? Number(b.high) : NaN; },
            low: (ctx) => { const b = curBar(ctx); return b ? Number(b.low) : NaN; },
            close: (ctx) => { const b = curBar(ctx); return b ? Number(b.close) : NaN; },
            volume: (ctx) => { const b = curBar(ctx); return b ? Number(b.volume || 0) : NaN; },
            hl2: (ctx) => { const b = curBar(ctx); return b ? (Number(b.high) + Number(b.low)) / 2 : NaN; },
            hlc3: (ctx) => { const b = curBar(ctx); return b ? (Number(b.high) + Number(b.low) + Number(b.close)) / 3 : NaN; },
            ohlc4: (ctx) => { const b = curBar(ctx); return b ? (Number(b.open) + Number(b.high) + Number(b.low) + Number(b.close)) / 4 : NaN; },
            hlcc4: (ctx) => { const b = curBar(ctx); return b ? (Number(b.high) + Number(b.low) + 2 * Number(b.close)) / 4 : NaN; },
            nz, na,
            isNumber: (v) => isFiniteNum(v),
            eq: (a, b) => a === b,
            neq: (a, b) => a !== b,
            max: Math.max, min: Math.min, abs: Math.abs, sign: Math.sign,
            floor: Math.floor, ceil: Math.ceil, round: Math.round,
            pow: Math.pow, sqrt: Math.sqrt, log: Math.log, exp: Math.exp,
            sma(src, len, ctx) {
                const n = Math.max(1, Math.floor(Number(len) || 1));
                let sum = 0;
                for (let i = 0; i < n; i++) {
                    const v = readSeries(src, i, ctx);
                    if (!Number.isFinite(v)) return NaN;
                    sum += v;
                }
                return sum / n;
            },
            ema(src, len, ctx) {
                const n = Math.max(1, Math.floor(Number(len) || 1));
                const st = getState(ctx);
                const k = makeSeriesKey('ema', st.barCursor++);
                const val = readSeries(src, 0, ctx);
                if (!Number.isFinite(val)) return NaN;
                let s = st.ema.get(k);
                if (!s) {
                    s = { prev: NaN, seedSum: 0, seedCnt: 0, lastIdx: -1, snapPrev: NaN, snapSeedSum: 0, snapSeedCnt: 0 };
                    st.ema.set(k, s);
                }
                // Roll back cleanly on same-bar re-evaluation (intrabar tick parity with TradingView)
                if (s.lastIdx === ctx.symbol.index) {
                    s.prev = s.snapPrev; s.seedSum = s.snapSeedSum; s.seedCnt = s.snapSeedCnt;
                } else {
                    s.snapPrev = s.prev; s.snapSeedSum = s.seedSum; s.snapSeedCnt = s.seedCnt;
                    s.lastIdx = ctx.symbol.index;
                }
                if (!Number.isFinite(s.prev)) {
                    // Exact TradingView SMA seed over the first `n` finite samples
                    s.seedSum += val;
                    s.seedCnt += 1;
                    if (s.seedCnt < n) return NaN;
                    s.prev = s.seedSum / n;
                    return s.prev;
                }
                const alpha = 2 / (n + 1);
                s.prev = alpha * val + (1 - alpha) * s.prev;
                return s.prev;
            },
            rma(src, len, ctx) {
                const n = Math.max(1, Math.floor(Number(len) || 1));
                const st = getState(ctx);
                const k = makeSeriesKey('rma', st.barCursor++);
                const val = readSeries(src, 0, ctx);
                if (!Number.isFinite(val)) return NaN;
                let s = st.rma.get(k);
                if (!s) {
                    s = { prev: NaN, seedSum: 0, seedCnt: 0, lastIdx: -1, snapPrev: NaN, snapSeedSum: 0, snapSeedCnt: 0 };
                    st.rma.set(k, s);
                }
                if (s.lastIdx === ctx.symbol.index) {
                    s.prev = s.snapPrev; s.seedSum = s.snapSeedSum; s.seedCnt = s.snapSeedCnt;
                } else {
                    s.snapPrev = s.prev; s.snapSeedSum = s.seedSum; s.snapSeedCnt = s.seedCnt;
                    s.lastIdx = ctx.symbol.index;
                }
                if (!Number.isFinite(s.prev)) {
                    s.seedSum += val;
                    s.seedCnt += 1;
                    if (s.seedCnt < n) return NaN;
                    s.prev = s.seedSum / n;
                    return s.prev;
                }
                const alpha = 1 / n;
                s.prev = alpha * val + (1 - alpha) * s.prev;
                return s.prev;
            },
            wma(src, len, ctx) {
                const n = Math.max(1, Math.floor(Number(len) || 1));
                let norm = 0, sum = 0;
                for (let i = 0; i < n; i++) {
                    const v = readSeries(src, i, ctx);
                    if (!Number.isFinite(v)) return NaN;
                    const w = n - i;
                    sum += v * w;
                    norm += w;
                }
                return sum / norm;
            },
            highest(src, len, ctx) {
                const n = Math.max(1, Math.floor(Number(len) || 1));
                let best = -Infinity;
                for (let i = 0; i < n; i++) {
                    const v = readSeries(src, i, ctx);
                    if (Number.isFinite(v) && v > best) best = v;
                }
                return best === -Infinity ? NaN : best;
            },
            lowest(src, len, ctx) {
                const n = Math.max(1, Math.floor(Number(len) || 1));
                let best = Infinity;
                for (let i = 0; i < n; i++) {
                    const v = readSeries(src, i, ctx);
                    if (Number.isFinite(v) && v < best) best = v;
                }
                return best === Infinity ? NaN : best;
            },
            tr(handleNa, ctx) {
                const c = curBar(ctx);
                const p = ctx && ctx._bars ? ctx._bars[ctx.symbol.index - (ctx._barOffset || 0) - 1] : null;
                if (!c) return NaN;
                const h = Number(c.high), l = Number(c.low);
                if (!p) return handleNa ? (h - l) : NaN;
                const pc = Number(p.close);
                return Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
            },
            atr(len, ctx) {
                const trVal = Std.tr(true, ctx);
                const trVar = ctx.new_var(trVal);
                return Std.rma(trVar, len, ctx);
            },
            stdev(src, len, ctx) {
                const mean = Std.sma(src, len, ctx);
                if (!Number.isFinite(mean)) return NaN;
                const n = Math.max(1, Math.floor(Number(len) || 1));
                let sq = 0;
                for (let i = 0; i < n; i++) {
                    const d = readSeries(src, i, ctx) - mean;
                    sq += d * d;
                }
                return Math.sqrt(sq / n);
            },
            change(src, len = 1, ctx = null) {
                const n = Math.max(1, Math.floor(Number(len) || 1));
                return readSeries(src, 0, ctx) - readSeries(src, n, ctx);
            },
            crossover(a, b, ctx) {
                return readSeries(a, 1, ctx) <= readSeries(b, 1, ctx) && readSeries(a, 0, ctx) > readSeries(b, 0, ctx);
            },
            crossunder(a, b, ctx) {
                return readSeries(a, 1, ctx) >= readSeries(b, 1, ctx) && readSeries(a, 0, ctx) < readSeries(b, 0, ctx);
            },
            rising(src, len, ctx) {
                const n = Math.max(1, Math.floor(Number(len) || 1));
                const cur = readSeries(src, 0, ctx);
                for (let i = 1; i <= n; i++) { if (!(cur > readSeries(src, i, ctx))) return false; }
                return true;
            },
            falling(src, len, ctx) {
                const n = Math.max(1, Math.floor(Number(len) || 1));
                const cur = readSeries(src, 0, ctx);
                for (let i = 1; i <= n; i++) { if (!(cur < readSeries(src, i, ctx))) return false; }
                return true;
            },
            fixnan(src, ctx) {
                for (let i = 0; i < 500; i++) {
                    const v = readSeries(src, i, ctx);
                    if (Number.isFinite(v)) return v;
                }
                return NaN;
            },
            hour: (ctx) => { const b = curBar(ctx); return b ? new Date(Number(b.time)).getUTCHours() : NaN; },
            minute: (ctx) => { const b = curBar(ctx); return b ? new Date(Number(b.time)).getUTCMinutes() : NaN; },
            dayofweek: (ctx) => { const b = curBar(ctx); return b ? new Date(Number(b.time)).getUTCDay() + 1 : NaN; },
            dayofmonth: (ctx) => { const b = curBar(ctx); return b ? new Date(Number(b.time)).getUTCDate() : NaN; },
            month: (ctx) => { const b = curBar(ctx); return b ? new Date(Number(b.time)).getUTCMonth() + 1 : NaN; },
            year: (ctx) => { const b = curBar(ctx); return b ? new Date(Number(b.time)).getUTCFullYear() : NaN; },
        };

        return { Std };
    }

    function cleanName(raw) {
        return String(raw || '').replace(/\s*\([vV]?\d+(\.\d+)*\)/i, '').trim().toLowerCase();
    }

    function findLocalScriptSource(strategyName) {
        const target = cleanName(strategyName);
        if (!target) return null;
        let stored = null;
        try {
            if (root.TVLocalStore && typeof root.TVLocalStore.getIndicators === 'function') {
                stored = root.TVLocalStore.getIndicators();
            } else if (root.localStorage) {
                stored = JSON.parse(root.localStorage.getItem('tv_local_indicators') || '{}');
            }
        } catch (_) { stored = null; }
        if (!stored || typeof stored !== 'object') return null;
        for (const k of Object.keys(stored)) {
            const code = stored[k];
            if (!code || typeof code !== 'string') continue;
            if (cleanName(k) === target) return code;
            const mName = code.match(/name\s*:\s*["']([^"']+)["']/);
            if (mName && cleanName(mName[1]) === target) return code;
            const mDesc = code.match(/description\s*:\s*["']([^"']+)["']/);
            if (mDesc && cleanName(mDesc[1]) === target) return code;
            const mShort = code.match(/shortDescription\s*:\s*["']([^"']+)["']/);
            if (mShort && cleanName(mShort[1]) === target) return code;
        }
        return null;
    }

    function extractInputsLiteral(code) {
        const src = String(code || '');
        const m = /\binputs\s*:\s*\[/.exec(src);
        if (!m) return null;
        const start = m.index + m[0].length - 1;
        let depth = 0, quote = '', esc = false, lineC = false, blockC = false;
        for (let i = start; i < src.length; i++) {
            const ch = src[i], nx = src[i + 1];
            if (lineC) { if (ch === '\n') lineC = false; continue; }
            if (blockC) { if (ch === '*' && nx === '/') { blockC = false; i++; } continue; }
            if (quote) {
                if (esc) { esc = false; continue; }
                if (ch === '\\') { esc = true; continue; }
                if (ch === quote) quote = '';
                continue;
            }
            if (ch === '/' && nx === '/') { lineC = true; i++; continue; }
            if (ch === '/' && nx === '*') { blockC = true; i++; continue; }
            if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
            if (ch === '[') depth++;
            else if (ch === ']') { depth--; if (depth === 0) return src.slice(start, i + 1); }
        }
        return null;
    }

    function parseScriptInputsMeta(code, opts = {}) {
        const src = String(code || '');
        if (!src) return [];
        let raw = null;
        try {
            const obj = compileScript(src, createPineJS());
            if (obj && obj.metainfo && Array.isArray(obj.metainfo.inputs)) raw = obj.metainfo.inputs;
        } catch (_) {}
        if (!raw) {
            try {
                const lit = extractInputsLiteral(src);
                if (lit) {
                    const arr = Function(`"use strict"; return (${lit});`)();
                    if (Array.isArray(arr)) raw = arr;
                }
            } catch (_) {}
        }
        if (!Array.isArray(raw)) return [];
        return raw.filter((x) => x && x.id && (!opts.excludeHidden || !x.isHidden) && (
            x.type === 'integer' || x.type === 'float' || x.type === 'bool' ||
            x.type === 'text' || Array.isArray(x.options) || x.defval !== undefined
        ));
    }

    function compileScript(code, PineJS) {
        if (!code || typeof code !== 'string') return null;
        const factory = new Function('PineJS', `return (${code});`);
        const obj = factory(PineJS);
        if (!obj || typeof obj.constructor !== 'function') return null;
        return obj;
    }

    function runScriptObjectOnBars(scriptObj, PineJS, bars, opts = {}) {
        const list = Array.isArray(bars) ? bars : [];
        if (!scriptObj || !list.length) return { ok: false, signals: [], barsCount: 0, error: 'Missing script or bars' };
        const inst = new scriptObj.constructor();
        if (typeof inst.init !== 'function' || typeof inst.main !== 'function') {
            return { ok: false, signals: [], barsCount: 0, error: 'Script missing init()/main()' };
        }
        const inputs = (scriptObj.metainfo && Array.isArray(scriptObj.metainfo.inputs)) ? scriptObj.metainfo.inputs : [];
        const overrides = opts.inputs || {};
        const getInput = (idx) => {
            const spec = inputs[idx];
            if (spec && Object.prototype.hasOwnProperty.call(overrides, spec.id)) return overrides[spec.id];
            if (spec && Object.prototype.hasOwnProperty.call(overrides, idx)) return overrides[idx];
            return spec ? spec.defval : undefined;
        };

        const sym = String(opts.symbol || '');
        const ctx = createPineContext(list, opts.ringCap || 512, { ticker: sym, info: opts.symbolInfo || null });
        inst.init(ctx, getInput);
        const signals = [];
        const hasSignalsFn = typeof inst.signals === 'function';

        for (let i = 0; i < list.length; i++) {
            const bar = list[i];
            if (!bar) continue;
            const isForming = Boolean(opts.markLastBarForming && i === list.length - 1);
            ctx._resetBar(i, isForming);
            const mainOut = inst.main(ctx, getInput);
            if (!hasSignalsFn) continue;
            const barState = { closed: !isForming, isLastBar: isForming, isForming, isConfirmedClose: !isForming, barTime: Number(bar.time || 0) };
            const raw = inst.signals(bar, ctx, getInput, mainOut, barState);
            const arr = Array.isArray(raw) ? raw : (raw ? [raw] : []);
            for (let j = 0; j < arr.length; j++) {
                const s = arr[j];
                if (!s || !s.action) continue;
                signals.push({
                    time: Number(s.time || bar.time || 0),
                    action: String(s.action).toUpperCase().trim(),
                    chainId: String(s.chainId || '').trim(),
                    tag: String(s.tag || '').trim(),
                    price: Number(s.price || bar.close || 0),
                    open: Number(bar.open || bar.close || 0),
                    high: Number(bar.high || bar.close || 0),
                    low: Number(bar.low || bar.close || 0),
                    close: Number(bar.close || 0),
                    qty: Number(s.qty || 0),
                    sl: Number(s.sl || 0),
                    tp: Number(s.tp || 0),
                    beTrigger: Number(s.beTrigger || 0),
                    replaceChain: Boolean(s.replaceChain),
                    trigger: String(s.trigger || '').trim(),
                    tpR: Number(s.tpR || 0),
                    slMode: String(s.slMode || ''),
                    symbol: sym,
                });
            }
        }
        return {
            ok: true,
            name: String(scriptObj.name || (scriptObj.metainfo && scriptObj.metainfo.description) || 'Strategy'),
            signals,
            barsCount: list.length,
            rangeStartMs: Number(list[0].time || 0),
            rangeEndMs: Number(list[list.length - 1].time || 0),
            hasSignalsFn,
        };
    }

    function runScriptOnBars(strategyName, bars, opts = {}) {
        const code = opts.code || findLocalScriptSource(strategyName);
        if (!code) return { ok: false, signals: [], barsCount: 0, error: `Local script "${strategyName}" not found in browser storage` };
        try {
            const PineJS = createPineJS();
            const obj = compileScript(code, PineJS);
            if (!obj) return { ok: false, signals: [], barsCount: 0, error: `Could not compile "${strategyName}"` };
            return runScriptObjectOnBars(obj, PineJS, bars, opts);
        } catch (err) {
            return { ok: false, signals: [], barsCount: 0, error: String((err && err.message) || err) };
        }
    }

    async function runScriptOnBarsAsync(strategyName, bars, opts = {}) {
        const list = Array.isArray(bars) ? bars : [];
        const code = opts.code || findLocalScriptSource(strategyName);
        if (!code) return { ok: false, signals: [], barsCount: 0, error: `Local script "${strategyName}" not found in browser storage` };
        if (!list.length) return { ok: false, signals: [], barsCount: 0, error: 'No bars provided' };
        let scriptObj, PineJS, inst, ctx, inputs, overrides, getInput;
        try {
            PineJS = createPineJS();
            scriptObj = compileScript(code, PineJS);
            if (!scriptObj) return { ok: false, signals: [], barsCount: 0, error: `Could not compile "${strategyName}"` };
            inst = new scriptObj.constructor();
            if (typeof inst.init !== 'function' || typeof inst.main !== 'function') {
                return { ok: false, signals: [], barsCount: 0, error: 'Script missing init()/main()' };
            }
            inputs = (scriptObj.metainfo && Array.isArray(scriptObj.metainfo.inputs)) ? scriptObj.metainfo.inputs : [];
            overrides = opts.inputs || {};
            getInput = (idx) => {
                const spec = inputs[idx];
                if (spec && Object.prototype.hasOwnProperty.call(overrides, spec.id)) return overrides[spec.id];
                if (spec && Object.prototype.hasOwnProperty.call(overrides, idx)) return overrides[idx];
                return spec ? spec.defval : undefined;
            };
            ctx = createPineContext(list, opts.ringCap || 512, { ticker: String(opts.symbol || ''), info: opts.symbolInfo || null });
            inst.init(ctx, getInput);
        } catch (err) {
            return { ok: false, signals: [], barsCount: 0, error: String((err && err.message) || err) };
        }
        const chunkSize = Math.max(2000, Number(opts.chunkSize || 12000));
        const hasSignalsFn = typeof inst.signals === 'function';
        const sym = String(opts.symbol || '');
        const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
        const signals = [];
        const tpOv = (opts.tpPolicy?.tpMode === 'manual' || opts.tpPolicy?.slMode === 'manual' || opts.tpPolicy?.coverFeesInTp) ? root.TVChainTpOverride?.createBarTpOverride?.(opts.tpPolicy, opts.feeCtx || null) : null;
        try {
            for (let start = 0; start < list.length; start += chunkSize) {
                if (typeof opts.shouldCancel === 'function' && opts.shouldCancel()) return { ok: false, cancelled: true, signals: [], barsCount: 0 };
                const end = Math.min(list.length, start + chunkSize);
                for (let i = start; i < end; i++) {
                    const bar = list[i];
                    if (!bar) continue;
                    const isForming = Boolean(opts.markLastBarForming && i === list.length - 1);
                    ctx._resetBar(i, isForming);
                    const mainOut = inst.main(ctx, getInput);
                    if (!hasSignalsFn) continue;
                    const barState = { closed: !isForming, isLastBar: isForming, isForming, isConfirmedClose: !isForming, barTime: Number(bar.time || 0) };
                    const raw = inst.signals(bar, ctx, getInput, mainOut, barState);
                    const arr = Array.isArray(raw) ? raw : (raw ? [raw] : []);
                    const barDst = tpOv ? [] : signals;
                    for (let j = 0; j < arr.length; j++) {
                        const s = arr[j];
                        if (!s || !s.action) continue;
                        barDst.push({
                            time: Number(s.time || bar.time || 0), action: String(s.action).toUpperCase().trim(),
                            chainId: String(s.chainId || '').trim(), tag: String(s.tag || '').trim(),
                            price: Number(s.price || bar.close || 0), open: Number(bar.open || bar.close || 0),
                            high: Number(bar.high || bar.close || 0), low: Number(bar.low || bar.close || 0),
                            close: Number(bar.close || 0), qty: Number(s.qty || 0), sl: Number(s.sl || 0),
                            tp: Number(s.tp || 0), beTrigger: Number(s.beTrigger || 0), replaceChain: Boolean(s.replaceChain),
                            trigger: String(s.trigger || '').trim(), tpR: Number(s.tpR || 0), slMode: String(s.slMode || ''), symbol: sym,
                        });
                    }
                    if (tpOv) {
                        const eff = tpOv.onBar(bar, barDst, i);
                        for (let m = 0; m < eff.length; m++) signals.push(eff[m]);
                    }
                }
                if (onProgress) onProgress(Math.round((end / list.length) * 100), end, list.length);
                if (end < list.length) await new Promise((r) => setTimeout(r, 0));
            }
            return {
                ok: true, name: String(scriptObj.name || (scriptObj.metainfo && scriptObj.metainfo.description) || 'Strategy'),
                signals, barsCount: list.length, rangeStartMs: Number(list[0].time || 0),
                rangeEndMs: Number(list[list.length - 1].time || 0), hasSignalsFn,
            };
        } catch (err) {
            return { ok: false, signals: [], barsCount: 0, error: String((err && err.message) || err) };
        }
    }

    function createStreamEvaluator(strategyName, opts = {}) {
        const code = opts.code || findLocalScriptSource(strategyName);
        if (!code) return { ok: false, error: `Local script "${strategyName}" not found in browser storage` };
        const ringCap = Math.max(16, Math.floor(Number(opts.ringCap || 512)));
        let scriptObj, PineJS, inst, ctx, inputs, overrides, getInput;
        try {
            PineJS = createPineJS();
            scriptObj = compileScript(code, PineJS);
            if (!scriptObj) return { ok: false, error: `Could not compile "${strategyName}"` };
            inst = new scriptObj.constructor();
            if (typeof inst.init !== 'function' || typeof inst.main !== 'function') return { ok: false, error: 'Script missing init()/main()' };
            inputs = (scriptObj.metainfo && Array.isArray(scriptObj.metainfo.inputs)) ? scriptObj.metainfo.inputs : [];
            overrides = opts.inputs || {};
            getInput = (idx) => {
                const spec = inputs[idx];
                if (spec && Object.prototype.hasOwnProperty.call(overrides, spec.id)) return overrides[spec.id];
                if (spec && Object.prototype.hasOwnProperty.call(overrides, idx)) return overrides[idx];
                return spec ? spec.defval : undefined;
            };
            ctx = createPineContext([], ringCap, { ticker: String(opts.symbol || ''), info: opts.symbolInfo || null });
            inst.init(ctx, getInput);
        } catch (err) {
            return { ok: false, error: String((err && err.message) || err) };
        }
        const hasSignalsFn = typeof inst.signals === 'function';
        const sym = String(opts.symbol || '');
        const signals = [];
        const tpOv = (opts.tpPolicy?.tpMode === 'manual' || opts.tpPolicy?.slMode === 'manual' || opts.tpPolicy?.coverFeesInTp) ? root.TVChainTpOverride?.createBarTpOverride?.(opts.tpPolicy, opts.feeCtx || null) : null;
        let tail = [], globalIdx = 0, lastSeenTime = 0, rangeStartMs = 0, rangeEndMs = 0;
        const chunkYield = Math.max(2000, Number(opts.chunkSize || 12000));
        return {
            ok: true,
            hasSignalsFn,
            name: String(scriptObj.name || (scriptObj.metainfo && scriptObj.metainfo.description) || 'Strategy'),
            async feedChunk(rawBars, onSubProgress, shouldCancel) {
                if (typeof shouldCancel === 'function' && shouldCancel()) return -1;
                const fresh = (Array.isArray(rawBars) ? rawBars : []).filter((b) => b && Number(b.time || 0) > lastSeenTime);
                if (!fresh.length) return 0;
                const prefixLen = tail.length;
                const baseOff = globalIdx - prefixLen;
                const winBars = prefixLen ? tail.concat(fresh) : fresh;
                ctx._setWindow(winBars, baseOff);
                for (let s = 0; s < fresh.length; s += chunkYield) {
                    if (typeof shouldCancel === 'function' && shouldCancel()) return -1;
                    const e = Math.min(fresh.length, s + chunkYield);
                    for (let j = s; j < e; j++) {
                        const bar = fresh[j];
                        const curIdx = globalIdx++;
                        ctx._resetBar(curIdx, false);
                        const mainOut = inst.main(ctx, getInput);
                        if (!hasSignalsFn) continue;
                        const barState = { closed: true, isLastBar: false, isForming: false, isConfirmedClose: true, barTime: Number(bar.time || 0) };
                        const raw = inst.signals(bar, ctx, getInput, mainOut, barState);
                        const arr = Array.isArray(raw) ? raw : (raw ? [raw] : []);
                        const barDst = tpOv ? [] : signals;
                        for (let k = 0; k < arr.length; k++) {
                            const sg = arr[k];
                            if (!sg || !sg.action) continue;
                            barDst.push({
                                time: Number(sg.time || bar.time || 0), action: String(sg.action).toUpperCase().trim(),
                                chainId: String(sg.chainId || '').trim(), tag: String(sg.tag || '').trim(),
                                price: Number(sg.price || bar.close || 0), open: Number(bar.open || bar.close || 0),
                                high: Number(bar.high || bar.close || 0), low: Number(bar.low || bar.close || 0),
                                close: Number(bar.close || 0), qty: Number(sg.qty || 0), sl: Number(sg.sl || 0),
                                tp: Number(sg.tp || 0), beTrigger: Number(sg.beTrigger || 0), replaceChain: Boolean(sg.replaceChain),
                                trigger: String(sg.trigger || '').trim(), tpR: Number(sg.tpR || 0), slMode: String(sg.slMode || ''), symbol: sym,
                            });
                        }
                        if (tpOv) {
                            const eff = tpOv.onBar(bar, barDst, curIdx);
                            for (let m = 0; m < eff.length; m++) signals.push(eff[m]);
                        }
                    }
                    if (onSubProgress) onSubProgress(e, fresh.length);
                    if (e < fresh.length) await new Promise((r) => setTimeout(r, 0));
                }
                if (!rangeStartMs) rangeStartMs = Number(fresh[0].time || 0);
                rangeEndMs = Number(fresh[fresh.length - 1].time || 0);
                lastSeenTime = rangeEndMs;
                tail = winBars.slice(Math.max(0, winBars.length - ringCap));
                ctx._setWindow(tail, globalIdx - tail.length);
                return fresh.length;
            },
            finish() { return { ok: true, name: String(scriptObj.name || (scriptObj.metainfo && scriptObj.metainfo.description) || 'Strategy'), signals, barsCount: globalIdx, rangeStartMs, rangeEndMs, hasSignalsFn }; },
        };
    }

    const api = {
        createPineJS,
        createPineContext,
        findLocalScriptSource,
        parseScriptInputsMeta,
        compileScript,
        runScriptObjectOnBars,
        runScriptOnBars,
        runScriptOnBarsAsync,
        createStreamEvaluator,
    };
    if (root) root.TVHeadlessPine = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
