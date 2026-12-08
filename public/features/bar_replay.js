/**
 * Universal TradingView-Style Bar Replay Engine
 * - Works on ANY chart & ANY timeframe (even outside Paper Mode, locking live broker orders).
 * - Uses smallest available timeframe (1m Parquet/API -> 5m -> chart TF + OHLC ticks fallback)
 *   to animate candles smoothly & trigger Paper SL/TP/pending orders chronologically.
 * - Zero future candle leakage across pan/zoom & timeframe switches via TVBarReplayBridge in datafeed.js.
 */
(function (window) {
    'use strict';
    if (window.__tvBarReplayLoaded) return;
    window.__tvBarReplayLoaded = true;

    const SPEED_STEPS = [
        { val: 1, label: '1×', intervalMs: 750, batch: 1 },
        { val: 2, label: '2×', intervalMs: 400, batch: 1 },
        { val: 5, label: '5×', intervalMs: 180, batch: 1 },
        { val: 10, label: '10×', intervalMs: 100, batch: 1 },
        { val: 25, label: '25×', intervalMs: 75, batch: 3 },
        { val: 60, label: '60×', intervalMs: 55, batch: 8 }
    ];

    function escHtml(v) {
        return String(v == null ? '' : v)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function resolutionToSec(res) {
        const s = String(res || '60').toUpperCase().trim();
        if (s === 'D' || s === '1D') return 86400;
        if (s === 'W' || s === '1W') return 7 * 86400;
        if (s === 'M' || s === '1M') return 30 * 86400;
        if (s.endsWith('S')) return Math.max(1, parseInt(s, 10) || 15);
        const mins = parseInt(s, 10);
        return (!isNaN(mins) && mins > 0) ? mins * 60 : 3600;
    }

    function bucketStartMs(barMs, resolution) {
        const s = String(resolution || '60').toUpperCase().trim();
        if (s === 'D' || s === '1D') {
            const d = new Date(barMs);
            d.setUTCHours(0, 0, 0, 0);
            return d.getTime();
        }
        if (s === 'W' || s === '1W') {
            const d = new Date(barMs);
            const day = d.getUTCDay();
            const diff = (day === 0 ? -6 : 1 - day);
            d.setUTCDate(d.getUTCDate() + diff);
            d.setUTCHours(0, 0, 0, 0);
            return d.getTime();
        }
        if (s === 'M' || s === '1M') {
            const d = new Date(barMs);
            d.setUTCDate(1);
            d.setUTCHours(0, 0, 0, 0);
            return d.getTime();
        }
        const stepMs = resolutionToSec(resolution) * 1000;
        return Math.floor(barMs / stepMs) * stepMs;
    }

    function fmtUtcClock(ms) {
        if (!(ms > 0)) return 'Pick Date / Bar';
        const d = new Date(ms);
        const p = (n) => String(n).padStart(2, '0');
        return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
    }

    class BarReplayController {
        constructor() {
            this.panelOpen = false;
            this.active = false;          // true once a cut date/bar is set
            this.selectingBar = false;    // scissor click-to-cut mode active
            this.playing = false;
            this.cutoffSec = 0;           // active replay clock in unix seconds
            this.speedIdx = 2;            // default 5x
            this.intrabarTicks = true;    // 4-step O->H/L->L/H->C when source tf == chart tf or single-bar step
            this.symbol = '';
            this.chartRes = '60';
            this.sourceRes = '1';

            // Active chart subscriber hooks managed by TVBarReplayBridge
            this.subscribers = new Map(); // uid -> { symbolInfo, resolution, onRealtimeCallback, onResetCacheNeededCallback }
            this._lastDeliveredBarByRes = new Map(); // resKey -> { time, open, high, low, close, volume }
            this._queue = [];             // buffered fine bars/ticks waiting ahead of cutoffSec
            this._queueFetchedToSec = 0;
            this._fetchingQueue = false;
            this._internalBypass = false;
            this._playTimer = null;
            this._hoverSec = 0;
            this._crosshairUnsub = null;
            this._iframeClickCleanup = null;

            this._barEl = null;
            this._headerBtn = null;
            this._installBridge();
        }

        _installBridge() {
            const self = this;
            window.TVBarReplayBridge = {
                isCuttingHistory(symbolInfo) {
                    if (self._internalBypass || !self.active || !(self.cutoffSec > 0)) return false;
                    if (!symbolInfo || !self.symbol) return true;
                    const s1 = String(symbolInfo.name || '').split(':').pop().toUpperCase().trim();
                    const s2 = String(self.symbol || '').split(':').pop().toUpperCase().trim();
                    return !s2 || s1 === s2;
                },
                getCutoffSec() {
                    return self.cutoffSec || 0;
                },
                onCutBarsDelivered(symbolInfo, resolution, bars) {
                    if (!Array.isArray(bars) || !bars.length) return;
                    const last = bars[bars.length - 1];
                    const clean = String(symbolInfo?.name || self.symbol || '').split(':').pop().toUpperCase().trim();
                    const key = `${clean}_${resolution}`;
                    self._lastDeliveredBarByRes.set(key, {
                        time: Number(last.time),
                        open: Number(last.open),
                        high: Number(last.high),
                        low: Number(last.low),
                        close: Number(last.close),
                        volume: Number(last.volume || 1)
                    });
                },
                onSubscribe(symbolInfo, resolution, onRealtimeCallback, subscriberUID, onResetCacheNeededCallback) {
                    self.subscribers.set(subscriberUID, { symbolInfo, resolution, onRealtimeCallback, onResetCacheNeededCallback });
                    if (self.active) {
                        const newSym = String(symbolInfo?.name || self.symbol || '');
                        if (newSym && newSym !== self.symbol) {
                            self.symbol = newSym;
                            self._queue = [];
                            self._queueFetchedToSec = self.cutoffSec;
                            self._prefetchQueue();
                        }
                        self.chartRes = String(resolution || self.chartRes);
                        self._renderBar();
                        return true; // Replay owns realtime updates while active
                    }
                    return false;
                },
                onUnsubscribe(subscriberUID) {
                    const had = self.subscribers.has(subscriberUID);
                    self.subscribers.delete(subscriberUID);
                    return self.active && had;
                }
            };
        }

        isActive() { return Boolean(this.active); }
        getCurrentTimeMs() { return this.active && this.cutoffSec > 0 ? this.cutoffSec * 1000 : Date.now(); }

        getTheme() {
            const ui = window.TradeUIInstance;
            if (ui && typeof ui.getTheme === 'function') {
                try { return ui.getTheme(); } catch (_) {}
            }
            return { isDark: document.documentElement.classList.contains('theme-dark') };
        }

        _getChartAndIframe() {
            const w = window.tvWidget;
            let chart = null;
            try { chart = w && typeof w.activeChart === 'function' ? w.activeChart() : null; } catch (_) {}
            const iframe = document.querySelector('#tv_chart_container iframe') || document.querySelector('iframe[id^="tradingview_"]');
            const doc = iframe && (iframe.contentDocument || (iframe.contentWindow && iframe.contentWindow.document));
            return { w, chart, iframe, doc };
        }

        injectButton(targetEl, iframeDoc) {
            if (!targetEl || !iframeDoc) return;
            const exist = iframeDoc.getElementById('tv-header-bar-replay-btn');
            if (exist) {
                this._headerBtn = exist;
                this._updateHeaderBtnState();
                return;
            }
            const btn = iframeDoc.createElement('button');
            btn.id = 'tv-header-bar-replay-btn';
            btn.type = 'button';
            btn.title = 'Bar Replay (Study or Paper Backtest any date)';
            btn.style.cssText = 'display:inline-flex;align-items:center;gap:5px;height:28px;padding:0 10px;margin:0 4px;border-radius:6px;border:1px solid transparent;background:transparent;color:currentColor;font-size:12px;font-weight:700;cursor:pointer;font-family:inherit;white-space:nowrap;transition:background .15s,color .15s;';
            btn.innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="11 19 2 12 11 5 11 19"></polyline><polyline points="22 19 13 12 22 5 22 19"></polyline></svg><span>Replay</span>`;
            btn.onclick = (e) => {
                e.stopPropagation();
                if (this.panelOpen) this.closePanel();
                else this.openPanel();
            };
            if (targetEl.parentNode) targetEl.parentNode.insertBefore(btn, targetEl.nextSibling);
            else targetEl.appendChild(btn);
            this._headerBtn = btn;
            this._updateHeaderBtnState();
        }

        _updateHeaderBtnState() {
            const btn = this._headerBtn;
            if (!btn) return;
            if (this.active) {
                btn.style.background = 'rgba(41,98,255,0.16)';
                btn.style.color = '#2962ff';
                btn.style.borderColor = 'rgba(41,98,255,0.4)';
            } else if (this.panelOpen) {
                btn.style.background = 'rgba(139,92,246,0.14)';
                btn.style.color = '#8b5cf6';
                btn.style.borderColor = 'rgba(139,92,246,0.35)';
            } else {
                btn.style.background = 'transparent';
                btn.style.color = 'currentColor';
                btn.style.borderColor = 'transparent';
            }
        }

        openPanel() {
            this.panelOpen = true;
            const { chart } = this._getChartAndIframe();
            if (chart) {
                try {
                    this.symbol = String(chart.symbol() || this.symbol || 'XAUUSD');
                    this.chartRes = String(chart.resolution() || this.chartRes || '60');
                } catch (_) {}
            }
            this._updateHeaderBtnState();
            this._renderBar();
        }

        closePanel() {
            if (this.active) {
                this.exitReplay();
                return;
            }
            this.stopSelectBar();
            this.panelOpen = false;
            if (this._barEl) this._barEl.style.display = 'none';
            this._updateHeaderBtnState();
        }

        // =========================================================
        // 1. Cut Mode: Scissor Click on Chart OR Date Picker
        // =========================================================
        startSelectBar() {
            this.stopSelectBar();
            const { chart, doc } = this._getChartAndIframe();
            if (!chart || !doc) {
                window.FyersAPI?.showToast?.('Chart not ready yet for Bar Select', 'warning');
                return;
            }
            this.selectingBar = true;
            this._hoverSec = 0;
            this._renderBar();

            try {
                this.symbol = String(chart.symbol() || this.symbol);
                this.chartRes = String(chart.resolution() || this.chartRes);
                if (typeof chart.crossHairMoved === 'function') {
                    const handler = (param) => {
                        if (param && param.time) this._hoverSec = Number(param.time);
                    };
                    const sub = chart.crossHairMoved();
                    if (sub && typeof sub.subscribe === 'function') {
                        sub.subscribe(null, handler);
                        this._crosshairUnsub = () => { try { sub.unsubscribe(null, handler); } catch (_) {} };
                    }
                }
            } catch (_) {}

            const chartPane = doc.querySelector('.chart-markup-table') || doc.body;
            const prevCursor = chartPane ? chartPane.style.cursor : '';
            if (chartPane) chartPane.style.cursor = 'crosshair';

            const onClickCapture = async (ev) => {
                if (!this.selectingBar) return;
                if (ev.target && ev.target.closest && ev.target.closest('#tv-native-onchart-trade-widget, button, [role="button"], .tv-dialog')) return;
                const cutT = Number(this._hoverSec || 0);
                if (!(cutT > 0)) return;
                ev.preventDefault();
                ev.stopPropagation();
                this.stopSelectBar();
                await this.jumpToTimestamp(cutT, true);
            };
            const onKey = (ev) => {
                if (ev.key === 'Escape') this.stopSelectBar();
            };

            doc.addEventListener('click', onClickCapture, true);
            doc.addEventListener('keydown', onKey, true);
            window.addEventListener('keydown', onKey, true);
            this._iframeClickCleanup = () => {
                if (chartPane) chartPane.style.cursor = prevCursor || '';
                doc.removeEventListener('click', onClickCapture, true);
                doc.removeEventListener('keydown', onKey, true);
                window.removeEventListener('keydown', onKey, true);
            };
            window.FyersAPI?.showToast?.('✂ Click any candle on the chart to cut history & start Bar Replay (Esc to cancel)', 'info');
        }

        stopSelectBar() {
            this.selectingBar = false;
            if (this._crosshairUnsub) { try { this._crosshairUnsub(); } catch (_) {} this._crosshairUnsub = null; }
            if (this._iframeClickCleanup) { try { this._iframeClickCleanup(); } catch (_) {} this._iframeClickCleanup = null; }
            this._renderBar();
        }

        async jumpToTimestamp(targetSec, scrollRange = true) {
            const cutSec = Math.floor(Number(targetSec || 0));
            if (!(cutSec > 0)) return false;

            // Backward rewind guard for Paper Trading Replay sessions
            if (this.active && cutSec < this.cutoffSec && window.PaperTrading && typeof window.PaperTrading.getReplayConflictStats === 'function' && window.PaperTrading.isTabPaperMode()) {
                const conf = await window.PaperTrading.getReplayConflictStats(cutSec);
                if (conf && conf.hasConflict) {
                    const action = await this._promptRewindChoice(cutSec, conf);
                    if (!action) return false;
                    await window.PaperTrading.rewindReplayAfter(cutSec, action);
                }
            }

            this.pause();
            const { w, chart } = this._getChartAndIframe();
            if (chart) {
                try {
                    this.symbol = String(chart.symbol() || this.symbol);
                    this.chartRes = String(chart.resolution() || this.chartRes);
                } catch (_) {}
            }

            this.active = true;
            this.panelOpen = true;
            this.cutoffSec = cutSec;
            this._queue = [];
            this._queueFetchedToSec = cutSec;
            this._lastDeliveredBarByRes.clear();

            // Purge cached live bars cleanly so chart asks Datafeed with cutoff
            this._purgeSymbolDataCache(this.symbol);

            // Re-subscribe realtime cleanly so Replay owns live ticks (stopping live MT5/Fyers from writing to chart)
            this._resetChartForReplay(chart, scrollRange);
            this._notifyTradingStateChanged();

            if (window.PaperTrading && typeof window.PaperTrading.saveReplayCursor === 'function') {
                window.PaperTrading.saveReplayCursor(cutSec, this.symbol, this.chartRes);
            }

            // Prefetch forward finest-TF bars immediately in background
            this._prefetchQueue();
            this._updateHeaderBtnState();
            this._renderBar();
            return true;
        }

        async _promptRewindChoice(targetSec, conf) {
            return new Promise((resolve) => {
                const ex = document.getElementById('tv-replay-rewind-modal');
                if (ex) ex.remove();
                const { isDark } = this.getTheme();
                const bg = isDark ? '#131722' : '#ffffff';
                const border = isDark ? '#2a2e39' : '#d1d5db';
                const fg = isDark ? '#e5e7eb' : '#131722';
                const muted = isDark ? '#9ca3af' : '#64748b';
                const m = document.createElement('div');
                m.id = 'tv-replay-rewind-modal';
                m.style.cssText = 'position:fixed;inset:0;z-index:100100;background:rgba(0,0,0,0.58);display:flex;align-items:center;justify-content:center;padding:12px;font-family:-apple-system,BlinkMacSystemFont,"Trebuchet MS",Roboto,sans-serif;';
                m.innerHTML = `
                    <div style="width:410px;max-width:100%;background:${bg};color:${fg};border:1px solid ${border};border-radius:12px;padding:16px;box-shadow:0 20px 44px rgba(0,0,0,0.45);">
                        <div style="font-weight:800;font-size:14px;margin-bottom:6px;">⚠ Rewind Replay Before Existing Trades?</div>
                        <div style="font-size:12px;color:${muted};line-height:1.45;margin-bottom:12px;">
                            Target cutoff <strong>${fmtUtcClock(targetSec * 1000)} UTC</strong> is earlier than:
                            <br>• Open Replay Positions: <strong>${conf.futureOpen}</strong> · Pending: <strong>${conf.futurePending}</strong> · Closed Trades: <strong>${conf.futureClosed}</strong>
                        </div>
                        <div style="display:flex;flex-direction:column;gap:7px;">
                            <button type="button" id="tv-rr-revert" style="padding:8px 10px;border-radius:7px;border:1px solid #f59e0b;background:rgba(245,158,11,0.14);color:#f59e0b;font-weight:800;font-size:12px;cursor:pointer;text-align:left;">Revert / Close Trades After Target Date</button>
                            <button type="button" id="tv-rr-wipe" style="padding:8px 10px;border-radius:7px;border:1px solid #f23645;background:rgba(242,54,69,0.12);color:#f23645;font-weight:800;font-size:12px;cursor:pointer;text-align:left;">Clean Wipe Entire Replay Sub-Ledger</button>
                            <button type="button" id="tv-rr-cancel" style="padding:7px 10px;border-radius:7px;border:1px solid ${border};background:transparent;color:${fg};font-weight:700;font-size:12px;cursor:pointer;">Cancel Jump</button>
                        </div>
                    </div>
                `;
                document.body.appendChild(m);
                m.querySelector('#tv-rr-revert').onclick = () => { m.remove(); resolve('revert_future'); };
                m.querySelector('#tv-rr-wipe').onclick = () => { m.remove(); resolve('wipe_replay'); };
                m.querySelector('#tv-rr-cancel').onclick = () => { m.remove(); resolve(null); };
            });
        }

        _purgeSymbolDataCache(sym) {
            const clean = String(sym || '').split(':').pop().toUpperCase().trim();
            if (window._barsCache) {
                for (const k of Object.keys(window._barsCache)) {
                    if (!clean || k.toUpperCase().includes(clean)) delete window._barsCache[k];
                }
            }
            if (window._tvLastBar) {
                for (const k of Object.keys(window._tvLastBar)) {
                    if (!clean || k.toUpperCase().includes(clean)) delete window._tvLastBar[k];
                }
            }
            if (window._tvMaxChartTime) {
                for (const k of Object.keys(window._tvMaxChartTime)) {
                    if (!clean || k.toUpperCase().includes(clean)) delete window._tvMaxChartTime[k];
                }
            }
        }

        _resetChartForReplay(chart, scrollRange = false) {
            // Re-run unsubscribe + subscribe or resetData so TV drops future bars & connects to Replay bridge
            try {
                if (typeof window._tvResetCache === 'function') window._tvResetCache();
            } catch (_) {}
            try {
                if (chart && typeof chart.resetData === 'function') chart.resetData();
            } catch (_) {}
            if (scrollRange && chart && typeof chart.setVisibleRange === 'function' && this.cutoffSec > 0) {
                const span = resolutionToSec(this.chartRes) * 140;
                const from = Math.max(0, this.cutoffSec - span);
                const to = this.cutoffSec + resolutionToSec(this.chartRes) * 12;
                setTimeout(() => {
                    try { chart.setVisibleRange({ from, to }); } catch (_) {}
                }, 450);
            }
        }

        exitReplay() {
            this.pause();
            this.stopSelectBar();
            const wasSym = this.symbol;
            this.active = false;
            this.panelOpen = false;
            this.cutoffSec = 0;
            this._queue = [];
            this._lastDeliveredBarByRes.clear();
            this._purgeSymbolDataCache(wasSym);

            if (this._barEl) this._barEl.style.display = 'none';
            this._updateHeaderBtnState();

            // Restore live datafeed subscription cleanly
            const { chart } = this._getChartAndIframe();
            try {
                if (window.Datafeed && typeof window.Datafeed.subscribeBars === 'function') {
                    for (const [uid, sub] of Array.from(this.subscribers.entries())) {
                        window.Datafeed.subscribeBars(sub.symbolInfo, sub.resolution, sub.onRealtimeCallback, uid, sub.onResetCacheNeededCallback);
                    }
                }
                if (typeof window._tvResetCache === 'function') window._tvResetCache();
                if (chart && typeof chart.resetData === 'function') chart.resetData();
            } catch (_) {}
            this._notifyTradingStateChanged();
            window.FyersAPI?.showToast?.('Exited Bar Replay — restored live chart', 'info');
        }

        _notifyTradingStateChanged() {
            if (window.TradingEngine) window.TradingEngine.notifyPositionListeners();
            if (window.TradeUIInstance) {
                window.TradeUIInstance.clearAllNativeChartLines?.();
                window.TradeUIInstance.syncNativeChartLines?.();
                window.TradeUIInstance.renderOnChartWidget?.();
            }
            if (window.TVBrokerPanel) {
                window.TVBrokerPanel.renderOrPatch?.('paper', true);
                window.TVBrokerPanel.syncBadgesToDock?.();
            }
        }

        // =========================================================
        // 2. Smallest Available Timeframe Prefetch & Tick Playback
        // =========================================================
        async _prefetchQueue() {
            if (!this.active || this._fetchingQueue) return;
            if (this._queue.length >= 600) return;
            this._fetchingQueue = true;
            try {
                const startSec = Math.max(this.cutoffSec, this._queueFetchedToSec || this.cutoffSec);
                const nowSec = Math.floor(Date.now() / 1000);
                if (startSec >= nowSec) return;

                const clean = String(this.symbol || '').split(':').pop().toUpperCase().trim();
                const bars = await this._fetchFinestForwardBars(clean, startSec, nowSec);
                if (Array.isArray(bars) && bars.length > 0) {
                    const lastSeen = this._queue.length ? this._queue[this._queue.length - 1].time : (this.cutoffSec * 1000);
                    const fresh = bars.filter(b => b && b.time > lastSeen);
                    for (const fb of fresh) {
                        this._queue.push(fb);
                    }
                    this._queueFetchedToSec = Math.max(startSec + 60, Math.floor(bars[bars.length - 1].time / 1000) + 1);
                } else {
                    // Advance window if empty weekend/gap so we don't stall on Saturday
                    const chartStep = resolutionToSec(this.chartRes);
                    this._queueFetchedToSec = Math.min(nowSec, startSec + Math.max(86400 * 3, chartStep * 100));
                }
            } catch (err) {
                console.warn('[TVBarReplay] prefetch error:', err);
            } finally {
                this._fetchingQueue = false;
            }
        }

        async _fetchFinestForwardBars(clean, fromSec, nowSec) {
            const chartSec = resolutionToSec(this.chartRes);
            // Try Parquet fine tiers first if symbol has Parquet archive (supports back to 1990!)
            if (window.MT5Parquet && typeof window.MT5Parquet.queryBars === 'function') {
                const acc = window.MT5API?.getActiveAccount?.();
                const srv = (acc && acc.server) ? acc.server : 'MT5';
                const candidateTfs = [];
                if (chartSec <= 60) candidateTfs.push('1', '5', String(this.chartRes));
                else if (chartSec <= 300) candidateTfs.push('1', '5', String(this.chartRes));
                else if (chartSec < 86400) candidateTfs.push('1', '5', '15', '60', String(this.chartRes));
                else candidateTfs.push('1', '5', '60', '1D', String(this.chartRes));

                for (const tf of Array.from(new Set(candidateTfs))) {
                    const spanSec = tf === '1' ? 14 * 86400 : (tf === '5' ? 45 * 86400 : (tf === '60' ? 180 * 86400 : 365 * 5 * 86400));
                    const winTo = Math.min(nowSec, fromSec + spanSec);
                    const res = await window.MT5Parquet.queryBars(srv, clean, tf, fromSec, winTo, 12000, false);
                    if (res && Array.isArray(res.bars) && res.bars.length > 0) {
                        const filtered = res.bars.filter(b => b.time > fromSec * 1000);
                        if (filtered.length > 0) {
                            this.sourceRes = tf;
                            return filtered;
                        }
                    }
                }
            }

            // Fallback: use Datafeed.getBars on chart resolution (bypassing replay cutoff cleanly) for Fyers / Live / Other symbols
            if (window.Datafeed && typeof window.Datafeed.getBars === 'function') {
                const sub = Array.from(this.subscribers.values())[0];
                const symInfo = (sub && sub.symbolInfo) || { name: this.symbol || clean, ticker: this.symbol || clean };
                const tf = String(this.chartRes || '60');
                const spanSec = Math.max(86400 * 7, resolutionToSec(tf) * 400);
                const winTo = Math.min(nowSec, fromSec + spanSec);
                const fetched = await new Promise((resolve) => {
                    this._internalBypass = true;
                    const done = (b) => { this._internalBypass = false; resolve(b || []); };
                    window.Datafeed.getBars(symInfo, tf, { from: fromSec, to: winTo, countBack: 500, firstDataRequest: false },
                        (bars) => done(bars),
                        () => done([])
                    ).catch(() => done([]));
                });
                if (fetched.length > 0) {
                    this.sourceRes = tf;
                    return fetched.filter(b => b.time > fromSec * 1000);
                }
            }
            return [];
        }

        play() {
            if (!this.active) {
                this.openDateJumpModal();
                return;
            }
            if (this.playing) return;
            this.playing = true;
            this._renderBar();
            const scheduleNext = () => {
                if (!this.playing || !this.active) return;
                const sp = SPEED_STEPS[this.speedIdx] || SPEED_STEPS[2];
                this._playTimer = setTimeout(async () => {
                    await this.advanceSteps(sp.batch || 1);
                    if (this._queue.length < 300) this._prefetchQueue();
                    scheduleNext();
                }, sp.intervalMs);
            };
            scheduleNext();
        }

        pause() {
            this.playing = false;
            if (this._playTimer) { clearTimeout(this._playTimer); this._playTimer = null; }
            this._renderBar();
        }

        togglePlay() {
            if (this.playing) this.pause();
            else this.play();
        }

        async stepOneChartBar() {
            if (!this.active) { this.openDateJumpModal(); return; }
            this.pause();
            if (this._queue.length === 0) await this._prefetchQueue();
            if (!this._queue.length) {
                window.FyersAPI?.showToast?.('Reached latest available historical bar', 'info');
                return;
            }
            const curBucket = bucketStartMs(this.cutoffSec * 1000, this.chartRes);
            let count = 0;
            while (count < this._queue.length) {
                const nb = this._queue[count];
                count++;
                if (bucketStartMs(nb.time, this.chartRes) > curBucket && count > 1) {
                    count--; // stop right at completion of the next chart candle
                    break;
                }
            }
            await this.advanceSteps(Math.max(1, count));
        }

        async advanceSteps(n = 1) {
            if (!this.active) return;
            if (this._queue.length === 0) await this._prefetchQueue();
            if (!this._queue.length) {
                this.pause();
                window.FyersAPI?.showToast?.('End of historical replay data reached', 'info');
                return;
            }
            const count = Math.min(n, this._queue.length);
            const slice = this._queue.splice(0, count);
            for (const srcBar of slice) {
                this._applyReplayBar(srcBar);
            }
            if (window.PaperTrading && typeof window.PaperTrading.saveReplayCursor === 'function') {
                window.PaperTrading.saveReplayCursor(this.cutoffSec, this.symbol, this.chartRes);
            }
            this._renderBar();
        }

        _applyReplayBar(srcBar) {
            const barMs = Number(srcBar.time);
            this.cutoffSec = Math.floor(barMs / 1000);
            const isUp = Number(srcBar.close) >= Number(srcBar.open);
            // Generate realistic 4-point intrabar path for Paper SL/TP/pending accuracy without false ambiguity
            const pts = this.intrabarTicks
                ? (isUp ? [srcBar.open, srcBar.low, srcBar.high, srcBar.close] : [srcBar.open, srcBar.high, srcBar.low, srcBar.close])
                : [srcBar.close];

            const ui = window.TradeUIInstance;
            const spread = (ui && typeof ui._computeSyntheticSpread === 'function')
                ? ui._computeSyntheticSpread(Number(srcBar.close), this.symbol)
                : 0.0;

            for (const px of pts) {
                const numPx = Number(px);
                if (window.PaperTrading && typeof window.PaperTrading.onPriceTick === 'function') {
                    const halfS = spread / 2;
                    window.PaperTrading.onPriceTick(this.symbol, numPx - halfS, numPx + halfS, barMs);
                }
            }

            if (ui && typeof ui.onLivePriceUpdate === 'function') {
                const c = Number(srcBar.close);
                ui.onLivePriceUpdate(c, this.symbol, c, Number((c + spread).toFixed(5)));
            }

            // Emit forming/completed candle onto every active chart subscriber (main + multi-pane if any)
            for (const sub of this.subscribers.values()) {
                if (!sub || typeof sub.onRealtimeCallback !== 'function') continue;
                const clean = String(sub.symbolInfo?.name || this.symbol).split(':').pop().toUpperCase().trim();
                const res = String(sub.resolution || this.chartRes);
                const key = `${clean}_${res}`;
                const bTime = bucketStartMs(barMs, res);
                const prev = this._lastDeliveredBarByRes.get(key);
                let outBar;
                if (prev && prev.time === bTime) {
                    outBar = {
                        time: bTime,
                        open: prev.open,
                        high: Math.max(prev.high, Number(srcBar.high)),
                        low: Math.min(prev.low, Number(srcBar.low)),
                        close: Number(srcBar.close),
                        volume: Number(prev.volume || 0) + Number(srcBar.volume || 0)
                    };
                } else {
                    outBar = {
                        time: bTime,
                        open: Number(srcBar.open),
                        high: Number(srcBar.high),
                        low: Number(srcBar.low),
                        close: Number(srcBar.close),
                        volume: Number(srcBar.volume || 1)
                    };
                }
                this._lastDeliveredBarByRes.set(key, outBar);
                try { sub.onRealtimeCallback(outBar); } catch (_) {}
            }
        }

        // =========================================================
        // 3. Date Jump Modal & Floating Control Bar UI
        // =========================================================
        openDateJumpModal() {
            const ex = document.getElementById('tv-replay-date-modal');
            if (ex) ex.remove();
            const { isDark } = this.getTheme();
            const bg = isDark ? '#131722' : '#ffffff';
            const cardBg = isDark ? '#1e222d' : '#f8fafc';
            const border = isDark ? '#2a2e39' : '#d1d5db';
            const fg = isDark ? '#e5e7eb' : '#131722';
            const muted = isDark ? '#9ca3af' : '#64748b';

            const defMs = this.active && this.cutoffSec > 0 ? this.cutoffSec * 1000 : (Date.now() - 30 * 86400 * 1000);
            const dObj = new Date(defMs);
            const p = (n) => String(n).padStart(2, '0');
            const defIso = `${dObj.getUTCFullYear()}-${p(dObj.getUTCMonth() + 1)}-${p(dObj.getUTCDate())}T${p(dObj.getUTCHours())}:${p(dObj.getUTCMinutes())}`;

            const presets = [
                ['1990', '1990-01-02T00:00'],
                ['2000', '2000-01-03T00:00'],
                ['2008', '2008-01-02T00:00'],
                ['2015', '2015-01-02T00:00'],
                ['2020', '2020-03-02T00:00'],
                ['1Y Ago', Math.floor((Date.now() - 365 * 86400 * 1000) / 1000)],
                ['6M Ago', Math.floor((Date.now() - 180 * 86400 * 1000) / 1000)],
                ['1M Ago', Math.floor((Date.now() - 30 * 86400 * 1000) / 1000)],
                ['1W Ago', Math.floor((Date.now() - 7 * 86400 * 1000) / 1000)]
            ];

            // Saved account cursor if Paper account has an active backtest
            let savedCursorHtml = '';
            try {
                if (window.PaperTrading && window.PaperTrading.isTabPaperMode && window.PaperTrading.isTabPaperMode()) {
                    const acc = window.PaperTrading.getAccountById();
                    const sc = window.PaperTrading.getActiveScope(acc.id);
                    const hot = window.PaperTrading._ensureScopeHot(acc.id, sc);
                    if (hot && hot.replayCursorSec > 0) {
                        savedCursorHtml = `
                            <button type="button" id="tv-rd-resume" style="width:100%;padding:8px;border-radius:7px;border:1px solid #7c3aed;background:rgba(124,58,237,0.14);color:#a78bfa;font-weight:800;font-size:12px;cursor:pointer;margin-bottom:10px;">
                                ▶ Resume "${escHtml(acc.name)}" at ${fmtUtcClock(hot.replayCursorSec * 1000)} UTC
                            </button>
                        `;
                    }
                }
            } catch (_) {}

            const m = document.createElement('div');
            m.id = 'tv-replay-date-modal';
            m.style.cssText = 'position:fixed;inset:0;z-index:100096;background:rgba(0,0,0,0.55);display:flex;align-items:center;justify-content:center;padding:12px;font-family:-apple-system,BlinkMacSystemFont,"Trebuchet MS",Roboto,sans-serif;';
            m.onclick = (e) => { if (e.target === m) m.remove(); };
            m.innerHTML = `
                <div style="width:390px;max-width:100%;background:${bg};color:${fg};border:1px solid ${border};border-radius:12px;padding:15px;box-shadow:0 20px 44px rgba(0,0,0,0.45);">
                    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;padding-bottom:8px;border-bottom:1px solid ${border};">
                        <span style="font-weight:800;font-size:13.5px;">📅 Jump Bar Replay Date (UTC)</span>
                        <button type="button" id="tv-rd-x" style="background:none;border:none;color:${muted};font-size:15px;cursor:pointer;">✕</button>
                    </div>
                    ${savedCursorHtml}
                    <label style="display:block;font-size:10.5px;color:${muted};font-weight:700;margin-bottom:4px;">Select Exact Date & Time (UTC)</label>
                    <input id="tv-rd-input" type="datetime-local" value="${defIso}" min="1970-01-01T00:00" style="width:100%;box-sizing:border-box;padding:8px 10px;border-radius:7px;border:1px solid ${border};background:${cardBg};color:${fg};font-size:12.5px;margin-bottom:10px;">
                    <div style="font-size:10.5px;color:${muted};font-weight:700;margin-bottom:5px;">Quick Historical Presets</div>
                    <div style="display:flex;flex-wrap:wrap;gap:5px;margin-bottom:14px;">
                        ${presets.map(([lbl, val], idx) => `<button type="button" class="tv-rd-pre" data-idx="${idx}" style="padding:4px 8px;border-radius:5px;border:1px solid ${border};background:${cardBg};color:${fg};font-size:11px;font-weight:700;cursor:pointer;">${lbl}</button>`).join('')}
                    </div>
                    <div style="display:flex;justify-content:flex-end;gap:8px;">
                        <button type="button" id="tv-rd-cancel" style="padding:7px 12px;border-radius:6px;border:1px solid ${border};background:transparent;color:${fg};font-size:12px;font-weight:700;cursor:pointer;">Cancel</button>
                        <button type="button" id="tv-rd-go" style="padding:7px 14px;border-radius:6px;border:none;background:#2962ff;color:#fff;font-size:12px;font-weight:800;cursor:pointer;">Start Replay Here</button>
                    </div>
                </div>
            `;
            document.body.appendChild(m);
            m.querySelector('#tv-rd-x').onclick = () => m.remove();
            m.querySelector('#tv-rd-cancel').onclick = () => m.remove();
            const resumeBtn = m.querySelector('#tv-rd-resume');
            if (resumeBtn) {
                resumeBtn.onclick = async () => {
                    const acc = window.PaperTrading.getAccountById();
                    const sc = window.PaperTrading.getActiveScope(acc.id);
                    const hot = window.PaperTrading._ensureScopeHot(acc.id, sc);
                    m.remove();
                    await this.jumpToTimestamp(hot.replayCursorSec, true);
                };
            }
            m.querySelectorAll('.tv-rd-pre').forEach(b => {
                b.onclick = async () => {
                    const item = presets[Number(b.getAttribute('data-idx'))];
                    const sec = typeof item[1] === 'number' ? item[1] : Math.floor(Date.parse(item[1] + ':00Z') / 1000);
                    m.remove();
                    await this.jumpToTimestamp(sec, true);
                };
            });
            m.querySelector('#tv-rd-go').onclick = async () => {
                const raw = m.querySelector('#tv-rd-input').value;
                if (!raw) return;
                const sec = Math.floor(Date.parse(raw.endsWith('Z') ? raw : (raw + ':00Z')) / 1000);
                if (!Number.isFinite(sec) || sec <= 0) return;
                m.remove();
                await this.jumpToTimestamp(sec, true);
            };
        }

        _renderBar() {
            if (!this.panelOpen) {
                if (this._barEl) this._barEl.style.display = 'none';
                return;
            }
            if (!this._barEl) {
                const el = document.createElement('div');
                el.id = 'tv-bar-replay-toolbar';
                document.body.appendChild(el);
                this._barEl = el;
            }
            const { isDark } = this.getTheme();
            const bg = isDark ? 'rgba(24,28,38,0.96)' : 'rgba(255,255,255,0.96)';
            const border = this.active ? '#2962ff' : (isDark ? 'rgba(255,255,255,0.16)' : 'rgba(15,23,42,0.15)');
            const fg = isDark ? '#e5e7eb' : '#131722';
            const muted = isDark ? '#9ca3af' : '#64748b';
            const btnBg = isDark ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.05)';
            const sp = SPEED_STEPS[this.speedIdx] || SPEED_STEPS[2];

            const isPaper = Boolean(window.TradingEngine && window.TradingEngine.getActiveBrokerKey(this.symbol) === 'paper');
            const repAllowed = isPaper && Boolean(window.PaperTrading && window.PaperTrading.canTradeReplay().ok);
            let modePill = `<span style="padding:2px 6px;border-radius:4px;background:rgba(245,158,11,0.14);color:#f59e0b;font-size:9.5px;font-weight:800;">STUDY ONLY</span>`;
            if (isPaper && repAllowed) {
                modePill = `<span style="padding:2px 6px;border-radius:4px;background:rgba(124,58,237,0.20);color:${isDark ? '#c4b5fd' : '#6d28d9'};font-size:9.5px;font-weight:800;">PAPER REPLAY (${this.sourceRes}→${this.chartRes})</span>`;
            } else if (isPaper && !repAllowed) {
                modePill = `<span style="padding:2px 6px;border-radius:4px;background:rgba(242,54,69,0.14);color:#f23645;font-size:9.5px;font-weight:800;">FWD-ONLY LOCKED</span>`;
            }

            this._barEl.style.cssText = `
                position:fixed;bottom:54px;left:50%;transform:translateX(-50%);z-index:100040;
                display:flex;align-items:center;gap:6px;flex-wrap:wrap;max-width:calc(100vw - 20px);
                padding:5px 9px;border-radius:10px;border:1px solid ${border};background:${bg};color:${fg};
                box-shadow:0 8px 24px rgba(0,0,0,0.28);font-family:-apple-system,BlinkMacSystemFont,"Trebuchet MS",Roboto,sans-serif;font-size:11.5px;
                backdrop-filter:blur(8px);
            `;
            const bStyle = `height:26px;padding:0 8px;border-radius:6px;border:1px solid ${isDark ? 'rgba(255,255,255,0.12)' : 'rgba(15,23,42,0.12)'};background:${btnBg};color:${fg};font-size:11px;font-weight:700;cursor:pointer;display:inline-flex;align-items:center;gap:4px;white-space:nowrap;`;

            this._barEl.innerHTML = `
                ${modePill}
                <button type="button" id="tv-rp-cut" style="${bStyle}${this.selectingBar ? 'background:#2962ff;color:#fff;border-color:#2962ff;' : ''}" title="Click a candle on chart to cut">${this.selectingBar ? '✂ Click Candle…' : '✂ Select Bar'}</button>
                <button type="button" id="tv-rp-date" style="${bStyle}" title="Jump to any historical date (1990 -> now)">📅 ${this.active ? fmtUtcClock(this.cutoffSec * 1000) : 'Date'}</button>
                <button type="button" id="tv-rp-play" style="${bStyle}background:${this.playing ? '#f59e0b' : '#2962ff'};color:#fff;border-color:transparent;" ${this.active ? '' : 'title="Choose date first"'}>${this.playing ? '⏸ Pause' : '▶ Play'}</button>
                <button type="button" id="tv-rp-step" style="${bStyle}" ${this.active ? '' : 'disabled'} title="Advance 1 chart candle">⏭ Step</button>
                <button type="button" id="tv-rp-speed" style="${bStyle}" title="Cycle replay speed">${sp.label}</button>
                <button type="button" id="tv-rp-exit" style="height:26px;width:26px;border-radius:6px;border:none;background:transparent;color:${muted};font-size:13px;font-weight:800;cursor:pointer;" title="Exit Bar Replay">✕</button>
            `;

            this._barEl.querySelector('#tv-rp-cut').onclick = () => {
                if (this.selectingBar) this.stopSelectBar();
                else this.startSelectBar();
            };
            this._barEl.querySelector('#tv-rp-date').onclick = () => this.openDateJumpModal();
            this._barEl.querySelector('#tv-rp-play').onclick = () => this.togglePlay();
            this._barEl.querySelector('#tv-rp-step').onclick = () => this.stepOneChartBar();
            this._barEl.querySelector('#tv-rp-speed').onclick = () => {
                this.speedIdx = (this.speedIdx + 1) % SPEED_STEPS.length;
                if (this.playing) { this.pause(); this.play(); }
                else this._renderBar();
            };
            this._barEl.querySelector('#tv-rp-exit').onclick = () => this.closePanel();
        }
    }

    window.TVBarReplay = new BarReplayController();
    // Respect HUD auto-hide class on mobile when scrolling / drawing tools active
    const syncReplayHudStyle = () => {
        if (document.getElementById('tv-bar-replay-hud-css')) return;
        const st = document.createElement('style');
        st.id = 'tv-bar-replay-hud-css';
        st.textContent = `body.tv-hud-hidden #tv-bar-replay-toolbar, body.tv-drawing-active #tv-bar-replay-toolbar { opacity: 0 !important; pointer-events: none !important; transition: opacity .15s ease; }`;
        document.head.appendChild(st);
    };
    syncReplayHudStyle();

    // Try immediate header button injection if headerReady already fired
    if (window.tvWidget && typeof window.tvWidget.headerReady === 'function') {
        window.tvWidget.headerReady().then(() => {
            const iframe = document.querySelector('#tv_chart_container iframe') || document.querySelector('iframe[id^="tradingview_"]');
            const iframeDoc = iframe && (iframe.contentDocument || (iframe.contentWindow && iframe.contentWindow.document));
            const targetEl = window.__tvResolveHeaderToolbarTarget ? window.__tvResolveHeaderToolbarTarget(iframeDoc) : null;
            if (targetEl && iframeDoc) window.TVBarReplay.injectButton(targetEl, iframeDoc);
        }).catch(() => {});
    }
})(window);
