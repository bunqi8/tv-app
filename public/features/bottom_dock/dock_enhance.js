/* Bottom Dock Tab UX Enhancer (`window.TVDockEnhance`).
 * Orchestrates modular `dock_styles.js` + `dock_peek.js` to provide:
 *  - Left-grouped desktop tabs with unified status dot, Paper SIM badge, explicit `+N` chip, and Quick-Peek `▾`
 *  - Right-side desktop context actions + separate USD/INR exposure summary pill
 *  - Equal-width 2-line mobile tabs + gesture-safe `env(safe-area-inset-bottom)` clearance + swipe-up drawer gesture */
(function (root) {
    'use strict';

    if (root.TVDockEnhance) return;

    let _safeInsetPx = 0;
    let _ready = false;
    let _swipeBound = false;
    let _ctxBarEl = null;

    function isTouchCompact() {
        if (typeof window === 'undefined') return false;
        const w = window.innerWidth || 1200;
        const coarse = Boolean(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
        return w <= 720 || coarse;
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

    function getEffectiveStripHeight(baseH = 34) {
        if (!isTouchCompact()) return 32;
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

    function ensureMobileToolsBtn(dock) {
        if (!dock?.stripEl || dock.stripEl.querySelector('#tv-de-mob-tools-btn')) return;
        const b = document.createElement('button');
        b.type = 'button';
        b.id = 'tv-de-mob-tools-btn';
        b.title = 'Console, Deploy, Accounts & Tools';
        b.innerHTML = `<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg><span>Tools</span><span id="tv-de-mob-tools-dot"></span>`;
        b.addEventListener('click', (e) => {
            e.stopPropagation();
            root.TVDockPeek?.openToolsSheet?.();
        });
        dock.stripEl.appendChild(b);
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
            startY = t.clientY;
            startX = t.clientX;
            active = true;
        }, { passive: true });
        dock.stripEl.addEventListener('touchmove', (e) => {
            if (!active || startY == null) return;
            const t = e.touches && e.touches[0];
            if (!t) return;
            const dy = t.clientY - startY;
            const dx = Math.abs(t.clientX - startX);
            if (dx > 28) { active = false; return; }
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
        const dot = document.createElement('span');
        dot.className = 'tv-de-dot';
        btn.insertBefore(dot, btn.firstChild);
        btn.classList.add('tv-de-has-dot');
        refs._deDot = dot;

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
        mobView.innerHTML = `<span class="tv-de-m1"><span class="tv-de-mdot"></span><span class="tv-de-mttl"></span></span><span class="tv-de-m2"><span class="tv-de-mbal"></span><span class="tv-de-mbdg" style="display:none;"></span></span>`;
        btn.appendChild(mobView);
        refs._deMobView = mobView;
        refs._deMDot = mobView.querySelector('.tv-de-mdot');
        refs._deMTtl = mobView.querySelector('.tv-de-mttl');
        refs._deMBal = mobView.querySelector('.tv-de-mbal');
        refs._deMBdg = mobView.querySelector('.tv-de-mbdg');

        if (['mt5', 'fyers', 'paper'].includes(id)) {
            const peekBtn = document.createElement('button');
            peekBtn.type = 'button';
            peekBtn.className = 'tv-de-peek-btn';
            peekBtn.title = 'Quick account peek & switch';
            peekBtn.innerHTML = '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>';
            peekBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                e.preventDefault();
                root.TVDockPeek?.open?.(id, refs.groupEl || peekBtn);
            });
            refs.groupEl.appendChild(peekBtn);
            refs._dePeek = peekBtn;

            // Long-press on mobile opens Quick-Peek bottom sheet
            let lpTimer = null;
            btn.addEventListener('touchstart', () => {
                if (!isTouchCompact()) return;
                lpTimer = setTimeout(() => {
                    lpTimer = null;
                    root.TVDockPeek?.open?.(id, btn);
                }, 460);
            }, { passive: true });
            const cancelLp = () => { if (lpTimer) { clearTimeout(lpTimer); lpTimer = null; } };
            btn.addEventListener('touchend', cancelLp, { passive: true });
            btn.addEventListener('touchmove', cancelLp, { passive: true });
            btn.addEventListener('touchcancel', cancelLp, { passive: true });
        }
    }

    function enhanceTab(dock, id, refs, tab) {
        if (!_ready || !refs?.btn || !tab) return;
        ensureBtnNodes(dock, id, refs);

        const chartBroker = dock.getChartBrokerId ? dock.getChartBrokerId() : '';
        refs.btn.classList.toggle('is-chart-broker', Boolean(chartBroker && chartBroker === id));

        const subTxt = String(tab.subBadge || '');
        if (refs._deDot) {
            refs._deDot.className = 'tv-de-dot';
            if (id === 'paper') refs._deDot.classList.add('is-paper');
            else if (tab.algoOff || !tab.connected || /OFF|EXP|401/i.test(subTxt)) refs._deDot.classList.add('is-offline');
            else if (/STALL|REST|DNS|DEG|ERR|…/i.test(subTxt)) refs._deDot.classList.add('is-degraded');
            else refs._deDot.classList.add('is-online');
        }

        if (refs.subEl) {
            refs.subEl.classList.toggle('tv-de-hide-ws', /^WS$/i.test(subTxt));
        }

        const otherCnt = Number(tab.otherActiveCount || 0);
        if (refs._deOther) {
            if (otherCnt > 0) {
                const txt = `+${otherCnt}`;
                if (refs._deOther.textContent !== txt) refs._deOther.textContent = txt;
                refs._deOther.title = `${otherCnt} other account(s) also have open positions/orders`;
                refs._deOther.style.display = 'inline-block';
            } else {
                refs._deOther.style.display = 'none';
            }
        }
        if (refs._deMobView) {
            const dotCls = refs._deDot ? refs._deDot.className.replace('tv-de-dot', 'tv-de-mdot') : 'tv-de-mdot';
            if (refs._deMDot && refs._deMDot.className !== dotCls) refs._deMDot.className = dotCls;
            const mTitle = compactMobileTitle(tab.title || refs.titleEl?.textContent || '', id);
            if (refs._deMTtl && refs._deMTtl.textContent !== mTitle) refs._deMTtl.textContent = mTitle;
            const rawSrc = String(tab.openLiveText || tab.liveText || tab.closedLiveText || refs.liveMainEl?.textContent || '').trim();
            const rawMain = rawSrc.includes(' (') ? rawSrc.slice(0, rawSrc.indexOf(' (')) : rawSrc;
            const pk = root.TVDockPeek;
            let mobTxt = rawMain;
            if (rawMain && pk?.formatCompactMoney) {
                const m = rawMain.match(/^([+$−₹-]*)([\d,]+(?:\.\d+)?)$/);
                if (m) {
                    const sym = m[1].includes('₹') ? '₹' : '$';
                    const neg = /[−-]/.test(m[1]) ? -1 : 1;
                    const val = parseFloat(m[2].replace(/,/g, '')) * neg;
                    if (Number.isFinite(val)) mobTxt = pk.formatCompactMoney(val, sym, false);
                }
            }
            if (refs._deMBal && refs._deMBal.textContent !== mobTxt) refs._deMBal.textContent = mobTxt;
            const mobCol = tab.liveColor && tab.liveColor !== '' ? tab.liveColor : '';
            if (refs._deMBal && mobCol && refs._deMBal.style.color !== mobCol) refs._deMBal.style.color = mobCol;
            const bdg = String(tab.badge || '').trim();
            if (refs._deMBdg) {
                if (bdg) {
                    if (refs._deMBdg.textContent !== bdg) refs._deMBdg.textContent = bdg;
                    refs._deMBdg.style.display = 'inline-block';
                } else refs._deMBdg.style.display = 'none';
            }
        }
    }

    function renderContextBar(dock) {
        if (!_ready || !dock?.stripEl) return;
        const right = dock.stripEl.querySelector('#tv-dock-right');
        if (!right) return;
        if (!_ctxBarEl) {
            _ctxBarEl = document.createElement('div');
            _ctxBarEl.id = 'tv-de-context-bar';
            right.parentNode.insertBefore(_ctxBarEl, right);
        }
        const pk = root.TVDockPeek;
        if (!pk) return;
        const target = ['mt5', 'fyers', 'paper'].includes(dock.activeTabId) ? dock.activeTabId : (dock.getPreferredBrokerTabId?.() || 'mt5');
        const exp = pk.buildExposureSummary();
        const expParts = [];
        if (exp.hasUsd) expParts.push(`<span class="${exp.usdPnl >= 0 ? 'tv-de-pos' : 'tv-de-neg'}">${pk.formatCompactMoney(exp.usdPnl, '$', true)}</span>`);
        if (exp.hasInr) expParts.push(`<span class="${exp.inrPnl >= 0 ? 'tv-de-pos' : 'tv-de-neg'}">${pk.formatCompactMoney(exp.inrPnl, '₹', true)}</span>`);
        const expHtml = expParts.length ? `<span class="tv-de-exp-pill" title="Combined open floating P&L across live accounts (currencies kept separate)">${expParts.join(' · ')}</span>` : '';

        const sig = `${target}|${expHtml}`;
        if (_ctxBarEl.dataset.sig === sig) { syncToolsAlertDot(); return; }
        _ctxBarEl.dataset.sig = sig;
        _ctxBarEl.innerHTML = `${expHtml}<button type="button" class="tv-de-ctx-btn" data-act="peek" title="Switch accounts & compare balances">Accounts ▾</button>`;
        const actBtn = _ctxBarEl.querySelector('[data-act="peek"]');
        if (actBtn) actBtn.addEventListener('click', () => pk.open(target, actBtn));
        syncToolsAlertDot();
    }

    async function loadDepsAndInit(dock) {
        try {
            if (typeof root.TVLazyLoadFeature === 'function') {
                await Promise.all([
                    root.TVLazyLoadFeature('features/bottom_dock/dock_styles.js', { immediate: true }),
                    root.TVLazyLoadFeature('features/bottom_dock/dock_peek.js', { immediate: true }),
                ]);
            }
        } catch (_) {}
        root.TVDockEnhanceStyles?.inject?.();
        _ready = true;
        measureSafeBottomPx();
        ensureSwipeHandle(dock);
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
        root.addEventListener('resize', () => {
            measureSafeBottomPx();
            dock?.syncLayout?.();
        });
        root.addEventListener('orientationchange', () => {
            setTimeout(() => { measureSafeBottomPx(); dock?.syncLayout?.(); }, 180);
        });
    }

    const api = { init: loadDepsAndInit, enhanceTab, renderContextBar, getEffectiveStripHeight, measureSafeBottomPx, compactMobileTitle, isTouchCompact };
    root.TVDockEnhance = api;
    if (root.TVBottomDock) loadDepsAndInit(root.TVBottomDock);
})(typeof window !== 'undefined' ? window : globalThis);
