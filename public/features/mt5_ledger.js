/**
 * MT5 Historical Balance & Cash-Flow Ledger
 *
 * Builds a chronological, reconciled balance-change ledger from MT5 deals
 * (Deposits, Withdrawals, Credits/Bonuses, Trade Settlements, Open Fees, Adjustments)
 * matching Fyers Ledger's KPI cards, category filter pills, and paginated table.
 */
(function (global) {
    'use strict';

    const CAT_ORDER = ['deposit', 'withdrawal', 'credit_bonus', 'trade_settle', 'entry_fee', 'adjustment'];
    const CAT_LABELS = {
        deposit: 'Deposit',
        withdrawal: 'Withdrawal',
        credit_bonus: 'Credit / Bonus',
        trade_settle: 'Trade Settlement',
        entry_fee: 'Open Comm / Fee',
        adjustment: 'Adjustment',
    };

    function escHtml(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function fmtNum(v, dec = 2) {
        const n = Number(v);
        if (!Number.isFinite(n)) return '0.00';
        return n.toLocaleString('en-IN', { minimumFractionDigits: dec, maximumFractionDigits: dec });
    }

    function fmtSigned(v, sym = '$', dec = 2) {
        const n = Number(v || 0);
        if (!Number.isFinite(n) || Math.abs(n) < 0.0005) return `${sym}0.00`;
        return `${n >= 0 ? '+' : '-'}${sym}${fmtNum(Math.abs(n), dec)}`;
    }

    function classifyDeal(d) {
        const tp = String((d && d.type) || '').toUpperCase();
        const sym = String((d && d.symbol) || '').toUpperCase().trim();
        const en = String((d && d.entry) || '').toUpperCase();
        const delta = Math.round((Number(d.profit || 0) + Number(d.swap || 0) + Number(d.commission || 0) + Number(d.fee || 0)) * 100) / 100;

        if (tp === 'CREDIT' || tp === 'BONUS' || sym === 'CREDIT') {
            return { catId: 'credit_bonus', label: CAT_LABELS.credit_bonus, delta, isCashFlow: true };
        }
        if (tp === 'CHARGE' || tp === 'CORRECTION') {
            return { catId: 'adjustment', label: CAT_LABELS.adjustment, delta, isCashFlow: false };
        }
        if (tp === 'BALANCE' || sym === 'BALANCE' || !sym) {
            if (delta >= 0) return { catId: 'deposit', label: CAT_LABELS.deposit, delta, isCashFlow: true };
            return { catId: 'withdrawal', label: CAT_LABELS.withdrawal, delta, isCashFlow: true };
        }
        if (en === 'IN') {
            if (Math.abs(delta) < 0.005) return null; // Zero-impact entry deal
            return { catId: 'entry_fee', label: CAT_LABELS.entry_fee, delta, isCashFlow: false };
        }
        return { catId: 'trade_settle', label: CAT_LABELS.trade_settle, delta, isCashFlow: false };
    }

    let _ledgerMemo = null;

    function buildMt5Ledger(deals, liveBalance = 0) {
        const arr = Array.isArray(deals) ? deals : [];
        const balNum = Math.round(Number(liveBalance || 0) * 100) / 100;
        const m = _ledgerMemo;
        if (m && m.ref === arr && m.len === arr.length && m.first === arr[0] && m.last === arr[arr.length - 1] && m.bal === balNum) {
            return m.result;
        }

        const chron = [];
        for (let i = 0; i < arr.length; i++) {
            const d = arr[i];
            if (!d) continue;
            const cls = classifyDeal(d);
            if (!cls) continue;
            const tMs = Number(d.time || 0);
            chron.push({
                d,
                tMs,
                ticket: Number(d.ticket || 0),
                catId: cls.catId,
                catLabel: cls.label,
                isCashFlow: cls.isCashFlow,
                delta: cls.delta,
                gross: Math.round(Number(d.profit || 0) * 100) / 100,
                swap: Math.round(Number(d.swap || 0) * 100) / 100,
                comm: Math.round((Number(d.commission || 0) + Number(d.fee || 0)) * 100) / 100,
            });
        }
        chron.sort((a, b) => (a.tMs - b.tMs) || (a.ticket - b.ticket));

        let totalDelta = 0;
        let deposits = 0;
        let withdrawals = 0;
        let credits = 0;
        let tradingGross = 0;
        let tradingSwap = 0;
        let tradingComm = 0;
        let tradingNet = 0;
        let adjustments = 0;

        for (let i = 0; i < chron.length; i++) {
            const row = chron[i];
            totalDelta += row.delta;
            if (row.catId === 'deposit') deposits += row.delta;
            else if (row.catId === 'withdrawal') withdrawals += Math.abs(row.delta);
            else if (row.catId === 'credit_bonus') credits += row.delta;
            else if (row.catId === 'adjustment') adjustments += row.delta;
            else {
                tradingGross += row.gross;
                tradingSwap += row.swap;
                tradingComm += row.comm;
                tradingNet += row.delta;
            }
        }

        const r2 = (x) => Math.round(x * 100) / 100;
        totalDelta = r2(totalDelta);
        const openingBalance = r2(balNum - totalDelta);
        let runBal = openingBalance;
        const catCounts = new Map();

        const entriesDesc = new Array(chron.length);
        for (let i = 0; i < chron.length; i++) {
            const c = chron[i];
            runBal = r2(runBal + c.delta);
            catCounts.set(c.catId, (catCounts.get(c.catId) || 0) + 1);
            const rawSym = String(c.d.symbol || 'BALANCE');
            const side = String(c.d.type || '').toUpperCase();
            const vol = Number(c.d.volume || 0);
            const px = Number(c.d.price || 0);
            const descParts = [];
            if (rawSym !== 'BALANCE' && side !== 'BALANCE' && side !== 'CREDIT') {
                descParts.push(`${side} ${vol > 0 ? vol.toFixed(2) : ''} ${rawSym}`.trim());
                if (px > 0) descParts.push(`@ ${Number(px.toFixed(6))}`);
            }
            if (c.d.comment) descParts.push(String(c.d.comment));
            entriesDesc[chron.length - 1 - i] = {
                ticket: c.d.ticket || '',
                order: c.d.order || '',
                positionId: c.d.position_id || '',
                symbol: rawSym,
                type: side,
                catId: c.catId,
                catLabel: c.catLabel,
                time: c.tMs,
                credit: c.delta > 0 ? c.delta : 0,
                debit: c.delta < 0 ? Math.abs(c.delta) : 0,
                delta: c.delta,
                gross: c.gross,
                swap: c.swap,
                comm: c.comm,
                runningBalance: runBal,
                description: descParts.join(' · ') || c.catLabel,
            };
        }

        const categories = CAT_ORDER
            .filter((id) => (catCounts.get(id) || 0) > 0)
            .map((id) => ({ id, label: CAT_LABELS[id], count: catCounts.get(id) || 0 }));

        const result = {
            entries: entriesDesc,
            categories,
            summary: {
                openingBalance: Math.abs(openingBalance) < 0.02 ? 0 : openingBalance,
                closingBalance: runBal,
                netChange: r2(runBal - (Math.abs(openingBalance) < 0.02 ? 0 : openingBalance)),
                deposits: r2(deposits),
                withdrawals: r2(withdrawals),
                credits: r2(credits),
                netFundsFlow: r2(deposits + credits - withdrawals),
                tradingGross: r2(tradingGross),
                tradingSwap: r2(tradingSwap),
                tradingComm: r2(tradingComm),
                tradingNet: r2(tradingNet),
                adjustments: r2(adjustments),
            }
        };
        _ledgerMemo = { ref: arr, len: arr.length, first: arr[0], last: arr[arr.length - 1], bal: balNum, result };
        return result;
    }

    function renderHtml({ snap, state, theme, thStyle, formatTime, matchesDate, matchesSym }) {
        const sym = (snap && snap.currencySym) || '$';
        const deals = (snap && Array.isArray(snap.history)) ? snap.history : [];
        if (!deals.length) {
            return `
                <div style="padding:32px;text-align:center;color:${theme.muted};display:flex;flex-direction:column;align-items:center;gap:10px;">
                    <span>Load MT5 deal history to inspect your chronological Deposits, Withdrawals, Credits &amp; Running Balance Ledger.</span>
                    <button type="button" class="tv-bp-btn tv-bp-load-history" style="background:${theme.accent};color:#fff;height:28px;padding:0 14px;">Load Account History</button>
                </div>
            `;
        }

        const built = buildMt5Ledger(deals, snap ? snap.balance : 0);
        const allEntries = built.entries;
        const s = built.summary;
        const selTypes = state && state.selectedTypes instanceof Set ? state.selectedTypes : null;
        const isNone = selTypes !== null && selTypes.size === 0;
        const isAll = selTypes === null || (built.categories.length > 0 && built.categories.every((c) => selTypes.has(c.id)));
        const txMode = (state && state.txFilter) || 'all';
        const q = String((state && state.symbolFilter) || '').trim().toLowerCase();
        const kit = typeof global !== 'undefined' ? global.TVBrokerUIKit : null;
        const page = Number((state && state.page) || 1);
        const pageSize = Number((state && state.pageSize) || 100);

        const filtered = [];
        let filtCr = 0;
        let filtDr = 0;
        let crCnt = 0;
        let drCnt = 0;
        for (let i = 0; i < allEntries.length; i++) {
            const e = allEntries[i];
            if (typeof matchesDate === 'function' && !matchesDate(e)) continue;
            if (txMode === 'credit' && !(e.credit > 0)) continue;
            if (txMode === 'debit' && !(e.debit > 0)) continue;
            if (selTypes !== null && !selTypes.has(e.catId)) continue;
            if (typeof matchesSym === 'function' && state && state.hasSymFilter && e.symbol !== 'BALANCE' && !matchesSym(e.symbol)) continue;
            if (q && !(e.symbol.toLowerCase().includes(q) || e.catLabel.toLowerCase().includes(q) || String(e.ticket).includes(q) || e.description.toLowerCase().includes(q))) continue;
            filtered.push(e);
            if (e.credit > 0) { filtCr += e.credit; crCnt++; }
            if (e.debit > 0) { filtDr += e.debit; drCnt++; }
        }

        const r2 = (v) => Math.round(v * 100) / 100;
        const filtNet = r2(filtCr - filtDr);
        const cardStyle = `border:1px solid ${theme.border};background:${theme.bg};`;
        const chipBase = (on) => `height:23px;min-block-size:23px;padding:0 9px;border-radius:999px;border:1px solid ${on ? theme.accent : theme.border};background:${on ? (theme.isDark ? 'rgba(41,98,255,0.22)' : 'rgba(41,98,255,0.10)') : theme.bg};color:${on ? theme.accent : theme.muted};font-size:10.5px;font-weight:600;cursor:pointer;`;
        const pg = (kit && typeof kit.paginate === 'function')
            ? kit.paginate(filtered, page, pageSize)
            : { rows: filtered.slice(0, pageSize), total: filtered.length, page: 1, pageSize, totalPages: 1, start: 0, end: Math.min(filtered.length, pageSize) };
        const shown = pg.rows;
        const pagerHtml = (kit && typeof kit.renderPaginationHtml === 'function')
            ? kit.renderPaginationHtml('mt5_ledger', pg, theme)
            : '';

        const feeParts = [`Gross ${fmtSigned(s.tradingGross, sym)}`];
        if (Math.abs(s.tradingSwap) >= 0.01) feeParts.push(`Swap ${fmtSigned(s.tradingSwap, sym)}`);
        if (Math.abs(s.tradingComm) >= 0.01) feeParts.push(`Comm ${fmtSigned(s.tradingComm, sym)}`);

        return `
            <div class="tv-bp-ledger-summary tv-bp-ledger-kpis" style="background:${theme.subBg};border-bottom:1px solid ${theme.border};">
                <div class="tv-bp-ledger-kpi-card" style="${cardStyle}" title="Reconciled MT5 balance from historical deals">
                    <span class="tv-bp-ledger-kpi-lbl" style="color:${theme.muted};">Closing Balance</span>
                    <span class="tv-bp-ledger-kpi-val" style="color:${theme.accent};">${escHtml(sym)}${fmtNum(s.closingBalance, 2)}</span>
                    <span class="tv-bp-ledger-kpi-sub" style="color:${theme.muted};">Prior ${escHtml(sym)}${fmtNum(s.openingBalance, 2)} · Net Δ <strong style="color:${s.netChange >= 0 ? '#089981' : '#f23645'};">${fmtSigned(s.netChange, sym)}</strong></span>
                </div>
                <div class="tv-bp-ledger-kpi-card" style="${cardStyle}" title="Deposits + Credits minus Withdrawals">
                    <span class="tv-bp-ledger-kpi-lbl" style="color:${theme.muted};">Net Funds Flow</span>
                    <span class="tv-bp-ledger-kpi-val" style="color:${s.netFundsFlow >= 0 ? '#089981' : '#f23645'};">${fmtSigned(s.netFundsFlow, sym)}</span>
                    <span class="tv-bp-ledger-kpi-sub" style="color:${theme.muted};">Dep <span style="color:#089981;">+${escHtml(sym)}${fmtNum(s.deposits + s.credits, 2)}</span> · Wdr <span style="color:${s.withdrawals > 0 ? '#f23645' : theme.muted};">${s.withdrawals > 0 ? `-${escHtml(sym)}${fmtNum(s.withdrawals, 2)}` : `${escHtml(sym)}0.00`}</span></span>
                </div>
                <div class="tv-bp-ledger-kpi-card" style="${cardStyle}" title="Realized trading profit + swap + commission/fees">
                    <span class="tv-bp-ledger-kpi-lbl" style="color:${theme.muted};">Trading &amp; Fees Net</span>
                    <span class="tv-bp-ledger-kpi-val" style="color:${s.tradingNet >= 0 ? '#089981' : '#f23645'};">${fmtSigned(s.tradingNet, sym)}</span>
                    <span class="tv-bp-ledger-kpi-sub" style="color:${theme.muted};">${escHtml(feeParts.join(' · '))}</span>
                </div>
                <div class="tv-bp-ledger-kpi-card" style="${cardStyle}" title="Sum of Credits &amp; Debits across visible rows">
                    <span class="tv-bp-ledger-kpi-lbl" style="color:${theme.muted};">${(txMode !== 'all' || !isAll || q) ? 'Filtered Flow' : 'Ledger Total Flow'}</span>
                    <span class="tv-bp-ledger-kpi-val" style="color:${filtNet >= 0 ? '#089981' : '#f23645'};">${fmtSigned(filtNet, sym)}</span>
                    <span class="tv-bp-ledger-kpi-sub" style="color:${theme.muted};">Cr <span style="color:#089981;">+${escHtml(sym)}${fmtNum(filtCr, 2)}</span> (${crCnt}) · Dr <span style="color:#f23645;">-${escHtml(sym)}${fmtNum(filtDr, 2)}</span> (${drCnt})</span>
                </div>
            </div>
            <div class="tv-bp-ledger-chips" style="padding:6px 14px;display:flex;align-items:center;flex-wrap:wrap;gap:5px;background:${theme.bg};border-bottom:1px solid ${theme.border};font-size:11px;">
                <span style="color:${theme.muted};font-size:10.5px;font-weight:600;margin-right:2px;">Entry Types:</span>
                <button type="button" class="tv-bp-btn tv-bp-mt5-ledger-cat-all" style="${chipBase(isAll)}">All</button>
                <button type="button" class="tv-bp-btn tv-bp-mt5-ledger-cat-none" style="${chipBase(isNone)}">None</button>
                <span class="tv-bp-sep" style="background:${theme.border};margin:0 2px;"></span>
                ${built.categories.map((c) => {
                    const on = selTypes === null || selTypes.has(c.id);
                    return `<button type="button" class="tv-bp-btn tv-bp-mt5-ledger-cat-btn" data-cat-id="${escHtml(c.id)}" aria-pressed="${on ? 'true' : 'false'}" style="${chipBase(on)}">${escHtml(c.label)} <span style="opacity:0.7;">(${c.count})</span></button>`;
                }).join('')}
                <span class="tv-bp-sep" style="background:${theme.border};margin:0 2px;"></span>
                <button type="button" class="tv-bp-btn tv-bp-mt5-ledger-tx" data-tx="all" style="${chipBase(txMode === 'all')}">Cr + Dr</button>
                <button type="button" class="tv-bp-btn tv-bp-mt5-ledger-tx" data-tx="credit" style="${chipBase(txMode === 'credit')}">Credits Only</button>
                <button type="button" class="tv-bp-btn tv-bp-mt5-ledger-tx" data-tx="debit" style="${chipBase(txMode === 'debit')}">Debits Only</button>
                <span style="margin-left:auto;color:${theme.muted};font-size:10.5px;">${filtered.length ? `<strong>${(pg.start + 1).toLocaleString()}–${pg.end.toLocaleString()}</strong> / ${filtered.length.toLocaleString()}` : '<strong>0</strong> / 0'}</span>
            </div>
            ${!filtered.length ? `<div style="padding:28px;text-align:center;color:${theme.muted};">${isNone ? 'No ledger entry types selected — click <strong>All</strong> above.' : 'No MT5 ledger entries match the active filters.'}</div>` : `
                <table class="tv-bp-table tv-bp-ledger-table">
                    <thead><tr>
                        <th style="${thStyle}">Time</th><th style="${thStyle}">Deal #</th><th style="${thStyle}">Category</th><th style="${thStyle}">Narration / Trade</th><th class="tv-bp-ledger-num" style="${thStyle}">Credit</th><th class="tv-bp-ledger-num" style="${thStyle}">Debit</th><th class="tv-bp-ledger-num" style="${thStyle}">Running Balance</th>
                    </tr></thead>
                    <tbody>
                        ${shown.map((l) => `
                            <tr>
                                <td style="border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;white-space:nowrap;">${escHtml(formatTime(l.time))}</td>
                                <td style="border-bottom:1px solid ${theme.border};color:${theme.muted};font-size:11px;white-space:nowrap;">#${escHtml(l.ticket)}</td>
                                <td style="border-bottom:1px solid ${theme.border};white-space:nowrap;"><span class="tv-bp-pill" style="background:${theme.pillBg};color:${theme.text};">${escHtml(l.catLabel)}</span></td>
                                <td class="tv-bp-ledger-desc" style="border-bottom:1px solid ${theme.border};" title="${escHtml(l.description)}">${escHtml(l.description)}</td>
                                <td class="tv-bp-ledger-num" style="border-bottom:1px solid ${theme.border};font-weight:700;color:${l.credit > 0 ? '#089981' : theme.muted};">${l.credit > 0 ? `+${escHtml(sym)}${fmtNum(l.credit, 2)}` : '—'}</td>
                                <td class="tv-bp-ledger-num" style="border-bottom:1px solid ${theme.border};font-weight:700;color:${l.debit > 0 ? '#f23645' : theme.muted};">${l.debit > 0 ? `-${escHtml(sym)}${fmtNum(l.debit, 2)}` : '—'}</td>
                                <td class="tv-bp-ledger-num" style="border-bottom:1px solid ${theme.border};font-weight:700;">${escHtml(sym)}${fmtNum(l.runningBalance, 2)}</td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
                ${pagerHtml}
            `}
        `;
    }

    function renderFromPanel(panel, snap, theme, thStyle) {
        const hasDateFilter = Boolean(panel.historyFromDate || panel.historyToDate);
        const hasSymFilter = Boolean((panel.selectedSymbols && panel.selectedSymbols.size > 0) || (panel.symbolFilter && panel.symbolFilter.trim()));
        return renderHtml({
            snap,
            state: {
                selectedTypes: panel.mt5LedgerSelectedTypes || null,
                txFilter: panel.mt5LedgerTxFilter || 'all',
                symbolFilter: panel.symbolFilter || '',
                hasSymFilter,
                page: (panel.getPg ? panel.getPg('mt5_ledger', 100).page : (panel.mt5LedgerPage || 1)),
                pageSize: (panel.getPg ? panel.getPg('mt5_ledger', 100).pageSize : (panel.mt5LedgerPageSize || 100)),
            },
            theme,
            thStyle,
            formatTime: (tMs) => panel.formatHistoryTime(tMs, snap),
            matchesDate: hasDateFilter ? (r) => panel.matchesHistoryDateFilter(r) : null,
            matchesSym: hasSymFilter ? (sym) => panel.matchesSymbolFilter(sym) : null,
        });
    }

    function bind(slot, panel, brokerKey, snap) {
        if (!slot || !panel) return;
        const resetPg = () => { if (panel.setPg) panel.setPg('mt5_ledger', { page: 1 }); panel.mt5LedgerPage = 1; };
        slot.querySelectorAll('.tv-bp-mt5-ledger-tx').forEach((btn) => {
            btn.onclick = () => { panel.mt5LedgerTxFilter = btn.getAttribute('data-tx') || 'all'; resetPg(); panel.renderOrPatch(brokerKey, true); };
        });
        slot.querySelectorAll('.tv-bp-mt5-ledger-cat-all').forEach((btn) => {
            btn.onclick = () => { panel.mt5LedgerSelectedTypes = null; resetPg(); panel.renderOrPatch(brokerKey, true); };
        });
        slot.querySelectorAll('.tv-bp-mt5-ledger-cat-none').forEach((btn) => {
            btn.onclick = () => { panel.mt5LedgerSelectedTypes = new Set(); resetPg(); panel.renderOrPatch(brokerKey, true); };
        });
        slot.querySelectorAll('.tv-bp-mt5-ledger-cat-btn').forEach((btn) => {
            btn.onclick = () => {
                const cid = btn.getAttribute('data-cat-id');
                if (!cid) return;
                const built = buildMt5Ledger(snap.history, snap.balance);
                const allCats = built ? built.categories.map((c) => c.id) : [];
                if (!(panel.mt5LedgerSelectedTypes instanceof Set)) {
                    const next = new Set(allCats);
                    next.delete(cid);
                    panel.mt5LedgerSelectedTypes = next;
                } else {
                    if (panel.mt5LedgerSelectedTypes.has(cid)) panel.mt5LedgerSelectedTypes.delete(cid);
                    else panel.mt5LedgerSelectedTypes.add(cid);
                    if (allCats.length > 0 && allCats.every((c) => panel.mt5LedgerSelectedTypes.has(c))) panel.mt5LedgerSelectedTypes = null;
                }
                resetPg();
                panel.renderOrPatch(brokerKey, true);
            };
        });
    }

    global.TVMt5Ledger = {
        buildMt5Ledger,
        renderHtml,
        renderFromPanel,
        bind
    };
})(typeof window !== 'undefined' ? window : globalThis);
