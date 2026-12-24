/* Per-Ticker Official Holiday Calendar Modal (`window.TVHolidayCalendarModal`).
 * Shows Today, Next Holiday, Source/Verified badge, Upcoming holidays,
 * multi-year History (2024–2027), and Observed on Chart (local 1D cache — 0 API calls).
 * Lazy-loaded on demand from the market status popover. Zero `<head>` cost, zero `localStorage`. */
(function (root) {
    'use strict';

    const MODAL_ID = 'tv-holiday-calendar-modal';
    const STYLE_ID = 'tv-holiday-calendar-css';
    const _esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

    const KIND_LABELS = {
        full: { txt: 'Full Closed', cls: 'full' },
        early_close: { txt: 'Early Close', cls: 'early' },
        morn_only: { txt: 'Evening Closed', cls: 'partial' },
        eve_only: { txt: 'Morning Closed', cls: 'partial' },
    };

    function _fmtDate(ymd, tz) {
        const ms = Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(4, 6)) - 1, Number(ymd.slice(6, 8)), 12, 0, 0);
        try {
            return new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: tz || 'Etc/UTC' }).format(new Date(ms));
        } catch (_) { return `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}`; }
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
            const m = entry.sessionRange.match(/^(\d{2})(\d{2})-(\d{2})(\d{2})$/);
            if (m) return isGlobal ? `${m[1]}:${m[2]}–${m[3]}:${m[4]} UTC` : `Open ${m[1]}:${m[2]}–${m[3]}:${m[4]} IST`;
        }
        return KIND_LABELS[entry.kind]?.txt || 'Modified hours';
    }

    function _ensureCss() {
        if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
        const st = document.createElement('style');
        st.id = STYLE_ID;
        st.textContent = `
            #${MODAL_ID} { position: fixed; inset: 0; z-index: 10020; display: flex; align-items: center; justify-content: center; background: rgba(0,0,0,0.48); padding: 16px; font: 400 13px/18px -apple-system,"system-ui","Trebuchet MS",Roboto,sans-serif; }
            #${MODAL_ID} .hc-card { width: min(680px, 100%); max-height: min(86vh, 720px); display: flex; flex-direction: column; border-radius: 10px; overflow: hidden; background: var(--tv-color-popup-background, #ffffff); color: var(--tv-color-popup-element-text, #131722); border: 1px solid rgba(120,123,134,0.28); box-shadow: 0 18px 48px rgba(0,0,0,0.32); }
            #${MODAL_ID} .hc-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 14px 16px 10px; border-bottom: 1px solid rgba(120,123,134,0.18); }
            #${MODAL_ID} .hc-title { font-size: 16px; font-weight: 600; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
            #${MODAL_ID} .hc-chip { font-size: 11px; font-weight: 600; padding: 2px 7px; border-radius: 5px; background: rgba(41,98,255,0.12); color: #2962ff; }
            #${MODAL_ID} .hc-sub { font-size: 11.5px; opacity: 0.72; margin-top: 3px; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
            #${MODAL_ID} .hc-sub a { color: #2962ff; text-decoration: none; }
            #${MODAL_ID} .hc-close { border: none; background: transparent; color: inherit; font-size: 20px; line-height: 1; padding: 4px 8px; border-radius: 6px; cursor: pointer; opacity: 0.72; }
            #${MODAL_ID} .hc-close:hover { background: rgba(120,123,134,0.15); opacity: 1; }
            #${MODAL_ID} .hc-cards { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; padding: 12px 16px 8px; }
            #${MODAL_ID} .hc-stat { border: 1px solid rgba(120,123,134,0.20); border-radius: 8px; padding: 9px 11px; background: rgba(120,123,134,0.04); }
            #${MODAL_ID} .hc-stat-k { font-size: 11px; text-transform: uppercase; letter-spacing: 0.04em; opacity: 0.62; margin-bottom: 3px; }
            #${MODAL_ID} .hc-stat-v { font-size: 13.5px; font-weight: 600; }
            #${MODAL_ID} .hc-stat-s { font-size: 11.5px; opacity: 0.72; margin-top: 2px; }
            #${MODAL_ID} .hc-tabs { display: flex; align-items: center; gap: 6px; padding: 6px 16px 0; border-bottom: 1px solid rgba(120,123,134,0.18); flex-wrap: wrap; }
            #${MODAL_ID} .hc-tab { border: none; background: transparent; color: inherit; padding: 7px 11px; font-size: 12.5px; font-weight: 600; cursor: pointer; opacity: 0.65; border-bottom: 2px solid transparent; margin-bottom: -1px; }
            #${MODAL_ID} .hc-tab.active { opacity: 1; color: #2962ff; border-bottom-color: #2962ff; }
            #${MODAL_ID} .hc-yrbar { display: flex; gap: 5px; margin-left: auto; padding-bottom: 6px; }
            #${MODAL_ID} .hc-yr { border: 1px solid rgba(120,123,134,0.25); background: transparent; color: inherit; border-radius: 5px; padding: 2px 8px; font-size: 11.5px; cursor: pointer; }
            #${MODAL_ID} .hc-yr.active { background: #2962ff; color: #fff; border-color: #2962ff; }
            #${MODAL_ID} .hc-body { overflow-y: auto; padding: 8px 16px 14px; flex: 1; min-height: 180px; }
            #${MODAL_ID} table { width: 100%; border-collapse: collapse; font-size: 12.5px; font-variant-numeric: tabular-nums; }
            #${MODAL_ID} th { text-align: left; font-size: 11px; text-transform: uppercase; letter-spacing: 0.03em; opacity: 0.58; padding: 6px 6px; border-bottom: 1px solid rgba(120,123,134,0.20); }
            #${MODAL_ID} td { padding: 7px 6px; border-bottom: 1px solid rgba(120,123,134,0.10); vertical-align: middle; }
            #${MODAL_ID} .hc-pill { display: inline-block; padding: 2px 6px; border-radius: 4px; font-size: 11px; font-weight: 600; white-space: nowrap; }
            #${MODAL_ID} .hc-pill.full { background: rgba(239,68,68,0.13); color: #dc2626; }
            #${MODAL_ID} .hc-pill.early { background: rgba(245,158,11,0.16); color: #d97706; }
            #${MODAL_ID} .hc-pill.partial { background: rgba(14,165,233,0.15); color: #0284c7; }
            #${MODAL_ID} .hc-pill.extra { background: rgba(168,85,247,0.15); color: #7c3aed; }
            #${MODAL_ID} .hc-note { font-size: 11.5px; opacity: 0.72; padding: 8px 16px; border-top: 1px solid rgba(120,123,134,0.16); background: rgba(120,123,134,0.03); }
            #${MODAL_ID} .hc-empty { padding: 28px 12px; text-align: center; opacity: 0.65; }
            @media (max-width: 520px) { #${MODAL_ID} .hc-cards { grid-template-columns: 1fr; } }
        `;
        document.head.appendChild(st);
    }

    async function _scanLocalObservedGaps(sym, officialSet, tz) {
        const bare = String(sym || '').split(':').pop().toUpperCase().trim();
        const found = [];
        try {
            let bars = [];
            const bc = root.TVBarCache;
            if (bc?.listAllCaches && bc?.readBars) {
                const all = await bc.listAllCaches();
                const match = (all || []).find((m) => m && String(m.symbol || '').toUpperCase() === bare && String(m.res || '').toUpperCase() === 'D');
                if (match) bars = await bc.readBars(match.broker, match.symbol, 'D', 0, Date.now());
            }
            if ((!bars || !bars.length) && root._barsCache) {
                const k = Object.keys(root._barsCache).find((key) => key.toUpperCase().includes(bare) && /[_:]D$/.test(key.toUpperCase()));
                if (k) bars = root._barsCache[k] || [];
            }
            if (!Array.isArray(bars) || bars.length < 5) return { ok: false, barCount: 0, gaps: [] };
            const seenDays = new Set();
            for (const b of bars) {
                const ms = Number(b.time || 0);
                if (!ms) continue;
                const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'Etc/UTC' }).format(new Date(ms)).replace(/-/g, '');
                seenDays.add(ymd);
            }
            const sorted = Array.from(seenDays).sort();
            const startMs = Date.UTC(Number(sorted[0].slice(0, 4)), Number(sorted[0].slice(4, 6)) - 1, Number(sorted[0].slice(6, 8)));
            const endYmd = sorted[sorted.length - 1];
            const endMs = Date.UTC(Number(endYmd.slice(0, 4)), Number(endYmd.slice(4, 6)) - 1, Number(endYmd.slice(6, 8)));
            const minScanMs = Math.max(startMs, endMs - 3 * 365 * 86400000);
            for (let t = minScanMs; t <= endMs; t += 86400000) {
                const dt = new Date(t);
                const dow = dt.getUTCDay();
                if (dow === 0 || dow === 6) continue;
                const ymd = `${dt.getUTCFullYear()}${String(dt.getUTCMonth() + 1).padStart(2, '0')}${String(dt.getUTCDate()).padStart(2, '0')}`;
                if (!seenDays.has(ymd)) {
                    found.push({
                        ymd,
                        dayName: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][dow],
                        officialName: officialSet[ymd] || '',
                    });
                }
            }
            return { ok: true, barCount: bars.length, from: sorted[0], to: endYmd, gaps: found.reverse().slice(0, 120) };
        } catch (_) {
            return { ok: false, barCount: 0, gaps: [] };
        }
    }

    function close() {
        const el = typeof document !== 'undefined' ? document.getElementById(MODAL_ID) : null;
        if (el) el.remove();
    }

    async function open(rawSym, mkt = null) {
        if (typeof document === 'undefined') return;
        close();
        _ensureCss();
        const mh = root.TVMarketHolidays;
        if (!mh) return;
        if (mh.ensureDataLoaded) await mh.ensureDataLoaded();

        const nowMs = Date.now();
        const baseSess = String(mkt?.session || '');
        const tz = String(mkt?.timezone || (mh.classifySymbolCalendar(rawSym) === 'NSE_BSE' || mh.classifySymbolCalendar(rawSym) === 'MCX' ? 'Asia/Kolkata' : 'Etc/UTC'));
        let chartTz = tz;
        try {
            const id = root.tvWidget?.activeChart?.()?.getTimezoneApi?.()?.getTimezone?.()?.id;
            if (id && id !== 'exchange') chartTz = String(id);
        } catch (_) {}

        const list = mh.getHolidaysList(rawSym, { nowMs, baseSession: baseSess, tz });
        const nextHol = mh.getNextHoliday(rawSym, nowMs, baseSess, tz);
        const todaySt = root.TVMarketState?.resolve ? root.TVMarketState.resolve(rawSym, mkt, { nowMs }) : null;
        const officialByYmd = {};
        for (const e of list.all) officialByYmd[e.ymd] = e.name;

        const wrap = document.createElement('div');
        wrap.id = MODAL_ID;
        wrap.setAttribute('role', 'dialog');
        wrap.setAttribute('aria-modal', 'true');
        let activeTab = 'upcoming';
        let yearFilter = 'ALL';
        let obsCache = null;

        const renderRows = (rows) => {
            if (!rows.length) return `<div class="hc-empty">No holidays found for this selection.</div>`;
            return `<table><thead><tr><th>Date</th><th>Day</th><th>Holiday</th><th>Impact</th><th>Session (${_esc(chartTz.replace(/^Etc\//, ''))})</th></tr></thead><tbody>`
                + rows.map((r) => {
                    const kl = KIND_LABELS[r.kind] || { txt: r.kind, cls: 'partial' };
                    const unver = r.isVerified === false ? ' <span style="opacity:.55;font-size:10px">(fallback)</span>' : '';
                    return `<tr><td>${_esc(_fmtDate(r.ymd, tz))}</td><td>${_esc(r.dayName)}</td><td>${_esc(r.name)}${unver}</td><td><span class="hc-pill ${kl.cls}">${_esc(kl.txt)}</span></td><td>${_esc(_fmtImpactTime(r, chartTz, list.calType))}</td></tr>`;
                }).join('')
                + `</tbody></table>`;
        };

        const renderObserved = () => {
            if (!obsCache) return `<div class="hc-empty">Scanning local 1D cache (0 API calls)…</div>`;
            if (!obsCache.ok) return `<div class="hc-empty">No local 1D bar cache found for ${_esc(rawSym)} yet. Load the 1D chart once to cross-check real broker closures against the official calendar.</div>`;
            if (!obsCache.gaps.length) return `<div class="hc-empty">Checked ${obsCache.barCount} local 1D bars (${_esc(_fmtDate(obsCache.from, tz))} → ${_esc(_fmtDate(obsCache.to, tz))}): zero weekday gaps found.</div>`;
            return `<div style="font-size:11.5px;opacity:.7;margin-bottom:6px">Read from local 1D cache (${obsCache.barCount} bars, ${_esc(_fmtDate(obsCache.from, tz))} → ${_esc(_fmtDate(obsCache.to, tz))}, 0 network calls):</div>`
                + `<table><thead><tr><th>Date</th><th>Day</th><th>Status</th><th>Calendar Match</th></tr></thead><tbody>`
                + obsCache.gaps.map((g) => `<tr><td>${_esc(_fmtDate(g.ymd, tz))}</td><td>${_esc(g.dayName)}</td><td>${g.officialName ? '<span class="hc-pill full">Official</span>' : '<span class="hc-pill extra">Broker Extra</span>'}</td><td>${_esc(g.officialName || 'No bar recorded (broker-specific closure or data gap)')}</td></tr>`).join('')
                + `</tbody></table>`;
        };

        const paint = () => {
            const years = Array.from(new Set(list.history.map((h) => h.year))).sort((a, b) => b - a);
            const histRows = yearFilter === 'ALL' ? list.history : list.history.filter((h) => String(h.year) === String(yearFilter));
            const todayVal = list.todayEntry ? list.todayEntry.name : (todaySt?.isOpen === false ? (todaySt.reason || 'Closed') : 'Normal trading day');
            const todaySub = list.todayEntry ? _fmtImpactTime(list.todayEntry, chartTz, list.calType) : (todaySt?.isOpen ? 'Live session active' : 'Regular session closed');
            const nextVal = nextHol ? `${nextHol.name}` : 'None scheduled';
            const nextSub = nextHol ? `${_fmtDate(nextHol.ymd, tz)} (${nextHol.dayName}) · in ${nextHol.daysAway}d · ${_fmtImpactTime(nextHol, chartTz, list.calType)}` : 'No upcoming holiday in loaded range';
            const srcLink = list.meta.url ? `<a href="${_esc(list.meta.url)}" target="_blank" rel="noopener noreferrer">Official source ↗</a>` : '';
            const yrBar = activeTab === 'history'
                ? `<div class="hc-yrbar">${['ALL', ...years].map((y) => `<button type="button" class="hc-yr${String(yearFilter) === String(y) ? ' active' : ''}" data-yr="${y}">${y === 'ALL' ? 'All' : y}</button>`).join('')}</div>`
                : '';

            wrap.innerHTML = `<div class="hc-card">
                <div class="hc-head">
                    <div>
                        <div class="hc-title">${_esc(rawSym)} <span class="hc-chip">${_esc(list.calType.replace('_', '/'))}</span></div>
                        <div class="hc-sub"><span>${_esc(list.meta.label)}</span><span>· Verified ${_esc(list.meta.verifiedAt)}</span>${srcLink}</div>
                    </div>
                    <button type="button" class="hc-close" aria-label="Close">×</button>
                </div>
                <div class="hc-cards">
                    <div class="hc-stat"><div class="hc-stat-k">Today · ${_esc(_fmtDate(list.todayYmd, tz))}</div><div class="hc-stat-v">${_esc(todayVal)}</div><div class="hc-stat-s">${_esc(todaySub)}</div></div>
                    <div class="hc-stat"><div class="hc-stat-k">Next Holiday</div><div class="hc-stat-v">${_esc(nextVal)}</div><div class="hc-stat-s">${_esc(nextSub)}</div></div>
                </div>
                <div class="hc-tabs">
                    <button type="button" class="hc-tab${activeTab === 'upcoming' ? ' active' : ''}" data-tab="upcoming">Upcoming (${list.upcoming.length})</button>
                    <button type="button" class="hc-tab${activeTab === 'history' ? ' active' : ''}" data-tab="history">History (${list.history.length})</button>
                    <button type="button" class="hc-tab${activeTab === 'observed' ? ' active' : ''}" data-tab="observed">Observed on Chart</button>
                    ${yrBar}
                </div>
                <div class="hc-body">${activeTab === 'upcoming' ? renderRows(list.upcoming) : (activeTab === 'history' ? renderRows(histRows) : renderObserved())}</div>
                <div class="hc-note">${_esc(list.meta.notes || 'Zero live API polling — cached locally per build.')}</div>
            </div>`;

            wrap.querySelector('.hc-close').onclick = close;
            wrap.querySelectorAll('.hc-tab').forEach((b) => {
                b.onclick = () => {
                    activeTab = b.dataset.tab;
                    paint();
                    if (activeTab === 'observed' && !obsCache) {
                        _scanLocalObservedGaps(rawSym, officialByYmd, tz).then((r) => { obsCache = r; if (activeTab === 'observed') paint(); });
                    }
                };
            });
            wrap.querySelectorAll('.hc-yr').forEach((b) => { b.onclick = () => { yearFilter = b.dataset.yr; paint(); }; });
        };

        wrap.addEventListener('mousedown', (e) => { if (e.target === wrap) close(); });
        const onKey = (e) => { if (e.key === 'Escape') { close(); document.removeEventListener('keydown', onKey); } };
        document.addEventListener('keydown', onKey);
        paint();
        document.body.appendChild(wrap);
    }

    root.TVHolidayCalendarModal = { open, close };
    if (typeof module !== 'undefined' && module.exports) module.exports = { open, close };
})(typeof window !== 'undefined' ? window : globalThis);
