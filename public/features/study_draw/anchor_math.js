/**
 * Pure bar-index, gap-safe median step, viewport culling, and O(1) ring buffer math
 * for TVStudyDraw. Zero DOM or TradingView globals (Node unit-testable).
 */
(function (root) {
    'use strict';

    function normalizeSec(t) {
        var n = Number(t);
        if (!Number.isFinite(n) || n <= 0) return 0;
        return Math.abs(n) >= 1e10 ? Math.floor(n / 1000) : Math.floor(n);
    }

    function itemTimeSec(item) {
        if (!item) return 0;
        var raw = (item.value && item.value.length) ? item.value[0] : (item.time !== undefined ? item.time : 0);
        return normalizeSec(raw);
    }

    function itemIndex(item, fallback) {
        if (item && Number.isFinite(item.index)) return item.index;
        return fallback;
    }

    function computeMedianBarStepSec(source, sampleCount) {
        var arr = Array.isArray(source) ? source : [];
        var n = arr.length;
        if (n < 2) return 60;
        var maxSamples = Math.max(4, Math.min(sampleCount || 32, n - 1));
        var start = n - 1 - maxSamples;
        var deltas = [];
        for (var i = start; i < n - 1; i++) {
            var t0 = typeof arr[i] === 'number' ? normalizeSec(arr[i]) : itemTimeSec(arr[i]);
            var t1 = typeof arr[i + 1] === 'number' ? normalizeSec(arr[i + 1]) : itemTimeSec(arr[i + 1]);
            var d = t1 - t0;
            if (d > 0 && Number.isFinite(d)) deltas.push(d);
        }
        if (!deltas.length) return 60;
        deltas.sort(function (a, b) { return a - b; });
        var mid = deltas.length >> 1;
        var med = (deltas.length & 1) ? deltas[mid] : Math.round((deltas[mid - 1] + deltas[mid]) / 2);
        return med > 0 ? med : 60;
    }

    function binarySearchBarIndex(items, targetSec, opts) {
        var n = items ? items.length : 0;
        var t = normalizeSec(targetSec);
        if (!n || !t) return NaN;
        var o = opts || {};
        var firstSec = itemTimeSec(items[0]);
        var lastSec = itemTimeSec(items[n - 1]);
        var firstIdx = itemIndex(items[0], 0);
        var lastIdx = itemIndex(items[n - 1], n - 1);

        if (t <= firstSec) {
            if (t === firstSec) return firstIdx;
            var stepL = o.stepSec > 0 ? o.stepSec : computeMedianBarStepSec(items, 32);
            var back = Math.min(50000, (firstSec - t) / stepL);
            return firstIdx - back;
        }
        if (t >= lastSec) {
            if (t === lastSec) return lastIdx;
            var stepR = o.stepSec > 0 ? o.stepSec : computeMedianBarStepSec(items, 32);
            var fwd = Math.min(50000, (t - lastSec) / stepR);
            return lastIdx + fwd;
        }

        var lo = 0, hi = n - 1;
        while (lo <= hi) {
            var mid = (lo + hi) >> 1;
            var mSec = itemTimeSec(items[mid]);
            if (mSec === t) return itemIndex(items[mid], mid);
            if (mSec < t) lo = mid + 1;
            else hi = mid - 1;
        }

        // Between hi (left) and lo (right)
        var leftSec = itemTimeSec(items[hi]);
        var rightSec = itemTimeSec(items[lo]);
        var leftIdx = itemIndex(items[hi], hi);
        var rightIdx = itemIndex(items[lo], lo);
        if (o.interpolate && rightSec > leftSec) {
            var frac = (t - leftSec) / (rightSec - leftSec);
            return leftIdx + frac * (rightIdx - leftIdx);
        }
        if (o.snap === 'left') return leftIdx;
        if (o.snap === 'right') return rightIdx;
        return (t - leftSec) <= (rightSec - t) ? leftIdx : rightIdx;
    }

    function resolveAnchorIndex(anchor, items, stepSec, lastIdx, lastSec) {
        if (!anchor) return NaN;
        if (Number.isFinite(anchor.relIdx)) return lastIdx + anchor.relIdx;
        if (Number.isFinite(anchor.barOffset) && !anchor.time) return lastIdx + anchor.barOffset;
        if (Number.isFinite(anchor.idx)) return anchor.idx;
        if (anchor.time) {
            var base = binarySearchBarIndex(items, anchor.time, {
                stepSec: stepSec,
                interpolate: !!anchor.interpolate,
                snap: anchor.snap
            });
            if (!Number.isFinite(base)) return NaN;
            return Number.isFinite(anchor.barOffset) ? base + anchor.barOffset : base;
        }
        if (anchor.atLast) return lastIdx + (Number(anchor.barOffset) || 0);
        return NaN;
    }

    function resolveAnchorPair(t1, off1, t2, off2, items, stepSec, lastIdx, lastSec) {
        var i1 = Number.isFinite(t1) && t1 > 0
            ? binarySearchBarIndex(items, t1, { stepSec: stepSec }) + (Number(off1) || 0)
            : (lastIdx + (Number(off1) || 0));
        var i2 = Number.isFinite(t2) && t2 > 0
            ? binarySearchBarIndex(items, t2, { stepSec: stepSec }) + (Number(off2) || 0)
            : (lastIdx + (Number(off2) || 0));
        if (!Number.isFinite(i1) || !Number.isFinite(i2)) return null;
        return { i1: i1, i2: i2 };
    }

    function isRangeVisible(minIdx, maxIdx, visFrom, visTo, pad) {
        var p = Number.isFinite(pad) ? pad : 2;
        if (!Number.isFinite(minIdx) || !Number.isFinite(maxIdx)) {
            if (minIdx === -Infinity && maxIdx === Infinity) return true;
            if (minIdx === -Infinity) return maxIdx >= visFrom - p;
            if (maxIdx === Infinity) return minIdx <= visTo + p;
            return false;
        }
        var lo = minIdx <= maxIdx ? minIdx : maxIdx;
        var hi = minIdx <= maxIdx ? maxIdx : minIdx;
        return hi >= visFrom - p && lo <= visTo + p;
    }

    function clampCoord(v, limit) {
        var lim = Number.isFinite(limit) && limit > 0 ? limit : 16000;
        if (!Number.isFinite(v)) return NaN;
        if (v > lim) return lim;
        if (v < -lim) return -lim;
        return v;
    }

    function normResolution(res) {
        var s = String(res || '').toUpperCase().trim();
        if (!s) return '';
        if (s === 'D' || s === '1D') return '1D';
        if (s === 'W' || s === '1W') return '1W';
        if (s === 'M' || s === '1M') return '1M';
        return s;
    }

    function normSymbol(sym) {
        var s = String(sym || '').toUpperCase().trim();
        if (!s) return '';
        var idx = s.indexOf(':');
        return idx >= 0 ? s.slice(idx + 1) : s;
    }

    function getLineDash(style) {
        if (style === 1 || style === 'dotted' || style === 'DOTTED') return [2, 3];
        if (style === 2 || style === 'dashed' || style === 'DASHED') return [6, 4];
        return [];
    }

    function parseColorAlpha(color, fallbackAlpha) {
        if (!color) return 'rgba(128,128,128,' + (fallbackAlpha !== undefined ? fallbackAlpha : 1) + ')';
        return String(color);
    }

    // Binary search helper for scenes sorted ascending by _maxTimeSec
    function lowerBoundMaxTime(arr, minTimeSec) {
        var lo = 0, hi = arr.length;
        while (lo < hi) {
            var mid = (lo + hi) >> 1;
            var mt = arr[mid]._maxTimeSec;
            if (mt !== Infinity && mt < minTimeSec) lo = mid + 1;
            else hi = mid;
        }
        return lo;
    }

    // Fixed-capacity O(1) ring buffer for indicator numeric histories (ATR, TR, OHLC)
    function createRingBuffer(capacity) {
        var cap = Math.max(2, Math.floor(Number(capacity) || 256));
        var buf = new Float64Array(cap);
        var head = 0;
        var count = 0;
        return {
            capacity: cap,
            push: function (v) {
                buf[head] = Number(v);
                head = (head + 1) % cap;
                if (count < cap) count++;
            },
            get: function (barsBack) {
                var b = Math.floor(Number(barsBack) || 0);
                if (b < 0 || b >= count) return NaN;
                var idx = (head - 1 - b + cap) % cap;
                return buf[idx];
            },
            length: function () { return count; },
            clear: function () { head = 0; count = 0; buf.fill(0); }
        };
    }

    var api = {
        normalizeSec: normalizeSec,
        itemTimeSec: itemTimeSec,
        itemIndex: itemIndex,
        computeMedianBarStepSec: computeMedianBarStepSec,
        binarySearchBarIndex: binarySearchBarIndex,
        resolveAnchorIndex: resolveAnchorIndex,
        resolveAnchorPair: resolveAnchorPair,
        isRangeVisible: isRangeVisible,
        clampCoord: clampCoord,
        normResolution: normResolution,
        normSymbol: normSymbol,
        getLineDash: getLineDash,
        parseColorAlpha: parseColorAlpha,
        lowerBoundMaxTime: lowerBoundMaxTime,
        createRingBuffer: createRingBuffer
    };

    if (root) root.TVStudyDrawMath = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
