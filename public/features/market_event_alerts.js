/* Non-Disruptive High-Impact Economic Event Alerts (`window.TVMarketEventAlerts`).
 * Fires tiered pre-event alerts (15m / 5m / 1m) with clustered multi-event grouping,
 * top-center non-blocking toast, optional soft Web Audio chime & granted-only Desktop
 * Notifications, plus a compact footer countdown chip when <= 30m away.
 * Zero `<head>` bytes, O(1) memory, zero timer `localStorage` spam. */
(function (root) {
    'use strict';

    const CFG_KEY = 'tv_ev_alerts_cfg';
    const FIRED_KEY = 'tv_ev_alerts_fired';
    const HOST_ID = 'tv-ev-alert-host';
    const STYLE_ID = 'tv-ev-alert-css';
    const MAX_FIRED = 40;
    const CHIP_WINDOW_MS = 30 * 60 * 1000;
    const PAST_GRACE_MS = 120 * 1000;
    const DEFAULT_CFG = { enabled: true, sound: true, scope: 'ticker', stages: [15, 5, 1] };

    const _firedMem = new Set();
    let _cfg = null;
    let _timer = null;
    let _audioCtx = null;
    let _activeToast = null; // { key, stage, timeUtcMs, severity, title, subtitle, expiresAt, isTest }
    let _installed = false;
    let _evtBound = false;
    let _storageBound = false;

    function _loadCfg() {
        if (_cfg) return _cfg;
        try {
            const raw = root.localStorage?.getItem?.(CFG_KEY);
            if (raw) {
                const p = JSON.parse(raw);
                if (p && typeof p === 'object') {
                    _cfg = {
                        enabled: p.enabled !== false,
                        sound: p.sound !== false,
                        scope: p.scope === 'all' ? 'all' : 'ticker',
                        stages: Array.isArray(p.stages) && p.stages.length ? p.stages.map(Number).filter((n) => n > 0).sort((a, b) => b - a) : [15, 5, 1],
                    };
                    return _cfg;
                }
            }
        } catch (_) {}
        _cfg = { ...DEFAULT_CFG, stages: [...DEFAULT_CFG.stages] };
        return _cfg;
    }

    function _saveCfg(next) {
        _cfg = next;
        try { root.localStorage?.setItem?.(CFG_KEY, JSON.stringify(next)); } catch (_) {}
    }

    function _loadFired() {
        try {
            const raw = root.localStorage?.getItem?.(FIRED_KEY);
            if (raw) {
                const arr = JSON.parse(raw);
                if (Array.isArray(arr)) {
                    for (const k of arr.slice(-MAX_FIRED)) if (typeof k === 'string') _firedMem.add(k);
                }
            }
        } catch (_) {}
    }

    function _markFired(key) {
        _firedMem.add(key);
        while (_firedMem.size > MAX_FIRED) {
            const first = _firedMem.values().next().value;
            if (first === undefined) break;
            _firedMem.delete(first);
        }
        try { root.localStorage?.setItem?.(FIRED_KEY, JSON.stringify(Array.from(_firedMem))); } catch (_) {}
    }

    function formatCountdownShort(diffMs) {
        if (!Number.isFinite(diffMs)) return '';
        if (diffMs <= 0) return 'NOW';
        const sec = Math.ceil(diffMs / 1000);
        if (sec < 60) return `${sec}s`;
        const m = Math.floor(sec / 60);
        const s = sec % 60;
        if (m < 5) return s > 0 ? `${m}m ${String(s).padStart(2, '0')}s` : `${m}m`;
        if (m < 60) return `${m}m`;
        const h = Math.floor(m / 60);
        const rm = m % 60;
        return rm > 0 ? `${h}h ${rm}m` : `${h}h`;
    }

    function _matchScope(ev, sym, cfg, curFn) {
        if (cfg.scope === 'all') return true;
        const curs = typeof curFn === 'function' ? curFn(sym) : [];
        if (!curs || !curs.length) return true;
        const ec = String(ev.currency || '').toUpperCase().trim();
        return !ec || curs.includes(ec);
    }

    function _fmtSub(ev, fmtVal) {
        const parts = [];
        if (ev.forecast != null) parts.push(`Fcst ${fmtVal ? fmtVal(ev.forecast, ev.unit, ev.mult) : ev.forecast}`);
        if (ev.prev != null) parts.push(`Prev ${fmtVal ? fmtVal(ev.prev, ev.unit, ev.mult) : ev.prev}`);
        return parts.join(' · ') || 'High-impact release';
    }

    /** Pure alert evaluator (safe for Node unit tests with zero DOM). */
    function evaluateAlerts(events, sym, nowMs, cfgIn, firedSet, helpers = {}) {
        const cfg = cfgIn || DEFAULT_CFG;
        if (!cfg.enabled || !Array.isArray(events) || !events.length) return { toFire: [], nextMs: null };
        const stages = (Array.isArray(cfg.stages) && cfg.stages.length ? cfg.stages : [15, 5, 1]).slice().sort((a, b) => b - a);
        const maxMs = stages[0] * 60 * 1000;
        const curFn = helpers.currenciesForSymbol || root.TVMarketEvents?.currenciesForSymbol;
        const fmtVal = helpers.formatVal || root.TVMarketEvents?.formatVal;
        const byCluster = new Map();
        let nextMs = null;

        for (const ev of events) {
            if (!ev || ev.type === 'holiday' || ev.importance !== 'high') continue;
            if (!_matchScope(ev, sym, cfg, curFn)) continue;
            const t = Number(ev.time_utc_ms || 0);
            if (!(t > 0)) continue;
            const remMs = t - nowMs;
            if (remMs > 0 && (nextMs === null || t < nextMs)) nextMs = t;
            if (remMs > maxMs || remMs < -30000) continue;

            // Pick the tightest active milestone so late-opening charts don't spam missed earlier stages.
            let activeStage = stages[0];
            for (const st of stages) {
                if (remMs <= st * 60 * 1000) activeStage = st;
            }
            const key = `${t}:${activeStage}`;
            if (firedSet && firedSet.has(key)) continue;
            if (!byCluster.has(key)) byCluster.set(key, { key, stage: activeStage, timeUtcMs: t, remMs, events: [] });
            byCluster.get(key).events.push(ev);
        }

        const toFire = [];
        for (const c of byCluster.values()) {
            const curs = Array.from(new Set(c.events.map((e) => String(e.currency || '').toUpperCase()).filter(Boolean)));
            const first = c.events[0];
            const severity = c.stage <= 1 ? 'crit' : (c.stage <= 5 ? 'warn' : 'info');
            const title = c.events.length === 1
                ? `${first.currency ? `${first.currency} · ` : ''}${first.name}`
                : `${c.events.length} High ${curs.join('/') || 'Market'} events`;
            const subtitle = c.events.length === 1
                ? _fmtSub(first, fmtVal)
                : c.events.slice(0, 2).map((e) => e.name).join(', ') + (c.events.length > 2 ? ` +${c.events.length - 2} more` : '');
            toFire.push({ ...c, severity, title, subtitle });
        }
        toFire.sort((a, b) => a.timeUtcMs - b.timeUtcMs || a.stage - b.stage);
        return { toFire, nextMs };
    }

    /** Pure compact footer chip helper when a High event is within <= 30m (or just started <= 2m ago). */
    function getUpcomingAlertChip(events, sym, nowMs, cfgIn, helpers = {}) {
        const cfg = cfgIn || _loadCfg();
        if (!cfg.enabled || !Array.isArray(events) || !events.length) return null;
        const curFn = helpers.currenciesForSymbol || root.TVMarketEvents?.currenciesForSymbol;
        const hits = [];
        let bestT = Infinity;
        for (const ev of events) {
            if (!ev || ev.type === 'holiday' || ev.importance !== 'high') continue;
            if (!_matchScope(ev, sym, cfg, curFn)) continue;
            const t = Number(ev.time_utc_ms || 0);
            const rem = t - nowMs;
            if (rem > CHIP_WINDOW_MS || rem < -PAST_GRACE_MS) continue;
            if (t < bestT) { bestT = t; hits.length = 0; hits.push(ev); }
            else if (t === bestT) hits.push(ev);
        }
        if (!hits.length) return null;
        const remMs = bestT - nowMs;
        const cd = formatCountdownShort(remMs);
        const cur = hits[0].currency || 'EVT';
        const severity = remMs <= 60000 ? 'crit' : (remMs <= 5 * 60000 ? 'warn' : 'info');
        const label = remMs <= 0 ? `${cur} NOW` : `${cur} ${cd}`;
        const tooltip = hits.length === 1
            ? `High impact ${remMs <= 0 ? 'releasing now' : `in ${cd}`}: ${hits[0].name}`
            : `${hits.length} high-impact events ${remMs <= 0 ? 'now' : `in ${cd}`}: ${hits.map((e) => e.name).join(', ')}`;
        return { text: label, severity, timeUtcMs: bestT, count: hits.length, tooltip };
    }

    function _playChime(severity) {
        if (!_loadCfg().sound) return;
        const AC = root.AudioContext || root.webkitAudioContext;
        if (!AC) return;
        try {
            if (!_audioCtx) _audioCtx = new AC();
            if (_audioCtx.state === 'suspended') _audioCtx.resume?.().catch(() => {});
            const now = _audioCtx.currentTime;
            const notes = severity === 'crit'
                ? [[880, 0, 0.14, 0.09], [880, 0.18, 0.14, 0.09], [1046.5, 0.36, 0.24, 0.1]]
                : (severity === 'warn'
                    ? [[660, 0, 0.16, 0.075], [880, 0.2, 0.22, 0.085]]
                    : [[660, 0, 0.22, 0.06]]);
            for (const [freq, off, dur, peak] of notes) {
                const osc = _audioCtx.createOscillator();
                const g = _audioCtx.createGain();
                osc.type = 'sine';
                osc.frequency.setValueAtTime(freq, now + off);
                g.gain.setValueAtTime(0.0001, now + off);
                g.gain.exponentialRampToValueAtTime(peak, now + off + 0.015);
                g.gain.exponentialRampToValueAtTime(0.0001, now + off + dur);
                osc.connect(g); g.connect(_audioCtx.destination);
                osc.start(now + off); osc.stop(now + off + dur + 0.02);
            }
        } catch (_) {}
    }

    function _sendDesktopNotif(alert) {
        try {
            if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
            const cd = formatCountdownShort(alert.timeUtcMs - Date.now());
            const tag = alert.isTest ? 'tv-ev-test' : `tv-ev-${alert.key}`;
            const n = new Notification(`${cd === 'NOW' ? 'Releasing NOW' : `In ${cd}`} · ${alert.title}`, {
                body: alert.subtitle,
                tag,
                silent: true,
            });
            n.onclick = () => { try { root.focus?.(); _openEventsModal(); n.close(); } catch (_) {} };
            setTimeout(() => { try { n.close(); } catch (_) {} }, 12000);
        } catch (_) {}
    }

    function _activeSym() {
        try {
            const ch = root.tvWidget?.activeChart?.();
            return ch?.symbolExt?.()?.full_name || ch?.symbol?.() || '';
        } catch (_) { return ''; }
    }

    function _openEventsModal() {
        const sym = _activeSym();
        const mkt = typeof root.getMarketStatus === 'function' ? root.getMarketStatus(sym) : null;
        if (root.TVHolidayCalendarModal?.open) root.TVHolidayCalendarModal.open(sym, mkt, { tab: 'events' });
        else if (typeof root.TVLazyLoadFeature === 'function') {
            root.TVLazyLoadFeature('features/holiday_calendar_modal.js?v=20261225hcme', { immediate: true })
                .then(() => root.TVHolidayCalendarModal?.open?.(sym, mkt, { tab: 'events' }))
                .catch(() => {});
        }
    }

    function _ensureCss() {
        if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
        const st = document.createElement('style');
        st.id = STYLE_ID;
        st.textContent = `
            #${HOST_ID} {
                position: fixed; top: 50px; left: 50%; transform: translateX(-50%);
                z-index: 100040; pointer-events: none;
                width: min(368px, calc(100vw - 24px));
                font: 400 12.5px/16px -apple-system,"system-ui","Trebuchet MS",Roboto,sans-serif;
            }
            #${HOST_ID} .tvea-card {
                pointer-events: auto; display: flex; align-items: flex-start; gap: 10px;
                padding: 9px 11px; border-radius: 10px; cursor: pointer;
                background: var(--tv-color-popup-background, #ffffff);
                color: var(--tv-color-popup-element-text, #131722);
                border: 1px solid rgba(120,123,134,0.28);
                border-left: 4px solid #f59e0b;
                box-shadow: 0 8px 26px rgba(0,0,0,0.22);
                animation: tveaIn 0.18s ease-out;
            }
            #${HOST_ID} .tvea-card.warn { border-left-color: #ea580c; }
            #${HOST_ID} .tvea-card.crit { border-left-color: #dc2626; }
            #${HOST_ID} .tvea-dot {
                width: 8px; height: 8px; border-radius: 50%; margin-top: 4px; flex-shrink: 0; background: #f59e0b;
            }
            #${HOST_ID} .tvea-card.warn .tvea-dot { background: #ea580c; }
            #${HOST_ID} .tvea-card.crit .tvea-dot { background: #dc2626; animation: tveaPulse 1.1s ease-in-out infinite; }
            #${HOST_ID} .tvea-main { flex: 1; min-width: 0; }
            #${HOST_ID} .tvea-top { display: flex; align-items: center; gap: 6px; font-weight: 700; font-size: 12.5px; }
            #${HOST_ID} .tvea-title { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex: 1; }
            #${HOST_ID} .tvea-cd {
                font-size: 10.5px; font-weight: 700; padding: 1px 6px; border-radius: 999px;
                background: rgba(245,158,11,0.18); color: #b45309; flex-shrink: 0; font-variant-numeric: tabular-nums;
            }
            #${HOST_ID} .tvea-card.warn .tvea-cd { background: rgba(234,88,12,0.16); color: #c2410c; }
            #${HOST_ID} .tvea-card.crit .tvea-cd { background: rgba(220,38,38,0.16); color: #dc2626; }
            #${HOST_ID} .tvea-sub { font-size: 11px; opacity: 0.72; margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
            #${HOST_ID} .tvea-x {
                border: none; background: transparent; color: inherit; opacity: 0.55;
                font-size: 16px; line-height: 1; padding: 0 2px; cursor: pointer; flex-shrink: 0;
            }
            #${HOST_ID} .tvea-x:hover { opacity: 1; }
            @keyframes tveaIn { from { opacity: 0; transform: translateY(-6px); } to { opacity: 1; transform: translateY(0); } }
            @keyframes tveaPulse { 0%,100% { opacity: 1; } 50% { opacity: 0.35; } }
            @media (prefers-reduced-motion: reduce) { #${HOST_ID} .tvea-card, #${HOST_ID} .tvea-dot { animation: none !important; } }
        `;
        document.head.appendChild(st);
    }

    const _esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

    function dismiss() {
        _activeToast = null;
        if (typeof document !== 'undefined') document.getElementById(HOST_ID)?.remove?.();
    }

    function _renderToast() {
        if (typeof document === 'undefined' || !_activeToast) return;
        const now = Date.now();
        if (now >= _activeToast.expiresAt) { dismiss(); return; }
        _ensureCss();
        let host = document.getElementById(HOST_ID);
        if (!host) { host = document.createElement('div'); host.id = HOST_ID; host.setAttribute('role', 'status'); host.setAttribute('aria-live', 'polite'); document.body.appendChild(host); }
        const cd = _activeToast.isTest ? 'TEST' : formatCountdownShort(_activeToast.timeUtcMs - now);
        const tag = _activeToast.isTest ? 'Sample · click to open Events' : _activeToast.subtitle;
        // Patch countdown in-place when same alert card is mounted so fade-in animation never replays or flickers.
        const existing = host.querySelector('.tvea-card');
        if (existing && existing.dataset.alertKey === String(_activeToast.key)) {
            const cdEl = existing.querySelector('.tvea-cd');
            if (cdEl && cdEl.textContent !== cd) cdEl.textContent = cd;
            const subEl = existing.querySelector('.tvea-sub');
            if (subEl && subEl.textContent !== tag) subEl.textContent = tag;
            return;
        }
        host.innerHTML = `<div class="tvea-card ${_esc(_activeToast.severity)}" data-alert-key="${_esc(_activeToast.key)}">
            <span class="tvea-dot"></span>
            <div class="tvea-main">
                <div class="tvea-top"><span class="tvea-title">${_esc(_activeToast.title)}</span><span class="tvea-cd">${_esc(cd)}</span></div>
                <div class="tvea-sub">${_esc(tag)}</div>
            </div>
            <button type="button" class="tvea-x" aria-label="Dismiss">×</button>
        </div>`;
        host.querySelector('.tvea-x').onclick = (e) => { e.stopPropagation(); dismiss(); };
        host.querySelector('.tvea-card').onclick = () => { dismiss(); _openEventsModal(); };
    }

    function _showAlert(alert, { playSound = true, desktop = true } = {}) {
        const now = Date.now();
        const ttl = alert.isTest ? 6000 : (alert.severity === 'crit' ? Math.max(30000, (alert.timeUtcMs - now) + 30000) : (alert.severity === 'warn' ? 18000 : 12000));
        _activeToast = { ...alert, expiresAt: now + ttl };
        if (typeof document !== 'undefined' && !document.hidden) _renderToast();
        if (playSound) _playChime(alert.severity);
        if (desktop) _sendDesktopNotif(alert);
    }

    function _scheduleNext(delayMs) {
        if (_timer) { clearTimeout(_timer); _timer = null; }
        if (!_installed) return;
        _timer = setTimeout(_tick, Math.max(1000, Math.min(30000, delayMs)));
    }

    function checkNow() {
        const evApi = root.TVMarketEvents;
        const cfg = _loadCfg();
        const sym = _activeSym();
        const raw = evApi?.getRawEvents?.() || [];
        const { toFire, nextMs } = evaluateAlerts(raw, sym, Date.now(), cfg, _firedMem, evApi);
        if (toFire.length) {
            for (const a of toFire) _markFired(a.key);
            // Display the most urgent alert immediately (never stacks multiple overlapping toasts).
            _showAlert(toFire[toFire.length - 1], { playSound: true, desktop: true });
        }
        return nextMs;
    }

    function _tick() {
        const hidden = typeof document !== 'undefined' && document.hidden;
        if (_activeToast) {
            if (Date.now() >= _activeToast.expiresAt) dismiss();
            else if (!hidden) _renderToast();
        }
        const nextMs = checkNow();
        root.TVMarketClosedBadge?.refresh?.();
        if (_activeToast && !hidden) return _scheduleNext(1000);
        if (hidden) return _scheduleNext(30000);
        if (nextMs && (nextMs - Date.now()) <= 90000) return _scheduleNext(2000);
        return _scheduleNext(15000);
    }

    function getFooterChip(sym, nowMs = Date.now()) {
        const evApi = root.TVMarketEvents;
        if (!evApi?.getState?.().available) return null;
        return getUpcomingAlertChip(evApi.getRawEvents?.() || [], sym, nowMs, _loadCfg(), evApi);
    }

    function triggerTestAlert() {
        _showAlert({
            key: 'test',
            stage: 1,
            timeUtcMs: Date.now() + 60000,
            severity: 'crit',
            title: 'USD · High-Impact Event Alert',
            subtitle: 'Preview alert · 15m / 5m / 1m before release',
            isTest: true,
        }, { playSound: true, desktop: true });
        if (_installed) _scheduleNext(1000);
    }

    async function requestDesktopPermission() {
        if (typeof Notification === 'undefined') return 'unsupported';
        if (Notification.permission === 'granted') return 'granted';
        try { return await Notification.requestPermission(); } catch (_) { return 'denied'; }
    }

    function getConfig() { const c = _loadCfg(); return { ...c, stages: [...c.stages] }; }
    function setConfig(patch) {
        const cur = _loadCfg();
        const next = {
            enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : cur.enabled,
            sound: patch.sound !== undefined ? Boolean(patch.sound) : cur.sound,
            scope: patch.scope === 'all' ? 'all' : (patch.scope === 'ticker' ? 'ticker' : cur.scope),
            stages: Array.isArray(patch.stages) && patch.stages.length ? patch.stages : cur.stages,
        };
        _saveCfg(next);
        try { root.dispatchEvent?.(new CustomEvent('tv_calendar_events_updated', { detail: { config: next } })); } catch (_) {}
        if (_installed) _tick();
        return getConfig();
    }

    function _onEvt(e) {
        if (!_installed) return;
        // Skip loading/config echoes to avoid redundant badge refreshes.
        if (e?.detail?.loading || e?.detail?.config) return;
        _tick();
    }

    function _onStorage(e) {
        if (!e || !e.key) return;
        if (e.key === CFG_KEY) {
            _cfg = null;
            _loadCfg();
            try { root.dispatchEvent?.(new CustomEvent('tv_calendar_events_updated', { detail: { config: getConfig(), fromStorage: true } })); } catch (_) {}
            if (_installed) root.TVMarketClosedBadge?.refresh?.();
        } else if (e.key === FIRED_KEY && e.newValue) {
            try {
                const arr = JSON.parse(e.newValue);
                if (Array.isArray(arr)) {
                    for (const k of arr.slice(-MAX_FIRED)) if (typeof k === 'string') _firedMem.add(k);
                    while (_firedMem.size > MAX_FIRED) {
                        const first = _firedMem.values().next().value;
                        if (first === undefined) break;
                        _firedMem.delete(first);
                    }
                }
            } catch (_) {}
        }
    }

    function install() {
        if (_installed) { _tick(); return; }
        _installed = true;
        _loadFired();
        if (!_evtBound && typeof root.addEventListener === 'function') {
            _evtBound = true;
            root.addEventListener('tv_calendar_events_updated', _onEvt);
        }
        if (!_storageBound && typeof root.addEventListener === 'function') {
            _storageBound = true;
            root.addEventListener('storage', _onStorage);
        }
        _tick();
    }

    function destroy() {
        _installed = false;
        if (_timer) { clearTimeout(_timer); _timer = null; }
        if (_evtBound && typeof root.removeEventListener === 'function') {
            root.removeEventListener('tv_calendar_events_updated', _onEvt);
            _evtBound = false;
        }
        if (_storageBound && typeof root.removeEventListener === 'function') {
            root.removeEventListener('storage', _onStorage);
            _storageBound = false;
        }
        dismiss();
    }

    const api = {
        evaluateAlerts, getUpcomingAlertChip, formatCountdownShort,
        getConfig, setConfig, requestDesktopPermission, triggerTestAlert,
        checkNow, getFooterChip, dismiss, install, destroy,
    };
    if (root) root.TVMarketEventAlerts = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
