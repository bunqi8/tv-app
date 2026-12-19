(function (root) {
    'use strict';

    const BURST_WINDOW_MS = 240;
    const MAX_COALESCED_SAMPLES = 4;

    function _num(v, fallback = 0) {
        const n = Number(v);
        return Number.isFinite(n) ? n : fallback;
    }

    function _fmtSignedMoney(val) {
        const n = _num(val, 0);
        const abs = Math.abs(n).toFixed(2);
        return `${n >= 0 ? '+' : '-'}$${abs}`;
    }

    function _fmtSignedPts(pts) {
        const n = Math.round(_num(pts, 0));
        return `${n >= 0 ? '+' : ''}${n} pts`;
    }

    function _fmtPrice(px, digits = 2) {
        const n = Number(px);
        if (!Number.isFinite(n) || n <= 0) return '';
        const d = Number.isFinite(Number(digits)) ? Math.max(0, Math.min(8, Number(digits))) : 2;
        return n.toFixed(d);
    }

    function _fmtDuration(ms) {
        const v = Math.max(0, Math.round(_num(ms, 0)));
        if (v < 1000) return `${v}ms`;
        return `${(v / 1000).toFixed(v >= 10000 ? 1 : 2)}s`;
    }

    function parseRawTradeLine(msg) {
        const text = String(msg || '').trim();
        if (!text) return null;
        // Examples:
        // "BUY XAUUSD +$140.44 (#9921021898)"
        // "BUY 0.01 XAUUSD @ 3648.50"
        // "BUY 0.01 XAUUSD (3648.50)"
        const sideMatch = /\b(BUY|SELL)\b/i.exec(text);
        if (!sideMatch) return null;
        const side = sideMatch[1].toUpperCase();
        const lotsMatch = /\b(BUY|SELL)\s+(\d+(?:\.\d+)?)\s+([A-Z0-9_.\-]+)/i.exec(text);
        const symProfitMatch = /\b(BUY|SELL)\s+([A-Z0-9_.\-]+)\s*([+\-]\s*\$?\s*\d+(?:\.\d+)?)/i.exec(text);
        const profitMatch = /([+\-])\s*\$\s*(\d+(?:\.\d+)?)/.exec(text);
        const priceMatch = /(?:@\s*|at\s+)(\d+(?:\.\d+)?)/i.exec(text);
        let lots = 0;
        let symbol = '';
        if (lotsMatch) {
            lots = _num(lotsMatch[2], 0);
            symbol = String(lotsMatch[3] || '').toUpperCase();
        } else if (symProfitMatch) {
            symbol = String(symProfitMatch[2] || '').toUpperCase();
        } else {
            const symAfterSide = /\b(?:BUY|SELL)\s+(?:\d+(?:\.\d+)?\s+)?([A-Z]{3,}[A-Z0-9_.\-]*)/i.exec(text);
            if (symAfterSide) symbol = String(symAfterSide[1] || '').toUpperCase();
        }
        let profit = null;
        if (profitMatch) {
            const sign = profitMatch[1] === '-' ? -1 : 1;
            profit = sign * _num(profitMatch[2], 0);
        }
        return {
            side,
            lots,
            symbol,
            profit,
            price: priceMatch ? _num(priceMatch[1], 0) : 0,
            raw: text,
        };
    }

    function summarizeRawMessages(messages, opts = {}) {
        const list = Array.isArray(messages) ? messages : [messages];
        if (list.length <= 1) {
            const single = String(list[0] || '');
            return { count: list.length, title: opts.title || '', text: single, netPnl: null, totalLots: 0 };
        }
        let buyCount = 0;
        let sellCount = 0;
        let totalLots = 0;
        let pnlCount = 0;
        let netPnl = 0;
        let pxSum = 0;
        let pxWeight = 0;
        let parsedCount = 0;
        const symbols = new Set();

        for (const item of list) {
            const parsed = typeof item === 'object' && item && !Array.isArray(item)
                ? {
                    side: String(item.side || item.type || '').toUpperCase(),
                    lots: _num(item.lots, 0),
                    symbol: String(item.symbol || '').toUpperCase(),
                    profit: Number.isFinite(Number(item.profit)) ? Number(item.profit) : null,
                    price: _num(item.price, 0),
                }
                : parseRawTradeLine(item);
            if (!parsed) continue;
            if (parsed.side === 'BUY' || parsed.side === 'SELL' || (parsed.profit !== null && Number.isFinite(parsed.profit))) parsedCount += 1;
            if (parsed.side === 'BUY') buyCount += 1;
            else if (parsed.side === 'SELL') sellCount += 1;
            if (parsed.lots > 0) totalLots += parsed.lots;
            if (parsed.symbol) symbols.add(parsed.symbol);
            if (parsed.profit !== null && Number.isFinite(parsed.profit)) {
                netPnl += parsed.profit;
                pnlCount += 1;
            }
            if (parsed.price > 0) {
                const w = parsed.lots > 0 ? parsed.lots : 1;
                pxSum += parsed.price * w;
                pxWeight += w;
            }
        }

        const count = list.length;
        const symLabel = symbols.size === 1
            ? Array.from(symbols)[0]
            : (symbols.size > 1 ? `${symbols.size} symbols` : '');
        const sideParts = [];
        if (buyCount > 0) sideParts.push(`${buyCount} BUY`);
        if (sellCount > 0) sideParts.push(`${sellCount} SELL`);

        const segs = [];
        if (symLabel) segs.push(symLabel);
        if (sideParts.length) segs.push(sideParts.join(' / '));
        if (totalLots > 0) segs.push(`${Number(totalLots.toFixed(2))} lots`);
        if (pxWeight > 0) segs.push(`avg ${(pxSum / pxWeight).toFixed(2)}`);
        if (pnlCount > 0) segs.push(`Net ${_fmtSignedMoney(netPnl)}`);

        if (!segs.length) {
            const sample = list.slice(0, MAX_COALESCED_SAMPLES).map(String).join(' · ');
            const extra = count > MAX_COALESCED_SAMPLES ? ` (+${count - MAX_COALESCED_SAMPLES} more)` : '';
            return { count, title: opts.title || '', text: `${sample}${extra}`, netPnl: null, totalLots: 0 };
        }
        return {
            count,
            parsedCount,
            buyCount,
            sellCount,
            totalLots: Number(totalLots.toFixed(4)),
            symbols: Array.from(symbols),
            netPnl: pnlCount > 0 ? Number(netPnl.toFixed(2)) : null,
            avgPrice: pxWeight > 0 ? (pxSum / pxWeight) : null,
            text: segs.join(' · '),
        };
    }

    function formatBatchPlaceSummary(stats) {
        const s = stats || {};
        const placed = Math.max(0, Number(s.placedCount || 0));
        const requested = Math.max(placed, Number(s.requestedCount || placed));
        const failed = Math.max(0, Number(s.failedCount || 0));
        const side = String(s.side || 'BUY').toUpperCase();
        const symbol = String(s.symbol || '').split(':').pop().toUpperCase();
        const totalLots = Number(_num(s.totalLots, 0).toFixed(2));
        const isPending = Boolean(s.pending);
        const reduceOnly = Boolean(s.reduceOnly);
        const avgPx = Number(s.avgPrice || 0);
        const digits = Number.isFinite(Number(s.digits)) ? Number(s.digits) : 2;
        const diffMs = Math.max(0, Math.round(_num(s.elapsedMs || s.diffMs, 0)));
        const rate = diffMs > 0 && placed > 1 ? ` · ${(placed / (diffMs / 1000)).toFixed(1)}/s` : '';
        const verb = isPending ? (reduceOnly ? 'Parked RO' : 'Placed Pending') : 'Filled';
        const parts = [
            `${placed}/${requested} ${side}${symbol ? ' ' + symbol : ''}`,
            totalLots > 0 ? `${totalLots} lots` : '',
            avgPx > 0 ? `@ avg ${_fmtPrice(avgPx, digits)}` : '',
            s.execTag ? String(s.execTag).trim() : '',
            diffMs > 0 ? `${_fmtDuration(diffMs)}${rate}` : '',
            failed > 0 ? `${failed} failed` : '',
        ].filter(Boolean);
        return {
            title: isPending ? `Pending Batch · ${verb}` : `Order Filled ×${placed}`,
            message: parts.join(' · '),
        };
    }

    function formatBatchCloseSummary(stats) {
        const s = stats || {};
        const closed = Math.max(0, Number(s.closedCount || 0));
        const requested = Math.max(closed, Number(s.requestedCount || closed));
        const failed = Math.max(0, Number(s.failedCount || 0));
        const totalLots = Number(_num(s.totalLots, 0).toFixed(2));
        const diffMs = Math.max(0, Math.round(_num(s.elapsedMs || s.diffMs, 0)));
        const rate = diffMs > 0 && closed > 1 ? ` · ${(closed / (diffMs / 1000)).toFixed(1)}/s` : '';
        const parts = [
            `Closed ${closed}/${requested}`,
            totalLots > 0 ? `${totalLots} lots` : '',
            s.symbolSummary ? String(s.symbolSummary) : '',
            Number.isFinite(Number(s.actualPnl)) ? `Net ${_fmtSignedMoney(s.actualPnl)}` : '',
            Number.isFinite(Number(s.slipPts)) && Math.round(Number(s.slipPts)) !== 0
                ? `Slip ${_fmtSignedPts(s.slipPts)} (${_fmtSignedMoney(s.slipDollar)})`
                : '',
            s.execTag ? String(s.execTag).trim() : '',
            diffMs > 0 ? `${_fmtDuration(diffMs)}${rate}` : '',
            failed > 0 ? `${failed} failed` : '',
        ].filter(Boolean);
        return {
            title: failed > 0 ? `Bulk Exit (${failed} failed)` : `Bulk Exit Complete`,
            message: parts.join(' · '),
        };
    }

    class BurstNotificationCoalescer {
        constructor(opts = {}) {
            this.windowMs = Number.isFinite(Number(opts.windowMs)) ? Math.max(40, Number(opts.windowMs)) : BURST_WINDOW_MS;
            this.onFlush = typeof opts.onFlush === 'function' ? opts.onFlush : null;
            this._buckets = new Map();
            this._timers = new Map();
        }

        enqueue(ev) {
            if (!ev || typeof ev !== 'object') return;
            const kind = String(ev.kind || 'trade');
            const accountId = String(ev.accountId || 'default');
            const key = `${kind}::${accountId}`;
            if (!this._buckets.has(key)) this._buckets.set(key, []);
            const arr = this._buckets.get(key);
            arr.push({
                kind,
                accountId,
                ticket: ev.ticket || null,
                symbol: String(ev.symbol || '').toUpperCase(),
                side: String(ev.side || '').toUpperCase(),
                lots: _num(ev.lots, 0),
                price: _num(ev.price, 0),
                digits: Number.isFinite(Number(ev.digits)) ? Number(ev.digits) : 2,
                profit: ev.profit !== undefined && ev.profit !== null ? Number(ev.profit) : null,
                reduceOnly: Boolean(ev.reduceOnly),
                reason: ev.reason ? String(ev.reason) : '',
                ts: _num(ev.ts, Date.now()),
            });
            if (!this._timers.has(key)) {
                const timer = setTimeout(() => {
                    this._timers.delete(key);
                    this.flushKey(key);
                }, this.windowMs);
                this._timers.set(key, timer);
            }
        }

        flushKey(key) {
            const t = this._timers.get(key);
            if (t) {
                clearTimeout(t);
                this._timers.delete(key);
            }
            const list = this._buckets.get(key);
            this._buckets.delete(key);
            if (!list || !list.length) return null;
            const payload = this._buildPayload(list);
            if (this.onFlush && payload) {
                try { this.onFlush(payload, list); } catch (_) { }
            }
            return payload;
        }

        flushAll() {
            const out = [];
            for (const key of Array.from(this._buckets.keys())) {
                const res = this.flushKey(key);
                if (res) out.push(res);
            }
            return out;
        }

        _buildPayload(list) {
            const first = list[0];
            const kind = first.kind;
            const count = list.length;
            if (count === 1) {
                const pxStr = first.price > 0 ? `@ ${_fmtPrice(first.price, first.digits)}` : '';
                if (kind === 'opened') {
                    return {
                        kind,
                        groupKey: `mt5_burst:open:${first.accountId}`,
                        type: 'success',
                        category: 'opened',
                        title: `Order Executed · #${first.ticket || ''}`,
                        message: `${first.side} ${first.lots} ${first.symbol} ${pxStr}`.trim(),
                    };
                }
                if (kind === 'closed') {
                    const pnlStr = first.profit !== null ? _fmtSignedMoney(first.profit) : '';
                    return {
                        kind,
                        groupKey: `mt5_burst:close:${first.accountId}`,
                        type: (first.profit || 0) >= 0 ? 'success' : 'warning',
                        category: 'closed',
                        title: `Position Closed · #${first.ticket || ''}`,
                        message: [first.side, first.lots ? `${first.lots} ${first.symbol}` : first.symbol, pnlStr].filter(Boolean).join(' '),
                    };
                }
                if (kind === 'ro_cancelled') {
                    return {
                        kind,
                        groupKey: `mt5_burst:ro_cancel:${first.accountId}`,
                        type: 'warning',
                        category: 'modified',
                        title: 'Reduce-Only Auto-Cancelled',
                        message: `#${first.ticket || ''} ${first.symbol} (${first.reason || 'no opposing position'})`.trim(),
                    };
                }
                return {
                    kind,
                    groupKey: `mt5_burst:${kind}:${first.accountId}`,
                    type: 'info',
                    category: 'modified',
                    title: 'Order Update',
                    message: `${first.side} ${first.lots || ''} ${first.symbol} ${pxStr}`.trim(),
                };
            }

            const summary = summarizeRawMessages(list);
            if (kind === 'opened') {
                return {
                    kind,
                    groupKey: `mt5_burst:open:${first.accountId}`,
                    type: 'success',
                    category: 'opened',
                    title: `Burst Filled ×${count}`,
                    message: summary.text,
                    summary,
                };
            }
            if (kind === 'closed') {
                return {
                    kind,
                    groupKey: `mt5_burst:close:${first.accountId}`,
                    type: (summary.netPnl || 0) >= 0 ? 'success' : 'warning',
                    category: 'closed',
                    title: `Burst Closed ×${count}`,
                    message: summary.text,
                    summary,
                };
            }
            if (kind === 'ro_cancelled') {
                return {
                    kind,
                    groupKey: `mt5_burst:ro_cancel:${first.accountId}`,
                    type: 'warning',
                    category: 'modified',
                    title: `Reduce-Only Auto-Cancelled ×${count}`,
                    message: `${summary.symbols.join(', ') || first.symbol} · No opposing exposure`,
                    summary,
                };
            }
            return {
                kind,
                groupKey: `mt5_burst:${kind}:${first.accountId}`,
                type: 'info',
                category: 'modified',
                title: `Burst Updates ×${count}`,
                message: summary.text,
                summary,
            };
        }
    }

    const defaultCoalescer = new BurstNotificationCoalescer({
        onFlush: (payload) => {
            if (root && typeof root.__tvDeliverExecNotify === 'function') {
                root.__tvDeliverExecNotify(payload);
            } else if (root && root.TVNotify && typeof root.TVNotify.show === 'function') {
                root.TVNotify.show({
                    level: payload.type || 'info',
                    category: payload.category || 'trade',
                    title: payload.title,
                    message: payload.message,
                    source: 'mt5',
                    groupKey: payload.groupKey,
                    durationMs: 6500,
                });
            }
        },
    });

    const api = {
        BurstNotificationCoalescer,
        parseRawTradeLine,
        summarizeRawMessages,
        formatBatchPlaceSummary,
        formatBatchCloseSummary,
        enqueueEvent: (ev) => defaultCoalescer.enqueue(ev),
        flushAll: () => defaultCoalescer.flushAll(),
        formatGroupedNotice: (title, messages, opts = {}) => {
            const sum = summarizeRawMessages(messages, { title });
            const baseTitle = String(title || '').replace(/\(\d+\)\s*$/, '').trim();
            return {
                title: messages.length > 1 ? `(${messages.length}) ${baseTitle || 'Trade Updates'}` : (baseTitle || title),
                message: sum.text,
                summary: sum,
                hasPnl: sum.netPnl !== null,
                netPnl: sum.netPnl,
                ...opts,
            };
        },
        formatGroupDisplay: (st, rawMsg, batchTitle, cleanMsg) => {
            if (!st) return cleanMsg;
            const entry = String(rawMsg || cleanMsg || '').replace(/<[^>]+>/g, '').trim();
            if (entry && !st.items.includes(entry)) {
                st.totalCount = Math.max(st.totalCount || 0, st.items.length) + 1;
                if (st.items.length < 250) st.items.push(entry);
            }
            const tc = Math.max(st.totalCount || 0, st.items.length);
            const prefix = batchTitle || st.batchTitle;
            if (tc <= 1) return st.items[0] || cleanMsg;
            const sum = summarizeRawMessages(st.items);
            if (sum && (sum.buyCount || sum.sellCount || sum.netPnl !== null)) {
                if (sum.parsedCount === tc) {
                    return `${prefix ? `(${tc}) ${prefix}: ` : `(${tc}) `}${sum.text}`;
                }
                if (!prefix) {
                    return entry || cleanMsg || st.items[st.items.length - 1];
                }
            }
            return `${prefix ? `(${tc}) ${prefix}: ` : ''}${tc > 2 ? `${st.items.slice(0, 2).join(' · ')} (+${tc - 2} more)` : st.items.join(' · ')}`;
        },
        handleMt5UiNotif: (mt5Ui, notif) => {
            if (!mt5Ui || !notif || typeof window === 'undefined' || !window.TVNotify || typeof window.TVNotify.show !== 'function') return false;
            const type = notif.type || 'info';
            const uiInst = window.TradeUIInstance;
            if (type === 'closed' && ((uiInst && Number(uiInst._suppressMt5CloseNotifUntil || 0) > Date.now()) || (mt5Ui.api && Number(mt5Ui.api._suppressCloseNotifUntil || 0) > Date.now()))) return true;
            if (type === 'opened' && ((uiInst && Number(uiInst._suppressMt5OpenNotifUntil || 0) > Date.now()) || (mt5Ui.api && Number(mt5Ui.api._suppressOpenNotifUntil || 0) > Date.now()))) return true;
            const ticketGroup = notif.ticket ? `trade:${notif.ticket}` : '';
            if (type !== 'opened' && type !== 'closed') return false;
            if (ticketGroup && typeof window.TVNotify.hasGroup === 'function' && window.TVNotify.hasGroup(ticketGroup)) {
                if (type === 'closed') {
                    const side = String(notif.side || '').toUpperCase();
                    const sym = String(notif.symbol || '').toUpperCase();
                    const lotsStr = notif.lots ? `${notif.lots} ` : '';
                    const pnlStr = notif.profit !== undefined && notif.profit !== null ? ` (${_fmtSignedMoney(notif.profit)})` : '';
                    const accTag = notif.accountName ? ` · ${notif.accountName}` : '';
                    window.TVNotify.show({
                        groupKey: ticketGroup,
                        replaceMessage: true,
                        execKind: 'closed',
                        type: Number(notif.profit || 0) >= 0 ? 'success' : 'warning',
                        icon: Number(notif.profit || 0) >= 0 ? '✓' : '−',
                        priority: 'normal',
                        durationMs: 6500,
                        message: `Position Closed · #${notif.ticket}: ${[side, `${lotsStr}${sym}`.trim()].filter(Boolean).join(' ')}${pnlStr}${accTag}`.trim(),
                    });
                    return true;
                }
                return false;
            }
            root.__tvDeliverExecNotify = (payload) => {
                if (!payload || !window.TVNotify || typeof window.TVNotify.show !== 'function') return;
                window.TVNotify.show({
                    type: payload.type || 'info',
                    icon: payload.kind === 'closed' ? '✕' : (payload.kind === 'opened' ? '⚡' : '🔔'),
                    priority: 'normal',
                    groupKey: payload.groupKey || `mt5_burst:${payload.kind}`,
                    batchTitle: payload.title,
                    replaceMessage: Boolean(payload.summary),
                    message: `${payload.title}: ${payload.message}`,
                    durationMs: 6500,
                });
            };
            defaultCoalescer.enqueue({
                kind: type,
                accountId: notif.accountId || 'mt5',
                ticket: notif.ticket,
                symbol: notif.symbol || '',
                side: notif.side || notif.type || '',
                lots: notif.lots || 0,
                price: notif.price || 0,
                profit: notif.profit,
                ts: notif.time || Date.now(),
            });
            return true;
        },
    };

    if (root) {
        root.TVExecNotify = api;
    }
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null));
