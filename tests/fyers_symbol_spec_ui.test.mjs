import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadSpecSandbox(apiToken = 'webui_tok_test') {
    const dispatched = [];
    const fetchCalls = [];
    const mockPayloads = {
        'NSE:NIFTY26DECFUT': {
            symbol: 'NSE:NIFTY26DECFUT',
            description: 'NIFTY 29 Dec 26 FUT',
            display_format_mob: '29 Dec 2026',
            show_name: 'NIFTY Fut',
            exchange: 'NSE',
            segment: 11,
            instrument_type: 11,
            lot_size: 65,
            qty_mul: 1,
            tick_size: 0.1,
            minmov: 10,
            price_scale: 100,
            vol_freeze_qty: 1755,
            lower_circuit: 23135.9,
            upper_circuit: 28277.1,
            oi: 12040700,
            session: '0915-1545|1815-1915:',
            sessionV2: '0915-1530#20260801/0915-1540#20261206/0915-1545|1815-1915:',
            expiry_date: '1798538400',
            expiry_session: '0915-1530',
            underlying_ticker: 'NSE:NIFTY50-INDEX',
            has_futures: false,
            has_options: false
        },
        'NSE:NIFTY50-INDEX': {
            symbol: 'NSE:NIFTY50-INDEX',
            description: 'NIFTY50-INDEX',
            display_format_mob: 'NIFTY50 Index',
            show_name: 'NIFTY',
            exchange: 'NSE',
            segment: 10,
            instrument_type: 10,
            lot_size: 0,
            qty_mul: 1,
            tick_size: 0.05,
            minmov: 5,
            price_scale: 100,
            vol_freeze_qty: 0,
            lower_circuit: 0,
            upper_circuit: 0,
            allow_pre_open: false,
            indicative_price: 25728.55,
            session: '0915-1540|1815-1915:',
            sessionV2: '0915-1530#20261206/0915-1540|1815-1915:',
            has_futures: true,
            has_options: true,
            opt_chain_avail: 1,
            underlying_ticker: 'NSE:NIFTY50-INDEX'
        },
        'NSE:RELIANCE-EQ': {
            symbol: 'NSE:RELIANCE-EQ',
            description: 'RELIANCE INDUSTRIES LTD',
            show_name: 'RELIANCE',
            exchange: 'NSE',
            segment: 10,
            instrument_type: 0,
            lot_size: 1,
            qty_mul: 1,
            tick_size: 0.1,
            minmov: 10,
            price_scale: 100,
            vol_freeze_qty: 0,
            lower_circuit: 1120.5,
            upper_circuit: 1369.5,
            allow_pre_open: true,
            session: '0915-1530',
            asm_gsm_val: 'ASM I'
        }
    };

    const sb = {
        window: {},
        FyersAPI: {
            getActiveAccount: () => ({ id: 'FY001', webuiAccessToken: apiToken })
        },
        getMarketStatus: (sym) => ({ isOpen: true, session: '24x7', timezone: 'Etc/UTC', market: 'CRYPTO', reason: '24/7' }),
        fetch: async (url) => {
            fetchCalls.push(url);
            const q = new URL(url).searchParams.get('symbol') || '';
            const items = q.split(',').map((s) => mockPayloads[s.trim()]).filter(Boolean).map((v) => ({ code: 200, s: 'ok', value: [v] }));
            return {
                ok: true,
                status: 200,
                json: async () => ({ code: 200, s: 'ok', data: items })
            };
        },
        CustomEvent: function (name, opts) { return { type: name, detail: opts?.detail }; },
        dispatchEvent: (ev) => dispatched.push(ev),
        addEventListener: () => {},
        AbortSignal: { timeout: () => undefined },
        Intl,
        URL,
        setTimeout,
        clearTimeout,
        console
    };
    sb.window = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/fyers_symbol_spec.js'), 'utf8'), sb);
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/features/fyers_ui_specs.js'), 'utf8'), sb);
    return { sb, dispatched, fetchCalls };
}

test('FyersSymbolSpec + FyersUiSpecs preserve NIFTY26DECFUT and NIFTY50-INDEX multiSymbols specs accurately', async () => {
    const { sb, fetchCalls } = loadSpecSandbox();
    const map = await sb.FyersSymbolSpec.ensureMultiSymbolSpecs([
        'NSE:NIFTY26DECFUT',
        'NSE:NIFTY50-INDEX',
        'NSE:RELIANCE-EQ'
    ]);

    assert.equal(fetchCalls.length, 1);
    const fut = map['NSE:NIFTY26DECFUT'];
    assert.equal(fut.lot_size, 65);
    assert.equal(fut.tick_size, 0.1);
    assert.equal(fut.minmov, 10);
    assert.equal(fut.price_scale, 100);
    assert.equal(fut.vol_freeze_qty, 1755);
    assert.equal(fut.is_spot_index, false);
    assert.equal(fut.lower_circuit, 23135.9);
    assert.equal(fut.upper_circuit, 28277.1);

    const idx = map['NSE:NIFTY50-INDEX'];
    assert.equal(idx.raw_lot_size, 0);
    assert.equal(idx.lot_size, 0);
    assert.equal(idx.instrument_type, 10);
    assert.equal(idx.is_spot_index, true);
    assert.equal(idx.has_futures, true);
    assert.equal(idx.has_options, true);
    assert.equal(idx.tick_size, 0.05);
});

test('FyersUiSpecs parses session/sessionV2 cleanly and differentiates 15:40 IST spot close vs 15:45 IST FUT open', async () => {
    const { sb } = loadSpecSandbox();
    await sb.FyersSymbolSpec.ensureMultiSymbolSpecs(['NSE:NIFTY26DECFUT', 'NSE:NIFTY50-INDEX']);

    const p1 = sb.FyersUiSpecs.parsePrimarySessionRange('0915-1530#20260801/0915-1540#20261206/0915-1545|1815-1915:');
    assert.equal(p1.startHHMM, '0915');
    assert.equal(p1.endHHMM, '1545');
    assert.equal(p1.tvSession, '0915-1545:23456');

    // Friday 2026-12-18 15:42 IST (= 10:12 UTC) -> FUT (15:45) open, INDEX (15:40) closed
    const fri1542Ist = new Date('2026-12-18T10:12:00Z');
    const futSt = sb.FyersUiSpecs.resolveIndianMarketStatus('NSE:NIFTY26DECFUT', fri1542Ist);
    const idxSt = sb.FyersUiSpecs.resolveIndianMarketStatus('NSE:NIFTY50-INDEX', fri1542Ist);
    assert.equal(futSt.isOpen, true);
    assert.equal(idxSt.isOpen, false);

    // Non-Indian ticker still routes via original getMarketStatus
    const cryptoSt = sb.getMarketStatus('BTCUSD');
    assert.equal(cryptoSt.market, 'CRYPTO');
    assert.equal(cryptoSt.isOpen, true);
});

test('FyersUiSpecs enriches TradingView symbolInfo, TradeUI lot/tick/spot guard, Watchlist, and Broker Panel rows', async () => {
    const { sb } = loadSpecSandbox();
    await sb.FyersSymbolSpec.ensureMultiSymbolSpecs(['NSE:NIFTY26DECFUT', 'NSE:NIFTY50-INDEX', 'NSE:RELIANCE-EQ']);

    // 1. TradingView symbolInfo resolution
    const tvFut = sb.FyersUiSpecs.resolveTvIndianSymbolInfo({
        name: 'NIFTY26DECFUT',
        ticker: 'NIFTY26DECFUT',
        full_name: 'NSE:NIFTY26DECFUT',
        description: 'NIFTY26DECFUT',
        type: 'futures',
        exchange: 'NSE',
        session: '0915-1530:23456',
        minmov: 1,
        pricescale: 100
    });
    assert.equal(tvFut.description, 'NIFTY 29 Dec 26 FUT');
    assert.equal(tvFut.minmov, 10);
    assert.equal(tvFut.pricescale, 100);
    assert.equal(tvFut.session, '0915-1545:23456');

    const tvIdx = sb.FyersUiSpecs.resolveTvIndianSymbolInfo({
        name: 'NIFTY50-INDEX',
        full_name: 'NSE:NIFTY50-INDEX',
        minmov: 1,
        pricescale: 100
    });
    assert.equal(tvIdx.type, 'index');
    assert.equal(tvIdx.minmov, 5);

    // 2. TradeUI volume, tick, and Spot Index order guard
    const futVol = sb.FyersUiSpecs.resolveTradeVolumeSpec('NSE:NIFTY26DECFUT', 'fyers');
    assert.equal(futVol.min_lot, 65);
    assert.equal(futVol.lot_step, 65);
    assert.equal(futVol.qty_freeze, 1755);
    assert.equal(sb.FyersUiSpecs.getIndianTickSize('NSE:NIFTY26DECFUT'), 0.1);

    const liveSpotGuard = sb.FyersUiSpecs.getIndianTradeAvailability('NSE:NIFTY50-INDEX', 'fyers');
    assert.equal(liveSpotGuard.enabled, false);
    assert.equal(liveSpotGuard.reasonCode, 'spot_index');
    assert.equal(sb.FyersUiSpecs.getIndianTradeAvailability('NSE:NIFTY50-INDEX', 'paper'), null);

    // 3. Watchlist equity & F&O availability + rich tooltip
    const relWl = sb.FyersUiSpecs.buildWatchlistIndianAvailability('NSE:RELIANCE-EQ', { isFyersConnected: true, isChartActive: false });
    assert.equal(relWl.badgeText, 'NSE');
    assert.equal(relWl.description, 'RELIANCE INDUSTRIES LTD');
    assert.match(relWl.tooltip, /Tick 0\.1/);
    assert.match(relWl.tooltip, /ASM I/);

    const futWl = sb.FyersUiSpecs.buildWatchlistIndianAvailability('NSE:NIFTY26DECFUT', { isFyersConnected: true });
    assert.match(futWl.tooltip, /Lot 65/);
    assert.match(futWl.tooltip, /Freeze 1,755/);

    // 4. Broker Panel row DOM enrichment
    const appended = [];
    const td = {
        attrs: {},
        setAttribute: (k, v) => { td.attrs[k] = v; },
        querySelector: () => null,
        closest: () => ({ getAttribute: (k) => (k === 'data-symbol' ? 'NSE:NIFTY26DECFUT' : null) }),
        appendChild: (node) => appended.push(node)
    };
    const fakeSlot = { querySelectorAll: () => [td] };
    sb.document = { createElement: () => ({ className: '', style: { cssText: '' }, textContent: '' }) };
    sb.FyersUiSpecs.enrichBrokerPanelSlot(fakeSlot, { brokerKey: 'fyers' });
    assert.match(td.attrs.title, /Lot 65/);
    assert.equal(appended.length, 1);
    assert.match(appended[0].textContent, /Lot 65 · Tick 0\.1 · Frz 1\.8K/);
});

test('datafeed, trade_ui, watchlist_ui, main, and fyers_history_reconcile cleanly wire FyersUiSpecs', () => {
    const df = fs.readFileSync(path.join(ROOT, 'public/datafeed.js'), 'utf8');
    const tui = fs.readFileSync(path.join(ROOT, 'public/trade_ui.js'), 'utf8');
    const wl = fs.readFileSync(path.join(ROOT, 'public/watchlist_ui.js'), 'utf8');
    const main = fs.readFileSync(path.join(ROOT, 'public/main.js'), 'utf8');
    const fhr = fs.readFileSync(path.join(ROOT, 'public/features/fyers_history_reconcile.js'), 'utf8');

    assert.match(df, /FyersUiSpecs\?\.resolveTvIndianSymbolInfo/);
    assert.match(tui, /FyersUiSpecs\?\.resolveTradeVolumeSpec/);
    assert.match(tui, /FyersUiSpecs\?\.getIndianTradeAvailability/);
    assert.match(tui, /FyersUiSpecs\?\.getIndianTickSize/);
    assert.match(wl, /FyersUiSpecs\.buildWatchlistIndianAvailability/);
    assert.match(main, /features\/fyers_ui_specs\.js/);
    assert.match(fhr, /FyersUiSpecs\.enrichBrokerPanelSlot/);
});

test('Closed 0-qty FYERS positions stay in Positions panel snapshot but are filtered from TradingEngine and TradeUI chart lines', () => {
    const fas = fs.readFileSync(path.join(ROOT, 'public/features/fyers_account_stream.js'), 'utf8');
    const tui = fs.readFileSync(path.join(ROOT, 'public/trade_ui.js'), 'utf8');

    assert.match(fas, /getPositions:\s*async \(\) => \(this\.getReadOnlySnapshot\(\)\.positions \|\| \[\]\)\.filter\(\(p\) => p && Math\.abs\(Number\(p\.netQty \?\? p\.lots \?\? p\.qty \?\? 0\)\) > 0\)/);
    assert.match(tui, /qVal === undefined \|\| Math\.abs\(Number\(qVal\)\) > 0/);
});
