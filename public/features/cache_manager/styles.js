/* Responsive Master-Detail CSS for Saved Data / Cache & Partitions Manager.
 * Works cleanly inside both light modal (Dataset Timing Hub) and dark mode
 * (Flight Recorder Diagnostics), and preserves `.tv-cm-t` for snapshot_ui.js. */
(function (root) {
    'use strict';

    const CSS_TEXT = `<style>
        .cm-app{display:flex;flex-direction:column;flex:1 1 auto;min-height:0;overflow:hidden;font-size:12px;color:var(--fr-fg);background:var(--fr-bg);}
        .cm-top{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 16px;border-bottom:1px solid var(--fr-bd);background:var(--fr-sub);flex-shrink:0;flex-wrap:wrap;}
        .cm-stats{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12px;font-variant-numeric:tabular-nums;}
        .cm-stat-strong{font-weight:700;color:var(--fr-fg);}
        .cm-dotsep{color:var(--fr-bds);}
        .cm-actions{display:flex;align-items:center;gap:6px;flex-wrap:wrap;position:relative;}
        .cm-btn{display:inline-flex;align-items:center;gap:5px;height:28px;padding:0 10px;border-radius:7px;border:1px solid var(--fr-bds);background:var(--fr-bg);color:var(--fr-fg);font-size:11.5px;font-weight:600;cursor:pointer;white-space:nowrap;transition:background .12s,border-color .12s;}
        .cm-btn:hover{background:var(--fr-hov);}
        .cm-btn:disabled{opacity:.55;cursor:not-allowed;}
        .cm-btn-pri{background:var(--fr-acc);border-color:var(--fr-acc);color:#fff;}
        .cm-btn-pri:hover{filter:brightness(0.95);background:var(--fr-acc);}
        .cm-btn-warn{background:rgba(217,119,6,.10);border-color:rgba(217,119,6,.35);color:var(--fr-warn);}
        .cm-btn-danger{color:var(--fr-err);border-color:rgba(220,38,38,.3);}
        .cm-btn-danger:hover{background:rgba(220,38,38,.08);}
        .cm-btn-sm{height:24px;padding:0 8px;font-size:11px;border-radius:6px;}
        .cm-btn-icon{width:28px;padding:0;justify-content:center;font-size:14px;line-height:1;}
        .cm-pill{display:inline-flex;align-items:center;gap:5px;height:22px;padding:0 8px;border-radius:999px;font-size:10.5px;font-weight:700;border:1px solid transparent;white-space:nowrap;}
        .cm-pill.ok{color:var(--fr-ok);background:rgba(5,150,105,.10);border-color:rgba(5,150,105,.25);}
        .cm-pill.warn{color:var(--fr-warn);background:rgba(217,119,6,.10);border-color:rgba(217,119,6,.28);}
        .cm-pill.err{color:var(--fr-err);background:rgba(220,38,38,.09);border-color:rgba(220,38,38,.25);}
        .cm-pill.info{color:var(--fr-acc);background:rgba(37,99,235,.09);border-color:rgba(37,99,235,.22);}
        .cm-pill.mut{color:var(--fr-mut);background:var(--fr-sub);border-color:var(--fr-bd);}
        .cm-toggle{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px;border-radius:999px;border:1px solid var(--fr-bd);background:var(--fr-bg);color:var(--fr-mut);font-size:11px;font-weight:700;cursor:pointer;}
        .cm-toggle.on{color:var(--fr-ok);border-color:rgba(5,150,105,.32);background:rgba(5,150,105,.08);}
        .cm-toggle-dot{width:8px;height:8px;border-radius:999px;background:var(--fr-mut);}
        .cm-toggle.on .cm-toggle-dot{background:var(--fr-ok);}
        .cm-menu{position:absolute;right:0;top:33px;min-width:178px;background:var(--fr-bg);border:1px solid var(--fr-bds);border-radius:9px;box-shadow:0 12px 28px rgba(15,23,42,.16);padding:5px;z-index:40;display:flex;flex-direction:column;gap:2px;}
        .cm-menu button{width:100%;text-align:left;padding:7px 10px;border:none;border-radius:6px;background:transparent;color:var(--fr-fg);font-size:11.5px;font-weight:600;cursor:pointer;display:flex;justify-content:space-between;align-items:center;}
        .cm-menu button:hover{background:var(--fr-hov);}
        .cm-menu button.danger{color:var(--fr-err);}
        .cm-menu button.danger:hover{background:rgba(220,38,38,.08);}
        .cm-busy{padding:8px 16px;background:rgba(37,99,235,.08);color:var(--fr-fg);font-size:11.5px;border-bottom:1px solid var(--fr-bd);flex-shrink:0;display:flex;flex-direction:column;gap:5px;}
        .cm-busy-top{display:flex;align-items:center;justify-content:space-between;gap:10px;font-weight:600;}
        .cm-busy-bar{height:5px;border-radius:999px;background:var(--fr-bd);overflow:hidden;}
        .cm-busy-bar > span{display:block;height:100%;background:var(--fr-acc);border-radius:999px;transition:width .16s ease;}
        .cm-busy-sub{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:10.5px;color:var(--fr-mut);font-variant-numeric:tabular-nums;}
        .cm-res{padding:7px 16px;font-size:11.5px;font-weight:600;border-bottom:1px solid var(--fr-bd);flex-shrink:0;display:flex;align-items:center;justify-content:space-between;gap:10px;}
        .cm-res.ok{background:rgba(5,150,105,.09);color:var(--fr-ok);}
        .cm-res.warn{background:rgba(217,119,6,.10);color:var(--fr-warn);}
        .cm-res.err{background:rgba(220,38,38,.09);color:var(--fr-err);}
        .cm-split{display:grid;grid-template-columns:minmax(265px,31%) minmax(0,69%);flex:1 1 auto;min-height:0;overflow:hidden;}
        .cm-list-pane{display:flex;flex-direction:column;min-height:0;border-right:1px solid var(--fr-bd);background:var(--fr-bg);}
        .cm-list-hd{padding:10px 12px 8px;display:flex;flex-direction:column;gap:8px;border-bottom:1px solid var(--fr-bd);flex-shrink:0;}
        .cm-seg{display:flex;gap:3px;background:var(--fr-sub);padding:3px;border-radius:8px;border:1px solid var(--fr-bd);overflow-x:auto;scrollbar-width:none;}
        .cm-seg::-webkit-scrollbar{display:none;}
        .cm-seg button{border:none;background:transparent;color:var(--fr-mut);font-size:11px;font-weight:600;padding:4px 9px;border-radius:6px;cursor:pointer;white-space:nowrap;flex-shrink:0;}
        .cm-seg button.active{background:var(--fr-bg);color:var(--fr-fg);box-shadow:0 1px 2px rgba(15,23,42,.08);}
        .cm-search{width:100%;box-sizing:border-box;height:30px;padding:0 10px;border-radius:7px;border:1px solid var(--fr-bds);background:var(--fr-bg);color:var(--fr-fg);font-size:11.5px;outline:none;}
        .cm-search:focus{border-color:var(--fr-acc);box-shadow:0 0 0 2px rgba(37,99,235,.12);}
        .cm-list-scroll{flex:1 1 auto;overflow-y:auto;padding:6px 8px;display:flex;flex-direction:column;gap:3px;}
        .cm-item{display:flex;flex-direction:column;gap:4px;padding:8px 10px;border-radius:8px;border:1px solid transparent;cursor:pointer;transition:background .1s,border-color .1s;}
        .cm-item:hover{background:var(--fr-hov);}
        .cm-item.active{background:rgba(37,99,235,.08);border-color:rgba(37,99,235,.28);}
        .cm-item-row{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0;}
        .cm-item-sym{font-size:12.5px;font-weight:700;color:var(--fr-fg);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
        .cm-item-tf{display:inline-flex;align-items:center;padding:1px 6px;border-radius:5px;font-size:10px;font-weight:700;background:var(--fr-sub);border:1px solid var(--fr-bd);color:var(--fr-mut);flex-shrink:0;}
        .cm-item-tf.unused{color:var(--fr-warn);border-color:rgba(217,119,6,.3);background:rgba(217,119,6,.08);}
        .cm-item-size{font-size:12px;font-weight:700;font-variant-numeric:tabular-nums;color:var(--fr-fg);white-space:nowrap;flex-shrink:0;}
        .cm-item-sub{font-size:10.5px;color:var(--fr-mut);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
        .cm-hdot{display:inline-flex;align-items:center;gap:4px;font-size:10.5px;font-weight:600;white-space:nowrap;flex-shrink:0;}
        .cm-hdot i{width:6px;height:6px;border-radius:999px;display:inline-block;}
        .cm-hdot.ok{color:var(--fr-ok);}.cm-hdot.ok i{background:var(--fr-ok);}
        .cm-hdot.warn{color:var(--fr-warn);}.cm-hdot.warn i{background:var(--fr-warn);}
        .cm-hdot.mut{color:var(--fr-mut);}.cm-hdot.mut i{background:var(--fr-mut);}
        .cm-mbar{height:3px;border-radius:999px;background:var(--fr-bd);overflow:hidden;position:relative;}
        .cm-mbar > span{display:block;height:100%;background:var(--fr-ok);border-radius:999px;}
        .cm-mbar.warn > span{background:var(--fr-warn);}
        .cm-list-ft{padding:8px 12px;border-top:1px solid var(--fr-bd);background:var(--fr-sub);display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:11px;flex-shrink:0;}
        .cm-det-pane{display:flex;flex-direction:column;min-height:0;overflow:hidden;background:var(--fr-sub);}
        .cm-det-hd{padding:14px 16px 10px;background:var(--fr-bg);border-bottom:1px solid var(--fr-bd);display:flex;flex-direction:column;gap:10px;flex-shrink:0;}
        .cm-det-title{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;flex-wrap:wrap;}
        .cm-det-sym{font-size:16px;font-weight:800;color:var(--fr-fg);line-height:1.15;}
        .cm-det-meta{font-size:11.5px;color:var(--fr-mut);margin-top:2px;}
        .cm-subtabs{display:flex;gap:16px;margin-bottom:-10px;}
        .cm-subtabs button{border:none;background:transparent;padding:6px 0 9px;font-size:12px;font-weight:600;color:var(--fr-mut);cursor:pointer;border-bottom:2px solid transparent;margin-bottom:-1px;}
        .cm-subtabs button.active{color:var(--fr-acc);border-bottom-color:var(--fr-acc);}
        .cm-det-body{flex:1 1 auto;overflow-y:auto;padding:14px 16px;display:flex;flex-direction:column;gap:12px;}
        .cm-kpis{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;}
        .cm-kpi{background:var(--fr-bg);border:1px solid var(--fr-bd);border-radius:9px;padding:10px 12px;display:flex;flex-direction:column;gap:3px;min-width:0;}
        .cm-kl{font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;color:var(--fr-mut);}
        .cm-kv{font-size:13.5px;font-weight:800;font-variant-numeric:tabular-nums;color:var(--fr-fg);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
        .cm-ks{font-size:10.5px;color:var(--fr-mut);line-height:1.35;}
        .cm-card{background:var(--fr-bg);border:1px solid var(--fr-bd);border-radius:9px;padding:12px;display:flex;flex-direction:column;gap:10px;}
        .cm-card-hd{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;}
        .cm-card-title{font-size:12px;font-weight:700;color:var(--fr-fg);}
        .cm-tl-big{position:relative;height:8px;border-radius:999px;background:var(--fr-bd);overflow:hidden;}
        .cm-tl-fill{position:absolute;top:0;bottom:0;left:0;right:0;background:linear-gradient(90deg,var(--fr-ok),#10b981);border-radius:999px;}
        .cm-tl-gap{position:absolute;top:0;bottom:0;min-width:3px;background:var(--fr-warn);z-index:2;}
        .cm-alert{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 12px;border-radius:9px;background:rgba(217,119,6,.09);border:1px solid rgba(217,119,6,.3);flex-wrap:wrap;}
        .cm-inp{height:28px;padding:0 8px;border:1px solid var(--fr-bds);border-radius:7px;background:var(--fr-bg);color:var(--fr-fg);font-size:11.5px;font-variant-numeric:tabular-nums;}
        .cm-part-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(88px,1fr));gap:7px;}
        .cm-ptile{display:flex;flex-direction:column;gap:2px;padding:8px 9px;border-radius:8px;border:1px solid var(--fr-bd);background:var(--fr-bg);text-align:left;cursor:pointer;transition:border-color .12s,background .12s;}
        .cm-ptile:hover{border-color:var(--fr-acc);background:var(--fr-hov);}
        .cm-ptile.sealed{border-color:rgba(5,150,105,.32);background:rgba(5,150,105,.06);}
        .cm-ptile.open{border-color:rgba(37,99,235,.32);background:rgba(37,99,235,.06);}
        .cm-ptile.missing{border:1px dashed var(--fr-bds);background:transparent;opacity:.82;}
        .cm-ptile.missing:hover{opacity:1;border-color:var(--fr-acc);background:rgba(37,99,235,.06);}
        .cm-ptile.confirm{border-color:var(--fr-warn);background:rgba(217,119,6,.12);}
        .cm-ptile.missing .cm-ptile-st{color:var(--fr-acc);}
        .cm-ptile.confirm .cm-ptile-st{color:var(--fr-warn);}
        .cm-ptile-id{font-size:12px;font-weight:800;font-variant-numeric:tabular-nums;color:var(--fr-fg);}
        .cm-ptile-sub{font-size:10px;color:var(--fr-mut);font-variant-numeric:tabular-nums;}
        .cm-ptile-st{font-size:9.5px;font-weight:700;color:var(--fr-ok);}
        .cm-ptile.open .cm-ptile-st{color:var(--fr-acc);}
        .cm-ptile-res{font-size:9px;font-weight:700;padding:0 4px;border-radius:3px;background:rgba(100,116,139,.14);color:var(--fr-mut);margin-left:auto;}
        .cm-ptile-res.full{background:rgba(5,150,105,.12);color:var(--fr-ok);}
        .cm-diff-box{border-color:rgba(217,119,6,.38);background:var(--fr-bg);}
        .cm-diff-card{border:1px solid rgba(217,119,6,.30);border-radius:8px;padding:8px;background:rgba(217,119,6,.04);}
        .cm-diff-row{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;font-size:11px;padding:2px 2px;border-radius:6px;}
        .cm-diff-row.done{opacity:.78;}
        .cm-df-detail{display:flex;flex-direction:column;gap:8px;margin-top:8px;padding-top:8px;border-top:1px dashed var(--fr-bd);}
        .cm-df-kpis{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;}
        .cm-df-kpis > div{background:var(--fr-bg);border:1px solid var(--fr-bd);border-radius:6px;padding:5px 8px;display:flex;flex-direction:column;gap:1px;min-width:0;}
        .cm-df-kpis span{font-size:9px;font-weight:700;text-transform:uppercase;color:var(--fr-mut);letter-spacing:.03em;}
        .cm-df-kpis b{font-size:11.5px;font-variant-numeric:tabular-nums;color:var(--fr-fg);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
        .cm-df-kpis .info b{color:var(--fr-acc);}.cm-df-kpis .warn b{color:var(--fr-warn);}.cm-df-kpis .err b{color:var(--fr-err);}
        .cm-df-days{display:flex;align-items:center;gap:4px;flex-wrap:wrap;font-size:10px;}
        .cm-df-daychip{padding:1px 6px;border-radius:999px;background:var(--fr-sub);border:1px solid var(--fr-bd);font-variant-numeric:tabular-nums;color:var(--fr-fg);}
        .cm-df-toolbar{display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;}
        .cm-df-tabs{display:inline-flex;gap:2px;background:var(--fr-sub);padding:2px;border-radius:6px;border:1px solid var(--fr-bd);}
        .cm-df-tabs button{border:none;background:transparent;color:var(--fr-mut);font-size:10px;font-weight:700;padding:3px 7px;border-radius:5px;cursor:pointer;white-space:nowrap;}
        .cm-df-tabs button.active{background:var(--fr-bg);color:var(--fr-fg);box-shadow:0 1px 2px rgba(15,23,42,.08);}
        .cm-df-tablewrap{overflow-y:auto;overflow-x:hidden;border:1px solid var(--fr-bd);border-radius:7px;background:var(--fr-bg);max-height:260px;}
        .cm-df-tbl{width:100%;border-collapse:collapse;font-size:10px;table-layout:fixed;}
        .cm-df-tbl th{position:sticky;top:0;background:var(--fr-sub);text-align:left;padding:5px 8px;border-bottom:1px solid var(--fr-bd);font-weight:700;color:var(--fr-mut);white-space:nowrap;z-index:2;}
        .cm-df-tbl th:first-child{width:128px;}.cm-df-tbl th:last-child{width:96px;}
        .cm-df-tbl td{padding:5px 8px;border-bottom:1px solid var(--fr-bd);vertical-align:top;color:var(--fr-fg);}
        .cm-df-tbl tr:last-child td{border-bottom:none;}
        .cm-df-tbl tr.is-add td{background:rgba(37,99,235,.04);}
        .cm-df-tbl tr.is-rem td{background:rgba(220,38,38,.05);}
        .cm-df-tbl tr.is-upd td{background:rgba(217,119,6,.04);}
        .cm-df-tbl .mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:9.5px;white-space:nowrap;}
        .cm-df-tbl .mut{color:var(--fr-mut);}
        .cm-df-timecell{display:flex;flex-direction:column;gap:3px;align-items:flex-start;}
        .cm-df-ohcell{overflow:hidden;}
        .cm-df-ohline{display:flex;align-items:center;gap:5px;flex-wrap:wrap;line-height:1.45;}
        .cm-df-ohline .mono{white-space:normal;word-break:break-word;}
        .cm-df-ohk{display:inline-block;width:28px;font-size:8.5px;font-weight:800;text-transform:uppercase;color:var(--fr-mut);flex-shrink:0;}
        .cm-df-ohk.srv{color:var(--fr-acc);}
        .cm-df-deltacell{text-align:right;white-space:normal !important;word-break:break-word;}
        .cm-df-tag{height:16px;font-size:8.5px;padding:0 5px;}
        .cm-df-chg{background:rgba(217,119,6,.24);color:var(--fr-fg);font-weight:800;border-radius:3px;padding:0 2px;}
        .cm-df-up{color:var(--fr-ok);font-weight:700;}.cm-df-dn{color:var(--fr-err);font-weight:700;}
        .cm-df-pager{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:10px;color:var(--fr-mut);flex-wrap:wrap;}
        .cm-filter-bar{display:flex;align-items:center;gap:4px;flex-wrap:wrap;position:relative;}
        .cm-ms-wrap{position:relative;}
        .cm-ms-btn{display:inline-flex;align-items:center;gap:3px;height:24px;padding:0 7px;border-radius:6px;border:1px solid var(--fr-bd);background:var(--fr-sub);color:var(--fr-mut);font-size:10.5px;cursor:pointer;white-space:nowrap;}
        .cm-ms-btn b{color:var(--fr-fg);font-weight:700;}
        .cm-ms-btn.filtered{border-color:rgba(37,99,235,.4);background:rgba(37,99,235,.08);color:var(--fr-acc);}
        .cm-ms-btn.filtered b{color:var(--fr-acc);}
        .cm-ms-btn.none{border-color:rgba(220,38,38,.35);background:rgba(220,38,38,.07);color:var(--fr-err);}
        .cm-ms-btn.none b{color:var(--fr-err);}
        .cm-ms-pop{position:absolute;left:0;top:27px;min-width:155px;max-width:220px;background:var(--fr-bg);border:1px solid var(--fr-bds);border-radius:8px;box-shadow:0 12px 26px rgba(15,23,42,.18);padding:5px;z-index:50;display:flex;flex-direction:column;gap:4px;}
        .cm-ms-hd{display:flex;gap:4px;border-bottom:1px solid var(--fr-bd);padding-bottom:4px;}
        .cm-ms-hd button{flex:1;border:1px solid var(--fr-bd);background:var(--fr-sub);color:var(--fr-fg);font-size:10px;font-weight:700;padding:3px 0;border-radius:5px;cursor:pointer;}
        .cm-ms-hd button:hover{border-color:var(--fr-acc);color:var(--fr-acc);}
        .cm-ms-list{display:flex;flex-direction:column;gap:1px;max-height:170px;overflow-y:auto;}
        .cm-ms-opt{display:flex;align-items:center;gap:6px;padding:4px 6px;border-radius:5px;font-size:11px;color:var(--fr-fg);cursor:pointer;}
        .cm-ms-opt:hover{background:var(--fr-hov);}
        .cm-ms-reset{border:none;background:transparent;color:var(--fr-acc);font-size:10.5px;font-weight:700;cursor:pointer;padding:2px 4px;}
        .cm-switch-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding-top:2px;}
        .cm-sw-lbl{font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;color:var(--fr-mut);margin-right:2px;}
        .cm-sw-pill{display:inline-flex;align-items:center;gap:4px;height:22px;padding:0 8px;border-radius:999px;border:1px solid var(--fr-bd);background:var(--fr-sub);color:var(--fr-fg);font-size:10.5px;font-weight:600;cursor:pointer;white-space:nowrap;}
        .cm-sw-pill:hover{border-color:var(--fr-acc);}
        .cm-sw-pill.active{background:var(--fr-acc);border-color:var(--fr-acc);color:#fff;}
        .cm-sw-pill.warn{border-color:rgba(217,119,6,.48);background:rgba(217,119,6,.08);color:var(--fr-fg);}
        .cm-sw-pill.active.warn{background:var(--fr-warn);border-color:var(--fr-warn);color:#fff;}
        .cm-sw-badge{display:inline-flex;align-items:center;justify-content:center;padding:0 5px;height:15px;border-radius:999px;font-size:9px;font-weight:800;background:rgba(217,119,6,.20);color:var(--fr-warn);}
        .cm-sw-pill.active .cm-sw-badge{background:rgba(255,255,255,.26);color:#fff;}
        .cm-gap-jump{display:flex;flex-direction:column;gap:6px;padding:9px 11px;border-radius:9px;background:rgba(217,119,6,.08);border:1px solid rgba(217,119,6,.34);}
        .cm-gap-chips{display:flex;gap:6px;flex-wrap:wrap;}
        .cm-gap-chip{display:inline-flex;align-items:center;gap:5px;height:24px;padding:0 9px;border-radius:7px;border:1px solid rgba(217,119,6,.45);background:var(--fr-bg);color:var(--fr-fg);font-size:10.5px;font-weight:700;cursor:pointer;}
        .cm-gap-chip:hover{border-color:var(--fr-warn);background:rgba(217,119,6,.12);}
        .cm-gap-chip b{color:var(--fr-warn);}
        .cm-switch-grid{display:flex;align-items:center;gap:12px;flex-wrap:wrap;padding-top:2px;}
        .cm-range-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap;}
        .cm-range-row .cm-inp{width:124px;}
        .cm-skip-hf{display:inline-flex;align-items:center;gap:5px;height:24px;padding:0 8px;border-radius:6px;border:1px solid var(--fr-bd);background:var(--fr-sub);color:var(--fr-mut);font-size:10.5px;font-weight:600;cursor:pointer;white-space:nowrap;user-select:none;}
        .cm-skip-hf input{margin:0;accent-color:var(--fr-acc);cursor:pointer;}
        .cm-hf-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:8px 11px;border-radius:9px;border:1px solid var(--fr-bd);background:var(--fr-bg);}
        .cm-hf-left,.cm-hf-links{display:flex;align-items:center;gap:6px;flex-wrap:wrap;}
        .cm-hf-lbl{font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;color:var(--fr-mut);}
        .cm-hf-stat{font-size:10.5px;color:var(--fr-mut);font-variant-numeric:tabular-nums;}
        .cm-hf-a{display:inline-flex;align-items:center;height:24px;padding:0 8px;border-radius:6px;border:1px solid var(--fr-bd);background:var(--fr-sub);color:var(--fr-acc);font-size:11px;font-weight:600;text-decoration:none;white-space:nowrap;}
        .cm-hf-a:hover{border-color:var(--fr-acc);background:rgba(37,99,235,.07);}
        .cm-5s-bf{display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding-top:6px;border-top:1px dashed var(--fr-bd);}
        .cm-sw-hf{display:inline-flex;align-items:center;padding:0 4px;height:14px;border-radius:4px;font-size:8.5px;font-weight:800;background:rgba(5,150,105,.15);color:var(--fr-ok);}
        .cm-sw-pill.active .cm-sw-hf{background:rgba(255,255,255,.26);color:#fff;}
        .cm-ptile.hf-only{border:1px dashed rgba(5,150,105,.55);background:rgba(5,150,105,.04);}
        .cm-ptile.hf-only .cm-ptile-st{color:var(--fr-ok);}
        .cm-ptile.local-only{border-color:rgba(37,99,235,.32);background:rgba(37,99,235,.04);}
        .cm-ptile.local-only .cm-ptile-st{color:var(--fr-acc);}
        .cm-ptile.sha-diff{border-color:rgba(220,38,38,.45);background:rgba(220,38,38,.06);}
        .cm-ptile.sha-diff .cm-ptile-st{color:var(--fr-err);}
        .cm-ptile.hcc-miss{border-color:rgba(217,119,6,.55);background:rgba(217,119,6,.07);}
        .cm-ptile.vps-tkc{border:1px dashed rgba(37,99,235,.48);background:rgba(37,99,235,.04);}
        .cm-ptile.vps-tkc .cm-ptile-st{color:var(--fr-acc);}
        .cm-ptile.selected{outline:2px solid var(--fr-acc);outline-offset:1px;border-color:var(--fr-acc)!important;}
        .cm-tiers{display:grid;gap:8px;}
        .cm-tiers.cols-3{grid-template-columns:repeat(3,minmax(0,1fr));}
        .cm-tiers.cols-2{grid-template-columns:repeat(2,minmax(0,1fr));}
        .cm-tier{background:var(--fr-bg);border:1px solid var(--fr-bd);border-radius:9px;padding:9px 11px;display:flex;flex-direction:column;gap:2px;min-width:0;}
        .cm-tier.warn{border-color:rgba(217,119,6,.45);background:rgba(217,119,6,.05);}
        .cm-tlbl{font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;color:var(--fr-mut);display:flex;align-items:center;gap:5px;flex-wrap:wrap;}
        .cm-tbadge{font-size:9px;font-weight:700;padding:0 5px;border-radius:4px;background:var(--fr-sub);border:1px solid var(--fr-bd);color:var(--fr-mut);text-transform:none;letter-spacing:0;}
        .cm-tval{font-size:13.5px;font-weight:800;font-variant-numeric:tabular-nums;color:var(--fr-fg);display:flex;align-items:baseline;gap:6px;flex-wrap:wrap;}
        .cm-tfree{font-size:10.5px;font-weight:600;color:var(--fr-ok);}
        .cm-tier.warn .cm-tfree{color:var(--fr-warn);}
        .cm-tsub{font-size:10.5px;color:var(--fr-mut);line-height:1.35;font-variant-numeric:tabular-nums;}
        .cm-ci{border:1px solid rgba(37,99,235,.32);border-radius:9px;background:var(--fr-sub);padding:10px 12px;display:flex;flex-direction:column;gap:9px;}
        .cm-ci-hd{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;}
        .cm-ci-title{font-size:12.5px;font-weight:800;color:var(--fr-fg);font-variant-numeric:tabular-nums;}
        .cm-ci-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;}
        .cm-ci-col{background:var(--fr-bg);border:1px solid var(--fr-bd);border-radius:8px;padding:8px 10px;display:flex;flex-direction:column;gap:4px;min-width:0;}
        .cm-ci-ct{font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;color:var(--fr-mut);margin-bottom:2px;}
        .cm-ci-kv{display:flex;justify-content:space-between;gap:8px;font-size:10.5px;font-variant-numeric:tabular-nums;}
        .cm-ci-kv span{color:var(--fr-mut);white-space:nowrap;}
        .cm-ci-kv b{color:var(--fr-fg);text-align:right;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
        .cm-ci-kv .mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10px;}
        .cm-ci-empty{font-size:10.5px;color:var(--fr-mut);line-height:1.4;}
        .cm-ci-acts{display:flex;align-items:center;gap:6px;flex-wrap:wrap;}
        .cm-5s-steps{display:flex;flex-direction:column;gap:8px;}
        .cm-5s-step{background:var(--fr-sub);border:1px solid var(--fr-bd);border-radius:8px;padding:9px 11px;display:flex;flex-direction:column;gap:6px;}
        .cm-5s-sh{display:flex;align-items:center;gap:6px;font-size:11.5px;flex-wrap:wrap;}
        .cm-5s-sh .cm-hf-stat{margin-left:auto;}
        .cm-step-num{display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;border-radius:999px;background:var(--fr-acc);color:#fff;font-size:10px;font-weight:800;flex-shrink:0;}
        .cm-5s-note{font-size:10.5px;color:var(--fr-mut);line-height:1.4;}
        .cm-tbadge.ok{background:rgba(5,150,105,.14);border-color:rgba(5,150,105,.3);color:var(--fr-ok);}
        .cm-inv-btn{border:1px solid var(--fr-bd);background:var(--fr-sub);color:var(--fr-acc);border-radius:5px;font-size:9.5px;font-weight:700;padding:1px 6px;cursor:pointer;text-transform:none;letter-spacing:0;}
        .cm-inv-btn:hover{border-color:var(--fr-acc);background:rgba(37,99,235,.08);}
        .cm-vps-inv{border:1px solid var(--fr-bd);border-radius:9px;background:var(--fr-bg);padding:9px 11px;display:flex;flex-direction:column;gap:7px;}
        .cm-inv-tabs{display:flex;gap:3px;flex-wrap:wrap;}
        .cm-inv-tabs button{border:1px solid var(--fr-bd);background:var(--fr-sub);color:var(--fr-mut);border-radius:6px;font-size:10.5px;font-weight:700;padding:3px 8px;cursor:pointer;white-space:nowrap;}
        .cm-inv-tabs button.active{background:var(--fr-acc);border-color:var(--fr-acc);color:#fff;}
        .cm-guard-bar{display:flex;align-items:center;gap:6px;flex-wrap:wrap;}
        .cm-vps-list{max-height:190px;overflow-y:auto;border:1px solid var(--fr-bd);border-radius:7px;background:var(--fr-sub);display:flex;flex-direction:column;}
        .cm-vps-row{display:flex;align-items:center;gap:8px;padding:4px 9px;border-bottom:1px solid var(--fr-bd);font-size:10.5px;}
        .cm-vps-row:last-child{border-bottom:none;}
        .cm-vps-row .mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--fr-fg);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
        .cm-act-list{display:flex;flex-direction:column;gap:6px;}
        .cm-act-row{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 10px;border-radius:8px;background:var(--fr-bg);border:1px solid var(--fr-bd);font-size:11px;flex-wrap:wrap;}
        .cm-xh-bar{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 7px;min-height:19px;padding:2px 6px;border-radius:4px;background:var(--fr-bg);border:1px solid var(--fr-bd);font-size:9.5px;line-height:1.3;font-variant-numeric:tabular-nums;color:var(--fr-fg);overflow:hidden;}
        .cm-xh-hint{color:var(--fr-mut);font-size:9px;opacity:.85;}
        .cm-xh-t{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
        .cm-xh-ohlc{color:var(--fr-mut);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
        .cm-xh-ohlc .up{color:var(--fr-ok);}.cm-xh-ohlc .dn{color:var(--fr-err);}.cm-xh-gap{color:var(--fr-warn);}
        .cm-rq-card{border:1px solid var(--fr-bd);border-radius:9px;background:var(--fr-bg);padding:8px 11px;display:flex;flex-direction:column;gap:6px;min-width:0;max-width:100%;box-sizing:border-box;overflow:hidden;}
        .cm-rq-hd{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;font-size:10.5px;color:var(--fr-fg);min-width:0;}
        .cm-rq-run{padding:6px 8px;border-radius:7px;background:rgba(37,99,235,.06);border:1px solid rgba(37,99,235,.25);min-width:0;overflow:hidden;}
        .cm-rq-list,.cm-rq-rec{display:flex;flex-direction:column;gap:4px;min-width:0;}
        .cm-rq-row{display:flex;align-items:center;gap:6px;flex-wrap:nowrap;padding:3px 6px;border-radius:6px;background:var(--fr-sub);font-size:10.5px;min-width:0;overflow:hidden;}
        .tv-cm-t{width:100%;border-collapse:collapse;font-size:11px;}
        .tv-cm-t th{position:sticky;top:0;background:var(--fr-sub);padding:6px 10px;text-align:left;font-size:10px;font-weight:700;color:var(--fr-mut);border-bottom:1px solid var(--fr-bd);white-space:nowrap;}
        .tv-cm-t td{padding:6px 10px;border-bottom:1px solid var(--fr-bd);vertical-align:middle;}
        .cm-snap-drawer{padding:10px 14px;border-top:1px solid var(--fr-bd);background:var(--fr-bg);max-height:220px;overflow:auto;flex-shrink:0;}
        @media (max-width:780px){
            .cm-split{display:flex;flex-direction:column;overflow-y:auto;}
            .cm-list-pane{border-right:none;border-bottom:1px solid var(--fr-bd);max-height:280px;flex-shrink:0;}
            .cm-det-pane{overflow:visible;flex:0 0 auto;}
            .cm-kpis,.cm-tiers.cols-3,.cm-ci-grid{grid-template-columns:1fr 1fr;}
        }
        @media (max-width:480px){
            .cm-kpis,.cm-tiers.cols-3,.cm-tiers.cols-2,.cm-ci-grid{grid-template-columns:1fr;}
        }
    </style>`;

    const api = { CSS_TEXT };
    if (root) root.TVCacheManagerStyles = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
