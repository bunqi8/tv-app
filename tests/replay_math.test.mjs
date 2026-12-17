import test from 'node:test';
import assert from 'node:assert/strict';
import replayMath from '../public/features/replay/math.js';

const {
    DEFAULT_HOLD_BACK_BPS,
    DEFAULT_HOLD_FWD_BPS,
    MIN_HOLD_BPS,
    MAX_HOLD_BPS,
    sanitizeHoldMaxBps,
    calcStepHoldPaceRate,
    calcStepHoldIntervalMs,
    speedValToSliderPos,
    sliderPosToSpeedVal,
    formatSpeedMeta,
    resolutionToSec,
    resolutionLabel,
    bucketStartMs,
    fmtIstClock,
    parseIstIsoToSec,
    formatCompactBarPace,
    escHtml
} = replayMath;

test('Hold speed defaults and clamping (initial Back=10, Fwd=25)', () => {
    assert.equal(DEFAULT_HOLD_BACK_BPS, 10);
    assert.equal(DEFAULT_HOLD_FWD_BPS, 25);
    assert.equal(sanitizeHoldMaxBps(undefined, 10), 10);
    assert.equal(sanitizeHoldMaxBps('bad', 25), 25);
    assert.equal(sanitizeHoldMaxBps(-5, 10), 10);
    assert.equal(sanitizeHoldMaxBps(0.2, 25), MIN_HOLD_BPS);
    assert.equal(sanitizeHoldMaxBps(999, 25), MAX_HOLD_BPS);
    assert.equal(sanitizeHoldMaxBps(42.6, 10), 43);
});

test('Gradual hold pace curve starts at 1 b/s and reaches configured max', () => {
    assert.equal(calcStepHoldPaceRate('fwd', 0), 1);
    assert.equal(calcStepHoldPaceRate('back', 0), 1);
    const fwdMid = calcStepHoldPaceRate('fwd', 2750);
    const backMid = calcStepHoldPaceRate('back', 2750);
    assert.ok(fwdMid > 1 && fwdMid < 25, `fwdMid=${fwdMid}`);
    assert.ok(backMid > 1 && backMid < 10, `backMid=${backMid}`);
    assert.equal(calcStepHoldPaceRate('fwd', 6000), 25);
    assert.equal(calcStepHoldPaceRate('back', 6000), 10);
    assert.equal(calcStepHoldIntervalMs('fwd', 6000), 40);
    assert.equal(calcStepHoldIntervalMs('back', 6000), 100);

    // Custom global defaults override cleanly
    const custom = { backMaxBps: 50, fwdMaxBps: 100 };
    assert.equal(calcStepHoldPaceRate('back', 6000, custom), 50);
    assert.equal(calcStepHoldPaceRate('fwd', 6000, custom), 100);
    assert.equal(calcStepHoldIntervalMs('back', 6000, custom), 20);
    assert.equal(calcStepHoldIntervalMs('fwd', 6000, custom), 10);
});

test('Speed slider log mapping & labels', () => {
    const bounds = { minRateX: 0.1, maxRateX: 250 };
    assert.equal(speedValToSliderPos(0.1, bounds), 0);
    assert.equal(speedValToSliderPos(250, bounds), 1000);
    assert.equal(sliderPosToSpeedVal(0, bounds), 0.1);
    assert.equal(sliderPosToSpeedVal(1000, bounds), 250);
    assert.equal(formatSpeedMeta(10).label, '10x');
    assert.equal(formatSpeedMeta(0.5).label, '0.5x');
    assert.equal(formatSpeedMeta(17).label, '17x');
});

test('Resolution parsing, IST formatting & escaping', () => {
    assert.equal(resolutionToSec('1S'), 1);
    assert.equal(resolutionToSec('15'), 900);
    assert.equal(resolutionToSec('60'), 3600);
    assert.equal(resolutionToSec('D'), 86400);
    assert.equal(resolutionLabel('60'), '1h');
    assert.equal(resolutionLabel('5S'), '5s');

    const baseMs = Date.UTC(2026, 0, 15, 9, 17, 30);
    assert.equal(bucketStartMs(baseMs, '5', 0), Date.UTC(2026, 0, 15, 9, 15, 0));

    const iso = '2026-01-15T09:15';
    const sec = parseIstIsoToSec(iso);
    assert.equal(fmtIstClock(sec * 1000, false), '2026-01-15 09:15 IST');
    assert.equal(formatCompactBarPace(0.04, true), '25 bars/s');
    assert.equal(formatCompactBarPace(2, false), '2s');
    assert.equal(escHtml('<a "b">\''), '&lt;a &quot;b&quot;&gt;&#39;');
});
