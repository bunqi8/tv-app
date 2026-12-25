/* Pure Ticker Grouping & Multi-Select Filter Helpers (`window.TVCacheCatalogFilters`).
 * Eliminates duplicate flat rows per ticker across servers/TFs:
 *   - Groups saved datasets by canonical bare symbol (1 row per ticker)
 *   - Supports independent None / All / One / Many multi-select filters across:
 *       Broker (MT5, FYERS), Server (5%ers Real, Deriv Demo, ...), Timeframe (5s, 1m, 1D), Status (Healthy, Issues)
 *   - Zero DOM/localStorage globals so Node unit tests run directly in milliseconds. */
(function (root) {
    'use strict';

    const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const TF_ORDER = ['5S', '1', 'D'];
    const TF_LABEL = { '5S': '5s', '1': '1m', 'D': '1D' };

    function canonBaseTf(res) {
        const raw = String(res || '').trim();
        if (raw === '1M' || /^(1MO|1MN|MN1|MN|MONTH|MONTHLY)$/i.test(raw)) return '';
        if (/^(1\s*m|M1|1)$/i.test(raw)) return '1';
        if (/^(1D|D1|D|DAY|DAILY)$/i.test(raw)) return 'D';
        if (/^(5\s*s|S5)$/i.test(raw)) return '5S';
        return '';
    }

    function brokerGroup(broker) {
        const u = String(broker || '').toUpperCase();
        return u.startsWith('FYERS') ? 'FYERS' : (u.startsWith('MT5') ? 'MT5' : 'OTHER');
    }

    function bareSymbol(sym) {
        const s = String(sym || '').toUpperCase().trim();
        return s.includes(':') ? s.split(':').pop() : s;
    }

    function serverLabel(it) {
        if (it?.friendlyBroker) return String(it.friendlyBroker);
        const u = String(it?.broker || '').toUpperCase();
        if (u.startsWith('FYERS')) return 'Fyers';
        if (u.includes('FIVEPERCENTONLINE')) return u.includes('REAL') ? '5%ers Real' : '5%ers Demo';
        return u.replace(/^MT5@/i, '') || 'Local';
    }

    function hasIssues(it) {
        return ((it?.internalGaps?.length || 0) + (it?.failedSpans?.length || 0)) > 0;
    }

    function extractFilterOptions(items) {
        const brokers = new Set(), servers = new Set(), tfs = new Set();
        for (const it of (Array.isArray(items) ? items : [])) {
            brokers.add(brokerGroup(it.broker));
            servers.add(serverLabel(it));
            const tf = canonBaseTf(it.res);
            if (tf) tfs.add(tf);
        }
        return {
            brokers: ['MT5', 'FYERS', 'OTHER'].filter((b) => brokers.has(b)),
            servers: Array.from(servers).sort(),
            tfs: TF_ORDER.filter((t) => tfs.has(t)),
            statuses: ['healthy', 'issues'],
        };
    }

    function ensureFilterState(cur, opts) {
        const mkSet = (prev, all) => {
            if (prev === null || prev === undefined) return new Set(all);
            const s = prev instanceof Set ? prev : new Set(prev);
            return new Set(Array.from(s).filter((v) => all.includes(v)));
        };
        return {
            brokers: cur?.brokersTouched ? mkSet(cur.brokers, opts.brokers) : new Set(opts.brokers),
            servers: cur?.serversTouched ? mkSet(cur.servers, opts.servers) : new Set(opts.servers),
            tfs: cur?.tfsTouched ? mkSet(cur.tfs, opts.tfs) : new Set(opts.tfs),
            statuses: cur?.statusesTouched ? mkSet(cur.statuses, opts.statuses) : new Set(opts.statuses),
            brokersTouched: Boolean(cur?.brokersTouched),
            serversTouched: Boolean(cur?.serversTouched),
            tfsTouched: Boolean(cur?.tfsTouched),
            statusesTouched: Boolean(cur?.statusesTouched),
            onlyChart: Boolean(cur?.onlyChart),
            openMenu: String(cur?.openMenu || ''),
        };
    }

    function applyFilters(items, fs, target, search) {
        const q = String(search || '').trim().toLowerCase();
        const out = [];
        for (const it of (Array.isArray(items) ? items : [])) {
            const bg = brokerGroup(it.broker);
            const srv = serverLabel(it);
            const tf = canonBaseTf(it.res);
            const st = hasIssues(it) ? 'issues' : 'healthy';
            if (fs.brokers && !fs.brokers.has(bg)) continue;
            if (fs.servers && !fs.servers.has(srv)) continue;
            if (fs.tfs && tf && !fs.tfs.has(tf)) continue;
            if (fs.tfs && !tf && fs.tfs.size === 0) continue;
            if (fs.statuses && !fs.statuses.has(st)) continue;
            if (fs.onlyChart && target?.bareSymbol) {
                const s = String(it.symbol || '').toUpperCase();
                if (!(s === target.fullSymbol || s === target.bareSymbol || s.endsWith(`:${target.bareSymbol}`))) continue;
            }
            if (q && !`${it.symbol} ${srv} ${it.broker} ${TF_LABEL[tf] || it.res}`.toLowerCase().includes(q)) continue;
            out.push(it);
        }
        return out;
    }

    function groupItemsBySymbol(items, target) {
        const map = new Map();
        for (const it of (Array.isArray(items) ? items : [])) {
            const bSym = bareSymbol(it.symbol);
            const gKey = bSym || String(it.symbol || '').toUpperCase();
            let g = map.get(gKey);
            if (!g) {
                g = {
                    groupKey: gKey, displaySym: bSym || it.symbol, fullSym: it.symbol,
                    entries: [], servers: new Set(), tfs: new Set(), brokers: new Set(),
                    totalBytes: 0, totalBars: 0, gapCount: 0, maxUpdatedAt: 0,
                    matchesChart: Boolean(target?.bareSymbol && gKey === target.bareSymbol),
                };
                map.set(gKey, g);
            }
            if (String(it.symbol || '').includes(':') && !String(g.displaySym || '').includes(':')) {
                g.fullSym = it.symbol;
            }
            g.entries.push(it);
            g.servers.add(serverLabel(it));
            const tf = canonBaseTf(it.res);
            if (tf) g.tfs.add(tf);
            g.brokers.add(brokerGroup(it.broker));
            g.totalBytes += Number(it.totalBytes ?? it.compressedBytes ?? 0);
            g.totalBars += Number(it.totalBars ?? it.barCount ?? 0);
            g.gapCount += (it.internalGaps?.length || 0) + (it.failedSpans?.length || 0);
            g.maxUpdatedAt = Math.max(g.maxUpdatedAt, Number(it.updatedAt || 0));
        }
        const groups = Array.from(map.values()).map((g) => ({
            ...g,
            servers: Array.from(g.servers).sort(),
            tfs: TF_ORDER.filter((t) => g.tfs.has(t)),
            brokers: Array.from(g.brokers).sort(),
            entries: g.entries.sort((a, b) => {
                const ta = TF_ORDER.indexOf(canonBaseTf(a.res)), tb = TF_ORDER.indexOf(canonBaseTf(b.res));
                if (serverLabel(a) !== serverLabel(b)) return serverLabel(a).localeCompare(serverLabel(b));
                return ta - tb;
            }),
        }));
        groups.sort((a, b) => {
            if (a.matchesChart !== b.matchesChart) return a.matchesChart ? -1 : 1;
            if ((a.gapCount > 0) !== (b.gapCount > 0)) return a.gapCount > 0 ? -1 : 1;
            if (b.totalBytes !== a.totalBytes) return b.totalBytes - a.totalBytes;
            return a.displaySym.localeCompare(b.displaySym);
        });
        return groups;
    }

    function summarizeSelection(sel, all) {
        if (!all.length) return '0';
        if (sel.size === all.length) return 'All';
        if (sel.size === 0) return 'None';
        if (sel.size === 1) return Array.from(sel)[0];
        return `${sel.size}/${all.length}`;
    }

    function renderMultiFilterBarHtml(opts, fs, hasChart) {
        const specs = [
            { key: 'brokers', label: 'Broker', all: opts.brokers, sel: fs.brokers, fmt: (v) => v },
            { key: 'servers', label: 'Server', all: opts.servers, sel: fs.servers, fmt: (v) => v },
            { key: 'tfs', label: 'TF', all: opts.tfs, sel: fs.tfs, fmt: (v) => TF_LABEL[v] || v },
            { key: 'statuses', label: 'Status', all: opts.statuses, sel: fs.statuses, fmt: (v) => v === 'issues' ? 'Issues' : 'Healthy' },
        ];
        const chips = specs.map((sp) => {
            const sumRaw = summarizeSelection(sp.sel, sp.all);
            const sumTxt = sp.sel.size === 1 ? sp.fmt(sumRaw) : sumRaw;
            const active = sp.sel.size !== sp.all.length;
            const isNone = sp.sel.size === 0;
            const open = fs.openMenu === sp.key;
            const pop = open ? `<div class="cm-ms-pop">
                <div class="cm-ms-hd">
                    <button type="button" data-cm-ms-all="${sp.key}">All</button>
                    <button type="button" data-cm-ms-none="${sp.key}">None</button>
                </div>
                <div class="cm-ms-list">${sp.all.map((val) => {
                    const chk = sp.sel.has(val);
                    return `<label class="cm-ms-opt"><input type="checkbox" data-cm-ms-chk="${sp.key}" value="${esc(val)}"${chk ? ' checked' : ''} /><span>${esc(sp.fmt(val))}</span></label>`;
                }).join('')}</div>
            </div>` : '';
            return `<div class="cm-ms-wrap"><button type="button" class="cm-ms-btn${active ? ' filtered' : ''}${isNone ? ' none' : ''}" data-cm-ms-open="${sp.key}">${esc(sp.label)}: <b>${esc(sumTxt)}</b> ▾</button>${pop}</div>`;
        }).join('');
        const anyFiltered = specs.some((sp) => sp.sel.size !== sp.all.length) || fs.onlyChart;
        return `<div class="cm-filter-bar">
            ${chips}
            ${hasChart ? `<button type="button" class="cm-ms-btn${fs.onlyChart ? ' filtered' : ''}" id="tv-cm-only-chart">This Chart</button>` : ''}
            ${anyFiltered ? `<button type="button" class="cm-ms-reset" id="tv-cm-filter-reset">Reset</button>` : ''}
        </div>`;
    }

    const api = { TF_ORDER, TF_LABEL, canonBaseTf, brokerGroup, bareSymbol, serverLabel, hasIssues, extractFilterOptions, ensureFilterState, applyFilters, groupItemsBySymbol, summarizeSelection, renderMultiFilterBarHtml };
    if (root) root.TVCacheCatalogFilters = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
