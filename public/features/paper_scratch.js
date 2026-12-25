/**
 * Tab-Local Scratch Paper Account (`window.TVPaperScratch`)
 * -------------------------------------------------------
 * Instant zero-spam paper sandbox bound strictly to THIS browser tab + active
 * `(broker/server, symbol)`. Timeframe switches stay seamless (manual Paper trading).
 *   - Distinct ID prefix `paper_scratch_*` (NOT `paper_temp_*`) so live tick fills,
 *     SL/TP, margin, Replay & Live scopes work 100% identically to real Paper accounts.
 *   - Zero `localStorage` writes (zero cross-tab IPC / Tag 14), zero IndexedDB rows,
 *     zero Gist/HF sync, invisible to other tabs & `All Accounts`.
 *   - Persisted solely in tab-local `sessionStorage` so accidental F5 reload keeps
 *     the scratch trades inside this tab, and closing the tab discards it cleanly.
 */
(function (root) {
    'use strict';

    const SCRATCH_PREFIX = 'paper_scratch_';
    const SS_KEY = 'tv_paper_scratch_state_v1';
    const CSS_ID = 'tv-paper-scratch-css';
    const BAR_ID = 'tv-scratch-inline-bar';
    const PROMPT_ID = 'tv-scratch-switch-bar';
    const MAX_SS_BYTES = 260000;

    let _persistTimer = null;
    let _ctxTimer = null;
    let _observer = null;
    let _inObs = false;
    let _wired = false;
    let _pendingSwitchCtx = null;
    let _dismissedCtxKey = '';

    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const isScratchId = (id) => String(id || '').startsWith(SCRATCH_PREFIX);

    function getTabScratchId(pt = null) {
        const engine = pt || root.PaperTrading;
        const tabRaw = String(engine?.getTabId?.() || 'tab').replace(/[^a-z0-9_-]/gi, '').slice(0, 18) || 'tab';
        return `${SCRATCH_PREFIX}${tabRaw}`;
    }

    function cleanSymPart(raw) {
        const s = String(raw || '').trim();
        const i = s.indexOf(':');
        return (i >= 0 ? s.slice(i + 1) : s).toUpperCase();
    }

    function getCurrentChartCtx() {
        let rawSym = '';
        try { rawSym = String(root.tvWidget?.activeChart?.()?.symbol?.() || '').trim(); } catch (_) {}
        const cleanSym = cleanSymPart(rawSym);
        const exchange = rawSym.includes(':') ? rawSym.split(':')[0].toUpperCase() : '';
        const isIndian = /^(NSE|BSE|MCX)$/i.test(exchange) || /NIFTY|SENSEX|BANKEX/i.test(cleanSym);
        const fAcc = isIndian ? root.FyersAPI?.getActiveAccount?.() : null;
        const mAcc = !isIndian ? root.MT5API?.getActiveAccount?.() : null;
        const server = isIndian
            ? 'FYERS'
            : String(mAcc?.server || mAcc?.broker_name || (exchange || 'MT5')).trim();
        const brokerKey = isIndian ? 'fyers' : 'mt5';
        const currency = isIndian ? 'INR' : 'USD';
        return { rawSym, cleanSym, exchange, server, brokerKey, currency };
    }

    function ctxMatches(acc, ctx) {
        if (!acc || !ctx) return true;
        const aSym = cleanSymPart(acc.boundSymbol || '');
        const aSrv = String(acc.boundServer || '').trim().toLowerCase();
        const cSym = cleanSymPart(ctx.cleanSym || '');
        const cSrv = String(ctx.server || '').trim().toLowerCase();
        if (!aSym || !cSym) return true;
        return aSym === cSym && (!aSrv || !cSrv || aSrv === cSrv);
    }

    function buildScratchMeta(id, ctx) {
        const symLbl = ctx.cleanSym || 'Chart';
        return {
            id,
            name: `Scratch · ${symLbl}`,
            ephemeral: true,
            scratch: true,
            boundSymbol: ctx.cleanSym || '',
            boundServer: ctx.server || '',
            boundBrokerKey: ctx.brokerKey || '',
            currency: ctx.currency || 'USD',
            initialBalance: 100000,
            leverage: 100,
            commissionPerLot: 0,
            feeMode: 'custom_lot',
            executionMode: 'hybrid',
            spreadPips: 0,
            replayPermission: 'both_isolated',
            tickerMode: 'all',
            allowedTickers: [],
            brokerBindMode: 'any_broker',
            boundAccountId: '',
            createdAt: Date.now(),
        };
    }

    function hasActivity(id, pt = null) {
        const engine = pt || root.PaperTrading;
        if (!engine || !id) return false;
        for (const sc of ['main', 'replay', 'backtest']) {
            const key = `${id}::${sc}`;
            const hot = engine._hotCache?.[key];
            if (hot && ((hot.positions?.length || 0) > 0 || (hot.orders?.length || 0) > 0)) return true;
            const hist = engine._historyMemCache?.get?.(key);
            if (Array.isArray(hist) && hist.length > 0) return true;
        }
        return false;
    }

    function computeStatsFromRows(rows) {
        let wins = 0, losses = 0, grossProfit = 0, grossLoss = 0, netProfit = 0, running = 0, peak = 0, maxDrawdown = 0;
        const asc = (Array.isArray(rows) ? rows : []).slice().reverse();
        for (const r of asc) {
            const p = Number(r?.profit || 0);
            netProfit += p;
            if (p >= 0) { wins++; grossProfit += p; } else { losses++; grossLoss += Math.abs(p); }
            running += p;
            if (running > peak) peak = running;
            const dd = peak - running;
            if (dd > maxDrawdown) maxDrawdown = dd;
        }
        const totalTrades = asc.length;
        return {
            totalTrades, wins, losses,
            netProfit: Number(netProfit.toFixed(2)),
            grossProfit: Number(grossProfit.toFixed(2)),
            grossLoss: Number(grossLoss.toFixed(2)),
            maxDrawdown: Number(maxDrawdown.toFixed(2)),
            winRate: totalTrades > 0 ? Number(((wins / totalTrades) * 100).toFixed(1)) : 0,
            profitFactor: grossLoss > 0 ? Number((grossProfit / grossLoss).toFixed(2)) : (grossProfit > 0 ? 99 : 0),
        };
    }

    function computeStats(accountId, scope = 'main') {
        const pt = root.PaperTrading;
        const rows = pt?._historyMemCache?.get?.(`${accountId}::${scope}`) || [];
        return computeStatsFromRows(rows);
    }

    function readSession() {
        try {
            if (typeof sessionStorage === 'undefined') return null;
            const raw = sessionStorage.getItem(SS_KEY);
            return raw ? JSON.parse(raw) : null;
        } catch (_) { return null; }
    }

    function clearSession() {
        try { if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(SS_KEY); } catch (_) {}
    }

    function persistNow(id = null) {
        const pt = root.PaperTrading;
        if (!pt || typeof sessionStorage === 'undefined') return false;
        const sid = id && isScratchId(id) ? String(id) : getTabScratchId(pt);
        const acc = pt._meta?.accounts?.find((a) => a && a.id === sid);
        if (!acc) { clearSession(); return false; }
        const hots = {}, hist = {}, ledg = {};
        for (const sc of ['main', 'replay', 'backtest']) {
            const k = `${sid}::${sc}`;
            if (pt._hotCache?.[k]) hots[sc] = pt._hotCache[k];
            const hr = pt._historyMemCache?.get?.(k);
            if (Array.isArray(hr) && hr.length) hist[sc] = hr.slice(0, 120);
            const lr = pt._tempLedgerMap?.get?.(k);
            if (Array.isArray(lr) && lr.length) ledg[sc] = lr.slice(0, 120);
        }
        try {
            const json = JSON.stringify({ acc, hots, hist, ledg, savedAt: Date.now() });
            if (json.length <= MAX_SS_BYTES) sessionStorage.setItem(SS_KEY, json);
            return true;
        } catch (_) { return false; }
    }

    function schedulePersist(id = null) {
        if (_persistTimer) return;
        _persistTimer = setTimeout(() => { _persistTimer = null; persistNow(id); }, 300);
    }

    function removeScratchState(id, pt = null) {
        const engine = pt || root.PaperTrading;
        if (!engine || !id) return;
        if (engine._meta?.accounts) engine._meta.accounts = engine._meta.accounts.filter((a) => !a || a.id !== id);
        for (const sc of ['main', 'replay', 'backtest']) {
            const k = `${id}::${sc}`;
            if (engine._hotCache) delete engine._hotCache[k];
            engine._historyMemCache?.delete?.(k);
            engine._tempLedgerMap?.delete?.(k);
            engine._statsCache?.delete?.(k);
            engine._hydratedScopes?.delete?.(k);
        }
        if (_persistTimer) { clearTimeout(_persistTimer); _persistTimer = null; }
        clearSession();
        removePrompt();
    }

    function restoreIfAny(pt = null) {
        const engine = pt || root.PaperTrading;
        const snap = readSession();
        if (!engine || !snap?.acc || !isScratchId(snap.acc.id) || !Array.isArray(engine._meta?.accounts)) return null;
        const id = snap.acc.id;
        if (!engine._meta.accounts.some((a) => a && a.id === id)) {
            engine._meta.accounts.push({ ...snap.acc, ephemeral: true, scratch: true });
        }
        if (!engine._hotCache) engine._hotCache = {};
        if (!engine._tempLedgerMap) engine._tempLedgerMap = new Map();
        for (const sc of ['main', 'replay', 'backtest']) {
            const k = `${id}::${sc}`;
            if (snap.hots?.[sc]) engine._hotCache[k] = { ...snap.hots[sc], scopeKey: k, accountId: id, scope: sc };
            if (Array.isArray(snap.hist?.[sc])) {
                engine._historyMemCache?.set?.(k, snap.hist[sc]);
                engine._statsCache?.set?.(k, computeStatsFromRows(snap.hist[sc]));
            }
            if (Array.isArray(snap.ledg?.[sc])) engine._tempLedgerMap.set(k, snap.ledg[sc]);
            engine._hydratedScopes?.add?.(k);
        }
        return id;
    }

    function activate(opts = {}) {
        const pt = root.PaperTrading;
        if (!pt || !pt._meta || !Array.isArray(pt._meta.accounts)) return null;
        const ctx = opts.ctx || getCurrentChartCtx();
        const id = getTabScratchId(pt);
        let acc = pt._meta.accounts.find((a) => a && a.id === id);
        if (!acc || opts.reset) {
            removeScratchState(id, pt);
            acc = buildScratchMeta(id, ctx);
            pt._meta.accounts.push(acc);
            pt._ensureScopeHot?.(id, 'main');
            pt._hydratedScopes?.add?.(`${id}::main`);
            persistNow(id);
        } else if (!ctxMatches(acc, ctx) && !hasActivity(id, pt)) {
            rebindEmpty(acc, ctx, pt);
        }
        pt.setTabPaperMode?.(true, id);
        syncBanner();
        if (!opts.silent) {
            root.FyersAPI?.showToast?.(`Scratch Paper active (${acc.boundSymbol || 'Chart'}) — Save or Discard anytime`, 'info', 2200);
        }
        return acc;
    }

    function rebindEmpty(acc, ctx, pt = null) {
        const engine = pt || root.PaperTrading;
        acc.boundSymbol = ctx.cleanSym || '';
        acc.boundServer = ctx.server || '';
        acc.boundBrokerKey = ctx.brokerKey || '';
        acc.currency = ctx.currency || 'USD';
        acc.name = `Scratch · ${ctx.cleanSym || 'Chart'}`;
        persistNow(acc.id);
        engine?._syncEngineActiveState?.();
        engine?.notifyListeners?.();
        root.TVBrokerPanel?.renderOrPatch?.('paper', true);
        root.TVBrokerPanel?.syncBadgesToDock?.();
        syncBanner();
    }

    async function saveToPermanent(customName = '') {
        const pt = root.PaperTrading;
        const sid = getTabScratchId(pt);
        const sAcc = pt?._meta?.accounts?.find((a) => a && a.id === sid);
        if (!pt || !sAcc) return null;
        const dateTag = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
        const fallbackName = `${sAcc.boundSymbol || 'Paper'} · ${dateTag}`;
        const chosen = String(customName || '').trim() || (typeof root.prompt === 'function' ? String(root.prompt('Save Scratch Paper account as:', fallbackName) || '').trim() : fallbackName);
        if (!chosen) return null;

        const newId = `paper_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
        const permAcc = {
            ...sAcc,
            id: newId,
            name: chosen,
            ephemeral: false,
            scratch: false,
            createdAt: Date.now(),
        };
        delete permAcc.ephemeral;
        delete permAcc.scratch;

        pt._meta.accounts.push(permAcc);
        for (const sc of ['main', 'replay', 'backtest']) {
            const oldKey = `${sid}::${sc}`;
            const newKey = `${newId}::${sc}`;
            const oldHot = pt._hotCache?.[oldKey];
            if (oldHot) {
                const cloned = { ...oldHot, scopeKey: newKey, accountId: newId, scope: sc };
                pt._hotCache[newKey] = cloned;
                await pt._db?.putOpenState?.(cloned);
            }
            const oldHist = pt._historyMemCache?.get?.(oldKey) || [];
            if (oldHist.length) {
                const remapped = oldHist.map((r) => { const { id: _drop, ...rest } = (r || {}); return { ...rest, accountId: newId, scope: sc }; });
                pt._historyMemCache.set(newKey, remapped);
                await pt._db?.bulkAddHistory?.(remapped);
                const st = await pt._db?.computeStats?.(newId, sc);
                if (st) pt._statsCache?.set?.(newKey, st);
            }
            const oldLedg = pt._tempLedgerMap?.get?.(oldKey) || [];
            if (oldLedg.length) {
                for (const lr of oldLedg.slice().reverse()) {
                    await pt._db?.addLedger?.({ ...lr, accountId: newId, scope: sc });
                }
            }
            pt._hydratedScopes?.add?.(newKey);
        }
        pt._saveMeta?.();
        removeScratchState(sid, pt);
        pt.setTabPaperMode?.(true, newId);
        root.FyersAPI?.showToast?.(`Saved Paper account: ${chosen}`, 'success', 2400);
        return permAcc;
    }

    function discard(opts = {}) {
        const pt = root.PaperTrading;
        const sid = getTabScratchId(pt);
        removeScratchState(sid, pt);
        if (!opts.stayPaper) {
            pt?.setTabPaperMode?.(false);
            if (!opts.silent) root.FyersAPI?.showToast?.('Scratch discarded — back to Live', 'info', 1800);
        }
        syncBanner();
        return true;
    }

    function injectStyles() {
        if (typeof document === 'undefined' || !document.head || document.getElementById(CSS_ID)) return;
        const st = document.createElement('style');
        st.id = CSS_ID;
        st.textContent = `
            #${BAR_ID} {
                display:inline-flex; align-items:center; gap:5px; padding:2px 6px; margin-right:4px;
                border-radius:6px; border:1px dashed rgba(124,58,237,0.52);
                background:rgba(124,58,237,0.10); color:inherit; font-size:10px; font-weight:700;
                white-space:nowrap; flex-shrink:0;
            }
            #${BAR_ID} .tv-scr-lbl { color:#7c3aed; letter-spacing:0.02em; }
            .theme-dark #${BAR_ID} .tv-scr-lbl { color:#c4b5fd; }
            #${BAR_ID} button, #${PROMPT_ID} button {
                height:19px; padding:0 6px; border-radius:4px; font-size:10px; font-weight:700;
                cursor:pointer; border:1px solid rgba(124,58,237,0.35); background:transparent; color:inherit;
            }
            #${BAR_ID} button[data-scr="save"], #${PROMPT_ID} button[data-sw="save"] {
                background:#7c3aed; border-color:#7c3aed; color:#fff;
            }
            #${BAR_ID} button[data-scr="discard"]:hover, #${PROMPT_ID} button[data-sw="discard"]:hover {
                border-color:#f23645; color:#f23645;
            }
            #${PROMPT_ID} {
                position:fixed; top:50px; left:50%; transform:translateX(-50%); z-index:100090;
                display:flex; align-items:center; gap:8px; flex-wrap:wrap; justify-content:center;
                max-width:calc(100vw - 24px); padding:8px 12px; border-radius:10px;
                background:var(--tv-dock-panel-bg,#fff); color:var(--tv-dock-text,#0f172a);
                border:1px solid rgba(124,58,237,0.45); box-shadow:0 12px 32px rgba(15,23,42,0.22);
                font-size:11.5px; font-weight:600;
            }
        `;
        document.head.appendChild(st);
    }

    function removePrompt() {
        _pendingSwitchCtx = null;
        if (typeof document !== 'undefined') document.getElementById(PROMPT_ID)?.remove?.();
    }

    function showSwitchPrompt(acc, nextCtx) {
        if (typeof document === 'undefined' || !document.body) return;
        injectStyles();
        _pendingSwitchCtx = nextCtx;
        let bar = document.getElementById(PROMPT_ID);
        if (!bar) { bar = document.createElement('div'); bar.id = PROMPT_ID; document.body.appendChild(bar); }
        bar.innerHTML = `<span>Scratch <b>${esc(acc.boundSymbol)}</b> has trades — switch to <b>${esc(nextCtx.cleanSym)}</b>?</span>
            <button type="button" data-sw="save">Save &amp; New</button>
            <button type="button" data-sw="discard">Discard &amp; New</button>
            <button type="button" data-sw="stay">Stay</button>`;
        bar.querySelector('[data-sw="save"]')?.addEventListener('click', async (e) => {
            e.stopPropagation();
            const tgt = _pendingSwitchCtx || getCurrentChartCtx();
            const saved = await saveToPermanent();
            if (saved) activate({ ctx: tgt, reset: true });
        });
        bar.querySelector('[data-sw="discard"]')?.addEventListener('click', (e) => {
            e.stopPropagation();
            const tgt = _pendingSwitchCtx || getCurrentChartCtx();
            activate({ ctx: tgt, reset: true });
            removePrompt();
        });
        bar.querySelector('[data-sw="stay"]')?.addEventListener('click', (e) => {
            e.stopPropagation();
            _dismissedCtxKey = `${nextCtx.server}::${nextCtx.cleanSym}`;
            removePrompt();
        });
    }

    function syncBanner() {
        if (typeof document === 'undefined') return;
        const pt = root.PaperTrading;
        const existing = document.getElementById(BAR_ID);
        const tabId = pt?.getTabAccountId?.() || '';
        const activeScratch = Boolean(pt?.isTabPaperMode?.() && isScratchId(tabId));
        const slot = document.getElementById('tv-dock-slot-paper');
        const hdr = slot?.querySelector('.tv-bp-hdr-bar .tv-bp-toolbar') || slot?.querySelector('.tv-bp-hdr-bar');
        if (!activeScratch || !hdr) { if (existing) existing.remove(); return; }
        const acc = pt.getAccountById?.(tabId);
        if (!acc) { if (existing) existing.remove(); return; }
        injectStyles();
        const tag = [acc.boundSymbol, acc.boundServer].filter(Boolean).join(' · ') || 'Scratch';
        const el = existing || document.createElement('div');
        el.id = BAR_ID;
        if (el.getAttribute('data-sig') !== tag) {
            el.setAttribute('data-sig', tag);
            el.innerHTML = `<span class="tv-scr-lbl">SCRATCH · ${esc(tag)}</span>
                <button type="button" data-scr="save" title="Save as permanent Paper account">Save</button>
                <button type="button" data-scr="discard" title="Discard scratch and return to Live">Discard</button>`;
            el.querySelector('[data-scr="save"]')?.addEventListener('click', (e) => { e.stopPropagation(); saveToPermanent(); });
            el.querySelector('[data-scr="discard"]')?.addEventListener('click', (e) => { e.stopPropagation(); discard(); });
        }
        if (!existing) hdr.insertBefore(el, hdr.firstChild);
    }

    function onChartContextChanged() {
        const pt = root.PaperTrading;
        const sid = pt?.getTabAccountId?.() || '';
        if (!pt?.isTabPaperMode?.() || !isScratchId(sid)) { removePrompt(); return; }
        const acc = pt.getAccountById?.(sid);
        if (!acc) return;
        const ctx = getCurrentChartCtx();
        if (!ctx.cleanSym) return;
        if (ctxMatches(acc, ctx)) { _dismissedCtxKey = ''; removePrompt(); return; }
        const ctxKey = `${ctx.server}::${ctx.cleanSym}`;
        if (!hasActivity(sid, pt)) { _dismissedCtxKey = ''; rebindEmpty(acc, ctx, pt); }
        else if (_dismissedCtxKey !== ctxKey) showSwitchPrompt(acc, ctx);
    }

    function watchContext() {
        if (!_ctxTimer && typeof setInterval !== 'undefined') {
            _ctxTimer = setInterval(() => {
                if (typeof document !== 'undefined' && document.hidden) return;
                const pt = root.PaperTrading;
                if (pt?.isTabPaperMode?.() && isScratchId(pt.getTabAccountId?.())) onChartContextChanged();
            }, 1200);
        }
    }

    function watchSlot() {
        if (_observer || typeof MutationObserver === 'undefined' || typeof document === 'undefined') return;
        const slot = document.getElementById('tv-dock-slot-paper');
        if (!slot) return;
        _observer = new MutationObserver(() => {
            if (_inObs) return;
            _inObs = true;
            _observer.disconnect();
            try { if (!slot.querySelector(`#${BAR_ID}`)) syncBanner(); }
            finally { _inObs = false; _observer.takeRecords?.(); _observer.observe(slot, { childList: true, subtree: true }); }
        });
        _observer.observe(slot, { childList: true, subtree: true });
    }

    function init() {
        if (_wired) return;
        _wired = true;
        restoreIfAny();
        injectStyles();
        syncBanner();
        watchSlot();
        watchContext();
        if (typeof root.addEventListener === 'function') {
            root.addEventListener('tv_paper_mode_changed', () => { watchSlot(); syncBanner(); });
            root.addEventListener('tv_paper_state_updated', () => { watchSlot(); syncBanner(); });
            root.addEventListener('tv_bottom_dock_tab_changed', () => { watchSlot(); syncBanner(); });
            root.addEventListener('mt5_account_switched', () => onChartContextChanged());
            root.addEventListener('fyers_account_switched', () => onChartContextChanged());
        }
        if (typeof setTimeout === 'function') setTimeout(() => { watchSlot(); syncBanner(); }, 900);
    }

    const api = {
        SCRATCH_PREFIX,
        SS_KEY,
        isScratchId,
        getTabScratchId,
        getCurrentChartCtx,
        ctxMatches,
        hasActivity,
        computeStats,
        persistNow,
        schedulePersist,
        restoreIfAny,
        activate,
        saveToPermanent,
        discard,
        onChartContextChanged,
        syncBanner,
        init,
    };
    if (root) root.TVPaperScratch = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);