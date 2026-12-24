/**
 * Shared Modern Styles for Paper & Strategy Account Modals (`window.TVPaperAccountModalStyles`)
 * -------------------------------------------------------------------------------------------
 * Crisp card-based light/dark UI tokens shared by normal Paper Rules modal and the
 * dedicated Strategy Account modal. Zero `<head>` bytes; injected lazily on first open.
 */
(function (root) {
    'use strict';

    const STYLE_ID = 'tv-paper-account-modal-style';

    function getThemeVars(isDark) {
        return isDark
            ? '--pm-bg:#131722;--pm-sub:#1a1f2c;--pm-card:#1f2535;--pm-bd:#2a3142;--pm-fg:#e5e7eb;--pm-mut:#94a3b8;--pm-hov:#252c3e;--pm-pri:#3b82f6;'
            : '--pm-bg:#ffffff;--pm-sub:#f6f8fb;--pm-card:#ffffff;--pm-bd:#dfe4ec;--pm-fg:#0f172a;--pm-mut:#64748b;--pm-hov:#eef2f7;--pm-pri:#2563eb;';
    }

    function inject(modalId = 'tv-paper-account-modal') {
        if (typeof document === 'undefined' || !document.head) return;
        const id = `${STYLE_ID}`;
        const existing = document.getElementById(id);
        const css = `
            #${modalId} *{box-sizing:border-box;}
            #${modalId}{position:fixed;inset:0;z-index:100095;background:rgba(10,12,18,.58);backdrop-filter:blur(3px);display:flex;align-items:center;justify-content:center;padding:10px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;}
            #${modalId} .pm-card{width:690px;max-width:calc(100vw - 16px);max-height:calc(100dvh - 18px);display:flex;flex-direction:column;overflow:hidden;background:var(--pm-bg);color:var(--pm-fg);border:1px solid var(--pm-bd);border-radius:14px;box-shadow:0 24px 60px rgba(0,0,0,.36);}
            #${modalId} .pm-hdr{padding:13px 16px;border-bottom:1px solid var(--pm-bd);display:flex;align-items:center;justify-content:space-between;gap:10px;flex-shrink:0;background:var(--pm-bg);}
            #${modalId} .pm-badge{background:rgba(37,99,235,.12);color:#2563eb;border:1px solid rgba(37,99,235,.28);font-size:9.5px;font-weight:800;padding:2px 7px;border-radius:999px;letter-spacing:.04em;white-space:nowrap;}
            #${modalId} .pm-badge.strat{background:rgba(99,102,241,.14);color:#6366f1;border-color:rgba(99,102,241,.32);}
            #${modalId} .pm-kpis{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:8px;padding:10px 16px;background:var(--pm-sub);border-bottom:1px solid var(--pm-bd);flex-shrink:0;}
            #${modalId} .pm-kpis.k4{grid-template-columns:repeat(4,minmax(0,1fr));}
            #${modalId} .pm-kpi{display:flex;flex-direction:column;gap:2px;min-width:0;padding:6px 8px;border-radius:8px;background:var(--pm-card);border:1px solid var(--pm-bd);}
            #${modalId} .pm-kpi span{font-size:9.5px;color:var(--pm-mut);font-weight:700;text-transform:uppercase;letter-spacing:.03em;white-space:nowrap;}
            #${modalId} .pm-kpi strong{font-size:12.5px;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
            #${modalId} .pm-kpi small{font-size:10px;color:var(--pm-mut);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
            #${modalId} .pm-tabs{display:flex;gap:4px;padding:8px 16px 0;border-bottom:1px solid var(--pm-bd);background:var(--pm-bg);overflow-x:auto;flex-shrink:0;}
            #${modalId} .pm-tab{all:unset;box-sizing:border-box;cursor:pointer;padding:7px 12px 9px;font-size:12px;font-weight:600;color:var(--pm-mut);border-bottom:2px solid transparent;white-space:nowrap;display:inline-flex;align-items:center;gap:5px;transition:color .12s,border-color .12s;}
            #${modalId} .pm-tab:hover{color:var(--pm-fg);}
            #${modalId} .pm-tab.active{color:var(--pm-pri);border-bottom-color:var(--pm-pri);font-weight:700;}
            #${modalId} .pm-body{padding:14px 16px;min-height:360px;overflow-y:auto;overscroll-behavior:contain;flex:1 1 auto;display:flex;flex-direction:column;gap:12px;}
            #${modalId} .pm-sec{background:var(--pm-sub);border:1px solid var(--pm-bd);border-radius:10px;padding:11px 12px;display:flex;flex-direction:column;gap:9px;}
            #${modalId} .pm-sec.danger{border-color:rgba(242,54,69,.32);background:rgba(242,54,69,.04);}
            #${modalId} .pm-sec-t{font-size:10.5px;font-weight:800;color:var(--pm-mut);text-transform:uppercase;letter-spacing:.04em;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;}
            #${modalId} .pm-grid2{display:grid;grid-template-columns:1fr 1fr;gap:10px;}
            #${modalId} .pm-grid3{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;}
            #${modalId} .pm-lbl{display:block;font-size:11px;font-weight:600;color:var(--pm-mut);margin-bottom:4px;}
            #${modalId} .pm-in{width:100%;height:33px;padding:0 10px;border-radius:7px;border:1px solid var(--pm-bd);background:var(--pm-card);color:var(--pm-fg);font-size:12.5px;font-family:inherit;outline:none;transition:border-color .12s,box-shadow .12s;}
            #${modalId} .pm-in:focus{border-color:var(--pm-pri);box-shadow:0 0 0 3px rgba(37,99,235,.14);}
            #${modalId} .pm-seg{display:flex;gap:5px;flex-wrap:wrap;align-items:center;}
            #${modalId} .pm-chip{all:unset;box-sizing:border-box;cursor:pointer;height:27px;padding:0 10px;border-radius:7px;border:1px solid var(--pm-bd);background:var(--pm-card);color:var(--pm-fg);font-size:11.5px;font-weight:600;display:inline-flex;align-items:center;gap:4px;white-space:nowrap;transition:all .1s;}
            #${modalId} .pm-chip:hover{background:var(--pm-hov);border-color:var(--pm-pri);}
            #${modalId} .pm-chip.active{background:rgba(37,99,235,.12);border-color:var(--pm-pri);color:var(--pm-pri);font-weight:700;}
            #${modalId} .pm-chip.purple.active{background:rgba(124,58,237,.14);border-color:#7c3aed;color:#7c3aed;}
            #${modalId} .pm-rcard{all:unset;box-sizing:border-box;cursor:pointer;padding:10px 11px;border-radius:9px;border:1px solid var(--pm-bd);background:var(--pm-card);display:flex;flex-direction:column;gap:3px;transition:all .12s;text-align:left;}
            #${modalId} .pm-rcard:hover{border-color:#60a5fa;background:var(--pm-hov);}
            #${modalId} .pm-rcard.active{border-color:var(--pm-pri);background:rgba(37,99,235,.09);box-shadow:inset 3px 0 0 var(--pm-pri);}
            #${modalId} .pm-rcard strong{font-size:12px;color:var(--pm-fg);}
            #${modalId} .pm-rcard small{font-size:10.5px;color:var(--pm-mut);line-height:1.35;}
            #${modalId} .pm-lrow{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:9px 11px;border-radius:9px;border:1px solid var(--pm-bd);background:var(--pm-card);}
            #${modalId} .pm-lrow-info{display:flex;flex-direction:column;gap:2px;min-width:0;}
            #${modalId} .pm-lrow-title{display:flex;align-items:center;gap:6px;font-size:12px;font-weight:700;flex-wrap:wrap;}
            #${modalId} .pm-lrow-sub{font-size:10.5px;color:var(--pm-mut);font-variant-numeric:tabular-nums;}
            #${modalId} .pm-kv{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;}
            #${modalId} .pm-kv-box{padding:7px 9px;border-radius:8px;border:1px solid var(--pm-bd);background:var(--pm-card);display:flex;flex-direction:column;gap:2px;min-width:0;}
            #${modalId} .pm-kv-box span{font-size:9.5px;font-weight:700;color:var(--pm-mut);text-transform:uppercase;}
            #${modalId} .pm-kv-box.span2{grid-column:span 2;}
            #${modalId} .pm-kv-box strong{font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
            #${modalId} .pm-btn{height:30px;padding:0 12px;border-radius:7px;border:1px solid var(--pm-bd);background:var(--pm-card);color:var(--pm-fg);font-size:11.5px;font-weight:600;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:5px;white-space:nowrap;transition:all .1s;}
            #${modalId} .pm-btn.sm{height:24px;padding:0 9px;font-size:10.5px;}
            #${modalId} .pm-btn:hover:not(:disabled){background:var(--pm-hov);}
            #${modalId} .pm-btn:disabled{opacity:.48;cursor:not-allowed;}
            #${modalId} .pm-btn.pri{background:var(--pm-pri);border-color:var(--pm-pri);color:#fff;font-weight:700;}
            #${modalId} .pm-btn.pri:hover:not(:disabled){filter:brightness(.95);}
            #${modalId} .pm-btn.ok{border-color:rgba(5,150,105,.45);color:#059669;background:rgba(5,150,105,.09);}
            #${modalId} .pm-btn.warn{border-color:rgba(217,119,6,.48);color:#d97706;background:rgba(217,119,6,.09);}
            #${modalId} .pm-btn.danger{border-color:rgba(220,38,38,.42);color:#dc2626;background:rgba(220,38,38,.08);}
            #${modalId} .pm-btn.danger-solid{background:#dc2626;border-color:#dc2626;color:#fff;font-weight:700;}
            #${modalId} .pm-btn.strat{border-color:rgba(99,102,241,.45);color:#6366f1;background:rgba(99,102,241,.09);}
            #${modalId} .pm-ico{all:unset;box-sizing:border-box;width:28px;height:28px;border-radius:7px;display:inline-flex;align-items:center;justify-content:center;cursor:pointer;color:var(--pm-mut);font-size:13px;}
            #${modalId} .pm-ico:hover{background:var(--pm-hov);color:var(--pm-fg);}
            #${modalId} .pm-note{padding:8px 10px;border-radius:8px;font-size:11.5px;line-height:1.45;}
            #${modalId} .pm-note.ok{background:rgba(5,150,105,.10);border:1px solid rgba(5,150,105,.30);color:var(--pm-fg);}
            #${modalId} .pm-note.warn{background:rgba(245,158,11,.12);border:1px solid rgba(245,158,11,.36);color:#b45309;}
            #${modalId} .pm-note.info{background:rgba(37,99,235,.08);border:1px solid rgba(37,99,235,.24);color:var(--pm-fg);}
            #${modalId} .pm-pin-list{display:flex;flex-direction:column;gap:5px;max-height:185px;overflow-y:auto;}
            #${modalId} .pm-pin-row{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 9px;border-radius:7px;border:1px solid var(--pm-bd);background:var(--pm-card);font-size:11.5px;}
            #${modalId} .pm-pill{font-size:9.5px;font-weight:800;padding:2px 6px;border-radius:999px;white-space:nowrap;letter-spacing:.02em;}
            #${modalId} .pm-pill.ok{background:rgba(5,150,105,.13);color:#047857;}
            #${modalId} .pm-pill.warn{background:rgba(245,158,11,.15);color:#b45309;}
            #${modalId} .pm-pill.acc{background:rgba(37,99,235,.12);color:#1d4ed8;}
            #${modalId} .pm-pill.mut{background:rgba(100,116,139,.14);color:var(--pm-mut);}
            #${modalId} .pm-ftr{padding:11px 16px;border-top:1px solid var(--pm-bd);display:flex;align-items:center;justify-content:space-between;gap:8px;background:var(--pm-bg);flex-shrink:0;}
            @media(max-width:580px){#${modalId} .pm-kpis,#${modalId} .pm-kpis.k4{grid-template-columns:repeat(2,minmax(0,1fr));}#${modalId} .pm-grid2,#${modalId} .pm-grid3{grid-template-columns:1fr;}}
        `;
        if (existing) { existing.textContent = css; return; }
        const st = document.createElement('style');
        st.id = id;
        st.textContent = css;
        document.head.appendChild(st);
    }

    const api = { STYLE_ID, getThemeVars, inject };
    if (root) root.TVPaperAccountModalStyles = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
