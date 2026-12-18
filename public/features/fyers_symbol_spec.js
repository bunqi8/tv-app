/**
 * FYERS Symbol Specifications (minLotSize, qtyMultiplier, tickSize, qtyFreeze)
 * ---------------------------------------------------------------------------
 * Official FYERS API v3 exposes symbol specs (equivalent to MT5 symbol_info)
 * via public, CORS-enabled, unauthenticated sym_details files:
 *   - https://public.fyers.in/sym_details/MCX_COM_sym_master.json
 *   - https://public.fyers.in/sym_details/NSE_FO.csv
 *   - https://public.fyers.in/sym_details/BSE_FO.csv
 *   - https://public.fyers.in/sym_details/NSE_CM.csv
 *   - https://public.fyers.in/sym_details/BSE_CM.csv
 *   - https://public.fyers.in/sym_details/NSE_CD.csv
 *
 * Loads strictly per-segment on demand (never on initial boot), caches compact
 * tuples in IndexedDB (fyers_sym_master_v1, 12h TTL), and exposes
 * FyersAPI.getSymbolSpec(sym) / FyersAPI.ensureSymbolSpec(sym).
 */
(function (global) {
    'use strict';

    const DB_NAME = 'fyers_sym_master_v1';
    const STORE_NAME = 'segments';
    const SEG_TTL_MS = 12 * 60 * 60 * 1000;
    const MAX_MEM_SPECS = 800;

    const SEGMENT_URLS = {
        MCX_COM: { url: 'https://public.fyers.in/sym_details/MCX_COM_sym_master.json', kind: 'mcx_json' },
        NSE_FO: { url: 'https://public.fyers.in/sym_details/NSE_FO.csv', kind: 'csv' },
        BSE_FO: { url: 'https://public.fyers.in/sym_details/BSE_FO.csv', kind: 'csv' },
        NSE_CM: { url: 'https://public.fyers.in/sym_details/NSE_CM.csv', kind: 'csv' },
        BSE_CM: { url: 'https://public.fyers.in/sym_details/BSE_CM.csv', kind: 'csv' },
        NSE_CD: { url: 'https://public.fyers.in/sym_details/NSE_CD.csv', kind: 'csv' }
    };

    const _specCache = new Map();
    const _loadedSegments = new Set();
    const _inFlightSegments = new Map();
    let _dbPromise = null;

    function openDb() {
        if (typeof indexedDB === 'undefined') return Promise.resolve(null);
        if (_dbPromise) return _dbPromise;
        _dbPromise = new Promise((resolve) => {
            try {
                const req = indexedDB.open(DB_NAME, 1);
                req.onupgradeneeded = (e) => {
                    const db = e.target.result;
                    if (!db.objectStoreNames.contains(STORE_NAME)) {
                        db.createObjectStore(STORE_NAME, { keyPath: 'segKey' });
                    }
                };
                req.onsuccess = (e) => resolve(e.target.result);
                req.onerror = () => resolve(null);
            } catch (_) {
                resolve(null);
            }
        });
        return _dbPromise;
    }

    async function idbGetSeg(segKey) {
        const db = await openDb();
        if (!db) return null;
        return new Promise((resolve) => {
            try {
                const tx = db.transaction(STORE_NAME, 'readonly');
                const req = tx.objectStore(STORE_NAME).get(segKey);
                req.onsuccess = () => resolve(req.result || null);
                req.onerror = () => resolve(null);
            } catch (_) {
                resolve(null);
            }
        });
    }

    async function idbPutSeg(record) {
        const db = await openDb();
        if (!db || !record) return false;
        return new Promise((resolve) => {
            try {
                const tx = db.transaction(STORE_NAME, 'readwrite');
                const req = tx.objectStore(STORE_NAME).put(record);
                req.onsuccess = () => resolve(true);
                req.onerror = () => resolve(false);
            } catch (_) {
                resolve(false);
            }
        });
    }

    function setMemSpec(sym, spec) {
        if (!sym || !spec) return;
        const k = String(sym).toUpperCase().trim();
        if (_specCache.size >= MAX_MEM_SPECS && !_specCache.has(k)) {
            const firstKey = _specCache.keys().next().value;
            if (firstKey) _specCache.delete(firstKey);
        }
        _specCache.set(k, spec);
    }

    function buildNormalizedSpec(sym, raw = {}) {
        const tickSize = Number(raw.tick_size ?? raw.tickSize ?? 0.05) || 0.05;
        const minLot = Math.max(1, Number(raw.min_lot ?? raw.minLotSize ?? 1) || 1);
        const qtyMult = Math.max(1, Number(raw.qty_multiplier ?? raw.qtyMultiplier ?? raw.qtyMulti_com ?? 1) || 1);
        const tickStr = tickSize.toString();
        const digits = tickStr.includes('.') ? Math.min(6, tickStr.split('.')[1].length) : 2;
        return {
            symbol: String(sym || raw.symbol || '').toUpperCase().trim(),
            min_lot: minLot,
            lot_step: minLot,
            qty_multiplier: qtyMult,
            tick_size: tickSize,
            point: tickSize,
            digits,
            qty_freeze: Number(raw.qty_freeze ?? raw.qtyFreeze ?? 0) || 0,
            contract_size: qtyMult > 1 ? qtyMult : minLot,
            exchange: String(sym || '').includes(':') ? String(sym).split(':')[0].toUpperCase() : (raw.exchange || 'NSE'),
            source: raw.source || 'fyers_sym_master'
        };
    }

    function classifySegmentForSymbol(symbol) {
        const u = String(symbol || '').toUpperCase().trim();
        if (!u) return '';
        if (u.startsWith('MCX:')) return 'MCX_COM';
        const isBse = u.startsWith('BSE:');
        const bare = u.includes(':') ? u.split(':').pop() : u;
        if (/^(USD|EUR|GBP|JPY)INR/.test(bare)) return 'NSE_CD';
        if (/(CE|PE|FUT)$/.test(bare)) return isBse ? 'BSE_FO' : 'NSE_FO';
        return isBse ? 'BSE_CM' : 'NSE_CM';
    }

    function getFallbackSpec(symbol, positions = null) {
        const sym = String(symbol || '').toUpperCase().trim();
        if (!sym) return null;
        const R = global.TVFyersHistoryReconcile;
        const qtyMult = R ? R.getFyersContractMultiplier(sym, positions) : 1;
        const isMcx = sym.startsWith('MCX:') || qtyMult > 1;
        return buildNormalizedSpec(sym, {
            min_lot: 1,
            qty_multiplier: qtyMult,
            tick_size: isMcx ? 0.05 : 0.05,
            source: qtyMult > 1 ? 'fyers_mcx_builtin' : 'fyers_default'
        });
    }

    function parseCompactCsvToMap(csvText) {
        const mapObj = {};
        const lines = String(csvText || '').split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            if (!line) continue;
            const cols = line.split(',');
            if (cols.length < 11) continue;
            const sym = String(cols[9] || '').toUpperCase().trim();
            if (!sym) continue;
            const minLot = Math.max(1, Number(cols[3] || 1) || 1);
            const tickSz = Number(cols[4] || 0.05) || 0.05;
            mapObj[sym] = [minLot, 1, tickSz, 0];
        }
        return mapObj;
    }

    function parseMcxJsonToMap(jsonObj) {
        const mapObj = {};
        if (!jsonObj || typeof jsonObj !== 'object') return mapObj;
        for (const [k, v] of Object.entries(jsonObj)) {
            if (!v || typeof v !== 'object') continue;
            const sym = String(v.symTicker || k || '').toUpperCase().trim();
            if (!sym) continue;
            const minLot = Math.max(1, Number(v.minLotSize || 1) || 1);
            const qtyMult = Math.max(1, Number(v.qtyMultiplier || 1) || 1);
            const tickSz = Number(v.tickSize || 0.05) || 0.05;
            const freeze = Number(v.qtyFreeze || 0) || 0;
            mapObj[sym] = [minLot, qtyMult, tickSz, freeze];
        }
        return mapObj;
    }

    async function loadSegment(segKey, force = false) {
        const cfg = SEGMENT_URLS[segKey];
        if (!cfg) return null;
        if (!force && _loadedSegments.has(segKey)) return true;
        if (_inFlightSegments.has(segKey)) return await _inFlightSegments.get(segKey);

        const job = (async () => {
            try {
                if (!force) {
                    const cached = await idbGetSeg(segKey);
                    if (cached && cached.entries && cached.savedAt && (Date.now() - Number(cached.savedAt)) < SEG_TTL_MS) {
                        for (const [sym, arr] of Object.entries(cached.entries)) {
                            setMemSpec(sym, buildNormalizedSpec(sym, {
                                min_lot: arr[0],
                                qty_multiplier: arr[1],
                                tick_size: arr[2],
                                qty_freeze: arr[3],
                                source: 'fyers_idb_sym_master'
                            }));
                        }
                        _loadedSegments.add(segKey);
                        return true;
                    }
                }
                const res = await fetch(cfg.url, { signal: AbortSignal.timeout(15000) });
                if (!res.ok) return false;
                let entries = {};
                if (cfg.kind === 'mcx_json') {
                    const j = await res.json();
                    entries = parseMcxJsonToMap(j);
                } else {
                    const txt = await res.text();
                    entries = parseCompactCsvToMap(txt);
                }
                const count = Object.keys(entries).length;
                if (count > 0) {
                    for (const [sym, arr] of Object.entries(entries)) {
                        setMemSpec(sym, buildNormalizedSpec(sym, {
                            min_lot: arr[0],
                            qty_multiplier: arr[1],
                            tick_size: arr[2],
                            qty_freeze: arr[3],
                            source: 'fyers_live_sym_master'
                        }));
                    }
                    _loadedSegments.add(segKey);
                    await idbPutSeg({ segKey, savedAt: Date.now(), count, entries });
                    return true;
                }
                return false;
            } catch (_) {
                return false;
            } finally {
                _inFlightSegments.delete(segKey);
            }
        })();

        _inFlightSegments.set(segKey, job);
        return await job;
    }

    function getCachedOnly(symbol) {
        const sym = String(symbol || '').toUpperCase().trim();
        if (!sym) return null;
        return _specCache.get(sym) || _specCache.get(`NSE:${sym}`) || _specCache.get(`MCX:${sym}`) || null;
    }

    function getSymbolSpec(symbol, positions = null) {
        const cached = getCachedOnly(symbol);
        if (cached) return cached;
        return getFallbackSpec(symbol, positions);
    }

    async function ensureSymbolSpec(symbol, positions = null) {
        const cached = getCachedOnly(symbol);
        if (cached) return cached;
        const seg = classifySegmentForSymbol(symbol);
        if (seg) await loadSegment(seg);
        return getSymbolSpec(symbol, positions);
    }

    function bindToFyersApi() {
        if (!global.FyersAPI) return;
        global.FyersAPI.getSymbolSpec = (sym, pos) => getSymbolSpec(sym, pos);
        global.FyersAPI.ensureSymbolSpec = (sym, pos) => ensureSymbolSpec(sym, pos);
    }

    bindToFyersApi();

    global.FyersSymbolSpec = {
        SEGMENT_URLS,
        classifySegmentForSymbol,
        getCachedOnly,
        getSymbolSpec,
        ensureSymbolSpec,
        loadSegment,
        parseCompactCsvToMap,
        parseMcxJsonToMap,
        bindToFyersApi
    };
})(typeof window !== 'undefined' ? window : globalThis);
