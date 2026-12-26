/* Live Isolated MT5 Repair & Cold Rebuild Queue UI (`window.TVCacheRepairQueueUI`).
 * Keeps the front clean: shows ONLY active, queued, and action-needed (`review`) jobs.
 * Completed/error/cancelled history lives in a collapsible History toggle with per-row
 * Dismiss (`×`) and Clear History (persisted on VPS via /api/hf/v3/repair/clear_history).
 * Zero localStorage writes. */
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
    const fmtSpeed = (bps) => {
        const n = Number(bps || 0);
        if (n <= 0) return '';
        return n >= 1048576 ? `${(n / 1048576).toFixed(n >= 10485760 ? 0 : 1)} MB/s` : (n >= 1024 ? `${Math.round(n / 1024)} KB/s` : '');
    };
    const typeLbl = (j) => (j?.job_type === 'fresh_rebuild' ? 'Fresh Rebuild' : (j?.job_type === 'backfill_5s' ? '5s Backfill' : 'Gap Repair'));
    const normMethod = (m) => {
        const s = String(m || '').trim().toLowerCase();
        if (s === 'strategy_tester' || s === 'tester' || s === 'm2') return 'strategy_tester';
        if (s === 'ea' || s === 'expert') return 'ea';
        return 'copy_rates_from_pos';
    };
    const methodShort = (m) => ({ copy_rates_from_pos: 'pos', strategy_tester: 'Tester M2', ea: 'EA' }[normMethod(m)] || 'pos');
    const methodHint = (m) => ({
        copy_rates_from_pos: 'Fastest · Python D1+M1 read · 0 .hc bloat · no cross-pull',
        strategy_tester: 'Model=2 + ExpertMACD (good for stubborn years · cross pairs may also pull EURUSD)',
        ea: 'Read-only TVRepairPull.ex5 in Session 2 (Algo OFF · slower on 30+ yr FX)',
    }[normMethod(m)] || '');
    const phaseLbl = (p) => ({
        queued: 'Queued', preparing: 'Preparing', auto_provisioning: 'Auto-setup',
        stopping_repair_mt5: 'Stopping C:\\MT5_Repair', clearing_target_hcc: 'Deleting Target .hcc & .hc',
        wiping_repair_disk: 'Wiping C:\\MT5_Repair to 0 B', writing_safe_ini: 'Locking Algo OFF & servers.dat',
        restarting_mt5: 'Starting C:\\MT5_Repair', checking_prereq: 'Checking Prereqs',
        connecting: 'Starting C:\\MT5_Repair',
        warming_tester_m2: 'Strategy Tester M2 Warmup', warming_tester_m4: 'Tester M4 Tick Warmup', warming_ea: 'TVRepairPull EA (Session 2)',
        downloading_1d: 'Downloading 1D', verifying_ext_1d: 'Checking Ext 1D',
        downloading_1m: 'Downloading 1m', downloading_5s: 'Downloading 5s',
        rebuilding_cold: 'Cold Rebuild', fetching_fresh_hcc: 'Fetching .hcc',
        publishing_hf: 'Publishing HF', needs_review: 'Needs Gap Review',
        holding_for_review: 'Saving .hcc & Parquet for Review', awaiting_review: 'Awaiting Review',
        cleaning: 'Wiping to 0 B', cleaned: 'Cleaned',
    }[String(p || '')] || String(p || ''));

    let _status = null;
    let _brokerKey = '';
    let _pollTimer = null;
    let _pollTarget = null;
    let _lastDoneSeen = '';
    let _onJobDoneCb = null;
    let _histOpen = false;
    let _dismissed = new Set();
    let _bwTrack = new Map();
    let _dlMethod = 'copy_rates_from_pos';
    let _lastStructSig = '';

    const _structSig = (st) => {
        if (!st) return '';
        const r = st.running_job;
        const q = (st.queued_jobs || []).map((x) => `${x.job_id}:${x.phase}`).join(',');
        const rv = (st.recent_jobs || []).filter((x) => x?.status === 'done' && x?.result?.verdict === 'needs_review')
            .map((x) => `${x.job_id}:${x.result?.open_hard_count || 0}:${x.result?.parked_ready ? 1 : 0}`).join(',');
        return `${st.installed ? 1 : 0}|${r?.job_id || ''}:${r?.status || ''}|${q}|${rv}|${(st.recent_jobs || []).length}`;
    };

    function _computeRunView(st) {
        const run = st?.running_job || null;
        const prog = run?.progress || null;
        const runSec = run?.started_at ? Math.max(0, Math.floor(Date.now() / 1000) - Number(run.started_at)) : 0;
        const diskBytes = Number(prog?.disk_bytes ?? st?.media_bytes ?? 0);
        const speedTxt = run ? fmtSpeed(_calcSpeedBps(run, diskBytes)) : '';
        const etaSec = Number(prog?.eta_sec || 0);
        const estTotSec = Number(prog?.est_total_sec || 0);
        const etaTxt = etaSec > 0 ? `~${fmtDur(etaSec)} left` : '';
        const pct = prog && Number(prog.total || 0) > 1
            ? Math.min(100, Math.round((Number(prog.done || 0) / Number(prog.total)) * 100))
            : (estTotSec > 0 && runSec > 0 ? Math.min(95, Math.round((runSec / estTotSec) * 100)) : 0);
        const detailTxt = run ? [
            prog?.detail || phaseLbl(run.phase),
            prog?.active_file ? `${prog.active_file}${prog.active_file_bytes > 0 ? ` (${fmtDisk(prog.active_file_bytes)})` : ''}` : '',
            prog?.hcc_files > 0 ? `${prog.hcc_files} .hcc` : '',
            diskBytes > 0 ? `${fmtDisk(diskBytes)} on disk` : '',
            prog?.phase_note || speedTxt,
            etaTxt ? `ETA ${etaTxt}` : '',
        ].filter(Boolean).join(' · ') : '';
        const phaseTxt = run ? `${phaseLbl(run.phase)}${prog?.total ? ` (${prog.done}/${prog.total})` : ''}` : '';
        return { run, prog, runSec, diskBytes, speedTxt, etaTxt, pct, detailTxt, phaseTxt };
    }

    function _patchLiveDomInPlace(st) {
        if (typeof document === 'undefined' || !st) return false;
        const card = document.getElementById('tv-cm-rq-root');
        if (!card) return false;
        const v = _computeRunView(st);
        const setTxt = (sel, txt) => { const el = card.querySelector(sel); if (el && el.textContent !== txt) el.textContent = txt; };
        const badge = st.installed ? 'Ready' : (st.can_auto_provision ? 'Auto-setup' : 'Unavailable');
        const hasRev = (st.recent_jobs || []).some((x) => x?.status === 'done' && x?.result?.verdict === 'needs_review');
        setTxt('[data-cm-rq-slot="hd-disk"]', ` · C:\\MT5_Repair (Algo OFF · ${badge} · ${fmtDisk(st.media_bytes)}${Number(st.media_bytes || 0) > 0 && !v.run && hasRev ? ' held' : ''})`);
        if (v.run) {
            setTxt('[data-cm-rq-slot="run-elapsed"]', `⏱ ${fmtDur(v.runSec)}`);
            const spEl = card.querySelector('[data-cm-rq-slot="run-speed"]');
            if (spEl) { spEl.textContent = v.speedTxt ? `↓ ${v.speedTxt}` : ''; spEl.style.display = v.speedTxt ? '' : 'none'; }
            const etEl = card.querySelector('[data-cm-rq-slot="run-eta"]');
            if (etEl) { etEl.textContent = v.etaTxt || ''; etEl.style.display = v.etaTxt ? '' : 'none'; }
            setTxt('[data-cm-rq-slot="run-phase"]', v.phaseTxt);
            setTxt('[data-cm-rq-slot="run-detail"]', v.detailTxt);
            const barEl = card.querySelector('[data-cm-rq-bar="1"]');
            if (barEl) barEl.style.width = `${v.pct > 0 ? v.pct : 18}%`;
        }
        const gapRoot = document.getElementById('tv-cm-gap-live-root');
        if (gapRoot && v.run && gapRoot.getAttribute('data-cm-gap-job-id') === v.run.job_id) {
            const gd = gapRoot.querySelector('[data-cm-gap-slot="detail"]');
            const gTxt = [v.prog?.detail || v.run.phase || 'Starting on C:\\MT5_Repair…', v.prog?.active_file || '', v.speedTxt, v.runSec ? `${v.runSec}s` : ''].filter(Boolean).join(' · ');
            if (gd && gd.textContent !== gTxt) gd.textContent = gTxt;
            const gb = gapRoot.querySelector('[data-cm-gap-bar="1"]');
            if (gb) gb.style.width = `${v.pct > 0 ? v.pct : 20}%`;
        }
        const rbList = document.getElementById('tv-cm-rb-live-list');
        if (rbList && v.run && rbList.getAttribute('data-cm-rb-job-id') === v.run.job_id && Array.isArray(v.prog?.steps) && v.prog.steps.length && root.TVCacheRebuildStepsUI?.renderStepsHtml) {
            const nextHtml = root.TVCacheRebuildStepsUI.renderStepsHtml({
                job: { steps: v.prog.steps, yearStates: v.prog.year_states || [], dlMethod: v.prog.method || v.run.download_method, elapsedSec: v.prog.elapsed_sec || v.runSec, status: 'queued_repair' },
                esc,
            });
            if (rbList.innerHTML !== nextHtml) rbList.innerHTML = nextHtml;
        }
        return true;
    }

    function _notifySmart(st) {
        if (!st) return;
        if (typeof document !== 'undefined' && document.hidden) return;
        const sig = _structSig(st);
        if (_lastStructSig && sig === _lastStructSig && _patchLiveDomInPlace(st)) return;
        _lastStructSig = sig;
        _onUpdateCb?.(st);
    }
    let _boundWs = null;
    let _onUpdateCb = null;

    function _getActiveWsEndpoint() {
        const api = root.MT5API;
        if (!api) return { ep: null, ws: null };
        const ep = api.getActiveEndpoint?.() || null;
        const ws = (api.wsSockets && ep && api.wsSockets.get(ep.id)) || api.ws || null;
        return { ep, ws: (ws && ws.readyState === 1) ? ws : null };
    }

    function _applyIncomingStatus(j, target) {
        if (!j || j.success === false) return null;
        const prevRun = _status?.running_job;
        _status = j;
        if (target) _brokerKey = serverOf(target.brokerNs || target.server || '').toLowerCase();
        if (j.running_job && _lastBanner && _lastBanner.startsWith('Released ')) _lastBanner = '';
        if (prevRun && !j.running_job && prevRun.job_id !== _lastDoneSeen) {
            const fin = (j.recent_jobs || []).find((x) => x.job_id === prevRun.job_id);
            if (fin) {
                _lastDoneSeen = fin.job_id;
                if (_lastBanner.startsWith('Released ')) _lastBanner = '';
                try { _onJobDoneCb?.(fin); } catch (_) {}
            }
        }
        return j;
    }

    function _onWsPush(ev) {
        try {
            const msg = typeof ev?.data === 'string' ? JSON.parse(ev.data) : null;
            if (!msg || msg.type !== 'repair_status') return;
            _applyIncomingStatus(msg, _pollTarget);
            _notifySmart(msg);
        } catch (_) {}
    }

    function _syncWsBinding() {
        const { ws } = _getActiveWsEndpoint();
        if (ws === _boundWs) return Boolean(ws);
        try { _boundWs?.removeEventListener?.('message', _onWsPush); } catch (_) {}
        _boundWs = ws;
        try { _boundWs?.addEventListener?.('message', _onWsPush); } catch (_) {}
        return Boolean(_boundWs);
    }

    function renderMethodSelectHtml(idAttr = 'tv-cm-rq-method') {
        return `<select id="${esc(idAttr)}" data-cm-rq-method="1" class="cm-inp" style="height:22px;font-size:10px;padding:0 5px;max-width:190px;" title="Default download method for the NEXT job queued on C:\\MT5_Repair (does not change active/past jobs)">
            <option value="copy_rates_from_pos"${_dlMethod === 'copy_rates_from_pos' ? ' selected' : ''}>pos · Fastest (Default)</option>
            <option value="strategy_tester"${_dlMethod === 'strategy_tester' ? ' selected' : ''}>Strategy Tester (Model=2)</option>
            <option value="ea"${_dlMethod === 'ea' ? ' selected' : ''}>Expert Advisor (EA)</option>
        </select>`;
    }

    function _calcSpeedBps(run, stBytes) {
        const srv = Number(run?.progress?.speed_bps || 0);
        if (srv > 0) return srv;
        if (!run?.job_id) return 0;
        const now = Date.now(), b = Math.max(0, Number(run?.progress?.disk_bytes ?? stBytes ?? 0));
        const arr = _bwTrack.get(run.job_id) || [];
        if (arr.length && b < arr[arr.length - 1][1]) arr.length = 0;
        arr.push([now, b]);
        while (arr.length > 6 || (arr.length > 1 && now - arr[0][0] > 10000)) arr.shift();
        _bwTrack.set(run.job_id, arr);
        if (_bwTrack.size > 4) _bwTrack.clear();
        if (arr.length < 2) return 0;
        const dt = (now - arr[0][0]) / 1000;
        return dt >= 0.8 && b > arr[0][1] ? Math.round((b - arr[0][1]) / dt) : 0;
    }

    function stopPolling() {
        if (_pollTimer) { clearTimeout(_pollTimer); _pollTimer = null; }
        try { _boundWs?.removeEventListener?.('message', _onWsPush); } catch (_) {}
        _boundWs = null;
        _pollTarget = null;
    }

    async function fetchStatus(target) {
        // 1. Prefer live WebSocket RPC (instant, zero HTTP tunnel overhead)
        const { ep, ws } = _getActiveWsEndpoint();
        if (ws && ep?.id && typeof root.MT5API?.wsRequest === 'function') {
            _syncWsBinding();
            try {
                const wsRes = await root.MT5API.wsRequest(ep.id, { action: 'get_repair_status' }, 3500);
                if (wsRes && wsRes.success !== false) return _applyIncomingStatus(wsRes, target);
            } catch (_) {}
        }
        // 2. HTTP fallback when WebSocket is unavailable
        if (!target?.base) return null;
        try {
            const resp = await fetch(`${target.base}/api/hf/v3/repair/status`, { headers: target.headers });
            if (!resp.ok) return null;
            const j = await resp.json().catch(() => null);
            return _applyIncomingStatus(j, target);
        } catch (_) {}
        return null;
    }

    function startPolling(target, onUpdate, onJobDone) {
        if (!target?.base) return;
        _pollTarget = target;
        if (onUpdate) _onUpdateCb = onUpdate;
        if (onJobDone) _onJobDoneCb = onJobDone;
        const wsLive = _syncWsBinding();
        if (_pollTimer) { clearTimeout(_pollTimer); _pollTimer = null; }
        const tick = async () => {
            if (_pollTarget !== target) return;
            const liveNow = _syncWsBinding();
            const j = await fetchStatus(target);
            _notifySmart(j);
            const active = Boolean(j?.running_job || (j?.queued_count || 0) > 0);
            if (active && _pollTarget === target) _pollTimer = setTimeout(tick, liveNow ? 10000 : 1500);
            else _pollTimer = null;
        };
        _pollTimer = setTimeout(tick, wsLive ? 1200 : 800);
    }

    async function withTabLock(lockName, fn) {
        if (root.navigator?.locks?.request) return root.navigator.locks.request(lockName, fn);
        return fn();
    }

    async function enqueue(target, { symbol, server, years = [], dates = [], jobType = 'repair_audit', acceptOpenGaps = false, downloadMethod = '', inceptionYear = 0 } = {}) {
        if (!target?.base || !symbol) return { ok: false, error: 'MT5 worker not connected' };
        const srv = serverOf(server || target.brokerNs || '');
        const effMethod = normMethod(downloadMethod || _dlMethod);
        const lockKey = `repair_enq::${srv.toLowerCase()}::${String(symbol).toUpperCase()}::${jobType}`;
        return withTabLock(lockKey, async () => {
            try {
                const resp = await fetch(`${target.base}/api/hf/v3/repair/enqueue`, {
                    method: 'POST',
                    headers: target.headers,
                    body: JSON.stringify({
                        symbol, server: srv, account_id: target.accountId || '',
                        years: Array.isArray(years) ? years : [],
                        dates: Array.isArray(dates) ? dates : [],
                        job_type: jobType, accept_open_gaps: Boolean(acceptOpenGaps),
                        download_method: effMethod, inception_year: Math.max(0, Number(inceptionYear) || 0),
                    }),
                });
                const j = await resp.json().catch(() => ({}));
                if (resp.ok && j.status) { _status = j.status; return { ok: true, job: j.job, coalesced: Boolean(j.coalesced), status: j.status }; }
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
                method: 'POST', headers: target.headers, body: JSON.stringify({ job_id: jobId }),
            });
            return { ok: resp.ok, data: await resp.json().catch(() => ({})) };
        } catch (_) { return { ok: false }; }
    }

    async function clearHistory(target, jobId = '') {
        if (!target?.base) return { ok: false };
        try {
            const resp = await fetch(`${target.base}/api/hf/v3/repair/clear_history`, {
                method: 'POST', headers: target.headers, body: JSON.stringify(jobId ? { job_id: jobId } : {}),
            });
            const j = await resp.json().catch(() => ({}));
            if (resp.ok && j.status) {
                if (jobId && Number(j.skipped_reviews || 0) === 0) _dismissed.add(jobId);
                _status = j.status;
                if (!jobId) _histOpen = false;
                return { ok: true, removed: j.removed || 0, skippedReviews: Number(j.skipped_reviews || 0), data: j };
            }
        } catch (_) {}
        return { ok: false };
    }

    let _mergePlan = null;
    let _mergeChoices = { keepExtraByPart: {}, pruneOrphanYears: [], busy: false };

    async function previewPush(target, { symbol, server } = {}) {
        if (!target?.base || !symbol) return { ok: false, error: 'MT5 worker not connected' };
        const srv = serverOf(server || target.brokerNs || '');
        try {
            const resp = await fetch(`${target.base}/api/hf/v3/repair/preview_push`, {
                method: 'POST', headers: target.headers,
                body: JSON.stringify({ symbol, server: srv }),
            });
            const j = await resp.json().catch(() => ({}));
            if (resp.ok && j.success) return { ok: true, plan: j };
            return { ok: false, error: j?.error || j?.detail || `HTTP ${resp.status}`, needsRerun: Boolean(j?.needs_rerun) };
        } catch (err) {
            return { ok: false, error: String(err?.message || err) };
        }
    }

    async function acceptAndPush(target, { symbol, server, acceptAll = true, surgicalMerge = true, keepExtraByPart = null, defaultKeepExtra = true, pruneOrphanYears = [] } = {}) {
        if (!target?.base || !symbol) return { ok: false, error: 'MT5 worker not connected' };
        const srv = serverOf(server || target.brokerNs || '');
        try {
            const payload = { symbol, server: srv, accept_all: Boolean(acceptAll), surgical_merge: Boolean(surgicalMerge), default_keep_extra: Boolean(defaultKeepExtra) };
            if (keepExtraByPart && typeof keepExtraByPart === 'object') payload.keep_extra_by_part = keepExtraByPart;
            if (Array.isArray(pruneOrphanYears) && pruneOrphanYears.length) payload.prune_orphan_years = pruneOrphanYears;
            const resp = await fetch(`${target.base}/api/hf/v3/repair/accept_and_push`, {
                method: 'POST', headers: target.headers, body: JSON.stringify(payload),
            });
            const j = await resp.json().catch(() => ({}));
            if (j.status) _status = j.status;
            if (resp.ok && j.success) return { ok: true, data: j };
            return { ok: false, error: j?.error || j?.detail || `HTTP ${resp.status}`, needsRerun: Boolean(j?.needs_rerun) };
        } catch (err) {
            return { ok: false, error: String(err?.message || err) };
        }
    }

    async function discardReview(target, { symbol, server, releaseQueued = false } = {}) {
        if (!target?.base || !symbol) return { ok: false, error: 'MT5 worker not connected' };
        const srv = serverOf(server || target.brokerNs || '');
        try {
            const resp = await fetch(`${target.base}/api/hf/v3/repair/discard_review`, {
                method: 'POST', headers: target.headers,
                body: JSON.stringify({ symbol, server: srv, release_queued: Boolean(releaseQueued) }),
            });
            const j = await resp.json().catch(() => ({}));
            if (j.status) _status = j.status;
            if (resp.ok && j.success) return { ok: true, data: j };
            return { ok: false, error: j?.error || j?.detail || `HTTP ${resp.status}` };
        } catch (err) {
            return { ok: false, error: String(err?.message || err) };
        }
    }

    const _HARD_KINDS = new Set(['ext_missing_day', 'mt5_d1_glitch', 'missing_day', 'empty_year']);
    let _lastBanner = '';
    let _confirmDiscardKey = '';
    function _liveOpenHardCount(j) {
        const srv = serverOf(j?.server || '');
        const cached = srv ? root.TVCacheHfControls?.getCachedAnomalies?.(`MT5@${srv}`, j?.symbol) : null;
        if (!cached || !Array.isArray(cached.items)) return Number(j?.result?.open_hard_count ?? 0);
        return cached.items.filter((it) => it && (it.status === 'open' || it.status === 'issue') && _HARD_KINDS.has(it.kind)).length;
    }

    function _renderJobRow(j, { actionNeed = false, superseded = false, inHistory = false } = {}) {
        const res = j.result || {};
        const isSup = res.verdict === 'superseded';
        const isRev = !inHistory && !isSup && j.status === 'done' && res.verdict === 'needs_review';
        const liveHard = isRev ? _liveOpenHardCount(j) : 0;
        const parked = isRev && Boolean(res.parked_ready);
        const okCls = isSup ? 'mut' : (isRev ? (liveHard === 0 && parked ? 'ok' : 'warn') : (j.status === 'done' ? 'ok' : (j.status === 'cancelled' ? 'mut' : 'err')));
        const extra = j.job_type === 'fresh_rebuild' && j.result
            ? (isSup
                ? 'replaced by newer run (old data cleared)'
                : (isRev
                    ? (res.review_reason === 'hf_merge_confirm'
                        ? 'HF diff needs confirm (extra old-HF rows / orphan yrs) · staged'
                        : (liveHard === 0
                            ? `${superseded ? 'prior run · ' : ''}${parked ? '0 gaps left · ready to push' : '0 gaps left (resolved)'}`
                            : `${superseded ? 'prior run · ' : ''}${liveHard} missing day(s) need review${parked ? ' · staged' : ''}`))
                    : (res.verdict === 'needs_review'
                        ? `superseded (${res.open_hard_count || 0} gap(s), old data cleared)`
                        : (() => {
                            const hfr = res.hf_sync_report;
                            const hfc = hfr?.counts || {};
                            const barTxt = res.total_1m_bars ? `${Number(res.total_1m_bars).toLocaleString()} bars` : '';
                            if (hfr) return `${barTxt}${hfr.hf_committed ? ` · HF ${String(hfr.commit_sha || '').slice(0, 7)} (${hfc.uploaded || 0} up, ${hfc.unchanged_sha || 0} SHA=)` : ` · 0 uploaded (${hfc.unchanged_sha || 0} SHA=)`}`;
                            return `${barTxt}${res.published?.commit_sha ? ` · HF ${String(res.published.commit_sha).slice(0, 7)}${res.published.hf_committed === false ? ' (0 up)' : ''}` : ''}`;
                        })())))
            : (res.recovered_count != null ? `rec=${res.recovered_count}, empty=${res.confirmed_empty_count ?? 0}` : (j.error || j.status));
        const durTxt = (j.started_at && j.finished_at && j.finished_at >= j.started_at) ? ` · ${fmtDur(j.finished_at - j.started_at)}` : '';
        const cln = j.cleanup
            ? (j.cleanup.held_for_review
                ? ` · ${Number(res.parked_bytes || 0) > 0 ? `Parquet kept (${fmtDisk(res.parked_bytes)}) · ` : ''}MT5 temp kept (${fmtDisk(j.cleanup.remaining_bytes)})`
                : ` · ${Number(res.parked_bytes || 0) > 0 && isRev ? `Parquet kept (${fmtDisk(res.parked_bytes)}) · ` : ''}MT5 temp wiped ${fmtDisk(j.cleanup.reclaimed_bytes)} (${j.cleanup.remaining_files ?? 0} left)`)
            : '';
        const pushBtn = parked
            ? `<button type="button" class="cm-btn cm-btn-sm cm-btn-pri" data-cm-rq-push-parked="${esc(j.symbol)}" data-cm-rq-srv="${esc(j.server)}" style="height:20px;font-size:9.5px;padding:0 7px;flex-shrink:0;" title="Commit already-downloaded staged Parquets directly to Hugging Face (no re-download)">${res.review_reason === 'hf_merge_confirm' ? 'Review HF Diff &amp; Push' : (liveHard === 0 ? 'Push to HF (Instant)' : 'Accept All &amp; Push (Instant)')}</button>`
            : `<button type="button" class="cm-btn cm-btn-sm cm-btn-pri" data-cm-rq-accept-push="${esc(j.symbol)}" data-cm-rq-srv="${esc(j.server)}" data-cm-rq-yrs="${esc((j.years || []).join(','))}" style="height:20px;font-size:9.5px;padding:0 7px;flex-shrink:0;" title="No staged Parquet parked for this pre-upgrade run — queues a fresh MT5 rebuild with accepted gaps">Accept &amp; Re-run</button>`;
        const rowKey = `${serverOf(j.server).toLowerCase()}::${String(j.symbol || '').toUpperCase()}`;
        const askDisc = isRev && parked && _confirmDiscardKey === rowKey;
        const discHtml = parked
            ? (askDisc
                ? `<span style="display:inline-flex;gap:4px;align-items:center;flex-shrink:0;"><span style="font-size:9.5px;color:#b45309;font-weight:700;">Delete staged + .hcc?</span><button type="button" class="cm-btn cm-btn-sm cm-btn-danger" data-cm-rq-discard-yes="${esc(j.symbol)}" data-cm-rq-srv="${esc(j.server)}" style="height:20px;font-size:9.5px;padding:0 6px;">Yes, Discard</button><button type="button" class="cm-btn cm-btn-sm" data-cm-rq-discard-no="1" style="height:20px;font-size:9.5px;padding:0 6px;">Keep</button></span>`
                : `<button type="button" class="cm-btn cm-btn-sm cm-btn-danger" data-cm-rq-discard="${esc(j.symbol)}" data-cm-rq-srv="${esc(j.server)}" style="height:20px;font-size:9.5px;padding:0 6px;flex-shrink:0;" title="Discard parked Parquets & held MT5 .hcc (asks confirmation)">Discard</button>`)
            : '';
        const acts = isRev
            ? `${liveHard > 0 ? `<button type="button" class="cm-btn cm-btn-sm" data-cm-rq-review="1" data-cm-rq-review-sym="${esc(j.symbol)}" data-cm-rq-review-srv="${esc(j.server)}" style="height:20px;font-size:9.5px;padding:0 7px;flex-shrink:0;">Review ${liveHard} Gaps</button>` : ''}${askDisc ? '' : pushBtn}${discHtml}`
            : '';
        const dismissBtn = isRev
            ? ''
            : `<button type="button" class="cm-btn cm-btn-sm" data-cm-rq-dismiss="${esc(j.job_id)}" title="Dismiss log entry" style="height:20px;width:20px;padding:0;font-size:12px;display:inline-flex;align-items:center;justify-content:center;line-height:1;flex-shrink:0;">×</button>`;
        return `<div class="cm-rq-row" style="${actionNeed ? 'background:rgba(217,119,6,.08);border:1px solid rgba(217,119,6,.3);padding:5px 8px;' : 'font-size:10px;'}">
            <span class="cm-pill ${okCls}" style="height:16px;font-size:9px;padding:0 5px;flex-shrink:0;">${esc(isSup ? 'superseded' : (isRev ? (liveHard === 0 && parked ? 'ready' : 'review') : (res.verdict === 'needs_review' ? 'superseded' : j.status)))}</span>
            <span class="cm-pill mut" style="height:16px;font-size:8.5px;padding:0 4px;flex-shrink:0;" title="Repair MT5 method">${esc(methodShort(j.download_method || j.result?.download_method))}</span>
            <span style="font-weight:700;flex-shrink:0;">${esc(j.symbol)}</span>
            <span class="cm-hf-stat" style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(`${typeLbl(j)} · ${extra}${durTxt}${cln}`)}">${esc(typeLbl(j))} · ${esc(extra)}${esc(durTxt)}${esc(cln)}</span>
            ${acts}
            ${dismissBtn}
        </div>`;
    }

    function renderQueueHtml(statusOverride = null, { showEmpty = false } = {}) {
        const st = statusOverride || _status;
        if (!st) return '';
        const run = st.running_job || null;
        const queued = Array.isArray(st.queued_jobs) ? st.queued_jobs : [];
        const allRecent = (Array.isArray(st.recent_jobs) ? st.recent_jobs : []).filter((j) => {
            if (!j) return false;
            const isActiveRev = j.status === 'done' && j.result?.verdict === 'needs_review';
            return isActiveRev || !_dismissed.has(j.job_id);
        });
        const seenRev = new Set();
        const reviewJobs = [];
        const histJobs = [];
        for (const j of allRecent) {
            const isRev = j.status === 'done' && j.result?.verdict === 'needs_review';
            if (isRev) {
                const liveHard = _liveOpenHardCount(j);
                const rk = `${serverOf(j.server).toLowerCase()}::${String(j.symbol || '').toUpperCase()}::${String(j.job_type || '')}`;
                // Keep ONLY newest review per (server, symbol, job_type); resolved non-parked rows go to History
                if (!seenRev.has(rk) && (liveHard > 0 || Boolean(j.result?.parked_ready))) {
                    seenRev.add(rk);
                    reviewJobs.push(j);
                    continue;
                }
            }
            histJobs.push(j);
        }
        if (!showEmpty && !run && !queued.length && !reviewJobs.length && !histJobs.length) return '';

        _lastStructSig = _structSig(st);
        const badge = st.installed ? 'Ready' : (st.can_auto_provision ? 'Auto-setup' : 'Unavailable');
        const rv = _computeRunView(st);
        const { prog, runSec, diskBytes, speedTxt, etaTxt, pct, detailTxt, phaseTxt } = rv;
        const activeKey = (x) => `${serverOf(x?.server).toLowerCase()}::${String(x?.symbol || '').toUpperCase()}`;
        const activeSet = new Set([run, ...queued].filter(Boolean).map(activeKey));
        const runHtml = run ? `<div class="cm-rq-run">
            <div style="display:flex;justify-content:space-between;gap:8px;align-items:center;flex-wrap:wrap;min-width:0;">
                <span style="font-size:11px;font-weight:700;min-width:0;overflow:hidden;text-overflow:ellipsis;">
                    <span class="cm-pill info" style="height:17px;font-size:9.5px;padding:0 5px;">${esc(typeLbl(run))}</span>
                    <span class="cm-pill mut" style="height:17px;font-size:9px;padding:0 5px;" title="Repair MT5 method">${esc(methodShort(run.download_method))}</span>
                    ${esc(run.symbol)} · <span style="color:var(--fr-mut);font-weight:600;">${esc(run.server)}</span>
                </span>
                <span style="display:flex;gap:5px;align-items:center;flex-shrink:0;flex-wrap:wrap;">
                    <span data-cm-rq-slot="run-elapsed" class="cm-pill mut" style="height:18px;font-size:9.5px;padding:0 6px;font-variant-numeric:tabular-nums;" title="Elapsed runtime on C:\\MT5_Repair">⏱ ${esc(fmtDur(runSec))}</span>
                    <span data-cm-rq-slot="run-speed" class="cm-pill info" style="height:18px;font-size:9.5px;padding:0 6px;font-variant-numeric:tabular-nums;${speedTxt ? '' : 'display:none;'}" title="Live disk growth download rate">${speedTxt ? `↓ ${esc(speedTxt)}` : ''}</span>
                    <span data-cm-rq-slot="run-eta" class="cm-pill ok" style="height:18px;font-size:9.5px;padding:0 6px;font-variant-numeric:tabular-nums;${etaTxt ? '' : 'display:none;'}" title="Estimated countdown">${esc(etaTxt)}</span>
                    <span data-cm-rq-slot="run-phase" style="font-size:10.5px;color:var(--fr-acc);font-weight:700;white-space:nowrap;">${esc(phaseTxt)}</span>
                    <button type="button" class="cm-btn cm-btn-sm cm-btn-danger" data-cm-rq-cancel="${esc(run.job_id)}" style="height:20px;font-size:10px;padding:0 6px;">Cancel</button>
                </span>
            </div>
            <div data-cm-rq-slot="run-detail" style="font-size:10px;color:var(--fr-mut);margin-top:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(detailTxt)}</div>
            <div class="cm-busy-bar" style="margin-top:4px;"><span data-cm-rq-bar="1" style="width:${pct > 0 ? pct : 18}%;"></span></div>
        </div>` : '';

        const anyHeldPk = reviewJobs.some((x) => x.result?.parked_ready);
        const qHtml = queued.length ? `<div class="cm-rq-list">${queued.map((j, i) => {
            const held = j.phase === 'awaiting_review_decision';
            const relBtn = held
                ? `<button type="button" class="cm-btn cm-btn-sm cm-btn-warn" data-cm-rq-release="${esc(j.symbol)}" data-cm-rq-srv="${esc(j.server)}" style="height:20px;font-size:9.5px;padding:0 7px;flex-shrink:0;" title="${anyHeldPk ? 'Discard previous parked review data & .hcc and run this rebuild' : 'Start this queued rebuild now'}">${anyHeldPk ? 'Discard Old &amp; Run' : 'Run Now'}</button>`
                : '';
            return `<div class="cm-rq-row" style="${held ? 'background:rgba(217,119,6,.07);border:1px solid rgba(217,119,6,.28);padding:4px 7px;' : ''}">
                <span class="cm-pill ${held ? 'warn' : 'mut'}" style="height:16px;font-size:9.5px;padding:0 5px;flex-shrink:0;">${held ? 'waiting review' : `#${j.queue_pos || (i + 1)}`}</span>
                <span class="cm-pill mut" style="height:16px;font-size:8.5px;padding:0 4px;flex-shrink:0;">${esc(methodShort(j.download_method))}</span>
                <span style="font-weight:700;color:var(--fr-fg);flex-shrink:0;">${esc(j.symbol)}</span>
                <span class="cm-hf-stat" style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(held ? (anyHeldPk ? 'Unfinalized review exists — Push or Discard it before starting' : 'Previous run finalized — click Run Now or Remove') : `${typeLbl(j)} · ${j.server}${j.years?.length ? ` · ${j.years.length > 3 ? `${j.years[0]}–${j.years[j.years.length - 1]}` : j.years.join(',')}` : ''}`)}</span>
                ${relBtn}
                <button type="button" class="cm-btn cm-btn-sm cm-btn-danger" data-cm-rq-cancel="${esc(j.job_id)}" style="height:20px;font-size:10px;padding:0 6px;flex-shrink:0;">Remove</button>
            </div>`;
        }).join('')}</div>` : '';

        const revHtml = reviewJobs.length ? `<div class="cm-rq-list">${reviewJobs.map((j) => _renderJobRow(j, { actionNeed: true, superseded: activeSet.has(activeKey(j)) })).join('')}</div>` : '';
        const histHtml = (_histOpen && histJobs.length) ? `<div class="cm-rq-rec">${histJobs.slice(0, 10).map((j) => _renderJobRow(j, { inHistory: true })).join('')}</div>` : '';
        const histControls = histJobs.length
            ? `<button type="button" class="cm-btn cm-btn-sm" data-cm-rq-hist-toggle="1" style="height:20px;font-size:9.5px;padding:0 7px;">${_histOpen ? 'Hide History' : `History (${histJobs.length})`}</button><button type="button" class="cm-btn cm-btn-sm" data-cm-rq-clear-all="1" style="height:20px;font-size:9.5px;padding:0 7px;" title="Clear completed, errored & cancelled logs">Clear</button>`
            : '';

        const mergeHtml = (_mergePlan && root.TVCacheHfMergeReview?.renderPlanHtml) ? root.TVCacheHfMergeReview.renderPlanHtml(_mergePlan, _mergeChoices) : '';
        return `<div id="tv-cm-rq-root" class="cm-rq-card">
            <div class="cm-rq-hd">
                <span><strong>MT5 Repair Queue</strong><span data-cm-rq-slot="hd-disk"> · C:\\MT5_Repair (Algo OFF · ${esc(badge)} · ${esc(fmtDisk(st.media_bytes))}${Number(st.media_bytes || 0) > 0 && !run && reviewJobs.length ? ' held' : ''})</span></span>
                <span style="display:flex;align-items:center;gap:6px;flex-shrink:0;flex-wrap:wrap;">
                    <span class="cm-hf-stat" style="font-size:9.5px;">Next job:</span>${renderMethodSelectHtml('tv-cm-rq-method-hd')}
                    <span class="cm-hf-stat">${run ? '1 running' : 'Idle'}${queued.length ? ` · ${queued.length} queued` : ''}${reviewJobs.length ? ` · ${reviewJobs.length} review` : ''}</span>
                    ${histControls}
                </span>
            </div>
            ${runHtml}${qHtml}${revHtml}${mergeHtml}${_lastBanner ? `<div style="font-size:10px;color:var(--fr-mut);padding:2px 4px;">${esc(_lastBanner)}</div>` : ''}${histHtml}
        </div>`;
    }

    function bindQueueControls(modal, { target, onUpdate, onJobDone, state, items }) {
        if (!modal || !target) return;
        modal.querySelectorAll('[data-cm-rq-method]').forEach((sel) => {
            sel.onchange = () => { _dlMethod = normMethod(sel.value); onUpdate?.(); };
        });
        modal.querySelectorAll('[data-cm-rq-hist-toggle]').forEach((b) => {
            b.onclick = () => { _histOpen = !_histOpen; onUpdate?.(); };
        });
        modal.querySelectorAll('[data-cm-rq-review]').forEach((b) => {
            b.onclick = () => {
                const rSym = String(b.getAttribute('data-cm-rq-review-sym') || '').toUpperCase();
                const rSrv = serverOf(b.getAttribute('data-cm-rq-review-srv') || '').toLowerCase();
                if (state && Array.isArray(items) && rSym) {
                    const match = (x) => String(x?.symbol || '').split(':').pop().toUpperCase() === rSym && (!rSrv || serverOf(x?.broker || '').toLowerCase() === rSrv);
                    const hit = items.find((x) => match(x) && String(x?.res || '') === '1') || items.find(match);
                    if (hit?.key) state.selectedKey = hit.key;
                }
                if (state) { state.subtab = 'integrity'; state.anomFilter = 'actionable'; }
                onUpdate?.();
            };
        });
        modal.querySelectorAll('[data-cm-rq-dismiss]').forEach((b) => {
            b.onclick = async () => {
                await clearHistory(target, b.getAttribute('data-cm-rq-dismiss') || '');
                onUpdate?.();
            };
        });
        modal.querySelectorAll('[data-cm-rq-clear-all]').forEach((b) => {
            b.onclick = async () => {
                const out = await clearHistory(target, '');
                if (Number(out?.skippedReviews || 0) > 0) {
                    _lastBanner = `Cleared ${out.removed || 0} log(s). Kept ${out.skippedReviews} active review(s) safe until Push or Discard.`;
                }
                onUpdate?.();
            };
        });
        modal.querySelectorAll('[data-cm-rq-cancel]').forEach((b) => {
            b.onclick = async () => {
                await cancel(target, b.getAttribute('data-cm-rq-cancel') || '');
                await fetchStatus(target);
                onUpdate?.();
                startPolling(target, onUpdate, onJobDone);
            };
        });
        const _fmtPushBanner = (sym, out) => {
            const sha = String(out.data?.published?.commit_sha || '').slice(0, 7);
            const ms = out.data?.merge_summary || {};
            const bits = [];
            if (ms.skipped_sha) bits.push(`${ms.skipped_sha} SHA skipped`);
            if (ms.downloaded_diffed) bits.push(`${ms.downloaded_diffed} diffed`);
            if (ms.merged_kept_extra?.length) bits.push(`${ms.merged_kept_extra.length} merged`);
            if (ms.pruned_orphan_years?.length) bits.push(`pruned ${ms.pruned_orphan_years.join(',')}`);
            return `Pushed ${sym} to HF${sha ? ` (${sha})` : ''}${bits.length ? ` · ${bits.join(' · ')}` : ''} — zero re-download!`;
        };
        modal.querySelectorAll('[data-cm-rq-push-parked]').forEach((b) => {
            b.onclick = async () => {
                const sym = b.getAttribute('data-cm-rq-push-parked') || '';
                const srv = b.getAttribute('data-cm-rq-srv') || '';
                b.disabled = true; b.textContent = 'Checking SHA…';
                _lastBanner = `Checking HF SHA-256 for ${sym} (downloads only changed files)…`;
                onUpdate?.();
                const pv = await previewPush(target, { symbol: sym, server: srv });
                if (pv.ok && pv.plan?.needs_user_confirm) {
                    _mergePlan = pv.plan;
                    _mergeChoices = { keepExtraByPart: {}, pruneOrphanYears: [], busy: false };
                    _lastBanner = `${sym}: confirm extra HF row(s) / orphan 1m year(s) below before committing.`;
                    onUpdate?.();
                    return;
                }
                if (!pv.ok && !pv.needsRerun) {
                    _lastBanner = `HF SHA check failed: ${pv.error || 'error'}`;
                    onUpdate?.();
                    return;
                }
                _mergePlan = null;
                _lastBanner = `Publishing ${sym} surgically to Hugging Face…`;
                onUpdate?.();
                const out = await acceptAndPush(target, { symbol: sym, server: srv, acceptAll: true, surgicalMerge: pv.ok });
                if (out.ok) {
                    _lastBanner = _fmtPushBanner(sym, out);
                    root.TVCacheHfControls?.clearAnomaliesCache?.();
                    root.TVCacheHfControls?.clearVpsStatsCache?.();
                    root.TVHfArchiveClient?.clearCache?.();
                    onJobDone?.(out.data);
                } else {
                    _lastBanner = `Instant push failed: ${out.error || 'error'}`;
                }
                onUpdate?.();
            };
        });
        modal.querySelectorAll('[data-cm-hm-keep]').forEach((b) => {
            b.onclick = () => {
                const k = b.getAttribute('data-cm-hm-keep') || '';
                const v = b.getAttribute('data-cm-hm-val') === '1';
                _mergeChoices.keepExtraByPart = { ..._mergeChoices.keepExtraByPart, [k]: v };
                onUpdate?.();
            };
        });
        modal.querySelectorAll('[data-cm-hm-orphan]').forEach((chk) => {
            chk.onchange = () => {
                const yr = chk.getAttribute('data-cm-hm-orphan') || '';
                const s = new Set(_mergeChoices.pruneOrphanYears || []);
                if (chk.checked) s.add(yr); else s.delete(yr);
                _mergeChoices.pruneOrphanYears = [...s].sort();
                onUpdate?.();
            };
        });
        modal.querySelectorAll('[data-cm-hm-cancel]').forEach((b) => {
            b.onclick = () => { _mergePlan = null; _lastBanner = `Cancelled HF push — staged Parquets kept safe.`; onUpdate?.(); };
        });
        modal.querySelectorAll('[data-cm-hm-confirm]').forEach((b) => {
            b.onclick = async () => {
                if (!_mergePlan) return;
                const { symbol: sym, server: srv } = _mergePlan;
                _mergeChoices.busy = true;
                _lastBanner = `Committing surgical merge for ${sym} to Hugging Face…`;
                onUpdate?.();
                const out = await acceptAndPush(target, {
                    symbol: sym, server: srv, acceptAll: true, surgicalMerge: true,
                    keepExtraByPart: _mergeChoices.keepExtraByPart, defaultKeepExtra: true,
                    pruneOrphanYears: _mergeChoices.pruneOrphanYears,
                });
                _mergeChoices.busy = false;
                if (out.ok) {
                    _mergePlan = null;
                    _lastBanner = _fmtPushBanner(sym, out);
                    root.TVCacheHfControls?.clearAnomaliesCache?.();
                    root.TVCacheHfControls?.clearVpsStatsCache?.();
                    root.TVHfArchiveClient?.clearCache?.();
                    onJobDone?.(out.data);
                } else {
                    _lastBanner = `Surgical merge push failed: ${out.error || 'error'}`;
                }
                onUpdate?.();
            };
        });
        modal.querySelectorAll('[data-cm-rq-discard]').forEach((b) => {
            b.onclick = () => {
                const sym = b.getAttribute('data-cm-rq-discard') || '', srv = b.getAttribute('data-cm-rq-srv') || '';
                _confirmDiscardKey = `${serverOf(srv).toLowerCase()}::${String(sym).toUpperCase()}`;
                onUpdate?.();
            };
        });
        modal.querySelectorAll('[data-cm-rq-discard-no]').forEach((b) => {
            b.onclick = () => { _confirmDiscardKey = ''; onUpdate?.(); };
        });
        modal.querySelectorAll('[data-cm-rq-discard-yes]').forEach((b) => {
            b.onclick = async () => {
                const sym = b.getAttribute('data-cm-rq-discard-yes') || '', srv = b.getAttribute('data-cm-rq-srv') || '';
                _confirmDiscardKey = '';
                const out = await discardReview(target, { symbol: sym, server: srv, releaseQueued: false });
                _lastBanner = out.ok ? `Discarded parked ${sym} review data & cleared held MT5 temp (HF untouched).` : `Discard failed: ${out.error || 'error'}`;
                onUpdate?.();
            };
        });
        modal.querySelectorAll('[data-cm-rq-release]').forEach((b) => {
            b.onclick = async () => {
                const sym = b.getAttribute('data-cm-rq-release') || '', srv = b.getAttribute('data-cm-rq-srv') || '';
                const out = await discardReview(target, { symbol: sym, server: srv, releaseQueued: true });
                _lastBanner = out.ok ? `Released ${sym} rebuild — starting on C:\\MT5_Repair.` : `Failed: ${out.error || 'error'}`;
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
                _lastBanner = `Queued ${sym} Fresh Rebuild with accepted gaps (pre-upgrade run had no parked Parquet).`;
                onUpdate?.();
                startPolling(target, onUpdate, onJobDone);
            };
        });
    }

    const api = {
        getStatus: () => _status, getBrokerKey: () => _brokerKey,
        getDownloadMethod: () => _dlMethod, setDownloadMethod: (m) => { _dlMethod = normMethod(m); },
        normMethod, methodShort, methodHint, renderMethodSelectHtml,
        fetchStatus, startPolling, stopPolling, enqueue, cancel, clearHistory, previewPush, acceptAndPush, discardReview,
        renderQueueHtml, bindQueueControls, _structSig, _patchLiveDomInPlace,
    };
    if (root) root.TVCacheRepairQueueUI = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
