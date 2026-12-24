import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const pin = require('../public/features/paper_cache_pin.js');
const modal = require('../public/features/paper_account_modal.js');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('normalizeTicker strips broker and exchange prefixes cleanly', () => {
    assert.equal(pin.normalizeTicker('FYERS:NSE:NIFTY50-INDEX'), 'NIFTY50-INDEX');
    assert.equal(pin.normalizeTicker('MT5@DERIV_DEMO:XAUUSD'), 'XAUUSD');
    assert.equal(pin.normalizeTicker('nse:reliance-eq '), 'RELIANCE-EQ');
    assert.equal(pin.normalizeTicker('BTCUSD'), 'BTCUSD');
    assert.equal(pin.normalizeTicker(''), '');
});

test('buildPinIndex pins tickers across active AND archived Paper accounts', () => {
    const active = [
        { id: 'p1', name: 'Live Swing', pinnedTickers: ['NIFTY50-INDEX'] },
        { id: 'p2', name: 'Gold Test', pinnedTickers: [] }
    ];
    const archived = [
        { id: 'p3', name: 'Old BTC', pinnedTickers: ['BTCUSD', 'XAUUSD'] }
    ];
    const hot = {
        'p2::main': { positions: [{ symbol: 'MT5@DERIV:XAUUSD' }], orders: [] },
        'p2::replay': { positions: [], orders: [{ symbol: 'EURUSD' }] }
    };
    const hist = new Map([
        ['p1::main', [{ symbol: 'NSE:BANKNIFTY-INDEX' }]]
    ]);
    const idx = pin.buildPinIndex(active, archived, hot, hist);

    assert.equal(pin.isSeriesPinned({ symbol: 'NSE:NIFTY50-INDEX' }, idx).pinned, true);
    assert.equal(pin.isSeriesPinned({ symbol: 'NSE:NIFTY50-INDEX' }, idx).label, 'Forever (Paper: Live Swing)');
    assert.equal(pin.isSeriesPinned({ symbol: 'BANKNIFTY-INDEX' }, idx).pinned, true);
    assert.equal(pin.isSeriesPinned({ symbol: 'EURUSD' }, idx).pinned, true);
    assert.equal(pin.isSeriesPinned({ symbol: 'BTCUSD' }, idx).label, 'Forever (Paper: Old BTC (Archived))');
    assert.equal(pin.isSeriesPinned({ symbol: 'XAUUSD' }, idx).accountIds.length, 2);
    assert.equal(pin.isSeriesPinned({ symbol: 'TSLA' }, idx).pinned, false);
});

test('findReleasedTickers releases only exclusive tickers when an account is purged', () => {
    const remainingIdx = pin.buildPinIndex(
        [{ id: 'p1', name: 'Remaining', pinnedTickers: ['XAUUSD'] }],
        [],
        {},
        new Map()
    );
    const released = pin.findReleasedTickers(['BTCUSD', 'MT5:XAUUSD', 'ETHUSD', 'BTCUSD'], remainingIdx);
    assert.deepEqual(released, ['BTCUSD', 'ETHUSD']);
});

test('TVPaperAccountModal presets adapt to USD and INR currencies', () => {
    assert.equal(modal.curPresets('INR')[1].l, '₹1L');
    assert.equal(modal.curPresets('USD')[3].v, 100000);
    assert.equal(modal.getBalanceDeltas('INR')[0], 10000);
    assert.equal(modal.getBalanceDeltas('USD')[0], 1000);
});

test('Integration wiring connects Paper lifecycle, TVBarCache TTL bypass, and Cache Manager label', () => {
    const pa = fs.readFileSync(path.join(ROOT, 'public/features/paper_accounts.js'), 'utf8');
    const bc = fs.readFileSync(path.join(ROOT, 'public/features/tv_bar_cache.js'), 'utf8');
    const cm = fs.readFileSync(path.join(ROOT, 'public/features/cache_manager/detail_view.js'), 'utf8');
    assert.ok(pa.includes('TVPaperCachePin.recordTradeSymbol'), 'fill hook missing');
    assert.ok(pa.includes('TVPaperCachePin?.releaseAccountPins'), 'purge/wipe release hook missing');
    assert.ok(pa.includes('TVPaperAccountModal.open'), 'modal delegation missing');
    assert.ok(bc.includes('TVPaperCachePin?.isSeriesPinned'), 'bar cache pin check missing');
    assert.ok(cm.includes('pinnedByPaper'), 'cache manager pinned label missing');
});
