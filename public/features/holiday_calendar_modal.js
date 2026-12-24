/* Redesigned Holiday Calendar Modal (`window.TVHolidayCalendarModal`).
 * Thin orchestrator loading modular styles, interactive Month/Year Calendar view,
 * Month-grouped Agenda lists, exchange/broker switcher, local 1D Observed scan,
 * Export JSON, and manual GitHub Gist backup. Zero `<head>` cost. */
(function (root) {
    'use strict';

    const MODAL_ID = 'tv-holiday-calendar-modal';
    const _esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const _shortName = (s) => String(s || '').replace(/\s*\((early close|Morning closed|Evening closed)\)\s*/gi, '').trim();
    const KIND_LABELS = {
        full: { txt: 'Closed', cls: 'full' },
        early_close: { txt: 'Early Close', cls: 'early_close' },
        morn_only: { txt: 'Eve Closed', cls: 'morn_only' },
        eve_only: { txt: 'Morn Closed', cls: 'eve_only' },
        special: { txt: 'Special Session', cls: 'special' },
    };

    let _partsPromise = null;
    function _ensureParts() {
        if (root.TVHolidayCalStyles && root.TVHolidayCalView && root.TVHolidayCalList && root.TVHolidayCalEvents && root.TVMarketEvents && root.TVMarketEventAlerts) return Promise.resolve();
        if (_partsPromise) return _partsPromise;
        if (typeof root.TVLazyLoadFeature === 'function') {
            _partsPromise = Promise.all([
                root.TVLazyLoadFeature('features/holiday_calendar/styles.js?v=20261225hcs9', { immediate: true }),
                root.TVLazyLoadFeature('features/holiday_calendar/calendar_view.js?v=20261225hcv3', { immediate: true }),
                root.TVLazyLoadFeature('features/holiday_calendar/list_view.js?v=20261225hcl3', { immediate: true }),
                root.TVLazyLoadFeature('features/market_events.js?v=20261225me7', { immediate: true }),
                root.TVLazyLoadFeature('features/market_event_alerts.js?v=20261225mea2', { immediate: true }),
                root.TVLazyLoadFeature('features/holiday_calendar/events_view.js?v=20261225hce6', { immediate: true }),
            ]).catch(() => { _partsPromise = null; });
            return _partsPromise;
        }
        return Promise.resolve();
    }

    function _fmtDate(ymd, tz) {
        const ms = Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(4, 6)) - 1, Number(ymd.slice(6, 8)), 12, 0, 0);
        try { return new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: tz || 'Etc/UTC' }).format(new Date(ms)); }
        catch (_) { return `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}`; }
    }

    function _fmtImpactTime(entry, tz, calType) {
        if (entry.kind === 'full') return 'Closed all day';
        const isGlobal = calType === 'METALS_ENERGY' || calType === 'US_INDICES';
        if (entry.closeMs) {
            try {
                const t = new Intl.DateTimeFormat('en-US', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: tz || 'Etc/UTC' }).format(new Date(entry.closeMs));
                const off = (new Intl.DateTimeFormat('en-US', { timeZone: tz || 'Etc/UTC', timeZoneName: 'shortOffset' }).formatToParts(new Date(entry.closeMs)).find((p) => p.type === 'timeZoneName')?.value || '').replace(/^GMT/, 'UTC');
                return `Closes ${t === '24:00' ? '00:00' : t}${off ? ` ${off}` : ''}`;
            } catch (_) {}
        }
        if (entry.sessionRange) {
            const parts = entry.sessionRange.split(',').map((s) => {
                const m = s.trim().match(/^(\d{2})(\d{2})-(\d{2})(\d{2})$/);
                return m ? `${m[1]}:${m[2]}–${m[3]}:${m[4]}` : s.trim();
            });
            const label = isGlobal ? `${parts.join(', ')} UTC` : `Open ${parts.join(', ')} IST`;
            return entry.note ? `${label} · ${entry.note}` : label;
        }
        if (entry.kind === 'special') return entry.note || 'Special live trading session (timings TBD)';
        return KIND_LABELS[entry.kind]?.txt || 'Modified hours';
    }

    async function _scanLocalObservedGaps(sym, officialSet, tz) {
        const bare = String(sym || '').split(':').pop().toUpperCase().trim();
        try {
            let bars = [], sourceTag = 'local cache';
            const ps = root.TVPartitionStore;
            if (ps?.listManifests && ps?.readBars) {
                const mans = await ps.listManifests();
                const hit = (mans || []).find((m) => m && String(m.symbol || '').toUpperCase() === bare && String(m.res || '').toUpperCase() === 'D');
                if (hit) {
                    const out = await ps.readBars(hit.broker, hit.symbol, 'D', 0, Math.floor(Date.now() / 1000) + 86400);
                    if (out?.bars?.length) { bars = out.bars; sourceTag = `OPFS v3 (${hit.broker})`; }
                }
            }
            const bc = root.TVBarCache;
            if (!bars.length && bc?.listAllCaches && bc?.readBars) {
                const all = await bc.listAllCaches();
                const match = (all || []).find((m) => m && String(m.symbol || '').toUpperCase() === bare && String(m.res || '').toUpperCase() === 'D');
                if (match) {
                    const out = await bc.readBars(match.broker, match.symbol, 'D', 0, Math.floor(Date.now() / 1000) + 86400);
                    const arr = Array.isArray(out) ? out : (out?.allBars?.length ? out.allBars : (out?.bars || []));
                    if (arr.length) { bars = arr; sourceTag = `IDB (${match.broker})`; }
                }
            }
            if (!bars.length && root._barsCache) {
                const bk = bare.replace(/[^A-Z0-9]/g, '');
                const k = Object.keys(root._barsCache).find((key) => key.toUpperCase().replace(/[^A-Z0-9]/g, '').includes(bk) && /[_:]1?D$/.test(key.toUpperCase()));
                if (k && root._barsCache[k]?.length) { bars = root._barsCache[k]; sourceTag = 'chart memory'; }
            }
            if (!Array.isArray(bars) || bars.length < 5) return { ok: false, barCount: 0, gaps: [] };
            const seenDays = new Set();
            const dtf = new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'Etc/UTC' });
            const shiftMs = (tz === 'Etc/UTC' || !tz) ? 4 * 3600000 : 0;
            for (const b of bars) {
                const ms = Number(b.time || 0);
                if (!ms) continue;
                seenDays.add(dtf.format(new Date((ms < 1e11 ? ms * 1000 : ms) + shiftMs)).replace(/-/g, ''));
            }
            const sorted = Array.from(seenDays).sort();
            const endYmd = sorted[sorted.length - 1];
            const startMs = Date.UTC(Number(sorted[0].slice(0, 4)), Number(sorted[0].slice(4, 6)) - 1, Number(sorted[0].slice(6, 8)));
            const endMs = Date.UTC(Number(endYmd.slice(0, 4)), Number(endYmd.slice(4, 6)) - 1, Number(endYmd.slice(6, 8)));
            const found = [];
            for (let t = startMs; t <= endMs; t += 86400000) {
                const dt = new Date(t);
                const dow = dt.getUTCDay();
                const ymd = `${dt.getUTCFullYear()}${String(dt.getUTCMonth() + 1).padStart(2, '0')}${String(dt.getUTCDate()).padStart(2, '0')}`;
                const dayName = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][dow];
                if (dow === 0 || dow === 6) {
                    // Weekend live bar detected (Union Budget Sat/Sun, DR Sat drill, Muhurat weekend)!
                    if (seenDays.has(ymd)) found.push({ ymd, dayName, kind: 'special', officialName: officialSet[ymd] || 'Live weekend session (observed in 1D bars)' });
                    continue;
                }
                if (!seenDays.has(ymd)) found.push({ ymd, dayName, kind: officialSet[ymd] ? 'full' : 'extra', officialName: officialSet[ymd] || '' });
            }
            return { ok: true, sourceTag, barCount: bars.length, from: sorted[0], to: endYmd, totalGaps: found.length, gaps: found.reverse().slice(0, 250) };
        } catch (_) { return { ok: false, barCount: 0, gaps: [] }; }
    }

    function _exportJson() {
        const blob = new Blob([JSON.stringify(root.TVMarketHolidaysData || {}, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = `market_holidays_archive_${new Date().toISOString().slice(0, 10)}.json`;
        document.body.appendChild(a); a.click();
        setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 400);
    }

    async function _backupGist(btn) {
        const tok = (() => { try { return localStorage.getItem('tv_github_token') || localStorage.getItem('gh_token') || ''; } catch (_) { return ''; } })();
        if (!tok) { btn.textContent = 'No GH token'; setTimeout(() => { btn.textContent = 'Gist'; }, 2000); return; }
        btn.disabled = true; btn.textContent = 'Saving…';
        try {
            const gid = (() => { try { return localStorage.getItem('tv_holidays_gist_id') || ''; } catch (_) { return ''; } })();
            const res = await fetch(gid ? `https://api.github.com/gists/${encodeURIComponent(gid)}` : 'https://api.github.com/gists', {
                method: gid ? 'PATCH' : 'POST',
                headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json', Accept: 'application/vnd.github+json' },
                body: JSON.stringify({ description: 'TV-App Append-Only Market Holiday Archive', public: false, files: { 'market_holidays_archive.json': { content: JSON.stringify(root.TVMarketHolidaysData || {}, null, 2) } } }),
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const j = await res.json();
            if (j?.id) { try { localStorage.setItem('tv_holidays_gist_id', String(j.id)); } catch (_) {} }
            btn.textContent = 'Saved ✓';
        } catch (_) { btn.textContent = 'Failed'; }
        finally { btn.disabled = false; setTimeout(() => { btn.textContent = 'Gist'; }, 2200); }
    }

    let _evEvtHandler = null;
    function close() {
        if (_evEvtHandler && typeof root.removeEventListener === 'function') {
            root.removeEventListener('tv_calendar_events_updated', _evEvtHandler);
            _evEvtHandler = null;
        }
        const el = typeof document !== 'undefined' ? document.getElementById(MODAL_ID) : null;
        if (el) el.remove();
    }

    async function open(rawSym, mkt = null, opts = null) {
        if (typeof document === 'undefined') return;
        close();
        await _ensureParts();
        root.TVHolidayCalStyles?.ensureCss?.();
        const mh = root.TVMarketHolidays;
        if (!mh) return;
        if (mh.ensureDataLoaded) await mh.ensureDataLoaded();

        const homeCalType = mh.classifySymbolCalendar(rawSym);
        const nowMs = Date.now();
        let selectedCal = homeCalType;
        let activeTab = (opts && opts.tab) ? String(opts.tab) : 'calendar'; // 'calendar' | 'upcoming' | 'history' | 'observed' | 'events'
        let calMode = 'month';      // 'month' | 'year'
        let yearFilter = 'ALL';
        let evScope = 'ticker';     // 'ticker' | 'all'
        let evPriority = 'all';     // 'all' | 'high' | 'moderate' | 'low' | 'holiday'
        let evWindow = 'upcoming';  // 'upcoming' | 'past'
        const obsByCal = {};
        let chartTz = '';
        try { const id = root.tvWidget?.activeChart?.()?.getTimezoneApi?.()?.getTimezone?.()?.id; if (id && id !== 'exchange') chartTz = String(id); } catch (_) {}

        const initList = mh.getHolidaysList(rawSym, { nowMs, tz: String(mkt?.timezone || ''), calType: homeCalType });
        let viewY = Number(initList.todayYmd.slice(0, 4));
        let viewM = Number(initList.todayYmd.slice(4, 6));
        let selectedYmd = initList.todayYmd;

        const wrap = document.createElement('div');
        wrap.id = MODAL_ID; wrap.setAttribute('role', 'dialog'); wrap.setAttribute('aria-modal', 'true');

        const paint = () => {
            const prevBody = wrap.querySelector('.hc-body');
            const prevScrollTop = prevBody ? prevBody.scrollTop : 0;
            const isHome = selectedCal === homeCalType;
            const calDef = (mh.ALL_CALENDARS || []).find((c) => c.id === selectedCal) || null;
            const targetSym = isHome ? rawSym : (calDef?.sample || rawSym);
            const tz = isHome ? String(mkt?.timezone || calDef?.tz || 'Etc/UTC') : String(calDef?.tz || 'Etc/UTC');
            const effChartTz = chartTz || tz;
            const baseSess = isHome ? String(mkt?.session || '') : '';
            const list = mh.getHolidaysList(targetSym, { nowMs, baseSession: baseSess, tz, calType: selectedCal });
            const nextHol = mh.getNextHoliday(targetSym, nowMs, baseSess, tz, selectedCal);
            const todaySt = (isHome && root.TVMarketState?.resolve) ? root.TVMarketState.resolve(rawSym, mkt, { nowMs }) : null;
            const byYmd = {}, officialByYmd = {};
            for (const e of list.all) { byYmd[e.ymd] = e; officialByYmd[e.ymd] = e.name; }
            const allYears = Array.from(new Set(list.all.map((e) => e.year))).sort((a, b) => a - b);
            const minYear = allYears[0] || viewY, maxYear = allYears[allYears.length - 1] || viewY;
            const fmtDate = (y) => _fmtDate(y, tz);
            const fmtImpact = (r) => _fmtImpactTime(r, effChartTz, selectedCal);

            const todayDot = list.todayEntry ? (list.todayEntry.kind === 'full' ? '#ef4444' : (list.todayEntry.kind === 'early_close' ? '#f59e0b' : (list.todayEntry.kind === 'special' ? '#10b981' : '#0ea5e9'))) : (todaySt?.isOpen === false ? '#94a3b8' : '#10b981');
            const todayVal = list.todayEntry ? _shortName(list.todayEntry.name) : (todaySt?.isOpen === false ? 'Closed' : 'Trading day');
            const todaySub = list.todayEntry ? fmtImpact(list.todayEntry) : (isHome ? (todaySt?.isOpen ? 'Live session' : (todaySt?.reason || 'Regular close')) : tz.replace(/^Etc\//, ''));
            const todayTzTag = tz === 'Etc/UTC' ? ' · UTC' : ' · IST';
            const nextVal = nextHol ? _shortName(nextHol.name) : 'None scheduled';
            const nextSub = nextHol ? `${fmtDate(nextHol.ymd)} (${nextHol.dayName}) · ${fmtImpact(nextHol)}` : 'No upcoming closures';
            const nextCd = nextHol ? `<span class="hc-cd-pill">in ${nextHol.daysAway}d</span>` : '';

            const swHtml = (mh.ALL_CALENDARS || []).map((c) => {
                const dot = c.id === homeCalType ? `<span class="hc-sw-dot" title="Active chart"></span>` : '';
                return `<button type="button" class="hc-sw${selectedCal === c.id ? ' active' : ''}" data-cal="${c.id}">${dot}${_esc(c.label)}</button>`;
            }).join('');

            const histYears = Array.from(new Set(list.history.map((h) => h.year))).sort((a, b) => b - a);
            const histRows = yearFilter === 'ALL' ? list.history : list.history.filter((h) => String(h.year) === String(yearFilter));
            const tabRight = activeTab === 'calendar'
                ? `<div class="hc-tab-right"><div class="hc-seg"><button type="button" data-cmode="month"${calMode === 'month' ? ' class="active"' : ''}>Month</button><button type="button" data-cmode="year"${calMode === 'year' ? ' class="active"' : ''}>Year</button></div></div>`
                : (activeTab === 'history' ? `<div class="hc-tab-right"><select class="hc-yr-sel" aria-label="Filter year"><option value="ALL"${yearFilter === 'ALL' ? ' selected' : ''}>All (${histYears.length}y)</option>${histYears.map((y) => `<option value="${y}"${String(yearFilter) === String(y) ? ' selected' : ''}>${y}</option>`).join('')}</select></div>` : '');

            let bodyHtml = '';
            if (activeTab === 'calendar') {
                const cCtx = { year: viewY, month: viewM, todayYmd: list.todayYmd, selectedYmd, byYmd, fmtDate, fmtImpact, kindLabels: KIND_LABELS, minYear, maxYear };
                bodyHtml = calMode === 'year' ? (root.TVHolidayCalView?.renderYearView?.(cCtx) || '') : (root.TVHolidayCalView?.renderMonthView?.(cCtx) || '');
            } else if (activeTab === 'upcoming') {
                bodyHtml = root.TVHolidayCalList?.renderGroupedList?.(list.upcoming, { todayYmd: list.todayYmd, fmtImpact, kindLabels: KIND_LABELS, emptyMsg: 'No upcoming holidays scheduled.' }) || '';
            } else if (activeTab === 'history') {
                bodyHtml = root.TVHolidayCalList?.renderGroupedList?.(histRows, { todayYmd: list.todayYmd, fmtImpact, kindLabels: KIND_LABELS, emptyMsg: 'No historical holidays for this year.' }) || '';
            } else if (activeTab === 'events') {
                bodyHtml = root.TVHolidayCalEvents?.renderEventsView?.({ sym: targetSym, scope: evScope, priority: evPriority, evWindow, tz: effChartTz, nowMs: Date.now() }) || '';
            } else {
                bodyHtml = root.TVHolidayCalList?.renderObservedList?.(obsByCal[selectedCal], { todayYmd: list.todayYmd, sym: targetSym }) || '';
            }

            const srcLink = list.meta.url ? `<a href="${_esc(list.meta.url)}" target="_blank" rel="noopener noreferrer">Source ↗</a>` : '';
            const titleText = isHome ? rawSym : (calDef?.label || selectedCal);
            const verifiedChip = `<span class="hc-src-badge">Verified ${_esc(list.meta.verifiedAt)}</span>`;

            wrap.innerHTML = `<div class="hc-card">
                <div class="hc-head">
                    <div>
                        <div class="hc-title">${_esc(titleText)} ${verifiedChip}</div>
                        <div class="hc-sub"><span>${_esc(list.meta.label)}</span>${srcLink}</div>
                    </div>
                    <button type="button" class="hc-close" aria-label="Close">×</button>
                </div>
                <div class="hc-switcher" role="tablist">${swHtml}</div>
                <div class="hc-cards">
                    <div class="hc-stat"><div class="hc-stat-top"><span class="hc-stat-k">Today · ${_esc(fmtDate(list.todayYmd))}${todayTzTag}</span></div><div class="hc-stat-v"><span class="hc-dot" style="background:${todayDot}"></span>${_esc(todayVal)}</div><div class="hc-stat-s">${_esc(todaySub)}</div></div>
                    <div class="hc-stat"><div class="hc-stat-top"><span class="hc-stat-k">Next Holiday</span>${nextCd}</div><div class="hc-stat-v">${_esc(nextVal)}</div><div class="hc-stat-s">${_esc(nextSub)}</div></div>
                </div>
                <div class="hc-tabs">
                    <button type="button" class="hc-tab${activeTab === 'calendar' ? ' active' : ''}" data-tab="calendar">Calendar</button>
                    <button type="button" class="hc-tab${activeTab === 'events' ? ' active' : ''}" data-tab="events">${(() => { const tc = root.TVMarketEvents?.getEventSummary?.(targetSym, nowMs, effChartTz)?.todayCount || 0; return tc > 0 ? `Events (${tc} today)` : 'Events'; })()}</button>
                    <button type="button" class="hc-tab${activeTab === 'upcoming' ? ' active' : ''}" data-tab="upcoming">Upcoming (${list.upcoming.length})</button>
                    <button type="button" class="hc-tab${activeTab === 'history' ? ' active' : ''}" data-tab="history">History (${list.history.length})</button>
                    <button type="button" class="hc-tab${activeTab === 'observed' ? ' active' : ''}" data-tab="observed">Observed</button>
                    ${tabRight}
                </div>
                <div class="hc-body">${bodyHtml}</div>
                <div class="hc-foot">
                    <span class="hc-foot-note" title="${_esc(list.meta.notes || '')}">Append-only archive · Saved in GitHub &amp; HF · ${_esc(effChartTz.replace(/^Etc\//, ''))}</span>
                    <div class="hc-foot-acts">
                        <button type="button" class="hc-act" data-act="export">Export JSON</button>
                        <button type="button" class="hc-act" data-act="gist">Gist</button>
                    </div>
                </div>
            </div>`;

            wrap.querySelector('.hc-close').onclick = close;
            wrap.querySelectorAll('.hc-sw').forEach((b) => { b.onclick = () => { selectedCal = b.dataset.cal; yearFilter = 'ALL'; paint(); }; });
            wrap.querySelectorAll('.hc-tab').forEach((b) => {
                b.onclick = () => {
                    activeTab = b.dataset.tab;
                    paint();
                    if (activeTab === 'events') root.TVMarketEvents?.ensureLoaded?.(root.MT5API);
                };
            });
            wrap.querySelectorAll('[data-cmode]').forEach((b) => { b.onclick = () => { calMode = b.dataset.cmode; paint(); }; });
            wrap.querySelectorAll('[data-mnav]').forEach((b) => {
                b.onclick = () => {
                    const v = b.dataset.mnav;
                    if (v === 'today') { viewY = Number(list.todayYmd.slice(0, 4)); viewM = Number(list.todayYmd.slice(4, 6)); selectedYmd = list.todayYmd; }
                    else { viewM += Number(v); if (viewM < 1) { viewM = 12; viewY--; } if (viewM > 12) { viewM = 1; viewY++; } }
                    paint();
                };
            });
            wrap.querySelectorAll('[data-ynav]').forEach((b) => {
                b.onclick = () => {
                    const v = b.dataset.ynav;
                    viewY = v === 'today' ? Number(list.todayYmd.slice(0, 4)) : Math.min(maxYear, Math.max(minYear, viewY + Number(v)));
                    paint();
                };
            });
            wrap.querySelectorAll('[data-zoom-mo]').forEach((b) => { b.onclick = () => { viewM = Number(b.dataset.zoomMo); calMode = 'month'; paint(); }; });
            wrap.querySelectorAll('[data-ymd]').forEach((b) => { b.onclick = () => { selectedYmd = b.dataset.ymd; paint(); }; });
            wrap.querySelectorAll('[data-jump-ymd]').forEach((b) => {
                b.onclick = () => {
                    const y = b.dataset.jumpYmd;
                    viewY = Number(y.slice(0, 4)); viewM = Number(y.slice(4, 6)); selectedYmd = y;
                    activeTab = 'calendar'; calMode = 'month'; paint();
                };
            });
            const yrSel = wrap.querySelector('.hc-yr-sel');
            if (yrSel) yrSel.onchange = () => { yearFilter = yrSel.value; paint(); };
            wrap.querySelector('[data-act="export"]').onclick = _exportJson;
            wrap.querySelector('[data-act="gist"]').onclick = (e) => _backupGist(e.currentTarget);
            wrap.querySelectorAll('[data-ev-scope]').forEach((b) => { b.onclick = () => { evScope = b.dataset.evScope; root.TVMarketEventAlerts?.setConfig?.({ scope: evScope }); }; });
            wrap.querySelectorAll('[data-ev-win]').forEach((b) => { b.onclick = () => { evWindow = b.dataset.evWin; paint(); }; });
            wrap.querySelectorAll('[data-ev-pri]').forEach((b) => { b.onclick = () => { evPriority = b.dataset.evPri; paint(); }; });
            wrap.querySelectorAll('[data-ev-refresh]').forEach((b) => { b.onclick = () => { root.TVMarketEvents?.ensureLoaded?.(root.MT5API, { force: true }); }; });
            wrap.querySelectorAll('[data-al-toggle]').forEach((b) => {
                b.onclick = () => {
                    const k = b.dataset.alToggle;
                    const cur = root.TVMarketEventAlerts?.getConfig?.() || {};
                    root.TVMarketEventAlerts?.setConfig?.({ [k]: !cur[k] });
                };
            });
            wrap.querySelectorAll('[data-al-desk]').forEach((b) => { b.onclick = () => { root.TVMarketEventAlerts?.requestDesktopPermission?.().then(() => paint()); }; });
            wrap.querySelectorAll('[data-al-test]').forEach((b) => { b.onclick = () => { root.TVMarketEventAlerts?.triggerTestAlert?.(); }; });

            const nextBody = wrap.querySelector('.hc-body');
            if (nextBody && prevScrollTop > 0) nextBody.scrollTop = prevScrollTop;

            if (activeTab === 'observed' && !obsByCal[selectedCal]) {
                const sc = selectedCal;
                _scanLocalObservedGaps(targetSym, officialByYmd, tz).then((r) => { obsByCal[sc] = r; if (activeTab === 'observed' && selectedCal === sc) paint(); });
            }
        };

        let _lastEvSig = '';
        _evEvtHandler = (e) => {
            if (activeTab !== 'events' || typeof document === 'undefined' || !document.getElementById(MODAL_ID)) return;
            if (e?.detail?.config && !e?.detail?.fromStorage) { paint(); return; }
            const s = root.TVMarketEvents?.getState?.();
            const sig = s ? `${s.loading ? 1 : 0}:${s.available ? 1 : 0}:${s.updatedUtcMs}:${s.count}:${s.lastError}:${e?.detail?.fromStorage ? Date.now() : ''}` : '';
            if (sig && sig === _lastEvSig) return;
            _lastEvSig = sig;
            paint();
        };
        if (typeof root.addEventListener === 'function') root.addEventListener('tv_calendar_events_updated', _evEvtHandler);

        wrap.addEventListener('mousedown', (e) => { if (e.target === wrap) close(); });
        const onKey = (e) => { if (e.key === 'Escape') { close(); document.removeEventListener('keydown', onKey); } };
        document.addEventListener('keydown', onKey);
        paint();
        document.body.appendChild(wrap);
        if (activeTab === 'events') root.TVMarketEvents?.ensureLoaded?.(root.MT5API);
    }

    root.TVHolidayCalendarModal = { open, close };
    if (typeof module !== 'undefined' && module.exports) module.exports = { open, close };
})(typeof window !== 'undefined' ? window : globalThis);
