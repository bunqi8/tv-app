/**
 * Remote / Multi-Host Application Loader
 * Auto-detects TV_APP_BASE from its own script URL, preserves exact script
 * execution order via async=false, and boots main.js cleanly inside any
 * same-origin chart_engine host shell.
 */
(function () {
    'use strict';
    if (window.__tvAppLoaderStarted) return;
    window.__tvAppLoaderStarted = true;

    const cur = document.currentScript;
    let base = window.TV_APP_BASE || '';
    if (!base && cur && cur.src) {
        try {
            base = new URL('./', cur.src).href;
        } catch (_) {}
    }
    if (base && !base.endsWith('/')) base += '/';
    window.TV_APP_BASE = base;

    let hasCachedIndicators = false;
    try {
        const rawInd = localStorage.getItem('tv_remote_indicators');
        hasCachedIndicators = Boolean(rawInd && rawInd.length > 20);
    } catch (_) {}

    // Wave 1: Minimal chart-boot core (~9-10 files) so main.js executes and creates TradingView.widget ASAP.
    const WAVE1_SCRIPTS = [
        { src: 'flight_recorder.js?v=20261207ui4' },
        { src: 'bar_limit_ui.js?v=20261023tvbtn5' },
        { src: 'mt5_parquet.js?v=20261205hfdisabled1' },
        { src: 'datafeed.js?v=20261207fastboot2' },
        { src: 'cache.js?v=20261207fastboot3' },
        { src: 'script_repo_manager.js?v=20261207fastboot3' },
        { src: 'custom_indicators.js?v=20261021b' },
        { src: 'fyers_api.js?v=20261207notif3' },
        { src: 'mt5_api.js?v=20261207fastboot2' },
        { src: 'main.js?v=20261207fastboot4' }
    ];

    // Wave 2: Heavy UI panels, dialogs, backtester, and secondary modules loaded after chart creation
    // so slow CDN streams (e.g. trade_ui 1MB / mt5_ui 538KB / custom_indicators_ui) never stall chart boot.
    const WAVE2_SCRIPTS = [
        { src: 'duckdb-init.js?v=20261207fastboot3', type: 'module' },
        { src: 'dataset_timing.js?v=20261207mob15' },
        { src: 'options_chain.js?v=20261207fastboot3', type: 'module' },
        { src: 'preseeded_indicators.js?v=20261021a' },
        { src: 'custom_indicators_ui.js?v=20261207mob15' },
        { src: 'strategy_engine.js?v=20261125exec1' },
        { src: 'strategy_tester_ui.js?v=20261207smart1' },
        { src: 'https://cdnjs.cloudflare.com/ajax/libs/monaco-editor/0.39.0/min/vs/loader.min.js', external: true },
        { src: 'fyers_ui.js?v=20261021zb' },
        { src: 'mt5_ui.js?v=20261207notif3' },
        { src: 'build_status.js?v=20261207fastboot3' },
        { src: 'paper_trading.js?v=20261207slip1' },
        { src: 'trade_manager.js?v=20261207stealth1' },
        { src: 'fleet_mirror.js?v=20261205dock32' },
        { src: 'trade_ui.js?v=20261207notif3' },
        { src: 'watchlist_ui.js?v=20261125exec1' }
    ];

    if (!hasCachedIndicators) {
        const preIdx = WAVE2_SCRIPTS.findIndex((s) => s.src.startsWith('preseeded_indicators.js'));
        if (preIdx >= 0) {
            const [preItem] = WAVE2_SCRIPTS.splice(preIdx, 1);
            WAVE1_SCRIPTS.splice(5, 0, preItem);
        }
    }

    const parent = document.head || document.documentElement;
    const appendScriptItem = (item, trackDone = false) => {
        const sc = document.createElement('script');
        sc.src = item.external ? item.src : (base + item.src);
        if (item.type) {
            sc.type = item.type;
        } else if (item.external) {
            sc.async = true;
        } else {
            sc.async = false;
        }
        const p = (trackDone && !item.external && item.type !== 'module')
            ? new Promise((resolve) => {
                sc.onload = () => resolve(item.src);
                sc.onerror = () => resolve(item.src);
            })
            : Promise.resolve(item.src);
        parent.appendChild(sc);
        return p;
    };

    for (let i = 0; i < WAVE1_SCRIPTS.length; i++) {
        appendScriptItem(WAVE1_SCRIPTS[i], false);
    }

    window.__tvLoadWave2 = function () {
        if (window.__tvWave2Promise) return window.__tvWave2Promise;
        const promises = [];
        for (let i = 0; i < WAVE2_SCRIPTS.length; i++) {
            promises.push(appendScriptItem(WAVE2_SCRIPTS[i], true));
        }
        window.__tvWave2Promise = Promise.all(promises).then(() => {
            window.__tvWave2Loaded = true;
            try { window.dispatchEvent(new CustomEvent('tv:wave2Ready')); } catch (_) {}
            return true;
        });
        return window.__tvWave2Promise;
    };

    // Safety fallback if main.js failed to load within 12s
    setTimeout(() => {
        if (!window.__tvWave2Promise && typeof window.__tvLoadWave2 === 'function') {
            window.__tvLoadWave2();
        }
    }, 12000);
})();
