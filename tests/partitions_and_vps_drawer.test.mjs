import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import pv from '../public/features/cache_manager/partitions_view.js';
import vd from '../public/features/cache_manager/vps_drawer.js';
import ls from '../public/features/cache_manager/layout_shell.js';

const d = (iso) => Date.parse(`${iso}T00:00:00Z`);

test('partitions_view renders Table, Grid, Matrix, per-year Integrity badges & batch bar', () => {
    const sel = {
        key: 'MT5@FIVEPERCENTONLINE-REAL:BTCUSD::1',
        broker: 'MT5@FivePercentOnline-Real',
        symbol: 'BTCUSD',
        res: '1',
        policy: 'yearly',
        storage: 'opfs',
        serverFirstMs: d('2021-01-01'),
        inceptionYear: 2021,
        totalBytes: 25_000_000,
        partitions: {
            '2021': { state: 'sealed', bars: 62805, bytes: 1_200_000, min_ms: d('2021-01-01'), max_ms: d('2021-12-31') },
            '2022': { state: 'sealed', bars: 397573, bytes: 6_100_000, min_ms: d('2022-01-01'), max_ms: d('2022-12-31') },
            '2024': { state: 'sealed', bars: 523565, bytes: 7_800_000, min_ms: d('2024-01-01'), max_ms: d('2024-12-31') },
        },
    };
    const hfMan = {
        inception_ms: d('2021-01-01'),
        timeframes: {
            '1D': { all: { sealed: true } },
            '1m': {
                '2021': { sealed: true, bars: 62805, bytes: 1_200_000, min_ms: d('2021-01-01'), max_ms: d('2021-12-31') },
                '2024': { sealed: true, bars: 523565, bytes: 7_800_000, min_ms: d('2024-01-01'), max_ms: d('2024-12-31') },
            },
        },
    };
    const baseH = {
        fmtBytes: (b) => `${(b / 1e6).toFixed(1)} MB`,
        fmtBarsCompact: (n) => `${Math.round(n / 1000)}K`,
        isBaseTF: () => true,
        hfMan,
        hfCompare: { byPartId: { '2021': { status: 'hf_match' }, '2024': { status: 'hf_match' }, '2022': { status: 'local_only' } }, hfOnlyParts: [] },
        hfLinks: { repoUrl: 'https://huggingface.co/datasets/x', dataDirUrl: 'https://huggingface.co/datasets/x', manifestUrl: 'https://huggingface.co/datasets/x' },
        vpsStats: { success: true, free_disk_gb: 101.6, hcc: { files: 4, bytes: 80_000_000, by_year: { '2024': 30_000_000 } }, tkc: { files: 0, bytes: 0 }, hc_cache: { files: 0, bytes: 0 } },
        anomalies: { items: [{ date: '2021-08-01', kind: 'ext_missing_day', status: 'open' }, { date: '2022-01-02', kind: 'low_bars', status: 'open' }], closures: [] },
        partSelected: new Set(['2024']),
        partView: 'table',
        partFilter: 'all',
        partSort: 'newest',
    };

    const tHtml = pv.renderPartitionsTab(sel, baseH);
    assert.match(tHtml, /cm-ptbl/);
    assert.match(tHtml, /1 open/);
    assert.match(tHtml, /1 soft/);
    assert.match(tHtml, /Evict Local \(1\)/); // 2024 is sealed + on HF -> evictable!

    const gHtml = pv.renderPartitionsTab(sel, { ...baseH, partView: 'grid' });
    assert.match(gHtml, /cm-pgrid-lg/);
    assert.match(gHtml, /cm-tdots/);

    const mHtml = pv.renderPartitionsTab(sel, { ...baseH, partView: 'matrix' });
    assert.match(mHtml, /cm-mx-cells/);
    assert.match(mHtml, /Gap Month/);
});

test('vps_drawer shows stacked disk bar, reclaimable bytes, search/sort & Inspect jump', () => {
    const html = vd.renderVpsDrawerHtml({
        vpsStats: {
            success: true,
            free_disk_gb: 101.67,
            min_free_disk_gb: 25,
            hcc: { files: 2, bytes: 60_000_000, items: [{ name: '2026.hcc', year: 2026, bytes: 30_000_000 }, { name: '2025.hcc', year: 2025, bytes: 30_000_000 }] },
            hc_cache: { files: 1, bytes: 147_000_000, items: [{ name: 'cache/M1.hc', bytes: 147_000_000 }] },
            tkc: { files: 1, bytes: 2_100_000, items: [{ name: '202612.tkc', ym: '2026-12', bytes: 2_100_000 }] },
            staged: { bytes: 38_500_000 },
            hcc_cleanup_guard: { eligible: true, watermark_year: 2025, protected_year: 2026 },
            tkc_cleanup_guard: { eligible: false },
        },
        filter: 'all',
        sortBy: 'largest',
        query: '',
        fmtBytes: (b) => `${(b / 1e6).toFixed(1)} MB`,
    });
    assert.match(html, /cm-stack-bar/);
    assert.match(html, /Clear \.hc \(147\.0 MB\)/);
    assert.match(html, /Queue Safe \.hcc \(1 · 30\.0 MB\)/);
    assert.match(html, /data-cm-part-inspect="2025"/);
    assert.match(html, /cache\/M1\.hc/);
});

test('layout_shell only applies is-entering animation on closed -> open transition (zero flicker)', () => {
    const still = ls.renderDrawerRightHtml({ open: true, animate: false, title: 'T', bodyHtml: '<div/>' });
    const enter = ls.renderDrawerRightHtml({ open: true, animate: true, title: 'T', bodyHtml: '<div/>' });
    assert.doesNotMatch(still, /is-entering/);
    assert.match(enter, /is-entering/);
});

test('vps_drawer groups files cleanly by category (.hcc/.tkc/.hc) by default with sticky headers', () => {
    const html = vd.renderVpsDrawerHtml({
        vpsStats: {
            success: true, free_disk_gb: 98,
            hcc: { files: 2, bytes: 60e6, items: [{ name: '2025.hcc', year: 2025, bytes: 30e6 }, { name: '2026.hcc', year: 2026, bytes: 30e6 }] },
            tkc: { files: 1, bytes: 200e6, items: [{ name: '202612.tkc', ym: '2026-12', bytes: 200e6 }] },
            hc_cache: { files: 1, bytes: 150e6, items: [{ name: 'cache/M1.hc', bytes: 150e6 }] },
            hcc_cleanup_guard: { eligible: true, watermark_year: 2025, protected_year: 2026 },
            tkc_cleanup_guard: { eligible: false, prev_ym_protected: '2026-11' },
        },
        fmtBytes: (b) => `${(b / 1e6).toFixed(0)} MB`,
    });
    assert.match(html, /Raw History \(\.hcc\)/);
    assert.match(html, /Tick Files \(\.tkc\)/);
    assert.match(html, /Derived Cache \(\.hc\)/);
    assert.ok(html.indexOf('2026.hcc') < html.indexOf('2025.hcc'), '.hcc should sort newest first inside its group');
    assert.match(html, /value="grouped" selected/);
});

test('new modules use zero localStorage calls', () => {
    for (const rel of ['../public/features/cache_manager/partitions_view.js', '../public/features/cache_manager/vps_drawer.js', '../public/features/cache_manager/layout_shell.js']) {
        const src = fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
        assert.doesNotMatch(src, /localStorage\s*\./);
    }
});
