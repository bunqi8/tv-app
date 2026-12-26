/**
 * Saved Data & Gap Manager UI (`features/cache_manager/ui.js`)
 * ---------------------------------------------------------------------------
 * Clean, calm Master-Detail manager over unified v2/v3 bar storage:
 *   - Compact summary bar + Auto-Heal toggle + overflow menu (`⋯`)
 *   - Left pane: Spacious ticker list with clean filters & search
 *   - Right pane: Selected ticker Inspector (`Overview` | `Partitions` | `Activity`)
 */
(function (global) {
    'use strict';

    const STATE = { selectedKey: '', subtab: 'overview', search: '', filters: null, leftOpen: null, drawerRight: '', lastDrawer: '', lastPop: false, probe: null, probeAbort: null, anomFilter: '', cloudMenuOpen: false, partView: '', partFilter: 'all', partSort: 'newest', partSelected: new Set(), vpsInvSort: 'grouped', vpsInvQuery: '', manFetchedKeys: new Set(), hfManMap: new Map(), hfProbed: new Set(), vpsStatsMap: new Map(), vpsProbed: new Map(), vpsLoadingKey: '', vpsInvFilter: 'all', inspectedPartId: '', autoPurgedNon3: false, skipHf: false, hfStatus: null, hfFetchedAt: 0, hfDryRun: null, busyMsg: '', busyProg: null, busyAbort: null, lastResult: null, diffReview: null, confirmAll: 0, confirmDelKey: '', confirmDelTimer: null, confirmPartId: '', menuOpen: false, snapsOpen: false };
    const clearDiffReview = () => {
        if (STATE.diffReview?.results) for (const r of STATE.diffReview.results) { r.stagedNewBytes = null; r.stagedOldBytes = null; }
        STATE.diffReview = null;
    };
    const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const canonRes = (res) => { const raw = String(res || '1').trim(); if (raw === '1m' || /^M1$/i.test(raw)) return '1'; if (/^5\s*s$/i.test(raw)) return '5S'; const s = raw.toUpperCase(); return s === '1D' ? 'D' : s; };

    function resToBaseTF(res) {
        const r = canonRes(res);
        return (r === '5S' || r.endsWith('S')) ? '5S' : ((r === 'D' || r.endsWith('D') || r.endsWith('W') || r.endsWith('M')) ? 'D' : (/^\d+$/.test(r) ? '1' : r));
    }
    const isBaseTF = (res) => { const r = canonRes(res); return r === '1' || r === 'D' || r === '5S'; };
    function fmtRes(res) {
        const r = canonRes(res);
        if (r === 'D') return '1D'; if (r === '5S') return '5s'; if (r === '1S') return '1s';
        if (r.endsWith('T')) return 'Ticks'; if (r.endsWith('W') || r.endsWith('M')) return r;
        const m = Number(r);
        return (Number.isFinite(m) && m > 0) ? (m >= 60 && m % 60 === 0 ? `${m / 60}h` : `${m}m`) : r;
    }
    function fmtTfName(res) {
        const r = canonRes(res);
        if (r === '1') return '1m Intraday'; if (r === 'D') return 'Daily'; if (r === '5S') return '5s Seconds'; if (r === '1S') return '1s Seconds';
        return r.endsWith('T') ? 'Tick Data' : `${fmtRes(res)} (Legacy)`;
    }
    function fmtIst(sec, withTime = false) {
        if (!sec || !Number.isFinite(Number(sec))) return '—';
        try {
            const opts = withTime ? { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false } : { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: '2-digit' };
            return new Date(Number(sec) * 1000).toLocaleString('en-IN', opts);
        } catch (_) { return new Date(Number(sec) * 1000).toISOString().slice(0, withTime ? 16 : 10); }
    }
    function fmtDur(sec) {
        const s = Math.max(0, Math.round(Number(sec || 0)));
        return s >= 86400 * 365 ? `${(s / (86400 * 365)).toFixed(1)}y` : (s >= 86400 ? `${Math.round(s / 86400)}d` : (s >= 3600 ? `${Math.round(s / 3600)}h` : `${Math.max(1, Math.round(s / 60))}m`));
    }
    function fmtBarsCompact(n) {
        const v = Number(n || 0);
        return v >= 1000000 ? `${(v / 1000000).toFixed(v >= 10000000 ? 1 : 2).replace(/\.?0+$/, '')}M` : (v >= 1000 ? `${(v / 1000).toFixed(v >= 100000 ? 0 : 1).replace(/\.0$/, '')}K` : String(Math.round(v)));
    }
    const fmtBytes = (b) => { const n = Number(b || 0); return n >= 1048576 ? `${(n / 1048576).toFixed(n >= 104857600 ? 0 : 1)} MB` : (n >= 1024 ? `${(n / 1024).toFixed(0)} KB` : `${n} B`); };

    function getCurrentChartTarget() {
        try {
            const ch = global.tvWidget && typeof global.tvWidget.activeChart === 'function' ? global.tvWidget.activeChart() : null;
            if (!ch) return { fullSymbol: '', bareSymbol: '', broker: '', chartRes: '', baseRes: '' };
            const ext = typeof ch.symbolExt === 'function' ? ch.symbolExt() : null;
            const rawSym = String((ext && (ext.full_name || ext.symbol || ext.ticker)) || (typeof ch.symbol === 'function' ? ch.symbol() : '') || '').toUpperCase().trim();
            const exch = String((ext && ext.exchange) || (rawSym.includes(':') ? rawSym.split(':')[0] : '')).toUpperCase().trim();
            const bareSymbol = rawSym.includes(':') ? rawSym.split(':').pop() : rawSym;
            const fullSymbol = exch && !rawSym.includes(':') ? `${exch}:${bareSymbol}` : rawSym;
            const broker = /^(NSE|BSE|MCX)$/.test(exch) ? 'FYERS' : (exch.includes('MT5') ? 'MT5' : '');
            const chartRes = canonRes(typeof ch.resolution === 'function' ? ch.resolution() : '');
            return { fullSymbol, bareSymbol, broker, chartRes, baseRes: chartRes ? resToBaseTF(chartRes) : '' };
        } catch (_) { return { fullSymbol: '', bareSymbol: '', broker: '', chartRes: '', baseRes: '' }; }
    }

    function matchSeriesForChart(items, target) {
        if (!Array.isArray(items) || !items.length || (!target?.fullSymbol && !target?.bareSymbol)) return null;
        const cands = items.filter((it) => {
            const s = String(it?.symbol || '').toUpperCase().trim();
            return (target.fullSymbol && s === target.fullSymbol) || (target.bareSymbol && (s === target.bareSymbol || s.endsWith(`:${target.bareSymbol}`)));
        });
        if (!cands.length) return null;
        return cands.find((c) => target.baseRes && canonRes(c.res) === target.baseRes)
            || cands.find((c) => target.chartRes && canonRes(c.res) === target.chartRes)
            || cands.find((c) => isBaseTF(c.res))
            || cands[0];
    }

    function findMt5AccId(broker) {
        const list = Array.isArray(global.MT5API?.accounts) ? global.MT5API.accounts : [];
        const raw = String(broker || '').toUpperCase().trim();
        if (!raw.startsWith('MT5')) return null;
        if (global.TVRangeCacheMath?.findMt5AccountIdForBroker) return global.TVRangeCacheMath.findMt5AccountIdForBroker(list, raw);
        const want = raw.startsWith('MT5@') ? raw.slice(4).replace(/[^A-Z0-9]+/g, '') : '';
        if (!want) return list[0]?.id || null;
        const hits = list.filter((a) => a?.id && String(a.server || a.broker || '').toUpperCase().replace(/[^A-Z0-9]+/g, '') === want);
        return (hits.find((a) => a.connected !== false) || hits[0])?.id || null;
    }

    async function ensureSyncDeps() {
        const loads = [];
        if (typeof global.TVLazyLoadFeature === 'function') {
            if (!global.TVHfArchiveClient) loads.push(global.TVLazyLoadFeature('features/tv_bar_cache/hf_archive_client.js?v=20261225hfa5', { immediate: true }).catch(() => {}));
            if (!global.TVPartitionSync) loads.push(global.TVLazyLoadFeature('features/tv_bar_cache/partition_sync.js?v=20261225psy12', { immediate: true }).catch(() => {}));
            if (!global.TVPartitionStore?.evictPartition) loads.push(global.TVLazyLoadFeature('features/tv_bar_cache/partition_store.js?v=20261225ps11', { immediate: true }).catch(() => {}));
            if (!global.TVCacheInceptionAudit) loads.push(global.TVLazyLoadFeature('features/cache_manager/inception_audit.js?v=20261226cia2', { immediate: true }).catch(() => {}));
            if (!global.TVCacheLayoutShell) loads.push(global.TVLazyLoadFeature('features/cache_manager/layout_shell.js?v=20261227cls8', { immediate: true }).catch(() => {}));
            if (!global.TVCachePartitionsView) loads.push(global.TVLazyLoadFeature('features/cache_manager/partitions_view.js?v=20261226cpv4', { immediate: true }).catch(() => {}));
            if (!global.TVCacheVpsDrawer) loads.push(global.TVLazyLoadFeature('features/cache_manager/vps_drawer.js?v=20261226cvd2', { immediate: true }).catch(() => {}));
            if (!global.TVCacheVisualPlot) loads.push(global.TVLazyLoadFeature('features/cache_manager/visual_plot.js?v=20261226vp2', { immediate: true }).catch(() => {}));
            if (!global.TVCacheRepairQueueUI) loads.push(global.TVLazyLoadFeature('features/cache_manager/repair_queue_ui.js?v=20261227rq16', { immediate: true }).catch(() => {})); if (!global.TVCacheHfMergeReview) loads.push(global.TVLazyLoadFeature('features/cache_manager/hf_merge_review.js?v=20261227hmr2', { immediate: true }).catch(() => {}));
            if (!global.TVCacheGapPlot) loads.push(global.TVLazyLoadFeature('features/cache_manager/gap_plot.js?v=20261226cgp9', { immediate: true }).catch(() => {}));
            if (!global.TVCacheChunkInspector) loads.push(global.TVLazyLoadFeature('features/cache_manager/chunk_inspector.js?v=20261227cci17', { immediate: true }).catch(() => {}));
            if (!global.TVCacheSyncActions) loads.push(global.TVLazyLoadFeature('features/cache_manager/sync_actions.js?v=20261226sa2', { immediate: true }).catch(() => {})); if (!global.TVCacheFreshRebuild) loads.push(global.TVLazyLoadFeature('features/cache_manager/fresh_rebuild.js?v=20261227frb18', { immediate: true }).catch(() => {}));
            if (!global.TVCacheHfControls) loads.push(global.TVLazyLoadFeature('features/cache_manager/hf_controls.js?v=20261226hfc16', { immediate: true }).catch(() => {}));
            if (!global.TVPartitionDiff) loads.push(global.TVLazyLoadFeature('features/tv_bar_cache/partition_diff.js?v=20261225pdiff2', { immediate: true }).catch(() => {}));
            if (!global.TVCacheCatalogFilters) loads.push(global.TVLazyLoadFeature('features/cache_manager/catalog_filters.js?v=20261225ccf1', { immediate: true }).catch(() => {}));
            if (!global.TVCacheDiffReviewUI) loads.push(global.TVLazyLoadFeature('features/cache_manager/diff_review_ui.js?v=20261225cdru4', { immediate: true }).catch(() => {}));
            if (!global.TVPaperHistoryPrefetch) loads.push(global.TVLazyLoadFeature('features/paper_history_prefetch.js?v=20261225phpN', { immediate: true }).catch(() => {}));
        }
        if (loads.length) await Promise.all(loads);
    }

    function updateProgressDom(p) {
        if (typeof document === 'undefined') return;
        const lbl = document.getElementById('tv-cm-busy-lbl');
        const cnt = document.getElementById('tv-cm-busy-cnt');
        const fill = document.getElementById('tv-cm-busy-fill');
        const sub = document.getElementById('tv-cm-busy-sub');
        const tot = Math.max(0, Number(p?.total || 0));
        const done = Math.max(0, Number(p?.done || 0));
        const pct = tot > 0 ? Math.min(100, Math.round((done / tot) * 100)) : Math.max(0, Math.min(99, Number(p?.pct || 0)));
        if (lbl) lbl.textContent = String(p?.label || STATE.busyMsg || 'Working…');
        if (cnt) cnt.textContent = tot > 0 ? `${done}/${tot} (${pct}%)` : (pct > 0 ? `${pct}%` : '…');
        if (fill) fill.style.width = `${tot > 0 || pct > 0 ? pct : 12}%`;
        if (sub) {
            const parts = [];
            if (Number(p?.bars || 0) > 0) parts.push(`+${Number(p.bars).toLocaleString()} bars`);
            if (Number(p?.skipped || 0) > 0) parts.push(`${p.skipped} cached`);
            if (Number(p?.failed || 0) > 0) parts.push(`${p.failed} failed`);
            if (Array.isArray(p?.errors) && p.errors.length) parts.push(String(p.errors[0]).slice(0, 90));
            sub.textContent = parts.join(' · ') || 'Streaming…';
        }
    }

    async function fillSeriesGaps(broker, symbol, res, opts = {}) {
        await ensureSyncDeps();
        const rawBrk = String(broker || '').toUpperCase().trim();
        const isMt5 = rawBrk.startsWith('MT5');
        const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
        const bc = global.TVBarCache;
        const hubList = global.TVCacheHub?.listUnifiedSeries ? await global.TVCacheHub.listUnifiedSeries().catch(() => []) : [];
        const key = bc?.makeSeriesKey ? bc.makeSeriesKey(rawBrk, symbol, res) : `${rawBrk}:${String(symbol || '').toUpperCase()}::${res}`;
        const hit = hubList.find((x) => x && x.key === key) || null;
        const rawGaps = [...(hit?.internalGaps || []), ...(hit?.failedSpans || [])].filter((g) => g && g.to > g.from).sort((a, b) => a.from - b.from);
        const bigGaps = rawGaps.filter((g) => (g.to - g.from) >= 25 * 86400);
        // Use v3 parallel partition sync for large MT5 gaps (fixes 202d/730d holes cleanly instead of 50k cap)
        if (isMt5 && bigGaps.length && global.TVPartitionSync?.syncSeriesPartitions && global.TVPartitionPlan?.normalizeBaseRes?.(res)) {
            const target = global.TVPaperHistoryPrefetch?.resolveMt5BridgeTargetForBroker?.(rawBrk, null);
            if (target) {
                let pBars = 0, pErrs = [];
                for (let gi = 0; gi < bigGaps.length; gi++) {
                    if (opts.signal?.aborted) return { ok: false, aborted: true, gapsFound: rawGaps.length, gapsFilled: gi, totalBars: pBars, error: 'Stopped' };
                    const g = bigGaps[gi];
                    const ps = await global.TVPartitionSync.syncSeriesPartitions(target, symbol, res, g.from, g.to, {
                        signal: opts.signal,
                        forceRefresh: true,
                        onProgress: (st) => onProgress?.({ ...st, label: `Gap ${gi + 1}/${bigGaps.length} · ${st.label || symbol}` }),
                    }).catch((e) => ({ handled: false, errors: [String(e?.message || e)] }));
                    if (ps?.handled) {
                        pBars += Number(ps.barsCount || 0);
                        if (Array.isArray(ps.errors) && ps.errors.length) pErrs.push(...ps.errors);
                    }
                }
                const after = global.TVCacheHub?.fillGaps ? await global.TVCacheHub.fillGaps(rawBrk, symbol, res, { manual: true, maxGapSec: 25 * 86400 }) : null;
                return {
                    ok: !pErrs.length && !(after?.error),
                    gapsFound: rawGaps.length,
                    gapsFilled: bigGaps.length + Number(after?.filled || 0),
                    totalBars: pBars + Number(after?.totalBars || 0),
                    remainingGaps: after?.remainingGaps ?? 0,
                    error: pErrs[0] || after?.error || '',
                };
            }
        }
        if (global.TVCacheHub?.fillGaps) {
            const out = await global.TVCacheHub.fillGaps(rawBrk, symbol, res, { manual: true, onProgress: (p) => onProgress?.({ done: p.idx, total: p.total, label: `Repairing ${symbol} · ${fmtRes(res)} (${p.idx}/${p.total})` }) });
            return { ok: Boolean(out?.ok), gapsFound: out?.total || 0, gapsFilled: out?.filled || 0, totalBars: Number(out?.totalBars || 0), remainingGaps: out?.remainingGaps, error: out?.error || '' };
        }
        // Fallback when TVCacheHub / TVGapAutoHeal are not loaded
        if (!bc?.getMeta || !bc?.getSeriesReport) return { ok: false, gapsFound: 0, gapsFilled: 0, totalBars: 0, error: 'Gap healer unavailable' };
        const rep = bc.getSeriesReport(await bc.getMeta(rawBrk, symbol, res));
        const raw = [...(rep?.internalGaps || []), ...(rep?.failedSpans || [])].filter((g) => g && g.to > g.from).sort((a, b) => a.from - b.from);
        const todos = [];
        for (const g of raw) {
            const prev = todos[todos.length - 1];
            if (prev && g.from <= prev.to) prev.to = Math.max(prev.to, g.to);
            else todos.push({ from: g.from, to: g.to });
        }
        let filled = 0; const errs = [];
        for (const g of todos.reverse()) {
            const out = await fetchRangeForSeries(rawBrk, symbol, res, g.from, g.to, false, { signal: opts.signal, onProgress });
            if (out.ok) filled++; else if (out.error) errs.push(out.error);
        }
        return { ok: errs.length === 0, gapsFound: todos.length, gapsFilled: filled, error: errs[0] || '' };
    }

    async function fetchRangeForSeries(broker, symbol, res, fromSec, toSec, forceRefresh = false, opts = {}) {
        const bc = global.TVBarCache;
        if (!bc || !(toSec > fromSec)) return { ok: false, barsCount: 0, error: 'Invalid date range' };
        // Strict 3-base-TF download invariant: only 1m ('1'), 1D ('D'), and 5s ('5S') may be downloaded
        if (!isBaseTF(res)) {
            return { ok: false, barsCount: 0, error: `Refused ${fmtRes(res)}: only 1m, 1D, and 5s are downloaded (other timeframes derive automatically).` };
        }
        await ensureSyncDeps();
        const rawBrk = String(broker || '').toUpperCase().trim();
        const isMt5 = rawBrk.startsWith('MT5');
        const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
        const signal = opts.signal || null;

        // 1. MT5 base TFs: use resumable parallel v3 Partition Sync (handles 20+ years cleanly!)
        if (isMt5 && global.TVPartitionSync?.syncSeriesPartitions && global.TVPartitionPlan?.normalizeBaseRes?.(res)) {
            const target = global.TVPaperHistoryPrefetch?.resolveMt5BridgeTargetForBroker?.(rawBrk, null);
            if (target) {
                const ps = await global.TVPartitionSync.syncSeriesPartitions(target, symbol, res, fromSec, toSec, {
                    signal,
                    forceRefresh: Boolean(forceRefresh),
                    skipHf: Boolean(opts.skipHf ?? STATE.skipHf),
                    onlyPartId: opts.onlyPartId || '',
                    onProgress,
                }).catch((err) => ({ handled: false, fallbackReason: String(err?.message || err) }));
                if (ps?.handled) {
                    if (ps.aborted) return { ok: false, aborted: true, barsCount: Number(ps.barsCount || 0), error: 'Stopped' };
                    const errs = Array.isArray(ps.errors) ? ps.errors : [];
                    return {
                        ok: errs.length === 0,
                        barsCount: Number(ps.barsCount || 0),
                        skippedCount: Number(ps.skippedCount || 0),
                        downloaded: Number(ps.downloaded || 0),
                        total: Number(ps.totalToDownload || 0),
                        serverFirstMs: Number(ps.serverFirstMs || 0),
                        inceptionYear: Number(ps.inceptionYear || 0),
                        testerMode: String(ps.testerMode || ''),
                        error: errs[0] || '',
                        errors: errs,
                    };
                }
            }
        }

        // 2. Chunked fallback (never fire a single 50k request for multi-year history!)
        const mt5AccId = isMt5 ? findMt5AccId(rawBrk) : null;
        if (isMt5 && rawBrk.includes('@') && !mt5AccId) return { ok: false, barsCount: 0, error: `MT5 account for ${rawBrk} is not connected` };
        if (isMt5 && !global.MT5API?.fetchBars) return { ok: false, barsCount: 0, error: 'MT5 API not connected' };
        if (!isMt5 && !global.FyersAPI?.getDeepHistory) return { ok: false, barsCount: 0, error: 'FYERS API not ready' };

        const php = global.TVPaperHistoryPrefetch;
        const chunkSec = php?.getChunkWindowSec ? php.getChunkWindowSec(rawBrk, res) : (canonRes(res) === 'D' ? 365 * 86400 : 30 * 86400);
        const chunks = php?.buildChunks ? php.buildChunks(fromSec, toSec, chunkSec) : [{ from: fromSec, to: toSec }];
        let totalBars = 0, failed = 0, done = 0;
        const errors = [];
        for (const c of chunks) {
            if (signal?.aborted) return { ok: false, aborted: true, barsCount: totalBars, error: 'Stopped' };
            onProgress?.({ done, total: chunks.length, bars: totalBars, failed, errors, label: `${symbol} · ${fmtRes(res)} · ${fmtIst(c.from)} → ${fmtIst(c.to)} (${done + 1}/${chunks.length})` });
            try {
                if (isMt5) {
                    const bars = await global.MT5API.fetchBars(symbol, res, c.from, c.to, 50000, mt5AccId, {
                        noCacheFallback: Boolean(forceRefresh),
                        bypassCacheRead: Boolean(forceRefresh),
                        noGapSplit: Boolean(forceRefresh),
                    });
                    if (Array.isArray(bars)) totalBars += bars.length;
                    else { failed++; errors.push(`Empty response (${fmtIst(c.from)})`); }
                } else {
                    const r = await global.FyersAPI.getDeepHistory(symbol, res, c.from, c.to, forceRefresh ? 'force_refresh' : 'manual');
                    if (r?.hadError) { failed++; errors.push(String(r.error || 'FYERS error')); }
                    else totalBars += Number(r?.data?.length || 0);
                }
            } catch (err) {
                failed++;
                errors.push(String(err?.message || err));
                if (php?.isHardStopError?.(err?.message)) break;
            }
            done++;
            onProgress?.({ done, total: chunks.length, bars: totalBars, failed, errors, label: `${symbol} · ${fmtRes(res)} (${done}/${chunks.length})` });
        }
        return { ok: failed === 0, barsCount: totalBars, error: errors[0] || '', errors };
    }

    async function purgeLegacyNonBaseSeries(bc, items) {
        const targets = (items || []).filter((x) => !isBaseTF(x.res));
        for (const t of targets) await bc.deleteSeries(t.broker, t.symbol, t.res);
        return targets.length;
    }

    function friendlyBrk(it) {
        return it.friendlyBroker || (global.TVCacheHub?.friendlyBrokerName ? global.TVCacheHub.friendlyBrokerName(it.broker) : String(it.broker || '').replace(/^MT5@/i, ''));
    }

    function parseCacheKey(k, list = []) {
        const keyStr = String(k || '').trim();
        const hit = Array.isArray(list) ? list.find((x) => x && x.key === keyStr) : null;
        if (hit) return { broker: hit.broker, symbol: hit.symbol, res: hit.res };
        const sep = keyStr.lastIndexOf('::');
        const head = sep >= 0 ? keyStr.slice(0, sep) : keyStr;
        const res = sep >= 0 ? keyStr.slice(sep + 2) : '1';
        const col = head.indexOf(':');
        return col >= 0 ? { broker: head.slice(0, col), symbol: head.slice(col + 1), res } : { broker: 'FYERS', symbol: head, res };
    }

    async function render(modal, fr, ctx) {
        const bc = global.TVBarCache, hub = global.TVCacheHub, CF = global.TVCacheCatalogFilters;
        if (!STATE.autoPurgedNon3) {
            STATE.autoPurgedNon3 = true;
            const purged = hub?.purgeNonBaseSeries ? await hub.purgeNonBaseSeries().catch(() => 0) : 0;
            if (purged > 0) STATE.lastResult = { ok: true, msg: `Auto-removed ${purged} non-(5s/1m/1D) legacy cache(s). Only 5s, 1m, and 1D are kept.` };
        }
        const items = hub?.listUnifiedSeries ? await hub.listUnifiedSeries() : (bc ? await bc.listAllCaches() : []);
        const target = getCurrentChartTarget();
        const chartMatch = matchSeriesForChart(items, target);
        const hfCtrl = global.TVCacheHfControls;
        let selected = items.find((x) => x.key === STATE.selectedKey) || null;
        if (!selected && STATE.selectedKey.endsWith('::5S') && hfCtrl?.makeVirtual5sSeries) {
            const pk = parseCacheKey(STATE.selectedKey, items);
            const baseSib = items.find((x) => x.broker === pk.broker && x.symbol === pk.symbol);
            if (baseSib) selected = hfCtrl.makeVirtual5sSeries(baseSib);
        }
        if (!selected && items.length) { STATE.selectedKey = chartMatch ? chartMatch.key : items[0].key; selected = items.find((x) => x.key === STATE.selectedKey) || null; }
        const bareSymOf = (s) => (CF?.bareSymbol ? CF.bareSymbol(s) : (String(s || '').includes(':') ? String(s).split(':').pop() : String(s || '')).toUpperCase());
        const selBare = selected ? bareSymOf(selected.symbol) : '';
        const siblings = selBare ? items.filter((x) => bareSymOf(x.symbol) === selBare) : [];
        const dailySib = selected ? siblings.find((x) => x.broker === selected.broker && canonRes(x.res) === 'D') : null;
        const dailyFirstMs = Number(dailySib?.serverFirstMs || dailySib?.earliestMs || (dailySib?.spanStartSec ? dailySib.spanStartSec * 1000 : 0));
        const dailyInceptionYear = dailyFirstMs > 0 ? new Date(dailyFirstMs).getUTCFullYear() : 0;

        // One-shot manifest probe per MT5 1m series so true server inception & HCC status populate without spam
        if (selected && !STATE.busyMsg && !STATE.manFetchedKeys.has(selected.key) && String(selected.broker || '').toUpperCase().startsWith('MT5') && canonRes(selected.res) === '1' && selected.hasV3 && !(selected.serverFirstMs > 0) && global.TVPartitionSync?.fetchManifestWsFirst && global.TVPartitionStore?.updateManifestMeta) {
            STATE.manFetchedKeys.add(selected.key);
            const mTarget = global.TVPaperHistoryPrefetch?.resolveMt5BridgeTargetForBroker?.(selected.broker, null);
            if (mTarget) {
                global.TVPartitionSync.fetchManifestWsFirst(mTarget, selected.symbol, '1', 0, Math.floor(Date.now() / 1000)).then((mr) => {
                    if (mr?.ok && mr.data) {
                        const hccByPart = {};
                        for (const p of (mr.data.partitions || [])) if (p?.part_id && p?.hcc) hccByPart[String(p.part_id)] = p.hcc;
                        global.TVPartitionStore.updateManifestMeta(selected.key, {
                            server_first_ms: Number(mr.data.server_first_ms || 0),
                            inception_year: Number(mr.data.inception_year || 0),
                            inception_source: String(mr.data.inception_source || ''),
                            tester_mode: String(mr.data.tester_mode || ''),
                            hccByPart,
                        }).then(() => { if (!STATE.busyMsg && modal.isConnected) render(modal, fr, ctx); }).catch(() => {});
                    }
                }).catch(() => {});
            }
        }

        const totalBytes = items.reduce((s, x) => s + Number(x.totalBytes ?? x.compressedBytes ?? 0), 0);
        const gapSeries = items.filter((x) => (x.internalGaps?.length || 0) || (x.failedSpans?.length || 0));
        const legacySeries = items.filter((x) => !isBaseTF(x.res));
        const fOpts = CF ? CF.extractFilterOptions(items) : null;
        if (CF && fOpts) STATE.filters = CF.ensureFilterState(STATE.filters, fOpts);
        const filtered = CF ? CF.applyFilters(items, STATE.filters, target, STATE.search) : items;
        const groups = CF ? CF.groupItemsBySymbol(filtered, target) : [];
        const allGroupsCount = CF ? CF.groupItemsBySymbol(items, target).length : items.length;

        const css = (global.TVCacheManagerStyles?.CSS_TEXT || '') + (global.TVCacheLayoutShell?.LAYOUT_CSS || '');
        if (STATE.leftOpen === null) STATE.leftOpen = typeof window === 'undefined' ? true : window.innerWidth > 960;
        const ahOn = global.TVGapAutoHeal?.isAutoHealEnabled ? global.TVGapAutoHeal.isAutoHealEnabled() : true;
        const hdHtml = ctx.embedded ? '' : `<div class="fr-hd"><span>Saved Data &amp; Gaps</span><div style="display:flex;gap:6px;"><button id="tv-fr-btn-size-mode" type="button" class="fr-btn-sm">${ctx.sizeBtnLabel}</button><button id="tv-fr-btn-close-inspector" type="button" class="fr-btn-sm">Close</button></div></div>${ctx.crashHtml || ''}${ctx.tabsRibbonHtml}`;
        const listHtml = groups.length ? groups.map((g) => {
            const isSel = g.entries.some((e) => e.key === STATE.selectedKey);
            const hCls = g.gapCount ? 'warn' : 'ok';
            const hTxt = g.gapCount ? `${g.gapCount} gap${g.gapCount === 1 ? '' : 's'}` : 'Healthy';
            const tfTags = g.tfs.map((t) => `<span class="cm-item-tf">${t === '5S' ? '5s' : (t === 'D' ? '1D' : '1m')}</span>`).join('');
            const pickKey = isSel
                ? STATE.selectedKey
                : (g.entries.find((e) => ((e.internalGaps?.length || 0) + (e.failedSpans?.length || 0)) > 0)?.key
                    || g.entries.find((e) => target.baseRes && canonRes(e.res) === target.baseRes)?.key
                    || g.entries.find((e) => canonRes(e.res) === '1')?.key
                    || g.entries[0]?.key || '');
            const srvTxt = g.servers.length === 1 ? g.servers[0] : `${g.servers.length} servers`;
            return `<div class="cm-item${isSel ? ' active' : ''}" data-cm-select="${esc(pickKey)}">
                <div class="cm-item-row">
                    <div style="display:flex;align-items:center;gap:5px;min-width:0;flex-wrap:wrap;"><span class="cm-item-sym">${esc(g.displaySym)}</span>${tfTags}</div>
                    <span class="cm-item-size">${esc(fmtBytes(g.totalBytes))}</span>
                </div>
                <div class="cm-item-row">
                    <span class="cm-item-sub">${esc(srvTxt)} · ${g.entries.length} dataset${g.entries.length === 1 ? '' : 's'}</span>
                    <span class="cm-hdot ${hCls}"><i></i>${esc(hTxt)}</span>
                </div>
                ${(isSel || g.gapCount > 0) ? `<div class="cm-mbar${g.gapCount ? ' warn' : ''}"><span style="width:100%;"></span></div>` : ''}
            </div>`;
        }).join('') : `<div style="padding:26px 12px;text-align:center;color:var(--fr-mut);font-size:11.5px;">No tickers match active filters.</div>`;

        const filterBarHtml = (CF && fOpts) ? CF.renderMultiFilterBarHtml(fOpts, STATE.filters, Boolean(target.bareSymbol)) : '';
        const snapBytes = global.TVStrategySnapshotStore?.getTotalSizeBytes ? fmtBytes(global.TVStrategySnapshotStore.getTotalSizeBytes()) : '';
        const snapHtml = global.TVStrategySnapshotUI?.renderSavedAccountsStorageHtml ? global.TVStrategySnapshotUI.renderSavedAccountsStorageHtml() : '';
        const reviewHtml = (selected && STATE.diffReview && STATE.diffReview.key === selected.key && global.TVCacheDiffReviewUI?.renderPanelHtml)
            ? global.TVCacheDiffReviewUI.renderPanelHtml(STATE.diffReview)
            : '';
        if (!STATE.busyMsg && global.TVCacheHfControls?.fetchHfStatus && (Date.now() - STATE.hfFetchedAt) > 60000) {
            STATE.hfFetchedAt = Date.now();
            global.TVCacheHfControls.fetchHfStatus().then((st) => {
                if (st) { STATE.hfStatus = st; if (!STATE.busyMsg && modal.isConnected) render(modal, fr, ctx); }
            }).catch(() => {});
        }
        if (!STATE.busyMsg && hfCtrl?.pruneUnavailableGhostSeries && items.some((it) => String(it.broker || '').toUpperCase().startsWith('MT5@') && Number(it.totalBars ?? it.barCount ?? 0) === 0 && !it.hasV3)) {
            hfCtrl.pruneUnavailableGhostSeries(items).then((removed) => {
                if (removed?.length && modal.isConnected) {
                    STATE.lastResult = { ok: true, msg: `Auto-removed unavailable symbol cache: ${removed.join(', ')}` };
                    render(modal, fr, ctx);
                }
            }).catch(() => {});
        }
        const hfa = global.TVHfArchiveClient;
        const hfServers = new Set();
        for (const s of siblings) {
            if (!String(s.broker || '').toUpperCase().startsWith('MT5')) continue;
            const sk = `${s.broker}::${bareSymOf(s.symbol)}`;
            if (STATE.hfManMap.get(sk)?.timeframes) hfServers.add(s.broker);
            else if (hfa?.fetchSymbolManifest && !STATE.hfProbed.has(sk)) {
                STATE.hfProbed.add(sk);
                hfa.fetchSymbolManifest(s.broker, s.symbol).then((m) => {
                    STATE.hfManMap.set(sk, m || null);
                    if (m && !STATE.busyMsg && modal.isConnected) render(modal, fr, ctx);
                }).catch(() => {});
            }
        }
        const selHfKey = selected ? `${selected.broker}::${bareSymOf(selected.symbol)}` : '';
        if (selected && !STATE.busyMsg && String(selected.broker || '').toUpperCase().startsWith('MT5') && hfCtrl?.fetchVpsStorageStats && (Date.now() - (STATE.vpsProbed.get(selHfKey) || 0)) > 60000) {
            STATE.vpsProbed.set(selHfKey, Date.now()); STATE.vpsLoadingKey = selHfKey;
            hfCtrl.fetchVpsStorageStats(selected.broker, selected.symbol).then((vs) => {
                STATE.vpsStatsMap.set(selHfKey, vs || null); if (STATE.vpsLoadingKey === selHfKey) STATE.vpsLoadingKey = '';
                if (!STATE.busyMsg && modal.isConnected) render(modal, fr, ctx);
            }).catch(() => { if (STATE.vpsLoadingKey === selHfKey) STATE.vpsLoadingKey = ''; });
        }
        if (selected && !STATE.busyMsg) hfCtrl?.probeAnomaliesIfStale?.(selected.broker, selected.symbol, () => { if (!STATE.busyMsg && modal.isConnected) render(modal, fr, ctx); });
        const selHfMan = selHfKey ? (STATE.hfManMap.get(selHfKey) || null) : null;
        const selVpsStats = selHfKey ? (STATE.vpsStatsMap.get(selHfKey) || null) : null;
        const hfCompare = (selected && hfa?.compareSeriesWithHf) ? hfa.compareSeriesWithHf(selected, selHfMan) : null;
        const hfLinks = (selected && hfa?.getTickerHfLinks) ? hfa.getTickerHfLinks(selected.broker, selected.symbol) : null;
        const hfCardHtml = hfCtrl?.renderHfLinksCardHtml ? hfCtrl.renderHfLinksCardHtml(selected, hfCompare, hfLinks, Boolean(selHfKey && STATE.hfLoadingKey === selHfKey), STATE.hfDryOneKey === selected?.key ? STATE.hfDryOne : null) : '';
        const hfToolbarHtml = hfCtrl?.renderToolbarHtml ? hfCtrl.renderToolbarHtml(STATE.hfStatus, STATE.hfDryRun) : '';
        const skipHfHtml = hfCtrl?.renderSkipHfToggleHtml ? hfCtrl.renderSkipHfToggleHtml(STATE.skipHf) : '';
        const extraUi = hfCtrl?.buildExtraUiParts ? hfCtrl.buildExtraUiParts({ selected, state: STATE, hfMan: selHfMan, hfCompare, hfLinks, vpsStats: selVpsStats, vpsLoading: STATE.vpsLoadingKey === selHfKey, skipHfHtml, fmtBytes, fmtBarsCompact }) : {};
        const incApi = global.TVCacheInceptionAudit;
        const inceptionAudit = (selected && incApi?.computeInceptionAudit) ? incApi.computeInceptionAudit({ sel: selected, dailyFirstMs, hfMan: selHfMan, vpsStats: selVpsStats }) : null;
        const inceptionHtml = (inceptionAudit && incApi?.renderInceptionCardHtml) ? incApi.renderInceptionCardHtml(inceptionAudit) : '';
        const rqUi = global.TVCacheRepairQueueUI, rqTarget = selected && String(selected.broker || '').toUpperCase().startsWith('MT5') ? hfCtrl?.resolveBridgeTarget?.(selected.broker) : null; if (rqUi && rqTarget && !rqUi.getStatus() && !STATE.rqProbed) { STATE.rqProbed = true; rqUi.fetchStatus(rqTarget).then((st) => { if (st && modal.isConnected) render(modal, fr, ctx); if (st?.running_job || (st?.queued_count || 0) > 0) rqUi.startPolling(rqTarget, () => { if (modal.isConnected) render(modal, fr, ctx); }); }); } const repairQueueHtml = rqUi?.renderQueueHtml ? rqUi.renderQueueHtml() : '';
        const detHtml = global.TVCacheDetailView?.renderDetailHtml
            ? global.TVCacheDetailView.renderDetailHtml(selected, STATE.subtab, { fmtIst, fmtDur, fmtBarsCompact, fmtBytes, fmtTfName, isBaseTF, reviewHtml, repairQueueHtml, siblings, dailyFirstMs, dailyInceptionYear, skipHfHtml, hfCardHtml, hfCompare, hfMan: selHfMan, hfLinks, hfServers, vpsStats: selVpsStats, inspectedPartId: STATE.inspectedPartId, partView: STATE.partView, partFilter: STATE.partFilter, partSort: STATE.partSort, partSelected: STATE.partSelected, cloudMenuOpen: STATE.cloudMenuOpen, inceptionAudit, inceptionHtml, ...extraUi, confirmDel: Boolean(selected && STATE.confirmDelKey === selected.key), confirmPartId: STATE.confirmPartId })
            : '';
        const ls = global.TVCacheLayoutShell;
        const gp = global.TVCacheGapPlot;
        const probeHtml = (STATE.drawerRight === 'probe' && STATE.probe && gp?.renderProbeDrawerHtml) ? gp.renderProbeDrawerHtml(STATE.probe) : '';
        const curDrawer = STATE.drawerRight === 'probe' && probeHtml ? 'probe' : (STATE.drawerRight === 'chunk' && extraUi.inspectorHtml ? 'chunk' : (STATE.drawerRight === 'vps' && extraUi.vpsInvHtml ? 'vps' : ''));
        const animDrawer = Boolean(curDrawer && curDrawer !== STATE.lastDrawer); STATE.lastDrawer = curDrawer;
        const curPop = Boolean(STATE.snapsOpen && snapHtml); const animPop = Boolean(curPop && !STATE.lastPop); STATE.lastPop = curPop;
        const chunkStepHtml = curDrawer === 'chunk' ? `<button id="tv-cm-chunk-prev" type="button" class="cm-btn cm-btn-sm" title="Newer partition (↑)">←</button><button id="tv-cm-chunk-next" type="button" class="cm-btn cm-btn-sm" title="Older partition (↓)">→</button>` : '';
        const vpsSub = selVpsStats?.success ? `${friendlyBrk(selected || {})} · ${fmtBytes((selVpsStats.hcc?.bytes || 0) + (selVpsStats.hc_cache?.bytes || 0) + (selVpsStats.tkc?.bytes || 0) + (selVpsStats.staged?.bytes || 0))} total · ${selVpsStats.free_disk_gb} GB free` : `${friendlyBrk(selected || {})} · .hcc / .tkc / .hc inventory`;
        const drawerSpec = curDrawer === 'probe' ? { open: true, animate: animDrawer, title: `${selected?.symbol || ''} · Verify & Plot (${STATE.probe?.date || ''})`, sub: `${friendlyBrk(selected || {})} · Read-only MT5 audit · 4 live checks`, bodyHtml: probeHtml } : (curDrawer === 'chunk' ? { open: true, animate: animDrawer, title: `${selected?.symbol || ''} · Chunk Inspector`, sub: `${friendlyBrk(selected || {})} · ${fmtTfName(selected?.res || '1')}`, headerExtraHtml: chunkStepHtml, bodyHtml: extraUi.inspectorHtml } : (curDrawer === 'vps' ? { open: true, animate: animDrawer, title: `${selected?.symbol || ''} · MT5 VPS Disk`, sub: vpsSub, bodyHtml: extraUi.vpsInvHtml } : { open: false }));
        const drawerHtml = ls?.renderDrawerRightHtml ? ls.renderDrawerRightHtml(drawerSpec) : '';
        const popHtml = (curPop && ls?.renderPopupHtml) ? ls.renderPopupHtml({ open: true, animate: animPop, title: 'Strategy Account Storage', sub: snapBytes ? `${snapBytes} protected from auto-expiry` : 'Saved strategy accounts', bodyHtml: snapHtml }) : '';
        const _sc = { l: modal.querySelector('.cm-list-scroll')?.scrollTop || 0, d: modal.querySelector('.cm-det-body')?.scrollTop || 0, r: modal.querySelector('.cm-drawer-body')?.scrollTop || 0 };

        modal.innerHTML = `${css}${hdHtml}<div class="cm-app">
            <div class="cm-top">
                <div class="cm-stats">
                    <button id="tv-cm-left-toggle" type="button" class="cm-rail-btn${STATE.leftOpen ? ' active' : ''}" title="Show or hide ticker sidebar">◧ Tickers</button>
                    <span class="cm-stat-strong">${allGroupsCount} ticker${allGroupsCount === 1 ? '' : 's'}</span><span class="cm-dotsep">·</span><span class="cm-stat-strong">${items.length} dataset${items.length === 1 ? '' : 's'}</span><span class="cm-dotsep">·</span><span class="cm-stat-strong">${esc(fmtBytes(totalBytes))}</span><span class="cm-dotsep">·</span>
                    <span class="cm-pill ${gapSeries.length ? 'warn' : 'ok'}">${gapSeries.length ? `${gapSeries.length} need repair` : 'All healthy'}</span>
                </div>
                <div class="cm-actions">
                    ${hfToolbarHtml}
                    <button id="tv-cm-ah-toggle" type="button" class="cm-toggle${ahOn ? ' on' : ''}" title="Automatically repair small gaps in the background"><span class="cm-toggle-dot"></span>Auto-Heal ${ahOn ? 'ON' : 'OFF'}</button>
                    ${gapSeries.length ? `<button id="tv-cm-repair-all" type="button" class="cm-btn cm-btn-pri">Repair (${gapSeries.length})</button>` : ''}
                    ${legacySeries.length ? `<button id="tv-cm-clean-legacy" type="button" class="cm-btn cm-btn-warn">Clean ${legacySeries.length} Legacy</button>` : ''}
                    <button id="tv-cm-more-btn" type="button" class="cm-btn cm-btn-icon" title="More actions">⋯</button>
                    ${STATE.menuOpen ? `<div class="cm-menu">
                        <button id="tv-cm-refresh" type="button"><span>Refresh list</span><span>↻</span></button>
                        <button id="tv-cm-prune" type="button"><span>Clean expired &amp; legacy</span></button>
                        <button id="tv-cm-clear-all" type="button" class="danger"><span>${STATE.confirmAll ? 'Confirm clear all?' : 'Clear all saved data'}</span></button>
                    </div>` : ''}
                </div>
            </div>
            ${STATE.busyMsg ? `<div class="cm-busy">
                <div class="cm-busy-top"><span id="tv-cm-busy-lbl">⏳ ${esc(STATE.busyProg?.label || STATE.busyMsg)}</span><span style="display:flex;align-items:center;gap:8px;"><span id="tv-cm-busy-cnt" style="font-variant-numeric:tabular-nums;">…</span>${STATE.busyAbort ? `<button id="tv-cm-stop-btn" type="button" class="cm-btn cm-btn-danger cm-btn-sm">Stop</button>` : ''}</span></div>
                <div class="cm-busy-bar"><span id="tv-cm-busy-fill" style="width:${STATE.busyProg?.total ? Math.round((STATE.busyProg.done / STATE.busyProg.total) * 100) : 12}%"></span></div>
                <div class="cm-busy-sub"><span id="tv-cm-busy-sub">Preparing…</span></div>
            </div>` : (STATE.lastResult ? `<div class="cm-res ${STATE.lastResult.ok ? 'ok' : (STATE.lastResult.warn ? 'warn' : 'err')}"><span>${esc(STATE.lastResult.msg)}</span><button id="tv-cm-res-close" type="button" class="cm-btn cm-btn-sm">Dismiss</button></div>` : '')}
            <div class="cm-shell${STATE.leftOpen ? '' : ' left-closed'}">
                <div id="tv-cm-left-backdrop" class="cm-left-backdrop"></div>
                <aside class="cm-left-rail">
                    <div class="cm-list-hd">${filterBarHtml}<input id="tv-cm-search" type="text" class="cm-search" value="${esc(STATE.search)}" placeholder="Search symbol, server, or TF…" /></div>
                    <div class="cm-list-scroll">${listHtml}</div>
                    ${snapHtml ? `<div class="cm-list-ft"><span style="color:var(--fr-mut);">Strategy accounts protected${snapBytes ? ` · <b>${esc(snapBytes)}</b>` : ''}</span><button id="tv-cm-snaps-btn" type="button" class="cm-btn cm-btn-sm">Manage</button></div>` : ''}
                </aside>
                <main class="cm-main">${detHtml}</main>
                ${drawerHtml}${popHtml}
            </div>
        </div>`;
        { const elL = modal.querySelector('.cm-list-scroll'), elD = modal.querySelector('.cm-det-body'), elR = modal.querySelector('.cm-drawer-body'); if (elL) elL.scrollTop = _sc.l; if (elD) elD.scrollTop = _sc.d; if (elR && !animDrawer) elR.scrollTop = _sc.r; }
        const redraw = () => render(modal, fr, ctx);
        const runBusy = async (label, fn) => {
            if (STATE.busyAbort) return;
            STATE.menuOpen = false; STATE.lastResult = null; STATE.busyMsg = label;
            const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
            STATE.busyAbort = ctrl; STATE.busyProg = { done: 0, total: 0, bars: 0, skipped: 0, failed: 0, label, errors: [] };
            const onProgress = (p) => { STATE.busyProg = { ...STATE.busyProg, ...p }; updateProgressDom(STATE.busyProg); };
            await redraw();
            try {
                const out = await fn({ signal: ctrl?.signal || null, onProgress });
                if (out && typeof out === 'object' && ('ok' in out || 'error' in out || 'aborted' in out || 'warn' in out)) {
                    if (out.aborted) STATE.lastResult = { ok: false, warn: true, msg: 'Stopped by user.' };
                    else if (out.warn) STATE.lastResult = { ok: false, warn: true, msg: out.error || out.msg || 'Review required' };
                    else if (out.ok === false || out.error) STATE.lastResult = { ok: false, msg: out.error || 'Download failed' };
                    else STATE.lastResult = { ok: true, msg: out.msg || `${label.replace(/…$/, '')} done${Number(out.barsCount ?? out.totalBars ?? 0) > 0 ? ` · +${Number(out.barsCount ?? out.totalBars).toLocaleString()} bars` : ''}${out.skippedCount ? ` · ${out.skippedCount} already cached` : ''}` };
                }
            } catch (err) {
                STATE.lastResult = { ok: false, msg: String(err?.message || err) };
            } finally {
                STATE.busyMsg = ''; STATE.busyProg = null; STATE.busyAbort = null;
                await redraw();
            }
        };
        document.getElementById('tv-cm-stop-btn')?.addEventListener('click', () => { STATE.busyAbort?.abort(); });
        document.getElementById('tv-cm-res-close')?.addEventListener('click', () => { STATE.lastResult = null; redraw(); });
        const nowSec = Math.floor(Date.now() / 1000);
        modal.querySelectorAll('[data-fr-view]').forEach((b) => { b.onclick = () => ctx.onTabSwitch && ctx.onTabSwitch(b.getAttribute('data-fr-view')); });
        document.getElementById('tv-fr-btn-close-inspector')?.addEventListener('click', () => { clearDiffReview(); fr.closeInspectorModal(); });
        document.getElementById('tv-fr-btn-size-mode')?.addEventListener('click', () => ctx.onCycleSize && ctx.onCycleSize());
        const searchEl = document.getElementById('tv-cm-search');
        if (searchEl) searchEl.oninput = () => { const pos = searchEl.selectionStart || 0; STATE.search = searchEl.value; redraw().then(() => { const n = document.getElementById('tv-cm-search'); if (n) { n.focus(); n.setSelectionRange(pos, pos); } }); };
        modal.querySelectorAll('[data-cm-ms-open]').forEach((b) => { b.onclick = (e) => { e.stopPropagation(); const k = b.getAttribute('data-cm-ms-open') || ''; STATE.filters.openMenu = STATE.filters.openMenu === k ? '' : k; redraw(); }; });
        modal.querySelectorAll('[data-cm-ms-all]').forEach((b) => { b.onclick = (e) => { e.stopPropagation(); const k = b.getAttribute('data-cm-ms-all'); if (fOpts && k) { STATE.filters[k] = new Set(fOpts[k]); STATE.filters[`${k}Touched`] = true; } redraw(); }; });
        modal.querySelectorAll('[data-cm-ms-none]').forEach((b) => { b.onclick = (e) => { e.stopPropagation(); const k = b.getAttribute('data-cm-ms-none'); if (k) { STATE.filters[k] = new Set(); STATE.filters[`${k}Touched`] = true; } redraw(); }; });
        modal.querySelectorAll('[data-cm-ms-chk]').forEach((inp) => { inp.onchange = (e) => { e.stopPropagation(); const k = inp.getAttribute('data-cm-ms-chk'); if (!k) return; STATE.filters[`${k}Touched`] = true; if (inp.checked) STATE.filters[k].add(inp.value); else STATE.filters[k].delete(inp.value); redraw(); }; });
        document.getElementById('tv-cm-only-chart')?.addEventListener('click', () => { STATE.filters.onlyChart = !STATE.filters.onlyChart; STATE.filters.openMenu = ''; redraw(); });
        document.getElementById('tv-cm-filter-reset')?.addEventListener('click', () => { STATE.filters = null; STATE.search = ''; redraw(); });
        modal.querySelector('.cm-app')?.addEventListener('click', (e) => { if (STATE.filters?.openMenu && !e.target.closest?.('.cm-ms-wrap')) { STATE.filters.openMenu = ''; redraw(); } else if (STATE.cloudMenuOpen && !e.target.closest?.('#tv-cm-cloud-menu-btn') && !e.target.closest?.('.cm-menu')) { STATE.cloudMenuOpen = false; redraw(); } });
        modal.querySelectorAll('[data-cm-select]').forEach((b) => { b.onclick = () => { const nxt = b.getAttribute('data-cm-select') || ''; if (nxt !== STATE.selectedKey) { clearDiffReview(); STATE.probeAbort?.abort?.(); STATE.probe = null; STATE.inspectedPartId = ''; STATE.drawerRight = ''; STATE.anomFilter = ''; STATE.cloudMenuOpen = false; STATE.partSelected.clear(); STATE.vpsInvQuery = ''; } clearTimeout(STATE.confirmDelTimer); STATE.selectedKey = nxt; STATE.confirmDelKey = ''; STATE.confirmPartId = ''; STATE.menuOpen = false; if (STATE.filters) STATE.filters.openMenu = ''; if (typeof window !== 'undefined' && window.innerWidth <= 960) STATE.leftOpen = false; redraw(); }; });
        ls?.bindShellControls?.(modal, {
            onCloseDrawer: () => { STATE.drawerRight = ''; STATE.inspectedPartId = ''; redraw(); },
            onClosePopup: () => { STATE.snapsOpen = false; redraw(); },
            onToggleLeft: () => { STATE.leftOpen = !STATE.leftOpen; redraw(); },
            onCloseLeftMobile: () => { STATE.leftOpen = false; redraw(); },
            onStepChunk: (dir) => {
                const pids = Array.from(new Set([...Object.keys(selected?.partitions || {}), ...(hfCompare?.hfOnlyParts || [])])).sort().reverse();
                const i = pids.indexOf(STATE.inspectedPartId);
                if (i >= 0 && pids[i + dir]) { STATE.inspectedPartId = pids[i + dir]; STATE.drawerRight = 'chunk'; redraw(); }
            },
        });
        modal.querySelectorAll('[data-cm-subtab]').forEach((b) => { b.onclick = () => { STATE.subtab = b.getAttribute('data-cm-subtab') || 'overview'; redraw(); }; });
        document.getElementById('tv-cm-ah-toggle')?.addEventListener('click', () => { global.TVGapAutoHeal?.setAutoHealEnabled?.(!(global.TVGapAutoHeal?.isAutoHealEnabled?.() ?? true)); redraw(); });
        modal.querySelectorAll('[data-cm-skip-hf]').forEach((chk) => { chk.onchange = () => { STATE.skipHf = Boolean(chk.checked); redraw(); }; });
        document.getElementById('tv-cm-hf-verify')?.addEventListener('click', async () => {
            if (!selected || !hfa?.fetchSymbolManifest) return;
            const k = `${selected.broker}::${bareSymOf(selected.symbol)}`;
            STATE.hfLoadingKey = k; redraw();
            const m = await hfa.fetchSymbolManifest(selected.broker, selected.symbol, null, { force: true }).catch(() => null);
            STATE.hfManMap.set(k, m || null); STATE.hfLoadingKey = '';
            const cmp = hfa.compareSeriesWithHf ? hfa.compareSeriesWithHf(selected, m) : null;
            STATE.lastResult = { ok: true, msg: `${selected.symbol} (${friendlyBrk(selected)}): ${cmp?.summaryText || 'Checked HF'}` };
            redraw();
        });
        document.getElementById('tv-cm-hf-push')?.addEventListener('click', () => {
            if (!hfCtrl?.publishToHf) return;
            const pending = STATE.hfDryRun && Number(STATE.hfDryRun.uploaded || 0) > 0;
            if (!pending) {
                runBusy('Checking verified past partitions for HF push…', async () => {
                    const out = await hfCtrl.publishToHf({ dryRun: true });
                    if (!out.ok) return { ok: false, error: out.error };
                    STATE.hfDryRun = Number(out.data?.uploaded || 0) > 0 ? out.data : null;
                    return { ok: true, warn: Boolean(STATE.hfDryRun), msg: hfCtrl.formatDryRunSummary(out.data) };
                });
            } else {
                STATE.hfDryRun = null;
                runBusy('Publishing verified past partitions to Hugging Face…', async () => {
                    const out = await hfCtrl.publishToHf({ dryRun: false });
                    if (!out.ok) return { ok: false, error: out.error };
                    STATE.hfFetchedAt = 0;
                    const sha = String(out.data?.commit_sha || '').slice(0, 8);
                    return { ok: true, msg: `Pushed ${Number(out.data?.uploaded || 0)} chunk(s) (${out.data?.total_mb || 0} MB) to HF${sha ? ` · ${sha}` : ''}` };
                });
            }
        });
        document.getElementById('tv-cm-more-btn')?.addEventListener('click', (e) => { e.stopPropagation(); STATE.menuOpen = !STATE.menuOpen; STATE.confirmAll = 0; redraw(); });
        document.getElementById('tv-cm-snaps-btn')?.addEventListener('click', () => { STATE.snapsOpen = !STATE.snapsOpen; redraw(); });
        document.getElementById('tv-cm-refresh')?.addEventListener('click', () => { STATE.menuOpen = false; STATE.confirmAll = 0; redraw(); });
        document.getElementById('tv-cm-clean-legacy')?.addEventListener('click', () => runBusy(`Removing ${legacySeries.length} unused timeframe(s)…`, () => hub?.cleanLegacyDerived ? hub.cleanLegacyDerived() : purgeLegacyNonBaseSeries(bc, items)));
        document.getElementById('tv-cm-repair-all')?.addEventListener('click', () => runBusy(`Repairing ${gapSeries.length} ticker(s)…`, async ({ signal, onProgress }) => {
            let filled = 0, bars = 0; const errs = [];
            for (let i = 0; i < gapSeries.length; i++) {
                if (signal?.aborted) return { ok: false, aborted: true };
                const g = gapSeries[i];
                onProgress({ done: i, total: gapSeries.length, bars, label: `Repairing ${g.symbol} (${i + 1}/${gapSeries.length})…` });
                const r = await fillSeriesGaps(g.broker, g.symbol, g.res, { signal, onProgress });
                filled += Number(r?.gapsFilled || 0); bars += Number(r?.totalBars || 0);
                if (r?.error) errs.push(`${g.symbol}: ${r.error}`);
            }
            return { ok: errs.length === 0, totalBars: bars, error: errs[0] || '' };
        }));
        document.getElementById('tv-cm-prune')?.addEventListener('click', () => runBusy('Cleaning expired data…', () => hub?.pruneExpired ? hub.pruneExpired(Date.now()) : bc.pruneStaleCaches(Date.now())));
        document.getElementById('tv-cm-clear-all')?.addEventListener('click', () => {
            if (!STATE.confirmAll) { STATE.confirmAll = 1; redraw(); return; }
            STATE.confirmAll = 0; STATE.menuOpen = false;
            runBusy('Clearing saved chart data (Strategy accounts kept safe)…', () => hub?.flushAll ? hub.flushAll() : bc.clearAllCaches());
        });
        global.TVStrategySnapshotUI?.bindSavedAccountsStorage?.(modal, redraw);
        if (selected) {
            const runDiffVerify = (partIds, label) => {
                if (!isBaseTF(selected.res)) { global.FyersAPI?.showToast?.('Only 1m, 1D, and 5s base timeframes can be downloaded.', 'warning', 3200); return; }
                clearDiffReview();
                runBusy(label, async ({ signal, onProgress }) => {
                    await ensureSyncDeps();
                    const isMt5 = String(selected.broker || '').toUpperCase().startsWith('MT5');
                    const target = isMt5 ? global.TVPaperHistoryPrefetch?.resolveMt5BridgeTargetForBroker?.(selected.broker, null) : null;
                    if (!isMt5 || !target || !global.TVPartitionDiff?.verifyAndMergeParts) {
                        const out = await fetchRangeForSeries(selected.broker, selected.symbol, selected.res, Math.max(0, selected.spanStartSec || nowSec - 90 * 86400), nowSec, true, { signal, onProgress });
                        return out;
                    }
                    const out = await global.TVPartitionDiff.verifyAndMergeParts({ broker: selected.broker, symbol: selected.symbol, res: selected.res, partIds, target, signal, onProgress });
                    if (out?.aborted) return { ok: false, aborted: true };
                    if (!out?.ok) return { ok: false, error: out?.error || 'Verification failed' };
                    STATE.diffReview = { key: selected.key, symbol: selected.symbol, broker: selected.broker, res: selected.res, target, expandedId: '', results: out.results || [] };
                    const conflicts = (out.results || []).filter((r) => r.status === 'has_conflicts').length;
                    const errCnt = (out.results || []).filter((r) => r.status === 'error').length;
                    const merged = (out.results || []).filter((r) => r.status === 'additive_only').reduce((s, r) => s + Number(r.added || 0), 0);
                    const sameN = (out.results || []).filter((r) => r.status === 'identical').length;
                    return {
                        ok: conflicts === 0 && errCnt === 0,
                        warn: conflicts > 0 || (errCnt > 0 && conflicts === 0),
                        barsCount: merged,
                        error: conflicts ? `${conflicts} partition(s) have differences — review below (default = Keep Existing)` : (errCnt ? `${errCnt} partition(s) failed — check report below` : ''),
                        msg: `Verified ${out.results.length} partition(s): ${sameN} identical, +${merged.toLocaleString()} added`,
                    };
                });
            };
            modal.querySelectorAll('[data-diff-toggle]').forEach((b) => { b.onclick = () => { if (STATE.diffReview) { const id = b.getAttribute('data-diff-toggle') || ''; STATE.diffReview.expandedId = STATE.diffReview.expandedId === id ? '' : id; redraw(); } }; });
            modal.querySelectorAll('[data-diff-flt]').forEach((b) => {
                b.onclick = async () => {
                    const pid = b.getAttribute('data-diff-pid'), flt = b.getAttribute('data-diff-flt') || 'all';
                    const entry = STATE.diffReview?.results?.find((r) => r.partId === pid);
                    if (!entry || !global.TVPartitionDiff?.queryDiffPage) return;
                    const pg = await global.TVPartitionDiff.queryDiffPage(entry, { filter: flt, offset: 0, limit: 25 });
                    if (pg?.ok) { entry.pageFilter = flt; entry.pageOffset = 0; entry.pageTotal = pg.total; entry.pageRows = pg.rows; }
                    else global.FyersAPI?.showToast?.(pg?.error || 'Could not filter rows', 'warning', 2500);
                    redraw();
                };
            });
            modal.querySelectorAll('[data-diff-page]').forEach((b) => {
                b.onclick = async () => {
                    const pid = b.getAttribute('data-diff-pid'), off = Number(b.getAttribute('data-diff-page') || 0);
                    const entry = STATE.diffReview?.results?.find((r) => r.partId === pid);
                    if (!entry || !global.TVPartitionDiff?.queryDiffPage) return;
                    const pg = await global.TVPartitionDiff.queryDiffPage(entry, { filter: entry.pageFilter || 'all', offset: off, limit: 25 });
                    if (pg?.ok) { entry.pageOffset = pg.offset; entry.pageTotal = pg.total; entry.pageRows = pg.rows; }
                    else global.FyersAPI?.showToast?.(pg?.error || 'Could not load page', 'warning', 2500);
                    redraw();
                };
            });
            modal.querySelectorAll('[data-diff-csv]').forEach((b) => {
                b.onclick = async () => {
                    const pid = b.getAttribute('data-diff-csv');
                    const entry = STATE.diffReview?.results?.find((r) => r.partId === pid);
                    if (!entry || !global.TVPartitionDiff?.queryDiffPage) return;
                    const pg = await global.TVPartitionDiff.queryDiffPage(entry, { filter: entry.pageFilter || 'all', offset: 0, limit: 5000 });
                    if (!pg?.ok || !pg.rows?.length) { global.FyersAPI?.showToast?.(pg?.error || 'No rows to export', 'warning', 2500); return; }
                    const csv = global.TVPartitionDiff.rowsToCsv(pg.rows);
                    const a = document.createElement('a');
                    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
                    a.download = `diff-${selected.symbol}-${pid}.csv`;
                    a.click();
                    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
                };
            });
            modal.querySelectorAll('[data-diff-act]').forEach((b) => {
                b.onclick = async () => {
                    const act = b.getAttribute('data-diff-act'), pid = b.getAttribute('data-diff-pid');
                    const entry = STATE.diffReview?.results?.find((r) => r.partId === pid);
                    if (!entry || !global.TVPartitionDiff?.resolveConflict) return;
                    const out = await global.TVPartitionDiff.resolveConflict(entry, act, STATE.diffReview.target);
                    if (out?.ok) {
                        entry.resolved = out.action;
                        if (out.bars) entry.newCount = out.bars;
                        const summary = global.TVCacheDiffReviewUI?.formatResolvedSummary ? global.TVCacheDiffReviewUI.formatResolvedSummary(entry) : out.action;
                        global.FyersAPI?.showToast?.(`${pid}: ${summary}`, out.action === 'discarded' ? 'info' : 'success', 3200);
                    }
                    else global.FyersAPI?.showToast?.(out?.error || 'Action failed', 'error', 3000);
                    redraw();
                };
            });
            document.getElementById('tv-cm-diff-discard-all')?.addEventListener('click', () => {
                if (STATE.diffReview?.results) for (const r of STATE.diffReview.results) if (r.status === 'has_conflicts' && !r.resolved) { r.stagedNewBytes = null; r.stagedOldBytes = null; r.resolved = 'discarded'; }
                global.FyersAPI?.showToast?.('Kept all existing local partitions (discarded changes)', 'info', 2500);
                redraw();
            });
            document.getElementById('tv-cm-diff-close')?.addEventListener('click', () => { clearDiffReview(); redraw(); });
            modal.querySelectorAll('[data-cm-action="fill-gaps"]').forEach((b) => { b.onclick = () => runBusy(`Repairing ${selected.symbol}…`, ({ signal, onProgress }) => fillSeriesGaps(selected.broker, selected.symbol, selected.res, { signal, onProgress })); });
            document.getElementById('tv-cm-mig-v3')?.addEventListener('click', () => runBusy(`Optimizing ${selected.symbol} (${fmtRes(selected.res)})…`, () => hub.migrateToV3(selected.broker, selected.symbol, selected.res)));
            document.getElementById('tv-cm-reset-cov')?.addEventListener('click', () => runBusy(`Re-checking last 30d gaps for ${selected.symbol}…`, () => bc.resetSeriesCoverage(selected.broker, selected.symbol, selected.res, { fromSec: nowSec - 30 * 86400, toSec: nowSec })));
            document.getElementById('tv-cm-del-cancel')?.addEventListener('click', () => { clearTimeout(STATE.confirmDelTimer); STATE.confirmDelKey = ''; redraw(); });
            document.getElementById('tv-cm-del-sel')?.addEventListener('click', () => {
                if (STATE.confirmDelKey !== selected.key) { STATE.confirmDelKey = selected.key; clearTimeout(STATE.confirmDelTimer); STATE.confirmDelTimer = setTimeout(() => { if (STATE.confirmDelKey === selected.key) { STATE.confirmDelKey = ''; if (modal.isConnected) redraw(); } }, 5000); redraw(); return; }
                clearTimeout(STATE.confirmDelTimer); STATE.confirmDelKey = ''; clearDiffReview();
                runBusy(`Deleting ${selected.symbol}…`, () => hub?.deleteSeries ? hub.deleteSeries(selected.broker, selected.symbol, selected.res) : bc.deleteSeries(selected.broker, selected.symbol, selected.res));
            });
            const parseDate = (id, eod) => { const v = document.getElementById(id)?.value; const d = v ? Date.parse(`${v}T${eod ? '23:59:59' : '00:00:00'}+05:30`) : NaN; return Number.isFinite(d) ? Math.floor(d / 1000) : 0; };
            const doManual = (force) => {
                const fSec = parseDate('tv-cm-from', false), tSec = Math.min(nowSec, parseDate('tv-cm-to', true) || nowSec);
                if (!(tSec > fSec)) return;
                if (force && global.TVPartitionPlan?.listPartitionsForRange && String(selected.broker || '').toUpperCase().startsWith('MT5') && isBaseTF(selected.res)) {
                    const pids = global.TVPartitionPlan.listPartitionsForRange(selected.res, fSec * 1000, tSec * 1000).reverse();
                    if (pids.length) { runDiffVerify(pids, `Verifying ${pids.length} partition(s) for ${selected.symbol}…`); return; }
                }
                runBusy(`${force ? 'Re-downloading' : 'Downloading'} ${selected.symbol}…`, async ({ signal, onProgress }) => {
                    const out = await fetchRangeForSeries(selected.broker, selected.symbol, selected.res, fSec, tSec, force, { signal, onProgress });
                    global.FyersAPI?.showToast?.(out.aborted ? 'Stopped' : (out.ok ? `${force ? 'Re-downloaded' : 'Downloaded'} ${Number(out.barsCount || 0).toLocaleString()} bars` : (out.error || 'Download failed')), out.ok ? 'success' : 'warning', 3200);
                    return out;
                });
            };
            document.getElementById('tv-cm-fetch-range')?.addEventListener('click', () => doManual(false));
            document.getElementById('tv-cm-force-range')?.addEventListener('click', () => doManual(true));
            const runInceptionFirstFullSync = () => runBusy(`Syncing 1D inception → 1m → HF for ${selected.symbol}…`, async ({ signal, onProgress }) => {
                const hfCur = (!STATE.skipHf && hfa?.fetchSymbolManifest) ? await hfa.fetchSymbolManifest(selected.broker, selected.symbol, signal).catch(() => null) : null;
                const local1mSib = siblings.find((x) => x.broker === selected.broker && canonRes(x.res) === '1');
                const plan = hfCtrl?.computeFullSyncPlan ? hfCtrl.computeFullSyncPlan({ hfMan: hfCur, local1mParts: local1mSib?.partitions, dailySib, fallbackStartSec: selected.spanStartSec || (nowSec - 20 * 365 * 86400), nowSec, skipHf: STATE.skipHf }) : { skipDailyFetch: false, start1mSec: dailyFirstMs > 0 ? Math.max(0, Math.floor(dailyFirstMs / 1000) - 86400) : Math.max(0, selected.spanStartSec || nowSec - 20 * 365 * 86400), hfSkippedYears: 0 };
                onProgress({ done: 0, total: 3, label: `${selected.symbol} · Step 1/3: ${plan.skipDailyFetch ? '1D already fresh & sealed on HF (skipped)' : 'syncing Daily (1D) from server inception…'}` });
                const dOut = plan.skipDailyFetch ? { ok: true, barsCount: 0, serverFirstMs: dailyFirstMs } : await fetchRangeForSeries(selected.broker, selected.symbol, 'D', 0, nowSec, false, { signal, onProgress: (p) => onProgress({ ...p, label: `1D Inception · ${p.label || selected.symbol}` }) });
                if (dOut?.aborted) return { ok: false, aborted: true };
                const mStartSec = plan.hfSkippedYears > 0 ? plan.start1mSec : (Number(dOut?.serverFirstMs || 0) > 0 ? Math.max(0, Math.floor(dOut.serverFirstMs / 1000) - 86400) : plan.start1mSec);
                onProgress({ done: 1, total: 3, bars: Number(dOut?.barsCount || 0), label: `${selected.symbol} · Step 2/3: syncing 1m from ${fmtIst(mStartSec)}${plan.hfSkippedYears ? ` (${plan.hfSkippedYears} HF yr skipped)` : ''}…` });
                const mOut = await fetchRangeForSeries(selected.broker, selected.symbol, '1', mStartSec, nowSec, false, { signal, onProgress });
                let hfNote = '';
                if (!STATE.skipHf && dOut?.ok !== false && mOut?.ok !== false && !mOut?.aborted && hfCtrl?.publishToHf) {
                    onProgress({ done: 2, total: 3, label: `${selected.symbol} · Step 3/3: checking contiguous HF publish…` });
                    const dr = await hfCtrl.publishToHf({ dryRun: true, server: selected.broker, symbol: selected.symbol, include5s: false });
                    if (dr.ok && Number(dr.data?.uploaded || 0) > 0) {
                        const pb = await hfCtrl.publishToHf({ dryRun: false, server: selected.broker, symbol: selected.symbol, include5s: false });
                        if (pb.ok) { STATE.hfFetchedAt = 0; STATE.hfManMap.delete(selHfKey); STATE.hfProbed.delete(selHfKey); hfNote = ` · HF pushed ${pb.data.uploaded} yr(s)`; }
                    }
                }
                return { ok: Boolean(dOut?.ok !== false && mOut?.ok !== false), aborted: Boolean(mOut?.aborted), barsCount: Number(dOut?.barsCount || 0) + Number(mOut?.barsCount || 0), error: mOut?.error || dOut?.error || '', msg: `Synced ${plan.skipDailyFetch ? '1D (HF cached)' : '1D'} → 1m from ${fmtIst(mStartSec)}${plan.hfSkippedYears ? ` (${plan.hfSkippedYears} HF yr skipped)` : ''} (+${Number(mOut?.barsCount || 0).toLocaleString()} bars)${hfNote}` };
            });
            hfCtrl?.bindExtraControls?.(modal, { selected, state: STATE, runBusy, fetchRangeForSeries, nowSec, onRefreshHf: () => { STATE.hfFetchedAt = 0; STATE.hfManMap.delete(selHfKey); STATE.hfProbed.delete(selHfKey); } });
            hfCtrl?.bindInventoryControls?.(modal, { selected, state: STATE, runBusy, redraw, onRefreshVps: (f) => { STATE.vpsProbed.delete(selHfKey); if (f) { hfCtrl.fetchVpsStorageStats(selected.broker, selected.symbol, true).then((vs) => { STATE.vpsStatsMap.set(selHfKey, vs || null); if (!STATE.busyMsg && modal.isConnected) redraw(); }).catch(() => {}); } } });
            gp?.bindControls?.(modal, { selected, state: STATE, redraw }); rqUi?.bindQueueControls?.(modal, { target: rqTarget, onUpdate: redraw, state: STATE, items });
            global.TVCachePartitionsView?.bindControls?.(modal, { selected, state: STATE, redraw, runBusy, runDiffVerify, hfMan: selHfMan, nowSec, fetchRangeForSeries, isMt5: String(selected.broker || '').toUpperCase().startsWith('MT5') });
            document.getElementById('tv-cm-sync-inc-full')?.addEventListener('click', runInceptionFirstFullSync);
            modal.querySelectorAll('[data-cm-preset-days]').forEach((b) => { b.onclick = () => { const days = Number(b.getAttribute('data-cm-preset-days') || 90); if (days >= 3650 && canonRes(selected.res) === '1' && String(selected.broker || '').toUpperCase().startsWith('MT5')) { runInceptionFirstFullSync(); return; } runBusy(`Downloading ${days >= 3650 ? 'MAX' : `${days}d`} for ${selected.symbol}…`, async ({ signal, onProgress }) => { const out = await fetchRangeForSeries(selected.broker, selected.symbol, selected.res, nowSec - days * 86400, nowSec, false, { signal, onProgress }); global.FyersAPI?.showToast?.(out.ok ? `Synced ${Number(out.barsCount || 0).toLocaleString()} bars` : (out.error || 'Download failed'), out.ok ? 'success' : 'warning', 3200); return out; }); }; });
            const dlOneYear = (pid, force, skipHfOvr) => {
                const bounds = global.TVPartitionPlan?.partitionBoundsMs?.(selected.res, pid);
                if (!bounds) return;
                if (force && selected.partitions?.[pid]) { runDiffVerify([pid], `Verifying ${selected.symbol} (${pid})…`); return; }
                const fSec = Math.floor(bounds.startMs / 1000), tSec = Math.min(nowSec, Math.floor((bounds.endMs - 1) / 1000));
                if (!(tSec > fSec)) return;
                STATE.confirmPartId = '';
                runBusy(`Downloading ${selected.symbol} (${pid})…`, async ({ signal, onProgress }) => {
                    const out = await fetchRangeForSeries(selected.broker, selected.symbol, selected.res, fSec, tSec, false, { signal, onProgress, onlyPartId: pid, ...(typeof skipHfOvr === 'boolean' ? { skipHf: skipHfOvr } : {}) });
                    global.FyersAPI?.showToast?.(out.aborted ? 'Stopped' : (out.ok ? `${pid}: ${Number(out.barsCount || 0).toLocaleString()} bars` : (out.error || 'Download failed')), out.ok ? 'success' : 'warning', 3200);
                    return out;
                });
            };
            modal.querySelectorAll('[data-cm-part-inspect]').forEach((b) => { b.onclick = () => { const pid = b.getAttribute('data-cm-part-inspect') || ''; if (STATE.drawerRight === 'chunk' && STATE.inspectedPartId === pid) { STATE.drawerRight = ''; STATE.inspectedPartId = ''; } else { STATE.inspectedPartId = pid; STATE.drawerRight = 'chunk'; } redraw(); }; });
            document.getElementById('tv-cm-ci-close')?.addEventListener('click', () => { STATE.inspectedPartId = ''; STATE.drawerRight = ''; redraw(); });
            modal.querySelectorAll('[data-cm-part-dl]').forEach((b) => { b.onclick = () => { const pid = b.getAttribute('data-cm-part-dl') || ''; if (pid) dlOneYear(pid, false); }; });
            modal.querySelectorAll('[data-cm-part-mt5]').forEach((b) => { b.onclick = () => { const pid = b.getAttribute('data-cm-part-mt5') || ''; if (pid) (selected.partitions?.[pid] ? runDiffVerify([pid], `Comparing ${selected.symbol} (${pid}) w/ MT5…`) : dlOneYear(pid, false, true)); }; });
            modal.querySelectorAll('[data-cm-part-verify]').forEach((b) => { b.onclick = () => { const pid = b.getAttribute('data-cm-part-verify') || ''; if (pid) runDiffVerify([pid], `Verifying ${selected.symbol} (${pid})…`); }; }); global.TVCacheSyncActions?.bindRepairQueueButtons?.(modal, { selected, redraw, onDone: redraw, hfMan: selHfMan, dailyInceptionYear });
            document.getElementById('tv-cm-year-dl')?.addEventListener('click', () => {
                const pid = String(document.getElementById('tv-cm-year-pick')?.value || '');
                if (!pid) return;
                dlOneYear(pid, Boolean(selected.partitions?.[pid]));
            });
            document.getElementById('tv-cm-diff-full')?.addEventListener('click', () => {
                const pids = Object.keys(selected.partitions || {}).sort().reverse();
                if (pids.length) runDiffVerify(pids, `Verifying all ${pids.length} partition(s) for ${selected.symbol}…`);
            });
            document.getElementById('tv-cm-missing-yrs')?.addEventListener('click', () => {
                const curYr = new Date().getUTCFullYear();
                const yrs = Object.keys(selected.partitions || {}).filter((k) => /^\d{4}$/.test(k)).map(Number);
                const incCandidates = [Number(selected.inceptionYear || 0), dailyInceptionYear, yrs.length ? Math.min(...yrs) : 0].filter((y) => y >= 1970);
                const minYr = incCandidates.length ? Math.min(...incCandidates) : curYr;
                const todo = [];
                for (let y = minYr; y <= curYr; y++) if (!selected.partitions?.[String(y)]) todo.push(String(y));
                if (!todo.length) return;
                runBusy(`Downloading ${todo.length} missing year(s) for ${selected.symbol}…`, async ({ signal, onProgress }) => {
                    let bars = 0; const errs = [];
                    for (let i = 0; i < todo.length; i++) {
                        if (signal?.aborted) return { ok: false, aborted: true, barsCount: bars };
                        const pid = todo[i], bounds = global.TVPartitionPlan?.partitionBoundsMs?.(selected.res, pid);
                        if (!bounds) continue;
                        onProgress({ done: i, total: todo.length, bars, label: `${selected.symbol} · ${pid} (${i + 1}/${todo.length})` });
                        const out = await fetchRangeForSeries(selected.broker, selected.symbol, selected.res, Math.floor(bounds.startMs / 1000), Math.min(nowSec, Math.floor((bounds.endMs - 1) / 1000)), false, { signal, onlyPartId: pid });
                        bars += Number(out?.barsCount || 0);
                        if (!out?.ok && out?.error) errs.push(`${pid}: ${out.error}`);
                    }
                    return { ok: errs.length === 0, barsCount: bars, error: errs[0] || '' };
                });
            });
        }
    }

    const renderEmbedded = (host) => render(host, global.TVFlightRecorder || { closeInspectorModal: () => {} }, { embedded: true, crashHtml: '', tabsRibbonHtml: '', sizeBtnLabel: '' });
    const open = () => global.DatasetTimingManager?.showModal ? global.DatasetTimingManager.showModal('cache') : global.TVFlightRecorder?.openInspectorModal?.('cache');
    global.TVCacheManagerUI = { render, renderEmbedded, open, clearDiffReview, parseCacheKey, fillSeriesGaps, fetchRangeForSeries, resToBaseTF, isBaseTF, getCurrentChartTarget, matchSeriesForChart, purgeLegacyNonBaseSeries };
})(typeof window !== 'undefined' ? window : globalThis);
