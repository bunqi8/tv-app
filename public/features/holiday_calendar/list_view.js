/* Month-grouped Agenda Card List View (mobile + desktop, zero table overflow). */
(function (root) {
    'use strict';

    const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    const MON_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const _esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const _shortName = (s) => String(s || '').replace(/\s*\((early close|Morning closed|Evening closed)\)\s*/gi, '').trim();

    function _relDays(ymd, todayYmd) {
        const a = Date.UTC(Number(ymd.slice(0, 4)), Number(ymd.slice(4, 6)) - 1, Number(ymd.slice(6, 8)));
        const b = Date.UTC(Number(todayYmd.slice(0, 4)), Number(todayYmd.slice(4, 6)) - 1, Number(todayYmd.slice(6, 8)));
        const diff = Math.round((a - b) / 86400000);
        if (diff === 0) return 'Today';
        if (diff === 1) return 'Tomorrow';
        if (diff === -1) return 'Yesterday';
        return diff > 0 ? `in ${diff}d` : `${Math.abs(diff)}d ago`;
    }

    function renderGroupedList(rows, ctx) {
        const { todayYmd, fmtImpact, kindLabels, emptyMsg } = ctx;
        if (!rows.length) return `<div class="hc-empty">${_esc(emptyMsg || 'No holidays in this selection.')}</div>`;

        const groups = [];
        const byYm = new Map();
        for (const r of rows) {
            const ym = r.ymd.slice(0, 6);
            if (!byYm.has(ym)) {
                const g = { ym, label: `${MONTHS[Number(ym.slice(4, 6)) - 1]} ${ym.slice(0, 4)}`, items: [] };
                byYm.set(ym, g);
                groups.push(g);
            }
            byYm.get(ym).items.push(r);
        }

        return groups.map((g) => `<div class="hcl-grp">
            <div class="hcl-mo"><span>${_esc(g.label)}</span><span>${g.items.length} ${g.items.length === 1 ? 'date' : 'dates'}</span></div>
            ${g.items.map((r) => {
                const kl = kindLabels[r.kind] || { txt: r.kind, cls: 'partial' };
                const mo = MON_SHORT[Number(r.ymd.slice(4, 6)) - 1];
                const d = Number(r.ymd.slice(6, 8));
                const unver = r.isVerified === false ? ' · fallback' : '';
                return `<div class="hcl-row" data-jump-ymd="${r.ymd}" role="button" tabindex="0">
                    <div class="hcl-leaf ${kl.cls}"><span class="m">${mo}</span><span class="d">${d}</span></div>
                    <div class="hcl-main">
                        <div class="hcl-name">${_esc(_shortName(r.name))}</div>
                        <div class="hcl-meta">${_esc(r.dayName)} · ${_esc(fmtImpact(r))}${_esc(unver)}</div>
                    </div>
                    <div class="hcl-right">
                        <span class="hc-pill ${kl.cls}">${_esc(kl.txt)}</span>
                        <span class="hcl-rel">${_esc(_relDays(r.ymd, todayYmd))}</span>
                    </div>
                </div>`;
            }).join('')}
        </div>`).join('');
    }

    function renderObservedList(obs, ctx) {
        const { todayYmd, sym } = ctx;
        if (!obs) return `<div class="hc-empty">Scanning local 1D OPFS/IDB cache (0 API calls)…</div>`;
        if (!obs.ok) return `<div class="hc-empty">No local 1D bar cache found for ${_esc(sym)} yet. Open its 1D chart once to cross-check real broker closures.</div>`;
        if (!obs.gaps.length) return `<div class="hc-empty">Checked ${obs.barCount.toLocaleString()} bars from ${_esc(obs.sourceTag)}: zero weekday gaps found.</div>`;

        const rows = obs.gaps.map((g) => ({
            ymd: g.ymd,
            dayName: g.dayName,
            name: g.officialName || 'No bar recorded (broker closure or data gap)',
            kind: g.kind || (g.officialName ? 'full' : 'extra'),
            isVerified: true,
        }));
        const head = `<div style="font-size:11.5px;opacity:.68;margin-bottom:8px">${obs.totalGaps} closures &amp; weekend sessions in <strong>${_esc(obs.sourceTag)}</strong> · ${obs.barCount.toLocaleString()} bars (0 API calls)</div>`;
        return head + renderGroupedList(rows, {
            todayYmd,
            fmtImpact: (r) => (r.kind === 'special' ? 'Weekend bar confirmed open in local 1D cache' : (r.kind === 'full' ? 'Matches official calendar' : 'Extra closure / gap in local bars')),
            kindLabels: { full: { txt: 'Official', cls: 'full' }, special: { txt: 'Weekend Live', cls: 'special' }, extra: { txt: 'Broker Extra', cls: 'extra' } },
        });
    }

    root.TVHolidayCalList = { renderGroupedList, renderObservedList };
})(typeof window !== 'undefined' ? window : globalThis);
