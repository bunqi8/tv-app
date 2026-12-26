import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
globalThis.TVPartitionPlan = require('../public/features/tv_bar_cache/partition_plan.js');
const FRB = require('../public/features/cache_manager/fresh_rebuild.js');

test('fresh_rebuild.js never writes localStorage and enforces strict 1D+1m gate for 5s', () => {
    const src = fs.readFileSync(new URL('../public/features/cache_manager/fresh_rebuild.js', import.meta.url), 'utf8');
    assert.equal(/localStorage\.setItem/.test(src), false, 'fresh_rebuild must never write localStorage');

    const nowSec = Math.floor(Date.UTC(2026, 11, 25, 0, 0, 0) / 1000);
    const selMt5 = { broker: 'MT5@FIVEPERCENTONLINE-REAL', symbol: 'XAUUSD', res: '5S', inceptionYear: 2024 };
    const selFyers = { broker: 'FYERS', symbol: 'NSE:NIFTY50-INDEX', res: '5S' };

    assert.equal(FRB.check5sPrerequisite({ hfMan: null, sel: selFyers, anomalies: null, nowSec }).ready, false);
    assert.equal(FRB.check5sPrerequisite({ hfMan: null, sel: selMt5, anomalies: null, nowSec }).ready, false);

    // Missing 2025 blocks 5s
    const miss25 = { inception_year: 2024, timeframes: { '1D': { all: { sealed: true } }, '1m': { '2024': { sealed: true } } } };
    const pMiss = FRB.check5sPrerequisite({ hfMan: miss25, sel: selMt5, anomalies: { items: [] }, nowSec });
    assert.equal(pMiss.ready, false);
    assert.deepEqual(pMiss.missingYears, [2025]);

    // Complete 1D + 2024..2025 + only soft hl_incomplete anomaly => READY
    const full = { inception_year: 2024, timeframes: { '1D': { all: { sealed: true } }, '1m': { '2024': { sealed: true }, '2025': { sealed: true } } } };
    assert.equal(FRB.check5sPrerequisite({ hfMan: full, sel: selMt5, anomalies: { items: [{ date: '2024-05-01', kind: 'hl_incomplete', status: 'open' }] }, nowSec }).ready, true);

    // Open hard missing_day blocks 5s; explicit 'issue' blocks 5s; accepted unlocks it
    assert.equal(FRB.check5sPrerequisite({ hfMan: full, sel: selMt5, anomalies: { items: [{ date: '2024-05-01', kind: 'ext_missing_day', status: 'open' }] }, nowSec }).ready, false);
    assert.equal(FRB.check5sPrerequisite({ hfMan: full, sel: selMt5, anomalies: { items: [{ date: '2024-05-01', kind: 'ext_missing_day', status: 'issue' }] }, nowSec }).ready, false);
    assert.equal(FRB.check5sPrerequisite({ hfMan: full, sel: selMt5, anomalies: { items: [{ date: '2024-05-01', kind: 'ext_missing_day', status: 'accepted' }] }, nowSec }).ready, true);
});

test('fresh_rebuild runs 1D->ext->1m->stage->HF->swap atomically, pauses on open gaps, and aborts cleanly on failure', async () => {
    const events = [];
    const prevStore = globalThis.TVPartitionStore;
    const prevSync = globalThis.TVPartitionSync;
    const prevHf = globalThis.TVCacheHfControls;

    let failYear = '';
    let mockAnoms = [];
    let stagedCount = 0;
    let discardedCount = 0;
    let committedCount = 0;
    let publishCalls = 0;

    globalThis.TVPartitionStore = {
        stageRebuildChunk: async (_b, _s, r, pid) => { stagedCount++; events.push(`stage:${r}:${pid}`); return { ok: true, storage: 'opfs', sha256: 'abc', bytes: 100 }; },
        discardStagedRebuild: async (_b, _s, r, ids) => { discardedCount += ids.length; events.push(`discard:${r}`); },
        commitStagedRebuild: async (_b, _s, r, ents) => { committedCount += ents.length; events.push(`commit:${r}`); return { ok: true, committed: ents.length, storage: 'opfs', bytes: 200 }; },
    };
    globalThis.TVPartitionSync = {
        fetchManifestWsFirst: async (_t, _s, r) => {
            if (r === 'D') return { ok: true, data: { partitions: [{ part_id: 'all' }], server_first_ms: Date.UTC(2024, 0, 2), inception_year: 2024 } };
            return { ok: true, data: { partitions: [{ part_id: '2025' }, { part_id: '2024' }, { part_id: '2026' }], inception_year: 2024 } };
        },
        fetchRawChunkBytes: async (_t, _s, r, p, _sig, force) => {
            assert.equal(force, true, 'Fresh Rebuild must always force_refresh=1');
            events.push(`fetch:${r}:${p.part_id}`);
            if (r === '1' && p.part_id === failYear) return { ok: false, error: 'simulated boom' };
            return { ok: true, empty: false, partId: p.part_id, u8: new Uint8Array([1, 2, 3]), sha256: 'abc', bars: 100, minMs: Date.UTC(2024, 0, 2), maxMs: Date.UTC(2025, 11, 31), state: p.part_id === '2026' ? 'open' : 'sealed' };
        },
    };
    globalThis.TVCacheHfControls = {
        resolveBridgeTarget: () => ({ base: 'https://example.invalid', accountId: 'a1', headers: {} }),
        verifyDailyExternal: async (_b, _s, ff) => { assert.equal(ff, true); events.push('ext1d'); return { ok: true, data: { supported: true, provider: 'yahoo', provider_symbol: 'GC=F', mt5_days: 500, ext_days: 500, missing_in_mt5: [] } }; },
        fetchAnomalies: async () => ({ items: mockAnoms }),
        setAnomalyAccepted: async (_b, _s, d) => { events.push(`accept:${d}`); mockAnoms = []; return { ok: true }; },
        publishToHf: async (opts) => { assert.equal(opts.replaceExisting, true); publishCalls++; events.push('hf_replace'); return { ok: true, data: { uploaded: 3, replaced: 2, added: 1, unchanged: 0, total_mb: 1.5, commit_sha: 'deadbeef1234' } }; },
    };

    try {
        const sel = { broker: 'MT5@SRV', symbol: 'XAUUSD', res: '1' };

        // 1) Failure in year 2025 discards stage, NEVER publishes HF, NEVER swaps OPFS!
        failYear = '2025';
        FRB.openConfirm(sel, '1d1m');
        assert.match(FRB.renderPanelHtml(sel), /Confirm Fresh Rebuild/);
        await FRB.run1d1m(() => {});
        assert.equal(FRB.getJob().status, 'error');
        assert.equal(publishCalls, 0);
        assert.equal(committedCount, 0);
        assert.ok(discardedCount >= 2);

        // 2) Open missing-day gap pauses in review_gaps before HF replace; Accept finishes HF + OPFS!
        failYear = ''; events.length = 0; mockAnoms = [{ date: '2024-11-28', kind: 'ext_missing_day', status: 'open' }];
        FRB.openConfirm(sel, '1d1m');
        await FRB.run1d1m(() => {});
        assert.equal(FRB.getJob().status, 'review_gaps');
        assert.equal(publishCalls, 0);
        assert.equal(committedCount, 0);
        assert.match(FRB.renderPanelHtml(sel), /2024-11-28/);
        await FRB.acceptGapsAndFinish(() => {});
        assert.equal(FRB.getJob().status, 'done');
        assert.equal(publishCalls, 1);
        assert.equal(committedCount, 4); // D:all + 2024 + 2025 + 2026
        assert.match(FRB.renderPanelHtml(sel), /100% Replaced &amp; Verified/);
        // Verify strict ordering: ext1d before 1m, hf_replace strictly before OPFS commits!
        assert.ok(events.indexOf('ext1d') < events.indexOf('fetch:1:2024'));
        assert.ok(events.indexOf('hf_replace') < events.indexOf('commit:D'));
        assert.ok(events.indexOf('commit:D') < events.indexOf('commit:1'));
    } finally {
        globalThis.TVPartitionStore = prevStore;
        globalThis.TVPartitionSync = prevSync;
        globalThis.TVCacheHfControls = prevHf;
    }
});

test('fresh_rebuild mirrors live C:\\MT5_Repair queue error and cleanup state', () => {
    const prevRq = globalThis.TVCacheRepairQueueUI;
    try {
        globalThis.TVCacheRepairQueueUI = {
            getStatus: () => ({
                running_job: null,
                queued_jobs: [],
                recent_jobs: [{
                    job_id: 'j_err_1', status: 'error', phase: 'cleaned',
                    error: 'Boom test error',
                    cleanup: { removed_files: 5, remaining_bytes: 0 },
                }],
            }),
        };
        const sel = { key: 'MT5@SRV:BTCUSD::1', broker: 'MT5@SRV', symbol: 'BTCUSD', res: '1' };
        FRB.openConfirm(sel, '1d1m');
        const job = FRB.getJob();
        job.status = 'queued_repair';
        job.repairJobId = 'j_err_1';
        job.stages = [
            { name: '1. Queue', status: 'ok', detail: 'Started' },
            { name: '2. Fresh 1D → 1m', status: 'pending', detail: 'Waiting' },
            { name: '3. Wipe', status: 'pending', detail: 'Pending' },
        ];
        const html = FRB.renderPanelHtml(sel);
        assert.equal(job.status, 'error');
        assert.match(html, /Boom test error/);
        assert.match(html, /Wiped 5 file\(s\) → 0 B/);
    } finally {
        globalThis.TVCacheRepairQueueUI = prevRq;
        FRB.clearJob();
    }
});

test('repair_queue_ui renders MB/s speed, ETA countdown, prior-run review badge, and jumps ticker', () => {
    const src = fs.readFileSync(new URL('../public/features/cache_manager/repair_queue_ui.js', import.meta.url), 'utf8');
    assert.equal(/localStorage\.setItem/.test(src), false, 'repair_queue_ui must never write localStorage');
    const RQ = require('../public/features/cache_manager/repair_queue_ui.js');
    const now = Math.floor(Date.now() / 1000);
    const st = {
        installed: true, media_bytes: 107898470, queued_count: 0, queued_jobs: [],
        running_job: {
            job_id: 'r1', job_type: 'fresh_rebuild', server: 'FivePercentOnline-Real', symbol: 'BTCUSD',
            status: 'running', phase: 'downloading_1d', started_at: now - 58,
            progress: { phase: 'downloading_1d', detail: 'Downloading fresh 1D for BTCUSD…', done: 0, total: 1, disk_bytes: 107898470, speed_bps: 2516582, eta_sec: 125, est_total_sec: 183 },
        },
        recent_jobs: [{
            job_id: 'old1', job_type: 'fresh_rebuild', server: 'FivePercentOnline-Real', symbol: 'BTCUSD',
            status: 'done', started_at: now - 600, finished_at: now - 329,
            result: { verdict: 'needs_review', open_hard_count: 11 },
            cleanup: { reclaimed_bytes: 156132966, remaining_files: 0 },
        }],
    };
    const html = RQ.renderQueueHtml(st);
    assert.match(html, /↓ 2\.4 MB\/s/);
    assert.match(html, /~2m 05s left/);
    assert.match(html, /ETA ~2m 05s left/);
    assert.match(html, /prior run · 11 missing day\(s\) need review/);
    assert.match(html, /data-cm-rq-review-sym="BTCUSD"/);
    assert.match(html, /data-cm-rq-review-srv="FivePercentOnline-Real"/);
    assert.match(html, /width:32%/); // 58 / 183 rounded
    assert.equal(/data-cm-rq-dismiss=/.test(html), false); // Active review row hides × dismiss button!

    // Verify fresh_rebuild badge flips from Queued -> Running when stage 1 is active
    const prevRq = globalThis.TVCacheRepairQueueUI;
    try {
        globalThis.TVCacheRepairQueueUI = { getStatus: () => st };
        const sel = { key: 'MT5@FIVEPERCENTONLINE-REAL:BTCUSD::1', broker: 'MT5@FIVEPERCENTONLINE-REAL', symbol: 'BTCUSD', res: '1' };
        FRB.openConfirm(sel, '1d1m');
        const job = FRB.getJob();
        job.status = 'queued_repair';
        job.repairJobId = 'r1';
        job.stages = [
            { name: '1. Queue', status: 'ok', detail: 'Started' },
            { name: '2. Fresh 1D → 1m', status: 'pending', detail: 'Waiting' },
            { name: '3. Wipe', status: 'pending', detail: 'Pending' },
        ];
        const fHtml = FRB.renderPanelHtml(sel);
        assert.match(fHtml, /Running on C:\\MT5_Repair/);
        assert.match(fHtml, /2\.4 MB\/s/);
        assert.match(fHtml, /~2m 05s left/);
    } finally {
        globalThis.TVCacheRepairQueueUI = prevRq;
        FRB.clearJob();
    }
});

test('repair_queue_ui deduplicates review rows, syncs live anomaly counts, and labels parked vs pre-upgrade honestly', () => {
    const RQ = require('../public/features/cache_manager/repair_queue_ui.js');
    const CI = require('../public/features/cache_manager/chunk_inspector.js');
    const prevHf = globalThis.TVCacheHfControls;
    const now = Math.floor(Date.now() / 1000);
    try {
        // Live cache still has 2 Sat/Sun open hard anomalies
        globalThis.TVCacheHfControls = {
            getCachedAnomalies: (brk) => (brk === 'MT5@FivePercentOnline-Real' ? {
                items: [
                    { date: '2018-06-09', kind: 'ext_missing_day', status: 'open' },
                    { date: '2018-06-10', kind: 'ext_missing_day', status: 'open' },
                ],
            } : null),
        };
        const stDup = {
            installed: true, media_bytes: 0, queued_count: 0, queued_jobs: [], running_job: null,
            recent_jobs: [
                { job_id: 'new_rev', job_type: 'fresh_rebuild', server: 'FivePercentOnline-Real', symbol: 'BTCUSD', status: 'done', finished_at: now - 10, result: { verdict: 'needs_review', open_hard_count: 11, parked_ready: true } },
                { job_id: 'old_rev', job_type: 'fresh_rebuild', server: 'FivePercentOnline-Real', symbol: 'BTCUSD', status: 'done', finished_at: now - 50, result: { verdict: 'needs_review', open_hard_count: 11, parked_ready: false } },
            ],
        };
        const h1 = RQ.renderQueueHtml(stDup);
        assert.equal((h1.match(/data-cm-rq-review=/g) || []).length, 1, 'duplicate review rows must dedup to latest');
        assert.match(h1, /Accept All &amp; Push \(Instant\)/);
        assert.match(h1, /2 missing day\(s\) need review · staged/);
        assert.match(h1, /History \(1\)/); // older duplicate tucked into History!

        // Pre-upgrade row (parked_ready=false) labels honestly as Accept & Re-run
        stDup.recent_jobs[0].result.parked_ready = false;
        const hPre = RQ.renderQueueHtml(stDup);
        assert.match(hPre, /Accept &amp; Re-run/);

        // Once user marks all gaps valid, non-parked review row drops off banner cleanly
        globalThis.TVCacheHfControls = { getCachedAnomalies: () => ({ items: [{ date: '2018-06-09', kind: 'ext_missing_day', status: 'accepted' }] }) };
        const hClr = RQ.renderQueueHtml(stDup);
        assert.equal((hClr.match(/data-cm-rq-review=/g) || []).length, 0);

        // Bulk triage buttons in chunk_inspector.js detect Sat/Sun correctly
        const aHtml = CI.renderAnomaliesHtml({
            sel: { broker: 'MT5@FivePercentOnline-Real', symbol: 'BTCUSD' },
            anomalies: {
                open_count: 3, issue_count: 0, soft_count: 0, accepted_count: 0, closure_count: 0,
                items: [
                    { date: '2018-06-09', kind: 'ext_missing_day', status: 'open', note: 'Sat' },
                    { date: '2018-06-10', kind: 'ext_missing_day', status: 'open', note: 'Sun' },
                    { date: '2018-06-11', kind: 'ext_missing_day', status: 'open', note: 'Mon' },
                ],
                ext_provider: 'binance', ext_checked_through: '2026-12-25',
            },
            expanded: true, embeddedTab: true,
        });
        assert.match(aHtml, /Mark Weekends Valid \(2\)/);
        assert.match(aHtml, /Mark All Valid \(3\)/);

        // Method selector exposes pos / Strategy Tester (Model=2) / EA and badges render cleanly
        RQ.setDownloadMethod('strategy_tester');
        assert.equal(RQ.getDownloadMethod(), 'strategy_tester');
        const mHtml = RQ.renderQueueHtml({ ...stDup, recent_jobs: [{ ...stDup.recent_jobs[0], download_method: 'ea', result: { ...stDup.recent_jobs[0].result, parked_ready: true } }] });
        assert.match(mHtml, /Strategy Tester \(Model=2\)/);
        assert.match(mHtml, /Expert Advisor \(EA\)/);
        assert.match(mHtml, />EA<\/span>/);
        const sel = { broker: 'MT5@FIVEPERCENTONLINE-REAL', symbol: 'BTCUSD', res: '1' };
        FRB.openConfirm(sel, '1d1m');
        const cHtml = FRB.renderPanelHtml(sel);
        assert.match(cHtml, /C:\\MT5_Repair method:/);
        assert.match(cHtml, /cross pairs may also pull EURUSD/);

        // Waiting review decision row renders Discard Old & Run + Discard on parked review
        const heldHtml = RQ.renderQueueHtml({
            installed: true, media_bytes: 0, queued_count: 1, running_job: null,
            queued_jobs: [{ job_id: 'q_hold', queue_pos: 1, job_type: 'fresh_rebuild', download_method: 'strategy_tester', server: 'FivePercentOnline-Real', symbol: 'BTCUSD', phase: 'awaiting_review_decision', status: 'queued' }],
            recent_jobs: [{ job_id: 'pk1', job_type: 'fresh_rebuild', server: 'FivePercentOnline-Real', symbol: 'BTCUSD', status: 'done', finished_at: now - 5, result: { verdict: 'needs_review', open_hard_count: 2, parked_ready: true } }],
        });
        assert.match(heldHtml, /waiting review/);
        assert.match(heldHtml, /Discard Old &amp; Run/);
        assert.match(heldHtml, /data-cm-rq-discard="BTCUSD"/);

        // Active filename + Parquet/MT5 kept wording render clearly
        const afHtml = RQ.renderQueueHtml({
            installed: true, media_bytes: 159500000, queued_count: 0, queued_jobs: [],
            running_job: {
                job_id: 'af1', job_type: 'fresh_rebuild', server: 'FivePercentOnline-Real', symbol: 'BTCUSD',
                status: 'running', phase: 'downloading_1d', started_at: now - 30,
                progress: { phase: 'downloading_1d', detail: 'Downloading fresh 1D…', active_file: '2023.hcc', active_file_bytes: 30326820, hcc_files: 12, disk_bytes: 159500000, speed_bps: 4000000 },
            },
            recent_jobs: [{
                job_id: 'pk2', job_type: 'fresh_rebuild', server: 'FivePercentOnline-Real', symbol: 'BTCUSD',
                status: 'done', finished_at: now - 10,
                result: { verdict: 'needs_review', open_hard_count: 11, parked_ready: true, parked_bytes: 32296140 },
                cleanup: { held_for_review: true, remaining_bytes: 159500000 },
            }],
        });
        assert.match(afHtml, /2023\.hcc \(28\.9 MB\)/);
        assert.match(afHtml, /12 \.hcc/);
        assert.match(afHtml, /Parquet kept \(30\.8 MB\) · MT5 temp kept \(152\.1 MB\)/);

        // MT5 restart lifecycle phase labels render cleanly
        const rstHtml = RQ.renderQueueHtml({
            installed: true, media_bytes: 0, queued_count: 0, queued_jobs: [],
            running_job: {
                job_id: 'rst1', job_type: 'fresh_rebuild', server: 'FivePercentOnline-Real', symbol: 'BTCUSD',
                status: 'running', phase: 'restarting_mt5', started_at: now - 4,
                progress: { phase: 'restarting_mt5', detail: 'Launching fresh C:\\MT5_Repair (ea)…' },
            },
            recent_jobs: [],
        });
        assert.match(rstHtml, /Starting C:\\MT5_Repair/);
        assert.match(rstHtml, /Launching fresh C:\\MT5_Repair \(ea\)/);

        // Pre-rebuild confirm modal gates when an unfinalized review exists, and offers clear-history checkbox when clear
        const prevRq2 = globalThis.TVCacheRepairQueueUI;
        try {
            globalThis.TVCacheRepairQueueUI = {
                ...RQ,
                getStatus: () => ({ recent_jobs: [{ job_id: 'rev_p', server: 'FivePercentOnline-Real', symbol: 'BTCUSD', status: 'done', result: { verdict: 'needs_review', open_hard_count: 11, parked_ready: true } }] }),
            };
            const selG = { broker: 'MT5@FIVEPERCENTONLINE-REAL', symbol: 'ETHUSD', res: '1', inceptionYear: 2015 };
            FRB.openConfirm(selG, '1d1m');
            const gHtml = FRB.renderPanelHtml(selG);
            assert.match(gHtml, /Unfinalized review exists:/);
            assert.match(gHtml, /Push Old to HF &amp; Start Fresh/);
            assert.match(gHtml, /Discard Old &amp; Start Fresh/);
            assert.match(gHtml, /Queue Behind \(Keep Old Safe\)/);

            globalThis.TVCacheRepairQueueUI = {
                ...RQ,
                getStatus: () => ({ recent_jobs: [{ job_id: 'old_done', server: 'FivePercentOnline-Real', symbol: 'BTCUSD', status: 'done', result: { verdict: 'published' } }] }),
            };
            const cHtml2 = FRB.renderPanelHtml(selG);
            assert.match(cHtml2, /Also clear 1 old finished History log\(s\) before starting/);
        } finally {
            globalThis.TVCacheRepairQueueUI = prevRq2;
            FRB.clearJob();
        }
        RQ.setDownloadMethod('copy_rates_from_pos');
    } finally {
        globalThis.TVCacheHfControls = prevHf;
    }
});

test('rebuild_steps_ui renders parallel badge, year chips, active full-width line, and method meta', () => {
    const src = fs.readFileSync(new URL('../public/features/cache_manager/rebuild_steps_ui.js', import.meta.url), 'utf8');
    assert.equal(/localStorage\.setItem/.test(src), false, 'rebuild_steps_ui must never write localStorage');
    const RS = require('../public/features/cache_manager/rebuild_steps_ui.js');
    const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const job = {
        dlMethod: 'copy_rates_from_pos',
        elapsedSec: 47.4,
        status: 'queued_repair',
        steps: [
            { id: 'prepare', label: 'Stop & Wipe C:\\MT5_Repair', status: 'ok', sec: 1.2, detail: '0 B clean' },
            { id: 'd1', label: 'Connect & Fresh 1D', status: 'ok', sec: 38.5, detail: '4,791 bars' },
            { id: 'ext', label: 'Ext 1D Check', status: 'run', parallel: true, sec: 4.1, detail: 'Checking binance BTCUSDT in parallel…' },
            { id: 'm1', label: '1m Years', status: 'run', sec: 7.7, detail: 'Year 2024 (2/2) · 1-call warm .hcc' },
        ],
        yearStates: [{ y: 2023, s: 'ok' }, { y: 2024, s: 'run' }],
    };
    const meta = RS.renderHeaderMetaHtml({ job, esc });
    assert.match(meta, />pos</);
    assert.match(meta, /47s/);
    const html = RS.renderStepsHtml({ job, esc });
    assert.match(html, /∥ parallel/);
    assert.match(html, /2023 ✓/);
    assert.match(html, /2024 ⏳/);
    assert.match(html, /Checking binance BTCUSDT in parallel/);
    assert.match(html, /1-call warm \.hcc/);
});

test('repair_queue_ui hides dismiss × button on active review rows and requires discard confirm', () => {
    const RQ = require('../public/features/cache_manager/repair_queue_ui.js');
    const html = RQ.renderQueueHtml({
        installed: true, media_bytes: 341 * 1048576, queued_count: 0, queued_jobs: [],
        running_job: null,
        recent_jobs: [{
            job_id: 'rev_keep', job_type: 'fresh_rebuild', server: 'FivePercentOnline-Real', symbol: 'BTCUSD',
            status: 'done', phase: 'awaiting_review', started_at: 1, finished_at: 2,
            cleanup: { held_for_review: true, remaining_bytes: 341 * 1048576 },
            result: { verdict: 'needs_review', open_hard_count: 11, parked_ready: true, parked_bytes: 30 * 1048576 },
        }],
    });
    assert.equal(/data-cm-rq-dismiss="rev_keep"/.test(html), false, 'active review row must NOT have × dismiss button');
    assert.match(html, /data-cm-rq-push-parked="BTCUSD"/);
    assert.match(html, /data-cm-rq-discard="BTCUSD"/);
});

test('fresh_rebuild re-attaches live running job when tracked duplicate was cancelled', () => {
    const prevRq = globalThis.TVCacheRepairQueueUI;
    try {
        globalThis.TVCacheRepairQueueUI = {
            getStatus: () => ({
                running_job: {
                    job_id: 'live_bf', job_type: 'fresh_rebuild', server: 'FIVEPERCENTONLINE-REAL', symbol: 'BTCUSD',
                    status: 'running', phase: 'warming_ea', started_at: Math.floor(Date.now() / 1000) - 30,
                    download_method: 'ea', progress: { phase: 'warming_ea', detail: 'EA running…' },
                },
                queued_jobs: [],
                recent_jobs: [{
                    job_id: 'dup_cancel', job_type: 'fresh_rebuild', server: 'FIVEPERCENTONLINE-REAL', symbol: 'BTCUSD',
                    status: 'cancelled', phase: 'cancelled',
                }],
            }),
        };
        const sel = { broker: 'MT5@FIVEPERCENTONLINE-REAL', symbol: 'BTCUSD', res: '1' };
        FRB.openConfirm(sel, '1d1m');
        const j = FRB.getJob();
        j.status = 'aborted';
        j.repairJobId = 'dup_cancel';
        j.stages = [{ name: '1', status: 'ok', detail: '' }, { name: '2', status: 'skip', detail: '' }, { name: '3', status: 'skip', detail: '' }];
        const html = FRB.renderPanelHtml(sel);
        assert.equal(FRB.getJob().repairJobId, 'live_bf');
        assert.match(html, /Running on C:\\MT5_Repair/);
    } finally {
        globalThis.TVCacheRepairQueueUI = prevRq;
        FRB.clearJob();
    }
});

test('fresh_rebuild reconciles stale in-flight steps/year chips when job finishes into needs_review', () => {
    const prevRq = globalThis.TVCacheRepairQueueUI;
    try {
        globalThis.TVCacheRepairQueueUI = {
            getStatus: () => ({
                running_job: null,
                queued_jobs: [],
                recent_jobs: [{
                    job_id: 'rev_stale_prog', job_type: 'fresh_rebuild', server: 'FIVEPERCENTONLINE-REAL', symbol: 'BTCUSD',
                    status: 'done', phase: 'awaiting_review', started_at: 100, finished_at: 359, download_method: 'copy_rates_from_pos',
                    progress: {
                        method: 'copy_rates_from_pos',
                        steps: [
                            { id: 'd1', label: 'Connect & Fresh 1D', status: 'ok', sec: 164, detail: '4,446 bars' },
                            { id: 'm1', label: '1m Years', status: 'run', sec: 80, detail: 'Year 2025 (13/13)' },
                            { id: 'publish', label: 'HF Replace & 0 B Wipe', status: 'pending', sec: 0, detail: 'After 1m + Ext 1D' },
                        ],
                        year_states: [{ y: 2019, s: 'ok' }, { y: 2020, s: 'run' }],
                    },
                    result: {
                        verdict: 'needs_review', open_hard_count: 11, total_1m_bars: 2066013, one_call_years: 13,
                        years: [{ year: 2019, bars: 24843 }, { year: 2020, bars: 24955 }],
                    },
                }],
            }),
        };
        const sel = { broker: 'MT5@FIVEPERCENTONLINE-REAL', symbol: 'BTCUSD', res: '1' };
        FRB.openConfirm(sel, '1d1m');
        const j = FRB.getJob();
        j.repairJobId = 'rev_stale_prog';
        j.stages = [{ name: '1', status: 'ok', detail: '' }, { name: '2', status: 'run', detail: '' }, { name: '3', status: 'pending', detail: '' }];
        const html = FRB.renderPanelHtml(sel);
        assert.equal(j.steps.find((s) => s.id === 'm1').status, 'ok');
        assert.equal(j.steps.find((s) => s.id === 'publish').status, 'warn');
        assert.deepEqual(j.yearStates, [{ y: 2019, s: 'ok' }, { y: 2020, s: 'ok' }]);
        assert.match(html, /max-height:none;overflow:visible/);
    } finally {
        globalThis.TVCacheRepairQueueUI = prevRq;
        FRB.clearJob();
    }
});

test('gap_plot renders Before->After repair outcome with SAME .hcc warning and proof chips', () => {
    const GP = require('../public/features/cache_manager/gap_plot.js');
    const html = GP.renderProbeDrawerHtml({
        broker: 'MT5@FIVEPERCENTONLINE-REAL', symbol: 'BTCUSD', date: '2022-04-10', kind: 'low_bars', localBars: 392,
        running: false, steps: {
            '1': { target_m1_bars: 392, target_d1_bars: 1 },
            '4': {
                year: 2022, hcc_bytes: 23931420, staged_1m_exists: true, staged_1m_day_bars: 392,
                hcc_batch: { year: 2022, hcc_file: '2022.hcc', covered_count: 1, covered_dates: ['2022-04-10'], by_kind: { low_bars: 1 } },
            },
            '5': { supported: true, provider: 'binance', provider_symbol: 'BTCUSDT', candles: [] },
        },
        repairStatus: {
            installed: true, media_bytes: 361 * 1048576,
            running_job: null, queued_jobs: [],
            recent_jobs: [{
                job_id: 'r22', server: 'FIVEPERCENTONLINE-REAL', symbol: 'BTCUSD', years: [2022],
                status: 'done', phase: 'awaiting_review', download_method: 'copy_rates_from_pos',
                cleanup: { held_for_review: true, remaining_bytes: 361 * 1048576, hygiene: { target_hcc_deleted: ['2022.hcc'], hcc_before_bytes: { '2022': 23931420 }, hc_wiped: 0, reclaimed_bytes: 23931420, restarted: true } },
                result: {
                    download_method: 'copy_rates_from_pos', tester_warmed: false,
                    years: [{ year: 2022, hcc_bytes: 23931420 }],
                    dates: [{ date: '2022-04-10', m1_bars: 488, d1_bars: 1, before_m1_bars: 392, before_d1_bars: 1, hcc_before_bytes: 23931420, hcc_after_bytes: 23931420, resolution: 'same_hcc_offset_diff' }],
                },
            }],
        },
    });
    assert.match(html, /Same \.hcc — DST\/Offset Diff/);
    assert.match(html, /Before: M1=392 · D1=1/);
    assert.match(html, /After: M1=488 · D1=1/);
    assert.match(html, /✓ \.hc wiped \(0 — none cached\)/);
    assert.match(html, /✓ Restarted C:\\MT5_Repair/);
    assert.match(html, /22\.8 MB · SAME/);
    assert.match(html, /Mark 1 Same-\.hcc Valid/);
    assert.match(html, /Flag 1 Issue/);

    // SS3 Repair All Open (N yrs) 1-click button
    const CI = require('../public/features/cache_manager/chunk_inspector.js');
    const aHtml = CI.renderAnomaliesHtml({
        sel: { broker: 'MT5@FIVEPERCENTONLINE-REAL', symbol: 'BTCUSD' },
        anomalies: {
            open_count: 2, issue_count: 0, soft_count: 0, accepted_count: 0,
            items: [
                { date: '2018-06-09', kind: 'ext_missing_day', status: 'open' },
                { date: '2021-08-01', kind: 'ext_missing_day', status: 'open' },
            ],
        },
        embeddedTab: true,
    });
    assert.match(aHtml, /Repair All Open \(2 yrs\)/);
    assert.match(aHtml, /data-cm-repair-all-yrs="2018,2021"/);

    // SS1 per-row cold-verified pills + bulk verified action banner (incl. retroactive DST M1=2 D1=1 reclassification)
    const prevRq = globalThis.TVCacheRepairQueueUI;
    try {
        globalThis.TVCacheRepairQueueUI = {
            getStatus: () => ({
                recent_jobs: [{
                    job_id: 'ra_btc', job_type: 'repair_audit', server: 'FIVEPERCENTONLINE-REAL', symbol: 'BTCUSD',
                    status: 'done', years: [2018, 2021], download_method: 'copy_rates_from_pos',
                    result: {
                        download_method: 'copy_rates_from_pos',
                        dates: [
                            { date: '2018-06-09', before_m1_bars: 0, before_d1_bars: 0, m1_bars: 0, d1_bars: 0, hcc_before_bytes: 542940, hcc_after_bytes: 542940, resolution: 'confirmed_empty', note: 'Still empty on fresh server download' },
                            { date: '2018-06-10', before_m1_bars: 0, before_d1_bars: 0, m1_bars: 2, d1_bars: 1, hcc_before_bytes: 542940, hcc_after_bytes: 542940, resolution: 'recovered', note: 'Recovered new data (0→2 M1, D1 0→1)' },
                            { date: '2021-08-08', before_m1_bars: 0, before_d1_bars: 0, m1_bars: 24, d1_bars: 0, hcc_before_bytes: 3839577, hcc_after_bytes: 3839577, resolution: 'same_hcc_m1_partial', note: 'Identical .hcc bytes — only 24 sparse/open bar(s)' },
                        ],
                    },
                }],
            }),
        };
        const vHtml = CI.renderAnomaliesHtml({
            sel: { broker: 'MT5@FIVEPERCENTONLINE-REAL', symbol: 'BTCUSD' },
            anomalies: {
                open_count: 3, issue_count: 0, soft_count: 0, accepted_count: 0,
                items: [
                    { date: '2018-06-09', kind: 'ext_missing_day', status: 'open' },
                    { date: '2018-06-10', kind: 'ext_missing_day', status: 'open' },
                    { date: '2021-08-08', kind: 'ext_missing_day', status: 'open' },
                ],
            },
            embeddedTab: true,
        });
        assert.match(vHtml, /Same \.hcc · Open \/ DST Shift/);
        assert.match(vHtml, /Confirmed Empty on Fresh Pull/);
        assert.match(vHtml, /Same \.hcc · open\/DST/);
        assert.match(vHtml, /Cold Empty · same \.hcc/);
        assert.match(vHtml, /0→2 M1 · D1 0→1/);
        assert.match(vHtml, /0→24 M1 · D1 0→0/);
        assert.doesNotMatch(vHtml, /Recovered new data/);
        assert.doesNotMatch(vHtml, /Mark Weekends/);
        assert.doesNotMatch(vHtml, /Mark All Valid/);
        assert.match(vHtml, /Cold Repair Verified/);
        assert.match(vHtml, /2018, 2021 · pos/);
        assert.match(vHtml, /1 empty/);
        assert.match(vHtml, /2 same \.hcc/);
        assert.match(vHtml, /Mark 1 Valid/);
        assert.match(vHtml, /Mark 2 Valid/);
        assert.match(vHtml, /Accept All 3 Verified/);
        assert.match(vHtml, /Flag 2 Issue/);
        assert.match(vHtml, /data-cm-anom-bulk-dates="2018-06-09"/);
        assert.match(vHtml, /data-cm-anom-bulk-dates="2018-06-10,2021-08-08"/);
    } finally {
        globalThis.TVCacheRepairQueueUI = prevRq;
    }

    // Zero-flicker structural signature stays stable across live progress/speed/ETA ticks
    const RQ = require('../public/features/cache_manager/repair_queue_ui.js');
    const s1 = RQ._structSig({ installed: true, running_job: { job_id: 'j1', status: 'running', phase: 'fetching_fresh_hcc', progress: { speed_bps: 1000, done: 0 } }, queued_jobs: [], recent_jobs: [] });
    const s2 = RQ._structSig({ installed: true, running_job: { job_id: 'j1', status: 'running', phase: 'fetching_fresh_hcc', progress: { speed_bps: 8000000, done: 3 } }, queued_jobs: [], recent_jobs: [] });
    const s3 = RQ._structSig({ installed: true, running_job: null, queued_jobs: [], recent_jobs: [{ job_id: 'j1', status: 'done' }] });
    assert.equal(s1, s2, 'progress-only WS ticks must keep same structSig to avoid full-modal redraw flicker');
    assert.notEqual(s1, s3, 'job completion must change structSig to trigger one structural redraw');
});
