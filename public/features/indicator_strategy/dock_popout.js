/**
 * Universal Bottom Dock Popout Window (`mt5`, `fyers`, `paper`, `strategy`)
 * -------------------------------------------------------------------------
 * Enables the single clean dock-strip Popout (`#tv-dock-btn-detach`) button
 * across ALL tabs without duplicating inner popout/maximize buttons or
 * bloating `bottom_dock.js`.
 */
(function (root) {
    'use strict';

    const _floating = new Map(); // tabId -> { win, slot, origParent }
    let _patched = false;

    function injectPopoutStyles() {
        if (typeof document === 'undefined' || document.getElementById('tv-dock-popout-css')) return;
        const st = document.createElement('style');
        st.id = 'tv-dock-popout-css';
        st.textContent = `
            .tv-dock-float-win {
                position:fixed; z-index:99940; display:flex; flex-direction:column;
                width:min(920px,92vw); height:min(540px,78vh); min-width:300px; min-height:220px;
                background:#fff; color:#0f172a; border:1px solid #cbd5e1; border-radius:10px;
                box-shadow:0 22px 60px rgba(15,23,42,.28); overflow:hidden; resize:both;
            }
            .tv-dock-float-hdr {
                display:flex; align-items:center; justify-content:space-between; gap:8px;
                padding:7px 12px; background:#f8fafc; border-bottom:1px solid #e2e8f0;
                cursor:move; user-select:none; font-size:12px; font-weight:700; flex-shrink:0;
            }
            .tv-dock-float-btn {
                height:24px; padding:0 9px; border-radius:5px; border:1px solid #cbd5e1;
                background:#fff; color:#0f172a; font-size:11px; font-weight:600; cursor:pointer;
                transition:background .12s, border-color .12s, transform .08s;
            }
            .tv-dock-float-btn:hover { background:#f1f5f9; border-color:#94a3b8; }
            .tv-dock-float-btn:active { transform:scale(.97); }
            .tv-dock-float-body { flex:1; min-height:0; overflow:hidden; display:flex; flex-direction:column; }
            .tv-dock-float-body > .tv-dock-slot { display:flex !important; flex:1; min-height:0; flex-direction:column; }
            @media (max-width:680px) {
                .tv-dock-float-win { width:96vw !important; height:72vh !important; left:2vw !important; top:14vh !important; resize:none; }
            }
        `;
        document.head.appendChild(st);
    }

    function dockBack(tabId) {
        const entry = _floating.get(tabId);
        if (!entry) return false;
        _floating.delete(tabId);
        const dock = root.TVBottomDock;
        if (entry.origParent && entry.slot) entry.origParent.appendChild(entry.slot);
        entry.win?.remove?.();
        if (dock) {
            dock.updateTab?.(tabId, { subBadge: '' });
            dock.openTab?.(tabId);
            dock.updateWindowButtons?.();
        }
        return true;
    }

    function popoutBrokerTab(tabId) {
        const dock = root.TVBottomDock;
        if (!dock || _floating.has(tabId)) { dockBack(tabId); return; }
        injectPopoutStyles();
        const slot = document.getElementById(`tv-dock-slot-${tabId}`);
        if (!slot) return;
        const origParent = slot.parentElement;
        const labels = { mt5: 'MT5', fyers: 'Fyers', paper: 'Paper Trading' };
        const idx = _floating.size;

        const win = document.createElement('div');
        win.className = 'tv-dock-float-win';
        win.style.left = `${Math.max(12, Math.round((window.innerWidth - Math.min(920, window.innerWidth * 0.92)) / 2) + idx * 24)}px`;
        win.style.top = `${Math.max(12, Math.round((window.innerHeight - Math.min(540, window.innerHeight * 0.78)) / 2) + idx * 20)}px`;
        win.innerHTML = `
            <div class="tv-dock-float-hdr">
                <span>${labels[tabId] || tabId.toUpperCase()} · Floating Window</span>
                <button type="button" class="tv-dock-float-btn">↙ Dock Back</button>
            </div>
            <div class="tv-dock-float-body"></div>
        `;
        win.querySelector('.tv-dock-float-body').appendChild(slot);
        document.body.appendChild(win);
        _floating.set(tabId, { win, slot, origParent });

        win.querySelector('.tv-dock-float-btn').onclick = (e) => { e.stopPropagation(); dockBack(tabId); };
        const hdr = win.querySelector('.tv-dock-float-hdr');
        hdr.onpointerdown = (ev) => {
            if (ev.target.closest('button')) return;
            const r = win.getBoundingClientRect();
            const ox = ev.clientX - r.left, oy = ev.clientY - r.top;
            const onMove = (me) => {
                win.style.left = `${Math.max(0, Math.min(window.innerWidth - 120, me.clientX - ox))}px`;
                win.style.top = `${Math.max(0, Math.min(window.innerHeight - 60, me.clientY - oy))}px`;
            };
            const onUp = () => {
                window.removeEventListener('pointermove', onMove);
                window.removeEventListener('pointerup', onUp);
            };
            window.addEventListener('pointermove', onMove);
            window.addEventListener('pointerup', onUp);
        };

        dock.updateTab?.(tabId, { subBadge: 'Floating' });
        const fallback = ['paper', 'mt5', 'fyers', 'strategy'].find((id) => id !== tabId && !_floating.has(id) && dock.isTabAvailable?.(id));
        if (fallback) dock.openTab?.(fallback);
        dock.updateWindowButtons?.();
    }

    function applyToDock() {
        const dock = root.TVBottomDock;
        if (!dock || !dock.tabs) return false;
        injectPopoutStyles();
        for (const id of ['mt5', 'fyers', 'paper']) {
            const tab = dock.tabs.get(id);
            if (!tab) continue;
            tab.canDetach = true;
            tab.detach = () => popoutBrokerTab(id);
            const origMount = tab.mount;
            if (origMount && !tab._popMountWrapped) {
                tab._popMountWrapped = true;
                tab.mount = (slot) => {
                    if (_floating.has(id)) dockBack(id);
                    return origMount(slot);
                };
            }
        }
        if (!_patched && typeof dock.updateWindowButtons === 'function') {
            _patched = true;
            const origUpdate = dock.updateWindowButtons.bind(dock);
            dock.updateWindowButtons = function () {
                origUpdate();
                const btn = this.root && this.root.querySelector('#tv-dock-btn-detach');
                const names = { mt5: 'MT5', fyers: 'Fyers', paper: 'Paper', strategy: 'Strategy' };
                if (btn) btn.title = `Float ${names[this.activeTabId] || 'panel'} window`;
            };
        }
        dock.updateWindowButtons?.();
        return true;
    }

    function init() {
        if (applyToDock()) return;
        let tries = 0;
        const iv = setInterval(() => {
            tries++;
            if (applyToDock() || tries > 20) clearInterval(iv);
        }, 400);
    }

    const api = { init, applyToDock, popoutBrokerTab, dockBack, isFloating: (id) => _floating.has(id) };
    if (root) root.TVDockPopout = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
