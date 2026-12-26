/* Benchmark-grounded download estimates & cold-routing helpers (`window.TVCacheSyncActions`).
 * Keeps `ui.js` under the 800-line ceiling and avoids localStorage writes entirely. */
(function (root) {
    'use strict';

    // Measured on MT5 Build 6416 benchmark host (see MT5_HISTORY_BEHAVIOR.md Runs A-F).
    function estimateColdDownload({ symbol = '', mode = '5s', count = 1 } = {}) {
        const symU = String(symbol || '').toUpperCase();
        const n = Math.max(1, Math.floor(Number(count) || 1));
        const m = String(mode || '5s').toLowerCase();
        let mbUnit = 22, secUnit = 32, ext = '.tkc', unit = 'mo', baseSec = 25, profile = 'FX / standard';
        if (m === '1m' || m === '1d1m' || m === 'hcc' || m === 'm1') {
            mbUnit = 26; secUnit = 10; ext = '.hcc'; unit = 'yr'; baseSec = 45; profile = '1m yearly (Tester M2 warmup)';
        } else if (symU.includes('BTC') || symU.includes('ETH')) {
            mbUnit = 340; secUnit = 198; profile = 'heavy crypto (Model=4 pre-warm)';
        } else if (symU.includes('XAU') || symU.includes('GOLD') || symU.includes('XAG')) {
            mbUnit = 140; secUnit = 105; profile = 'metals (Model=4 / streaming)';
        }
        const estMb = Math.round(mbUnit * n * 10) / 10;
        const estSec = Math.round(baseSec + secUnit * n);
        return {
            symbol: symU, mode: m, count: n, unit, ext, profile,
            estMb, estGb: Math.round((estMb / 1024) * 100) / 100,
            estSec, estMin: Math.round((estSec / 60) * 10) / 10,
            parquet5sMb: ext === '.tkc' ? Math.round(5.5 * n * 10) / 10 : 0,
        };
    }

    function formatEstimateText(est) {
        if (!est) return '';
        const sz = est.estMb >= 1024 ? `~${est.estGb.toFixed(1)} GB` : `~${Math.round(est.estMb)} MB`;
        const tm = est.estSec >= 90 ? `~${est.estMin.toFixed(1)} min` : `~${est.estSec}s`;
        const pq = est.parquet5sMb > 0 ? ` → ~${Math.round(est.parquet5sMb)} MB 5s Parquet on HF` : '';
        return `Est. ${sz} ${est.ext} (${tm}, ${est.count} ${est.unit})${pq}`;
    }

    // Route >= 2 missing closed past years through isolated C:\MT5_Repair instead of live workers.
    function shouldRouteColdCatchup(missingPastYears) {
        if (Array.isArray(missingPastYears)) return missingPastYears.length >= 2;
        return Number(missingPastYears || 0) >= 2;
    }

    function countMonthsInclusive(startYm, endYm) {
        if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(startYm || ''))) return 1;
        const now = new Date();
        let eY = now.getUTCFullYear(), eM = now.getUTCMonth() + 1 - 2;
        while (eM <= 0) { eM += 12; eY -= 1; }
        const end = /^\d{4}-(0[1-9]|1[0-2])$/.test(String(endYm || '')) ? endYm : `${eY}-${String(eM).padStart(2, '0')}`;
        const [sy, sm] = startYm.split('-').map(Number);
        const [ey, em] = end.split('-').map(Number);
        const diff = (ey - sy) * 12 + (em - sm) + 1;
        return Math.max(1, diff);
    }

    const api = { estimateColdDownload, formatEstimateText, shouldRouteColdCatchup, countMonthsInclusive };
    if (root) root.TVCacheSyncActions = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
