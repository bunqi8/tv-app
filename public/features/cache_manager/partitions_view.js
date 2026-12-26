/* Upgraded Partitions Workspace (`window.TVCachePartitionsView`).
 * Replaces the sparse tile view with:
 *   - Compact 1-line 3-tier summary strip (no duplicate Overview chrome)
 *   - Switchable Table / Grid / Coverage Matrix views + Filter Pills + Sort
 *   - Explicit O/H/V 3-tier status, density sparkbar, clickable per-year Integrity badges
 *   - Multi-select checkboxes + sticky Batch Action Bar (Compare, Pull MT5, Evict Local)
 * Zero localStorage writes, zero network calls during render. */
(function (root) {
    'use strict';

    const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const MONTHS = ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'];
    const EXPECTED_1M_BARS = 525600; // 365 * 1440 (24/7 crypto ceiling; density bar scales cleanly against max in series)

    function fmtUtcShort(ms) {
        const n = Number(ms || 0);
        if (!(n > 0) || !Number.isFinite(n)) return '—';
        try { return new Date(n).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }); } catch (_) { return new Date(n).toISOString().slice(0, 10); }
    }

    function bucketAnomaliesByPart(anomalies, isYearly) {
        const map = {};
        if (!anomalies) return map;
        const touch = (pid) => (map[pid] || (map[pid] = { open: 0, issue: 0, soft: 0, valid: 0, closures: 0, gapMonths: new Set() }));
        const keyFor = (ds) => {
            if (!ds || ds.length < 7) return '';
            return isYearly ? ds.slice(0, 4) : ds.slice(0, 7);
        };
        for (const it of (anomalies.items || [])) {
            const pid = keyFor(String(it?.date || ''));
            if (!pid) continue;
            const b = touch(pid);
            const isSoft = it.kind === 'low_bars' || it.kind === 'hl_incomplete';
            if (it.status === 'accepted') b.valid++;
            else if (it.status === 'issue') { b.issue++; b.gapMonths.add(Number(String(it.date).slice(5, 7))); }
            else if (isSoft) b.soft++;
            else { b.open++; b.gapMonths.add(Number(String(it.date).slice(5, 7))); }
        }
        for (const c of (anomalies.closures || [])) {
            const pid = keyFor(String(c?.date || ''));
            if (pid) touch(pid).closures++;
        }
        return map;
    }

    function buildRows({ sel, h }) {
        const pMap = (sel.partitions && typeof sel.partitions === 'object') ? sel.partitions : {};
        const isYearly = sel.policy === 'yearly' || String(sel.res || '') === '1';
        const isMonthly2m = sel.policy === 'monthly_2m' || /S$/i.test(String(sel.res || ''));
        const isMt5 = String(sel.broker || '').toUpperCase().startsWith('MT5');
        const hfCmp = h.hfCompare || null;
        const hfMan = h.hfMan || null;
        const vpsStats = h.vpsStats || null;
        const plan = root.TVPartitionPlan;
        const curYr = new Date().getUTCFullYear();
        const tfDir = isMonthly2m ? '5S' : (String(sel.res || '').toUpperCase() === 'D' ? '1D' : '1m');
        const hfBucket = (hfMan?.timeframes?.[tfDir]) || {};
        const hfPartYears = (isYearly && Array.isArray(hfCmp?.hfOnlyParts)) ? hfCmp.hfOnlyParts.filter((k) => /^\d{4}$/.test(k)).map(Number) : [];
        const keys = Object.keys(pMap).sort().reverse();
        const yearKeys = isYearly ? keys.filter((k) => /^\d{4}$/.test(k)).map(Number).concat(hfPartYears) : [];
        const srvIncYr = Number(sel.inceptionYear || (sel.serverFirstMs > 0 ? new Date(sel.serverFirstMs).getUTCFullYear() : 0));
        const dailyRefYr = Number(h.dailyInceptionYear || 0);
        const effIncYr = [srvIncYr, dailyRefYr, yearKeys.length ? Math.min(...yearKeys) : 0, sel.spanStartSec ? new Date(sel.spanStartSec * 1000).getUTCFullYear() : 0].filter((y) => y >= 1970);
        const minYr = effIncYr.length ? Math.min(...effIncYr) : curYr;
        const curPrev5s = (isMonthly2m && plan?.currentAndPrevYm) ? [plan.currentAndPrevYm().curYm, plan.currentAndPrevYm().prevYm] : [];
        const vpsTkcMonths = (isMonthly2m && vpsStats?.tkc?.by_month) ? Object.keys(vpsStats.tkc.by_month) : [];
        const vpsCpMonths = (isMonthly2m && vpsStats?.checkpoints_5s) ? Object.keys(vpsStats.checkpoints_5s) : [];
        const allIds = isYearly
            ? Array.from({ length: Math.max(1, curYr - minYr + 1) }, (_, i) => String(curYr - i))
            : Array.from(new Set(curPrev5s.concat(keys, hfCmp?.hfOnlyParts || [], vpsTkcMonths, vpsCpMonths))).sort().reverse();

        const anomByPart = bucketAnomaliesByPart(h.anomalies, isYearly);
        const rawBars = allIds.map((pid) => Number(pMap[pid]?.bars || hfBucket[pid]?.bars || 0));
        const maxBars = Math.max(1, ...rawBars, isYearly ? 350000 : 1);

        return allIds.map((pid) => {
            const p = pMap[pid] || null;
            const he = hfBucket[pid]?.sealed === true ? hfBucket[pid] : null;
            const hfItem = hfCmp?.byPartId?.[pid] || null;
            const hfSt = hfItem?.status || (p ? (p.state === 'sealed' ? 'local_only' : 'live') : (he ? 'hf_only' : 'missing'));
            const bars = Number(p?.bars || he?.bars || 0);
            const opfsBytes = Number(p?.bytes || 0);
            const hfBytes = Number(he?.bytes || 0);
            const vpsBytes = isMt5 && vpsStats?.success
                ? (isMonthly2m ? Number(vpsStats.tkc?.by_month?.[pid] || 0) : Number(vpsStats.hcc?.by_year?.[pid] || (pid === 'all' ? vpsStats.hcc?.bytes : 0) || 0))
                : 0;
            const cp = isMonthly2m ? vpsStats?.checkpoints_5s?.[pid] : null;
            const resLbl = p && plan?.classifyPartitionResolution ? plan.classifyPartitionResolution(sel.res, pid, p) : (he ? (tfDir === '1m' ? '1m' : tfDir) : '');
            const isCoarse = Boolean(isYearly && resLbl && resLbl !== '1m');
            const hccWarn = Boolean(p?.hcc && p.hcc.verified === false);
            const an = anomByPart[pid] || { open: 0, issue: 0, soft: 0, valid: 0, closures: 0, gapMonths: new Set() };
            const hardGaps = an.open + an.issue;
            const shaStatus = hccWarn ? 'hcc_miss' : (hfSt === 'sha_diff' ? 'sha_diff' : (hfSt === 'hf_match' ? (hfItem?.bytesDiffer ? 'match_bars' : 'match') : hfSt));
            const densityPct = bars > 0 ? Math.min(100, Math.max(2, Math.round((bars / Math.min(maxBars, isYearly ? EXPECTED_1M_BARS : maxBars)) * 100))) : 0;
            const hasIssue = hccWarn || hfSt === 'sha_diff' || hardGaps > 0;
            const canEvict = Boolean(p && p.state === 'sealed' && he);
            return {
                pid, label: pid === 'all' ? 'All History' : (pid === 'rolling_30d' ? 'Last 30d' : pid),
                p, he, hfSt, shaStatus, bars, opfsBytes, hfBytes, vpsBytes, cp,
                resLbl, isCoarse, hccWarn, an, hardGaps, densityPct,
                hasIssue, canEvict, isLive: Boolean(p && p.state !== 'sealed'),
                isMissing: !p && !he, isHfOnly: !p && Boolean(he), isLocalOnly: Boolean(p && p.state === 'sealed' && !he),
                spanMinMs: Number(p?.min_ms || he?.min_ms || 0),
                spanMaxMs: Number(p?.max_ms || he?.max_ms || 0),
            };
        });
    }

    function applyFilterAndSort(rows, flt, sortBy) {
        const filtered = rows.filter((r) => {
            if (flt === 'issues') return r.hasIssue || r.an.soft > 0;
            if (flt === 'missing') return r.isMissing;
            if (flt === 'coarse') return r.isCoarse;
            if (flt === 'local') return r.isLocalOnly;
            if (flt === 'cloud') return r.isHfOnly;
            if (flt === 'live') return r.isLive;
            return true;
        });
        const sorted = filtered.slice();
        if (sortBy === 'oldest') sorted.sort((a, b) => a.pid.localeCompare(b.pid));
        else if (sortBy === 'largest') sorted.sort((a, b) => (b.opfsBytes || b.hfBytes) - (a.opfsBytes || a.hfBytes));
        else if (sortBy === 'fewest') sorted.sort((a, b) => a.bars - b.bars);
        else if (sortBy === 'issues') sorted.sort((a, b) => (b.hardGaps * 100 + b.an.soft) - (a.hardGaps * 100 + a.an.soft) || b.pid.localeCompare(a.pid));
        else sorted.sort((a, b) => b.pid.localeCompare(a.pid));
        return sorted;
    }

    function shaBadge(r) {
        const m = {
            match: { cls: 'ok', txt: '✓ Match' },
            match_bars: { cls: 'ok', txt: '✓ Bars OK' },
            hf_only: { cls: 'ok', txt: 'Cloud Only' },
            local_only: { cls: 'info', txt: 'Local Only' },
            live: { cls: 'info', txt: 'Live' },
            sha_diff: { cls: 'err', txt: 'SHA Diff!' },
            hcc_miss: { cls: 'warn', txt: 'HCC Check' },
            missing: { cls: 'mut', txt: 'Missing' },
        };
        const b = m[r.shaStatus] || m.missing;
        return `<span class="cm-pill ${b.cls}" style="height:19px;font-size:10px;padding:0 7px;">${esc(b.txt)}</span>`;
    }

    function tierDotsHtml(r, isMt5) {
        const dot = (lbl, on, cls, title) => `<span class="cm-tdot ${on ? cls : 'off'}" title="${esc(title)}">${lbl}</span>`;
        const o = dot('O', Boolean(r.p), r.p?.state === 'sealed' ? 'ok' : 'info', r.p ? `Browser OPFS (${r.p.state})` : 'Not in Browser OPFS');
        if (!isMt5) return `<div class="cm-tdots">${o}</div>`;
        const h = dot('H', Boolean(r.he), r.shaStatus === 'sha_diff' ? 'err' : 'ok', r.he ? 'Sealed on HF Cloud' : 'Not archived on HF');
        const v = dot('V', r.vpsBytes > 0, r.hccWarn ? 'warn' : 'ok', r.vpsBytes > 0 ? 'Present on MT5 VPS disk' : 'Not on VPS disk');
        return `<div class="cm-tdots">${o}${h}${v}</div>`;
    }

    function integrityCellHtml(r, isMt5) {
        if (!isMt5) return '<span class="cm-hf-stat">—</span>';
        const parts = [];
        if (r.an.issue > 0) parts.push(`<button type="button" class="cm-int-badge err" data-cm-jump-int="${esc(r.pid)}" data-cm-jump-flt="actionable">${r.an.issue} issue</button>`);
        if (r.an.open > 0) parts.push(`<button type="button" class="cm-int-badge warn" data-cm-jump-int="${esc(r.pid)}" data-cm-jump-flt="actionable">${r.an.open} open</button>`);
        if (r.an.soft > 0) parts.push(`<button type="button" class="cm-int-badge info" data-cm-jump-int="${esc(r.pid)}" data-cm-jump-flt="soft">${r.an.soft} soft</button>`);
        if (!parts.length && r.an.closures > 0) return `<button type="button" class="cm-int-badge mut" data-cm-jump-int="${esc(r.pid)}" data-cm-jump-flt="closures">${r.an.closures} closed</button>`;
        if (!parts.length) return r.p || r.he ? '<span class="cm-hf-stat" style="color:var(--fr-ok);font-weight:700;">✓ Clean</span>' : '<span class="cm-hf-stat">—</span>';
        return `<div style="display:flex;gap:3px;flex-wrap:wrap;">${parts.join('')}</div>`;
    }

    function renderCompactStripHtml({ sel, h, incAudit, hfLinks }) {
        const { fmtBytes } = h;
        const isMt5 = String(sel.broker || '').toUpperCase().startsWith('MT5');
        const locB = Number(sel.totalBytes ?? sel.compressedBytes ?? 0);
        const locN = Object.keys(sel.partitions || {}).length;
        const ci = root.TVCacheChunkInspector;
        const tfDir = String(sel.res || '').toUpperCase() === '5S' ? '5S' : (String(sel.res || '').toUpperCase() === 'D' ? '1D' : '1m');
        const hfTot = ci?.computeHfTotals ? ci.computeHfTotals(h.hfMan, tfDir) : { cur: { count: 0, bytes: 0 }, b1d: { count: 0 } };
        const vs = h.vpsStats;
        const vpsTotalB = vs?.success ? ((vs.hcc?.bytes || 0) + (vs.tkc?.bytes || 0) + (vs.hc_cache?.bytes || 0) + (vs.staged?.bytes || 0)) : 0;
        const vpsTxt = isMt5 ? (vs?.success ? `VPS <b>${esc(fmtBytes(vpsTotalB))}</b> <span style="color:var(--fr-ok);">(${vs.free_disk_gb} GB free)</span>` : 'VPS <b>offline</b>') : '';
        const vpsFilesN = vs?.success ? (Number(vs.hcc?.files || 0) + Number(vs.tkc?.files || 0) + Number(vs.hc_cache?.files || 0)) : 0;
        const incMs = incAudit?.refMs || Number(sel.serverFirstMs || h.dailyFirstMs || 0);
        const incPill = incAudit?.hasMismatch
            ? `<button type="button" class="cm-pill warn" data-cm-subtab="overview" style="cursor:pointer;">⚠ Inception Diff (${incAudit.diffs.length})</button>`
            : (incMs > 0 ? `<span class="cm-pill info" title="Consistent UTC inception basis">Inception: ${esc(fmtUtcShort(incMs))}</span>` : '');
        const menuOpen = Boolean(h.cloudMenuOpen);
        const actTab = String(h.activeTab || 'partitions');
        const tabPrimaryBtns = actTab === 'integrity' && isMt5
            ? `<button id="tv-cm-ext-1d" type="button" class="cm-btn cm-btn-sm">Ext 1D Check</button><button id="tv-cm-fresh-rebuild" type="button" class="cm-btn cm-btn-sm cm-btn-warn">Fresh Rebuild</button>`
            : '';
        const cloudMenu = isMt5 && hfLinks ? `<div style="position:relative;">
            <button id="tv-cm-cloud-menu-btn" type="button" class="cm-btn cm-btn-sm">Cloud ▾</button>
            ${menuOpen ? `<div class="cm-menu" style="top:28px;">
                <a href="${esc(hfLinks.repoUrl)}" target="_blank" rel="noopener noreferrer" class="cm-menu-a"><span>HF Dataset Repo</span><span>↗</span></a>
                <a href="${esc(hfLinks.dataDirUrl)}" target="_blank" rel="noopener noreferrer" class="cm-menu-a"><span>Parquet Folder</span><span>↗</span></a>
                <a href="${esc(hfLinks.manifestUrl)}" target="_blank" rel="noopener noreferrer" class="cm-menu-a"><span>Manifest JSON</span><span>↗</span></a>
                ${actTab !== 'integrity' ? '<button id="tv-cm-ext-1d" type="button"><span>Ext 1D Check</span></button>' : ''}
                <button id="tv-cm-hf-push-one" type="button"><span>Upload New to HF</span></button>
                <button id="tv-cm-hf-verify" type="button"><span>Re-check Cloud</span><span>↻</span></button>
                ${actTab !== 'integrity' ? '<button id="tv-cm-fresh-rebuild" type="button" class="danger"><span>Fresh Rebuild…</span></button>' : ''}
            </div>` : ''}
        </div>` : '';
        return `<div class="cm-pstrip">
            <div class="cm-pstrip-l">
                <span>OPFS <b>${esc(fmtBytes(locB))}</b> (${locN})</span>
                ${isMt5 ? `<span class="cm-dotsep">·</span><span>HF <b>${hfTot.cur.count ? esc(fmtBytes(hfTot.cur.bytes)) : '—'}</b> (${hfTot.cur.count}${hfTot.b1d.count ? '+1D' : ''})</span>` : ''}
                ${vpsTxt ? `<span class="cm-dotsep">·</span><span title="Includes .hcc + .hc + .tkc + staged Parquet">${vpsTxt}</span>` : ''}
                ${incPill}
            </div>
            <div class="cm-pstrip-r">
                ${tabPrimaryBtns}
                ${isMt5 && vs?.success ? `<button id="tv-cm-vps-inv-toggle" type="button" class="cm-btn cm-btn-sm">Files (${vpsFilesN})</button>` : ''}
                ${cloudMenu}
            </div>
        </div>`;
    }

    function renderPartitionsTab(sel, h) {
        const { fmtBytes, fmtBarsCompact, isBaseTF } = h;
        const pMap = (sel.partitions && typeof sel.partitions === 'object') ? sel.partitions : {};
        const isYearly = sel.policy === 'yearly' || String(sel.res || '') === '1';
        const isDailyAll = sel.policy === 'single_forever' || String(sel.res || '').toUpperCase() === 'D';
        const isMonthly2m = sel.policy === 'monthly_2m' || /S$/i.test(String(sel.res || ''));
        const isMt5 = String(sel.broker || '').toUpperCase().startsWith('MT5');
        const keys = Object.keys(pMap);

        if (!keys.length && !isMonthly2m && !h.hfCompare?.hfOnlyParts?.length) {
            const canMig = isBaseTF(sel.res) && Number(sel.barCount || 0) >= 1000 && Boolean(root.TVCacheHub?.migrateToV3);
            const polText = isYearly ? 'one locked file per year' : (sel.policy === 'daily' ? 'one file per day' : 'one single forever file');
            return `<div class="cm-card" style="align-items:flex-start;">
                <span class="cm-card-title">Single-file storage</span>
                <div style="font-size:11.5px;color:var(--fr-mut);line-height:1.45;">Stored as one compressed blob (${esc(fmtBytes(sel.totalBytes ?? sel.compressedBytes))}). Splitting into ${esc(polText)} speeds up loads and lowers browser memory.</div>
                ${canMig ? `<button id="tv-cm-mig-v3" type="button" class="cm-btn cm-btn-pri">Optimize Storage Now</button>` : ''}
            </div>`;
        }

        const allRows = buildRows({ sel, h });
        const counts = {
            all: allRows.length,
            issues: allRows.filter((r) => r.hasIssue || r.an.soft > 0).length,
            missing: allRows.filter((r) => r.isMissing).length,
            coarse: allRows.filter((r) => r.isCoarse).length,
            local: allRows.filter((r) => r.isLocalOnly).length,
            cloud: allRows.filter((r) => r.isHfOnly).length,
            live: allRows.filter((r) => r.isLive).length,
        };
        const flt = String(h.partFilter || 'all');
        const sortBy = String(h.partSort || 'newest');
        const defaultView = (typeof window !== 'undefined' && window.innerWidth <= 780) ? 'grid' : 'table';
        const view = (h.partView === 'grid' || h.partView === 'matrix' || h.partView === 'table') ? h.partView : defaultView;
        const rows = applyFilterAndSort(allRows, flt, sortBy);
        const selSet = h.partSelected instanceof Set ? h.partSelected : new Set();
        const inspectedId = String(h.inspectedPartId || '');
        const allVisibleChecked = rows.length > 0 && rows.every((r) => selSet.has(r.pid));
        const stripHtml = '';

        const fltPill = (id, lbl) => (id === 'all' || counts[id] > 0 || flt === id)
            ? `<button type="button" class="${flt === id ? 'active' : ''}" data-cm-part-flt="${id}">${lbl} (${counts[id]})</button>`
            : '';
        const curYr = new Date().getUTCFullYear();
        const prevYr = curYr - 1;
        const sealedYrs = allRows.filter((r) => Boolean(r.he) && /^\d{4}$/.test(r.pid)).map((r) => Number(r.pid)).sort((a, b) => a - b);
        const missPastYrs = isYearly ? allRows.filter((r) => !r.he && /^\d{4}$/.test(r.pid) && Number(r.pid) < curYr).map((r) => Number(r.pid)).sort((a, b) => a - b) : [];
        const syncLbl = !sealedYrs.length ? `Full Sync (→ ${prevYr})` : (missPastYrs.length ? `Catch Up (${missPastYrs[0]} → ${prevYr})` : `✓ Synced Thru ${prevYr}`);
        const syncDone = Boolean(sealedYrs.length && !missPastYrs.length);
        const toolbarHtml = `<div class="cm-ptbar">
            <div class="cm-anom-tabs">
                ${fltPill('all', 'All')}
                ${fltPill('issues', 'Issues')}
                ${fltPill('missing', 'Missing')}
                ${fltPill('coarse', 'Coarse')}
                ${fltPill('local', 'Local Only')}
                ${fltPill('cloud', 'Cloud Only')}
                ${fltPill('live', 'Live')}
            </div>
            <div class="cm-ptbar-r">
                <div class="cm-seg-sm">
                    <button type="button" class="${view === 'table' ? 'active' : ''}" data-cm-part-view="table">Table</button>
                    <button type="button" class="${view === 'grid' ? 'active' : ''}" data-cm-part-view="grid">Grid</button>
                    ${isYearly ? `<button type="button" class="${view === 'matrix' ? 'active' : ''}" data-cm-part-view="matrix">Matrix</button>` : ''}
                </div>
                <select id="tv-cm-part-sort" class="cm-inp" style="height:25px;font-size:10.5px;">
                    <option value="newest"${sortBy === 'newest' ? ' selected' : ''}>Newest</option>
                    <option value="oldest"${sortBy === 'oldest' ? ' selected' : ''}>Oldest</option>
                    <option value="largest"${sortBy === 'largest' ? ' selected' : ''}>Largest</option>
                    <option value="fewest"${sortBy === 'fewest' ? ' selected' : ''}>Fewest Bars</option>
                    <option value="issues"${sortBy === 'issues' ? ' selected' : ''}>Most Issues</option>
                </select>
                ${isYearly && isMt5 ? `<button id="tv-cm-sync-inc-full" type="button" class="cm-btn cm-btn-sm ${syncDone ? '' : 'cm-btn-pri'}" title="Single-pass sync: skips already-sealed HF years and uploads newly closed contiguous years">${esc(syncLbl)}</button>` : ''}
                <button id="tv-cm-diff-full" type="button" class="cm-btn cm-btn-sm">Compare All</button>
                ${!isMonthly2m && isMt5 && counts.cloud > 0 ? `<button id="tv-cm-batch-cloud-all" type="button" class="cm-btn cm-btn-sm" title="Load sealed HF chunks into Browser OPFS (0 MT5 load)">Load Cloud (${counts.cloud})</button>` : ''}
                ${!isMt5 && counts.missing > 0 ? `<button id="tv-cm-missing-yrs" type="button" class="cm-btn cm-btn-sm">DL Missing (${counts.missing})</button>` : ''}
                ${isMt5 && h.skipHfHtml ? h.skipHfHtml : ''}
            </div>
        </div>`;

        let bodyHtml = '';
        if (!rows.length) {
            bodyHtml = `<div class="cm-card" style="text-align:center;padding:24px;color:var(--fr-mut);">No partitions match the selected filter.</div>`;
        } else if (view === 'table') {
            const trs = rows.map((r) => {
                const checked = selSet.has(r.pid);
                const actCls = `${inspectedId === r.pid ? ' is-insp' : ''}${checked ? ' is-sel' : ''}`;
                const spCls = r.isCoarse ? 'cm-ptile-res' : 'cm-ptile-res full';
                const spLbl = r.isCoarse ? `~${r.resLbl}` : (r.resLbl || '—');
                return `<tr class="${actCls}" data-cm-row-pid="${esc(r.pid)}">
                    <td class="c-chk"><input type="checkbox" data-cm-part-chk="${esc(r.pid)}"${checked ? ' checked' : ''} /></td>
                    <td class="c-yr"><button type="button" class="cm-yr-link" data-cm-part-inspect="${esc(r.pid)}">${esc(r.label)}</button></td>
                    <td><span class="${spCls}" style="margin-left:0;">${esc(spLbl)}</span></td>
                    <td class="c-dens"><div class="cm-dens-bar"><span class="${r.isCoarse ? 'coarse' : (r.isLive ? 'live' : '')}" style="width:${r.densityPct}%;"></span></div></td>
                    <td class="c-num">${r.bars ? esc(fmtBarsCompact(r.bars)) : '—'}</td>
                    <td class="c-num">${r.opfsBytes ? esc(fmtBytes(r.opfsBytes)) : '—'}</td>
                    ${isMt5 ? `<td class="c-num">${r.hfBytes ? esc(fmtBytes(r.hfBytes)) : '—'}</td><td class="c-num">${r.vpsBytes ? esc(fmtBytes(r.vpsBytes)) : '—'}</td>` : ''}
                    <td>${tierDotsHtml(r, isMt5)}</td>
                    <td>${shaBadge(r)}</td>
                    <td>${integrityCellHtml(r, isMt5)}</td>
                    <td class="c-acts"><div class="cm-acts-in">
                        <button type="button" class="cm-btn cm-btn-sm" data-cm-part-inspect="${esc(r.pid)}">Inspect</button>
                        ${r.p ? `<button type="button" class="cm-btn cm-btn-sm" data-cm-part-verify="${esc(r.pid)}" title="Compare against live broker">⇄</button>` : `<button type="button" class="cm-btn cm-btn-sm cm-btn-pri" data-cm-part-dl="${esc(r.pid)}">DL</button>`}
                    </div></td>
                </tr>`;
            }).join('');
            bodyHtml = `<div class="cm-ptbl-wrap"><table class="cm-ptbl">
                <thead><tr>
                    <th class="c-chk"><input type="checkbox" id="tv-cm-part-chk-all"${allVisibleChecked ? ' checked' : ''} title="Select all visible" /></th>
                    <th>${isYearly ? 'Year' : (isMonthly2m ? 'Month' : 'File')}</th>
                    <th>Spacing</th><th>Density</th><th class="c-num">Bars</th><th class="c-num">OPFS</th>
                    ${isMt5 ? '<th class="c-num">HF CDN</th><th class="c-num">VPS</th>' : ''}
                    <th>Tiers</th><th>Status</th><th>Integrity</th><th class="c-acts">Actions</th>
                </tr></thead>
                <tbody>${trs}</tbody>
            </table></div>`;
        } else if (view === 'matrix' && isYearly) {
            const mtrs = rows.map((r) => {
                const startMo = (r.spanMinMs > 0 && new Date(r.spanMinMs).getUTCFullYear() === Number(r.pid)) ? new Date(r.spanMinMs).getUTCMonth() : 0;
                const endMo = (r.spanMaxMs > 0 && new Date(r.spanMaxMs).getUTCFullYear() === Number(r.pid)) ? new Date(r.spanMaxMs).getUTCMonth() : 11;
                const cells = MONTHS.map((ml, idx) => {
                    if (idx < startMo || idx > endMo) return `<span class="cm-mx-cell pre" title="${r.pid}-${String(idx + 1).padStart(2, '0')}: outside span">${ml}</span>`;
                    if (r.isMissing) return `<span class="cm-mx-cell miss" title="Missing">${ml}</span>`;
                    const hasGap = r.an.gapMonths.has(idx + 1);
                    const cls = hasGap ? 'gap' : (r.isLive ? 'live' : (r.isCoarse ? 'coarse' : 'full'));
                    return `<span class="cm-mx-cell ${cls}" title="${r.pid}-${String(idx + 1).padStart(2, '0')}: ${hasGap ? 'Unexplained gap' : (r.isCoarse ? `~${r.resLbl}` : '1m')}">${ml}</span>`;
                }).join('');
                return `<div class="cm-mx-row${inspectedId === r.pid ? ' is-insp' : ''}" data-cm-part-inspect="${esc(r.pid)}">
                    <span class="cm-mx-yr">${esc(r.pid)}</span>
                    <div class="cm-mx-cells">${cells}</div>
                    <span class="cm-mx-meta">${esc(r.isCoarse ? `~${r.resLbl}` : (r.resLbl || '—'))} · ${r.bars ? esc(fmtBarsCompact(r.bars)) : '0'}</span>
                    ${integrityCellHtml(r, isMt5)}
                </div>`;
            }).join('');
            bodyHtml = `<div class="cm-card">
                <div class="cm-mx-legend">
                    <span><i class="full"></i>1m Full</span><span><i class="coarse"></i>Coarse (~15m/~1h/~1D)</span><span><i class="live"></i>Active Yr</span><span><i class="gap"></i>Gap Month</span><span><i class="miss"></i>Missing</span><span><i class="pre"></i>Pre/Post Span</span>
                </div>
                <div class="cm-mx-wrap">${mtrs}</div>
            </div>`;
        } else {
            const tiles = rows.map((r) => {
                const checked = selSet.has(r.pid);
                const cls = r.hccWarn ? 'hcc-miss' : (r.shaStatus === 'sha_diff' ? 'sha-diff' : (r.isHfOnly ? 'hf-only' : (r.isLocalOnly ? 'local-only' : (r.isMissing ? 'missing' : (r.isLive ? 'open' : 'sealed')))));
                const spLbl = r.isCoarse ? `~${r.resLbl}` : (r.resLbl || '');
                return `<div class="cm-pcard ${cls}${inspectedId === r.pid ? ' selected' : ''}" data-cm-part-inspect="${esc(r.pid)}">
                    <div class="cm-pcard-top">
                        <input type="checkbox" data-cm-part-chk="${esc(r.pid)}"${checked ? ' checked' : ''} onclick="event.stopPropagation()" />
                        <span class="cm-ptile-id">${esc(r.label)}</span>
                        ${spLbl ? `<span class="cm-ptile-res${r.isCoarse ? '' : ' full'}">${esc(spLbl)}</span>` : ''}
                    </div>
                    <div class="cm-dens-bar"><span class="${r.isCoarse ? 'coarse' : (r.isLive ? 'live' : '')}" style="width:${r.densityPct}%;"></span></div>
                    <div class="cm-pcard-mid"><span>${r.bars ? esc(fmtBarsCompact(r.bars)) : '0'} bars</span><span>${esc(fmtBytes(r.opfsBytes || r.hfBytes || r.vpsBytes || 0))}</span></div>
                    <div class="cm-pcard-bot">${tierDotsHtml(r, isMt5)}${r.hardGaps > 0 ? `<span class="cm-int-badge warn">${r.hardGaps} gap</span>` : (r.an.soft > 0 ? `<span class="cm-int-badge info">${r.an.soft} soft</span>` : shaBadge(r))}</div>
                </div>`;
            }).join('');
            bodyHtml = `<div class="cm-pgrid-lg">${tiles}</div>`;
        }

        const selRows = allRows.filter((r) => selSet.has(r.pid));
        const evictableN = selRows.filter((r) => r.canEvict).length;
        const missingSelN = selRows.filter((r) => r.isMissing || r.isHfOnly).length;
        const batchHtml = selRows.length ? `<div class="cm-batch-bar">
            <span class="cm-batch-cnt"><b>${selRows.length}</b> selected</span>
            <div class="cm-batch-acts">
                <button id="tv-cm-batch-cmp" type="button" class="cm-btn cm-btn-sm cm-btn-pri">Compare (${selRows.length})</button>
                ${missingSelN ? `<button id="tv-cm-batch-dl" type="button" class="cm-btn cm-btn-sm">Download (${missingSelN})</button>` : ''}
                ${isMt5 ? `<button id="tv-cm-batch-mt5" type="button" class="cm-btn cm-btn-sm" title="Advanced: MT5 walks backward from now to the oldest selected chunk">Re-pull MT5 (${selRows.length})</button>` : ''}
                ${evictableN ? `<button id="tv-cm-batch-evict" type="button" class="cm-btn cm-btn-sm cm-btn-warn" title="Deletes local browser copy only — Cloud Archive on HF stays untouched">Evict Local (${evictableN})</button>` : ''}
                <button id="tv-cm-batch-clear" type="button" class="cm-btn cm-btn-sm">Clear</button>
            </div>
        </div>` : '';

        return `${h.reviewHtml || ''}${h.rebuildHtml || ''}${stripHtml}${isMonthly2m ? (h.workflow5sHtml || '') : ''}${toolbarHtml}${bodyHtml}${batchHtml}`;
    }

    function bindControls(modal, { selected, state, redraw, runBusy, runDiffVerify, dlOneYear, hfMan, nowSec, fetchRangeForSeries, isMt5 }) {
        if (!selected) return;
        const pMap = selected.partitions || {};
        const tfDir = String(selected.res || '').toUpperCase() === '5S' ? '5S' : (String(selected.res || '').toUpperCase() === 'D' ? '1D' : '1m');
        const hfBucket = hfMan?.timeframes?.[tfDir] || {};
        const selSet = state.partSelected instanceof Set ? state.partSelected : (state.partSelected = new Set());
        modal.querySelectorAll('[data-cm-part-flt]').forEach((b) => { b.onclick = () => { state.partFilter = b.getAttribute('data-cm-part-flt') || 'all'; redraw(); }; });
        modal.querySelectorAll('[data-cm-part-view]').forEach((b) => { b.onclick = () => { state.partView = b.getAttribute('data-cm-part-view') || 'table'; redraw(); }; });
        modal.querySelector('#tv-cm-part-sort')?.addEventListener('change', (e) => { state.partSort = e.target.value || 'newest'; redraw(); });
        modal.querySelectorAll('[data-cm-part-chk]').forEach((inp) => {
            inp.onchange = (e) => { e.stopPropagation(); const pid = inp.getAttribute('data-cm-part-chk') || ''; if (!pid) return; if (inp.checked) selSet.add(pid); else selSet.delete(pid); redraw(); };
        });
        modal.querySelector('#tv-cm-part-chk-all')?.addEventListener('change', (e) => {
            const visible = Array.from(modal.querySelectorAll('[data-cm-part-chk]')).map((x) => x.getAttribute('data-cm-part-chk')).filter(Boolean);
            if (e.target.checked) visible.forEach((pid) => selSet.add(pid)); else visible.forEach((pid) => selSet.delete(pid));
            redraw();
        });
        modal.querySelectorAll('[data-cm-jump-int]').forEach((b) => {
            b.onclick = (e) => { e.stopPropagation(); state.anomFilter = b.getAttribute('data-cm-jump-flt') || 'actionable'; state.subtab = 'integrity'; redraw(); };
        });
        modal.querySelector('#tv-cm-batch-cloud-all')?.addEventListener('click', () => {
            const pids = Object.keys(hfBucket).filter((p) => hfBucket[p]?.sealed === true && !pMap[p]).sort().reverse();
            if (!pids.length) return;
            runBusy(`Loading ${pids.length} chunk(s) from HF Cloud (0 MT5 load)…`, async ({ signal, onProgress }) => {
                let bars = 0; const errs = [];
                for (let i = 0; i < pids.length; i++) {
                    if (signal?.aborted) return { ok: false, aborted: true, barsCount: bars };
                    const pid = pids[i], b = root.TVPartitionPlan?.partitionBoundsMs?.(selected.res, pid);
                    if (!b) continue;
                    onProgress({ done: i, total: pids.length, bars, label: `${selected.symbol} · ${pid} (${i + 1}/${pids.length})` });
                    const out = await fetchRangeForSeries(selected.broker, selected.symbol, selected.res, Math.floor(b.startMs / 1000), Math.min(nowSec, Math.floor((b.endMs - 1) / 1000)), false, { signal, onlyPartId: pid });
                    bars += Number(out?.barsCount || 0);
                    if (!out?.ok && out?.error) errs.push(`${pid}: ${out.error}`);
                }
                return { ok: errs.length === 0, barsCount: bars, error: errs[0] || '' };
            });
        });
        modal.querySelector('#tv-cm-batch-clear')?.addEventListener('click', () => { selSet.clear(); redraw(); });
        modal.querySelector('#tv-cm-batch-cmp')?.addEventListener('click', () => {
            const pids = Array.from(selSet).filter((p) => pMap[p]).sort().reverse();
            if (pids.length) runDiffVerify(pids, `Comparing ${pids.length} selected partition(s) for ${selected.symbol}…`);
        });
        modal.querySelector('#tv-cm-batch-mt5')?.addEventListener('click', () => {
            const pids = Array.from(selSet).sort().reverse();
            if (!pids.length) return;
            const existing = pids.filter((p) => pMap[p]);
            if (existing.length === pids.length) { runDiffVerify(pids, `Force-comparing ${pids.length} partition(s) w/ MT5…`); return; }
            runBusy(`Pulling ${pids.length} partition(s) from MT5 for ${selected.symbol}…`, async ({ signal, onProgress }) => {
                let bars = 0; const errs = [];
                for (let i = 0; i < pids.length; i++) {
                    if (signal?.aborted) return { ok: false, aborted: true, barsCount: bars };
                    const pid = pids[i], b = root.TVPartitionPlan?.partitionBoundsMs?.(selected.res, pid);
                    if (!b) continue;
                    onProgress({ done: i, total: pids.length, bars, label: `${selected.symbol} · ${pid} (${i + 1}/${pids.length})` });
                    const out = await fetchRangeForSeries(selected.broker, selected.symbol, selected.res, Math.floor(b.startMs / 1000), Math.min(nowSec, Math.floor((b.endMs - 1) / 1000)), false, { signal, onlyPartId: pid, skipHf: true });
                    bars += Number(out?.barsCount || 0);
                    if (!out?.ok && out?.error) errs.push(`${pid}: ${out.error}`);
                }
                return { ok: errs.length === 0, barsCount: bars, error: errs[0] || '' };
            });
        });
        modal.querySelector('#tv-cm-batch-dl')?.addEventListener('click', () => {
            const pids = Array.from(selSet).filter((p) => !pMap[p]).sort().reverse();
            if (!pids.length) return;
            runBusy(`Downloading ${pids.length} partition(s) for ${selected.symbol}…`, async ({ signal, onProgress }) => {
                let bars = 0; const errs = [];
                for (let i = 0; i < pids.length; i++) {
                    if (signal?.aborted) return { ok: false, aborted: true, barsCount: bars };
                    const pid = pids[i], b = root.TVPartitionPlan?.partitionBoundsMs?.(selected.res, pid);
                    if (!b) continue;
                    onProgress({ done: i, total: pids.length, bars, label: `${selected.symbol} · ${pid} (${i + 1}/${pids.length})` });
                    const out = await fetchRangeForSeries(selected.broker, selected.symbol, selected.res, Math.floor(b.startMs / 1000), Math.min(nowSec, Math.floor((b.endMs - 1) / 1000)), false, { signal, onlyPartId: pid });
                    bars += Number(out?.barsCount || 0);
                    if (!out?.ok && out?.error) errs.push(`${pid}: ${out.error}`);
                }
                return { ok: errs.length === 0, barsCount: bars, error: errs[0] || '' };
            });
        });
        modal.querySelector('#tv-cm-batch-evict')?.addEventListener('click', () => {
            const evictIds = Array.from(selSet).filter((p) => pMap[p]?.state === 'sealed' && hfBucket[p]?.sealed === true);
            if (!evictIds.length || !root.TVPartitionStore?.evictPartition) return;
            runBusy(`Evicting ${evictIds.length} HF-backed local file(s) from Browser Cache…`, async () => {
                let freed = 0, done = 0; const errs = [];
                for (const pid of evictIds) {
                    const r = await root.TVPartitionStore.evictPartition(selected.key, pid, { hfVerified: true });
                    if (r?.ok) { done++; freed += Number(r.freedBytes || 0); selSet.delete(pid); }
                    else errs.push(`${pid}: ${r?.error || 'failed'}`);
                }
                const mb = (freed / 1048576).toFixed(1);
                return { ok: errs.length === 0, msg: `Evicted ${done} local file(s) (${mb} MB freed). Cloud Archive on HF stays untouched.`, error: errs[0] || '' };
            });
        });
    }

    const api = { buildRows, applyFilterAndSort, bucketAnomaliesByPart, renderPartitionsTab, renderCompactStripHtml, bindControls };
    if (root) root.TVCachePartitionsView = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
