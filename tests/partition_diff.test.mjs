import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PD = require('../public/features/tv_bar_cache/partition_diff.js');
const DR = require('../public/features/cache_manager/diff_review_ui.js');

const readRel = (rel) => fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

test('TVPartitionDiff classifies identical, additive_only, and has_conflicts accurately', () => {
    const base = [
        { time: 1000, open: 10, high: 12, low: 9, close: 11, volume: 100 },
        { time: 2000, open: 11, high: 13, low: 10, close: 12, volume: 120 },
    ];
    const same = PD.diffBarArrays(base, base.map((b) => ({ ...b })));
    assert.equal(same.status, 'identical');
    assert.equal(same.added, 0);
    assert.equal(same.removed, 0);
    assert.equal(same.updated, 0);
    assert.equal(same.same, 2);

    const addOnly = PD.diffBarArrays(base, [
        ...base,
        { time: 3000, open: 12, high: 14, low: 11, close: 13, volume: 90 },
        { time: 3000, open: 12, high: 14, low: 11, close: 13, volume: 90 }, // duplicate ignored
    ]);
    assert.equal(addOnly.status, 'additive_only');
    assert.equal(addOnly.added, 1);
    assert.equal(addOnly.removed, 0);
    assert.equal(addOnly.updated, 0);

    const merged = PD.mergeBarsAddOnly(
        base,
        [{ time: 500, open: 9, high: 10, low: 8, close: 9.5, volume: 50 }, { time: 1000, open: 99, high: 99, low: 99, close: 99, volume: 99 }, { time: 3000, open: 12, high: 14, low: 11, close: 13, volume: 90 }]
    );
    assert.deepEqual(merged.map((b) => b.time), [500, 1000, 2000, 3000]);
    assert.equal(merged[1].close, 11, 'mergeBarsAddOnly must preserve existing local bar untouched');

    const conflict = PD.diffBarArrays(base, [
        { time: 1000, open: 10, high: 12, low: 9, close: 11.5, volume: 100 }, // edited close
        { time: 3000, open: 12, high: 14, low: 11, close: 13, volume: 90 },   // added (2000 removed)
    ]);
    assert.equal(conflict.status, 'has_conflicts');
    assert.equal(conflict.updated, 1);
    assert.equal(conflict.removed, 1);
    assert.equal(conflict.added, 1);
    assert.equal(conflict.samples.length, 3);
});

test('TVPartitionDiff caps sample diff rows at MAX_SAMPLES for O(1) memory', () => {
    const oldB = Array.from({ length: 40 }, (_, i) => ({ time: (i + 1) * 60000, open: 1, high: 2, low: 1, close: 1.5, volume: 10 }));
    const newB = oldB.map((b) => ({ ...b, close: 2.0 }));
    const d = PD.diffBarArrays(oldB, newB);
    assert.equal(d.updated, 40);
    assert.equal(d.samples.length, PD.MAX_SAMPLES);
});

test('TVCacheDiffReviewUI defaults conflicts to Discard / Keep Existing with clear review actions', () => {
    const html = DR.renderPanelHtml({
        symbol: 'BTCUSD',
        expandedId: '2024',
        results: [
            { partId: '2025', status: 'identical', added: 0, removed: 0, updated: 0 },
            { partId: '2026', status: 'additive_only', added: 120, removed: 0, updated: 0 },
            {
                partId: '2024', status: 'has_conflicts', added: 5, removed: 1, updated: 3,
                samples: [{ kind: 'updated', time: Date.UTC(2024, 5, 1, 10, 0), oldB: { open: 1, high: 2, low: 1, close: 1.5 }, newB: { open: 1, high: 2, low: 1, close: 1.8 } }],
            },
        ],
    });
    assert.ok(html.includes('Identical · ') && html.includes('kept unchanged'));
    assert.ok(html.includes('+120 added · 0 unchanged (sorted)'));
    assert.ok(html.includes('Keep All Existing (Discard 1)'));
    assert.ok(html.includes('data-diff-act="discard"') && html.includes('data-diff-act="add_only"') && html.includes('data-diff-act="apply_new"'));
    assert.ok(html.includes('O:1') && html.includes('C:1.5') && html.includes('C:1.8') && html.includes('cm-df-chg'));
    const doneHtml = DR.renderPanelHtml({ symbol: 'BTCUSD', results: [{ partId: '2026', status: 'has_conflicts', resolved: 'discarded', same: 507525, updated: 1, removed: 0, added: 35 }] });
    assert.ok(doneHtml.includes('All 1 checked partition(s) verified and reviewed.'), 'resolved conflict must not report "All 0 checked"');
    assert.ok(doneHtml.includes('Kept 507,526 unchanged · discarded 1 edited, +35 added'));
    const appliedTxt = DR.formatResolvedSummary({ resolved: 'applied', same: 507525, updated: 1, added: 2, removed: 0, newCount: 507528 });
    assert.equal(appliedTxt, 'Applied · 1 edited · +2 added · 507,525 unchanged (507,528 total)');
    const addOnlyTxt = DR.formatResolvedSummary({ resolved: 'added_only', same: 507525, updated: 1, added: 2, removed: 0, newCount: 507528 });
    assert.equal(addOnlyTxt, 'Added +2 new · 507,526 kept unchanged (1 edited skipped)');
    const big = PD.diffBarArrays(
        Array.from({ length: 80 }, (_, i) => ({ time: Date.UTC(2026, 5, 1) + i * 60000, open: 10, high: 12, low: 9, close: 10, volume: 1 })),
        Array.from({ length: 80 }, (_, i) => ({ time: Date.UTC(2026, 5, 1) + i * 60000, open: 10, high: 12, low: 9, close: 11, volume: 1 })),
    );
    assert.equal(big.dayBreakdown.length, 1);
    assert.equal(big.dayBreakdown[0].updated, 80);
    assert.equal(big.maxCloseDelta, 1);
    const bigHtml = DR.renderPanelHtml({ symbol: 'BTCUSD', expandedId: '2026', results: [{ partId: '2026', ...big, pageRows: big.samples }] });
    assert.ok(bigHtml.includes('Top days:') && bigHtml.includes('Showing 1–25 of 80') && bigHtml.includes('cm-df-tbl'));
});

test('Saved Data enforces strict 3-TF downloads, clarifies ~15m/~1h/~1D spacing, and wires full diff compare', () => {
    const uiSrc = readRel('public/features/cache_manager/ui.js');
    const detSrc = readRel('public/features/cache_manager/detail_view.js');
    const pvSrc = readRel('public/features/cache_manager/partitions_view.js');
    const pdSrc = readRel('public/features/tv_bar_cache/partition_diff.js');
    assert.ok(uiSrc.includes('if (!isBaseTF(res))'), 'fetchRangeForSeries must refuse derived timeframes');
    assert.ok(pvSrc.includes('tv-cm-diff-full') && uiSrc.includes('runDiffVerify') && uiSrc.includes('clearDiffReview'), 'Saved Data must wire full/year diff verify and discard cleanup');
    assert.ok(pvSrc.includes('isCoarse') && pvSrc.includes('~${r.resLbl}'), 'partitions_view must label coarse broker M1 spacing as ~15m/~1h/~1D');
    assert.ok(!detSrc.includes('Auto-clean in ${lbl}'), 'Retention card must not truncate with "Auto-clean in 6d 23..."');
    assert.ok(uiSrc.includes('else if (out.warn)') && uiSrc.includes('clearDiffReview, parseCacheKey'), 'ui.js must show amber warning banner on conflicts and export clearDiffReview');
    const hubTabsSrc = readRel('public/features/cache_manager/dt_hub_tabs.js');
    assert.ok(hubTabsSrc.includes('clearDiffReview'), 'Closing Dataset Timing modal must discard staged diff buffers');
    assert.equal(/localStorage\.setItem/.test(pdSrc), false, 'partition_diff must never write localStorage');
});

test('Saved Data isBaseTF strictly accepts 5S, 1m, 1D only and refuses 1S, 1T, and derived timeframes', () => {
    const win = {};
    const fn = new Function('window', readRel('public/features/cache_manager/ui.js'));
    fn(win);
    const { isBaseTF } = win.TVCacheManagerUI;
    for (const ok of ['1', '1m', 'D', '1D', '5S', '5s']) assert.equal(isBaseTF(ok), true, `expected ${ok} to be allowed`);
    for (const bad of ['1S', '10S', '1T', '3', '5', '15', '30', '60', '240', 'W', '1W', '1M']) assert.equal(isBaseTF(bad), false, `expected ${bad} to be refused`);
});
