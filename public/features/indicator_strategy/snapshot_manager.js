/**
 * Persistent Strategy Snapshot Manager (`window.TVStrategySnapshotManager`)
 * --------------------------------------------------------------------------
 * Thin browser coordinator connecting `TVStrategySnapshotStore` (IndexedDB),
 * `TVStrategySnapshotSync` (fingerprint, delta fetch, overlap verify),
 * `TVWarmupEstimator`, `TVHeadlessPine`, and `TVTempPaper`.
 * Keeps `tester_bridge.js` and `paper_strategy_tabs.js` concise and modular.
 */
(function (root) {
    'use strict';

    const _catchUpInFlight = new Set();
    const _pinnedByAccount = new Map(); // accountId -> fingerprint.pinnedFees

    const getStore = () => root.TVStrategySnapshotStore;
    const getSync = () => root.TVStrategySnapshotSync;
    const getTemp = () => root.TVTempPaper;
    const getHp = () => root.TVHeadlessPine;
    const getWarmup = () => root.TVWarmupEstimator;
    const getM = () => root.TVStrategyTesterMath;

    function getAccountId(strategyName, signalSource = 'headless', combo = null) {
        const st = getStore();
        if (st?.makeAccountId) return st.makeAccountId(strategyName, signalSource, combo);
        return getTemp()?.getTempAccountId?.(strategyName, combo) || '';
    }

    function getPinnedFees(accountId) {
        if (!accountId) return null;
        return _pinnedByAccount.get(String(accountId)) || getStore()?.getMetaSync?.(accountId)?.fingerprint?.pinnedFees || null;
    }

    function buildCurrentSpecAndSizing(sym, viewOpts = {}, explicitAccount = null) {
        const bd = root.TVBrokerDefaults?.resolveFromWindow?.(sym, explicitAccount) || {};
        const custom = Boolean(viewOpts._sizingCustom);
        const sizing = {
            fixedLots: custom ? Math.max(0.0001, Number(viewOpts.fixedLots) || 0.01) : Math.max(0.0001, Number(bd.defaultLots || viewOpts.fixedLots || 0.01)),
            commissionPerLot: custom ? Math.max(0, Number(viewOpts.commissionPerLot) || 0) : Math.max(0, Number(bd.commissionPerLot ?? viewOpts.commissionPerLot ?? 0)),
            // Historical runs pin spreadPips from explicit account/custom value ONLY (avoid live ask-bid drift unless user opts in)
            spreadPips: custom ? Math.max(0, Number(viewOpts.spreadPips) || 0) : Math.max(0, Number((explicitAccount?.spreadPips ?? viewOpts.spreadPips) || 0)),
            slippagePips: custom ? Math.max(0, Number(viewOpts.slippagePips) || 0) : Math.max(0, Number(bd.slippagePips ?? viewOpts.slippagePips ?? 0)),
            swapPerLotPerDay: custom ? (Number(viewOpts.swapPerLotPerDay) || 0) : (Number(bd.swapPerLotPerDay ?? viewOpts.swapPerLotPerDay ?? 0) || 0),
            swapTzOffsetSec: Number(bd.swapTzOffsetSec || 0),
        };
        const spec = {
            source: String(bd.source || 'inferred'),
            contractSize: Number(bd.contractSize || root.PaperTrading?.getSymbolSpec?.(sym)?.contractSize || 1),
            pipUnit: Number(bd.pipUnit || 0.01),
            digits: Number(bd.digits ?? 2),
        };
        return { sizing, spec, bd };
    }

    async function hydrateSavedAccountsIntoPaper() {
        const st = getStore();
        const tp = getTemp();
        const pt = root.PaperTrading;
        if (!st || !tp || !pt?._meta?.accounts) return [];
        const metas = await st.hydrateMetas();
        let added = 0;
        for (const m of metas) {
            if (!m || !m.accountId || !st.isPersistentSandboxId(m.accountId)) continue;
            if (m.fingerprint?.pinnedFees) _pinnedByAccount.set(m.accountId, m.fingerprint.pinnedFees);
            const acc = tp.ensureTempAccount(m.strategyName || 'Strategy', {
                accountId: m.accountId,
                signalSource: m.signalSource || st.parseSourceFromAccountId(m.accountId),
                combo: { symbol: m.symbol, res: m.res, broker: m.broker },
                currency: m.currency || 'USD',
                initialBalance: Number(m.initialCapital || 100000),
            });
            if (acc) {
                acc.persistentSandbox = true;
                acc.signalSource = m.signalSource || st.parseSourceFromAccountId(m.accountId) || 'headless';
                acc.snapshotSizeBytes = Number(m.sizeBytes || 0);
                acc.snapshotSignalCount = Number(m.signalCount || 0);
                acc.snapshotSyncState = m.syncState || 'synced';
                added++;
            }
        }
        if (added > 0 && typeof pt.notifyListeners === 'function') {
            try { pt.notifyListeners(); } catch (_) {}
        }
        return metas;
    }

    async function saveRunSnapshot(opts = {}) {
        const st = getStore();
        const sy = getSync();
        if (!st || !sy || !opts.strategyName) return null;
        const src = opts.signalSource === 'tv_chart' ? 'tv_chart' : 'headless';
        const sym = String(opts.sym || opts.symbol || '').trim();
        const res = String(opts.res || opts.resolution || '5').trim();
        const broker = String(opts.broker || '').trim();
        const combo = { symbol: sym, res, broker };
        const accountId = (opts.accountId && st.isPersistentSandboxId(opts.accountId))
            ? opts.accountId
            : st.makeAccountId(opts.strategyName, src, combo);
        const signals = Array.isArray(opts.signals) ? opts.signals : [];
        const code = opts.code || getHp()?.findLocalScriptSource?.(opts.strategyName) || '';
        const defs = opts.defs || (code ? (getHp()?.parseScriptInputsMeta?.(code) || []) : []);
        const barSource = {
            broker,
            sourceRes: String(opts.info?.sourceNote || res),
            anchorStartMs: Number(opts.info?.startMs || (signals[0]?.time || 0)),
            lastBarMs: Number(opts.info?.endMs || (signals[signals.length - 1]?.time || 0)),
            barsEvaluated: Number(opts.info?.barsCount || 0),
        };
        const built = buildCurrentSpecAndSizing(sym, opts.viewOpts || {});
        const sizing = opts.pinnedFees ? { ...built.sizing, ...opts.pinnedFees } : built.sizing;
        const spec = opts.spec || built.spec;
        const fp = sy.buildFingerprint({
            code,
            defs,
            inputs: opts.inputs || opts.viewOpts?.inputs || {},
            tpPolicy: opts.tpPolicy || opts.viewOpts || {},
            chainPolicy: opts.viewOpts || {},
            sizing,
            spec,
            barSource,
        });
        _pinnedByAccount.set(accountId, fp.pinnedFees);
        const meta = {
            accountId,
            strategyName: String(opts.strategyName).trim(),
            signalSource: src,
            symbol: sym,
            res,
            broker,
            currency: opts.currency || (/^(NSE|BSE|MCX):/i.test(sym) ? 'INR' : 'USD'),
            initialCapital: Number(opts.viewOpts?.initialCapital || 100000),
            fingerprint: fp,
            barSource,
            info: opts.info || null,
            syncState: opts.syncState || 'synced',
            syncNote: opts.syncNote || `Saved ${src === 'tv_chart' ? 'TV Chart' : 'Headless'} snapshot (${signals.length.toLocaleString()} signals)`,
            lastCatchUpAt: Date.now(),
        };
        await st.saveSnapshot(accountId, meta, signals);
        // Ensure account stub reflects latest metadata
        const tp = getTemp();
        const acc = tp?.ensureTempAccount?.(meta.strategyName, { accountId, signalSource: src, combo, currency: meta.currency, initialBalance: meta.initialCapital });
        if (acc) {
            acc.persistentSandbox = true;
            acc.signalSource = src;
            acc.snapshotSizeBytes = Number(st.getMetaSync(accountId)?.sizeBytes || 0);
            acc.snapshotSignalCount = signals.length;
            acc.snapshotSyncState = meta.syncState;
        }
        return st.getMetaSync(accountId) || meta;
    }

    async function catchUpHeadlessSnapshot(accountId, opts = {}) {
        const st = getStore();
        const sy = getSync();
        const hp = getHp();
        const M = getM();
        if (!st || !sy || !hp || !M) return { ok: false, reason: 'deps_missing' };
        if (_catchUpInFlight.has(accountId)) return { ok: false, reason: 'busy' };
        _catchUpInFlight.add(accountId);
        try {
            const snap = await st.loadSnapshot(accountId);
            if (!snap || !snap.meta) return { ok: false, reason: 'no_snapshot' };
            const { meta, signals: savedSignals } = snap;
            if (meta.signalSource !== 'headless') return { ok: true, skipped: true, reason: 'tv_chart_account', meta, signals: savedSignals };
            const code = hp.findLocalScriptSource?.(meta.strategyName) || '';
            if (!code) {
                st.updateMetaStatus(accountId, { syncState: 'offline', syncNote: 'Local script missing — showing frozen snapshot' });
                return { ok: false, reason: 'no_code', meta, signals: savedSignals };
            }
            const defs = hp.parseScriptInputsMeta?.(code) || [];
            const viewOpts = opts.viewOpts || {};
            const chartInputs = root.TVParityAudit?.readChartStudyInputs?.(meta.strategyName) || {};
            const baseInputs = { ...chartInputs, ...(viewOpts.inputs || {}) };
            const effInputs = root.TVChainProtocol?.mergePolicyIntoHeadlessInputs
                ? root.TVChainProtocol.mergePolicyIntoHeadlessInputs(defs, baseInputs, viewOpts)
                : baseInputs;
            const curBuilt = buildCurrentSpecAndSizing(meta.symbol, viewOpts);
            const curFp = sy.buildFingerprint({
                code,
                defs,
                inputs: effInputs,
                tpPolicy: viewOpts,
                chainPolicy: viewOpts,
                sizing: meta.fingerprint?.pinnedFees || curBuilt.sizing,
                spec: curBuilt.spec,
                barSource: { broker: meta.broker, sourceRes: meta.barSource?.sourceRes || meta.res, anchorStartMs: meta.barSource?.anchorStartMs || 0 },
            });
            const diff = sy.diffFingerprints(meta.fingerprint, curFp);
            if (diff.changed && !opts.ignoreFingerprint) {
                const note = `Modified (${diff.reasons.join(', ')}) — history kept frozen until Full Rerun`;
                st.updateMetaStatus(accountId, { syncState: 'modified', syncNote: note });
                return { ok: false, modified: true, reasons: diff.reasons, meta: st.getMetaSync(accountId), signals: savedSignals };
            }
            const lastBarMs = Number(meta.barSource?.lastBarMs || (savedSignals[savedSignals.length - 1]?.time || 0));
            const barMs = sy.resToMs(meta.res);
            const nowMs = Date.now();
            if (!opts.force && lastBarMs > 0 && (nowMs - lastBarMs) < Math.max(60000, barMs)) {
                st.updateMetaStatus(accountId, { syncState: 'synced', syncNote: `Up to date (${savedSignals.length.toLocaleString()} signals)` });
                return { ok: true, addedCount: 0, meta: st.getMetaSync(accountId), signals: savedSignals };
            }
            const warmInfo = getWarmup()?.estimateStrategyWarmup?.(code, effInputs) || { recommendedBars: 200 };
            const tpPol = viewOpts.coverFeesInTp || viewOpts.tpMode === 'manual' || viewOpts.slMode === 'manual' ? viewOpts : null;
            const pinned = meta.fingerprint?.pinnedFees || curBuilt.sizing;
            const feeCtx = (tpPol?.coverFeesInTp && root.TVChainTpOverride?.buildFeeCtx)
                ? root.TVChainTpOverride.buildFeeCtx({ ...tpPol, _sizingCustom: true, ...pinned }, curBuilt.bd, curBuilt.spec.contractSize)
                : null;

            let lastFail = null;
            // Stage 0: estimated warmup; Stage 1: auto-widen 30d; Stage 2: auto-widen 90d
            for (let stage = 0; stage <= 2; stage++) {
                const win = sy.computeDeltaWindow({ lastBarMs, res: meta.res, recommendedBars: warmInfo.recommendedBars, nowMs, widenStage: stage });
                st.updateMetaStatus(accountId, { syncState: stage === 0 ? 'fetching_gap' : 'catching_up', syncNote: `Fetching delta from ${new Date(win.fromMs).toISOString().slice(0, 10)} (${win.widenDays ? `${win.widenDays}d warmup` : `${win.warmupBars}b warmup`})…` });
                opts.onStatus?.(st.getMetaSync(accountId));
                const fetched = await sy.fetchDeltaBars({ symbol: meta.symbol, res: meta.res, broker: meta.broker, fromSec: win.fromSec, toSec: win.toSec, estimatedBars: win.estimatedBars });
                if (!fetched.ok || !fetched.bars.length) {
                    st.updateMetaStatus(accountId, { syncState: 'offline', syncNote: `Offline / gap unavailable (${fetched.reason}) — showing saved snapshot` });
                    return { ok: false, offline: true, reason: fetched.reason, meta: st.getMetaSync(accountId), signals: savedSignals };
                }
                const evalRes = typeof hp.runScriptOnBarsAsync === 'function'
                    ? await hp.runScriptOnBarsAsync(meta.strategyName, fetched.bars, { symbol: meta.symbol, code, inputs: effInputs, tpPolicy: tpPol, feeCtx, chunkSize: 12000 })
                    : hp.runScriptOnBars(meta.strategyName, fetched.bars, { symbol: meta.symbol, code, inputs: effInputs, tpPolicy: tpPol, feeCtx });
                if (!evalRes?.ok) {
                    st.updateMetaStatus(accountId, { syncState: 'offline', syncNote: evalRes?.error || 'Delta evaluation failed' });
                    return { ok: false, reason: evalRes?.error || 'eval_error', meta: st.getMetaSync(accountId), signals: savedSignals };
                }
                const deltaSigs = [];
                for (const raw of (evalRes.signals || [])) {
                    const s = M.normalizeSignalEvent({ time: raw.time, open: raw.open, high: raw.high, low: raw.low, close: raw.close }, raw, { symbol: meta.symbol });
                    if (s) deltaSigs.push(s);
                }
                const merged = sy.verifyOverlapAndMerge({
                    savedSignals,
                    deltaSignals: deltaSigs,
                    overlapStartMs: fetched.bars[0].time,
                    cutoffMs: lastBarMs,
                    dedupKeyFn: (s) => M.signalDedupKey(s),
                });
                if (merged.ok) {
                    const newEndMs = Number(fetched.bars[fetched.bars.length - 1].time || lastBarMs);
                    const nextMeta = {
                        ...meta,
                        barSource: { ...meta.barSource, lastBarMs: Math.max(lastBarMs, newEndMs), barsEvaluated: Number(meta.barSource?.barsEvaluated || 0) + Math.max(0, fetched.bars.filter((b) => b.time > lastBarMs).length) },
                        syncState: 'synced',
                        syncNote: `Synced via ${fetched.source} (+${merged.addedCount} new signal${merged.addedCount === 1 ? '' : 's'}, overlap matched ${merged.matchedOverlap})`,
                        lastCatchUpAt: Date.now(),
                    };
                    await st.saveSnapshot(accountId, nextMeta, merged.merged);
                    return { ok: true, addedCount: merged.addedCount, matchedOverlap: merged.matchedOverlap, source: fetched.source, meta: st.getMetaSync(accountId), signals: merged.merged };
                }
                lastFail = merged;
            }
            const note = `Deep history needed — overlap mismatched (${lastFail?.mismatchCount || 1} diff) after 90d warmup. Click Full Rerun.`;
            st.updateMetaStatus(accountId, { syncState: 'deep_warmup', syncNote: note });
            return { ok: false, deepWarmup: true, reason: 'overlap_mismatch', meta: st.getMetaSync(accountId), signals: savedSignals };
        } finally {
            _catchUpInFlight.delete(accountId);
        }
    }

    async function deleteStrategyAccount(accountId) {
        const aid = String(accountId || '').trim();
        if (!aid) return false;
        _pinnedByAccount.delete(aid);
        await getStore()?.deleteSnapshot?.(aid);
        getTemp()?.removeTempAccount?.(aid);
        return true;
    }

    const api = {
        getAccountId,
        getPinnedFees,
        buildCurrentSpecAndSizing,
        hydrateSavedAccountsIntoPaper,
        saveRunSnapshot,
        catchUpHeadlessSnapshot,
        deleteStrategyAccount,
    };
    if (root) root.TVStrategySnapshotManager = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
