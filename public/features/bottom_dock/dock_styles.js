/* Responsive Desktop & Gesture-Safe Mobile Styles for Bottom Dock Tabs (`TVDockEnhance`).
 * Dynamic expanding active tab + icon-only inactive chips + 1-click collapse/expand toggle.
 * Zero <head> budget cost (lazy-loaded post-chart-ready by `features/bottom_dock.js`). */
(function (root) {
    'use strict';

    const STYLE_ID = 'tv-dock-enhance-styles';

    function inject() {
        if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
        const style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = `
            /* Desktop: pixel-aligned 34px strip with unified 24px control geometry & crisp hover/press */
            @media (min-width: 721px) {
                .tv-dock-tab-group[data-dock-group="paper"],
                .tv-dock-tab-group[data-dock-group="strategy"] {
                    margin-left: 0 !important;
                    order: 1 !important;
                }
                .tv-dock-tab-group[data-dock-group="paper"] { order: 30 !important; }
                .tv-dock-tab-group[data-dock-group="strategy"] { order: 40 !important; }
                .tv-dock-tab-group.is-before-paper::after { display: block !important; }
                #tv-dock-strip { height: 34px !important; min-height: 34px !important; max-height: 34px !important; flex: 0 0 34px !important; align-items: center !important; padding: 0 8px !important; gap: 4px !important; }
                #tv-dock-tabs { align-items: center !important; height: 100% !important; }
                .tv-dock-tab-group { position: relative; align-items: center !important; gap: 1px !important; transition: flex-basis 160ms cubic-bezier(0.2, 0.8, 0.2, 1), margin 160ms ease; }
                .tv-dock-tab-group.has-next-visible-tab { margin-right: 11px !important; }
                .tv-dock-tab-group.has-next-visible-tab::after { right: -6px !important; top: 9px !important; bottom: 9px !important; }
                .tv-dock-tab-group[data-de-collapsed="1"].has-next-visible-tab { margin-right: 3px !important; }
                .tv-dock-tab-group[data-de-collapsed="1"].has-next-visible-tab::after { display: none !important; }
                .tv-dock-tab-btn {
                    gap: 6px; padding: 0 9px; height: 24px !important; margin: 0 !important; align-self: center !important;
                    border-radius: 6px; font-variant-numeric: tabular-nums;
                    transition: background-color 120ms ease, border-color 120ms ease, box-shadow 120ms ease, transform 80ms ease, width 160ms cubic-bezier(0.2, 0.8, 0.2, 1), padding 160ms ease;
                }
                .tv-dock-tab-btn:not(.is-selected-open):not(.is-selected-closed):hover { transform: translateY(-0.5px); }
                .tv-dock-tab-btn:active { transform: scale(0.97) !important; }
                .tv-dock-tab-btn.is-selected-closed { box-shadow: inset 0 -2px 0 var(--tv-dock-tab-accent, var(--tv-dock-accent, #2962ff)), 0 1px 2px rgba(41, 98, 255, 0.14) !important; }
                .tv-dock-tab-btn.is-selected-open { height: 29px !important; margin: 5px 0 0 0 !important; align-self: flex-end !important; border-radius: 7px 7px 0 0 !important; }
                .tv-dock-tab-btn.is-chart-broker:not(.is-selected-open):not(.is-selected-closed) { box-shadow: inset 0 -2px 0 var(--tv-de-ctx-accent, rgba(41, 98, 255, 0.52)); }
                #tv-dock-right { display: inline-flex !important; align-items: center !important; gap: 4px !important; height: 100% !important; padding-left: 6px !important; }
                #tv-dock-status-slot { display: inline-flex !important; align-items: center !important; gap: 4px !important; }
                #tv-commit-pill, #tv-fr-hud-pill, #tv-oci-ip-pill { height: 24px !important; border-radius: 6px !important; box-sizing: border-box !important; }
                .tv-dock-win-btn { width: 24px !important; height: 24px !important; border-radius: 6px !important; transition: background-color 110ms ease, color 110ms ease, transform 80ms ease !important; }
                .tv-dock-win-btn:active { transform: scale(0.93) !important; }
                /* Desktop icon-only collapsed tab chip */
                .tv-dock-tab-group[data-de-collapsed="1"] .tv-dock-tab-btn { width: 34px !important; min-width: 34px !important; max-width: 34px !important; padding: 0 !important; gap: 0 !important; justify-content: center !important; position: relative !important; overflow: visible !important; }
                .tv-dock-tab-group[data-de-collapsed="1"] .tv-dock-tab-btn > :not(.tv-de-desk-ico):not(.tv-de-dot):not(.tv-dock-tab-badge) { display: none !important; }
                .tv-dock-tab-group[data-de-collapsed="1"] .tv-de-desk-ico { opacity: 0.82; transform: scale(1.06); transition: opacity 120ms ease, transform 120ms ease; }
                .tv-dock-tab-group[data-de-collapsed="1"] .tv-dock-tab-btn:hover .tv-de-desk-ico { opacity: 1; transform: scale(1.12); }
                .tv-dock-tab-group[data-de-collapsed="1"] .tv-de-dot { position: absolute !important; right: 4px !important; bottom: 2.5px !important; width: 6.5px !important; height: 6.5px !important; box-shadow: 0 0 0 1.5px var(--tv-dock-strip-bg, #f1f4f9) !important; z-index: 2; }
                .tv-dock-tab-group[data-de-collapsed="1"] .tv-dock-tab-badge { position: absolute !important; top: -2px !important; right: -3px !important; margin: 0 !important; min-width: 14px !important; height: 14px !important; padding: 0 3px !important; font-size: 8.5px !important; line-height: 14px !important; display: inline-flex !important; align-items: center !important; justify-content: center !important; box-shadow: 0 0 0 1.5px var(--tv-dock-strip-bg, #f1f4f9) !important; z-index: 3; }
                .tv-dock-tab-group[data-de-collapsed="1"] .tv-de-peek-btn, .tv-dock-tab-group[data-de-collapsed="1"] .tv-dock-quick-jumps { display: none !important; }
                #tv-de-tab-toggle-btn {
                    display: inline-flex !important; align-items: center; justify-content: center; width: 24px; height: 24px; margin: 0 2px; padding: 0;
                    border: 1px solid transparent; border-radius: 6px; background: transparent; color: var(--tv-dock-muted, #64748b);
                    cursor: pointer; flex-shrink: 0; opacity: 0.8; transition: background-color 120ms ease, border-color 120ms ease, opacity 120ms ease, color 120ms ease, transform 80ms ease;
                }
                #tv-de-tab-toggle-btn:hover { opacity: 1; background: var(--tv-dock-hover-bg, rgba(100, 116, 139, 0.12)); border-color: var(--tv-dock-border, rgba(100, 116, 139, 0.22)); color: var(--tv-dock-text, #131722); }
                #tv-de-tab-toggle-btn:active { transform: scale(0.93); }
                #tv-de-tab-toggle-btn.is-compact { color: #2962ff; background: rgba(41, 98, 255, 0.08); border-color: rgba(41, 98, 255, 0.3); opacity: 1; }
            }

            /* Consistent single status dot */
            .tv-de-dot {
                width: 6px;
                height: 6px;
                border-radius: 50%;
                flex-shrink: 0;
                background: #787b86;
                box-shadow: 0 0 0 1.5px rgba(255, 255, 255, 0.35);
            }
            .tv-de-dot.is-online { background: #089981; }
            .tv-de-dot.is-degraded { background: #d97706; }
            .tv-de-dot.is-offline { background: #f23645; }
            .tv-de-dot.is-paper { background: #8b5cf6; }

            /* Subtle violet tint for Paper SIM */
            .tv-dock-tab-btn[data-dock-tab="paper"]:not(.is-selected-open):not(.is-selected-closed) {
                background: rgba(124, 58, 237, 0.06);
                border: 1px solid transparent;
            }
            .tv-de-sim-tag {
                font-size: 9px;
                font-weight: 800;
                letter-spacing: 0.03em;
                padding: 1px 4px;
                border-radius: 4px;
                background: rgba(124, 58, 237, 0.14);
                color: #7c3aed;
                line-height: 1.25;
                flex-shrink: 0;
            }
            .tv-dock-tab-badge.has-other-active { box-shadow: none !important; }
            .tv-dock-tab-badge.has-other-active::after { display: none !important; }
            .tv-de-other-chip {
                font-size: 9.5px;
                font-weight: 700;
                padding: 1px 4px;
                border-radius: 999px;
                background: rgba(245, 158, 11, 0.18);
                color: #b45309;
                border: 1px solid rgba(245, 158, 11, 0.45);
                line-height: 1.25;
                font-variant-numeric: tabular-nums;
                flex-shrink: 0;
            }
            .theme-dark .tv-de-other-chip { color: #fbbf24; }
            .theme-dark .tv-de-sim-tag { color: #c4b5fd; background: rgba(139, 92, 246, 0.22); }

            /* Eliminate duplicate legacy ::before dot & redundant green WS chip */
            .tv-dock-tab-btn.tv-de-has-dot::before { display: none !important; content: none !important; }
            .tv-dock-tab-btn.tv-de-has-dot .tv-dock-tab-sub.tv-de-hide-ws { display: none !important; }

            .tv-de-peek-btn { display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 24px; padding: 0; margin: 0; border: none; border-radius: 5px; background: transparent; color: var(--tv-dock-muted, #64748b); cursor: pointer; flex-shrink: 0; opacity: 0.72; transition: background 110ms ease, opacity 110ms ease, color 110ms ease, transform 80ms ease; }
            .tv-de-peek-btn:hover { opacity: 1; background: var(--tv-dock-hover-bg, rgba(100, 116, 139, 0.14)); color: var(--tv-dock-text, #131722); }
            .tv-de-peek-btn:active { transform: scale(0.9); }

            /* Right-side desktop context actions + exposure chip (unified 24px / 6px geometry) */
            #tv-de-context-bar { display: none; align-items: center; gap: 4px; margin-right: 4px; flex-shrink: 0; }
            @media (min-width: 960px) { #tv-de-context-bar { display: inline-flex; } }
            .tv-de-ctx-btn {
                display: inline-flex; align-items: center; gap: 4px; height: 24px; padding: 0 9px; border-radius: 6px;
                border: 1px solid var(--tv-dock-border, rgba(100, 116, 139, 0.28)); background: var(--tv-dock-panel-bg, #ffffff);
                color: var(--tv-dock-text, #131722); font-size: 11px; font-weight: 600; cursor: pointer; white-space: nowrap;
                font-variant-numeric: tabular-nums; transition: background-color 120ms ease, border-color 120ms ease, transform 80ms ease, box-shadow 120ms ease;
            }
            .tv-de-ctx-btn:hover { background: var(--tv-dock-hover-bg, rgba(41, 98, 255, 0.08)); border-color: rgba(41, 98, 255, 0.45); box-shadow: 0 1px 3px rgba(41, 98, 255, 0.12); transform: translateY(-0.5px); }
            .tv-de-ctx-btn:active { transform: scale(0.96); }
            .tv-de-exp-pill {
                display: inline-flex; align-items: center; gap: 5px; height: 24px; padding: 0 8px; border-radius: 6px;
                border: 1px solid var(--tv-dock-border, rgba(100, 116, 139, 0.2)); background: var(--tv-dock-qjump-bg, rgba(100, 116, 139, 0.08));
                font-size: 11px; font-weight: 700; font-variant-numeric: tabular-nums; white-space: nowrap; box-sizing: border-box;
            }
            .tv-de-pos { color: #089981; }
            .tv-de-neg { color: #f23645; }

            /* Mobile & Gesture-Safe Expanding Active Tab + Icon-Only Inactive Chips */
            #tv-de-swipe-handle, .tv-de-mob-view, #tv-de-mob-tools-btn, #tv-de-tab-toggle-btn { display: none; }
            @media (max-width: 720px), (pointer: coarse) {
                #tv-bottom-dock {
                    background: var(--tv-dock-panel-bg, #ffffff) !important;
                    border-top: 1px solid var(--tv-dock-border, rgba(15, 23, 42, 0.12)) !important;
                    padding-bottom: max(4px, env(safe-area-inset-bottom, 0px));
                    box-sizing: border-box;
                    overscroll-behavior: contain;
                }
                #tv-bottom-dock.dock-fullscreen { padding-bottom: env(safe-area-inset-bottom, 0px); }
                #tv-bottom-dock:not(.dock-open) #tv-de-swipe-handle {
                    display: block;
                    position: absolute;
                    top: -5px;
                    left: 50%;
                    transform: translateX(-50%);
                    width: 28px;
                    height: 3px;
                    border-radius: 999px;
                    background: rgba(100, 116, 139, 0.34);
                    pointer-events: none;
                    z-index: 30;
                }
                /* Hide desktop status pills & right chrome on mobile — exposed cleanly via ••• Tools */
                #tv-bottom-dock #tv-dock-right,
                #tv-bottom-dock #tv-dock-status-slot,
                #tv-de-tab-toggle-btn,
                #tv-de-context-bar {
                    display: none !important;
                }
                #tv-dock-strip {
                    flex: 0 0 auto !important;
                    height: 44px !important;
                    min-height: 44px !important;
                    max-height: 44px !important;
                    padding: 2px 0 0 0 !important;
                    gap: 0 !important;
                    background: transparent !important;
                    touch-action: pan-y;
                }
                #tv-bottom-dock.dock-open #tv-dock-strip {
                    height: 42px !important;
                    min-height: 42px !important;
                    max-height: 42px !important;
                    padding: 0 !important;
                }
                #tv-dock-tabs {
                    display: flex !important;
                    align-items: stretch !important;
                    flex: 1 1 auto !important;
                    min-width: 0 !important;
                    gap: 0 !important;
                    overflow-x: auto !important;
                    overflow-y: hidden !important;
                    scrollbar-width: none !important;
                    padding: 0 !important;
                    touch-action: pan-x pan-y;
                }
                #tv-dock-tabs::-webkit-scrollbar { display: none; }
                .tv-dock-tab-group {
                    flex: 1 1 auto !important;
                    min-width: 0 !important;
                    margin: 0 !important;
                    position: relative;
                    transition: flex-basis 180ms cubic-bezier(0.2, 0.8, 0.2, 1), flex-grow 180ms cubic-bezier(0.2, 0.8, 0.2, 1);
                }
                #tv-bottom-dock[data-de-tab-mode="expanded"] .tv-dock-tab-group[data-de-collapsed="0"] {
                    flex: 1 0 108px !important;
                }
                #tv-bottom-dock[data-de-tab-mode="expanded"] .tv-dock-tab-btn {
                    padding: 3px 5px 2px 6px !important;
                }
                #tv-bottom-dock[data-de-tab-mode="expanded"] .tv-de-mob-exp .tv-de-sim-tag {
                    display: none !important;
                }
                #tv-bottom-dock[data-de-tab-mode="expanded"] .tv-de-m1 { font-size: 11px; gap: 3.5px; }
                #tv-bottom-dock[data-de-tab-mode="expanded"] .tv-de-m2 { font-size: 10px; gap: 3px; }
                #tv-bottom-dock[data-de-tab-mode="expanded"] .tv-de-mdelta,
                #tv-bottom-dock[data-de-tab-mode="expanded"] .tv-de-mmore,
                #tv-bottom-dock[data-de-tab-mode="expanded"] .tv-de-mother { display: none !important; }
                .tv-dock-tab-group[data-de-collapsed="1"] {
                    flex: 0 0 44px !important;
                    min-width: 44px !important;
                    max-width: 44px !important;
                }
                .tv-dock-tab-group.has-next-visible-tab::after,
                .tv-dock-tab-group.is-before-paper::after { display: none !important; }
                .tv-dock-tab-btn,
                .tv-dock-tab-btn.is-selected-closed,
                .tv-dock-tab-btn.is-selected-open {
                    width: 100% !important;
                    min-width: 0 !important;
                    max-width: none !important;
                    height: 100% !important;
                    padding: 3px 8px 2px 10px !important;
                    margin: 0 !important;
                    border: none !important;
                    border-radius: 0 !important;
                    background: transparent !important;
                    box-shadow: none !important;
                    display: flex !important;
                    align-items: center !important;
                    justify-content: flex-start !important;
                    position: relative !important;
                    touch-action: manipulation;
                    overflow: hidden !important;
                }
                .tv-dock-tab-group[data-de-collapsed="1"] .tv-dock-tab-btn {
                    padding: 0 !important;
                    justify-content: center !important;
                }
                .tv-dock-tab-btn.is-selected-closed,
                .tv-dock-tab-btn.is-selected-open {
                    box-shadow: inset 0 2px 0 var(--tv-dock-tab-accent, var(--tv-dock-accent, #2962ff)) !important;
                    background: rgba(41, 98, 255, 0.055) !important;
                }
                .tv-dock-tab-btn[data-dock-tab="paper"].is-selected-closed,
                .tv-dock-tab-btn[data-dock-tab="paper"].is-selected-open {
                    --tv-dock-tab-accent: #7c3aed !important;
                    background: rgba(124, 58, 237, 0.075) !important;
                }
                .tv-dock-tab-btn[data-dock-tab="paper"]:not(.is-selected-closed):not(.is-selected-open) {
                    background: transparent !important;
                    border: none !important;
                }
                .tv-dock-tab-btn:active { background: var(--tv-dock-hover-bg, rgba(100, 116, 139, 0.09)) !important; }
                .tv-dock-tab-btn > :not(.tv-de-mob-view) { display: none !important; }

                /* Expanded mobile tab view (full name + balance + P&L + count) */
                .tv-de-mob-view {
                    display: flex !important;
                    align-items: center;
                    width: 100%;
                    height: 100%;
                    min-width: 0;
                    overflow: hidden;
                }
                .tv-de-mob-exp {
                    display: flex;
                    flex-direction: column;
                    justify-content: center;
                    align-items: flex-start;
                    gap: 1.5px;
                    width: 100%;
                    min-width: 0;
                    overflow: hidden;
                }
                .tv-de-mob-ico { display: none; }
                .tv-dock-tab-group[data-de-collapsed="1"] .tv-de-mob-exp { display: none !important; }
                .tv-dock-tab-group[data-de-collapsed="1"] .tv-de-mob-ico {
                    display: flex !important;
                    align-items: center;
                    justify-content: center;
                    position: relative;
                    width: 30px;
                    height: 30px;
                    border-radius: 8px;
                }
                .tv-de-mico-svg {
                    display: inline-flex;
                    align-items: center;
                    justify-content: center;
                    width: 17px;
                    height: 17px;
                    opacity: 0.78;
                }
                .tv-de-mico-svg > svg,
                .tv-de-mico-svg > img { width: 17px !important; height: 17px !important; display: block; }
                .tv-de-mico-dot {
                    position: absolute;
                    right: 2px;
                    bottom: 2px;
                    width: 6.5px;
                    height: 6.5px;
                    border-radius: 50%;
                    background: #787b86;
                    box-shadow: 0 0 0 1.5px var(--tv-dock-panel-bg, #ffffff);
                }
                .tv-de-mico-dot.is-online { background: #089981; }
                .tv-de-mico-dot.is-degraded { background: #d97706; }
                .tv-de-mico-dot.is-offline { background: #f23645; }
                .tv-de-mico-dot.is-paper { background: #8b5cf6; }
                .tv-de-mico-bdg {
                    position: absolute;
                    top: -1px;
                    right: -2px;
                    min-width: 14px;
                    height: 14px;
                    padding: 0 3px;
                    border-radius: 999px;
                    background: #131722;
                    color: #ffffff;
                    font-size: 8.5px;
                    font-weight: 800;
                    line-height: 14px;
                    text-align: center;
                    box-shadow: 0 0 0 1.5px var(--tv-dock-panel-bg, #ffffff);
                    font-variant-numeric: tabular-nums;
                }
                .theme-dark .tv-de-mico-bdg { background: #e2e8f0; color: #0f172a; }
                .tv-dock-tab-btn[data-dock-tab="paper"] .tv-de-mico-bdg { background: #7c3aed; color: #ffffff; }

                .tv-de-m1, .tv-de-m2 {
                    display: flex;
                    align-items: center;
                    max-width: 100%;
                    width: 100%;
                    min-width: 0;
                    line-height: 1.15;
                    white-space: nowrap;
                }
                .tv-de-m1 { gap: 5px; font-size: 12px; font-weight: 700; color: var(--tv-dock-muted, #64748b); }
                .tv-de-m1-ico {
                    display: inline-flex;
                    align-items: center;
                    justify-content: center;
                    width: 13px;
                    height: 13px;
                    flex-shrink: 0;
                }
                .tv-de-m1-ico > svg,
                .tv-de-m1-ico > img { width: 13px !important; height: 13px !important; display: block; }
                .tv-dock-tab-btn.is-selected-closed .tv-de-m1,
                .tv-dock-tab-btn.is-selected-open .tv-de-m1 { color: var(--tv-dock-tab-accent, #2962ff); }
                .tv-dock-tab-btn[data-dock-tab="paper"] .tv-de-m1 { color: #7c3aed; }
                .tv-de-m2 { gap: 5px; font-size: 11px; font-weight: 700; font-variant-numeric: tabular-nums; color: var(--tv-dock-text, #131722); }
                .tv-de-mdot { width: 5px; height: 5px; border-radius: 50%; flex-shrink: 0; background: #787b86; }
                .tv-de-mdot.is-online { background: #089981; }
                .tv-de-mdot.is-degraded { background: #d97706; }
                .tv-de-mdot.is-offline { background: #f23645; }
                .tv-de-mdot.is-paper { background: #8b5cf6; }
                .tv-de-mttl { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
                .tv-de-mbal { white-space: nowrap; flex-shrink: 0; }
                .tv-de-mdelta { font-size: 10.5px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
                .tv-de-msub {
                    font-size: 8.5px;
                    font-weight: 800;
                    padding: 0.5px 4px;
                    border-radius: 4px;
                    background: rgba(245, 158, 11, 0.16);
                    color: #b45309;
                    line-height: 1.25;
                    flex-shrink: 0;
                }
                .tv-de-msub.is-bad { background: rgba(242, 54, 69, 0.14); color: #f23645; }
                .theme-dark .tv-de-msub:not(.is-bad) { color: #fbbf24; }
                .tv-de-mbdg {
                    margin-left: auto;
                    font-size: 9.5px;
                    font-weight: 800;
                    padding: 1px 5.5px;
                    border-radius: 999px;
                    background: rgba(100, 116, 139, 0.16);
                    color: var(--tv-dock-text, #131722);
                    line-height: 1.25;
                    flex-shrink: 0;
                }
                .tv-de-mother {
                    font-size: 9px;
                    font-weight: 800;
                    padding: 0.5px 4.5px;
                    border-radius: 999px;
                    background: rgba(245, 158, 11, 0.16);
                    color: #b45309;
                    border: 1px solid rgba(245, 158, 11, 0.4);
                    line-height: 1.25;
                    flex-shrink: 0;
                }
                .theme-dark .tv-de-mother { color: #fbbf24; }
                .tv-de-mmore {
                    margin-left: auto;
                    font-size: 9.5px;
                    font-weight: 600;
                    color: var(--tv-dock-muted, #64748b);
                    white-space: nowrap;
                    overflow: hidden;
                    text-overflow: ellipsis;
                    min-width: 0;
                    font-variant-numeric: tabular-nums;
                    padding-left: 6px;
                }
                .tv-dock-tab-btn.is-selected-closed .tv-de-mbdg,
                .tv-dock-tab-btn.is-selected-open .tv-de-mbdg { background: rgba(41, 98, 255, 0.14); color: #2962ff; }
                .tv-dock-tab-btn[data-dock-tab="paper"] .tv-de-mbdg { background: rgba(124, 58, 237, 0.14); color: #7c3aed; }
                .tv-de-peek-btn { display: none !important; }

                /* Sleek Tools button on right */
                #tv-de-mob-tools-btn {
                    display: flex !important;
                    flex-direction: column;
                    align-items: center;
                    justify-content: center;
                    gap: 1.5px;
                    flex: 0 0 48px;
                    height: 100%;
                    padding: 2px 2px 1px 2px;
                    margin: 0;
                    border: none;
                    border-left: 1px solid var(--tv-dock-border, rgba(15, 23, 42, 0.09));
                    background: transparent;
                    color: var(--tv-dock-muted, #64748b);
                    font-family: inherit;
                    font-size: 9px;
                    font-weight: 600;
                    cursor: pointer;
                    position: relative;
                    touch-action: manipulation;
                }
                #tv-de-mob-tools-btn:active { background: var(--tv-dock-hover-bg, rgba(100, 116, 139, 0.08)); }
                #tv-de-mob-tools-dot {
                    position: absolute;
                    top: 6px;
                    right: 10px;
                    width: 6px;
                    height: 6px;
                    border-radius: 50%;
                    display: none;
                }
                /* Deduplicate equity in open mobile broker header so Hedge/controls fit unclipped */
                .tv-bp-mob-kpis-btn > span:first-child { display: none !important; }
                .tv-bp-hdr-bar { gap: 4px !important; overflow-x: auto !important; scrollbar-width: none !important; }
            }

            /* Quick-Peek Floating Popover (Desktop) & Bottom Sheet (Mobile) — GPU isolated to prevent chart-tick flicker */
            #tv-de-peek-backdrop {
                position: fixed;
                inset: 0;
                z-index: 100080;
                background: rgba(15, 23, 42, 0.30);
                transform: translateZ(0);
                backface-visibility: hidden;
                will-change: opacity;
            }
            #tv-de-peek-card {
                position: fixed; z-index: 100085; width: min(390px, calc(100vw - 16px)); max-width: calc(100vw - 16px);
                border-radius: 12px; padding: 11px; box-shadow: 0 18px 44px rgba(15, 23, 42, 0.22), 0 2px 8px rgba(15, 23, 42, 0.08);
                border: 1px solid var(--tv-dock-border, rgba(100, 116, 139, 0.22)); background: var(--tv-dock-panel-bg, #ffffff);
                color: var(--tv-dock-text, #131722); font-family: -apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, sans-serif;
                box-sizing: border-box; transform: translateZ(0); backface-visibility: hidden; isolation: isolate; contain: layout paint;
            }
            #tv-de-peek-card button { outline: none; -webkit-tap-highlight-color: transparent; transition: background-color 110ms ease, border-color 110ms ease, transform 75ms ease, color 110ms ease; }
            #tv-de-peek-card button:focus-visible { box-shadow: 0 0 0 2px rgba(41, 98, 255, 0.38); }
            #tv-de-peek-card.is-sheet { left: 8px !important; right: 8px !important; width: auto !important; max-width: none !important; bottom: max(12px, calc(env(safe-area-inset-bottom, 0px) + 10px)) !important; border-radius: 16px; padding: 12px; }
            .tv-de-pk-hdr { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px; font-size: 12.5px; font-weight: 700; }
            .tv-de-pk-search { width: 100%; height: 30px; padding: 0 10px; margin-bottom: 6px; box-sizing: border-box; border-radius: 8px; border: 1px solid var(--tv-dock-border, rgba(100, 116, 139, 0.24)); background: var(--tv-dock-qjump-bg, rgba(100, 116, 139, 0.06)); color: inherit; font-size: 11.5px; outline: none; }
            .tv-de-pk-search:focus { border-color: #2962ff; box-shadow: 0 0 0 3px rgba(41, 98, 255, 0.14); }
            .tv-de-pk-grp { font-size: 9.5px; font-weight: 800; letter-spacing: 0.04em; text-transform: uppercase; color: var(--tv-dock-muted, #64748b); padding: 6px 3px 3px; flex-shrink: 0; }
            .tv-de-pk-grp:first-child { padding-top: 1px; }
            .tv-de-pk-rows { display: flex; flex-direction: column; gap: 4px; max-height: min(64vh, 460px); overflow-y: auto; overflow-x: hidden; padding: 1px 2px 1px 0; scrollbar-width: thin; }
            .tv-de-pk-row {
                display: flex; align-items: center; justify-content: space-between; gap: 10px; width: 100%; flex-shrink: 0; box-sizing: border-box;
                min-height: 44px; padding: 7px 9px; border-radius: 8px;
                border: 1px solid var(--tv-dock-border, rgba(100, 116, 139, 0.16)); background: transparent;
                color: inherit; cursor: pointer; text-align: left; font-variant-numeric: tabular-nums;
            }
            #tv-de-peek-card.is-sheet .tv-de-pk-row { min-height: 46px; }
            .tv-de-pk-row:hover { background: var(--tv-dock-hover-bg, rgba(41, 98, 255, 0.06)); border-color: rgba(41, 98, 255, 0.34); }
            .tv-de-pk-row:active { transform: scale(0.99); }
            .tv-de-pk-row.is-active { border-color: rgba(41, 98, 255, 0.48); background: rgba(41, 98, 255, 0.07); box-shadow: inset 3px 0 0 #2962ff; }
            .tv-de-pk-row[data-broker="paper"].is-active { border-color: rgba(124, 58, 237, 0.5); background: rgba(124, 58, 237, 0.075); box-shadow: inset 3px 0 0 #7c3aed; }
            .tv-de-pk-row.is-kbd { outline: 2px solid #2962ff; outline-offset: -1px; }
            .tv-de-pk-row.tv-de-pk-hidden { display: none !important; }
            .tv-de-pk-toggle {
                width: 100%; height: 26px; flex-shrink: 0; margin: 2px 0; padding: 0 8px;
                display: flex; align-items: center; justify-content: space-between;
                border-radius: 6px; border: 1px dashed var(--tv-dock-border, rgba(100, 116, 139, 0.24));
                background: transparent; color: var(--tv-dock-muted, #64748b); font-size: 10.5px; font-weight: 700; cursor: pointer;
            }
            .tv-de-pk-toggle:hover { background: var(--tv-dock-qjump-bg, rgba(100, 116, 139, 0.06)); color: inherit; }
            .tv-de-pk-tag { font-size: 8.5px; font-weight: 800; padding: 1px 4px; border-radius: 4px; letter-spacing: 0.02em; text-transform: uppercase; background: rgba(100, 116, 139, 0.14); color: var(--tv-dock-muted, #64748b); flex-shrink: 0; }
            .tv-de-pk-tag.is-cnt { background: rgba(41, 98, 255, 0.12); color: #2962ff; }
            .tv-de-pk-muted { color: var(--tv-dock-muted, #64748b); }
            .tv-de-pk-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 8px; padding-top: 7px; border-top: 1px solid var(--tv-dock-border, rgba(100, 116, 139, 0.18)); }
            .tv-de-pk-links { display: flex; align-items: center; gap: 4px; font-size: 11px; color: var(--tv-dock-muted, #64748b); }
            .tv-de-pk-link { border: none; background: transparent; color: inherit; font-size: 11px; font-weight: 600; cursor: pointer; padding: 2px 5px; border-radius: 5px; }
            .tv-de-pk-link:hover { color: #2962ff; background: rgba(41, 98, 255, 0.08); }
            .tv-de-pk-manage { height: 26px; padding: 0 10px; border-radius: 7px; border: 1px solid var(--tv-dock-border, rgba(100, 116, 139, 0.28)); background: transparent; color: inherit; font-size: 11px; font-weight: 700; cursor: pointer; }
            .tv-de-pk-manage:hover { background: var(--tv-dock-hover-bg, rgba(41, 98, 255, 0.08)); border-color: rgba(41, 98, 255, 0.42); }
            .tv-de-pk-act:hover { background: var(--tv-dock-hover-bg, rgba(41, 98, 255, 0.08)); border-color: rgba(41, 98, 255, 0.4); }
            .tv-de-pk-act:active { transform: scale(0.96); }
            .tv-de-pk-seg {
                display: flex;
                gap: 4px;
                margin-top: 8px;
                padding: 3px;
                border-radius: 9px;
                background: var(--tv-dock-qjump-bg, rgba(100, 116, 139, 0.09));
            }
            .tv-de-pk-seg > button {
                flex: 1 1 0;
                min-height: 30px;
                border: none;
                border-radius: 7px;
                background: transparent;
                color: var(--tv-dock-muted, #64748b);
                font-size: 11px;
                font-weight: 700;
                cursor: pointer;
            }
            .tv-de-pk-seg > button.is-on {
                background: var(--tv-dock-panel-bg, #ffffff);
                color: var(--tv-dock-text, #131722);
                box-shadow: 0 1px 3px rgba(15, 23, 42, 0.14);
            }
            .tv-de-pk-actions {
                display: flex;
                flex-wrap: wrap;
                gap: 6px;
                margin-top: 8px;
                padding-top: 8px;
                border-top: 1px solid var(--tv-dock-border, rgba(100, 116, 139, 0.18));
            }
            .tv-de-pk-act {
                flex: 1 1 auto;
                min-height: 32px;
                padding: 0 10px;
                border-radius: 7px;
                border: 1px solid var(--tv-dock-border, rgba(100, 116, 139, 0.28));
                background: var(--tv-dock-qjump-bg, rgba(100, 116, 139, 0.06));
                color: inherit;
                font-size: 11px;
                font-weight: 700;
                cursor: pointer;
            }
            #tv-de-peek-card.is-sheet .tv-de-pk-act { min-height: 40px; font-size: 12px; }
        `;
        document.head.appendChild(style);
    }

    const api = { STYLE_ID, inject };
    if (root) root.TVDockEnhanceStyles = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
