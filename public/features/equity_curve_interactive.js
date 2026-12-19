/**
 * Interactive Equity Curve Widget for TradingView Broker Panel (P&L View)
 *
 * Features:
 * - Sequence (trade-index) vs Time Scale (wall-clock timestamp) X-axis toggle
 * - Min/Max extrema-preserving bucket decimation (O(1) <= 650 SVG vertices even at 50k+ trades)
 * - Peak & Max-Drawdown Trough pins with exact date/amount callouts
 * - Pointer hover & mobile touch scrubbing crosshair + live tooltip
 */
(function (global) {
    'use strict';

    const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const _curveRegistry = new Map();
    const MAX_CURVE_CACHE = 8;

    function escHtml(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function fmtCompactTick(v, sym = '$') {
        const n = Number(v || 0);
        const abs = Math.abs(n);
        const sign = n < 0 ? '-' : (n > 0 ? '+' : '');
        if (abs >= 1e7) return `${sign}${sym}${(abs / 1e7).toFixed(2)}Cr`;
        if (abs >= 1e5) return `${sign}${sym}${(abs / 1e5).toFixed(1)}L`;
        if (abs >= 1000) return `${sign}${sym}${(abs / 1000).toFixed(abs >= 10000 ? 0 : 1)}k`;
        return `${sign}${sym}${Math.round(abs)}`;
    }

    function fmtSigned(v, sym = '$', dec = 2) {
        const n = Number(v || 0);
        if (!Number.isFinite(n) || Math.abs(n) < 0.0005) return `${sym}0.00`;
        const abs = Math.abs(n).toLocaleString('en-IN', { minimumFractionDigits: dec, maximumFractionDigits: dec });
        return `${n > 0 ? '+' : '-'}${sym}${abs}`;
    }

    function formatStamp(ms, tzMode = 'ist', serverOffSec = 0) {
        const n = Number(ms || 0);
        if (!(n > 0)) return '—';
        let adjMs = n;
        if (tzMode === 'ist') adjMs = n + 19800000;
        else if (tzMode === 'server') adjMs = n + (Number(serverOffSec || 0) * 1000);
        const d = new Date(adjMs);
        const day = d.getUTCDate();
        const mon = MONTHS_SHORT[d.getUTCMonth()];
        const hh = String(d.getUTCHours()).padStart(2, '0');
        const mm = String(d.getUTCMinutes()).padStart(2, '0');
        return `${day} ${mon} ${hh}:${mm}`;
    }

    function formatShortDate(ms, tzMode = 'ist', serverOffSec = 0) {
        const n = Number(ms || 0);
        if (!(n > 0)) return '—';
        let adjMs = n;
        if (tzMode === 'ist') adjMs = n + 19800000;
        else if (tzMode === 'server') adjMs = n + (Number(serverOffSec || 0) * 1000);
        const d = new Date(adjMs);
        return `${d.getUTCDate()} ${MONTHS_SHORT[d.getUTCMonth()]}`;
    }

    function buildCurveModel(equityPoints, mode = 'sequence') {
        if (!Array.isArray(equityPoints) || !equityPoints.length) return null;
        const n = equityPoints.length;
        const baseT = Number(equityPoints[0].tMs || 0);
        const pts = new Array(n + 1);
        pts[0] = { tMs: baseT, eq: 0, peak: 0, dd: 0, sym: '', type: '', lots: 0, net: 0, tradeIdx: 0 };

        let peakIdx = 0;
        let peakVal = 0;
        let troughIdx = 0;
        let maxDd = 0;
        let minV = 0;
        let maxV = 0;

        for (let i = 0; i < n; i++) {
            const p = equityPoints[i];
            const eq = Number(p.eq || 0);
            const pk = p.peak != null ? Number(p.peak) : eq;
            const dd = p.dd != null ? Number(p.dd) : Math.max(0, pk - eq);
            const idx = i + 1;
            pts[idx] = {
                tMs: Number(p.tMs || baseT),
                eq,
                peak: pk,
                dd,
                sym: p.sym || '',
                type: p.type || '',
                lots: Number(p.lots || 0),
                net: Number(p.net || 0),
                tradeIdx: idx,
            };
            if (eq > peakVal) { peakVal = eq; peakIdx = idx; }
            if (dd > maxDd) { maxDd = dd; troughIdx = idx; }
            if (eq < minV) minV = eq;
            if (eq > maxV) maxV = eq;
        }

        const total = pts.length;
        const minT = pts[0].tMs;
        const maxT = Math.max(minT, pts[total - 1].tMs);
        const timeSpan = Math.max(1, maxT - minT);
        const isTimeMode = mode === 'time' && maxT > minT;

        const xNorm = new Float64Array(total);
        for (let i = 0; i < total; i++) {
            xNorm[i] = isTimeMode
                ? Math.max(0, Math.min(1, (pts[i].tMs - minT) / timeSpan))
                : (total > 1 ? i / (total - 1) : 0.5);
        }

        // Decimate to <= 650 vertices preserving exact start, end, peak, trough & bucket min/max
        const keep = [];
        if (total <= 650) {
            for (let i = 0; i < total; i++) keep.push(i);
        } else {
            const bucketCount = 300;
            const pinned = new Set([0, total - 1, peakIdx, troughIdx]);
            const bMinIdx = new Int32Array(bucketCount).fill(-1);
            const bMaxIdx = new Int32Array(bucketCount).fill(-1);
            const bMinVal = new Float64Array(bucketCount).fill(Infinity);
            const bMaxVal = new Float64Array(bucketCount).fill(-Infinity);
            for (let i = 1; i < total - 1; i++) {
                const bi = Math.min(bucketCount - 1, Math.max(0, Math.floor(xNorm[i] * bucketCount)));
                const v = pts[i].eq;
                if (v < bMinVal[bi]) { bMinVal[bi] = v; bMinIdx[bi] = i; }
                if (v > bMaxVal[bi]) { bMaxVal[bi] = v; bMaxIdx[bi] = i; }
            }
            const used = new Set(pinned);
            for (let bi = 0; bi < bucketCount; bi++) {
                if (bMinIdx[bi] >= 0) used.add(bMinIdx[bi]);
                if (bMaxIdx[bi] >= 0) used.add(bMaxIdx[bi]);
            }
            for (let i = 0; i < total; i++) {
                if (used.has(i)) keep.push(i);
            }
        }

        return { pts, xNorm, keep, minV, maxV, minT, maxT, peakIdx, troughIdx, maxDd, isTimeMode };
    }

    function renderHtml(opts) {
        const {
            equityPoints, sym = '$', theme, chartH = 180,
            mode = 'sequence', tzMode = 'ist', serverOffSec = 0, instanceKey = 'default'
        } = opts || {};

        if (!Array.isArray(equityPoints) || !equityPoints.length) {
            return `<div style="height:${chartH}px;display:flex;align-items:center;justify-content:center;color:${theme.muted};font-size:11.5px;">Equity curve appears after closed trades</div>`;
        }

        const model = buildCurveModel(equityPoints, mode);
        const { pts, xNorm, keep, minV, maxV, minT, maxT, peakIdx, troughIdx, maxDd } = model;
        const W = 1000;
        const H = 200;
        const span = Math.max(1e-6, maxV - minV);
        const yOf = (v) => 12 + ((maxV - v) / span) * (H - 24);
        const xOf = (idx) => xNorm[idx] * W;

        const coords = new Array(keep.length);
        const peakCoords = new Array(keep.length);
        for (let k = 0; k < keep.length; k++) {
            const idx = keep[k];
            const px = xOf(idx).toFixed(2);
            coords[k] = `${px},${yOf(pts[idx].eq).toFixed(2)}`;
            peakCoords[k] = `${px},${yOf(pts[idx].peak).toFixed(2)}`;
        }
        const zeroY = yOf(0);
        const xStart = xOf(keep[0]).toFixed(2);
        const xEnd = xOf(keep[keep.length - 1]).toFixed(2);
        const areaCoords = [`${xStart},${zeroY.toFixed(2)}`, ...coords, `${xEnd},${zeroY.toFixed(2)}`].join(' ');
        const ddAreaCoords = [...peakCoords, ...coords.slice().reverse()].join(' ');
        const endEq = pts[pts.length - 1].eq;
        const lineCol = endEq >= 0 ? '#089981' : '#f23645';
        const areaCol = endEq >= 0 ? 'rgba(8,153,129,0.16)' : 'rgba(242,54,69,0.14)';

        const startLbl = formatShortDate(pts[0].tMs, tzMode, serverOffSec);
        const midMs = model.isTimeMode
            ? Math.round((minT + maxT) / 2)
            : pts[Math.floor((pts.length - 1) / 2)].tMs;
        const midLbl = formatShortDate(midMs, tzMode, serverOffSec);
        const endLbl = formatShortDate(pts[pts.length - 1].tMs, tzMode, serverOffSec);

        // Peak & Max Drawdown Trough markers
        const peakPt = pts[peakIdx];
        const peakX = xOf(peakIdx);
        const peakY = yOf(peakPt.eq);
        const peakPinSvg = peakIdx > 0
            ? `<circle cx="${peakX.toFixed(1)}" cy="${peakY.toFixed(1)}" r="4" fill="#089981" stroke="${theme.bg}" stroke-width="1.5" vector-effect="non-scaling-stroke"></circle>`
            : '';

        const troughPt = pts[troughIdx];
        const troughX = xOf(troughIdx);
        const troughY = yOf(troughPt.eq);
        const troughPinSvg = (troughIdx > 0 && maxDd > 0.01)
            ? `<circle cx="${troughX.toFixed(1)}" cy="${troughY.toFixed(1)}" r="4.5" fill="#f23645" stroke="${theme.bg}" stroke-width="1.5" vector-effect="non-scaling-stroke"></circle>`
            : '';

        const badgeRow = [];
        if (peakIdx > 0) {
            badgeRow.push(`<span style="display:inline-flex;align-items:center;gap:4px;font-size:10px;color:${theme.muted};"><span style="width:6px;height:6px;border-radius:50%;background:#089981;"></span>Peak <strong style="color:#089981;">${escHtml(fmtSigned(peakPt.eq, sym, 0))}</strong> (${escHtml(formatStamp(peakPt.tMs, tzMode, serverOffSec))})</span>`);
        }
        if (troughIdx > 0 && maxDd > 0.01) {
            badgeRow.push(`<span style="display:inline-flex;align-items:center;gap:4px;font-size:10px;color:${theme.muted};"><span style="width:6px;height:6px;border-radius:50%;background:#f23645;"></span>Max DD Trough <strong style="color:#f23645;">${escHtml(fmtSigned(troughPt.eq, sym, 0))}</strong> (${escHtml(formatStamp(troughPt.tMs, tzMode, serverOffSec))})</span>`);
        }

        const curveId = `eq_${instanceKey}`;
        if (_curveRegistry.size >= MAX_CURVE_CACHE && !_curveRegistry.has(curveId)) {
            const firstK = _curveRegistry.keys().next().value;
            _curveRegistry.delete(firstK);
        }
        _curveRegistry.set(curveId, { model, minV, maxV, span, sym, tzMode, serverOffSec, W, H });

        return `
            <div class="tv-pnl-eq-wrap" data-curve-id="${escHtml(curveId)}">
                ${badgeRow.length ? `<div style="display:flex;align-items:center;flex-wrap:wrap;gap:6px 12px;margin-bottom:5px;">${badgeRow.join('')}</div>` : ''}
                <div class="tv-pnl-chart-frame">
                    <div class="tv-pnl-yaxis" style="height:${chartH}px;color:${theme.muted};">
                        <span>${escHtml(fmtCompactTick(maxV, sym))}</span>
                        <span>${escHtml(maxV > 0 && minV < 0 ? `${sym}0` : fmtCompactTick((maxV + minV) / 2, sym))}</span>
                        <span>${escHtml(fmtCompactTick(minV, sym))}</span>
                    </div>
                    <div class="tv-pnl-plot-col tv-pnl-eq-plot" style="position:relative;touch-action:pan-y;">
                        <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="width:100%;height:${chartH}px;display:block;cursor:crosshair;">
                            <line x1="0" y1="${(H * 0.25).toFixed(1)}" x2="${W}" y2="${(H * 0.25).toFixed(1)}" stroke="${theme.border}" stroke-opacity="0.4" stroke-width="1" stroke-dasharray="3,4" vector-effect="non-scaling-stroke"></line>
                            <line x1="0" y1="${(H * 0.75).toFixed(1)}" x2="${W}" y2="${(H * 0.75).toFixed(1)}" stroke="${theme.border}" stroke-opacity="0.4" stroke-width="1" stroke-dasharray="3,4" vector-effect="non-scaling-stroke"></line>
                            <line x1="0" y1="${zeroY.toFixed(1)}" x2="${W}" y2="${zeroY.toFixed(1)}" stroke="${theme.border}" stroke-width="1.2" stroke-dasharray="4,3" vector-effect="non-scaling-stroke"></line>
                            <polygon points="${ddAreaCoords}" fill="rgba(242,54,69,0.09)"></polygon>
                            <polygon points="${areaCoords}" fill="${areaCol}"></polygon>
                            <polyline points="${peakCoords.join(' ')}" fill="none" stroke="${theme.muted}" stroke-opacity="0.45" stroke-width="1" stroke-dasharray="2,3" vector-effect="non-scaling-stroke"></polyline>
                            <polyline points="${coords.join(' ')}" fill="none" stroke="${lineCol}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"></polyline>
                            ${peakPinSvg}
                            ${troughPinSvg}
                            <line class="tv-pnl-eq-xhair" x1="0" y1="0" x2="0" y2="${H}" stroke="${theme.accent}" stroke-width="1.2" stroke-dasharray="3,3" vector-effect="non-scaling-stroke" style="display:none;pointer-events:none;"></line>
                            <circle class="tv-pnl-eq-dot" cx="0" cy="0" r="4.5" fill="${theme.accent}" stroke="${theme.bg}" stroke-width="2" vector-effect="non-scaling-stroke" style="display:none;pointer-events:none;"></circle>
                        </svg>
                        <div class="tv-pnl-eq-tip" style="display:none;position:absolute;top:6px;left:8px;z-index:5;pointer-events:none;background:${theme.isDark ? 'rgba(19,23,34,0.94)' : 'rgba(255,255,255,0.96)'};border:1px solid ${theme.border};border-radius:6px;padding:5px 8px;font-size:10.5px;line-height:1.4;box-shadow:0 4px 12px rgba(0,0,0,0.18);white-space:nowrap;color:${theme.text};font-variant-numeric:tabular-nums;"></div>
                        <div class="tv-pnl-xaxis" style="color:${theme.muted};">
                            <span>${escHtml(startLbl)}</span>
                            <span>${escHtml(midLbl)}</span>
                            <span>${escHtml(endLbl)}</span>
                        </div>
                    </div>
                </div>
            </div>
        `;
    }

    function findNearestIdx(xNorm, targetNorm) {
        let lo = 0;
        let hi = xNorm.length - 1;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (xNorm[mid] < targetNorm) lo = mid + 1;
            else hi = mid;
        }
        if (lo > 0 && Math.abs(xNorm[lo - 1] - targetNorm) < Math.abs(xNorm[lo] - targetNorm)) {
            return lo - 1;
        }
        return lo;
    }

    function bind(slot) {
        if (!slot || typeof slot.querySelectorAll !== 'function') return;
        slot.querySelectorAll('.tv-pnl-eq-wrap').forEach((wrap) => {
            const cid = wrap.getAttribute('data-curve-id');
            const entry = cid ? _curveRegistry.get(cid) : null;
            const plot = wrap.querySelector('.tv-pnl-eq-plot');
            const svg = plot && plot.querySelector('svg');
            const xhair = plot && plot.querySelector('.tv-pnl-eq-xhair');
            const dot = plot && plot.querySelector('.tv-pnl-eq-dot');
            const tip = plot && plot.querySelector('.tv-pnl-eq-tip');
            if (!entry || !plot || !svg || !xhair || !dot || !tip) return;

            const updateAtClientX = (clientX) => {
                const rect = svg.getBoundingClientRect();
                if (!(rect.width > 0)) return;
                const normX = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
                const idx = findNearestIdx(entry.model.xNorm, normX);
                const pt = entry.model.pts[idx];
                if (!pt) return;
                const svgX = (entry.model.xNorm[idx] * entry.W).toFixed(2);
                const svgY = (12 + ((entry.maxV - pt.eq) / entry.span) * (entry.H - 24)).toFixed(2);
                xhair.setAttribute('x1', svgX);
                xhair.setAttribute('x2', svgX);
                xhair.style.display = '';
                dot.setAttribute('cx', svgX);
                dot.setAttribute('cy', svgY);
                dot.style.display = '';

                const stamp = formatStamp(pt.tMs, entry.tzMode, entry.serverOffSec);
                const eqCol = pt.eq >= 0 ? '#089981' : '#f23645';
                const trCol = pt.net >= 0 ? '#089981' : '#f23645';
                const tradeLine = pt.tradeIdx > 0 && pt.sym
                    ? `<div style="color:#8b95a5;">#${pt.tradeIdx} · ${escHtml(pt.sym)} ${escHtml(pt.type)} · <strong style="color:${trCol};">${escHtml(fmtSigned(pt.net, entry.sym))}</strong></div>`
                    : `<div style="color:#8b95a5;">Start Baseline</div>`;
                const ddLine = pt.dd > 0.01
                    ? ` · <span style="color:#f23645;">DD -${escHtml(entry.sym)}${escHtml(Math.abs(pt.dd).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }))}</span>`
                    : '';
                tip.innerHTML = `<div style="font-weight:700;">${escHtml(stamp)} · <span style="color:${eqCol};">${escHtml(fmtSigned(pt.eq, entry.sym))}</span>${ddLine}</div>${tradeLine}`;
                tip.style.display = 'block';
                const onLeft = normX > 0.55;
                tip.style.left = onLeft ? '8px' : 'auto';
                tip.style.right = onLeft ? 'auto' : '8px';
            };

            const hide = () => {
                xhair.style.display = 'none';
                dot.style.display = 'none';
                tip.style.display = 'none';
            };

            svg.onmousemove = (e) => updateAtClientX(e.clientX);
            svg.onmouseleave = hide;
            svg.ontouchstart = (e) => { if (e.touches && e.touches[0]) updateAtClientX(e.touches[0].clientX); };
            svg.ontouchmove = (e) => { if (e.touches && e.touches[0]) updateAtClientX(e.touches[0].clientX); };
            svg.ontouchend = hide;
        });
    }

    global.TVEquityCurveInteractive = {
        buildCurveModel,
        renderHtml,
        bind
    };
})(typeof window !== 'undefined' ? window : globalThis);
