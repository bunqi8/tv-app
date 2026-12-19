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

    const _BACKEND_MISS_TTL_MS = 15 * 60 * 1000;
    const _BACKEND_MISS_STORAGE_KEY = 'tv_bs_be_miss_v1';

    function _hashTokensSig(tokens) {
        let h = 2166136261;
        for (const tok of tokens) {
            const s = String(tok || '');
            for (let i = 0; i < s.length; i++) {
                h ^= s.charCodeAt(i);
                h = Math.imul(h, 16777619);
            }
            h ^= 124;
            h = Math.imul(h, 16777619);
        }
        return `${tokens.length}:${(h >>> 0).toString(16)}`;
    }

    function _readMissStore(now) {
        try {
            const raw = sessionStorage.getItem(_BACKEND_MISS_STORAGE_KEY);
            if (!raw) return {};
            const parsed = JSON.parse(raw);
            if (!parsed || typeof parsed !== 'object') return {};
            const clean = {};
            for (const [k, v] of Object.entries(parsed)) {
                if (v && typeof v.at === 'number' && (now - v.at) < _BACKEND_MISS_TTL_MS) {
                    clean[k] = v;
                }
            }
            return clean;
        } catch (_) {
            return {};
        }
    }

    const _PREVIEWS_CACHE_KEY = 'tv_branch_previews_cache_v1';

    class BranchSwitcher {
        constructor() {
            this.previews = [];
            try { const c = JSON.parse(localStorage.getItem(_PREVIEWS_CACHE_KEY) || 'null'); if (Array.isArray(c) && c.length > 0) this.previews = c; } catch (_) {}
            this._lastFetchMs = 0;
            this._previewsInFlight = null;
            this.backendRemote = null;
            this.backendRemoteStatus = null;
            this._backendFetchKey = '';
            this._backendFetchMs = 0;
            this._backendMissCache = new Map();
        }

        _getBackendMiss(missKey, now) {
            const mem = this._backendMissCache.get(missKey);
            if (mem && (now - mem.at) < _BACKEND_MISS_TTL_MS) return mem;
            if (mem) this._backendMissCache.delete(missKey);
            const store = _readMissStore(now);
            const hit = store[missKey];
            if (hit) {
                this._backendMissCache.set(missKey, hit);
                return hit;
            }
            return null;
        }

        _setBackendMiss(missKey, status, now) {
            const entry = { at: now, status };
            this._backendMissCache.set(missKey, entry);
            try {
                const store = _readMissStore(now);
                store[missKey] = entry;
                sessionStorage.setItem(_BACKEND_MISS_STORAGE_KEY, JSON.stringify(store));
            } catch (_) {}
        }

        pollPreviewsIfDue(statusObj, now = Date.now()) {
            if (!statusObj || !statusObj.isPopoverOpen || (now - (statusObj._lastPreviewsAutoAt || 0)) < 15000) return false;
            statusObj._lastPreviewsAutoAt = now;
            this.fetchPreviews(true).then(() => { if (statusObj.isPopoverOpen && typeof statusObj.render === 'function') statusObj.render(); }).catch(() => {});
            return true;
        }

        async fetchPreviews(force = false) {
            const now = Date.now();
            if (!force && this.previews.length > 0 && (now - this._lastFetchMs) < 15000) return this.previews;
            if (this._previewsInFlight) return this._previewsInFlight;
            this._previewsInFlight = (async () => {
                try {
                    const opts = { cache: 'no-store' };
                    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') opts.signal = AbortSignal.timeout(5000);
                    const res = await fetch(`${getProdRootBase()}previews.json?_=${Date.now()}`, opts).catch(() => null);
                    const arr = (res && res.ok) ? await res.json().catch(() => null) : null;
                    if (Array.isArray(arr) && arr.length > 0) {
                        this.previews = arr;
                        this._lastFetchMs = Date.now();
                        try { localStorage.setItem(_PREVIEWS_CACHE_KEY, JSON.stringify(arr)); } catch (_) {}
                    }
                } catch (_) {} finally { this._previewsInFlight = null; }
                return this.previews;
            })();
            return this._previewsInFlight;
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
            const validTokens = Array.isArray(tokens)
                ? tokens.map((t) => String(t || '').trim()).filter(Boolean)
                : [];
            if (validTokens.length === 0) {
                this.backendRemoteStatus = { key, branch, status: 'no_token' };
                return this.backendRemote && this.backendRemote.branch === branch ? this.backendRemote : null;
            }
            const missKey = `${key}:${_hashTokensSig(validTokens)}`;
            const cachedMiss = this._getBackendMiss(missKey, now);
            if (cachedMiss) {
                this.backendRemoteStatus = { key, branch, status: cachedMiss.status };
                return this.backendRemote && this.backendRemote.branch === branch ? this.backendRemote : null;
            }
            let lastStatus = 0;
            for (const tok of validTokens) {
                const headers = { Accept: 'application/vnd.github+json', Authorization: `Bearer ${tok}` };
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
                            this.backendRemoteStatus = { key, branch, status: 200 };
                            this._backendFetchKey = key;
                            this._backendFetchMs = now;
                            this._backendMissCache.delete(missKey);
                            return this.backendRemote;
                        }
                    }
                    const st = res ? res.status : 0;
                    if (st) lastStatus = st;
                    if (res && (st === 401 || st === 403 || st === 404)) {
                        continue;
                    }
                    break;
                } catch (_) {
                    break;
                }
            }
            if (lastStatus === 401 || lastStatus === 403 || lastStatus === 404) {
                this._setBackendMiss(missKey, lastStatus, now);
                this.backendRemoteStatus = { key, branch, status: lastStatus };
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
            } else {
                const st = (this.backendRemoteStatus && this.backendRemoteStatus.branch === beBranch) ? this.backendRemoteStatus.status : null;
                if (st === 'no_token') {
                    remoteRow = `
                        <span class="cbs-k" style="color:var(--p-mut,#6a6d78);">Remote:</span>
                        <div class="cbs-v" style="color:var(--p-mut,#6a6d78);">Private repo (needs repo PAT)</div>
                    `;
                } else if (st === 401 || st === 403 || st === 404) {
                    remoteRow = `
                        <span class="cbs-k" style="color:var(--p-mut,#6a6d78);">Remote:</span>
                        <div class="cbs-v" style="color:var(--p-mut,#6a6d78);">Unavailable (HTTP ${esc(st)} — needs repo PAT)</div>
                    `;
                }
            }
            const isMutedMm = Boolean(isMismatch && this._isPairDismissed(`${feBranch}|${beBranch}`));
            const mismatchBanner = isMismatch
                ? `<div style="grid-column:1 / -1;margin-top:4px;padding:6px 8px;border-radius:5px;background:var(--p-sub,#fffbeb);border:1px solid rgba(245,158,11,0.45);color:var(--p-warn,#92400e);font-size:10.5px;line-height:1.4;display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;">
                    <span>Mismatch: UI <b>${esc(feBranch)}</b> · Bridge <b>${esc(beBranch)}</b></span>
                    <span style="display:inline-flex;align-items:center;gap:5px;">
                        <button type="button" class="tv-bs-match-ui-btn cbs-btn" data-branch="${esc(beBranch)}" style="background:#f59e0b;color:#111827;border-color:#f59e0b;">Switch → ${esc(beBranch)}</button>
                        ${isMutedMm ? `<button id="tv-bs-unmute-mm" type="button" data-pair="${esc(`${feBranch}|${beBranch}`)}" class="cbs-btn" style="padding:2px 6px;font-size:9.5px;" title="Show bottom mismatch banner again">Unmute</button>` : ''}
                    </span>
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

        getActiveCdn() {
            if (typeof window !== 'undefined' && window.TV_APP_CDN) {
                return String(window.TV_APP_CDN).toLowerCase() === 'hf' ? 'hf' : 'gh';
            }
            try {
                const q = new URLSearchParams(window.location.search).get('tv_cdn') || '';
                if (/^(hf|huggingface)$/i.test(q.trim())) return 'hf';
                if (/^(gh|github|default)$/i.test(q.trim())) return 'gh';
                const saved = (localStorage.getItem('tv_app_cdn_origin') || '').trim().toLowerCase();
                if (saved === 'hf' || saved === 'gh') return saved;
                if (/\.hf\.space$/i.test(window.location.hostname || '')) return 'hf';
            } catch (_) {}
            return 'gh';
        }

        clearManifestSnapshots() {
            try {
                localStorage.removeItem('tv_app_ver');
                for (let i = localStorage.length - 1; i >= 0; i--) {
                    const k = localStorage.key(i);
                    if (k && k.startsWith('tv_asset_manifest_snap_v1::')) localStorage.removeItem(k);
                }
            } catch (_) {}
        }

        _isHfAppLocked() {
            const v = this._hfVisMap && this._hfVisMap['bunqi8/tv-app'];
            return v === 'private' || v === 'private_or_auth' || (typeof v === 'string' && (v.startsWith('err:401') || v.startsWith('err:403')));
        }

        async probeHfMirrorAvailable() {
            const url = `https://bunqi8-tv-app.static.hf.space/build_info.json?_=${Date.now()}`;
            let timer = null;
            try {
                const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
                if (ctl) timer = setTimeout(() => { try { ctl.abort(); } catch (_) {} }, 3000);
                const res = await fetch(url, {
                    method: 'GET',
                    cache: 'no-store',
                    credentials: 'omit',
                    mode: 'cors',
                    _tvFrSilent: true,
                    ...(ctl ? { signal: ctl.signal } : {})
                });
                return { ok: Boolean(res && res.ok), status: res ? res.status : 0 };
            } catch (_) {
                return { ok: false, status: 0 };
            } finally {
                if (timer) clearTimeout(timer);
            }
        }

        async switchCdn(cdn) {
            const target = String(cdn || '').trim().toLowerCase() === 'hf' ? 'hf' : 'gh';
            if (target === 'hf') {
                const probe = await this.probeHfMirrorAvailable();
                if (!probe.ok) {
                    const isAuth = probe.status === 401 || probe.status === 403;
                    if (isAuth) {
                        this._hfVisMap = Object.assign({}, this._hfVisMap || {}, { 'bunqi8/tv-app': 'private' });
                    }
                    this._cdnSwitchError = isAuth
                        ? `Cannot switch: HF Mirror is Private (${probe.status}). Make tv-app Public in HF Space Visibility below first.`
                        : `Cannot switch: HF Mirror unreachable (${probe.status || 'network/CORS error'}). Staying on GitHub Pages.`;
                    try {
                        if (typeof localStorage !== 'undefined' && localStorage.getItem('tv_app_cdn_origin') === 'hf') {
                            localStorage.setItem('tv_app_cdn_origin', 'gh');
                        }
                        if (window.TVCommitStatus) {
                            window.TVCommitStatus._lastPopoverSig = '';
                            window.TVCommitStatus.render();
                        }
                    } catch (_) {}
                    return false;
                }
            }
            this._cdnSwitchError = '';
            try {
                this.clearManifestSnapshots();
                localStorage.setItem('tv_app_cdn_origin', target);
                const url = new URL(window.location.href);
                url.searchParams.set('tv_cdn', target);
                window.location.href = url.toString();
                return true;
            } catch (_) {
                window.location.reload();
                return true;
            }
        }

        isTabOverride() {
            if (typeof window !== 'undefined' && window.TV_APP_PREVIEW_SCOPE === 'tab') return true;
            try { return Boolean((sessionStorage.getItem('tv_app_preview_branch_tab') || '').trim()); } catch (_) { return false; }
        }

        getGlobalDefaultBranchLabel() {
            let slug = '';
            if (typeof window !== 'undefined' && typeof window.TV_APP_PREVIEW_GLOBAL === 'string') {
                slug = window.TV_APP_PREVIEW_GLOBAL;
            } else {
                try { slug = (localStorage.getItem('tv_app_preview_branch') || '').trim(); } catch (_) {}
            }
            if (!slug) return 'main';
            const hit = (this.previews || []).find((p) => p && p.slug === slug);
            return (hit && hit.branch) ? String(hit.branch) : slug.replace(/^feat-/, 'feat/');
        }

        _targetBaseForSlug(slug) {
            const cdn = this.getActiveCdn();
            const root = cdn === 'hf'
                ? 'https://bunqi8-tv-app.static.hf.space/'
                : 'https://bunqi8.github.io/tv-app/';
            return slug ? `${root}previews/${slug}/` : root;
        }

        switchToSlug(slug, opts = {}) {
            const clean = String(slug || '').trim();
            const tabOnly = Boolean(opts && opts.tabOnly);
            try {
                if (tabOnly) {
                    sessionStorage.removeItem('tv_app_ver_tab');
                    try { localStorage.removeItem('tv_asset_manifest_snap_v1::' + this._targetBaseForSlug(clean)); } catch (_) {}
                    sessionStorage.setItem('tv_app_preview_branch_tab', clean || '__main__');
                    const url = new URL(window.location.href);
                    url.searchParams.delete('tv_preview');
                    url.searchParams.delete('tv_scope');
                    url.searchParams.set('tv_tab_preview', clean || 'main');
                    window.location.href = url.toString();
                    return;
                }
                try {
                    sessionStorage.removeItem('tv_app_preview_branch_tab');
                    sessionStorage.removeItem('tv_app_ver_tab');
                } catch (_) {}
                this.clearManifestSnapshots();
                if (clean) localStorage.setItem('tv_app_preview_branch', clean);
                else localStorage.removeItem('tv_app_preview_branch');
                const url = new URL(window.location.href);
                url.searchParams.delete('tv_tab_preview');
                url.searchParams.delete('tv_scope');
                if (clean) url.searchParams.set('tv_preview', clean);
                else url.searchParams.delete('tv_preview');
                window.location.href = url.toString();
            } catch (_) {
                window.location.reload();
            }
        }

        clearTabOverride() {
            try {
                sessionStorage.removeItem('tv_app_preview_branch_tab');
                sessionStorage.removeItem('tv_app_ver_tab');
                const url = new URL(window.location.href);
                url.searchParams.delete('tv_tab_preview');
                url.searchParams.delete('tv_scope');
                url.searchParams.delete('tv_preview');
                window.location.href = url.toString();
            } catch (_) {
                window.location.reload();
            }
        }

        switchToBranch(branch, opts = {}) {
            this.switchToSlug(this.branchToSlug(branch), opts);
        }

        getMismatchState(monitor, feBranch, loaded, be) {
            if (!be || !be.short_sha || !be.branch || !feBranch) return null;
            const feB = String(feBranch).trim();
            const beB = String(be.branch).trim();
            if (!feB || !beB || feB === beB) return { isMismatch: false, dismissed: false };
            const feSha = (loaded && loaded.short_sha) || '';
            const pairKey = `${feB}|${beB}`;
            let dismissed = false;
            try {
                const stored = JSON.parse(localStorage.getItem('tv_branch_mismatch_dismissed_v2') || '{}') || {};
                dismissed = Boolean(stored && stored[pairKey]);
            } catch (_) {}
            return { isMismatch: true, key: pairKey, dismissed, feBranch: feB, beBranch: beB, feSha, beSha: be.short_sha };
        }

        _isPairDismissed(pairKey) {
            if (!pairKey) return false;
            try {
                const stored = JSON.parse(localStorage.getItem('tv_branch_mismatch_dismissed_v2') || '{}') || {};
                return Boolean(stored && stored[pairKey]);
            } catch (_) { return false; }
        }

        dismissMismatch(key) {
            if (!key) return;
            const pairKey = String(key).includes('@') ? String(key).split('|').map((s) => s.split('@')[0]).join('|') : String(key);
            try {
                const stored = JSON.parse(localStorage.getItem('tv_branch_mismatch_dismissed_v2') || '{}') || {};
                stored[pairKey] = Date.now();
                localStorage.setItem('tv_branch_mismatch_dismissed_v2', JSON.stringify(stored));
            } catch (_) {}
        }

        unmuteMismatch(pairKey) {
            if (!pairKey) return;
            try {
                const stored = JSON.parse(localStorage.getItem('tv_branch_mismatch_dismissed_v2') || '{}') || {};
                delete stored[pairKey];
                localStorage.setItem('tv_branch_mismatch_dismissed_v2', JSON.stringify(stored));
            } catch (_) {}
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
                    <button id="tv-commit-banner-layer" type="button" style="background:none;border:none;color:rgba(255,255,255,0.8);cursor:pointer;padding:2px 4px;line-height:1;display:inline-flex;align-items:center;"></button>
                    <button id="tv-commit-banner-close" type="button" title="Dismiss until next frontend/backend commit" style="background:none;border:none;color:rgba(255,255,255,0.8);cursor:pointer;font-size:13px;padding:0 3px;line-height:1;">✕</button>
                </div>
            `;
            const msgBox = b.querySelector('.tv-cb-msg');
            if (msgBox) {
                msgBox.style.cursor = 'pointer';
                msgBox.onclick = (ev) => { ev.stopPropagation(); if (monitor && !monitor.isPopoverOpen) monitor.togglePopover(); };
            }
            const swBtn = document.getElementById('tv-commit-banner-switch-ui');
            if (swBtn) swBtn.onclick = (ev) => { ev.stopPropagation(); this.switchToBranch(mm.beBranch, { tabOnly: this.isTabOverride() }); };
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
            const curCdn = this.getActiveCdn();
            const opts = (this.previews || []).map((pr) => {
                const sel = (curPreview === pr.slug || activeBranch === pr.branch) ? 'selected' : '';
                return `<option value="${esc(pr.slug)}" ${sel}>${esc(pr.branch)} (${esc(pr.short_sha || '')})</option>`;
            }).join('');
            const fallbackOpt = (curPreview && !(this.previews || []).some((p) => p.slug === curPreview))
                ? `<option value="${esc(curPreview)}" selected>${esc(activeBranch)}</option>`
                : '';

            const isTabOnly = this.isTabOverride();
            const defaultLabel = isTabOnly ? this.getGlobalDefaultBranchLabel() : '';

            return `
                <span class="cbs-k" style="color:var(--p-mut,#6a6d78);">Branch:</span>
                <div style="display:flex;flex-direction:column;gap:4px;min-width:0;">
                    <div style="display:flex;align-items:center;gap:5px;flex-wrap:nowrap;min-width:0;">
                        <select id="tv-commit-branch-sel" class="cbs-sel" style="flex:1 1 auto;min-width:0;background:var(--p-bg,#ffffff);color:var(--p-fg,#131722);border:1px solid var(--p-bds,#d1d4dc);border-radius:4px;padding:3px 6px;font-size:11px;cursor:pointer;">
                            <option value="" ${activeBranch === 'main' ? 'selected' : ''}>main (Production)</option>
                            ${opts}
                            ${fallbackOpt}
                        </select>
                        <button id="tv-commit-branch-apply" type="button" title="Switch branch for all tabs in this browser profile" class="cbs-btn cbs-pri" style="flex-shrink:0;background:var(--p-acc,#2962ff);color:#ffffff;border:1px solid var(--p-acc,#2962ff);border-radius:4px;padding:3px 8px;font-size:10.5px;font-weight:600;cursor:pointer;">Switch</button>
                        <button id="tv-commit-branch-tab-apply" type="button" title="Temporarily switch only this tab (other tabs keep their chosen branch)" class="cbs-btn" style="flex-shrink:0;background:var(--p-bg,#ffffff);color:var(--p-acc,#2962ff);border:1px solid rgba(41,98,255,0.45);border-radius:4px;padding:3px 7px;font-size:10.5px;font-weight:600;cursor:pointer;">This Tab</button>
                    </div>
                    ${isTabOnly ? `<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:10px;line-height:1.3;color:var(--p-warn,#b26a00);font-weight:600;">
                        <span>Tab-only override · Default: <code style="font-weight:700;">${esc(defaultLabel)}</code></span>
                        <button id="tv-commit-branch-tab-clear" type="button" style="background:none;border:none;padding:0;color:var(--p-acc,#2962ff);font-size:10px;font-weight:700;cursor:pointer;text-decoration:underline;">Use Default</button>
                    </div>` : ''}
                </div>
                ${(typeof window !== 'undefined' && window.TVDevSyncUI && typeof window.TVDevSyncUI.renderRowHtml === 'function') ? window.TVDevSyncUI.renderRowHtml(activeBranch, esc, this.previews) : ''}
                <span class="cbs-k" style="color:var(--p-mut,#6a6d78);">CDN:</span>
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                    ${(() => {
                        const locked = this._isHfAppLocked();
                        const lockOpt = locked && curCdn !== 'hf';
                        return `
                    <select id="tv-commit-cdn-sel" class="cbs-sel" style="background:var(--p-bg,#ffffff);color:var(--p-fg,#131722);border:1px solid var(--p-bds,#d1d4dc);border-radius:4px;padding:3px 6px;font-size:11px;cursor:pointer;max-width:195px;">
                        <option value="gh" ${curCdn === 'gh' ? 'selected' : ''}>GitHub Pages (Primary)</option>
                        <option value="hf" ${curCdn === 'hf' ? 'selected' : ''}${lockOpt ? ' disabled' : ''}>${locked ? 'HF Mirror (Private — locked)' : 'HF Mirror (Instant)'}</option>
                    </select>
                    <button id="tv-commit-cdn-apply" type="button" class="cbs-btn" style="background:var(--p-bg,#ffffff);color:var(--p-fg,#131722);border:1px solid var(--p-bds,#d1d4dc);border-radius:4px;padding:3px 8px;font-size:10.5px;font-weight:600;cursor:pointer;">Use</button>`;
                    })()}
                    ${this._cdnSwitchError ? `<div id="tv-commit-cdn-msg" style="flex-basis:100%;font-size:10px;line-height:1.3;color:var(--p-err,#d93025);font-weight:600;">${esc(this._cdnSwitchError)}</div>` : (typeof window !== 'undefined' && window.TV_APP_CDN_FALLBACK === 'hf_unavailable' ? `<div id="tv-commit-cdn-msg" style="flex-basis:100%;font-size:10px;line-height:1.3;color:var(--p-warn,#b26a00);font-weight:600;">HF Mirror was Private/unavailable — auto-switched to GitHub Pages.</div>` : '')}
                </div>
            `;
        }

        compareSemver(a, b) {
            const pa = String(a || '').split('.').map(n => parseInt(n, 10) || 0);
            const pb = String(b || '').split('.').map(n => parseInt(n, 10) || 0);
            const len = Math.max(pa.length, pb.length);
            for (let i = 0; i < len; i++) {
                const va = pa[i] || 0;
                const vb = pb[i] || 0;
                if (va > vb) return 1;
                if (va < vb) return -1;
            }
            return 0;
        }

        async fetchTvReleaseInfo(monitor, force = false) {
            if (monitor._tvReleaseFetching) return monitor.tvReleaseInfo;
            if (monitor.tvReleaseInfo && !force) return monitor.tvReleaseInfo;
            monitor._tvReleaseFetching = true;
            try {
                const appBase = (typeof window !== 'undefined' && window.TV_APP_BASE) ? String(window.TV_APP_BASE) : '';
                const res = await fetch(`${appBase}tv_release_info.json?_=${Date.now()}`, { cache: 'no-store' }).catch(() => null);
                if (res && res.ok) {
                    const data = await res.json().catch(() => null);
                    if (data && Array.isArray(data.releases)) monitor.tvReleaseInfo = data;
                }
            } finally {
                monitor._tvReleaseFetching = false;
            }
            return monitor.tvReleaseInfo;
        }

        async dispatchWorkflowRun(monitor, targetSha, isAuto = false, helpers = {}) {
            const tok = monitor && monitor._workflowDispatchToken;
            if (!tok || !targetSha) return false;
            const storeKey = `tv_bs_auto_disp_${targetSha}`;
            if (isAuto) {
                try { if (sessionStorage.getItem(storeKey)) return false; } catch (_) {}
            }
            try { sessionStorage.setItem(storeKey, String(Date.now())); } catch (_) {}
            try {
                const repoSlug = helpers.repoSlug || (typeof window !== 'undefined' && window.TV_APP_REPO) || 'bunqi8/tv-app';
                const ref = helpers.branch || 'main';
                const wfFile = helpers.workflowFile || 'deploy.yml';
                const res = await fetch(`https://api.github.com/repos/${repoSlug}/actions/workflows/${wfFile}/dispatches`, {
                    method: 'POST',
                    headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
                    body: JSON.stringify({ ref }),
                    _tvFrSilent: true
                });
                if (res && res.ok) {
                    monitor._autoDispatchStatus = { sha: targetSha, at: Date.now() };
                    setTimeout(() => { monitor.refresh({ checkRemote: true, force: true }); }, 4500);
                    return true;
                }
            } catch (_) {}
            return false;
        }

        async _getDecryptedHfToken() {
            try {
                const enc = (localStorage.getItem('tv_hf_space_token_enc_v1') || '').trim();
                if (!enc) return '';
                if (window.MT5API && typeof window.MT5API.decryptVaultSecret === 'function') {
                    return String(await window.MT5API.decryptVaultSecret(enc) || '').trim();
                }
                if (enc.startsWith('b64:v1:')) return decodeURIComponent(escape(atob(enc.slice(7))));
                return enc;
            } catch (_) {
                return '';
            }
        }

        hasSavedHfToken() {
            try { return Boolean((localStorage.getItem('tv_hf_space_token_enc_v1') || '').trim()); } catch (_) { return false; }
        }

        async saveHfToken(rawToken) {
            const clean = String(rawToken || '').trim();
            if (!clean) return false;
            let payload = clean;
            try {
                if (window.MT5API && typeof window.MT5API.encryptVaultSecret === 'function') {
                    payload = await window.MT5API.encryptVaultSecret(clean);
                } else {
                    payload = 'b64:v1:' + btoa(unescape(encodeURIComponent(clean)));
                }
                localStorage.setItem('tv_hf_space_token_enc_v1', payload);
                return true;
            } catch (_) {
                return false;
            }
        }

        clearHfToken() {
            try { localStorage.removeItem('tv_hf_space_token_enc_v1'); } catch (_) {}
            this._hfVisMsg = 'Stored HF token cleared.';
            this._hfVisMsgOk = true;
        }

        async fetchHfSpaceCommit(repoSlug = 'bunqi8/tv-app') {
            const ts = Date.now();
            try {
                const tok = await this._getDecryptedHfToken();
                const hdrs = tok ? { Authorization: `Bearer ${tok}` } : undefined;
                const res = await fetch(`https://huggingface.co/api/spaces/${repoSlug}/commits/main?limit=1&_=${ts}`, { cache: 'no-store', headers: hdrs }).catch(() => null);
                if (!res || !res.ok) return { ok: false, status: res ? res.status : 0 };
                const arr = await res.json().catch(() => null);
                const top = Array.isArray(arr) ? arr[0] : null;
                if (!top || !top.id) return { ok: false, status: res.status };
                return {
                    ok: true,
                    commit: {
                        provider: 'hf',
                        sha: String(top.id),
                        short_sha: String(top.id).slice(0, 7),
                        committed_at: String(top.date || ''),
                        author: (top.authors && top.authors[0] && top.authors[0].user) || 'bunqi8',
                        message: String(top.title || '').split('\n')[0],
                        html_url: `https://huggingface.co/spaces/${repoSlug}/commit/${top.id}`
                    }
                };
            } catch (_) {
                return { ok: false, status: 0 };
            }
        }

        async refreshHfSpacesVisibility(force = false) {
            const now = Date.now();
            if (!force && this._hfVisAt && (now - this._hfVisAt) < 60000) return this._hfVisMap;
            const tok = await this._getDecryptedHfToken();
            const hdrs = tok ? { Authorization: `Bearer ${tok}` } : undefined;
            const map = { ...(this._hfVisMap || {}) };
            await Promise.all(['bunqi8/tv-app', 'bunqi8/tv-frontend'].map(async (sp) => {
                const sub = sp.replace('/', '-');
                const staticUrl = `https://${sub}.static.hf.space/build_info.json?_=${now}`;
                try {
                    if (tok) {
                        const r = await fetch(`https://huggingface.co/api/spaces/${sp}?_=${now}`, { cache: 'no-store', headers: hdrs, _tvFrSilent: true }).catch(() => null);
                        if (r && r.ok) {
                            const j = await r.json().catch(() => null);
                            if (j && typeof j.private === 'boolean') {
                                map[sp] = j.private ? 'private' : 'public';
                                return;
                            }
                        } else if (r && (r.status === 401 || r.status === 403 || r.status === 404)) {
                            map[sp] = `err:${r.status}`;
                            return;
                        }
                    } else if (!force && map[sp] === 'private') {
                        return;
                    }
                    const sr = await fetch(staticUrl, { method: 'GET', cache: 'no-store', credentials: 'omit', mode: 'cors', _tvFrSilent: true }).catch(() => null);
                    if (sr && sr.ok) {
                        map[sp] = 'public';
                    } else if (sr && (sr.status === 401 || sr.status === 403)) {
                        map[sp] = 'private';
                    }
                } catch (_) {}
            }));
            this._hfVisMap = map;
            this._hfVisAt = Date.now();
            return map;
        }

        async setHfSpacesVisibility(makePrivate, scope = 'both', inputToken = '') {
            const typed = String(inputToken || '').trim();
            if (typed) {
                await this.saveHfToken(typed);
            }
            const tok = typed || await this._getDecryptedHfToken();
            if (!tok) {
                this._hfVisMsg = 'Enter & save an HF write token first.';
                this._hfVisMsgOk = false;
                return false;
            }
            const spaces = scope === 'tv-app' ? ['bunqi8/tv-app'] : (scope === 'tv-frontend' ? ['bunqi8/tv-frontend'] : ['bunqi8/tv-app', 'bunqi8/tv-frontend']);
            this._hfVisBusy = true;
            this._hfVisMsg = makePrivate ? 'Setting Spaces Private…' : 'Setting Spaces Public…';
            this._hfVisMsgOk = true;
            const map = { ...(this._hfVisMap || {}) };
            const errs = [];
            for (const sp of spaces) {
                try {
                    const r = await fetch(`https://huggingface.co/api/spaces/${sp}/settings`, {
                        method: 'PUT',
                        headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
                        body: JSON.stringify({ private: Boolean(makePrivate) })
                    });
                    if (r && r.ok) {
                        map[sp] = makePrivate ? 'private' : 'public';
                    } else {
                        let detail = r ? `HTTP ${r.status}` : 'network error';
                        try {
                            const j = await r.json();
                            if (j && j.error) detail = String(j.error);
                        } catch (_) {}
                        errs.push(`${sp}: ${detail}`);
                    }
                } catch (e) {
                    errs.push(`${sp}: ${(e && e.message) || 'failed'}`);
                }
            }
            this._hfVisBusy = false;
            this._hfVisMap = map;
            this._hfVisAt = Date.now();
            if (errs.length === 0) {
                let savedCdn = '';
                try { savedCdn = (localStorage.getItem('tv_app_cdn_origin') || '').toLowerCase(); } catch (_) {}
                if (makePrivate && map['bunqi8/tv-app'] === 'private' && (this.getActiveCdn() === 'hf' || savedCdn === 'hf')) {
                    this.clearManifestSnapshots();
                    try { localStorage.setItem('tv_app_cdn_origin', 'gh'); } catch (_) {}
                    this._hfVisMsg = 'Set Private ✓ · Switched default CDN back to GitHub Pages cleanly.';
                } else {
                    this._hfVisMsg = makePrivate
                        ? 'Spaces set to Private ✓ (hidden from public web; CLI pushes still sync).'
                        : 'Spaces set to Public ✓ (HF Mirror CDN active).';
                }
                this._hfVisMsgOk = true;
                return true;
            }
            this._hfVisMsg = errs.join(' · ');
            this._hfVisMsgOk = false;
            return false;
        }

        renderHfControlHtml(monitor, escapeHtml) {
            const esc = escapeHtml || ((s) => String(s || ''));
            const hasTok = this.hasSavedHfToken();
            const map = this._hfVisMap || {};
            const badge = (sp) => {
                const v = map[sp] || 'unknown';
                if (v === 'public') return '<span style="color:var(--p-ok);font-weight:700;">Public</span>';
                if (v === 'private') return '<span style="color:var(--p-warn);font-weight:700;">Private</span>';
                if (v === 'private_or_auth') return '<span style="color:var(--p-warn);font-weight:600;">Private (locked)</span>';
                if (v.startsWith('err:')) return `<span style="color:var(--p-err);font-weight:600;">${esc(v)}</span>`;
                return '<span style="color:var(--p-mut);">—</span>';
            };
            const scope = this._hfVisScope || 'both';
            const msgHtml = this._hfVisMsg
                ? `<div style="margin-top:4px;font-size:10px;line-height:1.35;color:${this._hfVisMsgOk ? 'var(--p-ok)' : 'var(--p-err)'};">${esc(this._hfVisMsg)}${(!this._hfVisBusy && map['bunqi8/tv-app'] === 'public' && this.getActiveCdn() !== 'hf') ? ` <button id="tv-hf-use-mirror-now" type="button" class="cbs-btn" style="padding:1px 6px;font-size:9.5px;margin-left:4px;">Use HF Mirror ↗</button>` : ''}</div>`
                : '';

            const openAttr = (this._hfVisExpanded || Boolean(this._hfVisMsg)) ? ' open' : '';
            return `
                <details id="tv-hf-vis-det" class="cbs-det"${openAttr}>
                    <summary>
                        <span>HF Mirror Visibility</span>
                        <span style="display:inline-flex;align-items:center;gap:5px;font-size:10px;font-weight:500;">
                            <span>app:${badge('bunqi8/tv-app')}</span>
                            <span>shell:${badge('bunqi8/tv-frontend')} ▾</span>
                        </span>
                    </summary>
                    <div class="cbs-sec" style="background:var(--p-sub);border-bottom:none;font-size:10.5px;">
                        <div style="display:flex;align-items:center;gap:5px;margin-bottom:5px;">
                            <input id="tv-hf-tok-input" type="password" autocomplete="new-password" value="" placeholder="${hasTok ? 'Token saved (AES-GCM · hidden) · enter to replace' : 'Paste HF write token (hf_...)'}" style="flex:1 1 auto;min-width:0;background:var(--p-bg);color:var(--p-fg);border:1px solid var(--p-bds);border-radius:4px;padding:3px 6px;font-size:10.5px;">
                            <button id="tv-hf-tok-save" type="button" class="cbs-btn" style="padding:2px 7px;font-size:10px;">Save</button>
                            ${hasTok ? '<button id="tv-hf-tok-clear" type="button" class="cbs-btn" style="padding:2px 7px;font-size:10px;">Clear</button>' : ''}
                            <button id="tv-hf-vis-refresh" type="button" class="cbs-btn" style="padding:2px 6px;font-size:10px;" title="Check HF visibility">↻</button>
                        </div>
                        <div style="display:flex;align-items:center;justify-content:space-between;gap:5px;flex-wrap:wrap;">
                            <select id="tv-hf-vis-scope" class="cbs-sel" style="font-size:10px;padding:2px 5px;">
                                <option value="both" ${scope === 'both' ? 'selected' : ''}>Both Spaces</option>
                                <option value="tv-app" ${scope === 'tv-app' ? 'selected' : ''}>tv-app only</option>
                                <option value="tv-frontend" ${scope === 'tv-frontend' ? 'selected' : ''}>tv-frontend only</option>
                            </select>
                            <div style="display:inline-flex;gap:5px;">
                                <button id="tv-hf-set-public" type="button" class="cbs-btn" style="padding:2px 7px;font-size:10px;color:var(--p-ok);border-color:var(--p-ok);" ${this._hfVisBusy ? 'disabled' : ''}>Make Public</button>
                                <button id="tv-hf-set-private" type="button" class="cbs-btn" style="padding:2px 7px;font-size:10px;color:var(--p-warn);border-color:var(--p-warn);" ${this._hfVisBusy ? 'disabled' : ''}>Make Private</button>
                            </div>
                        </div>
                        ${msgHtml}
                    </div>
                </details>
            `;
            void monitor;
        }

        bindEvents() {
            if (typeof document === 'undefined') return;
            const mon = window.TVCommitStatus || window.TVBuildStatus;
            const rerender = () => {
                if (mon && typeof mon.render === 'function') {
                    mon._lastPopoverSig = '';
                    mon.render();
                }
            };
            const btn = document.getElementById('tv-commit-branch-apply');
            if (btn) {
                btn.onclick = () => {
                    const sel = document.getElementById('tv-commit-branch-sel');
                    this.switchToSlug(sel ? sel.value : '');
                };
            }
            const tabBtn = document.getElementById('tv-commit-branch-tab-apply');
            if (tabBtn) {
                tabBtn.onclick = () => {
                    const sel = document.getElementById('tv-commit-branch-sel');
                    this.switchToSlug(sel ? sel.value : '', { tabOnly: true });
                };
            }
            const tabClr = document.getElementById('tv-commit-branch-tab-clear');
            if (tabClr) {
                tabClr.onclick = () => this.clearTabOverride();
            }
            const cdnBtn = document.getElementById('tv-commit-cdn-apply');
            if (cdnBtn) {
                cdnBtn.onclick = async () => {
                    const sel = document.getElementById('tv-commit-cdn-sel');
                    const target = sel ? sel.value : 'gh';
                    cdnBtn.disabled = true;
                    if (target === 'hf') cdnBtn.textContent = 'Checking...';
                    try {
                        await this.switchCdn(target);
                    } finally {
                        if (cdnBtn && document.body.contains(cdnBtn)) {
                            cdnBtn.disabled = false;
                            cdnBtn.textContent = 'Use';
                        }
                    }
                };
            }
            const hfScope = document.getElementById('tv-hf-vis-scope');
            if (hfScope) hfScope.onchange = () => { this._hfVisScope = hfScope.value || 'both'; };
            const hfDet = document.getElementById('tv-hf-vis-det');
            if (hfDet) hfDet.ontoggle = () => { this._hfVisExpanded = Boolean(hfDet.open); };
            const hfRef = document.getElementById('tv-hf-vis-refresh');
            if (hfRef) hfRef.onclick = async () => { await this.refreshHfSpacesVisibility(true); rerender(); };
            const hfSave = document.getElementById('tv-hf-tok-save');
            if (hfSave) {
                hfSave.onclick = async () => {
                    const inp = document.getElementById('tv-hf-tok-input');
                    const raw = inp ? inp.value : '';
                    if (!String(raw || '').trim()) {
                        this._hfVisMsg = 'Paste an HF token before clicking Save.';
                        this._hfVisMsgOk = false;
                        rerender();
                        return;
                    }
                    const ok = await this.saveHfToken(raw);
                    if (inp) inp.value = '';
                    this._hfVisMsg = ok ? 'HF token saved encrypted (AES-GCM · hidden).' : 'Failed to save HF token.';
                    this._hfVisMsgOk = ok;
                    if (ok) await this.refreshHfSpacesVisibility(true);
                    rerender();
                };
            }
            const hfClr = document.getElementById('tv-hf-tok-clear');
            if (hfClr) hfClr.onclick = () => { this.clearHfToken(); rerender(); };
            const hfPub = document.getElementById('tv-hf-set-public');
            if (hfPub) {
                hfPub.onclick = async () => {
                    const inp = document.getElementById('tv-hf-tok-input');
                    const typed = inp ? inp.value : '';
                    if (inp) inp.value = '';
                    await this.setHfSpacesVisibility(false, this._hfVisScope || 'both', typed);
                    rerender();
                };
            }
            const hfPriv = document.getElementById('tv-hf-set-private');
            if (hfPriv) {
                hfPriv.onclick = async () => {
                    const inp = document.getElementById('tv-hf-tok-input');
                    const typed = inp ? inp.value : '';
                    if (inp) inp.value = '';
                    await this.setHfSpacesVisibility(true, this._hfVisScope || 'both', typed);
                    rerender();
                };
            }
            const hfUseNow = document.getElementById('tv-hf-use-mirror-now');
            if (hfUseNow) hfUseNow.onclick = () => this.switchCdn('hf');
            document.querySelectorAll('.tv-bs-match-ui-btn').forEach((mBtn) => {
                mBtn.onclick = (ev) => {
                    if (ev && ev.stopPropagation) ev.stopPropagation();
                    this.switchToBranch(mBtn.getAttribute('data-branch') || '');
                };
            });
            const unmuteBtn = document.getElementById('tv-bs-unmute-mm');
            if (unmuteBtn) {
                unmuteBtn.onclick = (ev) => {
                    if (ev && ev.stopPropagation) ev.stopPropagation();
                    this.unmuteMismatch(unmuteBtn.getAttribute('data-pair') || '');
                    rerender();
                };
            }
            if (typeof window !== 'undefined' && window.TVDevSyncUI && typeof window.TVDevSyncUI.bindEvents === 'function') {
                const activeBranch = (this.previews || []).find((p) => p && p.slug === (window.TV_APP_PREVIEW || ''))?.branch || ((window.TV_APP_PREVIEW === 'dev') ? 'dev' : (mon?.loadedBuild?.branch || 'main'));
                window.TVDevSyncUI.bindEvents(rerender, activeBranch);
            }
        }

        async refreshRemoteStatus(monitor, opts = {}) {
            const activeCdn = this.getActiveCdn();
            const repoSlug = opts.repoSlug || 'bunqi8/tv-app';
            const activeBranch = opts.branch || 'main';
            const wfFile = opts.workflowFile || 'deploy.yml';
            const force = Boolean(opts.force);
            const sharedKey = `${activeCdn}:${repoSlug}:${activeBranch}`;
            const GH_KEY = 'tv_gh_status_cache_v1';
            const HF_KEY = 'tv_hf_status_cache_v1';

            if (activeCdn === 'hf') {
                let usedShared = false;
                if (!force) {
                    try {
                        const sh = JSON.parse(localStorage.getItem(HF_KEY) || 'null');
                        if (sh && sh.key === sharedKey && (Date.now() - Number(sh.ts || 0)) < 45000 && sh.remoteCommit) {
                            monitor.remoteCommit = sh.remoteCommit;
                            monitor.latestWorkflowRun = null;
                            usedShared = true;
                        }
                    } catch (_) {}
                }
                if (!usedShared) {
                    monitor.lastRemoteCheckedAt = Date.now();
                    const hfRes = await this.fetchHfSpaceCommit(repoSlug);
                    if (hfRes && hfRes.ok && hfRes.commit) {
                        monitor.remoteCommit = hfRes.commit;
                        monitor.latestWorkflowRun = null;
                        try {
                            localStorage.setItem(HF_KEY, JSON.stringify({ key: sharedKey, ts: Date.now(), remoteCommit: monitor.remoteCommit }));
                        } catch (_) {}
                    }
                }
                return;
            }

            if (Date.now() < monitor.rateLimitedUntil) return;
            const tokens = await monitor._resolveGitHubTokens();
            if (tokens.length > 0 && !monitor._hasResolvedPat) {
                monitor._hasResolvedPat = true;
                monitor.refreshConfig = monitor._loadRefreshConfig();
            }
            const mSt = typeof monitor.computeFrontendState === 'function' ? monitor.computeFrontendState() : null;
            const isProg = Boolean(mSt && /^(deploying|pending_pages|deploying_newer|pending_newer)$/.test(mSt.kind));
            const ttlMs = tokens.length > 0 ? (isProg ? 25000 : 45000) : 300000;
            let usedShared = false;
            if (!force) {
                try {
                    const sh = JSON.parse(localStorage.getItem(GH_KEY) || 'null');
                    if (sh && sh.key === sharedKey && (Date.now() - Number(sh.ts || 0)) < ttlMs) {
                        if (sh.remoteCommit) monitor.remoteCommit = sh.remoteCommit;
                        if (sh.latestWorkflowRun) monitor.latestWorkflowRun = sh.latestWorkflowRun;
                        usedShared = true;
                        if (window.TVGitHubQuotaTracker && window.TVGitHubQuotaTracker._recordSaved) {
                            window.TVGitHubQuotaTracker._recordSaved(`https://api.github.com/repos/${repoSlug}/commits/${activeBranch}`);
                        }
                    }
                } catch (_) {}
            }
            if (!usedShared && (tokens.length > 0 || force)) {
                monitor.lastRemoteCheckedAt = Date.now();
                const { cRes, rRes } = await monitor._fetchGitHubStatusPair(tokens);
                const isRL = (r) => r && (r.status === 429 || (r.status === 403 && r.headers && (r.headers.get('X-RateLimit-Remaining') === '0' || Number(r.headers.get('X-RateLimit-Remaining')) === 0)));
                if ((cRes && cRes.ok) || (rRes && rRes.ok)) {
                    monitor.rateLimitedUntil = 0;
                    try { localStorage.removeItem('tv_gh_build_status_rl_until'); } catch (_) {}
                }
                if (isRL(cRes) || isRL(rRes)) {
                    const rst = (cRes && cRes.headers && cRes.headers.get('X-RateLimit-Reset')) || (rRes && rRes.headers && rRes.headers.get('X-RateLimit-Reset'));
                    const rstMs = rst ? Number(rst) * 1000 : 0;
                    monitor.rateLimitedUntil = rstMs > Date.now() ? rstMs : (Date.now() + 15 * 60 * 1000);
                    try { localStorage.setItem('tv_gh_build_status_rl_until', String(monitor.rateLimitedUntil)); } catch (_) {}
                }
                if (cRes && cRes.ok) {
                    const cJson = await cRes.json().catch(() => null);
                    if (cJson && cJson.sha) {
                        const msgLines = String((cJson.commit && cJson.commit.message) || '').split('\n');
                        monitor.remoteCommit = {
                            provider: 'gh',
                            sha: cJson.sha,
                            short_sha: cJson.sha.slice(0, 7),
                            committed_at: (cJson.commit && ((cJson.commit.committer && cJson.commit.committer.date) || (cJson.commit.author && cJson.commit.author.date))) || '',
                            author: (cJson.commit && cJson.commit.author && cJson.commit.author.name) || '',
                            message: msgLines[0] || '',
                            html_url: cJson.html_url || `https://github.com/${repoSlug}/commit/${cJson.sha}`
                        };
                    }
                }
                if (rRes && rRes.ok) {
                    const rJson = await rRes.json().catch(() => null);
                    const run = rJson && Array.isArray(rJson.workflow_runs) ? rJson.workflow_runs[0] : null;
                    if (run) {
                        monitor.latestWorkflowRun = {
                            id: run.id,
                            run_number: run.run_number,
                            status: run.status,
                            conclusion: run.conclusion,
                            head_sha: run.head_sha,
                            short_sha: String(run.head_sha || '').slice(0, 7),
                            created_at: run.created_at,
                            updated_at: run.updated_at,
                            html_url: run.html_url
                        };
                    }
                }
                try {
                    localStorage.setItem(GH_KEY, JSON.stringify({ key: sharedKey, ts: Date.now(), remoteCommit: monitor.remoteCommit, latestWorkflowRun: monitor.latestWorkflowRun }));
                } catch (_) {}
                const rc = monitor.remoteCommit;
                const wfNow = monitor.latestWorkflowRun;
                const ld = monitor.loadedBuild;
                const wfMatches = Boolean(wfNow && wfNow.head_sha && rc && rc.sha && wfNow.head_sha === rc.sha);
                const ageMs = (rc && rc.committed_at) ? (Date.now() - Date.parse(rc.committed_at)) : 0;
                if (rc && rc.sha && ld && ld.sha && rc.sha !== ld.sha && !wfMatches && ageMs >= 45000 && monitor._workflowDispatchToken) {
                    monitor._dispatchWorkflowRun(rc.sha, true);
                }
            }
            void wfFile;
        }

        renderQuotaCardHtml(monitor, escapeHtml) {
            const activeCdn = this.getActiveCdn();
            const tracker = window.TVGitHubQuotaTracker;
            const hfTracker = window.TVHfQuotaTracker;
            if (!tracker && !hfTracker) return '';
            const s = (tracker && typeof tracker.getStats === 'function') ? tracker.getStats() : { calls1m: 0, calls1h: 0, savedDup: 0, bySrc: {}, byPat: {}, header: null };
            const hfS = (hfTracker && typeof hfTracker.getStats === 'function') ? hfTracker.getStats() : { calls1m: 0, calls5m: 0, calls1h: 0, savedDup: 0, header: null };

            if (activeCdn === 'hf') {
                const h = hfS.header;
                const quotaLine = (h && h.limit)
                    ? `${Number(h.remaining ?? h.limit).toLocaleString()} / ${Number(h.limit).toLocaleString()} (${Math.round((h.windowSec || 300) / 60)}m window)`
                    : 'No HF limit header yet';
                const qColor = (h && h.remaining !== null && h.remaining <= 20) ? 'var(--p-err)' : 'var(--p-ok)';
                const ghExtra = s.calls1h > 0 ? `GH:${s.calls1h}/1h` : 'GH status: paused';
                return `
                    <div style="margin-top:7px;font-size:10.5px;">
                        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:3px;color:var(--p-mut);gap:6px;">
                            <span>HF API: <b style="color:var(--p-fg);">${hfS.calls1m}/1m · ${hfS.calls1h}/1h</b>${hfS.savedDup > 0 ? ` <span style="color:var(--p-ok);">(-${hfS.savedDup} dup)</span>` : ''}</span>
                            <span style="display:inline-flex;align-items:center;gap:5px;">
                                <button id="tv-gh-usage-details-btn" type="button" class="cbs-btn" style="padding:1px 6px;font-size:10px;">Details ↗</button>
                                <button id="tv-gh-usage-clear-btn" type="button" class="cbs-btn" style="padding:1px 6px;font-size:10px;">Reset</button>
                            </span>
                        </div>
                        <div style="color:${qColor};font-weight:600;">${escapeHtml(quotaLine)} <span style="color:var(--p-mut);font-weight:400;">(${escapeHtml(ghExtra)})</span></div>
                    </div>
                `;
            }

            const h = s.header;
            let acctMap = {};
            try { acctMap = JSON.parse(localStorage.getItem('tv_gh_pat_accounts_v1') || '{}') || {}; } catch (_) {}
            const activeLogin = h && h.auth && h.pat && acctMap[h.pat] && acctMap[h.pat].login ? `@${acctMap[h.pat].login}` : '';
            const quotaLabel = h && h.auth ? (activeLogin ? `${activeLogin} · ${h.pat || 'PAT'}` : (h.pat || 'PAT')) : 'No PAT';
            const hasPat = monitor && typeof monitor._hasAnyGitHubToken === 'function' ? monitor._hasAnyGitHubToken() : false;
            const quotaLine = (h && h.limit)
                ? `${Number(h.remaining).toLocaleString()} / ${Number(h.limit).toLocaleString()} (${quotaLabel})`
                : (hasPat ? 'No headers yet (PAT configured)' : 'No headers yet (No PAT · Manual default)');
            const srcParts = Object.entries(s.bySrc || {}).filter(([, cnt]) => cnt > 0).map(([k, cnt]) => `${k}:${cnt}`).join(' · ') || 'none';
            const patTags = Object.keys(s.byPat || {}).filter((t) => t && t !== 'none');
            const distinctAccts = new Set(patTags.map((t) => acctMap[t] && acctMap[t].login).filter(Boolean));
            const acctSummary = patTags.length > 1
                ? (distinctAccts.size > 0
                    ? ` · ${patTags.length} PATs (${distinctAccts.size} ${distinctAccts.size === 1 ? 'acct' : 'accts'})`
                    : ` · ${patTags.length} PATs`)
                : '';
            const quotaColor = (h && h.remaining !== null && h.remaining <= 10) ? 'var(--p-err)' : ((h && h.auth) ? 'var(--p-ok)' : 'var(--p-warn)');

            return `
                <div style="margin-top:7px;font-size:10.5px;">
                    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:3px;color:var(--p-mut);gap:6px;">
                        <span>API: <b style="color:var(--p-fg);">${s.calls1m}/1m · ${s.calls1h}/1h</b>${s.savedDup > 0 ? ` <span style="color:var(--p-ok);" title="Calls avoided by in-flight & cross-tab dedup">(−${s.savedDup} dup)</span>` : ''}</span>
                        <span style="display:inline-flex;align-items:center;gap:5px;">
                            <button id="tv-gh-usage-details-btn" type="button" class="cbs-btn" style="padding:1px 6px;font-size:10px;">Details ↗</button>
                            <button id="tv-gh-usage-clear-btn" type="button" class="cbs-btn" style="padding:1px 6px;font-size:10px;">Reset</button>
                        </span>
                    </div>
                    <div style="color:${quotaColor};font-weight:600;">${escapeHtml(quotaLine)} <span style="color:var(--p-mut);font-weight:400;">(${escapeHtml(srcParts)}${escapeHtml(acctSummary)})</span></div>
                </div>
            `;
        }

        renderBuildAlertBanner(monitor, st, loaded, live, remote, wf, helpers = {}) {
            const b = monitor && monitor.alertBanner;
            if (!b) return;
            const escapeHtml = helpers.escapeHtml || ((s) => String(s || ''));
            const repoSlug = helpers.repoSlug || 'bunqi8/tv-app';
            const wfFile = helpers.workflowFile || 'deploy.yml';
            const alertKey = `${st.kind}:${live.short_sha || remote.short_sha || ''}`;
            b.style.display = 'flex';
            b.style.animation = 'none';
            b.style.border = 'none';
            const isHf = this.getActiveCdn() === 'hf';
            const wfMatchesRemote = Boolean(wf && wf.head_sha && remote && remote.sha && wf.head_sha === remote.sha);
            const wfMatchesLive = Boolean(wf && wf.head_sha && live && live.sha && wf.head_sha === live.sha);
            const showBuildRun = st.kind === 'reload_needed' ? (wfMatchesRemote || wfMatchesLive) : wfMatchesRemote;
            const buildPageUrl = isHf
                ? ((remote && remote.html_url) || `https://huggingface.co/spaces/${repoSlug}/tree/main`)
                : ((showBuildRun && wf.html_url) || remote.html_url || live.html_url || `https://github.com/${repoSlug}/actions`);
            const buildLinkLabel = isHf
                ? '↗ HF Space'
                : ((showBuildRun && wf.run_number) ? `↗ Build #${escapeHtml(wf.run_number)}` : (showBuildRun ? '↗ Build' : '↗ Actions'));
            const buildLinkHtml = `<a id="tv-commit-banner-build-link" href="${escapeHtml(buildPageUrl)}" target="_blank" rel="noopener noreferrer" title="Open build page in new tab" style="background:rgba(255,255,255,0.16);color:#ffffff;border:1px solid rgba(255,255,255,0.34);border-radius:4px;padding:2px 7px;font-weight:700;font-size:10.5px;text-decoration:none;white-space:nowrap;">${buildLinkLabel}</a>`;
            const behindBtnHtml = `<button id="tv-commit-banner-layer" type="button" style="background:none;border:none;color:rgba(255,255,255,0.8);cursor:pointer;padding:2px 4px;line-height:1;display:inline-flex;align-items:center;"></button>`;
            const closeBtnHtml = (t = 'Dismiss') => `<button id="tv-commit-banner-close" type="button" title="${t}" style="background:none;border:none;color:rgba(255,255,255,0.8);cursor:pointer;font-size:13px;padding:0 3px;line-height:1;">✕</button>`;

            if (st.kind === 'reload_needed') {
                b.style.background = '#1e3a8a';
                b.style.borderTop = '1px solid #3b82f6';
                const isAutoCounting = Boolean(monitor._autoReloadTimer && monitor._autoReloadRemainingSec > 0);
                b.innerHTML = `
                    <div class="tv-cb-msg">
                        <span style="flex-shrink:0;">🚀</span>
                        <span class="tv-cb-text">Update <code style="background:rgba(0,0,0,0.28);padding:1px 4px;border-radius:3px;">${escapeHtml(live.short_sha || '')}</code> live · tab <code>${escapeHtml(loaded.short_sha || '')}</code>${isAutoCounting ? ` · <span style="color:#fde68a;">${monitor._autoReloadRemainingSec}s</span>` : ''}</span>
                    </div>
                    <div class="tv-cb-actions">
                        <button id="tv-commit-banner-reload" type="button" style="background:#ffffff;color:#1d4ed8;border:none;border-radius:4px;padding:3px 8px;font-weight:800;font-size:11px;cursor:pointer;white-space:nowrap;">⚡ Reload</button>
                        ${isAutoCounting ? `<button id="tv-commit-banner-cancel-auto" type="button" title="Cancel auto-reload for this update" style="background:rgba(255,255,255,0.16);color:#fde68a;border:1px solid rgba(253,230,138,0.55);border-radius:4px;padding:2px 7px;font-weight:700;font-size:10.5px;cursor:pointer;white-space:nowrap;">Cancel</button>` : ''}
                        ${buildLinkHtml}
                        <button id="tv-commit-banner-details" type="button" style="background:rgba(255,255,255,0.14);color:#ffffff;border:1px solid rgba(255,255,255,0.3);border-radius:4px;padding:2px 7px;font-weight:600;font-size:10.5px;cursor:pointer;white-space:nowrap;">Details</button>
                        ${behindBtnHtml}
                        ${closeBtnHtml()}
                    </div>
                `;
            } else if (st.kind === 'deploying_newer' || st.kind === 'pending_newer') {
                b.style.background = '#451a03';
                b.style.borderTop = '1px solid #d97706';
                const runTag = (wfMatchesRemote && wf.run_number) ? `#${escapeHtml(wf.run_number)}` : (wfMatchesRemote ? 'CDN' : 'awaiting run');
                const actionVerb = st.kind === 'deploying_newer' ? 'Building' : 'Pending';
                b.innerHTML = `
                    <div class="tv-cb-msg">
                        <span style="flex-shrink:0;">⏳</span>
                        <span class="tv-cb-text">${actionVerb} <code style="background:rgba(0,0,0,0.28);padding:1px 4px;border-radius:3px;">${escapeHtml(remote.short_sha || '')}</code> (${runTag}) · live <code>${escapeHtml(live.short_sha || '')}</code></span>
                    </div>
                    <div class="tv-cb-actions">
                        ${buildLinkHtml}
                        <button id="tv-commit-banner-check" type="button" style="background:#fef3c7;color:#78350f;border:none;border-radius:4px;padding:3px 8px;font-weight:800;font-size:10.5px;cursor:pointer;white-space:nowrap;">↻ Check</button>
                        <button id="tv-commit-banner-reload" type="button" title="Reload intermediate build ${escapeHtml(live.short_sha || '')} now" style="background:rgba(255,255,255,0.14);color:#ffffff;border:1px solid rgba(255,255,255,0.3);border-radius:4px;padding:2px 7px;font-weight:600;font-size:10.5px;cursor:pointer;white-space:nowrap;">Reload ${escapeHtml(live.short_sha || '')}</button>
                        ${behindBtnHtml}
                        ${closeBtnHtml('Minimize alert')}
                    </div>
                `;
            } else if (st.kind === 'awaiting_run' || st.kind === 'deploying' || st.kind === 'pending_pages') {
                b.style.background = '#451a03';
                b.style.borderTop = '1px solid #d97706';
                const wfWorkflowUrl = `https://github.com/${repoSlug}/actions/workflows/${wfFile}`;
                const lastRunHint = (!wfMatchesRemote && wf.run_number) ? ` (last #${escapeHtml(wf.run_number)} was ${escapeHtml(wf.short_sha || '')})` : '';
                const bannerCopy = st.kind === 'awaiting_run'
                    ? `No CI run yet for <code style="background:rgba(0,0,0,0.28);padding:1px 4px;border-radius:3px;">${escapeHtml(remote.short_sha || '')}</code>${lastRunHint} · on <code>${escapeHtml(loaded.short_sha || '')}</code>`
                    : `Updating → <code style="background:rgba(0,0,0,0.28);padding:1px 4px;border-radius:3px;">${escapeHtml(remote.short_sha || '')}</code> (${(wfMatchesRemote && wf.run_number) ? `#${escapeHtml(wf.run_number)}` : 'CDN'}) · on <code>${escapeHtml(loaded.short_sha || '')}</code>`;
                const actionTriggerHtml = st.kind === 'awaiting_run'
                    ? (monitor._workflowDispatchToken
                        ? `<button id="tv-commit-banner-dispatch" type="button" style="background:#fef3c7;color:#78350f;border:none;border-radius:4px;padding:2px 8px;font-weight:800;font-size:10.5px;cursor:pointer;white-space:nowrap;">▶ Run Deploy</button>`
                        : `<a id="tv-commit-banner-build-link" href="${escapeHtml(wfWorkflowUrl)}" target="_blank" rel="noopener noreferrer" title="GitHub skipped auto-trigger — open Actions to click Run workflow" style="background:#fef3c7;color:#78350f;border-radius:4px;padding:2px 8px;font-weight:800;font-size:10.5px;text-decoration:none;white-space:nowrap;">↗ Run Workflow</a>`)
                    : buildLinkHtml;
                b.innerHTML = `
                    <div class="tv-cb-msg">
                        <span style="flex-shrink:0;">⏳</span>
                        <span class="tv-cb-text">${bannerCopy}</span>
                    </div>
                    <div class="tv-cb-actions">
                        ${actionTriggerHtml}
                        <button id="tv-commit-banner-check" type="button" style="background:rgba(255,255,255,0.14);color:#fef3c7;border:1px solid rgba(251,191,36,0.55);border-radius:4px;padding:2px 8px;font-weight:700;font-size:10.5px;cursor:pointer;white-space:nowrap;">↻ Check</button>
                        ${behindBtnHtml}
                        ${closeBtnHtml('Minimize alert')}
                    </div>
                `;
            } else if (st.kind === 'deploy_failed') {
                b.style.background = '#450a0a';
                b.style.borderTop = '1px solid #ef4444';
                b.innerHTML = `
                    <div class="tv-cb-msg">
                        <span style="flex-shrink:0;">⚠️</span>
                        <span class="tv-cb-text">Deploy <code style="background:rgba(0,0,0,0.28);padding:1px 4px;border-radius:3px;">${escapeHtml(remote.short_sha || '')}</code> failed · live <code>${escapeHtml(loaded.short_sha || '')}</code></span>
                    </div>
                    <div class="tv-cb-actions">
                        <a id="tv-commit-banner-build-link" href="${escapeHtml(buildPageUrl)}" target="_blank" rel="noopener noreferrer" style="background:#ffffff;color:#991b1b;border-radius:4px;padding:2px 8px;font-weight:700;font-size:10.5px;text-decoration:none;white-space:nowrap;">Logs</a>
                        ${behindBtnHtml}
                        ${closeBtnHtml()}
                    </div>
                `;
            }
            if (window.TVNotify && typeof window.TVNotify.placeBanner === 'function') {
                window.TVNotify.placeBanner(b, 'commit:' + alertKey, document.getElementById('tv-commit-banner-layer'));
            }
            const buildLink = b.querySelector('#tv-commit-banner-build-link');
            if (buildLink) buildLink.onclick = (ev) => ev.stopPropagation();
            const msgBox = b.querySelector('.tv-cb-msg');
            if (msgBox) {
                msgBox.style.cursor = 'pointer';
                msgBox.onclick = (ev) => { ev.stopPropagation(); if (!monitor.isPopoverOpen) monitor.togglePopover(); };
            }
            const relBtn = document.getElementById('tv-commit-banner-reload');
            if (relBtn) relBtn.onclick = () => monitor._triggerReloadNow(live.sha || '');
            const cancelAutoBtn = document.getElementById('tv-commit-banner-cancel-auto');
            if (cancelAutoBtn) {
                cancelAutoBtn.onclick = () => {
                    monitor._autoReloadCancelledSha = String(live.sha || '');
                    monitor._cancelAutoReloadTimer();
                    monitor.render();
                };
            }
            const detBtn = document.getElementById('tv-commit-banner-details');
            if (detBtn) detBtn.onclick = (ev) => { ev.stopPropagation(); if (!monitor.isPopoverOpen) monitor.togglePopover(); };
            const dispBtn = document.getElementById('tv-commit-banner-dispatch');
            if (dispBtn) {
                dispBtn.onclick = async () => {
                    dispBtn.disabled = true;
                    dispBtn.textContent = 'Triggering…';
                    await monitor._dispatchWorkflowRun((remote && remote.sha) || '', false);
                    monitor.render();
                };
            }
            const chkBtn = document.getElementById('tv-commit-banner-check');
            if (chkBtn) chkBtn.onclick = () => {
                chkBtn.disabled = true;
                chkBtn.textContent = '↻ Checking…';
                monitor.refresh({ checkRemote: true, force: true });
            };
            const clsBtn = document.getElementById('tv-commit-banner-close');
            if (clsBtn) {
                clsBtn.onclick = () => {
                    if (st.kind === 'reload_needed' && live && live.sha) {
                        monitor._autoReloadCancelledSha = String(live.sha);
                        monitor._cancelAutoReloadTimer();
                    }
                    monitor._dismissedAlertKey = alertKey;
                    b.style.display = 'none';
                    b.style.animation = 'none';
                    monitor.render();
                };
            }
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
    if (_mon && typeof _mon.render === 'function') setTimeout(() => { try { _mon.render(); } catch (_) {} }, 0);
    try {
        window.TVBranchSwitcher.fetchPreviews(false).then(() => {
            const m = window.TVCommitStatus || window.TVBuildStatus;
            if (m && typeof m.render === 'function') try { m.render(); } catch (_) {}
        }).catch(() => {});
    } catch (_) {}
})(window);
