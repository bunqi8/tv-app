/**
 * Pure Indicator-to-Strategy Math, Rules, Sizing, Trade Chains & Repaint Guard
 * ----------------------------------------------------------------------------
 * Zero DOM / chart / localStorage globals so it runs directly under `node --test`.
 */
(function (root) {
    'use strict';

    const DEFAULT_RULE_CONFIG = Object.freeze({
        enabled: false,
        indicatorName: '',
        indicatorSource: 'local', // 'default' | 'local' | 'remote'
        indicatorId: '',
        ruleMode: 'hook', // 'hook' (signals(ctx) / strategy.buy/sell) | 'plot_rule'
        execTiming: 'bar_close', // 'bar_close' | 'intrabar'
        chainMode: 'sequential', // 'sequential' | 'concurrent' | 'pyramid'
        maxConcurrentChains: 5,
        maxLegs: 3,
        reverseOnOpposite: true,
        sizingMode: 'fixed_lots', // 'fixed_lots' | 'equity_pct' | 'risk_pct'
        fixedLots: 0.01,
        equityPct: 2,
        riskPct: 1,
        slMode: 'none', // 'none' | 'points' | 'pct'
        slValue: 0,
        tpMode: 'none', // 'none' | 'points' | 'pct'
        tpValue: 0,
        warmupBars: 20,
        autoPlot: true,
        buyRule: { op: 'cross_over', left: 'close', right: 'plot_0', value: 0 },
        sellRule: { op: 'cross_under', left: 'close', right: 'plot_0', value: 0 },
        exitRule: { enabled: false, op: 'cross_under', left: 'close', right: 'plot_0', value: 0 },
    });

    function num(v, fb = 0) {
        const n = Number(v);
        return Number.isFinite(n) ? n : fb;
    }

    function normalizeRuleClause(raw, fallback) {
        const r = raw && typeof raw === 'object' ? raw : {};
        const fb = fallback || { op: 'cross_over', left: 'close', right: 'plot_0', value: 0 };
        const allowedOps = ['cross_over', 'cross_under', 'above', 'below', 'state_flip_up', 'state_flip_down'];
        const op = allowedOps.includes(r.op) ? r.op : fb.op;
        return {
            enabled: r.enabled !== undefined ? Boolean(r.enabled) : (fb.enabled !== undefined ? Boolean(fb.enabled) : true),
            op,
            left: String(r.left || fb.left || 'close').trim(),
            right: String(r.right !== undefined ? r.right : (fb.right || 'value')).trim(),
            value: num(r.value, num(fb.value, 0)),
        };
    }

    function normalizeConfig(raw) {
        const r = raw && typeof raw === 'object' ? raw : {};
        const ruleMode = r.ruleMode === 'plot_rule' ? 'plot_rule' : 'hook';
        const execTiming = r.execTiming === 'intrabar' ? 'intrabar' : 'bar_close';
        const chainMode = ['sequential', 'concurrent', 'pyramid'].includes(r.chainMode) ? r.chainMode : 'sequential';
        const sizingMode = ['fixed_lots', 'equity_pct', 'risk_pct'].includes(r.sizingMode) ? r.sizingMode : 'fixed_lots';
        const slMode = ['none', 'points', 'pct'].includes(r.slMode) ? r.slMode : 'none';
        const tpMode = ['none', 'points', 'pct'].includes(r.tpMode) ? r.tpMode : 'none';
        const rawRunMode = String(r.runMode || '').toLowerCase();
        const runMode = ['backtest', 'live', 'replay'].includes(rawRunMode)
            ? rawRunMode
            : (r.enabled ? 'live' : 'backtest');
        return {
            enabled: Boolean(r.enabled),
            runMode,
            indicatorName: String(r.indicatorName || '').trim(),
            indicatorSource: ['default', 'local', 'remote', 'builtin'].includes(r.indicatorSource) ? r.indicatorSource : 'local',
            indicatorId: String(r.indicatorId || '').trim(),
            ruleMode,
            execTiming,
            chainMode,
            maxConcurrentChains: Math.max(1, Math.min(20, Math.round(num(r.maxConcurrentChains, DEFAULT_RULE_CONFIG.maxConcurrentChains)))),
            maxLegs: Math.max(1, Math.min(50, Math.round(num(r.maxLegs, DEFAULT_RULE_CONFIG.maxLegs)))),
            reverseOnOpposite: r.reverseOnOpposite !== undefined ? Boolean(r.reverseOnOpposite) : true,
            sizingMode,
            fixedLots: Math.max(0.0001, num(r.fixedLots, DEFAULT_RULE_CONFIG.fixedLots)),
            equityPct: Math.max(0.01, Math.min(100, num(r.equityPct, DEFAULT_RULE_CONFIG.equityPct))),
            riskPct: Math.max(0.01, Math.min(50, num(r.riskPct, DEFAULT_RULE_CONFIG.riskPct))),
            slMode,
            slValue: Math.max(0, num(r.slValue, 0)),
            tpMode,
            tpValue: Math.max(0, num(r.tpValue, 0)),
            warmupBars: Math.max(0, Math.min(5000, Math.round(num(r.warmupBars, DEFAULT_RULE_CONFIG.warmupBars)))),
            autoPlot: r.autoPlot !== undefined ? Boolean(r.autoPlot) : true,
            strategyOnlyLock: r.strategyOnlyLock !== undefined ? Boolean(r.strategyOnlyLock) : true,
            boundSymbol: String(r.boundSymbol || '').trim().toUpperCase(),
            boundRes: String(r.boundRes || '').trim().toUpperCase(),
            boundBroker: String(r.boundBroker || '').trim().toLowerCase(),
            boundServer: String(r.boundServer || '').trim(),
            buyRule: normalizeRuleClause(r.buyRule, DEFAULT_RULE_CONFIG.buyRule),
            sellRule: normalizeRuleClause(r.sellRule, DEFAULT_RULE_CONFIG.sellRule),
            exitRule: normalizeRuleClause(r.exitRule, DEFAULT_RULE_CONFIG.exitRule),
            updatedAt: num(r.updatedAt, 0),
        };
    }

    function computeRuleHash(cfg) {
        const c = normalizeConfig(cfg);
        const s = JSON.stringify({
            ind: c.indicatorName, id: c.indicatorId, mode: c.ruleMode, exec: c.execTiming,
            chain: c.chainMode, maxC: c.maxConcurrentChains, legs: c.maxLegs, rev: c.reverseOnOpposite,
            sz: c.sizingMode, lots: c.fixedLots, eqP: c.equityPct, rP: c.riskPct,
            sl: [c.slMode, c.slValue], tp: [c.tpMode, c.tpValue], warm: c.warmupBars,
            b: c.buyRule, s: c.sellRule, x: c.exitRule,
        });
        let h = 2166136261;
        for (let i = 0; i < s.length; i++) {
            h ^= s.charCodeAt(i);
            h = Math.imul(h, 16777619);
        }
        return (h >>> 0).toString(16).padStart(8, '0');
    }

    function resolveOperand(key, bar, plots, fallbackValue = 0) {
        const k = String(key || '').trim();
        if (!k || k === 'value' || k === 'const') return num(fallbackValue, NaN);
        const low = k.toLowerCase();
        if (low === 'close' || low === 'open' || low === 'high' || low === 'low' || low === 'volume') {
            return bar ? num(bar[low], NaN) : NaN;
        }
        if (plots && typeof plots === 'object' && plots[k] !== undefined) {
            return num(plots[k], NaN);
        }
        if (/^-?\d+(\.\d+)?$/.test(k)) return Number(k);
        return NaN;
    }

    function evaluateRuleCondition(rule, bar, prevBar, plots, prevPlots) {
        if (!rule || rule.enabled === false) return false;
        const lNow = resolveOperand(rule.left, bar, plots, rule.value);
        const rNow = resolveOperand(rule.right, bar, plots, rule.value);
        const lPrev = resolveOperand(rule.left, prevBar, prevPlots, rule.value);
        const rPrev = resolveOperand(rule.right, prevBar, prevPlots, rule.value);
        if (rule.op === 'above') return Number.isFinite(lNow) && Number.isFinite(rNow) && lNow > rNow;
        if (rule.op === 'below') return Number.isFinite(lNow) && Number.isFinite(rNow) && lNow < rNow;
        if (rule.op === 'cross_over') {
            return Number.isFinite(lNow) && Number.isFinite(rNow) && Number.isFinite(lPrev) && Number.isFinite(rPrev)
                && lPrev <= rPrev && lNow > rNow;
        }
        if (rule.op === 'cross_under') {
            return Number.isFinite(lNow) && Number.isFinite(rNow) && Number.isFinite(lPrev) && Number.isFinite(rPrev)
                && lPrev >= rPrev && lNow < rNow;
        }
        if (rule.op === 'state_flip_up') {
            return Number.isFinite(lNow) && Number.isFinite(lPrev) && lPrev <= 0 && lNow > 0;
        }
        if (rule.op === 'state_flip_down') {
            return Number.isFinite(lNow) && Number.isFinite(lPrev) && lPrev >= 0 && lNow < 0;
        }
        return false;
    }

    function computeSlTp(cfg, side, entryPrice) {
        const px = num(entryPrice, 0);
        if (!(px > 0)) return { sl: 0, tp: 0 };
        const dir = side === 'SELL' ? -1 : 1;
        let sl = 0, tp = 0;
        if (cfg.slMode === 'points' && cfg.slValue > 0) sl = px - dir * cfg.slValue;
        else if (cfg.slMode === 'pct' && cfg.slValue > 0) sl = px * (1 - dir * cfg.slValue / 100);
        if (cfg.tpMode === 'points' && cfg.tpValue > 0) tp = px + dir * cfg.tpValue;
        else if (cfg.tpMode === 'pct' && cfg.tpValue > 0) tp = px * (1 + dir * cfg.tpValue / 100);
        return {
            sl: sl > 0 ? Number(sl.toFixed(6)) : 0,
            tp: tp > 0 ? Number(tp.toFixed(6)) : 0,
        };
    }

    function computeOrderLots(cfg, equity, entryPrice, slPrice, contractSize = 1) {
        const baseLot = Math.max(0.0001, num(cfg.fixedLots, 0.01));
        if (cfg.sizingMode === 'fixed_lots') return baseLot;
        const eq = Math.max(0, num(equity, 0));
        const px = Math.max(0, num(entryPrice, 0));
        const mult = Math.max(0.0001, num(contractSize, 1));
        if (!(eq > 0 && px > 0)) return baseLot;
        if (cfg.sizingMode === 'equity_pct') {
            const raw = (eq * (cfg.equityPct / 100)) / (px * mult);
            return Math.max(0.0001, Number(raw.toFixed(4)));
        }
        if (cfg.sizingMode === 'risk_pct') {
            const dist = Math.abs(px - num(slPrice, 0));
            if (!(dist > 0)) return baseLot;
            const raw = (eq * (cfg.riskPct / 100)) / (dist * mult);
            return Math.max(0.0001, Number(raw.toFixed(4)));
        }
        return baseLot;
    }

    function formatChainComment(chainId, tag = '', ruleHash = '') {
        const cid = String(chainId || '1').replace(/[\[\]\s]+/g, '').slice(0, 24) || '1';
        const h = ruleHash ? `@${String(ruleHash).slice(0, 8)}` : '';
        const t = String(tag || '').trim().slice(0, 32);
        return `[STRAT:${cid}${h}]${t ? ' ' + t : ''}`;
    }

    function parseChainComment(comment) {
        const m = /^\[STRAT:([^\]@]+)(?:@([0-9a-f]{6,12}))?\]\s*(.*)$/i.exec(String(comment || '').trim());
        if (!m) return null;
        return { chainId: m[1], ruleHash: m[2] || '', tag: m[3] || '' };
    }

    function applyChainPolicy(cfg, rawIntent, state) {
        const c = normalizeConfig(cfg);
        const st = state || { activeChainId: '', nextChainSeq: 1, openLegs: 0, openSide: '', openChainIds: new Set() };
        const openSet = st.openChainIds instanceof Set
            ? st.openChainIds
            : (Array.isArray(st.openChainIds) ? new Set(st.openChainIds) : null);
        const act = String(rawIntent?.action || '').toUpperCase();
        const explicitId = rawIntent?.chainId ? String(rawIntent.chainId) : '';
        const out = [];
        if (act === 'CLOSE' || act === 'EXIT' || act === 'CLOSE_LEG' || act === 'EXIT_LEG') {
            if (st.openLegs > 0) {
                if (explicitId && openSet && openSet.size > 0 && !openSet.has(explicitId)) return out;
                out.push({ action: (act === 'CLOSE_LEG' || act === 'EXIT_LEG') ? 'CLOSE_LEG' : 'CLOSE', chainId: explicitId || st.activeChainId || '1', tag: rawIntent.tag || 'exit' });
            }
            return out;
        }
        if (act !== 'BUY' && act !== 'SELL') return out;
        const isKnownOpen = Boolean(explicitId && (openSet ? openSet.has(explicitId) : (st.activeChainId && explicitId === st.activeChainId)));
        if (st.openLegs > 0 && st.openSide && st.openSide !== act) {
            if (c.reverseOnOpposite) {
                out.push({ action: 'CLOSE', chainId: st.activeChainId || explicitId || '1', tag: 'reverse' });
            } else if (c.chainMode !== 'concurrent') {
                return out;
            }
        } else if (st.openLegs > 0 && st.openSide === act) {
            if (c.chainMode === 'sequential' && !isKnownOpen) return out;
            if (c.chainMode === 'pyramid' && st.openLegs >= c.maxLegs) return out;
            if (c.chainMode === 'concurrent' && c.maxConcurrentChains > 0) {
                const openChains = openSet ? openSet.size : Number(st.openChainsCount ?? (st.openLegs > 0 ? 1 : 0));
                if (!isKnownOpen && openChains >= c.maxConcurrentChains) return out;
            }
        }
        const chainId = explicitId || (st.openLegs > 0 && c.chainMode === 'pyramid' && st.openSide === act
            ? st.activeChainId
            : `C${st.nextChainSeq++}`);
        out.push({ action: act, chainId, qty: rawIntent.qty, sl: rawIntent.sl, tp: rawIntent.tp, tag: rawIntent.tag || '' });
        return out;
    }

    function evaluateBarRules(cfg, barIndex, bar, prevBar, plots, prevPlots, state) {
        const c = normalizeConfig(cfg);
        if (barIndex < c.warmupBars || c.ruleMode !== 'plot_rule') return [];
        const intents = [];
        if (c.exitRule && c.exitRule.enabled && evaluateRuleCondition(c.exitRule, bar, prevBar, plots, prevPlots)) {
            intents.push(...applyChainPolicy(c, { action: 'CLOSE', tag: 'exit_rule' }, state));
        }
        if (evaluateRuleCondition(c.buyRule, bar, prevBar, plots, prevPlots)) {
            intents.push(...applyChainPolicy(c, { action: 'BUY', tag: 'buy_rule' }, state));
        } else if (evaluateRuleCondition(c.sellRule, bar, prevBar, plots, prevPlots)) {
            intents.push(...applyChainPolicy(c, { action: 'SELL', tag: 'sell_rule' }, state));
        }
        return intents;
    }

    function groupHistoryByChain(historyRows, openPositions = []) {
        const chains = new Map();
        const touch = (chainId) => {
            if (!chains.has(chainId)) {
                chains.set(chainId, {
                    chainId, source: 'signal', side: '', legs: 0, openLegs: 0, totalLots: 0,
                    netPnL: 0, firstTs: Infinity, lastTs: 0, symbol: '', ruleHash: '', rows: [],
                });
            }
            return chains.get(chainId);
        };
        for (const row of (Array.isArray(historyRows) ? historyRows : [])) {
            const parsed = parseChainComment(row && (row.comment || row.openComment));
            if (!parsed) continue;
            const g = touch(parsed.chainId);
            g.legs += 1;
            g.totalLots = Number((g.totalLots + num(row.lots, 0)).toFixed(4));
            g.netPnL = Number((g.netPnL + num(row.profit, 0)).toFixed(2));
            g.side = g.side || String(row.type || '').toUpperCase();
            g.symbol = g.symbol || String(row.symbol || '');
            g.ruleHash = g.ruleHash || parsed.ruleHash;
            const tOpen = num(row.open_ts, 0), tClose = num(row.close_ts, tOpen);
            if (tOpen > 0) g.firstTs = Math.min(g.firstTs, tOpen);
            if (tClose > 0) g.lastTs = Math.max(g.lastTs, tClose);
            g.rows.push(row);
        }
        for (const pos of (Array.isArray(openPositions) ? openPositions : [])) {
            const parsed = parseChainComment(pos && pos.comment);
            if (!parsed) continue;
            const g = touch(parsed.chainId);
            g.legs += 1;
            g.openLegs += 1;
            g.totalLots = Number((g.totalLots + num(pos.lots, 0)).toFixed(4));
            g.netPnL = Number((g.netPnL + num(pos.profit, 0)).toFixed(2));
            g.side = g.side || String(pos.type || '').toUpperCase();
            g.symbol = g.symbol || String(pos.symbol || '');
            g.ruleHash = g.ruleHash || parsed.ruleHash;
            const tOpen = num(pos.ts, 0);
            if (tOpen > 0) g.firstTs = Math.min(g.firstTs, tOpen);
            g.rows.push(pos);
        }
        return Array.from(chains.values()).sort((a, b) => (b.lastTs || b.firstTs || 0) - (a.lastTs || a.firstTs || 0));
    }

    class RepaintTracker {
        constructor() {
            this.seen = new Map();
            this.repaintCount = 0;
            this.events = [];
        }
        recordClosedBar(barTimeMs, signalKey) {
            const t = num(barTimeMs, 0);
            const sig = String(signalKey || 'NONE');
            if (!(t > 0)) return false;
            if (!this.seen.has(t)) {
                this.seen.set(t, sig);
                if (this.seen.size > 5000) {
                    const firstKey = this.seen.keys().next().value;
                    this.seen.delete(firstKey);
                }
                return false;
            }
            const prev = this.seen.get(t);
            if (prev !== sig) {
                this.repaintCount += 1;
                this.seen.set(t, sig);
                this.events.push({ time: t, prev, next: sig });
                if (this.events.length > 50) this.events.shift();
                return true;
            }
            return false;
        }
        reset() {
            this.seen.clear();
            this.repaintCount = 0;
            this.events = [];
        }
    }

    function runBacktestOnBars(cfg, bars, plotSeriesFn, opts = {}) {
        const c = normalizeConfig(cfg);
        const list = Array.isArray(bars) ? bars : [];
        const initBal = Math.max(100, num(opts.initialBalance, 100000));
        const commPerLot = Math.max(0, num(opts.commissionPerLot, 0));
        const slippagePts = Math.max(0, num(opts.slippagePts, 0));
        const contractSize = num(opts.contractSize, 0) > 0 ? num(opts.contractSize, 0) : 1;
        let equity = initBal, peak = initBal, maxDd = 0;
        const openPos = [];
        const closedTrades = [];
        const state = { activeChainId: '', nextChainSeq: 1, openLegs: 0, openSide: '', openChainIds: new Set(), openChainsCount: 0 };
        let prevPlots = null;
        const syncOpenState = () => {
            state.openLegs = openPos.length;
            state.openChainIds = new Set(openPos.map((p) => p.chainId).filter(Boolean));
            state.openChainsCount = state.openChainIds.size;
            state.openSide = openPos.length ? openPos[openPos.length - 1].side : '';
            state.activeChainId = openPos.length ? openPos[openPos.length - 1].chainId : '';
        };

        const closeMatching = (chainId, exitPx, exitTime, reason) => {
            const closeAll = !chainId || reason === 'reverse' || reason === 'exit_rule' || reason === 'end_of_bars';
            const keep = [];
            for (const p of openPos) {
                if (!closeAll && p.chainId !== chainId) { keep.push(p); continue; }
                const dir = p.side === 'BUY' ? 1 : -1;
                const fillExit = exitPx - dir * slippagePts;
                const gross = (fillExit - p.entryPrice) * dir * p.lots * contractSize;
                const fees = commPerLot * p.lots * 2;
                const pnl = Number((gross - fees).toFixed(2));
                equity = Number((equity + pnl).toFixed(2));
                closedTrades.push({ ...p, exitPrice: fillExit, exitTime, pnl, reason });
                if (equity > peak) peak = equity;
                const dd = peak > 0 ? ((peak - equity) / peak) * 100 : 0;
                if (dd > maxDd) maxDd = dd;
            }
            openPos.length = 0; openPos.push(...keep);
            syncOpenState();
        };
        const closeAllOpen = (exitPx, exitTime, reason) => closeMatching('', exitPx, exitTime, reason);

        for (let i = 0; i < list.length; i++) {
            const bar = list[i];
            const prevBar = i > 0 ? list[i - 1] : null;
            const plots = typeof plotSeriesFn === 'function' ? (plotSeriesFn(bar, i, list) || {}) : (bar.plots || {});

            // Check SL/TP intrabar first
            if (openPos.length) {
                const keep = [];
                for (const p of openPos) {
                    const hitSl = p.sl > 0 && (p.side === 'BUY' ? bar.low <= p.sl : bar.high >= p.sl);
                    const hitTp = p.tp > 0 && (p.side === 'BUY' ? bar.high >= p.tp : bar.low <= p.tp);
                    if (hitSl || hitTp) {
                        const exitPx = hitSl ? p.sl : p.tp;
                        const dir = p.side === 'BUY' ? 1 : -1;
                        const pnl = Number(((exitPx - p.entryPrice) * dir * p.lots * contractSize - commPerLot * p.lots * 2).toFixed(2));
                        equity = Number((equity + pnl).toFixed(2));
                        closedTrades.push({ ...p, exitPrice: exitPx, exitTime: bar.time, pnl, reason: hitSl ? 'SL' : 'TP' });
                        if (equity > peak) peak = equity;
                        const dd = peak > 0 ? ((peak - equity) / peak) * 100 : 0;
                        if (dd > maxDd) maxDd = dd;
                    } else keep.push(p);
                }
                openPos.length = 0; openPos.push(...keep);
                syncOpenState();
            }

            const intents = c.ruleMode === 'plot_rule'
                ? evaluateBarRules(c, i, bar, prevBar, plots, prevPlots, state)
                : (plots && Array.isArray(plots.__intents) && i >= c.warmupBars
                    ? plots.__intents.flatMap((it) => applyChainPolicy(c, it, state))
                    : []);

            const fillBase = (c.execTiming === 'bar_close' && i + 1 < list.length) ? num(list[i + 1].open, bar.close) : num(bar.close, 0);
            for (const it of intents) {
                if (it.action === 'CLOSE' || it.action === 'CLOSE_LEG' || it.action === 'EXIT_LEG') closeMatching(it.chainId, fillBase, bar.time, it.tag || 'signal_exit');
                else if (it.action === 'BUY' || it.action === 'SELL') {
                    const dir = it.action === 'BUY' ? 1 : -1;
                    const entryPx = fillBase + dir * slippagePts;
                    const calcSlTp = computeSlTp(c, it.action, entryPx);
                    const sl = it.sl > 0 ? it.sl : calcSlTp.sl;
                    const tp = it.tp > 0 ? it.tp : calcSlTp.tp;
                    const lots = it.qty > 0 ? it.qty : computeOrderLots(c, equity, entryPx, sl, opts.contractSize || 1);
                    openPos.push({ chainId: it.chainId, side: it.action, entryPrice: entryPx, entryTime: bar.time, lots, sl, tp, tag: it.tag });
                    syncOpenState();
                }
            }
            prevPlots = plots;
        }
        if (openPos.length && list.length) {
            closeAllOpen(num(list[list.length - 1].close, 0), list[list.length - 1].time, 'end_of_bars');
        }
        const wins = closedTrades.filter((t) => t.pnl > 0);
        const losses = closedTrades.filter((t) => t.pnl < 0);
        const grossWin = wins.reduce((s, t) => s + t.pnl, 0);
        const grossLoss = Math.abs(losses.reduce((s, t) => s + t.pnl, 0));
        const netPnL = Number((equity - initBal).toFixed(2));
        return {
            ruleHash: computeRuleHash(c),
            trades: closedTrades,
            totalTrades: closedTrades.length,
            winCount: wins.length,
            lossCount: losses.length,
            winRatePct: closedTrades.length ? Number(((wins.length / closedTrades.length) * 100).toFixed(1)) : 0,
            netPnL,
            finalEquity: equity,
            maxDrawdownPct: Number(maxDd.toFixed(2)),
            profitFactor: grossLoss > 0 ? Number((grossWin / grossLoss).toFixed(2)) : (grossWin > 0 ? 99 : 0),
        };
    }

    const api = {
        DEFAULT_RULE_CONFIG,
        normalizeConfig,
        computeRuleHash,
        evaluateRuleCondition,
        evaluateBarRules,
        applyChainPolicy,
        computeSlTp,
        computeOrderLots,
        formatChainComment,
        parseChainComment,
        groupHistoryByChain,
        RepaintTracker,
        runBacktestOnBars,
    };

    if (root) root.TVIndicatorStrategyMath = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
