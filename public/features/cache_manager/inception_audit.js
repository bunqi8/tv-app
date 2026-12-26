/* 4-Source Inception Date Alignment Audit (`window.TVCacheInceptionAudit`).
 * Compares inception dates across:
 *   1. Server (MT5 broker server first bar / daily anchor)
 *   2. Local VPS (staged Parquet / .hcc earliest year on MT5 VPS)
 *   3. Cloud Archive (Hugging Face sealed manifest inception)
 *   4. Browser Cache (OPFS / IDB earliest stored bar)
 * Pure helpers (zero localStorage, zero network calls) — unit-tested directly. */
(function (root) {
    'use strict';

    const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const DAY_MS = 86400000;
    const DIFF_TOL_DAYS = 3; // absorbs weekend / holiday / UTC+2 session boundary drift

    function tfDirFor(res) {
        const r = String(res || '').toUpperCase();
        if (r === '5S' || r.endsWith('S')) return '5S';
        if (r === 'D' || r === '1D' || r.endsWith('D')) return '1D';
        return '1m';
    }

    function fmtIsoDate(ms) {
        const n = Number(ms || 0);
        if (!(n > 0) || !Number.isFinite(n)) return '';
        try { return new Date(n).toISOString().slice(0, 10); } catch (_) { return ''; }
    }

    function fmtNiceDate(ms) {
        const iso = fmtIsoDate(ms);
        if (!iso) return '—';
        try {
            return new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
        } catch (_) { return iso; }
    }

    function minPositiveMsFromParts(partsObj) {
        if (!partsObj || typeof partsObj !== 'object') return 0;
        let minMs = 0;
        for (const v of Object.values(partsObj)) {
            const m = Number(v?.min_ms || 0);
            if (m > 0 && (!minMs || m < minMs)) minMs = m;
        }
        return minMs;
    }

    function computeInceptionAudit({ sel, dailyFirstMs = 0, hfMan = null, vpsStats = null }) {
        if (!sel) return null;
        const tfDir = tfDirFor(sel.res);
        const isMt5 = String(sel.broker || '').toUpperCase().startsWith('MT5');
        const is5s = tfDir === '5S';

        // 1. Server inception (true broker server earliest date; 1D anchor when available)
        const srvAnchorMs = Number(dailyFirstMs || sel.serverFirstMs || 0);
        const srvMs = Number(sel.serverFirstMs || (is5s ? 0 : srvAnchorMs) || 0);
        const srvSource = sel.serverFirstMs > 0
            ? (sel.inceptionSource || 'broker manifest')
            : (srvAnchorMs > 0 && !is5s ? '1D server anchor' : '');

        // 2. Local VPS inception (MT5 only)
        const vi = vpsStats?.inception || null;
        let vpsMs = 0;
        let vpsLabel = '';
        let vpsSub = '';
        if (isMt5 && vpsStats?.success) {
            if (tfDir === '1D') {
                vpsMs = Number(vi?.d1_min_ms || 0);
                vpsSub = vpsMs > 0 ? (vi?.d1_verified ? 'D/all.parquet · verified' : 'D/all.parquet') : (vi?.hcc_min_year ? `.hcc from ${vi.hcc_min_year}` : 'Not staged on VPS');
            } else if (tfDir === '1m') {
                const hf1mMin = minPositiveMsFromParts(hfMan?.timeframes?.['1m']);
                const m1Yr = Number(vi?.m1_min_ms || 0) > 0 ? new Date(Number(vi.m1_min_ms)).getUTCFullYear() : 0;
                const hccYr = Number(vi?.hcc_min_year || 0);
                const onlyActiveStaged = m1Yr >= new Date().getUTCFullYear() && hf1mMin > 0 && hccYr > 0 && hccYr <= new Date(hf1mMin).getUTCFullYear();
                vpsMs = onlyActiveStaged ? 0 : Number(vi?.m1_min_ms || 0);
                vpsSub = onlyActiveStaged
                    ? `Active yr staged · past yrs on HF · .hcc ${hccYr}+`
                    : (vpsMs > 0
                        ? `1m staged${hccYr ? ` · .hcc ${hccYr}+` : ''}`
                        : (hccYr ? `Only .hcc (${hccYr}+), no staged 1m` : 'No staged 1m on VPS'));
                if (!vpsMs && hccYr > 0) vpsLabel = `${hccYr}+ (.hcc)`;
            } else {
                vpsMs = Number(vi?.s5_min_ms || 0);
                const tkcMs = Object.keys(vpsStats?.tkc?.by_month || {}).sort()[0] || '';
                vpsSub = vpsMs > 0 ? `5S staged${tkcMs ? ` · .tkc ${tkcMs}+` : ''}` : (tkcMs ? `Raw .tkc from ${tkcMs}` : 'No 5s staged on VPS');
                if (!vpsMs && tkcMs) vpsLabel = `${tkcMs} (.tkc)`;
            }
        }

        // 3. Hugging Face Cloud Archive inception (for active TF; plus overall manifest anchor)
        const hfTfBucket = hfMan?.timeframes?.[tfDir] || null;
        const hfTfMinMs = minPositiveMsFromParts(hfTfBucket);
        const hfAllMs = Number(hfMan?.inception_ms || 0);
        const hfMs = is5s ? hfTfMinMs : (hfTfMinMs || hfAllMs);
        const hfSub = hfTfMinMs > 0
            ? `${tfDir} archive${hfAllMs > 0 && Math.abs(hfAllMs - hfTfMinMs) > DIFF_TOL_DAYS * DAY_MS ? ` · 1D ${fmtIsoDate(hfAllMs)}` : ''}`
            : (hfAllMs > 0 && !is5s ? `Manifest anchor (${Object.keys(hfMan?.timeframes || {}).join('/')})` : 'Not archived yet');

        // 4. Browser Cache (OPFS / IDB) inception
        const opfsPartMin = minPositiveMsFromParts(sel.partitions);
        const spanMs = Number(sel.spanStartSec || 0) > 0 ? Number(sel.spanStartSec) * 1000 : 0;
        const cacheMs = opfsPartMin || Number(sel.earliestMs || 0) || spanMs;
        const cacheSub = cacheMs > 0
            ? `${String(sel.storage || 'opfs').toUpperCase()} · ${sel.isEndReached ? 'start reached' : `${tfDir} cached`}`
            : 'Empty in browser';

        const hccMinYear = Number(vi?.hcc_min_year || 0);
        const items = [
            { id: 'server', label: isMt5 ? 'Server Inception' : 'Broker Start', ms: srvMs, iso: fmtIsoDate(srvMs), text: fmtNiceDate(srvMs), sub: srvMs > 0 ? srvSource : (isMt5 ? 'Click Smart Sync / Refresh' : 'From cached history'), available: srvMs > 0 },
            ...(isMt5 ? [{ id: 'vps', label: 'Local VPS', ms: vpsMs, iso: fmtIsoDate(vpsMs), text: vpsMs > 0 ? fmtNiceDate(vpsMs) : (vpsLabel || '—'), sub: vpsStats?.success ? vpsSub : 'VPS offline or scanning', available: vpsMs > 0 || Boolean(vpsLabel), yearOnly: !vpsMs && Boolean(hccMinYear && tfDir === '1m') }] : []),
            ...(isMt5 ? [{ id: 'hf', label: 'HF Cloud Archive', ms: hfMs, iso: fmtIsoDate(hfMs), text: fmtNiceDate(hfMs), sub: hfMan ? hfSub : 'No HF manifest yet', available: hfMs > 0 }] : []),
            { id: 'cache', label: 'Browser Cache', ms: cacheMs, iso: fmtIsoDate(cacheMs), text: fmtNiceDate(cacheMs), sub: cacheSub, available: cacheMs > 0 },
        ];

        // Detect meaningful inception differences (> 3 days apart) — never compare 5s rolling window vs 1D anchor!
        const diffs = [];
        const dated = items.filter((x) => x.ms > 0);
        const earliest = dated.length ? Math.min(...dated.map((x) => x.ms)) : 0;
        const refMs = srvMs > 0 ? srvMs : earliest;
        const refLabel = srvMs > 0 ? 'Server' : (dated.find((x) => x.ms === earliest)?.label || 'Earliest');
        const flaggedIds = new Set();

        if (!is5s && refMs > 0) {
            for (const it of dated) {
                const deltaDays = Math.round((it.ms - refMs) / DAY_MS);
                if (Math.abs(deltaDays) > DIFF_TOL_DAYS) {
                    flaggedIds.add(it.id);
                    const dir = deltaDays > 0 ? `${deltaDays.toLocaleString()}d later` : `${Math.abs(deltaDays).toLocaleString()}d earlier`;
                    diffs.push({ id: it.id, label: it.label, deltaDays, text: `${it.label} (${it.iso}) is ${dir} than ${refLabel} (${fmtIsoDate(refMs)})` });
                }
            }
            // Check raw .hcc earliest year when no staged 1m parquet exists on VPS
            if (isMt5 && tfDir === '1m' && vpsMs === 0 && hccMinYear > 0) {
                const refYr = new Date(refMs).getUTCFullYear();
                if (Math.abs(hccMinYear - refYr) >= 1) {
                    flaggedIds.add('vps');
                    diffs.push({ id: 'vps', label: 'Local VPS (.hcc)', deltaDays: (hccMinYear - refYr) * 365, text: `VPS .hcc starts in ${hccMinYear} vs ${refLabel} ${refYr}` });
                }
            }
        }
        // Always include the server 1D anchor when viewing 5s or when 1m serverFirstMs differs from 1D
        const anchorNote = (srvAnchorMs > 0 && (is5s || (srvMs > 0 && Math.abs(srvAnchorMs - srvMs) > DIFF_TOL_DAYS * DAY_MS)))
            ? `Server 1D anchor: ${fmtNiceDate(srvAnchorMs)}`
            : '';

        for (const it of items) it.warn = flaggedIds.has(it.id);
        return {
            tfDir,
            isMt5,
            serverAnchorMs: srvAnchorMs,
            refMs,
            refLabel,
            items,
            diffs,
            hasMismatch: diffs.length > 0,
            anchorNote,
            summaryPill: diffs.length
                ? `Inception Diff (${diffs.length})`
                : (srvMs > 0 ? `Inception: ${fmtNiceDate(srvMs)} ✓` : (cacheMs > 0 ? `Cache from ${fmtNiceDate(cacheMs)}` : '')),
        };
    }

    function renderInceptionCardHtml(audit) {
        if (!audit || !Array.isArray(audit.items) || !audit.items.length) return '';
        const cols = audit.items.length;
        const cells = audit.items.map((it) => {
            const cls = it.warn ? ' warn' : (it.available ? ' ok' : ' empty');
            const badge = it.warn ? '<span class="cm-inc-dot warn" title="Differs from reference inception by > 3 days">Diff</span>' : (it.available ? '<span class="cm-inc-dot ok">✓</span>' : '');
            return `<div class="cm-inc-cell${cls}">
                <span class="cm-inc-lbl">${esc(it.label)} ${badge}</span>
                <span class="cm-inc-val">${esc(it.text)}</span>
                <span class="cm-inc-sub">${esc(it.sub)}</span>
            </div>`;
        }).join('');
        const warnHtml = audit.hasMismatch
            ? `<div class="cm-inc-warn">
                <span class="cm-inc-warn-ic">⚠</span>
                <div style="min-width:0;flex:1;">
                    <strong>Inception mismatch detected</strong>
                    <div class="cm-inc-warn-list">${audit.diffs.map((d) => `<span>${esc(d.text)}</span>`).join('')}</div>
                </div>
            </div>`
            : '';
        const note = audit.anchorNote ? `<span class="cm-hf-stat">${esc(audit.anchorNote)}</span>` : '';
        return `<div class="cm-card cm-inc-card${audit.hasMismatch ? ' has-warn' : ''}">
            <div class="cm-card-hd">
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                    <span class="cm-card-title">Inception Alignment (${esc(audit.tfDir)})</span>
                    <span class="cm-pill ${audit.hasMismatch ? 'warn' : (audit.refMs > 0 ? 'ok' : 'mut')}">${audit.hasMismatch ? `${audit.diffs.length} mismatch${audit.diffs.length === 1 ? '' : 'es'}` : (audit.refMs > 0 ? 'All aligned' : 'Checking')}</span>
                </div>
                ${note}
            </div>
            <div class="cm-inc-grid cols-${cols}">${cells}</div>
            ${warnHtml}
        </div>`;
    }

    const api = { computeInceptionAudit, renderInceptionCardHtml, fmtIsoDate, fmtNiceDate };
    if (root) root.TVCacheInceptionAudit = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
