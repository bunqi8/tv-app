/**
 * Manual CSV Chain Comparison Tool (`window.TVChainsCsvCompare`)
 * --------------------------------------------------------------
 * Pure RFC-4180 CSV parser + chain-by-chain diff engine + responsive UI
 * rendered under `Paper -> Chains -> CSV Diff`.
 * - Upload (or drag & drop) any two exported Chain CSV files (e.g. Charts vs Headless).
 * - Matches by `Chain ID` (falls back to `Start|Side`), ignores `Chain #` shifts.
 * - Flags exact vs drift vs A-only vs B-only, highlights field diffs, supports
 *   PnL tolerance, search, sorting by largest |Δ PnL|, diff CSV export, and
 *   shared `TVBrokerUIKit` pagination + dark/light theme tokens.
 */
(function (root) {
    'use strict';

    const COMPARE_KEYS = [
        'Side', 'Status', 'Outcome', 'Start', 'End', 'Legs In', 'Legs Out',
        'SL', 'TP', 'BE Trigger', 'Trade Gross PnL', 'Spread Cost', 'Slippage Cost',
        'Commission', 'Swap Cost', 'Swap Nights', 'Total Fees', 'Net PnL', 'Return %',
    ];
    const NUMERIC_KEYS = new Set([
        'Legs In', 'Legs Out', 'SL', 'TP', 'BE Trigger', 'Trade Gross PnL',
        'Spread Cost', 'Slippage Cost', 'Commission', 'Swap Cost',
        'Swap Nights', 'Total Fees', 'Net PnL', 'Return %',
    ]);
    const DIFF_CSV_HEADERS = [
        'Match', 'Chain ID', 'Side', 'Outcome A', 'Outcome B', 'Start A', 'Start B',
        'End A', 'End B', 'Net PnL A', 'Net PnL B', 'Delta PnL', 'Changed Fields',
    ];

    const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
    const toNum = (v) => { const n = Number(String(v ?? '').replace(/,/g, '').trim()); return Number.isFinite(n) ? n : NaN; };

    function parseCsv(text) {
        const src = String(text || '').replace(/^\uFEFF/, '');
        const rows = [];
        let row = [], cur = '', inQ = false;
        for (let i = 0; i < src.length; i++) {
            const ch = src[i];
            if (inQ) {
                if (ch === '"' && src[i + 1] === '"') { cur += '"'; i++; }
                else if (ch === '"') inQ = false;
                else cur += ch;
            } else if (ch === '"') {
                inQ = true;
            } else if (ch === ',') {
                row.push(cur); cur = '';
            } else if (ch === '\n' || ch === '\r') {
                if (ch === '\r' && src[i + 1] === '\n') i++;
                row.push(cur); cur = '';
                if (row.length > 1 || row[0] !== '') rows.push(row);
                row = [];
            } else {
                cur += ch;
            }
        }
        if (cur !== '' || row.length) {
            row.push(cur);
            if (row.length > 1 || row[0] !== '') rows.push(row);
        }
        return rows;
    }

    function parseChainsCsv(text) {
        const matrix = parseCsv(text);
        if (!matrix.length) return { headers: [], rows: [] };
        const headers = matrix[0].map((h) => String(h || '').trim());
        const rows = [];
        for (let i = 1; i < matrix.length; i++) {
            const arr = matrix[i];
            const obj = {};
            let nonEmpty = false;
            for (let c = 0; c < headers.length; c++) {
                const k = headers[c];
                if (!k) continue;
                const val = String(arr[c] ?? '').trim();
                if (val) nonEmpty = true;
                obj[k] = val;
            }
            if (nonEmpty) rows.push(obj);
        }
        return { headers, rows };
    }

    function rowKey(row, idx) {
        const id = String(row?.['Chain ID'] || '').trim();
        if (id) return id;
        const st = String(row?.Start || '').trim();
        const sd = String(row?.Side || '').trim().toUpperCase();
        return st ? `${st}|${sd}` : `row_${idx}`;
    }

    function valsEqual(key, a, b, tol) {
        if (a === b) return true;
        if (NUMERIC_KEYS.has(key)) {
            const na = toNum(a), nb = toNum(b);
            if (Number.isFinite(na) && Number.isFinite(nb)) {
                if (key === 'Legs In' || key === 'Legs Out' || key === 'Swap Nights') return na === nb;
                return Math.abs(na - nb) <= tol + 1e-9;
            }
        }
        return false;
    }

    function compareChainCsvs(rowsA, rowsB, opts = {}) {
        const tol = Math.max(0, Number(opts.tolerance ?? 0));
        const aList = Array.isArray(rowsA) ? rowsA : [];
        const bList = Array.isArray(rowsB) ? rowsB : [];
        const mapA = new Map();
        const mapB = new Map();
        aList.forEach((r, i) => mapA.set(rowKey(r, i), r));
        bList.forEach((r, i) => mapB.set(rowKey(r, i), r));

        const keys = new Set([...mapA.keys(), ...mapB.keys()]);
        const rows = [];
        const fieldCounts = {};
        let exact = 0, drift = 0, onlyA = 0, onlyB = 0;
        let netA = 0, netB = 0, outcomeMismatch = 0, sideMismatch = 0, timeMismatch = 0, legsMismatch = 0;

        for (const k of keys) {
            const a = mapA.get(k) || null;
            const b = mapB.get(k) || null;
            const pA = a ? (toNum(a['Net PnL']) || 0) : 0;
            const pB = b ? (toNum(b['Net PnL']) || 0) : 0;
            if (a) netA += pA;
            if (b) netB += pB;

            if (a && !b) {
                onlyA++;
                rows.push({ key: k, status: 'A_ONLY', a, b: null, diffs: [], pnlA: pA, pnlB: 0, pnlDelta: pA, structural: true });
                continue;
            }
            if (!a && b) {
                onlyB++;
                rows.push({ key: k, status: 'B_ONLY', a: null, b, diffs: [], pnlA: 0, pnlB: pB, pnlDelta: -pB, structural: true });
                continue;
            }

            const diffs = [];
            let structural = false;
            for (const f of COMPARE_KEYS) {
                if (!(f in a) && !(f in b)) continue;
                const va = String(a[f] ?? '');
                const vb = String(b[f] ?? '');
                if (!valsEqual(f, va, vb, tol)) {
                    diffs.push({ field: f, a: va, b: vb });
                    fieldCounts[f] = (fieldCounts[f] || 0) + 1;
                    if (f === 'Outcome' || f === 'Status') { outcomeMismatch++; structural = true; }
                    if (f === 'Side') { sideMismatch++; structural = true; }
                    if (f === 'Start' || f === 'End') { timeMismatch++; structural = true; }
                    if (f === 'Legs In' || f === 'Legs Out') { legsMismatch++; structural = true; }
                }
            }
            if (!diffs.length) exact++; else drift++;
            rows.push({
                key: k, status: diffs.length ? 'DRIFT' : 'EXACT', a, b, diffs,
                pnlA: pA, pnlB: pB, pnlDelta: Number((pA - pB).toFixed(2)), structural,
            });
        }

        const total = keys.size;
        return {
            rows,
            summary: {
                total, totalA: aList.length, totalB: bList.length,
                exact, drift, onlyA, onlyB,
                matchPct: total > 0 ? Number(((exact / total) * 100).toFixed(1)) : 0,
                netA: Number(netA.toFixed(2)), netB: Number(netB.toFixed(2)),
                pnlDelta: Number((netA - netB).toFixed(2)),
                outcomeMismatch, sideMismatch, timeMismatch, legsMismatch, fieldCounts,
            },
        };
    }

    function buildDiffCsvRows(rows) {
        return (Array.isArray(rows) ? rows : []).map((r) => [
            r.status, r.key, (r.a?.Side || r.b?.Side || ''),
            r.a?.Outcome || '', r.b?.Outcome || '',
            r.a?.Start || '', r.b?.Start || '',
            r.a?.End || '', r.b?.End || '',
            r.a ? r.pnlA.toFixed(2) : '', r.b ? r.pnlB.toFixed(2) : '',
            (r.a && r.b) ? r.pnlDelta.toFixed(2) : '',
            r.diffs.map((d) => `${d.field}: ${d.a} vs ${d.b}`).join(' | '),
        ]);
    }

    const _ui = {
        fileAName: '', rowsA: null,
        fileBName: '', rowsB: null,
        filter: 'diffs', search: '', sort: 'delta', tolerance: 0, page: 1, pageSize: 100,
    };

    function readUploadedFile(file, slot, onDone) {
        if (!file || typeof FileReader !== 'function') return;
        const reader = new FileReader();
        reader.onload = () => {
            const parsed = parseChainsCsv(String(reader.result || ''));
            if (slot === 'a') { _ui.fileAName = file.name; _ui.rowsA = parsed.rows; }
            else { _ui.fileBName = file.name; _ui.rowsB = parsed.rows; }
            _ui.page = 1;
            onDone?.();
        };
        reader.readAsText(file);
    }

    function fmtMoney(v, curSym) {
        const n = Number(v || 0);
        return `${n >= 0 ? (n > 0 ? '+' : '') : '−'}${curSym}${Math.abs(n).toFixed(2)}`;
    }

    function renderCsvCompareTool(container, opts = {}) {
        if (!container || typeof document === 'undefined') return null;
        const t = opts.theme || {};
        const bg = t.bg || '#fff', sub = t.subBg || '#f8fafc', brd = t.border || '#e2e8f0';
        const txt = t.text || '#0f172a', mut = t.muted || '#64748b', acc = t.accent || '#2563eb';
        const isDark = Boolean(t.isDark), curSym = opts.curSym || '$';
        const kit = root.TVBrokerUIKit;
        const rerender = () => renderCsvCompareTool(container, opts);

        const dzHtml = (slot, label, fname, rows, accent) => `
            <label class="tv-ccv-dz" data-ccv-slot="${slot}" style="flex:1 1 240px;min-width:200px;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:9px 11px;border:1.5px dashed ${rows ? accent : brd};border-radius:8px;background:${rows ? (isDark ? 'rgba(37,99,235,0.10)' : 'rgba(37,99,235,0.04)') : sub};cursor:pointer;box-sizing:border-box;">
                <input type="file" accept=".csv,text/csv" data-ccv-file="${slot}" style="display:none;" />
                <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
                    <b style="color:${accent};font-size:10.5px;text-transform:uppercase;letter-spacing:.03em;">${label}</b><br />
                    <span style="font-size:11px;color:${rows ? txt : mut};">${rows ? `${esc(fname)} · <b>${rows.length.toLocaleString()}</b> chains` : 'Drop .csv or click to upload'}</span>
                </span>
                <span style="flex-shrink:0;height:24px;padding:0 9px;border-radius:5px;border:1px solid ${brd};background:${bg};color:${txt};font-size:10.5px;font-weight:600;display:inline-flex;align-items:center;">${rows ? 'Replace' : 'Browse'}</span>
            </label>
        `;

        const hasBoth = Array.isArray(_ui.rowsA) && Array.isArray(_ui.rowsB);
        let cmp = null, filtered = [], pg = null;
        if (hasBoth) {
            cmp = compareChainCsvs(_ui.rowsA, _ui.rowsB, { tolerance: _ui.tolerance });
            const q = _ui.search.trim().toLowerCase();
            filtered = cmp.rows.filter((r) => {
                if (_ui.filter === 'diffs' && r.status === 'EXACT') return false;
                if (_ui.filter === 'exact' && r.status !== 'EXACT') return false;
                if (_ui.filter === 'struct' && !r.structural) return false;
                if (_ui.filter === 'a_only' && r.status !== 'A_ONLY') return false;
                if (_ui.filter === 'b_only' && r.status !== 'B_ONLY') return false;
                if (q) {
                    const hay = `${r.key} ${r.a?.Side || r.b?.Side || ''} ${r.a?.Start || ''} ${r.a?.Outcome || ''} ${r.b?.Outcome || ''} ${r.diffs.map((d) => d.field).join(' ')}`.toLowerCase();
                    if (!hay.includes(q)) return false;
                }
                return true;
            });
            if (_ui.sort === 'delta') filtered.sort((x, y) => (Math.abs(y.pnlDelta) - Math.abs(x.pnlDelta)) || (y.diffs.length - x.diffs.length));
            else if (_ui.sort === 'fields') filtered.sort((x, y) => (y.diffs.length - x.diffs.length) || (Math.abs(y.pnlDelta) - Math.abs(x.pnlDelta)));
            else filtered.sort((x, y) => x.key.localeCompare(y.key));
            pg = kit?.paginate
                ? kit.paginate(filtered, _ui.page, _ui.pageSize)
                : { rows: filtered.slice(0, 100), total: filtered.length, page: 1, pageSize: 100, totalPages: 1, start: 0, end: Math.min(filtered.length, 100) };
        }

        const pillBtn = (id, lbl, count) => {
            const on = _ui.filter === id;
            return `<button type="button" data-ccv-flt="${id}" style="height:24px;padding:0 9px;border:0;border-radius:5px;cursor:pointer;font-size:10.5px;font-weight:${on ? 700 : 600};background:${on ? (isDark ? acc : '#131722') : 'transparent'};color:${on ? '#fff' : txt};white-space:nowrap;">${lbl}${count != null ? ` <span style="opacity:.7;font-size:9.5px;">${count}</span>` : ''}</button>`;
        };
        const badge = (st) => {
            const map = {
                EXACT: ['rgba(5,150,105,.14)', isDark ? '#34d399' : '#047857', 'EXACT'],
                DRIFT: ['rgba(217,119,6,.16)', isDark ? '#fbbf24' : '#92400e', 'DRIFT'],
                A_ONLY: ['rgba(37,99,235,.14)', isDark ? '#60a5fa' : '#1d4ed8', 'A ONLY'],
                B_ONLY: ['rgba(15,118,110,.16)', isDark ? '#2dd4bf' : '#0f766e', 'B ONLY'],
            };
            const [bBg, bCol, bTxt] = map[st] || map.DRIFT;
            return `<span class="tv-pst-badge" style="background:${bBg};color:${bCol};">${bTxt}</span>`;
        };
        const s = cmp?.summary;
        const thCss = `color:${mut};border-bottom:1px solid ${brd};background:${sub};padding:6px 8px;`;
        const tdCss = `border-bottom:1px solid ${isDark ? 'rgba(148,163,184,0.12)' : '#eef2f6'};color:${txt};padding:6px 8px;`;
        const fieldSummary = s ? Object.entries(s.fieldCounts).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}: ${v}`).join(' · ') : '';

        container.innerHTML = `
            <div style="display:flex;flex-wrap:wrap;align-items:stretch;gap:8px;margin-bottom:8px;">
                ${dzHtml('a', 'CSV A (e.g. TV Chart)', _ui.fileAName, _ui.rowsA, '#2563eb')}
                <div style="display:flex;flex-direction:column;justify-content:center;gap:4px;">
                    <button type="button" data-ccv-act="swap" title="Swap A and B" style="height:26px;padding:0 9px;border-radius:6px;border:1px solid ${brd};background:${bg};color:${txt};font-size:11px;font-weight:700;cursor:pointer;">⇄</button>
                    ${(_ui.rowsA || _ui.rowsB) ? `<button type="button" data-ccv-act="clear" title="Clear uploaded files" style="height:22px;padding:0 8px;border-radius:5px;border:1px solid ${brd};background:${bg};color:${mut};font-size:10px;cursor:pointer;">Clear</button>` : ''}
                </div>
                ${dzHtml('b', 'CSV B (e.g. Headless)', _ui.fileBName, _ui.rowsB, '#0f766e')}
            </div>
            ${!hasBoth ? `<div style="padding:26px 16px;text-align:center;border:1px solid ${brd};border-radius:8px;background:${sub};color:${mut};font-size:11.5px;">Upload any two exported Chain CSV files above to run a side-by-side comparison (exact match %, outcome/leg mismatches, field diffs &amp; Δ P&amp;L).</div>` : `
                <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(118px,1fr));gap:6px;margin-bottom:8px;font-variant-numeric:tabular-nums;">
                    <div class="tv-pst-card" style="background:${sub};border-color:${brd};"><div class="l" style="color:${mut};">Match Rate</div><div class="v" style="color:${s.matchPct >= 99.9 ? '#059669' : '#d97706'};">${s.matchPct}%</div><div class="s" style="color:${mut};">${s.exact} / ${s.total} exact</div></div>
                    <div class="tv-pst-card" style="background:${sub};border-color:${brd};"><div class="l" style="color:${mut};">Drift / Only</div><div class="v" style="color:${s.drift + s.onlyA + s.onlyB ? '#d97706' : txt};">${s.drift} / ${s.onlyA}A · ${s.onlyB}B</div><div class="s" style="color:${mut};">Tol ±${curSym}${_ui.tolerance.toFixed(2)}</div></div>
                    <div class="tv-pst-card" style="background:${sub};border-color:${brd};"><div class="l" style="color:${mut};">Net A vs B</div><div class="v" style="color:${s.pnlDelta === 0 ? txt : '#d97706'};">${fmtMoney(s.pnlDelta, curSym)} Δ</div><div class="s" style="color:${mut};">${fmtMoney(s.netA, curSym)} vs ${fmtMoney(s.netB, curSym)}</div></div>
                    <div class="tv-pst-card" style="background:${sub};border-color:${brd};"><div class="l" style="color:${mut};">Structural Diffs</div><div class="v" style="color:${s.outcomeMismatch + s.sideMismatch + s.legsMismatch ? '#dc2626' : '#059669'};">${s.outcomeMismatch + s.sideMismatch + s.timeMismatch + s.legsMismatch}</div><div class="s" style="color:${mut};">Out ${s.outcomeMismatch} · Side ${s.sideMismatch} · Legs ${s.legsMismatch}</div></div>
                </div>
                <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;padding:6px 8px;border:1px solid ${brd};border-radius:8px;background:${sub};margin-bottom:6px;">
                    <div style="display:inline-flex;align-items:center;flex-wrap:wrap;gap:6px;">
                        <span style="display:inline-flex;padding:2px;border:1px solid ${brd};border-radius:7px;background:${bg};gap:1px;">
                            ${pillBtn('diffs', 'Diffs', s.drift + s.onlyA + s.onlyB)}${pillBtn('struct', 'Legs/Out', cmp.rows.filter((r) => r.structural).length)}${pillBtn('exact', 'Exact', s.exact)}${pillBtn('all', 'All', s.total)}${pillBtn('a_only', 'A Only', s.onlyA)}${pillBtn('b_only', 'B Only', s.onlyB)}
                        </span>
                        <select data-ccv-tol="1" title="Numeric rounding tolerance" style="height:26px;padding:0 6px;border-radius:6px;border:1px solid ${brd};background:${bg};color:${txt};font-size:10.5px;">
                            ${[0, 0.05, 0.5, 1].map((v) => `<option value="${v}"${_ui.tolerance === v ? ' selected' : ''}>Tol ±${curSym}${v.toFixed(2)}</option>`).join('')}
                        </select>
                        <select data-ccv-sort="1" title="Sort rows" style="height:26px;padding:0 6px;border-radius:6px;border:1px solid ${brd};background:${bg};color:${txt};font-size:10.5px;">
                            <option value="delta"${_ui.sort === 'delta' ? ' selected' : ''}>Sort: Largest |Δ PnL|</option>
                            <option value="fields"${_ui.sort === 'fields' ? ' selected' : ''}>Sort: Most Diffs</option>
                            <option value="id"${_ui.sort === 'id' ? ' selected' : ''}>Sort: Chain ID</option>
                        </select>
                    </div>
                    <div style="display:inline-flex;align-items:center;flex-wrap:wrap;gap:6px;">
                        <input type="text" data-ccv-search="1" value="${esc(_ui.search)}" placeholder="Search ID / field / date…" style="height:26px;width:170px;padding:0 8px;border-radius:6px;border:1px solid ${_ui.search ? acc : brd};background:${bg};color:${txt};font-size:11px;outline:none;box-sizing:border-box;" />
                        <button type="button" data-ccv-act="export" style="height:26px;padding:0 9px;border-radius:6px;border:1px solid ${brd};background:${bg};color:${txt};font-size:10.5px;font-weight:600;cursor:pointer;display:inline-flex;align-items:center;gap:4px;">${kit?.SVG?.csv || ''}<span>Diff CSV</span></button>
                    </div>
                </div>
                ${fieldSummary ? `<div style="font-size:10px;color:${mut};padding:0 2px 6px;">Fields differing: ${esc(fieldSummary)}</div>` : ''}
                <div style="overflow-x:auto;-webkit-overflow-scrolling:touch;border:1px solid ${brd};border-radius:8px;">
                    <table class="tv-pst-tbl" style="margin:0;font-size:10.5px;">
                        <thead><tr><th style="${thCss}">Match</th><th style="${thCss}">Chain ID</th><th style="${thCss}">Side / Out</th><th style="${thCss}">Start (A)</th><th style="${thCss};text-align:right;">Net A</th><th style="${thCss};text-align:right;">Net B</th><th style="${thCss};text-align:right;">Δ PnL</th><th style="${thCss}">Field Differences (A → B)</th></tr></thead>
                        <tbody>
                            ${pg.rows.length ? pg.rows.map((r) => {
                                const side = r.a?.Side || r.b?.Side || '';
                                const outA = r.a?.Outcome || '—', outB = r.b?.Outcome || '—';
                                const dCol = Math.abs(r.pnlDelta) > 0.001 ? '#d97706' : mut;
                                const pills = r.diffs.map((d) => `<span style="display:inline-block;margin:1px 3px 1px 0;padding:1px 5px;border-radius:4px;background:${isDark ? 'rgba(245,158,11,0.18)' : 'rgba(217,119,6,0.12)'};color:${isDark ? '#fbbf24' : '#92400e'};font-size:10px;"><b>${esc(d.field)}</b>: ${esc(d.a)} → ${esc(d.b)}</span>`).join('');
                                return `<tr>
                                    <td style="${tdCss}">${badge(r.status)}</td>
                                    <td style="${tdCss}"><b>${esc(r.key)}</b></td>
                                    <td style="${tdCss}"><span class="tv-pst-badge ${side === 'LONG' ? 'tv-pst-long' : 'tv-pst-short'}">${esc(side)}</span> ${esc(outA === outB ? outA : `${outA}→${outB}`)}</td>
                                    <td style="${tdCss}">${esc(r.a?.Start || r.b?.Start || '—')}</td>
                                    <td style="${tdCss};text-align:right;">${r.a ? fmtMoney(r.pnlA, curSym) : '—'}</td>
                                    <td style="${tdCss};text-align:right;">${r.b ? fmtMoney(r.pnlB, curSym) : '—'}</td>
                                    <td style="${tdCss};text-align:right;font-weight:700;color:${dCol};">${(r.a && r.b) ? fmtMoney(r.pnlDelta, curSym) : '—'}</td>
                                    <td style="${tdCss};white-space:normal;min-width:220px;">${pills || '<span style="opacity:.55;">Identical</span>'}</td>
                                </tr>`;
                            }).join('') : `<tr><td colspan="8" style="text-align:center;color:${mut};padding:22px;">No rows match the current filter.</td></tr>`}
                        </tbody>
                    </table>
                    ${kit?.renderPaginationHtml ? kit.renderPaginationHtml('csv_cmp', pg, t) : ''}
                </div>
            `}
        `;

        container.querySelectorAll('[data-ccv-file]').forEach((inp) => {
            inp.onchange = () => { const f = inp.files?.[0]; if (f) readUploadedFile(f, inp.getAttribute('data-ccv-file'), rerender); };
        });
        container.querySelectorAll('.tv-ccv-dz').forEach((dz) => {
            dz.ondragover = (e) => { e.preventDefault(); dz.style.opacity = '0.8'; };
            dz.ondragleave = () => { dz.style.opacity = '1'; };
            dz.ondrop = (e) => {
                e.preventDefault(); dz.style.opacity = '1';
                const f = e.dataTransfer?.files?.[0];
                if (f) readUploadedFile(f, dz.getAttribute('data-ccv-slot'), rerender);
            };
        });
        container.querySelector('[data-ccv-act="swap"]')?.addEventListener('click', () => {
            [_ui.fileAName, _ui.fileBName] = [_ui.fileBName, _ui.fileAName];
            [_ui.rowsA, _ui.rowsB] = [_ui.rowsB, _ui.rowsA];
            _ui.page = 1; rerender();
        });
        container.querySelector('[data-ccv-act="clear"]')?.addEventListener('click', () => {
            _ui.fileAName = ''; _ui.rowsA = null; _ui.fileBName = ''; _ui.rowsB = null; _ui.page = 1; rerender();
        });
        container.querySelectorAll('[data-ccv-flt]').forEach((b) => { b.onclick = () => { _ui.filter = b.getAttribute('data-ccv-flt'); _ui.page = 1; rerender(); }; });
        container.querySelector('[data-ccv-tol]')?.addEventListener('change', (e) => { _ui.tolerance = Number(e.target.value || 0); _ui.page = 1; rerender(); });
        container.querySelector('[data-ccv-sort]')?.addEventListener('change', (e) => { _ui.sort = e.target.value || 'delta'; _ui.page = 1; rerender(); });
        const sIn = container.querySelector('[data-ccv-search]');
        if (sIn) {
            let tmr = 0;
            sIn.oninput = () => {
                clearTimeout(tmr);
                tmr = setTimeout(() => {
                    _ui.search = sIn.value; _ui.page = 1; rerender();
                    const next = container.querySelector('[data-ccv-search]');
                    if (next) { next.focus(); try { next.setSelectionRange(next.value.length, next.value.length); } catch (_) {} }
                }, 160);
            };
        }
        container.querySelector('[data-ccv-act="export"]')?.addEventListener('click', () => {
            kit?.downloadCsv?.(`chains_diff_${new Date().toISOString().slice(0, 10)}.csv`, DIFF_CSV_HEADERS, buildDiffCsvRows(filtered));
        });
        if (kit?.bindPagination) {
            kit.bindPagination(container, (_k, next) => {
                if (next.pageSize) _ui.pageSize = next.pageSize;
                if (next.page) _ui.page = next.page;
                rerender();
            });
        }
        return cmp;
    }

    const api = { DIFF_CSV_HEADERS, COMPARE_KEYS, parseCsv, parseChainsCsv, compareChainCsvs, buildDiffCsvRows, renderCsvCompareTool };
    if (root) root.TVChainsCsvCompare = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
