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
        return { main: lbl || '7d idle TTL', sub: 'Opening chart resets timer' };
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
        const reviewHtml = h.reviewHtml || '';
        const unusedNotice = !isBaseTF(sel.res) ? `<div class="cm-alert"><div><strong style="color:var(--fr-warn);">Unused legacy timeframe</strong><div style="font-size:11px;color:var(--fr-mut);margin-top:2px;">Charts automatically build this from ${sel.tier === 'daily' ? '1D' : (sel.tier === 'seconds' ? '5s' : '1m')} data. Safe to delete.</div></div><button id="tv-cm-del-sel" type="button" class="cm-btn cm-btn-danger">${confirmDel ? 'Confirm Delete?' : 'Delete'}</button></div>` : '';
        const gapAlert = todos.length ? `<div class="cm-alert"><div><strong style="color:var(--fr-warn);">${todos.length} missing interval${todos.length === 1 ? '' : 's'} detected</strong><div style="font-size:11px;color:var(--fr-mut);margin-top:2px;">Newest: ${esc(fmtIst(todos[0].from))} → ${esc(fmtIst(todos[0].to))} (${fmtDur(todos[0].to - todos[0].from)})</div></div><button type="button" id="tv-cm-fill-gaps" data-cm-action="fill-gaps" class="cm-btn cm-btn-pri">Repair Gaps</button></div>` : '';

        return `${reviewHtml}${h.rebuildHtml || ''}${unusedNotice}${gapAlert}${h.inceptionHtml || ''}${h.hfCardHtml || ''}${h.tiersHtml || ''}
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
            <div class="cm-range-row">
                <input id="tv-cm-from" type="date" class="cm-inp" value="${defFrom}" />
                <span style="color:var(--fr-mut);">→</span>
                <input id="tv-cm-to" type="date" class="cm-inp" value="${defTo}" />
                <button id="tv-cm-fetch-range" type="button" class="cm-btn cm-btn-pri cm-btn-sm">Download Missing</button>
                <button id="tv-cm-force-range" type="button" class="cm-btn cm-btn-sm" title="Downloads fresh data and compares before changing local files (default = Keep Existing)">Re-download &amp; Compare</button>
                ${String(sel.broker || '').toUpperCase().startsWith('MT5') && h.skipHfHtml ? h.skipHfHtml : ''}
            </div>
        </div>`;
    }

    function renderPartitionsTab(sel, h) {
        const { fmtBytes, fmtBarsCompact, isBaseTF, confirmPartId } = h;
        const pMap = sel.partitions && typeof sel.partitions === 'object' ? sel.partitions : null;
        const keys = pMap ? Object.keys(pMap).sort().reverse() : [];
        const isYearly = sel.policy === 'yearly' || String(sel.res || '') === '1';
        const isDailyAll = sel.policy === 'single_forever' || String(sel.res || '').toUpperCase() === 'D';
        const isMonthly2m = sel.policy === 'monthly_2m' || /S$/i.test(String(sel.res || ''));
        const isMt5 = String(sel.broker || '').toUpperCase().startsWith('MT5');
        const hfCmp = h.hfCompare || null;
        const vpsStats = h.vpsStats || null;
        const inspectedId = String(h.inspectedPartId || '');
        if (!keys.length && !isMonthly2m) {
            const canMig = isBaseTF(sel.res) && Number(sel.barCount || 0) >= 1000 && Boolean(root.TVCacheHub?.migrateToV3);
            const polText = isYearly ? 'one locked file per year' : (sel.policy === 'daily' ? 'one file per day' : 'one single forever file');
            return `<div class="cm-card" style="align-items:flex-start;">
                <span class="cm-card-title">Single-file storage</span>
                <div style="font-size:11.5px;color:var(--fr-mut);line-height:1.45;">This series is currently stored as one compressed blob (${esc(fmtBytes(sel.totalBytes ?? sel.compressedBytes))}). Splitting it into ${esc(polText)} makes charts load faster and prevents browser memory spikes.</div>
                ${canMig ? `<button id="tv-cm-mig-v3" type="button" class="cm-btn cm-btn-pri">Optimize Storage Now</button>` : ''}
            </div>`;
        }
        const stMode = String(sel.storage || 'opfs').toUpperCase();
        const curYr = new Date().getUTCFullYear();
        const plan = root.TVPartitionPlan;
        const hfPartYears = (isYearly && Array.isArray(hfCmp?.hfOnlyParts)) ? hfCmp.hfOnlyParts.filter((k) => /^\d{4}$/.test(k)).map(Number) : [];
        const yearKeys = isYearly ? keys.filter((k) => /^\d{4}$/.test(k)).map(Number).concat(hfPartYears) : [];
        const srvIncYr = Number(sel.inceptionYear || (sel.serverFirstMs > 0 ? new Date(sel.serverFirstMs).getUTCFullYear() : 0));
        const dailyRefYr = Number(h.dailyInceptionYear || 0);
        const effIncYr = [srvIncYr, dailyRefYr, yearKeys.length ? Math.min(...yearKeys) : 0, sel.spanStartSec ? new Date(sel.spanStartSec * 1000).getUTCFullYear() : 0].filter((y) => y >= 1970);
        const minYr = effIncYr.length ? Math.min(...effIncYr) : curYr;
        const incMs = Number(sel.serverFirstMs || h.dailyFirstMs || (sel.spanStartSec ? sel.spanStartSec * 1000 : 0));
        const incBadge = incMs > 0 ? `<span class="cm-pill info" title="Anchored to ${esc(sel.inceptionSource || 'daily server history')} — pre-inception years are hidden">Inception: ${esc(h.fmtIst(Math.floor(incMs / 1000)))}</span>` : '';
        const modeTxt = sel.testerMode === 'isolated_tester' ? 'Strategy Tester HCC' : 'Live HCC Sync';
        const curPrev5s = (isMonthly2m && plan?.currentAndPrevYm) ? [plan.currentAndPrevYm().curYm, plan.currentAndPrevYm().prevYm] : [];
        const vpsTkcMonths = (isMonthly2m && vpsStats?.tkc?.by_month) ? Object.keys(vpsStats.tkc.by_month) : [];
        const vpsCpMonths = (isMonthly2m && vpsStats?.checkpoints_5s) ? Object.keys(vpsStats.checkpoints_5s) : [];
        const allGridIds = isYearly
            ? Array.from({ length: Math.max(1, curYr - minYr + 1) }, (_, i) => String(curYr - i))
            : Array.from(new Set(curPrev5s.concat(keys, hfCmp?.hfOnlyParts || [], vpsTkcMonths, vpsCpMonths))).sort().reverse();
        const missingYears = isYearly ? allGridIds.filter((id) => !pMap[id]) : [];
        const tiles = allGridIds.map((pid) => {
            const p = pMap[pid] || null;
            const hfSt = hfCmp?.byPartId?.[pid]?.status || '';
            const selCls = inspectedId === pid ? ' selected' : '';
            if (!p) {
                const isHfOnly = hfSt === 'hf_only';
                const tkcB = isMonthly2m ? Number(vpsStats?.tkc?.by_month?.[pid] || 0) : 0;
                const cp = isMonthly2m ? vpsStats?.checkpoints_5s?.[pid] : null;
                const cls = isHfOnly ? 'hf-only' : (tkcB > 0 || cp ? 'vps-tkc' : 'missing');
                const sub = isHfOnly ? 'Cloud Archive' : (cp ? `${cp.days_done}d saved` : (tkcB > 0 ? `${fmtBytes(tkcB)} .tkc` : 'Not cached'));
                const stTxt = isHfOnly ? 'Cloud Only' : (cp ? 'Resumable' : (tkcB > 0 ? 'On VPS Ticks' : '+ Click Info'));
                return `<button type="button" class="cm-ptile ${cls}${selCls}" data-cm-part-inspect="${esc(pid)}" title="Click to inspect local, cloud & VPS details for ${esc(pid)}">
                    <span class="cm-ptile-id">${esc(pid)}</span>
                    <span class="cm-ptile-sub">${esc(sub)}</span>
                    <span class="cm-ptile-st">${esc(stTxt)}</span>
                </button>`;
            }
            const sealed = p.state === 'sealed';
            const resLbl = plan?.classifyPartitionResolution ? plan.classifyPartitionResolution(sel.res, pid, p) : '';
            const isFull = resLbl === '1m' || resLbl === '1D' || resLbl === '5S';
            const isBrokerCoarse = Boolean(isYearly && resLbl && resLbl !== '1m');
            const badgeTxt = isBrokerCoarse ? `~${resLbl}` : resLbl;
            const resBadge = badgeTxt ? `<span class="cm-ptile-res${isFull && !isBrokerCoarse ? ' full' : ''}" title="${isBrokerCoarse ? `Downloaded strictly as 1m (M1) — broker only stores ~${resLbl} spacing for ${pid}` : `${resLbl} resolution`}">${esc(badgeTxt)}</span>` : '';
            const hcc = p.hcc || null;
            const hccWarn = Boolean(hcc && hcc.verified === false);
            const stTxt = hccWarn ? 'HCC Check' : (hfSt === 'sha_diff' ? 'Data Diff' : (hfSt === 'hf_match' ? 'Both · ✓' : (hfSt === 'local_only' ? 'Local Only' : (sealed ? 'Locked' : 'Live'))));
            const tileCls = hccWarn ? 'hcc-miss' : (hfSt === 'sha_diff' ? 'sha-diff' : (hfSt === 'local_only' ? 'local-only' : (sealed ? 'sealed' : 'open')));
            return `<button type="button" class="cm-ptile ${tileCls}${selCls}" data-cm-part-inspect="${esc(pid)}" title="Click to inspect local, cloud & VPS disk details for ${esc(pid)}">
                <div style="display:flex;align-items:center;gap:4px;width:100%;"><span class="cm-ptile-id">${esc(pid === 'all' ? 'All History' : (pid === 'rolling_30d' ? 'Last 30d' : pid))}</span>${resBadge}</div>
                <span class="cm-ptile-sub">${esc(fmtBytes(p.bytes || 0))} · ${esc(fmtBarsCompact(p.bars || 0))}</span>
                <span class="cm-ptile-st">${esc(stTxt)}</span>
            </button>`;
        }).join('');
        const pickerOpts = isYearly ? allGridIds.map((id) => `<option value="${id}">${id}${pMap[id] ? (pMap[id].state === 'sealed' ? ' (Locked)' : ' (Live)') : ' (Missing)'}</option>`).join('') : '';
        const actionRow = isYearly
            ? `<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <select id="tv-cm-year-pick" class="cm-inp" style="height:26px;">${pickerOpts}</select>
                <button id="tv-cm-year-dl" type="button" class="cm-btn cm-btn-sm cm-btn-pri">Download / Compare Year</button>
                <button id="tv-cm-diff-full" type="button" class="cm-btn cm-btn-sm" title="Re-downloads every cached year one by one, auto-merges pure additions, and asks review before any edit/removal">Compare All Years</button>
                ${isMt5 ? `<button id="tv-cm-sync-inc-full" type="button" class="cm-btn cm-btn-sm" title="1D (skips if fresh+cloud-sealed) → 1m (skips sealed cloud years) → uploads newly completed contiguous years">Smart Sync All</button>` : ''}
                ${missingYears.length ? `<button id="tv-cm-missing-yrs" type="button" class="cm-btn cm-btn-sm">Download ${missingYears.length} Missing</button>` : ''}
                ${isMt5 && h.skipHfHtml ? h.skipHfHtml : ''}
            </div>`
            : (isDailyAll
                ? `<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;"><button id="tv-cm-diff-full" type="button" class="cm-btn cm-btn-sm cm-btn-pri">Compare Daily (1 file)</button>${isMt5 && h.skipHfHtml ? h.skipHfHtml : ''}<span style="font-size:10.5px;color:var(--fr-mut);">Daily stays in one permanent file (all.parquet) and defines the true inception date for 1m.</span></div>`
                : (isMonthly2m
                    ? (h.workflow5sHtml || `<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">${isMt5 ? `<button id="tv-cm-5s-sync-2m" type="button" class="cm-btn cm-btn-sm cm-btn-pri">Sync Prev + Active (2 mo)</button>` : ''}${keys.length ? `<button id="tv-cm-diff-full" type="button" class="cm-btn cm-btn-sm">Compare Cached</button>` : ''}${isMt5 && h.skipHfHtml ? h.skipHfHtml : ''}</div>`)
                    : ''));
        const desc = isYearly
            ? `Click any year tile to inspect Browser Cache, Cloud Archive (HF), and VPS .hcc details. (${modeTxt} · broker ~15m/~1h/~1D badges show spacing inside M1.)`
            : (isDailyAll ? 'Click All History below to inspect local vs HF vs VPS .hcc details.' : 'Prev full month + active month stay in browser cache; older months archive to HF so VPS .tkc tick disk stays lean.');
        return `${h.reviewHtml || ''}${h.rebuildHtml || ''}${h.hfCardHtml || ''}${h.tiersHtml || ''}<div class="cm-card">
            <div class="cm-card-hd"><span class="cm-card-title">${keys.length} Cached · ${allGridIds.length} Total · ${esc(stMode)}</span><div style="display:flex;gap:5px;flex-wrap:wrap;">${incBadge}<span class="cm-pill ok">${isYearly ? '1m · Sealed Past Yrs' : (isDailyAll ? '1D · Single File' : '5s · Prev + Active Mo')}</span></div></div>
            <div style="font-size:11px;color:var(--fr-mut);">${esc(desc)} Click any tile to slide open its comparison drawer.</div>
            ${actionRow}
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
        const { isBaseTF, confirmDel, confirmPartId } = h;
        const todos = (sel.internalGaps?.length || 0) + (sel.failedSpans?.length || 0);
        const hCls = todos ? 'warn' : ((!sel.barCount && !sel.ranges?.length) ? 'mut' : 'ok');
        const hLbl = todos ? `${todos} Gap${todos === 1 ? '' : 's'}` : ((!sel.barCount && !sel.ranges?.length) ? 'Empty' : 'Healthy');
        const showOpt = isBaseTF(sel.res) && sel.engine !== 'v3' && Number(sel.barCount || 0) >= 1000 && Boolean(root.TVCacheHub?.migrateToV3);
        const partN = Number(sel.v3?.partCount || 0);
        const tfName = h.fmtTfName(sel.res);
        const isSelMt5 = String(sel.broker || '').toUpperCase().startsWith('MT5');
        const activeTab = (tab === 'partitions' || tab === 'activity' || (tab === 'integrity' && isSelMt5)) ? tab : 'overview';
        const integrityEmpty = `<div class="cm-card"><div class="cm-card-title">MT5 Integrity &amp; External 1D Audit</div><div style="font-size:11.5px;color:var(--fr-mut);">Click <b>Ext 1D Check</b> above to verify trading-day presence against Binance/Yahoo (±28d schedule + holiday spans, never OHLC).</div></div>`;
        const renderIntegrityTab = () => `${h.rebuildHtml || ''}${h.hfCardHtml || ''}${h.anomHtml || integrityEmpty}`;
        const body = activeTab === 'partitions' ? renderPartitionsTab(sel, h)
            : (activeTab === 'integrity' ? renderIntegrityTab()
                : (activeTab === 'activity' ? renderActivityTab(sel, h) : renderOverviewTab(sel, h)));

        const siblings = Array.isArray(h.siblings) ? h.siblings : [sel];
        const gapCountOf = (s) => (s?.internalGaps?.length || 0) + (s?.failedSpans?.length || 0);
        const tfLblOf = (r) => (String(r || '').toUpperCase() === '5S' ? '5s' : (String(r || '').toUpperCase().startsWith('D') || String(r || '').toUpperCase() === '1D' ? '1D' : '1m'));
        const swServers = Array.from(new Set(siblings.map((s) => s.broker)));
        const swTfs = ['5S', '1', 'D'];
        const serverPills = swServers.length > 1 ? `<div class="cm-switch-row"><span class="cm-sw-lbl">Server</span>${swServers.map((brk) => {
            const brkSibs = siblings.filter((s) => s.broker === brk);
            const brkGaps = brkSibs.reduce((sum, s) => sum + gapCountOf(s), 0);
            const match = (brkGaps && brk !== sel.broker ? brkSibs.find((s) => gapCountOf(s) > 0) : null) || brkSibs.find((s) => s.res === sel.res) || brkSibs[0];
            const lbl = match?.friendlyBroker || brk;
            const act = brk === sel.broker;
            const hasHf = Boolean(h.hfServers && h.hfServers.has(brk));
            return `<button type="button" class="cm-sw-pill${act ? ' active' : ''}${brkGaps ? ' warn' : ''}" data-cm-select="${esc(match.key)}">${esc(lbl)}${hasHf ? `<span class="cm-sw-hf" title="Archived on Hugging Face">HF</span>` : ''}${brkGaps ? `<span class="cm-sw-badge">${brkGaps}</span>` : ''}</button>`;
        }).join('')}</div>` : '';
        const tfMatches = swTfs.map((tf) => ({ tf, hit: siblings.find((s) => s.broker === sel.broker && (String(s.res).toUpperCase() === tf || (tf === 'D' && String(s.res).toUpperCase() === '1D'))) })).filter((x) => x.hit || (isSelMt5 && x.tf === '5S'));
        const tfPills = tfMatches.length > 1 ? `<div class="cm-switch-row"><span class="cm-sw-lbl">TF</span>${tfMatches.map(({ tf, hit }) => {
            const lbl = tf === '5S' ? '5s' : (tf === 'D' ? '1D' : '1m');
            const tgtKey = hit ? hit.key : `${sel.broker}:${sel.symbol}::5S`;
            const act = hit ? hit.key === sel.key : tgtKey === sel.key;
            const gCnt = hit ? gapCountOf(hit) : 0;
            return `<button type="button" class="cm-sw-pill${act ? ' active' : ''}${gCnt ? ' warn' : ''}" data-cm-select="${esc(tgtKey)}">${lbl}${gCnt ? `<span class="cm-sw-badge">${gCnt}</span>` : ''}</button>`;
        }).join('')}</div>` : '';
        const otherGapSibs = siblings.filter((s) => s.key !== sel.key && gapCountOf(s) > 0);
        const totalOtherGaps = otherGapSibs.reduce((sum, s) => sum + gapCountOf(s), 0);
        const otherGapBanner = totalOtherGaps > 0 ? `<div class="cm-gap-jump">
            <div style="font-size:11px;font-weight:700;color:var(--fr-warn);">${totalOtherGaps} gap${totalOtherGaps === 1 ? '' : 's'} on other ${esc(sel.symbol)} feed${otherGapSibs.length === 1 ? '' : 's'} — click to open directly:</div>
            <div class="cm-gap-chips">${otherGapSibs.map((s) => {
                const gn = gapCountOf(s);
                return `<button type="button" class="cm-gap-chip" data-cm-select="${esc(s.key)}">${esc(s.friendlyBroker || s.broker)} · ${esc(tfLblOf(s.res))} <b>(${gn} gap${gn === 1 ? '' : 's'})</b> →</button>`;
            }).join('')}</div>
        </div>` : '';

        const incAudit = h.inceptionAudit || null;
        const incHdrPill = incAudit?.summaryPill
            ? `<button type="button" class="cm-pill ${incAudit.hasMismatch ? 'warn' : (incAudit.refMs > 0 ? 'info' : 'mut')}" data-cm-subtab="overview" style="cursor:pointer;" title="${incAudit.hasMismatch ? esc(incAudit.diffs.map((d) => d.text).join(' · ')) : 'Compare Server, Local VPS, HF Cloud & Browser Cache inception dates'}">${incAudit.hasMismatch ? '⚠ ' : ''}${esc(incAudit.summaryPill)}</button>`
            : '';
        const am = h.anomMeta || null;
        const intBadge = am ? (am.hardCnt > 0 ? `<span class="cm-tab-cnt ${am.issueCnt > 0 ? 'err' : 'warn'}">${am.hardCnt}</span>` : `<span class="cm-tab-cnt ok">✓</span>`) : '';

        return `<div class="cm-det-pane">
            <div class="cm-det-hd">
                <div class="cm-det-title">
                    <div style="min-width:0;">
                        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;"><span class="cm-det-sym">${esc(sel.symbol)}</span><span class="cm-pill ${hCls}">${esc(hLbl)}</span>${incHdrPill}</div>
                        <div class="cm-det-meta">${esc(sel.friendlyBroker || sel.broker)} · ${esc(tfName)}${partN ? ` · ${partN} ${sel.policy === 'yearly' ? 'years' : 'files'}` : ''}</div>
                    </div>
                    <div style="display:flex;gap:6px;flex-wrap:wrap;">
                        ${todos ? `<button type="button" id="tv-cm-fill-gaps" data-cm-action="fill-gaps" class="cm-btn cm-btn-pri cm-btn-sm">Repair (${todos})</button>` : ''}
                        ${showOpt ? `<button id="tv-cm-mig-v3" type="button" class="cm-btn cm-btn-pri cm-btn-sm" title="Split into fast partitioned files (keeps data safe)">Optimize</button>` : ''}
                        <button id="tv-cm-del-sel" type="button" class="cm-btn cm-btn-danger cm-btn-sm">${confirmDel ? 'Confirm?' : 'Delete'}</button>
                    </div>
                </div>
                ${(serverPills || tfPills) ? `<div class="cm-switch-grid">${serverPills}${tfPills}</div>` : ''}
                <div class="cm-subtabs">
                    <button type="button" class="${activeTab === 'overview' ? 'active' : ''}" data-cm-subtab="overview">Overview</button>
                    <button type="button" class="${activeTab === 'partitions' ? 'active' : ''}" data-cm-subtab="partitions">Partitions${partN ? ` <span class="cm-tab-cnt">${partN}</span>` : ''}</button>
                    ${isSelMt5 ? `<button type="button" class="${activeTab === 'integrity' ? 'active' : ''}" data-cm-subtab="integrity">Integrity${intBadge}</button>` : ''}
                    <button type="button" class="${activeTab === 'activity' ? 'active' : ''}" data-cm-subtab="activity">Activity${sel.callHistory?.length ? ` <span class="cm-tab-cnt">${sel.callHistory.length}</span>` : ''}</button>
                </div>
            </div>
            <div class="cm-det-body"><div class="cm-det-inner">${otherGapBanner}${body}</div></div>
        </div>`;
    }

    const api = { renderDetailHtml };
    if (root) root.TVCacheDetailView = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
