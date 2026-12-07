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
                    ? '<span style="margin-left:5px;color:var(--p-warn,#d97706);font-weight:600;">Behind remote</span>'
                    : '<span style="margin-left:5px;color:var(--p-ok,#089981);font-weight:600;">✓ Synced</span>';
                remoteRow = `
                    <span class="cbs-k" style="color:var(--p-mut,#6a6d78);">Remote:</span>
                    <div class="cbs-v">
                        <a href="${esc(r.html_url)}" target="_blank" rel="noopener noreferrer" style="color:var(--p-acc,#2962ff);font-family:monospace;font-weight:700;text-decoration:none;">${esc(r.short_sha)}</a>
                        ${syncBadge}
                        <span style="color:var(--p-mut,#6a6d78);margin-left:4px;">${r.committed_at ? esc(formatAge(r.committed_at)) : ''}</span>
                    </div>
                `;
            }
            const mismatchBanner = isMismatch
                ? `<div style="grid-column:1 / -1;margin-top:4px;padding:6px 8px;border-radius:5px;background:#fffbeb;border:1px solid #fde68a;color:#92400e;font-size:10.5px;line-height:1.4;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                    <span>Mismatch: UI <b>${esc(feBranch)}</b> · Bridge <b>${esc(beBranch)}</b></span>
                    <button type="button" class="tv-bs-match-ui-btn cbs-btn" data-branch="${esc(beBranch)}" style="background:#f59e0b;color:#111827;border-color:#f59e0b;">Switch → ${esc(beBranch)}</button>
                   </div>`
                : '';

            return remoteRow + mismatchBanner;
        }

        branchToSlug(branch) {
            const raw = String(branch || '').trim();
            if (!raw || /^(main|prod|default|clear)$/i.test(raw)) return '';
            const hit = (this.previews || []).find((p) => p && p.branch === raw);
            if (hit && hit.slug) return String(hit.slug);
            return raw.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
        }

        switchToSlug(slug) {
            const clean = String(slug || '').trim();
            try {
                localStorage.removeItem('tv_app_ver');
                if (clean) localStorage.setItem('tv_app_preview_branch', clean);
                else localStorage.removeItem('tv_app_preview_branch');
                const url = new URL(window.location.href);
                if (clean) url.searchParams.set('tv_preview', clean);
                else url.searchParams.delete('tv_preview');
                window.location.href = url.toString();
            } catch (_) {
                window.location.reload();
            }
        }

        switchToBranch(branch) {
            this.switchToSlug(this.branchToSlug(branch));
        }

        getMismatchState(monitor, feBranch, loaded, be) {
            if (!be || !be.short_sha || !be.branch || !feBranch) return null;
            const feB = String(feBranch).trim();
            const beB = String(be.branch).trim();
            if (!feB || !beB || feB === beB) return { isMismatch: false, dismissed: false };
            const feSha = (loaded && loaded.short_sha) || '';
            const liveSha = (monitor && monitor.liveDeployedBuild && monitor.liveDeployedBuild.short_sha) || feSha;
            const key = `${feB}@${feSha}/${liveSha}|${beB}@${be.short_sha}`;
            let dismissed = false;
            try {
                dismissed = localStorage.getItem('tv_branch_mismatch_dismissed_v1') === key;
            } catch (_) {}
            return { isMismatch: true, key, dismissed, feBranch: feB, beBranch: beB, feSha, beSha: be.short_sha };
        }

        dismissMismatch(key) {
            if (!key) return;
            try { localStorage.setItem('tv_branch_mismatch_dismissed_v1', String(key)); } catch (_) {}
        }

        renderMismatchBanner(b, mm, monitor) {
            const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
            b.style.display = 'flex';
            b.style.animation = 'none';
            b.style.border = 'none';
            b.style.background = '#451a03';
            b.style.borderTop = '1px solid #f59e0b';
            b.innerHTML = `
                <div class="tv-cb-msg">
                    <span style="flex-shrink:0;">⚠️</span>
                    <span class="tv-cb-text">Branch mismatch: UI <code style="background:rgba(0,0,0,0.28);padding:1px 4px;border-radius:3px;">${esc(mm.feBranch)}</code> · Bridge <code style="background:rgba(0,0,0,0.28);padding:1px 4px;border-radius:3px;">${esc(mm.beBranch)}</code></span>
                </div>
                <div class="tv-cb-actions">
                    <button id="tv-commit-banner-switch-ui" type="button" style="background:#f59e0b;color:#111827;border:none;border-radius:4px;padding:3px 8px;font-weight:800;font-size:11px;cursor:pointer;white-space:nowrap;">⚡ Switch UI → ${esc(mm.beBranch)}</button>
                    <button id="tv-commit-banner-details" type="button" style="background:rgba(255,255,255,0.14);color:#ffffff;border:1px solid rgba(255,255,255,0.3);border-radius:4px;padding:2px 7px;font-weight:600;font-size:10.5px;cursor:pointer;white-space:nowrap;">Details</button>
                    <button id="tv-commit-banner-layer" type="button" style="background:rgba(255,255,255,0.14);color:#ffffff;border:1px solid rgba(255,255,255,0.3);border-radius:4px;padding:2px 7px;font-weight:600;font-size:10.5px;cursor:pointer;white-space:nowrap;">↓ Behind</button>
                    <button id="tv-commit-banner-close" type="button" title="Dismiss until next frontend/backend commit" style="background:none;border:none;color:rgba(255,255,255,0.8);cursor:pointer;font-size:13px;padding:0 3px;line-height:1;">✕</button>
                </div>
            `;
            const msgBox = b.querySelector('.tv-cb-msg');
            if (msgBox) {
                msgBox.style.cursor = 'pointer';
                msgBox.onclick = (ev) => { ev.stopPropagation(); if (monitor && !monitor.isPopoverOpen) monitor.togglePopover(); };
            }
            const swBtn = document.getElementById('tv-commit-banner-switch-ui');
            if (swBtn) swBtn.onclick = (ev) => { ev.stopPropagation(); this.switchToBranch(mm.beBranch); };
            const detBtn = document.getElementById('tv-commit-banner-details');
            if (detBtn) detBtn.onclick = (ev) => { ev.stopPropagation(); if (monitor && !monitor.isPopoverOpen) monitor.togglePopover(); };
            const clsBtn = document.getElementById('tv-commit-banner-close');
            if (clsBtn) {
                clsBtn.onclick = (ev) => {
                    if (ev && ev.stopPropagation) ev.stopPropagation();
                    this.dismissMismatch(mm.key);
                    b.style.display = 'none';
                    b.style.animation = 'none';
                    if (monitor) monitor.render();
                };
            }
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
                <span class="cbs-k" style="color:var(--p-mut,#6a6d78);">Branch:</span>
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                    <select id="tv-commit-branch-sel" class="cbs-sel" style="background:var(--p-bg,#ffffff);color:var(--p-fg,#131722);border:1px solid var(--p-bds,#d1d4dc);border-radius:4px;padding:3px 6px;font-size:11px;cursor:pointer;max-width:195px;">
                        <option value="" ${activeBranch === 'main' ? 'selected' : ''}>main (Production)</option>
                        ${opts}
                        ${fallbackOpt}
                    </select>
                    <button id="tv-commit-branch-apply" type="button" class="cbs-btn cbs-pri" style="background:var(--p-acc,#2962ff);color:#ffffff;border:1px solid var(--p-acc,#2962ff);border-radius:4px;padding:3px 8px;font-size:10.5px;font-weight:600;cursor:pointer;">Switch</button>
                </div>
            `;
        }

        bindEvents() {
            if (typeof document === 'undefined') return;
            const btn = document.getElementById('tv-commit-branch-apply');
            if (btn) {
                btn.onclick = () => {
                    const sel = document.getElementById('tv-commit-branch-sel');
                    this.switchToSlug(sel ? sel.value : '');
                };
            }
            document.querySelectorAll('.tv-bs-match-ui-btn').forEach((mBtn) => {
                mBtn.onclick = (ev) => {
                    if (ev && ev.stopPropagation) ev.stopPropagation();
                    this.switchToBranch(mBtn.getAttribute('data-branch') || '');
                };
            });
        }

        renderChartEngineChangelog(loadedSemver, tvInfo, tvDocsUrl, helpers) {
            const { escapeHtml, compareSemver, isFetching } = helpers;
            const releases = (tvInfo && Array.isArray(tvInfo.releases)) ? tvInfo.releases : [];
            if (!releases.length) {
                return `<div style="margin-top:8px;padding:8px;border-top:1px solid var(--p-bd);font-size:10.5px;color:var(--p-mut);">${isFetching ? 'Loading TradingView release notes…' : `No cached release notes found. <a href="${escapeHtml(tvDocsUrl)}" target="_blank" rel="noopener noreferrer" style="color:var(--p-acc);">Open TradingView Release Notes ↗</a>`}</div>`;
            }
            const rowsHtml = releases.map(rel => {
                const ver = String(rel.version || '');
                const cmp = loadedSemver ? compareSemver(ver, loadedSemver) : 0;
                const badge = cmp > 0
                    ? `<span style="font-size:9px;font-weight:700;padding:1px 5px;border-radius:3px;background:rgba(59,130,246,0.2);color:#60a5fa;">NEW</span>`
                    : (cmp === 0 && loadedSemver
                        ? `<span style="font-size:9px;font-weight:700;padding:1px 5px;border-radius:3px;background:rgba(16,185,129,0.18);color:#34d399;">INSTALLED</span>`
                        : '');
                const sections = Array.isArray(rel.sections)
                    ? rel.sections.filter(sec => String(sec.title || '').toLowerCase() !== 'documentation')
                    : [];
                const secHtml = sections.map(sec => {
                    const tl = String(sec.title || '').toLowerCase();
                    const tc = tl.includes('breaking') ? 'var(--p-err)' : (tl.includes('feature') ? 'var(--p-ok)' : (tl.includes('fix') ? 'var(--p-warn)' : 'var(--p-acc)'));
                    const items = Array.isArray(sec.items) ? sec.items.slice(0, 6) : [];
                    return `<div style="margin-top:4px;"><div style="font-size:9.5px;font-weight:700;color:${tc};text-transform:uppercase;letter-spacing:0.3px;">${escapeHtml(sec.title || '')}</div><ul style="margin:2px 0 0 14px;padding:0;list-style:disc;color:var(--p-fg);font-size:10px;line-height:1.38;">${items.map(it => `<li style="margin-bottom:2px;">${escapeHtml(it)}</li>`).join('')}</ul></div>`;
                }).join('');
                return `<div style="padding:6px 8px;border:1px solid var(--p-bd);border-radius:5px;background:var(--p-bg);margin-bottom:5px;"><div style="display:flex;align-items:center;justify-content:space-between;gap:6px;"><div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;"><code style="font-weight:700;font-size:11px;">v${escapeHtml(ver)}</code>${badge}${rel.date ? `<span style="font-size:9.5px;color:var(--p-mut);">${escapeHtml(rel.date)}</span>` : ''}</div>${rel.blog_url ? `<a href="${escapeHtml(rel.blog_url)}" target="_blank" rel="noopener noreferrer" style="font-size:9.5px;color:var(--p-acc);text-decoration:none;white-space:nowrap;">Notes ↗</a>` : ''}</div>${secHtml || (rel.summary ? `<div style="margin-top:3px;font-size:10px;color:var(--p-mut);line-height:1.35;">${escapeHtml(rel.summary)}</div>` : '')}</div>`;
            }).join('');
            return `<div style="margin-top:8px;padding-top:7px;border-top:1px solid var(--p-bd);"><div style="max-height:200px;overflow-y:auto;">${rowsHtml}</div></div>`;
        }
    }

    window.TVBranchSwitcher = new BranchSwitcher();
    const _mon = window.TVCommitStatus || window.TVBuildStatus;
    if (_mon && typeof _mon.render === 'function') {
        setTimeout(() => { try { _mon.render(); } catch (_) {} }, 0);
    }
})(window);
