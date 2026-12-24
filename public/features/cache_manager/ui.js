/**
 * Saved Data & Gap Manager UI (`features/cache_manager/ui.js`)
 * ---------------------------------------------------------------------------
 * Clean, calm Master-Detail manager over unified v2/v3 bar storage:
 *   - Compact summary bar + Auto-Heal toggle + overflow menu (`⋯`)
 *   - Left pane: Spacious ticker list with clean filters & search
 *   - Right pane: Selected ticker Inspector (`Overview` | `Partitions` | `Activity`)
 */
(function (global) {
    'use strict';

    const STATE = { selectedKey: '', filter: 'all', subtab: 'overview', search: '', busyMsg: '', confirmAll: 0, confirmDelKey: '', menuOpen: false, snapsOpen: false };
    const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const canonRes = (res) => { const s = String(res || '1').trim().toUpperCase(); return s === '1D' ? 'D' : s; };

    function resToBaseTF(res) {
        const r = canonRes(res);
        if (r === '1S' || r.endsWith('T')) return r;
        if (r.endsWith('S')) return '5S';
        if (r === 'D' || r.endsWith('D') || r.endsWith('W') || r.endsWith('M')) return 'D';
        return /^\d+$/.test(r) ? '1' : r;
    }

    function isBaseTF(res) {
        const r = canonRes(res);
        return r === '1' || r === 'D' || r === '5S' || r === '1S' || r.endsWith('T');
    }

    function fmtRes(res) {
        const r = canonRes(res);
        if (r === 'D') return '1D';
        if (r === '5S') return '5s';
        if (r === '1S') return '1s';
        if (r.endsWith('T')) return 'Ticks';
        if (r.endsWith('W') || r.endsWith('M')) return r;
        const m = Number(r);
        return (Number.isFinite(m) && m > 0) ? (m >= 60 && m % 60 === 0 ? `${m / 60}h` : `${m}m`) : r;
    }

    function fmtTfName(res) {
        const r = canonRes(res);
        if (r === '1') return '1m Intraday';
        if (r === 'D') return 'Daily';
        if (r === '5S') return '5s Seconds';
        if (r === '1S') return '1s Seconds';
        if (r.endsWith('T')) return 'Tick Data';
        return `${fmtRes(res)} (Legacy)`;
    }

    function fmtIst(sec, withTime = false) {
        if (!sec || !Number.isFinite(Number(sec))) return '—';
        try {
            const opts = withTime
                ? { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }
                : { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: '2-digit' };
            return new Date(Number(sec) * 1000).toLocaleString('en-IN', opts);
        } catch (_) { return new Date(Number(sec) * 1000).toISOString().slice(0, withTime ? 16 : 10); }
    }

    function fmtDur(sec) {
        const s = Math.max(0, Math.round(Number(sec || 0)));
        if (s >= 86400 * 365) return `${(s / (86400 * 365)).toFixed(1)}y`;
        if (s >= 86400) return `${Math.round(s / 86400)}d`;
        if (s >= 3600) return `${Math.round(s / 3600)}h`;
        return `${Math.max(1, Math.round(s / 60))}m`;
    }

    function fmtBarsCompact(n) {
        const v = Number(n || 0);
        if (v >= 1000000) return `${(v / 1000000).toFixed(v >= 10000000 ? 1 : 2).replace(/\.?0+$/, '')}M`;
        if (v >= 1000) return `${(v / 1000).toFixed(v >= 100000 ? 0 : 1).replace(/\.0$/, '')}K`;
        return String(Math.round(v));
    }

    function fmtBytes(b) {
        const n = Number(b || 0);
        if (n >= 1048576) return `${(n / 1048576).toFixed(n >= 104857600 ? 0 : 1)} MB`;
        return n >= 1024 ? `${(n / 1024).toFixed(0)} KB` : `${n} B`;
    }

    function getCurrentChartTarget() {
        try {
            const ch = global.tvWidget && typeof global.tvWidget.activeChart === 'function' ? global.tvWidget.activeChart() : null;
            if (!ch) return { fullSymbol: '', bareSymbol: '', broker: '', chartRes: '', baseRes: '' };
            const ext = typeof ch.symbolExt === 'function' ? ch.symbolExt() : null;
            const rawSym = String((ext && (ext.full_name || ext.symbol || ext.ticker)) || (typeof ch.symbol === 'function' ? ch.symbol() : '') || '').toUpperCase().trim();
            const exch = String((ext && ext.exchange) || (rawSym.includes(':') ? rawSym.split(':')[0] : '')).toUpperCase().trim();
            const bareSymbol = rawSym.includes(':') ? rawSym.split(':').pop() : rawSym;
            const fullSymbol = exch && !rawSym.includes(':') ? `${exch}:${bareSymbol}` : rawSym;
            const broker = /^(NSE|BSE|MCX)$/.test(exch) ? 'FYERS' : (exch.includes('MT5') ? 'MT5' : '');
            const chartRes = canonRes(typeof ch.resolution === 'function' ? ch.resolution() : '');
            return { fullSymbol, bareSymbol, broker, chartRes, baseRes: chartRes ? resToBaseTF(chartRes) : '' };
        } catch (_) { return { fullSymbol: '', bareSymbol: '', broker: '', chartRes: '', baseRes: '' }; }
    }

    function matchSeriesForChart(items, target) {
        if (!Array.isArray(items) || !items.length || (!target?.fullSymbol && !target?.bareSymbol)) return null;
        const cands = items.filter((it) => {
            const s = String(it?.symbol || '').toUpperCase().trim();
            return (target.fullSymbol && s === target.fullSymbol) || (target.bareSymbol && (s === target.bareSymbol || s.endsWith(`:${target.bareSymbol}`)));
        });
        if (!cands.length) return null;
        return cands.find((c) => target.baseRes && canonRes(c.res) === target.baseRes)
            || cands.find((c) => target.chartRes && canonRes(c.res) === target.chartRes)
            || cands.find((c) => isBaseTF(c.res))
            || cands[0];
    }

    function findMt5AccId(broker) {
        const list = Array.isArray(global.MT5API?.accounts) ? global.MT5API.accounts : [];
        const raw = String(broker || '').toUpperCase().trim();
        if (!raw.startsWith('MT5')) return null;
        if (global.TVRangeCacheMath?.findMt5AccountIdForBroker) return global.TVRangeCacheMath.findMt5AccountIdForBroker(list, raw);
        const want = raw.startsWith('MT5@') ? raw.slice(4).replace(/[^A-Z0-9]+/g, '') : '';
        if (!want) return list[0]?.id || null;
        const hits = list.filter((a) => a?.id && String(a.server || a.broker || '').toUpperCase().replace(/[^A-Z0-9]+/g, '') === want);
        return (hits.find((a) => a.connected !== false) || hits[0])?.id || null;
    }

    async function fillSeriesGaps(broker, symbol, res) {
        if (global.TVCacheHub?.fillGaps) {
            const out = await global.TVCacheHub.fillGaps(broker, symbol, res, { manual: true });
            return { gapsFound: out?.total || 0, gapsFilled: out?.filled || 0, error: out?.error || '' };
        }
        const bc = global.TVBarCache;
        if (!bc) return { gapsFound: 0, gapsFilled: 0 };
        const rep = bc.getSeriesReport ? bc.getSeriesReport(await bc.getMeta(broker, symbol, res)) : null;
        const raw = [...(rep?.internalGaps || []), ...(rep?.failedSpans || [])].filter((g) => g && g.to > g.from).sort((a, b) => a.from - b.from);
        const todos = [];
        for (const g of raw) {
            const prev = todos[todos.length - 1];
            if (prev && g.from <= prev.to) prev.to = Math.max(prev.to, g.to);
            else todos.push({ from: g.from, to: g.to });
        }
        const isMt5 = String(broker || '').toUpperCase().startsWith('MT5');
        const mt5AccId = isMt5 ? findMt5AccId(broker) : null;
        if (isMt5 && String(broker || '').includes('@') && !mt5AccId) return { gapsFound: todos.length, gapsFilled: 0, error: `MT5 account for ${broker} is not connected` };
        let filled = 0;
        for (const g of todos.reverse()) {
            if (isMt5) {
                if (!global.MT5API?.fetchBars) return { gapsFound: todos.length, gapsFilled: filled, error: 'MT5 API not connected' };
                const bars = await global.MT5API.fetchBars(symbol, res, g.from, g.to, 50000, mt5AccId, { noCacheFallback: true });
                if (Array.isArray(bars)) filled++;
            } else if (global.FyersAPI?.getDeepHistory) {
                const r = await global.FyersAPI.getDeepHistory(symbol, res, g.from, g.to, 'gap_fill');
                if (!r?.hadError) filled++;
            }
        }
        return { gapsFound: todos.length, gapsFilled: filled };
    }

    async function fetchRangeForSeries(broker, symbol, res, fromSec, toSec, forceRefresh = false) {
        const bc = global.TVBarCache;
        if (!bc || !(toSec > fromSec)) return { ok: false, error: 'Invalid date range' };
        const rawBrk = String(broker || '').toUpperCase().trim();
        const isMt5 = rawBrk.startsWith('MT5');
        const mt5AccId = isMt5 ? findMt5AccId(rawBrk) : null;
        if (isMt5 && rawBrk.includes('@') && !mt5AccId) return { ok: false, error: `MT5 account for ${rawBrk} is not connected` };
        if (isMt5) {
            if (!global.MT5API?.fetchBars) return { ok: false, error: 'MT5 API not connected' };
            const bars = await global.MT5API.fetchBars(symbol, res, fromSec, toSec, 50000, mt5AccId, {
                noCacheFallback: Boolean(forceRefresh),
                bypassCacheRead: Boolean(forceRefresh),
                noGapSplit: Boolean(forceRefresh),
            });
            const ok = Array.isArray(bars);
            if (ok && bars.length > 0 && global.TVPartitionStore?.getManifest && global.TVPartitionStore?.saveBars) {
                const key = bc.makeSeriesKey ? bc.makeSeriesKey(rawBrk, symbol, res) : `${rawBrk}:${symbol}::${res}`;
                const hasMan = await global.TVPartitionStore.getManifest(key).catch(() => null);
                if (hasMan) global.TVPartitionStore.saveBars(rawBrk, symbol, res, bars, { complete: true }).catch(() => {});
            }
            return { ok, barsCount: ok ? bars.length : 0, error: ok ? '' : 'MT5 returned no response' };
        }
        if (global.FyersAPI?.getDeepHistory) {
            const r = await global.FyersAPI.getDeepHistory(symbol, res, fromSec, toSec, forceRefresh ? 'force_refresh' : 'manual');
            return { ok: !r?.hadError, barsCount: r?.data?.length || 0, error: r?.hadError ? String(r.error || 'FYERS error') : '' };
        }
        return { ok: false, error: 'Data provider unavailable' };
    }

    async function purgeLegacyNonBaseSeries(bc, items) {
        const targets = (items || []).filter((x) => !isBaseTF(x.res));
        for (const t of targets) await bc.deleteSeries(t.broker, t.symbol, t.res);
        return targets.length;
    }

    function friendlyBrk(it) {
        return it.friendlyBroker || (global.TVCacheHub?.friendlyBrokerName ? global.TVCacheHub.friendlyBrokerName(it.broker) : String(it.broker || '').replace(/^MT5@/i, ''));
    }

    function parseCacheKey(k, list = []) {
        const keyStr = String(k || '').trim();
        const hit = Array.isArray(list) ? list.find((x) => x && x.key === keyStr) : null;
        if (hit) return { broker: hit.broker, symbol: hit.symbol, res: hit.res };
        const sep = keyStr.lastIndexOf('::');
        const head = sep >= 0 ? keyStr.slice(0, sep) : keyStr;
        const res = sep >= 0 ? keyStr.slice(sep + 2) : '1';
        const col = head.indexOf(':');
        return col >= 0 ? { broker: head.slice(0, col), symbol: head.slice(col + 1), res } : { broker: 'FYERS', symbol: head, res };
    }

    async function render(modal, fr, ctx) {
        const bc = global.TVBarCache, hub = global.TVCacheHub;
        const items = hub?.listUnifiedSeries ? await hub.listUnifiedSeries() : (bc ? await bc.listAllCaches() : []);
        const target = getCurrentChartTarget();
        const chartMatch = matchSeriesForChart(items, target);
        if (!STATE.selectedKey || !items.some((x) => x.key === STATE.selectedKey)) {
            STATE.selectedKey = chartMatch ? chartMatch.key : (items[0]?.key || '');
        }
        const selected = items.find((x) => x.key === STATE.selectedKey) || null;
        const totalBytes = items.reduce((s, x) => s + Number(x.totalBytes ?? x.compressedBytes ?? 0), 0);
        const gapSeries = items.filter((x) => (x.internalGaps?.length || 0) || (x.failedSpans?.length || 0));
        const legacySeries = items.filter((x) => !isBaseTF(x.res));
        const q = STATE.search.trim().toLowerCase();
        const filtered = items.filter((x) => {
            if (STATE.filter === 'issues' && !(x.internalGaps?.length || 0) && !(x.failedSpans?.length || 0)) return false;
            if (STATE.filter === 'legacy' && isBaseTF(x.res)) return false;
            if (STATE.filter === 'fyers' && !String(x.broker || '').toUpperCase().startsWith('FYERS')) return false;
            if (STATE.filter === 'mt5' && !String(x.broker || '').toUpperCase().startsWith('MT5')) return false;
            if (STATE.filter === 'current' && target.bareSymbol && !(x.symbol === target.fullSymbol || x.symbol === target.bareSymbol || x.symbol.endsWith(`:${target.bareSymbol}`))) return false;
            return !q || `${x.symbol} ${friendlyBrk(x)} ${x.broker} ${fmtRes(x.res)}`.toLowerCase().includes(q);
        });

        const css = global.TVCacheManagerStyles?.CSS_TEXT || '';
        const ahOn = global.TVGapAutoHeal?.isAutoHealEnabled ? global.TVGapAutoHeal.isAutoHealEnabled() : true;
        const hdHtml = ctx.embedded ? '' : `<div class="fr-hd"><span>Saved Data &amp; Gaps</span><div style="display:flex;gap:6px;"><button id="tv-fr-btn-size-mode" type="button" class="fr-btn-sm">${ctx.sizeBtnLabel}</button><button id="tv-fr-btn-close-inspector" type="button" class="fr-btn-sm">Close</button></div></div>${ctx.crashHtml || ''}${ctx.tabsRibbonHtml}`;
        const listHtml = filtered.length ? filtered.map((it) => {
            const todos = (it.internalGaps?.length || 0) + (it.failedSpans?.length || 0);
            const unused = !isBaseTF(it.res);
            const hCls = todos ? 'warn' : (unused ? 'mut' : 'ok');
            const hTxt = todos ? `${todos} gap${todos === 1 ? '' : 's'}` : (unused ? 'Unused' : 'Healthy');
            const spanTxt = it.spanStartSec && it.spanEndSec ? `${new Date(it.spanStartSec * 1000).getUTCFullYear()}–${new Date(it.spanEndSec * 1000).getUTCFullYear()} · ${fmtDur(it.spanEndSec - it.spanStartSec)}` : 'Empty';
            const sizeTxt = fmtBytes(it.totalBytes ?? it.compressedBytes);
            return `<div class="cm-item${it.key === STATE.selectedKey ? ' active' : ''}" data-cm-select="${esc(it.key)}">
                <div class="cm-item-row">
                    <div style="display:flex;align-items:center;gap:6px;min-width:0;"><span class="cm-item-sym">${esc(it.symbol)}</span><span class="cm-item-tf${unused ? ' unused' : ''}">${esc(fmtRes(it.res))}</span></div>
                    <span class="cm-item-size">${esc(sizeTxt)}</span>
                </div>
                <div class="cm-item-row">
                    <span class="cm-item-sub">${esc(friendlyBrk(it))} · ${esc(spanTxt)}</span>
                    <span class="cm-hdot ${hCls}"><i></i>${esc(hTxt)}</span>
                </div>
                ${(it.key === STATE.selectedKey || todos > 0) ? `<div class="cm-mbar${todos ? ' warn' : ''}"><span style="width:100%;"></span></div>` : ''}
            </div>`;
        }).join('') : `<div style="padding:26px 12px;text-align:center;color:var(--fr-mut);font-size:11.5px;">No saved tickers match.</div>`;

        const filters = [['all', `All (${items.length})`], ...(target.bareSymbol ? [['current', 'This Chart']] : []), ['mt5', 'MT5'], ['fyers', 'FYERS'], ...(gapSeries.length ? [['issues', `Issues (${gapSeries.length})`]] : []), ...(legacySeries.length ? [['legacy', `Unused (${legacySeries.length})`]] : [])];
        const snapBytes = global.TVStrategySnapshotStore?.getTotalSizeBytes ? fmtBytes(global.TVStrategySnapshotStore.getTotalSizeBytes()) : '';
        const snapHtml = global.TVStrategySnapshotUI?.renderSavedAccountsStorageHtml ? global.TVStrategySnapshotUI.renderSavedAccountsStorageHtml() : '';
        const detHtml = global.TVCacheDetailView?.renderDetailHtml
            ? global.TVCacheDetailView.renderDetailHtml(selected, STATE.subtab, { fmtIst, fmtDur, fmtBarsCompact, fmtBytes, fmtTfName, isBaseTF, confirmDel: Boolean(selected && STATE.confirmDelKey === selected.key) })
            : '';

        modal.innerHTML = `${css}${hdHtml}<div class="cm-app">
            <div class="cm-top">
                <div class="cm-stats">
                    <span class="cm-stat-strong">${items.length} ticker${items.length === 1 ? '' : 's'}</span>
                    <span class="cm-dotsep">·</span>
                    <span class="cm-stat-strong">${esc(fmtBytes(totalBytes))}</span>
                    <span class="cm-dotsep">·</span>
                    <span class="cm-pill ${gapSeries.length ? 'warn' : 'ok'}">${gapSeries.length ? `${gapSeries.length} need repair` : 'All healthy'}</span>
                </div>
                <div class="cm-actions">
                    <button id="tv-cm-ah-toggle" type="button" class="cm-toggle${ahOn ? ' on' : ''}" title="Automatically repair small gaps in the background"><span class="cm-toggle-dot"></span>Auto-Heal ${ahOn ? 'ON' : 'OFF'}</button>
                    ${gapSeries.length ? `<button id="tv-cm-repair-all" type="button" class="cm-btn cm-btn-pri">Repair (${gapSeries.length})</button>` : ''}
                    ${legacySeries.length ? `<button id="tv-cm-clean-legacy" type="button" class="cm-btn cm-btn-warn">Clean ${legacySeries.length} Unused</button>` : ''}
                    <button id="tv-cm-more-btn" type="button" class="cm-btn cm-btn-icon" title="More actions">⋯</button>
                    ${STATE.menuOpen ? `<div class="cm-menu">
                        <button id="tv-cm-refresh" type="button"><span>Refresh list</span><span>↻</span></button>
                        <button id="tv-cm-prune" type="button"><span>Clean expired data</span></button>
                        <button id="tv-cm-clear-all" type="button" class="danger"><span>${STATE.confirmAll ? 'Confirm clear all?' : 'Clear all saved data'}</span></button>
                    </div>` : ''}
                </div>
            </div>
            ${STATE.busyMsg ? `<div class="cm-busy">⏳ ${esc(STATE.busyMsg)}</div>` : ''}
            <div class="cm-split">
                <div class="cm-list-pane">
                    <div class="cm-list-hd">
                        <div class="cm-seg">${filters.map(([k, l]) => `<button type="button" class="${STATE.filter === k ? 'active' : ''}" data-cm-filter="${k}">${esc(l)}</button>`).join('')}</div>
                        <input id="tv-cm-search" type="text" class="cm-search" value="${esc(STATE.search)}" placeholder="Search symbol or broker…" />
                    </div>
                    <div class="cm-list-scroll">${listHtml}</div>
                    ${snapHtml ? `<div class="cm-list-ft"><span style="color:var(--fr-mut);">Strategy accounts protected${snapBytes ? ` · <b>${esc(snapBytes)}</b>` : ''}</span><button id="tv-cm-snaps-btn" type="button" class="cm-btn cm-btn-sm">${STATE.snapsOpen ? 'Hide' : 'Manage'}</button></div>` : ''}
                </div>
                ${detHtml}
            </div>
            ${STATE.snapsOpen && snapHtml ? `<div class="cm-snap-drawer">${snapHtml}</div>` : ''}
        </div>`;

        const redraw = () => render(modal, fr, ctx);
        const runBusy = async (label, fn) => { STATE.menuOpen = false; STATE.busyMsg = label; await redraw(); try { await fn(); } finally { STATE.busyMsg = ''; await redraw(); } };
        const nowSec = Math.floor(Date.now() / 1000);
        modal.querySelectorAll('[data-fr-view]').forEach((b) => { b.onclick = () => ctx.onTabSwitch && ctx.onTabSwitch(b.getAttribute('data-fr-view')); });
        document.getElementById('tv-fr-btn-close-inspector')?.addEventListener('click', () => fr.closeInspectorModal());
        document.getElementById('tv-fr-btn-size-mode')?.addEventListener('click', () => ctx.onCycleSize && ctx.onCycleSize());
        const searchEl = document.getElementById('tv-cm-search');
        if (searchEl) searchEl.oninput = () => { const pos = searchEl.selectionStart || 0; STATE.search = searchEl.value; redraw().then(() => { const n = document.getElementById('tv-cm-search'); if (n) { n.focus(); n.setSelectionRange(pos, pos); } }); };
        modal.querySelectorAll('[data-cm-filter]').forEach((b) => { b.onclick = () => { STATE.filter = b.getAttribute('data-cm-filter') || 'all'; redraw(); }; });
        modal.querySelectorAll('[data-cm-select]').forEach((b) => { b.onclick = () => { STATE.selectedKey = b.getAttribute('data-cm-select') || ''; STATE.confirmDelKey = ''; STATE.menuOpen = false; redraw(); }; });
        modal.querySelectorAll('[data-cm-subtab]').forEach((b) => { b.onclick = () => { STATE.subtab = b.getAttribute('data-cm-subtab') || 'overview'; redraw(); }; });
        document.getElementById('tv-cm-ah-toggle')?.addEventListener('click', () => { global.TVGapAutoHeal?.setAutoHealEnabled?.(!(global.TVGapAutoHeal?.isAutoHealEnabled?.() ?? true)); redraw(); });
        document.getElementById('tv-cm-more-btn')?.addEventListener('click', (e) => { e.stopPropagation(); STATE.menuOpen = !STATE.menuOpen; STATE.confirmAll = 0; redraw(); });
        document.getElementById('tv-cm-snaps-btn')?.addEventListener('click', () => { STATE.snapsOpen = !STATE.snapsOpen; redraw(); });
        document.getElementById('tv-cm-refresh')?.addEventListener('click', () => { STATE.menuOpen = false; STATE.confirmAll = 0; redraw(); });
        document.getElementById('tv-cm-clean-legacy')?.addEventListener('click', () => runBusy(`Removing ${legacySeries.length} unused timeframe(s)…`, () => hub?.cleanLegacyDerived ? hub.cleanLegacyDerived() : purgeLegacyNonBaseSeries(bc, items)));
        document.getElementById('tv-cm-repair-all')?.addEventListener('click', () => runBusy(`Repairing ${gapSeries.length} ticker(s)…`, async () => { for (const g of gapSeries) await fillSeriesGaps(g.broker, g.symbol, g.res); }));
        document.getElementById('tv-cm-prune')?.addEventListener('click', () => runBusy('Cleaning expired data…', () => hub?.pruneExpired ? hub.pruneExpired(Date.now()) : bc.pruneStaleCaches(Date.now())));
        document.getElementById('tv-cm-clear-all')?.addEventListener('click', () => {
            if (!STATE.confirmAll) { STATE.confirmAll = 1; redraw(); return; }
            STATE.confirmAll = 0; STATE.menuOpen = false;
            runBusy('Clearing saved chart data (Strategy accounts kept safe)…', () => hub?.flushAll ? hub.flushAll() : bc.clearAllCaches());
        });
        global.TVStrategySnapshotUI?.bindSavedAccountsStorage?.(modal, redraw);
        if (selected) {
            modal.querySelectorAll('[data-cm-action="fill-gaps"]').forEach((b) => { b.onclick = () => runBusy(`Repairing ${selected.symbol}…`, () => fillSeriesGaps(selected.broker, selected.symbol, selected.res)); });
            document.getElementById('tv-cm-mig-v3')?.addEventListener('click', () => runBusy(`Optimizing ${selected.symbol} (${fmtRes(selected.res)})…`, () => hub.migrateToV3(selected.broker, selected.symbol, selected.res)));
            document.getElementById('tv-cm-reset-cov')?.addEventListener('click', () => runBusy(`Re-checking last 30d gaps for ${selected.symbol}…`, () => bc.resetSeriesCoverage(selected.broker, selected.symbol, selected.res, { fromSec: nowSec - 30 * 86400, toSec: nowSec })));
            document.getElementById('tv-cm-del-sel')?.addEventListener('click', () => {
                if (STATE.confirmDelKey !== selected.key) { STATE.confirmDelKey = selected.key; redraw(); return; }
                STATE.confirmDelKey = '';
                runBusy(`Deleting ${selected.symbol}…`, () => hub?.deleteSeries ? hub.deleteSeries(selected.broker, selected.symbol, selected.res) : bc.deleteSeries(selected.broker, selected.symbol, selected.res));
            });
            const parseDate = (id, eod) => { const v = document.getElementById(id)?.value; const d = v ? Date.parse(`${v}T${eod ? '23:59:59' : '00:00:00'}+05:30`) : NaN; return Number.isFinite(d) ? Math.floor(d / 1000) : 0; };
            const doManual = (force) => {
                const fSec = parseDate('tv-cm-from', false), tSec = Math.min(nowSec, parseDate('tv-cm-to', true) || nowSec);
                if (!(tSec > fSec)) return;
                runBusy(`${force ? 'Re-downloading' : 'Downloading'} ${selected.symbol}…`, async () => {
                    const out = await fetchRangeForSeries(selected.broker, selected.symbol, selected.res, fSec, tSec, force);
                    global.FyersAPI?.showToast?.(out.ok ? `${force ? 'Re-downloaded' : 'Downloaded'} ${Number(out.barsCount || 0).toLocaleString()} bars` : (out.error || 'Download failed'), out.ok ? 'success' : 'warning', 2800);
                });
            };
            document.getElementById('tv-cm-fetch-range')?.addEventListener('click', () => doManual(false));
            document.getElementById('tv-cm-force-range')?.addEventListener('click', () => doManual(true));
            modal.querySelectorAll('[data-cm-preset-days]').forEach((b) => { b.onclick = () => { const days = Number(b.getAttribute('data-cm-preset-days') || 90); runBusy(`Downloading ${days >= 3650 ? 'MAX' : `${days}d`} for ${selected.symbol}…`, () => fetchRangeForSeries(selected.broker, selected.symbol, selected.res, nowSec - days * 86400, nowSec, false)); }; });
            modal.querySelectorAll('[data-cm-part-redl]').forEach((b) => {
                b.onclick = () => {
                    const pid = b.getAttribute('data-cm-part-redl') || '';
                    const bounds = global.TVPartitionPlan?.partitionBoundsMs?.(selected.res, pid);
                    if (!bounds) return;
                    const fSec = Math.floor(bounds.startMs / 1000), tSec = Math.min(nowSec, Math.floor((bounds.endMs - 1) / 1000));
                    if (tSec > fSec) runBusy(`Refreshing ${selected.symbol} (${pid})…`, async () => {
                        const out = await fetchRangeForSeries(selected.broker, selected.symbol, selected.res, fSec, tSec, true);
                        global.FyersAPI?.showToast?.(out.ok ? `Refreshed ${pid}: ${Number(out.barsCount || 0).toLocaleString()} bars` : (out.error || 'Refresh failed'), out.ok ? 'success' : 'warning', 2800);
                    });
                };
            });
        }
    }

    const renderEmbedded = (host) => render(host, global.TVFlightRecorder || { closeInspectorModal: () => {} }, { embedded: true, crashHtml: '', tabsRibbonHtml: '', sizeBtnLabel: '' });
    const open = () => global.DatasetTimingManager?.showModal ? global.DatasetTimingManager.showModal('cache') : global.TVFlightRecorder?.openInspectorModal?.('cache');
    global.TVCacheManagerUI = { render, renderEmbedded, open, parseCacheKey, fillSeriesGaps, fetchRangeForSeries, resToBaseTF, isBaseTF, getCurrentChartTarget, matchSeriesForChart, purgeLegacyNonBaseSeries };
})(typeof window !== 'undefined' ? window : globalThis);
