/**
 * MT5 Fleet Bridges View (`window.TVMt5FleetBridgesView`)
 * Clean Bridge Gateways, Tunnel/DoH/WS telemetry, Master Gist PAT, Inline Edit, and QR/OCR Add Drawer.
 */
(function initMt5FleetBridgesView(global) {
    'use strict';

    function renderAddBridgeDrawer(ctx, theme, hasMasterToken, SVG, esc) {
        return `
            <div class="tv-fm-card" style="border-color:${theme.primaryBorder};gap:10px;">
                <span class="tv-fm-accent" style="background:${theme.primary};"></span>
                <div class="tv-fm-row">
                    <span style="display:inline-flex;align-items:center;gap:6px;font-size:12px;font-weight:700;color:${theme.primary};">${SVG.plus}<span>Connect New Bridge Gateway</span></span>
                    <button id="mt5-btn-cancel-add-bridge" type="button" class="tv-fm-btn tv-fm-btn-sm">${SVG.close}</button>
                </div>

                <div id="mt5-smart-paste-box" tabindex="0" style="background:${theme.primarySoft};border:1px dashed ${theme.primaryBorder};border-radius:8px;padding:8px 10px;display:flex;align-items:center;justify-content:space-between;gap:10px;cursor:pointer;flex-wrap:wrap;" title="Click and press Ctrl+V to paste BRIDGE_INFO.txt or drop BRIDGE_QR.png">
                    <div style="display:flex;align-items:center;gap:8px;min-width:0;">
                        <span style="color:${theme.primary};">${SVG.qr}</span>
                        <div>
                            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                                <span style="font-size:11.5px;font-weight:700;color:${theme.primary};">Instant Setup (4-Word Diceware QR or OCR)</span>
                                <span id="mt5-paste-badge" class="tv-fm-chip" style="display:none;background:${theme.successSoft};color:${theme.success};border-color:${theme.successBorder};">Extracted</span>
                            </div>
                            <div id="mt5-paste-hint" style="font-size:10px;color:${theme.textMuted};">Press Ctrl+V, drop <code>BRIDGE_QR.png</code>, or paste text from <code>BRIDGE_INFO.txt</code>.</div>
                        </div>
                    </div>
                    <div style="display:flex;align-items:center;gap:6px;">
                        <input type="file" id="mt5-file-qr-input" accept="image/*" style="display:none;" />
                        <button type="button" id="mt5-btn-scan-qr" class="tv-fm-btn tv-fm-btn-sm tv-fm-btn-success">${SVG.qr}<span>Upload QR</span></button>
                        <button type="button" id="mt5-btn-smart-paste" class="tv-fm-btn tv-fm-btn-sm tv-fm-btn-soft">${SVG.bolt}<span>Paste (OCR)</span></button>
                    </div>
                </div>

                <div id="mt5-ocr-preview-container" style="display:${ctx.accumulatedOcrText ? 'flex' : 'none'};flex-direction:column;gap:5px;padding:7px 9px;border:1px dashed ${theme.primaryBorder};border-radius:7px;">
                    <div class="tv-fm-row">
                        <span style="font-size:10.5px;font-weight:700;color:${theme.primary};">Extracted Text Buffer</span>
                        <div style="display:flex;gap:5px;">
                            <button type="button" id="mt5-btn-copy-ocr-buffer" class="tv-fm-btn tv-fm-btn-sm">Copy All</button>
                            <button type="button" id="mt5-btn-clear-ocr-buffer" class="tv-fm-btn tv-fm-btn-sm tv-fm-btn-danger">Clear</button>
                        </div>
                    </div>
                    <textarea id="mt5-txt-ocr-buffer" class="tv-fm-input" style="height:72px;font-family:monospace;font-size:10.5px;resize:vertical;">${esc(ctx.accumulatedOcrText || '')}</textarea>
                </div>

                <div class="tv-fm-grid-3">
                    <div>
                        <label style="display:block;font-size:10.5px;font-weight:600;color:${theme.text};margin-bottom:4px;">Server Name *</label>
                        <input type="text" id="mt5-in-new-name" class="tv-fm-input" placeholder="e.g. Oracle Cloud, Local VM" />
                    </div>
                    <div>
                        <label style="display:block;font-size:10.5px;font-weight:600;color:${theme.text};margin-bottom:4px;">Bridge Endpoint URL *</label>
                        <input type="text" id="mt5-in-new-url" class="tv-fm-input" style="font-family:monospace;" placeholder="https://...trycloudflare.com or https://IP:PORT" />
                    </div>
                    <div>
                        <label style="display:block;font-size:10.5px;font-weight:600;color:${theme.text};margin-bottom:4px;">API Key (Password)</label>
                        <div style="position:relative;display:flex;align-items:center;">
                            <input type="password" id="mt5-in-new-key" class="tv-fm-input" style="font-family:monospace;padding-right:30px;" placeholder="Bridge secret key" />
                            <button type="button" class="mt5-btn-toggle-key-eye" style="position:absolute;right:5px;background:transparent;border:none;cursor:pointer;color:${theme.textMuted};display:inline-flex;">${SVG.eye}</button>
                        </div>
                    </div>
                </div>
                <div id="mt5-verify-status-bridge" style="display:none;padding:5px 8px;border-radius:6px;font-size:10.5px;font-weight:600;"></div>

                <div class="tv-fm-grid-2">
                    <div>
                        <div class="tv-fm-row" style="margin-bottom:4px;">
                            <label style="font-size:10.5px;font-weight:600;color:${theme.text};">Auto-Discovery Gist ID</label>
                            <button type="button" id="mt5-btn-fetch-fresh-gist" class="tv-fm-btn tv-fm-btn-sm tv-fm-btn-soft" style="height:20px;font-size:9.5px;">${SVG.sync}<span>Fetch from Gist</span></button>
                        </div>
                        <input type="text" id="mt5-in-new-gist-id" class="tv-fm-input" style="font-family:monospace;" placeholder="32-char Private Gist ID (optional)" />
                    </div>
                    <div>
                        <div class="tv-fm-row" style="margin-bottom:4px;">
                            <label style="font-size:10.5px;font-weight:600;color:${theme.text};">GitHub PAT Token</label>
                            <span style="font-size:9.5px;color:${hasMasterToken ? theme.success : theme.textMuted};font-weight:600;">${hasMasterToken ? 'Master PAT Active (leave blank)' : 'Optional if Master PAT set'}</span>
                        </div>
                        <div style="position:relative;display:flex;align-items:center;">
                            <input type="password" id="mt5-in-new-gist-token" autocomplete="new-password" class="tv-fm-input" style="font-family:monospace;padding-right:30px;" placeholder="${hasMasterToken ? 'Inherited from Master PAT' : 'ghp_... or github_pat_...'}" />
                            <button type="button" class="mt5-btn-toggle-key-eye" style="position:absolute;right:5px;background:transparent;border:none;cursor:pointer;color:${theme.textMuted};display:inline-flex;">${SVG.eye}</button>
                        </div>
                    </div>
                </div>
                <div id="mt5-verify-status-gist" style="display:none;padding:5px 8px;border-radius:6px;font-size:10.5px;font-weight:600;"></div>

                <div>
                    <div class="tv-fm-row" style="margin-bottom:4px;">
                        <label style="font-size:10.5px;font-weight:600;color:${theme.primary};display:inline-flex;align-items:center;gap:4px;">${SVG.shield}<span>Origin Zero-Trust Shield Token (Path Cloak)</span></label>
                        <span style="font-size:9.5px;color:${theme.textMuted};">Auto-detected from URL path if present</span>
                    </div>
                    <div style="position:relative;display:flex;align-items:center;">
                        <input type="password" id="mt5-in-new-shield-token" class="tv-fm-input" style="font-family:monospace;padding-right:30px;" placeholder="e.g. gw_... (blank 404 without token)" />
                        <button type="button" class="mt5-btn-toggle-key-eye" style="position:absolute;right:5px;background:transparent;border:none;cursor:pointer;color:${theme.textMuted};display:inline-flex;">${SVG.eye}</button>
                    </div>
                </div>

                <div class="tv-fm-row">
                    <div id="mt5-verify-summary-badge" style="display:none;font-size:10.5px;font-weight:600;padding:3px 8px;border-radius:5px;"></div>
                    <div style="display:flex;gap:6px;margin-left:auto;">
                        <button id="mt5-btn-cancel-add-bridge" type="button" class="tv-fm-btn">Cancel</button>
                        <button id="mt5-btn-verify-add-bridge" type="button" class="tv-fm-btn tv-fm-btn-soft">${SVG.search}<span>Verify</span></button>
                        <button id="mt5-btn-add-endpoint" type="button" class="tv-fm-btn tv-fm-btn-primary">${SVG.plus}<span>Add Bridge</span></button>
                    </div>
                </div>
            </div>
        `;
    }

    function renderEditDrawer(ctx, ep, hasMasterToken, bridgeToken, theme, SVG, esc) {
        return `
            <div class="mt5-ep-edit-container" data-id="${esc(ep.id)}" style="margin-top:4px;padding-top:8px;border-top:1px dashed ${theme.border};display:flex;flex-direction:column;gap:8px;">
                <div class="tv-fm-row">
                    <span style="font-size:11px;font-weight:700;color:${theme.primary};display:inline-flex;align-items:center;gap:5px;">${SVG.edit}<span>Edit Connection & Auto-Discovery</span></span>
                    <span style="font-size:9.5px;color:${theme.textMuted};">AES-256-GCM encrypted in browser vault</span>
                </div>
                <div class="tv-fm-grid-3">
                    <div>
                        <label style="display:block;font-size:10.5px;font-weight:600;margin-bottom:4px;">Bridge Name *</label>
                        <input type="text" class="mt5-in-edit-name tv-fm-input" value="${esc(ep.name || '')}" placeholder="e.g. Oracle VPS" />
                    </div>
                    <div>
                        <div class="tv-fm-row" style="margin-bottom:4px;">
                            <label style="font-size:10.5px;font-weight:600;">Endpoint URL *</label>
                            <button type="button" class="mt5-btn-edit-sync-gist" data-id="${esc(ep.id)}" style="background:transparent;border:none;color:${theme.primary};font-size:10px;font-weight:600;cursor:pointer;padding:0;text-decoration:underline;">Fetch from Gist</button>
                        </div>
                        <input type="text" class="mt5-in-edit-url tv-fm-input" style="font-family:monospace;" value="${esc(ep.url || '')}" placeholder="https://...trycloudflare.com" />
                    </div>
                    <div>
                        <label style="display:block;font-size:10.5px;font-weight:600;margin-bottom:4px;">API Key</label>
                        <div style="position:relative;display:flex;align-items:center;">
                            <input type="password" class="mt5-in-edit-key tv-fm-input" style="font-family:monospace;padding-right:30px;" value="${esc(ep.apiKey || '')}" placeholder="Secret Key" />
                            <button type="button" class="mt5-btn-toggle-key-eye" style="position:absolute;right:5px;background:transparent;border:none;cursor:pointer;color:${theme.textMuted};display:inline-flex;">${SVG.eye}</button>
                        </div>
                    </div>
                </div>
                <div class="mt5-edit-verify-status-bridge" data-id="${esc(ep.id)}" style="display:none;padding:5px 8px;border-radius:6px;font-size:10.5px;font-weight:600;"></div>

                <div class="tv-fm-grid-2">
                    <div>
                        <div class="tv-fm-row" style="margin-bottom:4px;">
                            <label style="font-size:10.5px;font-weight:600;">Auto-Discovery Gist ID</label>
                            <span style="font-size:9.5px;color:${theme.textMuted};">Morphed preview</span>
                        </div>
                        <div style="position:relative;display:flex;align-items:center;">
                            <input type="text" class="mt5-in-edit-gist-id tv-fm-input" data-raw="${esc(ep.gistId || '')}" value="${esc(ctx.morphGistId(ep.gistId))}" style="font-family:monospace;padding-right:30px;" placeholder="32-char Gist ID" />
                            <button type="button" class="mt5-btn-toggle-gist-morph" data-id="${esc(ep.id)}" style="position:absolute;right:5px;background:transparent;border:none;cursor:pointer;color:${theme.textMuted};display:inline-flex;" title="Reveal / Hide Gist ID">${SVG.eye}</button>
                        </div>
                    </div>
                    <div>
                        <div class="tv-fm-row" style="margin-bottom:4px;">
                            <label style="font-size:10.5px;font-weight:600;">GitHub PAT Token</label>
                            <span style="font-size:9.5px;color:${bridgeToken ? theme.primary : (hasMasterToken ? theme.success : theme.textMuted)};font-weight:600;">${bridgeToken ? 'Custom PAT Set' : (hasMasterToken ? 'Inheriting Master PAT' : 'Optional')}</span>
                        </div>
                        <div style="position:relative;display:flex;align-items:center;">
                            <input type="password" class="mt5-in-edit-gist-token tv-fm-input" autocomplete="new-password" value="" style="font-family:monospace;padding-right:30px;" placeholder="${bridgeToken ? 'Configured (leave blank to keep)' : (hasMasterToken ? 'Using Master PAT' : 'ghp_...')}" />
                            <button type="button" class="mt5-btn-toggle-key-eye" style="position:absolute;right:5px;background:transparent;border:none;cursor:pointer;color:${theme.textMuted};display:inline-flex;">${SVG.eye}</button>
                        </div>
                    </div>
                </div>
                <div class="mt5-edit-verify-status-gist" data-id="${esc(ep.id)}" style="display:none;padding:5px 8px;border-radius:6px;font-size:10.5px;font-weight:600;"></div>

                <div>
                    <div class="tv-fm-row" style="margin-bottom:4px;">
                        <label style="font-size:10.5px;font-weight:600;color:${theme.primary};display:inline-flex;align-items:center;gap:4px;">${SVG.shield}<span>Zero-Trust Shield Token (Path Cloak)</span></label>
                        <span style="font-size:9.5px;color:${theme.textMuted};">Auto-detected from URL path</span>
                    </div>
                    <div style="position:relative;display:flex;align-items:center;">
                        <input type="password" class="mt5-in-edit-shield-token tv-fm-input" style="font-family:monospace;padding-right:30px;" value="${esc(ep.shieldToken || '')}" placeholder="e.g. gw_..." />
                        <button type="button" class="mt5-btn-toggle-key-eye" style="position:absolute;right:5px;background:transparent;border:none;cursor:pointer;color:${theme.textMuted};display:inline-flex;">${SVG.eye}</button>
                    </div>
                </div>

                <div class="tv-fm-row">
                    <div class="mt5-edit-verify-summary" data-id="${esc(ep.id)}" style="display:none;font-size:10.5px;font-weight:600;padding:3px 8px;border-radius:5px;"></div>
                    <div style="display:flex;gap:6px;margin-left:auto;">
                        <button type="button" class="mt5-btn-cancel-edit-ep tv-fm-btn" data-id="${esc(ep.id)}">Cancel</button>
                        <button type="button" class="mt5-btn-verify-edit-ep tv-fm-btn tv-fm-btn-soft" data-id="${esc(ep.id)}">${SVG.search}<span>Verify</span></button>
                        <button type="button" class="mt5-btn-save-edit-ep tv-fm-btn tv-fm-btn-primary" data-id="${esc(ep.id)}">${SVG.check}<span>Save & Test</span></button>
                    </div>
                </div>
            </div>
        `;
    }

    function renderBridgesHtml(ctx, theme) {
        const S = global.TVMt5FleetStyles;
        const { SVG, esc } = S;
        const api = global.MT5API;
        const endpoints = api ? api.getEndpoints() : [];
        const activeEp = api ? api.getActiveEndpoint() : null;
        const activeEpId = activeEp ? activeEp.id : null;
        const enabledEps = endpoints.filter(e => e.enabled);
        const onlineEps = endpoints.filter(e => e.enabled && e.status === 'online');
        const dnsRecoverEps = endpoints.filter(e => e.enabled && e.status === 'offline' && e._offlineReason === 'tunnel_dns_nxdomain');
        const hasMasterToken = api ? api.hasMasterGistToken() : false;

        const cards = endpoints.map((ep) => {
            const isPrimary = ep.id === activeEpId;
            const isOnline = ep.status === 'online';
            const isOffline = ep.status === 'offline';
            const isEnabled = ep.enabled !== false;
            const isDns = isOffline && ep._offlineReason === 'tunnel_dns_nxdomain';
            const wsSock = api && api.wsSockets ? api.wsSockets.get(ep.id) : null;
            const wsOpen = Boolean(wsSock && wsSock.readyState === 1);
            const bridgeToken = ep.gistToken || '';
            const effectiveToken = api ? api.getEndpointGistToken(ep.id) : bridgeToken;
            const hasGist = Boolean(ep.gistId && effectiveToken);
            const isLocal = ctx.isLocalVmBridge(ep);
            const hostedAccs = (api && api.accounts) ? api.accounts.filter(a => a.endpointId === ep.id) : [];
            const isEditing = ctx.editingEndpointId === ep.id;
            const isCloaked = Boolean(ep.shieldToken || (ep.url && ep.url.replace(/^https?:\/\/[^/]+/, '').length > 1));

            let accentCol = theme.textMuted;
            let statusChip = `<span class="mt5-ping-badge tv-fm-chip" data-id="${esc(ep.id)}">Disabled</span>`;
            if (!isEnabled) {
                statusChip = `<span class="mt5-ping-badge tv-fm-chip" data-id="${esc(ep.id)}">${SVG.pause}<span>Disabled</span></span>`;
            } else if (ep.status === 'unauthorized') {
                accentCol = theme.warning;
                statusChip = `<span class="mt5-ping-badge tv-fm-chip" data-id="${esc(ep.id)}" style="background:${theme.warningSoft};color:${theme.warning};border-color:${theme.warningBorder};" title="${esc(ep.error || '401 Unauthorized')}">${SVG.key}<span>401 Key Invalid</span></span>`;
            } else if (isOnline) {
                accentCol = theme.success;
                statusChip = `<span class="mt5-ping-badge tv-fm-chip" data-id="${esc(ep.id)}" style="background:${theme.successSoft};color:${theme.success};border-color:${theme.successBorder};"><span style="width:6px;height:6px;border-radius:50%;background:${theme.success};box-shadow:0 0 6px ${theme.success};"></span><span>Online (${ep.ping || 0}ms)</span></span>`;
            } else if (isDns) {
                accentCol = theme.warning;
                statusChip = `<span class="mt5-ping-badge tv-fm-chip" data-id="${esc(ep.id)}" style="background:${theme.warningSoft};color:${theme.warning};border-color:${theme.warningBorder};" title="${esc(ep.error || 'Quick Tunnel DNS propagating')}">${SVG.sync}<span>DNS Auto-Recover</span></span>`;
            } else if (isOffline) {
                accentCol = theme.error;
                statusChip = `<span class="mt5-ping-badge tv-fm-chip" data-id="${esc(ep.id)}" style="background:${theme.errorSoft};color:${theme.error};border-color:${theme.errorBorder};" title="${esc(ep.error || 'Offline')}"><span>Offline</span></span>`;
            } else {
                accentCol = theme.warning;
                statusChip = `<span class="mt5-ping-badge tv-fm-chip" data-id="${esc(ep.id)}" style="background:${theme.warningSoft};color:${theme.warning};border-color:${theme.warningBorder};">Standby</span>`;
            }

            return `
                <div class="mt5-endpoint-card tv-fm-card" data-id="${esc(ep.id)}" style="opacity:${isEnabled ? '1' : '0.75'};border-color:${isPrimary ? theme.primaryBorder : (isEditing ? theme.primary : theme.border)};">
                    <span class="tv-fm-accent" style="background:${accentCol};"></span>
                    <div class="tv-fm-row">
                        <div style="display:flex;align-items:center;gap:7px;min-width:0;flex:1 1 240px;flex-wrap:wrap;">
                            <span style="color:${isPrimary ? theme.primary : theme.textMuted};display:inline-flex;">${isLocal ? SVG.desktop : SVG.cloud}</span>
                            <strong style="font-size:12.5px;color:${theme.text};">${esc(ep.name)}</strong>
                            ${isPrimary ? `<span class="tv-fm-chip" style="background:${theme.primary};color:#fff;border-color:transparent;">PRIMARY</span>` : ''}
                            ${statusChip}
                            ${isOnline ? `<span class="tv-fm-chip" style="background:${wsOpen ? theme.successSoft : theme.warningSoft};color:${wsOpen ? theme.success : theme.warning};border-color:${wsOpen ? theme.successBorder : theme.warningBorder};">${SVG.bolt}<span>${wsOpen ? 'WS Stream' : 'REST'}</span></span>` : ''}
                            <span class="tv-fm-chip">${hostedAccs.length} acc</span>
                        </div>
                        <div style="display:flex;align-items:center;gap:4px;flex-wrap:wrap;">
                            ${hostedAccs.length === 0 ? `<button type="button" class="mt5-btn-deploy-to-bridge tv-fm-btn tv-fm-btn-sm tv-fm-btn-soft" data-id="${esc(ep.id)}">${SVG.plus}<span>Deploy Acc</span></button>` : ''}
                            <button type="button" class="mt5-btn-ping-endpoint tv-fm-btn tv-fm-btn-sm" data-id="${esc(ep.id)}" title="Run DoH pre-check + Ping">${SVG.sync}<span>Ping</span></button>
                            ${hasGist ? `<button type="button" class="mt5-btn-sync-single-gist tv-fm-btn tv-fm-btn-sm tv-fm-btn-soft" data-id="${esc(ep.id)}" title="Sync latest rotated tunnel URL from private Gist">${SVG.bolt}<span>Sync</span></button>` : ''}
                            <button type="button" class="mt5-btn-edit-endpoint tv-fm-btn tv-fm-btn-sm" data-id="${esc(ep.id)}">${isEditing ? SVG.close : SVG.edit}<span>${isEditing ? 'Close' : 'Edit'}</span></button>
                            ${!isPrimary ? `<button type="button" class="mt5-btn-set-primary-endpoint tv-fm-btn tv-fm-btn-sm" data-id="${esc(ep.id)}">Set Primary</button>` : ''}
                            <button type="button" class="mt5-btn-toggle-endpoint tv-fm-btn tv-fm-btn-sm ${isEnabled ? 'tv-fm-btn-warn' : 'tv-fm-btn-success'}" data-id="${esc(ep.id)}" title="${isEnabled ? 'Disable bridge polling' : 'Enable bridge polling'}">${isEnabled ? SVG.pause : SVG.play}</button>
                            ${endpoints.length > 1 ? `<button type="button" class="mt5-btn-delete-endpoint tv-fm-btn tv-fm-btn-sm tv-fm-btn-danger" data-id="${esc(ep.id)}" title="Delete endpoint">${SVG.trash}</button>` : ''}
                        </div>
                    </div>

                    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:10.5px;color:${theme.textMuted};">
                        <code style="color:${theme.text};font-size:10.5px;word-break:break-all;background:${theme.isDark ? 'rgba(0,0,0,0.22)' : 'rgba(15,23,42,0.04)'};padding:2px 7px;border-radius:5px;border:1px solid ${theme.border};">${esc(ep.url || '')}</code>
                        ${isCloaked ? `<span class="tv-fm-chip" style="background:${theme.successSoft};color:${theme.success};border-color:${theme.successBorder};">${SVG.shield}<span>Cloaked${ep.shieldDate ? ` · ${esc(ep.shieldDate)}` : ''}</span></span>` : ''}
                        ${ep.gistId ? `<span class="tv-fm-chip" style="background:${theme.primarySoft};color:${theme.primary};border-color:${theme.primaryBorder};">${SVG.sync}<span>Gist ${esc(ctx.morphGistId(ep.gistId))} (${bridgeToken ? 'Custom PAT' : (hasMasterToken ? 'Master PAT' : 'No PAT')})</span></span>` : `<span class="tv-fm-chip">Static / Direct</span>`}
                    </div>

                    ${hostedAccs.length > 0 ? `
                        <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;padding-top:6px;border-top:1px solid rgba(120,123,134,0.14);">
                            <span style="font-size:10px;font-weight:700;color:${theme.textMuted};">Hosted:</span>
                            ${hostedAccs.map(a => `
                                <button type="button" class="mt5-link-details tv-fm-chip" data-id="${esc(a.id)}" data-login="${esc(a.login)}" style="cursor:pointer;" title="Inspect account #${esc(a.login)}">
                                    <span style="width:5.5px;height:5.5px;border-radius:50%;background:${a.is_connected ? theme.success : theme.warning};"></span>
                                    <span style="color:${theme.text};">#${esc(a.login)}</span>
                                    <span>(${esc(a.nickname || a.broker_name || 'MT5')})</span>
                                </button>
                            `).join('')}
                        </div>
                    ` : `
                        <div class="tv-fm-row" style="padding:5px 8px;border-radius:6px;background:${theme.warningSoft};border:1px dashed ${theme.warningBorder};">
                            <span style="font-size:10.5px;color:${theme.warning};font-weight:600;">Standby Gateway · 0 accounts provisioned</span>
                            <button type="button" class="mt5-btn-deploy-to-bridge tv-fm-btn tv-fm-btn-sm tv-fm-btn-primary" data-id="${esc(ep.id)}">${SVG.plus}<span>Deploy Account</span></button>
                        </div>
                    `}

                    ${isEditing ? renderEditDrawer(ctx, ep, hasMasterToken, bridgeToken, theme, SVG, esc) : ''}
                </div>
            `;
        }).join('');

        return `
            <div class="tv-fm-toolbar">
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                    <strong style="font-size:12px;color:${theme.text};">Configured Bridges (${endpoints.length})</strong>
                    <span class="tv-fm-chip" style="background:${onlineEps.length > 0 ? theme.successSoft : (dnsRecoverEps.length > 0 ? theme.warningSoft : theme.errorSoft)};color:${onlineEps.length > 0 ? theme.success : (dnsRecoverEps.length > 0 ? theme.warning : theme.error)};border-color:${onlineEps.length > 0 ? theme.successBorder : (dnsRecoverEps.length > 0 ? theme.warningBorder : theme.errorBorder)};">
                        ${onlineEps.length}/${enabledEps.length} Online${dnsRecoverEps.length > 0 ? ` · ${dnsRecoverEps.length} Tunnel DNS Recovering` : ''}
                    </span>
                </div>
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                    <button id="mt5-btn-sync-all-gists" type="button" class="tv-fm-btn tv-fm-btn-soft" title="Sync all Auto-Discovery Gists & verify DoH DNS">${SVG.bolt}<span>Sync Gists</span></button>
                    <button id="mt5-btn-test-conn" type="button" class="tv-fm-btn" title="Ping all bridges using DoH pre-flight">${SVG.sync}<span>Ping All</span></button>
                    <button id="mt5-btn-toggle-add-bridge" type="button" class="tv-fm-btn ${ctx.showAddBridgeForm ? 'tv-fm-btn-warn' : 'tv-fm-btn-primary'}">${ctx.showAddBridgeForm ? SVG.close : SVG.plus}<span>${ctx.showAddBridgeForm ? 'Close' : 'Add Bridge'}</span></button>
                </div>
            </div>

            ${dnsRecoverEps.length > 0 && onlineEps.length === 0 ? `
                <div style="background:${theme.warningSoft};border:1px solid ${theme.warningBorder};border-radius:8px;padding:8px 11px;font-size:11px;color:${theme.text};display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                    <span><strong style="color:${theme.warning};">Quick Tunnel DNS Recovering:</strong> Cached chart data stays interactive while auto-discovery checks Gist & Cloudflare DoH every 4s. No reload needed.</span>
                </div>
            ` : ''}

            <div class="tv-fm-card" style="padding:9px 12px;">
                <div class="tv-fm-row">
                    <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
                        <span style="color:${theme.primary};display:inline-flex;">${SVG.key}</span>
                        <strong style="font-size:11.5px;color:${theme.text};">Global Master GitHub Gist PAT</strong>
                        ${hasMasterToken
                            ? `<span class="tv-fm-chip" style="background:${theme.successSoft};color:${theme.success};border-color:${theme.successBorder};">${SVG.check}<span>Active (Shared)</span></span>`
                            : `<span class="tv-fm-chip" style="background:${theme.warningSoft};color:${theme.warning};border-color:${theme.warningBorder};">Not Set</span>`
                        }
                    </div>
                    <div style="display:flex;align-items:center;gap:6px;flex:1 1 260px;max-width:360px;">
                        <div style="position:relative;display:flex;align-items:center;flex:1;min-width:170px;">
                            <input type="password" id="mt5-in-master-gist-token" autocomplete="new-password" class="tv-fm-input" style="font-family:monospace;padding-right:30px;" placeholder="${hasMasterToken ? 'Active — paste new PAT to rotate' : 'Paste ghp_... / github_pat_...'}" />
                            <button type="button" class="mt5-btn-toggle-key-eye" style="position:absolute;right:5px;background:transparent;border:none;cursor:pointer;color:${theme.textMuted};display:inline-flex;">${SVG.eye}</button>
                        </div>
                        <button id="mt5-btn-save-master-token" type="button" class="tv-fm-btn tv-fm-btn-primary">Save PAT</button>
                        ${hasMasterToken ? `<button id="mt5-btn-clear-master-token" type="button" class="tv-fm-btn tv-fm-btn-danger" title="Clear Master PAT">${SVG.close}</button>` : ''}
                    </div>
                </div>
            </div>

            ${endpoints.length === 0 ? `
                <div style="text-align:center;padding:24px 16px;background:${theme.cardBg};border:1px dashed ${theme.border};border-radius:9px;">
                    <div style="font-weight:700;font-size:12.5px;color:${theme.text};">No Bridge Gateways Configured</div>
                    <div style="font-size:11px;color:${theme.textMuted};margin-top:3px;">Click <strong>Add Bridge</strong> to pair your Windows VPS or local VM via QR/Gist.</div>
                </div>
            ` : `<div style="display:flex;flex-direction:column;gap:8px;">${cards}</div>`}

            ${(ctx.showAddBridgeForm || endpoints.length === 0) ? renderAddBridgeDrawer(ctx, theme, hasMasterToken, SVG, esc) : ''}
        `;
    }

    global.TVMt5FleetBridgesView = { renderBridgesHtml };
})(typeof window !== 'undefined' ? window : globalThis);
