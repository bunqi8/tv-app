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

    async function openCameraQrScanner(modal, ctx, onDecoded, theme) {
        if (typeof navigator === 'undefined' || !navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
            global.TVNotify?.show?.({ type: 'warning', message: 'Camera unavailable on this browser/context — use Upload QR instead.', durationMs: 4500 });
            return;
        }
        const prev = document.getElementById('tv-fm-qr-cam-modal');
        if (prev) prev.remove();
        const wrap = document.createElement('div');
        wrap.id = 'tv-fm-qr-cam-modal';
        wrap.style.cssText = 'position:fixed;inset:0;z-index:2147483500;background:rgba(11,15,25,0.82);display:flex;align-items:center;justify-content:center;padding:16px;';
        wrap.innerHTML = `
            <div style="background:${theme.bg};border:1px solid ${theme.border};border-radius:12px;width:min(420px,94vw);padding:14px;display:flex;flex-direction:column;gap:10px;color:${theme.text};font-family:-apple-system,BlinkMacSystemFont,'Trebuchet MS',Roboto,sans-serif;">
                <div style="display:flex;align-items:center;justify-content:space-between;">
                    <strong style="font-size:13px;">Scan BRIDGE_QR.png</strong>
                    <button type="button" id="tv-fm-cam-close" class="tv-fm-btn tv-fm-btn-sm">Close</button>
                </div>
                <video id="tv-fm-cam-video" playsinline muted autoplay style="width:100%;max-height:300px;border-radius:8px;background:#000;object-fit:cover;"></video>
                <div id="tv-fm-cam-status" style="font-size:11px;color:${theme.textMuted};text-align:center;">Point camera at the QR code on your VPS Desktop…</div>
            </div>
        `;
        document.body.appendChild(wrap);
        let stream = null;
        let stopped = false;
        let timer = null;
        const stop = () => {
            stopped = true;
            if (timer) { clearTimeout(timer); timer = null; }
            if (stream) { try { stream.getTracks().forEach((t) => t.stop()); } catch (_) {} stream = null; }
            wrap.remove();
        };
        wrap.querySelector('#tv-fm-cam-close').onclick = stop;
        wrap.onclick = (e) => { if (e.target === wrap) stop(); };
        const statusEl = wrap.querySelector('#tv-fm-cam-status');
        try {
            stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
            const video = wrap.querySelector('#tv-fm-cam-video');
            video.srcObject = stream;
            await video.play().catch(() => {});
            const detector = ('BarcodeDetector' in global) ? new global.BarcodeDetector({ formats: ['qr_code'] }) : null;
            const canvas = document.createElement('canvas');
            const tick = async () => {
                if (stopped) return;
                try {
                    let raw = '';
                    if (detector && video.readyState >= 2) {
                        const codes = await detector.detect(video);
                        if (codes && codes.length && codes[0].rawValue) raw = String(codes[0].rawValue).trim();
                    } else if (video.readyState >= 2 && video.videoWidth > 0 && ctx && typeof ctx.decodeQrFromImage === 'function') {
                        canvas.width = video.videoWidth; canvas.height = video.videoHeight;
                        canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
                        const blob = await new Promise((r) => canvas.toBlob(r, 'image/png'));
                        if (blob) raw = String((await ctx.decodeQrFromImage(blob)) || '').trim();
                    }
                    if (raw) {
                        stop();
                        await onDecoded(raw);
                        return;
                    }
                } catch (_) {}
                timer = setTimeout(tick, 320);
            };
            timer = setTimeout(tick, 250);
        } catch (err) {
            if (statusEl) statusEl.textContent = (err && err.message) || 'Camera permission denied — use Upload QR instead.';
        }
    }

    function bindQrActions(modal, ctx, theme) {
        const handleDecoded = async (raw, hintEl) => {
            const txt = String(raw || '').trim();
            if (!txt) return;
            if (txt.startsWith('qr:v1:') && ctx && typeof ctx.promptAndUnlockQR === 'function') {
                if (hintEl) hintEl.textContent = 'Encrypted 4-Word Diceware QR detected — enter unlock phrase…';
                await ctx.promptAndUnlockQR(modal, txt);
            } else if (ctx && typeof ctx.parseBridgeCredentialsText === 'function' && typeof ctx.applySmartExtractedFields === 'function') {
                const parsed = ctx.parseBridgeCredentialsText(txt);
                const fields = ctx.applySmartExtractedFields(modal, parsed);
                if (hintEl) hintEl.textContent = fields.length ? `✓ Updated: ${fields.join(', ')}` : 'QR read, but no bridge credentials recognized.';
            }
        };

        modal.querySelectorAll('.mt5-btn-toggle-url-mask').forEach((btn) => {
            btn.onclick = (ev) => {
                ev.preventDefault(); ev.stopPropagation();
                const code = btn.parentElement?.querySelector('.mt5-ep-url-display');
                if (!code) return;
                const rev = code.getAttribute('data-revealed') === '1';
                code.textContent = rev ? code.getAttribute('data-masked') : code.getAttribute('data-full');
                code.setAttribute('data-revealed', rev ? '0' : '1');
            };
        });

        // Edit drawer Upload QR buttons
        modal.querySelectorAll('.mt5-btn-edit-upload-qr').forEach((btn) => {
            const epId = btn.getAttribute('data-id');
            const card = btn.closest('.mt5-ep-edit-container');
            const fileIn = card ? card.querySelector('.mt5-edit-file-qr-input') : null;
            const hintEl = card ? card.querySelector('.mt5-edit-qr-hint') : null;
            if (!fileIn) return;
            btn.onclick = (ev) => {
                ev.preventDefault(); ev.stopPropagation();
                if (hintEl) hintEl.textContent = 'Choose BRIDGE_QR.png image (or click Paste QR if copied to clipboard)…';
                try { fileIn.value = ''; fileIn.click(); } catch (_) {}
            };
            fileIn.onchange = async (e) => {
                const file = e.target.files && e.target.files[0];
                fileIn.value = '';
                if (!file || !ctx || typeof ctx.decodeQrFromImage !== 'function') return;
                if (hintEl) hintEl.textContent = 'Decoding QR image…';
                const raw = await ctx.decodeQrFromImage(file);
                if (!raw) {
                    if (hintEl) hintEl.textContent = 'Could not read QR code — try a sharper BRIDGE_QR.png screenshot.';
                    return;
                }
                await handleDecoded(raw, hintEl);
                if (epId && card) {
                    const kIn = card.querySelector('.mt5-in-edit-key');
                    if (kIn && kIn.value) kIn.style.borderColor = theme.success;
                }
            };
        });

        // Clipboard Paste QR (works for BOTH image blobs and raw qr:v1:... text)
        const pasteFromClip = async (hintEl) => {
            if (hintEl) hintEl.textContent = 'Reading QR from clipboard…';
            try {
                if (navigator.clipboard && typeof navigator.clipboard.read === 'function') {
                    const items = await navigator.clipboard.read();
                    for (const item of items) {
                        const imgType = (item.types || []).find((t) => t.startsWith('image/'));
                        if (imgType && ctx && typeof ctx.decodeQrFromImage === 'function') {
                            const blob = await item.getType(imgType);
                            const raw = await ctx.decodeQrFromImage(blob);
                            if (raw) { await handleDecoded(raw, hintEl); return; }
                            if (hintEl) hintEl.textContent = 'Clipboard image found, but no QR code detected — try a tighter crop.';
                            global.TVNotify?.show?.({ type: 'warning', message: 'Clipboard image had no readable QR code.', durationMs: 4000 });
                            return;
                        }
                    }
                }
                if (navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
                    const txt = (await navigator.clipboard.readText() || '').trim();
                    if (txt) { await handleDecoded(txt, hintEl); return; }
                }
                const msg = 'Clipboard empty or blocked — click this card and press Ctrl+V / Cmd+V.';
                if (hintEl) hintEl.textContent = msg;
                global.TVNotify?.show?.({ type: 'info', message: msg, durationMs: 4500 });
            } catch (_) {
                const msg = 'Clipboard permission blocked — press Ctrl+V / Cmd+V inside this dialog to paste QR.';
                if (hintEl) hintEl.textContent = msg;
                global.TVNotify?.show?.({ type: 'warning', message: msg, durationMs: 4500 });
            }
        };
        modal.querySelectorAll('.mt5-btn-edit-paste-qr').forEach((btn) => {
            const card = btn.closest('.mt5-ep-edit-container');
            const hintEl = card ? card.querySelector('.mt5-edit-qr-hint') : null;
            btn.onclick = (ev) => { ev.preventDefault(); ev.stopPropagation(); pasteFromClip(hintEl); };
        });
        modal.querySelectorAll('.mt5-btn-paste-qr-add').forEach((btn) => {
            const hintEl = modal.querySelector('#mt5-paste-hint');
            btn.onclick = (ev) => { ev.preventDefault(); ev.stopPropagation(); pasteFromClip(hintEl); };
        });

        // Both Add & Edit drawer live camera QR scanners
        modal.querySelectorAll('.mt5-btn-cam-qr').forEach((btn) => {
            const card = btn.closest('.mt5-ep-edit-container');
            const hintEl = card ? card.querySelector('.mt5-edit-qr-hint') : modal.querySelector('#mt5-paste-hint');
            btn.onclick = () => openCameraQrScanner(modal, ctx, (raw) => handleDecoded(raw, hintEl), theme);
        });
    }

    function bindAutoGistControls(modal, ctx, theme) {
        bindQrActions(modal, ctx, theme);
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
