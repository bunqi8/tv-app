/* HF Archive v3 Controls, Repo Links, Per-Year Verification, 5s Backfill & Ghost-Symbol Pruner (`window.TVCacheHfControls`).
 * Zero localStorage writes, bounded fetch timeouts, safe 2-step dry-run -> confirm publish.
 * Clears TVHfArchiveClient manifest cache right after publish so newly sealed years show up immediately. */
(function (root) {
    'use strict';

    const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const STATUS_TTL_MS = 60 * 1000;
    let _memStatus = null;
    let _memStatusAt = 0;
    const _probedGhosts = new Set();
    const _vpsStatsCache = new Map(); // `${broker}::${symbol}` -> { atMs, data }
    const _anomaliesCache = new Map(); // `${broker}::${symbol}` -> { atMs, data }
    const _hfManCache = new Map(); // `${broker}::${symbol}` -> manifest
    const _anomInFlight = new Set();

    function _anomKey(brokerNs, symbol) {
        if (!String(brokerNs || '').toUpperCase().startsWith('MT5') || !symbol) return '';
        return `${String(brokerNs).toUpperCase()}::${String(symbol).toUpperCase().replace(/^[^:]+:/, '')}`;
    }

    function _setCachedAnom(ck, data) {
        if (!ck) return;
        _anomaliesCache.set(ck, { atMs: Date.now(), data });
        if (_anomaliesCache.size > 60) _anomaliesCache.delete(_anomaliesCache.keys().next().value);
    }

    function getCachedAnomalies(brokerNs, symbol) {
        const ck = _anomKey(brokerNs, symbol);
        return ck ? (_anomaliesCache.get(ck)?.data || null) : null;
    }

    function clearAnomaliesCache() { _anomaliesCache.clear(); }

    async function fetchAnomalies(brokerNs, symbol, force = false) {
        const ck = _anomKey(brokerNs, symbol);
        if (!ck) return null; // MT5 only — never run for Fyers
        const hit = _anomaliesCache.get(ck);
        if (!force && hit && (Date.now() - hit.atMs) < STATUS_TTL_MS) return hit.data;
        const t = resolveBridgeTarget(brokerNs);
        if (!t) return hit?.data || null;
        const qs = `symbol=${encodeURIComponent(symbol)}&account_id=${encodeURIComponent(t.accountId || '')}`;
        const r = await fetchJsonTimeout(`${t.base}/api/hf/v3/anomalies?${qs}`, { method: 'GET', headers: t.headers }, 6000);
        if (r.ok && r.data?.success) { _setCachedAnom(ck, r.data); return r.data; }
        return hit?.data || null;
    }

    function probeAnomaliesIfStale(brokerNs, symbol, onLoaded) {
        const ck = _anomKey(brokerNs, symbol);
        if (!ck || _anomInFlight.has(ck)) return;
        const hit = _anomaliesCache.get(ck);
        if (hit && (Date.now() - hit.atMs) < STATUS_TTL_MS) return;
        _anomInFlight.add(ck);
        fetchAnomalies(brokerNs, symbol, false).then((d) => { if (d) onLoaded?.(d); }).catch(() => {}).finally(() => _anomInFlight.delete(ck));
    }

    async function verifyDailyExternal(brokerNs, symbol, forceFull = false) {
        const ck = _anomKey(brokerNs, symbol);
        if (!ck) return { ok: false, error: 'External 1D check is MT5-only (Fyers API is authoritative).' };
        const t = resolveBridgeTarget(brokerNs);
        if (!t) return { ok: false, error: 'MT5 worker not connected' };
        const body = JSON.stringify({ symbol: String(symbol || ''), account_id: String(t.accountId || ''), force_full: Boolean(forceFull) });
        const r = await fetchJsonTimeout(`${t.base}/api/hf/v3/verify_daily_external`, { method: 'POST', headers: t.headers, body }, 35000);
        if (!r.ok) return { ok: false, error: r.error || 'External 1D check failed' };
        if (r.data?.ledger) _setCachedAnom(ck, r.data.ledger);
        if (!r.data?.success) return { ok: false, error: r.data?.error || 'External 1D check failed', data: r.data };
        return { ok: true, data: r.data };
    }

    async function setAnomalyStatus(brokerNs, symbol, date, kind, status, note = '') {
        const ck = _anomKey(brokerNs, symbol);
        if (!ck) return { ok: false, error: 'MT5-only' };
        const t = resolveBridgeTarget(brokerNs);
        if (!t) return { ok: false, error: 'MT5 worker not connected' };
        const eff = (status === 'accepted' || status === 'issue' || status === 'open') ? status : 'accepted';
        const body = JSON.stringify({ symbol: String(symbol || ''), account_id: String(t.accountId || ''), date: String(date || ''), kind: String(kind || ''), status: eff, accept: eff === 'accepted', note: String(note || '') });
        const r = await fetchJsonTimeout(`${t.base}/api/hf/v3/anomalies/accept`, { method: 'POST', headers: t.headers, body }, 10000);
        if (!r.ok || !r.data?.success) return { ok: false, error: r.data?.error || r.error || 'Update failed' };
        _setCachedAnom(ck, r.data);
        return { ok: true, data: r.data };
    }

    async function setAnomalyAccepted(brokerNs, symbol, date, kind, accept, note = '') {
        return setAnomalyStatus(brokerNs, symbol, date, kind, accept ? 'accepted' : 'open', note);
    }

    async function bulkSetAnomalyStatus(brokerNs, symbol, scope = 'all_open', status = 'accepted', note = '', dates = []) {
        const ck = _anomKey(brokerNs, symbol);
        if (!ck) return { ok: false, error: 'MT5-only' };
        const t = resolveBridgeTarget(brokerNs);
        if (!t) return { ok: false, error: 'MT5 worker not connected' };
        const server = String(brokerNs || '').replace(/^MT5@/i, '');
        const payload = { symbol: String(symbol || ''), server, account_id: String(t.accountId || ''), scope, status, note };
        if (Array.isArray(dates) && dates.length) payload.dates = dates;
        const r = await fetchJsonTimeout(`${t.base}/api/hf/v3/anomalies/bulk_status`, { method: 'POST', headers: t.headers, body: JSON.stringify(payload) }, 15000);
        if (!r.ok || !r.data?.success) return { ok: false, error: r.data?.error || r.error || 'Bulk update failed' };
        _setCachedAnom(ck, r.data);
        return { ok: true, data: r.data };
    }

    async function fetchVpsStorageStats(brokerNs, symbol, force = false) {
        if (!String(brokerNs || '').toUpperCase().startsWith('MT5') || !symbol) return null;
        const ck = `${String(brokerNs).toUpperCase()}::${String(symbol).toUpperCase()}`;
        const hit = _vpsStatsCache.get(ck);
        if (!force && hit && (Date.now() - hit.atMs) < STATUS_TTL_MS) return hit.data;
        const t = resolveBridgeTarget(brokerNs);
        if (!t) return hit?.data || null;
        // 1. Prefer WebSocket RPC for fast low-overhead file inventory
        const api = root.MT5API;
        if (api && typeof api.wsRequest === 'function') {
            const ep = (t.endpointId && api.endpoints?.find?.((e) => String(e.id) === String(t.endpointId)))
                || (t.accountId && api.getEndpointForAccount?.(t.accountId))
                || api.getActiveEndpoint?.();
            const ws = ep?.id && api.wsSockets?.get?.(ep.id);
            if (ws && ws.readyState === 1) {
                try {
                    const wsRes = await api.wsRequest(ep.id, {
                        action: 'get_symbol_storage_stats',
                        symbol: String(symbol),
                        account_id: t.accountId || null,
                    }, 8000);
                    if (wsRes && wsRes.success && wsRes.hcc) {
                        const out = { ...wsRes, _transport: 'ws' };
                        _vpsStatsCache.set(ck, { atMs: Date.now(), data: out });
                        if (_vpsStatsCache.size > 60) _vpsStatsCache.delete(_vpsStatsCache.keys().next().value);
                        return out;
                    }
                } catch (_) {}
            }
        }
        // 2. HTTP fallback only when WS socket is disconnected or older bridge lacks WS action
        const qs = `symbol=${encodeURIComponent(symbol)}&account_id=${encodeURIComponent(t.accountId || '')}`;
        const r = await fetchJsonTimeout(`${t.base}/api/hf/v3/storage_stats?${qs}`, { method: 'GET', headers: t.headers }, 7000);
        if (r.ok && r.data?.success) {
            const out = { ...r.data, _transport: 'http' };
            _vpsStatsCache.set(ck, { atMs: Date.now(), data: out });
            if (_vpsStatsCache.size > 60) _vpsStatsCache.delete(_vpsStatsCache.keys().next().value);
            return out;
        }
        return hit?.data || null;
    }

    async function cleanupDerivedHcCache(brokerNs, symbol) {
        const t = resolveBridgeTarget(brokerNs);
        if (!t) return { ok: false, error: 'MT5 worker not connected' };
        const body = JSON.stringify({ symbol: String(symbol || ''), account_id: String(t.accountId || '') });
        const r = await fetchJsonTimeout(`${t.base}/api/hf/v3/cleanup_hc_cache`, { method: 'POST', headers: t.headers, body }, 15000);
        if (!r.ok || !r.data?.success) return { ok: false, error: r.data?.error || r.error || 'Cleanup failed' };
        clearVpsStatsCache();
        return { ok: true, data: r.data };
    }

    async function queueSafeHccCleanup(brokerNs, symbol) {
        const t = resolveBridgeTarget(brokerNs);
        if (!t) return { ok: false, error: 'MT5 worker not connected' };
        const body = JSON.stringify({ symbol: String(symbol || ''), account_id: String(t.accountId || '') });
        const r = await fetchJsonTimeout(`${t.base}/api/hf/v3/queue_hcc_cleanup`, { method: 'POST', headers: t.headers, body }, 15000);
        if (!r.ok) return { ok: false, error: r.error || 'Queue request failed' };
        clearVpsStatsCache();
        return { ok: Boolean(r.data?.success), data: r.data, error: r.data?.blocked_reason || '' };
    }

    function clearVpsStatsCache() { _vpsStatsCache.clear(); }

    function resolveBridgeTarget(brokerNs = '') {
        if (brokerNs && root.TVPaperHistoryPrefetch?.resolveMt5BridgeTargetForBroker) {
            const matched = root.TVPaperHistoryPrefetch.resolveMt5BridgeTargetForBroker(brokerNs, null);
            if (matched?.base) return matched;
        }
        const api = root.MT5API;
        if (!api) return null;
        const ep = api.getActiveEndpoint?.() || (Array.isArray(api.endpoints) ? api.endpoints.find((e) => e?.url) : null);
        const base = String(ep?.url || api.baseUrl || '').replace(/\/+$/, '');
        const key = String(ep?.apiKey || api.apiKey || '').trim();
        if (!base || !key) return null;
        return { base, headers: { 'Authorization': `Bearer ${key}`, 'X-Bridge-Key': key, 'Content-Type': 'application/json' }, accountId: '' };
    }

    async function fetchJsonTimeout(url, opts, timeoutMs) {
        const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
        try {
            const resp = await fetch(url, { ...opts, signal: ctrl ? ctrl.signal : undefined });
            if (!resp || !resp.ok) {
                let detail = `HTTP ${resp?.status || 0}`;
                try { const j = await resp.json(); if (j?.detail || j?.error) detail = String(j.detail || j.error); } catch (_) {}
                return { ok: false, status: resp?.status || 0, error: detail };
            }
            return { ok: true, data: await resp.json() };
        } catch (err) {
            return { ok: false, error: err?.name === 'AbortError' ? 'Timed out' : String(err?.message || err) };
        } finally {
            if (timer) clearTimeout(timer);
        }
    }

    async function fetchHfStatus(force = false) {
        if (!force && _memStatus && (Date.now() - _memStatusAt) < STATUS_TTL_MS) return _memStatus;
        const t = resolveBridgeTarget();
        if (!t) return null;
        const r = await fetchJsonTimeout(`${t.base}/api/hf/v3/status`, { method: 'GET', headers: t.headers }, 6000);
        if (r.ok && r.data?.success) { _memStatus = r.data; _memStatusAt = Date.now(); return _memStatus; }
        return _memStatus;
    }

    async function publishToHf({ dryRun = true, server = '', symbol = '', include5s = true, replaceExisting = false } = {}) {
        const t = resolveBridgeTarget(server && String(server).toUpperCase().startsWith('MT5@') ? server : '');
        if (!t) return { ok: false, error: 'MT5 bridge not connected' };
        const cleanSrv = String(server || '').replace(/^MT5@/i, '');
        const body = JSON.stringify({ dry_run: Boolean(dryRun), server: cleanSrv, symbol: String(symbol || ''), include_5s: Boolean(include5s), replace_existing: Boolean(replaceExisting) });
        const r = await fetchJsonTimeout(`${t.base}/api/hf/v3/publish`, { method: 'POST', headers: t.headers, body }, dryRun ? 30000 : 180000);
        if (!r.ok || !r.data?.success) return { ok: false, error: r.data?.error || r.error || 'Publish failed' };
        if (!dryRun) { _memStatusAt = 0; clearVpsStatsCache(); root.TVHfArchiveClient?.clearCache?.(); }
        return { ok: true, data: r.data };
    }

    async function backfill5sToHf({ broker = '', symbol = '', earliestYm = '', maxMonths = 6, dryRun = true, cleanupTkc = true, forceRebuild = false, replaceExisting = false } = {}) {
        const t = resolveBridgeTarget(broker);
        if (!t) return { ok: false, error: 'MT5 worker for this server is not connected' };
        const body = JSON.stringify({
            symbol: String(symbol || ''),
            earliest_ym: String(earliestYm || ''),
            account_id: String(t.accountId || ''),
            max_months: Math.max(1, Math.min(24, Number(maxMonths || 6))),
            dry_run: Boolean(dryRun),
            cleanup_tkc: Boolean(cleanupTkc),
            force_rebuild: Boolean(forceRebuild),
            replace_existing: Boolean(replaceExisting),
        });
        const r = await fetchJsonTimeout(`${t.base}/api/hf/v3/backfill_5s`, { method: 'POST', headers: t.headers, body }, dryRun ? 20000 : 600000);
        if (!r.ok || !r.data?.success) return { ok: false, error: r.data?.error || r.error || '5s backfill failed', data: r.data || null };
        if (!dryRun) { _memStatusAt = 0; clearVpsStatsCache(); root.TVHfArchiveClient?.clearCache?.(); }
        return { ok: true, data: r.data };
    }

    function makeVirtual5sSeries(baseSeries) {
        if (!baseSeries || !String(baseSeries.broker || '').toUpperCase().startsWith('MT5')) return null;
        const brk = String(baseSeries.broker).toUpperCase();
        const sym = String(baseSeries.symbol).toUpperCase();
        return {
            key: `${brk}:${sym}::5S`,
            broker: brk,
            friendlyBroker: baseSeries.friendlyBroker || brk.replace(/^MT5@/i, ''),
            symbol: sym,
            res: '5S',
            tier: 'seconds',
            barCount: 0, totalBars: 0, compressedBytes: 0, totalBytes: 0,
            hasV3: false, virtual: true, partitions: {},
            ranges: [], internalGaps: [], failedSpans: [], callHistory: [],
            policy: 'monthly_2m', policyLabel: 'Monthly (Prev + Active)',
            storage: 'opfs', ttlInfo: { neverExpires: false, label: 'Prev + Active Month' },
        };
    }

    async function pruneUnavailableGhostSeries(items) {
        const list = Array.isArray(items) ? items : [];
        const candidates = list.filter((it) => {
            if (!it || !String(it.broker || '').toUpperCase().startsWith('MT5@')) return false;
            if (_probedGhosts.has(it.key)) return false;
            return Number(it.totalBars ?? it.barCount ?? 0) === 0 && !it.hasV3 && !(Array.isArray(it.ranges) && it.ranges.length);
        });
        if (!candidates.length) return [];
        const removed = [];
        for (const it of candidates) {
            _probedGhosts.add(it.key);
            const target = root.TVPaperHistoryPrefetch?.resolveMt5BridgeTargetForBroker?.(it.broker, null);
            if (!target?.base) continue;
            const url = `${target.base}/api/history/partitions/manifest?symbol=${encodeURIComponent(it.symbol)}&resolution=1&from_ts=0&to_ts=0&account_id=${encodeURIComponent(target.accountId || '')}`;
            const r = await fetchJsonTimeout(url, { method: 'GET', headers: target.headers }, 7000);
            if (r.ok && (r.data?.exists === false || r.data?.error_code === 'SYMBOL_NOT_FOUND')) {
                root.TVMt5BarCache?.markUnavailable?.(it.broker, it.symbol);
                await root.TVCacheHub?.deleteSeries?.(it.broker, it.symbol, it.res).catch(() => {});
                removed.push(`${it.symbol} (${it.friendlyBroker || it.broker})`);
            }
        }
        return removed;
    }

    function renderToolbarHtml(status, pendingDryRun) {
        if (!resolveBridgeTarget()) return '';
        const chunks = status ? Number(status.archived_chunks || 0) : null;
        const freeGb = status && Number.isFinite(Number(status.free_disk_gb)) ? Number(status.free_disk_gb) : null;
        const diskLow = freeGb !== null && freeGb < Number(status?.min_free_disk_gb || 25);
        const pillTitle = status
            ? `Cloud Archive (${status.repo_id || 'bnq-ii/tv-archive-mt5'}): ${chunks} sealed file(s) across ${Number(status.archived_symbols || 0)} ticker(s). VPS free disk: ${freeGb} GB.`
            : 'Public Hugging Face cloud archive status';
        const pillTxt = chunks !== null ? `Archive · ${chunks}` : 'Cloud Archive';
        const pushLabel = pendingDryRun && Number(pendingDryRun.uploaded || 0) > 0
            ? `Confirm Upload (${pendingDryRun.uploaded} · ${pendingDryRun.total_mb} MB)`
            : 'Upload All';
        const pushCls = pendingDryRun && Number(pendingDryRun.uploaded || 0) > 0 ? 'cm-btn cm-btn-pri cm-btn-sm' : 'cm-btn cm-btn-sm';
        return `<span class="cm-pill ${diskLow ? 'warn' : 'info'}" title="${esc(pillTitle)}">${esc(pillTxt)}${diskLow ? ` · ${freeGb} GB` : ''}</span>`
            + `<button id="tv-cm-hf-push" type="button" class="${pushCls}" title="Scans all tickers for completed past data ready to upload (dry-run first, then Confirm)">${esc(pushLabel)}</button>`;
    }

    function renderHfLinksCardHtml(sel, cmp, links, isLoading, pendingOne) {
        if (!sel || !String(sel.broker || '').toUpperCase().startsWith('MT5') || !links) return '';
        const pillCls = isLoading ? 'mut' : (cmp?.onHfCount ? 'ok' : (cmp?.hasManifest ? 'info' : 'mut'));
        const pillTxt = isLoading ? 'Checking Cloud…' : (cmp?.summaryText || 'Not checked');
        const detailBits = [];
        if (cmp?.hasManifest && !isLoading) {
            if (cmp.matched) detailBits.push(`${cmp.matched} verified`);
            if (cmp.localOnly) detailBits.push(`${cmp.localOnly} pending upload`);
            if (cmp.hfOnlyParts?.length) detailBits.push(`${cmp.hfOnlyParts.length} cloud-only`);
            if (cmp.shaDiff) detailBits.push(`${cmp.shaDiff} diff`);
        }
        const oneLbl = pendingOne && Number(pendingOne.uploaded || 0) > 0
            ? `Confirm (${pendingOne.uploaded})`
            : (cmp?.localOnly > 0 ? `Upload New (${cmp.localOnly})` : 'Upload New');
        const oneCls = (pendingOne && Number(pendingOne.uploaded || 0) > 0) || cmp?.localOnly > 0 ? 'cm-btn cm-btn-pri cm-btn-sm' : 'cm-btn cm-btn-sm';
        const anom = getCachedAnomalies(sel.broker, sel.symbol);
        const ck = _anomKey(sel.broker, sel.symbol);
        const cachedMan = ck ? (_hfManCache.get(ck) || null) : null;
        const is5s = String(sel.res || '').toUpperCase() === '5S';
        const frb = root.TVCacheFreshRebuild;
        const pr5s = (is5s && frb?.check5sPrerequisite) ? frb.check5sPrerequisite({ hfMan: cachedMan, sel, anomalies: anom }) : null;
        const rbDisabled = Boolean(is5s && pr5s && !pr5s.ready);
        const rbTitle = is5s
            ? (rbDisabled ? `Locked: ${(pr5s.blockers || []).join(' · ')}` : 'Fresh 5s rebuild from Live MT5 ticks (replaces HF & refreshes Browser Cache after confirmation)')
            : 'Fresh Reset: re-download 1D + all 1m years from Live MT5, verify, replace HF & swap Browser Cache (with confirmation)';
        const rbBtn = `<button id="tv-cm-fresh-rebuild" type="button" class="cm-btn cm-btn-sm${rbDisabled ? '' : ' cm-btn-warn'}"${rbDisabled ? ' disabled style="opacity:.52;cursor:not-allowed;"' : ''} title="${esc(rbTitle)}">${is5s ? (rbDisabled ? '5s Rebuild 🔒' : 'Fresh Rebuild 5s') : 'Fresh Rebuild'}</button>`;
        const hardCnt = Number(anom?.hard_count ?? (Number(anom?.open_count || 0) + Number(anom?.issue_count || 0)));
        const extPill = anom
            ? (hardCnt > 0
                ? `<span class="cm-pill ${Number(anom.issue_count || 0) > 0 ? 'err' : 'warn'}" title="Unresolved 1m-vs-1D or External 1D day-presence gap(s)">${hardCnt} gap${hardCnt === 1 ? '' : 's'}</span>`
                : ((anom.ext_verified_through || anom.ext_checked_through)
                    ? `<span class="cm-pill ok" title="Trading-day presence verified via ${esc(anom.ext_provider || 'public feed')} (±28d broker schedule + holiday span classifier, no OHLC comparison)">Ext 1D ✓ thru ${esc(anom.ext_verified_through || anom.ext_checked_through)}</span>`
                    : ''))
            : '';
        return `<div class="cm-hf-bar">
            <div class="cm-hf-left">
                <span class="cm-hf-lbl">Cloud Archive</span>
                <span class="cm-pill ${pillCls}">${esc(pillTxt)}</span>
                ${extPill}
                ${detailBits.length ? `<span class="cm-hf-stat">${esc(detailBits.join(' · '))}</span>` : ''}
            </div>
            <div class="cm-hf-links">
                <a href="${esc(links.repoUrl)}" target="_blank" rel="noopener noreferrer" class="cm-hf-a" title="Open Hugging Face dataset repo">Repo ↗</a>
                <a href="${esc(links.dataDirUrl)}" target="_blank" rel="noopener noreferrer" class="cm-hf-a" title="Browse archived Parquet files for ${esc(links.serverSlug)}/${esc(links.symbolSlug)}">Files ↗</a>
                <a href="${esc(links.manifestUrl)}" target="_blank" rel="noopener noreferrer" class="cm-hf-a" title="Open ticker manifest JSON on HF">JSON ↗</a>
                <button id="tv-cm-ext-1d" type="button" class="cm-btn cm-btn-sm" title="MT5-only delta check: compares daily trading-day presence (never OHLC) against Binance/Yahoo">Ext 1D Check</button>
                ${rbBtn}
                <button id="tv-cm-hf-push-one" type="button" class="${oneCls}" title="Checks only this ticker's contiguous completed past files (dry-run first, then Confirm)">${esc(oneLbl)}</button>
                <button id="tv-cm-hf-verify" type="button" class="cm-btn cm-btn-sm" title="Re-fetch fresh manifest directly from Hugging Face (bypasses 15m cache)">${isLoading ? 'Checking…' : 'Check Cloud'}</button>
            </div>
        </div>`;
    }

    function render5sBackfillRowHtml(defaultYm, dryInfo) {
        const dYm = /^\d{4}-(0[1-9]|1[0-2])$/.test(String(defaultYm || '')) ? defaultYm : `${new Date().getUTCFullYear()}-01`;
        const dryTxt = dryInfo ? ` · Watermark: ${dryInfo.watermark_ym || 'none'}${dryInfo.todo_months?.length ? ` · Next: ${dryInfo.todo_months[0]}..${dryInfo.todo_months[dryInfo.todo_months.length - 1]} (${dryInfo.todo_months.length}m)` : ' · Up to date'}` : '';
        return `<div class="cm-5s-bf">
            <span class="cm-hf-lbl">Archive Older Months</span>
            <input id="tv-cm-5s-from" type="month" class="cm-inp" style="height:24px;width:126px;" value="${esc(dYm)}" title="Earliest month to start contiguous oldest-first 5s archival" />
            <button id="tv-cm-5s-dry" type="button" class="cm-btn cm-btn-sm">Check Queue</button>
            <button id="tv-cm-5s-run" type="button" class="cm-btn cm-btn-sm cm-btn-pri">Run Batch (≤6 mo)</button>
            ${dryTxt ? `<span class="cm-hf-stat">${esc(dryTxt)}</span>` : ''}
        </div>`;
    }

    function renderSkipHfToggleHtml(skipHf) {
        return `<label class="cm-skip-hf" title="Bypass Hugging Face CDN and force direct download from Live MT5"><input type="checkbox" data-cm-skip-hf${skipHf ? ' checked' : ''} /> Bypass Cloud (MT5 only)</label>`;
    }

    function formatDryRunSummary(d) {
        const up = Number(d?.uploaded || 0);
        const sk = Number(d?.skipped || 0);
        const reasons = d?.skipped_reasons && typeof d.skipped_reasons === 'object'
            ? Object.entries(d.skipped_reasons).map(([k, v]) => `${k}: ${v}`).join(', ')
            : '';
        if (up <= 0) return `Nothing eligible to push to HF (${sk} skipped${reasons ? ` — ${reasons}` : ''}).`;
        return `Ready to push ${up} contiguous verified chunk(s) (${d.total_mb || 0} MB) in 1 atomic commit. Click Confirm to upload.`;
    }

    function bindExtraControls(modal, { selected, state, runBusy, fetchRangeForSeries, nowSec, onRefreshHf }) {
        if (!selected) return;
        modal.querySelector('#tv-cm-hf-push-one')?.addEventListener('click', () => {
            const pend = state.hfDryOne && state.hfDryOneKey === selected.key && Number(state.hfDryOne.uploaded || 0) > 0;
            if (!pend) {
                runBusy(`Checking ${selected.symbol} contiguous past data for HF…`, async () => {
                    const out = await publishToHf({ dryRun: true, server: selected.broker, symbol: selected.symbol, include5s: true });
                    if (!out.ok) return { ok: false, error: out.error };
                    state.hfDryOne = Number(out.data?.uploaded || 0) > 0 ? out.data : null;
                    state.hfDryOneKey = state.hfDryOne ? selected.key : '';
                    return { ok: true, warn: Boolean(state.hfDryOne), msg: formatDryRunSummary(out.data) };
                });
            } else {
                state.hfDryOne = null; state.hfDryOneKey = '';
                runBusy(`Pushing ${selected.symbol} earliest-to-now to Hugging Face…`, async () => {
                    const out = await publishToHf({ dryRun: false, server: selected.broker, symbol: selected.symbol, include5s: true });
                    if (!out.ok) return { ok: false, error: out.error };
                    await onRefreshHf?.();
                    const sha = String(out.data?.commit_sha || '').slice(0, 8);
                    return { ok: true, msg: `${selected.symbol}: pushed ${Number(out.data?.uploaded || 0)} chunk(s) (${out.data?.total_mb || 0} MB)${sha ? ` · ${sha}` : ''}` };
                });
            }
        });
        modal.querySelector('#tv-cm-5s-sync-2m')?.addEventListener('click', () => {
            const plan = root.TVPartitionPlan;
            const prevYm = plan?.currentAndPrevYm?.(nowSec * 1000)?.prevYm;
            const b = prevYm ? plan?.partitionBoundsMs?.('5S', prevYm) : null;
            const fSec = b ? Math.floor(b.startMs / 1000) : (nowSec - 62 * 86400);
            runBusy(`Syncing 5s (Prev + Active Month) for ${selected.symbol}…`, ({ signal, onProgress }) => fetchRangeForSeries(selected.broker, selected.symbol, '5S', fSec, nowSec, false, { signal, onProgress }));
        });
        modal.querySelector('#tv-cm-5s-dry')?.addEventListener('click', () => {
            const ym = String(modal.querySelector('#tv-cm-5s-from')?.value || '').trim();
            runBusy(`Checking 5s backfill queue for ${selected.symbol} from ${ym}…`, async () => {
                const out = await backfill5sToHf({ broker: selected.broker, symbol: selected.symbol, earliestYm: ym, maxMonths: 6, dryRun: true });
                if (!out.ok) return { ok: false, error: out.error };
                state.bf5sDry = out.data; state.bf5sYm = ym;
                const todo = out.data?.todo_months || [];
                return { ok: true, msg: todo.length ? `5s queue: ${todo[0]}..${todo[todo.length - 1]} (${todo.length} mo) · Watermark: ${out.data.watermark_ym || 'none'} · Prev protected: ${out.data.prev_ym_protected}` : `All 5s months up to ${out.data.end_ym} already archived on HF.` };
            });
        });
        modal.querySelector('#tv-cm-5s-run')?.addEventListener('click', () => {
            const ym = String(modal.querySelector('#tv-cm-5s-from')?.value || '').trim();
            runBusy(`Backfilling 5s oldest-first for ${selected.symbol} from ${ym} → HF…`, async () => {
                const out = await backfill5sToHf({ broker: selected.broker, symbol: selected.symbol, earliestYm: ym, maxMonths: 6, dryRun: false, cleanupTkc: true });
                if (!out.ok) return { ok: false, error: out.error };
                state.bf5sDry = null; state.bf5sYm = ym;
                await onRefreshHf?.();
                const sm = out.data?.staged_months || [];
                const rm = out.data?.tkc_cleanup?.removed?.length || 0;
                const wm = out.data?.tkc_cleanup?.watermark_ym || 'none';
                const stop = out.data?.stopped_reason ? ` · stopped: ${out.data.stopped_reason}` : '';
                return { ok: !out.data?.stopped_reason, warn: Boolean(out.data?.stopped_reason && sm.length), msg: `5s archived ${sm.length} month(s)${sm.length ? ` (${sm[0]}..${sm[sm.length - 1]})` : ''} · watermark: ${wm} · removed ${rm} .tkc${stop}` };
            });
        });
    }

    function computeFullSyncPlan({ hfMan, local1mParts, dailySib, fallbackStartSec, nowSec = Math.floor(Date.now() / 1000), skipHf = false }) {
        const curYr = new Date(Number(nowSec) * 1000).getUTCFullYear();
        const incMs = Number(hfMan?.inception_ms || 0);
        const dailyStart = Number(dailySib?.serverFirstMs || dailySib?.earliestMs || (dailySib?.spanStartSec ? dailySib.spanStartSec * 1000 : 0));
        const baseStartSec = dailyStart > 0
            ? Math.max(0, Math.floor(dailyStart / 1000) - 86400)
            : (incMs > 0 ? Math.max(0, Math.floor(incMs / 1000) - 86400) : Math.max(0, Number(fallbackStartSec || 0)));
        if (skipHf || !hfMan?.timeframes) {
            return { skipDailyFetch: false, start1mSec: baseStartSec, hfSkippedYears: 0 };
        }
        const hasHfDaily = Boolean(hfMan.timeframes['1D']?.all?.sealed === true);
        const dailyFresh = Boolean(dailySib && Number(dailySib.totalBars ?? dailySib.barCount ?? 0) > 0 && Number(dailySib.spanEndSec || 0) >= (nowSec - 2 * 86400));
        const skipDailyFetch = hasHfDaily && dailyFresh;
        const b1m = hfMan.timeframes['1m'] || {};
        const startYr = dailyStart > 0
            ? new Date(dailyStart).getUTCFullYear()
            : (incMs > 0 ? new Date(incMs).getUTCFullYear() : (baseStartSec > 0 ? new Date(baseStartSec * 1000).getUTCFullYear() : curYr));
        const loc = (local1mParts && typeof local1mParts === 'object') ? local1mParts : {};
        let y = startYr;
        let hfSkippedYears = 0;
        while (y < curYr && b1m[String(y)]?.sealed === true && loc[String(y)]?.state === 'sealed' && Number(loc[String(y)]?.bars || 0) > 0) {
            hfSkippedYears++;
            y++;
        }
        const start1mSec = hfSkippedYears > 0 ? Math.floor(Date.UTC(y, 0, 1) / 1000) : baseStartSec;
        return { skipDailyFetch, start1mSec, hfSkippedYears };
    }

    function buildExtraUiParts({ selected, state, hfMan, hfCompare, hfLinks, vpsStats, vpsLoading, skipHfHtml, fmtBytes, fmtBarsCompact }) {
        const ci = root.TVCacheChunkInspector;
        const frb = root.TVCacheFreshRebuild;
        const ck = _anomKey(selected?.broker, selected?.symbol);
        if (ck && hfMan) {
            _hfManCache.set(ck, hfMan);
            if (_hfManCache.size > 60) _hfManCache.delete(_hfManCache.keys().next().value);
        }
        const rebuildHtml = (selected && frb?.renderPanelHtml) ? frb.renderPanelHtml(selected) : '';
        const tiersHtml = ci?.renderStorageStripHtml ? ci.renderStorageStripHtml({ sel: selected, hfMan, vpsStats, vpsLoading, invOpen: state.drawerRight === 'vps', fmtBytes, fmtBarsCompact }) : '';
        const vpsInvHtml = vpsStats?.success
            ? (root.TVCacheVpsDrawer?.renderVpsDrawerHtml
                ? root.TVCacheVpsDrawer.renderVpsDrawerHtml({ vpsStats, filter: String(state.vpsInvFilter || 'all'), sortBy: String(state.vpsInvSort || 'largest'), query: String(state.vpsInvQuery || ''), fmtBytes })
                : (ci?.renderVpsInventoryHtml ? ci.renderVpsInventoryHtml({ vpsStats, filter: String(state.vpsInvFilter || 'all'), fmtBytes }) : ''))
            : '';
        const anomalies = getCachedAnomalies(selected?.broker, selected?.symbol);
        const hardCnt = Number(anomalies?.hard_count ?? (Number(anomalies?.open_count || 0) + Number(anomalies?.issue_count || 0)));
        const anomMeta = anomalies ? {
            hardCnt,
            openCnt: Number(anomalies.open_count || 0),
            issueCnt: Number(anomalies.issue_count || 0),
            softCnt: Number(anomalies.soft_count || 0),
            accCnt: Number(anomalies.accepted_count || 0),
            cloCnt: Number(anomalies.closure_count || 0),
        } : null;
        const anomHtml = (anomalies && ci?.renderAnomaliesHtml)
            ? ci.renderAnomaliesHtml({
                sel: selected, anomalies, expanded: true, embeddedTab: true,
                filter: String(state.anomFilter || ''),
                closuresOpen: Boolean(state.anomClosuresOpen),
            })
            : '';
        const pid = String(state.inspectedPartId || '');
        const tfDir = String(selected?.res || '').toUpperCase() === '5S' ? '5S' : (String(selected?.res || '').toUpperCase() === 'D' ? '1D' : '1m');
        const hfEntry = (pid && hfMan?.timeframes?.[tfDir]?.[pid]) || null;
        const inspectorHtml = (pid && ci?.renderChunkInspectorHtml)
            ? ci.renderChunkInspectorHtml({ sel: selected, pid, localPart: selected?.partitions?.[pid] || null, hfEntry, hfCmpItem: hfCompare?.byPartId?.[pid] || null, links: hfLinks, vpsStats, fmtBytes, fmtBarsCompact })
            : '';
        const workflow5sHtml = (String(selected?.res || '').toUpperCase() === '5S' && ci?.render5sWorkflowHtml)
            ? ci.render5sWorkflowHtml({ defaultYm: state.bf5sYm, dryInfo: state.bf5sDry, vpsStats, skipHfHtml, hasKeys: Boolean(Object.keys(selected?.partitions || {}).length), fmtBytes, symbol: selected?.symbol || '' })
            : '';
        return { rebuildHtml, tiersHtml, vpsInvHtml, anomHtml, anomMeta, anomalies, inspectorHtml, workflow5sHtml };
    }

    function bindInventoryControls(modal, { selected, state, runBusy, redraw, onRefreshVps }) {
        modal.querySelectorAll('#tv-cm-vps-inv-toggle, [data-cm-vps-inv-toggle]').forEach((b) => { b.addEventListener('click', () => { state.drawerRight = state.drawerRight === 'vps' ? '' : 'vps'; redraw(); }); });
        modal.querySelector('#tv-cm-cloud-menu-btn')?.addEventListener('click', (e) => { e.stopPropagation(); state.cloudMenuOpen = !state.cloudMenuOpen; redraw(); });
        modal.querySelectorAll('[data-cm-inv-flt]').forEach((b) => { b.onclick = () => { state.vpsInvFilter = b.getAttribute('data-cm-inv-flt') || 'all'; redraw(); }; });
        modal.querySelector('#tv-cm-vps-sort')?.addEventListener('change', (e) => { state.vpsInvSort = e.target.value || 'largest'; redraw(); });
        const vpsSearch = modal.querySelector('#tv-cm-vps-search');
        if (vpsSearch) vpsSearch.oninput = () => { const pos = vpsSearch.selectionStart || 0; state.vpsInvQuery = vpsSearch.value; Promise.resolve(redraw()).then(() => { const n = document.getElementById('tv-cm-vps-search'); if (n) { n.focus(); n.setSelectionRange(pos, pos); } }); };
        modal.querySelectorAll('[data-cm-anom-flt]').forEach((b) => { b.onclick = () => { state.anomFilter = b.getAttribute('data-cm-anom-flt') || 'all'; redraw(); }; });
        modal.querySelector('#tv-cm-vps-inv-refresh')?.addEventListener('click', () => {
            if (!selected) return;
            clearVpsStatsCache();
            onRefreshVps?.(true);
        });
        modal.querySelector('#tv-cm-clear-hc')?.addEventListener('click', () => {
            if (!selected) return;
            runBusy(`Clearing derived .hc cache for ${selected.symbol}…`, async () => {
                const out = await cleanupDerivedHcCache(selected.broker, selected.symbol);
                if (!out.ok) return { ok: false, error: out.error };
                await onRefreshVps?.(true);
                const mb = (Number(out.data?.freed_bytes || 0) / 1048576).toFixed(1);
                return { ok: true, msg: `${selected.symbol}: cleared ${Number(out.data?.deleted_files || 0)} derived .hc file(s) (${mb} MB). Raw .hcc untouched.` };
            });
        });
        modal.querySelector('#tv-cm-queue-hcc')?.addEventListener('click', () => {
            if (!selected) return;
            runBusy(`Checking HF guard & queueing old .hcc for ${selected.symbol}…`, async () => {
                const out = await queueSafeHccCleanup(selected.broker, selected.symbol);
                await onRefreshVps?.(true);
                if (!out.ok) return { ok: false, warn: true, error: `Blocked: ${out.error || 'not fully archived on HF'}` };
                const q = out.data?.queued?.length || 0;
                return { ok: true, msg: q ? `Queued ${q} past-year .hcc file(s) (≤ ${out.data.watermark_year}) for safe pre-boot removal. Active ${out.data.protected_year}.hcc kept.` : `Nothing new to queue (≤ ${out.data.watermark_year} already queued/clean).` };
            });
        });
        modal.querySelector('#tv-cm-ext-1d')?.addEventListener('click', () => {
            if (!selected) return;
            runBusy(`Checking ${selected.symbol} 1D date presence (MT5 vs public feed)…`, async () => {
                const out = await verifyDailyExternal(selected.broker, selected.symbol, false);
                if (!out.ok) return { ok: false, error: out.error };
                const d = out.data || {};
                if (d.supported === false) return { ok: true, warn: true, msg: `${selected.symbol}: no free external 1D feed mapped (${d.reason || 'unsupported'}).` };
                const miss = (d.missing_in_mt5 || []).length;
                if (miss > 0) { state.anomFilter = 'actionable'; state.subtab = 'integrity'; }
                return {
                    ok: miss === 0,
                    warn: miss > 0,
                    msg: miss === 0
                        ? `${selected.symbol} 1D verified via ${d.provider} (${d.provider_symbol}): ${d.mt5_days}/${d.ext_days} days (${d.checked_from}..${d.checked_to}) · thru ${d.verified_through || d.checked_to}`
                        : `${selected.symbol} 1D (${d.provider}): ${miss} missing day(s) vs ${d.provider_symbol} (${d.checked_from}..${d.checked_to}) — review below.`,
                };
            });
        });
        modal.querySelector('#tv-cm-anom-toggle')?.addEventListener('click', () => { state.anomOpen = !modal.querySelector('#tv-cm-anom-body'); redraw(); });
        modal.querySelector('#tv-cm-anom-closures-toggle')?.addEventListener('click', () => { state.anomClosuresOpen = !state.anomClosuresOpen; redraw(); });
        modal.querySelectorAll('[data-cm-anom-bulk]').forEach((b) => {
            b.onclick = () => {
                if (!selected) return;
                const scope = b.getAttribute('data-cm-anom-bulk') || 'all_open';
                const lbl = scope === 'weekends_only' ? 'Marking Sat/Sun gaps valid' : 'Marking all open gaps valid';
                const note = scope === 'weekends_only' ? 'Weekend broker closure accepted by user' : 'Accepted in bulk by user';
                runBusy(`${lbl} for ${selected.symbol}…`, async () => {
                    const out = await bulkSetAnomalyStatus(selected.broker, selected.symbol, scope, 'accepted', note);
                    return out.ok ? { ok: true, msg: `Updated ${out.data.updated_count || 0} gap(s) → Valid (${out.data.open_count} open, ${out.data.accepted_count} valid).` } : { ok: false, error: out.error };
                });
            };
        });
        modal.querySelectorAll('[data-cm-anom-bulk-dates]').forEach((b) => {
            b.onclick = () => {
                if (!selected) return;
                const dates = (b.getAttribute('data-cm-anom-bulk-dates') || '').split(',').filter(Boolean);
                const status = b.getAttribute('data-cm-anom-bulk-st') || 'accepted';
                if (!dates.length) return;
                const note = status === 'accepted' ? 'Verified via isolated C:\\MT5_Repair cold download' : 'Confirmed broker gap after fresh C:\\MT5_Repair download';
                runBusy(`${status === 'accepted' ? 'Marking Valid' : 'Flagging Real Issue'} (${dates.length} date(s))…`, async () => {
                    const out = await bulkSetAnomalyStatus(selected.broker, selected.symbol, 'all_open', status, note, dates);
                    return out.ok ? { ok: true, msg: `Updated ${out.data.updated_count || 0} date(s) → ${status === 'accepted' ? 'Valid' : 'Real Issue'} (${out.data.open_count} open left).` } : { ok: false, error: out.error };
                });
            };
        });
        modal.querySelectorAll('[data-cm-repair-all-yrs]').forEach((b) => {
            b.onclick = () => {
                if (!selected) return;
                const years = (b.getAttribute('data-cm-repair-all-yrs') || '').split(',').map((x) => Number(x)).filter((n) => n >= 1970);
                const dates = (b.getAttribute('data-cm-repair-all-dts') || '').split(',').filter(Boolean);
                const target = resolveBridgeTarget(selected.broker);
                const rqUi = root.TVCacheRepairQueueUI;
                if (!target || !rqUi?.enqueue || !years.length) return;
                const dlMethod = rqUi.getDownloadMethod?.() || 'copy_rates_from_pos';
                runBusy(`Queueing cold repair for ${years.length} year(s) (${dates.length} date(s))…`, async () => {
                    const enq = await rqUi.enqueue(target, { symbol: selected.symbol, server: selected.broker, jobType: 'repair_audit', years, dates, downloadMethod: dlMethod });
                    if (!enq.ok) return { ok: false, error: enq.error || 'Enqueue failed' };
                    rqUi.startPolling?.(target, () => redraw(), () => redraw());
                    return { ok: true, msg: `Queued ${years.length} year(s) (${years.join(', ')}) on C:\\MT5_Repair — tracking live above.` };
                });
            };
        });
        modal.querySelectorAll('[data-cm-anom-status]').forEach((b) => {
            b.onclick = () => {
                if (!selected) return;
                const ds = b.getAttribute('data-cm-anom-date') || '', kind = b.getAttribute('data-cm-anom-kind') || '', st = b.getAttribute('data-cm-anom-status') || 'accepted';
                const lblMap = { accepted: 'Marking valid closure', issue: 'Flagging real issue', open: 'Reopening' };
                runBusy(`${lblMap[st] || 'Updating'} ${ds} for ${selected.symbol}…`, async () => {
                    const out = await setAnomalyStatus(selected.broker, selected.symbol, ds, kind, st, st === 'accepted' ? 'Marked valid closure by user' : (st === 'issue' ? 'Confirmed real missing data issue by user' : ''));
                    return out.ok ? { ok: true, msg: `${ds} → ${st === 'accepted' ? 'Valid' : (st === 'issue' ? 'Real Issue' : 'Open')} (${out.data.open_count} open, ${out.data.issue_count || 0} issue, ${out.data.accepted_count} valid).` } : { ok: false, error: out.error };
                });
            };
        });
        modal.querySelectorAll('[data-cm-anom-acc]').forEach((b) => {
            b.onclick = () => {
                if (!selected) return;
                const ds = b.getAttribute('data-cm-anom-acc') || '', kind = b.getAttribute('data-cm-anom-kind') || '';
                runBusy(`Accepting gap ${ds} for ${selected.symbol}…`, async () => {
                    const out = await setAnomalyStatus(selected.broker, selected.symbol, ds, kind, 'accepted', 'Marked valid closure by user');
                    return out.ok ? { ok: true, msg: `Accepted ${ds} (${out.data.open_count} open, ${out.data.accepted_count} valid).` } : { ok: false, error: out.error };
                });
            };
        });
        modal.querySelectorAll('[data-cm-anom-open]').forEach((b) => {
            b.onclick = () => {
                if (!selected) return;
                const ds = b.getAttribute('data-cm-anom-open') || '', kind = b.getAttribute('data-cm-anom-kind') || '';
                runBusy(`Reopening ${ds} for ${selected.symbol}…`, async () => {
                    const out = await setAnomalyStatus(selected.broker, selected.symbol, ds, kind, 'open');
                    return out.ok ? { ok: true, msg: `Reopened ${ds} (${out.data.open_count} open, ${out.data.accepted_count} valid).` } : { ok: false, error: out.error };
                });
            };
        });
        const rbCk = _anomKey(selected?.broker, selected?.symbol);
        root.TVCacheFreshRebuild?.bindControls?.(modal, {
            selected, redraw,
            hfMan: rbCk ? (_hfManCache.get(rbCk) || null) : null,
            anomalies: getCachedAnomalies(selected?.broker, selected?.symbol),
            defaultYm: state.bf5sYm || '',
            repoUrl: 'https://huggingface.co/datasets/bnq-ii/tv-archive-mt5',
            fetchRangeForSeries: globalThis.TVCacheManagerUI?.fetchRangeForSeries,
            onDoneCaches: () => { clearVpsStatsCache(); clearAnomaliesCache(); if (rbCk) _hfManCache.delete(rbCk); _memStatusAt = 0; root.TVHfArchiveClient?.clearCache?.(); onRefreshVps?.(true); },
        });
    }

    const api = {
        resolveBridgeTarget, fetchHfStatus, fetchVpsStorageStats, clearVpsStatsCache, cleanupDerivedHcCache, queueSafeHccCleanup,
        getCachedAnomalies, clearAnomaliesCache, fetchAnomalies, probeAnomaliesIfStale, verifyDailyExternal, setAnomalyStatus, setAnomalyAccepted, bulkSetAnomalyStatus,
        publishToHf, backfill5sToHf,
        makeVirtual5sSeries, pruneUnavailableGhostSeries, renderToolbarHtml,
        renderHfLinksCardHtml, render5sBackfillRowHtml, renderSkipHfToggleHtml,
        formatDryRunSummary, bindExtraControls, bindInventoryControls, computeFullSyncPlan, buildExtraUiParts,
    };
    if (root) root.TVCacheHfControls = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
