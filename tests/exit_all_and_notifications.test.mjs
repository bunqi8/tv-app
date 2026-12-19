import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SLIP_SRC = fs.readFileSync(path.join(REPO, 'public/features/exit_all_slippage.js'), 'utf8');
const FR_SRC = fs.readFileSync(path.join(REPO, 'public/flight_recorder.js'), 'utf8');
const DOM_SRC = fs.readFileSync(path.join(REPO, 'public/features/draft_order_modes.js'), 'utf8');

function createDomStub() {
    const byId = new Map();
    const styles = [];
    const makeEl = (tag = 'div') => {
        const el = {
            tagName: String(tag).toUpperCase(),
            children: [],
            attributes: {},
            style: { cssText: '', setProperty: () => {} },
            className: '',
            textContent: '',
            _innerHTML: '',
            parentNode: null,
            parentElement: null,
            classList: { toggle: () => {}, add: () => {}, remove: () => {}, contains: () => false },
            set id(v) { this._id = v; if (v) byId.set(v, this); },
            get id() { return this._id || ''; },
            set innerHTML(v) { this._innerHTML = String(v || ''); },
            get innerHTML() { return this._innerHTML; },
            setAttribute(k, v) { this.attributes[k] = String(v); },
            getAttribute(k) { return this.attributes[k] || null; },
            appendChild(c) { if (c) { c.parentNode = this; c.parentElement = this; this.children.push(c); } return c; },
            append(...args) { args.forEach(a => this.appendChild(a)); },
            insertBefore(c) { return this.appendChild(c); },
            remove() { if (this.parentNode && Array.isArray(this.parentNode.children)) { const i = this.parentNode.children.indexOf(this); if (i >= 0) this.parentNode.children.splice(i, 1); } if (this.id) byId.delete(this.id); },
            querySelector(sel) {
                if (sel === '.tv-nb-text') return this._txtEl || null;
                if (sel === '.tv-nb-msg') return this._msgEl || null;
                if (sel === '#tv-exit-receipt-list') { this._listEl = this._listEl || makeEl('div'); return this._listEl; }
                return null;
            },
            querySelectorAll() { return []; }
        };
        return el;
    };
    const head = makeEl('head');
    const body = makeEl('body');
    const doc = {
        head,
        body,
        createElement: (t) => makeEl(t),
        getElementById: (id) => byId.get(id) || null,
        querySelector: (sel) => {
            const mId = sel.match(/\[data-notice-id="([^"]+)"\]/);
            if (mId) return (byId.get('tv-app-notice-stack')?.children || []).find(c => c.getAttribute('data-notice-id') === mId[1]) || null;
            const mGk = sel.match(/\[data-group-key="([^"]+)"\]/);
            if (mGk) return (byId.get('tv-app-notice-stack')?.children || []).find(c => c.getAttribute('data-group-key') === mGk[1]) || null;
            return null;
        },
        querySelectorAll: (sel) => {
            if (sel.includes('.tv-nb-bar')) return (byId.get('tv-app-notice-stack')?.children || []).filter(c => c.className.includes('tv-nb-bar'));
            return [];
        }
    };
    return { doc, byId, styles };
}

test('exit_all_slippage computes worst-slippage stats, liveQuotes fallback, timing strip, and deferred notice', () => {
    const { doc, byId } = createDomStub();
    const notices = [];
    const dismissed = [];
    const win = {
        MT5API: { liveQuotes: { BTCUSD: { bid: 45100.5, ask: 45110.5 } } },
        TVNotify: {
            show: (o) => notices.push(o),
            dismiss: (id) => dismissed.push(id)
        },
        document: doc
    };
    win.window = win;
    vm.runInNewContext(SLIP_SRC, {
        window: win, document: doc,
        Array, Set, Map, Number, String, Boolean, Math, Date, Object
    });

    const ui = {
        currentSymbol: 'XAUUSD',
        currentBid: 3650.61,
        currentAsk: 3650.90,
        _normalizeCleanSymbol: (s) => String(s || '').split(':').pop().toUpperCase(),
        _getSymbolDecimals: () => 2,
        _escHtml: (v) => String(v ?? ''),
        _estimatePositionPnlAtPrice: (p, px) => Number(((px - p.open_price) * (p.lots || 0.01) * 100).toFixed(4)),
        closeExitAllConfirmModal: () => {}
    };

    // 6 XAUUSD BUY positions (bulk > 4) + 1 non-chart BTCUSD check
    const pos = Array.from({ length: 6 }, (_, i) => ({
        ticket: 993400 + i,
        symbol: 'XAUUSD',
        type: 'BUY',
        lots: 0.01,
        open_price: 3651.00,
        current_price: 3650.50,
        swap: 0,
        profit: -0.50
    }));
    const snaps = win.TVExitAllSlippage.snapshotPositions(ui, [
        ...pos,
        { ticket: 7001, symbol: 'BTCUSD', type: 'BUY', lots: 0.01, open_price: 45000, current_price: 44900, profit: -1 }
    ]);
    assert.equal(snaps[0].expectedExitPx, 3650.61);
    assert.equal(snaps[6].expectedExitPx, 45100.5);

    const resps = pos.map((p, i) => ({
        success: true,
        ticket: p.ticket,
        fill_price: i >= 4 ? 3650.21 : 3650.61,
        point: 0.01,
        realized_profit: i >= 4 ? -0.79 : -0.39
    }));
    const sum = win.TVExitAllSlippage.summarizeSlippage(ui, { preSnapshots: snaps.slice(0, 6), closeResponses: resps, currencySym: '$' });
    assert.equal(sum.slippedCount, 2);
    assert.equal(Math.round(sum.totalSlippagePts), -80);
    assert.equal(Math.round(sum.worstSlipPts), -40);
    assert.equal(Number(sum.totalSlippageMoney.toFixed(2)), -0.80);

    // Receipt modal dismisses active progress notice, renders timing & Worst Slip sort, and defers completion notice until modal closes
    const receipt = {
        closed: 6, failed: 0, cancelled: 0, accBadgeLabel: 'Deriv-Demo', currencySym: '$',
        slippage: sum,
        timing: { calledAtMs: 1700000000100, executedAtMs: 1700000004350, diffMs: 4250, serverExecMs: 3900, execTransport: 'mql5_async', ratePerSec: 38.4 }
    };
    win.TVExitAllSlippage.renderReceiptModal(ui, receipt);
    assert.equal(dismissed.includes('tv-exit-all-slippage-bar'), true);
    const modal = byId.get('tv-exit-all-confirm-modal');
    assert.match(modal.style.cssText, /width:\s*100%/);
    assert.match(modal.innerHTML, /Diff 4\.25s/);
    assert.match(modal.innerHTML, /⚡ MQL5 Async · 38\/s/);
    assert.match(modal.innerHTML, /MT5 3\.90s/);
    assert.match(modal.innerHTML, /Sort: Worst Slip/);
    const listHtml = modal._listEl.innerHTML;
    // First rendered row must be #5 or #6 (slipped -40p) due to Worst Slip default sort on bulk exits
    assert.equal(listHtml.indexOf('#993404') < listHtml.indexOf('#993400'), true);

    // Show notice while modal is open -> defers instead of overlapping modal; flushes when Done clicked
    win.TVExitAllSlippage.showPersistentNotice(ui, 'Exited 6 trades · Slippage Cost', sum, receipt);
    assert.equal(notices.length, 0);
    win.TVExitAllSlippage.flushDeferredNotice(ui);
    assert.equal(notices.length, 1);
    assert.equal(notices[0].execKind, 'closed');
    assert.equal(notices[0].actions[0].label, 'Receipt');
});

test('TVNotify caps mega-batch merge strings cleanly, sets z-index below modals, and fixes Slippage pill match', () => {
    const { doc, byId } = createDomStub();
    doc.addEventListener = () => {};
    doc.documentElement = { getAttribute: () => null, classList: { contains: () => false } };
    const win = {
        document: doc,
        requestAnimationFrame: (fn) => fn(),
        CSS: { escape: (s) => s },
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => {},
        fetch: async () => ({ ok: true, json: async () => ({}) })
    };
    win.window = win;
    // Load flight_recorder.js with minimal DOM/window stubs
    vm.runInNewContext(FR_SRC, {
        window: win, document: doc,
        requestAnimationFrame: (fn) => fn(),
        setTimeout: () => 1, clearTimeout: () => {},
        setInterval: () => 1, clearInterval: () => {},
        CSS: win.CSS, console,
        Storage: class { setItem() {} getItem() { return null; } },
        localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
        navigator: {}, location: { href: 'http://localhost/' },
        performance: { now: () => 0 },
        Array, Set, Map, Number, String, Boolean, Math, Date, Object, Promise, Error, CustomEvent: class {}
    });

    const frCss = doc.head.children.find(c => c.id === 'tv-unified-notice-styles')?.textContent || '';
    assert.match(frCss, /#tv-top-notice-hub\{z-index:2147483600\}/);
    assert.match(frCss, /max-width:min\(540px,calc\(100vw - 24px\)\)/);
    assert.match(frCss, /@media\(max-width:720px\)/);

    // Simulate 183 batch closes -> message must stay compact (+181 more) instead of 183 concatenated strings
    for (let i = 1; i <= 183; i++) {
        win.TVNotify.show({
            type: 'success',
            batchTitle: 'Positions Closed',
            groupKey: 'mt5_batch:closed',
            mergeItem: `SELL XAUUSD +$1.00 (#990${i})`,
            message: `Closed #990${i}`
        });
    }
    const stack = byId.get('tv-app-notice-stack');
    const bar = stack.children.find(c => c.getAttribute('data-group-key') === 'mt5_batch:closed');
    assert.ok(bar);
    assert.match(bar._rawMsg, /^\(183\) Positions Closed:/);
    assert.match(bar._rawMsg, /\(\+181 more\)$/);
    assert.equal(bar._rawMsg.length < 220, true);

    // Verify inferExecKind regex fix directly from draft_order_modes.js source
    assert.match(DOM_SRC, /\\bsl\\b\|\\btp\\b/);
    assert.match(DOM_SRC, /\\b\(closed\|exited\|cancelled\|canceled\|reverse\)\\b/);
});
