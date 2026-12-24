/* Interactive Month Grid & 12-Month Year Heatmap for Holiday Calendar Modal. */
(function (root) {
    'use strict';

    const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const MON_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const DOW_MON = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    const _p2 = (n) => String(n).padStart(2, '0');
    const _esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const _shortName = (s) => String(s || '').replace(/\s*\((early close|Morning closed|Evening closed)\)\s*/gi, '').trim();

    function _monDow(y, m, d) { return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7; } // Mon=0..Sun=6
    function _daysInMonth(y, m) { return new Date(Date.UTC(y, m, 0)).getUTCDate(); }
    function _ymd(y, m, d) { return `${y}${_p2(m)}${_p2(d)}`; }

    function _streakLength(ymd, byYmd) {
        const start = Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(4, 6)) - 1, Number(ymd.slice(6, 8)));
        const isOff = (ms) => {
            const dt = new Date(ms);
            const dow = dt.getUTCDay();
            const k = _ymd(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
            return (dow === 0 || dow === 6) ? (byYmd[k]?.kind !== 'special') : (byYmd[k]?.kind === 'full');
        };
        if (!isOff(start)) return 0;
        let lo = start, hi = start;
        while (isOff(lo - 86400000)) lo -= 86400000;
        while (isOff(hi + 86400000)) hi += 86400000;
        return Math.round((hi - lo) / 86400000) + 1;
    }

    function renderMonthView(ctx) {
        const { year, month, todayYmd, selectedYmd, byYmd, fmtDate, fmtImpact, kindLabels } = ctx;
        const days = _daysInMonth(year, month);
        const lead = _monDow(year, month, 1);

        let cells = '';
        for (let i = 0; i < lead; i++) cells += `<div class="hcv-cell empty"></div>`;
        for (let d = 1; d <= days; d++) {
            const ymd = _ymd(year, month, d);
            const dow = (lead + d - 1) % 7;
            const wknd = dow >= 5;
            const ent = byYmd[ymd] || null;
            const cls = ['hcv-cell'];
            if (wknd) cls.push('wknd');
            if (ent) cls.push(ent.kind || 'full');
            if (ymd === todayYmd) cls.push('today');
            if (ymd === selectedYmd) cls.push('sel');
            const tag = ent ? `<span class="hcv-tag">${_esc(_shortName(ent.name))}</span>` : '';
            cells += `<button type="button" class="${cls.join(' ')}" data-ymd="${ymd}" title="${_esc(ent ? `${ent.name}` : (wknd ? 'Weekend' : 'Trading day'))}"><span class="hcv-day">${d}</span>${tag}</button>`;
        }

        const sel = selectedYmd || todayYmd;
        const selEnt = byYmd[sel] || null;
        const selDow = sel ? _monDow(Number(sel.slice(0, 4)), Number(sel.slice(4, 6)), Number(sel.slice(6, 8))) : 0;
        const streak = sel ? _streakLength(sel, byYmd) : 0;
        const streakBadge = streak >= 3 ? `<span class="hcv-streak">${streak}-day break</span>` : '';
        let detHtml = '';
        if (sel) {
            if (selEnt) {
                const kl = kindLabels[selEnt.kind] || { txt: selEnt.kind, cls: 'partial' };
                detHtml = `<div class="hcv-detail"><div><div class="hcv-det-title">${_esc(fmtDate(sel))} · ${_esc(_shortName(selEnt.name))}</div><div class="hcv-det-sub">${_esc(fmtImpact(selEnt))}${selEnt.isVerified === false ? ' · fallback estimate' : ''}</div></div><div style="display:flex;gap:6px;align-items:center">${streakBadge}<span class="hc-pill ${kl.cls}">${_esc(kl.txt)}</span></div></div>`;
            } else {
                const isWknd = selDow >= 5;
                detHtml = `<div class="hcv-detail"><div><div class="hcv-det-title">${_esc(fmtDate(sel))} · ${isWknd ? 'Weekend' : 'Regular trading day'}</div><div class="hcv-det-sub">${isWknd ? 'Markets closed for weekend' : 'No holiday or early close scheduled'}</div></div>${streakBadge}</div>`;
            }
        }

        return `<div class="hcv-bar">
                <div class="hcv-nav">
                    <button type="button" class="hcv-btn" data-mnav="-1" aria-label="Previous month">‹</button>
                    <span class="hcv-label">${MONTHS[month - 1]} ${year}</span>
                    <button type="button" class="hcv-btn" data-mnav="1" aria-label="Next month">›</button>
                    <button type="button" class="hcv-btn" data-mnav="today">Today</button>
                </div>
                <div class="hcv-legend">
                    <span class="hcv-leg"><span class="hc-dot" style="background:#ef4444"></span>Closed</span>
                    <span class="hcv-leg"><span class="hc-dot" style="background:#f59e0b"></span>Early</span>
                    <span class="hcv-leg"><span class="hc-dot" style="background:#0ea5e9"></span>Partial</span>
                    <span class="hcv-leg"><span class="hc-dot" style="background:#10b981"></span>Special</span>
                    <span class="hcv-leg"><span class="hc-dot" style="border:2px solid #2962ff"></span>Today</span>
                </div>
            </div>
            <div class="hcv-dow">${DOW_MON.map((w) => `<span>${w}</span>`).join('')}</div>
            <div class="hcv-grid">${cells}</div>
            ${detHtml}`;
    }

    function renderYearView(ctx) {
        const { year, todayYmd, byYmd, minYear, maxYear } = ctx;
        let fullCnt = 0, earlyCnt = 0, partCnt = 0, specCnt = 0;
        let grid = '';
        for (let m = 1; m <= 12; m++) {
            const days = _daysInMonth(year, m);
            const lead = _monDow(year, m, 1);
            let moCnt = 0, dots = '';
            for (let i = 0; i < lead; i++) dots += `<span></span>`;
            for (let d = 1; d <= days; d++) {
                const ymd = _ymd(year, m, d);
                const dow = (lead + d - 1) % 7;
                const ent = byYmd[ymd] || null;
                const cls = ['hcy-d'];
                if (dow >= 5) cls.push('wknd');
                if (ent) {
                    cls.push(ent.kind || 'full');
                    moCnt++;
                    if (ent.kind === 'full') fullCnt++;
                    else if (ent.kind === 'early_close') earlyCnt++;
                    else if (ent.kind === 'special') specCnt++;
                    else partCnt++;
                }
                if (ymd === todayYmd) cls.push('today');
                dots += `<span class="${cls.join(' ')}">${d}</span>`;
            }
            grid += `<button type="button" class="hcy-mo" data-zoom-mo="${m}"><div class="hcy-mo-h"><span>${MON_SHORT[m - 1]}</span><span class="hcy-mo-cnt">${moCnt ? `${moCnt}` : ''}</span></div><div class="hcy-dots">${dots}</div></button>`;
        }
        return `<div class="hcv-bar">
                <div class="hcv-nav">
                    <button type="button" class="hcv-btn" data-ynav="-1" ${year <= minYear ? 'disabled' : ''}>‹</button>
                    <span class="hcv-label">${year} Overview</span>
                    <button type="button" class="hcv-btn" data-ynav="1" ${year >= maxYear ? 'disabled' : ''}>›</button>
                    <button type="button" class="hcv-btn" data-ynav="today">This year</button>
                </div>
                <div class="hcy-stats">
                    ${fullCnt ? `<span><strong>${fullCnt}</strong> Closed</span>` : ''}
                    ${earlyCnt ? `<span><strong>${earlyCnt}</strong> Early</span>` : ''}
                    ${partCnt ? `<span><strong>${partCnt}</strong> Partial</span>` : ''}
                    ${specCnt ? `<span><strong>${specCnt}</strong> Special</span>` : ''}
                    ${!fullCnt && !earlyCnt && !partCnt && !specCnt ? '<span>Zero scheduled closures</span>' : ''}
                </div>
            </div>
            <div class="hcy-grid">${grid}</div>
            <div style="font-size:11px;opacity:.58;margin-top:9px;text-align:center">Tap any month to open its daily calendar</div>`;
    }

    root.TVHolidayCalView = { MONTHS, MON_SHORT, renderMonthView, renderYearView, _shortName };
})(typeof window !== 'undefined' ? window : globalThis);
