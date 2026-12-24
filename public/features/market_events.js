/* MT5 Native Economic Calendar Client (`window.TVMarketEvents`).
 * Fetches `GET /api/calendar` once on demand (or when WS `calendar_rev` advances).
 * Zero `<head>` bytes, zero timer polling, zero `localStorage` writes, O(1)-bounded. */
(function (root) {
    'use strict';

    const MAX_EVENTS = 2500;
    const MIN_FETCH_GAP_MS = 3000;
    const ERROR_BACKOFF_MS = 15000;
    const PAST_WINDOW_MS = 7 * 86400000;
    const FX_CODES = new Set(['USD', 'EUR', 'GBP', 'JPY', 'AUD', 'NZD', 'CAD', 'CHF', 'CNH', 'CNY', 'SGD', 'HKD', 'INR', 'SEK', 'NOK', 'MXN', 'ZAR', 'TRY']);

    const _state = {
        available: false,
        source: '',
        updatedUtcMs: 0,
        revSeen: 0,
        fetchedAt: 0,
        checkedAt: 0,
        lastAttemptAt: 0,
        loading: false,
        lastError: '',
        events: [],
        inFlight: null,
    };

    function currenciesForSymbol(symbol) {
        const raw = String(symbol || '').toUpperCase().trim();
        if (!raw) return [];
        if (raw.startsWith('MCX:') || /CRUDE|GOLDM|SILVERM|NATGAS/.test(raw)) return ['INR', 'USD'];
        if (raw.startsWith('NSE:') || raw.startsWith('BSE:') || /NIFTY|SENSEX|BANKEX/.test(raw)) return ['INR', 'USD'];
        let bare = raw.split(':').pop().trim();
        for (const suf of ['.RAW', '.PRO', '.STD', '.M', '.C', '_I']) {
            if (bare.endsWith(suf)) bare = bare.slice(0, -suf.length);
        }
        if (/XAU|XAG|XPT|XPD|GOLD|SILVER|COPPER|USOIL|WTI|XTI|US30|US100|US500|NAS100|SPX|NDX|DJI|BTC|ETH|SOL|XRP/.test(bare)) return ['USD'];
        if (/UKOIL|BRENT|XBR|UK100/.test(bare)) return ['GBP', 'USD'];
        if (/DE40|DE30|GER40|DAX/.test(bare)) return ['EUR'];
        if (/JP225/.test(bare)) return ['JPY'];
        if (/HK50/.test(bare)) return ['HKD', 'CNY'];
        if (bare.length >= 6 && FX_CODES.has(bare.slice(0, 3)) && FX_CODES.has(bare.slice(3, 6))) {
            return bare.slice(0, 3) === bare.slice(3, 6) ? [bare.slice(0, 3)] : [bare.slice(0, 3), bare.slice(3, 6)];
        }
        return ['USD'];
    }

    function _notify() {
        try { root.dispatchEvent?.(new CustomEvent('tv_calendar_events_updated', { detail: { available: _state.available, updatedUtcMs: _state.updatedUtcMs, count: _state.events.length } })); } catch (_) {}
    }

    function _applyPayload(data, revHint = 0, silent = false) {
        if (!data || typeof data !== 'object') return false;
        const evs = Array.isArray(data.events) ? data.events.filter((e) => e && Number(e.time_utc_ms) > 0) : [];
        evs.sort((a, b) => Number(a.time_utc_ms) - Number(b.time_utc_ms));
        _state.events = evs.length > MAX_EVENTS ? evs.slice(-MAX_EVENTS) : evs;
        _state.available = Boolean(data.available);
        _state.source = String(data.source || 'MT5_NATIVE_MQL5');
        _state.updatedUtcMs = Number(data.updated_utc_ms || revHint || 0);
        if (_state.updatedUtcMs > 0) _state.revSeen = Math.max(_state.revSeen, _state.updatedUtcMs);
        if (revHint > 0) _state.revSeen = Math.max(_state.revSeen, revHint);
        _state.fetchedAt = Date.now();
        _state.checkedAt = _state.fetchedAt;
        _state.lastError = '';
        if (!silent) _notify();
        return true;
    }

    function _resolveMt5(mt5Api) {
        const api = mt5Api || root.MT5API;
        if (!api) return null;
        const ep = typeof api.getActiveEndpoint === 'function' ? api.getActiveEndpoint() : null;
        const url = ep?.url ? String(ep.url).replace(/\/+$/, '') : '';
        if (!url || /discovering-endpoint/i.test(url)) return null;
        const headers = typeof api.getReqHeaders === 'function' ? api.getReqHeaders(ep) : (typeof api.getHeaders === 'function' ? api.getHeaders() : {});
        return { url, headers };
    }

    function ensureLoaded(mt5Api = null, opts = {}) {
        const force = Boolean(opts.force);
        const revHint = Number(opts.revHint || 0);
        const now = Date.now();
        if (_state.inFlight) return _state.inFlight;
        if (!force) {
            if (_state.lastError && (now - _state.lastAttemptAt) < ERROR_BACKOFF_MS) return Promise.resolve(getState());
            if (_state.fetchedAt > 0) {
                const needRev = revHint > 0 && revHint !== _state.revSeen;
                if (!needRev) return Promise.resolve(getState());
                if ((now - _state.lastAttemptAt) < MIN_FETCH_GAP_MS) return Promise.resolve(getState());
            }
        }
        const conn = _resolveMt5(mt5Api);
        if (!conn) {
            const changed = _state.lastError !== 'No active MT5 bridge endpoint';
            _state.lastError = 'No active MT5 bridge endpoint';
            _state.lastAttemptAt = now;
            if (changed) _notify();
            return Promise.resolve(getState());
        }
        _state.lastAttemptAt = now;
        _state.loading = true;
        if (force || !_state.available) _notify();
        const fetchFn = root.fetch || (typeof fetch === 'function' ? fetch : null);
        if (!fetchFn) { _state.loading = false; return Promise.resolve(getState()); }
        const timeoutMs = force ? 12000 : 8000;
        const signal = (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') ? AbortSignal.timeout(timeoutMs) : undefined;
        const q = force ? '?limit=2000&refresh=1' : '?limit=2000';
        _state.inFlight = Promise.resolve()
            .then(() => fetchFn(`${conn.url}/api/calendar${q}`, { headers: conn.headers, signal }))
            .then(async (res) => {
                if (!res || !res.ok) throw new Error(`HTTP ${res ? res.status : 0}`);
                const json = await res.json();
                // Silent apply so listeners only see the update AFTER loading flips to false in finally().
                _applyPayload(json, revHint, true);
            })
            .catch((err) => {
                _state.lastError = String(err?.message || err || 'Network error');
            })
            .finally(() => {
                _state.loading = false;
                _state.inFlight = null;
                _notify();
            });
        return _state.inFlight.then(() => getState());
    }

    function onWsRev(rev, mt5Api = null) {
        const r = Number(rev || 0);
        if (!(r > 0)) return Promise.resolve(getState());
        if (r === _state.revSeen && _state.available) return Promise.resolve(getState());
        return ensureLoaded(mt5Api, { revHint: r });
    }

    function getState() {
        return {
            available: _state.available,
            source: _state.source,
            updatedUtcMs: _state.updatedUtcMs,
            revSeen: _state.revSeen,
            fetchedAt: _state.fetchedAt,
            checkedAt: _state.checkedAt,
            loading: _state.loading,
            lastError: _state.lastError,
            count: _state.events.length,
        };
    }

    function getEventsForSymbol(sym, opts = {}) {
        const scope = String(opts.scope || 'ticker').toLowerCase();
        const priority = String(opts.priority || 'all').toLowerCase();
        const win = String(opts.window || 'upcoming').toLowerCase();
        const nowMs = Number(opts.nowMs || Date.now());
        const curs = scope === 'all' ? null : new Set(currenciesForSymbol(sym));
        const out = [];
        for (const ev of _state.events) {
            const t = Number(ev.time_utc_ms || 0);
            if (!(t > 0)) continue;
            const isHol = ev.type === 'holiday';
            if (win === 'upcoming') {
                if (isHol && ev.date_ymd) {
                    if (String(ev.date_ymd) < new Date(nowMs).toISOString().slice(0, 10)) continue;
                } else if (t < (nowMs - 30 * 60000)) continue;
            }
            if (win === 'past' && (t >= nowMs || t < (nowMs - PAST_WINDOW_MS))) continue;
            if (curs && curs.size) {
                const ec = String(ev.currency || '').toUpperCase().trim();
                if (ec && !curs.has(ec)) continue;
            }
            if (priority === 'holiday' || priority === 'holidays') { if (!isHol) continue; }
            else if (priority === 'high') { if (isHol || ev.importance !== 'high') continue; }
            else if (priority === 'moderate' || priority === 'medium') { if (isHol || ev.importance !== 'moderate') continue; }
            else if (priority === 'low') { if (isHol || ev.importance !== 'low') continue; }
            out.push(ev);
        }
        if (win === 'past') out.sort((a, b) => Number(b.time_utc_ms) - Number(a.time_utc_ms));
        return out;
    }

    function getNextHighEvent(sym, nowMs = Date.now(), maxAheadMs = 48 * 3600000) {
        if (!_state.available || !_state.events.length) return null;
        const curs = new Set(currenciesForSymbol(sym));
        const hi = nowMs + maxAheadMs;
        for (const ev of _state.events) {
            if (ev.type === 'holiday' || ev.importance !== 'high') continue;
            const t = Number(ev.time_utc_ms || 0);
            if (t < (nowMs - 60000) || t > hi) continue;
            const ec = String(ev.currency || '').toUpperCase().trim();
            if (curs.size && ec && !curs.has(ec)) continue;
            return ev;
        }
        return null;
    }

    function getEventSummary(sym, nowMs = Date.now(), tz = 'Etc/UTC') {
        if (!_state.available || !_state.events.length) return { todayCount: 0, todayHighCount: 0, nextHigh: null, nextHighInMs: null, nextHighToday: false };
        const curs = new Set(currenciesForSymbol(sym));
        const dtf = (() => { try { return new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'Etc/UTC', year: 'numeric', month: '2-digit', day: '2-digit' }); } catch (_) { return null; } })();
        const dayOf = (ms) => dtf ? dtf.format(new Date(ms)) : new Date(ms).toISOString().slice(0, 10);
        const todayKey = dayOf(nowMs);
        const maxAhead = nowMs + 14 * 86400000;
        let todayCount = 0, todayHighCount = 0, nextHigh = null;
        for (const ev of _state.events) {
            const t = Number(ev.time_utc_ms || 0);
            if (!(t > 0)) continue;
            const ec = String(ev.currency || '').toUpperCase().trim();
            if (curs.size && ec && !curs.has(ec)) continue;
            const isHol = ev.type === 'holiday';
            const isHi = !isHol && ev.importance === 'high';
            const evKey = (isHol && ev.date_ymd) ? String(ev.date_ymd) : dayOf(t);
            if (evKey === todayKey && (isHol || t >= nowMs - 30 * 60000)) {
                todayCount++;
                if (isHi) todayHighCount++;
            }
            if (!nextHigh && isHi && t >= (nowMs - 60000) && t <= maxAhead) nextHigh = ev;
        }
        const nextHighInMs = nextHigh ? Math.max(0, Number(nextHigh.time_utc_ms) - nowMs) : null;
        const nextHighToday = Boolean(nextHigh && dayOf(Number(nextHigh.time_utc_ms)) === todayKey);
        return { todayCount, todayHighCount, nextHigh, nextHighInMs, nextHighToday };
    }

    function formatVal(v, unit, mult) {
        if (v == null || !Number.isFinite(Number(v))) return '—';
        const n = Number(v);
        const abs = Math.abs(n);
        const m = String(mult || '');
        const u = unit === '%' ? '%' : '';
        if (Number.isInteger(n) && u !== '%') return `${n}${m}${u}`;
        const num = abs >= 100 ? n.toFixed(1) : (abs >= 10 ? n.toFixed(2) : n.toFixed(2));
        return `${num.replace(/\.00$/, '')}${m}${u}`;
    }

    function formatCountdown(diffMs) {
        if (!Number.isFinite(diffMs) || diffMs <= 0) return '';
        const mins = Math.ceil(diffMs / 60000);
        if (mins < 60) return `${mins}m`;
        const h = Math.floor(mins / 60);
        const m = mins % 60;
        if (h < 24) return m > 0 ? `${h}h ${String(m).padStart(2, '0')}m` : `${h}h`;
        const d = Math.floor(h / 24);
        const rh = h % 24;
        return rh > 0 ? `${d}d ${rh}h` : `${d}d`;
    }

    const api = {
        currenciesForSymbol, ensureLoaded, onWsRev, getState,
        getEventsForSymbol, getNextHighEvent, getEventSummary, formatVal, formatCountdown,
        getRawEvents: () => _state.events,
        _setDataForTests: (p) => _applyPayload(p, Number(p?.updated_utc_ms || 0)),
        _resetForTests: () => {
            _state.available = false; _state.source = ''; _state.updatedUtcMs = 0; _state.revSeen = 0;
            _state.fetchedAt = 0; _state.checkedAt = 0; _state.lastAttemptAt = 0; _state.loading = false; _state.lastError = ''; _state.events = []; _state.inFlight = null;
        },
    };
    if (root) root.TVMarketEvents = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);