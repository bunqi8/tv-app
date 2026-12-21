/**
 * Spacious, sortable, searchable P&L Data Explorer (`window.TVPnlTablesView`).
 * Replaces the cramped 3-column side-by-side grid with full-width tabs
 * (Trades / Symbols / Periods), optional 2-column Split view, and Focus/Expand
 * mode so large datasets (100s of symbols, 1,000s of trades) stay readable with
 * sticky headers and zero clipped columns.
 */
(function initPnlTablesView(global) {
    'use strict';

    const TRADE_SORTS = new Set([
        'time_desc', 'time_asc', 'net_desc', 'net_asc',
        'gross_desc', 'gross_asc', 'chg_desc', 'chg_asc',
        'sym_asc', 'sym_desc', 'dur_desc', 'dur_asc'
    ]);
    const SYM_SORTS = new Set([
        'net_desc', 'net_asc', 'trades_desc', 'trades_asc',
        'wr_desc', 'wr_asc', 'chg_desc', 'chg_asc',
        'gross_desc', 'gross_asc', 'sym_asc', 'sym_desc'
    ]);
    const PERIOD_SORTS = new Set([
        'time_desc', 'time_asc', 'net_desc', 'net_asc',
        'trades_desc', 'trades_asc', 'wr_desc', 'wr_asc',
        'chg_desc', 'chg_asc', 'gross_desc', 'gross_asc'
    ]);

    function getDefaultState() {
        return {
            tab: 'trades',
            splitSide: 'symbols',
            layout: 'tabs',
            expanded: false,
            search: '',
            outcome: 'all',
            tradeSort: 'time_desc',
            symSort: 'net_desc',
            periodSort: 'time_desc'
        };
    }

    function normalizeState(raw) {
        const d = getDefaultState();
        const s = raw && typeof raw === 'object' ? raw : {};
        return {
            tab: (s.tab === 'symbols' || s.tab === 'periods' || s.tab === 'trades') ? s.tab : d.tab,
            splitSide: s.splitSide === 'periods' ? 'periods' : 'symbols',
            layout: s.layout === 'split' ? 'split' : 'tabs',
            expanded: Boolean(s.expanded),
            search: String(s.search || ''),
            outcome: (s.outcome === 'win' || s.outcome === 'loss') ? s.outcome : 'all',
            tradeSort: TRADE_SORTS.has(s.tradeSort) ? s.tradeSort : d.tradeSort,
            symSort: SYM_SORTS.has(s.symSort) ? s.symSort : d.symSort,
            periodSort: PERIOD_SORTS.has(s.periodSort) ? s.periodSort : d.periodSort
        };
    }

    function toMs(raw) {
        const n = Number(raw || 0);
        if (!(n > 0)) return 0;
        return n > 1e11 ? n : n * 1000;
    }

    function tradeCharge(t, isFyers) {
        return isFyers
            ? Math.abs(Number(t && t.commission || 0))
            : Math.abs(Number(t && t.commission || 0) + Number(t && t.swap || 0));
    }

    function tradeCloseMs(t) {
        return toMs(t && (t.closeTime || t.close_ts || t.close_time || t.lastFillTime || t.time || t.openTime || t.open_ts || t.open_time || 0));
    }

    function tradeDurMs(t) {
        const d = Number(t && t.durationMs || 0);
        if (d > 0) return d;
        const o = toMs(t && (t.openTime || t.open_ts || t.open_time || 0));
        const c = tradeCloseMs(t);
        return (o > 0 && c > o) ? (c - o) : 0;
    }

    function filterAndSortTrades(trades, opts = {}) {
        const list = Array.isArray(trades) ? trades : [];
        const q = String(opts.search || '').trim().toLowerCase();
        const outcome = opts.outcome === 'win' || opts.outcome === 'loss' ? opts.outcome : 'all';
        const sortKey = TRADE_SORTS.has(opts.sortKey) ? opts.sortKey : 'time_desc';
        const isFyers = Boolean(opts.isFyers);

        const filtered = list.filter((t) => {
            if (!t) return false;
            const net = Number(t.profit || 0);
            if (outcome === 'win' && !(net > 0)) return false;
            if (outcome === 'loss' && !(net < 0)) return false;
            if (q) {
                const hay = `${t.symbol || ''} ${t.type || ''} ${t.productType || ''} ${t.orderNumber || ''} ${t.campaignId || ''} ${t.ticket || ''}`.toLowerCase();
                if (!hay.includes(q)) return false;
            }
            return true;
        });

        const dir = sortKey.endsWith('_asc') ? 1 : -1;
        const field = sortKey.replace(/_(asc|desc)$/, '');
        return filtered.sort((a, b) => {
            if (field === 'sym') return String(a.symbol || '').localeCompare(String(b.symbol || '')) * dir;
            if (field === 'net') return (Number(a.profit || 0) - Number(b.profit || 0)) * dir;
            if (field === 'gross') {
                const ga = Number(a.gross_profit != null ? a.gross_profit : a.profit || 0);
                const gb = Number(b.gross_profit != null ? b.gross_profit : b.profit || 0);
                return (ga - gb) * dir;
            }
            if (field === 'chg') return (tradeCharge(a, isFyers) - tradeCharge(b, isFyers)) * dir;
            if (field === 'dur') return (tradeDurMs(a) - tradeDurMs(b)) * dir;
            return (tradeCloseMs(a) - tradeCloseMs(b)) * dir;
        });
    }

    function filterAndSortSymbols(symbolRows, opts = {}) {
        const list = Array.isArray(symbolRows) ? symbolRows : [];
        const q = String(opts.search || '').trim().toLowerCase();
        const sortKey = SYM_SORTS.has(opts.sortKey) ? opts.sortKey : 'net_desc';
        const filtered = q ? list.filter((sb) => String(sb && sb.symbol || '').toLowerCase().includes(q)) : list.slice();

        const dir = sortKey.endsWith('_asc') ? 1 : -1;
        const field = sortKey.replace(/_(asc|desc)$/, '');
        return filtered.sort((a, b) => {
            if (field === 'sym') return String(a.symbol || '').localeCompare(String(b.symbol || '')) * dir;
            if (field === 'trades') return (Number(a.count || 0) - Number(b.count || 0)) * dir;
            if (field === 'wr') {
                const wa = a.count > 0 ? a.wins / a.count : 0;
                const wb = b.count > 0 ? b.wins / b.count : 0;
                return (wa - wb) * dir;
            }
            if (field === 'gross') return (Number(a.gross || 0) - Number(b.gross || 0)) * dir;
            if (field === 'chg') return (Number(a.charges || 0) - Number(b.charges || 0)) * dir;
            return (Number(a.net || 0) - Number(b.net || 0)) * dir;
        });
    }

    function sortPeriods(periodsAsc, sortKey = 'time_desc') {
        const list = Array.isArray(periodsAsc) ? periodsAsc.slice() : [];
        const sk = PERIOD_SORTS.has(sortKey) ? sortKey : 'time_desc';
        const dir = sk.endsWith('_asc') ? 1 : -1;
        const field = sk.replace(/_(asc|desc)$/, '');
        return list.sort((a, b) => {
            if (field === 'trades') return ((a.trades?.length || 0) - (b.trades?.length || 0)) * dir;
            if (field === 'wr') {
                const wa = a.trades?.length ? a.wins / a.trades.length : 0;
                const wb = b.trades?.length ? b.wins / b.trades.length : 0;
                return (wa - wb) * dir;
            }
            if (field === 'gross') return (Number(a.gross || 0) - Number(b.gross || 0)) * dir;
            if (field === 'chg') return (Number(a.charges || 0) - Number(b.charges || 0)) * dir;
            if (field === 'net') return (Number(a.net || 0) - Number(b.net || 0)) * dir;
            return (Number(a.sortVal || 0) - Number(b.sortVal || 0)) * dir;
        });
    }

    function esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function ensureStyles() {
        if (typeof document === 'undefined' || !document || document.getElementById('tv-pnl-tables-view-styles')) return;
        const st = document.createElement('style');
        st.id = 'tv-pnl-tables-view-styles';
        st.textContent = `
            .tv-pnl-wrap.tv-pnl-focus-tables .tv-pnl-sec-official,
            .tv-pnl-wrap.tv-pnl-focus-tables .tv-pnl-sec-kpis,
            .tv-pnl-wrap.tv-pnl-focus-tables .tv-pnl-sec-charts,
            .tv-pnl-wrap.tv-pnl-focus-tables .tv-pnl-insights-grid { display: none !important; }
            .tv-pnl-wrap.tv-pnl-focus-tables .tv-pnl-sticky-kpis { display: flex !important; position: static; margin-bottom: 2px; box-shadow: none; }
            .tv-pnl-explorer { border-radius: 9px; overflow: hidden; min-width: 0; width: 100%; box-sizing: border-box; display: flex; flex-direction: column; }
            .tv-pnl-exp-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px 10px; padding: 7px 10px; flex-wrap: wrap; min-width: 0; }
            .tv-pnl-exp-left, .tv-pnl-exp-right { display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0; }
            .tv-pnl-exp-seg { display: inline-flex; align-items: center; border-radius: 7px; padding: 2px; gap: 2px; }
            .tv-pnl-exp-tab { height: 24px !important; min-block-size: 24px !important; padding: 0 9px !important; font-size: 11px !important; font-weight: 600; border: none !important; border-radius: 5px !important; background: transparent; cursor: pointer; display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; }
            .tv-pnl-exp-cnt { font-size: 10px; opacity: 0.72; font-variant-numeric: tabular-nums; font-weight: 600; }
            .tv-pnl-exp-search-wrap { position: relative; display: inline-flex; align-items: center; }
            .tv-pnl-exp-search { height: 26px; width: 176px; padding: 0 22px 0 24px; border-radius: 6px; font-size: 11px; outline: none; box-sizing: border-box; }
            .tv-pnl-exp-search-ico { position: absolute; left: 7px; opacity: 0.55; pointer-events: none; display: inline-flex; }
            .tv-pnl-exp-search-clr { position: absolute; right: 3px; width: 18px; height: 18px; border: none; background: transparent; cursor: pointer; font-size: 11px; line-height: 1; opacity: 0.65; padding: 0; display: inline-flex; align-items: center; justify-content: center; }
            .tv-pnl-exp-search-clr:hover { opacity: 1; }
            .tv-pnl-exp-pill { height: 24px !important; min-block-size: 24px !important; padding: 0 8px !important; font-size: 10.5px !important; border-radius: 6px !important; }
            .tv-pnl-exp-split { display: grid; grid-template-columns: minmax(360px, 38%) minmax(0, 1fr); gap: 10px; width: 100%; min-width: 0; align-items: stretch; }
            .tv-pnl-exp-pane { min-width: 0; border-radius: 8px; overflow: hidden; display: flex; flex-direction: column; }
            .tv-pnl-exp-pane-hdr { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 6px 10px; font-size: 11px; flex-wrap: wrap; }
            .tv-pnl-exp-split .tv-pnl-exp-tbl th, .tv-pnl-exp-split .tv-pnl-exp-tbl td { padding: 6px 8px !important; }
            .tv-pnl-exp-scroll { overflow-y: auto; overflow-x: auto; width: 100%; min-width: 0; -webkit-overflow-scrolling: touch; scrollbar-width: thin; }
            .tv-pnl-exp-tbl { width: 100%; table-layout: fixed; border-collapse: separate; border-spacing: 0; font-size: 11.5px; }
            .tv-pnl-exp-tbl thead th { position: sticky; top: 0; z-index: 4; padding: 7px 10px !important; font-size: 10.5px !important; font-weight: 700; letter-spacing: 0.15px; user-select: none; white-space: nowrap; }
            .tv-pnl-exp-tbl td { padding: 6px 10px !important; font-variant-numeric: tabular-nums; white-space: nowrap; vertical-align: middle; }
            .tv-pnl-exp-tbl td.tv-pnl-cell-trunc { overflow: hidden; text-overflow: ellipsis; }
            .tv-pnl-exp-tbl th.is-num, .tv-pnl-exp-tbl td.is-num { text-align: right; }
            .tv-pnl-exp-tbl tbody tr { transition: background-color 0.08s ease; }
            .tv-pnl-exp-tbl tbody tr:hover { background: var(--tv-pnl-row-hover, rgba(41,98,255,0.05)) !important; }
            .tv-pnl-th-sort { all: unset; cursor: pointer; display: inline-flex; align-items: center; gap: 3px; width: 100%; color: inherit; font: inherit; }
            .tv-pnl-exp-tbl th.is-num .tv-pnl-th-sort { justify-content: flex-end; }
            .tv-pnl-sort-ind { font-size: 9px; opacity: 0.42; }
            .tv-pnl-sort-ind.is-on { opacity: 1; }
            .tv-pnl-mini-bar { display: inline-block; width: 40px; height: 4px; border-radius: 99px; overflow: hidden; vertical-align: middle; margin-left: 6px; background: rgba(128,128,128,0.2); }
            .tv-pnl-mini-bar > i { display: block; height: 100%; }
            .tv-pnl-net-wrap { display: inline-flex; align-items: center; justify-content: flex-end; gap: 6px; width: 100%; }
            .tv-pnl-mag-track { width: 44px; height: 4px; border-radius: 99px; overflow: hidden; background: rgba(128,128,128,0.14); flex-shrink: 0; }
            .tv-pnl-mag-track > i { display: block; height: 100%; border-radius: 99px; }
            @media (max-width: 1220px) { .tv-pnl-col-xl { display: none !important; } }
            @media (max-width: 1180px) { .tv-pnl-exp-split { grid-template-columns: minmax(0, 1fr); } .tv-pnl-exp-layout-btn { display: none !important; } }
            @media (max-width: 960px) { .tv-pnl-col-lg { display: none !important; } .tv-pnl-mag-track, .tv-pnl-mini-bar { display: none !important; } }
            @media (max-width: 720px) {
                .tv-pnl-exp-tabs, .tv-pnl-exp-layout-btn, .tv-pnl-exp-focus-btn { display: none !important; }
                .tv-pnl-exp-tbl { table-layout: auto; }
                .tv-pnl-exp-search { width: 100%; min-width: 130px; }
                .tv-pnl-exp-search-wrap { flex: 1 1 140px; }
                .tv-pnl-exp-scroll { max-height: none !important; overflow-x: hidden !important; }
                .tv-pnl-wrap[data-mob-sec="summary"] .tv-pnl-exp-bar,
                .tv-pnl-wrap[data-mob-sec="charts"] .tv-pnl-explorer { display: none !important; }
            }
        `;
        document.head.appendChild(st);
    }

    function nextSort(current, field, defaultDir = 'desc') {
        if (current === `${field}_desc`) return `${field}_asc`;
        if (current === `${field}_asc`) return `${field}_desc`;
        return `${field}_${defaultDir}`;
    }

    function sortBtn(scope, field, label, curSort, theme, numRight = false, defaultDir = 'desc') {
        const isOn = curSort === `${field}_asc` || curSort === `${field}_desc`;
        const isAsc = curSort === `${field}_asc`;
        const glyph = isOn ? (isAsc ? '▲' : '▼') : '↕';
        return `<th class="${numRight ? 'is-num' : ''}" style="background:${theme.subBg};border-bottom:1px solid ${theme.border};color:${isOn ? theme.text : theme.muted};">
            <button type="button" class="tv-pnl-th-sort" data-sort-scope="${scope}" data-sort-field="${field}" data-sort-def="${defaultDir}" title="Sort by ${esc(label)}">
                <span>${esc(label)}</span><span class="tv-pnl-sort-ind${isOn ? ' is-on' : ''}" style="${isOn ? `color:${theme.accent};` : ''}">${glyph}</span>
            </button>
        </th>`;
    }

    function getTableMaxHeight(isFullscreen, expanded, isMob) {
        if (isMob) return 'none';
        if (expanded) return 'calc(100vh - 210px)';
        return isFullscreen ? 'clamp(420px, 60vh, 720px)' : 'clamp(320px, 50vh, 540px)';
    }

    function renderPager(pgKey, items, pageState, theme) {
        const kit = global.TVBrokerUIKit;
        if (!kit || typeof kit.paginate !== 'function' || typeof kit.renderPaginationHtml !== 'function') {
            return { rows: items.slice(0, 100), start: 0, html: '' };
        }
        const pg = kit.paginate(items, pageState?.page || 1, pageState?.pageSize || 100);
        return { rows: pg.rows, start: pg.start, html: kit.renderPaginationHtml(pgKey, pg, theme) };
    }

    function renderExplorerHtml(ctx) {
        ensureStyles();
        const {
            state, brokerKey, isFyers, sym, pxDec, qtyDec, theme, gran,
            periodsAsc, symbolRows, baseTrades, selPeriod, selPeriodKey,
            symChipHtml, activeSymLabel, symMatchesRow, inspectTrade,
            formatTime, fmtDur, fmtNum, fmtSigned, svgChart, isFullscreen, isMob,
            tradesPgState, symbolsPgState, periodsPgState, snap
        } = ctx;

        const st = normalizeState(state);
        const effLayout = isMob ? 'tabs' : st.layout;
        const rowHover = theme.isDark ? 'rgba(41,98,255,0.09)' : 'rgba(41,98,255,0.045)';
        const maxH = getTableMaxHeight(isFullscreen, st.expanded, isMob);
        const minH = st.expanded && !isMob ? '360px' : '0';
        const granTitle = gran.charAt(0).toUpperCase() + gran.slice(1);
        const activeTab = isMob
            ? (ctx.mobSec === 'summary' ? 'periods' : (ctx.mobSec === 'symbols' ? 'symbols' : 'trades'))
            : st.tab;

        const filteredTrades = filterAndSortTrades(baseTrades, { search: st.search, outcome: st.outcome, sortKey: st.tradeSort, isFyers });
        const filteredSymbols = filterAndSortSymbols(symbolRows, { search: st.search, sortKey: st.symSort });
        const sortedPeriods = sortPeriods(periodsAsc, st.periodSort);

        const maxSymAbs = Math.max(1, ...filteredSymbols.map((x) => Math.abs(Number(x.net || 0))));
        const maxPerAbs = Math.max(1, ...sortedPeriods.map((x) => Math.abs(Number(x.net || 0))));

        const renderTradesPane = (compact) => {
            const pg = renderPager('pnl_trades', filteredTrades, tradesPgState, theme);
            const rowsHtml = pg.rows.length ? pg.rows.map((t, idx) => {
                const absIdx = pg.start + idx;
                const net = Number(t.profit || 0);
                const gross = Number(t.gross_profit != null ? t.gross_profit : net);
                const chg = tradeCharge(t, isFyers);
                const isInsp = inspectTrade && (inspectTrade === t || (inspectTrade.campaignId && inspectTrade.campaignId === t.campaignId));
                const oMs = toMs(t.openTime || t.open_ts || t.open_time || 0);
                const cMs = tradeCloseMs(t);
                const dur = fmtDur ? fmtDur(tradeDurMs(t) || (oMs > 0 && cMs > oMs ? cMs - oMs : 0)) : '';
                const fillCnt = Array.isArray(t.legs) && t.legs.length > 1 ? `${t.legs.length}f` : '';
                const meta = [`Gross ${fmtSigned(gross, sym)}`, dur, fillCnt].filter(Boolean).join(' · ');
                const closeLbl = cMs > 0 && formatTime ? formatTime(cMs, t) : '—';
                const symTitle = `${t.symbol || '—'}${t.productType ? ` (${t.productType})` : ''}`;
                const sideCell = global.TVFyersHistoryReconcile
                    ? global.TVFyersHistoryReconcile.formatSideQtyCell(t, snap && snap.positions, qtyDec, theme, isFyers)
                    : `${esc(t.type)} ${fmtNum(t.lots, qtyDec)}`;
                const bg = isInsp ? (theme.isDark ? 'rgba(41,98,255,0.18)' : 'rgba(41,98,255,0.09)') : 'transparent';
                return `
                    <tr class="tv-bp-pnl-trade-row" data-pnl-idx="${absIdx}" style="cursor:pointer;background:${bg};">
                        <td data-col="sym" class="tv-pnl-cell-trunc" title="${esc(symTitle)}" style="border-bottom:1px solid ${theme.border};"><strong>${esc(t.symbol || '—')}</strong>${t.productType ? ` <span class="tv-bp-pill" style="background:${theme.pillBg};color:${theme.text};">${esc(t.productType)}</span>` : ''}</td>
                        <td data-col="side" style="border-bottom:1px solid ${theme.border};font-weight:700;color:${t.type === 'BUY' ? '#089981' : '#f23645'};">${sideCell}</td>
                        <td data-col="px" class="tv-pnl-cell-trunc" style="border-bottom:1px solid ${theme.border};">${fmtNum(t.open_price, pxDec)} → ${t.close_price > 0 ? fmtNum(t.close_price, pxDec) : '₹0 (Exp)'}</td>
                        ${compact ? '' : `<td data-col="time" class="tv-pnl-col-xl tv-pnl-cell-trunc" title="${esc(closeLbl)}" style="border-bottom:1px solid ${theme.border};color:${theme.muted};font-size:10.5px;">${esc(closeLbl)}${dur ? ` · ${esc(dur)}` : ''}</td>`}
                        ${compact ? '' : `<td data-col="gross" class="is-num tv-pnl-col-lg" style="border-bottom:1px solid ${theme.border};color:${gross >= 0 ? '#089981' : '#f23645'};">${fmtSigned(gross, sym)}</td>`}
                        <td data-col="chg" class="is-num" style="border-bottom:1px solid ${theme.border};color:#f23645;">-${sym}${fmtNum(chg, 2)}</td>
                        <td data-col="net" class="is-num" style="border-bottom:1px solid ${theme.border};font-weight:700;color:${net >= 0 ? '#089981' : '#f23645'};">${fmtSigned(net, sym)}</td>
                        <td data-col="act" style="border-bottom:1px solid ${theme.border};text-align:right;">
                            <span class="tv-pnl-mob-trade-meta" style="color:${theme.muted};">${esc(meta)}</span>
                            <button type="button" class="tv-bp-btn tv-bp-pnl-replay" data-pnl-idx="${absIdx}" style="height:22px;padding:0 6px;background:rgba(124,58,237,0.10);color:${theme.isDark ? '#c4b5fd' : '#6d28d9'};" title="Replay trade live on chart">▶</button>
                            <button type="button" class="tv-bp-btn tv-bp-pnl-chart" data-pnl-idx="${absIdx}" style="height:22px;padding:0 6px;background:transparent;color:${theme.text};" title="Show on Chart">${svgChart}</button>
                            <button type="button" class="tv-bp-btn tv-bp-pnl-inspect" data-pnl-idx="${absIdx}" style="height:22px;padding:0 7px;font-size:10.5px;${isInsp ? `background:${theme.accent};color:#fff;` : `background:transparent;color:${theme.text};`}" title="Open Order &amp; Fee Breakdown">Details</button>
                        </td>
                    </tr>`;
            }).join('') : `<tr><td colspan="${compact ? 6 : 8}" style="padding:26px 12px;text-align:center;color:${theme.muted};font-size:11.5px;">${st.search || st.outcome !== 'all' ? 'No trades match the current search/outcome filter.' : (symChipHtml ? `No closed P&amp;L trades match "${esc(activeSymLabel)}".` : 'No closed trades found for this filter.')}</td></tr>`;

            const colgroup = compact
                ? `<colgroup><col style="width:28%"><col style="width:12%"><col style="width:18%"><col style="width:11%"><col style="width:13%"><col style="width:18%"></colgroup>`
                : `<colgroup><col style="width:24%"><col style="width:9%"><col style="width:13%"><col class="tv-pnl-col-xl" style="width:13%"><col class="tv-pnl-col-lg" style="width:10%"><col style="width:9%"><col style="width:10%"><col style="width:12%"></colgroup>`;
            return `
                <div class="tv-pnl-exp-scroll tv-pnl-tbl-scroll" style="max-height:${maxH};min-height:${minH};">
                    <table class="tv-bp-table tv-pnl-mob-tbl tv-pnl-tbl-trades tv-pnl-exp-tbl">
                        ${colgroup}
                        <thead><tr>
                            ${sortBtn('trades', 'sym', 'Symbol', st.tradeSort, theme, false, 'asc')}
                            <th style="background:${theme.subBg};border-bottom:1px solid ${theme.border};color:${theme.muted};">Side · Qty</th>
                            <th style="background:${theme.subBg};border-bottom:1px solid ${theme.border};color:${theme.muted};">Open → Close</th>
                            ${compact ? '' : `<th class="tv-pnl-col-xl" style="background:${theme.subBg};border-bottom:1px solid ${theme.border};color:${theme.muted};"><button type="button" class="tv-pnl-th-sort" data-sort-scope="trades" data-sort-field="time" data-sort-def="desc" title="Sort by close time"><span>Closed · Hold</span><span class="tv-pnl-sort-ind${st.tradeSort.startsWith('time_') ? ' is-on' : ''}" style="${st.tradeSort.startsWith('time_') ? `color:${theme.accent};` : ''}">${st.tradeSort === 'time_asc' ? '▲' : (st.tradeSort === 'time_desc' ? '▼' : '↕')}</span></button></th>`}
                            ${compact ? '' : `<th class="is-num tv-pnl-col-lg" style="background:${theme.subBg};border-bottom:1px solid ${theme.border};color:${theme.muted};"><button type="button" class="tv-pnl-th-sort" data-sort-scope="trades" data-sort-field="gross" data-sort-def="desc" title="Sort by Gross P&amp;L"><span>Gross</span><span class="tv-pnl-sort-ind${st.tradeSort.startsWith('gross_') ? ' is-on' : ''}" style="${st.tradeSort.startsWith('gross_') ? `color:${theme.accent};` : ''}">${st.tradeSort === 'gross_asc' ? '▲' : (st.tradeSort === 'gross_desc' ? '▼' : '↕')}</span></button></th>`}
                            ${sortBtn('trades', 'chg', 'Charges', st.tradeSort, theme, true)}
                            ${sortBtn('trades', 'net', 'Net P&L', st.tradeSort, theme, true)}
                            <th style="background:${theme.subBg};border-bottom:1px solid ${theme.border};color:${theme.muted};text-align:right;">Explore</th>
                        </tr></thead>
                        <tbody>${rowsHtml}</tbody>
                    </table>
                </div>
                ${pg.html}`;
        };

        const renderSymbolsPane = (compact) => {
            const pg = renderPager('pnl_symbols', filteredSymbols, symbolsPgState, theme);
            const rowsHtml = pg.rows.length ? pg.rows.map((sb) => {
                const wr = sb.count > 0 ? (sb.wins / sb.count) * 100 : 0;
                const isSel = symMatchesRow(sb.symbol);
                const netCol = sb.net >= 0 ? '#089981' : '#f23645';
                const magPct = Math.max(4, Math.min(100, (Math.abs(sb.net) / maxSymAbs) * 100));
                return `
                    <tr class="tv-bp-pnl-sym-row" data-sym="${esc(sb.symbol)}" style="cursor:pointer;background:${isSel ? (theme.isDark ? 'rgba(41,98,255,0.18)' : 'rgba(41,98,255,0.09)') : 'transparent'};" title="Click to filter P&amp;L &amp; History by ${esc(sb.symbol)}">
                        <td data-col="sym" class="tv-pnl-cell-trunc" style="border-bottom:1px solid ${theme.border};"><strong>${esc(sb.symbol)}</strong>${isSel ? ` <span class="tv-bp-pill" style="background:rgba(41,98,255,0.16);color:${theme.accent};font-size:9px;">Filtered</span>` : ''}</td>
                        <td data-col="trades" class="is-num" style="border-bottom:1px solid ${theme.border};">${sb.count}</td>
                        <td data-col="wr" class="is-num" style="border-bottom:1px solid ${theme.border};">${fmtNum(wr, 0)}%${compact ? '' : `<span class="tv-pnl-mini-bar"><i style="width:${Math.min(100, Math.max(0, wr)).toFixed(0)}%;background:#089981;"></i></span>`}</td>
                        <td data-col="gross" class="${compact ? 'tv-pnl-mob-only-cell' : 'is-num tv-pnl-col-lg'}" style="border-bottom:1px solid ${theme.border};color:${sb.gross >= 0 ? '#089981' : '#f23645'};">${fmtSigned(sb.gross, sym)}</td>
                        <td data-col="chg" class="is-num" style="border-bottom:1px solid ${theme.border};color:#f23645;">-${sym}${fmtNum(sb.charges, 2)}</td>
                        <td data-col="net" class="is-num" style="border-bottom:1px solid ${theme.border};font-weight:700;color:${netCol};"><span class="tv-pnl-net-wrap">${compact ? '' : `<span class="tv-pnl-mag-track"><i style="width:${magPct.toFixed(0)}%;background:${netCol};"></i></span>`}<span>${fmtSigned(sb.net, sym)}</span></span></td>
                    </tr>`;
            }).join('') : `<tr><td colspan="${compact ? 4 : 6}" style="padding:26px 12px;text-align:center;color:${theme.muted};font-size:11.5px;">No symbols match "${esc(st.search)}".</td></tr>`;
            const colgroup = compact
                ? `<colgroup><col style="width:36%"><col style="width:11%"><col style="width:11%"><col style="width:18%"><col style="width:24%"></colgroup>`
                : `<colgroup><col style="width:32%"><col style="width:8%"><col style="width:14%"><col class="tv-pnl-col-lg" style="width:14%"><col style="width:13%"><col style="width:19%"></colgroup>`;
            return `
                <div class="tv-pnl-exp-scroll tv-pnl-tbl-scroll" style="max-height:${maxH};min-height:${minH};">
                    <table class="tv-bp-table tv-pnl-mob-tbl tv-pnl-tbl-sym tv-pnl-exp-tbl">
                        ${colgroup}
                        <thead><tr>
                            ${sortBtn('symbols', 'sym', 'Symbol', st.symSort, theme, false, 'asc')}
                            ${sortBtn('symbols', 'trades', 'Trades', st.symSort, theme, true)}
                            ${sortBtn('symbols', 'wr', 'Win%', st.symSort, theme, true)}
                            ${compact ? '' : `<th class="is-num tv-pnl-col-lg" style="background:${theme.subBg};border-bottom:1px solid ${theme.border};color:${theme.muted};"><button type="button" class="tv-pnl-th-sort" data-sort-scope="symbols" data-sort-field="gross" data-sort-def="desc"><span>Gross</span><span class="tv-pnl-sort-ind${st.symSort.startsWith('gross_') ? ' is-on' : ''}" style="${st.symSort.startsWith('gross_') ? `color:${theme.accent};` : ''}">${st.symSort === 'gross_asc' ? '▲' : (st.symSort === 'gross_desc' ? '▼' : '↕')}</span></button></th>`}
                            ${sortBtn('symbols', 'chg', 'Charges', st.symSort, theme, true)}
                            ${sortBtn('symbols', 'net', 'Net P&L', st.symSort, theme, true)}
                        </tr></thead>
                        <tbody>${rowsHtml}</tbody>
                    </table>
                </div>
                ${pg.html}`;
        };

        const renderPeriodsPane = (compact) => {
            const pg = sortedPeriods.length > 50 ? renderPager('pnl_periods', sortedPeriods, periodsPgState, theme) : { rows: sortedPeriods, html: '' };
            const rowsHtml = pg.rows.length ? pg.rows.map((b) => {
                const wr = b.trades.length > 0 ? (b.wins / b.trades.length) * 100 : 0;
                const isSel = selPeriodKey === b.key;
                const netCol = b.net >= 0 ? '#089981' : '#f23645';
                const magPct = Math.max(4, Math.min(100, (Math.abs(b.net) / maxPerAbs) * 100));
                return `
                    <tr class="tv-bp-pnl-period-row" data-period-key="${esc(b.key)}" style="cursor:pointer;background:${isSel ? (theme.isDark ? 'rgba(41,98,255,0.18)' : 'rgba(41,98,255,0.09)') : 'transparent'};" title="Click to filter trades to ${esc(b.label)}">
                        <td data-col="period" class="tv-pnl-cell-trunc" style="border-bottom:1px solid ${theme.border};"><strong>${esc(b.label)}</strong>${isSel ? ` <span class="tv-bp-pill" style="background:rgba(41,98,255,0.16);color:${theme.accent};font-size:9px;">Active</span>` : ''}</td>
                        <td data-col="trades" class="is-num" style="border-bottom:1px solid ${theme.border};">${b.trades.length}${compact ? '' : ` <span style="font-size:10px;color:${theme.muted};">(${b.wins}W/${b.losses}L)</span>`}</td>
                        <td data-col="wr" class="is-num" style="border-bottom:1px solid ${theme.border};">${fmtNum(wr, 0)}%${compact ? '' : `<span class="tv-pnl-mini-bar"><i style="width:${Math.min(100, Math.max(0, wr)).toFixed(0)}%;background:#089981;"></i></span>`}</td>
                        ${compact ? '' : `<td class="is-num tv-pnl-col-xl" style="border-bottom:1px solid ${theme.border};color:#089981;">${fmtSigned(b.best, sym)}</td>`}
                        ${compact ? '' : `<td class="is-num tv-pnl-col-xl" style="border-bottom:1px solid ${theme.border};color:#f23645;">${fmtSigned(b.worst, sym)}</td>`}
                        <td data-col="gross" class="is-num" style="border-bottom:1px solid ${theme.border};color:${b.gross >= 0 ? '#089981' : '#f23645'};">${fmtSigned(b.gross, sym)}</td>
                        <td data-col="chg" class="is-num" style="border-bottom:1px solid ${theme.border};color:#f23645;">-${sym}${fmtNum(b.charges, 2)}</td>
                        <td data-col="net" class="is-num" style="border-bottom:1px solid ${theme.border};font-weight:700;color:${netCol};"><span class="tv-pnl-net-wrap">${compact ? '' : `<span class="tv-pnl-mag-track"><i style="width:${magPct.toFixed(0)}%;background:${netCol};"></i></span>`}<span>${fmtSigned(b.net, sym)}</span></span></td>
                    </tr>`;
            }).join('') : `<tr><td colspan="${compact ? 6 : 8}" style="padding:26px 12px;text-align:center;color:${theme.muted};font-size:11.5px;">No periods in this range.</td></tr>`;
            const colgroup = compact
                ? `<colgroup><col style="width:28%"><col style="width:12%"><col style="width:11%"><col style="width:16%"><col style="width:15%"><col style="width:18%"></colgroup>`
                : `<colgroup><col style="width:17%"><col style="width:10%"><col style="width:12%"><col class="tv-pnl-col-xl" style="width:11%"><col class="tv-pnl-col-xl" style="width:11%"><col style="width:12%"><col style="width:11%"><col style="width:16%"></colgroup>`;
            return `
                <div class="tv-pnl-exp-scroll tv-pnl-tbl-scroll" style="max-height:${maxH};min-height:${minH};">
                    <table class="tv-bp-table tv-pnl-mob-tbl tv-pnl-tbl-summary tv-pnl-exp-tbl">
                        ${colgroup}
                        <thead><tr>
                            ${sortBtn('periods', 'time', 'Period', st.periodSort, theme, false, 'desc')}
                            ${sortBtn('periods', 'trades', 'Trades', st.periodSort, theme, true)}
                            ${sortBtn('periods', 'wr', 'Win%', st.periodSort, theme, true)}
                            ${compact ? '' : `<th class="is-num tv-pnl-col-xl" style="background:${theme.subBg};border-bottom:1px solid ${theme.border};color:${theme.muted};">Best</th>`}
                            ${compact ? '' : `<th class="is-num tv-pnl-col-xl" style="background:${theme.subBg};border-bottom:1px solid ${theme.border};color:${theme.muted};">Worst</th>`}
                            ${sortBtn('periods', 'gross', 'Gross', st.periodSort, theme, true)}
                            ${sortBtn('periods', 'chg', 'Charges', st.periodSort, theme, true)}
                            ${sortBtn('periods', 'net', 'Net P&L', st.periodSort, theme, true)}
                        </tr></thead>
                        <tbody>${rowsHtml}</tbody>
                    </table>
                </div>
                ${pg.html}`;
        };

        const tabBtn = (id, label, count) => {
            const on = effLayout === 'tabs' && activeTab === id;
            const stBtn = on ? `background:${theme.bg};color:${theme.text};box-shadow:0 1px 2px rgba(0,0,0,0.12);` : `color:${theme.muted};`;
            return `<button type="button" class="tv-pnl-exp-tab" data-exp-tab="${id}" style="${stBtn}"><span>${esc(label)}</span><span class="tv-pnl-exp-cnt">${count.toLocaleString()}</span></button>`;
        };
        const outPill = (id, label) => {
            const on = st.outcome === id;
            const s = on ? `background:${id === 'win' ? 'rgba(8,153,129,0.16)' : (id === 'loss' ? 'rgba(242,54,69,0.16)' : theme.accent)};color:${id === 'all' ? '#fff' : (id === 'win' ? '#089981' : '#f23645')};border-color:transparent;font-weight:700;` : `background:${theme.bg};color:${theme.muted};border-color:${theme.border};`;
            return `<button type="button" class="tv-bp-btn tv-pnl-exp-pill" data-exp-outcome="${id}" style="${s}">${label}</button>`;
        };
        const searchPh = activeTab === 'symbols' ? 'Filter symbol…' : 'Search symbol / side…';
        const showSearch = effLayout === 'split' || activeTab !== 'periods';
        const showOutcome = effLayout === 'split' || activeTab === 'trades';
        const periodChip = selPeriod ? `<button type="button" class="tv-bp-btn tv-bp-pnl-clear-period" style="height:22px;padding:0 7px;font-size:10px;background:rgba(41,98,255,0.12);color:${theme.accent};border-color:rgba(41,98,255,0.35);">Period: ${esc(selPeriod.label)} ✕</button>` : '';
        const jumpBtn = (effLayout === 'tabs' && activeTab === 'symbols' && symChipHtml)
            ? `<button type="button" class="tv-bp-btn tv-pnl-exp-pill" data-exp-tab="trades" style="background:${theme.accent};color:#fff;border-color:transparent;">View Trades (${filteredTrades.length}) →</button>`
            : '';

        const toolbarHtml = `
            <div class="tv-pnl-exp-bar" style="background:${theme.subBg};border-bottom:1px solid ${theme.border};">
                <div class="tv-pnl-exp-left">
                    <div class="tv-pnl-exp-tabs tv-pnl-exp-seg" style="background:${theme.isDark ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.06)'};border:1px solid ${theme.border};">
                        ${tabBtn('trades', 'Trades', filteredTrades.length)}
                        ${tabBtn('symbols', 'Symbols', filteredSymbols.length)}
                        ${tabBtn('periods', granTitle, sortedPeriods.length)}
                    </div>
                    ${periodChip}${symChipHtml}${jumpBtn}
                </div>
                <div class="tv-pnl-exp-right">
                    ${showOutcome ? `<div style="display:inline-flex;gap:3px;">${outPill('all', 'All')}${outPill('win', 'Win')}${outPill('loss', 'Loss')}</div>` : ''}
                    ${showSearch ? `<span class="tv-pnl-exp-search-wrap">
                        <span class="tv-pnl-exp-search-ico" style="color:${theme.muted};"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg></span>
                        <input type="text" class="tv-pnl-exp-search" value="${esc(st.search)}" placeholder="${searchPh}" aria-label="Search P&L table" style="border:1px solid ${theme.border};background:${theme.bg};color:${theme.text};" />
                        ${st.search ? `<button type="button" class="tv-pnl-exp-search-clr" title="Clear search" style="color:${theme.muted};">✕</button>` : ''}
                    </span>` : ''}
                    <button type="button" class="tv-bp-btn tv-pnl-exp-pill tv-pnl-exp-layout-btn" data-exp-layout="${effLayout === 'split' ? 'tabs' : 'split'}" title="Switch between Full-Width Tabs and 2-Column Split" style="background:${effLayout === 'split' ? 'rgba(41,98,255,0.14)' : theme.bg};color:${effLayout === 'split' ? theme.accent : theme.text};border-color:${effLayout === 'split' ? 'rgba(41,98,255,0.38)' : theme.border};">${effLayout === 'split' ? '▤ Tabs' : '▥ Split'}</button>
                    <button type="button" class="tv-bp-btn tv-pnl-exp-pill tv-pnl-exp-focus-btn" data-exp-focus="${st.expanded ? '0' : '1'}" title="${st.expanded ? 'Show KPIs & Charts' : 'Maximize Table Area'}" style="background:${st.expanded ? theme.accent : theme.bg};color:${st.expanded ? '#fff' : theme.text};border-color:${st.expanded ? 'transparent' : theme.border};">${st.expanded ? '⤡ Show Charts' : '⤢ Focus Table'}</button>
                </div>
            </div>`;

        let bodyHtml;
        if (effLayout === 'split') {
            const side = st.splitSide === 'periods' ? 'periods' : 'symbols';
            const sideBtn = (id, label, cnt) => `<button type="button" class="tv-pnl-exp-tab" data-exp-side="${id}" style="${side === id ? `background:${theme.bg};color:${theme.text};box-shadow:0 1px 2px rgba(0,0,0,0.12);` : `color:${theme.muted};`}"><span>${label}</span><span class="tv-pnl-exp-cnt">${cnt}</span></button>`;
            bodyHtml = `
                <div class="tv-pnl-exp-split" style="padding:10px;">
                    <div class="tv-pnl-exp-pane" style="border:1px solid ${theme.border};background:${theme.bg};">
                        <div class="tv-pnl-exp-pane-hdr" style="background:${theme.subBg};border-bottom:1px solid ${theme.border};">
                            <div class="tv-pnl-exp-seg" style="background:${theme.isDark ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.06)'};border:1px solid ${theme.border};">
                                ${sideBtn('symbols', 'Symbols', filteredSymbols.length)}${sideBtn('periods', granTitle, sortedPeriods.length)}
                            </div>
                            <span style="font-size:10px;color:${theme.muted};">Click row to filter</span>
                        </div>
                        ${side === 'periods' ? renderPeriodsPane(true) : renderSymbolsPane(true)}
                    </div>
                    <div class="tv-pnl-exp-pane" style="border:1px solid ${theme.border};background:${theme.bg};">
                        <div class="tv-pnl-exp-pane-hdr" style="background:${theme.subBg};border-bottom:1px solid ${theme.border};">
                            <strong>Trades (${filteredTrades.length.toLocaleString()})</strong>
                            <span style="font-size:10px;color:${theme.muted};">Click row for breakdown</span>
                        </div>
                        ${renderTradesPane(true)}
                    </div>
                </div>`;
        } else {
            bodyHtml = activeTab === 'symbols'
                ? renderSymbolsPane(false)
                : (activeTab === 'periods' ? renderPeriodsPane(false) : renderTradesPane(false));
        }

        return {
            shownTrades: filteredTrades,
            isExpanded: st.expanded,
            html: `<div class="tv-pnl-explorer tv-pnl-card" style="border:1px solid ${theme.border};background:${theme.bg};--tv-pnl-row-hover:${rowHover};">${toolbarHtml}${bodyHtml}</div>`
        };
    }

    let _searchDebounce = null;
    function bind(slot, ctx) {
        if (!slot || !ctx || typeof ctx.getState !== 'function' || typeof ctx.updateState !== 'function') return;
        const patch = (next, resetPgKey) => ctx.updateState({ ...normalizeState(ctx.getState()), ...next }, resetPgKey);
        slot.querySelectorAll('[data-exp-tab]').forEach((btn) => {
            btn.onclick = () => patch({ tab: btn.getAttribute('data-exp-tab') || 'trades', layout: 'tabs' });
        });
        slot.querySelectorAll('[data-exp-side]').forEach((btn) => {
            btn.onclick = () => patch({ splitSide: btn.getAttribute('data-exp-side') || 'symbols' });
        });
        slot.querySelectorAll('[data-exp-outcome]').forEach((btn) => {
            btn.onclick = () => patch({ outcome: btn.getAttribute('data-exp-outcome') || 'all' }, 'pnl_trades');
        });
        slot.querySelectorAll('[data-exp-layout]').forEach((btn) => {
            btn.onclick = () => patch({ layout: btn.getAttribute('data-exp-layout') === 'split' ? 'split' : 'tabs' });
        });
        slot.querySelectorAll('[data-exp-focus]').forEach((btn) => {
            btn.onclick = () => patch({ expanded: btn.getAttribute('data-exp-focus') === '1' });
        });
        slot.querySelectorAll('.tv-pnl-th-sort').forEach((btn) => {
            btn.onclick = () => {
                const scope = btn.getAttribute('data-sort-scope');
                const field = btn.getAttribute('data-sort-field');
                const defDir = btn.getAttribute('data-sort-def') || 'desc';
                const cur = normalizeState(ctx.getState());
                if (scope === 'trades') patch({ tradeSort: nextSort(cur.tradeSort, field, defDir) }, 'pnl_trades');
                else if (scope === 'symbols') patch({ symSort: nextSort(cur.symSort, field, defDir) }, 'pnl_symbols');
                else if (scope === 'periods') patch({ periodSort: nextSort(cur.periodSort, field, defDir) }, 'pnl_periods');
            };
        });
        const inp = slot.querySelector('.tv-pnl-exp-search');
        if (inp) {
            inp.oninput = () => {
                const val = inp.value;
                const pos = inp.selectionStart != null ? inp.selectionStart : val.length;
                clearTimeout(_searchDebounce);
                _searchDebounce = setTimeout(() => {
                    patch({ search: val }, 'both');
                    requestAnimationFrame(() => {
                        const ni = slot.querySelector('.tv-pnl-exp-search');
                        if (ni) { ni.focus(); try { ni.setSelectionRange(pos, pos); } catch (_) {} }
                    });
                }, 140);
            };
            inp.onkeydown = (e) => {
                if (e.key === 'Escape' && inp.value) {
                    e.preventDefault();
                    clearTimeout(_searchDebounce);
                    patch({ search: '' }, 'both');
                }
            };
        }
        const clr = slot.querySelector('.tv-pnl-exp-search-clr');
        if (clr) {
            clr.onclick = () => {
                clearTimeout(_searchDebounce);
                patch({ search: '' }, 'both');
                requestAnimationFrame(() => { const ni = slot.querySelector('.tv-pnl-exp-search'); if (ni) ni.focus(); });
            };
        }
    }

    function stateSig(pts) {
        const s = pts || {};
        return `${s.tab || 'trades'}:${s.splitSide || 'symbols'}:${s.layout || 'tabs'}:${s.expanded ? 1 : 0}:${s.outcome || 'all'}:${s.search || ''}:${s.tradeSort || ''}:${s.symSort || ''}:${s.periodSort || ''}`;
    }

    function bindPanel(slot, panel, brokerKey) {
        if (!slot || !panel) return;
        bind(slot, {
            getState: () => panel.pnlTableState,
            updateState: (next, resetPgKey) => {
                panel.pnlTableState = next;
                if (resetPgKey === 'both') { panel.setPg('pnl_trades', { page: 1 }); panel.setPg('pnl_symbols', { page: 1 }); }
                else if (resetPgKey) panel.setPg(resetPgKey, { page: 1 });
                panel.renderOrPatch(brokerKey, true);
            }
        });
    }

    global.TVPnlTablesView = {
        getDefaultState,
        normalizeState,
        stateSig,
        filterAndSortTrades,
        filterAndSortSymbols,
        sortPeriods,
        renderExplorerHtml,
        bind,
        bindPanel
    };
})(window);
