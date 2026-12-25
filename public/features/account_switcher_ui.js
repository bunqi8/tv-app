/**
 * Clean Context-First Execution Account Switcher (`window.TVAccountSwitcherUI`)
 * -----------------------------------------------------------------------------
 * Transforms `#tv-acc-switcher-popover` into a zero-spam, 1-click ticket switcher:
 *   - Focused `Live | Paper` segmented control (auto-opens to active tab mode)
 *   - Hides search bar on small lists (<= 8 accounts); instant search when > 8
 *   - Enriches MT5 rows with live Equity + colored P&L + `3P` badge (matches dock 1:1)
 *   - Collapses unavailable-symbol accounts (`No BTCUSD`) and strategy-bound Paper runs
 *     behind quiet 1-line expandable toggles so manual trading stays front & center
 *   - Compact icon-only `↗` new-tab button, single-line flex Paper rows, keyboard ↑/↓/Enter/Esc
 *   - Zero localStorage writes (strict cross-tab IPC compliance).
 */
(function (global) {
    'use strict';

    const DEFAULT_COLLAPSE_LIMIT = 8;
    const SEARCH_MIN_ROWS = 9;
    let _liveTimer = null;

    const fmtMoney = (v, sym = '$', signed = false) => {
        const n = Number(v || 0);
        if (!Number.isFinite(n)) return `${sym}0.00`;
        const sign = n < 0 ? '−' : (signed && n > 0 ? '+' : '');
        const loc = sym === '₹' ? 'en-IN' : 'en-US';
        return `${sign}${sym}${Math.abs(n).toLocaleString(loc, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    };

    function isDarkTheme() {
        try {
            if (global.TradeUIInstance && typeof global.TradeUIInstance.getTheme === 'function') {
                return Boolean(global.TradeUIInstance.getTheme().isDark);
            }
            return String(global.tvWidget?.getTheme?.() || '').toLowerCase() === 'dark';
        } catch (_) {
            return false;
        }
    }

    function ensureStyle(pop) {
        if (typeof document === 'undefined' || !document.head) return;
        const dark = isDarkTheme();
        const bg = dark ? '#181b22' : '#ffffff';
        const subtle = dark ? '#1f242e' : '#f4f6fa';
        const hover = dark ? 'rgba(255,255,255,0.06)' : '#f0f4ff';
        const border = dark ? 'rgba(255,255,255,0.10)' : 'rgba(15,23,42,0.09)';
        const text = dark ? '#e5e7eb' : '#0f172a';
        const muted = dark ? '#94a3b8' : '#64748b';
        const pri = '#2962ff';
        const css = `
            .tv-asw-pop {
                border-radius: 12px !important; border: 1px solid ${border} !important;
                background: ${bg} !important; color: ${text} !important;
                box-shadow: 0 18px 44px rgba(15,23,42,${dark ? '0.52' : '0.16'}), 0 2px 8px rgba(15,23,42,0.08) !important;
                padding: 10px !important; display: flex; flex-direction: column;
                max-height: min(520px, 80vh) !important; overflow: hidden !important;
                width: min(376px, calc(100vw - 16px)) !important; min-width: 0 !important;
                box-sizing: border-box !important;
                font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
            }
            .tv-asw-toolbar { display: flex; flex-direction: column; gap: 6px; margin-bottom: 7px; flex-shrink: 0; }
            .tv-asw-seg {
                display: flex; gap: 3px; padding: 3px; border-radius: 8px;
                background: ${subtle}; border: 1px solid ${border};
            }
            .tv-asw-tab {
                flex: 1 1 0; height: 26px; padding: 0 10px; border-radius: 6px;
                border: none; background: transparent; color: ${muted};
                font-size: 11px; font-weight: 700; cursor: pointer;
                transition: background-color 110ms ease, color 110ms ease, box-shadow 110ms ease, transform 75ms ease;
                white-space: nowrap;
            }
            .tv-asw-tab:hover { color: ${text}; }
            .tv-asw-tab.is-active {
                background: ${bg}; color: ${pri};
                box-shadow: 0 1px 3px rgba(15,23,42,${dark ? '0.45' : '0.12'});
            }
            .tv-asw-tab[data-filter="paper"].is-active { color: #7c3aed; }
            .tv-asw-tab:active { transform: scale(0.97); }
            .tv-asw-search-wrap { position: relative; display: flex; align-items: center; }
            .tv-asw-search {
                width: 100%; box-sizing: border-box; height: 30px; padding: 0 26px 0 28px;
                border-radius: 8px; border: 1px solid ${border}; background: ${subtle}; color: ${text};
                font-size: 11.5px; outline: none; transition: border-color 90ms ease, box-shadow 90ms ease;
            }
            .tv-asw-search:focus { border-color: ${pri}; background: ${bg}; box-shadow: 0 0 0 2.5px rgba(41,98,255,0.14); }
            .tv-asw-search-ic { position: absolute; left: 9px; font-size: 11px; color: ${muted}; pointer-events: none; }
            .tv-asw-search-clr { position: absolute; right: 6px; border: none; background: transparent; color: ${muted}; font-size: 11px; cursor: pointer; padding: 2px 5px; border-radius: 4px; display: none; }
            .tv-asw-scroll { overflow-y: auto; overflow-x: hidden; flex: 1 1 auto; max-height: min(360px, 54vh); padding-right: 1px; scrollbar-width: thin; }
            .tv-asw-scroll::-webkit-scrollbar { width: 5px; }
            .tv-asw-scroll::-webkit-scrollbar-thumb { background: ${border}; border-radius: 999px; }
            #tv-acc-sw-paper-box { margin: 0 !important; padding: 0 !important; border: none !important; background: transparent !important; }
            #tv-acc-sw-paper-box #tv-paper-sw-enter { background: transparent !important; color: #7c3aed !important; border-color: rgba(124,58,237,0.34) !important; font-size: 10px !important; padding: 2px 7px !important; }
            #tv-acc-sw-paper-box #tv-paper-sw-enter:hover { background: rgba(124,58,237,0.12) !important; border-color: #7c3aed !important; color: ${dark ? '#ddd6fe' : '#6d28d9'} !important; }
            #tv-acc-sw-paper-box #tv-paper-sw-enter:active { transform: scale(0.97); }
            .tv-paper-sw-row.tv-asw-is-scratch { flex-wrap: wrap !important; row-gap: 6px !important; }
            .tv-asw-scr-bar { display: flex; align-items: center; justify-content: space-between; gap: 6px; width: 100%; padding-top: 5px; border-top: 1px dashed rgba(124,58,237,0.28); }
            .tv-asw-scr-hint { font-size: 10px; color: ${muted}; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
            .tv-asw-scr-acts { display: flex; align-items: center; gap: 5px; flex-shrink: 0; }
            .tv-asw-scr-btn { height: 22px; padding: 0 8px; border-radius: 5px; font-size: 10px; font-weight: 700; cursor: pointer; border: 1px solid rgba(124,58,237,0.36); background: transparent; color: ${dark ? '#c4b5fd' : '#7c3aed'}; flex-shrink: 0; }
            .tv-asw-scr-btn.is-save { background: #7c3aed; border-color: #7c3aed; color: #fff; }
            .tv-asw-scr-btn.is-save:hover { background: #6d28d9; border-color: #6d28d9; }
            .tv-asw-scr-btn.is-disc:hover { border-color: #f23645; color: #f23645; }
            .tv-asw-row, .tv-paper-sw-row, .tv-acc-sw-fyers-row {
                display: flex !important; align-items: center !important; justify-content: space-between !important;
                gap: 8px !important; position: relative !important;
                padding: 8px 9px !important; margin-bottom: 4px !important;
                border-radius: 8px !important; border: 1px solid ${border} !important;
                background: ${bg} !important; cursor: pointer;
                transition: background-color 110ms ease, border-color 110ms ease, transform 75ms ease !important;
            }
            .tv-asw-row > div:first-child, .tv-paper-sw-row > div:first-child, .tv-acc-sw-fyers-row > div:first-child {
                min-width: 0 !important; flex: 1 1 auto !important; overflow: hidden;
            }
            .tv-asw-row > div:first-child > div:first-child,
            .tv-paper-sw-row > div:first-child > div:first-child,
            .tv-acc-sw-fyers-row > div:first-child > div:first-child {
                flex-wrap: nowrap !important; white-space: nowrap !important; overflow: hidden !important;
            }
            .tv-asw-row > div:first-child > div:nth-child(2),
            .tv-paper-sw-row > div:first-child > div:nth-child(2),
            .tv-acc-sw-fyers-row > div:first-child > div:nth-child(2) {
                white-space: nowrap !important; overflow: hidden !important; text-overflow: ellipsis !important;
            }
            .tv-asw-pop .tv-asw-hidden { display: none !important; }
            .tv-asw-row:hover, .tv-paper-sw-row:hover, .tv-acc-sw-fyers-row:hover {
                background: ${hover} !important; border-color: rgba(41,98,255,0.34) !important; transform: translateY(-0.5px);
            }
            .tv-asw-row:active, .tv-paper-sw-row:active, .tv-acc-sw-fyers-row:active { transform: scale(0.99); }
            .tv-asw-row.is-kbd, .tv-paper-sw-row.is-kbd, .tv-acc-sw-fyers-row.is-kbd { outline: 2px solid ${pri}; outline-offset: -1px; background: ${hover} !important; }
            .tv-asw-row.is-current, .tv-acc-sw-fyers-row.is-current {
                background: ${dark ? 'rgba(41,98,255,0.14)' : 'rgba(41,98,255,0.065)'} !important;
                border-color: rgba(41,98,255,0.45) !important; box-shadow: inset 3px 0 0 ${pri};
            }
            .tv-paper-sw-row.is-current {
                background: ${dark ? 'rgba(124,58,237,0.15)' : 'rgba(124,58,237,0.07)'} !important;
                border-color: rgba(124,58,237,0.45) !important; box-shadow: inset 3px 0 0 #7c3aed;
            }
            .tv-asw-hide-noise { display: none !important; }
            .tv-acc-sw-newtab, .tv-acc-sw-fyers-newtab {
                width: 24px !important; min-width: 24px !important; height: 24px !important;
                padding: 0 !important; justify-content: center !important;
                border-radius: 6px !important; border: 1px solid transparent !important;
                background: transparent !important; color: ${muted} !important; opacity: 0.72;
            }
            .tv-acc-sw-newtab > span, .tv-acc-sw-fyers-newtab > span { display: none !important; }
            .tv-acc-sw-newtab:hover, .tv-acc-sw-fyers-newtab:hover {
                opacity: 1; background: ${subtle} !important; border-color: ${border} !important; color: ${text} !important;
            }
            .tv-asw-cnt-pill {
                padding: 0.5px 4.5px; border-radius: 4px; font-size: 9px; font-weight: 800;
                background: rgba(41,98,255,0.12); color: ${pri}; flex-shrink: 0; font-variant-numeric: tabular-nums;
            }
            .tv-asw-pnl-pos { color: #089981 !important; }
            .tv-asw-pnl-neg { color: #f23645 !important; }
            .tv-asw-toggle-row {
                width: 100%; height: 26px; margin: 4px 0 2px; padding: 0 8px;
                display: flex; align-items: center; justify-content: space-between;
                border-radius: 6px; border: 1px dashed ${border};
                background: transparent; color: ${muted}; font-size: 10.5px; font-weight: 700; cursor: pointer;
                transition: background-color 100ms ease, color 100ms ease, border-color 100ms ease;
            }
            .tv-asw-toggle-row:hover { background: ${subtle}; color: ${text}; border-color: rgba(41,98,255,0.35); }
            .tv-asw-more {
                width: 100%; height: 24px; margin: 2px 0 4px; border-radius: 6px;
                border: 1px dashed ${border}; background: transparent; color: ${muted};
                font-size: 10px; font-weight: 700; cursor: pointer;
            }
            .tv-asw-more:hover { background: ${hover}; color: ${pri}; border-color: ${pri}; }
            .tv-asw-empty { padding: 14px 8px; text-align: center; font-size: 11px; color: ${muted}; display: none; }
            .tv-asw-foot {
                margin-top: 6px; padding-top: 6px; border-top: 1px solid ${border};
                display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-shrink: 0;
            }
            .tv-asw-count { font-size: 10px; color: ${muted}; font-variant-numeric: tabular-nums; }
            .tv-asw-pop button { outline: none; }
            .tv-asw-pop button:focus-visible { box-shadow: 0 0 0 2px rgba(41,98,255,0.35); }
        `;
        let st = document.getElementById('tv-acc-sw-modern-style');
        if (!st) {
            st = document.createElement('style');
            st.id = 'tv-acc-sw-modern-style';
            document.head.appendChild(st);
        }
        if (st.textContent !== css) st.textContent = css;
        pop?.classList?.add('tv-asw-pop');
    }

    const detectRowKind = (el) => {
        if (!el?.classList) return 'live';
        if (el.classList.contains('tv-paper-sw-row')) return 'paper';
        if (el.classList.contains('tv-acc-sw-fyers-row')) return 'fyers';
        return 'live';
    };

    const isRowActive = (el) => {
        const txt = String(el?.textContent || '');
        const bd = String(el?.style?.borderColor || '');
        return /\bACTIVE\b|\bTAB ACTIVE\b/.test(txt) || bd.includes('41, 98, 255') || bd.includes('#2962ff');
    };

    function isStrategyPaperRow(el) {
        const pid = String(el?.getAttribute?.('data-paper-id') || '');
        if (pid.startsWith('paper_scratch_')) return false;
        if (pid && global.PaperTrading?.getAccounts) {
            const acc = global.PaperTrading.getAccounts().find((a) => a && String(a.id) === pid);
            if (acc?.scratch) return false;
            if (acc && (acc.strategyName || acc.strategyId || acc.brokerBindMode === 'strict_broker_server')) return true;
        }
        const txt = String(el?.textContent || '');
        return /3 LEDGERS|Retest|Strategy/i.test(txt);
    }

    function enrichRowLive(el) {
        const bp = global.TVBrokerPanel;
        const kind = el.dataset.aswKind;
        if (kind === 'live' && bp?.getMt5AccountMetrics && global.MT5API?.accounts) {
            const aid = el.getAttribute('data-acc-id');
            const acc = global.MT5API.accounts.find((a) => a && String(a.id) === String(aid));
            if (!acc) return;
            const m = bp.getMt5AccountMetrics(acc);
            const sym = m.currencySym || '$';
            const rightCol = el.children?.[1]?.children?.[0];
            if (rightCol?.children?.length >= 2) {
                const eqVal = (Number.isFinite(m.equity) && (m.equity > 0 || !(Number(acc.balance) > 0))) ? m.equity : Number(acc.balance || 0);
                const eqTxt = fmtMoney(eqVal, sym, false);
                if (rightCol.children[0].textContent !== eqTxt) rightCol.children[0].textContent = eqTxt;
                const pnlEl = rightCol.children[1];
                if (el.getAttribute('data-disabled') === '1') {
                    pnlEl.style.color = '#f87171';
                } else if (Math.abs(m.unrealizedPnl || 0) >= 0.005) {
                    const pTxt = fmtMoney(m.unrealizedPnl, sym, true);
                    if (pnlEl.textContent !== pTxt) pnlEl.textContent = pTxt;
                    pnlEl.classList.toggle('tv-asw-pnl-pos', m.unrealizedPnl > 0);
                    pnlEl.classList.toggle('tv-asw-pnl-neg', m.unrealizedPnl < 0);
                } else {
                    const pTxt = (m.positions?.length || 0) > 0 ? `${m.positions.length}P` : 'Flat';
                    if (pnlEl.textContent !== pTxt) pnlEl.textContent = pTxt;
                    pnlEl.classList.remove('tv-asw-pnl-pos', 'tv-asw-pnl-neg');
                    pnlEl.style.color = isDarkTheme() ? '#94a3b8' : '#64748b';
                }
            }
            const titleLine = el.children?.[0]?.children?.[0];
            if (titleLine) {
                let pill = titleLine.querySelector?.('.tv-asw-cnt-pill');
                const pCnt = m.positions?.length || 0;
                if (pCnt > 0) {
                    if (!pill && typeof document !== 'undefined' && document.createElement) {
                        pill = document.createElement('span');
                        pill.className = 'tv-asw-cnt-pill';
                        titleLine.appendChild(pill);
                    }
                    if (pill) { pill.textContent = `${pCnt}P`; pill.style.display = ''; }
                } else if (pill) {
                    pill.style.display = 'none';
                }
            }
        } else if (kind === 'paper') {
            const pid = el.getAttribute('data-paper-id');
            const titleLine = el.children?.[0]?.children?.[0];
            if (titleLine?.children) {
                for (let i = 0; i < titleLine.children.length; i++) {
                    const sp = titleLine.children[i];
                    if (/3 LEDGERS|LIVE\+RPL/i.test(String(sp?.textContent || ''))) sp.classList?.add('tv-asw-hide-noise');
                }
            }
            if (pid && global.PaperTrading?.getAccountSummary) {
                const sum = global.PaperTrading.getAccountSummary(pid);
                const acc = global.PaperTrading.getAccounts?.()?.find((a) => a && String(a.id) === String(pid));
                const sym = (acc?.currency === 'INR' || acc?.currencySym === '₹') ? '₹' : '$';
                const rightWrap = el.children?.[1];
                const eqEl = rightWrap?.children?.[0];
                if (sum && eqEl) {
                    const eqTxt = fmtMoney(sum.equity, sym, false);
                    if (eqEl.textContent !== eqTxt) eqEl.textContent = eqTxt;
                }
            }
            const subLine = el.children?.[0]?.children?.[1];
            if (subLine && /^\s*\d+:\d+\s*·\s*[A-Z]{3}\s*$/.test(String(subLine.textContent || ''))) {
                subLine.classList?.add('tv-asw-hide-noise');
            }
            if (String(pid || '').startsWith('paper_scratch_') && !el.querySelector?.('.tv-asw-scr-bar')) {
                el.classList?.add('tv-asw-is-scratch');
                if (titleLine?.children) {
                    for (let i = 0; i < titleLine.children.length; i++) {
                        if (/TAB ACTIVE/i.test(String(titleLine.children[i]?.textContent || ''))) titleLine.children[i].classList?.add('tv-asw-hide-noise');
                    }
                }
                if (typeof document !== 'undefined' && document.createElement) {
                    const acc = global.PaperTrading?.getAccounts?.()?.find((a) => a && String(a.id) === String(pid));
                    const bar = document.createElement('div');
                    bar.className = 'tv-asw-scr-bar';
                    const hint = document.createElement('span');
                    hint.className = 'tv-asw-scr-hint';
                    hint.textContent = acc?.boundServer ? `Tab-only · ${acc.boundServer}` : 'Tab-only temporary';
                    const acts = document.createElement('div');
                    acts.className = 'tv-asw-scr-acts';
                    const sb = document.createElement('button');
                    sb.type = 'button'; sb.className = 'tv-asw-scr-btn is-save'; sb.textContent = 'Save';
                    sb.onclick = (e) => { e.stopPropagation(); const p = el.closest?.('.tv-asw-pop'); if (p) p.style.display = 'none'; global.TVPaperScratch?.saveToPermanent?.(); };
                    const db = document.createElement('button');
                    db.type = 'button'; db.className = 'tv-asw-scr-btn is-disc'; db.textContent = 'Discard';
                    db.onclick = (e) => { e.stopPropagation(); const p = el.closest?.('.tv-asw-pop'); if (p) p.style.display = 'none'; global.TVPaperScratch?.discard?.(); };
                    acts.appendChild(sb); acts.appendChild(db);
                    bar.appendChild(hint); bar.appendChild(acts);
                    el.appendChild(bar);
                }
            }
        }
    }

    function tagLiveRows(container) {
        const rows = [];
        container.querySelectorAll('.tv-paper-sw-row, .tv-acc-sw-fyers-row, .tv-acc-sw-row, [data-acc-id]').forEach((el) => {
            if (el.tagName === 'BUTTON') return;
            if (!el.classList.contains('tv-paper-sw-row') && !el.classList.contains('tv-acc-sw-fyers-row')) {
                el.classList.add('tv-asw-row');
            }
            if (isRowActive(el)) el.classList.add('is-current');
            const kind = detectRowKind(el);
            el.dataset.aswKind = kind;
            el.dataset.aswDisabled = el.getAttribute?.('data-disabled') === '1' ? '1' : '0';
            el.dataset.aswStrategy = (kind === 'paper' && isStrategyPaperRow(el)) ? '1' : '0';
            el.dataset.aswSearch = String(el.textContent || '').toLowerCase().replace(/\s+/g, ' ');
            enrichRowLive(el);
            rows.push(el);
        });
        return rows;
    }

    function enhance(pop) {
        if (!pop || typeof document === 'undefined') return false;
        ensureStyle(pop);
        if (pop.querySelector('.tv-asw-toolbar')) return true;

        const children = Array.from(pop.children);
        if (children.length < 2) return false;
        const header = children[0];
        const footer = children[children.length - 1];
        const middle = children.slice(1, -1);

        const scrollWrap = document.createElement('div');
        scrollWrap.className = 'tv-asw-scroll';
        for (const node of middle) scrollWrap.appendChild(node);

        // Hide legacy "Other accounts (no BTCUSD)" plain text header so our clean collapsible row owns it
        const liveGroupHeaders = [];
        Array.from(scrollWrap.children).forEach((ch) => {
            const txt = String(ch.textContent || '');
            if (ch.id === 'tv-acc-sw-paper-box') return;
            if (/Other accounts \(no /i.test(txt) && !ch.querySelector?.('.tv-acc-sw-row')) {
                ch.style.display = 'none';
            } else if (/FYERS\s*·\s*Indian Markets/i.test(txt) && !ch.querySelector?.('.tv-acc-sw-fyers-row')) {
                liveGroupHeaders.push(ch);
            }
        });

        const emptyEl = document.createElement('div');
        emptyEl.className = 'tv-asw-empty';
        emptyEl.textContent = 'No matching accounts.';
        scrollWrap.appendChild(emptyEl);

        const rows = tagLiveRows(scrollWrap);
        const liveRows = rows.filter((r) => r.dataset.aswKind !== 'paper');
        const paperRows = rows.filter((r) => r.dataset.aswKind === 'paper');
        const unavailRows = liveRows.filter((r) => r.dataset.aswDisabled === '1');
        const stratRows = paperRows.filter((r) => r.dataset.aswStrategy === '1');

        // Default to active tab mode (Paper only if this tab is in Paper mode or zero Live accounts)
        const isTabPaper = Boolean(global.PaperTrading?.isTabPaperMode?.());
        let activeTab = (isTabPaper || liveRows.length === 0) ? 'paper' : 'live';
        if (liveRows.some((r) => r.classList.contains('is-current')) && !isTabPaper) activeTab = 'live';
        const showSearch = rows.length >= SEARCH_MIN_ROWS;

        const toolbar = document.createElement('div');
        toolbar.className = 'tv-asw-toolbar';
        toolbar.innerHTML = `
            <div class="tv-asw-seg" role="tablist">
                <button type="button" class="tv-asw-tab ${activeTab === 'live' ? 'is-active' : ''}" data-filter="live">Live (${liveRows.length})</button>
                <button type="button" class="tv-asw-tab ${activeTab === 'paper' ? 'is-active' : ''}" data-filter="paper">Paper (${paperRows.length})</button>
            </div>
            <div class="tv-asw-search-wrap" style="display:${showSearch ? 'flex' : 'none'};">
                <span class="tv-asw-search-ic">⌕</span>
                <input type="search" class="tv-asw-search" placeholder="Search name, #id, server, currency…" autocomplete="off" spellcheck="false" aria-label="Search execution accounts" />
                <button type="button" class="tv-asw-search-clr" title="Clear search">✕</button>
            </div>
        `;

        pop.insertBefore(toolbar, header.nextSibling);
        pop.insertBefore(scrollWrap, footer);
        footer.classList.add('tv-asw-foot');
        const countEl = document.createElement('span');
        countEl.className = 'tv-asw-count';
        footer.insertBefore(countEl, footer.firstChild);

        const paperBox = scrollWrap.querySelector('#tv-acc-sw-paper-box');
        const searchInput = toolbar.querySelector('.tv-asw-search');
        const clearBtn = toolbar.querySelector('.tv-asw-search-clr');
        let expandedGroups = { paper: false, live: false, unavail: false, strat: false };
        let kbdIdx = -1;

        const ensureToggle = (cls, label, hiddenN, isOpen, onClick, anchorAfter) => {
            let btn = scrollWrap.querySelector(`.${cls}`);
            if (hiddenN <= 0 && !isOpen) { if (btn) btn.remove(); return; }
            if (!btn) {
                btn = document.createElement('button');
                btn.type = 'button';
                btn.className = `tv-asw-toggle-row ${cls}`;
                btn.onclick = (e) => { e.stopPropagation(); onClick(); };
                if (anchorAfter?.parentNode) anchorAfter.parentNode.insertBefore(btn, anchorAfter.nextSibling);
                else scrollWrap.appendChild(btn);
            }
            btn.textContent = label;
        };

        const ensureMoreBtn = (kind, hiddenN, anchorAfter) => {
            let btn = scrollWrap.querySelector(`.tv-asw-more[data-kind="${kind}"]`);
            if (hiddenN <= 0) { if (btn) btn.remove(); return; }
            if (!btn) {
                btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'tv-asw-more';
                btn.dataset.kind = kind;
                btn.onclick = (e) => { e.stopPropagation(); expandedGroups[kind] = !expandedGroups[kind]; applyFilter(); };
                if (anchorAfter?.parentNode) anchorAfter.parentNode.insertBefore(btn, anchorAfter.nextSibling);
                else scrollWrap.appendChild(btn);
            }
            btn.textContent = expandedGroups[kind] ? 'Show less' : `Show ${hiddenN} more ${kind} account${hiddenN === 1 ? '' : 's'}…`;
        };

        const getVisibleRows = () => rows.filter((r) => !r.classList.contains('tv-asw-hidden') && r.style.display !== 'none');

        const applyFilter = () => {
            const q = String(searchInput?.value || '').trim().toLowerCase();
            if (clearBtn) clearBtn.style.display = q ? 'block' : 'none';
            let shown = 0, paperShown = 0, paperHidden = 0, lastPaper = null, liveShown = 0, liveHidden = 0, lastLive = null;
            let unavailHidden = 0, stratHidden = 0;

            for (const r of rows) {
                const kind = r.dataset.aswKind;
                const isPaperRow = kind === 'paper';
                const matchTab = q ? true : (activeTab === 'paper' ? isPaperRow : !isPaperRow);
                const matchQ = !q || r.dataset.aswSearch.includes(q);
                let visible = matchTab && matchQ;

                if (visible && !q) {
                    if (!isPaperRow && r.dataset.aswDisabled === '1' && !r.classList.contains('is-current') && !expandedGroups.unavail) {
                        visible = false; unavailHidden++;
                    } else if (isPaperRow && r.dataset.aswStrategy === '1' && !r.classList.contains('is-current') && !expandedGroups.strat) {
                        visible = false; stratHidden++;
                    } else if (!r.classList.contains('is-current')) {
                        if (isPaperRow && !expandedGroups.paper && paperShown >= DEFAULT_COLLAPSE_LIMIT) { visible = false; paperHidden++; }
                        else if (!isPaperRow && !expandedGroups.live && liveShown >= DEFAULT_COLLAPSE_LIMIT) { visible = false; liveHidden++; }
                    }
                }
                r.classList.toggle('tv-asw-hidden', !visible);
                r.style.display = visible ? 'flex' : 'none';
                r.classList.remove('is-kbd');
                if (visible) {
                    shown++;
                    if (isPaperRow) { paperShown++; lastPaper = r; }
                    else { liveShown++; lastLive = r; }
                }
            }
            if (paperBox) paperBox.style.display = (q ? paperShown > 0 : activeTab === 'paper') ? '' : 'none';
            for (const hdrEl of liveGroupHeaders) hdrEl.style.display = (!q && activeTab === 'live' && liveShown > 0) ? '' : 'none';
            ensureToggle(
                'tv-asw-unavail-toggle',
                expandedGroups.unavail ? `▾ Hide unavailable (${unavailRows.length})` : `▸ ${unavailHidden} unavailable on this symbol`,
                (!q && activeTab === 'live') ? unavailRows.length : 0,
                (!q && activeTab === 'live' && expandedGroups.unavail),
                () => { expandedGroups.unavail = !expandedGroups.unavail; applyFilter(); },
                lastLive || null
            );
            ensureToggle(
                'tv-asw-strat-toggle',
                expandedGroups.strat ? `▾ Hide strategy runs (${stratRows.length})` : `▸ Strategy runs (${stratHidden})`,
                (!q && activeTab === 'paper') ? stratRows.length : 0,
                (!q && activeTab === 'paper' && expandedGroups.strat),
                () => { expandedGroups.strat = !expandedGroups.strat; applyFilter(); },
                lastPaper || paperBox
            );
            ensureMoreBtn('paper', expandedGroups.paper ? (paperShown > DEFAULT_COLLAPSE_LIMIT ? paperShown : 0) : paperHidden, lastPaper || paperBox);
            ensureMoreBtn('live', expandedGroups.live ? (liveShown > DEFAULT_COLLAPSE_LIMIT ? liveShown : 0) : liveHidden, lastLive);
            emptyEl.style.display = shown === 0 ? 'block' : 'none';
            countEl.textContent = `${liveRows.length} live · ${paperRows.length} paper`;
            kbdIdx = -1;
        };

        toolbar.querySelectorAll('.tv-asw-tab').forEach((tab) => {
            tab.onclick = (e) => {
                e.stopPropagation();
                activeTab = tab.dataset.filter || 'live';
                toolbar.querySelectorAll('.tv-asw-tab').forEach((b) => b.classList.toggle('is-active', b === tab));
                applyFilter();
            };
        });
        if (searchInput) {
            searchInput.oninput = applyFilter;
            searchInput.onclick = (e) => e.stopPropagation();
            searchInput.onkeydown = (e) => {
                const vis = getVisibleRows();
                if (e.key === 'ArrowDown' && vis.length) {
                    e.preventDefault(); kbdIdx = (kbdIdx + 1) % vis.length;
                    vis.forEach((r, i) => r.classList.toggle('is-kbd', i === kbdIdx));
                    vis[kbdIdx].scrollIntoView?.({ block: 'nearest' });
                } else if (e.key === 'ArrowUp' && vis.length) {
                    e.preventDefault(); kbdIdx = (kbdIdx - 1 + vis.length) % vis.length;
                    vis.forEach((r, i) => r.classList.toggle('is-kbd', i === kbdIdx));
                    vis[kbdIdx].scrollIntoView?.({ block: 'nearest' });
                } else if (e.key === 'Enter' && kbdIdx >= 0 && vis[kbdIdx]) {
                    e.preventDefault(); vis[kbdIdx].click();
                } else if (e.key === 'Escape') {
                    e.stopPropagation();
                    if (searchInput.value) { searchInput.value = ''; applyFilter(); }
                    else pop.style.display = 'none';
                }
            };
        }
        if (clearBtn) clearBtn.onclick = (e) => { e.stopPropagation(); if (searchInput) { searchInput.value = ''; applyFilter(); searchInput.focus(); } };

        applyFilter();

        if (_liveTimer) { clearInterval(_liveTimer); _liveTimer = null; }
        if (typeof setInterval === 'function') {
            _liveTimer = setInterval(() => {
                if (!pop.isConnected || pop.style.display === 'none') {
                    clearInterval(_liveTimer); _liveTimer = null; return;
                }
                if (typeof document !== 'undefined' && document.hidden) return;
                for (const r of rows) if (!r.classList.contains('tv-asw-hidden') && r.style.display !== 'none') enrichRowLive(r);
            }, 1000);
        }
        return true;
    }

    global.TVAccountSwitcherUI = { enhance, DEFAULT_COLLAPSE_LIMIT, SEARCH_MIN_ROWS };
})(typeof window !== 'undefined' ? window : globalThis);
