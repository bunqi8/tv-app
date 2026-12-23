/**
 * Market Closed Native TradingView Footer Button (`window.TVMarketClosedBadge`)
 *
 * Matches TradingView's official Indicators / Replay / footer button styling
 * (`38px` height, `400 14px/18px`, `--tv-color-toolbar-button-*` vars, `::before`
 * `2px`-inset `6px`-radius hover/active pill, `0.06s` transitions, `default` cursor).
 * Clicking toggles a native-styled market status popover anchored above the button.
 * Shown ONLY when `window.getMarketStatus(sym)?.isOpen === false`.
 * Zero `<head>`/boot impact, zero `localStorage` writes, pauses when tab is hidden.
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
        const openDays = new Set();
        for (const ch of (m[5] || '1234567')) {
            const d = Number(ch);
            if (d >= 1 && d <= 7) openDays.add(d);
        }
        return {
            openH, openM, closeH, closeM,
            openMins: openH * 60 + openM,
            closeMins: closeH * 60 + closeM,
            wrapsMidnight: (openH * 60 + openM) > (closeH * 60 + closeM),
            sessionRange: `${m[1]}:${m[2]}–${m[3]}:${m[4]}`,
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
            const cTvDay = candDate.getUTCDay() + 1;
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

    function _offsetLabel(ms, tzId) {
        if (!tzId) return '';
        try {
            const parts = new Intl.DateTimeFormat('en-US', { timeZone: tzId, timeZoneName: 'shortOffset' }).formatToParts(new Date(ms));
            const raw = (parts.find(p => p.type === 'timeZoneName') || {}).value || '';
            if (!raw || raw === 'GMT' || raw === 'UTC') return 'UTC';
            return raw.replace(/^GMT/, 'UTC');
        } catch (_) {
            return String(tzId).replace(/^Etc\//, '');
        }
    }

    function _resolveSelectedTz(mkt) {
        try {
            const tzApi = globalScope.tvWidget?.activeChart?.()?.getTimezoneApi?.();
            const tzObj = tzApi && typeof tzApi.getTimezone === 'function' ? tzApi.getTimezone() : null;
            const id = tzObj && tzObj.id ? String(tzObj.id) : '';
            if (id && id !== 'exchange') return id;
            if (id === 'exchange' && mkt && mkt.timezone) return String(mkt.timezone);
        } catch (_) {}
        return (mkt && mkt.timezone) || undefined;
    }

    function _fmtHmInTz(ms, tzId) {
        if (!Number.isFinite(ms)) return '';
        try {
            const opts = { hour: '2-digit', minute: '2-digit', hour12: false };
            if (tzId) opts.timeZone = tzId;
            const parts = new Intl.DateTimeFormat('en-US', opts).formatToParts(new Date(ms));
            const hRaw = (parts.find(p => p.type === 'hour') || {}).value || '00';
            const mRaw = (parts.find(p => p.type === 'minute') || {}).value || '00';
            return `${hRaw === '24' ? '00' : hRaw}:${mRaw}`;
        } catch (_) { return ''; }
    }

    function formatLocalOpen(openMs, localTz) {
        if (!Number.isFinite(openMs)) return '';
        try {
            const opts = { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: true };
            if (localTz) opts.timeZone = localTz;
            return new Intl.DateTimeFormat('en-US', opts).format(new Date(openMs));
        } catch (_) { return ''; }
    }

    function buildBadgeContent(mkt, nowMs, selectedTz) {
        if (!mkt || mkt.isOpen !== false) return null;
        const spec = parseSessionSpec(mkt.session);
        const effTz = selectedTz || _resolveSelectedTz(mkt);
        const openMs = computeNextOpenMs(mkt, nowMs);
        const cd = openMs ? formatCountdown(openMs - nowMs) : '';
        const label = cd ? `Closed · ${cd}` : 'Closed';
        const tzRefMs = openMs || nowMs;
        const tzLabel = effTz ? _offsetLabel(tzRefMs, effTz) : '';
        const opensAtBase = openMs ? formatLocalOpen(openMs, effTz) : '';
        const opensAt = (opensAtBase && tzLabel) ? `${opensAtBase} ${tzLabel}` : opensAtBase;
        const reason = String(mkt.reason || 'Market Closed').trim();
        let sessionLabel = '';
        if (spec) {
            const exchTz = mkt.timezone || 'Etc/UTC';
            if (openMs) {
                const durMins = spec.wrapsMidnight
                    ? (1440 - spec.openMins + spec.closeMins)
                    : (spec.closeMins - spec.openMins);
                const closeMs = openMs + Math.max(0, durMins) * 60000;
                const openHm = _fmtHmInTz(openMs, effTz || exchTz);
                const closeHm = _fmtHmInTz(closeMs, effTz || exchTz);
                sessionLabel = (openHm && closeHm) ? `${openHm}–${closeHm}${tzLabel ? ` ${tzLabel}` : ''}` : `${spec.sessionRange} ${exchTz.replace(/^Etc\//, '')}`;
            } else {
                sessionLabel = `${spec.sessionRange} ${exchTz.replace(/^Etc\//, '')}`;
            }
        }
        const tooltip = opensAt ? `${reason} · Opens ${opensAt}` : reason;
        return { label, shortLabel: label, countdown: cd, opensAt, reason, sessionLabel, tzLabel, tooltip, openMs };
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
            #tv-mkt-closed-status-pill {
                position: relative;
                z-index: 0;
                display: none;
                align-items: center;
                gap: 6px;
                height: 38px;
                padding: 0 8px;
                border: none;
                outline: none;
                background: transparent;
                color: var(--tv-color-toolbar-button-text, var(--color-toolbar-button-text, #0f0f0f));
                font: 400 14px/18px -apple-system, "system-ui", "Trebuchet MS", Roboto, Ubuntu, sans-serif;
                white-space: nowrap;
                cursor: default;
                user-select: none;
                vertical-align: top;
                font-variant-numeric: tabular-nums;
                transition: background-color 0.06s, opacity 0.06s, color 0.06s;
            }
            #tv-mkt-closed-status-pill::before {
                content: "";
                position: absolute;
                inset: 2px;
                border-radius: 6px;
                background-color: transparent;
                z-index: -1;
                transition: background-color 0.06s;
            }
            #tv-mkt-closed-status-pill:hover,
            #tv-mkt-closed-status-pill:active,
            #tv-mkt-closed-status-pill[aria-expanded="true"] {
                color: var(--tv-color-toolbar-button-text-hover, var(--color-toolbar-button-text-hover, #0f0f0f));
            }
            #tv-mkt-closed-status-pill:hover::before,
            #tv-mkt-closed-status-pill:active::before,
            #tv-mkt-closed-status-pill[aria-expanded="true"]::before {
                background-color: var(--tv-color-toolbar-button-background-hover, var(--color-toolbar-button-background-hover, #f2f2f2));
            }
            #tv-mkt-closed-status-pill:focus-visible::before {
                outline: 2px solid #2962ff;
                outline-offset: -2px;
            }
            #tv-mkt-closed-status-pill .tv-mc-dot {
                width: 6px;
                height: 6px;
                border-radius: 50%;
                background: #f59e0b;
                flex-shrink: 0;
            }
            #tv-mkt-closed-popover {
                position: fixed;
                z-index: 9999;
                display: none;
                min-width: 244px;
                padding: 12px 14px;
                border-radius: 6px;
                background: var(--tv-color-popup-background, var(--color-popup-background, #ffffff));
                color: var(--tv-color-popup-element-text, var(--color-popup-element-text, #0f0f0f));
                box-shadow: 0 2px 4px rgba(0, 0, 0, 0.12), 0 8px 24px rgba(0, 0, 0, 0.18);
                border: 1px solid var(--tv-color-popup-element-divider-background, rgba(120, 123, 134, 0.22));
                font: 400 13px/18px -apple-system, "system-ui", "Trebuchet MS", Roboto, Ubuntu, sans-serif;
            }
            #tv-mkt-closed-popover .tv-mcp-head {
                display: flex;
                align-items: center;
                gap: 7px;
                font-size: 14px;
                font-weight: 600;
                margin-bottom: 4px;
            }
            #tv-mkt-closed-popover .tv-mcp-dot {
                width: 7px;
                height: 7px;
                border-radius: 50%;
                background: #f59e0b;
                flex-shrink: 0;
            }
            #tv-mkt-closed-popover .tv-mcp-sub { opacity: 0.85; font-variant-numeric: tabular-nums; }
            #tv-mkt-closed-popover .tv-mcp-div {
                height: 1px;
                margin: 9px 0 8px;
                background: var(--tv-color-popup-element-divider-background, rgba(120, 123, 134, 0.20));
            }
            #tv-mkt-closed-popover .tv-mcp-meta {
                display: flex;
                justify-content: space-between;
                gap: 12px;
                font-size: 12px;
                opacity: 0.72;
                font-variant-numeric: tabular-nums;
            }
        `;
        (idoc.head || idoc.documentElement).appendChild(st);
    }

    const state = { timer: null, installed: false, symBound: false, lastInfo: null, popOpen: false, docBound: null };

    function _closePopover(idoc) {
        state.popOpen = false;
        if (!idoc) return;
        const pop = idoc.getElementById('tv-mkt-closed-popover');
        const btn = idoc.getElementById('tv-mkt-closed-status-pill');
        if (pop && pop.style.display !== 'none') pop.style.display = 'none';
        if (btn && btn.getAttribute('aria-expanded') !== 'false') btn.setAttribute('aria-expanded', 'false');
    }

    function _renderPopoverContent(pop, info) {
        const msg = info.countdown
            ? `Opens in <strong>${info.countdown}</strong>${info.opensAt ? ` · ${info.opensAt}` : ''}`
            : (info.opensAt ? `Opens ${info.opensAt}` : info.reason);
        const sessRow = info.sessionLabel
            ? `<div class="tv-mcp-meta"><span>Session</span><span>${info.sessionLabel}</span></div>`
            : '';
        pop.innerHTML = `<div class="tv-mcp-head"><span class="tv-mcp-dot"></span><span>Market closed</span></div>`
            + `<div class="tv-mcp-sub">${msg}</div>`
            + `<div class="tv-mcp-div"></div>${sessRow}`
            + `<div class="tv-mcp-meta"><span>Status</span><span>${info.reason}</span></div>`;
    }

    function _togglePopover(idoc, btn) {
        if (state.popOpen) { _closePopover(idoc); return; }
        refresh();
        const info = state.lastInfo;
        if (!idoc || !btn || !info) { _closePopover(idoc); return; }
        let pop = idoc.getElementById('tv-mkt-closed-popover');
        if (!pop) {
            pop = idoc.createElement('div');
            pop.id = 'tv-mkt-closed-popover';
            pop.setAttribute('role', 'dialog');
            idoc.body.appendChild(pop);
        }
        _renderPopoverContent(pop, info);
        pop.style.display = 'block';
        const br = btn.getBoundingClientRect();
        const pr = pop.getBoundingClientRect();
        const vw = idoc.documentElement.clientWidth || 1200;
        const left = Math.max(8, Math.min(vw - pr.width - 8, br.right - pr.width));
        const top = Math.max(8, br.top - pr.height - 6);
        pop.style.left = `${Math.round(left)}px`;
        pop.style.top = `${Math.round(top)}px`;
        btn.setAttribute('aria-expanded', 'true');
        state.popOpen = true;
    }

    function _bindPopoverDismiss(idoc) {
        if (!idoc || state.docBound === idoc) return;
        state.docBound = idoc;
        idoc.addEventListener('mousedown', (e) => {
            if (!state.popOpen) return;
            const t = e.target;
            if (t && t.closest && t.closest('#tv-mkt-closed-status-pill, #tv-mkt-closed-popover')) return;
            _closePopover(idoc);
        }, true);
        idoc.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && state.popOpen) _closePopover(idoc);
        });
    }

    function _createButton(idoc) {
        const btn = idoc.createElement('button');
        btn.id = 'tv-mkt-closed-status-pill';
        btn.type = 'button';
        btn.setAttribute('aria-expanded', 'false');
        btn.setAttribute('aria-label', 'Market status');
        const dot = idoc.createElement('span');
        dot.className = 'tv-mc-dot';
        const lbl = idoc.createElement('span');
        lbl.className = 'tv-mc-lbl';
        btn.appendChild(dot);
        btn.appendChild(lbl);
        btn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            _togglePopover(idoc, btn);
        });
        return btn;
    }

    function refresh() {
        try {
            if (typeof document !== 'undefined' && document.hidden) return;
            const sym = globalScope.tvWidget?.activeChart?.().symbol?.() || '';
            const mkt = (sym && typeof globalScope.getMarketStatus === 'function') ? globalScope.getMarketStatus(sym) : null;
            const info = buildBadgeContent(mkt, Date.now());
            state.lastInfo = info;
            const idoc = _getIframeDoc();
            if (!idoc) return;
            _ensureStyles(idoc);
            _bindPopoverDismiss(idoc);

            const oldDockPill = idoc.getElementById('tv-mkt-closed-dock-pill');
            if (oldDockPill && oldDockPill.parentNode) oldDockPill.parentNode.removeChild(oldDockPill);
            const card = idoc.querySelector('#tv-native-onchart-trade-widget .tv-dock-card');
            if (card) {
                card.classList.remove('tv-mkt-closed-active');
                if (info && card.getAttribute('title') !== info.tooltip) card.setAttribute('title', info.tooltip);
            }

            const tzBtn = idoc.querySelector('[data-name="time-zone-menu"]');
            if (tzBtn && tzBtn.parentNode) {
                const wrap = tzBtn.parentElement && tzBtn.parentElement.parentElement && tzBtn.parentElement.parentElement.parentElement;
                const anchor = (wrap && /seriesControlWrapper/.test(wrap.className || '')) ? tzBtn.parentElement.parentElement : tzBtn;
                const host = anchor.parentNode;
                let btn = idoc.getElementById('tv-mkt-closed-status-pill');
                if (btn && btn.tagName !== 'BUTTON') { btn.remove(); btn = null; }
                if (!btn && info) { btn = _createButton(idoc); host.insertBefore(btn, anchor); }
                else if (btn && btn.parentNode !== host) { host.insertBefore(btn, anchor); }
                if (btn) {
                    const disp = info ? 'inline-flex' : 'none';
                    if (btn.style.display !== disp) btn.style.display = disp;
                    if (info) {
                        const lbl = btn.querySelector('.tv-mc-lbl');
                        if (lbl && lbl.textContent !== info.label) lbl.textContent = info.label;
                        if (btn.getAttribute('title') !== info.tooltip) btn.setAttribute('title', info.tooltip);
                        if (state.popOpen) {
                            const pop = idoc.getElementById('tv-mkt-closed-popover');
                            if (pop) _renderPopoverContent(pop, info);
                        }
                    } else if (state.popOpen) {
                        _closePopover(idoc);
                    }
                }
            }
        } catch (_) {}
    }

    function _bindSymbolChange() {
        if (state.symBound) return;
        try {
            const chart = globalScope.tvWidget?.activeChart?.();
            if (chart && typeof chart.onSymbolChanged === 'function') {
                state.symBound = true;
                chart.onSymbolChanged().subscribe(null, () => {
                    _closePopover(_getIframeDoc());
                    refresh();
                    setTimeout(refresh, 350);
                });
                const tzApi = typeof chart.getTimezoneApi === 'function' ? chart.getTimezoneApi() : null;
                if (tzApi && typeof tzApi.onTimezoneChanged === 'function') {
                    tzApi.onTimezoneChanged().subscribe(null, () => refresh());
                }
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
        state.timer = setInterval(() => { _bindSymbolChange(); refresh(); }, POLL_INTERVAL_MS);
    }

    function destroy() {
        if (state.timer) { clearInterval(state.timer); state.timer = null; }
        state.installed = false;
    }

    globalScope.TVMarketClosedBadge = {
        parseSessionSpec, computeNextOpenMs, formatCountdown, formatLocalOpen,
        buildBadgeContent, refresh, install, destroy,
    };

    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
        if (typeof window.TVOnChartReady === 'function') window.TVOnChartReady(install);
        else if (window.tvWidget && window.__tvChartReady) install();
    }
})(typeof window !== 'undefined' ? window : globalThis);
