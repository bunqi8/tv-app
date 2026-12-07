/**
 * Branch Preview Switcher for Rapid Non-Main Development (Lazy-Loaded Post-Chart-Ready)
 */
(function (window) {
    'use strict';

    if (window.TVBranchSwitcher) return;

    function getProdRootBase() {
        const appBase = (typeof window !== 'undefined' && window.TV_APP_BASE) ? String(window.TV_APP_BASE) : '';
        if (appBase.includes('/previews/')) return appBase.split('/previews/')[0] + '/';
        return appBase;
    }

    class BranchSwitcher {
        constructor() {
            this.previews = [];
            this._lastFetchMs = 0;
        }

        async fetchPreviews(force = false) {
            const now = Date.now();
            if (!force && this.previews.length > 0 && (now - this._lastFetchMs) < 15000) {
                return this.previews;
            }
            try {
                const rootBase = getProdRootBase();
                const res = await fetch(`${rootBase}previews.json?_=${now}`, { cache: 'no-store' }).catch(() => null);
                if (res && res.ok) {
                    const arr = await res.json().catch(() => null);
                    if (Array.isArray(arr)) {
                        this.previews = arr;
                        this._lastFetchMs = now;
                    }
                }
            } catch (_) {}
            return this.previews;
        }

        renderSectionHtml(activeBranch, esc) {
            const curPreview = (typeof window !== 'undefined' && window.TV_APP_PREVIEW) ? String(window.TV_APP_PREVIEW) : '';
            const opts = (this.previews || []).map((pr) => {
                const sel = (curPreview === pr.slug || activeBranch === pr.branch) ? 'selected' : '';
                return `<option value="${esc(pr.slug)}" ${sel}>${esc(pr.branch)} (${esc(pr.short_sha || '')})</option>`;
            }).join('');
            const fallbackOpt = (curPreview && !(this.previews || []).some((p) => p.slug === curPreview))
                ? `<option value="${esc(curPreview)}" selected>${esc(activeBranch)}</option>`
                : '';

            return `
                <span style="color:#8b949e;">Branch Preview:</span>
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                    <select id="tv-commit-branch-sel" style="background:#131722;color:#e5e7eb;border:1px solid #363c4e;border-radius:5px;padding:3px 6px;font-size:11px;cursor:pointer;max-width:210px;">
                        <option value="" ${activeBranch === 'main' ? 'selected' : ''}>main (Production)</option>
                        ${opts}
                        ${fallbackOpt}
                    </select>
                    <button id="tv-commit-branch-apply" type="button" style="background:#2962ff;color:#ffffff;border:none;border-radius:4px;padding:3px 8px;font-size:10.5px;font-weight:700;cursor:pointer;">Switch</button>
                </div>
            `;
        }

        bindEvents() {
            const btn = typeof document !== 'undefined' ? document.getElementById('tv-commit-branch-apply') : null;
            if (!btn) return;
            btn.onclick = () => {
                const sel = document.getElementById('tv-commit-branch-sel');
                const slug = sel ? String(sel.value || '').trim() : '';
                try {
                    localStorage.removeItem('tv_app_ver');
                    if (slug) localStorage.setItem('tv_app_preview_branch', slug);
                    else localStorage.removeItem('tv_app_preview_branch');
                    const url = new URL(window.location.href);
                    if (slug) url.searchParams.set('tv_preview', slug);
                    else url.searchParams.delete('tv_preview');
                    window.location.href = url.toString();
                } catch (_) {
                    window.location.reload();
                }
            };
        }
    }

    window.TVBranchSwitcher = new BranchSwitcher();
})(window);
