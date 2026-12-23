import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadMod(relPath, extra = {}) {
    const src = fs.readFileSync(path.join(ROOT, relPath), 'utf8');
    const sb = {
        window: {}, globalThis: {}, console, Date, Math, Map, Set, Array, Number, String, Boolean, JSON, Object, Promise,
        setTimeout, clearTimeout, setInterval, clearInterval, ...extra,
    };
    sb.window = sb;
    sb.globalThis = sb;
    vm.runInNewContext(src, sb);
    return sb;
}

const mkBar = (i, o, h, l, c) => ({ time: 1700000000000 + i * 60000, open: o, high: h, low: l, close: c, volume: 100 });

test('TVChainTpOverride parses ratios, formats labels, and computes LONG/SHORT manual TP strictly', () => {
    const TP = loadMod('public/features/indicator_strategy/chain_tp_override.js').TVChainTpOverride;
    assert.equal(TP.parseRrValue('2'), 2);
    assert.equal(TP.parseRrValue('.05'), 0.05);
    assert.equal(TP.parseRrValue('1:3'), 3);
    assert.equal(TP.parseRrValue('1:.05'), 0.05);
    assert.equal(TP.parseRrValue('0', 1.5), 1.5);
    assert.equal(TP.parseRrValue(100), 50);
    assert.equal(TP.formatRr(2), '1:2');
    assert.equal(TP.formatRr(1.5), '1:1.5');
    assert.equal(TP.formatRr(0.05), '1:0.05');
    assert.equal(TP.computeManualTp('LONG', 100, 90, 2), 120);
    assert.equal(TP.computeManualTp('SHORT', 100, 110, 3), 70);
    assert.equal(TP.computeManualTp('LONG', 100, 90, 0.05), 100.5);
    assert.equal(TP.computeManualTp('LONG', 100, 105, 2), 0, 'profit-side SL must return 0');
    assert.equal(TP.computeManualTp('LONG', 100, 0, 2), 0, 'missing SL must return 0');
});

test('createBarTpOverride suppresses premature strategy TP, hits real manual 1:2 / 1:0.05 TP, enforces SL-first, and preserves BE rescue', () => {
    const TP = loadMod('public/features/indicator_strategy/chain_tp_override.js').TVChainTpOverride;
    assert.equal(TP.createBarTpOverride({ tpMode: 'auto', tpRr: 2 }), null);

    // LONG entry @ 100, SL @ 90 (risk=10), strategy TP @ 105 -> Manual 1:2 => TP @ 120
    const ov = TP.createBarTpOverride({ tpMode: 'manual', tpRr: 2 });
    const e0 = ov.onBar(mkBar(0, 100, 101, 99, 100), [{ action: 'BUY', chainId: 'C1', price: 100, sl: 90, tp: 105, tag: 'TL_TOUCH_BUY', time: 1 }], 0);
    assert.equal(e0[0].tp, 120);
    // Strategy tries premature TP close @ 105 on bar 1 -> MUST be suppressed
    const e1 = ov.onBar(mkBar(1, 101, 106, 99, 104), [{ action: 'CLOSE', chainId: 'C1', price: 105, tag: 'TL_TP', time: 2 }], 1);
    assert.equal(e1.length, 0);
    assert.equal(ov.getActiveCount(), 1);
    // Bar 2 hits 120 -> emits MANUAL_TP @ 120
    const e2 = ov.onBar(mkBar(2, 104, 121, 103, 119), [], 2);
    assert.equal(e2.length, 1);
    assert.equal(e2[0].tag, 'MANUAL_TP');
    assert.equal(e2[0].price, 120);
    assert.equal(ov.getActiveCount(), 0);

    // Conservative SL-first when both SL and TP hit on same bar (Manual 1:0.05 -> TP 100.5)
    const ovSl = TP.createBarTpOverride({ tpMode: 'manual', tpRr: 0.05 });
    const s0 = ovSl.onBar(mkBar(0, 100, 100, 100, 100), [{ action: 'BUY', chainId: 'C2', price: 100, sl: 90, tp: 110, tag: 'ENTRY' }], 0);
    assert.equal(s0[0].tp, 100.5);
    const s1 = ovSl.onBar(mkBar(1, 100, 102, 89, 95), [], 1);
    assert.equal(s1[0].tag, 'MANUAL_SL');
    assert.equal(s1[0].price, 90);

    // Breakeven rescue (`UPDATE_TP` to entry) honored, no fill same bar, closes on next bar
    const ovBe = TP.createBarTpOverride({ tpMode: 'manual', tpRr: 3 });
    ovBe.onBar(mkBar(0, 100, 101, 99, 100), [{ action: 'SELL', chainId: 'S1', price: 100, sl: 110, tp: 95, tag: 'SELL' }], 0);
    const b1 = ovBe.onBar(mkBar(1, 100, 105, 98, 102), [{ action: 'UPDATE_TP', chainId: 'S1', sl: 110, tp: 100, tag: 'BE_TP_AT_START' }], 1);
    assert.equal(b1[0].action, 'UPDATE_TP');
    assert.equal(b1[0].tp, 100);
    const b2 = ovBe.onBar(mkBar(2, 102, 104, 99, 100), [], 2);
    assert.equal(b2[0].tag, 'MANUAL_BE_TP');
    assert.equal(b2[0].price, 100);
});

test('headless_pine stream & async evaluators apply manual TP override across chunks', async () => {
    const tpMod = loadMod('public/features/indicator_strategy/chain_tp_override.js').TVChainTpOverride;
    const hp = loadMod('public/features/indicator_strategy/headless_pine.js', { TVChainTpOverride: tpMod }).TVHeadlessPine;
    const code = `({
        name: "TpTest",
        metainfo: { inputs: [] },
        constructor: function () {
            this.init = function () {};
            this.main = function () {};
            this.signals = function (bar) {
                if (bar.time === 1700000000000) return [{ action: "BUY", chainId: "X1", price: 100, sl: 90, tp: 105, tag: "ENTRY" }];
                if (bar.time === 1700000060000) return [{ action: "CLOSE", chainId: "X1", price: 105, tag: "STRAT_TP" }];
                return [];
            };
        }
    })`;
    const bars = [
        mkBar(0, 100, 101, 99, 100),
        mkBar(1, 101, 106, 100, 104), // strat TP 105 (must be suppressed in manual 1:2)
        mkBar(2, 104, 115, 103, 112),
        mkBar(3, 112, 121, 111, 120), // hits manual 1:2 TP = 120
    ];
    const autoRes = await hp.runScriptOnBarsAsync('TpTest', bars, { code, tpPolicy: { tpMode: 'auto', tpRr: 2 } });
    assert.equal(autoRes.signals[0].tp, 105);
    assert.equal(autoRes.signals[1].tag, 'STRAT_TP');

    const manRes = await hp.runScriptOnBarsAsync('TpTest', bars, { code, tpPolicy: { tpMode: 'manual', tpRr: 2 } });
    assert.equal(manRes.signals[0].tp, 120);
    assert.equal(manRes.signals[1].tag, 'MANUAL_TP');
    assert.equal(manRes.signals[1].price, 120);

    const ev = hp.createStreamEvaluator('TpTest', { code, tpPolicy: { tpMode: 'manual', tpRr: 2 } });
    await ev.feedChunk(bars.slice(0, 2));
    await ev.feedChunk(bars.slice(2));
    const stRes = ev.finish();
    assert.equal(stRes.signals.length, 2);
    assert.equal(stRes.signals[1].tag, 'MANUAL_TP');
    assert.equal(stRes.signals[1].price, 120);
});

test('strategy_panel_ui renders Auto/Manual TP R:R selector and tab_session persists tpMode/tpRr', async () => {
    const ui = loadMod('public/features/indicator_strategy/strategy_panel_ui.js').TVStrategyPanelUI;
    const html = ui.renderPanelHtml({
        includeTopBar: false, name: 'TL', opts: { tpMode: 'manual', tpRr: 2.5, initialCapital: 100000, fixedLots: 0.01, inputs: {} },
        allScriptInputs: [], scriptInputs: [], isTemp: true, locked: true, curMode: 'concurrent', maxPar: 5,
        legendTxt: '', spanTxt: '', rangeBtnsHtml: '', tfOptsHtml: '', actionBtnsHtml: '', isLiveOrRep: false,
        chainsKpi: '0', wr: '—', pf: '—', netProfit: 0, hasSim: false, lockLabel: 'Locked', brokerDefaults: {},
    });
    assert.ok(html.includes('data-tpmode="auto"'));
    assert.ok(html.includes('data-tpmode="manual"'));
    assert.ok(html.includes('id="tvss-tp-rr"') && html.includes('value="2.5"'));

    const ssMap = new Map();
    const ss = { getItem: (k) => (ssMap.has(k) ? ssMap.get(k) : null), setItem: (k, v) => ssMap.set(k, String(v)), removeItem: (k) => ssMap.delete(k) };
    const viewOpts = { rangePreset: 'default', tpMode: 'auto', tpRr: 1 };
    const ts = loadMod('public/features/indicator_strategy/tab_session.js', {
        sessionStorage: ss, localStorage: ss,
        TVStrategyTesterBridge: { getViewOpts: () => viewOpts, setSignalSource: () => {}, setRunMode: async () => {}, resolveDisplayCurrency: () => 'USD', openStandaloneTest: async () => {} },
        TVStrategyPlotController: { register: () => {} },
        TVTempPaper: { ensureTempAccount: (_n, o) => ({ id: o.accountId || 'paper_temp_t' }) },
        PaperTrading: { selectTabAccount: () => {} },
        TVBrokerPanel: { inspectedPaperAccountId: '' },
    }).TVStratTabSession;
    ts.saveTabStrategy({ strategyName: 'TL', accountId: 'paper_temp_t', symbol: 'XAUUSD', res: '5', tpMode: 'manual', tpRr: 0.5 });
    await ts.restoreTabStrategy();
    assert.equal(viewOpts.tpMode, 'manual');
    assert.equal(viewOpts.tpRr, 0.5);
});
