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
