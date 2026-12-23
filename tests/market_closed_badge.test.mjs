import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadMod() {
    const ctx = {
        console, Math, Number, String, Boolean, Array, Object, Set, Map, Date, RegExp, Intl,
        setInterval: () => 1, clearInterval: () => {}, setTimeout: () => 1,
    };
    ctx.window = ctx;
    ctx.globalThis = ctx;
    vm.createContext(ctx);
    vm.runInContext(
        fs.readFileSync(path.join(REPO, 'public/features/market_closed_badge.js'), 'utf8'),
        ctx,
        { filename: 'market_closed_badge.js' }
    );
    return ctx.TVMarketClosedBadge;
}

test('computeNextOpenMs handles overnight-wrapped XAUUSD daily break (Wed 21:55 UTC -> Wed 23:05 UTC)', () => {
    const mod = loadMod();
    const mkt = { isOpen: false, session: '2305-2150:23456', timezone: 'Etc/UTC', reason: 'Market Closed (THE 5%ERS Session)' };
    const nowMs = Date.UTC(2026, 11, 23, 21, 55, 0); // Wed 21:55 UTC = Thu 03:25 IST
    const content = mod.buildBadgeContent(mkt, nowMs, 'Asia/Kolkata');
    assert.ok(content);
    assert.equal(content.openMs, Date.UTC(2026, 11, 23, 23, 5, 0));
    assert.equal(content.label, 'Closed · 1h 10m');
    assert.equal(content.shortLabel, 'Closed · 1h 10m');
    assert.equal(content.sessionLabel, '04:35–03:20 UTC+5:30');
    assert.match(content.tooltip, /Market Closed \(THE 5%ERS Session\) · Opens Thu,? 04:35 AM UTC\+5:30/i);

    // Switching chart timezone to America/New_York converts BOTH reopen time and session hours.
    const nyContent = mod.buildBadgeContent(mkt, nowMs, 'America/New_York');
    assert.equal(nyContent.sessionLabel, '18:05–16:50 UTC-5');
    assert.match(nyContent.tooltip, /Opens Wed,? 06:05 PM UTC-5/i);
});

test('computeNextOpenMs handles weekend closure for XAUUSD and NSE/BSE', () => {
    const mod = loadMod();
    // Fri 22:00 UTC -> opens Sun 23:05 UTC (2d 1h 05m -> "2d 2h" ceil)
    const xauFri = Date.UTC(2026, 11, 25, 22, 0, 0);
    const xauRes = mod.buildBadgeContent({ isOpen: false, session: '2305-2150:23456', timezone: 'Etc/UTC' }, xauFri, 'Asia/Kolkata');
    assert.equal(xauRes.openMs, Date.UTC(2026, 11, 27, 23, 5, 0));
    assert.match(xauRes.label, /^Closed · 2d 1h$/);

    // Sat 10:00 IST (04:30 UTC) -> NSE opens Mon 09:15 IST (03:45 UTC)
    const nseSat = Date.UTC(2026, 11, 26, 4, 30, 0);
    const nseRes = mod.buildBadgeContent({ isOpen: false, session: '0915-1530:23456', timezone: 'Asia/Kolkata', reason: 'Weekend Closed' }, nseSat, 'Asia/Kolkata');
    assert.equal(nseRes.openMs, Date.UTC(2026, 11, 28, 3, 45, 0));
    assert.match(nseRes.tooltip, /Mon,? 09:15 AM/i);
});

test('buildBadgeContent returns null when market is open or missing and formats short/long durations cleanly', () => {
    const mod = loadMod();
    assert.equal(mod.buildBadgeContent({ isOpen: true, session: '24x7' }, Date.now()), null);
    assert.equal(mod.buildBadgeContent(null, Date.now()), null);
    assert.equal(mod.formatCountdown(30 * 1000), '1m');
    assert.equal(mod.formatCountdown(42 * 60 * 1000), '42m');
    assert.equal(mod.formatCountdown(69 * 60 * 1000), '1h 09m');
    assert.equal(mod.formatCountdown(120 * 60 * 1000), '2h');
});
