// -----------------------------------------------------------------------
// Custom Datafeed Architecture
// DuckDB-WASM Parquet Datafeed with in-memory ArrayBuffer caching
// -----------------------------------------------------------------------

window.getExchangesConfig = function() {
    const defaultExchanges = [
        { value: '', name: 'All Exchanges', desc: 'All connected markets' },
        { value: 'MT5', name: 'MetaTrader 5', desc: 'MetaTrader 5 Multi-Broker Fleet' },
        { value: 'NSE', name: 'NSE', desc: 'National Stock Exchange of India' },
        { value: 'BSE', name: 'BSE', desc: 'Bombay Stock Exchange' },
        { value: 'MCX', name: 'MCX', desc: 'Multi Commodity Exchange' }
    ];

    try {
        let accounts = [];
        if (window.MT5API && Array.isArray(window.MT5API.accounts) && window.MT5API.accounts.length > 0) {
            accounts = window.MT5API.accounts;
        } else {
            const raw = localStorage.getItem('mt5_accounts_cache');
            if (raw) accounts = JSON.parse(raw);
        }

        const list = [{ value: '', name: 'All Exchanges', desc: 'All connected markets' }];
        const seen = new Set(['']);

        if (Array.isArray(accounts) && accounts.length > 0) {
            accounts.forEach(acc => {
                const exVal = window.MT5API && typeof window.MT5API.getCleanBrokerExchange === 'function'
                    ? window.MT5API.getCleanBrokerExchange(acc)
                    : (acc.server || 'MT5').split(/[-_\s]/)[0].toUpperCase();
                
                if (exVal && !seen.has(exVal)) {
                    seen.add(exVal);
                    let displayName = acc.nickname || exVal;
                    if (exVal === 'FUNDEDNEXT') displayName = 'FundedNext';
                    else if (exVal === 'THE 5%ERS') displayName = 'The 5%ers';
                    else if (exVal === 'METAQUOTES') displayName = 'MetaQuotes';
                    else if (exVal === 'FTMO') displayName = 'FTMO';
                    else if (exVal === 'EXNESS') displayName = 'Exness';
                    
                    const desc = `${acc.server || exVal}`;
                    list.push({ value: exVal, name: displayName, desc: desc });
                }
            });
        }

        list.push(
            { value: 'NSE', name: 'NSE', desc: 'National Stock Exchange of India' },
            { value: 'BSE', name: 'BSE', desc: 'Bombay Stock Exchange' },
            { value: 'MCX', name: 'MCX', desc: 'Multi Commodity Exchange' }
        );

        return list;
    } catch (_) {
        return defaultExchanges;
    }
};

const configurationData = {
    supported_resolutions: [
        // Ticks & Seconds
        '1T', '10T', '100T', '1000T',
        '1S', '5S', '10S', '15S', '30S', '45S',
        // Minutes
        '1', '2', '3', '5', '10', '15', '30', '45',
        // Hours
        '60', '120', '180', '240',
        // Days, Weeks, Months
        '1D', '1W', '1M', '3M', '6M', '12M'
    ],
    supports_marks: false,
    supports_timescale_marks: false,
    supports_time: true,
    exchanges: window.getExchangesConfig(),
    symbols_types: [
        { value: '', name: 'All' },
        { value: 'commodity', name: 'Commodities' },
        { value: 'forex', name: 'Forex' },
        { value: 'index', name: 'Indices' },
        { value: 'crypto', name: 'Crypto' },
        { value: 'stock', name: 'Stocks' },
        { value: 'futures', name: 'Futures' },
        { value: 'option', name: 'Options' }
    ]
};

// -----------------------------------------------------------------------
// Universal Market Schedule & Live Open/Close Status Engine
// Determines authoritative TradingView session specs and real-time open/closed state
// -----------------------------------------------------------------------
window.getMarketStatus = function(symbol) {
    const raw = (symbol || '').split(':').pop().toUpperCase().trim();
    const clean = raw.replace(/[^A-Z0-9_-]/g, '');

    // 1. Crypto CFD / Spot: 24/7 continuous trading
    if (clean.startsWith('BTC') || clean.startsWith('ETH') || clean.startsWith('SOL') || clean.includes('CRYPTO')) {
        return {
            isOpen: true,
            session: '24x7',
            timezone: 'Etc/UTC',
            market: 'CRYPTO',
            reason: '24/7 Crypto Market'
        };
    }

    // 2. Indian Equities & Indices (NSE / BSE: NIFTY, BANKNIFTY, SENSEX, etc.)
    const isIndianStock = clean.includes('NIFTY') || clean.includes('SENSEX') || 
                          clean.includes('BANKEX') || clean.includes('MIDCP') || 
                          clean.includes('FINNIFTY');
    if (isIndianStock) {
        const now = new Date();
        const istParts = new Intl.DateTimeFormat('en-US', {
            timeZone: 'Asia/Kolkata',
            hour12: false,
            weekday: 'short',
            hour: '2-digit',
            minute: '2-digit'
        }).formatToParts(now);

        let weekday = '', hour = 0, minute = 0;
        istParts.forEach(p => {
            if (p.type === 'weekday') weekday = p.value;
            if (p.type === 'hour') hour = parseInt(p.value, 10);
            if (p.type === 'minute') minute = parseInt(p.value, 10);
        });

        // Weekend check
        if (weekday === 'Sat' || weekday === 'Sun') {
            return {
                isOpen: false,
                session: '0915-1530:23456',
                timezone: 'Asia/Kolkata',
                market: 'NSE/BSE',
                reason: 'Weekend Closed (Opens Monday 09:15 IST)'
            };
        }

        const curMins = hour * 60 + minute;
        const openMins = 9 * 60 + 15;   // 09:15 IST = 555
        const closeMins = 15 * 60 + 30; // 15:30 IST = 930

        if (curMins >= openMins && curMins < closeMins) {
            return {
                isOpen: true,
                session: '0915-1530:23456',
                timezone: 'Asia/Kolkata',
                market: 'NSE/BSE',
                reason: 'Trading Session Active (09:15 - 15:30 IST)'
            };
        } else if (curMins < openMins) {
            return {
                isOpen: false,
                session: '0915-1530:23456',
                timezone: 'Asia/Kolkata',
                market: 'NSE/BSE',
                reason: `Pre-Market (Opens at 09:15 IST)`
            };
        } else {
            return {
                isOpen: false,
                session: '0915-1530:23456',
                timezone: 'Asia/Kolkata',
                market: 'NSE/BSE',
                reason: 'Market Closed for Today (Closed at 15:30 IST)'
            };
        }
    }

    // 3. Indian Commodities (MCX: 09:00-23:30 US DST / 09:00-23:55 US Winter)
    const isMcx = clean.includes('MCX') || clean.includes('CRUDE') || 
                  clean.includes('GOLD') || clean.includes('SILVER') || 
                  clean.includes('NATURALGAS') || clean.includes('NATGAS') ||
                  clean.includes('COPPER') || clean.includes('ZINC');
    if (isMcx) {
        const now = new Date();
        const istParts = new Intl.DateTimeFormat('en-US', {
            timeZone: 'Asia/Kolkata',
            hour12: false,
            weekday: 'short',
            hour: '2-digit',
            minute: '2-digit'
        }).formatToParts(now);

        let weekday = '', hour = 0, minute = 0;
        istParts.forEach(p => {
            if (p.type === 'weekday') weekday = p.value;
            if (p.type === 'hour') hour = parseInt(p.value, 10);
            if (p.type === 'minute') minute = parseInt(p.value, 10);
        });

        // MCX tracks US Daylight Saving: closes 23:55 IST in EST (winter), 23:30 IST in EDT (summer)
        let isUsDst = false;
        try {
            const nyParts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', timeZoneName: 'short' }).formatToParts(now);
            const tzName = (nyParts.find(p => p.type === 'timeZoneName') || {}).value || '';
            isUsDst = tzName.includes('EDT');
        } catch (_) {}
        const closeHour = 23;
        const closeMin = isUsDst ? 30 : 55;
        const closeStr = isUsDst ? '23:30' : '23:55';

        if (weekday === 'Sat' || weekday === 'Sun') {
            return {
                isOpen: false,
                session: '0900-2355:23456',
                timezone: 'Asia/Kolkata',
                market: 'MCX',
                reason: 'MCX Weekend Closed'
            };
        }

        const curMins = hour * 60 + minute;
        const openMins = 9 * 60;                 // 09:00 IST = 540
        const closeMins = closeHour * 60 + closeMin; // 1410 (summer) / 1435 (winter)

        if (curMins >= openMins && curMins < closeMins) {
            return {
                isOpen: true,
                session: '0900-2355:23456',
                timezone: 'Asia/Kolkata',
                market: 'MCX',
                reason: `MCX Live Session Active (09:00 - ${closeStr} IST)`
            };
        } else {
            return {
                isOpen: false,
                session: '0900-2355:23456',
                timezone: 'Asia/Kolkata',
                market: 'MCX',
                reason: 'MCX Market Closed'
            };
        }
    }

    // 4. Global Forex, Metals, and Indices (MT5 / International)
    // Evaluated against America/New_York (Universal institutional benchmark that automatically handles DST)
    const now = new Date();
    const nyParts = new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/New_York',
        hour12: false,
        weekday: 'short',
        hour: '2-digit',
        minute: '2-digit'
    }).formatToParts(now);

    let nyDay = '', nyHour = 0, nyMin = 0;
    nyParts.forEach(p => {
        if (p.type === 'weekday') nyDay = p.value;
        if (p.type === 'hour') nyHour = parseInt(p.value, 10);
        if (p.type === 'minute') nyMin = parseInt(p.value, 10);
    });
    const curMinsNy = nyHour * 60 + nyMin;

    // Helper to dynamically convert New York time to local IST string (automatically handles winter/summer DST)
    const nyTimeToIst = (h, m, baseDate = now) => {
        try {
            const nyDateStr = baseDate.toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
            const nyNowStr = baseDate.toLocaleString('en-US', { timeZone: 'America/New_York' });
            const utcNowStr = baseDate.toLocaleString('en-US', { timeZone: 'UTC' });
            const diffMs = new Date(nyNowStr) - new Date(utcNowStr);
            const [y, mo, d] = nyDateStr.split('-').map(Number);
            const targetUtcMs = Date.UTC(y, mo - 1, d, h, m) - diffMs;
            return new Date(targetUtcMs).toLocaleTimeString('en-US', {
                timeZone: 'Asia/Kolkata',
                hour: '2-digit',
                minute: '2-digit',
                hour12: false
            });
        } catch (e) {
            return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
        }
    };

    const isMetal = clean.includes('XAU') || clean.includes('XAG') || clean.includes('OIL');
    const isIndex = clean.includes('30') || clean.includes('100') || clean.includes('500') || clean.includes('DE40') || clean.includes('UK100');

    // Detect broker context: The 5%ers vs MetaQuotes-Demo vs FundedNext / FTMO / Standard Prop Firms
    const acc = (window.MT5API && typeof window.MT5API.getActiveAccount === 'function') ? window.MT5API.getActiveAccount() : null;
    const serverStr = (acc && acc.server) ? acc.server : '';
    const cleanBroker = (window.MT5API && typeof window.MT5API.getCleanBrokerExchange === 'function') ? window.MT5API.getCleanBrokerExchange(acc) : '';
    const is5ers = cleanBroker === 'THE 5%ERS' || serverStr.toLowerCase().includes('fivepercent');
    const isMetaQuotes = serverStr.toLowerCase().includes('metaquotes');
    const nyOffsetMin = (() => {
        try {
            const nyStr = now.toLocaleString('en-US', { timeZone: 'America/New_York' });
            const utcStr = now.toLocaleString('en-US', { timeZone: 'UTC' });
            return Math.round((new Date(nyStr) - new Date(utcStr)) / 60000);
        } catch (e) {
            return -300;
        }
    })();
    const isUsDstNow = nyOffsetMin > -270; // -240 (EDT) vs -300 (EST)
    const symInfo = (window.MT5API && typeof window.MT5API.getSymbolInfo === 'function') ? window.MT5API.getSymbolInfo(clean) : null;
    const liveQ = (window.MT5API && window.MT5API._liveQuotesBySymbol) ? window.MT5API._liveQuotesBySymbol.get(clean) : null;
    const mktCat = isMetal ? 'METALS' : (isIndex ? 'INDICES' : 'FOREX');
    let fallbackSess;
    if (isMetal) {
        if (is5ers) fallbackSess = isUsDstNow ? '2205-2050:23456' : '2305-2150:23456';
        else if (isMetaQuotes) fallbackSess = isUsDstNow ? '2200-2000:23456' : '2300-2100:23456';
        else fallbackSess = isUsDstNow ? '2205-2100:2345|2205-2045:6' : '2305-2200:2345|2305-2145:6';
    } else if (isIndex) {
        fallbackSess = isUsDstNow ? '2200-2100:23456' : '2300-2200:23456';
    } else {
        fallbackSess = isUsDstNow ? '2100-2100:23456' : '2200-2200:23456';
    }
    const defaultSession = (symInfo && symInfo.session) ? symInfo.session : fallbackSess;

    if (window.MT5API && window.MT5API.isConnected) {
        if (symInfo && Number(symInfo.trade_mode) === 0) {
            return { isOpen: false, session: defaultSession, timezone: 'Etc/UTC', market: mktCat, reason: 'Trading Disabled (MT5)' };
        }
        if (liveQ && typeof liveQ.market_open === 'boolean' && (Date.now() - Number(liveQ.updatedAt || 0)) < 20000) {
            return {
                isOpen: liveQ.market_open,
                session: defaultSession,
                timezone: 'Etc/UTC',
                market: mktCat,
                reason: liveQ.market_open ? 'Market Open - MT5 Live' : `Market Closed (${cleanBroker || 'MT5'} Session)`
            };
        }
        if (symInfo && typeof symInfo.market_open === 'boolean' && (Date.now() - Number(symInfo._fetchedAt || 0)) < 60000) {
            return {
                isOpen: symInfo.market_open,
                session: defaultSession,
                timezone: 'Etc/UTC',
                market: mktCat,
                reason: symInfo.market_open ? 'Market Open - MT5 Session' : `Market Closed (${cleanBroker || 'MT5'} Session)`
            };
        }
    }

    // Weekend Closure:
    // Closes Friday 17:00 NY (5:00 PM NY)
    // Reopens Sunday 18:00 NY (Forex opens 17:00 NY, Metals/Indices 18:00 NY)
    if (nyDay === 'Sat') {
        return {
            isOpen: false,
            session: defaultSession,
            timezone: 'Etc/UTC',
            market: isMetal ? 'METALS' : (isIndex ? 'INDICES' : 'FOREX'),
            reason: 'Weekend Closed (Opens Sunday Evening NY)'
        };
    }
    if (nyDay === 'Fri' && curMinsNy >= 17 * 60) {
        return {
            isOpen: false,
            session: defaultSession,
            timezone: 'Etc/UTC',
            market: isMetal ? 'METALS' : (isIndex ? 'INDICES' : 'FOREX'),
            reason: 'Weekend Closed (Closes Friday 5:00 PM NY)'
        };
    }
    if (nyDay === 'Sun') {
        const openSunMins = (isMetal || isIndex) ? (18 * 60) : (17 * 60);
        if (curMinsNy < openSunMins) {
            return {
                isOpen: false,
                session: defaultSession,
                timezone: 'Etc/UTC',
                market: isMetal ? 'METALS' : (isIndex ? 'INDICES' : 'FOREX'),
                reason: 'Weekend Closed (Opens Sunday Evening NY)'
            };
        }
    }

    // Daily Rollover Maintenance Breaks (Mon - Thu):
    // Metals (Gold/Silver):
    if (isMetal) {
        if (is5ers) {
            // The 5%ers Gold (XAUUSD): closes at 23:50 server time (16:50 NY) and reopens at 01:05 server time (18:05 NY)
            if (curMinsNy >= (16 * 60 + 50) && curMinsNy < (18 * 60 + 5)) {
                const startIst = nyTimeToIst(16, 50);
                const endIst = nyTimeToIst(18, 5);
                return {
                    isOpen: false,
                    session: defaultSession,
                    timezone: 'Etc/UTC',
                    market: 'METALS',
                    reason: `The 5%ers Daily Break (${startIst} - ${endIst} IST / Opens at ${endIst} IST)`
                };
            }
        } else {
            // MetaQuotes-Demo breaks 16:00-18:00 NY (21:00-23:00 UTC EST); Deriv/NY CFDs break 17:00-18:05 NY
            const brokerLabel = isMetaQuotes ? 'MetaQuotes-Demo' : (cleanBroker || 'Broker');
            const brStart = isMetaQuotes ? 16 * 60 : 17 * 60;
            const brEnd = isMetaQuotes ? 18 * 60 : 18 * 60 + 5;
            if (curMinsNy >= brStart && curMinsNy < brEnd) {
                const startIst = nyTimeToIst(Math.floor(brStart / 60), brStart % 60);
                const endIst = nyTimeToIst(Math.floor(brEnd / 60), brEnd % 60);
                return {
                    isOpen: false,
                    session: defaultSession,
                    timezone: 'Etc/UTC',
                    market: 'METALS',
                    reason: `${brokerLabel} Daily Break (${startIst} - ${endIst} IST / Opens at ${endIst} IST)`
                };
            }
        }
    }

    // Indices (US30, USTEC): Daily maintenance break 17:00 - 18:00 NY
    if (isIndex && (curMinsNy >= 17 * 60 && curMinsNy < 18 * 60)) {
        const startIst = nyTimeToIst(17, 0);
        const endIst = nyTimeToIst(18, 0);
        return {
            isOpen: false,
            session: defaultSession,
            timezone: 'Etc/UTC',
            market: 'INDICES',
            reason: `Daily Maintenance Break (${startIst} - ${endIst} IST / Opens at ${endIst} IST)`
        };
    }

    return {
        isOpen: true,
        session: defaultSession,
        timezone: 'Etc/UTC',
        market: isMetal ? 'METALS' : (isIndex ? 'INDICES' : 'FOREX'),
        reason: 'Market Open - Live Ticking'
    };
};

// -----------------------------------------------------------------------
// Structured Logger with color-coded output
// -----------------------------------------------------------------------
const DFLog = {
    _ts: () => new Date().toISOString().split('T')[1].slice(0, 12),
    info:  (tag, msg) => console.log(`%c[${DFLog._ts()}] [DF::${tag}]`, 'color:#2962FF;font-weight:bold', msg),
    warn:  (tag, msg) => console.warn(`%c[${DFLog._ts()}] [DF::${tag}]`, 'color:#FF9800;font-weight:bold', msg),
    error: (tag, msg, e) => console.error(`%c[${DFLog._ts()}] [DF::${tag}]`, 'color:#F44336;font-weight:bold', msg, e),
    debug: (tag, msg) => console.debug(`%c[${DFLog._ts()}] [DF::${tag}]`, 'color:#9E9E9E', msg),
};

// -----------------------------------------------------------------------
// In-memory Parquet file cache & DuckDB VFS registration
// Each URL is downloaded exactly ONCE, then all queries run locally.
// -----------------------------------------------------------------------
const parquetCache = {};
const _barsCacheOrder = [];
function pruneBarsCache(activeKey, maxKeys = 8, maxBarsPerKey = 25000) {
    if (typeof window === 'undefined' || !window._barsCache) return;
    if (activeKey) {
        const idx = _barsCacheOrder.indexOf(activeKey);
        if (idx >= 0) _barsCacheOrder.splice(idx, 1);
        _barsCacheOrder.push(activeKey);
        const arr = window._barsCache[activeKey];
        if (Array.isArray(arr) && arr.length > maxBarsPerKey) {
            window._barsCache[activeKey] = arr.slice(arr.length - maxBarsPerKey);
        }
    }
    const keys = Object.keys(window._barsCache);
    if (keys.length <= maxKeys) return;
    for (const k of _barsCacheOrder.slice()) {
        if (Object.keys(window._barsCache).length <= maxKeys) break;
        if (k !== activeKey && Object.prototype.hasOwnProperty.call(window._barsCache, k)) {
            delete window._barsCache[k];
        }
    }
}
const _lastBarOrder = [];
function pruneLastBarMap(activeKey, maxKeys = 24) {
    if (typeof window === 'undefined' || !window._tvLastBar) return;
    if (activeKey) {
        const idx = _lastBarOrder.indexOf(activeKey);
        if (idx >= 0) _lastBarOrder.splice(idx, 1);
        _lastBarOrder.push(activeKey);
    }
    const keys = Object.keys(window._tvLastBar);
    if (keys.length <= maxKeys) return;
    for (const k of _lastBarOrder.slice()) {
        if (Object.keys(window._tvLastBar).length <= maxKeys) break;
        if (k !== activeKey && Object.prototype.hasOwnProperty.call(window._tvLastBar, k)) {
            delete window._tvLastBar[k];
        }
    }
}
if (typeof window !== 'undefined') {
    window._tvPruneBarsCache = pruneBarsCache;
    window._tvPruneLastBar = pruneLastBarMap;
    window._tvParquetCache = parquetCache;
    window.addEventListener('DuckDBTerminated', () => {
        for (const k of Object.keys(parquetCache)) delete parquetCache[k];
    });
}

async function resolveParquetUrlWithFallback(url) {
    try {
        const m = url.match(/datasets\/deep776\/FYERS_([A-Z0-9_]+)\/resolve\/main\/([A-Z0-9_]+)\/option_data\/parquet\/([A-Z0-9_]+)\/([^/]+)$/);
        if (!m) return null;
        
        const baseTicker = m[1];
        const folder = m[3];
        const requestedFile = m[4];
        
        if (window.SyncManager) {
            const expiries = await window.SyncManager.getAllExpiries();
            let exp = expiries.find(e => e.folderPath === folder || (e.id && e.id.includes(folder)));
            if (!exp) {
                exp = { baseTicker, folderPath: folder, id: folder };
            }
            
            DFLog.warn('cache', `[404 Fallback] Requesting manual Tree API check (1000 files) for ${folder}...`);
            const realFiles = await window.SyncManager.ensureFilesLoaded(exp);
            
            if (realFiles && realFiles.length > 0) {
                const prefixMatch = requestedFile.match(/^([A-Z0-9\-]+_[A-Z0-9]+)_/);
                const prefix = prefixMatch ? prefixMatch[1] + '_' : requestedFile.split('_')[0];
                
                let matched = realFiles.find(f => {
                    const fn = f.path.split('/').pop();
                    return fn.startsWith(prefix);
                });

                // Futures contract fallback: handle month code / daily (D vs 1D) variations (e.g. GOLD27JANFUT vs GOLD27FEBFUT)
                if (!matched) {
                    const futParts = requestedFile.match(/^([A-Z]+?)\d{2}[A-Z]{3}FUT_([^_]+)_/);
                    if (futParts) {
                        const rawBase = futParts[1];
                        const reqSfx = futParts[2];
                        const sfxPattern = (reqSfx === 'D' || reqSfx === '1D') ? '(?:1D|D)' : reqSfx.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                        const futRe = new RegExp(`^${rawBase}\\d{2}[A-Z]{3}FUT_${sfxPattern}_`);
                        matched = realFiles.find(f => futRe.test(f.path.split('/').pop()));
                    }
                }
                
                if (matched) {
                    const realUrl = `https://huggingface.co/datasets/deep776/FYERS_${baseTicker}/resolve/main/${matched.path}`;
                    DFLog.info('cache', `[404 Fallback] Found confirmed real file in Tree API: ${matched.path}`);
                    return realUrl;
                } else {
                    DFLog.error('cache', `[404 Fallback] 100% Confirmation: File starting with "${prefix}" does NOT exist in ${folder}`);
                }
            }
        }
    } catch(e) {
        DFLog.error('cache', 'Error during fallback resolution', e);
    }
    return null;
}

async function ensureParquetLoaded(url) {
    if (!url || typeof url !== 'string' || url.includes('/undefined')) {
        DFLog.warn('cache', `ensureParquetLoaded called with invalid URL: ${url}`);
        return null;
    }

    if (parquetCache[url]) {
        DFLog.debug('cache', `HIT (Memory): ${url.split('/').pop()}`);
        return parquetCache[url].vfsName;
    }

    const t0 = performance.now();
    let buffer = null;
    let isDiskHit = false;

    // Check IndexedDB first
    if (window.SyncManager) {
        buffer = await window.SyncManager.getParquetFile(url);
    }

    if (buffer) {
        isDiskHit = true;
        DFLog.info('cache', `HIT (IndexedDB): ${url.split('/').pop()} in ${(performance.now() - t0).toFixed(0)}ms`);
    } else {
        DFLog.info('cache', `MISS — downloading: ${url.split('/').pop()}`);
        let response = await fetch(url);
        
        // 404 Fallback: If dynamic URL was not found, manually check the Tree API for confirmed dates!
        if (!response.ok && response.status === 404) {
            DFLog.warn('cache', `404 for ${url}. Attempting Tree API search fallback...`);
            const fallbackUrl = await resolveParquetUrlWithFallback(url);
            if (fallbackUrl && fallbackUrl !== url) {
                url = fallbackUrl;
                response = await fetch(url);
            }
        }

        if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
        buffer = await response.arrayBuffer();
        
        // Save to IndexedDB asynchronously
        if (window.SyncManager) {
            // We MUST create a copy using slice(0) because DuckDB's registerFileBuffer 
            // will detach the original ArrayBuffer by transferring it to WASM memory.
            window.SyncManager.saveParquetFile(url, buffer.slice(0)).catch(e => console.error("Failed to save parquet cache", e));
        }
    }

    const bytes = new Uint8Array(buffer);
    if (!isDiskHit) {
        const dt = (performance.now() - t0).toFixed(0);
        DFLog.info('cache', `Downloaded ${(bytes.length / 1024).toFixed(1)} KB in ${dt}ms`);
    }

    // Lazy-ensure DuckDB is booted right before mounting into VFS
    if (!window.db && typeof window._tvWaitForDuckDB === 'function') {
        await window._tvWaitForDuckDB(8000);
    }
    if (!window.db) return null;

    // Deterministic VFS filename from URL hash
    const vfsName = 'pq_' + simpleHash(url) + '.parquet';
    await window.db.registerFileBuffer(vfsName, bytes);
    parquetCache[url] = { vfsName, bytes };
    DFLog.info('cache', `Registered in DuckDB VFS as: ${vfsName}`);
    return vfsName;
}

window.ensureParquetLoaded = ensureParquetLoaded;

function simpleHash(str) {
    let h = 0;
    for (let i = 0; i < str.length; i++) {
        h = ((h << 5) - h + str.charCodeAt(i)) | 0;
    }
    return Math.abs(h).toString(36);
}

// -----------------------------------------------------------------------
// Resolution → Parquet file suffix mapping
// -----------------------------------------------------------------------
function resolutionToSuffix(resolution) {
    // 1. If exact parquet is available, use it (5S, 1, 5, 60, D)
    if (['1', '5', '60', 'D', '5S'].includes(resolution)) return resolution;
    
    // 2. For seconds, use smallest second available (5S)
    if (resolution.includes('S')) return '5S';
    
    // 3. For daily and higher, use daily (D)
    if (resolution.includes('D') || resolution.includes('W') || resolution.includes('M')) return 'D';
    
    // 4. For minutes, use smallest minute available (1)
    return '1';
}

// -----------------------------------------------------------------------
// Convert DuckDB Arrow result rows to TradingView bar objects
// DuckDB-WASM returns Apache Arrow Tables. int64 columns come as BigInt.
// -----------------------------------------------------------------------

function alignFyersDwmTime(bars, resolution) {
    if (resolution && (resolution.includes('D') || resolution.includes('W') || resolution.includes('M'))) {
        const unique = new Map();
        bars.forEach(b => {
            const d = new Date(b.time);
            d.setUTCHours(0, 0, 0, 0);
            b.time = d.getTime();
            
            if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) {
                unique.set(b.time, b);
            }
        });
        return Array.from(unique.values()).sort((a,b) => a.time - b.time);
    }
    return bars;
}





function getBarLimitCacheKey(symbolInfo, resolution) {
    if (!symbolInfo) return '';
    const raw = symbolInfo.name || symbolInfo.ticker || '';
    const clean = raw.split(':').pop().toUpperCase().replace(/[^A-Z0-9]/g, '');

    // Partition MT5 bar cache by broker exchange & account ID so account switches never serve stale broker bars
    const isMt5 = (symbolInfo.exchange && symbolInfo.exchange.includes('MT5')) ||
                  (symbolInfo.exchange && symbolInfo.exchange !== 'NSE' && symbolInfo.exchange !== 'BSE' && symbolInfo.exchange !== 'MCX') ||
                  (window.MT5API && window.MT5API.isMt5Symbol(clean));
    if (isMt5 && window.MT5API) {
        let acc = null;
        if (symbolInfo.exchange && symbolInfo.exchange !== 'MT5' && typeof window.MT5API.resolveAccountForExchange === 'function') {
            acc = window.MT5API.resolveAccountForExchange(symbolInfo.exchange);
        } else if (symbolInfo.exchange && symbolInfo.exchange !== 'MT5' && window.MT5API.accounts) {
            acc = window.MT5API.accounts.find(a => window.MT5API.getCleanBrokerExchange(a) === symbolInfo.exchange);
        }
        if (!acc) acc = window.MT5API.getActiveAccount();
        const accId = acc ? acc.id : 'default';
        return `MT5_${accId}_${clean}_${resolution}`;
    }

    return `${clean}_${resolution}`;
}
function getChartBarScale(feedRes) {
    let chartRes = '';
    try { chartRes = window.tvWidget?.activeChart?.()?.resolution?.() || ''; } catch (_) {}
    const secOf = (r) => { const s = String(r || '1').toUpperCase().trim(); return s.includes('D') ? 86400 : s.includes('W') ? 604800 : s.includes('M') ? 2592000 : s.endsWith('S') ? Math.max(1, parseInt(s, 10) || 5) : s.endsWith('T') ? 1 : Math.max(60, (parseInt(s, 10) || 1) * 60); };
    const ratio = chartRes ? Math.max(1, Math.min(240, Math.round(secOf(chartRes) / secOf(feedRes)))) : 1;
    return { ratio, chartRes: chartRes || feedRes };
}

function isMcxSymbolInfo(symbolInfo) {
    if (!symbolInfo) return false;
    if (symbolInfo.exchange === 'MCX') return true;
    const n = String(symbolInfo.name || '').toUpperCase();
    return n.includes('CRUDE') || n.includes('GOLD') || n.includes('SILVER') || n.includes('NATURALGAS') || n.includes('NATGAS') || n.includes('COPPER') || n.includes('ZINC');
}

function _isCut(s){return !!(window.TVBarReplayBridge?.isCuttingHistory?.(s)||window.TVChunkRecorder?.isActiveFor?.(s)||window.TVHistJumpWindow?.isSymbolActive?.(s));}
function safeHistoryCallback(bars, cb, resolution, symbolInfo = null) {
    let safeBars = bars;
    const resString = resolution ? resolution.toString() : 'undefined';
    const sfx = resolution ? resolutionToSuffix(resolution) : 'undefined';
    const isDWM = resolution && (resString.includes('D') || resString.includes('W') || resString.includes('M') || sfx === 'D');
    const isMcx = isMcxSymbolInfo(symbolInfo);
    
    if (isDWM) {
        const unique = new Map();
        safeBars.forEach(b => {
            let tNum = Number(b.time);
            const d = new Date(tNum);
            d.setUTCHours(0, 0, 0, 0);
            b.time = d.getTime();
            
            // PREVENT TRADINGVIEW SNAP BUG
            if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) {
                unique.set(b.time, b);
            }
        });
        safeBars = Array.from(unique.values()).sort((a,b) => a.time - b.time);
        
        // Apply date range filter if configured in DatasetTimingManager
        if (window.DatasetTimingManager && typeof window.DatasetTimingManager.filterBars === 'function') {
            safeBars = window.DatasetTimingManager.filterBars(safeBars, resolution, symbolInfo, isMcx);
        }
    } else {
        // Intraday: filter via DatasetTimingManager (or fallback to strict RTH session)
        if (window.DatasetTimingManager && typeof window.DatasetTimingManager.filterBars === 'function') {
            safeBars = window.DatasetTimingManager.filterBars(safeBars, resolution, symbolInfo, isMcx);
        } else {
            const filtered = [];
            for (const b of safeBars) {
                let tNum = Number(b.time);
                b.time = tNum;
                const istDate = new Date(tNum + 19800000);
                const mins = istDate.getUTCHours() * 60 + istDate.getUTCMinutes();
                if (isMcx) {
                    if (mins < 540 || mins > 1435) continue; // MCX: 09:00 - 23:55 IST (covers winter & summer)
                } else {
                    if (mins < 555 || mins >= 930) continue;  // NSE/BSE: 09:15 - 15:30 IST (full market session)
                }
                filtered.push(b);
            }
            safeBars = filtered;
        }
    }
    
    const dedupedBars = [];
    let lastTime = -1;
    for (let b of safeBars) {
        if (b.time > lastTime) {
            dedupedBars.push(b);
            lastTime = b.time;
        }
    }
    
    if (dedupedBars.length === 0) {
        if (bars.length > 0) {
            cb([], { noData: true, nextTime: bars[0].time - 86400000 });
        } else {
            cb([], { noData: true });
        }
    } else {
        const lastBar = dedupedBars[dedupedBars.length - 1];
        const _inReplayCut = _isCut(symbolInfo);
        if (!_inReplayCut && !(window._tvReplayBypassDepth > 0) && lastBar && lastBar.close != null) {
            if (!window._tvLatestMarketPrice) window._tvLatestMarketPrice = {};
            const p = Number(lastBar.close);
            window._tvCurrentLastPrice = p;
            window._tvCurrentLastPriceSym = symbolInfo?.name || '';
            if (symbolInfo) {
                if (symbolInfo.name) {
                    window._tvLatestMarketPrice[symbolInfo.name.toUpperCase()] = p;
                    const cleanName = symbolInfo.name.replace(/^[A-Z0-9_-]+:/, '').toUpperCase();
                    window._tvLatestMarketPrice[cleanName] = p;
                }
                if (symbolInfo.ticker) {
                    window._tvLatestMarketPrice[symbolInfo.ticker.toUpperCase()] = p;
                }
            }
            if (window.TradeUIInstance && typeof window.TradeUIInstance.onLivePriceUpdate === 'function') {
                window.TradeUIInstance.onLivePriceUpdate(p, symbolInfo ? symbolInfo.name : null);
            }
        }
        let returnBars = dedupedBars;
        let hitLimit = false;

        if (!_inReplayCut && window.BarLimitManager && symbolInfo) {
            const maxBarsLimit = window.BarLimitManager.getLimit(), genKey = getBarLimitCacheKey(symbolInfo, resolution);
            const { ratio, chartRes } = getChartBarScale(resolution), limitKey = getBarLimitCacheKey(symbolInfo, chartRes);
            const currentLoaded = window.BarLimitManager.getBarCount(limitKey), remaining = Math.max(0, maxBarsLimit - currentLoaded) * ratio;
            if (remaining <= 0) { window.BarLimitManager.onLimitBoundaryReached(limitKey, returnBars.length > 0 ? Math.floor(returnBars[0].time / 1000) : null); cb([], { noData: true }); return; }
            if (returnBars.length >= remaining) { returnBars = returnBars.slice(returnBars.length - remaining); window.BarLimitManager.setBarCount(limitKey, maxBarsLimit); hitLimit = true; }
            else { window.BarLimitManager.incrementBarCount(limitKey, Math.max(1, Math.round(returnBars.length / ratio))); }

            if (!window._barsCache) window._barsCache = {};
            const bMap = new Map();
            for (const b of (window._barsCache[genKey] || [])) bMap.set(b.time, b);
            for (const b of returnBars) bMap.set(b.time, b);
            window._barsCache[genKey] = Array.from(bMap.values()).sort((a, b) => a.time - b.time);
            pruneBarsCache(genKey);

            const oldestSec = returnBars.length > 0 ? Math.floor(returnBars[0].time / 1000) : null;
            if (oldestSec) window.BarLimitManager.setOldestBar(limitKey, oldestSec);
            if (hitLimit) { window.BarLimitManager.onLimitBoundaryReached(limitKey, oldestSec); cb(returnBars, { noData: true }); return; }
        }

        cb(returnBars, { noData: false });
    }
}




function arrowToTVBars(arrowResult, resolution = '', symbolInfo = null) {
    const bars = [];
    const seenTimes = new Set();
    
    const resString = resolution ? resolution.toString() : '';
    const sfx = resolution ? resolutionToSuffix(resolution) : '';
    const isDWM = resString.includes('D') || resString.includes('W') || resString.includes('M') || sfx === 'D';
    const isMcx = isMcxSymbolInfo(symbolInfo);
    
    for (const row of arrowResult) {
        let t = Number(row.time);
        
        if (isDWM) {
            // Daily/Weekly/Monthly Parquet files ALREADY have true 00:00:00 UTC timestamps.
            // DO NOT subtract 5.5 hours, otherwise it pushes Monday to Sunday!
            const d = new Date(t);
            d.setUTCHours(0, 0, 0, 0);
            t = d.getTime();
        } else {
            // Intraday Parquet files store "09:15 IST" as "09:15 UTC" (pseudo-UTC)
            // Subtract 5.5 hours to convert back to true UTC
            t -= 19800000;

            // Strictly filter out non-RTH (Regular Trading Hours) bars to match TradingView RTH sessions
            const istDate = new Date(t + 19800000);
            const mins = istDate.getUTCHours() * 60 + istDate.getUTCMinutes();
            if (isMcx) {
                if (mins < 540 || mins > 1435) continue; // MCX: 09:00 - 23:55 IST (covers winter & summer)
            } else {
                if (mins < 555 || mins >= 930) continue;  // NSE/BSE: 09:15 - 15:30 IST (full market session)
            }
        }
        
        if (seenTimes.has(t)) continue;
        seenTimes.add(t);
        
        bars.push({
            time:   t,
            open:   Number(row.open),
            high:   Number(row.high),
            low:    Number(row.low),
            close:  Number(row.close),
            volume: Number(row.volume),
        });
    }
    return bars;
}

window.triggerTvCacheReset = (symbol) => {
    console.log('[datafeed] triggerTvCacheReset notice for:', symbol || 'all');
    // IMPORTANT: Do NOT invoke onResetCacheNeededCallback() here!
    // In TradingView's direct transport, invoking onResetCacheNeededCallback causes the library
    // to execute unsubscribeBars() and permanently unhook the active chart from real-time streaming.
    // Real-time ticks stream continuously and self-heal automatically without dropping subscriptions.
};

/**
 * Tracks chart visibility, window focus, and pointer/keyboard activity across both
 * the main window and the TradingView chart iframe so active focused viewing delivers
 * raw 0ms MT5-like tick-by-tick repaints, while background/unattended tabs conserve heap.
 */
const TVFocusTracker = (function () {
    const IDLE_THRESHOLD_MS = 15 * 60 * 1000; // 15 min unattended -> background eco throttle
    const ACTIVITY_EVENTS = ['mousemove', 'mousedown', 'keydown', 'wheel', 'touchstart'];
    const resumeCallbacks = new Set();
    let lastActivityTime = Date.now();
    let iframePollTimer = null;

    const markActive = () => {
        lastActivityTime = Date.now();
    };

    const notifyResumeIfVisible = () => {
        if (typeof document !== 'undefined' && !document.hidden) {
            markActive();
            resumeCallbacks.forEach((cb) => {
                try { cb(); } catch (_) {}
            });
        }
    };

    const attachDocListeners = (doc) => {
        if (!doc || doc.__tvFocusActivityHooked) return;
        doc.__tvFocusActivityHooked = true;
        ACTIVITY_EVENTS.forEach((evt) => {
            try { doc.addEventListener(evt, markActive, { passive: true, capture: true }); } catch (_) {}
        });
    };

    const ensureIframeHooked = () => {
        try {
            const iframe = document.querySelector('#tv_chart_container iframe') || document.querySelector('iframe[id^="tradingview_"]');
            if (iframe && iframe.contentDocument) {
                attachDocListeners(iframe.contentDocument);
            }
        } catch (_) {}
    };

    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
        attachDocListeners(document);
        window.addEventListener('focus', notifyResumeIfVisible, { passive: true });
        document.addEventListener('visibilitychange', notifyResumeIfVisible, { passive: true });
        ensureIframeHooked();
        iframePollTimer = setInterval(ensureIframeHooked, 5000);
    }

    return {
        isFocusedAndActive() {
            if (typeof document === 'undefined') return true;
            if (document.hidden) return false;
            ensureIframeHooked();
            const hasFocus = typeof document.hasFocus === 'function' ? document.hasFocus() : true;
            const isIdle = (Date.now() - lastActivityTime) >= IDLE_THRESHOLD_MS;
            return hasFocus && !isIdle;
        },
        getAdaptiveThrottleMs() {
            const pMem = (typeof window !== 'undefined' && window.performance) ? window.performance.memory : null;
            const usedMB = pMem ? (pMem.usedJSHeapSize / (1024 * 1024)) : 0;
            const isIdle = (Date.now() - lastActivityTime) >= IDLE_THRESHOLD_MS;

            if (typeof document !== 'undefined' && document.hidden) {
                // Background tab: keep indicators & strategies fed at 10 Hz while memory is healthy,
                // step down to gentle eco mode only if heap grows or user has been idle overnight.
                return (usedMB >= 1200 || isIdle) ? 400 : 100;
            }
            if (usedMB >= 2000) {
                return 250; // Elevated heap protection: 4fps cap
            }
            if (isIdle && (typeof document === 'undefined' || typeof document.hasFocus !== 'function' || !document.hasFocus())) {
                return 300; // Unattended idle overnight
            }
            // Active / visible viewing (including multi-monitor or interacting with side panels):
            // 0ms raw tick-by-tick dispatch so chart, indicators, and strategies receive every tick instantly.
            return 0;
        },
        onResume(cb) {
            resumeCallbacks.add(cb);
            return () => resumeCallbacks.delete(cb);
        }
    };
})();
window.TVFocusTracker = TVFocusTracker;

/**
 * Shared real-time bar dispatcher used by both MT5 and Fyers subscriptions.
 * Accumulates every tick cleanly and dispatches immediately (0ms) when focused,
 * or adaptively throttles with a trailing-edge flush when unfocused/hidden/idle.
 */
function createAdaptiveRealtimeDispatcher(onRealtimeCallback, getFloorTime = null) {
    let lastDispatchTime = 0;
    let lastEmittedBarTime = Number(typeof getFloorTime === 'function' ? getFloorTime() : 0) || 0;
    let throttleTimer = null;
    let pendingBar = null;
    let disposed = false;

    const getEffectiveFloor = () => {
        const ext = Number(typeof getFloorTime === 'function' ? getFloorTime() : 0) || 0;
        if (ext > lastEmittedBarTime) lastEmittedBarTime = ext;
        return lastEmittedBarTime;
    };

    const emitSafe = (barToSend) => {
        if (disposed || !barToSend) return;
        const bTime = Number(barToSend.time || 0);
        if (!(bTime > 0) || bTime < getEffectiveFloor()) {
            return;
        }
        lastEmittedBarTime = bTime;
        lastDispatchTime = performance.now();
        onRealtimeCallback(barToSend);
    };

    const flushPending = () => {
        if (throttleTimer) {
            clearTimeout(throttleTimer);
            throttleTimer = null;
        }
        if (!disposed && pendingBar) {
            const barToSend = pendingBar;
            pendingBar = null;
            emitSafe(barToSend);
        }
    };

    const unlistenResume = TVFocusTracker.onResume(() => {
        if (!disposed && pendingBar) {
            flushPending();
        }
    });

    return {
        dispatch(bar, forceImmediate = false) {
            if (disposed || !bar) return;
            const bTime = Number(bar.time || 0);
            if (!(bTime > 0) || bTime < getEffectiveFloor()) {
                return;
            }
            if (pendingBar && bTime > pendingBar.time) {
                flushPending();
            }

            const throttleMs = forceImmediate ? 0 : TVFocusTracker.getAdaptiveThrottleMs();

            if (throttleMs <= 0) {
                if (throttleTimer) {
                    clearTimeout(throttleTimer);
                    throttleTimer = null;
                }
                pendingBar = null;
                emitSafe({ ...bar });
                return;
            }

            const now = performance.now();
            const elapsed = now - lastDispatchTime;
            if (elapsed >= throttleMs) {
                if (throttleTimer) {
                    clearTimeout(throttleTimer);
                    throttleTimer = null;
                }
                pendingBar = null;
                emitSafe({ ...bar });
            } else {
                pendingBar = { ...bar };
                if (!throttleTimer) {
                    throttleTimer = setTimeout(flushPending, Math.max(16, throttleMs - elapsed));
                }
            }
        },
        cleanup() {
            disposed = true;
            if (throttleTimer) {
                clearTimeout(throttleTimer);
                throttleTimer = null;
            }
            pendingBar = null;
            unlistenResume();
        }
    };
}

function syncGlobalLivePrice(s,c,p,b,a){if(!p||isNaN(p)||p<=0)return;if(!window._tvLatestMarketPrice)window._tvLatestMarketPrice={};const n=Number(p);window._tvCurrentLastPrice=n;window._tvCurrentLastPriceSym=(s&&s.name)||c||'';if(c)window._tvLatestMarketPrice[c]=n;if(s){if(s.name){const u=s.name.toUpperCase();window._tvLatestMarketPrice[u]=n;window._tvLatestMarketPrice[u.replace(/^[A-Z0-9_-]+:/,'')]=n;}if(s.ticker)window._tvLatestMarketPrice[s.ticker.toUpperCase()]=n;}window.TVBidAskQuotes?.emit?.(s,c,n,b,a);}

// Datafeed
const Datafeed = {
    onReady: (callback) => {
        if (typeof window.getExchangesConfig === 'function') {
            configurationData.exchanges = window.getExchangesConfig();
        }
        setTimeout(() => callback(configurationData));
    },

    searchSymbols: async (userInput, exchange, symbolType, onResultReadyCallback) => {
        const query = (userInput || '').toUpperCase().trim();
        const results = [];
        const popMap = { 'XAUUSD':1, 'EURUSD':2, 'GBPUSD':3, 'USDJPY':4, 'US30':5, 'USTEC':6, 'US500':7, 'BTCUSD':8, 'NIFTY50-INDEX':9, 'BANKNIFTY-INDEX':10, 'SENSEX-INDEX':11, 'FINNIFTY-INDEX':12, 'MIDCPNIFTY-INDEX':13 };

        try {
            const isIndianOnly = exchange === 'NSE' || exchange === 'BSE' || exchange === 'MCX';
            const isMt5Allowed = !isIndianOnly;
            const isIndianAllowed = !exchange || exchange === 'NSE' || exchange === 'BSE' || exchange === 'MCX';

            // 1. MT5 Symbols Search Across All Matching Broker Fleet Accounts
            if (isMt5Allowed && window.MT5API) {
                try {
                    let targetAccounts = [];
                    const allAccounts = (window.MT5API.accounts && window.MT5API.accounts.length > 0)
                        ? window.MT5API.accounts
                        : [];

                    if (exchange && exchange !== 'MT5') {
                        // Specific broker exchange selected in dropdown (e.g. 'FUNDEDNEXT', 'THE 5%ERS', 'METAQUOTES')
                        targetAccounts = allAccounts.filter(a => {
                            const cleanEx = window.MT5API.getCleanBrokerExchange(a);
                            return cleanEx === exchange || 
                                   (a.server && a.server.toUpperCase().includes(exchange)) ||
                                   (a.nickname && a.nickname.toUpperCase().includes(exchange));
                        });
                    } else {
                        // 'All sources' or generic 'MT5' selected -> include all connected fleet accounts
                        targetAccounts = allAccounts;
                    }

                    // Fallback to active account if targetAccounts is empty
                    if (targetAccounts.length === 0) {
                        const active = window.MT5API.getActiveAccount();
                        if (active) targetAccounts = [active];
                    }

                    const limitPerAccount = exchange ? 120 : (query ? 40 : 20);

                    // Fetch symbols for each target account concurrently
                    await Promise.all(targetAccounts.map(async (acc) => {
                        try {
                            const cleanEx = window.MT5API.getCleanBrokerExchange(acc);
                            const syms = await window.MT5API.fetchSymbols(query, symbolType || '', acc.id);
                            if (syms && syms.length > 0) {
                                syms.slice(0, limitPerAccount).forEach(s => {
                                    const symName = s.symbol || s.name;
                                    const fullSym = `${cleanEx}:${symName}`;
                                    results.push({
                                        symbol: symName,
                                        ticker: fullSym,
                                        full_name: fullSym,
                                        description: s.description || `${cleanEx} ${symName}`,
                                        exchange: cleanEx,
                                        type: s.type || s.category || 'forex'
                                    });
                                });
                            }
                        } catch (accErr) {
                            console.warn('[datafeed] Error searching account:', acc.id, accErr);
                        }
                    }));
                } catch (mt5Err) {
                    console.warn('[datafeed] MT5 searchSymbols notice:', mt5Err);
                }
            }

            // 2. Pre-Indexed Indian Base Indices & Commodities
            if (isIndianAllowed) {
                const INDICES = [
                    { symbol: 'NIFTY50-INDEX', full_name: 'NIFTY50-INDEX', description: 'NIFTY 50 Index', exchange: 'NSE', type: 'index' },
                    { symbol: 'BANKNIFTY-INDEX', full_name: 'BANKNIFTY-INDEX', description: 'NIFTY Bank Index', exchange: 'NSE', type: 'index' },
                    { symbol: 'FINNIFTY-INDEX', full_name: 'FINNIFTY-INDEX', description: 'NIFTY Financial Services Index', exchange: 'NSE', type: 'index' },
                    { symbol: 'SENSEX-INDEX', full_name: 'SENSEX-INDEX', description: 'BSE SENSEX Index', exchange: 'BSE', type: 'index' },
                    { symbol: 'MIDCPNIFTY-INDEX', full_name: 'MIDCPNIFTY-INDEX', description: 'NIFTY Midcap Select Index', exchange: 'NSE', type: 'index' },
                    { symbol: 'CRUDEOIL', full_name: 'CRUDEOIL', description: 'Crude Oil Futures', exchange: 'MCX', type: 'futures' },
                    { symbol: 'GOLD', full_name: 'GOLD', description: 'Gold Futures', exchange: 'MCX', type: 'futures' },
                    { symbol: 'SILVER', full_name: 'SILVER', description: 'Silver Futures', exchange: 'MCX', type: 'futures' },
                ];

                INDICES.forEach(idx => {
                    if (symbolType && symbolType !== idx.type) return;
                    if (exchange && exchange !== idx.exchange) return;
                    if (!query || idx.symbol.includes(query) || idx.description.toUpperCase().includes(query)) {
                        results.push(idx);
                    }
                });

                // 3. Deep Option Contracts (Searched on-demand only when user types strike/option/futures queries)
                const isOptionQuery = query && (query.includes('CE') || query.includes('PE') || query.includes('FUT') || /\d{3,}/.test(query) || symbolType === 'option' || symbolType === 'futures');
                if (isOptionQuery && window.SyncManager) {
                    try {
                        const expiries = await window.SyncManager.getAllExpiries();
                        for (let exp of expiries) {
                            for (let f of exp.files) {
                                const filename = f.path.split('/').pop();
                                const match = filename.match(/[A-Z]+.+?(\d{3,6})([CP]E)_/);
                                if (match) {
                                    const symbol = filename.split('_')[0];
                                    if (symbol.includes(query)) {
                                        const strike = parseInt(match[1], 10);
                                        const type = match[2];
                                        const typeDesc = type === 'CE' ? 'CALL' : 'PUT';
                                        const baseName = symbol.replace(/\d.*/, '');
                                        const desc = `${baseName} ${strike} ${typeDesc} (${exp.day} ${exp.monthLabel} ${exp.year})`;
                                        results.push({
                                            symbol: symbol,
                                            ticker: symbol,
                                            full_name: symbol,
                                            description: desc,
                                            exchange: (exp.baseTicker || "NSE_").split('_')[0],
                                            type: "option"
                                        });
                                        if (results.length > 60) break;
                                    }
                                }
                            }
                            if (results.length > 60) break;
                        }
                    } catch (_) {}
                }
                const extraFno = window.FyersIndusHistory?.getSearchFallbackSymbols?.(query, exchange, symbolType);
                if (Array.isArray(extraFno) && extraFno.length) results.push(...extraFno);
            }
        } catch(e) {
            console.error("Search error", e);
        }

        // Deduplicate symbols by unique full_name (broker:symbol) so every broker's ticker is preserved!
        const unique = [];
        const seen = new Set();
        for (let r of results) {
            const k = (r.full_name || r.ticker || `${r.exchange}:${r.symbol}`).toUpperCase();
            if (!seen.has(k)) {
                seen.add(k);
                unique.push(r);
            }
        }

        // Intelligent Ranking:
        // Rank 1: Exact symbol match (e.g. XAUUSD)
        // Rank 2: Active broker's exact symbol match gets precedence
        // Rank 3: Symbol starts with query
        // Rank 4: Description contains query
        // Rank 5: Popularity priority booster
        if (query) {
            const activeAcc = window.MT5API ? window.MT5API.getActiveAccount() : null;
            const activeBroker = activeAcc && window.MT5API ? window.MT5API.getCleanBrokerExchange(activeAcc) : '';

            unique.sort((a, b) => {
                const aSym = a.symbol.toUpperCase();
                const bSym = b.symbol.toUpperCase();

                // 1. Exact match always wins
                const aIsExact = (aSym === query);
                const bIsExact = (bSym === query);
                if (aIsExact && !bIsExact) return -1;
                if (bIsExact && !aIsExact) return 1;

                // If both exact match, active broker's ticker ranks first
                if (aIsExact && bIsExact && activeBroker) {
                    if (a.exchange === activeBroker && b.exchange !== activeBroker) return -1;
                    if (b.exchange === activeBroker && a.exchange !== activeBroker) return 1;
                }

                // 2. Starts with query
                const aStarts = aSym.startsWith(query);
                const bStarts = bSym.startsWith(query);
                if (aStarts && !bStarts) return -1;
                if (!aStarts && bStarts) return 1;

                // 3. Popularity booster
                const aPop = popMap[aSym] || 99;
                const bPop = popMap[bSym] || 99;
                if (aPop !== bPop) return aPop - bPop;

                return (a.full_name || aSym).localeCompare(b.full_name || bSym);
            });
        }

        onResultReadyCallback(unique.slice(0, 120));
    },

    resolveSymbol: (symbolName, onSymbolResolvedCallback, onResolveErrorCallback) => {
        let exchange = 'NSE';
        let session = '0915-1530'; // Standard NSE/BSE trading hours
        
        let isLive = false;
        let actualName = String(symbolName || '').replace(/^FYERS:/i, '').trim();
        if (symbolName.includes('|LIVE')) {
            isLive = true;
            actualName = symbolName.split('|')[0];
        }

        // MT5 Forex, Commodity, Index & Stock Symbols Resolution
        const parts = actualName.split(':');
        const prefix = parts.length > 1 ? parts[0].toUpperCase().trim() : '';
        const cleanUpper = parts[parts.length - 1].toUpperCase().replace(/[^A-Z0-9]/g, '');
        const MT5_POPULAR = ['EURUSD', 'GBPUSD', 'USDJPY', 'USDCHF', 'USDCAD', 'AUDUSD', 'NZDUSD', 'XAUUSD', 'XAGUSD', 'US30', 'USTEC', 'US500', 'DE40', 'UK100', 'AAPL', 'TSLA', 'NVDA', 'BTCUSD', 'ETHUSD', 'WTI', 'BRENT', 'XTIUSD', 'XBRUSD', 'USOIL', 'UKOIL', 'NGAS', 'NAS100', 'SP500', 'GER40', 'DJ30'];
        const KNOWN_BROKERS = ['DERIV', 'THE 5%ERS', 'FUNDEDNEXT', 'FTMO', 'EXNESS', 'IC MARKETS', 'PEPPERSTONE', 'VANTAGE', 'METAQUOTES', 'OCTAFX', 'XM', 'FBS', 'HFM', 'AVATRADE', 'ROBOFOREX', 'TICKMILL', 'FXPRO', 'IG'];
        const isKnownBrokerPrefix = prefix === 'MT5' || KNOWN_BROKERS.includes(prefix) || (prefix && prefix !== 'NSE' && prefix !== 'BSE' && prefix !== 'MCX' && window.MT5API && window.MT5API.accounts && window.MT5API.accounts.some(a => (window.MT5API.getCleanBrokerExchange(a) === prefix) || (a.server && a.server.toUpperCase().includes(prefix))));
        const isMt5 = isKnownBrokerPrefix ||
                      actualName.startsWith('MT5:') ||
                      (window.MT5API && window.MT5API.isMt5Symbol(actualName)) ||
                      MT5_POPULAR.some(s => cleanUpper.startsWith(s));

        if (isMt5) {
            const cleanSym = actualName.split(':').pop().toUpperCase().trim();
            const acc = window.MT5API ? window.MT5API.getActiveAccount() : null;
            let brokerExchange = '';
            if (prefix && prefix !== 'MT5' && prefix !== 'NSE' && prefix !== 'BSE' && prefix !== 'MCX') {
                brokerExchange = prefix;
                if (window.MT5API && window.MT5API.accounts) {
                    const resolved = typeof window.MT5API.resolveAccountForExchange === 'function'
                        ? window.MT5API.resolveAccountForExchange(prefix)
                        : window.MT5API.accounts.find(a => {
                            const cleanEx = window.MT5API.getCleanBrokerExchange(a);
                            return cleanEx === prefix ||
                                (a.server && a.server.toUpperCase().includes(prefix)) ||
                                (a.nickname && a.nickname.toUpperCase().includes(prefix));
                        });
                    if (resolved) {
                        brokerExchange = window.MT5API.getCleanBrokerExchange(resolved);
                        if (String(resolved.id) !== String(window.MT5API.activeAccountId)) {
                            window.MT5API.setActiveAccount(resolved.id, null, true);
                        }
                    }
                }
            } else if (window.MT5API && typeof window.MT5API.getCleanBrokerExchange === 'function') {
                brokerExchange = window.MT5API.getCleanBrokerExchange(acc);
            } else {
                brokerExchange = acc ? (acc.server || 'MT5').split(/[-_\s]/)[0].toUpperCase() : 'MT5';
            }
            const symInfo = window.MT5API ? window.MT5API.getSymbolInfo(cleanSym) : null;

            const proceedWithSymbol = (info) => {
                const mkt = window.getMarketStatus ? window.getMarketStatus(cleanSym) : null;

                // Default to 2 decimals unless symbol/price is low (< 20, e.g. non-JPY FX or small-unit assets)
                const rawSymScale = (info && info.pricescale)
                    ? Number(info.pricescale)
                    : ((info && Number.isFinite(Number(info.digits))) ? Math.pow(10, Number(info.digits)) : 0);
                let livePx = Number((info && (info.bid || info.ask || info.last)) || 0);
                if (!(livePx > 0) && window.MT5API && window.MT5API.quotes && typeof window.MT5API.quotes.get === 'function') {
                    const q = window.MT5API.quotes.get(cleanSym);
                    if (q) livePx = Number(q.bid || q.ask || q.last || 0);
                }
                const isHighPxName = /(BTC|ETH|SOL|BNB|XAU|XAG|OIL|WTI|BRENT|US30|US500|USTEC|NAS|SPX|DJ|DE40|UK100|GER40|NIFTY|BANKNIFTY|VIX|JPY)/i.test(cleanSym);
                const isLowFxPair = !isHighPxName && /^(EUR|GBP|AUD|NZD|USD|CAD|CHF){2}/i.test(cleanSym);
                let priceScale = 100;
                if (livePx > 0) {
                    if (livePx >= 20) {
                        priceScale = rawSymScale > 0 ? Math.min(rawSymScale, 100) : 100;
                    } else if (livePx >= 2) {
                        priceScale = rawSymScale > 0 ? Math.min(rawSymScale, 1000) : 1000;
                    } else {
                        priceScale = rawSymScale > 0 ? rawSymScale : 100000;
                    }
                } else if (isHighPxName) {
                    priceScale = rawSymScale > 0 ? Math.min(rawSymScale, 100) : 100;
                } else if (isLowFxPair) {
                    priceScale = rawSymScale > 0 ? rawSymScale : 100000;
                } else if (rawSymScale > 0) {
                    priceScale = Math.min(rawSymScale, 100);
                }

                let assetType = 'forex';
                if (info && info.type) {
                    assetType = info.type;
                } else if (cleanSym.includes('XAU') || cleanSym.includes('XAG') || cleanSym.includes('OIL')) {
                    assetType = 'commodity';
                } else if (cleanSym.includes('30') || cleanSym.includes('100') || cleanSym.includes('500') || cleanSym.includes('DE40')) {
                    assetType = 'index';
                } else if (cleanSym.includes('BTC') || cleanSym.includes('ETH')) {
                    assetType = 'crypto';
                }

                const desc = info && info.description ? info.description : cleanSym;
                const sessionStr = (info && info.session)
                    ? info.session
                    : ((mkt && mkt.session) ? mkt.session : '2200-0000:1|0000-2100,2200-0000:2345|0000-2100:6');
                const tzStr = (info && info.timezone) ? info.timezone : (mkt ? mkt.timezone : 'Etc/UTC');
                const isExplicitClosed = Boolean((info && info.market_open === false) || (mkt && mkt.isOpen === false));
                const nowUtc = new Date();
                const todayYmd = `${nowUtc.getUTCFullYear()}${String(nowUtc.getUTCMonth() + 1).padStart(2, '0')}${String(nowUtc.getUTCDate()).padStart(2, '0')}`;
                const forceHoliday = Boolean(
                    isExplicitClosed && (
                        (info && Number(info.trade_mode) === 0) ||
                        sessionStr === '24x7' ||
                        (info && info.market_open === false && (Date.now() - Number(info._fetchedAt || 0)) < 60000 && !info.session_source)
                    )
                );

                const earliestSec = (info && info.earliest_time) ? info.earliest_time : 1086912000;
                const earliestMs = earliestSec * 1000;
                const earliestDate = (info && info.earliest_date) ? info.earliest_date : '2004-06-11';

                if (!window._symbolEarliestTime) window._symbolEarliestTime = {};
                window._symbolEarliestTime[cleanSym] = earliestMs;
                if (!window._symbolEarliestDate) window._symbolEarliestDate = {};
                window._symbolEarliestDate[cleanSym] = earliestDate;

                const fullSymbolName = brokerExchange ? `${brokerExchange}:${cleanSym}` : cleanSym;
                const symbolInfo = {
                    name: fullSymbolName,
                    ticker: fullSymbolName,
                    full_name: fullSymbolName,
                    isLive: true,
                    description: desc,
                    type: assetType,
                    exchange: brokerExchange,
                    listed_exchange: brokerExchange,
                    format: 'price',
                    session: sessionStr,
                    ...(forceHoliday ? { session_holidays: todayYmd } : {}),
                    timezone: tzStr,
                    minmov: 1,
                    pricescale: priceScale,
                    has_intraday: true,
                    visible_plots_set: 'ohlcv',
                    has_empty_bars: false,
                    has_daily: true, daily_multipliers: ['1'],
                    has_weekly_and_monthly: false,
                    supported_resolutions: ['1T', '10T', '100T', '1000T', '1S', '5S', '10S', '15S', '30S', '45S', '1', '2', '3', '5', '10', '15', '30', '60', '120', '240', 'D', 'W', 'M'],
                    intraday_multipliers: ['1'],
                    has_ticks: true,
                    has_seconds: true,
                    seconds_multipliers: ['1', '5'],
                    volume_precision: 2,
                    data_status: 'streaming',
                    earliest_time: earliestSec,
                    earliest_time_ms: earliestMs,
                    earliest_date: earliestDate
                };
                setTimeout(() => onSymbolResolvedCallback(symbolInfo));
            };

            if (symInfo) {
                proceedWithSymbol(symInfo);
                if (window.MT5API && typeof window.MT5API.fetchSymbolInfo === 'function') {
                    setTimeout(() => { window.MT5API.fetchSymbolInfo(cleanSym, null, true).catch(() => {}); }, 200);
                }
            } else if (window.MT5API && typeof window.MT5API.fetchSymbolInfo === 'function') {
                const isKnownPattern = MT5_POPULAR.some(s => cleanUpper.startsWith(s)) || /^(EUR|GBP|AUD|NZD|USD|CAD|CHF){2}/i.test(cleanSym);
                const symPromise = window.MT5API.fetchSymbolInfo(cleanSym).catch(() => null);
                if (isKnownPattern) {
                    Promise.race([symPromise, new Promise((r) => setTimeout(() => r(null), 400))]).then((fetched) => {
                        proceedWithSymbol(fetched || null);
                    });
                } else {
                    symPromise.then((fetched) => {
                        proceedWithSymbol(fetched || null);
                    });
                }
            } else {
                proceedWithSymbol(null);
            }
            return;
        }
        
        const explicitExchMatch = actualName.match(/^((?:NSE|BSE|MCX):)+/i);
        if (explicitExchMatch) {
            const exParts = explicitExchMatch[0].split(':').filter(Boolean);
            exchange = (exParts[exParts.length - 1] || 'NSE').toUpperCase();
            actualName = actualName.slice(explicitExchMatch[0].length).trim();
        } else if (actualName.includes('SENSEX') || actualName.includes('BANKEX')) {
            exchange = 'BSE';
        } else if (actualName.includes('CRUDE') || actualName.includes('GOLD') || actualName.includes('SILVER') || actualName.includes('NATURALGAS') || actualName.includes('NATGASMINI') || actualName.includes('COPPER') || actualName.includes('ZINC')) {
            exchange = 'MCX';
        }
        if (exchange === 'MCX') {
            session = '0900-2355:23456'; // MCX trading hours Mon-Fri (up to 23:55 IST in winter)
        } else {
            session = '0915-1530:23456'; // Standard NSE/BSE trading hours Mon-Fri
        }

        const isMcx = exchange === 'MCX';
        let symType = 'option';
        if (actualName.includes('INDEX')) {
            symType = 'index';
        } else if (actualName.includes('FUT') || (isMcx && !actualName.endsWith('CE') && !actualName.endsWith('PE'))) {
            symType = 'futures';
        }

        const mktIndian = window.getMarketStatus ? window.getMarketStatus(actualName) : null;
        const sessionIndian = mktIndian ? mktIndian.session : session;
        const tzIndian = mktIndian ? mktIndian.timezone : 'Asia/Kolkata';

        const symbolInfo = {
            name: actualName,
            ticker: actualName,
            full_name: `${exchange}:${actualName}`,
            isLive: isLive,
            description: actualName,
            type: symType,
            exchange: exchange,
            listed_exchange: exchange,
            session: sessionIndian,
            timezone: tzIndian,
            minmov: 1,
            pricescale: 100,
            has_intraday: true,
            has_empty_bars: false,
            has_daily: true, daily_multipliers: ['1'],
            has_weekly_and_monthly: false,
            supported_resolutions: configurationData.supported_resolutions.filter(r => r !== '1S' && !r.endsWith('T')),
            intraday_multipliers: ['1'],
            has_seconds: true,
            seconds_multipliers: ['5'],
            volume_precision: 0,
            data_status: 'streaming',
        };
        setTimeout(() => onSymbolResolvedCallback(window.FyersUiSpecs?.resolveTvIndianSymbolInfo ? window.FyersUiSpecs.resolveTvIndianSymbolInfo(symbolInfo) : symbolInfo));
    },

    // ==================================================================
    // getBars — the core data-loading method
    //
    // Design decisions based on TradingView docs + DuckDB-WASM constraints:
    //
    // 1. TradingView says: "countBack has higher priority than from".
    //    So if the [from,to) range has no data, we MUST return the latest
    //    countBack bars from wherever they exist in the file.
    //
    // 2. DuckDB-WASM crashes with "memory access out of bounds" when
    //    running queries against HTTP-served Parquet files. To fix this,
    //    we download each Parquet file ONCE into an ArrayBuffer cache,
    //    mount it into DuckDB's Virtual File System, and query it locally.
    //
    // 3. We use a SINGLE code path for both "data in range" and "data
    //    not in range" scenarios. No separate "forceful fetch" path.
    // ==================================================================
    resolveParquetFiles: async (symbolInfo, resolution, qFrom, qTo) => {
        const fileSuffix = resolutionToSuffix(resolution);
        let allFiles = [];
        try {
            const expiries = await window.SyncManager.getAllExpiries();
            const cleanSym = symbolInfo.name.replace(/^[A-Z]+:/, '');
            const isMcx = symbolInfo.exchange === 'MCX';

            for (let exp of expiries) {
                // Determine approximate time bounds for this folder
                let endT = Math.floor(exp.dateObjValue / 1000) + 86400;
                let startT = endT - (100 * 86400); // Default to 100 days
                
                if (exp.trackerData) {
                    if (exp.trackerData.start_date) {
                        startT = new Date(exp.trackerData.start_date).getTime() / 1000;
                    }
                    if (exp.trackerData.end_date) {
                        endT = new Date(exp.trackerData.end_date).getTime() / 1000 + 86400;
                    }
                }

                // Check base asset match!
                const expBase = exp.baseTicker.replace('NSE_', '').replace('BSE_', '').replace('MCX_', '').replace('_INDEX', '');
                const expSym = (exp.trackerData && exp.trackerData.symbol) ? exp.trackerData.symbol : expBase;

                let matchesBase = false;
                if (cleanSym.startsWith(expSym)) {
                    if (expSym === 'CRUDEOIL' && cleanSym.startsWith('CRUDEOILM')) {
                        matchesBase = false;
                    } else if (expSym === 'GOLD' && cleanSym.startsWith('GOLDM')) {
                        matchesBase = false;
                    } else if (expSym === 'SILVER' && cleanSym.startsWith('SILVERM')) {
                        matchesBase = false;
                    } else if (expSym === 'NATURALGAS' && cleanSym.startsWith('NATGASMINI')) {
                        matchesBase = false;
                    } else {
                        matchesBase = true;
                    }
                } else if (expBase && cleanSym.startsWith(expBase)) {
                    if (expBase === 'CRUDEOIL' && cleanSym.startsWith('CRUDEOILM')) {
                        matchesBase = false;
                    } else if (expBase === 'GOLD' && cleanSym.startsWith('GOLDM')) {
                        matchesBase = false;
                    } else if (expBase === 'SILVER' && cleanSym.startsWith('SILVERM')) {
                        matchesBase = false;
                    } else if (expBase === 'NATURALGAS' && cleanSym.startsWith('NATGASMINI')) {
                        matchesBase = false;
                    } else {
                        matchesBase = true;
                    }
                }
                if (!matchesBase) continue;
                
                // For options contracts, check expiry matching
                if (symbolInfo.type !== 'index' && symbolInfo.type !== 'futures') {
                    let expCode = exp.expiryCode;
                    let monthCode = null;
                    if (exp.dateStr && exp.dateStr.length >= 6) {
                        const m = parseInt(exp.dateStr.slice(4, 6), 10);
                        const monthNames = ['', 'JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
                        monthCode = monthNames[m];
                    }
                    
                    let matchesExp = false;
                    if (expCode && cleanSym.includes(expCode)) {
                        matchesExp = true;
                    }
                    if (monthCode && cleanSym.includes(monthCode)) {
                        matchesExp = true;
                    }
                    if (exp.dateStr && exp.dateStr.length >= 4) {
                        const yy = exp.dateStr.slice(2, 4);
                        if (!cleanSym.includes(yy)) {
                            matchesExp = false;
                        }
                    }
                    if (!matchesExp) continue;
                }

                if (exp.files && exp.files.length > 0) {
                    for (let f of exp.files) {
                        const filename = f.path.split('/').pop();
                        
                        const dateMatch = filename.match(/_(\d{4}-\d{2}-\d{2})_to_(\d{4}-\d{2}-\d{2})\.parquet/);
                        if (!dateMatch) continue;
                        
                        if (!filename.includes(`_${fileSuffix}_`)) {
                            if (fileSuffix === 'D' && filename.includes(`_1D_`)) {} 
                            else if (fileSuffix === '1D' && filename.includes(`_D_`)) {}
                            else continue;
                        }
                        
                        const fStart = new Date(dateMatch[1]).getTime() / 1000;
                        const fEnd = (new Date(dateMatch[2]).getTime() / 1000) + 86400;
                        
                        let isMatch = false;
                        let priority = 0;
                        
                        if (symbolInfo.type === 'futures') {
                            if (filename.startsWith(cleanSym + '_')) {
                                isMatch = true; priority = 10;
                            } else if (filename.includes('FUT_')) {
                                const prefix = cleanSym.replace(/\d{2}[A-Z]{3}FUT/, '');
                                if (filename.startsWith(prefix)) {
                                    isMatch = true; priority = 1;
                                }
                            }
                        } else if (symbolInfo.type === 'index') {
                            if (filename.startsWith(cleanSym + '_')) {
                                isMatch = true; priority = 10;
                            }
                        } else { // Option
                            if (filename.startsWith(cleanSym + '_')) {
                                isMatch = true; priority = 10;
                            }
                        }
                        
                        if (isMatch && !allFiles.find(x => x.path === f.path)) {
                            allFiles.push({ path: f.path, fStart, fEnd, priority, filename });
                        }
                    }
                } else {
                    // FAST PATH: Construct dynamic Parquet filename from tracker metadata (0 Tree API calls!)
                    let endDateStr = '';
                    let startDateStr = '';
                    if (exp.trackerData && exp.trackerData.end_date) {
                        endDateStr = exp.trackerData.end_date;
                    } else if (exp.dateStr) {
                        endDateStr = `${exp.dateStr.slice(0,4)}-${exp.dateStr.slice(4,6)}-${exp.dateStr.slice(6,8)}`;
                    }
                    if (exp.trackerData && exp.trackerData.start_date) {
                        startDateStr = exp.trackerData.start_date;
                    } else if (endDateStr) {
                        const parts = endDateStr.split('-').map(Number);
                        const d = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
                        d.setUTCDate(d.getUTCDate() - 100);
                        startDateStr = `${d.getUTCFullYear()}-${String(d.getUTCMonth()+1).padStart(2,'0')}-${String(d.getUTCDate()).padStart(2,'0')}`;
                    }
                    
                    const fStart = new Date(startDateStr).getTime() / 1000;
                    const fEnd = (new Date(endDateStr).getTime() / 1000) + 86400;
                    
                    if (startDateStr && endDateStr) {
                        let targetSym = cleanSym;
                        if (symbolInfo.type === 'futures' && !targetSym.endsWith('FUT')) {
                            if (isMcx) {
                                const m = parseInt(exp.dateStr.slice(4, 6), 10);
                                const nextM = (m % 12) + 1;
                                let yyNum = parseInt(exp.dateStr.slice(2, 4), 10);
                                if (m === 12) yyNum = (yyNum + 1) % 100;
                                const yyStr = String(yyNum).padStart(2, '0');
                                const monthNames = ['', 'JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
                                targetSym = `${expSym}${yyStr}${monthNames[nextM]}FUT`;
                            } else {
                                const yy = exp.dateStr.slice(2, 4);
                                targetSym = `${expSym}${yy}${exp.expiryCode || 'OCT'}FUT`;
                            }
                        }
                        let targetSuffix = fileSuffix;
                        if ((fileSuffix === 'D' || fileSuffix === '1D') && exp.trackerData && exp.trackerData.timeframes) {
                            const tfList = String(exp.trackerData.timeframes).split('|').map(t => t.trim());
                            if (tfList.includes('1D')) targetSuffix = '1D';
                            else if (tfList.includes('D')) targetSuffix = 'D';
                        }
                        const filename = `${targetSym}_${targetSuffix}_${startDateStr}_to_${endDateStr}.parquet`;
                        const path = `${exp.baseTicker}/option_data/parquet/${exp.folderPath}/${filename}`;
                        if (!allFiles.find(x => x.path === path)) {
                            allFiles.push({ path, fStart, fEnd, priority: 10, filename });
                        }
                    }
                }
            }
            
            // For index and futures:
            // Continuous symbols across multiple expiries should have candidate files sorted newest first.
            if (symbolInfo.type === 'index' || symbolInfo.type === 'futures') {
                let candidateFiles = allFiles.filter(f => f.fStart <= qTo);
                if (candidateFiles.length === 0) {
                    candidateFiles = allFiles;
                }
                candidateFiles.sort((a, b) => b.priority - a.priority || b.fEnd - a.fEnd);
                let selected = candidateFiles.slice(0, 4);
                console.log("[resolveSymbolFiles] index/futures selected:", selected);
                return selected.map(f => {
                    const baseTicker = f.path.split('/')[0];
                    return `https://huggingface.co/datasets/deep776/FYERS_${baseTicker}/resolve/main/${f.path}`;
                });
            }
            
            // For options:
            let intersecting = allFiles.filter(f => f.fEnd >= qFrom && f.fStart <= qTo);
            if (intersecting.length === 0) {
                let pastFiles = allFiles.filter(f => f.fStart <= qTo);
                if (pastFiles.length > 0) {
                    pastFiles.sort((a, b) => b.fEnd - a.fEnd);
                    const newestEnd = pastFiles[0].fEnd;
                    intersecting = pastFiles.filter(f => f.fEnd === newestEnd);
                }
            }
            if (intersecting.length === 0 && allFiles.length > 0) {
                intersecting = allFiles;
            }
            intersecting.sort((a, b) => b.priority - a.priority || b.fEnd - a.fEnd);
            let selected = intersecting.slice(0, 4);
            return selected.map(f => {
                const baseTicker = f.path.split('/')[0];
                return `https://huggingface.co/datasets/deep776/FYERS_${baseTicker}/resolve/main/${f.path}`;
            });
            
        } catch(e) {
            console.error("Resolve error", e);
            return [];
        }
    },

    // Returns the absolute earliest timestamp (in seconds) across all Parquet files for a symbol
    getEarliestParquetTime: async (symbolInfo) => {
        try {
            const expiries = await window.SyncManager.getAllExpiries();
            const cleanSym = symbolInfo.name.replace(/^[A-Z]+:/, '');
            let earliest = Infinity;
            for (let exp of expiries) {
                const expBase = exp.baseTicker.replace('NSE_', '').replace('BSE_', '').replace('MCX_', '').replace('_INDEX', '');
                const expSym = (exp.trackerData && exp.trackerData.symbol) ? exp.trackerData.symbol : expBase;
                if (!cleanSym.startsWith(expSym) && !cleanSym.startsWith(expBase)) continue;

                if (exp.files && exp.files.length > 0) {
                    for (let f of exp.files) {
                        const filename = f.path.split('/').pop();
                        if (!filename.startsWith(cleanSym)) continue;
                        const dateMatch = filename.match(/_(\d{4}-\d{2}-\d{2})_to_/);
                        if (dateMatch) {
                            const fStart = new Date(dateMatch[1]).getTime() / 1000;
                            if (fStart < earliest) earliest = fStart;
                        }
                    }
                } else if (exp.trackerData && exp.trackerData.start_date) {
                    const startT = new Date(exp.trackerData.start_date).getTime() / 1000;
                    if (startT < earliest) earliest = startT;
                } else if (exp.dateObjValue) {
                    let endT = Math.floor(exp.dateObjValue / 1000) + 86400;
                    let startT = endT - (100 * 86400);
                    if (startT < earliest) earliest = startT;
                }
            }
            return earliest;
        } catch(e) {
            return Infinity;
        }
    },

    getBars: async (symbolInfo, resolution, periodParams, onHistoryCallback, onErrorCallback) => {
        if (!periodParams?._tvReplayBypass) window._tvGetBarsInFlight = (window._tvGetBarsInFlight || 0) + 1;
        let _gs = 0, _cbCalled = 0; const _done = () => { if (!_gs && !periodParams?._tvReplayBypass) { _gs = 1; window._tvGetBarsInFlight = Math.max(0, (window._tvGetBarsInFlight || 1) - 1); window.TVBarReplayBridge?.onGetBarsSettled?.(); } };
        const _oh = onHistoryCallback, _oe = onErrorCallback;
        onHistoryCallback = (b, m) => { if (_cbCalled) return; _cbCalled = 1; _done(); return _oh(b, m); };
        if (typeof _oe === 'function') onErrorCallback = (e) => { _done(); return _oe(e); };
        let { from, to, countBack, firstDataRequest } = periodParams;
        const _rb=window.TVBarReplayBridge,_rByp=!!periodParams._tvReplayBypass;
        if(!_rByp&&window.TVChunkRecorder?.isActiveFor?.(symbolInfo))return TVChunkRecorder.serveGetBars(symbolInfo,resolution,periodParams,onHistoryCallback);
        const _isReplaying = Boolean(!_rByp && _rb?.isCuttingHistory?.(symbolInfo));
        const _hj = Boolean(!_rByp && !_isReplaying && window.TVHistJumpWindow?.isMatch?.(symbolInfo, resolution));
        if (_hj) {
            const _hw = window._tvHistJumpWindow;
            if (firstDataRequest && Array.isArray(_hw?.bars) && _hw.bars.length > 0) { setTimeout(() => onHistoryCallback(_hw.bars, { noData: false }), 0); return; }
            if (!firstDataRequest && (Number(to || 0) < _hw.minSec || Number(from || 0) > _hw.maxSec)) { setTimeout(() => onHistoryCallback([], { noData: true }), 0); return; }
        }
        const _rpErr = (e, got = 0) => {
            const msg = String((e && e.message) || e || 'History fetch error');
            if (_rByp && typeof onErrorCallback === 'function') { onErrorCallback(msg); return true; }
            if (!_rByp && _isReplaying) _rb?.onPastError?.(msg, got, from, to);
            return false;
        };
        if (_isReplaying) {
            const cutSec = Number(_rb.getCutoffSec() || 0), cutMs = cutSec * 1000, _rawOrig = onHistoryCallback;
            const _orig = (b, m) => { try { return _rawOrig(b, m); } catch (_) {} };
            const origFrom = Number(from || 0);
            if (cutSec > 0) {
                to = Math.min(Number(to || cutSec), cutSec);
                if (!firstDataRequest && origFrom > cutSec) { setTimeout(() => _orig([], { noData: true }), 0); return; }
                const stepS = _rb.getStepSec ? _rb.getStepSec(resolution) : 3600;
                if (firstDataRequest && (!origFrom || origFrom >= to)) {
                    from = Math.max(0, to - Math.max(stepS * Math.max(countBack || 350, 350), 86400 * 7));
                }
                const pre = (firstDataRequest || Number(to || 0) >= cutSec - Math.max(60, stepS)) ? _rb.getPreloadedPastBars?.(symbolInfo, resolution, from, to) : null;
                const coversLeftEdge = firstDataRequest || !from || Number(pre?.[0]?.time || 0) <= (from * 1000 + stepS * 4000);
                if (Array.isArray(pre) && pre.length >= 15 && coversLeftEdge && Number(pre[pre.length - 1].time) >= (to - Math.max(stepS * 6, 86400)) * 1000) {
                    setTimeout(() => _orig(pre, { noData: false }), 0); return;
                }
            }
            onHistoryCallback = (b, m) => { const f = (Array.isArray(b) && cutMs > 0) ? b.filter(x => x && Number(x.time) <= cutMs) : b; _rb.onCutBarsDelivered?.(symbolInfo, resolution, f); return _orig(f, m); };
        }
        const _rf = Math.floor(Number(from || 0)), _rs = String(resolution || '').toUpperCase();
        const _step = /^(\d+)S$/.test(_rs) ? +RegExp.$1 : (/^[DWM]$|^1[DWM]O?$/.test(_rs) ? 86400 : (/^\d+$/.test(_rs) && +_rs > 1 ? +_rs * 60 : 0));
        const _off = (_step >= 1800 && /^(NSE|BSE)$/i.test(symbolInfo?.exchange || '') && (13500 % _step)) ? (13500 % _step) : 0;
        const rawFrom = (_rf > 0 && _step > 1) ? (_off ? Math.floor((_rf - _off) / _step) * _step + _off : Math.floor(_rf / _step) * _step) : from;
        const rawTo = to;
        countBack = countBack || 300;

        const maxBarsLimit = (window.BarLimitManager && typeof window.BarLimitManager.getLimit === 'function') 
            ? window.BarLimitManager.getLimit() 
            : 40000;
        const generalCacheKey = getBarLimitCacheKey(symbolInfo, resolution);

        // Ensure global bars cache is initialized
        if (!window._barsCache) window._barsCache = {};

        let staleCachedBars = null;
        // FAST PATH: If firstDataRequest and we already have cached bars in memory that are STILL FRESH (less than 1.5 candle periods old)
        if (!_isReplaying && firstDataRequest && window._barsCache[generalCacheKey] && window._barsCache[generalCacheKey].length >= 15) {
            let cachedBars = window._barsCache[generalCacheKey];
            const maxAllowedTime = Date.now() + 300000;
            cachedBars = cachedBars.filter(b => b.time && b.time <= maxAllowedTime && !isNaN(b.close));
            const { ratio: fRatio, chartRes: fChartRes } = getChartBarScale(resolution);
            const fCap = maxBarsLimit * fRatio;
            if (cachedBars.length > fCap) {
                cachedBars = cachedBars.slice(cachedBars.length - fCap);
            }
            window._barsCache[generalCacheKey] = cachedBars;

            const preMeta = window._tvPreloadedBarsMeta && window._tvPreloadedBarsMeta[generalCacheKey];
            const hasPreverified = Boolean(preMeta && (Date.now() - Number(preMeta.verifiedAt || 0)) < 120000);

            // Invalidate cache if an abnormal data gap (>3.5 calendar days) exists inside cached bars
            let hasCacheGap = false;
            if (!hasPreverified) {
                for (let i = Math.max(0, cachedBars.length - 2000); i < cachedBars.length - 1; i++) {
                    const diffMs = cachedBars[i + 1].time - cachedBars[i].time;
                    if (diffMs > (86400 * 3.5 * 1000)) {
                        hasCacheGap = true;
                        break;
                    }
                }
            }

            const lastCached = cachedBars[cachedBars.length - 1];
            const intervalMs = (function(r) {
                const s = String(r).toUpperCase().trim();
                if (s === 'D' || s === '1D') return 86400 * 1000;
                if (s === 'W' || s === '1W') return 86400 * 7 * 1000;
                if (s === 'M' || s === '1M') return 86400 * 30 * 1000;
                const n = parseInt(s, 10);
                return (isNaN(n) || n <= 0 ? 60 : n * 60) * 1000;
            })(resolution);
            const isFresh = hasPreverified || Boolean(lastCached && ((Date.now() - lastCached.time) < (intervalMs * 1.5)));

            if (hasCacheGap) {
                console.log(`[datafeed] Detected data gap inside cached bars for ${generalCacheKey}. Purging stale cache for fresh Parquet+Live stitch.`);
                delete window._barsCache[generalCacheKey];
            } else {
                staleCachedBars = cachedBars;
                if (isFresh) {
                if (window.BarLimitManager) {
                    const fLimitKey = getBarLimitCacheKey(symbolInfo, fChartRes);
                    window.BarLimitManager.setBarCount(fLimitKey, Math.max(1, Math.round(cachedBars.length / fRatio)));
                    if (cachedBars.length > 0) {
                        window.BarLimitManager.setOldestBar(fLimitKey, Math.floor(cachedBars[0].time / 1000));
                    }
                }

                const cleanSym = symbolInfo.name.split(':').pop().toUpperCase().trim();
                const acc = (window.MT5API && typeof window.MT5API.getActiveAccount === 'function') ? window.MT5API.getActiveAccount() : null;
                const accId = acc ? acc.id : 'default';
                const cacheKey = `MT5_${accId}_${cleanSym}_${resolution}`;
                const unifiedKey = `${cleanSym}_${resolution}`;
                if (!window._tvLastBar) window._tvLastBar = {};
                const last = cachedBars[cachedBars.length - 1];
                    if (last) {
                        const lastBarObj = {
                            time: last.time,
                            open: Number(last.open),
                            high: Number(last.high),
                            low: Number(last.low),
                            close: Number(last.close),
                            volume: Number(last.volume)
                        };
                        window._tvLastBar[cacheKey] = lastBarObj;
                        window._tvLastBar[unifiedKey] = lastBarObj;
                        if (!window._tvMaxChartTime) window._tvMaxChartTime = {};
                        window._tvMaxChartTime[cacheKey] = Math.max(Number(window._tvMaxChartTime[cacheKey] || 0), last.time);
                        window._tvMaxChartTime[unifiedKey] = Math.max(Number(window._tvMaxChartTime[unifiedKey] || 0), last.time);
                    }

                    console.log(`[datafeed] Fast cache hit for fresh ${generalCacheKey}: returning ${cachedBars.length} bars directly.`);
                    setTimeout(() => {
                        onHistoryCallback(cachedBars, { noData: false });
                    }, 0);
                    return;
                }
            }
        }

        // If not firstDataRequest, check if chart symbol/resolution has reached maxBarsLimit
        if (!firstDataRequest && !_rByp && !_hj && window.BarLimitManager) {
            const limitKey = getBarLimitCacheKey(symbolInfo, getChartBarScale(resolution).chartRes);
            const currentLoaded = window.BarLimitManager.getBarCount(limitKey);
            if (currentLoaded >= maxBarsLimit) {
                console.warn(`[datafeed] Hardcore bar limit reached for ${limitKey} (${currentLoaded}/${maxBarsLimit} bars). Halting historical load.`);
                window.BarLimitManager.onLimitBoundaryReached(limitKey);
                onHistoryCallback([], { noData: true });
                return;
            }
        }
        
        // 1. MT5 Live Feed - ALWAYS CHECK FIRST FOR ALL MT5 INSTRUMENTS
        const isMt5Exchange = (symbolInfo.exchange && symbolInfo.exchange.includes('MT5')) ||
                              symbolInfo.name.startsWith('MT5:') ||
                              (symbolInfo.exchange !== 'NSE' && symbolInfo.exchange !== 'BSE' && symbolInfo.exchange !== 'MCX' && ((window.MT5API && window.MT5API.isMt5Symbol(symbolInfo.name)) || /USD|EUR|GBP|JPY|AUD|CAD|CHF|NZD|XAU|XAG|BTC|ETH|US30|USTEC|US500/.test(symbolInfo.name.toUpperCase())));

        if (isMt5Exchange) {
            if (!window.MT5API) {
                for (let i = 0; i < 15; i++) {
                    await new Promise(r => setTimeout(r, 100));
                    if (window.MT5API) break;
                }
            }
            if (!window.MT5API) {
                console.warn('[datafeed] MT5API client not ready for MT5 symbol:', symbolInfo.name);
                onHistoryCallback([], { noData: true });
                return;
            }

            // Ensure MT5 accounts and initial bridge endpoints are settled before resolving target account
            if (window.MT5API && typeof window.MT5API.whenAccountsReady === 'function') {
                await window.MT5API.whenAccountsReady(firstDataRequest ? 2200 : 2500);
            }

            const cleanSym = symbolInfo.name.split(':').pop().toUpperCase().trim();
            let targetAcc = null;
            const resolveTargetAcc = () => {
                const activeAcc = (window.MT5API && typeof window.MT5API.getActiveAccount === 'function')
                    ? window.MT5API.getActiveAccount()
                    : null;
                const accMatchesEx = (a) => {
                    if (!a || !symbolInfo.exchange || symbolInfo.exchange === 'MT5') return true;
                    const cleanEx = window.MT5API.getCleanBrokerExchange(a);
                    return cleanEx === symbolInfo.exchange ||
                        (a.server && a.server.toUpperCase().includes(symbolInfo.exchange)) ||
                        (a.nickname && a.nickname.toUpperCase().includes(symbolInfo.exchange));
                };
                // Delegate to shared canonical account selector so selected same-server accounts are preserved
                if (symbolInfo.exchange && symbolInfo.exchange !== 'MT5' && window.MT5API && typeof window.MT5API.resolveAccountForExchange === 'function') {
                    targetAcc = window.MT5API.resolveAccountForExchange(symbolInfo.exchange, activeAcc ? activeAcc.id : null);
                } else if (symbolInfo.exchange && symbolInfo.exchange !== 'MT5' && window.MT5API && window.MT5API.accounts) {
                    const matches = window.MT5API.accounts.filter(a => !window.MT5API.isAccountPaused(a.id) && accMatchesEx(a));
                    const prefId = window.MT5API._preferredAccountByExchange && window.MT5API._preferredAccountByExchange[symbolInfo.exchange];
                    targetAcc = (prefId && matches.find(a => String(a.id) === String(prefId) && a.is_connected))
                        || matches.find(a => a.is_connected && Number(a.balance || 0) > 0)
                        || matches.find(a => a.is_connected)
                        || matches[0]
                        || null;
                }
                if (!targetAcc && activeAcc) {
                    targetAcc = activeAcc;
                }
                return targetAcc;
            };

            resolveTargetAcc();
            const hasActiveEp = window.MT5API && Array.isArray(window.MT5API.endpoints) && window.MT5API.endpoints.some(
                e => e && e.enabled && (e.gistId || !window.MT5API._isPlaceholderEndpointUrl?.(e.url))
            );
            if (!targetAcc && hasActiveEp) {
                const maxAccWaitLoops = firstDataRequest ? 5 : 10;
                for (let i = 0; i < maxAccWaitLoops; i++) {
                    await new Promise(r => setTimeout(r, 100));
                    if (resolveTargetAcc()) break;
                }
            }

            // 1. Resolve Server & Account for MT5 Parquet Engine
            const brokerServer = (targetAcc && targetAcc.server) 
                || (function() {
                    try { return localStorage.getItem('mt5_last_server') || 'FundedNext-Server3'; } catch(_) { return 'FundedNext-Server3'; }
                })();

            let parquetRes = null;
            if (window.MT5_HF_SYNC_ENABLED === true && window.MT5ParquetIndex && typeof window.MT5ParquetIndex.queryBars === 'function') {
                try {
                    parquetRes = await window.MT5ParquetIndex.queryBars(brokerServer, cleanSym, resolution, rawFrom, rawTo, countBack || 500, firstDataRequest);
                } catch (pqErr) {
                    console.debug('[datafeed] MT5 Parquet query note:', pqErr);
                }
            }

            const parquetBars = (parquetRes && Array.isArray(parquetRes.bars)) ? parquetRes.bars : [];
            const latestParquetSec = (parquetRes && parquetRes.latestSec) ? parquetRes.latestSec : 0;
            const earliestParquetSec = (parquetRes && parquetRes.earliestSec) ? parquetRes.earliestSec : 0;

            if (!targetAcc && parquetBars.length === 0) {
                if (_isReplaying) {
                    const conv = (firstDataRequest && window.TVBarReplay?._preloadedAllChartBars?.length && _rb?.convertBarsForChartTf) ? _rb.convertBarsForChartTf(window.TVBarReplay._preloadedAllChartBars, resolution, _rb.getCutoffSec()) : [];
                    return conv.length > 0 ? safeHistoryCallback(conv, onHistoryCallback, resolution, symbolInfo) : onHistoryCallback([], { noData: true });
                }
                console.warn(`[datafeed] No viable MT5 account added or connected for ${cleanSym}.`);
                if (firstDataRequest && typeof onErrorCallback === 'function') {
                    onErrorCallback('No MT5 account connected. Please add or enable an account in Bridge settings.');
                    return;
                }
                onHistoryCallback([], { noData: true });
                return;
            }

            const mt5EpOnline = Boolean(window.MT5API && (window.MT5API.endpoints || []).some(e => e && e.enabled && e.status === 'online'));
            if (targetAcc && !targetAcc.is_connected && parquetBars.length === 0) {
                if (window.MT5UI && typeof window.MT5UI.showChartConnectingBanner === 'function') {
                    window.MT5UI.showChartConnectingBanner(targetAcc);
                }
                if (mt5EpOnline && window.MT5API && typeof window.MT5API.startAccountConnectingWatcher === 'function') {
                    window.MT5API.startAccountConnectingWatcher(targetAcc.id);
                }
            }

            const accId = targetAcc ? targetAcc.id : 'offline';
            const cacheKey = `MT5_${accId}_${cleanSym}_${resolution}`;

            // Retrieve cached inception start time scoped by MT5 broker server (no cross-server leakage)
            const mt5Earliest = window.TVMt5BarCache?.getEarliest?.(targetAcc, cleanSym, accId) || null;
            const earliestTimeMs = (mt5Earliest && mt5Earliest.earliestTimeMs)
                || (window._symbolEarliestTime && !targetAcc?.server && window._symbolEarliestTime[cleanSym])
                || (earliestParquetSec ? earliestParquetSec * 1000 : null)
                || (symbolInfo.earliest_time_ms)
                || (1086912000 * 1000);
            const earliestTimeSec = Math.floor(earliestTimeMs / 1000);
            const earliestDateStr = (mt5Earliest && mt5Earliest.earliestDate)
                || (window._symbolEarliestDate && !targetAcc?.server && window._symbolEarliestDate[cleanSym])
                || (symbolInfo.earliest_date)
                || '2004-06-11';

            try {
                // If requested range is completely before the confirmed inception date, stop immediately
                if (rawTo <= earliestTimeSec) {
                    console.log(`[datafeed] Inception date reached for ${cleanSym} (${earliestDateStr}). Stopping backward pagination.`);
                    onHistoryCallback([], { noData: true });
                    return;
                }

                let mt5Bars = [], mt5TailErrMsg = '';

                if (parquetBars.length > 0) {
                    const actualLatestPqSec = Math.floor(parquetBars[parquetBars.length - 1].time / 1000);
                    const nowSec = Math.floor(Date.now() / 1000);
                    const isTailNeeded = !_hj && (firstDataRequest || (rawTo > actualLatestPqSec));
                    const stitchUnifiedKey = `${cleanSym}_${resolution}`;
                    if (!window._tvPendingTailStitch) window._tvPendingTailStitch = {};

                    if (isTailNeeded && window.MT5API && targetAcc) {
                        try {
                            const intervalSec = _rb?.getStepSec ? _rb.getStepSec(resolution) : 60;

                            // Start stitching directly from the end of Parquet (minus 2 candles overlap) to guarantee zero gap
                            // NEVER clamp to rawFrom, which skips un-archived trading days between Parquet and the viewport
                            const tailFromSec = actualLatestPqSec - (intervalSec * 2);
                            const fetchToSec = Math.max(rawTo, nowSec + intervalSec);
                            const missingGapSec = Math.max(0, fetchToSec - tailFromSec);
                            const estimatedMissingBars = Math.ceil(missingGapSec / intervalSec) + 50;
                            const neededCount = Math.min(50000, Math.max(countBack || 500, estimatedMissingBars, 250));
                            const tailPromise = window.MT5API.fetchBars(cleanSym, resolution, tailFromSec, fetchToSec, neededCount, accId);
                            let tailBars = firstDataRequest
                                ? await Promise.race([
                                    tailPromise,
                                    new Promise(r => setTimeout(() => r(null), 3500))
                                ])
                                : await tailPromise;
                            if (tailBars === null) {
                                // Bridge busy; render Parquet bars immediately and mark pending stitch for when bridge connects
                                mt5Bars = parquetBars;
                                window._tvPendingTailStitch[cacheKey] = actualLatestPqSec;
                                window._tvPendingTailStitch[stitchUnifiedKey] = actualLatestPqSec;
                                tailPromise.then((lateBars) => {
                                    const stillPending = Boolean(window._tvPendingTailStitch && (window._tvPendingTailStitch[cacheKey] || window._tvPendingTailStitch[stitchUnifiedKey]));
                                    if (!stillPending) return;
                                    if (Array.isArray(lateBars) && lateBars.length > 0) {
                                        if (window.MT5API && typeof window.MT5API.refreshActiveChart === 'function') {
                                            window.MT5API.refreshActiveChart(false);
                                        }
                                        if (window.MT5API && typeof window.MT5API.schedulePendingStitchRetry === 'function') {
                                            window.MT5API.schedulePendingStitchRetry(0);
                                        }
                                    } else if (window.MT5API && typeof window.MT5API.schedulePendingStitchRetry === 'function') {
                                        window.MT5API.schedulePendingStitchRetry(0);
                                    }
                                }).catch(() => {
                                    if (window.MT5API && typeof window.MT5API.schedulePendingStitchRetry === 'function') {
                                        window.MT5API.schedulePendingStitchRetry(0);
                                    }
                                });
                            } else {
                                if ((!tailBars || tailBars.length === 0) && firstDataRequest) {
                                    await new Promise(r => setTimeout(r, 400));
                                    tailBars = await Promise.race([
                                        window.MT5API.fetchBars(cleanSym, resolution, tailFromSec, fetchToSec, neededCount, accId),
                                        new Promise(r => setTimeout(() => r(null), 2500))
                                    ]);
                                }
                                if (tailBars && tailBars.length > 0) {
                                    mt5Bars = window.MT5ParquetIndex.mergeBars(parquetBars, tailBars);
                                    delete window._tvPendingTailStitch[cacheKey];
                                    delete window._tvPendingTailStitch[stitchUnifiedKey];
                                } else {
                                    mt5Bars = parquetBars;
                                    window._tvPendingTailStitch[cacheKey] = actualLatestPqSec;
                                    window._tvPendingTailStitch[stitchUnifiedKey] = actualLatestPqSec;
                                    if (window.MT5API && typeof window.MT5API.schedulePendingStitchRetry === 'function') {
                                        window.MT5API.schedulePendingStitchRetry(0);
                                    }
                                }
                            }
                        } catch (tailErr) {
                            mt5TailErrMsg = String(tailErr?.message || 'MT5 tail error');
                            mt5Bars = parquetBars;
                            window._tvPendingTailStitch[cacheKey] = actualLatestPqSec;
                            window._tvPendingTailStitch[stitchUnifiedKey] = actualLatestPqSec;
                            if (window.MT5API && typeof window.MT5API.schedulePendingStitchRetry === 'function') {
                                window.MT5API.schedulePendingStitchRetry(0);
                            }
                        }
                    } else if (isTailNeeded) {
                        mt5Bars = parquetBars;
                        window._tvPendingTailStitch[cacheKey] = actualLatestPqSec;
                        window._tvPendingTailStitch[stitchUnifiedKey] = actualLatestPqSec;
                        if (window.MT5API && typeof window.MT5API.schedulePendingStitchRetry === 'function') {
                            window.MT5API.schedulePendingStitchRetry(0);
                        }
                    } else {
                        // Historical query covered completely by Parquet (0ms offline capable!)
                        mt5Bars = parquetBars;
                        delete window._tvPendingTailStitch[cacheKey];
                        delete window._tvPendingTailStitch[stitchUnifiedKey];
                    }
                } else {
                    // Parquet miss: fallback to live bridge (on firstDataRequest fetch full 2000-bar batch with fastBoot bounded timeout so chartReady never stalls >5.5s)
                    const firstBarReqStartMs = Date.now();
                    const fallbackCount = firstDataRequest ? Math.max(countBack || 500, 2000) : (countBack || 500);
                    mt5Bars = await window.MT5API.fetchBars(cleanSym, resolution, (firstDataRequest && !_isReplaying) ? null : rawFrom, rawTo, fallbackCount, accId, { fastBoot: Boolean(firstDataRequest && !_isReplaying) });

                    // Enqueue background archival only when MT5 HF Sync is explicitly enabled
                    if (window.MT5_HF_SYNC_ENABLED === true && window.MT5API && typeof window.MT5API.triggerHFSync === 'function') {
                        window.MT5API.triggerHFSync(cleanSym, brokerServer);
                    }
                }

                if (window.MT5ParquetIndex && typeof window.MT5ParquetIndex.recordFeedEvent === 'function') {
                    const isStitched = (parquetBars.length > 0 && mt5Bars.length > parquetBars.length);
                    const isPqOnly = (parquetBars.length > 0 && !isStitched);
                    window.MT5ParquetIndex.recordFeedEvent({
                        source: isStitched ? 'stitched' : (isPqOnly ? 'parquet' : 'live'),
                        symbol: cleanSym,
                        resolution: resolution,
                        parquetBars: parquetBars.length,
                        liveBars: Math.max(0, mt5Bars.length - parquetBars.length),
                        totalBars: mt5Bars.length
                    });
                }

                // If fetchBars returned empty on firstDataRequest while bridge is online, try one quick retry
                if ((!mt5Bars || mt5Bars.length === 0) && firstDataRequest && mt5EpOnline) {
                    const bootWaitElapsed = (typeof firstBarReqStartMs === 'number') ? (Date.now() - firstBarReqStartMs) : 0;
                    if (bootWaitElapsed < 3500) {
                        await new Promise(r => setTimeout(r, 400));
                        mt5Bars = await window.MT5API.fetchBars(cleanSym, resolution, rawFrom, rawTo, Math.min(400, countBack || 400), accId, { fastBoot: true });
                    }
                } else if ((!mt5Bars || mt5Bars.length === 0) && mt5EpOnline && window.MT5API && window.MT5API.wasDisconnected) {
                    await new Promise(r => setTimeout(r, 350));
                    mt5Bars = await window.MT5API.fetchBars(cleanSym, resolution, rawFrom, rawTo, countBack || 500, accId);
                }

                // If still empty on firstDataRequest, preserve cached chart bars cleanly if available while auto-recovering
                if (firstDataRequest && (!mt5Bars || mt5Bars.length === 0)) {
                    if (staleCachedBars && staleCachedBars.length >= 15) {
                        mt5Bars = staleCachedBars;
                    } else {
                        console.warn(`[datafeed] MT5 bridge returned 0 bars for ${cleanSym} on firstDataRequest (${(mt5EpOnline || window.MT5API?.isConnected) ? 'syncing' : 'bridge offline'}).`);
                        window.TVMt5TunnelGuard?.scheduleChartAutoHeal?.(window.MT5API, { symbol: cleanSym, resolution, accountId: accId });
                        if (targetAcc && !targetAcc.is_connected) {
                            window.MT5UI?.showChartConnectingBanner?.(targetAcc);
                            if (mt5EpOnline || window.MT5API?.isConnected) window.MT5API?.startAccountConnectingWatcher?.(targetAcc.id);
                        } else if ((mt5EpOnline || window.MT5API?.isConnected) && window.MT5API && typeof window.MT5API.startSymbolSyncWatcher === 'function') {
                            window.MT5API.startSymbolSyncWatcher(cleanSym, resolution, accId);
                        }
                        if (typeof onErrorCallback === 'function') {
                            onErrorCallback(mt5EpOnline ? 'Syncing broker history — chart will auto-render shortly' : 'MT5 bridge offline — auto-reconnecting in background');
                            return;
                        }
                        onHistoryCallback([], { noData: false });
                        return;
                    }
                }

                // Check authoritative bridge outcome BEFORE weekend lookback or nextTime pagination hops (stops error/422 spam loops!)
                const mt5Out = (!mt5Bars || mt5Bars.length === 0) ? (window.TVMt5BarCache?.getLastOutcome?.(targetAcc, cleanSym, resolution, accId) || null) : null;
                if (mt5Out && (mt5Out.status === 'error' || mt5Out.status === 'syncing')) {
                    window.TVMt5TunnelGuard?.scheduleChartAutoHeal?.(window.MT5API, { symbol: cleanSym, resolution, accountId: accId });
                    if (typeof onErrorCallback === 'function') {
                        onErrorCallback(mt5Out.error || (mt5Out.status === 'syncing' ? 'Syncing broker history — auto-retrying' : 'MT5 history temporarily unavailable — auto-healing'));
                        return;
                    }
                    onHistoryCallback([], { noData: false });
                    return;
                }

                // If still empty when scrolling back (not firstDataRequest), look back up to 4 days prior to bridge weekend gap
                if ((!mt5Bars || mt5Bars.length === 0) && !firstDataRequest && rawTo > earliestTimeSec) {
                    const weekendLookback = 4 * 86400; // 4 days prior
                    const bridgeFrom = Math.max(earliestTimeSec, rawFrom - weekendLookback);
                    mt5Bars = await window.MT5API.fetchBars(cleanSym, resolution, bridgeFrom, rawTo, countBack || 500, accId);
                    const retryOut = (!mt5Bars || mt5Bars.length === 0) ? (window.TVMt5BarCache?.getLastOutcome?.(targetAcc, cleanSym, resolution, accId) || null) : null;
                    if (retryOut && (retryOut.status === 'error' || retryOut.status === 'syncing')) {
                        window.TVMt5TunnelGuard?.scheduleChartAutoHeal?.(window.MT5API, { symbol: cleanSym, resolution, accountId: accId });
                        if (typeof onErrorCallback === 'function') {
                            onErrorCallback(retryOut.error || 'MT5 history temporarily unavailable — auto-healing');
                            return;
                        }
                        onHistoryCallback([], { noData: false });
                        return;
                    }
                }

                if (mt5Bars && mt5Bars.length > 0) {
                    if (window.MT5UI && typeof window.MT5UI.hideChartConnectingBanner === 'function') {
                        window.MT5UI.hideChartConnectingBanner();
                    }
                    // Filter out any invalid bars or future anomalies (allowing 5 min buffer)
                    const maxAllowedTime = Date.now() + 300000;
                    const isDwm = String(resolution).toUpperCase().includes('D') || 
                                  String(resolution).toUpperCase().includes('W') || 
                                  String(resolution).toUpperCase().includes('M');
                    const validBars = mt5Bars
                        .filter(b => b.time && b.time <= maxAllowedTime && !isNaN(b.close))
                        .map(b => {
                            if (isDwm) {
                                const d = new Date(b.time);
                                d.setUTCHours(0, 0, 0, 0);
                                return { ...b, time: d.getTime() };
                            }
                            return b;
                        });
                    validBars.sort((a, b) => a.time - b.time);

                    if (validBars.length > 0) {
                        let returnBars = validBars;
                        let hitLimit = false;

                        if (!_isReplaying && window.BarLimitManager) {
                            const { ratio, chartRes } = getChartBarScale(resolution), limitKey = getBarLimitCacheKey(symbolInfo, chartRes);
                            if (firstDataRequest) {
                                const cap = maxBarsLimit * ratio;
                                if (returnBars.length > cap) { returnBars = returnBars.slice(returnBars.length - cap); hitLimit = true; }
                            } else {
                                const remaining = Math.max(0, maxBarsLimit - window.BarLimitManager.getBarCount(limitKey)) * ratio;
                                if (remaining <= 0) { window.BarLimitManager.onLimitBoundaryReached(limitKey, returnBars.length > 0 ? Math.floor(returnBars[0].time / 1000) : null); onHistoryCallback([], { noData: true }); return; }
                                if (returnBars.length >= remaining) { returnBars = returnBars.slice(returnBars.length - remaining); hitLimit = true; }
                            }
                            if (!window._barsCache) window._barsCache = {};
                            const bMap = new Map();
                            for (const b of (window._barsCache[generalCacheKey] || [])) bMap.set(b.time, b);
                            for (const b of returnBars) bMap.set(b.time, b);
                            const merged = Array.from(bMap.values()).sort((a, b) => a.time - b.time);
                            window._barsCache[generalCacheKey] = merged;
                            pruneBarsCache(generalCacheKey);
                            window.BarLimitManager.setBarCount(limitKey, Math.max(1, Math.round(merged.length / ratio)));
                            if (merged.length > 0) window.BarLimitManager.setOldestBar(limitKey, Math.floor(merged[0].time / 1000));
                        }

                        if (!window._tvLastBar) window._tvLastBar = {};
                        const last = returnBars[returnBars.length - 1], currLast = window._tvLastBar[cacheKey];
                        if (firstDataRequest || !currLast || last.time >= currLast.time) {
                            const lastBarObj = { time: last.time, open: Number(last.open), high: Number(last.high), low: Number(last.low), close: Number(last.close), volume: Number(last.volume) };
                            window._tvLastBar[cacheKey] = lastBarObj;
                            if (!window._tvMaxChartTime) window._tvMaxChartTime = {};
                            window._tvMaxChartTime[cacheKey] = Math.max(Number(window._tvMaxChartTime[cacheKey] || 0), last.time);
                        }

                        if (hitLimit && window.BarLimitManager) {
                            const limitKey = getBarLimitCacheKey(symbolInfo, getChartBarScale(resolution).chartRes);
                            window.BarLimitManager.onLimitBoundaryReached(limitKey, returnBars.length > 0 ? Math.floor(returnBars[0].time / 1000) : null);
                            onHistoryCallback(returnBars, { noData: true });
                            return;
                        }

                        if (mt5TailErrMsg) {
                            const hasTail = rawTo <= actualLatestPqSec || returnBars.some(b => b && (b.time / 1000) > actualLatestPqSec);
                            if (_rByp && !hasTail && _rpErr(mt5TailErrMsg)) return;
                            if (!_rByp) _rpErr(mt5TailErrMsg, returnBars.length);
                        }
                        onHistoryCallback(returnBars, { noData: false });
                        return;
                    }
                }
                if (_rByp && mt5TailErrMsg && _rpErr(mt5TailErrMsg)) return;

                // If no bars returned for requested range:
                // Only bridge via nextTime when scrolling backward into history (never on firstDataRequest)
                if (!firstDataRequest && rawTo > earliestTimeSec) {
                    // DATA IS NOT ENDED! We are simply traversing a weekend, holiday, or broker quote pause.
                    // Supply nextTime so TradingView jumps across the gap and keeps scrolling back!
                    const gapHopSec = Math.max(earliestTimeSec, rawTo - (3 * 86400));
                    console.log(`[datafeed] Gap encountered for ${cleanSym} at ${new Date(rawTo * 1000).toISOString()} (inception: ${earliestDateStr}). Bridging via nextTime: ${new Date(gapHopSec * 1000).toISOString()}`);
                    onHistoryCallback([], { noData: true, nextTime: gapHopSec * 1000 });
                    return;
                }

                // If rawTo is at or before inception date, history is truly exhausted.
                if (rawTo <= earliestTimeSec) {
                    console.log(`[datafeed] True inception date reached for ${cleanSym} (${earliestDateStr}). History exhausted.`);
                    onHistoryCallback([], { noData: true });
                    return;
                }

                // Mid-range gap fallback: jump back 1 day towards inception
                const midGapHop = Math.max(earliestTimeSec, rawTo - 86400);
                onHistoryCallback([], { noData: true, nextTime: midGapHop * 1000 });
                return;
            } catch (err) {
                console.warn('[datafeed] MT5 fetchBars error:', err);
                if (_rpErr(err)) return;
                if (firstDataRequest && typeof onErrorCallback === 'function') {
                    window.TVMt5TunnelGuard?.scheduleChartAutoHeal?.(window.MT5API, { symbol: cleanSym, resolution, accountId: accId });
                    onErrorCallback(err.message || 'MT5 server reconnecting');
                } else if (rawTo > earliestTimeSec) {
                    const fallbackNextTime = Math.max(earliestTimeSec, rawTo - 86400);
                    onHistoryCallback([], { noData: true, nextTime: fallbackNextTime * 1000 });
                } else {
                    onHistoryCallback([], { noData: true });
                }
                return;
            }
        }

        if (symbolInfo.isLive && window.FyersAPI && /^(NSE|BSE|MCX)$/.test(symbolInfo.exchange)) {
            try {
                const fApi = window.FyersAPI;
                const liveFySym = /^(NSE|BSE|MCX):/i.test(symbolInfo.name) ? symbolInfo.name : `${symbolInfo.exchange}:${symbolInfo.name}`;
                const normLiveSym = fApi.normalizeSymbol ? fApi.normalizeSymbol(liveFySym) : liveFySym;
                let fb = (_rByp && fApi.getDeepHistory) ? await fApi.getDeepHistory(normLiveSym, resolution, rawFrom, rawTo) : await fApi.getHistory(normLiveSym, resolution, rawFrom, rawTo);
                if (fb?.hadError && !(fb.data?.length) && _rpErr(fb.errorMsg)) return;
                const barsOut = alignFyersDwmTime(Array.isArray(fb) ? fb : (fb?.data || []), resolution);
                if (!_rByp && !_isReplaying && barsOut.length > 0) window.WatchlistUI?.onLivePrice?.(symbolInfo.name, barsOut[barsOut.length - 1].close, barsOut[barsOut.length - 1].open);
                return safeHistoryCallback(barsOut, onHistoryCallback, resolution, symbolInfo);
            } catch (e) { if (_rpErr(e)) return; return onHistoryCallback([], { noData: true }); }
        }

        let conn = null;
        let finalBars = [];
        let duckdbHit = false;

        try {
            // 2. Identify Fyers Base Symbol for stitching
            const cleanFyersSym = (exch, nm) => {
                const rawNm = String(nm || '').trim();
                const hasEx = /^(NSE|BSE|MCX):/i.test(rawNm);
                let out = hasEx ? rawNm : (exch ? `${exch}:${rawNm}` : rawNm);
                out = out.replace(/^(?:(?:NSE|BSE|MCX):)+(?=(?:NSE|BSE|MCX):)/i, '');
                return window.FyersAPI?.normalizeSymbol ? window.FyersAPI.normalizeSymbol(out) : out;
            };
            let fyersSymbol = cleanFyersSym(symbolInfo.exchange, symbolInfo.name);
            if (symbolInfo.type === 'futures') {
                const expiriesForFut = (Array.isArray(window.HF_EXPIRIES) && window.HF_EXPIRIES.length > 0)
                    ? window.HF_EXPIRIES
                    : (window.SyncManager ? await window.SyncManager.getAllExpiries() : []);
                if (expiriesForFut && expiriesForFut.length > 0) {
                    const baseTickerMatch = symbolInfo.name.replace(/^[A-Z]+:/, '').match(/^([A-Z]+?)(?:\d|$)/);
                    if (baseTickerMatch) {
                        const rawBase = baseTickerMatch[1];
                        const isMcx = symbolInfo.exchange === 'MCX';
                        const baseExpiries = expiriesForFut.filter(e => isMcx ? e.baseTicker === `MCX_${rawBase}` : (e.baseTicker.includes(rawBase) && e.expiryType === 'M' && !e.isDummy));
                        if (baseExpiries.length > 0) {
                            baseExpiries.sort((a,b) => a.dateObjValue - b.dateObjValue);
                            const now = Date.now();
                            let activeExp = baseExpiries.find(e => now < (e.dateObjValue + 86400000)) || baseExpiries[baseExpiries.length - 1];
                            const yy = activeExp.dateStr.slice(2,4);
                            const base = activeExp.baseTicker.replace('NSE_', '').replace('BSE_', '').replace('_INDEX', '').replace('MCX_', '');
                            if (isMcx) {
                                const m = parseInt(activeExp.dateStr.slice(4, 6), 10), nextM = (m % 12) + 1;
                                let yyNum = parseInt(yy, 10); if (m === 12) yyNum = (yyNum + 1) % 100;
                                const monthNames = ['', 'JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
                                fyersSymbol = `${symbolInfo.exchange}:${base}${String(yyNum).padStart(2, '0')}${monthNames[nextM]}FUT`;
                            } else {
                                fyersSymbol = `${symbolInfo.exchange}:${base}${yy}${activeExp.expiryCode}FUT`;
                            }
                        }
                    }
                }
            }

            // Instant hot RAM cache check BEFORE Parquet tree lookups or network fetches
            const isIndianHot = /^(NSE|BSE|MCX|NFO|BFO|CDS)$/.test(symbolInfo.exchange || '') || Boolean(window.__tvIsIndianSymbol?.(symbolInfo.name || fyersSymbol));
            const fastHot = (isIndianHot && window.TVBarCache?.readCachedHot && !symbolInfo.name.startsWith('MT5:'))
                ? window.TVBarCache.readCachedHot('FYERS', fyersSymbol, resolution, rawFrom, rawTo, { nowSec: Math.floor(Date.now() / 1000), liveTailSec: 120, marketClosed: Boolean(window.getMarketStatus?.(symbolInfo.name)?.isOpen === false) })
                : null;
            if (fastHot?.hit && fastHot.bars.length > 0) {
                const hotFiltered = alignFyersDwmTime(fastHot.bars, resolution).filter(b => _isReplaying ? (b.time <= rawTo * 1000) : (b.time < rawTo * 1000));
                if (hotFiltered.length > 0) return safeHistoryCallback(hotFiltered, onHistoryCallback, resolution, symbolInfo);
            }
            // 3. Query DuckDB Parquet Data: resolve local files FIRST (does not need window.db);
            if (Datafeed.resolveParquetFiles) {
                let fileUrls = await Datafeed.resolveParquetFiles(symbolInfo, resolution, rawFrom, rawTo);
                if (fileUrls.length === 0 && !(window.FyersAPI && window.FyersAPI.token) && window.SyncManager) {
                    const syncP = window.SyncManager._kickSyncRootOnce
                        ? window.SyncManager._kickSyncRootOnce()
                        : window.SyncManager._syncPromise;
                    if (syncP) {
                        try {
                            await Promise.race([
                                syncP,
                                new Promise((r) => setTimeout(r, 2500)),
                            ]);
                        } catch (_) {}
                        fileUrls = await Datafeed.resolveParquetFiles(symbolInfo, resolution, rawFrom, rawTo);
                    }
                }
                if (fileUrls.length > 0 && !window.db && typeof window._tvWaitForDuckDB === 'function') {
                    await window._tvWaitForDuckDB(8000);
                }
                if (fileUrls.length > 0 && window.db) {
                    if (symbolInfo.type === 'futures') {
                        const futMatch = fileUrls[0].match(/\/([A-Z0-9]+FUT)_/);
                        if (futMatch) {
                            fyersSymbol = `${symbolInfo.exchange}:${futMatch[1]}`;
                        }
                    }
                    let vfsNames = [];
                    for (let url of fileUrls) {
                        const vfs = await window.ensureParquetLoaded(url);
                        if (vfs) vfsNames.push(vfs);
                    }
                    const unionStmts = vfsNames.map(vfs => `SELECT * FROM read_parquet('${vfs}')`).join(' UNION ALL ');
                    
                    conn = await window.db.connect();
                    
                    const resString = resolution ? resolution.toString() : '';
                    const sfx = resolution ? resolutionToSuffix(resolution) : '';
                    const isDWM = resString.includes('D') || resString.includes('W') || resString.includes('M') || sfx === 'D';
                    const timeShift = isDWM ? 0 : 19800; // Intraday parquet stores pseudo-UTC (IST)
                    
                    // Fetch bars strictly prior to rawTo, with sufficient margin to satisfy countBack and indicator warmup
                    const fetchLimit = firstDataRequest ? Math.max(countBack * 10, 2000) : Math.max(countBack * 3, 1000);
                    const rangeSQL = `
                        SELECT time * 1000 AS time, open, high, low, close, volume
                        FROM (${unionStmts})
                        WHERE time ${_isReplaying ? '<=' : '<'} ${rawTo + timeShift}
                        ORDER BY time DESC
                        LIMIT ${fetchLimit}
                    `;
                    const rangeResult = await conn.query(rangeSQL);
                    try { await conn.close(); } catch(_) {}
                    conn = null;
                    
                    let parquetBars = arrowToTVBars(rangeResult, resolution, symbolInfo);
                    
                    if (parquetBars.length > 0) {
                        duckdbHit = true;
                        
                        // Deduplicate by timestamp
                        const dedupMap = new Map();
                        for (let b of parquetBars) {
                            if (!dedupMap.has(b.time)) {
                                dedupMap.set(b.time, b);
                            }
                        }
                        let sortedBars = Array.from(dedupMap.values()).sort((a, b) => a.time - b.time);
                        
                        let chosenBars = [];
                        if (firstDataRequest) {
                            // Initial load: return full historical buffer so technical indicators (e.g. 200 SMA, Bollinger Bands)
                            // have immediate warmup bars and render completely across all visible candles without needing to scroll back
                            chosenBars = sortedBars;
                        } else {
                            // Backward pagination: fulfill countBack relative to requested window
                            let inRangeBars = sortedBars.filter(b => b.time >= rawFrom * 1000 && b.time < rawTo * 1000);
                            if (inRangeBars.length >= countBack) {
                                chosenBars = inRangeBars;
                            } else {
                                let needed = countBack - inRangeBars.length;
                                let olderBars = sortedBars.filter(b => b.time < rawFrom * 1000);
                                let prependBars = olderBars.slice(-needed);
                                chosenBars = prependBars.concat(inRangeBars);
                            }
                        }
                        
                        let hadGapErr = false, leftGapErr = false, gapErrMsg = '';
                        if (chosenBars.length > 0) {
                            finalBars = chosenBars;
                            const ep = finalBars[0].time / 1000, lp = finalBars[finalBars.length - 1].time / 1000;
                            const fetchGap = async (gF, gT, isL) => {
                                try {
                                    const r = await window.FyersAPI.getDeepHistory(fyersSymbol, resolution, gF, gT);
                                    if (r?.hadError) { hadGapErr = true; if (isL) leftGapErr = true; gapErrMsg = r.errorMsg || gapErrMsg; }
                                    return alignFyersDwmTime(Array.isArray(r) ? r : (r.data || []), resolution);
                                } catch (e) { hadGapErr = true; if (isL) leftGapErr = true; gapErrMsg = e?.message || gapErrMsg; return []; }
                            };
                            const sameIstDayEdge = (aSec, bSec) => Math.abs(bSec - aSec) < 39600 && new Date((aSec + 19800) * 1000).toISOString().slice(0, 10) === new Date((bSec + 19800) * 1000).toISOString().slice(0, 10);
                            const needLeftGap = rawFrom < ep && !sameIstDayEdge(rawFrom, ep) && !window.TVBarCache?.readCachedHot?.('FYERS', fyersSymbol, resolution, rawFrom, ep)?.hit;
                            const needRightGap = rawTo > lp && !sameIstDayEdge(lp, rawTo);
                            if (needLeftGap && (window.FyersAPI?.token || window.FyersAPI?.hasWebuiHistoryAuth?.())) finalBars = (await fetchGap(rawFrom, ep, 1)).concat(finalBars);
                            if (needRightGap && (window.FyersAPI?.token || window.FyersAPI?.hasWebuiHistoryAuth?.())) finalBars = finalBars.concat(await fetchGap(lp, rawTo, 0));
                        }
                        if (hadGapErr && ((_rByp && (leftGapErr || !finalBars.some(b => b && b.time >= rawFrom * 1000))) || !_rByp) && _rpErr(gapErrMsg, finalBars.length)) return;
                    }
                }
            }
            let isEnd = false, deepHadError = false, deepErrMsg = '', deepNextBarSec = 0;
            const isIndianSymbol = /^(NSE|BSE|MCX|NFO|BFO|CDS)$/.test(symbolInfo.exchange || '') || Boolean(window.__tvIsIndianSymbol?.(symbolInfo.name || fyersSymbol));
            const isNotMt5 = !fyersSymbol.includes('MT5') && !symbolInfo.name.startsWith('MT5:') && !(window.MT5API?.isMt5Symbol(symbolInfo.name));
            const isSubSec = String(resolution || '').toUpperCase() === '1S' || /T$/i.test(String(resolution || ''));
            const fetchRes = (_isReplaying && isSubSec) ? '1' : resolution;
            if (!duckdbHit && isIndianSymbol && isNotMt5 && (window.FyersAPI?.token || window.FyersAPI?.hasWebuiHistoryAuth?.() || window.TVBarCache?.hasCachedSymbol?.('FYERS', fyersSymbol, fetchRes))) {
                const res = await window.FyersAPI.getDeepHistory(fyersSymbol, fetchRes, rawFrom, rawTo);
                isEnd = Boolean(res?.isEnd); deepHadError = Boolean(res?.hadError); deepErrMsg = res?.errorMsg || ''; deepNextBarSec = Number(res?.nextBarTimeSec || 0);
                finalBars = alignFyersDwmTime(Array.isArray(res) ? res : (res.data || []), fetchRes);
                if (_isReplaying && fetchRes !== resolution && _rb?.convertBarsForChartTf) finalBars = _rb.convertBarsForChartTf(finalBars, resolution, _rb.getCutoffSec());
            }
            if (deepHadError && (finalBars.length === 0 || !_rByp) && _rpErr(deepErrMsg, finalBars.length)) return;

            // 5. Final Deduplication and Time Filtering
            if (finalBars.length > 0) {
                // Strictly guarantee bars do NOT exceed rawTo (inclusive of cutoff bar when replaying)
                finalBars = finalBars.filter(b => _isReplaying ? (b.time <= rawTo * 1000) : (b.time < rawTo * 1000));
                
                const uniqueMap = new Map();
                for (let b of finalBars) {
                    uniqueMap.set(b.time, b);
                }
                
                let cleanBars = Array.from(uniqueMap.values()).sort((a, b) => a.time - b.time);
                
                if (cleanBars.length > 0) {
                    if (!window._tvLastBar) window._tvLastBar = {};
                    const cacheKey = `${fyersSymbol}_${resolution}`;
                    const currentLastBar = window._tvLastBar[cacheKey];
                    const batchLastBar = cleanBars[cleanBars.length - 1];
                    if (!currentLastBar || batchLastBar.time > currentLastBar.time) {
                        window._tvLastBar[cacheKey] = { ...batchLastBar };
                    }
                    if (!periodParams?._tvReplayBypass && !(window._tvReplayBypassDepth > 0) && batchLastBar && batchLastBar.close != null) {
                        if (!window._tvLatestMarketPrice) window._tvLatestMarketPrice = {};
                        const p = Number(batchLastBar.close);
                        window._tvCurrentLastPrice = p;
                        window._tvCurrentLastPriceSym = symbolInfo?.name || '';
                        if (symbolInfo && symbolInfo.name) {
                            window._tvLatestMarketPrice[symbolInfo.name.toUpperCase()] = p;
                            const cleanName = symbolInfo.name.replace(/^[A-Z0-9_-]+:/, '').toUpperCase();
                            window._tvLatestMarketPrice[cleanName] = p;
                        }
                        if (window.TradeUIInstance && typeof window.TradeUIInstance.onLivePriceUpdate === 'function') {
                            window.TradeUIInstance.onLivePriceUpdate(p, symbolInfo ? symbolInfo.name : null);
                        }
                        if (window.WatchlistUI && typeof window.WatchlistUI.onLivePrice === 'function') {
                            const symName = symbolInfo ? symbolInfo.name : null;
                            window.WatchlistUI.onLivePrice(symName, p, null, null);
                            if (symName && symName.includes(':')) {
                                window.WatchlistUI.onLivePrice(symName.split(':').pop(), p, null, null);
                            }
                        }
                    }
                    
                    DFLog.info('getBars', `Returning ${cleanBars.length} beautifully stitched bars`);
                    return safeHistoryCallback(cleanBars, onHistoryCallback, resolution, symbolInfo);
                }
            }
            
            if (_isReplaying && firstDataRequest && window.TVBarReplay?._preloadedAllChartBars?.length && _rb?.convertBarsForChartTf) {
                const conv = _rb.convertBarsForChartTf(window.TVBarReplay._preloadedAllChartBars, resolution, _rb.getCutoffSec());
                if (conv.length > 0) {
                    return safeHistoryCallback(conv, onHistoryCallback, resolution, symbolInfo);
                }
            }

            // 6. No data at all — halt immediately on isEnd or upstream error (never loop nextTime=-86400 on 422!)
            if (isEnd || deepHadError) {
                return (deepNextBarSec > 0 && deepNextBarSec < rawFrom)
                    ? onHistoryCallback([], { noData: true, nextTime: deepNextBarSec * 1000 })
                    : onHistoryCallback([], { noData: true });
            }
            
            // Calculate absolute earliest time from Parquet metadata
            const absoluteEarliest = await Datafeed.getEarliestParquetTime(symbolInfo);
            const fyersOffline = !window.FyersAPI || (!window.FyersAPI.token && !window.FyersAPI.hasWebuiHistoryAuth?.());
            
            if (fyersOffline && absoluteEarliest !== Infinity && rawFrom < absoluteEarliest) {
                DFLog.info('getBars', `Broker offline & past Parquet inception (${new Date(absoluteEarliest * 1000).toISOString()}). Halting.`);
                return onHistoryCallback([], { noData: true });
            }
            
            const minEp = isIndianSymbol ? 315532800 : 0;
            const expM = (isIndianSymbol && isNotMt5) ? window.FyersExpiredFno : null;
            const expEnd = expM?.isKnownExpiredFno?.(fyersSymbol) ? Number(expM.inferFnoApproxEndSec?.(fyersSymbol) || 0) : 0;
            const expFlr = expEnd > 0 ? expEnd - (expM.isWeeklyFnoContract?.(fyersSymbol) ? 75 : 180) * 86400 : 0;
            const hasOlder = deepNextBarSec > 0 && deepNextBarSec < rawFrom;
            const nextJumpSec = hasOlder ? deepNextBarSec : (rawFrom - 86400);
            if ((expFlr > 0 && rawTo <= expFlr && !hasOlder) || !Number.isFinite(nextJumpSec) || nextJumpSec <= minEp || rawFrom <= minEp) return onHistoryCallback([], { noData: true });
            DFLog.info('getBars', `No data in range. Sending nextTime = ${new Date(nextJumpSec * 1000).toISOString()}`);
            return onHistoryCallback([], { noData: true, nextTime: nextJumpSec * 1000 });

        } catch (error) {
            if (conn) { try { await conn.close(); } catch (_) {} }
            DFLog.error('getBars', `Error for ${symbolInfo.name}`, error);
            if (_rpErr(error)) return;
            onHistoryCallback([], { noData: true });
        }
    },

    subscribeBars: (symbolInfo, resolution, onRealtimeCallback, subscriberUID, onResetCacheNeededCallback) => {
        DFLog.info('subscribeBars', `UID: ${subscriberUID}`);
        window._tvResetCache = onResetCacheNeededCallback;
        window._tvResetCacheUid = subscriberUID;
        if (window.TVBarReplayBridge?.onSubscribe?.(symbolInfo, resolution, onRealtimeCallback, subscriberUID, onResetCacheNeededCallback)) return;

        // MT5 Live Real-Time Subscription Hook
        const isMt5Sub = (symbolInfo.exchange && symbolInfo.exchange.includes('MT5')) ||
                         symbolInfo.name.startsWith('MT5:') ||
                         (symbolInfo.exchange !== 'NSE' && symbolInfo.exchange !== 'BSE' && symbolInfo.exchange !== 'MCX' && ((window.MT5API && window.MT5API.isMt5Symbol(symbolInfo.name)) || /USD|EUR|GBP|JPY|AUD|CAD|CHF|NZD|XAU|XAG|BTC|ETH|US30|USTEC|US500/.test(symbolInfo.name.toUpperCase())));

        if (isMt5Sub) {
            if (!window.MT5API) {
                console.warn('[datafeed] MT5API client not ready for subscription:', symbolInfo.name);
                return;
            }
            const cleanSym = symbolInfo.name.split(':').pop().toUpperCase().trim();
            const unifiedKey = `${cleanSym}_${resolution}`;
            let acc = null;
            if (symbolInfo.exchange && symbolInfo.exchange !== 'MT5' && window.MT5API && typeof window.MT5API.resolveAccountForExchange === 'function') {
                acc = window.MT5API.resolveAccountForExchange(symbolInfo.exchange);
            } else if (symbolInfo.exchange && symbolInfo.exchange !== 'MT5' && window.MT5API && window.MT5API.accounts) {
                acc = window.MT5API.accounts.find(a => {
                    const cleanEx = window.MT5API.getCleanBrokerExchange(a);
                    return cleanEx === symbolInfo.exchange || 
                           (a.server && a.server.toUpperCase().includes(symbolInfo.exchange)) ||
                           (a.nickname && a.nickname.toUpperCase().includes(symbolInfo.exchange));
                });
            }
            if (!acc && (window.MT5API && typeof window.MT5API.getActiveAccount === 'function')) {
                acc = window.MT5API.getActiveAccount();
            }
            const accId = acc ? acc.id : 'default';
            const cacheKey = `MT5_${accId}_${cleanSym}_${resolution}`;

            if (!window._mt5ResetCallbacks) window._mt5ResetCallbacks = new Map();
            window._mt5ResetCallbacks.set(subscriberUID, onResetCacheNeededCallback);

            const MAX_BROKER_FUTURE_MS = 15 * 3600 * 1000;
            const getChartFloorTime = () => Math.max(
                Number((window._tvMaxChartTime && window._tvMaxChartTime[unifiedKey]) || 0),
                Number((window._tvMaxChartTime && window._tvMaxChartTime[cacheKey]) || 0),
                Number((window._tvLastBar && window._tvLastBar[unifiedKey] && window._tvLastBar[unifiedKey].time) || 0),
                Number((window._tvLastBar && window._tvLastBar[cacheKey] && window._tvLastBar[cacheKey].time) || 0)
            );
            const mt5Dispatcher = createAdaptiveRealtimeDispatcher((barToSend) => {
                if (_isCut(symbolInfo)) return;
                if (!window._tvMaxChartTime) window._tvMaxChartTime = {};
                const bt = Number(barToSend && barToSend.time || 0);
                if (bt > 0) {
                    window._tvMaxChartTime[unifiedKey] = Math.max(Number(window._tvMaxChartTime[unifiedKey] || 0), bt);
                    window._tvMaxChartTime[cacheKey] = Math.max(Number(window._tvMaxChartTime[cacheKey] || 0), bt);
                }
                onRealtimeCallback(barToSend);
            }, getChartFloorTime);

            const getResolutionMs = (res) => {
                const r = String(res).toUpperCase().trim();
                if (r === 'D' || r === '1D') return 86400 * 1000;
                if (r === 'W' || r === '1W') return 7 * 86400 * 1000;
                if (r === 'M' || r === '1M') return 30 * 86400 * 1000;
                if (r.endsWith('T')) return 1;
                if (r.endsWith('S')) return Math.max(1, parseInt(r, 10) || 1) * 1000;
                const m = parseInt(r, 10);
                return (!isNaN(m) && m > 0) ? m * 60 * 1000 : 5 * 60 * 1000;
            };
            const chartResUpper = String(resolution || '').toUpperCase().trim();
            const isTickRes = chartResUpper.endsWith('T');
            const tickGroupN = isTickRes ? Math.max(1, parseInt(chartResUpper, 10) || 1) : 1;
            const tfMs = getResolutionMs(resolution);
            const isDwm = String(resolution).toUpperCase().includes('D') || 
                          String(resolution).toUpperCase().includes('W') || 
                          String(resolution).toUpperCase().includes('M');

            const alignTime = (t) => {
                if (!isDwm) return t;
                const d = new Date(t);
                d.setUTCHours(0, 0, 0, 0);
                return d.getTime();
            };

            // Retrieve or recover authoritative lastBar for this subscription
            if (!window._tvLastBar) window._tvLastBar = {};
            let lastBar = window._tvLastBar[unifiedKey] || window._tvLastBar[cacheKey];
            if (lastBar && lastBar.time > (Date.now() + MAX_BROKER_FUTURE_MS)) {
                lastBar = null;
                delete window._tvLastBar[unifiedKey];
                delete window._tvLastBar[cacheKey];
            }
            const scopedGenKey = getBarLimitCacheKey(symbolInfo, resolution);
            if (!lastBar && window._barsCache) {
                const exactCache = window._barsCache[cacheKey] || window._barsCache[scopedGenKey];
                if (exactCache && exactCache.length > 0) {
                    const cand = exactCache[exactCache.length - 1];
                    if (cand && cand.time <= (Date.now() + MAX_BROKER_FUTURE_MS)) {
                        lastBar = { ...cand };
                    }
                }
            }
            if (lastBar) {
                window._tvLastBar[unifiedKey] = lastBar;
                window._tvLastBar[cacheKey] = lastBar;
                pruneLastBarMap(unifiedKey);
            }

            let isBackfillingGap = false, lastGapAttemptSig = '', lastGapFailAt = 0;
            const mt5Cb = async (tick) => {
                if (!tick || _isCut(symbolInfo)) return;
                // Only accept ticks belonging to this exact symbol (and account when specified)
                const tickSym = (tick.symbol || '').split(':').pop().toUpperCase().trim();
                if (tickSym && tickSym !== cleanSym) return;
                if (accId && tick.account_id && String(tick.account_id) !== String(accId)) return;

                const price = Number(tick.last && tick.last > 0 ? tick.last : tick.bid);
                if (!price || isNaN(price)) return;

                syncGlobalLivePrice(symbolInfo, cleanSym, price, tick.bid, tick.ask);

                // Safely update TradeUI and Watchlist without disrupting chart streaming
                try {
                    if (window.TradeUIInstance && typeof window.TradeUIInstance.onLivePriceUpdate === 'function') {
                        window.TradeUIInstance.onLivePriceUpdate(price, symbolInfo.name, tick.bid, tick.ask, {
                            dailyOpen: tick.daily_open,
                            dailyChange: tick.daily_change
                        });
                    }
                } catch (_) {}

                try {
                    if (window.WatchlistUI && typeof window.WatchlistUI.onLivePrice === 'function') {
                        window.WatchlistUI.onLivePrice(cleanSym, price, tick.daily_open || null, tick.daily_change !== undefined ? tick.daily_change : null);
                    }
                } catch (_) {}

                // Always dynamically retrieve the authoritative lastBar from global cache
                if (!window._tvLastBar) window._tvLastBar = {};
                let lastBar = window._tvLastBar[unifiedKey] || window._tvLastBar[cacheKey];
                if (lastBar && lastBar.time > (Date.now() + MAX_BROKER_FUTURE_MS)) {
                    lastBar = null;
                    delete window._tvLastBar[unifiedKey];
                    delete window._tvLastBar[cacheKey];
                }
                if (!lastBar && window._barsCache) {
                    const exactCache = window._barsCache[cacheKey] || window._barsCache[scopedGenKey];
                    if (exactCache && exactCache.length > 0) {
                        const cand = exactCache[exactCache.length - 1];
                        if (cand && cand.time <= (Date.now() + MAX_BROKER_FUTURE_MS)) {
                            lastBar = { ...cand };
                            window._tvLastBar[unifiedKey] = lastBar;
                            window._tvLastBar[cacheKey] = lastBar;
                        }
                    }
                }

                const tickTime = Number(tick.time) || Date.now();
                if (isTickRes) {
                    const vol = Number(tick.volume || 1);
                    if (!lastBar || tickGroupN === 1 || (lastBar._tickCount || 1) >= tickGroupN) {
                        const nextT = lastBar ? Math.max(tickTime, Number(lastBar.time) + 1) : tickTime;
                        lastBar = { time: nextT, open: price, high: price, low: price, close: price, volume: vol, _tickCount: 1 };
                    } else {
                        lastBar = {
                            time: lastBar.time,
                            open: lastBar.open,
                            high: Math.max(lastBar.high, price),
                            low: Math.min(lastBar.low, price),
                            close: price,
                            volume: Number(lastBar.volume || 0) + vol,
                            _tickCount: Number(lastBar._tickCount || 1) + 1
                        };
                    }
                    window._tvLastBar[unifiedKey] = lastBar;
                    window._tvLastBar[cacheKey] = lastBar;
                    mt5Dispatcher.dispatch(lastBar, true);
                    return;
                }
                let barTime;
                if (isDwm) {
                    const d = new Date(tickTime);
                    d.setUTCHours(0, 0, 0, 0);
                    barTime = d.getTime();
                } else {
                    barTime = Math.floor(tickTime / tfMs) * tfMs;
                }

                // Check broker-reported candle data
                const tickRes = String(tick.resolution || '').toUpperCase();
                const chartRes = String(resolution || '').toUpperCase();
                const isMatchingCandle = !!(tick.candle && (tickRes === chartRes || !tickRes));
                const brokerCandleTime = (isMatchingCandle && tick.candle && tick.candle.time) ? alignTime(Number(tick.candle.time)) : null;

                if (!lastBar) {
                    if (window.TVMt5TunnelGuard?.shouldDeferEmptySeriesTick?.(window.MT5API, symbolInfo, resolution)) return;
                    lastBar = {
                        time: brokerCandleTime || barTime,
                        open: (isMatchingCandle && tick.candle && tick.candle.open) ? Number(tick.candle.open) : price,
                        high: (isMatchingCandle && tick.candle && tick.candle.high) ? Math.max(Number(tick.candle.high), price) : price,
                        low: (isMatchingCandle && tick.candle && tick.candle.low) ? Math.min(Number(tick.candle.low), price) : price,
                        close: (isMatchingCandle && tick.candle && tick.candle.close !== undefined && tick.candle.close !== null) ? Number(tick.candle.close) : price,
                        volume: (isMatchingCandle && tick.candle && tick.candle.volume) ? Number(tick.candle.volume) : 1
                    };
                    window._tvLastBar[unifiedKey] = lastBar;
                    window._tvLastBar[cacheKey] = lastBar;
                    mt5Dispatcher.dispatch(lastBar, true);
                    return;
                }

                // Target bar time determination:
                // If brokerCandleTime exists and matches resolution, that is the single source of truth for candle timing!
                // If brokerCandleTime is strictly newer than lastBar.time, advance to that new candle.
                // If brokerCandleTime is not available, calculate whether tickTime has crossed the resolution boundary.
                let isNewBar = false;
                let targetBarTime = lastBar.time;

                if (brokerCandleTime) {
                    if (brokerCandleTime > lastBar.time) {
                        isNewBar = true;
                        targetBarTime = brokerCandleTime;
                    }
                } else {
                    const nextBarTime = isDwm 
                        ? (lastBar.time + 86400 * 1000) 
                        : (lastBar.time + tfMs);
                    if (tickTime >= nextBarTime) {
                        isNewBar = true;
                        targetBarTime = barTime >= nextBarTime ? barTime : nextBarTime;
                    }
                }

                // Advance forward to new candle
                if (isNewBar && targetBarTime > lastBar.time) {
                    if (window.BarLimitManager) {
                        const genKey = `${(symbolInfo.ticker || symbolInfo.name || '').replace(/[^A-Za-z0-9_]/g, '')}_${resolution}`;
                        window.BarLimitManager.onLiveBarAdded(genKey);
                    }
                    if (tick.prev_candle && isMatchingCandle) {
                        const p = tick.prev_candle;
                        const pTime = alignTime(Number(p.time));
                        if (pTime === lastBar.time) {
                            lastBar.open = Number(p.open);
                            lastBar.high = Number(p.high);
                            lastBar.low = Number(p.low);
                            lastBar.close = Number(p.close);
                            lastBar.volume = Number(p.volume);
                            mt5Dispatcher.dispatch(lastBar, true);
                        }
                    }

                    // Self-Healing Candle Gap Backfill:
                    // If targetBarTime is more than 1 period ahead of lastBar.time, intermediate candles were missed
                    // while client was sleeping, network disconnected, or bridge was restarting.
                    // Fetch and replay missed candles sequentially to guarantee zero holes on chart.
                    const hasGap = (targetBarTime - lastBar.time) > (tfMs * 1.5);
                    const gapSig = `${lastBar.time}:${targetBarTime}`;
                    if (hasGap && (lastGapAttemptSig !== gapSig || (lastGapFailAt && Date.now() - lastGapFailAt > 6000))) {
                        if (isBackfillingGap) return;
                        isBackfillingGap = true; lastGapAttemptSig = gapSig; lastGapFailAt = 0;
                        let abortLiveJumpForReset = false;
                        try {
                            const floorBeforeGap = getChartFloorTime();
                            const minReplayTime = Math.max(lastBar.time, floorBeforeGap);
                            const gapDelta = targetBarTime - lastBar.time;
                            const pendingTailStitch = Boolean(window._tvPendingTailStitch && (window._tvPendingTailStitch[unifiedKey] || window._tvPendingTailStitch[cacheKey]));
                            if (gapDelta > (5000 * tfMs)) {
                                if (window._tvPendingTailStitch) { delete window._tvPendingTailStitch[unifiedKey]; delete window._tvPendingTailStitch[cacheKey]; }
                                const nowMs = Date.now();
                                if (!window._lastGapResetAt || (nowMs - window._lastGapResetAt) > 8000) { window._lastGapResetAt = nowMs; window.tvWidget?.activeChart?.()?.resetData?.(); }
                                abortLiveJumpForReset = true;
                            } else if (window.MT5API && typeof window.MT5API.fetchBars === 'function') {
                                const missedCount = Math.min(5000, Math.ceil(gapDelta / tfMs) + 10);
                                const gapFromSec = Math.floor(minReplayTime / 1000) + 1;
                                const gapToSec = Math.ceil(targetBarTime / 1000) + 60;
                                const gapOpts = { liveGap: true, bypassCacheRead: true, deferPersist: true, bypassBackoff: true };
                                const rawFetch = window.MT5API._tvOrigFetchBars || window.MT5API.fetchBars;
                                let gapBars = await Promise.race([
                                    window.MT5API.fetchBars(cleanSym, resolution, gapFromSec, gapToSec, missedCount, accId, gapOpts),
                                    new Promise((res) => setTimeout(() => res(null), 6000))
                                ]);
                                if (gapBars === null && rawFetch !== window.MT5API.fetchBars) {
                                    gapBars = await Promise.race([
                                        rawFetch.call(window.MT5API, cleanSym, resolution, gapFromSec, gapToSec, missedCount, accId, gapOpts),
                                        new Promise((res) => setTimeout(() => res([]), 6000))
                                    ]);
                                }
                                if (Array.isArray(gapBars) && gapBars.length > 0) {
                                    const validGapBars = gapBars.filter(b => b.time > minReplayTime && b.time <= targetBarTime && !isNaN(b.close)).sort((a, b) => a.time - b.time);
                                    for (const gb of validGapBars) { mt5Dispatcher.dispatch(gb, true); lastBar = { ...gb }; window._tvLastBar[unifiedKey] = lastBar; window._tvLastBar[cacheKey] = lastBar; }
                                    if (window._tvPendingTailStitch) { delete window._tvPendingTailStitch[unifiedKey]; delete window._tvPendingTailStitch[cacheKey]; }
                                    if (validGapBars.length > 0 && validGapBars[validGapBars.length - 1].time === targetBarTime) abortLiveJumpForReset = true;
                                } else {
                                    lastGapFailAt = Date.now();
                                    if (pendingTailStitch || gapDelta > (30 * tfMs)) {
                                        const nowMs = Date.now();
                                        if (!window._lastGapResetAt || (nowMs - window._lastGapResetAt) > 8000) { window._lastGapResetAt = nowMs; window.tvWidget?.activeChart?.()?.resetData?.(); }
                                        abortLiveJumpForReset = true;
                                    }
                                }
                            }
                        } catch (gapErr) {
                            lastGapFailAt = Date.now();
                            console.warn('[datafeed] Non-critical gap backfill error:', gapErr);
                        } finally { isBackfillingGap = false; }
                        if (abortLiveJumpForReset) return;
                    }

                    lastBar = {
                        time: targetBarTime,
                        open: (isMatchingCandle && tick.candle && brokerCandleTime === targetBarTime) ? Number(tick.candle.open) : price,
                        high: (isMatchingCandle && tick.candle && brokerCandleTime === targetBarTime) ? Math.max(Number(tick.candle.high), price) : price,
                        low: (isMatchingCandle && tick.candle && brokerCandleTime === targetBarTime) ? Math.min(Number(tick.candle.low), price) : price,
                        close: (isMatchingCandle && tick.candle && brokerCandleTime === targetBarTime && tick.candle.close !== undefined && tick.candle.close !== null) ? Number(tick.candle.close) : price,
                        volume: (isMatchingCandle && tick.candle && brokerCandleTime === targetBarTime) ? Number(tick.candle.volume) : 1
                    };
                    window._tvLastBar[unifiedKey] = lastBar;
                    window._tvLastBar[cacheKey] = lastBar;
                    mt5Dispatcher.dispatch(lastBar, true);
                    return;
                }

                const prevBar = { ...lastBar };

                // Update active forming candle authoritatively from broker OHLC (prevents stale/off-price wick spikes)
                if (isMatchingCandle && tick.candle && brokerCandleTime === lastBar.time) {
                    lastBar.open = Number(tick.candle.open) || lastBar.open;
                    const cHigh = Number(tick.candle.high);
                    const cLow = Number(tick.candle.low);
                    lastBar.high = Number.isFinite(cHigh) && cHigh > 0 ? Math.max(cHigh, Number(tick.candle.close) || price) : Math.max(lastBar.high, price);
                    lastBar.low = Number.isFinite(cLow) && cLow > 0 ? Math.min(cLow, Number(tick.candle.close) || price) : Math.min(lastBar.low, price);
                    lastBar.close = (tick.candle.close !== undefined && tick.candle.close !== null) ? Number(tick.candle.close) : price;
                    lastBar.volume = Number(tick.candle.volume) || (lastBar.volume || 0) + 1;
                } else {
                    lastBar.high = Math.max(lastBar.high, price);
                    lastBar.low = Math.min(lastBar.low, price);
                    lastBar.close = price;
                    lastBar.volume = (lastBar.volume || 0) + (tick.volume || 1);
                }

                window._tvLastBar[unifiedKey] = lastBar;
                window._tvLastBar[cacheKey] = lastBar;

                // If values did not change, skip redundant chart repaint
                if (
                    prevBar.time === lastBar.time &&
                    prevBar.open === lastBar.open &&
                    prevBar.high === lastBar.high &&
                    prevBar.low === lastBar.low &&
                    prevBar.close === lastBar.close &&
                    prevBar.volume === lastBar.volume
                ) {
                    return;
                }

                // Focus-adaptive dispatch: 0ms (raw MT5 tick-by-tick) when chart is focused & active;
                // auto-throttles seamlessly when tab is unfocused, hidden, or idle overnight.
                mt5Dispatcher.dispatch(lastBar, false);
            };

            mt5Cb._cleanup = () => mt5Dispatcher.cleanup();

            window.MT5API.subscribeQuotes(cleanSym, resolution, mt5Cb, accId);
            if (!window._mt5Subscribers) window._mt5Subscribers = new Map();
            window._mt5Subscribers.set(subscriberUID, { symbol: cleanSym, cb: mt5Cb });
            return;
        }

        if (!window.FyersAPI) return;
        
        let fyersSymbol = String(symbolInfo.name || '').trim();
        if (!symbolInfo.isLive && !/^(NSE|BSE|MCX):/i.test(fyersSymbol) && !fyersSymbol.includes(':')) {
            fyersSymbol = `${symbolInfo.exchange}:${fyersSymbol}`;
        }
        fyersSymbol = fyersSymbol.replace(/^(?:(?:NSE|BSE|MCX):)+(?=(?:NSE|BSE|MCX):)/i, '');
        
        if (!window._tvSubscribers) window._tvSubscribers = new Map();
        
        const resStr = String(resolution || ''), resUp = resStr.toUpperCase().trim();
        const isDWM = resUp.includes('D') || resUp.includes('W') || resUp.includes('M') || resolutionToSuffix(resolution) === 'D';
        const isDailyBar = isDWM && !resUp.includes('W') && !resUp.includes('M');
        const tfMs = (resUp === 'D' || resUp === '1D') ? 86400000
            : (resUp === 'W' || resUp === '1W') ? 7 * 86400000
            : (resUp === 'M' || resUp === '1M') ? 30 * 86400000
            : (resUp.endsWith('S') ? Math.max(1, parseInt(resUp, 10) || 1) * 1000 : ((parseInt(resUp, 10) || 5) * 60000));
        const fyersDispatcher = createAdaptiveRealtimeDispatcher(onRealtimeCallback);
        let prevVolToday = null, prevVolDay = '';

        const cb = (tick) => {
            const cacheKey = `${fyersSymbol}_${resolution}`;
            if (window.DatasetTimingManager?.isBarAllowed && !window.DatasetTimingManager.isBarAllowed(tick.time, resolution, symbolInfo)) return;
            const rawMs = Number(tick.time) || Date.now();
            if (!window._tvLastBar) window._tvLastBar = {};
            let lastBar = window._tvLastBar[cacheKey];

            let barTime;
            if (isDWM) {
                if (lastBar && !isDailyBar && rawMs >= lastBar.time && rawMs < (lastBar.time + tfMs)) {
                    barTime = lastBar.time;
                } else {
                    const d = new Date(rawMs);
                    d.setUTCHours(0, 0, 0, 0);
                    barTime = d.getTime();
                }
            } else if (lastBar && rawMs >= lastBar.time && (rawMs - lastBar.time) < 21600000) {
                barTime = lastBar.time + Math.floor((rawMs - lastBar.time) / tfMs) * tfMs;
            } else {
                const istMs = rawMs + 19800000;
                const anc = Math.floor(istMs / 86400000) * 86400000 + (symbolInfo.exchange === 'MCX' ? 32400000 : 33300000);
                barTime = tfMs >= 3600000 ? (anc + Math.floor(Math.max(0, istMs - anc) / tfMs) * tfMs - 19800000) : (Math.floor(rawMs / tfMs) * tfMs);
            }

            // Intraday vol = delta(vol_traded_today) to match /data/history
            const vT = Number(tick.volume || 0), ltq = Number(tick.lastTradedQty || 0);
            const cDay = new Date(rawMs + 19800000).toISOString().slice(0, 10);
            let vD = 0;
            if (vT > 0) {
                vD = (prevVolToday === null) ? (!lastBar ? (ltq > 0 ? ltq : vT) : 0) : ((cDay !== prevVolDay || vT < prevVolToday) ? vT : (vT - prevVolToday));
                prevVolToday = vT; prevVolDay = cDay;
            } else if (ltq > 0) vD = ltq;

            const px = tick.close;
            let isNewBar = false;
            if (!lastBar) {
                lastBar = { time: barTime, open: px, high: px, low: px, close: px, volume: isDailyBar ? vT : vD };
                window._tvLastBar[cacheKey] = lastBar;
                pruneLastBarMap(cacheKey);
                fyersDispatcher.dispatch(lastBar, true);
                return;
            }
            isNewBar = barTime > lastBar.time;
            if (isNewBar) {
                window.BarLimitManager?.onLiveBarAdded?.(`${(symbolInfo.ticker || symbolInfo.name || '').replace(/[^A-Za-z0-9_]/g, '')}_${resolution}`);
                lastBar = { time: barTime, open: px, high: px, low: px, close: px, volume: isDailyBar ? vT : vD };
                window._tvLastBar[cacheKey] = lastBar;
            } else {
                const pO = lastBar.open, pH = lastBar.high, pL = lastBar.low, pC = lastBar.close, pV = lastBar.volume;
                if (isDWM) {
                    lastBar.open = tick.open || pO;
                    lastBar.high = Math.max(pH, tick.high || px);
                    lastBar.low = Math.min(pL, tick.low || px);
                } else {
                    lastBar.high = Math.max(pH, px);
                    lastBar.low = Math.min(pL, px);
                }
                lastBar.close = px;
                lastBar.volume = isDailyBar ? (vT > 0 ? Math.max(Number(pV || 0), vT) : Number(pV || 0)) : (Number(pV || 0) + vD);
                if (pO === lastBar.open && pH === lastBar.high && pL === lastBar.low && pC === lastBar.close && pV === lastBar.volume) return;
            }
            if (_isCut(symbolInfo)) return;
            const fPx = px || lastBar.close;
            syncGlobalLivePrice(symbolInfo, fyersSymbol, fPx, tick.bid, tick.ask);
            window.TradeUIInstance?.onLivePriceUpdate?.(fPx, fyersSymbol, tick.bid, tick.ask, { dailyOpen: tick.daily_open, dailyChange: tick.change });
            window.WatchlistUI?.onLivePrice?.(fyersSymbol, fPx, tick.daily_open || null, tick.change !== undefined ? tick.change : null);
            fyersDispatcher.dispatch(lastBar, isNewBar);
        };

        cb._cleanup = () => fyersDispatcher.cleanup();
        window._tvSubscribers.set(subscriberUID, { symbol: fyersSymbol, cb });
        window.FyersAPI.subscribe(fyersSymbol, cb, onResetCacheNeededCallback);
    },

    unsubscribeBars: (subscriberUID) => {
        DFLog.info('unsubscribeBars', `UID: ${subscriberUID}`);
        if (window._tvResetCacheUid === subscriberUID) {
            window._tvResetCache = null;
            window._tvResetCacheUid = null;
        }
        window.TVBarReplayBridge?.onUnsubscribe?.(subscriberUID);
        if (window._mt5Subscribers && window._mt5Subscribers.has(subscriberUID)) {
            const sub = window._mt5Subscribers.get(subscriberUID);
            const cb = (sub && sub.cb) ? sub.cb : sub;
            if (cb && typeof cb._cleanup === 'function') {
                cb._cleanup();
            }
            if (window.MT5API && cb) {
                window.MT5API.unsubscribeQuotes(cb);
            }
            window._mt5Subscribers.delete(subscriberUID);
            if (window._mt5ResetCallbacks) {
                window._mt5ResetCallbacks.delete(subscriberUID);
            }
            return;
        }
        if (window._tvSubscribers && window._tvSubscribers.has(subscriberUID)) {
            const sub = window._tvSubscribers.get(subscriberUID);
            if (sub && sub.cb && typeof sub.cb._cleanup === 'function') {
                sub.cb._cleanup();
            }
            if (window.FyersAPI && sub) window.FyersAPI.unsubscribe(sub.symbol, sub.cb);
            window._tvSubscribers.delete(subscriberUID);
        }
    },
    getQuotes:(s,c)=>window.TVBidAskQuotes?TVBidAskQuotes.getQuotes(s,c):(window._tvBaQ=window._tvBaQ||[]).push(['g',s,c]),
    subscribeQuotes:(s,f,c,g)=>window.TVBidAskQuotes?TVBidAskQuotes.subscribeQuotes(s,f,c,g):(window._tvBaQ=window._tvBaQ||[]).push(['s',s,f,c,g]),
    unsubscribeQuotes:(g)=>window.TVBidAskQuotes?TVBidAskQuotes.unsubscribeQuotes(g):(window._tvBaQ=window._tvBaQ||[]).push(['u',g])
};
window.Datafeed = Datafeed;

let tvReloadTimer=null;
window.addEventListener('hf_expiry_updated',()=>{if(tvReloadTimer)clearTimeout(tvReloadTimer);tvReloadTimer=setTimeout(()=>{if(window.FyersAPI?.subscribers)window.FyersAPI.subscribers.forEach(ss=>ss.forEach(x=>x.resetCb?.()));},2000);});
