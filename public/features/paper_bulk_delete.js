/* Bulk archive, restore & purge helper for Paper Trading All Accounts tab.
 * Pure logic exported via module.exports for Node unit testing. */
(function (root) {
    'use strict';

    const STYLE_ID = 'tv-pbd-styles';
    const MODAL_ID = 'tv-pbd-modal';
    const MAX_SCOPE_SCAN = 5000;

    const _selectedActive = new Set();
    const _selectedArchived = new Set();
    let _lastActiveAnchor = null;
    let _lastArchivedAnchor = null;
    let _purgeConfirmArmed = false;
    let _busy = false;

    function escHtml(v) {
        return String(v == null ? '' : v)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function countAccountOpenRecords(acc, hotCache) {
        const id = acc && acc.id ? String(acc.id) : '';
        const hc = hotCache && typeof hotCache === 'object' ? hotCache : {};
        const mh = id ? hc[`${id}::main`] : null;
        const rh = id ? hc[`${id}::replay`] : null;
        const mPos = mh && Array.isArray(mh.positions) ? mh.positions.length : Number(acc && acc.mainScope ? acc.mainScope.posCount : (acc && Array.isArray(acc.positions) ? acc.positions.length : 0));
        const mOrd = mh && Array.isArray(mh.orders) ? mh.orders.length : Number(acc && acc.mainScope ? acc.mainScope.ordCount : (acc && Array.isArray(acc.orders) ? acc.orders.length : 0));
        const rPos = rh && Array.isArray(rh.positions) ? rh.positions.length : Number(acc && acc.replayScope ? acc.replayScope.posCount : 0);
        const rOrd = rh && Array.isArray(rh.orders) ? rh.orders.length : Number(acc && acc.replayScope ? acc.replayScope.ordCount : 0);
        const posCount = Math.max(0, mPos || 0) + Math.max(0, rPos || 0);
        const ordCount = Math.max(0, mOrd || 0) + Math.max(0, rOrd || 0);
        return { posCount, ordCount, totalActive: posCount + ordCount };
    }

    function selectEmptyIds(accounts, hotCache) {
        if (!Array.isArray(accounts)) return [];
        const out = [];
        for (const acc of accounts) {
            if (!acc || !acc.id) continue;
            if (countAccountOpenRecords(acc, hotCache).totalActive === 0) out.push(String(acc.id));
        }
        return out;
    }

    function planBulkArchive(accounts, selectedIds, opts) {
        const list = Array.isArray(accounts) ? accounts.filter((a) => a && a.id) : [];
        const o = opts && typeof opts === 'object' ? opts : {};
        const selSet = new Set(Array.from(selectedIds || []).map(String));
        const picked = list.filter((a) => selSet.has(String(a.id)));
        let keptRequired = null;
        let toArchive = picked.slice();

        if (list.length > 0 && toArchive.length >= list.length) {
            const prefDef = o.defaultAccountId ? String(o.defaultAccountId) : '';
            const prefAct = o.activeAccountId ? String(o.activeAccountId) : '';
            keptRequired =
                toArchive.find((a) => prefDef && String(a.id) === prefDef) ||
                toArchive.find((a) => prefAct && String(a.id) === prefAct) ||
                toArchive[0];
            const keepId = String(keptRequired.id);
            toArchive = toArchive.filter((a) => String(a.id) !== keepId);
        }

        const withOpenIds = [];
        const emptyIds = [];
        for (const a of toArchive) {
            const c = countAccountOpenRecords(a, o.hotCache);
            if (c.totalActive > 0) withOpenIds.push(String(a.id));
            else emptyIds.push(String(a.id));
        }
        return { toArchive, keptRequired, withOpenIds, emptyIds };
    }

    function formatArchiveSummaryText(totals) {
        const t = totals || {};
        return `${Number(t.openPos || 0)} open pos · ${Number(t.pendingOrd || 0)} pending ord · ${Number(t.closedTrades || 0)} closed trades · ${Number(t.ledgerRows || 0)} ledger rows`;
    }

    function injectStyles() {
        if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
        const style = document.createElement('style');
        style.id = STYLE_ID;
        style.textContent = `
            .tv-pbd-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:6px 12px;border-bottom:1px solid var(--bp-br,#e0e3eb);background:var(--bp-sub,#f8f9fd);font-size:11.5px;color:var(--bp-fg,#131722);}
            .tv-pbd-bar-left,.tv-pbd-bar-right{display:flex;align-items:center;gap:6px;flex-wrap:wrap;}
            .tv-pbd-bar-arch{margin:12px 14px -4px;border:1px solid var(--bp-br,#e0e3eb);border-radius:7px;}
            .tv-pbd-count{font-weight:700;color:var(--bp-fg,#131722);}
            .tv-pbd-hint{color:var(--bp-muted,#787b86);font-size:11px;}
            .tv-pbd-chk-th,.tv-pbd-chk-td{width:30px;padding-left:10px!important;padding-right:4px!important;text-align:center;}
            .tv-pbd-chk{width:14px;height:14px;accent-color:#7c3aed;cursor:pointer;vertical-align:middle;margin:0;}
            .tv-pbd-row-selected{background:rgba(242,54,69,0.06)!important;}
            .tv-pbd-btn{height:23px;padding:0 9px;border-radius:5px;border:1px solid var(--bp-br,#d1d4dc);background:var(--bp-pill,#f0f3fa);color:var(--bp-fg,#131722);font-size:11px;font-weight:600;cursor:pointer;white-space:nowrap;display:inline-flex;align-items:center;gap:4px;}
            .tv-pbd-btn:hover:not(:disabled){filter:brightness(0.96);}
            .tv-pbd-btn:disabled{opacity:0.45;cursor:not-allowed;}
            .tv-pbd-btn-danger{background:rgba(242,54,69,0.12);color:#f23645;border-color:rgba(242,54,69,0.38);}
            .tv-pbd-btn-danger-solid{background:#f23645;color:#fff;border-color:#f23645;}
            .tv-pbd-btn-ok{background:rgba(8,153,129,0.12);color:#089981;border-color:rgba(8,153,129,0.36);}
            .tv-pbd-overlay{position:fixed;inset:0;z-index:2147483000;background:rgba(15,18,26,0.56);display:flex;align-items:center;justify-content:center;padding:16px;}
            .tv-pbd-dialog{width:100%;max-width:520px;max-height:85vh;display:flex;flex-direction:column;background:var(--bp-bg,#fff);color:var(--bp-fg,#131722);border:1px solid var(--bp-br,#d1d4dc);border-radius:10px;box-shadow:0 18px 48px rgba(0,0,0,0.32);overflow:hidden;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;}
            .tv-pbd-dlg-hd{padding:12px 16px;border-bottom:1px solid var(--bp-br,#e0e3eb);display:flex;align-items:center;justify-content:space-between;gap:8px;}
            .tv-pbd-dlg-hd h3{margin:0;font-size:14px;font-weight:700;}
            .tv-pbd-dlg-bd{padding:12px 16px;overflow-y:auto;display:flex;flex-direction:column;gap:10px;font-size:12px;}
            .tv-pbd-note{padding:8px 10px;border-radius:6px;font-size:11.5px;line-height:1.4;}
            .tv-pbd-note-warn{background:rgba(245,158,11,0.12);color:#b45309;border:1px solid rgba(245,158,11,0.35);}
            .tv-pbd-note-info{background:rgba(41,98,255,0.08);color:var(--bp-fg,#131722);border:1px solid rgba(41,98,255,0.24);}
            .tv-pbd-list{border:1px solid var(--bp-br,#e0e3eb);border-radius:6px;max-height:220px;overflow-y:auto;}
            .tv-pbd-item{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 10px;border-bottom:1px solid var(--bp-br,#e0e3eb);font-size:11.5px;}
            .tv-pbd-item:last-child{border-bottom:none;}
            .tv-pbd-pill{font-size:10px;padding:1px 6px;border-radius:999px;font-weight:600;white-space:nowrap;}
            .tv-pbd-dlg-ft{padding:10px 16px;border-top:1px solid var(--bp-br,#e0e3eb);display:flex;align-items:center;justify-content:flex-end;gap:8px;background:var(--bp-sub,#f8f9fd);}
            @media(max-width:720px){.tv-bp-mob-gen-cards tbody td[data-col="sel"]{order:-1;width:auto!important;padding:0 6px 0 0!important;}}
        `;
        document.head.appendChild(style);
    }

    function getThemeVarsFrom(slot) {
        const wrap = slot && slot.querySelector ? slot.querySelector('.tv-bp-wrap') : null;
        if (!wrap || typeof getComputedStyle !== 'function') return {};
        const cs = getComputedStyle(wrap);
        return {
            bg: cs.getPropertyValue('--bp-bg').trim() || '#fff',
            sub: cs.getPropertyValue('--bp-sub').trim() || '#f8f9fd',
            fg: cs.getPropertyValue('--bp-fg').trim() || '#131722',
            muted: cs.getPropertyValue('--bp-muted').trim() || '#787b86',
            br: cs.getPropertyValue('--bp-br').trim() || '#e0e3eb',
            pill: cs.getPropertyValue('--bp-pill').trim() || '#f0f3fa'
        };
    }

    function toast(msg, kind, ms) {
        if (root.FyersAPI && typeof root.FyersAPI.showToast === 'function') {
            root.FyersAPI.showToast(msg, kind || 'info', ms || 4500);
        }
    }

    function rangeSelect(orderIds, anchorId, targetId, checked, set) {
        const aIdx = orderIds.indexOf(anchorId);
        const tIdx = orderIds.indexOf(targetId);
        if (aIdx === -1 || tIdx === -1) {
            if (checked) set.add(targetId); else set.delete(targetId);
            return;
        }
        const [lo, hi] = aIdx < tIdx ? [aIdx, tIdx] : [tIdx, aIdx];
        for (let i = lo; i <= hi; i++) {
            if (checked) set.add(orderIds[i]); else set.delete(orderIds[i]);
        }
    }

    function openArchiveConfirmModal(panel, slot, snap, plan) {
        const pt = root.PaperTrading;
        if (!pt || !plan.toArchive.length) return;
        const old = document.getElementById(MODAL_ID);
        if (old) old.remove();

        const tv = getThemeVarsFrom(slot);
        const overlay = document.createElement('div');
        overlay.id = MODAL_ID;
        overlay.className = 'tv-pbd-overlay';
        overlay.style.cssText = `--bp-bg:${tv.bg};--bp-sub:${tv.sub};--bp-fg:${tv.fg};--bp-muted:${tv.muted};--bp-br:${tv.br};--bp-pill:${tv.pill};`;

        let skipOpen = false;
        const perAccCounts = new Map();
        const getFinalList = () => skipOpen
            ? plan.toArchive.filter((a) => !plan.withOpenIds.includes(String(a.id)))
            : plan.toArchive.slice();

        const render = () => {
            const finalList = getFinalList();
            const totals = { openPos: 0, pendingOrd: 0, closedTrades: 0, ledgerRows: 0 };
            let loadingAny = false;
            for (const a of finalList) {
                const c = countAccountOpenRecords(a, pt._hotCache);
                totals.openPos += c.posCount;
                totals.pendingOrd += c.ordCount;
                const d = perAccCounts.get(String(a.id));
                if (d) { totals.closedTrades += d.trades; totals.ledgerRows += d.ledger; }
                else loadingAny = true;
            }
            const keptName = plan.keptRequired ? (plan.keptRequired.name || plan.keptRequired.nickname || plan.keptRequired.id) : '';
            const rowsHtml = finalList.map((a) => {
                const aid = String(a.id);
                const c = countAccountOpenRecords(a, pt._hotCache);
                const d = perAccCounts.get(aid);
                const openBadge = c.totalActive > 0
                    ? `<span class="tv-pbd-pill" style="background:rgba(245,158,11,0.16);color:#b45309;">${c.posCount}P · ${c.ordCount}O</span>`
                    : `<span class="tv-pbd-pill" style="background:rgba(8,153,129,0.12);color:#089981;">Empty</span>`;
                const dbTxt = d ? `${d.trades} trades · ${d.ledger} ledger` : '…';
                return `<div class="tv-pbd-item"><span><strong>${escHtml(a.name || a.nickname || aid)}</strong></span><span style="display:flex;align-items:center;gap:6px;">${openBadge}<span style="color:var(--bp-muted);font-size:10.5px;">${dbTxt}</span></span></div>`;
            }).join('') || `<div class="tv-pbd-item" style="color:var(--bp-muted);justify-content:center;">No accounts left to archive with current filter.</div>`;

            overlay.innerHTML = `
                <div class="tv-pbd-dialog" role="dialog" aria-modal="true" aria-label="Archive Paper Accounts">
                    <div class="tv-pbd-dlg-hd">
                        <h3>Archive ${finalList.length} Paper Account${finalList.length === 1 ? '' : 's'}?</h3>
                        <button type="button" class="tv-pbd-btn" data-pbd-act="cancel">Close</button>
                    </div>
                    <div class="tv-pbd-dlg-bd">
                        ${plan.keptRequired ? `<div class="tv-pbd-note tv-pbd-note-warn"><strong>Keeping 1 required account:</strong> "${escHtml(keptName)}" — Paper requires at least 1 active account.</div>` : ''}
                        ${plan.withOpenIds.length > 0 ? `
                            <div class="tv-pbd-note tv-pbd-note-warn">
                                <strong>${plan.withOpenIds.length} selected account${plan.withOpenIds.length === 1 ? '' : 's'} have open positions or pending orders.</strong>
                                <label style="display:flex;align-items:center;gap:6px;margin-top:5px;cursor:pointer;font-weight:600;">
                                    <input type="checkbox" class="tv-pbd-chk" data-pbd-act="skip-open" ${skipOpen ? 'checked' : ''} />
                                    Skip accounts with open positions / orders (${plan.withOpenIds.length})
                                </label>
                            </div>` : ''}
                        <div class="tv-pbd-note tv-pbd-note-info">
                            <strong>Records:</strong> ${escHtml(formatArchiveSummaryText(totals))}${loadingAny ? ' <span style="color:var(--bp-muted);">(loading…)</span>' : ''}<br/>
                            <span style="color:var(--bp-muted);">Accounts are <strong>archived into IndexedDB</strong> (NOT wiped). Inspect P&amp;L/History, restore, or purge anytime under <strong>Saved / Deleted Accounts in IndexedDB</strong>.</span>
                        </div>
                        <div class="tv-pbd-list">${rowsHtml}</div>
                    </div>
                    <div class="tv-pbd-dlg-ft">
                        <span data-pbd-progress style="margin-right:auto;font-size:11px;color:var(--bp-muted);"></span>
                        <button type="button" class="tv-pbd-btn" data-pbd-act="cancel">Cancel</button>
                        <button type="button" class="tv-pbd-btn tv-pbd-btn-danger-solid" data-pbd-act="confirm" ${finalList.length === 0 ? 'disabled' : ''}>Archive ${finalList.length} Account${finalList.length === 1 ? '' : 's'}</button>
                    </div>
                </div>
            `;

            const close = () => { if (!_busy) overlay.remove(); };
            overlay.onclick = (e) => { if (e.target === overlay) close(); };
            overlay.querySelectorAll('[data-pbd-act="cancel"]').forEach((b) => { b.onclick = close; });
            const skipChk = overlay.querySelector('[data-pbd-act="skip-open"]');
            if (skipChk) skipChk.onchange = () => { skipOpen = Boolean(skipChk.checked); render(); };
            const confBtn = overlay.querySelector('[data-pbd-act="confirm"]');
            if (confBtn) confBtn.onclick = async () => {
                if (_busy) return;
                const targets = getFinalList();
                if (!targets.length) return;
                _busy = true;
                confBtn.disabled = true;
                const prog = overlay.querySelector('[data-pbd-progress]');
                let ok = 0, fail = 0, firstErr = '';
                for (let i = 0; i < targets.length; i++) {
                    const acc = targets[i];
                    if (prog) prog.textContent = `Archiving ${i + 1} / ${targets.length}…`;
                    try {
                        const r = await pt.deleteAccount(acc.id);
                        if (r && r.success !== false) { ok++; _selectedActive.delete(String(acc.id)); }
                        else { fail++; if (!firstErr) firstErr = (r && r.error) || 'Failed'; }
                    } catch (err) {
                        fail++; if (!firstErr) firstErr = (err && err.message) || String(err);
                    }
                }
                _busy = false;
                overlay.remove();
                if (ok > 0) toast(`Archived ${ok} Paper account${ok === 1 ? '' : 's'}${fail ? ` (${fail} failed: ${firstErr})` : ''} — find them under Saved / Deleted Accounts`, fail ? 'warning' : 'info', 5500);
                else toast(`Archive failed: ${firstErr || 'Unknown error'}`, 'error', 5500);
                if (panel && typeof panel.renderOrPatch === 'function') panel.renderOrPatch('paper', true);
            };
        };

        render();
        document.body.appendChild(overlay);

        const db = pt._db;
        if (db && typeof db.getAllForScope === 'function') {
            Promise.all(plan.toArchive.map(async (a) => {
                const aid = String(a.id);
                const [hRows, lRows] = await Promise.all([
                    db.getAllForScope('history', aid, 'main', MAX_SCOPE_SCAN).catch(() => []),
                    db.getAllForScope('ledger', aid, 'main', MAX_SCOPE_SCAN).catch(() => [])
                ]);
                perAccCounts.set(aid, { trades: Array.isArray(hRows) ? hRows.length : 0, ledger: Array.isArray(lRows) ? lRows.length : 0 });
            })).then(() => {
                if (document.getElementById(MODAL_ID) === overlay && !_busy) render();
            }).catch(() => {});
        }
    }

    function enhanceActiveTable(panel, slot, snap) {
        const pt = root.PaperTrading;
        const editBtn = slot.querySelector('.tv-bp-paper-edit-acc');
        const table = editBtn ? editBtn.closest('table') : null;
        if (!table || !table.tHead || !table.tBodies[0]) return;
        const accounts = Array.isArray(snap && snap.accounts) ? snap.accounts : [];
        const validIds = new Set(accounts.map((a) => String(a.id)));
        for (const id of Array.from(_selectedActive)) { if (!validIds.has(id)) _selectedActive.delete(id); }

        const headRow = table.tHead.rows[0];
        const bodyRows = Array.from(table.tBodies[0].rows);
        const rowIds = [];

        if (headRow && !headRow.querySelector('.tv-pbd-chk-th')) {
            const th = document.createElement('th');
            th.className = 'tv-pbd-chk-th';
            th.innerHTML = `<input type="checkbox" class="tv-pbd-chk tv-pbd-all" aria-label="Select all Paper accounts" title="Select all" />`;
            headRow.insertBefore(th, headRow.firstChild);
        }

        for (const tr of bodyRows) {
            const rowBtn = tr.querySelector('.tv-bp-paper-edit-acc');
            const aid = rowBtn ? String(rowBtn.getAttribute('data-account') || '') : '';
            if (!aid) continue;
            rowIds.push(aid);
            let td = tr.querySelector('.tv-pbd-chk-td');
            if (!td) {
                td = document.createElement('td');
                td.className = 'tv-pbd-chk-td';
                td.setAttribute('data-col', 'sel');
                td.innerHTML = `<input type="checkbox" class="tv-pbd-chk tv-pbd-row" data-account="${escHtml(aid)}" aria-label="Select account" />`;
                tr.insertBefore(td, tr.firstChild);
            }
            const chk = td.querySelector('.tv-pbd-row');
            const isSel = _selectedActive.has(aid);
            if (chk) {
                chk.checked = isSel;
                chk.onclick = (e) => {
                    e.stopPropagation();
                    const next = Boolean(chk.checked);
                    if (e.shiftKey && _lastActiveAnchor) rangeSelect(rowIds, _lastActiveAnchor, aid, next, _selectedActive);
                    else if (next) _selectedActive.add(aid);
                    else _selectedActive.delete(aid);
                    _lastActiveAnchor = aid;
                    enhanceActiveTable(panel, slot, snap);
                };
            }
            tr.classList.toggle('tv-pbd-row-selected', isSel);
        }

        const allChk = headRow && headRow.querySelector('.tv-pbd-all');
        if (allChk) {
            allChk.checked = rowIds.length > 0 && rowIds.every((id) => _selectedActive.has(id));
            allChk.indeterminate = _selectedActive.size > 0 && !allChk.checked;
            allChk.onchange = () => {
                if (allChk.checked) rowIds.forEach((id) => _selectedActive.add(id));
                else _selectedActive.clear();
                enhanceActiveTable(panel, slot, snap);
            };
        }

        let bar = table.previousElementSibling;
        if (!bar || bar.getAttribute('data-tv-pbd-bar') !== 'active') {
            bar = document.createElement('div');
            bar.className = 'tv-pbd-bar';
            bar.setAttribute('data-tv-pbd-bar', 'active');
            table.parentNode.insertBefore(bar, table);
        }

        const emptyIds = selectEmptyIds(accounts, pt && pt._hotCache);
        const selCount = _selectedActive.size;
        const canArchive = accounts.length > 1 && selCount > 0;
        bar.innerHTML = `
            <div class="tv-pbd-bar-left">
                ${selCount > 0
                    ? `<span class="tv-pbd-count">${selCount} selected</span>`
                    : `<span class="tv-pbd-hint">${accounts.length > 1 ? 'Select accounts to archive in bulk' : 'At least 1 Paper account is required'}</span>`}
                ${accounts.length > 1 ? `<button type="button" class="tv-pbd-btn" data-pbd="empty" ${emptyIds.length === 0 ? 'disabled' : ''} title="Select accounts with 0 open positions and 0 pending orders">Select Empty (${emptyIds.length})</button>` : ''}
                ${selCount > 0 ? `<button type="button" class="tv-pbd-btn" data-pbd="clear">Clear</button>` : ''}
            </div>
            <div class="tv-pbd-bar-right">
                ${selCount > 0 ? `<button type="button" class="tv-pbd-btn tv-pbd-btn-danger" data-pbd="archive" ${!canArchive ? 'disabled title="At least 1 Paper account must remain"' : ''}>Archive Selected (${selCount})</button>` : ''}
            </div>
        `;
        const eBtn = bar.querySelector('[data-pbd="empty"]');
        if (eBtn) eBtn.onclick = () => {
            _selectedActive.clear();
            emptyIds.forEach((id) => _selectedActive.add(id));
            enhanceActiveTable(panel, slot, snap);
        };
        const cBtn = bar.querySelector('[data-pbd="clear"]');
        if (cBtn) cBtn.onclick = () => { _selectedActive.clear(); enhanceActiveTable(panel, slot, snap); };
        const aBtn = bar.querySelector('[data-pbd="archive"]');
        if (aBtn) aBtn.onclick = () => {
            const plan = planBulkArchive(accounts, _selectedActive, {
                activeAccountId: snap.activeAccountId,
                defaultAccountId: pt && pt._meta ? pt._meta.defaultAccountId : '',
                hotCache: pt && pt._hotCache
            });
            openArchiveConfirmModal(panel, slot, snap, plan);
        };
    }

    function enhanceArchivedTable(panel, slot) {
        const pt = root.PaperTrading;
        const inspBtn = slot.querySelector('.tv-bp-inspect-archived');
        const table = inspBtn ? inspBtn.closest('table') : null;
        if (!table || !table.tHead || !table.tBodies[0]) return;
        const bodyRows = Array.from(table.tBodies[0].rows);
        const rowIds = [];
        for (const tr of bodyRows) {
            const b = tr.querySelector('.tv-bp-inspect-archived');
            const id = b ? String(b.getAttribute('data-arch-id') || '') : '';
            if (id) rowIds.push(id);
        }
        const validSet = new Set(rowIds);
        for (const id of Array.from(_selectedArchived)) { if (!validSet.has(id)) _selectedArchived.delete(id); }

        const headRow = table.tHead.rows[0];
        if (headRow && !headRow.querySelector('.tv-pbd-chk-th')) {
            const th = document.createElement('th');
            th.className = 'tv-pbd-chk-th';
            th.innerHTML = `<input type="checkbox" class="tv-pbd-chk tv-pbd-arch-all" aria-label="Select all archived accounts" />`;
            headRow.insertBefore(th, headRow.firstChild);
        }

        for (const tr of bodyRows) {
            const b = tr.querySelector('.tv-bp-inspect-archived');
            const id = b ? String(b.getAttribute('data-arch-id') || '') : '';
            if (!id) continue;
            let td = tr.querySelector('.tv-pbd-chk-td');
            if (!td) {
                td = document.createElement('td');
                td.className = 'tv-pbd-chk-td';
                td.setAttribute('data-col', 'sel');
                td.innerHTML = `<input type="checkbox" class="tv-pbd-chk tv-pbd-arch-row" data-arch-id="${escHtml(id)}" aria-label="Select archived account" />`;
                tr.insertBefore(td, tr.firstChild);
            }
            const chk = td.querySelector('.tv-pbd-arch-row');
            const isSel = _selectedArchived.has(id);
            if (chk) {
                chk.checked = isSel;
                chk.onclick = (e) => {
                    e.stopPropagation();
                    _purgeConfirmArmed = false;
                    const next = Boolean(chk.checked);
                    if (e.shiftKey && _lastArchivedAnchor) rangeSelect(rowIds, _lastArchivedAnchor, id, next, _selectedArchived);
                    else if (next) _selectedArchived.add(id);
                    else _selectedArchived.delete(id);
                    _lastArchivedAnchor = id;
                    enhanceArchivedTable(panel, slot);
                };
            }
            tr.classList.toggle('tv-pbd-row-selected', isSel);
        }

        const allChk = headRow && headRow.querySelector('.tv-pbd-arch-all');
        if (allChk) {
            allChk.checked = rowIds.length > 0 && rowIds.every((id) => _selectedArchived.has(id));
            allChk.indeterminate = _selectedArchived.size > 0 && !allChk.checked;
            allChk.onchange = () => {
                _purgeConfirmArmed = false;
                if (allChk.checked) rowIds.forEach((id) => _selectedArchived.add(id));
                else _selectedArchived.clear();
                enhanceArchivedTable(panel, slot);
            };
        }

        const card = table.closest('div');
        let bar = card && card.previousElementSibling;
        if (card && (!bar || bar.getAttribute('data-tv-pbd-bar') !== 'archived')) {
            bar = document.createElement('div');
            bar.className = 'tv-pbd-bar tv-pbd-bar-arch';
            bar.setAttribute('data-tv-pbd-bar', 'archived');
            card.parentNode.insertBefore(bar, card);
        }
        if (!bar) return;

        const n = _selectedArchived.size;
        bar.style.display = n > 0 ? 'flex' : 'none';
        if (!n) return;

        bar.innerHTML = `
            <div class="tv-pbd-bar-left">
                <span class="tv-pbd-count">${n} archived selected</span>
                <button type="button" class="tv-pbd-btn" data-pbd-arch="clear">Clear</button>
            </div>
            <div class="tv-pbd-bar-right">
                <button type="button" class="tv-pbd-btn tv-pbd-btn-ok" data-pbd-arch="restore">Restore (${n})</button>
                ${_purgeConfirmArmed
                    ? `<button type="button" class="tv-pbd-btn tv-pbd-btn-danger-solid" data-pbd-arch="purge-confirm">Confirm Purge (${n})</button>
                       <button type="button" class="tv-pbd-btn" data-pbd-arch="purge-cancel">Cancel</button>`
                    : `<button type="button" class="tv-pbd-btn tv-pbd-btn-danger" data-pbd-arch="purge">Purge Permanently (${n})</button>`}
            </div>
        `;
        bar.querySelector('[data-pbd-arch="clear"]').onclick = () => { _selectedArchived.clear(); _purgeConfirmArmed = false; enhanceArchivedTable(panel, slot); };
        bar.querySelector('[data-pbd-arch="restore"]').onclick = async () => {
            if (_busy || !pt || typeof pt.restoreArchivedAccount !== 'function') return;
            _busy = true;
            const ids = Array.from(_selectedArchived);
            let ok = 0;
            for (const id of ids) {
                const r = await pt.restoreArchivedAccount(id).catch(() => null);
                if (r && r.success !== false) { ok++; _selectedArchived.delete(id); }
            }
            _busy = false;
            _purgeConfirmArmed = false;
            toast(`Restored ${ok} Paper account${ok === 1 ? '' : 's'}`, 'success');
            if (panel && typeof panel.renderOrPatch === 'function') panel.renderOrPatch('paper', true);
        };
        const pBtn = bar.querySelector('[data-pbd-arch="purge"]');
        if (pBtn) pBtn.onclick = () => { _purgeConfirmArmed = true; enhanceArchivedTable(panel, slot); };
        const pcBtn = bar.querySelector('[data-pbd-arch="purge-cancel"]');
        if (pcBtn) pcBtn.onclick = () => { _purgeConfirmArmed = false; enhanceArchivedTable(panel, slot); };
        const pfBtn = bar.querySelector('[data-pbd-arch="purge-confirm"]');
        if (pfBtn) pfBtn.onclick = async () => {
            if (_busy || !pt || typeof pt.purgeArchivedAccount !== 'function') return;
            _busy = true;
            const ids = Array.from(_selectedArchived);
            let ok = 0;
            for (const id of ids) {
                const r = await pt.purgeArchivedAccount(id).catch(() => null);
                if (r && r.success !== false) { ok++; _selectedArchived.delete(id); }
            }
            _busy = false;
            _purgeConfirmArmed = false;
            toast(`Permanently purged ${ok} archived account${ok === 1 ? '' : 's'}`, 'info');
            if (panel && typeof panel.renderOrPatch === 'function') panel.renderOrPatch('paper', true);
        };
    }

    function enhance(panel, slot, snap) {
        if (!slot || typeof document === 'undefined') return;
        injectStyles();
        enhanceActiveTable(panel, slot, snap);
        enhanceArchivedTable(panel, slot);
    }

    const api = { enhance, countAccountOpenRecords, selectEmptyIds, planBulkArchive, formatArchiveSummaryText };
    if (root) root.TVPaperBulkDelete = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
