import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const HMR = require('../public/features/cache_manager/hf_merge_review.js');
const CI = require('../public/features/cache_manager/chunk_inspector.js');

test('hf_merge_review renders SHA skip KPIs, extra-row Keep/Remove toggles, and unchecked-default orphan 1m years', () => {
    const html = HMR.renderPlanHtml({
        success: true,
        symbol: 'BTCUSD',
        skipped_sha_count: 10,
        downloaded_count: 1,
        new_count: 2,
        auto_update_count: 1,
        orphan_years: [{ part_id: '2012', bars: 120, bytes: 10240 }],
        chunks: [
            { key: '1m/2019', status: 'new_file', bars: 24843 },
            { key: '1m/2020', status: 'additive_only', diff: { added_count: 12, updated_count: 0 } },
            {
                key: '1m/2021', status: 'needs_extra_confirm',
                diff: {
                    extra_count: 3, updated_count: 1, added_count: 2,
                    extra_dates_count: 2, extra_ranges: ['2021-03-01..2021-03-02'],
                    added_dates_count: 1, added_ranges: ['2021-04-01'],
                    updated_dates_count: 1, updated_ranges: ['2021-05-01'],
                    samples: [{ kind: 'extra_on_hf', day: '2021-03-01', old: { o: 10, h: 12, l: 9, c: 11 } }],
                },
            },
        ],
    }, { keepExtraByPart: {}, pruneOrphanYears: [] });

    assert.match(html, /SHA Skipped \(0 B DL\).*10/);
    assert.match(html, /Downloaded &amp; Diffed.*1/);
    assert.match(html, /1m\/2021/);
    assert.match(html, /3 extra row\(s\) on old HF/);
    assert.match(html, /Keep Extra \(Merge\)/);
    assert.match(html, /Remove Extra \(Replace\)/);
    assert.match(html, /2012\.parquet/);
    assert.match(html, /data-cm-hm-orphan="2012"/);
    assert.doesNotMatch(html, /data-cm-hm-orphan="2012" checked/);
    assert.match(html, /Confirm &amp; Push to HF/);
});

test('chunk_inspector excludes soft-only anomalies from Repair All Open button', () => {
    const html = CI.renderAnomaliesHtml({
        sel: { broker: 'MT5@FIVEPERCENTONLINE-REAL', symbol: 'BTCUSD' },
        anomalies: {
            open_count: 0, issue_count: 0, soft_count: 1, accepted_count: 11, closure_count: 8,
            items: [{ date: '2022-04-10', kind: 'low_bars', status: 'open', m1_bars: 392 }],
        },
        embeddedTab: true,
    });
    assert.doesNotMatch(html, /Repair All Open/);
    assert.doesNotMatch(html, /data-cm-repair-all-yrs/);
});

test('rebuild_steps_ui and fresh_rebuild show honest per-year HF sync breakdown (no fake commit on SHA match)', () => {
    const RS = require('../public/features/cache_manager/rebuild_steps_ui.js');
    const FRB = require('../public/features/cache_manager/fresh_rebuild.js');
    const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

    const skipRep = {
        hf_committed: false, commit_sha: '', prev_commit_sha: 'a3f58c6a',
        counts: { total: 2, unchanged_sha: 2, uploaded: 0, downloaded_diffed: 0 },
        chunks: [
            { key: '1D/all', status: 'unchanged_sha', action: 'sha_skip', bars: 4088 },
            { key: '1m/2013', status: 'unchanged_sha', action: 'sha_skip', bars: 48 },
        ],
    };
    const chgRep = {
        hf_committed: true, commit_sha: 'b1c2d3e4', prev_commit_sha: '',
        counts: { total: 4, unchanged_sha: 1, additive: 1, updated: 1, deleted_orphans: 1, uploaded: 2, downloaded_diffed: 2 },
        chunks: [
            { key: '1m/2013', status: 'unchanged_sha', action: 'sha_skip', bars: 48 },
            { key: '1m/2022', status: 'additive_only', action: 'added', bars: 500, same: 488, add: 12, upd: 0, ext: 0, add_ranges: ['2022-05-01'] },
            { key: '1m/2023', status: 'update_and_add', action: 'updated', bars: 500, same: 496, add: 0, upd: 4, ext: 0, upd_ranges: ['2023-07-02'] },
            { key: '1m/2012', status: 'orphan_deleted', action: 'deleted', bars: 0 },
        ],
    };
    const hChg = RS.renderHfSyncReportHtml(chgRep, esc);
    assert.match(hChg, /2013 · SHA =/);
    assert.match(hChg, /2022 · added \(\+12\)/);
    assert.match(hChg, /2023 · upd \(4u\)/);
    assert.match(hChg, /2012 · deleted/);
    assert.match(hChg, /2022-05-01/);
    assert.match(hChg, /2023-07-02/);

    const prevRq = globalThis.TVCacheRepairQueueUI;
    try {
        globalThis.TVCacheRepairQueueUI = {
            getStatus: () => ({
                running_job: null, queued_jobs: [],
                recent_jobs: [{
                    job_id: 'no_op_job', job_type: 'fresh_rebuild', server: 'FIVEPERCENTONLINE-REAL', symbol: 'BTCUSD',
                    status: 'done', phase: 'cleaned', started_at: 100, finished_at: 200,
                    progress: { steps: [{ id: 'publish', label: 'HF Replace & 0 B Wipe', status: 'ok', sec: 1.2, detail: '' }] },
                    result: { verdict: 'published', total_1m_bars: 48, hf_sync_report: skipRep, published: { hf_committed: false, uploaded: 0, commit_sha: 'a3f58c6a' } },
                }],
            }),
        };
        const sel = { broker: 'MT5@FIVEPERCENTONLINE-REAL', symbol: 'BTCUSD', res: '1' };
        FRB.openConfirm(sel, '1d1m');
        FRB.getJob().repairJobId = 'no_op_job';
        FRB.getJob().stages = [{ name: '1', status: 'ok', detail: '' }, { name: '2', status: 'ok', detail: '' }, { name: '3', status: 'ok', detail: '' }];
        const html = FRB.renderPanelHtml(sel);
        assert.match(html, /Verified · All SHAs Matched \(0 Uploaded\)/);
        assert.match(html, /HF already @ a3f58c6a/);
        assert.doesNotMatch(html, /100% Replaced &amp; Verified/);
        assert.doesNotMatch(html, /Commit a3f58c6a/);
        assert.match(html, /1D\/all · SHA =/);
        assert.match(html, /2013 · SHA =/);
    } finally {
        globalThis.TVCacheRepairQueueUI = prevRq;
        FRB.clearJob();
    }
});
