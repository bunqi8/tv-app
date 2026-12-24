/* Responsive Desktop & Gesture-Safe Mobile Styles for Bottom Dock Tabs (`TVDockEnhance`).
 * Zero <head> budget cost (lazy-loaded post-chart-ready by `features/bottom_dock.js`). */
(function (root) {
    'use strict';

    const STYLE_ID = 'tv-dock-enhance-styles';

    function inject() {
        if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
        const style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = `
            /* Desktop: group all tabs cleanly on the left with unified 3-slot pill anatomy */
            @media (min-width: 721px) {
                .tv-dock-tab-group[data-dock-group="paper"],
                .tv-dock-tab-group[data-dock-group="strategy"] {
                    margin-left: 0 !important;
                    order: 1 !important;
                }
                .tv-dock-tab-group[data-dock-group="paper"] { order: 30 !important; }
                .tv-dock-tab-group[data-dock-group="strategy"] { order: 40 !important; }
                .tv-dock-tab-group.is-before-paper::after { display: block !important; }
                #tv-dock-strip { height: 36px; min-height: 36px; max-height: 36px; flex: 0 0 36px; }
                .tv-dock-tab-btn {
                    gap: 6px;
                    padding: 0 8px 0 9px;
                    height: 28px;
                    border-radius: 7px;
                    font-variant-numeric: tabular-nums;
                    transition: background 0.14s ease, border-color 0.14s ease, box-shadow 0.14s ease;
                }
                .tv-dock-tab-btn.is-chart-broker:not(.is-selected-open):not(.is-selected-closed) {
                    box-shadow: inset 0 -2px 0 var(--tv-de-ctx-accent, rgba(41, 98, 255, 0.55));
                }
            }

            /* Consistent status dot next to broker icon */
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

            /* Always-visible subtle violet distinction for Paper SIM */
            .tv-dock-tab-btn[data-dock-tab="paper"]:not(.is-selected-open):not(.is-selected-closed) {
                background: rgba(124, 58, 237, 0.06);
                border: 1px solid rgba(124, 58, 237, 0.22);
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
            .tv-dock-tab-badge.has-other-active {
                box-shadow: none !important;
            }
            .tv-dock-tab-badge.has-other-active::after {
                display: none !important;
            }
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

            /* Hide redundant green WS sub-pill (status dot handles healthy WS cleanly) */
            .tv-dock-tab-btn.tv-de-has-dot .tv-dock-tab-sub.tv-de-hide-ws { display: none !important; }

            /* Subtle Quick-Peek chevron button inside each broker tab group */
            .tv-de-peek-btn {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                width: 18px;
                height: 22px;
                padding: 0;
                margin-left: -2px;
                border: none;
                border-radius: 5px;
                background: transparent;
                color: var(--tv-dock-muted, #64748b);
                cursor: pointer;
                flex-shrink: 0;
                opacity: 0.72;
                transition: background 0.12s ease, opacity 0.12s ease, color 0.12s ease;
            }
            .tv-de-peek-btn:hover {
                opacity: 1;
                background: var(--tv-dock-hover-bg, rgba(100, 116, 139, 0.12));
                color: var(--tv-dock-text, #131722);
            }

            /* Right-side desktop context actions + separate USD/INR exposure summary */
            #tv-de-context-bar {
                display: none;
                align-items: center;
                gap: 5px;
                margin-right: 6px;
                flex-shrink: 0;
            }
            @media (min-width: 960px) {
                #tv-de-context-bar { display: inline-flex; }
            }
            .tv-de-ctx-btn {
                display: inline-flex;
                align-items: center;
                gap: 4px;
                height: 24px;
                padding: 0 8px;
                border-radius: 6px;
                border: 1px solid var(--tv-dock-border, rgba(100, 116, 139, 0.25));
                background: transparent;
                color: var(--tv-dock-text, #131722);
                font-size: 11px;
                font-weight: 600;
                cursor: pointer;
                white-space: nowrap;
                font-variant-numeric: tabular-nums;
                transition: background 0.12s ease, border-color 0.12s ease;
            }
            .tv-de-ctx-btn:hover {
                background: var(--tv-dock-hover-bg, rgba(41, 98, 255, 0.08));
                border-color: rgba(41, 98, 255, 0.45);
            }
            .tv-de-exp-pill {
                display: inline-flex;
                align-items: center;
                gap: 6px;
                height: 24px;
                padding: 0 8px;
                border-radius: 999px;
                background: var(--tv-dock-qjump-bg, rgba(100, 116, 139, 0.08));
                font-size: 10.5px;
                font-weight: 700;
                font-variant-numeric: tabular-nums;
                white-space: nowrap;
            }
            .tv-de-pos { color: #089981; }
            .tv-de-neg { color: #f23645; }

            /* Mobile & Gesture-Safe Touch Layout */
            #tv-de-swipe-handle { display: none; }
            @media (max-width: 720px), (pointer: coarse) {
                #tv-bottom-dock {
                    background: var(--tv-dock-strip-bg, var(--tv-dock-panel-bg, #f1f4f9));
                    padding-bottom: max(12px, calc(env(safe-area-inset-bottom, 0px) + 8px));
                    box-sizing: border-box;
                    overscroll-behavior: contain;
                }
                #tv-bottom-dock.dock-open {
                    background: var(--tv-dock-panel-bg, #ffffff);
                }
                #tv-bottom-dock.dock-fullscreen {
                    padding-bottom: env(safe-area-inset-bottom, 0px);
                }
                #tv-bottom-dock:not(.dock-open) #tv-de-swipe-handle {
                    display: block;
                    position: absolute;
                    top: 3px;
                    left: 50%;
                    transform: translateX(-50%);
                    width: 34px;
                    height: 3.5px;
                    border-radius: 999px;
                    background: rgba(100, 116, 139, 0.42);
                    pointer-events: none;
                    z-index: 30;
                }
                #tv-bottom-dock:not(.dock-open) #tv-dock-status-slot {
                    display: none !important;
                }
                #tv-dock-strip {
                    flex: 0 0 auto !important;
                    height: auto !important;
                    min-height: 52px !important;
                    max-height: none !important;
                    padding: 8px 6px 2px 6px !important;
                    gap: 4px !important;
                    touch-action: pan-y;
                }
                #tv-dock-tabs {
                    display: flex !important;
                    align-items: stretch !important;
                    gap: 5px !important;
                    overflow-x: hidden !important;
                    padding-right: 0 !important;
                    touch-action: pan-y;
                }
                .tv-dock-tab-group {
                    flex: 1 1 0 !important;
                    min-width: 0 !important;
                    margin-right: 0 !important;
                    position: relative;
                }
                .tv-dock-tab-group.has-next-visible-tab::after { display: none !important; }
                .tv-dock-tab-btn {
                    width: 100% !important;
                    min-width: 0 !important;
                    height: 48px !important;
                    padding: 5px 5px 4px 5px !important;
                    border-radius: 10px !important;
                    display: flex !important;
                    flex-flow: row wrap !important;
                    align-items: center !important;
                    align-content: center !important;
                    justify-content: center !important;
                    column-gap: 4px !important;
                    row-gap: 3px !important;
                    line-height: 1.1 !important;
                    position: relative !important;
                    touch-action: manipulation;
                    overflow: hidden !important;
                    border: 1px solid var(--tv-dock-border, rgba(100, 116, 139, 0.22)) !important;
                }
                .tv-dock-tab-btn.is-selected-closed,
                .tv-dock-tab-btn.is-selected-open {
                    height: 48px !important;
                    box-shadow: inset 0 -2px 0 var(--tv-dock-tab-accent, var(--tv-dock-accent, #2962ff)) !important;
                }
                .tv-dock-tab-btn .tv-de-dot {
                    position: absolute !important;
                    top: 5px !important;
                    left: 6px !important;
                    margin: 0 !important;
                    box-shadow: none !important;
                }
                .tv-dock-tab-btn > span:not(.tv-dock-tab-live):not(.tv-dock-tab-badge):not(.tv-dock-tab-sub):not(.tv-de-dot):not(.tv-de-sim-tag):not(.tv-de-mob-live) {
                    flex: 0 1 auto;
                    max-width: calc(100% - 36px);
                    overflow: hidden;
                    text-overflow: ellipsis;
                    white-space: nowrap;
                    font-size: 11px;
                    font-weight: 700;
                }
                .tv-dock-tab-btn > span:has(> svg),
                .tv-dock-tab-btn > span:has(> img) {
                    flex: 0 0 auto !important;
                    max-width: 16px !important;
                }
                .tv-dock-tab-btn .tv-dock-tab-live {
                    display: none !important;
                }
                .tv-dock-tab-btn .tv-de-mob-live {
                    flex: 0 0 100% !important;
                    display: inline-flex !important;
                    justify-content: center !important;
                    font-size: 10px !important;
                    font-weight: 700 !important;
                    font-variant-numeric: tabular-nums !important;
                    white-space: nowrap;
                    overflow: hidden;
                    text-overflow: ellipsis;
                    max-width: 100% !important;
                }
                .tv-dock-tab-btn .tv-dock-live-main,
                .tv-dock-tab-btn .tv-dock-live-delta {
                    min-width: 0 !important;
                }
                .tv-dock-tab-badge {
                    position: absolute !important;
                    top: 4px !important;
                    right: 5px !important;
                    font-size: 9px !important;
                    min-width: 14px !important;
                    padding: 1px 4px !important;
                    line-height: 1.15 !important;
                }
                .tv-de-other-chip,
                .tv-de-peek-btn,
                .tv-de-sim-tag,
                .tv-dock-tab-sub { display: none !important; }
                .tv-dock-tab-btn[data-dock-tab="paper"] {
                    background: rgba(124, 58, 237, 0.08) !important;
                    border-color: rgba(124, 58, 237, 0.34) !important;
                }
                #tv-dock-right {
                    padding-left: 2px !important;
                    border-left: none !important;
                    gap: 2px !important;
                    align-items: center;
                }
                .tv-dock-win-btn { width: 28px !important; height: 42px !important; border-radius: 8px !important; }
                #tv-de-context-bar { display: none !important; }
            }

            /* Hide mobile-only compact balance line on desktop */
            .tv-de-mob-live { display: none; }

            /* Quick-Peek Floating Popover (Desktop) & Bottom Sheet (Mobile) */
            #tv-de-peek-backdrop {
                position: fixed;
                inset: 0;
                z-index: 100080;
                background: rgba(15, 23, 42, 0.28);
            }
            #tv-de-peek-card {
                position: fixed;
                z-index: 100085;
                min-width: 280px;
                max-width: min(360px, calc(100vw - 16px));
                border-radius: 12px;
                padding: 10px;
                box-shadow: 0 12px 32px rgba(15, 23, 42, 0.24);
                border: 1px solid var(--tv-dock-border, rgba(100, 116, 139, 0.26));
                background: var(--tv-dock-panel-bg, #ffffff);
                color: var(--tv-dock-text, #131722);
                font-family: -apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, sans-serif;
                box-sizing: border-box;
            }
            #tv-de-peek-card.is-sheet {
                left: 8px !important;
                right: 8px !important;
                max-width: none !important;
                bottom: max(12px, calc(env(safe-area-inset-bottom, 0px) + 10px)) !important;
                border-radius: 16px;
                padding: 12px;
            }
            .tv-de-pk-hdr {
                display: flex;
                align-items: center;
                justify-content: space-between;
                margin-bottom: 8px;
                font-size: 12px;
                font-weight: 700;
            }
            .tv-de-pk-rows {
                display: flex;
                flex-direction: column;
                gap: 5px;
                max-height: min(46vh, 300px);
                overflow-y: auto;
            }
            .tv-de-pk-row {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 8px;
                width: 100%;
                min-height: 40px;
                padding: 6px 8px;
                border-radius: 8px;
                border: 1px solid var(--tv-dock-border, rgba(100, 116, 139, 0.2));
                background: transparent;
                color: inherit;
                cursor: pointer;
                text-align: left;
                font-variant-numeric: tabular-nums;
            }
            #tv-de-peek-card.is-sheet .tv-de-pk-row { min-height: 48px; }
            .tv-de-pk-row.is-active {
                border-color: rgba(41, 98, 255, 0.55);
                background: rgba(41, 98, 255, 0.08);
            }
            .tv-de-pk-row:hover { background: var(--tv-dock-hover-bg, rgba(100, 116, 139, 0.08)); }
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
