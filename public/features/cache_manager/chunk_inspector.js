/* Modular 3-Tier Storage Strip, Per-Chunk Inspector & 5s Workflow Renderer (`window.TVCacheChunkInspector`).
 * Pure HTML render helpers: zero localStorage writes, zero network calls during render.
 * Keeps `detail_view.js`, `hf_controls.js`, and `ui.js` compact and well under 800 lines. */
(function (root) {
    'use strict';

    const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const shortSha = (h) => { const s = String(h || '').trim(); return s.length > 14 ? `${s.slice(0, 8)}…${s.slice(-4)}` : (s || '—'); };

    function fmtUtcDate(ms) {
        const n = Number(ms || 0);
        if (!(n > 0)) return '—';
        try { return new Date(n).toISOString().slice(0, 10); } catch (_) { return '—'; }
    }

    function fmtSpan(minMs, maxMs) {
        if (!(Number(minMs) > 0) && !(Number(maxMs) > 0)) return '—';
        return `${fmtUtcDate(minMs)} → ${fmtUtcDate(maxMs)}`;
    }

    function tfDirFor(res) {
        const r = String(res || '').toUpperCase();
        if (r === '5S' || r.endsWith('S')) return '5S';
        if (r === 'D' || r === '1D' || r.endsWith('D')) return '1D';
        return '1m';
    }

    function computeHfTotals(hfMan, tfDir) {
        const tfs = hfMan?.timeframes || {};
        const sumBucket = (b) => {
            let bytes = 0, bars = 0, count = 0;
            for (const v of Object.values(b || {})) {
                if (!v || v.sealed !== true) continue;
                count++;
                bytes += Number(v.bytes || 0);
                bars += Number(v.bars || 0);
            }
            return { bytes, bars, count };
        };
        const b1m = sumBucket(tfs['1m']);
        const b1d = sumBucket(tfs['1D']);
        const b5s = sumBucket(tfs['5S']);
        const cur = tfDir === '5S' ? b5s : (tfDir === '1D' ? b1d : b1m);
        return { cur, b1m, b1d, b5s, totalBytes: b1m.bytes + b1d.bytes + b5s.bytes, totalFiles: b1m.count + b1d.count + b5s.count };
    }

    function renderStorageStripHtml({ sel, hfMan, vpsStats, vpsLoading, invOpen, fmtBytes, fmtBarsCompact }) {
        if (!sel) return '';
        const tfDir = tfDirFor(sel.res);
        const isMt5 = String(sel.broker || '').toUpperCase().startsWith('MT5');
        const locBytes = Number(sel.totalBytes ?? sel.compressedBytes ?? 0);
        const locBars = Number(sel.totalBars ?? sel.barCount ?? 0);
        const locFiles = Number(sel.v3?.partCount || Object.keys(sel.partitions || {}).length || (locBars > 0 ? 1 : 0));
        const locPolicy = tfDir === '5S' ? 'Prev + Active Month' : (tfDir === '1D' ? '1 file forever' : 'Past yrs locked');

        const hf = computeHfTotals(hfMan, tfDir);
        const hfMain = hf.cur.count > 0 ? fmtBytes(hf.cur.bytes) : (hf.totalFiles > 0 ? '0 B' : 'Not yet');
        const hfSub = tfDir === '5S'
            ? `${hf.b5s.count} mo (${fmtBarsCompact(hf.b5s.bars)} bars) · Repo: ${fmtBytes(hf.totalBytes)}`
            : (tfDir === '1D'
                ? `${hf.b1d.count ? 'Backed up thru prev yr' : 'Not archived'} · Repo: ${fmtBytes(hf.totalBytes)}`
                : `${hf.b1m.count} yr${hf.b1m.count === 1 ? '' : 's'} · ${fmtBarsCompact(hf.b1m.bars)} bars · All TFs: ${fmtBytes(hf.totalBytes)}`);

        let vpsCard = '';
        if (isMt5) {
            if (vpsLoading && !vpsStats) {
                vpsCard = `<div class="cm-tier"><span class="cm-tlbl">MT5 VPS Disk</span><span class="cm-tval">Scanning…</span><span class="cm-tsub">Reading .hcc, .tkc &amp; staged files</span></div>`;
            } else if (vpsStats?.success) {
                const hccB = Number(vpsStats.hcc?.bytes || 0);
                const hccN = Number(vpsStats.hcc?.files || 0);
                const tkcB = Number(vpsStats.tkc?.bytes || 0);
                const tkcN = Number(vpsStats.tkc?.files || 0);
                const hcB = Number(vpsStats.hc_cache?.bytes || 0);
                const hcN = Number(vpsStats.hc_cache?.files || 0);
                const stgB = Number(vpsStats.staged?.bytes || 0);
                const stgN = Number(vpsStats.staged?.files || 0);
                const totalFiles = hccN + tkcN + hcN;
                const freeGb = Number(vpsStats.free_disk_gb || 0);
                const minGb = Number(vpsStats.min_free_disk_gb || 25);
                const warnTkc = tkcB >= 2 * (1024 ** 3);
                const warnDisk = freeGb > 0 && freeGb < minGb;
                const focusB = tfDir === '5S' ? tkcB : hccB;
                const focusLbl = tfDir === '5S' ? `${tkcN} .tkc · ${hccN} .hcc (${fmtBytes(hccB)})` : `${hccN} .hcc · ${tkcN} .tkc (${fmtBytes(tkcB)})`;
                const cpKeys = Object.keys(vpsStats.checkpoints_5s || {});
                const cpTxt = cpKeys.length ? ` · ${cpKeys.length} resuming` : '';
                const trBadge = vpsStats._transport === 'ws' ? `<span class="cm-tbadge ok">WS</span>` : '';
                vpsCard = `<div class="cm-tier${(warnTkc || warnDisk) ? ' warn' : ''}">
                    <span class="cm-tlbl" style="justify-content:space-between;width:100%;">
                        <span style="display:inline-flex;align-items:center;gap:4px;">MT5 VPS Disk ${trBadge}</span>
                        <button type="button" data-cm-vps-inv-toggle="1" class="cm-inv-btn">${invOpen ? 'Hide' : `Files (${totalFiles})`} ${invOpen ? '▴' : '▾'}</button>
                    </span>
                    <span class="cm-tval">${esc(fmtBytes(focusB))} <span class="cm-tfree">${freeGb ? `${freeGb} GB free` : ''}</span></span>
                    <span class="cm-tsub">${esc(focusLbl)} · .hc ${esc(fmtBytes(hcB))} (${hcN}) · Staged ${esc(fmtBytes(stgB))} (${stgN})${esc(cpTxt)}</span>
                </div>`;
            } else {
                vpsCard = `<div class="cm-tier"><span class="cm-tlbl">MT5 VPS Disk</span><span class="cm-tval">Offline</span><span class="cm-tsub">Cloud Archive still works directly</span></div>`;
            }
        }

        return `<div class="cm-tiers${isMt5 ? ' cols-3' : ' cols-2'}">
            <div class="cm-tier"><span class="cm-tlbl">Browser Cache <span class="cm-tbadge">OPFS</span></span><span class="cm-tval">${esc(fmtBytes(locBytes))}</span><span class="cm-tsub">${locFiles} file${locFiles === 1 ? '' : 's'} · ${esc(fmtBarsCompact(locBars))} bars · ${esc(locPolicy)}</span></div>
            <div class="cm-tier"><span class="cm-tlbl">Cloud Archive <span class="cm-tbadge">HF CDN</span></span><span class="cm-tval">${esc(hfMain)}</span><span class="cm-tsub">${esc(hfSub)}</span></div>
            ${vpsCard}
        </div>`;
    }

    function renderChunkInspectorHtml({ sel, pid, localPart, hfEntry, hfCmpItem, links, vpsStats, fmtBytes, fmtBarsCompact }) {
        if (!sel || !pid) return '';
        const tfDir = tfDirFor(sel.res);
        const isMt5 = String(sel.broker || '').toUpperCase().startsWith('MT5');
        const st = hfCmpItem?.status || (localPart ? (localPart.state === 'sealed' ? 'local_only' : 'live') : (hfEntry ? 'hf_only' : 'missing'));
        const badgeMap = {
            hf_match: { cls: 'ok', text: hfCmpItem?.bytesDiffer ? 'Verified · Same Bars & Span' : 'Verified · Exact Match' },
            hf_only: { cls: 'ok', text: 'Cloud Only (0 VPS Load)' },
            local_only: { cls: 'info', text: 'Local Only · Pending Upload' },
            sha_diff: { cls: 'err', text: 'Data Mismatch vs Cloud!' },
            live: { cls: 'info', text: 'Active / Live Window' },
            missing: { cls: 'mut', text: 'Not Cached' },
        };
        const badge = badgeMap[st] || badgeMap.missing;
        const label = pid === 'all' ? 'All History (1D)' : pid;
        const plan = root.TVPartitionPlan;
        const resLbl = localPart && plan?.classifyPartitionResolution ? plan.classifyPartitionResolution(sel.res, pid, localPart) : tfDir;

        const locHtml = localPart
            ? `<div class="cm-ci-kv"><span>Size</span><b>${esc(fmtBytes(localPart.bytes || 0))}</b></div>
               <div class="cm-ci-kv"><span>Bars</span><b>${Number(localPart.bars || 0).toLocaleString()}</b></div>
               <div class="cm-ci-kv"><span>Span (UTC)</span><b>${esc(fmtSpan(localPart.min_ms, localPart.max_ms))}</b></div>
               <div class="cm-ci-kv"><span>Spacing</span><b>${esc(resLbl || tfDir)} · ${esc(localPart.state === 'sealed' ? 'Locked' : 'Live')}</b></div>
               <div class="cm-ci-kv"><span>Source</span><b>${esc(localPart.source === 'hf_archive' ? 'HF CDN' : 'MT5 Live')}</b></div>
               <div class="cm-ci-kv"><span>SHA-256</span><b class="mono" title="${esc(localPart.sha256 || '')}">${esc(shortSha(localPart.sha256))}</b></div>`
            : `<div class="cm-ci-empty">Not stored in Browser OPFS yet.${hfEntry ? ' Click Download from Cloud to load instantly with zero VPS load.' : ''}</div>`;

        const hfUrl = (hfEntry?.file && links?.repoUrl) ? `${links.repoUrl}/blob/main/${hfEntry.file}` : '';
        const hfHtml = hfEntry
            ? `<div class="cm-ci-kv"><span>Size</span><b>${esc(fmtBytes(hfEntry.bytes || 0))}</b></div>
               <div class="cm-ci-kv"><span>Bars</span><b>${Number(hfEntry.bars || 0).toLocaleString()}</b></div>
               <div class="cm-ci-kv"><span>Span (UTC)</span><b>${esc(fmtSpan(hfEntry.min_ms, hfEntry.max_ms))}</b></div>
               <div class="cm-ci-kv"><span>Codec</span><b>${esc(String(hfEntry.codec || 'parquet_zstd').toUpperCase())}</b></div>
               <div class="cm-ci-kv"><span>Status</span><b>${esc(hfEntry.sealed ? 'Sealed (Immutable)' : 'Open')}</b></div>
               <div class="cm-ci-kv"><span>SHA-256</span><b class="mono" title="${esc(hfEntry.sha256 || '')}">${esc(shortSha(hfEntry.sha256))}</b></div>`
            : `<div class="cm-ci-empty">${st === 'live' ? 'Current active window is intentionally excluded from Hugging Face until closed.' : 'Not backed up on Hugging Face yet.'}</div>`;

        let vpsHtml = `<div class="cm-ci-empty">${isMt5 ? 'VPS disk details unavailable (offline or loading).' : 'Fyers uses direct API + OPFS cache.'}</div>`;
        if (isMt5 && vpsStats?.success) {
            const stgBytes = Number(vpsStats.staged?.by_tf?.[tfDir]?.by_part?.[pid] || 0);
            if (tfDir === '5S') {
                const tkcB = Number(vpsStats.tkc?.by_month?.[pid] || 0);
                const cp = vpsStats.checkpoints_5s?.[pid];
                vpsHtml = `<div class="cm-ci-kv"><span>Tick File</span><b>${tkcB > 0 ? `${esc(pid.replace('-', ''))}.tkc · ${esc(fmtBytes(tkcB))}` : 'None / Cleaned'}</b></div>
                    <div class="cm-ci-kv"><span>Staged Parquet</span><b>${stgBytes > 0 ? esc(fmtBytes(stgBytes)) : '0 B (clean)'}</b></div>
                    <div class="cm-ci-kv"><span>Resume Saved</span><b>${cp ? `${cp.days_done} day(s) · ${esc(fmtBytes(cp.bytes))}` : '—'}</b></div>`;
            } else {
                const hccB = Number(vpsStats.hcc?.by_year?.[pid] || 0);
                const nxtYr = String(Number(pid) + 1);
                const nxtB = /^\d{4}$/.test(pid) ? Number(vpsStats.hcc?.by_year?.[nxtYr] || 0) : 0;
                const hccLoc = localPart?.hcc;
                vpsHtml = `<div class="cm-ci-kv"><span>${pid === 'all' ? 'HCC Total' : `${esc(pid)}.hcc`}</span><b>${pid === 'all' ? esc(fmtBytes(vpsStats.hcc?.bytes || 0)) : (hccB > 0 ? esc(fmtBytes(hccB)) : 'Missing')}</b></div>
                    ${/^\d{4}$/.test(pid) ? `<div class="cm-ci-kv"><span>Next (${esc(nxtYr)}.hcc)</span><b>${nxtB > 0 ? esc(fmtBytes(nxtB)) : (Number(pid) >= new Date().getUTCFullYear() ? 'N/A (Active)' : 'Not present')}</b></div>` : ''}
                    <div class="cm-ci-kv"><span>Staged Parquet</span><b>${stgBytes > 0 ? esc(fmtBytes(stgBytes)) : '0 B (clean)'}</b></div>
                    ${hccLoc ? `<div class="cm-ci-kv"><span>Boundary Check</span><b>${hccLoc.verified ? 'Verified ✓' : 'Incomplete'}</b></div>` : ''}`;
            }
        }

        const sa = root.TVCacheSyncActions;
        const btns = !localPart
            ? (hfEntry
                ? `<button type="button" class="cm-btn cm-btn-sm cm-btn-pri" data-cm-part-dl="${esc(pid)}">Load from Cloud</button>${isMt5 ? `<button type="button" class="cm-btn cm-btn-sm" data-cm-part-repair-q="${esc(pid)}" title="Rare override: queues fresh MT5 download inside isolated C:\\MT5_Repair">Fix from MT5</button>` : ''}`
                : (isMt5
                    ? `<button type="button" class="cm-btn cm-btn-sm cm-btn-pri" data-cm-part-repair-q="${esc(pid)}" title="Queues in isolated C:\\MT5_Repair (live trading untouched)">Queue in Repair MT5</button>`
                    : `<button type="button" class="cm-btn cm-btn-sm cm-btn-pri" data-cm-part-dl="${esc(pid)}">Download from Broker</button>`))
            : (isMt5
                ? `<button type="button" class="cm-btn cm-btn-sm cm-btn-pri" data-cm-part-repair-q="${esc(pid)}" title="Queues fresh check inside isolated C:\\MT5_Repair (live trading untouched)">Fix from MT5 (Repair Queue)</button>`
                : `<button type="button" class="cm-btn cm-btn-sm cm-btn-pri" data-cm-part-verify="${esc(pid)}">Compare w/ Broker</button>`);
        const isCurYr = /^\d{4}$/.test(pid) && Number(pid) === new Date().getUTCFullYear();
        const tickWarn = (isMt5 && tfDir === '5S' && sa?.formatTickCautionText) ? sa.formatTickCautionText(sel.symbol || '', pid) : '';
        const mt5WalkNote = isMt5 ? `<div class="cm-5s-note" style="font-size:10px;opacity:.92;${tfDir === '5S' ? 'color:var(--fr-warn);font-weight:600;' : ''}">${tfDir === '5S' ? esc(tickWarn || `Caution: MT5 downloads [${pid}..now] ticks backward (can be 50+ GB). Prefer Cloud Archive.`) : `Note: Pulling ${isCurYr ? 'this active year' : 'a single past year'} uses isolated C:\\MT5_Repair (MT5 walks [${/^\d{4}$/.test(pid) ? `${Number(pid) - 1}..` : ''}${esc(pid)}..now] backward) and wipes to 0 B after verify.`}</div>` : '';

        const kpiOpfs = localPart ? fmtBytes(localPart.bytes || 0) : '—';
        const kpiBars = localPart ? fmtBarsCompact(localPart.bars || 0) : (hfEntry ? fmtBarsCompact(hfEntry.bars || 0) : '—');
        const kpiHf = hfEntry ? fmtBytes(hfEntry.bytes || 0) : (st === 'live' ? 'Excluded' : 'None');
        const kpiVps = (isMt5 && vpsStats?.success)
            ? (tfDir === '5S' ? fmtBytes(vpsStats.tkc?.by_month?.[pid] || 0) : (pid === 'all' ? fmtBytes(vpsStats.hcc?.bytes || 0) : (Number(vpsStats.hcc?.by_year?.[pid] || 0) > 0 ? fmtBytes(vpsStats.hcc.by_year[pid]) : '0 B')))
            : '—';
        const vpsJumpBtn = isMt5 && vpsStats?.success ? `<button type="button" class="cm-btn cm-btn-sm" data-cm-vps-inv-toggle="1">VPS Files ▸</button>` : '';
        const kpiStrip = `<div class="cm-ci-kpis">
            <div class="cm-ci-kpi"><span>OPFS Cache</span><b>${esc(kpiOpfs)}</b></div>
            <div class="cm-ci-kpi"><span>Bars</span><b>${esc(kpiBars)}</b></div>
            <div class="cm-ci-kpi"><span>HF Cloud</span><b>${esc(kpiHf)}</b></div>
            <div class="cm-ci-kpi"><span>VPS Disk</span><b>${esc(kpiVps)}</b></div>
        </div>`;

        return `<div class="cm-ci">
            <div class="cm-ci-hd">
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                    <span class="cm-ci-title">Chunk · ${esc(label)}</span>
                    <span class="cm-pill ${badge.cls}">${esc(badge.text)}</span>
                </div>
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                    ${hfUrl ? `<a href="${esc(hfUrl)}" target="_blank" rel="noopener noreferrer" class="cm-hf-a">Open Parquet ↗</a>` : ''}
                    <button id="tv-cm-ci-close" type="button" class="cm-btn cm-btn-sm">Close</button>
                </div>
            </div>
            ${kpiStrip}
            <div class="cm-ci-grid">
                <div class="cm-ci-col"><div class="cm-ci-ct">Browser Cache (OPFS)</div>${locHtml}</div>
                <div class="cm-ci-col"><div class="cm-ci-ct">Cloud Archive (HF)</div>${hfHtml}</div>
                <div class="cm-ci-col cm-ci-wide"><div class="cm-ci-ct">MT5 VPS Disk</div><div class="cm-ci-kvgrid">${vpsHtml}</div></div>
            </div>
            <div class="cm-ci-actbox">
                <div class="cm-ci-acts">${btns}${vpsJumpBtn}</div>
                ${mt5WalkNote}
            </div>
        </div>`;
    }

    function render5sWorkflowHtml({ defaultYm, dryInfo, vpsStats, skipHfHtml, hasKeys, fmtBytes, symbol = '' }) {
        const dYm = /^\d{4}-(0[1-9]|1[0-2])$/.test(String(defaultYm || '')) ? defaultYm : `${new Date().getUTCFullYear()}-01`;
        const sa = root.TVCacheSyncActions;
        const estN = dryInfo?.todo_months?.length || (sa?.countMonthsInclusive ? sa.countMonthsInclusive(dYm) : 1);
        const estTxt = (sa?.estimateColdDownload && symbol) ? ` · ${sa.formatEstimateText(sa.estimateColdDownload({ symbol, mode: '5s', count: estN }))}` : '';
        const tkcTotal = vpsStats?.success ? `${fmtBytes(vpsStats.tkc?.bytes || 0)} across ${Number(vpsStats.tkc?.files || 0)} .tkc file(s)` : 'Check VPS disk above';
        const cpKeys = Object.keys(vpsStats?.checkpoints_5s || {});
        const cpNote = cpKeys.length ? ` · Resuming ${cpKeys.map((k) => `${k} (${vpsStats.checkpoints_5s[k].days_done}d)`).join(', ')}` : '';
        const dryTxt = dryInfo
            ? `Queue: ${dryInfo.todo_months?.length ? `${dryInfo.todo_months[0]}..${dryInfo.todo_months[dryInfo.todo_months.length - 1]} (${dryInfo.todo_months.length} mo)` : 'Up to date'} · Protected prev: ${dryInfo.prev_ym_protected}${estTxt}`
            : '';
        return `<div class="cm-5s-steps">
            <div class="cm-5s-step">
                <div class="cm-5s-sh"><span class="cm-step-num">1</span><b>Chart Window (Prev + Active Month)</b></div>
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                    <button id="tv-cm-5s-sync-2m" type="button" class="cm-btn cm-btn-sm cm-btn-pri">Sync Prev + Active (2 mo)</button>
                    ${hasKeys ? `<button id="tv-cm-diff-full" type="button" class="cm-btn cm-btn-sm">Compare Cached</button>` : ''}
                </div>
                <span class="cm-5s-note">Loads only last full month + current month into browser cache (0 hot .tkc deletes on live workers). Click any month tile below to load from Cloud (HF CDN).</span>
            </div>
            <div class="cm-5s-step">
                <div class="cm-5s-sh"><span class="cm-step-num">2</span><b>Single-Pass Archive (Isolated C:\\MT5_Repair)</b><span class="cm-hf-stat">VPS Ticks: ${esc(tkcTotal)}${esc(cpNote)}</span></div>
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                    <input id="tv-cm-5s-from" type="month" class="cm-inp" style="height:24px;width:128px;" value="${esc(dYm)}" title="Earliest month for single-pass contiguous 5s backfill" />
                    <button id="tv-cm-5s-dry" type="button" class="cm-btn cm-btn-sm">Check Queue</button>
                    <button id="tv-cm-5s-run" type="button" class="cm-btn cm-btn-sm cm-btn-pri">Backfill 5s (Start → Prev-2)</button>
                </div>
                ${dryTxt ? `<span class="cm-5s-note" style="color:var(--fr-acc);font-weight:600;">${esc(dryTxt)}</span>` : `<span class="cm-5s-note">MT5 always downloads [start..now] backward even for 1 day — run once contiguously in <b>C:\\MT5_Repair</b> (Algo OFF, skips already-sealed HF months, optional Model=4 pre-warm for BTC/ETH/XAU, ≥25 GB guard, wipes .tkc to 0 B once after atomic HF push).${estTxt ? ` <b>${esc(estTxt.slice(3))}</b>` : ''}</span>`}
            </div>
        </div>`;
    }

    function renderVpsInventoryHtml({ vpsStats, filter = 'all', fmtBytes }) {
        if (!vpsStats?.success) return '';
        const hccItems = (vpsStats.hcc?.items || []).map((x) => ({ kind: 'hcc', name: x.name, bytes: x.bytes, year: x.year }));
        const tkcItems = (vpsStats.tkc?.items || []).map((x) => ({ kind: 'tkc', name: x.name, bytes: x.bytes, ym: x.ym }));
        const hcItems = (vpsStats.hc_cache?.items || []).map((x) => ({ kind: 'hc', name: x.name, bytes: x.bytes }));
        const hg = vpsStats.hcc_cleanup_guard || null;
        const tg = vpsStats.tkc_cleanup_guard || null;
        const all = hccItems.concat(tkcItems, hcItems);
        const flt = (filter === 'hcc' || filter === 'tkc' || filter === 'hc') ? filter : 'all';
        const shown = flt === 'all' ? all : all.filter((x) => x.kind === flt);
        const fmtReason = (r) => String(r || '').replace('1D_not_archived_on_hf', '1D not on HF yet').replace('missing_inception_year', 'inception year unknown').replace('missing_1m_year:', 'missing 1m year ');
        const tagFor = (it) => {
            if (it.kind === 'hc') return { cls: 'mut', txt: 'Derived .hc' };
            if (it.kind === 'hcc') {
                if (hg && it.year >= hg.protected_year) return { cls: 'info', txt: 'Active (Protected)' };
                if (hg?.eligible && it.year <= hg.watermark_year) return { cls: 'ok', txt: 'HF ✓ · Safe pre-boot' };
                return { cls: 'warn', txt: 'Locked (guard)' };
            }
            if (tg && it.ym >= tg.prev_ym_protected) return { cls: 'info', txt: 'Prev/Active (Kept)' };
            if (tg?.eligible && it.ym <= tg.watermark_ym) return { cls: 'ok', txt: 'HF ✓ · Safe' };
            return { cls: 'warn', txt: 'Locked (guard)' };
        };
        const rows = shown.length ? shown.map((it) => {
            const t = tagFor(it);
            return `<div class="cm-vps-row"><span class="mono">${esc(it.name)}</span><span style="margin-left:auto;font-variant-numeric:tabular-nums;font-weight:700;">${esc(fmtBytes(it.bytes))}</span><span class="cm-pill ${t.cls}" style="height:18px;font-size:9.5px;padding:0 6px;">${esc(t.txt)}</span></div>`;
        }).join('') : `<div class="cm-ci-empty" style="padding:8px;">No files in this category on VPS.</div>`;
        const hccGuardTxt = hg ? (hg.eligible ? `HCC: Safe ≤ ${hg.watermark_year} (1D + all yrs on HF · ${hg.protected_year}.hcc kept${hg.queued_count ? ` · ${hg.queued_count} queued` : ''})` : `HCC: Locked — ${fmtReason(hg.blocked_reason)}`) : 'HCC: Guard active';
        const tkcGuardTxt = tg ? (tg.eligible ? `TKC: Safe ≤ ${tg.watermark_ym} (prev ${tg.prev_ym_protected} protected)` : `TKC: Locked${tg.blocked_by_missing_ym ? ` — missing ${tg.blocked_by_missing_ym}` : ' (no older HF months)'}`) : 'TKC: Guard active';
        const truncNote = (vpsStats.hcc?.truncated || vpsStats.tkc?.truncated || vpsStats.hc_cache?.truncated) ? ' · Showing top 200 per type' : '';
        return `<div class="cm-vps-inv">
            <div class="cm-ci-hd">
                <div class="cm-inv-tabs">
                    <button type="button" class="${flt === 'all' ? 'active' : ''}" data-cm-inv-flt="all">All (${all.length})</button>
                    <button type="button" class="${flt === 'hcc' ? 'active' : ''}" data-cm-inv-flt="hcc">.hcc (${vpsStats.hcc?.files || 0} · ${esc(fmtBytes(vpsStats.hcc?.bytes || 0))})</button>
                    <button type="button" class="${flt === 'tkc' ? 'active' : ''}" data-cm-inv-flt="tkc">.tkc (${vpsStats.tkc?.files || 0} · ${esc(fmtBytes(vpsStats.tkc?.bytes || 0))})</button>
                    <button type="button" class="${flt === 'hc' ? 'active' : ''}" data-cm-inv-flt="hc">.hc Cache (${vpsStats.hc_cache?.files || 0} · ${esc(fmtBytes(vpsStats.hc_cache?.bytes || 0))})</button>
                </div>
                <div style="display:flex;gap:5px;flex-wrap:wrap;">
                    <button id="tv-cm-vps-inv-refresh" type="button" class="cm-btn cm-btn-sm">↻ Refresh</button>
                    ${(vpsStats.hc_cache?.files || 0) > 0 ? `<button id="tv-cm-clear-hc" type="button" class="cm-btn cm-btn-sm" title="Removes only derived .hc / cache/ files (never touches raw .hcc or .tkc)">Clear .hc</button>` : ''}
                    ${hg?.eligible ? `<button id="tv-cm-queue-hcc" type="button" class="cm-btn cm-btn-sm cm-btn-pri" title="Queues only ≤ ${hg.watermark_year}.hcc for safe removal before next MT5 boot (never deletes while live)">Queue Safe .hcc</button>` : ''}
                </div>
            </div>
            <div class="cm-guard-bar"><span class="cm-pill ${hg?.eligible ? 'ok' : 'warn'}">${esc(hccGuardTxt)}</span><span class="cm-pill ${tg?.eligible ? 'ok' : 'warn'}">${esc(tkcGuardTxt)}</span>${truncNote ? `<span class="cm-hf-stat">${esc(truncNote)}</span>` : ''}</div>
            <div class="cm-vps-list">${rows}</div>
        </div>`;
    }

    function _buildVerifiedMap(sel) {
        const map = new Map();
        const srv = String(sel?.broker || '').replace(/^MT5@/i, '').trim().toLowerCase();
        const sym = String(sel?.symbol || '').split(':').pop().toUpperCase();
        const rec = root.TVCacheRepairQueueUI?.getStatus?.()?.recent_jobs || [];
        let latestMeta = null;
        for (const j of rec) {
            if (!j || j.job_type !== 'repair_audit' || j.status !== 'done' || !Array.isArray(j.result?.dates)) continue;
            if (String(j.server || '').trim().toLowerCase() !== srv || String(j.symbol || '').split(':').pop().toUpperCase() !== sym) continue;
            if (!latestMeta) latestMeta = { years: j.years || [], method: j.result?.download_method || j.download_method || 'copy_rates_from_pos' };
            for (const d of j.result.dates) {
                if (!d?.date || map.has(d.date)) continue;
                const hccB = Number(d.hcc_before_bytes || 0), hccA = Number(d.hcc_after_bytes || 0);
                const same = hccB > 0 && hccA > 0 && hccB === hccA;
                const m1 = Number(d.m1_bars ?? 0), bm1 = Number(d.before_m1_bars ?? 0);
                const res = (same && bm1 === 0 && m1 > 0 && m1 <= 60) ? 'same_hcc_m1_partial' : String(d.resolution || (m1 === 0 && Number(d.d1_bars ?? 0) === 0 ? 'confirmed_empty' : 'changed_check'));
                map.set(d.date, { ...d, _res: res, _same: same });
            }
        }
        return { map, latestMeta };
    }

    const _WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const _dayShort = (ds) => {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(String(ds || ''))) return '—';
        const d = new Date(`${ds}T00:00:00Z`);
        return Number.isNaN(d.getTime()) ? '—' : _WEEKDAYS[d.getUTCDay()];
    };
    const _fmtHccMb = (b) => (Number(b || 0) >= 1048576 ? `${(Number(b) / 1048576).toFixed(1)} MB` : (Number(b || 0) > 0 ? `${(Number(b) / 1024).toFixed(0)} KB` : '0 B'));

    function _verInfo(v) {
        if (!v) return null;
        const r = v._res;
        const m1 = Number(v.m1_bars ?? 0), bm1 = Number(v.before_m1_bars ?? 0);
        const d1 = Number(v.d1_bars ?? 0), bd1 = Number(v.before_d1_bars ?? 0);
        const hccB = Number(v.hcc_before_bytes || 0), hccA = Number(v.hcc_after_bytes || 0);
        const hccTxt = hccB > 0 && hccA > 0 ? `.hcc ${_fmtHccMb(hccB)} → ${_fmtHccMb(hccA)}${v._same ? ' (identical)' : ''}` : '';
        const delta = `${bm1}→${m1} M1 · D1 ${bd1}→${d1}`;
        const map = {
            confirmed_empty: { dot: 'ok', lbl: v._same ? 'Cold Empty · same .hcc' : 'Cold Empty', desc: 'Still empty on fresh server pull' },
            same_hcc_m1_partial: { dot: 'warn', lbl: `Same .hcc · open/DST`, desc: 'Identical .hcc bytes — sparse open/DST bar shift, not recovered data' },
            same_hcc_offset_diff: { dot: 'warn', lbl: 'Same .hcc · DST offset', desc: 'Identical .hcc bytes — UTC/DST slice offset, not new data' },
            unchanged_same_hcc: { dot: 'warn', lbl: 'Same .hcc · unchanged', desc: 'Broker returned identical .hcc bytes — unchanged' },
            recovered: { dot: 'ok', lbl: 'New data recovered', desc: 'Fresh server download returned additional bars' },
        };
        const m = map[r] || { dot: 'mut', lbl: `Verified · M1=${m1}`, desc: 'Cold-checked on repair terminal' };
        const tip = `${m.desc} · Before M1=${bm1}/D1=${bd1} → After M1=${m1}/D1=${d1}${hccTxt ? ` · ${hccTxt}` : ''}`;
        return { ...m, delta, tip, r };
    }

    function _renderAnomRow(it, verMap) {
        const kindShort = {
            ext_missing_day: 'Missing 1D', mt5_d1_glitch: '1D Glitch',
            missing_day: 'Missing 1m', empty_year: 'Empty Yr',
            low_bars: 'Low 1m', hl_incomplete: 'H/L Narrow',
        };
        const st = String(it.status || 'open');
        const vr = verMap.get(String(it.date || ''));
        const vi = _verInfo(vr);
        const typeCls = st === 'accepted' ? 'ok' : (st === 'issue' ? 'err' : (vi ? '' : (it.kind === 'low_bars' || it.kind === 'hl_incomplete' ? '' : 'warn')));
        const baseLbl = kindShort[it.kind] || String(it.kind || 'Gap');
        const typeLbl = st === 'accepted' ? `${baseLbl} · Valid` : (st === 'issue' ? `${baseLbl} · Issue` : baseLbl);
        const proofDot = vi ? vi.dot : 'mut';
        const rawNote = String(it.note || '').replace(/\s*\(span[^)]*\)/i, '').replace(/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\s*(?:·\s*)?/i, '').trim();
        const cleanNote = (!rawNote || /^Missing in MT5 1D$/i.test(rawNote)) ? 'Not cold-verified' : rawNote;
        const proofTxt = vi ? vi.lbl : cleanNote;
        const deltaTxt = vi ? vi.delta : (Number(it.m1_bars || 0) > 0 ? `${Number(it.m1_bars).toLocaleString()} M1` : '—');
        const rowTip = [vi ? vi.tip : '', it.note || ''].filter(Boolean).join(' | ');
        const acts = st === 'accepted'
            ? `<button type="button" class="cm-av-abtn err" data-cm-anom-status="issue" data-cm-anom-date="${esc(it.date)}" data-cm-anom-kind="${esc(it.kind)}" title="Flag as real missing data issue">Issue</button><button type="button" class="cm-av-abtn" data-cm-anom-status="open" data-cm-anom-date="${esc(it.date)}" data-cm-anom-kind="${esc(it.kind)}" title="Reopen for review">Reopen</button>`
            : (st === 'issue'
                ? `<button type="button" class="cm-av-abtn ok" data-cm-anom-status="accepted" data-cm-anom-date="${esc(it.date)}" data-cm-anom-kind="${esc(it.kind)}" title="Mark valid broker closure">Valid</button><button type="button" class="cm-av-abtn" data-cm-anom-status="open" data-cm-anom-date="${esc(it.date)}" data-cm-anom-kind="${esc(it.kind)}" title="Clear real-issue flag">Clear</button>`
                : `<button type="button" class="cm-av-abtn ok" data-cm-anom-status="accepted" data-cm-anom-date="${esc(it.date)}" data-cm-anom-kind="${esc(it.kind)}" title="Mark valid broker closure">Valid</button><button type="button" class="cm-av-abtn err" data-cm-anom-status="issue" data-cm-anom-date="${esc(it.date)}" data-cm-anom-kind="${esc(it.kind)}" title="Flag as real missing data issue (blocks 5s Rebuild)">Issue</button>`);
        return `<div class="cm-av-grid cm-av-row" title="${esc(rowTip)}">
            <span class="cm-av-dt">${esc(it.date)}</span>
            <span class="cm-av-day">${esc(_dayShort(it.date))}</span>
            <span class="cm-av-type ${typeCls}">${esc(typeLbl)}</span>
            <span class="cm-av-proof${vi ? '' : ' mut'}"><i class="cm-av-dot ${proofDot}"></i><span>${esc(proofTxt)}</span></span>
            <span class="cm-av-delta">${esc(deltaTxt)}</span>
            <div class="cm-av-acts"><button type="button" class="cm-av-abtn" data-cm-probe-date="${esc(it.date)}" data-cm-probe-kind="${esc(it.kind)}" data-cm-probe-bars="${Number(it.m1_bars || 0)}" title="Verify &amp; Plot side-by-side">Plot</button>${acts}</div>
        </div>`;
    }

    const _COLS_HDR = `<div class="cm-av-cols"><span>Date</span><span>Day</span><span>Type</span><span>Cold Verification</span><span>Before → After</span><span style="text-align:right;">Actions</span></div>`;

    function _renderGroup(title, dotCls, list, verMap, btnsHtml = '', hint = '', open = true) {
        if (!list.length) return '';
        return `<details class="cm-av-grp"${open ? ' open' : ''}>
            <summary class="cm-av-grp-hd" onclick="if(event.target.closest('button'))event.preventDefault();">
                <span class="cm-av-grp-l"><span class="cm-av-chev">▸</span><i class="cm-av-dot ${dotCls}"></i><span>${esc(title)}</span><span class="cm-av-cnt">${list.length}</span>${hint ? `<span class="cm-av-grp-sub">${esc(hint)}</span>` : ''}</span>
                ${btnsHtml ? `<div class="cm-av-grp-r">${btnsHtml}</div>` : ''}
            </summary>
            ${_COLS_HDR}
            ${list.map((it) => _renderAnomRow(it, verMap)).join('')}
        </details>`;
    }

    function renderAnomaliesHtml({ sel, anomalies, expanded = true, closuresOpen = false, filter = '', embeddedTab = false }) {
        if (!sel || !String(sel.broker || '').toUpperCase().startsWith('MT5') || !anomalies) return '';
        const openN = Number(anomalies.open_count || 0), issueN = Number(anomalies.issue_count || 0);
        const softN = Number(anomalies.soft_count || 0), accN = Number(anomalies.accepted_count || 0);
        const closures = Array.isArray(anomalies.closures) ? anomalies.closures : [];
        const cloN = Number(anomalies.closure_count ?? closures.length);
        const items = Array.isArray(anomalies.items) ? anomalies.items : [];
        const { map: verMap, latestMeta: verMeta } = _buildVerifiedMap(sel);
        const hardN = openN + issueN;
        if (!embeddedTab && !openN && !issueN && !softN && !accN && !cloN && !items.length) return '';
        const isSoft = (it) => it && (it.kind === 'low_bars' || it.kind === 'hl_incomplete');
        const isActionable = (it) => it && !isSoft(it) && (it.status === 'open' || it.status === 'issue' || !it.status);
        const effFilter = filter || (embeddedTab ? (hardN > 0 ? 'actionable' : (softN > 0 ? 'soft' : (cloN > 0 ? 'closures' : 'all'))) : (closuresOpen ? 'all' : 'actionable'));
        const actionItems = items.filter(isActionable);
        const softItems = items.filter((it) => isSoft(it) && it.status !== 'accepted');
        const validItems = items.filter((it) => it.status === 'accepted');
        const shownItems = effFilter === 'closures' ? [] : (effFilter === 'actionable' ? actionItems : (effFilter === 'soft' ? softItems : (effFilter === 'valid' ? validItems : items)));
        const showClosures = effFilter === 'closures' || (!embeddedTab && closuresOpen && effFilter === 'all');

        // Partition open/issue actionable items by cold-verification bucket (zero duplicate counts)
        const bIssue = [], bUnver = [], bSame = [], bEmpty = [], bRec = [];
        for (const it of actionItems) {
            const vr = verMap.get(String(it.date || ''));
            if (it.status === 'issue') bIssue.push(it);
            else if (!vr) bUnver.push(it);
            else if (vr._res === 'confirmed_empty') bEmpty.push(it);
            else if (['unchanged_same_hcc', 'same_hcc_offset_diff', 'same_hcc_m1_partial'].includes(vr._res)) bSame.push(it);
            else bRec.push(it);
        }
        const verAllItems = [...bSame, ...bEmpty, ...bRec];
        const verAllDates = [...new Set(verAllItems.map((x) => String(x.date)))];
        const verEmptyDates = bEmpty.map((x) => String(x.date));
        const verSameDates = bSame.map((x) => String(x.date));
        const verYrs = [...new Set(verAllDates.map((d) => d.slice(0, 4)).filter((y) => /^\d{4}$/.test(y)))].sort();
        const verMethodLbl = verMeta?.method === 'copy_rates_from_pos' ? 'pos' : (verMeta?.method === 'strategy_tester' ? 'Tester M2' : (verMeta?.method === 'ea' ? 'EA' : String(verMeta?.method || 'pos')));
        const allVerified = actionItems.length > 0 && bUnver.length === 0 && bIssue.length === 0;

        // Top tab bar: ONLY show unverified Mark Valid / Weekends when not already cold-verified (zero triple-buttons!)
        const unvWkndN = bUnver.filter((it) => { const d = new Date(`${it.date}T00:00:00Z`); return d.getUTCDay() === 0 || d.getUTCDay() === 6; }).length;
        const repAllItems = items.filter((it) => it && (it.status === 'open' || it.status === 'issue' || !it.status) && /^\d{4}-\d{2}-\d{2}$/.test(String(it.date || '')));
        const repAllYrs = [...new Set(repAllItems.map((it) => Number(String(it.date).slice(0, 4))).filter((y) => y >= 1970))].sort((a, b) => a - b);
        const repAllDts = [...new Set(repAllItems.map((it) => String(it.date)))].sort();
        const barActs = expanded ? `<div style="display:flex;gap:5px;flex-wrap:wrap;margin-left:auto;">
            ${repAllYrs.length > 0 ? `<button type="button" class="cm-btn cm-btn-sm" data-cm-repair-all-yrs="${esc(repAllYrs.join(','))}" data-cm-repair-all-dts="${esc(repAllDts.join(','))}" title="Re-download ${repAllYrs.length} open year(s) (${repAllDts.length} dates) on isolated C:\\MT5_Repair">Repair All Open (${repAllYrs.length} ${repAllYrs.length === 1 ? 'yr' : 'yrs'})</button>` : ''}
            ${(!allVerified && unvWkndN > 0) ? `<button type="button" class="cm-btn cm-btn-sm" data-cm-anom-bulk="weekends_only" title="Mark all open Sat/Sun gaps as Valid closures">Mark Weekends Valid (${unvWkndN})</button>` : ''}
            ${(!allVerified && actionItems.length > 0 && verAllDates.length === 0) ? `<button type="button" class="cm-btn cm-btn-sm cm-btn-pri" data-cm-anom-bulk="all_open" title="Mark all open gaps as Valid closures">Mark All Valid (${actionItems.length})</button>` : ''}
        </div>` : '';

        const tabBtn = (id, lbl, cnt) => `<button type="button" class="${effFilter === id ? 'active' : ''}" data-cm-anom-flt="${id}">${esc(lbl)}<span class="cm-av-cnt">${cnt}</span></button>`;
        const fltBar = expanded ? `<div class="cm-av-bar">
            <div class="cm-av-tabs">
                ${tabBtn('actionable', 'Needs Review', actionItems.length)}
                ${tabBtn('soft', 'Soft', softItems.length)}
                ${tabBtn('valid', 'Valid', validItems.length)}
                ${tabBtn('closures', 'Auto-Closed', cloN)}
                ${tabBtn('all', 'All', items.length)}
            </div>
            ${barActs}
        </div>` : '';

        const sumDots = [];
        if (bEmpty.length) sumDots.push(`<span class="cm-av-dotstat"><i class="cm-av-dot ok"></i>${bEmpty.length} empty</span>`);
        if (bSame.length) sumDots.push(`<span class="cm-av-dotstat"><i class="cm-av-dot warn"></i>${bSame.length} same .hcc</span>`);
        if (bRec.length) sumDots.push(`<span class="cm-av-dotstat"><i class="cm-av-dot ok"></i>${bRec.length} recovered</span>`);
        const verBanner = (expanded && verAllDates.length > 0 && (effFilter === 'actionable' || effFilter === 'all')) ? `<div class="cm-av-summary">
            <div class="cm-av-sum-l">
                <span class="cm-av-sum-t">Cold Repair Verified</span>
                <span class="cm-av-meta">${esc(`${verYrs.join(', ')} · ${verMethodLbl}`)}</span>
                ${sumDots.join('')}
            </div>
            <button type="button" class="cm-btn cm-btn-sm cm-btn-pri" data-cm-anom-bulk-dates="${esc(verAllDates.join(','))}" data-cm-anom-bulk-st="accepted" title="Mark all ${verAllDates.length} cold-verified open dates as Valid">Accept All ${verAllDates.length} Verified</button>
        </div>` : '';

        const bodyParts = [];
        if (expanded) {
            if (effFilter === 'actionable' && verAllDates.length > 0) {
                bodyParts.push(_renderGroup('Flagged Real Issue', 'err', bIssue, verMap, '', 'Marked as real missing broker data'));
                bodyParts.push(_renderGroup('Needs Cold Verification', 'mut', bUnver, verMap, '', 'Run Repair All Open to verify on C:\\MT5_Repair'));
                bodyParts.push(_renderGroup('Same .hcc · Open / DST Shift', 'warn', bSame, verMap,
                    `<button type="button" class="cm-av-abtn ok" data-cm-anom-bulk-dates="${esc(verSameDates.join(','))}" data-cm-anom-bulk-st="accepted">Mark ${bSame.length} Valid</button><button type="button" class="cm-av-abtn err" data-cm-anom-bulk-dates="${esc(verSameDates.join(','))}" data-cm-anom-bulk-st="issue">Flag ${bSame.length} Issue</button>`,
                    'Fresh pull returned identical .hcc bytes — late Sunday open bars / DST shift, not a download error'));
                bodyParts.push(_renderGroup('Confirmed Empty on Fresh Pull', 'ok', bEmpty, verMap,
                    `<button type="button" class="cm-av-abtn ok" data-cm-anom-bulk-dates="${esc(verEmptyDates.join(','))}" data-cm-anom-bulk-st="accepted">Mark ${bEmpty.length} Valid</button>`,
                    'Fresh pull returned 0 bars — broker closure / no data on server'));
                const bRecDates = bRec.map((x) => String(x.date));
                bodyParts.push(_renderGroup('Recovered / Checked', 'ok', bRec, verMap,
                    `<button type="button" class="cm-av-abtn ok" data-cm-anom-bulk-dates="${esc(bRecDates.join(','))}" data-cm-anom-bulk-st="accepted">Mark ${bRec.length} Valid</button>`,
                    'Fresh server pull returned additional bars'));
            } else if (shownItems.length) {
                bodyParts.push(`${_COLS_HDR}${shownItems.map((it) => _renderAnomRow(it, verMap)).join('')}`);
            }
            if (showClosures && closures.length) {
                if (!shownItems.length) bodyParts.push(_COLS_HDR);
                bodyParts.push(closures.map((c) => {
                    const dLbl = c.end_date && c.end_date !== c.date ? `${c.date}..${c.end_date.slice(5)}` : c.date;
                    return `<div class="cm-av-grid cm-av-row is-clo" title="${esc(c.note || '')}">
                        <span class="cm-av-dt">${esc(dLbl)}</span>
                        <span class="cm-av-day">${esc(_dayShort(c.date))}</span>
                        <span class="cm-av-type ok">Auto-Closed</span>
                        <span class="cm-av-proof mut"><i class="cm-av-dot ok"></i><span>${esc(c.note || 'Expected broker closure')}</span></span>
                        <span class="cm-av-delta">—</span>
                        <div class="cm-av-acts"><button type="button" class="cm-av-abtn" data-cm-probe-date="${esc(c.date)}" data-cm-probe-kind="${esc(c.kind)}" data-cm-probe-bars="0">Plot</button><button type="button" class="cm-av-abtn err" data-cm-anom-status="issue" data-cm-anom-date="${esc(c.date)}" data-cm-anom-kind="${esc(c.kind)}">Issue</button></div>
                    </div>`;
                }).join(''));
            }
        }
        const provTxt = anomalies.ext_provider ? ` · ${anomalies.ext_provider}` : '';
        const chkTxt = anomalies.ext_checked_through ? ` · checked ${anomalies.ext_checked_through}` : '';
        const summaryParts = [];
        if (issueN > 0) summaryParts.push(`${issueN} real issue`);
        summaryParts.push(`${openN} open`);
        if (softN > 0) summaryParts.push(`${softN} soft`);
        summaryParts.push(`${accN} valid`);
        if (cloN > 0) summaryParts.push(`${cloN} auto-closed`);
        const cardCls = issueN > 0 ? ' is-err' : ((hardN > 0 && !allVerified) ? ' is-warn' : '');
        const pillCls = issueN > 0 ? 'err' : ((hardN > 0 && !allVerified) ? 'warn' : 'ok');
        const emptyMsg = effFilter === 'closures' ? 'No auto-classified holiday closures recorded.'
            : (effFilter === 'actionable' ? 'All clear — zero unexplained missing-day gaps.' : 'No entries match this filter.');
        const bodyHtml = bodyParts.filter(Boolean).join('');
        return `<div class="cm-av-card${cardCls}">
            <div class="cm-av-hd">
                <div class="cm-av-hd-l">
                    <span class="cm-av-title">Integrity Anomalies</span>
                    <span class="cm-pill ${pillCls}" style="height:20px;font-size:10px;padding:0 8px;">${esc(summaryParts.join(' · '))}</span>
                </div>
                <div class="cm-anom-hd-r">
                    <span class="cm-av-meta">${esc(`Ext 1D${provTxt}${chkTxt}`)}</span>
                    ${embeddedTab ? '' : `${(expanded && cloN > 0) ? `<button id="tv-cm-anom-closures-toggle" type="button" class="cm-btn cm-btn-sm">${closuresOpen ? 'Hide Closures' : `Closures (${cloN})`}</button>` : ''}<button id="tv-cm-anom-toggle" type="button" class="cm-btn cm-btn-sm">${expanded ? 'Hide' : `Show (${items.length + cloN})`}</button>`}
                </div>
            </div>
            ${fltBar}
            ${verBanner}
            ${expanded ? `<div id="tv-cm-anom-body" class="cm-av-body">${bodyHtml || `<div class="cm-ci-empty" style="padding:18px;text-align:center;">${esc(emptyMsg)}</div>`}</div>` : ''}
        </div>`;
    }

    const api = { computeHfTotals, renderStorageStripHtml, renderVpsInventoryHtml, renderAnomaliesHtml, renderChunkInspectorHtml, render5sWorkflowHtml, fmtUtcDate, shortSha };
    if (root) root.TVCacheChunkInspector = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
