/* Modular step-by-step live report renderer for Fresh Rebuild (`window.TVCacheRebuildStepsUI`).
 * Pure view helper (zero DOM globals, zero localStorage writes, Node-testable). */
(function (root) {
    'use strict';

    const ICON = { pending: '○', run: '⏳', ok: '✓', warn: '!', err: '✕', skip: '–' };
    const CLS = { pending: 'mut', run: 'info', ok: 'ok', warn: 'warn', err: 'err', skip: 'mut' };
    const YEAR_BG = {
        ok: 'background:rgba(5,150,105,.13);color:#047857;border-color:rgba(5,150,105,.38);',
        run: 'background:rgba(37,99,235,.14);color:#1d4ed8;border-color:rgba(37,99,235,.48);font-weight:800;',
        empty: 'background:rgba(100,116,139,.12);color:var(--fr-mut);border-color:rgba(100,116,139,.3);',
        pending: 'background:transparent;color:var(--fr-mut);border-color:rgba(100,116,139,.25);',
    };

    function fmtSec(raw) {
        const s = Number(raw || 0);
        if (!Number.isFinite(s) || s <= 0) return '';
        if (s < 60) return `${s < 10 ? s.toFixed(1) : Math.round(s)}s`;
        const m = Math.floor(s / 60);
        return `${m}m ${String(Math.round(s - m * 60)).padStart(2, '0')}s`;
    }

    function methodBadge(method) {
        const m = String(method || '').toLowerCase();
        if (m === 'strategy_tester') return 'Tester M2';
        if (m === 'ea') return 'EA';
        if (m === 'copy_rates_from_pos') return 'pos';
        return '';
    }

    function renderYearChipsHtml(yearStates, esc) {
        if (!Array.isArray(yearStates) || !yearStates.length) return '';
        const chips = yearStates.map((ys) => {
            const st = String(ys?.s || 'pending');
            const ic = st === 'ok' ? '✓' : (st === 'run' ? '⏳' : (st === 'empty' ? '·' : ''));
            return `<span class="mono" title="${esc(`${ys?.y}: ${st}`)}" style="display:inline-flex;align-items:center;gap:2px;padding:1px 5px;border-radius:4px;border:1px solid;font-size:9.5px;line-height:1.35;${YEAR_BG[st] || YEAR_BG.pending}">${esc(ys?.y)}${ic ? ` ${ic}` : ''}</span>`;
        }).join('');
        return `<div style="display:flex;flex-wrap:wrap;gap:3px;padding:3px 0 1px 30px;">${chips}</div>`;
    }

    function renderHeaderMetaHtml({ job, esc }) {
        const parts = [];
        const mLbl = methodBadge(job?.dlMethod);
        if (mLbl) parts.push(`<span class="cm-pill mut" style="height:18px;font-size:9.5px;padding:0 6px;">${esc(mLbl)}</span>`);
        const elap = Number(job?.elapsedSec || 0) || (
            job?.repairStartedAt && (job?.status === 'queued_repair' || job?.status === 'running')
                ? Math.max(0, Math.round(Date.now() / 1000 - Number(job.repairStartedAt)))
                : (job?.startedAt && job?.finishedAt ? Math.max(0, Math.round((job.finishedAt - job.startedAt) / 1000)) : 0)
        );
        const elapTxt = fmtSec(elap);
        if (elapTxt) parts.push(`<span class="cm-pill mut mono" style="height:18px;font-size:9.5px;padding:0 6px;">⏱ ${esc(elapTxt)}</span>`);
        return parts.join('');
    }

    const HF_ACT_STYLE = {
        sha_skip: { lbl: 'SHA =', st: 'background:rgba(5,150,105,.10);color:#047857;border-color:rgba(5,150,105,.32);' },
        row_same: { lbl: 'rows =', st: 'background:rgba(5,150,105,.10);color:#047857;border-color:rgba(5,150,105,.32);' },
        new: { lbl: 'new', st: 'background:rgba(37,99,235,.12);color:#1d4ed8;border-color:rgba(37,99,235,.38);' },
        added: { lbl: 'added', st: 'background:rgba(37,99,235,.12);color:#1d4ed8;border-color:rgba(37,99,235,.38);' },
        updated: { lbl: 'upd', st: 'background:rgba(217,119,6,.13);color:#b45309;border-color:rgba(217,119,6,.40);' },
        merged: { lbl: 'merged', st: 'background:rgba(37,99,235,.12);color:#1d4ed8;border-color:rgba(37,99,235,.38);' },
        replaced: { lbl: 'replaced', st: 'background:rgba(217,119,6,.13);color:#b45309;border-color:rgba(217,119,6,.40);' },
        deleted: { lbl: 'deleted', st: 'background:rgba(220,38,38,.12);color:#b91c1c;border-color:rgba(220,38,38,.38);' },
        pending_confirm: { lbl: 'confirm', st: 'background:rgba(217,119,6,.15);color:#b45309;border-color:rgba(217,119,6,.45);' },
    };

    function _shortChunkKey(k) {
        const s = String(k || '');
        return s.startsWith('1m/') ? s.slice(3) : s;
    }

    function renderHfSyncReportHtml(report, esc) {
        if (!report || !Array.isArray(report.chunks) || !report.chunks.length) return '';
        const c = report.counts || {};
        const committed = Boolean(report.hf_committed);
        const kpi = (lbl, val, cls) => `<span class="cm-pill ${cls || 'mut'}" style="height:16px;font-size:9px;padding:0 5px;font-variant-numeric:tabular-nums;">${esc(lbl)} ${esc(val)}</span>`;
        const pills = [
            kpi(committed ? 'Uploaded' : 'Uploaded', Number(c.uploaded || 0), committed ? 'info' : 'ok'),
            kpi('SHA Same', Number(c.unchanged_sha || 0), 'ok'),
            Number(c.identical_rows || 0) > 0 ? kpi('Rows Same', c.identical_rows, 'ok') : '',
            Number(c.downloaded_diffed || 0) > 0 ? kpi('DL Diffed', c.downloaded_diffed, 'warn') : '',
            Number(c.new_files || 0) > 0 ? kpi('New', c.new_files, 'info') : '',
            Number(c.additive || 0) > 0 ? kpi('Added', c.additive, 'info') : '',
            Number(c.updated || 0) > 0 ? kpi('Updated', c.updated, 'warn') : '',
            Number(c.merged_kept_extra || 0) > 0 ? kpi('Merged', c.merged_kept_extra, 'info') : '',
            Number(c.replaced_dropped_extra || 0) > 0 ? kpi('Replaced', c.replaced_dropped_extra, 'warn') : '',
            Number(c.deleted_orphans || 0) > 0 ? kpi('Deleted', c.deleted_orphans, 'err') : '',
        ].filter(Boolean).join('');

        const chips = report.chunks.map((r) => {
            const m = HF_ACT_STYLE[r.action] || { lbl: String(r.action || r.status || ''), st: YEAR_BG.pending };
            const extraBits = [];
            if (r.add) extraBits.push(`+${r.add}`);
            if (r.upd) extraBits.push(`${r.upd}u`);
            if (r.ext) extraBits.push(`${r.ext}e`);
            const tag = r.action === 'sha_skip' ? 'SHA =' : (r.action === 'row_same' ? 'rows =' : (extraBits.length ? `${m.lbl} (${extraBits.join(' ')})` : m.lbl));
            const rngs = [
                r.add_ranges?.length ? `add: ${r.add_ranges.join(', ')}` : '',
                r.upd_ranges?.length ? `upd: ${r.upd_ranges.join(', ')}` : '',
                r.ext_ranges?.length ? `extra_hf: ${r.ext_ranges.join(', ')}` : '',
            ].filter(Boolean).join(' | ');
            const tip = `${r.key} · ${r.action} · ${Number(r.bars || 0).toLocaleString()} bars · same=${r.same || 0} add=${r.add || 0} upd=${r.upd || 0} ext=${r.ext || 0}${rngs ? ` · ${rngs}` : ''}`;
            return `<span class="mono" title="${esc(tip)}" style="display:inline-flex;align-items:center;gap:3px;padding:1px 5px;border-radius:4px;border:1px solid;font-size:9.5px;line-height:1.35;${m.st}">${esc(_shortChunkKey(r.key))} · ${esc(tag)}</span>`;
        }).join('');

        const changed = report.chunks.filter((r) => r.action !== 'sha_skip' && r.action !== 'row_same');
        const diffHtml = changed.length ? `<details style="margin-top:3px;">
            <summary style="font-size:9.5px;color:var(--fr-acc);cursor:pointer;font-weight:700;outline:none;">View ${changed.length} changed / new chunk(s) &amp; date ranges</summary>
            <div style="margin-top:3px;border:1px solid var(--fr-bd);border-radius:6px;overflow:hidden;font-size:9.5px;">
                ${changed.map((r) => {
                    const rng = [
                        r.add_ranges?.length ? `+${r.add_ranges.join(', ')}` : '',
                        r.upd_ranges?.length ? `upd ${r.upd_ranges.join(', ')}` : '',
                        r.ext_ranges?.length ? `old-HF ${r.ext_ranges.join(', ')}` : '',
                    ].filter(Boolean).join(' · ') || '—';
                    return `<div style="display:flex;flex-wrap:wrap;gap:6px;padding:3px 7px;border-top:1px solid var(--fr-bd);align-items:center;">
                        <span class="mono" style="font-weight:700;min-width:58px;">${esc(r.key)}</span>
                        <span class="cm-hf-stat">${esc(r.action)}</span>
                        <span class="mono cm-hf-stat">${Number(r.bars || 0).toLocaleString()} bars · same=${r.same || 0} +${r.add || 0} upd=${r.upd || 0} ext=${r.ext || 0}</span>
                        <span class="cm-hf-stat" style="margin-left:auto;">${esc(rng)}</span>
                    </div>`;
                }).join('')}
            </div>
        </details>` : `<div class="cm-hf-stat" style="font-size:9.5px;padding-top:1px;">All ${c.unchanged_sha || report.chunks.length} file(s) matched existing Hugging Face SHA-256 — 0 downloaded, 0 uploaded.</div>`;

        return `<div style="display:flex;flex-direction:column;gap:4px;padding:4px 0 2px 30px;">
            <div style="display:flex;flex-wrap:wrap;gap:3px;">${pills}</div>
            <div style="display:flex;flex-wrap:wrap;gap:3px;">${chips}</div>
            ${diffHtml}
        </div>`;
    }

    function renderStepsHtml({ job, esc }) {
        const steps = Array.isArray(job?.steps) && job.steps.length ? job.steps : null;
        if (!steps) {
            return (job?.stages || []).map((s) => `<div class="cm-vps-row" style="gap:8px;flex-wrap:wrap;align-items:flex-start;">
                <span class="cm-pill ${CLS[s.status] || 'mut'}" style="height:18px;width:22px;padding:0;justify-content:center;font-weight:800;flex-shrink:0;">${ICON[s.status] || '·'}</span>
                <span style="font-weight:700;color:var(--fr-fg);">${esc(s.name)}</span>
                <span class="cm-hf-stat" style="margin-left:auto;text-align:right;word-break:break-word;">${esc(s.detail)}</span>
            </div>`).join('');
        }
        return steps.map((st, idx) => {
            const status = String(st?.status || 'pending');
            const expanded = status === 'run' || status === 'warn' || status === 'err';
            const secTxt = fmtSec(st?.sec);
            const parPill = st?.parallel ? `<span class="cm-pill info" style="height:15px;font-size:9px;padding:0 4px;line-height:1;">∥ parallel</span>` : '';
            const chips = st?.id === 'm1'
                ? renderYearChipsHtml(job?.yearStates, esc)
                : (st?.id === 'publish' ? renderHfSyncReportHtml(job?.hfSyncReport, esc) : '');
            const detInline = (!expanded && st?.detail) ? `<span class="cm-hf-stat" style="margin-left:auto;text-align:right;word-break:break-word;">${esc(st.detail)}</span>` : '';
            const detFull = (expanded && st?.detail) ? `<div class="cm-hf-stat" style="width:100%;padding-left:30px;font-size:10.5px;line-height:1.35;color:${status === 'err' ? '#dc2626' : (status === 'warn' ? '#b45309' : 'var(--fr-fg)')};word-break:break-word;">${esc(st.detail)}</div>` : '';
            return `<div class="cm-vps-row" style="flex-direction:column;align-items:stretch;gap:3px;padding:5px 8px;box-sizing:border-box;min-width:0;">
                <div style="display:flex;align-items:center;gap:8px;width:100%;flex-wrap:wrap;min-width:0;">
                    <span class="cm-pill ${CLS[status] || 'mut'}" style="height:18px;width:22px;padding:0;justify-content:center;font-weight:800;flex-shrink:0;">${ICON[status] || '·'}</span>
                    <span style="font-weight:700;color:var(--fr-fg);white-space:nowrap;">${idx + 1}. ${esc(st?.label || st?.id)}</span>
                    ${parPill}
                    ${expanded && secTxt ? `<span class="cm-hf-stat mono" style="margin-left:auto;">${esc(secTxt)}</span>` : ''}
                    ${!expanded ? detInline : ''}
                    ${!expanded && secTxt ? `<span class="cm-hf-stat mono" style="font-size:9.5px;opacity:.85;">${esc(secTxt)}</span>` : ''}
                </div>
                ${detFull}
                ${chips}
            </div>`;
        }).join('');
    }

    const api = { fmtSec, methodBadge, renderYearChipsHtml, renderHfSyncReportHtml, renderHeaderMetaHtml, renderStepsHtml };
    if (root) root.TVCacheRebuildStepsUI = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
