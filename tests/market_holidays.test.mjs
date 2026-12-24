import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadStack() {
    let lsWrites = 0;
    const ctx = {
        console, Math, Number, String, Boolean, Array, Object, Set, Map, Date, RegExp, Intl,
        setInterval: () => 1, clearInterval: () => {}, setTimeout: () => 1,
        CustomEvent: class CustomEvent { constructor(type, opts = {}) { this.type = type; this.detail = opts.detail; } },
        dispatchEvent: () => {},
        localStorage: { setItem: () => { lsWrites++; }, getItem: () => null },
        MT5API: { isConnected: true, getActiveEndpoint: () => ({ status: 'online' }) },
    };
    ctx.window = ctx;
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(path.join(REPO, 'public/features/market_holidays.js'), 'utf8'), ctx, { filename: 'market_holidays.js' });
    vm.runInContext(fs.readFileSync(path.join(REPO, 'public/features/market_state.js'), 'utf8'), ctx, { filename: 'market_state.js' });
    vm.runInContext(fs.readFileSync(path.join(REPO, 'public/features/market_closed_badge.js'), 'utf8'), ctx, { filename: 'market_closed_badge.js' });
    return { mh: ctx.TVMarketHolidays, ms: ctx.TVMarketState, badge: ctx.TVMarketClosedBadge, getLsWrites: () => lsWrites };
}

test('computeEasterUtc gives exact Good Friday dates across multiple years', () => {
    const { mh } = loadStack();
    const gf = (y) => new Date(mh.computeEasterUtc(y).getTime() - 2 * 86400000).toISOString().slice(0, 10);
    assert.equal(gf(2025), '2025-04-18');
    assert.equal(gf(2026), '2026-04-03');
    assert.equal(gf(2027), '2027-03-26');
});

test('XAUUSD Christmas Eve 2026 early close agrees with calendar and jumps reopen to Mon 28 Dec 04:30 IST', () => {
    const { mh, ms, badge, getLsWrites } = loadStack();
    const nowMs = Date.UTC(2026, 11, 24, 19, 15, 0); // 2026-12-25 00:45 IST
    const patch = mh.getTvCalendarPatch('THE 5%ERS:XAUUSD', '2300-2100:23456', 'Etc/UTC', nowMs);
    assert.match(patch.session_holidays, /20261225/);
    assert.match(patch.session_holidays, /20260403/);
    assert.match(patch.corrections, /2300F1-1845:20261224/);

    ms.recordMt5State('THE 5%ERS:XAUUSD', {
        broker_tick_ms: Date.UTC(2026, 11, 24, 18, 45, 59),
        market_open: false,
        official_market_open: true,
        market_state: { state: 'closed', official_open: true, live_open: false, mismatch: true, broker_tick_ms: Date.UTC(2026, 11, 24, 18, 45, 59), server_now_ms: nowMs, tick_age_sec: 1741, peer_live: true, session: '2300-2100:23456' },
    });

    const ui = badge.buildStatusContent('THE 5%ERS:XAUUSD', { isOpen: true, session: '2300-2100:23456', timezone: 'Etc/UTC' }, nowMs, 'Asia/Kolkata');
    assert.equal(ui.state, 'closed');
    assert.equal(ui.officialOpen, false);
    assert.equal(ui.mismatch, false);
    assert.equal(ui.openMs, Date.UTC(2026, 11, 27, 23, 0, 0)); // Mon 28 Dec 04:30 IST!
    assert.match(ui.title, /Christmas Eve/i);
    assert.match(ui.opensAt, /Mon.*04:30 AM UTC\+5:30/i);
    assert.equal(getLsWrites(), 0);
});

test('EURUSD stays open on Christmas Eve 2026, skips Dec 25, and crypto has zero holidays', () => {
    const { mh } = loadStack();
    const eveMs = Date.UTC(2026, 11, 24, 19, 15, 0);
    const eurInfo = mh.getDateInfo('THE 5%ERS:EURUSD', eveMs, '2200-2200:23456', 'Etc/UTC');
    assert.equal(eurInfo.isEarlyClose, false);
    assert.equal(eurInfo.isHoliday, false);

    // At 22:05 UTC on Thu Dec 24, Forex session belongs to Friday Dec 25 -> Holiday!
    const xmasSess = mh.getDateInfo('THE 5%ERS:EURUSD', Date.UTC(2026, 11, 24, 22, 5, 0), '2200-2200:23456', 'Etc/UTC');
    assert.equal(xmasSess.isHoliday, true);
    assert.equal(xmasSess.sessionYmd, '20261225');

    const btc = mh.getTvCalendarPatch('BTCUSD', '24x7', 'Etc/UTC', eveMs);
    assert.equal(btc.session_holidays, undefined);
    assert.equal(btc.corrections, undefined);
});

test('NSE and MCX official 2026 holidays skip Christmas Dec 25 to Mon 28 Dec', () => {
    const { mh, badge } = loadStack();
    const friNightMs = Date.UTC(2026, 11, 24, 19, 15, 0); // 2026-12-25 00:45 IST (Friday!)
    const nsePatch = mh.getTvCalendarPatch('NSE:NIFTY50-INDEX', '0915-1530:23456', 'Asia/Kolkata', friNightMs);
    assert.match(nsePatch.session_holidays, /20260126/);
    assert.match(nsePatch.session_holidays, /20261110/);
    assert.match(nsePatch.session_holidays, /20261225/);

    const nseUi = badge.buildStatusContent('NSE:NIFTY50-INDEX', { isOpen: false, session: '0915-1530:23456', timezone: 'Asia/Kolkata' }, friNightMs, 'Asia/Kolkata');
    assert.equal(nseUi.openMs, Date.UTC(2026, 11, 28, 3, 45, 0)); // Mon 28 Dec 09:15 IST
    assert.match(nseUi.opensAt, /Mon.*09:15 AM/i);

    assert.equal(mh.classifySymbolCalendar('CRUDEOILM27JAN7600CE'), 'MCX');
    const mcxPatch = mh.getTvCalendarPatch('MCX:CRUDEOILM27JAN7600CE', '0900-2355:23456', 'Asia/Kolkata', friNightMs);
    assert.match(mcxPatch.session_holidays, /20261225/);
    assert.match(mcxPatch.corrections, /0900-1700:20260101/);
    assert.match(mcxPatch.corrections, /1700-2330:20260501/); // summer DST MCX evening-only
    assert.match(mcxPatch.corrections, /1700-2355:20261110/); // winter MCX evening-only

    const mcxUi = badge.buildStatusContent('MCX:CRUDEOILM27JAN7600CE', { isOpen: false, session: '0900-2355:23456', timezone: 'Asia/Kolkata' }, friNightMs, 'Asia/Kolkata');
    assert.equal(mcxUi.openMs, Date.UTC(2026, 11, 28, 3, 30, 0)); // Mon 28 Dec 09:00 IST
    assert.match(mcxUi.opensAt, /Mon.*09:00 AM/i);
});
