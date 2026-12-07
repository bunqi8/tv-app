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

    const SCRIPTS = [
        { src: 'flight_recorder.js?v=20261207ui4' },
        { src: 'duckdb-init.js?v=20261207fastboot3', type: 'module' },
        { src: 'dataset_timing.js?v=20261207mob15' },
        { src: 'bar_limit_ui.js?v=20261023tvbtn5' },
        { src: 'mt5_parquet.js?v=20261205hfdisabled1' },
        { src: 'datafeed.js?v=20261207fastboot2' },
        { src: 'cache.js?v=20261207fastboot3' },
        { src: 'options_chain.js?v=20261207fastboot3', type: 'module' },
        { src: 'preseeded_indicators.js?v=20261021a' },
        { src: 'script_repo_manager.js?v=20261207fastboot3' },
        { src: 'custom_indicators.js?v=20261021b' },
        { src: 'custom_indicators_ui.js?v=20261207mob15' },
        { src: 'strategy_engine.js?v=20261125exec1' },
        { src: 'strategy_tester_ui.js?v=20261207smart1' },
        { src: 'https://cdnjs.cloudflare.com/ajax/libs/monaco-editor/0.39.0/min/vs/loader.min.js', external: true },
        { src: 'fyers_api.js?v=20261207notif3' },
        { src: 'fyers_ui.js?v=20261021zb' },
        { src: 'mt5_api.js?v=20261207fastboot2' },
        { src: 'mt5_ui.js?v=20261207notif3' },
        { src: 'build_status.js?v=20261207fastboot3' },
        { src: 'paper_trading.js?v=20261207slip1' },
        { src: 'trade_manager.js?v=20261207stealth1' },
        { src: 'fleet_mirror.js?v=20261205dock32' },
        { src: 'trade_ui.js?v=20261207notif3' },
        { src: 'watchlist_ui.js?v=20261125exec1' },
        { src: 'main.js?v=20261207fastboot3' }
    ];

    const parent = document.head || document.documentElement;
    for (let i = 0; i < SCRIPTS.length; i++) {
        const item = SCRIPTS[i];
        const sc = document.createElement('script');
        sc.src = item.external ? item.src : (base + item.src);
        if (item.type) {
            sc.type = item.type;
        } else if (item.external) {
            sc.async = true;
        } else {
            sc.async = false;
        }
        parent.appendChild(sc);
    }
})();
