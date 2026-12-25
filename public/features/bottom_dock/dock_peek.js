/* Quick-Peek Account Card & Exposure Summary Helper (`window.TVDockPeek`).
 * Pure builders (`formatCompactMoney`, `buildPeekRows`, `buildExposureSummary`) are DOM-free
 * so they run fast under `node --test`. Zero localStorage writes. */
(function (root) {
    'use strict';

    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    function formatCompactMoney(val, sym = '$', signed = false) {
        const n = Number(val || 0);
        if (!Number.isFinite(n)) return `${sym}0`;
        const abs = Math.abs(n);
        const sign = n < 0 ? '−' : (signed && n > 0 ? '+' : '');
        if (abs >= 1e7) return `${sign}${sym}${(abs / 1e7).toFixed(2).replace(/\.?0+$/, '')}Cr`;
        if (abs >= 1e6) return `${sign}${sym}${(abs / 1e6).toFixed(2).replace(/\.?0+$/, '')}M`;
        if (abs >= 1e4) return `${sign}${sym}${(abs / 1e3).toFixed(abs >= 1e5 ? 0 : 1).replace(/\.0$/, '')}K`;
        if (abs >= 1000) return `${sign}${sym}${Math.round(abs).toLocaleString('en-US')}`;
        return `${sign}${sym}${abs.toFixed(abs % 1 === 0 ? 0 : 1)}`;
    }

    function buildPeekRows(brokerKey, deps = {}) {
        const g = deps.global || root;
        const bp = g.TVBrokerPanel;
        const key = String(brokerKey || '').toLowerCase();
        const rows = [];

        if (key === 'mt5') {
            const api = g.MT5API;
            const list = bp?.getMt5Accounts ? bp.getMt5Accounts() : (Array.isArray(api?.accounts) ? api.accounts : []);
            const activeId = String(api?.getActiveAccount?.()?.id || '');
            for (const a of list) {
                if (!a) continue;
                const aid = String(a.id || '');
                const m = bp?.getMt5AccountMetrics ? bp.getMt5AccountMetrics(a) : { equity: a.equity || a.balance || 0, unrealizedPnl: a.profit || 0, currencySym: '$', positions: a.positions || [], orders: a.orders || [] };
                const h = g.TVConnectionHealth?.evaluateMt5Health?.(api, a) || null;
                rows.push({
                    id: aid,
                    broker: 'mt5',
                    label: String(a.nickname || a.name || `#${a.login || aid}`).trim(),
                    sub: a.server ? String(a.server) : (a.login ? `#${a.login}` : 'MT5'),
                    active: aid === activeId,
                    equity: Number(m.equity || 0),
                    pnl: Number(m.unrealizedPnl || 0),
                    sym: m.currencySym || '$',
                    posCount: Array.isArray(m.positions) ? m.positions.length : 0,
                    ordCount: Array.isArray(m.orders) ? m.orders.length : 0,
                    statusState: h ? h.state : (a.is_connected ? 'online' : 'offline'),
                    statusLabel: h ? h.shortBadge : (a.is_connected ? 'WS' : 'OFF'),
                });
            }
        } else if (key === 'fyers') {
            const fApi = g.FyersAPI;
            const list = Array.isArray(fApi?.getAccounts?.()) ? fApi.getAccounts() : [];
            const activeId = String(fApi?.getActiveAccountId?.() || '');
            const snap = bp?.getBrokerSnapshot ? bp.getBrokerSnapshot('fyers') : null;
            for (const a of list) {
                if (!a) continue;
                const aid = String(a.id || '');
                const isAct = aid === activeId;
                const expired = Boolean(fApi?.isAccountExpired?.(a));
                const h = isAct ? g.TVConnectionHealth?.evaluateFyersHealth?.(fApi, snap) : null;
                rows.push({
                    id: aid,
                    broker: 'fyers',
                    label: String(a.displayName || a.fyId || a.fy_id || aid).trim(),
                    sub: a.fyId ? String(a.fyId) : 'FYERS',
                    active: isAct,
                    equity: isAct ? Number(snap?.equity || snap?.balance || 0) : null,
                    pnl: isAct ? Number(snap?.unrealizedPnl || 0) : 0,
                    sym: '₹',
                    posCount: isAct ? (snap?.positions || []).filter((p) => Number(p.netQty || 0) !== 0).length : 0,
                    ordCount: isAct ? (snap?.orders || []).length : 0,
                    statusState: expired ? 'offline' : (h ? h.state : 'online'),
                    statusLabel: expired ? 'EXP' : (h ? h.shortBadge : 'OK'),
                });
            }
        } else if (key === 'paper') {
            const pt = g.PaperTrading;
            const snap = bp?.getBrokerSnapshot ? bp.getBrokerSnapshot('paper') : null;
            const list = Array.isArray(snap?.accounts) ? snap.accounts : (Array.isArray(pt?.getAccounts?.()) ? pt.getAccounts() : []);
            const activeId = String(snap?.targetAccount?.id || pt?.getActiveAccount?.()?.id || '');
            for (const a of list) {
                if (!a) continue;
                const aid = String(a.id || '');
                const isAct = aid === activeId;
                const sym = (a.currency === 'INR' || a.currencySym === '₹') ? '₹' : '$';
                const posArr = Array.isArray(a.positions) ? a.positions : (isAct ? (snap?.positions || []) : []);
                const ordArr = Array.isArray(a.orders) ? a.orders : (isAct ? (snap?.orders || []) : []);
                rows.push({
                    id: aid,
                    broker: 'paper',
                    label: String(a.name || aid).trim(),
                    sub: a.strategyName ? `SIM · ${a.strategyName}` : 'Paper SIM',
                    active: isAct,
                    equity: Number(isAct ? (snap?.equity ?? a.equity ?? a.balance ?? 0) : (a.equity ?? a.balance ?? 0)),
                    pnl: Number(isAct ? (snap?.unrealizedPnl ?? 0) : (a.unrealizedPnl ?? 0)),
                    sym,
                    posCount: posArr.length,
                    ordCount: ordArr.length,
                    statusState: 'paper',
                    statusLabel: 'SIM',
                });
            }
        }
        rows.sort((a, b) => Number(b.active) - Number(a.active) || ((b.posCount + b.ordCount) - (a.posCount + a.ordCount)));
        return rows;
    }

    function buildExposureSummary(deps = {}) {
        const g = deps.global || root;
        const bp = g.TVBrokerPanel;
        if (!bp?.getBrokerSnapshot) return { usdPnl: 0, inrPnl: 0, hasUsd: false, hasInr: false };
        let usdPnl = 0, inrPnl = 0, hasUsd = false, hasInr = false;
        const mt5Rows = buildPeekRows('mt5', deps);
        for (const r of mt5Rows) {
            const p = Number(r.pnl);
            if (r.posCount > 0 && Number.isFinite(p)) {
                if (r.sym === '₹') { inrPnl += p; hasInr = true; }
                else { usdPnl += p; hasUsd = true; }
            }
        }
        const fSnap = bp.getBrokerSnapshot('fyers');
        const fOpenCount = (fSnap?.positions || []).filter((p) => Number(p.netQty || 0) !== 0).length;
        const fPnl = Number(fSnap?.unrealizedPnl || 0);
        if (fSnap && fSnap.connected && fOpenCount > 0 && Number.isFinite(fPnl)) {
            inrPnl += fPnl;
            hasInr = true;
        }
        return { usdPnl, inrPnl, hasUsd, hasInr };
    }

    let _card = null, _backdrop = null, _openKey = '', _escHandler = null;

    function close() {
        if (_escHandler && typeof window !== 'undefined') { window.removeEventListener('keydown', _escHandler); _escHandler = null; }
        if (_card) { _card.remove(); _card = null; }
        if (_backdrop) { _backdrop.remove(); _backdrop = null; }
        _openKey = '';
    }

    async function switchAccount(broker, accId) {
        try {
            if (broker === 'mt5' && root.MT5API?.setActiveAccount) await root.MT5API.setActiveAccount(accId);
            else if (broker === 'fyers' && root.FyersAPI?.setActiveAccount) await root.FyersAPI.setActiveAccount(accId);
            else if (broker === 'paper' && root.PaperTrading?.setActiveAccount) await root.PaperTrading.setActiveAccount(accId);
            root.TVBrokerPanel?.syncBadgesToDock?.();
        } catch (_) {}
        close();
    }

    function jumpTo(broker, subTab) {
        if (root.TVBrokerPanel?.subTabs) root.TVBrokerPanel.subTabs[broker] = subTab;
        root.TVBottomDock?.openTab?.(broker, { userInitiated: true, source: 'peek_action' });
        close();
    }

    function open(brokerKey, anchorEl, opts = {}) {
        const key = String(brokerKey || '').toLowerCase();
        if (!anchorEl || !['mt5', 'fyers', 'paper'].includes(key)) return;
        if (_openKey === key && !opts.force) { close(); return; }
        close();
        _openKey = key;

        const isSheet = (root.innerWidth || 1200) <= 720;
        const rows = buildPeekRows(key);
        const title = key === 'mt5' ? 'MT5 Accounts' : (key === 'fyers' ? 'FYERS Accounts' : 'Paper SIM Accounts');
        const dotColor = (st) => st === 'online' ? '#089981' : (st === 'degraded' || st === 'connecting' ? '#d97706' : (st === 'paper' ? '#8b5cf6' : '#f23645'));

        const bd = document.createElement('div');
        bd.id = 'tv-de-peek-backdrop';
        bd.onclick = close;
        document.body.appendChild(bd);
        _backdrop = bd;

        const card = document.createElement('div');
        card.id = 'tv-de-peek-card';
        if (isSheet) card.className = 'is-sheet';
        const rowsHtml = rows.length
            ? rows.map((r) => {
                const eq = r.equity == null ? '—' : formatCompactMoney(r.equity, r.sym, false);
                const pnlTxt = Math.abs(r.pnl) >= 0.005 ? ` (${formatCompactMoney(r.pnl, r.sym, true)})` : '';
                const pnlCls = r.pnl > 0 ? 'tv-de-pos' : (r.pnl < 0 ? 'tv-de-neg' : '');
                const cnt = (r.posCount || r.ordCount) ? `${r.posCount}P${r.ordCount ? `·${r.ordCount}O` : ''}` : '';
                return `<button type="button" class="tv-de-pk-row${r.active ? ' is-active' : ''}" data-acc="${esc(r.id)}">
                    <span style="display:flex;align-items:center;gap:7px;min-width:0;">
                        <span style="width:7px;height:7px;border-radius:50%;background:${dotColor(r.statusState)};flex-shrink:0;"></span>
                        <span style="display:flex;flex-direction:column;min-width:0;">
                            <span style="font-size:12px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(r.label)}</span>
                            <span style="font-size:10px;opacity:0.7;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(r.sub)}${cnt ? ` · ${esc(cnt)}` : ''}</span>
                        </span>
                    </span>
                    <span style="display:flex;flex-direction:column;align-items:flex-end;flex-shrink:0;">
                        <span style="font-size:11.5px;font-weight:700;">${esc(eq)}</span>
                        <span class="${pnlCls}" style="font-size:10px;font-weight:700;">${esc(pnlTxt || r.statusLabel)}</span>
                    </span>
                </button>`;
            }).join('')
            : `<div style="font-size:11.5px;opacity:0.72;padding:8px 4px;">No accounts configured.</div>`;

        const actHtml = key === 'fyers'
            ? `<button type="button" class="tv-de-pk-act" data-sub="positions">Positions</button><button type="button" class="tv-de-pk-act" data-sub="orders">Orders</button><button type="button" class="tv-de-pk-act" data-sub="all_accounts">Manage</button>`
            : (key === 'paper'
                ? `<button type="button" class="tv-de-pk-act" data-sub="positions">Positions</button><button type="button" class="tv-de-pk-act" data-sub="orders">Orders</button><button type="button" class="tv-de-pk-act" data-sub="all_accounts">All SIM</button>`
                : `<button type="button" class="tv-de-pk-act" data-sub="positions">Positions</button><button type="button" class="tv-de-pk-act" data-sub="orders">Orders</button><button type="button" class="tv-de-pk-act" data-sub="all_accounts">All MT5</button>`);

        card.innerHTML = `<div class="tv-de-pk-hdr"><span>${esc(title)}</span><button type="button" data-close="1" style="border:none;background:transparent;color:inherit;font-size:15px;cursor:pointer;padding:0 4px;">×</button></div>
            <div class="tv-de-pk-rows">${rowsHtml}</div>
            <div class="tv-de-pk-actions">${actHtml}</div>`;
        document.body.appendChild(card);
        _card = card;

        if (!isSheet) {
            const rect = anchorEl.getBoundingClientRect();
            const vw = root.innerWidth || 1200;
            const cRect = card.getBoundingClientRect();
            const left = Math.max(8, Math.min(vw - cRect.width - 8, rect.left));
            card.style.left = `${Math.round(left)}px`;
            card.style.bottom = `${Math.max(44, Math.round((root.innerHeight || 800) - rect.top + 8))}px`;
        }

        card.querySelector('[data-close="1"]')?.addEventListener('click', (e) => { e.stopPropagation(); close(); });
        card.querySelectorAll('[data-acc]').forEach((el) => el.addEventListener('click', (e) => { e.stopPropagation(); switchAccount(key, el.dataset.acc); }));
        card.querySelectorAll('[data-sub]').forEach((el) => el.addEventListener('click', (e) => { e.stopPropagation(); jumpTo(key, el.dataset.sub); }));
        if (typeof window !== 'undefined') {
            _escHandler = (e) => { if (e && e.key === 'Escape') close(); };
            window.addEventListener('keydown', _escHandler);
        }
    }

    function openToolsSheet() {
        if (_openKey === '__tools__') { close(); return; }
        close();
        _openKey = '__tools__';
        const frDotCol = (typeof document !== 'undefined' && document.getElementById('tv-fr-hud-dot')?.style?.background) || '#089981';
        const commitDot = typeof document !== 'undefined' ? document.querySelector('#tv-commit-pill span') : null;
        const commitCol = commitDot?.style?.background || '#089981';
        const buildSha = root.__TV_LOADED_BUILD__?.short_sha || '';
        const dock = root.TVBottomDock;
        const dockOpen = Boolean(dock?.isOpen);
        const dockFull = Boolean(dock?.isFullscreen);
        const activeBroker = ['mt5', 'fyers', 'paper'].includes(dock?.activeTabId) ? dock.activeTabId : (dock?.getPreferredBrokerTabId?.() || 'mt5');

        const bd = document.createElement('div');
        bd.id = 'tv-de-peek-backdrop';
        bd.onclick = close;
        document.body.appendChild(bd);
        _backdrop = bd;

        const card = document.createElement('div');
        card.id = 'tv-de-peek-card';
        card.className = 'is-sheet';
        const row = (act, dot, title, sub) => `<button type="button" class="tv-de-pk-row" data-tool="${esc(act)}"><span style="display:flex;align-items:center;gap:9px;min-width:0;"><span style="width:8px;height:8px;border-radius:50%;background:${dot};flex-shrink:0;"></span><span style="display:flex;flex-direction:column;min-width:0;"><span style="font-size:13px;font-weight:700;">${esc(title)}</span><span style="font-size:10.5px;opacity:0.7;">${esc(sub)}</span></span></span><span style="opacity:0.5;font-size:14px;">›</span></button>`;
        const curMode = root.TVDockEnhance?.getTabMode?.() || 'auto';
        const segBtn = (m, lbl) => `<button type="button" data-tabmode="${m}" class="${curMode === m ? 'is-on' : ''}">${lbl}</button>`;
        card.innerHTML = `<div class="tv-de-pk-hdr"><span>Tools &amp; Status</span><button type="button" data-close="1" style="border:none;background:transparent;color:inherit;font-size:16px;cursor:pointer;padding:0 6px;">×</button></div>
            <div class="tv-de-pk-rows">
                ${row('console', frDotCol, 'Console & Diagnostics', 'Live logs, errors, memory & network inspector')}
                ${row('deploy', commitCol, 'Deploy & Branches', buildSha ? `Active build ${buildSha} · preview switcher` : 'Check updates, branches & CI status')}
                ${row('accounts', '#2962ff', 'Switch Accounts', 'Compare balances & open positions across accounts')}
                ${row('holidays', '#f59e0b', 'Holidays & Events', 'Market schedule, special sessions & high-impact news')}
            </div>
            <div class="tv-de-pk-seg" aria-label="Tab display mode">${segBtn('auto', 'Auto')}${segBtn('compact', 'Focus 1')}${segBtn('expanded', 'Expand All')}</div>
            <div class="tv-de-pk-actions">
                <button type="button" class="tv-de-pk-act" data-tool="toggle">${dockOpen ? 'Collapse Panel' : 'Expand Panel'}</button>
                <button type="button" class="tv-de-pk-act" data-tool="fullscreen">${dockFull ? 'Exit Fullscreen' : 'Fullscreen'}</button>
            </div>`;
        document.body.appendChild(card);
        _card = card;

        card.addEventListener('pointerdown', (e) => e.stopPropagation());
        card.addEventListener('mousedown', (e) => e.stopPropagation());
        card.querySelector('[data-close="1"]')?.addEventListener('click', (e) => { e.stopPropagation(); close(); });
        card.querySelectorAll('[data-tabmode]').forEach((el) => el.addEventListener('click', (e) => {
            e.stopPropagation();
            el.blur?.();
            root.TVDockEnhance?.setTabMode?.(el.dataset.tabmode);
            card.querySelectorAll('[data-tabmode]').forEach((b) => b.classList.toggle('is-on', b.dataset.tabmode === el.dataset.tabmode));
        }));
        card.querySelectorAll('[data-tool]').forEach((el) => el.addEventListener('click', (e) => {
            e.stopPropagation();
            e.preventDefault();
            const act = el.dataset.tool;
            close();
            if (act === 'console') root.FlightRecorder?.toggleInspectorModal?.();
            else if (act === 'deploy') root.TVCommitStatus?.togglePopover?.();
            else if (act === 'accounts') open(activeBroker, document.getElementById('tv-de-mob-tools-btn') || document.body, { force: true });
            else if (act === 'holidays') {
                const sym = root.tvWidget?.activeChart?.()?.symbol?.() || '';
                const go = () => root.TVHolidayCalendarModal?.open?.(sym, null);
                if (root.TVHolidayCalendarModal) go();
                else if (typeof root.TVLazyLoadFeature === 'function') root.TVLazyLoadFeature('features/holiday_calendar_modal.js?v=20261225hcme', { immediate: true }).then(go).catch(() => {});
            } else if (act === 'toggle') dock?.toggleOpen?.();
            else if (act === 'fullscreen') dock?.toggleFullscreen?.();
        }));
        if (typeof window !== 'undefined') {
            _escHandler = (e) => { if (e && e.key === 'Escape') close(); };
            window.addEventListener('keydown', _escHandler);
        }
    }

    const api = { formatCompactMoney, buildPeekRows, buildExposureSummary, open, openToolsSheet, close, isOpen: () => Boolean(_card) };
    if (root) root.TVDockPeek = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
