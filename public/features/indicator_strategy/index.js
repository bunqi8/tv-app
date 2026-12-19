/**
 * Public Orchestrator (`window.TVIndicatorStrategy`)
 * --------------------------------------------------
 * Loads submodules under `public/features/indicator_strategy/` and connects
 * Paper Accounts, BarReplay, and custom indicator `signals(ctx)` hooks.
 */
(function (root) {
    'use strict';

    const BASE = 'features/indicator_strategy/';
    const VER = '20261220isZL';
    let _readyPromise = null;

    async function loadSubmodules() {
        if (_readyPromise) return _readyPromise;
        _readyPromise = (async () => {
            if (typeof root.TVLazyLoadFeature !== 'function') return;
            await Promise.all([
                root.TVLazyLoadFeature(`${BASE}chain_math.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}tester_math.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}headless_pine.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}temp_paper.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}parity_audit.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}chain_compare.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}tv_chunk_recorder.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}tester_patches.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}dock_popout.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}strategy_settings.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}live_session.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}cache_autosync.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}paper_strategy_tabs.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}bridge_ui.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}launcher.js?v=${VER}`, { immediate: true }),
            ]);
            await Promise.all([
                root.TVLazyLoadFeature(`${BASE}store.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}runner.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}ui_panel.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}tester_bridge.js?v=${VER}`, { immediate: true }),
            ]);
            await root.TVIndicatorStrategyStore?.hydrate?.();
            await root.TVLiveSession?.hydrateSessions?.();
            root.TVIndicatorStrategyRunner?.bindReplayListener?.();
            root.TVStrategyTesterBridge?.init?.();
            root.TVStrategyLauncher?.init?.();
            root.TVDockPopout?.init?.();
            root.TVPaperStrategyTabs?.init?.();
            root.TVBottomDock?.syncStrategyTab?.({ visible: false });
            root.TVLiveSession?.restoreSessionsIntoRuntime?.();
            root.TVBacktestAutoSync?.init?.();
        })().catch((err) => {
            console.warn('[IndicatorStrategy] init warning:', err);
        });
        return _readyPromise;
    }

    const api = {
        ensureLoaded: loadSubmodules,
        openModal: async (accountId, opts) => {
            await loadSubmodules();
            return root.TVIndicatorStrategyUI?.openModal?.(accountId, opts);
        },
        emitSignal: (indicatorName, bar, intent, opts) => {
            return root.TVIndicatorStrategyRunner?.emitSignal?.(indicatorName, bar, intent, opts) || 0;
        },
        dispatchStudySignals: (instance, indName, PineJS, ctx, getInput, mainOut) => {
            return root.TVIndicatorStrategyRunner?.dispatchStudySignals?.(instance, indName, PineJS, ctx, getInput, mainOut) || 0;
        },
        attachAccountModalButton: (overlay, acc) => {
            return root.TVIndicatorStrategyUI?.attachAccountModalButton?.(overlay, acc);
        },
        getConfigSync: (accountId) => {
            return root.TVIndicatorStrategyStore?.getConfigSync?.(accountId) || null;
        },
        groupHistoryByChain: (historyRows, openPositions) => {
            return root.TVIndicatorStrategyMath?.groupHistoryByChain?.(historyRows, openPositions) || [];
        },
        runInstantBacktest: async (accountId, cfg, opts) => {
            await loadSubmodules();
            return root.TVIndicatorStrategyRunner?.runInstantBacktest?.(accountId, cfg, opts);
        },
        syncActiveAccountPlot: async (accountId) => {
            await loadSubmodules();
            const cfg = await root.TVIndicatorStrategyStore?.getConfig?.(accountId);
            if (cfg && cfg.enabled && cfg.autoPlot) {
                return root.TVIndicatorStrategyRunner?.plotIndicatorOnChart?.(accountId, cfg);
            }
            return null;
        },
    };

    if (root) root.TVIndicatorStrategy = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;

    if (typeof root.TVOnChartReady === 'function') {
        root.TVOnChartReady(() => { setTimeout(() => { loadSubmodules(); }, 0); });
    }
})(typeof window !== 'undefined' ? window : globalThis);
