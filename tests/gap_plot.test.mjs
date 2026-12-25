import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import '../public/features/cache_manager/visual_plot.js';
import gp from '../public/features/cache_manager/gap_plot.js';
import dv from '../public/features/cache_manager/detail_view.js';

test('gap_plot renders redesigned 4-step live audit (no skipped row), count KPIs & scoped repair card', () => {
    const probe = {
        broker: 'MT5@FivePercentOnline-Real',
        symbol: 'BTCUSD',
        date: '2022-04-10',
        kind: 'low_bars',
        localBars: 392,
        running: false,
        currentStep: 4,
        plotMode: 'side',
        steps: {
            '1': {
                target_m1_bars: 488, target_d1_bars: 1, copy_rates_from_day_bars: 0,
                mt5_d1_candles: [{ date: '2022-04-10', time_ms: 1649548800000, open: 42000, high: 43000, low: 41800, close: 42500 }],
                mt5_intraday_candles: Array.from({ length: 244 }, (_, i) => ({ time_ms: 1649548800000 + i * 120000, open: 42000, high: 42100, low: 41950, close: 42050 })),
            },
            '2': { tf_counts: { M5: 98, M15: 33, H1: 8, D1: 1 }, ticks_count: -1 },
            '3': { ok: false, status: 'uses_repair_terminal', note: 'attach TVAsyncBridge v118' },
            '4': {
                year: 2022, hcc_ok: true, hcc_bytes: 540000, next_hcc_bytes: 1200000,
                staged_1m_exists: false, staged_1m_day_bars: 0,
                hcc_batch: {
                    year: 2022, hcc_file: '2022.hcc', covered_count: 1,
                    covered_dates: ['2022-04-10'],
                    by_kind: { low_bars: 1 },
                    covered_items: [{ date: '2022-04-10', kind: 'low_bars', status: 'open' }],
                    all_years_note: '4 .hcc year(s) cover all 13 open issue(s) (2018:5, 2021:5, 2022:1, 2023:2)',
                    years_summary: [
                        { year: 2018, count: 5, dates: ['2018-06-09'], is_current_target: false },
                        { year: 2021, count: 5, dates: ['2021-08-07'], is_current_target: false },
                        { year: 2022, count: 1, dates: ['2022-04-10'], is_current_target: true },
                        { year: 2023, count: 2, dates: ['2023-01-22'], is_current_target: false },
                    ],
                },
            },
            '5': { supported: true, provider: 'binance', provider_symbol: 'BTCUSDT', candles: [{ date: '2022-04-10', time_ms: 1649548800000, open: 42000, high: 43000, low: 41800, close: 42400 }] },
        },
        repairStatus: {
            installed: true,
            can_auto_provision: false,
            media_bytes: 0,
            queued_count: 0,
            running_job: null,
            queued_jobs: [],
            recent_jobs: [{
                job_id: 'abc123',
                server: 'FivePercentOnline-Real',
                symbol: 'BTCUSD',
                years: [2022, 2023],
                status: 'done',
                phase: 'cleaned',
                result: {
                    recovered_count: 1,
                    confirmed_empty_count: 1,
                    dates: [
                        { date: '2022-04-10', m1_bars: 392, d1_bars: 1, verdict: 'recovered_m1_and_d1' },
                        { date: '2023-01-22', m1_bars: 0, d1_bars: 0, verdict: 'confirmed_empty_fresh' },
                    ],
                },
                cleanup: { removed_files: 15, remaining_files: 0 },
            }],
        },
        verdict: {
            code: 'recovered_bars', severity: 'warn', label: 'Recovered 488 MT5 bar(s)!',
            detail: 'Local cache had 392 bars, but live probe returned 488 bars on 2022-04-10. (Batch: 1 2022.hcc covers all 1 open issues in 2022.)',
            suggested_action: 'resync_year',
        },
    };
    const side = gp.renderProbeDrawerHtml(probe);
    // 1. Always 4/4 real live checks, never skipped blue `i` row or manual attach nag
    assert.match(side, /All 4\/4 checks complete/);
    assert.match(side, /Live Audit Checks \(4\/4\)/);
    assert.match(side, /Python IPC/);
    assert.doesNotMatch(side, /attach TVAsyncBridge/i);
    assert.doesNotMatch(side, /cm-pr-ic info/);
    // 2. Top-to-bottom order: Verdict BEFORE Plot BEFORE Checks BEFORE Repair
    assert.ok(side.indexOf('Recovered 488 MT5 bar(s)!') < side.indexOf('Visual Plot'));
    assert.ok(side.indexOf('Visual Plot') < side.indexOf('Live Audit Checks'));
    assert.ok(side.indexOf('Live Audit Checks') < side.indexOf('2022.hcc · Isolated Cold Repair'));
    // 3. Reconciled bar counts & downsampled intraday label
    assert.match(side, /Local Cache/);
    assert.match(side, /Live MT5 Now/);
    assert.match(side, /488/);
    assert.match(side, /Prior Repair/);
    assert.match(side, /244 shown of 488/);
    // 4. Proper singular grammar & no duplicate Compare 2022 button
    assert.match(side, /1 open issue in 2022 \(1 low bars\) — 1 re-download of 2022\.hcc covers it\./);
    assert.equal((side.match(/data-cm-part-verify="2022"/g) || []).length, 1);
    assert.match(side, /Queue Repair \(2022\.hcc\)/);
    assert.match(side, /Queue All 4 Years/);
    // 5. Prior multi-year repair dates collapsed behind <details>
    assert.match(side, /1 other date from this repair run/);
    assert.match(side, /Mark 1 Empty Valid/);
    // 6. Wrong server never leaks another broker's repair job
    const wrongSrv = gp.renderProbeDrawerHtml({ ...probe, broker: 'MT5@Deriv-Demo' });
    assert.doesNotMatch(wrongSrv, /Mark 1 Empty Valid/);
    // 7. Overlay & Single modes + EA v118 active badge when live
    const ov = gp.renderProbeDrawerHtml({ ...probe, plotMode: 'overlay' });
    assert.match(ov, /Normalized % Overlay/);
    const sg = gp.renderProbeDrawerHtml({ ...probe, plotMode: 'single' });
    assert.match(sg, /244 shown of 488/);
    const liveEa = gp.renderProbeDrawerHtml({ ...probe, steps: { ...probe.steps, '3': { ok: true, data: { m1_bars: 488, m5_bars: 98, h1_bars: 8, m1_err: 0 } } } });
    assert.match(liveEa, /EA v118 Live/);
    assert.match(liveEa, /EA v118: M1=488/);
    // 8. Plural batch note grammar
    assert.equal(
        gp._formatBatchNote({ year: 2018, hcc_file: '2018.hcc', covered_count: 5, by_kind: { ext_missing_day: 5 } }),
        '5 open issues in 2018 (5 missing day) — 1 re-download of 2018.hcc covers all 5.'
    );
});

test('detail_view renders Cancel button beside Confirm Delete (fixes ss4)', () => {
    const html = dv.renderDetailHtml(
        { key: 'MT5@X:BTCUSD::1', broker: 'MT5@X', symbol: 'BTCUSD', res: '1', barCount: 100, totalBars: 100, totalBytes: 5000, ranges: [] },
        'overview',
        { fmtIst: () => '—', fmtDur: () => '1d', fmtBarsCompact: () => '100', fmtBytes: () => '5 KB', fmtTfName: () => '1m', isBaseTF: () => true, confirmDel: true }
    );
    assert.match(html, /tv-cm-del-sel/);
    assert.match(html, /Confirm Delete/);
    assert.match(html, /tv-cm-del-cancel/);
    assert.match(html, />Cancel</);
});

test('gap_plot.js uses zero localStorage calls', () => {
    const src = fs.readFileSync(new URL('../public/features/cache_manager/gap_plot.js', import.meta.url), 'utf8');
    assert.doesNotMatch(src, /localStorage\s*\./);
});
