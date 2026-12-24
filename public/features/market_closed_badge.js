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

        const holSet = mkt.holidaysSet instanceof Set
            ? mkt.holidaysSet
            : (mkt.session_holidays ? new Set(String(mkt.session_holidays).split(',').map((x) => x.trim()).filter(Boolean)) : null);
        // Session day `sDay` opens on `sDay - 1` when overnight-wrapped (e.g. 2305-2150:23456).
        for (let dayOff = 0; dayOff <= 14; dayOff++) {
            const candDate = new Date(baseUtc + dayOff * 86400000);
            const cYear = candDate.getUTCFullYear();
            const cMonth = candDate.getUTCMonth() + 1;
            const cDay = candDate.getUTCDate();
            const cTvDay = candDate.getUTCDay() + 1;
            const sessionTvDay = spec.wrapsMidnight ? ((cTvDay % 7) + 1) : cTvDay;
            if (!spec.openDays.has(sessionTvDay)) continue;
            if (holSet) {
                const sDt = spec.wrapsMidnight ? new Date(baseUtc + (dayOff + 1) * 86400000) : candDate;
                const sYmd = `${sDt.getUTCFullYear()}${String(sDt.getUTCMonth() + 1).padStart(2, '0')}${String(sDt.getUTCDate()).padStart(2, '0')}`;
                if (holSet.has(sYmd)) continue;
            }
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

    function _esc(s) {
        return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function _fmtAge(sec) {
        const n = Number(sec);
        if (!Number.isFinite(n) || n < 0) return '';
        if (n < 60) return `${Math.round(n)}s ago`;
        return `${formatCountdown(n * 1000)} ago`;
    }

    function _sessionWindowLabel(mkt, refMs, effTz) {
        const spec = parseSessionSpec(mkt?.session);
        if (!spec) return mkt?.session === '24x7' ? '24/7' : '';
        const exchTz = mkt?.timezone || 'Etc/UTC';
        const tzLabel = effTz ? _offsetLabel(refMs, effTz) : '';
        const probeMs = mkt?.isOpen === false ? computeNextOpenMs(mkt, refMs) : null;
        if (probeMs) {
            const durMins = spec.wrapsMidnight ? (1440 - spec.openMins + spec.closeMins) : (spec.closeMins - spec.openMins);
            const openHm = _fmtHmInTz(probeMs, effTz || exchTz);
            const closeHm = _fmtHmInTz(probeMs + Math.max(0, durMins) * 60000, effTz || exchTz);
            if (openHm && closeHm) return `${openHm}–${closeHm}${tzLabel ? ` ${tzLabel}` : ''}`;
        }
        const nowP = _tzParts(refMs, exchTz);
        const startUtc = _zonedWallToUtcMs(nowP.year, nowP.month, nowP.day, spec.openH, spec.openM, exchTz);
        const durMins = spec.wrapsMidnight ? (1440 - spec.openMins + spec.closeMins) : (spec.closeMins - spec.openMins);
        const openHm = _fmtHmInTz(startUtc, effTz || exchTz);
        const closeHm = _fmtHmInTz(startUtc + Math.max(0, durMins) * 60000, effTz || exchTz);
        return (openHm && closeHm) ? `${openHm}–${closeHm}${tzLabel ? ` ${tzLabel}` : ''}` : `${spec.sessionRange} ${exchTz.replace(/^Etc\//, '')}`;
    }

    const TZ_SHORT = {
        'Asia/Kolkata': 'IST',
        'Asia/Calcutta': 'IST',
        'Etc/UTC': 'UTC',
        'UTC': 'UTC',
    };

    function _shortTzLabel(ms, tzId) {
        if (tzId && TZ_SHORT[tzId]) return TZ_SHORT[tzId];
        if (tzId === 'America/New_York') {
            try {
                const raw = new Intl.DateTimeFormat('en-US', { timeZone: tzId, timeZoneName: 'short' }).formatToParts(new Date(ms)).find((p) => p.type === 'timeZoneName')?.value || '';
                if (raw) return raw;
            } catch (_) {}
        }
        return _offsetLabel(ms, tzId);
    }

    function _shortReason(s) {
        return String(s || '')
            .replace(/\s*\((early close|Morning closed|Evening closed)\)\s*/gi, ' · Early close')
            .replace(/\s*—\s*last tick.*$/i, '')
            .replace(/\s*\(server active\)\s*$/i, '')
            .replace(/^\s*Holiday\s*—\s*/i, '')
            .replace(/\s*·\s*·\s*/g, ' · ')
            .trim();
    }

    function _fmtShortReopen(openMs, localTz) {
        if (!Number.isFinite(openMs)) return '';
        try {
            const dPart = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: '2-digit', month: 'short', timeZone: localTz || undefined }).format(new Date(openMs));
            const tPart = new Intl.DateTimeFormat('en-US', { hour: '2-digit', minute: '2-digit', hour12: true, timeZone: localTz || undefined }).format(new Date(openMs));
            const tz = _shortTzLabel(openMs, localTz);
            return `${dPart} · ${tPart}${tz ? ` ${tz}` : ''}`;
        } catch (_) { return formatLocalOpen(openMs, localTz); }
    }

    function buildStatusContent(sym, mkt, nowMs, selectedTz) {
        if (!sym && !mkt) return null;
        const msApi = globalScope.TVMarketState;
        const resolved = (msApi && typeof msApi.resolve === 'function')
            ? msApi.resolve(sym, mkt, { nowMs })
            : {
                state: mkt && mkt.isOpen === false ? 'closed' : 'live',
                isOpen: mkt ? mkt.isOpen !== false : true,
                officialOpen: mkt ? mkt.isOpen !== false : true,
                officialReason: String(mkt?.reason || ''),
                mismatch: false,
                reason: String(mkt?.reason || ''),
                session: String(mkt?.session || ''),
                timezone: String(mkt?.timezone || 'Etc/UTC'),
                broker: '',
                brokerTickMs: 0,
                tickAgeSec: null,
                correction: '',
            };
        const effMkt = { ...(mkt || {}), isOpen: resolved.isOpen, session: resolved.session || mkt?.session || '', timezone: resolved.timezone || mkt?.timezone || 'Etc/UTC', reason: resolved.reason || mkt?.reason || '', holidaysSet: resolved.holidaysSet || mkt?.holidaysSet || null, session_holidays: resolved.session_holidays || mkt?.session_holidays || '' };
        const effTz = selectedTz || _resolveSelectedTz(effMkt);
        const tzLabel = effTz ? _shortTzLabel(nowMs, effTz) : '';
        const sessionLabel = _sessionWindowLabel(effMkt, nowMs, effTz).replace(/UTC\+5:30/g, 'IST');
        const tickHm = resolved.brokerTickMs > 0 ? _fmtHmInTz(resolved.brokerTickMs, effTz || effMkt.timezone) : '';
        const tickAge = _fmtAge(resolved.tickAgeSec);
        const lastTickLabel = tickHm ? `${tickHm}${tzLabel ? ` ${tzLabel}` : ''}${tickAge ? ` · ${tickAge}` : ''}` : (tickAge || '—');

        const mh = globalScope.TVMarketHolidays;
        const todayEntry = mh?.getDateInfo ? mh.getDateInfo(sym, nowMs, effMkt.session, effMkt.timezone) : null;
        const nextHol = mh?.getNextHoliday ? mh.getNextHoliday(sym, nowMs, effMkt.session, effMkt.timezone) : null;
        const nextName = nextHol ? String(nextHol.name || '').replace(/\s*\([^)]*\)\s*/g, '').trim() : '';
        const nextWhen = nextHol ? (nextHol.daysAway === 1 ? 'Tomorrow' : `${nextHol.dayName} ${nextHol.ymd.slice(6, 8)}/${nextHol.ymd.slice(4, 6)} (${nextHol.daysAway}d)`) : '';
        const nextHolLabel = nextHol ? `${nextName} · ${nextWhen}` : '';
        const evSum = globalScope.TVMarketEvents?.getEventSummary?.(sym, nowMs, effTz || effMkt.timezone) || null;
        const nextEv = evSum?.nextHigh || globalScope.TVMarketEvents?.getNextHighEvent?.(sym, nowMs, 14 * 86400000) || null;
        let nextEventLabel = '', nextEventFull = '';
        if (nextEv) {
            const diff = Math.max(0, Number(nextEv.time_utc_ms) - nowMs);
            let when = '';
            if (diff <= 24 * 3600000) when = formatCountdown(diff) || 'Now';
            else { try { when = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: '2-digit', month: 'short', timeZone: effTz || effMkt.timezone }).format(new Date(nextEv.time_utc_ms)); } catch (_) { when = formatCountdown(diff); } }
            const rawName = String(nextEv.name || '').trim();
            nextEventFull = rawName;
            const shortEv = rawName.length > 40 ? rawName.slice(0, 40).replace(/\s+\S*$/, '') + '…' : rawName;
            nextEventLabel = `${nextEv.currency || ''} ${shortEv}${when ? ` · ${when}` : ''}`.trim();
        }
        const todayEvLabel = (evSum && evSum.todayCount > 0) ? `${evSum.todayCount} ${evSum.todayCount === 1 ? 'event' : 'events'}${evSum.todayHighCount > 0 ? ` (${evSum.todayHighCount} High)` : ''}` : '';
        let evChip = globalScope.TVMarketEventAlerts?.getFooterChip?.(sym, nowMs) || null;
        if (!evChip && nextEv && evSum?.nextHighInMs != null && evSum.nextHighInMs <= 24 * 3600000) {
            evChip = { text: `${nextEv.currency || 'EVT'} ${formatCountdown(evSum.nextHighInMs)}`, severity: 'day', timeUtcMs: Number(nextEv.time_utc_ms), count: evSum.todayHighCount || 1, tooltip: `High impact today: ${nextEv.name}` };
        }

        let cd = '', opensAt = '', openMs = null;
        if (resolved.state === 'closed' && resolved.dailyBreak && resolved.reopenUtcMs > nowMs) {
            openMs = resolved.reopenUtcMs;
            cd = formatCountdown(openMs - nowMs);
            opensAt = _fmtShortReopen(openMs, effTz);
        } else if ((resolved.state === 'closed' || resolved.state === 'preopen' || resolved.state === 'postclose') && (!resolved.mismatch || resolved.holidaysSet)) {
            openMs = computeNextOpenMs(effMkt, nowMs);
            cd = openMs ? formatCountdown(openMs - nowMs) : '';
            opensAt = openMs ? _fmtShortReopen(openMs, effTz) : '';
        }

        let dotColor = '#10b981', label = 'Live', title = 'Open', subtitle = 'Live broker ticks', liveLabel = lastTickLabel;
        let mismatchNote = '';
        if (resolved.state === 'live') {
            dotColor = '#10b981';
            label = resolved.mismatch ? 'Live · Unscheduled' : 'Live';
            title = resolved.mismatch ? 'Open · Unscheduled' : 'Market open';
            subtitle = resolved.mismatch ? 'Ticks arriving outside schedule' : 'Live broker ticks';
            if (resolved.mismatch) mismatchNote = 'Official schedule says Closed, but live broker ticks are arriving.';
        } else if (resolved.state === 'quiet') {
            dotColor = '#0ea5e9';
            label = 'Open · Quiet';
            title = 'Open · Quiet';
            subtitle = 'No recent trades on this symbol';
        } else if (resolved.state === 'preopen') {
            dotColor = '#0ea5e9';
            label = 'Pre-Open';
            title = 'Pre-Open';
            subtitle = resolved.phaseLabel || 'Auction order entry';
        } else if (resolved.state === 'auction') {
            dotColor = '#f59e0b';
            label = 'Closing Auction';
            title = 'Closing Auction';
            subtitle = resolved.phaseLabel || 'CAS window active';
        } else if (resolved.state === 'postclose') {
            dotColor = '#94a3b8';
            label = cd ? `Post-Close · ${cd}` : 'Post-Close';
            title = 'Post-Close';
            subtitle = resolved.phaseLabel || 'After-hours window';
        } else if (resolved.state === 'closed') {
            dotColor = resolved.mismatch ? '#f59e0b' : '#94a3b8';
            const rawSub = resolved.holidayName || todayEntry?.holidayName || resolved.reason || '';
            const cleanSub = _shortReason(rawSub);
            label = (resolved.dailyBreak && cd) ? `Paused · ${cd}` : (resolved.mismatch ? (tickHm ? `Paused · ${tickHm}` : 'Paused') : (cd ? `Closed · ${cd}` : 'Closed'));
            title = resolved.mismatch ? 'Paused' : 'Closed';
            subtitle = cleanSub || (resolved.mismatch ? 'Early close detected' : 'Outside trading session');
            if (resolved.mismatch) mismatchNote = `Official schedule says Open, but live feed paused${tickHm ? ` at ${tickHm}${tzLabel ? ` ${tzLabel}` : ''}` : ''}.`;
        } else {
            dotColor = '#ef4444';
            label = 'Feed Offline';
            title = 'Feed offline';
            subtitle = 'No ticks or peer feed active';
            if (resolved.mismatch) mismatchNote = 'Official schedule says Open, but the feed appears stalled.';
        }

        const officialLabel = `${resolved.officialOpen ? 'Open' : 'Closed'}${sessionLabel ? ` · ${sessionLabel}` : ''}`;
        const reason = String(resolved.reason || effMkt.reason || title).trim();
        const tooltip = mismatchNote ? `${title} · ${mismatchNote}` : (opensAt ? `${title} · ${subtitle} · Opens ${opensAt}` : `${title} · ${subtitle}`);
        return {
            sym, mkt: effMkt, state: resolved.state,
            mismatch: Boolean(resolved.mismatch),
            officialOpen: Boolean(resolved.officialOpen),
            broker: String(resolved.broker || ''),
            dotColor, label, shortLabel: label, title, subtitle,
            officialLabel, liveLabel, mismatchNote, lastTickLabel, nextHolLabel, nextEventLabel, nextEventFull, todayEvLabel, evChip,
            countdown: cd, opensAt, reason, sessionLabel, tzLabel, tooltip, openMs,
            correction: String(resolved.correction || ''),
        };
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
            @media (max-width: 560px) {
                #tv-mkt-closed-status-pill { padding: 0 5px; gap: 3px; height: 30px; }
                #tv-mkt-closed-status-pill .tv-mc-lbl { display: none; }
            }
            #tv-mkt-closed-status-pill .tv-mc-ev {
                display: none; align-items: center; gap: 3px;
                font-size: 10.5px; font-weight: 700; line-height: 1;
                padding: 2px 6px; border-radius: 999px; margin-left: 2px;
                background: rgba(245, 158, 11, 0.18); color: #b45309; cursor: pointer;
            }
            #tv-mkt-closed-status-pill .tv-mc-ev[data-sev="day"] { background: rgba(120, 123, 134, 0.14); color: inherit; opacity: 0.78; font-weight: 600; }
            #tv-mkt-closed-status-pill .tv-mc-ev[data-sev="warn"] { background: rgba(234, 88, 12, 0.18); color: #c2410c; }
            #tv-mkt-closed-status-pill .tv-mc-ev[data-sev="crit"] { background: rgba(220, 38, 38, 0.18); color: #dc2626; }
            #tv-mkt-closed-popover {
                position: fixed;
                z-index: 9999;
                display: none;
                width: 332px;
                padding: 13px 14px;
                border-radius: 11px;
                background: var(--tv-color-popup-background, var(--color-popup-background, #ffffff));
                color: var(--tv-color-popup-element-text, var(--color-popup-element-text, #0f0f0f));
                box-shadow: 0 4px 12px rgba(0, 0, 0, 0.12), 0 12px 32px rgba(0, 0, 0, 0.20);
                border: 1px solid var(--tv-color-popup-element-divider-background, rgba(120, 123, 134, 0.22));
                font: 400 12.5px/17px -apple-system, "system-ui", "Trebuchet MS", Roboto, Ubuntu, sans-serif;
            }
            #tv-mkt-closed-popover .tv-mcp-head {
                display: flex; align-items: center; justify-content: space-between; gap: 8px;
                font-size: 14px; font-weight: 700; margin-bottom: 2px;
            }
            #tv-mkt-closed-popover .tv-mcp-head-l { display: flex; align-items: center; gap: 7px; }
            #tv-mkt-closed-popover .tv-mcp-subt { font-size: 12px; opacity: 0.68; margin: 0 0 9px 14px; }
            #tv-mkt-closed-popover .tv-mcp-broker {
                font-size: 10px; font-weight: 700; letter-spacing: 0.04em;
                padding: 2px 6px; border-radius: 5px; background: rgba(120, 123, 134, 0.14); opacity: 0.85;
            }
            #tv-mkt-closed-popover .tv-mcp-dot { width: 8px; height: 8px; border-radius: 50%; background: #f59e0b; flex-shrink: 0; }
            #tv-mkt-closed-popover .tv-mcp-hero {
                padding: 8px 10px; border-radius: 8px; margin-bottom: 9px;
                background: rgba(120, 123, 134, 0.07); border: 1px solid rgba(120, 123, 134, 0.14);
                font-variant-numeric: tabular-nums;
            }
            #tv-mkt-closed-popover .tv-mcp-hero-k { font-size: 12.5px; font-weight: 700; }
            #tv-mkt-closed-popover .tv-mcp-hero-v { font-size: 11.5px; opacity: 0.72; margin-top: 1px; }
            #tv-mkt-closed-popover .tv-mcp-warn {
                margin: 0 0 9px; padding: 7px 9px; border-radius: 7px; font-size: 11.5px; line-height: 15px;
                background: rgba(245, 158, 11, 0.14); border: 1px solid rgba(245, 158, 11, 0.36);
            }
            #tv-mkt-closed-popover .tv-mcp-meta {
                display: flex; justify-content: space-between; align-items: baseline; gap: 10px;
                margin-top: 5px; font-size: 11.5px; font-variant-numeric: tabular-nums;
            }
            #tv-mkt-closed-popover .tv-mcp-meta > span:first-child { opacity: 0.58; white-space: nowrap; flex-shrink: 0; }
            #tv-mkt-closed-popover .tv-mcp-meta > span:last-child { text-align: right; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-weight: 500; }
            #tv-mkt-closed-popover .tv-mcp-cal-btn {
                display: block; width: 100%; margin-top: 11px; padding: 7px 10px;
                border-radius: 7px; border: 1px solid rgba(41,98,255,0.30);
                background: rgba(41,98,255,0.08); color: #2962ff;
                font: 600 12px/16px -apple-system,"system-ui",Roboto,sans-serif;
                cursor: pointer; text-align: center;
            }
            #tv-mkt-closed-popover .tv-mcp-cal-btn:hover { background: rgba(41,98,255,0.16); }
            #tv-mkt-closed-popover .tv-mcp-meta.tv-mcp-ev { cursor: pointer; }
            #tv-mkt-closed-popover .tv-mcp-meta.tv-mcp-ev > span:last-child { color: #dc2626; font-weight: 600; white-space: normal; line-height: 1.32; }
        `;
        (idoc.head || idoc.documentElement).appendChild(st);
    }

    const state = { timer: null, installed: false, symBound: false, evtBound: false, lastInfo: null, popOpen: false, docBound: null };

    function _closePopover(idoc) {
        state.popOpen = false;
        if (!idoc) return;
        const pop = idoc.getElementById('tv-mkt-closed-popover');
        const btn = idoc.getElementById('tv-mkt-closed-status-pill');
        if (pop && pop.style.display !== 'none') pop.style.display = 'none';
        if (btn && btn.getAttribute('aria-expanded') !== 'false') btn.setAttribute('aria-expanded', 'false');
    }

    function _renderPopoverContent(pop, info) {
        const diagTitle = info.correction ? `TV correction: ${info.correction}` : info.reason;
        const brokerTag = info.broker ? `<span class="tv-mcp-broker" title="${_esc(diagTitle || '')}">${_esc(info.broker)}</span>` : '';
        const warnBox = info.mismatchNote ? `<div class="tv-mcp-warn">${_esc(info.mismatchNote)}</div>` : '';
        const heroBox = (info.countdown || info.opensAt)
            ? `<div class="tv-mcp-hero"><div class="tv-mcp-hero-k">${info.countdown ? `Reopens in ${_esc(info.countdown)}` : 'Next open'}</div>${info.opensAt ? `<div class="tv-mcp-hero-v">${_esc(info.opensAt)}</div>` : ''}</div>`
            : '';
        const tickRow = (info.lastTickLabel && info.lastTickLabel !== '—')
            ? `<div class="tv-mcp-meta"><span>Last tick</span><span>${_esc(info.lastTickLabel)}</span></div>` : '';
        const hoursRow = info.sessionLabel
            ? `<div class="tv-mcp-meta"><span>Regular hours</span><span>${_esc(info.sessionLabel)}</span></div>` : '';
        const nextRow = info.nextHolLabel
            ? `<div class="tv-mcp-meta"><span>Next holiday</span><span>${_esc(info.nextHolLabel)}</span></div>` : '';
        const todayRow = info.todayEvLabel
            ? `<div class="tv-mcp-meta tv-mcp-today" style="cursor:pointer" title="Click to open today's events"><span>Today</span><span>${_esc(info.todayEvLabel)}</span></div>` : '';
        const evRow = info.nextEventLabel
            ? `<div class="tv-mcp-meta tv-mcp-ev" title="${_esc(info.nextEventFull ? `${info.nextEventFull} — Click to open Economic Events` : 'Click to open Economic Events')}"><span>Next high</span><span>${_esc(info.nextEventLabel)}</span></div>` : '';
        if (pop.hasAttribute('title')) pop.removeAttribute('title');
        const nextHtml = `<div class="tv-mcp-head"><span class="tv-mcp-head-l"><span class="tv-mcp-dot" style="background:${_esc(info.dotColor)}"></span><span>${_esc(info.title)}</span></span>${brokerTag}</div>`
            + `<div class="tv-mcp-subt">${_esc(info.subtitle || info.reason)}</div>`
            + warnBox + heroBox + tickRow + hoursRow + nextRow + todayRow + evRow
            + `<button type="button" class="tv-mcp-cal-btn">Holiday calendar →</button>`;
        // Skip DOM rewrite when nothing changed so hover/focus never flickers or jitters.
        if (pop.dataset.htmlSig === nextHtml) return;
        pop.dataset.htmlSig = nextHtml;
        pop.innerHTML = nextHtml;
        const openCalTab = (tabName) => {
            _closePopover(_getIframeDoc());
            const openModal = () => globalScope.TVHolidayCalendarModal?.open?.(info.sym, info.mkt, tabName ? { tab: tabName } : null);
            if (globalScope.TVHolidayCalendarModal) openModal();
            else if (typeof globalScope.TVLazyLoadFeature === 'function') {
                globalScope.TVLazyLoadFeature('features/holiday_calendar_modal.js?v=20261225hcme', { immediate: true }).then(openModal).catch(() => {});
            }
        };
        const tdEl = pop.querySelector('.tv-mcp-today');
        if (tdEl) tdEl.onclick = (e) => { e.preventDefault(); e.stopPropagation(); openCalTab('events'); };
        const evEl = pop.querySelector('.tv-mcp-ev');
        if (evEl) evEl.onclick = (e) => { e.preventDefault(); e.stopPropagation(); openCalTab('events'); };
        const calBtn = pop.querySelector('.tv-mcp-cal-btn');
        if (calBtn) calBtn.onclick = (e) => { e.preventDefault(); e.stopPropagation(); openCalTab('calendar'); };
    }

    function _togglePopover(idoc, btn) {
        if (state.popOpen) { _closePopover(idoc); return; }
        refresh();
        if (globalScope.TVMarketEvents?.ensureLoaded) {
            globalScope.TVMarketEvents.ensureLoaded(globalScope.MT5API);
        } else if (typeof globalScope.TVLazyLoadFeature === 'function') {
            globalScope.TVLazyLoadFeature('features/market_events.js?v=20261225me7')
                .then(() => globalScope.TVMarketEvents?.ensureLoaded?.(globalScope.MT5API))
                .catch(() => {});
        }
        const info = state.lastInfo;
        if (!info || !idoc || !btn) { _closePopover(idoc); return; }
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
            const ch = globalScope.tvWidget?.activeChart?.();
            const ext = typeof ch?.symbolExt === 'function' ? ch.symbolExt() : null;
            const sym = ext?.full_name || ch?.symbol?.() || '';
            if (/^(NSE|BSE|MCX):/i.test(sym) && globalScope.TVMarketState?.pollFyersMarketStatus) {
                globalScope.TVMarketState.pollFyersMarketStatus(false, sym);
            }
            const mkt = (sym && typeof globalScope.getMarketStatus === 'function') ? globalScope.getMarketStatus(sym) : null;
            const info = buildStatusContent(sym, mkt, Date.now());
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
                        const dot = btn.querySelector('.tv-mc-dot');
                        if (dot && dot.style.background !== info.dotColor) dot.style.background = info.dotColor;
                        const lbl = btn.querySelector('.tv-mc-lbl');
                        if (lbl && lbl.textContent !== info.label) lbl.textContent = info.label;
                        let evEl = btn.querySelector('.tv-mc-ev');
                        if (info.evChip) {
                            if (!evEl) {
                                evEl = idoc.createElement('span');
                                evEl.className = 'tv-mc-ev';
                                evEl.onclick = (e) => {
                                    e.preventDefault(); e.stopPropagation(); _closePopover(idoc);
                                    const cur = state.lastInfo || info;
                                    const go = () => globalScope.TVHolidayCalendarModal?.open?.(cur.sym, cur.mkt, { tab: 'events' });
                                    if (globalScope.TVHolidayCalendarModal) go();
                                    else if (typeof globalScope.TVLazyLoadFeature === 'function') {
                                        globalScope.TVLazyLoadFeature('features/holiday_calendar_modal.js?v=20261225hcme', { immediate: true }).then(go).catch(() => {});
                                    }
                                };
                                btn.appendChild(evEl);
                            }
                            if (evEl.textContent !== info.evChip.text) evEl.textContent = info.evChip.text;
                            evEl.dataset.sev = info.evChip.severity;
                            evEl.title = info.evChip.tooltip;
                            evEl.style.display = 'inline-flex';
                        } else if (evEl) {
                            evEl.style.display = 'none';
                        }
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

    function _onStateEvt() { refresh(); }

    function install() {
        if (state.installed) { refresh(); return; }
        state.installed = true;
        _bindSymbolChange();
        if (!state.evtBound && typeof globalScope.addEventListener === 'function') {
            state.evtBound = true;
            globalScope.addEventListener('tv_market_state_changed', _onStateEvt);
            globalScope.addEventListener('tv_calendar_events_updated', _onStateEvt);
        }
        refresh();
        if (globalScope.TVMarketEvents?.ensureLoaded) {
            globalScope.TVMarketEvents.ensureLoaded(globalScope.MT5API);
        } else if (typeof globalScope.TVLazyLoadFeature === 'function') {
            globalScope.TVLazyLoadFeature('features/market_events.js?v=20261225me7')
                .then(() => globalScope.TVMarketEvents?.ensureLoaded?.(globalScope.MT5API))
                .catch(() => {});
        }
        if (globalScope.TVMarketEventAlerts?.install) {
            globalScope.TVMarketEventAlerts.install();
        } else if (typeof globalScope.TVLazyLoadFeature === 'function') {
            globalScope.TVLazyLoadFeature('features/market_event_alerts.js?v=20261225mea2')
                .then(() => globalScope.TVMarketEventAlerts?.install?.())
                .catch(() => {});
        }
        if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
            document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
        }
        state.timer = setInterval(() => { _bindSymbolChange(); refresh(); }, POLL_INTERVAL_MS);
    }

    function destroy() {
        if (state.timer) { clearInterval(state.timer); state.timer = null; }
        if (state.evtBound && typeof globalScope.removeEventListener === 'function') {
            globalScope.removeEventListener('tv_market_state_changed', _onStateEvt);
            globalScope.removeEventListener('tv_calendar_events_updated', _onStateEvt);
            state.evtBound = false;
        }
        state.installed = false;
    }

    globalScope.TVMarketClosedBadge = {
        parseSessionSpec, computeNextOpenMs, formatCountdown, formatLocalOpen,
        buildBadgeContent, buildStatusContent, refresh, install, destroy,
    };

    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
        if (typeof window.TVOnChartReady === 'function') window.TVOnChartReady(install);
        else if (window.tvWidget && window.__tvChartReady) install();
    }
})(typeof window !== 'undefined' ? window : globalThis);
