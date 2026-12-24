/**
 * Broker-Native Symbol Defaults (`window.TVBrokerDefaults`)
 * ---------------------------------------------------------
 * Pure module (zero DOM / `<head>` bytes; runs under `node --test`).
 * Resolves exact broker-native defaults (contract size, min lot, lot step,
 * default order size, leverage, currency, pip/tick unit, commission, spread)
 * from active MT5 (`MT5API.getSymbolSpec` / `getSymbolInfo`), Fyers
 * (`FyersSymbolSpec.getSymbolSpec`), or Paper (`PaperTrading.getSymbolSpec`)
 * specs so every Strategy Backtest, Paper Live, and Paper Replay behaves
 * identically to trading directly on that broker account.
 */
(function (root) {
    'use strict';

    const num = (v, fb = 0) => {
        const n = Number(v);
        return Number.isFinite(n) ? n : fb;
    };

    function cleanBaseSym(symbol) {
        return String(symbol || '').trim().split('|')[0].split(':').pop().trim().toUpperCase();
    }

    function extractPrefix(symbol) {
        const raw = String(symbol || '').trim().split('|')[0].toUpperCase();
        return raw.includes(':') ? raw.split(':')[0].trim() : '';
    }

    function isFyersSymbol(symbol, fyersSpec, account) {
        const pref = extractPrefix(symbol);
        if (pref === 'NSE' || pref === 'BSE' || pref === 'MCX' || pref === 'FYERS') return true;
        if (account && String(account.boundBrokerKey || account.broker || '').toLowerCase() === 'fyers') return true;
        if (fyersSpec && fyersSpec.symbol && !fyersSpec.fallback && String(fyersSpec.source || '').startsWith('fyers_')) {
            return true;
        }
        return /NIFTY|BANKNIFTY|FINNIFTY|MIDCPNIFTY|SENSEX|BANKEX|CRUDEOIL|GOLDM|SILVERM|NATURALGAS|-EQ$|-INDEX$/i.test(cleanBaseSym(symbol));
    }

    function inferMt5Fallback(clean) {
        if (!clean) return { contractSize: 1, pipUnit: 0.01, point: 0.01, digits: 2, minLot: 0.01, lotStep: 0.01 };
        if (clean.includes('XAU') || clean.includes('GOLD')) return { contractSize: 100, pipUnit: 0.01, point: 0.01, digits: 2, minLot: 0.01, lotStep: 0.01 };
        if (clean.includes('XAG') || clean.includes('SILVER')) return { contractSize: 5000, pipUnit: 0.001, point: 0.001, digits: 3, minLot: 0.01, lotStep: 0.01 };
        if (clean.includes('BTC') || clean.includes('ETH') || clean.includes('SOL')) return { contractSize: 1, pipUnit: 0.01, point: 0.01, digits: 2, minLot: 0.01, lotStep: 0.01 };
        if (clean.includes('US30') || clean.includes('NAS') || clean.includes('USTEC') || clean.includes('US500') || clean.includes('SP500') || clean.includes('GER') || clean.includes('DE40') || clean.includes('UK100') || clean.includes('DJ30')) {
            return { contractSize: 1, pipUnit: 1.0, point: 0.1, digits: 1, minLot: 0.01, lotStep: 0.01 };
        }
        if (/^[A-Z]{6}$/.test(clean)) {
            const isJpy = clean.includes('JPY');
            return { contractSize: 100000, pipUnit: isJpy ? 0.01 : 0.0001, point: isJpy ? 0.001 : 0.00001, digits: isJpy ? 3 : 5, minLot: 0.01, lotStep: 0.01 };
        }
        return { contractSize: 1, pipUnit: 0.01, point: 0.01, digits: 2, minLot: 0.01, lotStep: 0.01 };
    }

    function pipUnitFromDigits(digits, fallback = 0.01) {
        const d = Number(digits);
        if (!Number.isFinite(d) || d < 0) return fallback;
        if (d >= 5) return 0.0001;
        if (d === 3) return 0.01;
        if (d === 0) return 1;
        return Math.pow(10, -Math.min(4, Math.max(1, d)));
    }

    function lotPrecision(step) {
        const s = String(step > 0 ? step : 0.01);
        if (s.includes('e-')) return Math.min(6, Math.max(0, Number(s.split('e-')[1]) || 2));
        return s.includes('.') ? Math.min(6, s.split('.')[1].length) : 0;
    }

    function roundToLotStep(qty, minLot = 0.01, lotStep = 0.01, maxLot = 0) {
        const minL = Math.max(0.0001, num(minLot, 0.01));
        const step = Math.max(0.0001, num(lotStep, minL));
        const raw = Math.max(minL, num(qty, minL));
        const steps = Math.round((raw - minL) / step);
        let out = minL + Math.max(0, steps) * step;
        if (maxLot > 0 && out > maxLot) out = maxLot;
        const p = lotPrecision(step);
        return Number(out.toFixed(p));
    }

    function fmtNum(v, maxDec = 2) {
        const n = num(v, 0);
        return Number.isInteger(n) ? String(n) : n.toFixed(maxDec).replace(/\.?0+$/, '');
    }

    function resolveBrokerDefaults(symbol, ctx = {}) {
        const rawSym = String(symbol || '').trim();
        const clean = cleanBaseSym(rawSym);
        const pref = extractPrefix(rawSym);
        const acc = ctx.account || null;
        const mt5Spec = ctx.mt5Spec || null;
        const mt5Info = ctx.mt5Info || null;
        const fyersSpec = ctx.fyersSpec || null;
        const paperSpec = ctx.paperSpec || null;
        const quote = ctx.liveQuote || null;

        const accBoundBrk = acc ? String(acc.boundBrokerKey || '').toLowerCase() : '';
        const isExplicitMt5 = accBoundBrk === 'mt5' || Boolean(acc && acc.boundServer && !String(acc.boundServer).toUpperCase().includes('FYERS') && !isFyersSymbol(rawSym, null, null));
        const isFyers = !mt5Spec && !mt5Info && !isExplicitMt5 && isFyersSymbol(rawSym, fyersSpec, acc);
        let broker = isFyers ? 'fyers' : ((isExplicitMt5 || mt5Spec || mt5Info || (pref && pref !== 'PAPER' && pref !== 'FYERS')) ? 'mt5' : 'paper');
        if (accBoundBrk === 'mt5') broker = 'mt5';

        let brokerLabel = 'PAPER';
        if (isFyers) brokerLabel = 'FYERS';
        else if (pref && pref !== 'PAPER' && pref !== 'MT5') brokerLabel = pref;
        else if (acc && acc.boundServer) brokerLabel = String(acc.boundServer).replace(/^mt5@/i, '').split('-')[0].toUpperCase();
        else if (broker === 'mt5') brokerLabel = 'MT5';

        let contractSize = 1;
        let minLot = 0.01;
        let lotStep = 0.01;
        let maxLot = 100;
        let digits = 2;
        let point = 0.01;
        let pipUnit = 0.01;
        let leverage = Math.max(1, num(acc && acc.leverage, 100));
        let currency = (acc && acc.currency) ? String(acc.currency).toUpperCase() : (isFyers ? 'INR' : 'USD');
        let lotUnitLabel = isFyers ? 'qty' : 'lots';
        let source = 'inferred';

        if (isFyers) {
            currency = 'INR';
            const exch = String((fyersSpec && fyersSpec.exchange) || pref || (clean.includes('SENSEX') || clean.includes('BANKEX') ? 'BSE' : (/(CRUDEOIL|GOLDM|SILVERM|NATURALGAS)/.test(clean) ? 'MCX' : 'NSE'))).toUpperCase();
            const isMcx = exch === 'MCX';
            const tick = num(fyersSpec && (fyersSpec.tick_size || fyersSpec.point), 0.05) || 0.05;
            const rawMinLot = Math.max(1, Math.round(num(fyersSpec && (fyersSpec.min_lot || fyersSpec.lot_size), 1)));
            const qtyMult = Math.max(1, num(fyersSpec && (fyersSpec.qty_multiplier || fyersSpec.qty_mul), 1));
            minLot = rawMinLot;
            lotStep = Math.max(1, Math.round(num(fyersSpec && fyersSpec.lot_step, rawMinLot)));
            maxLot = Math.max(minLot, num(fyersSpec && fyersSpec.qty_freeze, 100000) || 100000);
            // NSE/BSE Equity & F&O quote price per 1 share/unit, so P&L = diff * qty * 1 (minLot carries lot size like 75)
            // MCX quotes per barrel/unit with qty_multiplier (e.g. CRUDEOIL 100), so P&L = diff * qty * qtyMult
            contractSize = isMcx && qtyMult > 1 ? qtyMult : 1;
            lotUnitLabel = isMcx ? 'lots' : 'qty';
            point = tick;
            pipUnit = tick;
            digits = num(fyersSpec && fyersSpec.digits, 2);
            leverage = Math.max(1, num(fyersSpec && fyersSpec.leverage, num(acc && acc.leverage, 1)));
            source = fyersSpec ? 'fyers_spec' : 'inferred';
        } else {
            const fb = inferMt5Fallback(clean);
            contractSize = fb.contractSize;
            minLot = fb.minLot;
            lotStep = fb.lotStep;
            digits = fb.digits;
            point = fb.point;
            pipUnit = fb.pipUnit;
            const mCs = num((mt5Spec && mt5Spec.contract_size) || (mt5Info && (mt5Info.trade_contract_size || mt5Info.contract_size)), 0);
            if (mCs > 0) { contractSize = mCs; source = 'mt5_spec'; }
            const mMin = num((mt5Spec && mt5Spec.min_lot) || (mt5Info && (mt5Info.volume_min || mt5Info.min_lot)), 0);
            if (mMin > 0) { minLot = mMin; source = source === 'inferred' ? 'mt5_spec' : source; }
            const mStep = num((mt5Spec && mt5Spec.lot_step) || (mt5Info && (mt5Info.volume_step || mt5Info.lot_step)), 0);
            if (mStep > 0) lotStep = mStep;
            const mMax = num((mt5Spec && mt5Spec.max_lot) || (mt5Info && (mt5Info.volume_max || mt5Info.max_lot)), 0);
            if (mMax > 0) maxLot = mMax;
            const mDig = (mt5Spec && mt5Spec.digits != null) ? mt5Spec.digits : (mt5Info && mt5Info.digits != null ? mt5Info.digits : null);
            if (mDig != null && Number.isFinite(Number(mDig))) {
                digits = Number(mDig);
                pipUnit = pipUnitFromDigits(digits, fb.pipUnit);
            }
            const mPt = num((mt5Spec && mt5Spec.point) || (mt5Info && mt5Info.point), 0);
            if (mPt > 0) point = mPt;
            if (paperSpec) {
                if (source === 'inferred' && num(paperSpec.contractSize, 0) > 0) { contractSize = num(paperSpec.contractSize, contractSize); source = 'paper_spec'; }
                if (num(paperSpec.minLot, 0) > 0 && !mMin) minLot = num(paperSpec.minLot, minLot);
                if (num(paperSpec.lotStep, 0) > 0 && !mStep) lotStep = num(paperSpec.lotStep, lotStep);
                if (num(paperSpec.leverage, 0) > 0) leverage = Math.max(1, num(paperSpec.leverage, leverage));
            }
            if (currency !== 'INR') currency = 'USD';
        }

        const commissionPerLot = Math.max(0, num((acc && acc.commissionPerLot) ?? (paperSpec && paperSpec.commissionPerLot), 0));
        const slippagePips = Math.max(0, num((acc && acc.slippagePips) ?? (paperSpec && paperSpec.slippagePips), 0));
        const swapPerLotPerDay = num((acc && acc.swapPerLotPerDay) ?? (paperSpec && paperSpec.swapPerLotPerDay), 0);
        const swapTzOffsetSec = num(acc && acc.tzOffsetSec, 0);
        const bid = num(quote && (quote.bid ?? quote.bp), 0);
        const ask = num(quote && (quote.ask ?? quote.ap), 0);
        const liveSpreadPts = (bid > 0 && ask > bid) ? (ask - bid) : 0;
        const accSpreadPips = Math.max(0, num((acc && acc.spreadPips) ?? (paperSpec && paperSpec.spreadPips), 0));
        const spreadPips = accSpreadPips > 0
            ? accSpreadPips
            : (liveSpreadPts > 0 && pipUnit > 0 ? Number((liveSpreadPts / pipUnit).toFixed(1)) : 0);
        const spreadPts = spreadPips > 0 ? spreadPips * pipUnit : 0;
        const curSym = currency === 'INR' ? '₹' : '$';
        const defaultLots = minLot;
        const sizeChip = isFyers
            ? (minLot > 1 ? `Lot ${fmtNum(minLot)}` : `Qty ${fmtNum(minLot)}`)
            : `${fmtNum(contractSize)}/lot`;
        const parts = [brokerLabel, sizeChip, isFyers && lotStep > 1 ? `Step ${fmtNum(lotStep)}` : `Min ${fmtNum(minLot, 4)}`];
        if (!isFyers || leverage > 1) parts.push(`1:${Math.round(leverage)}`);
        parts.push(currency);
        return {
            symbol: clean,
            rawSymbol: rawSym,
            broker,
            brokerLabel,
            currency,
            curSym,
            contractSize,
            minLot,
            lotStep,
            maxLot,
            defaultLots,
            lotUnitLabel,
            digits,
            point,
            pipUnit,
            leverage,
            commissionPerLot,
            spreadPips,
            slippagePips,
            swapPerLotPerDay,
            swapTzOffsetSec,
            spreadPts,
            liveSpreadPips: liveSpreadPts > 0 && pipUnit > 0 ? Number((liveSpreadPts / pipUnit).toFixed(1)) : 0,
            source,
            summaryText: parts.join(' · '),
        };
    }

    function resolveFromWindow(symbol, account = null) {
        const clean = cleanBaseSym(symbol);
        const mt5 = root.MT5API;
        const fss = root.FyersSymbolSpec;
        const pt = root.PaperTrading;
        let mt5Spec = null, mt5Info = null, fyersSpec = null, paperSpec = null, quote = null, effAcc = account;
        try { mt5Spec = (mt5 && typeof mt5.getSymbolSpec === 'function') ? mt5.getSymbolSpec(symbol) : null; } catch (_) {}
        try { mt5Info = (mt5 && typeof mt5.getSymbolInfo === 'function') ? mt5.getSymbolInfo(clean) : null; } catch (_) {}
        const explicitMt5 = Boolean(account && (String(account.boundBrokerKey || '').toLowerCase() === 'mt5' || (account.boundServer && !/fyers/i.test(String(account.boundServer)))));
        try { fyersSpec = (!explicitMt5 && fss && typeof fss.getCachedOnly === 'function') ? fss.getCachedOnly(symbol) : null; } catch (_) {}
        try { paperSpec = (pt && typeof pt.getSymbolSpec === 'function') ? pt.getSymbolSpec(symbol, account && account.id) : null; } catch (_) {}
        try { quote = (root._liveQuotesBySymbol && (root._liveQuotesBySymbol[symbol] || root._liveQuotesBySymbol[clean])) || null; } catch (_) {}
        if (!effAcc && mt5) {
            try { effAcc = (typeof mt5.getActiveAccount === 'function' ? mt5.getActiveAccount() : null) || null; } catch (_) {}
        }
        return resolveBrokerDefaults(symbol, { mt5Spec, mt5Info, fyersSpec, paperSpec, account: effAcc, liveQuote: quote });
    }

    const api = {
        cleanBaseSym,
        isFyersSymbol,
        roundToLotStep,
        lotPrecision,
        resolveBrokerDefaults,
        resolveFromWindow,
    };
    if (root) root.TVBrokerDefaults = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
