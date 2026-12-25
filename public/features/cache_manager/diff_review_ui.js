/* Scalable Zero-Scroll Diff Review Panel for Saved Data Hub (`window.TVCacheDiffReviewUI`).
 * Handles both tiny edits and 50,000+ bar differences cleanly in O(1) DOM:
 *   - 3x2 KPI summary strip (zero truncation on Affected Range / Max Δ Close)
 *   - Exact post-resolution summary (how many updated, added, removed, and left unchanged)
 *   - Filter tabs (All / Edited / Removed / Added) + Prev/Next DuckDB pagination (25/page) + CSV Export
 *   - Zero-horizontal-scroll stacked OHLC comparison highlighting ONLY changed fields in amber. */
(function (root) {
    'use strict';

    const PAGE_SIZE = 25;
    const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const fmtTs = (ms) => {
        if (!Number.isFinite(Number(ms)) || !(ms > 0)) return '—';
        try { return new Date(Number(ms)).toISOString().slice(0, 16).replace('T', ' ') + 'Z'; }
        catch (_) { return String(ms); }
    };
    const fmtDay = (ms) => (Number(ms) > 0 ? new Date(Number(ms)).toISOString().slice(0, 10) : '—');
    const fmtNum = (v) => (Number.isFinite(Number(v)) ? String(Number(Number(v).toFixed(5))) : '—');

    function fmtOhlcPair(ob, nb, side) {
        const b = side === 'old' ? ob : nb;
        const other = side === 'old' ? nb : ob;
        if (!b) return '—';
        return ['open', 'high', 'low', 'close'].map((k, idx) => {
            const lbl = 'OHLC'[idx];
            const changed = other && Math.abs(Number(b[k]) - Number(other[k])) > 1e-8;
            const txt = `${lbl}:${esc(fmtNum(b[k]))}`;
            return changed ? `<span class="cm-df-chg">${txt}</span>` : txt;
        }).join(' ');
    }

    function fmtDelta(ob, nb) {
        if (!ob || !nb) return '—';
        const d = Number(nb.close) - Number(ob.close);
        if (!Number.isFinite(d) || Math.abs(d) <= 1e-8) return '<span class="mut">0</span>';
        const pct = Number(ob.close) > 0 ? ` (${d > 0 ? '+' : ''}${((d / Number(ob.close)) * 100).toFixed(2)}%)` : '';
        return `<span class="${d >= 0 ? 'cm-df-up' : 'cm-df-dn'}">${d > 0 ? '+' : ''}${esc(Number(d.toFixed(4)))}${esc(pct)}</span>`;
    }

    function formatResolvedSummary(r) {
        const same = Number(r.same || 0), upd = Number(r.updated || 0), add = Number(r.added || 0), rem = Number(r.removed || 0);
        const tot = Number(r.newCount || (same + upd + add));
        if (r.resolved === 'applied') {
            const parts = [
                upd ? `${upd.toLocaleString()} edited` : '',
                add ? `+${add.toLocaleString()} added` : '',
                rem ? `${rem.toLocaleString()} removed` : '',
                `${same.toLocaleString()} unchanged`,
            ].filter(Boolean);
            return `Applied · ${parts.join(' · ')} (${tot.toLocaleString()} total)`;
        }
        if (r.resolved === 'added_only') {
            const skip = [upd ? `${upd.toLocaleString()} edited` : '', rem ? `${rem.toLocaleString()} removed` : ''].filter(Boolean).join(', ');
            return `Added +${add.toLocaleString()} new · ${(same + upd).toLocaleString()} kept unchanged${skip ? ` (${skip} skipped)` : ''}`;
        }
        const disc = [upd ? `${upd.toLocaleString()} edited` : '', add ? `+${add.toLocaleString()} added` : '', rem ? `${rem.toLocaleString()} removed` : ''].filter(Boolean).join(', ');
        return `Kept ${(same + upd + rem).toLocaleString()} unchanged${disc ? ` · discarded ${disc}` : ''}`;
    }

    function renderConflictTable(r) {
        const flt = r.pageFilter || 'all';
        const rows = Array.isArray(r.pageRows) ? r.pageRows : (Array.isArray(r.samples) ? r.samples : []);
        const totalAll = Number(r.updated || 0) + Number(r.removed || 0) + Number(r.added || 0);
        const totalFlt = flt === 'updated' ? Number(r.updated || 0) : (flt === 'removed' ? Number(r.removed || 0) : (flt === 'added' ? Number(r.added || 0) : totalAll));
        const off = Math.max(0, Number(r.pageOffset || 0));
        const shownTo = Math.min(totalFlt, off + rows.length);
        const canPage = Boolean(r.stagedNewBytes) && totalFlt > PAGE_SIZE;

        const spanTxt = r.firstDiffMs && r.lastDiffMs
            ? (fmtDay(r.firstDiffMs) === fmtDay(r.lastDiffMs) ? fmtDay(r.firstDiffMs) : `${fmtDay(r.firstDiffMs)} → ${fmtDay(r.lastDiffMs)}`)
            : '—';
        const maxDTxt = Number(r.maxCloseDelta || 0) > 0
            ? `${fmtNum(r.maxCloseDelta)} (${Number(r.maxCloseDeltaPct || 0).toFixed(2)}%)`
            : '—';
        const kpis = `<div class="cm-df-kpis">
            <div><span>Unchanged</span><b>${Number(r.same || 0).toLocaleString()}</b></div>
            <div class="info"><span>Added</span><b>+${Number(r.added || 0).toLocaleString()}</b></div>
            <div class="warn"><span>Edited</span><b>${Number(r.updated || 0).toLocaleString()}</b></div>
            <div class="err"><span>Removed</span><b>${Number(r.removed || 0).toLocaleString()}</b></div>
            <div><span>Affected</span><b title="${esc(spanTxt)}">${esc(spanTxt)}</b></div>
            <div><span>Max Δ Close</span><b title="${esc(maxDTxt)}">${esc(maxDTxt)}</b></div>
        </div>`;

        const daysHtml = (totalAll > 50 && Array.isArray(r.dayBreakdown) && r.dayBreakdown.length)
            ? `<div class="cm-df-days"><span style="color:var(--fr-mut);font-weight:700;">Top days:</span>${r.dayBreakdown.map((d) => `<span class="cm-df-daychip">${esc(d.day)} · ${d.updated ? `${d.updated}e` : ''}${d.removed ? ` ${d.removed}r` : ''}${d.added ? ` +${d.added}` : ''}</span>`).join('')}</div>`
            : '';

        const filtBar = `<div class="cm-df-toolbar">
            <div class="cm-df-tabs">
                ${[['all', `All (${totalAll.toLocaleString()})`], ['updated', `Edited (${Number(r.updated || 0).toLocaleString()})`], ['removed', `Removed (${Number(r.removed || 0).toLocaleString()})`], ['added', `Added (${Number(r.added || 0).toLocaleString()})`]].map(([k, l]) => `<button type="button" class="${flt === k ? 'active' : ''}" data-diff-flt="${k}" data-diff-pid="${esc(r.partId)}">${esc(l)}</button>`).join('')}
            </div>
            <div style="display:flex;align-items:center;gap:6px;">
                ${r.stagedNewBytes ? `<button type="button" class="cm-btn cm-btn-sm" data-diff-csv="${esc(r.partId)}">Export CSV</button>` : ''}
            </div>
        </div>`;

        const trs = rows.length ? rows.map((s) => {
            const isAdd = s.kind === 'added', isRem = s.kind === 'removed';
            if (isAdd) {
                return `<tr class="is-add">
                    <td class="cm-df-timecell"><div class="mono">${esc(fmtTs(s.time))}</div><span class="cm-pill info cm-df-tag">ADDED</span></td>
                    <td class="cm-df-ohcell"><div class="cm-df-ohline"><span class="cm-df-ohk">New</span><span class="mono">${fmtOhlcPair(null, s.newB, 'new')}</span></div></td>
                    <td class="mono mut cm-df-deltacell">new</td>
                </tr>`;
            }
            if (isRem) {
                return `<tr class="is-rem">
                    <td class="cm-df-timecell"><div class="mono">${esc(fmtTs(s.time))}</div><span class="cm-pill err cm-df-tag">REMOVED</span></td>
                    <td class="cm-df-ohcell"><div class="cm-df-ohline"><span class="cm-df-ohk">Old</span><span class="mono">${fmtOhlcPair(s.oldB, null, 'old')}</span></div></td>
                    <td class="mono mut cm-df-deltacell">missing</td>
                </tr>`;
            }
            return `<tr class="is-upd">
                <td class="cm-df-timecell"><div class="mono">${esc(fmtTs(s.time))}</div><span class="cm-pill warn cm-df-tag">EDITED</span></td>
                <td class="cm-df-ohcell">
                    <div class="cm-df-ohline"><span class="cm-df-ohk">Old</span><span class="mono">${fmtOhlcPair(s.oldB, s.newB, 'old')}</span></div>
                    <div class="cm-df-ohline"><span class="cm-df-ohk srv">New</span><span class="mono">${fmtOhlcPair(s.oldB, s.newB, 'new')}</span></div>
                </td>
                <td class="mono cm-df-deltacell">${fmtDelta(s.oldB, s.newB)}</td>
            </tr>`;
        }).join('') : `<tr><td colspan="3" style="text-align:center;color:var(--fr-mut);padding:10px;">No rows match this filter.</td></tr>`;

        const pager = totalFlt > 0 ? `<div class="cm-df-pager">
            <span>Showing ${off + 1}–${shownTo} of ${totalFlt.toLocaleString()}${!r.stagedNewBytes && totalFlt > PAGE_SIZE ? ' (first 25 cached; re-run compare to page)' : ''}</span>
            ${canPage ? `<div style="display:flex;gap:4px;">
                <button type="button" class="cm-btn cm-btn-sm" data-diff-page="${Math.max(0, off - PAGE_SIZE)}" data-diff-pid="${esc(r.partId)}"${off <= 0 ? ' disabled' : ''}>Prev</button>
                <button type="button" class="cm-btn cm-btn-sm" data-diff-page="${off + PAGE_SIZE}" data-diff-pid="${esc(r.partId)}"${shownTo >= totalFlt ? ' disabled' : ''}>Next</button>
            </div>` : ''}
        </div>` : '';

        return `${kpis}${daysHtml}${filtBar}<div class="cm-df-tablewrap"><table class="cm-df-tbl"><thead><tr><th>Time · Type</th><th>Local (Old) / Server (New) OHLC</th><th style="text-align:right;">Δ Close</th></tr></thead><tbody>${trs}</tbody></table></div>${pager}`;
    }

    function renderPanelHtml(reviewState) {
        if (!reviewState || !Array.isArray(reviewState.results) || !reviewState.results.length) return '';
        const list = reviewState.results;
        const conflicts = list.filter((r) => r.status === 'has_conflicts' && !r.resolved);
        const resolvedCount = list.filter((r) => Boolean(r.resolved)).length;
        const autoCount = list.filter((r) => !r.resolved && (r.status === 'identical' || r.status === 'additive_only' || r.status === 'downloaded')).length;
        const errCount = list.filter((r) => !r.resolved && r.status === 'error').length;

        const rows = list.map((r) => {
            const pid = r.partId === 'all' ? 'All History' : (r.partId === 'rolling_30d' ? 'Last 30d' : r.partId);
            if (r.resolved) {
                return `<div class="cm-diff-row done"><strong>${esc(pid)}</strong><span class="cm-pill ok">${esc(formatResolvedSummary(r))}</span></div>`;
            }
            if (r.status === 'identical') return `<div class="cm-diff-row"><strong>${esc(pid)}</strong><span class="cm-pill ok">Identical · ${Number(r.same || 0).toLocaleString()} kept unchanged</span></div>`;
            if (r.status === 'additive_only') return `<div class="cm-diff-row"><strong>${esc(pid)}</strong><span class="cm-pill info">+${Number(r.added).toLocaleString()} added · ${Number(r.same || 0).toLocaleString()} unchanged (sorted)</span></div>`;
            if (r.status === 'downloaded') return `<div class="cm-diff-row"><strong>${esc(pid)}</strong><span class="cm-pill ok">Downloaded +${Number(r.added).toLocaleString()} bars</span></div>`;
            if (r.status === 'empty') return `<div class="cm-diff-row"><strong>${esc(pid)}</strong><span class="cm-pill mut">Server empty · Kept</span></div>`;
            if (r.status === 'error') return `<div class="cm-diff-row"><strong>${esc(pid)}</strong><span class="cm-pill err">Error: ${esc(r.error || 'failed')}</span></div>`;

            const expanded = reviewState.expandedId === r.partId;
            const bits = [
                r.updated ? `${r.updated.toLocaleString()} edited` : '',
                r.removed ? `${r.removed.toLocaleString()} removed` : '',
                r.added ? `+${r.added.toLocaleString()} new` : '',
            ].filter(Boolean).join(' · ');
            return `<div class="cm-diff-card">
                <div class="cm-diff-row">
                    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0;">
                        <strong>${esc(pid)}</strong>
                        <span class="cm-pill warn">Review · ${esc(bits)}</span>
                        <button type="button" class="cm-btn cm-btn-sm" data-diff-toggle="${esc(r.partId)}">${expanded ? 'Hide details' : 'Show diff'}</button>
                    </div>
                    <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                        <button type="button" class="cm-btn cm-btn-sm cm-btn-pri" data-diff-act="discard" data-diff-pid="${esc(r.partId)}" title="Default safe option: keep existing local data">Keep Existing</button>
                        ${r.added > 0 ? `<button type="button" class="cm-btn cm-btn-sm" data-diff-act="add_only" data-diff-pid="${esc(r.partId)}" title="Keep existing bars and only add missing timestamps">Add +${Number(r.added).toLocaleString()}</button>` : ''}
                        <button type="button" class="cm-btn cm-btn-sm cm-btn-danger" data-diff-act="apply_new" data-diff-pid="${esc(r.partId)}" title="Replace local partition with newly downloaded broker data">Apply New</button>
                    </div>
                </div>
                ${expanded ? `<div class="cm-df-detail">${renderConflictTable(r)}</div>` : ''}
            </div>`;
        }).join('');

        const batchBtns = conflicts.length
            ? `<button type="button" class="cm-btn cm-btn-sm cm-btn-pri" id="tv-cm-diff-discard-all">Keep All Existing (Discard ${conflicts.length})</button>`
            : `<button type="button" class="cm-btn cm-btn-sm" id="tv-cm-diff-close">Close Report</button>`;
        const subtitle = conflicts.length
            ? `${conflicts.length} year(s) have edits or removals — defaulted to Discard (Keep Existing). Review before applying.`
            : (errCount
                ? `${autoCount + resolvedCount} verified · ${errCount} failed (see below).`
                : (resolvedCount
                    ? `All ${autoCount + resolvedCount} checked partition(s) verified and reviewed.`
                    : `All ${autoCount} checked partition(s) verified cleanly.`));
        return `<div class="cm-card cm-diff-box">
            <div class="cm-card-hd">
                <div><span class="cm-card-title">Re-download Diff Report · ${esc(reviewState.symbol)}</span><div style="font-size:10.5px;color:var(--fr-mut);margin-top:2px;">${esc(subtitle)}</div></div>
                <div style="display:flex;gap:6px;flex-wrap:wrap;">${batchBtns}${conflicts.length ? `<button type="button" class="cm-btn cm-btn-sm" id="tv-cm-diff-close">Dismiss (Discard)</button>` : ''}</div>
            </div>
            <div style="display:flex;flex-direction:column;gap:6px;">${rows}</div>
        </div>`;
    }

    const api = { PAGE_SIZE, renderPanelHtml, formatResolvedSummary };
    if (root) root.TVCacheDiffReviewUI = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
