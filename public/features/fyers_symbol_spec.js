/**
 * FYERS Symbol Specifications (indus/data/v1/multiSymbols + sym_details + IDB Cache)
 * ---------------------------------------------------------------------------
 * Resolves full per-symbol contract specs (lot_size, qty_mul, tick_size, minmov,
 * price_scale, vol_freeze_qty, circuits, session, expiry) using:
 *   1. Authenticated FYERS WebUI endpoint (batched multi-symbol lookup, no Bearer prefix):
 *        GET https://api-t1.fyers.in/indus/data/v1/multiSymbols?symbol=SYM1,SYM2,...
 *      Updates local IndexedDB ('fyers_sym_master_v1' / 'symbols') whenever online.
 *   2. Offline / API-unavailable fallback:
 *        Previously persisted IndexedDB 'symbols' cache -> public CORS sym_details
 *        (MCX_COM_sym_master.json / NSE_FO.csv / BSE_FO.csv / NSE_CM.csv) -> built-in MCX defaults.
 */
(function (global) {
    'use strict';

    const DB_NAME = 'fyers_sym_master_v1';
    const DB_VERSION = 2;
    const SYM_STORE = 'symbols';
    const SEG_STORE = 'segments';
    const SYM_TTL_MS = 24 * 60 * 60 * 1000;
    const SEG_TTL_MS = 24 * 60 * 60 * 1000;

    function getIstDateKey(tsMs = Date.now()) {
        const ms = Number(tsMs);
        if (!Number.isFinite(ms) || ms <= 0) return '';
        try {
            if (typeof Intl !== 'undefined' && typeof Intl.DateTimeFormat === 'function') {
                return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
            }
        } catch (_) {}
        return new Date(ms + 19800000).toISOString().slice(0, 10);
    }
    const MAX_MEM_SPECS = 800;
    const MULTI_URL = 'https://api-t1.fyers.in/indus/data/v1/multiSymbols';

    const SEGMENT_URLS = {
        MCX_COM: { url: 'https://public.fyers.in/sym_details/MCX_COM_sym_master.json', kind: 'sym_master_json' },
        NSE_FO: { url: 'https://public.fyers.in/sym_details/NSE_FO_sym_master.json', kind: 'sym_master_json', fallbackUrl: 'https://public.fyers.in/sym_details/NSE_FO.csv' },
        BSE_FO: { url: 'https://public.fyers.in/sym_details/BSE_FO_sym_master.json', kind: 'sym_master_json', fallbackUrl: 'https://public.fyers.in/sym_details/BSE_FO.csv' },
        NSE_CM: { url: 'https://public.fyers.in/sym_details/NSE_CM_sym_master.json', kind: 'sym_master_json', fallbackUrl: 'https://public.fyers.in/sym_details/NSE_CM.csv' },
        BSE_CM: { url: 'https://public.fyers.in/sym_details/BSE_CM_sym_master.json', kind: 'sym_master_json', fallbackUrl: 'https://public.fyers.in/sym_details/BSE_CM.csv' },
        NSE_CD: { url: 'https://public.fyers.in/sym_details/NSE_CD_sym_master.json', kind: 'sym_master_json', fallbackUrl: 'https://public.fyers.in/sym_details/NSE_CD.csv' }
    };

    const _specCache = new Map();
    const _loadedSegments = new Set();
    const _inFlightSegments = new Map();
    const _inFlightSymbols = new Map();
    const _attemptedToday = new Set();
    let _indusCorsBlockedUntil = 0;
    let _dbPromise = null;
    let _idbHydrated = false;
    let _idbHydratePromise = null;

    function openDb() {
        if (typeof indexedDB === 'undefined') return Promise.resolve(null);
        if (_dbPromise) return _dbPromise;
        _dbPromise = new Promise((resolve) => {
            try {
                const req = indexedDB.open(DB_NAME, DB_VERSION);
                req.onupgradeneeded = (e) => {
                    const db = e.target.result;
                    if (!db.objectStoreNames.contains(SEG_STORE)) db.createObjectStore(SEG_STORE, { keyPath: 'segKey' });
                    if (!db.objectStoreNames.contains(SYM_STORE)) db.createObjectStore(SYM_STORE, { keyPath: 'symbol' });
                };
                req.onsuccess = (e) => resolve(e.target.result);
                req.onerror = () => resolve(null);
            } catch (_) { resolve(null); }
        });
        return _dbPromise;
    }

    async function idbGet(storeName, key) {
        const db = await openDb();
        if (!db) return null;
        return new Promise((resolve) => {
            try {
                const tx = db.transaction(storeName, 'readonly');
                const req = tx.objectStore(storeName).get(key);
                req.onsuccess = () => resolve(req.result || null);
                req.onerror = () => resolve(null);
            } catch (_) { resolve(null); }
        });
    }

    async function idbPut(storeName, record) {
        const db = await openDb();
        if (!db || !record) return false;
        return new Promise((resolve) => {
            try {
                const tx = db.transaction(storeName, 'readwrite');
                const req = tx.objectStore(storeName).put(record);
                req.onsuccess = () => resolve(true);
                req.onerror = () => resolve(false);
            } catch (_) { resolve(false); }
        });
    }

    async function hydrateSymbolsFromIdb() {
        if (_idbHydrated) return true;
        if (_idbHydratePromise) return await _idbHydratePromise;
        _idbHydratePromise = (async () => {
            const db = await openDb();
            if (!db) { _idbHydrated = true; return false; }
            try {
                const rows = await new Promise((resolve) => {
                    const tx = db.transaction(SYM_STORE, 'readonly');
                    const req = tx.objectStore(SYM_STORE).getAll();
                    req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
                    req.onerror = () => resolve([]);
                });
                let loaded = 0;
                for (let i = 0; i < rows.length && i < MAX_MEM_SPECS; i++) {
                    const r = rows[i];
                    if (r && r.symbol) { setMemSpec(r.symbol, buildNormalizedSpec(r.symbol, r)); loaded++; }
                }
                _idbHydrated = true;
                if (loaded > 0 && typeof global.dispatchEvent === 'function' && typeof global.CustomEvent === 'function') {
                    global.dispatchEvent(new global.CustomEvent('fyers_symbol_specs_updated', { detail: { count: loaded, source: 'idb' } }));
                }
                return loaded > 0;
            } catch (_) { _idbHydrated = true; return false; }
        })();
        return await _idbHydratePromise;
    }

    function setMemSpec(sym, spec) {
        if (!sym || !spec) return;
        const k = String(sym).toUpperCase().trim();
        const prev = _specCache.get(k);
        if (prev && prev.source === 'fyers_indus_multiSymbols' && spec.source !== 'fyers_indus_multiSymbols') return;
        if (_specCache.size >= MAX_MEM_SPECS && !_specCache.has(k)) {
            const firstKey = _specCache.keys().next().value;
            if (firstKey) _specCache.delete(firstKey);
        }
        _specCache.set(k, spec);
    }

    function buildNormalizedSpec(sym, raw = {}) {
        const tickSize = Number(raw.tick_size ?? raw.tickSize ?? 0.05) || 0.05;
        const rawLotRaw = raw.raw_lot_size ?? raw.lot_size ?? raw.min_lot ?? raw.minLotSize;
        const rawLotSize = (rawLotRaw === 0 || rawLotRaw === '0') ? 0 : (Number(rawLotRaw) || 1);
        const instType = Number(raw.instrument_type ?? raw.exInstType ?? 0) || 0;
        const minLot = Math.max(1, Number(raw.min_lot ?? (rawLotSize > 0 ? rawLotSize : 1)) || 1);
        const qtyMult = Math.max(1, Number(raw.qty_multiplier ?? raw.qty_mul ?? raw.qtyMultiplier ?? raw.qtyMulti_com ?? 1) || 1);
        const tickStr = tickSize.toString();
        const digits = tickStr.includes('.') ? Math.min(6, tickStr.split('.')[1].length) : 2;
        const fullSym = String(raw.symbol || sym || '').toUpperCase().trim();
        const isSpotIndex = Boolean(raw.is_spot_index ?? (rawLotSize === 0 && (instType === 10 || fullSym.endsWith('-INDEX'))));
        return {
            symbol: fullSym,
            raw_lot_size: rawLotSize,
            instrument_type: instType,
            is_spot_index: isSpotIndex,
            min_lot: minLot,
            lot_step: minLot,
            lot_size: rawLotSize === 0 ? 0 : minLot,
            qty_multiplier: qtyMult,
            qty_mul: qtyMult,
            tick_size: tickSize,
            point: tickSize,
            minmov: Number(raw.minmov || 0) || Math.round(tickSize * (Number(raw.price_scale || 100) || 100)),
            price_scale: Number(raw.price_scale || 100) || 100,
            digits,
            qty_freeze: Number(raw.vol_freeze_qty ?? raw.qty_freeze ?? raw.qtyFreeze ?? 0) || 0,
            vol_freeze_qty: Number(raw.vol_freeze_qty ?? raw.qty_freeze ?? raw.qtyFreeze ?? 0) || 0,
            upper_circuit: Number(raw.upper_circuit ?? raw.upperPrice ?? 0) || 0,
            lower_circuit: Number(raw.lower_circuit ?? raw.lowerPrice ?? 0) || 0,
            contract_size: qtyMult > 1 ? qtyMult : minLot,
            exchange: String(raw.exchange || (fullSym.includes(':') ? fullSym.split(':')[0] : 'NSE')).toUpperCase(),
            segment: Number(raw.segment || 0) || 0,
            segment_name: String(raw.segment_name || ''),
            description: String(raw.description || ''),
            short_name: String(raw.short_name || ''),
            show_name: String(raw.show_name || ''),
            display_format_mob: String(raw.display_format_mob || ''),
            fy_token: String(raw.fy_token || raw.fyToken || ''),
            ex_token: raw.ex_token ?? raw.exToken ?? null,
            expiry_date: String(raw.expiry_date || raw.expiryDate || ''),
            expiry_session: String(raw.expiry_session || ''),
            session: String(raw.session || ''),
            sessionV2: String(raw.sessionV2 || ''),
            allow_pre_open: Boolean(raw.allow_pre_open),
            indicative_price: Number(raw.indicative_price || 0) || 0,
            oi: Number(raw.oi || 0) || 0,
            volume: Number(raw.volume || 0) || 0,
            open: Number(raw.open || 0) || 0,
            high: Number(raw.high || 0) || 0,
            low: Number(raw.low || 0) || 0,
            close: Number(raw.close || 0) || 0,
            icon: String(raw.icon || ''),
            asm_gsm_val: String(raw.asm_gsm_val || ''),
            cautionary_msg: String(raw.cautionary_msg || ''),
            has_futures: Boolean(raw.has_futures),
            has_options: Boolean(raw.has_options),
            opt_chain_avail: Number(raw.opt_chain_avail || 0) || 0,
            underlying_is_future: Boolean(raw.underlying_is_future),
            mcx_unit: String(raw.mcx_unit || ''),
            underlying_symbol: String(raw.underlying_symbol || ''),
            underlying_ticker: String(raw.underlying_ticker || ''),
            option_type: String(raw.option_type || ''),
            strike_price: raw.strike_price != null ? Number(raw.strike_price) : null,
            leverage: Number(raw.leverage || 1) || 1,
            mtf_margin: Number(raw.mtf_margin || 0) || 0,
            mpp_flag: Boolean(raw.mpp_flag),
            mpp_limit: (raw.mpp_limit && typeof raw.mpp_limit === 'object') ? raw.mpp_limit : null,
            smart_order_allowed: Array.isArray(raw.smart_order_allowed) ? raw.smart_order_allowed : [],
            updatedAt: Number(raw.updatedAt || Date.now()),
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
        const isSpot = sym.endsWith('-INDEX');
        return buildNormalizedSpec(sym, {
            raw_lot_size: isSpot ? 0 : 1,
            instrument_type: isSpot ? 10 : 0,
            is_spot_index: isSpot,
            has_futures: isSpot,
            has_options: isSpot,
            session: isSpot ? '0915-1540' : '',
            min_lot: 1,
            qty_multiplier: qtyMult,
            tick_size: 0.05,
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

    const _badSpecUntil = new Map();
    function normalizeQuerySymbol(symbol) {
        let s = String(symbol || '').toUpperCase().trim();
        if (!s) return '';
        s = s.replace(/^(?:FYERS|PAPER):/i, '');
        if (/^(?:NSE:)?BANKNIFTY-INDEX$/i.test(s)) return 'NSE:NIFTYBANK-INDEX';
        if (s.includes(':')) return s;
        if (s.includes('SENSEX') || s.includes('BANKEX')) return `BSE:${s}`;
        if (/(CRUDEOIL|GOLDM|SILVERM|NATURALGAS)/.test(s)) return `MCX:${s}`;
        return `NSE:${s}`;
    }

    function resolveIndusRelayUrl() {
        let raw = global.TV_FYERS_INDUS_PROXY || '';
        if (!raw) {
            try { raw = (typeof localStorage !== 'undefined' && localStorage.getItem('tv_fyers_cors_proxy_url')) || ''; } catch (_) {}
        }
        const s = String(raw || '').trim().replace(/\/+$/, '');
        return /^(?:https:\/\/|http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?)/i.test(s) ? s : '';
    }

    let _bridgeRelayCooldownUntil = 0;
    let _bridgeRelayFailedUrl = '';

    function noteBridgeRelayFail(tr) {
        _bridgeRelayFailedUrl = (tr && tr.cleanUrl) || '';
        _bridgeRelayCooldownUntil = Date.now() + 30000;
    }

    function resolveBridgeRelay() {
        const mt5 = global.MT5API;
        if (!mt5) return null;
        const ep = (typeof mt5.getActiveEndpoint === 'function' ? mt5.getActiveEndpoint() : null)
            || (Array.isArray(mt5.endpoints) ? mt5.endpoints.find((e) => e && e.enabled && e.status === 'online' && e.status !== 'unauthorized' && !(mt5._isPlaceholderEndpointUrl && mt5._isPlaceholderEndpointUrl(e.url))) : null);
        if (!ep || ep.status !== 'online' || !ep.url) return null;
        const clean = String(ep.url).trim().replace(/\/+$/, '');
        if (!/^(?:https:\/\/|http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?)/i.test(clean)) return null;
        if (Date.now() < _bridgeRelayCooldownUntil && clean === _bridgeRelayFailedUrl) return null;
        const epApiKey = (typeof mt5._getCleanSecret === 'function' ? mt5._getCleanSecret(ep.apiKey || '') : String(ep.apiKey || '').trim());
        const hdrs = typeof mt5.getReqHeaders === 'function' ? { ...mt5.getReqHeaders(ep) } : {};
        if (!hdrs['X-Bridge-Key'] && /^Bearer\s+/i.test(hdrs.Authorization || '')) hdrs['X-Bridge-Key'] = hdrs.Authorization.replace(/^Bearer\s+/i, '').trim();
        delete hdrs.Authorization;
        delete hdrs['Content-Type'];
        return { kind: 'bridge', cleanUrl: clean, base: `${clean}/api/fyers-relay`, headers: hdrs, epApiKey, mt5Api: mt5 };
    }

    function resolveSpecTransports() {
        const list = [];
        const br = resolveBridgeRelay();
        if (br) list.push(br);
        const relay = resolveIndusRelayUrl();
        if (relay && Date.now() >= _indusCorsBlockedUntil) {
            let relayKey = '';
            try { relayKey = typeof localStorage !== 'undefined' ? String(localStorage.getItem('tv_fyers_cors_relay_key') || '').trim() : ''; } catch (_) {}
            list.push({ kind: 'worker', base: relay, headers: relayKey ? { 'X-Relay-Key': relayKey } : {} });
        }
        const h = String(global.location?.hostname || '').toLowerCase().trim();
        const isThirdParty = Boolean(h && !h.endsWith('.fyers.in'));
        let extOn = false;
        try { extOn = typeof localStorage !== 'undefined' && localStorage.getItem('tv_fyers_cors_ext_enabled') === '1'; } catch (_) {}
        if ((!isThirdParty || extOn) && Date.now() >= _indusCorsBlockedUntil) {
            list.push({ kind: 'direct', base: '', headers: {} });
        }
        return list;
    }

    function canUseIndusDirect() {
        return resolveSpecTransports().length > 0;
    }

    function parseMcxJsonToMap(jsonObj) {
        const mapObj = {};
        if (!jsonObj || typeof jsonObj !== 'object') return mapObj;
        for (const [k, v] of Object.entries(jsonObj)) {
            if (!v || typeof v !== 'object') continue;
            const sym = String(v.symTicker || k || '').toUpperCase().trim();
            if (!sym) continue;
            const rawLot = v.minLotSize === 0 || v.exInstType === 10 ? 0 : Math.max(1, Number(v.minLotSize || 1) || 1);
            mapObj[sym] = [
                rawLot,
                Math.max(1, Number(v.qtyMultiplier || 1) || 1),
                Number(v.tickSize || 0.05) || 0.05,
                Number(v.qtyFreeze || 0) || 0,
                Number(v.lowerPrice || 0) || 0,
                Number(v.upperPrice || 0) || 0,
                String(v.symbolDetails || v.symDetails || v.symbolDesc || ''),
                String(v.tradingSession || ''),
                Number(v.exInstType || 0) || 0,
                String(v.expiryDate || ''),
                Number(v.previousOi || 0) || 0,
                String(v.asmGsmVal || ''),
                String(v.cautionary_msg || '')
            ];
        }
        return mapObj;
    }

    async function getWebuiToken() {
        const api = global.FyersAPI;
        if (!api || typeof api.getActiveAccount !== 'function') return '';
        let acc = api.getActiveAccount();
        if (!acc && typeof api.getAccounts === 'function') {
            const list = api.getAccounts();
            acc = (Array.isArray(list) && list.find((a) => a && a.webuiAccessToken)) || null;
        }
        if (!acc || !acc.webuiAccessToken) return '';
        if (typeof api.getDecryptedAccount === 'function') {
            try { acc = await api.getDecryptedAccount(acc); } catch (_) {}
        } else if (typeof api.decryptSensitive === 'function' && String(acc.webuiAccessToken).startsWith('enc:v1:')) {
            try { acc = { ...acc, webuiAccessToken: await api.decryptSensitive(acc.webuiAccessToken) }; } catch (_) {}
        }
        return String((acc && acc.webuiAccessToken) || '').trim().replace(/^\./, '');
    }

    async function fetchMultiSymbolsFromApi(symbols = []) {
        if (!canUseIndusDirect()) return {};
        const nowTs = Date.now();
        const cleanList = Array.from(new Set((symbols || []).map(normalizeQuerySymbol).filter((s) => s && !((_badSpecUntil.get(s) || 0) > nowTs))));
        if (!cleanList.length) return {};
        let tok = await getWebuiToken();
        if (!tok) return {};

        const out = {};
        const chunkSize = 25;
        const buildBridgeHeaders = async (tr, tokenStr) => {
            if (tr && tr.mt5Api && typeof tr.mt5Api.encryptE2EPayload === 'function' && tr.epApiKey) {
                try {
                    const enc = await tr.mt5Api.encryptE2EPayload(JSON.stringify({ auth: tokenStr, ts: Date.now() }), tr.epApiKey);
                    if (enc) return { 'X-Fyers-Auth-E2E': enc };
                } catch (_) {}
            }
            return { 'X-Fyers-Auth': tokenStr };
        };
        const doFetch = async (tr, url, tokenStr) => {
            const authHdrs = tr.kind === 'bridge' ? await buildBridgeHeaders(tr, tokenStr) : { authorization: tokenStr };
            return fetch(url, {
                method: 'GET',
                credentials: 'omit',
                headers: { ...tr.headers, ...authHdrs },
                _tvFrSilent: true,
                signal: AbortSignal.timeout(8000)
            });
        };

        for (let i = 0; i < cleanList.length; i += chunkSize) {
            const batch = cleanList.slice(i, i + chunkSize);
            const q = encodeURIComponent(batch.join(','));
            for (const tr of resolveSpecTransports()) {
                const baseEndpoint = tr.base ? `${tr.base}/multiSymbols` : MULTI_URL;
                const url = `${baseEndpoint}?symbol=${q}`;
                try {
                    let res = await doFetch(tr, url, tok);
                    if (tr.kind === 'bridge' && (!res || res.status === 404 || res.status >= 500)) {
                        noteBridgeRelayFail(tr);
                        continue;
                    }
                    if (res && res.status === 401 && global.FyersAPI) {
                        let nextTok = '';
                        if (global.FyersIndusHistory && typeof global.FyersIndusHistory.resolveWebuiAuth === 'function') {
                            const rAuth = await global.FyersIndusHistory.resolveWebuiAuth(global.FyersAPI, true).catch(() => null);
                            if (rAuth && rAuth.rawWebui && rAuth.rawWebui !== tok) nextTok = rAuth.rawWebui;
                        } else if (typeof global.FyersAPI.refreshAccountToken === 'function') {
                            const act = global.FyersAPI.getActiveAccount && global.FyersAPI.getActiveAccount();
                            if (act && act.id && !(global.FyersAPI.isRefreshExpired && global.FyersAPI.isRefreshExpired(act))) {
                                const rf = await global.FyersAPI.refreshAccountToken(act.id, false).catch(() => null);
                                if (rf && rf.success) nextTok = await getWebuiToken();
                            }
                        }
                        if (nextTok) { tok = nextTok; res = await doFetch(tr, url, tok); }
                    }
                    if (!res || !res.ok) break;
                    const json = await res.json();
                    if (!json || json.s !== 'ok' || !Array.isArray(json.data)) break;
                    for (let idx = 0; idx < json.data.length; idx++) {
                        const item = json.data[idx];
                        if (!item || item.s !== 'ok' || !Array.isArray(item.value) || !item.value[0]) {
                            const badSym = batch[idx];
                            if (badSym && (Number(item?.code) === -300 || /valid symbol/i.test(String(item?.message || '')))) _badSpecUntil.set(badSym, Date.now() + 6 * 3600 * 1000);
                            continue;
                        }
                        const v = item.value[0];
                        const sym = String(v.symbol || '').toUpperCase().trim();
                        if (!sym) continue;
                        const norm = buildNormalizedSpec(sym, { ...v, updatedAt: Date.now(), source: 'fyers_indus_multiSymbols' });
                        setMemSpec(sym, norm);
                        if (sym === 'NSE:NIFTYBANK-INDEX') setMemSpec('NSE:BANKNIFTY-INDEX', norm);
                        out[sym] = norm;
                        await idbPut(SYM_STORE, norm);
                    }
                    break;
                } catch (err) {
                    if (tr.kind === 'bridge') { noteBridgeRelayFail(tr); continue; }
                    if (err && err.name === 'TypeError' && tr.kind === 'direct') { _indusCorsBlockedUntil = Date.now() + 60000; }
                    break;
                }
            }
        }
        if (Object.keys(out).length > 0 && typeof global.dispatchEvent === 'function' && typeof global.CustomEvent === 'function') {
            global.dispatchEvent(new global.CustomEvent('fyers_symbol_specs_updated', { detail: { symbols: Object.keys(out), source: 'multiSymbols' } }));
        }
        return out;
    }

    function specFromCompactArr(sym, arr, savedAt, source) {
        return buildNormalizedSpec(sym, {
            raw_lot_size: arr[0], min_lot: Math.max(1, arr[0] || 1), qty_multiplier: arr[1], tick_size: arr[2], qty_freeze: arr[3],
            lower_circuit: arr[4] || 0, upper_circuit: arr[5] || 0, description: arr[6] || '',
            session: arr[7] || '', instrument_type: arr[8] || 0, expiry_date: arr[9] || '',
            oi: arr[10] || 0, asm_gsm_val: arr[11] || '', cautionary_msg: arr[12] || '',
            updatedAt: savedAt, source
        });
    }

    async function loadSegment(segKey, force = false) {
        const cfg = SEGMENT_URLS[segKey];
        if (!cfg) return null;
        if (!force && _loadedSegments.has(segKey)) return true;
        if (_inFlightSegments.has(segKey)) return await _inFlightSegments.get(segKey);

        const job = (async () => {
            try {
                const todayKey = getIstDateKey(Date.now());
                if (!force) {
                    const cached = await idbGet(SEG_STORE, segKey);
                    if (cached && cached.entries && cached.savedAt && getIstDateKey(cached.savedAt) === todayKey) {
                        for (const [sym, arr] of Object.entries(cached.entries)) {
                            setMemSpec(sym, specFromCompactArr(sym, arr, cached.savedAt, 'fyers_idb_sym_master'));
                        }
                        _loadedSegments.add(segKey);
                        return true;
                    }
                }
                let res = await fetch(cfg.url, { _tvFrSilent: true, signal: AbortSignal.timeout(20000) }).catch(() => null);
                let usedCsv = false;
                if ((!res || !res.ok) && cfg.fallbackUrl) {
                    res = await fetch(cfg.fallbackUrl, { _tvFrSilent: true, signal: AbortSignal.timeout(15000) }).catch(() => null);
                    usedCsv = true;
                }
                if (!res || !res.ok) return false;
                const entries = (!usedCsv && (cfg.kind === 'mcx_json' || cfg.kind === 'sym_master_json'))
                    ? parseMcxJsonToMap(await res.json())
                    : parseCompactCsvToMap(await res.text());
                const count = Object.keys(entries).length;
                if (count > 0) {
                    const now = Date.now();
                    for (const [sym, arr] of Object.entries(entries)) {
                        setMemSpec(sym, specFromCompactArr(sym, arr, now, 'fyers_live_sym_master'));
                    }
                    _loadedSegments.add(segKey);
                    await idbPut(SEG_STORE, { segKey, savedAt: now, count, entries });
                    if (typeof global.dispatchEvent === 'function' && typeof global.CustomEvent === 'function') {
                        global.dispatchEvent(new global.CustomEvent('fyers_symbol_specs_updated', { detail: { segKey, count, source: 'sym_master' } }));
                    }
                    return true;
                }
                return false;
            } catch (_) { return false; } finally { _inFlightSegments.delete(segKey); }
        })();

        _inFlightSegments.set(segKey, job);
        return await job;
    }

    function getCachedOnly(symbol) {
        const sym = String(symbol || '').toUpperCase().trim();
        if (!sym) return null;
        return _specCache.get(sym) || _specCache.get(`NSE:${sym}`) || _specCache.get(`MCX:${sym}`) || _specCache.get(`BSE:${sym}`) || null;
    }

    function getSymbolSpec(symbol, positions = null) {
        const cached = getCachedOnly(symbol);
        if (cached) return cached;
        return getFallbackSpec(symbol, positions);
    }

    async function ensureMultiSymbolSpecs(symbols = [], positions = null, force = false) {
        await hydrateSymbolsFromIdb();
        const normalized = Array.from(new Set((symbols || []).map((s) => String(s || '').toUpperCase().trim()).filter(Boolean)));
        if (!normalized.length) return {};

        const result = {};
        const needApi = [];
        const todayIst = getIstDateKey(Date.now());
        for (const sym of normalized) {
            let cached = getCachedOnly(sym);
            if (!cached) {
                const row = await idbGet(SYM_STORE, sym) || await idbGet(SYM_STORE, normalizeQuerySymbol(sym));
                if (row && row.symbol) { cached = buildNormalizedSpec(sym, row); setMemSpec(sym, cached); }
            }
            const isFreshSource = cached && (cached.source === 'fyers_indus_multiSymbols' || cached.source === 'fyers_live_sym_master' || cached.source === 'fyers_idb_sym_master');
            const isFreshToday = Boolean(isFreshSource && cached.updatedAt && getIstDateKey(cached.updatedAt) === todayIst);
            const normSym = normalizeQuerySymbol(sym);
            const triedToday = _attemptedToday.has(`${normSym}@${todayIst}`);
            if (force || (!isFreshToday && !triedToday)) needApi.push(sym);
            if (cached) result[sym] = cached;
        }

        if (needApi.length > 0) {
            for (const s of needApi) _attemptedToday.add(`${normalizeQuerySymbol(s)}@${todayIst}`);
            const apiHits = await fetchMultiSymbolsFromApi(needApi);
            for (const [sym, spec] of Object.entries(apiHits)) result[sym] = spec;
            const stillMissing = needApi.filter((s) => !getCachedOnly(s));
            if (stillMissing.length > 0) {
                const segs = Array.from(new Set(stillMissing.map(classifySegmentForSymbol).filter(Boolean)));
                await Promise.all(segs.map((seg) => loadSegment(seg, force)));
            }
        }

        for (const sym of normalized) {
            if (!result[sym]) result[sym] = getSymbolSpec(sym, positions);
        }
        return result;
    }

    async function ensureSymbolSpec(symbol, positions = null, force = false) {
        const sym = String(symbol || '').toUpperCase().trim();
        if (!sym) return null;
        if (!force && _inFlightSymbols.has(sym)) return await _inFlightSymbols.get(sym);
        const job = (async () => {
            const map = await ensureMultiSymbolSpecs([sym], positions, force);
            return map[sym] || getSymbolSpec(sym, positions);
        })();
        _inFlightSymbols.set(sym, job);
        try { return await job; } finally { _inFlightSymbols.delete(sym); }
    }

    function bindToFyersApi() {
        if (!global.FyersAPI) return;
        global.FyersAPI.getSymbolSpec = (sym, pos) => getSymbolSpec(sym, pos);
        global.FyersAPI.ensureSymbolSpec = (sym, pos, force) => ensureSymbolSpec(sym, pos, force);
        global.FyersAPI.ensureMultiSymbolSpecs = (syms, pos, force) => ensureMultiSymbolSpecs(syms, pos, force);
    }

    bindToFyersApi();
    hydrateSymbolsFromIdb().catch(() => {});

    global.FyersSymbolSpec = {
        MULTI_URL,
        SEGMENT_URLS,
        getIstDateKey,
        canUseIndusDirect,
        isAttemptedToday: (sym) => _attemptedToday.has(`${normalizeQuerySymbol(sym)}@${getIstDateKey(Date.now())}`),
        classifySegmentForSymbol,
        getCachedOnly,
        getSymbolSpec,
        ensureSymbolSpec,
        ensureMultiSymbolSpecs,
        fetchMultiSymbolsFromApi,
        loadSegment,
        parseCompactCsvToMap,
        parseMcxJsonToMap,
        bindToFyersApi
    };
})(typeof window !== 'undefined' ? window : globalThis);
