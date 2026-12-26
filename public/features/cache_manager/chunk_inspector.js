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

    function _verBadgeHtml(v) {
        if (!v) return '';
        const r = v._res;
        const m1 = Number(v.m1_bars ?? 0), bm1 = Number(v.before_m1_bars ?? 0);
        const hccTxt = Number(v.hcc_before_bytes || 0) > 0 && Number(v.hcc_after_bytes || 0) > 0
            ? ` · .hcc ${(Number(v.hcc_before_bytes) / 1048576).toFixed(1)}→${(Number(v.hcc_after_bytes) / 1048576).toFixed(1)} MB${v._same ? ' (same)' : ''}`
            : '';
        const tip = `Cold verified: Before M1=${bm1}/D1=${v.before_d1_bars ?? 0} → After M1=${m1}/D1=${v.d1_bars ?? 0}${hccTxt}${v.note ? ` · ${v.note}` : ''}`;
        if (r === 'confirmed_empty') return `<span class="cm-pill ok" style="height:18px;font-size:9.5px;padding:0 6px;" title="${esc(tip)}">✓ Cold Empty (M1=0${v._same ? ' · same .hcc' : ''})</span>`;
        if (r === 'same_hcc_m1_partial') return `<span class="cm-pill warn" style="height:18px;font-size:9.5px;padding:0 6px;" title="${esc(tip)}">Same .hcc · M1=${m1} (open/DST)</span>`;
        if (r === 'same_hcc_offset_diff') return `<span class="cm-pill warn" style="height:18px;font-size:9.5px;padding:0 6px;" title="${esc(tip)}">Same .hcc · M1=${m1} (DST)</span>`;
        if (r === 'unchanged_same_hcc') return `<span class="cm-pill warn" style="height:18px;font-size:9.5px;padding:0 6px;" title="${esc(tip)}">Same .hcc · Unchanged</span>`;
        if (r === 'recovered') return `<span class="cm-pill ok" style="height:18px;font-size:9.5px;padding:0 6px;" title="${esc(tip)}">✓ Resolved (${bm1}→${m1})</span>`;
        return `<span class="cm-pill info" style="height:18px;font-size:9.5px;padding:0 6px;" title="${esc(tip)}">Verified M1=${m1}</span>`;
    }

    function renderAnomaliesHtml({ sel, anomalies, expanded = true, closuresOpen = false, filter = '', embeddedTab = false }) {
        if (!sel || !String(sel.broker || '').toUpperCase().startsWith('MT5') || !anomalies) return '';
        const openN = Number(anomalies.open_count || 0);
        const issueN = Number(anomalies.issue_count || 0);
        const softN = Number(anomalies.soft_count || 0);
        const accN = Number(anomalies.accepted_count || 0);
        const closures = Array.isArray(anomalies.closures) ? anomalies.closures : [];
        const cloN = Number(anomalies.closure_count ?? closures.length);
        const items = Array.isArray(anomalies.items) ? anomalies.items : [];
        const { map: verMap, latestMeta: verMeta } = _buildVerifiedMap(sel);
        const hardN = openN + issueN;
        if (!embeddedTab && openN === 0 && issueN === 0 && softN === 0 && accN === 0 && cloN === 0 && !items.length) return '';
        const kindMap = {
            ext_missing_day: { cls: 'warn', lbl: 'Unexplained 1D' },
            mt5_d1_glitch: { cls: 'err', lbl: '1D Missing (1m Exists)' },
            missing_day: { cls: 'err', lbl: 'Missing 1m' },
            empty_year: { cls: 'err', lbl: 'Empty Year' },
            low_bars: { cls: 'info', lbl: 'Low 1m Bars' },
            hl_incomplete: { cls: 'mut', lbl: 'H/L Narrow' },
        };
        const isSoft = (it) => it && (it.kind === 'low_bars' || it.kind === 'hl_incomplete');
        const isActionable = (it) => it && !isSoft(it) && (it.status === 'open' || it.status === 'issue' || !it.status);
        const effFilter = filter || (embeddedTab ? (hardN > 0 ? 'actionable' : (softN > 0 ? 'soft' : (cloN > 0 ? 'closures' : 'all'))) : (closuresOpen ? 'all' : 'actionable'));
        const actionItems = items.filter(isActionable);
        const softItems = items.filter((it) => isSoft(it) && it.status !== 'accepted');
        const validItems = items.filter((it) => it.status === 'accepted');
        const shownItems = effFilter === 'closures' ? [] : (
            effFilter === 'actionable' ? actionItems
                : (effFilter === 'soft' ? softItems
                    : (effFilter === 'valid' ? validItems : items))
        );
        const showClosures = effFilter === 'closures' || (!embeddedTab && closuresOpen && effFilter === 'all');
        const rows = expanded ? shownItems.map((it) => {
            const km = kindMap[it.kind] || { cls: 'warn', lbl: String(it.kind || 'Anomaly') };
            const st = String(it.status || 'open');
            const badgeCls = st === 'accepted' ? 'ok' : (st === 'issue' ? 'err' : km.cls);
            const badgeLbl = st === 'accepted' ? `${km.lbl} · Valid` : (st === 'issue' ? `${km.lbl} · Real Issue` : km.lbl);
            const vr = verMap.get(String(it.date || ''));
            const verPill = _verBadgeHtml(vr);
            const priValid = vr?._res === 'confirmed_empty' ? ' cm-btn-pri' : '';
            const acts = st === 'accepted'
                ? `<button type="button" class="cm-btn cm-btn-sm" data-cm-anom-status="issue" data-cm-anom-date="${esc(it.date)}" data-cm-anom-kind="${esc(it.kind)}">Real Issue</button><button type="button" class="cm-btn cm-btn-sm" data-cm-anom-status="open" data-cm-anom-date="${esc(it.date)}" data-cm-anom-kind="${esc(it.kind)}">Reopen</button>`
                : (st === 'issue'
                    ? `<button type="button" class="cm-btn cm-btn-sm${priValid}" data-cm-anom-status="accepted" data-cm-anom-date="${esc(it.date)}" data-cm-anom-kind="${esc(it.kind)}">Mark Valid</button><button type="button" class="cm-btn cm-btn-sm" data-cm-anom-status="open" data-cm-anom-date="${esc(it.date)}" data-cm-anom-kind="${esc(it.kind)}">Clear</button>`
                    : `<button type="button" class="cm-btn cm-btn-sm${priValid}" data-cm-anom-status="accepted" data-cm-anom-date="${esc(it.date)}" data-cm-anom-kind="${esc(it.kind)}" title="Confirmed holiday or expected broker closure">Mark Valid</button><button type="button" class="cm-btn cm-btn-sm cm-btn-danger" data-cm-anom-status="issue" data-cm-anom-date="${esc(it.date)}" data-cm-anom-kind="${esc(it.kind)}" title="Flag as real missing data issue (blocks 5s Rebuild)">Real Issue</button>`);
            const rowNote = vr?.note ? `${vr.note}${it.note ? ` · ${it.note}` : ''}` : (it.note || '');
            return `<div class="cm-vps-row" style="flex-wrap:wrap;padding:7px 11px;gap:6px;">
                <span class="mono" style="font-weight:700;min-width:82px;">${esc(it.date)}</span>
                <span class="cm-pill ${badgeCls}" style="height:18px;font-size:9.5px;padding:0 6px;">${esc(badgeLbl)}</span>
                ${verPill}
                ${Number(it.m1_bars || 0) > 0 ? `<span class="cm-hf-stat">${Number(it.m1_bars).toLocaleString()} bars</span>` : ''}
                <span class="cm-hf-stat" style="flex:1;min-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(rowNote)}">${esc(rowNote)}</span>
                <div style="display:flex;gap:4px;"><button type="button" class="cm-btn cm-btn-sm" data-cm-probe-date="${esc(it.date)}" data-cm-probe-kind="${esc(it.kind)}" data-cm-probe-bars="${Number(it.m1_bars || 0)}" title="Run 5-step live MT5 verification probe & open side-by-side Plot">Verify &amp; Plot</button>${acts}</div>
            </div>`;
        }).join('') : '';
        const closureRows = (expanded && showClosures && closures.length) ? closures.map((c) => {
            const dLbl = c.end_date && c.end_date !== c.date ? `${c.date}..${c.end_date.slice(5)}` : c.date;
            return `<div class="cm-vps-row" style="flex-wrap:wrap;padding:7px 11px;opacity:.9;">
                <span class="mono" style="font-weight:700;min-width:108px;">${esc(dLbl)}</span>
                <span class="cm-pill info" style="height:18px;font-size:9.5px;padding:0 6px;">Valid · Auto-Closed</span>
                <span class="cm-hf-stat" style="flex:1;min-width:140px;" title="${esc(c.note || '')}">${esc(c.note || '')}</span>
                <div style="display:flex;gap:4px;"><button type="button" class="cm-btn cm-btn-sm" data-cm-probe-date="${esc(c.date)}" data-cm-probe-kind="${esc(c.kind)}" data-cm-probe-bars="0" title="Verify closure with 5-step probe & Plot">Verify &amp; Plot</button><button type="button" class="cm-btn cm-btn-sm" data-cm-anom-status="issue" data-cm-anom-date="${esc(c.date)}" data-cm-anom-kind="${esc(c.kind)}" title="Override auto-classification if you believe this was a real outage">Flag Real Issue</button></div>
            </div>`;
        }).join('') : '';
        const provTxt = anomalies.ext_provider ? ` · ${anomalies.ext_provider}` : '';
        const chkTxt = anomalies.ext_checked_through ? ` · checked ${anomalies.ext_checked_through}` : '';
        const summaryParts = [];
        if (issueN > 0) summaryParts.push(`${issueN} real issue`);
        summaryParts.push(`${openN} open`);
        if (softN > 0) summaryParts.push(`${softN} soft`);
        summaryParts.push(`${accN} valid`);
        if (cloN > 0) summaryParts.push(`${cloN} auto-closed`);
        const wkndOpenN = actionItems.filter((it) => { const d = new Date(`${it.date}T00:00:00Z`); const w = d.getUTCDay(); return w === 0 || w === 6; }).length;
        const repAllItems = items.filter((it) => it && (it.status === 'open' || it.status === 'issue' || !it.status) && /^\d{4}-\d{2}-\d{2}$/.test(String(it.date || '')));
        const repAllYrs = [...new Set(repAllItems.map((it) => Number(String(it.date).slice(0, 4))).filter((y) => y >= 1970))].sort((a, b) => a - b);
        const repAllDts = [...new Set(repAllItems.map((it) => String(it.date)))].sort();
        const bulkActs = expanded && (actionItems.length > 0 || repAllYrs.length > 0)
            ? `<div style="display:flex;gap:5px;flex-wrap:wrap;margin-left:auto;">${repAllYrs.length > 0 ? `<button type="button" class="cm-btn cm-btn-sm" data-cm-repair-all-yrs="${esc(repAllYrs.join(','))}" data-cm-repair-all-dts="${esc(repAllDts.join(','))}" title="1-click cold .hcc re-download on isolated C:\\MT5_Repair for all ${repAllYrs.length} open year(s) (${repAllDts.length} dates)">Repair All Open (${repAllYrs.length} yrs)</button>` : ''}${wkndOpenN > 0 ? `<button type="button" class="cm-btn cm-btn-sm" data-cm-anom-bulk="weekends_only" title="Mark all open Sat/Sun missing days as Valid broker closures">Mark Weekends Valid (${wkndOpenN})</button>` : ''}${actionItems.length > 0 ? `<button type="button" class="cm-btn cm-btn-sm cm-btn-pri" data-cm-anom-bulk="all_open" title="Mark all open hard gaps as Valid closures">Mark All Valid (${actionItems.length})</button>` : ''}</div>`
            : '';
        const fltBar = expanded ? `<div class="cm-anom-tabs" style="align-items:center;flex-wrap:wrap;">
            <button type="button" class="${effFilter === 'actionable' ? 'active' : ''}" data-cm-anom-flt="actionable">Needs Review (${actionItems.length})</button>
            <button type="button" class="${effFilter === 'soft' ? 'active' : ''}" data-cm-anom-flt="soft">Soft (${softItems.length})</button>
            <button type="button" class="${effFilter === 'valid' ? 'active' : ''}" data-cm-anom-flt="valid">Valid (${validItems.length})</button>
            <button type="button" class="${effFilter === 'closures' ? 'active' : ''}" data-cm-anom-flt="closures">Auto-Closed (${cloN})</button>
            <button type="button" class="${effFilter === 'all' ? 'active' : ''}" data-cm-anom-flt="all">All (${items.length})</button>
            ${bulkActs}
        </div>` : '';
        const verEmptyDates = [], verSameDates = [], verRecDates = [], verOtherDates = [];
        for (const it of actionItems) {
            const dStr = String(it.date || '');
            const vr = verMap.get(dStr);
            if (!vr) continue;
            if (vr._res === 'confirmed_empty') verEmptyDates.push(dStr);
            else if (['unchanged_same_hcc', 'same_hcc_offset_diff', 'same_hcc_m1_partial'].includes(vr._res)) verSameDates.push(dStr);
            else if (vr._res === 'recovered') verRecDates.push(dStr);
            else verOtherDates.push(dStr);
        }
        const verAllDates = [...new Set([...verEmptyDates, ...verSameDates, ...verRecDates, ...verOtherDates])];
        const verYrs = [...new Set(verAllDates.map((d) => d.slice(0, 4)).filter((y) => /^\d{4}$/.test(y)))].sort();
        const verMethodLbl = verMeta?.method === 'copy_rates_from_pos' ? 'pos' : (verMeta?.method === 'strategy_tester' ? 'Tester M2' : (verMeta?.method === 'ea' ? 'EA' : String(verMeta?.method || 'pos')));
        const verParts = [];
        if (verEmptyDates.length) verParts.push(`${verEmptyDates.length} empty`);
        if (verSameDates.length) verParts.push(`${verSameDates.length} same .hcc`);
        if (verRecDates.length) verParts.push(`${verRecDates.length} resolved`);
        if (verOtherDates.length) verParts.push(`${verOtherDates.length} checked`);
        const verBtns = [];
        if (verEmptyDates.length) verBtns.push(`<button type="button" class="cm-btn cm-btn-sm cm-btn-pri" data-cm-anom-bulk-dates="${esc(verEmptyDates.join(','))}" data-cm-anom-bulk-st="accepted" title="Mark all cold-confirmed empty dates Valid">Mark ${verEmptyDates.length} Empty Valid</button>`);
        if (verSameDates.length) verBtns.push(`<button type="button" class="cm-btn cm-btn-sm" data-cm-anom-bulk-dates="${esc(verSameDates.join(','))}" data-cm-anom-bulk-st="accepted" title="Mark all identical-.hcc sparse/DST dates Valid">Mark ${verSameDates.length} Same-.hcc Valid</button>`);
        if (verRecDates.length) verBtns.push(`<button type="button" class="cm-btn cm-btn-sm" data-cm-anom-bulk-dates="${esc(verRecDates.join(','))}" data-cm-anom-bulk-st="accepted" title="Mark all recovered dates Valid">Mark ${verRecDates.length} Resolved Valid</button>`);
        if (verAllDates.length > 1) verBtns.push(`<button type="button" class="cm-btn cm-btn-sm" data-cm-anom-bulk-dates="${esc(verAllDates.join(','))}" data-cm-anom-bulk-st="accepted" title="Accept all cold-verified open dates as Valid">Accept All ${verAllDates.length} Verified</button>`);
        if (verSameDates.length) verBtns.push(`<button type="button" class="cm-btn cm-btn-sm cm-btn-danger" data-cm-anom-bulk-dates="${esc(verSameDates.join(','))}" data-cm-anom-bulk-st="issue" title="Flag identical-.hcc sparse/DST dates as Real Issue">Flag ${verSameDates.length} Issue</button>`);
        const verBanner = (expanded && verAllDates.length > 0) ? `<div class="cm-guard-bar" style="justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;border-bottom:1px solid var(--cm-border,#e2e8f0);background:rgba(16,185,129,.06);">
            <span class="cm-pill ok" style="height:20px;font-size:10px;padding:0 8px;">${esc(`Cold Repair Verified (${verYrs.join(', ')} · ${verMethodLbl}) · ${verParts.join(' · ')}`)}</span>
            <div style="display:flex;gap:5px;flex-wrap:wrap;">${verBtns.join('')}</div>
        </div>` : '';
        const emptyMsg = effFilter === 'closures' ? 'No auto-classified holiday closures recorded.'
            : (effFilter === 'actionable' ? 'All clear — zero unexplained missing-day gaps.' : 'No entries match this filter.');
        const listCls = embeddedTab ? 'cm-anom-list' : 'cm-vps-list';
        return `<div class="cm-vps-inv" style="${hardN > 0 ? 'border-color:rgba(217,119,6,.45);' : ''}">
            <div class="cm-anom-hd">
                <div class="cm-anom-hd-l">
                    <span class="cm-hf-lbl">MT5 Integrity Anomalies</span>
                    <span class="cm-pill ${hardN > 0 ? (issueN > 0 ? 'err' : 'warn') : 'ok'}">${esc(summaryParts.join(' · '))}</span>
                    <span class="cm-hf-stat">${esc(`Ext 1D${provTxt}${chkTxt}`)}</span>
                </div>
                ${embeddedTab ? '' : `<div class="cm-anom-hd-r">
                    ${(expanded && cloN > 0) ? `<button id="tv-cm-anom-closures-toggle" type="button" class="cm-btn cm-btn-sm">${closuresOpen ? 'Hide Closures' : `Closures (${cloN})`}</button>` : ''}
                    <button id="tv-cm-anom-toggle" type="button" class="cm-btn cm-btn-sm">${expanded ? 'Hide' : `Show (${items.length + cloN})`}</button>
                </div>`}
            </div>
            ${fltBar}
            ${verBanner}
            ${expanded ? `<div id="tv-cm-anom-body" class="${listCls}">${(rows || closureRows) ? `${rows}${closureRows}` : `<div class="cm-ci-empty" style="padding:14px;text-align:center;">${esc(emptyMsg)}</div>`}</div>` : ''}
        </div>`;
    }

    const api = { computeHfTotals, renderStorageStripHtml, renderVpsInventoryHtml, renderAnomaliesHtml, renderChunkInspectorHtml, render5sWorkflowHtml, fmtUtcDate, shortSha };
    if (root) root.TVCacheChunkInspector = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
