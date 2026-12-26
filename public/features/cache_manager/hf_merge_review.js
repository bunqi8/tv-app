/* Surgical SHA-Gated HF Merge & Orphan-Year Confirmation UI (`window.TVCacheHfMergeReview`).
 * Pure HTML + state helper: zero localStorage writes, zero network calls during render. */
(function (root) {
    'use strict';

    const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const fmtBytes = (b) => {
        const n = Number(b || 0);
        return n <= 0 ? '0 B' : (n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);
    };
    const fmtRange = (arr) => (Array.isArray(arr) && arr.length ? arr.slice(0, 6).join(', ') + (arr.length > 6 ? ` +${arr.length - 6} more` : '') : '—');
    const fmtBar = (b) => (b ? `O:${b.o} H:${b.h} L:${b.l} C:${b.c}` : '—');

    function renderPlanHtml(plan, choices = {}) {
        if (!plan || !plan.success) return '';
        const chunks = Array.isArray(plan.chunks) ? plan.chunks : [];
        const keepMap = choices.keepExtraByPart || {};
        const pruneSet = new Set((choices.pruneOrphanYears || []).map(String));
        const busy = Boolean(choices.busy);

        const extraChunks = chunks.filter((c) => c.status === 'needs_extra_confirm');
        const autoChunks = chunks.filter((c) => c.status === 'additive_only' || c.status === 'update_and_add' || c.status === 'new_file');
        const orphans = Array.isArray(plan.orphan_years) ? plan.orphan_years : [];

        const kpi = (lbl, val, cls = '') => `<div class="cm-av-type ${cls}" style="padding:4px 9px;gap:6px;font-size:10.5px;"><span>${esc(lbl)}</span><strong>${esc(val)}</strong></div>`;
        const kpis = `<div style="display:flex;flex-wrap:wrap;gap:6px;padding:8px 12px;border-bottom:1px solid var(--fr-bd);background:var(--fr-sub);">
            ${kpi('SHA Skipped (0 B DL)', plan.skipped_sha_count || 0, 'ok')}
            ${kpi('Downloaded & Diffed', plan.downloaded_count || 0, (plan.downloaded_count || 0) > 0 ? 'warn' : '')}
            ${kpi('New Files', plan.new_count || 0, '')}
            ${kpi('Auto Add/Update', plan.auto_update_count || 0, '')}
            ${kpi('Extra on Old HF', extraChunks.length, extraChunks.length ? 'warn' : 'ok')}
            ${kpi('Orphan 1m Yrs', orphans.length, orphans.length ? 'warn' : 'ok')}
        </div>`;

        const autoHtml = autoChunks.length ? `<div style="padding:7px 12px;border-bottom:1px solid var(--fr-bd);font-size:10.5px;color:var(--fr-mut);">
            <strong style="color:var(--fr-fg);">Auto-applied (zero data loss):</strong>
            ${autoChunks.slice(0, 8).map((c) => {
                const d = c.diff || {};
                if (c.status === 'new_file') return `${esc(c.key)} (new +${Number(c.bars || 0).toLocaleString()})`;
                const bits = [];
                if (d.added_count) bits.push(`+${Number(d.added_count).toLocaleString()} added`);
                if (d.updated_count) bits.push(`${Number(d.updated_count).toLocaleString()} updated`);
                return `${esc(c.key)} (${bits.join(', ')})`;
            }).join(' · ')}${autoChunks.length > 8 ? ` · +${autoChunks.length - 8} more` : ''}
        </div>` : '';

        const extraHtml = extraChunks.map((c) => {
            const d = c.diff || {};
            const keepExtra = keepMap[c.key] !== false; // default safe: Keep Extra HF Data
            const samples = (Array.isArray(d.samples) ? d.samples : []).filter((s) => s.kind === 'extra_on_hf').slice(0, 4);
            const sampleHtml = samples.length ? `<div style="margin-top:5px;padding:5px 8px;border-radius:6px;background:var(--fr-bg);border:1px solid var(--fr-bd);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10px;color:var(--fr-mut);">
                ${samples.map((s) => `<div>${esc(s.day)} · old HF only: ${esc(fmtBar(s.old))}</div>`).join('')}
            </div>` : '';
            return `<div style="padding:9px 12px;border-bottom:1px solid var(--fr-bd);display:flex;flex-direction:column;gap:5px;">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                    <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
                        <span class="cm-av-dt">${esc(c.key)}</span>
                        <span class="cm-av-type warn">${Number(d.extra_count || 0).toLocaleString()} extra row(s) on old HF</span>
                        ${d.updated_count ? `<span class="cm-av-meta">${Number(d.updated_count).toLocaleString()} updated</span>` : ''}
                        ${d.added_count ? `<span class="cm-av-meta">+${Number(d.added_count).toLocaleString()} new</span>` : ''}
                    </div>
                    <div style="display:flex;gap:5px;flex-wrap:wrap;">
                        <button type="button" class="cm-btn cm-btn-sm${keepExtra ? ' cm-btn-pri' : ''}" data-cm-hm-keep="${esc(c.key)}" data-cm-hm-val="1"${busy ? ' disabled' : ''}>Keep Extra (Merge)</button>
                        <button type="button" class="cm-btn cm-btn-sm${!keepExtra ? ' cm-btn-danger' : ''}" data-cm-hm-keep="${esc(c.key)}" data-cm-hm-val="0"${busy ? ' disabled' : ''}>Remove Extra (Replace)</button>
                    </div>
                </div>
                <div style="font-size:10.5px;color:var(--fr-mut);">
                    Old HF extra dates (${Number(d.extra_dates_count || 0)}): <strong style="color:var(--fr-fg);">${esc(fmtRange(d.extra_ranges))}</strong>
                    ${d.added_dates_count ? ` · New dates to add: ${esc(fmtRange(d.added_ranges))}` : ''}
                    ${d.updated_dates_count ? ` · Updated dates: ${esc(fmtRange(d.updated_ranges))}` : ''}
                </div>
                ${sampleHtml}
            </div>`;
        }).join('');

        const orphanHtml = orphans.length ? `<div style="padding:9px 12px;border-bottom:1px solid var(--fr-bd);display:flex;flex-direction:column;gap:5px;">
            <div style="font-size:11px;font-weight:700;color:var(--fr-fg);">Orphan sealed 1m year(s) on HF <span class="cm-av-meta">(not in this rebuild · 5S untouched · unchecked = keep)</span></div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
                ${orphans.map((o) => {
                    const checked = pruneSet.has(String(o.part_id));
                    return `<label style="display:inline-flex;align-items:center;gap:5px;padding:4px 8px;border-radius:6px;border:1px solid var(--fr-bd);background:${checked ? 'rgba(220,38,38,.08)' : 'var(--fr-sub)'};font-size:10.5px;cursor:pointer;">
                        <input type="checkbox" data-cm-hm-orphan="${esc(o.part_id)}"${checked ? ' checked' : ''}${busy ? ' disabled' : ''}>
                        <span class="mono" style="font-weight:700;">${esc(o.part_id)}.parquet</span>
                        <span class="cm-av-meta">${Number(o.bars || 0).toLocaleString()} bars · ${esc(fmtBytes(o.bytes))} · ${checked ? 'Delete' : 'Keep'}</span>
                    </label>`;
                }).join('')}
            </div>
        </div>` : '';

        const needsConfirm = Boolean(extraChunks.length || orphans.length);
        const subTxt = needsConfirm
            ? 'Existing HF data has extra rows or orphan year(s) — confirm before committing'
            : 'No extra HF rows or orphan years — ready to commit surgically';
        return `<div class="cm-av-card${needsConfirm ? ' is-warn' : ''}" style="margin-top:6px;">
            <div class="cm-av-hd" style="padding:8px 12px;">
                <div class="cm-av-hd-l">
                    <span class="cm-av-title">Surgical HF Merge Review · ${esc(plan.symbol)}</span>
                    <span class="cm-av-meta">${esc(subTxt)}</span>
                </div>
                <div style="display:flex;gap:5px;flex-wrap:wrap;">
                    <button type="button" class="cm-btn cm-btn-sm" data-cm-hm-cancel="1"${busy ? ' disabled' : ''}>Cancel (Keep Staged)</button>
                    <button type="button" class="cm-btn cm-btn-sm cm-btn-pri" data-cm-hm-confirm="1"${busy ? ' disabled' : ''}>${busy ? 'Committing…' : 'Confirm &amp; Push to HF'}</button>
                </div>
            </div>
            ${kpis}
            ${autoHtml}
            ${extraHtml}
            ${orphanHtml}
        </div>`;
    }

    const api = { renderPlanHtml };
    if (root) root.TVCacheHfMergeReview = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
