/**
 * Compact Floating Trade Chain Inspector Card & Crosshair Chip (`window.TVChainInspectorCard`)
 * -------------------------------------------------------------------------------------------
 * Pure UI helper paired with `TVChainOverlay` (zero `<head>` bytes, zero localStorage writes):
 *   - `#tv-chain-card`: crisp top-left floating card shown on hover (live preview) or click
 *     (pinned, with `◀ / ▶` cycling, `Esc` or `✕` to unpin).
 *   - `#tv-chain-xhair-chip`: tiny badge next to the top-right `● Chains` pill whenever the
 *     crosshair touches one or more chains — click to pin and cycle through them effortlessly.
 */
(function (root) {
    'use strict';

    const HUD_ID = 'tv-chain-hud';
    const CARD_ID = 'tv-chain-card';
    const XHAIR_ID = 'tv-chain-xhair-chip';
    const CSS_ID = 'tv-chain-card-css';
    let _lastCardSig = '';
    let _lastXhSig = '';
    let _handlers = { onUnpin: null, onStep: null, onPickXhair: null };

    const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

    function ensureStyles() {
        if (typeof document === 'undefined' || document.getElementById(CSS_ID)) return;
        const st = document.createElement('style');
        st.id = CSS_ID;
        st.textContent = `
            #${HUD_ID}{position:absolute;right:76px;top:46px;z-index:30;display:inline-flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:5px;max-width:calc(100% - 92px);pointer-events:none;box-sizing:border-box;}
            #${HUD_ID} > *{pointer-events:auto;}
            #${CARD_ID}{position:absolute;right:76px;top:74px;z-index:34;width:268px;max-width:calc(100% - 92px);box-sizing:border-box;border-radius:10px;border:1px solid rgba(15,23,42,0.14);background:rgba(255,255,255,0.96);color:#0f172a;box-shadow:0 8px 26px rgba(15,23,42,0.16);backdrop-filter:blur(10px);font:11px/1.35 -apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;padding:9px 10px;pointer-events:none;transition:opacity .12s;}
            #${CARD_ID}.is-pin{pointer-events:auto;border-color:rgba(37,99,235,0.45);}
            #${CARD_ID}.is-dark{background:rgba(22,27,38,0.94);color:#e2e8f0;border-color:rgba(255,255,255,0.14);box-shadow:0 10px 28px rgba(0,0,0,0.45);}
            #${CARD_ID} .cc-hd{display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:6px;}
            #${CARD_ID} .cc-title{display:flex;align-items:center;gap:5px;min-width:0;font-weight:700;font-size:11.5px;}
            #${CARD_ID} .cc-dot{width:8px;height:8px;border-radius:50%;flex-shrink:0;}
            #${CARD_ID} .cc-id{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
            #${CARD_ID} .cc-tag{font-size:9.5px;font-weight:800;padding:1px 5px;border-radius:4px;letter-spacing:.02em;white-space:nowrap;}
            #${CARD_ID} .cc-acts{display:inline-flex;align-items:center;gap:3px;flex-shrink:0;}
            #${CARD_ID} .cc-btn{height:20px;min-width:20px;padding:0 5px;border-radius:5px;border:1px solid rgba(148,163,184,0.4);background:transparent;color:inherit;font-size:10px;font-weight:700;cursor:pointer;line-height:1;}
            #${CARD_ID} .cc-btn:hover{background:rgba(148,163,184,0.18);}
            #${CARD_ID} .cc-kpis{display:grid;grid-template-columns:repeat(3,1fr);gap:5px;margin-bottom:6px;}
            #${CARD_ID} .cc-kpi{padding:4px 6px;border-radius:6px;background:rgba(148,163,184,0.1);min-width:0;}
            #${CARD_ID} .cc-kl{font-size:9px;opacity:.68;font-weight:600;text-transform:uppercase;}
            #${CARD_ID} .cc-kv{font-size:11px;font-weight:700;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
            #${CARD_ID} .cc-span{display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:10px;opacity:.88;padding:4px 6px;border-radius:6px;background:rgba(148,163,184,0.08);margin-bottom:6px;font-variant-numeric:tabular-nums;}
            #${CARD_ID} .cc-lv{display:flex;align-items:center;justify-content:space-between;font-size:10px;margin-bottom:5px;font-variant-numeric:tabular-nums;}
            #${CARD_ID} .cc-legs{display:flex;flex-direction:column;gap:2px;max-height:126px;overflow-y:auto;border-top:1px solid rgba(148,163,184,0.22);padding-top:5px;}
            #${CARD_ID} .cc-leg{display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:10px;font-variant-numeric:tabular-nums;}
            #${CARD_ID} .cc-leg .lt{opacity:.72;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
            #${CARD_ID} .cc-hint{margin-top:5px;font-size:9.5px;opacity:.58;text-align:right;}
            #${XHAIR_ID}{display:none;align-items:center;gap:4px;height:22px;padding:0 9px;border-radius:999px;font:600 10.5px/1 -apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif;cursor:pointer;backdrop-filter:blur(6px);box-shadow:0 1px 4px rgba(15,23,42,.12);border:1px solid rgba(37,99,235,0.42);background:rgba(255,255,255,0.92);color:#1d4ed8;white-space:nowrap;}
            #${XHAIR_ID}.is-dark{background:rgba(19,23,34,0.88);color:#60a5fa;border-color:rgba(96,165,250,0.45);}
            @media (max-width:640px){
                #${HUD_ID}{right:58px;top:44px;max-width:calc(100% - 70px);}
                #${CARD_ID}{left:8px;right:8px;top:72px;width:auto;max-width:none;}
            }
        `;
        document.head.appendChild(st);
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

    function getHost() {
        if (typeof document === 'undefined') return null;
        const h = document.getElementById('tv_chart_container') || document.body;
        if (h && h !== document.body && typeof getComputedStyle === 'function' && getComputedStyle(h).position === 'static') {
            h.style.position = 'relative';
        }
        return h;
    }

    function badgeColors(outcome, isDark) {
        if (outcome === 'TP') return isDark ? 'background:rgba(16,185,129,0.2);color:#34d399;' : 'background:rgba(5,150,105,0.12);color:#047857;';
        if (outcome === 'SL') return isDark ? 'background:rgba(239,68,68,0.2);color:#f87171;' : 'background:rgba(220,38,38,0.12);color:#b91c1c;';
        if (outcome === 'WAIT') return isDark ? 'background:rgba(245,158,11,0.2);color:#fbbf24;' : 'background:rgba(217,119,6,0.14);color:#92400e;';
        if (outcome === 'OPEN') return isDark ? 'background:rgba(59,130,246,0.22);color:#60a5fa;' : 'background:rgba(37,99,235,0.12);color:#1d4ed8;';
        return isDark ? 'background:rgba(148,163,184,0.18);color:#cbd5e1;' : 'background:rgba(100,116,139,0.12);color:#475569;';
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
        const sig = `${isDark ? 1 : 0}|${pinned ? 1 : 0}|${idxPos}/${cycleCount}|${model.key}|${model.pnlTxt}|${model.legCount}|${model.outcome}|${model.endTxt}`;
        if (!el) {
            el = document.createElement('div');
            el.id = CARD_ID;
            el.addEventListener('click', (e) => {
                const btn = e.target?.closest?.('[data-cc-act]');
                if (!btn) return;
                e.stopPropagation();
                const act = btn.getAttribute('data-cc-act');
                if (act === 'close' && _handlers.onUnpin) _handlers.onUnpin();
                else if (act === 'prev' && _handlers.onStep) _handlers.onStep(-1);
                else if (act === 'next' && _handlers.onStep) _handlers.onStep(1);
            });
            host.appendChild(el);
        }
        if (sig === _lastCardSig && el.style.display === 'block') return;
        _lastCardSig = sig;
        el.className = `${isDark ? 'is-dark' : ''}${pinned ? ' is-pin' : ''}`.trim();
        const pCol = model.pnlNum >= 0 ? (isDark ? '#34d399' : '#047857') : (isDark ? '#f87171' : '#b91c1c');
        const dirCol = model.dir === 'LONG' ? (isDark ? '#34d399' : '#047857') : (isDark ? '#f87171' : '#b91c1c');
        el.innerHTML = `
            <div class="cc-hd">
                <div class="cc-title">
                    <span class="cc-dot" style="background:${esc(model.color)};"></span>
                    <span class="cc-id">${esc(model.id)}</span>
                    <span class="cc-tag" style="${badgeColors(model.outcome, isDark)}">${esc(model.outcome)}</span>
                    <span class="cc-tag" style="color:${dirCol};border:1px solid currentColor;opacity:.85;">${esc(model.dir)}</span>
                </div>
                <div class="cc-acts">
                    ${pinned && cycleCount > 1 ? `<button type="button" class="cc-btn" data-cc-act="prev" title="Previous chain here">◀</button><span style="font-size:9.5px;opacity:.7;">${idxPos + 1}/${cycleCount}</span><button type="button" class="cc-btn" data-cc-act="next" title="Next chain here">▶</button>` : ''}
                    ${pinned ? `<button type="button" class="cc-btn" data-cc-act="close" title="Unpin (Esc)">✕</button>` : ''}
                </div>
            </div>
            <div class="cc-kpis">
                <div class="cc-kpi"><div class="cc-kl">Net P&amp;L</div><div class="cc-kv" style="color:${pCol};">${esc(model.pnlTxt)}</div></div>
                <div class="cc-kpi"><div class="cc-kl">Return</div><div class="cc-kv" style="color:${pCol};">${esc(model.retTxt)}</div></div>
                <div class="cc-kpi"><div class="cc-kl">Legs · Dur</div><div class="cc-kv">${model.legCount} · ${esc(model.durTxt)}</div></div>
            </div>
            <div class="cc-span">
                <span><b>START</b> ${esc(model.startTxt)}</span>
                <span>→</span>
                <span><b>${model.isOpen ? 'NOW' : 'END'}</b> ${esc(model.endTxt)}</span>
            </div>
            <div class="cc-lv">
                <span>${esc(model.lane)} · SL <b style="color:${isDark ? '#f87171' : '#dc2626'};">${esc(model.slTxt)}</b> · ${model.beMoved ? 'TP→BE' : 'TP'} <b style="color:${model.beMoved ? '#d97706' : (isDark ? '#34d399' : '#059669')};">${esc(model.tpTxt)}</b></span>
                ${model.showSplit ? `<span style="opacity:.78;">Cl ${esc(model.realizedTxt)} / Live ${esc(model.liveTxt)}</span>` : ''}
            </div>
            ${model.beTrigTxt ? `<div class="cc-lv" style="margin-top:-2px;font-size:9.5px;color:${model.beMoved ? (isDark ? '#34d399' : '#047857') : (isDark ? '#fbbf24' : '#b45309')};"><span>${model.beMoved ? `✓ BE triggered at <b>${esc(model.beTrigTxt)}</b>${model.origTpTxt ? ` (orig TP ${esc(model.origTpTxt)})` : ''}` : `⚡ Hit <b>${esc(model.beTrigTxt)}</b> → TP shifts to Entry`}</span></div>` : ''}
            <div class="cc-legs">
                ${model.legs.map((lg) => {
                    const lc = lg.pnlNum >= 0 ? (isDark ? '#34d399' : '#047857') : (isDark ? '#f87171' : '#b91c1c');
                    return `<div class="cc-leg"><span class="lt"><b>E${lg.n}</b> ${esc(lg.ep)} → ${esc(lg.xp)} · ${esc(lg.tag)}</span><b style="color:${lc};white-space:nowrap;">${esc(lg.pnlTxt)}</b></div>`;
                }).join('')}
                ${model.moreLegs > 0 ? `<div class="cc-leg" style="opacity:.6;">… +${model.moreLegs} more leg(s)</div>` : ''}
            </div>
            <div class="cc-hint">${pinned ? 'Pinned · scroll freely · Esc or click empty chart to close' : 'Click to pin & inspect candles'}</div>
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
            el.title = 'Click to pin & inspect the chain(s) active at this crosshair candle';
            el.addEventListener('click', (e) => {
                e.stopPropagation();
                if (_handlers.onPickXhair) _handlers.onPickXhair();
            });
            hud.insertBefore(el, hud.firstChild);
        }
        const sig = `${isDark ? 1 : 0}|${count}|${timeLabel}`;
        if (sig === _lastXhSig && el.style.display === 'inline-flex') return;
        _lastXhSig = sig;
        el.className = isDark ? 'is-dark' : '';
        const txt = `${count} chain${count > 1 ? 's' : ''}${timeLabel ? ` @ ${timeLabel}` : ''}`;
        if (el.textContent !== txt) el.textContent = txt;
        el.style.display = 'inline-flex';
    }

    function hideAll() {
        renderCard(null);
        renderXhairChip(0, '', false);
    }

    const api = { HUD_ID, CARD_ID, XHAIR_ID, ensureHud, bindHandlers, renderCard, renderXhairChip, hideAll };
    if (root) root.TVChainInspectorCard = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
