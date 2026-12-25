/* Interactive Crosshair Candlestick & Overlay Plots (`window.TVCacheVisualPlot`).
 * Supports hover/touch crosshair, synced date highlight across MT5 Daily & External Daily,
 * live OHLCV + delta + range + body + epoch + broker time + intraday gap delta readout.
 * Zero localStorage writes; updates SVG overlay elements in rAF without re-rendering modal. */
(function (root) {
    'use strict';

    const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const _registry = new Map(); // plotId -> plotMeta

    function fmtPrice(v) {
        const n = Number(v);
        if (!Number.isFinite(n)) return '—';
        if (Math.abs(n) >= 1000) return n.toFixed(2);
        if (Math.abs(n) >= 10) return n.toFixed(3);
        return n.toFixed(5);
    }

    function fmtDelta(a, b) {
        const d = Number(a) - Number(b);
        const pct = Math.abs(Number(b)) > 1e-12 ? (d / Number(b)) * 100 : 0;
        return `${d >= 0 ? '+' : ''}${fmtPrice(d)} (${d >= 0 ? '+' : ''}${pct.toFixed(2)}%)`;
    }

    function fmtTimePair(ms, offsetSec = 0, intraday = false) {
        if (!Number.isFinite(ms) || ms <= 0) return { utc: '—', broker: '', weekday: '' };
        const d = new Date(ms);
        const wd = DAYS[d.getUTCDay()];
        const iso = d.toISOString();
        const utc = intraday ? `${iso.slice(0, 10)} ${iso.slice(11, 19)}Z` : iso.slice(0, 10);
        let broker = '';
        if (intraday && Number(offsetSec)) {
            const bd = new Date(ms + Number(offsetSec) * 1000);
            broker = `${bd.toISOString().slice(11, 19)} srv`;
        }
        return { utc, broker, weekday: wd };
    }

    function buildCandleMetaHtml(c, idx, list, { intraday = false, offsetSec = 0 } = {}) {
        if (!c) return '<span class="cm-xh-hint">Hover chart for candle OHLCV, time &amp; gap details</span>';
        const tp = fmtTimePair(Number(c.time_ms || 0), offsetSec, intraday);
        const dtLbl = c.date && !intraday ? c.date : tp.utc;
        const chg = fmtDelta(c.close, c.open);
        const chgCls = c.close >= c.open ? 'up' : 'dn';
        const rng = Number(c.high) - Number(c.low);
        const body = Math.abs(Number(c.close) - Number(c.open));
        const vol = Number(c.volume ?? 0);
        let gapBit = '';
        if (intraday && idx > 0) {
            const prevMs = Number(list[idx - 1]?.time_ms || 0);
            const dtSec = prevMs > 0 ? Math.round((Number(c.time_ms || 0) - prevMs) / 1000) : 0;
            if (dtSec > 60) {
                gapBit = ` · <b class="cm-xh-gap">+${dtSec >= 3600 ? `${(dtSec / 3600).toFixed(1)}h` : `${Math.round(dtSec / 60)}m`} gap</b>`;
            } else if (dtSec > 0) {
                gapBit = ` · ${dtSec}s`;
            }
        }
        const idxBit = `#${idx + 1}/${list.length}`;
        const srvBit = tp.broker ? ` (${esc(tp.broker)})` : '';
        const tsBit = Number(c.time_ms || 0) > 0 ? ` · ts=${Math.floor(Number(c.time_ms) / 1000)}` : '';
        return `<span class="cm-xh-t"><b>${esc(dtLbl)}</b> ${esc(tp.weekday)}${srvBit} · ${esc(idxBit)}${gapBit}</span>`
            + `<span class="cm-xh-ohlc">O <b>${fmtPrice(c.open)}</b> H <b>${fmtPrice(c.high)}</b> L <b>${fmtPrice(c.low)}</b> C <b class="${chgCls}">${fmtPrice(c.close)}</b> · <b class="${chgCls}">${esc(chg)}</b> · Rng ${fmtPrice(rng)} · Body ${fmtPrice(body)} · V ${vol.toLocaleString(undefined, { maximumFractionDigits: 1 })}${esc(tsBit)}</span>`;
    }

    function renderSvgCandles(candles, opts = {}) {
        const {
            targetDate = '', title = '', w = 240, h = 150, intraday = false,
            plotId = `plt_${Math.random().toString(36).slice(2, 9)}`,
            syncGroup = '', offsetSec = 0,
        } = opts;
        const list = Array.isArray(candles) ? candles.filter((c) => Number.isFinite(c?.open) && Number.isFinite(c?.close)) : [];
        if (!list.length) {
            return `<div class="cm-plot-empty"><b>${esc(title)}</b><span>No bars returned for this window.</span></div>`;
        }
        const padL = 6, padR = 6, padT = 22, padB = 18;
        const innerW = w - padL - padR, innerH = h - padT - padB;
        const lo = Math.min(...list.map((c) => Number(c.low)));
        const hi = Math.max(...list.map((c) => Number(c.high)));
        const span = Math.max(hi - lo, Math.abs(hi) * 0.0005, 1e-6);
        const yOf = (p) => padT + innerH - ((p - lo) / span) * innerH;
        const slotW = innerW / Math.max(1, list.length);
        const bodyW = Math.max(intraday ? 1.2 : 6, Math.min(22, slotW * 0.62));
        const shapes = list.map((c, idx) => {
            const cx = padL + idx * slotW + slotW / 2;
            const isTgt = !intraday && targetDate && c.date === targetDate;
            const up = c.close >= c.open;
            const col = up ? '#059669' : '#dc2626';
            const yTop = yOf(Math.max(c.open, c.close));
            const yBot = yOf(Math.min(c.open, c.close));
            const bh = Math.max(1.2, yBot - yTop);
            return `${isTgt ? `<rect x="${(cx - slotW / 2).toFixed(1)}" y="${padT}" width="${slotW.toFixed(1)}" height="${innerH}" fill="rgba(217,119,6,.16)" />` : ''}
                <line x1="${cx.toFixed(1)}" y1="${yOf(c.high).toFixed(1)}" x2="${cx.toFixed(1)}" y2="${yOf(c.low).toFixed(1)}" stroke="${col}" stroke-width="${intraday ? 0.9 : 1.5}" />
                <rect x="${(cx - bodyW / 2).toFixed(1)}" y="${yTop.toFixed(1)}" width="${bodyW.toFixed(1)}" height="${bh.toFixed(1)}" fill="${col}" rx="1" />`;
        }).join('');
        const firstLbl = intraday ? new Date(list[0].time_ms).toISOString().slice(11, 16) : (list[0].date || '').slice(5);
        const lastLbl = intraday ? new Date(list[list.length - 1].time_ms).toISOString().slice(11, 16) : (list[list.length - 1].date || '').slice(5);
        _registry.set(plotId, { kind: 'candles', list, w, h, padL, padR, padT, padB, innerW, innerH, lo, hi, span, slotW, intraday, syncGroup, offsetSec });
        return `<div class="cm-plot-box" data-cm-plot-wrap="${esc(plotId)}">
            <div class="cm-plot-hd"><span>${esc(title)}</span><span>${list.length} bar${list.length === 1 ? '' : 's'}</span></div>
            <div class="cm-xh-bar" data-cm-xh-readout="${esc(plotId)}"><span class="cm-xh-hint">Hover chart for candle OHLCV, time &amp; gap details</span></div>
            <svg viewBox="0 0 ${w} ${h}" class="cm-plot-svg" data-cm-plot-svg="${esc(plotId)}" data-cm-sync-group="${esc(syncGroup)}" role="img" aria-label="${esc(title)}" style="cursor:crosshair;touch-action:none;">
                <text x="${padL}" y="12" font-size="9" fill="#64748b">${fmtPrice(hi)}</text>
                <text x="${padL}" y="${h - 4}" font-size="9" fill="#64748b">${esc(firstLbl)}</text>
                <text x="${w - padR}" y="${h - 4}" font-size="9" fill="#64748b" text-anchor="end">${esc(lastLbl)}</text>
                <text x="${w - padR}" y="12" font-size="9" fill="#64748b" text-anchor="end">${fmtPrice(lo)}</text>
                ${shapes}
                <rect data-xh-band x="0" y="${padT}" width="${slotW.toFixed(1)}" height="${innerH}" fill="rgba(37,99,235,.10)" style="display:none;pointer-events:none;" />
                <line data-xh-v x1="0" y1="${padT}" x2="0" y2="${h - padB}" stroke="#2563eb" stroke-width="0.9" stroke-dasharray="3,2" style="display:none;pointer-events:none;" />
                <line data-xh-h x1="${padL}" y1="0" x2="${w - padR}" y2="0" stroke="#2563eb" stroke-width="0.8" stroke-dasharray="3,2" style="display:none;pointer-events:none;" />
                <text data-xh-pl x="${w - padR - 2}" y="0" font-size="8.5" font-weight="700" fill="#2563eb" text-anchor="end" style="display:none;pointer-events:none;"></text>
            </svg>
        </div>`;
    }

    function renderOverlaySvg(mt5Candles, extCandles, targetDate, w = 490, h = 155, plotId = 'plt_overlay') {
        const m = Array.isArray(mt5Candles) ? mt5Candles : [];
        const e = Array.isArray(extCandles) ? extCandles : [];
        if (!m.length && !e.length) return `<div class="cm-plot-empty"><b>Overlay</b><span>No candles returned to overlay.</span></div>`;
        const dates = Array.from(new Set([...m.map((c) => c.date), ...e.map((c) => c.date)].filter(Boolean))).sort();
        const mBase = m[0]?.close || 1, eBase = e[0]?.close || 1;
        const mPct = (c) => ((c.close - mBase) / mBase) * 100;
        const ePct = (c) => ((c.close - eBase) / eBase) * 100;
        const allVals = [...m.map(mPct), ...e.map(ePct), 0];
        const minV = Math.min(...allVals), maxV = Math.max(...allVals), span = Math.max(maxV - minV, 0.2);
        const padL = 12, padR = 12, padT = 20, padB = 20, iw = w - padL - padR, ih = h - padT - padB;
        const xOf = (d) => padL + (dates.length > 1 ? (dates.indexOf(d) / (dates.length - 1)) * iw : iw / 2);
        const yOf = (v) => padT + ih - ((v - minV) / span) * ih;
        const poly = (arr, fn, col) => {
            if (!arr.length) return '';
            const pts = arr.map((c) => `${xOf(c.date).toFixed(1)},${yOf(fn(c)).toFixed(1)}`).join(' ');
            const dots = arr.map((c) => `<circle cx="${xOf(c.date).toFixed(1)}" cy="${yOf(fn(c)).toFixed(1)}" r="3.2" fill="${col}" />`).join('');
            return `<polyline points="${pts}" fill="none" stroke="${col}" stroke-width="2" />${dots}`;
        };
        const tx = targetDate && dates.includes(targetDate) ? `<line x1="${xOf(targetDate).toFixed(1)}" y1="${padT}" x2="${xOf(targetDate).toFixed(1)}" y2="${h - padB}" stroke="#d97706" stroke-dasharray="3,3" stroke-width="1.5" />` : '';
        _registry.set(plotId, { kind: 'overlay', dates, m, e, mBase, eBase, w, h, padL, padR, padT, padB, iw, ih });
        return `<div class="cm-plot-box" data-cm-plot-wrap="${esc(plotId)}">
            <div class="cm-plot-hd"><span>Normalized % Overlay (Close)</span><span><i style="color:#2563eb;">● MT5</i> · <i style="color:#d97706;">● Ext</i></span></div>
            <div class="cm-xh-bar" data-cm-xh-readout="${esc(plotId)}"><span class="cm-xh-hint">Hover to compare MT5 vs External OHLC &amp; spread</span></div>
            <svg viewBox="0 0 ${w} ${h}" class="cm-plot-svg" data-cm-plot-svg="${esc(plotId)}" style="cursor:crosshair;touch-action:none;">${tx}${poly(e, ePct, '#d97706')}${poly(m, mPct, '#2563eb')}
                <text x="${padL}" y="${h - 4}" font-size="9" fill="#64748b">${esc((dates[0] || '').slice(5))}</text>
                <text x="${w - padR}" y="${h - 4}" font-size="9" fill="#64748b" text-anchor="end">${esc((dates[dates.length - 1] || '').slice(5))}</text>
                <line data-xh-v x1="0" y1="${padT}" x2="0" y2="${h - padB}" stroke="#2563eb" stroke-width="1" stroke-dasharray="3,2" style="display:none;pointer-events:none;" />
            </svg>
        </div>`;
    }

    function _drawCrosshairCandle(svg, readout, meta, idx, mousePriceY = null) {
        const c = meta.list[idx];
        if (!c) return;
        const cx = meta.padL + idx * meta.slotW + meta.slotW / 2;
        const yClose = meta.padT + meta.innerH - ((Number(c.close) - meta.lo) / meta.span) * meta.innerH;
        const y = mousePriceY != null ? Math.max(meta.padT, Math.min(meta.h - meta.padB, mousePriceY)) : yClose;
        const pAtY = mousePriceY != null ? meta.lo + ((meta.padT + meta.innerH - y) / meta.innerH) * meta.span : Number(c.close);
        const band = svg.querySelector('[data-xh-band]');
        const lv = svg.querySelector('[data-xh-v]');
        const lh = svg.querySelector('[data-xh-h]');
        const pl = svg.querySelector('[data-xh-pl]');
        if (band) { band.setAttribute('x', (cx - meta.slotW / 2).toFixed(1)); band.style.display = ''; }
        if (lv) { lv.setAttribute('x1', cx.toFixed(1)); lv.setAttribute('x2', cx.toFixed(1)); lv.style.display = ''; }
        if (lh) { lh.setAttribute('y1', y.toFixed(1)); lh.setAttribute('y2', y.toFixed(1)); lh.style.display = ''; }
        if (pl) { pl.setAttribute('y', Math.max(meta.padT + 8, y - 3).toFixed(1)); pl.textContent = fmtPrice(pAtY); pl.style.display = ''; }
        if (readout) readout.innerHTML = buildCandleMetaHtml(c, idx, meta.list, { intraday: meta.intraday, offsetSec: meta.offsetSec });
    }

    function _hideCrosshair(svg, readout, isOverlay = false) {
        svg.querySelectorAll('[data-xh-band],[data-xh-v],[data-xh-h],[data-xh-pl]').forEach((el) => { el.style.display = 'none'; });
        if (readout) readout.innerHTML = `<span class="cm-xh-hint">${isOverlay ? 'Hover to compare MT5 vs External OHLC &amp; spread' : 'Hover chart for candle OHLCV, time &amp; gap details'}</span>`;
    }

    function bindCrosshairs(modal) {
        if (!modal) return;
        modal.querySelectorAll('[data-cm-plot-svg]').forEach((svg) => {
            const plotId = svg.getAttribute('data-cm-plot-svg') || '';
            const meta = _registry.get(plotId);
            if (!meta) return;
            const readout = modal.querySelector(`[data-cm-xh-readout="${plotId}"]`);
            let raf = 0;
            let lastEv = null;
            const apply = () => {
                raf = 0;
                if (!lastEv) return;
                const rect = svg.getBoundingClientRect();
                if (!(rect.width > 0 && rect.height > 0)) return;
                const sx = ((lastEv.clientX - rect.left) / rect.width) * meta.w;
                const sy = ((lastEv.clientY - rect.top) / rect.height) * meta.h;
                if (meta.kind === 'overlay') {
                    const ratio = Math.max(0, Math.min(1, (sx - meta.padL) / Math.max(1, meta.iw)));
                    const idx = Math.round(ratio * Math.max(0, meta.dates.length - 1));
                    const ds = meta.dates[idx];
                    if (!ds) return;
                    const x = meta.padL + (meta.dates.length > 1 ? (idx / (meta.dates.length - 1)) * meta.iw : meta.iw / 2);
                    const lv = svg.querySelector('[data-xh-v]');
                    if (lv) { lv.setAttribute('x1', x.toFixed(1)); lv.setAttribute('x2', x.toFixed(1)); lv.style.display = ''; }
                    const mc = meta.m.find((c) => c.date === ds);
                    const ec = meta.e.find((c) => c.date === ds);
                    const diff = mc && ec ? ` · Δ Close ${fmtPrice(mc.close - ec.close)} (${(((mc.close - ec.close) / ec.close) * 100).toFixed(2)}%)` : '';
                    const mTxt = mc ? `MT5 C ${fmtPrice(mc.close)} (${(((mc.close - meta.mBase) / meta.mBase) * 100).toFixed(2)}%)` : 'MT5 missing';
                    const eTxt = ec ? `Ext C ${fmtPrice(ec.close)} (${(((ec.close - meta.eBase) / meta.eBase) * 100).toFixed(2)}%)` : 'Ext missing';
                    if (readout) readout.innerHTML = `<span class="cm-xh-t"><b>${esc(ds)}</b></span><span class="cm-xh-ohlc">${esc(mTxt)} · ${esc(eTxt)}${esc(diff)}</span>`;
                    return;
                }
                const idx = Math.max(0, Math.min(meta.list.length - 1, Math.floor((sx - meta.padL) / Math.max(1e-6, meta.slotW))));
                _drawCrosshairCandle(svg, readout, meta, idx, sy);
                if (meta.syncGroup) {
                    const hoverDate = meta.list[idx]?.date;
                    if (hoverDate) {
                        modal.querySelectorAll(`[data-cm-sync-group="${meta.syncGroup}"]`).forEach((other) => {
                            if (other === svg) return;
                            const oid = other.getAttribute('data-cm-plot-svg') || '';
                            const om = _registry.get(oid);
                            if (!om || om.kind !== 'candles') return;
                            const oi = om.list.findIndex((c) => c.date === hoverDate);
                            const oRead = modal.querySelector(`[data-cm-xh-readout="${oid}"]`);
                            if (oi >= 0) _drawCrosshairCandle(other, oRead, om, oi, null);
                            else _hideCrosshair(other, oRead, false);
                        });
                    }
                }
            };
            svg.addEventListener('pointermove', (ev) => {
                lastEv = ev;
                if (!raf) raf = (root.requestAnimationFrame || ((fn) => setTimeout(fn, 16)))(apply);
            });
            svg.addEventListener('pointerleave', () => {
                if (raf) { (root.cancelAnimationFrame || clearTimeout)(raf); raf = 0; }
                _hideCrosshair(svg, readout, meta.kind === 'overlay');
                if (meta.syncGroup) {
                    modal.querySelectorAll(`[data-cm-sync-group="${meta.syncGroup}"]`).forEach((other) => {
                        if (other === svg) return;
                        _hideCrosshair(other, modal.querySelector(`[data-cm-xh-readout="${other.getAttribute('data-cm-plot-svg')}"]`), false);
                    });
                }
            });
        });
    }

    const api = { fmtPrice, buildCandleMetaHtml, renderSvgCandles, renderOverlaySvg, bindCrosshairs, _clearRegistry: () => _registry.clear() };
    if (root) root.TVCacheVisualPlot = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
