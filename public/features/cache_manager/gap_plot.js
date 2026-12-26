/* 4-Step Automatic Gap Audit, Count Reconciliation & Interactive SVG Plot (`window.TVCacheGapPlot`).
 * Runs 4 genuinely automatic live checks (1: Live MT5 Fetch, 2: Cross-TF + Ticks + silent EA v118,
 * 3: Raw .hcc + Cache Audit [backend step=4], 4: External Feed + Verdict [backend step=5]).
 * Never shows a dead "skipped" Step 3 row; isolated C:\MT5_Repair stays cleanly in Stage 2 below.
 * Zero localStorage writes. */
(function (root) {
    'use strict';

    const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const serverOf = (b) => String(b || '').replace(/^MT5@/i, '').trim();
    const fmtDisk = (b) => { const n = Number(b || 0); return n <= 0 ? '0 B' : (n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`); };
    const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

    const STEP_DEFS = [
        { n: 1, key: '1', title: 'Live MT5 Fetch', sub: 'copy_rates_range + copy_rates_from (±2d, no cache)' },
        { n: 2, key: '2', title: 'Cross-TF, Ticks & EA', sub: 'M5 / M15 / H1 / D1 + local .tkc + auto EA v118 check' },
        { n: 3, key: '4', title: 'Raw .hcc & Cache Audit', sub: 'YYYY.hcc + next year + staged Parquet read-only check' },
        { n: 4, key: '5', title: 'External Feed & Verdict', sub: 'Visual reference candles + reconciled bar verdict' },
    ];

    function renderSvgCandles(candles, opts = {}) {
        if (root.TVCacheVisualPlot?.renderSvgCandles) return root.TVCacheVisualPlot.renderSvgCandles(candles, opts);
        const list = Array.isArray(candles) ? candles.filter((c) => Number.isFinite(c?.open) && Number.isFinite(c?.close)) : [];
        if (!list.length) return `<div class="cm-plot-empty"><b>${esc(opts.title || '')}</b><span>No bars returned for this window.</span></div>`;
        return `<div class="cm-plot-box"><div class="cm-plot-hd"><span>${esc(opts.title || '')}</span><span>${list.length} bars</span></div></div>`;
    }

    function renderOverlaySvg(mt5Candles, extCandles, targetDate, w = 520, h = 160) {
        if (root.TVCacheVisualPlot?.renderOverlaySvg) return root.TVCacheVisualPlot.renderOverlaySvg(mt5Candles, extCandles, targetDate, w, h);
        return `<div class="cm-plot-empty"><b>Overlay</b><span>Overlay module not loaded.</span></div>`;
    }

    function stepDetailLine(key, d, eaStep) {
        if (!d) return '';
        if (d.error) return d.error;
        if (key === '1') {
            return `M1=${d.target_m1_bars ?? 0} · D1=${d.target_d1_bars ?? 0} · from()=${d.copy_rates_from_day_bars ?? 0}${d.spacing?.is_uniform_coarse ? ` · ${d.spacing.step_label} uniform (${d.spacing.span_hours}h)` : ''}${d.elapsed_ms ? ` · ${d.elapsed_ms}ms` : ''}`;
        }
        if (key === '2') {
            const t = d.tf_counts || {};
            const tk = d.ticks_count >= 0 ? `ticks=${d.ticks_count}` : 'no local .tkc';
            let ea = 'EA: Python IPC';
            if (eaStep?.ok && eaStep?.data) {
                const dt = eaStep.data;
                ea = `EA v118: M1=${dt.m1_bars ?? 0}, M5=${dt.m5_bars ?? 0}, H1=${dt.h1_bars ?? 0}${Number(dt.m1_err) > 0 ? ` err=${dt.m1_err}` : ''}`;
            }
            return `M5=${t.M5 ?? 0} · M15=${t.M15 ?? 0} · H1=${t.H1 ?? 0} · D1=${t.D1 ?? 0} · ${tk} · ${ea}${d.elapsed_ms ? ` · ${d.elapsed_ms}ms` : ''}`;
        }
        if (key === '4') {
            const hccLbl = d.hcc_ok === false ? `WARN ${d.year}.hcc` : `${d.year}.hcc ${fmtDisk(d.hcc_bytes)}`;
            const stg = d.staged_1m_exists ? `Staged M1=${d.staged_1m_day_bars ?? 0}, D1=${d.staged_1d_near_bars ?? 0}` : 'Not staged on VPS';
            return `${hccLbl}${d.next_hcc_bytes ? ` · ${Number(d.year) + 1}.hcc ${fmtDisk(d.next_hcc_bytes)}` : ''} · ${stg}`;
        }
        if (key === '5') {
            return d.supported ? `${d.provider} (${d.provider_symbol}): ${(d.candles || []).length} daily candle(s) fetched` : (d.reason || 'No external feed mapped');
        }
        return '';
    }

    const KIND_LABELS = { ext_missing_day: 'missing day', mt5_d1_glitch: 'D1 glitch', missing_day: 'missing day', low_bars: 'low bars', empty_year: 'empty year' };
    function formatBatchNote(hb) {
        if (!hb) return '';
        const n = Number(hb.covered_count || 0);
        if (n <= 0) return `No open ledger issues in ${hb.hcc_file || `${hb.year}.hcc`}.`;
        const byK = hb.by_kind && typeof hb.by_kind === 'object' ? Object.entries(hb.by_kind).map(([k, c]) => `${c} ${KIND_LABELS[k] || k.replace(/_/g, ' ')}`).join(', ') : '';
        const bnd = Array.isArray(hb.boundary_dates) && hb.boundary_dates.length ? ` (+${hb.boundary_dates.length} TZ boundary)` : '';
        return n === 1 ? `1 open issue in ${hb.year}${byK ? ` (${byK})` : ''} — 1 re-download of ${hb.hcc_file} covers it${bnd}.` : `${n} open issues in ${hb.year}${byK ? ` (${byK})` : ''} — 1 re-download of ${hb.hcc_file} covers all ${n}${bnd}.`;
    }

    function cleanVerdictDetail(txt) {
        return String(txt || '').replace(/\s*\(Batch:[^)]*\)\s*$/i, '').trim();
    }

    function findMatchingRepairJob(probe, hb) {
        // Prefer live WS-pushed repair status from TVCacheRepairQueueUI when fresher!
        const rep = root.TVCacheRepairQueueUI?.getStatus?.() || probe.repairStatus || null;
        if (!rep) return { rep: null, myRep: null, tgtDateRec: null, otherDateRecs: [] };
        const probeSrv = serverOf(probe.broker).toLowerCase();
        const myYear = Number(hb?.year || String(probe.date || '').slice(0, 4));
        const allJobs = [rep.running_job, ...(rep.queued_jobs || []), ...(rep.recent_jobs || [])].filter(Boolean);
        const myRep = allJobs.find((j) =>
            String(j.server || '').toLowerCase() === probeSrv &&
            String(j.symbol || '').toUpperCase() === String(probe.symbol || '').toUpperCase() &&
            (j.years || []).includes(myYear)
        ) || null;
        const repDates = Array.isArray(myRep?.result?.dates) ? myRep.result.dates : [];
        const tgtDateRec = repDates.find((d) => d.date === probe.date) || null;
        const otherDateRecs = repDates.filter((d) => d.date !== probe.date);
        return { rep, myRep, tgtDateRec, otherDateRecs };
    }

    function renderKpiStrip(probe, s1, s4, tgtDateRec) {
        const locVal = Number(probe.localBars ?? 0);
        const liveVal = s1.target_m1_bars != null ? Number(s1.target_m1_bars) : null;
        const liveD1 = s1.target_d1_bars != null ? Number(s1.target_d1_bars) : null;
        const stgVal = s4.staged_1m_exists ? Number(s4.staged_1m_day_bars ?? 0) : null;
        const repVal = tgtDateRec ? Number(tgtDateRec.m1_bars ?? 0) : null;
        const liveDiff = liveVal !== null && liveVal > locVal;
        const tile = (lbl, val, sub, cls = '') => `<div class="cm-pr-kpi${cls ? ` ${cls}` : ''}"><span class="cm-pr-kl">${esc(lbl)}</span><b class="cm-pr-kv">${esc(val)}</b><span class="cm-pr-ks">${esc(sub)}</span></div>`;
        return `<div class="cm-pr-kpis">
            ${tile('Local Cache', String(locVal), 'OPFS / input', '')}
            ${tile('Live MT5 Now', liveVal !== null ? String(liveVal) : '…', liveD1 !== null ? `1D: ${liveD1 ? 'present' : 'missing'}` : 'checking', liveDiff ? 'warn' : '')}
            ${tile('Staged VPS', stgVal !== null ? String(stgVal) : '—', s4.staged_1m_exists ? 'Parquet on disk' : (s4.year ? 'not staged' : 'pending'), '')}
            ${tile('Prior Repair', repVal !== null ? String(repVal) : '—', tgtDateRec ? _repairShortLbl(tgtDateRec) : 'no run for day', tgtDateRec?.resolved ? 'ok' : (tgtDateRec && repVal > 0 ? 'warn' : ''))}
        </div>`;
    }

    function _effectiveRes(d) {
        const raw = String(d?.resolution || '');
        const hccB = Number(d?.hcc_before_bytes || 0), hccA = Number(d?.hcc_after_bytes || 0);
        const same = hccB > 0 && hccA > 0 && hccB === hccA;
        const m1 = Number(d?.m1_bars ?? 0), bm1 = Number(d?.before_m1_bars ?? 0);
        if (same && bm1 === 0 && m1 > 0 && m1 <= 60) return 'same_hcc_m1_partial';
        return raw || (m1 === 0 && Number(d?.d1_bars ?? 0) === 0 ? 'confirmed_empty' : 'changed_check');
    }

    function _repairShortLbl(d) {
        const res = _effectiveRes(d);
        if (res === 'same_hcc_offset_diff') return 'same .hcc (DST shift)';
        if (res === 'same_hcc_m1_partial') return 'same .hcc (open bar/DST)';
        if (res === 'unchanged_same_hcc') return 'same .hcc (unchanged)';
        if (res === 'recovered') return 'resolved (+new data)';
        if (res === 'confirmed_empty') return 'confirmed empty';
        return String(d?.verdict || '').replace(/_/g, ' ');
    }

    function _methodShort(m) {
        const v = String(m || '').toLowerCase();
        return v === 'strategy_tester' ? 'Tester M2' : (v === 'ea' ? 'EA' : 'pos');
    }

    function _resolveOutcomeForUi(d, yrRec, hyg, probe, s4) {
        const hccB = Number(d?.hcc_before_bytes || hyg?.hcc_before_bytes?.[String(yrRec?.year || '')] || hyg?.reclaimed_bytes || 0);
        const hccA = Number(d?.hcc_after_bytes || yrRec?.hcc_bytes || 0);
        const same = hccB > 0 && hccA > 0 && hccB === hccA;
        const befM1 = d?.before_m1_bars != null ? Number(d.before_m1_bars) : Number(s4?.staged_1m_day_bars ?? probe?.localBars ?? 0);
        const aftM1 = Number(d?.m1_bars ?? 0);
        const befD1 = d?.before_d1_bars != null ? Number(d.before_d1_bars) : 1;
        const aftD1 = Number(d?.d1_bars ?? 0);
        const resKey = _effectiveRes(d) || (aftM1 === 0 && aftD1 === 0 ? 'confirmed_empty' : (same && aftD1 <= befD1 && befM1 === 0 && aftM1 > 0 && aftM1 <= 60 ? 'same_hcc_m1_partial' : (same && befM1 > 0 && aftD1 <= befD1 ? (Math.abs(aftM1 - befM1) > 10 ? 'same_hcc_offset_diff' : 'unchanged_same_hcc') : (d?.verdict === 'recovered_m1_and_d1' ? 'recovered' : 'changed_check'))));
        const map = {
            confirmed_empty: { lbl: 'Confirmed Empty', cls: 'ok', note: d?.note || 'Still empty on fresh server pull.' },
            unchanged_same_hcc: { lbl: 'Same .hcc — Unchanged', cls: 'warn', note: d?.note || 'Broker served identical .hcc bytes.' },
            same_hcc_offset_diff: { lbl: 'Same .hcc — DST/Offset Diff', cls: 'warn', note: d?.note || `Identical .hcc bytes — ${befM1}→${aftM1} diff is UTC/DST slice offset, not new data.` },
            same_hcc_m1_partial: { lbl: 'Same .hcc — Sparse Open Bars', cls: 'warn', note: d?.note || `Identical .hcc bytes — only ${aftM1} sparse/open bar(s), D1 still missing.` },
            recovered: { lbl: 'Resolved (+New Data)', cls: 'ok', note: d?.note || `Recovered ${befM1}→${aftM1} M1 bars.` },
            changed_check: { lbl: '.hcc Changed — Review', cls: 'info', note: d?.note || 'Re-downloaded .hcc size changed; verify plot.' },
        };
        return { ...(map[resKey] || map.changed_check), hccB, hccA, same, befM1, aftM1, befD1, aftD1 };
    }

    function renderDateChip(d) {
        const res = _effectiveRes(d);
        const col = res === 'recovered' || res === 'confirmed_empty' ? '#059669' : (res.startsWith('same_hcc') || res === 'unchanged_same_hcc' ? '#d97706' : '#2563eb');
        return `<span class="cm-pr-chip" style="border-color:${col}44;color:${col};background:${col}12;">${esc(d.date)} · ${esc(_repairShortLbl(d))} (M1=${d.m1_bars ?? 0})</span>`;
    }

    function renderRepairSection(probe, hb, repCtx, hasCompareInVerdict, s4) {
        if (!hb) return '';
        const { rep, myRep, tgtDateRec, otherDateRecs } = repCtx;
        const allYrs = Array.isArray(hb.years_summary) ? hb.years_summary.map((y) => y.year).filter(Boolean) : [];
        const allDts = Array.isArray(hb.years_summary) ? hb.years_summary.flatMap((y) => y.dates || []).filter(Boolean) : [];
        const otherYrs = Array.isArray(hb.years_summary) ? hb.years_summary.filter((y) => !y.is_current_target) : [];
        const repBadge = rep ? (rep.installed ? 'Ready' : (rep.can_auto_provision ? 'Auto-setup on first run' : 'No MT5 source')) : 'Ready';
        const repStatusPill = rep ? `<span class="cm-pill ${rep.installed ? 'ok' : 'info'}" style="height:19px;font-size:9.5px;padding:0 7px;" title="Isolated Repair Terminal · C:\\MT5_Repair · Algo OFF · DPAPI RAM">${esc(repBadge)} · ${esc(fmtDisk(rep.media_bytes))}${rep.queued_count ? ` · ${rep.queued_count} queued` : ''}</span>` : '';
        const repDatesAll = Array.isArray(myRep?.result?.dates) ? myRep.result.dates : [];
        const emptyFresh = repDatesAll.filter((d) => _effectiveRes(d) === 'confirmed_empty').map((d) => d.date);
        const sameHccDates = repDatesAll.filter((d) => ['unchanged_same_hcc', 'same_hcc_offset_diff', 'same_hcc_m1_partial'].includes(_effectiveRes(d))).map((d) => d.date);
        const allRepDates = repDatesAll.map((d) => d.date).filter(Boolean);
        const isLiveRep = myRep && (myRep.status === 'queued' || myRep.status === 'running');
        const scopedDates = Array.isArray(hb.covered_dates) ? hb.covered_dates : [];
        const dateBtns = scopedDates.length > 1 || (scopedDates.length === 1 && scopedDates[0] !== probe.date)
            ? `<div class="cm-pr-dates">${scopedDates.slice(0, 12).map((dt) => `<button type="button" class="cm-btn cm-btn-sm ${dt === probe.date ? 'cm-btn-pri' : ''}" style="height:21px;padding:0 7px;font-size:10px;" data-cm-probe-date="${esc(dt)}" data-cm-probe-kind="${esc((hb.covered_items || []).find((x) => x.date === dt)?.kind || 'ext_missing_day')}" data-cm-probe-bars="0">${esc(dt)}</button>`).join('')}${scopedDates.length > 12 ? `<span class="cm-pr-mut">+${scopedDates.length - 12} more</span>` : ''}</div>`
            : '';
        const yrScopeHint = otherYrs.length ? `<div class="cm-pr-mut">Other open years: ${otherYrs.map((y) => `${esc(y.year)} (${y.count})`).join(' · ')} · ${esc(hb.all_years_note || '')}</div>` : '';
        const rqSel = root.TVCacheRepairQueueUI?.renderMethodSelectHtml ? `<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:10px;color:var(--fr-mut);"><span>Method:</span>${root.TVCacheRepairQueueUI.renderMethodSelectHtml('tv-cm-gap-method')}</div>` : '';
        const actBtns = hb.covered_count > 0 ? `${rqSel}<div class="cm-pr-acts">
            <button type="button" class="cm-btn cm-btn-sm cm-btn-pri" data-cm-repair-years="${esc(String(hb.year))}" data-cm-repair-dates="${esc(scopedDates.join(','))}">Queue Repair (${esc(hb.hcc_file)})</button>
            ${!hasCompareInVerdict ? `<button type="button" class="cm-btn cm-btn-sm" data-cm-part-verify="${esc(hb.year)}">${hb.covered_count > 1 ? `Compare ${esc(hb.year)} (1× for ${hb.covered_count})` : `Compare ${esc(hb.year)}`}</button>` : ''}
            ${allYrs.length > 1 ? `<button type="button" class="cm-btn cm-btn-sm" data-cm-repair-years="${esc(allYrs.join(','))}" data-cm-repair-dates="${esc(allDts.join(','))}">Queue All ${allYrs.length} Years</button>` : ''}
        </div>` : '';
        let runHtml = '';
        if (myRep) {
            const hyg = myRep.cleanup?.hygiene;
            const yrRec = (myRep.result?.years || []).find((y) => Number(y.year) === Number(hb.year)) || myRep.result?.years?.[0] || null;
            const outUi = tgtDateRec ? _resolveOutcomeForUi(tgtDateRec, yrRec, hyg, probe, s4) : null;
            const delSz = Number(hyg?.hcc_before_bytes?.[String(hb.year)] || hyg?.reclaimed_bytes || 0);
            const aftSz = Number(yrRec?.hcc_bytes || 0);
            const mLbl = _methodShort(myRep.result?.download_method || myRep.download_method);
            const proofChips = hyg ? [
                `✓ Deleted ${(hyg.target_hcc_deleted || []).join(', ') || hb.hcc_file}${delSz > 0 ? ` (${fmtDisk(delSz)})` : ''}`,
                `✓ .hc wiped (${hyg.hc_wiped ?? 0}${Number(hyg.hc_wiped || 0) === 0 ? ' — none cached' : ''})`,
                '✓ Restarted C:\\MT5_Repair',
                aftSz > 0 ? `✓ Fresh ${hb.hcc_file} (${fmtDisk(aftSz)}${delSz > 0 ? (delSz === aftSz ? ' · SAME' : ' · CHANGED') : ''})` : '',
            ].filter(Boolean) : [];
            const clnNote = myRep.cleanup ? (myRep.cleanup.held_for_review ? `Held ${fmtDisk(myRep.cleanup.remaining_bytes)} (review active)` : `Wiped to ${fmtDisk(myRep.cleanup.remaining_bytes)}`) : '';
            const cmpHtml = outUi ? `<div style="margin-top:5px;padding:6px 8px;border-radius:6px;border:1px solid var(--fr-bd);background:var(--fr-bg);font-size:10.5px;display:flex;flex-direction:column;gap:3px;">
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                    <span class="mono" style="font-weight:700;">${esc(probe.date)}</span>
                    <span class="cm-pill ${outUi.cls}" style="height:17px;font-size:9.5px;padding:0 6px;">${esc(outUi.lbl)}</span>
                    <span class="cm-pr-mut">Before: M1=${outUi.befM1} · D1=${outUi.befD1} → <b style="color:var(--fr-fg);">After: M1=${outUi.aftM1} · D1=${outUi.aftD1}</b></span>
                    ${outUi.hccB > 0 && outUi.hccA > 0 ? `<span class="cm-pr-mut mono">· .hcc ${esc(fmtDisk(outUi.hccB))} → ${esc(fmtDisk(outUi.hccA))}${outUi.same ? ' (identical)' : ''}</span>` : ''}
                </div>
                <div class="cm-pr-mut">${esc(outUi.note)}</div>
            </div>` : '';
            const othHtml = otherDateRecs.length ? `<details class="cm-pr-rep-other"><summary>${plural(otherDateRecs.length, 'other date')} from this repair run (${esc((myRep.years || []).join(', '))})</summary><div class="cm-pr-dates" style="margin-top:4px;">${otherDateRecs.slice(0, 16).map(renderDateChip).join('')}</div></details>` : '';
            const pr = myRep.progress || {};
            const livePct = Number(pr.total || 0) > 0 ? Math.min(100, Math.round((Number(pr.done || 0) / Number(pr.total)) * 100)) : (isLiveRep ? 22 : 0);
            const liveElap = myRep.started_at && isLiveRep ? Math.max(0, Math.floor(Date.now() / 1000) - Number(myRep.started_at)) : 0;
            const liveSpd = Number(pr.speed_bps || 0) >= 1048576 ? `${(Number(pr.speed_bps) / 1048576).toFixed(1)} MB/s` : (Number(pr.speed_bps || 0) >= 1024 ? `${Math.round(Number(pr.speed_bps) / 1024)} KB/s` : '');
            const liveBarHtml = isLiveRep ? `<div id="tv-cm-gap-live-root" data-cm-gap-job-id="${esc(myRep.job_id)}" style="margin-top:5px;display:flex;flex-direction:column;gap:4px;">
                <div data-cm-gap-slot="detail" style="font-size:10.5px;color:var(--fr-fg);">${esc([pr.detail || myRep.phase || 'Starting on C:\\MT5_Repair…', pr.active_file ? `${pr.active_file}` : '', liveSpd, liveElap ? `${liveElap}s` : ''].filter(Boolean).join(' · '))}</div>
                <div class="cm-busy-bar" style="height:4px;"><span data-cm-gap-bar="1" style="width:${livePct || 20}%;"></span></div>
            </div>` : '';
            const fixBtns = !isLiveRep && myRep.status === 'done' ? [
                emptyFresh.length ? `<button type="button" class="cm-btn cm-btn-sm cm-btn-pri" data-cm-anom-bulk-dates="${esc(emptyFresh.join(','))}" data-cm-anom-bulk-st="accepted" style="height:21px;padding:0 7px;font-size:10px;" title="Mark all empty-after-fresh-download dates as Valid closures">Mark ${emptyFresh.length} Empty Valid</button>` : '',
                sameHccDates.length ? `<button type="button" class="cm-btn cm-btn-sm" data-cm-anom-bulk-dates="${esc(sameHccDates.join(','))}" data-cm-anom-bulk-st="accepted" style="height:21px;padding:0 7px;font-size:10px;" title="Mark all dates whose fresh .hcc was byte-identical as Valid broker closures">Mark ${sameHccDates.length} Same-.hcc Valid</button>` : '',
                allRepDates.length > 1 ? `<button type="button" class="cm-btn cm-btn-sm" data-cm-anom-bulk-dates="${esc(allRepDates.join(','))}" data-cm-anom-bulk-st="accepted" style="height:21px;padding:0 7px;font-size:10px;" title="Accept all ${allRepDates.length} fresh-verified date(s) from this run in 1 click">Accept All ${allRepDates.length} Valid</button>` : '',
                sameHccDates.length ? `<button type="button" class="cm-btn cm-btn-sm cm-btn-danger" data-cm-anom-bulk-dates="${esc(sameHccDates.join(','))}" data-cm-anom-bulk-st="issue" style="height:21px;padding:0 7px;font-size:10px;" title="Flag same-.hcc gaps as confirmed broker outages">Flag ${sameHccDates.length} Issue</button>` : '',
            ].filter(Boolean).join('') : '';
            runHtml = `<div class="cm-pr-repbox">
                <div class="cm-pr-rep-hd">
                    <span><b>Last Run (${esc((myRep.years || [hb.year]).join(', '))})</b> · C:\\MT5_Repair (${esc(mLbl)}${myRep.result?.tester_warmed ? ' · Tester M2' : ''}) · ${esc(myRep.status)}${clnNote ? ` · ${esc(clnNote)}` : ''}${myRep.error ? ` · ${esc(myRep.error)}` : ''}</span>
                    <span style="display:flex;gap:4px;align-items:center;">
                        ${isLiveRep ? `<button type="button" class="cm-btn cm-btn-sm cm-btn-danger" data-cm-repair-cancel="${esc(myRep.job_id)}" style="height:21px;padding:0 7px;font-size:10px;">Cancel</button>` : ''}
                    </span>
                </div>
                ${liveBarHtml}
                ${fixBtns ? `<div class="cm-pr-dates" style="margin-top:5px;">${fixBtns}</div>` : ''}
                ${proofChips.length ? `<div class="cm-pr-dates" style="margin-top:4px;">${proofChips.map((t) => `<span class="cm-pill mut" style="height:17px;font-size:9.5px;padding:0 6px;">${esc(t)}</span>`).join('')}</div>` : ''}
                ${cmpHtml}${othHtml}
            </div>`;
        } else if (probe.repairMsg) {
            runHtml = `<div class="cm-pr-mut">${esc(probe.repairMsg)}</div>`;
        }
        return `<section class="cm-pr-card cm-pr-repair">
            <div class="cm-pr-card-hd"><div><div class="cm-pr-card-title">${esc(hb.hcc_file)} · Isolated Cold Repair</div><div class="cm-pr-mut">C:\\MT5_Repair · Algo OFF · Deletes target .hcc + cache\\*.hc + restarts before verify</div></div>${repStatusPill}</div>
            <div class="cm-pr-note">${esc(formatBatchNote(hb))}</div>${dateBtns}${yrScopeHint}${actBtns}${runHtml}
        </section>`;
    }

    function renderProbeDrawerHtml(probe) {
        if (!probe) return '';
        const steps = probe.steps || {};
        const eaStep = steps['3'] || null;
        const doneN = STEP_DEFS.filter((sd) => Boolean(steps[sd.key])).length;
        const pct = Math.min(100, Math.round((doneN / STEP_DEFS.length) * 100));
        const running = Boolean(probe.running);
        const s1 = steps['1'] || {}, s4 = steps['4'] || {}, s5 = steps['5'] || {};
        const hb = s4.hcc_batch && typeof s4.hcc_batch === 'object' ? s4.hcc_batch : null;
        const repCtx = findMatchingRepairJob(probe, hb);
        const v = probe.verdict || null;
        const vCls = v ? (v.severity === 'ok' ? 'ok' : (v.severity === 'error' ? 'err' : (v.severity === 'info' ? 'info' : 'warn'))) : '';
        const hasCompareInVerdict = Boolean(v && v.suggested_action === 'resync_year');
        const eaBadge = eaStep?.ok ? `<span class="cm-pill ok" style="height:18px;font-size:9.5px;padding:0 6px;">EA v118 Live</span>` : `<span class="cm-pill mut" style="height:18px;font-size:9.5px;padding:0 6px;">Python IPC</span>`;

        // 1. Compact Progress Header
        const progHtml = `<div class="cm-pr-top"><div class="cm-pr-top-row"><span class="cm-pr-top-lbl">${running ? `Running check ${probe.currentStep || 1}/${STEP_DEFS.length}…` : (probe.aborted ? 'Stopped by user' : `All ${doneN}/${STEP_DEFS.length} checks complete`)}</span><span style="display:flex;align-items:center;gap:6px;"><span class="cm-pr-pct">${pct}%</span>${running ? `<button id="tv-cm-probe-stop" type="button" class="cm-btn cm-btn-sm cm-btn-danger" style="height:22px;font-size:10.5px;">Stop</button>` : `<button id="tv-cm-probe-rerun" type="button" class="cm-btn cm-btn-sm" style="height:22px;font-size:10.5px;">↻ Re-run</button>`}</span></div><div class="cm-busy-bar" style="height:4px;"><span style="width:${pct}%;"></span></div></div>`;

        // 2. Promoted Verdict Banner + Reconciled Bar Count Strip
        const showKpis = Boolean(Object.keys(steps).length);
        const vHtml = v ? `<div class="cm-pr-verdict ${vCls}">
            <div class="cm-pr-v-hd"><strong>${esc(v.label)}</strong><span class="cm-pr-v-dt">${esc(probe.date)}</span></div>
            <div class="cm-pr-v-txt">${esc(cleanVerdictDetail(v.detail))}</div>
            ${renderKpiStrip(probe, s1, s4, repCtx.tgtDateRec)}
            <div class="cm-pr-acts">
                <button type="button" class="cm-btn cm-btn-sm cm-btn-pri" data-cm-anom-status="accepted" data-cm-anom-date="${esc(probe.date)}" data-cm-anom-kind="${esc(probe.kind || 'ext_missing_day')}">Mark Valid</button>
                <button type="button" class="cm-btn cm-btn-sm cm-btn-danger" data-cm-anom-status="issue" data-cm-anom-date="${esc(probe.date)}" data-cm-anom-kind="${esc(probe.kind || 'ext_missing_day')}">Flag Real Issue</button>
                ${hasCompareInVerdict ? `<button type="button" class="cm-btn cm-btn-sm" data-cm-part-verify="${esc(probe.date.slice(0, 4))}">Compare ${esc(probe.date.slice(0, 4))}</button>` : ''}
            </div>
        </div>` : (showKpis ? `<section class="cm-pr-card">${renderKpiStrip(probe, s1, s4, repCtx.tgtDateRec)}</section>` : '');

        // 3. Promoted Visual Plot Card (clear downsampled count label!)
        const mt5D1 = s1.mt5_d1_candles || [], mt5Intra = s1.mt5_intraday_candles || [], extD1 = s5.candles || [];
        const pMode = probe.plotMode || 'side';
        const showPlot = Boolean(mt5D1.length || mt5Intra.length || extD1.length);
        const rawIntraTot = Number(s1.target_m1_bars || mt5Intra.length);
        const intraTitle = rawIntraTot > mt5Intra.length
            ? `MT5 Intraday (${probe.date}) · ${mt5Intra.length} shown of ${rawIntraTot}`
            : `MT5 Intraday (${probe.date}) · ${s1.spacing?.step_label || '1m'}`;
        let plotBody = '';
        if (showPlot) {
            if (pMode === 'single') {
                plotBody = mt5Intra.length
                    ? renderSvgCandles(mt5Intra, { title: intraTitle, w: 520, h: 170, intraday: true, plotId: 'plt_s_intra', offsetSec: Number(s1.broker_offset_sec || 0) })
                    : renderSvgCandles(mt5D1, { targetDate: probe.date, title: 'MT5 Daily (±3d)', w: 520, h: 170, plotId: 'plt_s_d1', offsetSec: Number(s1.broker_offset_sec || 0) });
            } else if (pMode === 'overlay') {
                plotBody = renderOverlaySvg(mt5D1, extD1, probe.date);
            } else {
                plotBody = `<div class="cm-plot-grid">
                    ${renderSvgCandles(mt5D1, { targetDate: probe.date, title: 'MT5 Daily (±3d)', plotId: 'plt_mt5_d1', syncGroup: 'daily', offsetSec: Number(s1.broker_offset_sec || 0) })}
                    ${renderSvgCandles(extD1, { targetDate: probe.date, title: s5.supported ? `${s5.provider} (${s5.provider_symbol})` : 'External Feed', plotId: 'plt_ext_d1', syncGroup: 'daily' })}
                </div>
                ${mt5Intra.length ? renderSvgCandles(mt5Intra, { title: intraTitle, w: 520, h: 148, intraday: true, plotId: 'plt_mt5_intra', offsetSec: Number(s1.broker_offset_sec || 0) }) : ''}`;
            }
        }
        const plotHtml = showPlot ? `<section class="cm-pr-plot"><div class="cm-ci-hd"><span class="cm-card-title">Visual Plot · ${esc(probe.date)}</span><div class="cm-seg-sm"><button type="button" class="${pMode === 'side' ? 'active' : ''}" data-cm-plot-mode="side">Side-by-Side</button><button type="button" class="${pMode === 'single' ? 'active' : ''}" data-cm-plot-mode="single">Single (MT5)</button><button type="button" class="${pMode === 'overlay' ? 'active' : ''}" data-cm-plot-mode="overlay">Overlay</button></div></div>${plotBody}</section>` : '';

        // 4. Compact 4-Step Automatic Live Audit Checklist (zero skipped blue `i` row!)
        const rows = STEP_DEFS.map((sd) => {
            const r = steps[sd.key] || null;
            const isCur = running && Number(probe.currentStep) === sd.n;
            const warnHcc = sd.key === '4' && r && r.hcc_ok === false;
            const icon = r ? (r.error ? '✗' : (warnHcc ? '⚠' : '✓')) : (isCur ? '⏳' : '○');
            const icCls = r ? (r.error ? 'err' : (warnHcc ? 'run' : 'ok')) : (isCur ? 'run' : 'idle');
            return `<div class="cm-pr-row"><span class="cm-pr-ic ${icCls}">${icon}</span><div class="cm-pr-row-b"><div class="cm-pr-title"><b>${sd.n}. ${esc(sd.title)}</b></div><div class="cm-pr-sub">${esc(r ? stepDetailLine(sd.key, r, eaStep) : sd.sub)}</div></div></div>`;
        }).join('');
        const checksHtml = `<section class="cm-pr-card"><div class="cm-pr-card-hd"><span class="cm-pr-card-title">Live Audit Checks (${doneN}/${STEP_DEFS.length})</span>${eaBadge}</div><div class="cm-pr-steps">${rows}</div></section>`;

        // 5. Dedicated Stage 2: .hcc Batch & Isolated Repair Card
        const repairHtml = renderRepairSection(probe, hb, repCtx, hasCompareInVerdict, s4);

        return `<div class="cm-pr-wrap">${progHtml}${vHtml}${plotHtml}${checksHtml}${repairHtml}</div>`;
    }

    async function runProbeSequence({ broker, symbol, date, kind, localBars = 0, state, onUpdate, signal }) {
        const resolve = root.TVCacheHfControls?.resolveBridgeTarget;
        const target = resolve ? resolve(broker) : null;
        if (!target) return { ok: false, error: 'MT5 worker not connected' };
        const probe = { broker, symbol, date, kind: kind || 'ext_missing_day', localBars: Number(localBars || 0), running: true, aborted: false, currentStep: 1, plotMode: 'side', steps: {}, verdict: null };
        state.probe = probe;
        state.drawerRight = 'probe';
        onUpdate?.();
        const postStep = async (step, extra = {}) => {
            const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
            const timer = ctrl ? setTimeout(() => ctrl.abort(), 25000) : null;
            const onOuter = () => ctrl?.abort();
            signal?.addEventListener?.('abort', onOuter, { once: true });
            try {
                const resp = await fetch(`${target.base}/api/hf/v3/probe_gap_step`, {
                    method: 'POST', headers: target.headers,
                    body: JSON.stringify({ symbol, date, step, account_id: target.accountId || '', ...extra }),
                    signal: ctrl ? ctrl.signal : undefined,
                });
                const j = await resp.json().catch(() => ({}));
                if (!resp.ok) return { error: j?.detail || `HTTP ${resp.status}` };
                return j;
            } catch (err) {
                return { error: signal?.aborted ? 'Aborted' : (err?.name === 'AbortError' ? 'Timed out' : String(err?.message || err)) };
            } finally {
                if (timer) clearTimeout(timer);
                signal?.removeEventListener?.('abort', onOuter);
            }
        };
        for (const sd of STEP_DEFS) {
            if (signal?.aborted) { probe.aborted = true; break; }
            probe.currentStep = sd.n;
            onUpdate?.();
            if (sd.n === 2) {
                // Run Cross-TF/Ticks AND silent EA v118 check concurrently (<1ms noop when v118 not live!)
                const [r2, r3] = await Promise.all([postStep(2), postStep(3)]);
                probe.steps['2'] = r2;
                if (r3 && !r3.error) probe.steps['3'] = r3;
            } else if (sd.n === 4) {
                const res = await postStep(5, {
                    prior_steps: { '1': probe.steps['1'], '2': probe.steps['2'], '3': probe.steps['3'], '4': probe.steps['4'] },
                    local_m1_bars: probe.localBars,
                });
                probe.steps['5'] = res;
                if (res?.verdict) probe.verdict = res.verdict;
            } else {
                const backendStep = Number(sd.key);
                const res = await postStep(backendStep);
                probe.steps[sd.key] = res;
                if (backendStep === 4 && !res?.error) {
                    fetch(`${target.base}/api/hf/v3/repair/status`, { headers: target.headers })
                        .then((r) => r.ok ? r.json() : null)
                        .then((j) => { if (j && state.probe === probe) { probe.repairStatus = j; onUpdate?.(); } })
                        .catch(() => {});
                }
            }
            onUpdate?.();
        }
        probe.running = false;
        onUpdate?.();
        return { ok: true, probe };
    }

    function bindControls(modal, { selected, state, redraw }) {
        root.TVCacheVisualPlot?.bindCrosshairs?.(modal);
        if (!selected) return;
        const startProbe = (date, kind, localBars) => {
            if (!date || state.probe?.running) return;
            state.probeAbort?.abort?.();
            const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
            state.probeAbort = ctrl;
            runProbeSequence({ broker: selected.broker, symbol: selected.symbol, date, kind, localBars, state, onUpdate: redraw, signal: ctrl?.signal || null })
                .finally(() => { if (state.probeAbort === ctrl) state.probeAbort = null; });
        };
        modal.querySelectorAll('[data-cm-probe-date]').forEach((b) => {
            b.onclick = () => startProbe(b.getAttribute('data-cm-probe-date') || '', b.getAttribute('data-cm-probe-kind') || 'ext_missing_day', Number(b.getAttribute('data-cm-probe-bars') || 0));
        });
        modal.querySelector('#tv-cm-probe-stop')?.addEventListener('click', () => { state.probeAbort?.abort?.(); });
        modal.querySelector('#tv-cm-probe-rerun')?.addEventListener('click', () => { if (state.probe?.date) startProbe(state.probe.date, state.probe.kind, state.probe.localBars); });
        modal.querySelectorAll('[data-cm-plot-mode]').forEach((b) => {
            b.onclick = () => { if (state.probe) { state.probe.plotMode = b.getAttribute('data-cm-plot-mode') || 'side'; redraw(); } };
        });
        const pollRepair = (target) => {
            if (state._repairPollTimer) { clearTimeout(state._repairPollTimer); state._repairPollTimer = null; }
            const tick = async () => {
                if (!state.probe) return;
                try {
                    const resp = await fetch(`${target.base}/api/hf/v3/repair/status`, { headers: target.headers });
                    const j = await resp.json().catch(() => ({}));
                    if (resp.ok && state.probe) {
                        state.probe.repairStatus = j;
                        redraw();
                        if (j.running_job || (j.queued_count || 0) > 0) state._repairPollTimer = setTimeout(tick, 3000);
                    }
                } catch (_) { /* silent stop on transient disconnect */ }
            };
            state._repairPollTimer = setTimeout(tick, 1200);
        };
        modal.querySelector('#tv-cm-gap-method')?.addEventListener('change', (e) => {
            root.TVCacheRepairQueueUI?.setDownloadMethod?.(e.target.value);
            redraw();
        });
        modal.querySelectorAll('[data-cm-repair-years]').forEach((b) => {
            b.onclick = async () => {
                const target = root.TVCacheHfControls?.resolveBridgeTarget?.(selected.broker);
                if (!target || !state.probe) return;
                const years = (b.getAttribute('data-cm-repair-years') || '').split(',').map((x) => Number(x)).filter((n) => n >= 1970);
                const dates = (b.getAttribute('data-cm-repair-dates') || '').split(',').filter(Boolean);
                const srv = serverOf(selected.broker);
                const dlMethod = root.TVCacheRepairQueueUI?.getDownloadMethod?.() || 'copy_rates_from_pos';
                state.probe.repairMsg = `Queueing ${years.length > 1 ? `${years.length} years` : `${years[0]}.hcc`} on isolated Repair Terminal (${_methodShort(dlMethod)})…`;
                redraw();
                try {
                    const resp = await fetch(`${target.base}/api/hf/v3/repair/enqueue`, {
                        method: 'POST', headers: target.headers,
                        body: JSON.stringify({ symbol: selected.symbol, server: srv, account_id: target.accountId || '', years, dates, download_method: dlMethod }),
                    });
                    const j = await resp.json().catch(() => ({}));
                    if (resp.ok && j.status) {
                        state.probe.repairStatus = j.status;
                        state.probe.repairMsg = '';
                        redraw();
                        // Drive instant WS-pushed realtime updates into SS2 via shared repair queue poller!
                        if (root.TVCacheRepairQueueUI?.startPolling) {
                            root.TVCacheRepairQueueUI.startPolling(target, () => redraw(), () => redraw());
                        } else {
                            pollRepair(target);
                        }
                    } else {
                        state.probe.repairMsg = j?.detail || `HTTP ${resp.status}`;
                        redraw();
                    }
                } catch (err) {
                    state.probe.repairMsg = String(err?.message || err);
                    redraw();
                }
            };
        });
        modal.querySelectorAll('[data-cm-accept-empty]').forEach((b) => {
            b.onclick = async () => {
                const target = root.TVCacheHfControls?.resolveBridgeTarget?.(selected.broker);
                const dates = (b.getAttribute('data-cm-accept-empty') || '').split(',').filter(Boolean);
                if (!target || !dates.length || !state.probe) return;
                state.probe.repairMsg = `Marking ${dates.length} fresh-verified empty date(s) valid…`;
                redraw();
                let okN = 0;
                for (const dt of dates) {
                    const r = await fetch(`${target.base}/api/hf/v3/anomalies/accept`, {
                        method: 'POST', headers: target.headers,
                        body: JSON.stringify({ symbol: selected.symbol, account_id: target.accountId || '', date: dt, status: 'accepted', note: 'Confirmed empty on fresh C:\\MT5_Repair .hcc download' }),
                    }).catch(() => null);
                    if (r && r.ok) okN++;
                }
                state.probe.repairMsg = `Marked ${okN}/${dates.length} date(s) valid closure.`;
                redraw();
                root.TVCacheHfControls?.loadAnomalies?.(selected.broker, selected.symbol)?.then?.(() => redraw());
            };
        });
        modal.querySelectorAll('[data-cm-repair-cancel]').forEach((b) => {
            b.onclick = async () => {
                const target = root.TVCacheHfControls?.resolveBridgeTarget?.(selected.broker);
                const jid = b.getAttribute('data-cm-repair-cancel') || '';
                if (!target || !jid) return;
                await fetch(`${target.base}/api/hf/v3/repair/cancel`, { method: 'POST', headers: target.headers, body: JSON.stringify({ job_id: jid }) }).catch(() => {});
                pollRepair(target);
            };
        });
    }

    const api = { STEP_DEFS, renderSvgCandles, renderOverlaySvg, renderProbeDrawerHtml, runProbeSequence, bindControls, _formatBatchNote: formatBatchNote };
    if (root) root.TVCacheGapPlot = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
