import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const VP = require('../public/features/cache_manager/visual_plot.js');
const RQ = require('../public/features/cache_manager/repair_queue_ui.js');

test('visual_plot.js renders crosshair SVG, gap delta, broker time, and uses zero localStorage', () => {
    const src = fs.readFileSync(new URL('../public/features/cache_manager/visual_plot.js', import.meta.url), 'utf8');
    assert.ok(!src.includes('localStorage.setItem'), 'visual_plot.js must not write localStorage');

    const candles = [
        { date: '2022-04-10', time_ms: 1649548800000, open: 42000, high: 42100, low: 41950, close: 42050, volume: 120 },
        { date: '2022-04-10', time_ms: 1649549100000, open: 42050, high: 42120, low: 42010, close: 42020, volume: 95 },
    ];
    const metaHtml = VP.buildCandleMetaHtml(candles[1], 1, candles, { intraday: true, offsetSec: 7200 });
    assert.ok(metaHtml.includes('2022-04-10 00:05:00Z'), metaHtml);
    assert.ok(metaHtml.includes('02:05:00 srv'), metaHtml);
    assert.ok(metaHtml.includes('+5m gap'), metaHtml);
    assert.ok(metaHtml.includes('#2/2'), metaHtml);
    assert.ok(metaHtml.includes('ts=1649549100'), metaHtml);
    assert.ok(metaHtml.includes('42020.00'), metaHtml);

    const svg = VP.renderSvgCandles(candles, { title: 'MT5 Intraday', intraday: true, plotId: 't_intra', syncGroup: 'daily' });
    assert.ok(svg.includes('data-xh-v'));
    assert.ok(svg.includes('data-xh-h'));
    assert.ok(svg.includes('data-xh-band'));
    assert.ok(svg.includes('data-cm-xh-readout="t_intra"'));

    const ov = VP.renderOverlaySvg(candles, candles, '2022-04-10', 490, 155, 't_ov');
    assert.ok(ov.includes('data-cm-xh-readout="t_ov"'));
    assert.ok(ov.includes('data-xh-v'));
    VP._clearRegistry();
});

test('repair_queue_ui.js renders FIFO queue positions, progress, review action, and uses zero localStorage', () => {
    const src = fs.readFileSync(new URL('../public/features/cache_manager/repair_queue_ui.js', import.meta.url), 'utf8');
    assert.ok(!src.includes('localStorage.setItem'), 'repair_queue_ui.js must not write localStorage');

    const html = RQ.renderQueueHtml({
        installed: true,
        can_auto_provision: false,
        media_bytes: 0,
        running_job: {
            job_id: 'run1', job_type: 'fresh_rebuild', server: 'FivePercentOnline-Real', symbol: 'BTCUSD',
            years: [], phase: 'downloading_1m', status: 'running',
            progress: { phase: 'downloading_1m', detail: 'Year 2021 (9/14)', done: 8, total: 14 },
        },
        queued_count: 2,
        queued_jobs: [
            { job_id: 'q1', queue_pos: 1, job_type: 'fresh_rebuild', server: 'FivePercentOnline-Real', symbol: 'XAUUSD', years: [] },
            { job_id: 'q2', queue_pos: 2, job_type: 'repair_audit', server: 'Deriv-Demo', symbol: 'BTCUSD', years: [2018] },
            { job_id: 'q3', queue_pos: 3, job_type: 'backfill_5s', server: 'FivePercentOnline-Real', symbol: 'ETHUSD', years: [], earliest_ym: '2026-06', end_ym: '2026-10' },
        ],
        recent_jobs: [
            {
                job_id: 'r1', job_type: 'fresh_rebuild', server: 'FivePercentOnline-Real', symbol: 'EURUSD', years: [2020, 2021],
                status: 'done', result: { verdict: 'needs_review', open_hard_count: 3, parked_ready: true },
                cleanup: { reclaimed_bytes: 104857600, remaining_files: 0 },
            },
            {
                job_id: 'h1', job_type: 'repair_audit', server: 'FivePercentOnline-Real', symbol: 'OLDLOG', years: [2018],
                status: 'done', result: { recovered_count: 0, confirmed_empty_count: 1 },
                cleanup: { reclaimed_bytes: 1024, remaining_files: 0 },
            },
        ],
    });
    assert.ok(html.includes('Fresh Rebuild'));
    assert.ok(html.includes('⏱ '));
    assert.ok(html.includes('BTCUSD'));
    assert.ok(html.includes('Downloading 1m (8/14)'));
    assert.ok(html.includes('#1'));
    assert.ok(html.includes('XAUUSD'));
    assert.ok(html.includes('#2'));
    assert.ok(html.includes('Review 3 Gaps'));
    assert.ok(html.includes('Accept All &amp; Push'));
    assert.ok(html.includes('History (1)'));
    assert.ok(html.includes('data-cm-rq-clear-all'));
    assert.ok(!html.includes('OLDLOG'), 'completed history must be collapsed by default');
    assert.ok(html.includes('5s Backfill'));
    assert.ok(html.includes('ETHUSD'));
    assert.ok(html.includes('0 left'));
});
