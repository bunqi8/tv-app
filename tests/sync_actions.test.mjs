import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import sa from '../public/features/cache_manager/sync_actions.js';
import ci from '../public/features/cache_manager/chunk_inspector.js';
import frb from '../public/features/cache_manager/fresh_rebuild.js';

test('sync_actions estimates match measured MT5 benchmarks and cold-catchup routing threshold', () => {
    const btc5s = sa.estimateColdDownload({ symbol: 'BTCUSD', mode: '5s', count: 6 });
    assert.equal(btc5s.ext, '.tkc');
    assert.ok(btc5s.estMb >= 1800 && btc5s.parquet5sMb < 40);
    assert.match(sa.formatEstimateText(btc5s), /Est\. ~.*GB \.tkc .*5s Parquet on HF/);

    const eur5s = sa.estimateColdDownload({ symbol: 'EURUSD', mode: '5s', count: 2 });
    assert.ok(eur5s.estMb < sa.estimateColdDownload({ symbol: 'XAUUSD', mode: '5s', count: 2 }).estMb);

    const m1 = sa.estimateColdDownload({ symbol: 'BTCUSD', mode: '1m', count: 10 });
    assert.equal(m1.ext, '.hcc');
    assert.equal(m1.unit, 'yr');

    assert.equal(sa.shouldRouteColdCatchup([2025]), false);
    assert.equal(sa.shouldRouteColdCatchup([2024, 2025]), true);
});

test('chunk_inspector fixes active-year wording and displays Step 2 5s estimate', () => {
    const curYr = String(new Date().getUTCFullYear());
    const activeHtml = ci.renderChunkInspectorHtml({
        sel: { broker: 'MT5@5ERS', res: '1' },
        pid: curYr,
        localPart: { state: 'open', bytes: 7e6, bars: 500000 },
        hfEntry: null, hfCmpItem: null, links: {}, vpsStats: null,
        fmtBytes: (b) => `${(b / 1e6).toFixed(1)} MB`,
        fmtBarsCompact: (n) => `${Math.round(n / 1000)}K`,
    });
    assert.match(activeHtml, /Pulling this active year uses isolated C:\\MT5_Repair/);
    assert.match(sa.formatTickCautionText('BTCUSD', '2026-06'), /Caution: MT5 downloads \[2026-06\.\.now\] ticks backward.*50\+ GB/);

    const wf5 = ci.render5sWorkflowHtml({
        defaultYm: '2026-06', dryInfo: { todo_months: ['2026-06', '2026-07'], prev_ym_protected: '2026-11' },
        vpsStats: null, skipHfHtml: '', hasKeys: false,
        fmtBytes: (b) => `${b} B`, symbol: 'BTCUSD',
    });
    assert.match(wf5, /Est\. ~680 MB \.tkc/);
});

test('fresh_rebuild confirmation card shows benchmark estimate and sync_actions uses zero localStorage', () => {
    const sel = { key: 'MT5@5ERS:BTCUSD::5S', broker: 'MT5@5ERS', symbol: 'BTCUSD', res: '5S' };
    frb.openConfirm(sel, '5s', { defaultYm: '2026-06' });
    const html = frb.renderPanelHtml(sel);
    assert.match(html, /Est\. ~.*GB \.tkc|Est\. ~.*MB \.tkc/);

    const src = fs.readFileSync(new URL('../public/features/cache_manager/sync_actions.js', import.meta.url), 'utf8');
    assert.doesNotMatch(src, /localStorage\s*\./);
});
