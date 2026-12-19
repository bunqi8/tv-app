/**
 * GitHub PAT -> Auto-Discovery Private Gist Finder (`window.TVMt5FleetGistAuto`)
 * Calls GitHub REST API (`GET /gists?per_page=100`) to locate MT5 Bridge Vault gists
 * automatically when a PAT is pasted or when "Find Gist" is clicked.
 */
(function initMt5FleetGistAuto(global) {
    'use strict';

    const PAT_RE = /^(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})$/;

    function maskGistId(id) {
        const s = String(id || '').trim();
        if (s.length <= 10) return s;
        return `${s.slice(0, 6)}…${s.slice(-4)}`;
    }

    function looksLikePat(token) {
        const t = String(token || '').trim();
        return PAT_RE.test(t);
    }

    function isBridgeVaultGist(g) {
        if (!g || !g.id) return false;
        const files = (g.files && typeof g.files === 'object') ? Object.keys(g.files) : [];
        const hasVaultFile = files.some((f) => /^(?:bridge_endpoint|mt5_bridges)\.json$/i.test(f));
        const descMatch = /mt5\s*bridge\s*vault/i.test(String(g.description || ''));
        return hasVaultFile || descMatch;
    }

    async function discoverBridgeGists(patToken, fetchImpl = null) {
        const tok = String(patToken || '').trim();
        if (!tok) return { ok: false, gists: [], error: 'Enter a GitHub PAT token first' };
        const doFetch = fetchImpl || global.fetch;
        if (typeof doFetch !== 'function') return { ok: false, gists: [], error: 'Fetch unavailable' };
        try {
            const res = await doFetch('https://api.github.com/gists?per_page=100', {
                method: 'GET',
                headers: {
                    'Authorization': `token ${tok}`,
                    'Accept': 'application/vnd.github.v3+json',
                },
                signal: (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) ? AbortSignal.timeout(10000) : undefined,
            });
            if (!res.ok) {
                const msg = res.status === 401 ? 'Invalid or expired GitHub PAT (401)' : (res.status === 403 ? 'GitHub API rate-limited or missing gist scope (403)' : `GitHub API error (HTTP ${res.status})`);
                return { ok: false, gists: [], error: msg, status: res.status };
            }
            const list = await res.json();
            if (!Array.isArray(list)) return { ok: false, gists: [], error: 'Unexpected GitHub response' };
            const matches = list
                .filter(isBridgeVaultGist)
                .map((g) => ({
                    id: String(g.id),
                    description: String(g.description || 'MT5 Bridge Vault'),
                    updatedAt: String(g.updated_at || ''),
                    isPublic: Boolean(g.public),
                    files: g.files ? Object.keys(g.files) : [],
                }))
                .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
            return { ok: true, gists: matches, totalScanned: list.length, error: '' };
        } catch (err) {
            return { ok: false, gists: [], error: (err && err.message) || 'Network error reaching GitHub API' };
        }
    }

    function setInlineStatus(el, theme, kind, text) {
        if (!el) return;
        el.style.display = 'flex';
        el.style.alignItems = 'center';
        el.style.gap = '6px';
        el.style.flexWrap = 'wrap';
        if (kind === 'ok') {
            el.style.background = theme.successSoft;
            el.style.color = theme.success;
            el.style.border = `1px solid ${theme.successBorder}`;
        } else if (kind === 'err') {
            el.style.background = theme.errorSoft;
            el.style.color = theme.error;
            el.style.border = `1px solid ${theme.errorBorder}`;
        } else {
            el.style.background = theme.primarySoft;
            el.style.color = theme.primary;
            el.style.border = `1px solid ${theme.primaryBorder}`;
        }
        el.textContent = text;
    }

    function renderGistPickerChips(pickerEl, gists, onPick, esc) {
        if (!pickerEl) return;
        if (!Array.isArray(gists) || gists.length <= 1) {
            pickerEl.style.display = 'none';
            pickerEl.innerHTML = '';
            return;
        }
        pickerEl.style.display = 'flex';
        pickerEl.innerHTML = `
            <span style="font-size:10px;font-weight:700;opacity:0.85;">Select Vault:</span>
            ${gists.map((g) => `
                <button type="button" class="tv-fm-btn tv-fm-btn-sm tv-fm-btn-soft" data-pick-gist="${esc(g.id)}" title="${esc(g.description)}">
                    ${esc(maskGistId(g.id))} · ${esc(g.description.replace(/^MT5\s*Bridge\s*Vault\s*[-–]?\s*/i, '') || 'Vault')}
                </button>
            `).join('')}
        `;
        pickerEl.querySelectorAll('[data-pick-gist]').forEach((btn) => {
            btn.onclick = () => onPick(btn.getAttribute('data-pick-gist'));
        });
    }

    function bindPair({ tokenInput, gistInput, findBtn, statusEl, pickerEl, fallbackTokenFn, onFilled, theme, esc }) {
        if (!gistInput) return;
        let lastAutoToken = '';
        let timer = null;

        const applyGistId = (id, label = '') => {
            gistInput.value = id;
            gistInput.setAttribute('data-raw', id);
            if (typeof onFilled === 'function') onFilled(id);
            setInlineStatus(statusEl, theme, 'ok', `✓ Auto-filled Gist ${maskGistId(id)}${label ? ` (${label})` : ''}`);
            if (pickerEl) { pickerEl.style.display = 'none'; pickerEl.innerHTML = ''; }
        };

        const runDiscovery = async (isAuto = false) => {
            const rawTok = (tokenInput && tokenInput.value.trim()) || (typeof fallbackTokenFn === 'function' ? fallbackTokenFn() : '');
            if (!rawTok) {
                if (!isAuto) setInlineStatus(statusEl, theme, 'err', 'Paste a GitHub PAT (or configure Master PAT above) first.');
                return;
            }
            if (isAuto && rawTok === lastAutoToken) return;
            lastAutoToken = rawTok;
            if (findBtn) { findBtn.disabled = true; findBtn.dataset.orig = findBtn.innerHTML; findBtn.textContent = 'Finding…'; }
            setInlineStatus(statusEl, theme, 'info', 'Searching your private GitHub Gists for MT5 Bridge Vault…');
            try {
                const res = await discoverBridgeGists(rawTok);
                if (!res.ok) {
                    setInlineStatus(statusEl, theme, 'err', res.error || 'Failed to list Gists');
                    return;
                }
                if (res.gists.length === 0) {
                    setInlineStatus(statusEl, theme, 'err', `No MT5 Bridge Vault gist found across ${res.totalScanned} gist(s). Check token 'gist' scope.`);
                    renderGistPickerChips(pickerEl, [], applyGistId, esc);
                    return;
                }
                if (res.gists.length === 1) {
                    const g = res.gists[0];
                    applyGistId(g.id, g.description.replace(/^MT5\s*Bridge\s*Vault\s*[-–]?\s*/i, '') || 'Vault');
                } else {
                    setInlineStatus(statusEl, theme, 'info', `Found ${res.gists.length} MT5 Bridge Vault gists — pick one below.`);
                    renderGistPickerChips(pickerEl, res.gists, (id) => {
                        const hit = res.gists.find((x) => x.id === id);
                        applyGistId(id, hit ? hit.description.replace(/^MT5\s*Bridge\s*Vault\s*[-–]?\s*/i, '') : '');
                    }, esc);
                }
            } finally {
                if (findBtn) { findBtn.disabled = false; if (findBtn.dataset.orig) findBtn.innerHTML = findBtn.dataset.orig; }
            }
        };

        if (findBtn) findBtn.onclick = () => runDiscovery(false);
        if (tokenInput) {
            const onTokInput = () => {
                clearTimeout(timer);
                const v = tokenInput.value.trim();
                if (!looksLikePat(v)) return;
                timer = setTimeout(() => runDiscovery(true), 420);
            };
            tokenInput.addEventListener('input', onTokInput);
            tokenInput.addEventListener('paste', () => setTimeout(onTokInput, 50));
        }
    }

    function bindUpdateHint(modal, theme) {
        const api = global.MT5API;
        const hintEl = modal.querySelector('#mt5-add-update-hint');
        const btnAdd = modal.querySelector('#mt5-btn-add-endpoint');
        if (!hintEl || !api || typeof api.findMatchingEndpoint !== 'function') return;
        const nameEl = modal.querySelector('#mt5-in-new-name');
        const urlEl = modal.querySelector('#mt5-in-new-url');
        const gistEl = modal.querySelector('#mt5-in-new-gist-id');
        const check = () => {
            const match = api.findMatchingEndpoint({
                name: (nameEl?.value || '').trim(),
                url: (urlEl?.value || '').trim(),
                gistId: (gistEl?.value || '').trim(),
            });
            if (match) {
                hintEl.style.display = 'block';
                hintEl.textContent = `Matches existing "${match.name}" — saving will update it in place and keep all hosted accounts.`;
                if (btnAdd) btnAdd.innerHTML = `${global.TVMt5FleetStyles.SVG.check}<span>Update "${global.TVMt5FleetStyles.esc(match.name)}"</span>`;
            } else {
                hintEl.style.display = 'none';
                if (btnAdd) btnAdd.innerHTML = `${global.TVMt5FleetStyles.SVG.plus}<span>Add Bridge</span>`;
            }
        };
        [nameEl, urlEl, gistEl].forEach((el) => { if (el) el.addEventListener('input', check); });
        check();
    }

    function bindAutoGistControls(modal, ctx, theme) {
        const S = global.TVMt5FleetStyles;
        const esc = S ? S.esc : (v) => String(v || '');
        const api = global.MT5API;
        const getMaster = () => (api && typeof api.getMasterGistToken === 'function' ? api.getMasterGistToken() : '');

        // Add Bridge drawer
        bindPair({
            tokenInput: modal.querySelector('#mt5-in-new-gist-token'),
            gistInput: modal.querySelector('#mt5-in-new-gist-id'),
            findBtn: modal.querySelector('#mt5-btn-find-gist'),
            statusEl: modal.querySelector('#mt5-verify-status-gist'),
            pickerEl: modal.querySelector('#mt5-gist-picker-add'),
            fallbackTokenFn: getMaster,
            onFilled: () => bindUpdateHint(modal, theme),
            theme,
            esc,
        });
        bindUpdateHint(modal, theme);

        // Edit Bridge drawer(s)
        modal.querySelectorAll('.mt5-ep-edit-container').forEach((card) => {
            const epId = card.getAttribute('data-id');
            bindPair({
                tokenInput: card.querySelector('.mt5-in-edit-gist-token'),
                gistInput: card.querySelector('.mt5-in-edit-gist-id'),
                findBtn: card.querySelector('.mt5-btn-edit-find-gist'),
                statusEl: card.querySelector('.mt5-edit-verify-status-gist'),
                pickerEl: card.querySelector('.mt5-gist-picker-edit'),
                fallbackTokenFn: () => (api && typeof api.getEndpointGistToken === 'function' ? api.getEndpointGistToken(epId) : getMaster()),
                theme,
                esc,
            });
        });

        // Global Master PAT bar: auto-discover & fill any bridge missing a Gist ID
        const masterInput = modal.querySelector('#mt5-in-master-gist-token');
        const masterStatus = modal.querySelector('#mt5-master-gist-status');
        const masterPicker = modal.querySelector('#mt5-master-gist-picker');
        if (masterInput && masterStatus) {
            let mTimer = null;
            let lastM = '';
            const runMasterScan = async () => {
                const tok = masterInput.value.trim();
                if (!looksLikePat(tok) || tok === lastM) return;
                lastM = tok;
                setInlineStatus(masterStatus, theme, 'info', 'Scanning GitHub Gists for your MT5 Bridge Vault…');
                const res = await discoverBridgeGists(tok);
                if (!res.ok) {
                    setInlineStatus(masterStatus, theme, 'err', res.error || 'Could not list Gists');
                    return;
                }
                if (res.gists.length === 0) {
                    setInlineStatus(masterStatus, theme, 'err', `0 MT5 Bridge Vault gists found across ${res.totalScanned} gist(s).`);
                    return;
                }
                const targetEp = api && (api.getEndpoints() || []).find((e) => !e.gistId);
                if (targetEp && res.gists.length === 1 && api.updateEndpoint) {
                    api.updateEndpoint(targetEp.id, { gistId: res.gists[0].id });
                    setInlineStatus(masterStatus, theme, 'ok', `✓ Found Gist ${maskGistId(res.gists[0].id)} and linked it to "${targetEp.name}". Click Save PAT to persist token.`);
                } else {
                    setInlineStatus(masterStatus, theme, 'ok', `✓ Found ${res.gists.length} MT5 Bridge Vault gist(s): ${res.gists.map((g) => maskGistId(g.id)).join(', ')}.`);
                    if (masterPicker && res.gists.length > 0 && targetEp) {
                        renderGistPickerChips(masterPicker, res.gists, (id) => {
                            api.updateEndpoint(targetEp.id, { gistId: id });
                            setInlineStatus(masterStatus, theme, 'ok', `✓ Linked Gist ${maskGistId(id)} to "${targetEp.name}". Click Save PAT.`);
                            masterPicker.style.display = 'none';
                        }, esc);
                    }
                }
            };
            const sched = () => { clearTimeout(mTimer); if (looksLikePat(masterInput.value.trim())) mTimer = setTimeout(runMasterScan, 450); };
            masterInput.addEventListener('input', sched);
            masterInput.addEventListener('paste', () => setTimeout(sched, 50));
        }
    }

    global.TVMt5FleetGistAuto = {
        maskGistId,
        looksLikePat,
        isBridgeVaultGist,
        discoverBridgeGists,
        bindAutoGistControls,
    };
})(typeof window !== 'undefined' ? window : globalThis);
