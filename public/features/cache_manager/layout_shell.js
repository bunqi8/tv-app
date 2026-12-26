/* Fullscreen Workspace Layout, Zero-Flicker Slide Drawers & View Styles (`window.TVCacheLayoutShell`).
 * Animations play ONLY on `.is-entering` (closed -> open), never on filter/sort/row redraws!
 * Also styles Partitions Table/Grid/Matrix, Multi-Select Batch Bar & Rich VPS Disk Drawer.
 * Zero localStorage writes. */
(function (root) {
    'use strict';

    const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

    const LAYOUT_CSS = `<style id="tv-cm-layout-css">
        .cm-app{position:relative;}
        .cm-shell{position:relative;display:flex;flex:1 1 auto;min-height:0;overflow:hidden;}
        .cm-left-rail{width:304px;min-width:270px;max-width:340px;flex-shrink:0;display:flex;flex-direction:column;min-height:0;border-right:1px solid var(--fr-bd);background:var(--fr-bg);transition:transform .2s cubic-bezier(.22,.61,.36,1);z-index:12;}
        .cm-shell.left-closed .cm-left-rail{display:none;}
        .cm-left-backdrop{display:none;}
        .cm-main{flex:1 1 auto;min-width:0;min-height:0;display:flex;flex-direction:column;overflow:hidden;background:var(--fr-sub);}
        .cm-det-pane{flex:1 1 auto;min-height:0;overflow:hidden;}
        .cm-det-hd{padding:14px 20px 0;}
        .cm-det-body{padding:14px 20px 28px;gap:12px;}
        .cm-det-inner{width:100%;max-width:1540px;display:flex;flex-direction:column;gap:12px;}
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
        .cm-menu-a{width:100%;text-align:left;padding:7px 10px;border-radius:6px;color:var(--fr-acc);font-size:11.5px;font-weight:600;text-decoration:none;display:flex;justify-content:space-between;align-items:center;box-sizing:border-box;}
        .cm-menu-a:hover{background:var(--fr-hov);}

        /* Right Slide-Over Drawer (animates ONLY on .is-entering — zero flicker on filter/sort!) */
        @keyframes cmSlideInRight{from{transform:translateX(100%);}to{transform:translateX(0);}}
        @keyframes cmFadeSoft{from{opacity:0;}to{opacity:1;}}
        @keyframes cmPopIn{from{opacity:0;transform:scale(.96) translateY(6px);}to{opacity:1;transform:scale(1) translateY(0);}}
        .cm-drawer-wrap{position:absolute;inset:0;z-index:45;display:flex;justify-content:flex-end;pointer-events:auto;}
        .cm-drawer-bg{position:absolute;inset:0;background:rgba(15,23,42,.26);backdrop-filter:blur(1.5px);}
        .cm-drawer-wrap.is-entering .cm-drawer-bg,.cm-pop-wrap.is-entering .cm-drawer-bg{animation:cmFadeSoft .16s ease;}
        .cm-drawer-panel{position:relative;z-index:2;width:min(620px,96vw);height:100%;background:var(--fr-bg);border-left:1px solid var(--fr-bds);box-shadow:-12px 0 36px rgba(15,23,42,.18);display:flex;flex-direction:column;min-height:0;}
        .cm-drawer-wrap.is-entering .cm-drawer-panel{animation:cmSlideInRight .19s cubic-bezier(.22,.61,.36,1);}
        .cm-drawer-hd{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:12px 16px;border-bottom:1px solid var(--fr-bd);background:var(--fr-sub);flex-shrink:0;}
        .cm-drawer-title{font-size:13.5px;font-weight:800;color:var(--fr-fg);}
        .cm-drawer-sub{font-size:11px;color:var(--fr-mut);margin-top:1px;}
        .cm-drawer-body{flex:1 1 auto;overflow-y:auto;padding:14px 16px 22px;display:flex;flex-direction:column;gap:12px;min-height:0;}
        .cm-drawer-panel .cm-ci{border:none;background:transparent;padding:0;}
        .cm-drawer-panel #tv-cm-ci-close{display:none;}
        .cm-drawer-panel .cm-ci-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:9px;}
        .cm-drawer-panel .cm-ci-wide{grid-column:span 2;}
        .cm-ci-kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:7px;}
        .cm-ci-kpi{background:var(--fr-sub);border:1px solid var(--fr-bd);border-radius:8px;padding:7px 9px;display:flex;flex-direction:column;gap:2px;min-width:0;}
        .cm-ci-kpi span{font-size:9.5px;font-weight:700;text-transform:uppercase;letter-spacing:.03em;color:var(--fr-mut);}
        .cm-ci-kpi b{font-size:13px;font-weight:800;color:var(--fr-fg);font-variant-numeric:tabular-nums;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
        .cm-ci-kvgrid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:4px 16px;}
        .cm-ci-actbox{border:1px solid var(--fr-bd);border-radius:8px;background:var(--fr-sub);padding:9px 11px;display:flex;flex-direction:column;gap:6px;}
        .cm-vps-grp{display:flex;flex-direction:column;border-bottom:1px solid var(--fr-bds);}
        .cm-vps-grp:last-child{border-bottom:none;}
        .cm-vps-ghd{position:sticky;top:0;z-index:2;display:flex;align-items:center;gap:6px;padding:6px 10px;background:var(--fr-sub);border-bottom:1px solid var(--fr-bd);font-size:10.5px;}
        .cm-vps-ghd b{color:var(--fr-fg);}
        .cm-vps-gtot{margin-left:auto;font-weight:800;font-variant-numeric:tabular-nums;color:var(--fr-fg);}
        .cm-vps-row-tight{padding:5px 10px 6px !important;gap:4px !important;}
        @media (max-width:520px){.cm-drawer-panel .cm-ci-grid,.cm-ci-kvgrid{grid-template-columns:1fr;}.cm-drawer-panel .cm-ci-wide{grid-column:span 1;}.cm-ci-kpis{grid-template-columns:repeat(2,minmax(0,1fr));}}
        .cm-drawer-panel .cm-vps-inv{border:none;padding:0;background:transparent;display:flex;flex-direction:column;gap:10px;min-height:0;flex:1 1 auto;}
        .cm-drawer-panel .cm-vps-list{max-height:none;flex:1 1 auto;overflow-y:auto;min-height:140px;}

        /* Centered Popup */
        .cm-pop-wrap{position:absolute;inset:0;z-index:55;display:flex;align-items:center;justify-content:center;padding:18px;}
        .cm-pop-card{position:relative;z-index:2;width:min(760px,96vw);max-height:84vh;background:var(--fr-bg);border:1px solid var(--fr-bds);border-radius:12px;box-shadow:0 24px 64px rgba(15,23,42,.26);display:flex;flex-direction:column;overflow:hidden;}
        .cm-pop-wrap.is-entering .cm-pop-card{animation:cmPopIn .18s ease;}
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

        /* Compact 1-line Partitions Strip + Toolbar */
        .cm-pstrip{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:7px 12px;border-radius:9px;border:1px solid var(--fr-bd);background:var(--fr-bg);font-size:11.5px;font-variant-numeric:tabular-nums;}
        .cm-pstrip-l,.cm-pstrip-r{display:flex;align-items:center;gap:7px;flex-wrap:wrap;}
        .cm-ptbar{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;}
        .cm-ptbar-r{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-left:auto;}
        .cm-seg-sm{display:inline-flex;background:var(--fr-bg);border:1px solid var(--fr-bd);border-radius:7px;padding:2px;gap:1px;}
        .cm-seg-sm button{border:none;background:transparent;color:var(--fr-mut);font-size:10.5px;font-weight:700;padding:3px 9px;border-radius:5px;cursor:pointer;white-space:nowrap;}
        .cm-seg-sm button.active{background:var(--fr-acc);color:#fff;}

        /* Partitions Table */
        .cm-ptbl-wrap{border:1px solid var(--fr-bd);border-radius:9px;background:var(--fr-bg);overflow-x:auto;}
        .cm-ptbl{width:100%;border-collapse:collapse;font-size:11.5px;font-variant-numeric:tabular-nums;}
        .cm-ptbl th{position:sticky;top:0;background:var(--fr-sub);padding:8px 10px;text-align:left;font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;color:var(--fr-mut);border-bottom:1px solid var(--fr-bd);white-space:nowrap;}
        .cm-ptbl td{padding:7px 10px;border-bottom:1px solid var(--fr-bd);vertical-align:middle;white-space:nowrap;}
        .cm-ptbl tbody tr:last-child td{border-bottom:none;}
        .cm-ptbl tbody tr:hover td{background:var(--fr-hov);}
        .cm-ptbl tbody tr.is-insp td{background:rgba(37,99,235,.07);}
        .cm-ptbl tbody tr.is-sel td{background:rgba(37,99,235,.04);}
        .cm-ptbl .c-chk{width:28px;padding-right:4px;}
        .cm-ptbl .c-chk input{margin:0;accent-color:var(--fr-acc);cursor:pointer;}
        .cm-ptbl .c-num{text-align:right;}
        .cm-ptbl .c-dens{width:110px;min-width:80px;}
        .cm-ptbl th.c-acts{text-align:right;}
        .cm-ptbl td.c-acts{text-align:right;}
        .cm-acts-in{display:inline-flex;gap:4px;justify-content:flex-end;align-items:center;}
        .cm-yr-link{border:none;background:transparent;padding:0;font-size:12.5px;font-weight:800;color:var(--fr-fg);cursor:pointer;font-variant-numeric:tabular-nums;}
        .cm-yr-link:hover{color:var(--fr-acc);text-decoration:underline;}
        .cm-dens-bar{height:6px;border-radius:999px;background:var(--fr-bd);overflow:hidden;width:100%;}
        .cm-dens-bar > span{display:block;height:100%;border-radius:999px;background:var(--fr-ok);}
        .cm-dens-bar > span.coarse{background:#0ea5e9;}
        .cm-dens-bar > span.live{background:var(--fr-acc);}
        .cm-tdots{display:inline-flex;gap:3px;align-items:center;}
        .cm-tdot{display:inline-flex;align-items:center;justify-content:center;width:17px;height:17px;border-radius:4px;font-size:9px;font-weight:800;border:1px solid transparent;}
        .cm-tdot.ok{background:rgba(5,150,105,.14);border-color:rgba(5,150,105,.32);color:var(--fr-ok);}
        .cm-tdot.info{background:rgba(37,99,235,.12);border-color:rgba(37,99,235,.32);color:var(--fr-acc);}
        .cm-tdot.warn{background:rgba(217,119,6,.15);border-color:rgba(217,119,6,.35);color:var(--fr-warn);}
        .cm-tdot.err{background:rgba(220,38,38,.13);border-color:rgba(220,38,38,.35);color:var(--fr-err);}
        .cm-tdot.off{background:var(--fr-sub);border-color:var(--fr-bd);color:var(--fr-bds);}
        .cm-int-badge{border:1px solid transparent;border-radius:999px;font-size:9.5px;font-weight:800;padding:1px 7px;cursor:pointer;white-space:nowrap;}
        .cm-int-badge.warn{background:rgba(217,119,6,.14);border-color:rgba(217,119,6,.35);color:var(--fr-warn);}
        .cm-int-badge.err{background:rgba(220,38,38,.12);border-color:rgba(220,38,38,.32);color:var(--fr-err);}
        .cm-int-badge.info{background:rgba(37,99,235,.10);border-color:rgba(37,99,235,.26);color:var(--fr-acc);}
        .cm-int-badge.mut{background:var(--fr-sub);border-color:var(--fr-bd);color:var(--fr-mut);}

        /* Upgraded Grid Cards */
        .cm-pgrid-lg{display:grid;grid-template-columns:repeat(auto-fill,minmax(168px,1fr));gap:9px;}
        .cm-pcard{display:flex;flex-direction:column;gap:7px;padding:10px 11px;border-radius:9px;border:1px solid var(--fr-bd);background:var(--fr-bg);cursor:pointer;transition:border-color .12s;}
        .cm-pcard:hover{border-color:var(--fr-acc);}
        .cm-pcard.sealed{border-color:rgba(5,150,105,.32);background:rgba(5,150,105,.03);}
        .cm-pcard.open{border-color:rgba(37,99,235,.32);background:rgba(37,99,235,.04);}
        .cm-pcard.hf-only{border-style:dashed;border-color:rgba(5,150,105,.52);}
        .cm-pcard.missing{border-style:dashed;opacity:.8;}
        .cm-pcard.hcc-miss{border-color:rgba(217,119,6,.5);}
        .cm-pcard.sha-diff{border-color:rgba(220,38,38,.45);}
        .cm-pcard.selected{outline:2px solid var(--fr-acc);outline-offset:1px;}
        .cm-pcard-top,.cm-pcard-mid,.cm-pcard-bot{display:flex;align-items:center;justify-content:space-between;gap:5px;font-variant-numeric:tabular-nums;}
        .cm-pcard-top input{margin:0;accent-color:var(--fr-acc);cursor:pointer;}
        .cm-pcard-mid{font-size:10.5px;color:var(--fr-mut);}

        /* Coverage Matrix (Years x 12 Months) */
        .cm-mx-legend{display:flex;align-items:center;gap:12px;flex-wrap:wrap;font-size:10.5px;color:var(--fr-mut);}
        .cm-mx-legend span{display:inline-flex;align-items:center;gap:4px;}
        .cm-mx-legend i{display:inline-block;width:11px;height:11px;border-radius:3px;}
        .cm-mx-wrap{display:flex;flex-direction:column;gap:4px;}
        .cm-mx-row{display:flex;align-items:center;gap:10px;padding:4px 8px;border-radius:7px;cursor:pointer;flex-wrap:wrap;}
        .cm-mx-row:hover{background:var(--fr-hov);}
        .cm-mx-row.is-insp{background:rgba(37,99,235,.08);}
        .cm-mx-yr{width:40px;font-size:12px;font-weight:800;font-variant-numeric:tabular-nums;color:var(--fr-fg);flex-shrink:0;}
        .cm-mx-cells{display:grid;grid-template-columns:repeat(12,minmax(22px,1fr));gap:3px;flex:1;min-width:270px;max-width:560px;}
        .cm-mx-cell{height:22px;border-radius:4px;font-size:9.5px;font-weight:700;display:flex;align-items:center;justify-content:center;color:#fff;}
        .cm-mx-cell.full,.cm-mx-legend i.full{background:#10b981;}
        .cm-mx-cell.coarse,.cm-mx-legend i.coarse{background:#38bdf8;}
        .cm-mx-cell.live,.cm-mx-legend i.live{background:#3b82f6;}
        .cm-mx-cell.gap,.cm-mx-legend i.gap{background:#f59e0b;}
        .cm-mx-cell.miss,.cm-mx-legend i.miss{background:#ef4444;}
        .cm-mx-cell.pre,.cm-mx-legend i.pre{background:var(--fr-bd);color:var(--fr-mut);}
        .cm-mx-meta{font-size:10.5px;color:var(--fr-mut);width:96px;font-variant-numeric:tabular-nums;flex-shrink:0;}

        /* Sticky Batch Action Bar */
        .cm-batch-bar{position:sticky;bottom:0;z-index:20;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:9px 14px;border-radius:10px;background:var(--fr-fg);color:var(--fr-bg);box-shadow:0 8px 26px rgba(15,23,42,.24);}
        .cm-batch-cnt{font-size:12px;}
        .cm-batch-acts{display:flex;align-items:center;gap:6px;flex-wrap:wrap;}

        /* Rich VPS Disk Drawer */
        .cm-vps-sum{display:flex;flex-direction:column;gap:7px;padding:10px 12px;border-radius:9px;background:var(--fr-sub);border:1px solid var(--fr-bd);}
        .cm-vps-sum-top{display:flex;align-items:center;justify-content:space-between;font-size:12px;font-variant-numeric:tabular-nums;}
        .cm-stack-bar{display:flex;height:9px;border-radius:999px;background:var(--fr-bd);overflow:hidden;gap:1px;}
        .cm-stack-bar span.hcc,.cm-stack-leg i.hcc,.cm-vps-share span.hcc{background:#2563eb;}
        .cm-stack-bar span.hc,.cm-stack-leg i.hc,.cm-vps-share span.hc{background:#d97706;}
        .cm-stack-bar span.tkc,.cm-stack-leg i.tkc,.cm-vps-share span.tkc{background:#7c3aed;}
        .cm-stack-bar span.stg,.cm-stack-leg i.stg{background:#059669;}
        .cm-stack-leg{display:flex;align-items:center;gap:10px;flex-wrap:wrap;font-size:10px;color:var(--fr-mut);font-variant-numeric:tabular-nums;}
        .cm-stack-leg span{display:inline-flex;align-items:center;gap:4px;}
        .cm-stack-leg i{display:inline-block;width:8px;height:8px;border-radius:2px;}
        .cm-vps-acts,.cm-vps-tools{display:flex;align-items:center;gap:6px;flex-wrap:wrap;}
        .cm-vps-row-v2{display:flex;flex-direction:column;gap:5px;padding:8px 10px;border-bottom:1px solid var(--fr-bd);font-size:11px;}
        .cm-vps-row-v2:last-child{border-bottom:none;}
        .cm-vps-rtop,.cm-vps-rbot{display:flex;align-items:center;gap:7px;}
        .cm-vps-kind{font-size:8.5px;font-weight:800;padding:1px 5px;border-radius:4px;flex-shrink:0;}
        .cm-vps-kind.hcc{background:rgba(37,99,235,.12);color:#2563eb;}
        .cm-vps-kind.hc{background:rgba(217,119,6,.14);color:#b45309;}
        .cm-vps-kind.tkc{background:rgba(124,58,237,.12);color:#7c3aed;}
        .cm-vps-share{flex:1;height:4px;border-radius:999px;background:var(--fr-bd);overflow:hidden;min-width:60px;}
        .cm-vps-share span{display:block;height:100%;border-radius:999px;}

        /* Integrity Tab Header, Filter Pills & Redesigned Grouped Ledger */
        .cm-anom-hd{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;}
        .cm-anom-hd-l{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0;}
        .cm-anom-hd-r{display:flex;align-items:center;gap:5px;flex-shrink:0;margin-left:auto;}
        .cm-anom-tabs{display:flex;align-items:center;gap:4px;flex-wrap:wrap;}
        .cm-anom-tabs button{border:1px solid var(--fr-bd);background:var(--fr-sub);color:var(--fr-mut);border-radius:999px;font-size:10.5px;font-weight:700;padding:3px 9px;cursor:pointer;white-space:nowrap;}
        .cm-anom-tabs button:hover{border-color:var(--fr-acc);color:var(--fr-fg);}
        .cm-anom-tabs button.active{background:var(--fr-acc);border-color:var(--fr-acc);color:#fff;}
        .cm-anom-list{display:flex;flex-direction:column;border:1px solid var(--fr-bd);border-radius:9px;background:var(--fr-bg);overflow-y:auto;max-height:calc(100vh - 340px);min-height:160px;}
        .cm-av-card{display:flex;flex-direction:column;border:1px solid var(--fr-bd);border-left:3px solid var(--fr-ok);border-radius:10px;background:var(--fr-bg);overflow:hidden;}
        .cm-av-card.is-warn{border-left-color:var(--fr-warn);}
        .cm-av-card.is-err{border-left-color:var(--fr-err);}
        .cm-av-hd{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 14px 8px;flex-wrap:wrap;}
        .cm-av-hd-l{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0;}
        .cm-av-title{font-size:12px;font-weight:800;letter-spacing:.02em;color:var(--fr-fg);}
        .cm-av-meta{font-size:10.5px;color:var(--fr-mut);font-variant-numeric:tabular-nums;}
        .cm-av-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:0 14px 10px;flex-wrap:wrap;border-bottom:1px solid var(--fr-bd);}
        .cm-av-tabs{display:flex;align-items:center;gap:4px;flex-wrap:wrap;}
        .cm-av-tabs button{border:1px solid transparent;background:transparent;color:var(--fr-mut);border-radius:7px;font-size:11px;font-weight:600;padding:4px 9px;cursor:pointer;white-space:nowrap;display:inline-flex;align-items:center;gap:5px;transition:background .12s,color .12s;}
        .cm-av-tabs button:hover{background:var(--fr-hov);color:var(--fr-fg);}
        .cm-av-tabs button.active{background:var(--fr-sub);border-color:var(--fr-bds);color:var(--fr-fg);font-weight:700;}
        .cm-av-cnt{font-size:10px;font-weight:700;padding:0 5px;height:16px;line-height:16px;border-radius:999px;background:var(--fr-bd);color:var(--fr-mut);font-variant-numeric:tabular-nums;}
        .cm-av-tabs button.active .cm-av-cnt{background:var(--fr-acc);color:#fff;}
        .cm-av-summary{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 14px;background:var(--fr-sub);border-bottom:1px solid var(--fr-bd);flex-wrap:wrap;}
        .cm-av-sum-l{display:flex;align-items:center;gap:10px;flex-wrap:wrap;min-width:0;}
        .cm-av-sum-t{font-size:11px;font-weight:700;color:var(--fr-fg);}
        .cm-av-dotstat{display:inline-flex;align-items:center;gap:5px;font-size:10.5px;font-weight:600;color:var(--fr-fg);font-variant-numeric:tabular-nums;}
        .cm-av-dot{width:7px;height:7px;border-radius:999px;flex-shrink:0;display:inline-block;}
        .cm-av-dot.ok{background:var(--fr-ok);}
        .cm-av-dot.warn{background:var(--fr-warn);}
        .cm-av-dot.err{background:var(--fr-err);}
        .cm-av-dot.mut{background:var(--fr-mut);}
        .cm-av-body{display:flex;flex-direction:column;overflow-y:auto;max-height:calc(100vh - 340px);min-height:0;}
        .cm-av-grp{border-bottom:1px solid var(--fr-bd);}
        .cm-av-grp:last-child{border-bottom:none;}
        .cm-av-grp-hd{list-style:none;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 14px;background:var(--fr-sub);cursor:pointer;user-select:none;flex-wrap:wrap;outline:none;}
        .cm-av-grp-hd::-webkit-details-marker{display:none;}
        .cm-av-grp-hd:hover{background:var(--fr-hov);}
        .cm-av-grp-hd:focus-visible{box-shadow:inset 0 0 0 2px rgba(37,99,235,.42);}
        .cm-av-grp-l{display:flex;align-items:center;gap:7px;min-width:0;font-size:11px;font-weight:700;color:var(--fr-fg);flex-wrap:wrap;}
        .cm-av-grp-sub{font-size:10px;font-weight:500;color:var(--fr-mut);}
        .cm-av-chev{font-size:10px;color:var(--fr-mut);transition:transform .12s;display:inline-block;}
        .cm-av-grp[open] .cm-av-chev{transform:rotate(90deg);}
        .cm-av-grp-r{display:flex;align-items:center;gap:5px;flex-wrap:wrap;}
        .cm-av-grid,.cm-av-cols{display:grid;grid-template-columns:88px 36px 112px minmax(170px,1.25fr) 128px auto;align-items:center;gap:10px;padding:0 14px;}
        .cm-av-cols{height:24px;font-size:9.5px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;color:var(--fr-mut);border-top:1px solid var(--fr-bd);border-bottom:1px solid var(--fr-bd);background:var(--fr-bg);}
        .cm-av-row{min-height:36px;padding-top:4px;padding-bottom:4px;border-top:1px solid var(--fr-bd);font-size:11px;color:var(--fr-fg);transition:background .1s;}
        .cm-av-cols + .cm-av-row{border-top:none;}
        .cm-av-row:hover{background:var(--fr-hov);}
        .cm-av-row.is-clo{opacity:.88;}
        .cm-av-dt{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-weight:700;font-size:11px;color:var(--fr-fg);white-space:nowrap;}
        .cm-av-day{font-size:10.5px;color:var(--fr-mut);font-weight:600;}
        .cm-av-type{display:inline-flex;align-items:center;gap:4px;font-size:10px;font-weight:600;color:var(--fr-mut);background:var(--fr-sub);border:1px solid var(--fr-bd);border-radius:5px;padding:1px 6px;width:fit-content;white-space:nowrap;}
        .cm-av-type.ok{color:var(--fr-ok);border-color:rgba(5,150,105,.28);background:rgba(5,150,105,.08);}
        .cm-av-type.err{color:var(--fr-err);border-color:rgba(220,38,38,.28);background:rgba(220,38,38,.08);}
        .cm-av-type.warn{color:var(--fr-warn);border-color:rgba(217,119,6,.3);background:rgba(217,119,6,.08);}
        .cm-av-proof{display:flex;align-items:center;gap:6px;min-width:0;font-size:11px;color:var(--fr-fg);overflow:hidden;}
        .cm-av-proof span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
        .cm-av-proof.mut{color:var(--fr-mut);}
        .cm-av-delta{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10.5px;color:var(--fr-mut);white-space:nowrap;font-variant-numeric:tabular-nums;}
        .cm-av-acts{display:flex;align-items:center;justify-content:flex-end;gap:4px;flex-shrink:0;}
        .cm-av-abtn{height:23px;padding:0 8px;border-radius:6px;border:1px solid var(--fr-bd);background:var(--fr-bg);color:var(--fr-fg);font-size:10.5px;font-weight:600;cursor:pointer;white-space:nowrap;transition:background .1s,border-color .1s,color .1s;}
        .cm-av-abtn:hover{background:var(--fr-hov);border-color:var(--fr-bds);}
        .cm-av-abtn.ok:hover{background:rgba(5,150,105,.10);border-color:rgba(5,150,105,.45);color:var(--fr-ok);}
        .cm-av-abtn.err:hover{background:rgba(220,38,38,.09);border-color:rgba(220,38,38,.42);color:var(--fr-err);}
        @media (max-width:760px){.cm-av-cols{display:none;}.cm-av-row{display:flex;flex-wrap:wrap;gap:6px 10px;padding:8px 12px;}.cm-av-acts{margin-left:auto;}}

        /* Redesigned 4-Step Automatic Gap Audit Drawer & SVG Plot */
        .cm-pr-wrap{display:flex;flex-direction:column;gap:10px;}
        .cm-pr-top{display:flex;flex-direction:column;gap:5px;padding:8px 10px;border-radius:8px;background:var(--fr-sub);border:1px solid var(--fr-bd);}
        .cm-pr-top-row{display:flex;align-items:center;justify-content:space-between;gap:8px;}
        .cm-pr-top-lbl{font-size:11px;font-weight:700;color:var(--fr-fg);}
        .cm-pr-pct{font-size:10.5px;font-weight:700;color:var(--fr-mut);font-variant-numeric:tabular-nums;}
        .cm-pr-card{display:flex;flex-direction:column;gap:7px;padding:10px 12px;border-radius:9px;border:1px solid var(--fr-bd);background:var(--fr-bg);}
        .cm-pr-repair{background:var(--fr-sub);}
        .cm-pr-card-hd{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;flex-wrap:wrap;}
        .cm-pr-card-title{font-size:11.5px;font-weight:800;color:var(--fr-fg);}
        .cm-pr-note{font-size:11px;color:var(--fr-fg);line-height:1.4;}
        .cm-pr-mut{font-size:10px;color:var(--fr-mut);line-height:1.35;}
        .cm-pr-acts{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:2px;}
        .cm-pr-dates{display:flex;align-items:center;gap:4px;flex-wrap:wrap;}
        .cm-pr-chip{font-size:10px;font-weight:600;padding:1px 6px;border-radius:4px;border:1px solid var(--fr-bd);font-variant-numeric:tabular-nums;}
        .cm-pr-kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px;margin-top:3px;}
        .cm-pr-kpi{display:flex;flex-direction:column;gap:1px;padding:6px 8px;border-radius:7px;background:var(--fr-bg);border:1px solid var(--fr-bd);min-width:0;}
        .cm-pr-kpi.warn{border-color:rgba(217,119,6,.45);background:rgba(217,119,6,.06);}
        .cm-pr-kpi.info{border-color:rgba(37,99,235,.35);background:rgba(37,99,235,.05);}
        .cm-pr-kl{font-size:9px;font-weight:700;text-transform:uppercase;letter-spacing:.03em;color:var(--fr-mut);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
        .cm-pr-kv{font-size:13.5px;font-weight:800;color:var(--fr-fg);font-variant-numeric:tabular-nums;line-height:1.15;}
        .cm-pr-ks{font-size:9.5px;color:var(--fr-mut);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
        .cm-pr-steps{display:flex;flex-direction:column;gap:4px;}
        .cm-pr-row{display:flex;align-items:flex-start;gap:8px;padding:5px 8px;border-radius:7px;border:1px solid var(--fr-bd);background:var(--fr-sub);}
        .cm-pr-row-b{min-width:0;flex:1;}
        .cm-pr-ic{display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;border-radius:999px;font-size:10px;font-weight:800;flex-shrink:0;margin-top:1px;}
        .cm-pr-ic.ok{background:rgba(5,150,105,.14);color:var(--fr-ok);}
        .cm-pr-ic.info{background:rgba(37,99,235,.12);color:var(--fr-acc);}
        .cm-pr-ic.run{background:rgba(217,119,6,.16);color:var(--fr-warn);}
        .cm-pr-ic.err{background:rgba(220,38,38,.12);color:var(--fr-err);}
        .cm-pr-ic.idle{background:var(--fr-bg);color:var(--fr-mut);}
        .cm-pr-title{font-size:11px;color:var(--fr-fg);}
        .cm-pr-sub{font-size:10px;color:var(--fr-mut);line-height:1.3;word-break:break-word;font-variant-numeric:tabular-nums;}
        .cm-pr-verdict{display:flex;flex-direction:column;gap:6px;padding:11px 12px;border-radius:9px;border:1px solid var(--fr-bd);font-size:12px;}
        .cm-pr-v-hd{display:flex;align-items:center;justify-content:space-between;gap:8px;}
        .cm-pr-v-dt{font-size:10px;font-weight:700;opacity:.75;font-variant-numeric:tabular-nums;}
        .cm-pr-v-txt{font-size:11px;color:var(--fr-fg);opacity:.9;line-height:1.4;}
        .cm-pr-verdict.ok{background:rgba(5,150,105,.07);border-color:rgba(5,150,105,.32);color:var(--fr-ok);}
        .cm-pr-verdict.warn{background:rgba(217,119,6,.07);border-color:rgba(217,119,6,.36);color:var(--fr-warn);}
        .cm-pr-verdict.err{background:rgba(220,38,38,.07);border-color:rgba(220,38,38,.32);color:var(--fr-err);}
        .cm-pr-verdict.info{background:rgba(37,99,235,.07);border-color:rgba(37,99,235,.30);color:var(--fr-acc);}
        .cm-pr-repbox{display:flex;flex-direction:column;gap:5px;padding:7px 9px;border-radius:7px;background:var(--fr-bg);border:1px solid var(--fr-bd);font-size:10.5px;color:var(--fr-fg);}
        .cm-pr-rep-hd{display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;}
        .cm-pr-rep-other summary{font-size:10px;color:var(--fr-mut);cursor:pointer;font-weight:600;user-select:none;}
        .cm-pr-plot{display:flex;flex-direction:column;gap:7px;padding:10px 12px;border-radius:9px;border:1px solid var(--fr-bd);background:var(--fr-bg);}
        .cm-plot-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px;}
        .cm-plot-box{display:flex;flex-direction:column;gap:3px;border:1px solid var(--fr-bd);border-radius:7px;padding:5px 6px;background:var(--fr-sub);min-width:0;}
        .cm-plot-hd{display:flex;align-items:center;justify-content:space-between;font-size:10px;font-weight:700;color:var(--fr-mut);}
        .cm-plot-svg{width:100%;height:auto;display:block;background:var(--fr-bg);border-radius:4px;}
        .cm-plot-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;min-height:105px;border:1px dashed var(--fr-bds);border-radius:7px;padding:10px;font-size:10.5px;color:var(--fr-mut);text-align:center;}
        @media (max-width:560px){.cm-pr-kpis{grid-template-columns:repeat(2,minmax(0,1fr));}.cm-plot-grid{grid-template-columns:1fr;}}

        /* Responsive Left Slide-In Drawer */
        @media (max-width:960px){
            .cm-left-rail{position:absolute;left:0;top:0;bottom:0;width:min(330px,88vw);max-width:none;z-index:40;box-shadow:12px 0 36px rgba(15,23,42,.22);transform:translateX(0);}
            .cm-shell.left-closed .cm-left-rail{display:flex;transform:translateX(-104%);pointer-events:none;box-shadow:none;}
            .cm-left-backdrop{display:block;position:absolute;inset:0;z-index:35;background:rgba(15,23,42,.26);backdrop-filter:blur(1px);}
            .cm-shell.left-closed .cm-left-backdrop{display:none;}
            .cm-inc-grid.cols-4{grid-template-columns:repeat(2,minmax(0,1fr));}
            .cm-det-hd{padding:12px 14px 0;}
            .cm-det-body{padding:12px 14px 20px;}
        }
        @media (max-width:560px){
            .cm-inc-grid.cols-4,.cm-inc-grid.cols-3,.cm-inc-grid.cols-2,.cm-kpis,.cm-tiers.cols-3,.cm-tiers.cols-2{grid-template-columns:1fr;}
            .cm-drawer-panel{width:100vw;border-left:none;}
        }
    </style>`;

    function renderDrawerRightHtml({ open, animate = false, title, sub, headerExtraHtml = '', bodyHtml }) {
        if (!open || !bodyHtml) return '';
        return `<div class="cm-drawer-wrap${animate ? ' is-entering' : ''}" data-cm-drawer-wrap="1">
            <div class="cm-drawer-bg" data-cm-drawer-close="1"></div>
            <aside class="cm-drawer-panel" role="dialog" aria-modal="true" aria-label="${esc(title || 'Details')}">
                <div class="cm-drawer-hd">
                    <div style="min-width:0;">
                        <div class="cm-drawer-title">${esc(title || 'Inspector')}</div>
                        ${sub ? `<div class="cm-drawer-sub">${esc(sub)}</div>` : ''}
                    </div>
                    <div style="display:flex;align-items:center;gap:5px;flex-shrink:0;">
                        ${headerExtraHtml}
                        <button id="tv-cm-drawer-close" type="button" class="cm-btn cm-btn-sm" data-cm-drawer-close="1">Close ×</button>
                    </div>
                </div>
                <div class="cm-drawer-body">${bodyHtml}</div>
            </aside>
        </div>`;
    }

    function renderPopupHtml({ open, animate = false, title, sub, bodyHtml }) {
        if (!open || !bodyHtml) return '';
        return `<div class="cm-pop-wrap${animate ? ' is-entering' : ''}" data-cm-pop-wrap="1">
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
    function bindShellControls(modal, { onCloseDrawer, onClosePopup, onToggleLeft, onCloseLeftMobile, onStepChunk }) {
        modal.querySelectorAll('[data-cm-drawer-close]').forEach((el) => { el.onclick = () => onCloseDrawer?.(); });
        modal.querySelectorAll('[data-cm-pop-close]').forEach((el) => { el.onclick = () => onClosePopup?.(); });
        modal.querySelector('#tv-cm-left-toggle')?.addEventListener('click', () => onToggleLeft?.());
        modal.querySelector('#tv-cm-left-backdrop')?.addEventListener('click', () => onCloseLeftMobile?.());
        modal.querySelector('#tv-cm-chunk-prev')?.addEventListener('click', () => onStepChunk?.(-1));
        modal.querySelector('#tv-cm-chunk-next')?.addEventListener('click', () => onStepChunk?.(1));
        if (_escHandler && typeof document !== 'undefined') document.removeEventListener('keydown', _escHandler, true);
        _escHandler = (e) => {
            if (!modal.isConnected) return;
            if (e.key === 'Escape') {
                if (modal.querySelector('[data-cm-pop-wrap]')) { e.preventDefault(); e.stopImmediatePropagation(); e.stopPropagation(); onClosePopup?.(); return; }
                if (modal.querySelector('[data-cm-drawer-wrap]')) { e.preventDefault(); e.stopImmediatePropagation(); e.stopPropagation(); onCloseDrawer?.(); return; }
            }
            const tag = String(e.target?.tagName || '').toUpperCase();
            if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && tag !== 'INPUT' && tag !== 'SELECT' && modal.querySelector('#tv-cm-chunk-prev')) {
                e.preventDefault();
                onStepChunk?.(e.key === 'ArrowUp' ? -1 : 1);
            }
        };
        if (typeof document !== 'undefined') document.addEventListener('keydown', _escHandler, true);
    }

    const api = { LAYOUT_CSS, renderDrawerRightHtml, renderPopupHtml, bindShellControls };
    if (root) root.TVCacheLayoutShell = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
