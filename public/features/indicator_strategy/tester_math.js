/**
 * Pure Strategy Tester Results Builder & Ephemeral Signal Sandbox Math
 * --------------------------------------------------------------------
 * Zero DOM / chart / storage globals so it runs directly under `node --test`.
 * Produces payloads matching `StrategyTesterUI.updateData(results)` verbatim
 * from either:
 *   1. Captured `instance.signals()` emissions (Temp Sandbox, in-memory only)
 *   2. Real `[STRAT:...]` positions & closed history on an existing Paper Account
 */
(function (root) {
    'use strict';

    const DAY_MS = 86400000;
    const MAX_SIGNALS_PER_STRAT = 10000;

    function num(v, fb = 0) {
        const n = Number(v);
        return Number.isFinite(n) ? n : fb;
    }

    function normalizeTsMs(raw) {
        const t = num(raw, 0);
        if (!(t > 0)) return 0;
        return t < 1e10 ? Math.floor(t * 1000) : Math.floor(t);
    }

    function parseChainComment(comment) {
        const m = /^\[STRAT:([^\]@]+)(?:@([0-9a-f]{6,12}))?\]\s*(.*)$/i.exec(String(comment || '').trim());
        if (!m) return null;
        return { chainId: m[1], ruleHash: m[2] || '', tag: m[3] || '' };
    }

    function isModifyAction(action) {
        const a = String(action || '').toUpperCase().trim();
        return a === 'UPDATE_SL' || a === 'MODIFY_SL' || a === 'UPDATE_TP' || a === 'MODIFY_TP' || a === 'UPDATE_LEVEL' || a === 'MODIFY';
    }

    /**
     * Resolve execution trigger mode for a strategy signal.
     * - Strategy may declare per-signal `trigger: 'touch' | 'intrabar' | 'bar_close'`,
     *   `execTiming: 'intrabar' | 'bar_close'`, `onTouch: true`, or `closedOnly: true`.
     * - Account-level `accountTiming` acts as fallback when signal omits an explicit override.
     * - Default is `'bar_close'` (anti-repaint safe) for entries/exits, and `'intrabar'`
     *   for `UPDATE_SL`/`MODIFY_SL`/`UPDATE_TP` unless `closedOnly: true` is specified.
     */
    function resolveSignalTrigger(rawIntent, accountTiming = 'bar_close') {
        const it = rawIntent && typeof rawIntent === 'object' ? rawIntent : {};
        if (it.closedOnly === true) return 'bar_close';
        const explicit = String(it.trigger || it.execTiming || '').toLowerCase().trim();
        if (explicit === 'touch') return 'touch';
        if (explicit === 'intrabar' || explicit === 'tick' || explicit === 'realtime') return 'intrabar';
        if (explicit === 'bar_close' || explicit === 'close' || explicit === 'on_close') return 'bar_close';
        if (it.onTouch === true || it.closedOnly === false) return 'touch';
        if (isModifyAction(it.action)) return 'intrabar';
        return String(accountTiming || '').toLowerCase() === 'intrabar' ? 'intrabar' : 'bar_close';
    }

    function shouldAcceptSignal(rawIntent, isClosed, accountTiming = 'bar_close') {
        if (isClosed) return true;
        const trig = resolveSignalTrigger(rawIntent, accountTiming);
        return trig === 'touch' || trig === 'intrabar';
    }

    function normalizeSignalEvent(bar, rawIntent, meta = {}) {
        if (!rawIntent || !rawIntent.action) return null;
        const action = String(rawIntent.action).toUpperCase().trim();
        if (!['BUY', 'SELL', 'CLOSE', 'EXIT', 'CLOSE_LEG', 'EXIT_LEG', 'CLOSE_CHAIN', 'CANCEL_CHAIN', 'UPDATE_TP', 'MODIFY_TP', 'UPDATE_LEVEL'].includes(action)) return null;
        const time = normalizeTsMs((rawIntent && rawIntent.time) || (bar && bar.time) || 0);
        const price = num(rawIntent.price, num(bar && bar.close, 0));
        if (!(time > 0) || !(price > 0)) return null;
        const open = num(bar && bar.open, price);
        const high = num(bar && bar.high, price);
        const low = num(bar && bar.low, price);
        const close = num(bar && bar.close, price);
        return {
            time,
            action,
            chainId: String(rawIntent.chainId || '').trim(),
            tag: String(rawIntent.tag || '').trim(),
            price,
            open,
            high,
            low,
            close,
            qty: num(rawIntent.qty, 0),
            sl: num(rawIntent.sl, 0),
            tp: num(rawIntent.tp, 0),
            beTrigger: num(rawIntent.beTrigger, 0),
            tpR: num(rawIntent.tpR, 0),
            slMode: String(rawIntent.slMode || ''),
            legOnly: Boolean(rawIntent.legOnly || action === 'CLOSE_LEG' || action === 'EXIT_LEG'),
            replaceChain: Boolean(rawIntent.replaceChain),
            trigger: resolveSignalTrigger(rawIntent, meta.accountTiming || 'bar_close'),
            closed: meta.closed !== undefined ? Boolean(meta.closed) : true,
            symbol: String(meta.symbol || rawIntent.symbol || '').trim(),
        };
    }

    function isLegacyCounterChainId(cid) {
        return Boolean(cid && /^[A-Z]{1,6}\d+$/i.test(cid));
    }

    function signalDedupKey(sig) {
        // Keep deterministic chainIds (e.g. TLB_leto70) so parallel chains exiting/entering
        // on the same candle never overwrite each other; omit shifting legacy counters (EMA1/EMA42).
        const cid = String((sig && sig.chainId) || '').trim();
        const idPart = (cid && !isLegacyCounterChainId(cid)) ? cid : '';
        return idPart ? `${sig.time}|${sig.action}|${idPart}|${sig.tag || ''}` : `${sig.time}|${sig.action}|${sig.tag || ''}`;
    }

    function resolveDateWindow(preset, startDateStr, endDateStr, isLiveEnd, allTimes, barWindow = null) {
        let minTs = Infinity, maxTs = 0;
        for (let i = 0; i < allTimes.length; i++) {
            const t = allTimes[i];
            if (t > 0 && t < minTs) minTs = t;
            if (t > maxTs) maxTs = t;
        }
        if (minTs === Infinity) minTs = 0;
        const bwStart = num(barWindow && barWindow.startMs, 0);
        const bwEnd = num(barWindow && barWindow.endMs, 0);
        const dataStart = bwStart > 0 ? bwStart : minTs;
        const dataEnd = bwEnd > 0 ? Math.max(bwEnd, maxTs) : (maxTs > 0 ? maxTs : Date.now());
        const live = isLiveEnd !== false;
        let endMs = live ? dataEnd : (endDateStr ? Date.parse(`${endDateStr}T23:59:59.999Z`) : dataEnd);
        if (!Number.isFinite(endMs) || endMs <= 0) endMs = dataEnd;

        let startMs = 0;
        const rawPreset = String(preset || 'default').trim();
        const p = rawPreset.toUpperCase();
        if (p === 'CUSTOM' && startDateStr) {
            const parsed = Date.parse(`${startDateStr}T00:00:00.000Z`);
            startMs = Number.isFinite(parsed) ? parsed : dataStart;
        } else if (p === '1M') startMs = endMs - 30 * DAY_MS;
        else if (p === '3M') startMs = endMs - 90 * DAY_MS;
        else if (p === '6M') startMs = endMs - 183 * DAY_MS;
        else if (p === '1Y') startMs = endMs - 365 * DAY_MS;
        else if (p === '5Y') startMs = endMs - 5 * 365 * DAY_MS;
        else startMs = dataStart;

        if (!(startMs > 0)) startMs = dataStart;
        if (bwStart > 0 && startMs < bwStart && p !== 'CUSTOM') startMs = bwStart;
        return {
            startMs,
            endMs,
            isLiveEnd: live,
            preset: rawPreset || 'default',
            firstBarMs: bwStart,
            lastBarMs: bwEnd,
            firstTradeMs: minTs,
            lastTradeMs: maxTs,
        };
    }

    function computeDateRangeMeta(win, closedCount, openCount, executedCount, allCount) {
        const sMs = num(win.startMs, 0);
        const eMs = num(win.endMs, Date.now());
        const isoDay = (ms) => (ms > 0 ? new Date(ms).toISOString().slice(0, 10) : '');
        const fmt = (ms) => new Date(ms).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
        return {
            startMs: sMs,
            endMs: eMs,
            isLiveEnd: Boolean(win.isLiveEnd),
            preset: win.preset || 'default',
            startDateStr: isoDay(sMs),
            endDateStr: isoDay(eMs),
            startDateFormatted: sMs > 0 ? fmt(sMs) : 'All Cached',
            endDateFormatted: win.isLiveEnd ? `${fmt(eMs)} (Latest)` : fmt(eMs),
            firstBarDateStr: isoDay(num(win.firstBarMs, 0)),
            lastBarDateStr: isoDay(num(win.lastBarMs, 0)),
            firstTradeDateStr: isoDay(num(win.firstTradeMs, 0)),
            lastTradeDateStr: isoDay(num(win.lastTradeMs, 0)),
            totalTradesInRange: executedCount,
            totalTradesAllTime: allCount,
            totalChainsInRange: closedCount,
            totalOpenChains: openCount,
        };
    }

    function buildSummaryMetrics(initialCapital, endingEquity, closedChains, openChains, executedTrades, equitySeries) {
        const init = Math.max(1, num(initialCapital, 100000));
        const end = num(endingEquity, init);
        const netProfit = Number((end - init).toFixed(2));
        const netProfitPct = Number(((netProfit / init) * 100).toFixed(2));

        let grossProfit = 0;
        let grossLoss = 0;
        let winStreak = 0, maxWinStreak = 0;
        let lossStreak = 0, maxLossStreak = 0;
        let largestWin = 0, largestLoss = 0;
        let barsSum = 0;
        let longChainsCount = 0, shortChainsCount = 0;
        let longNetProfit = 0, shortNetProfit = 0;
        const winningChains = [];
        const losingChains = [];
        const breakEvenChains = [];
        const rets = [];

        for (const c of closedChains) {
            const p = num(c.netPnL, 0);
            barsSum += Math.max(1, num(c.bars, 1));
            if (c.direction === 'LONG') { longChainsCount++; longNetProfit += p; }
            else { shortChainsCount++; shortNetProfit += p; }
            rets.push(p / init);
            if (p > 0) {
                winningChains.push(c);
                grossProfit += p;
                if (p > largestWin) largestWin = p;
                winStreak++; lossStreak = 0;
                if (winStreak > maxWinStreak) maxWinStreak = winStreak;
            } else if (p < 0) {
                losingChains.push(c);
                grossLoss += p; // negative
                if (p < largestLoss) largestLoss = p;
                lossStreak++; winStreak = 0;
                if (lossStreak > maxLossStreak) maxLossStreak = lossStreak;
            } else {
                breakEvenChains.push(c);
                winStreak = 0; lossStreak = 0;
            }
        }

        const totalChains = closedChains.length;
        const absLoss = Math.abs(grossLoss);
        const profitFactor = absLoss > 0 ? Number((grossProfit / absLoss).toFixed(2)) : (grossProfit > 0 ? 99 : 0);
        const winRate = totalChains > 0 ? Number(((winningChains.length / totalChains) * 100).toFixed(1)) : 0;
        const avgTradePnL = totalChains > 0 ? Number((netProfit / totalChains).toFixed(2)) : 0;
        const avgWinPnL = winningChains.length > 0 ? Number((grossProfit / winningChains.length).toFixed(2)) : 0;
        const avgLossPnL = losingChains.length > 0 ? Number((grossLoss / losingChains.length).toFixed(2)) : 0;
        const winLossRatio = Math.abs(avgLossPnL) > 0 ? Number((avgWinPnL / Math.abs(avgLossPnL)).toFixed(2)) : (avgWinPnL > 0 ? 99 : 0);
        const avgBarsInTrade = totalChains > 0 ? Math.round(barsSum / totalChains) : 0;

        let peak = init, maxDrawdownAbs = 0, maxDrawdownPct = 0;
        for (const pt of equitySeries) {
            const eq = num(pt.equity, init);
            if (eq > peak) peak = eq;
            const ddAbs = peak - eq;
            const ddPct = peak > 0 ? (ddAbs / peak) * 100 : 0;
            if (ddAbs > maxDrawdownAbs) maxDrawdownAbs = ddAbs;
            if (ddPct > maxDrawdownPct) maxDrawdownPct = ddPct;
        }

        let sharpeRatio = 0, sortinoRatio = 0;
        if (rets.length >= 2) {
            const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
            const variance = rets.reduce((a, b) => a + (b - mean) ** 2, 0) / rets.length;
            const std = Math.sqrt(variance);
            const downVar = rets.filter((r) => r < 0).reduce((a, b) => a + b ** 2, 0) / rets.length;
            const downStd = Math.sqrt(downVar);
            const ann = Math.sqrt(rets.length);
            if (std > 0) sharpeRatio = Number(((mean / std) * ann).toFixed(2));
            if (downStd > 0) sortinoRatio = Number(((mean / downStd) * ann).toFixed(2));
        }

        const unrealizedPnL = Number(openChains.reduce((s, c) => s + num(c.unrealizedPnL, 0), 0).toFixed(2));
        return {
            initialCapital: init,
            endingEquity: Number(end.toFixed(2)),
            netProfit,
            netProfitPct,
            grossProfit: Number(grossProfit.toFixed(2)),
            grossLoss: Number(grossLoss.toFixed(2)),
            profitFactor,
            winRate,
            totalChains,
            totalOpenChains: openChains.length,
            unrealizedPnL,
            markToMarketEquity: Number((end + unrealizedPnL).toFixed(2)),
            winningChains: winningChains.length,
            losingChains: losingChains.length,
            breakEvenChains: breakEvenChains.length,
            totalTrades: executedTrades.length,
            maxDrawdownAbs: Number(maxDrawdownAbs.toFixed(2)),
            maxDrawdownPct: Number(maxDrawdownPct.toFixed(2)),
            avgTradePnL,
            avgWinPnL,
            avgLossPnL,
            winLossRatio,
            largestWin: Number(largestWin.toFixed(2)),
            largestLoss: Number(largestLoss.toFixed(2)),
            maxWinStreak,
            maxLossStreak,
            avgBarsInTrade,
            sharpeRatio,
            sortinoRatio,
            longChainsCount,
            shortChainsCount,
            longNetProfit: Number(longNetProfit.toFixed(2)),
            shortNetProfit: Number(shortNetProfit.toFixed(2)),
        };
    }

    function inferContractSize(symbol, explicitCs = 0) {
        const exp = num(explicitCs, 0);
        if (exp > 0) return exp;
        const raw = String(symbol || '').trim().toUpperCase();
        const clean = raw.split(':').pop().trim();
        if (!clean) return 1;
        if (clean.includes('XAU') || clean.includes('GOLD')) return 100;
        if (clean.includes('XAG')) return 5000;
        if (clean.includes('BTC') || clean.includes('ETH') || clean.includes('SOL')) return 1;
        if (clean.includes('US30') || clean.includes('NAS') || clean.includes('USTEC') || clean.includes('US500') || clean.includes('GER') || clean.includes('NIFTY') || clean.includes('BANKNIFTY')) return 1;
        if (raw.startsWith('NSE:') || raw.startsWith('BSE:')) return 1;
        if (/^[A-Z]{6}$/.test(clean)) return 100000;
        return 1;
    }

    function computePositionGross(symbol, entryPrice, exitPrice, dir, qty, explicitCs = 0) {
        const cs = inferContractSize(symbol, explicitCs);
        const clean = String(symbol || '').trim().split(':').pop().toUpperCase();
        let raw = (exitPrice - entryPrice) * dir * qty * cs;
        if (/^USD[A-Z]{3}$/.test(clean) && exitPrice > 0 && cs >= 1000) raw = raw / exitPrice;
        return raw;
    }

    function computePositionNotional(symbol, entryPrice, qty, explicitCs = 0) {
        const cs = inferContractSize(symbol, explicitCs);
        const clean = String(symbol || '').trim().split(':').pop().toUpperCase();
        return (/^USD[A-Z]{3}$/.test(clean) && cs >= 1000) ? (qty * cs) : (entryPrice * qty * cs);
    }

    function simulateSignals(strategyName, rawSignals, opts = {}) {
        const list = (Array.isArray(rawSignals) ? rawSignals : [])
            .filter(Boolean)
            .slice()
            .sort((a, b) => a.time - b.time);
        const allowConcurrentChains = Boolean(opts.allowConcurrentChains);
        const maxConcurrentChains = Number.isFinite(Number(opts.maxConcurrentChains)) ? Math.max(0, Math.floor(Number(opts.maxConcurrentChains))) : 0;
        const initialCapital = Math.max(10, num(opts.initialCapital, 100000));
        const defaultQty = Math.max(0.0001, num(opts.fixedLots, 0.01));
        const commPerLot = Math.max(0, num(opts.commissionPerLot, 0));
        const spreadPips = Math.max(0, num(opts.spreadPips, 0));
        const slippagePips = Math.max(0, num(opts.slippagePips, 0));
        const swapPerLotPerDay = num(opts.swapPerLotPerDay, 0);
        const swapTzOffsetMs = num(opts.swapTzOffsetSec, 0) * 1000;
        const pipUnit = Math.max(1e-8, num(opts.pipUnit, 0.01));
        const halfSpread = spreadPips > 0 ? (spreadPips * pipUnit) / 2 : 0;
        const slipPts = slippagePips > 0 ? slippagePips * pipUnit : 0;
        const sideAdverse = halfSpread + slipPts;
        const calcSwapNights = (openMs, closeMs) => {
            if (!(closeMs > openMs)) return 0;
            return Math.max(0, Math.floor((closeMs + swapTzOffsetMs) / 86400000) - Math.floor((openMs + swapTzOffsetMs) / 86400000));
        };
        const calcSwapFee = (openMs, closeMs, qty) => {
            if (!swapPerLotPerDay || !(qty > 0)) return 0;
            const days = calcSwapNights(openMs, closeMs);
            return days > 0 ? Number((swapPerLotPerDay * qty * days).toFixed(2)) : 0;
        };
        const allTimes = list.map((s) => s.time);
        const win = resolveDateWindow(opts.rangePreset, opts.startDate, opts.endDate, opts.isLiveEnd, allTimes, opts.barWindow || null);
        const filtered = list.filter((s) => s.time >= win.startMs && s.time <= win.endMs);

        let equity = initialCapital;
        let tradeSeq = 1;
        let chainSeq = 1;
        const openChainsMap = new Map();
        const skippedChainIds = new Set();
        const closedChains = [];
        const executedTrades = [];
        const equitySeries = [];
        if (filtered.length) equitySeries.push({ time: filtered[0].time, equity: initialCapital });

        const defaultSymbol = String(opts.symbol || (list.find((s) => s && s.symbol)?.symbol) || '').trim();
        const explicitCs = num(opts.contractSize, 0);
        const closeOpenQty = (ch, sig, reason) => {
            if (!(ch.openQty > 0)) return false;
            const exitAction = ch.direction === 'LONG' ? 'SELL' : 'BUY';
            const dir = ch.direction === 'LONG' ? 1 : -1;
            const sym = ch.symbol || sig.symbol || defaultSymbol;
            const fillExit = Number(sig.price) - dir * sideAdverse;
            const rawEntry = num(ch.rawAvgEntryPrice, ch.avgEntryPrice);
            const rawGross = Number(computePositionGross(sym, rawEntry, Number(sig.price), dir, ch.openQty, explicitCs).toFixed(2));
            const spreadCost = spreadPips > 0 ? Number(computePositionGross(sym, 0, spreadPips * pipUnit, 1, ch.openQty, explicitCs).toFixed(2)) : 0;
            const slipCost = slippagePips > 0 ? Number(computePositionGross(sym, 0, slippagePips * pipUnit * 2, 1, ch.openQty, explicitCs).toFixed(2)) : 0;
            const gross = computePositionGross(sym, ch.avgEntryPrice, fillExit, dir, ch.openQty, explicitCs);
            const fee = Number((commPerLot * ch.openQty * 2).toFixed(2));
            const openMs = num(ch.lastEntryTime, num(ch.startTime, sig.time));
            const nights = swapPerLotPerDay ? calcSwapNights(openMs, num(sig.time, 0)) : 0;
            const swapFee = swapPerLotPerDay && nights > 0 ? Number((swapPerLotPerDay * ch.openQty * nights).toFixed(2)) : 0;
            const pnl = Number((gross - fee - swapFee).toFixed(2));
            const legFees = Number((spreadCost + slipCost + fee + swapFee).toFixed(2));
            equity = Number((equity + pnl).toFixed(2));
            const exitLeg = {
                tradeNumber: tradeSeq++, chainId: ch.chainId, action: exitAction, time: sig.time,
                price: Number(fillExit.toFixed(6)), qty: ch.openQty, pnl, rawGross, fees: legFees,
                spreadCost, slippageCost: slipCost, commFee: fee, swap: swapFee !== 0 ? Number((-swapFee).toFixed(2)) : 0, swapNights: nights,
                cumulativeEquity: equity, tag: reason || sig.tag || 'exit',
            };
            executedTrades.push(exitLeg);
            ch.exits.push(exitLeg);
            ch.legs.push(exitLeg);
            ch.endTime = sig.time;
            ch.rawGrossPnL = Number((num(ch.rawGrossPnL, 0) + rawGross).toFixed(2));
            ch.spreadCost = Number((num(ch.spreadCost, 0) + spreadCost).toFixed(2));
            ch.slippageCost = Number((num(ch.slippageCost, 0) + slipCost).toFixed(2));
            ch.commissionTotal = Number((num(ch.commissionTotal, 0) + fee).toFixed(2));
            ch.swapTotal = Number((num(ch.swapTotal, 0) + swapFee).toFixed(2));
            ch.swapNights = num(ch.swapNights, 0) + nights;
            ch.feesTotal = Number((ch.spreadCost + ch.slippageCost + ch.commissionTotal + ch.swapTotal).toFixed(2));
            ch.netPnL = Number((ch.netPnL + pnl).toFixed(2));
            ch.bars = Math.max(1, ch.bars + 1);
            ch.openQty = 0;
            ch.unrealizedPnL = 0;
            ch.unrealizedReturnPct = 0;
            ch.waitingReentry = true;
            equitySeries.push({ time: sig.time, equity });
            return true;
        };
        const closeChainLeg = (chainId, sig, reason) => {
            const ch = openChainsMap.get(chainId);
            if (!ch) return;
            closeOpenQty(ch, sig, reason);
            const sym = ch.symbol || sig.symbol || defaultSymbol;
            const avgPx = ch.totalEntryQty > 0 ? (ch.entryNotionalSum / ch.totalEntryQty) : ch.avgEntryPrice;
            const notional = Math.max(1e-9, computePositionNotional(sym, avgPx, ch.totalEntryQty, explicitCs));
            ch.returnPct = Number(((ch.netPnL / notional) * 100).toFixed(2));
        };
        const closeChain = (chainId, sig, reason) => {
            const ch = openChainsMap.get(chainId);
            if (!ch) return;
            openChainsMap.delete(chainId);
            closeOpenQty(ch, sig, reason);
            const sym = ch.symbol || sig.symbol || defaultSymbol;
            const avgPx = ch.totalEntryQty > 0 ? (ch.entryNotionalSum / ch.totalEntryQty) : ch.avgEntryPrice;
            const notional = Math.max(1e-9, computePositionNotional(sym, avgPx, ch.totalEntryQty, explicitCs));
            ch.returnPct = Number(((ch.netPnL / notional) * 100).toFixed(2));
            ch.endTime = Math.max(num(ch.endTime, 0), num(sig.time, 0)) || sig.time;
            ch.waitingReentry = false;
            ch.outcomeTag = reason || sig.tag || 'exit';
            ch.status = 'CLOSED';
            ch.openQty = 0;
            ch.unrealizedPnL = 0;
            closedChains.push(ch);
        };

        for (const sig of filtered) {
            const act = sig.action;
            if (act === 'UPDATE_LEVEL') {
                const uCh = sig.chainId ? openChainsMap.get(sig.chainId) : null;
                if (uCh && num(sig.beTrigger, 0) > 0) {
                    const bePx = num(sig.beTrigger, 0);
                    uCh.beTrigger = bePx;
                    if (!uCh.events) uCh.events = [];
                    if (uCh.events.length < 12) uCh.events.push({ kind: 'BE_SPLIT', time: sig.time, price: num(sig.price, 0), beTrigger: bePx, tag: sig.tag || 'BE_TRIG_SPLIT' });
                }
                continue;
            }
            if (act === 'UPDATE_TP' || act === 'MODIFY_TP') {
                const uCh = sig.chainId ? openChainsMap.get(sig.chainId) : null;
                if (uCh) {
                    const prevTp = uCh.tp;
                    if (!(uCh.origTp > 0) && uCh.tp > 0) uCh.origTp = uCh.tp;
                    if (num(sig.tp, 0) > 0) uCh.tp = num(sig.tp, 0);
                    if (num(sig.sl, 0) > 0) uCh.sl = num(sig.sl, 0);
                    if (num(sig.beTrigger, 0) > 0) uCh.beTrigger = num(sig.beTrigger, 0);
                    if (/be|breakeven|entry/i.test(String(sig.tag || ''))) uCh.beMoved = true;
                    if (!uCh.events) uCh.events = [];
                    if (uCh.events.length < 12) uCh.events.push({ kind: uCh.beMoved ? 'BE_SHIFT' : 'TP_MOD', time: sig.time, price: num(sig.price, 0), tp: uCh.tp, prevTp, beTrigger: uCh.beTrigger, tag: sig.tag || 'UPDATE_TP' });
                }
                continue;
            }
            const isLegClose = act === 'CLOSE_LEG' || act === 'EXIT_LEG' || Boolean(sig.legOnly);
            if (isLegClose || act === 'CLOSE' || act === 'EXIT' || act === 'CLOSE_CHAIN' || act === 'CANCEL_CHAIN') {
                const closeFn = isLegClose ? closeChainLeg : closeChain;
                if (sig.chainId && openChainsMap.has(sig.chainId)) {
                    closeFn(sig.chainId, sig, sig.tag || act.toLowerCase());
                } else if (sig.chainId && skippedChainIds.has(sig.chainId)) {
                    if (!isLegClose) skippedChainIds.delete(sig.chainId);
                } else if (!allowConcurrentChains && openChainsMap.size === 1 && sig.chainId && /^[A-Z]{2,4}\d+$/i.test(sig.chainId)) {
                    // Legacy non-deterministic counter fallback only (never closes unrelated deterministic chainIds)
                    closeFn(Array.from(openChainsMap.keys())[0], sig, sig.tag || act.toLowerCase());
                } else if (!sig.chainId && openChainsMap.size) {
                    for (const cid of Array.from(openChainsMap.keys())) closeFn(cid, sig, sig.tag || 'exit');
                }
                continue;
            }
            if (act !== 'BUY' && act !== 'SELL') continue;

            const direction = act === 'BUY' ? 'LONG' : 'SHORT';
            if (sig.replaceChain && openChainsMap.size) {
                for (const cid of Array.from(openChainsMap.keys())) closeChain(cid, sig, 'replaced');
            } else if (!allowConcurrentChains && openChainsMap.size > 0) {
                const firstKey = openChainsMap.keys().next().value;
                const firstCh = openChainsMap.get(firstKey);
                if (firstCh && firstCh.direction !== direction) {
                    closeChain(firstKey, sig, 'reverse');
                } else if (!sig.chainId || firstKey !== sig.chainId) {
                    if (sig.chainId) skippedChainIds.add(sig.chainId);
                    continue; // Sequential mode: skip new/same-side chain while another is open
                }
            }

            const cid = sig.chainId && !openChainsMap.has(sig.chainId)
                ? sig.chainId
                : (sig.chainId || `C${chainSeq}`);
            if (allowConcurrentChains && maxConcurrentChains > 0 && !openChainsMap.has(cid) && openChainsMap.size >= maxConcurrentChains) {
                if (sig.chainId) skippedChainIds.add(sig.chainId);
                continue; // Global Max Parallel Chains limit
            }
            const qty = sig.qty > 0 ? sig.qty : defaultQty;
            const entryDir = direction === 'LONG' ? 1 : -1;
            const fillEntry = Number(sig.price) + entryDir * sideAdverse;
            const entryLeg = {
                tradeNumber: tradeSeq++,
                chainId: cid,
                action: act,
                time: sig.time,
                price: Number(fillEntry.toFixed(6)),
                qty,
                pnl: 0,
                cumulativeEquity: equity,
                tag: sig.tag || 'entry',
            };
            executedTrades.push(entryLeg);
            if (!openChainsMap.has(cid)) {
                openChainsMap.set(cid, {
                    chainId: cid,
                    symbol: sig.symbol || defaultSymbol,
                    chainNumber: chainSeq++,
                    direction,
                    startTime: sig.time,
                    lastEntryTime: sig.time,
                    endTime: null,
                    bars: 1,
                    entries: [entryLeg],
                    exits: [],
                    legs: [entryLeg],
                    openQty: qty,
                    totalEntryQty: qty,
                    entryNotionalSum: fillEntry * qty,
                    avgEntryPrice: fillEntry,
                    rawAvgEntryPrice: Number(sig.price),
                    rawGrossPnL: 0,
                    spreadCost: 0,
                    slippageCost: 0,
                    commissionTotal: 0,
                    swapTotal: 0,
                    swapNights: 0,
                    feesTotal: 0,
                    sl: num(sig.sl, 0),
                    tp: num(sig.tp, 0),
                    origTp: num(sig.tp, 0),
                    beTrigger: num(sig.beTrigger, 0),
                    beMoved: false,
                    netPnL: 0,
                    returnPct: 0,
                    unrealizedPnL: 0,
                    unrealizedReturnPct: 0,
                    waitingReentry: false,
                    outcomeTag: '',
                    pivotTime: num(sig.pivotTime || sig.setupTime, 0),
                    status: 'OPEN',
                });
            } else {
                const ch = openChainsMap.get(cid);
                const prevOpen = ch.openQty;
                const newOpen = Number((prevOpen + qty).toFixed(6));
                ch.avgEntryPrice = prevOpen > 0 ? (((ch.avgEntryPrice * prevOpen) + (fillEntry * qty)) / newOpen) : fillEntry;
                ch.rawAvgEntryPrice = prevOpen > 0 ? (((num(ch.rawAvgEntryPrice, ch.avgEntryPrice) * prevOpen) + (Number(sig.price) * qty)) / newOpen) : Number(sig.price);
                ch.totalEntryQty = Number((ch.totalEntryQty + qty).toFixed(6));
                ch.entryNotionalSum = num(ch.entryNotionalSum, 0) + (fillEntry * qty);
                ch.openQty = newOpen;
                ch.lastEntryTime = sig.time;
                ch.waitingReentry = false;
                if (num(sig.sl, 0) > 0) ch.sl = num(sig.sl, 0);
                if (num(sig.tp, 0) > 0) ch.tp = num(sig.tp, 0);
                if (num(sig.beTrigger, 0) > 0) ch.beTrigger = num(sig.beTrigger, 0);
                ch.entries.push(entryLeg);
                ch.legs.push(entryLeg);
            }
        }

        const rawMark = num(opts.markPrice, 0);
        const lastSig = filtered.length ? filtered[filtered.length - 1] : null;
        const markPx = rawMark > 0 ? rawMark : (lastSig ? num(lastSig.close, num(lastSig.price, 0)) : 0);
        const markTimeMs = num(opts.markTimeMs, 0) || Math.max(opts.barWindow ? num(opts.barWindow.endMs, 0) : 0, lastSig ? num(lastSig.time, 0) : 0);
        const openChains = Array.from(openChainsMap.values()).map((ch) => {
            if (ch.openQty > 0 && markPx > 0) {
                const dir = ch.direction === 'LONG' ? 1 : -1;
                const sym = ch.symbol || defaultSymbol;
                const openMs = num(ch.lastEntryTime, num(ch.startTime, 0));
                const openNights = swapPerLotPerDay ? calcSwapNights(openMs, markTimeMs) : 0;
                const openSwap = swapPerLotPerDay && openNights > 0 ? Number((swapPerLotPerDay * ch.openQty * openNights).toFixed(2)) : 0;
                const openRaw = Number(computePositionGross(sym, num(ch.rawAvgEntryPrice, ch.avgEntryPrice), markPx, dir, ch.openQty, explicitCs).toFixed(2));
                const openSpread = halfSpread > 0 ? Number(computePositionGross(sym, 0, halfSpread, 1, ch.openQty, explicitCs).toFixed(2)) : 0;
                const openSlip = slipPts > 0 ? Number(computePositionGross(sym, 0, slipPts, 1, ch.openQty, explicitCs).toFixed(2)) : 0;
                const u = Number((computePositionGross(sym, ch.avgEntryPrice, markPx, dir, ch.openQty, explicitCs) - openSwap).toFixed(2));
                const notional = Math.max(1e-9, computePositionNotional(sym, ch.avgEntryPrice, ch.openQty, explicitCs));
                return { ...ch, markPrice: markPx, rawGrossPnL: Number((num(ch.rawGrossPnL, 0) + openRaw).toFixed(2)), spreadCost: Number((num(ch.spreadCost, 0) + openSpread).toFixed(2)), slippageCost: Number((num(ch.slippageCost, 0) + openSlip).toFixed(2)), swap: openSwap !== 0 ? Number((-openSwap).toFixed(2)) : 0, swapTotal: Number((num(ch.swapTotal, 0) + openSwap).toFixed(2)), swapNights: num(ch.swapNights, 0) + openNights, feesTotal: Number((num(ch.feesTotal, 0) + openSpread + openSlip + openSwap).toFixed(2)), waitingReentry: false, unrealizedPnL: u, unrealizedReturnPct: Number(((u / notional) * 100).toFixed(2)) };
            }
            return { ...ch, markPrice: markPx, swap: 0, waitingReentry: !(ch.openQty > 0), unrealizedPnL: 0, unrealizedReturnPct: 0 };
        });

        const config = {
            allowConcurrentChains,
            maxConcurrentChains,
            rangePreset: win.preset,
            startDate: win.startMs > 0 ? new Date(win.startMs).toISOString().split('T')[0] : '',
            endDate: win.endMs > 0 ? new Date(win.endMs).toISOString().split('T')[0] : '',
            isLiveEnd: win.isLiveEnd,
            initialCapital,
            fixedLots: defaultQty,
            commissionPerLot: commPerLot,
            spreadPips,
            slippagePips,
            swapPerLotPerDay,
            contractSize: explicitCs || inferContractSize(defaultSymbol, 0),
            markPrice: markPx,
            sourceMode: 'sandbox',
            accountId: '__sandbox__',
            accountName: 'Temp Sandbox',
        };
        let sumRaw = 0, sumSp = 0, sumSl = 0, sumCm = 0, sumSw = 0;
        for (const c of closedChains) { sumRaw += num(c.rawGrossPnL, 0); sumSp += num(c.spreadCost, 0); sumSl += num(c.slippageCost, 0); sumCm += num(c.commissionTotal, 0); sumSw += num(c.swapTotal, 0); }
        for (const c of openChains) { sumRaw += num(c.rawGrossPnL, 0); sumSp += num(c.spreadCost, 0); sumSl += num(c.slippageCost, 0); sumCm += num(c.commissionTotal, 0); sumSw += num(c.swapTotal, 0); }
        const summary = {
            ...buildSummaryMetrics(initialCapital, equity, closedChains, openChains, executedTrades, equitySeries),
            rawGrossPnL: Number(sumRaw.toFixed(2)), spreadCost: Number(sumSp.toFixed(2)), slippageCost: Number(sumSl.toFixed(2)),
            commissionTotal: Number(sumCm.toFixed(2)), swapTotal: Number(sumSw.toFixed(2)),
            feesTotal: Number((sumSp + sumSl + sumCm + sumSw).toFixed(2)),
            allowConcurrentChains,
            maxConcurrentChains,
        };
        return {
            strategyName: String(strategyName || 'Strategy'),
            config,
            dateRange: computeDateRangeMeta(win, closedChains.length, openChains.length, executedTrades.length, list.length),
            summary,
            equitySeries,
            closedChains: closedChains.slice().reverse(),
            openChains,
            executedTrades,
        };
    }

    function buildResultsFromPaperAccount(strategyName, acc, positions, historyRows, opts = {}) {
        const init = Math.max(10, num(acc && (acc.initialBalance || acc.balance), 100000));
        const explicitCs = num(opts.contractSize, 0);
        const rows = (Array.isArray(historyRows) ? historyRows : [])
            .filter((r) => r && parseChainComment(r.comment || r.openComment))
            .slice()
            .sort((a, b) => num(a.close_ts || a.ts, 0) - num(b.close_ts || b.ts, 0));
        const openPos = (Array.isArray(positions) ? positions : [])
            .filter((p) => p && parseChainComment(p.comment));

        const allTimes = [
            ...rows.map((r) => normalizeTsMs(r.close_ts || r.open_ts || r.ts)),
            ...openPos.map((p) => normalizeTsMs(p.ts || p.open_ts)),
        ].filter((t) => t > 0);
        const win = resolveDateWindow(opts.rangePreset, opts.startDate, opts.endDate, opts.isLiveEnd, allTimes);

        let equity = init;
        let tradeSeq = 1;
        let chainSeq = 1;
        const closedMap = new Map();
        const executedTrades = [];
        const equitySeries = rows.length ? [{ time: normalizeTsMs(rows[0].open_ts || rows[0].ts || win.startMs), equity: init }] : [];

        for (const r of rows) {
            const parsed = parseChainComment(r.comment || r.openComment);
            const tOpen = normalizeTsMs(r.open_ts || r.ts);
            const tClose = normalizeTsMs(r.close_ts || r.ts || tOpen);
            if (tClose < win.startMs || tClose > win.endMs) continue;
            const side = String(r.type || 'BUY').toUpperCase() === 'SELL' ? 'SHORT' : 'LONG';
            const lots = num(r.lots, 0.01);
            const entryPx = num(r.open_price || r.price, 0);
            const closePx = num(r.close_price || r.price, entryPx);
            const pnl = Number(num(r.profit, 0).toFixed(2));
            equity = Number((equity + pnl).toFixed(2));
            const eLeg = { tradeNumber: tradeSeq++, chainId: parsed.chainId, action: side === 'LONG' ? 'BUY' : 'SELL', time: tOpen || tClose, price: entryPx, qty: lots, pnl: 0, cumulativeEquity: equity - pnl };
            const xLeg = { tradeNumber: tradeSeq++, chainId: parsed.chainId, action: side === 'LONG' ? 'SELL' : 'BUY', time: tClose, price: closePx, qty: lots, pnl, cumulativeEquity: equity };
            executedTrades.push(eLeg, xLeg);
            if (!closedMap.has(parsed.chainId)) {
                closedMap.set(parsed.chainId, {
                    chainId: parsed.chainId, chainNumber: chainSeq++, direction: side,
                    startTime: eLeg.time, endTime: tClose, bars: 1,
                    entries: [], exits: [], legs: [],
                    openQty: 0, totalEntryQty: 0, avgEntryPrice: entryPx,
                    netPnL: 0, returnPct: 0, unrealizedPnL: 0, unrealizedReturnPct: 0, status: 'CLOSED',
                });
            }
            const ch = closedMap.get(parsed.chainId);
            ch.entries.push(eLeg); ch.exits.push(xLeg); ch.legs.push(eLeg, xLeg);
            ch.endTime = Math.max(ch.endTime || 0, tClose);
            ch.totalEntryQty = Number((ch.totalEntryQty + lots).toFixed(6));
            ch.netPnL = Number((ch.netPnL + pnl).toFixed(2));
            const notional = Math.max(1e-9, computePositionNotional(r.symbol || opts.symbol || '', entryPx, ch.totalEntryQty, explicitCs));
            ch.returnPct = Number(((ch.netPnL / notional) * 100).toFixed(2));
            equitySeries.push({ time: tClose, equity });
        }

        const openMap = new Map();
        for (const p of openPos) {
            const parsed = parseChainComment(p.comment);
            const side = String(p.type || 'BUY').toUpperCase() === 'SELL' ? 'SHORT' : 'LONG';
            const lots = num(p.lots, 0.01);
            const entryPx = num(p.open_price || p.price, 0);
            const tOpen = normalizeTsMs(p.ts || p.open_ts) || Date.now();
            const u = Number(num(p.profit, 0).toFixed(2));
            const eLeg = { tradeNumber: tradeSeq++, chainId: parsed.chainId, action: side === 'LONG' ? 'BUY' : 'SELL', time: tOpen, price: entryPx, qty: lots, pnl: 0, cumulativeEquity: equity };
            executedTrades.push(eLeg);
            if (!openMap.has(parsed.chainId)) {
                const prior = closedMap.get(parsed.chainId);
                if (prior) closedMap.delete(parsed.chainId);
                openMap.set(parsed.chainId, prior ? {
                    ...prior,
                    endTime: null,
                    openQty: lots,
                    totalEntryQty: Number((prior.totalEntryQty + lots).toFixed(6)),
                    avgEntryPrice: entryPx,
                    unrealizedPnL: u,
                    unrealizedReturnPct: Number(((u / Math.max(1e-9, computePositionNotional(p.symbol || opts.symbol || '', entryPx, lots, explicitCs))) * 100).toFixed(2)),
                    waitingReentry: false,
                    status: 'OPEN',
                    entries: [...prior.entries, eLeg],
                    legs: [...prior.legs, eLeg],
                } : {
                    chainId: parsed.chainId, chainNumber: chainSeq++, direction: side,
                    startTime: tOpen, endTime: null, bars: 1,
                    entries: [eLeg], exits: [], legs: [eLeg],
                    openQty: lots, totalEntryQty: lots, avgEntryPrice: entryPx,
                    netPnL: 0, returnPct: 0,
                    unrealizedPnL: u, unrealizedReturnPct: Number(((u / Math.max(1e-9, computePositionNotional(p.symbol || opts.symbol || '', entryPx, lots, explicitCs))) * 100).toFixed(2)),
                    waitingReentry: false,
                    status: 'OPEN',
                });
            } else {
                const ch = openMap.get(parsed.chainId);
                const newOpen = Number((ch.openQty + lots).toFixed(6));
                ch.avgEntryPrice = ((ch.avgEntryPrice * ch.openQty) + (entryPx * lots)) / newOpen;
                ch.openQty = newOpen;
                ch.totalEntryQty = Number((ch.totalEntryQty + lots).toFixed(6));
                ch.unrealizedPnL = Number((ch.unrealizedPnL + u).toFixed(2));
                ch.entries.push(eLeg);
                ch.legs.push(eLeg);
            }
        }
        const openChains = Array.from(openMap.values());

        const closedChains = Array.from(closedMap.values());
        const allowConcurrentChains = Boolean(opts.allowConcurrentChains);
        const maxConcurrentChains = Number.isFinite(Number(opts.maxConcurrentChains)) ? Math.max(0, Math.floor(Number(opts.maxConcurrentChains))) : 0;
        const config = {
            allowConcurrentChains,
            maxConcurrentChains,
            rangePreset: win.preset,
            startDate: win.startMs > 0 ? new Date(win.startMs).toISOString().split('T')[0] : '',
            endDate: win.endMs > 0 ? new Date(win.endMs).toISOString().split('T')[0] : '',
            isLiveEnd: win.isLiveEnd,
            initialCapital: init,
            sourceMode: 'paper',
            accountId: acc ? String(acc.id) : '',
            accountName: acc ? String(acc.name || acc.id) : 'Paper Account',
        };
        const summary = {
            ...buildSummaryMetrics(init, equity, closedChains, openChains, executedTrades, equitySeries),
            allowConcurrentChains,
        };
        return {
            strategyName: String(strategyName || 'Strategy'),
            config,
            dateRange: computeDateRangeMeta(win, closedChains.length, openChains.length, executedTrades.length, rows.length + openPos.length),
            summary,
            equitySeries,
            closedChains: closedChains.slice().reverse(),
            openChains,
            executedTrades,
        };
    }

    const api = {
        MAX_SIGNALS_PER_STRAT,
        normalizeTsMs,
        parseChainComment,
        isModifyAction,
        resolveSignalTrigger,
        shouldAcceptSignal,
        normalizeSignalEvent,
        inferContractSize,
        computePositionGross,
        signalDedupKey,
        resolveDateWindow,
        buildSummaryMetrics,
        simulateSignals,
        buildResultsFromPaperAccount,
    };

    if (root) root.TVStrategyTesterMath = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
