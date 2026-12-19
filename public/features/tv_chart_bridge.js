/**
 * Centralized TradingView internal chart/pane/crosshair/price-scale adapter.
 * Isolates undocumented `_chartWidget`, `paneWidgets`, `crosshairSource`, and `model`
 * calls into one documented helper so chart UI & order modules stay clean and small.
 */
(function (globalScope) {
    'use strict';

    function getChart(ui, chartOverride = null) {
        if (chartOverride) return chartOverride;
        const w = (ui && ui.widget) || globalScope.tvWidget;
        if (!w) return null;
        try {
            if (typeof w.activeChart === 'function') return w.activeChart();
            if (typeof w.chart === 'function') return w.chart();
        } catch (_) {}
        return null;
    }

    function getChartWidget(chart) {
        return (chart && chart._chartWidget) ? chart._chartWidget : null;
    }

    function getModel(ui, chartOverride = null) {
        try {
            const ch = getChart(ui, chartOverride);
            if (!ch) return null;
            const cw = ch._chartWidget;
            const mWrap = cw && typeof cw.model === 'function'
                ? cw.model()
                : (typeof ch.model === 'function' ? ch.model() : null);
            return (mWrap && typeof mWrap.model === 'function') ? mWrap.model() : (mWrap || null);
        } catch (_) {
            return null;
        }
    }

    function getPaneWidgets(chartOrUi) {
        try {
            const ch = (chartOrUi && (chartOrUi.widget || chartOrUi._line !== undefined || chartOrUi.nativeLines))
                ? getChart(chartOrUi)
                : (chartOrUi || getChart(null));
            const cw = ch && ch._chartWidget;
            if (!cw) return [];
            if (typeof cw.paneWidgets === 'function') {
                const res = cw.paneWidgets();
                if (Array.isArray(res)) return res;
            }
            const raw = cw._paneWidgets;
            if (Array.isArray(raw)) return raw;
            if (raw && typeof raw.value === 'function') {
                const v = raw.value();
                if (Array.isArray(v)) return v;
            }
        } catch (_) {}
        return [];
    }

    function paneHasCanvas(pw, canvasEl) {
        if (!pw || !canvasEl) return false;
        if (typeof pw.hasCanvas === 'function') return Boolean(pw.hasCanvas(canvasEl));
        return pw._canvas === canvasEl
            || (typeof pw.canvas === 'function' && pw.canvas() === canvasEl)
            || (pw._topCanvasBinding && pw._topCanvasBinding.canvasElement === canvasEl)
            || (pw._canvasBinding && pw._canvasBinding.canvasElement === canvasEl);
    }

    function findPaneWidgetForCanvas(chart, canvasEl) {
        if (!canvasEl) return null;
        const pws = getPaneWidgets(chart);
        if (!pws.length) return null;
        return pws.find((pw) => paneHasCanvas(pw, canvasEl)) || null;
    }

    function getPaneCanvas(pw) {
        return pw ? (typeof pw.canvas === 'function' ? pw.canvas() : pw._canvas) : null;
    }

    function findPaneStateForCanvas(chart, canvasEl) {
        const pw = findPaneWidgetForCanvas(chart, canvasEl);
        return pw ? (typeof pw.state === 'function' ? pw.state() : pw._state) : null;
    }

    function getMainSeriesAndScale(ui, chartOverride = null) {
        try {
            const chart = getChart(ui, chartOverride);
            if (!chart) return null;
            const model = getModel(ui, chart);
            const pws = getPaneWidgets(chart);
            const mainPw = pws[0] || null;
            const mainSeries = model && typeof model.mainSeries === 'function' ? model.mainSeries() : null;
            const mainState = mainPw ? (typeof mainPw.state === 'function' ? mainPw.state() : mainPw._state) : null;
            const ps = (mainSeries && typeof mainSeries.priceScale === 'function' ? mainSeries.priceScale() : null)
                || (mainState && typeof mainState.defaultPriceScale === 'function' ? mainState.defaultPriceScale() : null);
            const firstVal = mainSeries && typeof mainSeries.firstValue === 'function' ? mainSeries.firstValue() : null;
            return { chart, model, pws, mainPw, mainSeries, ps, firstVal };
        } catch (_) {
            return null;
        }
    }

    function getMainPriceScaleApi(ui, resolveMainCanvasFn = null) {
        try {
            const chart = getChart(ui);
            if (!chart || typeof chart.getPanes !== 'function') return null;
            const pane = (chart.getPanes() || [])[0];
            if (!pane) return null;
            const psApi = (typeof pane.getMainSourcePriceScale === 'function' && pane.getMainSourcePriceScale())
                || (typeof pane.getRightPriceScales === 'function' && pane.getRightPriceScales()[0])
                || null;
            if (!psApi || typeof psApi.getVisiblePriceRange !== 'function' || typeof psApi.setVisiblePriceRange !== 'function') {
                return null;
            }
            if (typeof psApi.isLocked === 'function' && psApi.isLocked()) return null;
            const mode = typeof psApi.getMode === 'function' ? psApi.getMode() : 0;
            // Mode 2 = Percentage, Mode 3 = IndexedTo100 (TradingView ignores setVisiblePriceRange on both)
            if (mode === 2 || mode === 3) return null;
            const mainPw = getPaneWidgets(chart)[0] || null;
            const canvas = mainPw && (typeof mainPw.canvas === 'function' ? mainPw.canvas() : mainPw._canvas);
            let h = (canvas && canvas.clientHeight > 0) ? canvas.clientHeight : 0;
            const canvasGetter = resolveMainCanvasFn
                || (globalScope.TradeUI && typeof globalScope.TradeUI._getMainChartPaneCanvas === 'function'
                    ? (d) => globalScope.TradeUI._getMainChartPaneCanvas(d)
                    : null);
            if (!(h > 0) && canvasGetter && typeof document !== 'undefined') {
                const iframe = document.querySelector('#tv_chart_container iframe')
                    || document.querySelector('iframe[id^="tradingview_"]')
                    || document.querySelector('iframe');
                const idoc = iframe && (iframe.contentDocument || (iframe.contentWindow && iframe.contentWindow.document));
                const liveCv = idoc ? canvasGetter(idoc) : null;
                const liveR = liveCv && typeof liveCv.getBoundingClientRect === 'function' ? liveCv.getBoundingClientRect() : null;
                if (liveR && liveR.height > 0) h = liveR.height;
            }
            if (!(h > 0)) h = (pane._pane && pane._pane._size && Number(pane._pane._size.height)) || 480;
            return { psApi, paneHeight: h, isLog: mode === 1 };
        } catch (_) {
            return null;
        }
    }

    function getMainSeriesPriceToY(ui) {
        const info = getMainSeriesAndScale(ui);
        if (!info || !info.ps || typeof info.ps.priceToCoordinate !== 'function' || !Number.isFinite(info.firstVal)) {
            return null;
        }
        const { ps, firstVal } = info;
        return (px) => {
            const n = Number(px);
            if (!Number.isFinite(n) || n <= 0) return NaN;
            const y = ps.priceToCoordinate(n, firstVal);
            return Number.isFinite(y) ? y : NaN;
        };
    }

    function coordinateToChartPrice(targetCanvas, clientY, ui) {
        try {
            if (!targetCanvas || typeof targetCanvas.getBoundingClientRect !== 'function') return null;
            const info = getMainSeriesAndScale(ui);
            if (!info || !info.chart) return null;
            const rect = targetCanvas.getBoundingClientRect();
            const localY = clientY - rect.top;
            if (info.ps && typeof info.ps.coordinateToPrice === 'function' && info.firstVal !== null && info.firstVal !== undefined) {
                const p = Number(info.ps.coordinateToPrice(localY, info.firstVal));
                if (Number.isFinite(p) && p > 0) return p;
            }
            const panes = typeof info.chart.getPanes === 'function' ? info.chart.getPanes() : null;
            const psApi = panes && panes[0] && typeof panes[0].getRightPriceScales === 'function' ? panes[0].getRightPriceScales()[0] : null;
            const vr = psApi && typeof psApi.getVisiblePriceRange === 'function' ? psApi.getVisiblePriceRange() : null;
            if (vr && rect.height > 0 && Number.isFinite(vr.from) && Number.isFinite(vr.to)) {
                const ratio = Math.max(0, Math.min(1, 1 - (localY / rect.height)));
                const p = vr.from + ratio * (vr.to - vr.from);
                if (Number.isFinite(p) && p > 0) return p;
            }
        } catch (_) {}
        return null;
    }

    function getMainPaneCrosshairState(ui) {
        try {
            const ch = getChart(ui);
            const mdl = getModel(ui, ch);
            const cs = mdl && typeof mdl.crosshairSource === 'function' ? mdl.crosshairSource() : null;
            if (!cs) return { available: false, visible: false };
            const pws = getPaneWidgets(ch);
            const mainPw = pws[0] || null;
            const mainPaneState = mainPw ? (typeof mainPw.state === 'function' ? mainPw.state() : mainPw._state) : null;
            const selVal = cs.selectPointMode && typeof cs.selectPointMode === 'function' && cs.selectPointMode()?.value?.();
            const isSelectPt = Boolean(selVal != null && selVal !== 0 && selVal !== 'none' && selVal !== 'None');
            const lockedPane = typeof cs.lockedPane === 'function' ? cs.lockedPane() : null;
            const activePane = lockedPane !== undefined && lockedPane !== null ? lockedPane : cs.pane;
            const linesVisible = cs.areLinesVisible !== false || isSelectPt;
            const hiddenByFlag = Boolean(typeof cs.linesShouldBeHidden === 'function' && cs.linesShouldBeHidden());
            const onMainPane = !mainPaneState || activePane === mainPaneState;
            const trackingActive = Boolean((mainPw && typeof mainPw.trackingModeEnabled === 'function' && mainPw.trackingModeEnabled()) || isSelectPt || lockedPane != null);
            const yNum = Number(cs.y);
            const isVisible = Boolean((cs.visible || lockedPane != null) && linesVisible && !hiddenByFlag && onMainPane && Number.isFinite(yNum));
            return {
                available: true,
                visible: isVisible,
                areLinesVisible: linesVisible,
                trackingActive,
                x: Number(cs.x),
                y: yNum,
                price: Number(cs.price),
                crosshairSource: cs,
                chart: ch
            };
        } catch (_) {
            return { available: false, visible: false };
        }
    }

    function triggerLineRedraw(lineObj, opts = {}) {
        try {
            const src = lineObj && lineObj._line;
            if (!src) return false;
            if (typeof src.updateAllViews === 'function') src.updateAllViews({ type: 'data-source-change', sourceId: src.id?.() });
            const mdl = src._model;
            if (mdl && typeof mdl.lightUpdate === 'function') mdl.lightUpdate();
            if (opts && opts.fullUpdateOnce && !lineObj._tvFullUpdatedOnMount && mdl && typeof mdl.fullUpdate === 'function') {
                lineObj._tvFullUpdatedOnMount = true;
                mdl.fullUpdate();
            }
            return true;
        } catch (_) {
            return false;
        }
    }

    globalScope.TVChartBridge = {
        getChart,
        getChartWidget,
        getModel,
        getPaneWidgets,
        paneHasCanvas,
        getPaneCanvas,
        findPaneWidgetForCanvas,
        findPaneStateForCanvas,
        getMainSeriesAndScale,
        getMainPriceScaleApi,
        getMainSeriesPriceToY,
        coordinateToChartPrice,
        getMainPaneCrosshairState,
        triggerLineRedraw
    };
})(typeof window !== 'undefined' ? window : globalThis);
