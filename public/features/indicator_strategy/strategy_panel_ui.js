/**
 * Redesigned Strategy Sub-Tab UI (`window.TVStrategyPanelUI`)
 * -----------------------------------------------------------
 * Zero `<head>` bytes; theme-aware (light + dark).
 * Replaces the stacked noisy strips and mismatched 3-card layout with:
 *   1. One crisp unified top action bar (Run · Source · Status · Actions)
 *   2. Three balanced equal-height cards:
 *      - Execution & Data (Global Seq/Overlap + Range + TF + KPIs + Legend)
 *      - Broker & Position Sizing (Live Broker Spec chip + 2x2 inputs)
 *      - Strategy Parameters (Uniform 2-col aligned grid + checkboxes + Lock)
 *   3. One unified action footer (`Reset Defaults`, `+ Save to Paper`, `Apply & Re-run`)
 */
(function (root) {
    'use strict';

    const CSS_ID = 'tv-spui-css';
    const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

    function isDark() {
        try {
            if (root.TVBrokerPanel?.getTheme) return Boolean(root.TVBrokerPanel.getTheme().isDark);
            return String(document.documentElement?.getAttribute('data-theme') || '').toLowerCase() === 'dark'
                || Boolean(document.body?.classList?.contains('dark'));
        } catch (_) { return false; }
    }

    function injectStyles() {
        if (typeof document === 'undefined' || document.getElementById(CSS_ID)) return;
        const st = document.createElement('style');
        st.id = CSS_ID;
        st.textContent = `
            #tv-dock-slot-paper.tv-pst-open .tv-bp-subtools { display:none !important; }
            .tvsp-root {
                --sp-bg:#ffffff; --sp-card:#f8fafc; --sp-bd:#e2e8f0; --sp-bd2:#cbd5e1;
                --sp-fg:#0f172a; --sp-mut:#64748b; --sp-inp:#ffffff; --sp-hov:#f1f5f9;
                --sp-acc:#2563eb; --sp-acc-bg:rgba(37,99,235,0.09); --sp-ok:#047857;
                --sp-ok-bg:rgba(5,150,105,0.1); --sp-warn:#b45309; --sp-warn-bg:rgba(245,158,11,0.14);
                --sp-bad:#dc2626; --sp-bad-bg:rgba(239,68,68,0.1);
                display:flex; flex-direction:column; gap:8px; color:var(--sp-fg); font-size:11.5px;
            }
            .tvsp-root.is-dark {
                --sp-bg:#131722; --sp-card:#1e222d; --sp-bd:#2a2e39; --sp-bd2:#363a45;
                --sp-fg:#e2e8f0; --sp-mut:#94a3b8; --sp-inp:#131722; --sp-hov:#2a2e39;
                --sp-acc:#3b82f6; --sp-acc-bg:rgba(59,130,246,0.18); --sp-ok:#34d399;
                --sp-ok-bg:rgba(16,185,129,0.15); --sp-warn:#fbbf24; --sp-warn-bg:rgba(245,158,11,0.16);
                --sp-bad:#f87171; --sp-bad-bg:rgba(239,68,68,0.16);
            }
            .tvsp-deck {
                display:flex; flex-direction:column; border:1px solid var(--sp-bd); border-radius:10px;
                background:var(--sp-card); overflow:hidden;
            }
            .tvsp-topbar {
                display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:8px 12px;
                padding:8px 11px; border:0; border-radius:0; background:transparent;
            }
            .tvsp-session {
                display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:8px 12px;
                padding:7px 11px; border-top:1px solid rgba(5,150,105,0.22); background:rgba(5,150,105,0.065);
                font-size:11px;
            }
            .tvsp-session.is-replay { border-top-color:rgba(217,119,6,0.26); background:rgba(245,158,11,0.08); }
            .tvsp-root.is-dark .tvsp-session { border-top-color:rgba(16,185,129,0.28); background:rgba(16,185,129,0.10); }
            .tvsp-root.is-dark .tvsp-session.is-replay { border-top-color:rgba(251,191,36,0.32); background:rgba(245,158,11,0.12); }
            .tvsp-sess-anchor { display:inline-flex; align-items:center; gap:6px; min-width:0; font-weight:650; color:var(--sp-fg); }
            .tvsp-sess-dot { width:7px; height:7px; border-radius:50%; background:#059669; flex-shrink:0; }
            .tvsp-session.is-replay .tvsp-sess-dot { background:#d97706; }
            .tvsp-sess-sub { font-size:10.5px; color:var(--sp-mut); font-weight:500; }
            .tvsp-sess-ctrl { display:inline-flex; align-items:center; flex-wrap:wrap; gap:6px 10px; }
            .tvsp-sess-grp { display:inline-flex; align-items:center; gap:5px; }
            .tvsp-sess-lbl { font-size:10px; font-weight:700; text-transform:uppercase; letter-spacing:.03em; color:var(--sp-mut); white-space:nowrap; }
            .tvsp-tvfeed {
                display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:8px;
                margin-top:6px; padding:7px 11px; border-radius:9px; border:1px solid var(--sp-bd); background:var(--sp-card);
                font-size:11px; color:var(--sp-fg);
            }
            .tvsp-tvfeed-info { display:inline-flex; align-items:center; flex-wrap:wrap; gap:6px; min-width:0; }
            .tvsp-grp { display:inline-flex; align-items:center; flex-wrap:wrap; gap:5px; min-width:0; }
            .tvsp-lbl-inline { font-size:10.5px; font-weight:700; color:var(--sp-mut); letter-spacing:.01em; }
            .tvsp-seg { display:inline-flex; padding:2px; border-radius:7px; background:var(--sp-bg); border:1px solid var(--sp-bd2); gap:2px; }
            .tvsp-seg button {
                height:22px; padding:0 9px; border:0; border-radius:5px; background:transparent;
                color:var(--sp-mut); font-size:11px; font-weight:600; cursor:pointer; white-space:nowrap; transition:all .12s;
            }
            .tvsp-seg button:hover { color:var(--sp-fg); background:var(--sp-hov); }
            .tvsp-seg button.active { background:var(--sp-acc); color:#fff; box-shadow:0 1px 2px rgba(0,0,0,.15); }
            .tvsp-seg button.live.active { background:#059669; }
            .tvsp-seg button.replay.active { background:#d97706; }
            .tvsp-pill {
                display:inline-flex; align-items:center; gap:4px; height:22px; padding:0 8px; border-radius:999px;
                border:1px solid var(--sp-bd); background:var(--sp-bg); color:var(--sp-mut);
                font-size:10.5px; font-weight:600; font-variant-numeric:tabular-nums; white-space:nowrap;
            }
            .tvsp-pill.ok { color:var(--sp-ok); background:var(--sp-ok-bg); border-color:rgba(5,150,105,0.3); }
            .tvsp-pill.warn { color:var(--sp-warn); background:var(--sp-warn-bg); border-color:rgba(217,119,6,0.35); cursor:pointer; }
            .tvsp-pill.spec { border-radius:6px; justify-content:flex-start; color:var(--sp-fg); background:var(--sp-acc-bg); border-color:rgba(37,99,235,0.28); font-size:10.5px; font-weight:700; width:100%; box-sizing:border-box; height:24px; }
            .tvsp-grid { display:grid; grid-template-columns:minmax(275px,1.08fr) minmax(250px,0.96fr) minmax(285px,1.16fr); gap:8px; align-items:stretch; }
            .tvsp-card {
                border:1px solid var(--sp-bd); border-radius:9px; background:var(--sp-card);
                padding:9px 11px; display:flex; flex-direction:column; gap:7px; min-width:0; box-sizing:border-box;
            }
            .tvsp-chdr { display:flex; align-items:center; justify-content:space-between; gap:6px; min-height:20px; }
            .tvsp-ctitle { font-size:11.5px; font-weight:700; color:var(--sp-fg); white-space:nowrap; }
            .tvsp-csub { font-size:10px; font-weight:600; color:var(--sp-mut); font-variant-numeric:tabular-nums; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
            .tvsp-pol-row { display:flex; align-items:center; gap:6px; }
            .tvsp-pol-row .tvsp-seg { flex:1 1 auto; display:flex; }
            .tvsp-pol-row .tvsp-seg button { flex:1 1 0; height:25px; }
            .tvsp-maxpar { display:inline-flex; align-items:center; gap:4px; font-size:10.5px; font-weight:700; color:var(--sp-mut); flex-shrink:0; }
            .tvsp-maxpar input { width:44px; height:26px; padding:0 6px; border-radius:6px; border:1px solid var(--sp-bd2); background:var(--sp-inp); color:var(--sp-fg); font-size:11px; font-weight:700; font-variant-numeric:tabular-nums; }
            .tvsp-ranges { display:flex; align-items:center; flex-wrap:wrap; gap:4px; }
            .tvsp-rbtn {
                height:23px; padding:0 7px; border-radius:5px; border:1px solid var(--sp-bd2); background:var(--sp-inp);
                color:var(--sp-mut); font-size:10.5px; font-weight:600; cursor:pointer; white-space:nowrap; transition:all .12s;
            }
            .tvsp-rbtn:hover { background:var(--sp-hov); color:var(--sp-fg); }
            .tvsp-rbtn.active { background:var(--sp-fg); border-color:var(--sp-fg); color:var(--sp-bg); }
            .tvsp-rbtn.accent { color:var(--sp-acc); border-color:rgba(37,99,235,0.38); }
            .tvsp-rbtn.ok { color:var(--sp-ok); border-color:rgba(5,150,105,0.38); }
            .tvsp-rbtn.bad { color:var(--sp-bad); border-color:rgba(239,68,68,0.38); }
            .tvsp-tf-lbl { display:inline-flex; align-items:center; gap:4px; margin-left:auto; font-size:10.5px; font-weight:700; color:var(--sp-mut); }
            .tvsp-tf-lbl select { height:23px; padding:0 5px; border-radius:5px; border:1px solid var(--sp-bd2); background:var(--sp-inp); color:var(--sp-fg); font-size:11px; font-weight:700; cursor:pointer; }
            .tvsp-kpis { display:grid; grid-template-columns:repeat(4,1fr); gap:5px; margin-top:auto; }
            .tvsp-kpi { padding:5px 5px; border-radius:6px; background:var(--sp-inp); border:1px solid var(--sp-bd); min-width:0; }
            .tvsp-kpi .kl { font-size:9.5px; color:var(--sp-mut); font-weight:600; }
            .tvsp-kpi .kv { font-size:10.5px; letter-spacing:-0.01em; color:var(--sp-fg); font-weight:700; font-variant-numeric:tabular-nums; margin-top:1px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
            .tvsp-fgrid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:7px 8px; align-items:end; }
            .tvsp-field { display:flex; flex-direction:column; gap:3px; min-width:0; }
            .tvsp-field > span { font-size:10.5px; color:var(--sp-mut); font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
            .tvsp-field > span.tvsp-lbl-flex { display:flex; align-items:center; justify-content:space-between; gap:4px; overflow:visible; }
            .tvsp-field input, .tvsp-field select {
                height:28px; padding:0 8px; border:1px solid var(--sp-bd2); border-radius:6px;
                background:var(--sp-inp); color:var(--sp-fg); font-size:11.5px; font-variant-numeric:tabular-nums;
                width:100%; box-sizing:border-box;
            }
            .tvsp-field input:focus, .tvsp-field select:focus { outline:none; border-color:var(--sp-acc); box-shadow:0 0 0 2px var(--sp-acc-bg); }
            .tvsp-checks { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:5px 8px; padding-top:2px; }
            .tvsp-chk { display:flex; align-items:center; gap:6px; font-size:10.5px; font-weight:600; color:var(--sp-fg); cursor:pointer; min-width:0; }
            .tvsp-chk input { width:14px; height:14px; margin:0; accent-color:var(--sp-acc); flex-shrink:0; cursor:pointer; }
            .tvsp-chk span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
            .tvsp-pgrid-wrap { display:flex; flex-direction:column; gap:6px; max-height:240px; overflow-y:auto; padding-right:2px; }
            .tvsp-legend { display:flex; align-items:center; justify-content:space-between; gap:6px; font-size:10px; color:var(--sp-mut); opacity:.92; line-height:1.2; }
            .tvsp-warm { flex-shrink:0; font-size:9.5px; font-weight:700; padding:1px 6px; border-radius:999px; border:1px solid var(--sp-bd2); background:var(--sp-inp); color:var(--sp-mut); font-variant-numeric:tabular-nums; white-space:nowrap; }
            .tvsp-warm.ok { color:var(--sp-ok); background:var(--sp-ok-bg); border-color:rgba(5,150,105,0.28); }
            .tvsp-warm.warn { color:var(--sp-warn); background:var(--sp-warn-bg); border-color:rgba(217,119,6,0.35); }
            .tvsp-warm.bad { color:var(--sp-bad); background:var(--sp-bad-bg); border-color:rgba(239,68,68,0.35); }
            .tvsp-btn {
                height:27px; padding:0 10px; border-radius:6px; border:1px solid var(--sp-bd2);
                background:var(--sp-inp); color:var(--sp-fg); font-size:11px; font-weight:600;
                cursor:pointer; white-space:nowrap; display:inline-flex; align-items:center; gap:4px; transition:all .12s;
            }
            .tvsp-btn:hover { background:var(--sp-hov); }
            .tvsp-btn:active { transform:scale(.97); }
            .tvsp-btn.primary { background:var(--sp-acc); border-color:transparent; color:#fff; font-weight:700; padding:0 14px; }
            .tvsp-btn.primary:hover { filter:brightness(0.95); }
            .tvsp-btn.danger { color:var(--sp-bad); border-color:rgba(239,68,68,0.35); background:var(--sp-bad-bg); }
            .tvsp-btn.sm { height:24px; padding:0 8px; font-size:10.5px; }
            .tvsp-footer {
                display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:6px 10px;
                padding:6px 10px; border:1px solid var(--sp-bd); border-radius:8px; background:var(--sp-card);
            }
            .tvsp-status { font-size:10.5px; color:var(--sp-mut); font-weight:500; }
            @keyframes tvsp-spin { to { transform:rotate(360deg); } }
            @keyframes tvsp-shimmer { 0% { background-position:0 0; } 100% { background-position:28px 0; } }
            .tvsp-prog {
                display:none; align-items:center; gap:9px; padding:5px 10px; box-sizing:border-box;
                border-bottom:1px solid #cbd5e1; background:#eff6ff; color:#0f172a;
                font-size:11px; font-weight:600; font-variant-numeric:tabular-nums;
            }
            .tvsp-prog.is-dark { background:#172554; border-bottom-color:#1e3a8a; color:#e2e8f0; }
            .tvsp-prog.is-done { background:#ecfdf5; border-bottom-color:#a7f3d0; color:#065f46; }
            .tvsp-prog.is-done.is-dark { background:#064e3b; border-bottom-color:#065f46; color:#a7f3d0; }
            .tvsp-prog.is-err { background:#fef2f2; border-bottom-color:#fecaca; color:#991b1b; }
            .tvsp-prog.is-err.is-dark { background:#450a0a; border-bottom-color:#7f1d1d; color:#fecaca; }
            .tvsp-prog-spin {
                width:12px; height:12px; border-radius:50%; flex-shrink:0;
                border:2px solid rgba(37,99,235,0.25); border-top-color:#2563eb; animation:tvsp-spin .75s linear infinite;
            }
            .tvsp-prog.is-dark .tvsp-prog-spin { border-color:rgba(147,197,253,0.25); border-top-color:#60a5fa; }
            .tvsp-prog.is-done .tvsp-prog-spin, .tvsp-prog.is-err .tvsp-prog-spin { display:none; }
            .tvsp-prog-lbl { flex:0 1 auto; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:52%; }
            .tvsp-prog-track { flex:1 1 120px; height:7px; border-radius:999px; background:rgba(15,23,42,0.12); overflow:hidden; min-width:80px; }
            .tvsp-prog.is-dark .tvsp-prog-track { background:rgba(255,255,255,0.14); }
            .tvsp-prog-fill {
                height:100%; width:0%; border-radius:999px; transition:width .18s linear;
                background:linear-gradient(45deg,#2563eb 25%,#3b82f6 25%,#3b82f6 50%,#2563eb 50%,#2563eb 75%,#3b82f6 75%);
                background-size:28px 28px; animation:tvsp-shimmer .85s linear infinite;
            }
            .tvsp-prog.is-done .tvsp-prog-fill { background:#059669; animation:none; }
            .tvsp-prog.is-err .tvsp-prog-fill { background:#dc2626; animation:none; }
            .tvsp-prog-meta { flex-shrink:0; font-size:10.5px; font-weight:700; opacity:.9; white-space:nowrap; }
            .tvsp-lgrid { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px; margin-top:6px; }
            .tvsp-lcard {
                border:1px solid var(--sp-bd); border-radius:9px; background:var(--sp-card);
                padding:8px 10px; display:flex; flex-direction:column; gap:5px; cursor:pointer;
                transition:border-color .12s, background-color .12s, box-shadow .12s; min-width:0;
            }
            .tvsp-lcard:hover { border-color:var(--sp-bd2); background:var(--sp-hov); }
            .tvsp-lcard.is-hl.is-act { border-color:#2563eb; background:var(--sp-acc-bg); box-shadow:inset 3px 0 0 #2563eb; }
            .tvsp-lcard.is-tv.is-act { border-color:#059669; background:var(--sp-ok-bg); box-shadow:inset 3px 0 0 #059669; }
            .tvsp-ltop { display:flex; align-items:center; justify-content:space-between; gap:8px; }
            .tvsp-ltit { display:inline-flex; align-items:center; gap:6px; font-size:11.5px; font-weight:700; color:var(--sp-fg); white-space:nowrap; }
            .tvsp-ldot { width:7px; height:7px; border-radius:50%; background:var(--sp-mut); flex-shrink:0; }
            .tvsp-lcard.is-hl.is-act .tvsp-ldot { background:#2563eb; }
            .tvsp-lcard.is-tv.is-act .tvsp-ldot { background:#059669; }
            .tvsp-ltag { font-size:9px; font-weight:800; padding:1px 5px; border-radius:999px; background:#2563eb; color:#fff; letter-spacing:.03em; }
            .tvsp-lcard.is-tv .tvsp-ltag { background:#059669; }
            .tvsp-leq { font-size:12px; font-weight:700; font-variant-numeric:tabular-nums; color:var(--sp-fg); }
            .tvsp-lmid { display:flex; align-items:center; gap:6px; flex-wrap:wrap; }
            .tvsp-lsub { font-size:10px; color:var(--sp-mut); font-weight:600; font-variant-numeric:tabular-nums; }
            .tvsp-lacts { display:flex; align-items:center; gap:5px; flex-wrap:wrap; margin-top:1px; }
            .tvsp-mod-strip { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:6px 10px; margin-top:6px; padding:6px 10px; border-radius:8px; border:1px solid rgba(217,119,6,0.38); background:var(--sp-warn-bg); color:var(--sp-warn); font-size:11px; }
            .tvsp-ldelta { margin-top:5px; padding:4px 9px; border-radius:6px; background:var(--sp-card); border:1px solid var(--sp-bd); color:var(--sp-mut); font-size:10.5px; font-variant-numeric:tabular-nums; }
            .tvsp-live-chip { height:17px; padding:0 6px; margin-left:4px; border-radius:999px; border:1px solid rgba(37,99,235,0.35); background:var(--sp-acc-bg); color:var(--sp-acc); font-size:9.5px; font-weight:700; cursor:pointer; vertical-align:middle; }
            .tvsp-live-chip:hover { filter:brightness(0.95); }
            .tvsp-spec-src { margin-left:auto; font-size:9.5px; font-weight:800; padding:1px 6px; border-radius:999px; text-transform:uppercase; letter-spacing:.02em; }
            .tvsp-spec-src.ok { background:var(--sp-ok-bg); color:var(--sp-ok); }
            .tvsp-spec-src.warn { background:var(--sp-warn-bg); color:var(--sp-warn); }
            @media (max-width:960px) { .tvsp-grid { grid-template-columns:repeat(2,minmax(0,1fr)); } }
            @media (max-width:680px) {
                .tvsp-grid, .tvsp-lgrid { grid-template-columns:1fr; }
                .tvsp-kpis { grid-template-columns:repeat(2,1fr); }
                .tvsp-topbar { padding:8px; gap:8px; }
                .tvsp-topbar .tvsp-grp { width:100%; justify-content:space-between; }
                .tvsp-topbar .tvsp-seg { flex:1 1 100%; display:grid; grid-template-columns:repeat(3,1fr); }
                .tvsp-topbar .tvsp-seg button { height:32px; font-size:11.5px; }
                .tvsp-topbar .tvsp-btn.sm { flex:1 1 0; height:32px; justify-content:center; font-size:11px; }
                .tvsp-session { padding:8px; flex-direction:column; align-items:stretch; gap:8px; }
                .tvsp-sess-ctrl { flex-direction:column; align-items:stretch; gap:7px; }
                .tvsp-sess-grp { width:100%; justify-content:space-between; }
                .tvsp-sess-grp .tvsp-seg { flex:1 1 auto; display:grid; grid-template-columns:1fr 1fr; }
                .tvsp-sess-grp .tvsp-seg button, .tvsp-sess-grp .tvsp-btn.sm { height:32px; justify-content:center; font-size:11px; }
                .tvsp-sess-grp .tvsp-btn.sm { flex:1 1 0; }
                .tvsp-field input, .tvsp-field select { height:34px; font-size:13px; }
                .tvsp-footer { padding:8px; flex-direction:column; align-items:stretch; }
                .tvsp-footer .tvsp-grp { width:100%; display:grid; grid-template-columns:repeat(2,1fr); gap:6px; }
                .tvsp-footer .tvsp-btn { height:34px; justify-content:center; }
                .tvsp-hide-mob { display:none !important; }
            }
        `;
        document.head.appendChild(st);
    }

    function renderInputControl(inp, origIdx, saved) {
        const val = (saved && Object.prototype.hasOwnProperty.call(saved, inp.id))
            ? saved[inp.id]
            : ((saved && saved[origIdx] !== undefined) ? saved[origIdx] : inp.defval);
        const lbl = String(inp.name || inp.id || '');
        const attr = `data-sinp-idx="${origIdx}" data-sinp-id="${esc(inp.id)}"`;
        if (Array.isArray(inp.options) && inp.options.length) {
            const optsHtml = inp.options.map((op) => `<option value="${esc(op)}"${String(op) === String(val) ? ' selected' : ''}>${esc(op)}</option>`).join('');
            return `<label class="tvsp-field"><span title="${esc(lbl)}">${esc(lbl)}</span><select ${attr} data-sinp-type="text">${optsHtml}</select></label>`;
        }
        if (inp.type === 'text') {
            return `<label class="tvsp-field"><span title="${esc(lbl)}">${esc(lbl)}</span><input type="text" ${attr} data-sinp-type="text" value="${esc(val ?? '')}" /></label>`;
        }
        const step = inp.type === 'integer' ? '1' : 'any';
        return `<label class="tvsp-field"><span title="${esc(lbl)}">${esc(lbl)}</span><input type="number" step="${step}" ${attr} data-sinp-type="${inp.type === 'integer' ? 'integer' : 'float'}" value="${esc(val)}" /></label>`;
    }

    function renderCheckControl(inp, origIdx, saved) {
        const val = (saved && Object.prototype.hasOwnProperty.call(saved, inp.id))
            ? saved[inp.id]
            : ((saved && saved[origIdx] !== undefined) ? saved[origIdx] : inp.defval);
        const lbl = String(inp.name || inp.id || '');
        return `<label class="tvsp-chk" title="${esc(lbl)}"><input type="checkbox" data-sinp-idx="${origIdx}" data-sinp-id="${esc(inp.id)}" data-sinp-type="bool"${val ? ' checked' : ''} /><span>${esc(lbl)}</span></label>`;
    }

    function renderTopBarHtml(m) {
        const isLiveOrRep = m.runMode === 'live' || m.runMode === 'replay';
        const isReplay = m.runMode === 'replay';
        const warnStudy = (!isLiveOrRep && m.isTvOnly && !m.chartStudy)
            ? '<span class="tvsp-pill warn" title="Plot the study on chart so TradingView emits signals">⚠ Study hidden</span>' : '';
        const warnCombo = (!m.comboOk && m.boundLbl)
            ? `<button type="button" class="tvsp-pill warn" id="tv-pst-jump-bound" title="Switch chart to bound symbol &amp; timeframe">⚠ ${esc(m.boundLbl)} ↗</button>` : '';
        const sui = root.TVStrategySnapshotUI;
        const pPill = sui?.buildParityPill ? sui.buildParityPill(m.parity || null) : { label: 'Compare HL vs TV', tone: '', title: 'Compare Headless vs TV Chart ledgers' };
        // Live & Replay run strictly on plotted TV Chart signals — hide Headless cards, Compare & Delta noise!
        const tvSigCnt = Number(m.tvSignalCount || 0);
        const feedOrLedgersHtml = isLiveOrRep
            ? `<div class="tvsp-tvfeed" role="status">
                    <div class="tvsp-tvfeed-info">
                        <span class="tvsp-pill ${m.chartStudy ? 'ok' : 'warn'}">${m.chartStudy ? '● TV Study Plotted' : '⚠ Study Hidden'}</span>
                        <b>${isReplay ? 'Replay' : 'Live'} Signal Feed:</b>
                        <span>TradingView chart candles only (${tvSigCnt.toLocaleString()} signal${tvSigCnt === 1 ? '' : 's'} captured) · Headless skipped</span>
                    </div>
                    <span class="tvsp-grp">${m.chartStudy ? '<button type="button" class="tvsp-btn sm" id="tv-pst-grab-tv">⟳ Grab Chart</button>' : ''}</span>
               </div>`
            : `${root.TVStrategySnapshotSync?.renderLedgerCardsHtml ? root.TVStrategySnapshotSync.renderLedgerCardsHtml({ hlMeta: m.hlMeta || null, tvMeta: m.tvMeta || null, activeSource: m.srcMode || 'headless', curSym: m.curSym || '$', isRunning: Boolean(m.isRunning) }) : ''}${sui?.renderModifiedStripHtml ? sui.renderModifiedStripHtml(m.srcMode === 'tv_chart' ? m.tvMeta : m.hlMeta) : ''}${sui?.renderLedgerDeltaHtml ? sui.renderLedgerDeltaHtml(m.hlMeta, m.tvMeta, m.parity, m.curSym || '$') : ''}`;
        const isIncHist = m.historyPolicy === 'include_history';
        const anchorTxt = (isReplay && m.awaitingReplayCut)
            ? 'Awaiting Bar Replay cut…'
            : (m.sessionStartLabel ? (isReplay ? `Cut ${m.sessionStartLabel}` : `Since ${m.sessionStartLabel}`) : (isReplay ? 'Pick a Bar Replay cut bar' : 'Tracking from start bar'));
        const hpHint = isIncHist
            ? (isReplay ? 'Plotted TV signals ≤ cut included · scroll left adds older' : 'Plotted TV signals included · scroll left adds older')
            : 'Trade #0 at start bar · older bars warm up only';
        const sessionStripHtml = isLiveOrRep ? `
            <div class="tvsp-session${isReplay ? ' is-replay' : ''}" role="region" aria-label="Live and Replay Session Controls">
                <div class="tvsp-sess-anchor">
                    <span class="tvsp-sess-dot" aria-hidden="true"></span>
                    <span>${isReplay ? 'REPLAY' : 'LIVE'}</span>
                    <span class="tvsp-sess-sub">${esc(anchorTxt)}</span>
                </div>
                <div class="tvsp-sess-ctrl">
                    <div class="tvsp-sess-grp">
                        <span class="tvsp-sess-lbl tvsp-hide-mob">Start</span>
                        <button type="button" class="tvsp-btn sm" id="tv-pst-pick-start" title="Click any candle on chart to set ${isReplay ? 'REPLAY' : 'LIVE'} START">Pick Start</button>
                        <button type="button" class="tvsp-btn sm" id="tv-pst-reset-start" title="Move start line to now">↺ Now</button>
                    </div>
                    <div class="tvsp-sess-grp">
                        <span class="tvsp-sess-lbl tvsp-hide-mob">History</span>
                        <div class="tvsp-seg" title="${esc(hpHint)}">
                            <button type="button" data-hp="fresh" class="${!isIncHist ? 'active live' : ''}">Warmup Only</button>
                            <button type="button" data-hp="include_history" class="${isIncHist ? 'active' : ''}">+Pre-Start (TV)</button>
                        </div>
                    </div>
                </div>
            </div>` : '';
        return `
            <div class="tvsp-deck">
                <div class="tvsp-topbar">
                    <div class="tvsp-grp">
                        <span class="tvsp-lbl-inline tvsp-hide-mob">Run</span>
                        <div class="tvsp-seg" role="tablist" aria-label="Strategy Run Mode">
                            <button type="button" class="${m.runMode === 'backtest' ? 'active' : ''}" data-rm="backtest">Backtest</button>
                            <button type="button" class="live ${m.runMode === 'live' ? 'active' : ''}" data-rm="live">● Live</button>
                            <button type="button" class="replay ${m.runMode === 'replay' ? 'active' : ''}" data-rm="replay">▶ Replay</button>
                        </div>
                        <span class="tvsp-pill ok tvsp-hide-mob" title="Strategies execute strictly in Paper accounts only — real MT5/Fyers orders are blocked">Paper Only</span>
                        ${warnStudy}${warnCombo}
                    </div>
                    <div class="tvsp-grp">
                        ${m.runMode === 'replay' && !m.isReplayActive ? '<button type="button" class="tvsp-btn sm" id="tv-pst-start-replay">Open Replay</button>' : ''}
                        ${!isLiveOrRep ? `<button type="button" class="tvsp-btn sm" id="tv-pst-compare-btn" title="${esc(pPill.title)}" style="${pPill.tone === 'ok' ? 'color:var(--sp-ok);border-color:rgba(5,150,105,0.35);' : (pPill.tone === 'warn' ? 'color:var(--sp-warn);border-color:rgba(217,119,6,0.4);' : '')}">${esc(pPill.label)}</button>` : ''}
                        <button type="button" class="tvsp-btn sm" id="tv-pst-plot-toggle" title="${m.chartStudy ? 'Remove indicator from chart (keeps strategy data &amp; results running; separate from Overlay)' : 'Plot this strategy indicator on the chart'}">${m.chartStudy ? 'Unplot' : 'Plot on Chart'}</button>
                        <button type="button" class="tvsp-btn sm danger" id="tv-pst-close-test" title="${m.isTemp === false ? 'Pause or detach strategy from this saved Paper account (history kept)' : 'Detach or delete saved strategy account'}">${m.isTemp === false ? 'Detach' : 'Manage'}</button>
                    </div>
                </div>
                ${sessionStripHtml}
            </div>
            ${feedOrLedgersHtml}
        `;
    }

    function renderPanelHtml(m) {
        const bd = m.brokerDefaults || {};
        const curSym = bd.curSym || '$';
        const fmtPnl = (n) => `${n >= 0 ? (n > 0 ? '+' : '') : '−'}${curSym}${Math.abs(Number(n || 0)).toFixed(2)}`;
        const netCol = m.netProfit > 0 ? 'var(--sp-ok)' : (m.netProfit < 0 ? 'var(--sp-bad)' : 'var(--sp-fg)');
        const fields = m.scriptInputs.filter((inp) => inp.type !== 'bool');
        const checks = m.scriptInputs.filter((inp) => inp.type === 'bool');
        const paramsHtml = (fields.length || checks.length)
            ? `<div class="tvsp-pgrid-wrap">
                ${fields.length ? `<div class="tvsp-fgrid">${fields.map((inp) => renderInputControl(inp, m.allScriptInputs.indexOf(inp), m.opts.inputs)).join('')}</div>` : ''}
                ${checks.length ? `<div class="tvsp-checks">${checks.map((inp) => renderCheckControl(inp, m.allScriptInputs.indexOf(inp), m.opts.inputs)).join('')}</div>` : ''}
               </div>`
            : `<div class="tvsp-status" style="padding:8px 0;">No strategy-specific inputs exposed by this script.</div>`;
        const sizeLabel = bd.lotUnitLabel === 'qty' ? 'Order Qty' : 'Order Lots';
        const lotVal = m.opts._sizingCustom ? Number(m.opts.fixedLots || bd.defaultLots || 0.01) : Number(bd.defaultLots || m.opts.fixedLots || 0.01);
        const commVal = m.opts._sizingCustom ? Number(m.opts.commissionPerLot || 0) : Number(bd.commissionPerLot || m.opts.commissionPerLot || 0);
        const spreadVal = m.opts._sizingCustom ? Number(m.opts.spreadPips || 0) : Number(m.pinnedSpread ?? m.opts.spreadPips ?? 0);
        const liveSpreadBtn = bd.liveSpreadPips > 0 ? `<button type="button" id="tvss-use-live-spread" class="tvsp-live-chip" data-live-sp="${esc(bd.liveSpreadPips)}" title="Pin current live ask−bid spread (${esc(bd.liveSpreadPips)}p) for this backtest">Live ${esc(bd.liveSpreadPips)}p</button>` : '';
        const specSrc = String(bd.source || 'inferred');
        const specIsReal = specSrc !== 'inferred';
        const slipVal = m.opts._sizingCustom ? Number(m.opts.slippagePips || 0) : Number(bd.slippagePips || m.opts.slippagePips || 0);
        const swapVal = m.opts._sizingCustom ? Number(m.opts.swapPerLotPerDay || 0) : Number(bd.swapPerLotPerDay || m.opts.swapPerLotPerDay || 0);
        const isCon = m.curMode === 'concurrent';
        const isManSl = String(m.opts?.slMode || 'auto').toLowerCase() === 'manual';
        const isManTp = !isManSl && String(m.opts?.tpMode || 'auto').toLowerCase() === 'manual';
        const tpRrVal = Number(m.opts?.tpRr) > 0 ? Number(m.opts.tpRr) : 1;
        const slRrVal = Number(m.opts?.slRr) > 0 ? Number(m.opts.slRr) : 1;

        const hasRcb = Boolean(root.TVRangeCacheBar);
        return `
            <div class="tvsp-root${isDark() ? ' is-dark' : ''}">
                ${m.includeTopBar ? renderTopBarHtml(m) : ''}
                ${hasRcb ? '<div id="tv-rcb-mount"></div>' : ''}
                <div class="tvsp-grid">
                    <div class="tvsp-card">
                        <div class="tvsp-chdr">
                            <span class="tvsp-ctitle">${hasRcb ? 'Execution &amp; Outcomes' : 'Execution &amp; Data'}</span>
                            ${hasRcb ? '' : `<span class="tvsp-csub" title="${esc(m.spanTxt)}">${esc(m.spanTxt)}</span>`}
                        </div>
                        <div class="tvsp-pol-row">
                            <div class="tvsp-seg tvss-seg">
                                <button type="button" data-mode="sequential" class="${!isCon ? 'active' : ''}">Sequential</button>
                                <button type="button" data-mode="concurrent" class="${isCon ? 'active' : ''}">Overlapping</button>
                            </div>
                            <label class="tvsp-maxpar" id="tvss-maxpar-wrap" style="display:${isCon ? 'inline-flex' : 'none'};" title="Global max parallel chains (1–20)">
                                Max <input id="tvss-maxpar" type="number" min="1" max="20" step="1" value="${m.maxPar}" />
                            </label>
                        </div>
                        <div class="tvsp-pol-row">
                            <span class="tvsp-lbl-inline" style="flex-shrink:0;width:18px;">TP</span>
                            <div class="tvsp-seg tvss-tp-seg">
                                <button type="button" data-tpmode="auto" class="${!isManTp ? 'active' : ''}" title="Strategy code dynamically decides Take Profit">Auto</button>
                                <button type="button" data-tpmode="manual" class="${isManTp ? 'active' : ''}" title="Uses strategy SL × ratio for TP (switches SL to Auto)">Manual</button>
                            </div>
                            <label class="tvsp-maxpar" id="tvss-tp-rr-wrap" style="display:${isManTp ? 'inline-flex' : 'none'};" title="TP = entry ± |entry − SL| × ratio (e.g. 0.05, 0.5, 1, 2, 3)">
                                1:<input id="tvss-tp-rr" type="number" min="0.01" max="50" step="any" value="${esc(tpRrVal)}" style="width:52px;" />
                            </label>
                        </div>
                        <div class="tvsp-pol-row">
                            <span class="tvsp-lbl-inline" style="flex-shrink:0;width:18px;">SL</span>
                            <div class="tvsp-seg tvss-sl-seg">
                                <button type="button" data-slmode="auto" class="${!isManSl ? 'active' : ''}" title="Strategy code dynamically decides Stop Loss">Auto</button>
                                <button type="button" data-slmode="manual" class="${isManSl ? 'active' : ''}" title="Uses strategy TP ÷ ratio for SL (switches TP to Auto)">Manual</button>
                            </div>
                            <label class="tvsp-maxpar" id="tvss-sl-rr-wrap" style="display:${isManSl ? 'inline-flex' : 'none'};" title="SL = entry ∓ |TP − entry| ÷ ratio (e.g. 0.5, 1, 2, 3)">
                                1:<input id="tvss-sl-rr" type="number" min="0.01" max="50" step="any" value="${esc(slRrVal)}" style="width:52px;" />
                            </label>
                        </div>
                        ${hasRcb ? '' : `<div class="tvsp-ranges">
                            ${m.rangeBtnsHtml}
                            <label class="tvsp-tf-lbl">TF <select id="tvss-tf-sel" title="Strategy timeframe">${m.tfOptsHtml}</select></label>
                            ${m.actionBtnsHtml}
                        </div>`}
                        <div class="tvsp-kpis">
                            <div class="tvsp-kpi"><div class="kl">${m.isLiveOrRep ? 'Live' : 'Chains'}</div><div class="kv">${m.chainsKpi}</div></div>
                            <div class="tvsp-kpi"><div class="kl">Win Rate</div><div class="kv">${m.wr}</div></div>
                            <div class="tvsp-kpi"><div class="kl">PF</div><div class="kv">${m.pf}</div></div>
                            <div class="tvsp-kpi"><div class="kl">Net P&amp;L</div><div class="kv" style="color:${netCol};">${m.hasSim ? esc(fmtPnl(m.netProfit)) : '—'}</div></div>
                        </div>
                        <div class="tvsp-legend"><span title="Unified native TradingView markers across every strategy" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(m.legendTxt)}</span>${m.warmupBadge ? `<span class="tvsp-warm ${esc(m.warmupBadge.level || 'idle')}" id="tvss-warmup-pill" title="${esc(m.warmupBadge.tooltip || '')}">${esc(m.warmupBadge.shortText)}</span>` : ''}</div>
                    </div>

                    <div class="tvsp-card">
                        <div class="tvsp-chdr">
                            <span class="tvsp-ctitle">Broker &amp; Position Sizing</span>
                            <button type="button" id="tvss-broker-defaults" class="tvsp-rbtn accent" title="Fill exact broker-native lot size, step, commission &amp; spread">Broker Defaults</button>
                        </div>
                        <div class="tvsp-pill spec" title="Resolved from active broker symbol specification"><span>${esc(bd.summaryText || 'Inferred defaults')}</span><span class="tvsp-spec-src ${specIsReal ? 'ok' : 'warn'}">${esc(specSrc)}</span></div>
                        <div class="tvsp-fgrid">
                            <label class="tvsp-field"><span>Initial Capital (${esc(curSym)})</span><input id="tvss-cap" type="number" min="10" step="100" value="${Number(m.opts.initialCapital || 100000)}" /></label>
                            <label class="tvsp-field"><span>${esc(sizeLabel)} (min ${esc(bd.minLot || 0.01)})</span><input id="tvss-lots" type="number" min="${esc(bd.minLot || 0.0001)}" step="${esc(bd.lotStep || 0.01)}" value="${esc(lotVal)}" /></label>
                            <label class="tvsp-field"><span>Comm / Lot (${esc(curSym)})</span><input id="tvss-comm" type="number" min="0" step="0.5" value="${esc(commVal)}" /></label>
                            <label class="tvsp-field"><span class="tvsp-lbl-flex"><span>Spread (p)</span>${liveSpreadBtn}</span><input id="tvss-spread" type="number" min="0" step="0.1" value="${esc(spreadVal)}" /></label>
                            <label class="tvsp-field"><span title="Adverse slippage applied on BOTH entry &amp; exit (e.g. 70p on XAUUSD = +0.70 Buy, -0.70 Sell)">Slippage / Side (p)</span><input id="tvss-slip" type="number" min="0" step="0.5" value="${esc(slipVal)}" /></label>
                            <label class="tvsp-field"><span title="Avg overnight swap per 1.00 lot/day (e.g. $1 per 0.01 lot/day = 100 here; negative = credit)">Swap / Lot / Day (${esc(curSym)})</span><input id="tvss-swap" type="number" step="1" value="${esc(swapVal)}" /></label>
                        </div>
                        <div class="tvsp-checks" style="margin-top:6px;padding-top:6px;border-top:1px dashed var(--sp-bd);">
                            <label class="tvsp-chk" title="Add selected fees to TP distance so TP exits net full profit after fees (re-evaluates real OHLC candles)"><input id="tvss-cover-fees" type="checkbox"${m.opts.coverFeesInTp ? ' checked' : ''} /><span><b>Cover Fees in TP</b></span></label>
                            <span id="tvss-cov-subs" style="display:${m.opts.coverFeesInTp ? 'inline-flex' : 'none'};flex-wrap:wrap;gap:4px 8px;">
                                <label class="tvsp-chk"><input id="tvss-cov-spread" type="checkbox"${m.opts.coverSpread !== false ? ' checked' : ''} /><span>Spread</span></label>
                                <label class="tvsp-chk"><input id="tvss-cov-slip" type="checkbox"${m.opts.coverSlippage !== false ? ' checked' : ''} /><span>Slip/Gap</span></label>
                                <label class="tvsp-chk"><input id="tvss-cov-comm" type="checkbox"${m.opts.coverCommission !== false ? ' checked' : ''} /><span>Comm</span></label>
                                <label class="tvsp-chk"><input id="tvss-cov-swap" type="checkbox"${m.opts.coverSwap !== false ? ' checked' : ''} /><span>Swap</span></label>
                                <label class="tvsp-chk"><input id="tvss-cov-be" type="checkbox"${m.opts.coverBeTp !== false ? ' checked' : ''} /><span>BE TP</span></label>
                            </span>
                        </div>
                    </div>

                    <div class="tvsp-card">
                        <div class="tvsp-chdr">
                            <span class="tvsp-ctitle">Strategy Parameters</span>
                            <button type="button" id="tvss-lock" class="tvsp-rbtn${m.locked ? ' accent' : ''}" title="Lock strategy to this symbol/TF or follow active chart">${m.lockLabel}</button>
                        </div>
                        ${paramsHtml}
                    </div>
                </div>
                <div class="tvsp-footer">
                    <span class="tvsp-status" id="tvss-status">${esc(m.statusText || 'Sizing changes recalculate instantly · Parameter edits rerun bars.')}</span>
                    <div class="tvsp-grp">
                        <button type="button" id="tvss-reset" class="tvsp-btn">Reset Defaults</button>
                        ${m.isTemp && !m.isPersistent ? '<button type="button" id="tvss-save-paper" class="tvsp-btn">+ Save to Paper</button>' : ''}
                        <button type="button" id="tvss-apply" class="tvsp-btn primary">Apply Sizing</button>
                    </div>
                </div>
            </div>
        `;
    }

    const PROG_ID = 'tvsp-prog-bar';
    let _prog = { pct: 0, label: '', busy: false, done: false, error: false, startedAt: 0, elapsedMs: 0 };
    let _progHideTid = null, _progTickTid = null;

    function fmtElapsed(ms) { return `${(Math.max(0, Number(ms) || 0) / 1000).toFixed(1)}s`; }
    function ensureProgressMount(slot) {
        if (typeof document === 'undefined') return null;
        const host = slot || document.getElementById('tv-dock-slot-paper');
        if (!host) return null;
        let el = host.querySelector(`#${PROG_ID}`);
        const dups = typeof host.querySelectorAll === 'function' ? host.querySelectorAll(`#${PROG_ID}`) : null;
        if (dups && dups.length > 1) { for (let i = 1; i < dups.length; i++) dups[i]?.remove?.(); }
        if (!el) {
            injectStyles();
            el = document.createElement('div');
            el.id = PROG_ID;
            el.className = 'tvsp-prog';
            el.setAttribute('role', 'status');
            el.setAttribute('aria-live', 'polite');
            el.innerHTML = '<span class="tvsp-prog-spin"></span><span class="tvsp-prog-lbl"></span><div class="tvsp-prog-track"><div class="tvsp-prog-fill"></div></div><span class="tvsp-prog-meta"></span>';
            const anchor = host.querySelector('#tv-pst-pane') || host.querySelector('.tv-bp-body');
            if (anchor && anchor.parentElement) anchor.parentElement.insertBefore(el, anchor);
            else host.appendChild(el);
        }
        paintProgressEl(el);
        return el;
    }
    const DOCK_PROG_ID = 'tvsp-dock-prog';
    function cleanProgTitle(raw, busy) {
        const s = String(raw || '')
            .replace(/\s*[—–]\s*.*$/, '')
            .replace(/^\d+\/\d+\s+/, '')
            .replace(/\s*\(\d+%\).*$/, '')
            .replace(/…+$/, '')
            .replace(/\.{3,}$/, '')
            .replace(/^✓\s*/, '')
            .trim();
        if (!s) return busy ? 'Running' : 'Done';
        return s.length > 26 ? `${s.slice(0, 25)}…` : s;
    }
    function paintClosedDockProgress(show, pct, ms) {
        if (typeof document === 'undefined' || !document.body) return;
        const dockOpen = Boolean(root.TVBottomDock?.isOpen);
        let el = document.getElementById(DOCK_PROG_ID);
        if (!show || dockOpen) {
            if (el && el.style.display !== 'none') el.style.display = 'none';
            return;
        }
        injectStyles();
        const slot = document.getElementById('tv-dock-status-slot');
        const inlineInDock = Boolean(slot);
        if (!el) {
            el = document.createElement('button');
            el.type = 'button';
            el.id = DOCK_PROG_ID;
            el.innerHTML = '<span class="tvsp-dp-ind"></span><span class="tvsp-dp-txt"></span><span class="tvsp-dp-meta"></span>';
            el.onclick = () => { try { root.TVBottomDock?.openTab?.('paper'); root.TVPaperStrategyTabs?.openSubTab?.('strategy'); } catch (_) {} };
        }
        if (inlineInDock) {
            if (el.parentElement !== slot) slot.insertBefore(el, slot.firstChild);
            el.style.cssText = 'position:relative;pointer-events:auto;display:inline-flex;align-items:center;gap:5px;height:22px;max-width:210px;padding:0 8px;border-radius:5px;border:1px solid;font:600 10.5px/1 -apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;cursor:pointer;flex-shrink:1;min-width:0;white-space:nowrap;box-sizing:border-box;overflow:hidden;';
        } else {
            if (el.parentElement !== document.body) document.body.appendChild(el);
            el.style.cssText = 'position:fixed;top:50px;right:12px;z-index:2147482000;display:inline-flex;align-items:center;gap:6px;height:26px;max-width:min(280px,calc(100vw - 24px));padding:0 10px;border-radius:999px;border:1px solid;font:600 11px/1 -apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;box-shadow:0 4px 14px rgba(15,23,42,.16);backdrop-filter:blur(8px);cursor:pointer;box-sizing:border-box;overflow:hidden;';
        }
        const dark = isDark();
        const isWarn = /deep history|modified|offline/i.test(_prog.label || '');
        const bg = _prog.error ? (dark ? 'rgba(220,38,38,0.18)' : 'rgba(220,38,38,0.09)')
            : (isWarn ? (dark ? 'rgba(217,119,6,0.18)' : 'rgba(217,119,6,0.1)')
            : (_prog.done ? (dark ? 'rgba(5,150,105,0.18)' : 'rgba(5,150,105,0.09)')
            : (dark ? 'rgba(37,99,235,0.18)' : 'rgba(37,99,235,0.09)')));
        const fg = _prog.error ? (dark ? '#fca5a5' : '#b91c1c')
            : (isWarn ? (dark ? '#fcd34d' : '#b45309')
            : (_prog.done ? (dark ? '#6ee7b7' : '#047857')
            : (dark ? '#93c5fd' : '#1d4ed8')));
        const bd = _prog.error ? 'rgba(220,38,38,0.38)' : (isWarn ? 'rgba(217,119,6,0.38)' : (_prog.done ? 'rgba(5,150,105,0.36)' : 'rgba(37,99,235,0.34)'));
        el.style.background = bg; el.style.color = fg; el.style.borderColor = bd;
        el.title = (_prog.label || 'Strategy progress') + ' — Click to open Strategy tab';
        const ind = el.querySelector('.tvsp-dp-ind');
        if (ind) {
            ind.style.cssText = _prog.busy
                ? 'width:9px;height:9px;border:1.6px solid currentColor;border-top-color:transparent;border-radius:50%;animation:tvsp-spin .7s linear infinite;flex-shrink:0;display:inline-block;'
                : 'width:6px;height:6px;border-radius:50%;background:currentColor;flex-shrink:0;display:inline-block;';
        }
        const txt = el.querySelector('.tvsp-dp-txt');
        if (txt) { txt.style.cssText = 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;'; setTxt(txt, cleanProgTitle(_prog.label, _prog.busy)); }
        const meta = el.querySelector('.tvsp-dp-meta');
        if (meta) { meta.style.cssText = 'font:700 10px/1 ui-monospace,SFMono-Regular,Menlo,monospace;opacity:.8;white-space:nowrap;font-variant-numeric:tabular-nums;flex-shrink:0;'; setTxt(meta, _prog.busy ? `${pct}%` : fmtElapsed(ms)); }
    }
    function setTxt(node, val) { if (node && node.textContent !== val) node.textContent = val; }
    function paintProgressEl(el) {
        const show = _prog.busy || _prog.done || _prog.error;
        const pct = Math.max(0, Math.min(100, Math.round(_prog.pct || 0)));
        const ms = _prog.busy && _prog.startedAt ? (Date.now() - _prog.startedAt) : _prog.elapsedMs;
        paintClosedDockProgress(show, pct, ms);
        if (!el) return;
        const wantDisp = show ? 'flex' : 'none';
        if (el.style.display !== wantDisp) el.style.display = wantDisp;
        const d = isDark(); if (el.classList.contains('is-dark') !== d) el.classList.toggle('is-dark', d);
        const dn = Boolean(_prog.done); if (el.classList.contains('is-done') !== dn) el.classList.toggle('is-done', dn);
        const er = Boolean(_prog.error); if (el.classList.contains('is-err') !== er) el.classList.toggle('is-err', er);
        const applyBtn = document.getElementById('tvss-apply');
        if (!show) {
            if (applyBtn) { if (applyBtn.disabled) applyBtn.disabled = false; setTxt(applyBtn, 'Apply & Re-run'); }
            return;
        }
        const lbl = el.querySelector('.tvsp-prog-lbl');
        const fill = el.querySelector('.tvsp-prog-fill');
        const meta = el.querySelector('.tvsp-prog-meta');
        setTxt(lbl, _prog.label || (_prog.busy ? 'Running headless backtest…' : ''));
        const w = `${_prog.error ? 100 : pct}%`;
        if (fill && fill.style.width !== w) fill.style.width = w;
        setTxt(meta, _prog.error ? fmtElapsed(ms) : `${pct}% · ${fmtElapsed(ms)}`);
        const stEl = document.getElementById('tvss-status');
        if (stEl) {
            if (_prog.busy) setTxt(stEl, 'Running backtest — progress shown above · Zero broker orders.');
            else if (_prog.error) setTxt(stEl, `${_prog.label || 'Backtest error'} (${fmtElapsed(ms)})`);
            else if (_prog.done) setTxt(stEl, `Completed in ${fmtElapsed(ms)} · Zero broker orders.`);
        }
        if (applyBtn) {
            if (applyBtn.disabled !== _prog.busy) applyBtn.disabled = _prog.busy;
            setTxt(applyBtn, _prog.busy ? `Running ${pct}%…` : 'Apply & Re-run');
        }
    }
    function syncProgress(pct, label, meta = null) {
        if (_progHideTid) { clearTimeout(_progHideTid); _progHideTid = null; }
        const m = meta && typeof meta === 'object' ? meta : {};
        const pNum = Math.max(0, Math.min(100, Number(pct) || 0));
        const isDone = Boolean(m.done || (pNum >= 100 && !m.error));
        const isErr = Boolean(m.error);
        const isBusy = Boolean(!isDone && !isErr && (m.busy || pNum > 0));
        if (isBusy) {
            if (!_prog.busy || !_prog.startedAt) _prog.startedAt = Date.now();
            _prog = { pct: pNum, label: label || _prog.label || 'Running headless backtest…', busy: true, done: false, error: false, startedAt: _prog.startedAt, elapsedMs: Date.now() - _prog.startedAt };
            if (!_progTickTid && typeof setInterval === 'function') {
                _progTickTid = setInterval(() => {
                    if (!_prog.busy) { clearInterval(_progTickTid); _progTickTid = null; return; }
                    paintProgressEl(ensureProgressMount());
                }, 250);
            }
        } else {
            if (_progTickTid) { clearInterval(_progTickTid); _progTickTid = null; }
            const elap = _prog.startedAt ? (Date.now() - _prog.startedAt) : _prog.elapsedMs;
            _prog = { pct: isDone ? 100 : pNum, label: label || '', busy: false, done: isDone, error: isErr, startedAt: 0, elapsedMs: elap };
            if ((isDone || isErr) && typeof setTimeout === 'function') {
                _progHideTid = setTimeout(() => { _progHideTid = null; _prog = { pct: 0, label: '', busy: false, done: false, error: false, startedAt: 0, elapsedMs: 0 }; paintProgressEl(ensureProgressMount()); }, isErr ? 4500 : 2800);
            }
        }
        paintProgressEl(ensureProgressMount());
        return { ..._prog };
    }

    const api = { injectStyles, isDark, renderTopBarHtml, renderPanelHtml, syncProgress, ensureProgressMount, getProgressState: () => ({ ..._prog }) };
    if (root) root.TVStrategyPanelUI = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
