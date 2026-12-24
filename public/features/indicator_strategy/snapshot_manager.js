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
    const _hydrateInFlight = new Set();
    const _pinnedByAccount = new Map(); // accountId -> fingerprint.pinnedFees

    const getStore = () => root.TVStrategySnapshotStore;
    const getSync = () => root.TVStrategySnapshotSync;
    const getTemp = () => root.TVTempPaper;
    const getHp = () => root.TVHeadlessPine;
    const getWarmup = () => root.TVWarmupEstimator;
    const getM = () => root.TVStrategyTesterMath;

    function getAccountId(strategyName, signalSource = 'headless', combo = null) {
        const st = getStore();
        if (st?.findMatchingAccountId) return st.findMatchingAccountId(strategyName, combo?.symbol || combo?.sym || '', combo?.res || combo?.resolution || '', combo?.broker || combo?.server || '');
        if (st?.makeCanonicalAccountId) return st.makeCanonicalAccountId(strategyName, combo);
        return getTemp()?.getTempAccountId?.(strategyName, combo) || '';
    }

    function getPinnedFees(accountId, signalSource = 'headless', runMode = 'backtest') {
        if (!accountId) return null;
        const st = getStore();
        const lKey = st?.makeLedgerKey ? st.makeLedgerKey(accountId, signalSource, runMode) : `${accountId}::bt::${signalSource === 'tv_chart' ? 'tv' : 'hl'}`;
        return _pinnedByAccount.get(lKey)
            || st?.getMetaSync?.(accountId, signalSource, runMode)?.fingerprint?.pinnedFees
            || st?.getMetaSync?.(accountId, signalSource, 'backtest')?.fingerprint?.pinnedFees
            || null;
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
        await st.hydrateMetas();
        const groups = st.listAccountsSync ? st.listAccountsSync() : [];
        let added = 0;
        for (const g of groups) {
            if (!g || !g.accountId) continue;
            if (g.hl?.fingerprint?.pinnedFees) _pinnedByAccount.set(`${g.accountId}::bt::hl`, g.hl.fingerprint.pinnedFees);
            if (g.tv?.fingerprint?.pinnedFees) _pinnedByAccount.set(`${g.accountId}::bt::tv`, g.tv.fingerprint.pinnedFees);
            for (const mk of ['bt', 'live', 'replay']) {
                const gm = g.modes?.[mk];
                if (gm?.hl?.fingerprint?.pinnedFees) _pinnedByAccount.set(`${g.accountId}::${mk}::hl`, gm.hl.fingerprint.pinnedFees);
                if (gm?.tv?.fingerprint?.pinnedFees) _pinnedByAccount.set(`${g.accountId}::${mk}::tv`, gm.tv.fingerprint.pinnedFees);
            }
            const activeMeta = g.hl || g.tv;
            const acc = tp.ensureTempAccount(g.strategyName || 'Strategy', {
                accountId: g.accountId,
                combo: { symbol: g.symbol, res: g.res, broker: g.broker },
                currency: g.currency || 'USD',
                initialBalance: Number(g.initialCapital || 100000),
            });
            if (acc) {
                acc.persistentSandbox = true;
                acc.hasHlLedger = Boolean(g.hl);
                acc.hasTvLedger = Boolean(g.tv);
                acc.snapshotSizeBytes = Number(g.sizeBytes || 0);
                acc.snapshotSyncState = activeMeta?.syncState || 'synced';
                if (activeMeta?.summary?.endingEquity != null && !pt._hotCache?.[`${g.accountId}::main`]) {
                    if (!pt._hotCache) pt._hotCache = {};
                    pt._hotCache[`${g.accountId}::main`] = {
                        scopeKey: `${g.accountId}::main`, accountId: g.accountId, scope: 'main',
                        balance: Number(activeMeta.summary.endingEquity), initialBalance: Number(g.initialCapital || 100000),
                        positions: Array(Number(activeMeta.summary.openPosCount || 0)).fill(null).map((_, i) => ({ ticket: i + 1, symbol: g.symbol || '', lots: 0 })),
                        orders: [], nextTicket: 900001, updatedAt: Date.now(), _stubOnly: true,
                    };
                }
                added++;
            }
        }
        if (added > 0 && typeof pt.notifyListeners === 'function') {
            try { pt.notifyListeners(); } catch (_) {}
        }
        return groups;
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
        const accountId = (opts.accountId && st.isUnifiedStrategyId?.(opts.accountId))
            ? opts.accountId
            : st.makeCanonicalAccountId(opts.strategyName, combo);
        const runMode = st.normRunMode ? st.normRunMode(opts.runMode || 'backtest') : 'bt';
        const lKey = st.makeLedgerKey(accountId, src, runMode);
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
        _pinnedByAccount.set(lKey, fp.pinnedFees);
        const sum = opts.simResult?.summary ? {
            endingEquity: Number(opts.simResult.summary.endingEquity ?? opts.viewOpts?.initialCapital ?? 100000),
            netProfit: Number(opts.simResult.summary.netProfit || 0),
            openPosCount: Array.isArray(opts.simResult.openChains) ? opts.simResult.openChains.filter((c) => Number(c?.openQty) > 0).length : 0,
            winRate: Number(opts.simResult.summary.winRate || 0),
        } : (st.getMetaSync(accountId, src)?.summary || null);
        const meta = {
            accountId,
            strategyName: String(opts.strategyName).trim(),
            runMode,
            signalSource: src,
            symbol: sym,
            res,
            broker,
            currency: opts.currency || (/^(NSE|BSE|MCX):/i.test(sym) ? 'INR' : 'USD'),
            initialCapital: Number(opts.viewOpts?.initialCapital || 100000),
            fingerprint: fp,
            barSource,
            summary: sum,
            info: opts.info || null,
            syncState: opts.syncState || 'synced',
            syncNote: opts.syncNote || `Saved ${src === 'tv_chart' ? 'TV Chart' : 'Headless'} ledger (${signals.length.toLocaleString()} signals)`,
            lastCatchUpAt: Date.now(),
        };
        await st.saveSnapshot(accountId, meta, signals, src, runMode);
        const ledgers = st.getAccountLedgersSync?.(accountId, 'backtest') || { hl: null, tv: null };
        const mSum = st.getAccountModesSummarySync?.(accountId) || null;
        const tp = getTemp();
        const acc = tp?.ensureTempAccount?.(meta.strategyName, { accountId, combo, currency: meta.currency, initialBalance: meta.initialCapital });
        if (acc) {
            acc.persistentSandbox = true;
            acc.hasHlLedger = Boolean(ledgers.hl || mSum?.live?.hl || mSum?.replay?.hl);
            acc.hasTvLedger = Boolean(ledgers.tv || mSum?.live?.tv || mSum?.replay?.tv);
            acc.snapshotSizeBytes = Number(st.listAccountsSync?.()?.find?.((x) => x.accountId === accountId)?.sizeBytes || (Number(ledgers.hl?.sizeBytes || 0) + Number(ledgers.tv?.sizeBytes || 0)));
            acc.snapshotSyncState = meta.syncState;
        }
        return st.getMetaSync(accountId, src, runMode) || meta;
    }

    async function catchUpHeadlessSnapshot(accountId, opts = {}) {
        const st = getStore();
        const sy = getSync();
        const hp = getHp();
        const M = getM();
        if (!st || !sy || !hp || !M) return { ok: false, reason: 'deps_missing' };
        const lKey = st.makeLedgerKey ? st.makeLedgerKey(accountId, 'headless', 'backtest') : `${accountId}::bt::hl`;
        if (_catchUpInFlight.has(lKey)) return { ok: false, reason: 'busy' };
        _catchUpInFlight.add(lKey);
        try {
            const snap = await st.loadSnapshot(accountId, 'headless');
            if (!snap || !snap.meta) return { ok: false, reason: 'no_snapshot' };
            const { meta, signals: savedSignals } = snap;
            if (meta.signalSource !== 'headless') return { ok: true, skipped: true, reason: 'tv_chart_account', meta, signals: savedSignals };
            const code = hp.findLocalScriptSource?.(meta.strategyName) || '';
            if (!code) {
                st.updateMetaStatus(accountId, { syncState: 'offline', syncNote: 'Local script missing — showing frozen snapshot' }, 'headless');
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
                st.updateMetaStatus(accountId, { syncState: 'modified', syncNote: note }, 'headless');
                return { ok: false, modified: true, reasons: diff.reasons, meta: st.getMetaSync(accountId, 'headless'), signals: savedSignals };
            }
            const lastBarMs = Number(meta.barSource?.lastBarMs || (savedSignals[savedSignals.length - 1]?.time || 0));
            const barMs = sy.resToMs(meta.res);
            const nowMs = Date.now();
            // Fast short-circuit: check TVBarCache latest bar before running expensive warmup overlap retries
            const rc = root.TVStrategyRunCache;
            if (rc?.getQuickCacheSig && root.TVBarCache && lastBarMs > 0) {
                const qSig = await rc.getQuickCacheSig(root.TVBarCache, meta.symbol, meta.res, meta.broker);
                if (qSig && qSig.endMs > 0 && qSig.endMs <= lastBarMs && !opts.forceBrokerProbe) {
                    const note = `Up to date — no newer bars in cache past ${new Date(lastBarMs).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
                    st.updateMetaStatus(accountId, { syncState: 'synced', syncNote: note }, 'headless');
                    return { ok: true, addedCount: 0, meta: st.getMetaSync(accountId, 'headless'), signals: savedSignals };
                }
            }
            if (!opts.force && lastBarMs > 0 && (nowMs - lastBarMs) < Math.max(60000, barMs)) {
                st.updateMetaStatus(accountId, { syncState: 'synced', syncNote: `Up to date (${savedSignals.length.toLocaleString()} signals)` }, 'headless');
                return { ok: true, addedCount: 0, meta: st.getMetaSync(accountId, 'headless'), signals: savedSignals };
            }
            const warmInfo = getWarmup()?.estimateStrategyWarmup?.(code, effInputs) || { recommendedBars: 200 };
            const tpPol = viewOpts.coverFeesInTp || viewOpts.tpMode === 'manual' || viewOpts.slMode === 'manual' ? viewOpts : null;
            const pinned = meta.fingerprint?.pinnedFees || curBuilt.sizing;
            const feeCtx = (tpPol?.coverFeesInTp && root.TVChainTpOverride?.buildFeeCtx)
                ? root.TVChainTpOverride.buildFeeCtx({ ...tpPol, _sizingCustom: true, ...pinned }, curBuilt.bd, curBuilt.spec.contractSize)
                : null;

            let lastFail = null;
            for (let stage = 0; stage <= 2; stage++) {
                const win = sy.computeDeltaWindow({ lastBarMs, res: meta.res, recommendedBars: warmInfo.recommendedBars, nowMs, widenStage: stage });
                st.updateMetaStatus(accountId, { syncState: stage === 0 ? 'fetching_gap' : 'catching_up', syncNote: `Fetching delta from ${new Date(win.fromMs).toISOString().slice(0, 10)} (${win.widenDays ? `${win.widenDays}d warmup` : `${win.warmupBars}b warmup`})…` }, 'headless');
                opts.onStatus?.(st.getMetaSync(accountId, 'headless'));
                const fetched = await sy.fetchDeltaBars({ symbol: meta.symbol, res: meta.res, sourceRes: meta.barSource?.sourceRes || '', broker: meta.broker, fromSec: win.fromSec, toSec: win.toSec, estimatedBars: win.estimatedBars });
                if (!fetched.ok || !fetched.bars.length) {
                    st.updateMetaStatus(accountId, { syncState: 'offline', syncNote: `Offline / gap unavailable (${fetched.reason}) — showing saved snapshot` }, 'headless');
                    return { ok: false, offline: true, reason: fetched.reason, meta: st.getMetaSync(accountId, 'headless'), signals: savedSignals };
                }
                const latestFetchedMs = Number(fetched.bars[fetched.bars.length - 1].time || 0);
                if (lastBarMs > 0 && latestFetchedMs <= lastBarMs) {
                    const note = `Up to date — no newer bars past ${new Date(lastBarMs).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
                    st.updateMetaStatus(accountId, { syncState: 'synced', syncNote: note }, 'headless');
                    return { ok: true, addedCount: 0, source: fetched.source, meta: st.getMetaSync(accountId, 'headless'), signals: savedSignals };
                }
                const evalRes = typeof hp.runScriptOnBarsAsync === 'function'
                    ? await hp.runScriptOnBarsAsync(meta.strategyName, fetched.bars, { symbol: meta.symbol, code, inputs: effInputs, tpPolicy: tpPol, feeCtx, chunkSize: 12000 })
                    : hp.runScriptOnBars(meta.strategyName, fetched.bars, { symbol: meta.symbol, code, inputs: effInputs, tpPolicy: tpPol, feeCtx });
                if (!evalRes?.ok) {
                    st.updateMetaStatus(accountId, { syncState: 'offline', syncNote: evalRes?.error || 'Delta evaluation failed' }, 'headless');
                    return { ok: false, reason: evalRes?.error || 'eval_error', meta: st.getMetaSync(accountId, 'headless'), signals: savedSignals };
                }
                const deltaSigs = [];
                for (const raw of (evalRes.signals || [])) {
                    const s = M.normalizeSignalEvent({ time: raw.time, open: raw.open, high: raw.high, low: raw.low, close: raw.close }, raw, { symbol: meta.symbol });
                    if (s) deltaSigs.push(s);
                }
                const ov0 = Number(fetched.bars[0].time || 0);
                const warmSkipMs = Math.min(Math.floor(Math.max(0, lastBarMs - ov0) * 0.5), Math.max(Number(warmInfo.recommendedBars || 200), 200) * barMs * 1.5);
                const merged = sy.verifyOverlapAndMerge({
                    savedSignals,
                    deltaSignals: deltaSigs,
                    overlapStartMs: ov0,
                    verifyStartMs: ov0 + warmSkipMs,
                    cutoffMs: lastBarMs,
                    dedupKeyFn: (s) => M.signalDedupKey(s),
                });
                if (merged.ok) {
                    const newEndMs = Number(fetched.bars[fetched.bars.length - 1].time || lastBarMs);
                    const nextLastMs = Math.max(lastBarMs, newEndMs);
                    const nextBarsEval = Number(meta.barSource?.barsEvaluated || 0) + Math.max(0, fetched.bars.filter((b) => b.time > lastBarMs).length);
                    const nextStartMs = Number(meta.barSource?.anchorStartMs || meta.info?.startMs || 0);
                    const nextInfo = { ...(meta.info || {}), startMs: nextStartMs, endMs: nextLastMs, barsCount: nextBarsEval };
                    let nextSummary = meta.summary || null;
                    try {
                        const fpPol = parseFingerprintSimPolicy(meta.fingerprint);
                        const simCu = M.simulateSignals(meta.strategyName, merged.merged, {
                            ...fpPol, symbol: meta.symbol || '', contractSize: Number(pinned.contractSize || 0),
                            pipUnit: Number(pinned.pipUnit || 0.01), initialCapital: Math.max(10, Number(meta.initialCapital || 100000)),
                            fixedLots: Math.max(0.0001, Number(pinned.fixedLots || 0.01)), commissionPerLot: Math.max(0, Number(pinned.commissionPerLot ?? 0)),
                            spreadPips: Math.max(0, Number(pinned.spreadPips ?? 0)), slippagePips: Math.max(0, Number(pinned.slippagePips ?? 0)),
                            swapPerLotPerDay: Number(pinned.swapPerLotPerDay ?? 0), swapTzOffsetSec: Number(pinned.swapTzOffsetSec ?? 0),
                            rangePreset: 'default', isLiveEnd: true,
                            barWindow: nextStartMs > 0 ? { startMs: nextStartMs, endMs: nextLastMs, barsCount: nextBarsEval } : null,
                        });
                        if (simCu?.summary) nextSummary = { endingEquity: Number(simCu.summary.endingEquity ?? meta.initialCapital ?? 100000), netProfit: Number(simCu.summary.netProfit || 0), openPosCount: Array.isArray(simCu.openChains) ? simCu.openChains.filter((c) => Number(c?.openQty) > 0).length : 0, winRate: Number(simCu.summary.winRate || 0) };
                    } catch (_) {}
                    const nextMeta = {
                        ...meta,
                        barSource: { ...meta.barSource, lastBarMs: nextLastMs, barsEvaluated: nextBarsEval },
                        info: nextInfo,
                        summary: nextSummary,
                        newBarsHint: 0,
                        syncState: 'synced',
                        syncNote: `Synced via ${fetched.source} (+${merged.addedCount} new signal${merged.addedCount === 1 ? '' : 's'}, overlap matched ${merged.matchedOverlap})`,
                        lastCatchUpAt: Date.now(),
                    };
                    await st.saveSnapshot(accountId, nextMeta, merged.merged, 'headless');
                    return { ok: true, addedCount: merged.addedCount, matchedOverlap: merged.matchedOverlap, source: fetched.source, meta: st.getMetaSync(accountId, 'headless'), signals: merged.merged };
                }
                lastFail = merged;
            }
            const note = `Deep history needed — overlap mismatched (${lastFail?.mismatchCount || 1} diff) after 90d warmup. Click Full Rerun.`;
            st.updateMetaStatus(accountId, { syncState: 'deep_warmup', syncNote: note }, 'headless');
            return { ok: false, deepWarmup: true, reason: 'overlap_mismatch', meta: st.getMetaSync(accountId, 'headless'), signals: savedSignals };
        } finally {
            _catchUpInFlight.delete(lKey);
        }
    }

    async function deleteLedger(accountId, signalSource = 'headless', runMode = 'backtest') {
        const st = getStore();
        const aid = st?.parseAccountIdFromLedgerKey ? st.parseAccountIdFromLedgerKey(accountId) : String(accountId || '');
        const lKey = st?.makeLedgerKey ? st.makeLedgerKey(aid, signalSource, runMode) : `${aid}::bt::${signalSource === 'tv_chart' ? 'tv' : 'hl'}`;
        _pinnedByAccount.delete(lKey);
        await st?.deleteLedger?.(aid, signalSource, runMode);
        const ledgers = st?.getAccountLedgersSync?.(aid, 'backtest') || { hl: null, tv: null };
        const acc = root.PaperTrading?._meta?.accounts?.find?.((a) => a && a.id === aid);
        if (acc) {
            acc.hasHlLedger = Boolean(ledgers.hl);
            acc.hasTvLedger = Boolean(ledgers.tv);
            acc.snapshotSizeBytes = Number(st?.listAccountsSync?.()?.find?.((x) => x.accountId === aid)?.sizeBytes || 0);
        }
        return true;
    }

    async function deleteStrategyAccount(accountId) {
        const aid = String(accountId || '').trim();
        if (!aid) return false;
        for (const k of [`${aid}::bt::hl`, `${aid}::bt::tv`, `${aid}::live::hl`, `${aid}::live::tv`, `${aid}::replay::hl`, `${aid}::replay::tv`, `${aid}::hl`, `${aid}::tv`, aid]) {
            _pinnedByAccount.delete(k);
        }
        await getStore()?.deleteSnapshot?.(aid);
        getTemp()?.removeTempAccount?.(aid);
        return true;
    }

    const _tvSaveTimers = new Map();
    function scheduleTvSave(buf, target = null) {
        if (!buf || !Array.isArray(buf.chartSignals) || !buf.chartSignals.length) return false;
        const sym = String(buf.targetSym || target?.symbol || '').trim();
        const res = String(buf.targetRes || target?.resolution || '5').trim();
        const broker = String(buf.targetBroker || buf.cachedInfo?.broker || '').trim();
        if (!sym) return false;
        const aid = getAccountId(buf.name, 'tv_chart', { symbol: sym, res, broker });
        if (!aid) return false;
        const runMode = root.TVStrategyTesterBridge?.getRunMode?.(buf.name) || 'backtest';
        const tKey = `${aid}::${runMode}`;
        if (_tvSaveTimers.has(tKey)) clearTimeout(_tvSaveTimers.get(tKey));
        _tvSaveTimers.set(tKey, setTimeout(() => {
            _tvSaveTimers.delete(tKey);
            const sigs = buf.chartSignals || [];
            if (!sigs.length) return;
            saveRunSnapshot({
                accountId: aid, strategyName: buf.name, signalSource: 'tv_chart', runMode, sym, res, broker,
                signals: sigs, info: { startMs: sigs[0].time, endMs: sigs[sigs.length - 1].time, barsCount: sigs.length },
            }).catch(() => {});
        }, 2500));
        return true;
    }

    function parseFingerprintSimPolicy(fp) {
        const out = { allowConcurrentChains: false, maxConcurrentChains: 5, tpMode: 'auto', tpRr: 1, slMode: 'auto', slRr: 1, coverFeesInTp: false, coverSpread: true, coverSlippage: true, coverCommission: true, coverSwap: true, coverBeTp: true };
        if (!fp) return out;
        if (fp.chainSig) {
            const [modeC, maxC] = String(fp.chainSig).split(':');
            out.allowConcurrentChains = modeC === 'C';
            if (Number(maxC) > 0) out.maxConcurrentChains = Number(maxC);
        }
        if (fp.tpSig) {
            const parts = String(fp.tpSig).split('|');
            if (parts[0]) { const [tm, tr] = parts[0].split(':'); out.tpMode = tm === 'manual' ? 'manual' : 'auto'; if (Number(tr) > 0) out.tpRr = Number(tr); }
            if (parts[1]) { const [sm, sr] = parts[1].split(':'); out.slMode = sm === 'manual' ? 'manual' : 'auto'; if (Number(sr) > 0) out.slRr = Number(sr); }
            if (parts[2] && parts[2].startsWith('cf:')) {
                const bits = parts[2].slice(3);
                out.coverFeesInTp = bits[0] === '1';
                out.coverSpread = bits[1] !== '0';
                out.coverSlippage = bits[2] !== '0';
                out.coverCommission = bits[3] !== '0';
                out.coverSwap = bits[4] !== '0';
                out.coverBeTp = bits[5] !== '0';
            }
        }
        return out;
    }

    async function ensureHydratedFromSnapshot(accountId, runMode = 'backtest', signalSource = '') {
        const st = getStore(), tp = getTemp(), pt = root.PaperTrading, M = getM();
        const aid = String(accountId || '').trim();
        if (!st || !tp || !pt || !M || !aid.startsWith('paper_temp_')) return false;
        const rm = st.normRunMode ? st.normRunMode(runMode) : 'bt';
        const fullMode = rm === 'live' ? 'live' : (rm === 'replay' ? 'replay' : 'backtest');
        const ledgers = st.getAccountLedgersSync?.(aid, fullMode) || { hl: null, tv: null };
        const src = rm !== 'bt' ? (ledgers.tv ? 'tv_chart' : '') : (signalSource ? (signalSource === 'tv_chart' ? (ledgers.tv ? 'tv_chart' : '') : (ledgers.hl ? 'headless' : '')) : (ledgers.hl ? 'headless' : (ledgers.tv ? 'tv_chart' : '')));
        if (!src) return false;
        if (tp.hasLedgerEntry?.(aid, rm, src)) return false;
        const fKey = `${aid}::${rm}::${src}`;
        if (_hydrateInFlight.has(fKey)) return false;
        _hydrateInFlight.add(fKey);
        try {
            const snap = await st.loadSnapshot(aid, src, fullMode);
            if (!snap?.meta || !Array.isArray(snap.signals)) return false;
            const { meta, signals } = snap;
            const pin = meta.fingerprint?.pinnedFees || {};
            const fpPol = parseFingerprintSimPolicy(meta.fingerprint);
            const cachedInfo = {
                ...(meta.info || {}),
                barsCount: Number(meta.info?.barsCount || meta.barSource?.barsEvaluated || 0),
                startMs: Number(meta.info?.startMs || meta.barSource?.anchorStartMs || 0),
                endMs: Number(meta.info?.endMs || meta.barSource?.lastBarMs || 0),
                sourceNote: meta.barSource?.sourceRes || meta.info?.sourceNote || '',
                broker: meta.broker || meta.info?.broker || '',
                fromSnapshot: true, syncState: meta.syncState || 'synced', syncNote: meta.syncNote || '', error: '',
            };
            const sim = M.simulateSignals(meta.strategyName, signals, {
                ...fpPol,
                symbol: meta.symbol || '', contractSize: Number(pin.contractSize || 0),
                pipUnit: Number(pin.pipUnit || 0.01), initialCapital: Math.max(10, Number(meta.initialCapital || 100000)),
                fixedLots: Math.max(0.0001, Number(pin.fixedLots || 0.01)),
                commissionPerLot: Math.max(0, Number(pin.commissionPerLot ?? 0)),
                spreadPips: Math.max(0, Number(pin.spreadPips ?? 0)),
                slippagePips: Math.max(0, Number(pin.slippagePips ?? 0)),
                swapPerLotPerDay: Number(pin.swapPerLotPerDay ?? 0),
                swapTzOffsetSec: Number(pin.swapTzOffsetSec ?? 0),
                rangePreset: 'default', isLiveEnd: true,
                barWindow: cachedInfo.startMs > 0 ? { startMs: cachedInfo.startMs, endMs: cachedInfo.endMs, barsCount: cachedInfo.barsCount } : null,
            });
            const br = root.TVStrategyTesterBridge;
            const buf = br?.getBuffer?.(meta.strategyName);
            if (buf && (!buf.tempAccountId || buf.tempAccountId === aid)) {
                buf.tempAccountId = aid;
                if (!buf.targetSym && meta.symbol) buf.targetSym = meta.symbol;
                if (!buf.targetRes && meta.res) buf.targetRes = meta.res;
                if (!buf.targetBroker && meta.broker) buf.targetBroker = meta.broker;
                if (src === 'tv_chart') buf.chartSignals = signals;
                else { buf.headlessSignals = signals; buf.headlessActive = true; }
                if (rm === 'bt' && br.getSignalSource?.(meta.strategyName) === src) { buf.signals = signals.slice(); buf.cachedInfo = cachedInfo; }
            }
            tp.syncSimResult(meta.strategyName, sim, {
                accountId: aid, runMode: fullMode, signalSource: src, cachedInfo,
                symbol: meta.symbol || 'BTCUSD', currency: meta.currency || 'USD',
                initialBalance: Math.max(10, Number(meta.initialCapital || 100000)),
            });
            try { root.dispatchEvent?.(new CustomEvent('strategy_performance_updated', { detail: sim })); } catch (_) {}
            return true;
        } finally { _hydrateInFlight.delete(fKey); }
    }

    const api = {
        getAccountId,
        getPinnedFees,
        buildCurrentSpecAndSizing,
        hydrateSavedAccountsIntoPaper,
        ensureHydratedFromSnapshot,
        saveRunSnapshot,
        scheduleTvSave,
        catchUpHeadlessSnapshot,
        deleteLedger,
        deleteStrategyAccount,
    };
    if (root) root.TVStrategySnapshotManager = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
