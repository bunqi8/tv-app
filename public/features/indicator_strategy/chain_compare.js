/**
 * Side-by-Side Chain Comparison: TV Chart vs Headless (`window.TVChainCompare`)
 * ----------------------------------------------------------------------------
 * Pure comparison math (zero DOM dependency for `node --test`) + compact
 * side-by-side table rendered inside the Paper -> `Chains` sub-tab.
 *
 * Matches chains by `(UTC trading date if daily+ else bar timestamp) + direction`
 * so TradingView's 23:05Z daily bar stamps match 00:00Z Parquet cache bars AND
 * shifted TV `chainId` numbering (`EMA1` vs `EMA42`) never creates false diffs.
 */
(function (root) {
    'use strict';

    const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

    function isDailyPlus(res) {
        const s = String(res || '').trim().toUpperCase();
        return ['D', '1D', 'D1', 'W', '1W', 'W1', 'M', '1M', '1MO', 'MN', 'MN1', 'DAY', 'WEEK', 'MONTH'].includes(s);
    }

    function chainKey(ch, dailyMode) {
        const t = Math.floor(Number(ch?.startTime || 0));
        const dir = String(ch?.direction || '').toUpperCase();
        if (dailyMode && t > 0) return `${new Date(t).toISOString().slice(0, 10)}|${dir}`;
        return `${t}|${dir}`;
    }

    function getEntryPx(ch) {
        if (!ch) return null;
        if (Number(ch.avgEntryPrice) > 0) return Number(ch.avgEntryPrice);
        const e = Array.isArray(ch.entries) && ch.entries[0];
        return e && Number(e.price) > 0 ? Number(e.price) : null;
    }

    function getExitPx(ch) {
        if (!ch || ch.status === 'OPEN') return null;
        const xs = Array.isArray(ch.exits) ? ch.exits : [];
        const last = xs.length ? xs[xs.length - 1] : null;
        return last && Number(last.price) > 0 ? Number(last.price) : null;
    }

    function getPnL(ch) {
        if (!ch) return 0;
        return Number(ch.status === 'OPEN' ? ((ch.netPnL || 0) + (ch.unrealizedPnL || 0)) : (ch.netPnL || 0));
    }

    function getRetPct(ch) {
        if (!ch) return 0;
        return Number(ch.status === 'OPEN' ? ((ch.returnPct || 0) + (ch.unrealizedReturnPct || 0)) : (ch.returnPct || 0));
    }

    function pxDiffers(a, b) {
        if (a == null && b == null) return false;
        if (a == null || b == null) return true;
        return Math.abs(a - b) > Math.max(0.01, Math.max(Math.abs(a), Math.abs(b)) * 0.0005);
    }

    function compareChains(tvChains, hlChains, opts = {}) {
        const dailyMode = Boolean(opts.dailyMode || isDailyPlus(opts.resolution));
        const tvList = (Array.isArray(tvChains) ? tvChains : []).filter(Boolean);
        const hlList = (Array.isArray(hlChains) ? hlChains : []).filter(Boolean);
        const tvMap = new Map();
        const hlMap = new Map();
        for (const c of tvList) tvMap.set(chainKey(c, dailyMode), c);
        for (const c of hlList) hlMap.set(chainKey(c, dailyMode), c);

        const allKeys = new Set([...tvMap.keys(), ...hlMap.keys()]);
        const rows = [];
        let exact = 0, drift = 0, tvOnly = 0, hlOnly = 0;
        let tvNetPnL = 0, hlNetPnL = 0;

        for (const k of allKeys) {
            const tv = tvMap.get(k) || null;
            const hl = hlMap.get(k) || null;
            if (tv) tvNetPnL += getPnL(tv);
            if (hl) hlNetPnL += getPnL(hl);
            const sortTime = Number(tv?.startTime || hl?.startTime || 0);
            const direction = String(tv?.direction || hl?.direction || '');

            if (tv && !hl) {
                tvOnly++;
                rows.push({ key: k, sortTime, direction, status: 'TV_ONLY', tv, hl: null, diffs: {} });
                continue;
            }
            if (!tv && hl) {
                hlOnly++;
                rows.push({ key: k, sortTime, direction, status: 'HL_ONLY', tv: null, hl, diffs: {} });
                continue;
            }

            const tEn = getEntryPx(tv), hEn = getEntryPx(hl);
            const tEx = getExitPx(tv), hEx = getExitPx(hl);
            const tPnl = getPnL(tv), hPnl = getPnL(hl);
            const tRet = getRetPct(tv), hRet = getRetPct(hl);
            const tLegs = `${(tv.entries || []).length}/${(tv.exits || []).length}`;
            const hLegs = `${(hl.entries || []).length}/${(hl.exits || []).length}`;
            const endDayDiff = dailyMode
                ? (String(tv.endTime ? new Date(tv.endTime).toISOString().slice(0, 10) : '') !== String(hl.endTime ? new Date(hl.endTime).toISOString().slice(0, 10) : ''))
                : (Math.abs(Number(tv.endTime || 0) - Number(hl.endTime || 0)) > 1000);
            const diffs = {
                entryPx: pxDiffers(tEn, hEn),
                exitPx: pxDiffers(tEx, hEx),
                entryDelta: (tEn != null && hEn != null) ? Number((tEn - hEn).toFixed(4)) : null,
                exitDelta: (tEx != null && hEx != null) ? Number((tEx - hEx).toFixed(4)) : null,
                pnl: Math.abs(tPnl - hPnl) > 0.02,
                pnlDelta: Number((tPnl - hPnl).toFixed(2)),
                retPct: Math.abs(tRet - hRet) > 0.05,
                legs: tLegs !== hLegs,
                status: String(tv.status || '') !== String(hl.status || ''),
                endTime: endDayDiff,
            };
            const hasDiff = diffs.entryPx || diffs.exitPx || diffs.pnl || diffs.legs || diffs.status || diffs.endTime;
            if (hasDiff) drift++; else exact++;
            rows.push({ key: k, sortTime, direction, status: hasDiff ? 'DRIFT' : 'EXACT', tv, hl, diffs });
        }

        rows.sort((a, b) => b.sortTime - a.sortTime);
        const total = Math.max(1, rows.length);
        return {
            dailyMode,
            rows,
            summary: {
                total: rows.length,
                exact,
                drift,
                tvOnly,
                hlOnly,
                tvChains: tvList.length,
                hlChains: hlList.length,
                tvNetPnL: Number(tvNetPnL.toFixed(2)),
                hlNetPnL: Number(hlNetPnL.toFixed(2)),
                pnlDelta: Number((tvNetPnL - hlNetPnL).toFixed(2)),
                matchPct: rows.length ? Number(((exact / total) * 100).toFixed(1)) : 0,
            },
        };
    }

    function simulateFromSignals(name, signals, opts) {
        const TM = root.TVStrategyTesterMath;
        const M = root.TVIndicatorStrategyMath;
        if (!TM || typeof TM.simulateSignals !== 'function' || !Array.isArray(signals) || !signals.length) return [];
        const dedup = new Map();
        for (const s of signals) {
            if (!s || !(Number(s.time) > 0)) continue;
            const k = M?.signalDedupKey ? M.signalDedupKey(s) : `${Math.floor(Number(s.time))}|${String(s.action || '').toUpperCase()}|${s.tag || ''}`;
            if (!dedup.has(k)) dedup.set(k, s);
        }
        const clean = Array.from(dedup.values()).sort((a, b) => a.time - b.time);
        const sim = TM.simulateSignals(String(name || 'Compare'), clean, {
            allowConcurrentChains: Boolean(opts?.allowConcurrentChains),
            maxConcurrentChains: Number(opts?.maxConcurrentChains || 0),
            symbol: opts?.symbol || '',
            contractSize: Number(opts?.contractSize || 0),
            initialCapital: Math.max(10, Number(opts?.initialCapital || 100000)),
            fixedLots: Math.max(0.0001, Number(opts?.fixedLots || 0.01)),
            commissionPerLot: Math.max(0, Number(opts?.commissionPerLot || 0)),
            rangePreset: opts?.rangePreset || 'default',
            isLiveEnd: true,
        });
        return [...(sim?.openChains || []), ...(sim?.closedChains || [])];
    }

    const fmtPx = (v) => (v == null || !Number.isFinite(v)) ? '—' : Number(v).toFixed(2);
    const fmtDiffChips = (row, curSym) => {
        if (row.status === 'TV_ONLY') return '<span style="color:#1d4ed8;font-weight:600;">Missing in HL</span>';
        if (row.status === 'HL_ONLY') return '<span style="color:#0f766e;font-weight:600;">Missing in TV</span>';
        if (row.status === 'EXACT') return '<span style="color:#047857;">—</span>';
        const d = row.diffs || {};
        const out = [];
        if (d.entryPx && d.entryDelta != null) out.push(`En ${d.entryDelta >= 0 ? '+' : ''}${d.entryDelta}`);
        if (d.exitPx && d.exitDelta != null) out.push(`Ex ${d.exitDelta >= 0 ? '+' : ''}${d.exitDelta}`);
        if (d.pnl) out.push(`PnL ${d.pnlDelta >= 0 ? '+' : '−'}${curSym}${Math.abs(d.pnlDelta).toFixed(2)}`);
        if (d.legs) out.push('Legs');
        if (d.endTime) out.push('ExitDate');
        if (d.status) out.push('Status');
        return `<span style="color:#b45309;font-weight:600;">${esc(out.join(' · ') || 'Diff')}</span>`;
    };

    function renderSideBySide(container, ctx) {
        const { stratName, tvSignals, hlSignals, res, curSym, fmtTime, simOpts, filter, page, overlapOnly, onFilter, onPage, onToggleOverlap, onRunHeadless } = ctx;
        const { onInspectChain } = ctx;
        const tvChains = simulateFromSignals(stratName, tvSignals, simOpts);
        let hlChains = simulateFromSignals(stratName, hlSignals, simOpts);
        const dailyMode = isDailyPlus(res);
        const useOverlap = Boolean(overlapOnly && tvChains.length > 0 && hlChains.length > 0);
        if (useOverlap) {
            let minT = Infinity, maxT = -Infinity;
            for (const c of tvChains) {
                const st = Number(c.startTime || 0);
                const en = Number(c.endTime || c.startTime || 0);
                if (st > 0 && st < minT) minT = st;
                if (en > maxT) maxT = en;
            }
            const pad = dailyMode ? 86400000 : 60000;
            if (minT < Infinity) hlChains = hlChains.filter((c) => Number(c.startTime || 0) >= minT - pad && Number(c.startTime || 0) <= maxT + pad);
        }
        const cmp = compareChains(tvChains, hlChains, { resolution: res });
        const s = cmp.summary;
        const curFilter = filter || 'all';
        const filtered = cmp.rows.filter((r) => {
            if (curFilter === 'diffs') return r.status !== 'EXACT';
            if (curFilter === 'exact') return r.status === 'EXACT';
            if (curFilter === 'tv_only') return r.status === 'TV_ONLY';
            if (curFilter === 'hl_only') return r.status === 'HL_ONLY';
            return true;
        });
        const PAGE = 100;
        const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE));
        const curPage = Math.max(0, Math.min(totalPages - 1, Number(page || 0)));
        const slice = filtered.slice(curPage * PAGE, (curPage + 1) * PAGE);
        const fmtPnl = (n) => `${n >= 0 ? (n > 0 ? '+' : '') : '−'}${curSym}${Math.abs(Number(n || 0)).toFixed(2)}`;
        const badgeHtml = (st) => {
            if (st === 'EXACT') return '<span class="tv-pst-badge" style="background:rgba(5,150,105,.12);color:#047857;">EXACT</span>';
            if (st === 'DRIFT') return '<span class="tv-pst-badge" style="background:rgba(217,119,6,.14);color:#b45309;">DRIFT</span>';
            if (st === 'TV_ONLY') return '<span class="tv-pst-badge" style="background:rgba(37,99,235,.12);color:#1d4ed8;">TV ONLY</span>';
            return '<span class="tv-pst-badge" style="background:rgba(15,118,110,.12);color:#0f766e;">HL ONLY</span>';
        };
        const fbtn = (id, lbl) => `<button type="button" class="tv-pst-btn ${curFilter === id ? 'active' : ''}" data-cc-flt="${id}">${lbl}</button>`;
        const cellStyle = (flag) => flag ? 'background:rgba(217,119,6,.10);color:#92400e;font-weight:700;' : '';

        const bodyHtml = slice.length ? slice.map((r, idxInSlice) => {
            const tv = r.tv, hl = r.hl, d = r.diffs || {};
            const tvSpan = tv ? `${esc(fmtTime(tv.startTime))} → ${tv.status === 'OPEN' ? 'Open' : esc(fmtTime(tv.endTime))}` : '—';
            const hlSpan = hl ? `${esc(fmtTime(hl.startTime))} → ${hl.status === 'OPEN' ? 'Open' : esc(fmtTime(hl.endTime))}` : '—';
            const tvPx = tv ? `${fmtPx(getEntryPx(tv))} → ${tv.status === 'OPEN' ? '—' : fmtPx(getExitPx(tv))}` : '—';
            const hlPx = hl ? `${fmtPx(getEntryPx(hl))} → ${hl.status === 'OPEN' ? '—' : fmtPx(getExitPx(hl))}` : '—';
            const tvLegs = tv ? `${(tv.entries || []).length}/${(tv.exits || []).length}` : '—';
            const hlLegs = hl ? `${(hl.entries || []).length}/${(hl.exits || []).length}` : '—';
            const tvPnl = tv ? fmtPnl(getPnL(tv)) : '—';
            const hlPnl = hl ? fmtPnl(getPnL(hl)) : '—';
            const tvRet = tv ? `${getRetPct(tv).toFixed(2)}%` : '—';
            const hlRet = hl ? `${getRetPct(hl).toFixed(2)}%` : '—';
            return `<tr>
                <td>${badgeHtml(r.status)}</td>
                <td><span class="tv-pst-badge ${r.direction === 'LONG' ? 'tv-pst-long' : 'tv-pst-short'}">${esc(r.direction)}</span></td>
                <td style="border-left:2px solid #cbd5e1;">${tv ? `<b>#${tv.chainNumber}</b> <span style="color:#64748b;">${esc(tv.chainId)}</span>` : '—'}</td>
                <td style="${cellStyle(d.endTime)}">${tvSpan}</td>
                <td style="${cellStyle(d.entryPx || d.exitPx)}">${tvPx}</td>
                <td style="${cellStyle(d.legs)}">${tvLegs}</td>
                <td style="font-weight:700;${cellStyle(d.pnl)}">${tvPnl} <span style="font-weight:400;color:#64748b;">(${tvRet})</span></td>
                <td style="border-left:2px solid #cbd5e1;">${hl ? `<b>#${hl.chainNumber}</b> <span style="color:#64748b;">${esc(hl.chainId)}</span>` : '—'}</td>
                <td style="${cellStyle(d.endTime)}">${hlSpan}</td>
                <td style="${cellStyle(d.entryPx || d.exitPx)}">${hlPx}</td>
                <td style="${cellStyle(d.legs)}">${hlLegs}</td>
                <td style="font-weight:700;${cellStyle(d.pnl)}">${hlPnl} <span style="font-weight:400;color:#64748b;">(${hlRet})</span></td>
                <td style="border-left:2px solid #cbd5e1;">${fmtDiffChips(r, curSym)}${onInspectChain ? ` <button type="button" class="tv-pst-btn" data-cc-chart="${curPage * PAGE + idxInSlice}" style="margin-left:4px;height:20px;padding:0 6px;font-size:10px;">Chart</button>` : ''}</td>
            </tr>`;
        }).join('') : `<tr><td colspan="13" style="text-align:center;color:#64748b;padding:24px;">${s.total === 0 ? 'No TV or Headless chains yet — run <b>⟳ Run All</b> (HL) and/or <b>Record TV Chunks</b> (TV Chart).' : 'No chains match this filter.'}</td></tr>`;

        container.innerHTML = `
            <div class="tv-pst-bar" style="padding:6px 8px;border:1px solid #e2e8f0;border-radius:7px;background:#f8fafc;">
                <div class="tv-pst-grp">
                    <span class="tv-pst-pill" style="color:${s.matchPct >= 99.9 && s.total > 0 ? '#047857' : '#b45309'};">Match ${s.matchPct}%</span>
                    <span class="tv-pst-pill" style="color:#047857;">Exact ${s.exact}</span>
                    <span class="tv-pst-pill" style="color:#b45309;">Drift ${s.drift}</span>
                    <span class="tv-pst-pill" style="color:#1d4ed8;">TV Only ${s.tvOnly}</span>
                    <span class="tv-pst-pill" style="color:#0f766e;">HL Only ${s.hlOnly}</span>
                    <span class="tv-pst-pill">TV ${fmtPnl(s.tvNetPnL)} vs HL ${fmtPnl(s.hlNetPnL)} (Δ ${fmtPnl(s.pnlDelta)})</span>
                </div>
                <div class="tv-pst-grp">
                    ${fbtn('all', `All (${s.total})`)}${fbtn('diffs', `Diffs (${s.drift + s.tvOnly + s.hlOnly})`)}${fbtn('exact', 'Exact')}${fbtn('tv_only', 'TV Only')}${fbtn('hl_only', 'HL Only')}
                    ${onToggleOverlap && tvChains.length > 0 ? `<button type="button" class="tv-pst-btn ${useOverlap ? 'active' : ''}" data-cc-ovl="1" title="Compare only over the same time window as your TV Chart chains">${useOverlap ? 'Window: Overlap' : 'Window: Full HL'}</button>` : ''}
                    ${onRunHeadless ? `<button type="button" class="tv-pst-btn" data-cc-run-hl="1" style="color:#0f766e;border-color:rgba(15,118,110,.45);" title="Run Headless strictly for comparison (keeps TV Chart Only & Paper account untouched)">${s.hlChains > 0 ? '⟳ Refresh HL' : '⟳ Run HL Snapshot'}</button>` : ''}
                </div>
            </div>
            <div style="overflow-x:auto;">
                <table class="tv-pst-tbl" style="font-size:10.5px;">
                    <thead>
                        <tr>
                            <th rowspan="2">Match</th><th rowspan="2">Side</th>
                            <th colspan="5" style="border-left:2px solid #cbd5e1;color:#1d4ed8;text-align:center;">TV Chart (Recorded / Live · ${s.tvChains} chains)</th>
                            <th colspan="5" style="border-left:2px solid #cbd5e1;color:#0f766e;text-align:center;">Headless Internal (${s.hlChains} chains)</th>
                            <th rowspan="2" style="border-left:2px solid #cbd5e1;">Δ Diff</th>
                        </tr>
                        <tr>
                            <th style="border-left:2px solid #cbd5e1;">Chain</th><th>Start → End</th><th>Entry → Exit</th><th>Legs</th><th>Net P&amp;L (Ret%)</th>
                            <th style="border-left:2px solid #cbd5e1;">Chain</th><th>Start → End</th><th>Entry → Exit</th><th>Legs</th><th>Net P&amp;L (Ret%)</th>
                        </tr>
                    </thead>
                    <tbody>${bodyHtml}</tbody>
                </table>
            </div>
            ${totalPages > 1 ? `<div class="tv-pst-bar" style="margin-top:8px;margin-bottom:0;"><span style="color:#64748b;">Page ${curPage + 1} / ${totalPages} (${filtered.length} chains)</span><div class="tv-pst-grp"><button type="button" class="tv-pst-btn" data-cc-pg="-1" ${curPage <= 0 ? 'disabled' : ''}>← Prev</button><button type="button" class="tv-pst-btn" data-cc-pg="1" ${curPage >= totalPages - 1 ? 'disabled' : ''}>Next →</button></div></div>` : ''}
        `;
        container.querySelectorAll('[data-cc-flt]').forEach((b) => b.onclick = () => onFilter?.(b.getAttribute('data-cc-flt')));
        container.querySelectorAll('[data-cc-pg]').forEach((b) => b.onclick = () => onPage?.(curPage + Number(b.getAttribute('data-cc-pg'))));
        container.querySelectorAll('[data-cc-chart]').forEach((b) => b.onclick = (e) => { e.stopPropagation(); onInspectChain?.(filtered, Number(b.getAttribute('data-cc-chart'))); });
        container.querySelector('[data-cc-ovl]')?.addEventListener('click', () => onToggleOverlap?.(!useOverlap));
        container.querySelector('[data-cc-run-hl]')?.addEventListener('click', (e) => {
            const btn = e.currentTarget;
            if (btn) { btn.disabled = true; btn.textContent = 'Running HL…'; }
            onRunHeadless?.();
        });
        return cmp;
    }

    const api = { isDailyPlus, chainKey, compareChains, simulateFromSignals, renderSideBySide };
    if (root) root.TVChainCompare = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
