/**
 * Strategy Account Cockpit Chrome (`window.TVStrategyChrome`)
 * -----------------------------------------------------------
 * Zero `<head>` bytes, zero edits to the 12K-line `broker_panel.js`.
 * Scopes a clean, focused, desktop+mobile layout strictly to Strategy Accounts
 * (`.tv-is-strat-acc` on `#tv-dock-slot-paper`) — normal Paper, MT5 & Fyers
 * remain 100% untouched.
 *
 * Improvements on Strategy Accounts:
 *  1. Hides dead/disabled manual Paper toolbar controls (`Hedge/Hybrid/Net`,
 *     `+ New`, `Amount/+Add/−Sub`, `Reset`, `Clean`, `Exit All`) & empty seps.
 *  2. Replaces truncated/duplicate badges (`● PAPER LIVE` + `Paper Only` +
 *     `🔒 Deriv`) with ONE crisp clickable Target + Mode + Ledger chip
 *     (`BT · HL · XAUUSD · 5m · Deriv · USD`, amber `⚠` when chart mismatches).
 *  3. Declutters sub-tab strip: reorders `Strategy → Chains → Positions →
 *     History → P&L → Ledger → Activity → All Accounts → + Test Strategy`,
 *     hides `Bulk` and empty `Orders (0)`, and makes mobile single-row scrollable.
 */
(function (root) {
    'use strict';

    const CSS_ID = 'tv-strat-chrome-css';
    const CLS_STRAT = 'tv-is-strat-acc';
    const CHIP_ID = 'tv-sc-target-chip';
    const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

    function injectStyles() {
        if (typeof document === 'undefined' || !document.head || document.getElementById(CSS_ID)) return;
        const st = document.createElement('style');
        st.id = CSS_ID;
        st.textContent = `
            /* === Strategy Cockpit Header (Desktop) === */
            #tv-dock-slot-paper.${CLS_STRAT} .tv-bp-paper-new,
            #tv-dock-slot-paper.${CLS_STRAT} .tv-bp-fund-grp,
            #tv-dock-slot-paper.${CLS_STRAT} .tv-bp-paper-reset,
            #tv-dock-slot-paper.${CLS_STRAT} .tv-bp-paper-wipe,
            #tv-dock-slot-paper.${CLS_STRAT} .tv-bp-new-order,
            #tv-dock-slot-paper.${CLS_STRAT} .tv-bp-exec-seg,
            #tv-dock-slot-paper.${CLS_STRAT} .tv-bp-confirm-arm,
            #tv-dock-slot-paper.${CLS_STRAT} .tv-bp-pos-edit,
            #tv-dock-slot-paper.${CLS_STRAT} .tv-bp-pos-rev,
            #tv-dock-slot-paper.${CLS_STRAT} .tv-bp-exit-arm,
            #tv-dock-slot-paper.${CLS_STRAT} .tv-bp-exit-busy,
            #tv-dock-slot-paper.${CLS_STRAT} #tv-open-strat-launcher-btn,
            #tv-dock-slot-paper.${CLS_STRAT} .tv-bp-toolbar > .tv-bp-sep,
            #tv-dock-slot-paper.${CLS_STRAT} .tv-bp-toolbar > [role="group"],
            #tv-dock-slot-paper.${CLS_STRAT} #tv-pst-ledger-hdr-pill,
            #tv-dock-slot-paper.${CLS_STRAT} #tv-pst-mode-badge,
            #tv-dock-slot-paper.${CLS_STRAT} #tv-pst-lock-badge,
            #tv-dock-slot-paper.${CLS_STRAT} .tv-bp-subtab[data-subtab="bulk_ledger"],
            #tv-dock-slot-paper.${CLS_STRAT} .tv-bp-subtab[data-subtab="orders"][data-ord-empty="1"] {
                display: none !important;
            }
            #tv-dock-slot-paper.${CLS_STRAT} .tv-bp-hdr-bar {
                gap: 8px;
                padding: 6px 10px;
            }
            #tv-dock-slot-paper.${CLS_STRAT} .tv-bp-acc-group {
                display: flex;
                align-items: center;
                gap: 6px;
                min-width: 0;
                flex-wrap: nowrap;
            }
            #tv-dock-slot-paper.${CLS_STRAT} .tv-bp-select-wrap {
                max-width: 280px;
                min-width: 0;
            }
            #tv-dock-slot-paper.${CLS_STRAT} .tv-bp-toolbar {
                gap: 6px;
                margin-left: auto;
            }
            #tv-dock-slot-paper.${CLS_STRAT} .tv-bp-paper-edit {
                border: 1px solid rgba(148,163,184,0.38) !important;
                border-radius: 7px !important;
                padding: 0 9px !important;
                height: 26px !important;
                font-weight: 600 !important;
            }
            #${CHIP_ID} {
                display: inline-flex;
                align-items: center;
                gap: 5px;
                height: 22px;
                padding: 0 8px;
                border-radius: 999px;
                border: 1px solid rgba(148,163,184,0.36);
                background: rgba(148,163,184,0.10);
                color: inherit;
                font-size: 10.5px;
                font-weight: 700;
                line-height: 1;
                white-space: nowrap;
                flex-shrink: 0;
                cursor: pointer;
                transition: filter .12s, border-color .12s;
            }
            #${CHIP_ID}:hover { filter: brightness(0.95); }
            #${CHIP_ID} .tvsc-dot { width: 6px; height: 6px; border-radius: 50%; background: #2563eb; flex-shrink: 0; }
            #${CHIP_ID}.is-live { background: rgba(5,150,105,0.11); border-color: rgba(5,150,105,0.35); color: #047857; }
            #${CHIP_ID}.is-live .tvsc-dot { background: #059669; }
            #${CHIP_ID}.is-replay { background: rgba(217,119,6,0.12); border-color: rgba(217,119,6,0.38); color: #b45309; }
            #${CHIP_ID}.is-replay .tvsc-dot { background: #d97706; }
            #${CHIP_ID}.is-bt { background: rgba(37,99,235,0.09); border-color: rgba(37,99,235,0.30); color: #1d4ed8; }
            #${CHIP_ID}.is-mismatch { background: rgba(245,158,11,0.18); border-color: rgba(217,119,6,0.52); color: #92400e; }
            #${CHIP_ID} .tvsc-src {
                padding: 1px 5px;
                border-radius: 999px;
                font-size: 9px;
                font-weight: 800;
                letter-spacing: .03em;
                background: rgba(37,99,235,0.14);
                color: #1d4ed8;
            }
            #${CHIP_ID} .tvsc-src.is-tv { background: rgba(5,150,105,0.16); color: #047857; }

            /* === Focused Sub-Tab Rail Order === */
            #tv-dock-slot-paper.${CLS_STRAT} .tv-bp-subtabs {
                display: flex !important;
                align-items: center;
                gap: 4px;
                flex-wrap: nowrap;
                overflow-x: auto;
                scrollbar-width: none;
                padding: 5px 10px;
            }
            #tv-dock-slot-paper.${CLS_STRAT} .tv-bp-subtab {
                width: auto !important;
                max-width: none !important;
                flex: 0 0 auto !important;
                white-space: nowrap !important;
            }
            #tv-dock-slot-paper.${CLS_STRAT} .tv-bp-subtab[data-pst="strategy"] { order: 1; }
            #tv-dock-slot-paper.${CLS_STRAT} .tv-bp-subtab[data-pst="chains"] { order: 2; }
            #tv-dock-slot-paper.${CLS_STRAT} .tv-bp-subtab[data-subtab="positions"] { order: 3; }
            #tv-dock-slot-paper.${CLS_STRAT} .tv-bp-subtab[data-subtab="orders"] { order: 4; }
            #tv-dock-slot-paper.${CLS_STRAT} .tv-bp-subtab[data-subtab="history"] { order: 5; }
            #tv-dock-slot-paper.${CLS_STRAT} .tv-bp-subtab[data-subtab="pnl"] { order: 6; }
            #tv-dock-slot-paper.${CLS_STRAT} .tv-bp-subtab[data-subtab="ledger"] { order: 7; }
            #tv-dock-slot-paper.${CLS_STRAT} .tv-bp-subtab[data-subtab="activity"] { order: 8; }
            #tv-dock-slot-paper.${CLS_STRAT} .tv-bp-subtab[data-subtab="all_accounts"] { order: 9; margin-left: auto; }
            #tv-dock-slot-paper.${CLS_STRAT} #tv-open-strat-launcher-btn {
                order: 10;
                height: 26px !important;
                padding: 0 9px !important;
                font-size: 10.5px !important;
                flex-shrink: 0;
            }
            #tv-dock-slot-paper.${CLS_STRAT} .tv-pst-subtab.is-pst-on {
                background: #2563eb !important;
                border-color: #2563eb !important;
                color: #fff !important;
                box-shadow: 0 1px 2px rgba(37,99,235,0.28);
            }
            #tv-dock-slot-paper.${CLS_STRAT}.tv-pst-open #tv-pst-pane {
                padding: 10px 12px 14px;
            }

            /* === Dark Mode Compatibility === */
            #tv-dock-slot-paper.${CLS_STRAT}.tv-sc-dark #${CHIP_ID}.is-bt { color: #93c5fd; background: rgba(59,130,246,0.18); border-color: rgba(59,130,246,0.38); }
            #tv-dock-slot-paper.${CLS_STRAT}.tv-sc-dark #${CHIP_ID}.is-live { color: #6ee7b7; background: rgba(16,185,129,0.18); border-color: rgba(16,185,129,0.38); }
            #tv-dock-slot-paper.${CLS_STRAT}.tv-sc-dark #${CHIP_ID}.is-replay,
            #tv-dock-slot-paper.${CLS_STRAT}.tv-sc-dark #${CHIP_ID}.is-mismatch { color: #fcd34d; background: rgba(245,158,11,0.20); border-color: rgba(251,191,36,0.42); }
            #tv-dock-slot-paper.${CLS_STRAT}.tv-sc-dark #${CHIP_ID} .tvsc-src { color: #93c5fd; background: rgba(59,130,246,0.24); }
            #tv-dock-slot-paper.${CLS_STRAT}.tv-sc-dark #${CHIP_ID} .tvsc-src.is-tv { color: #6ee7b7; background: rgba(16,185,129,0.24); }

            /* === Mobile Responsive Cockpit (<= 680px) === */
            @media (max-width: 680px) {
                #tv-dock-slot-paper.${CLS_STRAT} .tv-bp-hdr-bar {
                    display: flex !important;
                    flex-direction: column !important;
                    align-items: stretch !important;
                    overflow-x: visible !important;
                    padding: 6px 8px !important;
                    gap: 6px !important;
                    box-sizing: border-box !important;
                }
                #tv-dock-slot-paper.${CLS_STRAT} .tv-bp-acc-group {
                    display: flex !important;
                    flex-wrap: wrap !important;
                    align-items: center !important;
                    width: 100% !important;
                    min-width: 0 !important;
                    flex-shrink: 1 !important;
                    gap: 5px 6px !important;
                }
                #tv-dock-slot-paper.${CLS_STRAT} .tv-bp-select-wrap {
                    flex: 1 1 100% !important;
                    width: 100% !important;
                    min-width: 0 !important;
                    max-width: 100% !important;
                    height: 32px !important;
                    box-sizing: border-box !important;
                }
                #tv-dock-slot-paper.${CLS_STRAT} .tv-bp-select {
                    max-width: 100% !important;
                    width: 100% !important;
                }
                #tv-dock-slot-paper.${CLS_STRAT} .tv-bp-toolbar {
                    display: flex !important;
                    flex-wrap: nowrap !important;
                    align-items: center !important;
                    justify-content: space-between !important;
                    width: 100% !important;
                    margin-left: 0 !important;
                    flex-shrink: 1 !important;
                    gap: 6px !important;
                }
                #tv-dock-slot-paper.${CLS_STRAT} .tv-bp-mob-kpis-btn {
                    flex: 1 1 auto !important;
                    justify-content: flex-start !important;
                    height: 28px !important;
                }
                #tv-dock-slot-paper.${CLS_STRAT} .tv-bp-mob-sub-row {
                    display: none !important;
                }
                #tv-dock-slot-paper.${CLS_STRAT} .tv-bp-subbar {
                    flex-direction: column !important;
                    align-items: stretch !important;
                    padding: 0 !important;
                    gap: 0 !important;
                }
                #tv-dock-slot-paper.${CLS_STRAT} .tv-bp-subtabs {
                    display: flex !important;
                    flex-direction: row !important;
                    flex-wrap: nowrap !important;
                    width: 100% !important;
                    max-width: 100% !important;
                    box-sizing: border-box !important;
                    overflow-x: auto !important;
                    min-height: 38px !important;
                    padding: 5px 8px !important;
                    gap: 5px !important;
                    -webkit-overflow-scrolling: touch;
                }
                #tv-dock-slot-paper.${CLS_STRAT} .tv-bp-subtab {
                    width: auto !important;
                    max-width: none !important;
                    height: 29px !important;
                    padding: 0 10px !important;
                    font-size: 11px !important;
                    flex: 0 0 auto !important;
                    justify-content: center !important;
                }
                #tv-dock-slot-paper.${CLS_STRAT} .tv-bp-subtab[data-subtab="all_accounts"] {
                    margin-left: 0 !important;
                }
                #tv-dock-slot-paper.${CLS_STRAT} .tv-bp-subtools {
                    padding: 5px 8px !important;
                    box-sizing: border-box !important;
                }
                #tv-dock-slot-paper.${CLS_STRAT} #tv-open-strat-launcher-btn {
                    height: 29px !important;
                    padding: 0 10px !important;
                    font-size: 11px !important;
                }
                #tv-dock-slot-paper.${CLS_STRAT}.tv-pst-open #tv-pst-pane {
                    padding: 8px 8px 16px;
                }
                #${CHIP_ID} {
                    height: 23px;
                    font-size: 10px;
                    max-width: 100%;
                    overflow: hidden;
                    text-overflow: ellipsis;
                }
            }
        `;
        document.head.appendChild(st);
    }

    function buildTargetChipMeta(stratName, accId, mode, srcMode) {
        const ss = root.TVStrategySettings;
        const br = root.TVStrategyTesterBridge;
        const st = root.TVStrategySnapshotStore;
        const mm = ss?.getTargetMismatchInfo?.(stratName, br, accId) || null;
        const bm = st?.resolveBoundMetaSync?.(accId) || null;
        const cfg = root.TVIndicatorStrategyStore?.getConfigSync?.(accId) || null;
        const sym = mm?.stratBase || (bm?.symbol ? String(bm.symbol).split(':').pop().toUpperCase() : (cfg?.boundSymbol || ''));
        const resRaw = mm?.stratRes || bm?.res || cfg?.boundRes || '';
        const resTxt = resRaw ? (ss?.fmtTf ? ss.fmtTf(resRaw) : String(resRaw)) : '';
        const srvRaw = bm?.server || cfg?.boundServer || mm?.stratServer || bm?.brokerKey || mm?.stratBroker || '';
        const srvTxt = st?.shortBrokerDisplay ? st.shortBrokerDisplay(srvRaw) : String(srvRaw || '');
        const cur = bm?.currency || br?.resolveDisplayCurrency?.(stratName, accId) || '';
        const m = mode === 'live' ? 'live' : (mode === 'replay' ? 'replay' : 'bt');
        const modeLbl = m === 'live' ? 'LIVE' : (m === 'replay' ? 'REPLAY' : 'BT');
        const effSrc = m === 'bt' ? (srcMode === 'tv_chart' ? 'tv_chart' : 'headless') : 'tv_chart';
        const srcLbl = effSrc === 'tv_chart' ? 'TV' : 'HL';
        const parts = [sym, resTxt, srvTxt, cur].filter(Boolean).join(' · ');
        return {
            mode: m,
            modeLbl,
            srcMode: effSrc,
            srcLbl,
            targetTxt: parts || 'Paper Strategy',
            isMismatch: Boolean(mm?.isMismatch),
            reasons: mm?.reasons || [],
            title: mm?.isMismatch
                ? `Chart ≠ Strategy (${(mm.reasons || []).join('+')}) — click to jump to ${mm.stratLabel}`
                : `Strategy-only Paper account · ${modeLbl} · ${srcLbl} Ledger${parts ? ` · ${parts}` : ''}`,
        };
    }

    function sync(slot, stratName, accId, mode = 'backtest', srcMode = 'headless') {
        if (!slot) return false;
        const isStrat = Boolean(stratName);
        slot.classList.toggle(CLS_STRAT, isStrat);
        if (!isStrat) {
            slot.classList.remove('tv-sc-dark');
            slot.querySelector?.(`#${CHIP_ID}`)?.remove?.();
            return false;
        }
        injectStyles();
        const isDark = Boolean(root.TVBrokerPanel?.getTheme?.()?.isDark || root.TVStrategyPanelUI?.isDark?.());
        slot.classList.toggle('tv-sc-dark', isDark);

        // Hide Orders (0) cleanly when empty so Strategy sub-tab rail stays calm
        const ordBtn = slot.querySelector?.('.tv-bp-subtab[data-subtab="orders"]');
        if (ordBtn) {
            const empty = /\(0\)\s*$/.test(String(ordBtn.textContent || '').trim());
            if (empty) ordBtn.setAttribute('data-ord-empty', '1');
            else ordBtn.removeAttribute('data-ord-empty');
        }

        // Inject ONE crisp unified Mode · Ledger · Target chip next to Account selector
        const accGroup = slot.querySelector?.('.tv-bp-acc-group');
        if (accGroup) {
            const meta = buildTargetChipMeta(stratName, accId, mode, srcMode);
            let chip = accGroup.querySelector?.(`#${CHIP_ID}`);
            if (!chip) {
                chip = document.createElement('button');
                chip.type = 'button';
                chip.id = CHIP_ID;
                accGroup.appendChild(chip);
            }
            const sig = `${meta.mode}|${meta.srcLbl}|${meta.targetTxt}|${meta.isMismatch ? 1 : 0}`;
            if (chip.getAttribute('data-sc-sig') !== sig) {
                chip.setAttribute('data-sc-sig', sig);
                chip.className = `is-${meta.mode}${meta.isMismatch ? ' is-mismatch' : ''}`;
                chip.title = meta.title;
                chip.innerHTML = `<span class="tvsc-dot" aria-hidden="true"></span><span>${meta.isMismatch ? '⚠ ' : ''}${esc(meta.modeLbl)}</span><span class="tvsc-src${meta.srcMode === 'tv_chart' ? ' is-tv' : ''}">${esc(meta.srcLbl)}</span><span>${esc(meta.targetTxt)}</span>`;
            }
            chip.onclick = (e) => {
                e.stopPropagation();
                if (meta.isMismatch && accId && root.TVStrategyPlotController?.jumpToTarget) {
                    root.TVStrategyPlotController.jumpToTarget(accId);
                } else {
                    root.TVPaperStrategyTabs?.openSubTab?.('strategy');
                }
            };
        }
        return true;
    }

    const api = { CLS_STRAT, CHIP_ID, injectStyles, buildTargetChipMeta, sync };
    if (root) root.TVStrategyChrome = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
