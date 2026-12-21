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

    function getTargetMismatchInfo(stratName, bridge, accIdOverride = '') {
        const accId = accIdOverride || bridge?.getSelectedAccountId?.(stratName) || '';
        const buf = bridge?.getBuffer?.(stratName) || null;
        const cfg = root.TVIndicatorStrategyStore?.getConfigSync?.(accId) || null;
        const sess = root.TVLiveSession?.getSession?.(stratName) || null;
        const pcEntry = accId ? (root.TVStrategyPlotController?.getEntry?.(accId) || null) : null;
        const stratSym = String(buf?.targetSym || pcEntry?.symbol || cfg?.boundSymbol || sess?.symbol || '').trim();
        const stratBase = baseSym(stratSym);
        const stratRes = normTf(buf?.targetRes || pcEntry?.res || cfg?.boundRes || sess?.res || '');
        const stratBroker = String(cfg?.boundBroker || pcEntry?.broker || sess?.broker || '').trim().toLowerCase();
        const stratServer = String(cfg?.boundServer || pcEntry?.server || sess?.server || '').trim();
        let chartSym = '', chartRes = '';
        try {
            const ch = root.tvWidget?.activeChart?.();
            chartSym = String(ch?.symbol?.() || '').trim();
            chartRes = normTf(ch?.resolution?.() || '');
        } catch (_) {}
        const chartBase = baseSym(chartSym);
        const feed = root.TVIndicatorStrategyRunner?.getCurrentFeedMeta?.(chartSym) || { broker: '', server: '' };
        const diffSym = Boolean(stratBase && chartBase && stratBase !== chartBase);
        const diffRes = Boolean(stratRes && chartRes && stratRes !== chartRes);
        const diffServer = Boolean(stratServer && feed.server && stratServer.toLowerCase() !== String(feed.server).trim().toLowerCase());
        const diffBroker = Boolean(stratBroker && feed.broker && stratBroker !== String(feed.broker).trim().toLowerCase());
        const hasTarget = Boolean(stratBase || stratRes);
        const isMismatch = hasTarget && (diffSym || diffRes || diffServer || diffBroker);
        const reasons = [diffSym ? 'Symbol' : '', diffRes ? 'Timeframe' : '', (diffServer || diffBroker) ? 'Server' : ''].filter(Boolean);
        const stratLabel = [stratBase || '—', fmtTf(stratRes)].filter(Boolean).join(' · ') + (stratServer ? ` (${stratServer})` : '');
        const chartLabel = [chartBase || '—', fmtTf(chartRes)].filter(Boolean).join(' · ') + (feed.server ? ` (${feed.server})` : '');
        return { accId, stratSym, stratBase, stratRes, stratBroker, stratServer, chartSym, chartBase, chartRes, chartBroker: feed.broker || '', chartServer: feed.server || '', diffSym, diffRes, diffServer, diffBroker, hasTarget, isMismatch, reasons, stratLabel, chartLabel };
    }

    async function applyTargetChange(stratName, bridge, next = {}, opts = {}) {
        const name = stratName || bridge?.getActiveStrategyName?.() || '';
        const buf = bridge?.getBuffer?.(name) || null;
        const accId = opts.accountId || bridge?.getSelectedAccountId?.(name) || '';
        const info = getTargetMismatchInfo(name, bridge, accId);
        const symbol = String(next.symbol || info.stratSym || info.chartSym || '').trim();
        const res = normTf(next.res || next.resolution || info.stratRes || info.chartRes || '5');
        const broker = next.broker != null ? String(next.broker) : info.stratBroker;
        const server = next.server != null ? String(next.server) : info.stratServer;
        if (!symbol || !res) return false;
        const base = baseSym(symbol);
        const runMode = (bridge?.getRunMode?.(name)) || 'backtest';
        const srcMode = (bridge?.getSignalSource?.(name)) || 'headless';
        if (buf) {
            buf.targetSym = symbol;
            buf.targetRes = res;
            if (broker || server) buf.targetBroker = server ? `MT5@${server}` : broker;
            buf.locked = true;
        }
        if (accId && root.TVIndicatorStrategyStore?.saveConfig) {
            const cur = root.TVIndicatorStrategyStore.getConfigSync?.(accId) || {};
            await root.TVIndicatorStrategyStore.saveConfig(accId, { ...cur, indicatorName: name, boundSymbol: base, boundRes: res, boundBroker: broker || cur.boundBroker || '', boundServer: server || cur.boundServer || '' });
        }
        if (accId && root.TVStrategyPlotController?.register) {
            const prevPlot = root.TVStrategyPlotController.getEntry?.(accId);
            root.TVStrategyPlotController.register({ accountId: accId, strategyName: name, symbol, res, broker: server ? `MT5@${server}` : broker, server, plotEnabled: prevPlot ? prevPlot.plotEnabled : (runMode !== 'backtest') });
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
        root.dispatchEvent?.(new CustomEvent('tv_strategy_chart_ctx_changed', { detail: { strategyName: name } }));
        return true;
    }

    function renderMismatchBanner(info, stratName, bridge, accId) {
        if (!info || !info.isMismatch) return '';
        const diffTxt = info.reasons.join(' + ') || 'Data';
        return `<div class="tvss-mismatch-bar" style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:7px 12px;margin:0;border-bottom:1px solid rgba(217,119,6,0.35);background:rgba(245,158,11,0.12);color:#92400e;font-size:11.5px;">
            <span style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <strong>⚠ Chart ≠ Strategy Data (${esc(diffTxt)})</strong>
                <span style="padding:1px 7px;border-radius:999px;background:rgba(255,255,255,0.72);border:1px solid rgba(217,119,6,0.3);color:#78350f;font-weight:700;">Strategy: ${esc(info.stratLabel)}</span>
                <span style="opacity:0.75;">vs</span>
                <span style="padding:1px 7px;border-radius:999px;background:rgba(255,255,255,0.72);border:1px solid rgba(15,23,42,0.16);color:#1e293b;font-weight:700;">Chart: ${esc(info.chartLabel)}</span>
            </span>
            <span style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <button type="button" class="tv-pst-btn" id="tvss-mm-goto" style="height:22px;padding:0 8px;font-size:10.5px;background:#fff;color:#92400e;border-color:rgba(217,119,6,0.45);font-weight:700;">Go to ${esc(info.stratBase)} · ${esc(fmtTf(info.stratRes))} ↗</button>
                <button type="button" class="tv-pst-btn" id="tvss-mm-adopt" style="height:22px;padding:0 8px;font-size:10.5px;background:#d97706;color:#fff;border-color:transparent;font-weight:700;">Switch Strategy → ${esc(info.chartBase)} · ${esc(fmtTf(info.chartRes))}</button>
            </span>
        </div>`;
    }

    function bindMismatchBanner(el, info, stratName, bridge, onUpdated) {
        if (!el || !info) return;
        el.querySelector('#tvss-mm-goto')?.addEventListener('click', async () => {
            if (info.accId && root.TVStrategyPlotController?.jumpToTarget && root.TVStrategyPlotController.getEntry?.(info.accId)) {
                await root.TVStrategyPlotController.jumpToTarget(info.accId);
            } else {
                const ch = root.tvWidget?.activeChart?.();
                if (ch && info.stratSym && typeof ch.setSymbol === 'function') await new Promise((r) => { try { ch.setSymbol(info.stratSym, () => r()); } catch (_) { r(); } setTimeout(r, 1500); });
                if (ch && info.stratRes && typeof ch.setResolution === 'function') await new Promise((r) => { try { ch.setResolution(info.stratRes, () => r()); } catch (_) { r(); } setTimeout(r, 1200); });
            }
            if (typeof onUpdated === 'function') setTimeout(onUpdated, 220);
        });
        el.querySelector('#tvss-mm-adopt')?.addEventListener('click', async () => {
            await applyTargetChange(stratName, bridge, { symbol: info.chartSym, res: info.chartRes, broker: info.chartBroker, server: info.chartServer }, { accountId: info.accId, switchChart: false });
            if (typeof onUpdated === 'function') setTimeout(onUpdated, 200);
        });
    }

    function parseScriptInputs(strategyName) {
        const hp = root.TVHeadlessPine;
        if (!hp || typeof hp.findLocalScriptSource !== 'function') return [];
        const src = hp.findLocalScriptSource(strategyName);
        if (!src) return [];
        try {
            const m = /inputs\s*:\s*(\[[\s\S]*?\])\s*(?:,|\})/.exec(src);
            if (!m) return [];
            const raw = Function(`"use strict"; return (${m[1]});`)();
            return Array.isArray(raw) ? raw.filter((x) => x && x.id && (x.type === 'integer' || x.type === 'float' || x.defval !== undefined)) : [];
        } catch (_) {
            return [];
        }
    }

    function render(body, bridge, explicitStrategyName) {
        if (!body || !bridge) return;
        const name = explicitStrategyName || bridge.getActiveStrategyName?.() || '';
        const buf = bridge.getBuffer?.(name);
        const opts = bridge.getViewOpts?.(name) || { allowConcurrentChains: false, rangePreset: 'default', initialCapital: 100000, fixedLots: 0.01, commissionPerLot: 0, inputs: {} };
        const scriptInputs = parseScriptInputs(name);
        const isTemp = bridge.getSelectedAccountId?.(name) === bridge.SANDBOX_ID;
        const locked = Boolean(buf && (buf.locked || buf.standalone));
        const curMode = opts.allowConcurrentChains ? 'concurrent' : 'sequential';

        const sim = root.StrategyEngine?.resultsByStrategy?.get?.(name) || null;
        const runMode = (bridge.getRunMode && bridge.getRunMode(name)) || 'backtest';
        const isLiveOrRep = runMode === 'live' || runMode === 'replay';
        const ls = root.TVLiveSession;
        const sess = isLiveOrRep ? (ls?.getSession?.(name) || null) : null;
        const dr = sim?.dateRange || null;
        const barCnt = Number(buf?.cachedInfo?.barsCount || sim?.dateWindow?.barsCount || 0);
        const spanTxt = (isLiveOrRep && sess)
            ? `${runMode === 'replay' ? '▶ Replay' : '● Live'} since ${ls.formatStartLabel(sess.startedAtMs)}`
            : ((dr && dr.firstBarDateStr)
                ? `${dr.startDateStr} → ${dr.endDateStr}${barCnt ? ` · ${barCnt.toLocaleString()}b` : ''}`
                : (sim?.dateWindow?.startMs > 0 ? `${new Date(sim.dateWindow.startMs).toISOString().slice(0, 10)} → ${new Date(sim.dateWindow.endMs).toISOString().slice(0, 10)}` : 'No bars yet'));
        const curRange = String(opts.rangePreset || 'default');
        const rangeBtns = ['default', '1y', '6m', '3m', '1m'].map((rp) => {
            const lbl = rp === 'default' ? 'All' : rp.toUpperCase();
            return `<button type="button" class="tvss-rbtn ${curRange === rp ? 'active' : ''}" data-rp="${rp}">${lbl}</button>`;
        }).join('');
        const filtered = (isLiveOrRep && ls && sim)
            ? ls.filterChains(name, sim.openChains, sim.closedChains)
            : { open: sim?.openChains || [], closed: sim?.closedChains || [], hiddenCount: 0 };
        const totTrades = filtered.closed.length + filtered.open.length;
        const sum = sim?.summary || {};
        const showHistKpis = !isLiveOrRep || totTrades > 0;
        const wrVal = showHistKpis ? (sum.winRate ?? sim?.metrics?.winRatePct) : null;
        const pfVal = showHistKpis ? (sum.profitFactor ?? sim?.metrics?.profitFactor) : null;
        const wr = wrVal != null ? `${Number(wrVal).toFixed(1)}%` : '—';
        const pf = pfVal != null ? Number(pfVal).toFixed(2) : '—';
        const chainsKpi = sim ? `${filtered.closed.length}${filtered.open.length ? `+${filtered.open.length}` : ''}` : '—';
        const preNote = (isLiveOrRep && filtered.hiddenCount > 0) ? ` · ${filtered.hiddenCount} pre-start` : '';

        const inputsHtml = scriptInputs.length ? `
            <div class="tvss-grid">
                ${scriptInputs.map((inp, i) => {
                    const val = (opts.inputs && opts.inputs[i] !== undefined) ? opts.inputs[i] : inp.defval;
                    const step = inp.type === 'integer' ? '1' : 'any';
                    return `<label class="tvss-field"><span>${esc(inp.name || inp.id)}</span><input type="number" step="${step}" data-sinp-idx="${i}" value="${esc(val)}" /></label>`;
                }).join('')}
            </div>` : `<div class="tvss-hint">No configurable inputs exposed by this script.</div>`;

        const accId = bridge.getSelectedAccountId?.(name) || '';
        const cfgNow = root.TVIndicatorStrategyStore?.getConfigSync?.(accId) || null;
        const tInfo = getTargetMismatchInfo(name, bridge, accId);
        let lockSym = tInfo.stratSym || buf?.targetSym || cfgNow?.boundSymbol || sess?.symbol || '';
        if (!lockSym) { try { lockSym = root.tvWidget?.activeChart?.()?.symbol?.() || ''; } catch (_) {} }
        const curTf = tInfo.stratRes || tInfo.chartRes || '5';
        const tfChoices = ['1', '2', '3', '5', '10', '15', '30', '45', '60', '120', '180', '240', 'D', 'W', 'M'];
        if (curTf && !tfChoices.includes(curTf)) tfChoices.unshift(curTf);
        const tfOptsHtml = tfChoices.map((tf) => `<option value="${esc(tf)}"${tf === curTf ? ' selected' : ''}>${esc(fmtTf(tf))}</option>`).join('');
        const symShort = String(lockSym || '').split(':').pop().trim();
        const lockShort = [symShort, fmtTf(curTf)].filter(Boolean).join(' · ');
        const lockLabel = locked ? (lockShort ? `\u{1F512} Locked: ${esc(lockShort)}` : '\u{1F512} Locked') : '\u{21BB} Follow Chart';

        body.innerHTML = `
            <div class="tvss-wrap">
                <div class="tvss-card">
                    <div class="tvss-title"><span>Execution &amp; Range</span><span class="tvss-sub">${esc(spanTxt)}</span></div>
                    <div class="tvss-seg">
                        <button type="button" data-mode="sequential" class="${curMode === 'sequential' ? 'active' : ''}">● Sequential (1 chain)</button>
                        <button type="button" data-mode="concurrent" class="${curMode === 'concurrent' ? 'active' : ''}">Overlapping (parallel)</button>
                    </div>
                    <div class="tvss-ranges">${rangeBtns}<label style="display:inline-flex;align-items:center;gap:4px;margin-left:auto;font-size:10.5px;font-weight:700;color:#475569;">TF <select id="tvss-tf-sel" title="Change strategy timeframe (${esc(tInfo.stratLabel)})" style="height:22px;padding:0 5px;border-radius:5px;border:1px solid #cbd5e1;background:#fff;color:#0f172a;font-size:11px;font-weight:700;cursor:pointer;">${tfOptsHtml}</select></label>${isLiveOrRep ? '<button type="button" id="tvss-pick-start" class="tvss-rbtn" style="color:#047857;border-color:rgba(8,153,129,0.35);">Pick Start Bar</button><button type="button" id="tvss-reset-start" class="tvss-rbtn" style="color:#047857;border-color:rgba(8,153,129,0.35);">↺ Now</button>' : '<button type="button" id="tvss-rerun-all" class="tvss-rbtn" style="color:#2563eb;border-color:rgba(37,99,235,0.35);">⟳ Run All Cached</button>'}</div>
                    <div class="tvss-kpis">
                        <div class="tvss-kpi"><div class="kl">${isLiveOrRep ? 'Live Chains' : 'Chains'}</div><div class="kv">${chainsKpi}</div></div>
                        <div class="tvss-kpi"><div class="kl">Win Rate</div><div class="kv">${wr}</div></div>
                        <div class="tvss-kpi"><div class="kl">Profit Factor</div><div class="kv">${pf}</div></div>
                    </div>
                </div>

                <div class="tvss-card">
                    <div class="tvss-title"><span>Capital, Size &amp; Costs</span><span class="tvss-sub">${totTrades} ${isLiveOrRep ? 'live' : 'total'}${esc(preNote)}</span></div>
                    <div class="tvss-grid">
                        <label class="tvss-field"><span>Initial Capital</span><input id="tvss-cap" type="number" min="10" step="100" value="${Number(opts.initialCapital || 100000)}" /></label>
                        <label class="tvss-field"><span>Fixed Lots</span><input id="tvss-lots" type="number" min="0.0001" step="0.01" value="${Number(opts.fixedLots || 0.01)}" /></label>
                        <label class="tvss-field"><span>Commission / Lot</span><input id="tvss-comm" type="number" min="0" step="0.5" value="${Number(opts.commissionPerLot || 0)}" /></label>
                    </div>
                    <div class="tvss-actions" style="margin-top:auto;">
                        <button type="button" id="tvss-apply" class="tvss-btn primary">Apply &amp; Re-run</button>
                        <button type="button" id="tvss-reset" class="tvss-btn">Reset Defaults</button>
                    </div>
                </div>

                <div class="tvss-card">
                    <div class="tvss-title"><span>Script Parameters &amp; Actions</span><span class="tvss-sub">${esc(name)}</span></div>
                    ${inputsHtml}
                    <div class="tvss-actions" style="margin-top:auto;">
                        <button type="button" id="tvss-lock" class="tvss-btn">${lockLabel}</button>
                        ${isTemp ? '<button type="button" id="tvss-save-paper" class="tvss-btn">+ Save to Paper</button>' : ''}
                    </div>
                    <div class="tvss-hint" id="tvss-status">Updates Paper account &amp; Chains live (zero broker orders).</div>
                </div>
            </div>
        `;

        const syncModeBtns = (isCon) => {
            body.querySelectorAll('.tvss-seg button').forEach((b) => {
                b.classList.toggle('active', (b.getAttribute('data-mode') === 'concurrent') === isCon);
            });
            document.getElementById('st-mode-btn-seq')?.classList.toggle('active', !isCon);
            document.getElementById('st-mode-btn-seq')?.classList.toggle('seq', !isCon);
            document.getElementById('st-mode-btn-con')?.classList.toggle('active', isCon);
        };

        body.querySelectorAll('.tvss-seg button').forEach((btn) => {
            btn.onclick = (e) => {
                e.stopPropagation();
                opts.allowConcurrentChains = btn.getAttribute('data-mode') === 'concurrent';
                syncModeBtns(opts.allowConcurrentChains);
                if (root.StrategyTesterUI) { root.StrategyTesterUI._chainsPage = 0; root.StrategyTesterUI._tradesPage = 0; }
                bridge.recalculate(name);
                root.FyersAPI?.showToast?.(`Mode: ${opts.allowConcurrentChains ? 'Overlapping' : 'Sequential'}`, 'info', 2000);
            };
        });

        body.querySelector('#tvss-apply').onclick = (e) => {
            e.stopPropagation();
            opts.initialCapital = Math.max(10, Number(body.querySelector('#tvss-cap').value) || 100000);
            opts.fixedLots = Math.max(0.0001, Number(body.querySelector('#tvss-lots').value) || 0.01);
            opts.commissionPerLot = Math.max(0, Number(body.querySelector('#tvss-comm').value) || 0);
            const nextInputs = {};
            let inputsChanged = false;
            body.querySelectorAll('[data-sinp-idx]').forEach((el) => {
                const idx = Number(el.getAttribute('data-sinp-idx'));
                const val = Number(el.value);
                if (Number.isFinite(val)) {
                    nextInputs[idx] = val;
                    if (!opts.inputs || opts.inputs[idx] !== val) inputsChanged = true;
                }
            });
            opts.inputs = nextInputs;
            const stEl = body.querySelector('#tvss-status');
            if (inputsChanged) {
                root.TVBacktestAutoSync?.register?.(name, { accountId: bridge.getSelectedAccountId?.(name) || '', symbol: buf?.targetSym || '', res: buf?.targetRes || 'D', inputs: nextInputs, lastBarCount: 0, lastSpanEndMs: 0 });
            }
            if (inputsChanged && isTemp && bridge.getSignalSource?.(name) !== 'tv_chart') {
                if (stEl) stEl.textContent = 'Re-running All Cached bars with updated parameters…';
                bridge.runAllCachedForStrategy(name, { force: true, inputs: nextInputs }).then(() => {
                    if (stEl) stEl.textContent = 'Updated & re-run complete.';
                });
            } else {
                bridge.recalculate(name);
                if (stEl) stEl.textContent = `Applied (Capital ${opts.initialCapital.toLocaleString()}, Lots ${opts.fixedLots}, Comm ${opts.commissionPerLot}).`;
            }
            root.FyersAPI?.showToast?.('Strategy settings applied', 'success', 2000);
        };

        body.querySelector('#tvss-tf-sel')?.addEventListener('change', async (e) => {
            e.stopPropagation();
            const nextTf = normTf(e.target.value);
            if (!nextTf || nextTf === curTf) return;
            await applyTargetChange(name, bridge, { res: nextTf }, { accountId: accId, switchChart: runMode !== 'backtest' });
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
            opts.initialCapital = 100000;
            opts.fixedLots = 0.01;
            opts.commissionPerLot = 0;
            opts.inputs = {};
            opts.rangePreset = 'default';
            opts.isLiveEnd = true;
            syncModeBtns(false);
            bridge.runAllCachedForStrategy(name, { force: true, inputs: {} });
            render(body, bridge, name);
            root.FyersAPI?.showToast?.('Strategy settings reset to defaults', 'info', 2200);
        };
        body.querySelectorAll('.tvss-rbtn[data-rp]').forEach((btn) => {
            btn.onclick = (e) => {
                e.stopPropagation();
                opts.rangePreset = btn.getAttribute('data-rp') || 'default';
                if (opts.rangePreset !== 'custom') opts.isLiveEnd = true;
                bridge.recalculate(name);
                render(body, bridge, name);
            };
        });
        body.querySelector('#tvss-rerun-all')?.addEventListener('click', (e) => {
            e.stopPropagation();
            const stEl = body.querySelector('#tvss-status');
            if (stEl) stEl.textContent = 'Running All Cached bars…';
            bridge.runAllCachedForStrategy(name, { force: true }).then(() => {
                if (stEl) stEl.textContent = 'All Cached backtest complete.';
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

    const api = { parseScriptInputs, normTf, fmtTf, getTargetMismatchInfo, applyTargetChange, renderMismatchBanner, bindMismatchBanner, render };
    if (root) root.TVStrategySettings = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
