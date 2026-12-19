import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PA = require('../public/features/indicator_strategy/parity_audit.js');
const TM = require('../public/features/indicator_strategy/tester_math.js');

test('compareSignals detects exact 100% match across overlapping window and ignores headless history outside chart window', () => {
    const t0 = Date.UTC(2026, 11, 18, 0, 0, 0);
    const chart = [
        { time: t0, action: 'BUY', price: 45000 },
        { time: t0 + 300000, action: 'CLOSE', price: 45100 },
    ];
    const headless = [
        { time: t0 - 86400000 * 30, action: 'SELL', price: 40000 }, // outside chart overlap
        { time: t0, action: 'BUY', price: 45000 },
        { time: t0 + 300000, action: 'CLOSE', price: 45100 },
    ];
    const p = PA.compareSignals(chart, headless);
    assert.equal(p.status, 'match');
    assert.equal(p.matched, 2);
    assert.equal(p.overlapChart, 2);
    assert.equal(p.overlapHeadless, 2);
    assert.equal(p.matchPct, 100);
});

test('compareSignals flags chart-only, headless-only, and price drifts with samples', () => {
    const t0 = Date.UTC(2026, 11, 18, 0, 0, 0);
    const chart = [
        { time: t0, action: 'BUY', price: 45000 },
        { time: t0 + 300000, action: 'CLOSE', price: 45100 },
        { time: t0 + 600000, action: 'SELL', price: 45200 },
    ];
    const headless = [
        { time: t0, action: 'BUY', price: 45000 },
        { time: t0 + 300000, action: 'CLOSE', price: 45250 }, // price diff
        { time: t0 + 450000, action: 'BUY', price: 45150 },   // headless only
    ];
    const p = PA.compareSignals(chart, headless);
    assert.equal(p.status, 'drift');
    assert.equal(p.missingInHeadless, 1);
    assert.equal(p.extraInHeadless, 1);
    assert.equal(p.priceDiffs, 1);
    assert.ok(p.samples.length === 3);
});

test('computeStrategyInsights calculates avg hold, L/S win rates, max DD duration, and warmup alignment', () => {
    const t0 = Date.UTC(2026, 0, 10, 0, 0, 0);
    const sim = {
        closedChains: [
            { direction: 'LONG', startTime: t0, endTime: t0 + 3600000, netPnL: 10 },
            { direction: 'LONG', startTime: t0 + 7200000, endTime: t0 + 14400000, netPnL: -5 },
            { direction: 'SHORT', startTime: t0 + 86400000, endTime: t0 + 90000000, netPnL: 15 },
        ],
        equitySeries: [
            { time: t0, equity: 100 },
            { time: t0 + 3600000, equity: 110 },
            { time: t0 + 14400000, equity: 105 },
            { time: t0 + 90000000, equity: 120 },
        ],
    };
    const ins = PA.computeStrategyInsights(sim, { startMs: Date.UTC(2026, 0, 1, 0, 0, 0), endMs: t0 + 90000000, barsCount: 5000 });
    assert.equal(ins.totalChains, 3);
    assert.equal(ins.longCount, 2);
    assert.equal(ins.longWinRate, 50);
    assert.equal(ins.shortWinRate, 100);
    assert.equal(ins.expectancy, 6.67);
    assert.equal(ins.idleWarmupDays, 9);
    assert.equal(ins.maxDdDurationMs, 90000000 - 3600000);
});

test('resolveDateWindow handles 200,000+ signal timestamps without stack overflow', () => {
    const big = new Array(200000);
    const t0 = Date.UTC(2012, 0, 1, 0, 0, 0);
    for (let i = 0; i < big.length; i++) big[i] = t0 + i * 300000;
    const win = TM.resolveDateWindow('default', '', '', true, big);
    assert.equal(win.startMs, t0);
    const win1y = TM.resolveDateWindow('1Y', '', '', false, big);
    assert.ok(win1y.startMs > win.startMs);
});

test('tester_bridge patches checkStrategyPresence so legacy instances.size === 0 never destroys live signals() studies', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const src = fs.readFileSync(path.resolve('public/features/indicator_strategy/tester_bridge.js'), 'utf8');
    assert.ok(src.includes('function patchStrategyTesterPresence()'), 'must wrap StrategyTesterUI.checkStrategyPresence');
    assert.ok(src.includes('if (_signalBuffers.size > 0) return;'), 'must skip legacy destroyAll when bridge-managed study is active');
});
