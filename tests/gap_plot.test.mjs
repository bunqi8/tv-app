import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import gp from '../public/features/cache_manager/gap_plot.js';
import dv from '../public/features/cache_manager/detail_view.js';

test('gap_plot renders 5-step progress, verdict card & Side-by-Side / Single / Overlay SVGs', () => {
    const probe = {
        broker: 'MT5@FivePercentOnline-Real',
        symbol: 'BTCUSD',
        date: '2018-06-09',
        kind: 'ext_missing_day',
        running: false,
        currentStep: 5,
        plotMode: 'side',
        steps: {
            '1': { target_m1_bars: 0, target_d1_bars: 0, mt5_d1_candles: [{ date: '2018-06-08', time_ms: 1, open: 7600, high: 7700, low: 7500, close: 7650 }], mt5_intraday_candles: [] },
            '2': { tf_counts: { M5: 0, M15: 0, H1: 0, D1: 0 }, ticks_count: 0 },
            '3': { ok: false, status: 'service_not_running', note: 'Compiled & ready' },
            '4': {
                year: 2018, hcc_ok: true, hcc_bytes: 540000, note: 'OK — 2018.hcc intact',
                hcc_batch: {
                    year: 2018, hcc_file: '2018.hcc', covered_count: 5,
                    covered_dates: ['2018-06-09', '2018-06-10', '2018-06-16', '2018-06-17', '2018-06-23'],
                    covered_items: [{ date: '2018-06-09', kind: 'ext_missing_day', status: 'open' }],
                    batch_note: '1 re-download of 2018.hcc covers all 5 open issue(s) in 2018 (5 ext_missing_day)',
                    all_years_note: '4 .hcc year(s) cover all 13 open issue(s) (2018:5, 2021:5, 2022:1, 2023:2)',
                    years_summary: [
                        { year: 2018, count: 5, dates: ['2018-06-09'], is_current_target: true },
                        { year: 2021, count: 5, dates: ['2021-08-07'], is_current_target: false },
                        { year: 2022, count: 1, dates: ['2022-04-10'], is_current_target: false },
                        { year: 2023, count: 2, dates: ['2023-01-22'], is_current_target: false },
                    ],
                },
            },
            '5': { supported: true, provider: 'binance', provider_symbol: 'BTCUSDT', candles: [{ date: '2018-06-08', time_ms: 1, open: 7600, high: 7700, low: 7500, close: 7650 }, { date: '2018-06-09', time_ms: 2, open: 7650, high: 7710, low: 7400, close: 7490 }] },
        },
        repairStatus: {
            installed: false,
            can_auto_provision: true,
            media_bytes: 0,
            queued_count: 0,
            running_job: null,
            queued_jobs: [],
            recent_jobs: [{
                job_id: 'abc123',
                server: 'FivePercentOnline-Real',
                symbol: 'BTCUSD',
                years: [2018],
                status: 'done',
                phase: 'cleaned',
                result: {
                    recovered_count: 0,
                    confirmed_empty_count: 2,
                    dates: [
                        { date: '2018-06-09', m1_bars: 0, d1_bars: 0, verdict: 'confirmed_empty_fresh' },
                        { date: '2018-06-10', m1_bars: 0, d1_bars: 0, verdict: 'confirmed_empty_fresh' },
                    ],
                },
                cleanup: { removed_files: 15, remaining_files: 0 },
            }],
        },
        verdict: { code: 'confirmed_no_broker_data', severity: 'ok', label: 'Confirmed: No Broker Data', detail: 'All MT5 sources returned 0.', suggested_action: 'accept' },
    };
    const side = gp.renderProbeDrawerHtml(probe);
    assert.match(side, /Completed 5\/5 steps/);
    assert.match(side, /Confirmed: No Broker Data/);
    assert.match(side, /cm-plot-grid/);
    assert.match(side, /binance \(BTCUSDT\)/);
    assert.match(side, /2018\.hcc Batch Coverage \(5 open in 2018\)/);
    assert.match(side, /Compare 2018 \(1× for all 5\)/);
    assert.match(side, /Queue Repair \(2018\.hcc\)/);
    assert.match(side, /Queue All 4 Years/);
    assert.match(side, /Isolated Repair Terminal/);
    assert.match(side, /Auto-setup on first run/);
    assert.match(side, /DPAPI RAM/);
    assert.match(side, /confirmed_empty_fresh/);
    assert.match(side, /Mark 2 Empty Valid/);
    assert.match(side, /4 \.hcc year\(s\) cover all 13 open issue\(s\)/);

    const wrongSrv = gp.renderProbeDrawerHtml({ ...probe, broker: 'MT5@Deriv-Demo' });
    assert.doesNotMatch(wrongSrv, /Mark 2 Empty Valid/);

    const ov = gp.renderProbeDrawerHtml({ ...probe, plotMode: 'overlay' });
    assert.match(ov, /Normalized % Overlay/);

    const sg = gp.renderProbeDrawerHtml({ ...probe, plotMode: 'single' });
    assert.match(sg, /MT5 Daily/);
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
