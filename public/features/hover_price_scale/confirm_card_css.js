/**
 * Confirm card & cluster picker CSS stylesheet injector extracted from hover_price_scale.js.
 */
(function (globalScope) {
    'use strict';

    function ensureConfirmCardCss() {
        try {
            const prevCardCss = document.getElementById('tv-confirm-card-css');
            const cardCssVer = 'v11';
            if ((!prevCardCss || prevCardCss.dataset.v !== cardCssVer) && document.head) {
                const cardCss = prevCardCss || document.createElement('style');
                cardCss.id = 'tv-confirm-card-css';
                cardCss.dataset.v = cardCssVer;
                cardCss.textContent = `
                    #tv-target-confirm-bar button,
                    #tv-target-confirm-actions button {
                        transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease, opacity 0.12s ease, transform 0.08s ease;
                        cursor: pointer;
                        user-select: none;
                        -webkit-user-select: none;
                        touch-action: manipulation;
                    }
                    #tv-target-confirm-bar button:active,
                    #tv-target-confirm-actions button:active {
                        transform: scale(0.95);
                    }
                    #tv-target-confirm-bar input,
                    #tv-target-confirm-bar select {
                        transition: border-color 0.14s ease, background 0.14s ease, color 0.14s ease;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card {
                        overflow: hidden !important;
                        align-items: center !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card .tv-slot-hide-tag,
                    #tv-line-hover-projection.tv-hover-proj-in-card .tv-slot-hide-tag {
                        display: none !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card input,
                    #tv-target-confirm-bar.tv-confirm-in-card select {
                        height: var(--tv-slot-ctl-h, 15px) !important;
                        min-height: 0 !important;
                        border: none !important;
                        border-bottom: 1.5px solid rgba(128,134,148,0.34) !important;
                        border-radius: 3px 3px 0 0 !important;
                        background: rgba(128,134,148,0.08) !important;
                        font-size: var(--tv-slot-fs, 10px) !important;
                        line-height: 1 !important;
                        padding: 0 calc(4px * var(--tv-slot-scale, 1)) !important;
                        outline: none !important;
                        box-shadow: none !important;
                        box-sizing: border-box !important;
                        margin: 0 !important;
                        vertical-align: middle !important;
                        flex-shrink: 0 !important;
                        min-width: calc(36px * var(--tv-slot-scale, 1)) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-target-price-input {
                        width: calc(56px * var(--tv-slot-scale, 1)) !important;
                        min-width: calc(44px * var(--tv-slot-scale, 1)) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-dyn-hardsl-input {
                        width: calc(48px * var(--tv-slot-scale, 1)) !important;
                        min-width: calc(38px * var(--tv-slot-scale, 1)) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-dyn-tf-select,
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-dyn-exit-select {
                        width: auto !important;
                        max-width: calc(52px * var(--tv-slot-scale, 1)) !important;
                        min-width: 0 !important;
                        padding: 0 calc(2px * var(--tv-slot-scale, 1)) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card[data-theme="dark"] input,
                    #tv-target-confirm-bar.tv-confirm-in-card[data-theme="dark"] select {
                        background: rgba(255,255,255,0.06) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card input:focus,
                    #tv-target-confirm-bar.tv-confirm-in-card select:focus {
                        border-bottom-color: currentColor !important;
                        background: rgba(128,134,148,0.14) !important;
                        outline: none !important;
                        box-shadow: none !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-prot-inline-tp,
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-pend-inline-tp {
                        border-bottom-color: rgba(8,153,129,0.52) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-prot-inline-tp:focus,
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-pend-inline-tp:focus {
                        border-bottom-color: #089981 !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-prot-inline-sl,
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-pend-inline-sl,
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-dyn-hardsl-input {
                        border-bottom-color: rgba(242,54,69,0.52) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-prot-inline-sl:focus,
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-pend-inline-sl:focus,
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-dyn-hardsl-input:focus {
                        border-bottom-color: #f23645 !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-pend-inline-price {
                        border-bottom-color: rgba(41,98,255,0.52) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-pend-inline-price:focus {
                        border-bottom-color: #2962ff !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card input::placeholder {
                        font-weight: 500 !important;
                        opacity: 0.48 !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card input::-webkit-outer-spin-button,
                    #tv-target-confirm-bar.tv-confirm-in-card input::-webkit-inner-spin-button {
                        -webkit-appearance: none !important;
                        margin: 0 !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card select {
                        border-radius: 3px !important;
                        border-bottom: none !important;
                        padding: 0 calc(3px * var(--tv-slot-scale, 1)) !important;
                        max-width: calc(74px * var(--tv-slot-scale, 1)) !important;
                        cursor: pointer !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-dyn-tf-select {
                        min-width: calc(46px * var(--tv-slot-scale, 1)) !important;
                        max-width: calc(56px * var(--tv-slot-scale, 1)) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-dyn-exit-select {
                        min-width: calc(54px * var(--tv-slot-scale, 1)) !important;
                        max-width: calc(70px * var(--tv-slot-scale, 1)) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-dyn-hardsl-input {
                        width: calc(56px * var(--tv-slot-scale, 1)) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card button {
                        height: var(--tv-slot-ctl-h, 15px) !important;
                        min-height: 0 !important;
                        border: none !important;
                        border-radius: 3px !important;
                        font-size: var(--tv-slot-fs, 10px) !important;
                        line-height: 1 !important;
                        padding: 0 calc(5px * var(--tv-slot-scale, 1)) !important;
                        box-sizing: border-box !important;
                        flex-shrink: 0 !important;
                    }
                    #tv-target-confirm-bar .tv-seg-group {
                        display: inline-flex !important;
                        align-items: center !important;
                        height: 18px !important;
                        border-radius: 4px !important;
                        overflow: hidden !important;
                        background: rgba(128,134,148,0.06) !important;
                        box-shadow: inset 0 0 0 1px rgba(128,134,148,0.16) !important;
                        flex-shrink: 0 !important;
                    }
                    #tv-target-confirm-bar[data-theme="dark"] .tv-seg-group {
                        background: rgba(255,255,255,0.04) !important;
                        box-shadow: inset 0 0 0 1px rgba(255,255,255,0.12) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card .tv-seg-group {
                        height: var(--tv-slot-ctl-h, 15px) !important;
                    }
                    #tv-target-confirm-bar .tv-seg-group > :not(:first-child) {
                        border-left: 1px solid rgba(128,134,148,0.18) !important;
                    }
                    #tv-target-confirm-bar .tv-seg-group button {
                        height: 100% !important;
                        border: none !important;
                        border-radius: 0 !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card .tv-seg-group input {
                        height: 100% !important;
                        border-radius: 0 !important;
                        background: transparent !important;
                        border-bottom-width: 1.5px !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card .tv-seg-group button {
                        padding: 0 calc(4px * var(--tv-slot-scale, 1)) !important;
                    }
                    #tv-target-confirm-bar .tv-seg-stealth {
                        background: transparent !important;
                        padding: 0 8px !important;
                        min-width: 26px !important;
                        gap: 4px !important;
                        opacity: 0.78;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card .tv-seg-stealth {
                        padding: 0 calc(6px * var(--tv-slot-scale, 1)) !important;
                    }
                    #tv-target-confirm-bar .tv-seg-stealth:hover {
                        background: rgba(128,134,148,0.12) !important;
                        opacity: 0.96;
                    }
                    #tv-target-confirm-bar .tv-seg-stealth.is-on {
                        background: rgba(13,148,136,0.18) !important;
                        color: #0d9488 !important;
                        box-shadow: inset 0 -1.5px 0 #0d9488 !important;
                        opacity: 1 !important;
                    }
                    #tv-target-confirm-bar .tv-seg-mode {
                        background: transparent !important;
                        padding: 0 8px !important;
                        font-weight: 700 !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card .tv-seg-mode {
                        padding: 0 calc(5px * var(--tv-slot-scale, 1)) !important;
                    }
                    #tv-target-confirm-bar .tv-seg-leg button {
                        padding: 0 9px !important;
                        min-width: 38px !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card .tv-seg-leg button {
                        padding: 0 calc(8px * var(--tv-slot-scale, 1)) !important;
                        min-width: calc(36px * var(--tv-slot-scale, 1)) !important;
                    }
                    #tv-target-confirm-bar .tv-seg-mode:hover {
                        background: rgba(128,134,148,0.12) !important;
                    }
                    #tv-target-confirm-bar .tv-seg-mode.is-on {
                        background: rgba(139,92,246,0.20) !important;
                        color: #8b5cf6 !important;
                        box-shadow: inset 0 -1.5px 0 #8b5cf6 !important;
                    }
                    #tv-target-confirm-bar .tv-seg-dyn-cfg {
                        gap: 0 !important;
                    }
                    #tv-target-confirm-bar .tv-seg-dyn-cfg > select,
                    #tv-target-confirm-bar .tv-seg-dyn-cfg > button {
                        border: none !important;
                        border-radius: 0 !important;
                        background: transparent !important;
                        box-shadow: none !important;
                        height: 100% !important;
                    }
                    #tv-target-confirm-bar .tv-seg-dyn-cfg > :not(:first-child) {
                        border-left: 1px solid rgba(128,134,148,0.18) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-pend-inline-qty-group > span:last-child {
                        height: var(--tv-slot-ctl-h, 15px) !important;
                        border: none !important;
                        box-shadow: inset 0 0 0 1px rgba(41,98,255,0.22) !important;
                        border-radius: 4px !important;
                        background: rgba(41,98,255,0.06) !important;
                        box-sizing: border-box !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-pend-inline-qty-group button {
                        height: 100% !important;
                        width: calc(15px * var(--tv-slot-scale, 1)) !important;
                        border-radius: 0 !important;
                        padding: 0 !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-pend-inline-lots,
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-pool-qty {
                        height: 100% !important;
                        width: calc(34px * var(--tv-slot-scale, 1)) !important;
                        min-width: calc(24px * var(--tv-slot-scale, 1)) !important;
                        border: none !important;
                        box-shadow: none !important;
                        background: transparent !important;
                        padding: 0 2px !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-pool-qty-group {
                        height: var(--tv-slot-ctl-h, 15px) !important;
                        border: none !important;
                        box-sizing: border-box !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-pool-qty-group button {
                        height: 100% !important;
                        width: calc(14px * var(--tv-slot-scale, 1)) !important;
                        border-radius: 0 !important;
                        padding: 0 !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-pa-qty-group {
                        height: var(--tv-slot-ctl-h, 15px) !important;
                        border: none !important;
                        box-shadow: inset 0 0 0 1px rgba(124,58,237,0.34) !important;
                        border-radius: 4px !important;
                        background: rgba(124,58,237,0.08) !important;
                        box-sizing: border-box !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-pa-qty-group button {
                        height: 100% !important;
                        width: calc(15px * var(--tv-slot-scale, 1)) !important;
                        border-radius: 0 !important;
                        padding: 0 !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card #tv-pa-qty {
                        height: 100% !important;
                        width: calc(34px * var(--tv-slot-scale, 1)) !important;
                        min-width: calc(28px * var(--tv-slot-scale, 1)) !important;
                        border: none !important;
                        box-shadow: none !important;
                        background: transparent !important;
                        padding: 0 2px !important;
                        text-align: center !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-compact #tv-pa-qty-group {
                        height: 36px !important;
                        border-radius: 8px !important;
                        box-shadow: inset 0 0 0 1px rgba(124,58,237,0.38) !important;
                        background: rgba(124,58,237,0.08) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-compact #tv-pa-qty-group button {
                        height: 100% !important;
                        min-width: 32px !important;
                        font-size: 15px !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-compact #tv-pa-qty {
                        height: 100% !important;
                        width: 48px !important;
                        font-size: 14px !important;
                        border: none !important;
                        background: transparent !important;
                        text-align: center !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-compact #tv-pa-all,
                    #tv-target-confirm-bar.tv-confirm-compact #tv-pa-go,
                    #tv-target-confirm-bar.tv-confirm-compact #tv-pa-cancel {
                        min-height: 36px !important;
                        padding: 0 11px !important;
                        border-radius: 8px !important;
                        font-size: 12.5px !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card.tv-slot-squeezed input {
                        max-width: calc(54px * var(--tv-slot-scale, 1)) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card.tv-slot-squeezed #tv-dyn-hardsl-input {
                        width: calc(49px * var(--tv-slot-scale, 1)) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card.tv-slot-squeezed select {
                        max-width: calc(56px * var(--tv-slot-scale, 1)) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card.tv-slot-squeezed #tv-dyn-tf-select {
                        min-width: calc(40px * var(--tv-slot-scale, 1)) !important;
                        max-width: calc(42px * var(--tv-slot-scale, 1)) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card.tv-slot-squeezed #tv-dyn-exit-select {
                        min-width: calc(46px * var(--tv-slot-scale, 1)) !important;
                        max-width: calc(50px * var(--tv-slot-scale, 1)) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card.tv-slot-squeezed #tv-dyn-wick-toggle {
                        padding: 0 calc(4px * var(--tv-slot-scale, 1)) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card.tv-slot-squeezed #tv-dyn-stealth-toggle {
                        min-width: calc(20px * var(--tv-slot-scale, 1)) !important;
                        padding: 0 calc(4px * var(--tv-slot-scale, 1)) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card.tv-slot-squeezed .tv-seg-sl > span:first-child {
                        padding: 0 2px !important;
                        font-size: calc(8.5px * var(--tv-slot-scale, 1)) !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card.tv-slot-squeezed .tv-slot-hide-prev {
                        display: none !important;
                    }
                    #tv-target-confirm-bar.tv-confirm-in-card.tv-slot-squeezed .tv-seg-leg button {
                        min-width: 0 !important;
                        padding: 0 calc(5px * var(--tv-slot-scale, 1)) !important;
                    }
                    #tv-target-confirm-actions.tv-confirm-in-card {
                        overflow: hidden !important;
                        align-items: stretch !important;
                    }
                    #tv-target-confirm-actions.tv-confirm-in-card button {
                        height: 100% !important;
                        max-height: 100% !important;
                        min-height: 0 !important;
                        border-radius: 0 !important;
                        padding: 0 calc(6px * var(--tv-slot-scale, 1)) !important;
                        font-size: var(--tv-slot-fs, 10px) !important;
                        box-sizing: border-box !important;
                        border: none !important;
                    }
                    #tv-target-confirm-actions[data-flex-dir="row"] > button:not(:first-child) {
                        border-left: 1px solid rgba(128,134,148,0.22) !important;
                    }
                    #tv-target-confirm-actions[data-flex-dir="row-reverse"] > button:not(:last-child) {
                        border-left: 1px solid rgba(128,134,148,0.22) !important;
                    }
                    #tv-target-confirm-bar button:hover {
                        filter: brightness(0.94);
                    }
                    #tv-target-confirm-actions #tv-target-confirm-edit:hover,
                    #tv-target-confirm-actions #tv-target-confirm-cancel:hover {
                        background: rgba(128,134,148,0.18) !important;
                    }
                    #tv-target-confirm-actions #tv-target-confirm-cancel[data-safe-default="1"] {
                        background: rgba(128,134,148,0.12) !important;
                        box-shadow: inset 0 -2px 0 rgba(128,134,148,0.45);
                    }
                    #tv-target-confirm-actions #tv-target-confirm-cancel[data-safe-default="1"]:hover {
                        background: rgba(128,134,148,0.24) !important;
                    }
                    #tv-target-confirm-actions #tv-target-confirm-apply:hover {
                        background: var(--tv-apply-hover-bg, #2962ff) !important;
                        color: #ffffff !important;
                    }
                    #tv-target-confirm-actions.tv-confirm-card-ui #tv-target-confirm-apply:hover {
                        background: #f23645 !important;
                        color: #ffffff !important;
                    }
                    #tv-target-confirm-actions #tv-target-confirm-close-last-close[data-card-tone="sky"]:hover {
                        background: #0284c7 !important;
                        color: #ffffff !important;
                    }
                    #tv-target-confirm-actions #tv-target-confirm-close-last-close[data-card-tone="amber"]:hover {
                        background: #d97706 !important;
                        color: #ffffff !important;
                    }
                    #tv-target-confirm-actions #tv-remove-both-sl-btn:hover {
                        background: #f23645 !important;
                        color: #ffffff !important;
                    }
                    #tv-cluster-picker button {
                        transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease, opacity 0.12s ease, transform 0.08s ease;
                        user-select: none;
                        -webkit-user-select: none;
                        touch-action: manipulation;
                    }
                    #tv-cluster-picker button:active {
                        transform: scale(0.95);
                    }
                    #tv-cluster-picker .tv-cp-row {
                        transition: background 0.12s ease;
                    }
                    #tv-cluster-picker .tv-cp-row:hover {
                        background: rgba(128,134,148,0.12) !important;
                    }
                    #tv-cluster-picker .tv-cp-row-yes,
                    #tv-cluster-picker #tv-cp-confirm-go {
                        background: rgba(242,54,69,0.08) !important;
                        color: #f23645 !important;
                    }
                    #tv-cluster-picker .tv-cp-x:hover,
                    #tv-cluster-picker .tv-cp-row-yes:hover,
                    #tv-cluster-picker #tv-cp-closeall:hover:not(:disabled),
                    #tv-cluster-picker #tv-cp-confirm-go:hover:not(:disabled) {
                        background: #f23645 !important;
                        color: #ffffff !important;
                        border-color: #f23645 !important;
                    }
                    #tv-cluster-picker .tv-cp-row-no[data-safe-default="1"],
                    #tv-cluster-picker #tv-cp-confirm-cancel[data-safe-default="1"] {
                        background: rgba(128,134,148,0.12) !important;
                    }
                    #tv-cluster-picker .tv-cp-row-no:hover,
                    #tv-cluster-picker #tv-cp-confirm-cancel:hover,
                    #tv-cluster-picker #tv-cp-dismiss:hover,
                    #tv-cluster-picker #tv-cp-sort:hover {
                        background: rgba(128,134,148,0.22) !important;
                    }
                    #tv-cluster-picker .tv-cp-tab:hover,
                    #tv-cluster-picker .tv-cp-pnl-tab:hover {
                        filter: brightness(0.92);
                    }
                    #tv-cluster-picker #tv-cp-fanout:hover {
                        background: rgba(41,98,255,0.14) !important;
                    }
                    #tv-crosshair-quick-rail button,
                    #tv-mobile-order-hud button {
                        transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease, box-shadow 0.14s ease, opacity 0.12s ease, transform 0.08s ease;
                        user-select: none;
                        -webkit-user-select: none;
                        touch-action: manipulation;
                    }
                    #tv-crosshair-quick-rail button:active,
                    #tv-mobile-order-hud button:active {
                        transform: scale(0.95) !important;
                        filter: brightness(0.93);
                    }
                    #tv-crosshair-quick-rail .tv-cqr-btn,
                    #tv-mobile-order-hud .tv-mob-tap-act {
                        border: 1px solid var(--tv-cqr-brd);
                        background: var(--tv-cqr-bg);
                        color: var(--tv-cqr-fg);
                    }
                    #tv-crosshair-quick-rail .tv-cqr-btn:hover,
                    #tv-mobile-order-hud .tv-mob-tap-act:hover {
                        background: var(--tv-cqr-fg) !important;
                        border-color: var(--tv-cqr-fg) !important;
                        color: #ffffff !important;
                        box-shadow: 0 1px 4px rgba(15,23,42,0.22);
                    }
                    #tv-crosshair-quick-rail .tv-cqr-x:hover,
                    #tv-mobile-order-hud #tv-mob-tap-x:hover {
                        background: rgba(128,134,148,0.22) !important;
                    }
                    #tv-mobile-order-hud::-webkit-scrollbar {
                        display: none;
                    }
                `;
                if (!prevCardCss) document.head.appendChild(cardCss);
            }
        } catch (_) {}
    }

    globalScope.TVHoverConfirmCardCss = { ensure: ensureConfirmCardCss };
})(typeof window !== 'undefined' ? window : globalThis);
