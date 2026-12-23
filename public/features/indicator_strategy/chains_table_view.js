/**
 * Unified Chains Table View (Filter · Date Range · CSV · Pagination)
 * ------------------------------------------------------------------
 * Shares the exact same `TVBrokerUIKit` pagination bar, `TVBrokerPanel`
 * date-range calendar popover, `.tv-bp-btn` / `.tv-bp-seg` / `.tv-bp-filter-sym`
 * toolbar styling, CSV download helper, and dark/light theme across desktop & mobile.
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
            const fees = Number(c.feesTotal ?? ((Number(c.spreadCost || 0) + Number(c.slippageCost || 0) + Number(c.commissionTotal || 0) + Number(c.swapTotal || 0))));
            const gross = Number(c.rawGrossPnL !== undefined ? c.rawGrossPnL : (net + fees));
            return [
                e.dispNum ?? '',
                c.chainId || '',
                c.direction || '',
                isOpen ? 'OPEN' : 'CLOSED',
                e.outcome || resolveOutcome(c),
                fmt(c.startTime),
                isOpen ? 'OPEN' : fmt(c.endTime),
                (c.entries || []).length,
                (c.exits || []).length,
                c.sl > 0 ? num2(c.sl) : '',
                c.tp > 0 ? num2(c.tp) : '',
                c.beTrigger > 0 ? num2(c.beTrigger) : '',
                num2(gross),
                num2(c.spreadCost || 0),
                num2(c.slippageCost || 0),
                num2(c.commissionTotal || 0),
                num2(c.swapTotal || 0),
                Number(c.swapNights || 0),
                num2(fees),
                num2(net),
                num2(ret),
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
        const actCss = `background:${isDark ? acc : '#131722'};color:#fff;border-color:transparent;`;
        const defCss = `background:${bg};color:${txt};border-color:${brd};`;
        const curSt = String(opts.statusFilter || 'all');
        const dateActive = Boolean(opts.dateActive);
        const dateLabel = String(opts.dateLabel || 'All Dates');
        const csvSvg = root.TVBrokerUIKit?.SVG?.csv || '';
        const pills = [
            ['all', 'All'], ['open', 'Open'], ['closed', 'Closed'],
            ['tp', 'TP'], ['sl', 'SL'], ['be', 'BE'],
        ].map(([id, lbl]) => `<button type="button" class="tv-bp-btn tv-ctv-st" data-ctv-st="${id}" style="height:24px;min-block-size:24px;padding:0 8px;font-size:10.5px;${curSt === id ? actCss : defCss}">${lbl}</button>`).join('');

        return `
            <div class="tv-ctv-bar" style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;padding:5px 0 7px;border-bottom:1px solid ${brd};margin-bottom:6px;background:transparent;">
                <div style="display:inline-flex;align-items:center;flex-wrap:wrap;gap:6px;">
                    <span class="tv-bp-seg" style="display:inline-flex;border:1px solid ${brd};border-radius:6px;overflow:hidden;background:${sub};">${pills}</span>
                    <button type="button" class="tv-bp-btn tv-ctv-date-btn" style="height:24px;min-block-size:24px;padding:0 8px;font-size:10.5px;${dateActive ? `background:${isDark ? 'rgba(41,98,255,0.22)' : 'rgba(41,98,255,0.10)'};color:${acc};border-color:${acc};` : defCss}" title="Filter chains by Date Range (shared with History &amp; P&amp;L)">${CAL_SVG}<span>${esc(dateLabel)}</span>${CHEV_SVG}</button>
                </div>
                <div style="display:inline-flex;align-items:center;flex-wrap:wrap;gap:6px;">
                    <div style="position:relative;display:inline-flex;align-items:center;">
                        <input type="text" class="tv-ctv-search" value="${esc(opts.search || '')}" placeholder="Filter ID / side / outcome..." style="height:24px;width:155px;padding:0 ${opts.search ? '22px' : '8px'} 0 8px;border-radius:6px;border:1px solid ${opts.search ? acc : brd};background:${bg};color:${txt};font-size:11px;outline:none;box-sizing:border-box;" />
                        ${opts.search ? `<button type="button" class="tv-ctv-search-clr" title="Clear filter" style="position:absolute;right:4px;border:0;background:transparent;color:${mut};cursor:pointer;font-size:11px;line-height:1;padding:2px;">✕</button>` : ''}
                    </div>
                    <button type="button" class="tv-bp-btn tv-ctv-csv" style="height:24px;min-block-size:24px;padding:0 8px;font-size:10.5px;background:${bg};color:${mut};border-color:${brd};" title="Download all ${Number(opts.filteredCount || 0)} filtered chain(s) as CSV">${csvSvg}<span>CSV</span></button>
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
        const filtered = filterChains(ctx.allChains, {
            search: ctx.search, statusFilter: ctx.statusFilter, dateMatchFn: ctx.dateMatchFn,
        });
        const pg = kit?.paginate
            ? kit.paginate(filtered, ctx.page, ctx.pageSize)
            : { rows: filtered.slice(0, 100), total: filtered.length, page: 1, pageSize: 100, totalPages: 1, start: 0, end: Math.min(filtered.length, 100) };
        const curSym = ctx.curSym || '$';
        const fmtPnl = (n) => `${n >= 0 ? (n > 0 ? '+' : '') : '−'}${curSym}${Math.abs(Number(n || 0)).toFixed(2)}`;
        const pagerHtml = kit?.renderPaginationHtml ? kit.renderPaginationHtml('chains', pg, theme) : '';
        const thCss = `color:${mut};border-bottom:1px solid ${brd};background:${sub};`;
        const tdCss = `border-bottom:1px solid ${isDark ? 'rgba(148,163,184,0.12)' : '#f1f5f9'};color:${txt};`;

        cBody.innerHTML = `
            ${renderFilterBarHtml({
                theme, statusFilter: ctx.statusFilter, search: ctx.search,
                dateActive: ctx.dateActive, dateLabel: ctx.dateLabel, filteredCount: filtered.length,
            })}
            <div style="overflow-x:auto;-webkit-overflow-scrolling:touch;">
                <table class="tv-pst-tbl">
                    <thead><tr><th style="${thCss}">Chain</th><th style="${thCss}">Side</th><th style="${thCss}">Start</th><th style="${thCss}">End</th><th style="${thCss}">Legs</th><th style="${thCss}">Net P&amp;L</th><th style="${thCss}">Ret %</th><th style="${thCss}">Status</th><th style="${thCss};text-align:right;">Chart</th></tr></thead>
                    <tbody>
                        ${pg.rows.length ? pg.rows.map((entry, idxInPg) => {
                            const c = entry.chain, isOpen = c.status === 'OPEN';
                            const isWait = entry.outcome === 'WAIT';
                            const pnl = isOpen ? (Number(c.netPnL || 0) + Number(c.unrealizedPnL || 0)) : Number(c.netPnL || 0);
                            const ret = Number((isOpen ? (Number(c.returnPct || 0) + Number(c.unrealizedReturnPct || 0)) : c.returnPct) || 0).toFixed(2);
                            const pCol = pnl >= 0 ? (isDark ? '#34d399' : '#047857') : (isDark ? '#f87171' : '#b91c1c');
                            const stBadge = isOpen
                                ? (isWait ? '<span class="tv-pst-badge" style="background:rgba(217,119,6,0.16);color:#d97706;">● WAIT</span>' : '<span class="tv-pst-badge tv-pst-open">● OPEN</span>')
                                : `<span class="tv-pst-badge tv-pst-closed" style="background:${isDark ? 'rgba(148,163,184,0.16)' : '#f1f5f9'};color:${isDark ? '#cbd5e1' : '#475569'};">${esc(entry.outcome)}</span>`;
                            return `<tr>
                                <td style="${tdCss}"><b>#${entry.dispNum}</b> <span style="color:${mut};">(${esc(c.chainId)})</span></td>
                                <td style="${tdCss}"><span class="tv-pst-badge ${c.direction === 'LONG' ? 'tv-pst-long' : 'tv-pst-short'}">${esc(c.direction)}</span></td>
                                <td style="${tdCss}">${esc(ctx.fmtTime(c.startTime))}</td>
                                <td style="${tdCss}">${isOpen ? (isWait ? '<b style="color:#d97706;">Waiting (SL/TP)</b>' : `<b style="color:${isDark ? '#34d399' : '#047857'};">Open (Live)</b>`) : esc(ctx.fmtTime(c.endTime))}</td>
                                <td style="${tdCss}">${(c.entries || []).length} / ${(c.exits || []).length}</td>
                                <td style="${tdCss};font-weight:700;color:${pCol};">${fmtPnl(pnl)}</td>
                                <td style="${tdCss};color:${pCol};">${ret}%</td>
                                <td style="${tdCss}">${stBadge}</td>
                                <td style="${tdCss};text-align:right;"><button type="button" class="tv-bp-btn" data-pst-chart-idx="${pg.start + idxInPg}" style="height:22px;min-block-size:22px;padding:0 8px;background:${bg};color:${txt};border-color:${brd};font-size:10.5px;" title="Plot this chain on chart with Prev/Next navigation">Chart</button></td>
                            </tr>`;
                        }).join('') : `<tr><td colspan="9" style="text-align:center;color:${mut};padding:24px;border-bottom:1px solid ${brd};">${ctx.allChains.length ? 'No chains match the current filter/date range.' : ctx.emptyMsg}</td></tr>`}
                    </tbody>
                </table>
            </div>
            ${pagerHtml}
        `;

        cBody.querySelectorAll('.tv-ctv-st').forEach((b) => { b.onclick = () => ctx.onStatusFilter?.(b.getAttribute('data-ctv-st') || 'all'); });
        const dateBtn = cBody.querySelector('.tv-ctv-date-btn');
        if (dateBtn) dateBtn.onclick = (e) => { e.stopPropagation(); root.TVBrokerPanel?.openDateRangePopover?.('paper', dateBtn); };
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
            const rows = buildChainsCsvRows(filtered, ctx.fmtTime);
            kit?.downloadCsv?.(`chains_${safeName}_${new Date().toISOString().slice(0, 10)}.csv`, CSV_HEADERS, rows);
        };
        if (kit?.bindPagination) {
            kit.bindPagination(cBody, (_k, next) => ctx.onPageChange?.(next));
        }
        cBody.querySelectorAll('[data-pst-chart-idx]').forEach((b) => {
            b.onclick = (e) => {
                e.stopPropagation();
                const idx = Number(b.getAttribute('data-pst-chart-idx'));
                ctx.onInspectChain?.(filtered.map((f) => f.chain), idx);
            };
        });
        return { filtered, pg };
    }

    const api = {
        CSV_HEADERS, COMPARE_CSV_HEADERS, resolveOutcome,
        filterChains, buildChainsCsvRows, buildCompareCsvRows,
        renderFilterBarHtml, renderSingleChains,
    };
    if (root) root.TVChainsTableView = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
