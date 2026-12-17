/**
 * Live Real-Time Memory Trend & Subsystem Delta Tracker (features/diagnostics/live_tracker.js)
 * Maintains a fixed O(1) ring buffer of samples while RAM Breakdown is open so live creeps
 * in V8 heap, DOM nodes, canvas surfaces, bar caches, replay buffers, or demo state appear immediately.
 */
(function (global) {
    'use strict';

    const MAX_SAMPLES = 60;
    const _samples = [];
    let _pollTimer = null;
    let _liveEnabled = true;

    function numOrNull(v) {
        const n = Number(v);
        return Number.isFinite(n) ? n : null;
    }

    function round1(v) {
        return Math.round(Number(v || 0) * 10) / 10;
    }

    function buildSample(report, braveTooltipMB) {
        const rd = report?.replayDuck || {};
        const demo = report?.demo || {};
        const cd = report?.canvasDom || {};
        const ce = report?.chartEngine || {};
        const bc = report?.barsCache || {};
        const rec = report?.recorder || {};
        const brave = numOrNull(braveTooltipMB);
        const meas = round1(report?.measurableTotalMB || 0);
        return {
            ts: Date.now(),
            usedMB: numOrNull(report?.sharedV8Heap?.usedMB),
            commMB: numOrNull(report?.sharedV8Heap?.totalMB),
            measurableMB: meas,
            osPrivateMB: (brave && brave > 0) ? round1(brave - meas) : null,
            domNodes: Number(cd.totalNodes || 0),
            canvasMB: round1(cd.canvasRgbaMB || 0),
            canvases: Number(cd.canvases || 0),
            barsTotal: Number(bc.totalBars || 0),
            barsMB: round1(bc.totalMB || 0),
            replayBars: Number(rd.replayTotalBars || 0),
            linesCount: Number(demo.adapters || 0),
            ordersCount: Number(demo.openPositions || 0) + Number(demo.pendingOrders || 0),
            paperHist: Number(demo.paperHistoryItems || 0),
            renderedBars: Number(ce.renderedBars || 0),
            studiesCount: Number(ce.studiesCount || 0),
            lsWrites: Number(rec.lsWrites || 0),
            lsWriteKB: round1(rec.lsWriteKB || 0)
        };
    }

    function recordSample(report, braveTooltipMB = null) {
        if (!report) return null;
        const s = buildSample(report, braveTooltipMB);
        const prev = _samples[_samples.length - 1];
        if (prev && (s.ts - prev.ts) < 900) {
            _samples[_samples.length - 1] = s;
            return s;
        }
        _samples.push(s);
        if (_samples.length > MAX_SAMPLES) {
            _samples.splice(0, _samples.length - MAX_SAMPLES);
        }
        return s;
    }

    function reset() {
        _samples.length = 0;
    }

    function fmtDelta(d, suffix = '') {
        if (d == null || !Number.isFinite(d)) return '0';
        const sign = d > 0 ? '+' : '';
        return `${sign}${d}${suffix}`;
    }

    function buildSparklineSvg(samples) {
        const vals = samples.map(s => s.usedMB).filter(v => v != null);
        if (vals.length < 2) return '';
        const w = 180;
        const h = 26;
        let min = vals[0], max = vals[0];
        for (let i = 1; i < vals.length; i++) {
            if (vals[i] < min) min = vals[i];
            if (vals[i] > max) max = vals[i];
        }
        const span = Math.max(0.5, max - min);
        const pts = vals.map((v, i) => {
            const x = ((i / (vals.length - 1)) * (w - 4) + 2).toFixed(1);
            const y = (h - 3 - ((v - min) / span) * (h - 6)).toFixed(1);
            return `${x},${y}`;
        }).join(' ');
        const growing = vals[vals.length - 1] - vals[0] > 1.5;
        const stroke = growing ? '#ea580c' : '#059669';
        return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" aria-hidden="true" style="display:block;flex-shrink:0;"><polyline fill="none" stroke="${stroke}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" points="${pts}"/></svg>`;
    }

    function getSummary() {
        const count = _samples.length;
        if (count === 0) return null;
        const first = _samples[0];
        const latest = _samples[count - 1];
        const prev = count >= 2 ? _samples[count - 2] : first;
        const elapsedSec = Math.max(0, Math.round((latest.ts - first.ts) / 1000));
        const elapsedMin = elapsedSec / 60;

        let minUsed = Infinity, maxUsed = -Infinity;
        for (let i = 0; i < count; i++) {
            const u = _samples[i].usedMB;
            if (u != null) {
                if (u < minUsed) minUsed = u;
                if (u > maxUsed) maxUsed = u;
            }
        }
        const v8DeltaMB = (first.usedMB != null && latest.usedMB != null) ? round1(latest.usedMB - first.usedMB) : null;
        const commDeltaMB = (first.commMB != null && latest.commMB != null) ? round1(latest.commMB - first.commMB) : null;
        const stepDeltaMB = (prev.usedMB != null && latest.usedMB != null) ? round1(latest.usedMB - prev.usedMB) : null;
        const rateMBPerMin = (v8DeltaMB != null && elapsedSec >= 6) ? round1(v8DeltaMB / elapsedMin) : null;

        const candidates = [
            { key: 'v8', label: 'V8 Live Heap', from: first.usedMB, to: latest.usedMB, delta: v8DeltaMB, unit: 'M', score: Math.abs(v8DeltaMB || 0) },
            { key: 'comm', label: 'V8 Committed', from: first.commMB, to: latest.commMB, delta: commDeltaMB, unit: 'M', score: Math.abs(commDeltaMB || 0) * 0.8 },
            { key: 'dom', label: 'DOM Nodes', from: first.domNodes, to: latest.domNodes, delta: latest.domNodes - first.domNodes, unit: '', score: Math.abs(latest.domNodes - first.domNodes) * 0.05 },
            { key: 'canvas', label: 'Canvas RGBA', from: first.canvasMB, to: latest.canvasMB, delta: round1(latest.canvasMB - first.canvasMB), unit: 'M', score: Math.abs(latest.canvasMB - first.canvasMB) * 2 },
            { key: 'bars', label: '_barsCache', from: first.barsTotal, to: latest.barsTotal, delta: latest.barsTotal - first.barsTotal, unit: 'B', score: Math.abs(latest.barsTotal - first.barsTotal) * 0.01 },
            { key: 'replay', label: 'Replay Buf', from: first.replayBars, to: latest.replayBars, delta: latest.replayBars - first.replayBars, unit: 'B', score: Math.abs(latest.replayBars - first.replayBars) * 0.01 },
            { key: 'lines', label: 'Lines/Orders', from: first.linesCount, to: latest.linesCount, delta: latest.linesCount - first.linesCount, unit: '', score: Math.abs(latest.linesCount - first.linesCount) },
            { key: 'paper', label: 'Paper Hist', from: first.paperHist, to: latest.paperHist, delta: latest.paperHist - first.paperHist, unit: '', score: Math.abs(latest.paperHist - first.paperHist) },
            { key: 'ls', label: 'LS IPC', from: first.lsWriteKB, to: latest.lsWriteKB, delta: round1(latest.lsWriteKB - first.lsWriteKB), unit: 'KB', score: Math.abs(latest.lsWriteKB - first.lsWriteKB) * 0.1 }
        ];
        const changed = candidates.filter(c => c.delta != null && Math.abs(c.delta) > 0).sort((a, b) => b.score - a.score);

        return {
            count,
            elapsedSec,
            liveEnabled: _liveEnabled,
            minUsedMB: Number.isFinite(minUsed) ? round1(minUsed) : null,
            maxUsedMB: Number.isFinite(maxUsed) ? round1(maxUsed) : null,
            latestUsedMB: latest.usedMB,
            v8DeltaMB,
            commDeltaMB,
            stepDeltaMB,
            rateMBPerMin,
            changedDrivers: changed,
            fmtDelta,
            sparklineSvg: buildSparklineSvg(_samples)
        };
    }

    function stopPolling() {
        if (_pollTimer) {
            clearInterval(_pollTimer);
            _pollTimer = null;
        }
    }

    function setLiveEnabled(enabled) {
        _liveEnabled = Boolean(enabled);
        if (!_liveEnabled) stopPolling();
        return _liveEnabled;
    }

    function isLiveEnabled() {
        return _liveEnabled;
    }

    function startPolling(onTick, intervalMs = 2000) {
        stopPolling();
        if (!_liveEnabled || typeof onTick !== 'function') return false;
        _pollTimer = setInterval(() => {
            if (typeof document !== 'undefined') {
                if (document.hidden) return;
                const liveTarget = document.getElementById('tv-fr-ram-body');
                if (!liveTarget || !document.body.contains(liveTarget)) {
                    stopPolling();
                    return;
                }
            }
            try { onTick(); } catch (_) {}
        }, Math.max(1000, Number(intervalMs) || 2000));
        return true;
    }

    const api = {
        MAX_SAMPLES,
        recordSample,
        reset,
        getSummary,
        startPolling,
        stopPolling,
        setLiveEnabled,
        isLiveEnabled,
        getSamplesCount: () => _samples.length
    };
    global.TVMemoryLiveTracker = api;
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
})(typeof window !== 'undefined' ? window : globalThis);
