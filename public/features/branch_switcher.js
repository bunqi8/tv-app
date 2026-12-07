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

    function getBackendRepoSlug(be) {
        const raw = (be && be.repo) ? String(be.repo).trim() : 'mt5-bridge-server';
        if (raw.includes('/')) return raw;
        const feRepo = (typeof window !== 'undefined' && window.TV_APP_REPO) ? String(window.TV_APP_REPO) : 'bunqi8/tv-app';
        const owner = feRepo.includes('/') ? feRepo.split('/')[0] : 'bunqi8';
        return `${owner}/${raw}`;
    }

    class BranchSwitcher {
        constructor() {
            this.previews = [];
            this._lastFetchMs = 0;
            this.backendRemote = null;
            this._backendFetchKey = '';
            this._backendFetchMs = 0;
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

        async fetchBackendRemoteCommit(be, tokens = [], force = false) {
            if (!be || !be.branch) return null;
            const branch = String(be.branch).trim();
            const repoSlug = getBackendRepoSlug(be);
            const key = `${repoSlug}:${branch}`;
            const now = Date.now();
            if (!force && this.backendRemote && this._backendFetchKey === key && (now - this._backendFetchMs) < 45000) {
                return this.backendRemote;
            }
            const candidates = (Array.isArray(tokens) && tokens.length > 0) ? tokens : [null];
            for (const tok of candidates) {
                const headers = { Accept: 'application/vnd.github+json' };
                if (tok) headers.Authorization = `Bearer ${tok}`;
                try {
                    const res = await fetch(
                        `https://api.github.com/repos/${repoSlug}/commits/${encodeURIComponent(branch)}?_=${now}`,
                        { headers, cache: 'no-store' }
                    ).catch(() => null);
                    if (res && res.ok) {
                        const c = await res.json().catch(() => null);
                        if (c && c.sha) {
                            const msgLines = String((c.commit && c.commit.message) || '').split('\n');
                            this.backendRemote = {
                                repo: repoSlug,
                                branch,
                                sha: c.sha,
                                short_sha: String(c.sha).slice(0, 7),
                                committed_at: (c.commit && ((c.commit.committer && c.commit.committer.date) || (c.commit.author && c.commit.author.date))) || '',
                                message: msgLines[0] || '',
                                html_url: c.html_url || `https://github.com/${repoSlug}/commit/${c.sha}`
                            };
                            this._backendFetchKey = key;
                            this._backendFetchMs = now;
                            return this.backendRemote;
                        }
                    }
                    if (tok && res && (res.status === 401 || res.status === 403 || res.status === 404)) {
                        continue;
                    }
                    break;
                } catch (_) {
                    break;
                }
            }
            return this.backendRemote && this.backendRemote.branch === branch ? this.backendRemote : null;
        }

        renderBackendExtrasHtml(be, activeFeBranch, helpers = {}) {
            if (!be || !be.short_sha) return '';
            const esc = helpers.esc || ((s) => String(s || ''));
            const formatAge = helpers.formatAge || (() => '');
            const formatLocalTime = helpers.formatLocalTime || (() => '');
            const beBranch = String(be.branch || 'main');
            const feBranch = String(activeFeBranch || 'main');
            const isMismatch = Boolean(feBranch && beBranch && feBranch !== beBranch);
            const r = (this.backendRemote && this.backendRemote.branch === beBranch) ? this.backendRemote : null;
            const behind = Boolean(r && r.sha && be.sha && r.sha !== be.sha);

            let remoteRow = '';
            if (r) {
                const syncBadge = behind
                    ? '<span style="margin-left:5px;color:#fbbf24;font-weight:700;">Behind remote · restart needed</span>'
                    : '<span style="margin-left:5px;color:#34d399;font-weight:700;">✓ Up to date</span>';
                remoteRow = `
                    <span style="color:#8b949e;">GitHub (${esc(beBranch)}):</span>
                    <div style="min-width:0;overflow-wrap:anywhere;">
                        <a href="${esc(r.html_url)}" target="_blank" rel="noopener noreferrer" style="color:#60a5fa;font-family:monospace;font-weight:700;text-decoration:none;">${esc(r.short_sha)}</a>
                        ${syncBadge}
                        <span style="color:#9ca3af;margin-left:5px;">${r.committed_at ? `${esc(formatAge(r.committed_at))} (${esc(formatLocalTime(r.committed_at))})` : ''}</span>
                        ${(behind && r.message) ? `<div style="color:#9ca3af;font-size:10.5px;margin-top:2px;line-height:1.35;white-space:normal;word-break:break-word;">${esc(r.message)}</div>` : ''}
                    </div>
                `;
            }
            const mismatchBanner = isMismatch
                ? `<div style="grid-column:1 / -1;margin-top:3px;padding:4px 7px;border-radius:5px;background:rgba(245,158,11,0.12);border:1px solid rgba(245,158,11,0.38);color:#fbbf24;font-size:10.5px;line-height:1.35;">⚠ Branch mismatch: Frontend is on <b>${esc(feBranch)}</b> while Bridge is on <b>${esc(beBranch)}</b>.</div>`
                : '';

            return remoteRow + mismatchBanner;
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
