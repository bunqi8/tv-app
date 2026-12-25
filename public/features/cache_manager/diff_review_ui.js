/* Safe Diff Review Panel for Saved Data Hub (`window.TVCacheDiffReviewUI`).
 * Shows per-year Re-download & Compare results:
 *   - Identical years     -> kept untouched
 *   - Additive-only years -> auto-merged sorted & deduplicated
 *   - Conflicting years   -> NEVER overwritten until explicit user confirmation (default = Discard / Keep Existing). */
(function (root) {
    'use strict';

    const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const fmtTs = (ms) => {
        if (!Number.isFinite(Number(ms)) || !(ms > 0)) return '—';
        try { return new Date(Number(ms)).toISOString().slice(0, 16).replace('T', ' ') + 'Z'; }
        catch (_) { return String(ms); }
    };
    const fmtOhlc = (b) => b ? `O:${b.open} H:${b.high} L:${b.low} C:${b.close}` : '—';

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
                const lbl = r.resolved === 'discarded' ? 'Kept existing (discarded)' : (r.resolved === 'added_only' ? `Added new only (${Number(r.newCount || 0).toLocaleString()} bars)` : `Applied update (${Number(r.newCount || 0).toLocaleString()} bars)`);
                return `<div class="cm-diff-row done"><strong>${esc(pid)}</strong><span class="cm-pill ok">${esc(lbl)}</span></div>`;
            }
            if (r.status === 'identical') {
                return `<div class="cm-diff-row"><strong>${esc(pid)}</strong><span class="cm-pill ok">Identical · Kept</span></div>`;
            }
            if (r.status === 'additive_only') {
                return `<div class="cm-diff-row"><strong>${esc(pid)}</strong><span class="cm-pill info">+${Number(r.added).toLocaleString()} new · Merged (sorted)</span></div>`;
            }
            if (r.status === 'downloaded') {
                return `<div class="cm-diff-row"><strong>${esc(pid)}</strong><span class="cm-pill ok">Downloaded +${Number(r.added).toLocaleString()} bars</span></div>`;
            }
            if (r.status === 'empty') {
                return `<div class="cm-diff-row"><strong>${esc(pid)}</strong><span class="cm-pill mut">Server empty · Kept</span></div>`;
            }
            if (r.status === 'error') {
                return `<div class="cm-diff-row"><strong>${esc(pid)}</strong><span class="cm-pill err">Error: ${esc(r.error || 'failed')}</span></div>`;
            }
            const expanded = reviewState.expandedId === r.partId;
            const sampleRows = expanded && Array.isArray(r.samples) && r.samples.length
                ? `<div class="cm-diff-samples">${r.samples.map((s) => {
                    const tag = s.kind === 'removed' ? 'REMOVED' : (s.kind === 'updated' ? 'UPDATED' : 'ADDED');
                    const cls = s.kind === 'removed' ? 'err' : (s.kind === 'updated' ? 'warn' : 'info');
                    return `<div class="cm-diff-srow"><span class="cm-pill ${cls}" style="height:17px;font-size:9px;padding:0 5px;">${tag}</span><span style="font-variant-numeric:tabular-nums;">${esc(fmtTs(s.time))}</span><span style="color:var(--fr-mut);">${esc(fmtOhlc(s.oldB))} → ${esc(fmtOhlc(s.newB))}</span></div>`;
                }).join('')}</div>`
                : '';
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
                        ${r.added > 0 ? `<button type="button" class="cm-btn cm-btn-sm" data-diff-act="add_only" data-diff-pid="${esc(r.partId)}" title="Keep existing bars and only add missing timestamps">Add +${r.added}</button>` : ''}
                        <button type="button" class="cm-btn cm-btn-sm cm-btn-danger" data-diff-act="apply_new" data-diff-pid="${esc(r.partId)}" title="Replace local partition with newly downloaded broker data">Apply New</button>
                    </div>
                </div>
                ${sampleRows}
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
            <div style="display:flex;flex-direction:column;gap:5px;">${rows}</div>
        </div>`;
    }

    const api = { renderPanelHtml };
    if (root) root.TVCacheDiffReviewUI = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);