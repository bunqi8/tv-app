/**
 * Universal Strategy Chain Protocol (`window.TVChainProtocol`)
 * ------------------------------------------------------------
 * Pure module (zero DOM / `<head>` cost; runs under `node --test`).
 * Separates **global platform concerns** (identical across every strategy)
 * from **strategy-specific visuals & entry/exit rules**:
 *   1. Global Chain Policy (`Sequential (1 chain)` vs `Overlapping (parallel)`
 *      + `maxConcurrentChains: 1..20`), synced cleanly to runtime, backtest,
 *      and any plotted TradingView study exposing legacy exec-mode inputs.
 *   2. Standardized native TradingView WebGL chain plot slots (works across
 *      40K+ bars with zero custom-canvas limit) so every strategy shows
 *      identical chain start / entry / leg exit / chain close markers and
 *      the TV Chart Reader extracts chain events directly from `study.data()`.
 */
(function (root) {
    'use strict';

    const POLICY_STORAGE_KEY = 'tv_strat_chain_policy_v1';
    const DEFAULT_MAX_PARALLEL = 5;

    const STANDARD_PLOTS = Object.freeze([
        Object.freeze({ id: 'tv_chain_start', type: 'shapes', role: 'chain_start', title: 'Chain Start', plottype: 'shape_cross', location: 'BelowBar', color: '#3B82F6', size: 'tiny', visible: true }),
        Object.freeze({ id: 'tv_entry_long', type: 'shapes', role: 'entry_long', title: 'Entry (Long)', plottype: 'shape_triangle_up', location: 'BelowBar', color: '#089981', size: 'tiny', visible: true }),
        Object.freeze({ id: 'tv_entry_short', type: 'shapes', role: 'entry_short', title: 'Entry (Short)', plottype: 'shape_triangle_down', location: 'AboveBar', color: '#F23645', size: 'tiny', visible: true }),
        Object.freeze({ id: 'tv_leg_exit', type: 'shapes', role: 'leg_exit', title: 'Leg Exit', plottype: 'shape_circle', location: 'AboveBar', color: '#F59E0B', size: 'tiny', visible: true }),
        Object.freeze({ id: 'tv_chain_tp', type: 'shapes', role: 'chain_tp', title: 'Chain Exit (TP)', plottype: 'shape_circle', location: 'AboveBar', color: '#10B981', size: 'small', visible: true }),
        Object.freeze({ id: 'tv_chain_sl', type: 'shapes', role: 'chain_sl', title: 'Chain Exit (SL)', plottype: 'shape_xcross', location: 'BelowBar', color: '#EF4444', size: 'small', visible: true }),
        Object.freeze({ id: 'tv_active_sl', type: 'line', role: 'active_sl', title: 'Active SL (Data)', plottype: 0, linewidth: 1, linestyle: 2, color: '#F23645', transparency: 100, trackPrice: false, visible: false, display: 8 }),
        Object.freeze({ id: 'tv_active_tp', type: 'line', role: 'active_tp', title: 'Active TP (Data)', plottype: 0, linewidth: 1, linestyle: 2, color: '#089981', transparency: 100, trackPrice: false, visible: false, display: 8 }),
    ]);

    const ROLE_BY_PLOT_ID = Object.freeze(STANDARD_PLOTS.reduce((acc, p) => { acc[p.id] = p.role; return acc; }, {}));
    const LEGACY_ROLE_MAP = Object.freeze({
        plot_buy: 'entry_long',
        plot_sell: 'entry_short',
        plot_ha_exit: 'leg_exit',
        plot_exit: 'leg_exit',
        plot_tp_hit: 'chain_tp',
        plot_sl_hit: 'chain_sl',
        plot_active_sl: 'active_sl',
        plot_active_tp: 'active_tp',
    });

    function buildStandardPlots() {
        return STANDARD_PLOTS.map((p) => ({ id: p.id, type: p.type }));
    }

    function buildStandardStyles() {
        const out = {};
        for (const p of STANDARD_PLOTS) {
            out[p.id] = p.type === 'shapes'
                ? { title: p.title, isHidden: false, text: '' }
                : { title: p.title, histogramBase: 0, joinPoints: false };
        }
        return out;
    }

    function buildStandardDefaultsStyles() {
        const out = {};
        for (const p of STANDARD_PLOTS) {
            out[p.id] = p.type === 'shapes'
                ? { plottype: p.plottype, location: p.location, color: p.color, textColor: p.color, size: p.size, visible: p.visible }
                : { plottype: p.plottype, linewidth: p.linewidth, linestyle: p.linestyle, color: p.color, transparency: p.transparency, trackPrice: p.trackPrice, visible: p.visible, ...(p.display !== undefined ? { display: p.display } : {}) };
        }
        return out;
    }

    function normalizePolicy(raw) {
        const r = raw && typeof raw === 'object' ? raw : {};
        const allow = Boolean(
            r.allowConcurrentChains !== undefined
                ? r.allowConcurrentChains
                : (String(r.mode || r.chainMode || '').toLowerCase() === 'overlapping' || String(r.mode || r.chainMode || '').toLowerCase() === 'concurrent')
        );
        const rawMax = Number(r.maxConcurrentChains ?? r.maxOverlap ?? DEFAULT_MAX_PARALLEL);
        const maxConcurrentChains = Number.isFinite(rawMax) ? Math.max(1, Math.min(20, Math.round(rawMax))) : DEFAULT_MAX_PARALLEL;
        return {
            mode: allow ? 'concurrent' : 'sequential',
            allowConcurrentChains: allow,
            maxConcurrentChains,
        };
    }

    function loadGlobalPolicy() {
        try {
            const raw = root.localStorage?.getItem?.(POLICY_STORAGE_KEY);
            return normalizePolicy(raw ? JSON.parse(raw) : null);
        } catch (_) {
            return normalizePolicy(null);
        }
    }

    function saveGlobalPolicy(raw) {
        const policy = normalizePolicy(raw);
        try {
            const json = JSON.stringify({ mode: policy.mode, maxConcurrentChains: policy.maxConcurrentChains });
            if (root.localStorage && root.localStorage.getItem(POLICY_STORAGE_KEY) !== json) {
                root.localStorage.setItem(POLICY_STORAGE_KEY, json);
            }
        } catch (_) {}
        return policy;
    }

    const POLICY_MODE_RE = /^(in_)?(exec_?mode|chain_?mode|setup_?exec_?mode)$/i;
    const POLICY_MAX_RE = /^(in_)?(max_?overlap|max_?concurrent(_?chains)?|max_?parallel(_?chains)?)$/i;

    function isGlobalPolicyInput(inp) {
        const id = String(inp?.id || '').trim();
        return Boolean(id && (POLICY_MODE_RE.test(id) || POLICY_MAX_RE.test(id)));
    }

    function buildLegacyPolicyOverrides(inputDefs, policyRaw) {
        const policy = normalizePolicy(policyRaw);
        const out = {};
        for (const inp of (Array.isArray(inputDefs) ? inputDefs : [])) {
            const id = String(inp?.id || '').trim();
            if (!id) continue;
            if (POLICY_MODE_RE.test(id)) {
                const opts = Array.isArray(inp.options) ? inp.options : [];
                const pick = policy.allowConcurrentChains
                    ? (opts.find((o) => /overlap|concurr|parallel/i.test(String(o))) || 'Overlapping')
                    : (opts.find((o) => /seq|single/i.test(String(o))) || 'Sequential');
                out[id] = String(pick);
            } else if (POLICY_MAX_RE.test(id)) {
                out[id] = policy.maxConcurrentChains;
            }
        }
        return out;
    }

    function mergePolicyIntoHeadlessInputs(inputDefs, baseInputs, policyRaw) {
        const merged = { ...(baseInputs && typeof baseInputs === 'object' ? baseInputs : {}) };
        const patch = buildLegacyPolicyOverrides(inputDefs, policyRaw);
        for (const [k, v] of Object.entries(patch)) merged[k] = v;
        return merged;
    }

    const _lastModifyByStudy = new Map(); // studyId -> { sig, atMs }
    const MODIFY_COOLDOWN_MS = 2500;

    function samePolicyVal(id, a, b) {
        if (String(a) === String(b)) return true;
        if (POLICY_MAX_RE.test(id)) return Number(a) === Number(b);
        if (POLICY_MODE_RE.test(id)) {
            const isConc = (v) => /overlap|concurr|parallel/i.test(String(v || ''));
            const isSeq = (v) => /seq|single/i.test(String(v || ''));
            if (isConc(a) && isConc(b)) return true;
            if (isSeq(a) && isSeq(b)) return true;
        }
        return false;
    }

    function applyPolicyToChartStudy(strategyName, policyRaw, inputDefs = null, opts = {}) {
        const policy = normalizePolicy(policyRaw);
        try {
            const ch = root.tvWidget?.activeChart?.();
            if (!ch?.getAllStudies || !ch?.getStudyById) return { applied: false, changed: false };
            const want = String(strategyName || '').trim().toLowerCase();
            const match = (ch.getAllStudies() || []).find((s) => s && String(s.name || '').trim().toLowerCase() === want);
            if (!match?.id) return { applied: false, changed: false };
            const api = ch.getStudyById(match.id);
            if (!api || typeof api.getInputValues !== 'function' || typeof api.setInputValues !== 'function') {
                return { applied: false, changed: false };
            }
            const curVals = api.getInputValues() || [];
            const defs = Array.isArray(inputDefs) && inputDefs.length ? inputDefs : curVals;
            const overrides = buildLegacyPolicyOverrides(defs, policy);
            if (!Object.keys(overrides).length) return { applied: false, changed: false };
            let changed = false;
            const nextVals = curVals.map((item) => {
                if (item && Object.prototype.hasOwnProperty.call(overrides, item.id)) {
                    const nv = overrides[item.id];
                    if (!samePolicyVal(item.id, item.value, nv)) changed = true;
                    return { ...item, value: nv };
                }
                return item;
            });
            if (!changed) return { applied: true, changed: false };
            const sig = JSON.stringify(overrides);
            const now = Date.now();
            const prev = _lastModifyByStudy.get(match.id);
            if (!opts.bypassCooldown && prev && prev.sig === sig && (now - prev.atMs) < MODIFY_COOLDOWN_MS) {
                return { applied: true, changed: false, throttled: true };
            }
            _lastModifyByStudy.set(match.id, { sig, atMs: now });
            api.setInputValues(nextVals);
            return { applied: true, changed: true };
        } catch (_) {
            return { applied: false, changed: false };
        }
    }

    function readNativeChainPlotsFromStudy(study) {
        const out = {
            hasStandardPlots: false,
            slotMap: {},
            counts: { chain_start: 0, entry_long: 0, entry_short: 0, leg_exit: 0, chain_tp: 0, chain_sl: 0 },
            firstEventMs: 0,
            lastEventMs: 0,
            events: [],
        };
        if (!study) return out;
        try {
            const plots = study.metaInfo?.()?.plots || [];
            let stdHits = 0;
            for (let i = 0; i < plots.length; i++) {
                const pid = String(plots[i]?.id || '');
                const role = ROLE_BY_PLOT_ID[pid] || LEGACY_ROLE_MAP[pid] || '';
                if (!role) continue;
                out.slotMap[role] = i + 1; // study.data() row layout: [timeSec, plot0, plot1, ...]
                if (ROLE_BY_PLOT_ID[pid]) stdHits++;
            }
            out.hasStandardPlots = stdHits >= 4;
            const d = study.data?.();
            if (!d || typeof d.each !== 'function') return out;
            const shapeRoles = ['chain_start', 'entry_long', 'entry_short', 'leg_exit', 'chain_tp', 'chain_sl'];
            d.each((_idx, row) => {
                if (!row) return;
                const tMs = Number(row[0] || 0) * (Number(row[0] || 0) < 1e10 ? 1000 : 1);
                if (!(tMs > 0)) return;
                for (let r = 0; r < shapeRoles.length; r++) {
                    const role = shapeRoles[r];
                    const col = out.slotMap[role];
                    if (!col || !Number.isFinite(row[col])) continue;
                    out.counts[role] += 1;
                    if (!out.firstEventMs || tMs < out.firstEventMs) out.firstEventMs = tMs;
                    if (tMs > out.lastEventMs) out.lastEventMs = tMs;
                    if (role !== 'chain_start') {
                        const slCol = out.slotMap.active_sl;
                        const tpCol = out.slotMap.active_tp;
                        out.events.push({
                            time: tMs,
                            role,
                            sl: (slCol && Number.isFinite(row[slCol])) ? Number(row[slCol]) : 0,
                            tp: (tpCol && Number.isFinite(row[tpCol])) ? Number(row[tpCol]) : 0,
                        });
                    }
                }
            });
        } catch (_) {}
        return out;
    }

    function formatMarkerLegendText() {
        return '▲ Long · ▼ Short · ● Leg/BE Exit · ● TP · ✕ SL · # Overlap';
    }

    const _savedPlotDisplay = new Map();
    const NATIVE_SHAPE_RE = /^tv_(chain_start|entry_long|entry_short|leg_exit|chain_tp|chain_sl)$/;
    function syncNativeStudyPlotShapes(strategyName, hideShapes) {
        try {
            const ch = root.tvWidget?.activeChart?.();
            const want = String(strategyName || '').trim().toLowerCase();
            if (!ch?.getAllStudies || !want) return false;
            const stObj = (ch.getAllStudies() || []).find((s) => s && String(s.name || '').trim().toLowerCase() === want);
            if (!stObj?.id) return false;
            const cw = ch._chartWidget || root.tvWidget?._innerWindow?.()?.chartWidgetCollection?.activeChartWidget?.value?.();
            const mw = cw?.model?.();
            const mdl = mw && typeof mw.model === 'function' ? mw.model() : mw;
            const st = mdl?.getStudyById?.(stObj.id) || (mdl?.dataSources?.() || []).find((d) => d?.id?.() === stObj.id);
            const styles = st?.properties?.()?.styles?.childs?.();
            if (!styles) return false;
            let touched = false;
            for (const key of Object.keys(styles)) {
                if (key.startsWith('_')) continue;
                const sc = styles[key]?.childs?.();
                const disp = sc?.display;
                if (!disp || typeof disp.value !== 'function' || typeof disp.setValue !== 'function') continue;
                const pt = String(sc.plottype?.value?.() || '');
                if (!NATIVE_SHAPE_RE.test(key) && !pt.startsWith('shape_')) continue;
                const mapKey = `${stObj.id}|${key}`;
                if (hideShapes) {
                    const cur = disp.value();
                    if (!_savedPlotDisplay.has(mapKey) && cur !== 8 && cur !== 0) _savedPlotDisplay.set(mapKey, cur);
                    if (cur !== 8) { disp.setValue(8); touched = true; } // DataWindow only: zero noisy native plotshapes
                } else if (_savedPlotDisplay.has(mapKey)) {
                    const orig = _savedPlotDisplay.get(mapKey);
                    _savedPlotDisplay.delete(mapKey);
                    if (disp.value() !== orig) { disp.setValue(orig); touched = true; }
                }
            }
            return touched;
        } catch (_) { return false; }
    }

    const EXT_PLOT_ID_RE = /^(in_)?(show_?(orig(inal)?|lines?|box(es)?|labels?|table|card|status|visuals?|overlays?|indicator|ha_?data|leg_?labels|drawings?))$/i;
    const EXT_PLOT_NAME_RE = /(original indicator|status card|status table|draw risk|external plot|ha o\/h\/l\/c|compact leg numbers|candle color|color candles|plot supertrend)/i;

    function isExternalPlotInput(inp) {
        if (!inp || inp.type !== 'bool') return false;
        const id = String(inp.id || '').trim();
        const nm = String(inp.name || '').trim();
        return Boolean((id && EXT_PLOT_ID_RE.test(id)) || (nm && EXT_PLOT_NAME_RE.test(nm)));
    }

    function applyDefaultExternalPlotOff(inputDefs, userInputs) {
        const out = { ...(userInputs && typeof userInputs === 'object' ? userInputs : {}) };
        for (const inp of (Array.isArray(inputDefs) ? inputDefs : [])) {
            if (!isExternalPlotInput(inp)) continue;
            if (!Object.prototype.hasOwnProperty.call(out, inp.id)) out[inp.id] = false;
        }
        return out;
    }

    function getStudyChartState(stratName) {
        const want = String(stratName || '').trim().toLowerCase();
        if (!want) return { hasChart: false, onChart: false, visible: false };
        try {
            const ch = root.tvWidget?.activeChart?.();
            if (!ch || typeof ch.getAllStudies !== 'function') return { hasChart: false, onChart: false, visible: false };
            const stObj = (ch.getAllStudies() || []).find((s) => s && String(s.name || '').trim().toLowerCase() === want);
            if (!stObj) return { hasChart: true, onChart: false, visible: false };
            const src = ch._chartWidget?.model?.()?.getStudyById?.(stObj.id);
            const vp = src?.properties?.()?.visible;
            const visible = vp && typeof vp.value === 'function' ? Boolean(vp.value()) : true;
            return { hasChart: true, onChart: true, visible, studyId: stObj.id, source: src || null };
        } catch (_) { return { hasChart: false, onChart: false, visible: false }; }
    }

    function watchStudyLifecycle(stratName, onChange) {
        if (typeof onChange !== 'function') return () => {};
        const unsubs = [];
        try {
            const ch = root.tvWidget?.activeChart?.();
            const model = ch?._chartWidget?.model?.();
            const colEv = model?.dataSourceCollectionChanged?.();
            if (colEv && typeof colEv.subscribe === 'function') {
                colEv.subscribe(null, onChange);
                unsubs.push(() => { try { colEv.unsubscribe?.(null, onChange); } catch (_) {} });
            }
            const st = getStudyChartState(stratName);
            const vp = st.source?.properties?.()?.visible;
            if (vp && typeof vp.subscribe === 'function') {
                vp.subscribe(null, onChange);
                unsubs.push(() => { try { vp.unsubscribe?.(null, onChange); } catch (_) {} });
            }
        } catch (_) {}
        return () => { for (const fn of unsubs) { try { fn(); } catch (_) {} } };
    }

    const api = {
        POLICY_STORAGE_KEY,
        DEFAULT_MAX_PARALLEL,
        STANDARD_PLOTS,
        buildStandardPlots,
        buildStandardStyles,
        buildStandardDefaultsStyles,
        normalizePolicy,
        loadGlobalPolicy,
        saveGlobalPolicy,
        isGlobalPolicyInput,
        buildLegacyPolicyOverrides,
        mergePolicyIntoHeadlessInputs,
        applyPolicyToChartStudy,
        readNativeChainPlotsFromStudy,
        syncNativeStudyPlotShapes,
        getStudyChartState,
        watchStudyLifecycle,
        formatMarkerLegendText,
        isExternalPlotInput,
        applyDefaultExternalPlotOff,
    };
    if (root) root.TVChainProtocol = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
