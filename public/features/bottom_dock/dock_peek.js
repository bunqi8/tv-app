/* Unified Quick-Peek Account Switcher & Realtime Exposure Summary (`window.TVDockPeek`).
 * Matches `TVAccountSwitcherUI` design language across MT5, FYERS & Paper SIM:
 *  - Pure builders (`formatCompactMoney`, `formatExactMoney`, `buildPeekRows`, `buildExposureSummary`)
 *  - Unified `All` + per-broker (`MT5`, `FYERS`, `Paper`, `Active`) filters, live search, keyboard ↑/↓/Enter/Esc
 *  - Gentle 1s in-place live DOM patching while open (zero innerHTML rebuild, zero flicker, zero localStorage writes). */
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

    function formatExactMoney(val, sym = '$', signed = false) {
        const n = Number(val || 0);
        if (!Number.isFinite(n)) return `${sym}0.00`;
        const sign = n < 0 ? '−' : (signed && n > 0 ? '+' : '');
        const locale = sym === '₹' ? 'en-IN' : 'en-US';
        return `${sign}${sym}${Math.abs(n).toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    }

    function buildSingleBrokerRows(key, deps = {}) {
        const g = deps.global || root;
        const bp = g.TVBrokerPanel;
        const rows = [];
        if (key === 'mt5') {
            const api = g.MT5API;
            const list = bp?.getMt5Accounts ? bp.getMt5Accounts() : (Array.isArray(api?.accounts) ? api.accounts : []);
            const activeId = String(api?.getActiveAccount?.()?.id || '');
            for (const a of list) {
                if (!a) continue;
                const aid = String(a.id || '');
                const m = bp?.getMt5AccountMetrics ? bp.getMt5AccountMetrics(a) : { equity: a.equity || a.balance || 0, balance: a.balance || 0, unrealizedPnl: a.profit || 0, currencySym: '$', positions: a.positions || [], orders: a.orders || [] };
                const h = g.TVConnectionHealth?.evaluateMt5Health?.(api, a) || null;
                rows.push({
                    id: aid, key: `mt5:${aid}`, broker: 'mt5',
                    label: String(a.nickname || a.name || `#${a.login || aid}`).trim(),
                    sub: a.server ? String(a.server) : (a.login ? `#${a.login}` : 'MT5'),
                    active: aid === activeId,
                    equity: Number(m.equity || 0), balance: Number(m.balance || 0),
                    pnl: Number(m.unrealizedPnl || 0), sym: m.currencySym || '$',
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
                    id: aid, key: `fyers:${aid}`, broker: 'fyers',
                    label: String(a.displayName || a.fyId || a.fy_id || aid).trim(),
                    sub: a.fyId ? `${a.fyId} · FYERS` : 'FYERS',
                    active: isAct,
                    equity: isAct ? Number(snap?.equity || snap?.balance || 0) : null,
                    balance: isAct ? Number(snap?.balance || 0) : null,
                    pnl: isAct ? Number(snap?.unrealizedPnl || 0) : 0, sym: '₹',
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
                const sum = pt?.getAccountSummary ? pt.getAccountSummary(aid) : null;
                const posArr = Array.isArray(a.positions) ? a.positions : (isAct ? (snap?.positions || []) : []);
                const ordArr = Array.isArray(a.orders) ? a.orders : (isAct ? (snap?.orders || []) : []);
                const eq = Number(sum?.equity ?? (isAct ? (snap?.equity ?? a.equity ?? a.balance ?? 0) : (a.equity ?? a.balance ?? 0)));
                const bal = Number(sum?.balance ?? a.balance ?? eq);
                const pnl = Number(sum?.unrealizedPnl ?? (isAct ? (snap?.unrealizedPnl ?? 0) : (a.unrealizedPnl ?? 0)));
                rows.push({
                    id: aid, key: `paper:${aid}`, broker: 'paper',
                    label: String(a.name || aid).trim(),
                    sub: a.strategyName ? a.strategyName : (a.leverage ? `${a.leverage}:1 · ${a.currency || 'USD'}` : 'Simulated ledger'),
                    active: isAct, equity: eq, balance: bal, pnl, sym,
                    posCount: posArr.length, ordCount: ordArr.length,
                    statusState: 'paper', statusLabel: 'SIM',
                });
            }
        }
        rows.sort((a, b) => Number(b.active) - Number(a.active) || ((b.posCount + b.ordCount) - (a.posCount + a.ordCount)));
        return rows;
    }

    function buildPeekRows(brokerKey, deps = {}) {
        const key = String(brokerKey || '').toLowerCase();
        if (key === 'all') {
            return [...buildSingleBrokerRows('mt5', deps), ...buildSingleBrokerRows('fyers', deps), ...buildSingleBrokerRows('paper', deps)];
        }
        return buildSingleBrokerRows(key, deps);
    }

    function buildExposureSummary(deps = {}) {
        const g = deps.global || root;
        const bp = g.TVBrokerPanel;
        if (!bp?.getBrokerSnapshot) return { usdPnl: 0, inrPnl: 0, hasUsd: false, hasInr: false };
        let usdPnl = 0, inrPnl = 0, hasUsd = false, hasInr = false;
        const mt5Rows = buildSingleBrokerRows('mt5', deps);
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
            inrPnl += fPnl; hasInr = true;
        }
        return { usdPnl, inrPnl, hasUsd, hasInr };
    }

    let _card = null, _backdrop = null, _openKey = '', _escHandler = null, _liveTimer = null;

    function close() {
        if (_liveTimer) { clearInterval(_liveTimer); _liveTimer = null; }
        if (_escHandler && typeof window !== 'undefined') { window.removeEventListener('keydown', _escHandler); _escHandler = null; }
        if (_card) { _card.remove(); _card = null; }
        if (_backdrop) { _backdrop.remove(); _backdrop = null; }
        _openKey = '';
    }

    const dotColor = (st) => st === 'online' ? '#089981' : (st === 'degraded' || st === 'connecting' ? '#d97706' : (st === 'paper' ? '#8b5cf6' : '#f23645'));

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
        const tgt = ['mt5', 'fyers', 'paper'].includes(broker) ? broker : (root.TVBottomDock?.getPreferredBrokerTabId?.() || 'mt5');
        if (root.TVBrokerPanel?.subTabs) root.TVBrokerPanel.subTabs[tgt] = subTab;
        root.TVBottomDock?.openTab?.(tgt, { userInitiated: true, source: 'peek_action' });
        close();
    }

    function formatRowMeta(r) {
        const eq = r.equity == null ? '—' : formatExactMoney(r.equity, r.sym, false);
        const showPnl = Math.abs(r.pnl) >= 0.005;
        const pct = (showPnl && r.balance > 0) ? ` · ${(r.pnl >= 0 ? '+' : '')}${((r.pnl / r.balance) * 100).toFixed(1)}%` : '';
        const subRight = showPnl ? `${formatExactMoney(r.pnl, r.sym, true)}${pct}` : (r.broker === 'paper' ? 'Flat' : r.statusLabel);
        const pnlCls = showPnl ? (r.pnl > 0 ? 'tv-de-pos' : 'tv-de-neg') : '';
        const cntTxt = (r.posCount || r.ordCount) ? `${r.posCount}P${r.ordCount ? `·${r.ordCount}O` : ''}` : '';
        return { eq, subRight, pnlCls, cntTxt };
    }

    function renderRowHtml(r) {
        const m = formatRowMeta(r);
        const brTag = r.broker === 'paper' ? '<span class="tv-de-pk-tag is-paper">SIM</span>' : (r.broker === 'fyers' ? '<span class="tv-de-pk-tag">FYERS</span>' : '<span class="tv-de-pk-tag">MT5</span>');
        const actTag = r.active ? '<span class="tv-de-pk-tag is-active">ACTIVE</span>' : '';
        const cntTag = m.cntTxt ? `<span class="tv-de-pk-tag is-cnt" data-cnt="1">${esc(m.cntTxt)}</span>` : `<span class="tv-de-pk-tag is-cnt" data-cnt="1" style="display:none;"></span>`;
        const searchKey = `${r.label} ${r.sub} ${r.broker} ${r.sym} ${r.id}`.toLowerCase();
        return `<button type="button" class="tv-de-pk-row${r.active ? ' is-active' : ''}" data-row-key="${esc(r.key)}" data-broker="${esc(r.broker)}" data-acc="${esc(r.id)}" data-search="${esc(searchKey)}" data-is-active="${r.active ? '1' : '0'}">
            <span style="display:flex;align-items:center;gap:8px;min-width:0;flex:1 1 auto;">
                <span data-dot="1" style="width:7px;height:7px;border-radius:50%;background:${dotColor(r.statusState)};flex-shrink:0;"></span>
                <span style="display:flex;flex-direction:column;min-width:0;gap:2px;">
                    <span style="display:flex;align-items:center;gap:4px;min-width:0;flex-wrap:wrap;">
                        <span style="font-size:12px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:168px;">${esc(r.label)}</span>
                        ${actTag}${brTag}${cntTag}
                    </span>
                    <span style="font-size:10px;opacity:0.68;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(r.sub)}</span>
                </span>
            </span>
            <span style="display:flex;flex-direction:column;align-items:flex-end;flex-shrink:0;gap:2px;">
                <span data-eq="1" style="font-size:11.5px;font-weight:700;">${esc(m.eq)}</span>
                <span data-pnl="1" class="${m.pnlCls}" style="font-size:10px;font-weight:700;">${esc(m.subRight)}</span>
            </span>
        </button>`;
    }

    function patchLiveRows() {
        if (!_card || !_openKey || _openKey === '__tools__' || (typeof document !== 'undefined' && document.hidden)) return;
        const rows = buildPeekRows('all');
        const byKey = new Map(rows.map((r) => [r.key, r]));
        _card.querySelectorAll('[data-row-key]').forEach((el) => {
            const r = byKey.get(el.dataset.rowKey);
            if (!r) return;
            const m = formatRowMeta(r);
            const eqEl = el.querySelector('[data-eq]');
            if (eqEl && eqEl.textContent !== m.eq) eqEl.textContent = m.eq;
            const pnlEl = el.querySelector('[data-pnl]');
            if (pnlEl) {
                if (pnlEl.textContent !== m.subRight) pnlEl.textContent = m.subRight;
                if (pnlEl.className !== m.pnlCls) pnlEl.className = m.pnlCls;
            }
            const dotEl = el.querySelector('[data-dot]');
            const dc = dotColor(r.statusState);
            if (dotEl && dotEl.style.background !== dc) dotEl.style.background = dc;
            const cntEl = el.querySelector('[data-cnt]');
            if (cntEl) {
                if (m.cntTxt) { if (cntEl.textContent !== m.cntTxt) cntEl.textContent = m.cntTxt; cntEl.style.display = ''; }
                else cntEl.style.display = 'none';
            }
        });
    }

    function open(brokerKey, anchorEl, opts = {}) {
        const key = String(brokerKey || 'all').toLowerCase();
        const safeKey = ['all', 'mt5', 'fyers', 'paper'].includes(key) ? key : 'all';
        if (!anchorEl) return;
        if (_openKey === safeKey && !opts.force) { close(); return; }
        close();
        _openKey = safeKey;

        const isSheet = (root.innerWidth || 1200) <= 720;
        const allRows = buildPeekRows('all');
        const counts = {
            all: allRows.length,
            mt5: allRows.filter((r) => r.broker === 'mt5').length,
            fyers: allRows.filter((r) => r.broker === 'fyers').length,
            paper: allRows.filter((r) => r.broker === 'paper').length,
            active: allRows.filter((r) => r.active).length,
        };
        let activeFilter = safeKey;
        const title = safeKey === 'all' ? 'All Accounts' : (safeKey === 'mt5' ? 'MT5 Accounts' : (safeKey === 'fyers' ? 'FYERS Accounts' : 'Paper SIM Accounts'));

        const bd = document.createElement('div');
        bd.id = 'tv-de-peek-backdrop';
        bd.onclick = (e) => { e.stopPropagation(); close(); };
        document.body.appendChild(bd);
        _backdrop = bd;

        const card = document.createElement('div');
        card.id = 'tv-de-peek-card';
        if (isSheet) card.className = 'is-sheet';
        card.addEventListener('pointerdown', (e) => e.stopPropagation());
        card.addEventListener('mousedown', (e) => e.stopPropagation());

        const fltDefs = [
            { id: 'all', lbl: `All (${counts.all})` },
            ...(counts.mt5 ? [{ id: 'mt5', lbl: `MT5 (${counts.mt5})` }] : []),
            ...(counts.fyers ? [{ id: 'fyers', lbl: `FYERS (${counts.fyers})` }] : []),
            ...(counts.paper ? [{ id: 'paper', lbl: `Paper (${counts.paper})` }] : []),
            ...(counts.active ? [{ id: 'active', lbl: `Active (${counts.active})` }] : []),
        ];
        const showSearch = allRows.length >= 5;
        const manageLabel = activeFilter === 'fyers' ? 'Manage FYERS' : (activeFilter === 'paper' ? 'All SIM' : (activeFilter === 'mt5' ? 'All MT5' : 'Manage All'));

        card.innerHTML = `<div class="tv-de-pk-hdr"><span>${esc(title)} <span style="font-size:10px;opacity:0.6;font-weight:600;">· Live</span></span><button type="button" data-close="1" style="border:none;background:transparent;color:inherit;font-size:16px;cursor:pointer;padding:0 5px;">×</button></div>
            ${showSearch ? '<input type="search" class="tv-de-pk-search" placeholder="Search account, server, ID…" autocomplete="off" spellcheck="false" />' : ''}
            <div class="tv-de-pk-filters">${fltDefs.map((f) => `<button type="button" class="tv-de-pk-flt${f.id === activeFilter ? ' is-on' : ''}" data-flt="${f.id}">${esc(f.lbl)}</button>`).join('')}</div>
            <div class="tv-de-pk-rows">${allRows.length ? allRows.map(renderRowHtml).join('') : '<div style="font-size:11.5px;opacity:0.72;padding:10px 4px;text-align:center;">No accounts configured.</div>'}</div>
            <div class="tv-de-pk-actions">
                <button type="button" class="tv-de-pk-act" data-sub="positions">Positions</button>
                <button type="button" class="tv-de-pk-act" data-sub="orders">Orders</button>
                <button type="button" class="tv-de-pk-act" data-sub="all_accounts">${esc(manageLabel)}</button>
            </div>`;
        document.body.appendChild(card);
        _card = card;

        const searchEl = card.querySelector('.tv-de-pk-search');
        const applyFilter = () => {
            const q = String(searchEl?.value || '').trim().toLowerCase();
            card.querySelectorAll('[data-row-key]').forEach((el) => {
                const matchF = activeFilter === 'all' || (activeFilter === 'active' ? el.dataset.isActive === '1' : el.dataset.broker === activeFilter);
                const matchQ = !q || String(el.dataset.search || '').includes(q);
                el.style.display = (matchF && matchQ) ? 'flex' : 'none';
            });
            const mBtn = card.querySelector('[data-sub="all_accounts"]');
            if (mBtn) mBtn.textContent = activeFilter === 'fyers' ? 'Manage FYERS' : (activeFilter === 'paper' ? 'All SIM' : (activeFilter === 'mt5' ? 'All MT5' : 'Manage All'));
        };
        applyFilter();

        if (!isSheet) {
            const rect = anchorEl.getBoundingClientRect();
            const vw = root.innerWidth || 1200;
            const cRect = card.getBoundingClientRect();
            card.style.left = `${Math.round(Math.max(8, Math.min(vw - cRect.width - 8, rect.right - cRect.width)))}px`;
            card.style.bottom = `${Math.max(42, Math.round((root.innerHeight || 800) - rect.top + 8))}px`;
        }

        card.querySelector('[data-close="1"]')?.addEventListener('click', (e) => { e.stopPropagation(); close(); });
        card.querySelectorAll('[data-flt]').forEach((b) => b.addEventListener('click', (e) => {
            e.stopPropagation(); activeFilter = b.dataset.flt;
            card.querySelectorAll('[data-flt]').forEach((x) => x.classList.toggle('is-on', x === b));
            applyFilter();
        }));
        if (searchEl) {
            searchEl.addEventListener('input', applyFilter);
            searchEl.addEventListener('click', (e) => e.stopPropagation());
            if (!isSheet) setTimeout(() => { try { searchEl.focus({ preventScroll: true }); } catch (_) {} }, 20);
        }
        card.querySelectorAll('[data-acc]').forEach((el) => el.addEventListener('click', (e) => { e.stopPropagation(); switchAccount(el.dataset.broker, el.dataset.acc); }));
        card.querySelectorAll('[data-sub]').forEach((el) => el.addEventListener('click', (e) => {
            e.stopPropagation();
            const targetBroker = activeFilter !== 'all' && activeFilter !== 'active' ? activeFilter : (root.TVBottomDock?.activeTabId || 'mt5');
            jumpTo(targetBroker, el.dataset.sub);
        }));
        let kbdIdx = -1;
        if (typeof window !== 'undefined') {
            _escHandler = (e) => {
                if (!e) return;
                if (e.key === 'Escape') { close(); return; }
                const vis = [...card.querySelectorAll('[data-row-key]')].filter((x) => x.style.display !== 'none');
                if (e.key === 'ArrowDown' && vis.length) { e.preventDefault(); kbdIdx = (kbdIdx + 1) % vis.length; vis.forEach((x, i) => x.classList.toggle('is-kbd', i === kbdIdx)); vis[kbdIdx].scrollIntoView?.({ block: 'nearest' }); }
                else if (e.key === 'ArrowUp' && vis.length) { e.preventDefault(); kbdIdx = (kbdIdx - 1 + vis.length) % vis.length; vis.forEach((x, i) => x.classList.toggle('is-kbd', i === kbdIdx)); vis[kbdIdx].scrollIntoView?.({ block: 'nearest' }); }
                else if (e.key === 'Enter' && kbdIdx >= 0 && vis[kbdIdx]) { e.preventDefault(); vis[kbdIdx].click(); }
            };
            window.addEventListener('keydown', _escHandler);
        }
        _liveTimer = setInterval(patchLiveRows, 1000);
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

        const bd = document.createElement('div');
        bd.id = 'tv-de-peek-backdrop';
        bd.onclick = (e) => { e.stopPropagation(); close(); };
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
                ${row('accounts', '#2962ff', 'Switch Accounts', 'Compare live balances & positions across all brokers')}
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
            e.stopPropagation(); el.blur?.();
            root.TVDockEnhance?.setTabMode?.(el.dataset.tabmode);
            card.querySelectorAll('[data-tabmode]').forEach((b) => b.classList.toggle('is-on', b.dataset.tabmode === el.dataset.tabmode));
        }));
        card.querySelectorAll('[data-tool]').forEach((el) => el.addEventListener('click', (e) => {
            e.stopPropagation(); e.preventDefault();
            const act = el.dataset.tool; close();
            if (act === 'console') root.FlightRecorder?.toggleInspectorModal?.();
            else if (act === 'deploy') root.TVCommitStatus?.togglePopover?.();
            else if (act === 'accounts') open('all', document.getElementById('tv-de-mob-tools-btn') || document.body, { force: true });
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

    const api = { formatCompactMoney, formatExactMoney, buildPeekRows, buildExposureSummary, open, openToolsSheet, close, isOpen: () => Boolean(_card) };
    if (root) root.TVDockPeek = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
