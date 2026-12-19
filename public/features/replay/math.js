/**
 * Pure Bar Replay Math, Resolution Formatting, Speed Slider & Hold Ramp Calculations
 * UMD export: usable in browser (`window.TVReplayMath`) and directly in `node --test`.
 */
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) {
        module.exports = api;
    }
    if (root) {
        root.TVReplayMath = api;
    }
})(typeof globalThis !== 'undefined' ? globalThis : window, function () {
    'use strict';

    const SPEED_STEPS = [
        { val: 5000, label: '5000x', desc: '5000 upd/s (max)',   intervalMs: 25,    batch: 125 },
        { val: 2500, label: '2500x', desc: '2500 upd/s (ultra)', intervalMs: 25,    batch: 63 },
        { val: 1000, label: '1000x', desc: '1000 upd/s (ultra)', intervalMs: 32,    batch: 32 },
        { val: 500,  label: '500x',  desc: '500 upd/s (turbo)',  intervalMs: 40,    batch: 20 },
        { val: 250,  label: '250x',  desc: '250 upd/s (fast)',   intervalMs: 40,    batch: 10 },
        { val: 100,  label: '100x',  desc: '100 upd/s (fast)',   intervalMs: 40,    batch: 4 },
        { val: 50,   label: '50x',   desc: '50 upd/s',           intervalMs: 40,    batch: 2 },
        { val: 25,   label: '25x',   desc: '25 upd/s',           intervalMs: 40,    batch: 1 },
        { val: 10,   label: '10x',   desc: '10 upd per 1 sec',   intervalMs: 100,   batch: 1 },
        { val: 7,    label: '7x',    desc: '7 upd per 1 sec',    intervalMs: 143,   batch: 1 },
        { val: 5,    label: '5x',    desc: '5 upd per 1 sec',    intervalMs: 200,   batch: 1 },
        { val: 3,    label: '3x',    desc: '3 upd per 1 sec',    intervalMs: 333,   batch: 1 },
        { val: 1,    label: '1x',    desc: '1 upd per 1 sec',    intervalMs: 1000,  batch: 1 },
        { val: 0.5,  label: '0.5x',  desc: '1 upd per 2 sec',    intervalMs: 2000,  batch: 1 },
        { val: 0.3,  label: '0.3x',  desc: '1 upd per 3 sec',    intervalMs: 3000,  batch: 1 },
        { val: 0.2,  label: '0.2x',  desc: '1 upd per 5 sec',    intervalMs: 5000,  batch: 1 },
        { val: 0.1,  label: '0.1x',  desc: '1 upd per 10 sec',   intervalMs: 10000, batch: 1 }
    ];

    const MAX_REPLAY_SPEED = 5000;
    const MIN_REPLAY_SPEED = 0.1;
    const MIN_SLIDER_BARS_PER_SEC = 0.1;
    const MAX_SLIDER_BARS_PER_SEC = 250;
    const DEFAULT_SPEED_IDX = SPEED_STEPS.findIndex(s => s.val === 10);

    const IST_OFFSET_MS = 19800000;
    const TAB_REPLAY_SESSION_KEY = 'tv_tab_replay_session_v1';
    const REPLAY_PREFS_KEY = 'tv_bar_replay_prefs_v1';
    const REPLAY_HOLD_DEFAULTS_KEY = 'tv_bar_replay_hold_defaults_v1';
    const DEFAULT_HOLD_BACK_BPS = 10;
    const DEFAULT_HOLD_FWD_BPS = 25;
    const MIN_HOLD_BPS = 1;
    const MAX_HOLD_BPS = 250;

    const DEFAULT_SUPPORTED_INTERVALS = [
        '1T', '10T', '100T', '1000T', '1S', '5S', '10S', '15S', '30S', '45S',
        '1', '2', '3', '5', '10', '15', '30', '60', '120', '240', 'D', 'W', 'M'
    ];

    const SVG = {
        headerReplay: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28"><path fill="none" stroke="currentColor" d="M13.5 20V9l-6 5.5 6 5.5zM21.5 20V9l-6 5.5 6 5.5z"></path></svg>',
        selectBar: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28"><path fill="currentColor" fill-rule="evenodd" d="M10 6H8v16h2V6ZM8 5a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h2a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1H8Zm15 9.5h-6V19l-5-5 5-5v4.5h6v1Zm-9.586-.5L16 11.414v5.172L13.414 14Z"></path></svg>',
        dateCalendar: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none"><rect x="6.5" y="7.5" width="15" height="14" rx="2" stroke="currentColor" stroke-width="1.2"></rect><path stroke="currentColor" stroke-width="1.2" stroke-linecap="round" d="M10 5.5v3M18 5.5v3M6.5 11.5h15M18 16.5h-7.5M13.2 13.8 10.2 16.5l3 2.7"></path></svg>',
        firstDate: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none"><circle cx="9.5" cy="20.5" r="2" stroke="currentColor" stroke-width="1.2"></circle><path stroke="currentColor" stroke-width="1.2" stroke-linecap="round" d="M11.5 20.5h9M9.5 18.5V6.5"></path><path stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" d="M9.5 7.5c2.2-1 4.2.8 6.4 0 .9-.3 1.8-.3 2.6.2v6c-.8-.5-1.7-.5-2.6-.2-2.2.8-4.2-1-6.4 0"></path></svg>',
        randomBar: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none"><rect x="6.5" y="8.5" width="13" height="13" rx="2.5" stroke="currentColor" stroke-width="1.2"></rect><circle cx="10.2" cy="12.2" r="1" fill="currentColor"></circle><circle cx="13" cy="15" r="1" fill="currentColor"></circle><circle cx="15.8" cy="17.8" r="1" fill="currentColor"></circle><path stroke="currentColor" stroke-width="1.1" stroke-linejoin="round" d="m20.5 4.5.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z"></path></svg>',
        caret: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 8" width="12" height="6"><path fill="currentColor" d="M0 1.475l7.396 6.04.596.485.593-.49L16 1.39 14.807 0 7.393 6.122 8.58 6.12 1.186.08z"></path></svg>',
        play: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28"><path fill="currentColor" fill-rule="evenodd" d="m10.997 6.93 7.834 6.628a.58.58 0 0 1 0 .88l-7.834 6.627c-.359.303-.897.04-.897-.44V7.37c0-.48.538-.743.897-.44Zm8.53 5.749a1.741 1.741 0 0 1 0 2.637l-7.834 6.628c-1.076.91-2.692.119-2.692-1.319V7.37c0-1.438 1.616-2.23 2.692-1.319l7.834 6.628Z"></path></svg>',
        pause: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28"><path fill="currentColor" fill-rule="evenodd" d="M9 7h3v14H9V7Zm7 0h3v14h-3V7Z"></path></svg>',
        backward: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28"><path fill="currentColor" fill-rule="evenodd" d="M8 6v16H7V6h1Zm3.908 7.628 6.258-5.632a.5.5 0 0 1 .834.372v11.264a.5.5 0 0 1-.834.372l-6.258-5.632a.5.5 0 0 1 0-.744Zm-.67 1.487a1.5 1.5 0 0 1 0-2.23l6.259-5.632C18.462 6.384 20 7.07 20 8.368v11.264c0 1.299-1.538 1.984-2.503 1.115l-6.258-5.632Z"></path></svg>',
        forward: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28"><path fill="currentColor" fill-rule="evenodd" d="M20 6v16h1V6h-1Zm-3.908 7.628L9.834 7.996A.5.5 0 0 0 9 8.368v11.264a.5.5 0 0 0 .834.372l6.258-5.632a.5.5 0 0 0 0-.744Zm.67 1.487a1.5 1.5 0 0 0 0-2.23l-6.259-5.632C9.538 6.384 8 7.07 8 8.368v11.264c0 1.299 1.538 1.984 2.503 1.115l6.258-5.632Z"></path></svg>',
        keepView: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28" fill="none"><rect x="6.5" y="7.5" width="15" height="13" rx="2" stroke="currentColor" stroke-width="1.3"/><path stroke="currentColor" stroke-width="1.3" stroke-linecap="round" d="M10 11.5v-1.2h1.2M18 11.5v-1.2h-1.2M10 16.5v1.2h1.2M18 16.5v1.2h-1.2"/><circle cx="14" cy="14" r="1.6" fill="currentColor"/></svg>',
        realtime: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28" width="28" height="28"><path fill="currentColor" fill-rule="evenodd" d="M18 22V6h1v16h-1ZM8.834 7.996l6.258 5.632a.5.5 0 0 1 0 .744l-6.258 5.632A.5.5 0 0 1 8 19.632V8.368a.5.5 0 0 1 .834-.372Zm6.927 4.89a1.5 1.5 0 0 1 0 2.229l-6.258 5.632C8.538 21.616 7 20.93 7 19.632V8.368C7 7.07 8.538 6.384 9.503 7.253l6.258 5.632ZM21 6v16h1V6h-1Z"></path></svg>',
        close: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 17 17" width="15" height="15" fill="currentColor"><path d="m.58 1.42.82-.82 15 15-.82.82z"></path><path d="m.58 15.58 15-15 .82.82-15 15z"></path></svg>',
        scissors: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><line x1="20" y1="4" x2="8.12" y2="15.88"/><line x1="14.47" y1="14.48" x2="20" y2="20"/><line x1="8.12" y1="8.12" x2="12" y2="12"/></svg>'
    };

    function speedValToSliderPos(val, bounds = null) {
        const minR = Math.max(MIN_REPLAY_SPEED, Number(bounds?.minRateX || MIN_REPLAY_SPEED));
        const maxR = Math.min(MAX_REPLAY_SPEED, Math.max(minR * 1.05, Number(bounds?.maxRateX || MAX_SLIDER_BARS_PER_SEC)));
        const v = Math.min(maxR, Math.max(minR, Number(val || 1)));
        const ratio = maxR / minR;
        if (!(ratio > 1.0001)) return 0;
        return Math.round((Math.log(v / minR) / Math.log(ratio)) * 1000);
    }

    function sliderPosToSpeedVal(pos, bounds = null) {
        const p = Math.min(1000, Math.max(0, Number(pos || 0))) / 1000;
        const minR = Math.max(MIN_REPLAY_SPEED, Number(bounds?.minRateX || MIN_REPLAY_SPEED));
        const maxR = Math.min(MAX_REPLAY_SPEED, Math.max(minR * 1.05, Number(bounds?.maxRateX || MAX_SLIDER_BARS_PER_SEC)));
        const raw = minR * Math.pow(maxR / minR, p);
        if (raw < 1) return Math.round(raw * 10) / 10;
        if (raw < 10) return raw < 3 ? Math.round(raw * 2) / 2 : Math.round(raw);
        if (raw < 100) return Math.round(raw);
        if (raw < 500) return Math.round(raw / 5) * 5;
        if (raw < 1500) return Math.round(raw / 25) * 25;
        return Math.min(MAX_REPLAY_SPEED, Math.round(raw / 50) * 50);
    }

    function formatSpeedMeta(val) {
        const v = Math.min(MAX_REPLAY_SPEED, Math.max(MIN_REPLAY_SPEED, Number(val || 1)));
        const preset = SPEED_STEPS.find(s => Math.abs(s.val - v) < 1e-6);
        if (preset) return preset;
        const label = v >= 10 ? `${Math.round(v)}x` : `${Number(v.toFixed(1))}x`;
        let desc;
        if (v >= 20) desc = `${v >= 10 ? Math.round(v) : Number(v.toFixed(1))} upd/s${v >= 5000 ? ' (max)' : (v >= 1000 ? ' (ultra)' : (v >= 500 ? ' (turbo)' : ''))}`;
        else if (v >= 1) desc = `${Number(v.toFixed(1)).toString().replace(/\.0$/, '')} upd per 1 sec`;
        else desc = `1 upd per ${Math.max(1, Math.round(1 / v))} sec`;
        return { val: v, label, desc };
    }

    function sanitizeHoldMaxBps(val, fallback) {
        const n = Number(val);
        if (!Number.isFinite(n) || n <= 0) return fallback;
        return Math.max(MIN_HOLD_BPS, Math.min(MAX_HOLD_BPS, Math.round(n)));
    }

    function calcStepHoldPaceRate(dir, repeatElapsedMs = 0, holdDefaults = null) {
        const rampMs = 5500;
        const t = Math.min(1, Math.max(0, Number(repeatElapsedMs || 0)) / rampMs);
        const eased = Math.pow(t, 1.35);
        const minBps = 1;
        const backDef = sanitizeHoldMaxBps(holdDefaults?.backMaxBps, DEFAULT_HOLD_BACK_BPS);
        const fwdDef = sanitizeHoldMaxBps(holdDefaults?.fwdMaxBps, DEFAULT_HOLD_FWD_BPS);
        const maxBps = Math.max(minBps, dir === 'back' ? backDef : fwdDef);
        return Number((minBps * Math.pow(maxBps / minBps, eased)).toFixed(2));
    }

    function calcStepHoldIntervalMs(dir, repeatElapsedMs = 0, holdDefaults = null) {
        const rate = Math.max(1, calcStepHoldPaceRate(dir, repeatElapsedMs, holdDefaults));
        return Math.max(10, Math.round(1000 / rate));
    }

    function escHtml(v) {
        return String(v == null ? '' : v)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    const MCX_COMM_RE = /^(?:GOLD(?:M|GUINEA|PETAL|TEN)?|SILVER(?:M|MIC)?|CRUDEOILM?|NATURALGAS|NATGASMINI|COPPER|ZINC(?:MINI)?|LEAD(?:MINI)?|ALUM(?:INIUM|INI)|NICKEL)\d/i;
    const BSE_IDX_FNO_RE = /^(?:SENSEX|BANKEX|BSE\d*)(?:\d|-INDEX|$)/i;
    const KNOWN_IND_EXCH = /^(?:NSE|BSE|MCX|NFO|BFO|CDS)$/i;

    function inferIndianExchange(sym, fallback = '') {
        const s = String(sym || '').trim().toUpperCase().replace(/^(?:FYERS|PAPER):/i, '');
        if (!s) return fallback;
        const colonIdx = s.indexOf(':');
        if (colonIdx > 0) {
            const pfx = s.slice(0, colonIdx);
            const body = s.slice(colonIdx + 1);
            if (pfx === 'NSE' && MCX_COMM_RE.test(body) && /(?:FUT|\d+(?:CE|PE))$/i.test(body)) return 'MCX';
            if (KNOWN_IND_EXCH.test(pfx)) return pfx;
            return pfx;
        }
        if (MCX_COMM_RE.test(s) && /(?:FUT|\d+(?:CE|PE))$/i.test(s)) return 'MCX';
        if (BSE_IDX_FNO_RE.test(s) && (/-INDEX$/i.test(s) || /(?:FUT|\d+(?:CE|PE))$/i.test(s))) return 'BSE';
        if (/-INDEX$/i.test(s) || /(?:FUT|\d+(?:CE|PE))$/i.test(s)) return 'NSE';
        return fallback;
    }

    function fullSymName(symOrInfo, fallbackExch = '') {
        if (symOrInfo && typeof symOrInfo === 'object') {
            const raw = String(symOrInfo.ticker || symOrInfo.full_name || symOrInfo.name || '').trim();
            const bare = cleanSymName(raw);
            if (!bare) return '';
            const explicitPfx = raw.includes(':') ? raw.split(':')[0].toUpperCase() : '';
            const ex = inferIndianExchange(raw, String(symOrInfo.exchange || fallbackExch || explicitPfx || '').trim().toUpperCase());
            if (ex && (ex === 'MCX' || ex === 'BSE' || ex === 'NSE' || ex === 'NFO' || ex === 'BFO' || ex === 'CDS')) {
                if (explicitPfx === 'NSE' && ex === 'MCX') return `MCX:${bare}`;
                return raw.includes(':') ? `${explicitPfx}:${bare}` : `${ex}:${bare}`;
            }
            return raw.includes(':') ? `${explicitPfx}:${bare}` : (ex ? `${ex}:${bare}` : bare);
        }
        const raw = String(symOrInfo || '').trim().replace(/^(?:FYERS|PAPER):/i, '');
        if (!raw) return '';
        const bare = cleanSymName(raw);
        if (!bare) return '';
        const ex = inferIndianExchange(raw, String(fallbackExch || '').trim().toUpperCase());
        if (raw.includes(':')) {
            const pfx = raw.split(':')[0].toUpperCase();
            return (pfx === 'NSE' && ex === 'MCX') ? `MCX:${bare}` : `${pfx}:${bare}`;
        }
        return ex ? `${ex}:${bare}` : bare;
    }

    function cleanSymName(sym) {
        return String(sym || '').split(':').pop().toUpperCase().trim();
    }

    function resolutionToSec(res) {
        const s = String(res || '60').toUpperCase().trim();
        if (s === 'D' || s === '1D') return 86400;
        if (s === 'W' || s === '1W') return 7 * 86400;
        if (s === 'M' || s === '1M') return 30 * 86400;
        if (s.endsWith('T')) {
            const t = Math.max(1, parseInt(s, 10) || 1);
            return Math.min(0.99, t * 0.0005);
        }
        if (s.endsWith('S')) return Math.max(1, parseInt(s, 10) || 15);
        const mins = parseInt(s, 10);
        return (!isNaN(mins) && mins > 0) ? mins * 60 : 3600;
    }

    function resolutionLabel(res) {
        const s = String(res || '60').toUpperCase().trim();
        if (s === 'AUTO') return 'Auto';
        if (s === 'D' || s === '1D') return '1D';
        if (s === 'W' || s === '1W') return '1W';
        if (s === 'M' || s === '1M') return '1M';
        if (s.endsWith('T')) return `${Math.max(1, parseInt(s, 10) || 1)}T`;
        if (s.endsWith('S')) return `${parseInt(s, 10) || 1}s`;
        const m = parseInt(s, 10);
        if (!isNaN(m) && m >= 60 && m % 60 === 0) return `${m / 60}h`;
        if (!isNaN(m)) return `${m}m`;
        return s;
    }

    function bucketStartMs(barMs, resolution, anchorOffsetMs = 0) {
        const s = String(resolution || '60').toUpperCase().trim();
        if (s.endsWith('T')) return Number(barMs);
        if (s === 'D' || s === '1D') {
            const d = new Date(barMs); d.setUTCHours(0, 0, 0, 0); return d.getTime();
        }
        if (s === 'W' || s === '1W') {
            const d = new Date(barMs);
            const day = d.getUTCDay();
            d.setUTCDate(d.getUTCDate() + (day === 0 ? -6 : 1 - day));
            d.setUTCHours(0, 0, 0, 0);
            return d.getTime();
        }
        if (s === 'M' || s === '1M') {
            const d = new Date(barMs); d.setUTCDate(1); d.setUTCHours(0, 0, 0, 0); return d.getTime();
        }
        const stepMs = resolutionToSec(resolution) * 1000;
        const off = Number.isFinite(anchorOffsetMs) ? anchorOffsetMs : 0;
        return Math.floor((barMs - off) / stepMs) * stepMs + off;
    }

    function toIstShiftedDate(ms) {
        return new Date(Number(ms) + IST_OFFSET_MS);
    }

    function fmtAxisDate(ms) {
        if (!(ms > 0)) return '';
        const d = toIstShiftedDate(ms);
        const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
        const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        const p = (n) => String(n).padStart(2, '0');
        return `${days[d.getUTCDay()]} ${p(d.getUTCDate())} ${months[d.getUTCMonth()]} '${String(d.getUTCFullYear()).slice(-2)}  ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
    }

    function fmtIstClock(ms, withSec = false) {
        if (!(ms > 0)) return 'Select bar';
        const d = toIstShiftedDate(ms);
        const p = (n) => String(n).padStart(2, '0');
        const sec = d.getUTCSeconds();
        const showSec = Boolean(withSec || sec !== 0);
        return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}${showSec ? `:${p(sec)}` : ''} IST`;
    }

    function parseIstIsoToSec(raw) {
        if (!raw) return 0;
        const ms = Date.parse(raw.endsWith('Z') ? raw : (raw + ':00Z'));
        if (!Number.isFinite(ms)) return 0;
        return Math.floor((ms - IST_OFFSET_MS) / 1000);
    }

    function formatCompactBarPace(sec, verbose = false) {
        if (!Number.isFinite(sec) || sec <= 0) return '—';
        if (sec < 0.5) {
            const bps = 1 / sec;
            const str = bps >= 10 ? String(Math.round(bps)) : String(Number(bps.toFixed(1)));
            return verbose ? `${str} bars/s` : `${str}b/s`;
        }
        let dur;
        if (sec < 1) dur = `${Number(sec.toFixed(1))}s`;
        else if (sec < 60) dur = `${sec >= 10 ? Math.round(sec) : Number(sec.toFixed(1))}s`;
        else if (sec < 3600) dur = `${Number((sec / 60).toFixed(1))}m`;
        else dur = `${Number((sec / 3600).toFixed(1))}h`;
        return verbose ? `${dur}/bar` : dur;
    }

    return {
        SPEED_STEPS,
        MAX_REPLAY_SPEED,
        MIN_REPLAY_SPEED,
        MIN_SLIDER_BARS_PER_SEC,
        MAX_SLIDER_BARS_PER_SEC,
        DEFAULT_SPEED_IDX,
        IST_OFFSET_MS,
        TAB_REPLAY_SESSION_KEY,
        REPLAY_PREFS_KEY,
        REPLAY_HOLD_DEFAULTS_KEY,
        DEFAULT_HOLD_BACK_BPS,
        DEFAULT_HOLD_FWD_BPS,
        MIN_HOLD_BPS,
        MAX_HOLD_BPS,
        DEFAULT_SUPPORTED_INTERVALS,
        SVG,
        speedValToSliderPos,
        sliderPosToSpeedVal,
        formatSpeedMeta,
        sanitizeHoldMaxBps,
        calcStepHoldPaceRate,
        calcStepHoldIntervalMs,
        escHtml,
        cleanSymName,
        inferIndianExchange,
        fullSymName,
        resolutionToSec,
        resolutionLabel,
        bucketStartMs,
        toIstShiftedDate,
        fmtAxisDate,
        fmtIstClock,
        parseIstIsoToSec,
        formatCompactBarPace
    };
});
