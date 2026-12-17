/**
 * One-click `Sync -> dev` control row for Deploy & Status (Browser UI).
 * Renders a dedicated `dev Sync:` row below `Branch:` with a feat/* target picker,
 * 1-click GitHub Merge API execution, and non-blocking inline manual fallback on
 * conflicts or missing browser PAT.
 */
(function (root) {
    'use strict';

    class DevSyncUI {
        constructor() {
            this.statusText = '';
            this.statusKind = ''; // 'ok' | 'warn' | 'err' | 'info'
            this.manualCmd = '';
            this.selectedTarget = '';
            this.busy = false;
        }

        _getRepoSlug() {
            const bs = root.TVBuildStatus;
            if (typeof root.TV_APP_REPO === 'string' && root.TV_APP_REPO) return root.TV_APP_REPO;
            if (bs && bs.loadedBuild && bs.loadedBuild.repo) return String(bs.loadedBuild.repo);
            if (bs && bs.liveDeployedBuild && bs.liveDeployedBuild.repo) return String(bs.liveDeployedBuild.repo);
            return 'bunqi8/tv-app';
        }

        _getGitHubToken() {
            const bs = root.TVBuildStatus;
            if (bs && bs._workflowDispatchToken) return String(bs._workflowDispatchToken).trim();
            return '';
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
                </div>
            `;
        }

        async syncBranchToDev(branch, rerender) {
            const b = String(branch || '').trim();
            if (this.busy) return;
            if (!this.isEligibleBranch(b)) {
                this.statusKind = 'warn';
                this.statusText = 'Select a feat/* branch first to merge into dev.';
                this.manualCmd = '';
                if (typeof rerender === 'function') rerender();
                return;
            }
            const repo = this._getRepoSlug();
            const tok = this._getGitHubToken();
            const fallback = `python3 scripts/sync_dev.py --branch ${b} --manual-worktree /tmp/resolve-dev`;

            if (!tok) {
                this.statusKind = 'warn';
                this.statusText = `No browser GitHub PAT set — run locally:`;
                this.manualCmd = `python3 scripts/sync_dev.py --branch ${b}`;
                if (typeof rerender === 'function') rerender();
                return;
            }

            this.busy = true;
            this.statusKind = 'info';
            this.statusText = `Merging ${b} → dev…`;
            this.manualCmd = '';
            if (typeof rerender === 'function') rerender();

            try {
                const res = await fetch(`https://api.github.com/repos/${repo}/merges`, {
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
                if (res.status === 201) {
                    const data = await res.json().catch(() => ({}));
                    const sha = String(data.sha || '').slice(0, 7);
                    this.statusKind = 'ok';
                    this.statusText = `Merged ${b} → dev (${sha || 'ok'}) ✓ · building preview`;
                    this.manualCmd = '';
                    try { await root.TVBranchSwitcher?.fetchPreviews?.(true); } catch (_) {}
                } else if (res.status === 204) {
                    this.statusKind = 'ok';
                    this.statusText = `${b} is already up to date in dev ✓`;
                    this.manualCmd = '';
                } else if (res.status === 409) {
                    this.statusKind = 'err';
                    this.statusText = `Conflict merging ${b} → dev (dev left untouched):`;
                    this.manualCmd = fallback;
                } else {
                    const msg = await res.text().catch(() => '');
                    this.statusKind = 'err';
                    this.statusText = (msg && msg.length < 100) ? `Merge HTTP ${res.status} (${msg})` : `Merge HTTP ${res.status} — use manual fallback:`;
                    this.manualCmd = fallback;
                }
            } catch (err) {
                this.statusKind = 'err';
                this.statusText = `Network error — use local fallback:`;
                this.manualCmd = `python3 scripts/sync_dev.py --branch ${b}`;
                void err;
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
