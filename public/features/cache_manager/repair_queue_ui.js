/* Live Isolated MT5 Repair & Cold Rebuild Queue UI (`window.TVCacheRepairQueueUI`).
 * Shows C:\MT5_Repair status (Ready / Auto-setup / Algo OFF / 0 B), running job with
 * live phase + year-by-year progress, FIFO queued tickers (#1, #2...), Cancel buttons,
 * and recent completed/review-needed results. Zero localStorage writes. */
(function (root) {
    'use strict';

    const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const serverOf = (b) => String(b || '').replace(/^MT5@/i, '').trim();
    const fmtDisk = (b) => {
        const n = Number(b || 0);
        return n <= 0 ? '0 B' : (n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);
    };
    const fmtDur = (sec) => {
        const s = Math.max(0, Math.floor(Number(sec) || 0));
        if (s < 60) return `${s}s`;
        const m = Math.floor(s / 60), r = s % 60;
        if (m < 60) return `${m}m ${String(r).padStart(2, '0')}s`;
        return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
    };
    const typeLbl = (j) => (j?.job_type === 'fresh_rebuild' ? 'Fresh Rebuild' : (j?.job_type === 'backfill_5s' ? '5s Backfill' : 'Gap Repair'));
    const phaseLbl = (p) => ({
        queued: 'Queued',
        preparing: 'Preparing',
        auto_provisioning: 'Auto-setup',
        checking_prereq: 'Checking Prereqs',
        connecting: 'Connecting',
        warming_tester_m2: 'Tester M2 Warmup',
        warming_tester_m4: 'Tester M4 Tick Warmup',
        downloading_1d: 'Downloading 1D',
        verifying_ext_1d: 'Checking Ext 1D',
        downloading_1m: 'Downloading 1m',
        downloading_5s: 'Downloading 5s',
        rebuilding_cold: 'Cold Rebuild',
        fetching_fresh_hcc: 'Fetching .hcc',
        publishing_hf: 'Publishing HF',
        needs_review: 'Needs Gap Review',
        cleaning: 'Wiping to 0 B',
        cleaned: 'Cleaned',
    }[String(p || '')] || String(p || ''));

    let _status = null;
    let _brokerKey = '';
    let _pollTimer = null;
    let _pollTarget = null;
    let _lastDoneSeen = '';
    let _onJobDoneCb = null;

    function stopPolling() {
        if (_pollTimer) { clearTimeout(_pollTimer); _pollTimer = null; }
        _pollTarget = null;
    }

    async function fetchStatus(target) {
        if (!target?.base) return null;
        try {
            const resp = await fetch(`${target.base}/api/hf/v3/repair/status`, { headers: target.headers });
            if (!resp.ok) return null;
            const j = await resp.json().catch(() => null);
            if (j && j.success !== false) {
                const prevRun = _status?.running_job;
                _status = j;
                _brokerKey = serverOf(target.brokerNs || target.server || '').toLowerCase();
                if (prevRun && !j.running_job && prevRun.job_id !== _lastDoneSeen) {
                    const fin = (j.recent_jobs || []).find((x) => x.job_id === prevRun.job_id);
                    if (fin) {
                        _lastDoneSeen = fin.job_id;
                        try { _onJobDoneCb?.(fin); } catch (_) {}
                    }
                }
                return j;
            }
        } catch (_) {}
        return null;
    }

    function startPolling(target, onUpdate, onJobDone) {
        if (!target?.base) return;
        _pollTarget = target;
        if (onJobDone) _onJobDoneCb = onJobDone;
        if (_pollTimer) { clearTimeout(_pollTimer); _pollTimer = null; }
        const tick = async () => {
            if (_pollTarget !== target) return;
            const j = await fetchStatus(target);
            onUpdate?.(j);
            const active = Boolean(j?.running_job || (j?.queued_count || 0) > 0);
            if (active && _pollTarget === target) {
                _pollTimer = setTimeout(tick, 2500);
            } else {
                _pollTimer = null;
            }
        };
        _pollTimer = setTimeout(tick, 800);
    }

    async function withTabLock(lockName, fn) {
        if (root.navigator?.locks?.request) return root.navigator.locks.request(lockName, fn);
        return fn();
    }

    async function enqueue(target, { symbol, server, years = [], dates = [], jobType = 'repair_audit', acceptOpenGaps = false } = {}) {
        if (!target?.base || !symbol) return { ok: false, error: 'MT5 worker not connected' };
        const srv = serverOf(server || target.brokerNs || '');
        const lockKey = `repair_enq::${srv.toLowerCase()}::${String(symbol).toUpperCase()}::${jobType}`;
        return withTabLock(lockKey, async () => {
            try {
                const resp = await fetch(`${target.base}/api/hf/v3/repair/enqueue`, {
                    method: 'POST',
                    headers: target.headers,
                    body: JSON.stringify({
                        symbol,
                        server: srv,
                        account_id: target.accountId || '',
                        years: Array.isArray(years) ? years : [],
                        dates: Array.isArray(dates) ? dates : [],
                        job_type: jobType,
                        accept_open_gaps: Boolean(acceptOpenGaps),
                    }),
                });
                const j = await resp.json().catch(() => ({}));
                if (resp.ok && j.status) {
                    _status = j.status;
                    return { ok: true, job: j.job, coalesced: Boolean(j.coalesced), status: j.status };
                }
                return { ok: false, error: j?.detail || `HTTP ${resp.status}` };
            } catch (err) {
                return { ok: false, error: String(err?.message || err) };
            }
        });
    }

    async function cancel(target, jobId) {
        if (!target?.base || !jobId) return { ok: false };
        try {
            const resp = await fetch(`${target.base}/api/hf/v3/repair/cancel`, {
                method: 'POST',
                headers: target.headers,
                body: JSON.stringify({ job_id: jobId }),
            });
            return { ok: resp.ok, data: await resp.json().catch(() => ({})) };
        } catch (_) {
            return { ok: false };
        }
    }

    function renderQueueHtml(statusOverride = null, { compact = false, showEmpty = false } = {}) {
        const st = statusOverride || _status;
        if (!st) return '';
        const run = st.running_job || null;
        const queued = Array.isArray(st.queued_jobs) ? st.queued_jobs : [];
        const recent = Array.isArray(st.recent_jobs) ? st.recent_jobs : [];
        if (!showEmpty && !run && !queued.length && (!compact || !recent.length)) {
            if (!recent.some((j) => j.job_type === 'fresh_rebuild')) return '';
        }
        const badge = st.installed ? 'Ready' : (st.can_auto_provision ? 'Auto-setup' : 'Unavailable');
        const prog = run?.progress || null;
        const pct = prog && Number(prog.total || 0) > 0 ? Math.min(100, Math.round((Number(prog.done || 0) / Number(prog.total)) * 100)) : 0;
        const runSec = run?.started_at ? (Math.floor(Date.now() / 1000) - Number(run.started_at)) : 0;
        const runHtml = run ? `<div class="cm-rq-run">
            <div style="display:flex;justify-content:space-between;gap:8px;align-items:center;flex-wrap:wrap;min-width:0;">
                <span style="font-size:11px;font-weight:700;min-width:0;overflow:hidden;text-overflow:ellipsis;">
                    <span class="cm-pill info" style="height:17px;font-size:9.5px;padding:0 5px;">${esc(typeLbl(run))}</span>
                    ${esc(run.symbol)} · <span style="color:var(--fr-mut);font-weight:600;">${esc(run.server)}</span>
                    ${run.years?.length ? `<span style="color:var(--fr-mut);font-weight:600;">· ${esc(run.years.length > 3 ? `${run.years[0]}–${run.years[run.years.length - 1]}` : run.years.join(','))}</span>` : (run.earliest_ym ? `<span style="color:var(--fr-mut);font-weight:600;">· ${esc(run.earliest_ym)}${run.end_ym ? `–${esc(run.end_ym)}` : ''}</span>` : '')}
                </span>
                <span style="display:flex;gap:6px;align-items:center;flex-shrink:0;">
                    <span class="cm-pill mut" style="height:18px;font-size:9.5px;padding:0 6px;font-variant-numeric:tabular-nums;" title="Elapsed runtime on C:\\MT5_Repair">⏱ ${esc(fmtDur(runSec))}</span>
                    <span style="font-size:10.5px;color:var(--fr-acc);font-weight:700;white-space:nowrap;">${esc(phaseLbl(run.phase))}${prog?.total ? ` (${prog.done}/${prog.total})` : ''}</span>
                    <button type="button" class="cm-btn cm-btn-sm cm-btn-danger" data-cm-rq-cancel="${esc(run.job_id)}" style="height:20px;font-size:10px;padding:0 6px;">Cancel</button>
                </span>
            </div>
            ${prog?.detail ? `<div style="font-size:10px;color:var(--fr-mut);margin-top:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(prog.detail)}${Number(st.media_bytes || 0) > 0 ? ` · ${esc(fmtDisk(st.media_bytes))} on disk` : ''}</div>` : ''}
            <div class="cm-busy-bar" style="margin-top:4px;"><span style="width:${pct > 0 ? pct : 18}%;"></span></div>
        </div>` : '';
        const qHtml = queued.length ? `<div class="cm-rq-list">${queued.map((j, i) => `<div class="cm-rq-row">
            <span class="cm-pill mut" style="height:16px;font-size:9.5px;padding:0 5px;">#${j.queue_pos || (i + 1)}</span>
            <span style="font-weight:700;color:var(--fr-fg);">${esc(j.symbol)}</span>
            <span class="cm-hf-stat">${esc(typeLbl(j))} · ${esc(j.server)}${j.years?.length ? ` · ${esc(j.years.length > 3 ? `${j.years[0]}–${j.years[j.years.length - 1]}` : j.years.join(','))}` : ' · All yrs'}</span>
            <button type="button" class="cm-btn cm-btn-sm cm-btn-danger" data-cm-rq-cancel="${esc(j.job_id)}" style="margin-left:auto;height:20px;font-size:10px;padding:0 6px;">Remove</button>
        </div>`).join('')}</div>` : '';
        const recentRebuilds = recent.slice(0, compact ? 2 : 4);
        const rHtml = recentRebuilds.length ? `<div class="cm-rq-rec">${recentRebuilds.map((j) => {
            const res = j.result || {};
            const okCls = j.status === 'done' && res.verdict !== 'needs_review' ? 'ok' : (res.verdict === 'needs_review' ? 'warn' : (j.status === 'cancelled' ? 'mut' : 'err'));
            const extra = j.job_type === 'fresh_rebuild' && j.result
                ? (res.verdict === 'needs_review'
                    ? `${res.open_hard_count || 0} missing day(s) need review`
                    : `${res.total_1m_bars ? Number(res.total_1m_bars).toLocaleString() + ' bars' : ''}${res.published?.commit_sha ? ` · HF ${String(res.published.commit_sha).slice(0, 7)}` : ''}`)
                : (res.recovered_count != null ? `rec=${res.recovered_count}, empty=${res.confirmed_empty_count ?? 0}` : (j.error || j.status));
            const durTxt = (j.started_at && j.finished_at && j.finished_at >= j.started_at) ? ` · ${fmtDur(j.finished_at - j.started_at)}` : '';
            const cln = j.cleanup ? ` · wiped ${fmtDisk(j.cleanup.reclaimed_bytes)} (${j.cleanup.remaining_files ?? 0} left)` : '';
            return `<div class="cm-rq-row" style="font-size:10px;">
                <span class="cm-pill ${okCls}" style="height:16px;font-size:9px;padding:0 5px;flex-shrink:0;">${esc(res.verdict === 'needs_review' ? 'review' : j.status)}</span>
                <span style="font-weight:700;flex-shrink:0;">${esc(j.symbol)}</span>
                <span class="cm-hf-stat" style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(typeLbl(j))} · ${esc(extra)}${esc(durTxt)}${esc(cln)}</span>
                ${(j.job_type === 'fresh_rebuild' && res.verdict === 'needs_review') ? `<button type="button" class="cm-btn cm-btn-sm cm-btn-pri" data-cm-rq-accept-push="${esc(j.symbol)}" data-cm-rq-srv="${esc(j.server)}" data-cm-rq-yrs="${esc((j.years || []).join(','))}" style="height:20px;font-size:9.5px;padding:0 6px;flex-shrink:0;">Accept &amp; Push</button>` : ''}
            </div>`;
        }).join('')}</div>` : '';
        return `<div class="cm-rq-card">
            <div class="cm-rq-hd">
                <span><strong>MT5 Repair Queue</strong> · C:\\MT5_Repair (Algo OFF · ${esc(badge)} · ${esc(fmtDisk(st.media_bytes))})</span>
                <span class="cm-hf-stat">${run ? '1 running' : 'Idle'}${queued.length ? ` · ${queued.length} queued` : ''}</span>
            </div>
            ${runHtml}${qHtml}${rHtml}
        </div>`;
    }

    function bindQueueControls(modal, { target, onUpdate, onJobDone }) {
        if (!modal || !target) return;
        modal.querySelectorAll('[data-cm-rq-cancel]').forEach((b) => {
            b.onclick = async () => {
                await cancel(target, b.getAttribute('data-cm-rq-cancel') || '');
                await fetchStatus(target);
                onUpdate?.();
                startPolling(target, onUpdate, onJobDone);
            };
        });
        modal.querySelectorAll('[data-cm-rq-accept-push]').forEach((b) => {
            b.onclick = async () => {
                const sym = b.getAttribute('data-cm-rq-accept-push') || '';
                const srv = b.getAttribute('data-cm-rq-srv') || '';
                const yrs = (b.getAttribute('data-cm-rq-yrs') || '').split(',').map(Number).filter((n) => n >= 1970);
                await enqueue(target, { symbol: sym, server: srv, years: yrs, jobType: 'fresh_rebuild', acceptOpenGaps: true });
                onUpdate?.();
                startPolling(target, onUpdate, onJobDone);
            };
        });
    }

    const api = {
        getStatus: () => _status,
        getBrokerKey: () => _brokerKey,
        fetchStatus, startPolling, stopPolling, enqueue, cancel,
        renderQueueHtml, bindQueueControls,
    };
    if (root) root.TVCacheRepairQueueUI = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
