(function (root) {
    'use strict';

    const DB_NAME = 'tv_bulk_exec_ledger_v1';
    const STORE_RECORDS = 'records';
    const STORE_META = 'meta';
    const ACTIVE_KEY = 'active_close_id';
    const MAX_RECORDS = 250;

    let _records = [];
    let _activeCloseId = null;
    let _hydrated = false;
    let _initPromise = null;
    let _dbPromise = null;
    const _listeners = new Set();

    function _esc(s) {
        return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function _num(v, fb = 0) {
        const n = Number(v);
        return Number.isFinite(n) ? n : fb;
    }

    function _fmtSignedMoney(v, cur = '$') {
        const n = _num(v, 0);
        return `${n >= 0 ? '+' : '-'}${cur}${Math.abs(n).toFixed(2)}`;
    }

    function _fmtTime(ms) {
        if (!ms) return '—';
        try {
            const d = new Date(ms);
            const showYear = d.getFullYear() !== new Date().getFullYear();
            return d.toLocaleString('en-IN', {
                ...(showYear ? { year: 'numeric' } : {}),
                month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
            });
        } catch (_) {
            return new Date(ms).toISOString();
        }
    }

    function _openDb() {
        if (_dbPromise) return _dbPromise;
        if (typeof indexedDB === 'undefined') {
            _dbPromise = Promise.resolve(null);
            return _dbPromise;
        }
        _dbPromise = new Promise((resolve) => {
            try {
                const req = indexedDB.open(DB_NAME, 1);
                req.onupgradeneeded = () => {
                    const db = req.result;
                    if (!db.objectStoreNames.contains(STORE_RECORDS)) {
                        db.createObjectStore(STORE_RECORDS, { keyPath: 'id' });
                    }
                    if (!db.objectStoreNames.contains(STORE_META)) {
                        db.createObjectStore(STORE_META, { keyPath: 'key' });
                    }
                };
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => resolve(null);
            } catch (_) {
                resolve(null);
            }
        });
        return _dbPromise;
    }

    async function _idbPutRecord(rec) {
        const db = await _openDb();
        if (!db || !rec) return;
        return new Promise((resolve) => {
            try {
                const tx = db.transaction([STORE_RECORDS], 'readwrite');
                tx.objectStore(STORE_RECORDS).put(rec);
                tx.oncomplete = () => resolve();
                tx.onerror = () => resolve();
            } catch (_) { resolve(); }
        });
    }

    async function _idbDeleteRecord(id) {
        const db = await _openDb();
        if (!db || !id) return;
        return new Promise((resolve) => {
            try {
                const tx = db.transaction([STORE_RECORDS], 'readwrite');
                tx.objectStore(STORE_RECORDS).delete(id);
                tx.oncomplete = () => resolve();
                tx.onerror = () => resolve();
            } catch (_) { resolve(); }
        });
    }

    async function _idbClearRecords() {
        const db = await _openDb();
        if (!db) return;
        return new Promise((resolve) => {
            try {
                const tx = db.transaction([STORE_RECORDS, STORE_META], 'readwrite');
                tx.objectStore(STORE_RECORDS).clear();
                tx.objectStore(STORE_META).delete(ACTIVE_KEY);
                tx.oncomplete = () => resolve();
                tx.onerror = () => resolve();
            } catch (_) { resolve(); }
        });
    }

    async function _idbSetActiveId(id) {
        const db = await _openDb();
        if (!db) return;
        return new Promise((resolve) => {
            try {
                const tx = db.transaction([STORE_META], 'readwrite');
                const store = tx.objectStore(STORE_META);
                if (id) store.put({ key: ACTIVE_KEY, value: String(id) });
                else store.delete(ACTIVE_KEY);
                tx.oncomplete = () => resolve();
                tx.onerror = () => resolve();
            } catch (_) { resolve(); }
        });
    }

    function _emitChange() {
        const snap = getSnapshot();
        _listeners.forEach((cb) => {
            try { cb(snap); } catch (_) {}
        });
    }

    async function init() {
        if (_hydrated) return getSnapshot();
        if (_initPromise) return _initPromise;
        _initPromise = (async () => {
            const db = await _openDb();
            if (db) {
                await new Promise((resolve) => {
                    try {
                        const tx = db.transaction([STORE_RECORDS, STORE_META], 'readonly');
                        const rReq = tx.objectStore(STORE_RECORDS).getAll();
                        const mReq = tx.objectStore(STORE_META).get(ACTIVE_KEY);
                        tx.oncomplete = () => {
                            const rows = Array.isArray(rReq.result) ? rReq.result : [];
                            rows.sort((a, b) => Number(b.createdAtMs || 0) - Number(a.createdAtMs || 0));
                            _records = rows.slice(0, MAX_RECORDS);
                            const m = mReq.result;
                            const aid = m && m.value ? String(m.value) : null;
                            const found = aid ? _records.find(r => r.id === aid && !r.discarded) : null;
                            _activeCloseId = found ? found.id : null;
                            resolve();
                        };
                        tx.onerror = () => resolve();
                    } catch (_) { resolve(); }
                });
            }
            _hydrated = true;
            _emitChange();
            return getSnapshot();
        })();
        return _initPromise;
    }

    function _summarizeSymbolsAndLots(items) {
        const syms = new Set();
        let buy = 0;
        let sell = 0;
        let lots = 0;
        (items || []).forEach((it) => {
            const s = String(it?.symbol || '').split(':').pop().toUpperCase();
            if (s) syms.add(s);
            const sd = String(it?.side || it?.type || '').toUpperCase();
            if (sd.includes('BUY')) buy += 1;
            else if (sd.includes('SELL')) sell += 1;
            lots += _num(it?.lots ?? it?.volume, 0);
        });
        const symArr = Array.from(syms);
        return {
            symbols: symArr,
            symbolSummary: symArr.length <= 2 ? symArr.join(', ') : `${symArr[0]} +${symArr.length - 1}`,
            sideCounts: { buy, sell },
            totalLots: Number(lots.toFixed(4)),
        };
    }

    function _pruneAndSave(rec, isActiveClose = false) {
        _records = [rec, ..._records.filter(r => r.id !== rec.id)].slice(0, MAX_RECORDS);
        if (isActiveClose) {
            _activeCloseId = rec.id;
            _idbSetActiveId(rec.id).catch(() => {});
        }
        _idbPutRecord(rec).catch(() => {});
        _emitChange();
        return rec;
    }

    function recordBulkClose({ receipt, summaryText = '', brokerKey = 'mt5' } = {}) {
        if (!receipt) return null;
        const sl = receipt.slippage || {};
        const items = Array.isArray(sl.items) ? sl.items : [];
        const meta = _summarizeSymbolsAndLots(items);
        const now = Date.now();
        const id = receipt._ledgerId || `blk_close_${now}_${Math.random().toString(36).slice(2, 6)}`;
        receipt._ledgerId = id;
        const rec = {
            id,
            kind: 'close',
            createdAtMs: Number((receipt.timing && receipt.timing.executedAtMs) || now),
            discarded: false,
            accountLabel: String(receipt.accBadgeLabel || 'Account'),
            brokerKey: String(brokerKey || 'mt5'),
            currencySym: String(receipt.currencySym || '$'),
            symbolSummary: meta.symbolSummary || 'Mixed',
            symbols: meta.symbols,
            sideCounts: meta.sideCounts,
            totalLots: meta.totalLots,
            totalOrders: Number(receipt.closed || 0) + Number(receipt.failed || 0),
            succeededCount: Number(receipt.closed || 0),
            failedCount: Number(receipt.failed || 0),
            cancelledCount: Number(receipt.cancelled || 0),
            summaryText: String(summaryText || sl.toastClause || `Exited ${receipt.closed} trades`),
            timing: receipt.timing || null,
            financial: {
                expectedGross: sl.totalExpectedGross ?? null,
                actualGross: sl.totalActualGross ?? null,
                slippageMoney: sl.totalSlippageMoney ?? 0,
                slippagePts: sl.totalSlippagePts ?? 0,
                balanceBefore: sl.balanceBefore ?? null,
                balanceAfter: sl.balanceAfter ?? null,
            },
            items: items.map((it, idx) => ({
                seq: Number(it.seq || idx + 1),
                ticket: it.ticket,
                symbol: it.symbol,
                side: it.side,
                lots: _num(it.lots, 0),
                requestedPrice: _num(it.expectedPrice, 0),
                fillPrice: it.closePrice != null ? _num(it.closePrice, 0) : null,
                expectedPnl: it.expectedPnl ?? null,
                realizedProfit: it.realizedProfit ?? null,
                slipPts: it.slipPts ?? null,
                slipMoney: it.slipMoney ?? null,
                status: it.closePrice != null ? 'closed' : 'filled',
            })),
            receipt,
        };
        return _pruneAndSave(rec, true);
    }

    function recordBulkOpen({ placed = [], failed = [], requestedOrders = [], timing = null, accBadgeLabel = 'Account', currencySym = '$', brokerKey = 'mt5', summaryText = '' } = {}) {
        const items = [];
        const okList = Array.isArray(placed) ? placed : [];
        const failList = Array.isArray(failed) ? failed : [];
        okList.forEach((p, idx) => {
            const req = requestedOrders[idx] || {};
            const reqPx = _num(req.price || p.requested_price || p.price_open, 0);
            const fillPx = _num(p.price || p.open_price, 0);
            items.push({
                seq: idx + 1,
                ticket: p.ticket || p.order || null,
                symbol: String(p.symbol || req.symbol || '').split(':').pop().toUpperCase(),
                side: String(p.type || p.side || req.type || 'BUY').toUpperCase(),
                lots: _num(p.lots || p.volume || req.lots, 0),
                requestedPrice: reqPx,
                fillPrice: fillPx,
                slipPts: (reqPx > 0 && fillPx > 0) ? Math.round((fillPx - reqPx) * 100) : null,
                status: p.pending ? 'pending' : 'opened',
            });
        });
        failList.forEach((f, idx) => {
            items.push({
                seq: okList.length + idx + 1,
                ticket: f.ticket || null,
                symbol: String(f.symbol || '').split(':').pop().toUpperCase(),
                side: String(f.type || '').toUpperCase(),
                lots: _num(f.lots, 0),
                requestedPrice: _num(f.price, 0),
                fillPrice: null,
                status: 'failed',
                error: f.error || 'Rejected',
            });
        });
        const meta = _summarizeSymbolsAndLots(items.length ? items : requestedOrders);
        const now = Date.now();
        const id = `blk_open_${now}_${Math.random().toString(36).slice(2, 6)}`;
        const rec = {
            id,
            kind: 'open',
            createdAtMs: Number((timing && timing.executedAtMs) || now),
            discarded: true,
            accountLabel: String(accBadgeLabel || 'Account'),
            brokerKey: String(brokerKey || 'mt5'),
            currencySym: String(currencySym || '$'),
            symbolSummary: meta.symbolSummary || 'Mixed',
            symbols: meta.symbols,
            sideCounts: meta.sideCounts,
            totalLots: meta.totalLots,
            totalOrders: okList.length + failList.length,
            succeededCount: okList.length,
            failedCount: failList.length,
            cancelledCount: 0,
            summaryText: String(summaryText || `Placed ×${okList.length} ${meta.symbolSummary} (${meta.totalLots} lots)`),
            timing,
            financial: null,
            items,
        };
        return _pruneAndSave(rec, false);
    }

    function discardActiveCloseSummary(id = null, ui = null) {
        const targetId = id || _activeCloseId;
        if (targetId) {
            const rec = _records.find(r => r.id === targetId);
            if (rec) {
                rec.discarded = true;
                _idbPutRecord(rec).catch(() => {});
            }
            if (_activeCloseId === targetId) {
                _activeCloseId = null;
                _idbSetActiveId(null).catch(() => {});
            }
        } else {
            _activeCloseId = null;
            _idbSetActiveId(null).catch(() => {});
        }
        if (ui) ui._deferredExitNotice = null;
        if (root && root.TVNotify && typeof root.TVNotify.dismiss === 'function') {
            root.TVNotify.dismiss('tv-exit-all-slippage-bar');
        }
        _emitChange();
        return true;
    }

    function deleteRecord(id) {
        if (!id) return;
        if (_activeCloseId === id) discardActiveCloseSummary(id);
        _records = _records.filter(r => r.id !== id);
        _idbDeleteRecord(id).catch(() => {});
        _emitChange();
    }

    function clearHistory() {
        _records = [];
        _activeCloseId = null;
        if (root && root.TVNotify && typeof root.TVNotify.dismiss === 'function') {
            root.TVNotify.dismiss('tv-exit-all-slippage-bar');
        }
        _idbClearRecords().catch(() => {});
        _emitChange();
    }

    function getActiveCloseRecord() {
        if (!_activeCloseId) return null;
        return _records.find(r => r.id === _activeCloseId && !r.discarded) || null;
    }

    function getSnapshot() {
        return {
            hydrated: _hydrated,
            activeCloseId: _activeCloseId,
            activeClose: getActiveCloseRecord(),
            records: _records.slice(),
            count: _records.length,
        };
    }

    async function restoreActiveNotice(ui) {
        await init();
        const active = getActiveCloseRecord();
        if (!active || !active.receipt) return null;
        if (ui) {
            ui._lastExitAllReceipt = active.receipt;
            ui._lastExitAllReceiptAt = active.createdAtMs;
        }
        if (root.TVExitAllSlippage && typeof root.TVExitAllSlippage.showPersistentNotice === 'function') {
            root.TVExitAllSlippage.showPersistentNotice(ui, active.summaryText, active.receipt.slippage, active.receipt, { fromRestore: true });
        }
        return active;
    }

    function openRecordDetails(id, ui = null) {
        const rec = _records.find(r => r.id === id);
        if (!rec) return;
        const targetUi = ui || root.TradeUIInstance || null;
        if (rec.kind === 'close' && rec.receipt && targetUi && typeof targetUi._renderExitAllReceiptModal === 'function') {
            targetUi._renderExitAllReceiptModal(rec.receipt);
            return;
        }
        // Build synthetic receipt view for Bulk Open or legacy record without receipt object
        const pseudoReceipt = rec.receipt || {
            kind: rec.kind,
            _ledgerId: rec.id,
            closed: rec.succeededCount,
            failed: rec.failedCount,
            cancelled: rec.cancelledCount,
            accBadgeLabel: rec.accountLabel,
            currencySym: rec.currencySym || '$',
            timing: rec.timing || { diffMs: 0 },
            slippage: {
                currencySym: rec.currencySym || '$',
                totalExpectedGross: rec.financial ? rec.financial.expectedGross : 0,
                totalActualGross: rec.financial ? rec.financial.actualGross : null,
                totalSlippageMoney: rec.financial ? rec.financial.slippageMoney : 0,
                totalSlippagePts: rec.financial ? rec.financial.slippagePts : 0,
                hasEstimate: Boolean(rec.financial),
                items: (rec.items || []).map(it => ({
                    seq: it.seq,
                    ticket: it.ticket,
                    symbol: it.symbol,
                    side: it.side,
                    lots: it.lots,
                    expectedPrice: it.requestedPrice,
                    closePrice: it.fillPrice,
                    expectedPnl: it.expectedPnl ?? 0,
                    realizedProfit: it.realizedProfit ?? null,
                    slipPts: it.slipPts,
                    slipMoney: it.slipMoney,
                }))
            }
        };
        if (targetUi && typeof targetUi._renderExitAllReceiptModal === 'function') {
            targetUi._renderExitAllReceiptModal(pseudoReceipt);
        }
    }

    function renderPanelTabHtml(theme, filterKind = 'all', query = '', pgState = null) {
        const q = String(query || '').trim().toUpperCase();
        const activeClose = getActiveCloseRecord();
        const filtered = _records.filter((r) => {
            if (filterKind !== 'all' && r.kind !== filterKind) return false;
            if (!q) return true;
            return String(r.symbolSummary || '').toUpperCase().includes(q)
                || String(r.accountLabel || '').toUpperCase().includes(q)
                || String(r.summaryText || '').toUpperCase().includes(q);
        });
        const pillCss = (on) => `height:24px;padding:0 10px;border-radius:6px;border:1px solid ${on ? theme.accent : theme.border};background:${on ? theme.accent : theme.pillBg};color:${on ? '#fff' : theme.text};font-size:11px;font-weight:700;cursor:pointer;`;
        const activeBanner = activeClose ? `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:8px 12px;margin-bottom:8px;border-radius:8px;border:1px solid ${theme.accent};background:${theme.isDark ? 'rgba(41,98,255,0.12)' : '#eef4ff'};">
                <div style="font-size:11.5px;color:${theme.text};">
                    <strong style="color:${theme.accent};">ACTIVE BULK CLOSE SUMMARY:</strong> ${_esc(activeClose.summaryText)}
                </div>
                <div style="display:flex;gap:6px;">
                    <button type="button" class="tv-bp-btn tv-bl-inspect" data-id="${_esc(activeClose.id)}" style="height:24px;padding:0 9px;background:${theme.accent};color:#fff;">Receipt</button>
                    <button type="button" class="tv-bp-btn tv-bl-discard-active" data-id="${_esc(activeClose.id)}" style="height:24px;padding:0 9px;background:#f23645;color:#fff;">Discard Summary</button>
                </div>
            </div>` : '';

        const kit = typeof window !== 'undefined' ? window.TVBrokerUIKit : null;
        const pg = (kit && typeof kit.paginate === 'function')
            ? kit.paginate(filtered, pgState?.page || 1, pgState?.pageSize || 50)
            : { rows: filtered, total: filtered.length, page: 1, pageSize: 50, totalPages: 1, start: 0, end: filtered.length };
        const rowsHtml = pg.rows.length ? pg.rows.map((r) => {
            const isClose = r.kind === 'close';
            const net = r.financial && r.financial.actualGross != null ? _fmtSignedMoney(r.financial.actualGross, r.currencySym) : '—';
            const slip = r.financial && r.financial.slippageMoney != null ? `${_fmtSignedMoney(r.financial.slippageMoney, r.currencySym)} (${_num(r.financial.slippagePts, 0)} pts)` : '—';
            const tMs = _num(r.timing && r.timing.diffMs, 0);
            const rate = r.timing && r.timing.ratePerSec ? `${Number(r.timing.ratePerSec).toFixed(1)}/s` : '';
            const speed = tMs > 0 ? `${tMs}ms${rate ? ` · ${rate}` : ''}` : '—';
            const activeBadge = (!r.discarded && r.id === _activeCloseId) ? ' <span class="tv-bp-pill" style="background:rgba(41,98,255,0.16);color:#2962ff;">Pinned</span>' : '';
            return `
                <tr>
                    <td style="border-bottom:1px solid ${theme.border};white-space:nowrap;">${_esc(_fmtTime(r.createdAtMs))}</td>
                    <td style="border-bottom:1px solid ${theme.border};"><span class="tv-bp-pill" style="background:${isClose ? 'rgba(242,54,69,0.14)' : 'rgba(8,153,129,0.14)'};color:${isClose ? '#f23645' : '#089981'};font-weight:800;">${isClose ? 'BULK CLOSE' : 'BULK OPEN'}</span>${activeBadge}</td>
                    <td style="border-bottom:1px solid ${theme.border};">${_esc(r.accountLabel)}</td>
                    <td style="border-bottom:1px solid ${theme.border};"><strong>${_esc(r.symbolSummary)}</strong> <span style="color:${theme.muted};font-size:10.5px;">B:${r.sideCounts?.buy || 0} S:${r.sideCounts?.sell || 0}</span></td>
                    <td style="border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;">${r.succeededCount}/${r.totalOrders} · ${r.totalLots} lots</td>
                    <td style="border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;">${_esc(isClose ? `${net} | ${slip}` : r.summaryText)}</td>
                    <td style="border-bottom:1px solid ${theme.border};font-variant-numeric:tabular-nums;">${_esc(speed)}</td>
                    <td style="border-bottom:1px solid ${theme.border};text-align:right;white-space:nowrap;">
                        <button type="button" class="tv-bp-btn tv-bl-inspect" data-id="${_esc(r.id)}" style="height:22px;padding:0 8px;background:${theme.pillBg};color:${theme.text};border-color:${theme.border};">Details</button>
                        <button type="button" class="tv-bp-btn tv-bl-del" data-id="${_esc(r.id)}" style="height:22px;padding:0 7px;background:transparent;color:#f23645;border-color:${theme.border};">Del</button>
                    </td>
                </tr>`;
        }).join('') : `<tr><td colspan="8" style="padding:18px;text-align:center;color:${theme.muted};">No bulk open/close operations recorded yet.</td></tr>`;

        return `
            <div class="tv-bl-wrap" style="padding:8px 10px;">
                ${activeBanner}
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
                    <div style="display:flex;gap:6px;align-items:center;">
                        <button type="button" class="tv-bl-filter" data-kind="all" style="${pillCss(filterKind === 'all')}">All (${_records.length})</button>
                        <button type="button" class="tv-bl-filter" data-kind="close" style="${pillCss(filterKind === 'close')}">Bulk Close</button>
                        <button type="button" class="tv-bl-filter" data-kind="open" style="${pillCss(filterKind === 'open')}">Bulk Open</button>
                    </div>
                    <div style="display:flex;gap:6px;align-items:center;">
                        ${_records.length ? `<button type="button" class="tv-bp-btn tv-bl-clear" style="height:24px;padding:0 9px;background:transparent;color:#f23645;border-color:${theme.border};">Clear History</button>` : ''}
                    </div>
                </div>
                <table class="tv-bp-table">
                    <thead><tr>
                        <th>Time</th><th>Type</th><th>Account</th><th>Symbols</th><th>Count / Lots</th><th>Summary / Slippage</th><th>Timing / Rate</th><th style="text-align:right;">Actions</th>
                    </tr></thead>
                    <tbody>${rowsHtml}</tbody>
                </table>
                ${kit && typeof kit.renderPaginationHtml === 'function' ? kit.renderPaginationHtml('bulk_ledger', pg, theme) : ''}
            </div>`;
    }

    const api = {
        init,
        recordBulkClose,
        recordBulkOpen,
        discardActiveCloseSummary,
        deleteRecord,
        clearHistory,
        getActiveCloseRecord,
        getSnapshot,
        restoreActiveNotice,
        openRecordDetails,
        renderPanelTabHtml,
        openPanelTab: (ui) => {
            const targetUi = ui || (root && root.TradeUIInstance) || null;
            if (targetUi && !targetUi.isBottomPanelOpen && typeof targetUi.toggleBottomTradingPanel === 'function') {
                targetUi.toggleBottomTradingPanel(true);
            }
            const bp = root && root.TVBrokerPanel;
            if (!bp) return;
            const bKey = (root.TradingEngine && root.TradingEngine.getActiveBrokerKey && root.TradingEngine.getActiveBrokerKey()) || bp.activeBroker || 'mt5';
            if (bp.subTabs) bp.subTabs[bKey] = 'bulk_ledger';
            bp.mobileSubtabsOpen = false;
            bp.renderOrPatch?.(bKey, true);
        },
        handlePanelClick: (e, slot, panel, brokerKey) => {
            const t = e && e.target;
            if (!t || !t.closest || !slot) return false;
            const match = (sel) => {
                const el = t.closest(sel);
                return el && slot.contains(el) ? el : null;
            };
            const filterEl = match('.tv-bl-filter');
            if (filterEl) {
                panel.bulkLedgerFilter = filterEl.getAttribute('data-kind') || 'all';
                panel.renderOrPatch(brokerKey, true);
                return true;
            }
            const inspectEl = match('.tv-bl-inspect');
            if (inspectEl) {
                const bid = inspectEl.getAttribute('data-id');
                if (bid) openRecordDetails(bid, (root && root.TradeUIInstance) || null);
                return true;
            }
            const discEl = match('.tv-bl-discard-active');
            if (discEl) {
                discardActiveCloseSummary(discEl.getAttribute('data-id') || null, (root && root.TradeUIInstance) || null);
                panel.renderOrPatch(brokerKey, true);
                return true;
            }
            const delEl = match('.tv-bl-del');
            if (delEl) {
                const bid = delEl.getAttribute('data-id');
                if (bid) deleteRecord(bid);
                panel.renderOrPatch(brokerKey, true);
                return true;
            }
            if (match('.tv-bl-clear')) {
                clearHistory();
                panel.renderOrPatch(brokerKey, true);
                return true;
            }
            return false;
        },
        subscribe: (fn) => {
            if (typeof fn === 'function') _listeners.add(fn);
            return () => _listeners.delete(fn);
        },
    };

    if (root) {
        root.TVBulkOrderLedger = api;
        init().then(() => restoreActiveNotice(root.TradeUIInstance || null)).catch(() => {});
    }
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null));
