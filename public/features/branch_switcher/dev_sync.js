/**
 * One-click `Sync -> dev` helper for Deploy & Status (Browser UI).
 * Uses the existing GitHub PAT from TVBuildStatus (`_workflowDispatchToken`) to merge
 * any `feat/*` branch into `dev` automatically when clean, and surfaces a non-blocking
 * inline manual-fallback bar on merge conflicts or missing browser token.
 */
(function (root) {
    'use strict';

    class DevSyncUI {
        constructor() {
            this.statusText = '';
            this.statusKind = ''; // 'ok' | 'warn' | 'err' | 'info'
            this.manualCmd = '';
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

        renderButtonHtml(activeBranch, esc) {
            if (!this.isEligibleBranch(activeBranch)) return '';
            const dis = this.busy ? 'disabled' : '';
            const label = this.busy ? 'Syncing…' : 'Sync → dev';
            return `<button id="tv-commit-branch-sync-dev" type="button" data-branch="${esc(activeBranch)}" ${dis} title="Merge ${esc(activeBranch)} into combined dev branch (safe manual fallback if conflict)" class="cbs-btn" style="background:var(--p-bg,#ffffff);color:var(--p-ok,#089981);border:1px solid rgba(8,153,129,0.45);border-radius:4px;padding:3px 7px;font-size:10.5px;font-weight:600;cursor:pointer;">${label}</button>`;
        }

        renderStatusHtml(activeBranch, esc) {
            if (!this.isEligibleBranch(activeBranch) || !this.statusText) return '';
            const color = this.statusKind === 'ok'
                ? 'var(--p-ok,#089981)'
                : (this.statusKind === 'err' ? 'var(--p-err,#d93025)' : 'var(--p-warn,#b26a00)');
            const repo = this._getRepoSlug();
            const actionsUrl = `https://github.com/${repo}/actions/workflows/integrate-dev.yml`;
            const issuesUrl = `https://github.com/${repo}/issues?q=is%3Aopen+%22%5Bdev-sync%5D%22`;
            return `
                <div id="tv-dev-sync-status" style="flex-basis:100%;display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:10px;line-height:1.35;color:${color};font-weight:600;margin-top:2px;">
                    <span>${esc(this.statusText)}</span>
                    ${this.manualCmd ? `<button id="tv-dev-sync-copy-cmd" type="button" class="cbs-btn" style="padding:1px 6px;font-size:9.5px;">Copy Fallback Cmd</button>` : ''}
                    ${this.statusKind === 'err' || this.statusKind === 'warn' ? `<a href="${esc(issuesUrl)}" target="_blank" rel="noopener noreferrer" style="color:var(--p-acc,#2962ff);text-decoration:underline;font-weight:600;">Conflicts ↗</a><a href="${esc(actionsUrl)}" target="_blank" rel="noopener noreferrer" style="color:var(--p-acc,#2962ff);text-decoration:underline;font-weight:600;">Actions ↗</a>` : ''}
                </div>
            `;
        }

        async syncBranchToDev(branch, rerender) {
            const b = String(branch || '').trim();
            if (!this.isEligibleBranch(b) || this.busy) return;
            const repo = this._getRepoSlug();
            const tok = this._getGitHubToken();
            const fallback = `python3 scripts/sync_dev.py --branch ${b} --manual-worktree /tmp/resolve-dev`;

            if (!tok) {
                this.statusKind = 'warn';
                this.statusText = `Auto-sync runs on git push; no browser PAT for 1-click merge.`;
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
                    this.statusText = `Merged ${b} → dev (${sha || 'ok'}) ✓ · deploying preview`;
                    this.manualCmd = '';
                    try { await root.TVBranchSwitcher?.fetchPreviews?.(true); } catch (_) {}
                } else if (res.status === 204) {
                    this.statusKind = 'ok';
                    this.statusText = `${b} is already up to date in dev ✓`;
                    this.manualCmd = '';
                } else if (res.status === 409) {
                    this.statusKind = 'err';
                    this.statusText = `Conflict merging ${b} → dev (dev left untouched · resolve manually):`;
                    this.manualCmd = fallback;
                } else {
                    const msg = await res.text().catch(() => '');
                    this.statusKind = 'err';
                    this.statusText = `Merge HTTP ${res.status} — use manual fallback:`;
                    this.manualCmd = fallback;
                    if (msg && msg.length < 100) this.statusText = `Merge HTTP ${res.status} (${msg})`;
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

        bindEvents(rerender) {
            const btn = typeof document !== 'undefined' ? document.getElementById('tv-commit-branch-sync-dev') : null;
            if (btn) {
                btn.onclick = (ev) => {
                    if (ev && ev.stopPropagation) ev.stopPropagation();
                    this.syncBranchToDev(btn.getAttribute('data-branch') || '', rerender);
                };
            }
            const copyBtn = typeof document !== 'undefined' ? document.getElementById('tv-dev-sync-copy-cmd') : null;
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
