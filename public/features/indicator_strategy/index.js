/**
 * Public Orchestrator (`window.TVIndicatorStrategy`)
 * --------------------------------------------------
 * Loads submodules under `public/features/indicator_strategy/` and connects
 * Paper Accounts, BarReplay, and custom indicator `signals(ctx)` hooks.
 */
(function (root) {
    'use strict';

    const BASE = 'features/indicator_strategy/';
    const VER = '20261225isCM';
    let _readyPromise = null;
    const _earlySignals = [];
    const MAX_EARLY_SIGNALS = 5000;

    function queueEarlySignals(instance, indName, PineJS, ctx, getInput, mainOut) {
        if (!instance || typeof instance.signals !== 'function' || !PineJS?.Std) return 0;
        try {
            const bar = {
                time: PineJS.Std.time(ctx), open: PineJS.Std.open(ctx), high: PineJS.Std.high(ctx),
                low: PineJS.Std.low(ctx), close: PineJS.Std.close(ctx), volume: PineJS.Std.volume(ctx),
            };
            const isClosed = ctx?.symbol && typeof ctx.symbol.isLastBar === 'boolean' ? !ctx.symbol.isLastBar : false;
            const barState = { closed: isClosed, isLastBar: !isClosed, isForming: !isClosed, isConfirmedClose: isClosed, barTime: bar.time };
            const sigs = instance.signals(bar, ctx, getInput, mainOut, barState);
            const arr = Array.isArray(sigs) ? sigs : (sigs ? [sigs] : []);
            let n = 0;
            for (const s of arr) {
                if (!s || !s.action) continue;
                if (_earlySignals.length >= MAX_EARLY_SIGNALS) _earlySignals.shift();
                _earlySignals.push({ indName, bar, intent: { ...s }, closed: isClosed });
                n++;
            }
            return n;
        } catch (_) { return 0; }
    }

    function flushEarlySignals() {
        const runner = root.TVIndicatorStrategyRunner;
        if (!runner?.emitSignal || !_earlySignals.length) return 0;
        const batch = _earlySignals.splice(0, _earlySignals.length);
        let n = 0;
        for (const item of batch) { try { n += runner.emitSignal(item.indName, item.bar, item.intent, { closed: item.closed }); } catch (_) {} }
        return n;
    }

    function getEarliestStudySignalMs(ch, studyName) {
        try {
            const ds = ch?._chartWidget?.model?.()?.dataSources?.() || [];
            const want = String(studyName || '').trim().toLowerCase();
            for (const s of ds) {
                const nm = String(s?.metaInfo?.()?.description || s?.metaInfo?.()?.name || '').trim().toLowerCase();
                if (nm !== want) continue;
                const parsed = root.TVChainProtocol?.readNativeChainPlotsFromStudy?.(s);
                if (parsed && parsed.firstEventMs > 0) return parsed.firstEventMs;
                const d = s.data?.();
                let firstSec = 0;
                d?.each?.((_i, v) => {
                    if (firstSec || !v) return;
                    for (let p = 1; p < Math.min(v.length, 6); p++) {
                        if (Number.isFinite(v[p])) { firstSec = Number(v[0] || 0); return; }
                    }
                });
                return firstSec > 0 ? firstSec * 1000 : 0;
            }
        } catch (_) {}
        return 0;
    }

    function rescanPlottedTvChartIfEmpty() {
        try {
            const br = root.TVStrategyTesterBridge;
            const ch = root.tvWidget?.activeChart?.();
            if (!br || !ch?.getAllStudies || !ch?.resetData) return;
            const studies = ch.getAllStudies() || [];
            const needsRescan = studies.some((st) => {
                if (!st?.name) return false;
                if (br.getSignalSource?.(st.name) !== 'tv_chart') return false;
                const buf = br.getBuffer?.(st.name);
                if (!buf) return false;
                const cs = buf.chartSignals || [];
                if (!cs.length) return true;
                const firstStudyMs = getEarliestStudySignalMs(ch, st.name);
                return Boolean(firstStudyMs > 0 && firstStudyMs < Number(cs[0].time || 0) - 60000);
            });
            if (!needsRescan) return;
            const tryReset = (attempt) => {
                if (Number(root._tvGetBarsInFlight || 0) > 0 && attempt < 15) {
                    setTimeout(() => tryReset(attempt + 1), 250);
                    return;
                }
                try { ch.resetData(); } catch (_) {}
            };
            setTimeout(() => tryReset(0), 250);
        } catch (_) {}
    }

    async function loadSubmodules() {
        if (_readyPromise) return _readyPromise;
        _readyPromise = (async () => {
            if (typeof root.TVLazyLoadFeature !== 'function') return;
            await Promise.all([
                root.TVLazyLoadFeature(`${BASE}chain_math.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}chain_protocol.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}chain_tp_override.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}broker_defaults.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}tester_math.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}headless_pine.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}temp_paper.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}snapshot_store.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}snapshot_sync.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}snapshot_manager.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}snapshot_ui.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}tab_session.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}lifecycle.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}parity_audit.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}chain_compare.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}chain_overlay_math.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}chain_spotlight_draw.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}chain_inspector_card.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}chain_overlay.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}warmup_estimator.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}run_cache.js?v=20261225rc2`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}stream_loader.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}tv_chunk_recorder.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}trade_mark_nav.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}tester_patches.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}dock_popout.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}strategy_chrome.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`features/tv_bar_cache/partition_plan.js?v=20261225pp2`, { immediate: true }),
                root.TVLazyLoadFeature(`features/tv_bar_cache/partition_store.js?v=20261225ps10`, { immediate: true }),
                root.TVLazyLoadFeature(`features/tv_bar_cache/partition_sync.js?v=20261225psy12`, { immediate: true }),
                root.TVLazyLoadFeature(`features/tv_bar_cache/cache_hub.js?v=20261225ch9`, { immediate: true }),
                root.TVLazyLoadFeature(`features/tv_bar_cache/parquet_delta.js?v=20261224pd2`, { immediate: true }),
                root.TVLazyLoadFeature(`features/tv_bar_cache/gap_auto_heal.js?v=20261225gah4`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}range_cache_math.js?v=20261224rcm2`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}range_cache_actions.js?v=20261225rca3`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}range_cache_bar.js?v=20261225rcb3`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}strategy_panel_ui.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}strategy_settings.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}live_session.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}cache_autosync.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}chains_table_view.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}chains_csv_compare.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}paper_strategy_tabs.js?v=20261225pst2`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}bridge_ui.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}plot_controller.js?v=${VER}`, { immediate: true }),
                root.TVLazyLoadFeature(`${BASE}launcher_selects.js?v=${VER}`, { immediate: true }),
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
            await root.TVStrategySnapshotManager?.hydrateSavedAccountsIntoPaper?.();
            setTimeout(() => { for (const g of (root.TVStrategySnapshotStore?.listAccountsSync?.() || [])) root.TVStrategySnapshotUI?.checkSilentCacheDelta?.(g.accountId); }, 2500);
            root.TVIndicatorStrategyRunner?.bindReplayListener?.();
            root.TVStrategyTesterBridge?.init?.();
            root.TVStrategyPlotController?.init?.();
            root.TVStrategyLauncher?.init?.();
            root.TVDockPopout?.init?.();
            root.TVPaperStrategyTabs?.init?.();
            root.TVChainOverlay?.init?.();
            root.TVBottomDock?.syncStrategyTab?.({ visible: false });
            root.TVLiveSession?.restoreSessionsIntoRuntime?.();
            await root.TVStratTabSession?.restoreTabStrategy?.();
            root.TVBacktestAutoSync?.init?.();
            flushEarlySignals();
            rescanPlottedTvChartIfEmpty();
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
            if (root.TVIndicatorStrategyRunner?.dispatchStudySignals) {
                return root.TVIndicatorStrategyRunner.dispatchStudySignals(instance, indName, PineJS, ctx, getInput, mainOut);
            }
            return queueEarlySignals(instance, indName, PineJS, ctx, getInput, mainOut);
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
