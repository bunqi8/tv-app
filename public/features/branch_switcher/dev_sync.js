/**
 * One-click `Sync -> dev` control row for Deploy & Status (Browser UI).
 * Renders a dedicated `dev Sync:` row below `Branch:` with a feat/* target picker,
 * 1-click GitHub Merge API execution, and non-blocking inline manual fallback on
 * conflicts or missing browser PAT.
 */
(function (root) {
    'use strict';

    const DEV_SYNC_PAT_STORAGE_KEY = 'tv_dev_sync_pat_enc_v1';

    class DevSyncUI {
        constructor() {
            this.statusText = '';
            this.statusKind = ''; // 'ok' | 'warn' | 'err' | 'info'
            this.manualCmd = '';
            this.selectedTarget = '';
            this.busy = false;
            this.needsManualPat = false;
            this.saveManualPat = true;
            this._draftPat = '';
        }

        _getRepoSlug() {
            const bs = root.TVBuildStatus;
            if (typeof root.TV_APP_REPO === 'string' && root.TV_APP_REPO) return root.TV_APP_REPO;
            if (bs && bs.loadedBuild && bs.loadedBuild.repo) return String(bs.loadedBuild.repo);
            if (bs && bs.liveDeployedBuild && bs.liveDeployedBuild.repo) return String(bs.liveDeployedBuild.repo);
            return 'bunqi8/tv-app';
        }

        _isPlainToken(v) {
            const s = String(v || '').trim();
            return s.length >= 6 && !s.startsWith('enc:') && !s.startsWith('b64:');
        }

        _scanLocalGitHubPats() {
            const out = [];
            const push = (v) => { if (this._isPlainToken(v)) out.push(String(v).trim()); };
            const ls = root.localStorage;
            if (!ls || typeof ls.getItem !== 'function') return out;

            try { push(ls.getItem('tv_master_gist_token')); } catch (_) {}
            try {
                const accts = JSON.parse(ls.getItem('tv_gh_accounts_v1') || '[]');
                if (Array.isArray(accts)) accts.forEach((a) => { push(a && (a.token || a.pat)); });
            } catch (_) {}
            for (const key of ['tv_endpoints', 'mt5_endpoints_v1']) {
                try {
                    const eps = JSON.parse(ls.getItem(key) || '[]');
                    if (Array.isArray(eps)) eps.forEach((ep) => { if (ep) { push(ep.gistToken); push(ep.githubToken); } });
                } catch (_) {}
            }
            try {
                const list = JSON.parse(ls.getItem('tv_script_tokens') || '[]');
                if (Array.isArray(list)) {
                    list.forEach((item) => { push(typeof item === 'string' ? item : (item && (item.token || item.pat))); });
                }
            } catch (_) {}
            try { push(JSON.parse(ls.getItem('tv_broker_engine_config') || 'null')?.githubPat); } catch (_) {}
            try { push(JSON.parse(ls.getItem('tv_oci_ip_guard_v1') || 'null')?.vaultToken); } catch (_) {}
            try { push(JSON.parse(ls.getItem('tv_oci_vault_cfg_v1') || 'null')?.vaultToken); } catch (_) {}
            return out;
        }

        async _getSavedDevSyncPat() {
            try {
                const ls = root.localStorage;
                const enc = (ls && typeof ls.getItem === 'function')
                    ? String(ls.getItem(DEV_SYNC_PAT_STORAGE_KEY) || '').trim()
                    : '';
                if (!enc) return '';
                const api = root.MT5API;
                if (api && typeof api.decryptVaultSecret === 'function') {
                    return String((await api.decryptVaultSecret(enc)) || '').trim();
                }
                if (enc.startsWith('b64:v1:') && typeof atob === 'function') {
                    return decodeURIComponent(escape(atob(enc.slice(7))));
                }
                return enc;
            } catch (_) {
                return '';
            }
        }

        async _saveDevSyncPat(rawToken) {
            const clean = String(rawToken || '').trim();
            if (!clean) return false;
            try {
                const ls = root.localStorage;
                if (!ls || typeof ls.setItem !== 'function') return false;
                const api = root.MT5API;
                let payload = clean;
                if (api && typeof api.encryptVaultSecret === 'function') {
                    payload = await api.encryptVaultSecret(clean);
                } else if (typeof btoa === 'function') {
                    payload = 'b64:v1:' + btoa(unescape(encodeURIComponent(clean)));
                }
                ls.setItem(DEV_SYNC_PAT_STORAGE_KEY, payload);
                return true;
            } catch (_) {
                return false;
            }
        }

        async _resolveGitHubTokens() {
            const raw = [];
            const bs = root.TVBuildStatus;
            if (bs && bs._devSyncToken) raw.push(bs._devSyncToken);
            if (bs && bs._workflowDispatchToken) raw.push(bs._workflowDispatchToken);
            const savedPat = await this._getSavedDevSyncPat();
            if (savedPat) raw.push(savedPat);
            const api = root.MT5API;
            if (api && typeof api._resolveAllGitHubPats === 'function') {
                try {
                    const resolved = await api._resolveAllGitHubPats();
                    if (Array.isArray(resolved)) raw.push(...resolved);
                } catch (_) {}
            }
            if (api) {
                if (api.masterGistToken) raw.push(api.masterGistToken);
                if (Array.isArray(api.endpoints)) {
                    api.endpoints.forEach((ep) => {
                        if (ep) {
                            if (ep.gistToken) raw.push(ep.gistToken);
                            if (ep.githubToken) raw.push(ep.githubToken);
                        }
                    });
                }
            }
            const insp = root.TVGithubApiInspector;
            if (insp && Array.isArray(insp._extraResolvedPats)) raw.push(...insp._extraResolvedPats);
            raw.push(...this._scanLocalGitHubPats());

            const seen = new Set();
            const out = [];
            for (const item of raw) {
                if (!this._isPlainToken(item)) continue;
                const s = String(item).trim();
                if (seen.has(s)) continue;
                seen.add(s);
                out.push(s);
            }
            return out;
        }

        _getGitHubToken() {
            const bs = root.TVBuildStatus;
            if (bs && bs._devSyncToken) return String(bs._devSyncToken).trim();
            if (bs && bs._workflowDispatchToken) return String(bs._workflowDispatchToken).trim();
            return this._scanLocalGitHubPats()[0] || '';
        }

        isEligibleBranch(branch) {
            const b = String(branch || '').trim();
            return Boolean(b) && b !== 'main' && b !== 'dev' && b !== 'HEAD';
        }

        _getFeatPreviews(previews) {
            const list = Array.isArray(previews) ? previews : (root.TVBranchSwitcher?.previews || []);
            return list.filter((p) => p && this.isEligibleBranch(p.branch));
        }

        resolveTargetBranch(activeBranch, previews) {
            if (typeof document !== 'undefined') {
                const sel = document.getElementById('tv-dev-sync-sel');
                if (sel && sel.value && this.isEligibleBranch(sel.value)) {
                    this.selectedTarget = String(sel.value).trim();
                    return this.selectedTarget;
                }
            }
            const feats = this._getFeatPreviews(previews);
            if (this.selectedTarget && feats.some((p) => p.branch === this.selectedTarget)) {
                return this.selectedTarget;
            }
            if (this.isEligibleBranch(activeBranch)) return String(activeBranch).trim();
            return feats[0] ? String(feats[0].branch).trim() : '';
        }

        renderButtonHtml() {
            return '';
        }

        renderStatusHtml() {
            return '';
        }

        renderRowHtml(activeBranch, esc, previews) {
            const feats = this._getFeatPreviews(previews);
            const target = this.resolveTargetBranch(activeBranch, previews);
            const repo = this._getRepoSlug();
            const actionsUrl = `https://github.com/${repo}/actions/workflows/integrate-dev.yml`;
            const issuesUrl = `https://github.com/${repo}/issues?q=is%3Aopen+%22%5Bdev-sync%5D%22`;

            const optsHtml = feats.length
                ? feats.map((p) => {
                    const sel = p.branch === target ? 'selected' : '';
                    return `<option value="${esc(p.branch)}" ${sel}>${esc(p.branch)} (${esc(p.short_sha || '')})</option>`;
                }).join('')
                : `<option value="">No active feat/* previews</option>`;

            const canSync = Boolean(target) && !this.busy;
            const btnLabel = this.busy ? 'Syncing…' : 'Sync → dev';
            const statusColor = this.statusKind === 'ok'
                ? 'var(--p-ok,#089981)'
                : (this.statusKind === 'err' ? 'var(--p-err,#f23645)' : 'var(--p-warn,#d97706)');

            return `
                <span class="cbs-k" style="color:var(--p-mut,#6a6d78);">dev Sync:</span>
                <div style="display:flex;flex-direction:column;gap:4px;min-width:0;">
                    <div style="display:flex;align-items:center;gap:5px;flex-wrap:nowrap;min-width:0;">
                        <select id="tv-dev-sync-sel" class="cbs-sel" style="flex:1 1 auto;min-width:0;background:var(--p-bg,#ffffff);color:var(--p-fg,#131722);border:1px solid var(--p-bds,#d1d4dc);border-radius:4px;padding:3px 6px;font-size:11px;cursor:pointer;">
                            ${optsHtml}
                        </select>
                        <button id="tv-commit-branch-sync-dev" type="button" data-branch="${esc(target)}" ${canSync ? '' : 'disabled'} title="${target ? `Merge ${esc(target)} into dev (aborts cleanly on conflict)` : 'No feature branch selected'}" class="cbs-btn" style="flex-shrink:0;background:var(--p-bg,#ffffff);color:${target ? 'var(--p-ok,#089981)' : 'var(--p-mut,#6a6d78)'};border:1px solid ${target ? 'rgba(8,153,129,0.55)' : 'var(--p-bds,#d1d4dc)'};border-radius:4px;padding:3px 8px;font-size:10.5px;font-weight:600;cursor:${canSync ? 'pointer' : 'default'};">${btnLabel}</button>
                    </div>
                    ${this.statusText ? `
                    <div id="tv-dev-sync-status" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:10px;line-height:1.35;color:${statusColor};font-weight:600;">
                        <span>${esc(this.statusText)}</span>
                        ${this.manualCmd ? `<button id="tv-dev-sync-copy-cmd" type="button" class="cbs-btn" style="padding:1px 6px;font-size:9.5px;">Copy Fallback Cmd</button>` : ''}
                        ${(this.statusKind === 'err' || this.statusKind === 'warn') ? `<a href="${esc(issuesUrl)}" target="_blank" rel="noopener noreferrer" style="color:var(--p-acc,#2962ff);text-decoration:underline;">Conflicts ↗</a><a href="${esc(actionsUrl)}" target="_blank" rel="noopener noreferrer" style="color:var(--p-acc,#2962ff);text-decoration:underline;">Actions ↗</a>` : ''}
                    </div>` : ''}
                    ${this.needsManualPat ? `
                    <div id="tv-dev-sync-pat-row" style="display:flex;align-items:center;gap:4px;flex-wrap:nowrap;min-width:0;">
                        <input id="tv-dev-sync-pat-input" type="password" autocomplete="off" spellcheck="false" value="${esc(this._draftPat)}" placeholder="Paste GitHub PAT (repo write)…" ${this.busy ? 'disabled' : ''} style="flex:1 1 auto;min-width:0;background:var(--p-bg,#ffffff);color:var(--p-fg,#131722);border:1px solid var(--p-bds,#d1d4dc);border-radius:4px;padding:2px 6px;font-size:10.5px;" />
                        <label title="Save encrypted PAT in browser for future Sync → dev clicks" style="display:flex;align-items:center;gap:2px;font-size:10px;color:var(--p-mut,#6a6d78);cursor:pointer;flex-shrink:0;">
                            <input id="tv-dev-sync-pat-save" type="checkbox" ${this.saveManualPat ? 'checked' : ''} style="margin:0;cursor:pointer;" />Save
                        </label>
                        <button id="tv-dev-sync-pat-run" type="button" ${canSync ? '' : 'disabled'} class="cbs-btn" style="flex-shrink:0;background:var(--p-acc,#2962ff);color:#ffffff;border:1px solid var(--p-acc,#2962ff);border-radius:4px;padding:2px 8px;font-size:10.5px;font-weight:600;cursor:${canSync ? 'pointer' : 'default'};">Run</button>
                    </div>` : ''}
                </div>
            `;
        }

        async syncBranchToDev(branch, rerender, opts) {
            const b = String(branch || '').trim();
            if (this.busy) return;
            if (!this.isEligibleBranch(b)) {
                this.statusKind = 'warn';
                this.statusText = 'Select a feat/* branch first to merge into dev.';
                this.manualCmd = '';
                this.needsManualPat = false;
                if (typeof rerender === 'function') rerender();
                return;
            }
            const optObj = (typeof opts === 'string') ? { overrideToken: opts, onlyOverride: true } : (opts || {});
            const overrideTok = String(optObj.overrideToken || '').trim();
            if (optObj.onlyOverride && !this._isPlainToken(overrideTok)) {
                this.statusKind = 'warn';
                this.statusText = 'Paste a valid GitHub PAT (min 6 chars) first.';
                this.needsManualPat = true;
                if (typeof rerender === 'function') rerender();
                return;
            }

            const repo = this._getRepoSlug();
            const fallback = `python3 scripts/sync_dev.py --branch ${b} --manual-worktree /tmp/resolve-dev`;

            this.busy = true;
            this.statusKind = 'info';
            this.statusText = `Merging ${b} → dev…`;
            this.manualCmd = '';
            if (typeof rerender === 'function') rerender();

            try {
                const tokens = optObj.onlyOverride
                    ? [overrideTok]
                    : (this._isPlainToken(overrideTok)
                        ? [overrideTok, ...(await this._resolveGitHubTokens()).filter((t) => t !== overrideTok)]
                        : await this._resolveGitHubTokens());
                if (!tokens.length) {
                    this.statusKind = 'warn';
                    this.statusText = `No browser GitHub PAT set — paste PAT below or run locally:`;
                    this.manualCmd = `python3 scripts/sync_dev.py --branch ${b}`;
                    this.needsManualPat = true;
                    return;
                }

                let lastStatus = 0;
                let lastMsg = '';
                let sawNetworkErr = false;

                for (const tok of tokens) {
                    let res = null;
                    try {
                        res = await fetch(`https://api.github.com/repos/${repo}/merges`, {
                            method: 'POST',
                            headers: {
                                'Authorization': `Bearer ${tok}`,
                                'Accept': 'application/vnd.github+json',
                                'Content-Type': 'application/json',
                            },
                            body: JSON.stringify({
                                base: 'dev',
                                head: b,
                                commit_message: `Merge ${b} into dev via Deploy & Status`,
                            }),
                        });
                    } catch (err) {
                        sawNetworkErr = true;
                        void err;
                        continue;
                    }

                    if (res.status === 201 || res.status === 204) {
                        if (root.TVBuildStatus) root.TVBuildStatus._devSyncToken = tok;
                        const shouldSave = Boolean(optObj.onlyOverride ? (optObj.save !== false) : (tok === overrideTok && optObj.save !== false));
                        if (shouldSave) await this._saveDevSyncPat(tok);
                        this._draftPat = '';
                        this.needsManualPat = false;
                        this.statusKind = 'ok';
                        this.manualCmd = '';
                        if (res.status === 201) {
                            const data = await res.json().catch(() => ({}));
                            const sha = String(data.sha || '').slice(0, 7);
                            this.statusText = `Merged ${b} → dev (${sha || 'ok'}) ✓ · building preview`;
                            try { await root.TVBranchSwitcher?.fetchPreviews?.(true); } catch (_) {}
                        } else {
                            this.statusText = `${b} is already up to date in dev ✓`;
                        }
                        return;
                    }
                    if (res.status === 409) {
                        this.needsManualPat = false;
                        this.statusKind = 'err';
                        this.statusText = `Conflict merging ${b} → dev (dev left untouched):`;
                        this.manualCmd = fallback;
                        return;
                    }

                    lastStatus = res.status || 0;
                    lastMsg = await res.text().catch(() => '');
                    if (lastStatus === 401 || lastStatus === 403 || lastStatus === 404) {
                        continue;
                    }
                    break;
                }

                if (lastStatus === 401 || lastStatus === 403 || lastStatus === 404) {
                    this.needsManualPat = true;
                    this.statusKind = 'warn';
                    this.statusText = optObj.onlyOverride
                        ? `Given PAT failed (HTTP ${lastStatus}) — check repo/Contents write permission or run locally:`
                        : `No frontend PAT has repo write access (tried ${tokens.length}, HTTP ${lastStatus}) — paste PAT below or run locally:`;
                    this.manualCmd = `python3 scripts/sync_dev.py --branch ${b}`;
                } else if (sawNetworkErr && !lastStatus) {
                    this.statusKind = 'err';
                    this.statusText = `Network error — use local fallback:`;
                    this.manualCmd = `python3 scripts/sync_dev.py --branch ${b}`;
                } else {
                    this.statusKind = 'err';
                    this.statusText = (lastMsg && lastMsg.length < 100)
                        ? `Merge HTTP ${lastStatus} (${lastMsg})`
                        : `Merge HTTP ${lastStatus} — use manual fallback:`;
                    this.manualCmd = fallback;
                }
            } finally {
                this.busy = false;
                if (typeof rerender === 'function') rerender();
            }
        }

        bindEvents(rerender, activeBranch) {
            if (typeof document === 'undefined') return;
            const sel = document.getElementById('tv-dev-sync-sel');
            const btn = document.getElementById('tv-commit-branch-sync-dev');
            if (sel) {
                sel.onchange = () => {
                    this.selectedTarget = String(sel.value || '').trim();
                    this.statusText = '';
                    this.manualCmd = '';
                    this.needsManualPat = false;
                    if (btn) btn.setAttribute('data-branch', this.selectedTarget);
                    if (typeof rerender === 'function') rerender();
                };
            }
            if (btn) {
                btn.onclick = (ev) => {
                    if (ev && ev.stopPropagation) ev.stopPropagation();
                    const target = this.resolveTargetBranch(activeBranch, root.TVBranchSwitcher?.previews || []);
                    this.syncBranchToDev(target, rerender);
                };
            }
            const patInput = document.getElementById('tv-dev-sync-pat-input');
            const patSave = document.getElementById('tv-dev-sync-pat-save');
            const patRun = document.getElementById('tv-dev-sync-pat-run');
            const runWithInstantPat = (ev) => {
                if (ev && ev.stopPropagation) ev.stopPropagation();
                const rawPat = String((patInput ? patInput.value : '') || this._draftPat || '').trim();
                this._draftPat = rawPat;
                const saveFlag = patSave ? Boolean(patSave.checked) : this.saveManualPat;
                this.saveManualPat = saveFlag;
                const target = this.resolveTargetBranch(activeBranch, root.TVBranchSwitcher?.previews || []);
                this.syncBranchToDev(target, rerender, { overrideToken: rawPat, onlyOverride: true, save: saveFlag });
            };
            if (patInput) {
                patInput.oninput = () => { this._draftPat = String(patInput.value || ''); };
                patInput.onkeydown = (ev) => {
                    if (ev && ev.key === 'Enter') {
                        if (ev.preventDefault) ev.preventDefault();
                        runWithInstantPat(ev);
                    }
                };
            }
            if (patSave) {
                patSave.onchange = () => { this.saveManualPat = Boolean(patSave.checked); };
            }
            if (patRun) {
                patRun.onmousedown = (ev) => {
                    if (ev && ev.preventDefault) ev.preventDefault();
                };
                patRun.onclick = runWithInstantPat;
            }
            const copyBtn = document.getElementById('tv-dev-sync-copy-cmd');
            if (copyBtn) {
                copyBtn.onclick = async (ev) => {
                    if (ev && ev.stopPropagation) ev.stopPropagation();
                    if (!this.manualCmd) return;
                    try {
                        await navigator.clipboard.writeText(this.manualCmd);
                        this.statusKind = 'ok';
                        this.statusText = 'Copied fallback command ✓';
                        if (typeof rerender === 'function') rerender();
                    } catch (_) {}
                };
            }
        }
    }

    root.TVDevSyncUI = new DevSyncUI();
})(typeof window !== 'undefined' ? window : globalThis);
