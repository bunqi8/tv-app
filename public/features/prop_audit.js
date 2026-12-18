/**
 * Trade Pairing Engine & Prop Firm Rule Auditor (The5ers / Five Percenters).
 * Lazy-loaded post-chart via window.TVLazyLoadFeature('features/prop_audit.js').
 */
(function (global) {
    'use strict';

    const RULES_STORAGE_KEY = 'tv_prop_rules_v1';
    const CATALOG_CACHE_KEY = 'tv_prop_catalog_cache_v1';
    const DAILY_REF_STORAGE_KEY = 'tv_prop_daily_ref_v1';

    const THE5ERS_BASE_CATALOG = {
        firm: 'the5ers',
        firmName: 'The5ers',
        fetchedAt: null,
        liveVerified: false,
        programs: {
            high_stakes: {
                key: 'high_stakes',
                name: 'High Stakes (2-Step)',
                sizes: [2500, 5000, 10000, 20000, 50000, 100000],
                phases: [
                    { key: 'step1', label: 'Phase 1 (8%)', profitTargetPct: 8, dailyLossPct: 5, dailyLossMode: 'hard_breach', maxLossPct: 10, minProfitableDays: 3, profitableDayMinPct: 0.5 },
                    { key: 'step1_10', label: 'Phase 1 (10% Variant)', profitTargetPct: 10, dailyLossPct: 5, dailyLossMode: 'hard_breach', maxLossPct: 10, minProfitableDays: 3, profitableDayMinPct: 0.5 },
                    { key: 'step2', label: 'Phase 2 (5%)', profitTargetPct: 5, dailyLossPct: 5, dailyLossMode: 'hard_breach', maxLossPct: 10, minProfitableDays: 3, profitableDayMinPct: 0.5 },
                    { key: 'funded', label: 'Funded (Scaling 10%)', profitTargetPct: 10, dailyLossPct: 5, dailyLossMode: 'hard_breach', maxLossPct: 10, minProfitableDays: 0, profitableDayMinPct: 0.5 },
                ],
                dailyBaselineMode: 'max_bal_eq',
                dailyBaseType: 'day_ref',
                maxLossType: 'static_initial',
                inactivityDays: 30,
                newsWindowMins: 2,
                leverage: '1:100',
                serverUtcOffsetHours: 3,
                notes: 'Daily loss resets 00:00 MT5 server time using max(dayStartBalance, dayStartEquity). $50K/$100K classic tiers may use 4% daily / 8% max — editable below.',
            },
            bootcamp: {
                key: 'bootcamp',
                name: 'Bootcamp (3-Step)',
                sizes: [20000, 100000, 250000],
                phases: [
                    { key: 'step1', label: 'Step 1 (6%)', profitTargetPct: 6, dailyLossPct: 0, dailyLossMode: 'none', maxLossPct: 5, minProfitableDays: 0, profitableDayMinPct: 0.5 },
                    { key: 'step2', label: 'Step 2 (6%)', profitTargetPct: 6, dailyLossPct: 0, dailyLossMode: 'none', maxLossPct: 5, minProfitableDays: 0, profitableDayMinPct: 0.5 },
                    { key: 'step3', label: 'Step 3 (6%)', profitTargetPct: 6, dailyLossPct: 0, dailyLossMode: 'none', maxLossPct: 5, minProfitableDays: 0, profitableDayMinPct: 0.5 },
                    { key: 'funded', label: 'Funded Pro (5% Scaling)', profitTargetPct: 5, dailyLossPct: 3, dailyLossMode: 'daily_pause', maxLossPct: 4, minProfitableDays: 0, profitableDayMinPct: 0.5 },
                ],
                dailyBaselineMode: 'max_bal_eq',
                dailyBaseType: 'day_ref',
                maxLossType: 'static_initial',
                inactivityDays: 30,
                newsWindowMins: 2,
                leverage: '1:100',
                serverUtcOffsetHours: 3,
                notes: 'No daily loss limit during 3-step evaluation; 3% Daily Pause applies once funded (4% static max loss).',
            },
            hyper_growth: {
                key: 'hyper_growth',
                name: 'Hyper Growth (1-Step)',
                sizes: [5000, 10000, 20000],
                phases: [
                    { key: 'step1', label: 'Evaluation (10%)', profitTargetPct: 10, dailyLossPct: 3, dailyLossMode: 'daily_pause', maxLossPct: 6, minProfitableDays: 0, profitableDayMinPct: 0.5 },
                    { key: 'funded', label: 'Funded (Scaling 10%)', profitTargetPct: 10, dailyLossPct: 3, dailyLossMode: 'daily_pause', maxLossPct: 6, minProfitableDays: 0, profitableDayMinPct: 0.5 },
                ],
                dailyBaselineMode: 'max_bal_eq',
                dailyBaseType: 'day_ref',
                maxLossType: 'static_initial',
                inactivityDays: 30,
                newsWindowMins: 2,
                leverage: '1:30',
                serverUtcOffsetHours: 3,
                notes: '3% Daily Pause stops trading until next server day (not an instant hard termination); 6% static max drawdown terminates.',
            },
        },
    };

    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, (ch) => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        }[ch]));
    }

    function fmtNum(v, dec = 2) {
        const n = Number(v);
        if (!Number.isFinite(n)) return '0.00';
        return n.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec });
    }

    function fmtSignedMoney(v, sym = '$') {
        const n = Number(v || 0);
        return `${n >= 0 ? '+' : '-'}${sym}${fmtNum(Math.abs(n), 2)}`;
    }

    function fmtDuration(ms) {
        const sec = Math.max(0, Math.round(Number(ms || 0) / 1000));
        if (!sec) return '';
        if (sec < 60) return `${sec}s`;
        const min = Math.floor(sec / 60);
        if (min < 60) return `${min}m`;
        const hr = Math.floor(min / 60);
        const remMin = min % 60;
        if (hr < 24) return remMin ? `${hr}h ${remMin}m` : `${hr}h`;
        const days = Math.floor(hr / 24);
        const remHr = hr % 24;
        return remHr ? `${days}d ${remHr}h` : `${days}d`;
    }

    function roundLots(v) {
        return Math.round(Number(v || 0) * 10000) / 10000;
    }

    function isBalanceOrLedgerDeal(d) {
        if (!d) return false;
        const tp = String(d.type || '').toUpperCase();
        const sym = String(d.symbol || '').toUpperCase().trim();
        if (tp === 'BALANCE' || tp === 'CREDIT' || tp === 'BONUS' || tp === 'CHARGE' || tp === 'CORRECTION') return true;
        if (sym === 'BALANCE' || sym === 'CREDIT') return true;
        return false;
    }

    function extractDealTpSl(d) {
        let tp = Number((d && d.tp) || 0);
        let sl = Number((d && d.sl) || 0);
        if (tp > 0 && sl > 0) return { tp, sl };
        const c = (d && typeof d.comment === 'string') ? d.comment : '';
        if (c && c.indexOf('[') !== -1) {
            if (!(tp > 0)) {
                const mTp = /\[tp\s+([0-9]+(?:\.[0-9]+)?)\]/i.exec(c);
                if (mTp) tp = parseFloat(mTp[1]) || 0;
            }
            if (!(sl > 0)) {
                const mSl = /\[sl\s+([0-9]+(?:\.[0-9]+)?)\]/i.exec(c);
                if (mSl) sl = parseFloat(mSl[1]) || 0;
            }
        }
        return { tp: tp > 0 ? tp : 0, sl: sl > 0 ? sl : 0 };
    }

    function extractDealHitTarget(d) {
        if (!d) return '';
        if (d.hitTarget) return String(d.hitTarget).toLowerCase();
        if (d.exit_reason) return String(d.exit_reason).toLowerCase();
        const r = Number(d.reason);
        if (r === 5) return 'tp';
        if (r === 4) return 'sl';
        if (r === 6) return 'so';
        const rawC = d.comment || d.reason;
        if (!rawC || typeof rawC !== 'string') return '';
        const c = rawC.toLowerCase();
        if (c.includes('dynamic sl') || c.includes('dyn sl')) return 'dyn_sl';
        if (c.includes('[tp') || c.includes('take profit') || c.includes('stealth tp') || c.includes('split tp')) return 'tp';
        if (c.includes('[sl') || c.includes('stop loss') || c.includes('stealth sl') || c.includes('split sl')) return 'sl';
        return '';
    }

    function computeAccountHistoryTotals(deals) {
        const list = Array.isArray(deals) ? deals : [];
        let deposit = 0;
        let grossProfit = 0;
        let netProfit = 0;
        let swap = 0;
        let commission = 0;
        let closedTrades = 0;
        for (const d of list) {
            if (!d) continue;
            const prof = Number(d.profit || 0);
            const swp = Number(d.swap || 0);
            const com = Number(d.commission || 0) + Number(d.fee || 0);
            if (isBalanceOrLedgerDeal(d)) {
                deposit += prof + swp + com;
            } else {
                const hasExplicitGross = d.gross_profit != null && Number.isFinite(Number(d.gross_profit));
                const gross = hasExplicitGross ? Number(d.gross_profit) : prof;
                const alreadyNet = hasExplicitGross && (com <= 0) && Math.abs(prof - (gross + swp + com)) < 0.02;
                grossProfit += gross;
                swap += swp;
                commission += com;
                netProfit += alreadyNet ? prof : (gross + swp + com);
                const en = String(d.entry || '').toUpperCase();
                if (en !== 'IN') closedTrades += 1;
            }
        }
        const round2 = (v) => Math.round(v * 100) / 100;
        return {
            hasHistory: list.length > 0,
            deposit: round2(deposit),
            grossProfit: round2(grossProfit),
            swap: round2(swap),
            commission: round2(commission),
            netProfit: round2(netProfit),
            closedTrades,
        };
    }

    function inferDealFillMetrics(d) {
        if (!d) return { qty: 0, price: 0, unitMult: 1, effVal: 0 };
        const q = Number(d.tradedQty ?? d.volume ?? d.lots ?? 0);
        const p = Number(d.price ?? d.tradePrice ?? d.close_price ?? 0);
        const tv = Number(d.tradeValue || 0);
        const unitMult = (q > 0 && p > 0 && tv > 0 && (tv / (q * p)) > 1.5 && Math.abs((tv / (q * p)) - Math.round(tv / (q * p))) < 0.05)
            ? Math.round(tv / (q * p))
            : 1;
        const effVal = tv > 0 ? tv : (q * p * unitMult);
        return { qty: q, price: p, unitMult, effVal };
    }

    /**
     * Collapse exchange-executed fills sharing the same OMS Order ID into Order Legs,
     * summing quantity/turnover, weighted-averaging price, and attributing per-order charges cleanly.
     */
    function aggregateOrderLegs(legs = [], perOrderFeeMap = null, meta = {}) {
        if (!Array.isArray(legs) || !legs.length) return [];
        const ordMap = new Map();
        const orderLegs = [];
        for (let li = 0; li < legs.length; li++) {
            const lg = legs[li];
            if (!lg) continue;
            const oid = String(lg.orderNumber || lg.order || lg.ticket || `fill_${li}`);
            let ol = ordMap.get(oid);
            const fm = inferDealFillMetrics(lg);
            const lTime = Number(lg.time || lg.updatedAtMs || 0);
            if (!ol) {
                ol = {
                    isOrderLeg: true,
                    orderNumber: oid,
                    ticket: String(lg.ticket || lg.tradeNumber || oid),
                    tradeNumber: String(lg.tradeNumber || lg.ticket || ''),
                    exchangeOrderNo: lg.exchangeOrderNo || lg.exchOrdId || '',
                    symbol: lg.symbol || meta.symbol || '',
                    productType: lg.productType || meta.productType || '',
                    exchange: lg.exchange || meta.exchange || 0,
                    segment: lg.segment || meta.segment || 0,
                    type: String(lg.type || (Number(lg.side) === 1 ? 'BUY' : 'SELL')).toUpperCase(),
                    side: Number(lg.side || (String(lg.type || '').toUpperCase() === 'SELL' ? -1 : 1)),
                    lots: 0,
                    tradedQty: 0,
                    tradeValue: 0,
                    _pxQtySum: 0,
                    _askPxQtySum: 0,
                    _askQtySum: 0,
                    tradePrice: 0,
                    askedPrice: Number(lg.askedPrice || lg.requestedPrice || lg.limitPrice || 0),
                    price: 0,
                    orderType: String(lg.orderType || ''),
                    reason: String(lg.reason || ''),
                    hitTarget: String(lg.hitTarget || ''),
                    time: lTime,
                    updatedAtMs: lTime,
                    orderDateTime: lg.orderDateTime || '',
                    broker_offset_sec: lg.broker_offset_sec,
                    time_server_ms: lg.time_server_ms,
                    _estCharge: 0,
                    _orderChargeBrk: (perOrderFeeMap && perOrderFeeMap.get(oid)) || lg._orderChargeBrk || lg.chargesBreakdown || null,
                    _splitReversal: Boolean(lg._splitReversal),
                    _origQty: lg._origQty != null ? Number(lg._origQty) : null,
                    fills: [],
                    fillCount: 0
                };
                ordMap.set(oid, ol);
                orderLegs.push(ol);
            }
            ol.lots += fm.qty;
            ol.tradedQty += fm.qty;
            ol.tradeValue += fm.effVal;
            ol._pxQtySum += fm.price * fm.qty;
            const lgAsk = Number(lg.askedPrice || lg.requestedPrice || lg.limitPrice || fm.price || 0);
            if (lgAsk > 0) {
                ol._askPxQtySum += lgAsk * fm.qty;
                ol._askQtySum += fm.qty;
            }
            if (!ol.orderType && lg.orderType) ol.orderType = String(lg.orderType);
            if (!ol.reason && lg.reason) ol.reason = String(lg.reason);
            if (!ol.hitTarget && lg.hitTarget) ol.hitTarget = String(lg.hitTarget);
            if (lTime > ol.time) {
                ol.time = lTime;
                ol.updatedAtMs = lTime;
                if (lg.orderDateTime) ol.orderDateTime = lg.orderDateTime;
            }
            if (lg.ticket || lg.tradeNumber) ol.ticket = String(lg.ticket || lg.tradeNumber);
            if (!ol._orderChargeBrk && (lg._orderChargeBrk || lg.chargesBreakdown)) {
                ol._orderChargeBrk = lg._orderChargeBrk || lg.chargesBreakdown;
            }
            if (lg._splitReversal) ol._splitReversal = true;
            if (lg._origQty != null && ol._origQty == null) ol._origQty = Number(lg._origQty);
            ol.fills.push(lg);
            ol.fillCount = ol.fills.length;
        }
        for (const ol of orderLegs) {
            ol.lots = roundLots(ol.lots);
            ol.tradedQty = roundLots(ol.tradedQty);
            ol.tradeValue = Math.round(ol.tradeValue * 100) / 100;
            const oAvg = ol.tradedQty > 1e-8 ? (ol._pxQtySum / ol.tradedQty) : Number(ol.fills[0]?.tradePrice || ol.fills[0]?.price || 0);
            ol.tradePrice = Math.round(oAvg * 10000) / 10000;
            ol.price = ol.tradePrice;
            if (ol._askQtySum > 1e-8) ol.askedPrice = Math.round((ol._askPxQtySum / ol._askQtySum) * 10000) / 10000;
            delete ol._pxQtySum;
            delete ol._askPxQtySum;
            delete ol._askQtySum;
            if (ol._orderChargeBrk && Number.isFinite(Number(ol._orderChargeBrk.total))) {
                ol._estCharge = Math.round(Number(ol._orderChargeBrk.total) * 100) / 100;
            } else {
                ol._estCharge = Math.round(ol.fills.reduce((s, fl) => s + Number(fl._estCharge ?? fl.charges ?? 0), 0) * 100) / 100;
            }
        }
        return orderLegs;
    }

    function buildZeroToZeroCampaigns(deals, opts = {}) {
        if (!Array.isArray(deals) || !deals.length) return [];
        const reversalMode = (opts && opts.reversalMode === 'split_at_zero') ? 'split_at_zero' : 'keep_flip';

        const normProdBucket = (rawProd, symbol) => {
            const p = String(rawProd || '').toUpperCase().trim();
            if (p === 'INTRADAY' || p === 'CO' || p === 'BO') return 'INTRADAY';
            if (p === 'CNC' || p === 'DELIVERY') return 'CNC';
            if (p === 'MARGIN' || p === 'OVERNIGHT' || p === 'NRML') return 'OVERNIGHT';
            if (p) return p;
            return String(symbol || '').includes(':') ? 'DEFAULT' : 'ALL';
        };

        const inferFillMetrics = inferDealFillMetrics;

        const cleanDeals = [];
        for (const d of deals) {
            if (!d || isBalanceOrLedgerDeal(d)) continue;
            cleanDeals.push(d);
        }
        // Strict chronological order (oldest -> newest) so 0->non-zero->0 transitions track accurately
        cleanDeals.sort((a, b) => {
            const dt = Number(a.time || a.closeTime || a.updatedAtMs || 0) - Number(b.time || b.closeTime || b.updatedAtMs || 0);
            if (dt !== 0) return dt;
            const ao = String(a.order || a.orderNumber || '');
            const bo = String(b.order || b.orderNumber || '');
            if (ao !== bo) return ao.localeCompare(bo);
            return String(a.ticket || a.tradeNumber || '').localeCompare(String(b.ticket || b.tradeNumber || ''));
        });

        const bySym = new Map();
        for (const d of cleanDeals) {
            const symU = String(d.symbol || 'UNKNOWN').toUpperCase().trim();
            if (!bySym.has(symU)) bySym.set(symU, []);
            bySym.get(symU).push(d);
        }

        const runStreamCampaigns = (fills, isCrossProductMerged = false) => {
            const campaigns = [];
            let cur = null;

            const finalizeCampaign = (c, statusKind) => {
                const legs = c.legs;
                const firstLeg = legs[0] || {};
                const lastLeg = legs[legs.length - 1] || firstLeg;
                const isInitialBuy = c.initialSide === 'BUY';
                const entryQty = isInitialBuy ? c.buyQty : c.sellQty;
                const exitQty = isInitialBuy ? c.sellQty : c.buyQty;
                const avgOpen = entryQty > 1e-8 ? ((isInitialBuy ? c.buyPriceQtySum : c.sellPriceQtySum) / entryQty) : 0;
                const avgClose = exitQty > 1e-8 ? ((isInitialBuy ? c.sellPriceQtySum : c.buyPriceQtySum) / exitQty) : 0;

                const bareSym = String(c.symbol || '').split(':').pop().toUpperCase();
                const isOption = /(CE|PE)$/.test(bareSym);
                const isDerivative = isOption || /FUT$/.test(bareSym) || Number(lastLeg.segment || 0) === 11 || Number(lastLeg.segment || 0) === 20;
                const isPriorWindowExit = statusKind === 'open' && c.netQty < -1e-8 && !isDerivative;
                const anyInactive = legs.some((lg) => lg.is_symbol_active === false) || Boolean(c.hasExpirySettlement);
                const isExpiredContract = (statusKind === 'open' && !isPriorWindowExit && anyInactive && isDerivative) || Boolean(c.hasExpirySettlement);

                let gross = 0;
                if (statusKind === 'closed') {
                    gross = c.sellVal - c.buyVal;
                } else if (isExpiredContract && isOption && Math.abs(c.netQty) > 1e-8) {
                    // Expired option (0 settlement): long loses net buyVal, short keeps net sellVal
                    gross = c.sellVal - c.buyVal;
                }

                const estCharges = (opts && typeof opts.estimateCampaignCharges === 'function')
                    ? opts.estimateCampaignCharges({
                        symbol: c.symbol,
                        productType: isCrossProductMerged ? (lastLeg.productType || c.productType) : c.productType,
                        exchange: lastLeg.exchange || firstLeg.exchange || 0,
                        segment: lastLeg.segment || firstLeg.segment || 0,
                        legs
                    })
                    : null;

                const totalFee = estCharges && Number(estCharges.total) > 0 ? Number(estCharges.total) : 0;
                const perOrderFeeMap = (estCharges && estCharges.perOrderMap) || null;
                if (perOrderFeeMap) {
                    const orderTurnTotals = new Map();
                    for (const lg of legs) {
                        const oid = String(lg.orderNumber || lg.order || lg.ticket || '');
                        const fm = inferFillMetrics(lg);
                        orderTurnTotals.set(oid, (orderTurnTotals.get(oid) || 0) + fm.effVal);
                    }
                    for (const lg of legs) {
                        const oid = String(lg.orderNumber || lg.order || lg.ticket || '');
                        const oBrk = perOrderFeeMap.get(oid);
                        const totO = orderTurnTotals.get(oid) || 0;
                        const fm = inferFillMetrics(lg);
                        if (oBrk) {
                            const share = totO > 0 ? (fm.effVal / totO) : 1;
                            lg._estCharge = Math.round(oBrk.total * share * 100) / 100;
                            lg._orderChargeBrk = oBrk;
                        }
                    }
                }

                // Aggregate exchange-traded fills by Order ID so chart, replay, and UI leg rows work at the exact Order Leg level
                const orderLegs = aggregateOrderLegs(legs, perOrderFeeMap, {
                    symbol: c.symbol,
                    productType: c.productType,
                    exchange: c.exchange,
                    segment: c.segment
                });

                const hasProfit = statusKind === 'closed' || (isExpiredContract && isOption && Math.abs(c.netQty) > 1e-8);
                const netProfit = hasProfit ? Math.round((gross - totalFee) * 100) / 100 : 0;
                const openT = Number(firstLeg.time || firstLeg.updatedAtMs || 0);
                const lastT = Number(lastLeg.time || lastLeg.updatedAtMs || 0);
                const prodLabel = isCrossProductMerged
                    ? Array.from(new Set(legs.map((l) => String(l.productType || '').trim()).filter(Boolean))).join('→') || c.productType
                    : c.productType;

                campaigns.push({
                    kind: 'trade',
                    isCampaign: true,
                    campaignId: `${c.symbol}_${openT}_${firstLeg.ticket || firstLeg.tradeNumber || campaigns.length}`,
                    ticket: String(lastLeg.ticket || lastLeg.tradeNumber || firstLeg.ticket || ''),
                    order: String(lastLeg.orderNumber || lastLeg.order || ''),
                    positionId: `${c.symbol}_${openT}`,
                    symbol: String(c.symbol || '—'),
                    productType: prodLabel,
                    type: c.initialSide,
                    lots: statusKind === 'closed' ? Math.max(entryQty, c.peakQty) : Math.abs(c.netQty),
                    totalEntryQty: roundLots(entryQty),
                    totalExitQty: roundLots(exitQty),
                    peakQty: roundLots(c.peakQty),
                    remainingQty: roundLots(c.netQty),
                    buyQty: roundLots(c.buyQty),
                    sellQty: roundLots(c.sellQty),
                    fillCount: legs.length,
                    orderCount: c.orderIds.size,
                    isPartialExit: exitQty > 1e-8 && statusKind === 'open',
                    isScaledIn: c.entryFillCount > 1,
                    inCount: c.entryFillCount,
                    isOpenInventory: statusKind === 'open' && !isExpiredContract && !isPriorWindowExit,
                    isExpiredContract,
                    isPriorWindowExit,
                    isCrossProductConverted: isCrossProductMerged,
                    hasReversalFlip: c.hasFlippedSide,
                    hasSplitReversal: Boolean(c.hasSplitReversal),
                    open_price: avgOpen,
                    close_price: statusKind === 'closed' ? avgClose : (isExpiredContract && isOption && Math.abs(c.netQty) > 1e-8 ? 0 : (exitQty > 1e-8 ? avgClose : 0)),
                    tp: 0,
                    sl: 0,
                    hitTarget: '',
                    gross_profit: Math.round(gross * 100) / 100,
                    swap: 0,
                    commission: totalFee > 0 ? -Math.round(totalFee * 100) / 100 : 0,
                    chargesBreakdown: estCharges ? estCharges.totalBreakdown : null,
                    profit: netProfit,
                    openTime: openT,
                    closeTime: statusKind === 'closed' ? lastT : 0,
                    lastFillTime: lastT,
                    time: statusKind === 'closed' ? lastT : openT,
                    durationMs: (statusKind === 'closed' && lastT >= openT) ? (lastT - openT) : 0,
                    orderLegs,
                    fills: legs,
                    legs,
                });
            };

            const openFreshCampaign = (d, hasSplitFlag = false) => ({
                symbol: String(d.symbol || '—'),
                productType: String(d.productType || d.product_type || ''),
                initialSide: String(d.type || (Number(d.side) === 1 ? 'BUY' : 'SELL')).toUpperCase() === 'SELL' ? 'SELL' : 'BUY',
                netQty: 0,
                buyQty: 0,
                sellQty: 0,
                buyVal: 0,
                sellVal: 0,
                buyPriceQtySum: 0,
                sellPriceQtySum: 0,
                peakQty: 0,
                entryFillCount: 0,
                hasFlippedSide: false,
                hasSplitReversal: hasSplitFlag,
                hasExpirySettlement: false,
                orderIds: new Set(),
                legs: []
            });

            const pushFillToCur = (d, fm, side) => {
                const signedDelta = side === 'SELL' ? -fm.qty : fm.qty;
                const prevNet = cur.netQty;
                cur.netQty = roundLots(cur.netQty + signedDelta);
                if ((prevNet > 1e-8 && cur.netQty < -1e-8) || (prevNet < -1e-8 && cur.netQty > 1e-8)) {
                    cur.hasFlippedSide = true;
                }
                if (side === 'SELL') {
                    cur.sellQty = roundLots(cur.sellQty + fm.qty);
                    cur.sellVal += fm.effVal;
                    cur.sellPriceQtySum += (fm.price * fm.qty);
                } else {
                    cur.buyQty = roundLots(cur.buyQty + fm.qty);
                    cur.buyVal += fm.effVal;
                    cur.buyPriceQtySum += (fm.price * fm.qty);
                }
                if (side === cur.initialSide) cur.entryFillCount += 1;
                cur.peakQty = Math.max(cur.peakQty, Math.abs(cur.netQty));
                const oId = String(d.orderNumber || d.order || d.ticket || '');
                const fillTicket = String(d.ticket || d.tradeNumber || oId || '');
                const isExpiryAuto = fm.price === 0 && (/^YA\d+/i.test(oId) || /^YA\d+/i.test(fillTicket));
                if (isExpiryAuto) {
                    cur.hasExpirySettlement = true;
                } else if (oId) {
                    cur.orderIds.add(oId);
                }
                cur.legs.push(d);
                if (Math.abs(cur.netQty) <= 1e-8) {
                    finalizeCampaign(cur, 'closed');
                    cur = null;
                }
            };

            for (const d of fills) {
                const side = String(d.type || (Number(d.side) === 1 ? 'BUY' : 'SELL')).toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
                const fm = inferFillMetrics(d);
                if (!(fm.qty > 0)) continue;

                const signedDelta = side === 'SELL' ? -fm.qty : fm.qty;
                const crossesZero = cur && ((cur.netQty > 1e-8 && (cur.netQty + signedDelta) < -1e-8) || (cur.netQty < -1e-8 && (cur.netQty + signedDelta) > 1e-8));

                if (crossesZero && reversalMode === 'split_at_zero') {
                    const closeQty = roundLots(Math.abs(cur.netQty));
                    const openQty = roundLots(fm.qty - closeQty);
                    const closeRatio = fm.qty > 0 ? (closeQty / fm.qty) : 0;
                    const openRatio = Math.max(0, 1 - closeRatio);

                    const closeLeg = {
                        ...d,
                        tradedQty: closeQty,
                        lots: closeQty,
                        volume: closeQty,
                        tradeValue: Math.round(fm.effVal * closeRatio * 100) / 100,
                        _chargeWeight: closeRatio,
                        _splitReversal: true,
                        _splitRole: 'close',
                        _origQty: fm.qty
                    };
                    const openLeg = {
                        ...d,
                        tradedQty: openQty,
                        lots: openQty,
                        volume: openQty,
                        tradeValue: Math.round(fm.effVal * openRatio * 100) / 100,
                        _chargeWeight: openRatio,
                        _splitReversal: true,
                        _splitRole: 'open',
                        _origQty: fm.qty
                    };
                    cur.hasSplitReversal = true;
                    pushFillToCur(closeLeg, { qty: closeQty, price: fm.price, unitMult: fm.unitMult, effVal: fm.effVal * closeRatio }, side);
                    cur = openFreshCampaign(openLeg, true);
                    pushFillToCur(openLeg, { qty: openQty, price: fm.price, unitMult: fm.unitMult, effVal: fm.effVal * openRatio }, side);
                    continue;
                }

                if (!cur) {
                    cur = openFreshCampaign(d, false);
                }
                pushFillToCur(d, fm, side);
            }

            if (cur) {
                finalizeCampaign(cur, 'open');
            }
            return campaigns;
        };

        const allCampaigns = [];
        for (const [symU, symDeals] of bySym.entries()) {
            const byProd = new Map();
            for (const d of symDeals) {
                const pb = normProdBucket(d.productType || d.product_type, symU);
                if (!byProd.has(pb)) byProd.set(pb, []);
                byProd.get(pb).push(d);
            }
            if (byProd.size === 1) {
                const onlyList = byProd.values().next().value;
                allCampaigns.push(...runStreamCampaigns(onlyList, false));
                continue;
            }
            // Run isolated per productType first; if >=2 buckets leave opposite-sign remainders (convertPosition), unify by symbol
            const prodResults = [];
            let posBucketRem = 0;
            let negBucketRem = 0;
            for (const [, pDeals] of byProd.entries()) {
                const camps = runStreamCampaigns(pDeals, false);
                prodResults.push(camps);
                const lastC = camps[camps.length - 1];
                if (lastC && lastC.closeTime === 0) {
                    if (lastC.remainingQty > 1e-8) posBucketRem++;
                    else if (lastC.remainingQty < -1e-8) negBucketRem++;
                }
            }
            if (posBucketRem > 0 && negBucketRem > 0) {
                allCampaigns.push(...runStreamCampaigns(symDeals, true));
            } else {
                for (const camps of prodResults) allCampaigns.push(...camps);
            }
        }

        allCampaigns.sort((a, b) => Number(b.closeTime || b.lastFillTime || b.time || 0) - Number(a.closeTime || a.lastFillTime || a.time || 0));
        return allCampaigns;
    }

    /**
     * Pairs MT5 raw IN/OUT/INOUT deals (including partial entries & partial exits) by position_id,
     * with FIFO symbol fallback for legacy cached deals lacking position_id.
     */
    function buildPairedTradeHistory(deals, openPositions = [], opts = {}) {
        if (!Array.isArray(deals) || !deals.length) return [];
        if (opts && opts.mode === 'zero_to_zero') {
            return buildZeroToZeroCampaigns(deals, opts);
        }

        const ledgerRows = [];
        const prePairedRows = [];
        const rawTradeDeals = [];
        const includeOpenLots = Boolean(opts && opts.includeOpenLots);

        for (const d of deals) {
            if (!d) continue;
            if (isBalanceOrLedgerDeal(d)) {
                const net = Number(d.profit || 0) + Number(d.swap || 0) + Number(d.commission || 0) + Number(d.fee || 0);
                ledgerRows.push({
                    kind: 'balance',
                    ticket: d.ticket || d.deal || '',
                    positionId: Number(d.position_id || 0),
                    symbol: String(d.symbol || 'BALANCE'),
                    type: String(d.type || 'BALANCE').toUpperCase(),
                    lots: 0,
                    open_price: 0,
                    close_price: 0,
                    gross_profit: Number(d.profit || 0),
                    swap: Number(d.swap || 0),
                    commission: Number(d.commission || 0) + Number(d.fee || 0),
                    profit: Math.round(net * 100) / 100,
                    openTime: Number(d.time || 0),
                    closeTime: Number(d.time || 0),
                    time: Number(d.time || 0),
                    durationMs: 0,
                    comment: d.comment || '',
                    legs: [d],
                });
                continue;
            }
            // Already paired (e.g. PaperTrading records) — never match single-price execution fills
            const toMsLocal = (v) => {
                if (v == null || v === '') return 0;
                const n = Number(v);
                if (Number.isFinite(n)) return n > 0 && n < 1e11 ? n * 1000 : n;
                const p = Date.parse(String(v));
                return Number.isFinite(p) ? p : 0;
            };
            const openCand = toMsLocal(d.openTime || d.open_ts || d.open_time || d.time || 0);
            const closeCand = toMsLocal(d.closeTime || d.close_ts || d.close_time || d.time || 0);
            const hasDistinctPairedPrices = Number(d.open_price) > 0 && Number(d.close_price || d.price) > 0 && Number(d.open_price) !== Number(d.close_price || d.price);
            const hasDistinctPairedTimes = openCand > 0 && closeCand > 0 && openCand !== closeCand;
            const isPaperPrePaired = Boolean(d.executionMode || d.isCampaign || d.close_time || d.close_ts);
            if (!d.entry && !d.isExecutionFill && (d.isPrePaired || isPaperPrePaired || hasDistinctPairedPrices || hasDistinctPairedTimes)) {
                const openT = openCand || closeCand;
                const closeT = closeCand || openCand;
                const commVal = Number(d.commission || 0);
                const netVal = Number(d.profit || 0);
                const grossVal = d.gross_profit != null ? Number(d.gross_profit) : netVal;
                const legsArr = Array.isArray(d.legs) && d.legs.length ? d.legs : [d];
                const tg = extractDealTpSl(d);
                const rLower = String(d.reason || '').toLowerCase();
                const hitTarget = d.hitTarget || extractDealHitTarget(d) || (rLower.includes('take profit') || rLower.includes('stealth tp') ? 'tp' : (rLower.includes('stop loss') || rLower.includes('stealth sl') ? 'sl' : ''));
                prePairedRows.push({
                    kind: 'trade',
                    ticket: d.ticket || d.deal || '',
                    positionId: Number(d.position_id || d.ticket || 0),
                    campaignId: d.campaignId || '',
                    isCampaign: Boolean(d.isCampaign || legsArr.length > 1),
                    fillCount: Number(d.fillCount || legsArr.length || 1),
                    productType: d.productType || '',
                    executionMode: d.executionMode || '',
                    feeMode: d.feeMode || '',
                    symbol: String(d.symbol || '—'),
                    rawSymbol: String(d.rawSymbol || d.symbol || ''),
                    type: String(d.type || 'TRADE').toUpperCase(),
                    lots: Number(d.lots || d.volume || 0),
                    totalPosLots: Number(d.lots || d.volume || 0),
                    isPartialExit: false,
                    isScaledIn: false,
                    open_price: Number(d.open_price || 0),
                    close_price: Number(d.close_price || d.price || 0),
                    entryOrderType: d.entryOrderType || '',
                    entryAskedPrice: Number(d.entryAskedPrice || 0),
                    entryExecPrice: Number(d.entryExecPrice || d.open_price || 0),
                    exitOrderType: d.exitOrderType || '',
                    exitAskedPrice: Number(d.exitAskedPrice || 0),
                    exitExecPrice: Number(d.exitExecPrice || d.close_price || d.price || 0),
                    sl: tg.sl,
                    tp: tg.tp,
                    stealth_sl: Boolean(d.stealth_sl),
                    stealth_tp: Boolean(d.stealth_tp),
                    dyn_sl: Number(d.dyn_sl || 0),
                    hitTarget,
                    reason: d.reason || '',
                    gross_profit: grossVal,
                    swap: Number(d.swap || 0),
                    commission: commVal,
                    profit: netVal,
                    chargesBreakdown: d.chargesBreakdown || null,
                    entryCharges: d.entryCharges || null,
                    exitCharges: d.exitCharges || null,
                    orderLegs: Array.isArray(d.orderLegs) ? d.orderLegs : null,
                    hasReversalFlip: Boolean(d.hasReversalFlip),
                    openTime: openT,
                    closeTime: closeT,
                    time: closeT,
                    durationMs: Number(d.durationMs || (closeT > openT ? (closeT - openT) : 0)),
                    comment: d.comment || d.reason || '',
                    legs: legsArr
                });
                continue;
            }
            rawTradeDeals.push(d);
        }

        // Chronological order (oldest -> newest) for accurate inventory pairing
        rawTradeDeals.sort((a, b) => {
            const dt = Number(a.time || 0) - Number(b.time || 0);
            if (dt !== 0) return dt;
            return Number(a.ticket || 0) - Number(b.ticket || 0);
        });

        const openPosSet = new Set(
            (openPositions || []).map((p) => Number(p.identifier || p.position_id || p.ticket || 0)).filter((n) => n > 0)
        );

        const posGroups = new Map();
        const legacyBySymbol = new Map();

        for (const d of rawTradeDeals) {
            const pid = Number(d.position_id || 0);
            if (pid > 0) {
                const k = `pos:${pid}`;
                if (!posGroups.has(k)) posGroups.set(k, []);
                posGroups.get(k).push(d);
            } else {
                const sym = String(d.symbol || 'UNKNOWN').toUpperCase();
                const prod = String(d.productType || d.product_type || '').trim().toUpperCase();
                const gKey = prod ? `${sym}::${prod}` : sym;
                if (!legacyBySymbol.has(gKey)) legacyBySymbol.set(gKey, []);
                legacyBySymbol.get(gKey).push(d);
            }
        }

        const pairedTrades = [];

        const processGroupDeals = (groupDeals, positionId) => {
            let invLots = 0;
            let invCostSum = 0;
            let invCommFee = 0;
            let invSwap = 0;
            let invInCount = 0;
            let invOrigTotal = 0;
            let invSide = '';
            let invFirstTime = 0;
            let invTp = 0;
            let invSl = 0;
            const contributingIns = [];

            const totalOutCount = groupDeals.filter((x) => {
                const en = String(x.entry || '').toUpperCase();
                return en === 'OUT' || en === 'OUT_BY' || en === 'INOUT';
            }).length;

            for (const d of groupDeals) {
                const en = String(d.entry || '').toUpperCase();
                const vol = Number(d.volume || d.lots || 0);
                const px = Number(d.price || 0);
                const prof = Number(d.profit || 0);
                const swp = Number(d.swap || 0);
                const comFee = Number(d.commission || 0) + Number(d.fee || 0);
                const tMs = Number(d.time || 0);
                const side = String(d.type || 'TRADE').toUpperCase();
                const legTargets = extractDealTpSl(d);
                if (legTargets.tp > 0) invTp = legTargets.tp;
                if (legTargets.sl > 0) invSl = legTargets.sl;

                if (en === 'IN') {
                    if (invLots <= 1e-8) {
                        invSide = side;
                        invFirstTime = tMs;
                    }
                    invLots = roundLots(invLots + vol);
                    invCostSum += vol * px;
                    invCommFee += comFee;
                    invSwap += swp;
                    invInCount += 1;
                    invOrigTotal = roundLots(invOrigTotal + vol);
                    contributingIns.push(d);
                    continue;
                }

                if (en === 'INOUT') {
                    const closeVol = invLots > 1e-8 ? Math.min(vol, invLots) : 0;
                    if (closeVol > 1e-8) {
                        const avgOpen = invCostSum / invLots;
                        const ratio = closeVol / invLots;
                        const allocCf = invCommFee * ratio;
                        const allocSwp = invSwap * ratio;
                        const net = prof + swp + comFee + allocCf + allocSwp;
                        pairedTrades.push({
                            kind: 'trade',
                            ticket: d.ticket,
                            order: d.order,
                            positionId: positionId || Number(d.position_id || 0),
                            symbol: String(d.symbol || '—'),
                            type: invSide || (side === 'BUY' ? 'SELL' : 'BUY'),
                            lots: closeVol,
                            totalPosLots: invOrigTotal || closeVol,
                            isPartialExit: totalOutCount > 1 || roundLots(vol - closeVol) > 1e-6,
                            isScaledIn: invInCount > 1,
                            exitIndex: pairedTrades.length + 1,
                            totalExits: totalOutCount,
                            open_price: avgOpen,
                            close_price: px,
                            tp: invTp || 0,
                            sl: invSl || 0,
                            hitTarget: extractDealHitTarget(d),
                            reason: Number(d.reason || 0),
                            gross_profit: Math.round(prof * 100) / 100,
                            swap: Math.round((swp + allocSwp) * 100) / 100,
                            commission: Math.round((comFee + allocCf) * 100) / 100,
                            profit: Math.round(net * 100) / 100,
                            openTime: invFirstTime || tMs,
                            closeTime: tMs,
                            time: tMs,
                            durationMs: invFirstTime && tMs >= invFirstTime ? (tMs - invFirstTime) : 0,
                            comment: d.comment || '',
                            legs: [...contributingIns, d],
                        });
                    }
                    const remOpen = roundLots(vol - closeVol);
                    invLots = remOpen;
                    invCostSum = remOpen * px;
                    invCommFee = 0;
                    invSwap = 0;
                    invInCount = remOpen > 1e-8 ? 1 : 0;
                    invOrigTotal = remOpen;
                    invSide = side;
                    invFirstTime = tMs;
                    invTp = legTargets.tp;
                    invSl = legTargets.sl;
                    contributingIns.length = 0;
                    if (remOpen > 1e-8) contributingIns.push(d);
                    continue;
                }

                // OUT or OUT_BY (or fallback exit)
                if (invLots > 1e-8) {
                    const matchedVol = Math.min(vol, invLots);
                    const avgOpen = invCostSum / invLots;
                    const ratio = matchedVol / invLots;
                    const allocCf = invCommFee * ratio;
                    const allocSwp = invSwap * ratio;
                    const net = prof + swp + comFee + allocCf + allocSwp;

                    invLots = roundLots(invLots - matchedVol);
                    invCostSum = invLots > 1e-8 ? Math.max(0, invCostSum - avgOpen * matchedVol) : 0;
                    invCommFee -= allocCf;
                    invSwap -= allocSwp;

                    const stillOpen = invLots > 1e-6 || (positionId > 0 && openPosSet.has(positionId));
                    const isPartial = totalOutCount > 1 || stillOpen || matchedVol < (invOrigTotal - 1e-6);

                    pairedTrades.push({
                        kind: 'trade',
                        ticket: d.ticket,
                        order: d.order,
                        positionId: positionId || Number(d.position_id || 0),
                        symbol: String(d.symbol || '—'),
                        type: invSide || (side === 'BUY' ? 'SELL' : 'BUY'),
                        lots: matchedVol > 0 ? matchedVol : vol,
                        totalPosLots: invOrigTotal || vol,
                        isPartialExit: isPartial,
                        stillPartiallyOpen: stillOpen,
                        isScaledIn: invInCount > 1,
                        inCount: invInCount,
                        totalExits: totalOutCount,
                        open_price: avgOpen,
                        close_price: px,
                        tp: invTp || 0,
                        sl: invSl || 0,
                        hitTarget: extractDealHitTarget(d),
                        reason: Number(d.reason || 0),
                        gross_profit: Math.round(prof * 100) / 100,
                        swap: Math.round((swp + allocSwp) * 100) / 100,
                        commission: Math.round((comFee + allocCf) * 100) / 100,
                        profit: Math.round(net * 100) / 100,
                        openTime: invFirstTime || tMs,
                        closeTime: tMs,
                        time: tMs,
                        durationMs: invFirstTime && tMs >= invFirstTime ? (tMs - invFirstTime) : 0,
                        comment: d.comment || '',
                        legs: [...contributingIns, d],
                    });
                } else {
                    // Orphan OUT whose IN occurred before the fetched history window
                    const net = prof + swp + comFee;
                    pairedTrades.push({
                        kind: 'trade',
                        ticket: d.ticket,
                        order: d.order,
                        positionId: positionId || Number(d.position_id || 0),
                        symbol: String(d.symbol || '—'),
                        type: side === 'BUY' ? 'SELL' : 'BUY',
                        lots: vol,
                        totalPosLots: vol,
                        isPartialExit: false,
                        isScaledIn: false,
                        orphanOut: true,
                        open_price: 0,
                        close_price: px,
                        tp: legTargets.tp || 0,
                        sl: legTargets.sl || 0,
                        hitTarget: extractDealHitTarget(d),
                        reason: Number(d.reason || 0),
                        gross_profit: Math.round(prof * 100) / 100,
                        swap: Math.round(swp * 100) / 100,
                        commission: Math.round(comFee * 100) / 100,
                        profit: Math.round(net * 100) / 100,
                        openTime: 0,
                        closeTime: tMs,
                        time: tMs,
                        durationMs: 0,
                        comment: d.comment || '',
                        legs: [d],
                    });
                }
            }
        };

        for (const [k, grpDeals] of posGroups.entries()) {
            const pid = Number(k.slice(4));
            processGroupDeals(grpDeals, pid);
        }

        // Legacy FIFO fallback when deals lack position_id (supports MT5 legacy deals & exchange fills like FYERS)
        for (const [, symDeals] of legacyBySymbol.entries()) {
            const openBuyLots = [];
            const openSellLots = [];
            for (const d of symDeals) {
                const en = String(d.entry || '').toUpperCase();
                const side = String(d.type || 'BUY').toUpperCase();
                const vol = Number(d.volume ?? d.lots ?? d.tradedQty ?? 0);
                const px = Number(d.price ?? d.tradePrice ?? d.close_price ?? 0);
                const prof = Number(d.profit || 0);
                const swp = Number(d.swap || 0);
                const comFee = Number(d.commission || 0) + Number(d.fee || 0);
                const tMs = Number(d.time || d.closeTime || d.updatedAtMs || 0);
                const prodType = String(d.productType || d.product_type || '');

                if (en === 'IN') {
                    const q = side === 'BUY' ? openBuyLots : openSellLots;
                    q.push({ deal: d, side, rem: vol, origVol: vol, price: px, commLeft: comFee, swapLeft: swp, time: tMs, productType: prodType });
                    continue;
                }

                // Determine opposing FIFO queue if closing an existing position, OR opening new side when queue is empty
                const oppQueue = side === 'SELL' ? openBuyLots : (side === 'BUY' ? openSellLots : []);
                const hasExplicitExitTag = en === 'OUT' || en === 'OUT_BY' || en === 'INOUT';
                const hasExplicitPnl = Math.abs(prof) > 1e-6 || Math.abs(swp) > 1e-6;
                const shouldCloseOpposite = hasExplicitExitTag || hasExplicitPnl || (!en && oppQueue.length > 0);

                if (!shouldCloseOpposite) {
                    const q = side === 'SELL' ? openSellLots : openBuyLots;
                    q.push({ deal: d, side, rem: vol, origVol: vol, price: px, commLeft: comFee, swapLeft: swp, time: tMs, productType: prodType });
                    continue;
                }

                let remExit = vol;
                let weightedOpenSum = 0;
                let matchedTotal = 0;
                let allocCf = 0;
                let allocSwp = 0;
                let firstOpen = 0;
                let scaledCount = 0;
                let anyPartialEntry = false;
                const usedIns = [];
                const openedSide = side === 'SELL' ? 'BUY' : 'SELL';

                while (remExit > 1e-8 && oppQueue.length > 0) {
                    const head = oppQueue[0];
                    const take = Math.min(remExit, head.rem);
                    const headRatio = head.rem > 0 ? (take / head.rem) : 0;
                    weightedOpenSum += take * head.price;
                    matchedTotal += take;
                    allocCf += head.commLeft * headRatio;
                    allocSwp += head.swapLeft * headRatio;
                    if (!firstOpen) firstOpen = head.time;
                    scaledCount += 1;
                    usedIns.push(head.deal);
                    head.commLeft -= head.commLeft * headRatio;
                    head.swapLeft -= head.swapLeft * headRatio;
                    head.rem = roundLots(head.rem - take);
                    remExit = roundLots(remExit - take);
                    if (head.rem > 1e-6) anyPartialEntry = true;
                    if (head.rem <= 1e-8) oppQueue.shift();
                }

                if (matchedTotal > 1e-8 || hasExplicitExitTag || hasExplicitPnl) {
                    const closedLots = matchedTotal > 1e-8 ? matchedTotal : vol;
                    const avgOpen = matchedTotal > 1e-8 ? (weightedOpenSum / matchedTotal) : 0;
                    const legTv = Number(d.tradeValue || 0);
                    const unitMult = (vol > 0 && px > 0 && legTv > 0 && (legTv / (vol * px)) > 1.5 && Math.abs((legTv / (vol * px)) - Math.round(legTv / (vol * px))) < 0.05)
                        ? Math.round(legTv / (vol * px))
                        : 1;
                    const calcGross = (hasExplicitPnl || avgOpen <= 0 || px <= 0)
                        ? prof
                        : ((openedSide === 'BUY' ? (px - avgOpen) : (avgOpen - px)) * closedLots * unitMult);
                    let fTp = 0;
                    let fSl = 0;
                    for (const lg of [...usedIns, d]) {
                        const lt = extractDealTpSl(lg);
                        if (lt.tp > 0) fTp = lt.tp;
                        if (lt.sl > 0) fSl = lt.sl;
                    }
                    const rec = {
                        kind: 'trade',
                        ticket: d.ticket || d.tradeNumber || d.id || '',
                        order: d.order || d.orderNumber || '',
                        positionId: Number(d.position_id || d.order || d.ticket || 0) || String(d.ticket || d.tradeNumber || d.orderNumber || ''),
                        symbol: String(d.symbol || '—'),
                        productType: prodType,
                        type: openedSide,
                        lots: closedLots,
                        totalPosLots: usedIns.length === 1 ? Number(usedIns[0].volume ?? usedIns[0].lots ?? closedLots) : closedLots,
                        isPartialExit: anyPartialEntry || (usedIns.length === 1 && roundLots(closedLots) < roundLots(Number(usedIns[0].volume ?? usedIns[0].lots ?? closedLots) - 1e-6)),
                        isScaledIn: scaledCount > 1,
                        inCount: scaledCount,
                        orphanOut: matchedTotal <= 1e-8,
                        open_price: avgOpen,
                        close_price: px,
                        tp: fTp,
                        sl: fSl,
                        hitTarget: extractDealHitTarget(d),
                        reason: Number(d.reason || 0),
                        gross_profit: Math.round(calcGross * 100) / 100,
                        swap: Math.round((swp + allocSwp) * 100) / 100,
                        commission: Math.round((comFee + allocCf) * 100) / 100,
                        profit: 0,
                        openTime: firstOpen || 0,
                        closeTime: tMs,
                        time: tMs,
                        durationMs: firstOpen && tMs >= firstOpen ? (tMs - firstOpen) : 0,
                        comment: d.comment || '',
                        legs: [...usedIns, d],
                    };
                    let estTotalFee = 0;
                    if (opts && typeof opts.estimateCharges === 'function') {
                        const brk = opts.estimateCharges(rec);
                        if (brk && Number(brk.total) > 0) {
                            estTotalFee = Number(brk.total);
                            rec.chargesBreakdown = brk;
                            rec.commission = -Math.round(estTotalFee * 100) / 100;
                        }
                    }
                    rec.profit = Math.round((calcGross + swp + comFee + allocCf + allocSwp - estTotalFee) * 100) / 100;
                    pairedTrades.push(rec);
                }

                // If reversed / excess size remained (e.g. net short after flat long in FYERS), open remaining on opposite queue
                if (!en && remExit > 1e-8) {
                    const q = side === 'SELL' ? openSellLots : openBuyLots;
                    q.push({ deal: d, side, rem: remExit, origVol: remExit, price: px, commLeft: 0, swapLeft: 0, time: tMs, productType: prodType });
                }
            }

            if (includeOpenLots) {
                const pushLeftover = (queue) => {
                    for (const h of queue) {
                        if (!(h.rem > 1e-8)) continue;
                        const ld = h.deal || {};
                        const openRec = {
                            kind: 'trade',
                            isOpenInventory: true,
                            ticket: ld.ticket || ld.tradeNumber || ld.id || '',
                            order: ld.order || ld.orderNumber || '',
                            positionId: String(ld.ticket || ld.tradeNumber || ld.orderNumber || ''),
                            symbol: String(ld.symbol || '—'),
                            productType: h.productType || '',
                            type: h.side,
                            lots: h.rem,
                            totalPosLots: h.origVol,
                            isPartialExit: h.rem < h.origVol - 1e-6,
                            isScaledIn: false,
                            open_price: h.price,
                            close_price: 0,
                            tp: 0,
                            sl: 0,
                            hitTarget: '',
                            reason: 0,
                            gross_profit: 0,
                            swap: Math.round((h.swapLeft || 0) * 100) / 100,
                            commission: Math.round((h.commLeft || 0) * 100) / 100,
                            profit: 0,
                            openTime: h.time || 0,
                            closeTime: 0,
                            time: h.time || 0,
                            durationMs: 0,
                            comment: ld.comment || '',
                            legs: [ld],
                        };
                        if (opts && typeof opts.estimateCharges === 'function') {
                            const brk = opts.estimateCharges(openRec);
                            if (brk && Number(brk.total) > 0) {
                                openRec.chargesBreakdown = brk;
                                openRec.commission = -Math.round(Number(brk.total) * 100) / 100;
                            }
                        }
                        pairedTrades.push(openRec);
                    }
                };
                pushLeftover(openBuyLots);
                pushLeftover(openSellLots);
            }
        }

        const all = [...pairedTrades, ...prePairedRows, ...ledgerRows];
        all.sort((a, b) => Number(b.closeTime || b.time || 0) - Number(a.closeTime || a.time || 0));
        return all;
    }

    const THE5ERS_URLS = {
        high_stakes: 'https://the5ers.com/high-stakes/',
        bootcamp: 'https://the5ers.com/bootcamp/',
        hyper_growth: 'https://the5ers.com/hyper-growth/',
    };

    function htmlToNormalizedText(rawHtml) {
        if (!rawHtml) return '';
        return String(rawHtml)
            .replace(/<(script|style|noscript)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
            .replace(/<[^>]+>/g, ' ')
            .replace(/&nbsp;/gi, ' ')
            .replace(/&amp;/gi, '&')
            .replace(/&#39;|&apos;/gi, "'")
            .replace(/&quot;/gi, '"')
            .replace(/\s+/g, ' ')
            .trim();
    }

    function extractPctNear(text, patterns) {
        for (const pat of patterns) {
            const m = pat.exec(text);
            if (m) {
                for (let i = 1; i < m.length; i++) {
                    if (m[i] != null) {
                        const val = parseFloat(m[i]);
                        if (Number.isFinite(val) && val >= 0 && val <= 100) return val;
                    }
                }
            }
        }
        return null;
    }

    function extractIntNear(text, patterns) {
        for (const pat of patterns) {
            const m = pat.exec(text);
            if (m) {
                for (let i = 1; i < m.length; i++) {
                    if (m[i] != null) {
                        const val = parseInt(m[i], 10);
                        if (Number.isFinite(val)) return val;
                    }
                }
            }
        }
        return null;
    }

    function parseThe5ersProgramText(progKey, rawText) {
        const text = htmlToNormalizedText(rawText);
        const out = {};
        if (!text) return out;
        if (progKey === 'high_stakes') {
            const p1 = extractPctNear(text, [/(?:Step\s*1|Phase\s*1)[^.%]{0,40}?(\d+(?:\.\d+)?)\s*%/i, /(\d+(?:\.\d+)?)\s*%[^.]{0,30}?(?:Step\s*1|Phase\s*1)\s*(?:profit\s*)?target/i]);
            const p2 = extractPctNear(text, [/(?:Step\s*2|Phase\s*2)[^.%]{0,40}?(\d+(?:\.\d+)?)\s*%/i, /(\d+(?:\.\d+)?)\s*%[^.]{0,30}?(?:Step\s*2|Phase\s*2)\s*(?:profit\s*)?target/i]);
            const dl = extractPctNear(text, [/(?:Max(?:imum)?\s+)?Daily\s+(?:Loss|Drawdown)[^.%]{0,35}?(\d+(?:\.\d+)?)\s*%/i, /(\d+(?:\.\d+)?)\s*%\s*Daily\s+(?:Loss|Drawdown)/i]);
            const ml = extractPctNear(text, [/(?:Max(?:imum)?\s+(?:Overall\s+)?(?:Loss|Drawdown)|Stop[- ]?Out)[^.%]{0,35}?(\d+(?:\.\d+)?)\s*%/i, /(\d+(?:\.\d+)?)\s*%\s*(?:Max(?:imum)?\s+(?:Loss|Drawdown)|Stop[- ]?Out)/i]);
            const md = extractIntNear(text, [/(\d+)\s+(?:min(?:imum)?\s+)?profitable\s+days?/i, /min(?:imum)?\s+profitable\s+days?[^0-9]{0,25}(\d+)/i]);
            const dp = extractPctNear(text, [/profitable\s+day[^.%]{0,45}?(\d+(?:\.\d+)?)\s*%/i, /at\s+least\s+(\d+(?:\.\d+)?)\s*%[^.]{0,30}?profitable/i]);
            if (p1 != null) out.step1_target_pct = p1;
            if (p2 != null) out.step2_target_pct = p2;
            if (dl != null) out.daily_loss_pct = dl;
            if (ml != null) out.max_loss_pct = ml;
            if (md != null) out.min_profitable_days = md;
            if (dp != null) out.profitable_day_min_pct = dp;
        } else if (progKey === 'bootcamp') {
            const tg = extractPctNear(text, [/(?:Profit\s+Target|Each\s+Step)[^.%]{0,35}?(\d+(?:\.\d+)?)\s*%/i, /(\d+(?:\.\d+)?)\s*%\s*Profit\s+Target/i]);
            const ml = extractPctNear(text, [/(?:Max(?:imum)?\s+(?:Loss|Drawdown)|Stop[- ]?Out)[^.%]{0,35}?(\d+(?:\.\d+)?)\s*%/i, /(\d+(?:\.\d+)?)\s*%\s*(?:Max(?:imum)?\s+(?:Loss|Drawdown)|Stop[- ]?Out)/i]);
            const dp = extractPctNear(text, [/Daily\s+(?:Pause|Loss)[^.%]{0,35}?(\d+(?:\.\d+)?)\s*%/i]);
            if (tg != null) out.eval_step_target_pct = tg;
            if (ml != null) out.eval_max_loss_pct = ml;
            if (dp != null) out.funded_daily_loss_pct = dp;
        } else if (progKey === 'hyper_growth') {
            const tg = extractPctNear(text, [/Profit\s+Target[^.%]{0,35}?(\d+(?:\.\d+)?)\s*%/i, /(\d+(?:\.\d+)?)\s*%\s*Profit\s+Target/i]);
            const dp = extractPctNear(text, [/Daily\s+(?:Pause|Loss)[^.%]{0,35}?(\d+(?:\.\d+)?)\s*%/i, /(\d+(?:\.\d+)?)\s*%\s*Daily\s+Pause/i]);
            const ml = extractPctNear(text, [/(?:Max(?:imum)?\s+(?:Loss|Drawdown)|Stop[- ]?Out)[^.%]{0,35}?(\d+(?:\.\d+)?)\s*%/i, /(\d+(?:\.\d+)?)\s*%\s*Stop[- ]?Out/i]);
            if (tg != null) out.step1_target_pct = tg;
            if (dp != null) out.daily_loss_pct = dp;
            if (ml != null) out.max_loss_pct = ml;
        }
        const lev = /1\s*:\s*(30|50|100|200)/.exec(text);
        if (lev) out.leverage = `1:${lev[1]}`;
        return out;
    }

    function isChallengeOrErrorPage(text) {
        if (!text || text.length < 300) return true;
        return /(just a moment\.\.\.|enable javascript and cookies|cf-browser-verification|attention required! \| cloudflare|403 forbidden|404 not found|access denied|rate limit exceeded)/i.test(text);
    }

    function hasProgramKeywords(progKey, text) {
        const low = String(text || '').toLowerCase();
        if (!low.includes('the5ers') && !low.includes('5%ers') && !low.includes('five percenters') && !low.includes('profit target')) {
            return false;
        }
        if (progKey === 'high_stakes') return /high[- ]?stakes|step\s*1|phase\s*1/i.test(text);
        if (progKey === 'bootcamp') return /bootcamp|step\s*1|each\s*step/i.test(text);
        if (progKey === 'hyper_growth') return /hyper[- ]?growth|profit\s*target/i.test(text);
        return true;
    }

    async function fetchPageViaCorsMirror(targetUrl, progKey) {
        // Never attempt direct cross-origin fetch to the5ers.com from browser (avoids Console CORS errors);
        // use CORS-enabled public readers/mirrors only.
        const candidates = [
            { via: 'r.jina.ai', url: `https://r.jina.ai/${targetUrl}`, timeoutMs: 7500 },
            { via: 'allorigins', url: `https://api.allorigins.win/raw?url=${encodeURIComponent(targetUrl)}`, timeoutMs: 7500 },
            { via: 'codetabs', url: `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(targetUrl)}`, timeoutMs: 7500 },
        ];
        for (const c of candidates) {
            const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
            const timer = ctrl ? setTimeout(() => ctrl.abort(), c.timeoutMs) : null;
            try {
                const res = await fetch(c.url, ctrl ? { signal: ctrl.signal } : undefined);
                if (timer) clearTimeout(timer);
                if (!res.ok) continue;
                const text = await res.text();
                if (!isChallengeOrErrorPage(text) && hasProgramKeywords(progKey, text)) {
                    return { ok: true, via: c.via, text };
                }
            } catch (_) {
                if (timer) clearTimeout(timer);
            }
        }
        return { ok: false, via: 'none', text: '' };
    }

    class PropAuditManager {
        constructor() {
            this.catalog = this._loadCatalog();
            this.rulesByAccount = this._loadAllAccountRules();
            this.dailyRefs = this._loadDailyRefs();
            this._modalEl = null;
        }

        _loadCatalog() {
            const base = JSON.parse(JSON.stringify(THE5ERS_BASE_CATALOG));
            try {
                const raw = localStorage.getItem(CATALOG_CACHE_KEY);
                if (raw) {
                    const cached = JSON.parse(raw);
                    if (cached && cached.programs) {
                        this._mergeLiveProgramsIntoCatalog(base, cached);
                        base.fetchedAt = cached.fetched_at || cached.fetchedAt || null;
                        base.liveVerified = Boolean(cached.live_verified || cached.liveVerified);
                    }
                }
            } catch (_) {}
            return base;
        }

        _mergeLiveProgramsIntoCatalog(targetCatalog, livePayload) {
            if (!livePayload || !livePayload.programs || !targetCatalog || !targetCatalog.programs) return;
            const lp = livePayload.programs;
            if (lp.high_stakes && targetCatalog.programs.high_stakes) {
                const hs = lp.high_stakes;
                const tp = targetCatalog.programs.high_stakes;
                const ph1 = tp.phases.find((p) => p.key === 'step1');
                const ph2 = tp.phases.find((p) => p.key === 'step2');
                if (ph1 && Number(hs.step1_target_pct) > 0) ph1.profitTargetPct = Number(hs.step1_target_pct);
                if (ph2 && Number(hs.step2_target_pct) > 0) ph2.profitTargetPct = Number(hs.step2_target_pct);
                for (const ph of tp.phases) {
                    if (Number(hs.daily_loss_pct) > 0) ph.dailyLossPct = Number(hs.daily_loss_pct);
                    if (Number(hs.max_loss_pct) > 0) ph.maxLossPct = Number(hs.max_loss_pct);
                    if (ph.key !== 'funded' && hs.min_profitable_days != null) ph.minProfitableDays = Number(hs.min_profitable_days);
                    if (Number(hs.profitable_day_min_pct) > 0) ph.profitableDayMinPct = Number(hs.profitable_day_min_pct);
                }
                if (hs.leverage) tp.leverage = String(hs.leverage);
            }
            if (lp.bootcamp && targetCatalog.programs.bootcamp) {
                const bc = lp.bootcamp;
                const tp = targetCatalog.programs.bootcamp;
                for (const ph of tp.phases) {
                    if (ph.key !== 'funded') {
                        if (Number(bc.eval_step_target_pct) > 0) ph.profitTargetPct = Number(bc.eval_step_target_pct);
                        if (Number(bc.eval_max_loss_pct) > 0) ph.maxLossPct = Number(bc.eval_max_loss_pct);
                    } else {
                        if (Number(bc.funded_target_pct) > 0) ph.profitTargetPct = Number(bc.funded_target_pct);
                        if (Number(bc.funded_daily_loss_pct) > 0) ph.dailyLossPct = Number(bc.funded_daily_loss_pct);
                        if (Number(bc.funded_max_loss_pct) > 0) ph.maxLossPct = Number(bc.funded_max_loss_pct);
                    }
                }
                if (bc.leverage) tp.leverage = String(bc.leverage);
            }
            if (lp.hyper_growth && targetCatalog.programs.hyper_growth) {
                const hg = lp.hyper_growth;
                const tp = targetCatalog.programs.hyper_growth;
                for (const ph of tp.phases) {
                    if (ph.key === 'step1' && Number(hg.step1_target_pct) > 0) ph.profitTargetPct = Number(hg.step1_target_pct);
                    if (Number(hg.daily_loss_pct) > 0) ph.dailyLossPct = Number(hg.daily_loss_pct);
                    if (Number(hg.max_loss_pct) > 0) ph.maxLossPct = Number(hg.max_loss_pct);
                }
                if (hg.leverage) tp.leverage = String(hg.leverage);
            }
        }

        _loadAllAccountRules() {
            try {
                const raw = localStorage.getItem(RULES_STORAGE_KEY);
                return raw ? JSON.parse(raw) : {};
            } catch (_) {
                return {};
            }
        }

        _saveAllAccountRules() {
            try {
                localStorage.setItem(RULES_STORAGE_KEY, JSON.stringify(this.rulesByAccount));
            } catch (_) {}
        }

        _loadDailyRefs() {
            try {
                const raw = localStorage.getItem(DAILY_REF_STORAGE_KEY);
                return raw ? JSON.parse(raw) : {};
            } catch (_) {
                return {};
            }
        }

        _saveDailyRefs() {
            try {
                localStorage.setItem(DAILY_REF_STORAGE_KEY, JSON.stringify(this.dailyRefs));
            } catch (_) {}
        }

        getAccountRules(accountId) {
            if (!accountId) return null;
            const cfg = this.rulesByAccount[String(accountId)];
            if (!cfg || cfg.firm === 'none') return null;
            return cfg;
        }

        setAccountRules(accountId, ruleCfg) {
            if (!accountId) return null;
            const key = String(accountId);
            if (!ruleCfg || ruleCfg.firm === 'none') {
                delete this.rulesByAccount[key];
                this._saveAllAccountRules();
                this._notifyChanged();
                return null;
            }
            const next = {
                ...ruleCfg,
                firm: ruleCfg.firm || 'the5ers',
                selectedRuleId: ruleCfg.selectedRuleId || 'daily_loss',
                updatedAt: Date.now(),
            };
            this.rulesByAccount[key] = next;
            this._saveAllAccountRules();
            this._notifyChanged();
            return next;
        }

        setSelectedRule(accountId, ruleId) {
            const cfg = this.getAccountRules(accountId);
            if (!cfg) return;
            cfg.selectedRuleId = String(ruleId || 'daily_loss');
            this._saveAllAccountRules();
        }

        buildPresetConfig(programKey, phaseKey, accountSize) {
            const prog = (this.catalog.programs && this.catalog.programs[programKey]) || THE5ERS_BASE_CATALOG.programs.high_stakes;
            const phase = (prog.phases || []).find((p) => p.key === phaseKey) || prog.phases[0];
            const size = Number(accountSize || prog.sizes[0] || 5000);
            return {
                firm: 'the5ers',
                firmName: 'The5ers',
                program: prog.key,
                programName: prog.name,
                phase: phase.key,
                phaseLabel: phase.label,
                accountSize: size,
                initialBalance: size,
                profitTargetPct: Number(phase.profitTargetPct || 0),
                dailyLossPct: Number(phase.dailyLossPct || 0),
                dailyLossMode: phase.dailyLossMode || 'hard_breach',
                dailyBaselineMode: prog.dailyBaselineMode || 'max_bal_eq',
                dailyBaseType: prog.dailyBaseType || 'day_ref',
                maxLossPct: Number(phase.maxLossPct || 0),
                maxLossType: prog.maxLossType || 'static_initial',
                minProfitableDays: Number(phase.minProfitableDays || 0),
                profitableDayMinPct: Number(phase.profitableDayMinPct || 0.5),
                inactivityDays: Number(prog.inactivityDays || 30),
                newsWindowMins: Number(prog.newsWindowMins || 2),
                leverage: String(prog.leverage || '1:100'),
                serverUtcOffsetHours: Number(prog.serverUtcOffsetHours != null ? prog.serverUtcOffsetHours : 3),
                selectedRuleId: 'daily_loss',
                notes: prog.notes || '',
                syncedFromLiveAt: this.catalog.fetchedAt || null,
            };
        }

        async refetchLiveThe5ersRules() {
            const t0 = Date.now();
            const parsedPrograms = {};
            const entries = Object.entries(THE5ERS_URLS);
            const sources = await Promise.all(entries.map(async ([progKey, url]) => {
                const res = await fetchPageViaCorsMirror(url, progKey);
                const parsedFields = res.ok ? parseThe5ersProgramText(progKey, res.text) : {};
                const validParse = res.ok && Object.keys(parsedFields).length >= 2;
                if (validParse) {
                    parsedPrograms[progKey] = parsedFields;
                }
                return {
                    program: progKey,
                    url,
                    via: res.via,
                    ok: validParse,
                    parsed_fields: parsedFields,
                };
            }));

            const okSources = sources.filter((s) => s.ok);
            if (!okSources.length) {
                throw new Error('Public reader mirrors were blocked or did not return valid rule tables');
            }
            const mirrorsUsed = Array.from(new Set(okSources.map((s) => s.via))).join(', ');
            const payload = {
                success: true,
                firm: 'the5ers',
                firm_name: 'The5ers',
                mirror_synced: true,
                mirrors_used: mirrorsUsed,
                fetched_at: new Date().toISOString(),
                elapsed_ms: Date.now() - t0,
                programs: parsedPrograms,
                sources,
            };
            try {
                localStorage.setItem(CATALOG_CACHE_KEY, JSON.stringify(payload));
            } catch (_) {}
            this._mergeLiveProgramsIntoCatalog(this.catalog, payload);
            this.catalog.fetchedAt = payload.fetched_at;
            this.catalog.mirrorsUsed = mirrorsUsed;
            return payload;
        }

        _serverDayKeyAndStart(utcMs, offsetHours = 3) {
            const offMs = Number(offsetHours || 3) * 3600 * 1000;
            const shifted = new Date(utcMs + offMs);
            const y = shifted.getUTCFullYear();
            const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
            const d = String(shifted.getUTCDate()).padStart(2, '0');
            const startUtcMs = Date.UTC(y, shifted.getUTCMonth(), shifted.getUTCDate(), 0, 0, 0) - offMs;
            return { dayKey: `${y}-${m}-${d}`, startUtcMs };
        }

        /**
         * Evaluates all stored prop rules against live account balance/equity, open positions, and deal history.
         */
        evaluateAccountRules(acc, metrics, deals = [], openPositions = []) {
            if (!acc) return null;
            const cfg = this.getAccountRules(acc.id);
            if (!cfg) return null;

            const currencySym = (metrics && metrics.currencySym) || '$';
            const balance = Number((metrics && metrics.balance) ?? acc.balance ?? 0);
            const equity = Number((metrics && metrics.equity) ?? acc.equity ?? balance);
            const floating = Number((metrics && metrics.unrealizedPnl) ?? (equity - balance));
            const nowMs = Date.now();
            const offH = Number(cfg.serverUtcOffsetHours != null ? cfg.serverUtcOffsetHours : 3);
            const { dayKey, startUtcMs } = this._serverDayKeyAndStart(nowMs, offH);

            // Infer deposit/initial balance fallback cleanly
            let initialBal = Number(cfg.initialBalance || cfg.accountSize || 0);
            if (!(initialBal > 0)) {
                const depSum = (deals || []).filter(isBalanceOrLedgerDeal).reduce((s, d) => s + Number(d.profit || 0), 0);
                initialBal = depSum > 0 ? depSum : (balance || 5000);
            }

            // Reconstruct today's realized PnL since 00:00 server time from raw deals
            const tradeDeals = (deals || []).filter((d) => d && !isBalanceOrLedgerDeal(d));
            let todaysClosedPnl = 0;
            let hasTodayDeals = false;
            let lastTradeTime = 0;
            const dailyClosedMap = new Map();

            const toMs = (v) => {
                const n = Number(v || 0);
                return (n > 0 && n < 1e12) ? n * 1000 : n;
            };
            for (const p of (openPositions || [])) {
                const pt = toMs(p.time || 0);
                if (pt > lastTradeTime) lastTradeTime = pt;
            }
            for (const d of tradeDeals) {
                const tMs = toMs(d.closeTime || d.time || 0);
                if (tMs > lastTradeTime) lastTradeTime = tMs;
                const net = Number(d.profit || 0) + Number(d.swap || 0) + Number(d.commission || 0) + Number(d.fee || 0);
                if (tMs > 0) {
                    const dk = this._serverDayKeyAndStart(tMs, offH).dayKey;
                    dailyClosedMap.set(dk, (dailyClosedMap.get(dk) || 0) + net);
                    if (tMs >= startUtcMs) {
                        todaysClosedPnl += net;
                        hasTodayDeals = true;
                    }
                }
            }
            const historyLoaded = Array.isArray(deals) && deals.length > 0;
            const dayStartBalance = historyLoaded ? (balance - todaysClosedPnl) : balance;

            // Track daily peak/start equity snapshot cleanly per account + server date
            const accKey = String(acc.id);
            let refRec = this.dailyRefs[accKey];
            if (!refRec || refRec.dayKey !== dayKey) {
                refRec = {
                    dayKey,
                    dayStartBalance,
                    dayStartEquity: Math.max(dayStartBalance, equity),
                    savedAt: nowMs,
                };
                this.dailyRefs[accKey] = refRec;
                this._saveDailyRefs();
            } else if (historyLoaded && Math.abs(refRec.dayStartBalance - dayStartBalance) > 0.01) {
                refRec.dayStartBalance = dayStartBalance;
                if (refRec.dayStartEquity < dayStartBalance) refRec.dayStartEquity = dayStartBalance;
                this._saveDailyRefs();
            }

            const dayStartEq = Number(refRec.dayStartEquity || dayStartBalance);
            const dailyRef = (cfg.dailyBaselineMode === 'balance')
                ? dayStartBalance
                : Math.max(dayStartBalance, dayStartEq);

            // 1. Daily Loss Evaluation
            const dlPct = Number(cfg.dailyLossPct || 0);
            const dlBase = (cfg.dailyBaseType === 'initial') ? initialBal : dailyRef;
            const dailyLimitUsd = dlPct > 0 ? (dlBase * (dlPct / 100)) : 0;
            const dailyFloor = dlPct > 0 ? (dailyRef - dailyLimitUsd) : 0;
            const dailyHeadroom = dlPct > 0 ? (equity - dailyFloor) : Infinity;
            const dailyUsedUsd = Math.max(0, dailyRef - equity);
            const dailyUsedPctOfLimit = dailyLimitUsd > 0 ? (dailyUsedUsd / dailyLimitUsd) * 100 : 0;
            const dailyStatus = cfg.dailyLossMode === 'none' || dlPct <= 0
                ? 'info'
                : (dailyHeadroom <= 0 ? 'breached' : (dailyHeadroom <= dailyLimitUsd * 0.20 ? 'critical' : (dailyHeadroom <= dailyLimitUsd * 0.45 ? 'caution' : 'safe')));

            // 2. Max Static Drawdown Evaluation
            const mlPct = Number(cfg.maxLossPct || 0);
            const maxLimitUsd = mlPct > 0 ? (initialBal * (mlPct / 100)) : 0;
            const maxFloor = mlPct > 0 ? (initialBal - maxLimitUsd) : 0;
            const maxHeadroom = mlPct > 0 ? (equity - maxFloor) : Infinity;
            const maxUsedUsd = Math.max(0, initialBal - equity);
            const maxUsedPctOfLimit = maxLimitUsd > 0 ? (maxUsedUsd / maxLimitUsd) * 100 : 0;
            const maxStatus = mlPct <= 0
                ? 'info'
                : (maxHeadroom <= 0 ? 'breached' : (maxHeadroom <= maxLimitUsd * 0.20 ? 'critical' : (maxHeadroom <= maxLimitUsd * 0.45 ? 'caution' : 'safe')));

            // 3. Profit Target Evaluation
            const ptPct = Number(cfg.profitTargetPct || 0);
            const ptUsd = ptPct > 0 ? (initialBal * (ptPct / 100)) : 0;
            const closedGainUsd = balance - initialBal;
            const eqGainUsd = equity - initialBal;
            const closedGainPct = initialBal > 0 ? (closedGainUsd / initialBal) * 100 : 0;
            const eqGainPct = initialBal > 0 ? (eqGainUsd / initialBal) * 100 : 0;
            const targetRemUsd = ptUsd > 0 ? Math.max(0, ptUsd - closedGainUsd) : 0;
            const targetProgressPct = ptUsd > 0 ? Math.max(0, Math.min(100, (closedGainUsd / ptUsd) * 100)) : 100;
            const targetStatus = ptPct <= 0 ? 'info' : (closedGainUsd >= ptUsd ? 'pass' : 'safe');

            // 4. Minimum Profitable Days Evaluation
            const minDays = Number(cfg.minProfitableDays || 0);
            const dayMinPct = Number(cfg.profitableDayMinPct || 0.5);
            const dayQualUsd = initialBal * (dayMinPct / 100);
            let qualDays = 0;
            for (const [, dpnl] of dailyClosedMap.entries()) {
                if (dpnl >= dayQualUsd - 0.005) qualDays++;
            }
            const todayNeedForQual = Math.max(0, dayQualUsd - todaysClosedPnl);
            const daysStatus = minDays <= 0 ? 'info' : (qualDays >= minDays ? 'pass' : 'safe');

            // 5. Inactivity Evaluation
            const maxInact = Number(cfg.inactivityDays || 30);
            const inactiveDays = lastTradeTime > 0 ? Math.max(0, (nowMs - lastTradeTime) / 86400000) : 0;
            const inactStatus = !lastTradeTime ? 'info' : (inactiveDays >= maxInact ? 'breached' : (inactiveDays >= maxInact - 5 ? 'caution' : 'safe'));

            // Safe Combined Risk Budget (cannot risk more than tighter of Daily & Max)
            const safeRiskUsd = Math.max(0, Math.min(dailyHeadroom, maxHeadroom));

            const rules = [
                {
                    id: 'daily_loss',
                    title: cfg.dailyLossMode === 'daily_pause' ? 'Daily Pause Limit' : 'Daily Loss Limit',
                    badge: cfg.dailyLossMode === 'none' || dlPct <= 0 ? 'None' : `${dlPct}%`,
                    status: dailyStatus,
                    headline: cfg.dailyLossMode === 'none' || dlPct <= 0
                        ? 'No daily limit in this phase'
                        : `${currencySym}${fmtNum(Math.max(0, dailyHeadroom))} left before ${cfg.dailyLossMode === 'daily_pause' ? 'pause' : 'breach'}`,
                    subline: dlPct > 0
                        ? `Floor ${currencySym}${fmtNum(dailyFloor)} · Ref ${currencySym}${fmtNum(dailyRef)} · Limit -${currencySym}${fmtNum(dailyLimitUsd)}`
                        : 'Only overall static max drawdown applies during Bootcamp evaluation.',
                    usedPct: Math.min(100, Math.max(0, dailyUsedPctOfLimit)),
                    guide: dlPct > 0
                        ? `Baseline uses ${cfg.dailyBaselineMode === 'balance' ? 'day-start balance' : 'higher of day-start balance or equity'} (${currencySym}${fmtNum(dailyRef)}, 00:00 UTC+${offH}). Limit is ${dlPct}% (${currencySym}${fmtNum(dailyLimitUsd)}), setting today's equity floor at ${currencySym}${fmtNum(dailyFloor)}. With live equity at ${currencySym}${fmtNum(equity)}, you have ${currencySym}${fmtNum(Math.max(0, dailyHeadroom))} remaining today${cfg.dailyLossMode === 'daily_pause' ? ' (hitting it pauses trading for the day without closing the account).' : ' (HARD BREACH — instant fail if equity touches floor).'}${!historyLoaded ? ' Note: Load Account History to include earlier today closed deals.' : ''}`
                        : `This program step enforces no daily drawdown limit. Keep overall static max drawdown (${mlPct}%) above ${currencySym}${fmtNum(maxFloor)}.`,
                },
                {
                    id: 'max_loss',
                    title: 'Max Static Drawdown',
                    badge: mlPct > 0 ? `${mlPct}%` : 'None',
                    status: maxStatus,
                    headline: mlPct > 0
                        ? `${currencySym}${fmtNum(Math.max(0, maxHeadroom))} cushion above ${currencySym}${fmtNum(maxFloor)} floor`
                        : 'No limit set',
                    subline: `Initial ${currencySym}${fmtNum(initialBal)} · Used ${currencySym}${fmtNum(maxUsedUsd)} (${maxUsedPctOfLimit.toFixed(1)}% of limit)`,
                    usedPct: Math.min(100, Math.max(0, maxUsedPctOfLimit)),
                    guide: `Static stop-out floor is fixed at -${mlPct}% below initial ${currencySym}${fmtNum(initialBal)} = ${currencySym}${fmtNum(maxFloor)} (never trails highs). Live equity is ${currencySym}${fmtNum(equity)} (${fmtSignedMoney(floating, currencySym)} open), leaving ${currencySym}${fmtNum(Math.max(0, maxHeadroom))} before breach.`,
                },
                {
                    id: 'profit_target',
                    title: cfg.phase === 'funded' ? 'Scaling Target' : 'Profit Target',
                    badge: ptPct > 0 ? `+${ptPct}%` : 'None',
                    status: targetStatus,
                    headline: ptPct > 0
                        ? (closedGainUsd >= ptUsd
                            ? `Target reached (+${currencySym}${fmtNum(closedGainUsd)})`
                            : `${currencySym}${fmtNum(targetRemUsd)} remaining to +${ptPct}%`)
                        : 'No fixed target',
                    subline: `Closed ${fmtSignedMoney(closedGainUsd, currencySym)} (${closedGainPct >= 0 ? '+' : ''}${closedGainPct.toFixed(2)}%) · Live Eq ${eqGainPct >= 0 ? '+' : ''}${eqGainPct.toFixed(2)}%`,
                    usedPct: targetProgressPct,
                    guide: ptPct > 0
                        ? `Target is +${ptPct}% (${currencySym}${fmtNum(ptUsd)}) above initial ${currencySym}${fmtNum(initialBal)} -> reach ${currencySym}${fmtNum(initialBal + ptUsd)} closed balance with all positions closed. Currently ${closedGainUsd >= ptUsd ? 'target achieved!' : `${currencySym}${fmtNum(targetRemUsd)} away (${targetProgressPct.toFixed(1)}%).`}`
                        : `Funded accounts scale at milestone growth targets without challenge expiration.`,
                },
                {
                    id: 'profitable_days',
                    title: 'Min Profitable Days',
                    badge: minDays > 0 ? `${qualDays}/${minDays}d` : 'None',
                    status: daysStatus,
                    headline: minDays > 0
                        ? `${qualDays} of ${minDays} qualifying days (+${dayMinPct}% min)`
                        : 'No minimum profitable days required',
                    subline: `Today closed ${fmtSignedMoney(todaysClosedPnl, currencySym)} · Needs +${currencySym}${fmtNum(dayQualUsd)}/day`,
                    usedPct: minDays > 0 ? Math.min(100, (qualDays / minDays) * 100) : 100,
                    guide: minDays > 0
                        ? `Each qualifying day requires >= +${dayMinPct}% (${currencySym}${fmtNum(dayQualUsd)}) net realized closed profit between 00:00–24:00 server time. ${qualDays >= minDays ? 'Requirement met!' : `Need ${minDays - qualDays} more qualifying day(s). Today's closed PnL is ${fmtSignedMoney(todaysClosedPnl, currencySym)} (${todayNeedForQual > 0 ? `${currencySym}${fmtNum(todayNeedForQual)} more today to qualify` : 'today already qualifies!'}).`}${!historyLoaded ? ' Load History for exact historical day count.' : ''}`
                        : `No strict minimum profitable days rule in ${cfg.programName} (${cfg.phaseLabel}).`,
                },
                {
                    id: 'inactivity',
                    title: 'Activity & News Guard',
                    badge: `${maxInact}d / ±${cfg.newsWindowMins || 2}m`,
                    status: inactStatus,
                    headline: lastTradeTime
                        ? `${Math.floor(inactiveDays)}d idle (max ${maxInact}d) · News ±${cfg.newsWindowMins || 2}m`
                        : `Max ${maxInact}d idle · News blackout ±${cfg.newsWindowMins || 2}m`,
                    subline: `Leverage ${cfg.leverage || '1:100'} · Safe Risk Budget Today: ${currencySym}${fmtNum(safeRiskUsd)}`,
                    usedPct: Math.min(100, (inactiveDays / Math.max(1, maxInact)) * 100),
                    guide: `Avoid inactivity exceeding ${maxInact} consecutive days without placing a trade. High Stakes/Bootcamp/Hyper Growth restrict opening/closing or pending triggers within ±${cfg.newsWindowMins || 2} minutes of high-impact news. Recommended per-trade SL risk: 1% (${currencySym}${fmtNum(initialBal * 0.01)})–2% (${currencySym}${fmtNum(initialBal * 0.02)}); hard combined equity cushion left is ${currencySym}${fmtNum(safeRiskUsd)}.`,
                },
            ];

            const overall = rules.some((r) => r.status === 'breached')
                ? 'breached'
                : (rules.some((r) => r.status === 'critical')
                    ? 'critical'
                    : (rules.some((r) => r.status === 'caution') ? 'caution' : 'safe'));

            const selectedRuleId = cfg.selectedRuleId || 'daily_loss';
            const selectedRule = rules.find((r) => r.id === selectedRuleId) || rules[0];

            return {
                cfg,
                overall,
                currencySym,
                initialBal,
                balance,
                equity,
                floating,
                dayKey,
                dayStartBalance,
                dayStartEq,
                dailyRef,
                dailyFloor,
                dailyHeadroom,
                dailyLimitUsd,
                maxFloor,
                maxHeadroom,
                maxLimitUsd,
                safeRiskUsd,
                closedGainUsd,
                closedGainPct,
                targetRemUsd,
                qualDays,
                todaysClosedPnl,
                hasTodayDeals,
                historyLoaded,
                rules,
                selectedRule,
            };
        }

        openRulesModal(account, theme = { isDark: false, bg: '#fff', subBg: '#f8fafc', text: '#131722', muted: '#6a6d78', border: '#e0e3eb', accent: '#2962ff' }) {
            if (!account || !account.id) return;
            const accId = String(account.id);
            const accName = account.nickname || account.broker || `Account ${accId}`;
            const existing = this.getAccountRules(accId);
            const state = {
                draft: existing ? { ...existing } : this.buildPresetConfig('high_stakes', 'step1', Number(account.balance || 5000) > 40000 ? 50000 : (Number(account.balance || 5000) >= 9000 ? 10000 : 5000)),
                enabled: Boolean(existing),
                liveStatus: '',
                loadingLive: false,
            };
            // Match closest standard The5ers account size when configuring fresh
            if (!existing) {
                const bal = Number(account.balance || 0);
                const sizes = [2500, 5000, 10000, 20000, 50000, 100000, 250000];
                const closest = sizes.reduce((best, cur) => (Math.abs(cur - bal) < Math.abs(best - bal) ? cur : best), 5000);
                if (bal > 500) {
                    state.draft.accountSize = closest;
                    state.draft.initialBalance = closest;
                }
            }

            if (this._modalEl) {
                try { this._modalEl.remove(); } catch (_) {}
            }
            const backdrop = document.createElement('div');
            backdrop.id = 'tv-prop-rules-modal-backdrop';
            backdrop.style.cssText = 'position:fixed;inset:0;z-index:10100;background:rgba(15,23,42,0.52);display:flex;align-items:center;justify-content:center;padding:16px;';
            backdrop.onclick = (e) => { if (e.target === backdrop) close(); };

            const close = () => {
                backdrop.remove();
                this._modalEl = null;
            };

            const renderModal = () => {
                const d = state.draft;
                const prog = this.catalog.programs[d.program] || this.catalog.programs.high_stakes;
                const isDark = Boolean(theme.isDark);
                const cardBg = isDark ? '#1e222d' : '#ffffff';
                const subBg = isDark ? '#131722' : '#f8fafc';
                const inpCss = `width:100%;box-sizing:border-box;height:28px;padding:0 8px;border:1px solid ${theme.border};border-radius:4px;background:${subBg};color:${theme.text};font-size:12px;`;

                backdrop.innerHTML = `
                    <div style="width:100%;max-width:640px;max-height:90vh;overflow:auto;background:${cardBg};color:${theme.text};border:1px solid ${theme.border};border-radius:8px;box-shadow:0 16px 40px rgba(0,0,0,0.28);font-family:-apple-system,BlinkMacSystemFont,'Trebuchet MS',Roboto,sans-serif;">
                        <div style="display:flex;align-items:center;justify-content:space-between;padding:12px 16px;border-bottom:1px solid ${theme.border};background:${subBg};">
                            <div>
                                <div style="font-size:14px;font-weight:700;">🛡 Prop Firm Rules — ${esc(accName)}</div>
                                <div style="font-size:11px;color:${theme.muted};">Account #${esc(account.login || accId)} · ${this.catalog.fetchedAt ? `Last mirror sync (${esc(this.catalog.mirrorsUsed || 'reader')}): ${esc(this.catalog.fetchedAt)}` : 'Built-in The5ers presets active'}</div>
                            </div>
                            <button type="button" id="tv-prop-close" style="background:transparent;border:none;color:${theme.muted};font-size:18px;cursor:pointer;">✕</button>
                        </div>
                        <div style="padding:14px 16px;display:flex;flex-direction:column;gap:12px;">
                            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:8px 10px;border:1px solid ${theme.border};border-radius:6px;background:${subBg};">
                                <label style="display:flex;align-items:center;gap:8px;font-size:12px;font-weight:700;cursor:pointer;">
                                    <input type="checkbox" id="tv-prop-enable" ${state.enabled ? 'checked' : ''} />
                                    <span>Enable Real-Time Prop Rule Audit on this Account (The5ers)</span>
                                </label>
                                <button type="button" id="tv-prop-refetch" ${state.loadingLive ? 'disabled' : ''} style="height:26px;padding:0 10px;border-radius:4px;border:1px solid ${theme.accent};background:rgba(41,98,255,0.1);color:${theme.accent};font-size:11.5px;font-weight:700;cursor:pointer;">${state.loadingLive ? '⏳ Fetching the5ers.com…' : '↻ Refetch Live from The5ers'}</button>
                            </div>
                            ${state.liveStatus ? `<div style="font-size:11.5px;padding:6px 10px;border-radius:4px;border:1px solid ${theme.border};background:${subBg};color:${theme.text};">${esc(state.liveStatus)}</div>` : ''}

                            <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px;${state.enabled ? '' : 'opacity:0.45;pointer-events:none;'}">
                                <div>
                                    <div style="font-size:11px;color:${theme.muted};margin-bottom:3px;font-weight:600;">Program</div>
                                    <select id="tv-prop-prog" style="${inpCss}">
                                        ${Object.values(this.catalog.programs).map((p) => `<option value="${esc(p.key)}" ${p.key === d.program ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}
                                    </select>
                                </div>
                                <div>
                                    <div style="font-size:11px;color:${theme.muted};margin-bottom:3px;font-weight:600;">Phase / Stage</div>
                                    <select id="tv-prop-phase" style="${inpCss}">
                                        ${(prog.phases || []).map((ph) => `<option value="${esc(ph.key)}" ${ph.key === d.phase ? 'selected' : ''}>${esc(ph.label)}</option>`).join('')}
                                    </select>
                                </div>
                                <div>
                                    <div style="font-size:11px;color:${theme.muted};margin-bottom:3px;font-weight:600;">Initial Balance ($)</div>
                                    <input id="tv-prop-initbal" type="number" step="100" value="${esc(d.initialBalance)}" style="${inpCss}" />
                                </div>
                            </div>

                            <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px;${state.enabled ? '' : 'opacity:0.45;pointer-events:none;'}">
                                <div>
                                    <div style="font-size:11px;color:${theme.muted};margin-bottom:3px;font-weight:600;">Profit Target (%)</div>
                                    <input id="tv-prop-target" type="number" step="0.1" value="${esc(d.profitTargetPct)}" style="${inpCss}" />
                                </div>
                                <div>
                                    <div style="font-size:11px;color:${theme.muted};margin-bottom:3px;font-weight:600;">Daily Loss (%)</div>
                                    <input id="tv-prop-dailyloss" type="number" step="0.1" value="${esc(d.dailyLossPct)}" style="${inpCss}" />
                                </div>
                                <div>
                                    <div style="font-size:11px;color:${theme.muted};margin-bottom:3px;font-weight:600;">Daily Breach Action</div>
                                    <select id="tv-prop-dailymode" style="${inpCss}">
                                        <option value="hard_breach" ${d.dailyLossMode === 'hard_breach' ? 'selected' : ''}>Hard Breach (Fail)</option>
                                        <option value="daily_pause" ${d.dailyLossMode === 'daily_pause' ? 'selected' : ''}>Daily Pause</option>
                                        <option value="none" ${d.dailyLossMode === 'none' ? 'selected' : ''}>None</option>
                                    </select>
                                </div>
                                <div>
                                    <div style="font-size:11px;color:${theme.muted};margin-bottom:3px;font-weight:600;">Max Static Drawdown (%)</div>
                                    <input id="tv-prop-maxloss" type="number" step="0.1" value="${esc(d.maxLossPct)}" style="${inpCss}" />
                                </div>
                                <div>
                                    <div style="font-size:11px;color:${theme.muted};margin-bottom:3px;font-weight:600;">Min Profitable Days</div>
                                    <input id="tv-prop-mindays" type="number" step="1" min="0" value="${esc(d.minProfitableDays)}" style="${inpCss}" />
                                </div>
                                <div>
                                    <div style="font-size:11px;color:${theme.muted};margin-bottom:3px;font-weight:600;">Profitable Day Min (%)</div>
                                    <input id="tv-prop-daypct" type="number" step="0.1" min="0" value="${esc(d.profitableDayMinPct)}" style="${inpCss}" />
                                </div>
                                <div>
                                    <div style="font-size:11px;color:${theme.muted};margin-bottom:3px;font-weight:600;">Daily Ref Formula</div>
                                    <select id="tv-prop-dailybase" style="${inpCss}">
                                        <option value="max_bal_eq" ${d.dailyBaselineMode === 'max_bal_eq' ? 'selected' : ''}>max(Balance, Equity)</option>
                                        <option value="balance" ${d.dailyBaselineMode === 'balance' ? 'selected' : ''}>Day-Start Balance</option>
                                    </select>
                                </div>
                                <div>
                                    <div style="font-size:11px;color:${theme.muted};margin-bottom:3px;font-weight:600;">MT5 Server UTC Offset</div>
                                    <input id="tv-prop-utcoff" type="number" step="1" min="-12" max="14" value="${esc(d.serverUtcOffsetHours)}" style="${inpCss}" />
                                </div>
                                <div>
                                    <div style="font-size:11px;color:${theme.muted};margin-bottom:3px;font-weight:600;">News Window (±mins)</div>
                                    <input id="tv-prop-news" type="number" step="1" min="0" value="${esc(d.newsWindowMins)}" style="${inpCss}" />
                                </div>
                            </div>
                            <div style="font-size:11px;color:${theme.muted};padding:6px 8px;border-radius:4px;background:${subBg};border:1px solid ${theme.border};display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                                <span>${esc(d.notes || '')} All parameters above can be manually customized anytime.</span>
                                <span style="display:inline-flex;gap:8px;white-space:nowrap;">
                                    <a href="https://the5ers.com/high-stakes/" target="_blank" rel="noopener noreferrer" style="color:${theme.accent};text-decoration:none;">High Stakes ↗</a>
                                    <a href="https://the5ers.com/bootcamp/" target="_blank" rel="noopener noreferrer" style="color:${theme.accent};text-decoration:none;">Bootcamp ↗</a>
                                    <a href="https://the5ers.com/hyper-growth/" target="_blank" rel="noopener noreferrer" style="color:${theme.accent};text-decoration:none;">Hyper Growth ↗</a>
                                </span>
                            </div>
                        </div>
                        <div style="display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:10px 16px;border-top:1px solid ${theme.border};background:${subBg};">
                            ${existing ? `<button type="button" id="tv-prop-disable" style="height:28px;padding:0 12px;border-radius:4px;border:1px solid rgba(242,54,69,0.4);background:rgba(242,54,69,0.12);color:#f23645;font-size:12px;font-weight:700;cursor:pointer;margin-right:auto;">Remove Prop Rules</button>` : ''}
                            <button type="button" id="tv-prop-cancel" style="height:28px;padding:0 12px;border-radius:4px;border:1px solid ${theme.border};background:${cardBg};color:${theme.text};font-size:12px;cursor:pointer;">Cancel</button>
                            <button type="button" id="tv-prop-save" style="height:28px;padding:0 14px;border-radius:4px;border:none;background:${theme.accent};color:#fff;font-size:12px;font-weight:700;cursor:pointer;">Save Rules</button>
                        </div>
                    </div>
                `;

                const readInputsIntoDraft = () => {
                    const num = (sel, def) => {
                        const el = backdrop.querySelector(sel);
                        const v = el ? parseFloat(el.value) : NaN;
                        return Number.isFinite(v) ? v : def;
                    };
                    const str = (sel, def) => {
                        const el = backdrop.querySelector(sel);
                        return el ? el.value : def;
                    };
                    d.initialBalance = num('#tv-prop-initbal', d.initialBalance);
                    d.accountSize = d.initialBalance;
                    d.profitTargetPct = num('#tv-prop-target', d.profitTargetPct);
                    d.dailyLossPct = num('#tv-prop-dailyloss', d.dailyLossPct);
                    d.dailyLossMode = str('#tv-prop-dailymode', d.dailyLossMode);
                    d.maxLossPct = num('#tv-prop-maxloss', d.maxLossPct);
                    d.minProfitableDays = num('#tv-prop-mindays', d.minProfitableDays);
                    d.profitableDayMinPct = num('#tv-prop-daypct', d.profitableDayMinPct);
                    d.dailyBaselineMode = str('#tv-prop-dailybase', d.dailyBaselineMode);
                    d.serverUtcOffsetHours = num('#tv-prop-utcoff', d.serverUtcOffsetHours);
                    d.newsWindowMins = num('#tv-prop-news', d.newsWindowMins);
                };

                backdrop.querySelector('#tv-prop-close').onclick = close;
                backdrop.querySelector('#tv-prop-cancel').onclick = close;
                const cb = backdrop.querySelector('#tv-prop-enable');
                if (cb) cb.onchange = () => { state.enabled = cb.checked; renderModal(); };

                const progSel = backdrop.querySelector('#tv-prop-prog');
                if (progSel) progSel.onchange = () => {
                    readInputsIntoDraft();
                    const nextProg = this.catalog.programs[progSel.value] || this.catalog.programs.high_stakes;
                    state.draft = this.buildPresetConfig(nextProg.key, nextProg.phases[0].key, d.initialBalance);
                    state.enabled = true;
                    renderModal();
                };
                const phSel = backdrop.querySelector('#tv-prop-phase');
                if (phSel) phSel.onchange = () => {
                    readInputsIntoDraft();
                    state.draft = this.buildPresetConfig(d.program, phSel.value, d.initialBalance);
                    state.enabled = true;
                    renderModal();
                };
                const refBtn = backdrop.querySelector('#tv-prop-refetch');
                if (refBtn) refBtn.onclick = async () => {
                    readInputsIntoDraft();
                    state.loadingLive = true;
                    state.liveStatus = 'Fetching public reader mirrors for The5ers rules…';
                    renderModal();
                    try {
                        const res = await this.refetchLiveThe5ersRules();
                        state.draft = this.buildPresetConfig(d.program, d.phase, d.initialBalance);
                        const okCount = (res.sources || []).filter((s) => s.ok).length;
                        state.liveStatus = `Parsed ${okCount}/${(res.sources || []).length} pages via reader mirror (${res.mirrors_used || 'proxy'}) in ${res.elapsed_ms || 0}ms. Double-check official links below or edit manually if needed.`;
                    } catch (err) {
                        state.liveStatus = `Refetch could not load live pages (${err && err.message ? err.message : 'blocked'}). Built-in presets remain active — verify via official links below or edit manually.`;
                    }
                    state.loadingLive = false;
                    renderModal();
                };
                const disBtn = backdrop.querySelector('#tv-prop-disable');
                if (disBtn) disBtn.onclick = () => {
                    this.setAccountRules(accId, null);
                    close();
                };
                backdrop.querySelector('#tv-prop-save').onclick = () => {
                    readInputsIntoDraft();
                    if (!state.enabled) {
                        this.setAccountRules(accId, null);
                    } else {
                        this.setAccountRules(accId, d);
                    }
                    close();
                };
            };

            document.body.appendChild(backdrop);
            this._modalEl = backdrop;
            renderModal();
        }

        _notifyChanged() {
            try {
                if (global.TVBrokerPanel && typeof global.TVBrokerPanel.scheduleRefresh === 'function') {
                    global.TVBrokerPanel.scheduleRefresh('mt5');
                }
            } catch (_) {}
        }
    }

    global.TVPropAudit = {
        THE5ERS_BASE_CATALOG,
        buildPairedTradeHistory,
        buildZeroToZeroCampaigns,
        aggregateOrderLegs,
        computeAccountHistoryTotals,
        extractDealTpSl,
        parseThe5ersProgramText,
        isBalanceOrLedgerDeal,
        fmtDuration,
        manager: new PropAuditManager(),
    };
})(window);
