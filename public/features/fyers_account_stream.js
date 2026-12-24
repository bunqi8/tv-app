/**
 * Fyers Read-Only Account & Order/General WebSocket Stream
 * ---------------------------------------------------------------------------
 * Official FYERS API v3 integration (Read-Only):
 *  - Order/General WebSocket: wss://socket.fyers.in/trade/v3
 *    Browser auth subprotocol per official fyers-web-sdk-v3:
 *      [encodeURIComponent(btoa(`${appId}:${accessToken}`))]
 *    Subscribe payload:
 *      { T: "SUB_ORD", SLIST: ["orders", "trades", "positions", "edis", "pricealerts"], SUB_T: 1 }
 *  - Read-Only REST Snapshot & Fallback:
 *    GET /api/v3/profile, /api/v3/funds, /api/v3/holdings,
 *        /api/v3/positions, /api/v3/orders, /api/v3/tradebook
 *  - Rate-Limit Protection (FYERS Plans & Limits, updated Oct 2026):
 *    Standard Plan:
 *      Data APIs               : 5 req/sec,  50 req/min,   5,000 req/day
 *      Transaction + User Info : 10 req/sec, 200 req/min, 1,00,000 req/day
 *      Data WebSocket          : max 100 symbols across connections
 *    Prime Plan (optional):
 *      Data / Tx APIs          : 10 req/sec, 500 req/min, 5,00,000 req/day
 *      Data WebSocket          : max 5,000 symbols
 *  - STRICTLY READ-ONLY: No order placement, modify, cancel, exit, or convert APIs.
 */
(function (global) {
    'use strict';

    const BASE_API_URL = 'https://api-t1.fyers.in/api/v3';
    const ORDER_WS_URL = 'wss://socket.fyers.in/trade/v3';
    const SUB_LIST = ['orders', 'trades', 'positions', 'edis', 'pricealerts'];
    const RATE_STORAGE_KEY = 'tv_fyers_rate_usage_v1';
    const PLAN_STORAGE_KEY = 'tv_fyers_plan';
    const ACCOUNT_CACHE_DB = 'fyers_account_cache_v1';
    const PROFILE_CACHE_TTL_MS = 24 * 60 * 60 * 1000;   // Profile rarely changes -> 24h cache
    const HOLDINGS_CACHE_TTL_MS = 5 * 60 * 1000;       // Delivery holdings -> 5m cooldown between background syncs
    const HISTORY_INC_COOLDOWN_MS = 2 * 60 * 1000;     // Incremental history check cooldown -> 2m
    const REPORTS_RECHECK_COOLDOWN_MS = 5 * 60 * 1000; // Live FY official P&L/Charges/Ledger cooldown -> 5m
    const HISTORY_MANIFEST_VERSION = 2;
    const HISTORY_ENDPOINTS = ['trades', 'orders', 'realised', 'charges', 'ledger'];

    function isVerified200Array(res) {
        if (!res || res.s !== 'ok') return false;
        if (res.__httpOk === false) return false;
        if (res.__httpStatus != null && (Number(res.__httpStatus) < 200 || Number(res.__httpStatus) >= 300)) return false;
        return Array.isArray(res.data);
    }

    function isClosedFySettledIst(fyKey, todayIst) {
        const b = fyBoundsFromKey(fyKey);
        if (!b || !b.toDate || !todayIst) return false;
        const settledAfter = shiftIstDateStr(b.toDate, 7);
        return Boolean(settledAfter && todayIst > settledAfter);
    }

    // Official FYERS Brokerage & Statutory Charges Table (from assets.fyers.in/Lib/calculators/3.0/brokrage-calc.js)
    const FYERS_ZERO_CTT_MCX = new Set(['COTTON', 'COTTONOIL', 'KAPAS']);
    const FYERS_FEE_PROFILES = {
        EQUITY_INTRADAY_NSE: { brokPct: 0.0003, sttBuy: 0, sttSell: 0.00025, exchBuy: 0.000030699, exchSell: 0.000030699, cmBuy: 0, cmSell: 0, sebi: 0.000001, stampBuy: 0.00003, ipft: 0.000000001, gst: 0.18 },
        EQUITY_DELIVERY_NSE: { brokPct: 0.003, sttBuy: 0.001, sttSell: 0.001, exchBuy: 0.000030699, exchSell: 0.000030699, cmBuy: 0, cmSell: 0, sebi: 0.000001, stampBuy: 0.00015, ipft: 0.000000001, gst: 0.18 },
        EQUITY_FUTURES_NSE:  { brokPct: 0.0003, sttBuy: 0, sttSell: 0.0005, exchBuy: 0.000018299, exchSell: 0.000018299, cmBuy: 0.000005, cmSell: 0.000005, sebi: 0.000001, stampBuy: 0.00002, ipft: 0.000000001, gst: 0.18 },
        EQUITY_OPTIONS_NSE:  { brokPct: 100,    sttBuy: 0, sttSell: 0.0015, exchBuy: 0.000355299, exchSell: 0.000355299, cmBuy: 0.00009, cmSell: 0.00009, sebi: 0.000001, stampBuy: 0.00003, ipft: 0.000000001, gst: 0.18 },
        EQUITY_INTRADAY_BSE: { brokPct: 0.0003, sttBuy: 0, sttSell: 0.00025, exchBuy: 0.0000375, exchSell: 0.0000375, cmBuy: 0, cmSell: 0, sebi: 0.000001, stampBuy: 0.00003, ipft: 0, gst: 0.18 },
        EQUITY_DELIVERY_BSE: { brokPct: 0.003, sttBuy: 0.001, sttSell: 0.001, exchBuy: 0.0000375, exchSell: 0.0000375, cmBuy: 0, cmSell: 0, sebi: 0.000001, stampBuy: 0.00015, ipft: 0, gst: 0.18 },
        EQUITY_FUTURES_BSE:  { brokPct: 0.0003, sttBuy: 0, sttSell: 0.0005, exchBuy: 0, exchSell: 0, cmBuy: 0.000005, cmSell: 0.000005, sebi: 0.000001, stampBuy: 0.00002, ipft: 0, gst: 0.18 },
        EQUITY_OPTIONS_BSE:  { brokPct: 100,    sttBuy: 0, sttSell: 0.0015, exchBuy: 0.00005, exchSell: 0.00005, cmBuy: 0.00009, cmSell: 0.00009, sebi: 0.000001, stampBuy: 0.00003, ipft: 0, gst: 0.18 },
        CD_FUTURES_NSE:      { brokPct: 0.0003, sttBuy: 0, sttSell: 0, exchBuy: 0.0000035, exchSell: 0.0000035, cmBuy: 0.000005, cmSell: 0.000005, sebi: 0.000001, stampBuy: 0.000001, ipft: 0.0000005, gst: 0.18 },
        CD_OPTIONS_NSE:      { brokPct: 100,    sttBuy: 0, sttSell: 0, exchBuy: 0.000311, exchSell: 0.000311, cmBuy: 0.00009, cmSell: 0.00009, sebi: 0.000001, stampBuy: 0.000001, ipft: 0.00002, gst: 0.18 },
        CD_FUTURES_BSE:      { brokPct: 0.0003, sttBuy: 0, sttSell: 0, exchBuy: 0.0000045, exchSell: 0.0000045, cmBuy: 0.000005, cmSell: 0.000005, sebi: 0.000001, stampBuy: 0.000001, ipft: 0, gst: 0.18 },
        CD_OPTIONS_BSE:      { brokPct: 100,    sttBuy: 0, sttSell: 0, exchBuy: 0.00001, exchSell: 0.00001, cmBuy: 0.000005, cmSell: 0.000005, sebi: 0.000001, stampBuy: 0.000001, ipft: 0, gst: 0.18 },
        MCX_FUTURES:         { brokPct: 0.0003, sttBuy: 0, sttSell: 0.0001, exchBuy: 0.000021, exchSell: 0.000021, cmBuy: 0.000018, cmSell: 0.000018, sebi: 0.000001, stampBuy: 0.00002, ipft: 0, gst: 0.18 },
        MCX_OPTIONS:         { brokPct: 100,    sttBuy: 0, sttSell: 0.0005, exchBuy: 0.000418, exchSell: 0.000418, cmBuy: 0.0005, cmSell: 0.0005, sebi: 0.000001, stampBuy: 0.00003, ipft: 0, gst: 0.18 }
    };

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

    function classifyFyersFeeProfile({ symbol = '', exchange = 0, segment = 0, productType = '', tradeDate = '' } = {}) {
        const symU = String(symbol || '').toUpperCase().trim();
        const prefix = symU.includes(':') ? symU.split(':')[0] : '';
        const bare = symU.includes(':') ? symU.split(':').pop() : symU;
        const exchCode = Number(exchange || 0);
        const segCode = Number(segment || 0);
        const exch = (prefix === 'MCX' || exchCode === 11) ? 'MCX' : ((prefix === 'BSE' || exchCode === 12) ? 'BSE' : 'NSE');
        const isOpt = /(CE|PE)$/.test(bare);
        const isFut = /FUT$/.test(bare);
        const dayKey = normalizeIstDayStr(tradeDate);
        if (exch === 'MCX' || segCode === 20) {
            const rootSym = bare.replace(/\d{2}[A-Z]{3}.*$/, '');
            const key = isOpt ? 'MCX_OPTIONS' : 'MCX_FUTURES';
            const def = { ...FYERS_FEE_PROFILES[key] };
            if (!isOpt && FYERS_ZERO_CTT_MCX.has(rootSym)) def.sttSell = 0;
            return { key, exchange: 'MCX', def };
        }
        const isCur = segCode === 12 || /^(USD|EUR|GBP|JPY)INR/.test(bare);
        if (isCur) {
            const key = `${isOpt ? 'CD_OPTIONS' : 'CD_FUTURES'}_${exch}`;
            return { key, exchange: exch, def: { ...(FYERS_FEE_PROFILES[key] || FYERS_FEE_PROFILES.CD_FUTURES_NSE) } };
        }
        if (segCode === 11 || isOpt || isFut) {
            const key = `${isOpt ? 'EQUITY_OPTIONS' : 'EQUITY_FUTURES'}_${exch}`;
            const def = { ...(FYERS_FEE_PROFILES[key] || FYERS_FEE_PROFILES.EQUITY_FUTURES_NSE) };
            // Historical Indian F&O STT & NSE Options IPFT regimes (Budget 2024 vs Apr 1, 2026)
            if (dayKey) {
                if (isOpt) {
                    if (dayKey < '2024-10-01') def.sttSell = 0.000625;
                    else if (dayKey < '2026-04-01') def.sttSell = 0.001;
                    if (exch === 'NSE' && dayKey < '2026-03-01') {
                        def.exchBuy = 0.0003503;
                        def.exchSell = 0.0003503;
                        def.ipft = 0.000005;
                    }
                } else {
                    if (dayKey < '2024-10-01') def.sttSell = 0.000125;
                    else if (dayKey < '2026-04-01') def.sttSell = 0.0002;
                }
            }
            return { key, exchange: exch, def };
        }
        const prodU = String(productType || '').toUpperCase();
        const isDelivery = prodU === 'CNC' || prodU === 'DELIVERY' || prodU === 'MTF';
        const key = `${isDelivery ? 'EQUITY_DELIVERY' : 'EQUITY_INTRADAY'}_${exch}`;
        return { key, exchange: exch, def: { ...(FYERS_FEE_PROFILES[key] || FYERS_FEE_PROFILES.EQUITY_INTRADAY_NSE) } };
    }

    function computeFyersBrokerage({ symbol = '', exchange = 0, segment = 0, productType = '', buyTurnover = 0, sellTurnover = 0, buyOrderCount = 1, sellOrderCount = 1, plan = 'standard', contractNote = false, tradeDate = '', zeroBrokerage = false } = {}) {
        const { key, exchange: exchName, def } = classifyFyersFeeProfile({ symbol, exchange, segment, productType, tradeDate });
        const r2 = (n) => Math.round(((Number(n) || 0) + 1e-12) * 100) / 100;
        const capPerOrd = plan === 'prime' ? 15 : 20;
        const bTurn = Math.max(0, Number(buyTurnover) || 0);
        const sTurn = Math.max(0, Number(sellTurnover) || 0);
        const bOrdW = Math.max(0, Number(buyOrderCount) || 0);
        const sOrdW = Math.max(0, Number(sellOrderCount) || 0);

        const brokBuy = (!zeroBrokerage && bTurn > 0 && bOrdW > 0) ? Math.min(capPerOrd * bOrdW, bTurn * def.brokPct) : 0;
        const brokSell = (!zeroBrokerage && sTurn > 0 && sOrdW > 0) ? Math.min(capPerOrd * sOrdW, sTurn * def.brokPct) : 0;
        const rawBrok = zeroBrokerage ? 0 : (brokBuy + brokSell);

        if (contractNote) {
            const brokerage = r2(rawBrok);
            const exchPart = r2((bTurn * def.exchBuy) + (sTurn * def.exchSell));
            const cmPart = r2((bTurn * def.cmBuy) + (sTurn * def.cmSell));
            const exchTxn = r2(exchPart + cmPart);
            const sebi = r2((bTurn + sTurn) * def.sebi);
            const ipft = exchName === 'NSE' ? r2((bTurn + sTurn) * (def.ipft || 0)) : 0;
            const stt = Math.round((bTurn * def.sttBuy) + (sTurn * def.sttSell));
            const stamp = r2(bTurn * def.stampBuy);
            const gst = r2(def.gst * (brokerage + exchTxn + sebi + ipft));
            const total = r2(brokerage + exchTxn + gst + sebi + stt + stamp + ipft);
            return {
                profileKey: key,
                exchange: exchName,
                plan: plan === 'prime' ? 'prime' : 'standard',
                capPerOrder: capPerOrd,
                turnover: r2(bTurn + sTurn),
                buyTurnover: r2(bTurn),
                sellTurnover: r2(sTurn),
                brokerage,
                transaction: exchTxn,
                stt,
                stamp,
                sebi,
                ipft,
                gst,
                total
            };
        }

        const brokerage = rawBrok;
        const exchTxn = (bTurn * def.exchBuy) + (sTurn * def.exchSell) + (bTurn * def.cmBuy) + (sTurn * def.cmSell);
        const sebi = (bTurn + sTurn) * def.sebi;
        const ipft = exchName === 'NSE' ? ((bTurn + sTurn) * (def.ipft || 0)) : 0;
        const stt = (bTurn * def.sttBuy) + (sTurn * def.sttSell);
        const stamp = bTurn * def.stampBuy;
        const gst = def.gst * (brokerage + exchTxn + sebi + ipft);
        const total = brokerage + exchTxn + gst + sebi + stt + stamp + ipft;

        return {
            profileKey: key,
            exchange: exchName,
            plan: plan === 'prime' ? 'prime' : 'standard',
            capPerOrder: capPerOrd,
            turnover: r2(bTurn + sTurn),
            buyTurnover: r2(bTurn),
            sellTurnover: r2(sTurn),
            brokerage: r2(brokerage),
            transaction: r2(exchTxn),
            stt: r2(stt),
            stamp: r2(stamp),
            sebi: r2(sebi),
            ipft: r2(ipft),
            gst: r2(gst),
            total: r2(total)
        };
    }

    function todayIstKey() {
        return new Date(Date.now() + 19800000).toISOString().slice(0, 10);
    }

    function currentFyStartYearIst() {
        const d = new Date(Date.now() + 19800000);
        const y = d.getUTCFullYear();
        const m = d.getUTCMonth() + 1;
        return m >= 4 ? y : (y - 1);
    }

    function currentFyKeyIst() {
        const y = currentFyStartYearIst();
        return `FY${y}-${y + 1}`;
    }

    function fyKeyForDateStr(dateStr) {
        const m = /^(\d{4})-(\d{2})-\d{2}/.exec(String(dateStr || '').trim());
        if (!m) return currentFyKeyIst();
        const y = Number(m[1]);
        const mo = Number(m[2]);
        const sy = mo >= 4 ? y : (y - 1);
        return `FY${sy}-${sy + 1}`;
    }

    function normalizeFyKey(fk) {
        const m = /^(?:FY)?(\d{4})-(\d{4})$/i.exec(String(fk || '').trim());
        return m ? `FY${m[1]}-${m[2]}` : String(fk || '').trim();
    }

    function fyBoundsFromKey(fk) {
        const m = /^(?:FY)?(\d{4})-(\d{4})$/i.exec(String(fk || '').trim());
        if (!m) return { fyKey: fk, fromDate: '', toDate: '' };
        return { fyKey: `FY${m[1]}-${m[2]}`, fromDate: `${m[1]}-04-01`, toDate: `${m[2]}-03-31` };
    }

    function classifyFyersLedgerEntry(le) {
        const txU = String((le && le.transactionType) || '').toUpperCase();
        const dU = String((le && le.description) || '').toUpperCase();
        const cr = Number((le && le.credit) || 0);
        const dr = Number((le && le.debit) || 0);
        if (txU.includes('OPENING BALANCE') || dU === 'OPENING BALANCE' || txU === 'OPENING') {
            return { id: 'opening_balance', label: 'Opening Balance' };
        }
        if (dU.includes('INTER EXCHANGE') || dU.includes('INTER-EXCHANGE') || dU.includes('INTER SEGMENT')) {
            return { id: 'internal_transfer', label: 'Inter-Exch Transfer' };
        }
        if (cr > 0 && (txU === 'BR' || txU.includes('PAYIN') || txU.includes('FUNDS ADDED') || dU.includes('FUND') || dU.includes('UPI') || dU.includes('PAYIN') || dU.includes('DEPOSIT') || dU.includes('IMPS') || dU.includes('NEFT') || dU.includes('RTGS'))) {
            return { id: 'funds_in', label: 'Funds Added' };
        }
        if (dr > 0 && (txU === 'BP' || txU.includes('FUNDS WITHDRAWN') || txU.includes('WITHDRAW') || dU.includes('WITHDRAW') || dU.includes('PAYOUT') || dU.includes('TO YOUR BANK'))) {
            return { id: 'funds_out', label: 'Withdrawals' };
        }
        if (dU.includes('CDSL') || dU.includes('NSDL') || dU.includes('DP ') || dU.includes('DEMAT') || dU.includes('AMC') || dU.includes('PLEDGE') || txU === 'DP') {
            return { id: 'dp_charges', label: 'DP / AMC' };
        }
        if (dU.includes('BROKERAGE') || dU.includes('PENALTY') || dU.includes('SHORT MARGIN') || dU.includes('INTEREST') || dU.includes('DELAYED') || dU.includes('CHARGES') || dU.includes('CALL & TRADE') || dU.includes('CALL AND TRADE') || dU.includes('SQUARE-OFF') || dU.includes('SQUARE OFF') || dU.includes('SQUAREOFF') || /\bRMS\b/.test(dU) || /\bFEES?\b/.test(dU) || dU.includes('GST') || dU.includes('SEBI') || dU.includes('STT') || dU.includes('CTT')) {
            return { id: 'charges_fees', label: 'Charges / Fees' };
        }
        if (txU === 'SJ' || txU === 'JV' || txU === 'M2M' || txU === 'MTM' || txU === 'BILL' || dU.includes('BILL') || dU.includes('SETTLEMENT') || dU.includes('MTM') || dU.includes('REALIS') || dU.includes('OBLIGATION') || dU.includes('NSE') || dU.includes('MCX') || dU.includes('BSE') || dU.includes('F&O') || dU.includes('CDS')) {
            return { id: 'settlement', label: 'Trade Settlement' };
        }
        return { id: 'other', label: txU && txU !== 'ENTRY' ? txU : 'Other' };
    }

    function fyBoundsForStartYear(startYear) {
        return {
            fyKey: `FY${startYear}-${startYear + 1}`,
            fromDate: `${startYear}-04-01`,
            toDate: `${startYear + 1}-03-31`
        };
    }

    function shiftIstDateStr(dateStr, deltaDays) {
        if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return '';
        const ms = Date.parse(`${dateStr}T00:00:00Z`) + (deltaDays * 86400000);
        return new Date(ms).toISOString().slice(0, 10);
    }

    // Official fyers-web-sdk-v3 key mappers (We, Ke, Je) & status remap ($e)
    const ORDER_KEY_MAP = {
        client_id: 'clientId',
        id: 'id',
        id_parent: 'parentId',
        id_exchange: 'exchOrdId',
        qty: 'qty',
        qty_remaining: 'remainingQuantity',
        qty_filled: 'filledQty',
        price_limit: 'limitPrice',
        price_stop: 'stopPrice',
        tradedPrice: 'price_traded',
        price_traded: 'price_traded',
        ord_type: 'type',
        fy_token: 'fyToken',
        exchange: 'exchange',
        segment: 'segment',
        symbol: 'symbol',
        instrument: 'instrument',
        oms_msg: 'message',
        offline_flag: 'offlineOrder',
        time_oms: 'orderDateTime',
        validity: 'orderValidity',
        product_type: 'productType',
        tran_side: 'side',
        ord_status: 'status',
        ord_source: 'source',
        symbol_exch: 'ex_sym',
        symbol_desc: 'description',
        ordertag: 'orderTag'
    };

    const POSITION_KEY_MAP = {
        symbol: 'symbol',
        id: 'id',
        buy_avg: 'buyAvg',
        buy_qty: 'buyQty',
        buy_val: 'buyVal',
        sell_avg: 'sellAvg',
        sell_qty: 'sellQty',
        sell_val: 'sellVal',
        net_avg: 'netAvg',
        net_qty: 'netQty',
        tran_side: 'side',
        qty: 'qty',
        product_type: 'productType',
        pl_realized: 'realized_profit',
        rbirefrate: 'rbiRefRate',
        fy_token: 'fyToken',
        exchange: 'exchange',
        segment: 'segment',
        day_buy_qty: 'dayBuyQty',
        day_sell_qty: 'daySellQty',
        cf_buy_qty: 'cfBuyQty',
        cf_sell_qty: 'cfSellQty',
        qty_multiplier: 'qtyMulti_com',
        pl_total: 'pl',
        cross_curr_flag: 'crossCurrency',
        pl_unrealized: 'unrealized_profit'
    };

    const TRADE_KEY_MAP = {
        id_fill: 'tradeNumber',
        id: 'orderNumber',
        qty_traded: 'tradedQty',
        price_traded: 'tradePrice',
        traded_val: 'tradeValue',
        product_type: 'productType',
        client_id: 'clientId',
        id_exchange: 'exchangeOrderNo',
        ord_type: 'orderType',
        tran_side: 'side',
        symbol: 'symbol',
        fill_time: 'orderDateTime',
        fy_token: 'fyToken',
        exchange: 'exchange',
        segment: 'segment',
        ordertag: 'orderTag'
    };

    const RAW_STATUS_REMAP = {
        11: 4, 12: 4, 20: 4, 21: 4,
        22: 6, 23: 6, 24: 6, 25: 6, 26: 6,
        90: 2, 91: 1, 92: 5, 93: 5, 94: 5,
        51: 6, 52: 6, 53: 6, 54: 6, 55: 6,
        61: 6, 62: 6, 63: 6, 64: 6,
        71: 6, 72: 6, 73: 1
    };

    const STATUS_LABELS = {
        1: 'Canceled',
        2: 'Filled',
        3: 'Unused',
        4: 'Transit',
        5: 'Rejected',
        6: 'Pending',
        7: 'Expired'
    };

    const ORDER_TYPE_LABELS = {
        1: 'LIMIT',
        2: 'MARKET',
        3: 'SL-M',
        4: 'SL-L'
    };

    const EXCHANGE_LABELS = {
        10: 'NSE',
        11: 'MCX',
        12: 'BSE'
    };

    const PLAN_CAPS = {
        standard: {
            // Headroom beneath official 5/s, 50/m, 5,000/d Data and 10/s, 200/m, 100,000/d Tx+User
            data: { perSec: 4, perMin: 42, perDay: 4500, officialSec: 5, officialMin: 50, officialDay: 5000, quotesMaxSyms: 50 },
            tx: { perSec: 8, perMin: 160, perDay: 95000, officialSec: 10, officialMin: 200, officialDay: 100000 },
            wsMaxSymbols: 100
        },
        prime: {
            data: { perSec: 9, perMin: 450, perDay: 490000, officialSec: 10, officialMin: 500, officialDay: 500000, quotesMaxSyms: 1000 },
            tx: { perSec: 9, perMin: 450, perDay: 490000, officialSec: 10, officialMin: 500, officialDay: 500000 },
            wsMaxSymbols: 5000
        }
    };

    function mapSdkKeys(raw, keyMap) {
        if (!raw || typeof raw !== 'object') return {};
        const out = { ...raw };
        for (const [rawKey, mappedKey] of Object.entries(keyMap)) {
            if (Object.prototype.hasOwnProperty.call(raw, rawKey) && out[mappedKey] === undefined) {
                out[mappedKey] = raw[rawKey];
            }
        }
        return out;
    }

    function todayKeyUtc() {
        try {
            return new Date().toISOString().slice(0, 10);
        } catch (_) {
            return 'today';
        }
    }

    function cleanSymKey(sym) {
        if (!sym) return '';
        let s = String(sym).trim().toUpperCase();
        if (s.includes(':')) s = s.split(':').pop();
        return s;
    }

    function parseOmsTimestampMs(str) {
        if (str === null || str === undefined || str === '') return 0;
        if (typeof str === 'number' && Number.isFinite(str)) {
            return str > 1e12 ? str : str * 1000;
        }
        const s = String(str).trim();
        if (/^\d+$/.test(s)) {
            const n = Number(s);
            return n > 1e12 ? n : n * 1000;
        }
        // FYERS Reports format: "DD-MM-YYYY hh:mm:ss" (IST)
        const ddmmyyyy = s.match(/^(\d{2})-(\d{2})-(\d{4})\s+(\d{2}):(\d{2}):(\d{2})$/);
        if (ddmmyyyy) {
            const isoIst = `${ddmmyyyy[3]}-${ddmmyyyy[2]}-${ddmmyyyy[1]}T${ddmmyyyy[4]}:${ddmmyyyy[5]}:${ddmmyyyy[6]}+05:30`;
            const ms = Date.parse(isoIst);
            if (Number.isFinite(ms)) return ms;
        }
        // FYERS OMS timestamp often "28-Jul-2023 11:36:14" (IST)
        const parsed = Date.parse(s.replace(/-/g, ' ') + ' GMT+0530');
        if (Number.isFinite(parsed)) return parsed;
        const iso = Date.parse(s);
        return Number.isFinite(iso) ? iso : 0;
    }

    class FyersRateLimiter {
        constructor() {
            this.windows = {
                data: { sec: [], min: [] },
                tx: { sec: [], min: [] }
            };
            this.backoffUntil = { data: 0, tx: 0 }; this.lastBackoffAt = { data: 0, tx: 0 }; this.endpointBackoffUntil = {};
            this.consecutive429 = { data: 0, tx: 0 }; this.consecutive5xx = { data: 0, tx: 0 }; this.backoffReason = { data: '', tx: '' };
            this.reportStamps = []; this.lastReportEndAt = 0; this.daily = this._loadDaily(); this._loadBackoff();
        }
        _loadBackoff() {
            try { const raw = localStorage.getItem('tv_fyers_rate_backoff_v1'); if (!raw) return; const p = JSON.parse(raw), now = Date.now(); for (const c of ['data', 'tx']) if (p?.[c] > now && p[c] > (this.backoffUntil[c] || 0)) { this.backoffUntil[c] = p[c]; this.backoffReason[c] = p[c + 'Reason'] || 'rate_limit'; } for (const [ep, u] of Object.entries(p?.endpoints || {})) if (Number(u) > now && Number(u) > (this.endpointBackoffUntil[ep] || 0)) this.endpointBackoffUntil[ep] = Number(u); } catch (_) {}
        }
        _saveBackoff() {
            try { const now = Date.now(), endpoints = {}; for (const [ep, u] of Object.entries(this.endpointBackoffUntil || {})) if (Number(u) > now) endpoints[ep] = Number(u); localStorage.setItem('tv_fyers_rate_backoff_v1', JSON.stringify({ data: this.backoffUntil.data || 0, dataReason: this.backoffReason.data || '', tx: this.backoffUntil.tx || 0, txReason: this.backoffReason.tx || '', endpoints })); } catch (_) {}
        }

        getPlan() {
            try {
                const raw = String(localStorage.getItem(PLAN_STORAGE_KEY) || 'standard').toLowerCase();
                return raw === 'prime' ? 'prime' : 'standard';
            } catch (_) {
                return 'standard';
            }
        }

        setPlan(plan) {
            const next = String(plan || '').toLowerCase() === 'prime' ? 'prime' : 'standard';
            try { localStorage.setItem(PLAN_STORAGE_KEY, next); } catch (_) {}
            return next;
        }

        getCaps() {
            return PLAN_CAPS[this.getPlan()] || PLAN_CAPS.standard;
        }

        _loadDaily() {
            const day = todayKeyUtc();
            try {
                const raw = localStorage.getItem(RATE_STORAGE_KEY);
                if (raw) {
                    const parsed = JSON.parse(raw);
                    if (parsed && parsed.day === day) {
                        return {
                            day,
                            data: Number(parsed.data || 0),
                            tx: Number(parsed.tx || 0)
                        };
                    }
                }
            } catch (_) {}
            return { day, data: 0, tx: 0 };
        }

        _saveDaily() {
            try {
                localStorage.setItem(RATE_STORAGE_KEY, JSON.stringify(this.daily));
            } catch (_) {}
        }

        _prune(cat, now) {
            if (this.daily.day !== todayKeyUtc()) {
                this.daily = { day: todayKeyUtc(), data: 0, tx: 0 };
                this._saveDaily();
            }
            const w = this.windows[cat] || this.windows.tx;
            const secCutoff = now - 1000;
            const minCutoff = now - 60000;
            w.sec = w.sec.filter((t) => t > secCutoff);
            w.min = w.min.filter((t) => t > minCutoff);
            return w;
        }

        canAcquire(category = 'tx', endpoint = '') {
            const cat = category === 'data' ? 'data' : 'tx';
            const now = Date.now();
            this._loadBackoff(); const cap = this.getCaps()[cat];
            if (endpoint && now < (this.endpointBackoffUntil[endpoint] || 0)) return { allowed: false, reason: 'backoff', retryAfterMs: this.endpointBackoffUntil[endpoint] - now };
            if (now < (this.backoffUntil[cat] || 0)) return { allowed: false, reason: 'backoff', retryAfterMs: this.backoffUntil[cat] - now };
            const w = this._prune(cat, now);
            if ((this.daily[cat] || 0) >= cap.perDay) {
                return { allowed: false, reason: 'daily_cap', retryAfterMs: 60000 };
            }
            if (w.min.length >= cap.perMin) {
                const oldest = w.min[0] || now;
                return { allowed: false, reason: 'minute_cap', retryAfterMs: Math.max(250, oldest + 60050 - now) };
            }
            if (w.sec.length >= cap.perSec) {
                const oldest = w.sec[0] || now;
                return { allowed: false, reason: 'second_cap', retryAfterMs: Math.max(120, oldest + 1020 - now) };
            }
            return { allowed: true, retryAfterMs: 0 };
        }

        recordRequest(category = 'tx') {
            const cat = category === 'data' ? 'data' : 'tx';
            const now = Date.now();
            const w = this._prune(cat, now);
            w.sec.push(now);
            w.min.push(now);
            this.daily[cat] = Number(this.daily[cat] || 0) + 1;
            this._saveDaily();
        }

        triggerBackoff(category = 'tx', headerRetryMs = 0, reason = 'rate_limit', endpoint = '') {
            const cat = category === 'data' ? 'data' : 'tx';
            const now = Date.now();
            const n = (this.consecutive429[cat] || 0) + 1;
            this.consecutive429[cat] = n;
            const expMs = Math.min(60000, 15000 * Math.pow(2, Math.min(2, n - 1)));
            const waitMs = Math.max(expMs, Number(headerRetryMs || 0));
            this.backoffUntil[cat] = Math.max(this.backoffUntil[cat] || 0, now + waitMs);
            this.lastBackoffAt[cat] = now;
            if (endpoint) this.endpointBackoffUntil[endpoint] = Math.max(this.endpointBackoffUntil[endpoint] || 0, now + waitMs);
            this.backoffReason[cat] = reason || 'rate_limit';
            this._saveBackoff();
            return waitMs;
        }

        record5xx(category = 'tx') {
            const cat = category === 'data' ? 'data' : 'tx';
            const n = (this.consecutive5xx[cat] || 0) + 1;
            this.consecutive5xx[cat] = n;
            if (n >= 2) {
                const waitMs = 15000;
                this.backoffUntil[cat] = Date.now() + waitMs;
                this.backoffReason[cat] = 'server_limit';
                return { triggerCooldown: true, waitMs, count: n };
            }
            return { triggerCooldown: false, waitMs: 850, count: n };
        }

        clear5xx(category = 'tx') {
            const cat = category === 'data' ? 'data' : 'tx';
            this.consecutive5xx[cat] = 0;
            if (this.backoffReason[cat] === 'server_limit') {
                this.backoffUntil[cat] = 0;
                this.backoffReason[cat] = '';
            }
        }

        clear429(category = 'tx', reqStartedAt = 0, endpoint = '') {
            const cat = category === 'data' ? 'data' : 'tx';
            if (reqStartedAt > 0 && (this.lastBackoffAt[cat] || 0) >= reqStartedAt) return; // never wipe a newer 429 from a parallel request
            const had = (this.backoffUntil[cat] || 0) > 0 || (endpoint && (this.endpointBackoffUntil[endpoint] || 0) > 0);
            this.consecutive429[cat] = 0; this.consecutive5xx[cat] = 0; this.backoffUntil[cat] = 0; this.backoffReason[cat] = '';
            if (endpoint && this.endpointBackoffUntil[endpoint]) delete this.endpointBackoffUntil[endpoint];
            if (had) this._saveBackoff();
        }

        recordReportComplete() {
            const now = Date.now();
            this.lastReportEndAt = now;
            this.reportStamps = this.reportStamps.filter((t) => t > (now - 60000));
            this.reportStamps.push(now);
        }

        getNextReportDelayMs(category = 'tx') {
            const now = Date.now();
            this.reportStamps = this.reportStamps.filter((t) => t > (now - 60000));
            const recent = this.reportStamps.length;
            // Adaptive gentle spacing: crisp for small fetches, gradually slows down on big backfills
            const baseGap = recent >= 28 ? 1750 : (recent >= 16 ? 880 : 340);
            const gapWait = this.lastReportEndAt > 0 ? Math.max(0, (this.lastReportEndAt + baseGap) - now) : 0;
            const gate = this.canAcquire(category);
            const gateWait = gate.allowed ? 0 : Math.max(250, Number(gate.retryAfterMs || 1000));
            return {
                waitMs: Math.max(gapWait, gateWait),
                reason: !gate.allowed ? (this.backoffReason[category === 'data' ? 'data' : 'tx'] || gate.reason) : (gapWait > 0 ? 'pacing' : '')
            };
        }

        getStats() {
            const now = Date.now();
            const caps = this.getCaps();
            const wTx = this._prune('tx', now);
            const wData = this._prune('data', now);
            return {
                plan: this.getPlan(),
                wsMaxSymbols: caps.wsMaxSymbols,
                tx: {
                    used1s: wTx.sec.length,
                    max1s: caps.tx.perSec,
                    official1s: caps.tx.officialSec,
                    used1m: wTx.min.length,
                    max1m: caps.tx.perMin,
                    official1m: caps.tx.officialMin,
                    used1d: this.daily.tx,
                    max1d: caps.tx.perDay,
                    official1d: caps.tx.officialDay,
                    backoffRemainingMs: Math.max(0, (this.backoffUntil.tx || 0) - now)
                },
                data: {
                    used1s: wData.sec.length,
                    max1s: caps.data.perSec,
                    official1s: caps.data.officialSec,
                    used1m: wData.min.length,
                    max1m: caps.data.perMin,
                    official1m: caps.data.officialMin,
                    used1d: this.daily.data,
                    max1d: caps.data.perDay,
                    official1d: caps.data.officialDay,
                    backoffRemainingMs: Math.max(0, (this.backoffUntil.data || 0) - now)
                }
            };
        }
    }

    class FyersAccountStreamEngine {
        constructor(fyersApi) {
            this.api = fyersApi;
            this.rateLimiter = fyersApi._rateLimiter || new FyersRateLimiter();
            fyersApi._rateLimiter = this.rateLimiter;

            this.state = {
                accountId: '',
                fyId: '',
                profile: null,
                funds: null,
                positions: [],
                orders: [],
                allOrders: [],
                trades: [],
                holdings: [],
                historyTrades: [],
                historyOrders: [],
                historyLedger: [],
                historyCharges: [],
                historyRealisedPnl: [],
                reportsSummary: { realised: null, charges: null, ledger: null, byFy: {} },
                historyMeta: {
                    fromDate: '',
                    toDate: '',
                    pageNo: 1,
                    pageSize: 100,
                    loading: false,
                    loadedOnce: false,
                    priorFyLoaded: false,
                    fullHistoryComplete: false,
                    reportsLoading: false,
                    reportsLoadedOnce: false,
                    reportsError: '',
                    syncProgress: '',
                    syncState: {
                        active: false,
                        paused: false,
                        userPaused: false,
                        pauseReason: '',
                        cooldownSec: 0,
                        phase: '',
                        label: '',
                        doneUnits: 0,
                        totalUnits: 0,
                        pct: 0,
                        rowsFetched: 0,
                        currentFy: ''
                    },
                    hasMoreTrades: false,
                    hasMoreOrders: false,
                    error: '',
                    syncHealth: { totalCells: 0, verifiedCount: 0, failedCount: 0, partialCount: 0, pendingCount: 0, allVerified: false, issues: [], fys: [] }
                },
                holdingsOverall: { count_total: 0, total_investment: 0, total_current_value: 0, total_pl: 0, pnl_perc: 0 },
                positionsOverall: { count_total: 0, count_open: 0, pl_total: 0, pl_realized: 0, pl_unrealized: 0 },
                lastUpdatedMs: 0,
                lastRestSyncMs: 0,
                lastWsMessageMs: 0,
                dataSource: 'none', // 'ws' | 'rest' | 'none'
                lastError: ''
            };

            this.orderWs = null;
            this.orderWsConnected = false;
            this.orderWsConnecting = false;
            this.orderWsToken = '';
            this.orderWsAccountId = '';
            this._wsPingTimer = null;
            this._wsReconnectTimer = null;
            this._wsReconnectAttempt = 0;
            this._wsManualClose = false;
            this._wsFatalAuthError = false;

            this._restFallbackTimer = null;
            this._fundsDebounceTimer = null;
            this._snapshotPromise = null;
            this._inFlightByEndpoint = new Map();
            this._quoteTickTimer = null;
            this._lastActiveKey = '';

            this._listeners = new Set();
            this._cacheDbPromise = null;
            this._eagerHistoryTimer = null;
            this._eagerHistoryPromise = null;
            this._reportQueue = Promise.resolve();
            this._historySyncUserPaused = false;
            this._profileSavedAt = 0;
            this._holdingsSavedAt = 0;
            this._restoredCacheKey = '';
            this._historySyncMeta = {
                manifestVersion: HISTORY_MANIFEST_VERSION,
                fullFySyncedAt: 0,
                fyKey: '',
                lastIncrementalDate: '',
                historySyncedAt: 0,
                completedFys: [],
                fyCounts: {},
                fullHistoryComplete: false,
                reportsSyncedAt: 0,
                reportsCompletedFys: [],
                reportsAllComplete: false,
                syncManifest: {}
            };
        }

        _ensureManifestFy(fyKey) {
            const nk = normalizeFyKey(fyKey);
            if (!nk) return null;
            this._historySyncMeta.syncManifest = this._historySyncMeta.syncManifest || {};
            if (!this._historySyncMeta.syncManifest[nk] || typeof this._historySyncMeta.syncManifest[nk] !== 'object') {
                this._historySyncMeta.syncManifest[nk] = {};
            }
            return this._historySyncMeta.syncManifest[nk];
        }

        _getManifestCell(fyKey, endpoint) {
            const nk = normalizeFyKey(fyKey);
            const man = this._historySyncMeta && this._historySyncMeta.syncManifest;
            return (man && man[nk] && man[nk][endpoint]) ? man[nk][endpoint] : null;
        }

        _setManifestCell(fyKey, endpoint, patch = {}) {
            const fyObj = this._ensureManifestFy(fyKey);
            if (!fyObj) return null;
            const prev = fyObj[endpoint] || {
                status: 'pending',
                httpStatus: 0,
                verifiedAt: 0,
                lastAttemptAt: 0,
                pagesFetched: 0,
                rowCount: 0,
                summaryPresent: false,
                fromDate: '',
                toDate: '',
                error: ''
            };
            fyObj[endpoint] = { ...prev, ...patch };
            return fyObj[endpoint];
        }

        _countCachedRowsForFy(fyKey, epName) {
            const R = global.TVFyersHistoryReconcile;
            return R ? R.countCachedRowsForFy(this.state, fyKey, epName) : 0;
        }

        _reconcileManifestRowCounts() {
            const R = global.TVFyersHistoryReconcile;
            return R ? R.reconcileManifestRowCounts(this.state, this._historySyncMeta) : false;
        }

        _computeSyncHealth() {
            const man = (this._historySyncMeta && this._historySyncMeta.syncManifest) || {};
            const fyKeys = Object.keys(man).sort().reverse();
            let totalCells = 0;
            let verifiedCount = 0;
            let failedCount = 0;
            let partialCount = 0;
            let pendingCount = 0;
            const issues = [];
            const fys = [];
            const completedTradesOrders = [];
            const completedReports = [];
            let allFysReportsDone = fyKeys.length > 0;
            let allFysHistoryDone = fyKeys.length > 0;

            for (const fk of fyKeys) {
                const row = { fyKey: fk };
                const obj = man[fk] || {};
                for (const ep of HISTORY_ENDPOINTS) {
                    const c = obj[ep] || { status: 'pending', httpStatus: 0, rowCount: 0, verifiedAt: 0, error: '' };
                    row[ep] = c;
                    totalCells++;
                    if (c.status === 'verified') {
                        verifiedCount++;
                    } else if (c.status === 'failed') {
                        failedCount++;
                        issues.push({ fyKey: fk, endpoint: ep, status: c.status, httpStatus: c.httpStatus || 0, error: c.error || 'Fetch failed' });
                    } else if (c.status === 'partial' || c.status === 'truncated') {
                        partialCount++;
                        issues.push({ fyKey: fk, endpoint: ep, status: c.status, httpStatus: c.httpStatus || 0, error: c.error || (c.status === 'truncated' ? 'Page cap reached' : 'Incomplete pagination') });
                    } else {
                        pendingCount++;
                    }
                }
                if (row.trades.status === 'verified' && row.orders.status === 'verified') {
                    completedTradesOrders.push(fk);
                } else {
                    allFysHistoryDone = false;
                }
                if (row.realised.status === 'verified' && row.charges.status === 'verified' && row.ledger.status === 'verified') {
                    completedReports.push(fk);
                } else {
                    allFysReportsDone = false;
                }
                fys.push(row);
            }

            if (this._historySyncMeta) {
                this._historySyncMeta.completedFys = completedTradesOrders;
                this._historySyncMeta.reportsCompletedFys = completedReports;
                this._historySyncMeta.reportsAllComplete = Boolean(allFysReportsDone && fyKeys.length > 0);
            }
            const health = {
                totalCells,
                verifiedCount,
                failedCount,
                partialCount,
                pendingCount,
                issues,
                fys,
                reportsAllComplete: Boolean(allFysReportsDone && fyKeys.length > 0),
                allVerified: Boolean(
                    fyKeys.length > 0 &&
                    failedCount === 0 &&
                    partialCount === 0 &&
                    pendingCount === 0 &&
                    allFysHistoryDone &&
                    allFysReportsDone &&
                    this.state.historyMeta.fullHistoryComplete
                )
            };
            if (this.state && this.state.historyMeta) {
                this.state.historyMeta.syncHealth = health;
            }
            return health;
        }

        _hasFailedOrIncompleteCells() {
            const h = this._computeSyncHealth();
            return (h.failedCount + h.partialCount + h.pendingCount) > 0 || !h.reportsAllComplete || !this.state.historyMeta.fullHistoryComplete;
        }

        // ------------------ Persistent Local Cache (IndexedDB) ------------------

        _getCacheKey(acc = null) {
            const target = acc || (this.api && typeof this.api.getActiveAccount === 'function' ? this.api.getActiveAccount() : null);
            const raw = (target && (target.fyId || target.fy_id || target.id)) || this.state.fyId || this.state.accountId || '';
            return String(raw || '').trim().toUpperCase();
        }

        _openCacheDb() {
            if (typeof indexedDB === 'undefined') return Promise.resolve(null);
            if (this._cacheDbPromise) return this._cacheDbPromise;
            this._cacheDbPromise = new Promise((resolve) => {
                try {
                    const req = indexedDB.open(ACCOUNT_CACHE_DB, 1);
                    req.onupgradeneeded = (e) => {
                        const db = e.target.result;
                        if (!db.objectStoreNames.contains('snapshots')) {
                            db.createObjectStore('snapshots', { keyPath: 'accountKey' });
                        }
                        if (!db.objectStoreNames.contains('history')) {
                            db.createObjectStore('history', { keyPath: 'accountKey' });
                        }
                    };
                    req.onsuccess = () => resolve(req.result);
                    req.onerror = () => resolve(null);
                } catch (_) {
                    resolve(null);
                }
            });
            return this._cacheDbPromise;
        }

        async _idbGet(storeName, key) {
            if (!key) return null;
            const db = await this._openCacheDb();
            if (!db) return null;
            return await new Promise((resolve) => {
                try {
                    const tx = db.transaction(storeName, 'readonly');
                    const req = tx.objectStore(storeName).get(key);
                    req.onsuccess = () => resolve(req.result || null);
                    req.onerror = () => resolve(null);
                } catch (_) {
                    resolve(null);
                }
            });
        }

        async _idbPut(storeName, record) {
            if (!record || !record.accountKey) return false;
            const db = await this._openCacheDb();
            if (!db) return false;
            return await new Promise((resolve) => {
                try {
                    const tx = db.transaction(storeName, 'readwrite');
                    const req = tx.objectStore(storeName).put(record);
                    req.onsuccess = () => resolve(true);
                    req.onerror = () => resolve(false);
                } catch (_) {
                    resolve(false);
                }
            });
        }

        _mergeById(existingList, incomingList, keyField) {
            const map = new Map();
            const push = (arr) => {
                if (!Array.isArray(arr)) return;
                for (const item of arr) {
                    if (!item) continue;
                    const k = String(item[keyField] || item.id || item.ticket || '');
                    if (!k) continue;
                    const prev = map.get(k);
                    map.set(k, prev ? { ...prev, ...item } : item);
                }
            };
            push(existingList);
            push(incomingList);
            return Array.from(map.values()).sort((a, b) => (b.updatedAtMs || b.time || 0) - (a.updatedAtMs || a.time || 0));
        }

        async _restoreFromCache(accountKey) {
            if (!accountKey) return false;
            const [snapRec, histRec] = await Promise.all([
                this._idbGet('snapshots', accountKey),
                this._idbGet('history', accountKey)
            ]);
            if (this._getCacheKey() !== accountKey) return false;
            this._restoredCacheKey = accountKey;

            let restored = false;
            if (snapRec) {
                if (snapRec.profile && !this.state.profile) {
                    this.state.profile = snapRec.profile;
                    this._profileSavedAt = Number(snapRec.profileSavedAt || 0);
                    restored = true;
                }
                if (snapRec.funds && !this.state.funds) {
                    this.state.funds = snapRec.funds;
                    restored = true;
                }
                if (Array.isArray(snapRec.holdings) && !this.state.holdings.length) {
                    this.state.holdings = snapRec.holdings;
                    if (snapRec.holdingsOverall) this.state.holdingsOverall = snapRec.holdingsOverall;
                    this._holdingsSavedAt = Number(snapRec.holdingsSavedAt || 0);
                    restored = true;
                }
                if (Array.isArray(snapRec.positions) && !this.state.positions.length) {
                    this.state.positions = snapRec.positions;
                    if (snapRec.positionsOverall) this.state.positionsOverall = snapRec.positionsOverall;
                    restored = true;
                }
                if (Array.isArray(snapRec.allOrders) && !this.state.allOrders.length) {
                    this.state.allOrders = snapRec.allOrders;
                    this.state.orders = snapRec.allOrders.filter((o) => o.isWorking);
                    restored = true;
                }
                if (Array.isArray(snapRec.trades) && !this.state.trades.length) {
                    this.state.trades = snapRec.trades;
                    if (global.TVFyersHistoryReconcile) global.TVFyersHistoryReconcile.reconcileTradesWithPositions(this.state.trades, this.state.positions);
                    restored = true;
                }
                if (snapRec.lastUpdatedMs && !this.state.lastUpdatedMs) {
                    this.state.lastUpdatedMs = Number(snapRec.lastUpdatedMs);
                }
            }

            if (histRec) {
                const fyNow = currentFyKeyIst();
                if (Array.isArray(histRec.historyTrades) && histRec.historyTrades.length) {
                    this.state.historyTrades = this._mergeById(histRec.historyTrades, this.state.historyTrades, 'tradeNumber');
                    restored = true;
                }
                if (Array.isArray(histRec.historyOrders) && histRec.historyOrders.length) {
                    this.state.historyOrders = this._mergeById(histRec.historyOrders, this.state.historyOrders, 'id_fyers');
                    restored = true;
                }
                if (Array.isArray(histRec.historyLedger) && histRec.historyLedger.length) {
                    this.state.historyLedger = this._mergeById(histRec.historyLedger, this.state.historyLedger, 'id');
                    restored = true;
                }
                if (Array.isArray(histRec.historyCharges) && histRec.historyCharges.length) {
                    this.state.historyCharges = this._mergeById(histRec.historyCharges, this.state.historyCharges, 'id');
                    restored = true;
                }
                if (Array.isArray(histRec.historyRealisedPnl) && histRec.historyRealisedPnl.length) {
                    this.state.historyRealisedPnl = this._mergeById(histRec.historyRealisedPnl, this.state.historyRealisedPnl, 'id');
                    restored = true;
                }
                if (histRec.reportsSummary && typeof histRec.reportsSummary === 'object') {
                    this.state.reportsSummary = {
                        realised: histRec.reportsSummary.realised || null,
                        charges: histRec.reportsSummary.charges || null,
                        ledger: histRec.reportsSummary.ledger || null,
                        byFy: (histRec.reportsSummary.byFy && typeof histRec.reportsSummary.byFy === 'object') ? { ...histRec.reportsSummary.byFy } : {}
                    };
                }
                if (histRec.reportsSyncedAt || this.state.historyLedger.length || this.state.historyCharges.length || this.state.historyRealisedPnl.length) {
                    this.state.historyMeta.reportsLoadedOnce = true;
                }
                if (this.state.historyTrades.length || this.state.historyOrders.length || histRec.fullFySyncedAt) {
                    this.state.historyMeta.loadedOnce = true;
                }
                const compFys = Array.isArray(histRec.completedFys) ? histRec.completedFys : [];
                const repCompFys = Array.isArray(histRec.reportsCompletedFys) ? histRec.reportsCompletedFys : [];
                const hasV2Manifest = Number(histRec.manifestVersion || 0) >= HISTORY_MANIFEST_VERSION && histRec.syncManifest && typeof histRec.syncManifest === 'object' && Object.keys(histRec.syncManifest).length > 0;
                const seededManifest = hasV2Manifest ? JSON.parse(JSON.stringify(histRec.syncManifest)) : {};
                if (!hasV2Manifest) {
                    // Legacy cache pre-manifest: trust trades/orders only if completedFys listed them,
                    // but leave realised/charges/ledger pending until verified with HTTP 200 individually.
                    for (const fk of compFys) {
                        const nk = normalizeFyKey(fk);
                        seededManifest[nk] = seededManifest[nk] || {};
                        seededManifest[nk].trades = { status: 'verified', httpStatus: 200, verifiedAt: Number(histRec.historySyncedAt || 0), lastAttemptAt: Number(histRec.historySyncedAt || 0), pagesFetched: 1, rowCount: Number((histRec.fyCounts && histRec.fyCounts[nk]) || 0), summaryPresent: false, error: '' };
                        seededManifest[nk].orders = { status: 'verified', httpStatus: 200, verifiedAt: Number(histRec.historySyncedAt || 0), lastAttemptAt: Number(histRec.historySyncedAt || 0), pagesFetched: 1, rowCount: 0, summaryPresent: false, error: '' };
                    }
                    // Ensure current FY reports are verified under v2 manifest
                    seededManifest[fyNow] = seededManifest[fyNow] || {};
                }
                const liveMan = (this._historySyncMeta && this._historySyncMeta.syncManifest) || {};
                for (const lfk of Object.keys(liveMan)) {
                    seededManifest[lfk] = seededManifest[lfk] || {};
                    for (const lep of Object.keys(liveMan[lfk] || {})) {
                        const lc = liveMan[lfk][lep];
                        const sc = seededManifest[lfk][lep];
                        if (lc && (!sc || Number(lc.lastAttemptAt || 0) >= Number(sc.lastAttemptAt || 0))) {
                            seededManifest[lfk][lep] = { ...lc };
                        }
                    }
                }
                const fullDone = Boolean(hasV2Manifest && histRec.fullHistoryComplete && histRec.fyKey === fyNow);
                this._historySyncMeta = {
                    manifestVersion: HISTORY_MANIFEST_VERSION,
                    fullFySyncedAt: (histRec.fyKey === fyNow) ? Number(histRec.fullFySyncedAt || 0) : 0,
                    fyKey: histRec.fyKey || fyNow,
                    lastIncrementalDate: String(histRec.lastIncrementalDate || ''),
                    historySyncedAt: Number(histRec.historySyncedAt || 0),
                    completedFys: compFys,
                    fyCounts: (histRec.fyCounts && typeof histRec.fyCounts === 'object') ? { ...histRec.fyCounts } : {},
                    fullHistoryComplete: fullDone,
                    reportsSyncedAt: hasV2Manifest ? Number(histRec.reportsSyncedAt || 0) : 0,
                    reportsCompletedFys: hasV2Manifest ? repCompFys : [],
                    reportsAllComplete: Boolean(hasV2Manifest && histRec.reportsAllComplete),
                    syncManifest: seededManifest
                };
                if (fullDone || compFys.length > 1) {
                    this.state.historyMeta.priorFyLoaded = true;
                    this.state.historyMeta.fullHistoryComplete = fullDone;
                }
                this._reconcileManifestRowCounts();
                this._computeSyncHealth();
            }

            if (restored) {
                this._emit('fyers_account_snapshot_updated', this.getReadOnlySnapshot());
                this._emit('fyers_history_updated', {
                    historyTrades: this.state.historyTrades,
                    historyOrders: this.state.historyOrders,
                    historyMeta: { ...this.state.historyMeta }
                });
            }
            return restored;
        }

        _saveSnapshotCache() {
            const accountKey = this._getCacheKey();
            if (!accountKey) return;
            this._idbPut('snapshots', {
                accountKey,
                profile: this.state.profile,
                profileSavedAt: this._profileSavedAt || Date.now(),
                funds: this.state.funds,
                holdings: this.state.holdings,
                holdingsOverall: this.state.holdingsOverall,
                holdingsSavedAt: this._holdingsSavedAt || 0,
                positions: this.state.positions,
                positionsOverall: this.state.positionsOverall,
                allOrders: this.state.allOrders,
                trades: this.state.trades,
                lastUpdatedMs: this.state.lastUpdatedMs
            }).catch(() => {});
        }

        _saveHistoryCache() {
            const accountKey = this._getCacheKey();
            if (!accountKey) return;
            this._idbPut('history', {
                accountKey,
                historyTrades: this.state.historyTrades,
                historyOrders: this.state.historyOrders,
                historyLedger: this.state.historyLedger,
                historyCharges: this.state.historyCharges,
                historyRealisedPnl: this.state.historyRealisedPnl,
                reportsSummary: this.state.reportsSummary,
                fyKey: this._historySyncMeta.fyKey || currentFyKeyIst(),
                manifestVersion: HISTORY_MANIFEST_VERSION,
                fullFySyncedAt: this._historySyncMeta.fullFySyncedAt || 0,
                lastIncrementalDate: this._historySyncMeta.lastIncrementalDate || '',
                historySyncedAt: this._historySyncMeta.historySyncedAt || Date.now(),
                completedFys: Array.isArray(this._historySyncMeta.completedFys) ? this._historySyncMeta.completedFys : [],
                fyCounts: this._historySyncMeta.fyCounts || {},
                fullHistoryComplete: Boolean(this._historySyncMeta.fullHistoryComplete),
                reportsSyncedAt: Number(this._historySyncMeta.reportsSyncedAt || 0),
                reportsCompletedFys: Array.isArray(this._historySyncMeta.reportsCompletedFys) ? this._historySyncMeta.reportsCompletedFys : [],
                reportsAllComplete: Boolean(this._historySyncMeta.reportsAllComplete),
                syncManifest: this._historySyncMeta.syncManifest || {}
            }).catch(() => {});
            if (window.TVAccountArchiveDB && typeof window.TVAccountArchiveDB.saveAccountSnapshot === 'function') {
                const prof = this.state.profile || {};
                const funds = this.state.funds || {};
                const repSum = this.state.reportsSummary || {};
                window.TVAccountArchiveDB.saveAccountSnapshot('fyers', {
                    accountId: accountKey,
                    canonId: accountKey,
                    fyId: accountKey,
                    label: prof.name || prof.display_name || accountKey,
                    currency: 'INR',
                    currencySym: '₹',
                    summary: {
                        balance: Number(funds.availableBalance || funds.totalBalance || 0),
                        equity: Number(funds.totalBalance || funds.availableBalance || 0),
                        netPnl: Number(repSum.net || 0)
                    }
                }, {
                    history: this.state.historyTrades,
                    historyOrders: this.state.historyOrders,
                    ledger: this.state.historyLedger,
                    realisedPnl: this.state.historyRealisedPnl,
                    chargesBreakdown: this.state.historyCharges,
                    syncManifest: this._historySyncMeta.syncManifest,
                    profile: prof,
                    funds
                }).catch(() => {});
            }
        }

        // ------------------ Read-Only Normalizers ------------------

        normalizeProfile(raw) {
            const d = (raw && raw.data && typeof raw.data === 'object') ? raw.data : raw;
            if (!d || typeof d !== 'object') return null;
            return {
                name: d.name || d.display_name || '',
                display_name: d.display_name || '',
                fy_id: d.fy_id || '',
                email_id: d.email_id || '',
                mobile_number: d.mobile_number || '',
                pan: d.pan || '',
                ddpi_enabled: Boolean(d.ddpi_enabled),
                mtf_enabled: Boolean(d.mtf_enabled),
                totp: Boolean(d.totp),
                pin_change_date: d.pin_change_date || '',
                pwd_change_date: d.pwd_change_date || ''
            };
        }

        normalizeFunds(raw) {
            const list = Array.isArray(raw && raw.fund_limit) ? raw.fund_limit : (Array.isArray(raw) ? raw : []);
            const byId = new Map();
            const items = list.map((row) => {
                const id = Number(row.id);
                const equityAmount = Number(row.equityAmount || 0);
                const commodityAmount = Number(row.commodityAmount || 0);
                const rec = {
                    id,
                    title: String(row.title || `Limit #${id}`),
                    equityAmount,
                    commodityAmount,
                    totalAmount: equityAmount + commodityAmount
                };
                if (Number.isFinite(id)) byId.set(id, rec);
                return rec;
            });
            const pick = (id, fallbackTitle) => {
                const hit = byId.get(id) || items.find((i) => fallbackTitle && i.title.toLowerCase().includes(fallbackTitle));
                return hit || { id, title: fallbackTitle || '', equityAmount: 0, commodityAmount: 0, totalAmount: 0 };
            };
            const totalBalance = pick(1, 'total balance');
            const utilized = pick(2, 'utilized');
            const clearBalance = pick(3, 'clear balance');
            const realizedPnl = pick(4, 'realized');
            const collaterals = pick(5, 'collateral');
            const receivables = pick(7, 'receivable');
            const startOfDay = pick(9, 'start of the day');
            const available = pick(10, 'available balance');

            return {
                items,
                totalBalance: totalBalance.totalAmount,
                equityTotalBalance: totalBalance.equityAmount,
                commodityTotalBalance: totalBalance.commodityAmount,
                utilizedAmount: utilized.totalAmount,
                equityUtilized: utilized.equityAmount,
                clearBalance: clearBalance.totalAmount,
                realizedPnl: realizedPnl.totalAmount,
                collaterals: collaterals.totalAmount,
                receivables: receivables.totalAmount,
                startOfDayLimit: startOfDay.totalAmount,
                availableBalance: available.totalAmount,
                equityAvailable: available.equityAmount
            };
        }

        normalizePosition(raw, idx = 0) {
            const p = mapSdkKeys(raw, POSITION_KEY_MAP);
            const netQty = Number(p.netQty !== undefined ? p.netQty : (p.qty !== undefined ? p.qty : 0));
            const rawSide = Number(p.side !== undefined ? p.side : (netQty > 0 ? 1 : (netQty < 0 ? -1 : 0)));
            const side = netQty !== 0 ? (netQty > 0 ? 1 : -1) : rawSide;
            const buyAvg = Number(p.buyAvg || 0);
            const sellAvg = Number(p.sellAvg || 0);
            const netAvg = Number(p.netAvg || p.avgPrice || (side > 0 ? buyAvg : sellAvg) || buyAvg || sellAvg || 0);
            const quote = this._lookupCachedLtp(p.symbol);
            const ltp = Number(quote || p.ltp || netAvg || 0);
            const realized = Number(p.realized_profit || 0);
            const qtyMult = Number(p.qtyMulti_com || 1) || 1;
            const rbiRate = Number(p.rbiRefRate || 1) || 1;
            let unrealized = Number(p.unrealized_profit);
            if (!Number.isFinite(unrealized)) {
                unrealized = netQty !== 0 && ltp > 0 && netAvg > 0
                    ? (ltp - netAvg) * netQty * qtyMult * rbiRate
                    : (Number(p.pl || 0) - realized);
            } else if (quote && netQty !== 0 && netAvg > 0) {
                unrealized = (ltp - netAvg) * netQty * qtyMult * rbiRate;
            }
            const plTotal = netQty === 0
                ? Number(p.pl !== undefined ? p.pl : realized)
                : (realized + unrealized);
            const idStr = String(p.id || `${p.symbol || 'POS'}-${p.productType || 'GEN'}-${idx}`);

            return {
                id: idStr,
                ticket: idStr,
                symbol: String(p.symbol || ''),
                fyToken: String(p.fyToken || ''),
                exchange: Number(p.exchange || 0),
                exchangeName: EXCHANGE_LABELS[Number(p.exchange)] || '',
                segment: Number(p.segment || 0),
                productType: String(p.productType || ''),
                side,
                type: side > 0 ? 'BUY' : (side < 0 ? 'SELL' : 'FLAT'),
                netQty,
                qty: Number(p.qty !== undefined ? p.qty : netQty),
                lots: Math.abs(netQty),
                buyQty: Number(p.buyQty || 0),
                buyAvg,
                buyVal: Number(p.buyVal || 0),
                sellQty: Number(p.sellQty || 0),
                sellAvg,
                sellVal: Number(p.sellVal || 0),
                netAvg,
                avgPrice: netAvg,
                open_price: netAvg,
                ltp,
                current_price: ltp,
                realized_profit: realized,
                unrealized_profit: netQty === 0 ? 0 : unrealized,
                profit: plTotal,
                pl: plTotal,
                dayBuyQty: Number(p.dayBuyQty || 0),
                daySellQty: Number(p.daySellQty || 0),
                cfBuyQty: Number(p.cfBuyQty || 0),
                cfSellQty: Number(p.cfSellQty || 0),
                qtyMulti_com: qtyMult,
                rbiRefRate: rbiRate,
                crossCurrency: String(p.crossCurrency || ''),
                updatedAtMs: Date.now(),
                updatedTimeMs: Date.now(),
                readOnly: true
            };
        }

        normalizeOrder(raw) {
            const o = mapSdkKeys(raw, ORDER_KEY_MAP);
            const rawStatus = Number(o.status || 0);
            const statusCode = RAW_STATUS_REMAP[rawStatus] || rawStatus;
            const statusLabel = STATUS_LABELS[statusCode] || (rawStatus ? `Status ${rawStatus}` : 'Unknown');
            const sideNum = Number(o.side || 0);
            const typeNum = Number(o.type || 0);
            const typeLabel = ORDER_TYPE_LABELS[typeNum] || String(o.type || 'ORD').toUpperCase();
            const sideLabel = sideNum === 1 ? 'BUY' : (sideNum === -1 ? 'SELL' : '');
            const limitPrice = Number(o.limitPrice || 0);
            const stopPrice = Number(o.stopPrice || 0);
            const tradedPrice = Number(o.tradedPrice || o.price_traded || 0);
            const qty = Number(o.qty || 0);
            const filledQty = Number(o.filledQty || 0);
            const remainingQuantity = Number(o.remainingQuantity !== undefined ? o.remainingQuantity : Math.max(0, qty - filledQty));
            const idStr = String(o.id || '');
            const orderDateTime = String(o.orderDateTime || '');
            const updatedAtMs = parseOmsTimestampMs(orderDateTime) || Date.now();
            const isWorking = statusCode === 4 || statusCode === 6; // Transit or Pending

            return {
                id: idStr,
                ticket: idStr,
                id_fyers: o.id_fyers || '',
                parentId: o.parentId || '',
                exchOrdId: String(o.exchOrdId || ''),
                symbol: String(o.symbol || ''),
                ex_sym: String(o.ex_sym || ''),
                description: String(o.description || ''),
                fyToken: String(o.fyToken || ''),
                exchange: Number(o.exchange || 0),
                segment: Number(o.segment || 0),
                productType: String(o.productType || ''),
                side: sideNum,
                typeCode: typeNum,
                orderType: sideLabel ? `${sideLabel} ${typeLabel}` : typeLabel,
                type: sideLabel ? `${sideLabel} ${typeLabel}` : typeLabel,
                typeShort: typeLabel,
                qty,
                lots: qty,
                filledQty,
                remainingQuantity,
                limitPrice,
                stopPrice,
                tradedPrice,
                price: limitPrice || stopPrice || tradedPrice || 0,
                open_price: limitPrice || stopPrice || tradedPrice || 0,
                statusCode,
                status: statusLabel,
                isWorking,
                offlineOrder: Boolean(o.offlineOrder),
                orderValidity: String(o.orderValidity || 'DAY'),
                orderDateTime,
                orderTag: String(o.orderTag || ''),
                message: String(o.message || ''),
                source: String(o.source || ''),
                pan: String(o.pan || ''),
                updatedAtMs,
                updatedTimeMs: updatedAtMs,
                readOnly: true
            };
        }

        normalizeTrade(raw) {
            const t = mapSdkKeys(raw, TRADE_KEY_MAP);
            const sideNum = Number(t.side || 0);
            const typeNum = Number(t.orderType || 0);
            const orderDateTime = String(t.orderDateTime || '');
            const updatedAtMs = parseOmsTimestampMs(orderDateTime) || Date.now();
            const qty = Number(t.tradedQty || 0);
            const price = Number(t.tradePrice || 0);
            const out = {
                id: String(t.tradeNumber || `${t.orderNumber || ''}_${t.exchangeOrderNo || ''}`),
                ticket: String(t.tradeNumber || t.orderNumber || ''),
                order: String(t.orderNumber || ''),
                tradeNumber: String(t.tradeNumber || ''),
                orderNumber: String(t.orderNumber || ''),
                exchangeOrderNo: String(t.exchangeOrderNo || ''),
                symbol: String(t.symbol || ''),
                fyToken: String(t.fyToken || ''),
                exchange: Number(t.exchange || 0),
                segment: Number(t.segment || 0),
                productType: String(t.productType || ''),
                side: sideNum,
                type: sideNum === 1 ? 'BUY' : (sideNum === -1 ? 'SELL' : 'TRADE'),
                orderTypeCode: typeNum,
                orderType: ORDER_TYPE_LABELS[typeNum] || String(t.orderType || ''),
                tradedQty: qty,
                lots: qty,
                volume: qty,
                tradePrice: price,
                price,
                open_price: 0,
                close_price: price,
                tradeValue: Number(t.tradeValue || (qty * price)),
                orderDateTime,
                orderTag: String(t.orderTag || ''),
                time: updatedAtMs,
                closeTime: updatedAtMs,
                updatedAtMs,
                updatedTimeMs: updatedAtMs,
                isExecutionFill: true,
                readOnly: true
            };
            return global.TVFyersHistoryReconcile ? global.TVFyersHistoryReconcile.normalizeTradebookUnits(out, this.state && this.state.positions) : out;
        }

        normalizeHolding(raw) {
            const h = raw || {};
            const qty = Number(h.quantity || 0);
            const costPrice = Number(h.costPrice || 0);
            const quote = this._lookupCachedLtp(h.symbol);
            const ltp = Number(quote || h.ltp || costPrice || 0);
            const marketVal = qty > 0 && ltp > 0 ? qty * ltp : Number(h.marketVal || 0);
            const pl = (quote && qty > 0 && costPrice > 0)
                ? (ltp - costPrice) * qty
                : Number(h.pl !== undefined ? h.pl : (marketVal - qty * costPrice));
            const costTotal = qty * costPrice;
            const pnlPercent = costTotal > 0 ? (pl / costTotal) * 100 : 0;

            return {
                id: String(h.id !== undefined ? h.id : (h.symbol || '')),
                symbol: String(h.symbol || ''),
                holdingType: String(h.holdingType || ''),
                quantity: qty,
                remainingQuantity: Number(h.remainingQuantity !== undefined ? h.remainingQuantity : qty),
                t1Quantity: Number(h.remainingPledgeQuantity || h.t1Quantity || 0),
                collateralQuantity: Number(h.collateralQuantity || 0),
                costPrice,
                ltp,
                marketVal,
                pl,
                pnlPercent,
                isin: String(h.isin || ''),
                fyToken: String(h.fyToken || ''),
                exchange: Number(h.exchange || 0),
                segment: Number(h.segment || 0),
                readOnly: true
            };
        }

        normalizeHistoryTrade(raw) {
            const t = raw || {};
            const sideNum = Number(t.side || 0);
            const sideLabel = sideNum === 1 ? 'BUY' : (sideNum === -1 ? 'SELL' : String(t.side || 'TRADE').toUpperCase());
            const qty = Number(t.traded_qty !== undefined ? t.traded_qty : (t.tradedQty || 0));
            const price = Number(t.trade_price !== undefined ? t.trade_price : (t.tradePrice || 0));
            const value = Number(t.trade_value !== undefined ? t.trade_value : (t.tradeValue !== undefined ? t.tradeValue : qty * price));
            const rawDt = t.orderDateTime || t.trade_date_time || '';
            const ms = parseOmsTimestampMs(rawDt);
            return {
                id: String(t.tradeNumber || `${t.orderNumber || ''}_${t.exchangeOrderNo || ''}`),
                ticket: String(t.tradeNumber || t.orderNumber || ''),
                order: String(t.orderNumber || ''),
                tradeNumber: String(t.tradeNumber || ''),
                orderNumber: String(t.orderNumber || ''),
                exchangeOrderNo: String(t.exchangeOrderNo || ''),
                symbol: String(t.symbol || ''),
                description: String(t.description || ''),
                exchange: Number(t.exchange || 0),
                segment: Number(t.segment || 0),
                productType: String(t.product_type || t.productType || ''),
                side: sideNum,
                type: sideLabel,
                lots: qty,
                volume: qty,
                tradedQty: qty,
                tradePrice: price,
                price,
                open_price: 0,
                close_price: price,
                tradeValue: value,
                orderDateTime: typeof rawDt === 'number' ? new Date(ms).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : String(rawDt || ''),
                time: ms,
                closeTime: ms,
                updatedAtMs: ms,
                updatedTimeMs: ms,
                isExecutionFill: true,
                is_symbol_active: t.is_symbol_active !== false,
                readOnly: true
            };
        }

        normalizeHistoryOrder(raw) {
            const o = raw || {};
            const rawDateStr = String(o.trade_date || o['trade_date '] || '');
            const ms = parseOmsTimestampMs(o.trade_date_time || rawDateStr);
            const sideUpper = String(o.transaction_type || '').toUpperCase();
            const statusStr = String(o.status || 'Executed');
            const ordTypeStr = String(o.ordertype || o.orderType || 'Limit');
            const qty = Number(o.qty || 0);
            const tradedQty = Number(o.tradedqty !== undefined ? o.tradedqty : (o.tradedQty || 0));
            const tradedPrice = Number(o.traded_price || 0);
            const limitPrice = Number(o.limit_price || 0);
            return {
                id: String(o.id_fyers || o.id || ''),
                ticket: String(o.id_fyers || o.id || ''),
                id_fyers: String(o.id_fyers || o.id || ''),
                exchOrdId: String(o.exchOrdId || ''),
                symbol: String(o.symbol || ''),
                description: String(o.description || ''),
                exchange: Number(o.exchange || 0),
                segment: Number(o.segment || 0),
                productType: String(o.product_type || o.productType || ''),
                side: sideUpper === 'SELL' ? -1 : (sideUpper === 'BUY' ? 1 : 0),
                type: sideUpper || 'ORDER',
                orderType: sideUpper ? `${sideUpper} ${ordTypeStr.toUpperCase()}` : ordTypeStr.toUpperCase(),
                status: statusStr,
                qty,
                lots: qty,
                tradedQty,
                tradedPrice,
                limitPrice,
                price: tradedPrice || limitPrice || 0,
                ordSource: String(o.ord_source || ''),
                rejectionReason: String(o.rejection_reason || ''),
                orderDateTime: rawDateStr || (ms > 0 ? new Date(ms).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : ''),
                time: ms,
                updatedAtMs: ms,
                updatedTimeMs: ms,
                is_symbol_active: o.is_symbol_active !== false,
                readOnly: true
            };
        }

        _parseReportTimestamp(rawDate) {
            if (typeof rawDate === 'number' && Number.isFinite(rawDate) && rawDate > 0) {
                const ms = rawDate > 1e11 ? rawDate : rawDate * 1000;
                return { ms, dateStr: new Date(ms + 19800000).toISOString().slice(0, 10) };
            }
            const s = String(rawDate || '').trim();
            if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
                const ms = Date.parse(`${s}T09:00:00+05:30`);
                return { ms: Number.isFinite(ms) ? ms : 0, dateStr: s };
            }
            if (/^\d+$/.test(s) && Number(s) > 0) {
                const n = Number(s);
                const ms = n > 1e11 ? n : n * 1000;
                return { ms, dateStr: new Date(ms + 19800000).toISOString().slice(0, 10) };
            }
            const ms = parseOmsTimestampMs(s);
            const dateStr = ms > 0 ? new Date(ms + 19800000).toISOString().slice(0, 10) : s;
            return { ms, dateStr };
        }

        normalizeLedgerEntry(raw, idx = 0) {
            const e = raw || {};
            const dt = this._parseReportTimestamp(e.date || e.posting_date || e.trade_date || '');
            const voucher = String(e.voucher_number || e.voucherNumber || e.voucher_no || '').trim();
            const txType = String(e.transaction_type || e.transactionType || e.type || '').trim();
            const desc = String(e.description || e.narration || e.particulars || '').trim();
            const credit = Number(e.amount_credited ?? e.credit_amount ?? e.credit ?? 0) || 0;
            const debit = Number(e.amount_debited ?? e.debit_amount ?? e.debit ?? 0) || 0;
            const runBal = Number(e.running_balance ?? e.runningBalance ?? e.balance ?? 0) || 0;
            const id = `${dt.dateStr || 'nd'}_${voucher || idx}_${txType}_${credit}_${debit}_${runBal}_${desc.slice(0, 24)}`;
            return {
                id,
                dateStr: dt.dateStr || '—',
                time: dt.ms || 0,
                updatedAtMs: dt.ms || 0,
                voucherNumber: voucher,
                transactionType: txType,
                description: desc,
                credit,
                debit,
                netAmount: Math.round((credit - debit) * 100) / 100,
                runningBalance: runBal,
                readOnly: true
            };
        }

        normalizeChargeRow(raw) {
            const c = raw || {};
            const dt = this._parseReportTimestamp(c.trade_date || c.date || '');
            const turnover = Number(c.turnover || 0) || 0;
            const brokerage = Number(c.brokerage || 0) || 0;
            const stt = Number(c.stt ?? c.ctt ?? 0) || 0;
            const transactionCharges = Number(c.exchange_transaction_charges ?? c.transaction_charges ?? 0) || 0;
            const sebi = Number(c.sebi_toc ?? c.sebi ?? 0) || 0;
            const gst = Number(c.gst || 0) || 0;
            const stamp = Number(c.stamp_duty ?? c.stamp ?? 0) || 0;
            const ipft = Number(c.ipft || 0) || 0;
            const total = Number(c.total || 0) || 0;
            return {
                id: `${dt.dateStr || 'nd'}_${turnover}_${total}_${brokerage}`,
                dateStr: dt.dateStr || '—',
                time: dt.ms || 0,
                updatedAtMs: dt.ms || 0,
                turnover,
                brokerage,
                stt,
                transactionCharges,
                sebi,
                gst,
                stamp,
                ipft,
                total,
                readOnly: true
            };
        }

        normalizeRealisedRow(raw, fyKey = '') {
            const r = raw || {};
            const symbol = String(r.symbol_name || r.symbol || '').trim();
            const exchId = Number(r.exch_id || 0);
            const segId = Number(r.seg_id || 0);
            const buyQty = Number(r.buy_qty || 0);
            const sellQty = Number(r.sell_qty || 0);
            const realizedPnl = Number(r.realized_pnl ?? r.realised_pnl ?? 0);
            return {
                id: `${fyKey || 'cur'}::${exchId}_${segId}_${symbol}_${buyQty}_${sellQty}_${realizedPnl}`,
                fyKey: fyKey || currentFyKeyIst(),
                symbol,
                exchangeName: String(r.exchange_name || ''),
                segmentName: String(r.segment_name || ''),
                exchId,
                segId,
                realizedPnl,
                buyQty,
                buyRate: Number(r.buy_rate || 0),
                sellQty,
                sellRate: Number(r.sell_rate || 0),
                isSymbolActive: r.is_symbol_active !== false,
                updatedAtMs: Date.now(),
                readOnly: true
            };
        }

        _lookupCachedLtp(symbol) {
            if (!symbol || !this.api || !this.api._quotesCache) return 0;
            const hit = this.api._quotesCache.get(symbol) || this.api._quotesCache.get(cleanSymKey(symbol));
            const val = hit && hit.data && Number(hit.data.lp || hit.data.ltp || hit.data.price || hit.data.last || hit.data.close || 0);
            return Number.isFinite(val) && val > 0 ? val : 0;
        }

        // ------------------ Read-Only REST Client ------------------

        hasApiAccessToken(acc = null) {
            const target = acc || (this.api && typeof this.api.getActiveAccount === 'function' ? this.api.getActiveAccount() : null);
            if (!target) return Boolean(this.api && this.api.token && this.api.token.includes(':'));
            const raw = String(target.apiAccessToken || '');
            const hasToken = Boolean(raw.trim()) || Boolean(this.api && this.api.token && this.api.token.includes(':'));
            if (!hasToken) return false;
            if (typeof this.api.isAccountExpired === 'function' && this.api.isAccountExpired(target)) return false;
            return true;
        }

        async _apiGet(endpoint, opts = {}) {
            const category = opts.category || 'tx';
            if (!this.api || !this.api.token || !this.api.token.includes(':')) {
                return { s: 'error', code: -15, message: 'FYERS API access token required (WebUI token alone cannot call v3 REST/WS)' };
            }

            if (this._inFlightByEndpoint.has(endpoint) && !opts.bypassDedup) {
                return await this._inFlightByEndpoint.get(endpoint);
            }

            const gate = this.rateLimiter.canAcquire(category, endpoint);
            if (!gate.allowed) {
                const isSrvLimit = gate.reason === 'backoff' && this.rateLimiter.backoffReason[category === 'data' ? 'data' : 'tx'] === 'server_limit';
                return {
                    s: 'error',
                    code: isSrvLimit ? 503 : -429,
                    serverError: isSrvLimit,
                    rateLimited: !isSrvLimit,
                    retryAfterMs: gate.retryAfterMs,
                    message: `${isSrvLimit ? 'Server limit cooldown' : `Rate limit protection (${gate.reason})`} — retry in ${Math.ceil(gate.retryAfterMs / 1000)}s`
                };
            }

            const execOnce = async () => {
                const reqStartedAt = Date.now();
                this.rateLimiter.recordRequest(category);
                const res = await fetch(`${BASE_API_URL}${endpoint}`, {
                    method: 'GET',
                    headers: { 'Authorization': this.api.token }
                });
                let data = null;
                try { data = await res.json(); } catch (_) {}

                const isRateLimit = (res && res.status === 429) || (data && (Number(data.code) === -429 || String(data.message || '').toLowerCase().includes('rate limit')));
                if (isRateLimit) {
                    const hRetryMs = Number(res.headers.get('X-Retry-After-Ms') || 0) || (Number(res.headers.get('Retry-After') || 0) * 1000);
                    const waitMs = this.rateLimiter.triggerBackoff(category, hRetryMs, 'rate_limit', endpoint);
                    this.state.lastError = `Rate limit hit (429). Paused ${Math.ceil(waitMs / 1000)}s.`;
                    return { s: 'error', code: -429, rateLimited: true, retryAfterMs: waitMs, message: this.state.lastError };
                }

                const isServerErr = (res && res.status >= 500) || (data && Number(data.code) >= 500);
                if (isServerErr) {
                    const statusNum = Number((res && res.status) || (data && data.code) || 500);
                    const s5 = this.rateLimiter.record5xx(category);
                    if (s5.triggerCooldown) {
                        this.state.lastError = `Server limit / busy (HTTP ${statusNum}). Cooldown ${Math.ceil(s5.waitMs / 1000)}s.`;
                        return { s: 'error', code: statusNum, __httpStatus: statusNum, serverError: true, rateLimited: false, retryAfterMs: s5.waitMs, message: this.state.lastError };
                    }
                    const payload5xx = (data && typeof data === 'object')
                        ? { ...data, __httpStatus: statusNum, serverError: true, retryAfterMs: s5.waitMs }
                        : { s: 'error', code: statusNum, __httpStatus: statusNum, serverError: true, retryAfterMs: s5.waitMs, message: `Server busy (HTTP ${statusNum})` };
                    return { res, data: payload5xx };
                }

                if (res && res.ok) {
                    this.rateLimiter.clear429(category, reqStartedAt, endpoint);
                }
                const httpStatus = res ? Number(res.status || 0) : 0;
                const httpOk = Boolean(res && res.ok);
                if (data && typeof data === 'object') {
                    data.__httpStatus = httpStatus;
                    data.__httpOk = httpOk;
                    if (!httpOk && data.s === 'ok') {
                        return { res, data: { s: 'error', code: httpStatus || -1, __httpStatus: httpStatus, __httpOk: false, message: data.message || `HTTP ${httpStatus || 'error'}` } };
                    }
                }
                return { res, data };
            };

            const promise = (async () => {
                try {
                    let outcome = await execOnce();
                    if (outcome.rateLimited) return outcome;

                    const { res, data } = outcome;
                    const msgLower = String((data && data.message) || '').toLowerCase();
                    const isAuthErr = (res && res.status === 401) || (data && data.s === 'error' && (Number(data.code) === -15 || Number(data.code) === -16 || msgLower.includes('token') || msgLower.includes('authenticate')));
                    if (isAuthErr) {
                        const active = this.api.getActiveAccount();
                        if (active && active.webuiRefreshToken && typeof this.api.isRefreshExpired === 'function' && !this.api.isRefreshExpired(active)) {
                            const refreshed = await this.api.refreshAccountToken(active.id, false);
                            if (refreshed && refreshed.success && this.api.token) {
                                outcome = await execOnce();
                                if (outcome.rateLimited) return outcome;
                                return outcome.data || { s: 'error', message: 'Empty response after refresh' };
                            }
                        }
                        if (typeof this.api.markActiveAccountExpired === 'function') {
                            this.api.markActiveAccountExpired('Token Expired');
                        }
                        return data || { s: 'error', code: -15, message: 'Session token expired' };
                    }

                    return data || { s: 'error', code: res ? res.status : -1, message: 'Invalid JSON response' };
                } catch (err) {
                    return { s: 'error', code: -1, message: err && err.message ? err.message : 'Network error' };
                } finally {
                    this._inFlightByEndpoint.delete(endpoint);
                }
            })();

            this._inFlightByEndpoint.set(endpoint, promise);
            return await promise;
        }

        _setSyncProgress(patch = {}, emitProgress = true) {
            const prev = (this.state.historyMeta && this.state.historyMeta.syncState) || {};
            const nextState = { ...prev, ...patch };
            if (prev.active && nextState.active && Number.isFinite(Number(prev.pct)) && Number.isFinite(Number(patch.pct))) {
                nextState.pct = Math.max(Number(prev.pct || 0), Math.min(100, Number(patch.pct)));
            }
            this.state.historyMeta.syncState = nextState;
            const txt = patch.label !== undefined
                ? String(patch.label || '')
                : (nextState.active ? String(this.state.historyMeta.syncProgress || '') : '');
            this.state.historyMeta.syncProgress = txt;
            if (emitProgress) {
                this._emit('fyers_history_progress', {
                    historyMeta: { ...this.state.historyMeta, syncState: { ...nextState } }
                });
            }
        }

        async _waitWithCountdown(waitMs, accountKey, reasonLabel = 'Rate limit cooldown', respectUserPause = true) {
            const totalWait = Math.max(0, Number(waitMs || 0));
            if (totalWait <= 0) return true;
            const endAt = Date.now() + totalWait;
            const showCountdown = totalWait >= 1200;
            const prevSync = { ...(this.state.historyMeta.syncState || {}) };
            while (Date.now() < endAt) {
                if (accountKey && this._getCacheKey() !== accountKey) return false;
                if (respectUserPause && this._historySyncUserPaused) return false;
                const remMs = Math.max(0, endAt - Date.now());
                if (showCountdown && remMs > 200) {
                    const sec = Math.max(1, Math.ceil(remMs / 1000));
                    const pctStr = prevSync.pct > 0 ? ` · ${Math.round(prevSync.pct)}%` : '';
                    this._setSyncProgress({
                        paused: true,
                        pauseReason: reasonLabel,
                        cooldownSec: sec,
                        label: `${reasonLabel} — resuming in ${sec}s${pctStr}`
                    }, true);
                }
                const slice = Math.min(remMs, showCountdown ? 950 : remMs);
                if (slice > 0) await new Promise((r) => setTimeout(r, slice));
            }
            if (showCountdown) {
                this._setSyncProgress({ paused: false, pauseReason: '', cooldownSec: 0 }, true);
            }
            return !(respectUserPause && this._historySyncUserPaused) && (!accountKey || this._getCacheKey() === accountKey);
        }

        async _reportGet(endpoint, opts = {}) {
            const run = async () => {
                const accountKey = opts.accountKey || '';
                if (opts.respectUserPause !== false && this._historySyncUserPaused) {
                    return { s: 'error', aborted: true, userPaused: true, message: 'Sync paused by user' };
                }
                if (accountKey && this._getCacheKey() !== accountKey) {
                    return { s: 'error', aborted: true, message: 'Account changed' };
                }
                const delay = this.rateLimiter.getNextReportDelayMs(opts.category || 'tx');
                if (delay.waitMs > 0) {
                    const rLabel = delay.reason === 'server_limit'
                        ? 'Server limit cooldown'
                        : (delay.reason && delay.reason !== 'pacing' ? 'API rate-limit cooldown' : '');
                    const ok = await this._waitWithCountdown(delay.waitMs, accountKey, rLabel || 'Pacing requests', opts.respectUserPause !== false);
                    if (!ok) {
                        return { s: 'error', aborted: true, userPaused: this._historySyncUserPaused, message: this._historySyncUserPaused ? 'Sync paused' : 'Account changed' };
                    }
                }
                const res = await this._apiGet(endpoint, opts);
                this.rateLimiter.recordReportComplete();
                return res;
            };
            const prev = this._reportQueue || Promise.resolve();
            const next = prev.then(run, run);
            this._reportQueue = next.catch(() => {});
            return await next;
        }

        _appendUnmergedById(existingList, incomingList, keyField) {
            if (!Array.isArray(incomingList) || !incomingList.length) return existingList || [];
            const idxMap = new Map();
            const out = Array.isArray(existingList) ? existingList.slice() : [];
            for (let i = 0; i < out.length; i++) {
                const k = String((out[i] && (out[i][keyField] || out[i].id || out[i].ticket)) || '');
                if (k) idxMap.set(k, i);
            }
            for (const item of incomingList) {
                if (!item) continue;
                const k = String(item[keyField] || item.id || item.ticket || '');
                if (!k) continue;
                const idx = idxMap.get(k);
                if (idx !== undefined) out[idx] = { ...out[idx], ...item };
                else {
                    idxMap.set(k, out.length);
                    out.push(item);
                }
            }
            return out;
        }

        _commitHistoryArrays(sortField = 'all') {
            if (sortField === 'all' || sortField === 'trades') {
                this.state.historyTrades = this._mergeById(this.state.historyTrades, [], 'tradeNumber');
            }
            if (sortField === 'all' || sortField === 'orders') {
                this.state.historyOrders = this._mergeById(this.state.historyOrders, [], 'id_fyers');
            }
            if (sortField === 'all' || sortField === 'reports') {
                this.state.historyLedger = this._mergeById(this.state.historyLedger, [], 'id');
                this.state.historyCharges = this._mergeById(this.state.historyCharges, [], 'id');
                this.state.historyRealisedPnl = this._mergeById(this.state.historyRealisedPnl, [], 'id');
                this._recomputeReportsAggregateSummary();
            }
        }

        pauseHistorySync() {
            this._historySyncUserPaused = true;
            const prev = (this.state.historyMeta && this.state.historyMeta.syncState) || {};
            this._setSyncProgress({
                active: Boolean(this.state.historyMeta.loading || this.state.historyMeta.reportsLoading),
                paused: true,
                userPaused: true,
                pauseReason: 'user_paused',
                cooldownSec: 0,
                label: `Sync paused by user (${Math.round(prev.pct || 0)}%)`
            }, true);
        }

        resumeHistorySync() {
            this._historySyncUserPaused = false;
            return this.syncAllHistoricalReports({ includeBackfill: true, respectUserPause: true }).catch(() => {});
        }

        async fetchProfile(opts = {}) {
            if (this._restorePromise) {
                try { await this._restorePromise; } catch (_) {}
            }
            const now = Date.now();
            if (!opts.force && this.state.profile && this._profileSavedAt && (now - this._profileSavedAt) < PROFILE_CACHE_TTL_MS) {
                return { s: 'ok', cached: true, data: this.state.profile };
            }
            const data = await this._apiGet('/profile');
            if (data && data.s === 'ok' && data.data) {
                this.state.profile = this.normalizeProfile(data.data);
                this._profileSavedAt = Date.now();
                this._saveSnapshotCache();
                this._emit('fyers_profile_updated', { profile: this.state.profile });
            }
            return data;
        }

        async fetchFunds(opts = {}) {
            return this._dedupeGet('funds', 1800, async () => {
            const data = await this._apiGet('/funds');
            if (data && data.s === 'ok' && Array.isArray(data.fund_limit)) {
                this.state.funds = this.normalizeFunds(data);
                this.state.lastUpdatedMs = Date.now();
                this._emit('fyers_funds_updated', { funds: this.state.funds });
            }
            return data;
            }, opts);
        }

        _dedupeGet(key, ttlMs, fn, opts) {
            this._getInFlight = this._getInFlight || new Map(); this._getLastAt = this._getLastAt || new Map();
            if (!opts?.force && this._getInFlight.has(key)) return this._getInFlight.get(key);
            if (!opts?.force && (Date.now() - (this._getLastAt.get(key) || 0)) < ttlMs) return Promise.resolve({ s: 'ok', cached: true });
            const p = Promise.resolve().then(fn).finally(() => { this._getInFlight.delete(key); this._getLastAt.set(key, Date.now()); });
            this._getInFlight.set(key, p); return p;
        }
        async fetchPositions(opts = {}) {
            return this._dedupeGet('positions', 1800, async () => {
            const data = await this._apiGet('/positions');
            if (data && data.s === 'ok') {
                const rawList = Array.isArray(data.netPositions) ? data.netPositions : [];
                this.state.positions = rawList.map((p, i) => this.normalizePosition(p, i));
                if (global.TVFyersHistoryReconcile && this.state.trades.length) global.TVFyersHistoryReconcile.reconcileTradesWithPositions(this.state.trades, this.state.positions);
                this.state.positionsOverall = data.overall || {
                    count_total: this.state.positions.length,
                    count_open: this.state.positions.filter((p) => p.netQty !== 0).length,
                    pl_total: this.state.positions.reduce((s, p) => s + p.pl, 0),
                    pl_realized: this.state.positions.reduce((s, p) => s + p.realized_profit, 0),
                    pl_unrealized: this.state.positions.reduce((s, p) => s + p.unrealized_profit, 0)
                };
                this.state.lastUpdatedMs = Date.now();
                this._syncDataWsSubscriptions();
                this._emit('fyers_positions_updated', { positions: this.state.positions, overall: this.state.positionsOverall });
            }
            return data;
            }, opts);
        }

        async fetchOrders(opts = {}) {
            return this._dedupeGet('orders', 1800, async () => {
            const data = await this._apiGet('/orders');
            if (data && data.s === 'ok') {
                const rawList = Array.isArray(data.orderBook) ? data.orderBook : [];
                const norm = rawList.map((o) => this.normalizeOrder(o));
                norm.sort((a, b) => (b.updatedAtMs || 0) - (a.updatedAtMs || 0));
                this.state.allOrders = norm;
                this.state.orders = norm.filter((o) => o.isWorking);
                this.state.lastUpdatedMs = Date.now();
                this._syncDataWsSubscriptions();
                this._emit('fyers_orders_updated', { orders: this.state.orders, allOrders: this.state.allOrders });
            }
            return data;
            }, opts);
        }

        async fetchTradebook(opts = {}) {
            return this._dedupeGet('tradebook', 1800, async () => {
            const data = await this._apiGet('/tradebook');
            if (data && data.s === 'ok') {
                const rawList = Array.isArray(data.tradeBook) ? data.tradeBook : [];
                const norm = rawList.map((t) => this.normalizeTrade(t));
                norm.sort((a, b) => (b.updatedAtMs || 0) - (a.updatedAtMs || 0));
                this.state.trades = norm;
                this.state.lastUpdatedMs = Date.now();
                this._emit('fyers_trades_updated', { trades: this.state.trades });
            }
            return data;
            }, opts);
        }

        async fetchHoldings(opts = {}) {
            const now = Date.now();
            if (!opts.force && this._holdingsSavedAt && (now - this._holdingsSavedAt) < HOLDINGS_CACHE_TTL_MS && this.state.holdings.length > 0) {
                return { s: 'ok', cached: true, holdings: this.state.holdings, overall: this.state.holdingsOverall };
            }
            const data = await this._apiGet('/holdings');
            if (data && data.s === 'ok') {
                const rawList = Array.isArray(data.holdings) ? data.holdings : [];
                this.state.holdings = rawList.map((h) => this.normalizeHolding(h));
                this.state.holdingsOverall = data.overall || {
                    count_total: this.state.holdings.length,
                    total_investment: this.state.holdings.reduce((s, h) => s + (h.quantity * h.costPrice), 0),
                    total_current_value: this.state.holdings.reduce((s, h) => s + h.marketVal, 0),
                    total_pl: this.state.holdings.reduce((s, h) => s + h.pl, 0),
                    pnl_perc: 0
                };
                this._holdingsSavedAt = Date.now();
                this.state.lastUpdatedMs = Date.now();
                this._syncDataWsSubscriptions();
                this._saveSnapshotCache();
                this._emit('fyers_holdings_updated', { holdings: this.state.holdings, overall: this.state.holdingsOverall });
            }
            return data;
        }

        _buildReportQuery(opts = {}, includeStatus = false) {
            const p = new URLSearchParams();
            const pageNo = Math.max(1, Number(opts.pageNo || this.state.historyMeta.pageNo || 1));
            const pageSize = Math.min(500, Math.max(1, Number(opts.pageSize || this.state.historyMeta.pageSize || 100)));
            p.set('page_no', String(pageNo));
            p.set('page_size', String(pageSize));
            const fromDate = opts.fromDate !== undefined ? String(opts.fromDate || '').trim() : String(this.state.historyMeta.fromDate || '').trim();
            const toDate = opts.toDate !== undefined ? String(opts.toDate || '').trim() : String(this.state.historyMeta.toDate || '').trim();
            if (fromDate) p.set('from_date', fromDate);
            if (toDate) p.set('to_date', toDate);
            p.set('segment_type', String(opts.segmentType !== undefined ? opts.segmentType : 0));
            p.set('exchange_type', String(opts.exchangeType !== undefined ? opts.exchangeType : 0));
            if (includeStatus) p.set('status', String(opts.status !== undefined ? opts.status : 0));
            if (opts.symbol && String(opts.symbol).trim()) p.set('symbol', String(opts.symbol).trim());
            return { qs: p.toString(), pageNo, pageSize, fromDate, toDate };
        }

        async fetchTradeHistory(opts = {}) {
            const { qs, pageNo, pageSize, fromDate, toDate } = this._buildReportQuery(opts, false);
            const data = await this._reportGet(`/trade-history?${qs}`, {
                accountKey: opts.accountKey || '',
                respectUserPause: opts.respectUserPause !== false
            });
            if (data && data.s === 'ok') {
                const rawList = Array.isArray(data.data) ? data.data : [];
                const norm = rawList.map((r) => this.normalizeHistoryTrade(r));
                const deferred = Boolean(opts.deferCommit);
                if (deferred) {
                    this.state.historyTrades = this._appendUnmergedById(this.state.historyTrades, norm, 'tradeNumber');
                } else {
                    this.state.historyTrades = (opts.replace || (fromDate || toDate)) && opts.merge !== true
                        ? norm.sort((a, b) => (b.updatedAtMs || 0) - (a.updatedAtMs || 0))
                        : this._mergeById(this.state.historyTrades, norm, 'tradeNumber');
                    if (opts.merge) {
                        this._saveHistoryCache();
                    } else if (!fromDate && !toDate && pageNo === 1) {
                        this._saveHistoryCache();
                    }
                }
                Object.assign(this.state.historyMeta, {
                    fromDate,
                    toDate,
                    pageNo,
                    pageSize,
                    loadedOnce: true,
                    hasMoreTrades: rawList.length >= pageSize,
                    error: ''
                });
                if (!deferred) {
                    this._emit('fyers_history_updated', {
                        historyTrades: this.state.historyTrades,
                        historyOrders: this.state.historyOrders,
                        historyMeta: { ...this.state.historyMeta }
                    });
                }
            } else if (data && data.message && !(opts.merge && (data.rateLimited || data.aborted))) {
                this.state.historyMeta.error = String(data.message);
            }
            return data;
        }

        async fetchOrderHistory(opts = {}) {
            const { qs, pageNo, pageSize, fromDate, toDate } = this._buildReportQuery(opts, true);
            const data = await this._reportGet(`/order-history?${qs}`, {
                accountKey: opts.accountKey || '',
                respectUserPause: opts.respectUserPause !== false
            });
            if (data && data.s === 'ok') {
                const rawList = Array.isArray(data.data) ? data.data : [];
                const norm = rawList.map((r) => this.normalizeHistoryOrder(r));
                const deferred = Boolean(opts.deferCommit);
                if (deferred) {
                    this.state.historyOrders = this._appendUnmergedById(this.state.historyOrders, norm, 'id_fyers');
                } else {
                    this.state.historyOrders = (opts.replace || (fromDate || toDate)) && opts.merge !== true
                        ? norm.sort((a, b) => (b.updatedAtMs || 0) - (a.updatedAtMs || 0))
                        : this._mergeById(this.state.historyOrders, norm, 'id_fyers');
                    if (opts.merge) {
                        this._saveHistoryCache();
                    } else if (!fromDate && !toDate && pageNo === 1) {
                        this._saveHistoryCache();
                    }
                }
                Object.assign(this.state.historyMeta, {
                    fromDate,
                    toDate,
                    pageNo,
                    pageSize,
                    loadedOnce: true,
                    hasMoreOrders: rawList.length >= pageSize,
                    error: ''
                });
                if (!deferred) {
                    this._emit('fyers_history_updated', {
                        historyTrades: this.state.historyTrades,
                        historyOrders: this.state.historyOrders,
                        historyMeta: { ...this.state.historyMeta }
                    });
                }
            } else if (data && data.message && !(opts.merge && (data.rateLimited || data.aborted))) {
                this.state.historyMeta.error = String(data.message);
            }
            return data;
        }

        async fetchLedgerHistory(opts = {}) {
            const p = new URLSearchParams();
            const pageNo = Math.max(1, Number(opts.pageNo || 1));
            const pageSize = Math.min(500, Math.max(1, Number(opts.pageSize || 100)));
            p.set('page_no', String(pageNo));
            p.set('page_size', String(pageSize));
            if (opts.fromDate) p.set('from_date', String(opts.fromDate));
            if (opts.toDate) p.set('to_date', String(opts.toDate));
            p.set('segment_type', String(opts.segmentType !== undefined ? opts.segmentType : 0));
            const data = await this._reportGet(`/ledger-history?${p.toString()}`, {
                accountKey: opts.accountKey || '',
                respectUserPause: opts.respectUserPause !== false
            });
            if (data && data.s === 'ok') {
                const rawList = Array.isArray(data.data) ? data.data : [];
                const norm = rawList.map((r, i) => this.normalizeLedgerEntry(r, (pageNo - 1) * pageSize + i));
                if (opts.deferCommit && !opts.replace) {
                    this.state.historyLedger = this._appendUnmergedById(this.state.historyLedger, norm, 'id');
                } else {
                    this.state.historyLedger = opts.replace
                        ? norm.sort((a, b) => (b.time || 0) - (a.time || 0))
                        : this._mergeById(this.state.historyLedger, norm, 'id');
                }
                if (data.summary_data && typeof data.summary_data === 'object') {
                    const fyK = opts.fyKey || currentFyKeyIst();
                    this.state.reportsSummary.byFy = this.state.reportsSummary.byFy || {};
                    this.state.reportsSummary.byFy[fyK] = { ...(this.state.reportsSummary.byFy[fyK] || {}), ledgerSummary: data.summary_data };
                    if (!opts.deferCommit) this._recomputeReportsAggregateSummary();
                }
                this.state.historyMeta.reportsLoadedOnce = true;
                this.state.historyMeta.reportsError = '';
            }
            return data;
        }

        async fetchChargesHistory(opts = {}) {
            const { qs } = this._buildReportQuery(opts, false);
            const data = await this._reportGet(`/charges-history?${qs}`, {
                accountKey: opts.accountKey || '',
                respectUserPause: opts.respectUserPause !== false
            });
            if (data && data.s === 'ok') {
                const rawList = Array.isArray(data.data) ? data.data : [];
                const norm = rawList.map((r) => this.normalizeChargeRow(r));
                if (opts.deferCommit && !opts.replace) {
                    this.state.historyCharges = this._appendUnmergedById(this.state.historyCharges, norm, 'id');
                } else {
                    this.state.historyCharges = opts.replace
                        ? norm.sort((a, b) => (b.time || 0) - (a.time || 0))
                        : this._mergeById(this.state.historyCharges, norm, 'id');
                }
                if (data.summary_data && typeof data.summary_data === 'object') {
                    const fyK = opts.fyKey || currentFyKeyIst();
                    this.state.reportsSummary.byFy = this.state.reportsSummary.byFy || {};
                    this.state.reportsSummary.byFy[fyK] = { ...(this.state.reportsSummary.byFy[fyK] || {}), chargesSummary: data.summary_data };
                    if (!opts.deferCommit) this._recomputeReportsAggregateSummary();
                }
                this.state.historyMeta.reportsLoadedOnce = true;
                this.state.historyMeta.reportsError = '';
            }
            return data;
        }

        async fetchRealisedPnlHistory(opts = {}) {
            const { qs } = this._buildReportQuery(opts, false);
            const fyK = opts.fyKey || currentFyKeyIst();
            const data = await this._reportGet(`/realised-pnl-history?${qs}`, {
                accountKey: opts.accountKey || '',
                respectUserPause: opts.respectUserPause !== false
            });
            if (data && data.s === 'ok') {
                const rawList = Array.isArray(data.data) ? data.data : [];
                const norm = rawList.map((r) => this.normalizeRealisedRow(r, fyK));
                if (opts.deferCommit && !opts.replace) {
                    this.state.historyRealisedPnl = this._appendUnmergedById(this.state.historyRealisedPnl, norm, 'id');
                } else {
                    this.state.historyRealisedPnl = opts.replace
                        ? norm
                        : this._mergeById(this.state.historyRealisedPnl, norm, 'id');
                }
                if (data.summary_data && typeof data.summary_data === 'object') {
                    this.state.reportsSummary.byFy = this.state.reportsSummary.byFy || {};
                    this.state.reportsSummary.byFy[fyK] = { ...(this.state.reportsSummary.byFy[fyK] || {}), realisedSummary: data.summary_data };
                    if (!opts.deferCommit) this._recomputeReportsAggregateSummary();
                }
                this.state.historyMeta.reportsLoadedOnce = true;
                this.state.historyMeta.reportsError = '';
            }
            return data;
        }

        _recomputeReportsAggregateSummary() {
            const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
            const rawByFy = (this.state.reportsSummary && this.state.reportsSummary.byFy) || {};
            const byFy = {};
            for (const [rawK, val] of Object.entries(rawByFy)) {
                const nk = normalizeFyKey(rawK);
                byFy[nk] = { ...(byFy[nk] || {}), ...(val || {}) };
            }
            this.state.reportsSummary.byFy = byFy;

            const realisedRowSumsByFy = {};
            for (const row of (this.state.historyRealisedPnl || [])) {
                const fk = normalizeFyKey(row.fyKey || currentFyKeyIst());
                realisedRowSumsByFy[fk] = (realisedRowSumsByFy[fk] || 0) + Number(row.realizedPnl || 0);
            }
            const chargesRowSumsByFy = {};
            for (const c of (this.state.historyCharges || [])) {
                const ds = String(c.dateStr || c.date || '').trim();
                const fk = fyKeyForDateStr(ds);
                const cur = chargesRowSumsByFy[fk] || { brok: 0, total: 0 };
                cur.brok += Number(c.brokerage || 0);
                cur.total += Number(c.total || 0);
                chargesRowSumsByFy[fk] = cur;
            }
            const nonTradeByFy = {};
            let totalNonTradeFees = 0;
            let totalNonTradeCount = 0;
            for (const le of (this.state.historyLedger || [])) {
                const cat = classifyFyersLedgerEntry(le);
                if (cat.id !== 'dp_charges' && cat.id !== 'charges_fees') continue;
                const delta = Number(le.credit || 0) - Number(le.debit || 0);
                const fk = fyKeyForDateStr(le.dateStr || normalizeIstDayStr(le.time || 0));
                const cur = nonTradeByFy[fk] || { net: 0, count: 0 };
                cur.net += delta;
                cur.count += 1;
                nonTradeByFy[fk] = cur;
                totalNonTradeFees += delta;
                totalNonTradeCount += 1;
            }

            const fyKeySet = new Set([...Object.keys(byFy), ...Object.keys(realisedRowSumsByFy), ...Object.keys(chargesRowSumsByFy)]);
            const fyKeys = Array.from(fyKeySet).sort();

            let grossPnl = 0;
            let chargesInRealised = 0;
            let netRealised = 0;
            let hasRealised = false;
            let totBrok = 0;
            let totTaxes = 0;
            let grandChg = 0;
            let hasCharges = false;

            for (const fk of fyKeys) {
                const entry = byFy[fk] = byFy[fk] || {};
                const rs = entry.realisedSummary || null;
                const cs = entry.chargesSummary || null;
                const cFromRows = chargesRowSumsByFy[fk] || null;
                const rowGross = realisedRowSumsByFy[fk];

                let fyBrok = 0;
                let fyTaxes = 0;
                let fyChg = 0;
                let fyHasChg = false;
                if (cFromRows) {
                    fyHasChg = true;
                    fyBrok = r2(cFromRows.brok);
                    fyChg = r2(cFromRows.total);
                    fyTaxes = r2(Math.max(0, fyChg - fyBrok));
                } else if (cs) {
                    fyHasChg = true;
                    fyBrok = r2(cs.total_brokerage || 0);
                    fyTaxes = r2(cs.total_taxes_and_charges || 0);
                    fyChg = r2(cs.grand_total || 0);
                }
                if (fyHasChg) {
                    hasCharges = true;
                    totBrok += fyBrok;
                    totTaxes += fyTaxes;
                    grandChg += fyChg;
                }

                let fyGross = null;
                let fyNet = null;
                let fyHasReal = false;
                if (rs) {
                    fyHasReal = true;
                    const apiGross = rs.gross_realised_pnl ?? rs.gross_realized_pnl ?? rs.gross_pnl ?? rs.realised_pnl ?? rs.realized_pnl;
                    const apiNet = rs.net_realised_pnl ?? rs.net_realized_pnl;
                    const apiChg = Number(rs.total_charges || 0);
                    if (apiGross != null && (Number(apiGross) !== 0 || !(Math.abs(Number(rowGross || 0)) > 0.001))) {
                        fyGross = r2(apiGross);
                    } else if (rowGross !== undefined) {
                        fyGross = r2(rowGross);
                    } else if (apiNet != null && fyHasChg) {
                        fyGross = r2(Number(apiNet) + (apiChg || fyChg));
                    } else {
                        fyGross = 0;
                    }
                    const effChg = apiChg > 0 ? apiChg : fyChg;
                    if (apiNet != null && Number(apiNet) !== 0 && !(rowGross !== undefined && Math.abs(fyGross - Number(rowGross)) > 0.01)) {
                        fyNet = r2(apiNet);
                    } else {
                        fyNet = r2(fyGross - effChg);
                    }
                } else if (rowGross !== undefined) {
                    fyHasReal = true;
                    fyGross = r2(rowGross);
                    fyNet = r2(fyGross - fyChg);
                }
                if (fyHasReal) {
                    hasRealised = true;
                    grossPnl += fyGross;
                    chargesInRealised += fyChg;
                    netRealised += fyNet;
                }
                const ls = entry.ledgerSummary || null;
                const bounds = fyBoundsFromKey(fk);
                const nt = nonTradeByFy[fk] || { net: 0, count: 0 };
                entry.computed = {
                    fromDate: bounds.fromDate,
                    toDate: bounds.toDate,
                    hasRealised: fyHasReal,
                    grossRealised: fyHasReal ? fyGross : 0,
                    totalCharges: fyChg,
                    brokerage: fyBrok,
                    taxes: fyTaxes,
                    netRealised: fyHasReal ? fyNet : 0,
                    ledgerOpen: ls ? r2(ls.opening_balance || 0) : null,
                    ledgerClose: ls ? r2(ls.closing_balance || 0) : null,
                    fundsAdded: ls ? r2(ls.funds_added || 0) : null,
                    fundsWithdrawn: ls ? r2(ls.funds_withdrawn || 0) : null,
                    nonTradeFees: r2(nt.net),
                    nonTradeCount: nt.count
                };
            }
            if (hasRealised && chargesInRealised === 0 && hasCharges) {
                chargesInRealised = grandChg;
                netRealised = grossPnl - grandChg;
            }

            let openBal = 0;
            let closeBal = 0;
            let fundsAdded = 0;
            let fundsWithdrawn = 0;
            let totalCredits = 0;
            let totalDebits = 0;
            let hasLedger = false;
            for (let i = 0; i < fyKeys.length; i++) {
                const ls = byFy[fyKeys[i]] && byFy[fyKeys[i]].ledgerSummary;
                if (!ls) continue;
                if (!hasLedger) openBal = Number(ls.opening_balance || 0);
                hasLedger = true;
                closeBal = Number(ls.closing_balance || closeBal);
                fundsAdded += Number(ls.funds_added || 0);
                fundsWithdrawn += Number(ls.funds_withdrawn || 0);
                totalCredits += Number(ls.total_credits || 0);
                totalDebits += Number(ls.total_debits || 0);
            }
            if (!hasLedger && this.state.historyLedger.length > 0) {
                hasLedger = true;
                const newest = this.state.historyLedger[0];
                const oldest = this.state.historyLedger[this.state.historyLedger.length - 1];
                closeBal = Number(newest.runningBalance || 0);
                // Opening balance is the balance BEFORE the oldest chronological entry was posted
                openBal = Number(oldest.runningBalance || 0) - Number(oldest.credit || 0) + Number(oldest.debit || 0);
                for (const le of this.state.historyLedger) {
                    totalCredits += Number(le.credit || 0);
                    totalDebits += Number(le.debit || 0);
                    const cat = classifyFyersLedgerEntry(le);
                    if (cat.id === 'funds_in') fundsAdded += le.credit;
                    if (cat.id === 'funds_out') fundsWithdrawn += le.debit;
                }
            }

            this.state.reportsSummary.realised = hasRealised ? { gross_realised_pnl: r2(grossPnl), total_charges: r2(chargesInRealised), net_realised_pnl: r2(netRealised) } : null;
            this.state.reportsSummary.charges = hasCharges ? { total_brokerage: r2(totBrok), total_taxes_and_charges: r2(totTaxes), grand_total: r2(grandChg) } : null;
            this.state.reportsSummary.ledger = hasLedger ? {
                opening_balance: r2(openBal),
                closing_balance: r2(closeBal),
                funds_added: r2(fundsAdded),
                funds_withdrawn: r2(fundsWithdrawn),
                net_funds_flow: r2(fundsAdded - fundsWithdrawn),
                actual_net_change: r2(closeBal - openBal),
                non_trade_fees: r2(totalNonTradeFees),
                non_trade_count: totalNonTradeCount,
                total_credits: r2(totalCredits),
                total_debits: r2(totalDebits)
            } : null;
        }

        async syncOfficialReports(opts = {}) {
            const active = this.api.getActiveAccount();
            if (!active || !this.hasApiAccessToken(active)) {
                return { success: false, error: 'FYERS API access token required' };
            }
            if (this._officialReportsPromise) return await this._officialReportsPromise;
            if (opts.respectUserPause && this._historySyncUserPaused) {
                return { success: false, paused: true };
            }

            const accountKey = this._getCacheKey(active);
            const sm = this._historySyncMeta || {};
            const now = Date.now();
            const curHealth = this._computeSyncHealth();
            const hasIncompleteReports = Boolean(!curHealth.reportsAllComplete || curHealth.failedCount > 0 || curHealth.partialCount > 0);
            if (!opts.force && !opts.forceFull && !opts.onlyFailed && !hasIncompleteReports && sm.reportsSyncedAt && (now - sm.reportsSyncedAt) < HISTORY_INC_COOLDOWN_MS && (this.state.historyLedger.length || this.state.historyRealisedPnl.length || this.state.historyCharges.length)) {
                return { success: true, cached: true, syncHealth: curHealth };
            }

            const manageOwnProgress = !this._eagerHistoryPromise;
            this._officialReportsPromise = (async () => {
                this.state.historyMeta.reportsLoading = true;
                this.state.historyMeta.reportsError = '';
                const curFyStart = currentFyStartYearIst();
                const fyNow = currentFyKeyIst();
                const todayIst = todayIstKey();
                const windows = [{ fyKey: fyNow, fromDate: `${curFyStart}-04-01`, toDate: todayIst, always: true }];
                if (opts.includeBackfill !== false) {
                    const fyCounts = sm.fyCounts || {};
                    const existingMan = sm.syncManifest || {};
                    let cachedEmptyStreak = 0;
                    for (let yr = curFyStart - 1; yr >= Math.max(2016, curFyStart - 10); yr--) {
                        const b = fyBoundsForStartYear(yr);
                        if (opts.onlyFailed && !existingMan[b.fyKey]) {
                            continue;
                        }
                        const trC = this._getManifestCell(b.fyKey, 'trades');
                        const orC = this._getManifestCell(b.fyKey, 'orders');
                        const reC = this._getManifestCell(b.fyKey, 'realised');
                        const chC = this._getManifestCell(b.fyKey, 'charges');
                        const leC = this._getManifestCell(b.fyKey, 'ledger');
                        // Skip settled prior FY only if BOTH tradebook & all 3 report endpoints were ALREADY verified HTTP 200 with 0 rows
                        if (!opts.forceFull &&
                            trC && trC.status === 'verified' && Number(trC.rowCount || 0) === 0 &&
                            orC && orC.status === 'verified' && Number(orC.rowCount || 0) === 0 &&
                            reC && reC.status === 'verified' && Number(reC.rowCount || 0) === 0 &&
                            chC && chC.status === 'verified' && Number(chC.rowCount || 0) === 0 &&
                            leC && leC.status === 'verified' && Number(leC.rowCount || 0) === 0 &&
                            Number(fyCounts[b.fyKey] || 0) === 0) {
                            cachedEmptyStreak++;
                            if (cachedEmptyStreak >= 2 && !opts.onlyFailed) break;
                            continue;
                        }
                        cachedEmptyStreak = 0;
                        windows.push({ ...b, always: false });
                    }
                }

                const shouldRunEp = (win, ep) => {
                    if (opts.forceFull) return true;
                    const cell = this._getManifestCell(win.fyKey, ep);
                    if (!cell || cell.status !== 'verified') {
                        if (cell && cell.status === 'failed' && !opts.force && !opts.forceRetryFailed && cell.lastAttemptAt && (Date.now() - Number(cell.lastAttemptAt)) < 15 * 60 * 1000) {
                            return false;
                        }
                        return true;
                    }
                    if (opts.onlyFailed) return false;
                    // Locked past closed FY already verified HTTP 200 across all pages -> 0 API calls
                    if (!win.always && isClosedFySettledIst(win.fyKey, todayIst)) return false;
                    // Open current FY or recent April settlement window: respect cooldown unless forced
                    if (opts.force) return true;
                    return !cell.verifiedAt || (Date.now() - Number(cell.verifiedAt || 0)) >= REPORTS_RECHECK_COOLDOWN_MS;
                };

                const todoWins = windows.filter((w) => ['realised', 'charges', 'ledger'].some((ep) => shouldRunEp(w, ep)));
                const repTotalSteps = Math.max(1, todoWins.length * 3);
                const basePct = Number.isFinite(Number(opts.progressBasePct)) ? Number(opts.progressBasePct) : 0;
                const spanPct = Number.isFinite(Number(opts.progressSpanPct)) ? Number(opts.progressSpanPct) : 100;
                let repDoneSteps = 0;

                if (manageOwnProgress && todoWins.length > 0) {
                    this._setSyncProgress({
                        active: true,
                        paused: false,
                        userPaused: false,
                        phase: 'reports',
                        doneUnits: 0,
                        totalUnits: repTotalSteps,
                        pct: 4,
                        currentFy: fyNow,
                        label: opts.onlyFailed ? `Retrying missing P&L & reports (${fyNow})…` : `Syncing P&L & Ledger (${fyNow})…`
                    }, true);
                }

                try {
                    const summaryKeyForEp = {
                        realised: 'realisedSummary',
                        charges: 'chargesSummary',
                        ledger: 'ledgerSummary'
                    };
                    const paginateReport = async (epName, fn, win, labelName) => {
                        let page = 1;
                        let totalRows = 0;
                        let lastHttpStatus = 0;
                        let lastSummary = null;
                        const maxPages = 100;
                        while (page <= maxPages) {
                            if (this._getCacheKey() !== accountKey) return { s: 'error', aborted: true };
                            if (this._historySyncUserPaused && opts.respectUserPause !== false) return { s: 'error', aborted: true, userPaused: true };
                            const pctNow = basePct + Math.round((repDoneSteps / repTotalSteps) * spanPct);
                            this._setSyncProgress({
                                active: true,
                                paused: false,
                                phase: 'reports',
                                currentFy: win.fyKey,
                                pct: Math.max(2, Math.min(99, pctNow)),
                                label: `Syncing ${win.fyKey} ${labelName}${page > 1 ? ` p.${page}` : ''} (${Math.round(Math.min(99, pctNow))}%)`
                            }, true);
                            const res = await this._callHistoryWithRetry(fn, {
                                fromDate: win.fromDate,
                                toDate: win.toDate,
                                fyKey: win.fyKey,
                                pageNo: page,
                                pageSize: 100,
                                deferCommit: true,
                                accountKey,
                                respectUserPause: opts.respectUserPause !== false
                            }, accountKey, 3);
                            lastHttpStatus = Number((res && (res.__httpStatus || res.code)) || 0);
                            if (res && res.aborted) return res;
                            if (!isVerified200Array(res)) {
                                const errMsg = (res && res.message) || `HTTP ${lastHttpStatus || 'error'} on ${labelName}`;
                                this._setManifestCell(win.fyKey, epName, {
                                    status: (page > 1) ? 'partial' : 'failed',
                                    httpStatus: lastHttpStatus,
                                    verifiedAt: 0,
                                    lastAttemptAt: Date.now(),
                                    pagesFetched: Math.max(0, page - 1),
                                    rowCount: totalRows,
                                    summaryPresent: false,
                                    fromDate: win.fromDate,
                                    toDate: win.toDate,
                                    error: String(errMsg)
                                });
                                return res || { s: 'error', message: errMsg };
                            }
                            lastHttpStatus = Number((res && res.__httpStatus) || 200);
                            if (res.summary_data && typeof res.summary_data === 'object') {
                                lastSummary = res.summary_data;
                            }
                            const len = res.data.length;
                            totalRows += len;
                            if (len < 100) {
                                if (lastSummary) {
                                    this.state.reportsSummary.byFy = this.state.reportsSummary.byFy || {};
                                    this.state.reportsSummary.byFy[win.fyKey] = {
                                        ...(this.state.reportsSummary.byFy[win.fyKey] || {}),
                                        [summaryKeyForEp[epName]]: lastSummary
                                    };
                                }
                                this._setManifestCell(win.fyKey, epName, {
                                    status: 'verified',
                                    httpStatus: lastHttpStatus || 200,
                                    verifiedAt: Date.now(),
                                    lastAttemptAt: Date.now(),
                                    pagesFetched: page,
                                    rowCount: totalRows,
                                    summaryPresent: Boolean(lastSummary),
                                    fromDate: win.fromDate,
                                    toDate: win.toDate,
                                    error: ''
                                });
                                return { ...res, _allPagesComplete: true, _rowCount: totalRows };
                            }
                            page++;
                            await new Promise((r) => setTimeout(r, 16));
                        }
                        this._setManifestCell(win.fyKey, epName, {
                            status: 'truncated',
                            httpStatus: lastHttpStatus || 200,
                            verifiedAt: 0,
                            lastAttemptAt: Date.now(),
                            pagesFetched: maxPages,
                            rowCount: totalRows,
                            summaryPresent: false,
                            fromDate: win.fromDate,
                            toDate: win.toDate,
                            error: `Reached ${maxPages}-page cap (more data exists on server)`
                        });
                        return { s: 'error', truncated: true, message: `Reached ${maxPages}-page cap on ${labelName}` };
                    };

                    let anyChanged = false;
                    let emptyReportStreak = 0;
                    for (const win of todoWins) {
                        if (this._getCacheKey() !== accountKey) break;
                        if (this._historySyncUserPaused && opts.respectUserPause !== false) break;

                        const isZeroConfirmedFy = () => {
                            if (win.always) return false;
                            const trC = this._getManifestCell(win.fyKey, 'trades');
                            const orC = this._getManifestCell(win.fyKey, 'orders');
                            const chC = this._getManifestCell(win.fyKey, 'charges');
                            const leC = this._getManifestCell(win.fyKey, 'ledger');
                            const trZero = !trC || (trC.status === 'verified' && Number(trC.rowCount || 0) === 0);
                            const orZero = !orC || (orC.status === 'verified' && Number(orC.rowCount || 0) === 0);
                            const chZero = Boolean(chC && chC.status === 'verified' && Number(chC.rowCount || 0) === 0);
                            const leZero = Boolean(leC && leC.status === 'verified' && Number(leC.rowCount || 0) === 0);
                            return Boolean(trZero && orZero && chZero && leZero);
                        };

                        let cRes = null;
                        if (!win.always && shouldRunEp(win, 'charges')) {
                            cRes = await paginateReport('charges', (o) => this.fetchChargesHistory(o), win, 'Charges');
                            anyChanged = true;
                        }
                        if (cRes && cRes.aborted) break;

                        let lRes = null;
                        if (!win.always && shouldRunEp(win, 'ledger')) {
                            lRes = await paginateReport('ledger', (o) => this.fetchLedgerHistory(o), win, 'Ledger');
                            anyChanged = true;
                        }
                        if (lRes && lRes.aborted) break;

                        let rRes = null;
                        if (shouldRunEp(win, 'realised')) {
                            if (isZeroConfirmedFy()) {
                                this._setManifestCell(win.fyKey, 'realised', {
                                    status: 'verified',
                                    httpStatus: 200,
                                    verifiedAt: Date.now(),
                                    lastAttemptAt: Date.now(),
                                    pagesFetched: 0,
                                    rowCount: 0,
                                    summaryPresent: false,
                                    fromDate: win.fromDate,
                                    toDate: win.toDate,
                                    manualVerified: true,
                                    autoZeroSkipped: true,
                                    error: ''
                                });
                                rRes = { s: 'ok', _skippedZeroActivity: true };
                                anyChanged = true;
                            } else {
                                rRes = await paginateReport('realised', (o) => this.fetchRealisedPnlHistory(o), win, 'P&L');
                                anyChanged = true;
                                const rCode = Number((rRes && (rRes.__httpStatus || rRes.code)) || 0);
                                if (rRes && rRes.s !== 'ok' && !win.always && (rCode === 400 || rCode === 404 || /invalid input/i.test(String(rRes.message || ''))) && isZeroConfirmedFy()) {
                                    this._setManifestCell(win.fyKey, 'realised', {
                                        status: 'verified',
                                        httpStatus: 200,
                                        verifiedAt: Date.now(),
                                        lastAttemptAt: Date.now(),
                                        pagesFetched: 0,
                                        rowCount: 0,
                                        summaryPresent: false,
                                        fromDate: win.fromDate,
                                        toDate: win.toDate,
                                        manualVerified: true,
                                        autoZeroSkipped: true,
                                        error: ''
                                    });
                                }
                            }
                        }
                        repDoneSteps++;
                        if (rRes && rRes.aborted) break;

                        if (win.always && shouldRunEp(win, 'charges')) {
                            cRes = await paginateReport('charges', (o) => this.fetchChargesHistory(o), win, 'Charges');
                            anyChanged = true;
                        }
                        repDoneSteps++;
                        if (cRes && cRes.aborted) break;

                        if (win.always && shouldRunEp(win, 'ledger')) {
                            lRes = await paginateReport('ledger', (o) => this.fetchLedgerHistory(o), win, 'Ledger');
                            anyChanged = true;
                        }
                        repDoneSteps++;
                        if (lRes && lRes.aborted) break;

                        const okOne = [rRes, cRes, lRes].some((r) => r && r.s === 'ok');
                        if (okOne || anyChanged) {
                            this._commitHistoryArrays('reports');
                            if (okOne) this.state.historyMeta.reportsLoadedOnce = true;
                            this._computeSyncHealth();
                            this._saveHistoryCache();
                            await new Promise((r) => setTimeout(r, 20));
                            this._emit('fyers_history_updated', {
                                historyLedger: this.state.historyLedger,
                                historyCharges: this.state.historyCharges,
                                historyRealisedPnl: this.state.historyRealisedPnl,
                                reportsSummary: this.state.reportsSummary,
                                historyMeta: { ...this.state.historyMeta }
                            });
                        }
                        const allTried404 = [rRes, cRes, lRes].filter(Boolean).length > 0 && [rRes, cRes, lRes].filter(Boolean).every((r) => Number(r.code) === 404 || Number(r.code) === 405);
                        if (allTried404) break;

                        // Stop backfilling reports earlier once 2 consecutive prior FYs are verified HTTP 200 with zero trades, orders, P&L, charges & ledger
                        if (!win.always) {
                            const reC = this._getManifestCell(win.fyKey, 'realised');
                            const chC = this._getManifestCell(win.fyKey, 'charges');
                            const leC = this._getManifestCell(win.fyKey, 'ledger');
                            const trC = this._getManifestCell(win.fyKey, 'trades');
                            const allEmptyReports = reC && reC.status === 'verified' && Number(reC.rowCount || 0) === 0
                                && chC && chC.status === 'verified' && Number(chC.rowCount || 0) === 0
                                && leC && leC.status === 'verified' && Number(leC.rowCount || 0) === 0;
                            const noTradesInFy = !trC || (trC.status === 'verified' && Number(trC.rowCount || 0) === 0);
                            if (allEmptyReports && noTradesInFy) {
                                emptyReportStreak++;
                                if (emptyReportStreak >= 2 && !opts.forceFull && !opts.onlyFailed) break;
                            } else if (reC || chC || leC) {
                                emptyReportStreak = 0;
                            }
                        }
                    }

                    const finalHealth = this._computeSyncHealth();
                    const firstIssue = finalHealth.issues && finalHealth.issues[0];
                    this.state.historyMeta.reportsError = firstIssue ? `${firstIssue.fyKey} ${firstIssue.endpoint}: ${firstIssue.error}` : '';
                    if (!this._historySyncUserPaused) {
                        if (finalHealth.failedCount === 0 && finalHealth.partialCount === 0) {
                            this._historySyncMeta.reportsSyncedAt = Date.now();
                        }
                        this._commitHistoryArrays('reports');
                        this._computeSyncHealth();
                        this._saveHistoryCache();
                    }
                    return { success: finalHealth.failedCount === 0 && finalHealth.partialCount === 0, syncHealth: finalHealth };
                } catch (err) {
                    this.state.historyMeta.reportsError = String(err && err.message ? err.message : err || '');
                    this._computeSyncHealth();
                    return { success: false, error: this.state.historyMeta.reportsError };
                } finally {
                    this.state.historyMeta.reportsLoading = false;
                    this._officialReportsPromise = null;
                    if (manageOwnProgress && !this._historySyncUserPaused) {
                        this._setSyncProgress({
                            active: false,
                            paused: false,
                            cooldownSec: 0,
                            pct: 100,
                            label: ''
                        }, true);
                    }
                    this._computeSyncHealth();
                    this._emit('fyers_history_updated', {
                        historyTrades: this.state.historyTrades,
                        historyOrders: this.state.historyOrders,
                        historyLedger: this.state.historyLedger,
                        historyCharges: this.state.historyCharges,
                        historyRealisedPnl: this.state.historyRealisedPnl,
                        reportsSummary: this.state.reportsSummary,
                        historyMeta: { ...this.state.historyMeta }
                    });
                }
            })();
            return await this._officialReportsPromise;
        }

        async fetchFyersHistory(opts = {}) {
            const active = this.api.getActiveAccount();
            if (!active || !this.hasApiAccessToken(active)) {
                return { success: false, error: 'FYERS API access token required to fetch historical reports' };
            }
            if (!opts.force && !opts.fromDate && !opts.toDate && (!opts.pageNo || Number(opts.pageNo) === 1)) {
                return await this.syncAllHistoricalReports(opts);
            }
            this.state.historyMeta.loading = true;
            this.state.historyMeta.error = '';
            this._setSyncProgress({
                active: true,
                paused: false,
                phase: 'history',
                pct: 10,
                label: 'Fetching trade & order history…'
            }, true);
            try {
                const callOpts = { ...opts, merge: Boolean(!opts.fromDate && !opts.toDate), deferCommit: true };
                const tRes = await this.fetchTradeHistory(callOpts);
                this._setSyncProgress({ pct: 55, label: 'Fetching order history…' }, true);
                const oRes = await this.fetchOrderHistory(callOpts);
                const ok = Boolean((tRes && tRes.s === 'ok') || (oRes && oRes.s === 'ok'));
                if (!ok) {
                    const errMsg = (tRes && tRes.message) || (oRes && oRes.message) || 'Failed to load historical reports';
                    this.state.historyMeta.error = String(errMsg);
                } else {
                    this._commitHistoryArrays('all');
                    this._saveHistoryCache();
                }
                return { success: ok, error: this.state.historyMeta.error, trades: this.state.historyTrades, orders: this.state.historyOrders };
            } finally {
                this.state.historyMeta.loading = false;
                this._setSyncProgress({ active: false, paused: false, cooldownSec: 0, pct: 100, label: '' }, true);
                this._emit('fyers_history_updated', {
                    historyTrades: this.state.historyTrades,
                    historyOrders: this.state.historyOrders,
                    historyMeta: { ...this.state.historyMeta }
                });
            }
        }

        async _callHistoryWithRetry(fn, params, accountKey, maxTransientRetries = 3) {
            let errAttempt = 0;
            let rlWaits = 0;
            while (true) {
                if (this._getCacheKey() !== accountKey) {
                    return { s: 'error', aborted: true, message: 'Account changed' };
                }
                if (params && params.respectUserPause !== false && this._historySyncUserPaused) {
                    return { s: 'error', aborted: true, userPaused: true, message: 'Sync paused' };
                }
                const res = await fn(params);
                if (res && res.s === 'ok') return res;
                if (res && res.aborted) return res;
                const code = Number((res && res.code) || 0);
                if (code === -15 || code === -16) {
                    return res || { s: 'error', code: -15, message: 'Session token expired' };
                }
                if (res && res.rateLimited) {
                    rlWaits++;
                    if (rlWaits > 4) return res;
                    const waitMs = Math.min(65000, Math.max(1200, Number(res.retryAfterMs || 2000) + 200));
                    const ok = await this._waitWithCountdown(waitMs, accountKey, 'Rate limit (429) cooldown', params && params.respectUserPause !== false);
                    if (!ok) return { s: 'error', aborted: true, message: 'Sync paused or account changed' };
                    continue;
                }
                const errMsg = String((res && res.message) || '');
                const httpSt = Number((res && res.__httpStatus) || 0);
                if (httpSt === 400 || httpSt === 404 || httpSt === 405 || httpSt === 422 || /invalid input/i.test(errMsg)) {
                    return res || { s: 'error', code: httpSt || code || 400, message: errMsg || 'Invalid input' };
                }
                const is5xx = code >= 500 || httpSt >= 500 || (res && res.serverError);
                const limitRetries = is5xx ? Math.min(maxTransientRetries, 2) : maxTransientRetries;
                if (errAttempt >= limitRetries) {
                    if (is5xx && this.rateLimiter && typeof this.rateLimiter.clear5xx === 'function') {
                        this.rateLimiter.clear5xx('tx');
                    }
                    return res || { s: 'error', code: code || -1, message: 'History API failed after retries' };
                }
                errAttempt++;
                const backoffMs = is5xx
                    ? Math.min(15000, Math.max(850, Number((res && res.retryAfterMs) || 850)))
                    : Math.min(8000, 750 * Math.pow(2, errAttempt - 1));
                const ok = await this._waitWithCountdown(backoffMs, accountKey, is5xx ? 'Server limit cooldown' : 'Retrying request', params && params.respectUserPause !== false);
                if (!ok) return { s: 'error', aborted: true, message: 'Sync paused or account changed' };
            }
        }

        async _paginateHistoryWindow({ fromDate = '', toDate = '', pageSize = 100, maxPages = 200, accountKey, fyLabel = '', progressBase = 0, progressSpan = 10, forceBoth = true }) {
            let totalRows = 0;
            let lastErr = '';
            let aborted = false;
            const fyKeyNorm = normalizeFyKey(fyLabel || currentFyKeyIst());
            const existingTradesCell = this._getManifestCell(fyKeyNorm, 'trades');
            const existingOrdersCell = this._getManifestCell(fyKeyNorm, 'orders');

            const paginateEndpoint = async (epName, fn, kindLbl, subOffset) => {
                let page = 1;
                let epRows = 0;
                let lastHttpStatus = 0;
                while (page <= maxPages) {
                    if (this._getCacheKey() !== accountKey) { aborted = true; return false; }
                    if (this._historySyncUserPaused) { aborted = true; return false; }
                    const stepFrac = Math.min(0.9, (page - 1) * 0.12);
                    const pct = Math.min(99, Math.round(progressBase + progressSpan * (subOffset + stepFrac * 0.5)));
                    this._setSyncProgress({
                        active: true,
                        paused: false,
                        phase: 'history',
                        currentFy: fyLabel,
                        pct,
                        rowsFetched: this.state.historyTrades.length + this.state.historyOrders.length,
                        label: `Syncing ${fyLabel || 'History'} ${kindLbl} p.${page} (${pct}%) · ${this.state.historyTrades.length} fills`
                    }, true);
                    const res = await this._callHistoryWithRetry(fn, {
                        fromDate,
                        toDate,
                        pageNo: page,
                        pageSize,
                        merge: true,
                        deferCommit: true,
                        accountKey,
                        respectUserPause: true
                    }, accountKey);
                    lastHttpStatus = Number((res && (res.__httpStatus || res.code)) || 0);
                    if (res && res.aborted) {
                        aborted = true;
                        lastErr = (res && res.message) || lastErr || 'Aborted';
                        return false;
                    }
                    if (!isVerified200Array(res)) {
                        lastErr = (res && res.message) || lastErr || `Failed to load ${kindLbl} page`;
                        this._setManifestCell(fyKeyNorm, epName, {
                            status: (page > 1) ? 'partial' : 'failed',
                            httpStatus: lastHttpStatus,
                            verifiedAt: 0,
                            lastAttemptAt: Date.now(),
                            pagesFetched: Math.max(0, page - 1),
                            rowCount: epRows,
                            fromDate,
                            toDate,
                            error: String(lastErr)
                        });
                        return false;
                    }
                    lastHttpStatus = Number((res && res.__httpStatus) || 200);
                    const len = res.data.length;
                    epRows += len;
                    totalRows += len;
                    if (len < pageSize) {
                        const fyB = fyBoundsFromKey(fyKeyNorm);
                        const existingCell = epName === 'trades' ? existingTradesCell : existingOrdersCell;
                        const isIncrementalSlice = Boolean(fromDate && fyB && fyB.fromDate && fromDate > fyB.fromDate);
                        const cachedFyCount = this._countCachedRowsForFy(fyKeyNorm, epName);
                        const resolvedRowCount = isIncrementalSlice
                            ? Math.max(epRows, cachedFyCount, Number((existingCell && existingCell.rowCount) || 0))
                            : Math.max(epRows, cachedFyCount);
                        const resolvedFromDate = (isIncrementalSlice && existingCell && existingCell.fromDate)
                            ? existingCell.fromDate
                            : (fromDate || (fyB && fyB.fromDate) || '');
                        this._setManifestCell(fyKeyNorm, epName, {
                            status: 'verified',
                            httpStatus: lastHttpStatus || 200,
                            verifiedAt: Date.now(),
                            lastAttemptAt: Date.now(),
                            pagesFetched: page,
                            rowCount: resolvedRowCount,
                            fromDate: resolvedFromDate,
                            toDate,
                            error: ''
                        });
                        return true;
                    }
                    // Every 4 pages, flush sorted arrays + IDB cache and yield to mobile UI frames
                    if ((page % 4) === 0) {
                        this._commitHistoryArrays('all');
                        this._computeSyncHealth();
                        this._saveHistoryCache();
                        await new Promise((r) => setTimeout(r, 24));
                        this._emit('fyers_history_updated', {
                            historyTrades: this.state.historyTrades,
                            historyOrders: this.state.historyOrders,
                            historyMeta: { ...this.state.historyMeta }
                        });
                    }
                    page++;
                    await new Promise((r) => setTimeout(r, 16));
                }
                lastErr = `${kindLbl} reached ${maxPages}-page cap (partial data only)`;
                this._setManifestCell(fyKeyNorm, epName, {
                    status: 'truncated',
                    httpStatus: lastHttpStatus || 200,
                    verifiedAt: 0,
                    lastAttemptAt: Date.now(),
                    pagesFetched: maxPages,
                    rowCount: epRows,
                    fromDate,
                    toDate,
                    error: lastErr
                });
                return false;
            };

            const skipTrades = Boolean(!forceBoth && existingTradesCell && existingTradesCell.status === 'verified');
            const skipOrders = Boolean(!forceBoth && existingOrdersCell && existingOrdersCell.status === 'verified');
            const tradesOk = skipTrades ? true : await paginateEndpoint('trades', (o) => this.fetchTradeHistory(o), 'Trades', 0);
            const ordersOk = aborted
                ? false
                : (skipOrders ? true : await paginateEndpoint('orders', (o) => this.fetchOrderHistory(o), 'Orders', 0.5));
            this._computeSyncHealth();
            return {
                complete: Boolean(tradesOk && ordersOk),
                aborted,
                tradesOk,
                ordersOk,
                rowCount: totalRows,
                error: lastErr
            };
        }

        /**
         * Downloads ALL historical financial years on initial boot (retrying any transient/429 failure until
         * clean completion), caches permanently in IndexedDB, and performs tiny incremental syncs thereafter.
         */
        async syncAllHistoricalReports(opts = {}) {
            const active = this.api.getActiveAccount();
            if (!active || !this.hasApiAccessToken(active)) {
                return { success: false, error: 'FYERS API access token required' };
            }
            if (this._eagerHistoryPromise) return await this._eagerHistoryPromise;

            const accountKey = this._getCacheKey(active);
            const todayIst = todayIstKey();
            const curFyStart = currentFyStartYearIst();
            const fyNow = currentFyKeyIst();
            const sm = this._historySyncMeta || {};
            const fyCounts = { ...(sm.fyCounts || {}) };
            const curHealth = this._computeSyncHealth();
            const hasFailedOrPartial = Boolean(curHealth.failedCount > 0 || curHealth.partialCount > 0);
            const isAlreadyFull = Boolean(sm.fullHistoryComplete && sm.fyKey === fyNow && !opts.forceFull);
            const hasRecentFailOnly = (() => {
                const issues = (curHealth && curHealth.issues) || [];
                const nowMs = Date.now();
                return issues.length > 0 && issues.every((it) => {
                    const c = this._getManifestCell(it.fyKey, it.endpoint);
                    return c && c.status === 'failed' && c.lastAttemptAt && (nowMs - Number(c.lastAttemptAt)) < 15 * 60 * 1000;
                });
            })();
            const curIncDone = Boolean(
                isAlreadyFull &&
                (!hasFailedOrPartial || hasRecentFailOnly) &&
                sm.lastIncrementalDate === todayIst &&
                sm.historySyncedAt &&
                (Date.now() - sm.historySyncedAt) < HISTORY_INC_COOLDOWN_MS
            );

            if (!opts.force && !opts.onlyFailed && curIncDone) {
                const needRep = Boolean(opts.includeReports !== false && (!sm.reportsSyncedAt || (!sm.reportsAllComplete && !hasRecentFailOnly)));
                if (needRep && !this._historySyncUserPaused) {
                    this.syncOfficialReports({ includeBackfill: true, onlyFailed: hasFailedOrPartial, forceRetryFailed: Boolean(opts.forceRetryFailed), respectUserPause: true }).catch(() => {});
                }
                return { success: true, cached: true, trades: this.state.historyTrades, orders: this.state.historyOrders, syncHealth: curHealth };
            }

            if (opts.respectUserPause && this._historySyncUserPaused) {
                return { success: false, paused: true, trades: this.state.historyTrades, orders: this.state.historyOrders };
            }
            if (!opts.force && !opts.onlyFailed) {
                const hk = `${active.id || active.fyId || ''}`;
                try { const lh = JSON.parse(localStorage.getItem('tv_fyers_hist_sync_at_v1') || 'null'); if (lh?.key === hk && (Date.now() - Number(lh.at || 0)) < HISTORY_INC_COOLDOWN_MS) return { success: true, cached: true, trades: this.state.historyTrades, orders: this.state.historyOrders, syncHealth: curHealth }; localStorage.setItem('tv_fyers_hist_sync_at_v1', JSON.stringify({ key: hk, at: Date.now() })); } catch (_) {}
            }
            if (opts.force || opts.onlyFailed) this._historySyncUserPaused = false;

            this._eagerHistoryPromise = (async () => {
                this.state.historyMeta.loading = true;
                this.state.historyMeta.error = '';
                this._setSyncProgress({
                    active: true,
                    paused: false,
                    userPaused: false,
                    pauseReason: '',
                    cooldownSec: 0,
                    phase: 'history',
                    currentFy: fyNow,
                    pct: 4,
                    rowsFetched: this.state.historyTrades.length + this.state.historyOrders.length,
                    label: opts.onlyFailed ? 'Retrying failed/missing sync cells (4%)…' : (isAlreadyFull ? 'Syncing recent trades (4%)…' : `Syncing ${fyNow} (4%)…`)
                }, true);
                try {
                    const fyStartFloor = `${curFyStart}-04-01`;
                    let curOk = false;

                    if (isAlreadyFull && !opts.onlyFailed) {
                        const incAnchor = (sm.lastIncrementalDate && sm.lastIncrementalDate <= todayIst) ? sm.lastIncrementalDate : todayIst;
                        const rawFrom = shiftIstDateStr(incAnchor, -2) || incAnchor;
                        const fromInc = (rawFrom && rawFrom >= fyStartFloor) ? rawFrom : fyStartFloor;
                        const incRes = await this._paginateHistoryWindow({
                            fromDate: fromInc,
                            toDate: todayIst,
                            pageSize: 100,
                            maxPages: 30,
                            accountKey,
                            fyLabel: fyNow,
                            progressBase: 6,
                            progressSpan: opts.includeReports !== false && (!sm.reportsSyncedAt || !sm.reportsAllComplete) ? 44 : 88,
                            forceBoth: true
                        });
                        curOk = incRes.complete;
                        if (!incRes.complete && incRes.error && !incRes.aborted) {
                            this.state.historyMeta.error = incRes.error;
                        }
                        if (curOk) {
                            this._commitHistoryArrays('all');
                            this._reconcileManifestRowCounts();
                            fyCounts[fyNow] = this._countCachedRowsForFy(fyNow, 'trades') + this._countCachedRowsForFy(fyNow, 'orders');
                            this._historySyncMeta = {
                                ...this._historySyncMeta,
                                manifestVersion: HISTORY_MANIFEST_VERSION,
                                fyKey: fyNow,
                                fullFySyncedAt: sm.fullFySyncedAt || Date.now(),
                                lastIncrementalDate: todayIst,
                                historySyncedAt: Date.now(),
                                fyCounts,
                                fullHistoryComplete: true
                            };
                            this.state.historyMeta.loadedOnce = true;
                            this.state.historyMeta.priorFyLoaded = true;
                            this.state.historyMeta.fullHistoryComplete = true;
                            this._computeSyncHealth();
                            this._saveHistoryCache();
                        }
                        const postHealth = this._computeSyncHealth();
                        const needReportsNow = Boolean(
                            opts.includeReports !== false &&
                            (curOk || !sm.reportsSyncedAt || !postHealth.reportsAllComplete || postHealth.failedCount > 0 || postHealth.partialCount > 0)
                        );
                        if (!incRes.aborted && !this._historySyncUserPaused && needReportsNow) {
                            await this.syncOfficialReports({
                                force: Boolean(opts.force && curOk),
                                forceFull: Boolean(opts.forceFull),
                                onlyFailed: Boolean(!opts.force && (postHealth.failedCount > 0 || postHealth.partialCount > 0)),
                                forceRetryFailed: Boolean(opts.forceRetryFailed),
                                includeBackfill: true,
                                respectUserPause: true,
                                progressBasePct: 52,
                                progressSpanPct: 46
                            }).catch(() => {});
                        }
                        return { success: curOk, trades: this.state.historyTrades, orders: this.state.historyOrders, syncHealth: this._computeSyncHealth() };
                    }

                    // Initial cold boot, incomplete earlier backfill, or targeted Retry Missing:
                    // Step 1: Ensure current FY trades & orders are complete cleanly
                    const trCurC = this._getManifestCell(fyNow, 'trades');
                    const orCurC = this._getManifestCell(fyNow, 'orders');
                    const curNeedWork = opts.forceFull || !trCurC || trCurC.status !== 'verified' || !orCurC || orCurC.status !== 'verified' || !opts.onlyFailed;
                    if (curNeedWork) {
                        const curTrDone = !opts.forceFull && trCurC && trCurC.status === 'verified' && orCurC && orCurC.status === 'verified';
                        const incAnchor = (sm.lastIncrementalDate && sm.lastIncrementalDate <= todayIst) ? sm.lastIncrementalDate : todayIst;
                        const curRawFrom = curTrDone && sm.lastIncrementalDate
                            ? (shiftIstDateStr(incAnchor, -2) || incAnchor)
                            : fyStartFloor;
                        const curFromInc = (curRawFrom && curRawFrom >= fyStartFloor) ? curRawFrom : fyStartFloor;
                        const curToInc = todayIst;
                        const curWin = await this._paginateHistoryWindow({
                            fromDate: curFromInc,
                            toDate: curToInc,
                            pageSize: 100,
                            maxPages: 200,
                            accountKey,
                            fyLabel: fyNow,
                            progressBase: 5,
                            progressSpan: 20,
                            forceBoth: !opts.onlyFailed
                        });
                        curOk = curWin.complete;
                        if (curWin.complete) {
                            this._commitHistoryArrays('all');
                            this._reconcileManifestRowCounts();
                            fyCounts[fyNow] = this._countCachedRowsForFy(fyNow, 'trades') + this._countCachedRowsForFy(fyNow, 'orders');
                            this._historySyncMeta = {
                                ...this._historySyncMeta,
                                manifestVersion: HISTORY_MANIFEST_VERSION,
                                fullFySyncedAt: Date.now(),
                                fyKey: fyNow,
                                lastIncrementalDate: todayIst,
                                historySyncedAt: Date.now(),
                                fyCounts,
                                fullHistoryComplete: Boolean(this._historySyncMeta.fullHistoryComplete)
                            };
                            this.state.historyMeta.loadedOnce = true;
                            this._computeSyncHealth();
                            this._saveHistoryCache();
                            await new Promise((r) => setTimeout(r, 20));
                            this._emit('fyers_history_updated', {
                                historyTrades: this.state.historyTrades,
                                historyOrders: this.state.historyOrders,
                                historyMeta: { ...this.state.historyMeta }
                            });
                        } else if (curWin.error && !curWin.aborted) {
                            this.state.historyMeta.error = curWin.error;
                        }
                    } else {
                        curOk = true;
                    }

                    // Step 2: Backfill prior FYs sequentially back to 2016 or 2 consecutive verified-empty FYs
                    let allBackfillOk = curOk;
                    if (curOk && !this._historySyncUserPaused && opts.includeBackfill !== false) {
                        let emptyStreak = 0;
                        const minYear = Math.max(2016, curFyStart - 10);
                        const fyCandidates = [];
                        for (let yr = curFyStart - 1; yr >= minYear; yr--) fyCandidates.push(yr);
                        const totalBackfillFys = Math.max(1, fyCandidates.length);
                        const hasRemainingManifestWork = (fromIdx) => {
                            if (!opts.onlyFailed) return false;
                            for (let j = fromIdx + 1; j < fyCandidates.length; j++) {
                                const bRem = fyBoundsForStartYear(fyCandidates[j]);
                                const tRem = this._getManifestCell(bRem.fyKey, 'trades');
                                const oRem = this._getManifestCell(bRem.fyKey, 'orders');
                                if ((tRem && tRem.status !== 'verified') || (oRem && oRem.status !== 'verified')) return true;
                            }
                            return false;
                        };
                        for (let cIdx = 0; cIdx < fyCandidates.length; cIdx++) {
                            const yr = fyCandidates[cIdx];
                            if (this._getCacheKey() !== accountKey || this._historySyncUserPaused) { allBackfillOk = false; break; }
                            const b = fyBoundsForStartYear(yr);
                            const trPrev = this._getManifestCell(b.fyKey, 'trades');
                            const orPrev = this._getManifestCell(b.fyKey, 'orders');
                            const bothPrevVerified = Boolean(trPrev && trPrev.status === 'verified' && orPrev && orPrev.status === 'verified');
                            if (bothPrevVerified && !opts.forceFull) {
                                const cachedCnt = Number(fyCounts[b.fyKey] || (trPrev.rowCount || 0) + (orPrev.rowCount || 0));
                                emptyStreak = cachedCnt === 0 ? (emptyStreak + 1) : 0;
                                if (emptyStreak >= 2 && !hasRemainingManifestWork(cIdx)) break;
                                continue;
                            }
                            const fyBasePct = 26 + Math.round((cIdx / totalBackfillFys) * 38);
                            const fySpanPct = Math.max(3, Math.round(38 / totalBackfillFys));
                            this._setSyncProgress({
                                active: true,
                                paused: false,
                                phase: 'history',
                                currentFy: b.fyKey,
                                pct: fyBasePct,
                                rowsFetched: this.state.historyTrades.length + this.state.historyOrders.length,
                                label: `Backfilling ${b.fyKey} (${fyBasePct}%)…`
                            }, true);

                            const prevWin = await this._paginateHistoryWindow({
                                fromDate: b.fromDate,
                                toDate: b.toDate,
                                pageSize: 100,
                                maxPages: 200,
                                accountKey,
                                fyLabel: b.fyKey,
                                progressBase: fyBasePct,
                                progressSpan: fySpanPct,
                                forceBoth: Boolean(opts.forceFull)
                            });
                            if (!prevWin.complete) {
                                allBackfillOk = false;
                                if (prevWin.error && !prevWin.aborted) this.state.historyMeta.error = prevWin.error;
                                this._commitHistoryArrays('all');
                                this._computeSyncHealth();
                                this._saveHistoryCache();
                                break;
                            }
                            this._commitHistoryArrays('all');
                            fyCounts[b.fyKey] = prevWin.rowCount;
                            this._historySyncMeta = {
                                ...this._historySyncMeta,
                                manifestVersion: HISTORY_MANIFEST_VERSION,
                                fyCounts
                            };
                            this.state.historyMeta.priorFyLoaded = true;
                            this._computeSyncHealth();
                            this._saveHistoryCache();
                            if (prevWin.rowCount > 0) {
                                emptyStreak = 0;
                                await new Promise((r) => setTimeout(r, 20));
                                this._emit('fyers_history_updated', {
                                    historyTrades: this.state.historyTrades,
                                    historyOrders: this.state.historyOrders,
                                    historyMeta: { ...this.state.historyMeta }
                                });
                            } else {
                                emptyStreak++;
                                if (emptyStreak >= 2 && !hasRemainingManifestWork(cIdx)) break;
                            }
                        }
                    }

                    if (allBackfillOk) {
                        this._historySyncMeta.fullHistoryComplete = true;
                        this.state.historyMeta.priorFyLoaded = true;
                        this.state.historyMeta.fullHistoryComplete = true;
                        this._computeSyncHealth();
                        this._saveHistoryCache();
                    }
                    if (!this._historySyncUserPaused && opts.includeReports !== false) {
                        await this.syncOfficialReports({
                            force: Boolean(opts.forceFull),
                            forceFull: Boolean(opts.forceFull),
                            onlyFailed: Boolean(opts.onlyFailed),
                            forceRetryFailed: Boolean(opts.forceRetryFailed),
                            includeBackfill: opts.includeBackfill !== false,
                            respectUserPause: !opts.onlyFailed && opts.respectUserPause !== false,
                            progressBasePct: 66,
                            progressSpanPct: 33
                        }).catch(() => {});
                    }
                    return { success: curOk, fullHistoryComplete: Boolean(allBackfillOk), trades: this.state.historyTrades, orders: this.state.historyOrders, syncHealth: this._computeSyncHealth() };
                } finally {
                    this.state.historyMeta.loading = false;
                    this._eagerHistoryPromise = null;
                    if (!this._historySyncUserPaused) {
                        this._setSyncProgress({
                            active: false,
                            paused: false,
                            userPaused: false,
                            pauseReason: '',
                            cooldownSec: 0,
                            pct: 100,
                            label: ''
                        }, true);
                    }
                    this._computeSyncHealth();
                    this._emit('fyers_history_updated', {
                        historyTrades: this.state.historyTrades,
                        historyOrders: this.state.historyOrders,
                        historyLedger: this.state.historyLedger,
                        historyCharges: this.state.historyCharges,
                        historyRealisedPnl: this.state.historyRealisedPnl,
                        reportsSummary: this.state.reportsSummary,
                        historyMeta: { ...this.state.historyMeta }
                    });
                }
            })();
            return await this._eagerHistoryPromise;
        }

        async retryMissingSync() {
            this._historySyncUserPaused = false;
            if (this.rateLimiter && typeof this.rateLimiter.clear5xx === 'function') {
                this.rateLimiter.clear5xx('tx');
            }
            return await this.syncAllHistoricalReports({
                force: false,
                forceFull: false,
                onlyFailed: true,
                forceRetryFailed: true,
                includeBackfill: true,
                includeReports: true,
                respectUserPause: false
            });
        }

        async forceVerifyAllSync() {
            this._historySyncUserPaused = false;
            return await this.syncAllHistoricalReports({
                force: true,
                forceFull: true,
                onlyFailed: false,
                includeBackfill: true,
                includeReports: true,
                respectUserPause: false
            });
        }

        getSyncHealth() {
            return this._computeSyncHealth();
        }

        markManifestCellVerified(fyKey, endpoint, note = 'Manual') {
            if (!fyKey || !endpoint) return null;
            const nk = normalizeFyKey(fyKey);
            const cur = this._getManifestCell(nk, endpoint);
            this._setManifestCell(nk, endpoint, {
                status: 'verified',
                httpStatus: (cur && cur.httpStatus && cur.httpStatus >= 200 && cur.httpStatus < 300) ? cur.httpStatus : 200,
                verifiedAt: Date.now(),
                lastAttemptAt: Date.now(),
                rowCount: Number((cur && cur.rowCount) || 0),
                manualVerified: true,
                manualNote: String(note || 'Manual'),
                error: ''
            });
            const health = this._computeSyncHealth();
            if (health.failedCount === 0 && health.partialCount === 0) {
                this.state.historyMeta.reportsError = '';
                this.state.historyMeta.error = '';
                if (this._historySyncMeta) {
                    this._historySyncMeta.fullHistoryComplete = Boolean(health.allVerified || (this._historySyncMeta.completedFys || []).length > 0);
                    this.state.historyMeta.fullHistoryComplete = this._historySyncMeta.fullHistoryComplete;
                }
            } else if (health.issues && health.issues[0]) {
                const top = health.issues[0];
                this.state.historyMeta.reportsError = `${top.fyKey} ${top.endpoint}: ${top.error}`;
            }
            this._saveHistoryCache();
            this._emit('fyers_history_updated', { historyMeta: { ...this.state.historyMeta } });
            return health;
        }

        markAllFailedCellsVerified() {
            const man = (this._historySyncMeta && this._historySyncMeta.syncManifest) || {};
            let touched = 0;
            for (const fk of Object.keys(man)) {
                const fyObj = man[fk] || {};
                for (const ep of HISTORY_ENDPOINTS) {
                    const c = fyObj[ep];
                    if (c && (c.status === 'failed' || c.status === 'partial' || c.status === 'truncated')) {
                        this._setManifestCell(fk, ep, {
                            status: 'verified',
                            httpStatus: (c.httpStatus && c.httpStatus >= 200 && c.httpStatus < 300) ? c.httpStatus : 200,
                            verifiedAt: Date.now(),
                            lastAttemptAt: Date.now(),
                            rowCount: Number(c.rowCount || 0),
                            manualVerified: true,
                            manualNote: 'Manual bulk confirm',
                            error: ''
                        });
                        touched++;
                    }
                }
            }
            const health = this._computeSyncHealth();
            if (touched > 0) {
                if (health.failedCount === 0 && health.partialCount === 0) {
                    this.state.historyMeta.reportsError = '';
                    this.state.historyMeta.error = '';
                    if (this._historySyncMeta) {
                        this._historySyncMeta.fullHistoryComplete = true;
                        this.state.historyMeta.fullHistoryComplete = true;
                    }
                }
                this._saveHistoryCache();
                this._emit('fyers_history_updated', { historyMeta: { ...this.state.historyMeta } });
            }
            return { touched, syncHealth: health };
        }

        async loadPriorFyHistory() {
            this._historySyncUserPaused = false;
            return await this.syncAllHistoricalReports({
                force: true,
                forceFull: !Boolean(this._historySyncMeta && this._historySyncMeta.fullHistoryComplete),
                includeBackfill: true
            });
        }

        async refreshAccountSnapshot(opts = {}) {
            const active = this.api.getActiveAccount();
            if (!active || !this.hasApiAccessToken(active)) {
                this.state.lastError = active ? 'API token missing/expired — connect API v3 token for live account view' : '';
                return { success: false, error: this.state.lastError };
            }

            const now = Date.now(), minCooldown = opts.force ? 1200 : 30000, snapKey = `${active.id || active.fyId || ''}`;
            if (!opts.force && this.state.lastRestSyncMs && (now - this.state.lastRestSyncMs) < minCooldown) return { success: true, cached: true };
            if (!opts.force && (this.state.funds || this.state.positions.length || this.state.allOrders.length)) {
                try { const ls = JSON.parse(localStorage.getItem('tv_fyers_snap_at_v1') || 'null'); if (ls?.key === snapKey && (now - Number(ls.at || 0)) < minCooldown) return { success: true, cached: true }; } catch (_) {}
            }
            if (this._snapshotPromise) return await this._snapshotPromise;

            this._snapshotPromise = (async () => {
                try {
                    // Gently stagger live calls (no simultaneous burst against FYERS /orders throttle)
                    const wave1 = [];
                    for (const fn of [() => this.fetchFunds(), () => this.fetchPositions(), () => this.fetchOrders()]) {
                        const r = await fn();
                        wave1.push(r);
                        if (r && r.rateLimited) { this.state.lastRestSyncMs = Date.now(); this.state.lastError = r.message; return { success: false, rateLimited: true, error: r.message }; }
                        await new Promise((res) => setTimeout(res, 150));
                    }
                    const wave2Calls = [
                        this.fetchTradebook(),
                        this.fetchHoldings({ force: Boolean(opts.force) })
                    ];
                    if (opts.force || !this.state.profile || (Date.now() - (this._profileSavedAt || 0)) >= PROFILE_CACHE_TTL_MS) {
                        wave2Calls.push(this.fetchProfile({ force: Boolean(opts.force) }));
                    }
                    const wave2 = await Promise.all(wave2Calls);
                    const results = [...wave1, ...wave2];
                    const rateLimited = results.find((r) => r && r.rateLimited);
                    if (rateLimited) {
                        this.state.lastError = rateLimited.message;
                        return { success: false, rateLimited: true, error: rateLimited.message };
                    }
                    const firstOk = results.some((r) => r && r.s === 'ok');
                    if (firstOk) {
                        this.state.lastError = '';
                        this.state.lastRestSyncMs = Date.now();
                        this.state.lastUpdatedMs = Date.now();
                        if (!this.orderWsConnected) this.state.dataSource = 'rest';
                        this._saveSnapshotCache();
                        try { localStorage.setItem('tv_fyers_snap_at_v1', JSON.stringify({ key: snapKey, at: Date.now() })); } catch (_) {}
                        this._emit('fyers_account_snapshot_updated', this.getReadOnlySnapshot());
                    } else {
                        const firstErr = results.find((r) => r && r.message);
                        this.state.lastError = (firstErr && firstErr.message) || 'Failed to load FYERS account data';
                    }
                    return { success: firstOk, error: this.state.lastError };
                } finally {
                    this._snapshotPromise = null;
                }
            })();

            return await this._snapshotPromise;
        }

        // ------------------ Order/General WebSocket ------------------

        connectOrderWebSocket(force = false) {
            const active = this.api.getActiveAccount();
            if (!active || !this.hasApiAccessToken(active) || !this.api.token || !this.api.token.includes(':')) {
                this.disconnectOrderWebSocket({ silent: true });
                return false;
            }
            if (this._wsFatalAuthError && !force && this.orderWsToken === this.api.token) {
                return false;
            }

            const sameToken = this.orderWsToken === this.api.token && this.orderWsAccountId === String(active.id || active.fyId || '');
            if (!force && sameToken && this.orderWs && (this.orderWs.readyState === WebSocket.OPEN || this.orderWs.readyState === WebSocket.CONNECTING)) {
                return true;
            }

            this.disconnectOrderWebSocket({ manual: false, silent: true });
            this._wsManualClose = false;
            this._wsFatalAuthError = false;
            this.orderWsToken = this.api.token;
            this.orderWsAccountId = String(active.id || active.fyId || '');
            this.orderWsConnecting = true;

            let subprotocol = '';
            try {
                subprotocol = encodeURIComponent(btoa(this.api.token));
            } catch (err) {
                this.state.lastError = 'Invalid authorization header encoding for FYERS WebSocket';
                this.orderWsConnecting = false;
                return false;
            }

            try {
                const ws = new WebSocket(ORDER_WS_URL, [subprotocol]);
                this.orderWs = ws;
                ws.binaryType = 'arraybuffer';

                ws.addEventListener('open', () => {
                    if (this.orderWs !== ws) return;
                    this.orderWsConnecting = false;
                    this.orderWsConnected = true;
                    this._wsReconnectAttempt = 0;
                    this.state.dataSource = 'ws';
                    this.state.lastError = '';
                    this._stopRestFallback();

                    try {
                        ws.send(JSON.stringify({ T: 'SUB_ORD', SLIST: SUB_LIST, SUB_T: 1 }));
                    } catch (_) {}

                    this._startWsPing(ws);
                    this._emit('fyers_order_ws_status', { connected: true, dataSource: 'ws' });
                });

                ws.addEventListener('message', (ev) => {
                    if (this.orderWs !== ws) return;
                    this._handleWsMessage(ev.data);
                });

                ws.addEventListener('error', () => {
                    if (this.orderWs !== ws) return;
                    this.orderWsConnecting = false;
                });

                ws.addEventListener('close', () => {
                    if (this.orderWs !== ws) return;
                    this._stopWsPing();
                    const wasConnected = this.orderWsConnected;
                    this.orderWsConnected = false;
                    this.orderWsConnecting = false;
                    if (wasConnected || this.state.dataSource === 'ws') {
                        this.state.dataSource = this.state.lastRestSyncMs ? 'rest' : 'none';
                    }
                    this._emit('fyers_order_ws_status', { connected: false, dataSource: this.state.dataSource });
                    if (!this._wsManualClose && !this._wsFatalAuthError && this.hasApiAccessToken()) {
                        this._scheduleWsReconnect();
                        this._syncRestFallbackState();
                    }
                });

                return true;
            } catch (err) {
                this.orderWsConnecting = false;
                this.orderWsConnected = false;
                this.state.lastError = err && err.message ? err.message : 'WebSocket open failed';
                this._syncRestFallbackState();
                return false;
            }
        }

        disconnectOrderWebSocket(opts = {}) {
            this._wsManualClose = opts.manual !== false;
            if (this._wsReconnectTimer) {
                clearTimeout(this._wsReconnectTimer);
                this._wsReconnectTimer = null;
            }
            this._stopWsPing();
            const ws = this.orderWs;
            this.orderWs = null;
            this.orderWsConnected = false;
            this.orderWsConnecting = false;
            if (ws) {
                try { ws.close(); } catch (_) {}
            }
            if (!opts.silent) {
                this._emit('fyers_order_ws_status', { connected: false, dataSource: this.state.dataSource });
            }
        }

        _startWsPing(ws) {
            this._stopWsPing();
            this._wsPingTimer = setInterval(() => {
                if (this.orderWs === ws && ws.readyState === WebSocket.OPEN) {
                    try { ws.send('ping'); } catch (_) {}
                }
            }, 10000);
        }

        _stopWsPing() {
            if (this._wsPingTimer) {
                clearInterval(this._wsPingTimer);
                this._wsPingTimer = null;
            }
        }

        _scheduleWsReconnect() {
            if (this._wsReconnectTimer || this._wsManualClose || this._wsFatalAuthError) return;
            const delays = [3000, 6000, 12000, 25000, 45000];
            const idx = Math.min(delays.length - 1, this._wsReconnectAttempt);
            this._wsReconnectAttempt++;
            this._wsReconnectTimer = setTimeout(() => {
                this._wsReconnectTimer = null;
                if (!this._wsManualClose && this.hasApiAccessToken()) {
                    this.connectOrderWebSocket(true);
                }
            }, delays[idx]);
        }

        _handleWsMessage(rawData) {
            if (rawData === 'pong') return;
            let text = rawData;
            if (rawData instanceof ArrayBuffer) {
                try {
                    text = new TextDecoder().decode(new Uint8Array(rawData));
                } catch (_) {
                    return;
                }
            }
            if (text === 'pong' || typeof text !== 'string') return;

            let msg = null;
            try {
                msg = JSON.parse(text);
            } catch (_) {
                return;
            }
            if (!msg || typeof msg !== 'object') return;

            const now = Date.now();
            this.state.lastWsMessageMs = now;
            this.state.lastUpdatedMs = now;
            this.state.dataSource = 'ws';

            if (msg.s === 'error' && (Number(msg.code) === -16 || Number(msg.code) === -15 || /authenticate|token/i.test(String(msg.message || '')))) {
                this.state.lastError = String(msg.message || 'WebSocket auth error');
                this._wsFatalAuthError = true;
                this.disconnectOrderWebSocket({ manual: false });
                return;
            }

            if (msg.orders && typeof msg.orders === 'object') {
                const ord = this.normalizeOrder(msg.orders);
                if (ord.id) {
                    const idx = this.state.allOrders.findIndex((x) => x.id === ord.id);
                    if (idx >= 0) this.state.allOrders[idx] = { ...this.state.allOrders[idx], ...ord };
                    else this.state.allOrders.unshift(ord);
                    this.state.allOrders.sort((a, b) => (b.updatedAtMs || 0) - (a.updatedAtMs || 0));
                    this.state.orders = this.state.allOrders.filter((o) => o.isWorking);
                    this._syncDataWsSubscriptions();
                    this._emit('fyers_orders_updated', { orders: this.state.orders, allOrders: this.state.allOrders, delta: ord });
                    if (ord.statusCode === 2) this._scheduleDebouncedFundsRefresh();
                }
            }

            if (msg.positions && typeof msg.positions === 'object') {
                const pos = this.normalizePosition(msg.positions);
                const matchFn = (x) => (pos.id && x.id === pos.id) || (x.symbol === pos.symbol && x.productType === pos.productType);
                const idx = this.state.positions.findIndex(matchFn);
                if (idx >= 0) this.state.positions[idx] = { ...this.state.positions[idx], ...pos };
                else this.state.positions.unshift(pos);
                this._recomputePositionsOverall();
                this._syncDataWsSubscriptions();
                this._emit('fyers_positions_updated', { positions: this.state.positions, overall: this.state.positionsOverall, delta: pos });
            }

            if (msg.trades && typeof msg.trades === 'object') {
                const trd = this.normalizeTrade(msg.trades);
                if (trd.id) {
                    const idx = this.state.trades.findIndex((x) => x.id === trd.id);
                    if (idx >= 0) this.state.trades[idx] = { ...this.state.trades[idx], ...trd };
                    else this.state.trades.unshift(trd);
                    this.state.trades.sort((a, b) => (b.updatedAtMs || 0) - (a.updatedAtMs || 0));
                    this._emit('fyers_trades_updated', { trades: this.state.trades, delta: trd });
                    this._scheduleDebouncedFundsRefresh();
                }
            }

            if (msg.edis || msg.pricealerts) {
                this._emit('fyers_account_snapshot_updated', this.getReadOnlySnapshot());
            }
        }

        buildUnifiedExecutionHistory(positions = [], trades = [], historyTrades = []) {
            const R = global.TVFyersHistoryReconcile;
            return R
                ? R.buildUnifiedExecutionHistory(positions, trades, historyTrades, cleanSymKey)
                : [...(historyTrades || []), ...(trades || [])];
        }

        _recomputePositionsOverall() {
            this.state.positionsOverall = {
                count_total: this.state.positions.length,
                count_open: this.state.positions.filter((p) => Number(p.netQty || 0) !== 0).length,
                pl_total: this.state.positions.reduce((s, p) => s + Number(p.pl || 0), 0),
                pl_realized: this.state.positions.reduce((s, p) => s + Number(p.realized_profit || 0), 0),
                pl_unrealized: this.state.positions.reduce((s, p) => s + Number(p.unrealized_profit || 0), 0)
            };
        }

        _scheduleDebouncedFundsRefresh() {
            if (this._fundsDebounceTimer) return;
            this._fundsDebounceTimer = setTimeout(() => {
                this._fundsDebounceTimer = null;
                if (this.hasApiAccessToken()) {
                    this.fetchFunds().catch(() => {});
                }
            }, 3000);
        }

        _syncDataWsSubscriptions() {
            if (!this.api || typeof this.api.subscribeWsSymbol !== 'function') return;
            const caps = this.rateLimiter.getCaps();
            const subSet = this.api.subscribedHsmSymbols || this.api.wsSubscribedSymbols;
            const currentCount = subSet ? subSet.size : 0;
            let budget = Math.max(0, caps.wsMaxSymbols - currentCount);
            if (budget <= 0) return;

            const wanted = new Set();
            for (const p of this.state.positions) {
                if (p.symbol && p.netQty !== 0) wanted.add(p.symbol);
            }
            for (const o of this.state.orders) {
                if (o.symbol) wanted.add(o.symbol);
            }
            for (const h of this.state.holdings) {
                if (h.symbol && h.quantity > 0) wanted.add(h.symbol);
            }

            for (const sym of wanted) {
                if (subSet && (subSet.has(sym) || subSet.has(sym.replace('NSE:', '')))) continue;
                if (budget <= 0) break;
                try {
                    this.api.subscribeWsSymbol(sym);
                    budget--;
                } catch (_) {}
            }
        }

        _onLiveMarketTick(tick) {
            if (!tick || !tick.symbol) return;
            const lp = Number(tick.ltp || tick.close || 0);
            if (!(lp > 0)) return;
            const tickKey = cleanSymKey(tick.symbol);
            let changed = false;

            for (const p of this.state.positions) {
                if (cleanSymKey(p.symbol) !== tickKey && p.symbol !== tick.symbol) continue;
                p.ltp = lp;
                p.current_price = lp;
                if (p.netQty !== 0 && p.netAvg > 0) {
                    const mult = Number(p.qtyMulti_com || 1) || 1;
                    const rbi = Number(p.rbiRefRate || 1) || 1;
                    p.unrealized_profit = (lp - p.netAvg) * p.netQty * mult * rbi;
                    p.pl = Number(p.realized_profit || 0) + p.unrealized_profit;
                    p.profit = p.pl;
                }
                changed = true;
            }
            for (const h of this.state.holdings) {
                if (cleanSymKey(h.symbol) !== tickKey && h.symbol !== tick.symbol) continue;
                h.ltp = lp;
                if (h.quantity > 0) {
                    h.marketVal = h.quantity * lp;
                    const costTot = h.quantity * h.costPrice;
                    if (h.costPrice > 0) {
                        h.pl = (lp - h.costPrice) * h.quantity;
                        h.pnlPercent = costTot > 0 ? (h.pl / costTot) * 100 : 0;
                    }
                }
                changed = true;
            }

            if (changed) {
                this._recomputePositionsOverall();
                this.state.holdingsOverall = {
                    count_total: this.state.holdings.length,
                    total_investment: this.state.holdings.reduce((s, h) => s + (h.quantity * h.costPrice), 0),
                    total_current_value: this.state.holdings.reduce((s, h) => s + h.marketVal, 0),
                    total_pl: this.state.holdings.reduce((s, h) => s + h.pl, 0),
                    pnl_perc: 0
                };
                if (!this._quoteTickTimer) {
                    this._quoteTickTimer = setTimeout(() => {
                        this._quoteTickTimer = null;
                        this._emit('fyers_quote_m2m_updated', this.getReadOnlySnapshot());
                    }, 220);
                }
            }
        }

        // ------------------ Rate-Limited Fallback Poll ------------------

        _syncRestFallbackState() {
            const dock = global.TVBottomDock;
            const panelVisible = Boolean(dock && dock.isOpen && dock.activeTabId === 'fyers');
            const shouldPoll = Boolean(
                this.hasApiAccessToken() &&
                !this._wsFollowing &&
                !this.orderWsConnected &&
                !this.orderWsConnecting &&
                panelVisible
            );
            if (!shouldPoll) {
                this._stopRestFallback();
                return;
            }
            if (this._restFallbackTimer) return;
            this._restFallbackTimer = setInterval(() => {
                if (this.orderWsConnected || !this.hasApiAccessToken()) {
                    this._stopRestFallback();
                    return;
                }
                const d = global.TVBottomDock;
                if (!d || !d.isOpen || d.activeTabId !== 'fyers') {
                    this._stopRestFallback();
                    return;
                }
                this.refreshAccountSnapshot({ force: false, reason: 'ws_down_fallback' }).catch(() => {});
            }, 22000);
        }

        _stopRestFallback() {
            if (this._restFallbackTimer) {
                clearInterval(this._restFallbackTimer);
                this._restFallbackTimer = null;
            }
        }

        // ------------------ Account Lifecycle ------------------

        async onActiveAccountChanged(opts = {}) {
            const active = this.api.getActiveAccount();
            const nextKey = active ? `${active.id || active.fyId || ''}|${this.api.token || ''}` : '';
            const changed = nextKey !== this._lastActiveKey;
            this._lastActiveKey = nextKey;

            if (changed) {
                this._wsFatalAuthError = false;
                this._profileSavedAt = 0;
                this._holdingsSavedAt = 0;
                this._restoredCacheKey = '';
                this._historySyncMeta = {
                    manifestVersion: HISTORY_MANIFEST_VERSION,
                    fullFySyncedAt: 0,
                    fyKey: '',
                    lastIncrementalDate: '',
                    historySyncedAt: 0,
                    completedFys: [],
                    fyCounts: {},
                    fullHistoryComplete: false,
                    reportsSyncedAt: 0,
                    reportsCompletedFys: [],
                    reportsAllComplete: false,
                    syncManifest: {}
                };
                if (this._eagerHistoryTimer) {
                    clearTimeout(this._eagerHistoryTimer);
                    this._eagerHistoryTimer = null;
                }
                this.state = {
                    accountId: active ? String(active.id || active.fyId || '') : '',
                    fyId: active ? String(active.fyId || active.fy_id || '') : '',
                    profile: null,
                    funds: null,
                    positions: [],
                    orders: [],
                    allOrders: [],
                    trades: [],
                    holdings: [],
                    historyTrades: [],
                    historyOrders: [],
                    historyLedger: [],
                    historyCharges: [],
                    historyRealisedPnl: [],
                    reportsSummary: { realised: null, charges: null, ledger: null, byFy: {} },
                    historyMeta: { fromDate: '', toDate: '', pageNo: 1, pageSize: 100, loading: false, loadedOnce: false, priorFyLoaded: false, fullHistoryComplete: false, reportsLoading: false, reportsLoadedOnce: false, reportsError: '', syncProgress: '', syncState: { active: false, paused: false, userPaused: false, pauseReason: '', cooldownSec: 0, phase: '', label: '', doneUnits: 0, totalUnits: 0, pct: 0, rowsFetched: 0, currentFy: '' }, hasMoreTrades: false, hasMoreOrders: false, error: '' },
                    holdingsOverall: { count_total: 0, total_investment: 0, total_current_value: 0, total_pl: 0, pnl_perc: 0 },
                    positionsOverall: { count_total: 0, count_open: 0, pl_total: 0, pl_realized: 0, pl_unrealized: 0 },
                    lastUpdatedMs: 0,
                    lastRestSyncMs: 0,
                    lastWsMessageMs: 0,
                    dataSource: 'none',
                    lastError: ''
                };
            }

            if (active && this.hasApiAccessToken(active)) {
                const cacheKey = this._getCacheKey(active);
                if (changed || this._restoredCacheKey !== cacheKey) { this._restorePromise = this._restoreFromCache(cacheKey); await this._restorePromise; }
                if (global.TVWsLeaderBus && global.TVWsLeaderBus.attachFyers(this, active, changed, opts)) return;
                this._wsStandby = false;
                if (!this.orderWsConnected && !this.orderWsConnecting) this.connectOrderWebSocket(true);
                if (changed || !this.state.lastRestSyncMs || opts.force) this.refreshAccountSnapshot({ force: Boolean(opts.force), reason: 'account_init' }).catch(() => {});
                this._syncRestFallbackState();
                if (!this._eagerHistoryTimer) { this._eagerHistoryTimer = setTimeout(() => { this._eagerHistoryTimer = null; this.syncAllHistoricalReports().catch(() => {}); }, 1100); }
            } else {
                if (global.TVWsLeaderBus) global.TVWsLeaderBus.releaseFyers(this);
                this._wsStandby = false;
                this.disconnectOrderWebSocket({ manual: true });
                this._stopRestFallback();
                this._emit('fyers_account_snapshot_updated', this.getReadOnlySnapshot());
            }
        }

        getReadOnlySnapshot() {
            const active = this.api.getActiveAccount();
            const funds = this.state.funds || {};
            const balance = Number(funds.totalBalance || funds.clearBalance || 0);
            const unrealizedPnl = Number(this.state.positionsOverall.pl_unrealized || 0);
            const realizedPnl = Number(funds.realizedPnl || this.state.positionsOverall.pl_realized || 0);
            const margin = Number(funds.utilizedAmount || 0);
            const freeMargin = Number(funds.availableBalance || 0);
            const collaterals = Number(funds.collaterals || 0);
            const equity = balance + unrealizedPnl;
            return {
                readOnly: true,
                connected: Boolean(active && !this.api.isAccountExpired(active)),
                hasApiToken: this.hasApiAccessToken(active),
                accountId: this.state.accountId || (active ? String(active.id || active.fyId || '') : ''),
                fyId: this.state.fyId || (active ? String(active.fyId || active.fy_id || '') : ''),
                profile: this.state.profile,
                funds: this.state.funds,
                positions: this.state.positions,
                positionsOverall: this.state.positionsOverall,
                orders: this.state.orders,
                allOrders: this.state.allOrders,
                trades: this.state.trades,
                holdings: this.state.holdings,
                historyTrades: this.state.historyTrades,
                historyOrders: this.state.historyOrders,
                historyLedger: this.state.historyLedger,
                historyCharges: this.state.historyCharges,
                historyRealisedPnl: this.state.historyRealisedPnl,
                reportsSummary: this.state.reportsSummary,
                historyMeta: { ...this.state.historyMeta },
                holdingsOverall: this.state.holdingsOverall,
                balance,
                equity,
                unrealizedPnl,
                realizedPnl,
                margin,
                freeMargin,
                collaterals,
                marginPct: margin > 0 ? (equity / margin) * 100 : 100,
                currency: 'INR',
                currencySym: '₹',
                orderWsConnected: Boolean(this.orderWsConnected || (this._wsFollowing && this._leaderWsConnected)),
                orderWsConnecting: Boolean(this.orderWsConnecting || (this._wsFollowing && this._leaderWsConnecting)),
                orderWsViaLeader: Boolean(this._wsFollowing && this._leaderWsConnected),
                orderWsStandby: Boolean(this._wsStandby && !this.orderWsConnected && !this.orderWsConnecting && !(this._wsFollowing && this._leaderWsConnected)),
                dataSource: this.state.dataSource,
                lastUpdatedMs: this.state.lastUpdatedMs,
                lastRestSyncMs: this.state.lastRestSyncMs,
                lastWsMessageMs: this.state.lastWsMessageMs,
                lastError: this.state.lastError,
                rateLimitStats: this.rateLimiter.getStats()
            };
        }

        getReadOnlyAccountSummary() {
            const s = this.getReadOnlySnapshot();
            const active = this.api.getActiveAccount();
            if (!active) return null;
            return {
                connected: s.connected,
                readOnly: true,
                brokerName: 'Fyers',
                accountLogin: s.fyId,
                appId: active.appId || active.app_id || '',
                balance: s.balance,
                equity: s.equity,
                floatingPnl: s.unrealizedPnl,
                realizedPnl: s.realizedPnl,
                usedMargin: s.margin,
                freeMargin: s.freeMargin,
                collaterals: s.collaterals,
                currency: 'INR',
                orderWsConnected: s.orderWsConnected,
                dataSource: s.dataSource
            };
        }

        _emit(name, detail) {
            if (typeof global.dispatchEvent === 'function' && typeof global.CustomEvent === 'function') {
                global.dispatchEvent(new global.CustomEvent(name, { detail }));
            }
            this._listeners.forEach((cb) => {
                try { cb(detail, name); } catch (_) {}
            });
        }

        bind() {
            // Enforce FYERS 100-symbol Data WS cap & 5/s + 50/min Data REST quota without bloating fyers_api.js (<head>)
            if (typeof this.api.subscribeWsSymbol === 'function' && !this.api._fyersWsCapPatched) {
                this.api._fyersWsCapPatched = true;
                const origSub = this.api.subscribeWsSymbol.bind(this.api);
                this.api.subscribeWsSymbol = async (symbol) => {
                    const maxSyms = this.rateLimiter.getCaps().wsMaxSymbols || 100;
                    const subSet = this.api.subscribedHsmSymbols;
                    if (subSet && subSet.size >= maxSyms) {
                        const clean = cleanSymKey(symbol);
                        const hsmGuess = this.api.symbolToHsm ? this.api.symbolToHsm.get(symbol) : '';
                        if (!subSet.has(symbol) && (!hsmGuess || !subSet.has(hsmGuess)) && !subSet.has(clean)) {
                            console.warn(`[FyersWS] Symbol cap (${maxSyms}) reached on ${this.rateLimiter.getPlan()} plan; skipped ${symbol}`);
                            return;
                        }
                    }
                    return await origSub(symbol);
                };
            }
            if (typeof this.api.fetchQuotes === 'function' && !this.api._fyersQuotesRlPatched) {
                this.api._fyersQuotesRlPatched = true;
                const origFetchQuotes = this.api.fetchQuotes.bind(this.api);
                this.api.fetchQuotes = async (symbols) => {
                    const gate = this.rateLimiter.canAcquire('data');
                    if (!gate.allowed) {
                        const resMap = {};
                        const symList = Array.isArray(symbols) ? symbols : [symbols];
                        for (const s of symList) {
                            const hit = this.api._quotesCache && (this.api._quotesCache.get(s) || this.api._quotesCache.get(cleanSymKey(s)));
                            if (hit && hit.data) resMap[s] = hit.data;
                        }
                        return resMap;
                    }
                    const prevReqAt = Number(this.api._lastQuotesRequestTime || 0);
                    const prevBackoff = Number(this.api._rateLimitBackoffUntil || 0);
                    const res = await origFetchQuotes(symbols);
                    if (Number(this.api._lastQuotesRequestTime || 0) > prevReqAt) {
                        this.rateLimiter.recordRequest('data');
                    }
                    if (Number(this.api._rateLimitBackoffUntil || 0) > prevBackoff) {
                        const rem = Number(this.api._rateLimitBackoffUntil) - Date.now();
                        this.rateLimiter.triggerBackoff('data', rem);
                    }
                    return res;
                };
            }

            // Reuse cached profile across validateAndGetProfile callers to prevent duplicate /profile API calls
            if (typeof this.api.validateAndGetProfile === 'function' && !this.api._fyersProfCachePatched) {
                this.api._fyersProfCachePatched = true;
                this.api.validateAndGetProfile = async () => {
                    const res = await this.fetchProfile();
                    if (res && res.s === 'ok' && res.data) {
                        this.api.profileName = res.data.name || this.api.profileName;
                        this.api.isConnected = true;
                        return { success: true, name: this.api.profileName };
                    }
                    return { success: false, msg: (res && res.message) || 'Profile check failed' };
                };
            }

            // Mirror live HSM Data WebSocket ticks for instant holdings/position M2M between WS packets
            if (typeof this.api._dispatchLiveTick === 'function' && !this.api._fyersStreamPatched) {
                this.api._fyersStreamPatched = true;
                const origDispatch = this.api._dispatchLiveTick.bind(this.api);
                this.api._dispatchLiveTick = (tick) => {
                    origDispatch(tick);
                    try { this._onLiveMarketTick(tick); } catch (_) {}
                };
            }

            ['fyers_connection_status', 'fyers_accounts_updated', 'fyers_token_refreshed'].forEach((ev) => {
                global.addEventListener(ev, (e) => {
                    const isOther = ev === 'fyers_token_refreshed' && e?.detail?.account?.id && String(e.detail.account.id) !== String(this.api.getActiveAccountId?.() || '');
                    if (!isOther) this.onActiveAccountChanged({ force: ev === 'fyers_token_refreshed' });
                });
            });

            global.addEventListener('tv_dock_tab_changed', () => { this._syncRestFallbackState(); if (global.TVBottomDock?.activeTabId === 'fyers' && !this.orderWsConnected && !this._wsFollowing && this.hasApiAccessToken()) this.onActiveAccountChanged(); });
            global.addEventListener('tv_dock_toggled', () => this._syncRestFallbackState());

            // Expose Read-Only helpers on window.FyersAPI (NO execution methods!)
            Object.assign(this.api, {
                accountStream: this,
                connectOrderWebSocket: (force) => this.connectOrderWebSocket(force),
                disconnectOrderWebSocket: (opts) => this.disconnectOrderWebSocket(opts),
                isOrderWsConnected: () => Boolean(this.orderWsConnected),
                refreshAccountSnapshot: (opts) => this.refreshAccountSnapshot(opts),
                fetchProfile: () => this.fetchProfile(),
                fetchFunds: () => this.fetchFunds(),
                fetchPositions: () => this.fetchPositions(),
                fetchOrders: () => this.fetchOrders(),
                fetchTradebook: () => this.fetchTradebook(),
                fetchHoldings: () => this.fetchHoldings(),
                fetchTradeHistory: (opts) => this.fetchTradeHistory(opts),
                fetchOrderHistory: (opts) => this.fetchOrderHistory(opts),
                fetchLedgerHistory: (opts) => this.fetchLedgerHistory(opts),
                fetchChargesHistory: (opts) => this.fetchChargesHistory(opts),
                fetchRealisedPnlHistory: (opts) => this.fetchRealisedPnlHistory(opts),
                syncOfficialReports: (opts) => this.syncOfficialReports(opts),
                fetchFyersHistory: (opts) => this.fetchFyersHistory(opts),
                loadPriorFyHistory: () => this.loadPriorFyHistory(),
                retryMissingSync: () => this.retryMissingSync(),
                forceVerifyAllSync: () => this.forceVerifyAllSync(),
                markManifestCellVerified: (fyKey, ep, note) => this.markManifestCellVerified(fyKey, ep, note),
                markAllFailedCellsVerified: () => this.markAllFailedCellsVerified(),
                getSyncHealth: () => this.getSyncHealth(),
                pauseHistorySync: () => this.pauseHistorySync(),
                resumeHistorySync: () => this.resumeHistorySync(),
                getReadOnlySnapshot: () => this.getReadOnlySnapshot(),
                getReadOnlyAccountSummary: () => this.getReadOnlyAccountSummary(),
                buildUnifiedExecutionHistory: (positions, trades, historyTrades) => this.buildUnifiedExecutionHistory(positions, trades, historyTrades),
                getRateLimitStats: () => this.rateLimiter.getStats(),
                getRatePlan: () => this.rateLimiter.getPlan(),
                setRatePlan: (plan) => {
                    const p = this.rateLimiter.setPlan(plan);
                    this._emit('fyers_account_snapshot_updated', this.getReadOnlySnapshot());
                    return p;
                },
                calculateBrokerage: (params = {}) => computeFyersBrokerage({
                    plan: this.rateLimiter.getPlan(),
                    ...params
                }),
                estimateCampaignCharges: (campaign) => {
                    if (!campaign || !Array.isArray(campaign.legs) || !campaign.legs.length) return null;
                    const plan = this.rateLimiter.getPlan();
                    const legs = campaign.legs;
                    const r2 = (n) => Math.round(((Number(n) || 0) + 1e-12) * 100) / 100;
                    const dayKeyOf = (ms) => {
                        const t = Number(ms || 0);
                        if (!(t > 0)) return 'unknown';
                        return new Date(t + 19800000).toISOString().slice(0, 10);
                    };
                    const orderGroups = new Map();
                    for (const lg of legs) {
                        const oid = String(lg.orderNumber || lg.order || lg.ticket || `fill_${orderGroups.size}`);
                        let g = orderGroups.get(oid);
                        if (!g) {
                            const pxInit = Number(lg.tradePrice || lg.price || lg.close_price || 0);
                            const isSynth = /^[A-Z]{2}\d{5,}0{4,}$/i.test(oid) || /^EXP_/i.test(oid);
                            const isExpiryZero = isSynth && pxInit === 0;
                            const zeroBrokerage = isSynth && pxInit > 0;
                            g = {
                                oid,
                                side: String(lg.type || (Number(lg.side) === 1 ? 'BUY' : 'SELL')).toUpperCase(),
                                dayKey: dayKeyOf(lg.time || lg.updatedAtMs || 0),
                                buyTurn: 0,
                                sellTurn: 0,
                                orderWeight: 0,
                                isExpiryZero,
                                zeroBrokerage,
                                ref: lg
                            };
                            orderGroups.set(oid, g);
                        }
                        const q = Number(lg.tradedQty ?? lg.lots ?? lg.volume ?? 0);
                        const p = Number(lg.tradePrice || lg.price || lg.close_price || lg.open_price || 0);
                        const tv = Number(lg.tradeValue || 0) || (q * p);
                        const w = lg._chargeWeight != null ? Number(lg._chargeWeight) : 1;
                        g.orderWeight = lg._chargeWeight != null ? (g.orderWeight + w) : 1;
                        if (g.side === 'BUY') g.buyTurn += tv;
                        else g.sellTurn += tv;
                    }

                    // Aggregate orders by IST trade day (Contract Note level) so STT/CTT rounds per day & GST uses rounded bases
                    const dayNotes = new Map();
                    for (const g of orderGroups.values()) {
                        let dn = dayNotes.get(g.dayKey);
                        if (!dn) {
                            dn = { dayKey: g.dayKey, orders: [], buyTurnFull: 0, sellTurnFull: 0, buyOrdCnt: 0, sellOrdCnt: 0, buyBrok: 0, sellBrok: 0, ref: g.ref };
                            dayNotes.set(g.dayKey, dn);
                        }
                        dn.orders.push(g);
                        if (!g.isExpiryZero) {
                            const ordW = Math.min(1, Math.max(0.0001, g.orderWeight || 1));
                            if (g.buyTurn > 0) {
                                dn.buyTurnFull += g.buyTurn;
                                if (!g.zeroBrokerage) dn.buyOrdCnt += ordW;
                            }
                            if (g.sellTurn > 0) {
                                dn.sellTurnFull += g.sellTurn;
                                if (!g.zeroBrokerage) dn.sellOrdCnt += ordW;
                            }
                        }
                    }

                    const perOrderMap = new Map();
                    const sum = {
                        profileKey: '', exchange: '', plan, capPerOrder: plan === 'prime' ? 15 : 20,
                        turnover: 0, buyTurnover: 0, sellTurnover: 0,
                        brokerage: 0, transaction: 0, stt: 0, stamp: 0, sebi: 0, ipft: 0, gst: 0, total: 0
                    };
                    for (const dn of dayNotes.values()) {
                        const ref = dn.ref || {};
                        const dayBrk = computeFyersBrokerage({
                            symbol: campaign.symbol || ref.symbol || '',
                            exchange: ref.exchange || campaign.exchange || 0,
                            segment: ref.segment || campaign.segment || 0,
                            productType: ref.productType || campaign.productType || '',
                            buyTurnover: dn.buyTurnFull,
                            sellTurnover: dn.sellTurnFull,
                            buyOrderCount: dn.buyOrdCnt,
                            sellOrderCount: dn.sellOrdCnt,
                            plan,
                            contractNote: true,
                            tradeDate: dn.dayKey,
                            zeroBrokerage: (dn.buyOrdCnt === 0 && dn.sellOrdCnt === 0)
                        });
                        // Compute exact per-order brokerage (so split reversal orders with _chargeWeight < 1 never double-count ₹20 cap, even when mixed with full orders on the same day)
                        const brokCap = plan === 'prime' ? 15 : 20;
                        const { def } = classifyFyersFeeProfile({
                            symbol: campaign.symbol || ref.symbol || '',
                            exchange: ref.exchange || campaign.exchange || 0,
                            segment: ref.segment || campaign.segment || 0,
                            productType: ref.productType || campaign.productType || '',
                            tradeDate: dn.dayKey
                        });
                        let exactDayBrok = 0;
                        let hasFractionalOrder = false;
                        for (const o of dn.orders) {
                            if (o.isExpiryZero || o.zeroBrokerage) continue;
                            const oTurn = o.buyTurn + o.sellTurn;
                            if (!(oTurn > 0)) continue;
                            const ordW = Math.min(1, Math.max(0.0001, o.orderWeight || 1));
                            if (ordW < 0.9999) hasFractionalOrder = true;
                            const fullOrdTurn = oTurn / ordW;
                            exactDayBrok += Math.min(brokCap, fullOrdTurn * def.brokPct) * ordW;
                        }
                        if (hasFractionalOrder || exactDayBrok > 0 || (dn.buyOrdCnt === 0 && dn.sellOrdCnt === 0)) {
                            const nextBrok = r2(exactDayBrok);
                            if (Math.abs(nextBrok - dayBrk.brokerage) > 0.001) {
                                dayBrk.brokerage = nextBrok;
                                dayBrk.gst = r2(def.gst * (dayBrk.brokerage + dayBrk.transaction + dayBrk.sebi + dayBrk.ipft));
                                dayBrk.total = r2(dayBrk.brokerage + dayBrk.transaction + dayBrk.gst + dayBrk.sebi + dayBrk.stt + dayBrk.stamp + dayBrk.ipft);
                            }
                        }

                        if (!sum.profileKey) {
                            sum.profileKey = dayBrk.profileKey;
                            sum.exchange = dayBrk.exchange;
                        }
                        sum.turnover += dayBrk.turnover;
                        sum.buyTurnover += dayBrk.buyTurnover;
                        sum.sellTurnover += dayBrk.sellTurnover;
                        sum.brokerage += dayBrk.brokerage;
                        sum.transaction += dayBrk.transaction;
                        sum.stt += dayBrk.stt;
                        sum.stamp += dayBrk.stamp;
                        sum.sebi += dayBrk.sebi;
                        sum.ipft += dayBrk.ipft;
                        sum.gst += dayBrk.gst;
                        sum.total += dayBrk.total;

                        // Assign each order its true per-order brokerage (capped ₹20/₹15 per order, NEVER turnover-prorated across fills), while splitting turnover-based taxes
                        const dayTurn = dn.orders.reduce((s, o) => s + o.buyTurn + o.sellTurn, 0);
                        for (const o of dn.orders) {
                            const oTurn = o.buyTurn + o.sellTurn;
                            if (o.isExpiryZero || !(oTurn > 0)) {
                                perOrderMap.set(o.oid, computeFyersBrokerage({ symbol: campaign.symbol || ref.symbol || '', exchange: ref.exchange || campaign.exchange || 0, segment: ref.segment || campaign.segment || 0, productType: ref.productType || campaign.productType || '', buyTurnover: 0, sellTurnover: 0, buyOrderCount: 0, sellOrderCount: 0, plan, contractNote: true, tradeDate: dn.dayKey, zeroBrokerage: true }));
                                continue;
                            }
                            const ordW = Math.min(1, Math.max(0.0001, o.orderWeight || 1));
                            const fullOrdTurn = oTurn / ordW;
                            const share = dayTurn > 0 ? (oTurn / dayTurn) : (1 / Math.max(1, dn.orders.length));
                            const oSellShare = dn.sellTurnFull > 0 ? (o.sellTurn / dn.sellTurnFull) : 0;
                            const oBuyShare = dn.buyTurnFull > 0 ? (o.buyTurn / dn.buyTurnFull) : 0;
                            const oBrok = o.zeroBrokerage ? 0 : r2(Math.min(brokCap, fullOrdTurn * def.brokPct) * ordW);
                            const oTxn = r2(dayBrk.transaction * share);
                            const oStt = r2(dayBrk.stt * (o.sellTurn > 0 ? oSellShare : 0));
                            const oStamp = r2(dayBrk.stamp * (o.buyTurn > 0 ? oBuyShare : 0));
                            const oSebi = r2(dayBrk.sebi * share);
                            const oIpft = r2(dayBrk.ipft * share);
                            const oGst = r2(def.gst * (oBrok + oTxn + oSebi + oIpft));
                            perOrderMap.set(o.oid, {
                                ...dayBrk,
                                turnover: r2(oTurn),
                                buyTurnover: r2(o.buyTurn),
                                sellTurnover: r2(o.sellTurn),
                                brokerage: oBrok,
                                transaction: oTxn,
                                stt: oStt,
                                stamp: oStamp,
                                sebi: oSebi,
                                ipft: oIpft,
                                gst: oGst,
                                total: r2(oBrok + oTxn + oGst + oSebi + oStt + oStamp + oIpft)
                            });
                        }
                    }
                    for (const k of ['turnover', 'buyTurnover', 'sellTurnover', 'brokerage', 'transaction', 'stt', 'stamp', 'sebi', 'ipft', 'gst', 'total']) {
                        sum[k] = r2(sum[k]);
                    }
                    return { total: sum.total, totalBreakdown: sum, perOrderMap };
                },
                calibrateCampaignsToOfficialCharges: (campaigns, historyChargesOpt = null) => {
                    if (!Array.isArray(campaigns) || !campaigns.length) return campaigns;
                    const chargesList = Array.isArray(historyChargesOpt) ? historyChargesOpt : (this.state.historyCharges || []);
                    if (!chargesList.length) return campaigns;

                    const offByDay = new Map();
                    for (const ch of chargesList) {
                        if (!ch) continue;
                        const dk = normalizeIstDayStr(ch.dateStr || ch.date || ch.time || '');
                        if (dk) offByDay.set(dk, ch);
                    }
                    if (!offByDay.size) return campaigns;

                    const allocateCents = (targetCents, weightsList) => {
                        const n = (weightsList && weightsList[0] && weightsList[0].length) || 0;
                        const out = new Array(n).fill(0);
                        if (!n || targetCents === 0) return out;
                        const sign = targetCents < 0 ? -1 : 1;
                        const absTarget = Math.abs(Math.round(targetCents));
                        let wArr = [];
                        for (let pass = 0; pass < weightsList.length; pass++) {
                            const cand = weightsList[pass];
                            let s = 0;
                            const clean = cand.map((v) => { const x = Math.max(0, Number(v) || 0); s += x; return x; });
                            if (s > 0) { wArr = clean; break; }
                        }
                        if (!wArr.length) wArr = new Array(n).fill(1);
                        const sumW = wArr.reduce((a, b) => a + b, 0) || n;
                        const rem = [];
                        let used = 0;
                        for (let i = 0; i < n; i++) {
                            const exact = (absTarget * wArr[i]) / sumW;
                            const fl = Math.floor(exact);
                            out[i] = fl;
                            used += fl;
                            rem.push({ i, r: exact - fl });
                        }
                        rem.sort((a, b) => (b.r - a.r) || (a.i - b.i));
                        let left = absTarget - used;
                        for (let k = 0; k < rem.length && left > 0; k++, left--) out[rem[k].i] += 1;
                        if (sign < 0) for (let i = 0; i < n; i++) out[i] = -out[i];
                        return out;
                    };

                    const toCents = (v) => Math.round((Number(v) || 0) * 100);
                    const slotsByDay = new Map();
                    const slotsByCampaign = new Map();

                    for (let cIdx = 0; cIdx < campaigns.length; cIdx++) {
                        const c = campaigns[cIdx];
                        if (!c || c.isOpenInventory || c.isPriorWindowExit || c.gross_profit == null || !Array.isArray(c.legs) || !c.legs.length) continue;
                        const ordMap = new Map();
                        for (const lg of c.legs) {
                            const oid = String(lg.orderNumber || lg.order || lg.ticket || `fill_${ordMap.size}`);
                            let slot = ordMap.get(oid);
                            if (!slot) {
                                const dk = normalizeIstDayStr(lg.time || lg.updatedAtMs || 0);
                                slot = {
                                    cIdx,
                                    oid,
                                    dayKey: dk,
                                    side: String(lg.type || (Number(lg.side) === 1 ? 'BUY' : 'SELL')).toUpperCase(),
                                    buyTurn: 0,
                                    sellTurn: 0,
                                    turn: 0,
                                    isZeroExp: (/^[A-Z]{2}\d{5,}0{4,}$/i.test(oid) || /^EXP_/i.test(oid)) && Number(lg.tradePrice || lg.price || lg.close_price || 0) === 0,
                                    brk: lg._orderChargeBrk ? { ...lg._orderChargeBrk } : null,
                                    legs: []
                                };
                                ordMap.set(oid, slot);
                            }
                            const q = Number(lg.tradedQty ?? lg.lots ?? lg.volume ?? 0);
                            const p = Number(lg.tradePrice || lg.price || lg.close_price || lg.open_price || 0);
                            const tv = Number(lg.tradeValue || 0) || (q * p);
                            slot.turn += tv;
                            if (slot.side === 'BUY') slot.buyTurn += tv;
                            else slot.sellTurn += tv;
                            slot.legs.push({ lg, tv });
                        }
                        const cSlots = Array.from(ordMap.values());
                        slotsByCampaign.set(cIdx, cSlots);
                        for (const slot of cSlots) {
                            if (!slot.dayKey || slot.isZeroExp || !offByDay.has(slot.dayKey)) continue;
                            let arr = slotsByDay.get(slot.dayKey);
                            if (!arr) { arr = []; slotsByDay.set(slot.dayKey, arr); }
                            arr.push(slot);
                        }
                    }

                    if (!slotsByDay.size) return campaigns;

                    const touchedCampaigns = new Set();
                    for (const [dk, slots] of slotsByDay.entries()) {
                        const off = offByDay.get(dk);
                        if (!off || !slots.length) continue;
                        const activeSlots = slots.filter((s) => s.turn > 0);
                        if (!activeSlots.length) continue;

                        const brokC = toCents(off.brokerage);
                        const txnC = toCents(off.transactionCharges ?? off.transaction);
                        const sttC = toCents(off.stt);
                        const stampC = toCents(off.stamp);
                        const sebiC = toCents(off.sebi);
                        const ipftC = toCents(off.ipft);
                        let gstC = toCents(off.gst);
                        const offTotC = toCents(off.total);
                        const partsSum = brokC + txnC + sttC + stampC + sebiC + ipftC + gstC;
                        if (offTotC !== partsSum) gstC += (offTotC - partsSum);

                        const nonzeroTurn = activeSlots.map((s) => s.turn);
                        const sellTurnW = activeSlots.map((s) => s.sellTurn);
                        const buyTurnW = activeSlots.map((s) => s.buyTurn);
                        const brokAlloc = allocateCents(brokC, [activeSlots.map((s) => Number(s.brk && s.brk.brokerage || 0)), nonzeroTurn]);
                        const txnAlloc = allocateCents(txnC, [activeSlots.map((s) => Number(s.brk && s.brk.transaction || 0)), nonzeroTurn]);
                        const sttAlloc = allocateCents(sttC, [activeSlots.map((s) => Number(s.brk && s.brk.stt || 0)), sellTurnW, nonzeroTurn]);
                        const stampAlloc = allocateCents(stampC, [activeSlots.map((s) => Number(s.brk && s.brk.stamp || 0)), buyTurnW, nonzeroTurn]);
                        const sebiAlloc = allocateCents(sebiC, [activeSlots.map((s) => Number(s.brk && s.brk.sebi || 0)), nonzeroTurn]);
                        const ipftAlloc = allocateCents(ipftC, [activeSlots.map((s) => Number(s.brk && s.brk.ipft || 0)), nonzeroTurn]);
                        const gstW = activeSlots.map((s, i) => Number(s.brk && s.brk.gst || 0));
                        const gstFallback = activeSlots.map((_, i) => brokAlloc[i] + txnAlloc[i] + sebiAlloc[i] + ipftAlloc[i]);
                        const gstAlloc = allocateCents(gstC, [gstW, gstFallback, nonzeroTurn]);

                        for (let i = 0; i < activeSlots.length; i++) {
                            const sl = activeSlots[i];
                            const totC = brokAlloc[i] + txnAlloc[i] + sttAlloc[i] + stampAlloc[i] + sebiAlloc[i] + ipftAlloc[i] + gstAlloc[i];
                            const newBrk = {
                                ...(sl.brk || {}),
                                turnover: sl.brk ? sl.brk.turnover : Math.round(sl.turn * 100) / 100,
                                buyTurnover: sl.brk ? sl.brk.buyTurnover : Math.round(sl.buyTurn * 100) / 100,
                                sellTurnover: sl.brk ? sl.brk.sellTurnover : Math.round(sl.sellTurn * 100) / 100,
                                brokerage: brokAlloc[i] / 100,
                                transaction: txnAlloc[i] / 100,
                                stt: sttAlloc[i] / 100,
                                stamp: stampAlloc[i] / 100,
                                sebi: sebiAlloc[i] / 100,
                                ipft: ipftAlloc[i] / 100,
                                gst: gstAlloc[i] / 100,
                                total: totC / 100,
                                calibratedOfficial: true
                            };
                            sl.brk = newBrk;
                            const fillCents = allocateCents(totC, [sl.legs.map((x) => x.tv), sl.legs.map(() => 1)]);
                            for (let fIdx = 0; fIdx < sl.legs.length; fIdx++) {
                                const fl = sl.legs[fIdx].lg;
                                fl._estCharge = fillCents[fIdx] / 100;
                                fl._orderChargeBrk = newBrk;
                            }
                            const ordLegsArr = Array.isArray(campaigns[sl.cIdx]?.orderLegs) ? campaigns[sl.cIdx].orderLegs : [];
                            for (const ol of ordLegsArr) {
                                const olOid = String(ol.orderNumber || ol.order || ol.ticket || '');
                                if (olOid === sl.oid) {
                                    ol._estCharge = totC / 100;
                                    ol._orderChargeBrk = newBrk;
                                }
                            }
                            touchedCampaigns.add(sl.cIdx);
                        }
                    }

                    for (const cIdx of touchedCampaigns) {
                        const c = campaigns[cIdx];
                        const cSlots = slotsByCampaign.get(cIdx) || [];
                        let brokC = 0, txnC = 0, sttC = 0, stampC = 0, sebiC = 0, ipftC = 0, gstC = 0, turnC = 0, bTurnC = 0, sTurnC = 0;
                        for (const sl of cSlots) {
                            const b = sl.brk;
                            if (!b) continue;
                            brokC += toCents(b.brokerage);
                            txnC += toCents(b.transaction);
                            sttC += toCents(b.stt);
                            stampC += toCents(b.stamp);
                            sebiC += toCents(b.sebi);
                            ipftC += toCents(b.ipft);
                            gstC += toCents(b.gst);
                            turnC += toCents(b.turnover);
                            bTurnC += toCents(b.buyTurnover);
                            sTurnC += toCents(b.sellTurnover);
                        }
                        const totC = brokC + txnC + sttC + stampC + sebiC + ipftC + gstC;
                        c.chargesBreakdown = {
                            ...(c.chargesBreakdown || {}),
                            turnover: turnC / 100,
                            buyTurnover: bTurnC / 100,
                            sellTurnover: sTurnC / 100,
                            brokerage: brokC / 100,
                            transaction: txnC / 100,
                            stt: sttC / 100,
                            stamp: stampC / 100,
                            sebi: sebiC / 100,
                            ipft: ipftC / 100,
                            gst: gstC / 100,
                            total: totC / 100,
                            calibratedOfficial: true
                        };
                        c.commission = -(totC / 100);
                        c.profit = Math.round(toCents(c.gross_profit || 0) - totC) / 100;
                    }
                    return campaigns;
                },
                estimateTradeCharges: (item) => {
                    if (!item) return null;
                    const plan = this.rateLimiter.getPlan();
                    const legs = Array.isArray(item.legs) && item.legs.length ? item.legs : [item];
                    const ref = legs[legs.length - 1] || item;
                    let buyTurn = 0;
                    let sellTurn = 0;
                    const buyOrders = new Set();
                    const sellOrders = new Set();
                    const inferLegUnitMult = (leg) => {
                        const q = Number(leg.tradedQty ?? leg.lots ?? leg.volume ?? 0);
                        const p = Number(leg.tradePrice || leg.price || leg.close_price || 0);
                        const tv = Number(leg.tradeValue || 0);
                        if (q > 0 && p > 0 && tv > 0) {
                            const ratio = tv / (q * p);
                            if (ratio > 1.5 && Math.abs(ratio - Math.round(ratio)) < 0.05) return Math.round(ratio);
                        }
                        return 1;
                    };
                    if (Array.isArray(item.legs) && item.legs.length && Number(item.open_price) > 0 && Number(item.close_price) > 0 && !item.isOpenInventory) {
                        const unitMult = inferLegUnitMult(ref);
                        const closedQty = Number(item.lots || 0) * unitMult;
                        const buyIsOpen = String(item.type || '').toUpperCase() === 'BUY';
                        buyTurn = (buyIsOpen ? Number(item.open_price) : Number(item.close_price)) * closedQty;
                        sellTurn = (buyIsOpen ? Number(item.close_price) : Number(item.open_price)) * closedQty;
                        for (const lg of legs) {
                            const sideS = String(lg.type || (Number(lg.side) === 1 ? 'BUY' : 'SELL')).toUpperCase();
                            const oId = String(lg.orderNumber || lg.order || lg.ticket || '');
                            if (sideS === 'BUY' && oId) buyOrders.add(oId);
                            if (sideS === 'SELL' && oId) sellOrders.add(oId);
                        }
                    } else {
                        for (const lg of legs) {
                            const sideS = String(lg.type || (Number(lg.side) === 1 ? 'BUY' : 'SELL')).toUpperCase();
                            const q = Number(lg.tradedQty ?? lg.lots ?? lg.volume ?? 0);
                            const p = Number(lg.tradePrice || lg.price || lg.close_price || lg.open_price || 0);
                            const tv = Number(lg.tradeValue || 0) || (q * p);
                            const oId = String(lg.orderNumber || lg.order || lg.ticket || '');
                            if (sideS === 'BUY') {
                                buyTurn += tv;
                                if (oId) buyOrders.add(oId);
                            } else {
                                sellTurn += tv;
                                if (oId) sellOrders.add(oId);
                            }
                        }
                    }
                    return computeFyersBrokerage({
                        symbol: item.symbol || ref.symbol || '',
                        exchange: ref.exchange || item.exchange || 0,
                        segment: ref.segment || item.segment || 0,
                        productType: item.productType || ref.productType || '',
                        buyTurnover: buyTurn,
                        sellTurnover: sellTurn,
                        buyOrderCount: buyTurn > 0 ? Math.max(1, buyOrders.size) : 0,
                        sellOrderCount: sellTurn > 0 ? Math.max(1, sellOrders.size) : 0,
                        plan,
                        contractNote: true,
                        tradeDate: normalizeIstDayStr(ref.time || ref.updatedAtMs || item.closeTime || item.time || 0)
                    });
                },
                classifyLedgerEntry: (le) => classifyFyersLedgerEntry(le),
                onAccountStreamUpdate: (cb) => {
                    if (typeof cb === 'function') this._listeners.add(cb);
                }
            });

            // Upgrade TradingEngine 'fyers' adapter (strictly Read-Only) with 0 <head> bloat
            if (global.TradingEngine && typeof global.TradingEngine.registerBroker === 'function') {
                const roErr = {
                    success: false,
                    readOnly: true,
                    error: 'FYERS is in Read-Only mode (order execution disabled until static IP bridge is active).'
                };
                global.TradingEngine.registerBroker('fyers', {
                    name: 'Fyers',
                    readOnly: true,
                    isReady: () => Boolean(this.api && this.api.getActiveAccount()),
                    isConnected: () => {
                        if (!this.api) return false;
                        const acc = this.api.getActiveAccount();
                        return Boolean(acc && !this.api.isAccountExpired(acc));
                    },
                    getActiveAccount: () => (this.api ? this.api.getActiveAccount() : null),
                    getAccountSummary: () => this.getReadOnlyAccountSummary(),
                    getPositions: async () => (this.getReadOnlySnapshot().positions || []).filter((p) => p && Math.abs(Number(p.netQty ?? p.lots ?? p.qty ?? 0)) > 0),
                    getOrders: async () => (this.getReadOnlySnapshot().orders || []),
                    getHistory: async () => {
                        const s = this.getReadOnlySnapshot();
                        return (s.historyTrades && s.historyTrades.length) ? s.historyTrades : (s.trades || []);
                    },
                    cancelOrder: async () => ({ ...roErr }),
                    placeOrder: async () => ({ ...roErr }),
                    modifyPosition: async () => ({ ...roErr }),
                    closePosition: async () => ({ ...roErr }),
                    moveBreakEven: async () => ({ ...roErr }),
                    closePartial: async () => ({ ...roErr }),
                    subscribeQuotes: (sym) => {
                        if (this.api && typeof this.api.subscribeWsSymbol === 'function' && sym) {
                            this.api.subscribeWsSymbol(sym);
                        }
                    },
                    onPositionUpdate: (cb) => {
                        if (typeof cb !== 'function') return;
                        this._listeners.add((_d, evName) => {
                            if (evName === 'fyers_positions_updated' || evName === 'fyers_account_snapshot_updated' || evName === 'fyers_quote_m2m_updated') {
                                if (global.TradingEngine.getActiveBrokerKey() === 'fyers') {
                                    cb((this.getReadOnlySnapshot().positions || []).filter((p) => p && Math.abs(Number(p.netQty ?? p.lots ?? p.qty ?? 0)) > 0));
                                }
                            }
                        });
                    }
                });

                ['fyers_positions_updated', 'fyers_orders_updated', 'fyers_account_snapshot_updated'].forEach((ev) => {
                    global.addEventListener(ev, () => {
                        if (global.TradingEngine && global.TradingEngine.getActiveBrokerKey() === 'fyers') {
                            global.TradingEngine.notifyPositionListeners((this.getReadOnlySnapshot().positions || []).filter((p) => p && Math.abs(Number(p.netQty ?? p.lots ?? p.qty ?? 0)) > 0));
                        }
                    });
                });
            }

            // Enforce Read-Only block on TradeUI interaction flows for FYERS without bloating <head>
            const patchUiReadOnly = () => {
                const ui = global.TradeUIInstance;
                if (ui && typeof ui._getTradeAvailability === 'function' && !ui._fyersReadOnlyPatched) {
                    ui._fyersReadOnlyPatched = true;
                    const origAvail = ui._getTradeAvailability.bind(ui);
                    ui._getTradeAvailability = (symbol) => {
                        const res = origAvail(symbol);
                        const activeKey = global.TradingEngine ? global.TradingEngine.getActiveBrokerKey(symbol) : '';
                        if (activeKey === 'fyers' && res && res.enabled) {
                            return {
                                enabled: false,
                                reasonCode: 'read_only',
                                reason: 'FYERS is in Read-Only mode — view-only live account, positions, orders & trades (execution disabled until static IP bridge).'
                            };
                        }
                        return res;
                    };
                }
            };
            patchUiReadOnly();
            setTimeout(patchUiReadOnly, 500);

            this.onActiveAccountChanged();
        }
    }

    function initWhenReady() {
        if (!global.FyersAPI) return;
        if (global.FyersAPI.accountStream) return;
        const engine = new FyersAccountStreamEngine(global.FyersAPI);
        engine.bind();
        global.FyersRateLimiterClass = FyersRateLimiter;
        global.FyersAccountStreamEngine = FyersAccountStreamEngine;
    }

    initWhenReady();
})(window);
