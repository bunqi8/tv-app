/* Per-Ticker Official Holiday Calendar Modal (`window.TVHolidayCalendarModal`).
 * Opens on the active ticker by default with an instant exchange/broker switcher
 * (NSE/BSE, MCX, MT5 Metals/Energy, US Indices, Forex, Crypto), full append-only
 * history (2020–2027 India, 2004–2030 Global), OPFS v3 1D Observed scan (0 API calls),
 * local JSON export, and manual-only GitHub Gist backup. Zero `<head>` cost. */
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
            #${MODAL_ID} { position: fixed; inset: 0; z-index: 10020; display: flex; align-items: center; justify-content: center; background: rgba(0,0,0,0.48); padding: 14px; font: 400 13px/18px -apple-system,"system-ui","Trebuchet MS",Roboto,sans-serif; }
            #${MODAL_ID} .hc-card { width: min(760px, 100%); max-height: min(88vh, 760px); display: flex; flex-direction: column; border-radius: 10px; overflow: hidden; background: var(--tv-color-popup-background, #ffffff); color: var(--tv-color-popup-element-text, #131722); border: 1px solid rgba(120,123,134,0.28); box-shadow: 0 18px 48px rgba(0,0,0,0.32); }
            #${MODAL_ID} .hc-head { flex-shrink: 0; display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 13px 16px 9px; border-bottom: 1px solid rgba(120,123,134,0.16); }
            #${MODAL_ID} .hc-title { font-size: 16px; font-weight: 600; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
            #${MODAL_ID} .hc-chip { font-size: 11px; font-weight: 600; padding: 2px 7px; border-radius: 5px; background: rgba(41,98,255,0.12); color: #2962ff; }
            #${MODAL_ID} .hc-sub { font-size: 11.5px; opacity: 0.72; margin-top: 3px; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
            #${MODAL_ID} .hc-sub a { color: #2962ff; text-decoration: none; }
            #${MODAL_ID} .hc-close { border: none; background: transparent; color: inherit; font-size: 20px; line-height: 1; padding: 4px 8px; border-radius: 6px; cursor: pointer; opacity: 0.72; }
            #${MODAL_ID} .hc-close:hover { background: rgba(120,123,134,0.15); opacity: 1; }
            #${MODAL_ID} .hc-switcher { flex-shrink: 0; display: flex; gap: 6px; padding: 8px 16px; overflow-x: auto; border-bottom: 1px solid rgba(120,123,134,0.14); background: rgba(120,123,134,0.03); }
            #${MODAL_ID} .hc-sw { border: 1px solid rgba(120,123,134,0.24); background: transparent; color: inherit; border-radius: 999px; padding: 3px 10px; font-size: 11.5px; font-weight: 500; white-space: nowrap; cursor: pointer; }
            #${MODAL_ID} .hc-sw:hover { background: rgba(120,123,134,0.10); }
            #${MODAL_ID} .hc-sw.active { background: #2962ff; color: #fff; border-color: #2962ff; font-weight: 600; }
            #${MODAL_ID} .hc-cards { flex-shrink: 0; display: grid; grid-template-columns: 1fr 1fr; gap: 10px; padding: 11px 16px 7px; }
            #${MODAL_ID} .hc-stat { border: 1px solid rgba(120,123,134,0.20); border-radius: 8px; padding: 8px 11px; background: rgba(120,123,134,0.04); }
            #${MODAL_ID} .hc-stat-k { font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.04em; opacity: 0.62; margin-bottom: 2px; }
            #${MODAL_ID} .hc-stat-v { font-size: 13.5px; font-weight: 600; }
            #${MODAL_ID} .hc-stat-s { font-size: 11.5px; opacity: 0.72; margin-top: 2px; }
            #${MODAL_ID} .hc-tabs { flex-shrink: 0; display: flex; align-items: center; gap: 4px; padding: 4px 16px 0; border-bottom: 1px solid rgba(120,123,134,0.18); flex-wrap: wrap; }
            #${MODAL_ID} .hc-tab { border: none; background: transparent; color: inherit; padding: 7px 11px; font-size: 12.5px; font-weight: 600; cursor: pointer; opacity: 0.65; border-bottom: 2px solid transparent; margin-bottom: -1px; }
            #${MODAL_ID} .hc-tab.active { opacity: 1; color: #2962ff; border-bottom-color: #2962ff; }
            #${MODAL_ID} .hc-yrbar { display: flex; align-items: center; gap: 4px; margin-left: auto; padding-bottom: 6px; flex-wrap: wrap; max-width: 100%; }
            #${MODAL_ID} .hc-yr-sel { border: 1px solid rgba(120,123,134,0.28); background: var(--tv-color-popup-background, #fff); color: inherit; border-radius: 5px; padding: 2px 6px; font-size: 11.5px; }
            #${MODAL_ID} .hc-body { overflow-y: auto; padding: 8px 16px 12px; flex: 1; min-height: 190px; }
            #${MODAL_ID} table { width: 100%; border-collapse: collapse; font-size: 12.5px; font-variant-numeric: tabular-nums; }
            #${MODAL_ID} th { text-align: left; font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.03em; opacity: 0.58; padding: 6px 6px; border-bottom: 1px solid rgba(120,123,134,0.20); position: sticky; top: 0; background: var(--tv-color-popup-background, #fff); }
            #${MODAL_ID} td { padding: 6px 6px; border-bottom: 1px solid rgba(120,123,134,0.10); vertical-align: middle; }
            #${MODAL_ID} .hc-pill { display: inline-block; padding: 2px 6px; border-radius: 4px; font-size: 11px; font-weight: 600; white-space: nowrap; }
            #${MODAL_ID} .hc-pill.full { background: rgba(239,68,68,0.13); color: #dc2626; }
            #${MODAL_ID} .hc-pill.early { background: rgba(245,158,11,0.16); color: #d97706; }
            #${MODAL_ID} .hc-pill.partial { background: rgba(14,165,233,0.15); color: #0284c7; }
            #${MODAL_ID} .hc-pill.extra { background: rgba(168,85,247,0.15); color: #7c3aed; }
            #${MODAL_ID} .hc-foot { flex-shrink: 0; display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; font-size: 11px; opacity: 0.85; padding: 8px 16px; border-top: 1px solid rgba(120,123,134,0.16); background: rgba(120,123,134,0.03); }
            #${MODAL_ID} .hc-foot-acts { display: flex; gap: 6px; align-items: center; }
            #${MODAL_ID} .hc-act { border: 1px solid rgba(120,123,134,0.28); background: transparent; color: inherit; border-radius: 6px; padding: 3px 9px; font-size: 11.5px; font-weight: 600; cursor: pointer; }
            #${MODAL_ID} .hc-act:hover { background: rgba(41,98,255,0.10); border-color: rgba(41,98,255,0.40); color: #2962ff; }
            #${MODAL_ID} .hc-empty { padding: 26px 12px; text-align: center; opacity: 0.65; }
            @media (max-width: 540px) { #${MODAL_ID} .hc-cards { grid-template-columns: 1fr; } }
        `;
        document.head.appendChild(st);
    }

    async function _scanLocalObservedGaps(sym, officialSet, tz) {
        const bare = String(sym || '').split(':').pop().toUpperCase().trim();
        const found = [];
        try {
            let bars = [];
            let sourceTag = 'local cache';
            // 1. Prefer OPFS v3 partitioned 1D cache (0 network calls — full 2004–2026 XAUUSD span!)
            const ps = root.TVPartitionStore;
            if (ps?.listManifests && ps?.readBars) {
                const mans = await ps.listManifests();
                const hit = (mans || []).find((m) => m && String(m.symbol || '').toUpperCase() === bare && String(m.res || '').toUpperCase() === 'D');
                if (hit) {
                    const out = await ps.readBars(hit.broker, hit.symbol, 'D', 0, Math.floor(Date.now() / 1000) + 86400);
                    if (out?.bars?.length) { bars = out.bars; sourceTag = `OPFS v3 (${hit.broker})`; }
                }
            }
            // 2. Legacy TVBarCache (IDB) fallback (returns { bars } and expects epoch seconds!)
            const bc = root.TVBarCache;
            if (!bars.length && bc?.listAllCaches && bc?.readBars) {
                const all = await bc.listAllCaches();
                const match = (all || []).find((m) => m && String(m.symbol || '').toUpperCase() === bare && String(m.res || '').toUpperCase() === 'D');
                if (match) {
                    const out = await bc.readBars(match.broker, match.symbol, 'D', 0, Math.floor(Date.now() / 1000) + 86400);
                    const arr = Array.isArray(out) ? out : (out?.allBars?.length ? out.allBars : (out?.bars || []));
                    if (arr.length) { bars = arr; sourceTag = `IDB cache (${match.broker})`; }
                }
            }
            // 3. In-memory chart buffer fallback
            if (!bars.length && root._barsCache) {
                const bareKey = bare.replace(/[^A-Z0-9]/g, '');
                const k = Object.keys(root._barsCache).find((key) => key.toUpperCase().replace(/[^A-Z0-9]/g, '').includes(bareKey) && /[_:]1?D$/.test(key.toUpperCase()));
                if (k && root._barsCache[k]?.length) { bars = root._barsCache[k]; sourceTag = 'chart memory'; }
            }
            if (!Array.isArray(bars) || bars.length < 5) return { ok: false, barCount: 0, gaps: [] };
            const seenDays = new Set();
            const dtf = new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'Etc/UTC' });
            // MT5 D1 bars open at 21:00–23:00 UTC of the prior evening; shifting +4h in UTC aligns them to their true trading day.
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
            for (let t = startMs; t <= endMs; t += 86400000) {
                const dt = new Date(t);
                const dow = dt.getUTCDay();
                if (dow === 0 || dow === 6) continue;
                const ymd = `${dt.getUTCFullYear()}${String(dt.getUTCMonth() + 1).padStart(2, '0')}${String(dt.getUTCDate()).padStart(2, '0')}`;
                if (!seenDays.has(ymd)) {
                    found.push({ ymd, dayName: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][dow], officialName: officialSet[ymd] || '' });
                }
            }
            return { ok: true, sourceTag, barCount: bars.length, from: sorted[0], to: endYmd, totalGaps: found.length, gaps: found.reverse().slice(0, 250) };
        } catch (_) {
            return { ok: false, barCount: 0, gaps: [] };
        }
    }

    function _exportArchiveJson() {
        const payload = root.TVMarketHolidaysData || {};
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `market_holidays_archive_${new Date().toISOString().slice(0, 10)}.json`;
        document.body.appendChild(a);
        a.click();
        setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 400);
    }

    async function _backupToGist(btn) {
        const tok = (() => {
            try { return localStorage.getItem('tv_github_token') || localStorage.getItem('gh_token') || ''; } catch (_) { return ''; }
        })();
        if (!tok) {
            btn.textContent = 'Export JSON (no GH token)';
            setTimeout(() => { btn.textContent = 'Backup to Gist'; }, 2400);
            return;
        }
        btn.disabled = true;
        btn.textContent = 'Backing up…';
        try {
            const gistId = (() => { try { return localStorage.getItem('tv_holidays_gist_id') || ''; } catch (_) { return ''; } })();
            const url = gistId ? `https://api.github.com/gists/${encodeURIComponent(gistId)}` : 'https://api.github.com/gists';
            const res = await fetch(url, {
                method: gistId ? 'PATCH' : 'POST',
                headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json', Accept: 'application/vnd.github+json' },
                body: JSON.stringify({
                    description: 'TV-App Append-Only Market Holiday Archive (2004–2030)',
                    public: false,
                    files: { 'market_holidays_archive.json': { content: JSON.stringify(root.TVMarketHolidaysData || {}, null, 2) } },
                }),
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const j = await res.json();
            if (j?.id) { try { localStorage.setItem('tv_holidays_gist_id', String(j.id)); } catch (_) {} }
            btn.textContent = 'Saved to Gist ✓';
        } catch (_) {
            btn.textContent = 'Backup failed';
        } finally {
            btn.disabled = false;
            setTimeout(() => { btn.textContent = 'Backup to Gist'; }, 2800);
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

        const homeCalType = mh.classifySymbolCalendar(rawSym);
        let selectedCal = homeCalType;
        let activeTab = 'upcoming';
        let yearFilter = 'ALL';
        let obsByCal = {};
        const nowMs = Date.now();
        let chartTz = '';
        try {
            const id = root.tvWidget?.activeChart?.()?.getTimezoneApi?.()?.getTimezone?.()?.id;
            if (id && id !== 'exchange') chartTz = String(id);
        } catch (_) {}

        const wrap = document.createElement('div');
        wrap.id = MODAL_ID;
        wrap.setAttribute('role', 'dialog');
        wrap.setAttribute('aria-modal', 'true');

        const paint = () => {
            const isHome = selectedCal === homeCalType;
            const calDef = (mh.ALL_CALENDARS || []).find((c) => c.id === selectedCal) || null;
            const targetSym = isHome ? rawSym : (calDef?.sample || rawSym);
            const tz = isHome ? String(mkt?.timezone || calDef?.tz || 'Etc/UTC') : String(calDef?.tz || 'Etc/UTC');
            const effChartTz = chartTz || tz;
            const baseSess = isHome ? String(mkt?.session || '') : '';

            const list = mh.getHolidaysList(targetSym, { nowMs, baseSession: baseSess, tz, calType: selectedCal });
            const nextHol = mh.getNextHoliday(targetSym, nowMs, baseSess, tz, selectedCal);
            const todaySt = (isHome && root.TVMarketState?.resolve) ? root.TVMarketState.resolve(rawSym, mkt, { nowMs }) : null;
            const officialByYmd = {};
            for (const e of list.all) officialByYmd[e.ymd] = e.name;

            const renderRows = (rows) => {
                if (!rows.length) return `<div class="hc-empty">No holidays in this selection.</div>`;
                return `<table><thead><tr><th>Date</th><th>Day</th><th>Holiday</th><th>Impact</th><th>Session (${_esc(effChartTz.replace(/^Etc\//, ''))})</th></tr></thead><tbody>`
                    + rows.map((r) => {
                        const kl = KIND_LABELS[r.kind] || { txt: r.kind, cls: 'partial' };
                        const unver = r.isVerified === false ? ' <span style="opacity:.55;font-size:10px">(fallback)</span>' : '';
                        return `<tr><td>${_esc(_fmtDate(r.ymd, tz))}</td><td>${_esc(r.dayName)}</td><td>${_esc(r.name)}${unver}</td><td><span class="hc-pill ${kl.cls}">${_esc(kl.txt)}</span></td><td>${_esc(_fmtImpactTime(r, effChartTz, selectedCal))}</td></tr>`;
                    }).join('')
                    + `</tbody></table>`;
            };

            const renderObserved = () => {
                const obs = obsByCal[selectedCal];
                if (!obs) return `<div class="hc-empty">Scanning local 1D OPFS/IDB cache (0 API calls)…</div>`;
                if (!obs.ok) return `<div class="hc-empty">No local 1D bar cache found for ${_esc(targetSym)} yet. Open its 1D chart once to cross-check real broker closures against the official calendar.</div>`;
                if (!obs.gaps.length) return `<div class="hc-empty">Checked ${obs.barCount.toLocaleString()} bars from ${_esc(obs.sourceTag)} (${_esc(_fmtDate(obs.from, tz))} → ${_esc(_fmtDate(obs.to, tz))}): zero weekday gaps found.</div>`;
                return `<div style="font-size:11.5px;opacity:.7;margin-bottom:6px">${obs.totalGaps} weekday gaps in ${_esc(obs.sourceTag)} · ${obs.barCount.toLocaleString()} bars (${_esc(_fmtDate(obs.from, tz))} → ${_esc(_fmtDate(obs.to, tz))}), showing latest ${obs.gaps.length} (0 API calls):</div>`
                    + `<table><thead><tr><th>Date</th><th>Day</th><th>Match</th><th>Official Holiday / Note</th></tr></thead><tbody>`
                    + obs.gaps.map((g) => `<tr><td>${_esc(_fmtDate(g.ymd, tz))}</td><td>${_esc(g.dayName)}</td><td>${g.officialName ? '<span class="hc-pill full">Official</span>' : '<span class="hc-pill extra">Broker Extra</span>'}</td><td>${_esc(g.officialName || 'No bar recorded (broker closure or data gap)')}</td></tr>`).join('')
                    + `</tbody></table>`;
            };

            const years = Array.from(new Set(list.history.map((h) => h.year))).sort((a, b) => b - a);
            const histRows = yearFilter === 'ALL' ? list.history : list.history.filter((h) => String(h.year) === String(yearFilter));
            const todayVal = list.todayEntry ? list.todayEntry.name : (todaySt?.isOpen === false ? (todaySt.reason || 'Closed') : 'Normal trading day');
            const todaySub = list.todayEntry ? _fmtImpactTime(list.todayEntry, effChartTz, selectedCal) : (isHome ? (todaySt?.isOpen ? 'Live session active' : 'Regular session closed') : `Schedule timezone: ${tz.replace(/^Etc\//, '')}`);
            const nextVal = nextHol ? nextHol.name : 'None scheduled';
            const nextSub = nextHol ? `${_fmtDate(nextHol.ymd, tz)} (${nextHol.dayName}) · in ${nextHol.daysAway}d · ${_fmtImpactTime(nextHol, effChartTz, selectedCal)}` : 'No upcoming holiday in loaded range';
            const srcLink = list.meta.url ? `<a href="${_esc(list.meta.url)}" target="_blank" rel="noopener noreferrer">Official source ↗</a>` : '';
            const swHtml = (mh.ALL_CALENDARS || []).map((c) => {
                const isMine = c.id === homeCalType ? ' (This)' : '';
                return `<button type="button" class="hc-sw${selectedCal === c.id ? ' active' : ''}" data-cal="${c.id}">${_esc(c.label)}${_esc(isMine)}</button>`;
            }).join('');
            const yrBar = activeTab === 'history'
                ? `<div class="hc-yrbar"><select class="hc-yr-sel" aria-label="Filter year"><option value="ALL"${yearFilter === 'ALL' ? ' selected' : ''}>All years (${years.length})</option>${years.map((y) => `<option value="${y}"${String(yearFilter) === String(y) ? ' selected' : ''}>${y}</option>`).join('')}</select></div>`
                : '';

            wrap.innerHTML = `<div class="hc-card">
                <div class="hc-head">
                    <div>
                        <div class="hc-title">${_esc(isHome ? rawSym : calDef?.label || selectedCal)} <span class="hc-chip">${_esc(selectedCal.replace('_', '/'))}</span></div>
                        <div class="hc-sub"><span>${_esc(list.meta.label)}</span><span>· Verified ${_esc(list.meta.verifiedAt)}</span>${srcLink}</div>
                    </div>
                    <button type="button" class="hc-close" aria-label="Close">×</button>
                </div>
                <div class="hc-switcher" role="tablist" aria-label="Exchange calendars">${swHtml}</div>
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
                <div class="hc-foot">
                    <span>Append-only · Persisted in GitHub &amp; HF (${_esc(list.meta.notes || 'never deleted')})</span>
                    <div class="hc-foot-acts">
                        <button type="button" class="hc-act" data-act="export">Export JSON</button>
                        <button type="button" class="hc-act" data-act="gist">Backup to Gist</button>
                    </div>
                </div>
            </div>`;

            const startObsScan = () => {
                if (activeTab !== 'observed' || obsByCal[selectedCal]) return;
                const sc = selectedCal;
                _scanLocalObservedGaps(targetSym, officialByYmd, tz).then((r) => {
                    obsByCal[sc] = r;
                    if (activeTab === 'observed' && selectedCal === sc) paint();
                });
            };
            wrap.querySelector('.hc-close').onclick = close;
            wrap.querySelectorAll('.hc-sw').forEach((b) => {
                b.onclick = () => { selectedCal = b.dataset.cal; yearFilter = 'ALL'; paint(); };
            });
            wrap.querySelectorAll('.hc-tab').forEach((b) => {
                b.onclick = () => { activeTab = b.dataset.tab; paint(); };
            });
            startObsScan();
            const yrSel = wrap.querySelector('.hc-yr-sel');
            if (yrSel) yrSel.onchange = () => { yearFilter = yrSel.value; paint(); };
            wrap.querySelector('[data-act="export"]').onclick = _exportArchiveJson;
            wrap.querySelector('[data-act="gist"]').onclick = (e) => _backupToGist(e.currentTarget);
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
