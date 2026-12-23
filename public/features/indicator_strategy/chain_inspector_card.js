/**
 * Sleek Bottom-Strip Trade Chain Inspector (`window.TVChainInspectorCard`)
 * ------------------------------------------------------------------------
 * Replaced the bulky top-right box (which covered candles & SL labels) with a
 * compact **single-row glassmorphic strip** docked cleanly right ABOVE the bottom
 * `C1..C5` rails (`bottom: <railH + 30>px`), leaving candles, indicator legends,
 * and price scale 100% unobstructed. Clicking `Legs ▾` expands multi-leg details.
 */
(function (root) {
    'use strict';

    const HUD_ID = 'tv-chain-hud';
    const CARD_ID = 'tv-chain-card';
    const XHAIR_ID = 'tv-chain-xhair-chip';
    const CSS_ID = 'tv-chain-card-css';
    let _lastCardSig = '';
    let _lastXhSig = '';
    let _legsOpen = false;
    let _handlers = { onUnpin: null, onStep: null, onPickXhair: null, onPickCluster: null };

    const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

    function ensureStyles() {
        if (typeof document === 'undefined' || document.getElementById(CSS_ID)) return;
        const st = document.createElement('style');
        st.id = CSS_ID;
        st.textContent = `
            #${HUD_ID}{position:absolute;right:74px;bottom:70px;z-index:32;display:inline-flex;align-items:center;gap:3px;padding:1px;border-radius:999px;pointer-events:auto;box-sizing:border-box;backdrop-filter:blur(6px);box-shadow:0 1px 4px rgba(15,23,42,.16);border:1px solid rgba(148,163,184,0.38);background:rgba(255,255,255,0.92);}
            #${HUD_ID}.is-dark{background:rgba(19,23,34,0.88);border-color:rgba(148,163,184,0.28);box-shadow:0 2px 8px rgba(0,0,0,.42);}
            #${HUD_ID} > *{pointer-events:auto;}
            #${CARD_ID}{position:absolute;left:60px;right:76px;bottom:142px;z-index:40;width:fit-content;max-width:calc(100% - 144px);box-sizing:border-box;border-radius:9px;border:1px solid rgba(15,23,42,0.14);background:rgba(255,255,255,0.96);color:#0f172a;box-shadow:0 6px 20px rgba(15,23,42,0.14);backdrop-filter:blur(10px);font:10.5px/1.25 -apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;padding:4px 9px;pointer-events:none;}
            #${CARD_ID}.is-pin,#${CARD_ID}.is-ovl{pointer-events:auto;}
            #${CARD_ID}.is-pin{border-color:rgba(37,99,235,0.45);}
            #${CARD_ID}.is-dark{background:rgba(22,27,38,0.94);color:#e2e8f0;border-color:rgba(255,255,255,0.14);box-shadow:0 8px 24px rgba(0,0,0,0.45);}
            #${CARD_ID} .cc-row{display:flex;align-items:center;flex-wrap:wrap;gap:5px 8px;}
            #${CARD_ID} .cc-grp{display:inline-flex;align-items:center;gap:4px;white-space:nowrap;font-variant-numeric:tabular-nums;}
            #${CARD_ID} .cc-sep{opacity:.25;}
            #${CARD_ID} .cc-dot{width:7px;height:7px;border-radius:50%;flex-shrink:0;}
            #${CARD_ID} .cc-tag{font-size:9px;font-weight:800;padding:1.5px 5px;border-radius:4px;letter-spacing:.02em;white-space:nowrap;}
            #${CARD_ID} .cc-btn{height:20px;min-width:20px;padding:0 5px;border-radius:5px;border:1px solid rgba(148,163,184,0.4);background:transparent;color:inherit;font-size:9.5px;font-weight:700;cursor:pointer;line-height:1;}
            #${CARD_ID} .cc-btn:hover{background:rgba(148,163,184,0.18);}
            #${CARD_ID} .cc-acts{margin-left:auto;display:inline-flex;align-items:center;gap:3px;}
            #${CARD_ID} .cc-legs{display:flex;flex-direction:column;gap:2px;margin-top:5px;padding-top:5px;border-top:1px solid rgba(148,163,184,0.22);max-height:110px;overflow-y:auto;}
            #${CARD_ID} .cc-pt{display:flex;align-items:center;flex-wrap:wrap;gap:4px 6px;margin-bottom:3px;padding:2.5px 6px;border-radius:5px;font-size:10px;background:rgba(59,130,246,0.10);border-left:2.5px solid #3b82f6;font-variant-numeric:tabular-nums;}
            #${CARD_ID} .cc-ovl{display:inline-flex;align-items:center;gap:3px;padding:1px 5px;border-radius:4px;border:1px solid rgba(148,163,184,0.38);background:transparent;color:inherit;font-size:9px;font-weight:700;cursor:pointer;line-height:1.25;}
            #${CARD_ID} .cc-ovl.is-on{background:#4f46e5;border-color:#4f46e5;color:#fff;}
            #${CARD_ID} .cc-leg{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:10px;font-variant-numeric:tabular-nums;}
            #${XHAIR_ID}{display:none;align-items:center;justify-content:center;min-width:16px;height:16px;padding:0 4px;border-radius:999px;border:0;font:700 9.5px/1 -apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;cursor:pointer;background:#2563eb;color:#fff;white-space:nowrap;font-variant-numeric:tabular-nums;}
            #${XHAIR_ID}.is-dark{background:#3b82f6;color:#fff;}
            @media (max-width:640px){
                #${HUD_ID}{right:58px;bottom:68px;}
                #${CARD_ID}{left:6px;right:60px;width:auto;max-width:calc(100% - 74px);padding:3px 7px;font-size:9.5px;}
                #${CARD_ID} .cc-row{flex-wrap:nowrap;overflow-x:auto;-webkit-overflow-scrolling:touch;scrollbar-width:none;gap:5px;}
                #${CARD_ID} .cc-row::-webkit-scrollbar{display:none;}
                #${CARD_ID} .cc-acts{flex-shrink:0;}
            }
        `;
        document.head.appendChild(st);
    }

    function getHost() {
        if (typeof document === 'undefined') return null;
        const h = document.getElementById('tv_chart_container') || document.body;
        if (h && h !== document.body && typeof getComputedStyle === 'function' && getComputedStyle(h).position === 'static') {
            h.style.position = 'relative';
        }
        return h;
    }

    function ensureHud() {
        const host = getHost();
        if (!host || typeof document === 'undefined') return null;
        ensureStyles();
        let hud = document.getElementById(HUD_ID);
        if (!hud) {
            hud = document.createElement('div');
            hud.id = HUD_ID;
            host.appendChild(hud);
        }
        return hud;
    }

    function positionHud(opts = {}) {
        if (typeof document === 'undefined') return;
        const hud = document.getElementById(HUD_ID);
        if (!hud) return;
        if (opts.visible === false) { hud.style.display = 'none'; return; }
        hud.style.display = 'inline-flex';
        hud.classList.toggle('is-dark', Boolean(opts.isDark));
        if (Number.isFinite(Number(opts.right))) hud.style.right = `${Math.max(4, Math.round(Number(opts.right)))}px`;
        if (Number.isFinite(Number(opts.bottom))) hud.style.bottom = `${Math.max(28, Math.round(Number(opts.bottom)))}px`;
    }

    function badgeStyle(kind, isDark) {
        if (kind === 'BUY') return isDark ? 'background:rgba(16,185,129,0.25);color:#34d399;' : 'background:#059669;color:#fff;';
        if (kind === 'SELL') return isDark ? 'background:rgba(239,68,68,0.25);color:#f87171;' : 'background:#dc2626;color:#fff;';
        if (kind === 'TP') return isDark ? 'background:rgba(16,185,129,0.2);color:#34d399;' : 'background:rgba(5,150,105,0.13);color:#047857;';
        if (kind === 'SL') return isDark ? 'background:rgba(239,68,68,0.2);color:#f87171;' : 'background:rgba(220,38,38,0.13);color:#b91c1c;';
        if (kind === 'BE' || kind === 'WAIT') return isDark ? 'background:rgba(245,158,11,0.22);color:#fbbf24;' : 'background:rgba(217,119,6,0.16);color:#92400e;';
        if (kind === 'OPEN') return isDark ? 'background:rgba(59,130,246,0.22);color:#60a5fa;' : 'background:rgba(37,99,235,0.14);color:#1d4ed8;';
        return isDark ? 'background:rgba(148,163,184,0.18);color:#cbd5e1;' : 'background:rgba(100,116,139,0.13);color:#475569;';
    }

    function bindHandlers(h) {
        if (h && typeof h === 'object') _handlers = { ..._handlers, ...h };
    }

    function renderCard(model, opts = {}) {
        if (typeof document === 'undefined') return;
        let el = document.getElementById(CARD_ID);
        if (!model) {
            if (el && el.style.display !== 'none') el.style.display = 'none';
            _lastCardSig = '';
            return;
        }
        ensureStyles();
        const host = getHost();
        if (!host) return;
        const pinned = Boolean(opts.pinned);
        const isDark = Boolean(opts.isDark);
        const idxPos = Number(opts.cycleIndex || 0);
        const cycleCount = Number(opts.cycleCount || 0);
        const railH = Math.max(24, Number(opts.railH || 66));
        const paneBottom = Number.isFinite(Number(opts.paneBottom)) ? Math.max(28, Number(opts.paneBottom)) : 68;
        const paneLeft = Number.isFinite(Number(opts.paneLeft)) ? Math.max(6, Number(opts.paneLeft)) : 60;
        const bottomPx = paneBottom + railH + 8; // sits cleanly above BOTH time axis/range bar AND C1..C5 rails
        const sp = model.selectedPoint;
        const clusterItems = Array.isArray(opts.clusterItems) ? opts.clusterItems : [];
        const clusterIdx = Number(opts.clusterIdx || 0);
        const clusterSig = clusterItems.length > 1 ? `${clusterIdx}/${clusterItems.length}:${clusterItems.map((c) => `${c.chKey}@${c.ptIdx}`).join(',')}` : '';
        const sig = `${isDark ? 1 : 0}|${pinned ? 1 : 0}|${_legsOpen ? 1 : 0}|${bottomPx}|${paneLeft}|${idxPos}/${cycleCount}|${model.key}|${sp ? sp.idx : -1}|${clusterSig}|${model.pnlTxt}|${model.tradePnlTxt || ''}|${model.feesTxt || ''}|${model.beHitTxt || ''}|${model.legCount}|${model.outcome}|${model.beMoved ? 1 : 0}|${model.rrTxt || ''}|${model.slDistTxt || ''}|${model.tpDistTxt || ''}`;
        if (!el) {
            el = document.createElement('div');
            el.id = CARD_ID;
            el.addEventListener('pointerenter', () => { if (_handlers.onCardEnter) _handlers.onCardEnter(); });
            el.addEventListener('click', (e) => {
                const btn = e.target?.closest?.('[data-cc-act]');
                if (!btn) return;
                e.stopPropagation();
                const act = btn.getAttribute('data-cc-act');
                if (act === 'close' && _handlers.onUnpin) { _legsOpen = false; _handlers.onUnpin(); }
                else if (act === 'prev' && _handlers.onStep) _handlers.onStep(-1);
                else if (act === 'next' && _handlers.onStep) _handlers.onStep(1);
                else if (act === 'pick' && _handlers.onPickCluster) _handlers.onPickCluster(Number(btn.getAttribute('data-cc-idx') || 0));
                else if (act === 'legs') { _legsOpen = !_legsOpen; _lastCardSig = ''; renderCard(model, opts); }
            });
            host.appendChild(el);
        }
        if (sig === _lastCardSig && el.style.display === 'block') return;
        _lastCardSig = sig;
        el.className = `${isDark ? 'is-dark' : ''}${pinned ? ' is-pin' : ''}${clusterItems.length > 1 ? ' is-ovl' : ''}`.trim();
        el.style.bottom = `${bottomPx}px`;
        el.style.left = `${paneLeft}px`;
        const sideWord = model.dir === 'SHORT' ? 'SELL' : 'BUY';
        const pCol = model.pnlNum >= 0 ? (isDark ? '#34d399' : '#047857') : (isDark ? '#f87171' : '#b91c1c');
        const showLegs = pinned && _legsOpen && model.legs.length;
        el.innerHTML = `
            ${clusterItems.length > 1 ? `<div class="cc-pt" style="border-left-color:#4f46e5;background:${isDark ? 'rgba(79,70,229,0.16)' : 'rgba(79,70,229,0.08)'};"><b style="color:${isDark ? '#a5b4fc' : '#4338ca'};">${clusterItems.length} overlapping</b>${clusterItems.slice(0, 8).map((it, i) => `<button type="button" class="cc-ovl${i === clusterIdx ? ' is-on' : ''}" data-cc-act="pick" data-cc-idx="${i}" title="${esc(it.title || it.label)}"${i !== clusterIdx && it.color ? ` style="border-color:${esc(it.color)}66;"` : ''}><span${i !== clusterIdx && it.color ? ` style="color:${esc(it.color)};"` : ''}>${esc(it.glyph)}</span> ${esc(it.label)}</button>`).join('')}${clusterItems.length > 8 ? `<span style="opacity:.65;">+${clusterItems.length - 8}</span>` : ''}</div>` : ''}
            ${sp ? `<div class="cc-pt" style="border-left-color:${esc(sp.color)};background:${isDark ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.04)'};"><b style="color:${esc(sp.color)};">${esc(sp.glyph)} ${esc(sp.title)}</b>${sp.priceTxt ? `<span>@ <b>${esc(sp.priceTxt)}</b></span>` : ''}<span style="opacity:.68;">${esc(sp.timeTxt)}</span><span class="cc-sep">—</span><span>${esc(sp.role)}</span></div>` : ''}
            <div class="cc-row">
                <span class="cc-grp">
                    <span class="cc-dot" style="background:${esc(model.color)};"></span>
                    <span class="cc-tag" style="${badgeStyle(sideWord, isDark)}">${sideWord}</span>
                    <span class="cc-tag" style="${badgeStyle(model.outcome, isDark)}">${esc(model.statusShort || model.outcome)}</span>
                    <b style="color:${pCol};" title="Net P&L after fees">${esc(model.pnlTxt)}</b>
                    <span style="opacity:.72;">(${esc(model.retTxt)})</span>
                </span>
                <span class="cc-sep">|</span>
                <span class="cc-grp" style="font-size:9.5px;">Trade <b style="color:${(model.tradePnlNum ?? model.pnlNum) >= 0 ? (isDark ? '#34d399' : '#047857') : (isDark ? '#f87171' : '#b91c1c')};">${esc(model.tradePnlTxt || model.pnlTxt)}</b> · Fees <b style="color:${model.hasFees ? (isDark ? '#fbbf24' : '#b45309') : 'inherit'};">${esc(model.feesTxt || '$0.00')}</b></span>
                <span class="cc-sep">|</span>
                <span class="cc-grp"><b>${esc(model.id)}</b></span>
                <span class="cc-sep">|</span>
                <span class="cc-grp">SL <b style="color:${isDark ? '#f87171' : '#dc2626'};">${esc(model.slTxt)}</b>${model.slDistTxt ? ` <span style="opacity:.72;">(${esc(model.slDistTxt)} · ${esc(model.slPctTxt)})</span>` : ''}</span>
                <span class="cc-grp">${model.beMoved ? 'TP→BE' : 'TP'} <b style="color:${model.beMoved ? '#d97706' : (isDark ? '#34d399' : '#059669')};">${esc(model.tpTxt)}</b>${model.tpDistTxt && !model.beMoved ? ` <span style="opacity:.72;">(${esc(model.tpDistTxt)} · ${esc(model.tpPctTxt)})</span>` : ''}${model.beMoved && model.origTpTxt ? ` <span style="opacity:.6;">(was ${esc(model.origTpTxt)}${model.origTpDistTxt ? ` ${esc(model.origTpDistTxt)}` : ''})</span>` : ''}</span>
                ${model.rrTxt ? `<span class="cc-tag" style="${badgeStyle(model.beMoved ? 'BE' : 'OPEN', isDark)}">R:R ${esc(model.rrTxt)}${model.origRrTxt ? ` (was ${esc(model.origRrTxt)})` : ''}</span>` : ''}
                ${model.beTrigTxt ? `<span class="cc-grp" style="color:${model.beMoved ? (isDark ? '#fbbf24' : '#b45309') : (isDark ? '#fbbf24' : '#b45309')};">${model.beMoved ? '✓ BE hit' : 'BE@'} <b>${esc(model.beTrigTxt)}</b>${model.beHitTxt ? ` <span style="opacity:.8;">@ ${esc(model.beHitTxt)}</span>` : ''}</span>` : ''}
                <span class="cc-sep">|</span>
                <span class="cc-grp" style="opacity:.82;">${model.legCount}L · ${esc(model.durTxt)} · ${esc(model.startTxt)} → ${esc(model.endTxt)}</span>
                <span class="cc-acts">
                    ${pinned ? `<button type="button" class="cc-btn" data-cc-act="legs" title="Toggle fee & leg breakdown">Fees &amp; Legs ${_legsOpen ? '▴' : '▾'}</button>` : ''}
                    ${pinned && cycleCount > 1 ? `<button type="button" class="cc-btn" data-cc-act="prev">◀</button><span style="font-size:9px;opacity:.7;">${idxPos + 1}/${cycleCount}</span><button type="button" class="cc-btn" data-cc-act="next">▶</button>` : ''}
                    ${pinned ? `<button type="button" class="cc-btn" data-cc-act="close" title="Unpin (Esc)">✕</button>` : `<span style="font-size:9px;opacity:.55;">Click to lock</span>`}
                </span>
            </div>
            ${showLegs ? `<div class="cc-legs">
                <div class="cc-leg" style="padding-bottom:3px;border-bottom:1px dashed rgba(148,163,184,0.28);flex-wrap:wrap;gap:6px 12px;">
                    <span>Trade (Gross): <b>${esc(model.tradePnlTxt || model.pnlTxt)}</b></span>
                    <span>Spread: <b>${esc(model.spreadTxt || '$0.00')}</b></span>
                    <span>Slippage: <b>${esc(model.slippageTxt || '$0.00')}</b></span>
                    <span>Comm: <b>${esc(model.commTxt || '$0.00')}</b></span>
                    <span>Swap${model.swapNights ? ` (${model.swapNights}n)` : ''}: <b>${esc(model.swapTxt || '$0.00')}</b></span>
                    <span>Total Fees: <b style="color:${model.hasFees ? '#d97706' : 'inherit'};">${esc(model.feesTxt || '$0.00')}</b></span>
                    <span>Net: <b style="color:${pCol};">${esc(model.pnlTxt)}</b></span>
                </div>
                ${model.beSplitTxt || model.beHitTxt ? `<div class="cc-leg" style="opacity:.82;"><span>${model.beSplitTxt ? `BE trigger split @ <b>${esc(model.beSplitTxt)}</b>` : ''}${model.beSplitTxt && model.beHitTxt ? ' · ' : ''}${model.beHitTxt ? `BE armed @ <b>${esc(model.beHitTxt)}</b> → exited @ <b>${esc(model.endTxt)}</b>` : ''}</span></div>` : ''}
                ${model.legs.map((lg) => {
                const lc = lg.pnlNum >= 0 ? (isDark ? '#34d399' : '#047857') : (isDark ? '#f87171' : '#b91c1c');
                return `<div class="cc-leg"><span><b>E${lg.n}</b> ${esc(lg.ep)} → ${esc(lg.xp)} · <span style="opacity:.72;">${esc(lg.tag)}</span></span><b style="color:${lc};">${esc(lg.pnlTxt)}</b></div>`;
            }).join('')}${model.moreLegs > 0 ? `<div class="cc-leg" style="opacity:.6;">… +${model.moreLegs} more leg(s)</div>` : ''}</div>` : ''}
        `;
        el.style.display = 'block';
    }

    function renderXhairChip(count, timeLabel, isDark) {
        if (typeof document === 'undefined') return;
        let el = document.getElementById(XHAIR_ID);
        if (!(count > 0)) {
            if (el && el.style.display !== 'none') el.style.display = 'none';
            _lastXhSig = '';
            return;
        }
        ensureStyles();
        const hud = ensureHud();
        if (!hud) return;
        if (!el) {
            el = document.createElement('button');
            el.type = 'button';
            el.id = XHAIR_ID;
            el.title = 'Click to lock & inspect the chain(s) active at this crosshair candle';
            el.addEventListener('click', (e) => {
                e.stopPropagation();
                if (_handlers.onPickXhair) _handlers.onPickXhair();
            });
            hud.appendChild(el);
        }
        const sig = `${isDark ? 1 : 0}|${count}|${timeLabel}`;
        if (sig === _lastXhSig && el.style.display === 'inline-flex') return;
        _lastXhSig = sig;
        el.className = isDark ? 'is-dark' : '';
        const txt = String(count);
        if (el.textContent !== txt) el.textContent = txt;
        el.title = `${count} chain${count > 1 ? 's' : ''}${timeLabel ? ` @ ${timeLabel}` : ''} — click to inspect`;
        el.style.display = 'inline-flex';
    }

    function hideAll() {
        _legsOpen = false;
        renderCard(null);
        renderXhairChip(0, '', false);
    }

    const api = { HUD_ID, CARD_ID, XHAIR_ID, ensureHud, positionHud, bindHandlers, renderCard, renderXhairChip, hideAll };
    if (root) root.TVChainInspectorCard = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
