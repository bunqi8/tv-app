/**
 * Standalone Strategy Backtest Launcher (Zero `<head>` Bytes)
 * ----------------------------------------------------------
 * Lets users pick any local JS strategy script (`TVLocalStore` / `tv_local_indicators`)
 * and any cached symbol + timeframe from `TVBarCache`, then open Strategy Tester
 * cleanly in standalone mode (zero chart clutter) with optional "Plot on chart" toggle.
 */
(function (root) {
    'use strict';

    const MODAL_ID = 'tv-strat-launcher-modal';
    let _paperBtnBound = false;

    function esc(v) {
        return String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
    }

    function listLocalStrategies() {
        const out = new Map();
        const addIfStrategy = (name, code) => {
            const nm = String(name || '').trim();
            const src = String(code || '');
            if (!nm || !src || !/this\.signals\s*=/.test(src)) return;
            if (!out.has(nm.toLowerCase())) out.set(nm.toLowerCase(), nm);
        };
        try {
            const ls = root.TVLocalStore;
            const inds = ls && typeof ls.getIndicators === 'function' ? (ls.getIndicators() || {}) : null;
            if (inds && typeof inds === 'object') {
                Object.entries(inds).forEach(([k, v]) => addIfStrategy((v && v.name) || k, typeof v === 'string' ? v : (v && v.code)));
            }
        } catch (_) {}
        try {
            const raw = root.localStorage && root.localStorage.getItem('tv_local_indicators');
            const parsed = raw ? JSON.parse(raw) : null;
            const arr = Array.isArray(parsed) ? parsed : (parsed && typeof parsed === 'object' ? Object.values(parsed) : []);
            arr.forEach((item) => {
                if (item && typeof item === 'object') addIfStrategy(item.name || item.description, item.code || item.source);
            });
        } catch (_) {}
        return Array.from(out.values()).sort((a, b) => a.localeCompare(b));
    }

    async function listCachedTargets() {
        const bc = root.TVBarCache;
        const rows = [];
        try {
            const all = (bc && typeof bc.listAllCaches === 'function') ? await bc.listAllCaches() : [];
            for (const m of (all || [])) {
                if (!m || !(m.barCount > 0)) continue;
                const sym = String(m.symbol || '').trim();
                const res = String(m.res || '').trim().toUpperCase();
                if (!sym || !res || res === '1T') continue;
                const start = m.spanStartSec ? new Date(m.spanStartSec * 1000).toISOString().slice(0, 10) : '';
                const end = m.spanEndSec ? new Date(m.spanEndSec * 1000).toISOString().slice(0, 10) : '';
                const isFyers = String(m.broker || '').toUpperCase().startsWith('FYERS');
                const fullSym = sym.includes(':') ? sym : (isFyers ? `NSE:${sym}` : sym);
                rows.push({
                    value: `${fullSym}|${res}`,
                    symbol: fullSym,
                    resolution: res,
                    label: `${fullSym} · ${res} (${Number(m.barCount || 0).toLocaleString()} bars${start ? ` · ${start}→${end}` : ''})`,
                    barCount: Number(m.barCount || 0),
                });
            }
        } catch (_) {}
        rows.sort((a, b) => b.barCount - a.barCount);
        return rows;
    }

    async function openModal() {
        if (typeof document === 'undefined') return null;
        const old = document.getElementById(MODAL_ID);
        if (old) old.remove();

        const scripts = listLocalStrategies();
        const targets = await listCachedTargets();
        const curChart = (() => {
            try {
                const ch = root.tvWidget?.activeChart?.();
                return { sym: ch?.symbol?.() || '', res: ch?.resolution?.() || '5' };
            } catch (_) { return { sym: '', res: '5' }; }
        })();

        const ov = document.createElement('div');
        ov.id = MODAL_ID;
        ov.style.cssText = 'position:fixed;inset:0;z-index:100125;background:rgba(15,23,42,.55);display:flex;align-items:center;justify-content:center;padding:12px;font-family:-apple-system,BlinkMacSystemFont,Roboto,sans-serif;';
        const targetOpts = targets.length
            ? targets.map((t) => `<option value="${esc(t.value)}">${esc(t.label)}</option>`).join('')
            : (curChart.sym ? `<option value="${esc(curChart.sym)}|${esc(curChart.res)}">${esc(curChart.sym)} · ${esc(curChart.res)} (current chart)</option>` : '<option value="">No cached tickers found</option>');
        const scriptOpts = scripts.length
            ? scripts.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join('')
            : '<option value="">No local scripts with this.signals()</option>';

        ov.innerHTML = `<div style="width:460px;max-width:95vw;background:#fff;color:#0f172a;border-radius:10px;border:1px solid #cbd5e1;box-shadow:0 20px 50px rgba(0,0,0,.3);overflow:hidden;">
            <div style="display:flex;justify-content:space-between;align-items:center;padding:10px 14px;border-bottom:1px solid #e2e8f0;background:#f8fafc;">
                <strong style="font-size:13px;">\u{1F9EA} Backtest Strategy (Standalone)</strong>
                <button type="button" id="tv-sl-close" style="border:1px solid #cbd5e1;background:#fff;border-radius:5px;padding:2px 8px;cursor:pointer;font-size:12px;">Close</button>
            </div>
            <div style="padding:14px;display:flex;flex-direction:column;gap:11px;font-size:12px;">
                <label style="display:flex;flex-direction:column;gap:4px;">
                    <span style="font-weight:600;color:#334155;">Local Strategy Script</span>
                    <select id="tv-sl-script" style="height:30px;padding:0 8px;border:1px solid #cbd5e1;border-radius:6px;background:#fff;font-size:12px;">${scriptOpts}</select>
                </label>
                <label style="display:flex;flex-direction:column;gap:4px;">
                    <span style="font-weight:600;color:#334155;">Cached Symbol &amp; Timeframe</span>
                    <select id="tv-sl-target" style="height:30px;padding:0 8px;border:1px solid #cbd5e1;border-radius:6px;background:#fff;font-size:12px;">${targetOpts}</select>
                </label>
                <label style="display:flex;align-items:center;gap:6px;font-size:11.5px;color:#475569;cursor:pointer;">
                    <input type="checkbox" id="tv-sl-plot" />
                    Also plot indicator on the current chart
                </label>
                <div style="font-size:11px;color:#64748b;line-height:1.45;">
                    Runs headless over <strong>All Cached</strong> bars into a clean <code>\u{1F9EA} Temp Paper</code> account. Locked to your selected symbol/TF until you click <strong>✕ Close</strong>.
                </div>
                <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:4px;">
                    <button type="button" id="tv-sl-cancel" style="height:30px;padding:0 12px;border:1px solid #cbd5e1;border-radius:6px;background:#fff;cursor:pointer;font-size:12px;">Cancel</button>
                    <button type="button" id="tv-sl-run" ${!scripts.length ? 'disabled' : ''} style="height:30px;padding:0 14px;border:none;border-radius:6px;background:#2563eb;color:#fff;font-weight:700;cursor:pointer;font-size:12px;">Run Backtest</button>
                </div>
            </div>
        </div>`;

        document.body.appendChild(ov);
        const close = () => ov.remove();
        ov.querySelector('#tv-sl-close').onclick = close;
        ov.querySelector('#tv-sl-cancel').onclick = close;
        ov.onclick = (e) => { if (e.target === ov) close(); };
        ov.querySelector('#tv-sl-run').onclick = async () => {
            const stratName = ov.querySelector('#tv-sl-script').value;
            const targetVal = ov.querySelector('#tv-sl-target').value;
            const shouldPlot = Boolean(ov.querySelector('#tv-sl-plot').checked);
            if (!stratName || !targetVal) return;
            const [symbol, resolution] = targetVal.split('|');
            close();
            if (shouldPlot) {
                try {
                    const ch = root.tvWidget?.activeChart?.();
                    if (ch && typeof ch.createStudy === 'function' && !ch.getAllStudies().some((s) => s.name === stratName)) {
                        await ch.createStudy(stratName, false, false);
                    }
                } catch (_) {}
            }
            if (root.TVStrategyTesterBridge && typeof root.TVStrategyTesterBridge.openStandaloneTest === 'function') {
                await root.TVStrategyTesterBridge.openStandaloneTest(stratName, symbol, resolution, { plotted: shouldPlot });
            }
        };
        return ov;
    }

    function injectPaperLauncherButton() {
        if (typeof document === 'undefined') return false;
        const bp = root.TVBrokerPanel;
        const slot = (bp && bp.slots && typeof bp.slots.get === 'function' && bp.slots.get('paper'))
            || document.getElementById('tv-dock-slot-paper');
        const host = slot && slot.querySelector('.tv-bp-filter-row, .tv-bp-subtabs');
        if (!host || host.querySelector('#tv-open-strat-launcher-btn')) return false;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.id = 'tv-open-strat-launcher-btn';
        btn.className = 'tv-bp-btn';
        btn.title = 'Run a standalone strategy backtest over any cached ticker/TF (optional plot on chart)';
        btn.style.cssText = 'height:24px;padding:0 9px;border-radius:6px;border:1px solid rgba(37,99,235,0.4);background:rgba(37,99,235,0.08);color:#1d4ed8;font-size:11px;font-weight:700;cursor:pointer;white-space:nowrap;';
        btn.textContent = '+ Test Strategy';
        btn.onclick = (e) => { e.stopPropagation(); openModal(); };
        host.insertBefore(btn, host.firstChild);
        return true;
    }

    let _slotObserver = null;
    function watchPaperSlot() {
        if (_slotObserver || typeof MutationObserver === 'undefined' || typeof document === 'undefined') return;
        const slot = document.getElementById('tv-dock-slot-paper');
        if (!slot) return;
        _slotObserver = new MutationObserver(() => {
            if (!slot.querySelector('#tv-open-strat-launcher-btn')) injectPaperLauncherButton();
        });
        _slotObserver.observe(slot, { childList: true, subtree: true });
    }

    function init() {
        if (_paperBtnBound || typeof document === 'undefined') return;
        _paperBtnBound = true;
        injectPaperLauncherButton();
        watchPaperSlot();
        root.addEventListener('tv_paper_state_updated', () => { watchPaperSlot(); injectPaperLauncherButton(); });
        root.addEventListener('tv_bottom_dock_tab_changed', () => { watchPaperSlot(); injectPaperLauncherButton(); });
        setTimeout(() => { watchPaperSlot(); injectPaperLauncherButton(); }, 1500);
    }

    const api = { listLocalStrategies, listCachedTargets, openModal, injectPaperLauncherButton, init };
    if (root) root.TVStrategyLauncher = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
