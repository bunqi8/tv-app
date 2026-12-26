/* Rich MT5 VPS Disk Drawer Renderer (`window.TVCacheVpsDrawer`).
 * Shows:
 *   - Proportional stacked bar (.hcc / .hc / .tkc / Staged Parquet) + free disk
 *   - Search, Category/Safety filter pills, Sort selector (Largest / Newest / Name)
 *   - Reclaimable byte totals on action buttons (Clear .hc, Queue Safe .hcc)
 *   - Per-file size-share bar + 1-click Inspect jump for .hcc year files
 * Zero localStorage writes, zero network calls during render. */
(function (root) {
    'use strict';

    const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

    function renderVpsDrawerHtml({ vpsStats, filter = 'all', sortBy = 'grouped', query = '', fmtBytes }) {
        if (!vpsStats?.success) return '<div class="cm-ci-empty" style="padding:16px;">VPS disk telemetry unavailable (offline or loading).</div>';
        const hccB = Number(vpsStats.hcc?.bytes || 0);
        const hcB = Number(vpsStats.hc_cache?.bytes || 0);
        const tkcB = Number(vpsStats.tkc?.bytes || 0);
        const stgB = Number(vpsStats.staged?.bytes || 0);
        const totalB = Math.max(1, hccB + hcB + tkcB + stgB);
        const freeGb = Number(vpsStats.free_disk_gb || 0);
        const minGb = Number(vpsStats.min_free_disk_gb || 25);
        const hg = vpsStats.hcc_cleanup_guard || null;
        const tg = vpsStats.tkc_cleanup_guard || null;

        const tagFor = (it) => {
            if (it.kind === 'hc') return { state: 'safe', cls: 'mut', txt: 'Derived' };
            if (it.kind === 'hcc') {
                if (hg && it.year >= hg.protected_year) return { state: 'protected', cls: 'info', txt: 'Active · Kept' };
                if (hg?.eligible && it.year <= hg.watermark_year) return { state: 'safe', cls: 'ok', txt: 'HF ✓ · Safe' };
                return { state: 'locked', cls: 'warn', txt: 'Locked' };
            }
            if (tg && it.ym >= tg.prev_ym_protected) return { state: 'protected', cls: 'info', txt: 'Prev/Active' };
            if (tg?.eligible && it.ym <= tg.watermark_ym) return { state: 'safe', cls: 'ok', txt: 'HF ✓ · Safe' };
            return { state: 'locked', cls: 'warn', txt: 'Locked' };
        };

        const hccItems = (vpsStats.hcc?.items || []).map((x) => ({ kind: 'hcc', name: x.name, bytes: Number(x.bytes || 0), year: Number(x.year || 0), ym: '' }));
        const tkcItems = (vpsStats.tkc?.items || []).map((x) => ({ kind: 'tkc', name: x.name, bytes: Number(x.bytes || 0), year: 0, ym: String(x.ym || '') }));
        const hcItems = (vpsStats.hc_cache?.items || []).map((x) => ({ kind: 'hc', name: x.name, bytes: Number(x.bytes || 0), year: 0, ym: '' }));
        const all = hccItems.concat(tkcItems, hcItems).map((it) => ({ ...it, tag: tagFor(it) }));

        const safeHccItems = all.filter((x) => x.kind === 'hcc' && x.tag.state === 'safe');
        const safeHccBytes = safeHccItems.reduce((s, x) => s + x.bytes, 0);
        const safeCnt = all.filter((x) => x.tag.state === 'safe').length;
        const protCnt = all.filter((x) => x.tag.state === 'protected').length;
        const lockCnt = all.filter((x) => x.tag.state === 'locked').length;
        const maxItemB = Math.max(1, ...all.map((x) => x.bytes));

        const q = String(query || '').trim().toLowerCase();
        const flt = ['all', 'hcc', 'tkc', 'hc', 'safe', 'protected', 'locked'].includes(filter) ? filter : 'all';
        const effSort = ['grouped', 'largest', 'smallest', 'newest', 'name'].includes(sortBy) ? sortBy : 'grouped';
        const sortCmp = (a, b) => {
            if (effSort === 'name') return a.name.localeCompare(b.name);
            if (effSort === 'smallest') return a.bytes - b.bytes;
            if (effSort === 'newest') return (b.year || 0) - (a.year || 0) || b.ym.localeCompare(a.ym) || b.bytes - a.bytes;
            return b.bytes - a.bytes;
        };
        const shown = all.filter((it) => {
            if (q && !it.name.toLowerCase().includes(q)) return false;
            if (flt === 'hcc' || flt === 'tkc' || flt === 'hc') return it.kind === flt;
            if (flt === 'safe' || flt === 'protected' || flt === 'locked') return it.tag.state === flt;
            return true;
        });

        const pct = (b) => Math.max(b > 0 ? 1.5 : 0, (b / totalB) * 100).toFixed(1);
        const fmtReason = (r) => String(r || '').replace('1D_not_archived_on_hf', '1D not on HF yet').replace('missing_inception_year', 'inception year unknown').replace('missing_1m_year:', 'missing 1m year ');
        const hccGuardTxt = hg ? (hg.eligible ? `HCC: Safe ≤ ${hg.watermark_year} (${hg.protected_year}.hcc kept${hg.queued_count ? ` · ${hg.queued_count} queued` : ''})` : `HCC: Locked — ${fmtReason(hg.blocked_reason)}`) : 'HCC: Guard active';
        const tkcGuardTxt = tg ? (tg.eligible ? `TKC: Safe ≤ ${tg.watermark_ym} (prev ${tg.prev_ym_protected} kept)` : `TKC: Locked${tg.blocked_by_missing_ym ? ` — missing ${tg.blocked_by_missing_ym}` : ' (no older HF months)'}`) : 'TKC: Guard active';

        const renderRow = (it, denomB) => {
            const share = Math.max(2, Math.round((it.bytes / Math.max(1, denomB)) * 100));
            const inspBtn = (it.kind === 'hcc' && it.year > 0)
                ? `<button type="button" class="cm-btn cm-btn-sm" data-cm-part-inspect="${it.year}" style="height:20px;font-size:9.5px;padding:0 6px;">Inspect</button>`
                : '';
            return `<div class="cm-vps-row-v2 cm-vps-row-tight">
                <div class="cm-vps-rtop">
                    <span class="cm-vps-kind ${it.kind}">${esc(it.kind.toUpperCase())}</span>
                    <span class="mono" style="font-weight:600;flex:1;min-width:0;">${esc(it.name)}</span>
                    <span class="cm-pill ${it.tag.cls}" style="height:17px;font-size:9px;padding:0 6px;">${esc(it.tag.txt)}</span>
                    <span style="font-variant-numeric:tabular-nums;font-weight:700;white-space:nowrap;min-width:58px;text-align:right;">${esc(fmtBytes(it.bytes))}</span>
                    ${inspBtn}
                </div>
                <div class="cm-vps-share"><span class="${it.kind}" style="width:${share}%;"></span></div>
            </div>`;
        };

        let listHtml = '';
        if (!shown.length) {
            listHtml = `<div class="cm-ci-empty" style="padding:14px;text-align:center;">No VPS files match this filter.</div>`;
        } else if (effSort === 'grouped') {
            const groups = [
                { id: 'hcc', title: 'Raw History (.hcc)', note: 'sorted newest → oldest', items: shown.filter((x) => x.kind === 'hcc').sort((a, b) => b.year - a.year || b.name.localeCompare(a.name)) },
                { id: 'tkc', title: 'Tick Files (.tkc)', note: 'sorted newest → oldest', items: shown.filter((x) => x.kind === 'tkc').sort((a, b) => b.ym.localeCompare(a.ym) || b.name.localeCompare(a.name)) },
                { id: 'hc', title: 'Derived Cache (.hc)', note: 'safe to clear · largest first', items: shown.filter((x) => x.kind === 'hc').sort((a, b) => b.bytes - a.bytes) },
            ].filter((g) => g.items.length > 0);
            listHtml = groups.map((g) => {
                const gBytes = g.items.reduce((s, x) => s + x.bytes, 0);
                const gMax = Math.max(1, ...g.items.map((x) => x.bytes));
                return `<div class="cm-vps-grp">
                    <div class="cm-vps-ghd">
                        <span class="cm-vps-kind ${g.id}">${esc(g.id.toUpperCase())}</span>
                        <b>${esc(g.title)}</b>
                        <span class="cm-hf-stat">${g.items.length} file${g.items.length === 1 ? '' : 's'} · ${esc(g.note)}</span>
                        <span class="cm-vps-gtot">${esc(fmtBytes(gBytes))}</span>
                    </div>
                    ${g.items.map((it) => renderRow(it, gMax)).join('')}
                </div>`;
            }).join('');
        } else {
            listHtml = shown.slice().sort(sortCmp).map((it) => renderRow(it, maxItemB)).join('');
        }

        return `<div class="cm-vps-inv">
            <div class="cm-vps-sum">
                <div class="cm-vps-sum-top">
                    <span>Total: <b>${esc(fmtBytes(hccB + hcB + tkcB + stgB))}</b></span>
                    <span class="cm-pill ${freeGb && freeGb < minGb ? 'warn' : 'ok'}" style="height:19px;font-size:10px;">${freeGb ? `${freeGb} GB free` : 'Disk OK'}</span>
                </div>
                <div class="cm-stack-bar" title="Proportional VPS disk usage by file type">
                    <span class="hcc" style="width:${pct(hccB)}%;"></span>
                    <span class="hc" style="width:${pct(hcB)}%;"></span>
                    <span class="tkc" style="width:${pct(tkcB)}%;"></span>
                    <span class="stg" style="width:${pct(stgB)}%;"></span>
                </div>
                <div class="cm-stack-leg">
                    <span><i class="hcc"></i>.hcc ${esc(fmtBytes(hccB))}</span>
                    <span><i class="hc"></i>.hc ${esc(fmtBytes(hcB))}</span>
                    <span><i class="tkc"></i>.tkc ${esc(fmtBytes(tkcB))}</span>
                    <span><i class="stg"></i>Staged ${esc(fmtBytes(stgB))}</span>
                </div>
            </div>
            <div class="cm-guard-bar"><span class="cm-pill ${hg?.eligible ? 'ok' : 'warn'}">${esc(hccGuardTxt)}</span><span class="cm-pill ${tg?.eligible ? 'ok' : 'warn'}">${esc(tkcGuardTxt)}</span></div>
            <div class="cm-vps-acts">
                <button id="tv-cm-vps-inv-refresh" type="button" class="cm-btn cm-btn-sm">↻ Refresh</button>
                ${hcB > 0 ? `<button id="tv-cm-clear-hc" type="button" class="cm-btn cm-btn-sm cm-btn-warn" title="Removes only derived .hc / cache/ files (never touches raw .hcc or .tkc)">Clear .hc (${esc(fmtBytes(hcB))})</button>` : ''}
                ${hg?.eligible && safeHccItems.length ? `<button id="tv-cm-queue-hcc" type="button" class="cm-btn cm-btn-sm cm-btn-pri" title="Queues only ≤ ${hg.watermark_year}.hcc for safe removal before next MT5 boot">Queue Safe .hcc (${safeHccItems.length} · ${esc(fmtBytes(safeHccBytes))})</button>` : ''}
            </div>
            <div class="cm-vps-tools">
                <input id="tv-cm-vps-search" type="text" class="cm-inp" style="height:26px;flex:1;min-width:120px;" value="${esc(query)}" placeholder="Filter filename (e.g. 2024, M1.hc)…" />
                <select id="tv-cm-vps-sort" class="cm-inp" style="height:26px;font-size:10.5px;">
                    <option value="grouped"${effSort === 'grouped' ? ' selected' : ''}>Grouped</option>
                    <option value="newest"${effSort === 'newest' ? ' selected' : ''}>Newest</option>
                    <option value="largest"${effSort === 'largest' ? ' selected' : ''}>Largest</option>
                    <option value="smallest"${effSort === 'smallest' ? ' selected' : ''}>Smallest</option>
                    <option value="name"${effSort === 'name' ? ' selected' : ''}>Name</option>
                </select>
            </div>
            <div class="cm-inv-tabs">
                <button type="button" class="${flt === 'all' ? 'active' : ''}" data-cm-inv-flt="all">All (${all.length})</button>
                <button type="button" class="${flt === 'hcc' ? 'active' : ''}" data-cm-inv-flt="hcc">.hcc (${vpsStats.hcc?.files || 0})</button>
                <button type="button" class="${flt === 'tkc' ? 'active' : ''}" data-cm-inv-flt="tkc">.tkc (${vpsStats.tkc?.files || 0})</button>
                <button type="button" class="${flt === 'hc' ? 'active' : ''}" data-cm-inv-flt="hc">.hc (${vpsStats.hc_cache?.files || 0})</button>
                <button type="button" class="${flt === 'safe' ? 'active' : ''}" data-cm-inv-flt="safe">Safe (${safeCnt})</button>
                <button type="button" class="${flt === 'protected' ? 'active' : ''}" data-cm-inv-flt="protected">Kept (${protCnt})</button>
                ${lockCnt ? `<button type="button" class="${flt === 'locked' ? 'active' : ''}" data-cm-inv-flt="locked">Locked (${lockCnt})</button>` : ''}
            </div>
            <div class="cm-vps-list">${listHtml}</div>
        </div>`;
    }

    const api = { renderVpsDrawerHtml };
    if (root) root.TVCacheVpsDrawer = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
