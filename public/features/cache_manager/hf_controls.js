/* HF Archive v3 Controls & Status Helper for Saved Data (`window.TVCacheHfControls`).
 * Zero localStorage writes, bounded fetch timeouts, safe 2-step dry-run -> confirm publish.
 * Clears TVHfArchiveClient manifest cache right after publish so newly sealed years show up immediately. */
(function (root) {
    'use strict';

    const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const STATUS_TTL_MS = 60 * 1000;
    let _memStatus = null;
    let _memStatusAt = 0;

    function resolveBridgeTarget() {
        const api = root.MT5API;
        if (!api) return null;
        const ep = api.getActiveEndpoint?.() || (Array.isArray(api.endpoints) ? api.endpoints.find((e) => e?.url) : null);
        const base = String(ep?.url || api.baseUrl || '').replace(/\/+$/, '');
        const key = String(ep?.apiKey || api.apiKey || '').trim();
        if (!base || !key) return null;
        return {
            base,
            headers: {
                'Authorization': `Bearer ${key}`,
                'X-Bridge-Key': key,
                'Content-Type': 'application/json',
            },
        };
    }

    async function fetchJsonTimeout(url, opts, timeoutMs) {
        const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
        try {
            const resp = await fetch(url, { ...opts, signal: ctrl ? ctrl.signal : undefined });
            if (!resp || !resp.ok) return { ok: false, status: resp?.status || 0, error: `HTTP ${resp?.status || 0}` };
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
        if (r.ok && r.data?.success) {
            _memStatus = r.data;
            _memStatusAt = Date.now();
            return _memStatus;
        }
        return _memStatus;
    }

    async function publishToHf({ dryRun = true, server = '', symbol = '', include5s = true } = {}) {
        const t = resolveBridgeTarget();
        if (!t) return { ok: false, error: 'MT5 bridge not connected' };
        const body = JSON.stringify({ dry_run: Boolean(dryRun), server: String(server || ''), symbol: String(symbol || ''), include_5s: Boolean(include5s) });
        const r = await fetchJsonTimeout(`${t.base}/api/hf/v3/publish`, { method: 'POST', headers: t.headers, body }, dryRun ? 30000 : 180000);
        if (!r.ok || !r.data?.success) {
            return { ok: false, error: r.data?.error || r.error || 'Publish failed' };
        }
        if (!dryRun) {
            _memStatusAt = 0;
            root.TVHfArchiveClient?.clearCache?.();
        }
        return { ok: true, data: r.data };
    }

    function renderToolbarHtml(status, pendingDryRun) {
        const hasTarget = Boolean(resolveBridgeTarget());
        if (!hasTarget) return '';
        const chunks = status ? Number(status.archived_chunks || 0) : null;
        const freeGb = status && Number.isFinite(Number(status.free_disk_gb)) ? Number(status.free_disk_gb) : null;
        const diskLow = freeGb !== null && freeGb < Number(status?.min_free_disk_gb || 25);
        const pillTitle = status
            ? `HF archive (${status.repo_id || 'bnq-ii/tv-archive-mt5'}): ${chunks} sealed chunk(s) across ${Number(status.archived_symbols || 0)} ticker(s). Bridge free disk: ${freeGb} GB.`
            : 'Public Hugging Face v3 archive status';
        const pillTxt = chunks !== null ? `HF · ${chunks}` : 'HF Archive';
        const pushLabel = pendingDryRun && Number(pendingDryRun.uploaded || 0) > 0
            ? `Confirm Push (${pendingDryRun.uploaded} · ${pendingDryRun.total_mb} MB)`
            : 'Push to HF';
        const pushCls = pendingDryRun && Number(pendingDryRun.uploaded || 0) > 0 ? 'cm-btn cm-btn-pri cm-btn-sm' : 'cm-btn cm-btn-sm';
        return `<span class="cm-pill ${diskLow ? 'warn' : 'info'}" title="${esc(pillTitle)}">${esc(pillTxt)}${diskLow ? ` · ${freeGb} GB` : ''}</span>`
            + `<button id="tv-cm-hf-push" type="button" class="${pushCls}" title="First checks verified completed past years (dry-run); click again to commit atomically to Hugging Face">${esc(pushLabel)}</button>`;
    }

    function renderSkipHfToggleHtml(skipHf) {
        return `<label class="cm-skip-hf" title="Bypass Hugging Face CDN and download directly from Live MT5"><input type="checkbox" data-cm-skip-hf${skipHf ? ' checked' : ''} /> Skip HF (MT5 only)</label>`;
    }

    function formatDryRunSummary(d) {
        const up = Number(d?.uploaded || 0);
        const sk = Number(d?.skipped || 0);
        const reasons = d?.skipped_reasons && typeof d.skipped_reasons === 'object'
            ? Object.entries(d.skipped_reasons).map(([k, v]) => `${k}: ${v}`).join(', ')
            : '';
        if (up <= 0) return `Nothing new to push to HF (${sk} skipped${reasons ? ` — ${reasons}` : ''}).`;
        return `Ready to push ${up} verified chunk(s) (${d.total_mb || 0} MB) in 1 atomic commit. Click "Confirm Push" to upload.`;
    }

    const api = { resolveBridgeTarget, fetchHfStatus, publishToHf, renderToolbarHtml, renderSkipHfToggleHtml, formatDryRunSummary };
    if (root) root.TVCacheHfControls = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
