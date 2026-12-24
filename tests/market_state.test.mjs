import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadEnv({ mt5Connected = true } = {}) {
    let lsWrites = 0;
    const events = [];
    const ctx = {
        console, Math, Number, String, Boolean, Array, Object, Set, Map, Date, RegExp, Intl,
        setInterval: () => 1, clearInterval: () => {}, setTimeout: () => 1,
        CustomEvent: class CustomEvent { constructor(type, opts = {}) { this.type = type; this.detail = opts.detail; } },
        dispatchEvent: (ev) => events.push(ev),
        localStorage: { setItem: () => { lsWrites++; }, getItem: () => null },
        MT5API: { isConnected: mt5Connected, getActiveEndpoint: () => ({ status: mt5Connected ? 'online' : 'offline' }) },
    };
    ctx.window = ctx;
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(path.join(REPO, 'public/features/market_state.js'), 'utf8'), ctx, { filename: 'market_state.js' });
    vm.runInContext(fs.readFileSync(path.join(REPO, 'public/features/market_closed_badge.js'), 'utf8'), ctx, { filename: 'market_closed_badge.js' });
    return { ctx, ms: ctx.TVMarketState, badge: ctx.TVMarketClosedBadge, events, getLsWrites: () => lsWrites };
}

test('MT5 Christmas Eve early close mismatch reports Paused + TradingView correction + endofday', () => {
    const { ms, badge, events, getLsWrites } = loadEnv();
    const closeMs = Date.UTC(2026, 11, 24, 18, 45, 0); // 00:15 IST
    const nowMs = closeMs + 11 * 60_000;
    ms.recordMt5State('THE 5%ERS:XAUUSD', {
        broker_tick_ms: closeMs,
        market_open: false,
        official_market_open: true,
        market_state: {
            state: 'closed',
            official_open: true,
            live_open: false,
            mismatch: true,
            reason: 'Early close / paused — last tick 18:45 UTC (server active)',
            broker_tick_ms: closeMs,
            server_now_ms: nowMs,
            tick_age_sec: 660,
            peer_live: true,
            session: '2305-2150:23456',
            correction: '2305F1-1845:20261224',
        },
    });
    const res = ms.resolve('THE 5%ERS:XAUUSD', { isOpen: true, session: '2305-2150:23456', timezone: 'Etc/UTC' }, { nowMs });
    assert.equal(res.state, 'closed');
    assert.equal(res.officialOpen, true);
    assert.equal(res.isOpen, false);
    assert.equal(res.mismatch, true);
    assert.equal(ms.getTvDataStatus('THE 5%ERS:XAUUSD'), 'endofday');
    assert.equal(ms.getTvCorrections('THE 5%ERS:XAUUSD'), '2305F1-1845:20261224');

    const ui = badge.buildStatusContent('THE 5%ERS:XAUUSD', { isOpen: true, session: '2305-2150:23456', timezone: 'Etc/UTC' }, nowMs, 'Asia/Kolkata');
    assert.equal(ui.label, 'Paused · 00:15');
    assert.equal(ui.dotColor, '#f59e0b');
    assert.match(ui.officialLabel, /^Open/);
    assert.match(ui.liveLabel, /00:15 IST · 11m ago/);
    assert.match(ui.mismatchNote, /Official schedule says Open.*00:15/i);
    assert.equal(ui.correction, '2305F1-1845:20261224');

    // Recovery back to live emits event and clears correction.
    ms.recordMt5State('THE 5%ERS:XAUUSD', {
        market_open: true,
        market_state: { state: 'live', official_open: true, live_open: true, mismatch: false, broker_tick_ms: nowMs, server_now_ms: nowMs, tick_age_sec: 1 },
    });
    assert.equal(events.length, 1);
    assert.equal(ms.getTvDataStatus('THE 5%ERS:XAUUSD'), 'streaming');
    assert.equal(ms.getTvCorrections('THE 5%ERS:XAUUSD'), '');
    assert.equal(getLsWrites(), 0);
});

test('MT5 illiquid quiet and disconnected offline states are distinguished accurately', () => {
    const { ms, badge } = loadEnv();
    const nowMs = Date.UTC(2026, 11, 24, 10, 0, 0);
    ms.recordMt5State('XPTUSD', {
        market_open: true,
        market_state: { state: 'quiet', official_open: true, live_open: true, mismatch: false, broker_tick_ms: nowMs - 240_000, tick_age_sec: 240, peer_live: true },
    });
    const qUi = badge.buildStatusContent('XPTUSD', { isOpen: true, timezone: 'Etc/UTC' }, nowMs, 'Asia/Kolkata');
    assert.equal(qUi.state, 'quiet');
    assert.equal(qUi.label, 'Open · Quiet');
    assert.equal(qUi.dotColor, '#0ea5e9');
    assert.equal(ms.getTvDataStatus('XPTUSD'), 'streaming');

    const off = loadEnv({ mt5Connected: false });
    const oUi = off.badge.buildStatusContent('XAUUSD', { isOpen: true, timezone: 'Etc/UTC' }, nowMs, 'Asia/Kolkata');
    assert.equal(oUi.state, 'offline');
    assert.equal(oUi.label, 'Feed Offline');
    assert.equal(oUi.dotColor, '#ef4444');
    assert.equal(off.ms.getTvDataStatus('XAUUSD'), 'delayed_streaming');
});

test('FYERS numeric exchange/segment marketStatus handles NORMAL CLOSE mismatch and live canary quiet', () => {
    const { ms, badge, getLsWrites } = loadEnv();
    const nowMs = Date.UTC(2026, 11, 24, 6, 0, 0); // 11:30 IST
    // FYERS v3 numeric format: 10=NSE, 11=MCX, 12=BSE; segment 10=CM, 11=FO, 20=COM
    ms.updateFyersExchangeStatus([
        { exchange: 10, segment: 10, market_type: 'ODD_LOT', status: 'OPEN' }, // ignored
        { exchange: 10, segment: 10, market_type: 'NORMAL', status: 'CLOSE' },
        { exchange: 11, segment: 20, market_type: 'NORMAL', status: 'OPEN' },
    ], nowMs);

    const nseRes = ms.resolve('NSE:NIFTY50-INDEX', { isOpen: true, session: '0915-1530:23456', timezone: 'Asia/Kolkata' }, { nowMs });
    assert.equal(nseRes.state, 'closed');
    assert.equal(nseRes.officialOpen, true);
    assert.equal(nseRes.mismatch, true);
    assert.match(nseRes.reason, /NSE[: ]+CLOSE/);

    // MCX option illiquid while MCX futures canary ticks -> quiet!
    ms.recordFyersTick('MCX:CRUDEOIL27JANFUT', 5800, Math.floor((nowMs - 3000) / 1000), nowMs);
    ms.recordFyersTick('MCX:CRUDEOILM27JAN7600CE', 12.5, Math.floor((nowMs - 300_000) / 1000), nowMs);
    const optUi = badge.buildStatusContent('MCX:CRUDEOILM27JAN7600CE', { isOpen: true, session: '0900-2355:23456', timezone: 'Asia/Kolkata' }, nowMs, 'Asia/Kolkata');
    assert.equal(optUi.state, 'quiet');
    assert.equal(optUi.label, 'Open · Quiet');
    assert.equal(optUi.broker, 'FYERS');
    assert.equal(getLsWrites(), 0);
});
