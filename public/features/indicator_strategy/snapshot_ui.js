/**
 * Strategy Snapshot UI Helpers (`window.TVStrategySnapshotUI`)
 * ------------------------------------------------------------
 * Zero `<head>` bytes; keeps `paper_strategy_tabs.js` and `cache_manager/ui.js`
 * modular and concise. Provides:
 *   1. `[HL]` / `[TV]` header badge beside Paper account balance/equity.
 *   2. Exact `Modified` reason strip (`Keep Frozen` | `Full Rerun`).
 *   3. Subtle dual-ledger `Δ HL vs TV` strip + live parity pill label.
 *   4. Non-blocking boot delta check against `TVBarCache` (no auto-rerun).
 *   5. Saved Strategy Accounts section inside Cache Manager.
 */
(function (root) {
    'use strict';

    const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
    const REASON_LABELS = {
        code: 'Script code',
        inputs: 'Parameters',
        tp_policy: 'TP/SL or Fee-Cover policy',
        chain_policy: 'Sequential/Overlapping mode',
        fees: 'Fees / Pinned spread',
        broker_spec: 'Broker spec',
        bar_source: 'Data source / anchor',
    };

    function buildParityPill(parity) {
        if (!parity || parity.status === 'pending' || !(parity.overlapChart > 0 || parity.matched > 0 || parity.total > 0)) {
            return { label: 'Compare HL vs TV', tone: '', title: 'Compare TradingView Chart vs Headless internal ledgers side-by-side' };
        }
        const pct = Number(parity.matchPct ?? 0);
        const diffs = Number(parity.chartOnly || 0) + Number(parity.headlessOnly || 0) + Number(parity.priceDiffs || 0);
        if (parity.status === 'match' || (diffs === 0 && pct >= 99.99)) {
            return { label: 'HL=TV 100%', tone: 'ok', title: `Headless & TV Chart match 100% across overlapping window` };
        }
        return { label: `HL vs TV · ${diffs} diff`, tone: 'warn', title: `${pct}% match (${diffs} difference${diffs === 1 ? '' : 's'}) — click to inspect` };
    }

    function renderModifiedStripHtml(meta) {
        if (!meta || meta.syncState !== 'modified') return '';
        const rawNote = String(meta.syncNote || '');
        const m = /\(([^)]+)\)/.exec(rawNote);
        const parts = m ? m[1].split(',').map((s) => s.trim()).filter(Boolean) : [];
        const nice = parts.map((k) => REASON_LABELS[k] || k).join(' · ') || 'Code or settings changed';
        return `<div class="tvsp-mod-strip" role="status">
            <span><b>Modified:</b> ${esc(nice)} — saved history is frozen until you rerun.</span>
            <span style="display:inline-flex;gap:5px;flex-shrink:0;">
                <button type="button" class="tvsp-btn sm" data-mod-act="freeze">Keep Frozen</button>
                <button type="button" class="tvsp-btn sm primary" data-mod-act="rerun">↻ Full Rerun</button>
            </span>
        </div>`;
    }

    function renderLedgerDeltaHtml(hlMeta, tvMeta, parity, curSym = '$') {
        if (!hlMeta && !tvMeta) return '';
        const parts = [];
        const hlEq = Number(hlMeta?.summary?.endingEquity);
        const tvEq = Number(tvMeta?.summary?.endingEquity);
        if (hlMeta && tvMeta && Number.isFinite(hlEq) && Number.isFinite(tvEq)) {
            const d = hlEq - tvEq;
            parts.push(`Δ HL − TV Equity: <b>${d >= 0 ? '+' : '−'}${curSym}${Math.abs(d).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</b>`);
        }
        if (parity && parity.status && parity.status !== 'pending') {
            const pill = buildParityPill(parity);
            parts.push(`Parity: <b style="color:${pill.tone === 'ok' ? 'var(--sp-ok)' : 'var(--sp-warn)'};">${esc(pill.label)}</b>`);
        }
        const newBars = Number(hlMeta?.newBarsHint || 0);
        if (newBars > 0) parts.push(`<b style="color:var(--sp-acc);">+${newBars.toLocaleString()} new bar${newBars === 1 ? '' : 's'} available</b> in cache`);
        if (!parts.length) return '';
        return `<div class="tvsp-ldelta">${parts.join(' &nbsp;·&nbsp; ')}</div>`;
    }

    function syncHeaderLedgerPill(slot, stratName, activeSource = 'headless') {
        if (typeof document === 'undefined' || !slot) return false;
        const hdr = slot.querySelector('.tv-bp-hdr-bar .tv-bp-toolbar') || slot.querySelector('.tv-bp-hdr-bar') || null;
        let el = slot.querySelector('#tv-pst-ledger-hdr-pill');
        if (!stratName || !hdr) { if (el) el.remove(); return false; }
        const isTv = activeSource === 'tv_chart';
        if (!el) {
            el = document.createElement('span');
            el.id = 'tv-pst-ledger-hdr-pill';
            hdr.insertBefore(el, hdr.firstChild);
        }
        const txt = isTv ? 'TV Ledger' : 'HL Ledger';
        el.textContent = txt;
        el.title = isTv ? 'Showing TV Chart internal ledger (Positions, History, Chains, P&L)' : 'Showing Headless internal ledger (Positions, History, Chains, P&L)';
        el.style.cssText = isTv
            ? 'display:inline-flex;align-items:center;height:20px;padding:0 7px;border-radius:999px;font-size:10px;font-weight:800;letter-spacing:.03em;white-space:nowrap;flex-shrink:0;background:rgba(5,150,105,0.14);color:#047857;border:1px solid rgba(5,150,105,0.34);'
            : 'display:inline-flex;align-items:center;height:20px;padding:0 7px;border-radius:999px;font-size:10px;font-weight:800;letter-spacing:.03em;white-space:nowrap;flex-shrink:0;background:rgba(37,99,235,0.14);color:#1d4ed8;border:1px solid rgba(37,99,235,0.34);';
        return true;
    }

    async function checkSilentCacheDelta(accountId) {
        const st = root.TVStrategySnapshotStore;
        const rc = root.TVStrategyRunCache;
        const sy = root.TVStrategySnapshotSync;
        if (!st || !rc?.getQuickCacheSig || !root.TVBarCache || !sy) return 0;
        const meta = st.getMetaSync?.(accountId, 'headless');
        if (!meta || meta.syncState === 'modified' || meta.syncState === 'deep_warmup') return 0;
        const lastBarMs = Number(meta.barSource?.lastBarMs || 0);
        if (!(lastBarMs > 0)) return 0;
        try {
            const qSig = await rc.getQuickCacheSig(root.TVBarCache, meta.symbol, meta.res, meta.broker);
            if (!qSig || !(qSig.endMs > lastBarMs)) return 0;
            const barMs = sy.resToMs(meta.res);
            const approx = Math.max(1, Math.floor((qSig.endMs - lastBarMs) / Math.max(1000, barMs)));
            st.updateMetaStatus(accountId, { newBarsHint: approx }, 'headless');
            root.dispatchEvent?.(new CustomEvent('tv_snapshot_meta_updated', { detail: { accountId, newBarsHint: approx } }));
            return approx;
        } catch (_) { return 0; }
    }

    function renderSavedAccountsStorageHtml() {
        const st = root.TVStrategySnapshotStore;
        const groups = st?.listAccountsSync ? st.listAccountsSync() : [];
        const total = st?.formatBytes ? st.formatBytes(st.getTotalSizeBytes?.() || 0) : '0 B';
        const fmt = (b) => st?.formatBytes ? st.formatBytes(b || 0) : '0 B';
        const fmtDt = (ms) => (ms > 0 ? new Date(ms).toISOString().slice(0, 10) : '—');
        const rows = groups.length ? groups.map((g) => {
            const srv = st?.shortBrokerDisplay ? st.shortBrokerDisplay(g.broker || g.hl?.broker || g.tv?.broker || '') : '';
            const hlTxt = g.hl ? `${fmt(g.hl.sizeBytes)} (${Number(g.hl.signalCount || 0).toLocaleString()})` : '—';
            const tvTxt = g.tv ? `${fmt(g.tv.sizeBytes)} (${Number(g.tv.signalCount || 0).toLocaleString()})` : '—';
            return `<tr data-snap-acc="${esc(g.accountId)}">
                <td><b>${esc(g.strategyName || 'Strategy')}</b><div style="font-size:10px;color:var(--fr-mut);">${esc([g.symbol, g.res, srv].filter(Boolean).join(' · '))}</div></td>
                <td style="white-space:nowrap;">${esc(hlTxt)}</td>
                <td style="white-space:nowrap;">${esc(tvTxt)}</td>
                <td style="white-space:nowrap;">${esc(fmtDt(g.updatedAt))}</td>
                <td style="white-space:nowrap;text-align:right;">
                    ${g.hl ? `<button type="button" class="fr-btn-sm" data-snap-act="clear-hl" data-snap-id="${esc(g.accountId)}">Clear HL</button> ` : ''}
                    ${g.tv ? `<button type="button" class="fr-btn-sm" data-snap-act="clear-tv" data-snap-id="${esc(g.accountId)}">Clear TV</button> ` : ''}
                    <button type="button" class="fr-btn-sm" style="color:var(--fr-err);" data-snap-act="del" data-snap-id="${esc(g.accountId)}">Del</button>
                </td>
            </tr>`;
        }).join('') : `<tr><td colspan="5" style="padding:12px;text-align:center;color:var(--fr-mut);">No saved Strategy Accounts yet.</td></tr>`;
        return `<div style="margin-top:12px;border:1px solid var(--fr-bd);border-radius:8px;overflow:hidden;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 10px;background:var(--fr-sub,rgba(148,163,184,0.08));border-bottom:1px solid var(--fr-bd);">
                <span style="font-weight:700;font-size:11.5px;">Saved Strategy Accounts (HL + TV) · ${esc(total)}</span>
                <span style="font-size:10.5px;color:var(--fr-mut);">Kept safe when flushing bar cache</span>
            </div>
            <table class="tv-cm-t"><thead><tr><th>Strategy Account</th><th>HL Ledger</th><th>TV Ledger</th><th>Updated</th><th style="text-align:right;">Actions</th></tr></thead><tbody>${rows}</tbody></table>
        </div>`;
    }

    function bindSavedAccountsStorage(container, onRedraw) {
        if (!container || typeof container.querySelectorAll !== 'function') return;
        container.querySelectorAll('[data-snap-act]').forEach((btn) => {
            btn.onclick = async (e) => {
                e.stopPropagation();
                const act = btn.getAttribute('data-snap-act');
                const aid = btn.getAttribute('data-snap-id');
                if (!aid) return;
                if (act === 'clear-hl') await root.TVStrategySnapshotManager?.deleteLedger?.(aid, 'headless');
                else if (act === 'clear-tv') await root.TVStrategySnapshotManager?.deleteLedger?.(aid, 'tv_chart');
                else if (act === 'del') await root.TVStrategySnapshotManager?.deleteStrategyAccount?.(aid);
                if (typeof onRedraw === 'function') onRedraw();
            };
        });
    }

    const api = {
        REASON_LABELS,
        buildParityPill,
        renderModifiedStripHtml,
        renderLedgerDeltaHtml,
        syncHeaderLedgerPill,
        checkSilentCacheDelta,
        renderSavedAccountsStorageHtml,
        bindSavedAccountsStorage,
    };
    if (root) root.TVStrategySnapshotUI = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
