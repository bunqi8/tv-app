/**
 * Boot Memory Waterfall & Post-Load Growth Diff Calculator (features/diagnostics/boot_diff.js)
 * Pure helper computing step-by-step page load deltas + Baseline (T0) -> Now rates.
 */
(function (g) {
    'use strict';

    function round1(n) { return Math.round((Number(n) || 0) * 10) / 10; }
    function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }

    const PHASE_LABELS = {
        page_boot: '1. App Shell Start',
        bootWidget_call: '2. ChartEngine Init Call',
        chart_ready: '3. Chart & Layout Ready',
        wave2_ready: '4. Wave 2 Features Loaded',
        duckdb_ready: '5. DuckDB WASM Ready',
        monaco_ready: '6. Monaco Editor Ready',
        settled_t0: '6. Settled Baseline (T₀)',
        post_load_6s: '7. Post-Load Settled (+6s)',
        manual_t0: 'Manual Baseline (T₀)'
    };

    function computeBootAndGrowthDiff(fr, currentReport) {
        const checkpointsRaw = Array.isArray(fr?._bootState?.memCheckpoints)
            ? fr._bootState.memCheckpoints.slice()
            : [];
        const baselineRaw = fr?._bootState?.baselineT0
            || (Array.isArray(fr?.timeline) && fr.timeline[0] ? {
                label: 'timeline_start',
                ts: fr.timeline[0].t,
                usedMB: fr.timeline[0].mem?.usedMB ?? null,
                totalMB: fr.timeline[0].mem?.totalMB ?? null,
                domTotal: fr.timeline[0].dom?.total ?? 0,
                canvases: fr.timeline[0].dom?.canvases ?? 0,
                barsTotal: fr.timeline[0].cache?.bars ?? 0,
                adapters: 0,
                openPositions: 0
            } : null)
            || checkpointsRaw[0]
            || null;

        const curUsedMB = currentReport?.sharedV8Heap?.usedMB ?? null;
        const curTotalMB = currentReport?.sharedV8Heap?.totalMB ?? null;
        const curDom = Number(currentReport?.canvasDom?.totalNodes || 0);
        const curBars = Number(currentReport?.barsCache?.totalBars || 0);
        const curAdapters = Number(currentReport?.demo?.adapters || 0);
        const curPositions = Number(currentReport?.demo?.openPositions || 0);

        const waterfall = [];
        let prev = null;
        for (let i = 0; i < checkpointsRaw.length; i++) {
            const c = checkpointsRaw[i];
            if (!c) continue;
            const deltaUsedMB = (prev && prev.usedMB != null && c.usedMB != null) ? round1(c.usedMB - prev.usedMB) : 0;
            const deltaTotalMB = (prev && prev.totalMB != null && c.totalMB != null) ? round1(c.totalMB - prev.totalMB) : 0;
            const deltaDom = prev ? Number(c.domTotal || 0) - Number(prev.domTotal || 0) : Number(c.domTotal || 0);
            waterfall.push({
                label: c.label,
                title: PHASE_LABELS[c.label] || c.label,
                atSec: round1(Number(c.atMs || 0) / 1000),
                usedMB: c.usedMB,
                totalMB: c.totalMB,
                domTotal: Number(c.domTotal || 0),
                deltaUsedMB,
                deltaTotalMB,
                deltaDom
            });
            prev = c;
        }

        let baselineDiff = null;
        if (baselineRaw) {
            const nowTs = Number(currentReport?.ts || Date.now());
            const baseTs = Number(baselineRaw.ts || nowTs);
            const elapsedMin = Math.max(0, round2((nowTs - baseTs) / 60000));
            const usedDeltaMB = (baselineRaw.usedMB != null && curUsedMB != null) ? round1(curUsedMB - baselineRaw.usedMB) : null;
            const committedDeltaMB = (baselineRaw.totalMB != null && curTotalMB != null) ? round1(curTotalMB - baselineRaw.totalMB) : null;
            const rateUsedMBPerMin = (usedDeltaMB !== null && elapsedMin >= 0.25) ? round2(usedDeltaMB / elapsedMin) : 0;
            baselineDiff = {
                label: PHASE_LABELS[baselineRaw.label] || baselineRaw.label || 'Baseline (T₀)',
                ts: baseTs,
                elapsedMin,
                baseUsedMB: baselineRaw.usedMB,
                curUsedMB,
                usedDeltaMB,
                baseTotalMB: baselineRaw.totalMB,
                curTotalMB,
                committedDeltaMB,
                rateUsedMBPerMin,
                baseDom: Number(baselineRaw.domTotal || 0),
                curDom,
                domDelta: curDom - Number(baselineRaw.domTotal || 0),
                baseBars: Number(baselineRaw.barsTotal || 0),
                curBars,
                barsDelta: curBars - Number(baselineRaw.barsTotal || 0),
                baseAdapters: Number(baselineRaw.adapters || 0),
                curAdapters,
                adaptersDelta: curAdapters - Number(baselineRaw.adapters || 0),
                basePositions: Number(baselineRaw.openPositions || 0),
                curPositions,
                positionsDelta: curPositions - Number(baselineRaw.openPositions || 0)
            };
        }

        let peakUsedMB = curUsedMB != null ? curUsedMB : 0;
        let peakTotalMB = curTotalMB != null ? curTotalMB : 0;
        let peakAtSec = null;
        const storedPeak = fr?._bootState?.peakMem;
        if (storedPeak && Number.isFinite(storedPeak.totalMB) && storedPeak.totalMB >= peakTotalMB) {
            peakTotalMB = storedPeak.totalMB;
            peakUsedMB = Number.isFinite(storedPeak.usedMB) ? storedPeak.usedMB : peakUsedMB;
            peakAtSec = Number.isFinite(storedPeak.atMs) ? round1(storedPeak.atMs / 1000) : null;
        }
        return { waterfall, baselineDiff, peak: peakTotalMB > 0 ? { usedMB: peakUsedMB, totalMB: peakTotalMB, atSec: peakAtSec } : null };
    }

    const api = { computeBootAndGrowthDiff, PHASE_LABELS };
    g.TVMemoryBootDiff = api;
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
})(typeof window !== 'undefined' ? window : globalThis);
