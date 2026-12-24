/**
 * Instant Account Balance & Ledger Breakdown Helper (`window.TVBrokerAccountMenuDetails`)
 * -----------------------------------------------------------------------------------------
 * Pure helpers (exportable for `node --test`) + compact popover rendering for
 * `broker_panel_account_menu.js` so users see every account's balance, open counts,
 * per-ledger breakdown (`Live` / `Replay` / `BT`), and Strategy `HL`/`TV` details
 * instantly without opening accounts one by one.
 */
(function (root) {
    'use strict';

    const CSS_ID = 'tv-bamd-css';
    const esc = (v) => String(v == null ? '' : v)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

    function resolveCurrencySym(cur, fallback = '$') {
        const c = String(cur || '').trim().toUpperCase();
        if (c === 'INR') return '₹';
        if (c === 'EUR') return '€';
        if (c === 'GBP') return '£';
        if (c === 'JPY') return '¥';
        if (c === 'USD') return '$';
        return fallback || '$';
    }

    function fmtMoneyExact(v, sym = '$') {
        const n = Number(v);
        if (!Number.isFinite(n)) return '—';
        const abs = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: n % 1 === 0 ? 0 : 2, maximumFractionDigits: 2 });
        return `${n < 0 ? '−' : ''}${sym}${abs}`;
    }

    function fmtMoneyCompact(v, sym = '$') {
        const n = Number(v);
        if (!Number.isFinite(n)) return '—';
        const abs = Math.abs(n);
        if (abs >= 1000000) return `${n < 0 ? '−' : ''}${sym}${(abs / 1000000).toFixed(2).replace(/\.00$/, '')}M`;
        if (abs >= 10000) return `${n < 0 ? '−' : ''}${sym}${(abs / 1000).toFixed(abs % 1000 === 0 ? 0 : 1)}k`;
        return fmtMoneyExact(n, sym);
    }

    function fmtCountCompact(n) {
        const x = Number(n || 0);
        if (x >= 1000000) return `${(x / 1000000).toFixed(1).replace(/\.0$/, '')}M`;
        if (x >= 1000) return `${(x / 1000).toFixed(x >= 10000 ? 0 : 1).replace(/\.0$/, '')}k`;
        return String(Math.round(x));
    }

    function syncLabelFor(state) {
        const s = String(state || '').toLowerCase();
        if (s === 'deep_warmup') return { lbl: 'Deep hist', tone: 'warn' };
        if (s === 'modified') return { lbl: 'Modified', tone: 'warn' };
        if (s === 'offline') return { lbl: 'Offline', tone: 'mut' };
        if (s === 'catching_up' || s === 'fetching_gap') return { lbl: 'Syncing…', tone: 'acc' };
        if (s === 'synced') return { lbl: 'Synced', tone: 'ok' };
        return null;
    }

    function buildPaperBreakdown(a, pt = null, stStore = null, tp = null) {
        if (!a || !a.id) return null;
        const id = String(a.id);
        const cur = String(a.currency || 'USD').toUpperCase();
        const curSym = resolveCurrencySym(cur, '$');
        const isStrat = Boolean(a.persistentSandbox || stStore?.isPersistentSandboxId?.(id));
        if (isStrat) {
            const mSum = stStore?.getAccountModesSummarySync?.(id) || { bt: { hl: null, tv: null }, live: { hl: null, tv: null }, replay: { hl: null, tv: null }, activeModes: [] };
            const hl = mSum.bt.hl || mSum.live.hl || mSum.replay.hl || null;
            const tv = mSum.bt.tv || mSum.live.tv || mSum.replay.tv || null;
            const activeModes = [];
            if (mSum.bt.hl || mSum.bt.tv || tp?.hasModeLedgerData?.(id, 'backtest')) activeModes.push('BT');
            if (mSum.live.hl || mSum.live.tv || tp?.hasModeLedgerData?.(id, 'live')) activeModes.push('LIVE');
            if (mSum.replay.hl || mSum.replay.tv || tp?.hasModeLedgerData?.(id, 'replay')) activeModes.push('RPL');
            const pick = hl || tv;
            const metaCur = String(pick?.currency || cur || 'USD').toUpperCase();
            const mSym = resolveCurrencySym(metaCur, curSym);
            const mkSide = (m) => {
                if (!m) return null;
                return {
                    eq: Number(m.summary?.endingEquity ?? NaN),
                    netPnl: Number(m.summary?.netProfit ?? NaN),
                    wr: Number(m.summary?.winRate ?? NaN),
                    sigs: Number(m.signalCount || 0),
                    openPos: Number(m.summary?.openPosCount || 0),
                    sync: syncLabelFor(m.syncState),
                    sourceRes: String(m.barSource?.sourceRes || ''),
                    sizeBytes: Number(m.sizeBytes || 0),
                };
            };
            const srvLbl = stStore?.shortBrokerDisplay ? stStore.shortBrokerDisplay(a.boundBrokerLabel || a.boundServer || pick?.broker || '') : '';
            const totalSz = Number(mSum.bt.hl?.sizeBytes || 0) + Number(mSum.bt.tv?.sizeBytes || 0) + Number(mSum.live.hl?.sizeBytes || 0) + Number(mSum.live.tv?.sizeBytes || 0) + Number(mSum.replay.hl?.sizeBytes || 0) + Number(mSum.replay.tv?.sizeBytes || 0) || Number(a.snapshotSizeBytes || 0);
            return {
                kind: 'strategy',
                currency: metaCur,
                curSym: mSym,
                activeModes,
                hl: mkSide(hl),
                tv: mkSide(tv),
                tf: String(pick?.res || ''),
                srvLbl,
                sizeText: totalSz > 0 && stStore?.formatBytes ? stStore.formatBytes(totalSz) : '',
                syncPill: syncLabelFor(pick?.syncState || a.snapshotSyncState),
            };
        }

        const perm = String(a.replayPermission || 'both_isolated').toLowerCase();
        const showBt = root.TVPaperModeScopes?.hasBacktestLedger
            ? root.TVPaperModeScopes.hasBacktestLedger(a, pt, stStore)
            : Boolean(perm === 'all_isolated' || ((a.backtestScope?.posCount || 0) + (a.backtestScope?.ordCount || 0) > 0) || (pt?._historyMemCache?.get?.(`${id}::backtest`)?.length > 0) || root.TVIndicatorStrategyStore?.getConfigSync?.(id)?.indicatorName);
        const scopes = perm === 'all_isolated' || (perm === 'both_isolated' && showBt)
            ? ['main', 'replay', 'backtest']
            : (perm === 'both_isolated' ? ['main', 'replay'] : (perm === 'replay_dedicated' ? (showBt ? ['replay', 'backtest'] : ['replay']) : (showBt ? ['main', 'backtest'] : ['main'])));
        const ledgers = scopes.map((sc) => {
            const sum = (pt && typeof pt.getAccountSummary === 'function') ? pt.getAccountSummary(id, sc) : null;
            const scHot = sc === 'main' ? a.mainScope : (sc === 'replay' ? a.replayScope : a.backtestScope);
            const eq = Number(sum?.equity ?? scHot?.equity ?? a.equity ?? a.balance ?? a.initialBalance ?? 0);
            const bal = Number(sum?.balance ?? scHot?.balance ?? a.balance ?? a.initialBalance ?? 0);
            const pnl = Number(sum?.floatingPnl ?? scHot?.floatingPnl ?? 0);
            const pos = Number(sum?.openPositionsCount ?? scHot?.posCount ?? 0);
            const ord = Number(sum?.pendingOrdersCount ?? scHot?.ordCount ?? 0);
            return {
                scope: sc,
                label: sc === 'main' ? 'Live' : (sc === 'replay' ? 'Replay' : 'BT'),
                eq,
                bal,
                pnl,
                pos,
                ord,
            };
        });
        return { kind: 'normal', currency: cur, curSym, ledgers };
    }

    function formatPortfolioTotals(items) {
        const byCur = new Map();
        let pos = 0;
        let ord = 0;
        for (const it of (Array.isArray(items) ? items : [])) {
            if (!it) continue;
            pos += Number(it.posCnt || 0);
            ord += Number(it.ordCnt || 0);
            const eq = Number(it.eq);
            if (!Number.isFinite(eq)) continue;
            const c = String(it.currency || 'USD').toUpperCase();
            byCur.set(c, (byCur.get(c) || 0) + eq);
        }
        const eqParts = Array.from(byCur.entries()).map(([c, val]) => fmtMoneyCompact(val, resolveCurrencySym(c, '$')));
        return { eqText: eqParts.join(' · ') || '—', byCur: Object.fromEntries(byCur), pos, ord };
    }

    function ensureStyles() {
        if (typeof document === 'undefined' || !document.head || document.getElementById(CSS_ID)) return;
        const st = document.createElement('style');
        st.id = CSS_ID;
        st.textContent = `
            .tv-bamd-strip { display:flex; align-items:center; flex-wrap:wrap; gap:4px; padding:3px 0 1px 13px; }
            .tv-bamd-chip {
                display:inline-flex; align-items:center; gap:3px; height:18px; padding:0 6px;
                border-radius:5px; font-size:9.8px; font-weight:600; font-variant-numeric:tabular-nums;
                border:1px solid rgba(148,163,184,0.32); background:rgba(148,163,184,0.10);
                color:inherit; white-space:nowrap; line-height:1;
            }
            .tv-bamd-chip.is-click { cursor:pointer; transition:all .1s ease; }
            .tv-bamd-chip.is-click:hover { border-color:#2962ff; background:rgba(41,98,255,0.10); color:#2563eb; }
            .tv-bamd-chip.is-on { border-color:#2962ff; background:rgba(41,98,255,0.14); color:#2563eb; font-weight:700; }
            .tv-bamd-chip.is-hl { border-color:rgba(37,99,235,0.30); background:rgba(37,99,235,0.08); color:#1d4ed8; }
            .tv-bamd-chip.is-tv { border-color:rgba(5,150,105,0.30); background:rgba(5,150,105,0.08); color:#047857; }
            .tv-bamd-chip.is-warn { border-color:rgba(217,119,6,0.38); background:rgba(245,158,11,0.12); color:#b45309; }
            .tv-bamd-chip.is-ok { border-color:rgba(5,150,105,0.30); background:rgba(16,185,129,0.10); color:#047857; }
            .tv-bamd-pos { color:#047857; font-weight:700; }
            .tv-bamd-neg { color:#dc2626; font-weight:700; }
            .tv-bamd-ft-sum { display:flex; flex-direction:column; gap:1px; min-width:0; font-size:10px; line-height:1.25; font-variant-numeric:tabular-nums; }
            .tv-bamd-ft-sum b { font-size:10.5px; }
        `;
        document.head.appendChild(st);
    }

    function renderBreakdownHtml(it, activeScope = '') {
        const bd = it && it.breakdown;
        if (!bd) return '';
        const sym = bd.curSym || '$';
        if (bd.kind === 'normal' && Array.isArray(bd.ledgers) && bd.ledgers.length > 0) {
            return `<div class="tv-bamd-strip">${bd.ledgers.map((l) => {
                const isAct = it.isSelected && activeScope === l.scope;
                const cntTxt = (l.pos || l.ord) ? ` · ${l.pos}P${l.ord ? `/${l.ord}O` : ''}` : '';
                const pnlCls = l.pnl > 0 ? 'tv-bamd-pos' : (l.pnl < 0 ? 'tv-bamd-neg' : '');
                const pnlTxt = l.pnl ? ` <span class="${pnlCls}">${l.pnl > 0 ? '+' : ''}${fmtMoneyCompact(l.pnl, sym)}</span>` : '';
                return `<button type="button" class="tv-bamd-chip is-click${isAct ? ' is-on' : ''}" data-qa-scope="${esc(l.scope)}" data-id="${esc(it.id)}" title="Open ${esc(it.name)} → ${esc(l.label)} ledger (${esc(fmtMoneyExact(l.eq, sym))})">${esc(l.label)} <b>${esc(fmtMoneyCompact(l.eq, sym))}</b>${cntTxt}${pnlTxt}</button>`;
            }).join('')}</div>`;
        }
        if (bd.kind === 'strategy') {
            const parts = [];
            if (bd.hl) {
                const pCls = bd.hl.netPnl > 0 ? 'tv-bamd-pos' : (bd.hl.netPnl < 0 ? 'tv-bamd-neg' : '');
                const pnl = Number.isFinite(bd.hl.netPnl) && bd.hl.netPnl !== 0 ? ` <span class="${pCls}">${bd.hl.netPnl > 0 ? '+' : ''}${fmtMoneyCompact(bd.hl.netPnl, sym)}</span>` : '';
                const sig = bd.hl.sigs ? ` · ${fmtCountCompact(bd.hl.sigs)}` : '';
                parts.push(`<span class="tv-bamd-chip is-hl" title="Headless (HL) Ledger: ${esc(fmtMoneyExact(bd.hl.eq, sym))} · ${bd.hl.sigs.toLocaleString()} signals · ${bd.hl.openPos} open">HL <b>${esc(fmtMoneyCompact(bd.hl.eq, sym))}</b>${pnl}${sig}</span>`);
            }
            if (bd.tv) {
                const sig = bd.tv.sigs ? ` · ${fmtCountCompact(bd.tv.sigs)}` : '';
                parts.push(`<span class="tv-bamd-chip is-tv" title="TV Chart Ledger: ${esc(fmtMoneyExact(bd.tv.eq, sym))} · ${bd.tv.sigs.toLocaleString()} signals">TV <b>${esc(fmtMoneyCompact(bd.tv.eq, sym))}</b>${sig}</span>`);
            } else {
                parts.push(`<span class="tv-bamd-chip" style="opacity:.65;">TV —</span>`);
            }
            if (bd.syncPill) {
                parts.push(`<span class="tv-bamd-chip ${bd.syncPill.tone === 'warn' ? 'is-warn' : (bd.syncPill.tone === 'ok' ? 'is-ok' : '')}">${esc(bd.syncPill.lbl)}</span>`);
            }
            if (!parts.length) return '';
            return `<div class="tv-bamd-strip">${parts.join('')}</div>`;
        }
        return '';
    }

    function renderFooterSummaryHtml(items, totalSnapBytes = 0, fmtBytes = null) {
        const tot = formatPortfolioTotals(items);
        const snapTxt = totalSnapBytes > 0 && typeof fmtBytes === 'function' ? ` · Snapshots ${fmtBytes(totalSnapBytes)}` : '';
        const actTxt = (tot.pos || tot.ord) ? ` · ${tot.pos}P${tot.ord ? `/${tot.ord}O` : ''} open` : '';
        return `<div class="tv-bamd-ft-sum">
            <span>Total Equity: <b>${esc(tot.eqText)}</b></span>
            <span style="opacity:.78;">${items.length} acc${items.length === 1 ? '' : 's'}${esc(actTxt)}${esc(snapTxt)}</span>
        </div>`;
    }

    const api = {
        resolveCurrencySym,
        fmtMoneyExact,
        fmtMoneyCompact,
        fmtCountCompact,
        syncLabelFor,
        buildPaperBreakdown,
        formatPortfolioTotals,
        ensureStyles,
        renderBreakdownHtml,
        renderFooterSummaryHtml,
    };
    if (root) root.TVBrokerAccountMenuDetails = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
