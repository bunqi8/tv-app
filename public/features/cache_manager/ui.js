/**
 * Bar Cache & Gap Manager UI (features/cache_manager/ui.js)
 * ---------------------------------------------------------------------------
 * Displays all TVBarCache series, covered ranges, internal gaps, failed API
 * spans, TTL expiry countdowns, compression stats, and manual actions:
 *   - Fill all uncovered/failed gaps for current or selected ticker
 *   - Fetch / force-refresh custom date range or preset lookback (3M/1Y/5Y)
 *   - Reset range coverage, delete single series, prune expired, flush all DB
 */
(function (global) {
    'use strict';

    const STATE = { selectedKey: '', filter: 'all', search: '', busyMsg: '', confirmAll: 0 };

    function esc(s) {
        return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function fmtIst(sec) {
        if (!sec || !Number.isFinite(Number(sec))) return '—';
        try {
            return new Date(Number(sec) * 1000).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
        } catch (_) { return new Date(Number(sec) * 1000).toISOString().slice(0, 16); }
    }

    function fmtBytes(b) {
        const n = Number(b || 0);
        if (n >= 1048576) return `${(n / 1048576).toFixed(2)} MB`;
        if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
        return `${n} B`;
    }

    function getCurrentChartTarget() {
        try {
            const w = global.tvWidget;
            const ch = w && typeof w.activeChart === 'function' ? w.activeChart() : null;
            if (!ch) return { symbol: '', res: '' };
            const sym = typeof ch.symbol === 'function' ? String(ch.symbol() || '') : '';
            const res = typeof ch.resolution === 'function' ? String(ch.resolution() || '') : '';
            return { symbol: sym.toUpperCase().trim(), res };
        } catch (_) { return { symbol: '', res: '' }; }
    }

    async function fillSeriesGaps(broker, symbol, res) {
        const bc = global.TVBarCache;
        if (!bc) return { gapsFound: 0, gapsFilled: 0 };
        const meta = await bc.getMeta(broker, symbol, res);
        const rep = bc.getSeriesReport ? bc.getSeriesReport(meta) : null;
        const raw = [...(rep?.internalGaps || []), ...(rep?.failedSpans || [])].filter((g) => g && g.to > g.from);
        // Merge duplicate/overlapping todos cleanly
        raw.sort((a, b) => a.from - b.from);
        const todos = [];
        for (const g of raw) {
            const prev = todos[todos.length - 1];
            if (prev && g.from <= prev.to) prev.to = Math.max(prev.to, g.to);
            else todos.push({ from: g.from, to: g.to });
        }
        let filled = 0;
        for (const g of todos.reverse()) {
            if (String(broker).toUpperCase() === 'MT5' && global.MT5API?.fetchBars) {
                const bars = await global.MT5API.fetchBars(symbol, res, g.from, g.to, 5000, null, { noCacheFallback: true });
                if (Array.isArray(bars)) filled++;
            } else if (global.FyersAPI?.getDeepHistory) {
                const r = await global.FyersAPI.getDeepHistory(symbol, res, g.from, g.to);
                if (!r?.hadError) filled++;
            }
        }
        return { gapsFound: todos.length, gapsFilled: filled };
    }

    async function fetchRangeForSeries(broker, symbol, res, fromSec, toSec, forceRefresh = false) {
        const bc = global.TVBarCache;
        if (!bc || !(toSec > fromSec)) return { ok: false };
        if (forceRefresh && bc.resetSeriesCoverage) {
            await bc.resetSeriesCoverage(broker, symbol, res, { fromSec, toSec });
        }
        if (String(broker).toUpperCase() === 'MT5' && global.MT5API?.fetchBars) {
            const bars = await global.MT5API.fetchBars(symbol, res, fromSec, toSec, 5000, null, { noCacheFallback: true });
            return { ok: Array.isArray(bars) && bars.length > 0, count: (bars || []).length };
        }
        if (global.FyersAPI?.getDeepHistory) {
            const r = await global.FyersAPI.getDeepHistory(symbol, res, fromSec, toSec, { reason: forceRefresh ? 'force_refresh' : 'manual' });
            return { ok: !r?.hadError, count: (r?.data || []).length, error: r?.errorMsg || '' };
        }
        return { ok: false, error: 'api_unavailable' };
    }

    function fmtDur(sec) {
        const s = Math.max(0, Math.round(Number(sec || 0)));
        if (s >= 86400) return `${(s / 86400).toFixed(1).replace(/\.0$/, '')}d`;
        if (s >= 3600) return `${(s / 3600).toFixed(1).replace(/\.0$/, '')}h`;
        return `${Math.round(s / 60)}m`;
    }

    function renderCallHistoryHtml(rep) {
        const calls = rep?.callHistory || [];
        if (!calls.length) return `<div style="font-size:10.5px;color:var(--fr-mut);padding:6px 0;">No tracked API calls yet for this series.</div>`;
        return `<div style="max-height:145px;overflow:auto;border:1px solid var(--fr-bd);border-radius:6px;margin-top:6px;">
            <table style="width:100%;border-collapse:collapse;font-size:10px;">
                <thead><tr style="background:var(--fr-sub);color:var(--fr-mut);text-align:left;"><th style="padding:4px 6px;">Time (IST)</th><th style="padding:4px 6px;">Requested Span</th><th style="padding:4px 6px;">Range vs Cache</th><th style="padding:4px 6px;">Source / Why</th><th style="padding:4px 6px;">Status</th><th style="padding:4px 6px;">Bars</th></tr></thead>
                <tbody>${calls.slice(0, 15).map((c) => {
                    const col = c.ok ? (c.outcome === 'no_data' ? '#d97706' : '#16a34a') : '#dc2626';
                    const ovPct = Number(c.overlapPct || 0);
                    const state = c.coverageState || (ovPct >= 99 ? 'duplicate' : (ovPct > 0 ? 'partial' : 'new'));
                    const ovCol = state === 'duplicate' ? '#dc2626' : (state === 'partial' ? '#d97706' : '#16a34a');
                    const ovText = state === 'duplicate' ? `100% CACHED (${fmtDur(c.reqSec)} wasted)` : (state === 'partial' ? `${ovPct}% cached · +${fmtDur(c.newSec)} new` : `100% New (${fmtDur(c.reqSec)})`);
                    return `<tr style="border-top:1px solid var(--fr-bd);">
                        <td style="padding:3px 6px;white-space:nowrap;">${esc(fmtIst(Math.floor((c.atMs || 0) / 1000)))}</td>
                        <td style="padding:3px 6px;white-space:nowrap;">${esc(fmtIst(c.fromSec))} → ${esc(fmtIst(c.toSec))}</td>
                        <td style="padding:3px 6px;font-weight:700;color:${ovCol};white-space:nowrap;">${ovText}</td>
                        <td style="padding:3px 6px;color:var(--fr-mut);white-space:nowrap;">${esc(c.endpoint || '—')} · ${esc(c.reason || 'auto')}</td>
                        <td style="padding:3px 6px;font-weight:700;color:${col};white-space:nowrap;">${c.status || 0} ${esc(c.outcome || '')}${c.error ? ` (${esc(c.error)})` : ''}</td>
                        <td style="padding:3px 6px;">${c.bars ?? 0}</td>
                    </tr>`;
                }).join('')}</tbody>
            </table>
        </div>`;
    }

    async function render(modal, fr, ctx = {}) {
        const bc = global.TVBarCache;
        const sizeBtnLabel = ctx.sizeBtnLabel || 'Size: Auto';
        const tabsRibbonHtml = ctx.tabsRibbonHtml || '';
        const crashHtml = ctx.crashHtml || '';
        const curChart = getCurrentChartTarget();
        const normCurSym = (global.FyersAPI?.normalizeSymbol ? global.FyersAPI.normalizeSymbol(curChart.symbol) : curChart.symbol) || '';

        if (!bc || typeof bc.listAllCaches !== 'function') {
            modal.innerHTML = `<div class="fr-hd"><span>Console Logs &amp; Diagnostics</span></div>${tabsRibbonHtml}<div style="padding:18px;font-size:12px;color:var(--fr-mut);">TVBarCache not loaded yet.</div>`;
            return;
        }

        const nowMs = Date.now();
        const items = await bc.listAllCaches(nowMs);
        const curCanonRes = curChart.res ? bc.canonResolution(curChart.res) : '';
        const currentRep = items.find((x) => (x.symbol === normCurSym || x.symbol === curChart.symbol) && (!curCanonRes || x.res === curCanonRes))
            || (normCurSym ? { key: `FYERS|${normCurSym}|${curCanonRes || '5'}`, broker: 'FYERS', symbol: normCurSym, res: curCanonRes || '5', tier: bc.classifyResolution(curCanonRes || '5'), barCount: 0, compressedBytes: 0, codec: 'none', ranges: [], internalGaps: [], failedSpans: [], callHistory: [], isEndReached: false, ttlInfo: { label: 'Not cached yet' } } : null);

        if (!STATE.selectedKey || (!items.some((i) => i.key === STATE.selectedKey) && !(currentRep && currentRep.key === STATE.selectedKey))) {
            STATE.selectedKey = (currentRep && currentRep.key) || (items[0] && items[0].key) || '';
        }
        const selected = (currentRep && currentRep.key === STATE.selectedKey) ? currentRep : items.find((i) => i.key === STATE.selectedKey) || currentRep || items[0] || null;

        const totalBytes = items.reduce((a, b) => a + (b.compressedBytes || 0), 0);
        const totalBars = items.reduce((a, b) => a + (b.barCount || 0), 0);
        const totalGaps = items.reduce((a, b) => a + (b.internalGaps?.length || 0) + (b.failedSpans?.length || 0), 0);
        const aggWs = items.reduce((a, b) => {
            const w = b.wasteStats || {};
            a.calls += w.totalCalls || 0; a.dup += w.duplicateCalls || 0; a.partial += w.partialCalls || 0; a.req += w.totalReqSec || 0; a.ovl += w.totalOverlapSec || 0;
            return a;
        }, { calls: 0, dup: 0, partial: 0, req: 0, ovl: 0 });
        const aggOvlPct = aggWs.req > 0 ? Math.round((aggWs.ovl / aggWs.req) * 100) : 0;

        const q = STATE.search.trim().toUpperCase();
        const filtered = items.filter((it) => {
            if (q && !it.symbol.includes(q) && !it.broker.includes(q) && !it.res.includes(q)) return false;
            if (STATE.filter === 'gaps') return (it.internalGaps.length + it.failedSpans.length) > 0;
            if (STATE.filter === 'wasted') return ((it.wasteStats?.duplicateCalls || 0) + (it.wasteStats?.partialCalls || 0)) > 0;
            if (STATE.filter === 'current') return it.symbol === normCurSym || it.symbol === curChart.symbol;
            if (STATE.filter === 'intraday' || STATE.filter === 'daily' || STATE.filter === 'seconds') return it.tier === STATE.filter;
            return true;
        });

        const nowSec = Math.floor(nowMs / 1000);
        const defToDate = new Date(nowMs + 19800000).toISOString().slice(0, 10);
        const defFromDate = new Date((selected?.spanStartSec ? (selected.spanStartSec * 1000 - 30 * 86400000) : (nowMs - 90 * 86400000)) + 19800000).toISOString().slice(0, 10);

        const selectedHtml = selected ? `
            <div style="border:1px solid var(--fr-bd);border-radius:8px;padding:10px 12px;background:var(--fr-sub);margin-bottom:10px;">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
                    <div>
                        <span style="font-weight:700;font-size:12.5px;">${esc(selected.broker)} · ${esc(selected.symbol)} (${esc(selected.res)})</span>
                        <span style="margin-left:6px;padding:1px 6px;border-radius:999px;font-size:10px;background:rgba(37,99,235,0.12);color:var(--fr-acc);">${esc(selected.tier)}</span>
                        <span style="margin-left:4px;font-size:10.5px;color:var(--fr-mut);">${selected.barCount.toLocaleString()} bars · ${esc(selected.codec)} · ${fmtBytes(selected.compressedBytes)} · <b>${esc(selected.ttlInfo?.label || '')}</b></span>
                    </div>
                    <div style="display:flex;gap:5px;flex-wrap:wrap;">
                        <button type="button" class="fr-btn-sm" id="tv-cm-fill-gaps" style="color:var(--fr-acc);font-weight:600;">Fill Gaps (${(selected.internalGaps?.length || 0) + (selected.failedSpans?.length || 0)})</button>
                        <button type="button" class="fr-btn-sm" id="tv-cm-reset-cov" title="Clear coverage flags while keeping bars so ranges re-verify">Re-verify Ranges</button>
                        <button type="button" class="fr-btn-sm" id="tv-cm-del-sel" style="color:var(--fr-err);">Delete Cache</button>
                    </div>
                </div>
                <div style="margin-top:7px;font-size:10.5px;display:flex;gap:14px;flex-wrap:wrap;color:var(--fr-mut);">
                    <span>Coverage: <b>${selected.ranges?.length || 0}</b> block(s) [${esc(fmtIst(selected.spanStartSec))} → ${esc(fmtIst(selected.spanEndSec))}]</span>
                    <span>End-of-Data (` + '`isEnd`' + `): <b style="color:${selected.isEndReached ? '#d97706' : '#16a34a'};">${selected.isEndReached ? 'Reached' : 'Open (can load older)'}</b></span>
                    <span>Open Gaps: <b style="color:${selected.internalGaps?.length ? '#d97706' : '#16a34a'};">${selected.internalGaps?.length || 0}</b> · Failed Spans: <b style="color:${selected.failedSpans?.length ? '#dc2626' : '#16a34a'};">${selected.failedSpans?.length || 0}</b></span>
                    <span>API Calls: <b>${selected.wasteStats?.totalCalls || 0}</b> (<b style="color:${selected.wasteStats?.duplicateCalls ? '#dc2626' : '#16a34a'};">${selected.wasteStats?.duplicateCalls || 0} dup</b> · <b>${selected.wasteStats?.partialCalls || 0} partial</b> · <b>${selected.wasteStats?.totalReqSec ? Math.round((selected.wasteStats.totalOverlapSec / selected.wasteStats.totalReqSec) * 100) : 0}% overlap</b>)</span>
                </div>
                ${(selected.internalGaps?.length || selected.failedSpans?.length) ? `<div style="margin-top:5px;font-size:10px;color:#dc2626;">
                    ${selected.internalGaps.map((g) => `<span style="display:inline-block;margin:2px 4px 0 0;padding:1px 6px;border-radius:4px;background:rgba(217,119,6,0.12);color:#d97706;">Gap: ${esc(fmtIst(g.from))} → ${esc(fmtIst(g.to))}</span>`).join('')}
                    ${selected.failedSpans.map((f) => `<span style="display:inline-block;margin:2px 4px 0 0;padding:1px 6px;border-radius:4px;background:rgba(220,38,38,0.12);color:#dc2626;">Failed (${f.status || 0}×${f.attempts || 1}): ${esc(fmtIst(f.from))} → ${esc(fmtIst(f.to))}</span>`).join('')}
                </div>` : ''}
                <div style="margin-top:8px;display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:10.5px;">
                    <span style="color:var(--fr-mut);">Manual Range:</span>
                    <input id="tv-cm-from" type="date" value="${defFromDate}" style="padding:2px 5px;border-radius:4px;border:1px solid var(--fr-bds);background:var(--fr-bg);color:var(--fr-fg);font-size:10.5px;">
                    <span>→</span>
                    <input id="tv-cm-to" type="date" value="${defToDate}" style="padding:2px 5px;border-radius:4px;border:1px solid var(--fr-bds);background:var(--fr-bg);color:var(--fr-fg);font-size:10.5px;">
                    <button type="button" class="fr-btn-sm" id="tv-cm-fetch-range">Fetch Range</button>
                    <button type="button" class="fr-btn-sm" id="tv-cm-force-range" title="Re-download and overwrite coverage for selected range">Force Refresh</button>
                    <button type="button" class="fr-btn-sm" data-cm-preset-days="90">+3M</button>
                    <button type="button" class="fr-btn-sm" data-cm-preset-days="365">+1Y</button>
                    <button type="button" class="fr-btn-sm" data-cm-preset-days="1825">+5Y</button>
                </div>
                ${renderCallHistoryHtml(selected)}
            </div>` : '';

        modal.innerHTML = `
            <div class="fr-hd">
                <div style="display:flex;align-items:center;gap:7px;font-weight:700;font-size:12.5px;">
                    <span>Console Logs &amp; Diagnostics — Cache DB</span>
                </div>
                <div style="display:flex;align-items:center;gap:6px;">
                    <button id="tv-fr-btn-size-mode" type="button" class="fr-btn-sm">${sizeBtnLabel}</button>
                    <button id="tv-fr-btn-close-inspector" type="button" aria-label="Close" style="background:none;border:none;color:var(--fr-mut);width:28px;height:28px;cursor:pointer;">✕</button>
                </div>
            </div>
            ${crashHtml}${tabsRibbonHtml}
            <div style="padding:9px 12px;overflow:auto;flex:1 1 auto;min-height:0;">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;font-size:11px;">
                    <div><b>${items.length}</b> series · <b>${totalBars.toLocaleString()}</b> bars · <b>${fmtBytes(totalBytes)}</b> · <span style="color:${totalGaps ? '#dc2626' : '#16a34a'};font-weight:700;">${totalGaps} gap/failed</span> · Calls: <b>${aggWs.calls}</b> (<span style="color:${aggWs.dup ? '#dc2626' : '#16a34a'};font-weight:700;">${aggWs.dup} wasted</span> · <b>${aggOvlPct}% ovl</b>)</div>
                    <div style="display:flex;gap:5px;flex-wrap:wrap;">
                        <button type="button" class="fr-btn-sm" id="tv-cm-refresh">⟳ Refresh</button>
                        <button type="button" class="fr-btn-sm" id="tv-cm-prune">Clean Expired</button>
                        <button type="button" class="fr-btn-sm" id="tv-cm-clear-all" style="color:var(--fr-err);">${STATE.confirmAll ? 'Confirm Flush ALL?' : 'Flush All DB'}</button>
                    </div>
                </div>
                ${STATE.busyMsg ? `<div style="padding:5px 9px;margin-bottom:8px;border-radius:6px;background:rgba(37,99,235,0.12);color:var(--fr-acc);font-size:11px;font-weight:600;">${esc(STATE.busyMsg)}</div>` : ''}
                ${selectedHtml}
                <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:6px;">
                    <div style="display:flex;gap:4px;flex-wrap:wrap;">
                        ${[['all', 'All'], ['gaps', 'Gaps/Failed'], ['wasted', 'Wasted Calls'], ['current', 'Current Ticker'], ['intraday', 'Intraday'], ['daily', 'Daily+'], ['seconds', 'Seconds']].map(([k, l]) => `<button type="button" class="fr-chip ${STATE.filter === k ? 'active' : ''}" data-cm-filter="${k}">${l}</button>`).join('')}
                    </div>
                    <input id="tv-cm-search" type="search" value="${esc(STATE.search)}" placeholder="Filter symbol, broker, res…" style="padding:3px 7px;border-radius:5px;border:1px solid var(--fr-bds);background:var(--fr-bg);color:var(--fr-fg);font-size:11px;min-width:160px;">
                </div>
                <div style="border:1px solid var(--fr-bd);border-radius:7px;overflow:auto;max-height:260px;">
                    <table style="width:100%;border-collapse:collapse;font-size:10.5px;">
                        <thead><tr style="background:var(--fr-sub);color:var(--fr-mut);text-align:left;"><th style="padding:5px 7px;">Ticker</th><th style="padding:5px 7px;">Bars / Size</th><th style="padding:5px 7px;">Gaps / Failed</th><th style="padding:5px 7px;">API Waste</th><th style="padding:5px 7px;">TTL Left</th><th style="padding:5px 7px;">Last API</th><th style="padding:5px 7px;">Actions</th></tr></thead>
                        <tbody>${filtered.length ? filtered.map((it) => {
                            const gCnt = it.internalGaps.length + it.failedSpans.length;
                            const activeRow = selected && selected.key === it.key;
                            const lc = it.lastCall;
                            const ws = it.wasteStats || {};
                            const ovPct = ws.totalReqSec > 0 ? Math.round((ws.totalOverlapSec / ws.totalReqSec) * 100) : 0;
                            const wCol = ws.duplicateCalls ? '#dc2626' : (ws.partialCalls ? '#d97706' : '#16a34a');
                            return `<tr style="border-top:1px solid var(--fr-bd);${activeRow ? 'background:rgba(37,99,235,0.08);' : ''}">
                                <td style="padding:5px 7px;"><b>${esc(it.symbol)}</b> <span style="color:var(--fr-mut);">(${esc(it.broker)} · ${esc(it.res)})</span></td>
                                <td style="padding:5px 7px;white-space:nowrap;">${it.barCount.toLocaleString()} · ${fmtBytes(it.compressedBytes)}<div style="font-size:9.5px;color:var(--fr-mut);">${esc(it.codec)}</div></td>
                                <td style="padding:5px 7px;font-weight:700;color:${gCnt ? '#dc2626' : '#16a34a'};">${gCnt ? `${it.internalGaps.length}g / ${it.failedSpans.length}f` : 'Gapless'}</td>
                                <td style="padding:5px 7px;font-size:10px;font-weight:700;color:${wCol};white-space:nowrap;">${ws.totalCalls ? `${ws.totalCalls}c · ${ws.duplicateCalls} dup · ${ovPct}%` : '—'}</td>
                                <td style="padding:5px 7px;white-space:nowrap;">${esc(it.ttlInfo.label)}</td>
                                <td style="padding:5px 7px;font-size:10px;color:${lc ? (lc.ok ? '#16a34a' : '#dc2626') : 'var(--fr-mut)'};">${lc ? `${lc.status} ${esc(lc.outcome)}` : '—'}</td>
                                <td style="padding:5px 7px;white-space:nowrap;">
                                    <button type="button" class="fr-btn-sm" data-cm-select="${esc(it.key)}">Inspect</button>
                                    <button type="button" class="fr-btn-sm" data-cm-fill="${esc(it.key)}">Fill</button>
                                    <button type="button" class="fr-btn-sm" data-cm-del="${esc(it.key)}" style="color:var(--fr-err);">Del</button>
                                </td>
                            </tr>`;
                        }).join('') : `<tr><td colspan="7" style="padding:14px;text-align:center;color:var(--fr-mut);">No matching cached tickers found.</td></tr>`}</tbody>
                    </table>
                </div>
            </div>`;

        const redraw = () => render(modal, fr, ctx);
        modal.querySelectorAll('[data-fr-view]').forEach((b) => { b.onclick = () => ctx.onTabSwitch && ctx.onTabSwitch(b.getAttribute('data-fr-view')); });
        const closeB = document.getElementById('tv-fr-btn-close-inspector');
        if (closeB) closeB.onclick = () => fr.closeInspectorModal();
        const sizeB = document.getElementById('tv-fr-btn-size-mode');
        if (sizeB) sizeB.onclick = () => ctx.onCycleSize && ctx.onCycleSize();

        const runBusy = async (label, fn) => {
            STATE.busyMsg = label;
            await redraw();
            try { await fn(); } finally { STATE.busyMsg = ''; await redraw(); }
        };

        const searchEl = document.getElementById('tv-cm-search');
        if (searchEl) searchEl.oninput = () => { STATE.search = searchEl.value; redraw(); };
        modal.querySelectorAll('[data-cm-filter]').forEach((b) => { b.onclick = () => { STATE.filter = b.getAttribute('data-cm-filter') || 'all'; redraw(); }; });
        modal.querySelectorAll('[data-cm-select]').forEach((b) => { b.onclick = () => { STATE.selectedKey = b.getAttribute('data-cm-select') || ''; redraw(); }; });

        const parseKey = (k) => { const p = String(k || '').split('|'); return { broker: p[0] || 'FYERS', symbol: p[1] || '', res: p[2] || '5' }; };
        modal.querySelectorAll('[data-cm-fill]').forEach((b) => {
            b.onclick = () => { const t = parseKey(b.getAttribute('data-cm-fill')); runBusy(`Filling gaps for ${t.symbol} (${t.res})…`, () => fillSeriesGaps(t.broker, t.symbol, t.res)); };
        });
        modal.querySelectorAll('[data-cm-del]').forEach((b) => {
            b.onclick = () => { const t = parseKey(b.getAttribute('data-cm-del')); runBusy(`Deleting ${t.symbol} (${t.res})…`, () => bc.deleteSeries(t.broker, t.symbol, t.res)); };
        });

        const refBtn = document.getElementById('tv-cm-refresh');
        if (refBtn) refBtn.onclick = () => { STATE.confirmAll = 0; redraw(); };
        const pruneBtn = document.getElementById('tv-cm-prune');
        if (pruneBtn) pruneBtn.onclick = () => runBusy('Pruning expired caches…', () => bc.pruneStaleCaches(Date.now()));
        const clearBtn = document.getElementById('tv-cm-clear-all');
        if (clearBtn) clearBtn.onclick = () => {
            if (!STATE.confirmAll) { STATE.confirmAll = 1; redraw(); return; }
            STATE.confirmAll = 0;
            runBusy('Flushing entire IndexedDB bar cache…', () => bc.clearAllCaches());
        };

        if (selected) {
            const fgBtn = document.getElementById('tv-cm-fill-gaps');
            if (fgBtn) fgBtn.onclick = () => runBusy(`Filling gaps & retrying failed calls for ${selected.symbol}…`, () => fillSeriesGaps(selected.broker, selected.symbol, selected.res));
            const rvBtn = document.getElementById('tv-cm-reset-cov');
            if (rvBtn) rvBtn.onclick = () => runBusy(`Resetting range flags for ${selected.symbol}…`, () => bc.resetSeriesCoverage(selected.broker, selected.symbol, selected.res));
            const dsBtn = document.getElementById('tv-cm-del-sel');
            if (dsBtn) dsBtn.onclick = () => runBusy(`Deleting ${selected.symbol}…`, () => bc.deleteSeries(selected.broker, selected.symbol, selected.res));
            const parseDateInput = (id, endOfDay) => {
                const v = document.getElementById(id)?.value;
                if (!v) return 0;
                const d = Date.parse(`${v}T${endOfDay ? '23:59:59' : '00:00:00'}+05:30`);
                return Number.isFinite(d) ? Math.floor(d / 1000) : 0;
            };
            const doManualRange = (force) => {
                const fSec = parseDateInput('tv-cm-from', false);
                const tSec = Math.min(nowSec, parseDateInput('tv-cm-to', true) || nowSec);
                if (!(tSec > fSec)) return;
                runBusy(`${force ? 'Force-refreshing' : 'Fetching'} ${selected.symbol} range…`, () => fetchRangeForSeries(selected.broker, selected.symbol, selected.res, fSec, tSec, force));
            };
            const frBtn = document.getElementById('tv-cm-fetch-range');
            if (frBtn) frBtn.onclick = () => doManualRange(false);
            const forceBtn = document.getElementById('tv-cm-force-range');
            if (forceBtn) forceBtn.onclick = () => doManualRange(true);
            modal.querySelectorAll('[data-cm-preset-days]').forEach((b) => {
                b.onclick = () => {
                    const days = Number(b.getAttribute('data-cm-preset-days') || 90);
                    runBusy(`Backfilling ${days}d for ${selected.symbol} (${selected.res})…`, () => fetchRangeForSeries(selected.broker, selected.symbol, selected.res, nowSec - days * 86400, nowSec, false));
                };
            });
        }
    }

    function open() {
        const fr = global.TVFlightRecorder;
        if (!fr || typeof fr.openInspectorModal !== 'function') return;
        fr.openInspectorModal('cache');
    }

    global.TVCacheManagerUI = {
        render,
        open,
        fillSeriesGaps,
        fetchRangeForSeries
    };
})(typeof window !== 'undefined' ? window : globalThis);
