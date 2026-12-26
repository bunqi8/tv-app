/* Benchmark-grounded download estimates & unified C:\MT5_Repair FIFO queue helper (`window.TVCacheSyncActions`).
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
        return Math.max(1, (ey - sy) * 12 + (em - sm) + 1);
    }

    function formatTickCautionText(symbol, startYm) {
        const n = countMonthsInclusive(startYm);
        const est = estimateColdDownload({ symbol, mode: '5s', count: n });
        return `Caution: MT5 downloads [${startYm}..now] ticks backward (${formatEstimateText(est)}; can reach 50+ GB for multi-year crypto). Prefer Cloud Archive unless repairing a bad month.`;
    }

    async function enqueueRepairDownload({ target, broker, symbol, mode = 'repair_year', years = [], earliestYm = '', endYm = '', maxMonths = 12 } = {}) {
        const base = String(target?.baseUrl || '').replace(/\/+$/, '');
        if (!base) return { ok: false, error: 'MT5 bridge not connected' };
        const headers = { 'Content-Type': 'application/json' };
        if (target?.apiKey) { headers['X-API-Key'] = target.apiKey; headers.Authorization = `Bearer ${target.apiKey}`; }
        const body = { symbol, mode, years, earliest_ym: earliestYm, end_ym: endYm, max_months: maxMonths, account_id: target?.accountId || '' };
        try {
            const resp = await fetch(`${base}/api/hf/v3/download_queue`, { method: 'POST', headers, body: JSON.stringify(body) });
            const data = await resp.json().catch(() => ({}));
            if (!resp.ok || data?.success === false) return { ok: false, error: data?.detail || data?.error || `HTTP ${resp.status}`, data };
            return { ok: true, data };
        } catch (err) {
            return { ok: false, error: String(err?.message || err) };
        }
    }

    function bindRepairQueueButtons(modal, { selected, redraw, onDone, hfMan, dailyInceptionYear = 0 }) {
        if (!modal || !selected || !String(selected.broker || '').toUpperCase().startsWith('MT5')) return;
        const hfCtrl = root.TVCacheHfControls;
        const queueAndPoll = async (opts) => {
            const target = hfCtrl?.resolveBridgeTarget?.(selected.broker);
            if (!target) { root.FyersAPI?.showToast?.('MT5 bridge offline — cannot queue C:\\MT5_Repair.', 'warning', 3200); return false; }
            const res = await enqueueRepairDownload({ target, broker: selected.broker, symbol: selected.symbol, ...opts });
            if (!res.ok) { root.FyersAPI?.showToast?.(res.error || 'Could not queue download', 'warning', 3600); return false; }
            root.FyersAPI?.showToast?.(`Queued ${selected.symbol} (${opts.label || opts.mode}) in C:\\MT5_Repair FIFO queue`, 'success', 3200);
            root.TVCacheRepairQueueUI?.startPolling?.(target, redraw, onDone);
            redraw?.();
            return true;
        };
        modal.querySelectorAll('[data-cm-part-repair-q]').forEach((b) => {
            b.addEventListener('click', async () => {
                const pid = String(b.getAttribute('data-cm-part-repair-q') || '').trim();
                if (!pid) return;
                const is5s = String(selected.res || '').toUpperCase() === '5S';
                if (is5s && typeof root.confirm === 'function' && !root.confirm(formatTickCautionText(selected.symbol, pid) + '\n\nQueue in isolated C:\\MT5_Repair?')) return;
                await queueAndPoll({
                    mode: is5s ? 'backfill_5s' : 'repair_year',
                    years: (!is5s && /^\d{4}$/.test(pid)) ? [Number(pid)] : [],
                    earliestYm: is5s ? pid : '', endYm: is5s ? pid : '', maxMonths: 1, label: pid,
                });
            });
        });
        // Route Catch Up / Full Sync closed years strictly through isolated C:\MT5_Repair (never live trading workers)
        const syncBtn = modal.querySelector('#tv-cm-sync-inc-full');
        if (syncBtn && String(selected.res || '') === '1') {
            syncBtn.addEventListener('click', async (ev) => {
                ev.preventDefault(); ev.stopImmediatePropagation();
                const prevYr = new Date().getUTCFullYear() - 1;
                const sealed = Object.entries(hfMan?.timeframes?.['1m'] || {}).filter(([k, v]) => /^\d{4}$/.test(k) && v?.sealed === true).map(([k]) => Number(k));
                const incYr = Number(hfMan?.inception_year || dailyInceptionYear || selected.inceptionYear || (sealed.length ? Math.min(...sealed) : 0));
                const missYrs = (incYr >= 1970 && incYr <= prevYr) ? Array.from({ length: prevYr - incYr + 1 }, (_, i) => incYr + i).filter((y) => !sealed.includes(y)) : [];
                if (sealed.length && !missYrs.length) { root.FyersAPI?.showToast?.(`${selected.symbol} already verified thru ${prevYr} on HF.`, 'info', 2600); return; }
                const mode = sealed.length ? 'catchup_1m' : 'full_1d1m';
                await queueAndPoll({ mode, years: mode === 'catchup_1m' ? missYrs : [], label: missYrs.length ? `${missYrs[0]}–${missYrs[missYrs.length - 1]}` : 'full' });
            }, true);
        }
    }

    const api = { estimateColdDownload, formatEstimateText, shouldRouteColdCatchup, countMonthsInclusive, formatTickCautionText, enqueueRepairDownload, bindRepairQueueButtons };
    if (root) root.TVCacheSyncActions = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
