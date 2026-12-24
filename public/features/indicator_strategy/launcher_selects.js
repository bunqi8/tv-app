/**
 * Clean, Searchable, Informative Dropdown Selectors (`window.TVLauncherSelects`)
 * ------------------------------------------------------------------------------
 * Zero `<head>` bytes, theme-aware (light + dark), zero `localStorage` writes.
 * Replaces cramped OS `<select>` elements in the Strategy Launcher modal with
 * non-truncated triggers, grouped two-line rows, badges, search, and keyboard nav.
 */
(function (root) {
    'use strict';

    const CSS_ID = 'tv-lxs-css';
    const POP_ID = 'tv-lxs-pop';
    let _activeClose = null;
    const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

    function injectStyles() {
        if (typeof document === 'undefined' || !document.head || document.getElementById(CSS_ID)) return;
        const st = document.createElement('style');
        st.id = CSS_ID;
        st.textContent = `
            .tvlxs-wrap { position:relative; width:100%; min-width:0; }
            .tvlxs-trig {
                width:100%; height:36px; padding:0 9px; border-radius:8px; box-sizing:border-box;
                border:1px solid var(--tvsl-bd); background:var(--tvsl-input); color:var(--tvsl-fg);
                display:flex; align-items:center; justify-content:space-between; gap:8px; cursor:pointer;
                font:600 12px/1 -apple-system,BlinkMacSystemFont,'SF Pro Text','Inter',Roboto,sans-serif;
                text-align:left; transition:border-color .14s, box-shadow .14s, background .14s;
            }
            .tvlxs-trig:hover { border-color:var(--tvsl-bd2,#94a3b8); }
            .tvlxs-trig[aria-expanded="true"], .tvlxs-trig:focus-visible { outline:none; border-color:#2962ff; box-shadow:0 0 0 2px rgba(41,98,255,0.16); }
            .tvlxs-tm { display:flex; align-items:center; gap:6px; min-width:0; flex:1 1 auto; overflow:hidden; }
            .tvlxs-tl { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-weight:650; }
            .tvlxs-tbadges { display:inline-flex; align-items:center; gap:4px; flex-shrink:0; }
            .tvlxs-chev { font-size:10px; color:var(--tvsl-mut); flex-shrink:0; opacity:.8; }
            .tvlxs-badge {
                display:inline-flex; align-items:center; height:18px; padding:0 6px; border-radius:999px;
                font-size:10px; font-weight:700; letter-spacing:.01em; white-space:nowrap; flex-shrink:0;
                background:rgba(100,116,139,0.12); color:var(--tvsl-mut); font-variant-numeric:tabular-nums;
            }
            .tvlxs-badge.blue { background:rgba(41,98,255,0.12); color:#2563eb; }
            .tvlxs-badge.green { background:rgba(8,153,129,0.14); color:#047857; }
            .tvlxs-badge.amber { background:rgba(217,119,6,0.15); color:#b45309; }
            .tvlxs-badge.violet { background:rgba(124,58,237,0.14); color:#6d28d9; }
            #${POP_ID} {
                position:fixed; z-index:100160; display:flex; flex-direction:column; overflow:hidden;
                border-radius:10px; border:1px solid var(--lxp-bd); background:var(--lxp-bg); color:var(--lxp-fg);
                box-shadow:0 18px 46px rgba(15,23,42,.28), 0 2px 8px rgba(15,23,42,.08);
                font-family:-apple-system,BlinkMacSystemFont,'SF Pro Text','Inter',Roboto,sans-serif;
            }
            .tvlxs-sw { padding:7px 8px; border-bottom:1px solid var(--lxp-bd); flex-shrink:0; }
            .tvlxs-in {
                width:100%; height:30px; padding:0 9px; border-radius:7px; box-sizing:border-box;
                border:1px solid var(--lxp-bd); background:var(--lxp-sub); color:var(--lxp-fg); font-size:12px; outline:none;
            }
            .tvlxs-in:focus { border-color:#2962ff; background:var(--lxp-bg); box-shadow:0 0 0 2px rgba(41,98,255,0.15); }
            .tvlxs-list { overflow-y:auto; padding:5px; flex:1 1 auto; scrollbar-width:thin; }
            .tvlxs-grp { padding:6px 8px 3px; font-size:9.5px; font-weight:800; letter-spacing:.05em; text-transform:uppercase; color:var(--lxp-mut); }
            .tvlxs-opt {
                width:100%; border:1px solid transparent; border-radius:7px; background:transparent; color:var(--lxp-fg);
                padding:7px 8px; display:flex; flex-direction:column; gap:3px; text-align:left; cursor:pointer;
                box-sizing:border-box; margin-bottom:2px; transition:background .1s, border-color .1s;
            }
            .tvlxs-opt:hover, .tvlxs-opt.is-kbd { background:var(--lxp-hov); }
            .tvlxs-opt.is-sel { background:rgba(41,98,255,0.10); border-color:rgba(41,98,255,0.38); }
            .tvlxs-o1 { display:flex; align-items:center; justify-content:space-between; gap:8px; width:100%; min-width:0; }
            .tvlxs-on { font-size:12px; font-weight:700; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; min-width:0; }
            .tvlxs-ob { display:inline-flex; align-items:center; gap:4px; flex-shrink:0; }
            .tvlxs-o2 { display:flex; align-items:center; flex-wrap:wrap; gap:5px; font-size:10.5px; color:var(--lxp-mut); font-variant-numeric:tabular-nums; }
            .tvlxs-empty { padding:16px 10px; text-align:center; font-size:11.5px; color:var(--lxp-mut); }
            .tvlxs-chk { color:#2563eb; font-weight:800; font-size:11px; flex-shrink:0; }
            .tvlxs-chip { padding:1px 5px; border-radius:4px; background:var(--lxp-sub); border:1px solid var(--lxp-bd); font-size:9.5px; font-weight:700; color:var(--lxp-mut); }
        `;
        document.head.appendChild(st);
    }

    function fmtRangeCompact(startSec, endSec) {
        const s = Number(startSec || 0), e = Number(endSec || 0);
        if (!(s > 0 && e > 0)) return '';
        const sd = new Date(s * 1000), ed = new Date(e * 1000);
        if ((e - s) >= 365 * 86400) return `${sd.getUTCFullYear()}→${ed.getUTCFullYear()}`;
        const f = new Intl.DateTimeFormat('en-US', { month: 'short', year: '2-digit', timeZone: 'UTC' });
        return `${f.format(sd)}→${f.format(ed)}`;
    }

    function shortBrokerBadge(raw) {
        const s = String(raw || '').toUpperCase();
        if (!s) return { label: '', tone: '' };
        if (s.includes('FIVEPERCENT') || s.includes('5%')) return { label: '5%ers', tone: 'amber' };
        if (s.includes('DERIV')) return { label: 'Deriv', tone: 'violet' };
        if (s.includes('FYERS')) return { label: 'FYERS', tone: 'blue' };
        if (s.includes('FUNDEDNEXT')) return { label: 'FundedNext', tone: 'green' };
        if (s.includes('CHART')) return { label: 'Chart', tone: '' };
        return { label: String(raw).slice(0, 12), tone: '' };
    }

    function closeActive() {
        if (_activeClose) {
            const fn = _activeClose;
            _activeClose = null;
            try { fn(); } catch (_) {}
        }
    }

    function renderBadgesHtml(badges) {
        return (Array.isArray(badges) ? badges : [])
            .filter((b) => b && b.label)
            .map((b) => `<span class="tvlxs-badge ${esc(b.tone || '')}">${esc(b.label)}</span>`)
            .join('');
    }

    /**
     * Mounts a rich searchable dropdown inside `wrapEl` (or returns element).
     * Item shape: { value, label, sub?, badges?: [{label, tone}], chips?: string[], group?, search?, triggerBadges?: [{label, tone}] }
     */
    function createRichSelect(opts = {}) {
        injectStyles();
        let items = Array.isArray(opts.items) ? opts.items.slice() : [];
        let value = opts.value !== undefined ? String(opts.value) : (items[0]?.value != null ? String(items[0].value) : '');
        const dark = Boolean(opts.isDark);
        const wrap = document.createElement('div');
        wrap.className = 'tvlxs-wrap';
        const trig = document.createElement('button');
        trig.type = 'button';
        trig.className = 'tvlxs-trig';
        if (opts.id) trig.id = opts.id;
        trig.setAttribute('aria-haspopup', 'listbox');
        trig.setAttribute('aria-expanded', 'false');
        wrap.appendChild(trig);

        const paintTrigger = () => {
            const cur = items.find((x) => String(x.value) === value) || items[0] || null;
            const tb = cur ? (cur.triggerBadges || cur.badges || []).slice(0, opts.maxTriggerBadges || 2) : [];
            trig.innerHTML = `<span class="tvlxs-tm"><span class="tvlxs-tl">${esc(cur ? cur.label : (opts.placeholder || 'Select…'))}</span><span class="tvlxs-tbadges">${renderBadgesHtml(tb)}</span></span><span class="tvlxs-chev">▾</span>`;
            trig.title = cur ? [cur.label, cur.sub].filter(Boolean).join(' — ') : '';
        };

        const setItems = (nextItems, nextVal) => {
            items = Array.isArray(nextItems) ? nextItems.slice() : [];
            if (nextVal !== undefined) value = String(nextVal);
            else if (!items.some((x) => String(x.value) === value)) value = items[0]?.value != null ? String(items[0].value) : '';
            paintTrigger();
        };

        const setValue = (nextVal, fire = false) => {
            value = String(nextVal ?? '');
            paintTrigger();
            if (fire && typeof opts.onChange === 'function') opts.onChange(value, items.find((x) => String(x.value) === value) || null);
        };

        const open = () => {
            if (trig.getAttribute('aria-expanded') === 'true') { closeActive(); return; }
            closeActive();
            const pop = document.createElement('div');
            pop.id = POP_ID;
            pop.setAttribute('role', 'listbox');
            pop.style.cssText = dark
                ? '--lxp-bg:#1b202b;--lxp-sub:#131722;--lxp-fg:#e2e8f0;--lxp-mut:#94a3b8;--lxp-bd:#313746;--lxp-hov:#252c3b;'
                : '--lxp-bg:#ffffff;--lxp-sub:#f1f5f9;--lxp-fg:#0f172a;--lxp-mut:#64748b;--lxp-bd:#cbd5e1;--lxp-hov:#f1f5f9;';
            const showSearch = opts.searchable !== false && items.length >= (opts.searchThreshold || 5);
            pop.innerHTML = `${showSearch ? `<div class="tvlxs-sw"><input type="text" class="tvlxs-in" placeholder="${esc(opts.searchPlaceholder || 'Search…')}" /></div>` : ''}<div class="tvlxs-list"></div>`;
            document.body.appendChild(pop);
            trig.setAttribute('aria-expanded', 'true');

            const r = trig.getBoundingClientRect();
            const vw = root.innerWidth || 1200, vh = root.innerHeight || 800;
            const popW = Math.min(Math.max(r.width, Number(opts.minPopWidth || 260)), vw - 20);
            const left = Math.max(10, Math.min(r.left, vw - popW - 10));
            const below = vh - r.bottom - 14;
            const above = r.top - 14;
            const openUp = below < 220 && above > below;
            const maxH = Math.max(160, Math.min(340, openUp ? above : below));
            pop.style.width = `${popW}px`;
            pop.style.left = `${left}px`;
            pop.style.maxHeight = `${maxH}px`;
            if (openUp) { pop.style.bottom = `${vh - r.top + 5}px`; pop.style.top = 'auto'; }
            else { pop.style.top = `${r.bottom + 5}px`; pop.style.bottom = 'auto'; }

            const listEl = pop.querySelector('.tvlxs-list');
            const searchIn = pop.querySelector('.tvlxs-in');
            let kbdIdx = Math.max(0, items.findIndex((x) => String(x.value) === value));
            let vis = items.slice();

            const render = (q = '') => {
                const ql = String(q || '').trim().toLowerCase();
                vis = ql ? items.filter((x) => `${x.label} ${x.sub || ''} ${x.search || ''} ${(x.chips || []).join(' ')} ${(x.badges || []).map((b) => b.label).join(' ')}`.toLowerCase().includes(ql)) : items.slice();
                if (!vis.length) { listEl.innerHTML = `<div class="tvlxs-empty">${esc(opts.emptyText || 'No matches')}</div>`; return; }
                if (kbdIdx >= vis.length) kbdIdx = 0;
                let lastGrp = null, html = '';
                vis.forEach((it, idx) => {
                    if (it.group && it.group !== lastGrp) {
                        lastGrp = it.group;
                        html += `<div class="tvlxs-grp">${esc(it.group)}</div>`;
                    }
                    const sel = String(it.value) === value;
                    html += `<button type="button" role="option" aria-selected="${sel ? 'true' : 'false'}" class="tvlxs-opt${sel ? ' is-sel' : ''}${idx === kbdIdx ? ' is-kbd' : ''}" data-idx="${idx}">
                        <span class="tvlxs-o1"><span class="tvlxs-on">${esc(it.label)}</span><span class="tvlxs-ob">${renderBadgesHtml(it.badges)}${sel ? '<span class="tvlxs-chk">✓</span>' : ''}</span></span>
                        ${(it.sub || (it.chips && it.chips.length)) ? `<span class="tvlxs-o2">${it.sub ? `<span>${esc(it.sub)}</span>` : ''}${(it.chips || []).map((c) => `<span class="tvlxs-chip">${esc(c)}</span>`).join('')}</span>` : ''}
                    </button>`;
                });
                listEl.innerHTML = html;
                listEl.querySelectorAll('.tvlxs-opt').forEach((btn) => {
                    btn.onclick = (e) => {
                        e.stopPropagation();
                        const chosen = vis[Number(btn.getAttribute('data-idx'))];
                        closeActive();
                        if (chosen) setValue(chosen.value, true);
                    };
                });
            };
            render('');
            const onDocDown = (e) => { if (!pop.contains(e.target) && !trig.contains(e.target)) closeActive(); };
            const onKey = (e) => {
                if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeActive(); trig.focus(); }
                else if (e.key === 'ArrowDown' && vis.length) { e.preventDefault(); kbdIdx = (kbdIdx + 1) % vis.length; render(searchIn?.value || ''); listEl.querySelector('.is-kbd')?.scrollIntoView?.({ block: 'nearest' }); }
                else if (e.key === 'ArrowUp' && vis.length) { e.preventDefault(); kbdIdx = (kbdIdx - 1 + vis.length) % vis.length; render(searchIn?.value || ''); listEl.querySelector('.is-kbd')?.scrollIntoView?.({ block: 'nearest' }); }
                else if (e.key === 'Enter' && vis[kbdIdx]) { e.preventDefault(); const chosen = vis[kbdIdx]; closeActive(); setValue(chosen.value, true); }
            };
            document.addEventListener('pointerdown', onDocDown, true);
            document.addEventListener('keydown', onKey, true);
            if (searchIn) { searchIn.oninput = () => { kbdIdx = 0; render(searchIn.value); }; setTimeout(() => { try { searchIn.focus(); } catch (_) {} }, 10); }
            _activeClose = () => {
                document.removeEventListener('pointerdown', onDocDown, true);
                document.removeEventListener('keydown', onKey, true);
                trig.setAttribute('aria-expanded', 'false');
                pop.remove();
            };
        };

        trig.onclick = (e) => { e.stopPropagation(); open(); };
        paintTrigger();
        return { el: wrap, getValue: () => value, setValue, setItems, getSelected: () => items.find((x) => String(x.value) === value) || null };
    }

    const api = { injectStyles, fmtRangeCompact, shortBrokerBadge, closeActive, createRichSelect };
    if (root) root.TVLauncherSelects = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
