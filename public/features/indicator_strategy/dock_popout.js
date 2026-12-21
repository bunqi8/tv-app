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
                box-shadow:0 22px 60px rgba(15,23,42,.28); overflow:hidden;
            }
            .tv-dock-float-win.is-max {
                left:8px !important; top:8px !important; width:calc(100vw - 16px) !important; height:calc(100vh - 16px) !important;
            }
            .tv-dock-float-hdr {
                display:flex; align-items:center; justify-content:space-between; gap:8px;
                padding:7px 12px; background:#f8fafc; border-bottom:1px solid #e2e8f0;
                cursor:move; user-select:none; touch-action:none; font-size:12px; font-weight:700; flex-shrink:0;
            }
            .tv-dock-float-acts { display:inline-flex; align-items:center; gap:5px; }
            .tv-dock-float-btn {
                height:24px; padding:0 9px; border-radius:5px; border:1px solid #cbd5e1;
                background:#fff; color:#0f172a; font-size:11px; font-weight:600; cursor:pointer;
                transition:background .12s, border-color .12s, transform .08s;
            }
            .tv-dock-float-btn:hover { background:#f1f5f9; border-color:#94a3b8; }
            .tv-dock-float-btn:active { transform:scale(.97); }
            .tv-dock-float-body { flex:1; min-height:0; overflow:hidden; display:flex; flex-direction:column; }
            .tv-dock-float-body > .tv-dock-slot { display:flex !important; flex:1; min-height:0; flex-direction:column; }
            .tv-df-rz { position:absolute; z-index:20; touch-action:none; user-select:none; }
            .tv-df-rz-r { top:8px; right:0; width:7px; bottom:14px; cursor:ew-resize; }
            .tv-df-rz-b { left:8px; bottom:0; height:7px; right:14px; cursor:ns-resize; }
            .tv-df-rz-l { top:8px; left:0; width:7px; bottom:14px; cursor:ew-resize; }
            .tv-df-rz-se {
                right:0; bottom:0; width:18px; height:18px; cursor:nwse-resize;
                background:linear-gradient(135deg, transparent 48%, #94a3b8 48%, #94a3b8 58%, transparent 58%, transparent 72%, #64748b 72%, #64748b 82%, transparent 82%);
                border-bottom-right-radius:10px;
            }
            .tv-df-rz-se:hover { filter:brightness(0.8); }
            .tv-dock-float-win.is-max .tv-df-rz { display:none; }
            @media (max-width:680px) {
                .tv-dock-float-win:not(.is-max) { width:96vw; height:72vh; left:2vw; top:14vh; }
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
                <div class="tv-dock-float-acts">
                    <button type="button" class="tv-dock-float-btn tv-df-max" title="Maximize / Restore">□</button>
                    <button type="button" class="tv-dock-float-btn tv-df-dock">↙ Dock Back</button>
                </div>
            </div>
            <div class="tv-dock-float-body"></div>
            <div class="tv-df-rz tv-df-rz-r" data-dir="r" title="Drag to resize width"></div>
            <div class="tv-df-rz tv-df-rz-l" data-dir="l" title="Drag to resize width"></div>
            <div class="tv-df-rz tv-df-rz-b" data-dir="b" title="Drag to resize height"></div>
            <div class="tv-df-rz tv-df-rz-se" data-dir="se" title="Drag corner to resize"></div>
        `;
        win.querySelector('.tv-dock-float-body').appendChild(slot);
        document.body.appendChild(win);
        _floating.set(tabId, { win, slot, origParent });

        win.querySelector('.tv-df-dock').onclick = (e) => { e.stopPropagation(); dockBack(tabId); };
        const maxBtn = win.querySelector('.tv-df-max');
        maxBtn.onclick = (e) => {
            e.stopPropagation();
            const isMax = win.classList.toggle('is-max');
            maxBtn.textContent = isMax ? '❐' : '□';
        };
        const hdr = win.querySelector('.tv-dock-float-hdr');
        hdr.onpointerdown = (ev) => {
            if (ev.target.closest('button') || win.classList.contains('is-max')) return;
            hdr.setPointerCapture?.(ev.pointerId);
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
        win.querySelectorAll('.tv-df-rz').forEach((handle) => {
            handle.onpointerdown = (ev) => {
                ev.preventDefault();
                ev.stopPropagation();
                handle.setPointerCapture?.(ev.pointerId);
                const dir = handle.getAttribute('data-dir');
                const r = win.getBoundingClientRect();
                const sx = ev.clientX, sy = ev.clientY;
                const onMove = (me) => {
                    const dx = me.clientX - sx, dy = me.clientY - sy;
                    if (dir === 'r' || dir === 'se') {
                        win.style.width = `${Math.max(300, Math.min(window.innerWidth - r.left, r.width + dx))}px`;
                    }
                    if (dir === 'l') {
                        const nw = Math.max(300, Math.min(r.right, r.width - dx));
                        win.style.left = `${r.right - nw}px`;
                        win.style.width = `${nw}px`;
                    }
                    if (dir === 'b' || dir === 'se') {
                        win.style.height = `${Math.max(220, Math.min(window.innerHeight - r.top, r.height + dy))}px`;
                    }
                };
                const onUp = () => {
                    window.removeEventListener('pointermove', onMove);
                    window.removeEventListener('pointerup', onUp);
                };
                window.addEventListener('pointermove', onMove);
                window.addEventListener('pointerup', onUp);
            };
        });

        dock.updateTab?.(tabId, { subBadge: 'Floating' });
        const fallback = ['paper', 'mt5', 'fyers', 'strategy'].find((id) => id !== tabId && !_floating.has(id) && dock.isTabAvailable?.(id));
        if (dock.isOpen && fallback) dock.openTab?.(fallback);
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
