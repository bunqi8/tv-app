import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeStorage(init = {}) {
    const map = new Map(Object.entries(init));
    return {
        getItem: (k) => map.has(k) ? map.get(k) : null,
        setItem: (k, v) => { map.set(k, String(v)); },
        removeItem: (k) => { map.delete(k); },
        clear: () => { map.clear(); },
    };
}

test('TradingEngine.setBrokerMode never persists paper to localStorage and syncs once with PaperTrading', () => {
    const events = [];
    const ls = makeStorage({ tv_trading_broker_mode: 'paper' });
    const ss = makeStorage();
    const sb = {
        window: {},
        localStorage: ls,
        sessionStorage: ss,
        PaperTrading: {
            onUpdate: () => {},
            isTabPaperMode: () => ss.getItem('tv_tab_paper_mode') === '1',
            setTabPaperMode: (on, id) => {
                events.push(['setTabPaperMode', on, id]);
                if (on) ss.setItem('tv_tab_paper_mode', '1');
                else { ss.removeItem('tv_tab_paper_mode'); if (ls.getItem('tv_trading_broker_mode') === 'paper') ls.setItem('tv_trading_broker_mode', 'auto'); }
            },
        },
        TradeUI: {
            isPanelOpen: false,
            renderOnChartWidget: () => events.push(['renderOnChartWidget']),
        },
        console,
        CustomEvent: class CustomEvent { constructor(t, o) { this.type = t; this.detail = o?.detail; } },
    };
    sb.window = sb;
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/trade_manager.js'), 'utf8'), sb);

    // Boot ignores stale localStorage 'paper' when per-tab sessionStorage flag is absent
    assert.equal(sb.TradingEngine.activeBrokerMode, 'auto');

    // Enabling Paper delegates cleanly once without double renderOnChartWidget
    sb.TradingEngine.setBrokerMode('paper', 'paper_2');
    assert.equal(sb.TradingEngine.activeBrokerMode, 'paper');
    assert.equal(ss.getItem('tv_tab_paper_mode'), '1');
    assert.deepEqual(events, [['setTabPaperMode', true, 'paper_2']]);

    // Exiting Paper scrubs stale localStorage 'paper' -> 'auto' and clears sessionStorage
    events.length = 0;
    sb.TradingEngine.setBrokerMode('auto');
    assert.equal(sb.TradingEngine.activeBrokerMode, 'auto');
    assert.equal(ss.getItem('tv_tab_paper_mode'), null);
    assert.equal(ls.getItem('tv_trading_broker_mode'), 'auto');
    assert.deepEqual(events, [['setTabPaperMode', false, undefined]]);
});

test('paper_accounts.js setTabPaperMode syncs all UI surfaces, clears inspectedPaperAccountId, and handles MT5 split-brain switch', () => {
    const src = fs.readFileSync(path.join(ROOT, 'public/features/paper_accounts.js'), 'utf8');
    // Verify atomic surface sync inside setTabPaperMode
    assert.match(src, /window\.TVBrokerPanel\.inspectedPaperAccountId = null;/);
    assert.match(src, /window\.TVBottomDock\?\.syncTradingControls\?\.\(\);/);
    assert.match(src, /window\.TVConnectionHealth\?\.refresh\?\.\(\);/);
    assert.match(src, /tv_paper_mode_changed/);
    // Verify stale localStorage 'paper' scrubbing on exit
    assert.match(src, /localStorage\.getItem\('tv_trading_broker_mode'\) === 'paper'\) localStorage\.setItem\('tv_trading_broker_mode', 'auto'\)/);
    // Verify MT5 switcher checks isTabPaperMode() instead of only activeBrokerMode
    assert.match(src, /window\.PaperTrading\?\.isTabPaperMode\?\.\(\) \|\| window\.TradingEngine\?\.activeBrokerMode === 'paper'/);
    // Verify selectTabAccount(id, true) delegates cleanly to setTabPaperMode(true, id)
    assert.match(src, /if \(enablePaperMode\) \{ this\.setTabPaperMode\(true, accountId\); return true; \}/);

    // Verify broker_panel includes Paper-mode state in computeStructureSignature, listens to tv_paper_mode_changed,
    // and drives both Exit Paper and Active/Set Active from TradingEngine.getActiveBrokerKey() === 'paper'
    const bpSrc = fs.readFileSync(path.join(ROOT, 'public/features/broker_panel.js'), 'utf8');
    assert.match(bpSrc, /const pmSig = \(brokerKey === 'paper'\) \? .*'PM1' : 'PM0'/);
    assert.match(bpSrc, /const toolbarOnlySig = `\$\{brokerKey\}:\$\{cbToolbarSig\}:/);
    assert.match(bpSrc, /tv_paper_mode_changed.*_tvToolbarSig = ''/);
    assert.match(bpSrc, /const isPaperExecOnTab = Boolean\(window\.TradingEngine\?\.getActiveBrokerKey/);
});
