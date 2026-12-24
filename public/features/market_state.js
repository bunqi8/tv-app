/* Universal Multi-Broker Market State Engine (`window.TVMarketState`).
 * Unifies official schedule timing vs real broker tick activity across:
 *   - MT5 (all prop-firm & demo servers via backend `market_state` + `broker_tick_ms`)
 *   - FYERS (NSE/BSE/MCX via `marketStatus` API + per-exchange peer canary ticks)
 *   - Paper / future brokers (falls back cleanly to `getMarketStatus`)
 * Zero `<head>` impact, O(1)-bounded (`<= 150` symbols), zero `localStorage` writes. */
(function (root) {
    'use strict';

    const MAX_ENTRIES = 150;
    const FYERS_STATUS_TTL_MS = 15 * 60 * 1000;
    const LIVE_FRESH_MS = 90 * 1000;
    const EARLY_CLOSE_FREEZE_MS = 180 * 1000;

    const _mt5BySym = new Map();     // bareSym -> record
    const _fyersBySym = new Map();   // normSym -> { brokerTickMs, lastPrice, updatedAt }
    const _fyersCanary = new Map();  // exch ('NSE'|'BSE'|'MCX') -> { brokerTickMs, updatedAt, sym }
    let _fyersExchStatus = {};       // exch(:seg) -> { isOpen, phase, rawStatus, fetchedAt }
    let _fyersStatusInFlight = false;
    let _fyersLastPollAt = 0;
    let _fyersConfirmedClosedExch = new Set(); // skip repeat REST polling once CLOSED until forced / session change
    let _evLoadStarted = false;

    const normBare = (s) => String(s || '').split(':').pop().toUpperCase().trim();
    const normExch = (s) => {
        const u = String(s || '').toUpperCase().trim();
        if (u.startsWith('MCX:') || /CRUDE|GOLD|SILVER|NATGAS|COPPER|ZINC/.test(u)) return 'MCX';
        if (u.startsWith('BSE:') || /SENSEX|BANKEX/.test(u)) return 'BSE';
        if (u.startsWith('NSE:') || /-(INDEX|EQ|FUT|CE|PE)$/.test(u) || /NIFTY/.test(u)) return 'NSE';
        return '';
    };
    const isIndianSym = (s) => Boolean(normExch(s));

    function _capPut(map, k, v) {
        map.delete(k);
        while (map.size >= MAX_ENTRIES) {
            const old = map.keys().next().value;
            if (old === undefined) break;
            map.delete(old);
        }
        map.set(k, v);
    }

    function recordMt5State(rawSym, msg) {
        if (!rawSym || !msg || typeof msg !== 'object') return null;
        const bare = normBare(rawSym);
        if (!bare) return null;
        const ms = msg.market_state && typeof msg.market_state === 'object' ? msg.market_state : null;
        const prev = _mt5BySym.get(bare) || null;
        const bTick = Number(ms?.broker_tick_ms ?? msg.broker_tick_ms ?? msg.time_msc ?? prev?.brokerTickMs ?? 0);
        const rec = {
            broker: 'MT5',
            symbol: bare,
            accountId: msg.account_id ? String(msg.account_id) : (prev?.accountId || ''),
            state: String(ms?.state || (msg.market_open === false ? 'closed' : (prev?.state || 'live'))),
            officialOpen: typeof ms?.official_open === 'boolean' ? ms.official_open : (typeof msg.official_market_open === 'boolean' ? msg.official_market_open : (prev?.officialOpen ?? true)),
            liveOpen: typeof ms?.live_open === 'boolean' ? ms.live_open : (typeof msg.market_open === 'boolean' ? msg.market_open : (prev?.liveOpen ?? true)),
            mismatch: Boolean(ms?.mismatch ?? false),
            reason: String(ms?.reason || prev?.reason || ''),
            brokerTickMs: bTick > 0 ? bTick : 0,
            serverNowMs: Number(ms?.server_now_ms ?? msg.server_now_ms ?? Date.now()),
            tickAgeSec: ms?.tick_age_sec != null ? Number(ms.tick_age_sec) : null,
            peerLive: Boolean(ms?.peer_live ?? prev?.peerLive ?? false),
            quoteSeq: Number(ms?.quote_seq ?? msg.quote_seq ?? prev?.quoteSeq ?? 0),
            session: String(ms?.session || prev?.session || ''),
            correction: String(ms?.correction || prev?.correction || ''),
            dailyBreak: Boolean(ms?.daily_break ?? false),
            reopenUtcMs: Number(ms?.reopen_utc_ms || 0),
            receivedAt: Date.now(),
        };
        if (rec.state === 'live' && rec.correction) rec.correction = '';
        _capPut(_mt5BySym, bare, rec);
        if (prev && (prev.state !== rec.state || prev.mismatch !== rec.mismatch)) {
            try { root.dispatchEvent?.(new CustomEvent('tv_market_state_changed', { detail: rec })); } catch (_) {}
        }
        return rec;
    }

    function recordFyersTick(rawSym, price, tickTsRaw = 0, nowMs = Date.now()) {
        const u = String(rawSym || '').toUpperCase().trim();
        const exch = normExch(u);
        if (!exch) return null;
        const tsNum = Number(tickTsRaw || 0);
        const tickMs = tsNum > 0 ? (tsNum < 1e11 ? tsNum * 1000 : tsNum) : nowMs;
        const prev = _fyersBySym.get(u) || null;
        const pNum = Number(price || 0);
        const moved = !prev || prev.lastPrice !== pNum || (tsNum > 0 && tickMs !== prev.brokerTickMs);
        const effTickMs = moved ? tickMs : (prev?.brokerTickMs || tickMs);
        const rec = { broker: 'FYERS', exchange: exch, symbol: u, lastPrice: pNum, brokerTickMs: effTickMs, updatedAt: nowMs, everMoved: Boolean(moved || prev?.everMoved) };
        _capPut(_fyersBySym, u, rec);
        if (moved && (/INDEX|FUT$/i.test(u) || exch === 'MCX' && !/(CE|PE)$/.test(u))) {
            _fyersCanary.set(exch, { brokerTickMs: effTickMs, updatedAt: nowMs, sym: u });
        }
        return rec;
    }

    const FYERS_EXCH_MAP = { '10': 'NSE', '11': 'MCX', '12': 'BSE', NSE: 'NSE', MCX: 'MCX', BSE: 'BSE' };
    const FYERS_SEG_MAP = { '10': 'CM', '11': 'FO', '12': 'CD', '20': 'COM', CM: 'CM', EQ: 'CM', FO: 'FO', DERIV: 'FO', CD: 'CD', COM: 'COM' };

    function _fyersSegForSym(u) {
        if (u.startsWith('MCX:')) return 'COM';
        if (/(FUT|CE|PE)$/.test(u)) return 'FO';
        return 'CM';
    }

    function _classifyFyersPhase(rawSt) {
        const s = String(rawSt || '').toUpperCase().trim();
        if (s === 'OPEN') return { isOpen: true, phase: 'live', label: 'Open' };
        if (s.startsWith('PREOPEN')) return { isOpen: false, phase: 'preopen', label: 'Pre-Open' };
        if (s.startsWith('CAS_') && s !== 'CAS_END' || s === 'CTS_CLOSE') return { isOpen: false, phase: 'auction', label: 'Closing Auction' };
        if (s.startsWith('POSTCLOSE')) return { isOpen: false, phase: 'postclose', label: s === 'POSTCLOSE_CLOSED' ? 'Closed (Post-Close)' : 'Post-Close' };
        return { isOpen: false, phase: 'closed', label: s || 'Closed' };
    }

    function updateFyersExchangeStatus(statusList, nowMs = Date.now()) {
        if (!Array.isArray(statusList)) return;
        for (const row of statusList) {
            if (!row || typeof row !== 'object') continue;
            const exch = FYERS_EXCH_MAP[String(row.exchange ?? row.exch ?? '').toUpperCase().trim()] || '';
            if (!exch) continue;
            const mType = String(row.market_type || 'NORMAL').toUpperCase().trim();
            if (mType && mType !== 'NORMAL') continue;
            const seg = FYERS_SEG_MAP[String(row.segment ?? '').toUpperCase().trim()] || '';
            const rawSt = String(row.status ?? row.marketStatus ?? '').toUpperCase().trim();
            if (!rawSt) continue;
            const ph = _classifyFyersPhase(rawSt);
            const entry = { isOpen: ph.isOpen, phase: ph.phase, phaseLabel: ph.label, rawStatus: rawSt, marketType: mType || 'NORMAL', fetchedAt: nowMs };
            if (seg) {
                _fyersExchStatus[`${exch}:${seg}`] = entry;
                if (ph.phase === 'closed' || rawSt === 'POSTCLOSE_CLOSED') _fyersConfirmedClosedExch.add(`${exch}:${seg}`);
                else _fyersConfirmedClosedExch.delete(`${exch}:${seg}`);
            }
            if (!seg || seg === 'CM' || seg === 'COM' || !_fyersExchStatus[exch]) _fyersExchStatus[exch] = entry;
        }
    }

    async function pollFyersMarketStatus(force = false, activeSym = '') {
        if (_fyersStatusInFlight) return _fyersExchStatus;
        if (typeof document !== 'undefined' && document.hidden) return _fyersExchStatus;
        const fApi = root.FyersAPI;
        if (!fApi?.token || typeof fApi.checkMarketStatus !== 'function') return _fyersExchStatus;
        if (!force) {
            const nowMs = Date.now();
            // WebSocket-first: if live ticks are actively flowing on this symbol or exchange canary, skip REST polling entirely!
            if (activeSym) {
                const u = String(activeSym || '').toUpperCase().trim();
                const exch = normExch(u);
                const seg = _fyersSegForSym(u);
                const fRec = _fyersBySym.get(u) || _fyersBySym.get(`${exch}:${normBare(u)}`) || null;
                const can = _fyersCanary.get(exch) || null;
                if (fRec && fRec.everMoved && (nowMs - fRec.brokerTickMs) <= LIVE_FRESH_MS) return _fyersExchStatus;
                if (can && (nowMs - can.brokerTickMs) <= LIVE_FRESH_MS) return _fyersExchStatus;
                // Already confirmed CLOSED for this exchange: don't spam REST until TTL * 4 (1h) unless forced or holiday ends.
                const exKey = `${exch}:${seg}`;
                const st = _fyersExchStatus[exKey] || _fyersExchStatus[exch];
                if (_fyersConfirmedClosedExch.has(exKey) && st && (nowMs - st.fetchedAt) < (FYERS_STATUS_TTL_MS * 4)) {
                    return _fyersExchStatus;
                }
            }
            if ((nowMs - _fyersLastPollAt) < FYERS_STATUS_TTL_MS) return _fyersExchStatus;
        }
        _fyersStatusInFlight = true;
        _fyersLastPollAt = Date.now();
        try {
            const list = await fApi.checkMarketStatus();
            if (Array.isArray(list) && list.length) updateFyersExchangeStatus(list);
        } catch (_) {} finally {
            _fyersStatusInFlight = false;
        }
        return _fyersExchStatus;
    }

    function fmtTimeInTz(ms, tzId) {
        const n = Number(ms || 0);
        if (!(n > 0)) return '';
        try {
            const opts = { hour: '2-digit', minute: '2-digit', hour12: false };
            if (tzId) opts.timeZone = tzId;
            const parts = new Intl.DateTimeFormat('en-US', opts).formatToParts(new Date(n));
            const h = (parts.find((p) => p.type === 'hour') || {}).value || '00';
            const m = (parts.find((p) => p.type === 'minute') || {}).value || '00';
            return `${h === '24' ? '00' : h}:${m}`;
        } catch (_) { return new Date(n).toISOString().slice(11, 16); }
    }

    function resolve(rawSym, officialMkt = null, opts = {}) {
        const nowMs = Number(opts.nowMs || Date.now());
        const base = officialMkt || (typeof root.getMarketStatus === 'function' ? root.getMarketStatus(rawSym) : null) || {};
        const calApi = root.TVMarketHolidays;
        const baseSess = String(base.session || '');
        const timezone = String(base.timezone || (isIndianSym(rawSym) ? 'Asia/Kolkata' : 'Etc/UTC'));
        const cal = calApi?.getCalendar ? calApi.getCalendar(rawSym, baseSess, timezone, nowMs) : null;
        const dayInfo = calApi?.getDateInfo ? calApi.getDateInfo(rawSym, nowMs, baseSess, timezone) : null;
        let officialOpen = base.officialOpen !== undefined ? Boolean(base.officialOpen) : Boolean(base.isOpen !== false);
        let officialReason = String(base.officialReason || base.reason || (officialOpen ? 'Scheduled Open' : 'Scheduled Closed'));
        const holFields = {
            holidaysSet: cal?.holidaysSet || null,
            session_holidays: cal?.session_holidays || '',
            holidayName: dayInfo?.holidayName || '',
        };
        if (dayInfo?.isHoliday) {
            officialOpen = false;
            officialReason = `Holiday — ${dayInfo.holidayName}`;
        } else if (dayInfo?.isAfterEarlyClose) {
            officialOpen = false;
            officialReason = `${dayInfo.holidayName}`;
        }
        const session = baseSess;

        if (isIndianSym(rawSym)) {
            const u = String(rawSym || '').toUpperCase().trim();
            const exch = normExch(u);
            const seg = _fyersSegForSym(u);
            const fRec = _fyersBySym.get(u) || _fyersBySym.get(`${exch}:${normBare(u)}`) || null;
            const exSt = _fyersExchStatus[`${exch}:${seg}`] || _fyersExchStatus[exch] || null;
            const exFresh = exSt && (nowMs - exSt.fetchedAt) < (FYERS_STATUS_TTL_MS * 2);
            const can = _fyersCanary.get(exch) || null;
            const canAge = can ? Math.max(0, nowMs - can.brokerTickMs) : Infinity;
            const tickAge = fRec ? Math.max(0, nowMs - fRec.brokerTickMs) : Infinity;
            let state = officialOpen ? 'live' : 'closed';
            let phase = state;
            let phaseLabel = '';
            let mismatch = false;
            let reason = officialReason;
            if (exFresh && exSt.isOpen === false) {
                phase = exSt.phase || 'closed';
                phaseLabel = exSt.phaseLabel || '';
                state = (phase === 'preopen' || phase === 'auction' || phase === 'postclose') ? phase : 'closed';
                mismatch = officialOpen && phase === 'closed';
                reason = officialOpen
                    ? `${exch} ${exSt.phaseLabel || exSt.rawStatus || 'Closed'}`
                    : (phase !== 'closed' ? `${exch} ${exSt.phaseLabel}` : officialReason);
            } else if (officialOpen && fRec) {
                if (tickAge <= LIVE_FRESH_MS) { state = 'live'; phase = 'live'; reason = 'Live FYERS ticks (WS)'; }
                else if (canAge <= LIVE_FRESH_MS) { state = 'quiet'; phase = 'quiet'; reason = `Open — no recent trades (${exch} live via WS)`; }
                else if (tickAge >= EARLY_CLOSE_FREEZE_MS && exFresh && exSt.isOpen) { state = 'offline'; phase = 'offline'; mismatch = true; reason = 'Exchange open — no live ticks'; }
            }
            return {
                state,
                phase,
                phaseLabel,
                isOpen: state === 'live' || state === 'quiet',
                officialOpen,
                officialReason,
                mismatch,
                reason,
                session: session || (exch === 'MCX' ? '0900-2355:23456' : '0915-1530:23456'),
                timezone: 'Asia/Kolkata',
                broker: 'FYERS',
                brokerTickMs: fRec?.brokerTickMs || 0,
                tickAgeSec: Number.isFinite(tickAge) ? Math.round(tickAge / 1000) : null,
                correction: dayInfo?.correction || '',
                ...holFields,
            };
        }

        // MT5 & global instruments
        const bare = normBare(rawSym);
        const rec = _mt5BySym.get(bare) || null;
        const mktConnected = root.MT5API ? Boolean(root.MT5API.isConnected !== false && root.MT5API.getActiveEndpoint?.()?.status !== 'offline') : true;
        if (!mktConnected && root.MT5API) {
            return {
                state: 'offline',
                isOpen: false,
                officialOpen,
                officialReason,
                mismatch: officialOpen,
                reason: 'MT5 bridge disconnected',
                session: session || rec?.session || '',
                timezone,
                broker: 'MT5',
                brokerTickMs: rec?.brokerTickMs || 0,
                tickAgeSec: rec?.brokerTickMs ? Math.round(Math.max(0, nowMs - rec.brokerTickMs) / 1000) : null,
                correction: '',
            };
        }
        if (rec && (nowMs - rec.receivedAt) < 120_000) {
            const effOffOpen = (dayInfo?.isHoliday || dayInfo?.isAfterEarlyClose) ? false : rec.officialOpen;
            const effMismatch = effOffOpen === rec.liveOpen ? false : rec.mismatch;
            const effReason = (rec.state === 'closed' && (dayInfo?.isHoliday || dayInfo?.isAfterEarlyClose))
                ? `${dayInfo.holidayName}${rec.brokerTickMs > 0 ? ` — last tick ${fmtTimeInTz(rec.brokerTickMs, 'Etc/UTC')} UTC` : ''}`
                : (rec.reason || officialReason);
            return {
                state: rec.state,
                isOpen: rec.liveOpen,
                officialOpen: effOffOpen,
                officialReason: effOffOpen ? 'Scheduled Open' : ((dayInfo?.isHoliday || dayInfo?.isAfterEarlyClose) ? dayInfo.holidayName : 'Outside MT5 session'),
                mismatch: effMismatch,
                reason: effReason,
                session: session || rec.session || '',
                timezone,
                broker: 'MT5',
                brokerTickMs: rec.brokerTickMs,
                tickAgeSec: rec.tickAgeSec != null ? rec.tickAgeSec : (rec.brokerTickMs ? Math.round(Math.max(0, nowMs - rec.brokerTickMs) / 1000) : null),
                peerLive: rec.peerLive,
                correction: rec.correction || dayInfo?.correction || '',
                dailyBreak: Boolean(rec.dailyBreak),
                reopenUtcMs: Number(rec.reopenUtcMs || 0),
                ...holFields,
            };
        }
        return {
            state: officialOpen ? 'live' : 'closed',
            isOpen: officialOpen,
            officialOpen,
            officialReason,
            mismatch: false,
            reason: officialReason,
            session,
            timezone,
            broker: 'MT5',
            brokerTickMs: rec?.brokerTickMs || 0,
            tickAgeSec: null,
            correction: dayInfo?.correction || '',
            ...holFields,
        };
    }

    function getTvDataStatus(rawSym, fallbackClosed = false) {
        const st = resolve(rawSym, fallbackClosed ? { isOpen: false } : null);
        if (st.state === 'closed' || st.state === 'preopen' || st.state === 'auction' || st.state === 'postclose') return 'endofday';
        if (st.state === 'offline') return 'delayed_streaming';
        return 'streaming';
    }

    function getTvCorrections(rawSym) {
        const bare = normBare(rawSym);
        return _mt5BySym.get(bare)?.correction || '';
    }

    function onMt5Msg(mt5Api, msg) {
        const s = msg?.symbol ? String(msg.symbol).split(':').pop().toUpperCase().trim() : '';
        if (!s) return;
        try { recordMt5State(s, msg); } catch (_) {}
        const calRev = Number(msg?.calendar_rev || 0);
        if (calRev > 0) {
            if (root.TVMarketEvents?.onWsRev) root.TVMarketEvents.onWsRev(calRev, mt5Api);
            else if (!_evLoadStarted && typeof root.TVLazyLoadFeature === 'function') {
                _evLoadStarted = true;
                root.TVLazyLoadFeature('features/market_events.js?v=20261225me7', { immediate: true })
                    .then(() => root.TVMarketEvents?.onWsRev?.(calRev, mt5Api))
                    .catch(() => { _evLoadStarted = false; });
            }
        }
        const q = mt5Api?._liveQuotesBySymbol?.get?.(s);
        if (q) {
            q.market_open = Boolean(msg.market_open);
            q.market_state = msg.market_state || q.market_state;
            q.broker_tick_ms = Number(msg.broker_tick_ms || q.broker_tick_ms || 0);
            q.stateUpdatedAt = Date.now();
        }
        root.TVMarketClosedBadge?.refresh?.();
    }

    function mt5Status(liveQ, defaultSession, mktCat, cleanBroker) {
        if (!liveQ || (typeof liveQ.market_open !== 'boolean' && !liveQ.market_state)) return null;
        if ((Date.now() - Math.max(Number(liveQ.updatedAt || 0), Number(liveQ.stateUpdatedAt || 0))) >= 20000) return null;
        const ms = liveQ.market_state && typeof liveQ.market_state === 'object' ? liveQ.market_state : null;
        const liveOpen = ms && typeof ms.live_open === 'boolean' ? ms.live_open : Boolean(liveQ.market_open);
        const offOpen = ms && typeof ms.official_open === 'boolean' ? ms.official_open : liveOpen;
        return {
            isOpen: liveOpen,
            officialOpen: offOpen,
            mismatch: Boolean(ms?.mismatch),
            state: ms?.state || (liveOpen ? 'live' : 'closed'),
            brokerTickMs: Number(ms?.broker_tick_ms || liveQ.broker_tick_ms || 0),
            session: defaultSession,
            timezone: 'Etc/UTC',
            market: mktCat,
            reason: ms?.reason || (liveOpen ? 'Market Open - MT5 Live' : `Market Closed (${cleanBroker || 'MT5'} Session)`),
        };
    }

    function mt5SymbolPatch(cleanSym, fallbackClosed = false, sessionStr = '', tzStr = '') {
        const cal = root.TVMarketHolidays?.getTvCalendarPatch?.(cleanSym, sessionStr, tzStr) || {};
        const liveCorr = getTvCorrections(cleanSym);
        const mergedCorr = liveCorr
            ? (cal.corrections && !cal.corrections.includes(liveCorr) ? `${cal.corrections};${liveCorr}` : (cal.corrections || liveCorr))
            : (cal.corrections || '');
        return {
            ...cal,
            ...(mergedCorr ? { corrections: mergedCorr } : {}),
            data_status: getTvDataStatus(cleanSym, fallbackClosed),
        };
    }

    function normalizeMt5Session(rawSess, offSec) {
        const os = Number(offSec || 0);
        if (rawSess === '24x7' && os !== 0) {
            const m = ((Math.round(-os / 60) % 1440) + 1440) % 1440;
            const hm = `${String(Math.floor(m / 60)).padStart(2, '0')}${String(m % 60).padStart(2, '0')}`;
            return `${hm}-${hm}:1234567`;
        }
        return rawSess;
    }

    const _sessSynced = new Set();
    function scheduleMt5SessionSync(brokerExchange, cleanSym, fullSymbolName, fallbackSess, isCutFn) {
        if (!root.MT5API || typeof root.MT5API.fetchSymbolInfo !== 'function') return;
        const key = `${brokerExchange || 'MT5'}::${cleanSym}`;
        if (_sessSynced.has(key)) return;
        let tries = 0;
        const timer = setInterval(async () => {
            tries += 1;
            if (_sessSynced.has(key) || tries > 10) { clearInterval(timer); return; }
            try {
                const cur = root.tvWidget?.activeChart?.();
                if (!cur || cur.symbol?.() !== fullSymbolName || (isCutFn && isCutFn())) return;
                const f = await root.MT5API.fetchSymbolInfo(cleanSym, null, true).catch(() => null);
                if (f && f.session) {
                    clearInterval(timer);
                    _sessSynced.add(key);
                    const liveSess = normalizeMt5Session(f.session, f.broker_offset_sec);
                    if (liveSess && liveSess !== fallbackSess && cur.symbol?.() === fullSymbolName && !(isCutFn && isCutFn())) {
                        cur.setSymbol(fullSymbolName);
                    }
                }
            } catch (_) {}
        }, 1500);
    }

    function patchFySymbol(symbolInfo, fallbackClosed = false) {
        const fullSym = symbolInfo?.full_name || `${symbolInfo?.exchange || ''}:${symbolInfo?.name || ''}`;
        const cal = root.TVMarketHolidays?.getTvCalendarPatch?.(fullSym, symbolInfo?.session || '', symbolInfo?.timezone || 'Asia/Kolkata') || {};
        const out = { ...symbolInfo, ...cal, data_status: getTvDataStatus(fullSym, fallbackClosed) };
        return root.FyersUiSpecs?.resolveTvIndianSymbolInfo ? root.FyersUiSpecs.resolveTvIndianSymbolInfo(out) : out;
    }

    const api = {
        LIVE_FRESH_MS, EARLY_CLOSE_FREEZE_MS,
        recordMt5State, recordFyersTick, updateFyersExchangeStatus, pollFyersMarketStatus,
        onMt5Msg, mt5Status, mt5SymbolPatch, normalizeMt5Session, scheduleMt5SessionSync, patchFySymbol,
        resolve, getTvDataStatus, getTvCorrections, fmtTimeInTz,
        _resetForTests: () => { _mt5BySym.clear(); _fyersBySym.clear(); _fyersCanary.clear(); _fyersExchStatus = {}; _fyersConfirmedClosedExch.clear(); _fyersLastPollAt = 0; _sessSynced.clear(); },
    };
    if (root) {
        root.TVMarketState = api;
        if (Array.isArray(root._tvPendingSessSync)) {
            const p = root._tvPendingSessSync;
            root._tvPendingSessSync = null;
            scheduleMt5SessionSync(...p);
        }
    }
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
