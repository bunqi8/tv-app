/* MT5 Native Economic Calendar Events View (`window.TVHolidayCalEvents`).
 * Renders inside Holiday Calendar modal's "Events" tab (desktop + mobile). */
(function (root) {
    'use strict';

    const _esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const MON_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

    function _dateKeyInTz(ms, tz) {
        try {
            return new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'Etc/UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
        } catch (_) {
            return new Date(ms).toISOString().slice(0, 10);
        }
    }

    function _fmtDayHeading(ymdDash, todayDash, tmrDash, tz) {
        if (ymdDash === todayDash) return 'Today';
        if (ymdDash === tmrDash) return 'Tomorrow';
        const ms = Date.UTC(Number(ymdDash.slice(0, 4)), Number(ymdDash.slice(5, 7)) - 1, Number(ymdDash.slice(8, 10)), 12, 0, 0);
        try {
            const p = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: '2-digit', month: 'short', timeZone: tz || 'Etc/UTC' }).format(new Date(ms));
            return p;
        } catch (_) {
            const d = new Date(ms);
            return `${DAY_SHORT[d.getUTCDay()]} ${d.getUTCDate()} ${MON_SHORT[d.getUTCMonth()]}`;
        }
    }

    function _fmtTime(ms, tz) {
        try {
            const parts = new Intl.DateTimeFormat('en-US', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: tz || 'Etc/UTC' }).formatToParts(new Date(ms));
            const h = (parts.find((p) => p.type === 'hour') || {}).value || '00';
            const m = (parts.find((p) => p.type === 'minute') || {}).value || '00';
            return `${h === '24' ? '00' : h}:${m}`;
        } catch (_) { return new Date(ms).toISOString().slice(11, 16); }
    }

    function _impMeta(ev) {
        if (ev.type === 'holiday') return { cls: 'hol', label: 'Holiday' };
        const imp = String(ev.importance || '').toLowerCase();
        if (imp === 'high') return { cls: 'high', label: 'High' };
        if (imp === 'moderate') return { cls: 'med', label: 'Med' };
        if (imp === 'low') return { cls: 'low', label: 'Low' };
        return { cls: 'low', label: 'Event' };
    }

    function _fmtAge(ms, nowMs) {
        if (!ms) return '';
        const sec = Math.max(0, Math.round((nowMs - ms) / 1000));
        if (sec < 60) return 'just now';
        if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
        if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`;
        return `${Math.floor(sec / 86400)}d ago`;
    }

    function _actualCls(ev) {
        if (ev.actual == null) return '';
        if (ev.impact === 'pos') return ' beat';
        if (ev.impact === 'neg') return ' miss';
        return '';
    }

    function renderEventsView(opts) {
        const api = root.TVMarketEvents;
        if (!api) return `<div class="hc-empty">Loading economic calendar module…</div>`;
        const { sym, scope, priority, evWindow, tz, nowMs } = opts;
        const st = api.getState();
        const curs = api.currenciesForSymbol(sym);
        const curTag = curs.length ? curs.join('/') : 'Ticker';
        const tzShort = tz === 'Asia/Kolkata' ? 'IST' : (tz === 'Etc/UTC' || tz === 'UTC' ? 'UTC' : String(tz || '').replace(/^Etc\//, ''));

        const priBtns = [
            ['all', 'All'],
            ['high', 'High'],
            ['moderate', 'Med'],
            ['low', 'Low'],
            ['holiday', 'Holidays'],
        ].map(([k, lbl]) => `<button type="button" class="hce-chip${priority === k ? ' active' : ''}" data-ev-pri="${k}">${lbl}</button>`).join('');

        const alApi = root.TVMarketEventAlerts;
        const aCfg = alApi?.getConfig?.() || { enabled: true, sound: true, scope: 'ticker' };
        const notifPerm = typeof Notification !== 'undefined' ? Notification.permission : 'unsupported';
        const deskLbl = notifPerm === 'granted' ? 'Desktop ✓' : (notifPerm === 'denied' ? 'Desktop off' : 'Desktop');
        const alertBar = `<div class="hce-alert-bar" title="Non-disruptive pre-event alerts at 15m, 5m & 1m before High-impact releases">
            <span class="hce-ab-lbl">High Alerts · 15m / 5m / 1m</span>
            <div class="hce-ab-btns">
                <button type="button" class="hce-chip${aCfg.enabled ? ' on' : ''}" data-al-toggle="enabled">${aCfg.enabled ? 'ON' : 'OFF'}</button>
                <button type="button" class="hce-chip${aCfg.sound ? ' on' : ''}" data-al-toggle="sound">${aCfg.sound ? 'Sound' : 'Muted'}</button>
                ${notifPerm !== 'unsupported' ? `<button type="button" class="hce-chip${notifPerm === 'granted' ? ' on' : ''}" data-al-desk="1">${deskLbl}</button>` : ''}
                <button type="button" class="hce-chip" data-al-test="1">Test</button>
            </div>
        </div>`;

        const ctrlHtml = `<div class="hce-controls">
            ${alertBar}
            <div class="hce-row">
                <div class="hc-seg">
                    <button type="button" data-ev-scope="ticker"${scope === 'ticker' ? ' class="active"' : ''}>This Ticker (${_esc(curTag)})</button>
                    <button type="button" data-ev-scope="all"${scope === 'all' ? ' class="active"' : ''}>All</button>
                </div>
                <div class="hc-seg">
                    <button type="button" data-ev-win="upcoming"${evWindow === 'upcoming' ? ' class="active"' : ''}>Upcoming</button>
                    <button type="button" data-ev-win="past"${evWindow === 'past' ? ' class="active"' : ''}>Past 7d</button>
                </div>
                <button type="button" class="hce-refresh${st.loading ? ' spinning' : ''}" data-ev-refresh="1"${st.loading ? ' disabled' : ''} title="Force MT5 calendar refresh"><svg class="hce-spin-ico" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9"/><path d="M13.5 3.2v3.1h-3.1"/></svg></button>
            </div>
            <div class="hce-chips">${priBtns}</div>
        </div>`;

        if (st.loading && !st.available) {
            return ctrlHtml + `<div class="hc-empty">Fetching MT5 economic calendar…</div>`;
        }
        if (st.lastError && !st.available) {
            return ctrlHtml + `<div class="hc-empty">Could not reach MT5 bridge (${_esc(st.lastError)}).<br><button type="button" class="hc-act" style="margin-top:8px" data-ev-refresh="1">Retry</button></div>`;
        }
        if (!st.available) {
            return ctrlHtml + `<div class="hc-empty"><strong>MT5 calendar feed not active yet</strong><div style="margin-top:4px;font-size:11.5px;opacity:.78">Start <code>TVCalendarExporter</code> in MT5 Navigator → Services to stream MetaQuotes native economic events (zero API cost, runs even with Algo OFF).</div></div>`;
        }

        const rows = api.getEventsForSymbol(sym, { scope, priority, window: evWindow, nowMs });
        const syncPart = st.loading
            ? 'Refreshing from MT5…'
            : `${st.checkedAt ? `Checked ${_fmtAge(st.checkedAt, nowMs)} · ` : ''}${st.updatedUtcMs ? `MT5 updated ${_fmtAge(st.updatedUtcMs, nowMs)}` : 'MT5 Native'}`;
        const metaTxt = `${rows.length} ${rows.length === 1 ? 'event' : 'events'} · ${tzShort} · ${syncPart}${st.loading || !st.updatedUtcMs ? '' : ' · MT5 Native'}`;
        const metaHtml = `<div class="hce-meta"><span>${_esc(metaTxt)}</span></div>`;
        if (!rows.length) {
            return ctrlHtml + metaHtml + `<div class="hc-empty">No matching events for this filter. Try switching to <strong>All</strong> currencies or another priority.</div>`;
        }

        const todayDash = _dateKeyInTz(nowMs, tz);
        const tmrDash = _dateKeyInTz(nowMs + 86400000, tz);
        const groups = [];
        const byDay = new Map();
        for (const ev of rows) {
            const dk = (ev.type === 'holiday' && ev.date_ymd) ? String(ev.date_ymd) : _dateKeyInTz(ev.time_utc_ms, tz);
            if (!byDay.has(dk)) {
                const g = { dk, label: _fmtDayHeading(dk, todayDash, tmrDash, tz), items: [] };
                byDay.set(dk, g);
                groups.push(g);
            }
            byDay.get(dk).items.push(ev);
        }

        const body = groups.map((g) => `<div class="hcl-grp">
            <div class="hcl-mo"><span>${_esc(g.label)}</span><span>${g.items.length}</span></div>
            ${g.items.map((ev) => {
                const im = _impMeta(ev);
                const isHol = ev.type === 'holiday';
                const tStr = isHol ? 'All day' : _fmtTime(ev.time_utc_ms, tz);
                const diff = ev.time_utc_ms - nowMs;
                const cd = isHol ? '' : (diff > 0 ? `in ${api.formatCountdown(diff)}` : 'Released');
                const act = ev.actual != null ? `<span class="hce-num${_actualCls(ev)}"><em>Act</em> ${api.formatVal(ev.actual, ev.unit, ev.mult)}</span>` : '';
                const fcs = ev.forecast != null ? `<span class="hce-num"><em>Fcst</em> ${api.formatVal(ev.forecast, ev.unit, ev.mult)}</span>` : '';
                const prv = ev.prev != null ? `<span class="hce-num"><em>Prev</em> ${api.formatVal(ev.prev, ev.unit, ev.mult)}${ev.revised != null ? ` (${api.formatVal(ev.revised, ev.unit, ev.mult)})` : ''}</span>` : '';
                const vals = (!isHol && (act || fcs || prv)) ? `<div class="hce-vals">${act}${fcs}${prv}</div>` : '';
                return `<div class="hce-card imp-${im.cls}">
                    <div class="hce-time">
                        <span class="t">${_esc(tStr)}</span>
                        ${cd ? `<span class="c">${_esc(cd)}</span>` : ''}
                    </div>
                    <div class="hce-main">
                        <div class="hce-top">
                            <span class="hce-cur">${_esc(ev.currency || ev.country || 'GLB')}</span>
                            <span class="hce-imp imp-${im.cls}">${im.label}</span>
                            <span class="hce-name">${_esc(ev.name)}</span>
                        </div>
                        ${vals}
                    </div>
                </div>`;
            }).join('')}
        </div>`).join('');

        return ctrlHtml + metaHtml + body;
    }

    root.TVHolidayCalEvents = { renderEventsView };
    if (typeof module !== 'undefined' && module.exports) module.exports = { renderEventsView };
})(typeof window !== 'undefined' ? window : globalThis);