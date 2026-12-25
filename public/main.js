// Targeted suppression for high-frequency TradingView internal tick spam
(function() {
    function patchTarget(win) {
        if (!win || !win.console || win.__tv_tick_spam_filter_installed) return;
        try {
            win.__tv_tick_spam_filter_installed = true;
            const _origLog = win.console.log;
            const _origInfo = win.console.info;
            const _origDebug = win.console.debug;
            const SPAM_PATTERNS = [
                /Last bar update:/i,
                /Event\s+["']?onTick["']?/i,
                /New bar arrived:/i
            ];

            function isSpam(args) {
                if (!args || !args.length) return false;
                for (let i = 0; i < args.length; i++) {
                    const item = args[i];
                    if (typeof item === 'string') {
                        for (let j = 0; j < SPAM_PATTERNS.length; j++) {
                            if (SPAM_PATTERNS[j].test(item)) return true;
                        }
                    }
                }
                return false;
            }

            win.console.log = function(...args) {
                if (isSpam(args)) return;
                return _origLog.apply(win.console, args);
            };
            win.console.info = function(...args) {
                if (isSpam(args)) return;
                return _origInfo.apply(win.console, args);
            };
            win.console.debug = function(...args) {
                if (isSpam(args)) return;
                return _origDebug.apply(win.console, args);
            };
        } catch (_) {}
    }

    patchTarget(window);

    // Also observe and patch any iframe created by TradingView
    try {
        const obs = new MutationObserver((mutations) => {
            for (const m of mutations) {
                for (const node of m.addedNodes) {
                    if (node && node.tagName === 'IFRAME') {
                        try {
                            if (node.contentWindow) patchTarget(node.contentWindow);
                            node.addEventListener('load', () => {
                                try { if (node.contentWindow) patchTarget(node.contentWindow); } catch (_) {}
                            });
                        } catch (_) {}
                    }
                }
            }
        });
        if (document.documentElement) {
            obs.observe(document.documentElement, { childList: true, subtree: true });
        }
    } catch (_) {}

    // Check periodically for iframe
    setInterval(() => {
        try {
            const iframes = document.querySelectorAll('iframe');
            iframes.forEach(iframe => {
                if (iframe.contentWindow) patchTarget(iframe.contentWindow);
            });
        } catch (_) {}
    }, 1000);
})();

function _tvResolveUrlAcc(sym, rawAcc) {
    const isInd = window.TradingEngine?.getMarketType ? window.TradingEngine.getMarketType(sym) === 'indian' : Boolean(window.__tvIsIndianSymbol?.(sym));
    const isFy = Boolean(window.MT5API?._isFyersUrlAccount?.(rawAcc)) || (rawAcc && (rawAcc.startsWith('acc_') || /^[A-Z]{1,3}\d{4,}/.test(rawAcc)));
    const ssGet = (k) => { try { return typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(k) : null; } catch (_) { return null; } };
    return isInd
        ? (window.FyersAPI?.getUrlAccountKey?.() || window.FyersAPI?.getActiveAccountId?.() || ssGet('tv_tab_active_fyers_account_id') || (rawAcc && isFy ? rawAcc : null))
        : (window.MT5API?.activeAccountId || ssGet('tv_tab_active_account_id') || (rawAcc && !isFy ? rawAcc : null));
}

function _tvUpdateUrlParams() {
    if (typeof window === 'undefined') return;
    const p = new URLSearchParams(window.location.search || '');
    let sym = p.get('symbol') || '';
    let res = p.get('interval') || '';
    try {
        const ch = window.tvWidget && typeof window.tvWidget.activeChart === 'function' ? window.tvWidget.activeChart() : null;
        if (ch) { sym = ch.symbol?.() || sym; res = ch.resolution?.() || res; }
    } catch (_) {}
    const u = new URL(window.location.origin + window.location.pathname);
    if (sym) u.searchParams.set('symbol', sym);
    if (res) u.searchParams.set('interval', res);
    if (p.get('layout')) u.searchParams.set('layout', p.get('layout'));
    const acc = _tvResolveUrlAcc(sym, p.get('account_id'));
    if (acc && String(acc).trim()) u.searchParams.set('account_id', String(acc).trim());
    window.history.replaceState({}, '', u.toString());
}
if (typeof window !== 'undefined') window.__tvUpdateUrlParams = _tvUpdateUrlParams;

// -----------------------------------------------------------------------
// LocalStorage Save/Load Adapter
// This ensures all user drawings and layouts are saved directly in their browser.
// -----------------------------------------------------------------------
// -----------------------------------------------------------------------
// Official IExternalSaveLoadAdapter Implementation
// Complies strictly with TradingView Advanced Charts Documentation
// -----------------------------------------------------------------------

const STORAGE_PREFIX = 'tv_';

function safeGet(key, defaultValue = '[]') {
    try {
        return JSON.parse(localStorage.getItem(STORAGE_PREFIX + key) || defaultValue);
    } catch (e) {
        console.warn(`[SaveLoadAdapter] Corrupt cache for ${key}, resetting.`);
        return JSON.parse(defaultValue);
    }
}

function safeSet(key, value) {
    const r = JSON.stringify(value), k = STORAGE_PREFIX + key;
    if (window.__tvSafeSet) window.__tvSafeSet(k, r, key); else localStorage.setItem(k, r);
}

const TRANSIENT_TRADING_TOOL_TYPES = new Set([
    'LineToolPosition',
    'LineToolOrder',
    'LineToolExecution'
]);

function isTransientTradingSource(src) {
    if (!src || typeof src !== 'object') return false;
    if (TRANSIENT_TRADING_TOOL_TYPES.has(src.type)) return true;
    if (src.type === 'Study') {
        const sid = String(src.metaInfo?.id || src.metaInfo?.shortId || src.state?.metaInfo?.id || '');
        const desc = String(src.metaInfo?.description || src.metaInfo?.shortDescription || src.state?.description || '');
        if (sid.includes('Trade_Flow_Highlight') || desc === 'Trade Flow Highlight') return true;
    }
    return false;
}

/** Strips ephemeral broker position/order lines and Trade Flow Highlight studies from saved chart layouts so ghost overlays never accumulate across reloads. */
function stripTransientTradingPrimitives(rawContent) {
    if (!rawContent) return { content: rawContent, changed: false };
    if (typeof rawContent === 'string' && !rawContent.includes('LineToolPosition') && !rawContent.includes('LineToolOrder') && !rawContent.includes('LineToolExecution') && !rawContent.includes('Trade_Flow_Highlight') && !rawContent.includes('Trade Flow Highlight')) {
        return { content: rawContent, changed: false };
    }
    try {
        const wasString = typeof rawContent === 'string';
        const parsed = wasString ? JSON.parse(rawContent) : rawContent;
        if (!parsed || typeof parsed !== 'object') return { content: rawContent, changed: false };

        let changed = false;
        const cleanNode = (node) => {
            if (!node || typeof node !== 'object') return;
            if (Array.isArray(node)) {
                for (let i = 0; i < node.length; i++) cleanNode(node[i]);
                return;
            }
            if (Array.isArray(node.sources)) {
                const filtered = node.sources.filter((src) => {
                    if (isTransientTradingSource(src)) {
                        changed = true;
                        return false;
                    }
                    return true;
                });
                node.sources = filtered;
            }
            if (typeof node.content === 'string' && (node.content.includes('LineTool') || node.content.includes('Trade_Flow_Highlight') || node.content.includes('Trade Flow Highlight'))) {
                const nested = stripTransientTradingPrimitives(node.content);
                if (nested.changed) {
                    node.content = nested.content;
                    changed = true;
                }
            }
            for (const key of Object.keys(node)) {
                if (key !== 'sources' && node[key] && typeof node[key] === 'object') {
                    cleanNode(node[key]);
                }
            }
        };

        cleanNode(parsed);
        return {
            content: changed ? (wasString ? JSON.stringify(parsed) : parsed) : rawContent,
            changed
        };
    } catch (_) {
        return { content: rawContent, changed: false };
    }
}

const localSaveLoadAdapter = {
    // ==========================================================
    // CHARTS
    // ==========================================================
    getAllCharts: function() {
        return new Promise((resolve) => {
            const charts = safeGet('charts');
            const urlParams = new URLSearchParams(window.location.search);
            const urlLayoutId = urlParams.get('layout');

            const metaInfo = charts.map(c => {
                let ts = c.timestamp;
                // Native Multi-Tab Hook: If the URL explicitly requests this layout,
                // temporarily spoof its timestamp to be the newest so `load_last_chart`
                // naturally picks it during the boot sequence without any manual hack!
                if (urlLayoutId && String(c.id) === String(urlLayoutId)) {
                    ts = Math.floor(Date.now() / 1000) + 1000000;
                }
                
                return {
                    id: c.id,
                    name: c.name,
                    symbol: c.symbol,
                    resolution: c.resolution,
                    timestamp: ts
                };
            });
            resolve(metaInfo);
        });
    },

    removeChart: function(id) {
        return new Promise((resolve) => {
            let charts = safeGet('charts');
            charts = charts.filter(c => String(c.id) !== String(id));
            safeSet('charts', charts);
            resolve();
        });
    },

    saveChart: function(chartData) {
        return new Promise((resolve) => {
            // Intelligent ID Generation
            if (!chartData.id) {
                // If it doesn't have a name, it's the universal "Unnamed" draft
                if (!chartData.name || chartData.name.trim() === '' || chartData.name === 'Unnamed') {
                    chartData.id = 'default_unnamed';
                    chartData.name = 'Unnamed';
                } else {
                    // User explicitly clicked "Save As" and typed a real name
                    chartData.id = Math.random().toString(36).substring(2, 15);
                }
            }
            
            if (chartData && chartData.content) {
                const stripped = stripTransientTradingPrimitives(chartData.content);
                if (stripped.changed) {
                    chartData.content = stripped.content;
                }
            }

            chartData.timestamp = Math.floor(Date.now() / 1000);
            
            let charts = safeGet('charts');
            const existingIndex = charts.findIndex(c => String(c.id) === String(chartData.id));
            
            if (existingIndex > -1) {
                charts[existingIndex] = chartData;
            } else {
                charts.push(chartData);
            }
            
            safeSet('charts', charts);
            
            // Seamless Multi-Tab Sync: Update URL with layout ID
            const currentUrl = new URL(window.location.origin + window.location.pathname);
            const existing = new URLSearchParams(window.location.search);
            const sym = existing.get('symbol') || (window.tvWidget ? window.tvWidget.activeChart().symbol() : null);
            const intv = existing.get('interval') || (window.tvWidget ? window.tvWidget.activeChart().resolution() : null);
            const accId = _tvResolveUrlAcc(sym, existing.get('account_id'));
            if (sym) currentUrl.searchParams.set('symbol', sym);
            if (intv) currentUrl.searchParams.set('interval', intv);
            if (accId && String(accId).trim()) currentUrl.searchParams.set('account_id', String(accId).trim());
            currentUrl.searchParams.set('layout', chartData.id);
            window.history.replaceState({}, '', currentUrl.toString());
            
            resolve(chartData.id);
        });
    },

    getChartContent: function(chartId) {
        return new Promise((resolve) => {
            const charts = safeGet('charts');
            const chart = charts.find(c => String(c.id) === String(chartId));
            if (!chart) return resolve(null);
            if (chart.content) {
                const stripped = stripTransientTradingPrimitives(chart.content);
                if (stripped.changed) {
                    chart.content = stripped.content;
                    safeSet('charts', charts);
                }
            }
            resolve(chart.content || null);
        });
    },

    // ==========================================================
    // STUDY TEMPLATES
    // ==========================================================
    getAllStudyTemplates: function() {
        return new Promise((resolve) => {
            const templates = safeGet('study_templates');
            const metaInfo = templates.map(t => ({ name: t.name }));
            resolve(metaInfo);
        });
    },

    removeStudyTemplate: function(studyTemplateInfo) {
        return new Promise((resolve) => {
            let templates = safeGet('study_templates');
            templates = templates.filter(t => t.name !== studyTemplateInfo.name);
            safeSet('study_templates', templates);
            resolve();
        });
    },

    saveStudyTemplate: function(studyTemplateData) {
        return new Promise((resolve) => {
            let templates = safeGet('study_templates');
            const existingIndex = templates.findIndex(t => t.name === studyTemplateData.name);
            if (existingIndex > -1) {
                templates[existingIndex] = studyTemplateData;
            } else {
                templates.push(studyTemplateData);
            }
            safeSet('study_templates', templates);
            resolve();
        });
    },

    getStudyTemplateContent: function(studyTemplateInfo) {
        return new Promise((resolve) => {
            const templates = safeGet('study_templates');
            const template = templates.find(t => t.name === studyTemplateInfo.name);
            resolve(template ? template.content : null);
        });
    },

    // ==========================================================
    // DRAWING TEMPLATES
    // ==========================================================
    getDrawingTemplates: function(toolName) {
        return new Promise((resolve) => {
            const templates = [];
            const prefix = STORAGE_PREFIX + `drawing_${toolName}_`;
            for (let i = 0; i < localStorage.length; i++) {
                const key = localStorage.key(i);
                if (key.startsWith(prefix)) {
                    templates.push(key.replace(prefix, ''));
                }
            }
            resolve(templates);
        });
    },

    loadDrawingTemplate: function(toolName, templateName) {
        return new Promise((resolve) => {
            const key = STORAGE_PREFIX + `drawing_${toolName}_${templateName}`;
            const content = localStorage.getItem(key);
            resolve(content);
        });
    },

    saveDrawingTemplate: function(toolName, templateName, content) {
        return new Promise((resolve) => {
            const key = STORAGE_PREFIX + `drawing_${toolName}_${templateName}`;
            if (window.__tvSafeSet) window.__tvSafeSet(key, content, 'drawing'); else localStorage.setItem(key, content);
            resolve();
        });
    },

    removeDrawingTemplate: function(toolName, templateName) {
        return new Promise((resolve) => {
            const key = STORAGE_PREFIX + `drawing_${toolName}_${templateName}`;
            localStorage.removeItem(key);
            resolve();
        });
    }
};

// -----------------------------------------------------------------------
// Widget Initialization
// -----------------------------------------------------------------------
function bootWidget() {
    // 1. Read Multi-Tab URL Parameters (Clean & Robust Parsing)
    const search = window.location.search;
    const urlParams = new URLSearchParams(search);
    let urlSymbol = urlParams.get('symbol');
    let urlInterval = urlParams.get('interval');
    const urlLayoutId = urlParams.get('layout');
    const urlAccountId = urlParams.get('account_id');
    if (urlAccountId && String(urlAccountId).trim() && typeof sessionStorage !== 'undefined') {
        const trimAcc = String(urlAccountId).trim();
        try {
            const isFyAcc = trimAcc.startsWith('acc_') || Boolean(window.MT5API?._isFyersUrlAccount?.(trimAcc))
                || Boolean(window.FyersAPI?.getAccounts?.().some(a => a && (String(a.id) === trimAcc || String(a.fyId || '').toUpperCase() === trimAcc.toUpperCase())));
            if (isFyAcc) {
                const hit = window.FyersAPI?.getAccounts?.().find(a => a && (String(a.id) === trimAcc || String(a.fyId || '').toUpperCase() === trimAcc.toUpperCase()));
                sessionStorage.setItem('tv_tab_active_fyers_account_id', String(hit ? hit.id : trimAcc));
            } else if (!(window.__tvIsIndianSymbol && window.__tvIsIndianSymbol(urlSymbol || ''))) {
                sessionStorage.setItem('tv_tab_active_account_id', trimAcc);
            }
        } catch (_) {}
    }

    // Handle any malformed legacy URL artifacts (e.g. "?v=5,symbol=...")
    if (!urlSymbol && search.includes('symbol=')) {
        const match = search.match(/symbol=([^&#,]+)/);
        if (match) urlSymbol = decodeURIComponent(match[1]);
    }
    if (!urlInterval && search.includes('interval=')) {
        const match = search.match(/interval=([^&#,]+)/);
        if (match) urlInterval = decodeURIComponent(match[1]);
    }
    urlSymbol = urlSymbol || 'NIFTY50-INDEX';
    urlInterval = urlInterval || '1D';

    try {
        const ch = safeGet('charts'), valid = ch.filter(c => c && typeof c === 'object' && typeof c.content === 'string');
        if (valid.length !== ch.length) { if (valid.length) safeSet('charts', valid); else localStorage.removeItem(STORAGE_PREFIX + 'charts'); }
    } catch (e) {}

    const widgetOptions = {
        // Prioritize explicit URL symbol/interval over stale layout memory if provided
        symbol: (urlLayoutId && !urlParams.has('symbol') && !search.includes('symbol=')) ? undefined : urlSymbol,
        interval: (urlLayoutId && !urlParams.has('interval') && !search.includes('interval=')) ? undefined : urlInterval,
        container: 'tv_chart_container',
        library_path: (typeof window !== 'undefined' && window.TV_CHART_ENGINE_PATH) || 'chart_engine/',
        datafeed: (typeof Datafeed !== 'undefined' ? Datafeed : window.Datafeed),
        save_load_adapter: localSaveLoadAdapter,
        locale: 'en',
        timezone: 'Asia/Kolkata',
        theme: 'Light',
        autosize: true,
        debug: false,
        
        custom_indicators_getter: function (PineJS) {
            return window.getCustomIndicators(PineJS);
        },
        
        // Let the engine natively pull the chart from the adapter without manual JSON parsing!
        load_last_chart: true,
        auto_save_delay: 5,
        symbol_search_request_delay: 100,
        
        overrides: {
            "paneProperties.background": "#ffffff",
            "paneProperties.backgroundType": "solid",
            "paneProperties.vertGridProperties.color": "#f0f3fa",
            "paneProperties.horzGridProperties.color": "#f0f3fa",
            "scalesProperties.textColor": "#131722",
            "scalesProperties.lineColor": "#D1D4DC",
            "tradingProperties.showPositions": true,
            "tradingProperties.showOrders": true,
            "tradingProperties.positionPL.visibility": true,
            "tradingProperties.bracketsPL.visibility": true,
            "tradingProperties.positionAndBracketsPL": true,
            "tradingProperties.showReverse": false,
            "tradingProperties.extendLeft": true
        },
        
        enabled_features: [
            "seconds_resolution",
            "tick_resolution",
            "study_templates",
            "use_localstorage_for_settings",
            "save_chart_properties_to_local_storage",
            "items_favoriting",
            "header_widget",
            "header_chart_type",
            "header_compare",
            "header_fullscreen_button",
            // "header_indicators", // Disabled to use our custom dual-tab UI
            "header_resolutions",
            "header_saveload",
            "header_screenshot",
            "header_settings",
            "header_symbol_search",
            "header_undo_redo",
            "left_toolbar",
            "timeframes_toolbar",
            "control_bar",
            "display_market_status",
            
            // God Mode: Right Toolbar & Sidebar
            "right_toolbar",
            "show_object_tree",
            "show_right_widgets_panel_by_default",
            "right_bar_stays_on_scroll",
            
            // God Mode: Advanced Visuals
            "show_chart_property_page",
            "show_symbol_logos",
            "show_exchange_logos",
            "show_symbol_logo_in_legend",
            "header_symbol_search"
        ],
        disabled_features: [
            "charting_library_debug_mode"
        ]
    };

    window.__tvBootWidgetCalled = 1;
    window.__tvChartReady = false;
    try {
        if (window.FlightRecorder && typeof window.FlightRecorder.markBootPhase === 'function') {
            window.FlightRecorder.markBootPhase('bootWidget_call', { symbol: urlSymbol, interval: urlInterval });
        }
        window.TVBootProgress?.markStage?.('chart', 'loading');
    } catch (_) {}
    const widget = new TradingView.widget(widgetOptions);
    window.tvWidget = widget;
    
    window.__tvCustomIndDialogSetup = false;
    window.__tvEnsureCustomIndicatorsSetup = () => {
        if (!window.__tvCustomIndDialogSetup && typeof setupCustomIndicatorsDialog === 'function' && window.tvWidget) {
            window.__tvCustomIndDialogSetup = true;
            setupCustomIndicatorsDialog(window.tvWidget);
        }
    };
    window.__tvEnsureCustomIndicatorsSetup();

    window.__tvInjectHeaderToolbarExtras = (targetEl, iframeDoc) => {
        if (!targetEl || !iframeDoc) return;
        if (window.checkGlobalGoldenPeriod) window.checkGlobalGoldenPeriod();
        if (window.FyersUI) window.FyersUI.injectButton(targetEl, iframeDoc);
        if (window.MT5UI) window.MT5UI.injectButton(targetEl, iframeDoc);
        if (window.TradeUI && typeof window.TradeUI.injectToolbarButton === 'function') window.TradeUI.injectToolbarButton(targetEl, iframeDoc);
        if (window.TVBarReplay && typeof window.TVBarReplay.injectButton === 'function') window.TVBarReplay.injectButton(targetEl, iframeDoc);
        if (window.DatasetTimingUI) window.DatasetTimingUI.injectButton(targetEl, iframeDoc);
        if (window.WatchlistUI) window.WatchlistUI.injectButton(targetEl, iframeDoc);
        if (window.BarLimitUI) window.BarLimitUI.injectButton(targetEl, iframeDoc);
    };

    window.__tvResolveHeaderToolbarTarget = (iframeDoc) => {
        if (!iframeDoc) return null;
        return iframeDoc.getElementById('header-toolbar-option-chain')
            || iframeDoc.getElementById('header-toolbar-symbol-search')
            || iframeDoc.getElementById('header-toolbar-indicators')
            || iframeDoc.querySelector('.group-wWM3zP_M')
            || iframeDoc.querySelector('.group-MBOVGQRI');
    };

    if (typeof window.__tvLoadWave2 === 'function') {
        setTimeout(() => {
            if (!window.__tvChartReady && typeof window.__tvLoadWave2 === 'function') {
                window.__tvLoadWave2();
            }
        }, 12000);
    }

    widget.chartReady().then(() => {
        console.log("[App] Chart is fully ready and fluid.");

        // Guard chart.removeEntity to silently ignore IDs already removed by TradingView template switches
        const guardChartRemoveEntity = (c) => {
            if (!c || c._removeEntityGuarded) return;
            c._removeEntityGuarded = true;
            const origRemove = c.removeEntity;
            if (typeof origRemove === 'function') {
                c.removeEntity = function(id, options) {
                    if (!id) return;
                    try {
                        if (this._chartWidget && typeof this._chartWidget.model === 'function') {
                            const m = this._chartWidget.model();
                            const im = m && typeof m.model === 'function' ? m.model() : m;
                            if (im && typeof im.dataSourceForId === 'function') {
                                if (!im.dataSourceForId(id)) {
                                    // Entity already removed from chart model (e.g. during template switch)
                                    return;
                                }
                            }
                        }
                    } catch (_) {}
                    return origRemove.call(this, id, options);
                };
            }
            if (!chart._tvDisableUndoGuarded) {
                chart._tvDisableUndoGuarded = true;
                if (typeof chart.createShape === 'function') {
                    const origCS = chart.createShape;
                    chart.createShape = function(pt, opts, ...rest) {
                        const o = (opts && opts.disableUndo !== undefined) ? opts : Object.assign({ disableUndo: true }, opts || {});
                        return origCS.call(this, pt, o, ...rest);
                    };
                }
                if (typeof chart.createMultipointShape === 'function') {
                    const origCM = chart.createMultipointShape;
                    chart.createMultipointShape = function(pts, opts, ...rest) {
                        const o = (opts && opts.disableUndo !== undefined) ? opts : Object.assign({ disableUndo: true }, opts || {});
                        return origCM.call(this, pts, o, ...rest);
                    };
                }
            }
        };

        try {
            guardChartRemoveEntity(widget.chart());
            if (typeof widget.activeChart === 'function') guardChartRemoveEntity(widget.activeChart());

            const origChartFn = widget.chart;
            if (typeof origChartFn === 'function' && !widget._chartFnGuarded) {
                widget._chartFnGuarded = true;
                widget.chart = function(...args) {
                    const ch = origChartFn.apply(this, args);
                    guardChartRemoveEntity(ch);
                    return ch;
                };
            }

            const origActiveChartFn = widget.activeChart;
            if (typeof origActiveChartFn === 'function' && !widget._activeChartFnGuarded) {
                widget._activeChartFnGuarded = true;
                widget.activeChart = function(...args) {
                    const ch = origActiveChartFn.apply(this, args);
                    guardChartRemoveEntity(ch);
                    return ch;
                };
            }
        } catch (_) {}

        if (!window._warnGuardedForStaleSource) {
            window._warnGuardedForStaleSource = true;
            const origWarn = console.warn;
            console.warn = function _tvStaleSourceWarnGuard(...args) {
                if (typeof args[0] === 'string' && args[0].indexOf("Can't find a source with id:") !== -1) {
                    return;
                }
                return origWarn.apply(this, args);
            };
        }
        
        window.tvWidget.headerReady().then(function() {
            // Wait for iframe DOM
            const iframe = document.querySelector('iframe[id^="tradingview_"]');
            if (!iframe) return;
            const iframeDoc = iframe.contentDocument || iframe.contentWindow.document;
            
            let attempts = 0;
            const checkReady = setInterval(() => {
                attempts++;
                
                // Target the symbol search box first (for both mobile and desktop)
                let targetEl = iframeDoc.getElementById('header-toolbar-symbol-search');
                
                // Fallbacks
                if (!targetEl) targetEl = iframeDoc.getElementById('header-toolbar-indicators');
                if (!targetEl) targetEl = iframeDoc.querySelector('.group-wWM3zP_M');
                if (!targetEl) targetEl = iframeDoc.querySelector('.group-MBOVGQRI');
                
                if (targetEl || attempts > 10) {
                    clearInterval(checkReady);
                    
                    if (!targetEl) {
                        // Ultimate fallback using API
                        const fb = window.tvWidget.createButton();
                        fb.innerHTML = '<div style="color: #2962FF; display: flex; align-items: center;" title="Option Chain"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none"><rect x="5.5" y="7.5" width="17" height="13" rx="1.5" stroke="currentColor" stroke-width="1.2"></rect><path stroke="currentColor" stroke-width="1.2" d="M5.5 12.5h17M14 7.5v13"></path></svg></div>';
                        fb.addEventListener('click', () => {
                            if (window.openOptionsChainModal) { window.openOptionsChainModal(); return; }
                            window.TVLazyLoadFeature('options_chain.js?v=20261207fastboot3', { immediate: true, type: 'module' }).then(() => window.openOptionsChainModal?.()).catch(() => {});
                        });
                        return;
                    }
                    
                    const ocBtnHtml = `
                        <div class="group-MBOVGQRI" id="header-toolbar-option-chain" style="display: inline-flex; align-items: center; height: 100%;">
                            <div class="wrap-n5bmFxyX">
                                <button aria-label="Options Chain" data-role="button" data-tooltip-hotkey='{"keys":["O"],"text":"{0}"}' data-tooltip="Options Chain" tabindex="-1" type="button" class="button-OhqNVIYA button-ptpAHg8E button-GwQQdU8S apply-common-tooltip isInteractive-GwQQdU8S accessible-GwQQdU8S" id="btn-option-chain-real">
                                    <span role="img" class="icon-GwQQdU8S" aria-hidden="true">
                                        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none">
                                            <rect x="5.5" y="7.5" width="17" height="13" rx="1.5" stroke="currentColor" stroke-width="1.2"></rect>
                                            <path stroke="currentColor" stroke-width="1.2" d="M5.5 12.5h17M14 7.5v13"></path>
                                        </svg>
                                    </span>
                                </button>
                            </div>
                        </div>
                    `;
                    
                    targetEl.insertAdjacentHTML('afterend', ocBtnHtml);
                    
                    const realBtn = iframeDoc.getElementById('btn-option-chain-real');
                    if (realBtn) {
                        realBtn.addEventListener('click', () => {
                            if (window.openOptionsChainModal) { window.openOptionsChainModal(); return; }
                            window.TVLazyLoadFeature('options_chain.js?v=20261207fastboot3', { immediate: true, type: 'module' }).then(() => window.openOptionsChainModal?.()).catch(() => {});
                        });
                        
                        // Explicitly check golden period and inject available toolbar buttons
                        window.__tvInjectHeaderToolbarExtras(targetEl, iframeDoc);
                    }
                }
            }, 500);
        });

        // GUARANTEED INITIAL SAVE: If the engine booted up without finding a valid saved layout,
        // it means this is a fresh chart. We instantly jumpstart the save engine to create the "Unnamed" ID.
        // We can detect this by checking if the adapter fed the widget a valid layout ID during boot.
        const charts = safeGet('charts');
        const isBrandNew = charts.length === 0 || (!urlLayoutId && charts.length > 0 && !widgetOptions.load_last_chart); // actually load_last_chart is true, so if charts.length > 0 it loaded ONE.
        
        // A better check: wait 500ms and see if the URL updated to a layout ID, 
        // but actually if charts.length === 0, we definitively know it's brand new.
        if (charts.length === 0) {
            (window.__tvStorageVaultLoad || Promise.resolve()).then(() => { if (!safeGet('charts').length) Promise.resolve(widget.saveChartToServer({ chartName: 'Unnamed' })).catch(() => {}); });
        }

        let _autoSaveTimer = null;
        const runSaveNow = () => Promise.resolve(widget.saveChartToServer()).catch((e) => { try { window.TVStorageVault?.notifySaveFailure?.('chart', e); } catch (_) {} });
        window.__tvFlushChartSave = (ms = 700) => { if (_autoSaveTimer) { clearTimeout(_autoSaveTimer); _autoSaveTimer = null; } try { return Promise.race([runSaveNow(), new Promise(r => setTimeout(r, ms))]); } catch (_) { return Promise.resolve(); } };
        const flushIfDirty = () => { if (_autoSaveTimer) window.__tvFlushChartSave(400); };
        document.addEventListener('visibilitychange', () => { if (document.hidden) flushIfDirty(); });
        window.addEventListener('pagehide', flushIfDirty);
        widget.subscribe('onAutoSaveNeeded', () => { if (_autoSaveTimer) clearTimeout(_autoSaveTimer); _autoSaveTimer = setTimeout(() => { _autoSaveTimer = null; if (!document.hidden) runSaveNow(); }, 1200); });

        const activeChart = widget.activeChart();

        // 4. Bind URL synchronization (Always clean URL parameters)
        const updateUrl = _tvUpdateUrlParams;

        const finishReadySync = () => {
            if (window.__tvChartReady) return;
            window.__tvChartReady = true;
            try {
                if (window.FlightRecorder && typeof window.FlightRecorder.markBootPhase === 'function') {
                    window.FlightRecorder.markBootPhase('chart_ready');
                }
                window.TVBootProgress?.markStage?.('chart', 'ok');
            } catch (_) {}
            try {
                window.dispatchEvent(new CustomEvent('tv:chartReady', {
                    detail: { chartReadyMs: Math.round((window.performance && performance.now) ? performance.now() : 0) }
                }));
            } catch (_) {}
            updateUrl();
            try {
                const studies = typeof activeChart?.getAllStudies === 'function' ? activeChart.getAllStudies() : [];
                const activeHl = new Set((window.TVBrokerPanel && Array.isArray(window.TVBrokerPanel._histChartHighlightIds)) ? window.TVBrokerPanel._histChartHighlightIds : []);
                for (const st of (studies || [])) {
                    if (st && st.name === 'Trade Flow Highlight' && !activeHl.has(st.id)) {
                        try { activeChart.removeEntity(st.id); } catch (_) {}
                    }
                }
            } catch (_) {}
            const ensureRightOffset = () => {
                try {
                    const ts = activeChart && typeof activeChart.getTimeScale === 'function' ? activeChart.getTimeScale() : null;
                    const pctWv = ts && typeof ts.defaultRightOffsetPercentage === 'function' ? ts.defaultRightOffsetPercentage() : null;
                    const usePctWv = ts && typeof ts.usePercentageRightOffset === 'function' ? ts.usePercentageRightOffset() : null;
                    const tsW = ts && typeof ts.width === 'function' ? Number(ts.width()) : 0;
                    const minPct = tsW > 0 ? Math.max(14, Math.min(24, Math.ceil((185 / Math.max(600, tsW)) * 100))) : 16;
                    if (pctWv && (!usePctWv || !usePctWv.value() || Number(pctWv.value()) < minPct)) {
                        pctWv.setValue(minPct);
                        if (usePctWv && !usePctWv.value()) usePctWv.setValue(true);
                    }
                    if (pctWv && typeof pctWv.destroy === 'function') pctWv.destroy();
                    if (usePctWv && typeof usePctWv.destroy === 'function') usePctWv.destroy();
                } catch (_) {}
            };
            window.__tvEnsureRightOffset = ensureRightOffset;
            ensureRightOffset();
            if (window.TradeUIInstance && typeof window.TradeUIInstance.detectSymbolChange === 'function') {
                try { window.TradeUIInstance.detectSymbolChange(); } catch (_) {}
            }
            if (window.WatchlistUI && typeof window.WatchlistUI.highlightActiveRow === 'function') {
                try {
                    window.WatchlistUI.activeChartSymbol = activeChart.symbol().toUpperCase();
                    window.WatchlistUI.highlightActiveRow();
                } catch (_) {}
            }
            if (window.MT5API && typeof window.MT5API.syncActiveAccountForSymbolExchange === 'function') {
                try { window.MT5API.syncActiveAccountForSymbolExchange(activeChart.symbol()); } catch (_) {}
            }
            if (window.MT5API && typeof window.MT5API.refreshActiveChart === 'function') {
                setTimeout(() => {
                    try { window.MT5API.refreshActiveChart(false); } catch (_) {}
                }, 350);
            }
        };

        activeChart.onSymbolChanged().subscribe(null, () => {
            if (!window.__tvChartReady) return;
            updateUrl();
            try {
                const studies = typeof activeChart?.getAllStudies === 'function' ? activeChart.getAllStudies() : [];
                const activeHl = new Set((window.TVBrokerPanel && Array.isArray(window.TVBrokerPanel._histChartHighlightIds)) ? window.TVBrokerPanel._histChartHighlightIds : []);
                for (const st of (studies || [])) {
                    if (st && st.name === 'Trade Flow Highlight' && !activeHl.has(st.id)) {
                        try { activeChart.removeEntity(st.id); } catch (_) {}
                    }
                }
            } catch (_) {}
            if (window.__tvEnsureRightOffset) window.__tvEnsureRightOffset();
        });
        activeChart.onSymbolChanged().subscribe(null, () => {
            if (!window.__tvChartReady) return;
            if (window.TradeUIInstance && typeof window.TradeUIInstance.detectSymbolChange === 'function') {
                try { window.TradeUIInstance.detectSymbolChange(); } catch (_) {}
            }
            if (window.WatchlistUI && typeof window.WatchlistUI.highlightActiveRow === 'function') {
                try {
                    window.WatchlistUI.activeChartSymbol = activeChart.symbol().toUpperCase();
                    window.WatchlistUI.highlightActiveRow();
                } catch (_) {}
            }
        });
        activeChart.onIntervalChanged().subscribe(null, () => {
            if (!window.__tvChartReady) return;
            updateUrl();
            try {
                const studies = typeof activeChart?.getAllStudies === 'function' ? activeChart.getAllStudies() : [];
                const activeHl = new Set((window.TVBrokerPanel && Array.isArray(window.TVBrokerPanel._histChartHighlightIds)) ? window.TVBrokerPanel._histChartHighlightIds : []);
                for (const st of (studies || [])) {
                    if (st && st.name === 'Trade Flow Highlight' && !activeHl.has(st.id)) {
                        try { activeChart.removeEntity(st.id); } catch (_) {}
                    }
                }
            } catch (_) {}
            if (window.__tvEnsureRightOffset) window.__tvEnsureRightOffset();
        });

        // 3. Force URL overrides before enabling chart-ready URL sync so load_last_chart cannot overwrite URL symbol/account
        const currentSymbol = activeChart.symbol();
        const currentInterval = activeChart.resolution();
        const needSymOverride = Boolean(urlSymbol && currentSymbol !== urlSymbol && (urlParams.has('symbol') || search.includes('symbol=')));
        const needResOverride = Boolean(urlInterval && currentInterval !== urlInterval && (urlParams.has('interval') || search.includes('interval=')));

        if (needSymOverride) {
            const safetyTimer = setTimeout(finishReadySync, 2000);
            try {
                Promise.resolve(activeChart.setSymbol(urlSymbol, () => {
                    clearTimeout(safetyTimer);
                    if (needResOverride) {
                        try {
                            Promise.resolve(activeChart.setResolution(urlInterval, finishReadySync)).catch(finishReadySync);
                        } catch (_) {
                            finishReadySync();
                        }
                    } else {
                        finishReadySync();
                    }
                })).catch(() => {
                    clearTimeout(safetyTimer);
                    finishReadySync();
                });
            } catch (_) {
                clearTimeout(safetyTimer);
                finishReadySync();
            }
        } else if (needResOverride) {
            const safetyTimer = setTimeout(finishReadySync, 2000);
            try {
                Promise.resolve(activeChart.setResolution(urlInterval, () => {
                    clearTimeout(safetyTimer);
                    finishReadySync();
                })).catch(() => {
                    clearTimeout(safetyTimer);
                    finishReadySync();
                });
            } catch (_) {
                clearTimeout(safetyTimer);
                finishReadySync();
            }
        } else {
            finishReadySync();
        }
    });
}

const _tvAppBootOnLoad = function() {
    const ensureDatafeedReady = async () => {
        if (typeof Datafeed !== 'undefined' || typeof window.Datafeed !== 'undefined') return true;
        const existingTag = Array.from(document.scripts || []).find(s => /datafeed\.js/i.test((s.dataset && s.dataset.tvSrc) || s.getAttribute('src') || ''));
        const appBase = (typeof window !== 'undefined' && window.TV_APP_BASE) ? String(window.TV_APP_BASE) : '';
        const baseSrc = (existingTag && ((existingTag.dataset && existingTag.dataset.tvSrc) ? `${appBase}${existingTag.dataset.tvSrc}` : existingTag.getAttribute('src'))) || `${appBase}datafeed.js`;
        const delays = [450, 900, 1600, 2500];
        for (let i = 0; i < delays.length; i++) {
            await new Promise(r => setTimeout(r, delays[i]));
            if (typeof Datafeed !== 'undefined' || typeof window.Datafeed !== 'undefined') return true;
            const sep = baseSrc.includes('?') ? '&' : '?';
            const ok = await new Promise(resolve => {
                const sc = document.createElement('script');
                sc.src = `${baseSrc}${sep}retry=${i + 1}&_=${Date.now()}`;
                sc.async = false;
                sc.onload = () => resolve(true);
                sc.onerror = () => resolve(false);
                document.head.appendChild(sc);
            });
            if (ok && (typeof Datafeed !== 'undefined' || typeof window.Datafeed !== 'undefined')) {
                return true;
            }
        }
        return (typeof Datafeed !== 'undefined' || typeof window.Datafeed !== 'undefined');
    };

    window.TVOnChartReady = window.TVOnChartReady || function(fn) {
        if (typeof fn !== 'function') return;
        if (window.__tvChartReady) {
            try { fn(); } catch (err) { console.error('[TVOnChartReady]', err); }
            return;
        }
        window.addEventListener('tv:chartReady', () => {
            try { fn(); } catch (err) { console.error('[TVOnChartReady]', err); }
        }, { once: true });
    };

    window.TVLazyLoadFeature = window.TVLazyLoadFeature || function(relPath, opts) {
        const clean = String(relPath || '').replace(/^\/+/, '');
        if (!clean) return Promise.reject(new Error('Invalid feature script path'));
        window.__tvLazyLoadedScripts = window.__tvLazyLoadedScripts || new Map();
        if (window.__tvLazyLoadedScripts.has(clean)) return window.__tvLazyLoadedScripts.get(clean);
        window.TVBootProgress?.trackModule?.(clean, 'queued');
        const promise = new Promise((resolve, reject) => {
            const run = () => {
                window.TVBootProgress?.trackModule?.(clean, 'loading');
                if (typeof window.__tvLoadCachedScript === 'function') {
                    window.__tvLoadCachedScript(clean, opts).then(() => { window.TVBootProgress?.trackModule?.(clean, 'ok'); resolve(clean); }, (err) => { window.TVBootProgress?.trackModule?.(clean, 'error'); reject(err || new Error(`Failed to load lazy feature: ${clean}`)); });
                    return;
                }
                const sc = document.createElement('script');
                const appBase = (typeof window !== 'undefined' && window.TV_APP_BASE) ? String(window.TV_APP_BASE) : '';
                sc.src = appBase + clean;
                if (opts && opts.type) sc.type = opts.type;
                sc.async = true;
                sc.onload = () => { window.TVBootProgress?.trackModule?.(clean, 'ok'); resolve(clean); };
                sc.onerror = () => { window.TVBootProgress?.trackModule?.(clean, 'error'); reject(new Error(`Failed to load lazy feature: ${clean}`)); };
                document.head.appendChild(sc);
            };
            if (opts && opts.immediate) {
                run();
            } else if (typeof window.requestIdleCallback === 'function') {
                window.requestIdleCallback(() => run(), { timeout: 1500 });
            } else {
                setTimeout(run, 0);
            }
        });
        window.__tvLazyLoadedScripts.set(clean, promise);
        return promise;
    };

    window._tvWaitForDuckDB = window._tvWaitForDuckDB || function(timeoutMs = 10000) {
        if (window.db) return Promise.resolve(window.db);
        const start = () => { try { window._tvStartDuckDB?.(); } catch (_) {} };
        if (typeof window._tvStartDuckDB === 'function') start();
        else if (window.__tvLoadCachedScript) window.__tvLoadCachedScript('duckdb-init.js?v=20261207fastboot3', { type: 'module' }).then(start, () => {});
        else { const sc = document.createElement('script'); sc.type = 'module'; sc.src = (window.TV_APP_BASE || '') + 'duckdb-init.js?v=20261207fastboot3'; sc.onload = start; document.head.appendChild(sc); }
        return new Promise((resolve) => {
            let done = false;
            const finish = () => {
                if (done) return;
                done = true;
                clearTimeout(tid);
                resolve(window.db || null);
            };
            const tid = setTimeout(finish, timeoutMs);
            window.addEventListener('DuckDBReady', finish, { once: true });
        });
    };

    const bootWhenReady = async () => {
        try {
            if (window.FlightRecorder && typeof window.FlightRecorder.markBootPhase === 'function') {
                window.FlightRecorder.markBootPhase('bootWhenReady_start');
            }
        } catch (_) {}

        // Chart-First: wait only on fast local IndexedDB (<10ms) and Datafeed availability;
        // DuckDB-WASM and HuggingFace SyncManager warm in parallel without stalling chart creation.
        if (window.SyncManager && window.SyncManager._idbPromise) {
            try {
                await Promise.race([
                    window.SyncManager._idbPromise,
                    new Promise((r) => setTimeout(r, 400)),
                ]);
            } catch (e) {}
        }

        const dfReady = await ensureDatafeedReady();
        if (!dfReady) {
            console.error("[Boot] Datafeed failed to load after retries (transient 503). Please refresh the page.");
            return;
        }
        
        bootWidget();
        setTimeout(() => {
            window.__tvStudyDrawLoad = window.__tvStudyDrawLoad || window.TVLazyLoadFeature('features/study_draw/index.js?v=20261224sd9', { immediate: true }).then(() => window.__tvStudyDrawReady).catch(() => {});
            try { if (localStorage.getItem('tv_local_folder_linked') === '1') window.TVLazyLoadFeature('features/local_folder_sync/index.js?v=20261223lfs6', { immediate: true }).catch(() => {}); } catch (_) {}
            window.__tvMt5AuthSignerLoad = window.TVLazyLoadFeature('features/mt5_auth_signer.js?v=20261219as2', { immediate: true }).catch(() => {});
            window.__tvBottomDockPromise = window.__tvBottomDockPromise || window.TVLazyLoadFeature('features/bottom_dock.js?v=20261223bd9', { immediate: true })
                .catch(() => { window.__tvBottomDockFailed = true; });
            window.__tvBarCacheLoad = window.TVLazyLoadFeature('features/tv_bar_cache.js?v=20261224tvc32', { immediate: true })
                .then(() => Promise.all([
                    window.TVLazyLoadFeature('features/tv_bar_cache/mt5_wrap.js?v=20261224mwcK', { immediate: true }),
                    window.TVLazyLoadFeature('features/fyers_expired_fno.js?v=20261219fef5', { immediate: true })
                ]))
                .then(() => window.TVLazyLoadFeature('features/fyers_indus_history.js?v=20261224fih29', { immediate: true }))
                .catch(() => {});
        }, 0);
    };
    
    const waitForChartToolbars = (maxMs = 2400) => new Promise((resolve) => {
        let done = false;
        const finish = () => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            if (obs) { try { obs.disconnect(); } catch (_) {} obs = null; }
            if (pollId) { clearInterval(pollId); pollId = null; }
            if (!document.hidden && typeof requestAnimationFrame === 'function') {
                let rafResolved = false;
                const rafResolve = () => { if (!rafResolved) { rafResolved = true; setTimeout(resolve, 0); } };
                requestAnimationFrame(rafResolve);
                setTimeout(rafResolve, 120);
            } else {
                setTimeout(resolve, 0);
            }
        };
        let obs = null, pollId = null;
        const timer = setTimeout(finish, maxMs);
        const checkReady = () => {
            try {
                const ifr = document.querySelector('iframe[id^="tradingview_"]');
                const doc = ifr && (ifr.contentDocument || (ifr.contentWindow && ifr.contentWindow.document));
                if (!doc) return false;
                const topOk = Boolean(doc.querySelector('.layout__area--top button, .layout__area--top [data-name]'));
                const leftArea = doc.querySelector('.layout__area--left');
                const leftOk = Boolean((leftArea && leftArea.getBoundingClientRect().width <= 2) || doc.querySelector('.layout__area--left button, .layout__area--left [data-name]'));
                return topOk && leftOk;
            } catch (_) { return false; }
        };
        if (checkReady()) { finish(); return; }
        try {
            if (window.tvWidget && typeof window.tvWidget.headerReady === 'function') {
                window.tvWidget.headerReady().then(() => { if (checkReady()) finish(); }).catch(() => {});
            }
            const ifr = document.querySelector('iframe[id^="tradingview_"]');
            const doc = ifr && (ifr.contentDocument || (ifr.contentWindow && ifr.contentWindow.document));
            if (doc && doc.body && typeof MutationObserver !== 'undefined') {
                obs = new MutationObserver(() => { if (checkReady()) finish(); });
                obs.observe(doc.body, { childList: true, subtree: true });
            }
        } catch (_) {}
        pollId = setInterval(() => { if (checkReady()) finish(); }, 80);
    });

    window.TVOnChartReady(() => {
        window.__tvStorageVaultLoad = window.TVLazyLoadFeature('features/storage_quota_vault.js?v=20261223sqv2', { immediate: true }).catch(() => {});
        const orderUiKitPromise = window.TVLazyLoadFeature('features/order_ui_kit.js?v=20261210oui1', { immediate: true })
            .catch((err) => console.error('[OrderUIKit] Lazy load failed:', err));
        window.__tvHoverScalePromise = orderUiKitPromise
            .then(() => window.TVLazyLoadFeature('features/hover_price_scale/boot.js?v=20261224hps24', { immediate: true }))
            .then(() => window.__tvHoverScaleBootLoad)
            .catch((err) => console.error('[HoverPriceScale] Lazy load failed:', err));
        const draftModesPromise = orderUiKitPromise.then(() => window.TVLazyLoadFeature('features/draft_order_modes.js?v=20261224dom30', { immediate: true }))
            .catch((err) => console.error('[DraftOrderModes] Lazy load failed:', err));
        window.TVBootProgress?.markStage?.('ui_kit', 'loading');
        Promise.all([orderUiKitPromise, window.__tvHoverScalePromise, draftModesPromise])
            .then(() => window.TVBootProgress?.markStage?.('ui_kit', 'ok'))
            .catch(() => window.TVBootProgress?.markStage?.('ui_kit', 'error'));

        waitForChartToolbars(2400).then(() => {
        if (!window.__tvOciGuardStarted) {
            window.__tvOciGuardStarted = true;
            Promise.all([
                window.TVLazyLoadFeature('features/oci_ip_vault.js?v=20261207oci22', { immediate: true }).catch(() => {}),
                window.TVLazyLoadFeature('features/oci_ip_guard/udp_rdp.js?v=20261225oci8', { immediate: true }).catch(() => {}),
            ])
                .then(() => window.TVLazyLoadFeature('features/oci_ip_guard.js?v=20261225oci34', { immediate: true }))
                .then(() => { if (window.TVCommitBuildStatus?.isPopoverOpen) window.TVCommitBuildStatus.renderPopover(window.TVCommitBuildStatus.computeFrontendState()); })
                .catch(() => {});
        }
        const wave2Promise = (typeof window.__tvLoadWave2 === 'function')
            ? window.__tvLoadWave2()
            : Promise.resolve(true);

        wave2Promise.then(() => {
            window.TVBootProgress?.markStage?.('wave2', 'ok');
            if (typeof window.__tvEnsureCustomIndicatorsSetup === 'function') window.__tvEnsureCustomIndicatorsSetup();
            if (typeof window.__tvUpdateUrlParams === 'function') window.__tvUpdateUrlParams();
            if (window.tvWidget && typeof window.tvWidget.headerReady === 'function') {
                window.tvWidget.headerReady().then(() => {
                    const iframe = document.querySelector('iframe[id^="tradingview_"]');
                    const iframeDoc = iframe && (iframe.contentDocument || (iframe.contentWindow && iframe.contentWindow.document));
                    const targetEl = window.__tvResolveHeaderToolbarTarget ? window.__tvResolveHeaderToolbarTarget(iframeDoc) : null;
                    if (targetEl && iframeDoc && window.__tvInjectHeaderToolbarExtras) window.__tvInjectHeaderToolbarExtras(targetEl, iframeDoc);
                }).catch(() => {});
            }
            if (window.TradeUIInstance && typeof window.TradeUIInstance.detectSymbolChange === 'function') {
                try { window.TradeUIInstance.detectSymbolChange(); } catch (_) {}
            }
            if (window.WatchlistUI && typeof window.WatchlistUI.highlightActiveRow === 'function' && window.tvWidget) {
                try {
                    const ac = window.tvWidget.activeChart();
                    if (ac) window.WatchlistUI.activeChartSymbol = ac.symbol().toUpperCase();
                    window.WatchlistUI.highlightActiveRow();
                } catch (_) {}
            }
        }).catch(() => {});

        const bottomDockPromise = window.__tvBottomDockPromise || window.TVLazyLoadFeature('features/bottom_dock.js?v=20261223bd9', { immediate: true })
            .catch((err) => { window.__tvBottomDockFailed = true; console.error('[BottomDock] Lazy load failed:', err); });

        window.TVBootProgress?.markStage?.('dock_modules', 'loading');
        Promise.all([wave2Promise, orderUiKitPromise]).then(() => Promise.all([
            window.TVLazyLoadFeature('features/account_archive_db.js?v=20261209arch1', { immediate: true }),
            window.TVLazyLoadFeature('features/bid_ask_quotes.js?v=20261220ba3', { immediate: true }),
            window.TVLazyLoadFeature('features/paper_accounts.js?v=20261225pa24', { immediate: true }).then(() => window.TVLazyLoadFeature('features/paper_scratch.js?v=20261225psc2', { immediate: true })).then(() => window.TVPaperScratch?.init?.()),
            window.TVLazyLoadFeature('features/paper_mode_scopes.js?v=20261224pms5', { immediate: true }).then(() => window.TVPaperModeScopes?.init?.()),
            window.TVLazyLoadFeature('features/account_switcher_ui.js?v=20261225asw5', { immediate: true }),
            window.TVLazyLoadFeature('features/broker_panel_account_menu.js?v=20261225bamK', { immediate: true }),
            window.TVLazyLoadFeature('features/indicator_strategy/index.js?v=20261225isCM'),
            window.TVLazyLoadFeature('features/replay/boot.js?v=20261217rp1', { immediate: true }).then(() => window.__tvBarReplayLoad),
            window.TVLazyLoadFeature('features/sha_cache_maintenance.js?v=20261210tab1'),
            window.TVLazyLoadFeature('features/branch_switcher.js?v=20261219devsync7', { immediate: true })
                .then(() => window.TVLazyLoadFeature('features/branch_switcher/dev_sync.js?v=20261217devsync4')),
            window.TVLazyLoadFeature('features/alerts_hub.js?v=20261219al5'),
            window.TVLazyLoadFeature('features/market_holidays.js?v=20261225mh5', { immediate: true }).then(() => window.TVLazyLoadFeature('features/market_state.js?v=20261225msB', { immediate: true })).then(() => window.TVLazyLoadFeature('features/market_closed_badge.js?v=20261225mcbj')),
            window.TVLazyLoadFeature('features/mt5_tunnel_guard.js?v=20261221tg7', { immediate: true }),
            window.TVLazyLoadFeature('features/live_gap_heal.js?v=20261223lgh1', { immediate: true }),
            window.TVLazyLoadFeature('features/mt5_order_reconcile.js?v=20261223or1', { immediate: true }),
            window.TVLazyLoadFeature('features/connection_health.js?v=20261223ch7', { immediate: true }).then(() => window.TVLazyLoadFeature('features/connection_health/ui_overlay.js?v=20261219cho2')),
            window.__tvBarCacheLoad || window.TVLazyLoadFeature('features/tv_bar_cache.js?v=20261224tvc32', { immediate: true }).then(() => Promise.all([window.TVLazyLoadFeature('features/tv_bar_cache/mt5_wrap.js?v=20261224mwcK', { immediate: true }), window.TVLazyLoadFeature('features/fyers_expired_fno.js?v=20261219fef5', { immediate: true })])).then(() => window.TVLazyLoadFeature('features/fyers_indus_history.js?v=20261224fih29', { immediate: true })),
            window.TVLazyLoadFeature('features/mt5_history_sync.js?v=20261219hs1', { immediate: true }),
            window.TVLazyLoadFeature('features/broker_ui_kit.js?v=20261225bk4', { immediate: true }),
            window.TVLazyLoadFeature('features/mt5_fleet/boot.js?v=20261219fm9'),
            window.TVLazyLoadFeature('features/mt5_exec_notify.js?v=20261219not2'),
            window.TVLazyLoadFeature('features/bulk_order_ledger.js?v=20261219blk3'),
            window.TVLazyLoadFeature('features/mt5_bulk_close.js?v=20261218bulk2'),
            window.TVLazyLoadFeature('features/mt5_batch_modify.js?v=20261218mod1'),
            window.TVLazyLoadFeature('features/mt5_batch_ticket.js?v=20261218batch1'),
            window.TVLazyLoadFeature('features/exit_all_slippage.js?v=20261218slip5'),
            window.TVLazyLoadFeature('features/prop_audit.js?v=20261210propH'),
            window.TVLazyLoadFeature('features/equity_curve_interactive.js?v=20261220eq2'),
            window.TVLazyLoadFeature('features/mt5_ledger.js?v=20261219led2'),
            window.TVLazyLoadFeature('features/pnl/tables_view.js?v=20261221ptv1'),
            window.TVLazyLoadFeature('features/pnl_analytics.js?v=20261221pnl21'),
            window.TVLazyLoadFeature('features/chart_plot_guard.js?v=20261223cpg1', { immediate: true })
                .then(() => window.TVLazyLoadFeature('features/hist_jump_window.js?v=20261223hjw6', { immediate: true }))
                .then(() => window.TVLazyLoadFeature('features/fyers_history_reconcile.js?v=20261224fhr8', { immediate: true }))
                .then(() => Promise.all([
                    window.TVLazyLoadFeature('features/fyers_symbol_spec.js?v=20261219fss7', { immediate: true }).then(() => window.TVLazyLoadFeature('features/fyers_ui_specs.js?v=20261219fui2', { immediate: true })),
                    window.TVLazyLoadFeature('features/ws_leader_bus.js?v=20261223wlb1', { immediate: true }).then(() => window.TVLazyLoadFeature('features/fyers_account_stream.js?v=20261223fyers31', { immediate: true }))
                ]))
                .then(() => window.TVLazyLoadFeature('features/broker_panel.js?v=20261224p36')),
            bottomDockPromise
        ])).then(async () => {
            if (window.TVBottomDock && typeof window.TVBottomDock.applyInitialExistingPanels === 'function') {
                await window.TVBottomDock.applyInitialExistingPanels();
            }
            window.TVBootProgress?.markStage?.('dock_modules', 'ok');
            if (window.PaperTrading?.readyPromise) {
                await Promise.race([window.PaperTrading.readyPromise, new Promise(r => setTimeout(r, 900))]);
            }
            if (window.PaperTrading && typeof window.PaperTrading.scheduleOfflineCatchUp === 'function') {
                window.PaperTrading.scheduleOfflineCatchUp(300);
            }
            try { window.TradeUIInstance?.syncNativeChartLines?.(); } catch (_) {}
            window.TVBootProgress?.markStage?.('trade_lines', 'ok');
        }).catch((err) => { window.TVBootProgress?.markStage?.('dock_modules', 'error'); console.error('[BottomDock] Lazy load failed:', err); });
        });
    });

    bootWhenReady();
};

if (document.readyState !== 'loading') {
    setTimeout(_tvAppBootOnLoad, 0);
} else {
    window.addEventListener('DOMContentLoaded', _tvAppBootOnLoad, { once: true });
}
