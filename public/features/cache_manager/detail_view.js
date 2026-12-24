/* Detail Inspector Pane for Saved Data Hub (`window.TVCacheDetailView`).
 * Splits selected ticker info into 3 calm tabs:
 *   - Overview   : 3 crisp KPI cards, coverage bar, gap alert, manual range download
 *   - Partitions : Visual year/file grid (click any tile to re-download that window)
 *   - Activity   : Human-readable sync log (hides raw internal API names by default) */
(function (root) {
    'use strict';

    const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

    const SOURCE_LABELS = {
        mt5_ws_copy_rates_range: 'Live Range Sync',
        mt5_ws_copy_rates_from: 'Recent Bars Sync',
        mt5_http_copy_rates_from_pos: 'Recent Bars Check',
        mt5_http_copy_rates_from: 'Recent Bars Check',
        mt5_http_copy_rates_range: 'Range Download',
        indus: 'Fyers Web',
        data: 'Fyers Data API',
        expired_fno: 'Expired F&O',
        delta_sidecar: 'Live Patch',
    };
    const TRIGGER_LABELS = {
        initial_load: 'Initial Load', initial: 'Initial Load', scroll_back: 'Chart Scroll',
        gap_fill: 'Gap Repair', bg_fill: 'Background Sync', bg_extend: 'Background Sync',
        live_tail: 'Live Update', manual: 'Manual Download', force_refresh: 'Re-download', auto: 'Auto Sync',
    };

    function friendlyRetention(it) {
        if (it.ttlInfo?.pinnedByPaper) {
            const accs = Array.isArray(it.ttlInfo.pinnedAccounts) && it.ttlInfo.pinnedAccounts.length ? it.ttlInfo.pinnedAccounts.join(', ') : '';
            return { main: 'Kept Forever', sub: accs ? `Used by ${accs}` : 'Pinned by Strategy Account' };
        }
        if (it.tier === 'daily') return { main: 'Kept Forever', sub: 'Daily history never auto-deletes' };
        if (it.tier === 'seconds') return { main: 'Last 30 Days', sub: it.ttlInfo?.label || 'Older bars trimmed automatically' };
        const lbl = String(it.ttlInfo?.label || '').replace(/^\d+d idle ·\s*/i, '');
        return { main: lbl ? `Auto-clean in ${lbl}` : 'Auto-clean (7d idle)', sub: 'Opening chart resets timer' };
    }

    function friendlyActivityBadge(c, fmtDur) {
        if (!c.ok) return { cls: 'err', text: c.status ? `Failed (${c.status})` : 'Failed' };
        if (c.outcome === 'end_reached' || c.completeness === 'end_reached') return { cls: 'info', text: 'Start Reached' };
        if (c.outcome === 'no_data_200' || c.completeness === 'no_data') return { cls: 'ok', text: 'Market Closed' };
        if (c.completeness === 'truncated') return { cls: 'warn', text: `Partial (${c.gotFromSec && c.gotToSec ? fmtDur(c.gotToSec - c.gotFromSec) : '?'})` };
        if (c.coverageState === 'duplicate') return { cls: 'mut', text: c.reason === 'force_refresh' ? 'Refreshed' : 'Already Saved' };
        if (c.coverageState === 'partial') return { cls: 'info', text: `+${fmtDur(c.newSec)} New` };
        return { cls: 'ok', text: 'Saved' };
    }

    function renderOverviewTab(sel, h) {
        const { fmtIst, fmtDur, fmtBarsCompact, fmtBytes, isBaseTF, confirmDel } = h;
        const totBars = Number(sel.totalBars ?? sel.barCount ?? 0);
        const totBytes = Number(sel.totalBytes ?? sel.compressedBytes ?? 0);
        const spanDays = sel.spanStartSec && sel.spanEndSec ? fmtDur(sel.spanEndSec - sel.spanStartSec) : '—';
        const ret = friendlyRetention(sel);
        const partCount = Number(sel.v3?.partCount || 0);
        const storageSub = partCount > 0
            ? `Optimized · ${partCount} ${sel.policy === 'yearly' ? 'yearly' : (sel.policy === 'daily' ? 'daily' : 'fast')} ${partCount === 1 ? 'file' : 'files'}`
            : (Number(sel.deltaBars || 0) > 0 ? `Includes ${Number(sel.deltaBars).toLocaleString()} recent live bars` : 'Single compressed file');
        const todos = [...(sel.internalGaps || []), ...(sel.failedSpans || [])];
        const minS = Number(sel.spanStartSec || 0), maxS = Number(sel.spanEndSec || 0), spanS = maxS > minS ? maxS - minS : 0;
        const gapTicks = spanS > 0 ? todos.slice(0, 18).map((g) => {
            const l = Math.max(0, Math.min(99, ((g.from - minS) / spanS) * 100));
            const w = Math.max(0.9, Math.min(100 - l, ((g.to - g.from) / spanS) * 100));
            return `<span class="cm-tl-gap" style="left:${l.toFixed(1)}%;width:${w.toFixed(1)}%;" title="${esc(`${fmtIst(g.from)} → ${fmtIst(g.to)}`)}"></span>`;
        }).join('') : '';

        const nowSec = Math.floor(Date.now() / 1000);
        const toDateVal = (sec) => new Date(sec * 1000).toISOString().slice(0, 10);
        const defFrom = toDateVal(minS || nowSec - 90 * 86400);
        const defTo = toDateVal(maxS || nowSec);
        const unusedNotice = !isBaseTF(sel.res) ? `<div class="cm-alert"><div><strong style="color:var(--fr-warn);">Unused legacy timeframe</strong><div style="font-size:11px;color:var(--fr-mut);margin-top:2px;">Charts automatically build this from ${sel.tier === 'daily' ? '1D' : (sel.tier === 'seconds' ? '5s' : '1m')} data. Safe to delete.</div></div><button id="tv-cm-del-sel" type="button" class="cm-btn cm-btn-danger">${confirmDel ? 'Confirm Delete?' : 'Delete'}</button></div>` : '';
        const gapAlert = todos.length ? `<div class="cm-alert"><div><strong style="color:var(--fr-warn);">${todos.length} missing interval${todos.length === 1 ? '' : 's'} detected</strong><div style="font-size:11px;color:var(--fr-mut);margin-top:2px;">Newest: ${esc(fmtIst(todos[0].from))} → ${esc(fmtIst(todos[0].to))} (${fmtDur(todos[0].to - todos[0].from)})</div></div><button type="button" id="tv-cm-fill-gaps" data-cm-action="fill-gaps" class="cm-btn cm-btn-pri">Repair Gaps</button></div>` : '';

        return `${unusedNotice}${gapAlert}
        <div class="cm-kpis">
            <div class="cm-kpi"><span class="cm-kl">Coverage</span><span class="cm-kv" title="${esc(sel.spanStartSec ? `${fmtIst(sel.spanStartSec)} → ${fmtIst(sel.spanEndSec)}` : '')}">${esc(spanDays)}</span><span class="cm-ks">${sel.spanStartSec ? `${esc(fmtIst(sel.spanStartSec))} → ${esc(fmtIst(sel.spanEndSec))}` : 'Empty'}<br>${sel.isEndReached ? 'Earliest history reached' : 'More loads on scroll'}</span></div>
            <div class="cm-kpi"><span class="cm-kl">Data Size</span><span class="cm-kv">${esc(fmtBytes(totBytes))}</span><span class="cm-ks">${esc(fmtBarsCompact(totBars))} bars (${totBars.toLocaleString()})<br>${esc(storageSub)}</span></div>
            <div class="cm-kpi"><span class="cm-kl">Retention</span><span class="cm-kv">${esc(ret.main)}</span><span class="cm-ks">${esc(ret.sub)}</span></div>
        </div>
        <div class="cm-card">
            <div class="cm-card-hd"><span class="cm-card-title">Coverage Timeline</span><span style="font-size:11px;color:${todos.length ? 'var(--fr-warn)' : 'var(--fr-ok)'};font-weight:700;">${todos.length ? `${todos.length} gap${todos.length === 1 ? '' : 's'}` : 'Continuous · No gaps'}</span></div>
            <div class="cm-tl-big"><span class="cm-tl-fill"></span>${gapTicks}</div>
            <div style="display:flex;justify-content:space-between;font-size:10.5px;color:var(--fr-mut);font-variant-numeric:tabular-nums;"><span>${sel.spanStartSec ? esc(fmtIst(sel.spanStartSec)) : '—'}</span><span>${sel.spanEndSec ? esc(fmtIst(sel.spanEndSec)) : '—'}</span></div>
        </div>
        <div class="cm-card">
            <div class="cm-card-hd">
                <span class="cm-card-title">Download or Update Range</span>
                <div style="display:flex;gap:4px;">
                    <button type="button" class="cm-btn cm-btn-sm" data-cm-preset-days="90">3M</button>
                    <button type="button" class="cm-btn cm-btn-sm" data-cm-preset-days="365">1Y</button>
                    <button type="button" class="cm-btn cm-btn-sm" data-cm-preset-days="1825">5Y</button>
                    <button type="button" class="cm-btn cm-btn-sm" data-cm-preset-days="7300">MAX</button>
                </div>
            </div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <input id="tv-cm-from" type="date" class="cm-inp" value="${defFrom}" />
                <span style="color:var(--fr-mut);">→</span>
                <input id="tv-cm-to" type="date" class="cm-inp" value="${defTo}" />
                <button id="tv-cm-fetch-range" type="button" class="cm-btn cm-btn-pri">Download Missing</button>
                <button id="tv-cm-force-range" type="button" class="cm-btn">Re-download</button>
            </div>
        </div>`;
    }

    function renderPartitionsTab(sel, h) {
        const { fmtBytes, fmtBarsCompact, isBaseTF } = h;
        const pMap = sel.partitions && typeof sel.partitions === 'object' ? sel.partitions : null;
        const keys = pMap ? Object.keys(pMap).sort().reverse() : [];
        if (!keys.length) {
            const canMig = isBaseTF(sel.res) && Number(sel.barCount || 0) >= 1000 && Boolean(root.TVCacheHub?.migrateToV3);
            const polText = sel.policy === 'yearly' ? 'one compressed file per year' : (sel.policy === 'rolling_30d' ? 'a rolling 30-day file' : (sel.policy === 'daily' ? 'one file per day' : 'a single fast file'));
            return `<div class="cm-card" style="align-items:flex-start;">
                <span class="cm-card-title">Single-file storage</span>
                <div style="font-size:11.5px;color:var(--fr-mut);line-height:1.45;">This series is currently stored as one compressed blob (${esc(fmtBytes(sel.totalBytes ?? sel.compressedBytes))}). Splitting it into ${esc(polText)} makes charts load faster and prevents browser memory spikes.</div>
                ${canMig ? `<button id="tv-cm-mig-v3" type="button" class="cm-btn cm-btn-pri">Optimize Storage Now</button>` : ''}
            </div>`;
        }
        const stMode = String(sel.storage || 'opfs').toUpperCase();
        const tiles = keys.map((pid) => {
            const p = pMap[pid] || {};
            const sealed = p.state === 'sealed';
            return `<button type="button" class="cm-ptile ${sealed ? 'sealed' : 'open'}" data-cm-part-redl="${esc(pid)}" title="Click to re-download ${esc(pid)}">
                <span class="cm-ptile-id">${esc(pid === 'all' ? 'All History' : (pid === 'rolling_30d' ? 'Last 30d' : pid))}</span>
                <span class="cm-ptile-sub">${esc(fmtBytes(p.bytes || 0))} · ${esc(fmtBarsCompact(p.bars || 0))}</span>
                <span class="cm-ptile-st">${sealed ? 'Locked' : 'Live'}</span>
            </button>`;
        }).join('');
        return `<div class="cm-card">
            <div class="cm-card-hd"><span class="cm-card-title">${keys.length} Partition${keys.length === 1 ? '' : 's'} · ${esc(stMode)} Storage</span><span class="cm-pill ok">Verified</span></div>
            <div style="font-size:11px;color:var(--fr-mut);">Past years stay locked so updates never rewrite old history. Click any tile to refresh that window.</div>
            <div class="cm-part-grid">${tiles}</div>
        </div>`;
    }

    function renderActivityTab(sel, h) {
        const { fmtIst, fmtDur, fmtBytes } = h;
        const ws = sel.wasteStats || {};
        const calls = Array.isArray(sel.callHistory) ? sel.callHistory : [];
        if (!calls.length) return `<div class="cm-card"><div style="font-size:11.5px;color:var(--fr-mut);text-align:center;padding:12px;">No network syncs this session — loaded straight from local storage.</div></div>`;
        const rows = calls.slice(0, 18).map((c) => {
            const badge = friendlyActivityBadge(c, fmtDur);
            const src = SOURCE_LABELS[String(c.endpoint || '').toLowerCase()] || (c.endpoint ? String(c.endpoint).replace(/_/g, ' ') : 'Sync');
            const trig = TRIGGER_LABELS[String(c.reason || 'auto').toLowerCase()] || String(c.reason || 'Sync').replace(/_/g, ' ');
            const range = c.fromSec && c.toSec ? `${fmtIst(c.fromSec)} → ${fmtIst(c.toSec)} (${fmtDur(c.toSec - c.fromSec)})` : '';
            const extra = [Number(c.bars || 0) > 0 ? `${Number(c.bars).toLocaleString()} bars` : '', c.rawBytes ? fmtBytes(c.rawBytes) : ''].filter(Boolean).join(' · ');
            return `<div class="cm-act-row">
                <div style="min-width:0;">
                    <div style="font-weight:700;color:var(--fr-fg);">${esc(trig)} <span style="font-weight:500;color:var(--fr-mut);">· ${esc(src)}</span></div>
                    <div style="font-size:10.5px;color:var(--fr-mut);margin-top:1px;">${esc(fmtIst(Math.floor((c.atMs || 0) / 1000), true))}${range ? ` · ${esc(range)}` : ''}${extra ? ` · ${esc(extra)}` : ''}</div>
                </div>
                <span class="cm-pill ${badge.cls}">${esc(badge.text)}</span>
            </div>`;
        }).join('');
        return `<div style="display:flex;align-items:center;justify-content:space-between;font-size:11px;color:var(--fr-mut);">
            <span>${Number(ws.totalCalls || calls.length)} recent sync${(ws.totalCalls || calls.length) === 1 ? '' : 's'}${ws.duplicateCalls ? ` · ${ws.duplicateCalls} already saved` : ''}</span>
            <button id="tv-cm-reset-cov" type="button" class="cm-btn cm-btn-sm" title="Re-check missing bars in the last 30 days (keeps older history locked)">Re-check 30d</button>
        </div><div class="cm-act-list">${rows}</div>`;
    }

    function renderDetailHtml(sel, tab, h) {
        if (!sel) {
            return `<div class="cm-det-pane" style="align-items:center;justify-content:center;padding:28px;text-align:center;">
                <div style="font-size:13px;font-weight:700;color:var(--fr-fg);">Select a ticker to inspect</div>
                <div style="font-size:11.5px;color:var(--fr-mut);margin-top:4px;max-width:280px;">View coverage, optimize storage, repair missing bars, or manage individual years.</div>
            </div>`;
        }
        const { isBaseTF, confirmDel } = h;
        const todos = (sel.internalGaps?.length || 0) + (sel.failedSpans?.length || 0);
        const hCls = todos ? 'warn' : ((!sel.barCount && !sel.ranges?.length) ? 'mut' : 'ok');
        const hLbl = todos ? `${todos} Gap${todos === 1 ? '' : 's'}` : ((!sel.barCount && !sel.ranges?.length) ? 'Empty' : 'Healthy');
        const showOpt = isBaseTF(sel.res) && sel.engine !== 'v3' && Number(sel.barCount || 0) >= 1000 && Boolean(root.TVCacheHub?.migrateToV3);
        const partN = Number(sel.v3?.partCount || 0);
        const tfName = h.fmtTfName(sel.res);
        const activeTab = (tab === 'partitions' || tab === 'activity') ? tab : 'overview';
        const body = activeTab === 'partitions' ? renderPartitionsTab(sel, h) : (activeTab === 'activity' ? renderActivityTab(sel, h) : renderOverviewTab(sel, h));

        return `<div class="cm-det-pane">
            <div class="cm-det-hd">
                <div class="cm-det-title">
                    <div style="min-width:0;">
                        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;"><span class="cm-det-sym">${esc(sel.symbol)}</span><span class="cm-pill ${hCls}">${esc(hLbl)}</span></div>
                        <div class="cm-det-meta">${esc(sel.friendlyBroker || sel.broker)} · ${esc(tfName)}${partN ? ` · ${partN} ${sel.policy === 'yearly' ? 'years' : 'files'}` : ''}</div>
                    </div>
                    <div style="display:flex;gap:6px;flex-wrap:wrap;">
                        ${todos ? `<button type="button" id="tv-cm-fill-gaps" data-cm-action="fill-gaps" class="cm-btn cm-btn-pri cm-btn-sm">Repair (${todos})</button>` : ''}
                        ${showOpt ? `<button id="tv-cm-mig-v3" type="button" class="cm-btn cm-btn-pri cm-btn-sm" title="Split into fast partitioned files (keeps data safe)">Optimize</button>` : ''}
                        <button id="tv-cm-del-sel" type="button" class="cm-btn cm-btn-danger cm-btn-sm">${confirmDel ? 'Confirm?' : 'Delete'}</button>
                    </div>
                </div>
                <div class="cm-subtabs">
                    <button type="button" class="${activeTab === 'overview' ? 'active' : ''}" data-cm-subtab="overview">Overview</button>
                    <button type="button" class="${activeTab === 'partitions' ? 'active' : ''}" data-cm-subtab="partitions">Partitions${partN ? ` (${partN})` : ''}</button>
                    <button type="button" class="${activeTab === 'activity' ? 'active' : ''}" data-cm-subtab="activity">Activity${sel.callHistory?.length ? ` (${sel.callHistory.length})` : ''}</button>
                </div>
            </div>
            <div class="cm-det-body">${body}</div>
        </div>`;
    }

    const api = { renderDetailHtml };
    if (root) root.TVCacheDetailView = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
