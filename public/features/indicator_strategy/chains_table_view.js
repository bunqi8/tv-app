/**
 * Unified Chains Table View (Filter · Start/Close/Overlap Date · KPIs · CSV · Pagination)
 * --------------------------------------------------------------------------------------
 * Shares `TVBrokerUIKit` pagination/CSV, `TVBrokerPanel` calendar popover, and dark/light
 * theme tokens across desktop & mobile with zero wasted chrome.
 */
(function (root) {
    'use strict';

    const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
    const num2 = (v) => (Number.isFinite(Number(v)) ? Number(v).toFixed(2) : '');
    const CAL_SVG = '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="3" width="12" height="11" rx="2"/><path d="M5 1.8v2.4M11 1.8v2.4M2 6.5h12"/></svg>';
    const CHEV_SVG = '<svg viewBox="0 0 16 16" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg>';

    function resolveOutcome(c) {
        if (!c) return 'CLOSED';
        if (c.status === 'OPEN') return (c.waitingReentry || !(Number(c.openQty) > 0)) ? 'WAIT' : 'OPEN';
        const tag = String(c.outcomeTag || c.exitReason || (Array.isArray(c.exits) && c.exits.length ? (c.exits[c.exits.length - 1].reason || c.exits[c.exits.length - 1].tag || '') : '') || '').toUpperCase();
        if (tag.includes('BE')) return 'BE';
        if (tag.includes('TP')) return 'TP';
        if (tag.includes('SL')) return 'SL';
        return 'CLOSED';
    }

    function matchesDateBounds(c, fromDate, toDate, dateField = 'start') {
        if (!fromDate && !toDate) return true;
        if (!c) return false;
        const fromMs = fromDate ? Date.parse(`${fromDate}T00:00:00+05:30`) : -Infinity;
        const toMs = toDate ? Date.parse(`${toDate}T23:59:59.999+05:30`) : Infinity;
        if (!Number.isFinite(fromMs) && fromDate) return true;
        if (!Number.isFinite(toMs) && toDate) return true;
        const startMs = Number(c.startTime || c.openTime || 0);
        const endMs = c.status === 'OPEN' ? Date.now() : Number(c.endTime || c.closeTime || startMs || 0);
        if (!(startMs > 0) && !(endMs > 0)) return false;
        if (dateField === 'close') {
            const ref = c.status === 'OPEN' ? startMs : (endMs || startMs);
            return ref >= fromMs && ref <= toMs;
        }
        if (dateField === 'overlap') {
            const s = startMs || endMs;
            const e = endMs || startMs;
            return s <= toMs && e >= fromMs;
        }
        // Default: 'start' — shows strictly chains that OPENED inside the selected range
        const s = startMs || endMs;
        return s >= fromMs && s <= toMs;
    }

    function filterChains(chains, opts = {}) {
        const list = Array.isArray(chains) ? chains : [];
        const q = String(opts.search || '').trim().toLowerCase();
        const st = String(opts.statusFilter || 'all').toLowerCase();
        const dateMatchFn = typeof opts.dateMatchFn === 'function' ? opts.dateMatchFn : null;
        const out = [];
        for (let i = 0; i < list.length; i++) {
            const c = list[i];
            if (!c) continue;
            if (dateMatchFn && !dateMatchFn(c)) continue;
            const dir = String(c.direction || '').toUpperCase();
            const isOpen = c.status === 'OPEN';
            const outcome = resolveOutcome(c);
            if (st === 'open' && !isOpen) continue;
            if (st === 'closed' && isOpen) continue;
            if (st === 'tp' && outcome !== 'TP') continue;
            if (st === 'sl' && outcome !== 'SL') continue;
            if (st === 'be' && outcome !== 'BE') continue;
            if (st === 'long' && dir !== 'LONG') continue;
            if (st === 'short' && dir !== 'SHORT') continue;
            if (q) {
                const dispNum = `#${list.length - i}`;
                const hay = `${dispNum} ${c.chainId || ''} ${dir} ${c.status || ''} ${outcome}`.toLowerCase();
                if (!hay.includes(q)) continue;
            }
            out.push({ chain: c, dispNum: list.length - i, outcome });
        }
        return out;
    }

    function computeFilteredStats(entries) {
        let net = 0, fees = 0, closed = 0, wins = 0, open = 0;
        const counts = { all: 0, open: 0, closed: 0, tp: 0, sl: 0, be: 0 };
        for (let i = 0; i < entries.length; i++) {
            const e = entries[i], c = e.chain;
            const isOpen = c.status === 'OPEN';
            counts.all += 1;
            if (isOpen) { counts.open += 1; open += 1; } else { counts.closed += 1; closed += 1; }
            if (e.outcome === 'TP') counts.tp += 1;
            else if (e.outcome === 'SL') counts.sl += 1;
            else if (e.outcome === 'BE') counts.be += 1;
            const p = isOpen ? (Number(c.netPnL || 0) + Number(c.unrealizedPnL || 0)) : Number(c.netPnL || 0);
            const f = Number(c.feesTotal ?? (Number(c.spreadCost || 0) + Number(c.slippageCost || 0) + Number(c.commissionTotal || 0) + Number(c.swapTotal || 0)));
            net += p; fees += f;
            if (!isOpen && p > 0) wins += 1;
        }
        return { net, fees, closed, open, wins, winRate: closed > 0 ? (wins / closed) * 100 : 0, counts };
    }

    const CSV_HEADERS = [
        'Chain #', 'Chain ID', 'Side', 'Status', 'Outcome', 'Start', 'End',
        'Legs In', 'Legs Out', 'SL', 'TP', 'BE Trigger',
        'Trade Gross PnL', 'Spread Cost', 'Slippage Cost', 'Commission',
        'Swap Cost', 'Swap Nights', 'Total Fees', 'Net PnL', 'Return %',
    ];

    function buildChainsCsvRows(entries, fmtTimeFn) {
        const fmt = typeof fmtTimeFn === 'function' ? fmtTimeFn : ((ms) => (ms > 0 ? new Date(Number(ms)).toISOString() : ''));
        return (Array.isArray(entries) ? entries : []).map((e) => {
            const c = e.chain || e;
            const isOpen = c.status === 'OPEN';
            const net = isOpen ? (Number(c.netPnL || 0) + Number(c.unrealizedPnL || 0)) : Number(c.netPnL || 0);
            const ret = isOpen ? (Number(c.returnPct || 0) + Number(c.unrealizedReturnPct || 0)) : Number(c.returnPct || 0);
            const fees = Number(c.feesTotal ?? (Number(c.spreadCost || 0) + Number(c.slippageCost || 0) + Number(c.commissionTotal || 0) + Number(c.swapTotal || 0)));
            const gross = Number(c.rawGrossPnL !== undefined ? c.rawGrossPnL : (net + fees));
            return [
                e.dispNum ?? '', c.chainId || '', c.direction || '', isOpen ? 'OPEN' : 'CLOSED',
                e.outcome || resolveOutcome(c), fmt(c.startTime), isOpen ? 'OPEN' : fmt(c.endTime),
                (c.entries || []).length, (c.exits || []).length,
                c.sl > 0 ? num2(c.sl) : '', c.tp > 0 ? num2(c.tp) : '', c.beTrigger > 0 ? num2(c.beTrigger) : '',
                num2(gross), num2(c.spreadCost || 0), num2(c.slippageCost || 0), num2(c.commissionTotal || 0),
                num2(c.swapTotal || 0), Number(c.swapNights || 0), num2(fees), num2(net), num2(ret),
            ];
        });
    }

    const COMPARE_CSV_HEADERS = [
        'Match', 'Side', 'TV Chain', 'TV Start', 'TV End', 'TV Legs', 'TV Net PnL',
        'HL Chain', 'HL Start', 'HL End', 'HL Legs', 'HL Net PnL', 'Diff',
    ];

    function buildCompareCsvRows(rows, fmtTimeFn) {
        const fmt = typeof fmtTimeFn === 'function' ? fmtTimeFn : ((ms) => (ms > 0 ? new Date(Number(ms)).toISOString() : ''));
        return (Array.isArray(rows) ? rows : []).map((r) => {
            const tv = r.tv, hl = r.hl, d = r.diffs || {};
            const diffKeys = Object.keys(d).filter((k) => d[k]).join(';');
            return [
                r.status || '', r.direction || '',
                tv ? `#${tv.chainNumber} ${tv.chainId || ''}` : '', tv ? fmt(tv.startTime) : '', tv ? (tv.status === 'OPEN' ? 'OPEN' : fmt(tv.endTime)) : '', tv ? `${(tv.entries || []).length}/${(tv.exits || []).length}` : '', tv ? num2(tv.netPnL ?? tv.pnl ?? 0) : '',
                hl ? `#${hl.chainNumber} ${hl.chainId || ''}` : '', hl ? fmt(hl.startTime) : '', hl ? (hl.status === 'OPEN' ? 'OPEN' : fmt(hl.endTime)) : '', hl ? `${(hl.entries || []).length}/${(hl.exits || []).length}` : '', hl ? num2(hl.netPnL ?? hl.pnl ?? 0) : '',
                diffKeys,
            ];
        });
    }

    function renderFilterBarHtml(opts = {}) {
        const t = opts.theme || {};
        const bg = t.bg || '#ffffff', sub = t.subBg || '#f8fafc', brd = t.border || '#cbd5e1';
        const txt = t.text || '#0f172a', mut = t.muted || '#64748b', acc = t.accent || '#2563eb';
        const isDark = Boolean(t.isDark);
        const actCss = `background:${isDark ? acc : '#131722'};color:#fff;border-color:transparent;font-weight:700;`;
        const defCss = `background:transparent;color:${txt};border-color:transparent;font-weight:600;`;
        const curSt = String(opts.statusFilter || 'all');
        const dateActive = Boolean(opts.dateActive);
        const dateLabel = String(opts.dateLabel || 'All Dates');
        const dateField = String(opts.dateField || 'start');
        const counts = opts.counts || null;
        const csvSvg = root.TVBrokerUIKit?.SVG?.csv || '';
        const pills = [
            ['all', 'All'], ['open', 'Open'], ['closed', 'Closed'],
            ['tp', 'TP'], ['sl', 'SL'], ['be', 'BE'],
        ].map(([id, lbl]) => {
            const c = counts && Number(counts[id] || 0) > 0 ? `<span style="opacity:${curSt === id ? '.8' : '.55'};font-size:9.5px;margin-left:2px;">${counts[id]}</span>` : '';
            return `<button type="button" class="tv-ctv-st" data-ctv-st="${id}" style="height:24px;padding:0 9px;border:0;border-radius:5px;cursor:pointer;font-size:10.5px;display:inline-flex;align-items:center;white-space:nowrap;font-variant-numeric:tabular-nums;${curSt === id ? actCss : defCss}">${lbl}${c}</button>`;
        }).join('');

        return `
            <div class="tv-ctv-bar" style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px 10px;padding:6px 8px;border:1px solid ${brd};border-radius:8px;margin-bottom:7px;background:${sub};">
                <div style="display:inline-flex;align-items:center;flex-wrap:wrap;gap:6px;">
                    <span style="display:inline-flex;align-items:center;padding:2px;border:1px solid ${brd};border-radius:7px;background:${bg};gap:1px;">${pills}</span>
                    <span style="display:inline-flex;align-items:center;border:1px solid ${dateActive ? acc : brd};border-radius:7px;overflow:hidden;background:${dateActive ? (isDark ? 'rgba(41,98,255,0.22)' : 'rgba(41,98,255,0.08)') : bg};">
                        <button type="button" class="tv-ctv-date-btn" style="height:26px;padding:0 9px;border:0;background:transparent;color:${dateActive ? acc : txt};font-size:10.5px;font-weight:600;cursor:pointer;display:inline-flex;align-items:center;gap:5px;white-space:nowrap;" title="Filter chains by Date Range (shared with History &amp; P&amp;L)">${CAL_SVG}<span>${esc(dateLabel)}</span>${CHEV_SVG}</button>
                        <select class="tv-ctv-date-field" aria-label="Date filter basis" title="Which timestamp must fall in the selected date range" style="height:26px;padding:0 6px;border:0;border-left:1px solid ${dateActive ? `${acc}55` : brd};background:transparent;color:${dateActive ? acc : mut};font-size:10px;font-weight:700;cursor:pointer;outline:none;">
                            <option value="start"${dateField === 'start' ? ' selected' : ''}>Start</option>
                            <option value="close"${dateField === 'close' ? ' selected' : ''}>Close</option>
                            <option value="overlap"${dateField === 'overlap' ? ' selected' : ''}>Active</option>
                        </select>
                    </span>
                </div>
                <div style="display:inline-flex;align-items:center;flex-wrap:wrap;gap:6px;">
                    <div style="position:relative;display:inline-flex;align-items:center;">
                        <input type="text" class="tv-ctv-search" value="${esc(opts.search || '')}" placeholder="Search ID / side / outcome…" style="height:28px;width:185px;padding:0 ${opts.search ? '22px' : '9px'} 0 9px;border-radius:7px;border:1px solid ${opts.search ? acc : brd};background:${bg};color:${txt};font-size:11px;outline:none;box-sizing:border-box;" />
                        ${opts.search ? `<button type="button" class="tv-ctv-search-clr" title="Clear search" style="position:absolute;right:5px;border:0;background:transparent;color:${mut};cursor:pointer;font-size:11px;line-height:1;padding:2px;">✕</button>` : ''}
                    </div>
                    <button type="button" class="tv-ctv-csv" style="height:28px;padding:0 10px;border-radius:7px;border:1px solid ${brd};background:${bg};color:${txt};font-size:10.5px;font-weight:600;cursor:pointer;display:inline-flex;align-items:center;gap:4px;white-space:nowrap;" title="Download all ${Number(opts.filteredCount || 0)} filtered chain(s) as itemized CSV">${csvSvg}<span>CSV</span></button>
                </div>
            </div>
        `;
    }

    function renderSingleChains(cBody, ctx) {
        const kit = root.TVBrokerUIKit;
        const theme = ctx.theme || {};
        const bg = theme.bg || '#ffffff', sub = theme.subBg || '#f8fafc', brd = theme.border || '#e2e8f0';
        const txt = theme.text || '#0f172a', mut = theme.muted || '#64748b';
        const isDark = Boolean(theme.isDark);
        // Compute date-scoped list first so pill counts (All/Open/Closed/TP/SL/BE) reflect the active date range!
        const dateScoped = filterChains(ctx.allChains, { dateMatchFn: ctx.dateMatchFn });
        const stats = computeFilteredStats(dateScoped);
        const filtered = filterChains(ctx.allChains, {
            search: ctx.search, statusFilter: ctx.statusFilter, dateMatchFn: ctx.dateMatchFn,
        });
        const fStats = (ctx.search || (ctx.statusFilter && ctx.statusFilter !== 'all')) ? computeFilteredStats(filtered) : stats;
        const pg = kit?.paginate
            ? kit.paginate(filtered, ctx.page, ctx.pageSize)
            : { rows: filtered.slice(0, 100), total: filtered.length, page: 1, pageSize: 100, totalPages: 1, start: 0, end: Math.min(filtered.length, 100) };
        const curSym = ctx.curSym || '$';
        const fmtPnl = (n) => `${n >= 0 ? (n > 0 ? '+' : '') : '−'}${curSym}${Math.abs(Number(n || 0)).toFixed(2)}`;
        const pagerHtml = kit?.renderPaginationHtml ? kit.renderPaginationHtml('chains', pg, theme) : '';
        const thCss = `color:${mut};border-bottom:1px solid ${brd};background:${sub};padding:6px 9px;`;
        const tdCss = `border-bottom:1px solid ${isDark ? 'rgba(148,163,184,0.12)' : '#eef2f6'};color:${txt};padding:6px 9px;`;
        const kpiColor = fStats.net >= 0 ? (isDark ? '#34d399' : '#047857') : (isDark ? '#f87171' : '#b91c1c');
        const totalAll = ctx.allChains.length;
        const scopeWord = ctx.dateActive ? (ctx.dateField === 'close' ? 'by close' : (ctx.dateField === 'overlap' ? 'active' : 'by start')) : '';
        const kpiBar = `<div style="display:flex;align-items:center;flex-wrap:wrap;gap:6px 14px;padding:0 2px 6px;font-size:10.5px;color:${mut};font-variant-numeric:tabular-nums;">`
            + `<span>Showing <b style="color:${txt};">${filtered.length.toLocaleString()}</b>${filtered.length !== totalAll ? ` / ${totalAll.toLocaleString()}` : ''}${scopeWord ? ` <span style="opacity:.75;">(${scopeWord})</span>` : ''}</span>`
            + `<span>Net <b style="color:${kpiColor};">${fmtPnl(fStats.net)}</b></span>`
            + `<span>Win Rate <b style="color:${txt};">${fStats.winRate.toFixed(1)}%</b> <span style="opacity:.7;">(${fStats.wins}/${fStats.closed})</span></span>`
            + (fStats.fees > 0 ? `<span>Fees <b style="color:#d97706;">−${curSym}${fStats.fees.toFixed(2)}</b></span>` : '')
            + (fStats.open > 0 ? `<span>Open <b style="color:${isDark ? '#34d399' : '#047857'};">${fStats.open}</b></span>` : '')
            + `</div>`;

        cBody.innerHTML = `
            ${renderFilterBarHtml({
                theme, statusFilter: ctx.statusFilter, search: ctx.search,
                dateActive: ctx.dateActive, dateLabel: ctx.dateLabel, dateField: ctx.dateField || 'start',
                counts: stats.counts, filteredCount: filtered.length,
            })}
            ${kpiBar}
            <div style="overflow-x:auto;-webkit-overflow-scrolling:touch;border:1px solid ${brd};border-radius:8px;">
                <table class="tv-pst-tbl" style="margin:0;">
                    <thead><tr><th style="${thCss}">Chain</th><th style="${thCss}">Side</th><th style="${thCss}">Start</th><th style="${thCss}">End</th><th style="${thCss};text-align:right;">Legs</th><th style="${thCss};text-align:right;">Net P&amp;L</th><th style="${thCss};text-align:right;">Ret %</th><th style="${thCss}">Status</th><th style="${thCss};text-align:right;">Chart</th></tr></thead>
                    <tbody>
                        ${pg.rows.length ? pg.rows.map((entry, idxInPg) => {
                            const c = entry.chain, isOpen = c.status === 'OPEN', isWait = entry.outcome === 'WAIT';
                            const pnl = isOpen ? (Number(c.netPnL || 0) + Number(c.unrealizedPnL || 0)) : Number(c.netPnL || 0);
                            const ret = Number((isOpen ? (Number(c.returnPct || 0) + Number(c.unrealizedReturnPct || 0)) : c.returnPct) || 0).toFixed(2);
                            const pCol = pnl >= 0 ? (isDark ? '#34d399' : '#047857') : (isDark ? '#f87171' : '#b91c1c');
                            const fees = Number(c.feesTotal ?? (Number(c.spreadCost || 0) + Number(c.slippageCost || 0) + Number(c.commissionTotal || 0) + Number(c.swapTotal || 0)));
                            const pnlTip = fees > 0 ? `Trade ${fmtPnl(pnl + fees)} · Fees −${curSym}${fees.toFixed(2)} · Net ${fmtPnl(pnl)}` : '';
                            const stBg = entry.outcome === 'TP' ? (isDark ? 'rgba(16,185,129,0.2)' : 'rgba(5,150,105,0.12)')
                                : entry.outcome === 'SL' ? (isDark ? 'rgba(239,68,68,0.2)' : 'rgba(220,38,38,0.12)')
                                : entry.outcome === 'BE' ? (isDark ? 'rgba(245,158,11,0.2)' : 'rgba(217,119,6,0.14)')
                                : (isDark ? 'rgba(148,163,184,0.16)' : '#f1f5f9');
                            const stCol = entry.outcome === 'TP' ? (isDark ? '#34d399' : '#047857')
                                : entry.outcome === 'SL' ? (isDark ? '#f87171' : '#b91c1c')
                                : entry.outcome === 'BE' ? (isDark ? '#fbbf24' : '#92400e')
                                : (isDark ? '#cbd5e1' : '#475569');
                            const stBadge = isOpen
                                ? (isWait ? '<span class="tv-pst-badge" style="background:rgba(217,119,6,0.16);color:#d97706;">● WAIT</span>' : '<span class="tv-pst-badge tv-pst-open">● OPEN</span>')
                                : `<span class="tv-pst-badge" style="background:${stBg};color:${stCol};">${esc(entry.outcome)}</span>`;
                            return `<tr>
                                <td style="${tdCss}"><b>#${entry.dispNum}</b> <span style="color:${mut};">(${esc(c.chainId)})</span></td>
                                <td style="${tdCss}"><span class="tv-pst-badge ${c.direction === 'LONG' ? 'tv-pst-long' : 'tv-pst-short'}">${esc(c.direction)}</span></td>
                                <td style="${tdCss}">${esc(ctx.fmtTime(c.startTime))}</td>
                                <td style="${tdCss}">${isOpen ? (isWait ? '<b style="color:#d97706;">Waiting (SL/TP)</b>' : `<b style="color:${isDark ? '#34d399' : '#047857'};">Open (Live)</b>`) : esc(ctx.fmtTime(c.endTime))}</td>
                                <td style="${tdCss};text-align:right;">${(c.entries || []).length} / ${(c.exits || []).length}</td>
                                <td style="${tdCss};text-align:right;font-weight:700;color:${pCol};" title="${esc(pnlTip)}">${fmtPnl(pnl)}</td>
                                <td style="${tdCss};text-align:right;color:${pCol};">${ret}%</td>
                                <td style="${tdCss}">${stBadge}</td>
                                <td style="${tdCss};text-align:right;"><button type="button" class="tv-bp-btn" data-pst-chart-idx="${pg.start + idxInPg}" style="height:22px;min-block-size:22px;padding:0 9px;background:${bg};color:${txt};border-color:${brd};font-size:10.5px;" title="Plot this chain on chart with Prev/Next navigation">Chart</button></td>
                            </tr>`;
                        }).join('') : `<tr><td colspan="9" style="text-align:center;color:${mut};padding:26px;">${ctx.allChains.length ? 'No chains match the current filter/date range.' : ctx.emptyMsg}</td></tr>`}
                    </tbody>
                </table>
                ${pagerHtml}
            </div>
        `;

        cBody.querySelectorAll('.tv-ctv-st').forEach((b) => { b.onclick = () => ctx.onStatusFilter?.(b.getAttribute('data-ctv-st') || 'all'); });
        const dateBtn = cBody.querySelector('.tv-ctv-date-btn');
        if (dateBtn) dateBtn.onclick = (e) => { e.stopPropagation(); root.TVBrokerPanel?.openDateRangePopover?.('paper', dateBtn); };
        const dfSel = cBody.querySelector('.tv-ctv-date-field');
        if (dfSel) dfSel.onchange = () => ctx.onDateFieldChange?.(dfSel.value || 'start');
        const sIn = cBody.querySelector('.tv-ctv-search');
        if (sIn) {
            let tmr = 0;
            sIn.oninput = () => { clearTimeout(tmr); tmr = setTimeout(() => ctx.onSearch?.(sIn.value), 160); };
            sIn.onkeydown = (e) => { if (e.key === 'Enter') { clearTimeout(tmr); ctx.onSearch?.(sIn.value); } };
        }
        const sClr = cBody.querySelector('.tv-ctv-search-clr');
        if (sClr) sClr.onclick = () => ctx.onSearch?.('');
        const csvBtn = cBody.querySelector('.tv-ctv-csv');
        if (csvBtn) csvBtn.onclick = () => {
            const safeName = String(ctx.stratName || 'strategy').replace(/[^A-Za-z0-9_-]+/g, '_');
            kit?.downloadCsv?.(`chains_${safeName}_${new Date().toISOString().slice(0, 10)}.csv`, CSV_HEADERS, buildChainsCsvRows(filtered, ctx.fmtTime));
        };
        if (kit?.bindPagination) kit.bindPagination(cBody, (_k, next) => ctx.onPageChange?.(next));
        cBody.querySelectorAll('[data-pst-chart-idx]').forEach((b) => {
            b.onclick = (e) => {
                e.stopPropagation();
                ctx.onInspectChain?.(filtered.map((f) => f.chain), Number(b.getAttribute('data-pst-chart-idx')));
            };
        });
        return { filtered, pg, stats: fStats };
    }

    const api = {
        CSV_HEADERS, COMPARE_CSV_HEADERS, resolveOutcome, matchesDateBounds,
        filterChains, computeFilteredStats, buildChainsCsvRows, buildCompareCsvRows,
        renderFilterBarHtml, renderSingleChains,
    };
    if (root) root.TVChainsTableView = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
