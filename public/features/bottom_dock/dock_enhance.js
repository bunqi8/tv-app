/* Bottom Dock Tab UX Enhancer (`window.TVDockEnhance`).
 * Pure `computeTabLayout` dynamically expands as many tabs as fit (active first, then chart broker),
 * collapsing remaining inactive tabs to sleek icon-only chips with corner dot + count badge.
 * `localStorage` is written ONLY on explicit user collapse/expand toggle clicks (never on resize/tick). */
(function (root) {
    'use strict';

    if (root.TVDockEnhance && typeof root.TVDockEnhance.computeTabLayout === 'function') return;

    const MODE_KEY = 'tv_dock_tab_mode';
    const VALID_MODES = new Set(['auto', 'compact', 'expanded']);

    let _safeInsetPx = 0;
    let _ready = false;
    let _swipeBound = false;
    let _ctxBarEl = null;
    let _toggleBtnEl = null;
    let _tabMode = 'auto';
    let _resizeRaf = 0;
    let _lastDockRef = null;

    function loadTabMode() {
        try {
            const v = root.localStorage?.getItem?.(MODE_KEY);
            if (VALID_MODES.has(v)) _tabMode = v;
        } catch (_) {}
        return _tabMode;
    }

    function getTabMode() { return _tabMode; }

    function setTabMode(mode, dock = _lastDockRef) {
        const next = VALID_MODES.has(mode) ? mode : 'auto';
        _tabMode = next;
        try { root.localStorage?.setItem?.(MODE_KEY, next); } catch (_) {}
        applyResponsiveTabCollapse(dock);
        syncToggleBtn(dock);
    }

    function isTouchCompact() {
        if (typeof window === 'undefined') return false;
        const w = window.innerWidth || 1200;
        const coarse = Boolean(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
        return w <= 720 || coarse;
    }

    function computeTabLayout({ tabIds = [], activeTabId = '', chartBrokerId = '', availableWidthPx = 390, tabMode = 'auto', requiredWidths = {}, chipWidth = 44, gapPx = 4 } = {}) {
        const ids = Array.isArray(tabIds) ? tabIds.filter(Boolean) : [];
        const collapsed = new Set();
        const expanded = new Set();
        if (!ids.length) return { expanded, collapsed, mode: tabMode };

        if (tabMode === 'expanded') {
            for (const id of ids) expanded.add(id);
            return { expanded, collapsed, mode: 'expanded' };
        }
        const primary = ids.includes(activeTabId) ? activeTabId : ids[0];
        if (tabMode === 'compact') {
            expanded.add(primary);
            for (const id of ids) if (id !== primary) collapsed.add(id);
            return { expanded, collapsed, mode: 'compact' };
        }
        // 'auto': phones (<600px) keep 1 active tab fully wide; wider screens expand as many as genuinely fit
        const avail = Math.max(0, Number(availableWidthPx || 0));
        if (avail <= 560) {
            expanded.add(primary);
            for (const id of ids) if (id !== primary) collapsed.add(id);
            return { expanded, collapsed, mode: 'auto' };
        }
        const priority = [primary];
        if (chartBrokerId && ids.includes(chartBrokerId) && !priority.includes(chartBrokerId)) priority.push(chartBrokerId);
        for (const id of ids) if (!priority.includes(id)) priority.push(id);

        const req = (id) => Math.max(116, Number(requiredWidths[id] || 175));
        let used = 0;
        for (let i = 0; i < priority.length; i++) {
            const id = priority[i];
            const remainingOthers = priority.length - i - 1;
            const reserveChips = remainingOthers * (chipWidth + gapPx);
            const needed = req(id) + (expanded.size > 0 ? gapPx : 0);
            if (expanded.size === 0 || (used + needed + reserveChips) <= avail) {
                expanded.add(id);
                used += needed;
            } else {
                collapsed.add(id);
                used += chipWidth + gapPx;
            }
        }
        return { expanded, collapsed, mode: 'auto' };
    }

    function measureSafeBottomPx() {
        if (typeof document === 'undefined' || !document.body) return 0;
        try {
            const probe = document.createElement('div');
            probe.style.cssText = 'position:fixed;bottom:0;left:0;width:0;height:env(safe-area-inset-bottom,0px);pointer-events:none;visibility:hidden;';
            document.body.appendChild(probe);
            const h = Math.round(probe.getBoundingClientRect().height || 0);
            probe.remove();
            _safeInsetPx = Math.max(0, Math.min(64, h));
        } catch (_) {}
        return _safeInsetPx;
    }

    function getEffectiveStripHeight() {
        if (!isTouchCompact()) return 34;
        const safe = _safeInsetPx || measureSafeBottomPx();
        return 44 + Math.max(4, safe);
    }

    function compactMobileTitle(rawTitle, id) {
        const s = String(rawTitle || '').trim();
        if (id === 'paper' && /^paper\s+simulator/i.test(s)) return 'Paper';
        if (/^5ers\s*bootcamp/i.test(s)) return '5ers';
        if (/^metaquotes-demo/i.test(s)) return 'MQ-Demo';
        if (/^deriv-demo/i.test(s)) return 'Deriv';
        return s.replace(/Simulator$/i, '').replace(/BootCamp$/i, '').replace(/\s+Touch$/i, '').trim() || (id === 'paper' ? 'Paper' : id.toUpperCase());
    }

    function estimateTabRequiredWidth(id, tab, isDesk) {
        const title = String(tab?.title || id || '');
        const live = String(tab?.openLiveText || tab?.liveText || tab?.closedLiveText || '');
        const bdg = String(tab?.badge || '');
        const sub = String(tab?.subBadge || '');
        const other = Number(tab?.otherActiveCount || 0) > 0 ? 28 : 0;
        if (!isDesk) {
            const line1 = title.length * 7.4 + (id === 'paper' ? 30 : 0) + (bdg ? 26 : 0) + 46;
            const line2 = live.length * 6.8 + 40;
            return Math.min(260, Math.max(132, Math.ceil(Math.max(line1, line2))));
        }
        const subW = (sub && !/^WS$/i.test(sub)) ? (sub.length * 6.5 + 18) : 0;
        const simW = id === 'paper' ? 30 : 0;
        return Math.min(310, Math.max(128, Math.ceil(title.length * 7 + live.length * 6.8 + (bdg ? 26 : 0) + other + subW + simW + 64)));
    }

    function buildTabDetailRight({ id, tab, snap, mt5Metrics, formatMoney } = {}) {
        const fmt = typeof formatMoney === 'function' ? formatMoney : (v, s) => `${s}${Math.round(Number(v || 0))}`;
        const rawBdg = String(tab?.badge || '').trim();
        const otherCnt = Number(tab?.otherActiveCount || 0);
        const badgeText = /^\d+$/.test(rawBdg) ? `${rawBdg}P` : rawBdg;
        let rightMeta = '';
        let rightMetaColor = '';

        if (id === 'mt5' && mt5Metrics) {
            const sym = mt5Metrics.currencySym || '$';
            const bal = Number(mt5Metrics.balance || 0);
            const pnl = Number(mt5Metrics.unrealizedPnl || 0);
            const posLen = Array.isArray(mt5Metrics.positions) ? mt5Metrics.positions.length : 0;
            const ordLen = Array.isArray(mt5Metrics.orders) ? mt5Metrics.orders.length : 0;
            if (Math.abs(pnl) >= 0.01 && bal > 0) {
                const pct = (pnl / bal) * 100;
                rightMeta = `${pct > 0 ? '+' : ''}${pct.toFixed(1)}% · Bal ${fmt(bal, sym, false)}`;
                rightMetaColor = pct >= 0 ? '#089981' : '#f23645';
            } else if (bal > 0) {
                rightMeta = (posLen || ordLen) ? `${posLen}P${ordLen ? `·${ordLen}O` : ''}` : `Bal ${fmt(bal, sym, false)}`;
            }
        } else if (id === 'fyers' && snap) {
            const posLen = Array.isArray(snap.positions) ? snap.positions.filter((p) => Number(p.netQty || 0) !== 0).length : 0;
            const ordLen = Array.isArray(snap.orders) ? snap.orders.length : 0;
            const holdLen = Array.isArray(snap.holdings) ? snap.holdings.length : 0;
            const pnl = Number(snap.unrealizedPnl || 0);
            const bal = Number(snap.balance || 0);
            const eq = Number(snap.equity || 0);
            if (Math.abs(pnl) >= 0.01 && (bal || eq) > 0) {
                const pct = (pnl / (bal || eq)) * 100;
                rightMeta = `${pct > 0 ? '+' : ''}${pct.toFixed(1)}%`;
                rightMetaColor = pct >= 0 ? '#089981' : '#f23645';
            } else if (holdLen > 0) {
                rightMeta = `${posLen}P · ${holdLen}H`;
            } else if (posLen > 0 || ordLen > 0) {
                rightMeta = `${posLen}P · ${ordLen}O`;
            } else {
                rightMeta = 'View-Only · Flat';
            }
        } else if (id === 'paper' && snap) {
            const ov = snap.activeOverview || null;
            const curPos = Array.isArray(snap.positions) ? snap.positions.length : 0;
            const bal = Number(snap.balance || 0);
            const pnl = Number(snap.unrealizedPnl || 0);
            const sym = snap.currencySym || '$';
            if (curPos === 0 && otherCnt > 0) {
                const sumTxt = ov?.otherSummaryText ? ov.otherSummaryText.replace(/^.*?:\s*/, '') : `${otherCnt} active`;
                rightMeta = `Other: ${sumTxt.slice(0, 14)}`;
                rightMetaColor = '#d97706';
            } else if (Math.abs(pnl) >= 0.01 && bal > 0) {
                const pct = (pnl / bal) * 100;
                rightMeta = `${pct > 0 ? '+' : ''}${pct.toFixed(1)}% · Bal ${fmt(bal, sym, false)}`;
                rightMetaColor = pct >= 0 ? '#089981' : '#f23645';
            } else {
                rightMeta = curPos > 0 ? `${curPos}P open` : 'Sim · Flat';
            }
        }
        return {
            badgeText,
            otherChip: otherCnt > 0 ? `+${otherCnt}` : '',
            rightMeta,
            rightMetaColor,
            rawCount: rawBdg,
        };
    }

    function parseLiveSplit(rawSrc, pk) {
        const s = String(rawSrc || '').trim();
        if (!s) return { main: '', delta: '' };
        const pIdx = s.indexOf(' (');
        const hasDelta = pIdx > 0 && s.endsWith(')');
        const mainRaw = hasDelta ? s.slice(0, pIdx) : s;
        const deltaRaw = hasDelta ? s.slice(pIdx + 1) : '';
        let main = mainRaw;
        if (mainRaw && pk?.formatCompactMoney) {
            const m = mainRaw.match(/^([+$−₹-]*)([\d,]+(?:\.\d+)?)$/);
            if (m) {
                const val = parseFloat(m[2].replace(/,/g, '')) * (/[−-]/.test(m[1]) ? -1 : 1);
                const sym = m[1].includes('₹') ? '₹' : '$';
                if (Number.isFinite(val)) {
                    // Keep exact value when <= 99999; compact large millions cleanly
                    main = Math.abs(val) >= 1e6 ? pk.formatCompactMoney(val, sym, false) : mainRaw;
                }
            }
        }
        return { main, delta: deltaRaw };
    }

    function ensureMobileToolsBtn(dock) {
        if (!dock?.stripEl || dock.stripEl.querySelector('#tv-de-mob-tools-btn')) return;
        const b = document.createElement('button');
        b.type = 'button';
        b.id = 'tv-de-mob-tools-btn';
        b.title = 'Console, Deploy, Accounts & Tools';
        b.setAttribute('aria-label', 'Tools and tab view');
        b.innerHTML = `<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg><span>Tools</span><span id="tv-de-mob-tools-dot"></span>`;
        b.addEventListener('click', (e) => {
            e.stopPropagation();
            root.TVDockPeek?.openToolsSheet?.();
        });
        dock.stripEl.appendChild(b);
    }

    function ensureDesktopToggleBtn(dock) {
        if (!dock?.tabsEl || dock.stripEl?.querySelector('#tv-de-tab-toggle-btn')) return;
        const b = document.createElement('button');
        b.type = 'button';
        b.id = 'tv-de-tab-toggle-btn';
        b.addEventListener('click', (e) => {
            e.stopPropagation();
            const hasCollapsed = Boolean(dock.tabsEl.querySelector('.tv-dock-tab-group[data-de-collapsed="1"]'));
            if (_tabMode === 'compact' || hasCollapsed) setTabMode('expanded', dock);
            else setTabMode('compact', dock);
        });
        b.addEventListener('dblclick', (e) => {
            e.stopPropagation();
            setTabMode('auto', dock);
        });
        dock.tabsEl.parentNode.insertBefore(b, dock.tabsEl.nextSibling);
        _toggleBtnEl = b;
        syncToggleBtn(dock);
    }

    function syncToggleBtn(dock) {
        const b = _toggleBtnEl || (typeof document !== 'undefined' ? document.getElementById('tv-de-tab-toggle-btn') : null);
        if (!b || !dock?.tabsEl) return;
        const hasCollapsed = Boolean(dock.tabsEl.querySelector('.tv-dock-tab-group[data-de-collapsed="1"]'));
        b.classList.toggle('is-compact', _tabMode === 'compact');
        b.title = hasCollapsed ? 'Expand all tabs (double-click for Auto)' : 'Focus active tab · collapse others to icons (double-click for Auto)';
        b.setAttribute('aria-label', hasCollapsed ? 'Expand all tabs' : 'Collapse inactive tabs');
        // Double-chevron outward when collapsed, inward when expanded
        b.innerHTML = hasCollapsed
            ? '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>'
            : '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/></svg>';
    }

    function applyResponsiveTabCollapse(dock = _lastDockRef) {
        if (!_ready || !dock?.tabsEl || !dock?.tabs || !dock?.tabEls) return;
        const visibleIds = (dock.tabOrder || []).filter((id) => {
            const t = dock.tabs.get(id);
            return Boolean(t && t.visible);
        });
        const touch = isTouchCompact();
        const isDesk = !touch;
        const vw = (typeof window !== 'undefined' && window.innerWidth) || 1200;
        let availW = 0;
        if (touch) {
            availW = Math.max(180, (dock.stripEl?.clientWidth || vw) - 48);
        } else {
            const stripW = dock.stripEl?.clientWidth || vw;
            const rightW = dock.stripEl?.querySelector('#tv-dock-right')?.offsetWidth || 180;
            const ctxW = _ctxBarEl?.offsetWidth || 0;
            availW = Math.max(180, stripW - rightW - ctxW - 44);
        }
        const requiredWidths = {};
        for (const id of visibleIds) {
            requiredWidths[id] = estimateTabRequiredWidth(id, dock.tabs.get(id), isDesk);
        }
        const layout = computeTabLayout({
            tabIds: visibleIds,
            activeTabId: dock.activeTabId || '',
            chartBrokerId: dock.getChartBrokerId ? dock.getChartBrokerId() : '',
            availableWidthPx: availW,
            tabMode: _tabMode,
            requiredWidths,
            chipWidth: touch ? 44 : 36,
            gapPx: touch ? 0 : 4,
        });
        if (dock.root) dock.root.setAttribute('data-de-tab-mode', _tabMode);
        for (const id of visibleIds) {
            const refs = dock.tabEls.get(id);
            if (!refs?.groupEl) continue;
            const isCol = layout.collapsed.has(id);
            const nextVal = isCol ? '1' : '0';
            if (refs.groupEl.getAttribute('data-de-collapsed') !== nextVal) {
                refs.groupEl.setAttribute('data-de-collapsed', nextVal);
            }
            if (refs._deMTtl && isTouchCompact()) {
                const full = String(dock.tabs.get(id)?.title || '').trim();
                const useTxt = _tabMode === 'expanded' ? compactMobileTitle(full, id) : (full || compactMobileTitle(full, id));
                if (refs._deMTtl.textContent !== useTxt) refs._deMTtl.textContent = useTxt;
            }
        }
        syncToggleBtn(dock);
    }

    function syncToolsAlertDot() {
        if (typeof document === 'undefined') return;
        const dot = document.getElementById('tv-de-mob-tools-dot');
        if (!dot) return;
        const frCol = String(document.getElementById('tv-fr-hud-dot')?.style?.background || '');
        const isBad = /242,\s*54,\s*69|f23645|dc2626|217,\s*119,\s*6|d97706|f59e0b/i.test(frCol);
        dot.style.display = isBad ? 'block' : 'none';
        dot.style.background = /242|f23645|dc2626/i.test(frCol) ? '#f23645' : '#d97706';
    }

    function ensureSwipeHandle(dock) {
        if (!dock?.stripEl || dock.stripEl.querySelector('#tv-de-swipe-handle')) return;
        const h = document.createElement('div');
        h.id = 'tv-de-swipe-handle';
        dock.stripEl.appendChild(h);
    }

    function bindSwipe(dock) {
        if (_swipeBound || !dock?.stripEl) return;
        _swipeBound = true;
        let startY = null, startX = null, active = false;
        dock.stripEl.addEventListener('touchstart', (e) => {
            const t = e.touches && e.touches[0];
            if (!t) return;
            startY = t.clientY; startX = t.clientX; active = true;
        }, { passive: true });
        dock.stripEl.addEventListener('touchmove', (e) => {
            if (!active || startY == null) return;
            const t = e.touches && e.touches[0];
            if (!t) return;
            const dy = t.clientY - startY;
            if (Math.abs(t.clientX - startX) > 28) { active = false; return; }
            if (!dock.isOpen && dy < -28) {
                active = false;
                dock.openTab(dock.activeTabId || dock.getPreferredBrokerTabId(), { userInitiated: true, source: 'swipe_up' });
            } else if (dock.isOpen && dy > 32 && !dock.isFullscreen) {
                active = false;
                dock.collapse('swipe_down');
            }
        }, { passive: true });
        const end = () => { active = false; startY = null; startX = null; };
        dock.stripEl.addEventListener('touchend', end, { passive: true });
        dock.stripEl.addEventListener('touchcancel', end, { passive: true });
    }

    function ensureBtnNodes(dock, id, refs) {
        if (!refs?.btn || refs._deReady) return;
        refs._deReady = true;
        const btn = refs.btn;
        const origIcon = btn.firstChild;
        if (origIcon && origIcon.classList) origIcon.classList.add('tv-de-desk-ico');

        const dot = document.createElement('span');
        dot.className = 'tv-de-dot';
        btn.insertBefore(dot, btn.firstChild);
        btn.classList.add('tv-de-has-dot');
        refs._deDot = dot;
        refs._deDeskIco = origIcon;

        if (id === 'paper') {
            const sim = document.createElement('span');
            sim.className = 'tv-de-sim-tag';
            sim.textContent = 'SIM';
            btn.insertBefore(sim, refs.liveEl || null);
            refs._deSim = sim;
        }

        const otherChip = document.createElement('span');
        otherChip.className = 'tv-de-other-chip';
        otherChip.style.display = 'none';
        btn.insertBefore(otherChip, refs.subEl || null);
        refs._deOther = otherChip;

        const mobView = document.createElement('span');
        mobView.className = 'tv-de-mob-view';
        mobView.innerHTML = `<span class="tv-de-mob-exp">
            <span class="tv-de-m1"><span class="tv-de-m1-ico"></span><span class="tv-de-mdot"></span><span class="tv-de-mttl"></span>${id === 'paper' ? '<span class="tv-de-sim-tag">SIM</span>' : ''}<span class="tv-de-mbdg" style="display:none;"></span><span class="tv-de-mother" style="display:none;"></span></span>
            <span class="tv-de-m2"><span class="tv-de-mbal"></span><span class="tv-de-mdelta" style="display:none;"></span><span class="tv-de-msub" style="display:none;"></span><span class="tv-de-mmore" style="display:none;"></span></span>
        </span>
        <span class="tv-de-mob-ico"><span class="tv-de-mico-svg"></span><span class="tv-de-mico-dot"></span><span class="tv-de-mico-bdg" style="display:none;"></span></span>`;
        btn.appendChild(mobView);
        refs._deMobView = mobView;
        refs._deM1Ico = mobView.querySelector('.tv-de-m1-ico');
        refs._deMDot = mobView.querySelector('.tv-de-mdot');
        refs._deMTtl = mobView.querySelector('.tv-de-mttl');
        refs._deMBal = mobView.querySelector('.tv-de-mbal');
        refs._deMDelta = mobView.querySelector('.tv-de-mdelta');
        refs._deMSub = mobView.querySelector('.tv-de-msub');
        refs._deMBdg = mobView.querySelector('.tv-de-mbdg');
        refs._deMOther = mobView.querySelector('.tv-de-mother');
        refs._deMMore = mobView.querySelector('.tv-de-mmore');
        refs._deMIcoSvg = mobView.querySelector('.tv-de-mico-svg');
        refs._deMIcoDot = mobView.querySelector('.tv-de-mico-dot');
        refs._deMIcoBdg = mobView.querySelector('.tv-de-mico-bdg');

        if (['mt5', 'fyers', 'paper'].includes(id)) {
            const peekBtn = document.createElement('button');
            peekBtn.type = 'button';
            peekBtn.className = 'tv-de-peek-btn';
            peekBtn.title = 'Quick account peek & switch';
            peekBtn.innerHTML = '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>';
            peekBtn.addEventListener('click', (e) => {
                e.stopPropagation(); e.preventDefault();
                root.TVDockPeek?.open?.(id, refs.groupEl || peekBtn);
            });
            refs.groupEl.appendChild(peekBtn);
            refs._dePeek = peekBtn;

            let lpTimer = null;
            btn.addEventListener('touchstart', () => {
                if (!isTouchCompact()) return;
                lpTimer = setTimeout(() => { lpTimer = null; root.TVDockPeek?.open?.(id, btn); }, 460);
            }, { passive: true });
            const cancelLp = () => { if (lpTimer) { clearTimeout(lpTimer); lpTimer = null; } };
            btn.addEventListener('touchend', cancelLp, { passive: true });
            btn.addEventListener('touchmove', cancelLp, { passive: true });
            btn.addEventListener('touchcancel', cancelLp, { passive: true });
        }
    }

    function enhanceTab(dock, id, refs, tab) {
        if (!_ready || !refs?.btn || !tab) return;
        _lastDockRef = dock;
        ensureBtnNodes(dock, id, refs);

        const chartBroker = dock.getChartBrokerId ? dock.getChartBrokerId() : '';
        refs.btn.classList.toggle('is-chart-broker', Boolean(chartBroker && chartBroker === id));

        const subTxt = String(tab.subBadge || '');
        const stateCls = id === 'paper'
            ? 'is-paper'
            : ((tab.algoOff || !tab.connected || /OFF|EXP|401/i.test(subTxt))
                ? 'is-offline'
                : (/STALL|REST|DNS|DEG|ERR|…/i.test(subTxt) ? 'is-degraded' : 'is-online'));
        if (refs._deDot) refs._deDot.className = `tv-de-dot ${stateCls}`;
        if (refs.subEl) refs.subEl.classList.toggle('tv-de-hide-ws', /^WS$/i.test(subTxt));

        const otherCnt = Number(tab.otherActiveCount || 0);
        if (refs._deOther) {
            if (otherCnt > 0) {
                const txt = `+${otherCnt}`;
                if (refs._deOther.textContent !== txt) refs._deOther.textContent = txt;
                refs._deOther.title = `${otherCnt} other account(s) also have open positions/orders`;
                refs._deOther.style.display = 'inline-block';
            } else refs._deOther.style.display = 'none';
        }

        if (refs._deMobView) {
            const iconHtml = String(tab.icon || refs._deDeskIco?.innerHTML || '');
            if (iconHtml && refs._deIconHtml !== iconHtml) {
                refs._deIconHtml = iconHtml;
                if (refs._deM1Ico) refs._deM1Ico.innerHTML = iconHtml;
                if (refs._deMIcoSvg) refs._deMIcoSvg.innerHTML = iconHtml;
            }
            if (refs._deMDot) refs._deMDot.className = `tv-de-mdot ${stateCls}`;
            if (refs._deMIcoDot) refs._deMIcoDot.className = `tv-de-mico-dot ${stateCls}`;

            const fullTitle = String(tab.title || refs.titleEl?.textContent || '').trim();
            const mTitle = _tabMode === 'expanded' ? compactMobileTitle(fullTitle, id) : (fullTitle || compactMobileTitle(fullTitle, id));
            if (refs._deMTtl && refs._deMTtl.textContent !== mTitle) refs._deMTtl.textContent = mTitle;

            const rawSrc = String(tab.openLiveText || tab.liveText || tab.closedLiveText || refs.liveMainEl?.textContent || '').trim();
            const parts = parseLiveSplit(rawSrc, root.TVDockPeek);
            if (refs._deMBal && refs._deMBal.textContent !== parts.main) refs._deMBal.textContent = parts.main;
            if (refs._deMDelta) {
                if (parts.delta) {
                    if (refs._deMDelta.textContent !== parts.delta) refs._deMDelta.textContent = parts.delta;
                    if (tab.liveColor && refs._deMDelta.style.color !== tab.liveColor) refs._deMDelta.style.color = tab.liveColor;
                    refs._deMDelta.style.display = 'inline';
                    if (refs._deMBal) refs._deMBal.style.color = '';
                } else {
                    refs._deMDelta.style.display = 'none';
                    if (refs._deMBal) refs._deMBal.style.color = (tab.liveColor && tab.liveColor !== '') ? tab.liveColor : '';
                }
            }
            if (refs._deMSub) {
                if (subTxt && !/^WS$/i.test(subTxt) && !/^IDLE$/i.test(subTxt)) {
                    if (refs._deMSub.textContent !== subTxt) refs._deMSub.textContent = subTxt;
                    refs._deMSub.classList.toggle('is-bad', stateCls === 'is-offline');
                    refs._deMSub.style.display = 'inline-block';
                } else refs._deMSub.style.display = 'none';
            }
            const bp = root.TVBrokerPanel;
            const mt5Metrics = (id === 'mt5' && bp?.getMt5AccountMetrics && root.MT5API?.getActiveAccount)
                ? bp.getMt5AccountMetrics(root.MT5API.getActiveAccount())
                : null;
            const snap = (id !== 'mt5' && bp?.getBrokerSnapshot) ? bp.getBrokerSnapshot(id) : null;
            const detail = buildTabDetailRight({ id, tab, snap, mt5Metrics, formatMoney: root.TVDockPeek?.formatCompactMoney });

            if (refs._deMBdg) {
                if (detail.badgeText) {
                    if (refs._deMBdg.textContent !== detail.badgeText) refs._deMBdg.textContent = detail.badgeText;
                    refs._deMBdg.style.display = 'inline-block';
                } else refs._deMBdg.style.display = 'none';
            }
            if (refs._deMOther) {
                if (detail.otherChip) {
                    if (refs._deMOther.textContent !== detail.otherChip) refs._deMOther.textContent = detail.otherChip;
                    refs._deMOther.style.display = 'inline-block';
                } else refs._deMOther.style.display = 'none';
            }
            if (refs._deMMore) {
                if (detail.rightMeta) {
                    if (refs._deMMore.textContent !== detail.rightMeta) refs._deMMore.textContent = detail.rightMeta;
                    if (refs._deMMore.style.color !== (detail.rightMetaColor || '')) refs._deMMore.style.color = detail.rightMetaColor || '';
                    refs._deMMore.style.display = 'inline-block';
                } else refs._deMMore.style.display = 'none';
            }
            if (refs._deMIcoBdg) {
                if (detail.rawCount) {
                    if (refs._deMIcoBdg.textContent !== detail.rawCount) refs._deMIcoBdg.textContent = detail.rawCount;
                    refs._deMIcoBdg.style.display = 'inline-block';
                } else refs._deMIcoBdg.style.display = 'none';
            }
        }
    }

    function renderContextBar(dock) {
        if (!_ready || !dock?.stripEl) return;
        _lastDockRef = dock;
        const right = dock.stripEl.querySelector('#tv-dock-right');
        if (!right) return;
        if (!_ctxBarEl) {
            _ctxBarEl = document.createElement('div');
            _ctxBarEl.id = 'tv-de-context-bar';
            right.parentNode.insertBefore(_ctxBarEl, right);
        }
        const pk = root.TVDockPeek;
        if (pk) {
            const target = ['mt5', 'fyers', 'paper'].includes(dock.activeTabId) ? dock.activeTabId : (dock.getPreferredBrokerTabId?.() || 'mt5');
            const exp = pk.buildExposureSummary();
            const expParts = [];
            if (exp.hasUsd) expParts.push(`<span class="${exp.usdPnl >= 0 ? 'tv-de-pos' : 'tv-de-neg'}">${pk.formatCompactMoney(exp.usdPnl, '$', true)}</span>`);
            if (exp.hasInr) expParts.push(`<span class="${exp.inrPnl >= 0 ? 'tv-de-pos' : 'tv-de-neg'}">${pk.formatCompactMoney(exp.inrPnl, '₹', true)}</span>`);
            const expHtml = expParts.length ? `<span class="tv-de-exp-pill" title="Combined open floating P&L across live accounts (currencies kept separate)">${expParts.join(' · ')}</span>` : '';
            const sig = `all|${expHtml}`;
            if (_ctxBarEl.dataset.sig !== sig) {
                _ctxBarEl.dataset.sig = sig;
                _ctxBarEl.innerHTML = `${expHtml}<button type="button" class="tv-de-ctx-btn" data-act="peek" title="Unified account switcher across MT5, FYERS & Paper SIM">Accounts ▾</button>`;
                _ctxBarEl.querySelector('[data-act="peek"]')?.addEventListener('click', (e) => { e.stopPropagation(); pk.open('all', e.currentTarget); });
            }
        }
        syncToolsAlertDot();
        applyResponsiveTabCollapse(dock);
    }

    async function loadDepsAndInit(dock) {
        _lastDockRef = dock;
        loadTabMode();
        try {
            if (typeof root.TVLazyLoadFeature === 'function') {
                await Promise.all([
                    root.TVLazyLoadFeature('features/bottom_dock/dock_styles.js?v=20261225dp3', { immediate: true }),
                    root.TVLazyLoadFeature('features/bottom_dock/dock_peek.js?v=20261225dp3', { immediate: true }),
                ]);
            }
        } catch (_) {}
        root.TVDockEnhanceStyles?.inject?.();
        _ready = true;
        measureSafeBottomPx();
        ensureSwipeHandle(dock);
        ensureDesktopToggleBtn(dock);
        ensureMobileToolsBtn(dock);
        bindSwipe(dock);
        syncToolsAlertDot();
        if (dock?.tabs && dock?.tabEls) {
            for (const [id, refs] of dock.tabEls.entries()) {
                enhanceTab(dock, id, refs, dock.tabs.get(id));
            }
            renderContextBar(dock);
            dock.syncLayout?.();
        }
        const onResize = () => {
            if (_resizeRaf) return;
            _resizeRaf = (root.requestAnimationFrame || ((fn) => setTimeout(fn, 16)))(() => {
                _resizeRaf = 0;
                measureSafeBottomPx();
                applyResponsiveTabCollapse(dock);
                dock?.syncLayout?.();
            });
        };
        root.addEventListener('resize', onResize);
        root.addEventListener('orientationchange', () => setTimeout(onResize, 180));
    }

    const api = {
        init: loadDepsAndInit,
        enhanceTab,
        renderContextBar,
        computeTabLayout,
        buildTabDetailRight,
        applyResponsiveTabCollapse,
        getTabMode,
        setTabMode,
        getEffectiveStripHeight,
        measureSafeBottomPx,
        compactMobileTitle,
        isTouchCompact,
    };
    root.TVDockEnhance = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (root.TVBottomDock) loadDepsAndInit(root.TVBottomDock);
})(typeof window !== 'undefined' ? window : globalThis);
