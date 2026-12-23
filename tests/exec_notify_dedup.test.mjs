import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadDraftNotifyHarness(initialNow = 1798046514000) {
    let now = initialNow;
    let beeps = 0;
    let synthTones = 0;
    const toasts = [];
    const logs = [];
    function TradeUI() {}
    TradeUI.prototype.playExecutionSound = function () { beeps += 1; };
    TradeUI.prototype.logActivity = function (title, details) { logs.push({ title, details }); };
    const uiInst = new TradeUI();
    uiInst.settings = { soundEnabled: true };

    const sb = {
        window: null,
        console,
        Date: class MockDate extends Date { static now() { return now; } },
        AudioContext: class MockAudioCtx {
            constructor() { this.currentTime = 0; this.state = 'running'; this.destination = {}; }
            createOscillator() { return { type: '', frequency: { setValueAtTime() {} }, connect() {}, start() { synthTones += 1; }, stop() {} }; }
            createGain() { return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
        },
        setTimeout: () => 0,
        clearTimeout: () => {},
        document: { hidden: false, querySelector: () => null, createElement: () => ({ setAttribute() {}, querySelector: () => null, appendChild() {}, insertBefore() {} }) },
        localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
        TVNotify: { show: (opts) => { toasts.push(opts); return `n_${toasts.length}`; } },
        FyersAPI: { showToast: (msg, type, dur, extra = {}) => sb.TVNotify.show({ message: msg, type, durationMs: dur, ...extra }) },
        TradeUI,
        TradeUIInstance: uiInst,
    };
    sb.window = sb;
    const src = fs.readFileSync(path.join(ROOT, 'public/features/draft_order_modes.js'), 'utf8');
    // Extract and run installOrderNotificationUpgrade directly inside VM with clean hooks
    const m = src.match(/function installOrderNotificationUpgrade\(attempt = 0\) \{[\s\S]*?\n    \}\n/);
    assert.ok(m, 'installOrderNotificationUpgrade must exist');
    sb.TVDraftOrderModes = {};
    vm.runInNewContext(`${m[0]}; installOrderNotificationUpgrade(0);`, sb);
    return {
        sb, uiInst, toasts, logs,
        getBeeps: () => beeps,
        getSynthTones: () => synthTones,
        advanceMs: (ms) => { now += ms; },
        setHidden: (h) => { sb.document.hidden = h; },
    };
}

test('single order produces exactly 1 beep and 1 toast even when reconciled fill arrives 6.65s after WS opened', () => {
    const h = loadDraftNotifyHarness();
    // 1. WS Position Opened arrives at t=0
    h.sb.TVNotify.show({ type: 'success', groupKey: 'trade:654703982', message: 'Position Opened: SELL 0.01 XAUUSD @ 3599.33 (#654703982)' });
    assert.equal(h.toasts.length, 1);
    assert.equal(h.getBeeps(), 1);

    // 2. 6.65s later: TradeUI _handleQuickOrderResponse plays sound with ticketKey, logs 1-Click Fill, and calls showToast
    h.advanceMs(6650);
    h.uiInst.playExecutionSound('654703982:executed');
    h.uiInst.logActivity('1-Click Fill', '✓ [MetaTrader 5] 1-Click SELL 0.01 THE 5%ERS:XAUUSD verified open @ 3,599.330 (#654703982)');
    h.sb.FyersAPI.showToast('✓ [MetaTrader 5] 1-Click SELL 0.01 THE 5%ERS:XAUUSD verified open @ 3,599.330 (#654703982)', 'success', 5500, { groupKey: 'trade:654703982' });

    assert.equal(h.toasts.length, 1, 'duplicate toast for same ticket within 60s must be suppressed');
    assert.equal(h.getBeeps(), 1, 'duplicate beep for same ticket/burst must be suppressed');
    assert.equal(h.logs.length, 1, 'activity log must still record 1-Click Fill');
});

test('hidden background tab plays 0 beeps; distinct tickets and close lifecycle both alert cleanly', () => {
    const h = loadDraftNotifyHarness();
    h.setHidden(true);
    h.sb.TVNotify.show({ type: 'success', groupKey: 'trade:111001', message: 'Position Opened: BUY 0.01 XAUUSD @ 3590 (#111001)' });
    assert.equal(h.toasts.length, 1);
    assert.equal(h.getBeeps(), 0, 'hidden tab must never play audio');

    h.setHidden(false);
    h.advanceMs(1200);
    h.sb.TVNotify.show({ type: 'success', groupKey: 'trade:111002', message: 'Position Opened: BUY 0.01 XAUUSD @ 3591 (#111002)' });
    assert.equal(h.toasts.length, 2, 'second distinct ticket must notify');
    assert.equal(h.getBeeps(), 1);

    h.advanceMs(1500);
    h.sb.TVNotify.show({ type: 'warning', groupKey: 'trade:111002', message: 'Position Closed: BUY 0.01 XAUUSD +$2.00 (#111002)' });
    assert.equal(h.toasts.length, 3, 'close event for same ticket must notify');
    assert.equal(h.getBeeps(), 1, 'open sound ran once');
    assert.equal(h.getSynthTones(), 2, 'close event must play 2-note descending close beep');
});

test('real-browser wrapper where TradeUI.prototype is undefined still plays exactly 1 beep (no self-suppression)', () => {
    let now = 1798046514000, beeps = 0;
    const toasts = [];
    class RealTradeUI { playExecutionSound() { beeps += 1; } logActivity() {} }
    const uiInst = new RealTradeUI();
    uiInst.settings = { soundEnabled: true };
    const sb = {
        window: null, console,
        Date: class MockDate extends Date { static now() { return now; } },
        setTimeout: () => 0, clearTimeout: () => {},
        document: { hidden: false, querySelector: () => null, createElement: () => ({ setAttribute() {}, querySelector: () => null, appendChild() {}, insertBefore() {} }) },
        localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
        TVNotify: { show: (opts) => { toasts.push(opts); return `n_${toasts.length}`; } },
        FyersAPI: { showToast: (msg, type, dur, extra = {}) => sb.TVNotify.show({ message: msg, type, durationMs: dur, ...extra }) },
        TradeUI: { name: 'wrapper-without-prototype' },
        TradeUIInstance: uiInst,
        TVDraftOrderModes: {},
    };
    sb.window = sb;
    const src = fs.readFileSync(path.join(ROOT, 'public/features/draft_order_modes.js'), 'utf8');
    const m = src.match(/function installOrderNotificationUpgrade\(attempt = 0\) \{[\s\S]*?\n    \}\n/);
    vm.runInNewContext(`${m[0]}; installOrderNotificationUpgrade(0);`, sb);

    sb.TVNotify.show({ type: 'success', groupKey: 'trade:555666', message: 'Position Opened: BUY 0.01 XAUUSD @ 3600 (#555666)' });
    assert.equal(beeps, 1, 'first notification must actually play 1 beep');
    now += 6500;
    uiInst.playExecutionSound('555666:executed');
    sb.TVNotify.show({ type: 'success', groupKey: 'trade:555666', message: '1-Click Fill: BUY 0.01 XAUUSD verified open (#555666)' });
    assert.equal(beeps, 1, 'reconciled follow-up must NOT beep again');
    assert.equal(toasts.length, 1, 'reconciled follow-up must NOT duplicate toast');
});
