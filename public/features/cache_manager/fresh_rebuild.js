/* Transactional Fresh Rebuild Orchestrator & UI (`window.TVCacheFreshRebuild`).
 * Re-downloads fresh Daily (1D) + ALL 1m years (or gated 5s months) directly from Live MT5,
 * verifies 1D date presence (Binance/Yahoo, never OHLC) & 1m-vs-1D day parity, stages raw
 * Parquet chunks in OPFS (_stage_*), and ONLY replaces Hugging Face + Browser OPFS once
 * every check passes with 0 errors (and 0 unaccepted hard missing-day anomalies).
 * Strictly MT5-only (never shown or runnable for Fyers). Zero localStorage writes. */
(function (root) {
    'use strict';

    const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const HARD_KINDS = new Set(['ext_missing_day', 'mt5_d1_glitch', 'missing_day', 'empty_year']);
    let _job = null; // Single active/last-report rebuild job in memory
    let _abort = null;
    let _submitting = false;
    let _lastDrawMs = 0;
    if (root?.TVLazyLoadFeature && !root.TVCacheRebuildStepsUI) {
        try { root.TVLazyLoadFeature('features/cache_manager/rebuild_steps_ui.js?v=20261227rs2', { immediate: true }).catch(() => {}); } catch (_) {}
    }

    function isMt5Broker(broker) {
        return String(broker || '').toUpperCase().startsWith('MT5');
    }

    function _bareSym(s) {
        const str = String(s || '').toUpperCase();
        return str.includes(':') ? str.split(':').pop() : str;
    }

    function _sameTicker(job, sel) {
        return Boolean(job && sel && job.broker === String(sel.broker || '').toUpperCase() && job.bareSym === _bareSym(sel.symbol));
    }

    function _fmtMb(b) {
        const n = Number(b || 0);
        return n >= 1048576 ? `${(n / 1048576).toFixed(n >= 104857600 ? 0 : 1)} MB` : `${Math.round(n / 1024)} KB`;
    }

    function check5sPrerequisite({ hfMan, sel, anomalies, nowSec = Math.floor(Date.now() / 1000) } = {}) {
        if (!sel || !isMt5Broker(sel.broker)) return { ready: false, blockers: ['MT5 only'], has1d: false, incYr: 0, prevYr: 0, missingYears: [], openHardGaps: 0 };
        const curYr = new Date(Number(nowSec) * 1000).getUTCFullYear();
        const prevYr = curYr - 1;
        const tfs = hfMan?.timeframes || {};
        const has1d = Boolean(tfs['1D']?.all?.sealed === true);
        const sealed1m = new Set(Object.entries(tfs['1m'] || {}).filter(([k, v]) => /^\d{4}$/.test(k) && v?.sealed === true).map(([k]) => Number(k)));
        const incYr = Number(hfMan?.inception_year || sel?.inceptionYear || (sealed1m.size ? Math.min(...sealed1m) : 0));
        const missingYears = [];
        if (incYr >= 1970 && incYr <= prevYr) {
            for (let y = incYr; y <= prevYr; y++) if (!sealed1m.has(y)) missingYears.push(y);
        }
        const openHardGaps = (Array.isArray(anomalies?.items) ? anomalies.items : [])
            .filter((it) => it && (it.status === 'open' || it.status === 'issue') && HARD_KINDS.has(it.kind)).length;
        const blockers = [];
        if (!has1d) blockers.push('1D not verified & archived on HF yet');
        if (!incYr || incYr > prevYr) blockers.push('1m inception year not archived on HF yet');
        else if (missingYears.length) blockers.push(`Missing HF 1m year(s): ${missingYears.slice(0, 5).join(', ')}${missingYears.length > 5 ? ` (+${missingYears.length - 5})` : ''}`);
        if (openHardGaps > 0) blockers.push(`${openHardGaps} open missing-day anomaly(s) — verify/accept on 1m first`);
        return { ready: blockers.length === 0, blockers, has1d, incYr, prevYr, missingYears, openHardGaps };
    }

    function _prevPrevYm(nowSec = Math.floor(Date.now() / 1000)) {
        const d = new Date(Number(nowSec) * 1000);
        let y = d.getUTCFullYear(), m = d.getUTCMonth() + 1 - 2;
        while (m <= 0) { m += 12; y -= 1; }
        return `${y}-${String(m).padStart(2, '0')}`;
    }

    function openConfirm(sel, mode = '1d1m', opts = {}) {
        if (!sel || !isMt5Broker(sel.broker)) return;
        if (_abort) return; // Already running
        const nowSec = Math.floor(Date.now() / 1000);
        const defYm = /^\d{4}-(0[1-9]|1[0-2])$/.test(String(opts.defaultYm || '')) ? opts.defaultYm : _prevPrevYm(nowSec);
        _job = {
            id: `rb_${Date.now()}`,
            token: `r${Date.now().toString(36)}`,
            broker: String(sel.broker || '').toUpperCase(),
            symbol: String(sel.symbol || ''),
            bareSym: _bareSym(sel.symbol),
            mode: mode === '5s' ? '5s' : '1d1m',
            inceptionYear: Number(opts.inceptionYear || sel?.inceptionYear || 0),
            status: 'confirm',
            earliestYm: defYm,
            maxMonths: 6,
            stages: [],
            stagedD: [],
            staged1m: [],
            metaD: {},
            meta1m: {},
            openHard: [],
            summary: '',
            hfCommitSha: '',
            hfRepoUrl: opts.repoUrl || 'https://huggingface.co/datasets/bnq-ii/tv-archive-mt5',
            startedAt: 0,
            finishedAt: 0,
        };
    }

    function _setStage(idx, patch) {
        if (!_job?.stages?.[idx]) return;
        Object.assign(_job.stages[idx], patch);
    }

    function _maybeRedraw(onUpdate, force = false) {
        const now = Date.now();
        if (force || now - _lastDrawMs > 180) { _lastDrawMs = now; onUpdate?.(); }
    }

    async function _cleanupStaged(job) {
        const ps = root.TVPartitionStore;
        if (!ps?.discardStagedRebuild || !job) return;
        if (job.stagedD?.length) await ps.discardStagedRebuild(job.broker, job.symbol, 'D', job.stagedD.map((x) => x.partId), job.token).catch(() => {});
        if (job.staged1m?.length) await ps.discardStagedRebuild(job.broker, job.symbol, '1', job.staged1m.map((x) => x.partId), job.token).catch(() => {});
    }

    async function _publishAndSwap1d1m(job, target, onUpdate, { onDoneCaches }) {
        const hfCtrl = root.TVCacheHfControls;
        const ps = root.TVPartitionStore;
        _setStage(3, { status: 'run', detail: 'Committing fresh 1D + 1m atomically to Hugging Face…' });
        _maybeRedraw(onUpdate, true);
        const pub = await hfCtrl.publishToHf({
            dryRun: false, server: job.broker, symbol: job.symbol, include5s: false, replaceExisting: true,
        });
        if (!pub.ok) {
            _setStage(3, { status: 'err', detail: pub.error || 'HF publish failed' });
            _setStage(4, { status: 'skip', detail: 'Skipped (HF commit failed; OPFS untouched)' });
            job.status = 'error';
            job.summary = `HF replace failed — existing Browser Cache untouched: ${pub.error || 'unknown error'}`;
            job.finishedAt = Date.now();
            _maybeRedraw(onUpdate, true);
            return;
        }
        const pd = pub.data || {};
        job.hfCommitSha = String(pd.commit_sha || '').slice(0, 8);
        const up = Number(pd.uploaded || 0), rep = Number(pd.replaced || 0), add = Number(pd.added || 0), unch = Number(pd.unchanged || 0);
        _setStage(3, {
            status: 'ok',
            detail: up > 0 ? `${up} file(s) committed (${rep} replaced, ${add} added, ${unch} unchanged · ${pd.total_mb || 0} MB)${job.hfCommitSha ? ` · ${job.hfCommitSha}` : ''}` : `All ${unch} sealed file(s) already matched HF byte-for-byte`,
        });
        _setStage(4, { status: 'run', detail: 'Verifying SHA-256 & swapping Browser OPFS cache…' });
        _maybeRedraw(onUpdate, true);
        const cD = await ps.commitStagedRebuild(job.broker, job.symbol, 'D', job.stagedD, job.token, job.metaD);
        if (!cD?.ok) {
            _setStage(4, { status: 'err', detail: `1D swap failed: ${cD?.error || 'unknown'}` });
            job.status = 'error';
            job.summary = `HF updated, but OPFS 1D swap failed: ${cD?.error || 'unknown'}`;
            job.finishedAt = Date.now();
            _maybeRedraw(onUpdate, true);
            return;
        }
        const c1 = await ps.commitStagedRebuild(job.broker, job.symbol, '1', job.staged1m, job.token, job.meta1m);
        if (!c1?.ok) {
            _setStage(4, { status: 'err', detail: `1m swap failed: ${c1?.error || 'unknown'}` });
            job.status = 'error';
            job.summary = `HF updated, but OPFS 1m swap failed: ${c1?.error || 'unknown'}`;
            job.finishedAt = Date.now();
            _maybeRedraw(onUpdate, true);
            return;
        }
        const totalB = Number(cD.bytes || 0) + Number(c1.bytes || 0);
        _setStage(4, { status: 'ok', detail: `Swapped 1D (${cD.committed}) + 1m (${c1.committed} yrs) · ${_fmtMb(totalB)} in ${String(c1.storage || 'opfs').toUpperCase()}` });
        job.stagedD = []; job.staged1m = [];
        job.status = 'done';
        job.finishedAt = Date.now();
        const sec = Math.max(1, Math.round((job.finishedAt - job.startedAt) / 1000));
        job.summary = `Fresh rebuild complete in ${sec}s — 1D + ${c1.committed} 1m years verified, replaced on HF & swapped in Browser Cache.`;
        try { root.dispatchEvent?.(new CustomEvent('tv_bar_cache_updated', { detail: { broker: job.broker, symbol: job.symbol, rebuilt: true } })); } catch (_) {}
        onDoneCaches?.();
        _maybeRedraw(onUpdate, true);
    }

    async function run1d1m(onUpdate, hooks = {}) {
        const job = _job;
        if (!job || job.mode !== '1d1m' || _abort) return;
        const hfCtrl = root.TVCacheHfControls;
        const rqUi = root.TVCacheRepairQueueUI;
        const target = hfCtrl?.resolveBridgeTarget?.(job.broker);
        // Preferred production route: isolated C:\MT5_Repair FIFO queue (Algo OFF, wipes .hcc to 0 B after each ticker!)
        if (rqUi?.enqueue && target) {
            job.status = 'running'; job.startedAt = Date.now();
            job.stages = [
                { name: '1. Queue on Isolated C:\\MT5_Repair', status: 'run', detail: 'Submitting cold rebuild (live trading untouched)…' },
                { name: '2. Fresh 1D → Ext 1D → All 1m Years', status: 'pending', detail: 'Waiting in FIFO queue…' },
                { name: '3. Atomic HF Replace + 0 B Wipe', status: 'pending', detail: 'Wipes .hcc/.hc/.tkc after commit' },
            ];
            _maybeRedraw(onUpdate, true);
            const dlMethod = rqUi.getDownloadMethod?.() || 'copy_rates_from_pos';
            job.dlMethod = dlMethod;
            const enq = await rqUi.enqueue(target, { symbol: job.symbol, server: job.broker, jobType: 'fresh_rebuild', downloadMethod: dlMethod, inceptionYear: Number(job.inceptionYear || 0) });
            if (!enq.ok) {
                _setStage(0, { status: 'err', detail: enq.error || 'Enqueue failed' });
                job.status = 'error'; job.finishedAt = Date.now();
                job.summary = `Could not queue Fresh Rebuild: ${enq.error || 'unknown error'}`;
                _maybeRedraw(onUpdate, true);
                return;
            }
            const held = enq.job?.phase === 'awaiting_review_decision';
            const alreadyRun = Boolean(enq.coalesced && enq.job?.status === 'running');
            const qPos = Number(enq.job?.queue_pos || 0);
            _setStage(0, { status: held ? 'warn' : 'ok', detail: held ? 'Held — finalize or discard previous parked review first' : (alreadyRun ? 'Already running on C:\\MT5_Repair — attached live' : (enq.coalesced ? 'Already queued — coalesced cleanly' : (qPos > 0 ? `Queued #${qPos} in FIFO` : 'Started on C:\\MT5_Repair'))) });
            job.status = 'queued_repair';
            job.repairJobId = enq.job?.job_id || '';
            job.summary = held
                ? `Previous ${job.symbol} review data is preserved! Push or Discard it in MT5 Repair Queue (or click Discard Old & Run on the waiting job).`
                : (alreadyRun
                    ? `Attached to already-running ${job.symbol} Fresh Rebuild on C:\\MT5_Repair (duplicate skipped).`
                    : `Routed ${job.symbol} to isolated C:\\MT5_Repair queue. Track live phase, cancel, or queue more tickers in the MT5 Repair Queue card above.`);
            rqUi.startPolling(target, () => onUpdate?.(), (fin) => {
                if (fin?.job_id !== job.repairJobId) return;
                _applyRepairSnapshot(job, fin);
                if (fin.status === 'done' && fin.result?.verdict === 'published') hooks.onDoneCaches?.();
                onUpdate?.();
            });
            _maybeRedraw(onUpdate, true);
            return;
        }
        const sync = root.TVPartitionSync;
        const ps = root.TVPartitionStore;
        if (!target || !sync?.fetchManifestWsFirst || !sync?.fetchRawChunkBytes || !ps?.stageRebuildChunk) {
            job.status = 'error'; job.summary = 'MT5 worker or OPFS staging module unavailable.'; _maybeRedraw(onUpdate, true); return;
        }
        const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        _abort = ctrl;
        job.status = 'running'; job.startedAt = Date.now(); job.stagedD = []; job.staged1m = []; job.openHard = [];
        job.stages = [
            { name: '1. Fresh 1D Download (Live MT5)', status: 'pending', detail: 'Waiting…' },
            { name: '2. External 1D Date Check (no OHLC)', status: 'pending', detail: 'Waiting…' },
            { name: '3. Fresh 1m Years + 1m-vs-1D Audit', status: 'pending', detail: 'Waiting…' },
            { name: '4. Replace Hugging Face Archive', status: 'pending', detail: 'Blocked until stages 1–3 pass' },
            { name: '5. Swap Browser Cache (OPFS)', status: 'pending', detail: 'Blocked until HF commit succeeds' },
        ];
        const nowSec = Math.floor(Date.now() / 1000);
        try {
            // Stage 1: Fresh 1D from Live MT5
            _setStage(0, { status: 'run', detail: 'Fetching fresh Daily (inception → yesterday) from Live MT5…' });
            _maybeRedraw(onUpdate, true);
            const dMan = await sync.fetchManifestWsFirst(target, job.symbol, 'D', 0, nowSec, ctrl?.signal);
            if (!dMan.ok || !dMan.data?.partitions?.length) throw new Error(`1D manifest failed: ${dMan.error || 'empty'}`);
            const dPart = dMan.data.partitions[0];
            const dRaw = await sync.fetchRawChunkBytes(target, job.symbol, 'D', dPart, ctrl?.signal, true);
            if (dRaw.aborted) throw new Error('ABORTED');
            if (!dRaw.ok || dRaw.empty || !dRaw.u8 || !(dRaw.bars > 0)) throw new Error(`Fresh 1D failed: ${dRaw.error || '0 bars'}`);
            const dStg = await ps.stageRebuildChunk(job.broker, job.symbol, 'D', dRaw.partId, dRaw.u8, { sha256: dRaw.sha256 }, job.token);
            if (!dStg.ok) throw new Error(`1D OPFS staging failed: ${dStg.error}`);
            job.stagedD.push({ partId: dRaw.partId, storage: dStg.storage, sha256: dStg.sha256, bytes: dStg.bytes, bars: dRaw.bars, minMs: dRaw.minMs, maxMs: dRaw.maxMs, codec: dRaw.codec, priceScale: dRaw.priceScale, state: dRaw.state });
            const incMs = Number(dRaw.minMs || dMan.data.server_first_ms || 0);
            const incYr = incMs > 0 ? new Date(incMs).getUTCFullYear() : Number(dMan.data.inception_year || 0);
            job.metaD = { server_first_ms: incMs, inception_year: incYr, inception_source: 'mt5_fresh_rebuild' };
            _setStage(0, { status: 'ok', detail: `${dRaw.bars.toLocaleString()} bars · ${_fmtMb(dStg.bytes)} · inception ${incYr || '?'}` });

            // Stage 2: Full External 1D Date-Presence Audit (force_full=true, NEVER OHLC)
            _setStage(1, { status: 'run', detail: 'Verifying full 1D trading-day presence against public feed…' });
            _maybeRedraw(onUpdate, true);
            const ext = await hfCtrl.verifyDailyExternal(job.broker, job.symbol, true);
            if (ctrl?.signal?.aborted) throw new Error('ABORTED');
            if (!ext.ok) {
                _setStage(1, { status: 'warn', detail: `External check error (continuing audit): ${ext.error || 'unreachable'}` });
            } else if (ext.data?.supported === false) {
                _setStage(1, { status: 'skip', detail: `No free external 1D feed mapped (${ext.data.reason || 'unsupported'})` });
            } else {
                const ed = ext.data || {};
                const missN = (ed.missing_in_mt5 || []).length;
                const cloN = (ed.auto_closures || []).length;
                const cloTxt = cloN ? ` (${cloN} holiday/weekend closure${cloN === 1 ? '' : 's'} auto-verified)` : '';
                _setStage(1, { status: missN ? 'warn' : 'ok', detail: missN ? `${missN} unexplained day(s) vs ${ed.provider} (${ed.provider_symbol})${cloTxt}` : `100% verified vs ${ed.provider} (${ed.mt5_days}/${ed.ext_days} days)${cloTxt}` });
            }

            // Stage 3: Fresh 1m Years oldest -> newest & 1m-vs-1D parity
            const mFromSec = incMs > 0 ? Math.max(0, Math.floor(incMs / 1000) - 86400) : 0;
            _setStage(2, { status: 'run', detail: 'Listing 1m year partitions from Live MT5…' });
            _maybeRedraw(onUpdate, true);
            const mMan = await sync.fetchManifestWsFirst(target, job.symbol, '1', mFromSec, nowSec, ctrl?.signal);
            if (!mMan.ok || !Array.isArray(mMan.data?.partitions) || !mMan.data.partitions.length) throw new Error(`1m manifest failed: ${mMan.error || 'empty'}`);
            const parts = mMan.data.partitions.slice().sort((a, b) => String(a.part_id).localeCompare(String(b.part_id)));
            job.meta1m = { server_first_ms: incMs || Number(mMan.data.server_first_ms || 0), inception_year: incYr || Number(mMan.data.inception_year || 0), inception_source: 'mt5_fresh_rebuild', tester_mode: String(mMan.data.tester_mode || '') };
            let totBars1m = 0, totBytes1m = 0;
            // Pipeline: overlap OPFS SHA-256 staging of year Y with HTTP fetch of year Y+1 (max 1 year in transit!)
            let prevStageProm = null;
            const stageOne = async (rRaw) => {
                const rStg = await ps.stageRebuildChunk(job.broker, job.symbol, '1', rRaw.partId, rRaw.u8, { sha256: rRaw.sha256 }, job.token);
                if (!rStg.ok) throw new Error(`1m ${rRaw.partId} staging failed: ${rStg.error}`);
                job.staged1m.push({ partId: rRaw.partId, storage: rStg.storage, sha256: rStg.sha256, bytes: rStg.bytes, bars: rRaw.bars, minMs: rRaw.minMs, maxMs: rRaw.maxMs, codec: rRaw.codec, priceScale: rRaw.priceScale, state: rRaw.state });
                totBytes1m += Number(rStg.bytes || 0);
            };
            for (let i = 0; i < parts.length; i++) {
                if (ctrl?.signal?.aborted) throw new Error('ABORTED');
                const p = parts[i];
                _setStage(2, { status: 'run', detail: `Year ${p.part_id} (${i + 1}/${parts.length}) · ${totBars1m.toLocaleString()} bars staged…` });
                _maybeRedraw(onUpdate, false);
                const rRaw = await sync.fetchRawChunkBytes(target, job.symbol, '1', p, ctrl?.signal, true);
                if (prevStageProm) await prevStageProm;
                if (rRaw.aborted) throw new Error('ABORTED');
                if (!rRaw.ok || rRaw.empty || !rRaw.u8 || !(rRaw.bars > 0)) throw new Error(`1m year ${p.part_id} failed: ${rRaw.error || '0 bars'}`);
                totBars1m += Number(rRaw.bars || 0);
                prevStageProm = stageOne(rRaw);
            }
            if (prevStageProm) await prevStageProm;
            const anom = await hfCtrl.fetchAnomalies(job.broker, job.symbol, true);
            const allAnom = Array.isArray(anom?.items) ? anom.items : [];
            const openHard = allAnom.filter((it) => it && (it.status === 'open' || it.status === 'issue') && HARD_KINDS.has(it.kind));
            const softCnt = Number(anom?.soft_count ?? allAnom.filter((it) => it && it.status === 'open' && (it.kind === 'low_bars' || it.kind === 'hl_incomplete')).length);
            const cloCnt = Number(anom?.closure_count ?? 0);
            job.openHard = openHard;
            const auditBits = [`${openHard.length} hard`, `${softCnt} soft`, cloCnt ? `${cloCnt} auto-closed` : ''].filter(Boolean).join(', ');
            _setStage(2, {
                status: openHard.length ? 'warn' : 'ok',
                detail: `${parts.length}/${parts.length} yrs staged · ${totBars1m.toLocaleString()} bars · ${_fmtMb(totBytes1m)} · ${auditBits}`,
            });
            if (openHard.length > 0) {
                job.status = 'review_gaps';
                _setStage(3, { status: 'pending', detail: `Paused — review/accept ${openHard.length} missing day(s) before replacing HF` });
                _setStage(4, { status: 'pending', detail: 'Paused — Browser Cache stays untouched until accepted' });
                job.summary = `All fresh 1D + ${parts.length} 1m years downloaded & staged safely. Review ${openHard.length} missing day(s) below before replacing HF & Browser Cache.`;
                _maybeRedraw(onUpdate, true);
                return;
            }
            await _publishAndSwap1d1m(job, target, onUpdate, hooks);
        } catch (err) {
            const isAbort = String(err?.message || '') === 'ABORTED';
            await _cleanupStaged(job);
            const runIdx = job.stages.findIndex((s) => s.status === 'run');
            if (runIdx >= 0) _setStage(runIdx, { status: isAbort ? 'skip' : 'err', detail: isAbort ? 'Stopped by user' : String(err?.message || err) });
            job.status = isAbort ? 'aborted' : 'error';
            job.finishedAt = Date.now();
            job.summary = isAbort
                ? 'Stopped — staged temp cleared; Hugging Face & Browser Cache are 100% untouched.'
                : `Aborted (${String(err?.message || err)}) — Hugging Face & Browser Cache are 100% untouched.`;
            _maybeRedraw(onUpdate, true);
        } finally {
            _abort = null;
        }
    }

    async function acceptGapsAndFinish(onUpdate, hooks = {}) {
        const job = _job;
        if (!job || job.status !== 'review_gaps' || _abort) return;
        const hfCtrl = root.TVCacheHfControls;
        const target = hfCtrl?.resolveBridgeTarget?.(job.broker);
        if (!target) return;
        const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        _abort = ctrl;
        job.status = 'running';
        _maybeRedraw(onUpdate, true);
        try {
            for (const g of job.openHard) {
                await hfCtrl.setAnomalyAccepted(job.broker, job.symbol, g.date, g.kind, true, 'Accepted during Fresh Rebuild');
            }
            job.openHard = [];
            _setStage(1, { status: 'ok', detail: 'Reviewed & accepted by user' });
            await _publishAndSwap1d1m(job, target, onUpdate, hooks);
        } catch (err) {
            job.status = 'error';
            job.summary = `Failed while finishing replace: ${String(err?.message || err)}`;
            _maybeRedraw(onUpdate, true);
        } finally {
            _abort = null;
        }
    }

    async function run5s(onUpdate, hooks = {}) {
        const job = _job;
        if (!job || job.mode !== '5s' || _abort) return;
        const hfCtrl = root.TVCacheHfControls;
        const target = hfCtrl?.resolveBridgeTarget?.(job.broker);
        if (!target) { job.status = 'error'; job.summary = 'MT5 worker not connected.'; _maybeRedraw(onUpdate, true); return; }
        const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        _abort = ctrl;
        job.status = 'running'; job.startedAt = Date.now();
        job.stages = [
            { name: '1. Verify 1D + 1m Prerequisites', status: 'run', detail: 'Checking HF 1D/1m seal & open anomalies…' },
            { name: '2. Fresh 5s Tick Rebuild → HF Replace', status: 'pending', detail: 'Oldest → newest (≤6 mo batch, ≥25 GB guard)' },
            { name: '3. Refresh Browser 5s Window', status: 'pending', detail: 'Prev full month + active month' },
        ];
        _maybeRedraw(onUpdate, true);
        try {
            const out = await hfCtrl.backfill5sToHf({
                broker: job.broker, symbol: job.symbol, earliestYm: job.earliestYm,
                maxMonths: job.maxMonths, dryRun: false, cleanupTkc: true,
                forceRebuild: true, replaceExisting: true,
            });
            if (!out.ok) {
                const blocked = out.data?.error_code === 'PREREQ_1D_1M_REQUIRED';
                _setStage(blocked ? 0 : 1, { status: 'err', detail: out.error || '5s rebuild failed' });
                if (!blocked) _setStage(0, { status: 'ok', detail: '1D + 1m verified on HF' });
                job.status = 'error'; job.finishedAt = Date.now();
                job.summary = blocked ? out.error : `5s rebuild stopped — existing HF archive kept safe: ${out.error || out.data?.stopped_reason || 'error'}`;
                _maybeRedraw(onUpdate, true);
                return;
            }
            const d = out.data || {};
            if (d.queued_repair) {
                const tm = d.todo_months || [];
                _setStage(0, { status: 'ok', detail: '1D + 1m verified on HF' });
                _setStage(1, { status: 'ok', detail: `Queued on C:\\MT5_Repair (${tm[0] || d.earliest_ym || ''}..${tm[tm.length - 1] || d.end_ym || ''} · live trading untouched)` });
                _setStage(2, { status: 'skip', detail: 'Will wipe .tkc to 0 B after atomic HF publish' });
                job.status = 'queued_repair'; job.finishedAt = Date.now();
                job.summary = `5s backfill queued on isolated C:\\MT5_Repair (Job #${d.job?.job_id || 'queued'}). Track live progress in MT5 Repair Queue below.`;
                root.TVCacheRepairQueueUI?.startPolling?.(target, () => _maybeRedraw(onUpdate, true), () => hooks.onDoneCaches?.());
                _maybeRedraw(onUpdate, true);
                return;
            }
            const sm = d.staged_months || [];
            const pub = d.published || {};
            job.hfCommitSha = String(pub.commit_sha || '').slice(0, 8);
            _setStage(0, { status: 'ok', detail: `1D + 1m (${d.prereq?.inception_year || '?'}..${d.prereq?.prev_year || '?'}) verified & sealed` });
            _setStage(1, { status: 'ok', detail: `${sm.length} mo rebuilt (${sm[0] || ''}..${sm[sm.length - 1] || ''}) · ${Number(pub.replaced || 0)} replaced, ${Number(pub.added || 0)} added${job.hfCommitSha ? ` · ${job.hfCommitSha}` : ''} · ${d.tkc_cleanup?.removed?.length || 0} .tkc cleaned` });
            _setStage(2, { status: 'run', detail: 'Refreshing Prev + Active 5s months in Browser OPFS…' });
            _maybeRedraw(onUpdate, true);
            const plan = root.TVPartitionPlan;
            const nowSec = Math.floor(Date.now() / 1000);
            const prevYm = plan?.currentAndPrevYm?.(nowSec * 1000)?.prevYm;
            const b = prevYm ? plan?.partitionBoundsMs?.('5S', prevYm) : null;
            const fSec = b ? Math.floor(b.startMs / 1000) : (nowSec - 62 * 86400);
            const br = hooks.fetchRangeForSeries ? await hooks.fetchRangeForSeries(job.broker, job.symbol, '5S', fSec, nowSec, true, { skipHf: true }) : { ok: true, barsCount: 0 };
            _setStage(2, { status: br?.ok === false ? 'warn' : 'ok', detail: br?.ok === false ? (br.error || 'Window refresh failed') : `Refreshed ${Number(br?.barsCount || 0).toLocaleString()} live 5s bars` });
            job.status = 'done'; job.finishedAt = Date.now();
            job.summary = `5s fresh rebuild complete (${sm.length} month(s) replaced on HF & Browser 2-month window refreshed).`;
            hooks.onDoneCaches?.();
            _maybeRedraw(onUpdate, true);
        } catch (err) {
            job.status = 'error'; job.finishedAt = Date.now();
            job.summary = `5s rebuild error: ${String(err?.message || err)}`;
            _maybeRedraw(onUpdate, true);
        } finally {
            _abort = null;
        }
    }

    function _applyRepairSnapshot(job, rqJob) {
        if (!job || !rqJob || !Array.isArray(job.stages) || job.stages.length < 3) return;
        const ph = String(rqJob.phase || '');
        const pr = rqJob.progress || {};
        const res = rqJob.result || {};
        if (pr.method || rqJob.download_method) job.dlMethod = String(pr.method || rqJob.download_method);
        if (Number(rqJob.started_at || 0) > 0) job.repairStartedAt = Number(rqJob.started_at);
        if (Number(pr.elapsed_sec || 0) > 0) job.elapsedSec = Number(pr.elapsed_sec);
        else if (Number(res.elapsed_sec || 0) > 0) job.elapsedSec = Number(res.elapsed_sec);
        if (Array.isArray(pr.steps) && pr.steps.length) job.steps = pr.steps;
        if (Array.isArray(pr.year_states) && pr.year_states.length) job.yearStates = pr.year_states;
        const cln = rqJob.cleanup
            ? (rqJob.cleanup.held_for_review ? `MT5 .hcc kept (${Math.round(Number(rqJob.cleanup.remaining_bytes || 0) / 1048576)} MB) + Parquet kept` : `Wiped ${rqJob.cleanup.removed_files ?? 0} file(s) → ${rqJob.cleanup.remaining_bytes ?? 0} B`)
            : '';
        if (rqJob.status === 'queued') {
            job.status = 'queued_repair';
            const held = rqJob.phase === 'awaiting_review_decision';
            job.stages[0] = { ...job.stages[0], status: held ? 'warn' : 'ok', detail: held ? 'Waiting: push or discard previous parked review' : `Queued #${rqJob.queue_pos || '?'} in FIFO` };
            job.stages[1] = { ...job.stages[1], status: 'pending', detail: held ? 'Previous parked data kept safe until you decide' : 'Waiting in FIFO queue…' };
        } else if (rqJob.status === 'running') {
            job.status = 'queued_repair';
            const spd = Number(pr.speed_bps || 0) >= 1048576 ? `${(Number(pr.speed_bps) / 1048576).toFixed(1)} MB/s` : (Number(pr.speed_bps || 0) >= 1024 ? `${Math.round(Number(pr.speed_bps) / 1024)} KB/s` : '');
            const eta = Number(pr.eta_sec || 0) > 0 ? `~${Math.floor(Number(pr.eta_sec) / 60) ? `${Math.floor(Number(pr.eta_sec) / 60)}m ${String(Number(pr.eta_sec) % 60).padStart(2, '0')}s` : `${Number(pr.eta_sec)}s`} left` : '';
            const det = [pr.detail || `${ph || 'running'}${pr.total ? ` (${pr.done || 0}/${pr.total})` : ''}`, spd, eta].filter(Boolean).join(' · ');
            const inPub = ph === 'publishing_hf' || ph === 'cleaning';
            job.stages[1] = { ...job.stages[1], status: inPub ? 'ok' : 'run', detail: inPub ? 'Completed cold download & verify' : det };
            if (inPub) job.stages[2] = { ...job.stages[2], status: 'run', detail: det };
        } else if (rqJob.status === 'error' || rqJob.status === 'cancelled') {
            job.status = rqJob.status === 'cancelled' ? 'aborted' : 'error';
            job.finishedAt = job.finishedAt || Date.now();
            const msg = String(rqJob.error || res.error || (rqJob.status === 'cancelled' ? 'Cancelled by user' : 'Repair job failed'));
            if (Array.isArray(job.steps) && job.steps.length) {
                const failSt = rqJob.status === 'cancelled' ? 'skip' : 'err';
                job.steps = job.steps.map((st) => (st.status === 'run' ? { ...st, status: failSt, detail: msg } : st));
            }
            if (Array.isArray(job.yearStates) && job.yearStates.length) {
                job.yearStates = job.yearStates.map((ys) => (ys.s === 'run' ? { ...ys, s: 'pending' } : ys));
            }
            job.stages[1] = { ...job.stages[1], status: rqJob.status === 'cancelled' ? 'skip' : 'err', detail: msg };
            job.stages[2] = { ...job.stages[2], status: cln ? 'ok' : 'skip', detail: cln || 'Stopped' };
            job.summary = `${rqJob.status === 'cancelled' ? 'Cancelled' : 'Failed'}: ${msg}${cln ? ` · ${cln}` : ''}`;
        } else if (rqJob.status === 'done') {
            const needRev = res.verdict === 'needs_review';
            job.status = needRev ? 'review_gaps' : 'done';
            job.finishedAt = job.finishedAt || Date.now();
            job.reviewReason = String(res.review_reason || '');
            const hfRep = res.hf_sync_report || null;
            job.hfSyncReport = hfRep;
            const hasCommitInfo = hfRep ? Boolean(hfRep.hf_committed) : (
                res.published && ('hf_committed' in res.published)
                    ? Boolean(res.published.hf_committed)
                    : (Number(res.published?.uploaded || 0) > 0 || Number(res.published?.deleted || 0) > 0 || (Boolean(res.published?.commit_sha) && !hfRep))
            );
            job.hfCommitted = Boolean(hasCommitInfo);
            job.hfCommitSha = job.hfCommitted ? String(hfRep?.commit_sha || res.published?.commit_sha || '').slice(0, 8) : '';
            job.prevHfCommitSha = !job.hfCommitted ? String(hfRep?.prev_commit_sha || res.published?.commit_sha || '').slice(0, 8) : '';
            const hfc = hfRep?.counts || {};
            const hfDetail = needRev
                ? (job.reviewReason === 'hf_merge_confirm'
                    ? `Paused — confirm ${hfc.extra_confirm || 0} extra-row file(s) / ${hfc.orphan_years || 0} orphan yr(s) vs old HF`
                    : `Paused — ${res.open_hard_count || 0} gap(s) held for review (Parquet + .hcc kept)`)
                : (hfRep
                    ? (job.hfCommitted
                        ? `HF ${job.hfCommitSha} · ${hfc.uploaded || 0} uploaded · ${hfc.unchanged_sha || 0} SHA same${hfc.deleted_orphans ? ` · ${hfc.deleted_orphans} deleted` : ''}`
                        : `No HF upload needed · ${hfc.unchanged_sha || 0}/${hfc.total || 0} SHAs matched`)
                    : `${job.hfCommitSha ? `HF ${job.hfCommitSha}` : 'Synced'}`);
            const yrList = Array.isArray(res.years) ? res.years : [];
            const oneCallN = Number(res.one_call_years || 0);
            if (yrList.length) {
                job.yearStates = yrList.map((yr) => ({ y: Number(yr.year), s: Number(yr.bars || 0) > 0 ? 'ok' : 'empty' }));
            } else if (Array.isArray(job.yearStates) && job.yearStates.length) {
                job.yearStates = job.yearStates.map((ys) => (ys.s === 'run' ? { ...ys, s: 'ok' } : ys));
            }
            if (Array.isArray(job.steps) && job.steps.length) {
                job.steps = job.steps.map((st) => {
                    if (st.id === 'm1') return { ...st, status: 'ok', detail: `${yrList.length || job.yearStates?.length || 0} yrs · ${Number(res.total_1m_bars || 0).toLocaleString()} bars${oneCallN ? ` (${oneCallN} 1-call)` : ''}` };
                    if (st.id === 'ext' && st.status === 'run') return { ...st, status: 'ok', detail: res.ext_daily?.provider ? `${res.ext_daily.provider}: ${Number(res.ext_daily.ext_days || 0).toLocaleString()} dates matched` : 'Completed' };
                    if (st.id === 'publish') return { ...st, status: needRev ? 'warn' : 'ok', detail: `${hfDetail}${cln ? ` · ${cln}` : ''}` };
                    return st.status === 'run' ? { ...st, status: 'ok' } : st;
                });
            }
            job.stages[1] = { ...job.stages[1], status: needRev ? 'warn' : 'ok', detail: needRev ? (job.reviewReason === 'hf_merge_confirm' ? 'Confirm extra old-HF rows / orphan years' : `${res.open_hard_count || 0} missing day(s) need review`) : `${Number(res.total_1m_bars || 0).toLocaleString()} bars verified` };
            job.stages[2] = { ...job.stages[2], status: needRev ? 'warn' : 'ok', detail: needRev ? `HF replace paused${cln ? ` · ${cln}` : ''}` : `${hfDetail}${cln ? ` · ${cln}` : ''}` };
            job.summary = needRev
                ? (job.reviewReason === 'hf_merge_confirm'
                    ? 'Fresh MT5 download completed — existing HF Parquet has extra rows or orphan year(s). Confirm Keep vs Remove in MT5 Repair Queue.'
                    : (res.parked_ready
                        ? `Review ${res.open_hard_count || 0} unexplained missing day(s) — staged Parquets are parked so Accept All & Push commits instantly to HF.`
                        : `Review ${res.open_hard_count || 0} unexplained missing day(s) in MT5 Repair Queue to accept & re-run.`))
                : `Completed (${Number(res.total_1m_bars || 0).toLocaleString()} bars · ${hfDetail})${cln ? ` · ${cln}` : ''}`;
        }
    }

    function renderPanelHtml(sel) {
        if (!_sameTicker(_job, sel)) return '';
        const j = _job;
        if (j.repairJobId) {
            const st = root.TVCacheRepairQueueUI?.getStatus?.();
            let live = st ? [st.running_job, ...(st.queued_jobs || []), ...(st.recent_jobs || [])].find((x) => x && x.job_id === j.repairJobId) : null;
            // If tracked job was a cancelled duplicate while the same ticker's fresh_rebuild is actively running, re-attach!
            if (live?.status === 'cancelled' && st?.running_job && st.running_job.job_type === 'fresh_rebuild'
                && String(st.running_job.symbol || '').toUpperCase() === j.bareSym
                && `MT5@${String(st.running_job.server || '').toUpperCase()}` === j.broker) {
                j.repairJobId = st.running_job.job_id;
                live = st.running_job;
            }
            if (live) _applyRepairSnapshot(j, live);
        }
        if (j.status === 'confirm') {
            const is5s = j.mode === '5s';
            const sa = root.TVCacheSyncActions;
            const est = sa?.estimateColdDownload ? sa.estimateColdDownload({ symbol: j.symbol, mode: is5s ? '5s' : '1m', count: is5s ? Math.min(j.maxMonths || 6, sa.countMonthsInclusive?.(j.earliestYm) || 6) : Math.max(1, new Date().getUTCFullYear() - (Number(sel?.inceptionYear || 0) || new Date().getUTCFullYear() - 5)) }) : null;
            const estLine = est && sa?.formatEstimateText ? `<div style="margin-top:6px;padding:4px 8px;border-radius:6px;background:rgba(37,99,235,.07);border:1px solid rgba(37,99,235,.22);font-size:10.5px;color:var(--fr-fg);">${esc(sa.formatEstimateText(est))} · ${esc(est.profile)}</div>` : '';
            const rqSt = root.TVCacheRepairQueueUI?.getStatus?.();
            const pendingRev = (!is5s && Array.isArray(rqSt?.recent_jobs)) ? rqSt.recent_jobs.find((x) => x?.status === 'done' && x?.result?.verdict === 'needs_review' && x?.result?.parked_ready) : null;
            const histCnt = (!is5s && Array.isArray(rqSt?.recent_jobs)) ? rqSt.recent_jobs.filter((x) => !(x?.status === 'done' && x?.result?.verdict === 'needs_review')).length : 0;
            const revGateHtml = pendingRev ? `<div style="margin-top:8px;padding:7px 9px;border-radius:7px;background:rgba(217,119,6,.11);border:1px solid rgba(217,119,6,.42);font-size:10.5px;line-height:1.4;">
                <b>Unfinalized review exists:</b> ${esc(pendingRev.symbol)} (${esc(pendingRev.result?.open_hard_count || 0)} gap(s) · Parquet + MT5 .hcc kept). Choose how to settle it first:
                <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;">
                    <button id="tv-cm-rb-push-old-start" type="button" class="cm-btn cm-btn-sm cm-btn-pri">Push Old to HF &amp; Start Fresh</button>
                    <button id="tv-cm-rb-disc-old-start" type="button" class="cm-btn cm-btn-sm cm-btn-danger">Discard Old &amp; Start Fresh</button>
                    <button id="tv-cm-rb-queue-behind" type="button" class="cm-btn cm-btn-sm">Queue Behind (Keep Old Safe)</button>
                    <button id="tv-cm-rb-cancel" type="button" class="cm-btn cm-btn-sm">Cancel</button>
                </div>
            </div>` : '';
            const clrHistHtml = (!is5s && !pendingRev && histCnt > 0) ? `<label style="display:flex;align-items:center;gap:6px;margin-top:6px;font-size:10.5px;color:var(--fr-mut);cursor:pointer;"><input id="tv-cm-rb-clear-hist" type="checkbox" style="margin:0;accent-color:var(--fr-acc);" />Also clear ${histCnt} old finished History log(s) before starting</label>` : '';
            return `<div class="cm-vps-inv" style="border-color:rgba(217,119,6,.55);background:rgba(217,119,6,.05);">
                <div class="cm-ci-hd">
                    <span style="font-size:12px;font-weight:800;color:var(--fr-fg);">${is5s ? 'Confirm Fresh 5s Rebuild (Ticks → HF → Browser)' : 'Confirm Fresh Rebuild from Live MT5 (1D → 1m → HF → Browser)'}</span>
                </div>
                <div style="font-size:11px;color:var(--fr-fg);line-height:1.45;">
                    ${is5s
                        ? `<div>Rebuilds up to <b>6 months</b> oldest→newest directly from Live MT5 ticks (bypasses HF &amp; cache; ≥25 GB VPS free-disk guard active):</div>
                           <div style="display:flex;align-items:center;gap:8px;margin-top:6px;flex-wrap:wrap;"><label style="font-size:10.5px;color:var(--fr-mut);">Start month:</label><input id="tv-cm-rb-ym" type="month" class="cm-inp" style="height:24px;width:130px;" value="${esc(j.earliestYm)}" /><span style="font-size:10.5px;color:var(--fr-mut);">Only replaces HF if every month in the batch succeeds.</span></div>`
                        : `<ol style="margin:2px 0 0 18px;padding:0;">
                            <li>Closes <b>C:\\MT5_Repair</b>, wipes old <b>.hcc/.hc/.tkc</b> to <b>0 B</b> (only when no review is parked), and restarts cleanly (Algo OFF, live trading untouched).</li>
                            <li>Re-downloads <b>Daily (1D)</b> fresh, checks <b>1D date presence</b> externally, then pulls <b>all 1m years</b> oldest→newest.</li>
                            <li>If <b>0 unexplained gaps</b>: commits to HF and wipes to <b>0 B</b>. If gaps remain: keeps both <b>Parquet + MT5 .hcc</b> safely until you Push or Discard.</li>
                           </ol>`}
                    ${estLine}
                    ${!is5s && root.TVCacheRepairQueueUI?.renderMethodSelectHtml ? `<div style="display:flex;align-items:center;gap:8px;margin-top:6px;flex-wrap:wrap;font-size:10.5px;">
                        <label style="color:var(--fr-mut);font-weight:600;">C:\\MT5_Repair method:</label>
                        ${root.TVCacheRepairQueueUI.renderMethodSelectHtml('tv-cm-rb-method')}
                        <span style="color:var(--fr-mut);">${esc(root.TVCacheRepairQueueUI.methodHint?.(root.TVCacheRepairQueueUI.getDownloadMethod?.()) || '')}</span>
                    </div>` : ''}
                    ${clrHistHtml}
                    ${revGateHtml}
                </div>
                ${pendingRev ? '' : `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:4px;">
                    <button id="tv-cm-rb-confirm" type="button" class="cm-btn cm-btn-sm cm-btn-pri">${is5s ? 'Confirm Fresh 5s Rebuild' : 'Confirm Fresh Rebuild'}</button>
                    <button id="tv-cm-rb-cancel" type="button" class="cm-btn cm-btn-sm">Cancel</button>
                </div>`}
            </div>`;
        }
        const isRunningRepair = j.status === 'queued_repair' && (j.stages?.[1]?.status === 'run' || j.stages?.[2]?.status === 'run');
        const badgeCls = j.status === 'done' ? 'ok' : ((j.status === 'running' || j.status === 'queued_repair') ? 'info' : (j.status === 'review_gaps' ? 'warn' : 'err'));
        const badgeTxt = j.status === 'done'
            ? (j.hfSyncReport && !j.hfCommitted ? 'Verified · All SHAs Matched (0 Uploaded)' : (j.hfCommitted && j.hfSyncReport ? `HF Synced · ${j.hfSyncReport.counts?.uploaded || 0} Uploaded · ${j.hfSyncReport.counts?.unchanged_sha || 0} SHA Same` : '100% Replaced & Verified'))
            : (isRunningRepair ? 'Running on C:\\MT5_Repair' : (j.status === 'queued_repair' ? 'Queued on C:\\MT5_Repair' : (j.status === 'running' ? 'Rebuilding…' : (j.status === 'review_gaps' ? (j.reviewReason === 'hf_merge_confirm' ? 'Confirm HF Extra / Orphans' : 'Review Gaps to Continue') : (j.status === 'aborted' ? 'Stopped (Untouched)' : 'Aborted (Untouched)')))));
        const iconMap = { pending: '○', run: '⏳', ok: '✓', warn: '!', err: '✕', skip: '–' };
        const clsMap = { pending: 'mut', run: 'info', ok: 'ok', warn: 'warn', err: 'err', skip: 'mut' };
        const stepsUi = root.TVCacheRebuildStepsUI;
        const rows = stepsUi?.renderStepsHtml
            ? stepsUi.renderStepsHtml({ job: j, esc })
            : (j.stages || []).map((s) => `<div class="cm-vps-row" style="gap:8px;flex-wrap:wrap;">
                <span class="cm-pill ${clsMap[s.status] || 'mut'}" style="height:18px;width:22px;padding:0;justify-content:center;font-weight:800;">${iconMap[s.status] || '·'}</span>
                <span style="font-weight:700;color:var(--fr-fg);white-space:nowrap;">${esc(s.name)}</span>
                <span class="cm-hf-stat" style="margin-left:auto;text-align:right;word-break:break-word;">${esc(s.detail)}</span>
            </div>`).join('');
        const hdrMeta = stepsUi?.renderHeaderMetaHtml ? stepsUi.renderHeaderMetaHtml({ job: j, esc }) : '';
        const gapBox = j.status === 'review_gaps' && j.openHard.length ? `<div style="display:flex;flex-direction:column;gap:6px;padding:8px 10px;border-radius:7px;background:rgba(217,119,6,.08);border:1px solid rgba(217,119,6,.32);font-size:10.5px;">
            <b style="color:var(--fr-warn);">Triage ${j.openHard.length} unexplained gap(s) — mark Valid Closure or Real Issue:</b>
            <div class="cm-vps-list" style="max-height:140px;">${j.openHard.slice(0, 12).map((g) => `<div class="cm-vps-row" style="gap:6px;flex-wrap:wrap;">
                <span class="mono" style="font-weight:700;">${esc(g.date)}</span>
                <span class="cm-pill ${g.status === 'issue' ? 'err' : 'warn'}" style="height:17px;font-size:9.5px;padding:0 5px;">${esc(g.status === 'issue' ? 'Real Issue' : (g.kind || 'gap'))}</span>
                <span class="cm-hf-stat" style="flex:1;min-width:100px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(g.note || '')}">${esc(g.note || '')}</span>
                <button type="button" class="cm-btn cm-btn-sm" data-cm-rb-verdict="accepted" data-cm-rb-date="${esc(g.date)}" data-cm-rb-kind="${esc(g.kind)}">Valid</button>
                <button type="button" class="cm-btn cm-btn-sm cm-btn-danger" data-cm-rb-verdict="issue" data-cm-rb-date="${esc(g.date)}" data-cm-rb-kind="${esc(g.kind)}">Real Issue</button>
            </div>`).join('')}${j.openHard.length > 12 ? `<div class="cm-ci-empty" style="padding:5px 8px;">+${j.openHard.length - 12} more in MT5 Integrity Anomalies below.</div>` : ''}</div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
                <button id="tv-cm-rb-accept-finish" type="button" class="cm-btn cm-btn-sm cm-btn-pri">Mark All Valid &amp; Complete Replace</button>
                <button id="tv-cm-rb-discard" type="button" class="cm-btn cm-btn-sm">Discard (Keep Existing)</button>
            </div>
        </div>` : '';
        return `<div class="cm-vps-inv" style="${j.status === 'done' ? 'border-color:rgba(5,150,105,.45);' : (j.status === 'error' ? 'border-color:rgba(220,38,38,.45);' : 'border-color:rgba(37,99,235,.4);')}">
            <div class="cm-ci-hd">
                <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
                    <span class="cm-hf-lbl">${j.mode === '5s' ? 'Fresh 5s Rebuild Report' : 'Fresh Rebuild Report'}</span>
                    <span class="cm-pill ${badgeCls}">${esc(badgeTxt)}</span>
                    ${hdrMeta}
                    ${j.hfCommitSha && j.hfCommitted !== false ? `<a href="${esc(j.hfRepoUrl)}/commit/${esc(j.hfCommitSha)}" target="_blank" rel="noopener noreferrer" class="cm-hf-a">Commit ${esc(j.hfCommitSha)} ↗</a>` : (j.prevHfCommitSha ? `<span class="cm-pill mut mono" style="height:18px;font-size:9.5px;padding:0 6px;" title="No new commit created — all SHAs already matched existing HF commit">HF already @ ${esc(j.prevHfCommitSha)}</span>` : '')}
                </div>
                <div style="display:flex;gap:5px;">
                    ${j.status === 'running' ? `<button id="tv-cm-rb-stop" type="button" class="cm-btn cm-btn-sm cm-btn-danger">Stop</button>` : `<button id="tv-cm-rb-close" type="button" class="cm-btn cm-btn-sm">Close Report</button>`}
                </div>
            </div>
            <div id="tv-cm-rb-live-list" data-cm-rb-job-id="${esc(j.repairJobId || '')}" class="cm-vps-list" style="max-height:none;overflow:visible;">${rows}</div>
            ${gapBox}
            ${j.summary ? `<div style="font-size:10.5px;color:var(--fr-mut);line-height:1.35;">${esc(j.summary)}</div>` : ''}
        </div>`;
    }

    function bindControls(modal, { selected, redraw, onDoneCaches, fetchRangeForSeries, hfMan, anomalies, defaultYm, repoUrl }) {
        if (!selected || !isMt5Broker(selected.broker)) return;
        modal.querySelectorAll('#tv-cm-fresh-rebuild, [data-cm-fresh-rebuild]').forEach((btn) => {
            btn.addEventListener('click', () => {
                const is5s = String(selected.res || '').toUpperCase() === '5S';
                if (is5s) {
                    const pr = check5sPrerequisite({ hfMan, sel: selected, anomalies });
                    if (!pr.ready) return;
                }
                openConfirm(selected, is5s ? '5s' : '1d1m', { defaultYm, repoUrl });
                redraw();
            });
        });
        modal.querySelectorAll('#tv-cm-rb-cancel, #tv-cm-rb-close').forEach((b) => {
            b.onclick = () => { if (!_abort) { _job = null; redraw(); } };
        });
        modal.querySelectorAll('[data-cm-rb-verdict]').forEach((b) => {
            b.onclick = async () => {
                if (!_job || _abort) return;
                const ds = b.getAttribute('data-cm-rb-date') || '', kind = b.getAttribute('data-cm-rb-kind') || '', verdict = b.getAttribute('data-cm-rb-verdict') || 'accepted';
                const hfCtrl = root.TVCacheHfControls;
                const out = hfCtrl?.setAnomalyStatus ? await hfCtrl.setAnomalyStatus(_job.broker, _job.symbol, ds, kind, verdict, verdict === 'accepted' ? 'Marked valid closure during Fresh Rebuild' : 'Flagged real missing data issue during Fresh Rebuild') : { ok: false };
                if (out?.ok) {
                    if (verdict === 'accepted') _job.openHard = _job.openHard.filter((g) => !(g.date === ds && g.kind === kind));
                    else { const hit = _job.openHard.find((g) => g.date === ds && g.kind === kind); if (hit) hit.status = 'issue'; }
                    if (_job.openHard.length === 0) {
                        const target = hfCtrl?.resolveBridgeTarget?.(_job.broker);
                        if (target) { _setStage(1, { status: 'ok', detail: 'All gaps triaged as valid' }); await _publishAndSwap1d1m(_job, target, redraw, { onDoneCaches }); return; }
                    }
                }
                redraw();
            };
        });
        modal.querySelector('#tv-cm-rb-stop')?.addEventListener('click', () => { _abort?.abort(); });
        modal.querySelector('#tv-cm-rb-discard')?.addEventListener('click', async () => {
            if (_job) { await _cleanupStaged(_job); _job = null; redraw(); }
        });
        modal.querySelector('#tv-cm-rb-accept-finish')?.addEventListener('click', () => {
            acceptGapsAndFinish(redraw, { onDoneCaches });
        });
        modal.querySelector('#tv-cm-rb-method')?.addEventListener('change', (e) => {
            root.TVCacheRepairQueueUI?.setDownloadMethod?.(e.target.value);
            redraw();
        });
        const _lockConfirmBtns = (disable) => {
            ['#tv-cm-rb-push-old-start', '#tv-cm-rb-disc-old-start', '#tv-cm-rb-queue-behind', '#tv-cm-rb-confirm'].forEach((s) => {
                const el = modal.querySelector(s);
                if (el) el.disabled = Boolean(disable);
            });
        };
        modal.querySelector('#tv-cm-rb-push-old-start')?.addEventListener('click', async () => {
            if (_submitting) return;
            const rqUi = root.TVCacheRepairQueueUI;
            const target = root.TVCacheHfControls?.resolveBridgeTarget?.(_job?.broker);
            const rev = (rqUi?.getStatus?.()?.recent_jobs || []).find((x) => x?.status === 'done' && x?.result?.verdict === 'needs_review' && x?.result?.parked_ready);
            if (!rev || !target || !rqUi?.acceptAndPush) return;
            _submitting = true; _lockConfirmBtns(true);
            try {
                const out = await rqUi.acceptAndPush(target, { symbol: rev.symbol, server: rev.server, acceptAll: true });
                if (!out.ok) { _job.summary = `Could not push old review: ${out.error || 'error'}`; redraw(); return; }
                await run1d1m(redraw, { onDoneCaches });
            } finally { _submitting = false; _lockConfirmBtns(false); }
        });
        modal.querySelector('#tv-cm-rb-disc-old-start')?.addEventListener('click', async () => {
            if (_submitting) return;
            const rqUi = root.TVCacheRepairQueueUI;
            const target = root.TVCacheHfControls?.resolveBridgeTarget?.(_job?.broker);
            const rev = (rqUi?.getStatus?.()?.recent_jobs || []).find((x) => x?.status === 'done' && x?.result?.verdict === 'needs_review' && x?.result?.parked_ready);
            if (!rev || !target || !rqUi?.discardReview) return;
            _submitting = true; _lockConfirmBtns(true);
            try {
                await rqUi.discardReview(target, { symbol: rev.symbol, server: rev.server, releaseQueued: false });
                await run1d1m(redraw, { onDoneCaches });
            } finally { _submitting = false; _lockConfirmBtns(false); }
        });
        modal.querySelector('#tv-cm-rb-queue-behind')?.addEventListener('click', async () => {
            if (!_job || _submitting) return;
            _submitting = true; _lockConfirmBtns(true);
            try { await run1d1m(redraw, { onDoneCaches }); } finally { _submitting = false; _lockConfirmBtns(false); }
        });
        modal.querySelector('#tv-cm-rb-confirm')?.addEventListener('click', async () => {
            if (!_job || _submitting) return;
            _submitting = true; _lockConfirmBtns(true);
            try {
                if (_job.mode === '5s') {
                    const ym = String(modal.querySelector('#tv-cm-rb-ym')?.value || '').trim();
                    if (/^\d{4}-(0[1-9]|1[0-2])$/.test(ym)) _job.earliestYm = ym;
                    await run5s(redraw, { onDoneCaches, fetchRangeForSeries });
                } else {
                    const wantClear = Boolean(modal.querySelector('#tv-cm-rb-clear-hist')?.checked);
                    if (wantClear) {
                        const target = root.TVCacheHfControls?.resolveBridgeTarget?.(_job.broker);
                        if (target) await root.TVCacheRepairQueueUI?.clearHistory?.(target, '');
                    }
                    await run1d1m(redraw, { onDoneCaches });
                }
            } finally { _submitting = false; _lockConfirmBtns(false); }
        });
    }

    const api = {
        check5sPrerequisite, openConfirm, run1d1m, run5s, acceptGapsAndFinish,
        renderPanelHtml, bindControls, getJob: () => _job, clearJob: () => { if (!_abort) _job = null; },
    };
    if (root) root.TVCacheFreshRebuild = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
