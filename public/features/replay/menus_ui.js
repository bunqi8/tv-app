/**
 * Bar Replay Popover Menus, Native Tooltips & Pace Slider Config Mixin
 */
(function (window) {
    'use strict';

    window.TVReplayMixins = window.TVReplayMixins || [];
    window.TVReplayMixins.push(function installMenusMixin(proto) {
        const M = window.TVReplayMath;
        const {
            SPEED_STEPS,
            MAX_REPLAY_SPEED,
            MIN_REPLAY_SPEED,
            MIN_SLIDER_BARS_PER_SEC,
            MAX_SLIDER_BARS_PER_SEC,
            SVG,
            escHtml,
            cleanSymName,
            resolutionToSec,
            formatCompactBarPace
        } = M;

        Object.assign(proto, {
            _closeMenus() {
                const hadMenu = Boolean(this.openMenu);
                this.openMenu = null;
                if (this._menuEl) { try { this._menuEl.remove(); } catch (_) {} this._menuEl = null; }
                if (this._outsideMenuClick) {
                    document.removeEventListener('mousedown', this._outsideMenuClick, true);
                    this._outsideMenuClick = null;
                }
                if (hadMenu && this.panelOpen) this._syncBarState();
            },

            _hideBarTooltip() {
                if (this._tipTimer) { clearTimeout(this._tipTimer); this._tipTimer = null; }
                this._tipOwner = null;
                if (this._tipEl) this._tipEl.style.display = 'none';
            },

            _showBarTooltip(el) {
                const msg = el && el.getAttribute ? (el.getAttribute('data-tooltip') || '') : '';
                if (!msg || !el.isConnected) { this._hideBarTooltip(); return; }
                const { isDark } = this.getTheme();
                if (!this._tipEl) {
                    const tip = document.createElement('div');
                    tip.id = 'tv-rp-common-tooltip';
                    tip.setAttribute('role', 'tooltip');
                    document.body.appendChild(tip);
                    this._tipEl = tip;
                }
                const tip = this._tipEl;
                const bg = isDark ? '#363a45' : '#2e323d';
                tip.style.cssText = `position:fixed;left:0px;top:0px;visibility:hidden;z-index:100095;pointer-events:none;font-family:-apple-system,BlinkMacSystemFont,"Trebuchet MS",Roboto,Ubuntu,sans-serif;font-size:13px;line-height:18px;font-weight:400;color:#f0f3fa;display:inline-flex;flex-direction:column;align-items:center;opacity:1;transition:opacity 80ms linear;`;
                tip.innerHTML = `<div style="background:${bg};color:#f0f3fa;padding:4px 10px;border-radius:3px;box-shadow:0 2px 6px rgba(0,0,0,0.28);white-space:nowrap;">${escHtml(msg)}</div><div style="width:0;height:0;border-left:5px solid transparent;border-right:5px solid transparent;border-top:4px solid ${bg};margin-top:-0.5px;"></div>`;
                const tr = el.getBoundingClientRect();
                const rr = tip.getBoundingClientRect();
                const left = Math.round(Math.min(Math.max(8, tr.left + tr.width / 2 - rr.width / 2), Math.max(8, window.innerWidth - rr.width - 8)));
                const top = Math.round(Math.max(8, tr.top - rr.height - 4));
                tip.style.left = left + 'px';
                tip.style.top = top + 'px';
                tip.style.visibility = 'visible';
            },

            _bindBarTooltips() {
                if (!this._barEl || this._barEl.__tvRpTipsBound) return;
                this._barEl.__tvRpTipsBound = true;
                this._barEl.addEventListener('pointerenter', () => {
                    this._barPointerInside = true;
                });
                this._barEl.addEventListener('pointerleave', () => {
                    this._barPointerInside = false;
                    this._playPosLockUntil = 0;
                    if (this._barAnchorOffsetPx) {
                        this._barAnchorOffsetPx = 0;
                        this._syncBarPosition();
                    }
                });
                this._barEl.addEventListener('pointerover', (e) => {
                    if (!e || e.pointerType === 'touch') return;
                    const btn = e.target && e.target.closest ? e.target.closest('[data-tooltip]') : null;
                    if (!btn || btn.disabled) return;
                    if (this._tipOwner === btn) return;
                    const hadTipOpen = Boolean(this._tipEl && this._tipEl.style.display !== 'none');
                    if (this._tipTimer) { clearTimeout(this._tipTimer); this._tipTimer = null; }
                    this._tipOwner = btn;
                    if (hadTipOpen) {
                        this._showBarTooltip(btn);
                    } else {
                        this._tipTimer = setTimeout(() => {
                            this._tipTimer = null;
                            if (this._tipOwner === btn && !this.openMenu) this._showBarTooltip(btn);
                        }, 300);
                    }
                });
                this._barEl.addEventListener('pointerout', (e) => {
                    if (!this._tipOwner) return;
                    if (e.relatedTarget && this._tipOwner.contains(e.relatedTarget)) return;
                    const fromBtn = e.target && e.target.closest ? e.target.closest('[data-tooltip]') : null;
                    if (fromBtn === this._tipOwner) this._hideBarTooltip();
                });
                this._barEl.addEventListener('pointerdown', () => this._hideBarTooltip());
            },

            getEligiblePaperAccounts() {
                const pt = window.PaperTrading;
                if (!pt || typeof pt.getAccounts !== 'function') return { eligible: [], hiddenCount: 0, symbol: '', allCount: 0 };
                const sym = String(this.symbol || window.TradingEngine?.getActiveSymbol?.() || window._tvCurrentSymbol || '').trim();
                const all = pt.getAccounts() || [];
                const eligible = [];
                for (const acc of all) {
                    if (!acc || !acc.id) continue;
                    if (typeof pt.isAccountEligibleForChart === 'function') {
                        if (pt.isAccountEligibleForChart(acc.id, { symbol: sym, replayActive: true }).ok) eligible.push(acc);
                        continue;
                    }
                    const rep = typeof pt.canTradeReplay === 'function' ? pt.canTradeReplay(acc.id) : { ok: true };
                    const symRes = (!sym || typeof pt.canTradeSymbol !== 'function') ? { ok: true } : pt.canTradeSymbol(sym, acc.id);
                    if (rep && rep.ok && symRes && symRes.ok) eligible.push(acc);
                }
                return { eligible, hiddenCount: Math.max(0, all.length - eligible.length), symbol: sym, allCount: all.length };
            },

            _getSliderPaceConfig(plan = null) {
                const p = plan || this._getEffectivePlaybackPlan();
                const tfMult = (p && Number.isFinite(p.tfMult) && p.tfMult > 0) ? p.tfMult : 1;
                const effNow = (p && Number.isFinite(p.effectiveRate) && p.effectiveRate > 0) ? p.effectiveRate : 1;
                const curSecPerBar = (p && Number.isFinite(p.secPerBar) && p.secPerBar > 0) ? p.secPerBar : (1 / effNow);
                const ticksPerBar = Math.max(0.01, curSecPerBar * effNow);
                const minRateX = Math.max(MIN_REPLAY_SPEED, Math.min(MAX_REPLAY_SPEED, (ticksPerBar * MIN_SLIDER_BARS_PER_SEC) / tfMult));
                const maxRateX = Math.max(minRateX * 1.05, Math.min(MAX_REPLAY_SPEED, (ticksPerBar * MAX_SLIDER_BARS_PER_SEC) / tfMult));
                const bounds = { minRateX, maxRateX };
                const minBps = (minRateX * tfMult) / ticksPerBar;
                const maxBps = (maxRateX * tfMult) / ticksPerBar;
                const logSpanRatio = Math.max(1.05, maxBps / minBps);
                const loCut = minBps * Math.pow(logSpanRatio, 0.12);
                const hiCut = maxBps * Math.pow(logSpanRatio, -0.16);
                const interiorBps = [0.3, 1, 3, 10, 50].filter(b => b >= loCut && b <= hiCut);
                const bpsStops = [minBps, ...interiorBps, maxBps];
                const stops = bpsStops.map(b => {
                    const rx = Math.max(MIN_REPLAY_SPEED, Math.min(MAX_REPLAY_SPEED, (b * ticksPerBar) / tfMult));
                    const roundRx = rx < 1 ? Number(rx.toFixed(1)) : (rx < 20 ? Number(rx.toFixed(1).replace(/\.0$/, '')) : Math.round(rx));
                    return { bps: b, rateX: roundRx };
                });
                return { tfMult, ticksPerBar, bounds, minBps, maxBps, stops };
            },

            _formatCompactBarPace(sec, verbose = false) {
                return formatCompactBarPace(sec, verbose);
            },

            _openPopoverMenu(kind, anchorEl) {
                if (this.openMenu === kind) { this._closeMenus(); return; }
                this._closeMenus();
                this._hideBarTooltip();
                this.openMenu = kind;
                this._syncBarState();
                const liveAnchor = (anchorEl && anchorEl.isConnected)
                    ? anchorEl
                    : (this._barEl && anchorEl && anchorEl.id ? this._barEl.querySelector('#' + anchorEl.id) : anchorEl);
                if (!liveAnchor || !liveAnchor.isConnected) return;

                const { isDark } = this.getTheme();
                const bg = isDark ? '#1e222d' : '#ffffff';
                const hoverBg = isDark ? '#2a2e39' : '#f0f3fa';
                const activeBg = isDark ? '#2962ff' : '#2e2e2e';
                const border = isDark ? '#2a2e39' : '#e0e3eb';
                const fg = isDark ? '#d1d4dc' : '#131722';
                const muted = '#787b86';

                const menu = document.createElement('div');
                menu.id = 'tv-replay-popup-menu';
                const rect = liveAnchor.getBoundingClientRect();
                const estW = kind === 'time_travel' ? 364 : (kind === 'paper_acc' ? 276 : (kind === 'speed' ? 376 : (kind === 'start_point' ? 216 : 168)));
                const clampedW = Math.min(estW, Math.max(240, window.innerWidth - 16));
                const isFixedCard = kind === 'speed';
                const scrollThumb = isDark ? 'rgba(178,181,190,0.32)' : 'rgba(120,123,134,0.32)';
                menu.style.cssText = `
                    position:fixed;left:${Math.max(8, Math.min(window.innerWidth - clampedW - 8, Math.round(rect.left)))}px;
                    bottom:${Math.max(46, Math.round(window.innerHeight - rect.top + 6))}px;
                    ${isFixedCard ? `width:${estW}px;min-width:${Math.min(estW, 300)}px;max-width:calc(100vw - 16px);overflow:hidden;display:flex;flex-direction:column;` : `min-width:${estW}px;max-width:min(350px,calc(100vw - 16px));overflow-y:auto;overflow-x:hidden;`}
                    max-height:${isFixedCard ? 'min(560px,80vh)' : 'min(410px,68vh)'};box-sizing:border-box;
                    scrollbar-width:thin;scrollbar-color:${scrollThumb} transparent;
                    background:${bg};color:${fg};border:1px solid ${border};border-radius:8px;
                    padding:6px;box-shadow:0 8px 28px rgba(0,0,0,0.22);z-index:100090;
                    font-family:-apple-system,BlinkMacSystemFont,"Trebuchet MS",Roboto,sans-serif;font-size:13px;
                `;

                const rowCss = `width:100%;display:flex;align-items:center;border:none;border-radius:6px;cursor:pointer;text-align:left;font-family:inherit;font-size:13.5px;font-weight:400;transition:background-color 60ms ease,color 60ms ease;box-sizing:border-box;`;
                if (kind === 'start_point') {
                    const startOpts = [
                        { act: 'bar',    label: 'Bar',                  svg: SVG.selectBar },
                        { act: 'date',   label: 'Date...',              svg: SVG.dateCalendar },
                        { act: 'first',  label: 'First available date', svg: SVG.firstDate },
                        { act: 'random', label: 'Random bar',           svg: SVG.randomBar }
                    ];
                    const switchOnBg = isDark ? '#2962ff' : '#131722';
                    const switchOffBg = isDark ? '#434651' : '#b2b5be';
                    menu.innerHTML = `
                        <style>
                            #tv-replay-popup-menu .tv-rm-item { background:transparent; color:${fg}; padding:6px 10px; gap:8px; }
                            #tv-replay-popup-menu .tv-rm-item:hover:not(.tv-rm-act) { background:${hoverBg}; }
                            #tv-replay-popup-menu .tv-rm-item.tv-rm-act { background:${activeBg}; color:#ffffff; }
                            #tv-replay-popup-menu .tv-rm-item.tv-rm-act .tv-rm-sub { color:rgba(255,255,255,0.82); }
                            #tv-replay-popup-menu .tv-rm-ico { width:24px; height:24px; display:inline-flex; align-items:center; justify-content:center; flex-shrink:0; }
                            #tv-replay-popup-menu .tv-rm-ico svg { width:22px; height:22px; display:block; }
                            #tv-replay-popup-menu .tv-rm-switch-row {
                                width:100%;display:flex;align-items:center;justify-content:space-between;gap:12px;
                                padding:7px 10px;border:none;border-radius:6px;background:transparent;color:${fg};
                                cursor:pointer;text-align:left;font-family:inherit;font-size:13.5px;font-weight:400;box-sizing:border-box;
                                transition:background-color 60ms ease;
                            }
                            #tv-replay-popup-menu .tv-rm-switch-row:hover { background:${hoverBg}; }
                            #tv-replay-popup-menu .tv-rm-sw-track {
                                position:relative;display:inline-block;width:34px;height:20px;border-radius:999px;flex-shrink:0;
                                background:${switchOffBg};transition:background-color 140ms ease;
                            }
                            #tv-replay-popup-menu .tv-rm-switch-row[aria-checked="true"] .tv-rm-sw-track { background:${switchOnBg}; }
                            #tv-replay-popup-menu .tv-rm-sw-knob {
                                position:absolute;top:3px;left:3px;width:14px;height:14px;border-radius:50%;background:#ffffff;
                                box-shadow:0 1px 2px rgba(0,0,0,0.28);transition:transform 140ms ease;
                            }
                            #tv-replay-popup-menu .tv-rm-switch-row[aria-checked="true"] .tv-rm-sw-knob { transform:translateX(14px); }
                        </style>
                        <div style="padding:4px 10px 6px;font-size:11px;font-weight:500;letter-spacing:0.4px;color:${muted};">SELECT STARTING POINT</div>
                        ${startOpts.map(o => `<button type="button" class="tv-rm-item${this.startMode === o.act ? ' tv-rm-act' : ''}" data-act="${o.act}" style="${rowCss}"><span class="tv-rm-ico">${o.svg}</span><span>${o.label}</span></button>`).join('')}
                        <div style="height:1px;background:${border};margin:6px 4px;"></div>
                        <button type="button" id="tv-rm-keepview" class="tv-rm-switch-row" role="switch" aria-checked="${this.keepViewport ? 'true' : 'false'}">
                            <span>Maintain chart view</span>
                            <span class="tv-rm-sw-track" aria-hidden="true"><span class="tv-rm-sw-knob"></span></span>
                        </button>
                        <button type="button" id="tv-rm-pausescroll" class="tv-rm-switch-row" role="switch" aria-checked="${this.pauseOnScroll ? 'true' : 'false'}">
                            <span>Pause on scroll</span>
                            <span class="tv-rm-sw-track" aria-hidden="true"><span class="tv-rm-sw-knob"></span></span>
                        </button>
                    `;
                } else if (kind === 'speed') {
                    menu.innerHTML = window.TVReplaySpeedMenuUI.buildSpeedPopoverHtml(this, {
                        isDark, bg, hoverBg, activeBg, border, fg, muted, scrollThumb, rowCss
                    });
                } else if (kind === 'chart_tf') {
                    const tfOpts = this.getChartTfOptions();
                    const curSec = resolutionToSec(this.chartRes || '60');
                    menu.innerHTML = `
                        <style>
                            #tv-replay-popup-menu .tv-rm-item { background:transparent; color:${fg}; padding:6px 10px; justify-content:space-between; gap:14px; }
                            #tv-replay-popup-menu .tv-rm-item:hover:not(.tv-rm-act) { background:${hoverBg}; }
                            #tv-replay-popup-menu .tv-rm-item.tv-rm-act { background:${activeBg}; color:#ffffff; }
                            #tv-replay-popup-menu .tv-rm-sub { color:${muted}; font-size:11.5px; }
                            #tv-replay-popup-menu .tv-rm-item.tv-rm-act .tv-rm-sub { color:rgba(255,255,255,0.82); }
                        </style>
                        <div style="padding:4px 10px 6px;font-size:11px;font-weight:500;letter-spacing:0.4px;color:${muted};">CHART TIMEFRAME</div>
                        ${tfOpts.map((o) => {
                            const isCur = o.sec === curSec;
                            return `<button type="button" class="tv-rm-item${isCur ? ' tv-rm-act' : ''}" data-ctf="${escHtml(o.val)}" style="${rowCss}"><span>${escHtml(o.label)}</span>${isCur ? '<span class="tv-rm-sub">Active</span>' : ''}</button>`;
                        }).join('')}
                    `;
                } else if (kind === 'paper_acc') {
                    const pt = window.PaperTrading;
                    const { eligible, hiddenCount, symbol } = this.getEligiblePaperAccounts();
                    const isPaper = Boolean(pt && pt.isTabPaperMode && pt.isTabPaperMode()) || Boolean(window.TradingEngine && window.TradingEngine.getActiveBrokerKey(symbol) === 'paper');
                    const curId = (pt && pt.getTabAccountId) ? pt.getTabAccountId() : '';
                    const symShort = symbol ? (symbol.includes(':') ? symbol.split(':').pop() : symbol) : 'Chart';
                    menu.innerHTML = `
                        <style>
                            #tv-replay-popup-menu .tv-rm-item { background:transparent; color:${fg}; padding:7px 10px; justify-content:space-between; gap:12px; }
                            #tv-replay-popup-menu .tv-rm-item:hover:not(.tv-rm-act) { background:${hoverBg}; }
                            #tv-replay-popup-menu .tv-rm-item.tv-rm-act { background:#2962ff; color:#ffffff; }
                            #tv-replay-popup-menu .tv-rm-sub { color:${muted}; font-size:11px; white-space:nowrap; }
                            #tv-replay-popup-menu .tv-rm-item.tv-rm-act .tv-rm-sub { color:rgba(255,255,255,0.84); }
                        </style>
                        <div style="padding:4px 10px 6px;display:flex;justify-content:space-between;align-items:center;gap:8px;">
                            <span style="font-size:11px;font-weight:600;letter-spacing:0.4px;color:${muted};">PAPER REPLAY ACCOUNTS</span>
                            <span style="font-size:10px;font-weight:600;color:#2962ff;max-width:110px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escHtml(symShort)}</span>
                        </div>
                        ${eligible.length === 0 ? `<div style="padding:8px 10px;font-size:12px;color:${muted};line-height:1.4;">No existing Paper account qualifies for <b>${escHtml(symShort)}</b> in Replay. Create one below.</div>` : ''}
                        ${eligible.map((acc) => {
                            const isCur = isPaper && curId === acc.id;
                            const permTxt = acc.replayPermission === 'replay_dedicated' ? 'Replay' : 'Isolated';
                            const scopeTxt = acc.tickerMode === 'whitelist' ? ' · Ticker' : '';
                            const bindTxt = acc.brokerBindMode === 'strict_broker_server' ? ` · 🔒 ${acc.boundServer || acc.boundBrokerKey || ''}` : '';
                            const sub = `${acc.currency || 'USD'} · ${permTxt}${scopeTxt}${bindTxt}`;
                            return `<button type="button" class="tv-rm-item${isCur ? ' tv-rm-act' : ''}" data-pacc="${escHtml(acc.id)}" style="${rowCss}"><span style="font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:150px;">${escHtml(acc.name)}</span><span class="tv-rm-sub">${escHtml(sub)}</span></button>`;
                        }).join('')}
                        ${hiddenCount > 0 ? `<div style="padding:4px 10px 2px;font-size:10.5px;color:${muted};">${hiddenCount} account${hiddenCount > 1 ? 's' : ''} hidden by Replay / symbol criteria</div>` : ''}
                        <div style="height:1px;background:${border};margin:6px 4px;"></div>
                        <button type="button" class="tv-rm-item" data-pact="new_paper" style="${rowCss}color:#2962ff;font-weight:600;"><span>+ New Paper Account</span><span class="tv-rm-sub">Replay</span></button>
                        ${isPaper ? `<button type="button" class="tv-rm-item" data-pact="exit_paper" style="${rowCss}color:#f23645;font-weight:600;"><span>Exit Paper Mode</span><span class="tv-rm-sub">Live</span></button>` : ''}
                    `;
                } else if (kind === 'time_travel') {
                    const pt = window.PaperTrading;
                    const sym = String(this.symbol || window.TradingEngine?.getActiveSymbol?.() || window._tvCurrentSymbol || '').trim();
                    const symShort = cleanSymName(sym) || 'Ticker';
                    const queue = (pt && typeof pt.getQueuedFutureOrders === 'function') ? pt.getQueuedFutureOrders(sym) : [];
                    const nextEta = queue.length > 0 ? this.getQueuedActionEta(queue[0].ts, sym) : null;
                    menu.innerHTML = `
                        <style>
                            #tv-replay-popup-menu .tv-rm-item { background:transparent; color:${fg}; padding:6px 10px; justify-content:space-between; gap:10px; }
                            #tv-replay-popup-menu .tv-rm-item:hover { background:${hoverBg}; }
                            #tv-replay-popup-menu .tv-tt-row { display:flex;align-items:center;justify-content:space-between;gap:6px;padding:6px 8px;border-radius:6px;background:${isDark ? 'rgba(245,158,11,0.08)' : 'rgba(245,158,11,0.06)'};border:1px solid rgba(245,158,11,0.28);margin-bottom:5px; }
                            #tv-replay-popup-menu .tv-tt-ff { all:unset;height:22px;padding:0 7px;display:inline-flex;align-items:center;gap:3px;border-radius:4px;cursor:pointer;font-size:10.5px;font-weight:700;color:#2962ff;background:rgba(41,98,255,0.12);border:1px solid rgba(41,98,255,0.32);flex-shrink:0;transition:background-color 80ms ease; }
                            #tv-replay-popup-menu .tv-tt-ff:hover { background:rgba(41,98,255,0.22); }
                            #tv-replay-popup-menu .tv-tt-del { all:unset;width:22px;height:22px;display:inline-flex;align-items:center;justify-content:center;border-radius:4px;cursor:pointer;color:${muted};font-size:12px;flex-shrink:0; }
                            #tv-replay-popup-menu .tv-tt-del:hover { background:rgba(242,54,69,0.16);color:#f23645; }
                        </style>
                        <div style="padding:4px 8px 4px;display:flex;justify-content:space-between;align-items:center;gap:8px;">
                            <span style="font-size:11px;font-weight:700;letter-spacing:0.35px;color:#f59e0b;">⏳ TIME-TRAVELLING · ${escHtml(symShort)}</span>
                            <span style="font-size:10.5px;font-weight:700;color:${muted};font-variant-numeric:tabular-nums;">${queue.length} queued</span>
                        </div>
                        ${nextEta ? `<div style="margin:0 6px 6px;padding:5px 8px;border-radius:6px;background:${isDark ? 'rgba(41,98,255,0.10)' : 'rgba(41,98,255,0.07)'};border:1px solid rgba(41,98,255,0.28);display:flex;align-items:center;justify-content:space-between;gap:8px;">
                            <span style="font-size:10.5px;font-weight:700;color:${isDark ? '#93c5fd' : '#1d4ed8'};font-variant-numeric:tabular-nums;">Next in ${escHtml(nextEta.barsText)} · ${escHtml(nextEta.dhmText)}</span>
                            <button type="button" class="tv-tt-ff" data-tt-ff="${escHtml(queue[0].id)}" title="Fast-forward replay instantly to next queued order">⏩ Next</button>
                        </div>` : `<div style="padding:0 8px 6px;font-size:11px;color:${muted};line-height:1.35;">Past orders below auto-execute at their timestamps and add/net onto new trades you place.</div>`}
                        ${queue.length === 0 ? `<div style="padding:10px 8px;font-size:12px;color:${muted};">No queued future orders for ${escHtml(symShort)}.</div>` : ''}
                        ${queue.map((a) => {
                            const rowEta = this.getQueuedActionEta(a.ts, sym);
                            return `
                            <div class="tv-tt-row">
                                <div style="min-width:0;flex:1;">
                                    <div style="font-size:11.5px;font-weight:700;color:${fg};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escHtml(a.label)}</div>
                                    <div style="font-size:10px;color:${muted};white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escHtml(a.timeIst || '')} · <strong style="color:#f59e0b;font-variant-numeric:tabular-nums;">${escHtml(rowEta.barsText)} · ${escHtml(rowEta.dhmText)} left</strong></div>
                                </div>
                                <button type="button" class="tv-tt-ff" data-tt-ff="${escHtml(a.id)}" title="Instant fast-forward to ${escHtml(a.timeIst || '')}">⏩ Go</button>
                                <button type="button" class="tv-tt-del" data-tt-skip="${escHtml(a.id)}" title="Skip this queued order">✕</button>
                            </div>
                            `;
                        }).join('')}
                        <div style="height:1px;background:${border};margin:6px 4px;"></div>
                        ${queue.length > 0 ? `<button type="button" class="tv-rm-item" data-tt-act="ff_next" style="${rowCss}font-size:12px;color:#2962ff;font-weight:700;"><span>⏩ Fast-Forward to Next Queued</span><span style="font-size:10.5px;color:${muted};font-variant-numeric:tabular-nums;">${escHtml(nextEta ? `${nextEta.barsShort} · ${nextEta.dhmText}` : '')}</span></button>` : ''}
                        ${queue.length > 0 ? `<button type="button" class="tv-rm-item" data-tt-act="clear_q" style="${rowCss}font-size:12px;color:#f59e0b;font-weight:700;"><span>Clear Queued Orders Only</span><span style="font-size:10.5px;color:${muted};">${escHtml(symShort)}</span></button>` : ''}
                        <button type="button" class="tv-rm-item" data-tt-act="clean_sym" style="${rowCss}font-size:12px;color:#ea580c;font-weight:600;"><span>🗑 Clean ${escHtml(symShort)} Fresh</span><span style="font-size:10.5px;color:${muted};">This ticker</span></button>
                        <button type="button" class="tv-rm-item" data-tt-act="clean_all" style="${rowCss}font-size:12px;color:#f23645;font-weight:600;"><span>🧹 Clean All Tickers Fresh</span><span style="font-size:10.5px;color:${muted};">Full scope</span></button>
                    `;
                } else if (kind === 'interval') {
                    const ivOpts = this.getUpdateIntervalOptions();
                    const plan = this._getEffectivePlaybackPlan();
                    const isBarPace = this._paceMode === 'bar_pace';
                    const isLivePace = this._paceMode === 'live_tick';
                    const barDurTxt = this._formatBarDuration(plan.secPerBar);
                    menu.innerHTML = `
                        <style>
                            #tv-replay-popup-menu .tv-rm-item, #tv-replay-popup-menu .tv-rm-preset { background:transparent; color:${fg}; padding:6px 10px; justify-content:space-between; gap:14px; }
                            #tv-replay-popup-menu .tv-rm-item:hover:not(.tv-rm-act), #tv-replay-popup-menu .tv-rm-preset:hover { background:${hoverBg}; }
                            #tv-replay-popup-menu .tv-rm-item.tv-rm-act { background:${activeBg}; color:#ffffff; }
                            #tv-replay-popup-menu .tv-rm-preset { border:1px solid ${border}; margin:0 2px 5px; width:calc(100% - 4px); }
                            #tv-replay-popup-menu .tv-rm-preset.tv-rm-pon-blue { border-color:#2962ff; background:rgba(41,98,255,0.14); }
                            #tv-replay-popup-menu .tv-rm-preset.tv-rm-pon-purp { border-color:#7c3aed; background:rgba(124,58,237,0.14); }
                            #tv-replay-popup-menu .tv-rm-sub { color:${muted}; font-size:11.5px; }
                            #tv-replay-popup-menu .tv-rm-item.tv-rm-act .tv-rm-sub { color:rgba(255,255,255,0.82); }
                        </style>
                        <div style="padding:4px 10px 6px;font-size:11px;font-weight:500;letter-spacing:0.4px;color:${muted};">UPDATE INTERVAL</div>
                        <button type="button" id="tv-rm-bar-pace-preset" class="tv-rm-preset${isBarPace ? ' tv-rm-pon-blue' : ''}" style="${rowCss}">
                            <span style="font-weight:700;color:${isBarPace ? (isDark ? '#93c5fd' : '#1d4ed8') : fg};">🎯 Lock Bar Pace</span>
                            <span class="tv-rm-sub">${isBarPace ? `ON · ${escHtml(barDurTxt)}` : 'Auto adapt'}</span>
                        </button>
                        <button type="button" id="tv-rm-live-preset" class="tv-rm-preset${isLivePace ? ' tv-rm-pon-purp' : ''}" style="${rowCss}">
                            <span style="font-weight:700;color:${isLivePace ? (isDark ? '#c4b5fd' : '#6d28d9') : fg};">⚡ Live Tick Pace</span>
                            <span class="tv-rm-sub">${isLivePace ? 'ON · Auto TF' : '1s + Auto'}</span>
                        </button>
                        ${ivOpts.map((o) => {
                            const isCur = o.val === this.updateInterval;
                            return `<button type="button" class="tv-rm-item${isCur ? ' tv-rm-act' : ''}" data-iv="${o.val}" style="${rowCss}"><span>${escHtml(o.label)}</span>${o.desc ? `<span class="tv-rm-sub">${escHtml(o.desc)}</span>` : ''}</button>`;
                        }).join('')}
                    `;
                }

                document.body.appendChild(menu);
                this._menuEl = menu;

                const barPaceBtn = menu.querySelector('#tv-rm-bar-pace-preset');
                if (barPaceBtn) {
                    barPaceBtn.onclick = () => { this._closeMenus(); this.applyBarPacePreset(this._paceMode !== 'bar_pace'); };
                }
                const presetBtn = menu.querySelector('#tv-rm-live-preset');
                if (presetBtn) {
                    presetBtn.onclick = () => { this._closeMenus(); this.applyLiveTickPreset(this._paceMode !== 'live_tick'); };
                }
                const keepViewSwitch = menu.querySelector('#tv-rm-keepview');
                if (keepViewSwitch) {
                    keepViewSwitch.onclick = (e) => {
                        e.stopPropagation();
                        keepViewSwitch.setAttribute('aria-checked', this.setKeepViewport(!this.keepViewport) ? 'true' : 'false');
                    };
                }
                const pauseScrollSwitch = menu.querySelector('#tv-rm-pausescroll');
                if (pauseScrollSwitch) {
                    pauseScrollSwitch.onclick = (e) => {
                        e.stopPropagation();
                        pauseScrollSwitch.setAttribute('aria-checked', this.setPauseOnScroll(!this.pauseOnScroll) ? 'true' : 'false');
                    };
                }

                window.TVReplaySpeedMenuUI?.wireSpeedPopoverControls?.(this, menu);

                menu.querySelectorAll('.tv-rm-item').forEach((btn) => {
                    btn.onclick = async () => {
                        const act = btn.getAttribute('data-act');
                        const spd = btn.getAttribute('data-spd');
                        const ctf = btn.getAttribute('data-ctf');
                        const pacc = btn.getAttribute('data-pacc');
                        const pact = btn.getAttribute('data-pact');
                        const iv = btn.getAttribute('data-iv');
                        this._closeMenus();
                        if (act === 'bar') this.startSelectBar();
                        else if (act === 'date') this.openDateJumpModal();
                        else if (act === 'first') await this.jumpToFirstAvailable();
                        else if (act === 'random') await this.jumpToRandomBar();
                        else if (spd != null) {
                            this.setSpeed(SPEED_STEPS[Number(spd)] ? SPEED_STEPS[Number(spd)].val : 1, true);
                            if (!this.playing) this._renderBar();
                        } else if (ctf != null) {
                            await this.setChartTimeframe(ctf);
                        } else if (pacc) {
                            if (window.PaperTrading?.selectTabAccount) window.PaperTrading.selectTabAccount(pacc, true);
                            this._syncBarState();
                        } else if (pact === 'exit_paper') {
                            if (window.PaperTrading?.setTabPaperMode) window.PaperTrading.setTabPaperMode(false);
                            this._syncBarState();
                        } else if (pact === 'new_paper') {
                            const sym = this.symbol || window.TradingEngine?.getActiveSymbol?.() || '';
                            const isIndian = window.TradingEngine?.getMarketType?.(sym) === 'indian';
                            if (window.PaperAccountsUI?.openAccountModal) {
                                window.PaperAccountsUI.openAccountModal(null, {
                                    isReplay: true,
                                    defaultCurrency: isIndian ? 'INR' : 'USD',
                                    defaultReplayPermission: 'replay_dedicated',
                                    onSaved: (savedAcc) => {
                                        if (savedAcc?.id && window.PaperTrading?.selectTabAccount) {
                                            window.PaperTrading.selectTabAccount(savedAcc.id, true);
                                        }
                                        this._syncBarState();
                                    }
                                });
                            }
                        } else if (iv != null) {
                            this.updateInterval = iv;
                            if (this._paceMode === 'bar_pace') this._reanchorBarPace();
                            else if (this._paceMode === 'live_tick' && iv !== '1S') this._paceMode = 'off';
                            this._saveReplayPrefsForContext();
                            this._persistTabReplaySession();
                            if (this.active) {
                                this._queue = [];
                                this._rawForwardBars = [];
                                this._rawForwardCursorIdx = 0;
                                this._rawForwardSubIdx = 0;
                                this._rawForwardLastSec = 0;
                                this._queueFetchedToSec = this.cutoffSec;
                                this._prefetchQueue();
                            }
                            this._renderBar();
                        }
                    };
                });

                menu.querySelectorAll('.tv-tt-ff').forEach((btn) => {
                    btn.onclick = async (e) => {
                        e.stopPropagation();
                        const actId = btn.getAttribute('data-tt-ff');
                        const symNow = String(this.symbol || window.TradingEngine?.getActiveSymbol?.() || '').trim();
                        this._closeMenus();
                        await this.fastForwardToQueuedOrder(actId || null, symNow);
                    };
                });

                menu.querySelectorAll('.tv-tt-del').forEach((btn) => {
                    btn.onclick = (e) => {
                        e.stopPropagation();
                        const actId = btn.getAttribute('data-tt-skip');
                        const symNow = String(this.symbol || window.TradingEngine?.getActiveSymbol?.() || '').trim();
                        if (actId && window.PaperTrading?.removeQueuedFutureOrder) {
                            window.PaperTrading.removeQueuedFutureOrder(actId, symNow);
                            this._closeMenus();
                            if (window.PaperTrading.getQueuedFutureOrders?.(symNow)?.length > 0) {
                                const ttAnchor = this._barEl?.querySelector('#tv-rp-tt-btn');
                                if (ttAnchor) this._openPopoverMenu('time_travel', ttAnchor);
                            }
                        }
                    };
                });

                menu.querySelectorAll('[data-tt-act]').forEach((btn) => {
                    btn.onclick = async (e) => {
                        e.stopPropagation();
                        const act = btn.getAttribute('data-tt-act');
                        const symNow = String(this.symbol || window.TradingEngine?.getActiveSymbol?.() || '').trim();
                        const pt = window.PaperTrading;
                        this._closeMenus();
                        if (!pt) return;
                        if (act === 'ff_next') await this.fastForwardToQueuedOrder(null, symNow);
                        else if (act === 'clear_q') pt.clearQueuedFutureOrders?.(symNow);
                        else if (act === 'clean_sym') await pt.cleanWipeSymbol?.(symNow);
                        else if (act === 'clean_all') {
                            const acc = pt.getAccountById?.();
                            if (acc) await pt.cleanWipeAccount?.(acc.id, pt.getActiveScope?.(acc.id) || 'replay');
                        }
                    };
                });

                this._outsideMenuClick = (ev) => {
                    if (menu && !menu.contains(ev.target) && !liveAnchor.contains(ev.target)) this._closeMenus();
                };
                setTimeout(() => document.addEventListener('mousedown', this._outsideMenuClick, true), 0);
            },

            openTimeTravelPopover(anchorEl = null) {
                if (!this.panelOpen) {
                    this.panelOpen = true;
                    this._renderBar();
                }
                const barBtn = this._barEl?.querySelector('#tv-rp-tt-btn');
                const target = (barBtn && barBtn.offsetParent !== null) ? barBtn : (anchorEl || this._barEl || document.body);
                this._openPopoverMenu('time_travel', target);
            }
        });
    });
})(window);
