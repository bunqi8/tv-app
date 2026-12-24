/**
 * Per-Ticker Cache Management Actions (`window.TVRangeCacheActions`)
 * ------------------------------------------------------------------
 * Clean modular helper rendered inside `TVRangeCacheBar`'s `Feeds` drawer.
 * Lets the user download/extend history, force refresh the tail, fill gaps,
 * re-download a specific row, or delete stale cached series strictly locked to
 * the Strategy Account's exact ticker & broker/server (never touches saved
 * strategy snapshots or falls back to FYERS / another MT5 server).
 */
(function (root) {
    'use strict';

    const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
    const PHP_URL = 'features/paper_history_prefetch.js?v=20261224phpK';
    const PREF_KEY = 'tv_rcb_prefs_v1';
    const DEFAULT_DEPTH = 7300; // MAX by default
    const DEFAULT_TF = '1';
    const DEPTH_OPTS = [
        { label: '7D', days: 7 },
        { label: '1M', days: 30 },
        { label: '6M', days: 183 },
        { label: '1Y', days: 365 },
        { label: '5Y', days: 1825 },
        { label: 'MAX', days: 7300 },
    ];

    let _busy = false;
    let _statusTxt = '';
    let _statusTone = ''; // '' | 'ok' | 'warn' | 'acc'
    let _confirmDelKey = '';
    let _abortCtrl = null;
    let _memPrefs = { global: { dlDepth: DEFAULT_DEPTH, dlTf: DEFAULT_TF, showOtherServers: false }, byAccount: {} };

    function readPrefsStore() {
        try {
            if (typeof root.localStorage !== 'undefined') {
                const raw = root.localStorage.getItem(PREF_KEY);
                if (raw) {
                    const p = JSON.parse(raw);
                    if (p && typeof p === 'object') return { global: { dlDepth: DEFAULT_DEPTH, dlTf: DEFAULT_TF, showOtherServers: false, ...(p.global || {}) }, byAccount: { ...(p.byAccount || {}) } };
                }
            }
        } catch (_) {}
        return _memPrefs;
    }
    function writePrefsStore(store) {
        _memPrefs = store;
        try { if (typeof root.localStorage !== 'undefined') root.localStorage.setItem(PREF_KEY, JSON.stringify(store)); } catch (_) {}
    }
    function getPrefs(accId = '') {
        const st = readPrefsStore();
        const a = accId ? (st.byAccount?.[accId] || {}) : {};
        return {
            dlDepth: Number(a.dlDepth ?? st.global.dlDepth ?? DEFAULT_DEPTH) || DEFAULT_DEPTH,
            dlTf: String(a.dlTf ?? st.global.dlTf ?? DEFAULT_TF) || DEFAULT_TF,
            showOtherServers: Boolean(a.showOtherServers ?? st.global.showOtherServers ?? false),
            rangePreset: String(a.rangePreset || ''),
            startDate: String(a.startDate || ''),
            endDate: String(a.endDate || ''),
            isLiveEnd: a.isLiveEnd !== undefined ? Boolean(a.isLiveEnd) : true,
        };
    }
    function savePrefs(accId, patch = {}, alsoGlobal = false) {
        const st = readPrefsStore();
        const nextG = alsoGlobal ? { ...st.global, ...patch } : st.global;
        const nextBy = { ...st.byAccount };
        if (accId) nextBy[accId] = { ...(nextBy[accId] || {}), ...patch };
        writePrefsStore({ global: nextG, byAccount: nextBy });
        return getPrefs(accId);
    }

    function setStatus(txt, tone = '') {
        _statusTxt = String(txt || '');
        _statusTone = tone;
    }

    async function ensurePrefetchLoaded() {
        if (root.TVPaperHistoryPrefetch?.prefetchTickers) return root.TVPaperHistoryPrefetch;
        if (typeof root.TVLazyLoadFeature === 'function') {
            try { await root.TVLazyLoadFeature(PHP_URL, { immediate: true }); } catch (_) {}
        }
        return root.TVPaperHistoryPrefetch || null;
    }

    function resolveTargetAccount(broker) {
        const raw = String(broker || '').toUpperCase().trim();
        const isFyers = raw.startsWith('FYERS');
        const srv = raw.startsWith('MT5@') ? raw.slice(4).trim() : '';
        return {
            boundBrokerKey: isFyers ? 'fyers' : (raw.startsWith('MT5') ? 'mt5' : ''),
            boundServer: srv,
            brokerBindMode: srv ? 'strict_broker_server' : 'any_broker',
        };
    }

    function findMt5AccId(broker) {
        const list = Array.isArray(root.MT5API?.accounts) ? root.MT5API.accounts : [];
        if (root.TVRangeCacheMath?.findMt5AccountIdForBroker) return root.TVRangeCacheMath.findMt5AccountIdForBroker(list, broker);
        const raw = String(broker || '').toUpperCase().trim();
        if (!raw.startsWith('MT5')) return null;
        const want = raw.startsWith('MT5@') ? raw.slice(4).replace(/[^A-Z0-9]+/g, '') : '';
        if (!want) return list[0]?.id || null;
        const hits = list.filter((a) => a?.id && String(a.server || a.broker || '').toUpperCase().replace(/[^A-Z0-9]+/g, '') === want);
        return (hits.find((a) => a.connected !== false) || hits[0])?.id || null;
    }

    async function runFetchRange(broker, symbol, res, days, forceRefresh, onUpdate) {
        const rawBrk = String(broker || '').toUpperCase().trim();
        const isMt5 = rawBrk.startsWith('MT5');
        const isFyers = rawBrk.startsWith('FYERS');
        if (!symbol) return { ok: false, error: 'Missing ticker symbol' };
        if (isMt5 && rawBrk.includes('@') && !findMt5AccId(rawBrk)) {
            return { ok: false, error: `MT5 account for ${rawBrk} is not connected` };
        }
        const nowSec = Math.floor(Date.now() / 1000);
        const fromSec = Math.max(0, nowSec - Math.max(1, Number(days || 7)) * 86400);
        const bc = root.TVBarCache;
        if (forceRefresh && bc?.resetSeriesCoverage) {
            await bc.resetSeriesCoverage(rawBrk, symbol, res, { fromSec, toSec: nowSec }).catch(() => {});
        }
        if (isMt5) {
            if (!root.MT5API?.fetchBars) return { ok: false, error: 'MT5 API not connected' };
            const mt5Id = findMt5AccId(rawBrk);
            const bars = await root.MT5API.fetchBars(symbol, res, fromSec, nowSec, 50000, mt5Id, { noCacheFallback: Boolean(forceRefresh) });
            const n = Array.isArray(bars) ? bars.length : 0;
            onUpdate?.();
            return { ok: Array.isArray(bars), barsCount: n };
        }
        if (isFyers || !rawBrk) {
            if (!root.FyersAPI?.getDeepHistory) return { ok: false, error: 'FYERS API not ready' };
            const r = await root.FyersAPI.getDeepHistory(symbol, res, fromSec, nowSec, forceRefresh ? 'force_refresh' : 'manual');
            const n = Array.isArray(r?.data) ? r.data.length : 0;
            return { ok: !r?.hadError, barsCount: n, error: r?.hadError ? String(r.error || 'FYERS error') : '' };
        }
        return { ok: false, error: `Unsupported broker feed: ${rawBrk}` };
    }

    function renderToolbarHtml({ accId, sym, res, brokerLabel, activeBroker, otherRowCount = 0, showOther = false, M }) {
        const bare = M?.bareSym ? M.bareSym(sym) : String(sym || '').split(':').pop();
        const prefs = getPrefs(accId);
        const tfOpts = [
            { v: '1', l: '1m' },
            { v: 'D', l: '1D' },
            { v: '1,D', l: '1m + 1D' },
            ...(res && res !== '1' && res !== 'D' ? [{ v: res, l: `${res} (Exact)` }] : []),
        ];
        const selTf = tfOpts.some((t) => t.v === prefs.dlTf) ? prefs.dlTf : DEFAULT_TF;
        const selDepth = DEPTH_OPTS.some((d) => d.days === prefs.dlDepth) ? prefs.dlDepth : DEFAULT_DEPTH;
        const statusCls = _statusTone === 'ok' ? 'ok' : (_statusTone === 'warn' ? 'warn' : (_statusTone === 'acc' ? 'acc' : ''));
        return `<div class="tvrcb-dlbar">
            <div class="tvrcb-grp">
                <span class="tvrcb-k">Cache For</span>
                <span class="tvrcb-chip acc" title="Locked to this Strategy Account's bound ticker &amp; server — never mixes broker data">🔒 ${esc(bare || '—')}${brokerLabel ? ` · ${esc(brokerLabel)}` : ''}</span>
                <select id="tvrcb-dl-tf" class="tvrcb-sel" style="max-width:104px;" title="Timeframe to download/extend (remembered)"${_busy ? ' disabled' : ''}>${tfOpts.map((t) => `<option value="${esc(t.v)}"${t.v === selTf ? ' selected' : ''}>${esc(t.l)}</option>`).join('')}</select>
                <select id="tvrcb-dl-depth" class="tvrcb-sel" style="max-width:74px;" title="History depth (defaults to MAX, overrides remembered)"${_busy ? ' disabled' : ''}>${DEPTH_OPTS.map((d) => `<option value="${d.days}"${d.days === selDepth ? ' selected' : ''}>${d.label}</option>`).join('')}</select>
                ${_busy
                    ? `<button type="button" id="tvrcb-dl-stop" class="tvsp-rbtn bad">Stop</button>`
                    : `<button type="button" id="tvrcb-dl-go" class="tvsp-rbtn accent" title="Download missing history or extend cache on ${esc(activeBroker || 'bound feed')}">↓ Download</button>
                       <button type="button" id="tvrcb-dl-tail" class="tvsp-rbtn" title="Force re-download the last 7 days on ${esc(activeBroker || 'bound feed')}">↻ 7d</button>`}
            </div>
            <div class="tvrcb-grp">
                ${otherRowCount > 0 ? `<button type="button" id="tvrcb-other-toggle" class="tvsp-rbtn${showOther ? ' active' : ''}" title="Show cached feeds from other servers (read-only here; launch a separate account to test them)">${showOther ? 'Hide' : 'Other'} Servers (${otherRowCount})</button>` : ''}
                <button type="button" id="tvrcb-cm-open" class="tvsp-rbtn" title="Open full Cache Manager inspector">Cache Manager ↗</button>
            </div>
            ${_statusTxt ? `<div class="tvrcb-dlstat"><span class="tvrcb-chip ${statusCls}" title="${esc(_statusTxt)}">${esc(_statusTxt)}</span></div>` : ''}
        </div>`;
    }

    function renderRowActionsHtml(r, activeFeed, busyKey, isOtherServer = false) {
        const isBusy = busyKey && busyKey === r.key;
        const isConfirm = _confirmDelKey && _confirmDelKey === r.key;
        const parts = [];
        if (isOtherServer) {
            const lbl = root.TVRangeCacheMath?.brokerShortLabel?.(r.broker) || r.broker;
            parts.push(`<button type="button" class="tvsp-rbtn accent" data-rcb-new-srv="${esc(r.broker)}" data-rcb-new-sym="${esc(r.symbol)}" title="Keep this account bound — open a separate Strategy Account on ${esc(lbl)}">New Run ↗</button>`);
            return parts.join(' ');
        }
        if (r.gapCount > 0) {
            parts.push(`<button type="button" class="tvsp-rbtn" data-rcb-fill="${esc(r.key)}" data-rcb-brk="${esc(r.broker)}" data-rcb-sym="${esc(r.symbol)}" data-rcb-tf="${esc(r.rawRes)}"${isBusy ? ' disabled' : ''}>${isBusy ? 'Filling…' : 'Fill Gaps'}</button>`);
        }
        parts.push(`<button type="button" class="tvsp-rbtn" data-rcb-redl="${esc(r.key)}" data-rcb-brk="${esc(r.broker)}" data-rcb-sym="${esc(r.symbol)}" data-rcb-tf="${esc(r.rawRes)}" title="Force re-download last 30 days for this cached series"${isBusy ? ' disabled' : ''}>↻ Re-dl</button>`);
        parts.push(`<button type="button" class="tvsp-rbtn bad" data-rcb-del="${esc(r.key)}" data-rcb-brk="${esc(r.broker)}" data-rcb-sym="${esc(r.symbol)}" data-rcb-tf="${esc(r.rawRes)}" title="Delete this cached bar series (keeps saved Strategy Account snapshot safe)">${isConfirm ? 'Confirm?' : 'Del'}</button>`);
        void activeFeed;
        return parts.join(' ');
    }

    function wireDrawerActions(el, { accId, stratName, bridge, sym, broker, res, onRefresh, onSetBusyKey }) {
        el.querySelector('#tvrcb-cm-open')?.addEventListener('click', (e) => { e.stopPropagation(); root.TVCacheManagerUI?.open?.(); });
        el.querySelector('#tvrcb-other-toggle')?.addEventListener('click', (e) => {
            e.stopPropagation();
            const cur = getPrefs(accId).showOtherServers;
            savePrefs(accId, { showOtherServers: !cur }, false);
            onRefresh?.(false);
        });
        el.querySelector('#tvrcb-dl-tf')?.addEventListener('change', (e) => {
            e.stopPropagation();
            savePrefs(accId, { dlTf: String(e.target.value || DEFAULT_TF) }, true);
        });
        el.querySelector('#tvrcb-dl-depth')?.addEventListener('change', (e) => {
            e.stopPropagation();
            savePrefs(accId, { dlDepth: Number(e.target.value || DEFAULT_DEPTH) }, true);
        });
        el.querySelector('#tvrcb-dl-stop')?.addEventListener('click', (e) => { e.stopPropagation(); _abortCtrl?.abort?.(); setStatus('Stopping…', 'warn'); onRefresh?.(false); });
        el.querySelectorAll('[data-rcb-new-srv]').forEach((b) => {
            b.onclick = (e) => {
                e.stopPropagation();
                const brk = b.getAttribute('data-rcb-new-srv') || '';
                const sy = b.getAttribute('data-rcb-new-sym') || sym || '';
                if (!brk || !sy || !bridge?.openStandaloneTest) return;
                const cleanBrk = brk.replace(/^MT5@/i, '');
                const fullSym = sy.includes(':') ? sy : (brk.toUpperCase().startsWith('MT5@') ? `${cleanBrk}:${sy}` : sy);
                root.FyersAPI?.showToast?.(`Opening separate Strategy Account on ${cleanBrk} · ${sy}…`, 'info', 2400);
                bridge.openStandaloneTest(stratName, fullSym, res, { broker: brk, activeSub: 'strategy' });
            };
        });

        el.querySelector('#tvrcb-dl-go')?.addEventListener('click', async (e) => {
            e.stopPropagation();
            if (_busy || !sym) return;
            const prefs = getPrefs(accId);
            const rawBrk = String(broker || '').toUpperCase().trim();
            if (rawBrk.startsWith('MT5@') && !findMt5AccId(rawBrk)) {
                setStatus(`${rawBrk} offline / not connected`, 'warn');
                root.FyersAPI?.showToast?.(`Connect ${rawBrk} MT5 account first to download cache`, 'warning', 3200);
                onRefresh?.(false);
                return;
            }
            const resList = prefs.dlTf.split(',').map((s) => s.trim()).filter(Boolean);
            _busy = true;
            _abortCtrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
            setStatus(`Starting ${rawBrk || 'cache'} (${DEPTH_OPTS.find((d) => d.days === prefs.dlDepth)?.label || `${prefs.dlDepth}d`})…`, 'acc');
            onRefresh?.(false);
            try {
                const php = await ensurePrefetchLoaded();
                if (php?.prefetchTickers) {
                    const stats = await php.prefetchTickers({
                        tickers: [sym],
                        broker: rawBrk || undefined,
                        account: resolveTargetAccount(rawBrk),
                        resList,
                        depthDays: prefs.dlDepth,
                        signal: _abortCtrl?.signal || null,
                        onProgress: (st) => {
                            if (st?.current) { setStatus(st.current, 'acc'); }
                            onRefresh?.(false);
                        },
                    });
                    if (stats?.aborted) setStatus('Download cancelled', 'warn');
                    else if (stats?.errors?.length) setStatus(stats.errors[0], 'warn');
                    else setStatus(`Fetched ${Number(stats?.fetchedBars || 0).toLocaleString()} bars`, 'ok');
                } else {
                    const out = await runFetchRange(rawBrk, sym, resList[0] || res || '1', prefs.dlDepth, false);
                    setStatus(out.ok ? `Fetched ${Number(out.barsCount || 0).toLocaleString()} bars` : (out.error || 'Download failed'), out.ok ? 'ok' : 'warn');
                }
            } catch (err) {
                setStatus(String(err?.message || err), 'warn');
            } finally {
                _busy = false;
                _abortCtrl = null;
                root.TVRangeCacheBar?.invalidateCache?.();
                onRefresh?.(true);
            }
        });

        el.querySelector('#tvrcb-dl-tail')?.addEventListener('click', async (e) => {
            e.stopPropagation();
            if (_busy || !sym) return;
            const prefs = getPrefs(accId);
            const rawBrk = String(broker || '').toUpperCase().trim();
            const targetTf = prefs.dlTf.includes(',') ? '1' : (prefs.dlTf || res || '1');
            _busy = true;
            setStatus(`Refreshing last 7d (${targetTf})…`, 'acc');
            onRefresh?.(false);
            try {
                const out = await runFetchRange(rawBrk, sym, targetTf, 7, true);
                setStatus(out.ok ? `Refreshed ${Number(out.barsCount || 0).toLocaleString()} bars` : (out.error || 'Refresh failed'), out.ok ? 'ok' : 'warn');
            } catch (err) {
                setStatus(String(err?.message || err), 'warn');
            } finally {
                _busy = false;
                root.TVRangeCacheBar?.invalidateCache?.();
                onRefresh?.(true);
            }
        });

        el.querySelectorAll('[data-rcb-redl]').forEach((b) => {
            b.onclick = async (e) => {
                e.stopPropagation();
                const key = b.getAttribute('data-rcb-redl') || '';
                const brk = b.getAttribute('data-rcb-brk') || '';
                const sy = b.getAttribute('data-rcb-sym') || '';
                const tf = b.getAttribute('data-rcb-tf') || '';
                onSetBusyKey?.(key);
                setStatus(`Re-downloading 30d of ${sy} ${tf} (${brk})…`, 'acc');
                onRefresh?.(false);
                try {
                    const out = await runFetchRange(brk, sy, tf, 30, true);
                    setStatus(out.ok ? `Re-downloaded ${Number(out.barsCount || 0).toLocaleString()} bars (${tf})` : (out.error || 'Re-download failed'), out.ok ? 'ok' : 'warn');
                } catch (err) {
                    setStatus(String(err?.message || err), 'warn');
                } finally {
                    onSetBusyKey?.('');
                    root.TVRangeCacheBar?.invalidateCache?.();
                    onRefresh?.(true);
                }
            };
        });

        el.querySelectorAll('[data-rcb-del]').forEach((b) => {
            b.onclick = async (e) => {
                e.stopPropagation();
                const key = b.getAttribute('data-rcb-del') || '';
                if (_confirmDelKey !== key) {
                    _confirmDelKey = key;
                    setStatus('Click Confirm? to delete cache (snapshot stays safe)', 'warn');
                    onRefresh?.(false);
                    return;
                }
                const brk = b.getAttribute('data-rcb-brk') || '';
                const sy = b.getAttribute('data-rcb-sym') || '';
                const tf = b.getAttribute('data-rcb-tf') || '';
                _confirmDelKey = '';
                try {
                    await root.TVBarCache?.deleteSeries?.(brk, sy, tf);
                    setStatus(`Deleted ${sy} ${tf} (${brk}) cache`, 'ok');
                } catch (err) {
                    setStatus(`Delete failed: ${err?.message || err}`, 'warn');
                }
                root.TVRangeCacheBar?.invalidateCache?.();
                onRefresh?.(true);
            };
        });
    }

    const api = { PREF_KEY, DEFAULT_DEPTH, DEFAULT_TF, DEPTH_OPTS, getPrefs, savePrefs, findMt5AccId, runFetchRange, renderToolbarHtml, renderRowActionsHtml, wireDrawerActions, setStatus };
    if (root) root.TVRangeCacheActions = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
