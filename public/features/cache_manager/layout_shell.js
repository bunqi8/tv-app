/* Fullscreen Workspace Layout, Slide-In Drawers & Popups (`window.TVCacheLayoutShell`).
 * Adds:
 *   - Full-viewport app shell with toggleable Left Ticker Rail (overlay drawer on <= 960px)
 *   - Right Slide-Over Drawer (Chunk Inspector / VPS Disk Inventory)
 *   - Centered Popup Modal (Strategy Accounts / Confirmations)
 *   - 4-Source Inception Alignment Grid & Warning Styles
 *   - Integrity Tab Filter Pills & Non-Wrapping Header
 * Zero localStorage writes; keeps `styles.js` and `ui.js` compact. */
(function (root) {
    'use strict';

    const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

    const LAYOUT_CSS = `<style id="tv-cm-layout-css">
        .cm-app{position:relative;}
        .cm-shell{position:relative;display:flex;flex:1 1 auto;min-height:0;overflow:hidden;}
        .cm-left-rail{width:304px;min-width:270px;max-width:340px;flex-shrink:0;display:flex;flex-direction:column;min-height:0;border-right:1px solid var(--fr-bd);background:var(--fr-bg);transition:transform .2s cubic-bezier(.22,.61,.36,1),width .2s ease;z-index:12;}
        .cm-shell.left-closed .cm-left-rail{display:none;}
        .cm-left-backdrop{display:none;}
        .cm-main{flex:1 1 auto;min-width:0;min-height:0;display:flex;flex-direction:column;overflow:hidden;background:var(--fr-sub);}
        .cm-det-pane{flex:1 1 auto;min-height:0;overflow:hidden;}
        .cm-det-hd{padding:14px 20px 0;}
        .cm-det-body{padding:16px 20px 24px;gap:14px;}
        .cm-det-inner{width:100%;max-width:1520px;display:flex;flex-direction:column;gap:14px;}
        .cm-subtabs{display:flex;align-items:center;gap:18px;margin-bottom:0;border-top:1px solid var(--fr-bd);padding-top:2px;overflow-x:auto;scrollbar-width:none;}
        .cm-subtabs::-webkit-scrollbar{display:none;}
        .cm-subtabs button{display:inline-flex;align-items:center;gap:6px;padding:9px 2px 10px;white-space:nowrap;flex-shrink:0;}
        .cm-tab-cnt{display:inline-flex;align-items:center;justify-content:center;min-width:18px;height:17px;padding:0 5px;border-radius:999px;font-size:9.5px;font-weight:800;background:var(--fr-sub);border:1px solid var(--fr-bd);color:var(--fr-mut);font-variant-numeric:tabular-nums;}
        .cm-tab-cnt.warn{background:rgba(217,119,6,.14);border-color:rgba(217,119,6,.36);color:var(--fr-warn);}
        .cm-tab-cnt.err{background:rgba(220,38,38,.12);border-color:rgba(220,38,38,.34);color:var(--fr-err);}
        .cm-tab-cnt.ok{background:rgba(5,150,105,.12);border-color:rgba(5,150,105,.32);color:var(--fr-ok);}
        .cm-rail-btn{display:inline-flex;align-items:center;gap:5px;height:28px;padding:0 9px;border-radius:7px;border:1px solid var(--fr-bds);background:var(--fr-bg);color:var(--fr-fg);font-size:11.5px;font-weight:700;cursor:pointer;white-space:nowrap;}
        .cm-rail-btn:hover{background:var(--fr-hov);border-color:var(--fr-acc);}
        .cm-rail-btn.active{background:rgba(37,99,235,.09);border-color:rgba(37,99,235,.38);color:var(--fr-acc);}

        /* Right Slide-Over Drawer (Chunk Inspector / VPS Files) */
        @keyframes cmSlideInRight{from{transform:translateX(100%);opacity:.9;}to{transform:translateX(0);opacity:1;}}
        @keyframes cmFadeSoft{from{opacity:0;}to{opacity:1;}}
        @keyframes cmPopIn{from{opacity:0;transform:scale(.96) translateY(6px);}to{opacity:1;transform:scale(1) translateY(0);}}
        .cm-drawer-wrap{position:absolute;inset:0;z-index:45;display:flex;justify-content:flex-end;pointer-events:auto;}
        .cm-drawer-bg{position:absolute;inset:0;background:rgba(15,23,42,.28);backdrop-filter:blur(1.5px);animation:cmFadeSoft .16s ease;}
        .cm-drawer-panel{position:relative;z-index:2;width:min(540px,94vw);height:100%;background:var(--fr-bg);border-left:1px solid var(--fr-bds);box-shadow:-12px 0 36px rgba(15,23,42,.18);display:flex;flex-direction:column;min-height:0;animation:cmSlideInRight .2s cubic-bezier(.22,.61,.36,1);}
        .cm-drawer-hd{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:13px 16px;border-bottom:1px solid var(--fr-bd);background:var(--fr-sub);flex-shrink:0;}
        .cm-drawer-title{font-size:13.5px;font-weight:800;color:var(--fr-fg);}
        .cm-drawer-sub{font-size:11px;color:var(--fr-mut);margin-top:1px;}
        .cm-drawer-body{flex:1 1 auto;overflow-y:auto;padding:14px 16px 22px;display:flex;flex-direction:column;gap:12px;}
        .cm-drawer-panel .cm-ci{border:none;background:transparent;padding:0;}
        .cm-drawer-panel #tv-cm-ci-close{display:none;}
        .cm-drawer-panel .cm-ci-grid{grid-template-columns:1fr;}
        .cm-drawer-panel .cm-vps-inv{border:none;padding:0;background:transparent;}
        .cm-drawer-panel .cm-vps-list{max-height:none;flex:1 1 auto;}

        /* Centered Popup (Strategy Accounts Storage / Rebuild Confirm) */
        .cm-pop-wrap{position:absolute;inset:0;z-index:55;display:flex;align-items:center;justify-content:center;padding:18px;}
        .cm-pop-card{position:relative;z-index:2;width:min(760px,96vw);max-height:84vh;background:var(--fr-bg);border:1px solid var(--fr-bds);border-radius:12px;box-shadow:0 24px 64px rgba(15,23,42,.26);display:flex;flex-direction:column;overflow:hidden;animation:cmPopIn .18s ease;}
        .cm-pop-body{flex:1 1 auto;overflow-y:auto;padding:14px 16px;}

        /* 4-Source Inception Alignment Card */
        .cm-inc-card.has-warn{border-color:rgba(217,119,6,.48);background:rgba(217,119,6,.03);}
        .cm-inc-grid{display:grid;gap:8px;}
        .cm-inc-grid.cols-4{grid-template-columns:repeat(4,minmax(0,1fr));}
        .cm-inc-grid.cols-3{grid-template-columns:repeat(3,minmax(0,1fr));}
        .cm-inc-grid.cols-2{grid-template-columns:repeat(2,minmax(0,1fr));}
        .cm-inc-cell{background:var(--fr-sub);border:1px solid var(--fr-bd);border-radius:8px;padding:9px 11px;display:flex;flex-direction:column;gap:2px;min-width:0;}
        .cm-inc-cell.warn{border-color:rgba(217,119,6,.55);background:rgba(217,119,6,.09);}
        .cm-inc-cell.ok{border-color:rgba(5,150,105,.24);background:rgba(5,150,105,.04);}
        .cm-inc-lbl{display:flex;align-items:center;justify-content:space-between;gap:5px;font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;color:var(--fr-mut);}
        .cm-inc-val{font-size:13px;font-weight:800;font-variant-numeric:tabular-nums;color:var(--fr-fg);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
        .cm-inc-cell.warn .cm-inc-val{color:var(--fr-warn);}
        .cm-inc-sub{font-size:10px;color:var(--fr-mut);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
        .cm-inc-dot{display:inline-flex;align-items:center;padding:0 5px;height:15px;border-radius:999px;font-size:8.5px;font-weight:800;text-transform:none;letter-spacing:0;}
        .cm-inc-dot.ok{background:rgba(5,150,105,.16);color:var(--fr-ok);}
        .cm-inc-dot.warn{background:rgba(217,119,6,.22);color:var(--fr-warn);}
        .cm-inc-warn{display:flex;align-items:flex-start;gap:8px;padding:8px 11px;border-radius:8px;background:rgba(217,119,6,.10);border:1px solid rgba(217,119,6,.36);font-size:11px;color:var(--fr-fg);}
        .cm-inc-warn-ic{color:var(--fr-warn);font-size:13px;line-height:1.2;flex-shrink:0;}
        .cm-inc-warn-list{display:flex;flex-direction:column;gap:2px;margin-top:2px;color:var(--fr-mut);font-size:10.5px;}

        /* Integrity Tab Header & Filter Pills (never wraps awkwardly) */
        .cm-anom-hd{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;}
        .cm-anom-hd-l{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0;}
        .cm-anom-hd-r{display:flex;align-items:center;gap:5px;flex-shrink:0;margin-left:auto;}
        .cm-anom-tabs{display:flex;align-items:center;gap:4px;flex-wrap:wrap;}
        .cm-anom-tabs button{border:1px solid var(--fr-bd);background:var(--fr-sub);color:var(--fr-mut);border-radius:999px;font-size:10.5px;font-weight:700;padding:3px 9px;cursor:pointer;white-space:nowrap;}
        .cm-anom-tabs button:hover{border-color:var(--fr-acc);color:var(--fr-fg);}
        .cm-anom-tabs button.active{background:var(--fr-acc);border-color:var(--fr-acc);color:#fff;}
        .cm-anom-list{display:flex;flex-direction:column;border:1px solid var(--fr-bd);border-radius:9px;background:var(--fr-bg);overflow-y:auto;max-height:calc(100vh - 340px);min-height:160px;}
        .cm-part-grid{grid-template-columns:repeat(auto-fill,minmax(108px,1fr));gap:9px;}

        /* Responsive Left Slide-In Drawer (mobile/tablet <= 960px) */
        @media (max-width:960px){
            .cm-left-rail{position:absolute;left:0;top:0;bottom:0;width:min(330px,88vw);max-width:none;z-index:40;box-shadow:12px 0 36px rgba(15,23,42,.22);transform:translateX(0);}
            .cm-shell.left-closed .cm-left-rail{display:flex;transform:translateX(-104%);pointer-events:none;box-shadow:none;}
            .cm-left-backdrop{display:block;position:absolute;inset:0;z-index:35;background:rgba(15,23,42,.26);backdrop-filter:blur(1px);animation:cmFadeSoft .16s ease;}
            .cm-shell.left-closed .cm-left-backdrop{display:none;}
            .cm-inc-grid.cols-4{grid-template-columns:repeat(2,minmax(0,1fr));}
            .cm-det-hd{padding:12px 14px 0;}
            .cm-det-body{padding:12px 14px 20px;}
        }
        @media (max-width:560px){
            .cm-inc-grid.cols-4,.cm-inc-grid.cols-3,.cm-inc-grid.cols-2,.cm-kpis,.cm-tiers.cols-3,.cm-tiers.cols-2{grid-template-columns:1fr;}
            .cm-part-grid{grid-template-columns:repeat(auto-fill,minmax(92px,1fr));}
            .cm-drawer-panel{width:100vw;border-left:none;}
        }
    </style>`;

    function renderDrawerRightHtml({ open, title, sub, bodyHtml }) {
        if (!open || !bodyHtml) return '';
        return `<div class="cm-drawer-wrap" data-cm-drawer-wrap="1">
            <div class="cm-drawer-bg" data-cm-drawer-close="1"></div>
            <aside class="cm-drawer-panel" role="dialog" aria-modal="true" aria-label="${esc(title || 'Details')}">
                <div class="cm-drawer-hd">
                    <div style="min-width:0;">
                        <div class="cm-drawer-title">${esc(title || 'Inspector')}</div>
                        ${sub ? `<div class="cm-drawer-sub">${esc(sub)}</div>` : ''}
                    </div>
                    <button id="tv-cm-drawer-close" type="button" class="cm-btn cm-btn-sm" data-cm-drawer-close="1">Close ×</button>
                </div>
                <div class="cm-drawer-body">${bodyHtml}</div>
            </aside>
        </div>`;
    }

    function renderPopupHtml({ open, title, sub, bodyHtml }) {
        if (!open || !bodyHtml) return '';
        return `<div class="cm-pop-wrap" data-cm-pop-wrap="1">
            <div class="cm-drawer-bg" data-cm-pop-close="1"></div>
            <div class="cm-pop-card" role="dialog" aria-modal="true" aria-label="${esc(title || 'Popup')}">
                <div class="cm-drawer-hd">
                    <div style="min-width:0;">
                        <div class="cm-drawer-title">${esc(title || 'Manage')}</div>
                        ${sub ? `<div class="cm-drawer-sub">${esc(sub)}</div>` : ''}
                    </div>
                    <button id="tv-cm-pop-close" type="button" class="cm-btn cm-btn-sm" data-cm-pop-close="1">Close ×</button>
                </div>
                <div class="cm-pop-body">${bodyHtml}</div>
            </div>
        </div>`;
    }

    let _escHandler = null;
    function bindShellControls(modal, { onCloseDrawer, onClosePopup, onToggleLeft, onCloseLeftMobile }) {
        modal.querySelectorAll('[data-cm-drawer-close]').forEach((el) => { el.onclick = () => onCloseDrawer?.(); });
        modal.querySelectorAll('[data-cm-pop-close]').forEach((el) => { el.onclick = () => onClosePopup?.(); });
        modal.querySelector('#tv-cm-left-toggle')?.addEventListener('click', () => onToggleLeft?.());
        modal.querySelector('#tv-cm-left-backdrop')?.addEventListener('click', () => onCloseLeftMobile?.());
        if (_escHandler && typeof document !== 'undefined') document.removeEventListener('keydown', _escHandler, true);
        _escHandler = (e) => {
            if (e.key !== 'Escape' || !modal.isConnected) return;
            if (modal.querySelector('[data-cm-pop-wrap]')) { e.preventDefault(); e.stopImmediatePropagation(); e.stopPropagation(); onClosePopup?.(); return; }
            if (modal.querySelector('[data-cm-drawer-wrap]')) { e.preventDefault(); e.stopImmediatePropagation(); e.stopPropagation(); onCloseDrawer?.(); return; }
        };
        if (typeof document !== 'undefined') document.addEventListener('keydown', _escHandler, true);
    }

    const api = { LAYOUT_CSS, renderDrawerRightHtml, renderPopupHtml, bindShellControls };
    if (root) root.TVCacheLayoutShell = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
