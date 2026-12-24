import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SC = require(path.join(ROOT, 'public/features/indicator_strategy/strategy_chrome.js'));
const SPUI = require(path.join(ROOT, 'public/features/indicator_strategy/strategy_panel_ui.js'));

function makeClassList() {
    const set = new Set();
    return {
        add: (c) => set.add(c),
        remove: (c) => set.delete(c),
        toggle: (c, force) => (force === undefined ? (set.has(c) ? (set.delete(c), false) : (set.add(c), true)) : (force ? (set.add(c), true) : (set.delete(c), false))),
        contains: (c) => set.has(c),
    };
}

test('TVStrategyChrome applies cockpit class, hides empty Orders (0), builds unified target chip, and clears cleanly on normal Paper', () => {
    const prevSS = globalThis.TVStrategySettings;
    const prevSt = globalThis.TVStrategySnapshotStore;
    const prevBr = globalThis.TVStrategyTesterBridge;
    try {
        globalThis.TVStrategySettings = {
            getTargetMismatchInfo: () => ({ stratBase: 'XAUUSD', stratRes: '5', stratServer: 'Deriv-Demo', isMismatch: false, reasons: [], stratLabel: 'XAUUSD · 5m (Deriv)' }),
            fmtTf: (r) => (r === '5' ? '5m' : r),
        };
        globalThis.TVStrategySnapshotStore = {
            resolveBoundMetaSync: () => ({ symbol: 'DERIV:XAUUSD', res: '5', server: 'Deriv-Demo', brokerKey: 'mt5', currency: 'USD' }),
            shortBrokerDisplay: (s) => (String(s).includes('Deriv') ? 'Deriv' : s),
        };
        globalThis.TVStrategyTesterBridge = { resolveDisplayCurrency: () => 'USD' };

        let chip = null;
        const ordAttrs = new Map();
        const ordBtn = { textContent: 'Orders (0)', setAttribute: (k, v) => ordAttrs.set(k, v), removeAttribute: (k) => ordAttrs.delete(k) };
        const accGroup = {
            querySelector: (s) => (s === `#${SC.CHIP_ID}` ? chip : null),
            appendChild: (el) => { chip = el; },
        };
        const slot = {
            classList: makeClassList(),
            querySelector: (s) => {
                if (s === '.tv-bp-subtab[data-subtab="orders"]') return ordBtn;
                if (s === '.tv-bp-acc-group') return accGroup;
                if (s === `#${SC.CHIP_ID}`) return chip;
                return null;
            },
        };
        const prevDoc = globalThis.document;
        globalThis.document = {
            head: { appendChild: () => {} },
            getElementById: () => null,
            createElement: (tag) => {
                const attrs = new Map();
                return { tag, id: '', className: '', title: '', innerHTML: '', onclick: null, setAttribute: (k, v) => attrs.set(k, v), getAttribute: (k) => attrs.get(k) || null, remove: () => { if (chip?.id === SC.CHIP_ID) chip = null; } };
            },
        };
        try {
            assert.equal(SC.sync(slot, 'Trendline Touch', 'paper_temp_strat_t', 'live', 'tv_chart'), true);
            assert.equal(slot.classList.contains(SC.CLS_STRAT), true);
            assert.equal(ordAttrs.get('data-ord-empty'), '1', 'empty Orders (0) must be marked hidden');
            assert.ok(chip && chip.innerHTML.includes('LIVE') && chip.innerHTML.includes('TV') && chip.innerHTML.includes('XAUUSD · 5m · Deriv · USD'));

            ordBtn.textContent = 'Orders (2)';
            SC.sync(slot, 'Trendline Touch', 'paper_temp_strat_t', 'replay', 'headless');
            assert.equal(ordAttrs.has('data-ord-empty'), false, 'non-empty Orders (2) must stay visible');
            assert.ok(chip.className.includes('is-replay') && chip.innerHTML.includes('REPLAY') && chip.innerHTML.includes('TV') && !chip.innerHTML.includes('>HL<'), 'Replay chip must always show TV (never HL)');

            // Leaving Strategy account restores normal Paper chrome immediately
            assert.equal(SC.sync(slot, '', 'paper_default', 'backtest', 'headless'), false);
            assert.equal(slot.classList.contains(SC.CLS_STRAT), false);
            assert.equal(chip, null);
        } finally {
            globalThis.document = prevDoc;
        }
    } finally {
        globalThis.TVStrategySettings = prevSS;
        globalThis.TVStrategySnapshotStore = prevSt;
        globalThis.TVStrategyTesterBridge = prevBr;
    }

    const cssSrc = fs.readFileSync(path.join(ROOT, 'public/features/indicator_strategy/strategy_chrome.js'), 'utf8');
    assert.ok(cssSrc.includes('.tv-bp-fund-grp') && cssSrc.includes('.tv-bp-exec-seg') && cssSrc.includes('data-subtab="bulk_ledger"'), 'must hide dead manual controls & Bulk tab on Strategy accounts');
    assert.ok(cssSrc.includes('#tv-open-strat-launcher-btn') && cssSrc.includes('.tv-bp-pos-edit') && cssSrc.includes('.tv-bp-pos-rev'), 'must hide + Test Strategy and manual position edit/reverse icons on Strategy accounts');
    assert.ok(cssSrc.includes('@media (max-width: 680px)'), 'must ship mobile-responsive Strategy Cockpit rules');
    const tbSrc = fs.readFileSync(path.join(ROOT, 'public/features/indicator_strategy/tester_bridge.js'), 'utf8');
    assert.ok(tbSrc.includes("getRunMode(buf.name) !== 'backtest'"), 'tester_bridge must skip Headless outside Backtest mode');
    const smSrc = fs.readFileSync(path.join(ROOT, 'public/features/indicator_strategy/snapshot_manager.js'), 'utf8');
    assert.ok(smSrc.includes('ensureHydratedFromSnapshot'), 'snapshot_manager must hydrate real positions/history from saved snapshot');
});

test('TVStrategyPanelUI separates Run Deck from contextual Live/Replay Session Strip cleanly', () => {
    const bt = SPUI.renderTopBarHtml({ runMode: 'backtest', srcMode: 'headless', historyPolicy: 'fresh', isTvOnly: false, chartStudy: false, isReplayActive: false, comboOk: true, isTemp: true });
    assert.ok(bt.includes('class="tvsp-deck"') && !bt.includes('class="tvsp-session') && bt.includes('tv-pst-compare-btn'), 'Backtest must hide Session Strip and show Compare HL vs TV');

    const lv = SPUI.renderTopBarHtml({ runMode: 'live', srcMode: 'tv_chart', tvSignalCount: 12, historyPolicy: 'fresh', sessionStartLabel: 'Dec 24, 04:55 PM IST', isTvOnly: true, chartStudy: true, isReplayActive: false, comboOk: true, isTemp: true });
    assert.ok(lv.includes('class="tvsp-session"') && lv.includes('Since Dec 24, 04:55 PM IST') && lv.includes('data-hp="fresh"') && lv.includes('data-hp="include_history"') && lv.includes('id="tv-pst-pick-start"'));
    assert.ok(lv.includes('tvsp-tvfeed') && lv.includes('12 signals captured') && !lv.includes('tv-pst-compare-btn') && !lv.includes('tvsp-lcard'), 'Live must hide Headless dual-ledger cards and Compare HL vs TV');

    const rp = SPUI.renderTopBarHtml({ runMode: 'replay', srcMode: 'tv_chart', historyPolicy: 'include_history', sessionStartLabel: 'Dec 24, 04:55 PM IST', awaitingReplayCut: true, isTvOnly: true, chartStudy: true, isReplayActive: false, comboOk: true, isTemp: true });
    assert.ok(rp.includes('tvsp-session is-replay') && rp.includes('Awaiting Bar Replay cut') && rp.includes('Open Replay') && !rp.includes('tv-pst-compare-btn'));
});
