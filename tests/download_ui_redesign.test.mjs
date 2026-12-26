import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import dv from '../public/features/cache_manager/detail_view.js';
import pv from '../public/features/cache_manager/partitions_view.js';
import ci from '../public/features/cache_manager/chunk_inspector.js';

const baseH = {
    fmtIst: () => '2026-01-01',
    fmtDur: () => '1d',
    fmtBarsCompact: (n) => `${Math.round(n / 1000)}K`,
    fmtBytes: (b) => `${(b / 1e6).toFixed(1)} MB`,
    fmtTfName: (r) => r,
    isBaseTF: () => true,
};

test('MT5 Overview renders Single-Pass Sync & Archive with collapsed Advanced/Rare range and unique rebuild attribute', () => {
    const curYr = new Date().getUTCFullYear();
    const prevYr = curYr - 1;

    // 1) Unverified MT5 1m -> Full Sync (Inception -> Now) with data-cm-fresh-rebuild (no duplicate id)
    const unv = dv.renderDetailHtml(
        { key: 'MT5@5ERS:BTCUSD::1', broker: 'MT5@5ERS', symbol: 'BTCUSD', res: '1', barCount: 0, totalBars: 0, totalBytes: 0, ranges: [] },
        'overview',
        { ...baseH, hfMan: null }
    );
    assert.match(unv, /Single-Pass Sync &amp; Archive/);
    assert.match(unv, /Not Verified on HF/);
    assert.match(unv, /data-cm-fresh-rebuild="1"/);
    assert.doesNotMatch(unv, /id="tv-cm-fresh-rebuild"/);
    assert.match(unv, /<details[^>]*>[\s\S]*Advanced \/ Rare: Custom date range[\s\S]*tv-cm-from/);

    // 2) Partially sealed MT5 1m -> Catch Up (firstMiss -> prevYr)
    const part = dv.renderDetailHtml(
        { key: 'MT5@5ERS:BTCUSD::1', broker: 'MT5@5ERS', symbol: 'BTCUSD', res: '1', inceptionYear: 2022, barCount: 500000, totalBars: 500000, totalBytes: 8e6, ranges: [] },
        'overview',
        { ...baseH, hfMan: { inception_year: 2022, timeframes: { '1m': { '2022': { sealed: true }, [String(prevYr)]: { sealed: true } } } } }
    );
    assert.match(part, new RegExp(`Catch Up \\(2023 → ${prevYr}\\)`));
    assert.match(part, /id="tv-cm-sync-inc-full"/);

    // 3) MT5 1D shows accurate Daily pill (not 1m pill)
    const d1 = dv.renderDetailHtml(
        { key: 'MT5@5ERS:BTCUSD::D', broker: 'MT5@5ERS', symbol: 'BTCUSD', res: 'D', barCount: 1000, totalBars: 1000, totalBytes: 1e5, ranges: [] },
        'overview',
        { ...baseH, hfMan: { timeframes: { '1D': { all: { sealed: true } }, '1m': {} } } }
    );
    assert.match(d1, /1D Archived on HF/);

    // 4) MT5 5S routes straight to Backfill tab
    const s5 = dv.renderDetailHtml(
        { key: 'MT5@5ERS:BTCUSD::5S', broker: 'MT5@5ERS', symbol: 'BTCUSD', res: '5S', barCount: 1000, totalBars: 1000, totalBytes: 1e5, ranges: [] },
        'overview',
        { ...baseH, hfMan: { timeframes: { '5S': { '2026-09': { sealed: true } } } } }
    );
    assert.match(s5, /5s Archived thru 2026-09/);
    assert.match(s5, /Open 5s Backfill →/);

    // 5) Fyers retains direct Download or Update Range card (no Single-Pass MT5 wrapper)
    const fyers = dv.renderDetailHtml(
        { key: 'FYERS:NIFTY::1', broker: 'FYERS', symbol: 'NIFTY', res: '1', barCount: 1000, totalBars: 1000, totalBytes: 1e5, ranges: [] },
        'overview',
        baseH
    );
    assert.match(fyers, /Download or Update Range/);
    assert.doesNotMatch(fyers, /Advanced \/ Rare/);
});

test('Partitions toolbar shows watermark-aware sync label and hides Load Cloud on 5S', () => {
    const prevYr = new Date().getUTCFullYear() - 1;
    const html1m = pv.renderPartitionsTab(
        {
            key: 'MT5@5ERS:BTCUSD::1', broker: 'MT5@5ERS', symbol: 'BTCUSD', res: '1', policy: 'yearly', inceptionYear: 2023,
            partitions: { '2023': { state: 'sealed', bars: 100000, bytes: 1e6 } },
        },
        {
            ...baseH,
            hfMan: { timeframes: { '1m': { '2023': { sealed: true, bars: 100000, bytes: 1e6 }, [String(prevYr)]: { sealed: true, bars: 100000, bytes: 1e6 } } } },
            hfCompare: { byPartId: { '2023': { status: 'hf_match' }, [String(prevYr)]: { status: 'hf_only' } }, hfOnlyParts: [String(prevYr)] },
        }
    );
    assert.match(html1m, new RegExp(`Catch Up \\(2024 → ${prevYr}\\)`));
    assert.match(html1m, /Load Cloud \(1\)/);

    const html5s = pv.renderPartitionsTab(
        {
            key: 'MT5@5ERS:BTCUSD::5S', broker: 'MT5@5ERS', symbol: 'BTCUSD', res: '5S', policy: 'monthly_2m',
            partitions: {},
        },
        {
            ...baseH,
            hfMan: { timeframes: { '5S': { '2026-08': { sealed: true, bars: 50000, bytes: 2e6 }, '2026-09': { sealed: true, bars: 50000, bytes: 2e6 } } } },
            hfCompare: { byPartId: { '2026-08': { status: 'hf_only' }, '2026-09': { status: 'hf_only' } }, hfOnlyParts: ['2026-08', '2026-09'] },
        }
    );
    assert.doesNotMatch(html5s, /tv-cm-batch-cloud-all/);
});

test('Chunk Inspector shows 0 VPS load + backward-walk warning for MT5 5S and 1m, zero localStorage writes', () => {
    const s5Html = ci.renderChunkInspectorHtml({
        sel: { broker: 'MT5@5ERS', res: '5S' },
        pid: '2026-08',
        localPart: null,
        hfEntry: { sealed: true, bytes: 3e6, bars: 120000, file: 'a.parquet' },
        hfCmpItem: { status: 'hf_only' },
        links: { repoUrl: 'https://huggingface.co/datasets/x' },
        vpsStats: null,
        fmtBytes: baseH.fmtBytes,
        fmtBarsCompact: baseH.fmtBarsCompact,
    });
    assert.match(s5Html, /Download from Cloud \(0 VPS load\)/);
    assert.match(s5Html, /Re-pull Single \(MT5\)/);
    assert.match(s5Html, /downloads \[2026-08\.\.now\] backward/);

    const strip = ci.renderStorageStripHtml({
        sel: { broker: 'MT5@5ERS', res: '1', totalBytes: 5e6, barCount: 100000 },
        hfMan: null,
        vpsStats: { success: true, free_disk_gb: 98, hcc: { files: 14, bytes: 150e6 }, tkc: { files: 1, bytes: 200e6 }, hc_cache: { files: 4, bytes: 200e6 } },
        vpsLoading: false, invOpen: false, fmtBytes: baseH.fmtBytes, fmtBarsCompact: baseH.fmtBarsCompact,
    });
    assert.match(strip, /data-cm-vps-inv-toggle="1"/);
    assert.doesNotMatch(strip, /id="tv-cm-vps-inv-toggle"/);

    for (const rel of ['detail_view.js', 'partitions_view.js', 'chunk_inspector.js', 'fresh_rebuild.js']) {
        const src = fs.readFileSync(new URL(`../public/features/cache_manager/${rel}`, import.meta.url), 'utf8');
        assert.doesNotMatch(src, /localStorage\.setItem/, `${rel} must never write localStorage`);
    }
});
