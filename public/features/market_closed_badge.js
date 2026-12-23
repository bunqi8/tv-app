/**
 * Market Closed Zero-Clutter Indicator (`window.TVMarketClosedBadge`)
 *
 * Shows subtle, instant market-closed awareness ONLY when `window.getMarketStatus(sym)`
 * reports `isOpen === false` — zero candle obstruction, zero extra chart height, zero
 * boot-path impact, zero localStorage writes:
 *   1. Compact amber micro-pill (`CLOSED · 1h 09m`) in the trade dock card, visually
 *      replacing the faded spread chip (`#tv-native-spread-disp`) without mutating it.
 *   2. Compact status-bar chip right next to TradingView's bottom-right clock
 *      (`[data-name="time-zone-menu"]`) so status stays visible when the dock is hidden
 *      or on mobile.
 */
(function (globalScope) {
    'use strict';

    const POLL_INTERVAL_MS = 15000;
    const WEEKDAY_MAP = { Sun: 1, Mon: 2, Tue: 3, Wed: 4, Thu: 5, Fri: 6, Sat: 7 };

    function _tzParts(ms, timeZone) {
        const dtf = new Intl.DateTimeFormat('en-US', {
            timeZone: timeZone || 'Etc/UTC',
            hour12: false,
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            weekday: 'short',
            hour: '2-digit',
            minute: '2-digit',
        });
        const out = {};
        for (const p of dtf.formatToParts(new Date(ms))) out[p.type] = p.value;
        const h = Number(out.hour);
        return {
            year: Number(out.year),
            month: Number(out.month),
            day: Number(out.day),
            tvDay: WEEKDAY_MAP[out.weekday] || 1,
            hour: h === 24 ? 0 : h,
            minute: Number(out.minute),
        };
    }

    function _zonedWallToUtcMs(year, month, day, hour, minute, timeZone) {
        const guess = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
        const p1 = _tzParts(guess, timeZone);
        const wall1 = Date.UTC(p1.year, p1.month - 1, p1.day, p1.hour, p1.minute, 0, 0);
        const fixed1 = guess + (guess - wall1);
        const p2 = _tzParts(fixed1, timeZone);
        const wall2 = Date.UTC(p2.year, p2.month - 1, p2.day, p2.hour, p2.minute, 0, 0);
        return fixed1 + (guess - wall2);
    }

    function parseSessionSpec(sessionStr) {
        const s = String(sessionStr || '').trim();
        if (!s || s === '24x7') return null;
        const m = s.match(/^(\d{2})(\d{2})-(\d{2})(\d{2})(?::([1-7]+))?$/);
        if (!m) return null;
        const openH = Number(m[1]), openM = Number(m[2]);
        const closeH = Number(m[3]), closeM = Number(m[4]);
        const daysStr = m[5] || '1234567';
        const openDays = new Set();
        for (const ch of daysStr) {
            const d = Number(ch);
            if (d >= 1 && d <= 7) openDays.add(d);
        }
        return {
            openH,
            openM,
            closeH,
            closeM,
            openMins: openH * 60 + openM,
            closeMins: closeH * 60 + closeM,
            wrapsMidnight: (openH * 60 + openM) > (closeH * 60 + closeM),
            openDays,
        };
    }

    function computeNextOpenMs(mkt, nowMs) {
        if (!mkt || mkt.isOpen !== false) return null;
        const spec = parseSessionSpec(mkt.session);
        if (!spec) return null;
        const tz = mkt.timezone || 'Etc/UTC';
        const nowP = _tzParts(nowMs, tz);
        const baseUtc = Date.UTC(nowP.year, nowP.month - 1, nowP.day);

        // Session day `sDay` opens on `sDay - 1` when overnight-wrapped (e.g. 2305-2150:23456).
        for (let dayOff = 0; dayOff <= 8; dayOff++) {
            const candDate = new Date(baseUtc + dayOff * 86400000);
            const cYear = candDate.getUTCFullYear();
            const cMonth = candDate.getUTCMonth() + 1;
            const cDay = candDate.getUTCDate();
            const cTvDay = candDate.getUTCDay() + 1; // 1=Sun..7=Sat
            const sessionTvDay = spec.wrapsMidnight ? ((cTvDay % 7) + 1) : cTvDay;
            if (!spec.openDays.has(sessionTvDay)) continue;
            const openUtc = _zonedWallToUtcMs(cYear, cMonth, cDay, spec.openH, spec.openM, tz);
            if (openUtc > nowMs + 1000) return openUtc;
        }
        return null;
    }

    function formatCountdown(diffMs) {
        if (!Number.isFinite(diffMs) || diffMs <= 0) return '';
        const totalMin = Math.ceil(diffMs / 60000);
        if (totalMin < 1) return '<1m';
        const days = Math.floor(totalMin / 1440);
        const hours = Math.floor((totalMin % 1440) / 60);
        const mins = totalMin % 60;
        if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
        if (hours > 0) return mins > 0 ? `${hours}h ${String(mins).padStart(2, '0')}m` : `${hours}h`;
        return `${mins}m`;
    }

    function formatLocalOpen(openMs, localTz) {
        if (!Number.isFinite(openMs)) return '';
        try {
            const opts = { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: true };
            if (localTz) opts.timeZone = localTz;
            return new Intl.DateTimeFormat('en-US', opts).format(new Date(openMs));
        } catch (_) {
            return '';
        }
    }

    function buildBadgeContent(mkt, nowMs, localTz) {
        if (!mkt || mkt.isOpen !== false) return null;
        const openMs = computeNextOpenMs(mkt, nowMs);
        const cd = openMs ? formatCountdown(openMs - nowMs) : '';
        const label = cd ? `CLOSED · ${cd}` : 'CLOSED';
        const shortLabel = cd ? `Closed ${cd}` : 'Closed';
        const opensAt = openMs ? formatLocalOpen(openMs, localTz) : '';
        const reason = String(mkt.reason || 'Market Closed').trim();
        const tooltip = opensAt ? `${reason} · Opens ${opensAt}` : reason;
        return { label, shortLabel, tooltip, openMs };
    }

    function _getIframeDoc() {
        if (typeof document === 'undefined') return null;
        const ifr = document.querySelector('#tv_chart_container iframe')
            || document.querySelector('iframe[id^="tradingview_"]')
            || document.querySelector('iframe');
        return (ifr && ifr.contentDocument) ? ifr.contentDocument : null;
    }

    function _ensureStyles(idoc) {
        if (!idoc || idoc.getElementById('tv-mkt-closed-css')) return;
        const st = idoc.createElement('style');
        st.id = 'tv-mkt-closed-css';
        st.textContent = `
            #tv-native-onchart-trade-widget .tv-dock-card.tv-mkt-closed-active .tv-dom-spread-badge {
                opacity: 0 !important;
                pointer-events: none !important;
            }
            #tv-mkt-closed-dock-pill {
                position: absolute;
                left: 50%;
                top: 50%;
                transform: translate(-50%, -50%);
                z-index: 6;
                display: none;
                align-items: center;
                gap: 4px;
                height: 16px;
                padding: 0 6px;
                border-radius: 999px;
                font: 700 9px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
                letter-spacing: 0.02em;
                white-space: nowrap;
                pointer-events: auto;
                cursor: default;
                user-select: none;
                font-variant-numeric: tabular-nums;
            }
            #tv-mkt-closed-status-pill {
                display: none;
                align-items: center;
                gap: 5px;
                height: 20px;
                margin-right: 6px;
                padding: 0 7px;
                border-radius: 4px;
                font: 700 10.5px/1 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
                letter-spacing: 0.01em;
                white-space: nowrap;
                pointer-events: auto;
                cursor: default;
                user-select: none;
                font-variant-numeric: tabular-nums;
                vertical-align: middle;
                position: relative;
                top: -1px;
            }
            #tv-mkt-closed-dock-pill .tv-mc-dot,
            #tv-mkt-closed-status-pill .tv-mc-dot {
                width: 5px;
                height: 5px;
                border-radius: 50%;
                background: #d97706;
                flex-shrink: 0;
            }
        `;
        (idoc.head || idoc.documentElement).appendChild(st);
    }

    function _applyThemeColors(el, isDark) {
        const bg = isDark ? 'rgba(217,119,6,0.18)' : 'rgba(245,158,11,0.14)';
        const brd = isDark ? '1px solid rgba(251,191,36,0.42)' : '1px solid rgba(217,119,6,0.38)';
        const col = isDark ? '#fbbf24' : '#b45309';
        if (el._tvMcTheme !== (isDark ? 'd' : 'l')) {
            el._tvMcTheme = isDark ? 'd' : 'l';
            el.style.background = bg;
            el.style.border = brd;
            el.style.color = col;
        }
    }

    function _syncPillDom(el, text, tooltip, isDark, visible) {
        if (!el) return;
        const disp = visible ? 'inline-flex' : 'none';
        if (el.style.display !== disp) el.style.display = disp;
        if (!visible) return;
        _applyThemeColors(el, isDark);
        const lbl = el.querySelector('.tv-mc-lbl');
        if (lbl && lbl.textContent !== text) lbl.textContent = text;
        if (el.getAttribute('title') !== tooltip) el.setAttribute('title', tooltip);
    }

    function _createPill(idoc, id) {
        const el = idoc.createElement('span');
        el.id = id;
        const dot = idoc.createElement('span');
        dot.className = 'tv-mc-dot';
        const lbl = idoc.createElement('span');
        lbl.className = 'tv-mc-lbl';
        el.appendChild(dot);
        el.appendChild(lbl);
        return el;
    }

    const state = { timer: null, installed: false, symBound: false, lastKey: '' };

    function refresh() {
        try {
            if (typeof document !== 'undefined' && document.hidden) return;
            const sym = globalScope.tvWidget?.activeChart?.().symbol?.() || '';
            const mkt = (sym && typeof globalScope.getMarketStatus === 'function') ? globalScope.getMarketStatus(sym) : null;
            const info = buildBadgeContent(mkt, Date.now());
            const idoc = _getIframeDoc();
            if (!idoc) return;
            _ensureStyles(idoc);
            const isDark = Boolean(globalScope.TradeUIInstance?.getTheme?.()?.isDark);

            // 1. Dock micro-pill inside .tv-dom-matrix (replaces spread chip visually, 0px extra height)
            const card = idoc.querySelector('#tv-native-onchart-trade-widget .tv-dock-card');
            if (card) {
                const matrix = card.querySelector('.tv-dom-matrix');
                if (matrix) {
                    if (info) card.classList.add('tv-mkt-closed-active');
                    else card.classList.remove('tv-mkt-closed-active');
                    let dockPill = idoc.getElementById('tv-mkt-closed-dock-pill');
                    if (!dockPill && info) {
                        dockPill = _createPill(idoc, 'tv-mkt-closed-dock-pill');
                        matrix.appendChild(dockPill);
                    }
                    _syncPillDom(dockPill, info ? info.shortLabel : '', info ? info.tooltip : '', isDark, Boolean(info));
                }
            }

            // 2. Always-visible bottom status bar chip inline to the left of TradingView's clock
            const tzBtn = idoc.querySelector('[data-name="time-zone-menu"]');
            if (tzBtn && tzBtn.parentNode) {
                const anchor = (tzBtn.parentElement && tzBtn.parentElement.parentElement && tzBtn.parentElement.parentElement.parentElement && /seriesControlWrapper/.test(tzBtn.parentElement.parentElement.parentElement.className || ''))
                    ? tzBtn.parentElement.parentElement
                    : tzBtn;
                const host = anchor.parentNode;
                let statusPill = idoc.getElementById('tv-mkt-closed-status-pill');
                if (statusPill && statusPill.parentNode !== host) {
                    host.insertBefore(statusPill, anchor);
                } else if (!statusPill && info) {
                    statusPill = _createPill(idoc, 'tv-mkt-closed-status-pill');
                    host.insertBefore(statusPill, anchor);
                }
                _syncPillDom(statusPill, info ? info.label : '', info ? info.tooltip : '', isDark, Boolean(info));
            }
            state.lastKey = `${sym}|${info ? info.label : 'OPEN'}|${isDark ? 'd' : 'l'}`;
        } catch (_) {}
    }

    function _bindSymbolChange() {
        if (state.symBound) return;
        try {
            const chart = globalScope.tvWidget?.activeChart?.();
            if (chart && typeof chart.onSymbolChanged === 'function') {
                state.symBound = true;
                chart.onSymbolChanged().subscribe(null, () => {
                    refresh();
                    setTimeout(refresh, 350);
                });
            }
        } catch (_) {}
    }

    function install() {
        if (state.installed) { refresh(); return; }
        state.installed = true;
        _bindSymbolChange();
        refresh();
        if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
            document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
        }
        state.timer = setInterval(() => {
            _bindSymbolChange();
            refresh();
        }, POLL_INTERVAL_MS);
    }

    function destroy() {
        if (state.timer) { clearInterval(state.timer); state.timer = null; }
        state.installed = false;
    }

    globalScope.TVMarketClosedBadge = {
        parseSessionSpec,
        computeNextOpenMs,
        formatCountdown,
        formatLocalOpen,
        buildBadgeContent,
        refresh,
        install,
        destroy,
    };

    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
        if (typeof window.TVOnChartReady === 'function') window.TVOnChartReady(install);
        else if (window.tvWidget && window.__tvChartReady) install();
    }
})(typeof window !== 'undefined' ? window : globalThis);
