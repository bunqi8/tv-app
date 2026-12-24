/**
 * Working Strategy Settings Tab (Zero `<head>` Bytes)
 * ---------------------------------------------------
 * Replaces the legacy read-only Settings dump with real interactive controls:
 *   - Execution Mode (Sequential / Overlapping) — synced with header toggle
 *   - Capital, Fixed Lots & Commission / Lot — live recalculate
 *   - Script Inputs (parsed from local `metainfo.inputs`) — Apply & Re-run
 *   - Target Lock, Range Preset, Reset Defaults, Save to Paper & Parity Audit
 */
(function (root) {
    'use strict';

    function esc(v) {
        return String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
    }

    function normTf(r) {
        const u = String(r || '').trim().toUpperCase();
        if (u === '1D' || u === 'D1' || u === 'DAY' || u === 'DAILY') return 'D';
        if (u === '1W' || u === 'W1' || u === 'WEEK' || u === 'WEEKLY') return 'W';
        if (u === '1MO' || u === '1MN' || u === 'MN1' || u === 'MN' || u === 'MONTH' || u === 'MONTHLY') return 'M';
        return u;
    }

    function fmtTf(r) {
        const u = normTf(r);
        if (!u) return '';
        if (u === 'D') return '1D';
        if (u === 'W') return '1W';
        if (u === 'M') return '1M';
        if (/^\d+$/.test(u)) {
            const m = Number(u);
            return m >= 60 && m % 60 === 0 ? `${m / 60}H` : `${m}m`;
        }
        return u;
    }

    function baseSym(s) {
        return String(s || '').trim().split(':').pop().toUpperCase();
    }

    function parseFeedRef(raw) {
        const s = String(raw || '').trim();
        if (!s) return { broker: '', server: '' };
        const up = s.toUpperCase();
        if (up.startsWith('MT5@')) return { broker: 'mt5', server: s.slice(4).trim() };
        if (up === 'MT5') return { broker: 'mt5', server: '' };
        if (up.startsWith('FYERS')) return { broker: 'fyers', server: '' };
        return { broker: '', server: s };
    }

    function fmtFeedTag(broker, server) {
        const b = String(broker || '').trim().toLowerCase();
        if (b === 'fyers') return 'FYERS';
        const srv = String(server || '').trim().replace(/^mt5@/i, '');
        if (srv) return srv;
        return b ? b.toUpperCase() : '';
    }

    function getTargetMismatchInfo(stratName, bridge, accIdOverride = '') {
        const accId = accIdOverride || bridge?.getSelectedAccountId?.(stratName) || '';
        const buf = bridge?.getBuffer?.(stratName) || null;
        const cfg = root.TVIndicatorStrategyStore?.getConfigSync?.(accId) || null;
        const sess = root.TVLiveSession?.getSession?.(stratName) || null;
        const pcEntry = accId ? (root.TVStrategyPlotController?.getEntry?.(accId) || null) : null;
        const stratSym = String(buf?.targetSym || pcEntry?.symbol || cfg?.boundSymbol || sess?.symbol || '').trim();
        const stratBase = baseSym(stratSym);
        const stratRes = normTf(buf?.targetRes || pcEntry?.res || cfg?.boundRes || sess?.res || '');
        const fromBuf = parseFeedRef(buf?.cachedInfo?.broker || buf?.targetBroker || '');
        const stratBroker = String(fromBuf.broker || cfg?.boundBroker || pcEntry?.broker || sess?.broker || '').trim().toLowerCase();
        const rawStratSrv = String(fromBuf.server || cfg?.boundServer || pcEntry?.server || sess?.server || '').trim().replace(/^mt5@/i, '');
        const stratServer = stratBroker === 'fyers' ? '' : rawStratSrv;
        let chartSym = '', chartRes = '';
        try {
            const ch = root.tvWidget?.activeChart?.();
            chartSym = String(ch?.symbol?.() || '').trim();
            chartRes = normTf(ch?.resolution?.() || '');
        } catch (_) {}
        const chartBase = baseSym(chartSym);
        const feed = root.TVIndicatorStrategyRunner?.getCurrentFeedMeta?.(chartSym) || { broker: '', server: '' };
        const chartBroker = String(feed.broker || '').trim().toLowerCase();
        const chartServer = chartBroker === 'fyers' ? '' : String(feed.server || '').trim().replace(/^mt5@/i, '');
        const diffSym = Boolean(stratBase && chartBase && stratBase !== chartBase);
        const diffRes = Boolean(stratRes && chartRes && stratRes !== chartRes);
        const diffBroker = Boolean(stratBroker && chartBroker && stratBroker !== chartBroker);
        const isMt5Scope = stratBroker === 'mt5' || chartBroker === 'mt5' || (!stratBroker && !chartBroker);
        const diffServer = Boolean(isMt5Scope && !diffBroker && stratServer && chartServer && stratServer.toLowerCase() !== chartServer.toLowerCase());
        const hasTarget = Boolean(stratBase || stratRes);
        const isMismatch = hasTarget && (diffSym || diffRes || diffServer || diffBroker);
        const reasons = [diffSym ? 'Symbol' : '', diffRes ? 'Timeframe' : '', (diffServer || diffBroker) ? 'Server' : ''].filter(Boolean);
        const sTag = fmtFeedTag(stratBroker, stratServer);
        const cTag = fmtFeedTag(chartBroker, chartServer);
        const stratLabel = [stratBase || '—', fmtTf(stratRes)].filter(Boolean).join(' · ') + (sTag ? ` (${sTag})` : '');
        const chartLabel = [chartBase || '—', fmtTf(chartRes)].filter(Boolean).join(' · ') + (cTag ? ` (${cTag})` : '');
        return { accId, stratSym, stratBase, stratRes, stratBroker, stratServer, chartSym, chartBase, chartRes, chartBroker, chartServer, diffSym, diffRes, diffServer, diffBroker, hasTarget, isMismatch, reasons, stratLabel, chartLabel };
    }

    async function applyTargetChange(stratName, bridge, next = {}, opts = {}) {
        const name = stratName || bridge?.getActiveStrategyName?.() || '';
        const buf = bridge?.getBuffer?.(name) || null;
        const accId = opts.accountId || bridge?.getSelectedAccountId?.(name) || '';
        const info = getTargetMismatchInfo(name, bridge, accId);
        const symbol = String(next.symbol || info.stratSym || info.chartSym || '').trim();
        const res = normTf(next.res || next.resolution || info.stratRes || info.chartRes || '5');
        const broker = String(next.broker != null ? next.broker : info.stratBroker).trim().toLowerCase();
        const server = broker === 'fyers' ? '' : String(next.server != null ? next.server : info.stratServer).trim().replace(/^mt5@/i, '');
        if (!symbol || !res) return false;
        const base = baseSym(symbol);
        const runMode = (bridge?.getRunMode?.(name)) || 'backtest';
        const srcMode = (bridge?.getSignalSource?.(name)) || 'headless';
        if (buf) {
            buf.targetSym = symbol;
            buf.targetRes = res;
            if (broker === 'mt5' && server) buf.targetBroker = `MT5@${server}`;
            else if (broker === 'fyers') buf.targetBroker = 'FYERS';
            else if (broker || server) buf.targetBroker = server ? `MT5@${server}` : broker;
            buf.locked = true;
        }
        if (accId && root.TVIndicatorStrategyStore?.saveConfig) {
            const cur = root.TVIndicatorStrategyStore.getConfigSync?.(accId) || {};
            await root.TVIndicatorStrategyStore.saveConfig(accId, { ...cur, indicatorName: name, boundSymbol: base, boundRes: res, boundBroker: broker || cur.boundBroker || '', boundServer: broker === 'fyers' ? '' : (server || cur.boundServer || '') });
        }
        if (accId && root.TVStrategyPlotController?.register) {
            const prevPlot = root.TVStrategyPlotController.getEntry?.(accId);
            root.TVStrategyPlotController.register({ accountId: accId, strategyName: name, symbol, res, broker: broker === 'fyers' ? 'FYERS' : (server ? `MT5@${server}` : broker), server, plotEnabled: prevPlot ? prevPlot.plotEnabled : (runMode !== 'backtest') });
        }
        const ls = root.TVLiveSession;
        if (runMode !== 'backtest' && ls?.getSession?.(name)) {
            const s = ls.getSession(name);
            ls.startSession?.(name, runMode, s.startedAtMs || Date.now(), { drawMarker: true, signalSource: srcMode, accountId: accId, symbol, res, broker, server });
        } else if (runMode === 'backtest' && srcMode !== 'tv_chart') {
            root.TVBacktestAutoSync?.register?.(name, { accountId: accId, symbol, res, signalSource: 'headless', lastBarCount: 0, lastSpanEndMs: 0 });
        }
        if (opts.switchChart) {
            const ch = root.tvWidget?.activeChart?.();
            if (ch) {
                if (baseSym(ch.symbol?.() || '') !== base && typeof ch.setSymbol === 'function') {
                    await new Promise((r) => { try { ch.setSymbol(symbol, () => r()); } catch (_) { r(); } setTimeout(r, 1500); });
                }
                if (normTf(ch.resolution?.() || '') !== res && typeof ch.setResolution === 'function') {
                    await new Promise((r) => { try { ch.setResolution(res, () => r()); } catch (_) { r(); } setTimeout(r, 1200); });
                }
            }
        }
        if (runMode === 'backtest' && srcMode !== 'tv_chart' && bridge?.runAllCachedForStrategy) {
            root.FyersAPI?.showToast?.(`Switching strategy to ${base} · ${fmtTf(res)} — re-running cached backtest…`, 'info', 2600);
            bridge.runAllCachedForStrategy(name, { symbol, res, resolution: res, force: true }).catch(() => {});
        } else {
            root.FyersAPI?.showToast?.(`Strategy target updated to ${base} · ${fmtTf(res)}`, 'success', 2400);
        }
        root.TVStratTabSession?.patchTabStrategy?.({ strategyName: name, symbol, res, broker, server });
        root.dispatchEvent?.(new CustomEvent('tv_strategy_chart_ctx_changed', { detail: { strategyName: name } }));
        return true;
    }

    function ensureMismatchCss() {
        if (typeof document === 'undefined' || !document || document.getElementById('tvss-mm-css')) return;
        const st = document.createElement('style');
        st.id = 'tvss-mm-css';
        st.textContent = `
            @keyframes tvssMmPulse { 0%,100%{opacity:1;transform:scale(1);} 50%{opacity:.42;transform:scale(.82);} }
            .tvss-mm-bar { display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;min-height:30px;padding:4px 12px;border-left:3px solid #d97706;border-bottom:1px solid rgba(217,119,6,0.42);background:rgba(245,158,11,0.14);color:#78350f;font-size:11px;line-height:1.25;box-sizing:border-box; }
            .tvss-mm-bar.is-dark { background:rgba(245,158,11,0.16);color:#fde68a;border-bottom-color:rgba(251,191,36,0.38); }
            .tvss-mm-dot { width:7px;height:7px;border-radius:50%;background:#d97706;flex-shrink:0;box-shadow:0 0 0 2px rgba(217,119,6,0.22);animation:tvssMmPulse 1.6s ease-in-out infinite; }
            .tvss-mm-bar.is-dark .tvss-mm-dot { background:#fbbf24;box-shadow:0 0 0 2px rgba(251,191,36,0.25); }
            .tvss-mm-chip { display:inline-flex;align-items:center;padding:1px 6px;border-radius:4px;font-weight:700;font-variant-numeric:tabular-nums;background:rgba(255,255,255,0.75);color:#78350f;border:1px solid rgba(217,119,6,0.35); }
            .tvss-mm-bar.is-dark .tvss-mm-chip { background:rgba(15,23,42,0.55);color:#fde68a;border-color:rgba(251,191,36,0.35); }
            .tvss-mm-chip.is-chart { color:#1e293b;border-color:rgba(15,23,42,0.18); }
            .tvss-mm-bar.is-dark .tvss-mm-chip.is-chart { color:#e2e8f0;border-color:rgba(148,163,184,0.32); }
            .tvss-mm-btn { height:21px;padding:0 8px;border-radius:5px;font-size:10.5px;font-weight:700;cursor:pointer;white-space:nowrap;border:1px solid rgba(217,119,6,0.5);background:#fff;color:#92400e; }
            .tvss-mm-bar.is-dark .tvss-mm-btn { background:rgba(15,23,42,0.7);color:#fde68a;border-color:rgba(251,191,36,0.45); }
            .tvss-mm-btn.is-primary { background:#d97706;color:#fff;border-color:transparent; }
            .tvss-mm-bar.is-dark .tvss-mm-btn.is-primary { background:#f59e0b;color:#111827; }
        `;
        document.head?.appendChild?.(st);
    }

    function renderMismatchBanner(info, stratName, bridge, accId) {
        if (!info || !info.isMismatch) return '';
        const isDark = Boolean(root.TVBrokerPanel?.getTheme?.()?.isDark);
        const diffTxt = info.reasons.join(' + ') || 'Data';
        const gotoLbl = (info.diffSym || info.diffServer || info.diffBroker)
            ? `${info.stratBase} · ${fmtTf(info.stratRes)}`
            : fmtTf(info.stratRes);
        const adoptLbl = (info.diffSym || info.diffServer || info.diffBroker)
            ? `${info.chartBase} · ${fmtTf(info.chartRes)}`
            : fmtTf(info.chartRes);
        return `<div class="tvss-mm-bar${isDark ? ' is-dark' : ''}" role="alert" aria-live="polite">
            <span style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;">
                <span class="tvss-mm-dot" aria-hidden="true"></span>
                <strong>${esc(diffTxt)} mismatch</strong>
                <span class="tvss-mm-chip" title="Strategy data target">Strategy: ${esc(info.stratLabel)}</span>
                <span style="opacity:.7;font-weight:700;">≠</span>
                <span class="tvss-mm-chip is-chart" title="Active chart symbol &amp; timeframe">Chart: ${esc(info.chartLabel)}</span>
            </span>
            <span style="display:inline-flex;align-items:center;gap:5px;flex-shrink:0;">
                <button type="button" class="tvss-mm-btn" id="tvss-mm-goto" title="Switch chart to match this strategy">Go ${esc(gotoLbl)} ↗</button>
                <button type="button" class="tvss-mm-btn is-primary" id="tvss-mm-adopt" title="Update this strategy to use the active chart symbol &amp; timeframe">Use Chart (${esc(adoptLbl)})</button>
            </span>
        </div>`;
    }

    function syncPersistentMismatchBar(slot, stratName, bridge, accId, onUpdated) {
        if (!slot) return null;
        ensureMismatchCss();
        const existing = slot.querySelector('#tvss-persistent-mm-bar');
        if (!stratName) { existing?.remove(); return null; }
        const info = getTargetMismatchInfo(stratName, bridge, accId);
        if (!info || !info.isMismatch) { existing?.remove(); return info; }
        const isDark = Boolean(root.TVBrokerPanel?.getTheme?.()?.isDark);
        const sig = `${isDark ? 1 : 0}|${info.reasons.join(',')}|${info.stratLabel}|${info.chartLabel}`;
        if (existing && existing.dataset.sig === sig) return info;
        const bar = existing || document.createElement('div');
        bar.id = 'tvss-persistent-mm-bar';
        bar.dataset.sig = sig;
        bar.style.flexShrink = '0';
        bar.innerHTML = renderMismatchBanner(info, stratName, bridge, accId);
        bindMismatchBanner(bar, info, stratName, bridge, onUpdated);
        if (!bar.isConnected) {
            const anchor = slot.querySelector('.tv-bp-subbar') || slot.querySelector('.tv-bp-subtabs');
            if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(bar, anchor.nextSibling);
            else slot.prepend(bar);
        }
        return info;
    }

    function bindMismatchBanner(el, info, stratName, bridge, onUpdated) {
        if (!el || !info) return;
        el.querySelector('#tvss-mm-goto')?.addEventListener('click', async () => {
            const ch = root.tvWidget?.activeChart?.();
            if (ch && root.TVHistJumpWindow?.clear && root._tvHistJumpWindow?.active) {
                try { root.TVHistJumpWindow.clear(ch, { restoreRange: false }); } catch (_) {}
            }
            if (info.accId && root.TVStrategyPlotController?.jumpToTarget && root.TVStrategyPlotController.getEntry?.(info.accId)) {
                await root.TVStrategyPlotController.jumpToTarget(info.accId);
            }
            const chNow = root.tvWidget?.activeChart?.() || ch;
            if (chNow) {
                if (info.stratSym && baseSym(chNow.symbol?.() || '') !== info.stratBase && typeof chNow.setSymbol === 'function') await new Promise((r) => { try { chNow.setSymbol(info.stratSym, () => r()); } catch (_) { r(); } setTimeout(r, 1500); });
                if (info.stratRes && normTf(chNow.resolution?.() || '') !== info.stratRes && typeof chNow.setResolution === 'function') await new Promise((r) => { try { chNow.setResolution(info.stratRes, () => r()); } catch (_) { r(); } setTimeout(r, 1200); });
            }
            if (typeof onUpdated === 'function') setTimeout(onUpdated, 220);
        });
        el.querySelector('#tvss-mm-adopt')?.addEventListener('click', async () => {
            await applyTargetChange(stratName, bridge, { symbol: info.chartSym, res: info.chartRes, broker: info.chartBroker, server: info.chartServer }, { accountId: info.accId, switchChart: false });
            if (typeof onUpdated === 'function') setTimeout(onUpdated, 200);
        });
    }

    function parseScriptInputsFromSource(src) {
        const text = String(src || '');
        if (!text) return [];
        if (root.TVHeadlessPine?.parseScriptInputsMeta) {
            try { return root.TVHeadlessPine.parseScriptInputsMeta(text); } catch (_) {}
        }
        try {
            const m = /\binputs\s*:\s*\[/.exec(text);
            if (!m) return [];
            const st = m.index + m[0].length - 1;
            let depth = 0, q = '', escCh = false, end = -1;
            for (let i = st; i < text.length; i++) {
                const ch = text[i];
                if (q) { if (escCh) escCh = false; else if (ch === '\\') escCh = true; else if (ch === q) q = ''; continue; }
                if (ch === '"' || ch === "'" || ch === '`') q = ch;
                else if (ch === '[') depth++;
                else if (ch === ']' && --depth === 0) { end = i; break; }
            }
            if (end <= st) return [];
            const raw = Function(`"use strict"; return (${text.slice(st, end + 1)});`)();
            return Array.isArray(raw) ? raw.filter((x) => x && x.id && !x.isHidden && (x.type === 'integer' || x.type === 'float' || x.type === 'bool' || x.type === 'text' || Array.isArray(x.options) || x.defval !== undefined)) : [];
        } catch (_) {
            return [];
        }
    }

    function parseScriptInputs(strategyName) {
        const hp = root.TVHeadlessPine;
        if (!hp || typeof hp.findLocalScriptSource !== 'function') return [];
        const src = hp.findLocalScriptSource(strategyName);
        return parseScriptInputsFromSource(src);
    }

    function resolveTvChartSpan(buf, sim) {
        let minMs = 0, maxMs = 0, barsCnt = 0;
        try {
            const ch = root.tvWidget?.activeChart?.();
            const bars = ch?._chartWidget?.model?.()?.mainSeries?.()?.bars?.();
            const sz = Number(bars?.size?.() || 0);
            if (sz > 0) {
                const fSec = Number(bars.first?.()?.value?.[0] || 0);
                const lSec = Number(bars.last?.()?.value?.[0] || 0);
                if (fSec > 0 && lSec > 0) { minMs = fSec * 1000; maxMs = lSec * 1000; barsCnt = sz; }
            }
        } catch (_) {}
        const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
        if (minMs > 0 && maxMs > 0) return `TV: ${iso(minMs)} → ${iso(maxMs)} · ${barsCnt.toLocaleString()}b`;
        const cs = Array.isArray(buf?.chartSignals) ? buf.chartSignals : [];
        if (cs.length) {
            let lo = Infinity, hi = 0;
            for (const s of cs) { const t = Number(s?.time || 0); if (t > 0 && t < lo) lo = t; if (t > hi) hi = t; }
            if (hi > 0 && lo < Infinity) return `TV: ${iso(lo)} → ${iso(hi)} · ${cs.length.toLocaleString()} sig`;
        }
        const dr = sim?.dateRange;
        if (dr?.firstTradeDateStr && dr?.lastTradeDateStr) return `TV: ${dr.firstTradeDateStr} → ${dr.lastTradeDateStr}`;
        return 'No TV bars yet';
    }

    function renderScriptInputField(inp, idx, saved) {
        const val = (saved && Object.prototype.hasOwnProperty.call(saved, inp.id))
            ? saved[inp.id]
            : ((saved && saved[idx] !== undefined) ? saved[idx] : inp.defval);
        const lbl = esc(inp.name || inp.id);
        const idAttr = `data-sinp-idx="${idx}" data-sinp-id="${esc(inp.id)}"`;
        if (inp.type === 'bool') {
            return `<label class="tvss-field" style="flex-direction:row;align-items:center;gap:6px;padding-top:14px;"><input type="checkbox" ${idAttr} data-sinp-type="bool"${val ? ' checked' : ''} style="width:14px;height:14px;margin:0;cursor:pointer;" /><span style="font-weight:600;line-height:1.2;">${lbl}</span></label>`;
        }
        if (Array.isArray(inp.options) && inp.options.length) {
            const optsHtml = inp.options.map((op) => `<option value="${esc(op)}"${String(op) === String(val) ? ' selected' : ''}>${esc(op)}</option>`).join('');
            return `<label class="tvss-field"><span>${lbl}</span><select ${idAttr} data-sinp-type="text" style="height:26px;padding:0 6px;border-radius:6px;border:1px solid #cbd5e1;background:#fff;color:#0f172a;font-size:11.5px;">${optsHtml}</select></label>`;
        }
        if (inp.type === 'text') {
            return `<label class="tvss-field"><span>${lbl}</span><input type="text" ${idAttr} data-sinp-type="text" value="${esc(val ?? '')}" /></label>`;
        }
        const step = inp.type === 'integer' ? '1' : 'any';
        return `<label class="tvss-field"><span>${lbl}</span><input type="number" step="${step}" ${idAttr} data-sinp-type="${inp.type === 'integer' ? 'integer' : 'float'}" value="${esc(val)}" /></label>`;
    }

    function applyInputsToChartStudy(strategyName, nextInputs) {
        try {
            const ch = root.tvWidget?.activeChart?.();
            if (!ch?.getAllStudies || !ch?.getStudyById) return false;
            const want = String(strategyName || '').trim().toLowerCase();
            const match = (ch.getAllStudies() || []).find((s) => s && String(s.name || '').trim().toLowerCase() === want);
            if (!match?.id) return false;
            const api = ch.getStudyById(match.id);
            if (!api || typeof api.setInputValues !== 'function') return false;
            const curVals = typeof api.getInputValues === 'function' ? (api.getInputValues() || []) : [];
            const patch = curVals.map((item) => (
                item && Object.prototype.hasOwnProperty.call(nextInputs, item.id)
                    ? { ...item, value: nextInputs[item.id] }
                    : item
            ));
            if (!patch.length) return false;
            api.setInputValues(patch);
            return true;
        } catch (_) {
            return false;
        }
    }

    function render(body, bridge, explicitStrategyName) {
        if (!body || !bridge) return;
        const name = explicitStrategyName || bridge.getActiveStrategyName?.() || '';
        const buf = bridge.getBuffer?.(name), opts = bridge.getViewOpts?.(name) || { allowConcurrentChains: false, rangePreset: 'default', initialCapital: 100000, fixedLots: 0.01, commissionPerLot: 0, inputs: {} };
        const allScriptInputs = parseScriptInputs(name), cp = root.TVChainProtocol;
        const scriptInputs = allScriptInputs.filter((inp) => inp && !inp.isHidden && !(cp?.isGlobalPolicyInput && cp.isGlobalPolicyInput(inp)));
        const isTemp = bridge.getSelectedAccountId?.(name) === bridge.SANDBOX_ID;
        const locked = Boolean(buf && (buf.locked || buf.standalone));
        const curMode = opts.allowConcurrentChains ? 'concurrent' : 'sequential';
        const maxPar = Math.max(1, Math.min(20, Math.round(Number(opts.maxConcurrentChains || cp?.DEFAULT_MAX_PARALLEL || 5))));
        const legendTxt = cp?.formatMarkerLegendText ? cp.formatMarkerLegendText() : '+ Start · ▲ Long · ▼ Short · ● Leg Exit · ● TP · ✕ SL';

        const accIdEarly = String(root.TVBrokerPanel?.inspectedPaperAccountId || root.PaperTrading?.getTabAccountId?.() || buf?.tempAccountId || bridge.getSelectedAccountId?.(name) || '');
        const sim = accIdEarly.startsWith('paper_temp_') ? (root.TVTempPaper?.getActiveSim?.(accIdEarly) ?? null) : (root.StrategyEngine?.resultsByStrategy?.get?.(name) || null);
        const runMode = (bridge.getRunMode && bridge.getRunMode(name)) || 'backtest';
        const isLiveOrRep = runMode === 'live' || runMode === 'replay';
        const ls = root.TVLiveSession;
        const sess = isLiveOrRep ? (ls?.getSession?.(name, accIdEarly) || null) : null;
        const dr = sim?.dateRange || null;
        const srcMode = (accIdEarly.startsWith('paper_temp_') && root.TVTempPaper?.getActiveView?.(accIdEarly)?.signalSource) || bridge.getSignalSource?.(name) || 'headless';
        const isTvOnly = isLiveOrRep || srcMode === 'tv_chart';
        const barInfo = (accIdEarly.startsWith('paper_temp_') && root.TVTempPaper?.getActiveCachedInfo?.(accIdEarly)) || buf?.cachedInfo || null;
        const barCnt = Number(barInfo?.barsCount || sim?.dateWindow?.barsCount || 0);
        const spanTxt = isLiveOrRep
            ? `TV Chart · ${(buf?.chartSignals || []).length.toLocaleString()} sig`
            : (isTvOnly
                ? resolveTvChartSpan(buf, sim)
                : ((dr && dr.firstBarDateStr)
                    ? `${dr.startDateStr} → ${dr.endDateStr}${barCnt ? ` · ${barCnt.toLocaleString()}b` : ''}`
                    : (sim?.dateWindow?.startMs > 0 ? `${new Date(sim.dateWindow.startMs).toISOString().slice(0, 10)} → ${new Date(sim.dateWindow.endMs).toISOString().slice(0, 10)}` : 'No bars yet')));
        const curRange = String(opts.rangePreset || 'default').toLowerCase();
        const rangeBtnsHtml = isLiveOrRep ? '' : ['default', '1y', '6m', '3m', '1m'].map((rp) => {
            const lbl = rp === 'default' ? 'All' : rp.toUpperCase();
            return `<button type="button" class="tvsp-rbtn ${curRange === rp ? 'active' : ''}" data-rp="${rp}">${lbl}</button>`;
        }).join('');
        const filtered = (isLiveOrRep && ls && sim)
            ? ls.filterChains(name, sim.openChains, sim.closedChains)
            : { open: sim?.openChains || [], closed: sim?.closedChains || [], hiddenCount: 0 };
        const totTrades = filtered.closed.length + filtered.open.length;
        const sum = sim?.summary || {};
        const showHistKpis = !isLiveOrRep || totTrades > 0;
        const wrVal = showHistKpis ? (sum.winRate ?? sim?.metrics?.winRatePct) : null;
        const pfVal = showHistKpis ? (sum.profitFactor ?? sim?.metrics?.profitFactor) : null;
        const netProfit = Number(sum.netProfit || 0);
        const wr = wrVal != null ? `${Number(wrVal).toFixed(1)}%` : '—';
        const pf = pfVal != null ? Number(pfVal).toFixed(2) : '—';
        const chainsKpi = sim ? `${filtered.closed.length}${filtered.open.length ? `+${filtered.open.length}` : ''}` : '—';
        const preNote = (isLiveOrRep && filtered.hiddenCount > 0) ? ` · ${filtered.hiddenCount} pre-start` : '';

        const accId = bridge.getSelectedAccountId?.(name) || '', inspId = String(root.TVBrokerPanel?.inspectedPaperAccountId || root.PaperTrading?.getTabAccountId?.() || buf?.tempAccountId || accId || '');
        const bm = root.TVStrategySnapshotStore?.resolveBoundMetaSync?.(inspId) || null, cfgNow = root.TVIndicatorStrategyStore?.getConfigSync?.(inspId || accId) || null;
        const tInfo = getTargetMismatchInfo(name, bridge, inspId || accId);
        let lockSym = tInfo.stratSym || buf?.targetSym || bm?.symbol || cfgNow?.boundSymbol || sess?.symbol || '';
        if (!lockSym) { try { lockSym = root.tvWidget?.activeChart?.()?.symbol?.() || ''; } catch (_) {} }
        const curTf = tInfo.stratRes || bm?.res || tInfo.chartRes || '5', tfChoices = ['1', '2', '3', '5', '10', '15', '30', '45', '60', '120', '180', '240', 'D', 'W', 'M'];
        if (curTf && !tfChoices.includes(curTf)) tfChoices.unshift(curTf);
        const tfOptsHtml = tfChoices.map((tf) => `<option value="${esc(tf)}"${tf === curTf ? ' selected' : ''}>${esc(fmtTf(tf))}</option>`).join('');
        const symShort = String(lockSym || '').split(':').pop().trim(), lockShort = [symShort, fmtTf(curTf)].filter(Boolean).join(' · '), lockLabel = locked ? (lockShort ? `\u{1F512} ${esc(lockShort)}` : '\u{1F512} Locked') : '\u{21BB} Follow Chart';
        const paperAcc = (inspId && inspId !== bridge.SANDBOX_ID) ? (root.PaperTrading?.getAccountById?.(inspId) || null) : null, effCur = bm?.currency || bridge.resolveDisplayCurrency?.(name, inspId) || 'USD', effBrk = bm?.brokerKey || tInfo.stratBroker || '', effSrv = bm?.server || tInfo.stratServer || '';
        const effAcc = paperAcc ? { ...paperAcc, currency: effCur, boundBrokerKey: effBrk || paperAcc.boundBrokerKey || '', boundServer: effSrv || paperAcc.boundServer || '' } : ((effSrv || effBrk) ? { boundBrokerKey: effBrk || 'mt5', boundServer: effSrv, currency: effCur } : null);
        let brokerDefaults = root.TVBrokerDefaults?.resolveFromWindow?.(lockSym, effAcc) || { curSym: effCur === 'INR' ? '₹' : '$', minLot: 0.01, lotStep: 0.01, defaultLots: 0.01, commissionPerLot: 0, spreadPips: 0, liveSpreadPips: 0, lotUnitLabel: 'lots', summaryText: 'Inferred defaults' };
        const pinMeta = root.TVStrategySnapshotManager?.getPinnedFees?.(inspId, isTvOnly ? 'tv_chart' : 'headless', runMode);
        if (pinMeta?.specSource === 'mt5_spec' && (brokerDefaults.source === 'paper_spec' || brokerDefaults.source === 'inferred')) {
            brokerDefaults = { ...brokerDefaults, contractSize: pinMeta.contractSize || 100, minLot: pinMeta.fixedLots || 0.01, lotStep: 0.01, defaultLots: pinMeta.fixedLots || 0.01, source: 'mt5_spec', summaryText: `${(effSrv || 'MT5').replace(/-DEMO|-REAL/i, '').toUpperCase()} · ${pinMeta.contractSize || 100}/lot · Min ${pinMeta.fixedLots || 0.01} · 1:${brokerDefaults.leverage || 100} · ${effCur}` };
        }

        const isRec = Boolean(root.TVChunkRecorder?.isRecording?.());
        const actionBtnsHtml = isLiveOrRep
            ? ''
            : (isTvOnly
                ? `<button type="button" id="tvss-load-older" class="tvsp-rbtn accent" title="Scroll chart left to load older candles &amp; signals">« Load Older</button><button type="button" id="tvss-grab-tv" class="tvsp-rbtn" title="Re-scan plotted study on currently loaded chart bars">⟳ Grab TV</button>${isRec ? '<button type="button" id="tvss-rec-stop" class="tvsp-rbtn bad">Stop Rec</button>' : '<button type="button" id="tvss-rec-tv" class="tvsp-rbtn" title="Record native TV signals chunk-by-chunk from cache">Rec Chunks</button>'}`
                : '<button type="button" id="tvss-rerun-all" class="tvsp-rbtn accent">⟳ Run All Cached</button>');

        const we = root.TVWarmupEstimator;
        const srcCode = root.TVHeadlessPine?.findLocalScriptSource?.(name) || '';
        const warmMeta = we?.estimateStrategyWarmup ? we.estimateStrategyWarmup(srcCode, opts.inputs || null, { inputDefs: allScriptInputs }) : null;
        const loadedForWarm = isTvOnly ? (() => { try { return Number(root.tvWidget?.activeChart?.()?._chartWidget?.model?.()?.mainSeries?.()?.bars?.()?.size?.() || 0); } catch (_) { return 0; } })() : barCnt;
        const warmupBadge = (we?.evaluateLoadedBars && warmMeta) ? we.evaluateLoadedBars(warmMeta, loadedForWarm) : null;

        const spui = root.TVStrategyPanelUI;
        spui?.injectStyles?.();
        if (spui?.renderPanelHtml) {
            const isPers = Boolean(root.TVStrategySnapshotStore?.isPersistentSandboxId?.(buf?.tempAccountId || accId));
            const pinSp = root.TVStrategySnapshotManager?.getPinnedFees?.(buf?.tempAccountId || accId, isTvOnly ? 'tv_chart' : 'headless')?.spreadPips ?? 0;
            body.innerHTML = spui.renderPanelHtml({
                includeTopBar: false, name, opts, allScriptInputs, scriptInputs, isTemp, isPersistent: isPers, pinnedSpread: pinSp, locked,
                curMode, maxPar, legendTxt, spanTxt, rangeBtnsHtml, tfOptsHtml, actionBtnsHtml, isLiveOrRep, chainsKpi, wr, pf, netProfit, hasSim: Boolean(sim), lockLabel, brokerDefaults, warmupBadge,
                statusText: `${totTrades} ${isLiveOrRep ? 'live' : 'total'} trades${preNote} · Sizing recalculates instantly · Param edits rerun bars.`,
            });
            root.TVRangeCacheBar?.renderInto?.(body.querySelector('#tv-rcb-mount'), { name, bridge, accId: inspId });
        } else { body.innerHTML = `<div class="tvss-hint">Loading Strategy UI…</div>`; }

        const waitAndResetChart = () => {
            const run = (attempt) => {
                if (Number(root._tvGetBarsInFlight || 0) > 0 && attempt < 16) {
                    setTimeout(() => run(attempt + 1), 250);
                    return;
                }
                try { root.tvWidget?.activeChart?.()?.resetData?.(); } catch (_) {}
            };
            run(0);
        };

        const syncModeBtns = (isCon) => {
            body.querySelectorAll('.tvss-seg button').forEach((b) => {
                b.classList.toggle('active', (b.getAttribute('data-mode') === 'concurrent') === isCon);
            });
            document.getElementById('st-mode-btn-seq')?.classList.toggle('active', !isCon);
            document.getElementById('st-mode-btn-seq')?.classList.toggle('seq', !isCon);
            document.getElementById('st-mode-btn-con')?.classList.toggle('active', isCon);
        };

        const syncPolicyAcrossTargets = (isCon, nextMax) => {
            opts.allowConcurrentChains = Boolean(isCon);
            opts.maxConcurrentChains = Math.max(1, Math.min(20, Math.round(Number(nextMax || opts.maxConcurrentChains || 5))));
            cp?.saveGlobalPolicy?.(opts);
            const mw = body.querySelector('#tvss-maxpar-wrap');
            if (mw) mw.style.display = opts.allowConcurrentChains ? 'inline-flex' : 'none';
            if (root.StrategyTesterUI) { root.StrategyTesterUI._chainsPage = 0; root.StrategyTesterUI._tradesPage = 0; }
            const cfgId = bridge.getSelectedAccountId?.(name);
            const curCfg = cfgId ? root.TVIndicatorStrategyStore?.getConfigSync?.(cfgId) : null;
            if (curCfg && root.TVIndicatorStrategyStore?.saveConfig) {
                root.TVIndicatorStrategyStore.saveConfig(cfgId, { ...curCfg, chainMode: opts.allowConcurrentChains ? 'concurrent' : 'sequential', maxConcurrentChains: opts.maxConcurrentChains }).catch(() => {});
            }
            const resPlot = cp?.applyPolicyToChartStudy?.(name, opts, allScriptInputs);
            if (resPlot?.changed && isTvOnly) {
                if (buf) { buf.chartSignals = []; buf.chartSeen = new Set(); buf.signals = []; buf.seen = new Set(); }
                waitAndResetChart();
            } else if (!isTvOnly && resPlot && cp?.buildLegacyPolicyOverrides && Object.keys(cp.buildLegacyPolicyOverrides(allScriptInputs, opts)).length) {
                bridge.runAllCachedForStrategy?.(name, { force: true });
            } else {
                bridge.recalculate(name);
            }
        };

        body.querySelectorAll('.tvss-seg button').forEach((btn) => {
            btn.onclick = (e) => {
                e.stopPropagation();
                const isCon = btn.getAttribute('data-mode') === 'concurrent';
                syncModeBtns(isCon);
                syncPolicyAcrossTargets(isCon, opts.maxConcurrentChains);
                root.FyersAPI?.showToast?.(`Global Chain Mode: ${isCon ? `Overlapping (max ${opts.maxConcurrentChains})` : 'Sequential (1 chain)'}`, 'info', 2200);
            };
        });
        const applyRiskPolicy = (nextTpMode, nextTpRrRaw, nextSlMode, nextSlRrRaw, preferSl = false) => {
            const tpHelper = root.TVChainTpOverride;
            const norm = tpHelper?.normalizeTpPolicy
                ? tpHelper.normalizeTpPolicy({ tpMode: nextTpMode, tpRr: nextTpRrRaw, slMode: nextSlMode, slRr: nextSlRrRaw, preferSl })
                : (() => {
                    let tm = nextTpMode === 'manual' ? 'manual' : 'auto';
                    let sm = nextSlMode === 'manual' ? 'manual' : 'auto';
                    if (tm === 'manual' && sm === 'manual') { if (preferSl) tm = 'auto'; else sm = 'auto'; }
                    return { tpMode: tm, tpRr: Math.max(0.01, Math.min(50, Number(nextTpRrRaw) || 1)), slMode: sm, slRr: Math.max(0.01, Math.min(50, Number(nextSlRrRaw) || 1)) };
                })();
            opts.tpMode = norm.tpMode;
            opts.tpRr = norm.tpRr;
            opts.slMode = norm.slMode;
            opts.slRr = norm.slRr;
            body.querySelectorAll('.tvss-tp-seg button').forEach((b) => b.classList.toggle('active', b.getAttribute('data-tpmode') === norm.tpMode));
            body.querySelectorAll('.tvss-sl-seg button').forEach((b) => b.classList.toggle('active', b.getAttribute('data-slmode') === norm.slMode));
            const tpWrap = body.querySelector('#tvss-tp-rr-wrap');
            if (tpWrap) tpWrap.style.display = norm.tpMode === 'manual' ? 'inline-flex' : 'none';
            const slWrap = body.querySelector('#tvss-sl-rr-wrap');
            if (slWrap) slWrap.style.display = norm.slMode === 'manual' ? 'inline-flex' : 'none';
            const tpInp = body.querySelector('#tvss-tp-rr'); if (tpInp) tpInp.value = String(norm.tpRr);
            const slInp = body.querySelector('#tvss-sl-rr'); if (slInp) slInp.value = String(norm.slRr);
            root.TVStratTabSession?.patchTabStrategy?.({ strategyName: name, tpMode: norm.tpMode, tpRr: norm.tpRr, slMode: norm.slMode, slRr: norm.slRr });
            const fmtR = (v) => tpHelper?.formatRr ? tpHelper.formatRr(v) : `1:${v}`;
            const label = norm.tpMode === 'manual' ? `Manual TP ${fmtR(norm.tpRr)} (SL Auto)` : (norm.slMode === 'manual' ? `Manual SL ${fmtR(norm.slRr)} (TP Auto)` : 'TP/SL Auto (strategy code)');
            if (isTvOnly) {
                root.FyersAPI?.showToast?.(norm.tpMode === 'manual' || norm.slMode === 'manual' ? `Saved ${label} (applies in Headless mode)` : label, 'info', 2600);
                return;
            }
            bridge.runAllCachedForStrategy?.(name, { force: true });
            root.FyersAPI?.showToast?.(`${label} — re-running…`, 'info', 2200);
        };
        body.querySelectorAll('.tvss-tp-seg button').forEach((btn) => {
            btn.onclick = (e) => {
                e.stopPropagation();
                const m = btn.getAttribute('data-tpmode');
                applyRiskPolicy(m, body.querySelector('#tvss-tp-rr')?.value || opts.tpRr || 1, m === 'manual' ? 'auto' : opts.slMode, body.querySelector('#tvss-sl-rr')?.value || opts.slRr || 1, false);
            };
        });
        body.querySelector('#tvss-tp-rr')?.addEventListener('change', (e) => {
            e.stopPropagation();
            applyRiskPolicy('manual', e.target.value, 'auto', body.querySelector('#tvss-sl-rr')?.value || opts.slRr || 1, false);
        });
        body.querySelectorAll('.tvss-sl-seg button').forEach((btn) => {
            btn.onclick = (e) => {
                e.stopPropagation();
                const m = btn.getAttribute('data-slmode');
                applyRiskPolicy(m === 'manual' ? 'auto' : opts.tpMode, body.querySelector('#tvss-tp-rr')?.value || opts.tpRr || 1, m, body.querySelector('#tvss-sl-rr')?.value || opts.slRr || 1, true);
            };
        });
        body.querySelector('#tvss-sl-rr')?.addEventListener('change', (e) => {
            e.stopPropagation();
            applyRiskPolicy('auto', body.querySelector('#tvss-tp-rr')?.value || opts.tpRr || 1, 'manual', e.target.value, true);
        });
        body.querySelector('#tvss-maxpar')?.addEventListener('change', (e) => {
            e.stopPropagation();
            const v = Math.max(1, Math.min(20, Math.round(Number(e.target.value) || 5)));
            e.target.value = String(v);
            syncPolicyAcrossTargets(opts.allowConcurrentChains, v);
        });
        body.querySelector('#tvss-broker-defaults')?.addEventListener('click', (e) => {
            e.stopPropagation();
            opts._sizingCustom = false;
            opts.fixedLots = brokerDefaults.defaultLots || 0.01;
            opts.commissionPerLot = brokerDefaults.commissionPerLot || 0;
            opts.spreadPips = brokerDefaults.spreadPips || 0;
            opts.slippagePips = brokerDefaults.slippagePips || 0;
            opts.swapPerLotPerDay = brokerDefaults.swapPerLotPerDay || 0;
            opts.coverFeesInTp = false; opts.coverSpread = true; opts.coverSlippage = true; opts.coverCommission = true; opts.coverSwap = true; opts.coverBeTp = true;
            bridge.recalculate(name);
            render(body, bridge, name);
            root.FyersAPI?.showToast?.(`Applied broker defaults: ${brokerDefaults.summaryText}`, 'success', 2200);
        });

        const refreshLiveWarmup = () => {
            if (!we?.estimateStrategyWarmup || !we?.evaluateLoadedBars) return;
            const liveInp = {};
            body.querySelectorAll('[data-sinp-idx]').forEach((el) => {
                const id = el.getAttribute('data-sinp-id') || '';
                const tp = el.getAttribute('data-sinp-type') || 'float';
                if (!id) return;
                liveInp[id] = tp === 'bool' ? Boolean(el.checked) : (tp === 'text' ? String(el.value ?? '') : Number(el.value));
            });
            const evalW = we.evaluateLoadedBars(we.estimateStrategyWarmup(srcCode, liveInp, { inputDefs: allScriptInputs }), loadedForWarm);
            const pill = body.querySelector('#tvss-warmup-pill');
            if (pill) { pill.className = `tvsp-warm ${evalW.level}`; pill.textContent = evalW.shortText; pill.title = evalW.tooltip; }
        };
        body.querySelectorAll('[data-sinp-idx]').forEach((el) => {
            const onParamEdit = () => { refreshLiveWarmup(); const ab = body.querySelector('#tvss-apply'); if (ab) ab.textContent = 'Apply & Full Rerun'; };
            el.addEventListener('input', onParamEdit);
            el.addEventListener('change', onParamEdit);
        });
        body.querySelector('#tvss-use-live-spread')?.addEventListener('click', (e) => {
            e.preventDefault(); e.stopPropagation();
            const liveVal = Number(e.currentTarget.getAttribute('data-live-sp') || 0);
            const spIn = body.querySelector('#tvss-spread');
            if (spIn && liveVal > 0) { spIn.value = String(liveVal); const st = body.querySelector('#tvss-status'); if (st) st.textContent = `Live spread ${liveVal}p staged — click Apply Sizing to pin.`; }
        });

        const prevFeeSig = `${opts.coverFeesInTp ? 1 : 0}${opts.coverSpread !== false ? 1 : 0}${opts.coverSlippage !== false ? 1 : 0}${opts.coverCommission !== false ? 1 : 0}${opts.coverSwap !== false ? 1 : 0}${opts.coverBeTp !== false ? 1 : 0}:${opts.spreadPips || 0}:${opts.slippagePips || 0}:${opts.commissionPerLot || 0}:${opts.swapPerLotPerDay || 0}`;
        body.querySelector('#tvss-cover-fees')?.addEventListener('change', (e) => {
            const sub = body.querySelector('#tvss-cov-subs'); if (sub) sub.style.display = e.target.checked ? 'inline-flex' : 'none';
        });
        body.querySelector('#tvss-apply').onclick = (e) => {
            e.stopPropagation();
            const rawLots = Number(body.querySelector('#tvss-lots').value);
            const roundedLots = root.TVBrokerDefaults?.roundToLotStep
                ? root.TVBrokerDefaults.roundToLotStep(rawLots, brokerDefaults.minLot, brokerDefaults.lotStep, brokerDefaults.maxLot)
                : Math.max(0.0001, rawLots || 0.01);
            opts.initialCapital = Math.max(10, Number(body.querySelector('#tvss-cap').value) || 100000);
            opts.fixedLots = roundedLots;
            opts.commissionPerLot = Math.max(0, Number(body.querySelector('#tvss-comm').value) || 0);
            opts.spreadPips = Math.max(0, Number(body.querySelector('#tvss-spread')?.value) || 0);
            opts.slippagePips = Math.max(0, Number(body.querySelector('#tvss-slip')?.value) || 0);
            opts.swapPerLotPerDay = Number(body.querySelector('#tvss-swap')?.value) || 0;
            opts.coverFeesInTp = Boolean(body.querySelector('#tvss-cover-fees')?.checked);
            opts.coverSpread = Boolean(body.querySelector('#tvss-cov-spread')?.checked ?? true);
            opts.coverSlippage = Boolean(body.querySelector('#tvss-cov-slip')?.checked ?? true);
            opts.coverCommission = Boolean(body.querySelector('#tvss-cov-comm')?.checked ?? true);
            opts.coverSwap = Boolean(body.querySelector('#tvss-cov-swap')?.checked ?? true);
            opts.coverBeTp = Boolean(body.querySelector('#tvss-cov-be')?.checked ?? true);
            const nextFeeSig = `${opts.coverFeesInTp ? 1 : 0}${opts.coverSpread ? 1 : 0}${opts.coverSlippage ? 1 : 0}${opts.coverCommission ? 1 : 0}${opts.coverSwap ? 1 : 0}${opts.coverBeTp ? 1 : 0}:${opts.spreadPips}:${opts.slippagePips}:${opts.commissionPerLot}:${opts.swapPerLotPerDay}`;
            const feeTpChanged = nextFeeSig !== prevFeeSig && (opts.coverFeesInTp || prevFeeSig.startsWith('1'));
            opts._sizingCustom = true;
            const lotsEl = body.querySelector('#tvss-lots');
            if (lotsEl) lotsEl.value = String(roundedLots);
            const nextInputs = {};
            let inputsChanged = false;
            let signalInputsChanged = false;
            const isVisOnly = (id, grp) => root.TVStrategyRunCache?.isVisualOrSimOnlyInput
                ? root.TVStrategyRunCache.isVisualOrSimOnlyInput({ id, group: grp })
                : (/^in_show/i.test(id) || id === 'in_pastCount' || id === 'in_execMode' || id === 'in_maxOverlap' || String(grp || '').toLowerCase() === 'clean ui');
            body.querySelectorAll('[data-sinp-idx]').forEach((el) => {
                const idx = Number(el.getAttribute('data-sinp-idx'));
                const id = el.getAttribute('data-sinp-id') || '';
                const tp = el.getAttribute('data-sinp-type') || 'float';
                const def = allScriptInputs.find((d) => d && d.id === id);
                let val;
                if (tp === 'bool') val = Boolean(el.checked);
                else if (tp === 'text') val = String(el.value ?? '');
                else {
                    val = Number(el.value);
                    if (!Number.isFinite(val)) return;
                    if (tp === 'integer') val = Math.round(val);
                }
                nextInputs[idx] = val;
                if (id) nextInputs[id] = val;
                if (!opts.inputs || (id ? opts.inputs[id] !== val : opts.inputs[idx] !== val)) {
                    inputsChanged = true;
                    if (!isVisOnly(id, def?.group)) signalInputsChanged = true;
                }
            });
            opts.inputs = nextInputs;
            const stEl = body.querySelector('#tvss-status');
            if (signalInputsChanged) {
                root.TVBacktestAutoSync?.register?.(name, { accountId: bridge.getSelectedAccountId?.(name) || '', symbol: buf?.targetSym || '', res: buf?.targetRes || 'D', inputs: nextInputs, lastBarCount: 0, lastSpanEndMs: 0 });
            }
            if (inputsChanged && bridge.getSignalSource?.(name) === 'tv_chart') {
                const applied = applyInputsToChartStudy(name, nextInputs);
                if (applied && buf) {
                    buf.chartSignals = []; buf.chartSeen = new Set(); buf.signals = []; buf.seen = new Set();
                    waitAndResetChart();
                    if (stEl) stEl.textContent = 'Applied inputs to chart study — re-scanning TV signals…';
                } else {
                    bridge.recalculate(name);
                    if (stEl) stEl.textContent = 'Saved inputs; click ⟳ Grab TV or update chart study Settings.';
                }
            } else if ((signalInputsChanged || feeTpChanged) && isTemp && runMode === 'backtest' && bridge.getSignalSource?.(name) !== 'tv_chart') {
                if (stEl) stEl.textContent = 'Re-running All Cached bars with updated parameters…';
                bridge.runAllCachedForStrategy(name, { force: true, inputs: nextInputs }).then(() => {
                    if (stEl) stEl.textContent = 'Updated & re-run complete.';
                });
            } else if (runMode !== 'backtest') {
                if (inputsChanged) applyInputsToChartStudy(name, nextInputs);
                root.TVLiveSession?.syncLiveCatchUp?.(name);
                if (stEl) stEl.textContent = 'Applied sizing to active TV Chart session (Headless skipped).';
            } else {
                if (inputsChanged) applyInputsToChartStudy(name, nextInputs);
                bridge.recalculate(name);
                if (stEl) stEl.textContent = inputsChanged && !signalInputsChanged
                    ? 'Updated visual/display settings instantly (0ms recalc).'
                    : `Applied: ${opts.fixedLots} ${brokerDefaults.lotUnitLabel} · ${brokerDefaults.contractSize}/lot · Comm ${opts.commissionPerLot} · Spread ${opts.spreadPips}p · Slip ${opts.slippagePips}p/side · Swap ${brokerDefaults.curSym}${opts.swapPerLotPerDay}/lot/d (${brokerDefaults.curSym}${(opts.swapPerLotPerDay * 0.01).toFixed(2)}/0.01 lot/d).`;
            }
            root.FyersAPI?.showToast?.('Strategy settings applied', 'success', 2000);
        };

        body.querySelector('#tvss-tf-sel')?.addEventListener('change', async (e) => {
            e.stopPropagation();
            const nextTf = normTf(e.target.value);
            if (!nextTf || nextTf === curTf) return;
            await applyTargetChange(name, bridge, { res: nextTf }, { accountId: accId, switchChart: true });
            render(body, bridge, name);
        });
        body.querySelector('#tvss-lock').onclick = (e) => {
            e.stopPropagation();
            bridge.toggleTargetLock?.(name);
            render(body, bridge, name);
        };
        body.querySelector('#tvss-reset').onclick = (e) => {
            e.stopPropagation();
            opts.allowConcurrentChains = false;
            opts.maxConcurrentChains = 5;
            opts.tpMode = 'auto';
            opts.tpRr = 1;
            opts.slMode = 'auto';
            opts.slRr = 1;
            root.TVStratTabSession?.patchTabStrategy?.({ strategyName: name, tpMode: 'auto', tpRr: 1, slMode: 'auto', slRr: 1, rangePreset: 'default' });
            cp?.saveGlobalPolicy?.(opts);
            cp?.applyPolicyToChartStudy?.(name, opts, allScriptInputs);
            opts._sizingCustom = false;
            opts.initialCapital = 100000;
            opts.fixedLots = brokerDefaults.defaultLots || 0.01;
            opts.commissionPerLot = brokerDefaults.commissionPerLot || 0;
            opts.spreadPips = brokerDefaults.spreadPips || 0;
            opts.slippagePips = brokerDefaults.slippagePips || 0;
            opts.swapPerLotPerDay = brokerDefaults.swapPerLotPerDay || 0;
            opts.coverFeesInTp = false; opts.coverSpread = true; opts.coverSlippage = true; opts.coverCommission = true; opts.coverSwap = true; opts.coverBeTp = true;
            opts.inputs = {};
            opts.rangePreset = 'default';
            opts.isLiveEnd = true;
            syncModeBtns(false);
            if (isTvOnly) {
                if (buf) { buf.chartSignals = []; buf.chartSeen = new Set(); buf.signals = []; buf.seen = new Set(); }
                waitAndResetChart();
            } else {
                bridge.runAllCachedForStrategy(name, { force: true, inputs: {} });
            }
            render(body, bridge, name);
            root.FyersAPI?.showToast?.('Reset to broker & strategy defaults', 'info', 2200);
        };
        body.querySelectorAll('.tvsp-rbtn[data-rp]').forEach((btn) => {
            btn.onclick = (e) => {
                e.stopPropagation();
                opts.rangePreset = btn.getAttribute('data-rp') || 'default';
                if (opts.rangePreset !== 'custom') opts.isLiveEnd = true;
                root.TVStratTabSession?.patchTabStrategy?.({ strategyName: name, rangePreset: opts.rangePreset });
                bridge.recalculate(name);
                render(body, bridge, name);
            };
        });
        body.querySelector('#tvss-rerun-all')?.addEventListener('click', (e) => {
            e.stopPropagation();
            const stEl = body.querySelector('#tvss-status');
            if (stEl) stEl.textContent = 'Running All Cached bars…';
            bridge.runAllCachedForStrategy(name, { force: true, bypassCache: true }).then(() => {
                if (stEl) stEl.textContent = 'All Cached backtest complete.';
                render(body, bridge, name);
            });
        });
        body.querySelector('#tvss-load-older')?.addEventListener('click', (e) => {
            e.stopPropagation();
            root.TVTradeMarkNav?.loadOlderOnChart?.(name, e.currentTarget).then(() => render(body, bridge, name));
        });
        body.querySelector('#tvss-grab-tv')?.addEventListener('click', (e) => {
            e.stopPropagation();
            const ch = root.tvWidget?.activeChart?.();
            if (ch?.resetData) {
                try { ch.resetData(); root.FyersAPI?.showToast?.('Re-scanning plotted TV Chart signals…', 'info', 2000); } catch (_) {}
            }
        });
        body.querySelector('#tvss-rec-stop')?.addEventListener('click', (e) => { e.stopPropagation(); root.TVChunkRecorder?.cancel?.(); });
        body.querySelector('#tvss-rec-tv')?.addEventListener('click', (e) => {
            e.stopPropagation();
            const cr = root.TVChunkRecorder;
            if (!cr?.runRecording) return;
            const symNow = buf?.targetSym || tInfo.stratSym || tInfo.chartSym || '';
            const resNow = buf?.targetRes || tInfo.stratRes || tInfo.chartRes || '5';
            const srvNow = tInfo.stratServer || tInfo.chartServer || 'default';
            cr.runRecording({
                accountId: accId, strategyName: name, symbol: symNow, res: resNow, server: srvNow,
                inputs: opts.inputs || null,
                onProgress: () => render(body, bridge, name),
                onDone: () => render(body, bridge, name),
            }).then((out) => {
                if (out?.alreadySealed) root.FyersAPI?.showToast?.('TV record already sealed through latest cached bar', 'info', 2600);
                else if (out?.ok) root.FyersAPI?.showToast?.(`Recorded ${out.totalAdded} TV signals across ${out.chunksRun} chunk(s)`, 'success', 3200);
                else if (out?.error) root.FyersAPI?.showToast?.(out.error, 'warning', 3200);
                render(body, bridge, name);
            });
        });
        body.querySelector('#tvss-pick-start')?.addEventListener('click', (e) => {
            e.stopPropagation();
            root.TVLiveSession?.startSelectBarOnChart?.(name, runMode, () => render(body, bridge, name));
        });
        body.querySelector('#tvss-reset-start')?.addEventListener('click', (e) => {
            e.stopPropagation();
            root.TVLiveSession?.startSession?.(name, runMode, Date.now());
            root.TVLiveSession?.syncLiveCatchUp?.(name);
            render(body, bridge, name);
        });
        body.querySelector('#tvss-save-paper')?.addEventListener('click', (e) => {
            e.stopPropagation();
            bridge.saveSandboxAsPaperAccount(name);
        });
        body.querySelector('#tvss-parity')?.addEventListener('click', (e) => {
            e.stopPropagation();
            bridge.openParityAudit?.(name);
        });
    }

    const api = { parseScriptInputs, parseScriptInputsFromSource, resolveTvChartSpan, normTf, fmtTf, getTargetMismatchInfo, applyTargetChange, renderMismatchBanner, bindMismatchBanner, syncPersistentMismatchBar, render };
    if (root) root.TVStrategySettings = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
