/**
 * Shared Broker Modal UI Kit (`window.TVBrokerUIKit`)
 * Matches TradingView Indicators modal button hierarchy, hover/active feel,
 * calm minimal surfaces, crisp SVG icons, and mobile full-bleed responsive sheets.
 */
(function initBrokerUiKit(global) {
    'use strict';

    const FONT_STACK = "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Trebuchet MS', Roboto, Ubuntu, sans-serif";

    const SVG = Object.freeze({
        users: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
        bolt: '<svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor" aria-hidden="true"><path d="M13 2 4 14h6.5l-1.5 8L20 10h-6.5L13 2Z"/></svg>',
        refresh: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>',
        edit: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
        trash: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4h6v2"/></svg>',
        key: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="7.5" cy="15.5" r="4.5"/><path d="m11 12 8.5-8.5M16 7l2.5 2.5"/></svg>',
        globe: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>',
        lock: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>',
        plus: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
        close: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>',
        eye: '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>',
        copy: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
        settings: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/></svg>',
        book: '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>',
        external: '<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>',
        csv: '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 2.5v7.5M5.2 7.5 8 10.3l2.8-2.8M3 13h10"/></svg>',
    });

    function buildFyersCss(theme) {
        const isDark = Boolean(theme && theme.isDark);
        const bg = (theme && theme.bg) || (isDark ? '#1e222d' : '#ffffff');
        const cardBg = (theme && theme.cardBg) || (isDark ? '#131722' : '#f8fafc');
        const subtleSurface = isDark ? '#252936' : '#ffffff';
        const hoverBg = isDark ? '#2a2f3d' : '#f0f3fa';
        const border = (theme && theme.border) || (isDark ? '#2a2e39' : '#e0e3eb');
        const borderHover = isDark ? '#3c4355' : '#cbd5e1';
        const text = (theme && theme.text) || (isDark ? '#d1d4dc' : '#131722');
        const textMuted = (theme && theme.textMuted) || (isDark ? '#868993' : '#64748b');
        const primary = (theme && theme.primary) || '#2962FF';
        const primarySoft = isDark ? 'rgba(41, 98, 255, 0.14)' : '#eff6ff';
        const primaryBorder = isDark ? 'rgba(41, 98, 255, 0.34)' : '#bfdbfe';
        const primaryInk = isDark ? '#60a5fa' : '#1d4ed8';
        const dangerSoft = isDark ? 'rgba(242, 54, 69, 0.14)' : '#fef2f2';
        const dangerBorder = isDark ? 'rgba(242, 54, 69, 0.34)' : '#fecaca';
        const dangerInk = '#ef4444';

        return `
            #broker-manager-modal, #broker-manager-modal *, #broker-manager-modal *::before, #broker-manager-modal *::after {
                box-sizing: border-box !important;
            }
            .tv-bm-shell {
                background: ${bg}; color: ${text}; border: 1px solid ${border};
                border-radius: 12px; width: 640px; max-width: 95vw; max-height: 90vh;
                display: flex; flex-direction: column; overflow: hidden;
                box-shadow: 0 16px 48px rgba(0,0,0,0.22); font-family: ${FONT_STACK};
            }
            .tv-bm-header {
                display: flex; align-items: center; justify-content: space-between;
                padding: 12px 16px; background: ${bg}; gap: 10px; flex-shrink: 0;
            }
            .tv-bm-tabs {
                display: flex; align-items: center; gap: 4px; padding: 0 16px 10px 16px;
                border-bottom: 1px solid ${border}; background: ${bg};
                overflow-x: auto; scrollbar-width: none; -webkit-overflow-scrolling: touch; flex-shrink: 0;
            }
            .tv-bm-tabs::-webkit-scrollbar { display: none; }
            .tv-bm-tab {
                border: 1px solid transparent; border-radius: 8px; padding: 6px 11px;
                font-size: 12px; font-weight: 600; cursor: pointer; background: transparent;
                color: ${textMuted}; display: inline-flex; align-items: center; gap: 6px;
                white-space: nowrap; flex-shrink: 0; transition: all 0.12s ease; user-select: none;
                font-family: inherit; touch-action: manipulation;
            }
            .tv-bm-tab:hover { background: ${hoverBg}; color: ${text}; }
            .tv-bm-tab.is-active {
                background: ${cardBg}; color: ${primary}; border-color: ${border};
                box-shadow: 0 1px 3px rgba(0,0,0,0.05);
            }
            .tv-bm-body {
                padding: 14px 16px; overflow-y: auto; overflow-x: hidden; flex: 1;
                -webkit-overflow-scrolling: touch; touch-action: pan-y;
            }
            .tv-bm-body::-webkit-scrollbar { width: 6px; }
            .tv-bm-body::-webkit-scrollbar-thumb { background: ${isDark ? 'rgba(134,137,147,0.35)' : '#d1d4dc'}; border-radius: 3px; }
            .tv-bm-btn {
                display: inline-flex; align-items: center; justify-content: center; gap: 5px;
                height: 28px; padding: 0 10px; border-radius: 6px; font-size: 11.5px; font-weight: 600;
                cursor: pointer; border: 1px solid ${border}; background: ${subtleSurface}; color: ${textMuted};
                transition: background-color 0.12s ease, border-color 0.12s ease, color 0.12s ease;
                white-space: nowrap; font-family: inherit; user-select: none;
                touch-action: manipulation; outline: none; text-decoration: none;
            }
            .tv-bm-btn:hover:not(:disabled) { background: ${hoverBg}; color: ${text}; border-color: ${borderHover}; }
            .tv-bm-btn:disabled { opacity: 0.55; cursor: not-allowed; }
            .tv-bm-btn-primary {
                background: ${primarySoft}; color: ${primaryInk}; border-color: ${primaryBorder};
            }
            .tv-bm-btn-primary:hover:not(:disabled) {
                background: ${primary}; color: #ffffff; border-color: ${primary};
            }
            .tv-bm-btn-solid {
                background: ${primary}; color: #ffffff; border-color: ${primary};
            }
            .tv-bm-btn-solid:hover:not(:disabled) {
                background: #1e53e5; border-color: #1e53e5; color: #ffffff;
            }
            .tv-bm-btn-danger {
                width: 28px; padding: 0; color: ${textMuted};
            }
            .tv-bm-btn-danger:hover:not(:disabled) {
                background: ${dangerSoft}; color: ${dangerInk}; border-color: ${dangerBorder};
            }
            .tv-bm-btn-close {
                width: 28px; height: 28px; padding: 0; border-radius: 6px; border: 1px solid transparent;
                background: transparent; color: ${textMuted}; cursor: pointer; display: inline-flex;
                align-items: center; justify-content: center; transition: all 0.12s ease;
            }
            .tv-bm-btn-close:hover { background: ${hoverBg}; color: ${text}; border-color: ${border}; }
            .tv-bm-card {
                background: ${isDark ? '#181c27' : '#ffffff'}; border: 1px solid ${border};
                border-radius: 9px; padding: 12px 14px; margin-bottom: 10px;
                transition: border-color 0.12s ease, background-color 0.12s ease;
            }
            .tv-bm-card:hover { border-color: ${borderHover}; }
            .tv-bm-card.is-active { border-color: rgba(41,98,255,0.45); }
            .tv-bm-acc-top {
                display: flex; align-items: center; justify-content: space-between;
                gap: 10px; margin-bottom: 10px; flex-wrap: wrap;
            }
            .tv-bm-acc-actions {
                display: flex; align-items: center; gap: 5px; flex-shrink: 0; flex-wrap: wrap;
            }
            .tv-bm-token-list {
                background: ${cardBg}; border: 1px solid ${border}; border-radius: 7px; overflow: hidden;
            }
            .tv-bm-token-row {
                display: flex; justify-content: space-between; align-items: center; gap: 8px;
                padding: 7px 11px; border-bottom: 1px solid ${border}; font-size: 11.5px; flex-wrap: wrap;
            }
            .tv-bm-token-row:last-child { border-bottom: none; }
            .tv-bm-input {
                width: 100%; height: 34px; padding: 6px 10px; border-radius: 6px; font-size: 12.5px;
                background: ${theme.inputBg || bg}; color: ${theme.inputText || text};
                border: 1px solid ${theme.inputBorder || border}; outline: none; transition: border-color 0.12s ease;
            }
            .tv-bm-input:focus { border-color: ${primary}; }
            @media (max-width: 768px) {
                #broker-manager-modal { padding: 0 !important; align-items: stretch !important; justify-content: stretch !important; }
                .tv-bm-shell {
                    width: 100% !important; max-width: 100% !important; height: 100% !important; max-height: 100% !important;
                    border-radius: 0 !important; border: none !important; box-shadow: none !important;
                }
                .tv-bm-header { padding: max(11px, env(safe-area-inset-top, 0px)) 14px 8px 14px; }
                .tv-bm-tabs { padding: 0 12px 8px 12px; gap: 6px; }
                .tv-bm-body { padding: 12px 12px max(16px, env(safe-area-inset-bottom, 0px)) 12px; }
                .tv-bm-card { padding: 11px 12px; }
                .tv-bm-acc-actions {
                    width: 100%; flex-wrap: wrap; gap: 5px; padding-top: 4px;
                }
                .tv-bm-btn { height: 30px; padding: 0 10px; font-size: 11.5px; flex-shrink: 0; }
                .tv-bm-btn-danger { width: 31px; padding: 0; }
                .tv-bm-input { height: 38px; font-size: 14px; }
            }
        `;
    }

    const DEFAULT_PAGE_SIZES = [50, 100, 200, 500];

    function paginate(items, rawPage = 1, rawPageSize = 100) {
        const arr = Array.isArray(items) ? items : [];
        const total = arr.length;
        const pageSize = Math.max(10, Math.min(1000, Number(rawPageSize) || 100));
        const totalPages = Math.max(1, Math.ceil(total / pageSize));
        const page = Math.max(1, Math.min(totalPages, Math.floor(Number(rawPage) || 1)));
        const start = total ? (page - 1) * pageSize : 0;
        const end = Math.min(total, start + pageSize);
        return { rows: arr.slice(start, end), total, page, pageSize, totalPages, start, end };
    }

    function buildPageList(page, totalPages) {
        if (totalPages <= 7) return Array.from({ length: totalPages }, (_, i) => i + 1);
        const set = new Set([1, totalPages, page, page - 1, page + 1]);
        if (page <= 3) { set.add(2); set.add(3); set.add(4); }
        if (page >= totalPages - 2) { set.add(totalPages - 1); set.add(totalPages - 2); set.add(totalPages - 3); }
        const nums = Array.from(set).filter((n) => n >= 1 && n <= totalPages).sort((a, b) => a - b);
        const out = [];
        for (let i = 0; i < nums.length; i++) {
            if (i > 0 && nums[i] - nums[i - 1] > 1) out.push('…');
            out.push(nums[i]);
        }
        return out;
    }

    function renderPaginationHtml(pgKey, pg, theme = {}, sizes = DEFAULT_PAGE_SIZES) {
        const total = Number(pg?.total || 0);
        const pageSize = Number(pg?.pageSize || 100);
        if (total <= Math.min(...sizes) && Number(pg?.page || 1) === 1) return '';
        const page = Number(pg?.page || 1), totalPages = Math.max(1, Number(pg?.totalPages || 1));
        const from = total ? Number(pg?.start || 0) + 1 : 0, to = Number(pg?.end || 0);
        const brd = theme.border || '#e0e3eb', bg = theme.subBg || theme.cardBg || 'transparent';
        const txt = theme.text || '#131722', mut = theme.muted || theme.textMuted || '#787b86', acc = theme.accent || theme.primary || '#2962FF';
        const btnCss = (on, dis) => `height:24px;min-block-size:24px;min-width:24px;padding:0 7px;border-radius:5px;border:1px solid ${on ? acc : brd};background:${on ? acc : 'transparent'};color:${on ? '#fff' : (dis ? mut : txt)};font-size:11px;font-weight:${on ? 700 : 600};cursor:${dis ? 'not-allowed' : 'pointer'};opacity:${dis ? '0.45' : '1'};font-variant-numeric:tabular-nums;`;
        const sizeOpts = (sizes.includes(pageSize) ? sizes : [...sizes, pageSize].sort((a, b) => a - b))
            .map((sz) => `<option value="${sz}"${sz === pageSize ? ' selected' : ''}>${sz}/pg</option>`).join('');
        const navHtml = totalPages > 1 ? (
            `<button type="button" class="tv-bp-pg-btn" data-pg-key="${pgKey}" data-pg-to="1"${page <= 1 ? ' disabled' : ''} style="${btnCss(false, page <= 1)}" title="First page">«</button>`
            + `<button type="button" class="tv-bp-pg-btn" data-pg-key="${pgKey}" data-pg-to="${page - 1}"${page <= 1 ? ' disabled' : ''} style="${btnCss(false, page <= 1)}" title="Previous page">‹</button>`
            + buildPageList(page, totalPages).map((item) => item === '…'
                ? `<span style="color:${mut};padding:0 2px;font-size:11px;">…</span>`
                : `<button type="button" class="tv-bp-pg-btn" data-pg-key="${pgKey}" data-pg-to="${item}" style="${btnCss(item === page, false)}">${item}</button>`
            ).join('')
            + `<button type="button" class="tv-bp-pg-btn" data-pg-key="${pgKey}" data-pg-to="${page + 1}"${page >= totalPages ? ' disabled' : ''} style="${btnCss(false, page >= totalPages)}" title="Next page">›</button>`
            + `<button type="button" class="tv-bp-pg-btn" data-pg-key="${pgKey}" data-pg-to="${totalPages}"${page >= totalPages ? ' disabled' : ''} style="${btnCss(false, page >= totalPages)}" title="Last page">»</button>`
            + (totalPages > 7 ? `<input type="number" class="tv-bp-pg-jump" data-pg-key="${pgKey}" data-pg-max="${totalPages}" min="1" max="${totalPages}" placeholder="${page}/${totalPages}" title="Jump to page (Enter)" style="width:52px;height:24px;padding:0 5px;border-radius:5px;border:1px solid ${brd};background:${theme.bg || 'transparent'};color:${txt};font-size:11px;text-align:center;font-variant-numeric:tabular-nums;" />` : '')
        ) : '';
        return `<div class="tv-bp-pager" data-pg-key="${pgKey}" style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 12px;border-top:1px solid ${brd};background:${bg};font-size:11px;flex-wrap:wrap;">`
            + `<span style="display:inline-flex;align-items:center;gap:8px;color:${mut};font-variant-numeric:tabular-nums;flex-wrap:wrap;">`
            + `<span><strong style="color:${txt};">${from.toLocaleString()}–${to.toLocaleString()}</strong> of <strong style="color:${txt};">${total.toLocaleString()}</strong></span>`
            + `<select class="tv-bp-pg-size" data-pg-key="${pgKey}" aria-label="Rows per page" style="height:24px;padding:0 4px;border-radius:5px;border:1px solid ${brd};background:${theme.bg || 'transparent'};color:${txt};font-size:11px;cursor:pointer;">${sizeOpts}</select>`
            + `</span>`
            + (navHtml ? `<span style="display:inline-flex;align-items:center;gap:4px;flex-wrap:wrap;">${navHtml}</span>` : '')
            + `</div>`;
    }

    function bindPagination(root, onChange) {
        if (!root || typeof onChange !== 'function') return;
        root.querySelectorAll('.tv-bp-pg-btn').forEach((btn) => {
            btn.onclick = () => {
                if (btn.disabled) return;
                const key = btn.getAttribute('data-pg-key') || '';
                const to = Math.max(1, parseInt(btn.getAttribute('data-pg-to') || '1', 10) || 1);
                onChange(key, { page: to });
            };
        });
        root.querySelectorAll('.tv-bp-pg-size').forEach((sel) => {
            sel.onchange = () => {
                const key = sel.getAttribute('data-pg-key') || '';
                const sz = Math.max(10, parseInt(sel.value || '100', 10) || 100);
                onChange(key, { pageSize: sz, page: 1 });
            };
        });
        root.querySelectorAll('.tv-bp-pg-jump').forEach((inp) => {
            const go = () => {
                const key = inp.getAttribute('data-pg-key') || '';
                const max = Math.max(1, parseInt(inp.getAttribute('data-pg-max') || '1', 10) || 1);
                const to = Math.max(1, Math.min(max, parseInt(inp.value || '1', 10) || 1));
                onChange(key, { page: to });
            };
            inp.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } };
            inp.onchange = go;
        });
    }

    function renderTablePagerHtml(shown, total, moreCls, allCls, theme = {}) {
        const s = Number(shown || 0), t = Number(total || 0);
        if (!(t > s)) return '';
        const rem = t - s, step = Math.min(500, rem);
        const brd = theme.border || '#e0e3eb', bg = theme.subBg || theme.cardBg || 'transparent';
        const txt = theme.text || '#131722', mut = theme.muted || theme.textMuted || '#787b86', acc = theme.accent || theme.primary || '#2962FF';
        return `<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 12px;border-top:1px solid ${brd};background:${bg};font-size:11px;flex-wrap:wrap;">`
            + `<span style="color:${mut};font-variant-numeric:tabular-nums;">Showing <strong style="color:${txt};">${s.toLocaleString()}</strong> of <strong style="color:${txt};">${t.toLocaleString()}</strong></span>`
            + `<span style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;">`
            + `<button type="button" class="tv-bp-btn ${moreCls}" style="height:24px;min-block-size:24px;padding:0 9px;background:rgba(41,98,255,0.1);color:${acc};border-color:rgba(41,98,255,0.3);font-size:11px;">+ Show ${step.toLocaleString()} More</button>`
            + `<button type="button" class="tv-bp-btn ${allCls}" style="height:24px;min-block-size:24px;padding:0 9px;background:transparent;color:${txt};border-color:${brd};font-size:11px;">Show All (${t.toLocaleString()})</button>`
            + `</span></div>`;
    }

    function csvCell(v) {
        const s = v === null || v === undefined ? '' : String(v);
        return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    }

    function buildCsv(headers, rows) {
        const lines = [];
        if (Array.isArray(headers) && headers.length) lines.push(headers.map(csvCell).join(','));
        for (const r of (Array.isArray(rows) ? rows : [])) {
            lines.push((Array.isArray(r) ? r : []).map(csvCell).join(','));
        }
        return lines.join('\r\n');
    }

    function downloadCsv(filename, headers, rows) {
        if (typeof document === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined') return false;
        const text = buildCsv(headers, rows);
        const blob = new Blob([text], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = String(filename || 'export.csv').replace(/[^A-Za-z0-9._-]+/g, '_');
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => { try { URL.revokeObjectURL(url); } catch (_) {} }, 1500);
        return true;
    }

    global.TVBrokerUIKit = { FONT_STACK, SVG, buildFyersCss, paginate, renderPaginationHtml, bindPagination, renderTablePagerHtml, csvCell, buildCsv, downloadCsv };
})(typeof window !== 'undefined' ? window : globalThis);
