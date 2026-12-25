/**
 * Minimal Scalable Execution Account Switcher UI (`window.TVAccountSwitcherUI`)
 * ---------------------------------------------------------------------------
 * Enhances the Execution Account popover in-place to stay crisp, fast, and
 * effortless even with 100+ Paper and 100+ MT5/FYERS accounts:
 *   - Live search (name, #id, server, currency) + filter pills (All/Live/Paper/Active)
 *   - Compact hairline rows with smooth hover / active / focus-visible feedback
 *   - Pinned header/footer + scrollable body + Show-all collapse for huge lists
 *   - Keyboard navigation (↑/↓, Enter, Esc)
 */
(function (global) {
    'use strict';

    const DEFAULT_COLLAPSE_LIMIT = 8;

    function isDarkTheme() {
        try {
            if (global.TradeUIInstance && typeof global.TradeUIInstance.getTheme === 'function') {
                return Boolean(global.TradeUIInstance.getTheme().isDark);
            }
            const t = String(global.tvWidget?.getTheme?.() || '').toLowerCase();
            return t === 'dark';
        } catch (_) {
            return false;
        }
    }

    function ensureStyle(pop) {
        if (typeof document === 'undefined' || !document.head) return;
        const dark = isDarkTheme();
        const bg = dark ? '#181b22' : '#ffffff';
        const subtle = dark ? '#1f242e' : '#f6f8fc';
        const hover = dark ? 'rgba(255,255,255,0.06)' : '#f0f4ff';
        const border = dark ? 'rgba(255,255,255,0.10)' : 'rgba(15,23,42,0.09)';
        const text = dark ? '#e5e7eb' : '#0f172a';
        const muted = dark ? '#94a3b8' : '#64748b';
        const pri = '#2962ff';
        const css = `
            .tv-asw-pop {
                border-radius: 12px !important;
                border: 1px solid ${border} !important;
                background: ${bg} !important;
                color: ${text} !important;
                box-shadow: 0 18px 44px rgba(15,23,42,${dark ? '0.52' : '0.16'}), 0 2px 8px rgba(15,23,42,0.08) !important;
                padding: 10px !important;
                display: flex;
                flex-direction: column;
                max-height: min(560px, 82vh) !important;
                overflow: hidden !important;
                min-width: 340px;
                max-width: min(410px, 94vw);
                font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
            }
            .tv-asw-toolbar {
                display: flex; flex-direction: column; gap: 6px;
                margin-bottom: 6px; padding-bottom: 6px;
                border-bottom: 1px solid ${border}; flex-shrink: 0;
            }
            .tv-asw-search {
                width: 100%; box-sizing: border-box;
                height: 30px; padding: 0 10px 0 28px;
                border-radius: 8px; border: 1px solid ${border};
                background: ${subtle}; color: ${text};
                font-size: 11.5px; outline: none;
                transition: border-color 90ms ease, box-shadow 90ms ease, background-color 90ms ease;
            }
            .tv-asw-search:focus {
                border-color: ${pri}; background: ${bg};
                box-shadow: 0 0 0 3px rgba(41,98,255,0.14);
            }
            .tv-asw-search-wrap { position: relative; display: flex; align-items: center; }
            .tv-asw-search-ic {
                position: absolute; left: 9px; font-size: 11px; color: ${muted}; pointer-events: none;
            }
            .tv-asw-search-clr {
                position: absolute; right: 6px; border: none; background: transparent;
                color: ${muted}; font-size: 11px; cursor: pointer; padding: 2px 5px;
                border-radius: 4px; display: none;
            }
            .tv-asw-search-clr:hover { background: ${hover}; color: ${text}; }
            .tv-asw-tabs { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
            .tv-asw-tab {
                height: 22px; padding: 0 8px; border-radius: 999px;
                border: 1px solid ${border}; background: transparent; color: ${muted};
                font-size: 10.5px; font-weight: 700; cursor: pointer;
                transition: all 80ms ease; white-space: nowrap;
            }
            .tv-asw-tab:hover { background: ${hover}; color: ${text}; border-color: rgba(41,98,255,0.35); }
            .tv-asw-tab.is-active { background: ${pri}; color: #fff; border-color: ${pri}; }
            .tv-asw-tab:active { transform: scale(0.96); }
            .tv-asw-scroll {
                overflow-y: auto; overflow-x: hidden; flex: 1 1 auto;
                max-height: min(370px, 52vh); padding-right: 2px;
                scrollbar-width: thin;
            }
            .tv-asw-scroll::-webkit-scrollbar { width: 5px; }
            .tv-asw-scroll::-webkit-scrollbar-thumb { background: ${border}; border-radius: 999px; }
            #tv-acc-sw-paper-box {
                margin-bottom: 6px !important; padding: 6px !important;
                border-radius: 9px !important; border: 1px solid ${border} !important;
                background: ${subtle} !important;
            }
            .tv-asw-row, .tv-paper-sw-row, .tv-acc-sw-fyers-row {
                display: flex !important;
                align-items: center !important;
                justify-content: space-between !important;
                gap: 8px !important;
                position: relative !important;
                padding: 7px 9px !important; margin-bottom: 4px !important;
                border-radius: 8px !important;
                border: 1px solid ${border} !important;
                background: ${bg} !important;
                transition: background-color 110ms ease, border-color 110ms ease, transform 75ms ease, box-shadow 110ms ease !important;
                cursor: pointer;
            }
            .tv-asw-row:hover, .tv-paper-sw-row:hover, .tv-acc-sw-fyers-row:hover {
                background: ${hover} !important;
                border-color: rgba(41,98,255,0.34) !important;
                transform: translateY(-0.5px);
            }
            .tv-asw-row:active, .tv-paper-sw-row:active, .tv-acc-sw-fyers-row:active {
                transform: scale(0.992);
            }
            .tv-asw-row.is-kbd, .tv-paper-sw-row.is-kbd, .tv-acc-sw-fyers-row.is-kbd {
                outline: 2px solid ${pri}; outline-offset: -1px;
                background: ${hover} !important;
            }
            .tv-asw-row.is-current, .tv-paper-sw-row.is-current, .tv-acc-sw-fyers-row.is-current {
                background: ${dark ? 'rgba(41,98,255,0.16)' : 'rgba(41,98,255,0.08)'} !important;
                border-color: rgba(41,98,255,0.45) !important;
                box-shadow: inset 3px 0 0 ${pri};
            }
            .tv-asw-pop button {
                transition: background-color 80ms ease, border-color 80ms ease, color 80ms ease, transform 70ms ease;
            }
            .tv-asw-pop button:hover:not(:disabled) { filter: brightness(0.96); }
            .tv-asw-pop button:active:not(:disabled) { transform: scale(0.96); }
            .tv-asw-pop button:focus-visible { outline: 2px solid ${pri}; outline-offset: 1px; }
            .tv-asw-more {
                width: 100%; height: 24px; margin: 2px 0 4px;
                border-radius: 6px; border: 1px dashed ${border};
                background: transparent; color: ${muted};
                font-size: 10px; font-weight: 700; cursor: pointer;
            }
            .tv-asw-more:hover { background: ${hover}; color: ${pri}; border-color: ${pri}; }
            .tv-asw-empty {
                padding: 16px 8px; text-align: center; font-size: 11px; color: ${muted}; display: none;
            }
            .tv-asw-foot {
                margin-top: 6px; padding-top: 6px; border-top: 1px solid ${border};
                display: flex; align-items: center; justify-content: space-between; gap: 6px; flex-shrink: 0;
            }
            .tv-asw-count { font-size: 10px; color: ${muted}; font-variant-numeric: tabular-nums; }
        `;
        let st = document.getElementById('tv-acc-sw-modern-style');
        if (!st) {
            st = document.createElement('style');
            st.id = 'tv-acc-sw-modern-style';
            document.head.appendChild(st);
        }
        if (st.textContent !== css) st.textContent = css;
        if (pop && pop.classList) pop.classList.add('tv-asw-pop');
    }

    function detectRowKind(el) {
        if (!el || !el.classList) return 'live';
        if (el.classList.contains('tv-paper-sw-row')) return 'paper';
        if (el.classList.contains('tv-acc-sw-fyers-row')) return 'fyers';
        return 'live';
    }

    function isRowActive(el) {
        const txt = String(el && el.textContent || '');
        const bd = String((el && el.style && el.style.borderColor) || '');
        return /\bACTIVE\b/.test(txt) || bd.includes('41, 98, 255') || bd.includes('#2962ff');
    }

    function tagLiveRows(pop) {
        const rows = [];
        pop.querySelectorAll('.tv-paper-sw-row, .tv-acc-sw-fyers-row, .tv-acc-sw-row, [data-acc-id]').forEach((el) => {
            if (el.tagName === 'BUTTON') return;
            if (!el.classList.contains('tv-paper-sw-row') && !el.classList.contains('tv-acc-sw-fyers-row')) {
                el.classList.add('tv-asw-row');
            }
            if (isRowActive(el)) el.classList.add('is-current');
            el.dataset.aswKind = detectRowKind(el);
            el.dataset.aswSearch = String(el.textContent || '').toLowerCase().replace(/\s+/g, ' ');
            rows.push(el);
        });
        return rows;
    }

    function enhance(pop) {
        if (!pop || typeof document === 'undefined') return false;
        ensureStyle(pop);
        // Avoid double-wrapping if enhanced twice
        if (pop.querySelector('.tv-asw-toolbar')) return true;

        const children = Array.from(pop.children);
        if (children.length < 2) return false;
        const header = children[0];
        const footer = children[children.length - 1];
        const middle = children.slice(1, -1);

        const scrollWrap = document.createElement('div');
        scrollWrap.className = 'tv-asw-scroll';
        for (const node of middle) scrollWrap.appendChild(node);

        const emptyEl = document.createElement('div');
        emptyEl.className = 'tv-asw-empty';
        emptyEl.textContent = 'No matching accounts.';
        scrollWrap.appendChild(emptyEl);

        const rows = tagLiveRows(scrollWrap);
        const counts = { all: rows.length, live: 0, paper: 0, fyers: 0, active: 0 };
        for (const r of rows) {
            if (r.dataset.aswKind === 'paper') counts.paper++;
            else if (r.dataset.aswKind === 'fyers') counts.fyers++;
            else counts.live++;
            if (r.classList.contains('is-current')) counts.active++;
        }

        const toolbar = document.createElement('div');
        toolbar.className = 'tv-asw-toolbar';
        const showTabs = [
            { id: 'all', label: `All (${counts.all})` },
            ...(counts.live > 0 ? [{ id: 'live', label: `MT5 (${counts.live})` }] : []),
            ...(counts.fyers > 0 ? [{ id: 'fyers', label: `FYERS (${counts.fyers})` }] : []),
            ...(counts.paper > 0 ? [{ id: 'paper', label: `Paper (${counts.paper})` }] : []),
            ...(counts.active > 0 ? [{ id: 'active', label: `Active (${counts.active})` }] : [])
        ];
        toolbar.innerHTML = `
            <div class="tv-asw-search-wrap">
                <span class="tv-asw-search-ic">⌕</span>
                <input type="search" class="tv-asw-search" placeholder="Search name, #id, server, currency…" autocomplete="off" spellcheck="false" aria-label="Search execution accounts" />
                <button type="button" class="tv-asw-search-clr" title="Clear search">✕</button>
            </div>
            <div class="tv-asw-tabs">${showTabs.map((t) => `<button type="button" class="tv-asw-tab ${t.id === 'all' ? 'is-active' : ''}" data-filter="${t.id}">${t.label}</button>`).join('')}</div>
        `;

        pop.insertBefore(toolbar, header.nextSibling);
        pop.insertBefore(scrollWrap, footer);
        footer.classList.add('tv-asw-foot');
        const countEl = document.createElement('span');
        countEl.className = 'tv-asw-count';
        footer.insertBefore(countEl, footer.firstChild);

        const paperBox = scrollWrap.querySelector('#tv-acc-sw-paper-box');
        let activeFilter = 'all';
        let expandedGroups = { paper: false, live: false };
        let kbdIdx = -1;

        const searchInput = toolbar.querySelector('.tv-asw-search');
        const clearBtn = toolbar.querySelector('.tv-asw-search-clr');

        const ensureMoreBtn = (kind, hiddenN, anchorAfter) => {
            let btn = scrollWrap.querySelector(`.tv-asw-more[data-kind="${kind}"]`);
            if (hiddenN <= 0) { if (btn) btn.remove(); return; }
            if (!btn) {
                btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'tv-asw-more';
                btn.dataset.kind = kind;
                btn.onclick = (e) => {
                    e.stopPropagation();
                    expandedGroups[kind] = !expandedGroups[kind];
                    applyFilter();
                };
                if (anchorAfter && anchorAfter.parentNode) anchorAfter.parentNode.insertBefore(btn, anchorAfter.nextSibling);
                else scrollWrap.appendChild(btn);
            }
            btn.textContent = expandedGroups[kind] ? 'Show less' : `Show ${hiddenN} more ${kind} account${hiddenN === 1 ? '' : 's'}…`;
        };

        const getVisibleRows = () => rows.filter((r) => r.style.display !== 'none');

        const applyFilter = () => {
            const q = String(searchInput.value || '').trim().toLowerCase();
            clearBtn.style.display = q ? 'block' : 'none';
            let shown = 0;
            let paperShown = 0, paperHidden = 0, lastPaper = null;
            let liveShown = 0, liveHidden = 0, lastLive = null;
            const autoExpand = Boolean(q || activeFilter !== 'all');

            for (const r of rows) {
                const kind = r.dataset.aswKind;
                const matchFilter = activeFilter === 'all'
                    || (activeFilter === 'active' ? r.classList.contains('is-current') : kind === activeFilter);
                const matchSearch = !q || r.dataset.aswSearch.includes(q);
                let visible = matchFilter && matchSearch;

                if (visible && !autoExpand && !r.classList.contains('is-current')) {
                    if (kind === 'paper' && !expandedGroups.paper && paperShown >= DEFAULT_COLLAPSE_LIMIT) {
                        visible = false; paperHidden++;
                    } else if (kind === 'live' && !expandedGroups.live && liveShown >= DEFAULT_COLLAPSE_LIMIT) {
                        visible = false; liveHidden++;
                    }
                }
                r.style.display = visible ? 'flex' : 'none';
                r.classList.remove('is-kbd');
                if (visible) {
                    shown++;
                    if (kind === 'paper') { paperShown++; lastPaper = r; }
                    if (kind === 'live') { liveShown++; lastLive = r; }
                }
            }
            if (paperBox) paperBox.style.display = (paperShown > 0 || (activeFilter === 'paper' && !q)) ? '' : 'none';
            ensureMoreBtn('paper', expandedGroups.paper ? 0 : paperHidden, lastPaper || paperBox);
            ensureMoreBtn('live', expandedGroups.live ? 0 : liveHidden, lastLive);
            emptyEl.style.display = shown === 0 ? 'block' : 'none';
            countEl.textContent = shown === rows.length ? `${rows.length} accounts` : `${shown} of ${rows.length} shown`;
            kbdIdx = -1;
        };

        toolbar.querySelectorAll('.tv-asw-tab').forEach((tab) => {
            tab.onclick = (e) => {
                e.stopPropagation();
                activeFilter = tab.dataset.filter || 'all';
                toolbar.querySelectorAll('.tv-asw-tab').forEach((b) => b.classList.toggle('is-active', b === tab));
                applyFilter();
            };
        });
        searchInput.oninput = applyFilter;
        searchInput.onclick = (e) => e.stopPropagation();
        clearBtn.onclick = (e) => { e.stopPropagation(); searchInput.value = ''; applyFilter(); searchInput.focus(); };
        searchInput.onkeydown = (e) => {
            const vis = getVisibleRows();
            if (e.key === 'ArrowDown' && vis.length) {
                e.preventDefault();
                kbdIdx = (kbdIdx + 1) % vis.length;
                vis.forEach((r, i) => r.classList.toggle('is-kbd', i === kbdIdx));
                vis[kbdIdx].scrollIntoView?.({ block: 'nearest' });
            } else if (e.key === 'ArrowUp' && vis.length) {
                e.preventDefault();
                kbdIdx = (kbdIdx - 1 + vis.length) % vis.length;
                vis.forEach((r, i) => r.classList.toggle('is-kbd', i === kbdIdx));
                vis[kbdIdx].scrollIntoView?.({ block: 'nearest' });
            } else if (e.key === 'Enter' && kbdIdx >= 0 && vis[kbdIdx]) {
                e.preventDefault();
                vis[kbdIdx].click();
            } else if (e.key === 'Escape') {
                e.stopPropagation();
                if (searchInput.value) { searchInput.value = ''; applyFilter(); }
                else pop.style.display = 'none';
            }
        };

        applyFilter();
        // Auto-focus search on non-touch desktop for instant typing
        if (rows.length >= 6 && !(global.matchMedia && global.matchMedia('(pointer: coarse)').matches)) {
            setTimeout(() => { try { searchInput.focus({ preventScroll: true }); } catch (_) {} }, 30);
        }
        return true;
    }

    global.TVAccountSwitcherUI = { enhance, DEFAULT_COLLAPSE_LIMIT };
})(typeof window !== 'undefined' ? window : globalThis);
