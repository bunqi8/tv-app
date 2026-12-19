/**
 * Runtime StrategyTesterUI Patches (Zero `<head>` Bytes)
 * ------------------------------------------------------
 * Wraps legacy `StrategyTesterUI` methods from outside `public/strategy_tester_ui.js`
 * so `<head>` budget stays untouched:
 *   1. `checkStrategyPresence()` — skips legacy `destroyAll()` while bridge manages live studies
 *   2. `renderTradeChains()` / `renderTradesList()` — 100-row pagination (no UI freeze on 40k+ chains)
 *   3. `formatCurrency()` / `formatCurrencyCompact()` — `$` for USD symbols/accounts, `₹` for INR
 */
(function (root) {
    'use strict';

    let _presencePatched = false;
    let _paginationPatched = false;
    let _currencyPatched = false;

    function patchPresence(bridge) {
        const ui = root.StrategyTesterUI;
        if (_presencePatched || !ui || typeof ui.checkStrategyPresence !== 'function') return false;
        _presencePatched = true;
        const origCheck = ui.checkStrategyPresence.bind(ui);
        ui.checkStrategyPresence = function () {
            bridge.purgeRemovedStrategies?.();
            if (bridge.hasActiveBuffer?.()) return;
            return origCheck();
        };
        return true;
    }

    function patchPagination() {
        const ui = root.StrategyTesterUI;
        if (_paginationPatched || !ui) return false;
        _paginationPatched = true;
        const PAGE_SIZE = 100;
        const makePager = (label, pageProp, total, page, totalPages) => {
            if (totalPages <= 1) return null;
            const d = document.createElement('div');
            d.style.cssText = 'display:flex;align-items:center;justify-content:space-between;padding:8px 10px;font-size:11px;color:#475569;border-top:1px solid #e2e8f0;';
            const s = page * PAGE_SIZE + 1, e = Math.min(total, (page + 1) * PAGE_SIZE);
            d.innerHTML = `<span>Showing ${s.toLocaleString()}–${e.toLocaleString()} of ${total.toLocaleString()} ${label}</span><div style="display:flex;gap:6px;align-items:center;"><button type="button" data-dir="-1" ${page <= 0 ? 'disabled' : ''} style="padding:3px 9px;border:1px solid #cbd5e1;border-radius:4px;background:#fff;cursor:pointer;font-size:11px;">← Prev</button><span>Page ${page + 1} / ${totalPages}</span><button type="button" data-dir="1" ${page >= totalPages - 1 ? 'disabled' : ''} style="padding:3px 9px;border:1px solid #cbd5e1;border-radius:4px;background:#fff;cursor:pointer;font-size:11px;">Next →</button></div>`;
            d.querySelectorAll('button').forEach((b) => b.addEventListener('click', (ev) => {
                ev.stopPropagation();
                ui[pageProp] = Math.max(0, Math.min(totalPages - 1, page + Number(b.getAttribute('data-dir'))));
                ui.renderActiveTab?.();
            }));
            return d;
        };
        if (typeof ui.renderTradeChains === 'function') {
            const origChains = ui.renderTradeChains.bind(ui);
            ui.renderTradeChains = function (body) {
                const cd = this.currentData;
                const closed = (cd && Array.isArray(cd.closedChains)) ? cd.closedChains : [];
                const open = (cd && Array.isArray(cd.openChains)) ? cd.openChains : [];
                const total = open.length + closed.length;
                if (!cd || total <= PAGE_SIZE) return origChains(body);
                const totalPages = Math.ceil(total / PAGE_SIZE);
                const page = Math.max(0, Math.min(totalPages - 1, Number(this._chainsPage || 0)));
                this._chainsPage = page;
                const slice = [...open, ...closed].slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
                this.currentData = { ...cd, openChains: slice.filter((c) => c && c.status === 'OPEN'), closedChains: slice.filter((c) => c && c.status !== 'OPEN') };
                try { origChains(body); } finally { this.currentData = cd; }
                const pager = makePager('chains', '_chainsPage', total, page, totalPages);
                if (pager && body && typeof body.appendChild === 'function') body.appendChild(pager);
            };
        }
        if (typeof ui.renderTradesList === 'function') {
            const origTrades = ui.renderTradesList.bind(ui);
            ui.renderTradesList = function (body) {
                const cd = this.currentData;
                const all = (cd && Array.isArray(cd.executedTrades)) ? cd.executedTrades : [];
                if (!cd || all.length <= PAGE_SIZE) return origTrades(body);
                const totalPages = Math.ceil(all.length / PAGE_SIZE);
                const page = Math.max(0, Math.min(totalPages - 1, Number(this._tradesPage || 0)));
                this._tradesPage = page;
                const slice = all.slice().reverse().slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
                this.currentData = { ...cd, executedTrades: slice };
                try { origTrades(body); } finally { this.currentData = cd; }
                const pager = makePager('trades (newest first)', '_tradesPage', all.length, page, totalPages);
                if (pager && body && typeof body.appendChild === 'function') body.appendChild(pager);
            };
        }
        return true;
    }

    function patchCurrency(bridge) {
        const ui = root.StrategyTesterUI;
        if (_currencyPatched || !ui || typeof ui.formatCurrency !== 'function') return false;
        _currencyPatched = true;
        const origFmt = ui.formatCurrency.bind(ui);
        const origCompact = typeof ui.formatCurrencyCompact === 'function' ? ui.formatCurrencyCompact.bind(ui) : null;
        ui.formatCurrency = function (num, showPlus = false) {
            if (bridge.resolveDisplayCurrency() === 'INR') return origFmt(num, showPlus);
            if (num === null || num === undefined || isNaN(num)) return '$0.00';
            const val = Number(num);
            const absStr = Math.abs(val).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
            if (val < 0) return `\u2212$${absStr}`;
            if (showPlus && val > 0) return `+$${absStr}`;
            return `$${absStr}`;
        };
        if (origCompact) {
            ui.formatCurrencyCompact = function (num) {
                if (bridge.resolveDisplayCurrency() === 'INR') return origCompact(num);
                if (num === null || num === undefined || isNaN(num)) return '$0';
                return `$${Number(num).toLocaleString('en-US')}`;
            };
        }
        return true;
    }

    function patchAll(bridge) {
        patchCurrency(bridge);
        patchPagination();
        patchPresence(bridge);
    }

    const api = { patchPresence, patchPagination, patchCurrency, patchAll };
    if (root) root.TVStrategyTesterPatches = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
