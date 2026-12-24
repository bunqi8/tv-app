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
            sub: 'All Cached bars · HL + TV ledgers',
            cta: 'Run Backtest',
            accent: '#2962ff',
            defaultPlot: false,
            desc: 'Saves to one unified <b>Strategy Account</b> with separate <b>HL</b> (Headless) &amp; <b>TV</b> (Chart) ledgers inside — switch anytime, persists until deleted.',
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
            desc: '<b>Warmup silently, trade fresh:</b> earlier bars warm up indicators &amp; trendlines only — zero trades execute before your Replay cut bar.',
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
            .tvsl-box { width:560px; max-width:96vw; background:var(--tvsl-bg); color:var(--tvsl-fg); border:1px solid var(--tvsl-bd); border-radius:13px; box-shadow:0 24px 60px rgba(0,0,0,.32); overflow:visible; }
            .tvsl-hdr { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:13px 18px; border-bottom:1px solid var(--tvsl-bd); background:var(--tvsl-sub-bg); border-radius:13px 13px 0 0; }
            .tvsl-title { display:flex; align-items:center; gap:8px; font-size:14px; font-weight:750; }
            .tvsl-safe { display:inline-flex; align-items:center; gap:4px; height:21px; padding:0 8px; border-radius:999px; font-size:10px; font-weight:700; background:rgba(8,153,129,0.12); color:#047857; border:1px solid rgba(8,153,129,0.3); }
            .tvsl-x { width:28px; height:28px; display:inline-flex; align-items:center; justify-content:center; border:1px solid var(--tvsl-bd); border-radius:7px; background:var(--tvsl-bg); color:var(--tvsl-mut); cursor:pointer; }
            .tvsl-x:hover { color:var(--tvsl-fg); background:var(--tvsl-hover); }
            .tvsl-body { padding:15px 18px; display:flex; flex-direction:column; gap:13px; font-size:12px; }
            .tvsl-modes { display:grid; grid-template-columns:repeat(3,1fr); gap:8px; }
            .tvsl-mcard { text-align:left; padding:10px 11px; border-radius:10px; border:1.5px solid var(--tvsl-bd); background:var(--tvsl-sub-bg); color:var(--tvsl-fg); cursor:pointer; transition:border-color .14s, background .14s, box-shadow .14s; display:flex; flex-direction:column; gap:2px; }
            .tvsl-mcard:hover { background:var(--tvsl-hover); }
            .tvsl-mcard .mt { font-size:12.5px; font-weight:700; display:flex; align-items:center; gap:6px; }
            .tvsl-mcard .md { width:7px; height:7px; border-radius:50%; background:var(--m-col); flex-shrink:0; }
            .tvsl-mcard .ms { font-size:10.5px; color:var(--tvsl-mut); line-height:1.25; }
            .tvsl-mcard.active { border-color:var(--m-col); background:color-mix(in srgb, var(--m-col) 9%, var(--tvsl-bg)); box-shadow:0 0 0 2px color-mix(in srgb, var(--m-col) 18%, transparent); }
            .tvsl-grid2 { display:grid; grid-template-columns:1fr 1fr; gap:11px; }
            .tvsl-lbl { display:flex; flex-direction:column; gap:5px; min-width:0; }
            .tvsl-lbl > span { font-size:11px; font-weight:650; color:var(--tvsl-mut); display:flex; align-items:center; justify-content:space-between; gap:6px; }
            .tvsl-sel { height:36px; padding:0 10px; border:1px solid var(--tvsl-bd); border-radius:8px; background:var(--tvsl-input); color:var(--tvsl-fg); font-size:12px; outline:none; width:100%; box-sizing:border-box; }
            .tvsl-sel:focus { border-color:#2962ff; box-shadow:0 0 0 2px rgba(41,98,255,0.16); }
            .tvsl-src-grid { display:grid; grid-template-columns:1fr 1fr; gap:8px; }
            .tvsl-src-btn { text-align:left; padding:8px 10px; border-radius:9px; border:1.5px solid var(--tvsl-bd); background:var(--tvsl-sub-bg); color:var(--tvsl-fg); cursor:pointer; display:flex; flex-direction:column; gap:2px; transition:all .14s; }
            .tvsl-src-btn:hover { background:var(--tvsl-hover); }
            .tvsl-src-btn .st { font-size:12px; font-weight:700; display:flex; align-items:center; justify-content:space-between; gap:4px; }
            .tvsl-src-btn .ss { font-size:10px; color:var(--tvsl-mut); line-height:1.25; }
            .tvsl-src-btn.active { border-color:#2962ff; background:rgba(41,98,255,0.08); box-shadow:0 0 0 2px rgba(41,98,255,0.14); }
            .tvsl-rep-box { padding:10px 11px; border-radius:9px; border:1px solid rgba(217,119,6,0.34); background:rgba(245,158,11,0.07); display:flex; flex-direction:column; gap:7px; }
            .tvsl-rep-top { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; }
            .tvsl-rep-pill { display:inline-flex; align-items:center; gap:5px; height:21px; padding:0 8px; border-radius:999px; font-size:10.5px; font-weight:700; background:rgba(217,119,6,0.15); color:#b45309; }
            .tvsl-warm-pill { display:inline-flex; align-items:center; height:20px; padding:0 7px; border-radius:999px; font-size:10px; font-weight:700; background:rgba(8,153,129,0.12); color:#047857; }
            .tvsl-plot { display:flex; align-items:center; gap:8px; padding:9px 11px; border-radius:8px; border:1px solid var(--tvsl-bd); background:var(--tvsl-sub-bg); font-size:11.5px; color:var(--tvsl-fg); cursor:pointer; }
            .tvsl-plot input { width:14px; height:14px; accent-color:#2962ff; margin:0; cursor:pointer; }
            .tvsl-desc { font-size:11px; color:var(--tvsl-mut); line-height:1.45; padding:0 2px; }
            .tvsl-ftr { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:12px 18px; border-top:1px solid var(--tvsl-bd); background:var(--tvsl-sub-bg); border-radius:0 0 13px 13px; }
            .tvsl-btn { height:34px; padding:0 14px; border-radius:8px; border:1px solid var(--tvsl-bd); background:var(--tvsl-bg); color:var(--tvsl-fg); font-size:12px; font-weight:600; cursor:pointer; transition:all .12s; }
            .tvsl-btn:hover { background:var(--tvsl-hover); }
            .tvsl-btn.cta { border:none; color:#fff; font-weight:700; min-width:146px; }
            .tvsl-btn.cta:disabled { opacity:.45; cursor:not-allowed; }
            @media (max-width:540px) { .tvsl-modes, .tvsl-grid2, .tvsl-src-grid { grid-template-columns:1fr; } }
        `;
        document.head.appendChild(st);
    }

    function isStratCode(src) {
        return /this\.signals\s*=|\bsignals\s*(?::\s*(?:function|\([^)]*\)\s*=>)|\()|strategy\.(buy|sell)|emitSignal/.test(String(src || ''));
    }

    function listLocalStrategies() {
        return listStrategyEntries().map((x) => x.name);
    }

    function listStrategyEntries() {
        const meta = new Map();
        const put = (name, code, source) => {
            const nm = String(name || '').trim();
            if (!nm || (code != null && !isStratCode(code))) return;
            const k = nm.toLowerCase();
            if (!meta.has(k)) meta.set(k, { name: nm, source });
        };
        try {
            const inds = root.TVLocalStore?.getIndicators?.() || null;
            if (inds && typeof inds === 'object') Object.entries(inds).forEach(([k, v]) => put((v && v.name) || k, typeof v === 'string' ? v : (v && v.code), 'local'));
        } catch (_) {}
        try {
            const raw = root.localStorage?.getItem('tv_local_indicators');
            const parsed = raw ? JSON.parse(raw) : null;
            const arr = Array.isArray(parsed) ? parsed : (parsed && typeof parsed === 'object' ? Object.values(parsed) : []);
            arr.forEach((item) => { if (item && typeof item === 'object') put(item.name || item.description, item.code || item.source, 'local'); });
        } catch (_) {}
        try {
            const rem = root.ScriptRepoManager?.remoteIndicators;
            if (Array.isArray(rem)) rem.forEach((r) => { if (r && isStratCode(r.code)) put(r.name || r.description, r.code, 'remote'); });
        } catch (_) {}
        try {
            const reg = root.TVIndicatorStrategies;
            if (reg && typeof reg === 'object') Object.values(reg).forEach((s) => { if (s && s.name) put(s.name, null, 'default'); });
        } catch (_) {}
        return Array.from(meta.values()).sort((a, b) => a.name.localeCompare(b.name));
    }

    function listPaperAccounts() {
        try {
            const all = root.PaperTrading?.getAccounts?.() || [];
            return all.filter((a) => a && String(a.id || '').startsWith('paper_') && !String(a.id).startsWith('paper_temp_'));
        } catch (_) { return []; }
    }

    function fmtBarCompact(n) {
        const v = Number(n || 0);
        if (v >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
        if (v >= 1e3) return `${(v / 1e3).toFixed(v >= 1e4 ? 0 : 1)}K`;
        return String(v);
    }

    function formatBrokerLabel(broker) {
        const raw = String(broker || '').trim();
        if (!raw) return '';
        const up = raw.toUpperCase();
        if (up.startsWith('MT5@')) return raw.slice(4);
        if (up.startsWith('FYERS')) return 'FYERS';
        return raw;
    }

    function normTfToken(r) {
        const u = String(r || '').trim().toUpperCase();
        if (u === '1D' || u === 'D1' || u === 'DAY' || u === 'DAILY') return 'D';
        if (u === '1W' || u === 'W1' || u === 'WEEK' || u === 'WEEKLY') return 'W';
        if (u === '1MO' || u === '1MN' || u === 'MN1' || u === 'MN' || u === 'MONTH' || u === 'MONTHLY') return 'M';
        return u;
    }

    function tfLabel(tf) {
        const u = normTfToken(tf);
        if (u === 'D') return '1D';
        if (u === 'W') return '1W';
        if (u === 'M') return '1M';
        if (/^\d+$/.test(u)) {
            const m = Number(u);
            return m >= 60 && m % 60 === 0 ? `${m / 60}H` : `${m}m`;
        }
        return u;
    }

    function groupCachedSymbols(cacheRows, curChart = null) {
        const map = new Map();
        const curSym = String(curChart?.sym || '').trim();
        const curBare = curSym.split(':').pop().toUpperCase();
        for (const m of (Array.isArray(cacheRows) ? cacheRows : [])) {
            if (!m || !(m.barCount > 0)) continue;
            const sym = String(m.symbol || '').trim();
            const res = normTfToken(m.res);
            if (!sym || !res || res === '1T') continue;
            const broker = String(m.broker || '').trim();
            const isFyers = broker.toUpperCase().startsWith('FYERS');
            const fullSym = sym.includes(':') ? sym : (isFyers ? `NSE:${sym}` : sym);
            const gKey = `${broker.toUpperCase()}|${fullSym.toUpperCase()}`;
            let g = map.get(gKey);
            if (!g) {
                g = { key: gKey, symbol: fullSym, broker, brokerLabel: formatBrokerLabel(broker), bases: {}, totalBars: 0, isActiveChart: false };
                map.set(gKey, g);
            }
            const prev = g.bases[res];
            if (!prev || Number(m.barCount) > Number(prev.barCount)) {
                g.bases[res] = {
                    res, barCount: Number(m.barCount || 0),
                    start: m.spanStartSec ? new Date(m.spanStartSec * 1000).toISOString().slice(0, 10) : '',
                    end: m.spanEndSec ? new Date(m.spanEndSec * 1000).toISOString().slice(0, 10) : '',
                };
            }
            g.totalBars = Math.max(g.totalBars, Number(m.barCount || 0));
        }
        const groups = Array.from(map.values()).sort((a, b) => b.totalBars - a.totalBars);
        if (curSym) {
            const match = groups.find((g) => g.symbol.split(':').pop().toUpperCase() === curBare);
            if (match) match.isActiveChart = true;
            else groups.unshift({ key: `CHART|${curSym.toUpperCase()}`, symbol: curSym, broker: '', brokerLabel: 'Chart', bases: {}, totalBars: 0, isActiveChart: true });
        }
        for (const g of groups) {
            const parts = Object.values(g.bases).sort((a, b) => b.barCount - a.barCount).map((b) => `${tfLabel(b.res)} ${fmtBarCompact(b.barCount)}`);
            const bTag = g.brokerLabel ? ` · ${g.brokerLabel}` : '';
            g.label = `${g.symbol}${bTag}${parts.length ? ` (${parts.join(' · ')})` : ''}${g.isActiveChart ? ' · Active Chart' : ''}`;
        }
        return groups;
    }

    function buildTimeframeOptions(group, curChart = null) {
        const bases = (group && group.bases) || {};
        const groups = [];
        const seen = new Set();
        const pushOpt = (bucket, value, hint) => {
            const v = normTfToken(value);
            if (!v || seen.has(v)) return;
            seen.add(v);
            bucket.push({ value: v, label: hint ? `${tfLabel(v)} (${hint})` : tfLabel(v) });
        };
        if (bases['1']) {
            const arr = [];
            for (const m of ['1', '2', '3', '5', '10', '15', '30', '45', '60', '120', '180', '240']) {
                pushOpt(arr, m, m === '1' ? `${fmtBarCompact(bases['1'].barCount)}b` : 'from 1m');
            }
            groups.push({ label: `Intraday · 1m cache (${bases['1'].start || '?'}→${bases['1'].end || '?'})`, options: arr });
        }
        if (bases.D) {
            const arr = [];
            pushOpt(arr, 'D', `${fmtBarCompact(bases.D.barCount)}b`);
            pushOpt(arr, 'W', 'from 1D');
            pushOpt(arr, 'M', 'from 1D');
            groups.push({ label: `Higher TF · 1D cache (${bases.D.start || '?'}→${bases.D.end || '?'})`, options: arr });
        }
        const secBase = bases['5S'] || bases['1S'];
        if (secBase) {
            const arr = [];
            for (const s of (secBase.res === '1S' ? ['1S', '5S', '15S', '30S'] : ['5S', '15S', '30S'])) {
                pushOpt(arr, s, s === secBase.res ? `${fmtBarCompact(secBase.barCount)}b` : `from ${secBase.res}`);
            }
            groups.push({ label: `Seconds · ${secBase.res} cache`, options: arr });
        }
        const curTf = normTfToken(curChart?.res || '');
        if (group?.isActiveChart && curTf && !seen.has(curTf)) {
            groups.unshift({ label: 'Active Chart', options: [{ value: curTf, label: `${tfLabel(curTf)} (Active Chart)` }] });
            seen.add(curTf);
        }
        if (!groups.length) {
            const fallback = [];
            for (const tf of ['1', '5', '15', '30', '60', '240', 'D', 'W']) pushOpt(fallback, tf, 'chart');
            groups.push({ label: 'Timeframes (no local cache yet)', options: fallback });
        }
        return groups;
    }

    async function listCachedTargets() {
        const bc = root.TVBarCache;
        try {
            return (bc && typeof bc.listAllCaches === 'function') ? (await bc.listAllCaches() || []) : [];
        } catch (_) { return []; }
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
            const curRes = normTfToken(ch.resolution?.() || '');
            const wantRes = normTfToken(resolution || '');
            if (wantRes && curRes && curRes !== wantRes && typeof ch.setResolution === 'function') {
                await new Promise((res) => { try { ch.setResolution(wantRes, () => res()); } catch (_) { res(); } setTimeout(res, 1200); });
            }
            if (root.TVStrategyPlotController?.syncActiveChart) {
                await root.TVStrategyPlotController.syncActiveChart();
            } else if (typeof ch.createStudy === 'function' && !(ch.getAllStudies?.() || []).some((s) => String(s.name || '').toLowerCase() === stratName.toLowerCase())) {
                await ch.createStudy(stratName, false, false);
            }
            return true;
        } catch (_) { return false; }
    }

    async function openModal(defaultMode = 'backtest', opts = {}) {
        if (typeof document === 'undefined') return null;
        document.getElementById(MODAL_ID)?.remove();
        injectStyles();

        const scriptEntries = listStrategyEntries();
        const preName = String(opts?.preselectScript || '').trim();
        if (preName && !scriptEntries.some((x) => x.name.toLowerCase() === preName.toLowerCase())) {
            scriptEntries.unshift({ name: preName, source: 'chart' });
        }
        const scripts = scriptEntries.map((x) => x.name);
        const byScriptName = new Map(scriptEntries.map((x) => [x.name.toLowerCase(), x]));
        const selectedScriptInit = preName ? (scriptEntries.find((x) => x.name.toLowerCase() === preName.toLowerCase())?.name || preName) : (scripts[0] || '');
        const rawCaches = await listCachedTargets();
        const savedPaper = listPaperAccounts();
        const curChart = (() => {
            try {
                const ch = root.tvWidget?.activeChart?.();
                return { sym: ch?.symbol?.() || '', res: normTfToken(ch?.resolution?.() || '5') };
            } catch (_) { return { sym: '', res: '5' }; }
        })();
        const symGroups = groupCachedSymbols(rawCaches, curChart);
        const byGroupKey = new Map(symGroups.map((g) => [g.key, g]));

        let mode = MODE_META[defaultMode] ? defaultMode : 'backtest';
        const dark = isDarkTheme();
        const closeIcon = root.TVOrderUI?.ICONS?.close || '✕';

        const ov = document.createElement('div');
        ov.id = MODAL_ID;
        ov.style.cssText = dark
            ? '--tvsl-bg:#1e222d;--tvsl-sub-bg:#181b25;--tvsl-fg:#d1d4dc;--tvsl-mut:#868993;--tvsl-bd:#2a2e39;--tvsl-input:#131722;--tvsl-hover:#2a2e39;'
            : '--tvsl-bg:#ffffff;--tvsl-sub-bg:#f8fafc;--tvsl-fg:#131722;--tvsl-mut:#64748b;--tvsl-bd:#e0e3eb;--tvsl-input:#ffffff;--tvsl-hover:#f1f5f9;';

        const lxs = root.TVLauncherSelects;
        let chosenSource = mode === 'backtest' ? 'headless' : 'tv_chart';
        const activeReplayCutSec = Number((root.TVBarReplay?.isActive?.() && root.TVBarReplay?.getCutoffSec?.()) || 0);
        const replayActiveMs = activeReplayCutSec > 0 ? activeReplayCutSec * 1000 : 0;
        const fmtReplayCut = (ms) => (root.TVLiveSession?.formatStartLabel ? root.TVLiveSession.formatStartLabel(ms) : new Date(ms).toISOString().slice(0, 16).replace('T', ' '));

        const buildScriptItems = () => scriptEntries.map((s) => ({
            value: s.name,
            label: s.name,
            group: s.source === 'local' ? 'Local Scripts' : (s.source === 'remote' ? 'Remote Repo' : (s.source === 'default' ? 'Built-in / Default' : 'Active Chart')),
            badges: [{ label: s.source === 'local' ? 'Local' : (s.source === 'remote' ? 'Remote' : 'Default'), tone: s.source === 'local' ? 'blue' : (s.source === 'remote' ? 'violet' : '') }],
            sub: s.source === 'local' ? 'Runs Headless (All Cached) & TV Chart' : 'Runs on TradingView Chart',
        }));

        const buildAccountItems = () => {
            const list = [{
                value: '__temp__',
                label: 'Strategy Account',
                group: 'Auto-Saved Strategy Account',
                triggerBadges: [{ label: 'Saved', tone: 'blue' }, { label: '$100K', tone: '' }],
                badges: [{ label: 'HL + TV', tone: 'violet' }, { label: 'Saved', tone: 'blue' }, { label: '$100K', tone: '' }],
                sub: 'One saved account with internal HL & TV ledgers · persists until deleted',
            }];
            for (const a of savedPaper) {
                const cur = String(a.currency || 'USD').toUpperCase();
                const eq = Number(a.balance ?? a.initialBalance ?? 0);
                const eqTxt = `${cur === 'INR' ? '₹' : '$'}${eq >= 1000 ? `${(eq / 1000).toFixed(eq >= 10000 ? 0 : 1)}K` : eq.toFixed(0)}`;
                const boundStrat = root.TVIndicatorStrategyStore?.getConfigSync?.(a.id)?.indicatorName || '';
                list.push({
                    value: String(a.id),
                    label: String(a.name || a.id),
                    group: 'Saved Paper Accounts',
                    triggerBadges: [{ label: eqTxt, tone: '' }],
                    badges: [...(boundStrat ? [{ label: '⚡', tone: 'violet' }] : []), { label: cur, tone: 'blue' }, { label: eqTxt, tone: '' }],
                    sub: boundStrat ? `Bound: ${boundStrat} · persists balance & history` : 'Saved Paper account · persists balance & history',
                });
            }
            return list;
        };

        const buildSymItems = (m) => {
            const ordered = m === 'backtest' ? symGroups : [...symGroups.filter((g) => g.isActiveChart), ...symGroups.filter((g) => !g.isActiveChart)];
            return ordered.map((g) => {
                const bInfo = lxs?.shortBrokerBadge ? lxs.shortBrokerBadge(g.brokerLabel) : { label: g.brokerLabel, tone: '' };
                const baseList = Object.values(g.bases || {}).sort((a, b) => b.barCount - a.barCount);
                const topBase = baseList[0];
                const rangeTxt = (topBase && lxs?.fmtRangeCompact) ? lxs.fmtRangeCompact(topBase.start ? Date.parse(topBase.start) / 1000 : 0, topBase.end ? Date.parse(topBase.end) / 1000 : 0) : '';
                const chips = baseList.map((b) => `${tfLabel(b.res)} ${fmtBarCompact(b.barCount)}`);
                const trigBadges = [...(bInfo.label ? [bInfo] : []), ...(g.isActiveChart ? [{ label: 'Active', tone: 'green' }] : (topBase ? [{ label: `${tfLabel(topBase.res)} ${fmtBarCompact(topBase.barCount)}`, tone: '' }] : []))];
                return {
                    value: g.key,
                    label: g.symbol,
                    group: g.isActiveChart ? 'Active Chart' : (bInfo.label === 'FYERS' ? 'Indian Market · FYERS' : 'Cached Forex / Crypto / Metals'),
                    triggerBadges: trigBadges,
                    badges: [...(bInfo.label ? [bInfo] : []), ...(g.isActiveChart ? [{ label: 'Active Chart', tone: 'green' }] : [])],
                    sub: [g.brokerLabel && g.brokerLabel !== bInfo.label ? g.brokerLabel : '', rangeTxt].filter(Boolean).join(' · '),
                    chips,
                    search: `${g.symbol} ${g.brokerLabel} ${g.broker}`,
                };
            });
        };

        const buildTfItems = (group, preferTf = '') => {
            const ogs = buildTimeframeOptions(group, curChart);
            const items = [];
            for (const og of ogs) {
                for (const o of og.options) {
                    const hintM = /\(([^)]+)\)/.exec(o.label);
                    const hint = hintM ? hintM[1] : '';
                    items.push({
                        value: o.value,
                        label: tfLabel(o.value),
                        group: og.label,
                        badges: hint ? [{ label: hint, tone: hint.startsWith('from') ? 'blue' : 'green' }] : [],
                        search: `${o.value} ${o.label}`,
                    });
                }
            }
            const flat = items.map((x) => x.value);
            const pick = (preferTf && flat.includes(normTfToken(preferTf))) ? normTfToken(preferTf) : (group?.isActiveChart && flat.includes(curChart.res) ? curChart.res : (flat.includes('5') ? '5' : (flat[0] || '5')));
            return { items, pick };
        };

        const initGroup = (mode === 'backtest' ? symGroups[0] : symGroups.find((g) => g.isActiveChart)) || symGroups[0] || null;
        const initTf = buildTfItems(initGroup, mode !== 'backtest' ? curChart.res : '');
        let selScriptVal = selectedScriptInit;
        let selAccVal = '__temp__';
        let selSymVal = (mode === 'backtest' ? symGroups[0]?.key : symGroups.find((g) => g.isActiveChart)?.key) || symGroups[0]?.key || '';
        let selTfVal = initTf.pick;

        const readSelectedTarget = () => {
            const g = byGroupKey.get(selSymVal) || symGroups[0] || null;
            return g ? { symbol: g.symbol, broker: g.broker || '', resolution: normTfToken(selTfVal || curChart.res || '5') } : null;
        };
        const computeWarmupHint = (nm) => {
            try {
                const code = root.TVHeadlessPine?.findLocalScriptSource?.(nm) || '';
                const est = code && root.TVWarmupEstimator?.estimateStrategyWarmup?.(code);
                return est?.minBars > 0 ? `Warmup ~${est.recommendedBars || est.minBars}b` : '';
            } catch (_) { return ''; }
        };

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
                    <div class="tvsl-lbl">
                        <span>Strategy Script <em id="tv-sl-warm" style="font-style:normal;font-size:10px;color:#047857;font-weight:700;"></em></span>
                        <div id="tv-sl-script-slot"></div>
                    </div>
                    <div class="tvsl-lbl">
                        <span>Paper Account</span>
                        <div id="tv-sl-acc-slot"></div>
                    </div>
                </div>
                <div class="tvsl-grid2" style="grid-template-columns:minmax(0,1.55fr) minmax(0,0.85fr);">
                    <div class="tvsl-lbl">
                        <span>Symbol &amp; Server Cache</span>
                        <div id="tv-sl-symbol-slot"></div>
                    </div>
                    <div class="tvsl-lbl">
                        <span>Timeframe</span>
                        <div id="tv-sl-tf-slot"></div>
                    </div>
                </div>
                <div class="tvsl-lbl">
                    <span>Dual Ledgers <em style="font-style:normal;font-weight:400;color:var(--tvsl-mut);">(one account · switch anytime)</em></span>
                    <div class="tvsl-src-grid" aria-label="Included Internal Ledgers">
                        <div class="tvsl-src-btn active" style="cursor:default;pointer-events:none;border-color:rgba(37,99,235,0.4);background:rgba(37,99,235,0.06);">
                            <span class="st">Headless (HL) <span class="tvlxs-badge blue">Auto</span></span>
                            <span class="ss">Runs All Cached bars + delta catch-up for local scripts</span>
                        </div>
                        <div class="tvsl-src-btn" id="tv-sl-tv-card" style="cursor:default;pointer-events:none;border-color:rgba(5,150,105,0.35);background:rgba(5,150,105,0.05);">
                            <span class="st">TV Chart (TV) <span class="tvlxs-badge green" id="tv-sl-tv-badge">On Plot</span></span>
                            <span class="ss" id="tv-sl-tv-sub">Fills automatically whenever indicator is plotted on chart</span>
                        </div>
                    </div>
                </div>
                <div id="tv-sl-replay-box" class="tvsl-rep-box" style="display:${mode === 'replay' ? 'flex' : 'none'};">
                    <div class="tvsl-rep-top">
                        <span class="tvsl-rep-pill">${replayActiveMs > 0 ? `● Cut: ${esc(fmtReplayCut(replayActiveMs))}` : 'Syncs automatically to Bar Replay cut'}</span>
                        <span class="tvsl-warm-pill">Warmup only · Trade fresh</span>
                    </div>
                    <div style="font-size:11px;color:var(--tvsl-mut);line-height:1.4;">
                        Earlier candles warm up EMAs, ATR &amp; trendlines silently with <b>zero pre-start trades</b>. Trades open only from ${replayActiveMs > 0 ? `<b>${esc(fmtReplayCut(replayActiveMs))}</b>` : 'the bar you pick in Bar Replay'}.
                    </div>
                </div>
                <label class="tvsl-lbl" id="tv-sl-start-wrap" style="display:${mode === 'live' ? 'flex' : 'none'};">
                    <span>Start Tracking From <em style="font-style:normal;font-weight:400;">(blank = Now: ${esc(fmtReplayCut(Date.now()))})</em></span>
                    <div style="display:flex;gap:6px;">
                        <input type="datetime-local" id="tv-sl-start" class="tvsl-sel" style="flex:1;" />
                        <button type="button" class="tvsl-btn" id="tv-sl-pick-bar" style="height:36px;padding:0 11px;white-space:nowrap;border-color:rgba(8,153,129,0.45);color:#047857;">Pick on Chart</button>
                    </div>
                </label>
                <label class="tvsl-plot">
                    <input type="checkbox" id="tv-sl-plot" ${MODE_META[mode].defaultPlot ? 'checked' : ''} />
                    <span>Also plot indicator on the chart <span id="tv-sl-plot-hint" style="color:var(--tvsl-mut);">(${MODE_META[mode].defaultPlot ? 'recommended for ' + MODE_META[mode].label : 'off by default for Backtest'})</span></span>
                </label>
                <div class="tvsl-desc" id="tv-sl-desc">${MODE_META[mode].desc}</div>
                <div id="tv-sl-dup-hint" style="display:none;font-size:11px;padding:6px 9px;border-radius:7px;background:rgba(245,158,11,0.12);border:1px solid rgba(217,119,6,0.35);color:#92400e;"></div>
            </div>
            <div class="tvsl-ftr">
                <span style="font-size:10.5px;color:var(--tvsl-mut);">Persists across reloads &amp; cache clears.</span>
                <div style="display:flex;gap:8px;">
                    <button type="button" class="tvsl-btn" id="tv-sl-cancel">Cancel</button>
                    <button type="button" class="tvsl-btn cta" id="tv-sl-run" ${!scripts.length ? 'disabled' : ''} style="background:${MODE_META[mode].accent};">${esc(MODE_META[mode].cta)}</button>
                </div>
            </div>
        </div>`;

        document.body.appendChild(ov);
        const mkSel = (slotId, optsSel) => {
            const host = ov.querySelector(slotId);
            if (!host) return null;
            if (lxs?.createRichSelect) {
                const inst = lxs.createRichSelect({ ...optsSel, isDark: dark });
                host.appendChild(inst.el);
                return inst;
            }
            const s = document.createElement('select');
            s.className = 'tvsl-sel';
            s.id = optsSel.id || '';
            s.innerHTML = optsSel.items.map((x) => `<option value="${esc(x.value)}"${String(x.value) === String(optsSel.value) ? ' selected' : ''}>${esc(x.label)}</option>`).join('');
            s.onchange = () => optsSel.onChange?.(s.value);
            host.appendChild(s);
            return { getValue: () => s.value, setValue: (v) => { s.value = String(v); }, setItems: (it, v) => { s.innerHTML = it.map((x) => `<option value="${esc(x.value)}"${String(x.value) === String(v ?? s.value) ? ' selected' : ''}>${esc(x.label)}</option>`).join(''); } };
        };
        const syncWarm = (nm) => { const wEl = ov.querySelector('#tv-sl-warm'); if (wEl) wEl.textContent = computeWarmupHint(nm); };
        const syncPlotHint = () => {
            const plotEl = ov.querySelector('#tv-sl-plot');
            const isPlot = Boolean(plotEl?.checked);
            const ph = ov.querySelector('#tv-sl-plot-hint');
            if (ph) ph.textContent = isPlot ? '(both HL & TV ledgers fill side-by-side)' : '(HL runs now · plot anytime to fill TV ledger)';
            const tvB = ov.querySelector('#tv-sl-tv-badge');
            const tvS = ov.querySelector('#tv-sl-tv-sub');
            if (tvB) tvB.textContent = isPlot ? 'Active' : 'On Plot';
            if (tvS) tvS.textContent = isPlot ? 'Captures live/plotted TradingView signals alongside HL' : 'Fills automatically whenever indicator is plotted on chart';
        };
        const syncSourceBtns = (nextSrc) => {
            chosenSource = nextSrc === 'tv_chart' ? 'tv_chart' : 'headless';
            if (chosenSource === 'tv_chart') { const pe = ov.querySelector('#tv-sl-plot'); if (pe) pe.checked = true; }
            syncPlotHint();
        };
        const findExistingRuns = (nm, sym, res, brk) => {
            const st = root.TVStrategySnapshotStore;
            const out = st?.findAllMatchingAccounts ? st.findAllMatchingAccounts(nm, sym, res, brk) : [];
            const seen = new Set(out.map((x) => x.accountId));
            const baseId = st?.makeCanonicalAccountId ? st.makeCanonicalAccountId(nm, { symbol: sym, res, broker: brk }) : '';
            for (const a of (root.PaperTrading?._meta?.accounts || [])) {
                if (!a || !a.id || seen.has(a.id) || !a.id.startsWith('paper_temp_strat_')) continue;
                if (baseId && (a.id === baseId || a.id.startsWith(`${baseId}_r`))) {
                    seen.add(a.id);
                    out.push({ accountId: a.id, strategyName: a.strategyName || nm, symbol: sym, res, broker: a.boundServer || brk });
                }
            }
            return out;
        };
        const syncDupHint = () => {
            const el = ov.querySelector('#tv-sl-dup-hint');
            if (!el) return;
            const nm = scriptSel?.getValue() || selScriptVal;
            const tgt = readSelectedTarget();
            const hits = (nm && tgt) ? findExistingRuns(nm, tgt.symbol, tgt.resolution, tgt.broker) : [];
            if (!hits.length) { el.style.display = 'none'; return; }
            el.style.display = 'block';
            el.innerHTML = `⚠ <b>${hits.length} saved run${hits.length === 1 ? '' : 's'}</b> already exist for this strategy, ticker, timeframe &amp; server. Launching will ask to <b>Open Existing</b>, <b>Rerun Same</b>, or <b>Start Fresh (Keep Old)</b>.`;
        };
        const scriptSel = mkSel('#tv-sl-script-slot', { id: 'tv-sl-script', items: buildScriptItems(), value: selScriptVal, searchPlaceholder: 'Search strategies…', minPopWidth: 320, maxTriggerBadges: 1, onChange: (v) => { selScriptVal = v; syncWarm(v); const meta = byScriptName.get(String(v || '').toLowerCase()); syncSourceBtns((meta && meta.source !== 'local') ? 'tv_chart' : (mode === 'backtest' ? 'headless' : 'tv_chart')); syncDupHint(); } });
        mkSel('#tv-sl-acc-slot', { id: 'tv-sl-acc', items: buildAccountItems(), value: selAccVal, searchPlaceholder: 'Search Paper accounts…', minPopWidth: 310, maxTriggerBadges: 2, onChange: (v) => { selAccVal = v; } });
        const tfSel = mkSel('#tv-sl-tf-slot', { id: 'tv-sl-tf', items: initTf.items, value: selTfVal, searchPlaceholder: 'Filter timeframe…', minPopWidth: 230, maxTriggerBadges: 1, onChange: (v) => { selTfVal = v; syncDupHint(); } });
        const symSel = mkSel('#tv-sl-symbol-slot', { id: 'tv-sl-symbol', items: buildSymItems(mode), value: selSymVal, searchPlaceholder: 'Search ticker, server, broker…', minPopWidth: 380, maxTriggerBadges: 2, onChange: (v) => { selSymVal = v; const nextTf = buildTfItems(byGroupKey.get(v) || null, selTfVal); selTfVal = nextTf.pick; tfSel?.setItems(nextTf.items, nextTf.pick); syncDupHint(); } });
        syncWarm(selScriptVal);
        syncPlotHint();
        syncDupHint();

        const close = () => { lxs?.closeActive?.(); ov.remove(); };
        const syncModeUI = (nextMode) => {
            mode = MODE_META[nextMode] ? nextMode : 'backtest';
            const meta = MODE_META[mode];
            ov.querySelectorAll('.tvsl-mcard').forEach((b) => b.classList.toggle('active', b.getAttribute('data-sl-mode') === mode));
            syncSourceBtns(mode === 'backtest' ? 'headless' : 'tv_chart');
            const stWrap = ov.querySelector('#tv-sl-start-wrap');
            if (stWrap) stWrap.style.display = mode === 'live' ? 'flex' : 'none';
            const repBox = ov.querySelector('#tv-sl-replay-box');
            if (repBox) repBox.style.display = mode === 'replay' ? 'flex' : 'none';
            const plotEl = ov.querySelector('#tv-sl-plot');
            if (plotEl) plotEl.checked = meta.defaultPlot;
            syncPlotHint();
            const desc = ov.querySelector('#tv-sl-desc');
            if (desc) desc.innerHTML = meta.desc;
            const symItems = buildSymItems(mode);
            selSymVal = symItems[0]?.value || selSymVal;
            symSel?.setItems(symItems, selSymVal);
            const nextTf = buildTfItems(byGroupKey.get(selSymVal) || null, mode !== 'backtest' ? curChart.res : selTfVal);
            selTfVal = nextTf.pick;
            tfSel?.setItems(nextTf.items, selTfVal);
            const runBtn = ov.querySelector('#tv-sl-run');
            if (runBtn) { runBtn.textContent = meta.cta; runBtn.style.background = meta.accent; }
        };

        ov.querySelectorAll('.tvsl-mcard').forEach((b) => b.addEventListener('click', () => syncModeUI(b.getAttribute('data-sl-mode'))));
        ov.querySelector('#tv-sl-plot')?.addEventListener('change', syncPlotHint);
        ov.querySelector('#tv-sl-close').onclick = close;
        ov.querySelector('#tv-sl-cancel').onclick = close;
        ov.querySelector('#tv-sl-pick-bar')?.addEventListener('click', () => {
            const stratName = scriptSel?.getValue() || selScriptVal;
            const tgt = readSelectedTarget();
            const shouldPlot = Boolean(ov.querySelector('#tv-sl-plot').checked);
            if (!stratName || !tgt) return;
            close();
            root.TVLiveSession?.startSelectBarOnChart?.(stratName, mode, async (pickedMs) => {
                await launchSelected(stratName, tgt.symbol, tgt.resolution, selAccVal, chosenSource, mode, shouldPlot, pickedMs, tgt.broker, false);
            });
        });
        ov.onclick = (e) => { if (e.target === ov) close(); };

        async function launchSelected(stratName, symbol, resolution, accPick, srcVal, chosenMode, shouldPlot, startedAtMs, selectedBroker = '', awaitingReplayCut = false) {
            const br = root.TVStrategyTesterBridge;
            const pt = root.PaperTrading;
            const tp = root.TVTempPaper;

            const runner = root.TVIndicatorStrategyRunner;
            const pc = root.TVStrategyPlotController;
            const parsedSel = pc?.parseBrokerHint ? pc.parseBrokerHint(selectedBroker) : { broker: '', server: '' };
            const feedRaw = runner?.getCurrentFeedMeta?.(symbol) || { broker: '', server: '' };
            const effBroker = String(parsedSel.broker || feedRaw.broker || '').trim().toLowerCase();
            const feed = {
                broker: effBroker,
                server: effBroker === 'fyers' ? '' : (parsedSel.server || (parsedSel.broker && parsedSel.broker !== feedRaw.broker ? '' : (feedRaw.server || '')))
            };
            const baseSym = runner?.normBaseSym ? runner.normBaseSym(symbol) : String(symbol).split(':').pop().toUpperCase();
            const nRes = runner?.normResToken ? runner.normResToken(resolution) : normTfToken(resolution);
            let paperAccId = '', forceFreshRerun = false;
            if (accPick && accPick !== '__temp__' && accPick.startsWith('paper_')) {
                paperAccId = accPick;
            } else if (tp?.ensureTempAccount) {
                const combo = { symbol: baseSym, res: nRes, broker: feed.server || feed.broker };
                const existingRuns = findExistingRuns(stratName, baseSym, nRes, feed.server || feed.broker);
                let targetTempId = existingRuns[0]?.accountId || (tp.getTempAccountId?.(stratName, combo) || '');
                if (existingRuns.length > 0 && root.TVStrategyLifecycle?.confirmModal) {
                    const choice = await root.TVStrategyLifecycle.confirmModal({
                        title: `"${stratName}" already exists (${baseSym} · ${nRes})`,
                        body: `${existingRuns.length} saved account${existingRuns.length === 1 ? '' : 's'} already exist on ${feed.server || feed.broker || 'this feed'}.\n• Open Existing keeps all saved trades & runs.\n• Rerun Same replaces only this ${chosenMode.toUpperCase()} ledger.\n• Start Fresh creates a separate run account (#${existingRuns.length + 1}) and keeps older runs intact.`,
                        buttons: [
                            { id: 'cancel', label: 'Cancel' },
                            { id: 'fresh', label: 'Start Fresh (Keep Old)' },
                            { id: 'rerun', label: 'Rerun Same', cls: 'dan' },
                            { id: 'continue', label: 'Open Existing', cls: 'pri' },
                        ],
                    });
                    if (!choice || choice === 'cancel') return;
                    if (choice === 'continue') {
                        paperAccId = existingRuns[0].accountId;
                        if (tp.switchStrategyModeView) tp.switchStrategyModeView(paperAccId, chosenMode);
                        if (pt?.selectTabAccount) pt.selectTabAccount(paperAccId, false);
                        if (root.TVBrokerPanel) { root.TVBrokerPanel.inspectedPaperAccountId = paperAccId; root.TVBrokerPanel.renderOrPatch?.('paper', true); }
                        root.TVBottomDock?.openTab?.('paper');
                        root.TVPaperStrategyTabs?.openSubTab?.(chosenMode === 'backtest' ? 'chains' : 'positions');
                        if (chosenMode === 'backtest') root.TVStrategySnapshotUI?.checkSilentCacheDelta?.(paperAccId);
                        root.FyersAPI?.showToast?.(`Opened existing "${stratName}" account (saved runs kept)`, 'info', 2600);
                        return;
                    }
                    if (choice === 'fresh') {
                        const existingIds = (pt?._meta?.accounts || []).map((a) => a && a.id).filter(Boolean);
                        targetTempId = root.TVStrategySnapshotStore?.makeFreshAccountId?.(stratName, combo, existingIds) || `${targetTempId}_r${existingRuns.length + 1}`;
                    } else if (choice === 'rerun') {
                        forceFreshRerun = true;
                    }
                }
                const isFyersSym = /^(NSE|BSE|MCX):/i.test(symbol) || /NIFTY|SENSEX|BANKEX/i.test(baseSym);
                const cur = isFyersSym ? 'INR' : 'USD';
                const acc = tp.ensureTempAccount(stratName, { accountId: targetTempId || undefined, currency: cur, initialBalance: 100000, combo });
                paperAccId = acc?.id || targetTempId || '';
                if (chosenMode !== 'backtest' && paperAccId && tp.resetModeScope) tp.resetModeScope(paperAccId, chosenMode);
                if (paperAccId && tp.switchStrategyModeView) tp.switchStrategyModeView(paperAccId, chosenMode);
            }
            if (br?.setSignalSource) br.setSignalSource(stratName, srcVal);
            if (br?.setRunMode) await br.setRunMode(stratName, chosenMode, paperAccId || undefined);
            if (paperAccId && root.TVIndicatorStrategyStore?.saveConfig) {
                const curCfg = root.TVIndicatorStrategyStore.getConfigSync?.(paperAccId) || {};
                await root.TVIndicatorStrategyStore.saveConfig(paperAccId, { ...curCfg, indicatorName: stratName, enabled: chosenMode !== 'backtest', runMode: chosenMode, strategyOnlyLock: true, boundSymbol: baseSym, boundRes: nRes, boundBroker: feed.broker || '', boundServer: feed.server || '' });
            }
            if (accPick && accPick !== '__temp__' && accPick.startsWith('paper_') && chosenMode === 'backtest') root.TVPaperModeScopes?.switchPaperScope?.(paperAccId, 'backtest', { silent: true });
            if (chosenMode === 'backtest') root.TVLiveSession?.clearSession?.(stratName);
            else root.TVLiveSession?.startSession?.(stratName, chosenMode, startedAtMs, { drawMarker: false, awaitingReplayCut: Boolean(awaitingReplayCut && chosenMode === 'replay'), signalSource: srcVal, accountId: paperAccId, symbol, res: nRes, broker: feed.broker || '', server: feed.server || '' });
            if (paperAccId && pc?.register) {
                pc.register({ accountId: paperAccId, strategyName: stratName, symbol, res: nRes, broker: selectedBroker || feed.broker, server: feed.server || '', plotEnabled: shouldPlot });
            }
            root.TVStratTabSession?.saveTabStrategy?.({
                strategyName: stratName, accountId: paperAccId, symbol, res: nRes,
                broker: feed.broker || '', server: feed.server || '',
                runMode: chosenMode, signalSource: srcVal, plotEnabled: shouldPlot,
                activeSub: chosenMode === 'backtest' ? 'chains' : 'positions', dockOpen: true,
            });
            if (shouldPlot) await plotStudyIfNeeded(stratName, symbol, nRes, true);
            if (chosenMode !== 'backtest' && !awaitingReplayCut) { root.TVLiveSession?.drawStartMarker?.(stratName, startedAtMs, chosenMode); root.TVLiveSession?.syncLiveCatchUp?.(stratName); }
            if (chosenMode === 'backtest') {
                if (br?.openStandaloneTest) await br.openStandaloneTest(stratName, symbol, resolution, { plotted: shouldPlot, broker: selectedBroker, accountId: paperAccId, forceFull: forceFreshRerun });
                if (srcVal === 'tv_chart') {
                    root.TVBacktestAutoSync?.unregister?.(stratName);
                    root.FyersAPI?.showToast?.('TV ledger ready — plotting chart signals', 'info', 2800);
                } else {
                    const info = br?.getBuffer?.(stratName)?.cachedInfo;
                    root.TVBacktestAutoSync?.register?.(stratName, { accountId: paperAccId, symbol, res: nRes, signalSource: 'headless', lastBarCount: info?.barsCount || 0, lastSpanEndMs: info?.endMs || 0 });
                    root.FyersAPI?.showToast?.(shouldPlot ? 'Saved Strategy Account ready — HL & TV ledgers filling' : 'Backtest saved to HL ledger (plot anytime for TV ledger)', 'info', 2800);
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
            if (chosenMode === 'replay') {
                if (!(replayActiveMs > 0)) root.TVBarReplay?.openPanel?.();
                root.FyersAPI?.showToast?.(awaitingReplayCut ? 'Paper Replay ready — pick your start bar (earlier bars warm up only)' : `Paper Replay anchored at ${fmtReplayCut(startedAtMs)} (warmup only before cut)`, 'success', 3800);
            } else root.FyersAPI?.showToast?.('Paper Live started — persisted across reloads (no broker orders)', 'success', 3400);
        }

        ov.querySelector('#tv-sl-run').onclick = async () => {
            const stratName = scriptSel?.getValue() || selScriptVal;
            const tgt = readSelectedTarget();
            const startRaw = ov.querySelector('#tv-sl-start')?.value || '';
            const parsedStart = startRaw ? Date.parse(startRaw) : NaN;
            const awaitingCut = mode === 'replay' && !(replayActiveMs > 0);
            const startedAtMs = mode === 'replay' ? (replayActiveMs > 0 ? replayActiveMs : 0) : (Number.isFinite(parsedStart) && parsedStart > 0 ? parsedStart : Date.now());
            const shouldPlot = Boolean(ov.querySelector('#tv-sl-plot').checked);
            if (!stratName || !tgt) return;
            close();
            await launchSelected(stratName, tgt.symbol, tgt.resolution, selAccVal, chosenSource, mode, shouldPlot, startedAtMs, tgt.broker, awaitingCut);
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
            if (!slot.querySelector('#tv-open-strat-launcher-btn')) {
                _slotObserver.disconnect();
                try { injectPaperLauncherButton(); }
                finally { _slotObserver.takeRecords?.(); _slotObserver.observe(slot, { childList: true, subtree: true }); }
            }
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

    const api = { MODE_META, listLocalStrategies, listStrategyEntries, listPaperAccounts, listCachedTargets, groupCachedSymbols, buildTimeframeOptions, formatBrokerLabel, openModal, injectPaperLauncherButton, init };
    if (root) root.TVStrategyLauncher = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
