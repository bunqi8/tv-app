/* 5-Step Gap Verification Probe Runner & Side-by-Side SVG Plot (`window.TVCacheGapPlot`).
 * Orchestrates stateless per-step RPCs (POST /api/hf/v3/probe_gap_step) so progress updates
 * cleanly 1/5 -> 5/5 with instant Stop cancel and zero Cloudflare tunnel timeouts.
 * Zero localStorage writes; renders crisp SVG candlesticks for Single / Side-by-Side / Overlay. */
(function (root) {
    'use strict';

    const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const serverOf = (b) => String(b || '').replace(/^MT5@/i, '').trim();
    const fmtDisk = (b) => { const n = Number(b || 0); return n <= 0 ? '0 B' : (n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`); };
    const STEP_DEFS = [
        { n: 1, title: 'Python Live Fetch', sub: 'copy_rates_range + copy_rates_from (±2d, no cache)' },
        { n: 2, title: 'Cross-TF & Tick Proof', sub: 'M5 / M15 / H1 / D1 + copy_ticks_range' },
        { n: 3, title: 'Native MQL5 Probe', sub: 'TVAsyncBridge v118 read-only CopyRates (or C:\\MT5_Repair)' },
        { n: 4, title: 'Raw .hcc Disk Audit', sub: 'YYYY.hcc + staged Parquet read-only check' },
        { n: 5, title: 'External Feed & Verdict', sub: 'Side-by-side plot candles (visual only, never OHLC gate)' },
    ];

    function renderSvgCandles(candles, opts = {}) {
        if (root.TVCacheVisualPlot?.renderSvgCandles) return root.TVCacheVisualPlot.renderSvgCandles(candles, opts);
        const { targetDate = '', title = '', w = 240, h = 150, intraday = false } = opts;
        const list = Array.isArray(candles) ? candles.filter((c) => Number.isFinite(c?.open) && Number.isFinite(c?.close)) : [];
        if (!list.length) {
            return `<div class="cm-plot-empty"><b>${esc(title)}</b><span>No bars returned for this window.</span></div>`;
        }
        const padL = 6, padR = 6, padT = 22, padB = 18;
        const innerW = w - padL - padR, innerH = h - padT - padB;
        const lo = Math.min(...list.map((c) => Number(c.low)));
        const hi = Math.max(...list.map((c) => Number(c.high)));
        const span = Math.max(hi - lo, Math.abs(hi) * 0.0005, 1e-6);
        const yOf = (p) => padT + innerH - ((p - lo) / span) * innerH;
        const slotW = innerW / Math.max(1, list.length);
        const bodyW = Math.max(intraday ? 1.2 : 6, Math.min(22, slotW * 0.62));
        const shapes = list.map((c, idx) => {
            const cx = padL + idx * slotW + slotW / 2;
            const isTgt = !intraday && targetDate && c.date === targetDate;
            const up = c.close >= c.open;
            const col = up ? '#059669' : '#dc2626';
            const yTop = yOf(Math.max(c.open, c.close));
            const yBot = yOf(Math.min(c.open, c.close));
            const bh = Math.max(1.2, yBot - yTop);
            const tLbl = intraday ? new Date(c.time_ms).toISOString().slice(11, 16) + 'Z' : (c.date || '');
            const tip = `${tLbl} · O ${c.open.toFixed(2)} H ${c.high.toFixed(2)} L ${c.low.toFixed(2)} C ${c.close.toFixed(2)}`;
            return `${isTgt ? `<rect x="${(cx - slotW / 2).toFixed(1)}" y="${padT}" width="${slotW.toFixed(1)}" height="${innerH}" fill="rgba(217,119,6,.16)" />` : ''}
                <line x1="${cx.toFixed(1)}" y1="${yOf(c.high).toFixed(1)}" x2="${cx.toFixed(1)}" y2="${yOf(c.low).toFixed(1)}" stroke="${col}" stroke-width="${intraday ? 0.9 : 1.5}"><title>${esc(tip)}</title></line>
                <rect x="${(cx - bodyW / 2).toFixed(1)}" y="${yTop.toFixed(1)}" width="${bodyW.toFixed(1)}" height="${bh.toFixed(1)}" fill="${col}" rx="1"><title>${esc(tip)}</title></rect>`;
        }).join('');
        const firstLbl = intraday ? new Date(list[0].time_ms).toISOString().slice(11, 16) : (list[0].date || '').slice(5);
        const lastLbl = intraday ? new Date(list[list.length - 1].time_ms).toISOString().slice(11, 16) : (list[list.length - 1].date || '').slice(5);
        return `<div class="cm-plot-box">
            <div class="cm-plot-hd"><span>${esc(title)}</span><span>${list.length} bar${list.length === 1 ? '' : 's'}</span></div>
            <svg viewBox="0 0 ${w} ${h}" class="cm-plot-svg" role="img" aria-label="${esc(title)}">
                <text x="${padL}" y="12" font-size="9" fill="#64748b">${hi.toFixed(2)}</text>
                <text x="${padL}" y="${h - 4}" font-size="9" fill="#64748b">${esc(firstLbl)}</text>
                <text x="${w - padR}" y="${h - 4}" font-size="9" fill="#64748b" text-anchor="end">${esc(lastLbl)}</text>
                <text x="${w - padR}" y="12" font-size="9" fill="#64748b" text-anchor="end">${lo.toFixed(2)}</text>
                ${shapes}
            </svg>
        </div>`;
    }

    function renderOverlaySvg(mt5Candles, extCandles, targetDate, w = 490, h = 155) {
        if (root.TVCacheVisualPlot?.renderOverlaySvg) return root.TVCacheVisualPlot.renderOverlaySvg(mt5Candles, extCandles, targetDate, w, h);
        const m = Array.isArray(mt5Candles) ? mt5Candles : [];
        const e = Array.isArray(extCandles) ? extCandles : [];
        if (!m.length && !e.length) return `<div class="cm-plot-empty"><b>Overlay</b><span>No candles returned to overlay.</span></div>`;
        const dates = Array.from(new Set([...m.map((c) => c.date), ...e.map((c) => c.date)].filter(Boolean))).sort();
        const mBase = m[0]?.close || 1, eBase = e[0]?.close || 1;
        const mPct = (c) => ((c.close - mBase) / mBase) * 100;
        const ePct = (c) => ((c.close - eBase) / eBase) * 100;
        const allVals = [...m.map(mPct), ...e.map(ePct), 0];
        const minV = Math.min(...allVals), maxV = Math.max(...allVals), span = Math.max(maxV - minV, 0.2);
        const padL = 12, padR = 12, padT = 20, padB = 20, iw = w - padL - padR, ih = h - padT - padB;
        const xOf = (d) => padL + (dates.length > 1 ? (dates.indexOf(d) / (dates.length - 1)) * iw : iw / 2);
        const yOf = (v) => padT + ih - ((v - minV) / span) * ih;
        const poly = (arr, fn, col) => {
            if (!arr.length) return '';
            const pts = arr.map((c) => `${xOf(c.date).toFixed(1)},${yOf(fn(c)).toFixed(1)}`).join(' ');
            const dots = arr.map((c) => `<circle cx="${xOf(c.date).toFixed(1)}" cy="${yOf(fn(c)).toFixed(1)}" r="3.2" fill="${col}"><title>${esc(`${c.date}: ${fn(c).toFixed(2)}% (${c.close.toFixed(2)})`)}</title></circle>`).join('');
            return `<polyline points="${pts}" fill="none" stroke="${col}" stroke-width="2" />${dots}`;
        };
        const tx = targetDate && dates.includes(targetDate) ? `<line x1="${xOf(targetDate).toFixed(1)}" y1="${padT}" x2="${xOf(targetDate).toFixed(1)}" y2="${h - padB}" stroke="#d97706" stroke-dasharray="3,3" stroke-width="1.5" />` : '';
        return `<div class="cm-plot-box">
            <div class="cm-plot-hd"><span>Normalized % Overlay (Close)</span><span><i style="color:#2563eb;">● MT5</i> · <i style="color:#d97706;">● Ext</i></span></div>
            <svg viewBox="0 0 ${w} ${h}" class="cm-plot-svg">${tx}${poly(e, ePct, '#d97706')}${poly(m, mPct, '#2563eb')}
                <text x="${padL}" y="${h - 4}" font-size="9" fill="#64748b">${esc((dates[0] || '').slice(5))}</text>
                <text x="${w - padR}" y="${h - 4}" font-size="9" fill="#64748b" text-anchor="end">${esc((dates[dates.length - 1] || '').slice(5))}</text>
            </svg>
        </div>`;
    }

    function stepDetailLine(n, d) {
        if (!d) return '';
        if (d.error) return d.error;
        if (n === 1) return `M1=${d.target_m1_bars ?? 0} · D1=${d.target_d1_bars ?? 0} · from()=${d.copy_rates_from_day_bars ?? 0}${d.spacing?.is_uniform_coarse ? ` · ${d.spacing.step_label} uniform (${d.spacing.span_hours}h)` : ''}${d.elapsed_ms ? ` · ${d.elapsed_ms}ms` : ''}`;
        if (n === 2) {
            const t = d.tf_counts || {};
            const tk = d.ticks_count >= 0 ? `ticks=${d.ticks_count}` : `ticks=skipped (no .tkc)`;
            return `M5=${t.M5 ?? 0} · M15=${t.M15 ?? 0} · H1=${t.H1 ?? 0} · D1=${t.D1 ?? 0} · ${tk}${d.elapsed_ms ? ` · ${d.elapsed_ms}ms` : ''}`;
        }
        if (n === 3) {
            if (!d.ok) return d.note || d.status || 'Not running';
            const dt = d.data || {};
            const tk = Number(dt.ticks) >= 0 ? `ticks=${dt.ticks}` : 'ticks=skipped (no .tkc)';
            const errS = Number(dt.m1_err) > 0 ? ` · err=${dt.m1_err}` : '';
            return `Native M1=${dt.m1_bars ?? 0}, M5=${dt.m5_bars ?? 0}, H1=${dt.h1_bars ?? 0}, ${tk}${errS}`;
        }
        if (n === 4) return d.note || `${d.year}.hcc = ${d.hcc_bytes || 0} B · staged M1=${d.staged_1m_day_bars || 0}`;
        if (n === 5) return d.supported ? `${d.provider} (${d.provider_symbol}): ${(d.candles || []).length} daily candle(s) fetched` : (d.reason || 'No external feed mapped');
        return '';
    }

    function renderProbeDrawerHtml(probe) {
        if (!probe) return '';
        const steps = probe.steps || {};
        const doneN = Object.keys(steps).length;
        const pct = Math.min(100, Math.round((doneN / 5) * 100));
        const running = Boolean(probe.running);
        const rows = STEP_DEFS.map((sd) => {
            const r = steps[String(sd.n)] || null;
            const isCur = running && Number(probe.currentStep) === sd.n;
            const icon = r ? (r.error ? '✗' : (sd.n === 3 && !r.ok ? 'ℹ' : (sd.n === 4 && r.hcc_ok === false ? '⚠' : '✓'))) : (isCur ? '⏳' : '○');
            const icCls = r ? (r.error ? 'err' : (sd.n === 3 && !r.ok ? 'info' : (sd.n === 4 && r.hcc_ok === false ? 'run' : 'ok'))) : (isCur ? 'run' : 'idle');
            return `<div class="cm-pr-step">
                <span class="cm-pr-ic ${icCls}">${icon}</span>
                <div style="min-width:0;flex:1;">
                    <div class="cm-pr-title"><b>${sd.n}. ${esc(sd.title)}</b></div>
                    <div class="cm-pr-sub">${esc(r ? stepDetailLine(sd.n, r) : sd.sub)}</div>
                </div>
            </div>`;
        }).join('');
        const v = probe.verdict || null;
        const vCls = v ? (v.severity === 'ok' ? 'ok' : (v.severity === 'error' ? 'err' : (v.severity === 'info' ? 'info' : 'warn'))) : '';
        const vHtml = v ? `<div class="cm-pr-verdict ${vCls}">
            <div><strong>${esc(v.label)}</strong><div style="font-size:11px;margin-top:2px;color:var(--fr-fg);opacity:.88;">${esc(v.detail)}</div></div>
            <div style="display:flex;gap:5px;flex-wrap:wrap;margin-top:6px;">
                <button type="button" class="cm-btn cm-btn-sm cm-btn-pri" data-cm-anom-status="accepted" data-cm-anom-date="${esc(probe.date)}" data-cm-anom-kind="${esc(probe.kind || 'ext_missing_day')}">Mark Valid</button>
                <button type="button" class="cm-btn cm-btn-sm cm-btn-danger" data-cm-anom-status="issue" data-cm-anom-date="${esc(probe.date)}" data-cm-anom-kind="${esc(probe.kind || 'ext_missing_day')}">Flag Real Issue</button>
                ${v.suggested_action === 'resync_year' ? `<button type="button" class="cm-btn cm-btn-sm" data-cm-part-verify="${esc(probe.date.slice(0, 4))}">Compare ${esc(probe.date.slice(0, 4))}</button>` : ''}
            </div>
        </div>` : '';
        const s1 = steps['1'] || {}, s4 = steps['4'] || {}, s5 = steps['5'] || {};
        const hb = s4.hcc_batch && typeof s4.hcc_batch === 'object' ? s4.hcc_batch : null;
        const rep = probe.repairStatus || null;
        const probeSrv = serverOf(probe.broker).toLowerCase();
        const repJobs = rep ? [rep.running_job, ...(rep.queued_jobs || []), ...(rep.recent_jobs || [])].filter(Boolean) : [];
        const myYear = Number(hb?.year || probe.date.slice(0, 4));
        const myRep = repJobs.find((j) =>
            String(j.server || '').toLowerCase() === probeSrv &&
            String(j.symbol || '').toUpperCase() === String(probe.symbol || '').toUpperCase() &&
            (j.years || []).includes(myYear)
        );
        const repBadge = rep ? (rep.installed ? 'Ready' : (rep.can_auto_provision ? 'Auto-setup on first run' : 'No MT5 source')) : '';
        const repHdr = rep ? `<div style="display:flex;justify-content:space-between;gap:6px;flex-wrap:wrap;font-size:10px;color:var(--fr-mut);margin-top:6px;padding-top:5px;border-top:1px dashed var(--fr-brd);">
            <span><strong>Isolated Repair Terminal</strong> · C:\\MT5_Repair · Algo OFF · DPAPI RAM</span>
            <span>${esc(repBadge)} · ${esc(fmtDisk(rep.media_bytes))}${rep.queued_count ? ` · ${rep.queued_count} queued` : ''}</span>
        </div>` : '';
        const repDates = Array.isArray(myRep?.result?.dates) ? myRep.result.dates : [];
        const emptyFresh = repDates.filter((d) => d.verdict === 'confirmed_empty_fresh').map((d) => d.date);
        const repDatePills = repDates.length ? `<div style="display:flex;gap:4px;flex-wrap:wrap;margin-top:4px;">
            ${repDates.slice(0, 14).map((d) => {
                const isRec = String(d.verdict || '').startsWith('recovered') || d.verdict === 'm1_present_d1_missing';
                const col = isRec ? '#d97706' : (d.verdict === 'confirmed_empty_fresh' ? '#059669' : '#2563eb');
                return `<span style="font-size:10px;padding:1px 5px;border-radius:4px;border:1px solid ${col}44;color:${col};background:${col}12;">${esc(d.date)} · ${esc(d.verdict)} (M1=${d.m1_bars ?? 0})</span>`;
            }).join('')}
        </div>` : '';
        const repHtml = myRep ? `<div style="font-size:10px;margin-top:5px;padding:5px 7px;border-radius:6px;background:var(--fr-sub);color:var(--fr-fg);">
            <div style="display:flex;justify-content:space-between;gap:6px;flex-wrap:wrap;align-items:center;">
                <span><strong>${esc(myRep.years?.join(', ') || myYear)}</strong>: ${esc(myRep.status)}${myRep.phase ? ` · ${esc(myRep.phase)}` : ''}${myRep.result ? ` · rec=${myRep.result.recovered_count ?? 0}, empty=${myRep.result.confirmed_empty_count ?? 0}` : ''}${myRep.cleanup ? ` · cleaned ${myRep.cleanup.removed_files ?? 0} file(s), ${myRep.cleanup.remaining_files ?? 0} left` : ''}${myRep.error ? ` · ${esc(myRep.error)}` : ''}</span>
                <span style="display:flex;gap:4px;align-items:center;">
                    ${emptyFresh.length ? `<button type="button" class="cm-btn cm-btn-sm cm-btn-pri" data-cm-accept-empty="${esc(emptyFresh.join(','))}" style="padding:1px 6px;font-size:10px;">Mark ${emptyFresh.length} Empty Valid</button>` : ''}
                    ${(myRep.status === 'queued' || myRep.status === 'running') ? `<button type="button" class="cm-btn cm-btn-sm cm-btn-danger" data-cm-repair-cancel="${esc(myRep.job_id)}" style="padding:1px 6px;font-size:10px;">Cancel</button>` : ''}
                </span>
            </div>
            ${repDatePills}
        </div>` : (probe.repairMsg ? `<div style="font-size:10px;margin-top:4px;color:var(--fr-mut);">${esc(probe.repairMsg)}</div>` : '');
        const allYrs = Array.isArray(hb?.years_summary) ? hb.years_summary.map((y) => y.year).filter(Boolean) : [];
        const allDts = Array.isArray(hb?.years_summary) ? hb.years_summary.flatMap((y) => y.dates || []).filter(Boolean) : [];
        const hbHtml = hb ? `<div class="cm-pr-verdict ${hb.covered_count > 1 ? 'info' : 'ok'}" style="margin-top:6px;">
            <div style="display:flex;justify-content:space-between;gap:6px;align-items:center;flex-wrap:wrap;">
                <strong>${esc(hb.hcc_file)} Batch Coverage (${hb.covered_count} open in ${esc(hb.year)})</strong>
                <span style="font-size:10px;color:var(--fr-mut);">${esc(hb.all_years_note || '')}</span>
            </div>
            <div style="font-size:11px;margin-top:2px;opacity:.9;">${esc(hb.batch_note || '')}</div>
            ${(hb.covered_dates || []).length ? `<div style="display:flex;gap:4px;flex-wrap:wrap;margin-top:5px;">
                ${hb.covered_dates.slice(0, 12).map((dt) => `<button type="button" class="cm-btn cm-btn-sm ${dt === probe.date ? 'cm-btn-pri' : ''}" style="padding:1px 6px;font-size:10px;" data-cm-probe-date="${esc(dt)}" data-cm-probe-kind="${esc((hb.covered_items || []).find((x) => x.date === dt)?.kind || 'ext_missing_day')}" data-cm-probe-bars="0">${esc(dt)}</button>`).join('')}
                ${hb.covered_dates.length > 12 ? `<span style="font-size:10px;color:var(--fr-mut);align-self:center;">+${hb.covered_dates.length - 12} more</span>` : ''}
            </div>` : ''}
            ${(hb.years_summary || []).length > 1 ? `<div style="font-size:10px;color:var(--fr-mut);margin-top:4px;">Other years: ${hb.years_summary.filter((y) => !y.is_current_target).map((y) => `${esc(y.year)}: ${y.count}`).join(' · ')}</div>` : ''}
            ${hb.covered_count > 0 ? `<div style="display:flex;gap:5px;flex-wrap:wrap;margin-top:6px;">
                <button type="button" class="cm-btn cm-btn-sm" data-cm-part-verify="${esc(hb.year)}">Compare ${esc(hb.year)} (1× for all ${hb.covered_count})</button>
                <button type="button" class="cm-btn cm-btn-sm cm-btn-pri" data-cm-repair-years="${esc(String(hb.year))}" data-cm-repair-dates="${esc((hb.covered_dates || []).join(','))}">Queue Repair (${esc(hb.hcc_file)})</button>
                ${allYrs.length > 1 ? `<button type="button" class="cm-btn cm-btn-sm" data-cm-repair-years="${esc(allYrs.join(','))}" data-cm-repair-dates="${esc(allDts.join(','))}">Queue All ${allYrs.length} Years</button>` : ''}
            </div>` : ''}
            ${repHdr}
            ${repHtml}
        </div>` : '';
        const mt5D1 = s1.mt5_d1_candles || [], mt5Intra = s1.mt5_intraday_candles || [], extD1 = s5.candles || [];
        const pMode = probe.plotMode || 'side';
        const showPlot = Boolean(mt5D1.length || mt5Intra.length || extD1.length);
        let plotBody = '';
        if (showPlot) {
            if (pMode === 'single') {
                plotBody = mt5Intra.length
                    ? renderSvgCandles(mt5Intra, { title: `MT5 Intraday (${probe.date})`, w: 490, h: 165, intraday: true, plotId: 'plt_s_intra', offsetSec: Number(s1.broker_offset_sec || 0) })
                    : renderSvgCandles(mt5D1, { targetDate: probe.date, title: `MT5 Daily (±3d)`, w: 490, h: 165, plotId: 'plt_s_d1', offsetSec: Number(s1.broker_offset_sec || 0) });
            } else if (pMode === 'overlay') {
                plotBody = renderOverlaySvg(mt5D1, extD1, probe.date);
            } else {
                plotBody = `<div class="cm-plot-grid">
                    ${renderSvgCandles(mt5D1, { targetDate: probe.date, title: 'MT5 Daily (±3d)', plotId: 'plt_mt5_d1', syncGroup: 'daily', offsetSec: Number(s1.broker_offset_sec || 0) })}
                    ${renderSvgCandles(extD1, { targetDate: probe.date, title: s5.supported ? `${s5.provider} (${s5.provider_symbol})` : 'External Feed', plotId: 'plt_ext_d1', syncGroup: 'daily' })}
                </div>
                ${mt5Intra.length ? renderSvgCandles(mt5Intra, { title: `MT5 Intraday (${probe.date}) · ${s1.spacing?.step_label || '1m'}`, w: 490, h: 145, intraday: true, plotId: 'plt_mt5_intra', offsetSec: Number(s1.broker_offset_sec || 0) }) : ''}`;
            }
        }
        const plotHtml = showPlot ? `<div class="cm-pr-plot">
            <div class="cm-ci-hd">
                <span class="cm-card-title">Visual Plot · ${esc(probe.date)}</span>
                <div class="cm-seg-sm">
                    <button type="button" class="${pMode === 'side' ? 'active' : ''}" data-cm-plot-mode="side">Side-by-Side</button>
                    <button type="button" class="${pMode === 'single' ? 'active' : ''}" data-cm-plot-mode="single">Single (MT5)</button>
                    <button type="button" class="${pMode === 'overlay' ? 'active' : ''}" data-cm-plot-mode="overlay">Overlay</button>
                </div>
            </div>
            ${plotBody}
        </div>` : '';
        return `<div class="cm-pr-wrap">
            <div class="cm-pr-prog">
                <div style="display:flex;justify-content:space-between;font-size:11px;font-weight:700;">
                    <span>${running ? `Step ${probe.currentStep}/5 running…` : (probe.aborted ? 'Stopped by user' : `Completed ${doneN}/5 steps`)}</span>
                    <span>${pct}%</span>
                </div>
                <div class="cm-busy-bar"><span style="width:${pct}%;"></span></div>
                ${running ? `<div style="display:flex;justify-content:flex-end;"><button id="tv-cm-probe-stop" type="button" class="cm-btn cm-btn-sm cm-btn-danger">Stop Probe</button></div>` : `<div style="display:flex;justify-content:flex-end;"><button id="tv-cm-probe-rerun" type="button" class="cm-btn cm-btn-sm">↻ Re-run Probe</button></div>`}
            </div>
            <div class="cm-pr-steps">${rows}</div>
            ${hbHtml}
            ${vHtml}
            ${plotHtml}
        </div>`;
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
        for (let step = 1; step <= 5; step++) {
            if (signal?.aborted) { probe.aborted = true; break; }
            probe.currentStep = step;
            onUpdate?.();
            const payload = step === 5 ? { prior_steps: { '1': probe.steps['1'], '2': probe.steps['2'], '3': probe.steps['3'], '4': probe.steps['4'] }, local_m1_bars: probe.localBars } : {};
            const res = await postStep(step, payload);
            probe.steps[String(step)] = res;
            if (step === 4 && !res?.error) {
                fetch(`${target.base}/api/hf/v3/repair/status`, { headers: target.headers })
                    .then((r) => r.ok ? r.json() : null)
                    .then((j) => { if (j && state.probe === probe) { probe.repairStatus = j; onUpdate?.(); } })
                    .catch(() => {});
            }
            if (step === 5 && res?.verdict) probe.verdict = res.verdict;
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
                        if (j.running_job || (j.queued_count || 0) > 0) {
                            state._repairPollTimer = setTimeout(tick, 3000);
                        }
                    }
                } catch (_) { /* silent stop on transient disconnect */ }
            };
            state._repairPollTimer = setTimeout(tick, 1200);
        };
        modal.querySelectorAll('[data-cm-repair-years]').forEach((b) => {
            b.onclick = async () => {
                const target = root.TVCacheHfControls?.resolveBridgeTarget?.(selected.broker);
                if (!target || !state.probe) return;
                const years = (b.getAttribute('data-cm-repair-years') || '').split(',').map((x) => Number(x)).filter((n) => n >= 1970);
                const dates = (b.getAttribute('data-cm-repair-dates') || '').split(',').filter(Boolean);
                const srv = serverOf(selected.broker);
                state.probe.repairMsg = `Queueing ${years.length > 1 ? `${years.length} years` : `${years[0]}.hcc`} on isolated Repair Terminal…`;
                redraw();
                try {
                    const resp = await fetch(`${target.base}/api/hf/v3/repair/enqueue`, {
                        method: 'POST', headers: target.headers,
                        body: JSON.stringify({ symbol: selected.symbol, server: srv, account_id: target.accountId || '', years, dates }),
                    });
                    const j = await resp.json().catch(() => ({}));
                    if (resp.ok && j.status) {
                        state.probe.repairStatus = j.status;
                        state.probe.repairMsg = '';
                        redraw();
                        pollRepair(target);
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

    const api = { STEP_DEFS, renderSvgCandles, renderOverlaySvg, renderProbeDrawerHtml, runProbeSequence, bindControls };
    if (root) root.TVCacheGapPlot = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
