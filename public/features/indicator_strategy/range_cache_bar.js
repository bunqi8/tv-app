/**
 * Strategy Data & Range Bar (`window.TVRangeCacheBar`)
 * ----------------------------------------------------
 * Zero `<head>` bytes; lazy-loaded after chart ready.
 * Gives real-time visibility into:
 *   1. Available cached bar feeds (broker/server picker, derived TF, gaps, TTL)
 *   2. Evaluated snapshot span + lag behind newly cached bars (`Synced` / `Catch Up`)
 *   3. Instant `View Filter` (`All · 5Y · 1Y · 6M · 3M · 1M · Custom [From → To] + Live End`)
 *      plus optional `Run Range Only` (warmup-padded compute bound without overwriting full snapshot)
 *   4. Live TV Chart loaded bar span + `START` cutoff in `BT (TV)` / `Live` / `Replay`
 */
(function (root) {
    'use strict';

    const CSS_ID = 'tv-rcb-css';
    const MOUNT_ID = 'tv-rcb-mount';
    const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

    let _cacheMemo = { ts: 0, items: [] };
    let _drawerOpen = false;
    let _customOpen = false;
    let _lastCtx = null;
    let _pollTid = null;
    let _wired = false;
    let _fillingKey = '';
    const _expandedGapKeys = new Set();

    function injectStyles() {
        if (typeof document === 'undefined' || document.getElementById(CSS_ID)) return;
        const st = document.createElement('style');
        st.id = CSS_ID;
        st.textContent = `
            .tvrcb {
                border:1px solid var(--sp-bd); border-radius:9px; background:var(--sp-card);
                padding:8px 11px; display:flex; flex-direction:column; gap:6px; font-size:11px; color:var(--sp-fg);
            }
            .tvrcb-top { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:6px 10px; }
            .tvrcb-grp { display:inline-flex; align-items:center; flex-wrap:wrap; gap:5px 7px; min-width:0; }
            .tvrcb-k { font-size:9.5px; font-weight:800; text-transform:uppercase; letter-spacing:.04em; color:var(--sp-mut); white-space:nowrap; }
            .tvrcb-val { font-size:11px; font-weight:600; font-variant-numeric:tabular-nums; color:var(--sp-fg); white-space:nowrap; }
            .tvrcb-sel {
                height:23px; padding:0 6px; border-radius:5px; border:1px solid var(--sp-bd2);
                background:var(--sp-inp); color:var(--sp-fg); font-size:10.5px; font-weight:700; cursor:pointer; max-width:210px;
            }
            .tvrcb-chip {
                display:inline-flex; align-items:center; gap:4px; height:20px; padding:0 7px; border-radius:999px;
                border:1px solid var(--sp-bd); background:var(--sp-inp); color:var(--sp-mut);
                font-size:10px; font-weight:700; font-variant-numeric:tabular-nums; white-space:nowrap;
            }
            .tvrcb-chip.ok { color:var(--sp-ok); background:var(--sp-ok-bg); border-color:rgba(5,150,105,.3); }
            .tvrcb-chip.warn { color:var(--sp-warn); background:var(--sp-warn-bg); border-color:rgba(217,119,6,.36); }
            .tvrcb-chip.acc { color:var(--sp-acc); background:var(--sp-acc-bg); border-color:rgba(37,99,235,.32); }
            .tvrcb-chip.click { cursor:pointer; }
            .tvrcb-tl {
                position:relative; height:10px; border-radius:999px; background:var(--sp-bg);
                border:1px solid var(--sp-bd2); overflow:visible; margin:1px 0;
            }
            .tvrcb-tl-cache { position:absolute; top:1px; bottom:1px; border-radius:999px; background:rgba(148,163,184,.38); }
            .tvrcb-tl-eval { position:absolute; top:1px; bottom:1px; border-radius:999px; background:rgba(37,99,235,.72); }
            .tvrcb-tl-eval.is-tv { background:rgba(5,150,105,.72); }
            .tvrcb-tl-gap { position:absolute; top:0; bottom:0; min-width:2px; background:#f59e0b; border-radius:1px; z-index:2; }
            .tvrcb-tl-view {
                position:absolute; top:-2px; bottom:-2px; border:1.5px solid var(--sp-fg); border-radius:4px;
                background:rgba(37,99,235,.08); pointer-events:none; z-index:3; box-sizing:border-box;
            }
            .tvrcb-tl-pin {
                position:absolute; top:-4px; bottom:-4px; width:2.5px; border-radius:2px; background:#059669;
                z-index:4; transform:translateX(-50%); box-shadow:0 0 0 1px var(--sp-card);
            }
            .tvrcb-tl-pin.is-replay { background:#d97706; }
            .tvrcb-leg { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:4px 10px; font-size:9.5px; color:var(--sp-mut); font-variant-numeric:tabular-nums; }
            .tvrcb-leg-dots { display:inline-flex; align-items:center; gap:9px; flex-wrap:wrap; }
            .tvrcb-dot { display:inline-block; width:8px; height:8px; border-radius:2px; margin-right:3px; vertical-align:middle; }
            .tvrcb-range-row { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:6px 10px; padding-top:4px; border-top:1px dashed var(--sp-bd); }
            .tvrcb-custom {
                display:flex; align-items:center; flex-wrap:wrap; gap:6px 8px; padding:6px 8px;
                border-radius:7px; border:1px solid var(--sp-bd); background:var(--sp-bg); font-size:10.5px;
            }
            .tvrcb-custom input[type="date"] {
                height:24px; padding:0 6px; border-radius:5px; border:1px solid var(--sp-bd2);
                background:var(--sp-inp); color:var(--sp-fg); font-size:10.5px; font-variant-numeric:tabular-nums;
            }
            .tvrcb-drawer {
                border:1px solid var(--sp-bd); border-radius:8px; background:var(--sp-bg);
                overflow-x:auto; max-height:220px; overflow-y:auto; margin-top:2px;
            }
            .tvrcb-dlbar {
                display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap;
                gap:6px 10px; padding:7px 9px; border-bottom:1px solid var(--sp-bd); background:var(--sp-card);
            }
            .tvrcb-dlstat { width:100%; display:flex; align-items:center; gap:6px; padding-top:2px; }
            .tvrcb-tbl { width:100%; border-collapse:collapse; font-size:10.5px; font-variant-numeric:tabular-nums; }
            .tvrcb-tbl th { text-align:left; font-size:9.5px; font-weight:700; color:var(--sp-mut); text-transform:uppercase; padding:5px 8px; border-bottom:1px solid var(--sp-bd); position:sticky; top:0; background:var(--sp-bg); white-space:nowrap; }
            .tvrcb-tbl td { padding:5px 8px; border-bottom:1px solid var(--sp-bd); white-space:nowrap; vertical-align:middle; }
            .tvrcb-tbl tr.is-sel { background:var(--sp-acc-bg); }
            .tvrcb-tbl tr.is-other td { opacity:.84; }
            .tvrcb-tbl tr.is-sep td { background:var(--sp-card); font-size:9.5px; font-weight:800; text-transform:uppercase; letter-spacing:.04em; color:var(--sp-mut); padding:4px 8px; }
            .tvrcb-tbl td.tvrcb-acts { text-align:right; width:1%; }
            .tvrcb-acts-in { display:inline-flex; gap:4px; align-items:center; justify-content:flex-end; }
            .tvrcb-tbl tr:last-child td { border-bottom:0; }
            .tvrcb-num { text-align:right; }
            @media (max-width:720px) {
                .tvrcb { padding:7px 8px; }
                .tvrcb-sel { max-width:155px; }
            }
        `;
        document.head.appendChild(st);
    }

    async function getCachesCached(force = false) {
        const now = Date.now();
        if (!force && now - _cacheMemo.ts < 3000 && _cacheMemo.items.length) return _cacheMemo.items;
        const hub = root.TVCacheHub;
        const bc = root.TVBarCache;
        const items = hub?.listUnifiedSeries
            ? await hub.listUnifiedSeries().catch(() => [])
            : (bc && typeof bc.listAllCaches === 'function' ? await bc.listAllCaches().catch(() => []) : []);
        _cacheMemo = { ts: now, items: Array.isArray(items) ? items : [] };
        return _cacheMemo.items;
    }

    function readTvLiveBounds(buf, sim) {
        let startMs = 0, endMs = 0, barsCnt = 0;
        try {
            const ch = root.tvWidget?.activeChart?.();
            const bars = ch?._chartWidget?.model?.()?.mainSeries?.()?.bars?.();
            const sz = Number(bars?.size?.() || 0);
            if (sz > 0) {
                const f = Number(bars.first?.()?.value?.[0] || 0);
                const l = Number(bars.last?.()?.value?.[0] || 0);
                if (f > 0 && l > 0) { startMs = f * 1000; endMs = l * 1000; barsCnt = sz; }
            }
        } catch (_) {}
        const cs = Array.isArray(buf?.chartSignals) ? buf.chartSignals : [];
        if (!(startMs > 0) && cs.length) {
            let lo = Infinity, hi = 0;
            for (const s of cs) { const t = Number(s?.time || 0); if (t > 0 && t < lo) lo = t; if (t > hi) hi = t; }
            if (hi > 0 && lo < Infinity) { startMs = lo; endMs = hi; }
        }
        if (!(startMs > 0) && sim?.dateWindow?.startMs > 0) {
            startMs = Number(sim.dateWindow.startMs);
            endMs = Number(sim.dateWindow.endMs || startMs);
        }
        return { startMs, endMs, barsCnt, sigCount: cs.length };
    }

    function getWarmupEstimate(name, opts) {
        try {
            const we = root.TVWarmupEstimator;
            const code = root.TVHeadlessPine?.findLocalScriptSource?.(name) || '';
            const defs = root.TVStrategySettings?.parseScriptInputs?.(name) || [];
            const meta = we?.estimateStrategyWarmup?.(code, opts?.inputs || null, { inputDefs: defs });
            return Math.max(200, Math.min(2000, Number(meta?.recommendedBars || meta?.minBars || 250)));
        } catch (_) { return 300; }
    }

    function resolveContext(ctx) {
        const M = root.TVRangeCacheMath;
        if (!M || !ctx?.bridge) return null;
        const { name, bridge } = ctx;
        const buf = bridge.getBuffer?.(name) || null;
        const rawAccId = String(ctx.accId || '');
        const accId = (rawAccId && rawAccId !== '__sandbox__') ? rawAccId : String(root.TVBrokerPanel?.inspectedPaperAccountId || root.PaperTrading?.getTabAccountId?.() || buf?.tempAccountId || rawAccId);
        const opts = bridge.getViewOpts?.(name) || { rangePreset: 'default', isLiveEnd: true };
        const runMode = bridge.getRunMode?.(name) || 'backtest';
        const isLiveOrRep = runMode === 'live' || runMode === 'replay';
        const srcMode = (accId?.startsWith('paper_temp_') && root.TVTempPaper?.getActiveView?.(accId)?.signalSource) || bridge.getSignalSource?.(name) || 'headless';
        const isTvOnly = isLiveOrRep || srcMode === 'tv_chart';
        const sim = accId?.startsWith('paper_temp_') ? (root.TVTempPaper?.getActiveSim?.(accId) ?? null) : (root.StrategyEngine?.resultsByStrategy?.get?.(name) || null);
        const info = (accId?.startsWith('paper_temp_') && root.TVTempPaper?.getActiveCachedInfo?.(accId)) || buf?.cachedInfo || null;
        const bm = accId ? (root.TVStrategySnapshotStore?.resolveBoundMetaSync?.(accId) || null) : null;
        const tInfo = root.TVStrategySettings?.getTargetMismatchInfo?.(name, bridge, accId) || {};
        const sym = bm?.symbol || tInfo.stratSym || buf?.targetSym || tInfo.chartSym || '';
        const res = M.normRes(bm?.res || tInfo.stratRes || buf?.targetRes || tInfo.chartRes || '5');
        const isBoundAccount = Boolean(accId?.startsWith('paper_temp_') && (bm?.broker || bm?.server));
        const prefBroker = isBoundAccount
            ? (bm?.broker || (bm?.server ? `MT5@${bm.server}` : ''))
            : ((buf?.targetBroker && M.bareSym(buf?.targetSym) === M.bareSym(sym) ? buf.targetBroker : '') || info?.broker || (tInfo.stratServer ? `MT5@${tInfo.stratServer}` : ''));
        const chartSym = tInfo.chartSym || '';
        const isChartMismatch = Boolean(chartSym && sym && M.bareSym(chartSym) !== M.bareSym(sym));
        const sess = isLiveOrRep ? (root.TVLiveSession?.getSession?.(name, accId) || null) : null;
        // Restore persisted per-account View Filter override once if still at default
        const savedPrefs = root.TVRangeCacheActions?.getPrefs?.(accId);
        if (savedPrefs?.rangePreset && !opts._rcbRangeRestored) {
            opts._rcbRangeRestored = true;
            opts.rangePreset = savedPrefs.rangePreset;
            if (savedPrefs.startDate) opts.startDate = savedPrefs.startDate;
            if (savedPrefs.endDate) opts.endDate = savedPrefs.endDate;
            opts.isLiveEnd = savedPrefs.isLiveEnd !== false;
        }
        return { M, name, bridge, accId, buf, opts, runMode, isLiveOrRep, isTvOnly, sim, info, sym, res, isBoundAccount, prefBroker, chartSym, isChartMismatch, sess };
    }

    function renderHtml(c, caches) {
        const { M, name, accId, opts, runMode, isLiveOrRep, isTvOnly, sim, info, sym, res, isBoundAccount, prefBroker, sess, buf } = c;
        const { feeds, allRows: rawAllRows } = M.matchSymbolCaches(caches, sym, res);
        const activeFeed = M.pickActiveFeed(feeds, prefBroker);
        const allRows = M.markActiveSource ? M.markActiveSource(rawAllRows, activeFeed) : rawAllRows;
        const rca = root.TVRangeCacheActions;
        const showOther = Boolean(rca?.getPrefs?.(accId)?.showOtherServers);
        const actBrkUp = String(activeFeed?.broker || prefBroker || '').toUpperCase();
        const boundRows = (isBoundAccount && actBrkUp ? allRows.filter((r) => String(r.broker || '').toUpperCase() === actBrkUp) : allRows).map((r) => {
            const fm = feeds.find((f) => f.broker === r.broker)?.rows?.find?.((x) => x.key === r.key);
            return { ...r, gaps: fm?.gaps || r.gaps || [] };
        });
        const otherRows = isBoundAccount && actBrkUp ? allRows.filter((r) => String(r.broker || '').toUpperCase() !== actBrkUp) : [];
        const derivedRows = boundRows.filter((r) => rca?.isBaseTF ? !rca.isBaseTF(r.rawRes || r.res) : !['1', 'D', '5S', '1S', '1T'].includes(String(r.rawRes || r.res || '').toUpperCase()));
        const tvBounds = readTvLiveBounds(buf, sim);
        const evalStartMs = isTvOnly ? tvBounds.startMs : Number(info?.startMs || sim?.dateWindow?.startMs || 0);
        const evalEndMs = isTvOnly ? tvBounds.endMs : Number(info?.endMs || sim?.dateWindow?.endMs || 0);
        const evalBars = isTvOnly ? tvBounds.barsCnt : Number(info?.barsCount || sim?.dateWindow?.barsCount || 0);
        const cacheStartMs = isTvOnly ? tvBounds.startMs : Number(activeFeed?.startMs || evalStartMs || 0);
        const cacheEndMs = isTvOnly ? tvBounds.endMs : Number(activeFeed?.endMs || evalEndMs || 0);
        const viewWin = M.resolveViewWindowMs(opts, cacheStartMs || evalStartMs, cacheEndMs || evalEndMs);
        const liveStartMs = (isLiveOrRep && Number(sess?.startedAtMs || 0) > 0) ? Number(sess.startedAtMs) : 0;
        const tl = M.computeTimelineModel({
            res, cacheStartMs, cacheEndMs, gaps: isTvOnly ? [] : (activeFeed?.gaps || []),
            evalStartMs, evalEndMs, viewStartMs: viewWin.startMs, viewEndMs: viewWin.endMs,
            liveStartMs, partialRange: Boolean(info?.partialRange), fromSnapshot: Boolean(info?.fromSnapshot),
        });
        const curPreset = String(opts.rangePreset || 'default').toLowerCase();
        const isCustom = curPreset === 'custom';
        const showCustom = _customOpen || isCustom;
        const defStart = opts.startDate || M.fmtIsoDate(viewWin.startMs || cacheStartMs);
        const defEnd = opts.endDate || M.fmtIsoDate(viewWin.endMs || cacheEndMs);
        const isLiveEnd = opts.isLiveEnd !== false;

        const feedSelectHtml = !isTvOnly && activeFeed
            ? (isBoundAccount
                ? `<span class="tvrcb-chip acc" title="Bound strictly to this Strategy Account's server — use Manage Cache → Other Servers to launch a separate run on another server">🔒 ${esc(activeFeed.label)} · ${esc(activeFeed.sourceNote)} · ${esc(M.fmtBarsCompact(activeFeed.estBarCount))}</span>`
                : `<select id="tvrcb-feed-sel" class="tvrcb-sel" title="Choose cached broker/server feed for this strategy">${feeds.map((f) => `<option value="${esc(f.broker)}"${f.broker === activeFeed.broker ? ' selected' : ''}>${esc(f.label)} · ${esc(f.sourceNote)} · ${esc(M.fmtBarsCompact(f.estBarCount))}</option>`).join('')}</select>`)
            : '';
        const cacheChipHtml = isTvOnly
            ? `<span class="tvrcb-val">${esc(M.fmtSpanRange(tvBounds.startMs, tvBounds.endMs))} · ${tvBounds.barsCnt.toLocaleString()}b</span><span class="tvrcb-chip ${tvBounds.barsCnt > 0 ? 'ok' : ''}">${tvBounds.sigCount.toLocaleString()} sig</span>${c.isChartMismatch ? `<span class="tvrcb-chip warn" title="Active chart shows a different symbol than this strategy account">Chart: ${esc(M.bareSym(c.chartSym))} ≠ ${esc(M.bareSym(sym))}</span>` : ''}${liveStartMs > 0 ? `<span class="tvrcb-chip ${runMode === 'replay' ? 'warn' : 'ok'}">${runMode === 'replay' ? 'Replay' : 'Live'} Start ${esc(M.fmtIsoDate(liveStartMs))}</span>` : ''}`
            : (activeFeed
                ? `<span class="tvrcb-val">${esc(M.fmtSpanRange(activeFeed.startMs, activeFeed.endMs))}</span>${activeFeed.gapCount > 0 ? `<button type="button" id="tvrcb-gap-btn" class="tvrcb-chip warn click" title="Click to fill gaps or inspect cache">${activeFeed.gapCount} gap${activeFeed.gapCount > 1 ? 's' : ''}</button>` : '<span class="tvrcb-chip ok">0 gaps</span>'}<button type="button" id="tvrcb-drawer-btn" class="tvrcb-chip acc click">${_drawerOpen ? 'Hide Cache' : `Manage Cache (${boundRows.length})`}</button>`
                : `<span class="tvrcb-chip warn">No cache for ${esc(M.bareSym(sym) || 'symbol')}</span><button type="button" id="tvrcb-drawer-btn" class="tvrcb-chip acc click">${_drawerOpen ? 'Hide' : 'Download Cache'}</button>`);
        const evalChipHtml = isTvOnly ? '' : (info?.partialRange
            ? `<span class="tvrcb-chip acc">Range Run</span>`
            : (evalBars <= 0 ? `<span class="tvrcb-chip">Not run</span>` : (info?.syncState === 'deep_warmup'
                ? `<button type="button" id="tvrcb-catchup-btn" class="tvrcb-chip warn click" data-needs-full="1" title="${esc(info?.syncNote || 'Deep history overlap mismatch — click to run Full Rerun')}">Full Rerun Needed</button>`
                : (info?.syncState === 'modified'
                    ? `<button type="button" id="tvrcb-catchup-btn" class="tvrcb-chip warn click" data-needs-full="1" title="${esc(info?.syncNote || 'Settings changed — click to run Full Rerun')}">Settings Changed · Rerun</button>`
                    : (tl.hasNewerCache
                        ? `<button type="button" id="tvrcb-catchup-btn" class="tvrcb-chip warn click" title="Newer cached bars exist after the last evaluated bar">+${esc(M.fmtLag(tl.behindMs))} newer · Catch Up</button>`
                        : `<span class="tvrcb-chip ok">Synced</span>`)))));
        const evalSummary = isTvOnly ? '' : (evalBars > 0 ? `${M.fmtSpanRange(evalStartMs, evalEndMs)} · ${evalBars.toLocaleString()}b` : 'No run yet');
        const presetBtns = ['default', '5y', '1y', '6m', '3m', '1m', 'custom'].map((rp) => {
            const lbl = rp === 'default' ? 'All' : (rp === 'custom' ? 'Custom' : rp.toUpperCase());
            return `<button type="button" class="tvsp-rbtn${curPreset === rp ? ' active' : ''}" data-rcb-rp="${rp}">${lbl}</button>`;
        }).join('');
        const tfChoices = ['1', '2', '3', '5', '10', '15', '30', '45', '60', '120', '180', '240', 'D', 'W', 'M'];
        if (res && !tfChoices.includes(res)) tfChoices.unshift(res);
        const tfHtml = tfChoices.map((t) => `<option value="${esc(t)}"${t === res ? ' selected' : ''}>${esc(root.TVStrategySettings?.fmtTf?.(t) || t)}</option>`).join('');
        const isRec = Boolean(root.TVChunkRecorder?.isRecording?.());
        const actionHtml = isLiveOrRep
            ? `<button type="button" id="tvrcb-refresh-btn" class="tvsp-rbtn" title="Refresh live TV bounds">↻ Live</button>`
            : (isTvOnly
                ? `<button type="button" id="tvss-load-older" class="tvsp-rbtn accent">« Load Older</button><button type="button" id="tvss-grab-tv" class="tvsp-rbtn" title="Re-scan plotted study signals on currently loaded chart bars">⟳ Re-scan TV</button>${isRec ? '<button type="button" id="tvss-rec-stop" class="tvsp-rbtn bad">Stop Rec</button>' : '<button type="button" id="tvss-rec-tv" class="tvsp-rbtn">Rec Chunks</button>'}`
                : `<button type="button" id="tvrcb-refresh-btn" class="tvsp-rbtn" title="Refresh cache metadata (5ms, no rerun)">↻</button><button type="button" id="tvrcb-run-all" class="tvsp-rbtn accent" title="Full recompute from bar 0 using cached bars (use after script/policy changes or gap fills)">↻ Full Rerun</button>`);
        const drawerToolbarHtml = rca?.renderToolbarHtml ? rca.renderToolbarHtml({ accId, sym, res, brokerLabel: activeFeed?.label || M.brokerShortLabel(prefBroker), activeBroker: activeFeed?.broker || prefBroker, otherRowCount: otherRows.length, derivedRows, showOther, M }) : '';
        const rowHtml = (r, isOther = false) => {
            const isDerived = rca?.isBaseTF ? !rca.isBaseTF(r.rawRes || r.res) : !['1', 'D', '5S', '1S', '1T'].includes(String(r.rawRes || r.res || '').toUpperCase());
            const isExp = !isOther && _expandedGapKeys.has(r.key) && r.gapCount > 0;
            const healthHtml = r.gapCount > 0
                ? `<button type="button" class="tvrcb-chip warn click" data-rcb-gap-exp="${esc(r.key)}" title="Click to inspect exact missing timestamps">${r.gapCount} gap${r.gapCount > 1 ? 's' : ''} ${isExp ? '▾' : '▸'}</button>`
                : '<span style="color:var(--sp-ok);font-weight:700;">Full</span>';
            const subGap = (isExp && rca?.renderGapDetailRowHtml) ? rca.renderGapDetailRowHtml(r, _fillingKey) : '';
            const totBars = Number(r.totalBars ?? (r.barCount + Number(r.deltaBars || 0)));
            const totBytes = Number(r.totalBytes ?? (r.compressedBytes + Number(r.deltaBytes || 0)));
            const dBars = Number(r.deltaBars || 0);
            const barsTip = dBars > 0 && !r.hasV3 ? ` title="Includes ${dBars.toLocaleString()} recent live bars awaiting merge"` : '';
            const bytesTip = Number(r.deltaBytes || 0) > 0 && !r.hasV3 ? ` title="Base ${esc(M.fmtBytes(r.compressedBytes))} + ${esc(M.fmtBytes(r.deltaBytes))} recent patch"` : '';
            const optChip = r.hasV3 ? ` <span class="tvrcb-chip ok" style="height:16px;padding:0 5px;" title="Stored as fast partitioned files">${r.v3PartCount > 1 ? `${r.v3PartCount} ${r.policy === 'yearly' ? 'yrs' : 'files'}` : 'Fast'}</span>` : '';
            const brkLbl = r.friendlyBroker || M.brokerShortLabel(r.broker);
            const tfDisp = r.res === '5S' ? '5s' : (r.res === '1S' ? '1s' : (String(r.res).endsWith('T') ? 'Ticks' : (r.res === 'D' ? '1D' : `${r.res}m`)));
            const ttlClean = r.ttlInfo?.pinnedByPaper || /\(Paper:/i.test(r.ttlLabel || '') ? String(r.ttlLabel || '').replace(/\s*\(Paper:[\s\S]*$/i, ' (Pinned)').trim() : String(r.ttlLabel || '').trim();
            return `<tr class="${r.isActiveSource ? 'is-sel' : ''}${isOther ? ' is-other' : ''}"><td><b>${esc(brkLbl)}</b> <span style="color:var(--sp-mut);">${esc(r.symbol)}</span></td><td>${esc(tfDisp)}${r.isActiveSource ? ' <span class="tvrcb-chip acc" style="height:16px;padding:0 5px;">used</span>' : ''}${optChip}${isDerived ? ' <span class="tvrcb-chip warn" style="height:16px;padding:0 5px;" title="Unused legacy timeframe — built automatically from 1m / 1D">unused</span>' : ''}</td><td>${esc(M.fmtSpanRange(r.startMs, r.endMs))}</td><td class="tvrcb-num"${barsTip}>${totBars.toLocaleString()}</td><td class="tvrcb-num"${bytesTip}>${esc(M.fmtBytes(totBytes))}</td><td>${healthHtml}${ttlClean ? ` · <span style="color:var(--sp-mut);" title="${esc(r.ttlLabel || '')}">${esc(ttlClean)}</span>` : ''}</td><td class="tvrcb-acts"><span class="tvrcb-acts-in">${rca?.renderRowActionsHtml ? rca.renderRowActionsHtml(r, activeFeed, _fillingKey, isOther) : ''}</span></td></tr>${subGap}`;
        };
        const sepHtml = (showOther && otherRows.length) ? `<tr class="is-sep"><td colspan="7">Other Cached Servers (Read-Only Here — Start New Run to Test)</td></tr>${otherRows.map((r) => rowHtml(r, true)).join('')}` : '';
        const drawerHtml = (!isTvOnly && _drawerOpen)
            ? `<div class="tvrcb-drawer">${drawerToolbarHtml}<table class="tvrcb-tbl"><thead><tr><th>Feed / Broker</th><th>TF</th><th>Cached Span</th><th class="tvrcb-num">Bars</th><th class="tvrcb-num">Size</th><th>Health / TTL</th><th style="text-align:right;">Actions</th></tr></thead><tbody>${boundRows.length ? boundRows.map((r) => rowHtml(r, false)).join('') : '<tr><td colspan="7" style="color:var(--sp-mut);padding:8px;">No cached series for this bound server yet — click ↓ Download above.</td></tr>'}${sepHtml}</tbody></table></div>`
            : '';
        const customHtml = showCustom
            ? `<div class="tvrcb-custom"><label>From <input id="tvrcb-from" type="date" value="${esc(defStart)}" /></label><label>To <input id="tvrcb-to" type="date" value="${esc(defEnd)}"${isLiveEnd ? ' disabled' : ''} /></label><label class="tvsp-chk"><input id="tvrcb-live-end" type="checkbox"${isLiveEnd ? ' checked' : ''} /><span>Live End</span></label><button type="button" id="tvrcb-apply-filter" class="tvsp-rbtn accent" title="Instant 0ms slice over already-computed signals">Apply Filter (0ms)</button>${!isTvOnly ? '<button type="button" id="tvrcb-run-range" class="tvsp-rbtn ok" title="Compute only this date range with automatic warmup padding (preserves full snapshot)">Run Range Only</button>' : ''}</div>`
            : '';
        return `<div class="tvrcb">
            <div class="tvrcb-top">
                <div class="tvrcb-grp"><span class="tvrcb-k">${isTvOnly ? 'TV Chart' : 'Cache'}</span>${feedSelectHtml}${cacheChipHtml}</div>
                ${!isTvOnly ? `<div class="tvrcb-grp"><span class="tvrcb-k">Evaluated</span><span class="tvrcb-val">${esc(evalSummary)}</span>${evalChipHtml}</div>` : ''}
            </div>
            <div class="tvrcb-tl" title="${esc(`Cache: ${M.fmtSpanRange(cacheStartMs, cacheEndMs)} · Eval: ${M.fmtSpanRange(evalStartMs, evalEndMs)} · View: ${M.fmtSpanRange(viewWin.startMs, viewWin.endMs)}`)}">
                ${tl.cache.widthPct > 0 ? `<div class="tvrcb-tl-cache" style="left:${tl.cache.leftPct}%;width:${tl.cache.widthPct}%;"></div>` : ''}
                ${tl.evaluated.widthPct > 0 ? `<div class="tvrcb-tl-eval${isTvOnly ? ' is-tv' : ''}" style="left:${tl.evaluated.leftPct}%;width:${tl.evaluated.widthPct}%;"></div>` : ''}
                ${tl.gapSegments.map((g) => `<div class="tvrcb-tl-gap" style="left:${g.leftPct}%;width:${g.widthPct}%;cursor:pointer;" title="${esc(`Gap: ${M.fmtSpanRange(g.fromMs, g.toMs)} — click to inspect & heal`)}" data-rcb-tl-gap="1"></div>`).join('')}
                ${tl.view.widthPct > 0 && curPreset !== 'default' ? `<div class="tvrcb-tl-view" style="left:${tl.view.leftPct}%;width:${tl.view.widthPct}%;"></div>` : ''}
                ${tl.startPinPct >= 0 ? `<div class="tvrcb-tl-pin${runMode === 'replay' ? ' is-replay' : ''}" style="left:${tl.startPinPct}%;" title="${esc(`Start: ${M.fmtIsoDate(liveStartMs)}`)}"></div>` : ''}
            </div>
            <div class="tvrcb-leg">
                <span class="tvrcb-leg-dots">
                    <span><i class="tvrcb-dot" style="background:rgba(148,163,184,.5);"></i>${isTvOnly ? 'Loaded TV' : 'Cached'}</span>
                    <span><i class="tvrcb-dot" style="background:${isTvOnly ? '#059669' : '#2563eb'};"></i>${isTvOnly ? 'Active Signals' : 'Evaluated'}</span>
                    ${tl.gapSegments.length ? '<span><i class="tvrcb-dot" style="background:#f59e0b;"></i>Gaps</span>' : ''}
                    ${curPreset !== 'default' ? '<span><i class="tvrcb-dot" style="border:1.5px solid var(--sp-fg);background:transparent;"></i>View Filter</span>' : ''}
                </span>
                <span>View: <b>${esc(M.fmtSpanRange(viewWin.startMs, viewWin.endMs))}</b>${isLiveEnd ? ' (Live End)' : ''}</span>
            </div>
            <div class="tvrcb-range-row">
                <div class="tvrcb-grp"><span class="tvrcb-k" title="Instant 0ms filter over simulated signals — does not re-run bars">View Filter</span>${presetBtns}</div>
                <div class="tvrcb-grp"><label class="tvsp-tf-lbl" style="margin-left:0;">TF <select id="tvrcb-tf-sel">${tfHtml}</select></label>${actionHtml}</div>
            </div>
            ${customHtml}
            ${drawerHtml}
        </div>`;
    }

    function wire(el, c, caches) {
        const { M, name, bridge, accId, opts, sym, res, buf, isTvOnly, prefBroker } = c;
        const rerun = (force = true) => renderInto(el, _lastCtx, force);
        const boundRunOpts = { accountId: accId, ...(sym ? { symbol: sym } : {}), ...(res ? { res, resolution: res } : {}), ...(prefBroker ? { broker: prefBroker } : {}) };
        const actFeedNow = M.pickActiveFeed(M.matchSymbolCaches(caches, sym, res).feeds, prefBroker);
        const activeBrk = actFeedNow?.broker || prefBroker || '';
        el.querySelector('#tvrcb-drawer-btn')?.addEventListener('click', (e) => { e.stopPropagation(); _drawerOpen = !_drawerOpen; renderInto(el, _lastCtx, true); });
        el.querySelector('#tvrcb-open-cm')?.addEventListener('click', (e) => { e.stopPropagation(); root.TVCacheManagerUI?.open?.(); });
        const effGapKey = actFeedNow?.effective?.key || actFeedNow?.rows?.find?.((x) => x.isSelectedSource)?.key || '';
        el.querySelector('#tvrcb-gap-btn')?.addEventListener('click', (e) => {
            e.stopPropagation(); _drawerOpen = true;
            if (effGapKey) _expandedGapKeys.add(effGapKey);
            renderInto(el, _lastCtx, true);
        });
        el.querySelectorAll('[data-rcb-tl-gap]').forEach((gEl) => {
            gEl.onclick = (e) => {
                e.stopPropagation(); _drawerOpen = true;
                if (effGapKey) _expandedGapKeys.add(effGapKey);
                renderInto(el, _lastCtx, true);
            };
        });
        el.querySelectorAll('[data-rcb-gap-exp]').forEach((b) => {
            b.onclick = (e) => {
                e.stopPropagation();
                const k = b.getAttribute('data-rcb-gap-exp') || '';
                if (_expandedGapKeys.has(k)) _expandedGapKeys.delete(k); else _expandedGapKeys.add(k);
                renderInto(el, _lastCtx, false);
            };
        });
        el.querySelector('#tvrcb-refresh-btn')?.addEventListener('click', (e) => { e.stopPropagation(); renderInto(el, _lastCtx, true); });
        el.querySelector('#tvrcb-feed-sel')?.addEventListener('change', (e) => {
            e.stopPropagation();
            const brk = String(e.target.value || '').trim();
            if (!brk || !buf) return;
            buf.targetSym = sym; buf.targetRes = res; buf.targetBroker = brk; buf.cachedRunKey = '';
            bridge.runAllCachedForStrategy?.(name, { ...boundRunOpts, force: true, broker: brk, bypassCache: false }).then(() => rerun(true));
        });
        el.querySelectorAll('[data-rcb-use-brk]').forEach((b) => {
            b.onclick = (e) => {
                e.stopPropagation();
                const brk = b.getAttribute('data-rcb-use-brk') || '';
                if (!brk || !buf) return;
                buf.targetSym = sym; buf.targetRes = res; buf.targetBroker = brk; buf.cachedRunKey = '';
                bridge.runAllCachedForStrategy?.(name, { ...boundRunOpts, force: true, broker: brk }).then(() => rerun(true));
            };
        });
        el.querySelectorAll('[data-rcb-fill]').forEach((b) => {
            b.onclick = async (e) => {
                e.stopPropagation();
                const key = b.getAttribute('data-rcb-fill') || '';
                const brk = b.getAttribute('data-rcb-brk') || '';
                const sy = b.getAttribute('data-rcb-sym') || '';
                const tf = b.getAttribute('data-rcb-tf') || '';
                const fillFn = root.TVGapAutoHeal?.healSeriesGaps || root.TVCacheManagerUI?.fillSeriesGaps || root.TVPaperHistoryPrefetch?.fillSeriesGaps;
                if (!fillFn) { root.TVCacheManagerUI?.open?.(); return; }
                _fillingKey = key; root.TVRangeCacheActions?.setStatus?.(`Healing gaps on ${sy} ${tf} (${brk})…`, 'acc'); renderInto(el, _lastCtx, false);
                try {
                    const out = await fillFn(brk, sy, tf, { manual: true });
                    const errMsg = out?.error || (Array.isArray(out?.errors) && out.errors[0]) || '';
                    const rem = Number(out?.remainingGaps ?? 0);
                    root.TVRangeCacheActions?.setStatus?.(errMsg ? errMsg : (rem === 0 ? `All gaps healed on ${sy} ${tf}` : `${rem} gap(s) remaining on ${sy} ${tf}`), errMsg || rem > 0 ? 'warn' : 'ok');
                    root.FyersAPI?.showToast?.(errMsg ? errMsg : (rem === 0 ? `All gaps healed on ${sy} ${tf}` : `${rem} gap(s) remaining on ${sy} ${tf}`), errMsg || rem > 0 ? 'warning' : 'success', 2800);
                } catch (err) {
                    root.TVRangeCacheActions?.setStatus?.(`Gap fill error: ${err?.message || err}`, 'warn');
                    root.FyersAPI?.showToast?.(`Gap fill error: ${err?.message || err}`, 'warning', 3000);
                } finally { _fillingKey = ''; _cacheMemo.ts = 0; rerun(true); }
            };
        });
        const actBrkUpW = String(activeBrk || '').toUpperCase();
        const boundForAct = M.matchSymbolCaches(caches, sym, res).allRows.filter((r) => !actBrkUpW || String(r.broker || '').toUpperCase() === actBrkUpW);
        const derivedForAct = boundForAct.filter((r) => root.TVRangeCacheActions?.isBaseTF ? !root.TVRangeCacheActions.isBaseTF(r.rawRes || r.res) : !['1', 'D', '5S', '1S', '1T'].includes(String(r.rawRes || r.res || '').toUpperCase()));
        root.TVRangeCacheActions?.wireDrawerActions?.(el, { accId, stratName: name, bridge, sym, broker: activeBrk, res, derivedRows: derivedForAct, onRefresh: (f) => rerun(Boolean(f)), onSetBusyKey: (k) => { _fillingKey = k; } });
        if (!isTvOnly && root.TVGapAutoHeal?.scheduleAutoHeal && boundForAct.some((r) => r.gapCount > 0)) {
            root.TVGapAutoHeal.scheduleAutoHeal(boundForAct, {
                onStatus: (msg, tone) => { root.TVRangeCacheActions?.setStatus?.(msg, tone || ''); renderInto(el, _lastCtx, false); },
                onHealed: () => { _cacheMemo.ts = 0; rerun(true); },
            });
        }
        el.querySelector('#tvrcb-catchup-btn')?.addEventListener('click', (e) => {
            e.stopPropagation();
            const needsFull = e.currentTarget?.getAttribute('data-needs-full') === '1';
            root.FyersAPI?.showToast?.(needsFull ? 'Running Full Rerun from bar 0…' : 'Catching up new bars…', 'info', 2200);
            const p = needsFull
                ? bridge.runAllCachedForStrategy?.(name, { ...boundRunOpts, broker: activeBrk, force: true, forceFull: true, bypassCache: true })
                : bridge.runAllCachedForStrategy?.(name, { ...boundRunOpts, broker: activeBrk, force: true });
            Promise.resolve(p).then((resInfo) => {
                if (resInfo?.error) root.FyersAPI?.showToast?.(resInfo.error, 'warning', 3200);
                else if (resInfo?.syncNote && (resInfo.syncState === 'deep_warmup' || resInfo.syncState === 'modified' || resInfo.syncState === 'offline')) root.FyersAPI?.showToast?.(resInfo.syncNote, 'warning', 3800);
                else if (resInfo?.syncNote) root.FyersAPI?.showToast?.(resInfo.syncNote, 'success', 2600);
                rerun(true);
            });
        });
        el.querySelector('#tvrcb-run-all')?.addEventListener('click', (e) => {
            e.stopPropagation();
            root.FyersAPI?.showToast?.('Starting Full Rerun from bar 0…', 'info', 2200);
            Promise.resolve(bridge.runAllCachedForStrategy?.(name, { ...boundRunOpts, broker: activeBrk, force: true, forceFull: true, bypassCache: true })).then((resInfo) => {
                if (resInfo?.error) root.FyersAPI?.showToast?.(resInfo.error, 'warning', 3200);
                else root.FyersAPI?.showToast?.('Full Rerun complete', 'success', 2400);
                rerun(true);
            });
        });
        el.querySelector('#tvrcb-tf-sel')?.addEventListener('change', async (e) => {
            e.stopPropagation();
            const nextTf = M.normRes(e.target.value);
            if (!nextTf || nextTf === res) return;
            await root.TVStrategySettings?.applyTargetChange?.(name, bridge, { res: nextTf }, { accountId: accId, switchChart: true });
            rerun();
        });
        el.querySelectorAll('[data-rcb-rp]').forEach((b) => {
            b.onclick = (e) => {
                e.stopPropagation();
                const rp = b.getAttribute('data-rcb-rp') || 'default';
                if (rp === 'custom') { _customOpen = !_customOpen; renderInto(el, _lastCtx, false); return; }
                _customOpen = false;
                opts.rangePreset = rp; opts.isLiveEnd = true;
                root.TVRangeCacheActions?.savePrefs?.(accId, { rangePreset: rp, isLiveEnd: true }, false);
                root.TVStratTabSession?.patchTabStrategy?.({ strategyName: name, rangePreset: rp });
                bridge.recalculate?.(name);
                renderInto(el, _lastCtx, false);
            };
        });
        const liveChk = el.querySelector('#tvrcb-live-end');
        liveChk?.addEventListener('change', (e) => { const toEl = el.querySelector('#tvrcb-to'); if (toEl) toEl.disabled = Boolean(e.target.checked); });
        el.querySelector('#tvrcb-apply-filter')?.addEventListener('click', (e) => {
            e.stopPropagation();
            opts.rangePreset = 'custom';
            opts.startDate = el.querySelector('#tvrcb-from')?.value || '';
            opts.endDate = el.querySelector('#tvrcb-to')?.value || '';
            opts.isLiveEnd = Boolean(liveChk?.checked);
            root.TVRangeCacheActions?.savePrefs?.(accId, { rangePreset: 'custom', startDate: opts.startDate, endDate: opts.endDate, isLiveEnd: opts.isLiveEnd }, false);
            root.TVStratTabSession?.patchTabStrategy?.({ strategyName: name, rangePreset: 'custom' });
            bridge.recalculate?.(name);
            renderInto(el, _lastCtx, false);
        });
        el.querySelector('#tvrcb-run-range')?.addEventListener('click', (e) => {
            e.stopPropagation();
            const fStr = el.querySelector('#tvrcb-from')?.value || '';
            const tStr = el.querySelector('#tvrcb-to')?.value || '';
            const useLive = Boolean(liveChk?.checked);
            const fMs = fStr ? Date.parse(`${fStr}T00:00:00.000Z`) : 0;
            const tMs = useLive ? 0 : (tStr ? Date.parse(`${tStr}T23:59:59.999Z`) : 0);
            if (!(fMs > 0)) { root.FyersAPI?.showToast?.('Pick a valid From date first', 'warning', 2200); return; }
            const warmSec = M.computeWarmupStartSec(fMs, res, getWarmupEstimate(name, opts));
            const endSec = tMs > fMs ? Math.ceil(tMs / 1000) : undefined;
            opts.rangePreset = 'custom'; opts.startDate = fStr; opts.endDate = tStr; opts.isLiveEnd = useLive;
            root.FyersAPI?.showToast?.(`Running ${fStr} → ${useLive ? 'Latest' : tStr} (with warmup)…`, 'info', 2600);
            bridge.runAllCachedForStrategy?.(name, { ...boundRunOpts, broker: activeBrk, force: true, bypassCache: true, partialRange: true, startSec: warmSec, endSec }).then(() => {
                bridge.recalculate?.(name);
                rerun(true);
            });
        });
        if (isTvOnly) {
            el.querySelector('#tvss-load-older')?.addEventListener('click', (e) => { e.stopPropagation(); root.TVTradeMarkNav?.loadOlderOnChart?.(name, e.currentTarget).then(rerun); });
            el.querySelector('#tvss-grab-tv')?.addEventListener('click', (e) => { e.stopPropagation(); try { root.tvWidget?.activeChart?.()?.resetData?.(); } catch (_) {} });
            el.querySelector('#tvss-rec-stop')?.addEventListener('click', (e) => { e.stopPropagation(); root.TVChunkRecorder?.cancel?.(); });
            el.querySelector('#tvss-rec-tv')?.addEventListener('click', (e) => {
                e.stopPropagation();
                const cr = root.TVChunkRecorder;
                if (!cr?.runRecording) return;
                cr.runRecording({ accountId: accId, strategyName: name, symbol: sym, res, server: c.prefBroker || 'default', inputs: opts.inputs || null, onProgress: () => renderInto(el, _lastCtx, false), onDone: rerun }).then(rerun);
            });
        }
        void caches;
    }

    async function renderInto(mountEl, ctx, forceCache = false) {
        const el = mountEl || (typeof document !== 'undefined' ? document.getElementById(MOUNT_ID) : null);
        if (!el || !ctx) return false;
        _lastCtx = ctx;
        injectStyles();
        const resolved = resolveContext(ctx);
        if (!resolved) return false;
        const caches = resolved.isTvOnly ? [] : await getCachesCached(forceCache);
        if (!el.isConnected) return false;
        el.innerHTML = renderHtml(resolved, caches);
        wire(el, resolved, caches);
        ensureWired();
        return true;
    }

    function ensureWired() {
        if (_wired || typeof document === 'undefined') return;
        _wired = true;
        const refresh = (force = false) => {
            const el = document.getElementById(MOUNT_ID);
            if (!el || !el.isConnected || !_lastCtx || document.hidden) return;
            renderInto(el, _lastCtx, force);
        };
        root.addEventListener('tv_strategy_chart_ctx_changed', () => refresh(false));
        root.addEventListener('strategy_performance_updated', () => refresh(false));
        root.addEventListener('tv_live_session_changed', () => refresh(false));
        root.addEventListener('tv_snapshot_meta_updated', () => refresh(true));
        root.addEventListener('tv_bar_cache_updated', () => { _cacheMemo.ts = 0; refresh(true); });
        _pollTid = setInterval(() => {
            const el = document.getElementById(MOUNT_ID);
            if (!el || !el.isConnected || !_lastCtx || document.hidden) return;
            const rm = _lastCtx.bridge?.getRunMode?.(_lastCtx.name) || 'backtest';
            const src = _lastCtx.bridge?.getSignalSource?.(_lastCtx.name) || 'headless';
            if (rm !== 'backtest' || src === 'tv_chart') refresh(false);
        }, 4000);
        void _pollTid;
    }

    const api = { MOUNT_ID, injectStyles, renderInto, invalidateCache: () => { _cacheMemo.ts = 0; } };
    if (root) root.TVRangeCacheBar = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
