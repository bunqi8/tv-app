/**
 * Strategy-Only Analytics & Chart-vs-Headless Parity Auditor
 * -----------------------------------------------------------
 * Zero DOM/storage dependency for math functions (runs directly under `node --test`).
 * Provides insights NOT available in the Paper Trading tab:
 *   - Holding time distribution (avg / min / max), Signals/day, Expectancy,
 *     Long vs Short win-rate & avg PnL, Max Drawdown duration.
 *   - Exact data alignment (first/last bar vs first/last trade).
 *   - Live Parity Audit comparing TradingView chart-emitted `signals()` against
 *     `TVHeadlessPine` signals over the exact overlapping time window.
 */
(function (root) {
    'use strict';

    function fmtDuration(ms) {
        const s = Math.max(0, Math.round(Number(ms || 0) / 1000));
        if (s < 60) return `${s}s`;
        if (s < 3600) return `${Math.round(s / 60)}m`;
        if (s < 86400) {
            const h = Math.floor(s / 3600);
            const m = Math.round((s % 3600) / 60);
            return m > 0 ? `${h}h ${m}m` : `${h}h`;
        }
        return `${(s / 86400).toFixed(1)}d`;
    }

    function fmtDate(ms) {
        if (!(Number(ms) > 0)) return '—';
        try { return new Date(Number(ms)).toISOString().slice(0, 10); } catch (_) { return '—'; }
    }

    function isDailyOrHigherRes(res) {
        const s = String(res || '').trim().toUpperCase();
        return s === 'D' || s === '1D' || s === 'D1' || s === 'W' || s === '1W' || s === 'W1' || s === 'M' || s === '1M' || s === '1MO' || s === 'MN' || s === 'MN1' || s === 'DAY' || s === 'WEEK' || s === 'MONTH';
    }

    function isLegacyCounterChainId(cid) {
        return Boolean(cid && /^[A-Z]{1,6}\d+$/i.test(cid));
    }

    function sigParityKey(sig, dailyMode = false) {
        const act = String(sig.action || '').toUpperCase().trim();
        const t = Math.floor(Number(sig.time || 0));
        const cid = String(sig.chainId || '').trim();
        const idPart = (cid && !isLegacyCounterChainId(cid)) ? `|${cid}` : '';
        const tagPart = sig.tag ? `|${String(sig.tag).trim()}` : '';
        if (dailyMode && t > 0) {
            return `${new Date(t).toISOString().slice(0, 10)}|${act}${idPart}${tagPart}`;
        }
        return `${t}|${act}${idPart}${tagPart}`;
    }

    function compareSignals(chartSignals, headlessSignals, opts = {}) {
        const chart = Array.isArray(chartSignals) ? chartSignals.filter((s) => s && Number(s.time) > 0) : [];
        const head = Array.isArray(headlessSignals) ? headlessSignals.filter((s) => s && Number(s.time) > 0) : [];
        const dailyMode = Boolean(opts.dailyMode || isDailyOrHigherRes(opts.resolution));
        if (!chart.length || !head.length) {
            return {
                status: 'pending',
                dailyMode,
                chartCount: chart.length,
                headlessCount: head.length,
                overlapStartMs: 0,
                overlapEndMs: 0,
                overlapChart: 0,
                overlapHeadless: 0,
                matched: 0,
                matchPct: 0,
                missingInHeadless: 0,
                extraInHeadless: 0,
                priceDiffs: 0,
                maxPriceDiff: 0,
                samples: [],
            };
        }

        let minC = Infinity, maxC = -Infinity;
        for (let i = 0; i < chart.length; i++) {
            const t = Number(chart[i].time);
            if (t < minC) minC = t;
            if (t > maxC) maxC = t;
        }
        // On daily/higher bars allow ±24h padding so 00:00Z cache bars match 23:05Z TV session stamps
        const padMs = dailyMode ? 86400000 : 0;
        const minKey = dailyMode ? new Date(minC).toISOString().slice(0, 10) : '';
        const maxKey = dailyMode ? new Date(maxC).toISOString().slice(0, 10) : '';
        const cMap = new Map();
        for (let i = 0; i < chart.length; i++) cMap.set(sigParityKey(chart[i], dailyMode), chart[i]);
        const hMap = new Map();
        for (let i = 0; i < head.length; i++) {
            const s = head[i];
            const t = Number(s.time);
            if (dailyMode) {
                const dk = new Date(t).toISOString().slice(0, 10);
                if (dk >= minKey && dk <= maxKey) hMap.set(sigParityKey(s, true), s);
            } else if (t >= minC - padMs && t <= maxC + padMs) {
                hMap.set(sigParityKey(s, false), s);
            }
        }

        let matched = 0, missingInHeadless = 0, extraInHeadless = 0, priceDiffs = 0, maxPriceDiff = 0;
        const samples = [];
        for (const [k, cs] of cMap.entries()) {
            const hs = hMap.get(k);
            if (!hs) {
                missingInHeadless++;
                if (samples.length < 12) {
                    samples.push({ kind: 'chart_only', time: cs.time, action: cs.action, chartPrice: cs.price, headlessPrice: null });
                }
            } else {
                matched++;
                const diff = Math.abs(Number(cs.price || 0) - Number(hs.price || 0));
                if (diff > maxPriceDiff) maxPriceDiff = diff;
                if (diff > Math.max(1e-4, Math.abs(Number(cs.price || 0)) * 1e-6)) {
                    priceDiffs++;
                    if (samples.length < 12) {
                        samples.push({ kind: 'price_diff', time: cs.time, action: cs.action, chartPrice: cs.price, headlessPrice: hs.price, diff });
                    }
                }
            }
        }
        for (const [k, hs] of hMap.entries()) {
            if (!cMap.has(k)) {
                extraInHeadless++;
                if (samples.length < 12) {
                    samples.push({ kind: 'headless_only', time: hs.time, action: hs.action, chartPrice: null, headlessPrice: hs.price });
                }
            }
        }
        const denom = Math.max(1, cMap.size + extraInHeadless);
        const matchPct = Number(((matched / denom) * 100).toFixed(1));
        const status = (missingInHeadless === 0 && extraInHeadless === 0 && priceDiffs === 0) ? 'match' : 'drift';
        return {
            status,
            dailyMode,
            chartCount: chart.length,
            headlessCount: head.length,
            overlapStartMs: minC,
            overlapEndMs: maxC,
            overlapChart: cMap.size,
            overlapHeadless: hMap.size,
            matched,
            matchPct,
            missingInHeadless,
            extraInHeadless,
            priceDiffs,
            maxPriceDiff: Number(maxPriceDiff.toFixed(4)),
            samples,
        };
    }

    function computeStrategyInsights(simResult, cachedInfo = null) {
        const closed = (simResult && Array.isArray(simResult.closedChains)) ? simResult.closedChains : [];
        const open = (simResult && Array.isArray(simResult.openChains)) ? simResult.openChains : [];
        let holdSum = 0, holdCnt = 0, minHold = Infinity, maxHold = 0;
        let longN = 0, longW = 0, longSum = 0;
        let shortN = 0, shortW = 0, shortSum = 0;
        let firstSigMs = Infinity, lastSigMs = 0;
        for (let i = 0; i < closed.length; i++) {
            const c = closed[i];
            if (!c) continue;
            const st = Number(c.startTime || 0), en = Number(c.endTime || 0);
            if (st > 0 && st < firstSigMs) firstSigMs = st;
            if (en > lastSigMs) lastSigMs = en;
            if (st > 0 && en >= st) {
                const d = en - st;
                holdSum += d; holdCnt++;
                if (d < minHold) minHold = d;
                if (d > maxHold) maxHold = d;
            }
            const p = Number(c.netPnL || 0);
            if (c.direction === 'LONG') { longN++; longSum += p; if (p > 0) longW++; }
            else { shortN++; shortSum += p; if (p > 0) shortW++; }
        }
        for (let i = 0; i < open.length; i++) {
            const st = Number((open[i] && open[i].startTime) || 0);
            if (st > 0 && st < firstSigMs) firstSigMs = st;
            if (st > lastSigMs) lastSigMs = st;
        }
        if (firstSigMs === Infinity) firstSigMs = 0;
        const eq = (simResult && Array.isArray(simResult.equitySeries)) ? simResult.equitySeries : [];
        let peakEq = -Infinity, peakTime = 0, maxDdDurMs = 0;
        for (let i = 0; i < eq.length; i++) {
            const pt = eq[i];
            const val = Number(pt.equity || 0), t = Number(pt.time || 0);
            if (val >= peakEq) {
                if (peakTime > 0 && t > peakTime && (t - peakTime) > maxDdDurMs && val > peakEq) {
                    maxDdDurMs = t - peakTime;
                }
                peakEq = val; peakTime = t;
            } else if (peakTime > 0 && t > peakTime && (t - peakTime) > maxDdDurMs) {
                maxDdDurMs = t - peakTime;
            }
        }
        const spanDays = (firstSigMs > 0 && lastSigMs > firstSigMs) ? Math.max(1, (lastSigMs - firstSigMs) / 86400000) : 0;
        const firstBarMs = Number((cachedInfo && cachedInfo.startMs) || 0);
        const lastBarMs = Number((cachedInfo && cachedInfo.endMs) || 0);
        const idleWarmupDays = (firstBarMs > 0 && firstSigMs > firstBarMs) ? Math.round((firstSigMs - firstBarMs) / 86400000) : 0;
        const total = closed.length;
        return {
            totalChains: total,
            avgHoldMs: holdCnt ? holdSum / holdCnt : 0,
            minHoldMs: holdCnt && minHold !== Infinity ? minHold : 0,
            maxHoldMs: maxHold,
            signalsPerDay: spanDays > 0 ? Number(((total * 2) / spanDays).toFixed(2)) : 0,
            expectancy: total > 0 ? Number(((longSum + shortSum) / total).toFixed(2)) : 0,
            longCount: longN,
            longWinRate: longN ? Number(((longW / longN) * 100).toFixed(1)) : 0,
            longAvgPnL: longN ? Number((longSum / longN).toFixed(2)) : 0,
            shortCount: shortN,
            shortWinRate: shortN ? Number(((shortW / shortN) * 100).toFixed(1)) : 0,
            shortAvgPnL: shortN ? Number((shortSum / shortN).toFixed(2)) : 0,
            maxDdDurationMs: maxDdDurMs,
            firstBarMs,
            lastBarMs,
            firstSignalMs: firstSigMs,
            lastSignalMs: lastSigMs,
            idleWarmupDays,
            barsEvaluated: Number((cachedInfo && cachedInfo.barsCount) || 0),
        };
    }

    function summarizeSignals(signals, simOpts = null, strategyName = '') {
        const list = Array.isArray(signals) ? signals.filter((s) => s && Number(s.time) > 0) : [];
        let buy = 0, sell = 0, close = 0;
        let firstMs = Infinity, lastMs = 0;
        const dedup = new Map();
        for (const s of list) {
            const k = `${Math.floor(Number(s.time))}|${String(s.action || '').toUpperCase()}|${s.tag || ''}`;
            // Keep first emission so BUY/CLOSE pairs sharing a TV chainId stay aligned across lazy-load re-runs
            if (!dedup.has(k)) dedup.set(k, s);
        }
        const clean = Array.from(dedup.values()).sort((a, b) => a.time - b.time);
        for (const s of clean) {
            const a = String(s.action || '').toUpperCase();
            if (a === 'BUY') buy++; else if (a === 'SELL') sell++; else if (a === 'CLOSE' || a === 'EXIT' || a === 'CLOSE_LEG' || a === 'EXIT_LEG') close++;
            const t = Number(s.time);
            if (t < firstMs) firstMs = t;
            if (t > lastMs) lastMs = t;
        }
        let chains = null, netPnL = null;
        const TM = root.TVStrategyTesterMath;
        if (TM && typeof TM.simulateSignals === 'function' && clean.length) {
            try {
                const sim = TM.simulateSignals(String(strategyName || 'Compare'), clean, simOpts || { allowConcurrentChains: false, initialCapital: 100000, fixedLots: 0.01 });
                chains = (sim?.closedChains?.length || 0) + (sim?.openChains?.length || 0);
                netPnL = Number(sim?.summary?.netProfit ?? sim?.summary?.netPnL ?? 0);
            } catch (_) {}
        }
        return { count: clean.length, rawCount: list.length, dupes: list.length - clean.length, buy, sell, close, firstMs: firstMs === Infinity ? 0 : firstMs, lastMs, chains, netPnL };
    }

    function openParityModal(strategyName, parity, insights, compareCtx = null) {
        if (typeof document === 'undefined') return;
        const id = 'tv-parity-audit-modal';
        const old = document.getElementById(id);
        if (old) old.remove();
        const ov = document.createElement('div');
        ov.id = id;
        ov.style.cssText = 'position:fixed;inset:0;z-index:100120;background:rgba(15,23,42,.55);display:flex;align-items:center;justify-content:center;padding:12px;font-family:-apple-system,BlinkMacSystemFont,Roboto,sans-serif;';
        const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
        const cSum = compareCtx ? summarizeSignals(compareCtx.chartSignals, compareCtx.simOpts, strategyName) : null;
        const hSum = compareCtx ? summarizeSignals(compareCtx.headlessSignals, compareCtx.simOpts, strategyName) : null;
        const fmtPnl = (v) => v == null ? '—' : `${v >= 0 ? '+' : '−'}${compareCtx?.curSym || '$'}${Math.abs(v).toFixed(2)}`;
        const fmtCnt = (s) => `<b>${s.count}</b> (${s.buy}B/${s.sell}S/${s.close}X)${s.dupes > 0 ? ` <span style="color:#64748b;font-size:10px;">· ${s.dupes} dupes removed</span>` : ''}`;
        const cmpHtml = (cSum && hSum) ? `
            <table style="width:100%;border-collapse:collapse;font-size:11px;border:1px solid #e2e8f0;">
                <thead><tr style="background:#f1f5f9;text-align:left;"><th style="padding:5px 7px;">Metric</th><th style="padding:5px 7px;text-align:right;color:#1d4ed8;">TV Chart Rendered</th><th style="padding:5px 7px;text-align:right;color:#0f766e;">Headless Internal</th></tr></thead>
                <tbody>
                    <tr><td style="padding:4px 7px;border-top:1px solid #e2e8f0;">Unique Signals</td><td style="padding:4px 7px;text-align:right;border-top:1px solid #e2e8f0;">${fmtCnt(cSum)}</td><td style="padding:4px 7px;text-align:right;border-top:1px solid #e2e8f0;">${fmtCnt(hSum)}</td></tr>
                    <tr><td style="padding:4px 7px;border-top:1px solid #e2e8f0;">Signal Span</td><td style="padding:4px 7px;text-align:right;border-top:1px solid #e2e8f0;">${fmtDate(cSum.firstMs)} → ${fmtDate(cSum.lastMs)}</td><td style="padding:4px 7px;text-align:right;border-top:1px solid #e2e8f0;">${fmtDate(hSum.firstMs)} → ${fmtDate(hSum.lastMs)}</td></tr>
                    <tr><td style="padding:4px 7px;border-top:1px solid #e2e8f0;">Simulated Chains</td><td style="padding:4px 7px;text-align:right;border-top:1px solid #e2e8f0;"><b>${cSum.chains ?? '—'}</b></td><td style="padding:4px 7px;text-align:right;border-top:1px solid #e2e8f0;"><b>${hSum.chains ?? '—'}</b></td></tr>
                    <tr><td style="padding:4px 7px;border-top:1px solid #e2e8f0;">Simulated Net P&amp;L</td><td style="padding:4px 7px;text-align:right;border-top:1px solid #e2e8f0;"><b>${fmtPnl(cSum.netPnL)}</b></td><td style="padding:4px 7px;text-align:right;border-top:1px solid #e2e8f0;"><b>${fmtPnl(hSum.netPnL)}</b></td></tr>
                </tbody>
            </table>
        ` : '';
        const rows = (parity.samples || []).map((s) => `
            <tr>
                <td style="padding:4px 6px;">${esc(s.kind)}</td>
                <td style="padding:4px 6px;">${new Date(s.time).toISOString().replace('T', ' ').slice(0, 19)}</td>
                <td style="padding:4px 6px;"><b>${esc(s.action)}</b></td>
                <td style="padding:4px 6px;text-align:right;">${s.chartPrice != null ? Number(s.chartPrice).toFixed(2) : '—'}</td>
                <td style="padding:4px 6px;text-align:right;">${s.headlessPrice != null ? Number(s.headlessPrice).toFixed(2) : '—'}</td>
            </tr>
        `).join('');
        const statusColor = parity.status === 'match' ? '#059669' : (parity.status === 'drift' ? '#d97706' : '#475569');
        const statusLabel = parity.status === 'match'
            ? `Exact Match (${parity.matched}/${parity.overlapChart} · 100%)`
            : (parity.status === 'drift' ? `Drift Detected (${parity.matchPct}% match · ${parity.missingInHeadless} TV-only · ${parity.extraInHeadless} headless-only · ${parity.priceDiffs} price diffs)` : 'Waiting for both TV Chart & Headless signals to overlap');
        ov.innerHTML = `<div style="width:660px;max-width:96vw;background:#fff;color:#0f172a;border-radius:10px;border:1px solid #cbd5e1;box-shadow:0 20px 50px rgba(0,0,0,.3);overflow:hidden;">
            <div style="display:flex;justify-content:space-between;align-items:center;padding:10px 14px;border-bottom:1px solid #e2e8f0;background:#f8fafc;">
                <strong style="font-size:13px;">TV Chart vs Headless Comparison · ${esc(strategyName)}</strong>
                <div style="display:flex;gap:6px;align-items:center;">
                    ${compareCtx && typeof compareCtx.onRunHeadless === 'function' ? '<button type="button" id="tv-parity-run-hl" style="border:1px solid rgba(15,118,110,0.4);background:rgba(15,118,110,0.08);color:#0f766e;border-radius:5px;padding:2px 8px;cursor:pointer;font-size:11px;font-weight:700;">⟳ Run Headless Snapshot</button>' : ''}
                    <button type="button" id="tv-parity-close" style="border:1px solid #cbd5e1;background:#fff;border-radius:5px;padding:2px 8px;cursor:pointer;font-size:12px;">Close</button>
                </div>
            </div>
            <div style="padding:12px 14px;display:flex;flex-direction:column;gap:10px;font-size:11.5px;max-height:75vh;overflow-y:auto;">
                <div style="padding:8px 10px;border-radius:7px;background:#f8fafc;border:1px solid #e2e8f0;">
                    <div style="font-weight:700;color:${statusColor};">${esc(statusLabel)}</div>
                    <div style="color:#64748b;margin-top:3px;">Active Source: <b>${esc(compareCtx?.signalSource === 'tv_chart' ? 'TradingView Chart Only' : 'Headless (All Cached)')}</b> · Overlap: ${fmtDate(parity.overlapStartMs)} → ${fmtDate(parity.overlapEndMs)}${parity.dailyMode ? ' (UTC date)' : ''} · Max price diff: ${parity.maxPriceDiff}</div>
                </div>
                ${cmpHtml}
                <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;">
                    <div style="padding:7px;border:1px solid #e2e8f0;border-radius:6px;"><div style="color:#64748b;font-size:10px;">Avg Hold / Range</div><b>${fmtDuration(insights.avgHoldMs)}</b><div style="font-size:10px;color:#64748b;">${fmtDuration(insights.minHoldMs)} – ${fmtDuration(insights.maxHoldMs)}</div></div>
                    <div style="padding:7px;border:1px solid #e2e8f0;border-radius:6px;"><div style="color:#64748b;font-size:10px;">Long vs Short WR</div><b>${insights.longWinRate}% / ${insights.shortWinRate}%</b><div style="font-size:10px;color:#64748b;">${insights.longCount}L / ${insights.shortCount}S chains</div></div>
                    <div style="padding:7px;border:1px solid #e2e8f0;border-radius:6px;"><div style="color:#64748b;font-size:10px;">Max DD Duration</div><b>${fmtDuration(insights.maxDdDurationMs)}</b><div style="font-size:10px;color:#64748b;">${insights.signalsPerDay} sig/day · exp ${insights.expectancy}</div></div>
                </div>
                <div style="color:#475569;font-size:11px;"><b>Data Alignment:</b> ${insights.barsEvaluated > 0 ? `Bars ${fmtDate(insights.firstBarMs)} → ${fmtDate(insights.lastBarMs)} (${insights.barsEvaluated.toLocaleString()} bars)` : 'Bars: TV Chart only (click ⟳ Run Headless Snapshot for cache count)'} &nbsp;|&nbsp; Trades ${fmtDate(insights.firstSignalMs || cSum?.firstMs)} → ${fmtDate(insights.lastSignalMs || cSum?.lastMs)}${insights.idleWarmupDays > 0 ? ` (${insights.idleWarmupDays}d before first valid signal)` : ''}</div>
                ${rows ? `<table style="width:100%;border-collapse:collapse;font-size:11px;border:1px solid #e2e8f0;"><thead><tr style="background:#f1f5f9;text-align:left;"><th style="padding:4px 6px;">Type</th><th style="padding:4px 6px;">UTC Time</th><th style="padding:4px 6px;">Action</th><th style="padding:4px 6px;text-align:right;">Chart Px</th><th style="padding:4px 6px;text-align:right;">Headless Px</th></tr></thead><tbody>${rows}</tbody></table>` : (parity.status === 'pending' ? '<div style="color:#64748b;font-weight:600;">No overlap yet — click ⟳ Run Headless Snapshot above to compare TV Chart vs Headless.</div>' : '<div style="color:#059669;font-weight:600;">Zero mismatches in the overlapping window.</div>')}
            </div>
        </div>`;
        document.body.appendChild(ov);
        ov.querySelector('#tv-parity-close').onclick = () => ov.remove();
        ov.querySelector('#tv-parity-run-hl')?.addEventListener('click', async () => {
            const b = ov.querySelector('#tv-parity-run-hl');
            if (b) { b.disabled = true; b.textContent = 'Running…'; }
            await compareCtx.onRunHeadless();
        });
        ov.onclick = (e) => { if (e.target === ov) ov.remove(); };
    }

    function readChartStudyInputs(strategyName) {
        try {
            const ch = root.tvWidget?.activeChart?.();
            if (!ch || typeof ch.getAllStudies !== 'function' || typeof ch.getStudyById !== 'function') return {};
            const target = String(strategyName || '').trim().toLowerCase();
            const match = (ch.getAllStudies() || []).find((s) => s && String(s.name || '').trim().toLowerCase() === target);
            const vals = match?.id ? ch.getStudyById(match.id)?.getInputValues?.() : null;
            if (!Array.isArray(vals)) return {};
            const out = {};
            for (const it of vals) { if (it && it.id) out[it.id] = it.value; }
            return out;
        } catch (_) { return {}; }
    }

    const api = { isDailyOrHigherRes, fmtDuration, fmtDate, compareSignals, summarizeSignals, computeStrategyInsights, readChartStudyInputs, openParityModal };
    if (root) root.TVParityAudit = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
