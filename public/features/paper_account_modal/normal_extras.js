/**
 * Normal Paper Account Ledger Breakdown Section (`window.TVPaperAccountModalNormalExtras`)
 * -----------------------------------------------------------------------------------------
 * Renders per-ledger balance, open counts, and 1-click Open / Reset actions inside the
 * Normal Paper Rules modal (`Funds & Actions` tab) without bloating `paper_account_modal.js`.
 */
(function (root) {
    'use strict';

    const esc = (v) => String(v == null ? '' : v)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

    function renderLedgersSectionHtml(acc, engine, fmtMoney) {
        if (!acc || !engine) return '';
        const pms = root.TVPaperModeScopes;
        const perm = String(acc.replayPermission || 'both_isolated').toLowerCase();
        const showBt = pms?.hasBacktestLedger ? pms.hasBacktestLedger(acc, engine) : (perm === 'all_isolated');
        const scopes = perm === 'replay_dedicated'
            ? (showBt ? ['replay', 'backtest'] : ['replay'])
            : (perm === 'forward_only' || perm === 'live_only'
                ? (showBt ? ['main', 'backtest'] : ['main'])
                : (showBt ? ['main', 'replay', 'backtest'] : ['main', 'replay']));
        const cur = String(acc.currency || 'USD').toUpperCase();
        const rowsHtml = scopes.map((sc) => {
            const sum = engine.getAccountSummary ? engine.getAccountSummary(acc.id, sc) : {};
            const bal = Number(sum?.balance ?? acc.initialBalance ?? 100000);
            const eq = Number(sum?.equity ?? bal);
            const fPnl = Number(sum?.floatingPnl ?? 0);
            const pos = Number(sum?.openPositionsCount ?? 0);
            const ord = Number(sum?.pendingOrdersCount ?? 0);
            const lbl = sc === 'main' ? 'Live Ledger' : (sc === 'replay' ? 'Replay Ledger' : 'Backtest (BT)');
            const badgeCls = sc === 'main' ? 'ok' : (sc === 'replay' ? 'warn' : 'acc');
            const pnlCol = fPnl >= 0 ? '#059669' : '#dc2626';
            return `<div class="pm-lrow">
                <div class="pm-lrow-info">
                    <div class="pm-lrow-title"><span class="pm-pill ${badgeCls}">${sc === 'main' ? 'LIVE' : (sc === 'replay' ? 'REPLAY' : 'BT')}</span><span>${lbl}</span><strong>${esc(fmtMoney(eq, cur))}</strong></div>
                    <div class="pm-lrow-sub">Bal ${esc(fmtMoney(bal, cur))} · ${pos} pos / ${ord} ord · U.PnL <b style="color:${pnlCol};">${fPnl >= 0 ? '+' : ''}${esc(fmtMoney(fPnl, cur))}</b></div>
                </div>
                <div class="pm-seg">
                    <button type="button" class="pm-btn sm" data-pm-open-sc="${sc}">Open</button>
                    <button type="button" class="pm-btn sm warn" data-pm-wipe-sc="${sc}" title="Clean wipe only this ledger">Wipe</button>
                </div>
            </div>`;
        }).join('');
        return `<div class="pm-sec">
            <div class="pm-sec-t"><span>Isolated Ledgers (${scopes.length})</span><span style="font-size:10px;text-transform:none;font-weight:600;">${showBt ? 'BT active' : 'BT auto-unlocks when a strategy binds here'}</span></div>
            ${rowsHtml}
        </div>`;
    }

    function bindLedgersSection(overlay, acc, engine, closeModal, onRefresh) {
        if (!overlay || !acc || !engine) return;
        overlay.querySelectorAll('[data-pm-open-sc]').forEach((b) => {
            b.onclick = () => {
                const sc = b.getAttribute('data-pm-open-sc');
                if (sc && root.TVPaperModeScopes?.switchPaperScope) {
                    if (root.TVBrokerPanel) root.TVBrokerPanel.inspectedPaperAccountId = acc.id;
                    root.TVPaperModeScopes.switchPaperScope(acc.id, sc);
                    root.TVBottomDock?.openTab?.('paper');
                }
                closeModal?.();
            };
        });
        overlay.querySelectorAll('[data-pm-wipe-sc]').forEach((b) => {
            b.onclick = async () => {
                const sc = b.getAttribute('data-pm-wipe-sc');
                const lbl = sc === 'main' ? 'Live' : (sc === 'replay' ? 'Replay' : 'Backtest');
                if (root.TVStrategyLifecycle?.confirmModal && !(await root.TVStrategyLifecycle.confirmModal({
                    title: `Clean wipe ${lbl} ledger?`,
                    body: `Removes all trades, orders & history strictly in the ${lbl} ledger of "${acc.name}". Other ledgers stay untouched.`,
                    confirmLabel: 'Wipe Ledger',
                    danger: true,
                }))) return;
                await engine.cleanWipeAccount?.(acc.id, sc);
                root.FyersAPI?.showToast?.(`Wiped ${lbl} ledger on "${acc.name}"`, 'success');
                onRefresh?.();
            };
        });
    }

    const api = { renderLedgersSectionHtml, bindLedgersSection };
    if (root) root.TVPaperAccountModalNormalExtras = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
