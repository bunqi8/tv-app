/**
 * Bar Cache & Gap Manager UI (features/cache_manager/ui.js)
 * ---------------------------------------------------------------------------
 * Clear diagnostics & manual control over IndexedDB bar caches:
 *   - Base-TF architecture: 1m (Intraday), 1D (Daily+ permanent), 5S (30d rolling cap)
 *   - Flexible active chart matching (handles exchange prefix & TV converted TFs)
 *   - Displays gap health, API efficiency/overlap audit, TTL expiry, and manual range controls
 */
(function (global) {
    'use strict';

    const STATE = { selectedKey: '', filter: 'all', search: '', busyMsg: '', confirmAll: 0 };
    const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const canonRes = (res) => { const s = String(res || '1').trim().toUpperCase(); return s === '1D' ? 'D' : s; };

    function resToBaseTF(res) {
        const r = canonRes(res);
        if (r === '1S' || r.endsWith('T')) return r;
        if (r.endsWith('S')) return '5S';
        if (r === 'D' || r.endsWith('D') || r.endsWith('W') || r.endsWith('M')) return 'D';
        return /^\d+$/.test(r) ? '1' : r;
    }

    function isBaseTF(res) {
        const r = canonRes(res);
        return r === '1' || r === 'D' || r === '5S' || r === '1S' || r.endsWith('T');
    }

    function fmtRes(res) {
        const r = canonRes(res);
        if (r === 'D') return '1D';
        if (r.endsWith('S') || r.endsWith('W') || r.endsWith('M') || r.endsWith('T')) return r;
        const m = Number(r);
        return (Number.isFinite(m) && m > 0) ? (m >= 60 && m % 60 === 0 ? `${m / 60}h` : `${m}m`) : r;
    }

    function fmtIst(sec, withTime = false) {
        if (!sec || !Number.isFinite(Number(sec))) return '—';
        try {
            const opts = withTime
                ? { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }
                : { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: '2-digit' };
            return new Date(Number(sec) * 1000).toLocaleString('en-IN', opts);
        } catch (_) { return new Date(Number(sec) * 1000).toISOString().slice(0, withTime ? 16 : 10); }
    }

    function fmtDur(sec) {
        const s = Math.max(0, Math.round(Number(sec || 0)));
        if (s >= 86400 * 365) return `${(s / (86400 * 365)).toFixed(1)}y`;
        if (s >= 86400) return `${Math.round(s / 86400)}d`;
        if (s >= 3600) return `${Math.round(s / 3600)}h`;
        return `${Math.max(1, Math.round(s / 60))}m`;
    }

    function fmtBytes(b) {
        const n = Number(b || 0);
        if (n >= 1048576) return `${(n / 1048576).toFixed(2)} MB`;
        return n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`;
    }

    const fmtCodec = (c) => (!c || c === 'none') ? 'raw' : (c === 'parquet_zstd_7' ? 'zstd lvl-7' : (c === 'tvpq_gzip' ? 'gzip binary' : c));
    const REASON_LABELS = { initial_load: 'Initial Load', initial: 'Initial Load', scroll_back: 'Scroll Back', gap_fill: 'Gap Fill', bg_fill: 'Auto Preload', bg_extend: 'Auto Preload', live_tail: 'Live Tail', manual: 'Manual Fetch', force_refresh: 'Force Refresh' };
    const SPAN_NOTE_LABELS = { full_1y: 'Full 1y window', full_20y: 'Full 20y window', full_30d: 'Full 30d window', gap_fill: 'Bounded gap fill (<1y)', live_tail: 'Live tail check (<1y)', prev_covered_bound: 'Bounded by cache (<1y)', data_api_cap_90d: 'Data API cap (90d intraday)', data_api_cap_95d: 'Data API cap (95d)', data_api_cap_28d: 'Data API cap (28d seconds)', data_api_cap_360d: 'Data API cap (360d daily)', shrunk_100d: 'Retried 100d (API limit)', expired_fno_cap: 'Expired F&O window', manual: 'Manual range', force_refresh: 'Force refresh' };
    const fmtReason = (r) => REASON_LABELS[String(r || 'auto').toLowerCase()] || String(r || 'auto').replace(/_/g, ' ');
    const fmtSpanNote = (n) => SPAN_NOTE_LABELS[String(n || '')] || (n ? String(n).replace(/_/g, ' ') : '');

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
        const want = raw.startsWith('MT5@') ? raw.slice(4).replace(/[^A-Z0-9]+/g, '') : '';
        if (global.TVRangeCacheMath?.findMt5AccountIdForBroker) return global.TVRangeCacheMath.findMt5AccountIdForBroker(list, raw);
        if (!want) return list[0]?.id || null;
        const hits = list.filter((a) => a?.id && String(a.server || a.broker || '').toUpperCase().replace(/[^A-Z0-9]+/g, '') === want);
        return (hits.find((a) => a.connected !== false) || hits[0])?.id || null;
    }

    async function fillSeriesGaps(broker, symbol, res) {
        if (global.TVCacheHub?.fillGaps) {
            const out = await global.TVCacheHub.fillGaps(broker, symbol, res, { manual: true });
            return { gapsFound: out?.total || 0, gapsFilled: out?.filled || 0, error: out?.error || '' };
        }
        const bc = global.TVBarCache;
        if (!bc) return { gapsFound: 0, gapsFilled: 0 };
        const rep = bc.getSeriesReport ? bc.getSeriesReport(await bc.getMeta(broker, symbol, res)) : null;
        const raw = [...(rep?.internalGaps || []), ...(rep?.failedSpans || [])].filter((g) => g && g.to > g.from).sort((a, b) => a.from - b.from);
        const todos = [];
        for (const g of raw) {
            const prev = todos[todos.length - 1];
            if (prev && g.from <= prev.to) prev.to = Math.max(prev.to, g.to);
            else todos.push({ from: g.from, to: g.to });
        }
        const isMt5 = String(broker || '').toUpperCase().startsWith('MT5');
        const mt5AccId = isMt5 ? findMt5AccId(broker) : null;
        if (isMt5 && String(broker || '').includes('@') && !mt5AccId) return { gapsFound: todos.length, gapsFilled: 0, error: `MT5 account for ${broker} is not connected` };
        let filled = 0;
        for (const g of todos.reverse()) {
            if (isMt5) {
                if (!global.MT5API?.fetchBars) return { gapsFound: todos.length, gapsFilled: filled, error: 'MT5 API not connected' };
                const bars = await global.MT5API.fetchBars(symbol, res, g.from, g.to, 50000, mt5AccId, { noCacheFallback: true });
                if (Array.isArray(bars)) filled++;
            } else if (global.FyersAPI?.getDeepHistory) {
                const r = await global.FyersAPI.getDeepHistory(symbol, res, g.from, g.to, 'gap_fill');
                if (!r?.hadError) filled++;
            }
        }
        return { gapsFound: todos.length, gapsFilled: filled };
    }

    async function fetchRangeForSeries(broker, symbol, res, fromSec, toSec, forceRefresh = false) {
        const bc = global.TVBarCache;
        if (!bc || !(toSec > fromSec)) return { ok: false };
        const isMt5 = String(broker || '').toUpperCase().startsWith('MT5');
        const mt5AccId = isMt5 ? findMt5AccId(broker) : null;
        if (isMt5 && String(broker || '').includes('@') && !mt5AccId) return { ok: false, error: `MT5 account for ${broker} is not connected` };
        if (forceRefresh && bc.resetSeriesCoverage) await bc.resetSeriesCoverage(broker, symbol, res, { fromSec, toSec });
        if (isMt5) {
            if (!global.MT5API?.fetchBars) return { ok: false, error: 'MT5 API not connected' };
            const bars = await global.MT5API.fetchBars(symbol, res, fromSec, toSec, 50000, mt5AccId, { noCacheFallback: forceRefresh });
            return { ok: Array.isArray(bars), barsCount: bars?.length || 0 };
        }
        if (global.FyersAPI?.getDeepHistory) {
            const r = await global.FyersAPI.getDeepHistory(symbol, res, fromSec, toSec, forceRefresh ? 'force_refresh' : 'manual');
            return { ok: !r?.hadError, barsCount: r?.data?.length || 0 };
        }
        return { ok: false };
    }

    async function purgeLegacyNonBaseSeries(bc, items) {
        const targets = (items || []).filter((x) => !isBaseTF(x.res));
        for (const t of targets) await bc.deleteSeries(t.broker, t.symbol, t.res);
        return targets.length;
    }

    function formatCallOutcome(c) {
        if (!c.ok) return { cls: 'err', text: c.completeness === 'json_truncated' ? 'JSON Truncated' : `Failed${c.status ? ` (HTTP ${c.status})` : ''}`, sub: c.error || 'retry pending' };
        if (c.outcome === 'end_reached' || c.completeness === 'end_reached') return { cls: 'info', text: 'Server Start Reached', sub: 'No older data exists' };
        if (c.outcome === 'no_data_200' || c.completeness === 'no_data') return { cls: 'ok', text: 'Empty Span (200 OK)', sub: 'Verified closed/holiday' };
        if (c.completeness === 'truncated') {
            const gotSpan = c.gotFromSec && c.gotToSec ? fmtDur(c.gotToSec - c.gotFromSec) : '?';
            return { cls: 'warn', text: `Truncated (${gotSpan} / ${fmtDur(c.reqSec)})`, sub: 'API stopped early' };
        }
        if (c.coverageState === 'duplicate') {
            return c.reason === 'force_refresh'
                ? { cls: 'info', text: 'Force Refreshed', sub: `${c.bars.toLocaleString()} bars` }
                : { cls: 'err', text: 'Duplicate (100% Wasted)', sub: 'Already in DB' };
        }
        if (c.coverageState === 'partial') return { cls: 'warn', text: `Full · ${c.overlapPct}% overlap`, sub: `+${fmtDur(c.newSec)} new` };
        return { cls: 'ok', text: 'Full · New (100%)', sub: `+${fmtDur(c.reqSec)} cached` };
    }

    const retentionLabel = (it) => it.ttlInfo?.pinnedByPaper ? `Pinned · ${it.ttlInfo.label}` : (it.tier === 'daily' ? 'Permanent (never expires)' : (it.tier === 'seconds' ? `30d cap · ${it.ttlInfo?.label || '30d left'}` : `7d idle · ${it.ttlInfo?.label || '7d left'}`));
    function healthInfo(it) {
        const g = (it.internalGaps || []).length, f = (it.failedSpans || []).length;
        if (g || f) return { cls: 'warn', label: [g && `${g} Gap${g > 1 ? 's' : ''}`, f && `${f} Failed`].filter(Boolean).join(' · ') };
        return (!it.barCount && !it.ranges?.length) ? { cls: 'mut', label: 'Empty' } : { cls: 'ok', label: it.isEndReached ? 'Complete (All History)' : 'Gapless' };
    }

    const CSS = `<style>
        .tv-cm-wrap{display:flex;flex-direction:column;flex:1 1 auto;min-height:0;overflow:hidden;font-size:11.5px;}
        .tv-cm-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;}
        .tv-cm-tool{padding:8px 12px;background:var(--fr-sub);border-bottom:1px solid var(--fr-bd);flex-shrink:0;}
        .tv-cm-scroll{flex:1 1 auto;overflow-y:auto;padding:10px 12px;display:flex;flex-direction:column;gap:10px;}
        .tv-cm-card{border:1px solid var(--fr-bd);border-radius:8px;background:var(--fr-sub);padding:10px 12px;display:flex;flex-direction:column;gap:9px;}
        .tv-cm-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px;}
        .tv-cm-kpi{background:var(--fr-bg);border:1px solid var(--fr-bd);border-radius:6px;padding:7px 9px;display:flex;flex-direction:column;gap:2px;}
        .tv-cm-kl{font-size:9.5px;text-transform:uppercase;letter-spacing:0.04em;color:var(--fr-mut);font-weight:700;}
        .tv-cm-kv{font-size:12px;font-weight:700;color:var(--fr-fg);}
        .tv-cm-ks{font-size:10px;color:var(--fr-mut);line-height:1.3;}
        .tv-cm-p{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:999px;font-size:10.5px;font-weight:600;background:var(--fr-bg);border:1px solid var(--fr-bd);color:var(--fr-fg);}
        .tv-cm-p.ok{color:var(--fr-ok);border-color:rgba(5,150,105,0.3);background:rgba(5,150,105,0.08);}
        .tv-cm-p.warn{color:var(--fr-warn);border-color:rgba(217,119,6,0.35);background:rgba(217,119,6,0.10);}
        .tv-cm-p.err{color:var(--fr-err);border-color:rgba(220,38,38,0.35);background:rgba(220,38,38,0.09);}
        .tv-cm-p.info{color:var(--fr-acc);border-color:rgba(37,99,235,0.3);background:rgba(37,99,235,0.08);}
        .tv-cm-p.mut{color:var(--fr-mut);}
        .tv-cm-inp{padding:3px 7px;border:1px solid var(--fr-bds);border-radius:5px;background:var(--fr-bg);color:var(--fr-fg);font-size:11px;}
        .tv-cm-tw{border:1px solid var(--fr-bd);border-radius:8px;overflow:auto;background:var(--fr-bg);}
        .tv-cm-t{width:100%;border-collapse:collapse;font-size:11px;}
        .tv-cm-t th{position:sticky;top:0;background:var(--fr-sub);padding:6px 9px;text-align:left;font-size:10px;font-weight:700;color:var(--fr-mut);border-bottom:1px solid var(--fr-bd);white-space:nowrap;}
        .tv-cm-t td{padding:6px 9px;border-bottom:1px solid var(--fr-bd);vertical-align:middle;}
        .tv-cm-t tr.cm-row{cursor:pointer;}.tv-cm-t tr.cm-row:hover{background:var(--fr-hov);}.tv-cm-t tr.cm-row.active{background:rgba(37,99,235,0.09);}
        .tv-cm-calls{max-height:175px;overflow:auto;border:1px solid var(--fr-bd);border-radius:6px;background:var(--fr-bg);}
    </style>`;

    async function render(modal, fr, ctx) {
        const bc = global.TVBarCache;
        const hub = global.TVCacheHub;
        const items = hub?.listUnifiedSeries ? await hub.listUnifiedSeries() : (bc ? await bc.listAllCaches() : []);
        const target = getCurrentChartTarget();
        const chartMatch = matchSeriesForChart(items, target);
        if (!STATE.selectedKey || !items.some((x) => x.key === STATE.selectedKey)) {
            STATE.selectedKey = chartMatch ? chartMatch.key : (items[0]?.key || '');
        }
        const selected = items.find((x) => x.key === STATE.selectedKey) || null;
        const totalBars = items.reduce((s, x) => s + x.barCount, 0);
        const totalBytes = items.reduce((s, x) => s + x.compressedBytes, 0);
        const gapSeries = items.filter((x) => x.internalGaps.length || x.failedSpans.length);
        const legacySeries = items.filter((x) => !isBaseTF(x.res));
        const legacyBytes = legacySeries.reduce((s, x) => s + x.compressedBytes, 0);
        const totalDups = items.reduce((s, x) => s + Number(x.wasteStats?.duplicateCalls || 0), 0);

        const q = STATE.search.trim().toLowerCase();
        const filtered = items.filter((x) => {
            if (STATE.filter === 'issues' && !x.internalGaps.length && !x.failedSpans.length) return false;
            if (STATE.filter === 'legacy' && isBaseTF(x.res)) return false;
            if (STATE.filter === 'fyers' && !String(x.broker || '').toUpperCase().startsWith('FYERS')) return false;
            if (STATE.filter === 'mt5' && !String(x.broker || '').toUpperCase().startsWith('MT5')) return false;
            if (STATE.filter === 'v3' && x.engine !== 'v3') return false;
            if (STATE.filter === 'current' && target.bareSymbol && !(x.symbol === target.fullSymbol || x.symbol === target.bareSymbol || x.symbol.endsWith(`:${target.bareSymbol}`))) return false;
            if ((STATE.filter === 'intraday' || STATE.filter === 'daily' || STATE.filter === 'seconds') && x.tier !== STATE.filter) return false;
            return !q || `${x.symbol} ${x.broker} ${x.res} ${fmtRes(x.res)}`.toLowerCase().includes(q);
        });

        const nowSec = Math.floor(Date.now() / 1000);
        const toDateVal = (sec) => new Date(sec * 1000).toISOString().slice(0, 10);
        const defFrom = toDateVal(selected?.spanStartSec || nowSec - 90 * 86400);
        const defTo = toDateVal(selected?.spanEndSec || nowSec);
        const chartPill = target.bareSymbol
            ? `<span class="tv-cm-p info">Chart: ${esc(target.fullSymbol || target.bareSymbol)} (${esc(fmtRes(target.chartRes))}${target.baseRes !== target.chartRes ? ` → Base ${esc(fmtRes(target.baseRes))}` : ''})</span>`
            : '';

        const renderInspector = (sel) => {
            if (!sel) return `<div class="tv-cm-card"><div style="color:var(--fr-mut);text-align:center;padding:12px;">No cached series yet. Load a chart in live or replay mode to populate IndexedDB (only <strong>1m</strong>, <strong>1D</strong>, and <strong>5S</strong> base bars are saved).</div></div>`;
            const h = healthInfo(sel), ws = sel.wasteStats || {}, totalReq = Number(ws.totalReqSec || 0);
            const dupPct = totalReq > 0 ? Math.min(100, Math.round((Number(ws.totalOverlapSec || 0) / totalReq) * 100)) : 0;
            const spanDays = sel.spanStartSec && sel.spanEndSec ? fmtDur(sel.spanEndSec - sel.spanStartSec) : '0d';
            const todos = [...sel.internalGaps, ...sel.failedSpans];
            const legacyTag = !isBaseTF(sel.res) ? `<span class="tv-cm-p warn">Legacy TF · TV converts from ${sel.tier === 'daily' ? '1D' : (sel.tier === 'seconds' ? '5S' : '1m')}</span>` : '';
            const gapAlert = todos.length ? `<div class="tv-cm-bar" style="padding:6px 9px;border-radius:6px;background:rgba(217,119,6,0.10);border:1px solid rgba(217,119,6,0.3);">
                <span style="color:var(--fr-warn);font-weight:600;">${sel.internalGaps.length} gap${sel.internalGaps.length === 1 ? '' : 's'}, ${sel.failedSpans.length} failed — ${esc(fmtIst(todos[0].from))} → ${esc(fmtIst(todos[0].to))} (${fmtDur(todos[0].to - todos[0].from)})</span>
                <button type="button" data-cm-action="fill-gaps" class="fr-btn-pri">Fill ${todos.length} Now</button>
            </div>` : '';
            const callsHtml = sel.callHistory?.length ? `<div class="tv-cm-calls"><table class="tv-cm-t">
                <thead><tr><th>Time (IST)</th><th>Trigger &amp; Source</th><th>Chart Asked → API Asked</th><th>Received Range &amp; Size</th><th>Completeness &amp; Efficiency</th></tr></thead>
                <tbody>${sel.callHistory.slice(0, 12).map((c) => {
                    const out = formatCallOutcome(c);
                    const chartAsk = c.tvFromSec && c.tvToSec ? `<div style="font-size:10px;color:var(--fr-mut);">Chart: ${esc(fmtIst(c.tvFromSec))} → ${esc(fmtIst(c.tvToSec))} (${fmtDur(c.tvToSec - c.tvFromSec)})</div>` : '';
                    const noteLbl = fmtSpanNote(c.spanNote);
                    const notePill = noteLbl ? `<span class="tv-cm-p ${c.spanNote?.startsWith('full_') ? 'ok' : (c.spanNote?.startsWith('data_api_cap_') ? 'warn' : 'mut')}" style="font-size:9.5px;padding:1px 6px;margin-top:2px;">${esc(noteLbl)}</span>` : '';
                    const fbBadge = c.fallbackFrom ? `<div style="font-size:9.5px;color:var(--fr-warn);margin-top:2px;">Fallback: ${esc(c.fallbackFrom)}</div>` : '';
                    const gotRange = c.gotFromSec && c.gotToSec ? `<div>${esc(fmtIst(c.gotFromSec))} → ${esc(fmtIst(c.gotToSec))} <span style="color:var(--fr-mut);">(${fmtDur(c.gotToSec - c.gotFromSec)})</span></div>` : '<div style="color:var(--fr-mut);">—</div>';
                    const sizeSub = `${Number(c.bars || 0).toLocaleString()} bars${c.rawBytes ? ` · ${fmtBytes(c.rawBytes)}` : ''}`;
                    return `<tr><td style="white-space:nowrap;color:var(--fr-mut);">${esc(fmtIst(Math.floor((c.atMs || 0) / 1000), true))}</td>
                        <td><strong>${esc(fmtReason(c.reason))}</strong>${c.endpoint ? ` <span style="color:var(--fr-mut);">· ${esc(c.endpoint)}</span>` : ''}${fbBadge}</td>
                        <td style="white-space:nowrap;">${chartAsk}<div>API: <strong>${esc(fmtIst(c.fromSec))} → ${esc(fmtIst(c.toSec))}</strong> <span style="color:var(--fr-mut);">(${fmtDur(c.reqSec)})</span></div>${notePill}</td>
                        <td style="white-space:nowrap;">${gotRange}<div style="font-size:10px;color:var(--fr-mut);">${sizeSub}</div></td>
                        <td><span class="tv-cm-p ${out.cls}">${esc(out.text)}</span><div style="color:var(--fr-mut);font-size:10px;margin-top:1px;">${esc(out.sub)}</div></td></tr>`;
                }).join('')}</tbody></table></div>` : `<div style="font-size:10.5px;color:var(--fr-mut);">No API requests recorded this session (loaded cleanly from IndexedDB).</div>`;

            return `<div class="tv-cm-card">
                <div class="tv-cm-bar">
                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                        <strong style="font-size:13px;">${esc(sel.symbol)}</strong>
                        <span class="tv-cm-p">${esc(sel.broker)} · ${esc(fmtRes(sel.res))}</span>
                        <span class="tv-cm-p ${h.cls}">${esc(h.label)}</span>${legacyTag}
                    </div>
                    <div style="display:flex;gap:5px;flex-wrap:wrap;">
                        <button id="tv-cm-fill-gaps" data-cm-action="fill-gaps" type="button" class="${todos.length ? 'fr-btn-pri' : 'fr-btn-sm'}">Fill Gaps (${todos.length})</button>
                        ${(isBaseTF(sel.res) && sel.engine !== 'v3' && sel.barCount >= 1000 && global.TVCacheHub?.migrateToV3) ? `<button id="tv-cm-mig-v3" type="button" class="fr-btn-pri" title="Non-destructively split into v3 OPFS/IDB partitions (1m yearly, 1D forever, 5S 30d, 1T daily)">→ v3 ${esc(sel.policy === 'yearly' ? 'Yearly' : (sel.policy === 'rolling_30d' ? '30d' : (sel.policy === 'daily' ? 'Daily' : 'Single')))}</button>` : ''}
                        <button id="tv-cm-reset-cov" type="button" class="fr-btn-sm" title="Keep bars but clear range flags so next load re-checks gaps">Reset Flags</button>
                        <button id="tv-cm-del-sel" type="button" class="fr-btn-sm" style="color:var(--fr-err);">Delete</button>
                    </div>
                </div>
                <div class="tv-cm-kpis">
                    <div class="tv-cm-kpi"><span class="tv-cm-kl">Cached Window</span><span class="tv-cm-kv">${sel.spanStartSec ? `${esc(fmtIst(sel.spanStartSec))} → ${esc(fmtIst(sel.spanEndSec))}` : 'None'}</span><span class="tv-cm-ks">${spanDays} span · ${sel.ranges.length} block${sel.ranges.length === 1 ? '' : 's'}</span></div>
                    <div class="tv-cm-kpi"><span class="tv-cm-kl">Integrity &amp; Server Limit</span><span class="tv-cm-kv">${sel.internalGaps.length} Gaps · ${sel.failedSpans.length} Failed</span><span class="tv-cm-ks">${sel.isEndReached ? 'Earliest server history reached' : 'Older history available on scroll'}</span></div>
                    <div class="tv-cm-kpi"><span class="tv-cm-kl">Storage &amp; Expiry</span><span class="tv-cm-kv">${sel.barCount.toLocaleString()} bars · ${fmtBytes(sel.compressedBytes)}</span><span class="tv-cm-ks">${esc(fmtCodec(sel.codec))} · ${esc(retentionLabel(sel))}</span></div>
                    <div class="tv-cm-kpi"><span class="tv-cm-kl">API Efficiency</span><span class="tv-cm-kv">${ws.totalCalls || 0} calls · ${ws.duplicateCalls || 0} duplicate</span><span class="tv-cm-ks">${ws.totalCalls ? `${dupPct}% overlapped (${ws.newCalls || 0} new, ${ws.partialCalls || 0} partial)` : 'Zero wasted requests'}</span></div>
                </div>
                ${gapAlert}
                <div class="tv-cm-bar">
                    <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                        <span style="color:var(--fr-mut);font-weight:600;">Manual Range:</span>
                        <input id="tv-cm-from" type="date" class="tv-cm-inp" value="${defFrom}" /><span style="color:var(--fr-mut);">→</span><input id="tv-cm-to" type="date" class="tv-cm-inp" value="${defTo}" />
                        <button id="tv-cm-fetch-range" type="button" class="fr-btn-sm">Fetch Missing</button>
                        <button id="tv-cm-force-range" type="button" class="fr-btn-sm">Force Refetch</button>
                    </div>
                    <div style="display:flex;align-items:center;gap:4px;"><span style="color:var(--fr-mut);font-size:10px;">Backfill:</span>
                        <button type="button" class="fr-btn-sm" data-cm-preset-days="90">+3M</button>
                        <button type="button" class="fr-btn-sm" data-cm-preset-days="365">+1Y</button>
                        <button type="button" class="fr-btn-sm" data-cm-preset-days="1825">+5Y</button>
                    </div>
                </div>${callsHtml}
            </div>`;
        };

        const rowsHtml = filtered.length ? filtered.map((it) => {
            const h = healthInfo(it), ws = it.wasteStats || {}, todos = it.internalGaps.length + it.failedSpans.length;
            const tfBadge = isBaseTF(it.res) ? `<span class="tv-cm-p info">${esc(fmtRes(it.res))}</span>` : `<span class="tv-cm-p warn">${esc(fmtRes(it.res))} (Legacy)</span>`;
            const engBadge = it.engine === 'v3'
                ? ` <span class="tv-cm-p ok" style="font-size:9.5px;padding:1px 5px;" title="${esc(it.policyLabel || 'v3')}">${esc(String(it.storage || 'opfs').toUpperCase())} v3${it.v3?.partCount ? ` · ${it.v3.partCount}p` : ''}</span>`
                : (it.engine === 'v2+delta' ? ` <span class="tv-cm-p info" style="font-size:9.5px;padding:1px 5px;">+${Number(it.deltaBars || 0).toLocaleString()} Δ</span>` : '');
            return `<tr class="cm-row ${it.key === STATE.selectedKey ? 'active' : ''}" data-cm-select="${esc(it.key)}">
                <td><div style="font-weight:700;">${esc(it.symbol)}</div><div style="font-size:10px;color:var(--fr-mut);">${esc(it.broker)} · ${esc(it.tier)}</div></td>
                <td>${tfBadge}${engBadge}<div style="font-size:10px;color:var(--fr-mut);margin-top:2px;">${esc(retentionLabel(it))}</div></td>
                <td style="white-space:nowrap;">${it.spanStartSec ? `${esc(fmtIst(it.spanStartSec))} → ${esc(fmtIst(it.spanEndSec))}` : '—'}<div style="font-size:10px;color:var(--fr-mut);">${it.spanStartSec ? fmtDur(it.spanEndSec - it.spanStartSec) : ''}</div></td>
                <td style="white-space:nowrap;"><strong>${it.barCount.toLocaleString()}</strong> <span style="color:var(--fr-mut);">bars</span><div style="font-size:10px;color:var(--fr-mut);">${fmtBytes(it.compressedBytes)} · ${esc(fmtCodec(it.codec))}</div></td>
                <td><span class="tv-cm-p ${h.cls}">${esc(h.label)}</span></td>
                <td style="white-space:nowrap;">${ws.totalCalls ? `${ws.totalCalls} calls · <strong style="color:${ws.duplicateCalls ? 'var(--fr-err)' : 'var(--fr-ok)'};">${ws.duplicateCalls} dup</strong>` : '<span style="color:var(--fr-mut);">cached</span>'}</td>
                <td style="white-space:nowrap;text-align:right;" onclick="event.stopPropagation()">${todos ? `<button type="button" class="fr-btn-pri" data-cm-fill="${esc(it.key)}">Fill</button> ` : ''}<button type="button" class="fr-btn-sm" style="color:var(--fr-err);" data-cm-del="${esc(it.key)}">Del</button></td>
            </tr>`;
        }).join('') : `<tr><td colspan="7" style="padding:18px;text-align:center;color:var(--fr-mut);">No cached tickers match current filter.</td></tr>`;

        const ahOn = global.TVGapAutoHeal?.isAutoHealEnabled ? global.TVGapAutoHeal.isAutoHealEnabled() : true;
        const hdHtml = ctx.embedded ? '' : `<div class="fr-hd"><span>Cache &amp; Gap Manager — Unified v3 Engine</span><div style="display:flex;gap:6px;"><button id="tv-fr-btn-size-mode" type="button" class="fr-btn-sm">${ctx.sizeBtnLabel}</button><button id="tv-fr-btn-close-inspector" type="button" class="fr-btn-sm">Close</button></div></div>${ctx.crashHtml || ''}${ctx.tabsRibbonHtml}`;
        modal.innerHTML = `${CSS}${hdHtml}<div class="tv-cm-wrap">
            <div class="tv-cm-tool tv-cm-bar">
                <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
                    <span class="tv-cm-p">${items.length} Series</span>
                    <span class="tv-cm-p">${totalBars.toLocaleString()} Bars · ${fmtBytes(totalBytes)}</span>
                    <span class="tv-cm-p ${gapSeries.length ? 'warn' : 'ok'}">${gapSeries.length ? `${gapSeries.length} With Gaps` : 'All Gapless ✓'}</span>
                    ${totalDups ? `<span class="tv-cm-p err">${totalDups} Dup Calls</span>` : ''}${chartPill}
                </div>
                <div style="display:flex;gap:5px;flex-wrap:wrap;">
                    <button id="tv-cm-ah-toggle" type="button" class="tv-cm-p ${ahOn ? 'ok' : ''}" style="cursor:pointer;">Auto-Heal: ${ahOn ? 'ON' : 'OFF'}</button>
                    <button id="tv-cm-refresh" type="button" class="fr-btn-sm">↻ Refresh</button>
                    ${legacySeries.length ? `<button id="tv-cm-clean-legacy" type="button" class="fr-btn-pri">Clean ${legacySeries.length} Legacy TF (${fmtBytes(legacyBytes)})</button>` : ''}
                    <button id="tv-cm-prune" type="button" class="fr-btn-sm">Prune Expired</button>
                    <button id="tv-cm-clear-all" type="button" class="fr-btn-sm" style="color:var(--fr-err);">${STATE.confirmAll ? 'Confirm Flush All?' : 'Flush DB'}</button>
                </div>
            </div>
            ${STATE.busyMsg ? `<div style="padding:5px 12px;background:rgba(37,99,235,0.10);color:var(--fr-acc);font-weight:600;border-bottom:1px solid var(--fr-bd);flex-shrink:0;">⏳ ${esc(STATE.busyMsg)}</div>` : ''}
            <div class="tv-cm-scroll">${renderInspector(selected)}
                <div class="tv-cm-bar">
                    <div style="display:flex;gap:5px;flex-wrap:wrap;">
                        ${[['all', `All (${items.length})`], ['current', 'Active Chart'], ['fyers', 'FYERS'], ['mt5', 'MT5'], ['v3', 'v3 OPFS'], ['issues', `Gaps/Failed (${gapSeries.length})`], ...(legacySeries.length ? [['legacy', `Legacy (${legacySeries.length})`]] : []), ['intraday', '1m Yearly'], ['daily', '1D Forever'], ['seconds', '5S (30d)']].map(([k, l]) =>
                            `<button type="button" class="fr-chip ${STATE.filter === k ? 'active' : ''}" data-cm-filter="${k}">${l}</button>`).join('')}
                    </div>
                    <input id="tv-cm-search" type="text" class="tv-cm-inp" value="${esc(STATE.search)}" placeholder="Search symbol, broker, TF…" style="width:190px;" />
                </div>
                <div class="tv-cm-tw"><table class="tv-cm-t">
                    <thead><tr><th>Ticker</th><th>Base TF &amp; Retention</th><th>Cached Window</th><th>Bars &amp; Size</th><th>Integrity</th><th>API Audit</th><th style="text-align:right;">Actions</th></tr></thead>
                    <tbody>${rowsHtml}</tbody></table></div>
                ${global.TVStrategySnapshotUI?.renderSavedAccountsStorageHtml ? global.TVStrategySnapshotUI.renderSavedAccountsStorageHtml() : ''}
            </div></div>`;

        const redraw = () => render(modal, fr, ctx);
        const runBusy = async (label, fn) => { STATE.busyMsg = label; await redraw(); try { await fn(); } finally { STATE.busyMsg = ''; await redraw(); } };
        modal.querySelectorAll('[data-fr-view]').forEach((b) => { b.onclick = () => ctx.onTabSwitch && ctx.onTabSwitch(b.getAttribute('data-fr-view')); });
        document.getElementById('tv-fr-btn-close-inspector')?.addEventListener('click', () => fr.closeInspectorModal());
        document.getElementById('tv-fr-btn-size-mode')?.addEventListener('click', () => ctx.onCycleSize && ctx.onCycleSize());
        const searchEl = document.getElementById('tv-cm-search');
        if (searchEl) searchEl.oninput = () => { STATE.search = searchEl.value; redraw(); };
        modal.querySelectorAll('[data-cm-filter]').forEach((b) => { b.onclick = () => { STATE.filter = b.getAttribute('data-cm-filter') || 'all'; redraw(); }; });
        modal.querySelectorAll('[data-cm-select]').forEach((b) => { b.onclick = () => { STATE.selectedKey = b.getAttribute('data-cm-select') || ''; redraw(); }; });
        const parseKey = (k) => parseCacheKey(k, items);
        modal.querySelectorAll('[data-cm-fill]').forEach((b) => { b.onclick = () => { const t = parseKey(b.getAttribute('data-cm-fill')); runBusy(`Filling gaps for ${t.symbol} (${fmtRes(t.res)})…`, () => fillSeriesGaps(t.broker, t.symbol, t.res)); }; });
        modal.querySelectorAll('[data-cm-del]').forEach((b) => { b.onclick = () => { const t = parseKey(b.getAttribute('data-cm-del')); runBusy(`Deleting ${t.symbol} (${fmtRes(t.res)})…`, () => hub?.deleteSeries ? hub.deleteSeries(t.broker, t.symbol, t.res) : bc.deleteSeries(t.broker, t.symbol, t.res)); }; });
        document.getElementById('tv-cm-ah-toggle')?.addEventListener('click', () => { global.TVGapAutoHeal?.setAutoHealEnabled?.(!(global.TVGapAutoHeal?.isAutoHealEnabled?.() ?? true)); redraw(); });
        document.getElementById('tv-cm-refresh')?.addEventListener('click', () => { STATE.confirmAll = 0; redraw(); });
        document.getElementById('tv-cm-clean-legacy')?.addEventListener('click', () => runBusy(`Removing ${legacySeries.length} legacy non-base TF caches…`, () => hub?.cleanLegacyDerived ? hub.cleanLegacyDerived() : purgeLegacyNonBaseSeries(bc, items)));
        document.getElementById('tv-cm-prune')?.addEventListener('click', () => runBusy('Pruning expired (>7d unused / >30d 5S/1T) caches…', () => hub?.pruneExpired ? hub.pruneExpired(Date.now()) : bc.pruneStaleCaches(Date.now())));
        document.getElementById('tv-cm-clear-all')?.addEventListener('click', () => {
            if (!STATE.confirmAll) { STATE.confirmAll = 1; redraw(); return; }
            STATE.confirmAll = 0; runBusy('Flushing bar cache (Saved Strategy Accounts kept safe)…', () => hub?.flushAll ? hub.flushAll() : bc.clearAllCaches());
        });
        global.TVStrategySnapshotUI?.bindSavedAccountsStorage?.(modal, redraw);
        if (selected) {
            modal.querySelectorAll('[data-cm-action="fill-gaps"]').forEach((b) => { b.onclick = () => runBusy(`Filling gaps for ${selected.symbol}…`, () => fillSeriesGaps(selected.broker, selected.symbol, selected.res)); });
            document.getElementById('tv-cm-mig-v3')?.addEventListener('click', () => runBusy(`Migrating ${selected.symbol} (${fmtRes(selected.res)}) to v3 OPFS partitions…`, () => hub.migrateToV3(selected.broker, selected.symbol, selected.res)));
            document.getElementById('tv-cm-reset-cov')?.addEventListener('click', () => runBusy(`Resetting range flags for ${selected.symbol}…`, () => bc.resetSeriesCoverage(selected.broker, selected.symbol, selected.res)));
            document.getElementById('tv-cm-del-sel')?.addEventListener('click', () => runBusy(`Deleting ${selected.symbol}…`, () => hub?.deleteSeries ? hub.deleteSeries(selected.broker, selected.symbol, selected.res) : bc.deleteSeries(selected.broker, selected.symbol, selected.res)));
            const parseDate = (id, eod) => { const v = document.getElementById(id)?.value; const d = v ? Date.parse(`${v}T${eod ? '23:59:59' : '00:00:00'}+05:30`) : NaN; return Number.isFinite(d) ? Math.floor(d / 1000) : 0; };
            const doManual = (force) => { const fSec = parseDate('tv-cm-from', false), tSec = Math.min(nowSec, parseDate('tv-cm-to', true) || nowSec); if (tSec > fSec) runBusy(`${force ? 'Force-refreshing' : 'Fetching'} ${selected.symbol}…`, () => fetchRangeForSeries(selected.broker, selected.symbol, selected.res, fSec, tSec, force)); };
            document.getElementById('tv-cm-fetch-range')?.addEventListener('click', () => doManual(false));
            document.getElementById('tv-cm-force-range')?.addEventListener('click', () => doManual(true));
            modal.querySelectorAll('[data-cm-preset-days]').forEach((b) => { b.onclick = () => { const days = Number(b.getAttribute('data-cm-preset-days') || 90); runBusy(`Backfilling +${days}d for ${selected.symbol} (${fmtRes(selected.res)})…`, () => fetchRangeForSeries(selected.broker, selected.symbol, selected.res, nowSec - days * 86400, nowSec, false)); }; });
        }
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
    const renderEmbedded = (host) => render(host, global.TVFlightRecorder || { closeInspectorModal: () => {} }, { embedded: true, crashHtml: '', tabsRibbonHtml: '', sizeBtnLabel: '' });
    const open = () => {
        if (global.DatasetTimingManager?.showModal) return global.DatasetTimingManager.showModal('cache');
        return global.TVFlightRecorder?.openInspectorModal?.('cache');
    };
    global.TVCacheManagerUI = { render, renderEmbedded, open, parseCacheKey, fillSeriesGaps, fetchRangeForSeries, resToBaseTF, isBaseTF, getCurrentChartTarget, matchSeriesForChart, purgeLegacyNonBaseSeries };
})(typeof window !== 'undefined' ? window : globalThis);
