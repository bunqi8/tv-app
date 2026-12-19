/**
 * Strategy Launcher Modal (Paper Only — Zero `<head>` Bytes)
 * ----------------------------------------------------------
 * Unified app-themed launcher matching `TVOrderUI` / `TVBrokerPanel`:
 *   - Choose **Backtest** (default: Plot OFF, All Cached headless -> Paper Chains)
 *   - Choose **Paper Live** (default: Plot ON, activates Paper Live -> Paper Positions)
 *   - Choose **Paper Replay** (default: Plot ON, opens Bar Replay -> Paper Positions)
 *   - Target account strictly filtered to `paper_*` (never real broker accounts).
 */
(function (root) {
    'use strict';

    const MODAL_ID = 'tv-strat-launcher-modal';
    const CSS_ID = 'tv-strat-launcher-css';
    let _paperBtnBound = false;

    const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

    const MODE_META = Object.freeze({
        backtest: {
            label: 'Backtest',
            sub: 'All Cached bars · headless',
            cta: 'Run Backtest',
            accent: '#2962ff',
            defaultPlot: false,
            desc: 'Runs headless over <b>All Cached</b> bars into the selected Paper account. Live &amp; replay ticks are ignored.',
            openSub: 'chains',
        },
        live: {
            label: 'Paper Live',
            sub: 'Realtime candles · simulated',
            cta: 'Start Paper Live',
            accent: '#089981',
            defaultPlot: true,
            desc: 'Plots the strategy on chart, activates this Paper account on the tab, and executes live candle signals into <b>Paper only</b> (pauses during Replay).',
            openSub: 'positions',
        },
        replay: {
            label: 'Paper Replay',
            sub: 'Bar Replay · step-by-step',
            cta: 'Start Paper Replay',
            accent: '#d97706',
            defaultPlot: true,
            desc: 'Plots the strategy on chart, activates this Paper account, and opens <b>Bar Replay</b> so every replayed bar executes into <b>Paper only</b>.',
            openSub: 'positions',
        },
    });

    function isDarkTheme() {
        try {
            if (root.TVBrokerPanel?.getTheme) return Boolean(root.TVBrokerPanel.getTheme().isDark);
            return String(document.documentElement?.getAttribute('data-theme') || '').toLowerCase() === 'dark'
                || document.body?.classList?.contains('dark');
        } catch (_) { return false; }
    }

    function injectStyles() {
        if (typeof document === 'undefined' || document.getElementById(CSS_ID)) return;
        const st = document.createElement('style');
        st.id = CSS_ID;
        st.textContent = `
            #${MODAL_ID} { position:fixed; inset:0; z-index:100125; background:rgba(15,23,42,.52); backdrop-filter:blur(2px); display:flex; align-items:center; justify-content:center; padding:12px; font-family:-apple-system,BlinkMacSystemFont,'SF Pro Text','Inter',Roboto,sans-serif; }
            .tvsl-box { width:500px; max-width:96vw; background:var(--tvsl-bg); color:var(--tvsl-fg); border:1px solid var(--tvsl-bd); border-radius:12px; box-shadow:0 24px 60px rgba(0,0,0,.32); overflow:hidden; }
            .tvsl-hdr { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:12px 16px; border-bottom:1px solid var(--tvsl-bd); background:var(--tvsl-sub-bg); }
            .tvsl-title { display:flex; align-items:center; gap:8px; font-size:13.5px; font-weight:700; }
            .tvsl-safe { display:inline-flex; align-items:center; gap:4px; height:20px; padding:0 7px; border-radius:999px; font-size:10px; font-weight:700; background:rgba(8,153,129,0.12); color:#047857; border:1px solid rgba(8,153,129,0.3); }
            .tvsl-x { width:26px; height:26px; display:inline-flex; align-items:center; justify-content:center; border:1px solid var(--tvsl-bd); border-radius:6px; background:var(--tvsl-bg); color:var(--tvsl-mut); cursor:pointer; }
            .tvsl-x:hover { color:var(--tvsl-fg); background:var(--tvsl-hover); }
            .tvsl-body { padding:14px 16px; display:flex; flex-direction:column; gap:12px; font-size:12px; }
            .tvsl-modes { display:grid; grid-template-columns:repeat(3,1fr); gap:8px; }
            .tvsl-mcard { text-align:left; padding:9px 10px; border-radius:9px; border:1.5px solid var(--tvsl-bd); background:var(--tvsl-sub-bg); color:var(--tvsl-fg); cursor:pointer; transition:border-color .14s, background .14s, box-shadow .14s; display:flex; flex-direction:column; gap:2px; }
            .tvsl-mcard:hover { background:var(--tvsl-hover); }
            .tvsl-mcard .mt { font-size:12px; font-weight:700; display:flex; align-items:center; gap:5px; }
            .tvsl-mcard .md { width:7px; height:7px; border-radius:50%; background:var(--m-col); flex-shrink:0; }
            .tvsl-mcard .ms { font-size:10px; color:var(--tvsl-mut); line-height:1.25; }
            .tvsl-mcard.active { border-color:var(--m-col); background:color-mix(in srgb, var(--m-col) 9%, var(--tvsl-bg)); box-shadow:0 0 0 2px color-mix(in srgb, var(--m-col) 18%, transparent); }
            .tvsl-grid2 { display:grid; grid-template-columns:1fr 1fr; gap:10px; }
            .tvsl-lbl { display:flex; flex-direction:column; gap:4px; }
            .tvsl-lbl span { font-size:11px; font-weight:600; color:var(--tvsl-mut); }
            .tvsl-sel { height:32px; padding:0 9px; border:1px solid var(--tvsl-bd); border-radius:7px; background:var(--tvsl-input); color:var(--tvsl-fg); font-size:12px; outline:none; width:100%; box-sizing:border-box; }
            .tvsl-sel:focus { border-color:#2962ff; box-shadow:0 0 0 2px rgba(41,98,255,0.16); }
            .tvsl-plot { display:flex; align-items:center; gap:8px; padding:8px 10px; border-radius:7px; border:1px solid var(--tvsl-bd); background:var(--tvsl-sub-bg); font-size:11.5px; color:var(--tvsl-fg); cursor:pointer; }
            .tvsl-plot input { width:14px; height:14px; accent-color:#2962ff; margin:0; cursor:pointer; }
            .tvsl-desc { font-size:11px; color:var(--tvsl-mut); line-height:1.45; padding:0 2px; }
            .tvsl-ftr { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:11px 16px; border-top:1px solid var(--tvsl-bd); background:var(--tvsl-sub-bg); }
            .tvsl-btn { height:32px; padding:0 14px; border-radius:7px; border:1px solid var(--tvsl-bd); background:var(--tvsl-bg); color:var(--tvsl-fg); font-size:12px; font-weight:600; cursor:pointer; transition:all .12s; }
            .tvsl-btn:hover { background:var(--tvsl-hover); }
            .tvsl-btn.cta { border:none; color:#fff; font-weight:700; min-width:136px; }
            .tvsl-btn.cta:disabled { opacity:.45; cursor:not-allowed; }
            @media (max-width:520px) { .tvsl-modes, .tvsl-grid2 { grid-template-columns:1fr; } }
        `;
        document.head.appendChild(st);
    }

    function listLocalStrategies() {
        const out = new Map();
        const addIfStrategy = (name, code) => {
            const nm = String(name || '').trim();
            const src = String(code || '');
            if (!nm || !src || !/this\.signals\s*=/.test(src)) return;
            if (!out.has(nm.toLowerCase())) out.set(nm.toLowerCase(), nm);
        };
        try {
            const inds = root.TVLocalStore?.getIndicators?.() || null;
            if (inds && typeof inds === 'object') {
                Object.entries(inds).forEach(([k, v]) => addIfStrategy((v && v.name) || k, typeof v === 'string' ? v : (v && v.code)));
            }
        } catch (_) {}
        try {
            const raw = root.localStorage?.getItem('tv_local_indicators');
            const parsed = raw ? JSON.parse(raw) : null;
            const arr = Array.isArray(parsed) ? parsed : (parsed && typeof parsed === 'object' ? Object.values(parsed) : []);
            arr.forEach((item) => { if (item && typeof item === 'object') addIfStrategy(item.name || item.description, item.code || item.source); });
        } catch (_) {}
        return Array.from(out.values()).sort((a, b) => a.localeCompare(b));
    }

    function listPaperAccounts() {
        try {
            const all = root.PaperTrading?.getAccounts?.() || [];
            return all.filter((a) => a && String(a.id || '').startsWith('paper_') && !String(a.id).startsWith('paper_temp_'));
        } catch (_) { return []; }
    }

    async function listCachedTargets() {
        const bc = root.TVBarCache;
        const rows = [];
        try {
            const all = (bc && typeof bc.listAllCaches === 'function') ? await bc.listAllCaches() : [];
            for (const m of (all || [])) {
                if (!m || !(m.barCount > 0)) continue;
                const sym = String(m.symbol || '').trim();
                const res = String(m.res || '').trim().toUpperCase();
                if (!sym || !res || res === '1T') continue;
                const start = m.spanStartSec ? new Date(m.spanStartSec * 1000).toISOString().slice(0, 10) : '';
                const end = m.spanEndSec ? new Date(m.spanEndSec * 1000).toISOString().slice(0, 10) : '';
                const isFyers = String(m.broker || '').toUpperCase().startsWith('FYERS');
                const fullSym = sym.includes(':') ? sym : (isFyers ? `NSE:${sym}` : sym);
                rows.push({
                    value: `${fullSym}|${res}`,
                    symbol: fullSym,
                    resolution: res,
                    label: `${fullSym} · ${res} (${Number(m.barCount || 0).toLocaleString()}b${start ? ` · ${start}→${end}` : ''})`,
                    barCount: Number(m.barCount || 0),
                });
            }
        } catch (_) {}
        rows.sort((a, b) => b.barCount - a.barCount);
        return rows;
    }

    async function plotStudyIfNeeded(stratName, symbol, resolution, shouldPlot) {
        if (!shouldPlot) return false;
        try {
            const ch = root.tvWidget?.activeChart?.();
            if (!ch) return false;
            const curSym = String(ch.symbol?.() || '').split(':').pop().toUpperCase();
            const wantSym = String(symbol || '').split(':').pop().toUpperCase();
            if (symbol && wantSym && curSym && curSym !== wantSym && typeof ch.setSymbol === 'function') {
                await new Promise((res) => { try { ch.setSymbol(symbol, () => res()); } catch (_) { res(); } setTimeout(res, 1500); });
            }
            const curRes = String(ch.resolution?.() || '').toUpperCase();
            const wantRes = String(resolution || '').toUpperCase();
            if (wantRes && curRes && curRes !== wantRes && typeof ch.setResolution === 'function') {
                await new Promise((res) => { try { ch.setResolution(resolution, () => res()); } catch (_) { res(); } setTimeout(res, 1200); });
            }
            if (typeof ch.createStudy === 'function' && !(ch.getAllStudies?.() || []).some((s) => String(s.name || '').toLowerCase() === stratName.toLowerCase())) {
                await ch.createStudy(stratName, false, false);
            }
            return true;
        } catch (_) { return false; }
    }

    async function openModal(defaultMode = 'backtest') {
        if (typeof document === 'undefined') return null;
        document.getElementById(MODAL_ID)?.remove();
        injectStyles();

        const scripts = listLocalStrategies();
        const targets = await listCachedTargets();
        const savedPaper = listPaperAccounts();
        const curChart = (() => {
            try {
                const ch = root.tvWidget?.activeChart?.();
                return { sym: ch?.symbol?.() || '', res: String(ch?.resolution?.() || '5').toUpperCase() };
            } catch (_) { return { sym: '', res: '5' }; }
        })();

        let mode = MODE_META[defaultMode] ? defaultMode : 'backtest';
        const dark = isDarkTheme();
        const closeIcon = root.TVOrderUI?.ICONS?.close || '✕';

        const ov = document.createElement('div');
        ov.id = MODAL_ID;
        ov.style.cssText = dark
            ? '--tvsl-bg:#1e222d;--tvsl-sub-bg:#181b25;--tvsl-fg:#d1d4dc;--tvsl-mut:#868993;--tvsl-bd:#2a2e39;--tvsl-input:#131722;--tvsl-hover:#2a2e39;'
            : '--tvsl-bg:#ffffff;--tvsl-sub-bg:#f8fafc;--tvsl-fg:#131722;--tvsl-mut:#64748b;--tvsl-bd:#e0e3eb;--tvsl-input:#ffffff;--tvsl-hover:#f1f5f9;';

        const buildTargetOpts = (m) => {
            const curVal = curChart.sym ? `${curChart.sym}|${curChart.res}` : '';
            const curOpt = curVal ? `<option value="${esc(curVal)}">${esc(curChart.sym)} · ${esc(curChart.res)} (Active Chart)</option>` : '';
            const cachedOpts = targets.filter((t) => t.value !== curVal).map((t) => `<option value="${esc(t.value)}">${esc(t.label)}</option>`).join('');
            if (m === 'backtest') {
                return (cachedOpts || curOpt || '<option value="">No cached tickers found</option>') + (cachedOpts && curOpt ? curOpt : '');
            }
            return (curOpt || '') + (cachedOpts || (!curOpt ? '<option value="">No cached tickers found</option>' : ''));
        };

        const scriptOpts = scripts.length
            ? scripts.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join('')
            : '<option value="">No local scripts with this.signals()</option>';
        const accOpts = `<option value="__temp__">Temp Paper (ephemeral · auto-clean on close)</option>`
            + savedPaper.map((a) => `<option value="${esc(a.id)}">${esc(a.name || a.id)} (${esc(a.currency || 'USD')})</option>`).join('');

        ov.innerHTML = `<div class="tvsl-box" role="dialog" aria-label="Launch Strategy">
            <div class="tvsl-hdr">
                <div class="tvsl-title">
                    <span>Launch Strategy</span>
                    <span class="tvsl-safe">Paper Only · No Broker Orders</span>
                </div>
                <button type="button" class="tvsl-x" id="tv-sl-close" title="Close">${closeIcon}</button>
            </div>
            <div class="tvsl-body">
                <div class="tvsl-modes" role="radiogroup" aria-label="Run Mode">
                    ${Object.entries(MODE_META).map(([k, meta]) => `
                        <button type="button" class="tvsl-mcard ${k === mode ? 'active' : ''}" data-sl-mode="${k}" style="--m-col:${meta.accent};">
                            <span class="mt"><span class="md"></span>${esc(meta.label)}</span>
                            <span class="ms">${esc(meta.sub)}</span>
                        </button>`).join('')}
                </div>
                <div class="tvsl-grid2">
                    <label class="tvsl-lbl">
                        <span>Strategy Script</span>
                        <select id="tv-sl-script" class="tvsl-sel">${scriptOpts}</select>
                    </label>
                    <label class="tvsl-lbl">
                        <span>Paper Account</span>
                        <select id="tv-sl-acc" class="tvsl-sel">${accOpts}</select>
                    </label>
                </div>
                <div class="tvsl-grid2">
                    <label class="tvsl-lbl">
                        <span>Symbol &amp; Timeframe</span>
                        <select id="tv-sl-target" class="tvsl-sel">${buildTargetOpts(mode)}</select>
                    </label>
                    <label class="tvsl-lbl">
                        <span>Signal Source</span>
                        <select id="tv-sl-source" class="tvsl-sel">
                            <option value="headless" ${mode === 'backtest' ? 'selected' : ''}>Headless (All Cached · no plot needed)</option>
                            <option value="tv_chart" ${mode !== 'backtest' ? 'selected' : ''}>TradingView Chart Only</option>
                        </select>
                    </label>
                </div>
                <label class="tvsl-lbl" id="tv-sl-start-wrap" style="display:${mode === 'live' ? 'flex' : 'none'};">
                    <span>Start Tracking From <span style="font-weight:400;">(blank = Now: ${esc(root.TVLiveSession?.formatStartLabel?.(Date.now()) || 'Now')})</span></span>
                    <div style="display:flex;gap:6px;">
                        <input type="datetime-local" id="tv-sl-start" class="tvsl-sel" style="flex:1;" />
                        <button type="button" class="tvsl-btn" id="tv-sl-pick-bar" style="height:32px;padding:0 10px;white-space:nowrap;border-color:rgba(8,153,129,0.45);color:#047857;">Pick on Chart</button>
                    </div>
                </label>
                <label class="tvsl-plot">
                    <input type="checkbox" id="tv-sl-plot" ${MODE_META[mode].defaultPlot ? 'checked' : ''} />
                    <span>Also plot indicator on the chart <span id="tv-sl-plot-hint" style="color:var(--tvsl-mut);">(${MODE_META[mode].defaultPlot ? 'recommended for ' + MODE_META[mode].label : 'off by default for Backtest'})</span></span>
                </label>
                <div class="tvsl-desc" id="tv-sl-desc">${MODE_META[mode].desc}</div>
            </div>
            <div class="tvsl-ftr">
                <span style="font-size:10.5px;color:var(--tvsl-mut);">Live broker execution runs on bridge later.</span>
                <div style="display:flex;gap:8px;">
                    <button type="button" class="tvsl-btn" id="tv-sl-cancel">Cancel</button>
                    <button type="button" class="tvsl-btn cta" id="tv-sl-run" ${!scripts.length ? 'disabled' : ''} style="background:${MODE_META[mode].accent};">${esc(MODE_META[mode].cta)}</button>
                </div>
            </div>
        </div>`;

        document.body.appendChild(ov);
        const close = () => ov.remove();
        const syncModeUI = (nextMode) => {
            mode = MODE_META[nextMode] ? nextMode : 'backtest';
            const meta = MODE_META[mode];
            ov.querySelectorAll('.tvsl-mcard').forEach((b) => b.classList.toggle('active', b.getAttribute('data-sl-mode') === mode));
            const srcEl = ov.querySelector('#tv-sl-source');
            if (srcEl) srcEl.value = mode === 'backtest' ? 'headless' : 'tv_chart';
            const stWrap = ov.querySelector('#tv-sl-start-wrap');
            if (stWrap) stWrap.style.display = mode === 'live' ? 'flex' : 'none';
            const plotEl = ov.querySelector('#tv-sl-plot');
            if (plotEl) plotEl.checked = meta.defaultPlot;
            const ph = ov.querySelector('#tv-sl-plot-hint');
            if (ph) ph.textContent = meta.defaultPlot ? `(recommended for ${meta.label})` : '(off by default for Backtest)';
            const desc = ov.querySelector('#tv-sl-desc');
            if (desc) desc.innerHTML = meta.desc;
            const targetEl = ov.querySelector('#tv-sl-target');
            if (targetEl) targetEl.innerHTML = buildTargetOpts(mode);
            const runBtn = ov.querySelector('#tv-sl-run');
            if (runBtn) { runBtn.textContent = meta.cta; runBtn.style.background = meta.accent; }
        };

        ov.querySelectorAll('.tvsl-mcard').forEach((b) => b.addEventListener('click', () => syncModeUI(b.getAttribute('data-sl-mode'))));
        ov.querySelector('#tv-sl-source')?.addEventListener('change', (e) => {
            if (e.target.value === 'tv_chart') {
                const plotEl = ov.querySelector('#tv-sl-plot');
                if (plotEl) plotEl.checked = true;
            }
        });
        ov.querySelector('#tv-sl-close').onclick = close;
        ov.querySelector('#tv-sl-cancel').onclick = close;
        ov.querySelector('#tv-sl-pick-bar')?.addEventListener('click', () => {
            const stratName = ov.querySelector('#tv-sl-script').value;
            const targetVal = ov.querySelector('#tv-sl-target').value;
            const accPick = ov.querySelector('#tv-sl-acc').value;
            const chosenSource = ov.querySelector('#tv-sl-source')?.value === 'tv_chart' ? 'tv_chart' : 'headless';
            const shouldPlot = Boolean(ov.querySelector('#tv-sl-plot').checked);
            if (!stratName || !targetVal) return;
            const [symbol, resolution] = targetVal.split('|');
            close();
            root.TVLiveSession?.startSelectBarOnChart?.(stratName, mode, async (pickedMs) => {
                await launchSelected(stratName, symbol, resolution, accPick, chosenSource, mode, shouldPlot, pickedMs);
            });
        });
        ov.onclick = (e) => { if (e.target === ov) close(); };

        async function launchSelected(stratName, symbol, resolution, accPick, chosenSource, chosenMode, shouldPlot, startedAtMs) {
            const br = root.TVStrategyTesterBridge;
            const pt = root.PaperTrading;
            const tp = root.TVTempPaper;

            let paperAccId = '';
            if (accPick && accPick !== '__temp__' && accPick.startsWith('paper_')) {
                paperAccId = accPick;
            } else if (tp?.ensureTempAccount) {
                if (chosenMode !== 'backtest' && tp.removeTempAccount) tp.removeTempAccount(stratName);
                const cur = br?.resolveDisplayCurrency?.(stratName) || 'USD';
                const acc = tp.ensureTempAccount(stratName, { currency: cur, initialBalance: 100000 });
                paperAccId = acc?.id || tp.getTempAccountId?.(stratName) || '';
            }
            const runner = root.TVIndicatorStrategyRunner;
            const feed = runner?.getCurrentFeedMeta?.(symbol) || { broker: '', server: '' };
            const baseSym = runner?.normBaseSym ? runner.normBaseSym(symbol) : String(symbol).split(':').pop().toUpperCase();
            const nRes = runner?.normResToken ? runner.normResToken(resolution) : String(resolution).toUpperCase();
            if (br?.setSignalSource) br.setSignalSource(stratName, chosenSource);
            if (br?.setRunMode) await br.setRunMode(stratName, chosenMode, paperAccId || undefined);
            if (paperAccId && root.TVIndicatorStrategyStore?.saveConfig) {
                const curCfg = root.TVIndicatorStrategyStore.getConfigSync?.(paperAccId) || {};
                await root.TVIndicatorStrategyStore.saveConfig(paperAccId, { ...curCfg, indicatorName: stratName, enabled: chosenMode !== 'backtest', runMode: chosenMode, strategyOnlyLock: true, boundSymbol: baseSym, boundRes: nRes, boundBroker: feed.broker || '', boundServer: feed.server || '' });
            }
            if (chosenMode === 'backtest') root.TVLiveSession?.clearSession?.(stratName);
            else root.TVLiveSession?.startSession?.(stratName, chosenMode, startedAtMs, { drawMarker: false, signalSource: chosenSource, accountId: paperAccId, symbol, res: nRes, broker: feed.broker || '', server: feed.server || '' });
            if (shouldPlot) await plotStudyIfNeeded(stratName, symbol, resolution, true);
            if (chosenMode !== 'backtest') { root.TVLiveSession?.drawStartMarker?.(stratName, startedAtMs, chosenMode); root.TVLiveSession?.syncLiveCatchUp?.(stratName); }
            if (chosenMode === 'backtest') {
                if (br?.openStandaloneTest) await br.openStandaloneTest(stratName, symbol, resolution, { plotted: shouldPlot });
                if (chosenSource === 'tv_chart') {
                    root.TVBacktestAutoSync?.unregister?.(stratName);
                    root.FyersAPI?.showToast?.('TV Chart Only ready — click Record TV Chunks in Chains (zero headless calculation)', 'info', 3400);
                } else {
                    const info = br?.getBuffer?.(stratName)?.cachedInfo;
                    root.TVBacktestAutoSync?.register?.(stratName, { accountId: paperAccId, symbol, res: nRes, signalSource: 'headless', lastBarCount: info?.barsCount || 0, lastSpanEndMs: info?.endMs || 0 });
                    root.FyersAPI?.showToast?.('Backtest complete — auto-updates as cache grows (Paper only)', 'info', 2800);
                }
                if (paperAccId && pt?.selectTabAccount) pt.selectTabAccount(paperAccId, false);
                if (paperAccId && root.TVBrokerPanel) root.TVBrokerPanel.inspectedPaperAccountId = paperAccId;
                return;
            }
            root.TVBacktestAutoSync?.unregister?.(stratName);
            if (paperAccId) { if (runner?.activatePaperModeForStrategy) runner.activatePaperModeForStrategy(paperAccId); else pt?.selectTabAccount?.(paperAccId, true); }
            if (root.TVBrokerPanel) { root.TVBrokerPanel.subTabs.paper = 'positions'; root.TVBrokerPanel.renderOrPatch?.('paper', true); }
            root.TVBottomDock?.openTab?.('paper');
            root.TVPaperStrategyTabs?.injectSubTabs?.();
            if (chosenMode === 'replay') { root.TVBarReplay?.openPanel?.(); root.FyersAPI?.showToast?.('Paper Replay active — select starting bar on chart (Paper only)', 'success', 3400); }
            else root.FyersAPI?.showToast?.('Paper Live started — persisted across reloads (no broker orders)', 'success', 3400);
        }

        ov.querySelector('#tv-sl-run').onclick = async () => {
            const stratName = ov.querySelector('#tv-sl-script').value;
            const targetVal = ov.querySelector('#tv-sl-target').value;
            const accPick = ov.querySelector('#tv-sl-acc').value;
            const chosenSource = ov.querySelector('#tv-sl-source')?.value === 'tv_chart' ? 'tv_chart' : 'headless';
            const startRaw = ov.querySelector('#tv-sl-start')?.value || '';
            const parsedStart = startRaw ? Date.parse(startRaw) : NaN;
            const startedAtMs = Number.isFinite(parsedStart) && parsedStart > 0 ? parsedStart : Date.now();
            const shouldPlot = Boolean(ov.querySelector('#tv-sl-plot').checked);
            if (!stratName || !targetVal) return;
            const [symbol, resolution] = targetVal.split('|');
            close();
            await launchSelected(stratName, symbol, resolution, accPick, chosenSource, mode, shouldPlot, startedAtMs);
        };
        return ov;
    }

    function injectPaperLauncherButton() {
        if (typeof document === 'undefined') return false;
        const bp = root.TVBrokerPanel;
        const slot = (bp?.slots?.get?.('paper')) || document.getElementById('tv-dock-slot-paper');
        const host = slot?.querySelector('.tv-bp-filter-row, .tv-bp-subtabs');
        if (!host || host.querySelector('#tv-open-strat-launcher-btn')) return false;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.id = 'tv-open-strat-launcher-btn';
        btn.className = 'tv-bp-btn';
        btn.title = 'Launch a Paper-only strategy (Backtest, Paper Live, or Paper Replay)';
        btn.style.cssText = 'height:24px;padding:0 9px;border-radius:6px;border:1px solid rgba(41,98,255,0.4);background:rgba(41,98,255,0.08);color:#1d4ed8;font-size:11px;font-weight:700;cursor:pointer;white-space:nowrap;';
        btn.textContent = '+ Test Strategy';
        btn.onclick = (e) => { e.stopPropagation(); openModal(); };
        host.insertBefore(btn, host.firstChild);
        return true;
    }

    let _slotObserver = null;
    function watchPaperSlot() {
        if (_slotObserver || typeof MutationObserver === 'undefined' || typeof document === 'undefined') return;
        const slot = document.getElementById('tv-dock-slot-paper');
        if (!slot) return;
        _slotObserver = new MutationObserver(() => {
            if (!slot.querySelector('#tv-open-strat-launcher-btn')) injectPaperLauncherButton();
        });
        _slotObserver.observe(slot, { childList: true, subtree: true });
    }

    function init() {
        if (_paperBtnBound || typeof document === 'undefined') return;
        _paperBtnBound = true;
        injectPaperLauncherButton();
        watchPaperSlot();
        root.addEventListener('tv_paper_state_updated', () => { watchPaperSlot(); injectPaperLauncherButton(); });
        root.addEventListener('tv_bottom_dock_tab_changed', () => { watchPaperSlot(); injectPaperLauncherButton(); });
        setTimeout(() => { watchPaperSlot(); injectPaperLauncherButton(); }, 1500);
    }

    const api = { MODE_META, listLocalStrategies, listPaperAccounts, listCachedTargets, openModal, injectPaperLauncherButton, init };
    if (root) root.TVStrategyLauncher = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
