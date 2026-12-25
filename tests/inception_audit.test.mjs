import test from 'node:test';
import assert from 'node:assert/strict';
import auditApi from '../public/features/cache_manager/inception_audit.js';

const { computeInceptionAudit, renderInceptionCardHtml } = auditApi;

const d = (iso) => Date.parse(`${iso}T00:00:00Z`);

test('aligned 1m inception across server, VPS, HF, and OPFS yields zero warnings', () => {
    const res = computeInceptionAudit({
        sel: {
            broker: 'MT5@FivePercentOnline-Real',
            symbol: 'BTCUSD',
            res: '1',
            storage: 'opfs',
            serverFirstMs: d('2013-11-15'),
            inceptionSource: '1D server anchor',
            partitions: { '2013': { min_ms: d('2013-11-15'), bars: 48 } },
        },
        dailyFirstMs: d('2013-11-15'),
        hfMan: { inception_ms: d('2013-11-15'), timeframes: { '1m': { '2013': { min_ms: d('2013-11-15'), sealed: true } } } },
        vpsStats: { success: true, inception: { m1_min_ms: d('2013-11-16'), hcc_min_year: 2013 } },
    });
    assert.equal(res.hasMismatch, false);
    assert.equal(res.items.length, 4);
    assert.match(res.summaryPill, /15 Nov 2013/);
    const html = renderInceptionCardHtml(res);
    assert.match(html, /All aligned/);
    assert.doesNotMatch(html, /Inception mismatch/);
});

test('flags warning when Browser Cache, HF, or Local VPS starts > 3 days later than Server', () => {
    const res = computeInceptionAudit({
        sel: {
            broker: 'MT5@FivePercentOnline-Real',
            symbol: 'XAUUSD',
            res: '1',
            storage: 'opfs',
            serverFirstMs: d('2004-06-11'),
            partitions: { '2010': { min_ms: d('2010-01-04'), bars: 330000 } },
        },
        dailyFirstMs: d('2004-06-11'),
        hfMan: { inception_ms: d('2004-06-11'), timeframes: { '1m': { '2006': { min_ms: d('2006-01-03'), sealed: true } } } },
        vpsStats: { success: true, inception: { m1_min_ms: d('2004-06-11'), hcc_min_year: 2004 } },
    });
    assert.equal(res.hasMismatch, true);
    assert.equal(res.diffs.length, 2);
    assert.ok(res.diffs.some((x) => x.id === 'hf'));
    assert.ok(res.diffs.some((x) => x.id === 'cache'));
    assert.equal(res.items.find((x) => x.id === 'vps').warn, false);
    const html = renderInceptionCardHtml(res);
    assert.match(html, /Inception mismatch detected/);
    assert.match(html, /HF Cloud Archive/);
    assert.match(html, /Browser Cache/);
});

test('5s rolling window does not falsely warn against 1D server anchor', () => {
    const res = computeInceptionAudit({
        sel: {
            broker: 'MT5@FivePercentOnline-Real',
            symbol: 'BTCUSD',
            res: '5S',
            storage: 'opfs',
            serverFirstMs: 0,
            partitions: { '2026-11': { min_ms: d('2026-11-01'), bars: 500000 } },
        },
        dailyFirstMs: d('2013-11-15'),
        hfMan: { inception_ms: d('2013-11-15'), timeframes: { '5S': { '2026-11': { min_ms: d('2026-11-01'), sealed: true } } } },
        vpsStats: { success: true, inception: { s5_min_ms: d('2026-11-01') }, tkc: { by_month: { '2026-11': 1024 } } },
    });
    assert.equal(res.hasMismatch, false);
    assert.match(res.anchorNote, /15 Nov 2013/);
});

test('Fyers omits MT5 VPS and HF columns cleanly', () => {
    const res = computeInceptionAudit({
        sel: {
            broker: 'FYERS',
            symbol: 'NSE:NIFTY50-INDEX',
            res: 'D',
            storage: 'opfs',
            spanStartSec: Math.floor(d('2015-01-01') / 1000),
            isEndReached: true,
        },
    });
    assert.deepEqual(res.items.map((x) => x.id), ['server', 'cache']);
    assert.equal(res.hasMismatch, false);
});

test('inception_audit.js and layout_shell.js use zero localStorage calls', async () => {
    const fs = await import('node:fs');
    for (const rel of ['../public/features/cache_manager/inception_audit.js', '../public/features/cache_manager/layout_shell.js']) {
        const src = fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
        assert.doesNotMatch(src, /localStorage\s*\./);
    }
});
