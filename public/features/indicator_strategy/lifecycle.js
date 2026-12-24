/**
 * Unified Strategy Lifecycle Manager (`window.TVStrategyLifecycle`)
 * ------------------------------------------------------------------
 * Single authoritative engine for adding, unplotting, pausing/detaching,
 * removing, undoing, confirming, and cascading cleanups across:
 *   - Temp Paper (`paper_temp_*`) & Saved Paper accounts (incl. `paper_default`)
 *   - TradingView native chart legend `×` delete clicks (no silent re-plot!)
 *   - Strategy script deletion / bulk deletion in Indicators modal
 *   - Saved Paper account archival / deletion
 *   - Account switcher quick actions & Undo toast
 *
 * Strictly zero `<head>` bytes and zero `localStorage` writes on ticks.
 */
(function (root) {
    'use strict';

    const CONFIRM_ID = 'tv-slc-confirm';
    const TOAST_ID = 'tv-slc-toast';
    const CSS_ID = 'tv-slc-css';
    const normKey = (s) => String(s || '').trim().toLowerCase();
    const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
    let _toastTimer = null;
    const _legendTimers = new Map();

    function isDark() {
        try {
            if (root.TVStrategyPanelUI?.isDark) return Boolean(root.TVStrategyPanelUI.isDark());
            if (root.TVBrokerPanel?.getTheme) return Boolean(root.TVBrokerPanel.getTheme().isDark);
            return String(document.documentElement?.getAttribute('data-theme') || '').toLowerCase() === 'dark'
                || Boolean(document.body?.classList?.contains('dark'));
        } catch (_) { return false; }
    }

    function injectStyles() {
        if (typeof document === 'undefined' || !document.head || document.getElementById(CSS_ID)) return;
        const st = document.createElement('style');
        st.id = CSS_ID;
        st.textContent = `
            #${CONFIRM_ID} { position:fixed; inset:0; z-index:100140; background:rgba(15,23,42,.52); backdrop-filter:blur(2px); display:flex; align-items:center; justify-content:center; padding:12px; font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif; }
            .tvslc-box { width:min(420px,95vw); border-radius:12px; padding:15px 16px 13px; border:1px solid var(--c-bd); background:var(--c-bg); color:var(--c-fg); box-shadow:0 24px 60px rgba(0,0,0,.35); display:flex; flex-direction:column; gap:10px; }
            .tvslc-t { font-size:13.5px; font-weight:700; line-height:1.25; }
            .tvslc-b { font-size:12px; color:var(--c-mut); line-height:1.45; white-space:pre-line; }
            .tvslc-acts { display:flex; justify-content:flex-end; flex-wrap:wrap; gap:7px; padding-top:4px; }
            .tvslc-btn { height:30px; padding:0 12px; border-radius:7px; border:1px solid var(--c-bd); background:var(--c-sub); color:var(--c-fg); font-size:11.5px; font-weight:600; cursor:pointer; }
            .tvslc-btn:hover { filter:brightness(0.96); }
            .tvslc-btn.pri { background:#2563eb; border-color:transparent; color:#fff; font-weight:700; }
            .tvslc-btn.dan { background:#dc2626; border-color:transparent; color:#fff; font-weight:700; }
            #${TOAST_ID} { position:fixed; left:50%; bottom:44px; transform:translateX(-50%); z-index:100135; display:flex; align-items:center; flex-wrap:wrap; gap:8px; max-width:min(640px,94vw); padding:8px 12px; border-radius:10px; font:600 11.5px/1.3 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif; box-shadow:0 10px 28px rgba(15,23,42,.24); border:1px solid var(--t-bd); background:var(--t-bg); color:var(--t-fg); }
            .tvslc-ta { height:24px; padding:0 9px; border-radius:6px; border:1px solid rgba(37,99,235,0.45); background:rgba(37,99,235,0.1); color:#2563eb; font-size:11px; font-weight:700; cursor:pointer; white-space:nowrap; }
            .tvslc-ta.dan { border-color:rgba(220,38,38,0.45); background:rgba(220,38,38,0.1); color:#dc2626; }
            .tvslc-tx { border:0; background:transparent; color:inherit; opacity:.6; cursor:pointer; font-size:13px; padding:0 2px; }
        `;
        document.head.appendChild(st);
    }

    function confirmModal(opts = {}) {
        if (typeof document === 'undefined' || !document.body) return Promise.resolve(true);
        injectStyles();
        document.getElementById(CONFIRM_ID)?.remove();
        const dark = isDark();
        return new Promise((resolve) => {
            const ov = document.createElement('div');
            ov.id = CONFIRM_ID;
            ov.style.cssText = dark
                ? '--c-bg:#1e222d;--c-sub:#252a37;--c-fg:#e2e8f0;--c-mut:#94a3b8;--c-bd:#363a45;'
                : '--c-bg:#ffffff;--c-sub:#f8fafc;--c-fg:#0f172a;--c-mut:#64748b;--c-bd:#cbd5e1;';
            const buttons = Array.isArray(opts.buttons) && opts.buttons.length
                ? opts.buttons
                : [
                    { id: 'cancel', label: opts.cancelLabel || 'Cancel' },
                    { id: 'ok', label: opts.confirmLabel || 'Confirm', cls: opts.danger ? 'dan' : 'pri' },
                ];
            ov.innerHTML = `<div class="tvslc-box" role="alertdialog" aria-modal="true">
                <div class="tvslc-t">${esc(opts.title || 'Confirm')}</div>
                <div class="tvslc-b">${esc(opts.body || '')}</div>
                <div class="tvslc-acts">${buttons.map((b) => `<button type="button" class="tvslc-btn ${esc(b.cls || '')}" data-cid="${esc(b.id)}">${esc(b.label)}</button>`).join('')}</div>
            </div>`;
            const finish = (val) => {
                document.removeEventListener('keydown', onKey, true);
                ov.remove();
                resolve(opts.buttons ? val : val === 'ok');
            };
            const onKey = (e) => {
                if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish('cancel'); }
            };
            document.addEventListener('keydown', onKey, true);
            ov.onclick = (e) => { if (e.target === ov) finish('cancel'); };
            ov.querySelectorAll('[data-cid]').forEach((btn) => {
                btn.onclick = () => finish(btn.getAttribute('data-cid') || 'cancel');
            });
            document.body.appendChild(ov);
        });
    }

    function hideActionToast() {
        if (_toastTimer) { clearTimeout(_toastTimer); _toastTimer = null; }
        if (typeof document !== 'undefined') document.getElementById(TOAST_ID)?.remove();
    }

    function showActionToast(message, actions = [], tone = 'info', durationMs = 6500) {
        if (typeof document === 'undefined' || !document.body) {
            root.FyersAPI?.showToast?.(message, tone, Math.min(durationMs, 4500));
            return false;
        }
        injectStyles();
        hideActionToast();
        const dark = isDark();
        const bd = tone === 'warning' ? 'rgba(217,119,6,0.45)' : (tone === 'error' ? 'rgba(220,38,38,0.45)' : (dark ? '#363a45' : '#cbd5e1'));
        const el = document.createElement('div');
        el.id = TOAST_ID;
        el.style.cssText = `--t-bg:${dark ? '#1e222d' : '#ffffff'};--t-fg:${dark ? '#e2e8f0' : '#0f172a'};--t-bd:${bd};`;
        el.innerHTML = `<span style="min-width:0;">${esc(message)}</span>${actions.map((a, i) => `<button type="button" class="tvslc-ta ${a.danger ? 'dan' : ''}" data-ai="${i}">${esc(a.label)}</button>`).join('')}<button type="button" class="tvslc-tx" aria-label="Dismiss">✕</button>`;
        el.querySelector('.tvslc-tx').onclick = hideActionToast;
        el.querySelectorAll('[data-ai]').forEach((btn) => {
            btn.onclick = () => {
                const act = actions[Number(btn.getAttribute('data-ai'))];
                hideActionToast();
                try { act?.onClick?.(); } catch (_) {}
            };
        });
        document.body.appendChild(el);
        _toastTimer = setTimeout(hideActionToast, Math.max(2000, Number(durationMs) || 6500));
        return true;
    }

    function isSavedStrategyAccount(accountId, storeArg = null, paperArg = null) {
        const aid = String(accountId || '').trim();
        if (!aid || aid === '__sandbox__' || aid.startsWith('paper_temp_')) return false;
        const store = storeArg || root.TVIndicatorStrategyStore;
        const pt = paperArg || root.PaperTrading;
        const acc = (pt?._meta?.accounts || []).find((a) => a && String(a.id) === aid)
            || (typeof pt?.getAccountById === 'function' ? pt.getAccountById(aid) : null);
        if (acc && acc.ephemeral) return false;
        const cfg = store?.getConfigSync?.(aid);
        return Boolean((acc && !acc.ephemeral) || (cfg && cfg.indicatorName));
    }

    function hasActiveLiveOrReplayTrades(strategyName, accountId = '') {
        const aid = String(accountId || '').trim();
        const sess = root.TVLiveSession?.getSession?.(strategyName) || null;
        const runMode = String(root.TVStrategyTesterBridge?.getRunMode?.(strategyName) || sess?.mode || 'backtest').toLowerCase();
        if (runMode !== 'live' && runMode !== 'replay') return false;
        const pt = root.PaperTrading;
        const tid = aid || root.TVTempPaper?.getTempAccountId?.(strategyName) || '';
        const hot = (tid && pt?._hotCache?.[`${tid}::main`]) || null;
        const posLen = Array.isArray(hot?.positions) ? hot.positions.length : 0;
        const histLen = (tid && pt?._historyMemCache?.get?.(`${tid}::main`)?.length) || 0;
        return Boolean(sess || posLen > 0 || histLen > 0);
    }

    function hasOtherPlottedEntry(strategyName, excludeAccountId = '') {
        const want = normKey(strategyName);
        const ex = String(excludeAccountId || '').trim();
        const list = root.TVStrategyPlotController?.listEntries?.() || [];
        return list.some((e) => e && e.accountId !== ex && e.plotEnabled && normKey(e.strategyName) === want);
    }

    function hasOtherBoundStrategy(strategyName, excludeAccountId = '') {
        const want = normKey(strategyName);
        const ex = String(excludeAccountId || '').trim();
        const list = root.TVStrategyPlotController?.listEntries?.() || [];
        if (list.some((e) => e && e.accountId !== ex && normKey(e.strategyName) === want)) return true;
        const cfgs = root.TVIndicatorStrategyStore?.listAllConfigsSync?.() || [];
        return cfgs.some((c) => c && String(c.accountId) !== ex && c.enabled && normKey(c.indicatorName) === want);
    }

    function captureSnapshot(strategyName, accountId = '') {
        const ts = root.TVStratTabSession;
        const br = root.TVStrategyTesterBridge;
        const pc = root.TVStrategyPlotController;
        const buf = br?.getBuffer?.(strategyName) || null;
        const tabRec = ts?.listTabStrategies?.()?.find((x) => normKey(x.strategyName) === normKey(strategyName))
            || (normKey(ts?.getTabStrategy?.()?.strategyName) === normKey(strategyName) ? ts.getTabStrategy() : null);
        const entry = accountId ? pc?.getEntry?.(accountId) : null;
        const ch = (() => { try { return root.tvWidget?.activeChart?.(); } catch (_) { return null; } })();
        const vo = br?.getViewOpts?.(strategyName) || {};
        return {
            strategyName: String(strategyName || '').trim(),
            accountId: String(accountId || entry?.accountId || buf?.tempAccountId || tabRec?.accountId || '').trim(),
            symbol: String(entry?.symbol || buf?.targetSym || tabRec?.symbol || ch?.symbol?.() || '').trim(),
            res: String(entry?.res || buf?.targetRes || tabRec?.res || ch?.resolution?.() || '5').trim(),
            broker: String(entry?.broker || tabRec?.broker || buf?.targetBroker || '').trim(),
            server: String(entry?.server || tabRec?.server || '').trim(),
            runMode: String(br?.getRunMode?.(strategyName) || tabRec?.runMode || 'backtest').toLowerCase(),
            signalSource: String(br?.getSignalSource?.(strategyName) || tabRec?.signalSource || 'headless').toLowerCase(),
            plotEnabled: Boolean(entry ? entry.plotEnabled : (tabRec ? tabRec.plotEnabled : !buf?.plotHidden)),
            rangePreset: String(vo.rangePreset || tabRec?.rangePreset || 'default'),
            tpMode: String(vo.tpMode || tabRec?.tpMode || 'auto'),
            tpRr: Number(vo.tpRr || tabRec?.tpRr || 1) || 1,
            slMode: String(vo.slMode || tabRec?.slMode || 'auto'),
            slRr: Number(vo.slRr || tabRec?.slRr || 1) || 1,
            inputs: vo.inputs && typeof vo.inputs === 'object' ? { ...vo.inputs } : null,
            activeSub: String(tabRec?.activeSub || 'chains'),
        };
    }

    async function undoRemove(snap) {
        if (!snap || !snap.strategyName) return false;
        const ts = root.TVStratTabSession;
        const br = root.TVStrategyTesterBridge;
        const pc = root.TVStrategyPlotController;
        const tp = root.TVTempPaper;
        ts?.clearDismissed?.(snap.strategyName);
        let accId = snap.accountId;
        if ((!accId || accId.startsWith('paper_temp_')) && tp?.ensureTempAccount) {
            const acc = tp.ensureTempAccount(snap.strategyName, {
                accountId: accId.startsWith('paper_temp_') ? accId : undefined,
                symbol: snap.symbol, res: snap.res, broker: snap.server || snap.broker,
                currency: br?.resolveDisplayCurrency?.(snap.strategyName) || 'USD', initialBalance: 100000,
            });
            accId = acc?.id || accId;
        }
        const vo = br?.getViewOpts?.(snap.strategyName);
        if (vo) {
            vo.rangePreset = snap.rangePreset || 'default';
            vo.tpMode = snap.tpMode || 'auto';
            vo.tpRr = Number(snap.tpRr) || 1;
            vo.slMode = snap.slMode || 'auto';
            vo.slRr = Number(snap.slRr) || 1;
            if (snap.inputs) vo.inputs = { ...snap.inputs };
        }
        if (br?.setSignalSource) br.setSignalSource(snap.strategyName, snap.signalSource);
        if (br?.setRunMode) await br.setRunMode(snap.strategyName, snap.runMode, accId || undefined);
        if (accId && pc?.register && snap.symbol && snap.res) {
            pc.register({
                accountId: accId, strategyName: snap.strategyName, symbol: snap.symbol, res: snap.res,
                broker: snap.broker, server: snap.server, plotEnabled: snap.plotEnabled,
            });
        }
        ts?.saveTabStrategy?.({ ...snap, accountId: accId, dockOpen: Boolean(root.TVBottomDock?.isOpen) });
        if (snap.runMode === 'backtest' && br?.openStandaloneTest) {
            br.openStandaloneTest(snap.strategyName, snap.symbol, snap.res, {
                plotted: snap.plotEnabled, broker: snap.server ? `MT5@${snap.server}` : snap.broker,
                accountId: accId, activeSub: snap.activeSub, silentDock: !root.TVBottomDock?.isOpen,
            }).catch(() => {});
        }
        root.TVPaperStrategyTabs?.injectSubTabs?.();
        root.FyersAPI?.showToast?.(`Restored "${snap.strategyName}"`, 'success', 2400);
        return true;
    }

    async function detachSavedAccountStrategy(accountId, strategyName, opts = {}) {
        const aid = String(accountId || '').trim();
        const store = root.TVIndicatorStrategyStore;
        const cur = store?.getConfigSync?.(aid) || null;
        const name = String(strategyName || cur?.indicatorName || '').trim();
        const keepBinding = Boolean(opts.pauseOnly);
        if (aid && store?.saveConfig) {
            await store.saveConfig(aid, {
                ...(cur || {}),
                enabled: false,
                indicatorName: keepBinding ? (cur?.indicatorName || name) : '',
                autoPlot: false,
            });
        }
        const stillPlotted = name ? hasOtherPlottedEntry(name, aid) : false;
        root.TVStrategyPlotController?.unregister?.(aid, !stillPlotted);
        let removedStudies = 0;
        if (name && !stillPlotted && root.TVStratTabSession?.removeAllMatchingStudies) {
            removedStudies = root.TVStratTabSession.removeAllMatchingStudies(name);
        }
        if (name && !hasOtherBoundStrategy(name, aid)) {
            root.TVLiveSession?.clearSession?.(name);
            root.TVBacktestAutoSync?.unregister?.(name);
        }
        if (name) {
            root.TVStratTabSession?.removeTabStrategy?.(name, aid);
            if (!hasOtherBoundStrategy(name, aid)) {
                root.TVStrategyTesterBridge?.closeStrategy?.(name, { skipCleanup: true });
            }
        }
        if (removedStudies > 0) root.TVStratTabSession?.forceSaveChartLayout?.();
        root.TVBrokerPanel?.renderOrPatch?.('paper', true);
        root.TVPaperStrategyTabs?.injectSubTabs?.();
        if (!opts.silent) {
            root.FyersAPI?.showToast?.(
                keepBinding
                    ? `Paused "${name || 'strategy'}" & unplotted (account & history kept)`
                    : `Detached "${name || 'strategy'}" from Paper account (history kept)`,
                'info',
                3400
            );
        }
        return { ok: true, pauseOnly: keepBinding, removedStudies };
    }

    async function removeStrategyFromUi(strategyName, accountId = '', opts = {}) {
        const name = String(strategyName || '').trim();
        const aid = String(accountId || '').trim();
        if (!name && !aid) return { ok: false };
        const isSaved = isSavedStrategyAccount(aid);
        if (isSaved) {
            let choice = opts.action || '';
            if (!choice && !opts.skipConfirm) {
                choice = await confirmModal({
                    title: `Manage "${name || 'Strategy'}"`,
                    body: 'This strategy is attached to a saved Paper account.\nYour account balance and trade history are always kept.',
                    buttons: [
                        { id: 'cancel', label: 'Cancel' },
                        { id: 'pause', label: 'Pause & Unplot' },
                        { id: 'detach', label: 'Detach Strategy', cls: 'dan' },
                    ],
                });
            }
            if (choice === 'cancel') return { ok: false, cancelled: true };
            return detachSavedAccountStrategy(aid, name, { pauseOnly: choice === 'pause', silent: opts.silent });
        }

        const snap = captureSnapshot(name, aid);
        const isPersistent = Boolean(root.TVStrategySnapshotStore?.isPersistentSandboxId?.(aid));
        if (isPersistent && !opts.action) {
            const led = root.TVStrategySnapshotStore?.getAccountLedgersSync?.(aid) || { hl: null, tv: null };
            const totalSz = Number(led.hl?.sizeBytes || 0) + Number(led.tv?.sizeBytes || 0);
            const totalSigs = Number(led.hl?.signalCount || 0) + Number(led.tv?.signalCount || 0);
            const sz = root.TVStrategySnapshotStore?.formatBytes?.(totalSz) || '';
            const srcDesc = [led.hl ? 'HL' : '', led.tv ? 'TV' : ''].filter(Boolean).join(' + ') || 'HL/TV';
            const choice = opts.skipConfirm ? 'delete' : await confirmModal({
                title: `Manage saved "${name}"`,
                body: `Unified strategy account (${srcDesc}${sz ? ` · ${sz} · ${totalSigs.toLocaleString()} signals` : ''}).\nDetaching keeps both internal ledgers safe across reloads and cache clears.`,
                buttons: [
                    { id: 'cancel', label: 'Cancel' },
                    { id: 'detach', label: 'Detach & Keep Saved' },
                    { id: 'delete', label: 'Delete Account', cls: 'dan' },
                ],
            });
            if (choice === 'cancel') return { ok: false, cancelled: true };
            if (choice === 'detach') {
                root.TVStrategyPlotController?.unregister?.(aid, true);
                root.TVStratTabSession?.removeTabStrategy?.(name, aid);
                root.TVStrategyTesterBridge?.closeStrategy?.(name, { skipCleanup: true });
                root.FyersAPI?.showToast?.(`Detached "${name}" — saved snapshot kept in Strategy Accounts`, 'info', 3400);
                return { ok: true, detachedPersistent: true };
            }
            await root.TVStrategySnapshotManager?.deleteStrategyAccount?.(aid);
            root.TVStratTabSession?.cleanupTempStrategy?.(name, aid);
            root.TVStrategyTesterBridge?.closeStrategy?.(name, { skipCleanup: true });
            root.FyersAPI?.showToast?.(`Deleted saved "${name}" account`, 'info', 2600);
            return { ok: true, deletedPersistent: true };
        }
        const liveWarn = !opts.skipConfirm && hasActiveLiveOrReplayTrades(name, aid);
        if (liveWarn) {
            const ok = await confirmModal({
                title: `Remove "${name}"?`,
                body: `This Temp ${snap.runMode === 'replay' ? 'Replay' : 'Live'} session and its simulated trades will be deleted permanently.`,
                confirmLabel: 'Remove Strategy',
                danger: true,
            });
            if (!ok) return { ok: false, cancelled: true };
        }
        root.TVStratTabSession?.cleanupTempStrategy?.(name, aid);
        root.TVStrategyTesterBridge?.closeStrategy?.(name, { skipCleanup: true });
        if (!opts.silent) {
            if (snap.runMode === 'backtest' && !liveWarn) {
                showActionToast(`Removed "${name}"`, [{ label: 'Undo', onClick: () => { undoRemove(snap); } }], 'info', 5500);
            } else {
                root.FyersAPI?.showToast?.(`Removed "${name}"`, 'info', 2600);
            }
        }
        return { ok: true, removedTemp: true, snap };
    }

    function _studyStillOnChart(studyName) {
        const want = normKey(studyName);
        try {
            const ch = root.tvWidget?.activeChart?.();
            const list = ch?.getAllStudies?.() || [];
            return list.some((s) => s && normKey(s.name) === want);
        } catch (_) { return false; }
    }

    function handleLegendDelete(studyName, opts = {}) {
        const name = String(studyName || '').trim();
        if (!name) {
            setTimeout(() => { root.StrategyTesterUI?.checkStrategyPresence?.(); }, 250);
            return false;
        }
        const key = normKey(name);
        if (_legendTimers.has(key)) clearTimeout(_legendTimers.get(key));
        const delayMs = opts.immediate ? 0 : 280;
        const run = () => {
            _legendTimers.delete(key);
            if (Number(root._tvGetBarsInFlight || 0) > 0) return;
            if (_studyStillOnChart(name)) return;
            const pc = root.TVStrategyPlotController;
            const matches = (pc?.listEntries?.() || []).filter((e) => e && normKey(e.strategyName) === key);
            if (matches.length > 0) {
                let anyWasEnabled = false;
                for (const e of matches) {
                    if (e.plotEnabled || e.studyId) anyWasEnabled = true;
                    if (pc.onExternalStudyRemoved) pc.onExternalStudyRemoved(e.accountId);
                    else pc.setPlotEnabled?.(e.accountId, false);
                }
                const buf = root.TVStrategyTesterBridge?.getBuffer?.(name);
                if (buf) buf.plotHidden = true;
                root.TVStratTabSession?.patchTabStrategy?.({ strategyName: name, plotEnabled: false });
                root.dispatchEvent?.(new CustomEvent('tv_strategy_chart_ctx_changed', { detail: { strategyName: name, plotEnabled: false, reason: 'legend_delete' } }));
                if (anyWasEnabled) {
                    const targetAcc = matches[0].accountId;
                    showActionToast(
                        `"${name}" unplotted — still running in Paper`,
                        [
                            { label: 'Re-plot', onClick: () => { pc.toggleStudyPlot?.({ strategyName: name, accountId: targetAcc, buf }); } },
                            { label: 'Remove', danger: true, onClick: () => { removeStrategyFromUi(name, targetAcc, { skipConfirm: false }); } },
                        ],
                        'info',
                        7000
                    );
                }
                return;
            }
            root.StrategyTesterUI?.checkStrategyPresence?.();
        };
        if (delayMs === 0) { run(); return true; }
        _legendTimers.set(key, setTimeout(run, delayMs));
        return true;
    }

    function cleanupDeletedScript(scriptName, displayName = '') {
        const names = Array.from(new Set([scriptName, displayName].map((s) => String(s || '').trim()).filter(Boolean)));
        if (!names.length) return { removedStudies: 0, removedAccounts: 0 };
        let removedStudies = 0, removedAccounts = 0;
        const norms = new Set(names.map(normKey));
        for (const nm of names) {
            if (root.TVStratTabSession?.removeAllMatchingStudies) removedStudies += root.TVStratTabSession.removeAllMatchingStudies(nm);
            root.TVLiveSession?.clearSession?.(nm);
            root.TVBacktestAutoSync?.unregister?.(nm);
            root.TVStratTabSession?.removeTabStrategy?.(nm);
            root.TVStrategyTesterBridge?.closeStrategy?.(nm, { skipCleanup: true });
        }
        const pc = root.TVStrategyPlotController;
        for (const e of (pc?.listEntries?.() || []).slice()) {
            if (e && norms.has(normKey(e.strategyName))) {
                pc.unregister(e.accountId, true);
                if (String(e.accountId).startsWith('paper_temp_')) removedAccounts++;
            }
        }
        if (root.TVTempPaper?.removeAllTempAccounts) {
            for (const nm of names) removedAccounts += root.TVTempPaper.removeAllTempAccounts(nm);
        }
        const store = root.TVIndicatorStrategyStore;
        if (store?.listAllConfigsSync) {
            for (const cfg of store.listAllConfigsSync().slice()) {
                if (cfg && norms.has(normKey(cfg.indicatorName))) {
                    if (String(cfg.accountId).startsWith('paper_temp_')) store.deleteConfig?.(cfg.accountId);
                    else store.saveConfig?.(cfg.accountId, { ...cfg, enabled: false, indicatorName: '', autoPlot: false });
                }
            }
        }
        try {
            const cur = root.localStorage?.getItem?.('tv_active_strategy') || '';
            if (cur && norms.has(normKey(cur))) root.localStorage.removeItem('tv_active_strategy');
        } catch (_) {}
        if (removedStudies > 0) root.TVStratTabSession?.forceSaveChartLayout?.();
        root.TVBrokerPanel?.renderOrPatch?.('paper', true);
        root.TVPaperStrategyTabs?.injectSubTabs?.();
        return { removedStudies, removedAccounts };
    }

    function cleanupDeletedAccount(accountId) {
        const aid = String(accountId || '').trim();
        if (!aid) return false;
        const pc = root.TVStrategyPlotController;
        const entry = pc?.getEntry?.(aid) || null;
        const store = root.TVIndicatorStrategyStore;
        const cfg = store?.getConfigSync?.(aid) || null;
        const stratName = String(entry?.strategyName || cfg?.indicatorName || '').trim();
        const stillPlotted = stratName ? hasOtherPlottedEntry(stratName, aid) : false;
        if (entry) pc.unregister(aid, !stillPlotted);
        let removedStudies = 0;
        if (stratName && !stillPlotted && root.TVStratTabSession?.removeAllMatchingStudies) {
            removedStudies = root.TVStratTabSession.removeAllMatchingStudies(stratName);
        }
        if (stratName) {
            root.TVStratTabSession?.removeTabStrategy?.(stratName, aid);
            if (!hasOtherBoundStrategy(stratName, aid)) {
                root.TVBacktestAutoSync?.unregister?.(stratName);
                const sess = root.TVLiveSession?.getSession?.(stratName);
                if (!sess || !sess.accountId || String(sess.accountId) === aid) root.TVLiveSession?.clearSession?.(stratName);
                root.TVStrategyTesterBridge?.closeStrategy?.(stratName, { skipCleanup: true });
            }
        }
        if (cfg && cfg.enabled && store?.saveConfig && !aid.startsWith('paper_temp_')) {
            store.saveConfig(aid, { ...cfg, enabled: false, autoPlot: false });
        }
        if (removedStudies > 0) root.TVStratTabSession?.forceSaveChartLayout?.();
        return true;
    }

    async function confirmDeleteLocalScripts(items, deps = {}) {
        const list = (Array.isArray(items) ? items : []).filter((x) => x && x.name);
        if (!list.length) return { deleted: 0, chartRemoved: 0 };
        const n = list.length;
        const preview = list.slice(0, 5).map((x) => `• ${x.displayName || x.name}`).join('\n');
        const more = n > 5 ? `\n• ...and ${n - 5} more` : '';
        const body = n === 1
            ? `Delete local script "${list[0].displayName || list[0].name}"?\n\nActive chart instances, temp Paper accounts, and strategy bindings will be cleaned up.`
            : `Delete ${n} selected scripts?\n\n${preview}${more}\n\nActive instances, temp accounts, and strategy bindings will be cleaned up.`;
        const ok = await confirmModal({ title: n === 1 ? `Delete "${list[0].displayName || list[0].name}"?` : `Delete ${n} script(s)?`, body, confirmLabel: 'Delete', danger: true });
        if (!ok) return { deleted: 0, chartRemoved: 0, cancelled: true };
        let chartRemoved = 0;
        for (const it of list) {
            const disp = it.displayName || it.name;
            chartRemoved += (Number(deps.removeFromChart?.(it.name, disp)) || 0) + (cleanupDeletedScript(it.name, disp)?.removedStudies || 0);
            deps.deleteLocal?.(it.name);
        }
        return { deleted: n, chartRemoved };
    }

    function onLegendDeleteButtonClick(btn, doc, resolveFn) {
        try {
            const m = typeof resolveFn === 'function' ? resolveFn(btn, doc) : null;
            const stName = m?.name || m?.desc || btn?.closest?.('[data-name="legend-source-item"]')?.querySelector?.('[data-name="legend-source-title"]')?.textContent?.trim() || '';
            return handleLegendDelete(stName);
        } catch (_) {
            return handleLegendDelete('');
        }
    }

    const api = {
        confirmModal,
        showActionToast,
        hideActionToast,
        isSavedStrategyAccount,
        hasActiveLiveOrReplayTrades,
        detachSavedAccountStrategy,
        removeStrategyFromUi,
        undoRemove,
        handleLegendDelete,
        onLegendDeleteButtonClick,
        cleanupDeletedScript,
        confirmDeleteLocalScripts,
        cleanupDeletedAccount,
    };
    if (root) root.TVStrategyLifecycle = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
