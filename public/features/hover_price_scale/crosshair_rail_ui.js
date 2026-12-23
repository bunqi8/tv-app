/**
 * Crosshair Quick Rail DOM & Style Renderer (`window.TVCrosshairRailUI`)
 *
 * Implements TradingView's native `+` progressive-disclosure pattern:
 * - Desktop idle crosshair: compact `22×22px` circular `+` button clear of `_tvRightRailReserve`
 *   (no duplicate price, never covers vertical bracket rails), GPU `translate3d` positioning.
 * - Desktop hover/click `+`: expands leftward into clearly labeled chips (`Buy Lmt · 0.01`,
 *   `Sell Stp · 0.01`, `+TP`, `+SL`, `⚡Dyn`) with preserved `title` + `aria-label`.
 * - Mobile: clean `32×32px` `+` anchor tracking price scale while scrolling; tapping opens a
 *   thumb-friendly `44px` bottom bar (`#tv-cqr-mob-bar`) with price, closed chip, and wide buttons.
 */
(function (globalScope) {
    'use strict';

    const PLUS_SVG = '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M8 3.2v9.6M3.2 8h9.6"/></svg>';
    const CLOSE_SVG = '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>';

    function ensureStyles(doc) {
        if (!doc || !doc.head || doc.getElementById('tv-cqr-ui-css')) return;
        const st = doc.createElement('style');
        st.id = 'tv-cqr-ui-css';
        st.textContent = `
            #tv-crosshair-quick-rail {
                position: fixed;
                top: 0;
                left: auto;
                display: none;
                align-items: center;
                gap: 4px;
                height: 24px;
                padding: 0;
                border-radius: 999px;
                user-select: none;
                box-sizing: border-box;
                white-space: nowrap;
                touch-action: manipulation;
                will-change: transform;
                font-family: -apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, Ubuntu, sans-serif;
            }
            #tv-crosshair-quick-rail[data-theme="light"] { --cqr-bg: rgba(255,255,255,0.97); --cqr-fg: #131722; --cqr-brd: rgba(19,23,34,0.16); --cqr-hov: #f2f2f2; --cqr-sh: 0 2px 8px rgba(15,23,42,0.14); --cqr-muted: #64748b; }
            #tv-crosshair-quick-rail[data-theme="dark"] { --cqr-bg: rgba(30,34,45,0.96); --cqr-fg: #d1d4dc; --cqr-brd: rgba(255,255,255,0.18); --cqr-hov: #2e3342; --cqr-sh: 0 2px 10px rgba(0,0,0,0.45); --cqr-muted: #94a3b8; }
            #tv-crosshair-quick-rail .tv-cqr-plus {
                position: relative;
                width: 22px;
                height: 22px;
                padding: 0;
                border: 1px solid var(--cqr-brd);
                border-radius: 999px;
                background: var(--cqr-bg);
                color: var(--cqr-fg);
                box-shadow: var(--cqr-sh);
                display: inline-flex;
                align-items: center;
                justify-content: center;
                cursor: pointer;
                flex-shrink: 0;
                transition: background-color 0.08s ease, transform 0.08s ease, border-color 0.08s ease;
            }
            #tv-crosshair-quick-rail .tv-cqr-plus:hover { background: var(--cqr-hov); transform: scale(1.06); }
            #tv-crosshair-quick-rail[data-closed="1"] .tv-cqr-plus { opacity: 0.78; border-color: rgba(217,119,6,0.55); }
            #tv-crosshair-quick-rail[data-closed="1"] .tv-cqr-plus::after {
                content: "";
                position: absolute;
                right: -1px;
                top: -1px;
                width: 6px;
                height: 6px;
                border-radius: 50%;
                background: #f59e0b;
                box-shadow: 0 0 0 1.5px var(--cqr-bg);
            }
            #tv-crosshair-quick-rail[data-mode="mob"] .tv-cqr-plus { width: 32px; height: 32px; }
            #tv-crosshair-quick-rail .tv-cqr-strip {
                display: none;
                align-items: center;
                gap: 3px;
                height: 24px;
                padding: 0 4px;
                border: 1px solid var(--cqr-brd);
                border-radius: 6px;
                background: var(--cqr-bg);
                box-shadow: var(--cqr-sh);
                backdrop-filter: blur(6px);
                -webkit-backdrop-filter: blur(6px);
            }
            #tv-crosshair-quick-rail[data-expanded="1"] .tv-cqr-strip { display: inline-flex; }
            #tv-crosshair-quick-rail .tv-cqr-closed-tag {
                font-size: 9.5px;
                font-weight: 700;
                color: #b45309;
                padding: 0 4px 0 2px;
                border-right: 1px solid var(--cqr-brd);
                margin-right: 1px;
            }
            #tv-crosshair-quick-rail[data-theme="dark"] .tv-cqr-closed-tag { color: #fbbf24; }
            #tv-crosshair-quick-rail .tv-cqr-btn,
            #tv-cqr-mob-bar .tv-cqr-btn {
                border: 1px solid var(--tv-cqr-brd);
                background: var(--tv-cqr-bg);
                color: var(--tv-cqr-fg);
                border-radius: 4px;
                font-weight: 700;
                line-height: 1;
                display: inline-flex;
                align-items: center;
                justify-content: center;
                gap: 3px;
                cursor: pointer;
                white-space: nowrap;
                touch-action: manipulation;
                font-variant-numeric: tabular-nums;
                transition: filter 0.08s ease;
            }
            #tv-crosshair-quick-rail .tv-cqr-btn { height: 18px; padding: 0 6px; font-size: 10px; }
            #tv-crosshair-quick-rail .tv-cqr-btn:hover { filter: brightness(0.95); }
            #tv-cqr-mob-bar {
                position: fixed;
                left: 8px;
                right: 8px;
                z-index: 10046;
                display: none;
                align-items: center;
                gap: 6px;
                min-height: 44px;
                padding: 4px 8px;
                border-radius: 10px;
                box-sizing: border-box;
                overflow-x: auto;
                scrollbar-width: none;
                backdrop-filter: blur(8px);
                -webkit-backdrop-filter: blur(8px);
                font-family: -apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, Ubuntu, sans-serif;
            }
            #tv-cqr-mob-bar[data-theme="light"] { background: rgba(255,255,255,0.97); color: #131722; border: 1px solid rgba(19,23,34,0.14); box-shadow: 0 4px 16px rgba(15,23,42,0.16); }
            #tv-cqr-mob-bar[data-theme="dark"] { background: rgba(26,30,40,0.97); color: #d1d4dc; border: 1px solid rgba(255,255,255,0.16); box-shadow: 0 6px 20px rgba(0,0,0,0.5); }
            #tv-cqr-mob-bar .tv-cqr-mob-px { font-size: 12px; font-weight: 700; font-variant-numeric: tabular-nums; white-space: nowrap; flex-shrink: 0; }
            #tv-cqr-mob-bar .tv-cqr-mob-closed { font-size: 10px; font-weight: 700; color: #b45309; background: rgba(245,158,11,0.14); padding: 2px 6px; border-radius: 999px; white-space: nowrap; flex-shrink: 0; }
            #tv-cqr-mob-bar[data-theme="dark"] .tv-cqr-mob-closed { color: #fbbf24; }
            #tv-cqr-mob-bar .tv-cqr-mob-btns { display: inline-flex; align-items: center; gap: 6px; margin-left: auto; flex-shrink: 0; }
            #tv-cqr-mob-bar .tv-cqr-btn { height: 36px; min-width: 68px; padding: 0 10px; font-size: 11.5px; border-radius: 7px; }
            #tv-cqr-mob-bar .tv-cqr-mob-x { width: 32px; height: 36px; border: none; border-radius: 7px; background: transparent; color: inherit; opacity: 0.7; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; cursor: pointer; }
        `;
        doc.head.appendChild(st);
    }

    function _renderActionButtons(container, ctx, onExec) {
        container.innerHTML = ctx.actions.map((a, idx) =>
            `<button type="button" class="tv-cqr-btn" data-idx="${idx}" data-id="${a.id}" title="${a.title || a.label}" aria-label="${a.title || a.label}" style="--tv-cqr-fg:${a.color};--tv-cqr-bg:${a.color}18;--tv-cqr-brd:${a.color}55;">${a.iconHtml ? `<span style="display:inline-flex;align-items:center;">${a.iconHtml}</span>` : ''}${a.label ? `<span>${a.label}</span>` : ''}</button>`
        ).join('');
        if (typeof container.querySelectorAll === 'function') {
            container.querySelectorAll('.tv-cqr-btn').forEach((btn) => {
                btn.onmousedown = (ev) => { if (ev) ev.stopPropagation(); };
                btn.onclick = (ev) => {
                    if (ev) { ev.preventDefault(); ev.stopPropagation(); }
                    onExec(btn, ev);
                };
            });
        }
    }

    function _syncTooltips(container, ctx) {
        if (!container || typeof container.querySelectorAll !== 'function') return;
        container.querySelectorAll('.tv-cqr-btn').forEach((btn) => {
            const act = ctx.actions[Number(btn.getAttribute('data-idx'))];
            if (!act) return;
            const t = act.title || act.label;
            btn.setAttribute('aria-label', t);
            btn.setAttribute('title', t);
        });
    }

    function hideMobileBar(doc) {
        const bar = doc && doc.getElementById ? doc.getElementById('tv-cqr-mob-bar') : null;
        if (bar && bar.style.display !== 'none') bar.style.display = 'none';
    }

    function renderRail(doc, rail, opts, onExec, onToggleMobileBar) {
        ensureStyles(doc);
        const { ctx, rightPx, topPx, themeKey, isTouchUiMode, expanded, marketClosed, showMobBar, bottomOffset } = opts;
        rail.setAttribute('data-theme', themeKey);
        rail.setAttribute('data-mode', isTouchUiMode ? 'mob' : 'desk');
        rail.setAttribute('data-expanded', (!isTouchUiMode && expanded) ? '1' : '0');
        rail.setAttribute('data-closed', marketClosed ? '1' : '0');
        rail._tvTouchTapMode = isTouchUiMode;

        // GPU transform positioning for desktop (zero cssText thrash per mousemove); style.top kept synced for mobile price tracking.
        if (rail.style.display !== 'inline-flex') rail.style.display = 'inline-flex';
        const rStr = `${rightPx}px`;
        if (rail._tvLastRight !== rStr) { rail._tvLastRight = rStr; rail.style.right = rStr; }
        if (isTouchUiMode) {
            const tStr = `${topPx}px`;
            if (rail._tvLastTop !== tStr) { rail._tvLastTop = tStr; rail.style.top = tStr; }
            if (rail._tvLastTr !== 'none') { rail._tvLastTr = 'none'; rail.style.transform = 'none'; }
        } else {
            const trStr = `translate3d(0,${topPx}px,0)`;
            if (rail._tvLastTop !== '0px') { rail._tvLastTop = '0px'; rail.style.top = '0px'; }
            if (rail._tvLastTr !== trStr) { rail._tvLastTr = trStr; rail.style.transform = trStr; }
        }
        const zStr = isTouchUiMode ? '10045' : '23';
        if (rail._tvLastZ !== zStr) { rail._tvLastZ = zStr; rail.style.zIndex = zStr; }

        const actSig = `${themeKey}:${isTouchUiMode ? 'mob' : 'desk'}:${marketClosed ? 1 : 0}:${ctx.actions.map(a => `${a.id}:${a.label}:${a.color}`).join('|')}`;
        if (rail._tvActSig !== actSig) {
            rail._tvActSig = actSig;
            const closedTag = marketClosed ? '<span class="tv-cqr-closed-tag">Closed</span>' : '';
            const plusTitle = marketClosed ? `Market closed · Quick actions @ ${ctx.formattedPx}` : `Quick order & TP/SL @ ${ctx.formattedPx}`;
            rail.innerHTML = `<span class="tv-cqr-strip">${closedTag}<span class="tv-cqr-btns" style="display:inline-flex;align-items:center;gap:3px;"></span></span><button type="button" class="tv-cqr-plus" aria-label="${plusTitle}" title="${plusTitle}">${PLUS_SVG}</button>`;
            const btnsEl = rail.querySelector && rail.querySelector('.tv-cqr-btns');
            if (btnsEl) _renderActionButtons(btnsEl, ctx, onExec);
            const plusBtn = rail.querySelector && rail.querySelector('.tv-cqr-plus');
            if (plusBtn) {
                plusBtn.onmousedown = (ev) => { if (ev) ev.stopPropagation(); };
                plusBtn.onclick = (ev) => {
                    if (ev) { ev.preventDefault(); ev.stopPropagation(); }
                    if (isTouchUiMode) onToggleMobileBar();
                    else {
                        rail._tvExpanded = !rail._tvExpanded;
                        rail.setAttribute('data-expanded', rail._tvExpanded ? '1' : '0');
                    }
                };
            }
        } else {
            const btnsEl = rail.querySelector && rail.querySelector('.tv-cqr-btns');
            if (btnsEl) _syncTooltips(btnsEl, ctx);
            const plusBtn = rail.querySelector && rail.querySelector('.tv-cqr-plus');
            if (plusBtn) {
                const plusTitle = marketClosed ? `Market closed · Quick actions @ ${ctx.formattedPx}` : `Quick order & TP/SL @ ${ctx.formattedPx}`;
                plusBtn.setAttribute('title', plusTitle);
                plusBtn.setAttribute('aria-label', plusTitle);
            }
        }

        if (isTouchUiMode && showMobBar && doc && doc.createElement) {
            let bar = doc.getElementById('tv-cqr-mob-bar');
            if (!bar) {
                bar = doc.createElement('div');
                bar.id = 'tv-cqr-mob-bar';
                bar.setAttribute('role', 'toolbar');
                bar.setAttribute('aria-label', 'Price quick actions');
                doc.body.appendChild(bar);
            }
            bar.setAttribute('data-theme', themeKey);
            bar.style.bottom = `${Math.max(8, Math.round(Number(bottomOffset || 0) + 8))}px`;
            bar.style.display = 'flex';
            const barSig = `${themeKey}:${marketClosed ? 1 : 0}:${ctx.actions.map(a => `${a.id}:${a.label}`).join('|')}`;
            if (bar._tvBarSig !== barSig) {
                bar._tvBarSig = barSig;
                bar.innerHTML = `<span class="tv-cqr-mob-px">${ctx.formattedPx}</span>${marketClosed ? '<span class="tv-cqr-mob-closed">Closed</span>' : ''}<span class="tv-cqr-mob-btns"></span><button type="button" class="tv-cqr-mob-x" aria-label="Close" title="Close">${CLOSE_SVG}</button>`;
                const mBtns = bar.querySelector && bar.querySelector('.tv-cqr-mob-btns');
                if (mBtns) _renderActionButtons(mBtns, ctx, onExec);
                const xBtn = bar.querySelector && bar.querySelector('.tv-cqr-mob-x');
                if (xBtn) xBtn.onclick = (ev) => { if (ev) { ev.preventDefault(); ev.stopPropagation(); } hideMobileBar(doc); };
            } else {
                const pxEl = bar.querySelector && bar.querySelector('.tv-cqr-mob-px');
                if (pxEl) pxEl.textContent = ctx.formattedPx;
                const mBtns = bar.querySelector && bar.querySelector('.tv-cqr-mob-btns');
                if (mBtns) _syncTooltips(mBtns, ctx);
            }
        } else if (!isTouchUiMode) {
            hideMobileBar(doc);
        }
    }

    globalScope.TVCrosshairRailUI = { ensureStyles, renderRail, hideMobileBar };
})(typeof window !== 'undefined' ? window : globalThis);
