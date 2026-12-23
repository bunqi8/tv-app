/**
 * FYERS History, Contract Multiplier & Lot/Quantity Reconciliation Helpers
 * ---------------------------------------------------------------------------
 * Modular helper module extracted from fyers_account_stream.js / broker_panel.js:
 *  1) IST FY key/date helpers & cached FY row counting.
 *  2) Manifest reconciliation & healing for stale cached HTTP 200 zero counts.
 *  3) Official MCX contract multiplier (qtyMulti_com) table & lot/unit breakdown:
 *     - FYERS /positions, /orders, /order-history, and /tradebook return MCX in LOTS
 *       (with /tradebook tradeValue unscaled = lots * price), while /trade-history
 *       returns total contract UNITS (lots * qtyMulti_com) and full value.
 *     - Normalizes MCX /tradebook fills cleanly to units + true turnover and
 *       renders both Total Qty, Lots Used, and Per-Lot Size across all tables.
 */
(function (global) {
    'use strict';

    // Verified against https://public.fyers.in/sym_details/MCX_COM_sym_master.json (qtyMultiplier)
    const MCX_QTY_MULTIPLIERS = {
        ALUMINI: 1000,
        ALUMINIUM: 5000,
        CARDAMOM: 100,
        COPPER: 2500,
        COTTON: 25,
        COTTONOIL: 500,
        CRUDEOILM: 10,
        CRUDEOIL: 100,
        ELECDMBL: 50,
        GOLDGUINEA: 1,
        GOLDPETAL: 1,
        GOLDTEN: 1,
        GOLDM: 10,
        GOLD: 100,
        KAPAS: 200,
        LEADMINI: 1000,
        LEAD: 5000,
        MCXBULLDEX: 30,
        MCXMETLDEX: 40,
        MENTHAOIL: 360,
        NATGASMINI: 250,
        NATURALGAS: 1250,
        NICKEL: 250,
        SILVER100: 10,
        SILVERMIC: 1,
        SILVERM: 5,
        SILVER: 30,
        STEELREBAR: 5,
        SUNOIL: 500,
        ZINCMINI: 1000,
        ZINC: 5000
    };
    const MCX_ROOTS_DESC = Object.keys(MCX_QTY_MULTIPLIERS).sort((a, b) => b.length - a.length);

    function escHtmlSafe(v) {
        return String(v == null ? '' : v)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function fmtNumSafe(val, dec = 0) {
        const n = Number(val);
        if (!Number.isFinite(n)) return '0';
        const d = Math.max(0, Number(dec) || 0);
        const rounded = d === 0 ? Math.round(n) : Number(n.toFixed(d));
        return rounded.toLocaleString('en-IN', {
            minimumFractionDigits: d,
            maximumFractionDigits: d
        });
    }

    function fmtQtyNum(val, maxDec = 2) {
        const n = Number(val);
        if (!Number.isFinite(n)) return '0';
        if (Math.abs(n - Math.round(n)) < 1e-6) return Math.round(n).toLocaleString('en-IN');
        return Number(n.toFixed(maxDec)).toLocaleString('en-IN', { maximumFractionDigits: maxDec });
    }

    function roundUnits(n) {
        return Math.round((Number(n) || 0) * 10000) / 10000;
    }

    function normalizeIstDayStr(val) {
        if (!val) return '';
        if (typeof val === 'string') {
            const s = val.trim();
            if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
            const ms = Date.parse(s);
            if (Number.isFinite(ms) && ms > 0) return new Date(ms + 19800000).toISOString().slice(0, 10);
            return '';
        }
        const n = Number(val);
        if (Number.isFinite(n) && n > 0) {
            const ms = n < 1e12 ? n * 1000 : n;
            return new Date(ms + 19800000).toISOString().slice(0, 10);
        }
        return '';
    }

    function currentFyKeyIst() {
        const d = new Date(Date.now() + 19800000);
        const y = d.getUTCFullYear();
        const m = d.getUTCMonth() + 1;
        const sy = m >= 4 ? y : (y - 1);
        return `FY${sy}-${sy + 1}`;
    }

    function normalizeFyKey(fk) {
        const m = /^(?:FY)?(\d{4})-(\d{4})$/i.exec(String(fk || '').trim());
        return m ? `FY${m[1]}-${m[2]}` : String(fk || '').trim();
    }

    function fyKeyForDateStr(dateStr) {
        const m = /^(\d{4})-(\d{2})-\d{2}/.exec(String(dateStr || '').trim());
        if (!m) return currentFyKeyIst();
        const y = Number(m[1]);
        const mo = Number(m[2]);
        const sy = mo >= 4 ? y : (y - 1);
        return `FY${sy}-${sy + 1}`;
    }

    function fyBoundsFromKey(fk) {
        const m = /^(?:FY)?(\d{4})-(\d{4})$/i.exec(String(fk || '').trim());
        if (!m) return { fyKey: fk, fromDate: '', toDate: '' };
        return { fyKey: `FY${m[1]}-${m[2]}`, fromDate: `${m[1]}-04-01`, toDate: `${m[2]}-03-31` };
    }

    function extractMcxRootSymbol(symbol = '') {
        const u = String(symbol || '').toUpperCase().trim();
        if (!u) return '';
        const bare = u.includes(':') ? u.split(':').pop() : u;
        for (let i = 0; i < MCX_ROOTS_DESC.length; i++) {
            const r = MCX_ROOTS_DESC[i];
            if (bare === r || bare.startsWith(r)) {
                const rest = bare.slice(r.length);
                if (!rest || /^\d/.test(rest)) return r;
            }
        }
        return bare.replace(/\d{2}(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC).*$/i, '');
    }

    function isMcxSymbolOrRow(symbolOrRow, rowObj = null) {
        const sym = typeof symbolOrRow === 'string'
            ? symbolOrRow
            : String((symbolOrRow && symbolOrRow.symbol) || (rowObj && rowObj.symbol) || '');
        const obj = (symbolOrRow && typeof symbolOrRow === 'object') ? symbolOrRow : rowObj;
        const uSym = sym.toUpperCase().trim();
        if (uSym.startsWith('MCX:')) return true;
        if (obj && (Number(obj.exchange || 0) === 11 || Number(obj.segment || 0) === 20)) return true;
        if (obj && String(obj.exchangeName || '').toUpperCase() === 'MCX') return true;
        return false;
    }

    function buildPositionMultiplierMap(positions = []) {
        const multBySym = new Map();
        if (positions instanceof Map) return positions;
        for (const p of (positions || [])) {
            if (!p || !p.symbol) continue;
            const m = Number(p.qtyMulti_com || p.lotSize || p.perLotSize || 1);
            if (m > 1) {
                const u = String(p.symbol).toUpperCase().trim();
                const bare = u.includes(':') ? u.split(':').pop() : u;
                multBySym.set(u, m);
                multBySym.set(bare, m);
            }
        }
        return multBySym;
    }

    function getFyersContractMultiplier(symbolOrRow, positionsOrMap = null) {
        const row = (symbolOrRow && typeof symbolOrRow === 'object') ? symbolOrRow : null;
        const sym = typeof symbolOrRow === 'string' ? symbolOrRow : String((row && row.symbol) || '');
        if (row) {
            const explicit = Number(row._qtyMultiApplied || row.perLotSize || row.qtyMulti_com || row.lotSize || row.minLotSize || 0);
            if (explicit > 1) return explicit;
            if (Array.isArray(row.legs) && row.legs.length) {
                for (let i = 0; i < row.legs.length; i++) {
                    const lm = getFyersContractMultiplier(row.legs[i], positionsOrMap);
                    if (lm > 1) return lm;
                }
            }
            if (row.ref) {
                const rm = getFyersContractMultiplier(row.ref, positionsOrMap);
                if (rm > 1) return rm;
            }
        }
        if (sym && positionsOrMap) {
            const map = buildPositionMultiplierMap(positionsOrMap);
            const u = sym.toUpperCase().trim();
            const bare = u.includes(':') ? u.split(':').pop() : u;
            const hit = map.get(u) || map.get(bare);
            if (hit > 1) return hit;
        }
        if (isMcxSymbolOrRow(sym, row)) {
            const root = extractMcxRootSymbol(sym);
            if (root && MCX_QTY_MULTIPLIERS[root] > 1) return MCX_QTY_MULTIPLIERS[root];
        }
        if (sym && global.FyersSymbolSpec && typeof global.FyersSymbolSpec.getCachedOnly === 'function') {
            const spec = global.FyersSymbolSpec.getCachedOnly(sym);
            if (spec && Number(spec.qty_multiplier) > 1) return Number(spec.qty_multiplier);
        }
        return 1;
    }

    function getExactContractMinLot(symbolOrRow, qtyToCheck = 0) {
        const sym = typeof symbolOrRow === 'string'
            ? symbolOrRow
            : String((symbolOrRow && symbolOrRow.symbol) || '');
        if (!sym || !global.FyersSymbolSpec || typeof global.FyersSymbolSpec.getCachedOnly !== 'function') return 1;
        const spec = global.FyersSymbolSpec.getCachedOnly(sym);
        const ml = Number((spec && (spec.min_lot || spec.lot_step)) || 1);
        if (!(ml > 1)) return 1;
        if (Number(spec.qty_multiplier || 1) > 1) return 1;
        const q = Math.abs(Number(qtyToCheck || 0));
        if (q > 0 && (q % ml) !== 0) return 1;
        return ml;
    }

    function normalizeTradebookUnits(t, positionsOrMap = null) {
        if (!t || typeof t !== 'object') return t;
        const px = Number(t.tradePrice ?? t.price ?? t.close_price ?? 0);
        const mult = getFyersContractMultiplier(t, positionsOrMap);
        let q = Number(t.tradedQty ?? t.volume ?? t.lots ?? 0);
        let tv = Number(t.tradeValue ?? 0);

        if (mult > 1) {
            if (t._qtyMultiApplied && Number(t._qtyMultiApplied) > 1) {
                const curMult = Number(t._qtyMultiApplied);
                const lotsCnt = t.lotsCount != null ? Number(t.lotsCount) : roundUnits(q / curMult);
                t.lotsCount = lotsCnt;
                t.lotSize = curMult;
                t.perLotSize = curMult;
                t.qtyMulti_com = curMult;
                t.unitsQty = q;
                if (!(tv > 0) && q > 0 && px > 0) t.tradeValue = Math.round(q * px * 100) / 100;
                return t;
            }
            // /tradebook returns lots (e.g. 1) & unscaled tradeValue (1 * 718 = 718)
            if (q > 0 && (px === 0 || tv === 0 || Math.abs(tv - (q * px)) <= Math.max(1, px * 0.05))) {
                const rawLots = q;
                const scaledQty = roundUnits(rawLots * mult);
                const scaledVal = Math.round((tv > 0 ? tv * mult : scaledQty * px) * 100) / 100;
                t.rawLots = rawLots;
                t.lotsCount = rawLots;
                t.lotSize = mult;
                t.perLotSize = mult;
                t.qtyMulti_com = mult;
                t.tradedQty = scaledQty;
                t.unitsQty = scaledQty;
                t.lots = scaledQty;
                t.volume = scaledQty;
                t.tradeValue = scaledVal;
                t._qtyMultiApplied = mult;
                t._tradebookScaled = true;
                return t;
            }
            // Already in contract units (e.g. tv ≈ q * px where q already multiplied)
            t.lotSize = mult;
            t.perLotSize = mult;
            t.qtyMulti_com = mult;
            t.unitsQty = q;
            t.lotsCount = roundUnits(q / mult);
            t._qtyMultiApplied = mult;
            return t;
        }
        t.lotSize = Number(t.lotSize || 1) || 1;
        t.perLotSize = t.lotSize;
        t.unitsQty = q;
        t.lotsCount = t.lotSize > 1 ? roundUnits(q / t.lotSize) : q;
        return t;
    }

    function reconcileTradesWithPositions(trades = [], positions = []) {
        if (!Array.isArray(trades) || !trades.length) return trades;
        const map = buildPositionMultiplierMap(positions);
        for (let i = 0; i < trades.length; i++) {
            normalizeTradebookUnits(trades[i], map);
        }
        return trades;
    }

    function resolveFyersQtyBreakdown(item, positionsOrMap = null, kind = 'trade', qtyOverride = null) {
        if (!item || typeof item !== 'object') {
            const q0 = Number(qtyOverride || 0);
            return { perLotSize: 1, lotsUsed: q0, totalQty: q0, hasBreakdown: false };
        }
        const perLot = getFyersContractMultiplier(item, positionsOrMap);
        if (kind === 'position') {
            const rawNet = Number(item.netQty ?? item.qty ?? 0);
            const rawBuy = Number(item.buyQty || 0);
            const rawSell = Number(item.sellQty || 0);
            if (perLot > 1) {
                return {
                    perLotSize: perLot,
                    lotsUsed: Math.abs(rawNet),
                    netLots: rawNet,
                    buyLots: rawBuy,
                    sellLots: rawSell,
                    totalQty: roundUnits(rawNet * perLot),
                    buyUnits: roundUnits(rawBuy * perLot),
                    sellUnits: roundUnits(rawSell * perLot),
                    hasBreakdown: true
                };
            }
            return {
                perLotSize: 1,
                lotsUsed: Math.abs(rawNet),
                netLots: rawNet,
                buyLots: rawBuy,
                sellLots: rawSell,
                totalQty: rawNet,
                buyUnits: rawBuy,
                sellUnits: rawSell,
                hasBreakdown: false
            };
        }
        if (kind === 'order') {
            const rawQty = Number(item.qty || 0);
            const rawFill = Number((item.tradedQty != null && item.tradedQty !== '') ? item.tradedQty : (item.filledQty != null ? item.filledQty : 0));
            const rawRem = Number(item.remainingQuantity !== undefined ? item.remainingQuantity : Math.max(0, rawQty - rawFill));
            if (perLot > 1) {
                return {
                    perLotSize: perLot,
                    lotsUsed: rawQty,
                    filledLots: rawFill,
                    remLots: rawRem,
                    totalQty: roundUnits(rawQty * perLot),
                    filledUnits: roundUnits(rawFill * perLot),
                    remUnits: roundUnits(rawRem * perLot),
                    hasBreakdown: true
                };
            }
            return {
                perLotSize: 1,
                lotsUsed: rawQty,
                filledLots: rawFill,
                remLots: rawRem,
                totalQty: rawQty,
                filledUnits: rawFill,
                remUnits: rawRem,
                hasBreakdown: false
            };
        }

        const qRaw = qtyOverride != null
            ? Number(qtyOverride)
            : Number(item.tradedQty ?? item.lots ?? item.volume ?? 0);
        const px = Number(item.tradePrice ?? item.price ?? item.close_price ?? 0);
        const tv = Number(item.tradeValue || 0);
        if (perLot > 1) {
            const looksUnscaled = !item._qtyMultiApplied && qRaw > 0 && px > 0 && tv > 0 && Math.abs(tv - (qRaw * px)) <= Math.max(1, px * 0.05) && isMcxSymbolOrRow(item);
            if (looksUnscaled) {
                return {
                    perLotSize: perLot,
                    lotsUsed: qRaw,
                    totalQty: roundUnits(qRaw * perLot),
                    hasBreakdown: qRaw > 0
                };
            }
            const lotsUsed = item.lotsCount != null && Number(item.lotsCount) > 0 && qtyOverride == null
                ? Number(item.lotsCount)
                : roundUnits(qRaw / perLot);
            return {
                perLotSize: perLot,
                lotsUsed,
                totalQty: qRaw,
                hasBreakdown: qRaw > 0
            };
        }
        const fnoMinLot = getExactContractMinLot(item, qRaw);
        if (fnoMinLot > 1 && qRaw > 0) {
            return {
                perLotSize: fnoMinLot,
                lotsUsed: roundUnits(qRaw / fnoMinLot),
                totalQty: qRaw,
                hasBreakdown: true
            };
        }
        return {
            perLotSize: 1,
            lotsUsed: qRaw,
            totalQty: qRaw,
            hasBreakdown: false
        };
    }

    function formatLotMultLabel(lotsUsed, perLotSize) {
        const lStr = fmtQtyNum(lotsUsed, 2);
        const unitWord = Math.abs(Number(lotsUsed || 0) - 1) < 1e-6 ? 'lot' : 'lots';
        return `${lStr} ${unitWord} × ${fmtQtyNum(perLotSize, 0)}`;
    }

    function formatQtyInline(item, positions = null, qtyDec = 0, isFyers = true, kind = 'trade') {
        const b = isFyers
            ? resolveFyersQtyBreakdown(item, positions, kind)
            : { totalQty: Number((item && (item.lots ?? item.tradedQty ?? item.volume)) || 0), hasBreakdown: false };
        const qTxt = fmtNumSafe(b.totalQty, qtyDec);
        if (!b.hasBreakdown) return qTxt;
        return `${qTxt} (${formatLotMultLabel(b.lotsUsed, b.perLotSize)})`;
    }

    function formatQtyCell({ item, totalQtyOverride = null, extraTotalLots = 0, positions = null, qtyDec = 0, theme = {}, isFyers = true } = {}) {
        const fallbackQty = totalQtyOverride != null ? Number(totalQtyOverride) : Number((item && (item.lots ?? item.tradedQty ?? item.volume)) || 0);
        if (!isFyers) {
            const baseTxt = fmtNumSafe(fallbackQty, qtyDec);
            return extraTotalLots > fallbackQty
                ? `${baseTxt}<span style="color:${escHtmlSafe(theme.muted || '#64748b')};font-size:10.5px;"> / ${fmtNumSafe(extraTotalLots, qtyDec)}</span>`
                : baseTxt;
        }
        const b = resolveFyersQtyBreakdown(item, positions, 'trade', totalQtyOverride);
        const qTxt = fmtNumSafe(b.totalQty, qtyDec);
        const muted = escHtmlSafe(theme.muted || '#64748b');
        const extraHtml = extraTotalLots > b.totalQty
            ? `<span style="color:${muted};font-size:10.5px;"> / ${fmtNumSafe(extraTotalLots, qtyDec)}</span>`
            : '';
        if (!b.hasBreakdown) return `${qTxt}${extraHtml}`;
        const lotLbl = formatLotMultLabel(b.lotsUsed, b.perLotSize);
        return `<span style="display:inline-flex;flex-direction:column;vertical-align:top;line-height:1.25;" title="${escHtmlSafe(`${lotLbl} = ${qTxt} qty`)}"><span><strong>${qTxt}</strong> <span style="font-size:10px;color:${muted};font-weight:500;">qty</span>${extraHtml}</span><span class="tv-bp-hist-submeta" style="color:${muted};">${escHtmlSafe(lotLbl)}</span></span>`;
    }

    function formatSideQtyCell(item, positions = null, qtyDec = 0, theme = {}, isFyers = true) {
        const sideTxt = escHtmlSafe((item && item.type) || 'TRADE');
        const muted = escHtmlSafe(theme.muted || '#64748b');
        if (!isFyers) {
            return `${sideTxt} ${fmtNumSafe(item && item.lots, qtyDec)}`;
        }
        const b = resolveFyersQtyBreakdown(item, positions, 'trade');
        const qTxt = fmtNumSafe(b.totalQty, qtyDec);
        if (!b.hasBreakdown) return `${sideTxt} ${qTxt}`;
        const lotLbl = formatLotMultLabel(b.lotsUsed, b.perLotSize);
        return `<span style="display:inline-flex;flex-direction:column;vertical-align:top;line-height:1.25;" title="${escHtmlSafe(`${lotLbl} = ${qTxt} qty`)}"><span>${sideTxt} ${qTxt}</span><span class="tv-bp-hist-submeta" style="color:${muted};font-weight:500;">${escHtmlSafe(lotLbl)}</span></span>`;
    }

    function formatPositionQtyCell(pos, theme = {}) {
        const b = resolveFyersQtyBreakdown(pos, null, 'position');
        const muted = escHtmlSafe(theme.muted || '#64748b');
        if (!b.hasBreakdown) {
            return `<strong>${escHtmlSafe(pos && pos.netQty)}</strong> <span style="color:${muted};font-size:10.5px;">(${escHtmlSafe(pos && pos.buyQty)}B/${escHtmlSafe(pos && pos.sellQty)}S)</span>`;
        }
        const netU = fmtQtyNum(b.totalQty);
        const buyU = fmtQtyNum(b.buyUnits);
        const sellU = fmtQtyNum(b.sellUnits);
        const netL = fmtQtyNum(b.netLots);
        const buyL = fmtQtyNum(b.buyLots);
        const sellL = fmtQtyNum(b.sellLots);
        const multTxt = fmtQtyNum(b.perLotSize, 0);
        const lotWord = Math.abs(Number(b.netLots || 0)) === 1 ? 'lot' : 'lots';
        const tip = `${netL} ${lotWord} × ${multTxt}/lot = ${netU} qty (${buyL}B/${sellL}S lots · ${buyU}B/${sellU}S qty)`;
        return `<span style="display:inline-flex;flex-direction:column;vertical-align:top;line-height:1.25;" title="${escHtmlSafe(tip)}"><span><strong>${netU}</strong> <span style="font-size:10px;color:${muted};">qty</span> <span style="color:${muted};font-size:10.5px;">(${buyU}B/${sellU}S)</span></span><span class="tv-bp-hist-submeta" style="color:${muted};">${escHtmlSafe(`${netL} ${lotWord} (${buyL}B/${sellL}S) · ×${multTxt}/lot`)}</span></span>`;
    }

    function formatOrderQtyCell(order, positions = null, theme = {}, variant = 'live') {
        const b = resolveFyersQtyBreakdown(order, positions, 'order');
        const muted = escHtmlSafe(theme.muted || '#64748b');
        if (!b.hasBreakdown) {
            if (variant === 'hist') {
                return `<strong>${escHtmlSafe(b.filledUnits)}</strong> / ${escHtmlSafe(b.totalQty)}`;
            }
            return `<strong>${escHtmlSafe(b.totalQty)}</strong> <span style="color:${muted};font-size:10.5px;">(${escHtmlSafe(b.filledUnits)}/${escHtmlSafe(b.remUnits)})</span>`;
        }
        const uTot = fmtQtyNum(b.totalQty);
        const uFill = fmtQtyNum(b.filledUnits);
        const uRem = fmtQtyNum(b.remUnits);
        const lTot = fmtQtyNum(b.lotsUsed);
        const lFill = fmtQtyNum(b.filledLots);
        const lRem = fmtQtyNum(b.remLots);
        const multTxt = fmtQtyNum(b.perLotSize, 0);
        if (variant === 'hist') {
            return `<span style="display:inline-flex;flex-direction:column;vertical-align:top;line-height:1.25;" title="${escHtmlSafe(`${lFill}/${lTot} lots × ${multTxt} = ${uFill}/${uTot} qty`)}"><span><strong>${uFill}</strong> / ${uTot} <span style="font-size:10px;color:${muted};">qty</span></span><span class="tv-bp-hist-submeta" style="color:${muted};">${escHtmlSafe(`${lFill} / ${lTot} lot × ${multTxt}`)}</span></span>`;
        }
        return `<span style="display:inline-flex;flex-direction:column;vertical-align:top;line-height:1.25;" title="${escHtmlSafe(`${lTot} lot × ${multTxt} = ${uTot} qty (${lFill} filled / ${lRem} rem lots)`)}"><span><strong>${uTot}</strong> <span style="font-size:10px;color:${muted};">qty</span> <span style="color:${muted};font-size:10.5px;">(${uFill}/${uRem})</span></span><span class="tv-bp-hist-submeta" style="color:${muted};">${escHtmlSafe(`${lTot} lot × ${multTxt} (${lFill}/${lRem})`)}</span></span>`;
    }

    function countCachedRowsForFy(state, fyKey, epName) {
        const nk = normalizeFyKey(fyKey);
        if (!nk || !state) return 0;
        const listMap = {
            trades: state.historyTrades,
            orders: state.historyOrders,
            realised: state.historyRealisedPnl,
            charges: state.historyCharges,
            ledger: state.historyLedger
        };
        const src = listMap[epName];
        if (!Array.isArray(src) || src.length === 0) return 0;
        let count = 0;
        for (let i = 0; i < src.length; i++) {
            const row = src[i];
            if (!row) continue;
            if (epName === 'realised' && row.fyKey) {
                if (normalizeFyKey(row.fyKey) === nk) count++;
                continue;
            }
            const ms = Number(row.updatedAtMs || row.time || row.closeTime || 0);
            const ds = ms > 0
                ? normalizeIstDayStr(ms)
                : normalizeIstDayStr(row.dateStr || row.date || row.orderDateTime || '');
            if (ds && fyKeyForDateStr(ds) === nk) count++;
        }
        return count;
    }

    function reconcileManifestRowCounts(state, syncMeta) {
        const man = syncMeta && syncMeta.syncManifest;
        if (!man || typeof man !== 'object' || !state) return false;
        syncMeta.fyCounts = syncMeta.fyCounts || {};
        let changed = false;
        for (const fk of Object.keys(man)) {
            const nk = normalizeFyKey(fk);
            const fyB = fyBoundsFromKey(nk);
            const fyObj = man[fk];
            if (!fyObj || typeof fyObj !== 'object') continue;
            for (const ep of ['trades', 'orders']) {
                const cell = fyObj[ep];
                if (!cell || cell.status !== 'verified') continue;
                const cachedCnt = countCachedRowsForFy(state, nk, ep);
                const isPartialWindow = Boolean(cell.fromDate && fyB && fyB.fromDate && cell.fromDate > fyB.fromDate);
                if (cachedCnt > Number(cell.rowCount || 0) || (isPartialWindow && cachedCnt > 0 && Number(cell.rowCount || 0) === 0)) {
                    cell.rowCount = Math.max(Number(cell.rowCount || 0), cachedCnt);
                    if (isPartialWindow && fyB && fyB.fromDate) cell.fromDate = fyB.fromDate;
                    changed = true;
                }
            }
            const trCnt = Number((fyObj.trades && fyObj.trades.rowCount) || countCachedRowsForFy(state, nk, 'trades') || 0);
            const orCnt = Number((fyObj.orders && fyObj.orders.rowCount) || countCachedRowsForFy(state, nk, 'orders') || 0);
            if (trCnt + orCnt > Number(syncMeta.fyCounts[nk] || 0)) {
                syncMeta.fyCounts[nk] = trCnt + orCnt;
                changed = true;
            }
        }
        return changed;
    }

    function buildUnifiedExecutionHistory(positions = [], trades = [], historyTrades = [], cleanSymKeyFn = null) {
        const multBySym = buildPositionMultiplierMap(positions);
        const keyOf = (t) => String(t.tradeNumber || t.id || t.ticket || `${t.orderNumber || ''}_${t.time || t.updatedAtMs || ''}`);
        const histMap = new Map();
        const histIdSet = new Set();
        for (const t of (historyTrades || [])) {
            if (!t) continue;
            const key = keyOf(t);
            if (!key) continue;
            histIdSet.add(key);
            const merged = { ...t };
            if (!merged.time) merged.time = Number(merged.closeTime || merged.updatedAtMs || 0);
            if (!merged.closeTime) merged.closeTime = merged.time;
            if (merged.price == null) merged.price = Number(merged.tradePrice || merged.close_price || 0);
            if (merged.volume == null) merged.volume = Number(merged.lots ?? merged.tradedQty ?? 0);
            if (merged.lots == null) merged.lots = merged.volume;
            if (!merged.ticket) merged.ticket = String(merged.tradeNumber || merged.orderNumber || merged.id || '');
            const mult = getFyersContractMultiplier(merged, multBySym);
            if (mult > 1) {
                merged.lotSize = mult;
                merged.perLotSize = mult;
                merged.qtyMulti_com = mult;
                merged.lotsCount = roundUnits(Number(merged.tradedQty ?? merged.lots ?? 0) / mult);
            }
            merged.isExecutionFill = true;
            merged.open_price = 0;
            histMap.set(key, merged);
        }
        for (const t of (trades || [])) {
            if (!t) continue;
            const key = keyOf(t);
            if (!key || histIdSet.has(key)) continue;
            const merged = { ...t };
            if (!merged.time) merged.time = Number(merged.closeTime || merged.updatedAtMs || 0);
            if (!merged.closeTime) merged.closeTime = merged.time;
            if (merged.price == null) merged.price = Number(merged.tradePrice ?? merged.close_price ?? 0);
            normalizeTradebookUnits(merged, multBySym);
            if (merged.volume == null) merged.volume = Number(merged.tradedQty ?? 0);
            if (merged.lots == null) merged.lots = merged.volume;
            if (!merged.ticket) merged.ticket = String(merged.tradeNumber || merged.orderNumber || merged.id || '');
            merged.isExecutionFill = true;
            merged.open_price = 0;
            histMap.set(key, merged);
        }
        return Array.from(histMap.values()).sort((a, b) => Number(b.time || 0) - Number(a.time || 0));
    }

    function openBrokerSymbolChart({ panel, brokerKey, symbol, item = null, snap = null } = {}) {
        const rawSymInput = String(symbol || (item && (item.rawSymbol || item.symbol)) || '').trim();
        if (!rawSymInput) return false;
        const isExecFill = Boolean(item && (item.isExecutionFill || item.tradeNumber || (Number(item.tradedPrice || 0) > 0 && Number(item.time || item.updatedAtMs || 0) > 0)));
        if (isExecFill && panel && typeof panel.jumpChartToTrade === 'function') {
            return panel.jumpChartToTrade(item, false, snap, null);
        }
        const cleanSym = (s) => String(s || '').trim().toUpperCase().split(':').pop();
        const rawFull = String((item && (item.rawSymbol || item.symbol)) || rawSymInput).trim();
        const bareSym = cleanSym(rawFull);
        const isIndianSym = brokerKey === 'fyers' || rawFull.includes(':') || Boolean(global.TradingEngine && typeof global.TradingEngine.getMarketType === 'function' && global.TradingEngine.getMarketType(rawFull) === 'indian');
        const exch = (global.MT5API && typeof global.MT5API.getCleanBrokerExchange === 'function')
            ? global.MT5API.getCleanBrokerExchange(snap ? snap.targetAccount : null)
            : 'MT5';
        const targetSym = rawFull.includes(':')
            ? rawFull
            : (isIndianSym ? `NSE:${bareSym}` : (exch ? `${exch}:${bareSym}` : bareSym));
        if (brokerKey === 'fyers' && global.FyersAPI && typeof global.FyersAPI.ensureSymbolSpec === 'function') {
            global.FyersAPI.ensureSymbolSpec(targetSym, snap && snap.positions).catch(() => {});
        }
        const widget = global.tvWidget;
        const chart = widget && typeof widget.activeChart === 'function' ? widget.activeChart() : null;
        const curFull = String((chart && typeof chart.symbol === 'function') ? chart.symbol() : '').trim();
        const symAlreadyMatches = (isIndianSym || rawFull.includes(':'))
            ? (rawFull && (rawFull.toUpperCase() === curFull.toUpperCase() || cleanSym(rawFull) === cleanSym(curFull)))
            : (bareSym && bareSym === cleanSym(curFull));

        let prevVisRange = null;
        try { if (chart && typeof chart.getVisibleRange === 'function') prevVisRange = chart.getVisibleRange(); } catch (_) {}
        if (global.TVBottomDock && typeof global.TVBottomDock.minimizeForChartJump === 'function') {
            global.TVBottomDock.minimizeForChartJump({ prevSymbol: curFull, prevVisibleRange: prevVisRange });
        }

        const focusTicketOnChart = () => {
            if (!item || !item.ticket || (snap && snap.isInspectingOther)) return;
            const ui = global.TradeUIInstance;
            if (ui && typeof ui.setFocusedOrderTicket === 'function') {
                const n = Number(item.ticket);
                ui.setFocusedOrderTicket(Number.isFinite(n) && String(n) === String(item.ticket) ? n : item.ticket);
            }
            if (panel && typeof panel.setChartHoverTicket === 'function') {
                panel.setChartHoverTicket(String(item.ticket), rawFull, false);
            }
        };

        if (symAlreadyMatches) {
            focusTicketOnChart();
            return true;
        }
        if (chart && typeof chart.setSymbol === 'function') {
            try {
                chart.setSymbol(targetSym, () => focusTicketOnChart());
                return true;
            } catch (_) {}
        }
        if (typeof global.loadSymbol === 'function') {
            try {
                global.loadSymbol(targetSym);
                setTimeout(focusTicketOnChart, 250);
                return true;
            } catch (_) {}
        }
        return false;
    }

    function parseTsMs(raw) {
        if (raw == null || raw === '') return 0;
        const n = Number(raw);
        if (Number.isFinite(n) && n > 0) return n < 1e11 ? Math.floor(n * 1000) : Math.floor(n);
        const p = Date.parse(String(raw));
        return Number.isFinite(p) && p > 0 ? Math.floor(p) : 0;
    }

    function positionToTradeItem(pos, { panel, brokerKey, snap, nowMs } = {}) {
        if (!pos || typeof pos !== 'object') return null;
        const rawSym = String(pos.rawSymbol || pos.symbol || '').trim();
        const rawType = String(pos.type || pos.orderType || '').toUpperCase();
        const isBuy = (rawType.includes('BUY') || rawType === 'LONG') ? true
            : ((rawType.includes('SELL') || rawType === 'SHORT') ? false : (Number(pos.side || 0) > 0 || Number(pos.netQty || 0) > 0));
        const sideTok = isBuy ? 'BUY' : 'SELL';
        const openMs = parseTsMs(pos.open_ts || pos.openTime || pos.ts || pos.time_msc || pos.open_time || pos.time);
        let effNow = Number(nowMs) > 0 ? Number(nowMs) : Date.now();
        if (!(Number(nowMs) > 0)) {
            try {
                if (global.TVBarReplay?.isActive?.()) {
                    const lastSec = Number(global.tvWidget?.activeChart?.()?._chartWidget?.model?.()?.mainSeries?.()?.bars?.()?.last?.()?.value?.[0] || 0);
                    if (lastSec > 0) effNow = lastSec < 1e11 ? lastSec * 1000 : lastSec;
                }
            } catch (_) {}
        }
        const closeMs = openMs > 0 ? Math.max(openMs, effNow) : 0;
        const lots = Math.abs(Number(pos.lots ?? pos.qty ?? pos.volume ?? pos.netQty ?? 0));
        const openPx = Number(pos.open_price || pos.netAvg || pos.buyAvg || pos.sellAvg || pos.avgPrice || pos.price || 0);
        const curPx = Number(pos.current_price || pos.ltp || pos.markPrice || openPx || 0);
        const accId = pos.account_id ? String(pos.account_id) : (snap?.targetAccount ? String(snap.targetAccount.id || '') : '');
        const sl = Number(panel?.getEffectiveTarget?.(pos, 'sl', accId)?.price || pos.sl || 0);
        const tp = Number(panel?.getEffectiveTarget?.(pos, 'tp', accId)?.price || pos.tp || 0);
        const profit = Number(pos.profit ?? pos.unrealized_profit ?? pos.unrealizedPnL ?? pos.pl ?? 0);
        return {
            kind: 'trade', isOpenInventory: true, isPosition: true, symbol: rawSym, rawSymbol: rawSym,
            ticket: pos.ticket ?? pos.id ?? '', type: sideTok, side: sideTok, action: sideTok, direction: isBuy ? 'LONG' : 'SHORT',
            openTime: openMs, closeTime: closeMs, time: openMs, durationMs: openMs > 0 ? Math.max(0, closeMs - openMs) : 0,
            open_price: openPx, close_price: curPx, lots, volume: lots, qty: lots, tradedQty: lots, sl, tp, profit,
            brokerKey: brokerKey || snap?.brokerKey || '', comment: String(pos.comment || ''),
        };
    }

    function bindRowChartNav(slot, { panel, brokerKey, snap } = {}) {
        if (!slot) return;
        slot.querySelectorAll('.tv-bp-sym-chart-btn, .tv-bp-fyers-row').forEach((el) => {
            if (el.classList.contains('tv-bp-sym-chart-btn')) {
                el.onclick = (e) => {
                    if (e) e.stopPropagation();
                    const rowKind = el.getAttribute('data-row-kind') || '';
                    const symAttr = el.getAttribute('data-symbol') || '';
                    const tktAttr = el.getAttribute('data-ticket') || '';
                    if (rowKind === 'pos' && Array.isArray(snap?.positions) && snap.positions.length) {
                        const posList = snap.positions;
                        const pos = (tktAttr ? posList.find((p) => p && String(p.ticket ?? p.id ?? '') === String(tktAttr)) : null)
                            || (symAttr ? posList.find((p) => p && cleanSym(p.symbol || '') === cleanSym(symAttr)) : null);
                        if (pos) {
                            if (panel) panel._renderedPositionRows = posList.slice();
                            const item = positionToTradeItem(pos, { panel, brokerKey, snap });
                            if (item && item.openTime > 0 && typeof panel?.jumpChartToTrade === 'function') {
                                panel.jumpChartToTrade(item, true, snap, null);
                                if (!snap?.isInspectingOther && pos.ticket && global.TradeUIInstance?.setFocusedOrderTicket) {
                                    const n = Number(pos.ticket);
                                    global.TradeUIInstance.setFocusedOrderTicket(Number.isFinite(n) && String(n) === String(pos.ticket) ? n : pos.ticket);
                                }
                                return;
                            }
                            openBrokerSymbolChart({ panel, brokerKey, symbol: symAttr || pos.symbol || '', item: pos, snap });
                            return;
                        }
                    }
                    const hIdx = el.getAttribute('data-hist-idx');
                    const rows = panel && panel._renderedHistoryRows;
                    const item = hIdx != null && Number.isInteger(Number(hIdx)) && Array.isArray(rows)
                        ? rows[Number(hIdx)]
                        : (tktAttr ? { ticket: tktAttr, symbol: symAttr } : null);
                    openBrokerSymbolChart({ panel, brokerKey, symbol: symAttr, item, snap });
                };
            } else if (!el.classList.contains('tv-bp-hist-row') || el.getAttribute('data-row-kind') === 'trade') {
                el.onclick = (e) => {
                    if (e && e.target && e.target.closest && e.target.closest('button, input, a, select')) return;
                    const hIdx = el.getAttribute('data-hist-idx');
                    const rows = panel && panel._renderedHistoryRows;
                    const item = hIdx != null && Number.isInteger(Number(hIdx)) && Array.isArray(rows) ? rows[Number(hIdx)] : null;
                    openBrokerSymbolChart({ panel, brokerKey, symbol: el.getAttribute('data-symbol') || '', item, snap });
                };
            }
        });
        if ((brokerKey === 'fyers' || brokerKey === 'paper') && global.FyersSymbolSpec) {
            if (global.FyersUiSpecs && typeof global.FyersUiSpecs.enrichBrokerPanelSlot === 'function') {
                global.FyersUiSpecs.enrichBrokerPanelSlot(slot, { brokerKey, snap });
            }
            const syms = [];
            [snap && snap.positions, snap && snap.orders, snap && snap.trades, snap && snap.holdings].forEach((arr) => {
                for (const r of (arr || [])) {
                    const isInd = r && r.symbol && (brokerKey === 'fyers' || global.FyersUiSpecs?.isIndianTickerName?.(r.symbol));
                    const alreadyTried = typeof global.FyersSymbolSpec.isAttemptedToday === 'function' && global.FyersSymbolSpec.isAttemptedToday(r.symbol);
                    if (isInd && !alreadyTried && !global.FyersSymbolSpec.getCachedOnly(r.symbol) && !syms.includes(r.symbol)) {
                        syms.push(r.symbol);
                    }
                }
            });
            const list = syms.slice(0, 25);
            if (list.length) {
                const fn = typeof global.FyersSymbolSpec.ensureMultiSymbolSpecs === 'function'
                    ? () => global.FyersSymbolSpec.ensureMultiSymbolSpecs(list, snap && snap.positions)
                    : () => Promise.all(list.map((s) => global.FyersSymbolSpec.ensureSymbolSpec(s, snap && snap.positions)));
                Promise.resolve(fn()).then(() => {
                    const gotNewRealSpec = list.some((s) => Boolean(global.FyersSymbolSpec.getCachedOnly(s)));
                    if (gotNewRealSpec && panel && typeof panel.renderOrPatch === 'function') panel.renderOrPatch(brokerKey, true);
                }).catch(() => {});
            }
        }
    }

    global.TVFyersHistoryReconcile = {
        MCX_QTY_MULTIPLIERS,
        normalizeIstDayStr,
        fyKeyForDateStr,
        normalizeFyKey,
        fyBoundsFromKey,
        extractMcxRootSymbol,
        getFyersContractMultiplier,
        normalizeTradebookUnits,
        reconcileTradesWithPositions,
        resolveFyersQtyBreakdown,
        formatLotMultLabel,
        formatQtyInline,
        formatQtyCell,
        formatSideQtyCell,
        formatPositionQtyCell,
        formatOrderQtyCell,
        countCachedRowsForFy,
        reconcileManifestRowCounts,
        buildUnifiedExecutionHistory,
        openBrokerSymbolChart,
        positionToTradeItem,
        bindRowChartNav
    };
})(typeof window !== 'undefined' ? window : globalThis);
